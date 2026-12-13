import { describe, expect, it } from 'vitest';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { Op } from '../../../src/engine/kv/store.ts';
import { entryAt } from '../../../src/engine/raft/log.ts';
import type { PeerMessage } from '../../../src/engine/raft/messages.ts';
import { boot, step } from '../../../src/engine/raft/step.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Effect, Entry, Input, Server, Stepped } from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';
import { createCluster, diskOf, e, lead, sends, wireAt } from './cluster.ts';
import type { Cluster } from './cluster.ts';

/** Figure 2: what a step saves is on disk before anything else it asks for. */
const saveComesFirst = (effects: readonly Effect[]): boolean =>
  effects.findIndex((effect) => effect.kind === 'save') <= 0;

// Every step in this file is held to it, whatever the test looks at.
function cluster(servers: number): Cluster {
  return createCluster(servers, (effects) => {
    expect(saveComesFirst(effects)).toBe(true);
  });
}

function stepped(server: Server, input: Input): Stepped {
  const result = step(server, input);
  expect(saveComesFirst(result.effects)).toBe(true);
  return result;
}

const others = [n(1), n(2), n(3), n(4)];
const from = (sender: NodeId, message: PeerMessage): Input => ({
  kind: 'message',
  from: sender,
  message,
});
const appendEntries = (
  of: number,
  prev: number,
  prevTerm: number,
  entries: readonly Entry[],
  leaderCommit: number,
): PeerMessage => ({
  kind: 'append-entries',
  term: term(of),
  prevLogIndex: index(prev),
  prevLogTerm: term(prevTerm),
  entries,
  leaderCommit: index(leaderCommit),
});
const result = (of: number, success: boolean, at: number): PeerMessage => ({
  kind: 'append-result',
  term: term(of),
  success,
  index: index(at),
});
const termsOf = (server: Server): number[] =>
  Array.from({ length: server.log.length }, (_, at) => entryAt(server.log, index(at + 1)).term);
/** A follower booted from a disk in term `now` holding no-op entries of the given terms. */
const follower = (now: number, terms: readonly number[]): Server =>
  boot(n(1), 5, diskOf(now, terms)).server;
/** n(0) leading term `now` with a log of the given terms, its commit index, and its indexes. */
function leaderOf(
  now: number,
  terms: readonly number[],
  commitIndex: number,
  nextIndex: readonly number[],
  matchIndex: readonly number[],
): Server {
  return {
    ...boot(n(0), 5, { ...diskOf(now, terms), votedFor: n(0) }).server,
    role: 'leader',
    leader: n(0),
    commitIndex: index(commitIndex),
    nextIndex: nextIndex.map(index),
    matchIndex: matchIndex.map(index),
  };
}
const writeX = (value: number): Op => ({ kind: 'write', key: 'x', value });
const cas: Op = { kind: 'cas', key: 'x', from: 21, to: 37 };

/** A cluster of five that n(0) leads in term 1, its no-op held by every server. */
function ledByZero(): Cluster {
  const led = cluster(5);
  lead(led, n(0));
  return led;
}

