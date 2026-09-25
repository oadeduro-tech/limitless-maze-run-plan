# LIMITLESS: Maze Run — Multiplayer React Core

This project preserves the original `src/game/GameEngine.ts` as the client-side renderer, local movement predictor, and authoritative-snapshot consumer. Multiplayer is added around it with typed protocol messages, a room manager, a fixed 20 Hz server simulation, room codes, score synchronization, reconnect tokens, and results/rematch state.

## Run locally

```bash
npm install
npm run build
npm run check:server
npm run server
```

The server serves the production client and WebSocket endpoint on port `8787` by default, unless `PORT` is supplied:

```bash
PORT=8787 npm run server
```

Open `http://localhost:8787` in one browser window for a solo run, or in multiple windows for a shared round. Create a room and start immediately with **START SOLO RUN**, or share the five-character code before selecting **START MULTIPLAYER ROUND**.

## Persistent accounts and rankings

Set `DATABASE_URL` to the platform-provided MySQL/TiDB-compatible connection string before starting the server. The server automatically creates the tables for accounts, HttpOnly sessions, rounds, and round scores on startup. The schema reference is available at [`database/schema.mysql.sql`](database/schema.mysql.sql).

The account flow supports lowercase usernames, salted scrypt password hashes, 30-day HttpOnly SameSite sessions, server-side logout revocation, and authenticated identity in WebSocket room joins. Guest play remains available, but only authenticated players are written to the persistent leaderboard.

The HTTP API is:

| Route | Purpose |
|---|---|
| `POST /api/auth/signup` | Create an account and set a session cookie. |
| `POST /api/auth/login` | Authenticate an account and set a session cookie. |
| `POST /api/auth/logout` | Revoke the current session and clear its cookie. |
| `GET /api/me` | Return the current account and database availability. |
| `GET /api/leaderboard` | Return the top 25 all-time players by best score. |

The game persists a completed round in a transaction. Each authenticated player receives a round score, placement, win flag, and room code. The UI includes sign-in/create-account controls, persistent identity, and an all-time leaderboard alongside the live room scoreboard.

## Multiplayer verification

The repository includes two smoke tests that run against a local server:

```bash
node test-ws.mjs
node test-multiplayer.mjs
```

The integration test creates a room, joins a second socket, starts the countdown, and verifies that both clients receive a running authoritative snapshot with multiple players and a server tick.

## Architecture

- `src/game/GameEngine.ts`: existing engine boundary, preserved and extended for remote rendering, local prediction, and reconciliation.
- `src/game/maze.ts`: existing deterministic maze and collision rules.
- `src/network/protocol.ts`: shared typed room, input, snapshot, and results messages.
- `src/network/MultiplayerTransport.ts`: browser WebSocket transport, reconnection, and event boundary.
- `server/index.ts`: authoritative room lifecycle, account-aware room joins, input validation, fixed-tick simulation, scoring, hazards, reconnect grace period, results, auth routes, and leaderboard API.
- `server/db.ts`: MySQL/TiDB persistence, schema bootstrap, password hashing, sessions, round recording, and leaderboard queries.

The browser sends directional intent only. The server owns player coordinates, collisions, shard collection, hazards, scoring, timers, and rankings. A room may start with one player, so multiplayer is optional rather than a prerequisite.

Hard mode begins with two lives. Red hunter orbs are intentionally slower for the first ten seconds so a player has time to learn the maze. At ten seconds, the **Void Slob** monster is released and pursues active players at a higher speed. The supplied black-slime reference is stored in managed WebDev storage and rendered as the monster sprite in the canvas. The client animation loop is guarded against duplicate requestAnimationFrame chains, preventing snapshot-driven jitter and runaway loops.

## Production deployment

Run `npm run build` to produce the browser bundle and bundled server in `dist/`, then run `npm start`. The production process serves the client, REST account endpoints, and the `/ws` WebSocket endpoint from one origin. WebSocket upgrade support and a persistent single process are required for in-memory room state; configure the hosting project for its persistent/reserved server mode and provide `DATABASE_URL` for accounts and rankings.

## New player systems

The opening character-select screen offers four original comic-book-inspired runners: Comet Jack, Night Vesper, Nova Lace, and Star Warden. The selected character is carried into solo rooms and synchronized multiplayer rosters.

After surviving 15 seconds, each runner receives one fireball charge. Press **F** or use the **FIRE** control to fire in the current movement direction and deactivate the nearest hazard in the fireball path. Gems collected after the 15-second threshold increment the late-gem counter and trigger the gothic crystal pickup sound at `/gem-gothic-pickup.mp3`.

The tactical kit is available with **1–5** or the on-screen controls: Speed Boost, Plasma Shot, Shield, Phase, and EMP. Plasma begins with five shots per level. Energy charge rises as gems are collected; at 100%, Shield can be activated to absorb one hit. EMP disrupts nearby opponents and nearby Void Slobs, with one charge per level. A Black Gem appears after ten seconds and grants ten seconds of invincibility. After twenty seconds, the Void Slob multiplies into a second pursuer.

The galaxy background and Void Slob sprite are served from managed WebDev storage so the release stays lightweight and checkpoint-safe.

## Five-level progression

The game now contains five escalating levels. A level advances only after all shards/gems are collected. Levels increase the number and speed of pursuing hazards; the Void Slob is active from level two onward. Clearing a level displays a short trophy animation and grants three fireballs. Fireballs can be cast with **F** or the **CAST** button and deactivate the nearest monster or hunter in the firing direction.

Enemy contact spends one of the player’s two lives and triggers a mini-explosion; the second hit eliminates the runner. The same two-hit lethal collision is enforced by the authoritative multiplayer simulation for each affected player.
