import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createFakeSupabase, installFake } from './helpers/fakeSupabase.mjs';

const require = createRequire(import.meta.url);
const { supabase, startServer, stopServer } = require('../server/index.cjs');

const NOW = Date.now();
const USERS = {
  'tok-new': { id: 'u-new', email: '9000000001@wingames.club', created_at: new Date(NOW - 60_000).toISOString() },
  'tok-old': { id: 'u-old', email: '9000000002@wingames.club', created_at: new Date(NOW - 10 * 86400_000).toISOString() },
  'tok-bonus': { id: 'u-bonus', email: '9000000003@wingames.club', created_at: new Date(NOW - 86400_000 * 2).toISOString() },
  'tok-grind': { id: 'u-grind', email: '9000000004@wingames.club', created_at: new Date(NOW - 86400_000 * 2).toISOString() },
  'tok-rich': { id: 'u-rich', email: '9000000005@wingames.club', created_at: new Date(NOW - 86400_000 * 2).toISOString() },
  'tok-nokyc': { id: 'u-nokyc', email: '9000000006@wingames.club', created_at: new Date(NOW - 86400_000 * 5).toISOString() },
  'tok-legacy': { id: 'u-legacy', email: '9000000007@wingames.club', created_at: new Date(NOW - 86400_000 * 90).toISOString() },
  'tok-admin': { id: 'u-admin', email: '9000000009@wingames.club', created_at: new Date(NOW - 86400_000 * 30).toISOString() },
};

let baseUrl;
let fake;
let restore;

function freshFake() {
  return createFakeSupabase({
    tables: {
      wallets: [
        { user_id: 'u-old', balance: 0, total_deposited: 0, total_bet_amount: 0 },
        // got the bonus, never deposited
        { user_id: 'u-bonus', balance: 200, total_deposited: 0, total_bet_amount: 50 },
        // deposited 500, played only 100
        { user_id: 'u-grind', balance: 400, total_deposited: 500, total_bet_amount: 100 },
        // deposited, played through
        { user_id: 'u-rich', balance: 1000, total_deposited: 500, total_bet_amount: 600 },
        { user_id: 'u-admin', balance: 0, total_deposited: 0, total_bet_amount: 0 },
        // played through, no KYC
        { user_id: 'u-nokyc', balance: 2000, total_deposited: 500, total_bet_amount: 800 },
        // old account: total_bet_amount never maintained, but bet history exists
        { user_id: 'u-legacy', balance: 700, total_deposited: 300, total_bet_amount: 0 },
        { user_id: 'u-referrer', balance: 100, total_deposited: 0, total_bet_amount: 0 },
      ],
      wallet_transactions: [
        { id: 't1', user_id: 'u-bonus', type: 'signup_bonus', amount: 50, status: 'completed' },
        { id: 't2', user_id: 'u-rich', type: 'signup_bonus', amount: 50, status: 'completed' },
        { id: 't3', user_id: 'u-rich', type: 'win', amount: 400, status: 'approved', created_at: new Date().toISOString() },
        { id: 't4', user_id: 'u-legacy', type: 'bet', amount: 200, status: 'completed' },
        { id: 't5', user_id: 'u-legacy', type: 'bet', amount: 150, status: 'completed' },
      ],
      kyc_submissions: [{ user_id: 'u-rich', status: 'approved', submitted_at: '2026-12-01' }],
      profiles: [{ id: 'u-admin', is_admin: true }, { id: 'u-rich', is_admin: false }],
      password_reset_requests: [],
      withdraw_requests: [],
    },
    rpc: {
      find_user_id_by_email: ({ p_email }) => ({ data: p_email === '9000000005@wingames.club' ? 'u-rich' : null, error: null }),
    },
  });
}

async function call(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test.before(async () => {
  supabase.auth.getUser = async (token) => {
    const user = USERS[token];
    return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('bad token') };
  };
  const srv = await startServer(0);
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
});

test.beforeEach(() => { fake = freshFake(); restore = installFake(supabase, fake); });
test.afterEach(() => restore());
test.after(async () => { await stopServer(); });

// ---------------------------------------------------------------- stats
test('GET /api/stats returns live numbers without auth', async () => {
  const r = await call('/api/stats');
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.online, 'number');
  assert.equal(typeof r.body.openBattles, 'number');
  assert.equal(typeof r.body.liveBattles, 'number');
  assert.equal(r.body.wonToday, 400);
});

// ---------------------------------------------------------------- signup bonus
test('signup bonus: credits ₹50 once to a new account', async () => {
  const first = await call('/api/signup-bonus', { method: 'POST', token: 'tok-new' });
  assert.equal(first.status, 200);
  assert.equal(first.body.credited, true);
  assert.equal(first.body.balance, 50);

  const second = await call('/api/signup-bonus', { method: 'POST', token: 'tok-new' });
  assert.equal(second.status, 200);
  assert.equal(second.body.alreadyClaimed, true);
  assert.equal(fake.db.wallets.find((w) => w.user_id === 'u-new').balance, 50, 'not credited twice');
});

test('signup bonus: refused for accounts older than 24 hours', async () => {
  const r = await call('/api/signup-bonus', { method: 'POST', token: 'tok-old' });
  assert.equal(r.status, 400);
  assert.equal(fake.db.wallets.find((w) => w.user_id === 'u-old').balance, 0);
});

test('signup bonus: requires sign-in', async () => {
  assert.equal((await call('/api/signup-bonus', { method: 'POST' })).status, 401);
});

