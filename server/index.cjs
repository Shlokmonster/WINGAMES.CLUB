require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Redis = require('redis');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const { v4: uuidv4 } = require('uuid');
const {
  GRACE_PERIOD_MS,
  ROOM_SAFETY_TTL_SECONDS,
  normalizeRoomCode,
  getRoom,
  saveNewRoom,
  deleteRoom,
  getRoomCodeBySocket,
  markPlayerReadyAndClaimDeductions,
  markPlayerDisconnected,
  rebindPlayerSocket,
  expireDisconnectIfStillPending,
  getDueDisconnectExpiries
} = require('./lib/redisRooms.cjs');
const matchmakingQueue = require('./lib/matchmakingQueue.cjs');
const { registerHttpApi } = require('./lib/httpApi.cjs');
const { debitWallet, creditWallet, getBalance } = require('./lib/wallet.cjs');

// Initialize Express app
const app = express();

// Configure CORS
const allowedOrigins = [
  'https://wingames.club',        // production (main domain)
  'https://ludonews.netlify.app', // old production (if still needed)
  'https://wingamesludo.netlify.app', // new Netlify URL
  'http://localhost:5173',       // local dev (default port)
  'http://localhost:5174'        // local dev (alternative port)
];

const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps, curl, or server-to-server)
    if (!origin) return callback(null, true);
    
    const isAllowed = allowedOrigins.includes(origin) || 
                      origin.startsWith('http://localhost:') || 
                      origin.endsWith('netlify.app') || 
                      origin.endsWith('wingames.club');
                      
    if (isAllowed) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));

app.use(express.json());

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.IO with CORS
const io = new Server(server, {
  cors: corsOptions,
  transports: ['websocket', 'polling'],
  allowEIO3: true
});

// Initialize Redis client
const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const isSecureRedis = redisUrl.startsWith('rediss://');

const redisClient = Redis.createClient({
  url: redisUrl,
  socket: isSecureRedis ? {
    tls: true,
    rejectUnauthorized: false // necessary for Render/external Redis providers
  } : {}
});

// Error handling is mandatory for Redis v4+ to prevent crash on connection failure/drop
redisClient.on('error', (err) => {
  console.error('Redis Client Error:', err);
});

// Connect to Redis helper (idempotent for server startup and tests)
async function ensureRedisConnected() {
  if (!redisClient.isOpen) {
    await redisClient.connect();
    console.log('Connected to Redis');
  }
}

if (require.main === module) {
  ensureRedisConnected().catch((err) => {
    console.error('Failed to connect to Redis on startup:', err);
  });
}

// Initialize Supabase client (service role: server-side only, bypasses RLS)
const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://your-supabase-url.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || 'your-supabase-key';
const supabase = createClient(supabaseUrl, supabaseKey);

// ---------------------------------------------------------------------------
// Business rules
// ---------------------------------------------------------------------------
const MIN_BATTLE_STAKE = 50;
const MAX_BATTLE_STAKE = 100000;
const PRIZE_MULTIPLIER = 2;          // winner takes 2× the entry fee
const ROOM_CODE_TIMEOUT_MS = 180 * 1000;   // creator must share the Ludo King code within 3 minutes
const READY_TIMEOUT_MS = 15 * 60 * 1000;   // a matched battle that never starts is cleared after 15 minutes
// A game leaves "Live battles" when both players report the result or an admin settles it
// (server/lib/results.cjs → removeRunningBattleForGame). If nobody reports, it drops off after an hour.
const RUNNING_BATTLE_TTL_MS = 60 * 60 * 1000;
const OPEN_BATTLE_OFFLINE_GRACE_MS = 30 * 1000; // open battle is removed once its creator is offline this long
const ROOM_CODE_RE = /^[A-Z0-9]{4,12}$/;

const isValidStake = (v) => Number.isInteger(v) && v >= MIN_BATTLE_STAKE && v <= MAX_BATTLE_STAKE;
const cleanName = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 32) : 'Player');

// ---------------------------------------------------------------------------
// Runtime clock & timers (injectable for deterministic tests)
// ---------------------------------------------------------------------------
let activeGracePeriodMs = GRACE_PERIOD_MS;
let activeNowFn = () => Date.now();
const pendingGraceTimers = new Set();
let expirySweepTimer = null;
let battleSweepTimer = null;

// In-process locks, acquired in sorted order to avoid deadlocks
const locks = new Map();
async function withLocks(keys, fn) {
  const releases = [];
  for (const key of [...new Set(keys)].sort()) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const chained = previous.then(() => current);
    locks.set(key, chained);
    await previous;
    releases.push(() => {
      release();
      if (locks.get(key) === chained) locks.delete(key);
    });
  }
  try {
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i -= 1) releases[i]();
  }
}

