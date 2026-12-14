import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer, redisClient } = require('../server.cjs');
const rooms = require('../lib/redisRooms.cjs');

let baseUrl;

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
  await stopServer();
});

test('room creation and retrieval persist in Redis with reverse index', async () => {
  const alice = await connectAndWait('token-alice');

  const created = await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', {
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

test('joining a room persists both players and rejects a 3rd unauthorized user', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');
  const mallory = await connectAndWait('token-mallory');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', {
      username: 'alice',
      roomCode: 'JOIN22',
      opponentId: null,
      opponentSocketId: null,
      betAmount: 50
    });
  });

  const [joinedPayload] = await Promise.all([
    new Promise((resolve) => bob.once('roomJoined', resolve)),
    new Promise((resolve) => alice.once('opponentJoined', resolve)),
    Promise.resolve().then(() => bob.emit('joinWithRoomCode', { username: 'bob', roomCode: 'JOIN22' }))
  ]);

  assert.equal(joinedPayload.roomCode, 'JOIN22');

  const stored = await rooms.getRoom(redisClient, 'JOIN22');
  assert.equal(stored.players[0].userId, 'user-alice-1');
  assert.equal(stored.players[1].userId, 'user-bob-2');
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bob.id), 'JOIN22');

  // 3rd user must be rejected with ROOM_FULL
  const err = await new Promise((resolve) => {
    mallory.once('roomError', resolve);
    mallory.emit('joinWithRoomCode', { username: 'mallory', roomCode: 'JOIN22' });
  });
  assert.match(err.message, /full/i);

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
    alice.emit('createRoomCode', {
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

  const battleId = 'test-cancel-battle-1';
  await redisClient.hSet('matchedBattles', battleId, JSON.stringify({
    id: battleId,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    entryFee: 50,
    status: 'matched'
  }));

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', {
      username: 'alice',
      roomCode: 'DEL444',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 50
    });
  });

  await new Promise((resolve) => {
    bob.once('matchCancelled', resolve);
    alice.emit('cancelMatch', { battleId, roomCode: 'DEL444', username: 'alice' });
  });

  assert.equal(await rooms.getRoom(redisClient, 'DEL444'), null);
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, alice.id), null);

  alice.disconnect();
  bob.disconnect();
});

test('room state and ready status survive a Node.js server restart against the same Redis instance', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', {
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

test('startGame winning battle and Redis gameRoom agree on ownership', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');
  const carol = await connectAndWait('token-carol');
  const dave = await connectAndWait('token-dave');

  const battleA = 'test-persist-battle-A';
  const battleB = 'test-persist-battle-B';
  await redisClient.hSet('runningBattles', battleA, JSON.stringify({
    id: battleA,
    entryFee: 75,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    status: 'running'
  }));
  await redisClient.hSet('runningBattles', battleB, JSON.stringify({
    id: battleB,
    entryFee: 75,
    creator: { userId: 'user-carol-4', username: 'carol', socketId: carol.id },
    opponent: { userId: 'user-dave-5', username: 'dave', socketId: dave.id },
    status: 'running'
  }));

  const [resA, resB] = await Promise.all([
    new Promise((resolve) => {
      alice.once('gameCreated', (d) => resolve({ battle: battleA, type: 'created', d }));
      alice.once('battleError', (e) => resolve({ battle: battleA, type: 'error', e }));
      alice.emit('startGame', { battleId: battleA, roomCode: 'OWNR66' });
    }),
    new Promise((resolve) => {
      carol.once('gameCreated', (d) => resolve({ battle: battleB, type: 'created', d }));
      carol.once('battleError', (e) => resolve({ battle: battleB, type: 'error', e }));
      carol.emit('startGame', { battleId: battleB, roomCode: 'OWNR66' });
    })
  ]);

  const winner = [resA, resB].find((r) => r.type === 'created');
  const loser = [resA, resB].find((r) => r.type === 'error');
  assert.ok(winner);
  assert.ok(loser);

  const storedRoom = await rooms.getRoom(redisClient, 'OWNR66');
  const storedWinnerBattle = JSON.parse(await redisClient.hGet('runningBattles', winner.battle));
  assert.equal(storedRoom.battleId, winner.battle);
  assert.equal(storedWinnerBattle.roomCode, 'OWNR66');

  await rooms.deleteRoom(redisClient, 'OWNR66');
  await redisClient.hDel('runningBattles', battleA);
  await redisClient.hDel('runningBattles', battleB);
  alice.disconnect();
  bob.disconnect();
  carol.disconnect();
  dave.disconnect();
});

