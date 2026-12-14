# WinGames.club — Technical Report: Redis-Backed Socket.IO Reconnection Recovery

## 1. Executive Summary

This report documents the implementation of a production-conscious, Redis-backed Socket.IO reconnection recovery system for **WinGames.club**. The system replaces in-memory room state (`gameRooms`) with persistent Redis storage, enforces Supabase JWT authentication on every Socket.IO connection, protects concurrent room mutations with atomic Redis Lua scripts, and provides a 30-second disconnect grace period that survives Node.js server restarts.

---

## 2. Implementation Decisions

### 2.1 Socket.IO Authentication (`server.cjs`, `src/Pages/PlayGames.jsx`)
- **Handshake middleware (`io.use`):** Every incoming Socket.IO connection must supply a valid Supabase access token in `socket.handshake.auth.token` (or `Authorization: Bearer <token>`). The server validates the token via `supabase.auth.getUser(token)` and binds the verified user ID to `socket.data.userId`.
- **Zero trust in client-supplied IDs:** All Socket.IO handlers (`createBattle`, `joinBattle`, `cancelMatch`, `deleteBattle`, `startGame`, `joinMatchmaking`, `createRoomCode`, `joinWithRoomCode`, `playerReady`, `rejoinRoom`) derive identity exclusively from `socket.data.userId`.
- **Frontend token lifecycle (`PlayGames.jsx`):** `initAuthAndSocket` retrieves the Supabase session before opening Socket.IO, listens to `supabase.auth.onAuthStateChange` to update `socket.auth.token` on `TOKEN_REFRESHED` and disconnect on `SIGNED_OUT`, and caps auth `connect_error` recovery to a single `refreshSession()` attempt.

### 2.2 Redis Room Persistence & Reverse Indexing (`lib/redisRooms.cjs`)
- **`gameRoom:<ROOMCODE>`:** Stores the authoritative JSON room state (`roomCode`, `battleId`, `betAmount`, `status`, `version`, `deductionsProcessed`, `players[]`).
- **`socketRoom:<socketId>`:** Reverse index mapping each active `socket.id` to its `roomCode` for $O(1)$ lookup on `disconnect` without calling Redis `KEYS`.
- **`disconnectDeadlines` (`ZSET`):** Stores `<roomCode>:<socketId>:<disconnectToken>` scored by `reconnectDeadlineMs` (`nowMs + 30000`) for durable, indexed deadline tracking.
- **TTL separation:** `GRACE_PERIOD_MS` (`30000` ms) governs player reconnection deadlines, whereas `ROOM_SAFETY_TTL_SECONDS` (`3600` s) is a 1-hour housekeeping TTL on Redis keys so abandoned rooms do not leak.

### 2.3 Atomic Lua Operations (`lib/redisRooms.cjs`)
All concurrent room transitions run atomically via Redis `EVAL`:
1. **`JOIN_ROOM_LUA` (`joinRoomAtomic`):** Binds the joiner slot, updates `socketRoom:<socketId>`, and rejects a third unrelated user with `ROOM_FULL`.
2. **`PLAYER_READY_LUA` (`markPlayerReadyAndClaimDeductions`):** Enforces `p.socketId == socketId` (`SOCKET_NOT_CURRENT` for stale sockets), marks `ready = true`, transitions `status = 'active'` when all players are ready, and atomically claims `deductionsProcessed = true` (`shouldDeduct = true`) at most once.
3. **`MARK_DISCONNECTED_LUA` (`markPlayerDisconnected`):** Verifies `p.socketId == socketId`, deletes `socketRoom:<socketId>` only after validation, sets `disconnected = true`, stores `disconnectToken` and `reconnectDeadlineMs`, and adds the deadline to `disconnectDeadlines`.
4. **`REBIND_PLAYER_SOCKET_LUA` (`rebindPlayerSocket`):** Verifies room membership (`NOT_A_MEMBER`) and enforces `nowMs >= reconnectDeadlineMs` (`GRACE_PERIOD_EXPIRED`) *before* mutating any state; otherwise atomically removes the old `socketRoom` and `disconnectDeadlines` entry, binds `newSocketId`, clears disconnect metadata, and increments `room.version`.
5. **`EXPIRE_DISCONNECT_LUA` (`expireDisconnectIfStillPending`):** Verifies `p.socketId == oldSocketId`, `p.disconnectToken == disconnectToken`, `p.connected == false`, and `nowMs >= deadlineMs` before marking `room.status = 'abandoned'`, removing the `disconnectDeadlines` entry, and cleaning up `socketRoom:*` keys still pointing to that room.

### 2.4 Server Restart Recovery & Frontend Restoration
- On startup, `startServer()` runs `processDueDisconnectExpiries()` and starts a 1-second `ZRANGEBYSCORE` sweep (`expirySweepTimer`) so overdue rooms expire even if Node.js restarts during a 30-second grace period.
- On reconnect, `PlayGames.jsx` emits `rejoinRoom` using the `roomCode` persisted in `localStorage` (`matchedGameRoom`), restores state from the server's authoritative `roomSnapshot`, and displays `isReconnecting` / `opponentDisconnectedInfo` banners.

---

## 3. Test Results

All automated checks were executed against the real `server.cjs` Socket.IO server and a real local Redis instance (`redis-cli ping` → `PONG`):

| Command | Result | Scope |
|---|---|---|
| `node -c lib/redisRooms.cjs && node -c server.cjs` | **Passed (exit 0)** | Syntax validation |
| `npm test` (`node --test tests/*.test.mjs`) | **29 / 29 passed** (`1.87s`) | `tests/auth.test.mjs` (12), `tests/roomPersistence.test.mjs` (6), `tests/reconnection.test.mjs` (11) |
| `npm run build` | **Passed (`1.17s`)** | Vite production bundle (`PlayGames.jsx`) |
| `git diff --check` | **Passed (exit 0)** | Whitespace and conflict-marker check |

Key verified behaviors:
- Missing, invalid, and expired tokens are rejected; `socket.data.userId` prevents client-side `userId` impersonation.
- `startGame` is idempotent and serializes cross-battle `roomCode` collisions.
- Room state and ready status survive a Node.js server restart.
- Reconnecting `1ms` before the 30-second deadline succeeds; reconnecting at the exact 30-second deadline fails with `GRACE_PERIOD_EXPIRED` even before the 1-second sweep runs.
- Stale sockets cannot mark ready (`SOCKET_NOT_CURRENT`) or disconnect a rebound session, and stale expiry timers cannot abandon recovered rooms.
- Reconnection and repeated `playerReady` do not trigger duplicate wallet deductions (`deductionsProcessed: true` preserved).

---

## 4. Remaining Limitations

1. **Single-process `startGameLocks`:** `startGameLocks` is an in-memory `Map` within a single Node.js process; multi-instance horizontal scaling would require a distributed Redis lock.
2. **No distributed two-phase commit between Redis and Supabase:** `deductionsProcessed` in Redis prevents repeated deduction triggers, but Redis and Supabase do not share an atomic transaction; if Node.js crashes after Redis sets `deductionsProcessed = true` and before Supabase finishes updating `wallets`, manual reconciliation would be required (no `idempotency_key` column was added to `wallet_transactions`).
3. **In-memory matchmaking queue:** `waitingPlayers` (legacy `joinMatchmaking`) remains an in-memory `Map`.
4. **Test-harness stubs:** Automated tests stub `supabase.auth.getUser` and `supabase.from` for deterministic execution without live Supabase credentials or mutating real balances; frontend React UI behavior is verified via `npm run build` rather than a React DOM test runner.
