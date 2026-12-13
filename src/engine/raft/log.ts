import { assert } from '../assert.ts';
import { index, term } from './types.ts';
import type { Entry, Index, Term } from './types.ts';

// A server is a value that never changes, so every append makes a new log. Copying the
// entries each time would cost a run about 400 MB of garbage, and a snapshot for time travel
// must keep older versions alive. So a log is a length over an array that it may share with the
// versions it grew from.
//
// One rule makes sharing safe: an entry below any version's length is never written again.
// `append` writes only at the end of `shared`, and only when this version is the longest one
// (its length equals the array's); anything else copies first. Every version therefore stays
// exactly what it was. The bound: a log grows by one entry for each client request delivered
// or election held at the least, so it never passes the 60,000 events of a run.

/**
 * A log as a value. `shared` may be longer than `length` and is read by this file only: a log is
 * the first `length` entries of it.
 */
export interface Log {
  readonly shared: Entry[];
  readonly length: number;
}

export function emptyLog(): Log {
  return { shared: [], length: 0 };
}

export function lastIndex(log: Log): Index {
  return index(log.length);
}

/** The term of the entry at `at`; the position before the first entry has term 0 (paper, Figure 2). */
export function termAt(log: Log, at: Index): Term {
  assert(at <= log.length, 'no such position');
  return at === 0 ? term(0) : entryAt(log, at).term;
}

export function entryAt(log: Log, at: Index): Entry {
  assert(at >= 1 && at <= log.length, 'no such position');
  const found = log.shared[at - 1];
  assert(found !== undefined, 'no such position');
  return found;
}

export function append(log: Log, entry: Entry): Log {
  if (log.length === log.shared.length) {
    log.shared.push(entry);
    return { shared: log.shared, length: log.length + 1 };
  }
  const shared = log.shared.slice(0, log.length);
  shared.push(entry);
  return { shared, length: log.length + 1 };
}

/** The first `last` entries: what a follower keeps when a leader's log disagrees with its own. */
export function keepUpTo(log: Log, last: Index): Log {
  assert(last <= log.length, 'no such position');
  return { shared: log.shared, length: last };
}

/** Up to `limit` entries starting at `from`, as an array of their own; none when `from` is past the end. */
export function entriesFrom(log: Log, from: Index, limit: number): readonly Entry[] {
  assert(from >= 1, 'no such position');
  return log.shared.slice(from - 1, Math.min(from - 1 + limit, log.length));
}

/**
 * True when `newer` is `older` with nothing removed or replaced, only entries added (or none).
 * It answers without reading the entries, so false can also mean "cannot tell".
 */
export function grewFrom(newer: Log, older: Log): boolean {
  return newer.shared === older.shared && newer.length >= older.length;
}
