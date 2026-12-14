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
  joinRoomAtomic,
  markPlayerReadyAndClaimDeductions,
  markPlayerDisconnected,
  rebindPlayerSocket,
  expireDisconnectIfStillPending,
  getDueDisconnectExpiries
} = require('./lib/redisRooms.cjs');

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

// Initialize Supabase client
const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://your-supabase-url.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || 'your-supabase-key';
const supabase = createClient(supabaseUrl, supabaseKey);

// Store active players waiting for a match
const waitingPlayers = new Map();

// In-memory lock map for serializing concurrent startGame calls in this process
const startGameLocks = new Map();

// Runtime clock & grace-period configuration (injectable for deterministic tests)
let activeGracePeriodMs = GRACE_PERIOD_MS;
let activeNowFn = () => Date.now();
const pendingGraceTimers = new Set();
let expirySweepTimer = null;

async function handleGracePeriodExpiry(roomCode, oldSocketId, disconnectToken) {
  const result = await expireDisconnectIfStillPending(redisClient, roomCode, {
    oldSocketId,
    disconnectToken,
    nowMs: activeNowFn()
  }, ROOM_SAFETY_TTL_SECONDS);

  if (!result.expired) {
    return result;
  }

  const gameRoom = result.room;
  const expiredPlayer = result.player;
  const gameId = `game_${gameRoom.roomCode}`;

  // Only mark associated running battle abandoned after grace period actually expires
  const runningBattles = await getAllRunningBattles();
  let updated = false;
  for (const battle of runningBattles) {
    const matchesBattleId = gameRoom.battleId && battle.id === gameRoom.battleId;
    const matchesRoomCode = battle.roomCode && normalizeRoomCode(battle.roomCode) === gameRoom.roomCode;
    const matchesPlayer = expiredPlayer && (
      (battle.creator && battle.creator.userId === expiredPlayer.userId) ||
      (battle.opponent && battle.opponent.userId === expiredPlayer.userId)
    );
    if (matchesBattleId || matchesRoomCode || matchesPlayer) {
      battle.status = 'abandoned';
      await addRunningBattle(battle);
      updated = true;
    }
  }
  if (updated) {
    const updatedRunningBattles = await getAllRunningBattles();
    io.emit('runningBattlesUpdate', { runningBattles: updatedRunningBattles });
  }

  updateGameInSupabase(gameRoom);

  const payload = {
    roomCode: gameRoom.roomCode,
    userId: expiredPlayer?.userId,
    username: expiredPlayer?.username,
    message: `${expiredPlayer?.username || 'Opponent'} did not reconnect within 30 seconds. Match abandoned.`
  };

  io.to(gameId).emit('roomAbandoned', payload);
  io.to(gameId).emit('playerLeft', payload);

  for (const p of gameRoom.players || []) {
    if (p.connected && p.socketId) {
      io.to(p.socketId).emit('roomAbandoned', payload);
      io.to(p.socketId).emit('playerLeft', payload);
    }
  }

  return result;
}

async function processDueDisconnectExpiries() {
  if (!redisClient.isOpen) return [];
  const due = await getDueDisconnectExpiries(redisClient, activeNowFn());
  const results = [];
  for (const item of due) {
    try {
      const res = await handleGracePeriodExpiry(item.roomCode, item.oldSocketId, item.disconnectToken);
      results.push(res);
    } catch (err) {
      console.error('Error processing due disconnect expiry:', err);
    }
  }
  return results;
}

// Acquire in-process locks in deterministic sorted order to prevent deadlocks
async function withStartGameLocks(keys, fn) {
  const uniqueSortedKeys = [...new Set(keys)].sort();
  const releases = [];

  for (const key of uniqueSortedKeys) {
    const previous = startGameLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    startGameLocks.set(key, chained);
    await previous;
    releases.push(() => {
      release();
      if (startGameLocks.get(key) === chained) {
        startGameLocks.delete(key);
      }
    });
  }

  try {
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      releases[i]();
    }
  }
}

// Use Redis for persistence of battles
// Redis keys: 'openBattles', 'runningBattles' (as hashes)

// --- Scheduled Cleanup: Remove Old Running Battles Every 10 Minutes ---
setInterval(async () => {
  try {
    const now = Date.now();
    const TEN_MINUTES = 10 * 60 * 1000;
    const runningBattles = await getAllRunningBattles();
    for (const battle of runningBattles) {
      // Use matchedAt, createdAt, or fallback to createdAt
      const ts = new Date(battle.matchedAt || battle.createdAt || battle.startedAt || battle.timestamp || 0).getTime();
      if (ts && now - ts > TEN_MINUTES) {
        await removeRunningBattle(battle.id);
        console.log(`[CLEANUP] Removed old running battle: ${battle.id} (age: ${((now-ts)/60000).toFixed(1)} min)`);
      }
    }
  } catch (err) {
    console.error('[CLEANUP] Error during running battles cleanup:', err);
  }
}, 10 * 60 * 1000).unref(); // Every 10 minutes

// Helper functions for Redis CRUD
async function addOpenBattle(battle) {
  await redisClient.hSet('openBattles', battle.id, JSON.stringify(battle));
}

async function getAllOpenBattles() {
  const all = await redisClient.hGetAll('openBattles');
  return Object.values(all).map(val => JSON.parse(val));
}

async function removeOpenBattle(battleId) {
  await redisClient.hDel('openBattles', battleId);
}

async function addRunningBattle(battle) {
  // Add a createdAt timestamp if not present
  if (!battle.createdAt) {
    battle.createdAt = Date.now();
  }
  await redisClient.hSet('runningBattles', battle.id, JSON.stringify(battle));
}

