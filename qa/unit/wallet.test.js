import { createRequire } from 'module';
import { createFakeSupabase } from '../../tests/helpers/fakeSupabase.mjs';
const require = createRequire(import.meta.url);
const { toMoney, debitWallet, creditWallet, getBalance, changeBalance } = require('../../server/lib/wallet.cjs');

const db = (balance = 100) => createFakeSupabase({ tables: { wallets: [{ user_id: 'u1', balance, total_bet_amount: 0, total_deposited: 0 }] } });

describe('wallet.toMoney', () => {
  test('rounds to 2 decimals', () => expect(toMoney(10.239)).toBe(10.24));
  test('guards NaN / null / undefined', () => { expect(toMoney('x')).toBe(0); expect(toMoney(null)).toBe(0); expect(toMoney()).toBe(0); });
});

describe('wallet ledger math', () => {
  test('credit increases balance', async () => {
    const s = db(100);
    expect(await creditWallet(s, 'u1', 50)).toEqual({ ok: true, balance: 150 });
  });
  test('debit decreases balance and works with exact full balance (boundary → 0)', async () => {
    const s = db(100);
    expect(await debitWallet(s, 'u1', 100)).toEqual({ ok: true, balance: 0 });
  });
  test('debit above balance is rejected and balance is untouched', async () => {
    const s = db(100);
    const r = await debitWallet(s, 'u1', 100.01);
    expect(r).toEqual({ ok: false, reason: 'INSUFFICIENT', balance: 100 });
    expect(await getBalance(s, 'u1')).toBe(100);
  });
  test('negative amounts are normalised (credit(-50) still credits)', async () => {
    const s = db(100);
    expect((await creditWallet(s, 'u1', -50)).balance).toBe(150);
  });
  test('floating point sums stay exact (0.1 + 0.2)', async () => {
    const s = db(0.1);
    expect((await creditWallet(s, 'u1', 0.2)).balance).toBe(0.3);
  });
  test('unknown user returns NO_WALLET; getBalance returns null', async () => {
    const s = db();
    expect(await creditWallet(s, 'ghost', 10)).toEqual({ ok: false, reason: 'NO_WALLET' });
    expect(await getBalance(s, 'ghost')).toBeNull();
  });
  test('countAsBet tracks total_bet_amount; countAsDeposit tracks total_deposited', async () => {
    const s = db(500);
    await debitWallet(s, 'u1', 100, { countAsBet: true });
    await creditWallet(s, 'u1', 200, { countAsDeposit: true });
    const w = s.db.wallets[0];
    expect(w.total_bet_amount).toBe(100);
    expect(w.total_deposited).toBe(200);
    expect(w.balance).toBe(600);
  });
  test('persistent concurrent-write conflict gives up with CONFLICT after retries', async () => {
    const s = db(100);
    const real = s.from;
    // Simulate another writer: every conditional update matches 0 rows.
    s.from = (t) => { const q = real(t); const upd = q.update.bind(q); q.update = (p) => { const u = upd(p); u.eq = () => u; u.select = async () => ({ data: [], error: null }); return u; }; return q; };
    expect(await changeBalance(s, 'u1', 10)).toEqual({ ok: false, reason: 'CONFLICT' });
  });
});
