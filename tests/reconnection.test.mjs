import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';

const require = createRequire(import.meta.url);
const {
  supabase,
  startServer,
  stopServer,
  redisClient,
  handleGracePeriodExpiry,
  processDueDisconnectExpiries
} = require('../server/index.cjs');
const rooms = require('../server/lib/redisRooms.cjs');
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';
import { seedAndShare, cleanupBattles, walletsFor } from './helpers/match.mjs';

let baseUrl;
let fake;
let restoreSupabase;
let fakeNow = 1700000000000;

const TOKENS = {
  'token-alice': { id: 'user-alice-1', email: 'alice@example.com' },
  'token-bob': { id: 'user-bob-2', email: 'bob@example.com' },
  'token-mallory': { id: 'user-mallory-3', email: 'mallory@example.com' }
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

const TEST_ROOMS = [
  'REC111', 'REC222', 'REC333', 'REC444', 'REC555', 'REC666', 'REC777', 'REC888',
  'REC999', 'RECA11', 'RECB22'
];

test.before(async () => {
  fake = createFakeSupabase({ tables: { wallets: walletsFor(TOKENS), wallet_transactions: [], games: [], game_players: [] } });
  restoreSupabase = installFake(supabase, fake);
  supabase.auth.getUser = async (token) => {
    const user = TOKENS[token];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('Invalid token') };
  };
  const srv = await startServer({
    port: 0,
    gracePeriodMs: 30000,
    nowFn: () => fakeNow,
    expirySweepIntervalMs: 60000
  });
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
  for (const code of TEST_ROOMS) {
    await rooms.deleteRoom(redisClient, code).catch(() => {});
  }
  await redisClient.del(rooms.DISCONNECT_DEADLINES_KEY);
});

test.after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const code of TEST_ROOMS) {
    await rooms.deleteRoom(redisClient, code).catch(() => {});
  }
  await redisClient.del(rooms.DISCONNECT_DEADLINES_KEY);
  await cleanupBattles(redisClient, Object.values(TOKENS).map((u) => u.id));
  restoreSupabase();
  await stopServer();
});

test('disconnect marks player disconnected with 30s deadline and preserves room and opponent ready state', async () => {
  fakeNow = 1700000000000;
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC111',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 100
    });
  });

  await new Promise((resolve) => {
    alice.once('directReadyUpdate', resolve);
    alice.emit('playerReady', { roomCode: 'REC111', username: 'alice' });
  });

  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob.disconnect();
  const oppDisc = await oppDiscPromise;

  assert.equal(oppDisc.roomCode, 'REC111');
  assert.equal(oppDisc.userId, 'user-bob-2');
  assert.equal(oppDisc.gracePeriodMs, 30000);

  const stored = await rooms.getRoom(redisClient, 'REC111');
  assert.ok(stored, 'Room must remain in Redis during grace period');
  assert.equal(stored.status, 'waiting');
  assert.equal(stored.players[0].ready, true);
  assert.equal(stored.players[0].connected, true);
  assert.equal(stored.players[1].connected, false);
  assert.equal(stored.players[1].disconnected, true);
  assert.ok(stored.players[1].disconnectToken);
  assert.equal(stored.players[1].reconnectDeadlineMs, fakeNow + 30000);

  alice.disconnect();
});

test('authenticated original player reconnects within 30s, restores snapshot, and notifies opponent', async () => {
  fakeNow = 1700000010000;
  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC222',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 150
    });
  });

  await new Promise((resolve) => {
    alice.once('directReadyUpdate', resolve);
    alice.emit('playerReady', { roomCode: 'REC222', username: 'alice' });
  });

  const bobOldSocketId = bob1.id;
  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob1.disconnect();
  await oppDiscPromise;

  // Reconnect with a new socket ID 10 seconds later (< 30s)
  fakeNow += 10000;
  const bob2 = await connectAndWait('token-bob');
  assert.notEqual(bob2.id, bobOldSocketId);

  const [snapshot, oppReconn] = await Promise.all([
    new Promise((resolve) => bob2.once('roomSnapshot', resolve)),
    new Promise((resolve) => alice.once('opponentReconnected', resolve)),
    Promise.resolve().then(() => bob2.emit('rejoinRoom', { roomCode: 'REC222' }))
  ]);

  assert.equal(snapshot.roomCode, 'REC222');
  assert.equal(snapshot.betAmount, 150);
  assert.equal(snapshot.you.userId, 'user-bob-2');
  assert.equal(snapshot.you.connected, true);
  assert.equal(snapshot.opponent.userId, 'user-alice-1');
  assert.equal(snapshot.opponent.ready, true);
  assert.equal(oppReconn.userId, 'user-bob-2');

  // Reverse index updated to new socket and old socket cleared
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bobOldSocketId), null);
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bob2.id), 'REC222');

  alice.disconnect();
  bob2.disconnect();
});