// Periodically remove running battles older than 10 minutes
setInterval(async () => {
  try {
    const all = await redisClient.hGetAll('runningBattles');
    const now = Date.now();
    for (const [battleId, battleStr] of Object.entries(all)) {
      const battle = JSON.parse(battleStr);
      if (battle.createdAt && now - battle.createdAt > 10 * 60 * 1000) {
        await redisClient.hDel('runningBattles', battleId);
        console.log(`Auto-removed running battle ${battleId} after 10 minutes.`);
      }
    }
  } catch (e) {
    console.error('Error during running battles cleanup:', e);
  }
}, 60 * 1000).unref(); // Every minute

async function getAllRunningBattles() {
  const all = await redisClient.hGetAll('runningBattles');
  return Object.values(all).map(val => JSON.parse(val));
}

async function getAllMatchedBattles() {
  const all = await redisClient.hGetAll('matchedBattles');
  return Object.values(all).map(val => JSON.parse(val));
}

async function getMatchedBattleById(battleId) {
  const battleJson = await redisClient.hGet('matchedBattles', battleId);
  return battleJson ? JSON.parse(battleJson) : null;
}

async function removeMatchedBattle(battleId) {
  await redisClient.hDel('matchedBattles', battleId);
}

async function removeRunningBattle(battleId) {
  await redisClient.hDel('runningBattles', battleId);
}

async function updateOpenBattle(battleId, updatedBattle) {
  await redisClient.hSet('openBattles', battleId, JSON.stringify(updatedBattle));
}

async function getOpenBattleById(battleId) {
  const battleJson = await redisClient.hGet('openBattles', battleId);
  return battleJson ? JSON.parse(battleJson) : null;
}

async function getRunningBattleById(battleId) {
  const battleJson = await redisClient.hGet('runningBattles', battleId);
  return battleJson ? JSON.parse(battleJson) : null;
}


// Generate a random room code
function generateRoomCode() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

// Generate a battle ID
function generateBattleId() {
  return uuidv4();
}

