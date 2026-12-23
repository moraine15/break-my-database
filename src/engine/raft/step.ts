import { assert, unreachable } from '../assert.ts';
import { MAX_NODES, micros, nodeId } from '../kernel/units.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import { applyRequest, blankMachine } from '../kv/sessions.ts';
import { applyOp } from '../kv/store.ts';
import type { PlantedBug } from './bugs.ts';
import { append, emptyLog, entriesFrom, entryAt, keepUpTo, lastIndex, termAt } from './log.ts';
import type { ClientRequest, PeerMessage } from './messages.ts';
import { index, term } from './types.ts';
import type { Effect, Index, Input, Saved, Server, Stepped, Term, TimerName } from './types.ts';

// The rules are Figure 2 of the Raft paper (Ongaro and Ousterhout, extended version). A step
// reads nothing but its arguments and changes neither: the new server and its effects come back.

export const MAX_BATCH = 64; // entries in one append-entries message

// The lease of the planted bug "trust-the-clock" (section 8), each on the clock of the server that
// keeps it. A follower that accepts a leader's append-entries votes for no other candidate for
// PROMISE; a server that boots, having forgotten what it promised, votes for nobody for PROMISE;
// the leader answers reads from its store until LEASE after the newest stamp a majority has
// echoed. Why that is sound while clocks agree: each server of that majority either still holds
// the promise it made when that message reached it, which lasts PROMISE from then, or has
// restarted since and refuses every candidate for PROMISE from its restart, which is later still.
// Any other leader needs a vote from one of them, and PROMISE is longer than LEASE. Nor can one of
// them stand for election itself inside the lease: its election timer starts again whenever it
// makes the promise, and when it boots, and run.ts never sets one shorter than ELECTION_MIN
// (150_000), which is not shorter than LEASE.
export const PROMISE = 150_000;
export const LEASE = 100_000;

const NO_TIME = micros(0);

type Of<Kind extends PeerMessage['kind']> = Extract<PeerMessage, { kind: Kind }>;

/** An empty disk: term 0, no vote, an empty log of its own. */
export function blankSaved(): Saved {
  return { term: term(0), votedFor: null, log: emptyLog() };
}

/**
 * A server that has just started, or restarted, with what its disk holds. `bug`: the mistake it
 * makes on purpose (raft/bugs.ts); none unless named. `clock`: its own clock at boot (0 when the
 * caller has none); only the lease of the planted bug "trust-the-clock" reads it.
 */
export function boot(
  id: NodeId,
  servers: number,
  saved: Saved,
  bug: PlantedBug | null = null,
  clock: Micros = NO_TIME,
): Stepped {
  assert(
    Number.isInteger(servers) && servers >= 1 && id < servers,
    'a server is one of the cluster',
  );
  // A candidate's votes are one bit per server.
  assert(servers <= MAX_NODES, 'a cluster has 16 servers at most');
  return {
    server: {
      id,
      servers,
      role: 'follower',
      term: saved.term,
      votedFor: saved.votedFor,
      log: saved.log,
      commitIndex: index(0),
      machine: blankMachine(),
      leader: null,
      votes: 0,
      nextIndex: [],
      matchIndex: [],
      bug,
      // Planted bug "trust-the-clock": a server that boots may have promised its vote before and
      // forgotten it, so it waits that promise out, promised to no leader.
      promisedUntil: bug === 'trust-the-clock' ? micros(clock + PROMISE) : NO_TIME,
      stamps: [],
      leaseUntil: NO_TIME,
    },
    effects: [{ kind: 'set-timer', timer: 'election' }],
  };
}

/**
 * One input, one new server, and what it wants done. Reads nothing but its arguments. `clock` is
 * the server's own clock at this input (0 when the caller has none); only the lease of the planted
 * bug "trust-the-clock" reads it.
 */
export function step(server: Server, input: Input, clock: Micros = NO_TIME): Stepped {
  const effects: Effect[] = [];
  const next = handle(server, input, clock, effects);
  // Figure 2: persistent state is updated on stable storage before responding to RPCs.
  const changed =
    next.term !== server.term || next.votedFor !== server.votedFor || next.log !== server.log;
  if (!changed) {
    return { server: next, effects };
  }
  // Planted bug "forget-the-vote" breaks 5.2 and Figure 2: it saves the term and not the vote.
  const votedFor = server.bug === 'forget-the-vote' ? null : next.votedFor;
  const saved: Saved = { term: next.term, votedFor, log: next.log };
  // Planted bug "answer-before-saving" breaks Figure 2: a follower's new entries are written but
  // not made safe before it answers. They become safe with its next save of a term or a vote.
  const safe =
    server.bug !== 'answer-before-saving' ||
    input.kind !== 'message' ||
    input.message.kind !== 'append-entries' ||
    next.term !== server.term ||
    next.votedFor !== server.votedFor;
  return { server: next, effects: [{ kind: 'save', saved, safe }, ...effects] };
}

