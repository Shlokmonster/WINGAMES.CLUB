const ROOM_KEY_PREFIX = 'gameRoom:';
const SOCKET_KEY_PREFIX = 'socketRoom:';
const DISCONNECT_DEADLINES_KEY = 'disconnectDeadlines';
const ROOM_SAFETY_TTL_SECONDS = 3600; // 1 hour safety TTL to prevent leaked keys
const GRACE_PERIOD_MS = 30000; // 30-second disconnect grace period

function normalizeRoomCode(roomCode) {
  return String(roomCode || '').trim().toUpperCase();
}

function roomKey(roomCode) {
  return `${ROOM_KEY_PREFIX}${normalizeRoomCode(roomCode)}`;
}

function socketKey(socketId) {
  return `${SOCKET_KEY_PREFIX}${socketId}`;
}

const JOIN_ROOM_LUA = `
local roomJson = redis.call('GET', KEYS[1])
if not roomJson then
  return cjson.encode({ ok = false, reason = 'ROOM_NOT_FOUND' })
end

local room = cjson.decode(roomJson)
if room.status == 'abandoned' or room.status == 'cancelled' then
  return cjson.encode({ ok = false, reason = 'ROOM_CLOSED', status = room.status })
end

local userId = ARGV[1]
local username = ARGV[2]
local socketId = ARGV[3]
local nowIso = ARGV[4]
local ttl = tonumber(ARGV[5])

local players = room.players or {}
local targetIndex = nil

for i, p in ipairs(players) do
  if p.userId == userId then
    targetIndex = i
    break
  end
end

if not targetIndex then
  for i, p in ipairs(players) do
    if p.isCreator == false and (p.userId == nil or p.userId == cjson.null or p.userId == '') then
      targetIndex = i
      break
    end
  end
end

if not targetIndex then
  return cjson.encode({ ok = false, reason = 'ROOM_FULL' })
end

local existing = players[targetIndex]
local oldSocketId = existing.socketId
if oldSocketId and oldSocketId ~= cjson.null and oldSocketId ~= '' and oldSocketId ~= socketId then
  redis.call('DEL', '${SOCKET_KEY_PREFIX}' .. oldSocketId)
end

existing.userId = userId
existing.username = username
existing.socketId = socketId
existing.ready = existing.ready or false
if existing.isCreator == nil then
  existing.isCreator = false
end
existing.connected = true
existing.disconnectToken = cjson.null
existing.disconnectedAt = cjson.null
players[targetIndex] = existing

room.players = players
room.version = (tonumber(room.version) or 1) + 1
room.updatedAt = nowIso

redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ttl)
redis.call('SET', KEYS[2], room.roomCode, 'EX', ttl)

return cjson.encode({ ok = true, room = room })
`;

const PLAYER_READY_LUA = `
local roomJson = redis.call('GET', KEYS[1])
if not roomJson then
  return cjson.encode({ ok = false, reason = 'ROOM_NOT_FOUND' })
end

local room = cjson.decode(roomJson)
if room.status == 'abandoned' or room.status == 'cancelled' then
  return cjson.encode({ ok = false, reason = 'ROOM_CLOSED', status = room.status })
end

local userId = ARGV[1]
local socketId = ARGV[2]
local nowIso = ARGV[3]
local ttl = tonumber(ARGV[4])

local players = room.players or {}
local playerIndex = nil

for i, p in ipairs(players) do
  if p.userId == userId then
    playerIndex = i
    break
  end
end

if not playerIndex then
  return cjson.encode({ ok = false, reason = 'NOT_A_MEMBER' })
end

local p = players[playerIndex]
if not socketId or socketId == '' or p.socketId ~= socketId then
  return cjson.encode({ ok = false, reason = 'SOCKET_NOT_CURRENT' })
end

p.ready = true
p.connected = true
p.disconnectToken = cjson.null
p.disconnectedAt = cjson.null
players[playerIndex] = p

local allReady = (#players >= 2)
for _, pl in ipairs(players) do
  if not pl.ready then
    allReady = false
    break
  end
end

if allReady then
  room.status = 'active'
end

local betAmount = tonumber(room.betAmount) or 0
local shouldDeduct = false
if allReady and betAmount > 0 and not room.deductionsProcessed then
  room.deductionsProcessed = true
  shouldDeduct = true
end

room.players = players
room.version = (tonumber(room.version) or 1) + 1
room.updatedAt = nowIso

redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ttl)

return cjson.encode({
  ok = true,
  room = room,
  playerIndex = playerIndex - 1,
  allPlayersReady = allReady,
  shouldDeduct = shouldDeduct
})
`;

