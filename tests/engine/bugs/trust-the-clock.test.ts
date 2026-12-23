import { describe, expect, it } from 'vitest';
import { explain } from '../../../src/engine/check/explain.ts';
import { checkLinearizable } from '../../../src/engine/check/linearizable.ts';
import type { Linearizability } from '../../../src/engine/check/linearizable.ts';
import type { Operation } from '../../../src/engine/clients/history.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { Intervention } from '../../../src/engine/kernel/faults.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { Op } from '../../../src/engine/kv/store.ts';
import { messageWords } from '../../../src/engine/raft/messages.ts';
import type { PeerMessage } from '../../../src/engine/raft/messages.ts';
import { blankSaved, boot, LEASE, PROMISE, step } from '../../../src/engine/raft/step.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Input, Server } from '../../../src/engine/raft/types.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { eventText } from '../../../src/engine/record/print.ts';
import { ELECTION_MIN } from '../../../src/engine/run.ts';
import type { RunDescription } from '../../../src/engine/run.ts';
import { failureOf } from '../../../src/engine/search/hunt.ts';
import { n } from '../kernel/world.ts';
import { createCluster, diskOf, lead, sends } from '../raft/cluster.ts';
import type { Cluster } from '../raft/cluster.ts';
import { dropAll, pass, settleAmong } from './checked.ts';
import { chaosToEnd, described, leaderAt, outcome, SECOND } from './listed.ts';

const BUG: PlantedBug = 'trust-the-clock';
// Seed 67 of seeds 1 to 100 tried with the slow clock (engine version 1). With the clocks of the
// followers at four times true speed instead, none of the 100 fails: the clients stay with the old
// leader until their 200 ms timeouts, and by then a lease of 100 ms of true time has run out. It can
// fail so all the same: "fastFollowers" below.
// With chaos the checker catches the bug in none of seeds 1 to 50: a hunt goes further.
const SEED = 67;
// The seed of "read-from-memory", whose failure the lease prevents while the clocks agree.
const SEED_OF_READ_FROM_MEMORY = 8;
const CUT = 2 * SECOND;
const UNTIL = 3 * SECOND;
const QUARTER_SPEED = 250_000;

/** The seed with no chaos and the bug on: the server that leads at 2 s is cut off from the others. */
function cutOff(seed: number): RunDescription {
  const leader = leaderAt(seed, BUG, CUT);
  return described(seed, BUG, [{ at: micros(CUT + 1), fault: { kind: 'isolate', node: leader } }]);
}

/**
 * Seed 67, the same, but the leader's clock (n3's) runs at a quarter of true speed from the moment
 * it is cut off: its lease of 100 ms lasts 400 ms of true time, and the followers' promises 150.
 */
function cutOffWithSlowClock(): RunDescription {
  const leader = leaderAt(SEED, BUG, CUT);
  return described(SEED, BUG, [
    {
      at: micros(CUT + 1),
      fault: { kind: 'clock-rate', node: leader, partsPerMillion: QUARTER_SPEED },
    },
    { at: micros(CUT + 1), fault: { kind: 'isolate', node: leader } },
  ]);
}

/**
 * Seed 164 with messages lost, doubled and late, and a leader whose clock is exact. n4 leads first
 * and crashes; n2 is elected. Then the clocks of n1, n3 and n5 run at four times true speed, so
 * their promises of 150 ms last 37.5 ms of true time, and n2 is cut off: n5 is elected while the
 * lease of n2 still runs. Found by a search over seeds and times: most such runs show nothing.
 */
function fastFollowers(): RunDescription {
  const at = micros(795_649);
  const fast = (node: number): Intervention => ({
    at,
    fault: { kind: 'clock-rate', node: n(node), partsPerMillion: 4_000_000 },
  });
  return {
    ...described(164, BUG, [
      { at: micros(517_900), fault: { kind: 'crash', node: n(3) } },
      fast(0),
      fast(2),
      fast(4),
      { at, fault: { kind: 'isolate', node: n(1) } },
    ]),
    chaos: { messages: true, schedule: false },
  };
}

/** A cluster of five with the bug, every clock reading `reading`. */
function clusterAt(reading: number): Cluster {
  const cluster = createCluster(5, undefined, BUG);
  for (let node = 0; node < 5; node += 1) {
    cluster.setClock(n(node), reading);
  }
  return cluster;
}

const message = (sender: NodeId, sent: PeerMessage): Input => ({
  kind: 'message',
  from: sender,
  message: sent,
});

