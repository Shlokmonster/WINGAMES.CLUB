/**
 * Match results: players report, an admin decides, and only then does money move.
 *
 * After a game starts (both entry fees taken), each player reports once:
 *   - "I won"  → uploads a screenshot (match_verifications row)
 *   - "I lost" → match_loser_confirmations row
 * Nothing is paid automatically. Every game waits for an admin, who either
 *   - picks the winner  → winner gets 2× the stake, game becomes 'completed', or
 *   - refunds the game  → each player gets their stake back, game becomes 'refunded'.
 * The decision is claimed with a conditional update on games.status first, so a game can be
 * settled only once, even if two admins click at the same moment.
 */
const { creditWallet } = require('./wallet.cjs');
const { processReferralRewards } = require('./referrals.cjs');
const { BUCKETS, signedUrl, isOwnPath } = require('./storage.cjs');

const PRIZE_MULTIPLIER = 2;
// 'abandoned' = games hit by the old 30s-abandon bug, 'pending' = games from the old flow; both took entry fees.
const UNDECIDED = ['active', 'abandoned', 'pending'];
const ENTRY_FEE_PREFIX = 'Entry fee for Ludo game ';
const DECIDED = ['completed', 'refunded'];
const ROOM_CODE_RE = /^[A-Z0-9]{4,12}$/;

/** States, in the order an admin should look at them. */
const STATES = {
  disputed: 'Both players say they won',
  agreed: 'Winner reported, loser confirmed',
  one_report: 'One player says they won',
  one_lost: 'One player says they lost',
  both_lost: 'Both players say they lost',
  waiting: 'No reports yet',
  paid: 'Winner paid',
  refunded: 'Refunded',
};
const NEEDS_DECISION = ['disputed', 'agreed', 'one_report', 'one_lost', 'both_lost'];

// Called with a gameId once a game is over for the lobby's "Live battles" list:
// both players have reported, or an admin settled it. The server sets this (see server/index.cjs).
let onGameFinished = () => {};
function setGameFinishedHook(fn) { onGameFinished = typeof fn === 'function' ? fn : () => {}; }
const notifyFinished = (gameId) => { Promise.resolve().then(() => onGameFinished(gameId)).catch((e) => console.error('game-finished hook failed:', e)); };

class ResultError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const time = (v) => (v ? new Date(v).getTime() : 0);

/** Which game a report belongs to: its game_id, or (older rows) the latest game with that code created before it. */
function assignToGame(row, gamesByCode, at) {
  if (row.game_id) return row.game_id;
  const candidates = (gamesByCode.get(row.room_code) || []).filter((g) => time(g.created_at) <= time(at) + 60_000);
  candidates.sort((a, b) => time(b.created_at) - time(a.created_at));
  return candidates[0]?.id || null;
}

function resultState(game, players) {
  if (game.status === 'completed') return 'paid';
  if (game.status === 'refunded') return 'refunded';
  const won = players.filter((p) => p.report === 'won').length;
  const lost = players.filter((p) => p.report === 'lost').length;
  if (won >= 2) return 'disputed';
  if (won === 1 && lost >= 1) return 'agreed';
  if (won === 1) return 'one_report';
  if (lost >= 2) return 'both_lost';
  if (lost === 1) return 'one_lost';
  return 'waiting';
}

/**
 * Attach players and their reports to each game.
 * @returns {Promise<Array<{game, players: Array<{userId, username, report, reportedAt, verification}>, state}>>}
 */