// ---------------------------------------------------------------------------
// Battle storage (Redis hashes: openBattles → matchedBattles → runningBattles)
// ---------------------------------------------------------------------------
const parseAll = (hash) => Object.values(hash).map((v) => JSON.parse(v));
const getAllOpenBattles = async () => parseAll(await redisClient.hGetAll('openBattles'));
const getAllMatchedBattles = async () => parseAll(await redisClient.hGetAll('matchedBattles'));
const getAllRunningBattles = async () => parseAll(await redisClient.hGetAll('runningBattles'));

async function getBattle(hash, id) {
  if (!id) return null;
  const raw = await redisClient.hGet(hash, id);
  return raw ? JSON.parse(raw) : null;
}
const saveBattle = (hash, battle) => redisClient.hSet(hash, battle.id, JSON.stringify(battle));

const isParticipant = (battle, userId) =>
  Boolean(battle && ((battle.creator && battle.creator.userId === userId) || (battle.opponent && battle.opponent.userId === userId)));

async function findMatchedBattleForUser(userId) {
  return (await getAllMatchedBattles()).find((b) => isParticipant(b, userId)) || null;
}

async function broadcastOpenBattles() {
  io.emit('openBattlesUpdate', { openBattles: await getAllOpenBattles() });
}

async function broadcastRunningBattles() {
  const [runningBattles, matchedBattles] = await Promise.all([getAllRunningBattles(), getAllMatchedBattles()]);
  io.emit('runningBattlesUpdate', { runningBattles, matchedBattles });
}

/** Remove a user's open battles and quick-match entry once they are committed to a match. */
async function releaseUserFromLobby(userId) {
  const open = await getAllOpenBattles();
  let removed = 0;
  for (const b of open) {
    if (b.creator && b.creator.userId === userId) removed += await redisClient.hDel('openBattles', b.id);
  }
  await matchmakingQueue.leaveQueue(redisClient, userId);
  return removed;
}

/** Prefer the socket we stored; fall back to any live socket of this user (they may have reconnected). */
function currentSocketId(userId, preferredSocketId) {
  const preferred = preferredSocketId && io.sockets.sockets.get(preferredSocketId);
  if (preferred && preferred.data.userId === userId) return preferredSocketId;
  for (const [id, s] of io.sockets.sockets) {
    if (s.data.userId === userId) return id;
  }
  return preferredSocketId || null;
}

function emitToBattle(battle, event, payload) {
  for (const p of [battle.creator, battle.opponent]) {
    if (!p) continue;
    const sid = currentSocketId(p.userId, p.socketId);
    if (sid) io.to(sid).emit(event, payload);
  }
}

/**
 * Move a battle into the 'matched' state and tell both players.
 * The battle creator shares the Ludo King room code; the joiner waits for it.
 * Used by joinBattle (open battle list) and joinMatchmaking (quick match).
 */
async function storeAndAnnounceMatch(battle, joiner) {
  const matchedBattle = {
    ...battle,
    status: 'matched',
    opponent: joiner,
    matchedAt: new Date(activeNowFn()).toISOString(),
    roomCode: null,
  };
  await saveBattle('matchedBattles', matchedBattle);
  await Promise.all([releaseUserFromLobby(battle.creator.userId), releaseUserFromLobby(joiner.userId)]);

  const view = (role) => ({
    ...matchedBattle,
    viewerRole: role,
    isRoomCodeCreator: role === 'creator',
    roomCodeDeadline: new Date(activeNowFn() + ROOM_CODE_TIMEOUT_MS).toISOString(),
    opponent: role === 'creator'
      ? { userId: joiner.userId, username: joiner.username, socketId: joiner.socketId }
      : { userId: battle.creator.userId, username: battle.creator.username, socketId: battle.creator.socketId },
  });
  io.to(battle.creator.socketId).emit('battleMatched', { battle: view('creator') });
  io.to(joiner.socketId).emit('battleMatched', { battle: view('joiner') });

  await broadcastOpenBattles();
  return matchedBattle;
}

/** End a matched battle that never started (cancel, timeout, abandon, failed charge). Nobody has paid yet. */
async function closeMatchedBattle(battle, { reason, message }) {
  const removed = await redisClient.hDel('matchedBattles', battle.id);
  if (battle.roomCode) await deleteRoom(redisClient, battle.roomCode);
  if (removed) emitToBattle(battle, 'matchCancelled', { battleId: battle.id, reason, message });
  await broadcastRunningBattles();
  return removed === 1;
}

const isUserOnline = (userId) => {
  for (const s of io.sockets.sockets.values()) if (s.data.userId === userId) return true;
  return false;
};
const openBattleOfflineSince = new Map(); // battleId -> first time we saw its creator offline

/**
 * Housekeeping, every 15s:
 *  - open battles whose creator left the site (can't be joined anyway)
 *  - matched battles whose room code or ready step timed out
 *  - old entries in the live battles list
 */
