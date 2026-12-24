# Relay Heist

A browser-based, two-player co-op prototype. One person is the **Scout** and sees the full floor plan, the guard's randomized patrol route, and exact watched tiles. The other is the **Runner**, sees nearby tiles through fog of war, and controls the agent with the arrow keys. Find the blue keycard, unlock the bright amber security shutter with E, collect the archive package and return it to the exit before the timer or security alert runs out.

## Run locally

Install dependencies once, then start the browser UI and local game server together:

```sh
npm install
npm start
```

Open `http://localhost:5174`.

## Host a free playtest on Render

The included `render.yaml` creates one free web service. It builds the browser UI and serves it from the same Node process as the WebSocket game server, using Render's `PORT` and HTTPS/WSS automatically. Render provides a free `onrender.com` address; free services can sleep when idle, so the first visit after inactivity may take about a minute to wake.

1. Push this project to a GitHub repository.
2. In Render, choose **New → Blueprint**, connect that repository, and deploy the `render.yaml` blueprint.
3. Open the generated `onrender.com` URL and share it with your friend.

The room state is kept in server memory, so an app restart or deploy ends any active game. No account or database is required for a private room playtest.

## Test with two players on the same computer

1. Open `http://localhost:5174` in a browser tab, choose **Scout**, and create a room.
2. Open the same address in a second tab, choose **Runner**, enter the five-character room code, and join.
3. Start the run from the lobby. The tabs make separate WebSocket connections to the same local game server, so they act as two players.

For the intended communication test, talk through Google Meet, a phone call, or another app. The game also has quick Scout callouts and short text messages; voice is not built into the prototype.

## Controls

- **Arrow keys:** Runner movement
- **Shift + arrow key:** Sprint; faster, but raises the security alert
- **E:** Use the keycard when standing next to the locked shutter
- **Scout:** Click a map tile to send a waypoint, or use the quick callouts

## What's included

- Private five-character rooms with one Scout and one Runner
- Different Scout and Runner map views; Runner visibility is revealed as they explore
- Exact square tiles watched by the guard and camera, with walls blocking both sightlines
- Guard has randomized patrol routes and investigates sprint noise; a rising alarm increases guard sight range
- Camera changes direction and sweep timing unpredictably; camera sightings build a persistent alarm
- The bright amber shutter is a required chokepoint; collect the keycard and press E next to it before the package can be picked up
- Team callouts, waypoints and text messages
- Replay and leave-room flow

Room state lives in server memory and is removed when both players leave or the server stops. Accounts, persistence, public matchmaking, voice chat and multiple teams are intentionally out of this first prototype.

## Useful commands

```sh
npm start       # UI and local game server
npm run serve   # production server (after npm run build)
npm run build   # production build of the browser UI
npm run check   # syntax check for the browser and server entry points
```
