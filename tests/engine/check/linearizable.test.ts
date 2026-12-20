import { describe, expect, it } from 'vitest';
import { checkLinearizable } from '../../../src/engine/check/linearizable.ts';
import type { Operation } from '../../../src/engine/clients/history.ts';
import { MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import type { Rng } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { applyOp, emptyStore, KEYS } from '../../../src/engine/kv/store.ts';
import type { Key, Op, Result, Store } from '../../../src/engine/kv/store.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../../src/engine/run.ts';
import type { Chaos } from '../../../src/engine/run.ts';
import { n } from '../kernel/world.ts';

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

describe('the linearizability checker', () => {
  it('accepts an empty history and one with only unanswered operations', () => {
    expect(checkLinearizable([]).kind).toBe('linearizable');
    const unanswered = [
      op(5, 1, write('x', 1), 0, null, null),
      op(6, 1, write('x', 2), 5, null, null),
    ];
    expect(checkLinearizable(unanswered).kind).toBe('linearizable');
  });

  it('accepts operations one after another', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, read('x'), 20, 30, saw(1)),
      op(5, 3, cas('x', 1, 2), 40, 50, SWAPPED),
      op(5, 4, read('x'), 60, 70, saw(2)),
    ];
    expect(checkLinearizable(history)).toMatchObject({ kind: 'linearizable', operations: 4 });
  });

  it('accepts a read that overlaps a write and sees either value', () => {
    for (const seen of [1, 2]) {
      const history = [
        op(5, 1, write('x', 1), 0, 10, WRITTEN),
        op(5, 2, write('x', 2), 100, 200, WRITTEN),
        op(6, 1, read('x'), 120, 180, saw(seen)),
      ];
      expect(checkLinearizable(history).kind, `the read gives ${String(seen)}`).toBe(
        'linearizable',
      );
    }
  });

  it('rejects a stale read', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, write('x', 2), 20, 30, WRITTEN),
      op(5, 3, read('x'), 40, 50, saw(1)),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'x', order: [0, 1], value: 2, stuck: [2] },
    });
  });

  it('rejects a read of a value never written', () => {
    expect(checkLinearizable([op(5, 1, read('x'), 0, 10, saw(7))]).kind).toBe('violation');
  });

  it('rejects a read of null after an acknowledged write', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, read('x'), 20, 30, saw(null)),
    ];
    expect(checkLinearizable(history).kind).toBe('violation');
  });

  it('lets an unanswered write have happened', () => {
    const history = [op(5, 1, write('x', 1), 0, null, null), op(6, 1, read('x'), 50, 60, saw(1))];
    expect(checkLinearizable(history).kind).toBe('linearizable');
  });

  it('lets an unanswered write not have happened', () => {
    const history = [
      op(5, 1, write('x', 1), 0, null, null),
      op(6, 1, read('x'), 50, 60, saw(null)),
    ];
    expect(checkLinearizable(history).kind).toBe('linearizable');
  });

  it('does not let an unanswered write happen before it was invoked', () => {
    const history = [op(6, 1, read('x'), 0, 10, saw(1)), op(5, 1, write('x', 1), 20, null, null)];
    expect(checkLinearizable(history).kind).toBe('violation');
  });

  it('rejects a swap reported as failed that happened', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, cas('x', 1, 2), 20, 30, NOT_SWAPPED),
      op(5, 3, read('x'), 40, 50, saw(2)),
    ];
    expect(checkLinearizable(history).kind).toBe('violation');
  });

  it('accepts a failed swap when another write got in first', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, write('x', 3), 20, 60, WRITTEN),
      op(6, 1, cas('x', 1, 2), 30, 50, NOT_SWAPPED),
      op(6, 2, read('x'), 70, 80, saw(3)),
    ];
    expect(checkLinearizable(history).kind).toBe('linearizable');
  });

  it('rejects two reads that go back in time', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(5, 2, write('x', 2), 20, 100, WRITTEN),
      op(6, 1, read('x'), 30, 40, saw(2)),
      op(6, 2, read('x'), 50, 60, saw(1)),
    ];
    expect(checkLinearizable(history).kind).toBe('violation');
  });

  it('checks each key by itself', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(6, 1, write('y', 2), 0, 10, WRITTEN),
      op(7, 1, write('z', 3), 0, 10, WRITTEN),
      op(6, 2, write('y', 4), 20, 30, WRITTEN),
      op(5, 2, read('x'), 40, 50, saw(1)),
      op(6, 3, read('y'), 40, 50, saw(2)),
      op(7, 2, cas('z', 3, 5), 40, 50, SWAPPED),
    ];
    expect(checkLinearizable(history)).toMatchObject({
      kind: 'violation',
      blocked: { key: 'y', order: [1, 3], value: 4, stuck: [5] },
    });
  });

  it('treats an answer and an invocation at one instant as in order', () => {
    const history = [
      op(5, 1, write('x', 1), 0, 10, WRITTEN),
      op(6, 1, read('x'), 10, 20, saw(null)),
    ];
    expect(checkLinearizable(history).kind).toBe('violation');
  });

  it('stops at its budget', () => {
    const history = Array.from({ length: 200 }, (_, at) =>
      op(5 + (at % 4), at, write('x', at), at, 1_000 + at, WRITTEN),
    );
    expect(checkLinearizable(history).kind).toBe('linearizable');
    const stopped = checkLinearizable(history, 5);
    expect(stopped.kind).toBe('undecided');
    expect(stopped.steps).toBeLessThanOrEqual(5);
  });
});

