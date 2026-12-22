import { describe, expect, it } from 'vitest';
import { chaosSchedule } from '../../../src/engine/kernel/chaos.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { CHAOS, ENGINE_VERSION, SERVERS } from '../../../src/engine/run.ts';
import type { PlantedBug, RunDescription } from '../../../src/engine/run.ts';
import { failureOf } from '../../../src/engine/search/hunt.ts';
import type { Failure } from '../../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../../src/engine/search/known.ts';
import { createShrink, sameFailure } from '../../../src/engine/search/shrink.ts';
import type { Shrunk } from '../../../src/engine/search/shrink.ts';

// Two seeds the hunt found (src/engine/search/known.ts): one breaks a rule, and the checker refuses
// the other's history.
const RULE = { bug: 'vote-for-anyone', seed: 1 } as const;
const CHECKER = { bug: 'read-from-memory', seed: 1 } as const;

function chaosSeed(bug: PlantedBug, low: number): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug: bug,
    chaos: CHAOS,
    seed: { high: 0, low },
    interventions: [],
  };
}

function failing(description: RunDescription): Failure {
  const failure = failureOf(description);
  if (failure === undefined) {
    throw new Error(`seed ${String(description.seed.low)} does not fail`);
  }
  return failure;
}

/** Shrinks to the end of the budget. */
function shrunk(description: RunDescription, failure: Failure, budget: number): Shrunk {
  const shrink = createShrink(description, failure, budget);
  for (let turn = 0; turn < budget && !shrink.done(); turn += 1) {
    shrink.next();
  }
  expect(shrink.done()).toBe(true);
  return shrink.best();
}

describe('the same failure', () => {
  const stale = {
    kind: 'not-linearizable',
    shape: 'stale-read',
    sentence:
      "c2 read x = 21 at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
    at: micros(3_204_500),
  } as const;

  it('is a checker failure with the same shape, whatever its time and values', () => {
    const later = {
      ...stale,
      sentence:
        "c3 read y = 5 at 9.000000 s, after c4's write of y = 6 had been acknowledged at 8.000000 s.",
      at: micros(9_000_000),
    };
    expect(sameFailure(stale, later)).toBe(true);
  });

  it('is not a checker failure with another shape', () => {
    const unexplained = {
      kind: 'not-linearizable',
      shape: 'unexplained',
      sentence: "No order of the operations on x explains c2's read of x = 21 at 3.204500 s.",
      at: micros(3_204_500),
    } as const;
    expect(sameFailure(stale, unexplained)).toBe(false);
  });
});

// Each test is a handful of whole runs: a few seconds alone, longer beside the other files.
describe('shrinking a failing run', { timeout: 60_000 }, () => {
  it('with a budget of no runs, gives the run with its schedule listed and nothing dropped', () => {
    const description = chaosSeed(RULE.bug, RULE.seed);
    const failure = failing(description);
    const shrink = createShrink(description, failure, 0);
    expect(shrink.done()).toBe(true);
    const schedule = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS));
    expect(shrink.best()).toEqual({
      description: {
        ...description,
        chaos: { messages: true, schedule: false },
        interventions: schedule,
      },
      failure,
      faults: schedule.length,
      failsBy: failure.at,
      runs: 0,
    });
    shrink.next();
    expect(shrink.best().runs).toBe(0);
  });

  it('cuts a run that breaks a rule to one with fewer faults that breaks the same rule', () => {
    const description = chaosSeed(RULE.bug, RULE.seed);
    const failure = failing(description);
    const best = shrunk(description, failure, 3);
    expect(best.description.chaos.schedule).toBe(false);
    expect(best.runs).toBe(3);
    expect(best.faults).toBe(best.description.interventions.length);
    const schedule = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS));
    expect(best.faults).toBeLessThan(schedule.length);
    expect(best.failure.kind).toBe('rule');
    if (best.failure.kind !== 'rule' || failure.kind !== 'rule') {
      throw new Error('a rule is broken');
    }
    expect(best.failure.invariant).toBe(failure.invariant);
    expect(best.failsBy).toBe(best.failure.at);
    // The description alone gives the same failure.
    expect(failureOf(best.description)).toEqual(best.failure);
  });

  it('keeps a run the checker refuses refused with the same shape, and it fails by the last answer it names', () => {
    const description = chaosSeed(CHECKER.bug, CHECKER.seed);
    const failure = failing(description);
    expect(failure.kind).toBe('not-linearizable');
    if (failure.kind !== 'not-linearizable') {
      throw new Error('the checker refuses it');
    }
    expect(createShrink(description, failure, 0).best().failsBy).toBe(failure.at);
    const best = shrunk(description, failure, 2);
    expect(best.faults).toBeLessThanOrEqual(
      chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS)).length,
    );
    expect(best.failure.kind).toBe('not-linearizable');
    if (best.failure.kind !== 'not-linearizable') {
      throw new Error('the checker refuses it');
    }
    expect(best.failure.shape).toBe(failure.shape);
    expect(best.failsBy).toBe(best.failure.at);
    expect(failureOf(best.description)).toEqual(best.failure);
  });

  it.each([
    { ...RULE, budget: 12 },
    { ...CHECKER, budget: 3 },
  ])(
    'advanced a slice at a time gives what a run at a time gives: $bug seed $seed',
    ({ bug, seed, budget }) => {
      const description = chaosSeed(bug, seed);
      const failure = failing(description);
      const whole = shrunk(description, failure, budget);
      for (const by of [500, 2_000]) {
        const shrink = createShrink(description, failure, budget);
        let runs = 0;
        for (let call = 0; call < budget * (MAX_EVENTS / by + 2) && !shrink.done(); call += 1) {
          expect(shrink.advance(by)).toBeLessThanOrEqual(by);
          // One call works on one candidate only.
          expect(shrink.best().runs - runs).toBeLessThanOrEqual(1);
          ({ runs } = shrink.best());
        }
        expect(shrink.done()).toBe(true);
        expect(shrink.best()).toEqual(whole);
        expect(shrink.advance(by)).toBe(0);
      }
    },
  );

  // The two hunted runs of src/engine/search/known.ts that shrink in the fewest runs, shrunk to the
  // end with the hunt tool's default budget: each gives the run written there.
  it.each([
    { bug: 'vote-for-anyone', seed: 1 },
    { bug: 'answer-before-saving', seed: 2 },
  ] as const)(
    'shrinks $bug seed $seed to its end: the run known.ts holds, with no fault to spare',
    ({ bug, seed }) => {
      const description = chaosSeed(bug, seed);
      const best = shrunk(description, failing(description), 300);
      expect(best.description).toEqual(KNOWN_RUNS[bug].description);
      // Without any one of its faults the run no longer fails the same way.
      const { interventions } = best.description;
      for (const [left, { at }] of interventions.entries()) {
        const now = failureOf({
          ...best.description,
          interventions: interventions.filter((_, kept) => kept !== left),
        });
        expect(
          now !== undefined && sameFailure(best.failure, now),
          `without the fault at ${String(at)}`,
        ).toBe(false);
      }
    },
  );
});
