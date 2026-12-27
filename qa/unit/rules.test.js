import { createRequire } from 'module';
import { RULES as UI_RULES } from '../../src/config/site.js';
const require = createRequire(import.meta.url);
const { resultState, PRIZE_MULTIPLIER, UNDECIDED, NEEDS_DECISION, STATES } = require('../../server/lib/results.cjs');
const { REFERRAL_RATE } = require('../../server/lib/referrals.cjs');
const { storagePath, isOwnPath, BUCKETS } = require('../../server/lib/storage.cjs');
const { normalizeRoomCode } = require('../../server/lib/redisRooms.cjs');
const { queueKey, userKey, QUEUE_TTL_SECONDS } = require('../../server/lib/matchmakingQueue.cjs');

const players = (...reports) => reports.map((report, i) => ({ userId: `u${i}`, report }));

describe('settlement state machine (resultState)', () => {
  test.each([
    [['won', 'won'], 'disputed'], [['won', 'lost'], 'agreed'], [['won', null], 'one_report'],
    [['lost', 'lost'], 'both_lost'], [['lost', null], 'one_lost'], [[null, null], 'waiting'],
  ])('reports %p -> %s', (reports, expected) => expect(resultState({ status: 'active' }, players(...reports))).toBe(expected));
  test('settled games ignore reports', () => {
    expect(resultState({ status: 'completed' }, players('won', 'won'))).toBe('paid');
    expect(resultState({ status: 'refunded' }, players(null, null))).toBe('refunded');
  });
  test('no players at all is "waiting"', () => expect(resultState({ status: 'active' }, [])).toBe('waiting'));
  test('every state has a label and decision states are labelled', () => NEEDS_DECISION.forEach((s) => expect(STATES[s]).toBeTruthy()));
  test('legacy abandoned/pending games can still be settled', () => expect(UNDECIDED).toEqual(expect.arrayContaining(['active', 'abandoned', 'pending'])));
});

describe('business rules consistency', () => {
  test('prize is 2× entry; UI copy and server agree', () => { expect(PRIZE_MULTIPLIER).toBe(2); expect(UI_RULES.prizeMultiplier).toBe(PRIZE_MULTIPLIER); });
  test('referral rate is 2% and floor() gives no reward below ₹50 win', () => {
    expect(REFERRAL_RATE).toBe(0.02);
    expect(Math.floor(49 * REFERRAL_RATE)).toBe(0);
    expect(Math.floor(50 * REFERRAL_RATE)).toBe(1);
    expect(Math.floor(200 * REFERRAL_RATE)).toBe(4);
  });
  test('withdrawal limits are ordered sensibly', () => { expect(UI_RULES.minWithdrawal).toBeGreaterThanOrEqual(UI_RULES.minDeposit); expect(UI_RULES.kycRequiredAbove).toBeGreaterThan(UI_RULES.minBattle); });
});

describe('storage path helpers', () => {
  test('extracts path from a full public URL and strips query', () =>
    expect(storagePath('kyc-documents', 'https://x.supabase.co/storage/v1/object/public/kyc-documents/u1/a%20b.png?t=1')).toBe('u1/a b.png'));
  test('URL from another bucket / empty / non-string yields null', () => {
    expect(storagePath('kyc-documents', 'https://x/other-bucket/u1/a.png')).toBeNull();
    expect(storagePath('kyc-documents', '')).toBeNull();
    expect(storagePath('kyc-documents', 42)).toBeNull();
  });
  test('bare paths lose leading slashes', () => expect(storagePath(BUCKETS.kyc, '//u1/a.png')).toBe('u1/a.png'));
  test('isOwnPath only allows the user\'s own folder and blocks traversal', () => {
    expect(isOwnPath('u1', 'u1/a.png')).toBe(true);
    expect(isOwnPath('u1', 'u2/a.png')).toBe(false);
    expect(isOwnPath('u1', 'u1/../u2/a.png')).toBe(false);
    expect(isOwnPath('u1', 'u1/' + 'a'.repeat(300))).toBe(false);
    expect(isOwnPath('u1', null)).toBe(false);
  });
});

describe('room code + queue keys', () => {
  test('normalizeRoomCode trims, uppercases and tolerates null', () => {
    expect(normalizeRoomCode('  ab12cd ')).toBe('AB12CD');
    expect(normalizeRoomCode(null)).toBe('');
  });
  test('queue keys are namespaced per stake and per user', () => {
    expect(queueKey(100)).toBe('mmQueue:100');
    expect(userKey('u1')).toBe('mmUser:u1');
    expect(queueKey(50)).not.toBe(queueKey(100));
  });
  test('queue entries expire after 15 minutes', () => expect(QUEUE_TTL_SECONDS).toBe(900));
});
