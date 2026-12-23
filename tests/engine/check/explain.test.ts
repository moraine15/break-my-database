import { describe, expect, it } from 'vitest';
import { explain } from '../../../src/engine/check/explain.ts';
import type { Explanation } from '../../../src/engine/check/explain.ts';
import { checkLinearizable } from '../../../src/engine/check/linearizable.ts';
import type { Operation } from '../../../src/engine/clients/history.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { KEYS } from '../../../src/engine/kv/store.ts';
import type { Key, Op, Result } from '../../../src/engine/kv/store.ts';
import { SERVERS } from '../../../src/engine/run.ts';
import { n } from '../kernel/world.ts';
import { validHistory, withDrawnRead, withForgottenWrite, withImpossibleRead } from './drawn.ts';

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

/** The checker's answer for a history it must reject, in one sentence; the run is over unless said. */
function explained(history: readonly Operation[], over = true): Explanation {
  const answer = checkLinearizable(history);
  if (answer.kind !== 'violation') {
    throw new Error(`the history is ${answer.kind}, not a violation`);
  }
  return explain(history, answer.blocked, SERVERS, over);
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
      at: micros(3_204_500),
    });
  });

  it('tells a write that was never answered, but was seen, as having taken effect', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, null, null),
      op(C3, 1, read('x'), 3_100_000, 3_150_000, saw(37)),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    const old = op(C2, 2, read('x'), 3_300_000, 3_400_000, saw(21));
    expect(explained([...history, old])).toEqual({
      shape: 'lost-write',
      sentence:
        "c1's write of x = 37, which was never answered, had taken effect, but c2 read x = 21 at 3.204500 s, and no later read saw 37.",
      at: micros(3_204_500),
    });
    const seenLater = [...history, op(C3, 2, read('x'), 3_300_000, 3_400_000, saw(37))];
    expect(explained(seenLater)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c1's write of x = 37, which was never answered, had taken effect.",
      at: micros(3_204_500),
    });
    // While the run goes on its answer may still come: nothing is said of the time to come.
    expect(explained(history, false).sentence).toBe(
      "c2 read x = 21 at 3.204500 s, after c1's write of x = 37, which is not answered yet, had taken effect.",
    );
    const nothing = [
      ...history.slice(0, -1),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(null)),
    ];
    nothing.shift();
    expect(explained(nothing, false).sentence).toBe(
      "c2 read x as never written at 3.204500 s, after c1's write of x = 37, which is not answered yet, had taken effect.",
    );
  });

  it('calls a read stale, not the write lost, when a later read sees a write that could have overwritten it', () => {
    // c4's write of 60 was invoked before c1's write of 50 and answered after it, so it may have
    // taken effect after it: the read of 60 at the end does not show that 50 was lost.
    const history = [
      op(C2, 1, write('x', 37), 1_000_000, 1_100_000, WRITTEN),
      op(C4, 1, write('x', 60), 2_900_000, 5_000_000, WRITTEN),
      op(C1, 1, write('x', 50), 3_000_000, 3_101_200, WRITTEN),
      op(C2, 2, read('x'), 3_200_000, 3_204_500, saw(37)),
      op(C3, 1, read('x'), 6_000_000, 6_100_000, saw(60)),
    ];
    // The order the search gives ends with c1's write: it is the write the read should have seen.
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0, 1, 2], value: 50, stuck: [3] },
    });
    expect(explained(history)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 37 at 3.204500 s, after c1's write of x = 50 had been acknowledged at 3.101200 s.",
      at: micros(3_204_500),
    });
  });

  it('counts a read answered after the stale one as later, even if it was invoked before it', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C3, 1, read('x'), 3_150_000, 3_500_000, saw(37)),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0, 1, 2], value: 37, stuck: [3] },
    });
    expect(explained(history)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
      at: micros(3_204_500),
    });
  });

  it('tells a read of nothing after the last write acknowledged before it, past one never answered', () => {
    const history = [
      op(C1, 1, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C4, 1, write('x', 50), 3_150_000, null, null),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(null)),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0, 1], value: 50, stuck: [2] },
    });
    expect(explained(history)).toEqual({
      shape: 'impossible-value',
      sentence:
        "c2 read x as never written at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
      at: micros(3_204_500),
    });
  });

  describe('calls a write lost only when the run is over and a later read bears it out', () => {
    const LOST: Explanation = {
      shape: 'lost-write',
      sentence:
        "c1's write of x = 37 was acknowledged at 3.101200 s, but c2 read x = 21 at 3.204500 s, and no later read saw 37.",
      at: micros(3_204_500),
    };
    const STALE: Explanation = {
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c1's write of x = 37 had been acknowledged at 3.101200 s.",
      at: micros(3_204_500),
    };
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
    ];
    const old = op(C3, 1, read('x'), 3_300_000, 3_400_000, saw(21));

    it('when a later read sees the older value too', () => {
      expect(explained([...history, old])).toEqual(LOST);
    });

    it('when a later read sees nothing', () => {
      const nothing = op(C3, 1, read('x'), 3_300_000, 3_400_000, saw(null));
      expect(explained([...history, nothing])).toEqual(LOST);
    });

    it('not while the run goes on', () => {
      expect(explained(history, false)).toEqual(STALE);
      expect(explained([...history, old], false)).toEqual(STALE);
    });

    it('not when the stale read is the last read of its key', () => {
      expect(explained(history)).toEqual(STALE);
      // Neither a read of another key nor one that was never answered says anything of it.
      const others = [
        op(C3, 1, read('y'), 3_300_000, 3_400_000, saw(null)),
        op(C4, 1, read('x'), 3_300_000, null, null),
      ];
      expect(explained([...history, ...others])).toEqual(STALE);
    });

    it('not when the only other read of the older value was asked for before the stale one was heard', () => {
      // c3's read may have been carried out before 37 was written, and only its answer come late.
      const early = op(C3, 1, read('x'), 2_900_000, 3_400_000, saw(21));
      const [first, second, third] = history;
      if (first === undefined || second === undefined || third === undefined) throw new Error();
      expect(explained([first, early, second, third])).toEqual(STALE);
    });

    it('not when another client changed it, as two had read it, before the later read', () => {
      // The Lab's run of "read-from-memory": c4's change of 37 was under way when c2 asked.
      const changed = [
        op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
        op(C1, 2, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
        op(C3, 1, read('x'), 3_110_000, 3_120_000, saw(37)),
        op(C4, 1, cas('x', 37, 50), 3_150_000, 3_202_000, SWAPPED),
        op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
      ];
      expect(explained([...changed, old])).toEqual(STALE);
    });

    it.each([
      { what: 'acknowledged', result: WRITTEN, completedAt: 3_290_000 },
      { what: 'never answered', result: null, completedAt: null },
    ])('not when a write that was $what may have overwritten it', ({ result, completedAt }) => {
      const over = op(C4, 1, write('x', 50), 3_250_000, completedAt, result);
      expect(explained([...history, over, old])).toEqual(STALE);
      // One asked for after the later read was answered could not have.
      const later = op(C4, 1, write('x', 50), 3_500_000, 3_600_000, WRITTEN);
      expect(explained([...history, old, later])).toEqual(LOST);
    });

    it('not when a change found it later, though no read saw it', () => {
      const found = op(C4, 1, cas('x', 37, 50), 3_500_000, 3_600_000, SWAPPED);
      expect(explained([...history, old, found])).toEqual(STALE);
    });

    it('not when a later read sees a value nobody wrote', () => {
      const odd = op(C4, 1, read('x'), 3_500_000, 3_600_000, saw(99));
      expect(explained([...history, old, odd])).toEqual(STALE);
    });
  });

  it('calls an acknowledged swap a change', () => {
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, cas('x', 21, 37), 3_000_000, 3_101_200, SWAPPED),
      op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21)),
      op(C2, 2, read('x'), 3_300_000, 3_400_000, saw(21)),
    ];
    expect(explained(history)).toEqual({
      shape: 'lost-write',
      sentence:
        "c1's change of x to 37 was acknowledged at 3.101200 s, but c2 read x = 21 at 3.204500 s, and no later read saw 37.",
      at: micros(3_204_500),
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
      at: micros(3_204_500),
    });
  });

  it('tells of a stuck read rather than a stuck swap that comes before it', () => {
    // The swap happened (its new value was read) but its client was told it did not: both the
    // swap and the read are stuck, and the read is what a sentence can tell.
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C3, 1, cas('x', 21, 37), 2_000_000, 2_500_000, NOT_SWAPPED),
      op(C2, 1, read('x'), 2_100_000, 2_300_000, saw(37)),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0], value: 21, stuck: [1, 2] },
    });
    expect(explained(history)).toEqual({
      shape: 'failed-change-happened',
      sentence:
        'c3 was told at 2.500000 s that its change of x from 21 to 37 did not happen, but c2 read x = 37 at 2.300000 s.',
      at: micros(2_500_000),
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
      at: micros(3_204_500),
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
      at: micros(3_204_500),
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
      at: micros(3_204_500),
    });
  });

  describe('calls a read stale, or a write lost, only when the history shows the value read is older', () => {
    // c1's write of 21 overlaps c2's write of 37, so 21 may have been written last; c3's read of
    // 21 was asked for after 37 was acknowledged. Nothing in these histories shows 21 older than 37.
    const overlapping = [
      op(C1, 1, write('x', 21), 0, 100_000, WRITTEN),
      op(C2, 1, write('x', 37), 10_000, 20_000, WRITTEN),
      op(C3, 1, read('x'), 50_000, 500_000, saw(21)),
    ];
    const UNEXPLAINED: Explanation = {
      shape: 'unexplained',
      sentence: "No order of the operations on x explains c3's read of x = 21 at 0.500000 s.",
      at: micros(500_000),
    };

    it('does not call 37 lost when three later changes from 21 are told they did not happen', () => {
      const history = [
        ...overlapping,
        op(C4, 1, cas('x', 21, 61), 110_000, 120_000, NOT_SWAPPED),
        op(C4, 2, cas('x', 21, 62), 130_000, 140_000, NOT_SWAPPED),
        op(C4, 3, cas('x', 21, 63), 150_000, 160_000, NOT_SWAPPED),
      ];
      expect(explained(history)).toEqual(UNEXPLAINED);
    });

    it('does not call the read of 21 stale when three later reads see 37', () => {
      const history = [
        ...overlapping,
        op(C4, 1, read('x'), 110_000, 120_000, saw(37)),
        op(C4, 2, read('x'), 130_000, 140_000, saw(37)),
        op(C4, 3, read('x'), 150_000, 160_000, saw(37)),
      ];
      expect(explained(history)).toEqual(UNEXPLAINED);
    });

    it('does not call the read of 21 stale when one later read sees 37', () => {
      // With nothing after it the pair is no violation: 37 may have been written first.
      expect(checkLinearizable(overlapping).kind).toBe('linearizable');
      const history = [...overlapping, op(C4, 1, read('x'), 110_000, 120_000, saw(37))];
      expect(explained(history)).toEqual(UNEXPLAINED);
    });

    // In each history below exactly one of the two ways holds: (a) the write of 21 was
    // acknowledged before the write of 37 was asked for; (b) a read of 21 was answered by then.
    const STALE: Explanation = {
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.204500 s, after c4's write of x = 37 had been acknowledged at 3.101200 s.",
      at: micros(3_204_500),
    };
    const LOST: Explanation = {
      shape: 'lost-write',
      sentence:
        "c4's write of x = 37 was acknowledged at 3.101200 s, but c2 read x = 21 at 3.204500 s, and no later read saw 37.",
      at: micros(3_204_500),
    };
    const acknowledgedFirst = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C4, 1, write('x', 37), 3_000_000, 3_101_200, WRITTEN),
    ];
    // c1's write of 21 is answered after c4's write of 37 was asked for.
    const late21 = op(C1, 1, write('x', 21), 1_000_000, 3_050_000, WRITTEN);
    const write37 = op(C4, 1, write('x', 37), 3_000_000, 3_101_200, WRITTEN);
    const witness = op(C2, 1, read('x'), 3_200_000, 3_204_500, saw(21));
    const again = op(C2, 2, read('x'), 3_210_000, 3_220_000, saw(21));

    it('(a) the write of the value read was acknowledged first', () => {
      const later = op(C3, 1, read('x'), 3_150_000, 3_500_000, saw(37));
      expect(explained([...acknowledgedFirst, later, witness])).toEqual(STALE);
      expect(explained([...acknowledgedFirst, witness, again])).toEqual(LOST);
    });

    it('(b) a read of the value was answered before the newer write was asked for', () => {
      const early = op(C3, 1, read('x'), 2_000_000, 2_500_000, saw(21));
      // The later read sees a write never answered.
      const stale = [
        late21,
        early,
        write37,
        witness,
        op(C3, 2, write('x', 50), 3_300_000, null, null),
        op(C4, 2, read('x'), 3_400_000, 3_500_000, saw(50)),
      ];
      expect(explained(stale)).toEqual(STALE);
      expect(explained([late21, early, write37, witness, again])).toEqual(LOST);
    });

    it('leaves a read of 21 unexplained when only a later read of 37 orders them, the ambiguity of history (3)', () => {
      // c3 reads 21 after c4's write of 37 was asked for, so (b) does not hold, and reads 37
      // after that. But c3's read of 37 may be the stale one, with 21 written last: as in history
      // (3), leaving out either c3's read of 37 or c2's read of 21 explains the rest.
      const unexplained: Explanation = {
        shape: 'unexplained',
        sentence: "No order of the operations on x explains c2's read of x = 21 at 3.204500 s.",
        at: micros(3_204_500),
      };
      const between = op(C3, 1, read('x'), 3_060_000, 3_080_000, saw(21));
      const stale = [
        late21,
        write37,
        between,
        op(C3, 2, read('x'), 3_100_000, 3_500_000, saw(37)),
        witness,
      ];
      expect(explained(stale)).toEqual(unexplained);
      // The same with c3's read of 37 answered before c2's read of 21 is asked for.
      const lost = [
        late21,
        write37,
        between,
        op(C3, 2, read('x'), 3_100_000, 3_150_000, saw(37)),
        witness,
      ];
      expect(explained(lost)).toEqual(unexplained);
    });
  });

  it('names the write the history shows newer when the newest along the order was answered too late', () => {
    // c4's write of 50 may have been last before c2's read, but it was answered after the read
    // was asked for; c1's write of 37 was acknowledged before, and after the write of 21.
    const history = [
      op(C1, 1, write('x', 21), 1_000_000, 1_100_000, WRITTEN),
      op(C1, 2, write('x', 37), 3_000_000, 3_100_000, WRITTEN),
      op(C4, 1, write('x', 50), 3_150_000, 4_000_000, WRITTEN),
      op(C2, 1, read('x'), 3_200_000, 3_250_000, saw(21)),
      op(C3, 1, read('x'), 4_100_000, 4_200_000, saw(50)),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0, 1, 2], value: 50, stuck: [3] },
    });
    expect(explained(history)).toEqual({
      shape: 'stale-read',
      sentence:
        "c2 read x = 21 at 3.250000 s, after c1's write of x = 37 had been acknowledged at 3.100000 s.",
      at: micros(3_250_000),
    });
    // Without the later read of 50 too, and with one of 21: 50 may have overwritten 37, so
    // nothing shows that it was 37 that was lost.
    const old = op(C3, 1, read('x'), 4_100_000, 4_200_000, saw(21));
    for (const later of [[], [old]]) {
      expect(explained([...history.slice(0, 4), ...later])).toEqual({
        shape: 'stale-read',
        sentence:
          "c2 read x = 21 at 3.250000 s, after c1's write of x = 37 had been acknowledged at 3.100000 s.",
        at: micros(3_250_000),
      });
    }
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
      at: micros(3_204_500),
    });
  });
});

