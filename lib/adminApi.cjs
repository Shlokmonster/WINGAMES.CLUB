/**
 * Admin dashboard API. Every route requires an admin account (profiles.is_admin).
 *
 * Every money action works the same way: first claim the request with a conditional
 * update (status 'pending' → new status), and only move money if the claim succeeded.
 * A double click, a retry or two admins at once can therefore never pay twice.
 */
const { creditWallet, changeBalance } = require('./wallet.cjs');
const { BUCKETS, signedUrl } = require('./storage.cjs');
const results = require('./results.cjs');

const PHONE_FROM_EMAIL = /^(\d{10})@/;
const MAX_ADJUST = 100000;

class AdminError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const handle = (fn) => async (req, res) => {
  try {
    return res.json(await fn(req, res));
  } catch (err) {
    const status = err instanceof AdminError || err instanceof results.ResultError ? err.status : 500;
    if (status >= 500) console.error(`${req.method} ${req.path} failed:`, err);
    return res.status(status).json({ error: status >= 500 && !(err instanceof results.ResultError) ? 'Something went wrong. Please try again.' : err.message });
  }
};

const cleanNote = (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : '') || null;
const statusParam = (v, allowed, fallback = 'pending') => (allowed.includes(v) ? v : fallback);

/** username + phone for a set of user ids */
async function userInfo(supabase, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const map = new Map(unique.map((id) => [id, { username: null, phone: null }]));
  if (!unique.length) return map;
  const { data: profiles } = await supabase.from('profiles').select('id, username, is_admin').in('id', unique);
  for (const p of profiles || []) Object.assign(map.get(p.id), { username: p.username, isAdmin: Boolean(p.is_admin) });
  await Promise.all(unique.map(async (id) => {
    try {
      const { data } = await supabase.auth.admin.getUserById(id);
      const m = PHONE_FROM_EMAIL.exec(data?.user?.email || '');
      if (m) map.get(id).phone = m[1];
    } catch { /* phone stays null */ }
  }));
  return map;
}

async function countPending(supabase, table) {
  const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq('status', 'pending');
  return error ? null : count || 0;
}

/** Claim one pending row; returns it, or throws 404 / 409. */
async function claimPending(supabase, table, id, patch) {
  const { data: row, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row) throw new AdminError(404, 'Request not found.');
  if (row.status !== 'pending') throw new AdminError(409, `This request is already ${row.status}.`);
  const { data: claimed, error: claimErr } = await supabase.from(table).update(patch).eq('id', id).eq('status', 'pending').select('id');
  if (claimErr) throw claimErr;
  if (!claimed || claimed.length === 0) throw new AdminError(409, 'Someone else already handled this request.');
  return row;
}

/** Update the 'pending' wallet_transactions row created with a request (or add one if it's missing). */
async function settleRequestTransaction(supabase, { userId, type, amount, match, patch, insertIfMissing }) {
  const { data: rows } = await supabase.from('wallet_transactions').select('id, amount, description, created_at')
    .eq('user_id', userId).eq('type', type).eq('status', 'pending').order('created_at', { ascending: true });
  const candidates = (rows || []).filter((r) => Number(r.amount) === Number(amount));
  const row = candidates.find((r) => match && (r.description || '').includes(match)) || candidates[0];
  if (row) {
    await supabase.from('wallet_transactions').update(patch).eq('id', row.id);
  } else if (insertIfMissing) {
    await supabase.from('wallet_transactions').insert([{ user_id: userId, type, amount, ...insertIfMissing, ...patch }]);
  }
}

