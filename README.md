# River Raft

A browser-based co-op physics game. A room admin chooses three to six inward-facing raft thrusters, names each one, assigns every thruster to a connected player, and assigns its arrow key. The admin also chooses full current or rapids-only current and a two-to-five-minute race timer. The server runs the shared Planck simulation and streams the same raft state to every player.

## Run the raft locally

```sh
npm install
npm start
```

Open `http://localhost:5174`. Create a room and share the invite link or room code. Once players join, the admin can configure three to six named thrusters, assign each to a player, and set an arrow key. The race stays locked until every thruster has a player and key. A player can operate up to four thrusters, with each arrow key used once per player. Hold the assigned key to thrust; release it to drift. Rapids-only mode disables ordinary river drift and yaw, leaving thrust in control outside marked rapids. Rocks wreck the raft, backwash jets push it upstream, and the countdown ends the race when time runs out. A course map is available in the lobby or directly at `http://localhost:5174/?preview=1`.

The local Vite client uses the websocket server on port `2567`. `npm start` starts both processes.

## Run Relay Heist

The earlier game remains in the repository and can still be played locally:

```sh
npm run start:heist
```

Open `http://localhost:5174`. Relay Heist uses the local Node WebSocket server on port `2567`.

## Project layout

- `games/river-raft/client/` — Phaser screen, room setup, controls and rendering
- `games/river-raft/physics.js` — authoritative Planck boat, current, bank and hazard simulation
- `games/river-raft/shared/course.js` — river centerline and hazard placement
- `server/river-rooms.js` — raft room, admin configuration, input validation and state broadcasts
- `src/`, the rest of `server/`, and root `index.html` — Relay Heist

## Render deployment

`render.yaml` is configured to deploy River Raft as a free Render web service. The build writes the production client into `dist/`; the Node server serves the client and websocket rooms on Render's `PORT`. Room state lives in server memory, so active rooms end if the service restarts. Free services may sleep while idle and take about a minute to wake on the next visit.

## Useful commands

```sh
npm start            # River Raft client and websocket server
npm run start:heist  # Relay Heist client and WebSocket server
npm run build        # River Raft production client
npm run serve        # serve the built client on the deployment port
npm run check        # syntax checks for both games
```