describe('raft log replication', () => {
  it('appends what its leader sends and says how far it matches', () => {
    const { server, effects } = stepped(
      follower(1, []),
      from(n(0), appendEntries(1, 0, 0, [e(1), e(1)], 0)),
    );
    expect(server.log.length).toBe(2);
    expect(effects[0]?.kind).toBe('save');
    expect(effects).toContainEqual({ kind: 'set-timer', timer: 'election' });
    expect(sends(effects)).toEqual([{ kind: 'send', to: 0, message: result(1, true, 2) }]);
    expect(server.leader).toBe(0);
  });

  it('refuses entries when it lacks the one before', () => {
    const before = follower(1, [1]);
    const { server, effects } = stepped(before, from(n(0), appendEntries(1, 3, 1, [e(1)], 0)));
    expect(sends(effects)).toEqual([{ kind: 'send', to: 0, message: result(1, false, 1) }]);
    expect(server.log).toBe(before.log);
    expect(effects.some((effect) => effect.kind === 'save')).toBe(false);
    expect(effects).toContainEqual({ kind: 'set-timer', timer: 'election' });
  });

  it('refuses entries when the one before is of another term', () => {
    const { effects } = stepped(follower(3, [1, 2]), from(n(0), appendEntries(3, 2, 3, [], 0)));
    expect(sends(effects)).toEqual([{ kind: 'send', to: 0, message: result(3, false, 2) }]);
  });

  it('removes a tail that conflicts with its leader (5.3)', () => {
    const { server, effects } = stepped(
      follower(3, [1, 1, 2, 2]),
      from(n(0), appendEntries(3, 2, 1, [e(3)], 0)),
    );
    expect(termsOf(server)).toEqual([1, 1, 3]);
    expect(sends(effects)).toEqual([{ kind: 'send', to: 0, message: result(3, true, 3) }]);
  });

  it('keeps entries that an old message does not contradict', () => {
    const before = follower(1, [1, 1, 1]);
    const a = entryAt(before.log, index(1));
    const { server, effects } = stepped(before, from(n(0), appendEntries(1, 0, 0, [a], 0)));
    expect(server.log.length).toBe(3);
    expect(sends(effects)).toEqual([{ kind: 'send', to: 0, message: result(1, true, 1) }]);
    expect(effects.some((effect) => effect.kind === 'save')).toBe(false);
  });

  it('commits no further than the message vouches for', () => {
    const { server } = stepped(follower(1, [1, 1, 1]), from(n(0), appendEntries(1, 1, 1, [], 3)));
    expect(server.commitIndex).toBe(1);
  });

  it('never lowers its commit index', () => {
    const first = stepped(follower(1, [1, 1, 1]), from(n(0), appendEntries(1, 1, 1, [], 3)));
    const { server } = stepped(first.server, from(n(0), appendEntries(1, 1, 1, [], 0)));
    expect(server.commitIndex).toBe(1);
  });

  it('answers an old leader with its own term', () => {
    const { effects } = stepped(follower(5, [1, 2]), from(n(0), appendEntries(3, 0, 0, [], 0)));
    expect(effects).toEqual([{ kind: 'send', to: 0, message: result(5, false, 2) }]);
  });

  it('a candidate yields to a leader of its own term', () => {
    const candidate = stepped(follower(1, []), { kind: 'timer', timer: 'election' }).server;
    expect([candidate.role, candidate.term]).toEqual(['candidate', 2]);
    const { server } = stepped(candidate, from(n(3), appendEntries(2, 0, 0, [], 0)));
    expect([server.role, server.leader, server.votedFor]).toEqual(['follower', 3, 1]);
  });

  it("appends a client's request and tells the others", () => {
    const led = ledByZero();
    expect(led.server(n(0)).matchIndex).toEqual([1, 1, 1, 1, 1]);
    led.request(n(0), n(5), 1, writeX(21));
    const leader = led.server(n(0));
    expect(leader.log.length).toBe(2);
    const effects = led.last();
    expect(effects[0]?.kind).toBe('save');
    const entry = entryAt(leader.log, index(2));
    expect(sends(effects)).toEqual(
      others.map((to) => ({
        kind: 'send',
        to,
        message: appendEntries(1, 1, 1, [entry], 1),
      })),
    );
    expect(effects.some((effect) => effect.kind === 'answer')).toBe(false);
  });

  it('sends a client elsewhere when it does not lead', () => {
    const led = ledByZero();
    led.request(n(1), n(5), 1, writeX(21));
    expect(led.last()).toEqual([{ kind: 'redirect', client: 5, number: 1, leader: 0 }]);
    led.timeout(n(2), 'election');
    led.request(n(2), n(5), 1, writeX(21));
    expect(led.last()).toEqual([{ kind: 'redirect', client: 5, number: 1, leader: null }]);
  });

  it('commits and answers once a majority holds the entry', () => {
    const led = ledByZero();
    led.request(n(0), n(5), 1, writeX(21));
    led.deliver(wireAt(led, n(0), n(1)));
    led.deliver(wireAt(led, n(1), n(0)));
    expect(led.server(n(0)).commitIndex).toBe(1);
    led.deliver(wireAt(led, n(0), n(2)));
    led.deliver(wireAt(led, n(2), n(0)));
    expect(led.server(n(0)).commitIndex).toBe(2);
    expect(led.last()).toContainEqual({
      kind: 'answer',
      client: 5,
      number: 1,
      result: { kind: 'written' },
      index: 2,
    });
  });

  it('does not commit an entry of an older term by counting (5.4.2)', () => {
    const leader = leaderOf(4, [1, 2, 4], 1, [4, 4, 4, 4, 4], [3, 0, 0, 0, 0]);
    const counted = [n(1), n(2)].reduce(
      (server, peer) => stepped(server, from(peer, result(4, true, 2))).server,
      leader,
    );
    expect(counted.commitIndex).toBe(1);
    const own = [n(1), n(2)].reduce(
      (server, peer) => stepped(server, from(peer, result(4, true, 3))).server,
      counted,
    );
    expect(own.commitIndex).toBe(3);
  });

  it("steps a follower's next index back to where its log ends", () => {
    const leader = leaderOf(
      1,
      Array<number>(12).fill(1),
      0,
      [13, 10, 13, 13, 13],
      [12, 0, 0, 0, 0],
    );
    const { server, effects } = stepped(leader, from(n(1), result(1, false, 2)));
    expect(server.nextIndex[1]).toBe(3);
    expect(sends(effects)).toEqual([
      {
        kind: 'send',
        to: 1,
        message: appendEntries(
          1,
          2,
          1,
          Array.from({ length: 10 }, () => e(1)),
          0,
        ),
      },
    ]);
  });

  it("never moves a follower's next index below what it matched", () => {
    const leader = leaderOf(
      1,
      Array<number>(12).fill(1),
      0,
      [13, 10, 13, 13, 13],
      [12, 5, 0, 0, 0],
    );
    const { server } = stepped(leader, from(n(1), result(1, false, 1)));
    expect(server.nextIndex[1]).toBe(6);
  });

  it('never lowers a match index', () => {
    const leader = leaderOf(1, Array<number>(12).fill(1), 0, [13, 1, 13, 13, 13], [12, 0, 0, 0, 0]);
    const first = stepped(leader, from(n(1), result(1, true, 6)));
    const { server } = stepped(first.server, from(n(1), result(1, true, 4)));
    expect([server.matchIndex[1], server.nextIndex[1]]).toEqual([6, 7]);
  });

  it('sends 64 entries at most in one message', () => {
    const leader = leaderOf(
      1,
      Array<number>(200).fill(1),
      0,
      [201, 1, 201, 201, 201],
      [200, 0, 0, 0, 0],
    );
    const { effects } = stepped(leader, { kind: 'timer', timer: 'heartbeat' });
    const toOne = sends(effects).find((effect) => effect.to === n(1));
    expect(toOne?.message.kind === 'append-entries' ? toOne.message.entries.length : 0).toBe(64);
  });

  it('beats to every other server', () => {
    const led = ledByZero();
    led.timeout(n(0), 'heartbeat');
    const effects = led.last();
    expect(sends(effects).map((effect) => [effect.to, effect.message.kind])).toEqual(
      others.map((to) => [to, 'append-entries']),
    );
    expect(effects).toContainEqual({ kind: 'set-timer', timer: 'heartbeat' });
    expect(effects.some((effect) => effect.kind === 'save')).toBe(false);
  });

  it('applies a retried request once', () => {
    const led = ledByZero();
    led.request(n(0), n(5), 1, writeX(21));
    led.settle();
    led.request(n(0), n(5), 2, cas);
    led.request(n(0), n(5), 2, cas);
    led.settle();
    led.timeout(n(0), 'heartbeat');
    led.settle();
    const leader = led.server(n(0));
    const forTwo = Array.from({ length: leader.log.length }, (_, at) =>
      entryAt(leader.log, index(at + 1)),
    ).filter((entry) => entry.command.kind === 'request' && entry.command.number === 2);
    expect(forTwo).toHaveLength(2);
    expect([0, 1, 2, 3, 4].map((id) => led.server(n(id)).machine.store.x)).toEqual([
      37, 37, 37, 37, 37,
    ]);
    const answers = led.replies.filter((reply) => reply.kind === 'answer' && reply.number === 2);
    expect(answers.map((reply) => (reply.kind === 'answer' ? reply.result : null))).toEqual([
      { kind: 'cas', swapped: true },
      { kind: 'cas', swapped: true },
    ]);
  });

  it('rebuilds its store from the log after a restart, answering nobody', () => {
    const led = ledByZero();
    [21, 22, 23].forEach((value, at) => {
      led.request(n(0), n(5), at + 1, writeX(value));
      led.settle();
    });
    expect(led.server(n(0)).commitIndex).toBe(4);
    led.crash(n(3));
    led.restart(n(3));
    const before = led.replies.length;
    led.timeout(n(0), 'heartbeat');
    led.settle();
    const leader = led.server(n(0));
    const restarted = led.server(n(3));
    expect(restarted.commitIndex).toBe(leader.commitIndex);
    expect(restarted.machine).toEqual(leader.machine);
    expect(led.replies).toHaveLength(before);
  });

  it("a leader of a new term answers nothing for older terms' entries", () => {
    const led = ledByZero();
    [21, 22, 23].forEach((value, at) => {
      led.request(n(0), n(5), at + 1, writeX(value));
      led.settle();
    });
    const old = led.server(n(0));
    expect(old.commitIndex).toBe(4);
    led.crash(n(0));
    const before = led.replies.length;
    lead(led, n(1));
    const leader = led.server(n(1));
    expect([leader.role, leader.term]).toEqual(['leader', 2]);
    expect(leader.commitIndex).toBe(5);
    expect(leader.machine.store).toEqual(old.machine.store);
    expect(led.replies).toHaveLength(before);
  });

  it('stores safely before it answers', () => {
    const seen: (readonly Effect[])[] = [];
    const led = createCluster(5, (effects) => seen.push(effects));
    lead(led, n(0));
    led.request(n(0), n(5), 1, writeX(21));
    led.request(n(0), n(6), 1, cas);
    led.settle();
    expect(seen.filter((effects) => !saveComesFirst(effects))).toEqual([]);
    // Followers saved what they appended and then answered in the same step.
    const savedAndAnswered = seen.filter(
      (effects) => effects[0]?.kind === 'save' && effects.some((effect) => effect.kind === 'send'),
    );
    expect(savedAndAnswered.length).toBeGreaterThanOrEqual(4);
    expect(led.replies.length).toBe(2);
  });
});