const MARK_DISCONNECTED_LUA = `
local roomJson = redis.call('GET', KEYS[1])
if not roomJson then
  return cjson.encode({ ok = false, reason = 'ROOM_NOT_FOUND' })
end

local room = cjson.decode(roomJson)
if room.status == 'abandoned' or room.status == 'cancelled' then
  return cjson.encode({ ok = false, reason = 'ROOM_CLOSED', status = room.status })
end

local socketId = ARGV[1]
local disconnectToken = ARGV[2]
local nowIso = ARGV[3]
local ttl = tonumber(ARGV[4])
local reconnectDeadlineMs = tonumber(ARGV[5])
local reconnectDeadlineIso = ARGV[6]

local players = room.players or {}
local targetIndex = nil

for i, p in ipairs(players) do
  if p.socketId == socketId then
    targetIndex = i
    break
  end
end

if not targetIndex then
  return cjson.encode({ ok = false, reason = 'SOCKET_NOT_CURRENT' })
end

local p = players[targetIndex]
local oldToken = p.disconnectToken
if oldToken and oldToken ~= cjson.null and oldToken ~= '' then
  redis.call('ZREM', KEYS[3], room.roomCode .. ':' .. socketId .. ':' .. oldToken)
end

p.connected = false
p.disconnected = true
p.disconnectToken = disconnectToken
p.disconnectedAt = nowIso
p.reconnectDeadline = reconnectDeadlineIso
p.reconnectDeadlineMs = reconnectDeadlineMs
players[targetIndex] = p

room.players = players
room.version = (tonumber(room.version) or 1) + 1
room.updatedAt = nowIso

local member = room.roomCode .. ':' .. socketId .. ':' .. disconnectToken
redis.call('DEL', KEYS[2])
redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ttl)
redis.call('ZADD', KEYS[3], reconnectDeadlineMs, member)

return cjson.encode({
  ok = true,
  room = room,
  player = p,
  deadlineMember = member
})
`;

const REBIND_PLAYER_SOCKET_LUA = `
local roomJson = redis.call('GET', KEYS[1])
if not roomJson then
  return cjson.encode({ ok = false, reason = 'ROOM_NOT_FOUND' })
end

local room = cjson.decode(roomJson)
if room.status == 'abandoned' or room.status == 'cancelled' then
  return cjson.encode({ ok = false, reason = 'ROOM_CLOSED', status = room.status })
end

local userId = ARGV[1]
local newSocketId = ARGV[2]
local nowIso = ARGV[3]
local ttl = tonumber(ARGV[4])
local nowMs = tonumber(ARGV[5])

local players = room.players or {}
local targetIndex = nil

for i, p in ipairs(players) do
  if p.userId == userId then
    targetIndex = i
    break
  end
end

if not targetIndex then
  return cjson.encode({ ok = false, reason = 'NOT_A_MEMBER' })
end

local p = players[targetIndex]
local deadlineMs = tonumber(p.reconnectDeadlineMs)
if p.connected == false and deadlineMs and nowMs >= deadlineMs then
  return cjson.encode({
    ok = false,
    reason = 'GRACE_PERIOD_EXPIRED',
    reconnectDeadlineMs = deadlineMs
  })
end

local oldSocketId = p.socketId
local oldToken = p.disconnectToken
if oldSocketId and oldSocketId ~= cjson.null and oldSocketId ~= '' then
  if oldSocketId ~= newSocketId then
    redis.call('DEL', '${SOCKET_KEY_PREFIX}' .. oldSocketId)
  end
  if oldToken and oldToken ~= cjson.null and oldToken ~= '' then
    redis.call('ZREM', KEYS[3], room.roomCode .. ':' .. oldSocketId .. ':' .. oldToken)
  end
end

p.socketId = newSocketId
p.connected = true
p.disconnected = false
p.disconnectToken = cjson.null
p.disconnectedAt = cjson.null
p.reconnectDeadline = cjson.null
p.reconnectDeadlineMs = cjson.null
players[targetIndex] = p

room.players = players
room.version = (tonumber(room.version) or 1) + 1
room.updatedAt = nowIso

redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ttl)
redis.call('SET', KEYS[2], room.roomCode, 'EX', ttl)

return cjson.encode({
  ok = true,
  room = room,
  oldSocketId = oldSocketId,
  player = p
})
`;

