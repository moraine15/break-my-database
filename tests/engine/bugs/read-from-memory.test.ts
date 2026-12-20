import { describe, expect, it } from 'vitest';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { RunDescription } from '../../../src/engine/run.ts';
import { chaosToEnd, described, leaderAt, outcome, SECOND } from './listed.ts';

// Seed 8 of seeds 1 to 10 tried with this script (engine version 1). With chaos and no listed
// fault the checker catches the bug in 36 of seeds 1 to 50, seed 1 the first, and no rule breaks.
const SEED = 8;
const CUT = 2 * SECOND;
const UNTIL = 3 * SECOND;

/**
 * Seed 8 with no chaos and the bug on: the server that leads at 2 s (n3) is cut off from the other
 * servers. Clients can still reach it, and those that do read from it while the others elect a
 * leader and take writes.
 */
function script(): RunDescription {
  const leader = leaderAt(SEED, 'read-from-memory', CUT);
  return described(SEED, 'read-from-memory', [
    { at: micros(CUT + 1), fault: { kind: 'isolate', node: leader } },
  ]);
}

describe('the planted bug "read-from-memory" (section 8)', { timeout: 20_000 }, () => {
  it('without it, the reads of a leader that was cut off wait and are never answered', () => {
    expect(outcome({ ...script(), plantedBug: null }, UNTIL)).toEqual({
      broken: [],
      linearizable: 'linearizable',
      shape: null,
      sentence: null,
    });
  });

  it('with it, a leader that was cut off answers a read with a value already overwritten', () => {
    expect(outcome(script(), UNTIL)).toEqual({
      broken: [],
      linearizable: 'violation',
      shape: 'stale-read',
      sentence:
        "c2 read y = 390 at 2.324101 s, after c4's write of y = 360 had been acknowledged at 2.282885 s.",
    });
  });

  it('runs a chaos run to its end with it on, and breaks no rule', () => {
    expect(chaosToEnd(1, 'read-from-memory')).toEqual({ finished: true, broken: [] });
  });
});
