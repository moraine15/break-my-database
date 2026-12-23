import { assert } from '../assert.ts';
import { MAX_NODES, micros, nodeId } from './units.ts';
import type { Micros, NodeId } from './units.ts';
import type { Rng } from './rng.ts';

/** A message takes 2 to 10 ms to cross a healthy link. */
export const MIN_DELAY = 2_000;
export const MAX_DELAY = 10_000;
/** The most a slow link can add to every message: 5 seconds. */
export const MAX_EXTRA_DELAY = 5_000_000;

// With chaos on, a message may be lost, sent twice, or held back for a while.
const DROP_ODDS = { numerator: 1, denominator: 50 };
const DOUBLE_ODDS = { numerator: 1, denominator: 100 };
const LATE_ODDS = { numerator: 1, denominator: 20 };
const LATE_MIN = 10_000;
const LATE_MAX = 100_000;

export interface NetworkConfig {
  /** Nodes 0 to servers - 1 are servers; the next `clients` ids are clients. */
  readonly servers: number;
  readonly clients: number;
  readonly chaos: boolean;
  /** The network stream. */
  readonly delayDraws: Rng;
  /** The chaos stream. It is not touched while chaos is off. */
  readonly chaosDraws: Rng;
}

export interface Network {
  /** Both directions. */
  cut(a: NodeId, b: NodeId): void;
  /** From every other server. */
  isolate(server: NodeId): void;
  /** Every link between the side and the other servers. */
  partition(side: readonly NodeId[]): void;
  /** Both directions. An extra delay of 0 takes it away. */
  slow(a: NodeId, b: NodeId, extra: Micros): void;
  /** Every link whole, no link slow. */
  heal(): void;
  connected(a: NodeId, b: NodeId): boolean;
  /**
   * One delay for each copy of a message that goes on the wire: none if the link is cut or chaos
   * dropped it, two if chaos doubled it.
   */
  transit(from: NodeId, to: NodeId): readonly Micros[];
  /** Links only; the streams belong to whoever made them. */
  snapshot(): NetworkSnapshot;
  restore(snapshot: NetworkSnapshot): void;
}

/** Both tables are square, one cell for each ordered pair of nodes. */
export interface NetworkSnapshot {
  readonly cuts: readonly boolean[];
  readonly extraDelays: readonly number[];
}

export function createNetwork(config: NetworkConfig): Network {
  const { servers, clients, chaos, delayDraws, chaosDraws } = config;
  const nodes = servers + clients;
  assert(
    Number.isInteger(servers) && Number.isInteger(clients) && servers >= 1 && clients >= 0,
    'a run has at least one server and a whole number of clients',
  );
  assert(nodes <= MAX_NODES, 'a run has 1 to 16 nodes');

  let cuts: boolean[] = Array.from({ length: nodes * nodes }, () => false);
  let extraDelays: number[] = Array.from({ length: nodes * nodes }, () => 0);

  function cell(from: NodeId, to: NodeId): number {
    assert(from < nodes && to < nodes, 'no such node');
    assert(from !== to, 'a node has no link to itself');
    return from * nodes + to;
  }

  // A client must be able to reach a leader that the other servers can no
  // longer hear, or a stale read could never be seen. So no cut ever names one.
  function assertServers(...ids: readonly NodeId[]): void {
    for (const id of ids) {
      assert(id < servers, 'a link is only cut between servers');
    }
  }

  function setCut(a: NodeId, b: NodeId, value: boolean): void {
    assertServers(a, b);
    cuts[cell(a, b)] = value;
    cuts[cell(b, a)] = value;
  }

  function extraOf(from: NodeId, to: NodeId): number {
    const extra = extraDelays[cell(from, to)];
    assert(extra !== undefined, 'every link has a table cell');
    return extra;
  }

  function connected(a: NodeId, b: NodeId): boolean {
    return cuts[cell(a, b)] !== true;
  }

  return {
    cut(a, b) {
      setCut(a, b, true);
    },
    isolate(server) {
      assertServers(server);
      for (let other = 0; other < servers; other += 1) {
        if (other !== server) {
          setCut(server, nodeId(other), true);
        }
      }
    },
    partition(side) {
      assertServers(...side);
      for (const inside of side) {
        for (let outside = 0; outside < servers; outside += 1) {
          if (!side.includes(nodeId(outside))) {
            setCut(inside, nodeId(outside), true);
          }
        }
      }
    },
    slow(a, b, extra) {
      assert(extra <= MAX_EXTRA_DELAY, 'a slow link adds at most 5 seconds');
      extraDelays[cell(a, b)] = extra;
      extraDelays[cell(b, a)] = extra;
    },
    heal() {
      cuts = cuts.map(() => false);
      extraDelays = extraDelays.map(() => 0);
    },
    connected,
    transit(from, to) {
      // The order of the draws below is part of what a seed means: change it
      // and every recorded run changes.
      if (!connected(from, to)) {
        return [];
      }
      if (chaos && chaosDraws.chance(DROP_ODDS.numerator, DROP_ODDS.denominator)) {
        return [];
      }
      const copies =
        chaos && chaosDraws.chance(DOUBLE_ODDS.numerator, DOUBLE_ODDS.denominator) ? 2 : 1;
      const extra = extraOf(from, to);
      const delays: Micros[] = [];
      for (let copy = 0; copy < copies; copy += 1) {
        let delay = delayDraws.between(MIN_DELAY, MAX_DELAY) + extra;
        if (chaos && chaosDraws.chance(LATE_ODDS.numerator, LATE_ODDS.denominator)) {
          delay += chaosDraws.between(LATE_MIN, LATE_MAX);
        }
        delays.push(micros(delay));
      }
      return delays;
    },
    snapshot() {
      return { cuts: cuts.slice(), extraDelays: extraDelays.slice() };
    },
    restore(snapshot) {
      cuts = snapshot.cuts.slice();
      extraDelays = snapshot.extraDelays.slice();
    },
  };
}