/** The value a write or change would set; null for a read. */
function setsTo(what: Op): number | null {
  return what.kind === 'write' ? what.value : what.kind === 'cas' ? what.to : null;
}

/**
 * Whether a stale-read or lost-write sentence is shown by the history alone, checked apart from
 * the code that wrote it. The sentence names the read (its client, value and answer time) and a
 * newer write or change. (1) The newer one had taken effect when the read was asked for: it was
 * acknowledged by then, or, if the sentence says it was never answered, a read answered by then
 * saw its value. (2) The history shows the value read set before it: the write of that value was
 * acknowledged before the newer one was asked for, or a read of that value was answered by then.
 */
function shownByHistory(history: readonly Operation[], sentence: string): boolean {
  const reader = /(?:^|, but )c(\d+) read (\w) = (\d+) at (\d+)\.(\d{6}) s/.exec(sentence);
  const setter = /(?:write of \w = |change of \w to )(\d+)/.exec(sentence);
  if (reader === null || setter === null) {
    return false;
  }
  const [, client = '', key = '', seenText = '', whole = '', fraction = ''] = reader;
  const seen = Number(seenText);
  const value = Number(setter[1]);
  const heard = Number(whole) * 1_000_000 + Number(fraction);
  const witness = history.find(
    (one) =>
      one.client === n(C1 - 1 + Number(client)) &&
      one.op.key === key &&
      one.completedAt === heard &&
      one.result?.kind === 'read' &&
      one.result.value === seen,
  );
  const newer = history.find((one) => one.op.key === key && setsTo(one.op) === value);
  const older = history.find((one) => one.op.key === key && setsTo(one.op) === seen);
  if (witness === undefined || newer === undefined) {
    return false;
  }
  const acknowledgedBy = (one: Operation, time: number): boolean =>
    one.completedAt !== null &&
    one.completedAt <= time &&
    (one.result?.kind === 'written' || (one.result?.kind === 'cas' && one.result.swapped));
  const readsOf = (wanted: number): Operation[] =>
    history.filter(
      (one) =>
        one.op.key === key &&
        one.completedAt !== null &&
        one.result?.kind === 'read' &&
        one.result.value === wanted,
    );
  const tookEffect = sentence.includes('never answered')
    ? newer.completedAt === null &&
      readsOf(value).some((read) => (read.completedAt ?? Infinity) <= witness.invokedAt)
    : acknowledgedBy(newer, witness.invokedAt);
  const shownOlder =
    (older !== undefined && acknowledgedBy(older, newer.invokedAt)) ||
    readsOf(seen).some((early) => (early.completedAt ?? Infinity) <= newer.invokedAt);
  return tookEffect && shownOlder;
}