function registerAdminApi(app, { supabase, admin }) {
  // ---------------------------------------------------------------- overview (badge counts)
  app.get('/api/admin/overview', admin, handle(async () => {
    const [open, deposits, withdrawals, kyc, passwordResets] = await Promise.all([
      results.listResults(supabase, 'open'),
      countPending(supabase, 'deposit_requests'),
      countPending(supabase, 'withdraw_requests'),
      countPending(supabase, 'kyc_submissions'),
      countPending(supabase, 'password_reset_requests'),
    ]);
    return {
      results: open.length,
      disputed: open.filter((g) => g.state === 'disputed').length,
      deposits, withdrawals, kyc, passwordResets,
    };
  }));

  // ---------------------------------------------------------------- match results
  app.get('/api/admin/results', admin, handle(async (req) => {
    const view = statusParam(req.query.view, ['open', 'waiting', 'done'], 'open');
    const games = await results.listResults(supabase, view);
    const info = await userInfo(supabase, games.flatMap((g) => g.players.map((p) => p.userId)));
    for (const g of games) for (const p of g.players) p.phone = info.get(p.userId)?.phone || null;
    return { games, states: results.STATES };
  }));

  app.post('/api/admin/results/:gameId/winner', admin, handle(async (req) => {
    const winnerId = typeof req.body?.winnerId === 'string' ? req.body.winnerId : '';
    if (!winnerId) throw new AdminError(400, 'Choose the winner.');
    return results.decideWinner(supabase, { gameId: req.params.gameId, winnerId, adminId: req.user.id, note: req.body?.note });
  }));

  app.post('/api/admin/results/:gameId/refund', admin, handle(async (req) => (
    results.refundGame(supabase, { gameId: req.params.gameId, adminId: req.user.id, note: req.body?.note })
  )));

  // ---------------------------------------------------------------- deposits
  app.get('/api/admin/deposits', admin, handle(async (req) => {
    const status = statusParam(req.query.status, ['pending', 'approved', 'rejected']);
    const { data, error } = await supabase.from('deposit_requests').select('*').eq('status', status)
      .order('created_at', { ascending: status === 'pending' }).limit(100);
    if (error) throw error;
    const info = await userInfo(supabase, (data || []).map((r) => r.user_id));
    const deposits = await Promise.all((data || []).map(async (r) => ({
      ...r, ...info.get(r.user_id), proofUrl: await signedUrl(supabase, BUCKETS.depositProofs, r.proof_url),
    })));
    return { deposits };
  }));

  app.post('/api/admin/deposits/:id/approve', admin, handle(async (req) => {
    const now = new Date().toISOString();
    const dep = await claimPending(supabase, 'deposit_requests', req.params.id, { status: 'approved', reviewed_at: now, reviewed_by: req.user.id, admin_note: cleanNote(req.body?.note) });
    const amount = Number(dep.amount);
    const credit = await creditWallet(supabase, dep.user_id, amount, { countAsDeposit: true });
    if (!credit.ok) {
      await supabase.from('deposit_requests').update({ status: 'pending', reviewed_at: null, reviewed_by: null }).eq('id', dep.id);
      throw new AdminError(500, 'Could not credit the wallet. Nothing changed; please try again.');
    }
    await settleRequestTransaction(supabase, {
      userId: dep.user_id, type: 'deposit', amount, match: dep.transaction_id,
      patch: { status: 'completed', balance_after: credit.balance },
      insertIfMissing: { description: `UTR ${dep.transaction_id || ''}`.trim() },
    });
    return { ok: true, balance: credit.balance };
  }));

  app.post('/api/admin/deposits/:id/reject', admin, handle(async (req) => {
    const dep = await claimPending(supabase, 'deposit_requests', req.params.id, { status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_by: req.user.id, admin_note: cleanNote(req.body?.note) });
    await settleRequestTransaction(supabase, { userId: dep.user_id, type: 'deposit', amount: dep.amount, match: dep.transaction_id, patch: { status: 'rejected' } });
    return { ok: true };
  }));

  // ---------------------------------------------------------------- withdrawals
  app.get('/api/admin/withdrawals', admin, handle(async (req) => {
    const status = statusParam(req.query.status, ['pending', 'approved', 'rejected']);
    const { data, error } = await supabase.from('withdraw_requests').select('*').eq('status', status)
      .order('created_at', { ascending: status === 'pending' }).limit(100);
    if (error) throw error;
    const ids = (data || []).map((r) => r.user_id);
    const info = await userInfo(supabase, ids);
    const { data: kycRows } = ids.length
      ? await supabase.from('kyc_submissions').select('user_id, status, submitted_at').in('user_id', ids).order('submitted_at', { ascending: false })
      : { data: [] };
    const kyc = new Map();
    for (const k of kycRows || []) if (!kyc.has(k.user_id)) kyc.set(k.user_id, k.status);
    return { withdrawals: (data || []).map((r) => ({ ...r, ...info.get(r.user_id), kycStatus: kyc.get(r.user_id) || 'none' })) };
  }));

  app.post('/api/admin/withdrawals/:id/paid', admin, handle(async (req) => {
    const w = await claimPending(supabase, 'withdraw_requests', req.params.id, { status: 'approved', reviewed_at: new Date().toISOString(), reviewed_by: req.user.id, admin_note: cleanNote(req.body?.note) });
    await settleRequestTransaction(supabase, { userId: w.user_id, type: 'withdrawal', amount: w.amount, match: w.upi_id, patch: { status: 'completed' } });
    return { ok: true };
  }));

  app.post('/api/admin/withdrawals/:id/reject', admin, handle(async (req) => {
    const note = cleanNote(req.body?.note);
    const w = await claimPending(supabase, 'withdraw_requests', req.params.id, { status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_by: req.user.id, admin_note: note });
    const amount = Number(w.amount);
    const credit = await creditWallet(supabase, w.user_id, amount);
    if (!credit.ok) {
      await supabase.from('withdraw_requests').update({ status: 'pending', reviewed_at: null, reviewed_by: null }).eq('id', w.id);
      throw new AdminError(500, 'Could not return the money to the wallet. Nothing changed; please try again.');
    }
    await settleRequestTransaction(supabase, { userId: w.user_id, type: 'withdrawal', amount, match: w.upi_id, patch: { status: 'rejected' } });
    await supabase.from('wallet_transactions').insert([{
      user_id: w.user_id, type: 'withdrawal_reversal', amount, balance_after: credit.balance, status: 'completed',
      description: note ? `Withdrawal returned: ${note}` : 'Withdrawal returned to your wallet',
    }]);
    return { ok: true, balance: credit.balance };
  }));

  // ---------------------------------------------------------------- KYC
  app.get('/api/admin/kyc', admin, handle(async (req) => {
    const status = statusParam(req.query.status, ['pending', 'approved', 'rejected']);
    const { data, error } = await supabase.from('kyc_submissions').select('*').eq('status', status)
      .order('submitted_at', { ascending: status === 'pending' }).limit(100);
    if (error) throw error;
    const info = await userInfo(supabase, (data || []).map((r) => r.user_id));
    const submissions = await Promise.all((data || []).map(async (r) => ({
      ...r, ...info.get(r.user_id),
      frontUrl: await signedUrl(supabase, BUCKETS.kyc, r.front_image_url),
      backUrl: await signedUrl(supabase, BUCKETS.kyc, r.back_image_url),
    })));
    return { submissions };
  }));

  for (const [action, status] of [['approve', 'approved'], ['reject', 'rejected']]) {
    app.post(`/api/admin/kyc/:id/${action}`, admin, handle(async (req) => {
      const note = cleanNote(req.body?.note);
      if (status === 'rejected' && !note) throw new AdminError(400, 'Tell the player why (they will see this).');
      await claimPending(supabase, 'kyc_submissions', req.params.id, { status, reviewed_at: new Date().toISOString(), reviewed_by: req.user.id, reviewer_notes: note });
      return { ok: true };
    }));
  }

  // ---------------------------------------------------------------- users
  app.get('/api/admin/users', admin, handle(async (req) => {
    const q = String(req.query.q || '').trim().slice(0, 40);
    if (q.length < 2) return { users: [] };
    let ids = [];
    const phone = q.replace(/[\s+-]/g, '').replace(/^91(?=\d{10}$)/, '');
    if (/^\d{10}$/.test(phone)) {
      const { data: id } = await supabase.rpc('find_user_id_by_email', { p_email: `${phone}@wingames.club` });
      if (id) ids = [id];
    } else {
      const { data } = await supabase.from('profiles').select('id').ilike('username', `%${q.replace(/[%_]/g, '')}%`).limit(20);
      ids = (data || []).map((p) => p.id);
    }
    if (!ids.length) return { users: [] };
    const [info, { data: wallets }] = await Promise.all([
      userInfo(supabase, ids),
      supabase.from('wallets').select('user_id, balance').in('user_id', ids),
    ]);
    const bal = new Map((wallets || []).map((w) => [w.user_id, Number(w.balance)]));
    return { users: ids.map((id) => ({ id, ...info.get(id), balance: bal.get(id) ?? null })) };
  }));

  app.get('/api/admin/users/:id', admin, handle(async (req) => {
    const id = req.params.id;
    const [info, walletRes, txRes, kycRes, gamesRes] = await Promise.all([
      userInfo(supabase, [id]),
      supabase.from('wallets').select('balance, total_deposited, total_bet_amount').eq('user_id', id).maybeSingle(),
      supabase.from('wallet_transactions').select('id, type, amount, balance_after, status, description, created_at').eq('user_id', id).order('created_at', { ascending: false }).limit(30),
      supabase.from('kyc_submissions').select('status').eq('user_id', id).order('submitted_at', { ascending: false }).limit(1),
      supabase.from('game_players').select('id', { count: 'exact', head: true }).eq('user_id', id),
    ]);
    const user = info.get(id);
    if (!user?.username && !walletRes.data) throw new AdminError(404, 'User not found.');
    return {
      user: { id, ...user },
      wallet: walletRes.data || null,
      kycStatus: kycRes.data?.[0]?.status || 'none',
      matches: gamesRes.count || 0,
      transactions: txRes.data || [],
    };
  }));

  app.post('/api/admin/users/:id/adjust', admin, handle(async (req) => {
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const reason = cleanNote(req.body?.reason);
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > MAX_ADJUST) throw new AdminError(400, `Enter an amount between -₹${MAX_ADJUST} and ₹${MAX_ADJUST} (not 0).`);
    if (!reason || reason.length < 3) throw new AdminError(400, 'Write a short reason (kept in the history).');
    const change = await changeBalance(supabase, req.params.id, amount);
    if (!change.ok) {
      if (change.reason === 'INSUFFICIENT') throw new AdminError(400, `That would take the balance below ₹0 (balance is ₹${change.balance}).`);
      if (change.reason === 'NO_WALLET') throw new AdminError(404, 'This user has no wallet yet.');
      throw new AdminError(500, 'Could not change the balance. Please try again.');
    }
    await supabase.from('wallet_transactions').insert([{
      user_id: req.params.id, type: 'admin_adjust', amount: Math.abs(amount), balance_after: change.balance, status: 'completed',
      description: `Admin adjustment: ${amount > 0 ? 'added' : 'deducted'} ₹${Math.abs(amount)} — ${reason}`,
      metadata: { admin_id: req.user.id, delta: amount, reason },
    }]);
    return { ok: true, balance: change.balance };
  }));
}

module.exports = { registerAdminApi };
