import { assert } from '../assert.ts';
import type { Shape } from '../check/explain.ts';
import type { InvariantName } from '../check/invariants.ts';
import { MAX_RUN_MICROS } from '../kernel/sim.ts';
import { micros } from '../kernel/units.ts';
import type { Micros } from '../kernel/units.ts';
import { createRun, ENGINE_VERSION } from '../run.ts';
import type { Chaos, PlantedBug, Run, RunDescription } from '../run.ts';

// The hunt: run seed after seed, each to its end without a trace, until one fails. A step object,
// so a tool or a worker decides how many seeds to run at a time and can stop between any two.

/**
 * Why a run failed: the first internal rule it broke, or the checker's violation. `at` is when it
 * is seen: the rule's report, or the latest answer the explanation names.
 */
export type Failure =
  | {
      readonly kind: 'rule';
      readonly invariant: InvariantName;
      readonly at: Micros;
      readonly detail: string;
    }
  | {
      readonly kind: 'not-linearizable';
      readonly shape: Shape;
      readonly sentence: string;
      readonly at: Micros;
    };

/** The last seed: a seed's low half is an unsigned 32-bit number, and the hunt keeps the high half 0. */
export const LAST_SEED = 0xffff_ffff;

/**
 * How a finished run failed, or undefined. A broken rule comes first: it is what went wrong inside,
 * and it is seen as it happens. A history the checker cannot decide within its budget is no failure.
 */
export function failureIn(run: Run): Failure | undefined {
  const { violations, linearizable, explanation } = run.verdict();
  const [first] = violations;
  if (first !== undefined) {
    return { kind: 'rule', invariant: first.invariant, at: first.at, detail: first.detail };
  }
  if (linearizable.kind !== 'violation') {
    return undefined;
  }
  assert(explanation !== null, 'a violation of linearizability comes with its explanation');
  const { shape, sentence, at } = explanation;
  return { kind: 'not-linearizable', shape, sentence, at };
}

/** Runs a description to its end without a trace and says how it failed, or undefined. */
export function failureOf(description: RunDescription): Failure | undefined {
  const run = createRun(description, { trace: false });
  run.runUntil(micros(MAX_RUN_MICROS));
  return failureIn(run);
}

export interface Hunt {
  /** Runs one more seed. */
  next(): void;
  readonly tried: () => number;
  /** Seeds that failed nothing but whose history the checker could not decide within its budget. */
  readonly undecided: () => number;
  readonly found: () =>
    { readonly description: RunDescription; readonly failure: Failure } | undefined;
  /** Found one, or the budget of seeds is used up. */
  readonly done: () => boolean;
}

/** Whether `value` is a whole number from `low` to `high`. */
function between(value: number, low: number, high: number): boolean {
  return Number.isSafeInteger(value) && value >= low && value <= high;
}

/**
 * Seeds `from`, `from + 1`, ... (the low half; the high half is 0), `seeds` of them at most, and none
 * past the last seed. A budget that is not a whole number, or a first seed that is no seed, leaves
 * nothing to try.
 */
export function createHunt(options: {
  readonly plantedBug: PlantedBug | null;
  readonly chaos: Chaos;
  readonly from: number;
  readonly seeds: number;
}): Hunt {
  const { plantedBug, from } = options;
  const chaos: Chaos = { messages: options.chaos.messages, schedule: options.chaos.schedule };
  const budget =
    between(from, 0, LAST_SEED) && between(options.seeds, 0, Number.MAX_SAFE_INTEGER)
      ? Math.min(options.seeds, LAST_SEED - from + 1)
      : 0;
  let tried = 0;
  let undecided = 0;
  let found: { readonly description: RunDescription; readonly failure: Failure } | undefined;

  const done = (): boolean => found !== undefined || tried >= budget;

  return {
    next() {
      if (done()) {
        return;
      }
      const description: RunDescription = {
        engineVersion: ENGINE_VERSION,
        plantedBug,
        chaos: { ...chaos },
        seed: { high: 0, low: from + tried },
        interventions: [],
      };
      const run = createRun(description, { trace: false });
      run.runUntil(micros(MAX_RUN_MICROS));
      const failure = failureIn(run);
      tried += 1;
      if (failure !== undefined) {
        found = { description, failure };
      } else if (run.verdict().linearizable.kind === 'undecided') {
        undecided += 1;
      }
    },
    tried: () => tried,
    undecided: () => undecided,
    found: () => found,
    done,
  };
}
