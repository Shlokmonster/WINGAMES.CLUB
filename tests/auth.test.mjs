import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';

const require = createRequire(import.meta.url);
const { io, supabase, startServer, stopServer, redisClient } = require('../server.cjs');
const { deleteRoom } = require('../lib/redisRooms.cjs');

let baseUrl;
let activeVerifier;

function connectClient(token) {
  return ioClient(baseUrl, {
    transports: ['websocket'],
    reconnection: false,
    auth: token === undefined ? undefined : { token }
  });
}

test.before(async () => {
  // Stub supabase.auth.getUser so tests run deterministically without live Supabase credentials
  supabase.auth.getUser = async (token) => activeVerifier(token);
  const srv = await startServer(0);
  const address = srv.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  // Allow in-flight async disconnect handlers to finish before closing Redis
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const code of ['GOOD77', 'IDEM55', 'UNAS44', 'CONC11', 'CONC22', 'COLL99']) {
    await deleteRoom(redisClient, code).catch(() => {});
  }
  await stopServer();
});

test('rejects Socket.IO connection when access token is missing', async () => {
  activeVerifier = async () => ({ data: { user: null }, error: new Error('missing') });
  const socket = connectClient(undefined);

  const err = await new Promise((resolve) => {
    socket.on('connect', () => resolve(new Error('Should not connect without token')));
    socket.on('connect_error', resolve);
  });

  socket.disconnect();
  assert.match(err.message, /Authentication required: missing access token/i);
});

test('rejects Socket.IO connection when access token is invalid or expired', async () => {
  activeVerifier = async () => ({ data: { user: null }, error: new Error('Invalid JWT') });
  const socket = connectClient('invalid-jwt-token');

  const err = await new Promise((resolve) => {
    socket.on('connect', () => resolve(new Error('Should not connect with invalid token')));
    socket.on('connect_error', resolve);
  });

  socket.disconnect();
  assert.match(err.message, /Authentication failed: invalid or expired access token/i);
});

test('accepts valid token and stores verified userId in socket.data.userId', async () => {
  activeVerifier = async (token) => {
    if (token === 'valid-token-alice') {
      return { data: { user: { id: 'user-alice-1', email: 'alice@example.com' } }, error: null };
    }
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const socket = connectClient('valid-token-alice');

  await new Promise((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
  });

  const serverSocket = io.sockets.sockets.get(socket.id);
  assert.ok(serverSocket, 'Server socket should exist');
  assert.equal(serverSocket.data.userId, 'user-alice-1');

  socket.disconnect();
});

test('client-supplied userId cannot impersonate another user in handlers', async () => {
  activeVerifier = async (token) => {
    if (token === 'valid-token-bob') {
      return { data: { user: { id: 'user-bob-2' } }, error: null };
    }
    return { data: { user: null }, error: new Error('Invalid') };
  };

  // Seed an open battle owned by Alice in Redis
  const battleId = 'test-auth-battle-1';
  await redisClient.hSet('openBattles', battleId, JSON.stringify({
    id: battleId,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: 'old-sock' },
    entryFee: 50,
    prize: 100,
    status: 'open'
  }));

  const bobSocket = connectClient('valid-token-bob');
  await new Promise((resolve, reject) => {
    bobSocket.on('connect', resolve);
    bobSocket.on('connect_error', reject);
  });

  // Bob attempts to delete Alice's battle by spoofing userId: 'user-alice-1'
  const battleErr = await new Promise((resolve) => {
    bobSocket.on('battleError', resolve);
    bobSocket.emit('deleteBattle', { battleId, userId: 'user-alice-1' });
  });

  assert.match(battleErr.message, /only delete battles you created/i);
  const stillExists = await redisClient.hGet('openBattles', battleId);
  assert.ok(stillExists, 'Alice battle should not be deleted by Bob spoofing userId');

  await redisClient.hDel('openBattles', battleId);
  bobSocket.disconnect();
});