// ---------------------------------------------------------------- wallet summary + withdrawals
test('wallet summary flags the welcome-bonus deposit rule and play-through', async () => {
  const bonus = await call('/api/wallet/summary', { token: 'tok-bonus' });
  assert.equal(bonus.body.needsQualifyingDeposit, true);
  assert.equal(bonus.body.canWithdraw, false);

  const grind = await call('/api/wallet/summary', { token: 'tok-grind' });
  assert.equal(grind.body.playThroughLeft, 400);
  assert.equal(grind.body.canWithdraw, false);

  const rich = await call('/api/wallet/summary', { token: 'tok-rich' });
  assert.equal(rich.body.needsQualifyingDeposit, false, 'bonus unlocked after a ₹100+ deposit');
  assert.equal(rich.body.kycStatus, 'approved');
  assert.equal(rich.body.canWithdraw, true);
});

test('withdrawal blocked when the only money is the welcome bonus (no deposit yet)', async () => {
  const r = await call('/api/withdrawals', { method: 'POST', token: 'tok-bonus', body: { amount: 150, upiId: 'x@ybl' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /Deposit at least ₹100/);
  assert.equal(fake.db.wallets.find((w) => w.user_id === 'u-bonus').balance, 200);
});

test('withdrawal blocked until the deposit is played through', async () => {
  const r = await call('/api/withdrawals', { method: 'POST', token: 'tok-grind', body: { amount: 150, upiId: 'x@ybl' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /Play ₹400 more/);
});

test('withdrawal validates amount and UPI ID', async () => {
  assert.equal((await call('/api/withdrawals', { method: 'POST', token: 'tok-rich', body: { amount: 100, upiId: 'x@ybl' } })).status, 400);
  assert.equal((await call('/api/withdrawals', { method: 'POST', token: 'tok-rich', body: { amount: 200, upiId: 'not-a-upi' } })).status, 400);
  assert.equal((await call('/api/withdrawals', { method: 'POST', token: 'tok-nokyc', body: { amount: 400, upiId: 'x@ybl' } })).status, 200);
  assert.equal((await call('/api/withdrawals', { method: 'POST', token: 'tok-rich', body: { amount: 5000, upiId: 'x@ybl' } })).status, 400, 'more than balance');
});

test('withdrawal debits atomically and records the request', async () => {
  const r = await call('/api/withdrawals', { method: 'POST', token: 'tok-rich', body: { amount: 300, upiId: '9876543210@ybl' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.balance, 700);
  assert.equal(fake.db.withdraw_requests.length, 1);
  assert.equal(fake.db.withdraw_requests[0].amount, 300);
  const tx = fake.db.wallet_transactions.find((t) => t.type === 'withdrawal');
  assert.equal(tx.status, 'pending');
  assert.equal(tx.balance_after, 700);
});

test('withdrawal requires sign-in', async () => {
  assert.equal((await call('/api/withdrawals', { method: 'POST', body: { amount: 300, upiId: 'a@b' } })).status, 401);
});

// ---------------------------------------------------------------- password reset requests
test('password reset request: validates phone, stores request, blocks duplicates', async () => {
  assert.equal((await call('/api/password-reset-requests', { method: 'POST', body: { phone: '12345' } })).status, 400);

  const ok = await call('/api/password-reset-requests', { method: 'POST', body: { phone: '9000000005', username: 'rich' } });
  assert.equal(ok.status, 200);
  assert.equal(fake.db.password_reset_requests.length, 1);
  assert.equal(fake.db.password_reset_requests[0].status, 'pending');

  const dup = await call('/api/password-reset-requests', { method: 'POST', body: { phone: '9000000005' } });
  assert.equal(dup.status, 429);
});

test('admin resolves a reset: sets a temporary password for the matching account', async () => {
  fake.db.password_reset_requests.push({ id: 'pr1', phone: '9000000005', status: 'pending', created_at: new Date().toISOString() });

  assert.equal((await call('/api/admin/password-resets/pr1/resolve', { method: 'POST', token: 'tok-rich' })).status, 403, 'non-admin refused');

  const r = await call('/api/admin/password-resets/pr1/resolve', { method: 'POST', token: 'tok-admin' });
  assert.equal(r.status, 200);
  assert.equal(r.body.tempPassword.length, 10);
  assert.deepEqual(fake.calls.updateUserById[0], ['u-rich', { password: r.body.tempPassword }]);
  assert.equal(fake.db.password_reset_requests[0].status, 'resolved');

  const again = await call('/api/admin/password-resets/pr1/resolve', { method: 'POST', token: 'tok-admin' });
  assert.equal(again.status, 409);
});

// ---------------------------------------------------------------- KYC rule
test('withdrawals above ₹500 need approved KYC; ₹500 or less does not', async () => {
  const big = await call('/api/withdrawals', { method: 'POST', token: 'tok-nokyc', body: { amount: 501, upiId: 'x@ybl' } });
  assert.equal(big.status, 403);
  assert.equal(big.body.code, 'KYC_REQUIRED');
  assert.equal(fake.db.wallets.find((w) => w.user_id === 'u-nokyc').balance, 2000, 'nothing deducted');

  const small = await call('/api/withdrawals', { method: 'POST', token: 'tok-nokyc', body: { amount: 500, upiId: 'x@ybl' } });
  assert.equal(small.status, 200);
  assert.equal(small.body.balance, 1500);

  const approved = await call('/api/withdrawals', { method: 'POST', token: 'tok-rich', body: { amount: 800, upiId: 'x@ybl' } });
  assert.equal(approved.status, 200, 'approved KYC can withdraw above ₹500');
});

test('play-through counts past entry fees even when total_bet_amount was never updated', async () => {
  const r = await call('/api/wallet/summary', { token: 'tok-legacy' });
  assert.equal(r.body.totalBet, 350);
  assert.equal(r.body.playThroughLeft, 0);
  assert.equal(r.body.canWithdraw, true);
});
