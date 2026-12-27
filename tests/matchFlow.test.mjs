import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io as ioClient } from 'socket.io-client';
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';
import { seedMatchedBattle, cleanupBattles, walletsFor, waitFor, expectNone } from './helpers/match.mjs';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer, redisClient, sweepStaleMatchedBattles } = require('../server/index.cjs');
const rooms = require('../server/lib/redisRooms.cjs');

const TOKENS = {
  'tok-asha': { id: 'mf-asha', email: 'asha@example.com' },
  'tok-ravi': { id: 'mf-ravi', email: 'ravi@example.com' },
  'tok-zoya': { id: 'mf-zoya', email: 'zoya@example.com' },
  'tok-kabir': { id: 'mf-kabir', email: 'kabir@example.com' },
};
const USER_IDS = Object.values(TOKENS).map((u) => u.id);
const ROOM_CODES = ['MF1001', 'MF2002', 'MF3003', 'MF3004', 'MF4004', 'MF5005', 'MF6006', 'MF7007'];

let baseUrl;
let fake;
let restoreSupabase;
const sockets = [];

const wallet = (id) => fake.db.wallets.find((w) => w.user_id === id);
const setBalance = (id, balance) => { wallet(id).balance = balance; };

function connect(token) {
  const s = ioClient(baseUrl, { transports: ['websocket'], reconnection: false, auth: { token } });
  sockets.push(s);
  return new Promise((resolve, reject) => { s.once('connect', () => resolve(s)); s.once('connect_error', reject); });
}

async function resetState() {
  await cleanupBattles(redisClient, USER_IDS);
  for (const code of ROOM_CODES) await rooms.deleteRoom(redisClient, code).catch(() => {});
  for (const w of fake.db.wallets) { w.balance = 1000; w.total_bet_amount = 0; }
  fake.db.wallet_transactions.length = 0;
  fake.db.games.length = 0;
}

/** Create a battle on `creator`, join it from `joiner`; resolves with both battleMatched payloads. */
async function createAndJoin(creator, joiner, entryFee = 100) {
  const created = waitFor(creator, 'battleCreated');
  creator.emit('createBattle', { username: 'creator', entryFee });
  const { battle } = await created;
  const [c, j] = await Promise.all([
    waitFor(creator, 'battleMatched'),
    waitFor(joiner, 'battleMatched'),
    Promise.resolve().then(() => joiner.emit('joinBattle', { battleId: battle.id, username: 'joiner' })),
  ]);
  return { creatorView: c.battle, joinerView: j.battle };
}

test.before(async () => {
  supabase.auth.getUser = async (token) => {
    const user = TOKENS[token];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('bad token') };
  };
  fake = createFakeSupabase({ tables: { wallets: walletsFor(TOKENS, 1000), wallet_transactions: [], games: [], game_players: [] } });
  restoreSupabase = installFake(supabase, fake);
  const srv = await startServer(0);
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
  await resetState();
});

test.afterEach(async () => {
  while (sockets.length) sockets.pop().disconnect();
  await new Promise((r) => setTimeout(r, 80));
  await resetState();
});

test.after(async () => {
  await resetState();
  restoreSupabase();
  await stopServer();
});

test('createBattle rejects stakes that are not whole rupees of at least ₹50', async () => {
  const asha = await connect('tok-asha');
  for (const entryFee of [-100, 0, 49, 50.5, 'abc', null]) {
    const err = waitFor(asha, 'battleError');
    asha.emit('createBattle', { username: 'asha', entryFee });
    assert.match((await err).message, /at least ₹50/, `stake ${entryFee} must be rejected`);
  }
  assert.equal(Object.keys(await redisClient.hGetAll('openBattles')).filter((k) => k.includes('mf-')).length, 0);
});

test('a player can only have one open battle at a time', async () => {
  const asha = await connect('tok-asha');
  const first = waitFor(asha, 'battleCreated');
  asha.emit('createBattle', { username: 'asha', entryFee: 100 });
  await first;
  const err = waitFor(asha, 'battleError');
  asha.emit('createBattle', { username: 'asha', entryFee: 200 });
  assert.match((await err).message, /already have an open battle/);
});

