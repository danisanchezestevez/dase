# dase · Sin Palabra

Hub de juegos de fiesta de **dase**. Ahora mismo incluye **Sin Palabra**: todos
reciben la misma palabra menos uno, que recibe **SIN PALABRA**. Se habla, se vota
y se descubre al impostor.

- Web app: funciona en Android, iPhone y ordenador sin instalar nada.
- Sin registro: solo un nombre y un código de sala (o el enlace/QR).
- Votación simultánea, sin temporizador.
- Todos ven en todo momento quién ha votado y quién falta.
- Resumen final: votos por jugador, quién votó a quién y veredicto.

## Rutas

| Ruta | Contenido |
| --- | --- |
| `/` | Hub de dase con todos los juegos |
| `/sin-palabra/` | Inicio del juego (crear o entrar en sala) |
| `/sin-palabra/r/CODIGO` | Sala del juego |
| `/r/CODIGO` | Enlace antiguo: redirige a `/sin-palabra/r/CODIGO` |

## Estructura

```
src/worker.js    Worker de Cloudflare: enruta hub, juego, /ws y la sala
src/room.js      Durable Object: estado y reglas de una sala
src/words.js     Lista de palabras (editable)
server.js        Servidor Node equivalente (para Render y local)
public/          Hub (HTML + CSS) y juego en public/sin-palabra/
public/brand/    Logo y estilos de marca compartidos por todos los juegos
wrangler.toml    Configuración de Cloudflare
render.yaml      Configuración de Render
```

## Probarlo en local

Requiere Node.js 20 o superior.

```bash
npm install
npm start
```

Abre `http://localhost:8787`. Para probar con varias personas a la vez, abre varias
pestañas o ventanas (cada una con su propio nombre) o entra desde el móvil a la IP
de tu ordenador en la misma WiFi.

## Publicarlo gratis en Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/danisanchezestevez/dase)

1. Crea una cuenta gratuita en <https://render.com>.
2. Sube este proyecto a un repositorio **público** de GitHub.
3. En Render: **New → Web Service → Public Git Repository**, pega la URL del repo.
4. Configuración:
   - Name: `dase-sin-palabras`
   - Region: Frankfurt
   - Build Command: `npm install --omit=dev`
   - Start Command: `npm start`
   - Health Check Path: `/healthz`
   - Plan: Free
5. Deploy. La URL será `https://dase-sin-palabras.onrender.com`.

También puedes usar el Blueprint de `render.yaml` desde **New → Blueprint**.

> El plan gratuito de Render suspende el servicio tras ~15 minutos sin tráfico.
> La primera visita después puede tardar en arrancar (cold start).

## Publicarlo en Cloudflare (alternativa)

```bash
npx wrangler login
npm run deploy:worker
```

Te dará una URL pública tipo `https://sin-palabra.TU-CUENTA.workers.dev`.

## Reglas implementadas

1. El anfitrión crea la sala y comparte el código.
2. Con **4 jugadores conectados** como mínimo, pulsa *Repartir palabra*.
3. El servidor elige palabra e impostor y envía a cada jugador **solo su dato**:
   la palabra, o `SIN PALABRA`.
4. Se habla libremente (no hay reloj). Cualquiera puede votar cuando quiera y
   cambiar su voto mientras falte alguien por votar.
5. Cuando vota el último, se revela automáticamente. El anfitrión también puede
   revelar antes con *Revelar resultados ya*.
6. Gana el grupo si el impostor es el más votado **en solitario**; si hay empate
   o gana otro, se escapa.
7. El anfitrión pulsa *Siguiente ronda*.

## Detalles útiles

- **Seguridad**: la palabra nunca se envía a todos. Cada socket recibe su vista
  filtrada, así que el impostor no puede espiarla desde las DevTools.
- **Reconexión**: si alguien pierde cobertura o recarga, vuelve a su sitio con el
  mismo `playerId` guardado en `localStorage`. El cliente envía un ping cada 25 s
  para mantener viva la conexión.
- **Anfitrión caído**: si se desconecta, cualquiera puede pulsar *Reclamar anfitrión*.
- **Límites**: mínimo 4 jugadores, máximo 64 (`MAX_PLAYERS` en `src/room.js`).
- **Palabras**: edita `src/words.js`. Cada entrada es `{ w: "palabra", c: "categoría" }`.

## Añadir un juego nuevo

1. Crea `public/<juego>/` con su HTML, CSS y JS.
2. Copia `public/brand/` si quieres el logo y los estilos de cabecera.
3. Añade su tarjeta en `public/index.html`.
4. En `server.js` y `src/worker.js`, añade su prefijo a las rutas de SPA.
5. Enlaza su WebSocket (por ejemplo `/<juego>/ws`) al mismo patrón de sala.

## Cambiar el mínimo o el máximo

- Mínimo: `MIN_PLAYERS` en `src/room.js`.
- Máximo: `MAX_PLAYERS` en `src/room.js`.
