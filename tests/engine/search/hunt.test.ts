import { describe, expect, it } from 'vitest';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../../src/engine/run.ts';
import type { PlantedBug, RunDescription } from '../../../src/engine/run.ts';
import { createHunt, createTrial, failureIn, failureOf } from '../../../src/engine/search/hunt.ts';
import type { Failure, Trial } from '../../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../../src/engine/search/known.ts';

const seedOne = (chaos: RunDescription['chaos']): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos,
  seed: { high: 0, low: 1 },
  interventions: [],
});

const chaosSeed = (plantedBug: PlantedBug | null, low: number): RunDescription => ({
  ...seedOne(CHAOS),
  plantedBug,
  seed: { high: 0, low },
});

/** The reference: the whole run to its end, and only then how it failed. */
function atTheEnd(description: RunDescription): {
  readonly failure: Failure | undefined;
  readonly events: number;
} {
  const run = createRun(description, { trace: false });
  run.runUntil(micros(MAX_RUN_MICROS));
  return { failure: failureIn(run), events: run.events() };
}

/** Advances in slices until the trial is done: how many events each call stepped. */
function sliced(trial: Trial, events: number): number[] {
  const calls: number[] = [];
  // A call a slice, one that finds the run's time over, and one that judges.
  for (let call = 0; call < Math.ceil(MAX_EVENTS / events) + 2 && !trial.done(); call += 1) {
    calls.push(trial.advance(events));
  }
  expect(trial.done()).toBe(true);
  return calls;
}

const total = (calls: readonly number[]): number => calls.reduce((sum, call) => sum + call, 0);

describe('one run of the search, a slice at a time', { timeout: 60_000 }, () => {
  it.each([
    // Breaks a rule within a few dozen events.
    { name: 'breaks a rule soon', description: KNOWN_RUNS['forget-the-vote'].description, by: 1 },
    { name: 'breaks a rule soon', description: KNOWN_RUNS['forget-the-vote'].description, by: 7 },
    { name: 'breaks a rule', description: chaosSeed('vote-for-anyone', 1), by: 7 },
    { name: 'breaks a rule', description: chaosSeed('vote-for-anyone', 1), by: 500 },
    { name: 'breaks a rule', description: chaosSeed('vote-for-anyone', 1), by: 2_000 },
  ])('gives the failure of a run that $name in slices of $by, at once', ({ description, by }) => {
    const reference = atTheEnd(description);
    expect(reference.failure?.kind).toBe('rule');
    const trial = createTrial(description);
    const calls = sliced(trial, by);
    expect(trial.failure()).toEqual(reference.failure);
    expect(trial.undecided()).toBe(false);
    expect(Math.max(...calls)).toBeLessThanOrEqual(by);
    // Nothing after the broken rule is run, and no call only judges.
    expect(total(calls)).toBeLessThan(reference.events);
    expect(calls.at(-1)).toBeGreaterThan(0);
  });

  it.each([
    { name: 'the checker refuses', description: chaosSeed('read-from-memory', 1) },
    { name: 'fails nothing', description: chaosSeed(null, 1) },
    { name: 'fails nothing, calm', description: seedOne(CALM) },
  ])('gives the same for a run that $name, in slices of 7, 500 and 2,000', ({ description }) => {
    const reference = atTheEnd(description);
    for (const by of [7, 500, 2_000]) {
      const trial = createTrial(description);
      const calls = sliced(trial, by);
      expect(trial.failure()).toEqual(reference.failure);
      expect(trial.undecided()).toBe(false);
      expect(Math.max(...calls)).toBeLessThanOrEqual(by);
      expect(total(calls)).toBe(reference.events);
      // The judging has a call of its own.
      expect(calls.at(-1)).toBe(0);
    }
  });

  it('steps nothing for a number of events that is none, and nothing once it is done', () => {
    const trial = createTrial(KNOWN_RUNS['forget-the-vote'].description);
    for (const events of [0, -5, Number.NaN]) {
      expect(trial.advance(events)).toBe(0);
    }
    expect(trial.done()).toBe(false);
    expect(trial.failure()).toBeUndefined();
    expect(trial.advance(Number.POSITIVE_INFINITY)).toBeGreaterThan(0);
    expect(trial.done()).toBe(true);
    const failure = trial.failure();
    expect(trial.advance(2_000)).toBe(0);
    expect(trial.failure()).toEqual(failure);
  });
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

  it.each([
    { bug: 'vote-for-anyone', from: 1, seeds: 5 },
    // Seeds 3 and on: the first of them the checker does not catch.
    { bug: 'read-from-memory', from: 3, seeds: 2 },
    { bug: null, from: 1, seeds: 2 },
  ] as const)(
    'advanced a slice at a time finds what a seed at a time finds: $bug from $from',
    ({ bug, from, seeds }) => {
      const options = { plantedBug: bug, chaos: CHAOS, from, seeds };
      const whole = createHunt(options);
      for (let turn = 0; turn < seeds && !whole.done(); turn += 1) {
        whole.next();
      }
      for (const by of [500, 2_000]) {
        const hunt = createHunt(options);
        let tried = 0;
        for (let call = 0; call < seeds * (MAX_EVENTS / by + 2) && !hunt.done(); call += 1) {
          expect(hunt.advance(by)).toBeLessThanOrEqual(by);
          // One call works on one seed only.
          expect(hunt.tried() - tried).toBeLessThanOrEqual(1);
          tried = hunt.tried();
        }
        expect(hunt.done()).toBe(true);
        expect(hunt.found()).toEqual(whole.found());
        expect(hunt.tried()).toBe(whole.tried());
        expect(hunt.undecided()).toBe(whole.undecided());
        expect(hunt.advance(by)).toBe(0);
      }
    },
  );

  it('finishes the seed it is in with next', () => {
    const hunt = createHunt({ plantedBug: null, chaos: CHAOS, from: 1, seeds: 2 });
    hunt.advance(500);
    expect(hunt.tried()).toBe(0);
    hunt.next();
    expect(hunt.tried()).toBe(1);
    expect(hunt.done()).toBe(false);
  });
});