// Socket.IO handshake authentication middleware using Supabase Auth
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

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id} (userId: ${socket.data.userId})`);

  // --- CREATE BATTLE ---
  socket.on('createBattle', async ({ username, entryFee, comment }) => {
    try {
      const userId = socket.data.userId;
      console.log(`User ${username} (${userId}) is creating a battle with entry fee: ${entryFee}`);
      // Check creator's wallet balance
      const { data: wallet, error: walletError } = await supabase
        .from('wallets')
        .select('balance')
        .eq('user_id', userId)
        .single();
      if (walletError || !wallet || wallet.balance < entryFee) {
        socket.emit('battleError', { message: 'Insufficient wallet balance to create this battle.' });
        return;
      }
      const battleId = generateBattleId();
      const battle = {
        id: battleId,
        creator: { userId, username, socketId: socket.id },
        entryFee,
        prize: Math.floor(entryFee * 2), // 85% payout (15% fee) == 100%payout for next 12 days
        comment,
        status: 'open',
        createdAt: new Date().toISOString(),
      };
      // Only add to openBattles, NOT runningBattles
      await addOpenBattle(battle);
      const openBattles = await getAllOpenBattles();
      socket.emit('battleCreated', { battle });
      io.emit('openBattlesUpdate', { openBattles });
    } catch (err) {
      console.error('Error in createBattle socket handler:', err);
      socket.emit('battleError', { message: 'Server error while creating battle.' });
    }
  });

  // --- GET OPEN BATTLES ---
  socket.on('getOpenBattles', async () => {
    const openBattles = await getAllOpenBattles();
    socket.emit('openBattlesUpdate', { openBattles });
  });

  // --- GET RUNNING BATTLES ---
  socket.on('getRunningBattles', async () => {
    const runningBattles = await getAllRunningBattles();
    const matchedBattles = await getAllMatchedBattles();
    socket.emit('runningBattlesUpdate', { runningBattles, matchedBattles });
  });

  // --- JOIN BATTLE ---
  socket.on('joinBattle', async ({ battleId, username }) => {
    try {
      const userId = socket.data.userId;
      console.log(`User ${username} (${userId}) is trying to join battle: ${battleId}`);
      const battle = await getOpenBattleById(battleId);
      if (!battle || battle.status !== 'open') {
        socket.emit('battleError', { message: 'Battle not found or already joined.' });
        return;
      }
      if (battle.creator && battle.creator.userId === userId) {
        socket.emit('battleError', { message: 'You cannot join your own battle.' });
        return;
      }
      
      // Check both joiner's and creator's wallet balances
      const [{ data: joinerWallet, error: joinerWalletError }, { data: creatorWallet, error: creatorWalletError }] = await Promise.all([
        supabase.from('wallets').select('balance').eq('user_id', userId).single(),
        supabase.from('wallets').select('balance').eq('user_id', battle.creator.userId).single()
      ]);
      
      if (joinerWalletError || !joinerWallet || joinerWallet.balance < battle.entryFee) {
        socket.emit('battleError', { message: 'Insufficient wallet balance to join this battle.' });
        return;
      }
      
      if (creatorWalletError || !creatorWallet || creatorWallet.balance < battle.entryFee) {
        socket.emit('battleError', { message: 'Creator no longer has sufficient funds. Try another battle.' });
        // Remove the battle from open battles
        await removeOpenBattle(battleId);
        const newOpenBattles = await getAllOpenBattles();
        io.emit('openBattlesUpdate', { openBattles: newOpenBattles });
        return;
      }
      
      // Update battle status and opponent
      battle.status = 'matched';
      battle.opponent = { userId, username, socketId: socket.id };
      
      // Keep the battle in 'matched' state until both players are ready
      // We'll move it to 'running' only after room code exchange and both players ready
      const matchedBattle = {
        ...battle,
        status: 'matched',
        matchedAt: new Date().toISOString(),
      };
      
      // Remove from open battles but don't add to running or open battles yet
      await removeOpenBattle(battleId);
      
      // Store the matched battle in Redis under a different key (not runningBattles)
      await redisClient.hSet('matchedBattles', battleId, JSON.stringify(matchedBattle));
      
      const newOpenBattles = await getAllOpenBattles();
      
      // Create customized battle objects for creator and joiner to ensure correct opponent display
      // The battle creator is the one who should share the room code
      const creatorBattleView = {
        ...matchedBattle,
        // For creator, explicitly set who the opponent is
        viewerRole: 'creator',  // Creator of the battle shares the room code
        isRoomCodeCreator: true, // Flag to indicate this player should create the room code
        opponent: { userId, username, socketId: socket.id }
      };
      
      const joinerBattleView = {
        ...matchedBattle,
        // For joiner, explicitly set who the opponent is
        viewerRole: 'joiner',
        isRoomCodeCreator: false, // Flag to indicate this player should wait for the room code
        opponent: { 
          userId: battle.creator.userId, 
          username: battle.creator.username, 
          socketId: battle.creator.socketId 
        }
      };
      
      console.log('Sending to creator:', JSON.stringify(creatorBattleView));
      console.log('Sending to joiner:', JSON.stringify(joinerBattleView));
      
      // Notify creator with their view
      io.to(battle.creator.socketId).emit('battleMatched', { battle: creatorBattleView });
      // Notify joiner with their view
      io.to(socket.id).emit('battleMatched', { battle: joinerBattleView });
      
      // Update all clients with current battles
      io.emit('openBattlesUpdate', { openBattles: newOpenBattles });
      
      // We don't need to send running battles here since the battle is in matched state
    } catch (err) {
      console.error('Error in joinBattle socket handler:', err);
      socket.emit('battleError', { message: 'Server error while joining battle.' });
    }
  });

  // --- CANCEL MATCH (NEW) ---
  socket.on('cancelMatch', async ({ battleId, roomCode, username }) => {
    try {
      const userId = socket.data.userId;
      let matchedBattle = await getMatchedBattleById(battleId);
      let cancelled = false;
      let gameId = roomCode ? `game_${roomCode}` : null;
      if (matchedBattle) {
        const isParticipant =
          (matchedBattle.creator && matchedBattle.creator.userId === userId) ||
          (matchedBattle.opponent && matchedBattle.opponent.userId === userId);
        if (!isParticipant) {
          socket.emit('battleError', { message: 'You are not authorized to cancel this match.' });
          return;
        }
        if (roomCode) {
          await deleteRoom(redisClient, roomCode);
        }
        await removeMatchedBattle(battleId);
        // Notify both players
        if (matchedBattle.creator && matchedBattle.creator.socketId) {
          io.to(matchedBattle.creator.socketId).emit('matchCancelled', {
            message: `Match cancelled by ${username || 'opponent'}.`
          });
        }
        if (matchedBattle.opponent && matchedBattle.opponent.socketId) {
          io.to(matchedBattle.opponent.socketId).emit('matchCancelled', {
            message: `Match cancelled by ${username || 'opponent'}.`
          });
        }
        cancelled = true;
      }
      if (cancelled) {
        // Emit updates to all clients
        const openBattles = await getAllOpenBattles();
        const matchedBattles = await getAllMatchedBattles();
        io.emit('openBattlesUpdate', { openBattles });
        io.emit('runningBattlesUpdate', { runningBattles: [], matchedBattles });
      } else {
        socket.emit('battleError', { message: 'Could not cancel match. It may have already started.' });
      }
    } catch (err) {
      console.error('Error cancelling match:', err);
      socket.emit('battleError', { message: 'Server error while cancelling match.' });
    }
  });

  // --- DELETE BATTLE ---
  socket.on('deleteBattle', async ({ battleId }) => {
    const userId = socket.data.userId;
    console.log(`User ${userId} is trying to delete battle: ${battleId}`);
    const battle = await getOpenBattleById(battleId);
    if (!battle) {
      socket.emit('battleError', { message: 'Battle not found.' });
      return;
    }
    
    if (battle.creator.userId !== userId) {
      socket.emit('battleError', { message: 'You can only delete battles you created.' });
      return;
    }
    
    await removeOpenBattle(battleId);
    const newOpenBattles = await getAllOpenBattles();
    socket.emit('battleDeleted', { battleId });
    io.emit('openBattlesUpdate', { openBattles: newOpenBattles });
  });
  
  // --- START GAME FROM OPEN BATTLE ---
  socket.on('startGame', async ({ battleId, roomCode }) => {
    const userId = socket.data.userId;
    const normalizedRoomCode = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
    if (!battleId || !normalizedRoomCode) {
      socket.emit('battleError', { message: 'Missing battleId or roomCode.' });
      return;
    }

    await withStartGameLocks([`battle:${battleId}`, `room:${normalizedRoomCode}`], async () => {
      console.log(`User ${userId} starting game for battle ${battleId} with room code ${normalizedRoomCode}`);
      const battle = await getRunningBattleById(battleId);
      if (!battle) {
        socket.emit('battleError', { message: 'Battle not found or not in running state.' });
        return;
      }

      const isParticipant =
        (battle.creator && battle.creator.userId === userId) ||
        (battle.opponent && battle.opponent.userId === userId);
      if (!isParticipant) {
        socket.emit('battleError', { message: 'You are not authorized to start this game.' });
        return;
      }

      if (battle.roomCode && String(battle.roomCode).trim().toUpperCase() !== normalizedRoomCode) {
        socket.emit('battleError', { message: 'Room code does not match this battle.' });
        return;
      }

      const existingRoom = await getRoom(redisClient, normalizedRoomCode);
      if (existingRoom) {
        if (existingRoom.battleId !== battleId) {
          socket.emit('battleError', { message: 'Room code is already associated with a different battle or room.' });
          return;
        }

        // Idempotent repeat: preserve existing room and player ready states
        io.to(battle.creator.socketId).emit('gameCreated', {
          roomCode: existingRoom.roomCode,
          betAmount: existingRoom.betAmount,
          opponent: {
            userId: battle.opponent.userId,
            username: battle.opponent.username
          }
        });
        io.to(battle.opponent.socketId).emit('gameCreated', {
          roomCode: existingRoom.roomCode,
          betAmount: existingRoom.betAmount,
          opponent: {
            userId: battle.creator.userId,
            username: battle.creator.username
          }
        });
        return;
      }

      // Ensure no other running battle already claims this roomCode
      const allRunning = await getAllRunningBattles();
      const conflictingBattle = allRunning.find(
        (b) => b.id !== battleId && b.roomCode && String(b.roomCode).trim().toUpperCase() === normalizedRoomCode
      );
      if (conflictingBattle) {
        socket.emit('battleError', { message: 'Room code is already associated with a different battle.' });
        return;
      }

      // Bind roomCode to battle if not already set so subsequent calls must match it
      if (!battle.roomCode) {
        battle.roomCode = normalizedRoomCode;
        await addRunningBattle(battle);
      }

      const gameRoom = {
        battleId,
        roomCode: normalizedRoomCode,
        betAmount: battle.entryFee,
        status: 'created',
        createdAt: new Date().toISOString(),
        players: [
          {
            userId: battle.creator.userId,
            username: battle.creator.username,
            socketId: battle.creator.socketId,
            ready: false
          },
          {
            userId: battle.opponent.userId,
            username: battle.opponent.username,
            socketId: battle.opponent.socketId,
            ready: false
          }
        ]
      };

      await saveNewRoom(redisClient, gameRoom);

      // Notify both players to join the game room
      io.to(battle.creator.socketId).emit('gameCreated', {
        roomCode: normalizedRoomCode,
        betAmount: battle.entryFee,
        opponent: {
          userId: battle.opponent.userId,
          username: battle.opponent.username
        }
      });

      io.to(battle.opponent.socketId).emit('gameCreated', {
        roomCode: normalizedRoomCode,
        betAmount: battle.entryFee,
        opponent: {
          userId: battle.creator.userId,
          username: battle.creator.username
        }
      });
    });
  });

  // Handle player joining the matchmaking queue
  socket.on('joinMatchmaking', async ({ username, betAmount }) => {
    const userId = socket.data.userId;
    console.log(`Player ${username} (${userId}) joined matchmaking with bet amount: ${betAmount}`);
    
    // Check if there's a player waiting with the same bet amount
    const waitingPlayer = Array.from(waitingPlayers.values()).find(
      player => player.betAmount === betAmount && player.userId !== userId
    );

    if (waitingPlayer) {
      // Match found! Randomly decide who will create the room
      const isCreator = Math.random() < 0.5;
      
      // Notify both players about the match and who will create the room
      io.to(waitingPlayer.socketId).emit('matchFound', { 
        isCreator: !isCreator, // Opposite of the current player
        opponent: { userId, username, socketId: socket.id },
        betAmount
      });
      
      socket.emit('matchFound', { 
        isCreator: isCreator,
        opponent: { userId: waitingPlayer.userId, username: waitingPlayer.username, socketId: waitingPlayer.socketId },
        betAmount
      });

      // Remove the waiting player from the queue
      waitingPlayers.delete(waitingPlayer.socketId);
    } else {
      // No match found, add to waiting queue
      waitingPlayers.set(socket.id, { userId, username, betAmount, socketId: socket.id });
      socket.emit('waitingForMatch', { message: 'Waiting for an opponent...' });
    }
  });

  // Handle room code creation by the designated player
  socket.on('createRoomCode', async (payload) => {
    console.log('SERVER createRoomCode payload:', payload);
    const userId = socket.data.userId;
    const { username, roomCode, opponentId, opponentSocketId, betAmount } = payload;
    const normalizedRoomCode = normalizeRoomCode(roomCode);
    if (!normalizedRoomCode) {
      socket.emit('roomError', { message: 'Invalid room code.' });
      return;
    }

    console.log(`Player ${username} created room code: ${normalizedRoomCode} with betAmount: ${betAmount}`);

    const gameId = `game_${normalizedRoomCode}`;
    const existingRoom = await getRoom(redisClient, normalizedRoomCode);
    if (existingRoom && existingRoom.status !== 'abandoned' && existingRoom.status !== 'cancelled') {
      socket.emit('roomError', { message: 'Room code already exists.' });
      return;
    }

    // Store game room info in Redis with explicit bet amount
    console.log('Creating game room with betAmount:', betAmount);
    await saveNewRoom(redisClient, {
      roomCode: normalizedRoomCode,
      betAmount: parseInt(betAmount) || 0, // Ensure betAmount is set as a number
      players: [
        { userId, username, socketId: socket.id, ready: false, isCreator: true },
        { userId: opponentId, socketId: opponentSocketId, ready: false, isCreator: false }
      ],
      status: 'waiting',
      createdAt: new Date().toISOString()
    });

    // Join the creator to the room
    socket.join(gameId);

    // Notify creator that room was created
    socket.emit('roomCreated', {
      roomCode: normalizedRoomCode,
      message: 'Room created. Waiting for opponent to join...'
    });

    // Notify opponent directly using their socketId
    if (opponentSocketId) {
      console.log('Emitting roomCodeAvailable to', opponentSocketId, 'with code', normalizedRoomCode);
      io.to(opponentSocketId).emit('roomCodeAvailable', {
        roomCode: normalizedRoomCode,
        message: 'Opponent has created the room. Please join using the code.'
      });
    }
  });

  // Handle opponent joining with the room code
  socket.on('joinWithRoomCode', async ({ username, roomCode }) => {
    const userId = socket.data.userId;
    const normalizedRoomCode = normalizeRoomCode(roomCode);
    console.log(`Player ${username} (${userId}) joining with room code: ${normalizedRoomCode}`);

    const gameId = `game_${normalizedRoomCode}`;
    const joinResult = await joinRoomAtomic(redisClient, normalizedRoomCode, {
      userId,
      username,
      socketId: socket.id
    });

    if (!joinResult.ok) {
      if (joinResult.reason === 'ROOM_NOT_FOUND') {
        socket.emit('roomError', { message: 'Room not found. Please check the room code.' });
      } else if (joinResult.reason === 'ROOM_FULL') {
        socket.emit('roomError', { message: 'Room is already full.' });
      } else {
        socket.emit('roomError', { message: 'Cannot join this room.' });
      }
      return;
    }

    const gameRoom = joinResult.room;
    console.log('After joinWithRoomCode, gameRoom:', JSON.stringify(gameRoom));

    // Join the player to the socket room
    socket.join(gameId);

    // Notify both players that they're in the same room
    if (gameRoom.players[0] && gameRoom.players[0].socketId) {
      io.to(gameRoom.players[0].socketId).emit('opponentJoined', {
        opponent: { userId, username }
      });
    }

    socket.emit('roomJoined', {
      roomCode: normalizedRoomCode,
      opponent: {
        userId: gameRoom.players[0].userId,
        username: gameRoom.players[0].username
      }
    });
  });

  // Handle player ready status
  socket.on('playerReady', async ({ roomCode, username }) => {
    const userId = socket.data.userId;
    const normalizedRoomCode = normalizeRoomCode(roomCode);
    const gameId = `game_${normalizedRoomCode}`;

    console.log('Player ready event from userId:', userId, 'username:', username);

    const readyResult = await markPlayerReadyAndClaimDeductions(redisClient, normalizedRoomCode, {
      userId,
      socketId: socket.id
    });

    if (!readyResult.ok) {
      console.log('playerReady rejected or room missing:', readyResult.reason);
      return;
    }

    const gameRoom = readyResult.room;
    const playerIndex = readyResult.playerIndex;
    const allPlayersReady = readyResult.allPlayersReady;
    const shouldDeduct = readyResult.shouldDeduct;

    console.log(`Player ${gameRoom.players[playerIndex].username} (${gameRoom.players[playerIndex].userId}) is now ready`);
    console.log('Updated gameRoom after ready:', JSON.stringify(gameRoom));
    console.log('All players ready:', allPlayersReady);

    const currentPlayer = gameRoom.players[playerIndex];
    const opponentIndex = playerIndex === 0 ? 1 : 0;
    const opponent = gameRoom.players[opponentIndex];

    const readyStatusUpdate = {
      roomCode: normalizedRoomCode,
      currentPlayer: {
        userId: currentPlayer.userId,
        username: currentPlayer.username,
        isReady: currentPlayer.ready,
        isCreator: currentPlayer.isCreator
      },
      opponent: {
        userId: opponent.userId,
        username: opponent.username,
        isReady: opponent.ready,
        isCreator: opponent.isCreator
      },
      allPlayersReady,
      timestamp: new Date().toISOString()
    };

    console.log('Sending direct ready status update:', JSON.stringify(readyStatusUpdate));

    if (currentPlayer.socketId) {
      io.to(currentPlayer.socketId).emit('directReadyUpdate', readyStatusUpdate);
    }
    if (opponent.socketId) {
      io.to(opponent.socketId).emit('directReadyUpdate', readyStatusUpdate);
    }
    io.to(gameId).emit('directReadyUpdate', readyStatusUpdate);

    if (allPlayersReady) {
      console.log('Both players ready, starting game process');

      // Store game in Supabase
      storeGameInSupabase(gameRoom);

      // Process wallet deductions for both players (only on the single atomic Redis claim)
      try {
        const betAmount = parseInt(gameRoom.betAmount) || 0;
        console.log(`Processing wallet deductions for bet amount: ${betAmount}`);

        if (betAmount > 0 && shouldDeduct) {
          for (const player of gameRoom.players) {
            try {
              const { data: walletData, error: walletError } = await supabase
                .from('wallets')
                .select('balance')
                .eq('user_id', player.userId)
                .single();

              if (walletError) {
                console.error(`Error fetching wallet for user ${player.userId}:`, walletError);
                continue;
              }

              const currentBalance = walletData?.balance || 0;
              console.log(`Current balance for ${player.username} (${player.userId}): ${currentBalance}`);

              if (currentBalance < betAmount) {
                console.error(`User ${player.username} (${player.userId}) doesn't have enough balance. Has: ${currentBalance}, Needs: ${betAmount}`);
                if (player.socketId) {
                  io.to(player.socketId).emit('walletError', {
                    message: `You don't have enough balance to join this game. You need ₹${betAmount} but have ₹${currentBalance}.`
                  });
                }
                continue;
              }

              const newBalance = currentBalance - betAmount;
              const { error: updateError } = await supabase
                .from('wallets')
                .update({ balance: newBalance })
                .eq('user_id', player.userId);

              if (updateError) {
                console.error(`Error updating wallet for user ${player.userId}:`, updateError);
                continue;
              } else {
                console.log(`Successfully deducted ${betAmount} from ${player.username}'s wallet. New balance: ${newBalance}`);
                const balanceAfter = newBalance;

                const { error: transactionError } = await supabase
                  .from('wallet_transactions')
                  .insert({
                    user_id: player.userId,
                    amount: betAmount,
                    type: 'bet',
                    description: `Entry fee for Ludo game ${gameRoom.roomCode}`,
                    status: 'completed',
                    created_at: new Date().toISOString(),
                    balance_after: balanceAfter
                  });

                if (transactionError) {
                  console.error(`Error recording transaction for user ${player.userId}:`, transactionError);
                } else {
                  console.log(`Successfully recorded transaction for ${player.username}`);
                }
              }
            } catch (err) {
              console.error(`Unexpected error processing wallet for user ${player.userId}:`, err);
            }
          }
        } else {
          console.log('No bet amount to deduct or deductions already claimed, skipping wallet deductions');
        }
      } catch (err) {
        console.error('Error processing wallet deductions:', err);
      }

      const gameBetAmount = parseInt(gameRoom.betAmount) || 0;
      console.log('Sending gameStart with betAmount:', gameBetAmount);

      if (gameRoom.players[0] && gameRoom.players[0].socketId) {
        io.to(gameRoom.players[0].socketId).emit('gameStart', {
          message: 'Both players are ready! Game is starting...',
          gameId: gameRoom.roomCode,
          roomCode: gameRoom.roomCode,
          betAmount: gameBetAmount,
          opponent: {
            userId: gameRoom.players[1].userId,
            username: gameRoom.players[1].username
          }
        });
      }

      if (gameRoom.players[1] && gameRoom.players[1].socketId) {
        io.to(gameRoom.players[1].socketId).emit('gameStart', {
          message: 'Both players are ready! Game is starting...',
          gameId: gameRoom.roomCode,
          roomCode: gameRoom.roomCode,
          betAmount: gameBetAmount,
          opponent: {
            userId: gameRoom.players[0].userId,
            username: gameRoom.players[0].username
          }
        });
      }

      io.to(gameId).emit('gameStart', {
        message: 'Both players are ready! Game is starting...',
        gameId: gameRoom.roomCode,
        roomCode: gameRoom.roomCode,
        betAmount: gameBetAmount
      });

      const matchedBattles = await getAllMatchedBattles();
      const matchedBattle = matchedBattles.find(battle =>
        (battle.creator && battle.creator.userId === gameRoom.players[0].userId) ||
        (battle.creator && battle.creator.userId === gameRoom.players[1].userId) ||
        (battle.opponent && battle.opponent.userId === gameRoom.players[0].userId) ||
        (battle.opponent && battle.opponent.userId === gameRoom.players[1].userId)
      );

      if (matchedBattle) {
        console.log(`Found matched battle ${matchedBattle.id}, moving to running status`);

        if (!matchedBattle.creator || !matchedBattle.creator.username) {
          matchedBattle.creator = matchedBattle.creator || {};
          matchedBattle.creator.username = gameRoom.players[0]?.username || matchedBattle.creator.username || 'Unknown';
          matchedBattle.creator.userId = gameRoom.players[0]?.userId || matchedBattle.creator.userId;
        }
        if (!matchedBattle.opponent || !matchedBattle.opponent.username) {
          matchedBattle.opponent = matchedBattle.opponent || {};
          matchedBattle.opponent.username = gameRoom.players[1]?.username || matchedBattle.opponent.username || 'Unknown';
          matchedBattle.opponent.userId = gameRoom.players[1]?.userId || matchedBattle.opponent.userId;
        }
        if (!matchedBattle.entryFee) {
          matchedBattle.entryFee = gameRoom.betAmount || 0;
        }
        if (!matchedBattle.prize) {
          matchedBattle.prize = Math.round(Number(matchedBattle.entryFee) * 1.95);
        }
        matchedBattle.status = 'running';
        console.log('Adding to runningBattles:', JSON.stringify(matchedBattle));
        await addRunningBattle(matchedBattle);
        if (redisClient && redisClient.hDel) {
          await redisClient.hDel('matchedBattles', matchedBattle.id);
        }
        if (gameRoom.deductionsProcessed) {
          console.log('Wallet deductions already processed, skipping duplicate deductions');
        }
      }
    }
  });

  // Handle secure reconnection into an existing game room
  socket.on('rejoinRoom', async ({ roomCode } = {}) => {
    try {
      const userId = socket.data.userId;
      const normalizedRoomCode = normalizeRoomCode(roomCode);
      if (!normalizedRoomCode) {
        socket.emit('rejoinError', {
          reason: 'INVALID_ROOM_CODE',
          message: 'Room code is required to rejoin.'
        });
        return;
      }

      const rebindResult = await rebindPlayerSocket(redisClient, normalizedRoomCode, {
        userId,
        newSocketId: socket.id,
        nowMs: activeNowFn()
      }, ROOM_SAFETY_TTL_SECONDS);

      if (!rebindResult.ok) {
        socket.emit('rejoinError', {
          roomCode: normalizedRoomCode,
          reason: rebindResult.reason,
          message:
            rebindResult.reason === 'NOT_A_MEMBER'
              ? 'You are not a participant in this room.'
              : rebindResult.reason === 'GRACE_PERIOD_EXPIRED'
              ? 'Reconnect grace period expired.'
              : rebindResult.reason === 'ROOM_CLOSED'
              ? 'This room has already been closed or abandoned.'
              : 'Room not found or expired.'
        });
        return;
      }

      const gameRoom = rebindResult.room;
      const gameId = `game_${gameRoom.roomCode}`;
      socket.join(gameId);

      const you = gameRoom.players.find(p => p.userId === userId) || null;
      const opponent = gameRoom.players.find(p => p.userId !== userId) || null;

      socket.emit('roomSnapshot', {
        roomCode: gameRoom.roomCode,
        battleId: gameRoom.battleId || null,
        betAmount: gameRoom.betAmount,
        status: gameRoom.status,
        version: gameRoom.version,
        deductionsProcessed: Boolean(gameRoom.deductionsProcessed),
        you: you ? {
          userId: you.userId,
          username: you.username,
          ready: Boolean(you.ready),
          isCreator: Boolean(you.isCreator),
          connected: Boolean(you.connected)
        } : null,
        opponent: opponent ? {
          userId: opponent.userId,
          username: opponent.username,
          ready: Boolean(opponent.ready),
          isCreator: Boolean(opponent.isCreator),
          connected: Boolean(opponent.connected),
          disconnected: Boolean(opponent.disconnected),
          reconnectDeadline: opponent.reconnectDeadline || null
        } : null,
        players: gameRoom.players.map(p => ({
          userId: p.userId,
          username: p.username,
          ready: Boolean(p.ready),
          isCreator: Boolean(p.isCreator),
          connected: Boolean(p.connected),
          disconnected: Boolean(p.disconnected),
          reconnectDeadline: p.reconnectDeadline || null
        }))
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
    } catch (err) {
      console.error('Error in rejoinRoom handler:', err);
      socket.emit('rejoinError', {
        reason: 'SERVER_ERROR',
        message: 'Failed to rejoin room.'
      });
    }
  });

  // Handle player disconnection with 30-second Redis-backed grace period
  socket.on('disconnect', async () => {
    console.log(`User disconnected: ${socket.id}`);

    // Update open battles list
    const newOpenBattles = await getAllOpenBattles();
    io.emit('openBattlesUpdate', { openBattles: newOpenBattles });

    // Remove from waiting queue if applicable
    if (waitingPlayers.has(socket.id)) {
      waitingPlayers.delete(socket.id);
    }

    // Look up room via reverse index and start 30-second grace period (do NOT abandon immediately)
    const roomCode = await getRoomCodeBySocket(redisClient, socket.id);
    if (!roomCode) return;

    const disconnectToken = uuidv4();
    const discResult = await markPlayerDisconnected(redisClient, roomCode, {
      socketId: socket.id,
      disconnectToken,
      gracePeriodMs: activeGracePeriodMs,
      nowMs: activeNowFn()
    }, ROOM_SAFETY_TTL_SECONDS);

    if (!discResult.ok) {
      return;
    }

    const gameRoom = discResult.room;
    const disconnectedPlayer = discResult.player;
    const gameId = `game_${gameRoom.roomCode}`;

    const opponentNotice = {
      roomCode: gameRoom.roomCode,
      userId: disconnectedPlayer.userId,
      username: disconnectedPlayer.username,
      reconnectDeadline: disconnectedPlayer.reconnectDeadline,
      gracePeriodMs: activeGracePeriodMs,
      version: gameRoom.version,
      message: `${disconnectedPlayer.username || 'Opponent'} disconnected. Waiting up to 30s to reconnect...`
    };

    io.to(gameId).emit('opponentDisconnected', opponentNotice);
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
  });
});