test('unrelated authenticated user cannot rejoin or take another participant slot', async () => {
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');
  const mallory = await connectAndWait('token-mallory');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC333',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 50
    });
  });

  const rejoinErr = await new Promise((resolve) => {
    mallory.once('rejoinError', resolve);
    mallory.emit('rejoinRoom', { roomCode: 'REC333' });
  });
  assert.equal(rejoinErr.reason, 'NOT_A_MEMBER');

  const shareErr = await new Promise((resolve) => {
    mallory.once('roomError', resolve);
    mallory.emit('createRoomCode', { battleId: 'seed-REC333', roomCode: 'MALL02' });
  });
  assert.match(shareErr.message, /Only the battle creator/i);

  alice.disconnect();
  bob.disconnect();
  mallory.disconnect();
});

test('stale socket disconnect and stale expiry timer cannot affect recovered room', async () => {
  fakeNow = 1700000020000;
  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC444',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 100
    });
  });

  const bobOldId = bob1.id;
  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob1.disconnect();
  await oppDiscPromise;

  const afterDisc = await rooms.getRoom(redisClient, 'REC444');
  const oldToken = afterDisc.players[1].disconnectToken;

  // Bob reconnects before deadline
  fakeNow += 5000;
  const bob2 = await connectAndWait('token-bob');
  await new Promise((resolve) => {
    bob2.once('roomSnapshot', resolve);
    bob2.emit('rejoinRoom', { roomCode: 'REC444' });
  });

  // Stale disconnect on old socket is rejected and does not touch bob2
  const staleDisc = await rooms.markPlayerDisconnected(redisClient, 'REC444', {
    socketId: bobOldId,
    disconnectToken: 'stale-tok-2',
    nowMs: fakeNow
  });
  assert.equal(staleDisc.ok, false);
  assert.equal(staleDisc.reason, 'SOCKET_NOT_CURRENT');
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bob2.id), 'REC444');

  // Even after 30s passes, old expiry timer callback is a no-op
  fakeNow += 40000;
  const expiryResult = await handleGracePeriodExpiry('REC444', bobOldId, oldToken);
  assert.equal(expiryResult.expired, false);
  assert.equal(expiryResult.reason, 'PLAYER_RECOVERED_OR_MISMATCH');

  const finalRoom = await rooms.getRoom(redisClient, 'REC444');
  assert.equal(finalRoom.status, 'waiting');
  assert.equal(finalRoom.players[1].connected, true);
  assert.equal(finalRoom.players[1].socketId, bob2.id);

  alice.disconnect();
  bob2.disconnect();
});

test('unrecovered player expires after 30s deadline and emits roomAbandoned', async () => {
  fakeNow = 1700000030000;
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC555',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 100
    });
  });

  const bobId = bob.id;
  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob.disconnect();
  await oppDiscPromise;

  const afterDisc = await rooms.getRoom(redisClient, 'REC555');
  const token = afterDisc.players[1].disconnectToken;

  // Before 30s deadline -> cannot expire
  fakeNow += 15000;
  const earlyExpiry = await handleGracePeriodExpiry('REC555', bobId, token);
  assert.equal(earlyExpiry.expired, false);
  assert.equal(earlyExpiry.reason, 'DEADLINE_NOT_REACHED');

  // After 30s deadline -> expires and notifies Alice
  fakeNow += 20000;
  const [abandonedPayload, expiryResult] = await Promise.all([
    new Promise((resolve) => alice.once('roomAbandoned', resolve)),
    handleGracePeriodExpiry('REC555', bobId, token)
  ]);

  assert.equal(expiryResult.expired, true);
  assert.equal(abandonedPayload.roomCode, 'REC555');

  const finalRoom = await rooms.getRoom(redisClient, 'REC555');
  assert.equal(finalRoom.status, 'abandoned');

  alice.disconnect();
});

test('room survives server restart during grace period and reconnects before deadline', async () => {
  fakeNow = 1700000040000;
  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC666',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 200
    });
  });

  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob1.disconnect();
  await oppDiscPromise;

  // Cleanly remove alice's socket mapping before restart test so alice doesn't also enter grace
  await rooms.deleteSocketRoom(redisClient, alice.id);
  alice.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Restart server 10s into the 30s grace period
  fakeNow += 10000;
  await stopServer({ closeRedis: false });
  const restarted = await startServer({
    port: 0,
    gracePeriodMs: 30000,
    nowFn: () => fakeNow,
    expirySweepIntervalMs: 60000
  });
  baseUrl = `http://127.0.0.1:${restarted.address().port}`;

  // Bob reconnects after restart before the 30s deadline
  const bob2 = await connectAndWait('token-bob');
  const snapshot = await new Promise((resolve) => {
    bob2.once('roomSnapshot', resolve);
    bob2.emit('rejoinRoom', { roomCode: 'REC666' });
  });

  assert.equal(snapshot.roomCode, 'REC666');
  assert.equal(snapshot.status, 'waiting');
  assert.equal(snapshot.you.connected, true);

  bob2.disconnect();
});

