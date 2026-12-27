import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';

const require = createRequire(import.meta.url);
const { io, supabase, startServer, stopServer, redisClient } = require('../server/index.cjs');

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
