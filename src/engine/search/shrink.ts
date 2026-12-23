import { assert, unreachable } from '../assert.ts';
import { chaosSchedule } from '../kernel/chaos.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../kernel/sim.ts';
import { micros } from '../kernel/units.ts';
import type { Micros } from '../kernel/units.ts';
import { checkDescription, SERVERS, withSchedule } from '../run.ts';
import type { RunDescription } from '../run.ts';
import { createTrial, WHOLE_TRIAL } from './hunt.ts';
import type { Failure, Trial } from './hunt.ts';

// Cuts a failing run down to the fewest faults it finds that still fail the same way: the same
// rule broken, or not linearizable with the same shape of explanation, so the smaller run tells
// the same story (its time and the values in its sentence may differ). That is not always the
// fewest there are: delta debugging ends when no single fault can be left out. The seed never
// changes. First the chaos schedule is switched off and its faults are listed in the
// description: the run is the same (tests/engine/run-chaos.test.ts holds that), and now each
// fault can be left out on its own. Then the faults after the time it fails by are left out.
// Then delta debugging: the list without one chunk of faults, the chunk halving down to one fault,
// a smaller list kept whenever it still fails the same way, until no single fault can be left
// out. Last, the run without message chaos. Every candidate is one run without a trace (a trial,
// hunt.ts), and a step object runs one at a time, whole or a slice at a time.

export interface Shrunk {
  /** Schedule off, the faults that are still needed listed. */
  readonly description: RunDescription;
  readonly failure: Failure;
  readonly faults: number;
  /** The time of the rule's report, or of the last answer the explanation names. */
  readonly failsBy: Micros;
  /** How many runs the shrinking took. */
  readonly runs: number;
}

export interface Shrink {
  /** One more run, or the rest of the one under way. */
  next(): void;
  /** One call of a trial's `advance`, on the run under way or the next one: never on two. */
  advance(events: number): number;
  /** The smallest failing description so far. */
  readonly best: () => Shrunk;
  /** Nothing more to try, or the budget of runs is used up. */
  readonly done: () => boolean;
}

/**
 * Whether a smaller run fails the same way: the same rule broken, or not linearizable with the
 * same shape of explanation. Its time and the sentence's values may differ.
 */
export function sameFailure(was: Failure, now: Failure): boolean {
  if (was.kind === 'rule') {
    return now.kind === 'rule' && now.invariant === was.invariant;
  }
  return now.kind === 'not-linearizable' && now.shape === was.shape;
}

/** The time a failure is seen by: the rule's report, or the latest answer the sentence names. */
export function failsBy(failure: Failure): Micros {
  return failure.at;
}

/**
 * The description with its chaos schedule off and the schedule's faults listed with its own, in
 * the order a run puts them (`withSchedule` in src/engine/run.ts).
 */
function listed(description: RunDescription): RunDescription {
  const { chaos, seed, interventions } = description;
  if (!chaos.schedule) {
    return description;
  }
  return {
    ...description,
    chaos: { messages: chaos.messages, schedule: false },
    interventions: withSchedule(
      chaosSchedule(seed, SERVERS, micros(MAX_RUN_MICROS)),
      interventions,
    ),
  };
}

/** Where the shrinking is: what it tries next. */
type Stage =
  | { readonly kind: 'late' }
  /** The list without the chunk of `size` faults from `start`; `left` says whether this pass left one out. */
  | {
      readonly kind: 'chunks';
      readonly size: number;
      readonly start: number;
      readonly left: boolean;
    }
  | { readonly kind: 'messages' }
  | { readonly kind: 'finished' };

/** Half of `count`, rounded up: the first chunk, and each smaller one. */
function half(count: number): number {
  return Math.ceil(count / 2);
}

