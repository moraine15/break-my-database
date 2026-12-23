import { describe, expect, it } from 'vitest';
import { createInvariants } from '../../../src/engine/check/invariants.ts';
import type { Invariants, ServerView } from '../../../src/engine/check/invariants.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import { append, emptyLog, entryAt, keepUpTo } from '../../../src/engine/raft/log.ts';
import type { Log } from '../../../src/engine/raft/log.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Entry } from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';

const SERVERS = 5;

const noop = (of: number): Entry => ({ term: term(of), command: { kind: 'noop' } });
/** A client request: entries with different numbers are different entries. */
const put = (of: number, number: number): Entry => ({
  term: term(of),
  command: {
    kind: 'request',
    client: n(5),
    number,
    op: { kind: 'write', key: 'x', value: number },
  },
});
const logWith = (...entries: Entry[]): Log => entries.reduce(append, emptyLog());
/** A log of fresh no-op entries of the given terms. */
const logOf = (...terms: number[]): Log => logWith(...terms.map(noop));
const entryOf = (log: Log, at: number): Entry => entryAt(log, index(at));

const follower = (of: number, log: Log, commit: number): ServerView => ({
  up: true,
  role: 'follower',
  term: term(of),
  log,
  commitIndex: index(commit),
});
const leader = (of: number, log: Log, commit: number): ServerView => ({
  up: true,
  role: 'leader',
  term: term(of),
  log,
  commitIndex: index(commit),
});
const down = (log: Log): ServerView => ({ up: false, log });

interface Cluster {
  readonly invariants: Invariants;
  /** Sets the server's view and checks it, at `time` microseconds. */
  readonly touch: (
    node: NodeId,
    next: ServerView,
    acknowledged?: number[],
    time?: number,
  ) => unknown[];
}

/** Five servers as `boot` makes them, and a checker that reads them. */
function cluster(): Cluster {
  const invariants = createInvariants(SERVERS);
  const views: ServerView[] = Array.from({ length: SERVERS }, () => follower(0, emptyLog(), 0));
  const view = (node: NodeId): ServerView => {
    const found = views[node];
    if (found === undefined) {
      throw new Error('no such server');
    }
    return found;
  };
  return {
    invariants,
    touch: (node, next, acknowledged = [], time = 1_000) => {
      views[node] = next;
      return [...invariants.check(micros(time), node, view, acknowledged.map(index))];
    },
  };
}

