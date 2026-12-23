import { assert, unreachable } from '../assert.ts';
import type { Operation } from '../clients/history.ts';
import { applyOp, emptyStore, KEYS } from '../kv/store.ts';
import type { Key, Result, Store } from '../kv/store.ts';

// The client-level test: could a single-machine store have produced what the clients saw? That
// is, is there one order of the answered operations that keeps real time (an operation answered
// before another was invoked comes first) and that the store, applying them one by one, answers
// exactly as they were answered?
//
// Each key is checked by itself. An operation touches one key, so the whole history has such an
// order exactly when each key's operations do (Horn and Kroening, "Faster linearizability checking
// via P-compositionality"); three small searches cost far less than one large one.
//
// For one key the search is Lowe's ("Testing for linearizability", the just-in-time search that
// Wing and Gong began, with memoisation). The invocations and answers, in time order, form a list.
// An operation whose invocation comes before the first answer still in the list could be next. The
// search places one that the store accepts, takes its two events out of the list and goes on; when
// none fits, it puts the last one placed back and tries the one after it. A pair (operations
// placed, value) that was searched once is never searched again: what is left to place, and from
// which value, is all the rest of the search depends on.
//
// Why it stays short: clients write unique values, so a read that saw v fits only just after the
// one write that wrote v (or before any write, for null). Of the few operations that could come
// next, most do not fit, and the search seldom has more than one way to go.
//
// Bounds: a history holds at most 60,000 operations (one per event of a run). The search makes at
// most `budget` placement attempts over all keys; each loop below says its own bound. The memory
// of visited pairs holds at most one pair per attempt.

export const DEFAULT_BUDGET = 2_000_000; // search steps over all keys

/** What the search found for one key that cannot be explained. */
export interface Blocked {
  readonly key: Key;
  /**
   * The longest order of this key's operations the search found that a single register could have
   * produced, as positions in the history given.
   */
  readonly order: readonly number[];
  /** The value the register holds after that order; null if never written. */
  readonly value: number | null;
  /**
   * The answered operations that could come next by time, none of which fits: positions in the
   * history. At least one.
   */
  readonly stuck: readonly number[];
}

export type Linearizability =
  | { readonly kind: 'linearizable'; readonly operations: number; readonly steps: number }
  | { readonly kind: 'violation'; readonly blocked: Blocked; readonly steps: number }
  | { readonly kind: 'undecided'; readonly steps: number };

/**
 * Where an event falls among the events of its instant. An answer at time t comes before an
 * invocation at t, so an operation answered at t comes before one invoked at t. An operation
 * invoked and answered at the same t keeps its invocation before its answer, between the two;
 * two such operations at one t overlap, since neither can come wholly before the other.
 */
const ANSWER_OF_EARLIER = 0;
const INVOCATION_OF_INSTANT = 1;
const ANSWER_OF_INSTANT = 2;
const INVOCATION = 3;

/** For an operation without an answer: it may take effect at any time after its invocation, or never. */
const NO_ANSWER = -1;

/** One key's operations, numbered in the order of their invocations, and their events in time order. */
interface KeyHistory {
  readonly key: Key;
  /** By operation number. Unanswered reads are left out: they change nothing and answer nothing. */
  readonly operations: readonly Operation[];
  /** Each operation's position in the history given, by operation number. */
  readonly positions: readonly number[];
  readonly answered: number;
  /**
   * The events are list nodes 1 to `events`, in time order; node 0 is the head of the list and
   * node `events` + 1 its tail. The operation of each node; -1 for the head and the tail.
   */
  readonly events: number;
  readonly operationOf: Int32Array;
  /** By operation number. */
  readonly invocationNode: Int32Array;
  /** By operation number; NO_ANSWER for an operation that was never answered. */
  readonly answerNode: Int32Array;
}

type KeyAnswer =
  | { readonly kind: 'linearizable'; readonly steps: number }
  | { readonly kind: 'violation'; readonly blocked: Blocked; readonly steps: number }
  | { readonly kind: 'undecided'; readonly steps: number };

/** A pair (operations placed, value) the search has been to. */
interface Visited {
  /**
   * The set, kept short: every operation numbered below 32 `low` is placed, and `words` holds the
   * bits from word `low` to the word of the highest operation placed; none above it is placed.
   */
  readonly low: number;
  readonly words: Uint32Array;
  readonly value: number | null;
}

