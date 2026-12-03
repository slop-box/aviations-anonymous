# Aviations Anonymous

A co-op [Slop Box](https://github.com/slop-box/slopboxhub) party game for 4 or more. Players split into **pilots** and **air traffic controllers** and try to land planes safely at a very chaotic airport.

- **Pilots** fly from a cockpit on their phone. They can't see the map, so they get their runway and gate from a controller.
- **Controllers** watch the whole airport on the TV and track planes on their phones, then talk the pilots down.
- At least half the players, rounded down, must be controllers.

Status: in development, live on Slop Box as a beta. Started from `slop-box/game-template`.

## Run it

```
npm start
```

- On your computer, open `http://localhost:3000/tv` and press **Open a room**.
- On your phone (same Wi-Fi), open `http://<your-computer's-ip>:3000/` and enter the room code, or scan the QR code on the TV page.

There's nothing to install: the game has no dependencies. Run `npm test` before pushing. The publish workflow runs it too, and won't publish if it fails.

## Where things are

- Game rules and state: `server.js`, in the section marked "game state"
- Phone: `public/index.html` and `public/phone.js`
- TV: `public/tv.html` and `public/tv.js`. Keep `public/tv-remote.js` as it is: it handles full screen and the remote's Back button.
- Tests: `test.js` plays a session against the server; `test-landing.js` flies scripted approaches to check landings are a skill

## On Slop Box

The game is in the hub's `games.json`, `docker-compose.yml` and `proxy/Caddyfile` with the id `aviations-anonymous`, listening on port 3000. It saves nothing, so it has no data volume.

- **Push to `main`:** the publish workflow tests the game and publishes `ghcr.io/slop-box/aviations-anonymous`. The server picks it up within a few minutes, but not while games are open at a party.
- **Is my push live?** `/healthz` reports the commit it was built from (`{"ok":true,"version":"<commit>"}`), even while games are closed.
- **Changing how it runs on the server** (a setting, saved data, a port, more memory) needs a pull request on `slop-box/slopboxhub`. Game code changes never do.

## How it fits the Slop Box contract

The full rules are in [GAME_CONTRACT.md](https://github.com/slop-box/slopboxhub/blob/main/GAME_CONTRACT.md).

- **Server:** listens on `$PORT` (default 3000), serves phones at `/` and the TV at `/tv`, and answers `GET /healthz`.
- **Rooms:** the TV opens a room with a 4-letter code, and one server runs several rooms at once. `GET /rooms` lists the open codes, `/?room=<code>` joins a room, and `/tv?new=1` opens a new one straight away. Every screen has a **Leave room** button back to the Slop Box page. On the TV it closes the room for everyone. A room also closes 10 minutes after its last TV goes away (`ROOM_GRACE_SEC` changes that).
- **URLs:** the join QR code uses the address the TV opened (`location.origin`), so it shows `https://aviations-anonymous.<domain>/?room=<code>` behind Slop Box. Set `PUBLIC_URL` to override it.
- **Live updates:** server-sent events (`/events`), with actions sent as `POST /action`. Phones reconnect on their own after locking.
- **Docker:** non-root, the Watchtower label, and a healthcheck.
- **TV browsers:** the browser code avoids newer JavaScript and CSS, so older TV browsers (e.g. LG webOS 6) work.
- **TV remote:** `public/tv-remote.js` makes the first OK press go full screen, and makes Back ask "Press Back again to leave".
