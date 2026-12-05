import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { GameRoom } from "./src/room.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8787);
const CODE_RE = /^[A-Z0-9]{4,8}$/;

// ---------------------------------------------------------------------------
// Adaptador para reutilizar el Durable Object (GameRoom) en Node.
// En Cloudflare cada sala es un Durable Object; aquí es un objeto en memoria.
// ---------------------------------------------------------------------------

function makeCtx() {
  const data = new Map();
  return {
    storage: {
      get: async (key) => data.get(key),
      put: async (key, value) => {
        data.set(key, value);
      },
    },
    // En Node no se puede bloquear el hilo; el estado inicial ya es válido.
    blockConcurrencyWhile: (fn) => {
      fn();
    },
  };
}

// GameRoom crea un WebSocketPair por conexión. El lado "servidor" del par es
// el socket real de la librería ws, envuelto para exponer la misma interfaz.
let pendingServer = null;

globalThis.WebSocketPair = class WebSocketPair {
  constructor() {
    this[0] = { send() {}, close() {} };
    this[1] = pendingServer;
  }
};

const rooms = new Map();

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = new GameRoom(makeCtx(), {});
    rooms.set(code, room);
  }
  return room;
}

// ---------------------------------------------------------------------------
// Servidor HTTP: estáticos de public/ y fallback de la SPA (/r/CODIGO).
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const HUB_INDEX = path.join(PUBLIC_DIR, "index.html");
const GAME_INDEX = path.join(PUBLIC_DIR, "sin-palabra", "index.html");

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }

  if (url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  if (pathname === "/") pathname = "/index.html";

  // Enlaces antiguos: /r/CODIGO -> /sin-palabra/r/CODIGO
  if (/^\/r\/[A-Za-z0-9]{4,8}\/?$/.test(pathname)) {
    res.writeHead(301, { Location: `/sin-palabra${pathname}` });
    res.end();
    return;
  }

  // El "home" del juego y sus salas sirven su propia SPA.
  if (pathname === "/sin-palabra" || pathname === "/sin-palabra/") {
    pathname = "/sin-palabra/index.html";
  } else if (/^\/sin-palabra\/r\/[A-Za-z0-9]{4,8}\/?$/.test(pathname)) {
    pathname = "/sin-palabra/index.html";
  }

  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // Un asset que no existe es un 404; solo las rutas de SPA tienen fallback.
      if (path.extname(pathname)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      // Fallback de SPA: el juego tiene la suya; el resto va al hub.
      const fallback = pathname.startsWith("/sin-palabra") ? GAME_INDEX : HUB_INDEX;
      fs.readFile(fallback, (err2, html) => {
        if (err2) {
          res.writeHead(500);
          res.end("Error");
          return;
        }
        res.writeHead(200, { "Content-Type": MIME[".html"] });
        res.end(html);
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
    });
    res.end(data);
  });
});

// ---------------------------------------------------------------------------
// WebSocket: /ws?room=CODIGO (y /sin-palabra/ws por compatibilidad)
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    socket.destroy();
    return;
  }
  if (url.pathname !== "/ws" && url.pathname !== "/sin-palabra/ws") {
    socket.destroy();
    return;
  }
  const code = (url.searchParams.get("room") || "").toUpperCase();
  if (!CODE_RE.test(code)) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req, code);
  });
});

wss.on("connection", (ws, req, code) => {
  const listeners = new Map();
  const serverSocket = {
    accept() {},
    send(payload) {
      if (ws.readyState === 1) ws.send(payload);
    },
    close(closeCode, reason) {
      try {
        ws.close(closeCode, reason);
      } catch {
        /* ya cerrado */
      }
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    emit(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
  };

  pendingServer = serverSocket;
  getRoom(code)
    .fetch({
      url: `http://localhost/ws?room=${encodeURIComponent(code)}`,
      headers: {
        get: (key) => (String(key).toLowerCase() === "upgrade" ? "websocket" : null),
      },
    })
    .catch(() => {
      /* El Response 101 no es válido en Node; la sala ya está montada. */
    });
  pendingServer = null;

  ws.on("message", (data) => serverSocket.emit("message", { data: data.toString() }));
  ws.on("close", () => serverSocket.emit("close", {}));
  ws.on("error", () => serverSocket.emit("error", {}));
});

server.listen(PORT, () => {
  console.log(`Sin Palabra escuchando en http://localhost:${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
