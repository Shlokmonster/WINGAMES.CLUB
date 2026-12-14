// Helpers for socket tests: create matched battles the way the server does, then share room codes
// through the real `createRoomCode` handler (which only accepts { battleId, roomCode }).

const SEED_PREFIX = 'seed-';

const nameOf = (user) => (user.email ? user.email.split('@')[0] : user.id);

/** Store a matched battle in Redis, as joinBattle / quick match would. */
export async function seedMatchedBattle(redis, { battleId, creator, opponent, entryFee = 100, matchedAt = new Date().toISOString(), roomCode = null }) {
  const battle = {
    id: battleId,
    creator,
    opponent,
    entryFee,
    prize: entryFee * 2,
    status: 'matched',
    matchedAt,
    roomCode,
  };
  await redis.hSet('matchedBattles', battleId, JSON.stringify(battle));
  return battle;
}

/**
 * Seed a matched battle (creator = the socket's user) and share `roomCode` for it.
 * Takes the old createRoomCode payload shape so existing tests read the same.
 * Returns the battleId synchronously; the emit happens once the seed is stored.
 */
export function seedAndShare(redis, tokens, socket, { username, roomCode, opponentId, opponentSocketId, betAmount = 100 }) {
  const users = Object.values(tokens);
  const creator = users.find((u) => nameOf(u) === username);
  const opponent = users.find((u) => u.id === opponentId);
  if (!creator || !opponent) throw new Error(`seedAndShare: unknown users ${username} / ${opponentId}`);
  const battleId = `${SEED_PREFIX}${roomCode}`;
  seedMatchedBattle(redis, {
    battleId,
    creator: { userId: creator.id, username, socketId: socket.id },
    opponent: { userId: opponent.id, username: nameOf(opponent), socketId: opponentSocketId || null },
    entryFee: betAmount,
  }).then(() => socket.emit('createRoomCode', { battleId, roomCode }));
  return battleId;
}

/** Remove battles created by these helpers or by the server during tests. */
export async function cleanupBattles(redis, userIds) {
  for (const hash of ['openBattles', 'matchedBattles', 'runningBattles']) {
    const all = await redis.hGetAll(hash);
    for (const [id, raw] of Object.entries(all)) {
      let mine = id.startsWith(SEED_PREFIX);
      try {
        const b = JSON.parse(raw);
        if (userIds.includes(b.creator?.userId) || userIds.includes(b.opponent?.userId)) mine = true;
      } catch { /* ignore */ }
      if (mine) await redis.hDel(hash, id);
    }
  }
}

/** Wallet rows for the fake Supabase. */
export const walletsFor = (tokens, balance = 10000) =>
  Object.values(tokens).map((u) => ({ user_id: u.id, balance, total_bet_amount: 0, total_deposited: 0 }));

/** Wait for one event, failing (instead of hanging) after `ms`. */
export function waitFor(socket, event, ms = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    socket.once(event, (d) => { clearTimeout(t); resolve(d); });
  });
}

/** Assert that an event does NOT arrive within `ms`. */
export function expectNone(socket, event, ms = 300) {
  return new Promise((resolve, reject) => {
    const h = (d) => reject(new Error(`unexpected ${event}: ${JSON.stringify(d)}`));
    socket.once(event, h);
    setTimeout(() => { socket.off(event, h); resolve(); }, ms);
  });
}
