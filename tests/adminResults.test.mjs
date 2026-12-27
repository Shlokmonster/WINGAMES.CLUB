// Match results are settled only by an admin; plus the admin dashboard's money actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer } = require('../server/index.cjs');

const USERS = {
  'tok-asha': { id: 'u-asha', email: '9100000001@wingames.club' },
  'tok-ravi': { id: 'u-ravi', email: '9100000002@wingames.club' },
  'tok-mallory': { id: 'u-mallory', email: '9100000003@wingames.club' },
  'tok-admin': { id: 'u-admin', email: '9100000009@wingames.club' },
};
const T0 = '2026-12-14T10:00:00.000Z';
const LATER = '2026-12-14T10:20:00.000Z';

let baseUrl;
let fake;
let restore;

function freshFake() {
  return createFakeSupabase({
    authUsers: Object.fromEntries(Object.values(USERS).map((u) => [u.id, { email: u.email }])),
    tables: {
      profiles: [
        { id: 'u-asha', username: 'asha' }, { id: 'u-ravi', username: 'ravi' },
        { id: 'u-mallory', username: 'mallory' }, { id: 'u-admin', username: 'boss', is_admin: true },
      ],
      wallets: [
        { user_id: 'u-asha', balance: 100, total_deposited: 0, total_bet_amount: 100 },
        { user_id: 'u-ravi', balance: 100, total_deposited: 0, total_bet_amount: 100 },
        { user_id: 'u-mallory', balance: 0, total_deposited: 0, total_bet_amount: 0 },
        { user_id: 'u-referrer', balance: 0, total_deposited: 0, total_bet_amount: 0 },
      ],
      // g1: fees already taken (₹100 each), nobody reported yet. g-old: same room code, from an earlier day, already paid.
      games: [
        { id: 'g1', room_code: 'ROOM1234', bet_amount: 100, status: 'active', created_at: T0 },
        { id: 'g-old', room_code: 'ROOM1234', bet_amount: 50, status: 'completed', winner_id: 'u-ravi', created_at: '2026-12-01T10:00:00.000Z' },
        { id: 'g2', room_code: 'ROOM5678', bet_amount: 200, status: 'active', created_at: T0 },
      ],
      game_players: [
        { game_id: 'g1', user_id: 'u-asha', username: 'asha', position: 1 },
        { game_id: 'g1', user_id: 'u-ravi', username: 'ravi', position: 2 },
        { game_id: 'g-old', user_id: 'u-asha', username: 'asha', position: 1 },
        { game_id: 'g-old', user_id: 'u-ravi', username: 'ravi', position: 2 },
        { game_id: 'g2', user_id: 'u-asha', username: 'asha', position: 1 },
        { game_id: 'g2', user_id: 'u-ravi', username: 'ravi', position: 2 },
      ],
      match_verifications: [],
      match_loser_confirmations: [],
      wallet_transactions: [],
      referrals: [{ referrer_id: 'u-referrer', referred_id: 'u-asha', referral_code: 'REF1', status: 'pending' }],
      referral_rewards: [],
      deposit_requests: [{ id: 'd1', user_id: 'u-mallory', amount: 500, transaction_id: 'UTR777', upi_id: 'm@ybl', proof_url: 'u-mallory/1.jpg', status: 'pending', created_at: T0 }],
      withdraw_requests: [{ id: 'w1', user_id: 'u-ravi', amount: 300, upi_id: 'ravi@ybl', status: 'pending', created_at: T0 }],
      kyc_submissions: [{ id: 'k1', user_id: 'u-ravi', first_name: 'Ravi', status: 'pending', front_image_url: 'https://x.supabase.co/storage/v1/object/public/kyc-documents/u-ravi/front_1', back_image_url: 'u-ravi/back_1', submitted_at: T0 }],
      password_reset_requests: [],
    },
    rpc: { find_user_id_by_email: ({ p_email }) => ({ data: p_email === '9100000002@wingames.club' ? 'u-ravi' : null, error: null }) },
  });
}