test('rejects expired token then succeeds after token refresh and reconnect', async () => {
  activeVerifier = async (token) => {
    if (token === 'refreshed-token-alice') {
      return { data: { user: { id: 'user-alice-1' } }, error: null };
    }
    return { data: { user: null }, error: new Error('jwt expired') };
  };

  const socket = ioClient(baseUrl, {
    transports: ['websocket'],
    reconnection: false,
    auth: { token: 'expired-token-alice' }
  });

  const firstErr = await new Promise((resolve) => {
    socket.on('connect_error', resolve);
  });
  assert.match(firstErr.message, /Authentication failed/i);

  // Simulate frontend refreshing Supabase session and updating socket.auth.token before reconnecting
  socket.auth = { token: 'refreshed-token-alice' };
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });

  const serverSocket = io.sockets.sockets.get(socket.id);
  assert.equal(serverSocket.data.userId, 'user-alice-1');

  socket.disconnect();
});

test('non-participant cannot call startGame for another user battle', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-mallory') return { data: { user: { id: 'user-mallory-3' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const battleId = 'test-start-battle-1';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    roomCode: 'GAME11',
    entryFee: 50,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: 's-alice' },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: 's-bob' },
    status: 'running'
  }));

  const mallory = connectClient('token-mallory');
  await new Promise((resolve, reject) => {
    mallory.on('connect', resolve);
    mallory.on('connect_error', reject);
  });

  const err = await new Promise((resolve) => {
    mallory.on('battleError', resolve);
    mallory.emit('startGame', { battleId, roomCode: 'GAME11' });
  });

  assert.match(err.message, /not authorized to start this game/i);
  await redisClient.hDel('runningBattles', battleId);
  mallory.disconnect();
});

test('rejects startGame when battleId and roomCode mismatch', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const battleId = 'test-start-battle-2';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    roomCode: 'REAL99',
    entryFee: 50,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: 's-alice' },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: 's-bob' },
    status: 'running'
  }));

  const alice = connectClient('token-alice');
  await new Promise((resolve, reject) => {
    alice.on('connect', resolve);
    alice.on('connect_error', reject);
  });

  const err = await new Promise((resolve) => {
    alice.on('battleError', resolve);
    alice.emit('startGame', { battleId, roomCode: 'WRONG1' });
  });

  assert.match(err.message, /Room code does not match this battle/i);
  await redisClient.hDel('runningBattles', battleId);
  alice.disconnect();
});

test('valid participant can call startGame for their own battle and matching roomCode', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    if (token === 'token-bob') return { data: { user: { id: 'user-bob-2' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const alice = connectClient('token-alice');
  const bob = connectClient('token-bob');
  await Promise.all([
    new Promise((resolve, reject) => { alice.on('connect', resolve); alice.on('connect_error', reject); }),
    new Promise((resolve, reject) => { bob.on('connect', resolve); bob.on('connect_error', reject); })
  ]);

  const battleId = 'test-start-battle-3';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    roomCode: 'GOOD77',
    entryFee: 100,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    status: 'running'
  }));

  const [aliceCreated, bobCreated] = await Promise.all([
    new Promise((resolve) => alice.once('gameCreated', resolve)),
    new Promise((resolve) => bob.once('gameCreated', resolve)),
    new Promise((resolve) => {
      alice.emit('startGame', { battleId, roomCode: 'GOOD77' });
      resolve();
    })
  ]);

  assert.equal(aliceCreated.roomCode, 'GOOD77');
  assert.equal(bobCreated.roomCode, 'GOOD77');
  assert.equal(aliceCreated.betAmount, 100);

  await redisClient.hDel('runningBattles', battleId);
  alice.disconnect();
  bob.disconnect();
});

