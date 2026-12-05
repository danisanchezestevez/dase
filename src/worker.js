import { GameRoom } from "./room.js";

export { GameRoom };

const CODE_RE = /^[A-Z0-9]{4,8}$/;
const GAME_PREFIX = "/sin-palabra";
const hasExtension = (pathname) => /\.[a-z0-9]+$/i.test(pathname);

// Sirve el index de una SPA reutilizando el método y las cabeceras originales.
const serveIndex = (url, request, pathname) =>
  new Request(new URL(pathname, url), request);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    // WebSocket de la sala (ruta nueva y antigua).
    if (pathname === "/ws" || pathname === `${GAME_PREFIX}/ws`) {
      const code = (url.searchParams.get("room") || "").toUpperCase();
      if (!CODE_RE.test(code)) {
        return new Response("Sala no válida.", { status: 400 });
      }
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Se esperaba una conexión WebSocket.", { status: 426 });
      }
      const id = env.ROOMS.idFromName(code);
      return env.ROOMS.get(id).fetch(request);
    }

    // Enlaces antiguos: /r/CODIGO -> /sin-palabra/r/CODIGO
    if (/^\/r\/[A-Za-z0-9]{4,8}\/?$/.test(pathname)) {
      return Response.redirect(`${url.origin}${GAME_PREFIX}${pathname}`, 301);
    }

    // Rutas de la SPA del juego (sin extensión) -> la raíz del juego.
    if (
      pathname === GAME_PREFIX ||
      pathname === `${GAME_PREFIX}/` ||
      (pathname.startsWith(`${GAME_PREFIX}/`) && !hasExtension(pathname))
    ) {
      return env.ASSETS.fetch(serveIndex(url, request, `${GAME_PREFIX}/`));
    }

    const response = await env.ASSETS.fetch(request);

    // SPA del hub: cualquier ruta desconocida sin extensión vuelve a la raíz.
    if (response.status === 404 && !hasExtension(pathname)) {
      return env.ASSETS.fetch(serveIndex(url, request, "/"));
    }

    return response;
  },
};
