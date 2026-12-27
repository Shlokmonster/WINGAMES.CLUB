import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer, redisClient } = require('../server/index.cjs');
const queue = require('../server/lib/matchmakingQueue.cjs');

const USERS = {
  'tok-ana': { id: 'mm-ana', email: 'ana@example.com' },
  'tok-ben': { id: 'mm-ben', email: 'ben@example.com' },
  'tok-cara': { id: 'mm-cara', email: 'cara@example.com' },
  'tok-poor': { id: 'mm-poor', email: 'poor@example.com' },
};
const STAKES = [50, 77, 78, 79, 80, 81, 82];

let baseUrl;
let restore;
const sockets = [];

function connect(token) {
  const s = ioClient(baseUrl, { transports: ['websocket'], reconnection: false, auth: { token } });
  sockets.push(s);
  return new Promise((resolve, reject) => { s.once('connect', () => resolve(s)); s.once('connect_error', reject); });
}

function next(socket, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    socket.once(event, (d) => { clearTimeout(t); resolve(d); });
  });
}

function nothing(socket, event, ms = 300) {
  return new Promise((resolve, reject) => {
    const h = () => reject(new Error(`unexpected ${event}`));
    socket.once(event, h);
    setTimeout(() => { socket.off(event, h); resolve(); }, ms);
  });
}

async function clean() {
  for (const s of STAKES) await queue.clearQueue(redisClient, s);
  // Remove matched battles these tests created
  const all = await redisClient.hGetAll('matchedBattles');
  for (const [id, raw] of Object.entries(all)) {
    try { if (JSON.parse(raw).creator?.userId?.startsWith('mm-')) await redisClient.hDel('matchedBattles', id); } catch { /* ignore */ }
  }
  for (const u of Object.values(USERS)) await redisClient.del(queue.userKey(u.id));
}

test.before(async () => {
  supabase.auth.getUser = async (token) => {
    const user = USERS[token];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('bad token') };
  };
  const fake = createFakeSupabase({
    tables: {
      wallets: [
        { user_id: 'mm-ana', balance: 1000 },
        { user_id: 'mm-ben', balance: 1000 },
        { user_id: 'mm-cara', balance: 1000 },
        { user_id: 'mm-poor', balance: 10 },
      ],
    },
  });
  restore = installFake(supabase, fake);
  const srv = await startServer(0);
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
});

test.afterEach(async () => {
  while (sockets.length) sockets.pop().disconnect();
  await new Promise((r) => setTimeout(r, 80));
  await clean();
});

test.after(async () => {
  await clean();
  restore();
  await stopServer();
});

test('pairs two players at the same stake; the one who waited creates the room', async () => {
  const ana = await connect('tok-ana');
  const ben = await connect('tok-ben');

  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 77 });
  const waiting = await next(ana, 'waitingForMatch');
  assert.equal(waiting.stake, 77);

  const anaMatched = next(ana, 'battleMatched');
  const benMatched = next(ben, 'battleMatched');
  ben.emit('joinMatchmaking', { username: 'ben', betAmount: 77 });
  const [a, b] = await Promise.all([anaMatched, benMatched]);

  assert.equal(a.battle.id, b.battle.id);
  assert.equal(a.battle.entryFee, 77);
  assert.equal(a.battle.prize, 154);
  assert.equal(a.battle.isRoomCodeCreator, true, 'first in queue creates the room code');
  assert.equal(b.battle.isRoomCodeCreator, false);
  assert.equal(a.battle.opponent.userId, 'mm-ben');
  assert.equal(b.battle.opponent.userId, 'mm-ana');

  // Stored as a matched battle so cancelMatch / startGame work exactly like a joined battle
  const stored = JSON.parse(await redisClient.hGet('matchedBattles', a.battle.id));
  assert.equal(stored.status, 'matched');
  assert.equal(stored.source, 'quickMatch');
  await redisClient.hDel('matchedBattles', a.battle.id);
});

test('different stakes do not pair', async () => {
  const ana = await connect('tok-ana');
  const ben = await connect('tok-ben');
  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 78 });
  await next(ana, 'waitingForMatch');
  ben.emit('joinMatchmaking', { username: 'ben', betAmount: 79 });
  await next(ben, 'waitingForMatch');
  await nothing(ana, 'battleMatched');
});

test('rejects stakes below the minimum or not whole rupees', async () => {
  const ana = await connect('tok-ana');
  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 20 });
  assert.match((await next(ana, 'matchmakingError')).message, /at least ₹50/);
  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 50.5 });
  assert.match((await next(ana, 'matchmakingError')).message, /whole number/);
});

test('rejects players who cannot afford the stake', async () => {
  const poor = await connect('tok-poor');
  poor.emit('joinMatchmaking', { username: 'poor', betAmount: 50 });
  assert.match((await next(poor, 'matchmakingError')).message, /Insufficient/);
  assert.equal(await queue.getQueuedEntry(redisClient, 'mm-poor'), null);
});

test('a player never pairs with themselves (two tabs)', async () => {
  const tab1 = await connect('tok-ana');
  const tab2 = await connect('tok-ana');
  tab1.emit('joinMatchmaking', { username: 'ana', betAmount: 80 });
  await next(tab1, 'waitingForMatch');
  tab2.emit('joinMatchmaking', { username: 'ana', betAmount: 80 });
  await next(tab2, 'waitingForMatch');
  await nothing(tab1, 'battleMatched');
  // Only one entry per user remains queued (the newest tab)
  assert.equal(await redisClient.lLen(queue.queueKey(80)), 1);
});

test('leaveMatchmaking removes the player from the queue', async () => {
  const ana = await connect('tok-ana');
  const ben = await connect('tok-ben');
  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 81 });
  await next(ana, 'waitingForMatch');
  ana.emit('leaveMatchmaking');
  await next(ana, 'matchmakingLeft');

  ben.emit('joinMatchmaking', { username: 'ben', betAmount: 81 });
  await next(ben, 'waitingForMatch');
  await nothing(ana, 'battleMatched');
});

test('disconnecting while queued removes the entry, so nobody is paired with a ghost', async () => {
  const ana = await connect('tok-ana');
  ana.emit('joinMatchmaking', { username: 'ana', betAmount: 82 });
  await next(ana, 'waitingForMatch');
  ana.disconnect();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await queue.getQueuedEntry(redisClient, 'mm-ana'), null);

  const ben = await connect('tok-ben');
  ben.emit('joinMatchmaking', { username: 'ben', betAmount: 82 });
  await next(ben, 'waitingForMatch');
});

test('three players joining at once produce exactly one pair and one waiting player', async () => {
  const [ana, ben, cara] = await Promise.all([connect('tok-ana'), connect('tok-ben'), connect('tok-cara')]);
  const results = { matched: 0, waiting: 0 };
  for (const s of [ana, ben, cara]) {
    s.on('battleMatched', () => { results.matched += 1; });
    s.on('waitingForMatch', () => { results.waiting += 1; });
  }
  for (const s of [ana, ben, cara]) s.emit('joinMatchmaking', { username: 'x', betAmount: 50 });
  await new Promise((r) => setTimeout(r, 400));

  assert.equal(results.matched, 2, 'two players get battleMatched');
  // One player is still waiting in the queue
  assert.equal(await redisClient.lLen(queue.queueKey(50)), 1);
});