test('expired disconnect deadline is processed on server restart recovery', async () => {
  fakeNow = 1700000050000;
  const alice = await connectAndWait('token-alice');
  const bob = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC777',
      opponentId: 'user-bob-2',
      opponentSocketId: bob.id,
      betAmount: 100
    });
  });

  const oppDiscPromise = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob.disconnect();
  await oppDiscPromise;

  await rooms.deleteSocketRoom(redisClient, alice.id);
  alice.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Advance clock past 30s while server is down, then restart
  await stopServer({ closeRedis: false });
  fakeNow += 35000;
  const restarted = await startServer({
    port: 0,
    gracePeriodMs: 30000,
    nowFn: () => fakeNow,
    expirySweepIntervalMs: 60000
  });
  baseUrl = `http://127.0.0.1:${restarted.address().port}`;

  const afterRestart = await rooms.getRoom(redisClient, 'REC777');
  assert.equal(afterRestart.status, 'abandoned');
  assert.equal(afterRestart.abandonedReason, 'disconnect_grace_expired');
});

test('concurrent reconnect and expiry operations cannot both win', async () => {
  fakeNow = 1700000060000;
  await rooms.saveNewRoom(redisClient, {
    roomCode: 'REC888',
    betAmount: 100,
    status: 'waiting',
    players: [
      { userId: 'user-alice-1', username: 'alice', socketId: 's-alice', ready: true, isCreator: true },
      { userId: 'user-bob-2', username: 'bob', socketId: 's-bob-old', ready: false, isCreator: false }
    ]
  });

  await rooms.markPlayerDisconnected(redisClient, 'REC888', {
    socketId: 's-bob-old',
    disconnectToken: 'tok-race',
    gracePeriodMs: 30000,
    nowMs: fakeNow
  });

  fakeNow += 31000;

  const [rebindRes, expireRes] = await Promise.all([
    rooms.rebindPlayerSocket(redisClient, 'REC888', {
      userId: 'user-bob-2',
      newSocketId: 's-bob-new',
      nowMs: fakeNow
    }),
    rooms.expireDisconnectIfStillPending(redisClient, 'REC888', {
      oldSocketId: 's-bob-old',
      disconnectToken: 'tok-race',
      nowMs: fakeNow
    })
  ]);

  // Exactly one operation can succeed
  assert.notEqual(rebindRes.ok, expireRes.expired);
});

test('reconnect 1ms before deadline succeeds, while reconnect at exact 30s deadline fails before sweep', async () => {
  fakeNow = 1700000070000;
  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'REC999',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 100
    });
  });

  // First disconnect at T0 -> reconnect at T0 + 29999 (1ms before deadline) must succeed
  const oppDisc1 = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob1.disconnect();
  await oppDisc1;

  fakeNow += 29999;
  const bob2 = await connectAndWait('token-bob');
  const snap1 = await new Promise((resolve) => {
    bob2.once('roomSnapshot', resolve);
    bob2.emit('rejoinRoom', { roomCode: 'REC999' });
  });
  assert.equal(snap1.roomCode, 'REC999');
  assert.equal(snap1.you.connected, true);

  // Second disconnect at T1 -> advance to exact T1 + 30000 (before expiry sweep runs)
  const oppDisc2 = new Promise((resolve) => alice.once('opponentDisconnected', resolve));
  bob2.disconnect();
  await oppDisc2;

  const beforeLateRoom = await rooms.getRoom(redisClient, 'REC999');
  const expectedToken = beforeLateRoom.players[1].disconnectToken;
  const expectedDeadline = beforeLateRoom.players[1].reconnectDeadlineMs;
  const aliceSocketId = alice.id;

  fakeNow += 30000; // Exact deadline: nowMs === reconnectDeadlineMs
  const bob3 = await connectAndWait('token-bob');
  const lateErr = await new Promise((resolve) => {
    bob3.once('rejoinError', resolve);
    bob3.emit('rejoinRoom', { roomCode: 'REC999' });
  });
  assert.equal(lateErr.reason, 'GRACE_PERIOD_EXPIRED');

  // Disconnected state and deadline must NOT be cleared by rejected rejoin
  const afterLateRoom = await rooms.getRoom(redisClient, 'REC999');
  assert.equal(afterLateRoom.players[1].disconnected, true);
  assert.equal(afterLateRoom.players[1].disconnectToken, expectedToken);
  assert.equal(afterLateRoom.players[1].reconnectDeadlineMs, expectedDeadline);

  // Expiry worker still processes the pending expiration and cleans up both players' reverse indexes
  const expiryResults = await processDueDisconnectExpiries();
  assert.ok(expiryResults.some((r) => r.expired && r.room.roomCode === 'REC999'));
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, aliceSocketId), null);
  assert.equal(await rooms.getRoomCodeBySocket(redisClient, bob2.id), null);

  const abandonedRoom = await rooms.getRoom(redisClient, 'REC999');
  assert.equal(abandonedRoom.status, 'abandoned');

  alice.disconnect();
  bob3.disconnect();
});