const HEAD = 0;

/** Reads a table or list of the search; an index outside it is a mistake in this file. */
function cell(table: Int32Array | Uint32Array | readonly number[], at: number): number {
  const value = table[at];
  assert(value !== undefined, 'the search reads inside its tables');
  return value;
}

function isAnswered(operation: Operation): boolean {
  return operation.completedAt !== null && operation.result !== null;
}

/** The answer's time; never before the invocation, even in a history that says otherwise. */
function answeredAt(operation: Operation): number {
  return operation.completedAt === null
    ? operation.invokedAt
    : Math.max(operation.completedAt, operation.invokedAt);
}

function invocationRank(operation: Operation): number {
  return isAnswered(operation) && answeredAt(operation) === operation.invokedAt
    ? INVOCATION_OF_INSTANT
    : INVOCATION;
}

function sameResult(expected: Result, given: Result): boolean {
  switch (expected.kind) {
    case 'read':
      return given.kind === 'read' && given.value === expected.value;
    case 'written':
      return given.kind === 'written';
    case 'cas':
      return given.kind === 'cas' && given.swapped === expected.swapped;
    default:
      return unreachable(expected);
  }
}

/** A finalizer from MurmurHash3: a bijection on 32-bit words that spreads every bit. */
function mix(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Each operation's share of a set's hash; distinct operations get distinct shares. */
const share = (operation: number): number => mix(operation + 1);

const NULL_HASH = 0x6a09e667;
const valueHash = (value: number | null): number => (value === null ? NULL_HASH : mix(value));

/**
 * Gathers one key's operations and lays out their events: one turn per operation of the history,
 * then a sort of this key's operations and one of their events, two at most per operation.
 */
function keyHistory(history: readonly Operation[], key: Key): KeyHistory {
  const positions: number[] = [];
  for (const [position, operation] of history.entries()) {
    if (operation.op.key === key && (operation.op.kind !== 'read' || isAnswered(operation))) {
      positions.push(position);
    }
  }
  const at = (position: number): Operation => {
    const operation = history[position];
    assert(operation !== undefined, 'a position is in the history');
    return operation;
  };
  // Numbered by invocation: by time, by rank at that instant, then by position.
  positions.sort((a, b) => {
    const [first, second] = [at(a), at(b)];
    return (
      first.invokedAt - second.invokedAt || invocationRank(first) - invocationRank(second) || a - b
    );
  });
  const operations = positions.map(at);
  const count = operations.length;

  // An event is an operation's number, times two, plus 1 for its answer.
  const order: number[] = [];
  let answered = 0;
  for (const [number, operation] of operations.entries()) {
    order.push(2 * number);
    if (isAnswered(operation)) {
      order.push(2 * number + 1);
      answered += 1;
    }
  }
  const time = (event: number): number => {
    const operation = operations[event >>> 1];
    assert(operation !== undefined, 'an event belongs to an operation');
    return (event & 1) === 0 ? operation.invokedAt : answeredAt(operation);
  };
  const rank = (event: number): number => {
    const operation = operations[event >>> 1];
    assert(operation !== undefined, 'an event belongs to an operation');
    if ((event & 1) === 0) {
      return invocationRank(operation);
    }
    return answeredAt(operation) === operation.invokedAt ? ANSWER_OF_INSTANT : ANSWER_OF_EARLIER;
  };
  // An operation's two events never tie: they differ in time or in rank. Others tie by number.
  order.sort((a, b) => time(a) - time(b) || rank(a) - rank(b) || (a >>> 1) - (b >>> 1));

  const events = order.length;
  const operationOf = new Int32Array(events + 2).fill(-1);
  const invocationNode = new Int32Array(count);
  const answerNode = new Int32Array(count).fill(NO_ANSWER);
  for (const [place, event] of order.entries()) {
    const node = place + 1;
    const number = event >>> 1;
    operationOf[node] = number;
    if ((event & 1) === 0) {
      invocationNode[number] = node;
    } else {
      answerNode[number] = node;
    }
  }
  return { key, operations, positions, answered, events, operationOf, invocationNode, answerNode };
}

/**
 * Whether the pair is new, remembering it if so. `bits` is the set as it is now, `low` the word of
 * the lowest operation not placed and `high` the word of the highest placed. At most one turn per
 * pair remembered under the same hash, and one per word kept.
 */
function remember(
  memory: Map<number, Visited[]>,
  hash: number,
  bits: Uint32Array,
  low: number,
  high: number,
  value: number | null,
): boolean {
  const length = Math.max(high + 1 - low, 0);
  const known = memory.get(hash);
  if (known !== undefined) {
    for (const visited of known) {
      if (visited.value !== value || visited.low !== low || visited.words.length !== length) {
        continue;
      }
      let same = true;
      for (let word = 0; word < length && same; word += 1) {
        same = cell(visited.words, word) === cell(bits, low + word);
      }
      if (same) {
        return false;
      }
    }
  }
  const visited: Visited = { low, words: bits.slice(low, low + length), value };
  if (known === undefined) {
    memory.set(hash, [visited]);
  } else {
    known.push(visited);
  }
  return true;
}

/**
 * The operations that could come next once `order` is placed, by time: those not placed, answered,
 * and invoked before the first answer of an operation not placed. Positions in the history, in
 * order. One turn per event and one per operation.
 *
 * Asked of the longest order the search held, none of them fits: a fit would have made a longer
 * order, or been refused only because a pair one longer had been visited already. For the same
 * reason no unanswered operation could come next there, since one always fits.
 */
function stuckAfter(keyed: KeyHistory, order: readonly number[]): number[] {
  const placed = new Uint8Array(keyed.operations.length);
  for (const number of order) {
    placed[number] = 1;
  }
  let firstAnswer = keyed.events + 1;
  for (let node = 1; node <= keyed.events; node += 1) {
    const number = cell(keyed.operationOf, node);
    if (placed[number] === 0 && cell(keyed.answerNode, number) === node) {
      firstAnswer = node;
      break;
    }
  }
  const stuck: number[] = [];
  for (let number = 0; number < keyed.operations.length; number += 1) {
    const position = keyed.positions[number];
    assert(position !== undefined, 'every operation has a position');
    if (
      placed[number] === 0 &&
      cell(keyed.answerNode, number) !== NO_ANSWER &&
      cell(keyed.invocationNode, number) < firstAnswer
    ) {
      stuck.push(position);
    }
  }
  return stuck.sort((a, b) => a - b);
}

/** The search for one key, making at most `budget` placement attempts. */
function searchKey(keyed: KeyHistory, budget: number): KeyAnswer {
  const { key, operations, operationOf, invocationNode, answerNode } = keyed;
  if (keyed.answered === 0) {
    return { kind: 'linearizable', steps: 0 };
  }
  const tail = keyed.events + 1;

  // The list of events not yet taken out, linked both ways so that an operation's two events are
  // taken out and put back in a few steps each. Put back in the reverse order they were taken out,
  // the links come back exactly as they were.
  const next = new Int32Array(keyed.events + 2);
  const previous = new Int32Array(keyed.events + 2);
  for (let node = 0; node <= tail; node += 1) {
    next[node] = node + 1;
    previous[node] = node - 1;
  }
  const unlink = (node: number): void => {
    const [before, after] = [cell(previous, node), cell(next, node)];
    next[before] = after;
    previous[after] = before;
  };
  const relink = (node: number): void => {
    next[cell(previous, node)] = node;
    previous[cell(next, node)] = node;
  };

  // The operations placed, a bit each, and a hash of that set kept up to date bit by bit.
  const bits = new Uint32Array((operations.length + 31) >>> 5);
  let setHash = 0;
  const toggle = (number: number): void => {
    bits[number >>> 5] = cell(bits, number >>> 5) ^ (1 << (number & 31));
    setHash = (setHash ^ share(number)) >>> 0;
  };
  const place = (number: number): void => {
    toggle(number);
    unlink(cell(invocationNode, number));
    const answer = cell(answerNode, number);
    if (answer !== NO_ANSWER) {
      unlink(answer);
    }
  };
  const unplace = (number: number): void => {
    const answer = cell(answerNode, number);
    if (answer !== NO_ANSWER) {
      relink(answer);
    }
    relink(cell(invocationNode, number));
    toggle(number);
  };

  const memory = new Map<number, Visited[]>();
  // The placements, with the store before each and the highest operation placed up to each.
  const stack: number[] = [];
  const before: Store[] = [];
  const highest: number[] = [];
  let store: Store = emptyStore();
  let placedAnswered = 0;
  // The longest order so far, and how many of its first placements the stack still shares; only
  // what changed is copied when the stack grows past it, so copying costs no more than pushing.
  const longest: number[] = [];
  let shared = 0;
  let longestValue: number | null = null;

  let steps = 0;
  let node = cell(next, HEAD);
  // Each turn is an attempt (at most `budget`) or takes back a placement (at most one per
  // attempt), and the last turn returns.
  for (let turn = 0; turn <= 2 * budget; turn += 1) {
    // While an answered operation is not placed its answer is in the list, and the walk from the
    // head meets it before the tail.
    assert(node !== tail, 'an answer is left in the list');
    const number = cell(operationOf, node);
    const operation = operations[number];
    assert(operation !== undefined, 'a node belongs to an operation');

    if (node === cell(invocationNode, number)) {
      // An operation invoked before the first answer left: it could be next.
      if (steps === budget) {
        return { kind: 'undecided', steps };
      }
      steps += 1;
      const applied = applyOp(store, operation.op);
      const given = isAnswered(operation) ? operation.result : null;
      if (given === null || sameResult(applied.result, given)) {
        place(number);
        const low =
          cell(next, HEAD) === tail ? operations.length : cell(operationOf, cell(next, HEAD));
        // Before the first placement nothing is placed, so this one is the highest.
        const high =
          stack.length === 0 ? number : Math.max(cell(highest, highest.length - 1), number);
        const value = applied.store[key];
        const hash = (setHash ^ valueHash(value)) >>> 0;
        if (remember(memory, hash, bits, low >>> 5, high >>> 5, value)) {
          stack.push(number);
          before.push(store);
          highest.push(high);
          store = applied.store;
          if (given !== null) {
            placedAnswered += 1;
            if (placedAnswered === keyed.answered) {
              return { kind: 'linearizable', steps };
            }
          }
          if (stack.length > longest.length) {
            longest.length = shared;
            for (let at = shared; at < stack.length; at += 1) {
              longest.push(cell(stack, at));
            }
            shared = stack.length;
            longestValue = value;
          }
          node = cell(next, HEAD);
          continue;
        }
        unplace(number);
      }
      node = cell(next, node);
    } else {
      // The first answer left: nothing invoked after it can come before it, and nothing before it
      // fits. The last placement was wrong; take it back and try the operation after it.
      const last = stack.pop();
      const restored = before.pop();
      if (last === undefined || restored === undefined) {
        return {
          kind: 'violation',
          steps,
          blocked: {
            key,
            order: longest.map((placed) => cell(keyed.positions, placed)),
            value: longestValue,
            stuck: stuckAfter(keyed, longest),
          },
        };
      }
      const taken = operations[last];
      assert(taken !== undefined, 'a placement is of an operation');
      highest.pop();
      store = restored;
      if (isAnswered(taken)) {
        placedAnswered -= 1;
      }
      unplace(last);
      shared = Math.min(shared, stack.length);
      node = cell(next, cell(invocationNode, last));
    }
  }
  assert(false, 'the search ends within its budget');
}

/**
 * Is there one order of all answered operations, consistent with real time, that a single-machine
 * store could have produced?
 */
export function checkLinearizable(
  history: readonly Operation[],
  budget: number = DEFAULT_BUDGET,
): Linearizability {
  assert(Number.isSafeInteger(budget) && budget >= 0, 'a budget is a whole number of steps');
  let steps = 0;
  let operations = 0;
  // Three keys; the budget is shared, so a key gets what the ones before it left.
  for (const key of KEYS) {
    const keyed = keyHistory(history, key);
    const answer = searchKey(keyed, budget - steps);
    steps += answer.steps;
    if (answer.kind === 'violation') {
      return { kind: 'violation', blocked: answer.blocked, steps };
    }
    if (answer.kind === 'undecided') {
      return { kind: 'undecided', steps };
    }
    operations += keyed.answered;
  }
  return { kind: 'linearizable', operations, steps };
}
