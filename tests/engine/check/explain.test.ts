import { describe, expect, it } from 'vitest';
import { explain } from '../../../src/engine/check/explain.ts';
import type { Explanation } from '../../../src/engine/check/explain.ts';
import { checkLinearizable } from '../../../src/engine/check/linearizable.ts';
import type { Operation } from '../../../src/engine/clients/history.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { Key, Op, Result } from '../../../src/engine/kv/store.ts';
import { SERVERS } from '../../../src/engine/run.ts';
import { n } from '../kernel/world.ts';

// Clients come after the five servers: c1 is n(5), c2 is n(6), c3 is n(7), c4 is n(8).
const C1 = 5;
const C2 = 6;
const C3 = 7;
const C4 = 8;

/** One operation; with `completedAt` and `result` null it was never answered. */
function op(
  client: number,
  number: number,
  what: Op,
  invokedAt: number,
  completedAt: number | null,
  result: Result | null,
): Operation {
  return {
    client: n(client),
    number,
    op: what,
    invokedAt: micros(invokedAt),
    completedAt: completedAt === null ? null : micros(completedAt),
    result,
  };
}

const read = (key: Key): Op => ({ kind: 'read', key });
const write = (key: Key, value: number): Op => ({ kind: 'write', key, value });
const cas = (key: Key, from: number, to: number): Op => ({ kind: 'cas', key, from, to });
const saw = (value: number | null): Result => ({ kind: 'read', value });
const WRITTEN: Result = { kind: 'written' };
const SWAPPED: Result = { kind: 'cas', swapped: true };
const NOT_SWAPPED: Result = { kind: 'cas', swapped: false };

/** The checker's answer for a history it must reject, in one sentence. */
function explained(history: readonly Operation[]): Explanation {
  const answer = checkLinearizable(history);
  if (answer.kind !== 'violation') {
    throw new Error(`the history is ${answer.kind}, not a violation`);
  }
  return explain(history, answer.blocked, SERVERS);
}

describe('a linearizability violation in one sentence', () => {
  it('tells a stale read: a later read sees the newer value', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
      op(C2, 2, read('x'), 3_300_000, 3_400_000, saw(37)),
    ];
    expect(explained(history)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
    });
  });

  it('tells a write that was never answered, but was seen, as having taken effect', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, null, null),
      op(C3, 1, read('x'), 3_100_000, 3_150_000, saw(37)),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    expect(explained(history)).toEqual({
      shape: 'lost-write',
      sentence:
        "c1's write of x = 37, which was never answered, took effect and was then lost: c2 read x = 21 at 3.204500 s, and no later read saw 37.",
    });
    const seenLater = [...history, op(C3, 2, read('x'), 3_300_000, 3_400_000, saw(37))];
    expect(explained(seenLater)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c1's write of x = 37, which was never answered, had taken effect.",
    });
  });

  it('tells a lost write: no later read sees the newer value', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    expect(explained(history)).toEqual({
      shape: 'lost-write',
      sentence:
        "c1's write of x = 37 was acknowledged at 3.101200 s and then lost: c2 read x = 21 at 3.204500 s, and no later read saw 37.",
    });
  });

  it('calls an acknowledged swap a change', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, cas('x', 21, 37), 3_000_000, 3_101_200, SWAPPED),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    expect(explained(history)).toEqual({
      shape: 'lost-write',
      sentence:
        "c1's change of x to 37 was acknowledged at 3.101200 s and then lost: c2 read x = 21 at 3.204500 s, and no later read saw 37.",
    });
  });

  it('tells a change reported as failed that happened', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C4, 1, write('x', 50), 2_000_000, 2_450_000, WRITTEN),
      op(C3, 1, cas('x', 21, 37), 2_400_000, 2_500_000, NOT_SWAPPED),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(37)),
    ];
    expect(explained(history)).toEqual({
      shape: 'failed-change-happened',
      sentence:
        'c3 was told at 2.500000 s that its change of x from 21 to 37 did not happen, but c2 read x = 37 at 3.204500 s.',
    });
  });

  it('tells a value nobody wrote', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(99)),
    ];
    expect(explained(history)).toEqual({
      shape: 'impossible-value',
      sentence: 'c2 read x = 99 at 3.204500 s, a value nobody wrote.',
    });
  });

  it('tells a read of nothing after a write was acknowledged', () => {
    const history = [
      op(C1, 1, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(null)),
    ];
    expect(explained(history)).toEqual({
      shape: 'impossible-value',
      sentence:
        "c2 read x as never written at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
    });
  });

  it('leaves a read unexplained when the newer write was not acknowledged before it began', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 2_000_000, 4_000_000, WRITTEN),
      op(C3, 1, read('x'), 2_500_000, 2_600_000, saw(37)),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    expect(explained(history)).toEqual({
      shape: 'unexplained',
      sentence: "No order of the operations on x explains c2's read of x = 21 at 3.204500 s.",
    });
  });

  it('leaves a change that cannot be placed unexplained', () => {
    const history = [
      op(C1, 1, write('y', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C2, 1, cas('y', 21, 37), 3_200_000, 3_204_500, NOT_SWAPPED),
    ];
    expect(explained(history)).toEqual({
      shape: 'unexplained',
      sentence:
        "No order of the operations on y explains c2's change of y from 21 to 37 at 3.204500 s.",
    });
  });
});