// Store game in Supabase
async function storeGameInSupabase(gameRoom) {
  try {
    // Log the full gameRoom received
    console.log('storeGameInSupabase received gameRoom:', JSON.stringify(gameRoom));
    // Check if we have valid Supabase credentials
    if (!supabaseUrl || supabaseUrl === 'https://your-supabase-url.supabase.co' || 
        !supabaseKey || supabaseKey === 'your-supabase-key') {
      console.log('Skipping Supabase storage: Invalid credentials');
      return;
    }
    
    // Ensure bet_amount is set
    let betAmount = gameRoom.betAmount;
    if (betAmount === undefined || betAmount === null) {
      console.warn('Warning: betAmount is missing in gameRoom, defaulting to 0');
      betAmount = 0;
    }
    
    const { data, error } = await supabase
      .from('games')
      .insert([
        {
          room_code: gameRoom.roomCode,
          bet_amount: betAmount,
          status: gameRoom.status,
          created_at: gameRoom.createdAt || new Date().toISOString(),
          game_type: 'ludo',
          game_data: {
            players: gameRoom.players.map(p => ({
              user_id: p.userId,
              username: p.username
            }))
          }
        }
      ])
      .select();
    
    if (error) throw error;
    console.log('Game stored in Supabase:', data);

    if (data && data.length > 0) {
      const gameId = data[0].id;
      // Insert players into game_players junction table for RLS policies
      const playerInserts = gameRoom.players.map((p, idx) => ({
        game_id: gameId,
        user_id: p.userId,
        username: p.username,
        position: idx + 1,
        ready: true
      }));
      
      const { error: playersError } = await supabase
        .from('game_players')
        .insert(playerInserts);
        
      if (playersError) {
        console.error('Error storing game players in Supabase:', playersError);
      } else {
        console.log('Game players stored in Supabase successfully');
      }
    }
  } catch (error) {
    console.error('Error storing game in Supabase:', error);
  }
}

