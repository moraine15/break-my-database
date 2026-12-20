import { describe, expect, it } from 'vitest';
import { CALM, CHAOS, ENGINE_VERSION } from '../../../src/engine/run.ts';
import type { RunDescription } from '../../../src/engine/run.ts';
import { createHunt, failureOf } from '../../../src/engine/search/hunt.ts';

const seedOne = (chaos: RunDescription['chaos']): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos,
  seed: { high: 0, low: 1 },
  interventions: [],
});

describe('the hunt for a failing seed', { timeout: 20_000 }, () => {
  it('finds no failure in seed 0-1 of the correct database, calm or with chaos', () => {
    expect(failureOf(seedOne(CALM))).toBeUndefined();
    expect(failureOf(seedOne(CHAOS))).toBeUndefined();
  });

  it('finds a seed that breaks a rule with "vote-for-anyone", and the seed fails so again alone', () => {
    const hunt = createHunt({ plantedBug: 'vote-for-anyone', chaos: CHAOS, from: 1, seeds: 5 });
    for (let turn = 0; turn < 5 && !hunt.done(); turn += 1) {
      hunt.next();
    }
    expect(hunt.done()).toBe(true);
    const found = hunt.found();
    if (found === undefined) {
      throw new Error('no failure in 5 seeds with "vote-for-anyone"');
    }
    expect(hunt.tried()).toBe(found.description.seed.low);
    expect(found.description).toEqual({
      engineVersion: ENGINE_VERSION,
      plantedBug: 'vote-for-anyone',
      chaos: CHAOS,
      seed: { high: 0, low: found.description.seed.low },
      interventions: [],
    });
    expect(found.failure.kind).toBe('rule');
    expect(failureOf(found.description)).toEqual(found.failure);
  });

  it('is done after its budget of seeds with nothing found in the correct database', () => {
    const hunt = createHunt({ plantedBug: null, chaos: CHAOS, from: 1, seeds: 3 });
    expect(hunt.done()).toBe(false);
    hunt.next();
    hunt.next();
    expect(hunt.done()).toBe(false);
    hunt.next();
    expect(hunt.done()).toBe(true);
    expect(hunt.tried()).toBe(3);
    expect(hunt.found()).toBeUndefined();
    // Every history of the three was decided within the checker's budget.
    expect(hunt.undecided()).toBe(0);
    // A step after the end runs nothing.
    hunt.next();
    expect(hunt.tried()).toBe(3);
  });

  it('is done at once with a budget of no seeds, or of seeds past the last one', () => {
    expect(createHunt({ plantedBug: null, chaos: CHAOS, from: 1, seeds: 0 }).done()).toBe(true);
    const past = createHunt({ plantedBug: null, chaos: CALM, from: 0x1_0000_0000, seeds: 2 });
    expect(past.done()).toBe(true);
    past.next();
    expect(past.tried()).toBe(0);
  });
});
