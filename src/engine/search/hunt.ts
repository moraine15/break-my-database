import { assert } from '../assert.ts';
import type { Shape } from '../check/explain.ts';
import type { InvariantName, Violation } from '../check/invariants.ts';
import { MAX_EVENTS } from '../kernel/sim.ts';
import type { Micros } from '../kernel/units.ts';
import { createRun, ENGINE_VERSION } from '../run.ts';
import type { Chaos, PlantedBug, Run, RunDescription } from '../run.ts';

// The hunt: run seed after seed without a trace until one fails. Two step objects, so a tool or a
// worker decides how much one call does and can stop between any two calls: a trial is one run,
// advanced a number of events at a time and then judged; a hunt is a trial for each seed.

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

function brokenRule({ invariant, at, detail }: Violation): Failure {
  return { kind: 'rule', invariant, at, detail };
}

/**
 * How a finished run failed, or undefined. A broken rule comes first: it is what went wrong inside,
 * and it is seen as it happens. A history the checker cannot decide within its budget is no failure.
 */
export function failureIn(run: Run): Failure | undefined {
  const { violations, linearizable, explanation } = run.verdict();
  const [first] = violations;
  if (first !== undefined) {
    return brokenRule(first);
  }
  if (linearizable.kind !== 'violation') {
    return undefined;
  }
  assert(explanation !== null, 'a violation of linearizability comes with its explanation');
  const { shape, sentence, at } = explanation;
  return { kind: 'not-linearizable', shape, sentence, at };
}

/** One run of the search, a slice at a time. */
export interface Trial {
  /**
   * Steps at most this many events and says how many it stepped; once the run has ended, a call
   * steps nothing and judges it. A broken rule ends the trial at once: it is what `failureIn`
   * reports first and nothing later changes it, so the rest of the run and the checker are not
   * needed. A number below 1 steps nothing.
   */
  advance(events: number): number;
  /** Judged, or a rule broke. */
  readonly done: () => boolean;
  /** How the run failed; undefined until `done`, and for a run that failed nothing. */
  readonly failure: () => Failure | undefined;
  /** It failed nothing, but the checker could not decide its history within its budget. */
  readonly undecided: () => boolean;
}

/** A trial of this description, which must be one that was checked. */
export function createTrial(description: RunDescription): Trial {
  const run = createRun(description, { trace: false });
  let failure: Failure | undefined;
  let undecided = false;
  let done = false;

  /** The checker over the whole history: it cannot be divided, so it has a call of its own. */
  function judge(): void {
    failure = failureIn(run);
    undecided = failure === undefined && run.verdict().linearizable.kind === 'undecided';
    done = true;
  }

  return {
    advance(events) {
      if (done) {
        return 0;
      }
      if (run.finished()) {
        judge();
        return 0;
      }
      const most = Math.min(events, MAX_EVENTS);
      let stepped = 0;
      // At most MAX_EVENTS turns.
      while (stepped < most && run.step()) {
        stepped += 1;
        const [first] = run.violations();
        if (first !== undefined) {
          failure = brokenRule(first);
          done = true;
          break;
        }
      }
      return stepped;
    },
    done: () => done,
    failure: () => failure,
    undecided: () => undecided,
  };
}

/**
 * The most calls of `advance(MAX_EVENTS)` that take a new trial to its end: the run's events, a
 * step that finds the run's time over, and the judging.
 */
export const WHOLE_TRIAL = 3;

/**
 * Runs a description without a trace until it breaks a rule or ends, and says how it failed, or
 * undefined.
 */
export function failureOf(description: RunDescription): Failure | undefined {
  const trial = createTrial(description);
  for (let turn = 0; turn < WHOLE_TRIAL && !trial.done(); turn += 1) {
    trial.advance(MAX_EVENTS);
  }
  assert(trial.done(), 'a trial ends after its run');
  return trial.failure();
}

export interface Hunt {
  /** Runs one more seed, or the rest of the one under way. */
  next(): void;
  /** One call of a trial's `advance`, on the seed under way or the next one: never on two. */
  advance(events: number): number;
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
 * Seeds `from`, `from + 1`, ... (the low half; the high half is 0), `seeds` of them at most, and
 * none past the last seed. A budget that is not a whole number, or a first seed that is no seed,
 * leaves nothing to try.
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

  // The seed under way, or null between two.
  let current: { readonly description: RunDescription; readonly trial: Trial } | null = null;

  const done = (): boolean => found !== undefined || tried >= budget;

  function begin(): { readonly description: RunDescription; readonly trial: Trial } {
    const description: RunDescription = {
      engineVersion: ENGINE_VERSION,
      plantedBug,
      chaos: { ...chaos },
      seed: { high: 0, low: from + tried },
      interventions: [],
    };
    return { description, trial: createTrial(description) };
  }

  function advance(events: number): number {
    if (done()) {
      return 0;
    }
    current ??= begin();
    const { description, trial } = current;
    const stepped = trial.advance(events);
    if (trial.done()) {
      current = null;
      tried += 1;
      const failure = trial.failure();
      if (failure !== undefined) {
        found = { description, failure };
      } else if (trial.undecided()) {
        undecided += 1;
      }
    }
    return stepped;
  }

  return {
    next() {
      const before = tried;
      for (let turn = 0; turn < WHOLE_TRIAL && tried === before && !done(); turn += 1) {
        advance(MAX_EVENTS);
      }
    },
    advance,
    tried: () => tried,
    undecided: () => undecided,
    found: () => found,
    done,
  };
}
