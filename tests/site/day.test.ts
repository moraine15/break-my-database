import { describe, expect, it } from 'vitest';
import { dayOf, written } from '../../src/content/day.ts';

describe('a day as the pages write it', () => {
  it('is the day in words', () => {
    expect(written('2026-12-30')).toBe('30\u00a0December 2026');
    expect(written('2027-01-02')).toBe('2\u00a0January 2027');
  });

  it('is the day of a moment in the moment’s own zone, not in the machine’s or in UTC', () => {
    // 22 December in UTC, and 22 December in UTC again.
    expect(dayOf('2026-12-23T00:30:00+07:00')).toBe('2026-12-23');
    expect(dayOf('2026-12-21T23:30:00-05:00')).toBe('2026-12-21');
  });

  it('is refused for a moment without a zone', () => {
    for (const moment of ['2026-12-23', '2026-12-23T12:00:00', '2026-12-23T12:00:00Z ', '']) {
      expect(() => dayOf(moment), moment).toThrow('is no moment with its zone');
    }
  });
});