test('two players joining the same battle at once: exactly one gets the match', async () => {
  const [asha, ravi, zoya] = await Promise.all([connect('tok-asha'), connect('tok-ravi'), connect('tok-zoya')]);
  const created = waitFor(asha, 'battleCreated');
  asha.emit('createBattle', { username: 'asha', entryFee: 100 });
  const { battle } = await created;

  const outcome = (s) => new Promise((resolve) => {
    s.once('battleMatched', () => resolve('matched'));
    s.once('battleError', (e) => resolve(e.message));
  });
  const results = Promise.all([outcome(ravi), outcome(zoya)]);
  ravi.emit('joinBattle', { battleId: battle.id, username: 'ravi' });
  zoya.emit('joinBattle', { battleId: battle.id, username: 'zoya' });
  const [r, z] = await results;

  assert.equal([r, z].filter((x) => x === 'matched').length, 1, `got ${r} / ${z}`);
  const matched = (await redisClient.hGetAll('matchedBattles'));
  assert.equal(Object.values(matched).filter((raw) => JSON.parse(raw).id === battle.id).length, 1);
});

test('full lobby game: match → room code → both ready → fees taken once, game recorded, battle goes live', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const { creatorView, joinerView } = await createAndJoin(asha, ravi, 100);
  assert.equal(creatorView.isRoomCodeCreator, true);
  assert.equal(joinerView.isRoomCodeCreator, false);
  assert.equal(creatorView.prize, 200);

  // Creator shares the code; a spoofed betAmount in the payload is ignored
  const [, available] = await Promise.all([
    waitFor(asha, 'roomCreated'),
    waitFor(ravi, 'roomCodeAvailable'),
    Promise.resolve().then(() => asha.emit('createRoomCode', { battleId: creatorView.id, roomCode: 'mf1001', betAmount: 1 })),
  ]);
  assert.equal(available.roomCode, 'MF1001');
  assert.equal((await rooms.getRoom(redisClient, 'MF1001')).betAmount, 100, 'stake comes from the stored battle');

  const [aStart, rStart] = await Promise.all([
    waitFor(asha, 'gameStart'),
    waitFor(ravi, 'gameStart'),
    Promise.resolve().then(() => { asha.emit('playerReady', { roomCode: 'MF1001' }); ravi.emit('playerReady', { roomCode: 'MF1001' }); }),
  ]);
  assert.equal(aStart.betAmount, 100);
  assert.equal(rStart.opponent.userId, 'mf-asha');

  await new Promise((r) => setTimeout(r, 100));
  assert.equal(wallet('mf-asha').balance, 900);
  assert.equal(wallet('mf-ravi').balance, 900);
  assert.equal(wallet('mf-asha').total_bet_amount, 100, 'entry fee counts towards play-through');
  assert.equal(fake.db.wallet_transactions.filter((t) => t.type === 'bet').length, 2);
  assert.equal(fake.db.games.length, 1);
  assert.equal(fake.db.games[0].status, 'active');

  assert.equal(await redisClient.hGet('matchedBattles', creatorView.id), null);
  const running = JSON.parse(await redisClient.hGet('runningBattles', creatorView.id));
  assert.equal(running.status, 'running');
  assert.equal(running.roomCode, 'MF1001');
  assert.equal(running.gameId, fake.db.games[0].id);

  // The game can no longer be cancelled
  const err = waitFor(asha, 'battleError');
  asha.emit('cancelMatch', { battleId: creatorView.id });
  assert.match((await err).message, /no longer active|already started|ended/i);
});

test('only the battle creator can share the room code', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const { joinerView } = await createAndJoin(asha, ravi);
  const err = waitFor(ravi, 'roomError');
  ravi.emit('createRoomCode', { battleId: joinerView.id, roomCode: 'MF2002' });
  assert.match((await err).message, /Only the battle creator/);
  assert.equal(await rooms.getRoom(redisClient, 'MF2002'), null);
});