test('repeated startGame for the same battle is idempotent and does not reset ready state', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    if (token === 'token-bob') return { data: { user: { id: 'user-bob-2' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const alice = connectClient('token-alice');
  const bob = connectClient('token-bob');
  await Promise.all([
    new Promise((resolve, reject) => { alice.on('connect', resolve); alice.on('connect_error', reject); }),
    new Promise((resolve, reject) => { bob.on('connect', resolve); bob.on('connect_error', reject); })
  ]);

  const battleId = 'test-start-idempotent-1';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    roomCode: 'IDEM55',
    entryFee: 100,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    status: 'running'
  }));

  await new Promise((resolve) => {
    alice.once('gameCreated', resolve);
    alice.emit('startGame', { battleId, roomCode: 'IDEM55' });
  });

  // Alice marks ready
  await new Promise((resolve) => {
    alice.once('directReadyUpdate', resolve);
    alice.emit('playerReady', { roomCode: 'IDEM55', username: 'alice' });
  });

  // Bob calls startGame again for the same battle; Alice's ready state must remain true
  await new Promise((resolve) => {
    bob.once('gameCreated', resolve);
    bob.emit('startGame', { battleId, roomCode: 'IDEM55' });
  });

  // Now Bob marks ready -> both should be ready and gameStart should fire
  const gameStartPayload = await new Promise((resolve) => {
    alice.once('gameStart', resolve);
    bob.emit('playerReady', { roomCode: 'IDEM55', username: 'bob' });
  });
  assert.equal(gameStartPayload.roomCode, 'IDEM55');

  await redisClient.hDel('runningBattles', battleId);
  alice.disconnect();
  bob.disconnect();
});

test('startGame rejects roomCode already associated with another battle or unassociated room', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const alice = connectClient('token-alice');
  await new Promise((resolve, reject) => {
    alice.on('connect', resolve);
    alice.on('connect_error', reject);
  });

  // Seed an unassociated room via createRoomCode (no battleId)
  await new Promise((resolve) => {
    alice.once('roomCreated', resolve);
    alice.emit('createRoomCode', {
      username: 'alice',
      roomCode: 'UNAS44',
      opponentId: 'user-bob-2',
      opponentSocketId: null,
      betAmount: 50
    });
  });

  const battleId = 'test-start-conflict-1';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    entryFee: 50,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: 's-bob' },
    status: 'running'
  }));

  const unassocErr = await new Promise((resolve) => {
    alice.once('battleError', resolve);
    alice.emit('startGame', { battleId, roomCode: 'UNAS44' });
  });
  assert.match(unassocErr.message, /already associated/i);

  const missingCodeErr = await new Promise((resolve) => {
    alice.once('battleError', resolve);
    alice.emit('startGame', { battleId, roomCode: '' });
  });
  assert.match(missingCodeErr.message, /Missing battleId or roomCode/i);

  await redisClient.hDel('runningBattles', battleId);
  alice.disconnect();
});