/** Whether the leader's last step answered a read from its store, without a log entry. */
function answeredFromMemory(cluster: Cluster): boolean {
  return cluster.last().some((effect) => effect.kind === 'answer' && effect.index === null);
}

interface RestartSeen {
  readonly secondLeader: boolean;
  readonly linearizable: Linearizability['kind'];
  readonly sentence: string | null;
}

/** In the hand-wired cluster a client hears its answer this long after it asked. */
const ANSWERED_AFTER = 1_000;

/**
 * Every clock agrees throughout. n1 leads term 1 and commits c1's write of x = 21 at 1 s, so its
 * lease runs to 1.1 s. At 1.01 s n2 and n3 crash and restart. At 1.02 s n4 stands for term 2 and
 * asks n2 and n3; at 1.03 s c2 writes x = 37 through n4, at 1.05 s c3 reads x from n1, and at
 * 1.06 s c4 reads x through n4.
 */
function restartInsideTheLease(): RestartSeen {
  const cluster = clusterAt(SECOND);
  const operations: Operation[] = [];
  /** Every clock reads `time`; the client asks `node` and, if answered, hears it a little later. */
  const ask = (time: number, node: NodeId, client: NodeId, op: Op, settle: () => void): void => {
    for (let each = 0; each < 5; each += 1) {
      cluster.setClock(n(each), time);
    }
    cluster.request(node, client, 1, op);
    settle();
    const answer = cluster.replies.find(
      (reply) => reply.kind === 'answer' && reply.client === client,
    );
    const result = answer?.kind === 'answer' ? answer.result : null;
    operations.push({
      client,
      number: 1,
      op,
      invokedAt: micros(time),
      completedAt: result === null ? null : micros(time + ANSWERED_AFTER),
      result,
    });
  };

  lead(cluster, n(0));
  ask(SECOND, n(0), n(5), { kind: 'write', key: 'x', value: 21 }, () => {
    cluster.settle();
  });
  expect(cluster.server(n(0)).leaseUntil).toBe(SECOND + LEASE);

  for (const node of [n(1), n(2)]) {
    cluster.setClock(node, SECOND + 10_000);
    cluster.crash(node);
    cluster.restart(node);
  }
  for (let each = 0; each < 5; each += 1) {
    cluster.setClock(n(each), SECOND + 20_000);
  }
  cluster.timeout(n(3), 'election');
  for (const voter of [n(1), n(2)]) {
    pass(cluster, n(3), voter);
    if (cluster.wires.some((wire) => wire.from === voter && wire.to === n(3))) {
      pass(cluster, voter, n(3));
    }
  }
  const secondLeader = cluster.server(n(3)).role === 'leader';
  dropAll(cluster);

  ask(SECOND + 30_000, n(3), n(6), { kind: 'write', key: 'x', value: 37 }, () => {
    settleAmong(cluster, [n(1), n(2), n(3)]);
  });
  ask(SECOND + 50_000, n(0), n(7), { kind: 'read', key: 'x' }, () => {
    dropAll(cluster);
  });
  ask(SECOND + 60_000, n(3), n(8), { kind: 'read', key: 'x' }, () => {
    settleAmong(cluster, [n(1), n(2), n(3)]);
  });

  const answer = checkLinearizable(operations);
  return {
    secondLeader,
    linearizable: answer.kind,
    sentence:
      answer.kind === 'violation' ? explain(operations, answer.blocked, 5, false).sentence : null,
  };
}