// Update game in Supabase
async function updateGameInSupabase(gameRoom) {
  try {
    // Check if we have valid Supabase credentials
    if (!supabaseUrl || supabaseUrl === 'https://your-supabase-url.supabase.co' || 
        !supabaseKey || supabaseKey === 'your-supabase-key') {
      console.log('Skipping Supabase update: Invalid credentials');
      return;
    }
    
    const { data, error } = await supabase
      .from('games')
      .update({ status: gameRoom.status })
      .eq('room_code', gameRoom.roomCode);
    
    if (error) throw error;
    console.log('Game updated in Supabase:', data);
  } catch (error) {
    console.error('Error updating game in Supabase:', error);
  }
}

// Process referral rewards when a user wins a game
async function processReferralRewards(userId, winAmount, roomCode = '') {
  try {
    console.log(`Processing referral rewards for user ${userId} with win amount ${winAmount}`);
    
    // Skip if winAmount is too small
    if (winAmount <= 0) {
      console.log('Win amount is zero or negative, skipping referral rewards');
      return;
    }
    
    // Find if this user was referred by someone
    const { data: referralData, error: referralError } = await supabase
      .from('referrals')
      .select('referrer_id, referral_code, profiles(username)')
      .eq('referred_id', userId)
      .eq('status', 'pending')  // Only process for pending referrals
      .single();
    
    if (referralError) {
      console.log('No pending referral found for this user');
      return;
    }
    
    if (referralData) {
      const referrerId = referralData.referrer_id;
      const referralCode = referralData.referral_code;
      const referredUsername = referralData.profiles?.username || 'a user';
      
      // Get the referred user's username for the transaction description
      const { data: referredUserData, error: referredUserError } = await supabase
        .from('profiles')
        .select('username')
        .eq('id', userId)
        .single();
        
      const referredName = referredUserError ? 'a user' : (referredUserData?.username || 'a user');
      
      // Calculate 3% of the win amount
      const rewardAmount = Math.floor(winAmount * 0.03);
      console.log(`Calculated reward: ${rewardAmount} (3% of ${winAmount})`);
      
      if (rewardAmount <= 0) {
        console.log('Calculated reward is too small, skipping');
        return;
      }
      
      // Begin a Supabase transaction
      // 1. Create a record in referral_rewards table
      const { data: rewardData, error: rewardError } = await supabase
        .from('referral_rewards')
        .insert([{
          referrer_id: referrerId,
          referred_id: userId,
          amount: rewardAmount,
          created_at: new Date().toISOString(),
          referral_code: referralCode,
          win_amount: winAmount,
          status: 'completed'
        }]);
      
      if (rewardError) {
        console.error('Error creating referral reward:', rewardError);
        return;
      }
      
      // 2. Update the referrer's wallet balance
      const { data: walletData, error: walletError } = await supabase
        .from('wallets')
        .select('balance')
        .eq('user_id', referrerId)
        .single();
      
      if (walletError) {
        console.error('Error fetching referrer wallet:', walletError);
        return;
      }
      
      const newBalance = walletData.balance + rewardAmount;
      
      const { error: updateError } = await supabase
        .from('wallets')
        .update({ balance: newBalance })
        .eq('user_id', referrerId);
      
      if (updateError) {
        console.error('Error updating referrer wallet:', updateError);
        return;
      }
      
      // 3. Create a wallet transaction record for the referrer
      const transactionDescription = `Referral reward (3%) from ${referredName}'s win in match ${roomCode}`;
      
      const { error: transactionError } = await supabase
        .from('wallet_transactions')
        .insert([{
          user_id: referrerId,
          amount: rewardAmount,
          type: 'referral',
          description: transactionDescription,
          status: 'approved',
          balance_after: newBalance,
          created_at: new Date().toISOString(),
          metadata: {
            referred_id: userId,
            referred_username: referredName,
            referral_code: referralCode,
            win_amount: winAmount,
            room_code: roomCode
          }
        }]);
      
      if (transactionError) {
        console.error('Error creating referrer transaction record:', transactionError);
        // Continue processing even if transaction record fails
      }
      
      // 4. Update the referral status to 'completed'
      const { error: statusError } = await supabase
        .from('referrals')
        .update({ status: 'completed' })
        .eq('referred_id', userId)
        .eq('referrer_id', referrerId);
      
      if (statusError) {
        console.error('Error updating referral status:', statusError);
        return;
      }
      
      console.log(`Successfully processed referral reward of ${rewardAmount} for referrer ${referrerId}`);
      return {
        success: true,
        referrerId,
        rewardAmount,
        newBalance
      };
    }
    return { success: false, reason: 'No referral data found' };
  } catch (error) {
    console.error('Error processing referral rewards:', error);
    return { success: false, error: error.message };
  }
}

