import { assert, unreachable } from '../assert.ts';
import type { Operation } from '../clients/history.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import { applyOp, emptyStore } from '../kv/store.ts';
import type { Key, Op, Store } from '../kv/store.ts';
import { seconds } from '../record/print.ts';
import type { Blocked } from './linearizable.ts';

// A violation the checker found, as one sentence a person can check against the trace. The
// checker gives the longest order of one key's operations that a single register could have
// produced, the value the register holds after it, and the answered operations that could come
// next but do not fit. The witness, what the sentence is about, is the first of those in the
// history that is a read, because a read shows what a client saw; with no read among them, it is
// the first of them.
//
// Common shapes get their own sentence, tried in this order: a change reported as failed that
// happened, a value that cannot be, a lost write, a stale read. Anything else gets the plain one.
// A sentence says only what the history shows: a read is "after" a write only if the write was
// acknowledged before the read was asked for, and a value is older than another only if the
// history shows it was set first (`shownSet`). That no later read saw a write is said only once the
// run is over, and only where it means something (`wasLost`): while the run goes on, a read of an
// old value is a stale read and no more. No sentence says that a write was lost: a server that is
// cut off can hide one from every later reader, and the clients cannot tell the two apart. When in
// doubt the plain sentence, which is always true, is the answer. No sentence says anything of the
// time to come: what is said of an answer that has not come, or of later reads, depends on whether
// the run is over. Every time is when the client heard its answer, as the trace prints it ("c2
// hears ..."), and an explanation carries the latest of them as its own.
//
// Bounds: each loop below is one turn per operation of the history or of the order, and a
// history holds at most 60,000 operations.

/**
 * The forms a sentence takes. 'lost-write' is a write that was lost as far as the clients can tell:
 * its sentence gives the facts and not the word.
 */
export type Shape =
  'stale-read' | 'lost-write' | 'failed-change-happened' | 'impossible-value' | 'unexplained';
export interface Explanation {
  readonly shape: Shape;
  readonly sentence: string;
  /** The latest of the answers the sentence names: by then the history shows the violation. */
  readonly at: Micros;
}

/** A client, whose id comes after the servers': c1, c2, .... */
function clientName(node: NodeId, servers: number): string {
  return `c${String(node - servers + 1)}`;
}

/** An operation of the history; a position the checker gave is always in it. */
function at(history: readonly Operation[], position: number): Operation {
  const operation = history[position];
  assert(operation !== undefined, 'a position the checker gives is in the history');
  return operation;
}

/** When the client heard its answer: "3.204500 s". The checker names only answered operations. */
function heard(operation: Operation): string {
  assert(operation.completedAt !== null, 'an operation in a sentence was answered');
  return `${seconds(operation.completedAt)} s`;
}

/** The latest answer of the operations a sentence names, each of which was answered. */
function lastHeard(...named: readonly Operation[]): Micros {
  let last: Micros | null = null;
  // One turn per operation the sentence names: two at most.
  for (const { completedAt } of named) {
    assert(completedAt !== null, 'an operation in a sentence was answered');
    if (last === null || completedAt > last) {
      last = completedAt;
    }
  }
  assert(last !== null, 'a sentence names at least one answer');
  return last;
}

/** What set a value: "write of x = 37", "change of x to 37". */
function setting(op: Op): string {
  if (op.kind === 'write') {
    return `write of ${op.key} = ${String(op.value)}`;
  }
  assert(op.kind === 'cas', 'only a write or a change sets a value');
  return `change of ${op.key} to ${String(op.to)}`;
}

/** What an operation asked and heard: "read of x = 21", "change of x from 21 to 37". */
function doing(operation: Operation): string {
  const { op, result } = operation;
  switch (op.kind) {
    case 'read': {
      const seen = result?.kind === 'read' ? result.value : null;
      return seen === null
        ? `read of ${op.key} as never written`
        : `read of ${op.key} = ${String(seen)}`;
    }
    case 'write':
      return `write of ${op.key} = ${String(op.value)}`;
    case 'cas':
      return `change of ${op.key} from ${String(op.from)} to ${String(op.to)}`;
    default:
      return unreachable(op);
  }
}

/** The value an operation would put in its key: a write's value, a change's new one; none for a read. */
function written(op: Op): number | null {
  switch (op.kind) {
    case 'write':
      return op.value;
    case 'cas':
      return op.to;
    case 'read':
      return null;
    default:
      return unreachable(op);
  }
}

