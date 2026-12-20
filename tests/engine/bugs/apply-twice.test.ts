import { describe, expect, it } from 'vitest';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { RunDescription } from '../../../src/engine/run.ts';
import { createRun } from '../../../src/engine/run.ts';
import { chaosToEnd, described, outcome, SECOND } from './listed.ts';

// Seed 49 of seeds 1 to 200 tried with this script (engine version 1). In 39 and 57 the request
// taken twice was a swap, which the checker also catches. With chaos, whose network doubles
// requests, the checker catches the bug in each of seeds 1 to 50, and no rule breaks.
const SEED = 49;
const FROM = 2 * SECOND;
const PAUSE = 3 * SECOND;
const UNTIL = 3 * SECOND;

/** When the leader first takes a write at or after `from`, and who it is, in the run with no fault. */
function firstWriteTaken(): { readonly at: number; readonly leader: NodeId } {
  const probe = createRun(described(SEED, 'apply-twice', []));
  probe.runUntil(micros(FROM + SECOND));
  const leaders = new Set<NodeId>();
  for (const event of probe.trace()) {
    if (event.kind === 'role') {
      if (event.role === 'leader') {
        leaders.add(event.node);
      } else {
        leaders.delete(event.node);
      }
    }
    if (
      event.kind === 'delivered' &&
      event.at >= FROM &&
      event.message.kind === 'request' &&
      event.message.op.kind === 'write' &&
      leaders.has(event.to)
    ) {
      return { at: event.at, leader: event.to };
    }
  }
  throw new Error(`no leader of seed ${String(SEED)} takes a write after 2 s`);
}

/**
 * Seed 49 with no chaos and the bug on: one microsecond after the leader (n3) takes c4's write of
 * x = 376, its append-entries already on their way, it is paused for 3 s, so the answers to them
 * wait and c4 is never answered. The others elect a leader, which commits the write; c4 asks
 * again, and the new leader puts the write in its log a second time, after c2 has read x = 376
 * and written x = 406.
 */
function script(): RunDescription {
  const { at, leader } = firstWriteTaken();
  return described(SEED, 'apply-twice', [
    { at: micros(at + 1), fault: { kind: 'pause', node: leader, forMicros: micros(PAUSE) } },
  ]);
}

describe('the planted bug "apply-twice" (section 8)', { timeout: 20_000 }, () => {
  it('without it, a write that reaches the log twice is applied once', () => {
    expect(outcome({ ...script(), plantedBug: null }, UNTIL)).toEqual({
      broken: [],
      linearizable: 'linearizable',
      shape: null,
      sentence: null,
    });
  });

  it("with it, the second copy overwrites another client's later write", () => {
    expect(outcome(script(), UNTIL)).toEqual({
      broken: [],
      linearizable: 'violation',
      shape: 'stale-read',
      sentence:
        "c2 read x = 376 at 2.585302 s, after c2's write of x = 406 had been acknowledged at 2.520996 s.",
    });
  });

  it('runs a chaos run to its end with it on, and breaks no rule', () => {
    expect(chaosToEnd(1, 'apply-twice')).toEqual({ finished: true, broken: [] });
  });
});
