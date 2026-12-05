(() => {
  "use strict";

  const MIN_PLAYERS = 4;
  const BASE = "/sin-palabra";
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const $ = (sel) => document.querySelector(sel);

  // ------------------------------------------------------------- utilidades

  const store = {
    get(key) {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch {
        /* modo privado */
      }
    },
  };

  const esc = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );

  function uuid() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function getPlayerId() {
    let id = store.get("sp_player_id");
    if (!id) {
      id = uuid();
      store.set("sp_player_id", id);
    }
    return id;
  }

  const getName = () => (store.get("sp_name") || "").trim();
  const setName = (name) => store.set("sp_name", String(name).trim().slice(0, 20));

  const normalizeCode = (value) =>
    String(value || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 8);

  function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
  }

  // ----------------------------------------------------------------- estado

  const app = {
    ws: null,
    room: null,
    view: null,
    retry: 0,
    timer: null,
    heartbeat: null,
    closedByUser: false,
  };

  // --------------------------------------------------------------- navegación

  function routeFromLocation() {
    const match = location.pathname.match(/^\/sin-palabra\/r\/([A-Za-z0-9]{4,8})\/?$/);
    if (match) return match[1].toUpperCase();
    const query = new URLSearchParams(location.search).get("sala");
    return query ? normalizeCode(query) : null;
  }

  function showHome() {
    closeSocket();
    app.room = null;
    app.view = null;
    $("#room").hidden = true;
    $("#home").hidden = false;
  }

  function goHome() {
    history.pushState({}, "", `${BASE}/`);
    showHome();
  }

  function openRoom(code) {
    app.room = code;
    app.closedByUser = false;
    app.view = null;
    $("#home").hidden = true;
    $("#room").hidden = false;
    $("#roomCode").textContent = code;
    $("#content").innerHTML = '<div class="card center muted">Conectando con la sala…</div>';
    connect();
  }

  function goToRoom(code) {
    history.pushState({ code }, "", `${BASE}/r/${code}`);
    openRoom(code);
  }

  // ---------------------------------------------------------------- websocket

  function connect() {
    clearTimeout(app.timer);
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const url = `${proto}://${location.host}${BASE}/ws?room=${encodeURIComponent(app.room)}`;

    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }
    app.ws = ws;

    ws.onopen = () => {
      app.retry = 0;
      setConnBanner(null);
      // Latido: mantiene viva la conexión y detecta cortes en partidas largas.
      clearInterval(app.heartbeat);
      app.heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handle(msg);
    };

    ws.onclose = (event) => {
      clearInterval(app.heartbeat);
      if (app.ws !== ws) return;
      if (event && event.code === 4000) {
        setConnBanner("Esta sala está abierta en otra pestaña.");
        return;
      }
      if (!app.closedByUser) {
        setConnBanner("Sin conexión. Reconectando…");
        scheduleReconnect();
      }
    };

    ws.onerror = () => {};
  }

  function scheduleReconnect() {
    const delay = Math.min(8000, 500 * 2 ** app.retry);
    app.retry += 1;
    clearTimeout(app.timer);
    app.timer = setTimeout(connect, delay);
  }

  function closeSocket() {
    app.closedByUser = true;
    clearTimeout(app.timer);
    clearInterval(app.heartbeat);
    if (app.ws) {
      try {
        app.ws.close();
      } catch {
        /* ignore */
      }
      app.ws = null;
    }
  }

  function send(msg) {
    if (app.ws && app.ws.readyState === WebSocket.OPEN) {
      app.ws.send(JSON.stringify(msg));
    }
  }

  function handle(msg) {
    if (msg.type === "hello") {
      send({ type: "join", playerId: getPlayerId(), name: getName() });
      return;
    }
    if (msg.type === "state") {
      app.view = msg;
      render();
      return;
    }
    if (msg.type === "error") {
      toast(msg.message || "Ha ocurrido un error.");
      if (!app.view) {
        $("#content").innerHTML = `
          <div class="card center">
            <p>${esc(msg.message || "No se pudo entrar en la sala.")}</p>
            <button class="btn wide" data-act="home">Volver al inicio</button>
          </div>`;
      }
    }
  }

  // ------------------------------------------------------------------ render

  function render() {
    const v = app.view;
    if (!v) return;
    $("#roomCode").textContent = v.room;
    if (v.phase === "lobby") renderLobby(v);
    else if (v.phase === "playing") renderPlaying(v);
    else renderResults(v);
  }

  function renderLobby(v) {
    const link = `${location.origin}${BASE}/r/${v.room}`;
    const need = Math.max(0, MIN_PLAYERS - v.connectedCount);
    const isHost = Boolean(v.you && v.you.isHost);

    const players = v.players
      .map(
        (p) => `
        <li class="player${p.connected ? "" : " offline"}">
          <span class="pname">${esc(p.name)}${p.isYou ? ' <span class="tag you">tú</span>' : ""}</span>
          ${p.isHost ? '<span class="tag host">anfitrión</span>' : ""}
          ${p.connected ? "" : '<span class="tag off">sin conexión</span>'}
        </li>`,
      )
      .join("");

    $("#content").innerHTML = `
      <div class="card">
        <p class="eyebrow">Código de sala</p>
        <div class="room-code">${esc(v.room)}</div>
        <div class="share-row">
          <input class="link-input" readonly value="${esc(link)}" aria-label="Enlace de la sala" />
          <button class="btn small" data-act="copy" data-link="${esc(link)}">Copiar</button>
        </div>
        <img
          class="qr"
          alt="Código QR para entrar en la sala"
          loading="lazy"
          src="https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=8&data=${encodeURIComponent(link)}"
        />
      </div>

      <div class="card">
        <h2>Jugadores <span class="count">${v.players.length}</span></h2>
        <ul class="players">${players || '<li class="player muted">Todavía no hay nadie.</li>'}</ul>
        <p class="muted small">${
          need > 0
            ? `Faltan ${need} para poder empezar (mínimo ${MIN_PLAYERS}).`
            : "Ya podéis empezar."
        }</p>
      </div>

      <div class="actions">
        ${
          isHost
            ? `<button class="btn primary wide" data-act="start" ${
                v.connectedCount < MIN_PLAYERS ? "disabled" : ""
              }>Repartir palabra</button>`
            : '<p class="muted center">Esperando a que el anfitrión reparta la palabra…</p>'
        }
        ${
          v.hostOnline
            ? ""
            : '<button class="btn ghost wide" data-act="claimHost">Reclamar anfitrión</button>'
        }
      </div>`;
  }

  function renderPlaying(v) {
    const you = v.you || {};
    const isImpostor = you.role === "impostor";
    const myVote = you.voteTarget;
    const pending = v.pending.length ? v.pending.join(", ") : "nadie";

    const cards = v.players
      .map((p) => {
        const classes = ["vote-card"];
        if (p.isYou) classes.push("self");
        if (myVote === p.id) classes.push("chosen");
        if (p.hasVoted) classes.push("voted");
        if (!p.connected) classes.push("offline");

        return `
          <button
            class="${classes.join(" ")}"
            ${p.isYou || !p.connected ? "disabled" : `data-vote="${p.id}"`}
          >
            <span class="vote-name">${esc(p.name)}</span>
            <span class="vote-meta">${
              p.isYou ? "tú" : p.hasVoted ? "✓ votó" : "sin votar"
            }</span>
            ${p.isHost ? '<span class="crown">★</span>' : ""}
          </button>`;
      })
      .join("");

    $("#content").innerHTML = `
      <div class="card role ${isImpostor ? "impostor" : ""}">
        <p class="eyebrow">Tu palabra</p>
        <div class="word">${isImpostor ? "SIN PALABRA" : esc(you.word || "")}</div>
        <p class="muted small">${
          isImpostor
            ? "No la conoces. Escucha, improvisa y no te delates."
            : "Todos los demás ven esta misma palabra, menos uno."
        }</p>
      </div>

      <div class="card">
        <div class="status-row">
          <h2>¿Quién no tiene palabra?</h2>
          <span class="pill">${v.votedCount}/${v.connectedCount} votos</span>
        </div>
        <p class="muted small">Faltan por votar: <b>${esc(pending)}</b></p>
        <div class="vote-grid">${cards}</div>
        ${
          myVote
            ? '<p class="muted small" style="margin-top:12px">Puedes cambiar tu voto hasta que vote el último.</p>'
            : ""
        }
      </div>

      <div class="actions">
        ${
          you.isHost
            ? '<button class="btn ghost wide" data-act="reveal">Revelar resultados ya</button>'
            : ""
        }
        ${
          v.hostOnline
            ? ""
            : '<button class="btn ghost wide" data-act="claimHost">Reclamar anfitrión</button>'
        }
      </div>`;
  }

  function renderResults(v) {
    const r = v.revealed;
    const you = v.you || {};
    const impostor = v.players.find((p) => p.id === r.impostorId);
    const maxVotes = Math.max(1, ...Object.values(r.counts));

    const rows = [...v.players]
      .sort((a, b) => (r.counts[b.id] || 0) - (r.counts[a.id] || 0) || a.name.localeCompare(b.name))
      .map((p) => {
        const votes = r.counts[p.id] || 0;
        const width = Math.round((votes / maxVotes) * 100);
        const voters = r.votes.filter((x) => x.targetId === p.id).map((x) => x.voterName);

        return `
          <li class="result-row${p.id === r.impostorId ? " impostor" : ""}">
            <div class="result-top">
              <span class="pname">${esc(p.name)}${
                p.isYou ? ' <span class="tag you">tú</span>' : ""
              }${
                p.id === r.impostorId ? ' <span class="tag impostor">sin palabra</span>' : ""
              }</span>
              <span class="votes">${votes} ${votes === 1 ? "voto" : "votos"}</span>
            </div>
            <div class="bar"><span style="width:${width}%"></span></div>
            <p class="muted small" style="margin:6px 0 0">${
              voters.length ? `Le votaron: ${esc(voters.join(", "))}` : "Nadie le votó"
            }</p>
          </li>`;
      })
      .join("");

    const verdict = r.caught
      ? { cls: "good", title: "¡Impostor pillado!", text: "La mayoría acertó." }
      : r.tie && r.top.includes(r.impostorId)
        ? { cls: "bad", title: "Empate", text: "El impostor se escapa por los pelos." }
        : { cls: "bad", title: "El impostor se escapa", text: "La mayoría votó a otra persona." };

    const matrix = r.votes.length
      ? r.votes
          .map((x) => `<li><b>${esc(x.voterName)}</b> → ${esc(x.targetName)}</li>`)
          .join("")
      : '<li class="muted">Nadie votó.</li>';

    $("#content").innerHTML = `
      <div class="card verdict ${verdict.cls}">
        <p class="eyebrow">Ronda ${v.round}</p>
        <h2>${verdict.title}</h2>
        <p class="muted">${verdict.text}</p>
        <p class="reveal-line">El impostor era <b>${esc(impostor ? impostor.name : "?")}</b>.</p>
        <p class="reveal-line">La palabra era <b>${esc(r.word)}</b> <span class="muted">(${esc(
          r.category || "",
        )})</span>.</p>
      </div>

      <div class="card">
        <h2>Resumen de votos</h2>
        <ul class="results">${rows}</ul>
        ${
          v.pending.length
            ? `<p class="muted small" style="margin-top:14px">No votaron: ${esc(
                v.pending.join(", "),
              )}</p>`
            : ""
        }
      </div>

      <div class="card">
        <h2>Quién votó a quién</h2>
        <ul class="matrix">${matrix}</ul>
      </div>

      <div class="actions">
        ${
          you.isHost
            ? '<button class="btn primary wide" data-act="next">Siguiente ronda</button>'
            : '<p class="muted center">Esperando al anfitrión para la siguiente ronda…</p>'
        }
        ${
          v.hostOnline
            ? ""
            : '<button class="btn ghost wide" data-act="claimHost">Reclamar anfitrión</button>'
        }
      </div>`;
  }

  // -------------------------------------------------------------------- UI

  let toastTimer = null;

  function toast(message) {
    const el = $("#toast");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function setConnBanner(text) {
    const el = $("#connBanner");
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = text;
  }

  async function copyLink(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Enlace copiado");
      return;
    } catch {
      /* fallback */
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
      toast("Enlace copiado");
    } catch {
      toast("No se pudo copiar el enlace");
    }
    area.remove();
  }

  // ---------------------------------------------------------------- eventos

  function init() {
    const nameInput = $("#nameInput");
    nameInput.value = getName();

    $("#createBtn").addEventListener("click", () => {
      const name = nameInput.value.trim();
      if (!name) return toast("Escribe tu nombre.");
      setName(name);
      goToRoom(randomCode());
      return undefined;
    });

    $("#joinBtn").addEventListener("click", () => {
      const name = nameInput.value.trim();
      if (!name) return toast("Escribe tu nombre.");
      const code = normalizeCode($("#codeInput").value);
      if (code.length < 4) return toast("El código tiene al menos 4 caracteres.");
      setName(name);
      if (location.pathname === `${BASE}/r/${code}`) openRoom(code);
      else goToRoom(code);
      return undefined;
    });

    $("#codeInput").addEventListener("input", (event) => {
      event.target.value = normalizeCode(event.target.value);
    });

    $("#codeInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter") $("#joinBtn").click();
    });

    $("#copyBtn").addEventListener("click", () => {
      if (app.view) copyLink(`${location.origin}${BASE}/r/${app.view.room}`);
    });

    $("#leaveBtn").addEventListener("click", () => {
      send({ type: "leave" });
      goHome();
    });

    $("#content").addEventListener("click", (event) => {
      const voteBtn = event.target.closest("[data-vote]");
      if (voteBtn) {
        send({ type: "vote", targetId: voteBtn.dataset.vote });
        return;
      }

      const actionBtn = event.target.closest("[data-act]");
      if (!actionBtn) return;

      switch (actionBtn.dataset.act) {
        case "start":
          send({ type: "start" });
          break;
        case "reveal":
          send({ type: "reveal" });
          break;
        case "next":
          send({ type: "next" });
          break;
        case "claimHost":
          send({ type: "claimHost" });
          break;
        case "copy":
          copyLink(actionBtn.dataset.link);
          break;
        case "home":
          goHome();
          break;
        default:
          break;
      }
    });

    window.addEventListener("popstate", () => {
      const code = routeFromLocation();
      if (code) openRoom(code);
      else showHome();
    });

    const code = routeFromLocation();
    if (code) {
      $("#codeInput").value = code;
      if (getName()) {
        openRoom(code);
      } else {
        const hint = $("#homeHint");
        hint.hidden = false;
        hint.textContent = `Escribe tu nombre para entrar en la sala ${code}.`;
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
