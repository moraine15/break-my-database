import { describe, expect, it } from 'vitest';
import { micros } from '../../src/engine/kernel/units.ts';
import { LAST_SEED } from '../../src/engine/search/hunt.ts';
import type { Failure } from '../../src/engine/search/hunt.ts';
import {
  aimedRunOffered,
  endSaid,
  firstFailsSaid,
  HUNT_SEEDS,
  huntMessage,
  progressSaid,
  seedsPerSecond,
} from '../../src/lab/hunt.ts';
import type { HuntDone } from '../../src/lab/hunt.ts';

const RULE: Failure = {
  kind: 'rule',
  invariant: 'leader-completeness',
  at: micros(940_321),
  detail: 'n2 leads term 2 without the committed entry at position 106',
};
const ANSWERS: Failure = {
  kind: 'not-linearizable',
  shape: 'stale-read',
  sentence:
    "c2 read x = 21 at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
  at: micros(3_204_500),
};
/** The checker's sentence as the page prints it. */
const ANSWERS_SAID =
  'c2 read x\u00a0=\u00a021 at 3.204500\u00a0s, after c1’s write of x\u00a0=\u00a037 had been acknowledged at 3.101200\u00a0s.';
const RULE_SAID =
  'n2 leads term 2 without the committed entry at position 106, which breaks the rule “leader completeness”.';

const done = (more: Partial<HuntDone>): HuntDone => ({
  kind: 'hunt-done',
  outcome: 'nothing',
  tried: 1,
  undecided: 0,
  faults: null,
  failure: null,
  ...more,
});
/** What a hunt from this seed says at its end. */
const said = (more: Partial<HuntDone>, context: Partial<Parameters<typeof endSaid>[1]> = {}) =>
  endSaid(done(more), {
    from: 0x5e21_0a7c,
    bug: null,
    messages: false,
    knownLoaded: null,
    foundLoaded: false,
    ...context,
  });

describe('what the hunt panel sends', () => {
  it('asks for 2,000 seeds with the bug chosen, from a seed made of 31 random bits', () => {
    expect(HUNT_SEEDS).toBe(2_000);
    expect(huntMessage('apply-twice', 14)).toEqual({
      kind: 'hunt',
      plantedBug: 'apply-twice',
      from: 7,
      seeds: 2_000,
    });
    expect(huntMessage(null, 0).from).toBe(0);
    expect(huntMessage(null, 0x8000_0000).from).toBe(0x4000_0000);
  });

  it('leaves room for all its seeds, whatever the random number', () => {
    const { from, seeds } = huntMessage(null, 0xffff_ffff);
    expect(from).toBe(0x7fff_ffff);
    expect(from + seeds - 1).toBeLessThanOrEqual(LAST_SEED);
  });
});

describe('the rate', () => {
  it('is known once a second has passed and a seed was tried', () => {
    expect(seedsPerSecond(5, 999)).toBeNull();
    expect(seedsPerSecond(0, 4_000)).toBeNull();
    expect(seedsPerSecond(5, 1_000)).toBe(5);
    expect(seedsPerSecond(7, 2_000)).toBe(3.5);
  });
});

describe('what the panel says while it works', () => {
  const at = { phase: 'hunting', tried: 0, faults: null } as const;

  it('counts the seeds, with the rate once it is known', () => {
    expect(progressSaid(at, 200)).toBe('0 of 2,000 seeds tried');
    expect(progressSaid({ ...at, tried: 1 }, 200)).toBe('1 of 2,000 seeds tried');
    expect(progressSaid({ ...at, tried: 1_204 }, 400_000)).toBe(
      '1,204 of 2,000 seeds tried, 3.0 a second',
    );
    expect(progressSaid({ ...at, tried: 312 }, 10_000)).toBe(
      '312 of 2,000 seeds tried, 31 a second',
    );
  });

  it('counts the faults left while it shrinks', () => {
    const shrinking = { phase: 'shrinking', tried: 3 } as const;
    expect(progressSaid({ ...shrinking, faults: 12 }, 9_000)).toBe('Shrinking: 12 faults left');
    expect(progressSaid({ ...shrinking, faults: 1 }, 9_000)).toBe('Shrinking: 1 fault left');
    expect(progressSaid({ ...shrinking, faults: 0 }, 9_000)).toBe('Shrinking: no fault left');
  });
});

