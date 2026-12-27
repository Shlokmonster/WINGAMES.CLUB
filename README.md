<p align="center">
  <img src="docs/readme/hero.png" alt="WinGames: real-time Ludo matchmaking that survives dropped connections and server restarts" width="100%">
</p>

<p align="center">
  <img src="docs/readme/badges/node.svg" alt="Node.js and Express 5">
  <img src="docs/readme/badges/socketio.svg" alt="Socket.IO 4">
  <img src="docs/readme/badges/redis.svg" alt="Redis with Lua scripts">
  <img src="docs/readme/badges/supabase.svg" alt="Supabase and Postgres">
  <img src="docs/readme/badges/react.svg" alt="React 18">
  <img src="docs/readme/badges/tests.svg" alt="67 tests passing">
</p>

<p align="center">
  <a href="https://wingamesludo.netlify.app/"><b>Live site</b></a> &nbsp;·&nbsp;
  <a href="#the-app"><b>The app</b></a> &nbsp;·&nbsp;
  <a href="#how-it-works"><b>How it works</b></a> &nbsp;·&nbsp;
  <a href="#tests"><b>Tests</b></a> &nbsp;·&nbsp;
  <a href="#run-it-on-your-machine"><b>Run it</b></a>
</p>

WinGames pairs two Ludo players, shares the room code, and keeps the match alive when someone's internet drops. The hard part isn't the game. It's making sure one server, two phones and a shaky network always agree on what happened.

## The app

<img src="docs/readme/tour.png" alt="Four phone screens: lobby, matched, ready check and reconnect" width="100%">

## What happens when a player drops out

<img src="docs/readme/reconnect.png" alt="Timeline: a player drops, the server restarts, the player returns at 24 seconds, the room closes at 30 seconds" width="100%">

The deadline lives in Redis instead of the server's memory, so a restart can't lose it. Once a second the server looks for deadlines that have passed. Coming back 1 millisecond early works. Coming back exactly on 30 seconds doesn't.

## How it works

<img src="docs/readme/architecture.png" alt="React app talks to a Node.js server over Socket.IO and REST. The server uses Redis and Supabase" width="100%">

| Problem | Answer | Code |
|---|---|---|
| Two players join the same battle at once | Redis lets only one request remove it from the open list | [`server/index.cjs`](server/index.cjs) |
| Two players enter the quick-match queue together | One Lua script finds an opponent or joins the queue, with no gap between | [`matchmakingQueue.cjs`](server/lib/matchmakingQueue.cjs) |
| Someone double-taps "I'm ready" | The room records the entry once, however many times it arrives | [`redisRooms.cjs`](server/lib/redisRooms.cjs) |
| A fake user ID is sent from the browser | The server ignores it and uses the ID from the verified login token | [`server/index.cjs`](server/index.cjs) |
| Two wallet changes land together | The update only goes through if the balance hasn't changed since it was read | [`wallet.cjs`](server/lib/wallet.cjs) |
| Both players say they won | Nobody is paid until an admin compares the screenshots | [`results.cjs`](server/lib/results.cjs) |

## Tests

They run against a real Redis, and most of them start the real server.

| What is tested | Tests |
|---|:---:|
| Wallet, withdrawals and other API routes | 14 |
| Creating, joining and finishing a match | 13 |
| Reconnecting, deadlines and restarts | 11 |
| Admin decisions and refunds | 11 |
| Matchmaking queue | 8 |
| Login and identity | 5 |
| Saving rooms in Redis | 5 |
| **Total** | **67** |

```bash
npm test     # needs Redis running locally
```

## Folder structure

```
├── src/          React app
├── public/       Icons and PWA files
├── server/       Node.js server
│   ├── index.cjs   Socket.IO events, matches, restarts
│   └── lib/        Rooms, queue, wallet, results, REST routes
├── supabase/     Database schema and migrations (archive/ holds old scripts)
├── tests/        67 tests
└── docs/         README images
```

## Run it on your machine

You need Node.js, Redis and a [Supabase](https://supabase.com) project.

```bash
git clone https://github.com/Shlokmonster/WINGAMES.CLUB.git
cd WINGAMES.CLUB
npm install
```

1. In the Supabase SQL editor, run [`supabase/schema.sql`](supabase/schema.sql), then the two files in [`supabase/migrations`](supabase/migrations) in date order.
2. Create a `.env` file:

```ini
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key   # server only, never in the browser
VITE_BACKEND_URL=http://localhost:3001
REDIS_URL=redis://localhost:6379
```

3. Start both parts in two terminals:

```bash
npm start        # API and Socket.IO on port 3001
npm run dev      # website on port 5173
```

## Good to know

- **It runs as one server.** Running several would need the start-game lock moved from memory into Redis.
- **Redis and Postgres save separately.** If the server crashes between the two, that entry fee needs a manual check.
- **The tests cover the server, not the React screens.** Supabase is replaced by a stand-in, so no real account is touched.
- **It was built for a client and includes wallets and entry fees.** Real-money games are restricted in many places, including India, so check your local law before running it for real users.

<br>

<p align="center">
  Built by <b>Shlok Kadam</b> &nbsp;·&nbsp; <a href="https://shlokkadam.netlify.app">Portfolio</a> &nbsp;·&nbsp; <a href="https://www.linkedin.com/in/shlok-kadam">LinkedIn</a>
</p>