async function loadReports(supabase, games, { withScreenshots = false } = {}) {
  if (!games.length) return [];
  const ids = games.map((g) => g.id);
  const codes = [...new Set(games.map((g) => g.room_code).filter(Boolean))];
  const [playersRes, verRes, lossRes] = await Promise.all([
    supabase.from('game_players').select('game_id, user_id, username, position').in('game_id', ids),
    codes.length ? supabase.from('match_verifications').select('*').in('room_code', codes) : { data: [] },
    codes.length ? supabase.from('match_loser_confirmations').select('*').in('room_code', codes) : { data: [] },
  ]);
  if (playersRes.error) throw playersRes.error;
  if (verRes.error) throw verRes.error;
  if (lossRes.error) throw lossRes.error;

  const gamesByCode = new Map();
  for (const g of games) gamesByCode.set(g.room_code, [...(gamesByCode.get(g.room_code) || []), g]);

  // Games from the old flow have no game_players rows: work out who played from their entry fees.
  const playerRows = [...(playersRes.data || [])];
  const legacy = games.filter((g) => !playerRows.some((p) => p.game_id === g.id));
  if (legacy.length) {
    const { data: bets } = await supabase.from('wallet_transactions').select('user_id, created_at, description')
      .eq('type', 'bet').in('description', [...new Set(legacy.map((g) => `${ENTRY_FEE_PREFIX}${g.room_code}`))]);
    const seen = new Set();
    for (const b of bets || []) {
      const gid = assignToGame({ room_code: b.description.slice(ENTRY_FEE_PREFIX.length) }, gamesByCode, b.created_at);
      if (!gid || !legacy.some((g) => g.id === gid) || seen.has(`${gid}:${b.user_id}`)) continue;
      seen.add(`${gid}:${b.user_id}`);
      playerRows.push({ game_id: gid, user_id: b.user_id, username: null, position: 9 });
    }
    const missing = [...new Set(playerRows.filter((p) => !p.username).map((p) => p.user_id))];
    if (missing.length) {
      const { data: profs } = await supabase.from('profiles').select('id, username').in('id', missing);
      const names = new Map((profs || []).map((x) => [x.id, x.username]));
      for (const p of playerRows) if (!p.username) p.username = names.get(p.user_id) || null;
    }
  }

  const wins = new Map(); // `${gameId}:${userId}` -> verification row (latest)
  for (const v of verRes.data || []) {
    const gid = assignToGame(v, gamesByCode, v.submitted_at || v.created_at);
    if (!gid) continue;
    const key = `${gid}:${v.user_id}`;
    if (!wins.has(key) || time(v.submitted_at) > time(wins.get(key).submitted_at)) wins.set(key, v);
  }
  const losses = new Map();
  for (const l of lossRes.data || []) {
    const gid = assignToGame(l, gamesByCode, l.created_at);
    if (gid) losses.set(`${gid}:${l.user_id}`, l);
  }

  return Promise.all(games.map(async (game) => {
    const rows = playerRows.filter((p) => p.game_id === game.id).sort((a, b) => (a.position || 0) - (b.position || 0));
    const players = await Promise.all(rows.map(async (p) => {
      const key = `${game.id}:${p.user_id}`;
      const win = wins.get(key);
      const loss = losses.get(key);
      const out = {
        userId: p.user_id,
        username: p.username,
        report: win ? 'won' : loss ? 'lost' : null,
        reportedAt: win ? (win.submitted_at || win.created_at) : loss?.created_at || null,
        verification: win || null,
      };
      if (withScreenshots && win) out.screenshotUrl = await signedUrl(supabase, BUCKETS.screenshots, win.screenshot_url);
      return out;
    }));
    return { game, players, state: resultState(game, players) };
  }));
}

function present({ game, players, state }) {
  const betAmount = Number(game.bet_amount) || 0;
  return {
    id: game.id,
    roomCode: game.room_code,
    betAmount,
    prize: betAmount * PRIZE_MULTIPLIER,
    status: game.status,
    createdAt: game.created_at,
    decidedAt: game.decided_at || null,
    decisionNote: game.decision_note || null,
    winnerId: game.winner_id || null,
    state,
    stateLabel: STATES[state],
    players: players.map(({ verification, ...p }) => ({ ...p, screenshotUrl: p.screenshotUrl || null, verificationId: verification?.id || null })),
  };
}

// ------------------------------------------------------------------ admin

/** view: 'open' (needs a decision), 'waiting' (nobody reported yet), 'done' (settled) */
async function listResults(supabase, view = 'open') {
  const decided = view === 'done';
  let q = supabase.from('games').select('*').in('status', decided ? DECIDED : UNDECIDED);
  q = decided ? q.order('decided_at', { ascending: false }).limit(60) : q.order('created_at', { ascending: false }).limit(300);
  const { data: games, error } = await q;
  if (error) throw error;

  const withReports = await loadReports(supabase, games || [], { withScreenshots: view !== 'waiting' });
  const filtered = withReports.filter(({ state, players }) => players.length > 0 && (
    view === 'done' ? true : view === 'waiting' ? state === 'waiting' : NEEDS_DECISION.includes(state)
  ));
  if (view === 'open') {
    // Disputes first, then oldest first so nobody waits too long.
    const rank = (s) => NEEDS_DECISION.indexOf(s);
    filtered.sort((a, b) => rank(a.state) - rank(b.state) || time(a.game.created_at) - time(b.game.created_at));
  }
  return filtered.map(present);
}

