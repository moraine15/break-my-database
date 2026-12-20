import { describe, expect, it } from 'vitest';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import { messageWords } from '../../../src/engine/raft/messages.ts';
import type { PeerMessage } from '../../../src/engine/raft/messages.ts';
import { boot, LEASE, PROMISE, step } from '../../../src/engine/raft/step.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Input, Server } from '../../../src/engine/raft/types.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { eventText } from '../../../src/engine/record/print.ts';
import type { RunDescription } from '../../../src/engine/run.ts';
import { n } from '../kernel/world.ts';
import { createCluster, diskOf, lead, sends } from '../raft/cluster.ts';
import type { Cluster } from '../raft/cluster.ts';
import { dropAll, pass } from './checked.ts';
import { chaosToEnd, described, leaderAt, outcome, SECOND } from './listed.ts';

const BUG: PlantedBug = 'trust-the-clock';
// Seed 67 of seeds 1 to 100 tried with the slow clock (engine version 1). With the clocks of the
// followers at four times true speed instead, none of the 100 fails: the clients stay with the old
// leader until their 200 ms timeouts, and by then a lease of 100 ms of true time has run out.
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