/** `description` must fail; `sameFailure` decides whether a smaller run fails the same way. */
export function createShrink(
  description: RunDescription,
  failure: Failure,
  budget: number,
): Shrink {
  assert(
    checkDescription(description).ok,
    'a run to shrink comes from a description that was checked',
  );
  const most = Number.isSafeInteger(budget) && budget > 0 ? budget : 0;
  const start = listed(description);
  let best: Omit<Shrunk, 'runs'> = {
    description: start,
    failure,
    faults: start.interventions.length,
    failsBy: failsBy(failure),
  };
  let runs = 0;
  let stage: Stage = { kind: 'late' };

  /** The faults after the stage's change, or undefined when the stage has nothing to try. */
  function candidate(at: Stage): RunDescription | undefined {
    const { interventions, chaos } = best.description;
    switch (at.kind) {
      case 'late': {
        // A fault at the very instant of the failure runs ahead of it (faults come first at an
        // instant) and is almost always needed: only the faults after it are left out.
        const early = interventions.filter((intervention) => intervention.at <= best.failsBy);
        return early.length < interventions.length
          ? { ...best.description, interventions: early }
          : undefined;
      }
      case 'chunks':
        return at.start < interventions.length
          ? {
              ...best.description,
              interventions: [
                ...interventions.slice(0, at.start),
                ...interventions.slice(at.start + at.size),
              ],
            }
          : undefined;
      case 'messages':
        return chaos.messages
          ? { ...best.description, chaos: { messages: false, schedule: false } }
          : undefined;
      case 'finished':
        return undefined;
      default:
        return unreachable(at);
    }
  }

  /** The stage after `at`, which has nothing more to try; no run is needed to know it. */
  function after(at: Stage): Stage {
    const count = best.description.interventions.length;
    switch (at.kind) {
      case 'late':
        return count === 0
          ? { kind: 'messages' }
          : { kind: 'chunks', size: half(count), start: 0, left: false };
      case 'chunks':
        if (count === 0) {
          return { kind: 'messages' };
        }
        if (at.size > 1) {
          // No chunk larger than half of what is left.
          return {
            kind: 'chunks',
            size: Math.min(half(at.size), half(count)),
            start: 0,
            left: false,
          };
        }
        // Single faults: another pass if this one left one out, until none can go.
        return at.left ? { kind: 'chunks', size: 1, start: 0, left: false } : { kind: 'messages' };
      case 'messages':
      case 'finished':
        return { kind: 'finished' };
      default:
        return unreachable(at);
    }
  }

  /** The stage after a run of its candidate, which failed the same way (`kept`) or not. */
  function afterRun(at: Stage, kept: boolean): Stage {
    if (at.kind === 'chunks') {
      // A chunk left out: the next one has moved into its place.
      return kept
        ? { kind: 'chunks', size: at.size, start: at.start, left: true }
        : { kind: 'chunks', size: at.size, start: at.start + at.size, left: at.left };
    }
    return after(at);
  }

  /**
   * Moves past the stages with nothing to try, to the next candidate or the end. A stage that
   * `after` gives has a candidate unless the list is empty or message chaos is off, so this takes
   * four turns at most; the bound is far above that.
   */
  function settle(): void {
    for (let turn = 0; turn < 32 && stage.kind !== 'finished'; turn += 1) {
      if (candidate(stage) !== undefined) {
        return;
      }
      stage = after(stage);
    }
  }

  settle();
  const done = (): boolean => runs >= most || stage.kind === 'finished';

  // The candidate under way, or null between two.
  let current: { readonly tried: RunDescription; readonly trial: Trial } | null = null;

  function advance(events: number): number {
    if (done()) {
      return 0;
    }
    if (current === null) {
      const tried = candidate(stage);
      assert(tried !== undefined, 'a stage that is not the last has a candidate');
      current = { tried, trial: createTrial(tried) };
    }
    const { tried, trial } = current;
    const stepped = trial.advance(events);
    if (trial.done()) {
      current = null;
      runs += 1;
      const now = trial.failure();
      const kept = now !== undefined && sameFailure(best.failure, now);
      if (kept) {
        best = {
          description: tried,
          failure: now,
          faults: tried.interventions.length,
          failsBy: failsBy(now),
        };
      }
      stage = afterRun(stage, kept);
      settle();
    }
    return stepped;
  }

  return {
    next() {
      const before = runs;
      for (let turn = 0; turn < WHOLE_TRIAL && runs === before && !done(); turn += 1) {
        advance(MAX_EVENTS);
      }
    },
    advance,
    best: () => ({ ...best, runs }),
    done,
  };
}
