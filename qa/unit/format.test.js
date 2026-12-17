import { rupees, rupeesCompact, avatarColor, initial, timeAgo, dayLabel } from '../../src/lib/format.js';

describe('format.rupees', () => {
  test('formats with Indian digit grouping', () => expect(rupees(1250000)).toBe('₹12,50,000'));
  test('drops decimals by default, keeps them with {decimals:true}', () => {
    expect(rupees(1250)).toBe('₹1,250');
    expect(rupees(1250, { decimals: true })).toBe('₹1,250.00');
  });
  test('treats null, undefined and garbage as zero', () => {
    expect(rupees(null)).toBe('₹0');
    expect(rupees(undefined)).toBe('₹0');
    expect(rupees('abc')).toBe('₹0');
  });
  test('accepts numeric strings and rounds to 2 places', () => expect(rupees('99.999')).toBe('₹100'));
});

describe('format.rupeesCompact boundaries', () => {
  test.each([[999, '₹999'], [1000, '₹1k'], [1500, '₹1.5k'], [99999, '₹100k'], [100000, '₹1L'], [10000000, '₹1Cr']])(
    '%p -> %p', (input, out) => expect(rupeesCompact(input)).toBe(out));
  test('non-numeric input is zero', () => expect(rupeesCompact('x')).toBe('₹0'));
});

describe('format.avatarColor / initial', () => {
  test('is deterministic and one of c0..c3', () => {
    expect(avatarColor('asha')).toBe(avatarColor('asha'));
    expect(avatarColor('asha')).toMatch(/^c[0-3]$/);
  });
  test('empty name does not throw', () => expect(avatarColor()).toBe('c0'));
  test('initial uppercases first char, trims, falls back to ?', () => {
    expect(initial('  ravi')).toBe('R');
    expect(initial('')).toBe('?');
    expect(initial('   ')).toBe('?');
  });
});

describe('format.timeAgo / dayLabel', () => {
  const realNow = Date.now;
  beforeAll(() => { Date.now = () => new Date('2026-12-18T12:00:00+05:30').getTime(); });
  afterAll(() => { Date.now = realNow; });
  test('buckets seconds, minutes, hours, days', () => {
    const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
    expect(timeAgo(ago(30))).toBe('just now');
    expect(timeAgo(ago(120))).toBe('2m ago');
    expect(timeAgo(ago(7200))).toBe('2h ago');
    expect(timeAgo(ago(172800))).toBe('2d ago');
  });
  test('future timestamps clamp to "just now"; empty is ""', () => {
    expect(timeAgo(new Date(Date.now() + 99999).toISOString())).toBe('just now');
    expect(timeAgo(null)).toBe('');
  });
  test('dayLabel returns Today for current time', () => expect(dayLabel(new Date(Date.now()))).toBe('Today'));
});
