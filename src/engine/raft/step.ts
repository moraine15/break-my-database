import { assert, unreachable } from '../assert.ts';
import { MAX_NODES, nodeId } from '../kernel/units.ts';
import type { NodeId } from '../kernel/units.ts';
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

type Of<Kind extends PeerMessage['kind']> = Extract<PeerMessage, { kind: Kind }>;

/** An empty disk: term 0, no vote, an empty log of its own. */
export function blankSaved(): Saved {
  return { term: term(0), votedFor: null, log: emptyLog() };
}

/**
 * A server that has just started, or restarted, with what its disk holds. `bug`: the mistake it
 * makes on purpose (raft/bugs.ts); none unless named.
 */
export function boot(
  id: NodeId,
  servers: number,
  saved: Saved,
  bug: PlantedBug | null = null,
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
    },
    effects: [{ kind: 'set-timer', timer: 'election' }],
  };
}

/** One input, one new server, and what it wants done. Reads nothing but its arguments. */
export function step(server: Server, input: Input): Stepped {
  const effects: Effect[] = [];
  const next = handle(server, input, effects);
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

function handle(server: Server, input: Input, effects: Effect[]): Server {
  switch (input.kind) {
    case 'timer':
      return input.timer === 'election'
        ? onElectionTimer(server, effects)
        : onHeartbeatTimer(server, effects);
    case 'message':
      return onMessage(server, input.from, input.message, effects);
    case 'request':
      return onRequest(server, input.from, input.request, effects);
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

function onElectionTimer(server: Server, effects: Effect[]): Server {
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
  return hasQuorum(candidate) ? becomeLeader(candidate, effects) : candidate;
}

function onHeartbeatTimer(server: Server, effects: Effect[]): Server {
  assert(server.role === 'leader', 'only a leader beats');
  replicate(server, effects);
  timer(effects, 'set-timer', 'heartbeat');
  return server;
}

function onMessage(server: Server, from: NodeId, message: PeerMessage, effects: Effect[]): Server {
  const current = message.term > server.term ? stepDown(server, message.term, effects) : server;
  switch (message.kind) {
    case 'request-vote':
      return onRequestVote(current, from, message, effects);
    case 'vote':
      return onVote(current, from, message, effects);
    case 'append-entries':
      return onAppendEntries(current, from, message, effects);
    case 'append-result':
      return onAppendResult(current, from, message, effects);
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

function onVote(server: Server, from: NodeId, message: Of<'vote'>, effects: Effect[]): Server {
  if (server.role !== 'candidate' || message.term !== server.term || !message.granted) {
    return server;
  }
  const votes = server.votes | (1 << from);
  if (votes === server.votes) {
    return server;
  }
  const counted: Server = { ...server, votes };
  return hasQuorum(counted) ? becomeLeader(counted, effects) : counted;
}

function becomeLeader(server: Server, effects: Effect[]): Server {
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
  };
  timer(effects, 'cancel-timer', 'election');
  timer(effects, 'set-timer', 'heartbeat');
  const committed = commit(leader, effects); // alone in its cluster, the no-op commits at once
  replicate(committed, effects);
  return committed;
}

function appendEntriesFor(leader: Server, peer: NodeId): PeerMessage {
  const next = slot(leader.nextIndex, peer);
  const prevLogIndex = index(next - 1);
  return {
    kind: 'append-entries',
    term: leader.term,
    prevLogIndex,
    prevLogTerm: termAt(leader.log, prevLogIndex),
    entries: entriesFrom(leader.log, next, MAX_BATCH),
    leaderCommit: leader.commitIndex,
  };
}

/** `append-entries` to every other server. */
function replicate(leader: Server, effects: Effect[]): void {
  for (const peer of others(leader)) {
    send(effects, peer, appendEntriesFor(leader, peer));
  }
}

function onAppendEntries(
  server: Server,
  from: NodeId,
  message: Of<'append-entries'>,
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
  const follower: Server =
    server.role === 'follower' && server.leader === from
      ? server
      : { ...server, role: 'follower', leader: from, votes: 0, nextIndex: [], matchIndex: [] };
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
  send(effects, from, { kind: 'append-result', term: applied.term, success: true, index: matched });
  return applied;
}

function onAppendResult(
  server: Server,
  from: NodeId,
  message: Of<'append-result'>,
  effects: Effect[],
): Server {
  if (server.role !== 'leader' || message.term !== server.term) {
    return server;
  }
  const matchIndex = server.matchIndex.slice();
  const nextIndex = server.nextIndex.slice();
  const matched = slot(server.matchIndex, from);
  if (message.success) {
    // A late answer can report less than an earlier one did: a match index never goes down.
    const now = index(Math.max(matched, message.index));
    matchIndex[from] = now;
    nextIndex[from] = index(now + 1);
    return commit({ ...server, matchIndex, nextIndex }, effects);
  }
  // The follower said where its log ends: try from there, one step back at least, but never
  // below what it is known to hold.
  const next = slot(server.nextIndex, from);
  nextIndex[from] = index(Math.max(matched + 1, Math.min(next - 1, message.index + 1)));
  const leader: Server = { ...server, nextIndex };
  send(effects, from, appendEntriesFor(leader, from));
  return leader;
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
function readsFromMemory(leader: Server): boolean {
  // Planted bug "read-from-memory" breaks section 8: it answers without checking that it leads.
  return leader.bug === 'read-from-memory';
}

function onRequest(
  server: Server,
  client: NodeId,
  request: ClientRequest,
  effects: Effect[],
): Server {
  if (server.role !== 'leader') {
    effects.push({ kind: 'redirect', client, number: request.number, leader: server.leader });
    return server;
  }
  if (request.op.kind === 'read' && readsFromMemory(server)) {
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
  replicate(committed, effects);
  return committed;
}