test('a room code already used by another live match is refused; a typo can be corrected before anyone is ready', async () => {
  const [asha, ravi, zoya, kabir] = await Promise.all([connect('tok-asha'), connect('tok-ravi'), connect('tok-zoya'), connect('tok-kabir')]);
  const m1 = await createAndJoin(asha, ravi);
  const m2 = await createAndJoin(zoya, kabir);

  const shared = waitFor(asha, 'roomCreated');
  asha.emit('createRoomCode', { battleId: m1.creatorView.id, roomCode: 'MF3003' });
  await shared;

  const clash = waitFor(zoya, 'roomError');
  zoya.emit('createRoomCode', { battleId: m2.creatorView.id, roomCode: 'MF3003' });
  assert.match((await clash).message, /already in use/);

  // Asha fixes a typo: old room is replaced
  const [, fixed] = await Promise.all([
    waitFor(asha, 'roomCreated'),
    waitFor(ravi, 'roomCodeAvailable'),
    Promise.resolve().then(() => asha.emit('createRoomCode', { battleId: m1.creatorView.id, roomCode: 'MF3004' })),
  ]);
  assert.equal(fixed.roomCode, 'MF3004');
  assert.equal(await rooms.getRoom(redisClient, 'MF3003'), null);

  // After someone is ready the code is locked
  await new Promise((resolve) => { asha.once('directReadyUpdate', resolve); asha.emit('playerReady', { roomCode: 'MF3004' }); });
  const locked = waitFor(asha, 'roomError');
  asha.emit('createRoomCode', { battleId: m1.creatorView.id, roomCode: 'MF4004' });
  assert.match((await locked).message, /can no longer be changed/);
});

test('if a player cannot pay when both are ready, the match is cancelled and nobody is charged', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const { creatorView } = await createAndJoin(asha, ravi, 300);
  await Promise.all([
    waitFor(ravi, 'roomCodeAvailable'),
    Promise.resolve().then(() => asha.emit('createRoomCode', { battleId: creatorView.id, roomCode: 'MF5005' })),
  ]);

  setBalance('mf-ravi', 120); // Ravi spent his money after matching

  const [aCancel, rCancel] = await Promise.all([
    waitFor(asha, 'matchCancelled'),
    waitFor(ravi, 'matchCancelled'),
    expectNone(asha, 'gameStart', 400),
    Promise.resolve().then(() => { asha.emit('playerReady', { roomCode: 'MF5005' }); ravi.emit('playerReady', { roomCode: 'MF5005' }); }),
  ]);
  assert.equal(aCancel.reason, 'PAYMENT_FAILED');
  assert.match(rCancel.message, /nobody was charged/);
  assert.equal(wallet('mf-asha').balance, 1000, 'Asha was refunded / never charged');
  assert.equal(wallet('mf-ravi').balance, 120);
  assert.equal(fake.db.wallet_transactions.filter((t) => t.type === 'bet').length, 0);
  assert.equal(fake.db.games.length, 0);
  assert.equal(await redisClient.hGet('matchedBattles', creatorView.id), null);
});

test('a match whose room code is never shared is cancelled after 3 minutes', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  await seedMatchedBattle(redisClient, {
    battleId: 'seed-timeout-1',
    creator: { userId: 'mf-asha', username: 'asha', socketId: asha.id },
    opponent: { userId: 'mf-ravi', username: 'ravi', socketId: ravi.id },
    matchedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
  });
  const [a, r] = await Promise.all([waitFor(asha, 'matchCancelled'), waitFor(ravi, 'matchCancelled'), sweepStaleMatchedBattles()]);
  assert.equal(a.reason, 'ROOM_CODE_TIMEOUT');
  assert.equal(r.battleId, 'seed-timeout-1');
  assert.equal(await redisClient.hGet('matchedBattles', 'seed-timeout-1'), null);
});

test('a player already in a match cannot create, join or quick-match another', async () => {
  const [asha, ravi, zoya] = await Promise.all([connect('tok-asha'), connect('tok-ravi'), connect('tok-zoya')]);
  await createAndJoin(asha, ravi);

  let err = waitFor(asha, 'battleError');
  asha.emit('createBattle', { username: 'asha', entryFee: 100 });
  assert.match((await err).message, /current match/);

  const created = waitFor(zoya, 'battleCreated');
  zoya.emit('createBattle', { username: 'zoya', entryFee: 100 });
  const { battle } = await created;
  err = waitFor(ravi, 'battleError');
  ravi.emit('joinBattle', { battleId: battle.id, username: 'ravi' });
  assert.match((await err).message, /current match/);

  err = waitFor(ravi, 'matchmakingError');
  ravi.emit('joinMatchmaking', { username: 'ravi', betAmount: 60 });
  assert.match((await err).message, /current match/);
});

