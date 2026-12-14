/**
 * Player-facing HTTP API.
 *
 * Money-moving actions live here (not in the browser) so the server can enforce
 * the rules: the Supabase service-role client is only ever used server-side and
 * every endpoint derives the user from the verified JWT, never from the request body.
 *
 * Requires the SQL in supabase/migrations/2026-12-14_redesign_backend.sql
 * (signup_bonus type, password_reset_requests table, find_user_id_by_email).
 */
const crypto = require('crypto');
const { debitWallet, creditWallet } = require('./wallet.cjs');
const results = require('./results.cjs');
const { registerAdminApi } = require('./adminApi.cjs');

const RULES = {
  minDeposit: 100,
  minWithdrawal: 150,
  maxWithdrawal: 100000,
  signupBonus: 50,
  kycRequiredAbove: 500, // a single withdrawal above ₹500 needs approved KYC
  signupBonusWindowMs: 24 * 60 * 60 * 1000, // only accounts created in the last 24h can claim
};

const PHONE_RE = /^[6-9]\d{9}$/;
const STATS_CACHE_MS = 15000;

// ------------------------------------------------------------------ auth helpers

function bearer(req) {
  const h = req.headers.authorization;
  return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function requireUser(supabase) {
  return async (req, res, next) => {
    try {
      const token = bearer(req);
      if (!token) return res.status(401).json({ error: 'Sign in required.' });
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data?.user?.id) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
      req.user = data.user;
      return next();
    } catch (err) {
      console.error('Auth check failed:', err);
      return res.status(401).json({ error: 'Could not verify your session.' });
    }
  };
}

function requireAdmin(supabase) {
  const userCheck = requireUser(supabase);
  return (req, res, next) => userCheck(req, res, async () => {
    const { data, error } = await supabase.from('profiles').select('is_admin').eq('id', req.user.id).single();
    if (error || !data?.is_admin) return res.status(403).json({ error: 'Admin access required.' });
    return next();
  });
}

// Tiny in-memory limiter for unauthenticated endpoints (per process; good enough to stop spam).
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    list.push(now);
    hits.set(key, list);
    return next();
  };
}

// ------------------------------------------------------------------ wallet helpers

async function getWalletSummary(supabase, userId) {
  const [walletRes, bonusRes, betRes, kycRes] = await Promise.all([
    supabase.from('wallets').select('balance, total_deposited, total_bet_amount').eq('user_id', userId).maybeSingle(),
    supabase.from('wallet_transactions').select('amount').eq('user_id', userId).eq('type', 'signup_bonus'),
    supabase.from('wallet_transactions').select('amount').eq('user_id', userId).eq('type', 'bet'),
    supabase.from('kyc_submissions').select('status').eq('user_id', userId).order('submitted_at', { ascending: false }).limit(1),
  ]);
  if (walletRes.error) throw walletRes.error;

  const balance = Number(walletRes.data?.balance) || 0;
  const totalDeposited = Number(walletRes.data?.total_deposited) || 0;
  // total_bet_amount was never maintained before the redesign, so also count past entry fees
  // from the transaction log and use whichever is larger.
  const betHistory = (betRes.data || []).reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const totalBet = Math.max(Number(walletRes.data?.total_bet_amount) || 0, betHistory);
  const bonusReceived = (bonusRes.data || []).reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const playThroughLeft = Math.max(0, totalDeposited - totalBet);
  // Welcome bonus rule: it can be played freely, but withdrawals stay locked
  // until the player has made at least one minimum deposit.
  const needsQualifyingDeposit = bonusReceived > 0 && totalDeposited < RULES.minDeposit;

  return {
    balance,
    totalDeposited,
    totalBet,
    bonusReceived,
    playThroughLeft,
    needsQualifyingDeposit,
    kycStatus: kycRes.data?.[0]?.status || 'none',
    canWithdraw: !needsQualifyingDeposit && playThroughLeft === 0 && balance >= RULES.minWithdrawal,
    minWithdrawal: RULES.minWithdrawal,
    kycRequiredAbove: RULES.kycRequiredAbove,
  };
}

