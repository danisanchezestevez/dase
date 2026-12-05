// Prueba de extremo a extremo contra el Worker real (wrangler dev o producción).
// Uso: node test/e2e.mjs [http://127.0.0.1:8787]
const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const WS_BASE = BASE.replace(/^http/, "ws");
const ROOM = `T${Date.now().toString(36).slice(-5).toUpperCase()}`;
const players = [
  { id: "e2e-ana", name: "Ana" },
  { id: "e2e-luis", name: "Luis" },
  { id: "e2e-marta", name: "Marta" },
  { id: "e2e-jorge", name: "Jorge" },
];

const results = [];
const ok = (name, cond, extra) => {
  results.push({ name, pass: Boolean(cond), extra });
  console.log(`${cond ? "OK  " : "FAIL"} ${name}${cond || extra === undefined ? "" : ` -> ${JSON.stringify(extra)}`}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, label, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = fn();
    if (value) return value;
    await sleep(25);
  }
  throw new Error(`timeout esperando: ${label}`);
}

function connect(player) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/sin-palabra/ws?room=${ROOM}`);
    ws.player = player;
    ws.states = [];
    ws.lastState = null;
    const timer = setTimeout(() => reject(new Error(`timeout conectando ${player.name}`)), 8000);
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "hello") {
        ws.send(JSON.stringify({ type: "join", playerId: player.id, name: player.name }));
      }
      if (msg.type === "state") {
        ws.lastState = msg;
        ws.states.push(msg);
        if (!ws.ready) {
          ws.ready = true;
          clearTimeout(timer);
          resolve(ws);
        }
      }
      if (msg.type === "error") {
        ws.lastError = msg.message;
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`error de socket con ${player.name}`));
    };
  });
}

const send = (ws, payload) => ws.send(JSON.stringify(payload));

try {
  // 1. La web se sirve correctamente: hub en / y juego en /sin-palabra/.
  const hub = await fetch(`${BASE}/`);
  const hubText = await hub.text();
  ok("web: 200 en /", hub.status === 200, hub.status);
  ok("web: el hub enlaza al juego", hubText.includes("Sin Palabra") && hubText.includes("/sin-palabra/"));

  const game = await fetch(`${BASE}/sin-palabra/`);
  const gameText = await game.text();
  ok("web: 200 en /sin-palabra/", game.status === 200 && gameText.includes("Sin Palabra"), game.status);

  const spa = await fetch(`${BASE}/sin-palabra/r/${ROOM}`);
  const spaText = await spa.text();
  ok("web: SPA fallback en /sin-palabra/r/CODIGO", spa.status === 200 && spaText.includes("Sin Palabra"), spa.status);

  const legacy = await fetch(`${BASE}/r/${ROOM}`, { redirect: "manual" });
  ok("web: /r/CODIGO redirige al juego", legacy.status >= 300 && legacy.status < 400, legacy.status);

  // 2. Cuatro jugadores entran en la misma sala.
  const sockets = [];
  for (const player of players) sockets.push(await connect(player));

  await waitUntil(() => sockets.every((s) => s.lastState && s.lastState.players.length === 4), "4 jugadores en el lobby");
  const lobby = sockets[0].lastState;
  ok("sala: fase lobby", lobby.phase === "lobby");
  ok("sala: 4 jugadores", lobby.players.length === 4);
  ok("sala: anfitrión es el primero", lobby.you.isHost === true);
  ok("sala: sin palabra en lobby", lobby.you.word === null);

  // 3. El anfitrión reparte.
  send(sockets[0], { type: "start" });
  await waitUntil(() => sockets.every((s) => s.lastState.phase === "playing"), "fase playing");

  const impostores = sockets.filter((s) => s.lastState.you.role === "impostor");
  ok("reparto: un impostor", impostores.length === 1);
  const palabras = sockets.filter((s) => s.lastState.you.role === "word").map((s) => s.lastState.you.word);
  ok("reparto: misma palabra", new Set(palabras).size === 1 && Boolean(palabras[0]));
  ok("reparto: impostor sin palabra", impostores[0].lastState.you.word === null);
  ok("reparto: no se filtra el impostor", sockets[0].lastState.revealed === undefined);

  const impostor = impostores[0];
  const otro = sockets.find((s) => s !== impostor);

  // 4. Votación: 3 al impostor, el impostor a otro.
  for (const socket of sockets) {
    send(socket, { type: "vote", targetId: socket === impostor ? otro.player.id : impostor.player.id });
  }

  await waitUntil(() => sockets.every((s) => s.lastState.phase === "results"), "fase results");
  const final = sockets[0].lastState;
  ok("resultados: pillado", final.revealed.caught === true);
  ok("resultados: 3 votos al impostor", final.revealed.counts[impostor.player.id] === 3, final.revealed.counts);
  ok("resultados: 4 votos", final.revealed.votes.length === 4);
  ok("resultados: palabra revelada", typeof final.revealed.word === "string" && final.revealed.word.length > 0);

  // 5. Siguiente ronda.
  send(sockets[0], { type: "next" });
  await waitUntil(() => sockets.every((s) => s.lastState.phase === "playing" && s.lastState.round === 2), "ronda 2");
  ok("ronda 2: arranca", sockets[0].lastState.round === 2);

  for (const socket of sockets) socket.close();
} catch (error) {
  ok("excepción", false, String(error && error.stack ? error.stack : error));
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} pruebas correctas`);
process.exit(failed.length ? 1 : 0);
