import { assert } from '../assert.ts';
import { MAX_NODES, nodeId } from '../kernel/units.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import { emptyLog, entryAt, grewFrom, lastIndex, termAt } from '../raft/log.ts';
import type { Log } from '../raft/log.ts';
import { index, term } from '../raft/types.ts';
import type { Entry, Index, Role, Term } from '../raft/types.ts';

// Raft's safety rules (paper, section 5 and Figure 3), watched from outside after every event that may have changed a server.
// The step function does not assert them: the planted bugs (raft/bugs.ts) break them on purpose, and
// this is what notices.
// Each rule looks only at what the event changed, so a check costs about as much as the event.
//
// Bounds: a run makes at most 60,000 log entries, so the checker remembers at most 60,000 pairs
// of (position, term), committed positions and acknowledged positions, and terms stay below
// 60,001 too. A run has 16 servers at most.

export type InvariantName =
  | 'one-leader-per-term'
  | 'log-matching'
  | 'state-machine-safety'
  | 'leader-completeness'
  | 'acknowledged-write-kept';

export interface Violation {
  readonly invariant: InvariantName;
  readonly at: Micros;
  readonly detail: string;
}

/** What the invariants may know of one server. For a server that is down, `log` is what its disk holds. */
export type ServerView =
  | {
      readonly up: true;
      readonly role: Role;
      readonly term: Term;
      readonly log: Log;
      readonly commitIndex: Index;
    }
  | { readonly up: false; readonly log: Log };

/** What the log held at one (position, term), and the term of the entry before it. */
interface Pair {
  readonly entry: Entry;
  readonly before: Term;
}

/** The entry first committed at a position, and the term of the server that committed it. */
interface Committed {
  readonly entry: Entry;
  readonly term: Term;
}

interface Acknowledged {
  readonly position: Index;
  readonly entry: Entry;
}

export interface InvariantsSnapshot {
  readonly last: readonly ServerView[];
  readonly leaders: ReadonlyMap<Term, NodeId>;
  readonly pairs: ReadonlyMap<number, Pair>;
  readonly committed: readonly Committed[];
  readonly acknowledged: readonly Acknowledged[];
  readonly violations: readonly Violation[];
}

export interface Invariants {
  /**
   * Called after every event that may have changed one server: a message or a timer it handled,
   * its crash, its restart. `view` reads any server as it is now. `acknowledged` holds the log
   * positions of the writes this server answered in this event. Returns what broke just now.
   */
  check(
    at: Micros,
    touched: NodeId,
    view: (node: NodeId) => ServerView,
    acknowledged: readonly Index[],
  ): readonly Violation[];
  /**
   * The first violation of each rule, in the order they happened: five at most. The list is the
   * checker's own and `restore` replaces it, so copy it to keep it.
   */
  violations(): readonly Violation[];
  snapshot(): InvariantsSnapshot;
  restore(snapshot: InvariantsSnapshot): void;
}

type Report = (invariant: InvariantName, detail: string) => void;

/** Positions and terms both stay below 60,001, so the key is exact and unique. */
const PAIR_KEY = 65_536;

const named = (node: number): string => `n${String(node + 1)}`;

/** The same object, or the same term and the same command: both no-ops, or one client's request. */
function sameEntry(a: Entry, b: Entry): boolean {
  if (a === b) {
    return true;
  }
  if (a.term !== b.term) {
    return false;
  }
  const [x, y] = [a.command, b.command];
  if (x.kind === 'noop' || y.kind === 'noop') {
    return x.kind === y.kind;
  }
  return x.client === y.client && x.number === y.number;
}

function holds(log: Log, at: number, entry: Entry): boolean {
  return at <= lastIndex(log) && sameEntry(entryAt(log, index(at)), entry);
}