function handle(server: Server, input: Input, clock: Micros, effects: Effect[]): Server {
  switch (input.kind) {
    case 'timer':
      return input.timer === 'election'
        ? onElectionTimer(server, clock, effects)
        : onHeartbeatTimer(server, clock, effects);
    case 'message':
      return onMessage(server, input.from, input.message, clock, effects);
    case 'request':
      return onRequest(server, input.from, input.request, clock, effects);
    default:
      return unreachable(input);
  }
}

/**
 * One step names a timer in one effect at most, so whoever carries the effects out never has to
 * ask which of two words about a timer holds: the last one does, and it alone is kept.
 */
function timer(effects: Effect[], kind: 'set-timer' | 'cancel-timer', name: TimerName): void {
  const earlier = effects.findIndex(
    (effect) =>
      (effect.kind === 'set-timer' || effect.kind === 'cancel-timer') && effect.timer === name,
  );
  if (earlier !== -1) {
    effects.splice(earlier, 1);
  }
  effects.push({ kind, timer: name });
}

function send(effects: Effect[], to: NodeId, message: PeerMessage): void {
  effects.push({ kind: 'send', to, message });
}

/** The other servers, in ascending order: sends go out in that order. */
function others(server: Server): NodeId[] {
  const ids: NodeId[] = [];
  // One turn per server: 16 at most.
  for (let peer = 0; peer < server.servers; peer += 1) {
    if (peer !== server.id) {
      ids.push(nodeId(peer));
    }
  }
  return ids;
}

/** More than half of the servers. */
function quorum(server: Server): number {
  return (server.servers - (server.servers % 2)) / 2 + 1;
}

function hasQuorum(candidate: Server): boolean {
  let granted = 0;
  // One turn per server: 16 at most.
  for (let peer = 0; peer < candidate.servers; peer += 1) {
    granted += (candidate.votes >>> peer) & 1;
  }
  return granted >= quorum(candidate);
}

/** A leader's next index or match index for one server. */
function slot(list: readonly Index[], peer: NodeId): Index {
  const found = list[peer];
  assert(found !== undefined, 'a leader keeps an index for every server');
  return found;
}

function onElectionTimer(server: Server, clock: Micros, effects: Effect[]): Server {
  assert(server.role !== 'leader', 'a leader has no election timer');
  // Figure 2, "Candidates": a new term, a vote for itself, and a request to everyone else.
  const candidate: Server = {
    ...server,
    role: 'candidate',
    term: term(server.term + 1),
    votedFor: server.id,
    votes: 1 << server.id,
    leader: null,
  };
  timer(effects, 'set-timer', 'election');
  const last = lastIndex(server.log);
  for (const peer of others(server)) {
    send(effects, peer, {
      kind: 'request-vote',
      term: candidate.term,
      lastLogIndex: last,
      lastLogTerm: termAt(server.log, last),
    });
  }
  return hasQuorum(candidate) ? becomeLeader(candidate, clock, effects) : candidate;
}

function onHeartbeatTimer(server: Server, clock: Micros, effects: Effect[]): Server {
  assert(server.role === 'leader', 'only a leader beats');
  replicate(server, clock, effects);
  timer(effects, 'set-timer', 'heartbeat');
  return server;
}

function onMessage(
  server: Server,
  from: NodeId,
  message: PeerMessage,
  clock: Micros,
  effects: Effect[],
): Server {
  // Planted bug "trust-the-clock" (section 8, leases): inside its promise a server ignores a
  // candidate other than the leader it promised: no answer, and no change of term.
  if (
    server.bug === 'trust-the-clock' &&
    message.kind === 'request-vote' &&
    clock < server.promisedUntil &&
    from !== server.leader
  ) {
    return server;
  }
  const current = message.term > server.term ? stepDown(server, message.term, effects) : server;
  switch (message.kind) {
    case 'request-vote':
      return onRequestVote(current, from, message, effects);
    case 'vote':
      return onVote(current, from, message, clock, effects);
    case 'append-entries':
      return onAppendEntries(current, from, message, clock, effects);
    case 'append-result':
      return onAppendResult(current, from, message, clock, effects);
    default:
      return unreachable(message);
  }
}