const EXPIRE_DISCONNECT_LUA = `
local roomJson = redis.call('GET', KEYS[1])
if not roomJson then
  redis.call('ZREM', KEYS[2], ARGV[5])
  return cjson.encode({ expired = false, reason = 'ROOM_NOT_FOUND' })
end

local room = cjson.decode(roomJson)
if room.status == 'abandoned' or room.status == 'cancelled' then
  redis.call('ZREM', KEYS[2], ARGV[5])
  return cjson.encode({ expired = false, reason = 'ALREADY_CLOSED', status = room.status })
end

local oldSocketId = ARGV[1]
local disconnectToken = ARGV[2]
local nowIso = ARGV[3]
local ttl = tonumber(ARGV[4])
local deadlineMember = ARGV[5]
local nowMs = tonumber(ARGV[6])

local players = room.players or {}
local targetIndex = nil

for i, p in ipairs(players) do
  if p.socketId == oldSocketId and p.disconnectToken == disconnectToken and p.connected == false then
    targetIndex = i
    break
  end
end

if not targetIndex then
  redis.call('ZREM', KEYS[2], deadlineMember)
  return cjson.encode({ expired = false, reason = 'PLAYER_RECOVERED_OR_MISMATCH' })
end

local p = players[targetIndex]
local deadlineMs = tonumber(p.reconnectDeadlineMs) or 0
if nowMs < deadlineMs then
  return cjson.encode({ expired = false, reason = 'DEADLINE_NOT_REACHED', reconnectDeadlineMs = deadlineMs })
end

room.status = 'abandoned'
room.abandonedAt = nowIso
room.abandonedReason = 'disconnect_grace_expired'
room.version = (tonumber(room.version) or 1) + 1
room.updatedAt = nowIso

for _, pl in ipairs(players) do
  if pl.socketId and pl.socketId ~= cjson.null and pl.socketId ~= '' then
    local skey = '${SOCKET_KEY_PREFIX}' .. pl.socketId
    local boundRoom = redis.call('GET', skey)
    if boundRoom == room.roomCode then
      redis.call('DEL', skey)
    end
  end
end

redis.call('ZREM', KEYS[2], deadlineMember)
redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ttl)

return cjson.encode({
  expired = true,
  room = room,
  player = p
})
`;

async function getRoom(redisClient, roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) return null;
  const raw = await redisClient.get(roomKey(code));
  return raw ? JSON.parse(raw) : null;
}

async function saveNewRoom(redisClient, roomData, ttlSeconds = ROOM_SAFETY_TTL_SECONDS) {
  const code = normalizeRoomCode(roomData.roomCode);
  const nowIso = new Date().toISOString();
  const room = {
    ...roomData,
    roomCode: code,
    version: roomData.version || 1,
    deductionsProcessed: Boolean(roomData.deductionsProcessed),
    createdAt: roomData.createdAt || nowIso,
    updatedAt: nowIso,
    players: (roomData.players || []).map((p) => ({
      ...p,
      ready: Boolean(p.ready),
      connected: p.connected !== undefined ? Boolean(p.connected) : Boolean(p.socketId),
      disconnectToken: p.disconnectToken || null,
      disconnectedAt: p.disconnectedAt || null
    }))
  };

  await redisClient.set(roomKey(code), JSON.stringify(room), { EX: ttlSeconds });

  for (const player of room.players) {
    if (player.socketId) {
      await redisClient.set(socketKey(player.socketId), code, { EX: ttlSeconds });
    }
  }

  return room;
}

async function deleteRoom(redisClient, roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) return;
  const room = await getRoom(redisClient, code);
  if (room && Array.isArray(room.players)) {
    for (const player of room.players) {
      if (player.socketId) {
        await redisClient.del(socketKey(player.socketId));
      }
    }
  }
  await redisClient.del(roomKey(code));
}

async function getRoomCodeBySocket(redisClient, socketId) {
  if (!socketId) return null;
  return await redisClient.get(socketKey(socketId));
}

async function setSocketRoom(redisClient, socketId, roomCode, ttlSeconds = ROOM_SAFETY_TTL_SECONDS) {
  if (!socketId || !roomCode) return;
  await redisClient.set(socketKey(socketId), normalizeRoomCode(roomCode), { EX: ttlSeconds });
}

async function deleteSocketRoom(redisClient, socketId) {
  if (!socketId) return;
  await redisClient.del(socketKey(socketId));
}