describe('the planted bug "trust-the-clock" (section 8, leases)', { timeout: 20_000 }, () => {
  it.each([SEED, SEED_OF_READ_FROM_MEMORY])(
    'is correct while the clocks agree: a leader cut off stops answering in time, seed %i',
    (seed) => {
      expect(outcome(cutOff(seed), UNTIL)).toEqual({
        broken: [],
        linearizable: 'linearizable',
        shape: null,
        sentence: null,
      });
    },
  );

  it('without it, a leader with a slow clock that was cut off answers no read', () => {
    expect(outcome({ ...cutOffWithSlowClock(), plantedBug: null }, UNTIL)).toEqual({
      broken: [],
      linearizable: 'linearizable',
      shape: null,
      sentence: null,
    });
  });

  it('with it, a leader with a slow clock answers from a lease that has run out', () => {
    expect(outcome(cutOffWithSlowClock(), UNTIL)).toEqual({
      broken: [],
      linearizable: 'violation',
      shape: 'stale-read',
      sentence:
        "c4 read z = 293 at 2.297680 s, after c3's write of z = 391 had been acknowledged at 2.276191 s.",
    });
  });

  it('with it, needs no slow leader: followers with fast clocks can end their promise early', () => {
    const fast = fastFollowers();
    const changed = fast.interventions.flatMap(({ fault }) =>
      fault.kind === 'clock-rate' ? [fault.node] : [],
    );
    expect(changed).toEqual([n(0), n(2), n(4)]);
    expect(outcome(fast, SECOND)).toEqual({
      broken: [],
      linearizable: 'violation',
      shape: 'stale-read',
      sentence:
        "c4 read y = 54 at 0.882068 s, after c3's write of y = 87 had been acknowledged at 0.870292 s.",
    });
    // To its end, with and without the bug.
    expect(failureOf(fast)).toMatchObject({ kind: 'not-linearizable', shape: 'stale-read' });
    expect(failureOf({ ...fast, plantedBug: null })).toBeUndefined();
  });

  it('keeps a follower inside its promise from voting for another candidate, and not after', () => {
    const cluster = clusterAt(SECOND);
    lead(cluster, n(0));
    cluster.setClock(n(1), SECOND + PROMISE);
    cluster.setClock(n(2), SECOND + PROMISE - 1);
    cluster.timeout(n(1), 'election');
    pass(cluster, n(1), n(2));
    expect(cluster.wires.filter((wire) => wire.from === n(2))).toEqual([]);
    expect(cluster.server(n(2)).term).toBe(1);

    dropAll(cluster);
    cluster.setClock(n(2), SECOND + PROMISE);
    cluster.timeout(n(1), 'election');
    pass(cluster, n(1), n(2));
    expect(cluster.wires.filter((wire) => wire.from === n(2))).toEqual([
      { from: n(2), to: n(1), message: { kind: 'vote', term: 3, granted: true } },
    ]);
  });

  it('keeps the lease correct when followers restart inside it: they wait out their promise', () => {
    expect(restartInsideTheLease()).toEqual({
      secondLeader: false,
      linearizable: 'linearizable',
      sentence: null,
    });
  });

  it('gives no follower an election timeout shorter than the lease, nor a promise shorter', () => {
    expect(ELECTION_MIN).toBeGreaterThanOrEqual(LEASE);
    expect(PROMISE).toBeGreaterThan(LEASE);
  });

  it('makes a server that boots ignore every candidate for a promise it may have made', () => {
    const at = 1_234_567;
    const ask = message(n(2), {
      kind: 'request-vote',
      term: term(1),
      lastLogIndex: index(0),
      lastLogTerm: term(0),
    });
    const granted = [{ kind: 'send', to: n(2), message: { kind: 'vote', term: 1, granted: true } }];
    const booted = boot(n(1), 5, blankSaved(), BUG, micros(at)).server;
    expect(step(booted, ask, micros(at + PROMISE - 1))).toEqual({ server: booted, effects: [] });
    expect(sends(step(booted, ask, micros(at + PROMISE)).effects)).toEqual(granted);
    const plain = boot(n(1), 5, blankSaved(), null, micros(at)).server;
    expect(plain.promisedUntil).toBe(0);
    expect(sends(step(plain, ask, micros(at)).effects)).toEqual(granted);
  });

  it("starts a leader's lease from the stamp a majority has echoed, not the newest", () => {
    const cluster = clusterAt(SECOND);
    lead(cluster, n(0));
    cluster.request(n(0), n(5), 1, { kind: 'write', key: 'x', value: 21 });
    cluster.settle();
    expect(cluster.server(n(0)).leaseUntil).toBe(SECOND + LEASE);

    const later = SECOND + 50_000;
    cluster.setClock(n(0), later);
    cluster.timeout(n(0), 'heartbeat');
    pass(cluster, n(0), n(1));
    pass(cluster, n(1), n(0));
    expect(cluster.server(n(0)).leaseUntil).toBe(SECOND + LEASE);
    pass(cluster, n(0), n(2));
    pass(cluster, n(2), n(0));
    expect(cluster.server(n(0)).leaseUntil).toBe(later + LEASE);

    cluster.setClock(n(0), later + LEASE - 1);
    cluster.request(n(0), n(5), 2, { kind: 'read', key: 'x' });
    expect(cluster.last()).toContainEqual({
      kind: 'answer',
      client: n(5),
      number: 2,
      result: { kind: 'read', value: 21 },
      index: null,
    });
    const length = cluster.server(n(0)).log.length;
    cluster.setClock(n(0), later + LEASE);
    cluster.request(n(0), n(5), 3, { kind: 'read', key: 'x' });
    expect(answeredFromMemory(cluster)).toBe(false);
    expect(cluster.server(n(0)).log.length).toBe(length + 1);
  });

  it('gives no lease before an entry of the leader’s own term has committed', () => {
    const at = micros(SECOND);
    let leader: Server = boot(n(0), 5, diskOf(1, [1]), BUG).server;
    leader = step(leader, { kind: 'timer', timer: 'election' }, at).server;
    for (const voter of [n(1), n(2)]) {
      leader = step(
        leader,
        message(voter, { kind: 'vote', term: term(2), granted: true }),
        at,
      ).server;
    }
    expect([leader.role, leader.term, leader.commitIndex]).toEqual(['leader', 2, 0]);
    // Three servers echo the stamp but hold only the entry of term 1.
    const holdsTermOne: PeerMessage = {
      kind: 'append-result',
      term: term(2),
      success: true,
      index: index(1),
      stamp: at,
    };
    for (const peer of [n(1), n(2), n(3)]) {
      leader = step(leader, message(peer, holdsTermOne), at).server;
    }
    expect([leader.commitIndex, leader.leaseUntil]).toEqual([0, SECOND + LEASE]);
    const read: Input = {
      kind: 'request',
      from: n(5),
      request: { kind: 'request', number: 1, op: { kind: 'read', key: 'x' } },
    };
    const before = step(leader, read, at);
    expect(before.effects.filter((effect) => effect.kind === 'answer')).toEqual([]);
    expect(before.server.log.length).toBe(3);

    // Two of them take the entry of term 2: it commits, and the lease holds.
    const holdsTermTwo: PeerMessage = { ...holdsTermOne, index: index(2) };
    for (const peer of [n(1), n(2)]) {
      leader = step(leader, message(peer, holdsTermTwo), at).server;
    }
    expect(leader.commitIndex).toBe(2);
    expect(step(leader, read, at).effects).toContainEqual({
      kind: 'answer',
      client: n(5),
      number: 1,
      result: { kind: 'read', value: null },
      index: null,
    });
  });

  /** Every message the servers send while one leads, takes a write and beats once. */
  function messagesSent(bug: PlantedBug | null): PeerMessage[] {
    const sent: PeerMessage[] = [];
    const cluster = createCluster(
      5,
      (effects) => {
        for (const effect of sends(effects)) {
          sent.push(effect.message);
        }
      },
      bug,
    );
    for (let node = 0; node < 5; node += 1) {
      cluster.setClock(n(node), SECOND);
    }
    lead(cluster, n(0));
    cluster.request(n(0), n(5), 1, { kind: 'write', key: 'x', value: 21 });
    cluster.settle();
    cluster.timeout(n(0), 'heartbeat');
    cluster.settle();
    return sent;
  }

  it('puts no stamp in any message without the bug', () => {
    const sent = messagesSent(null);
    expect(sent.filter((each) => each.kind === 'append-entries').length).toBeGreaterThan(0);
    expect(sent.filter((each) => 'stamp' in each)).toEqual([]);
    for (const each of sent) {
      const words = { 'request-vote': 4, vote: 3, 'append-entries': 6, 'append-result': 4 };
      expect(messageWords(each)).toHaveLength(words[each.kind]);
    }
  });

  it('with it, stamps every append-entries and its result, in the words but not the text', () => {
    const plain = messagesSent(null);
    const sent = messagesSent(BUG);
    expect(sent).toHaveLength(plain.length);
    const delivered = { kind: 'delivered', at: micros(0), id: 1, from: n(0), to: n(1) } as const;
    for (const [position, each] of sent.entries()) {
      const without = plain[position];
      if (without === undefined) {
        throw new Error('the same script sends the same messages');
      }
      if (each.kind === 'append-entries' || each.kind === 'append-result') {
        expect(each).toEqual({ ...without, stamp: SECOND });
        expect(messageWords(each)).toEqual([...messageWords(without), SECOND]);
      } else {
        expect(each).toEqual(without);
      }
      expect(eventText({ ...delivered, message: each }, 5)).toBe(
        eventText({ ...delivered, message: without }, 5),
      );
    }
  });

  it('runs a chaos run to its end with it on, and breaks no rule', () => {
    expect(chaosToEnd(1, 'trust-the-clock')).toEqual({ finished: true, broken: [] });
  });
});