test('stale socket cannot mutate room via playerReady after rebinding', async () => {
  fakeNow = 1700000140000;
  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'RECA11',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 100
    });
  });

  // Bob reconnects with bob2 while bob1 is still open
  const bob2 = await connectAndWait('token-bob');
  await new Promise((resolve) => {
    bob2.once('roomSnapshot', resolve);
    bob2.emit('rejoinRoom', { roomCode: 'RECA11' });
  });

  const beforeStale = await rooms.getRoom(redisClient, 'RECA11');

  // Old socket bob1 attempts playerReady -> must be rejected by PLAYER_READY_LUA
  bob1.emit('playerReady', { roomCode: 'RECA11', username: 'bob' });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const afterStale = await rooms.getRoom(redisClient, 'RECA11');
  assert.equal(afterStale.players[1].ready, false);
  assert.equal(afterStale.version, beforeStale.version);

  // New socket bob2 can legitimately mark ready
  await new Promise((resolve) => {
    bob2.once('directReadyUpdate', resolve);
    bob2.emit('playerReady', { roomCode: 'RECA11', username: 'bob' });
  });

  const afterValid = await rooms.getRoom(redisClient, 'RECA11');
  assert.equal(afterValid.players[1].ready, true);

  alice.disconnect();
  bob1.disconnect();
  bob2.disconnect();
});

test('reconnection and repeated playerReady do not trigger duplicate wallet deductions', async () => {
  fakeNow = 1700000160000;
  const balanceOf = (id) => fake.db.wallets.find((w) => w.user_id === id).balance;
  const betCount = () => fake.db.wallet_transactions.filter((t) => t.type === 'bet' && t.metadata?.room_code === 'RECB22').length;
  const aliceBefore = balanceOf('user-alice-1');
  const bobBefore = balanceOf('user-bob-2');

  const alice = await connectAndWait('token-alice');
  const bob1 = await connectAndWait('token-bob');

  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    seedAndShare(redisClient, TOKENS, alice, {
      username: 'alice',
      roomCode: 'RECB22',
      opponentId: 'user-bob-2',
      opponentSocketId: bob1.id,
      betAmount: 100
    });
  });

  // Both players mark ready -> entry fees taken once each
  await Promise.all([
    new Promise((resolve) => alice.once('gameStart', resolve)),
    new Promise((resolve) => bob1.once('gameStart', resolve)),
    Promise.resolve().then(() => {
      alice.emit('playerReady', { roomCode: 'RECB22' });
      bob1.emit('playerReady', { roomCode: 'RECB22' });
    })
  ]);

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(balanceOf('user-alice-1'), aliceBefore - 100);
  assert.equal(balanceOf('user-bob-2'), bobBefore - 100);
  assert.equal(betCount(), 2);

  // Once the game has started, leaving the site (e.g. to upload the result) must not abandon it
  const noDisconnectNotice = new Promise((resolve, reject) => {
    const h = () => reject(new Error('started game should not track disconnects'));
    alice.once('opponentDisconnected', h);
    setTimeout(() => { alice.off('opponentDisconnected', h); resolve(); }, 300);
  });
  bob1.disconnect();
  await noDisconnectNotice;

  // Bob comes back and presses Ready again: he gets the start signal but pays nothing more
  const bob2 = await connectAndWait('token-bob');
  const snapshot = await new Promise((resolve) => {
    bob2.once('roomSnapshot', resolve);
    bob2.emit('rejoinRoom', { roomCode: 'RECB22' });
  });
  assert.equal(snapshot.deductionsProcessed, true);
  assert.equal(snapshot.status, 'active');

  await new Promise((resolve) => {
    bob2.once('gameStart', resolve);
    bob2.emit('playerReady', { roomCode: 'RECB22' });
  });

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(balanceOf('user-bob-2'), bobBefore - 100, 'Wallet deductions must not repeat after reconnect');
  assert.equal(betCount(), 2, 'Wallet transaction inserts must not repeat after reconnect');

  alice.disconnect();
  bob2.disconnect();
});
