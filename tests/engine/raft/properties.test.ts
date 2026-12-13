import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import type { Rng } from '../../../src/engine/kernel/rng.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import { KEYS } from '../../../src/engine/kv/store.ts';
import { entryAt } from '../../../src/engine/raft/log.ts';
import { index } from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';
import { createCluster } from './cluster.ts';

const ROUNDS = 100;
const STEPS = 400;
const SERVERS = [n(0), n(1), n(2), n(3), n(4)];
const CLIENTS = [n(5), n(6), n(7), n(8)];

type Action = 'deliver' | 'drop' | 'duplicate' | 'election' | 'heartbeat' | 'request' | 'restart';
const WEIGHTS: readonly (readonly [Action, number])[] = [
  ['deliver', 12],
  ['drop', 1],
  ['duplicate', 1],
  ['election', 1],
  ['heartbeat', 2],
  ['request', 3],
  ['restart', 1],
];
const TOTAL_WEIGHT = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);

function pick<T>(rng: Rng, items: readonly T[]): T | undefined {
  return items.length === 0 ? undefined : items[rng.below(items.length)];
}

function draw(rng: Rng): Action {
  let left = rng.below(TOTAL_WEIGHT);
  for (const [action, weight] of WEIGHTS) {
    if (left < weight) {
      return action;
    }
    left -= weight;
  }
  throw new Error('a draw past the weights');
}

/** One round: a fresh cluster of five under a random schedule, checked after every step. */
function playRound(rng: Rng, round: number): number {
  const cluster = createCluster(SERVERS.length);
  const down = new Set<NodeId>();
  const leaderOf = new Map<number, NodeId>();
  const answered = new Map<string, string>();
  const lastNumber = new Map<NodeId, number>();
  let repliesRead = 0;

  const running = (): NodeId[] => SERVERS.filter((node) => !down.has(node));
  const termOf = (node: NodeId): number =>
    down.has(node) ? cluster.saved(node).term : cluster.server(node).term;

  /** Carries out one random action; says which server restarted, if one did. */
  function act(): NodeId | undefined {
    if (rng.chance(1, 40)) {
      if (down.size < 2) {
        const node = pick(rng, running());
        if (node !== undefined) {
          cluster.crash(node);
          down.add(node);
        }
      }
      return undefined;
    }
    const wires = cluster.wires.length;
    switch (draw(rng)) {
      case 'deliver':
        if (wires > 0) {
          cluster.deliver(rng.below(wires));
        }
        return undefined;
      case 'drop':
        if (wires > 0) {
          cluster.drop(rng.below(wires));
        }
        return undefined;
      case 'duplicate': {
        const position = wires > 0 ? rng.below(wires) : -1;
        const wire = cluster.wires[position];
        if (wire !== undefined) {
          cluster.deliver(position);
          cluster.wires.push(wire);
        }
        return undefined;
      }
      case 'election': {
        const node = pick(rng, SERVERS);
        if (node !== undefined && !down.has(node) && cluster.timers(node).has('election')) {
          cluster.timeout(node, 'election');
        }
        return undefined;
      }
      case 'heartbeat': {
        const beating = running().filter((node) => cluster.timers(node).has('heartbeat'));
        const node = pick(rng, beating);
        if (node !== undefined) {
          cluster.timeout(node, 'heartbeat');
        }
        return undefined;
      }
      case 'request': {
        const client = pick(rng, CLIENTS);
        const node = pick(rng, SERVERS);
        const key = pick(rng, KEYS);
        if (client === undefined || node === undefined || key === undefined) {
          throw new Error('nothing to pick from');
        }
        const number = (lastNumber.get(client) ?? 0) + 1;
        lastNumber.set(client, number);
        if (!down.has(node)) {
          cluster.request(node, client, number, {
            kind: 'write',
            key,
            value: number * 16 + client,
          });
        }
        return undefined;
      }
      case 'restart': {
        const node = pick(rng, [...down]);
        if (node !== undefined) {
          cluster.restart(node);
          down.delete(node);
        }
        return node;
      }
    }
  }

  /** The first of the paper's rules this step broke, or undefined. */
  function broken(
    termsBefore: readonly number[],
    commitsBefore: readonly (number | undefined)[],
    restarted: NodeId | undefined,
  ): string | undefined {
    for (const node of SERVERS) {
      if (termOf(node) < (termsBefore[node] ?? 0)) {
        return `the term of ${String(node)} went down`;
      }
    }
    const up = running();
    for (const node of up) {
      const before = commitsBefore[node];
      const server = cluster.server(node);
      if (node !== restarted && before !== undefined && server.commitIndex < before) {
        return `the commit index of ${String(node)} went down`;
      }
      if (server.role === 'leader') {
        const known = leaderOf.get(server.term);
        if (known !== undefined && known !== node) {
          return `two leaders of term ${String(server.term)}`;
        }
        leaderOf.set(server.term, node);
      }
    }
    for (const [at, first] of up.entries()) {
      for (const second of up.slice(at + 1)) {
        const a = cluster.server(first);
        const b = cluster.server(second);
        const upTo = Math.min(a.commitIndex, b.commitIndex);
        for (let position = 1; position <= upTo; position += 1) {
          if (entryAt(a.log, index(position)) !== entryAt(b.log, index(position))) {
            return `${String(first)} and ${String(second)} committed different entries at ${String(position)}`;
          }
        }
      }
    }
    for (; repliesRead < cluster.replies.length; repliesRead += 1) {
      const reply = cluster.replies[repliesRead];
      if (reply?.kind === 'answer') {
        const request = `${String(reply.client)}:${String(reply.number)}`;
        const result = JSON.stringify(reply.result);
        const earlier = answered.get(request);
        if (earlier !== undefined && earlier !== result) {
          return `request ${request} answered ${earlier} and ${result}`;
        }
        answered.set(request, result);
      }
    }
    return undefined;
  }

  for (let at = 0; at < STEPS; at += 1) {
    const termsBefore = SERVERS.map(termOf);
    const commitsBefore = SERVERS.map((node) =>
      down.has(node) ? undefined : cluster.server(node).commitIndex,
    );
    const restarted = act();
    const problem = broken(termsBefore, commitsBefore, restarted);
    expect(problem, `round ${String(round)}, step ${String(at)}`).toBeUndefined();
  }
  return answered.size;
}

// About 1.5 s alone; several times that while the whole suite runs beside it.
describe('raft under a schedule nobody chose', { timeout: 30_000 }, () => {
  it("keeps the paper's rules through 100 rounds of 400 random steps", () => {
    const rng = createRng({ high: 9, low: 9 }, 'network');
    let answered = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      answered += playRound(rng, round);
    }
    // This seed gives 77. The count is low by design: an election timer fires about every 26
    // steps and wires arrive from random positions, so most leaderships end before a round trip.
    // The floor only shows that the schedule is not so hostile that nothing happens.
    expect(answered).toBeGreaterThanOrEqual(50);
  });
});
