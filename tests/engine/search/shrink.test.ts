import { describe, expect, it } from 'vitest';
import { chaosSchedule } from '../../../src/engine/kernel/chaos.ts';
import { MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { CHAOS, ENGINE_VERSION, SERVERS } from '../../../src/engine/run.ts';
import type { PlantedBug, RunDescription } from '../../../src/engine/run.ts';
import { failureOf } from '../../../src/engine/search/hunt.ts';
import type { Failure } from '../../../src/engine/search/hunt.ts';
import { createShrink } from '../../../src/engine/search/shrink.ts';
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

/** The latest of the times a sentence names, "2.324101 s", in microseconds. */
function lastTimeIn(sentence: string): number {
  const times = [...sentence.matchAll(/(\d+)\.(\d{6}) s/g)].map(
    ([, whole, fraction]) => Number(whole) * 1_000_000 + Number(fraction),
  );
  return Math.max(...times);
}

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
      failsBy: failure.kind === 'rule' ? failure.at : -1,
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

  it('keeps a run the checker refuses refused, and it fails by the last answer it names', () => {
    const description = chaosSeed(CHECKER.bug, CHECKER.seed);
    const failure = failing(description);
    expect(failure.kind).toBe('not-linearizable');
    if (failure.kind !== 'not-linearizable') {
      throw new Error('the checker refuses it');
    }
    expect(createShrink(description, failure, 0).best().failsBy).toBe(lastTimeIn(failure.sentence));
    const best = shrunk(description, failure, 2);
    expect(best.faults).toBeLessThanOrEqual(
      chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS)).length,
    );
    expect(best.failure.kind).toBe('not-linearizable');
    if (best.failure.kind !== 'not-linearizable') {
      throw new Error('the checker refuses it');
    }
    expect(best.failsBy).toBe(lastTimeIn(best.failure.sentence));
    expect(failureOf(best.description)).toEqual(best.failure);
  });
});
