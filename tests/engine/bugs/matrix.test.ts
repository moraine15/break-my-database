import { describe, expect, it } from 'vitest';
import { CHAOS, PLANTED_BUGS } from '../../../src/engine/run.ts';
import type { PlantedBug } from '../../../src/engine/run.ts';
import { failureOf } from '../../../src/engine/search/hunt.ts';
import type { Failure } from '../../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../../src/engine/search/known.ts';
import type { KnownFailure } from '../../../src/engine/search/known.ts';
import { sameFailure } from '../../../src/engine/search/shrink.ts';

// Each planted bug is caught: its known run (src/engine/search/known.ts) fails as written there,
// from the description alone, and runs clean without the bug. The hunt over many seeds is the hunt
// tool's and the nightly fuzz's; here each run is one run.

/** The bugs that break a rule inside the servers; the other three show only in what clients heard. */
const INSIDE: readonly PlantedBug[] = [
  'vote-for-anyone',
  'count-old-terms',
  'forget-the-vote',
  'answer-before-saving',
  'keep-the-wrong-tail',
];

const BUGS = [...PLANTED_BUGS];
const HUNTED = BUGS.filter((bug) => KNOWN_RUNS[bug].found.by === 'hunt');

/** The failure as known.ts writes it down. */
function written(failure: Failure | undefined): KnownFailure | undefined {
  if (failure === undefined) {
    return undefined;
  }
  return failure.kind === 'rule'
    ? { kind: 'rule', invariant: failure.invariant }
    : { kind: 'not-linearizable', shape: failure.shape };
}

// Each test is one or two whole runs: about a second each alone, longer beside the other files.
describe('the matrix of planted bugs', { timeout: 60_000 }, () => {
  it('knows one run for each of the eight bugs, and each makes its own mistake', () => {
    expect(Object.keys(KNOWN_RUNS).sort()).toEqual([...PLANTED_BUGS].sort());
    for (const bug of BUGS) {
      expect(KNOWN_RUNS[bug].description.plantedBug, bug).toBe(bug);
    }
  });

  it('has the five bugs inside the servers break a rule, and the other three only the checker see', () => {
    for (const bug of BUGS) {
      expect(KNOWN_RUNS[bug].fails.kind, bug).toBe(
        INSIDE.includes(bug) ? 'rule' : 'not-linearizable',
      );
    }
  });

  it('keeps the runs the hunt found shrunk: the schedule listed, and found within 5,000 seeds from 1', () => {
    expect(HUNTED).toHaveLength(5);
    for (const bug of HUNTED) {
      const { description, found } = KNOWN_RUNS[bug];
      expect(description.chaos.schedule, bug).toBe(false);
      expect(found, bug).toEqual({ by: 'hunt', seedsTried: description.seed.low });
      expect(description.seed.low, bug).toBeLessThanOrEqual(5_000);
    }
  });

  // A checker's failure means no rule broke: a broken rule would have been reported first.
  it.each(BUGS)('catches "%s" in its known run, from the description alone', (bug) => {
    const { description, fails } = KNOWN_RUNS[bug];
    expect(written(failureOf(description))).toEqual(fails);
  });

  it.each(HUNTED)('catches "%s" at its seed with chaos on, as the hunt found it', (bug) => {
    const { description } = KNOWN_RUNS[bug];
    const shrunk = failureOf(description);
    const found = failureOf({ ...description, chaos: CHAOS, interventions: [] });
    if (shrunk === undefined || found === undefined) {
      throw new Error(`"${bug}" does not fail`);
    }
    expect(sameFailure(found, shrunk)).toBe(true);
  });

  it.each(BUGS)('finds nothing wrong in the known run of "%s" without the bug', (bug) => {
    expect(failureOf({ ...KNOWN_RUNS[bug].description, plantedBug: null })).toBeUndefined();
  });
});