test('matching removes both players’ other open battles so nobody ends up in two matches', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const raviOwn = waitFor(ravi, 'battleCreated');
  ravi.emit('createBattle', { username: 'ravi', entryFee: 250 });
  const { battle: raviBattle } = await raviOwn;

  await createAndJoin(asha, ravi, 100);
  assert.equal(await redisClient.hGet('openBattles', raviBattle.id), null);
});

test('when the opponent cancels, both players are told and the room is removed', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const { joinerView } = await createAndJoin(asha, ravi);
  await Promise.all([
    waitFor(ravi, 'roomCodeAvailable'),
    Promise.resolve().then(() => asha.emit('createRoomCode', { battleId: joinerView.id, roomCode: 'MF6006' })),
  ]);
  const [a] = await Promise.all([
    waitFor(asha, 'matchCancelled'),
    waitFor(ravi, 'matchCancelled'),
    Promise.resolve().then(() => ravi.emit('cancelMatch', { battleId: joinerView.id })),
  ]);
  assert.match(a.message, /cancelled by joiner/i);
  assert.equal(await rooms.getRoom(redisClient, 'MF6006'), null);
});

test('an open battle whose creator left the site is removed after the grace period (a refresh keeps it)', async () => {
  const asha = await connect('tok-asha');
  const created = waitFor(asha, 'battleCreated');
  asha.emit('createBattle', { username: 'asha', entryFee: 100 });
  const { battle } = await created;

  // Creator online: sweeping never removes it
  await sweepStaleMatchedBattles({ offlineGraceMs: 0 });
  assert.ok(await redisClient.hGet('openBattles', battle.id));

  asha.disconnect();
  await new Promise((r) => setTimeout(r, 100));
  await sweepStaleMatchedBattles({ offlineGraceMs: 60000 }); // first sighting offline: kept (could be a refresh)
  assert.ok(await redisClient.hGet('openBattles', battle.id));

  await sweepStaleMatchedBattles({ offlineGraceMs: 0 }); // offline past the grace period: removed
  assert.equal(await redisClient.hGet('openBattles', battle.id), null);
});

test('a game leaves "Live battles" as soon as both players report the result (open lobbies are told)', async () => {
  const [asha, ravi] = await Promise.all([connect('tok-asha'), connect('tok-ravi')]);
  const { creatorView } = await createAndJoin(asha, ravi, 100);
  await Promise.all([waitFor(ravi, 'roomCodeAvailable'), Promise.resolve().then(() => asha.emit('createRoomCode', { battleId: creatorView.id, roomCode: 'MF7007' }))]);
  await Promise.all([
    waitFor(asha, 'gameStart'), waitFor(ravi, 'gameStart'),
    Promise.resolve().then(() => { asha.emit('playerReady', { roomCode: 'MF7007' }); ravi.emit('playerReady', { roomCode: 'MF7007' }); }),
  ]);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(await redisClient.hGet('runningBattles', creatorView.id), 'live while being played');

  const report = (token, body) => fetch(`${baseUrl}/api/match-results`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }).then((r) => r.status);

  assert.equal(await report('tok-asha', { roomCode: 'MF7007', outcome: 'won', screenshotPath: 'mf-asha/win.png' }), 200);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(await redisClient.hGet('runningBattles', creatorView.id), 'still live after only one report');

  const update = new Promise((resolve) => {
    const onUpdate = (d) => { if (!d.runningBattles.some((b) => b.id === creatorView.id)) { asha.off('runningBattlesUpdate', onUpdate); resolve(d); } };
    asha.on('runningBattlesUpdate', onUpdate);
  });
  assert.equal(await report('tok-ravi', { roomCode: 'MF7007', outcome: 'lost' }), 200);
  await update;
  assert.equal(await redisClient.hGet('runningBattles', creatorView.id), null, 'gone once both reported');
  assert.equal(fake.db.games[0].status, 'active', 'still waiting for the admin; nobody paid');
});