// API endpoints
app.post('/api/verify-match', async (req, res) => {
  try {
    const { matchId, winnerId, winAmount } = req.body;
    
    if (!matchId || !winnerId || !winAmount) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    
    console.log(`Processing match verification: Match ID ${matchId}, Winner ID ${winnerId}, Win Amount ${winAmount}`);
    
    // Verify the match exists
    const { data: matchData, error: matchError } = await supabase
      .from('match_verifications')
      .select('*, games(room_code, bet_amount)')
      .eq('id', matchId)
      .single();
    
    if (matchError) {
      return res.status(404).json({ error: 'Match not found' });
    }
    
    // Get game details for transaction description
    const roomCode = matchData.room_code;
    const betAmount = matchData.games?.bet_amount || 0;
    
    // Update match status to verified
    const { error: updateError } = await supabase
      .from('match_verifications')
      .update({ 
        status: 'verified', 
        verified_at: new Date().toISOString() 
      })
      .eq('id', matchId);
    
    if (updateError) {
      return res.status(500).json({ error: 'Failed to update match status' });
    }
    
    // Also update game status and winner_id in Supabase games table to completed
    await supabase
      .from('games')
      .update({ 
        status: 'completed',
        winner_id: winnerId
      })
      .eq('room_code', roomCode);
    
    // Update winner's wallet
    const { data: walletData, error: walletError } = await supabase
      .from('wallets')
      .select('balance')
      .eq('user_id', winnerId)
      .single();
    
    if (walletError) {
      return res.status(500).json({ error: 'Failed to fetch winner wallet' });
    }
    
    const newBalance = walletData.balance + winAmount;
    
    // Update wallet balance
    const { error: updateWalletError } = await supabase
      .from('wallets')
      .update({ balance: newBalance })
      .eq('user_id', winnerId);
    
    if (updateWalletError) {
      return res.status(500).json({ error: 'Failed to update winner wallet' });
    }
    
    // Create wallet transaction record for the winner
    const { error: transactionError } = await supabase
      .from('wallet_transactions')
      .insert([{
        user_id: winnerId,
        amount: winAmount,
        type: 'win',
        description: `Win from match ${roomCode}`,
        status: 'approved',
        balance_after: newBalance,
        created_at: new Date().toISOString(),
        metadata: {
          match_id: matchId,
          room_code: roomCode,
          bet_amount: betAmount
        }
      }]);
    
    if (transactionError) {
      console.error('Error creating transaction record:', transactionError);
      // Continue processing even if transaction record fails
    }
    
    // Process referral rewards
    await processReferralRewards(winnerId, winAmount, roomCode);
    
    return res.status(200).json({ 
      success: true, 
      message: 'Match verified and rewards distributed',
      data: {
        winAmount,
        newBalance
      }
    });
  } catch (error) {
    console.error('Error verifying match:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Start / stop helpers so tests can import server.cjs without auto-binding port 3001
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
  startServer,
  stopServer
};