describe('what the panel says at the end', () => {
  it('names the seed, its faults, its time and what broke', () => {
    expect(said({ outcome: 'found', faults: 2, failure: RULE })).toBe(
      `Seed 5E21-0A7C fails with 2 faults by 0.94 s: ${RULE_SAID}`,
    );
    // The seed that failed is the last one tried.
    expect(said({ outcome: 'found', tried: 4, faults: 1, failure: RULE })).toBe(
      `Seed 5E21-0A7F fails with 1 fault by 0.94 s: ${RULE_SAID}`,
    );
    // The checker's sentence ends itself.
    expect(said({ outcome: 'found', faults: 0, failure: ANSWERS })).toBe(
      `Seed 5E21-0A7C fails with no fault by 3.20 s: ${ANSWERS_SAID}`,
    );
  });

  it('says where the run stops first, when its sentence names a later failure', () => {
    expect(firstFailsSaid(ANSWERS, micros(2_999_999))).toBe('It first fails at 2.99 s.');
    // At the failure the sentence names there is nothing to add.
    expect(firstFailsSaid(ANSWERS, ANSWERS.at)).toBeNull();
    expect(firstFailsSaid(ANSWERS, micros(3_200_001))).toBeNull();
    expect(firstFailsSaid(RULE, micros(940_321))).toBeNull();
  });

  it('says so when the smallest run still loses and repeats messages', () => {
    expect(said({ outcome: 'found', faults: 1, failure: RULE }, { messages: true })).toBe(
      `Seed 5E21-0A7C fails with 1 fault by 0.94 s, on a network that loses, repeats and delays messages: ${RULE_SAID}`,
    );
  });

  it('says how many seeds failed nothing, and how many histories were not decided', () => {
    expect(said({ tried: 2_000 })).toBe('No failure in 2,000 seeds.');
    expect(said({ tried: 1 })).toBe('No failure in 1 seed.');
    expect(said({ tried: 2_000, undecided: 3 })).toBe(
      'No failure in 2,000 seeds. The checker could not decide 3 of their histories within its budget.',
    );
  });

  it('offers the aimed run for a bug random faults rarely reach, or says it is the one loaded', () => {
    const rarely = 'No failure in 2,000 seeds. Random faults rarely reach this bug';
    for (const bug of ['count-old-terms', 'forget-the-vote', 'trust-the-clock'] as const) {
      const nothing = done({ tried: 2_000 });
      expect(said(nothing, { bug })).toBe(`${rarely}.`);
      expect(aimedRunOffered(nothing, bug, null)).toBe(true);
      // Another bug's known run is not aimed at this one.
      expect(aimedRunOffered(nothing, bug, 'apply-twice')).toBe(true);
      expect(said(nothing, { bug, knownLoaded: bug })).toBe(
        `${rarely}, and the run loaded now is aimed at it.`,
      );
      expect(aimedRunOffered(nothing, bug, bug)).toBe(false);
      for (const outcome of ['cancelled', 'found'] as const) {
        expect(aimedRunOffered(done({ outcome }), bug, null)).toBe(false);
      }
    }
    for (const bug of ['read-from-memory', null] as const) {
      expect(said({ tried: 2_000 }, { bug })).toBe('No failure in 2,000 seeds.');
      expect(aimedRunOffered(done({ tried: 2_000 }), bug, null)).toBe(false);
    }
    expect(said({ outcome: 'cancelled', tried: 9 }, { bug: 'forget-the-vote' })).toBe(
      'Cancelled after 9 seeds.',
    );
  });

  it('says that the run an earlier hunt found is still the one loaded', () => {
    const still = 'The failing run found before is still loaded.';
    expect(said({ outcome: 'cancelled', tried: 9 }, { foundLoaded: true })).toBe(
      `Cancelled after 9 seeds. ${still}`,
    );
    expect(said({ tried: 2_000 }, { foundLoaded: true })).toBe(
      `No failure in 2,000 seeds. ${still}`,
    );
    // A new find takes its place.
    expect(
      said({ outcome: 'found', faults: 2, failure: RULE }, { foundLoaded: true }),
    ).not.toContain(still);
  });

  it('says where a cancelled hunt stopped, and that its last seed fails when it was shrinking', () => {
    expect(said({ outcome: 'cancelled', tried: 1_204 })).toBe('Cancelled after 1,204 seeds.');
    expect(said({ outcome: 'cancelled', tried: 1 })).toBe('Cancelled after 1 seed.');
    expect(said({ outcome: 'cancelled', tried: 0 }, { from: 0 })).toBe('Cancelled after 0 seeds.');
    expect(said({ outcome: 'cancelled', tried: 2, faults: 9, failure: RULE })).toBe(
      'Cancelled after 2 seeds. The last one, 5E21-0A7D, fails.',
    );
  });
});