async function loadGame(supabase, gameId) {
  const { data: game, error } = await supabase.from('games').select('*').eq('id', gameId).maybeSingle();
  if (error) throw error;
  if (!game) throw new ResultError(404, 'Game not found.');
  const [entry] = await loadReports(supabase, [game]);
  return entry;
}

/** Claim an undecided game for a decision; throws 409 if someone already settled it. */
async function claimGame(supabase, game, patch) {
  const { data, error } = await supabase
    .from('games')
    .update({ ...patch, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', game.id)
    .in('status', UNDECIDED)
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new ResultError(409, 'This game has already been settled.');
}

async function markVerifications(supabase, players, winnerId, note) {
  const now = new Date().toISOString();
  for (const p of players) {
    if (!p.verification) continue;
    const isWinner = p.userId === winnerId;
    await supabase.from('match_verifications').update(isWinner
      ? { status: 'verified', verified_at: now, reviewed_at: now, reviewer_notes: note || null }
      : { status: 'rejected', reviewed_at: now, reviewer_notes: note || null }).eq('id', p.verification.id);
  }
}

async function decideWinner(supabase, { gameId, winnerId, adminId, note }) {
  const { game, players } = await loadGame(supabase, gameId);
  if (!UNDECIDED.includes(game.status)) throw new ResultError(409, 'This game has already been settled.');
  if (!players.some((p) => p.userId === winnerId)) throw new ResultError(400, 'The winner must be one of the two players.');
  const betAmount = Number(game.bet_amount) || 0;
  if (betAmount <= 0) throw new ResultError(400, 'No stake is recorded for this game.');
  const prize = betAmount * PRIZE_MULTIPLIER;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : null;

  await claimGame(supabase, game, { status: 'completed', winner_id: winnerId, decided_by: adminId, decision_note: cleanNote });

  const credit = await creditWallet(supabase, winnerId, prize);
  if (!credit.ok) {
    await supabase.from('games').update({ status: game.status, winner_id: null, decided_by: null, decided_at: null, decision_note: null }).eq('id', game.id);
    throw new ResultError(500, 'Could not credit the winner. Nothing was paid; please try again.');
  }

  const { error: txError } = await supabase.from('wallet_transactions').insert([{
    user_id: winnerId,
    amount: prize,
    type: 'win',
    description: `Win from match ${game.room_code}`,
    status: 'completed',
    balance_after: credit.balance,
    metadata: { game_id: game.id, room_code: game.room_code, bet_amount: betAmount, decided_by: adminId },
  }]);
  if (txError) console.error('Win transaction log failed:', txError);

  await markVerifications(supabase, players, winnerId, cleanNote);
  await processReferralRewards(supabase, winnerId, prize, game.room_code);
  notifyFinished(game.id);
  return { ok: true, prize, winnerId, balance: credit.balance };
}

async function refundGame(supabase, { gameId, adminId, note }) {
  const { game, players } = await loadGame(supabase, gameId);
  if (!UNDECIDED.includes(game.status)) throw new ResultError(409, 'This game has already been settled.');
  const betAmount = Number(game.bet_amount) || 0;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : null;

  await claimGame(supabase, game, { status: 'refunded', winner_id: null, decided_by: adminId, decision_note: cleanNote });

  const refunded = [];
  const failed = [];
  if (betAmount > 0) {
    for (const p of players) {
      const credit = await creditWallet(supabase, p.userId, betAmount);
      if (!credit.ok) { failed.push(p.username || p.userId); continue; }
      refunded.push(p.userId);
      const { error } = await supabase.from('wallet_transactions').insert([{
        user_id: p.userId,
        amount: betAmount,
        type: 'refund',
        description: `Refund for match ${game.room_code}`,
        status: 'completed',
        balance_after: credit.balance,
        metadata: { game_id: game.id, room_code: game.room_code, decided_by: adminId },
      }]);
      if (error) console.error('Refund transaction log failed:', error);
    }
  }
  await markVerifications(supabase, players, null, cleanNote);
  notifyFinished(game.id);
  if (failed.length) {
    console.error(`Refund for game ${game.id} failed for: ${failed.join(', ')}`);
    throw new ResultError(500, `Refund failed for ${failed.join(', ')}. Adjust their balance from the Users tab.`);
  }
  return { ok: true, refundEach: betAmount, players: refunded.length };
}

// ------------------------------------------------------------------ players

async function findPlayerGame(supabase, userId, roomCode) {
  const code = String(roomCode || '').trim().toUpperCase();
  if (!ROOM_CODE_RE.test(code)) throw new ResultError(400, 'Enter the room code (4–12 letters or numbers).');
  const { data: games, error } = await supabase.from('games').select('*').eq('room_code', code).order('created_at', { ascending: false }).limit(10);
  if (error) throw error;
  if (!games?.length) return null;
  const { data: mine, error: pErr } = await supabase.from('game_players').select('game_id').eq('user_id', userId).in('game_id', games.map((g) => g.id));
  if (pErr) throw pErr;
  const myIds = new Set((mine || []).map((r) => r.game_id));
  return games.find((g) => myIds.has(g.id)) || null;
}

function playerView(entry, userId) {
  const g = present(entry);
  const me = g.players.find((p) => p.userId === userId);
  const opponent = g.players.find((p) => p.userId !== userId);
  let outcome = 'pending';
  if (g.state === 'paid') outcome = g.winnerId === userId ? 'won' : 'lost';
  if (g.state === 'refunded') outcome = 'refunded';
  return {
    gameId: g.id,
    roomCode: g.roomCode,
    betAmount: g.betAmount,
    prize: g.prize,
    createdAt: g.createdAt,
    opponent: opponent?.username || null,
    myReport: me?.report || null,
    reportedAt: me?.reportedAt || null,
    disputed: g.state === 'disputed',
    outcome,
    decisionNote: g.state === 'paid' || g.state === 'refunded' ? g.decisionNote : null,
  };
}

async function getPlayerResult(supabase, { userId, roomCode }) {
  const game = await findPlayerGame(supabase, userId, roomCode);
  if (!game) return null;
  const [entry] = await loadReports(supabase, [game]);
  return playerView(entry, userId);
}

async function submitReport(supabase, { userId, roomCode, outcome, screenshotPath }) {
  if (!['won', 'lost'].includes(outcome)) throw new ResultError(400, 'Choose "I won" or "I lost".');
  const game = await findPlayerGame(supabase, userId, roomCode);
  if (!game) throw new ResultError(404, 'We could not find a match of yours with this room code.');
  if (!UNDECIDED.includes(game.status)) throw new ResultError(409, 'This match has already been settled.');

  const [entry] = await loadReports(supabase, [game]);
  const me = entry.players.find((p) => p.userId === userId);
  if (me?.report) throw new ResultError(409, 'You have already reported this match.');

  if (outcome === 'won') {
    if (!isOwnPath(userId, screenshotPath)) throw new ResultError(400, 'Upload a screenshot of your win.');
    const { error } = await supabase.from('match_verifications').insert([{
      user_id: userId,
      room_code: game.room_code,
      game_id: game.id,
      bet_amount: game.bet_amount,
      screenshot_url: screenshotPath,
      status: 'pending',
      submitted_at: new Date().toISOString(),
    }]);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('match_loser_confirmations').insert([{ user_id: userId, room_code: game.room_code, game_id: game.id }]);
    if (error) throw error;
  }
  const [after] = await loadReports(supabase, [game]);
  if (after.players.length > 0 && after.players.every((p) => p.report)) notifyFinished(game.id);
  return playerView(after, userId);
}

module.exports = {
  PRIZE_MULTIPLIER, UNDECIDED, DECIDED, STATES, NEEDS_DECISION, ResultError,
  resultState, loadReports, listResults, decideWinner, refundGame, getPlayerResult, submitReport, setGameFinishedHook,
};