/** Whether two answers are the same answer. */
function sameResult(a: Result, b: Result): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A history that a single store produced. The operations are drawn and carried out one after
 * another on a model store; operation i of that order takes effect at 1,000 + 100 i, and its
 * invocation and answer are drawn around that instant, so it overlaps its neighbours by drawn
 * amounts. About one in ten is never answered; half of those took effect, half did not. Written
 * values are unique, as a real client's are.
 */
function validHistory(rng: Rng, count: number, keys: readonly Key[]): Operation[] {
  let store: Store = emptyStore();
  let fresh = 1;
  const written = new Map<Key, number[]>(keys.map((key) => [key, []]));
  const history: Operation[] = [];
  for (let at = 0; at < count; at += 1) {
    const key = keys[rng.below(keys.length)] ?? 'x';
    const kind = rng.below(10);
    const current = store[key];
    const earlier = written.get(key) ?? [];
    const from =
      current !== null && rng.chance(1, 2)
        ? current
        : (earlier[rng.below(earlier.length + 1)] ?? fresh + 1_000);
    const what: Op = kind < 4 ? read(key) : kind < 7 ? write(key, fresh) : cas(key, from, fresh);
    fresh += 1;
    const unanswered = rng.chance(1, 10);
    if (!unanswered || rng.chance(1, 2)) {
      const applied = applyOp(store, what);
      store = applied.store;
      if (what.kind !== 'read') {
        earlier.push(fresh - 1);
      }
      const place = 1_000 + 100 * at;
      const invokedAt = place - rng.between(1, 300);
      const completedAt = place + rng.between(1, 300);
      history.push(
        unanswered
          ? op(5 + (at % 4), at, what, invokedAt, null, null)
          : op(5 + (at % 4), at, what, invokedAt, completedAt, applied.result),
      );
    } else {
      const place = 1_000 + 100 * at;
      history.push(op(5 + (at % 4), at, what, place - rng.between(1, 300), null, null));
    }
  }
  return history;
}

/** The value an answered write or swap put in its key, or null for anything else. */
function valueWritten(operation: Operation): number | null {
  const { op: what, result } = operation;
  if (result === null) {
    return null;
  }
  if (what.kind === 'write') {
    return what.value;
  }
  return what.kind === 'cas' && result.kind === 'cas' && result.swapped ? what.to : null;
}

const answeredBefore = (first: Operation, then: number): boolean =>
  first.completedAt !== null && first.completedAt < then;

/**
 * Changes one answered read so that it sees a value it cannot see: the value's writer was answered
 * before the read was invoked, and so was a later write over it. Values are unique, so nothing
 * else writes that value again. Null when the history has no such read.
 */
function withImpossibleRead(history: readonly Operation[]): Operation[] | null {
  for (const [at, reader] of history.entries()) {
    if (reader.op.kind !== 'read' || reader.result?.kind !== 'read') {
      continue;
    }
    const key = reader.op.key;
    const seen = reader.result.value;
    for (const writer of history) {
      const value = valueWritten(writer);
      if (
        value === null ||
        value === seen ||
        writer.op.key !== key ||
        !answeredBefore(writer, reader.invokedAt)
      ) {
        continue;
      }
      const overwritten = history.some(
        (later) =>
          later.op.key === key &&
          valueWritten(later) !== null &&
          writer.completedAt !== null &&
          later.invokedAt > writer.completedAt &&
          answeredBefore(later, reader.invokedAt),
      );
      if (overwritten) {
        const changed = history.slice();
        changed[at] = { ...reader, result: saw(value) };
        return changed;
      }
    }
  }
  return null;
}

/** Every order of the items, built without recursion: each item is put in every place of each order so far. */
function orders<T>(items: readonly T[]): T[][] {
  let all: T[][] = [[]];
  for (const item of items) {
    all = all.flatMap((order) =>
      Array.from({ length: order.length + 1 }, (_, place) => [
        ...order.slice(0, place),
        item,
        ...order.slice(place),
      ]),
    );
  }
  return all;
}