/**
 * Whether a lost-write sentence is borne out by the history alone, checked apart from the code
 * that wrote it. (1) Not only the read it names is wrong: without that read no order explains the
 * rest either. (2) Nobody was shown the value afterwards, by a read or by a change that replaced
 * it. (3) A read asked for after the named one was heard saw another value, though every other
 * write or change of the key had been answered before this one was asked for, or was asked for
 * after that read was heard, or had set a value someone had seen before this one was asked for.
 */
function lostByHistory(history: readonly Operation[], sentence: string): boolean {
  const named =
    /, but c\d+ read (\w) = \d+ at (\d+)\.(\d{6}) s, and no later read saw (\d+)\.$/.exec(sentence);
  if (named === null) {
    return false;
  }
  const [, key = '', whole = '', fraction = '', lostText = ''] = named;
  const heard = Number(whole) * 1_000_000 + Number(fraction);
  const lost = Number(lostText);
  const onKey = history.filter((one) => one.op.key === key);
  const witness = onKey.find((one) => one.completedAt === heard && one.result?.kind === 'read');
  const setter = onKey.find((one) => setsTo(one.op) === lost);
  if (witness === undefined || setter === undefined) {
    return false;
  }
  const shown = (one: Operation): number | null =>
    one.result?.kind === 'read'
      ? one.result.value
      : one.op.kind === 'cas' && one.result?.kind === 'cas' && one.result.swapped
        ? one.op.from
        : null;
  const answered = (one: Operation): number => one.completedAt ?? Infinity;
  const seenBefore = (value: number | null): boolean =>
    onKey.some(
      (one) =>
        one.result?.kind === 'read' &&
        one.result.value === value &&
        answered(one) <= setter.invokedAt,
    );
  return (
    checkLinearizable(onKey.filter((one) => one !== witness)).kind === 'violation' &&
    !onKey.some(
      (one) => one.completedAt !== null && answered(one) > heard && shown(one) === lost,
    ) &&
    onKey.some(
      (read) =>
        read.result?.kind === 'read' &&
        read.result.value !== lost &&
        read.invokedAt >= heard &&
        onKey.every(
          (one) =>
            one === setter ||
            one.op.kind === 'read' ||
            answered(one) <= setter.invokedAt ||
            one.invokedAt >= answered(read) ||
            seenBefore(setsTo(one.op)),
        ),
    )
  );
}

