import { describe, expect, it } from 'vitest';
import { micros } from '../../src/engine/kernel/units.ts';
import { LAST_SEED } from '../../src/engine/search/hunt.ts';
import type { Failure } from '../../src/engine/search/hunt.ts';
import {
  endSaid,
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
const said = (
  more: Partial<HuntDone>,
  { from = 0x5e21_0a7c, bug = null, messages = false }: Partial<Parameters<typeof endSaid>[1]> = {},
) => endSaid(done(more), { from, bug, messages });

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
    expect(progressSaid(at, 200)).toBe('0 seeds tried');
    expect(progressSaid({ ...at, tried: 1 }, 200)).toBe('1 seed tried');
    expect(progressSaid({ ...at, tried: 1_204 }, 400_000)).toBe('1,204 seeds tried, 3.0 a second');
    expect(progressSaid({ ...at, tried: 312 }, 10_000)).toBe('312 seeds tried, 31 a second');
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
      `Seed 5E21-0A7C fails with no fault by 3.20 s: ${ANSWERS.sentence}`,
    );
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

  it('points to the aimed run for a bug random faults rarely reach, and only for those', () => {
    const aimed =
      'Random faults rarely reach this one. Choose it under "Planted bug" to load a run aimed at it.';
    for (const bug of ['count-old-terms', 'forget-the-vote', 'trust-the-clock'] as const) {
      expect(said({ tried: 2_000 }, { bug })).toBe(`No failure in 2,000 seeds. ${aimed}`);
    }
    expect(said({ tried: 2_000 }, { bug: 'read-from-memory' })).toBe('No failure in 2,000 seeds.');
    expect(said({ outcome: 'cancelled', tried: 9 }, { bug: 'forget-the-vote' })).not.toContain(
      aimed,
    );
  });

  it('says where a cancelled hunt stopped, and that its last seed fails when it was shrinking', () => {
    expect(said({ outcome: 'cancelled', tried: 1_204 })).toBe('Cancelled after 1,204 seeds.');
    expect(said({ outcome: 'cancelled', tried: 1 })).toBe('Cancelled after 1 seed.');
    expect(said({ outcome: 'cancelled', tried: 0 })).toBe('Cancelled after 0 seeds.');
    expect(said({ outcome: 'cancelled', tried: 2, faults: 9, failure: RULE })).toBe(
      'Cancelled after 2 seeds. The last one, 5E21-0A7D, fails.',
    );
  });
});