/** Figure 2, "All Servers": a newer term makes any server a follower of that term. */
function stepDown(server: Server, newer: Term, effects: Effect[]): Server {
  if (server.role === 'leader') {
    timer(effects, 'cancel-timer', 'heartbeat');
    timer(effects, 'set-timer', 'election');
  }
  return {
    ...server,
    role: 'follower',
    term: newer,
    votedFor: null,
    leader: null,
    votes: 0,
    nextIndex: [],
    matchIndex: [],
    stamps: [],
    leaseUntil: NO_TIME,
  };
}

function onRequestVote(
  server: Server,
  from: NodeId,
  message: Of<'request-vote'>,
  effects: Effect[],
): Server {
  const refuse = (): Server => {
    send(effects, from, { kind: 'vote', term: server.term, granted: false });
    return server;
  };
  if (message.term < server.term) {
    return refuse();
  }
  // 5.4.1: a vote goes only to a log at least as up to date as the voter's own. A later last
  // term wins; with equal last terms the longer log wins.
  const last = lastIndex(server.log);
  const lastTerm = termAt(server.log, last);
  // Planted bug "vote-for-anyone" breaks 5.4.1: it grants the vote without comparing logs.
  const upToDate =
    server.bug === 'vote-for-anyone' ||
    message.lastLogTerm > lastTerm ||
    (message.lastLogTerm === lastTerm && message.lastLogIndex >= last);
  const free = server.votedFor === null || server.votedFor === from;
  if (!free || !upToDate) {
    return refuse();
  }
  timer(effects, 'set-timer', 'election');
  send(effects, from, { kind: 'vote', term: server.term, granted: true });
  return server.votedFor === from ? server : { ...server, votedFor: from };
}

function onVote(
  server: Server,
  from: NodeId,
  message: Of<'vote'>,
  clock: Micros,
  effects: Effect[],
): Server {
  if (server.role !== 'candidate' || message.term !== server.term || !message.granted) {
    return server;
  }
  const votes = server.votes | (1 << from);
  if (votes === server.votes) {
    return server;
  }
  const counted: Server = { ...server, votes };
  return hasQuorum(counted) ? becomeLeader(counted, clock, effects) : counted;
}

function becomeLeader(server: Server, clock: Micros, effects: Effect[]): Server {
  const next = index(lastIndex(server.log) + 1);
  // Section 8: a no-op of the leader's own term, so that entries of earlier terms commit
  // without waiting for the next client request (5.4.2).
  const log = append(server.log, { term: server.term, command: { kind: 'noop' } });
  const matchIndex = Array.from({ length: server.servers }, () => index(0));
  matchIndex[server.id] = lastIndex(log);
  const leader: Server = {
    ...server,
    role: 'leader',
    leader: server.id,
    log,
    nextIndex: Array.from({ length: server.servers }, () => next),
    matchIndex,
    // Planted bug "trust-the-clock": a new leader has no echoed stamp yet, and no lease.
    stamps:
      server.bug === 'trust-the-clock' ? Array.from({ length: server.servers }, () => NO_TIME) : [],
    leaseUntil: NO_TIME,
  };
  timer(effects, 'cancel-timer', 'election');
  timer(effects, 'set-timer', 'heartbeat');
  const committed = commit(leader, effects); // alone in its cluster, the no-op commits at once
  replicate(committed, clock, effects);
  return committed;
}

function appendEntriesFor(leader: Server, peer: NodeId, clock: Micros): PeerMessage {
  const next = slot(leader.nextIndex, peer);
  const prevLogIndex = index(next - 1);
  const message: Of<'append-entries'> = {
    kind: 'append-entries',
    term: leader.term,
    prevLogIndex,
    prevLogTerm: termAt(leader.log, prevLogIndex),
    entries: entriesFrom(leader.log, next, MAX_BATCH),
    leaderCommit: leader.commitIndex,
  };
  // Planted bug "trust-the-clock" (section 8, leases): the leader stamps it with its own clock.
  return leader.bug === 'trust-the-clock' ? { ...message, stamp: clock } : message;
}

/** `append-entries` to every other server. */
function replicate(leader: Server, clock: Micros, effects: Effect[]): void {
  for (const peer of others(leader)) {
    send(effects, peer, appendEntriesFor(leader, peer, clock));
  }
}