/** 1. Election Safety (5.2): at most one leader per term. */
function oneLeaderPerTerm(
  leaders: Map<Term, NodeId>,
  touched: NodeId,
  now: ServerView,
  report: Report,
): void {
  if (!now.up || now.role !== 'leader') {
    return;
  }
  const first = leaders.get(now.term);
  if (first === undefined) {
    leaders.set(now.term, touched);
  } else if (first !== touched) {
    const [low, high] = first < touched ? [first, touched] : [touched, first];
    report(
      'one-leader-per-term',
      `${named(low)} and ${named(high)} both led term ${String(now.term)}`,
    );
  }
}

/**
 * 2. Log Matching (5.3). Every (position, term) seen in any log, at any time, must hold the same
 * entry with the same term before it. By induction on the position, two logs that agree at one
 * position then agree on everything before it.
 */
function logMatching(
  pairs: Map<number, Pair>,
  touched: NodeId,
  before: Log,
  now: Log,
  report: Report,
): void {
  // A log that only grew has nothing new below its old end. One turn per entry at most.
  const from = grewFrom(now, before) ? lastIndex(before) + 1 : 1;
  for (let at = from; at <= lastIndex(now); at += 1) {
    const entry = entryAt(now, index(at));
    const previous = termAt(now, index(at - 1));
    const key = at * PAIR_KEY + entry.term;
    const known = pairs.get(key);
    if (known === undefined) {
      pairs.set(key, { entry, before: previous });
    } else if (!sameEntry(known.entry, entry) || known.before !== previous) {
      report(
        'log-matching',
        `${named(touched)}'s log matches an earlier log at position ${String(at)}, term ${String(entry.term)}, and differs from it there or just before`,
      );
    }
  }
}

/**
 * 3. State Machine Safety (5.4.3): no two servers apply different commands at one position.
 * Committed positions are always 1 to some highest one, since every server walks up from 1.
 */
function stateMachineSafety(
  committed: Committed[],
  touched: NodeId,
  before: ServerView,
  now: ServerView,
  report: Report,
): void {
  if (!now.up) {
    return;
  }
  // A restart brings the commit index back to 0 and the server applies its log again.
  const applied = before.up && before.commitIndex <= now.commitIndex ? before.commitIndex : 0;
  for (let at = applied + 1; at <= now.commitIndex; at += 1) {
    const entry = entryAt(now.log, index(at));
    const known = committed[at - 1];
    if (known === undefined) {
      assert(at === committed.length + 1, 'committed positions are remembered in order');
      committed.push({ entry, term: now.term });
    } else if (!sameEntry(known.entry, entry)) {
      report(
        'state-machine-safety',
        `${named(touched)} applied a different command at position ${String(at)}`,
      );
    }
  }
}

/**
 * 4. Leader Completeness (5.4): a leader holds every entry committed in an earlier term. The paper
 * speaks only of leaders of later terms, and an older term can still be won: a candidate whose
 * last vote arrives late becomes leader after a later term has committed. So only positions
 * committed in a term below the leader's are asked of it. `newFrom` is the first position rule 3
 * remembered in this event.
 */
function leaderCompleteness(
  committed: readonly Committed[],
  newFrom: number,
  touched: NodeId,
  before: ServerView,
  now: ServerView,
  servers: number,
  view: (node: NodeId) => ServerView,
  report: Report,
): void {
  const missing = (leader: NodeId, leads: Term, at: number): void => {
    report(
      'leader-completeness',
      `${named(leader)} leads term ${String(leads)} without the committed entry at position ${String(at)}`,
    );
  };
  // (a) A server that has just become leader of its term holds what earlier terms committed.
  const newLeader =
    now.up &&
    now.role === 'leader' &&
    !(before.up && before.role === 'leader' && before.term === now.term);
  if (newLeader) {
    for (let at = 1; at <= committed.length; at += 1) {
      const known = committed[at - 1];
      assert(known !== undefined, 'committed positions are remembered in order');
      if (known.term < now.term && !holds(now.log, at, known.entry)) {
        missing(touched, now.term, at);
        break;
      }
    }
  }
  // (b) An entry just committed in term t is already held by every leader of a later term.
  for (let at = newFrom; at <= committed.length; at += 1) {
    const known = committed[at - 1];
    assert(known !== undefined, 'committed positions are remembered in order');
    for (let node = 0; node < servers; node += 1) {
      const other = node === touched ? undefined : view(nodeId(node));
      if (
        other?.up === true &&
        other.role === 'leader' &&
        other.term > known.term &&
        !holds(other.log, at, known.entry)
      ) {
        missing(nodeId(node), other.term, at);
      }
    }
  }
}

