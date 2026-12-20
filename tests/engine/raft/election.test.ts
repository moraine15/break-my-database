import { describe, expect, it } from 'vitest';
import { blankMachine } from '../../../src/engine/kv/sessions.ts';
import { append, entryAt } from '../../../src/engine/raft/log.ts';
import type { PeerMessage } from '../../../src/engine/raft/messages.ts';
import { blankSaved, boot, step } from '../../../src/engine/raft/step.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Effect, Input, Server } from '../../../src/engine/raft/types.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import { n } from '../kernel/world.ts';
import { createCluster, diskOf, e, lead, sends, wireAt } from './cluster.ts';

const others = [n(1), n(2), n(3), n(4)];
const from = (sender: NodeId, message: PeerMessage): Input => ({
  kind: 'message',
  from: sender,
  message,
});
const vote = (of: number, granted: boolean): PeerMessage => ({
  kind: 'vote',
  term: term(of),
  granted,
});
const timerEffects = (effects: readonly Effect[]): Effect[] =>
  effects.filter((effect) => effect.kind === 'set-timer' || effect.kind === 'cancel-timer');

/** n(0) of a cluster of five, standing in term 1, with the vote of n(1) counted. */
function candidateWithOneVote(): Server {
  const cluster = createCluster(5);
  cluster.timeout(n(0), 'election');
  cluster.deliver(wireAt(cluster, n(0), n(1)));
  cluster.deliver(wireAt(cluster, n(1), n(0)));
  return cluster.server(n(0));
}