/**
 * The order played on a register: every value the key held along it, null first, and the
 * positions of the operations that set it, in the order's order.
 */
function played(
  history: readonly Operation[],
  key: Key,
  order: readonly number[],
): { readonly held: ReadonlySet<number | null>; readonly setters: readonly number[] } {
  const held = new Set<number | null>([null]);
  const setters: number[] = [];
  let store: Store = emptyStore();
  for (const position of order) {
    const applied = applyOp(store, at(history, position).op);
    if (applied.store[key] !== store[key]) {
      setters.push(position);
      held.add(applied.store[key]);
    }
    store = applied.store;
  }
  return { held, setters };
}

/** When the operation was acknowledged as having set its value, or null if it never was. */
function acknowledgedAt(operation: Operation): number | null {
  const { completedAt, result } = operation;
  return result?.kind === 'written' || (result?.kind === 'cas' && result.swapped)
    ? completedAt
    : null;
}

/** Whether the operation was acknowledged as having set its value by `time`. */
function acknowledgedBy(operation: Operation, time: number): boolean {
  const acknowledged = acknowledgedAt(operation);
  return acknowledged !== null && acknowledged <= time;
}

/** Whether a read of the key answered by `time` saw `value`: then the write of it had taken effect. */
function seenBy(
  history: readonly Operation[],
  key: Key,
  value: number | null,
  time: number,
): boolean {
  return history.some(
    ({ op, result, completedAt }) =>
      op.key === key &&
      result?.kind === 'read' &&
      result.value === value &&
      completedAt !== null &&
      completedAt <= time,
  );
}

/**
 * By when the history itself shows each value of the key to have been set, whatever order the
 * search chose: the earliest of the answer to the write or change that set it and the answers to
 * the reads that saw it. A value set by the time a newer one was asked for is older than it. This
 * rests on the clients' values being unique (src/engine/clients/client.ts makes each from the
 * client's id and its request's number): a value is set by one operation at most, and once
 * overwritten it never comes back. So either of these is a proof, since each rests only on when
 * operations were asked for and acknowledged, and on a value read having been written by then:
 * (a) the operation that set it was acknowledged at or before the newer one was asked for;
 * (b) a read of it was answered at or before the newer one was asked for.
 * A read of the newer value asked for after a read of the older is not one: that read may itself
 * be the stale one, and a stale read is the very fault a sentence reports.
 */
function shownSet(history: readonly Operation[], key: Key): ReadonlyMap<number, number> {
  const by = new Map<number, number>();
  for (const operation of history) {
    const { op, result, completedAt } = operation;
    if (op.key !== key) {
      continue;
    }
    const value = result?.kind === 'read' ? result.value : written(op);
    const shownAt = result?.kind === 'read' ? completedAt : acknowledgedAt(operation);
    if (value !== null && shownAt !== null && shownAt < (by.get(value) ?? Infinity)) {
      by.set(value, shownAt);
    }
  }
  return by;
}

/**
 * Whether a write or change which had taken effect, and which the witness at `first` did not see,
 * was lost as far as the clients can tell: nobody was shown it again, though somebody who asked
 * should have been. The run must be over: until then a later read may still see it. A later answer
 * is one to an operation asked for after the witness, or answered after it, since the sentence
 * gives answer times. Then two things are needed:
 * (a) every later answer that shows what the key held, a read's value or the value a change found
 *     and replaced, shows nothing or a value set before this one. Any other may be this value, or
 *     may have been written after it, and then this one was overwritten, not lost;
 * (b) one such read was asked for once the witness had been answered, and was answered before
 *     anything that could have overwritten this value was asked for. An operation never answered,
 *     or told that its change did not happen, could have.
 */
