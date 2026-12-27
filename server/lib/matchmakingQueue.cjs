/**
 * Redis-backed quick-match queue.
 *
 * Replaces the old in-memory `waitingPlayers` Map so that:
 *  - pairing is atomic (two players joining at once can't both grab the same opponent),
 *  - one user can only wait in one queue at a time,
 *  - the queue survives a Node restart (stale entries are filtered by socket liveness on pop).
 *
 * Keys
 *  mmQueue:<stake>   LIST of JSON entries { userId, username, socketId, stake, joinedAt }
 *  mmUser:<userId>   STRING — the exact JSON entry this user has queued (for LREM / dedupe)
 */

const QUEUE_TTL_SECONDS = 15 * 60;

const queueKey = (stake) => `mmQueue:${stake}`;
const userKey = (userId) => `mmUser:${userId}`;

// KEYS[1] = queue for this stake, KEYS[2] = mmUser:<me>
// ARGV[1] = my entry JSON, ARGV[2] = ttl, ARGV[3] = my userId
// Removes any previous entry of mine in this queue, then pops the first entry that isn't me.
// If nobody is waiting, enqueues me. Returns the popped opponent entry, or false.
const JOIN_OR_PAIR_LUA = `
local prev = redis.call('GET', KEYS[2])
if prev then redis.call('LREM', KEYS[1], 0, prev) end
while true do
  local e = redis.call('LPOP', KEYS[1])
  if not e then break end
  local ok, obj = pcall(cjson.decode, e)
  if ok and obj.userId ~= ARGV[3] then
    redis.call('DEL', 'mmUser:' .. obj.userId)
    redis.call('DEL', KEYS[2])
    return e
  end
end
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
redis.call('SET', KEYS[2], ARGV[1], 'EX', tonumber(ARGV[2]))
return false
`;

// KEYS[1] = mmUser:<userId>; ARGV[1] = optional socketId that must match (for disconnect cleanup)
// Removes the user's queued entry. Returns 1 if something was removed.
const LEAVE_LUA = `
local entry = redis.call('GET', KEYS[1])
if not entry then return 0 end
local ok, obj = pcall(cjson.decode, entry)
if not ok then redis.call('DEL', KEYS[1]) return 0 end
if ARGV[1] ~= '' and obj.socketId ~= ARGV[1] then return 0 end
redis.call('LREM', 'mmQueue:' .. tostring(obj.stake), 0, entry)
redis.call('DEL', KEYS[1])
return 1
`;

/**
 * Join the queue for `stake`, or atomically pair with someone already waiting.
 * @returns {Promise<object|null>} the opponent's entry when paired, otherwise null (queued).
 */
async function joinOrPair(redis, { userId, username, socketId, stake, nowMs = Date.now() }) {
  const entry = JSON.stringify({ userId, username, socketId, stake, joinedAt: nowMs });
  const result = await redis.eval(JOIN_OR_PAIR_LUA, {
    keys: [queueKey(stake), userKey(userId)],
    arguments: [entry, String(QUEUE_TTL_SECONDS), userId],
  });
  return result ? JSON.parse(result) : null;
}

/** Leave the queue. Pass socketId to only remove an entry made from that socket. */
async function leaveQueue(redis, userId, socketId = '') {
  const removed = await redis.eval(LEAVE_LUA, { keys: [userKey(userId)], arguments: [socketId || ''] });
  return removed === 1;
}

async function getQueuedEntry(redis, userId) {
  const raw = await redis.get(userKey(userId));
  return raw ? JSON.parse(raw) : null;
}

async function clearQueue(redis, stake) {
  await redis.del(queueKey(stake));
}

module.exports = { joinOrPair, leaveQueue, getQueuedEntry, clearQueue, queueKey, userKey, QUEUE_TTL_SECONDS };