describe('raft elections', () => {
  it('starts as a follower with only an election timer', () => {
    const { server, effects } = boot(n(2), 5, blankSaved());
    expect(server).toMatchObject({
      id: 2,
      role: 'follower',
      term: 0,
      votedFor: null,
      commitIndex: 0,
      leader: null,
    });
    expect(effects).toEqual([{ kind: 'set-timer', timer: 'election' }]);
  });

  it('refuses a cluster of more than 16 servers, since a vote is one bit per server', () => {
    expect(() => boot(n(0), 17, blankSaved())).toThrow('a cluster has 16 servers at most');
  });

  it('makes each empty disk its own', () => {
    const a = blankSaved();
    const b = blankSaved();
    expect([a.term, a.votedFor, a.log.length]).toEqual([0, null, 0]);
    expect(a.log).not.toBe(b.log);
    const grown = append(a.log, e(1));
    expect(b.log.length).toBe(0);
    const other = e(2);
    expect(entryAt(append(b.log, other), index(1))).toBe(other);
    expect(entryAt(grown, index(1)).term).toBe(1);
  });

  it('starts from what its disk holds', () => {
    const disk = { ...diskOf(7, [3, 7]), votedFor: n(1) };
    const { server } = boot(n(0), 5, disk);
    expect(server.term).toBe(7);
    expect(server.votedFor).toBe(1);
    expect(server.log.length).toBe(2);
    expect(server.commitIndex).toBe(0);
    expect(server.machine).toEqual(blankMachine());
  });

  it('stands for election when its timer fires', () => {
    const cluster = createCluster(5);
    cluster.timeout(n(0), 'election');
    const server = cluster.server(n(0));
    expect([server.role, server.term, server.votedFor]).toEqual(['candidate', 1, 0]);
    const effects = cluster.last();
    expect(effects[0]).toMatchObject({ kind: 'save', saved: { term: 1, votedFor: 0 } });
    expect(effects).toContainEqual({ kind: 'set-timer', timer: 'election' });
    expect(sends(effects)).toEqual(
      others.map((to) => ({
        kind: 'send',
        to,
        message: { kind: 'request-vote', term: 1, lastLogIndex: 0, lastLogTerm: 0 },
      })),
    );
  });

  it('grants one vote in a term', () => {
    const cluster = createCluster(5);
    cluster.timeout(n(0), 'election');
    cluster.timeout(n(1), 'election');
    cluster.deliver(wireAt(cluster, n(0), n(2)));
    const toFirst = cluster.last();
    expect(toFirst).toEqual([
      { kind: 'save', saved: cluster.saved(n(2)), safe: true },
      { kind: 'set-timer', timer: 'election' },
      { kind: 'send', to: 0, message: vote(1, true) },
    ]);
    expect(cluster.saved(n(2)).votedFor).toBe(0);
    cluster.deliver(wireAt(cluster, n(1), n(2)));
    expect(cluster.last()).toEqual([{ kind: 'send', to: 1, message: vote(1, false) }]);
    const again = step(
      cluster.server(n(2)),
      from(n(0), {
        kind: 'request-vote',
        term: term(1),
        lastLogIndex: index(0),
        lastLogTerm: term(0),
      }),
    );
    expect(again.effects).toEqual([
      { kind: 'set-timer', timer: 'election' },
      { kind: 'send', to: 0, message: vote(1, true) },
    ]);
  });

  it('refuses a candidate whose log is behind (5.4.1)', () => {
    const voter = boot(n(1), 5, diskOf(2, [1, 1, 2])).server;
    const asks: readonly (readonly [number, number])[] = [
      [9, 1],
      [2, 2],
      [3, 2],
      [1, 3],
    ];
    const granted = asks.map(([lastLogIndex, lastLogTerm]) => {
      const { effects } = step(
        voter,
        from(n(0), {
          kind: 'request-vote',
          term: term(3),
          lastLogIndex: index(lastLogIndex),
          lastLogTerm: term(lastLogTerm),
        }),
      );
      const [answer] = sends(effects);
      return answer?.message.kind === 'vote' ? answer.message.granted : 'no vote sent';
    });
    expect(granted).toEqual([false, false, true, true]);
  });

  it('answers an old term with its own and changes nothing', () => {
    const server = boot(n(1), 5, diskOf(5, [])).server;
    const stepped = step(
      server,
      from(n(0), {
        kind: 'request-vote',
        term: term(3),
        lastLogIndex: index(0),
        lastLogTerm: term(0),
      }),
    );
    expect(stepped.effects).toEqual([{ kind: 'send', to: 0, message: vote(5, false) }]);
    expect(stepped.server).toBe(server);
  });

  it('steps down when it sees a newer term', () => {
    const cluster = createCluster(5);
    lead(cluster, n(0));
    const leader = cluster.server(n(0));
    expect([leader.role, leader.term]).toEqual(['leader', 1]);
    const { server, effects } = step(leader, from(n(1), vote(4, false)));
    expect(server).toMatchObject({ role: 'follower', term: 4, votedFor: null, leader: null });
    expect(effects[0]).toMatchObject({ kind: 'save', saved: { term: 4, votedFor: null } });
    expect(timerEffects(effects)).toEqual([
      { kind: 'cancel-timer', timer: 'heartbeat' },
      { kind: 'set-timer', timer: 'election' },
    ]);
  });

  it('wins with a majority and says so at once', () => {
    const cluster = createCluster(5);
    cluster.timeout(n(0), 'election');
    cluster.deliver(wireAt(cluster, n(0), n(1)));
    cluster.deliver(wireAt(cluster, n(1), n(0)));
    expect(cluster.server(n(0)).role).toBe('candidate');
    cluster.deliver(wireAt(cluster, n(0), n(2)));
    cluster.deliver(wireAt(cluster, n(2), n(0)));
    const leader = cluster.server(n(0));
    expect([leader.role, leader.leader]).toEqual(['leader', 0]);
    const effects = cluster.last();
    expect(effects[0]).toMatchObject({ kind: 'save', saved: { term: 1, log: { length: 1 } } });
    expect(entryAt(leader.log, index(1))).toEqual(e(1));
    expect(timerEffects(effects)).toEqual([
      { kind: 'cancel-timer', timer: 'election' },
      { kind: 'set-timer', timer: 'heartbeat' },
    ]);
    expect(sends(effects)).toEqual(
      others.map((to) => ({
        kind: 'send',
        to,
        message: {
          kind: 'append-entries',
          term: 1,
          prevLogIndex: 0,
          prevLogTerm: 0,
          entries: [e(1)],
          leaderCommit: 0,
        },
      })),
    );
  });

  it('counts each voter once', () => {
    const once = candidateWithOneVote();
    const twice = step(once, from(n(1), vote(1, true)));
    expect(twice.server.role).toBe('candidate');
    expect(twice.server.votes).toBe(once.votes);
  });

  it('ignores a vote it has no use for', () => {
    const cluster = createCluster(5);
    cluster.timeout(n(0), 'election');
    cluster.timeout(n(0), 'election');
    const inTermTwo = cluster.server(n(0));
    const old = step(inTermTwo, from(n(1), vote(1, true)));
    expect(old.effects).toEqual([]);
    expect(old.server).toBe(inTermTwo);

    const follower = boot(n(3), 5, diskOf(1, [])).server;
    const toFollower = step(follower, from(n(1), vote(1, true)));
    expect(toFollower.effects).toEqual([]);
    expect(toFollower.server).toBe(follower);

    const won = step(candidateWithOneVote(), from(n(2), vote(1, true))).server;
    expect(won.role).toBe('leader');
    const third = step(won, from(n(3), vote(1, true)));
    expect(third.effects).toEqual([]);
    expect(third.server).toBe(won);
  });

  it('tries again in a new term when nobody wins', () => {
    const cluster = createCluster(5);
    cluster.timeout(n(0), 'election');
    cluster.timeout(n(0), 'election');
    const server = cluster.server(n(0));
    expect([server.role, server.term, server.votes]).toEqual(['candidate', 2, 1]);
    expect(sends(cluster.last())).toEqual(
      others.map((to) => ({
        kind: 'send',
        to,
        message: { kind: 'request-vote', term: 2, lastLogIndex: 0, lastLogTerm: 0 },
      })),
    );
  });

  it('leads alone in a cluster of one', () => {
    const cluster = createCluster(1);
    cluster.timeout(n(0), 'election');
    const server = cluster.server(n(0));
    expect([server.role, server.term, server.log.length, server.commitIndex]).toEqual([
      'leader',
      1,
      1,
      1,
    ]);
  });

  it('names a timer once per step', () => {
    const cluster = createCluster(5);
    lead(cluster, n(0));
    const { effects } = step(
      cluster.server(n(0)),
      from(n(1), {
        kind: 'append-entries',
        term: term(2),
        prevLogIndex: index(0),
        prevLogTerm: term(0),
        entries: [],
        leaderCommit: index(0),
      }),
    );
    expect(timerEffects(effects)).toEqual([
      { kind: 'cancel-timer', timer: 'heartbeat' },
      { kind: 'set-timer', timer: 'election' },
    ]);
  });

  it('stops on a timer that cannot be', () => {
    const cluster = createCluster(5);
    lead(cluster, n(0));
    expect(() => step(cluster.server(n(0)), { kind: 'timer', timer: 'election' })).toThrow(
      'a leader has no election timer',
    );
    expect(() => step(cluster.server(n(1)), { kind: 'timer', timer: 'heartbeat' })).toThrow(
      'only a leader beats',
    );
  });
});
