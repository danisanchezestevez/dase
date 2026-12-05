import { pickWord } from "./words.js";

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 64;
const MAX_NAME = 20;
const CODE_RE = /^[A-Z0-9]{4,8}$/;

function cleanName(raw) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
}

function freshState(code) {
  return {
    code,
    phase: "lobby", // lobby | playing | results
    hostId: null,
    players: [], // { id, name, connected, voteTarget, joinedAt }
    word: null,
    category: null,
    impostorId: null,
    round: 0,
    createdAt: Date.now(),
  };
}

/**
 * Una instancia de GameRoom = una sala. El estado vive en memoria y se
 * respalda en storage para sobrevivir a un reinicio del objeto.
 */
export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    /** @type {Map<WebSocket, string|null>} socket -> playerId */
    this.sessions = new Map();
    this.state = freshState("");

    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get("state");
      if (saved && saved.code) {
        this.state = saved;
        // Al reconstruirse el objeto no queda ningún socket abierto: los
        // jugadores se marcarán conectados de nuevo al reconectar.
        for (const player of this.state.players) player.connected = false;
        await ctx.storage.put("state", this.state);
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const code = (url.searchParams.get("room") || "").toUpperCase();

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Se esperaba una conexión WebSocket.", { status: 426 });
    }
    if (!CODE_RE.test(code)) {
      return new Response("Sala no válida.", { status: 400 });
    }

    if (!this.state.code) {
      this.state = freshState(code);
      this.persist();
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    this.sessions.set(server, null);

    server.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg && typeof msg.type === "string") this.handle(server, msg);
    });
    server.addEventListener("close", () => this.dropSocket(server));
    server.addEventListener("error", () => this.dropSocket(server));

    this.send(server, { type: "hello", room: this.state.code, minPlayers: MIN_PLAYERS });

    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------- mensajes

  handle(ws, msg) {
    switch (msg.type) {
      case "join":
        return this.onJoin(ws, msg);
      case "start":
        return this.onStart(ws);
      case "vote":
        return this.onVote(ws, msg);
      case "reveal":
        return this.onReveal(ws);
      case "next":
        return this.onNext(ws);
      case "claimHost":
        return this.onClaimHost(ws);
      case "leave":
        return this.onLeave(ws);
      case "ping":
        return this.send(ws, { type: "pong" });
      default:
        return undefined;
    }
  }

  onJoin(ws, msg) {
    const id = String(msg.playerId || "").slice(0, 64);
    const name = cleanName(msg.name);
    if (!id) return this.error(ws, "Falta el identificador del jugador.");
    if (!name) return this.error(ws, "Escribe un nombre.");

    let player = this.state.players.find((p) => p.id === id);

    if (!player) {
      if (this.state.phase !== "lobby") return this.error(ws, "La partida ya ha empezado.");
      if (this.state.players.length >= MAX_PLAYERS) return this.error(ws, "La sala está llena.");
      player = { id, name, connected: true, voteTarget: null, joinedAt: Date.now() };
      this.state.players.push(player);
      if (!this.state.hostId) this.state.hostId = id;
    } else {
      player.connected = true;
      if (this.state.phase === "lobby") player.name = name;
    }

    // Una sola pestaña activa por jugador.
    for (const [other, otherId] of this.sessions) {
      if (otherId === id && other !== ws) {
        this.sessions.set(other, null);
        try {
          other.close(4000, "Otra pestaña ha tomado el control");
        } catch {
          /* ignore */
        }
      }
    }

    this.sessions.set(ws, id);
    this.persist();
    this.broadcast();
  }

  onStart(ws) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    if (pid !== this.state.hostId) return this.error(ws, "Solo el anfitrión puede repartir la palabra.");
    if (this.state.phase === "playing") return undefined;

    const active = this.state.players.filter((p) => p.connected);
    if (active.length < MIN_PLAYERS) {
      return this.error(ws, `Hacen falta al menos ${MIN_PLAYERS} jugadores conectados.`);
    }
    return this.deal(active);
  }

  deal(active) {
    const pool = active && active.length ? active : this.state.players.filter((p) => p.connected);
    if (pool.length < MIN_PLAYERS) return undefined;

    const chosen = pickWord(this.state.word);
    this.state.word = chosen.w;
    this.state.category = chosen.c;
    this.state.impostorId = pool[Math.floor(Math.random() * pool.length)].id;
    this.state.phase = "playing";
    this.state.round += 1;
    for (const p of this.state.players) p.voteTarget = null;

    this.persist();
    this.broadcast();
    return undefined;
  }

  onVote(ws, msg) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    if (this.state.phase !== "playing") return this.error(ws, "La votación no está abierta.");

    const me = this.state.players.find((p) => p.id === pid);
    if (!me) return undefined;

    const target = this.state.players.find((p) => p.id === msg.targetId);
    if (!target) return this.error(ws, "Ese jugador ya no está en la sala.");
    if (target.id === pid) return this.error(ws, "No puedes votarte a ti mismo.");

    me.voteTarget = target.id;

    if (this.allVoted()) this.finishRound();
    else {
      this.persist();
      this.broadcast();
    }
    return undefined;
  }

  onReveal(ws) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    if (pid !== this.state.hostId) return this.error(ws, "Solo el anfitrión puede revelar.");
    if (this.state.phase !== "playing") return undefined;
    return this.finishRound();
  }

  onNext(ws) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    if (pid !== this.state.hostId) return this.error(ws, "Solo el anfitrión puede empezar la ronda.");
    if (this.state.phase !== "results") return undefined;
    return this.deal();
  }

  onClaimHost(ws) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    const host = this.state.players.find((p) => p.id === this.state.hostId);
    if (host && host.connected) return this.error(ws, "El anfitrión sigue conectado.");
    this.state.hostId = pid;
    this.persist();
    this.broadcast();
    return undefined;
  }

  onLeave(ws) {
    const pid = this.sessions.get(ws);
    if (!pid) return undefined;
    this.sessions.delete(ws);

    if (this.state.phase === "lobby") {
      this.state.players = this.state.players.filter((p) => p.id !== pid);
      if (this.state.hostId === pid) {
        const next = this.state.players.find((p) => p.connected);
        this.state.hostId = next ? next.id : null;
      }
    } else {
      const player = this.state.players.find((p) => p.id === pid);
      if (player) player.connected = false;
    }

    try {
      ws.close(1000, "adios");
    } catch {
      /* ignore */
    }
    this.persist();
    this.broadcast();
    return undefined;
  }

  dropSocket(ws) {
    const pid = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (!pid) {
      this.broadcast();
      return;
    }
    const stillConnected = [...this.sessions.values()].includes(pid);
    if (!stillConnected) {
      const player = this.state.players.find((p) => p.id === pid);
      if (player) player.connected = false;
    }
    this.persist();
    // Si el que se va era el último que faltaba por votar, cerramos la ronda.
    if (this.state.phase === "playing" && this.allVoted()) {
      this.finishRound();
      return;
    }
    this.broadcast();
  }

  finishRound() {
    if (this.state.phase !== "playing") return undefined;
    this.state.phase = "results";
    this.persist();
    this.broadcast();
    return undefined;
  }

  allVoted() {
    const connected = this.state.players.filter((p) => p.connected);
    return connected.length > 0 && connected.every((p) => Boolean(p.voteTarget));
  }

  // ------------------------------------------------------------------ salida

  /** Vista por jugador: nunca incluye la palabra de otros ni el impostor antes de revelar. */
  viewFor(pid) {
    const s = this.state;
    const me = s.players.find((p) => p.id === pid) || null;
    const revealed = s.phase === "results";

    const counts = {};
    for (const p of s.players) counts[p.id] = 0;
    for (const p of s.players) {
      if (p.voteTarget && counts[p.voteTarget] !== undefined) counts[p.voteTarget] += 1;
    }

    const players = s.players.map((p) => ({
      id: p.id,
      name: p.name,
      connected: p.connected,
      isHost: p.id === s.hostId,
      isYou: p.id === pid,
      hasVoted: Boolean(p.voteTarget),
      votes: revealed ? counts[p.id] : null,
      votedFor: revealed ? p.voteTarget : null,
      isImpostor: revealed ? p.id === s.impostorId : null,
    }));

    const connected = s.players.filter((p) => p.connected);
    const pending = connected.filter((p) => !p.voteTarget).map((p) => p.name);

    const view = {
      type: "state",
      room: s.code,
      phase: s.phase,
      round: s.round,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      you: me
        ? {
            id: me.id,
            name: me.name,
            isHost: me.id === s.hostId,
            role: s.phase === "lobby" ? null : me.id === s.impostorId ? "impostor" : "word",
            word: s.phase === "lobby" ? null : me.id === s.impostorId ? null : s.word,
            voteTarget: me.voteTarget || null,
          }
        : null,
      players,
      connectedCount: connected.length,
      votedCount: connected.filter((p) => p.voteTarget).length,
      pending,
      hostOnline: s.players.some((p) => p.id === s.hostId && p.connected),
    };

    if (revealed) {
      view.revealed = {
        word: s.word,
        category: s.category,
        impostorId: s.impostorId,
        counts,
        votes: s.players
          .filter((p) => p.voteTarget)
          .map((p) => ({
            voterId: p.id,
            voterName: p.name,
            targetId: p.voteTarget,
            targetName: (s.players.find((x) => x.id === p.voteTarget) || {}).name || "?",
          })),
        ...this.resultSummary(counts),
      };
    }

    return view;
  }

  resultSummary(counts) {
    const s = this.state;
    const values = Object.values(counts);
    const maxVotes = values.length ? Math.max(...values) : 0;
    const top = Object.keys(counts).filter((id) => counts[id] === maxVotes && maxVotes > 0);
    const impostorVotes = counts[s.impostorId] || 0;
    const caught = maxVotes > 0 && top.length === 1 && top[0] === s.impostorId;

    return {
      maxVotes,
      top,
      impostorVotes,
      caught,
      tie: top.length > 1,
    };
  }

  broadcast() {
    for (const [ws, pid] of this.sessions) {
      if (!pid) continue;
      this.send(ws, this.viewFor(pid));
    }
  }

  send(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* socket cerrado */
    }
  }

  error(ws, message) {
    this.send(ws, { type: "error", message });
  }

  persist() {
    try {
      this.ctx.storage.put("state", this.state).catch(() => {});
    } catch {
      /* ignore */
    }
  }
}