async function sweepStaleMatchedBattles({ offlineGraceMs = OPEN_BATTLE_OFFLINE_GRACE_MS } = {}) {
  if (!redisClient.isOpen) return;
  const now = activeNowFn();

  let openChanged = false;
  const open = await getAllOpenBattles();
  const openIds = new Set(open.map((b) => b.id));
  for (const id of openBattleOfflineSince.keys()) if (!openIds.has(id)) openBattleOfflineSince.delete(id);
  for (const battle of open) {
    if (isUserOnline(battle.creator?.userId)) {
      openBattleOfflineSince.delete(battle.id);
      continue;
    }
    const since = openBattleOfflineSince.get(battle.id) ?? now;
    openBattleOfflineSince.set(battle.id, since);
    if (now - since >= offlineGraceMs) {
      openChanged = (await redisClient.hDel('openBattles', battle.id)) === 1 || openChanged;
      openBattleOfflineSince.delete(battle.id);
    }
  }
  if (openChanged) await broadcastOpenBattles();

  for (const battle of await getAllMatchedBattles()) {
    const age = now - new Date(battle.matchedAt || 0).getTime();
    if (!battle.roomCode && age > ROOM_CODE_TIMEOUT_MS + 5000) {
      await closeMatchedBattle(battle, { reason: 'ROOM_CODE_TIMEOUT', message: 'Room code was not shared in time. Match cancelled — no money was deducted.' });
    } else if (battle.roomCode && age > READY_TIMEOUT_MS) {
      await closeMatchedBattle(battle, { reason: 'READY_TIMEOUT', message: 'Players did not get ready in time. Match cancelled — no money was deducted.' });
    }
  }
  let runningChanged = false;
  for (const battle of await getAllRunningBattles()) {
    const startedAt = new Date(battle.startedAt || battle.matchedAt || 0).getTime();
    if (now - startedAt > RUNNING_BATTLE_TTL_MS) runningChanged = (await redisClient.hDel('runningBattles', battle.id)) === 1 || runningChanged;
  }
  if (runningChanged) await broadcastRunningBattles(); // open lobbies drop it right away
}

/** The game is over (both reported, or settled by an admin): take it off "Live battles". */
async function removeRunningBattleForGame(gameId) {
  if (!gameId || !redisClient.isOpen) return;
  let removed = false;
  for (const battle of await getAllRunningBattles()) {
    if (battle.gameId === gameId) removed = (await redisClient.hDel('runningBattles', battle.id)) === 1 || removed;
  }
  if (removed) await broadcastRunningBattles();
}
require('./lib/results.cjs').setGameFinishedHook(removeRunningBattleForGame);

// ---------------------------------------------------------------------------
// Disconnect grace period expiry
// ---------------------------------------------------------------------------
async function handleGracePeriodExpiry(roomCode, oldSocketId, disconnectToken) {
  const result = await expireDisconnectIfStillPending(redisClient, roomCode, {
    oldSocketId,
    disconnectToken,
    nowMs: activeNowFn()
  }, ROOM_SAFETY_TTL_SECONDS);

  if (!result.expired) return result;

  const gameRoom = result.room;
  const expiredPlayer = result.player;
  const payload = {
    roomCode: gameRoom.roomCode,
    userId: expiredPlayer?.userId,
    username: expiredPlayer?.username,
    message: `${expiredPlayer?.username || 'Opponent'} did not reconnect within 30 seconds. Match cancelled — no money was deducted.`
  };

  // The game had not started (rooms stop tracking disconnects once both are ready), so nobody paid.
  if (gameRoom.battleId) await redisClient.hDel('matchedBattles', gameRoom.battleId);

  io.to(`game_${gameRoom.roomCode}`).emit('roomAbandoned', payload);
  for (const p of gameRoom.players || []) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('roomAbandoned', payload);
  }
  await broadcastRunningBattles();
  return result;
}

