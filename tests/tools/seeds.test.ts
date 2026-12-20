import { describe, expect, it } from 'vitest';
import { seedText } from '../../src/engine/record/print.ts';
import {
  CALM,
  CHAOS,
  checkDescription,
  ENGINE_VERSION,
  PLANTED_BUGS,
} from '../../src/engine/run.ts';
import {
  describeSeed,
  fingerprintText,
  LAST_SEED,
  noFailureIn,
  parseBug,
  parseSeed,
  seedInBothForms,
} from '../../tools/seeds.ts';

describe('what the tools share about seeds', () => {
  it('reads a seed as a plain whole number', () => {
    expect(parseSeed('0')).toBe(0);
    expect(parseSeed('1')).toBe(1);
    expect(parseSeed('2621507554')).toBe(2_621_507_554);
    expect(parseSeed('4294967295')).toBe(LAST_SEED);
  });

  it('reads a seed in the form the site prints, in either letter case', () => {
    expect(parseSeed('9C41-07E2')).toBe(0x9c4107e2);
    expect(parseSeed('9c41-07e2')).toBe(0x9c4107e2);
    expect(parseSeed('0000-0001')).toBe(1);
    expect(parseSeed('FFFF-FFFF')).toBe(LAST_SEED);
    expect(parseSeed(seedText({ high: 0, low: 74 }))).toBe(74);
  });

  it.each([
    undefined,
    '',
    '-1',
    '01',
    '1.5',
    '1e3',
    '0x10',
    ' 1',
    '4294967296',
    '9C41-07E',
    '9C41_07E2',
    '9C4107E2',
    '9C41-07E2-0000',
    '0000-0001-0000-0002',
    'GC41-07E2',
  ])('reads nothing from %j', (text) => {
    expect(parseSeed(text)).toBeUndefined();
  });

  it('reads a planted bug by its name, and nothing else', () => {
    for (const name of PLANTED_BUGS) {
      expect(parseBug(name)).toBe(name);
    }
    for (const text of [undefined, '', 'Read-From-Memory', 'read-from-memory ', 'none']) {
      expect(parseBug(text)).toBeUndefined();
    }
  });

  it('prints a seed in both forms', () => {
    expect(seedInBothForms(2_621_507_554)).toBe('2621507554 (9C41-07E2)');
    expect(seedInBothForms(1)).toBe('1 (0000-0001)');
  });

  it('prints a fingerprint as eight hex digits', () => {
    expect(fingerprintText(0x583dea73)).toBe('583dea73');
    expect(fingerprintText(0x2a)).toBe('0000002a');
  });

  it('describes seed n as the low half, with no fault from outside', () => {
    const description = describeSeed(7, CHAOS, null);
    expect(description).toEqual({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: 7 },
      interventions: [],
    });
    expect(checkDescription(description)).toEqual({ ok: true });
    expect(describeSeed(7, CALM, 'apply-twice')).toMatchObject({
      chaos: CALM,
      plantedBug: 'apply-twice',
    });
  });

  it('says how many seeds a search found nothing in, and how many of them were not decided', () => {
    expect(noFailureIn(2, 0)).toBe('no failure in 2 seeds');
    expect(noFailureIn(1_000, 3)).toBe(
      "no failure in 1000 seeds (3 not decided within the checker's budget)",
    );
  });
});
