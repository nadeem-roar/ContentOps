import { describe, expect, it } from 'vitest';
import { COLOMBO, SYDNEY, addBusinessDays, addDays, daysBetween, todayIn, zonedTimeToIso } from './dates';

describe('todayIn', () => {
  it('is already tomorrow in Sydney while it is still today in UTC', () => {
    // 22:30 UTC on 21 Oct is 09:30 on 22 Oct in Sydney (AEDT, +11).
    const now = new Date('2026-10-21T22:30:00Z');
    expect(todayIn(SYDNEY, now)).toBe('2026-10-22');
    expect(todayIn('UTC', now)).toBe('2026-10-21');
  });

  it('handles Colombo (+5:30)', () => {
    expect(todayIn(COLOMBO, new Date('2026-10-25T19:00:00Z'))).toBe('2026-10-26');
  });
});

describe('zonedTimeToIso', () => {
  it('reads a wall-clock time as Sydney time, either side of daylight saving', () => {
    // AEDT (+11) in November, AEST (+10) in June.
    expect(zonedTimeToIso('2026-11-05T09:00', SYDNEY)).toBe('2026-11-04T22:00:00.000Z');
    expect(zonedTimeToIso('2026-06-05T09:00', SYDNEY)).toBe('2026-06-04T23:00:00.000Z');
  });
});

describe('addBusinessDays', () => {
  it('skips the weekend going forward', () => {
    // Friday + 1 business day = Monday.
    expect(addBusinessDays('2026-10-23', 1)).toBe('2026-10-26');
  });

  it('skips the weekend going backward', () => {
    // Monday - 1 business day = Friday.
    expect(addBusinessDays('2026-10-26', -1)).toBe('2026-10-23');
  });

  it('is a no-op for zero', () => {
    expect(addBusinessDays('2026-10-24', 0)).toBe('2026-10-24');
  });
});

describe('addDays / daysBetween', () => {
  it('crosses month ends and a DST change without drifting', () => {
    // Sydney moves to AEDT on 4 Oct 2026; pure date maths must not notice.
    expect(addDays('2026-09-30', 7)).toBe('2026-10-07');
    expect(daysBetween('2026-10-01', '2026-10-08')).toBe(7);
    expect(daysBetween('2026-10-08', '2026-10-01')).toBe(-7);
  });
});
