import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer, redisClient } = require('../server/index.cjs');
const rooms = require('../server/lib/redisRooms.cjs');
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';
import { seedAndShare, seedMatchedBattle, cleanupBattles, walletsFor, waitFor } from './helpers/match.mjs';

let baseUrl;
let fake;
let restoreSupabase;

const TOKENS = {
  'token-alice': { id: 'user-alice-1', email: 'alice@example.com' },
  'token-bob': { id: 'user-bob-2', email: 'bob@example.com' },
  'token-mallory': { id: 'user-mallory-3', email: 'mallory@example.com' },
  'token-carol': { id: 'user-carol-4', email: 'carol@example.com' },
  'token-dave': { id: 'user-dave-5', email: 'dave@example.com' }
};

function connectClient(token) {
  return ioClient(baseUrl, {
    transports: ['websocket'],
    reconnection: false,
    auth: { token }
  });
}

async function connectAndWait(token) {
  const s = connectClient(token);
  await new Promise((resolve, reject) => {
    s.once('connect', resolve);
    s.once('connect_error', reject);
  });
  return s;
}

test.before(async () => {
  supabase.auth.getUser = async (token) => {
    const user = TOKENS[token];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('Invalid token') };
  };
  fake = createFakeSupabase({ tables: { wallets: walletsFor(TOKENS), wallet_transactions: [], games: [], game_players: [] } });
  restoreSupabase = installFake(supabase, fake);
  const srv = await startServer(0);
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
  for (const code of ['PERS11', 'JOIN22', 'CONC33', 'DEL444', 'REST55', 'OWNR66']) {
    await rooms.deleteRoom(redisClient, code).catch(() => {});
  }
});

test.after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const code of ['PERS11', 'JOIN22', 'CONC33', 'DEL444', 'REST55', 'OWNR66']) {
    await rooms.deleteRoom(redisClient, code).catch(() => {});
  }
  await cleanupBattles(redisClient, Object.values(TOKENS).map((u) => u.id));
  restoreSupabase();
  await stopServer();
});

test('room creation and retrieval persist in Redis with reverse index', async () => {
  const alice = await connectAndWait('token-alice');

  const created = await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'PERS11',
      opponentId: 'user-bob-2',
      opponentSocketId: null,
      betAmount: 100
    });
  });

  assert.equal(created.roomCode, 'PERS11');

  const stored = await rooms.getRoom(redisClient, 'PERS11');
  assert.ok(stored);
  assert.equal(stored.roomCode, 'PERS11');
  assert.equal(stored.betAmount, 100);
  assert.equal(stored.status, 'waiting');
  assert.equal(stored.players[0].userId, 'user-alice-1');
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, alice.id), 'PERS11');

  await rooms.deleteRoom(redisClient, 'PERS11');
  alice.disconnect();
});

test('sharing a room code puts both matched players in the room; outsiders cannot get in', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');
  const mallory = await connectAndWait('token-mallory');

  const [, codeForBob] = await Promise.all([
    waitFor(alice, 'roomCreated'),
    waitFor(bob, 'roomCodeAvailable'),
    Promise.resolve().then(() => seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice', roomCode: 'JOIN22', opponentId: 'user-bob-2', opponentSocketId: bob.id, betAmount: 50
    }))
  ]);
  assert.equal(codeForBob.roomCode, 'JOIN22');

  const stored = await rooms.getRoom(redisClient, 'JOIN22');
  assert.equal(stored.players[0].userId, 'user-alice-1');
  assert.equal(stored.players[1].userId, 'user-bob-2');
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bob.id), 'JOIN22');

  // A 3rd user can neither rejoin the room nor take over the battle's room code
  const rejoinErr = await new Promise((resolve) => {
    mallory.once('rejoinError', resolve);
    mallory.emit('rejoinRoom', { roomCode: 'JOIN22' });
  });
  assert.equal(rejoinErr.reason, 'NOT_A_MEMBER');
  const shareErr = await new Promise((resolve) => {
    mallory.once('roomError', resolve);
    mallory.emit('createRoomCode', { battleId: 'seed-JOIN22', roomCode: 'MALL01' });
  });
  assert.match(shareErr.message, /Only the battle creator/i);

  await rooms.deleteRoom(redisClient, 'JOIN22');
  alice.disconnect();
  bob.disconnect();
  mallory.disconnect();
});

test('concurrent playerReady mutations persist both ready states and claim deductions once', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'CONC33',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 100
    });
  });

  await Promise.all([
    new Promise((resolve) => alice.once('gameStart', resolve)),
    new Promise((resolve) => bob.once('gameStart', resolve)),
    Promise.resolve().then(() => {
      alice.emit('playerReady', { roomCode: 'CONC33', username: 'alice' });
      bob.emit('playerReady', { roomCode: 'CONC33', username: 'bob' });
    })
  ]);

  const stored = await rooms.getRoom(redisClient, 'CONC33');
  assert.equal(stored.status, 'active');
  assert.equal(stored.players[0].ready, true);
  assert.equal(stored.players[1].ready, true);
  assert.equal(stored.deductionsProcessed, true);

  await rooms.deleteRoom(redisClient, 'CONC33');
  alice.disconnect();
  bob.disconnect();
});

test('cancelMatch deletes the room and reverse indexes from Redis', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  const battleId = 'seed-cancel-1';
  await seedMatchedBattle(redisClient, {
    battleId,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    entryFee: 50
  });

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', { battleId, roomCode: 'DEL444' });
  });

  const cancelled = await new Promise((resolve) => {
    bob.once('matchCancelled', resolve);
    alice.emit('cancelMatch', { battleId });
  });
  assert.equal(cancelled.reason, 'CANCELLED');
  assert.match(cancelled.message, /cancelled by alice/i);

  assert.equal(await rooms.getRoom(redisClient, 'DEL444'), null);
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, alice.id), null);
  assert.equal(await redisClient.hGet('matchedBattles', battleId), null);

  alice.disconnect();
  bob.disconnect();
});

test('room state and ready status survive a Node.js server restart against the same Redis instance', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REST55',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 200
    });
  });

  await new Promise((resolve) => {
    alice.once('directReadyUpdate', resolve);
    alice.emit('playerReady', { roomCode: 'REST55', username: 'alice' });
  });

  // Disconnect clients cleanly BEFORE restarting server (avoiding disconnect-abandon in Stage 4)
  await rooms.deleteSocketRoom(redisClient, alice.id);
  await rooms.deleteSocketRoom(redisClient, bob.id);
  alice.disconnect();
  bob.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Restart Node.js server while retaining Redis data
  await stopServer({ closeRedis: false });
  const restarted = await startServer(0);
  baseUrl = `http://127.0.0.1:${restarted.address().port}`;

  const persistedAfterRestart = await rooms.getRoom(redisClient, 'REST55');
  assert.ok(persistedAfterRestart, 'Room must survive server restart');
  assert.equal(persistedAfterRestart.roomCode, 'REST55');
  assert.equal(persistedAfterRestart.betAmount, 200);
  assert.equal(persistedAfterRestart.players[0].userId, 'user-alice-1');
  assert.equal(persistedAfterRestart.players[0].ready, true);
  assert.equal(persistedAfterRestart.players[1].userId, 'user-bob-2');
  assert.equal(persistedAfterRestart.players[1].ready, false);

  await rooms.deleteRoom(redisClient, 'REST55');
});
