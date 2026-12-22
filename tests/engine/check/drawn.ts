import type { Operation } from '../../../src/engine/clients/history.ts';
import type { Rng } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { applyOp, emptyStore } from '../../../src/engine/kv/store.ts';
import type { Key, Op, Store } from '../../../src/engine/kv/store.ts';
import { n } from '../kernel/world.ts';

// Histories drawn from the engine's seeded generator, for the tests of the checker and of its
// explanations: the same histories every time.

/** One operation, answered at `completedAt` with `result`, or never answered when both are null. */
function drawnOp(
  at: number,
  what: Op,
  invokedAt: number,
  answer: { readonly completedAt: number; readonly result: Operation['result'] } | null,
): Operation {
  return {
    client: n(5 + (at % 4)),
    number: at,
    op: what,
    invokedAt: micros(invokedAt),
    completedAt: answer === null ? null : micros(answer.completedAt),
    result: answer === null ? null : answer.result,
  };
}

/**
 * A history that a single store produced. The operations are drawn and carried out one after
 * another on a model store; operation i of that order takes effect at 1,000 + 100 i, and its
 * invocation and answer are drawn up to 300 before and after that instant, so it overlaps its
 * neighbours by drawn amounts. About one in ten is never answered; half of those took effect, half
 * did not. Written values are unique, as a real client's are.
 */
export function validHistory(rng: Rng, count: number, keys: readonly Key[]): Operation[] {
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
    const what: Op =
      kind < 4
        ? { kind: 'read', key }
        : kind < 7
          ? { kind: 'write', key, value: fresh }
          : { kind: 'cas', key, from, to: fresh };
    fresh += 1;
    const unanswered = rng.chance(1, 10);
    const place = 1_000 + 100 * at;
    if (!unanswered || rng.chance(1, 2)) {
      const applied = applyOp(store, what);
      store = applied.store;
      if (what.kind !== 'read') {
        earlier.push(fresh - 1);
      }
      const invokedAt = place - rng.between(1, 300);
      const completedAt = place + rng.between(1, 300);
      history.push(
        drawnOp(at, what, invokedAt, unanswered ? null : { completedAt, result: applied.result }),
      );
    } else {
      history.push(drawnOp(at, what, place - rng.between(1, 300), null));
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
export function withImpossibleRead(history: readonly Operation[]): Operation[] | null {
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
        changed[at] = { ...reader, result: { kind: 'read', value } };
        return changed;
      }
    }
  }
  return null;
}

/**
 * Changes one answered read, drawn, to see another value drawn from those written to its key, or
 * nothing. The result may or may not be a violation. The history as it was if it has no read.
 */
export function withDrawnRead(rng: Rng, history: readonly Operation[]): Operation[] {
  const reads = history.flatMap((operation, at) => (operation.result?.kind === 'read' ? [at] : []));
  const at = reads[rng.below(Math.max(reads.length, 1))];
  const reader = at === undefined ? undefined : history[at];
  if (at === undefined || reader === undefined) {
    return history.slice();
  }
  const values = history.flatMap(({ op }) =>
    op.key !== reader.op.key
      ? []
      : op.kind === 'write'
        ? [op.value]
        : op.kind === 'cas'
          ? [op.to]
          : [],
  );
  const value = values[rng.below(values.length + 1)] ?? null;
  const changed = history.slice();
  changed[at] = { ...reader, result: { kind: 'read', value } };
  return changed;
}

/**
 * Makes the store forget a drawn write or change: of the operations of its key asked for once it
 * had been answered, three in four become reads that see an older value again, one answered before
 * it was asked for. The others stay, so it may be lost for good, for a while, or only to some of
 * the readers, and it may have been overwritten. The history as it was if it has no such write.
 */
export function withForgottenWrite(rng: Rng, history: readonly Operation[]): Operation[] {
  const pairs = history.flatMap((newer) => {
    if (valueWritten(newer) === null) {
      return [];
    }
    const before = history.filter(
      (one) =>
        one.op.key === newer.op.key &&
        valueWritten(one) !== null &&
        answeredBefore(one, newer.invokedAt),
    );
    const older = before[rng.below(Math.max(before.length, 1))];
    return older === undefined ? [] : [{ newer, value: valueWritten(older) }];
  });
  const pair = pairs[rng.below(Math.max(pairs.length, 1))];
  if (pair === undefined) {
    return history.slice();
  }
  const { newer, value } = pair;
  return history.map((one) =>
    one.op.key === newer.op.key &&
    one.completedAt !== null &&
    answeredBefore(newer, one.invokedAt) &&
    rng.chance(3, 4)
      ? { ...one, op: { kind: 'read', key: one.op.key }, result: { kind: 'read', value } }
      : one,
  );
}