async function call(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const bal = (id) => fake.db.wallets.find((w) => w.user_id === id).balance;
const report = (token, roomCode, outcome, screenshotPath) => call('/api/match-results', { method: 'POST', token, body: { roomCode, outcome, screenshotPath } });
const openGame = async (id) => (await call('/api/admin/results?view=open', { token: 'tok-admin' })).body.games.find((g) => g.id === id);

test.before(async () => {
  supabase.auth.getUser = async (token) => (USERS[token] ? { data: { user: USERS[token] }, error: null } : { data: { user: null }, error: new Error('bad token') });
  const srv = await startServer(0);
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
});
test.beforeEach(() => { fake = freshFake(); restore = installFake(supabase, fake); });
test.afterEach(() => restore());
test.after(async () => { await stopServer(); });

// ------------------------------------------------------------------ player reports
test('a win report needs the player\'s own screenshot; reports attach to the current game, not an old one with the same code', async () => {
  assert.equal((await report('tok-asha', 'ROOM1234', 'won')).status, 400, 'no screenshot');
  assert.equal((await report('tok-asha', 'ROOM1234', 'won', 'u-ravi/stolen.jpg')).status, 400, 'someone else\'s file');
  assert.equal((await report('tok-mallory', 'ROOM1234', 'won', 'u-mallory/x.jpg')).status, 404, 'not a player in this game');

  const ok = await report('tok-asha', 'ROOM1234', 'won', 'u-asha/win.jpg');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.gameId, 'g1');
  assert.equal(ok.body.myReport, 'won');
  assert.equal(ok.body.outcome, 'pending');
  assert.equal(fake.db.match_verifications[0].game_id, 'g1');
  assert.equal(fake.db.match_verifications[0].screenshot_url, 'u-asha/win.jpg', 'stores the private path');
  assert.equal(bal('u-asha'), 100, 'nothing paid on report');

  assert.equal((await report('tok-asha', 'ROOM1234', 'lost')).status, 409, 'one report per player');
});

test('states: one report → agreed when the other confirms the loss; both claim the win → disputed', async () => {
  await report('tok-asha', 'ROOM1234', 'won', 'u-asha/a.jpg');
  assert.equal((await openGame('g1')).state, 'one_report');
  await report('tok-ravi', 'ROOM1234', 'lost');
  const agreed = await openGame('g1');
  assert.equal(agreed.state, 'agreed');
  assert.equal(agreed.players.find((p) => p.userId === 'u-asha').screenshotUrl, 'signed://match-screenshots/u-asha/a.jpg?ttl=900', 'admin gets a short-lived signed link');
  assert.equal(agreed.players.find((p) => p.userId === 'u-ravi').phone, '9100000002');

  await report('tok-asha', 'ROOM5678', 'won', 'u-asha/b.jpg');
  await report('tok-ravi', 'ROOM5678', 'won', 'u-ravi/b.jpg');
  const { body } = await call('/api/admin/results?view=open', { token: 'tok-admin' });
  assert.equal(body.games[0].id, 'g2', 'disputes listed first');
  assert.equal(body.games[0].state, 'disputed');
  assert.equal((await call('/api/match-results/ROOM5678', { token: 'tok-ravi' })).body.disputed, true, 'player sees it is disputed');
  assert.equal(bal('u-asha') + bal('u-ravi'), 200, 'prize held: nobody paid');
});