test('concurrent startGame requests serialize safely and cannot overwrite roomCode', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    if (token === 'token-bob') return { data: { user: { id: 'user-bob-2' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const alice = connectClient('token-alice');
  const bob = connectClient('token-bob');
  await Promise.all([
    new Promise((resolve, reject) => { alice.on('connect', resolve); alice.on('connect_error', reject); }),
    new Promise((resolve, reject) => { bob.on('connect', resolve); bob.on('connect_error', reject); })
  ]);

  const battleId = 'test-start-concurrent-1';
  await redisClient.hSet('runningBattles', battleId, JSON.stringify({
    id: battleId,
    entryFee: 50,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    status: 'running'
  }));

  const [aliceCreated, bobErr] = await Promise.all([
    new Promise((resolve) => alice.once('gameCreated', resolve)),
    new Promise((resolve) => bob.once('battleError', resolve)),
    new Promise((resolve) => {
      alice.emit('startGame', { battleId, roomCode: 'CONC11' });
      bob.emit('startGame', { battleId, roomCode: 'CONC22' });
      resolve();
    })
  ]);

  assert.equal(aliceCreated.roomCode, 'CONC11');
  assert.match(bobErr.message, /Room code does not match this battle/i);

  const storedBattle = JSON.parse(await redisClient.hGet('runningBattles', battleId));
  assert.equal(storedBattle.roomCode, 'CONC11');

  await redisClient.hDel('runningBattles', battleId);
  alice.disconnect();
  bob.disconnect();
});

test('two different battles concurrently claiming the same roomCode allow only one winner', async () => {
  activeVerifier = async (token) => {
    if (token === 'token-alice') return { data: { user: { id: 'user-alice-1' } }, error: null };
    if (token === 'token-bob') return { data: { user: { id: 'user-bob-2' } }, error: null };
    if (token === 'token-carol') return { data: { user: { id: 'user-carol-3' } }, error: null };
    if (token === 'token-dave') return { data: { user: { id: 'user-dave-4' } }, error: null };
    return { data: { user: null }, error: new Error('Invalid') };
  };

  const alice = connectClient('token-alice');
  const bob = connectClient('token-bob');
  const carol = connectClient('token-carol');
  const dave = connectClient('token-dave');
  await Promise.all([
    new Promise((resolve, reject) => { alice.on('connect', resolve); alice.on('connect_error', reject); }),
    new Promise((resolve, reject) => { bob.on('connect', resolve); bob.on('connect_error', reject); }),
    new Promise((resolve, reject) => { carol.on('connect', resolve); carol.on('connect_error', reject); }),
    new Promise((resolve, reject) => { dave.on('connect', resolve); dave.on('connect_error', reject); })
  ]);

  const battleA = 'test-cross-battle-A';
  const battleB = 'test-cross-battle-B';
  await redisClient.hSet('runningBattles', battleA, JSON.stringify({
    id: battleA,
    entryFee: 50,
    creator: { userId: 'user-alice-1', username: 'alice', socketId: alice.id },
    opponent: { userId: 'user-bob-2', username: 'bob', socketId: bob.id },
    status: 'running'
  }));
  await redisClient.hSet('runningBattles', battleB, JSON.stringify({
    id: battleB,
    entryFee: 50,
    creator: { userId: 'user-carol-3', username: 'carol', socketId: carol.id },
    opponent: { userId: 'user-dave-4', username: 'dave', socketId: dave.id },
    status: 'running'
  }));

  const [resA, resB] = await Promise.all([
    new Promise((resolve) => {
      alice.once('gameCreated', (d) => resolve({ battle: battleA, type: 'created', d }));
      alice.once('battleError', (e) => resolve({ battle: battleA, type: 'error', e }));
      alice.emit('startGame', { battleId: battleA, roomCode: 'COLL99' });
    }),
    new Promise((resolve) => {
      carol.once('gameCreated', (d) => resolve({ battle: battleB, type: 'created', d }));
      carol.once('battleError', (e) => resolve({ battle: battleB, type: 'error', e }));
      carol.emit('startGame', { battleId: battleB, roomCode: 'COLL99' });
    })
  ]);

  const results = [resA, resB];
  const winners = results.filter((r) => r.type === 'created');
  const losers = results.filter((r) => r.type === 'error');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.match(losers[0].e.message, /already associated with a different battle/i);

  const storedA = JSON.parse(await redisClient.hGet('runningBattles', battleA));
  const storedB = JSON.parse(await redisClient.hGet('runningBattles', battleB));
  const winnerBattle = winners[0].battle;
  assert.equal(storedA.roomCode === 'COLL99', winnerBattle === battleA);
  assert.equal(storedB.roomCode === 'COLL99', winnerBattle === battleB);

  await redisClient.hDel('runningBattles', battleA);
  await redisClient.hDel('runningBattles', battleB);
  alice.disconnect();
  bob.disconnect();
  carol.disconnect();
  dave.disconnect();
});