describe('the invariants', () => {
  it('finds nothing in an orderly history', () => {
    const { invariants, touch } = cluster();
    const found: unknown[] = [];
    const one = logWith(noop(1));
    const two = append(one, put(1, 1));
    const three = append(two, put(1, 2));
    found.push(...touch(n(0), leader(1, one, 0)));
    for (const node of [n(1), n(2), n(3), n(4)]) {
      found.push(...touch(node, follower(1, one, 0)));
    }
    found.push(...touch(n(0), leader(1, two, 0)));
    found.push(...touch(n(1), follower(1, two, 0)));
    found.push(...touch(n(2), follower(1, two, 0)));
    found.push(...touch(n(0), leader(1, two, 2), [2]));
    found.push(...touch(n(1), follower(1, two, 2)));
    found.push(...touch(n(2), down(two)));
    found.push(...touch(n(2), follower(1, two, 0)));
    found.push(...touch(n(3), follower(1, three, 0)));
    found.push(...touch(n(4), follower(1, three, 0)));
    found.push(...touch(n(0), leader(1, three, 3), [3]));
    found.push(...touch(n(2), follower(1, three, 3)));
    found.push(...touch(n(3), follower(1, three, 3)));
    found.push(...touch(n(1), follower(1, three, 3)));
    expect(found).toEqual([]);
    expect(invariants.violations()).toEqual([]);
  });

  it('reports two leaders of one term', () => {
    const { invariants, touch } = cluster();
    expect(touch(n(1), leader(7, emptyLog(), 0))).toEqual([]);
    const expected = {
      invariant: 'one-leader-per-term',
      at: micros(5_000),
      detail: 'n2 and n4 both led term 7',
    };
    expect(touch(n(3), leader(7, emptyLog(), 0), [], 5_000)).toEqual([expected]);
    expect(invariants.violations()).toEqual([expected]);
  });

  it('lets the same server be seen leading a term again', () => {
    const { invariants, touch } = cluster();
    touch(n(1), leader(7, emptyLog(), 0));
    touch(n(2), follower(7, emptyLog(), 0));
    expect(touch(n(1), leader(7, emptyLog(), 0))).toEqual([]);
    expect(invariants.violations()).toEqual([]);
  });

  it('reports logs that match at a position and differ before it', () => {
    const { touch } = cluster();
    const [a, b, c, d, other] = [put(1, 1), put(1, 2), put(2, 3), put(2, 4), put(2, 5)];
    expect(touch(n(0), follower(2, logWith(a, b, c), 0))).toEqual([]);
    expect(touch(n(1), follower(2, logWith(a, d, other), 0))).toEqual([
      {
        invariant: 'log-matching',
        at: micros(1_000),
        detail:
          "n2's log matches an earlier log at position 3, term 2, and differs from it there or just before",
      },
    ]);
  });

  it('accepts two logs that differ where their terms differ', () => {
    const { invariants, touch } = cluster();
    const [a, b, d] = [put(1, 1), put(1, 2), put(2, 4)];
    touch(n(0), follower(2, logWith(a, b), 0));
    expect(touch(n(1), follower(2, logWith(a, d), 0))).toEqual([]);
    expect(invariants.violations()).toEqual([]);
  });

  it('reports two commands applied at one position', () => {
    const { touch } = cluster();
    const [a, b, d] = [put(1, 1), put(1, 2), put(2, 4)];
    expect(touch(n(0), follower(2, logWith(a, b), 2))).toEqual([]);
    expect(touch(n(1), follower(2, logWith(a, d), 2))).toEqual([
      {
        invariant: 'state-machine-safety',
        at: micros(1_000),
        detail: 'n2 applied a different command at position 2',
      },
    ]);
  });

  it("checks a restarted server's log again from the start", () => {
    const { invariants, touch } = cluster();
    const log = logWith(put(1, 1), put(1, 2));
    touch(n(1), follower(1, log, 2));
    expect(touch(n(1), down(log))).toEqual([]);
    expect(touch(n(1), follower(1, log, 0))).toEqual([]);
    expect(touch(n(1), follower(1, log, 2))).toEqual([]);
    expect(invariants.violations()).toEqual([]);

    const other = logWith(put(3, 7), put(3, 8));
    touch(n(1), down(log));
    touch(n(1), follower(3, log, 0));
    expect(touch(n(1), follower(3, other, 2))).toEqual([
      {
        invariant: 'state-machine-safety',
        at: micros(1_000),
        detail: 'n2 applied a different command at position 1',
      },
    ]);
  });

  it('reports a leader elected without a committed entry', () => {
    const { touch } = cluster();
    const log = logOf(1, 1, 4);
    expect(touch(n(0), leader(4, log, 3))).toEqual([]);
    expect(touch(n(4), leader(5, keepUpTo(log, index(2)), 0))).toEqual([
      {
        invariant: 'leader-completeness',
        at: micros(1_000),
        detail: 'n5 leads term 5 without the committed entry at position 3',
      },
    ]);
  });

  it('lets a late leader of an older term be', () => {
    const { invariants, touch } = cluster();
    const log = logOf(1, 6);
    expect(touch(n(0), leader(6, log, 2))).toEqual([]);
    // The candidate's last vote of term 5 arrived after term 6 had committed position 2.
    const late = append(keepUpTo(log, index(1)), noop(5));
    expect(touch(n(2), leader(5, late, 0))).toEqual([]);
    // Rule 4(b) asks only leaders of a later term: term 5 need not hold what term 6 commits.
    expect(touch(n(0), leader(6, append(log, noop(6)), 3))).toEqual([]);
    expect(invariants.violations()).toEqual([]);
  });

  it("reports an entry committed behind a later leader's back", () => {
    const { touch } = cluster();
    const base = logOf(1, 1);
    expect(touch(n(4), leader(5, base, 0))).toEqual([]);
    expect(touch(n(0), follower(4, append(base, noop(4)), 3))).toEqual([
      {
        invariant: 'leader-completeness',
        at: micros(1_000),
        detail: 'n5 leads term 5 without the committed entry at position 3',
      },
    ]);
  });

  it('reports an acknowledged write that left a majority', () => {
    const { touch } = cluster();
    const log = logWith(noop(1), put(1, 1));
    touch(n(1), follower(1, log, 0));
    touch(n(2), follower(1, log, 0));
    expect(touch(n(0), leader(1, log, 2), [2])).toEqual([]);
    const shorter = logWith(entryOf(log, 1));
    expect(touch(n(1), follower(1, shorter, 0))).toEqual([
      {
        invariant: 'acknowledged-write-kept',
        at: micros(1_000),
        detail: 'the write acknowledged at position 2 is on 2 of 5 servers',
      },
    ]);
  });

  it('reports an acknowledgement that never had a majority', () => {
    const { touch } = cluster();
    const log = logWith(noop(1), put(1, 1));
    touch(n(1), follower(1, log, 0));
    expect(touch(n(0), leader(1, log, 2), [2])).toEqual([
      {
        invariant: 'acknowledged-write-kept',
        at: micros(1_000),
        detail: 'the write acknowledged at position 2 is on 2 of 5 servers',
      },
    ]);
  });

  it('keeps the first violation of each rule', () => {
    const { invariants, touch } = cluster();
    touch(n(1), leader(7, emptyLog(), 0));
    expect(touch(n(3), leader(7, emptyLog(), 0))).toHaveLength(1);
    touch(n(1), leader(8, emptyLog(), 0));
    expect(touch(n(3), leader(8, emptyLog(), 0))).toEqual([]);
    expect(invariants.violations()).toHaveLength(1);
  });

  it('goes back to a snapshot', () => {
    const { invariants, touch } = cluster();
    touch(n(1), leader(7, emptyLog(), 0));
    const snapshot = invariants.snapshot();
    const first = touch(n(3), leader(7, emptyLog(), 0), [], 2_000);
    expect(first).toHaveLength(1);
    invariants.restore(snapshot);
    expect(invariants.violations()).toEqual([]);
    expect(touch(n(3), leader(7, emptyLog(), 0), [], 2_000)).toEqual(first);
    expect(invariants.violations()).toEqual(first);
  });
});