// ------------------------------------------------------------------ admin decisions
test('admin pays the chosen winner 2× the stake exactly once, settles both reports, and pays the 2% referral', async () => {
  await report('tok-asha', 'ROOM5678', 'won', 'u-asha/b.jpg');
  await report('tok-ravi', 'ROOM5678', 'won', 'u-ravi/b.jpg');

  const notAdmin = await call('/api/admin/results/g2/winner', { method: 'POST', token: 'tok-asha', body: { winnerId: 'u-asha' } });
  assert.equal(notAdmin.status, 403);
  const stranger = await call('/api/admin/results/g2/winner', { method: 'POST', token: 'tok-admin', body: { winnerId: 'u-mallory' } });
  assert.equal(stranger.status, 400, 'winner must be one of the players');

  const paid = await call('/api/admin/results/g2/winner', { method: 'POST', token: 'tok-admin', body: { winnerId: 'u-asha', note: 'Asha finished first' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.prize, 400);
  assert.equal(bal('u-asha'), 500);
  assert.equal(bal('u-ravi'), 100);
  const game = fake.db.games.find((g) => g.id === 'g2');
  assert.equal(game.status, 'completed');
  assert.equal(game.winner_id, 'u-asha');
  assert.equal(game.decided_by, 'u-admin');
  assert.deepEqual(fake.db.match_verifications.map((v) => [v.user_id, v.status]).sort(), [['u-asha', 'verified'], ['u-ravi', 'rejected']]);
  assert.equal(fake.db.wallet_transactions.filter((t) => t.type === 'win').length, 1);
  assert.equal(bal('u-referrer'), 8, '2% of ₹400');

  const again = await call('/api/admin/results/g2/winner', { method: 'POST', token: 'tok-admin', body: { winnerId: 'u-ravi' } });
  assert.equal(again.status, 409);
  assert.equal(bal('u-ravi'), 100, 'never paid twice');

  const view = (await call('/api/match-results/ROOM5678', { token: 'tok-asha' })).body;
  assert.equal(view.outcome, 'won');
  assert.equal(view.decisionNote, 'Asha finished first');
  assert.equal((await call('/api/match-results/ROOM5678', { token: 'tok-ravi' })).body.outcome, 'lost');
  assert.equal((await report('tok-ravi', 'ROOM5678', 'lost')).status, 409, 'no reports after settlement');
});

test('admin refund returns each stake once and pays no winner', async () => {
  const r = await call('/api/admin/results/g1/refund', { method: 'POST', token: 'tok-admin', body: { note: 'Never played' } });
  assert.equal(r.status, 200);
  assert.equal(bal('u-asha'), 200);
  assert.equal(bal('u-ravi'), 200);
  assert.equal(fake.db.games.find((g) => g.id === 'g1').status, 'refunded');
  assert.equal(fake.db.wallet_transactions.filter((t) => t.type === 'refund').length, 2);
  assert.equal((await call('/api/admin/results/g1/refund', { method: 'POST', token: 'tok-admin' })).status, 409);
  assert.equal((await call('/api/admin/results/g1/winner', { method: 'POST', token: 'tok-admin', body: { winnerId: 'u-asha' } })).status, 409);
  assert.equal(bal('u-asha'), 200, 'no double refund or later payout');
  assert.equal((await call('/api/match-results/ROOM1234', { token: 'tok-asha' })).body.outcome, 'refunded');
});

test('waiting / done views', async () => {
  const waiting = (await call('/api/admin/results?view=waiting', { token: 'tok-admin' })).body.games.map((g) => g.id).sort();
  assert.deepEqual(waiting, ['g1', 'g2']);
  await call('/api/admin/results/g1/refund', { method: 'POST', token: 'tok-admin' });
  const done = (await call('/api/admin/results?view=done', { token: 'tok-admin' })).body.games.map((g) => g.id);
  assert.ok(done.includes('g1') && done.includes('g-old'));
});

// ------------------------------------------------------------------ deposits, withdrawals, KYC, users
test('deposit approve credits once and counts toward total_deposited', async () => {
  fake.db.wallet_transactions.push({ id: 'tx-dep', user_id: 'u-mallory', type: 'deposit', amount: 500, status: 'pending', description: 'UTR UTR777', created_at: T0 });
  const list = await call('/api/admin/deposits', { token: 'tok-admin' });
  assert.equal(list.body.deposits[0].proofUrl, 'signed://deposit-proofs/u-mallory/1.jpg?ttl=900');
  assert.equal(list.body.deposits[0].phone, '9100000003');

  const ok = await call('/api/admin/deposits/d1/approve', { method: 'POST', token: 'tok-admin' });
  assert.equal(ok.status, 200);
  const w = fake.db.wallets.find((x) => x.user_id === 'u-mallory');
  assert.equal(w.balance, 500);
  assert.equal(w.total_deposited, 500);
  assert.equal(fake.db.wallet_transactions.find((t) => t.id === 'tx-dep').status, 'completed');
  assert.equal((await call('/api/admin/deposits/d1/approve', { method: 'POST', token: 'tok-admin' })).status, 409);
  assert.equal(w.balance, 500, 'not credited twice');
});

test('withdrawal: mark paid settles it; reject returns the money', async () => {
  fake.db.withdraw_requests.push({ id: 'w2', user_id: 'u-ravi', amount: 150, upi_id: 'ravi@ybl', status: 'pending', created_at: LATER });
  assert.equal((await call('/api/admin/withdrawals/w1/paid', { method: 'POST', token: 'tok-admin' })).status, 200);
  assert.equal(bal('u-ravi'), 100, 'paying out does not touch the wallet again');

  assert.equal((await call('/api/admin/withdrawals/w2/reject', { method: 'POST', token: 'tok-admin', body: { note: 'Bad UPI' } })).status, 200);
  assert.equal(bal('u-ravi'), 250);
  assert.equal(fake.db.wallet_transactions.filter((t) => t.type === 'withdrawal_reversal').length, 1);
  assert.equal((await call('/api/admin/withdrawals/w2/reject', { method: 'POST', token: 'tok-admin', body: { note: 'x' } })).status, 409);
  assert.equal(bal('u-ravi'), 250, 'not returned twice');
});

test('KYC: signed links for old public URLs and new paths; reject requires a reason', async () => {
  const list = (await call('/api/admin/kyc', { token: 'tok-admin' })).body.submissions[0];
  assert.equal(list.frontUrl, 'signed://kyc-documents/u-ravi/front_1?ttl=900');
  assert.equal(list.backUrl, 'signed://kyc-documents/u-ravi/back_1?ttl=900');
  assert.equal((await call('/api/admin/kyc/k1/reject', { method: 'POST', token: 'tok-admin', body: {} })).status, 400);
  assert.equal((await call('/api/admin/kyc/k1/approve', { method: 'POST', token: 'tok-admin' })).status, 200);
  assert.equal(fake.db.kyc_submissions[0].status, 'approved');
});

test('users: search by phone or name, adjust balance with a logged reason, never below ₹0', async () => {
  assert.deepEqual((await call('/api/admin/users?q=9100000002', { token: 'tok-admin' })).body.users.map((u) => u.id), ['u-ravi']);
  assert.deepEqual((await call('/api/admin/users?q=ash', { token: 'tok-admin' })).body.users.map((u) => u.id), ['u-asha']);
  assert.equal((await call('/api/admin/users/u-asha/adjust', { method: 'POST', token: 'tok-admin', body: { amount: 50 } })).status, 400, 'reason required');
  assert.equal((await call('/api/admin/users/u-asha/adjust', { method: 'POST', token: 'tok-admin', body: { amount: -500, reason: 'test' } })).status, 400, 'below zero');
  const ok = await call('/api/admin/users/u-asha/adjust', { method: 'POST', token: 'tok-admin', body: { amount: 50, reason: 'Goodwill' } });
  assert.equal(ok.body.balance, 150);
  assert.match(fake.db.wallet_transactions.at(-1).description, /added ₹50 — Goodwill/);
  assert.equal((await call('/api/admin/users?q=ash', { token: 'tok-asha' })).status, 403);
});

test('overview counts what is waiting', async () => {
  await report('tok-asha', 'ROOM5678', 'won', 'u-asha/b.jpg');
  await report('tok-ravi', 'ROOM5678', 'won', 'u-ravi/b.jpg');
  const o = (await call('/api/admin/overview', { token: 'tok-admin' })).body;
  assert.deepEqual(o, { results: 1, disputed: 1, deposits: 1, withdrawals: 1, kyc: 1, passwordResets: 0 });
});

test('old-flow games without player rows: players come from entry fees; empty junk games are hidden', async () => {
  fake.db.games.push(
    { id: 'g-legacy', room_code: 'OLD111', bet_amount: 50, status: 'abandoned', created_at: T0 },
    { id: 'g-junk', room_code: 'JUNK22', bet_amount: 100, status: 'active', created_at: T0 },
  );
  fake.db.wallet_transactions.push(
    { user_id: 'u-asha', type: 'bet', amount: 50, description: 'Entry fee for Ludo game OLD111', created_at: T0 },
    { user_id: 'u-ravi', type: 'bet', amount: 50, description: 'Entry fee for Ludo game OLD111', created_at: T0 },
  );
  fake.db.match_verifications.push({ id: 'mv-old', user_id: 'u-ravi', room_code: 'OLD111', status: 'pending', screenshot_url: 'https://x.supabase.co/storage/v1/object/public/match-screenshots/u-ravi/old.jpg', submitted_at: LATER });

  const open = (await call('/api/admin/results?view=open', { token: 'tok-admin' })).body.games;
  const legacy = open.find((g) => g.id === 'g-legacy');
  assert.deepEqual(legacy.players.map((p) => p.username).sort(), ['asha', 'ravi']);
  assert.equal(legacy.state, 'one_report');
  assert.equal(legacy.players.find((p) => p.userId === 'u-ravi').screenshotUrl, 'signed://match-screenshots/u-ravi/old.jpg?ttl=900');
  const waiting = (await call('/api/admin/results?view=waiting', { token: 'tok-admin' })).body.games;
  assert.ok(!waiting.some((g) => g.id === 'g-junk') && !open.some((g) => g.id === 'g-junk'), 'game with no players hidden');

  assert.equal((await call('/api/admin/results/g-legacy/winner', { method: 'POST', token: 'tok-admin', body: { winnerId: 'u-ravi' } })).status, 200);
  assert.equal(bal('u-ravi'), 200);
});