function wasLost(
  history: readonly Operation[],
  first: number,
  setter: Operation,
  olderThanIt: (value: number) => boolean,
): boolean {
  const { op: asked, completedAt: witnessHeard } = at(history, first);
  assert(witnessHeard !== null, 'the witness was answered');
  let confirmedAt: number | null = null;
  let overwrittenFrom: number | null = null;
  for (const [position, operation] of history.entries()) {
    const { op, result, invokedAt, completedAt } = operation;
    if (op.key !== asked.key || operation === setter || position === first) {
      continue;
    }
    const value = written(op);
    if (
      value !== null &&
      !olderThanIt(value) &&
      (completedAt === null || completedAt > setter.invokedAt) &&
      (overwrittenFrom === null || invokedAt < overwrittenFrom)
    ) {
      overwrittenFrom = invokedAt;
    }
    if (completedAt === null || (position < first && completedAt <= witnessHeard)) {
      continue;
    }
    if (op.kind === 'cas' && acknowledgedAt(operation) !== null && !olderThanIt(op.from)) {
      return false;
    }
    if (result?.kind === 'read') {
      if (result.value !== null && !olderThanIt(result.value)) {
        return false;
      }
      if (invokedAt >= witnessHeard && (confirmedAt === null || completedAt < confirmedAt)) {
        confirmedAt = completedAt;
      }
    }
  }
  return confirmedAt !== null && (overwrittenFrom === null || confirmedAt <= overwrittenFrom);
}

/** How a write or change is shown to have taken effect, in the words of each sentence. */
interface TookEffect {
  readonly setter: Operation;
  /** "after c1's write of x = 37 had been acknowledged at 3.101200 s" */
  readonly after: string;
  /** "c1's write of x = 37 was acknowledged at 3.101200 s" */
  readonly effect: string;
  /** The answers the words name: the setter's, if it was answered. */
  readonly named: readonly Operation[];
}

/** A write or change acknowledged before the witness was asked for. */
function acknowledgedEffect(setter: Operation, servers: number): TookEffect {
  const writer = `${clientName(setter.client, servers)}'s ${setting(setter.op)}`;
  return {
    setter,
    after: `after ${writer} had been acknowledged at ${heard(setter)}`,
    effect: `${writer} was acknowledged at ${heard(setter)}`,
    named: [setter],
  };
}

/**
 * A write or change without an answer, whose value a read had seen when the witness was asked for.
 * Until the run is over its answer may still come: only then was it never answered.
 */
function unansweredEffect(setter: Operation, servers: number, over: boolean): TookEffect {
  const answer = over ? 'was never answered' : 'is not answered yet';
  const writer = `${clientName(setter.client, servers)}'s ${setting(setter.op)}, which ${answer},`;
  return {
    setter,
    after: `after ${writer} had taken effect`,
    effect: `${writer} had taken effect`,
    named: [],
  };
}

/**
 * The write or change of the key acknowledged last by `time` (when the witness was asked for) that
 * `shownNewer` says is newer than the value the witness saw; at an equal time the later in the
 * history. It is the most recent proof that the read is stale, from the history alone.
 */
function lastShownNewer(
  history: readonly Operation[],
  key: Key,
  time: number,
  shownNewer: (newer: Operation) => boolean,
): Operation | undefined {
  let found: Operation | undefined;
  let foundAt: number | null = null;
  for (const operation of history) {
    const acknowledged = acknowledgedAt(operation);
    if (
      operation.op.key === key &&
      acknowledged !== null &&
      acknowledged <= time &&
      (foundAt === null || foundAt <= acknowledged) &&
      shownNewer(operation)
    ) {
      found = operation;
      foundAt = acknowledged;
    }
  }
  return found;
}

/**
 * Why no order of the operations on one key explains what the clients heard, in one sentence.
 * `over` says whether the run has ended, by time or by events, so that nothing more can be heard.
 */