function isMissingMigration(error) {
  // 23514 = check_violation (type not allowed yet), 42883 = undefined function, 42P01 = undefined table
  return Boolean(error) && ['23514', '42883', '42P01', 'PGRST202', 'PGRST205'].includes(error.code);
}

function tempPassword() {
  // 10 chars, no ambiguous characters — easy to read out over WhatsApp
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

// ------------------------------------------------------------------ routes

function registerHttpApi(app, { supabase, io, getAllOpenBattles, getAllRunningBattles }) {
  const authed = requireUser(supabase);
  const admin = requireAdmin(supabase);

  // ---- Live numbers for the home page (public, cached)
  let statsCache = null;
  app.get('/api/stats', async (_req, res) => {
    try {
      if (statsCache && Date.now() - statsCache.at < STATS_CACHE_MS) return res.json(statsCache.data);

      const online = new Set();
      for (const s of io.sockets.sockets.values()) if (s.data?.userId) online.add(s.data.userId);

      const [open, running] = await Promise.all([
        getAllOpenBattles().catch(() => []),
        getAllRunningBattles().catch(() => []),
      ]);

      // "Today" in India (IST, UTC+5:30)
      const nowIst = new Date(Date.now() + 330 * 60000);
      const startIst = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()) - 330 * 60000;
      let wonToday = 0;
      const { data: wins, error } = await supabase
        .from('wallet_transactions').select('amount').eq('type', 'win').gte('created_at', new Date(startIst).toISOString());
      if (!error) wonToday = (wins || []).reduce((sum, w) => sum + (Number(w.amount) || 0), 0);

      const data = { online: online.size, openBattles: open.length, liveBattles: running.length, wonToday };
      statsCache = { at: Date.now(), data };
      return res.json(data);
    } catch (err) {
      console.error('GET /api/stats failed:', err);
      return res.status(500).json({ error: 'Could not load stats.' });
    }
  });

  // ---- ₹50 welcome bonus, once per new account
  app.post('/api/signup-bonus', authed, async (req, res) => {
    const userId = req.user.id;
    try {
      const createdAt = new Date(req.user.created_at || 0).getTime();
      if (!createdAt || Date.now() - createdAt > RULES.signupBonusWindowMs) {
        return res.status(400).json({ error: 'The welcome bonus is only for new accounts.' });
      }

      // Make sure the wallet row exists (service role bypasses RLS).
      const { data: wallet } = await supabase.from('wallets').select('user_id').eq('user_id', userId).maybeSingle();
      if (!wallet) {
        const { error: wErr } = await supabase.from('wallets').insert([{ user_id: userId, balance: 0 }]);
        if (wErr && wErr.code !== '23505') throw wErr;
      }

      // The unique index on (user_id) WHERE type='signup_bonus' makes this the once-only gate.
      const { data: tx, error: txErr } = await supabase.from('wallet_transactions').insert([{
        user_id: userId,
        type: 'signup_bonus',
        amount: RULES.signupBonus,
        description: 'Welcome bonus',
        status: 'completed',
      }]).select('id').single();
      if (txErr) {
        if (txErr.code === '23505') return res.json({ credited: false, alreadyClaimed: true });
        if (isMissingMigration(txErr)) return res.status(503).json({ error: 'Signup bonus is not enabled yet.' });
        throw txErr;
      }

      const credit = await creditWallet(supabase, userId, RULES.signupBonus);
      if (!credit.ok) {
        // Roll back the claim so it can be retried.
        await supabase.from('wallet_transactions').delete().eq('id', tx.id);
        throw new Error(`signup bonus credit failed: ${credit.reason}`);
      }
      await supabase.from('wallet_transactions').update({ balance_after: credit.balance }).eq('id', tx.id);
      return res.json({ credited: true, amount: RULES.signupBonus, balance: credit.balance });
    } catch (err) {
      console.error('POST /api/signup-bonus failed:', err);
      return res.status(500).json({ error: 'Could not credit the welcome bonus.' });
    }
  });

  // ---- Withdrawal eligibility
  app.get('/api/wallet/summary', authed, async (req, res) => {
    try {
      return res.json(await getWalletSummary(supabase, req.user.id));
    } catch (err) {
      console.error('GET /api/wallet/summary failed:', err);
      return res.status(500).json({ error: 'Could not load your wallet.' });
    }
  });

  // ---- Withdrawal request (atomic debit on the server)
  app.post('/api/withdrawals', authed, async (req, res) => {
    const userId = req.user.id;
    const amount = Number(req.body?.amount);
    const upiId = typeof req.body?.upiId === 'string' ? req.body.upiId.trim() : '';
    try {
      if (!Number.isInteger(amount) || amount < RULES.minWithdrawal || amount > RULES.maxWithdrawal) {
        return res.status(400).json({ error: `Withdraw a whole amount of at least ₹${RULES.minWithdrawal}.` });
      }
      if (!upiId || upiId.length > 100 || !/^[\w.-]+@[\w.-]+$/.test(upiId)) {
        return res.status(400).json({ error: 'Enter a valid UPI ID, e.g. 9876543210@ybl' });
      }

      const summary = await getWalletSummary(supabase, userId);
      if (summary.needsQualifyingDeposit) {
        return res.status(403).json({ error: `Deposit at least ₹${RULES.minDeposit} to unlock withdrawals. The ₹${RULES.signupBonus} welcome bonus can't be withdrawn before your first deposit.` });
      }
      if (summary.playThroughLeft > 0) {
        return res.status(403).json({ error: `Play ₹${summary.playThroughLeft} more before you can withdraw.` });
      }
      if (amount > RULES.kycRequiredAbove && summary.kycStatus !== 'approved') {
        return res.status(403).json({
          error: `Withdrawals above ₹${RULES.kycRequiredAbove} need approved KYC. Complete KYC or withdraw ₹${RULES.kycRequiredAbove} or less.`,
          code: 'KYC_REQUIRED',
        });
      }

      // Debit only if the balance covers it; concurrent requests can't overspend.
      const debit = await debitWallet(supabase, userId, amount);
      if (!debit.ok) {
        if (debit.reason === 'INSUFFICIENT') return res.status(400).json({ error: 'That is more than your balance.' });
        throw new Error(`withdrawal debit failed: ${debit.reason}`);
      }
      const newBalance = debit.balance;

      const { error: reqErr } = await supabase.from('withdraw_requests').insert([{ user_id: userId, amount, upi_id: upiId, status: 'pending' }]);
      if (reqErr) {
        await creditWallet(supabase, userId, amount); // refund
        throw reqErr;
      }
      const { error: txErr } = await supabase.from('wallet_transactions').insert([{
        user_id: userId, type: 'withdrawal', amount, balance_after: newBalance, description: `To ${upiId}`, status: 'pending',
      }]);
      if (txErr) console.error('Withdrawal transaction log failed:', txErr);

      return res.json({ ok: true, balance: Number(newBalance) });
    } catch (err) {
      console.error('POST /api/withdrawals failed:', err);
      return res.status(500).json({ error: 'Could not submit your withdrawal. Please try again.' });
    }
  });

  // ---- Match result: the player reports once ("won" + screenshot path, or "lost").
  // Money only moves when an admin decides (see lib/results.cjs).
  app.post('/api/match-results', authed, async (req, res) => {
    try {
      const { roomCode, outcome, screenshotPath } = req.body || {};
      return res.json(await results.submitReport(supabase, { userId: req.user.id, roomCode, outcome, screenshotPath }));
    } catch (err) {
      if (err instanceof results.ResultError) return res.status(err.status).json({ error: err.message });
      console.error('POST /api/match-results failed:', err);
      return res.status(500).json({ error: 'Could not save your result. Please try again.' });
    }
  });

  app.get('/api/match-results/:roomCode', authed, async (req, res) => {
    try {
      const result = await results.getPlayerResult(supabase, { userId: req.user.id, roomCode: req.params.roomCode });
      if (!result) return res.status(404).json({ error: 'No match of yours uses this room code.' });
      return res.json(result);
    } catch (err) {
      if (err instanceof results.ResultError) return res.status(err.status).json({ error: err.message });
      console.error('GET /api/match-results failed:', err);
      return res.status(500).json({ error: 'Could not load this match.' });
    }
  });

  // ---- Forgot password: request help from support (no SMS/email available)
  app.post('/api/password-reset-requests', rateLimit({ windowMs: 60 * 60 * 1000, max: 5 }), async (req, res) => {
    try {
      const phone = String(req.body?.phone || '').replace(/\D/g, '');
      const username = typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 40) : null;
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : null;
      if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });

      const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
      const { data: recent, error: recentErr } = await supabase
        .from('password_reset_requests').select('id').eq('phone', phone).eq('status', 'pending').gte('created_at', since).limit(1);
      if (recentErr) {
        if (isMissingMigration(recentErr)) return res.status(503).json({ error: 'Password reset requests are not enabled yet. Please contact support on WhatsApp.' });
        throw recentErr;
      }
      if (recent?.length) return res.status(429).json({ error: 'You already sent a request recently. Our team will contact you soon.' });

      const { error } = await supabase.from('password_reset_requests').insert([{ phone, username: username || null, note: note || null, status: 'pending' }]);
      if (error) throw error;
      // Same response whether or not the number has an account (don't leak who is registered).
      return res.json({ ok: true });
    } catch (err) {
      console.error('POST /api/password-reset-requests failed:', err);
      return res.status(500).json({ error: 'Could not send your request. Please try again.' });
    }
  });

  // ---- Admin: list and resolve reset requests
  app.get('/api/admin/password-resets', admin, async (req, res) => {
    const status = ['pending', 'resolved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const { data, error } = await supabase.from('password_reset_requests').select('*').eq('status', status).order('created_at', { ascending: false }).limit(100);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ requests: data });
  });

  app.post('/api/admin/password-resets/:id/resolve', admin, async (req, res) => {
    try {
      const { data: request, error } = await supabase.from('password_reset_requests').select('*').eq('id', req.params.id).single();
      if (error || !request) return res.status(404).json({ error: 'Request not found.' });
      if (request.status !== 'pending') return res.status(409).json({ error: `Request is already ${request.status}.` });

      const { data: userId, error: findErr } = await supabase.rpc('find_user_id_by_email', { p_email: `${request.phone}@wingames.club` });
      if (findErr) throw findErr;
      if (!userId) return res.status(404).json({ error: 'No account uses this mobile number.' });

      const password = tempPassword();
      const { error: updErr } = await supabase.auth.admin.updateUserById(userId, { password });
      if (updErr) throw updErr;

      await supabase.from('password_reset_requests').update({
        status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: req.user.id, user_id: userId,
      }).eq('id', request.id);

      return res.json({ ok: true, phone: request.phone, tempPassword: password });
    } catch (err) {
      console.error('Resolve password reset failed:', err);
      return res.status(500).json({ error: 'Could not reset the password.' });
    }
  });

  app.post('/api/admin/password-resets/:id/reject', admin, async (req, res) => {
    const { error } = await supabase.from('password_reset_requests').update({
      status: 'rejected', resolved_at: new Date().toISOString(), resolved_by: req.user.id,
    }).eq('id', req.params.id).eq('status', 'pending');
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ ok: true });
  });

  // ---- Admin dashboard: results, deposits, withdrawals, KYC, users
  registerAdminApi(app, { supabase, admin });
}

module.exports = { registerHttpApi, requireUser, requireAdmin, getWalletSummary, RULES };