/**
 * The plain answer: is there a subset of the unanswered operations and an order of it with every
 * answered one that keeps real time and that a store explains? One operation must come before
 * another when its answer is at or before the other's invocation.
 */
function linearizableByTryingEveryOrder(history: readonly Operation[]): boolean {
  const answered = history.filter((one) => one.result !== null);
  const open = history.filter((one) => one.result === null && one.op.kind !== 'read');
  for (let subset = 0; subset < 1 << open.length; subset += 1) {
    const chosen = [...answered, ...open.filter((_, at) => (subset & (1 << at)) !== 0)];
    for (const order of orders(chosen)) {
      const keepsTime = order.every((later, at) =>
        order
          .slice(0, at)
          .every((earlier) => later.completedAt === null || later.completedAt > earlier.invokedAt),
      );
      if (!keepsTime) {
        continue;
      }
      let store: Store = emptyStore();
      let explained = true;
      for (const one of order) {
        const applied = applyOp(store, one.op);
        if (one.result !== null && !sameResult(applied.result, one.result)) {
          explained = false;
          break;
        }
        store = applied.store;
      }
      if (explained) {
        return true;
      }
    }
  }
  return false;
}

/** At most six operations on x at times 0 to 20, with answers drawn from a few values. */
function smallHistory(rng: Rng): Operation[] {
  const count = rng.between(1, 6);
  const history: Operation[] = [];
  for (let at = 0; at < count; at += 1) {
    const kind = rng.below(3);
    const value = at + 1;
    const what: Op =
      kind === 0 ? read('x') : kind === 1 ? write('x', value) : cas('x', rng.between(1, 6), value);
    const invokedAt = rng.between(0, 20);
    const answered = !rng.chance(1, 5);
    const result: Result =
      what.kind === 'read'
        ? saw(rng.chance(1, 6) ? null : rng.between(1, 6))
        : what.kind === 'write'
          ? WRITTEN
          : rng.chance(1, 2)
            ? SWAPPED
            : NOT_SWAPPED;
    history.push(
      answered
        ? op(5 + (at % 4), at, what, invokedAt, invokedAt + rng.between(1, 10), result)
        : op(5 + (at % 4), at, what, invokedAt, null, null),
    );
  }
  return history;
}

describe('the linearizability checker on drawn histories', { timeout: 60_000 }, () => {
  it('accepts every history built from a valid order', () => {
    const rng = createRng({ high: 21, low: 21 }, 'clients');
    for (let round = 0; round < 300; round += 1) {
      const history = validHistory(rng, 40, KEYS);
      expect(checkLinearizable(history).kind, `round ${String(round)}`).toBe('linearizable');
    }
  });

  it('rejects a valid history with one answer changed', () => {
    const rng = createRng({ high: 21, low: 21 }, 'clients');
    let counted = 0;
    for (let round = 0; round < 300; round += 1) {
      const changed = withImpossibleRead(validHistory(rng, 40, KEYS));
      if (changed === null) {
        continue;
      }
      counted += 1;
      expect(checkLinearizable(changed).kind, `round ${String(round)}`).toBe('violation');
    }
    expect(counted).toBeGreaterThanOrEqual(100);
  });

  it('agrees with a search that tries every order on small histories', () => {
    const rng = createRng({ high: 21, low: 21 }, 'clients');
    const answers = { yes: 0, no: 0 };
    for (let round = 0; round < 2_000; round += 1) {
      const history = smallHistory(rng);
      const expected = linearizableByTryingEveryOrder(history);
      answers[expected ? 'yes' : 'no'] += 1;
      expect(
        checkLinearizable(history).kind,
        `round ${String(round)}: ${JSON.stringify(history)}`,
      ).toBe(expected ? 'linearizable' : 'violation');
    }
    // Both answers come up often enough for the comparison to mean something.
    expect(answers.yes).toBeGreaterThan(200);
    expect(answers.no).toBeGreaterThan(200);
  });
});

describe('the linearizability checker on real runs', { timeout: 60_000 }, () => {
  it.each<[string, Chaos]>([
    ['calm', CALM],
    ['chaos', CHAOS],
  ])('accepts the history of a real run, %s seed 0-1', (_, chaos) => {
    const run = createRun(
      {
        engineVersion: ENGINE_VERSION,
        plantedBug: null,
        chaos,
        seed: { high: 0, low: 1 },
        interventions: [],
      },
      { trace: false },
    );
    run.runUntil(micros(MAX_RUN_MICROS));
    const operations = run.operations();
    const answer = checkLinearizable(operations);
    expect(answer.kind).toBe('linearizable');
    expect(answer.steps).toBeGreaterThan(0);
    expect(answer).toMatchObject({
      operations: operations.filter((one) => one.result !== null).length,
    });
  });
});