async function joinRoomAtomic(redisClient, roomCode, { userId, username, socketId }, ttlSeconds = ROOM_SAFETY_TTL_SECONDS) {
  const code = normalizeRoomCode(roomCode);
  const raw = await redisClient.eval(JOIN_ROOM_LUA, {
    keys: [roomKey(code), socketKey(socketId)],
    arguments: [String(userId), String(username || 'User'), String(socketId), new Date().toISOString(), String(ttlSeconds)]
  });
  return JSON.parse(raw);
}

async function markPlayerReadyAndClaimDeductions(redisClient, roomCode, { userId, socketId }, ttlSeconds = ROOM_SAFETY_TTL_SECONDS) {
  const code = normalizeRoomCode(roomCode);
  const raw = await redisClient.eval(PLAYER_READY_LUA, {
    keys: [roomKey(code)],
    arguments: [String(userId), String(socketId || ''), new Date().toISOString(), String(ttlSeconds)]
  });
  return JSON.parse(raw);
}

async function markPlayerDisconnected(
  redisClient,
  roomCode,
  { socketId, disconnectToken, gracePeriodMs = GRACE_PERIOD_MS, nowMs = Date.now() },
  ttlSeconds = ROOM_SAFETY_TTL_SECONDS
) {
  const code = normalizeRoomCode(roomCode);
  const nowIso = new Date(nowMs).toISOString();
  const reconnectDeadlineMs = nowMs + gracePeriodMs;
  const reconnectDeadlineIso = new Date(reconnectDeadlineMs).toISOString();
  const raw = await redisClient.eval(MARK_DISCONNECTED_LUA, {
    keys: [roomKey(code), socketKey(socketId), DISCONNECT_DEADLINES_KEY],
    arguments: [
      String(socketId),
      String(disconnectToken),
      nowIso,
      String(ttlSeconds),
      String(reconnectDeadlineMs),
      reconnectDeadlineIso
    ]
  });
  return JSON.parse(raw);
}

async function rebindPlayerSocket(
  redisClient,
  roomCode,
  { userId, newSocketId, nowMs = Date.now() },
  ttlSeconds = ROOM_SAFETY_TTL_SECONDS
) {
  const code = normalizeRoomCode(roomCode);
  const raw = await redisClient.eval(REBIND_PLAYER_SOCKET_LUA, {
    keys: [roomKey(code), socketKey(newSocketId), DISCONNECT_DEADLINES_KEY],
    arguments: [
      String(userId),
      String(newSocketId),
      new Date(nowMs).toISOString(),
      String(ttlSeconds),
      String(nowMs)
    ]
  });
  return JSON.parse(raw);
}

async function expireDisconnectIfStillPending(
  redisClient,
  roomCode,
  { oldSocketId, disconnectToken, nowMs = Date.now() },
  ttlSeconds = ROOM_SAFETY_TTL_SECONDS
) {
  const code = normalizeRoomCode(roomCode);
  const member = `${code}:${oldSocketId}:${disconnectToken}`;
  const raw = await redisClient.eval(EXPIRE_DISCONNECT_LUA, {
    keys: [roomKey(code), DISCONNECT_DEADLINES_KEY],
    arguments: [
      String(oldSocketId),
      String(disconnectToken),
      new Date(nowMs).toISOString(),
      String(ttlSeconds),
      member,
      String(nowMs)
    ]
  });
  return JSON.parse(raw);
}

async function getDueDisconnectExpiries(redisClient, nowMs = Date.now()) {
  const members = await redisClient.zRangeByScore(DISCONNECT_DEADLINES_KEY, 0, nowMs);
  return members.map((member) => {
    const [roomCode, oldSocketId, ...tokenParts] = member.split(':');
    return {
      member,
      roomCode,
      oldSocketId,
      disconnectToken: tokenParts.join(':')
    };
  });
}

module.exports = {
  ROOM_KEY_PREFIX,
  SOCKET_KEY_PREFIX,
  DISCONNECT_DEADLINES_KEY,
  ROOM_SAFETY_TTL_SECONDS,
  GRACE_PERIOD_MS,
  normalizeRoomCode,
  roomKey,
  socketKey,
  getRoom,
  saveNewRoom,
  deleteRoom,
  getRoomCodeBySocket,
  setSocketRoom,
  deleteSocketRoom,
  joinRoomAtomic,
  markPlayerReadyAndClaimDeductions,
  markPlayerDisconnected,
  rebindPlayerSocket,
  expireDisconnectIfStillPending,
  getDueDisconnectExpiries
};

