/**
 * Safe wallet balance changes using optimistic concurrency.
 *
 * Every change is "UPDATE ... WHERE balance = <the value we just read>". If another
 * request changed the balance in between, zero rows match and we re-read and retry.
 * Two requests can therefore never overwrite each other's change, and a debit can
 * never take a balance below zero. Works with the existing schema — no SQL functions needed.
 */

const MAX_ATTEMPTS = 5;

const toMoney = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function readWallet(supabase, userId) {
  const { data, error } = await supabase
    .from('wallets')
    .select('balance, total_bet_amount, total_deposited')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Change a balance by `delta` (negative = debit).
 * @param {object} opts
 * @param {boolean} [opts.countAsBet] also add |delta| to total_bet_amount (entry fees)
 * @param {boolean} [opts.countAsDeposit] also add delta to total_deposited (approved deposits)
 * @returns {Promise<{ok: true, balance: number} | {ok: false, reason: 'NO_WALLET'|'INSUFFICIENT'|'CONFLICT', balance?: number}>}
 */
async function changeBalance(supabase, userId, delta, { countAsBet = false, countAsDeposit = false } = {}) {
  const amount = toMoney(delta);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const wallet = await readWallet(supabase, userId);
    if (!wallet) return { ok: false, reason: 'NO_WALLET' };

    const current = toMoney(wallet.balance);
    const next = toMoney(current + amount);
    if (next < 0) return { ok: false, reason: 'INSUFFICIENT', balance: current };

    const patch = { balance: next };
    if (countAsBet) patch.total_bet_amount = toMoney(toMoney(wallet.total_bet_amount) + Math.abs(amount));
    if (countAsDeposit) patch.total_deposited = toMoney(toMoney(wallet.total_deposited) + amount);

    const { data, error } = await supabase
      .from('wallets')
      .update(patch)
      .eq('user_id', userId)
      .eq('balance', wallet.balance)
      .select('balance');
    if (error) throw error;
    if (data && data.length === 1) return { ok: true, balance: toMoney(data[0].balance) };
    // Someone else changed the balance between our read and write — try again.
  }
  return { ok: false, reason: 'CONFLICT' };
}

const debitWallet = (supabase, userId, amount, opts) => changeBalance(supabase, userId, -Math.abs(amount), opts);
const creditWallet = (supabase, userId, amount, opts) => changeBalance(supabase, userId, Math.abs(amount), opts);

async function getBalance(supabase, userId) {
  const wallet = await readWallet(supabase, userId);
  return wallet ? toMoney(wallet.balance) : null;
}

module.exports = { changeBalance, debitWallet, creditWallet, getBalance, toMoney };