/** The stamp of an append-entries, for its result to echo: none without the planted bug "trust-the-clock". */
function echoed(message: Of<'append-entries'>): { readonly stamp?: Micros } {
  return message.stamp === undefined ? {} : { stamp: message.stamp };
}

function onAppendEntries(
  server: Server,
  from: NodeId,
  message: Of<'append-entries'>,
  clock: Micros,
  effects: Effect[],
): Server {
  const last = lastIndex(server.log);
  if (message.term < server.term) {
    send(effects, from, { kind: 'append-result', term: server.term, success: false, index: last });
    return server;
  }
  if (server.role === 'leader') {
    timer(effects, 'cancel-timer', 'heartbeat');
  }
  // Figure 2, "Candidates": a leader of the candidate's own term has won; it becomes a follower.
  const recognised: Server =
    server.role === 'follower' && server.leader === from
      ? server
      : {
          ...server,
          role: 'follower',
          leader: from,
          votes: 0,
          nextIndex: [],
          matchIndex: [],
          stamps: [],
          leaseUntil: NO_TIME,
        };
  // Planted bug "trust-the-clock" (section 8, leases): accepting the leader, it promises not to
  // vote for another candidate for PROMISE of its own clock, and its result echoes the stamp.
  const follower: Server =
    recognised.bug === 'trust-the-clock'
      ? { ...recognised, promisedUntil: micros(clock + PROMISE) }
      : recognised;
  timer(effects, 'set-timer', 'election');
  const prev = message.prevLogIndex;
  if (prev > last || termAt(follower.log, prev) !== message.prevLogTerm) {
    // Naming where this log ends lets the leader jump straight to that position when this log is
    // shorter. From a position both logs have, a difference in terms still costs one step back per
    // round.
    send(effects, from, {
      kind: 'append-result',
      term: follower.term,
      success: false,
      index: last,
      ...echoed(message),
    });
    return follower;
  }
  // 5.3: an entry the log already holds with the same term is the same entry, so it stays, and
  // an old message that arrives late removes nothing. Only a different term at a position
  // removes that entry and all that follow it. The loop is bounded by the message's entries.
  let log = follower.log;
  for (const [offset, entry] of message.entries.entries()) {
    const at = index(prev + 1 + offset);
    if (at <= lastIndex(log)) {
      // Planted bug "keep-the-wrong-tail" breaks 5.3: it keeps its own entry of another term too.
      if (termAt(log, at) === entry.term || follower.bug === 'keep-the-wrong-tail') {
        continue;
      }
      log = keepUpTo(log, index(at - 1));
    }
    log = append(log, entry);
  }
  // Only the entries up to the end of this message are known to match the leader's, so the
  // commit index goes no further than that, whatever the leader has committed.
  const matched = index(prev + message.entries.length);
  const upTo = index(Math.max(follower.commitIndex, Math.min(message.leaderCommit, matched)));
  const applied = applyUpTo(log === follower.log ? follower : { ...follower, log }, upTo, effects);
  send(effects, from, {
    kind: 'append-result',
    term: applied.term,
    success: true,
    index: matched,
    ...echoed(message),
  });
  return applied;
}

/**
 * Planted bug "trust-the-clock" (section 8, leases): the leader keeps the newest stamp each server
 * has echoed, its own being its clock, and its lease runs until LEASE after the newest stamp a
 * majority has reached. A stamp of 0 is none: before a majority has echoed one, there is no lease.
 */
function renewLease(
  leader: Server,
  from: NodeId,
  stamp: Micros | undefined,
  clock: Micros,
): Server {
  const stamps = leader.stamps.slice();
  const before = stamps[from];
  assert(before !== undefined, 'a leader under a lease keeps a stamp for every server');
  stamps[from] = micros(Math.max(before, stamp ?? 0));
  stamps[leader.id] = clock;
  const reached = stamps.slice().sort((a, b) => b - a)[quorum(leader) - 1];
  assert(reached !== undefined, 'a leader under a lease keeps a stamp for every server');
  return { ...leader, stamps, leaseUntil: reached === 0 ? NO_TIME : micros(reached + LEASE) };
}

