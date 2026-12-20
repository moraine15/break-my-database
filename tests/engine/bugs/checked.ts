import { createInvariants } from '../../../src/engine/check/invariants.ts';
import type { InvariantName, ServerView } from '../../../src/engine/check/invariants.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import type { Effect, Index } from '../../../src/engine/raft/types.ts';
import { createCluster, wireAt } from '../raft/cluster.ts';
import type { Cluster } from '../raft/cluster.ts';

// The hand-wired cluster with the five rules watching it, fed as a run feeds them
// (src/engine/run.ts): after every step, restart and crash, the touched server's view and the log
// positions of the writes it acknowledged in that step.

export interface Checked extends Cluster {
  /** The rules reported so far, the first violation of each, in the order they happened. */
  broken(): readonly InvariantName[];
}

/** A run counts time; a script counts steps, which is all the violations here need. */
const NOW = micros(0);

function acknowledged(effects: readonly Effect[]): Index[] {
  const positions: Index[] = [];
  for (const effect of effects) {
    if (
      effect.kind === 'answer' &&
      effect.index !== null &&
      (effect.result.kind === 'written' || (effect.result.kind === 'cas' && effect.result.swapped))
    ) {
      positions.push(effect.index);
    }
  }
  return positions;
}

export function checkedCluster(servers: number, bug: PlantedBug | null): Checked {
  const invariants = createInvariants(servers);
  // The rules start from blank servers, which is what the cluster boots: they look from then on.
  let booted = false;
  const cluster = createCluster(
    servers,
    (effects, node) => {
      if (booted) {
        invariants.check(NOW, node, view, acknowledged(effects));
      }
    },
    bug,
  );
  booted = true;

  // What the rules may know of a server: itself while it is up, its disk while it is down.
  function view(node: NodeId): ServerView {
    if (!cluster.up(node)) {
      return { up: false, log: cluster.saved(node).log };
    }
    const { role, term, log, commitIndex } = cluster.server(node);
    return { up: true, role, term, log, commitIndex };
  }

  return {
    ...cluster,
    crash(node) {
      cluster.crash(node);
      invariants.check(NOW, node, view, []);
    },
    broken: () => invariants.violations().map((violation) => violation.invariant),
  };
}

/** Hands over the oldest wire from one server to another. */
export function pass(cluster: Cluster, from: NodeId, to: NodeId): void {
  cluster.deliver(wireAt(cluster, from, to));
}

/** Throws away every wire still on its way. */
export function dropAll(cluster: Cluster): void {
  cluster.wires.length = 0;
}

/** Delivers oldest first among `nodes` until no wire between them is left; drops every other. */
export function settleAmong(cluster: Cluster, nodes: readonly NodeId[]): void {
  for (let done = 0; cluster.wires.length > 0; done += 1) {
    if (done === 10_000) {
      throw new Error('the cluster did not settle in 10,000 deliveries');
    }
    const [wire] = cluster.wires;
    if (wire !== undefined && nodes.includes(wire.from) && nodes.includes(wire.to)) {
      cluster.deliver();
    } else {
      cluster.drop();
    }
  }
}

/** `candidate` stands for election and hears back from `voters` only; nothing else is delivered. */
export function standAndAsk(cluster: Cluster, candidate: NodeId, voters: readonly NodeId[]): void {
  cluster.timeout(candidate, 'election');
  for (const voter of voters) {
    pass(cluster, candidate, voter);
    pass(cluster, voter, candidate);
  }
}
