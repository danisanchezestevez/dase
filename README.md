# dase · Sin Palabra

Hub de juegos de fiesta de **dase**. Ahora mismo incluye **Sin Palabra**: todos
reciben la misma palabra menos uno, que recibe **SIN PALABRA**. Se habla, se vota
y se descubre al impostor.

**En producción:** <https://juegos.dase.workers.dev>

- Web app: funciona en Android, iPhone y ordenador sin instalar nada.
- Sin registro: solo un nombre y un código de sala (o el enlace/QR).
- Votación simultánea, sin temporizador.
- Todos ven en todo momento quién ha votado y quién falta.
- Resumen final: votos por jugador, quién votó a quién y veredicto.
- Las partidas se guardan en el Durable Object de cada sala: sobreviven a
  reinicios y despliegues, y los jugadores vuelven a su sitio al reconectar.

## Rutas

| Ruta | Contenido |
| --- | --- |
| `/` | Hub de dase con todos los juegos |
| `/sin-palabra/` | Inicio del juego (crear o entrar en sala) |
| `/sin-palabra/r/CODIGO` | Sala del juego |
| `/r/CODIGO` | Enlace antiguo: redirige a `/sin-palabra/r/CODIGO` |

## Estructura

```
src/worker.js    Worker: enruta hub, juego, /ws y la sala
src/room.js      Durable Object: estado y reglas de una sala
src/words.js     Lista de palabras (editable)
public/          Hub (HTML + CSS) y juego en public/sin-palabra/
public/brand/    Logo y estilos de marca compartidos por todos los juegos
wrangler.toml    Configuración de Cloudflare
server.js        Servidor Node alternativo para desarrollo local
```

## Probarlo en local

Requiere Node.js 20 o superior.

```bash
npm install
npm run dev:worker
```

Abre `http://localhost:8787`. Para probar con varias personas a la vez, abre varias
pestañas o ventanas (cada una con su propio nombre) o entra desde el móvil a la IP
de tu ordenador en la misma WiFi.

También puedes usar el servidor Node equivalente:

```bash
npm start
```

## Publicarlo en Cloudflare

```bash
npx wrangler login
npm run deploy:worker
```

El Worker se llama `juegos` y la cuenta tiene el subdominio `dase`, así que la URL
pública es **https://juegos.dase.workers.dev**. Si cambias el nombre del Worker o
el subdominio de la cuenta, cambia también la URL en este README.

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

## Persistencia y reconexión

- Cada código de sala es un **Durable Object** independiente.
- El estado (fase, palabra, impostor, votos, jugadores) se guarda en el storage
  del Durable Object y se recupera al reconstruirse.
- Al arrancar de nuevo, los jugadores se marcan como desconectados; al reconectar
  con su `playerId` guardado en `localStorage` vuelven a la partida.
- El cliente envía un ping cada 25 s para mantener viva la conexión.

## Detalles útiles

- **Seguridad**: la palabra nunca se envía a todos. Cada socket recibe su vista
  filtrada, así que el impostor no puede espiarla desde las DevTools.
- **Anfitrión caído**: si se desconecta, cualquiera puede pulsar *Reclamar anfitrión*.
- **Límites**: mínimo 4 jugadores, máximo 64 (`MAX_PLAYERS` en `src/room.js`).
- **Palabras**: edita `src/words.js`. Cada entrada es `{ w: "palabra", c: "categoría" }`.

## Añadir un juego nuevo

1. Crea `public/<juego>/` con su HTML, CSS y JS.
2. Copia `public/brand/` si quieres el logo y los estilos de cabecera.
3. Añade su tarjeta en `public/index.html`.
4. En `src/worker.js` y `server.js`, añade su prefijo a las rutas de SPA.
5. Enlaza su WebSocket (por ejemplo `/<juego>/ws`) al mismo patrón de sala.

## Cambiar el mínimo o el máximo

- Mínimo: `MIN_PLAYERS` en `src/room.js`.
- Máximo: `MAX_PLAYERS` en `src/room.js`.