describe('the explanations of drawn violations', { timeout: 60_000 }, () => {
  it('name, in every stale read and lost write, a newer write the history alone shows', () => {
    const rng = createRng({ high: 3, low: 5 }, 'clients');
    const shapes: Record<string, number> = {};
    let violations = 0;
    for (let round = 0; round < 3_000 && violations < 400; round += 1) {
      const valid = validHistory(rng, 40, KEYS);
      // Half with a read that must be stale, half with a read changed to any value of its key.
      const history =
        round % 2 === 0 ? (withImpossibleRead(valid) ?? valid) : withDrawnRead(rng, valid);
      const answer = checkLinearizable(history);
      if (answer.kind !== 'violation') {
        continue;
      }
      violations += 1;
      const explanation = explain(history, answer.blocked, SERVERS, true);
      shapes[explanation.shape] = (shapes[explanation.shape] ?? 0) + 1;
      if (explanation.shape === 'stale-read' || explanation.shape === 'lost-write') {
        expect(
          shownByHistory(history, explanation.sentence),
          `round ${String(round)}: ${explanation.sentence}`,
        ).toBe(true);
      }
    }
    expect(violations).toBe(400);
    expect((shapes['stale-read'] ?? 0) + (shapes['lost-write'] ?? 0)).toBeGreaterThan(200);
  });

  it('call a write lost only where the history alone bears it out, and never before the end', () => {
    const rng = createRng({ high: 3, low: 6 }, 'clients');
    const shapes: Record<string, number> = {};
    for (let round = 0; round < 3_000; round += 1) {
      const history = withForgottenWrite(rng, validHistory(rng, 24, KEYS));
      const answer = checkLinearizable(history);
      if (answer.kind !== 'violation') {
        continue;
      }
      const { shape, sentence } = explain(history, answer.blocked, SERVERS, true);
      shapes[shape] = (shapes[shape] ?? 0) + 1;
      if (shape === 'lost-write') {
        const words = `round ${String(round)}: ${sentence}`;
        // The word is not said: the clients cannot tell a lost write from one hidden from them.
        expect(sentence).not.toMatch(/\blost\b/);
        expect(shownByHistory(history, sentence), words).toBe(true);
        expect(lostByHistory(history, sentence), words).toBe(true);
      }
      expect(explain(history, answer.blocked, SERVERS, false).shape).toBe(
        shape === 'lost-write' ? 'stale-read' : shape,
      );
    }
    // Both are said often enough for the test to mean something.
    expect(shapes['lost-write'] ?? 0).toBeGreaterThan(50);
    expect(shapes['stale-read'] ?? 0).toBeGreaterThan(50);
  });
});