async function processDueDisconnectExpiries() {
  if (!redisClient.isOpen) return [];
  const due = await getDueDisconnectExpiries(redisClient, activeNowFn());
  const results = [];
  for (const item of due) {
    try {
      results.push(await handleGracePeriodExpiry(item.roomCode, item.oldSocketId, item.disconnectToken));
    } catch (err) {
      console.error('Error processing due disconnect expiry:', err);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Money: entry fees are taken only when both players are ready
// ---------------------------------------------------------------------------
async function chargeEntryFees(gameRoom) {
  const fee = Number(gameRoom.betAmount) || 0;
  const charged = [];
  for (const player of gameRoom.players) {
    const result = await debitWallet(supabase, player.userId, fee, { countAsBet: true });
    if (!result.ok) {
      // Give back anything already taken, then report who could not pay.
      for (const c of charged) {
        const refund = await creditWallet(supabase, c.player.userId, fee);
        if (!refund.ok) console.error(`CRITICAL: refund of ₹${fee} to ${c.player.userId} failed`, refund);
      }
      return { ok: false, player, reason: result.reason };
    }
    charged.push({ player, balance: result.balance });
  }

  const now = new Date().toISOString();
  const { error } = await supabase.from('wallet_transactions').insert(charged.map((c) => ({
    user_id: c.player.userId,
    amount: fee,
    type: 'bet',
    description: `Entry fee for Ludo game ${gameRoom.roomCode}`,
    status: 'completed',
    created_at: now,
    balance_after: c.balance,
    metadata: { room_code: gameRoom.roomCode, battle_id: gameRoom.battleId || null },
  })));
  if (error) console.error('Failed to record entry fee transactions:', error);
  return { ok: true };
}

async function storeGameInSupabase(gameRoom) {
  try {
    const { data, error } = await supabase
      .from('games')
      .insert([{
        room_code: gameRoom.roomCode,
        bet_amount: Number(gameRoom.betAmount) || 0,
        status: 'active',
        created_at: new Date().toISOString(),
        game_type: 'ludo',
        game_data: {
          battle_id: gameRoom.battleId || null,
          players: gameRoom.players.map((p) => ({ user_id: p.userId, username: p.username }))
        }
      }])
      .select('id');
    if (error) throw error;

    const gameId = data?.[0]?.id;
    if (gameId) {
      const { error: playersError } = await supabase.from('game_players').insert(gameRoom.players.map((p, idx) => ({
        game_id: gameId,
        user_id: p.userId,
        username: p.username,
        position: idx + 1,
        ready: true
      })));
      if (playersError) console.error('Error storing game players in Supabase:', playersError);
    }
    return gameId || null;
  } catch (error) {
    console.error('Error storing game in Supabase:', error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Socket.IO authentication: every socket is tied to a verified Supabase user
// ---------------------------------------------------------------------------
io.use(async (socket, next) => {
  try {
    const authHeader = socket.handshake?.headers?.authorization;
    const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : null;
    const rawToken = socket.handshake?.auth?.token || bearerToken;
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';

    if (!token) {
      return next(new Error('Authentication required: missing access token.'));
    }

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data || !data.user || !data.user.id) {
      return next(new Error('Authentication failed: invalid or expired access token.'));
    }

    socket.data.userId = data.user.id;
    socket.data.userEmail = data.user.email || null;
    return next();
  } catch (err) {
    console.error('Socket authentication error:', err);
    return next(new Error('Authentication failed: unable to verify token.'));
  }
});

// ---------------------------------------------------------------------------
// Socket handlers
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  const userId = socket.data.userId;

  // Wrap a handler so an unexpected error is logged and reported instead of crashing silently
  const on = (event, errorEvent, handler) => {
    socket.on(event, async (payload = {}) => {
      try {
        await handler(payload || {});
      } catch (err) {
        console.error(`Error in ${event}:`, err);
        socket.emit(errorEvent, { message: 'Something went wrong on the server. Please try again.' });
      }
    });
  };

  // --- CREATE BATTLE ---
  on('createBattle', 'battleError', async ({ username, entryFee, comment }) => {
    const stake = Number(entryFee);
    if (!isValidStake(stake)) {
      socket.emit('battleError', { message: `Stake must be a whole number of at least ₹${MIN_BATTLE_STAKE}.` });
      return;
    }
    if (await findMatchedBattleForUser(userId)) {
      socket.emit('battleError', { message: 'Finish or cancel your current match first.' });
      return;
    }
    if ((await getAllOpenBattles()).some((b) => b.creator?.userId === userId)) {
      socket.emit('battleError', { message: 'You already have an open battle. Delete it to create a new one.' });
      return;
    }
    const balance = await getBalance(supabase, userId);
    if (balance === null || balance < stake) {
      socket.emit('battleError', { message: 'Insufficient wallet balance to create this battle.' });
      return;
    }

    const battle = {
      id: uuidv4(),
      creator: { userId, username: cleanName(username), socketId: socket.id },
      entryFee: stake,
      prize: stake * PRIZE_MULTIPLIER,
      comment: typeof comment === 'string' ? comment.trim().slice(0, 80) : '',
      status: 'open',
      createdAt: new Date(activeNowFn()).toISOString(),
    };
    await saveBattle('openBattles', battle);
    socket.emit('battleCreated', { battle });
    await broadcastOpenBattles();
  });

  on('getOpenBattles', 'battleError', async () => {
    socket.emit('openBattlesUpdate', { openBattles: await getAllOpenBattles() });
  });

  on('getRunningBattles', 'battleError', async () => {
    const [runningBattles, matchedBattles] = await Promise.all([getAllRunningBattles(), getAllMatchedBattles()]);
    socket.emit('runningBattlesUpdate', { runningBattles, matchedBattles });
  });

  // --- JOIN BATTLE (from the open battles list) ---
  on('joinBattle', 'battleError', async ({ battleId, username }) => {
    const battle = await getBattle('openBattles', battleId);
    if (!battle) {
      socket.emit('battleError', { message: 'Battle not found or already joined.' });
      return;
    }
    if (battle.creator.userId === userId) {
      socket.emit('battleError', { message: 'You cannot join your own battle.' });
      return;
    }
    if (await findMatchedBattleForUser(userId)) {
      socket.emit('battleError', { message: 'Finish or cancel your current match first.' });
      return;
    }

    const [joinerBalance, creatorBalance] = await Promise.all([
      getBalance(supabase, userId),
      getBalance(supabase, battle.creator.userId),
    ]);
    if (joinerBalance === null || joinerBalance < battle.entryFee) {
      socket.emit('battleError', { message: 'Insufficient wallet balance to join this battle.' });
      return;
    }
    if (creatorBalance === null || creatorBalance < battle.entryFee) {
      // The creator can no longer pay: this battle can never start, so remove it.
      console.warn(`[joinBattle] removing battle ${battleId}: creator balance ${creatorBalance} < ${battle.entryFee}`);
      await redisClient.hDel('openBattles', battleId);
      await broadcastOpenBattles();
      socket.emit('battleError', { message: 'This battle is no longer available. Try another one.' });
      return;
    }
    const creatorSocketId = currentSocketId(battle.creator.userId, battle.creator.socketId);
    if (!creatorSocketId || !io.sockets.sockets.has(creatorSocketId)) {
      // Possibly just refreshing; keep the battle (the sweeper removes it if they really left).
      console.warn(`[joinBattle] creator of ${battleId} is offline right now`);
      socket.emit('battleError', { message: 'The creator of this battle is offline right now. Try again in a moment.' });
      return;
    }

    // Atomic claim: only one joiner can remove the battle from the open list.
    if ((await redisClient.hDel('openBattles', battleId)) !== 1) {
      socket.emit('battleError', { message: 'Someone else joined this battle first.' });
      return;
    }
    battle.creator.socketId = creatorSocketId;
    await storeAndAnnounceMatch(battle, { userId, username: cleanName(username), socketId: socket.id });
  });

  // --- DELETE OPEN BATTLE ---
  on('deleteBattle', 'battleError', async ({ battleId }) => {
    const battle = await getBattle('openBattles', battleId);
    if (!battle) {
      socket.emit('battleError', { message: 'Battle not found.' });
      return;
    }
    if (battle.creator.userId !== userId) {
      socket.emit('battleError', { message: 'You can only delete battles you created.' });
      return;
    }
    await redisClient.hDel('openBattles', battleId);
    socket.emit('battleDeleted', { battleId });
    await broadcastOpenBattles();
  });

  // --- CANCEL A MATCH (before the game starts) ---
  on('cancelMatch', 'battleError', async ({ battleId }) => {
    const battle = await getBattle('matchedBattles', battleId);
    if (!battle) {
      socket.emit('battleError', { message: 'Could not cancel match. It may have already started or ended.' });
      return;
    }
    if (!isParticipant(battle, userId)) {
      socket.emit('battleError', { message: 'You are not authorized to cancel this match.' });
      return;
    }
    if (battle.roomCode) {
      const room = await getRoom(redisClient, battle.roomCode);
      if (room && room.status === 'active') {
        socket.emit('battleError', { message: 'The game has already started and can no longer be cancelled.' });
        return;
      }
    }
    const who = battle.creator.userId === userId ? battle.creator.username : battle.opponent.username;
    await closeMatchedBattle(battle, { reason: 'CANCELLED', message: `Match cancelled by ${who}. No money was deducted.` });
  });

  // --- QUICK MATCH (centre Play button) ---
  // Pairs players at the same stake through a Redis queue, then hands off to the
  // same matched-battle flow as joining from the open battles list.
  on('joinMatchmaking', 'matchmakingError', async ({ username, betAmount }) => {
    const stake = Number(betAmount);
    if (!isValidStake(stake)) {
      socket.emit('matchmakingError', { message: `Stake must be a whole number of at least ₹${MIN_BATTLE_STAKE}.` });
      return;
    }
    if (await findMatchedBattleForUser(userId)) {
      socket.emit('matchmakingError', { message: 'Finish or cancel your current match first.' });
      return;
    }
    const name = cleanName(username);
    const myBalance = await getBalance(supabase, userId);
    if (myBalance === null || myBalance < stake) {
      socket.emit('matchmakingError', { message: 'Insufficient wallet balance for this stake.' });
      return;
    }

    // Pop candidates until we find one that is still connected and can afford the stake.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const opponent = await matchmakingQueue.joinOrPair(redisClient, { userId, username: name, socketId: socket.id, stake });
      if (!opponent) {
        socket.emit('waitingForMatch', { message: 'Waiting for an opponent...', stake });
        return;
      }

      const opponentSocket = io.sockets.sockets.get(opponent.socketId);
      if (!opponentSocket || opponentSocket.data.userId !== opponent.userId) continue; // stale entry

      const opponentBalance = await getBalance(supabase, opponent.userId);
      if (opponentBalance === null || opponentBalance < stake) {
        opponentSocket.emit('matchmakingError', { message: 'Your balance is too low for this stake. Add money and try again.' });
        opponentSocket.emit('matchmakingLeft');
        continue;
      }

      // The player who waited longest creates the Ludo King room.
      const battle = {
        id: uuidv4(),
        creator: { userId: opponent.userId, username: opponent.username, socketId: opponent.socketId },
        entryFee: stake,
        prize: stake * PRIZE_MULTIPLIER,
        comment: 'Quick match',
        source: 'quickMatch',
        status: 'open',
        createdAt: new Date(opponent.joinedAt || activeNowFn()).toISOString(),
      };
      await storeAndAnnounceMatch(battle, { userId, username: name, socketId: socket.id });
      return;
    }

    socket.emit('waitingForMatch', { message: 'Waiting for an opponent...', stake });
  });

  on('leaveMatchmaking', 'matchmakingError', async () => {
    await matchmakingQueue.leaveQueue(redisClient, userId, socket.id);
    socket.emit('matchmakingLeft');
  });

  // --- ROOM CODE: the battle creator shares the Ludo King code ---
  // Everything about the room (stake, players) comes from the stored battle,
  // never from the browser.
  on('createRoomCode', 'roomError', async ({ battleId, roomCode }) => {
    const code = normalizeRoomCode(roomCode);
    if (!ROOM_CODE_RE.test(code)) {
      socket.emit('roomError', { message: 'Enter the room code exactly as shown in Ludo King.' });
      return;
    }

    await withLocks([`battle:${battleId}`, `room:${code}`], async () => {
      const battle = await getBattle('matchedBattles', battleId);
      if (!battle) {
        socket.emit('roomError', { message: 'This match is no longer active.' });
        return;
      }
      if (battle.creator.userId !== userId) {
        socket.emit('roomError', { message: 'Only the battle creator can share the room code.' });
        return;
      }

      const gameId = `game_${code}`;
      const opponentSocketId = currentSocketId(battle.opponent.userId, battle.opponent.socketId);

      if (battle.roomCode === code) {
        // Repeat of the same code (e.g. double tap): just resend.
        socket.join(gameId);
        socket.emit('roomCreated', { roomCode: code, message: 'Room code shared. Waiting for your opponent...' });
        if (opponentSocketId) io.to(opponentSocketId).emit('roomCodeAvailable', { roomCode: code, battleId });
        return;
      }

      if (battle.roomCode) {
        // Creator corrected a typo: allowed only while nobody is ready yet.
        const oldRoom = await getRoom(redisClient, battle.roomCode);
        if (oldRoom && oldRoom.players.some((p) => p.ready)) {
          socket.emit('roomError', { message: 'A player is already ready — the room code can no longer be changed.' });
          return;
        }
        await deleteRoom(redisClient, battle.roomCode);
      }

      const existing = await getRoom(redisClient, code);
      if (existing && existing.status !== 'abandoned' && existing.status !== 'cancelled') {
        socket.emit('roomError', { message: 'That room code is already in use by another match.' });
        return;
      }

      await saveNewRoom(redisClient, {
        battleId,
        roomCode: code,
        betAmount: battle.entryFee,
        status: 'waiting',
        players: [
          { userId, username: battle.creator.username, socketId: socket.id, ready: false, isCreator: true },
          { userId: battle.opponent.userId, username: battle.opponent.username, socketId: opponentSocketId, ready: false, isCreator: false }
        ],
        createdAt: new Date().toISOString()
      });

      battle.roomCode = code;
      battle.codeSharedAt = new Date(activeNowFn()).toISOString();
      battle.creator.socketId = socket.id;
      battle.opponent.socketId = opponentSocketId;
      await saveBattle('matchedBattles', battle);

      socket.join(gameId);
      if (opponentSocketId) io.in(opponentSocketId).socketsJoin(gameId);

      socket.emit('roomCreated', { roomCode: code, message: 'Room code shared. Waiting for your opponent...' });
      if (opponentSocketId) {
        io.to(opponentSocketId).emit('roomCodeAvailable', {
          roomCode: code,
          battleId,
          message: 'Opponent has created the room. Join it in Ludo King, then tap Ready.'
        });
      }
    });
  });

  // --- READY: when both are ready, fees are taken and the game starts ---
  on('playerReady', 'roomError', async ({ roomCode }) => {
    const code = normalizeRoomCode(roomCode);
    const readyResult = await markPlayerReadyAndClaimDeductions(redisClient, code, { userId, socketId: socket.id });
    if (!readyResult.ok) {
      if (readyResult.reason !== 'SOCKET_NOT_CURRENT') {
        socket.emit('roomError', { message: 'This room is no longer active.' });
      }
      return;
    }

    const { room: gameRoom, playerIndex, allPlayersReady, shouldDeduct } = readyResult;
    const currentPlayer = gameRoom.players[playerIndex];
    const opponent = gameRoom.players[playerIndex === 0 ? 1 : 0];
    const readyStatusUpdate = {
      roomCode: code,
      currentPlayer: { userId: currentPlayer.userId, username: currentPlayer.username, isReady: currentPlayer.ready, isCreator: currentPlayer.isCreator },
      opponent: { userId: opponent.userId, username: opponent.username, isReady: opponent.ready, isCreator: opponent.isCreator },
      allPlayersReady,
      timestamp: new Date().toISOString()
    };
    for (const p of [currentPlayer, opponent]) {
      if (p.socketId) io.to(p.socketId).emit('directReadyUpdate', readyStatusUpdate);
    }

    if (!allPlayersReady) return;

    const gameStartFor = (me, other) => ({
      message: 'Both players are ready! Game is starting...',
      gameId: gameRoom.roomCode,
      roomCode: gameRoom.roomCode,
      betAmount: Number(gameRoom.betAmount) || 0,
      opponent: { userId: other.userId, username: other.username },
    });

    if (!shouldDeduct) {
      // Already started (repeat ready / reconnect): resend the start signal to this player only.
      socket.emit('gameStart', gameStartFor(currentPlayer, opponent));
      return;
    }

    const battle = await getBattle('matchedBattles', gameRoom.battleId);
    const charge = await chargeEntryFees(gameRoom);
    if (!charge.ok) {
      const name = charge.player.username || 'A player';
      const message = charge.reason === 'INSUFFICIENT'
        ? `${name} doesn't have enough balance. Match cancelled — nobody was charged.`
        : 'Could not take the entry fees. Match cancelled — nobody was charged.';
      await saveNewRoom(redisClient, { ...gameRoom, status: 'cancelled' }, 60);
      if (battle) {
        await closeMatchedBattle(battle, { reason: 'PAYMENT_FAILED', message });
      } else {
        for (const p of gameRoom.players) if (p.socketId) io.to(p.socketId).emit('matchCancelled', { reason: 'PAYMENT_FAILED', message });
      }
      return;
    }

    const supabaseGameId = await storeGameInSupabase(gameRoom);

    for (const [me, other] of [[gameRoom.players[0], gameRoom.players[1]], [gameRoom.players[1], gameRoom.players[0]]]) {
      if (me.socketId) io.to(me.socketId).emit('gameStart', gameStartFor(me, other));
    }

    if (battle) {
      await redisClient.hDel('matchedBattles', battle.id);
      await saveBattle('runningBattles', {
        ...battle,
        status: 'running',
        roomCode: gameRoom.roomCode,
        gameId: supabaseGameId,
        startedAt: new Date(activeNowFn()).toISOString(),
      });
    }
    await broadcastRunningBattles();
  });

  // --- RECONNECT into an existing room ---
  on('rejoinRoom', 'rejoinError', async ({ roomCode }) => {
    const code = normalizeRoomCode(roomCode);
    if (!code) {
      socket.emit('rejoinError', { reason: 'INVALID_ROOM_CODE', message: 'Room code is required to rejoin.' });
      return;
    }

    const rebindResult = await rebindPlayerSocket(redisClient, code, {
      userId,
      newSocketId: socket.id,
      nowMs: activeNowFn()
    }, ROOM_SAFETY_TTL_SECONDS);

    if (!rebindResult.ok) {
      socket.emit('rejoinError', {
        roomCode: code,
        reason: rebindResult.reason,
        message:
          rebindResult.reason === 'NOT_A_MEMBER' ? 'You are not a participant in this room.'
            : rebindResult.reason === 'GRACE_PERIOD_EXPIRED' ? 'Reconnect grace period expired.'
              : rebindResult.reason === 'ROOM_CLOSED' ? 'This room has already been closed or abandoned.'
                : 'Room not found or expired.'
      });
      return;
    }

    const gameRoom = rebindResult.room;
    socket.join(`game_${gameRoom.roomCode}`);

    // Keep the matched battle pointing at the player's new socket.
    const battle = await getBattle('matchedBattles', gameRoom.battleId);
    if (battle) {
      if (battle.creator.userId === userId) battle.creator.socketId = socket.id;
      if (battle.opponent.userId === userId) battle.opponent.socketId = socket.id;
      await saveBattle('matchedBattles', battle);
    }

    const you = gameRoom.players.find((p) => p.userId === userId) || null;
    const opponent = gameRoom.players.find((p) => p.userId !== userId) || null;
    const publicPlayer = (p) => ({
      userId: p.userId,
      username: p.username,
      ready: Boolean(p.ready),
      isCreator: Boolean(p.isCreator),
      connected: Boolean(p.connected),
      disconnected: Boolean(p.disconnected),
      reconnectDeadline: p.reconnectDeadline || null
    });

    socket.emit('roomSnapshot', {
      roomCode: gameRoom.roomCode,
      battleId: gameRoom.battleId || null,
      betAmount: gameRoom.betAmount,
      status: gameRoom.status,
      version: gameRoom.version,
      deductionsProcessed: Boolean(gameRoom.deductionsProcessed),
      you: you ? publicPlayer(you) : null,
      opponent: opponent ? publicPlayer(opponent) : null,
      players: gameRoom.players.map(publicPlayer)
    });

    if (opponent && opponent.connected && opponent.socketId) {
      io.to(opponent.socketId).emit('opponentReconnected', {
        roomCode: gameRoom.roomCode,
        userId,
        username: rebindResult.player?.username,
        version: gameRoom.version,
        message: `${rebindResult.player?.username || 'Opponent'} reconnected.`
      });
    }
  });

  // --- DISCONNECT: 30-second grace period before an unstarted match is cancelled ---
  socket.on('disconnect', async () => {
    try {
      await matchmakingQueue.leaveQueue(redisClient, userId, socket.id);

      const roomCode = await getRoomCodeBySocket(redisClient, socket.id);
      if (!roomCode) return;

      const disconnectToken = uuidv4();
      const discResult = await markPlayerDisconnected(redisClient, roomCode, {
        socketId: socket.id,
        disconnectToken,
        gracePeriodMs: activeGracePeriodMs,
        nowMs: activeNowFn()
      }, ROOM_SAFETY_TTL_SECONDS);
      if (!discResult.ok) return; // includes games that already started

      const gameRoom = discResult.room;
      const disconnectedPlayer = discResult.player;
      const opponentNotice = {
        roomCode: gameRoom.roomCode,
        userId: disconnectedPlayer.userId,
        username: disconnectedPlayer.username,
        reconnectDeadline: disconnectedPlayer.reconnectDeadline,
        gracePeriodMs: activeGracePeriodMs,
        version: gameRoom.version,
        message: `${disconnectedPlayer.username || 'Opponent'} disconnected. Waiting up to 30s to reconnect...`
      };
      for (const p of gameRoom.players || []) {
        if (p.userId !== disconnectedPlayer.userId && p.connected && p.socketId) {
          io.to(p.socketId).emit('opponentDisconnected', opponentNotice);
        }
      }

      const timer = setTimeout(() => {
        pendingGraceTimers.delete(timer);
        handleGracePeriodExpiry(gameRoom.roomCode, socket.id, disconnectToken).catch((err) => {
          console.error('Error in disconnect grace timer:', err);
        });
      }, activeGracePeriodMs);
      timer.unref();
      pendingGraceTimers.add(timer);
    } catch (err) {
      console.error('Error handling disconnect:', err);
    }
  });
});

// HTTP API: live stats, signup bonus, wallet, withdrawals, match results, password resets, admin dashboard
registerHttpApi(app, {
  supabase,
  io,
  getAllOpenBattles,
  getAllRunningBattles,
});

// Start / stop helpers so tests can import this file without auto-binding port 3001
const PORT = process.env.PORT || 3001;

async function startServer(portOrOptions = PORT) {
  const opts = typeof portOrOptions === 'object' && portOrOptions !== null
    ? portOrOptions
    : { port: portOrOptions };
  const port = opts.port !== undefined ? opts.port : PORT;
  activeGracePeriodMs = opts.gracePeriodMs !== undefined ? opts.gracePeriodMs : GRACE_PERIOD_MS;
  activeNowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => Date.now();
  const sweepMs = opts.expirySweepIntervalMs !== undefined ? opts.expirySweepIntervalMs : 1000;

  await ensureRedisConnected();
  await processDueDisconnectExpiries();

  if (expirySweepTimer) {
    clearInterval(expirySweepTimer);
  }
  expirySweepTimer = setInterval(() => {
    processDueDisconnectExpiries().catch((err) => {
      console.error('Error in disconnect expiry sweep:', err);
    });
  }, sweepMs);
  expirySweepTimer.unref();

  if (battleSweepTimer) clearInterval(battleSweepTimer);
  const battleSweepMs = opts.battleSweepIntervalMs !== undefined ? opts.battleSweepIntervalMs : 15000;
  battleSweepTimer = setInterval(() => {
    sweepStaleMatchedBattles().catch((err) => console.error('Error in matched battle sweep:', err));
  }, battleSweepMs);
  battleSweepTimer.unref();

  if (!server.listening) {
    await new Promise((resolve) => {
      server.listen(port, () => {
        const address = server.address();
        const activePort = typeof address === 'object' && address ? address.port : port;
        console.log(`Server running on port ${activePort}`);
        resolve();
      });
    });
  }
  return server;
}

async function stopServer({ closeRedis = true } = {}) {
  if (expirySweepTimer) {
    clearInterval(expirySweepTimer);
    expirySweepTimer = null;
  }
  if (battleSweepTimer) {
    clearInterval(battleSweepTimer);
    battleSweepTimer = null;
  }
  for (const timer of pendingGraceTimers) {
    clearTimeout(timer);
  }
  pendingGraceTimers.clear();

  io.disconnectSockets(true);
  if (server.listening) {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
  if (closeRedis && redisClient.isOpen) {
    await redisClient.quit();
  }
}

if (require.main === module) {
  startServer(PORT).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = {
  app,
  server,
  io,
  redisClient,
  supabase,
  ensureRedisConnected,
  processDueDisconnectExpiries,
  handleGracePeriodExpiry,
  sweepStaleMatchedBattles,
  startServer,
  stopServer
};