/**
 * 5. An acknowledged write stays with a majority of the servers. What is counted is the servers
 * whose log holds the write's entry at its position: for a server that is up, the log it has in
 * memory, whether or not that is safe on its disk yet; for one that is down, the log on its disk,
 * which is what it would come back with. A log that only grew lost nothing, so only new
 * acknowledgements are counted then; any other change counts them all again.
 */
function acknowledgedWriteKept(
  kept: Acknowledged[],
  before: Log,
  now: ServerView,
  acknowledged: readonly Index[],
  servers: number,
  view: (node: NodeId) => ServerView,
  report: Report,
): void {
  const fresh = kept.length;
  for (const position of acknowledged) {
    kept.push({ position, entry: entryAt(now.log, position) });
  }
  const quorum = (servers - (servers % 2)) / 2 + 1;
  for (let at = grewFrom(now.log, before) ? fresh : 0; at < kept.length; at += 1) {
    const write = kept[at];
    assert(write !== undefined, 'an acknowledgement is remembered');
    let holders = 0;
    for (let node = 0; node < servers; node += 1) {
      if (holds(view(nodeId(node)).log, write.position, write.entry)) {
        holders += 1;
      }
    }
    if (holders < quorum) {
      report(
        'acknowledged-write-kept',
        `the write acknowledged at position ${String(write.position)} is on ${String(holders)} of ${String(servers)} servers`,
      );
    }
  }
}

export function createInvariants(servers: number): Invariants {
  assert(
    Number.isInteger(servers) && servers >= 1 && servers <= MAX_NODES,
    'a run has 1 to 16 servers',
  );
  // The last view of each server; at the start, what `boot` gives with a blank disk.
  let last: ServerView[] = Array.from({ length: servers }, () => ({
    up: true,
    role: 'follower',
    term: term(0),
    log: emptyLog(),
    commitIndex: index(0),
  }));
  let leaders = new Map<Term, NodeId>();
  let pairs = new Map<number, Pair>();
  let committed: Committed[] = [];
  let kept: Acknowledged[] = [];
  let violations: Violation[] = [];

  return {
    check(at, touched, view, acknowledged) {
      const before = last[touched];
      assert(before !== undefined, 'the touched server is one of the cluster');
      const now = view(touched);
      const found: Violation[] = [];
      // Only the first violation of each rule is kept: after it, the run is already broken there.
      const report: Report = (invariant, detail) => {
        if (!violations.some((known) => known.invariant === invariant)) {
          const violation = { invariant, at, detail };
          violations.push(violation);
          found.push(violation);
        }
      };
      oneLeaderPerTerm(leaders, touched, now, report);
      logMatching(pairs, touched, before.log, now.log, report);
      const newFrom = committed.length + 1;
      stateMachineSafety(committed, touched, before, now, report);
      leaderCompleteness(committed, newFrom, touched, before, now, servers, view, report);
      acknowledgedWriteKept(kept, before.log, now, acknowledged, servers, view, report);
      last[touched] = now;
      return found;
    },
    violations: () => violations,
    // Snapshots are for the Lab's time travel. Their cost grows with the run; a fuzz run never
    // takes one, so it never pays it.
    snapshot: () => ({
      last: last.slice(),
      leaders: new Map(leaders),
      pairs: new Map(pairs),
      committed: committed.slice(),
      acknowledged: kept.slice(),
      violations: violations.slice(),
    }),
    restore(snapshot) {
      last = snapshot.last.slice();
      leaders = new Map(snapshot.leaders);
      pairs = new Map(snapshot.pairs);
      committed = snapshot.committed.slice();
      kept = snapshot.acknowledged.slice();
      violations = snapshot.violations.slice();
    },
  };
}