function onAppendResult(
  server: Server,
  from: NodeId,
  message: Of<'append-result'>,
  clock: Micros,
  effects: Effect[],
): Server {
  if (server.role !== 'leader' || message.term !== server.term) {
    return server;
  }
  // Planted bug "trust-the-clock" (section 8, leases): every result of its term renews the lease.
  const leader =
    server.bug === 'trust-the-clock' ? renewLease(server, from, message.stamp, clock) : server;
  const matchIndex = leader.matchIndex.slice();
  const nextIndex = leader.nextIndex.slice();
  const matched = slot(leader.matchIndex, from);
  if (message.success) {
    // A late answer can report less than an earlier one did: a match index never goes down.
    const now = index(Math.max(matched, message.index));
    matchIndex[from] = now;
    nextIndex[from] = index(now + 1);
    return commit({ ...leader, matchIndex, nextIndex }, effects);
  }
  // The follower said where its log ends: try from there, one step back at least, but never
  // below what it is known to hold.
  const next = slot(leader.nextIndex, from);
  nextIndex[from] = index(Math.max(matched + 1, Math.min(next - 1, message.index + 1)));
  const behind: Server = { ...leader, nextIndex };
  send(effects, from, appendEntriesFor(behind, from, clock));
  return behind;
}

/** A leader commits the highest position a quorum holds, if the entry there is of its term. */
function commit(leader: Server, effects: Effect[]): Server {
  const own = lastIndex(leader.log);
  const reached = leader.matchIndex
    .map((matched, peer) => (peer === leader.id ? own : matched))
    .sort((a, b) => b - a);
  const highest = reached[quorum(leader) - 1];
  assert(highest !== undefined, 'a leader keeps an index for every server');
  // 5.4.2: an entry of an earlier term is never committed by counting copies of it. It commits
  // with the first entry of the leader's own term above it. Planted bug "count-old-terms" breaks
  // this: it commits whatever term the entry has.
  const ownTerm = termAt(leader.log, highest) === leader.term;
  if (highest <= leader.commitIndex || (!ownTerm && leader.bug !== 'count-old-terms')) {
    return leader;
  }
  return applyUpTo(leader, highest, effects);
}

/**
 * Commits up to `upTo` and applies each newly committed entry in order. A leader answers the
 * client of an entry of its own term; an entry of an earlier term was taken by another leader,
 * and a client still waiting for it asks again, which this leader answers when it applies the
 * retry (section 8).
 */
function applyUpTo(server: Server, upTo: Index, effects: Effect[]): Server {
  if (upTo <= server.commitIndex) {
    return server;
  }
  let machine = server.machine;
  // One turn per newly committed entry: no more than the log holds.
  for (let at = server.commitIndex + 1; at <= upTo; at += 1) {
    const entry = entryAt(server.log, index(at));
    if (entry.command.kind === 'noop') {
      continue;
    }
    const { client, number, op } = entry.command;
    // Planted bug "apply-twice" breaks section 8: a request that reached the log twice, because
    // its client asked again, is applied twice.
    const applied = applyRequest(machine, client, number, op, server.bug !== 'apply-twice');
    machine = applied.machine;
    if (server.role === 'leader' && entry.term === server.term && applied.result !== undefined) {
      effects.push({ kind: 'answer', client, number, result: applied.result, index: index(at) });
    }
  }
  return { ...server, commitIndex: upTo, machine };
}

/**
 * Whether a leader answers a read at once from its own store, with no entry in its log. Correctly
 * never: a read goes through the log like a write, so it is answered only by a server that still
 * leads when the read commits (section 8).
 */
function readsFromMemory(leader: Server, clock: Micros): boolean {
  // Planted bug "read-from-memory" breaks section 8: it answers without checking that it leads.
  if (leader.bug === 'read-from-memory') {
    return true;
  }
  // Planted bug "trust-the-clock" (section 8, leases): it answers while its lease runs, once an
  // entry of its own term has committed. It fails when the clocks drift too far apart.
  return (
    leader.bug === 'trust-the-clock' &&
    clock < leader.leaseUntil &&
    termAt(leader.log, leader.commitIndex) === leader.term
  );
}

function onRequest(
  server: Server,
  client: NodeId,
  request: ClientRequest,
  clock: Micros,
  effects: Effect[],
): Server {
  if (server.role !== 'leader') {
    effects.push({ kind: 'redirect', client, number: request.number, leader: server.leader });
    return server;
  }
  if (request.op.kind === 'read' && readsFromMemory(server, clock)) {
    const { result } = applyOp(server.machine.store, request.op);
    effects.push({ kind: 'answer', client, number: request.number, result, index: null });
    return server;
  }
  const log = append(server.log, {
    term: server.term,
    command: { kind: 'request', client, number: request.number, op: request.op },
  });
  const matchIndex = server.matchIndex.slice();
  matchIndex[server.id] = lastIndex(log);
  const committed = commit({ ...server, log, matchIndex }, effects);
  replicate(committed, clock, effects);
  return committed;
}