export function explain(
  history: readonly Operation[],
  blocked: Blocked,
  servers: number,
  over: boolean,
): Explanation {
  const { key, order, value, stuck } = blocked;
  // The checker gives the stuck operations in history order.
  const [earliest] = stuck;
  assert(earliest !== undefined, 'the checker names at least one operation that does not fit');
  const first = stuck.find((position) => at(history, position).result?.kind === 'read') ?? earliest;
  const witness = at(history, first);
  const who = clientName(witness.client, servers);
  const unexplained: Explanation = {
    shape: 'unexplained',
    sentence: `No order of the operations on ${key} explains ${who}'s ${doing(witness)} at ${heard(witness)}.`,
    at: lastHeard(witness),
  };
  if (witness.result?.kind !== 'read') {
    return unexplained;
  }
  const seen = witness.result.value;

  // A change its client was told had failed, whose new value the witness saw.
  for (const operation of history) {
    const { op, result } = operation;
    const toldFailed = result?.kind === 'cas' && !result.swapped;
    if (op.kind === 'cas' && op.key === key && op.to === seen && toldFailed) {
      return {
        shape: 'failed-change-happened',
        sentence: `${clientName(operation.client, servers)} was told at ${heard(operation)} that its change of ${key} from ${String(op.from)} to ${String(op.to)} did not happen, but ${who} read ${key} = ${String(seen)} at ${heard(witness)}.`,
        at: lastHeard(operation, witness),
      };
    }
  }

  // A value no operation ever wrote.
  if (
    seen !== null &&
    !history.some((operation) => operation.op.key === key && written(operation.op) === seen)
  ) {
    return {
      shape: 'impossible-value',
      sentence: `${who} read ${key} = ${String(seen)} at ${heard(witness)}, a value nobody wrote.`,
      at: lastHeard(witness),
    };
  }

  // The newest write along the order, if the history shows it had taken effect before the witness
  // was asked for: it was acknowledged by then, or it has no answer (the order may hold such an
  // operation) and a read answered by then saw its value.
  const { held, setters } = played(history, key, order);
  const newestAt = setters.at(-1);
  const newest = newestAt === undefined ? undefined : at(history, newestAt);
  const tookEffect =
    newest === undefined
      ? undefined
      : acknowledgedBy(newest, witness.invokedAt)
        ? acknowledgedEffect(newest, servers)
        : newest.completedAt === null && seenBy(history, key, value, witness.invokedAt)
          ? unansweredEffect(newest, servers, over)
          : undefined;

  // Nothing, after a write had taken effect: the last one along the order acknowledged by the
  // time the witness was asked for, or else the newest if the history shows it took effect.
  if (seen === null) {
    const acknowledged = setters.findLast((position) =>
      acknowledgedBy(at(history, position), witness.invokedAt),
    );
    if (acknowledged !== undefined) {
      const earlier = at(history, acknowledged);
      return {
        shape: 'impossible-value',
        sentence: `${who} read ${key} as never written at ${heard(witness)}, after ${clientName(earlier.client, servers)}'s ${setting(earlier.op)} had been acknowledged at ${heard(earlier)}.`,
        at: lastHeard(earlier, witness),
      };
    }
    return tookEffect === undefined
      ? unexplained
      : {
          shape: 'impossible-value',
          sentence: `${who} read ${key} as never written at ${heard(witness)}, ${tookEffect.after}.`,
          at: lastHeard(witness, ...tookEffect.named),
        };
  }

  // Otherwise the witness saw an older value after a newer one had taken effect. First the newest
  // along the order, if the key held `seen` before it there. But the order is only one the search
  // chose: if the write of `seen` overlapped the newest, it may have come last, and then the read
  // was not stale and the newest was overwritten, not lost. So the history itself must show `seen`
  // older. Failing that, the last write or change acknowledged before the witness was asked for
  // that the history alone shows newer than `seen`.
  const setBy = shownSet(history, key);
  const older = (value: number, newer: Operation): boolean =>
    written(newer.op) !== value && (setBy.get(value) ?? Infinity) <= newer.invokedAt;
  const shownNewer = (newer: Operation): boolean => older(seen, newer);
  const byOrder =
    tookEffect !== undefined && seen !== value && held.has(seen) && shownNewer(tookEffect.setter)
      ? tookEffect
      : undefined;
  const byHistory =
    byOrder === undefined ? lastShownNewer(history, key, witness.invokedAt, shownNewer) : undefined;
  const shown =
    byOrder ?? (byHistory === undefined ? undefined : acknowledgedEffect(byHistory, servers));
  if (shown === undefined) {
    return unexplained;
  }
  const { setter } = shown;
  if (over && wasLost(history, first, setter, (value) => older(value, setter))) {
    return {
      shape: 'lost-write',
      sentence: `${shown.effect}, but ${who} read ${key} = ${String(seen)} at ${heard(witness)}, and no later read saw ${String(written(setter.op))}.`,
      at: lastHeard(witness, ...shown.named),
    };
  }
  return {
    shape: 'stale-read',
    sentence: `${who} read ${key} = ${String(seen)} at ${heard(witness)}, ${shown.after}.`,
    at: lastHeard(witness, ...shown.named),
  };
}
