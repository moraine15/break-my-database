import { unreachable } from '../../src/engine/assert.ts';
import type { Intervention } from '../../src/engine/kernel/faults.ts';
import type { Seed } from '../../src/engine/kernel/rng.ts';
import { createSim, MAX_EVENTS } from '../../src/engine/kernel/sim.ts';
import type { Occurrence, Sim } from '../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { NodeId } from '../../src/engine/kernel/units.ts';

// A stand-in for the database: servers beat on a timer, write and sometimes sync the count,
// and tell each other; clients poke a server at random; every positive message is answered.
// It keeps nothing between events: what a node knows is on its disk, read through the sim.

export interface ChatterConfig {
  readonly seed: Seed;
  readonly chaos: boolean;
  readonly interventions: readonly Intervention[];
  readonly servers: number;
  readonly clients: number;
}

export interface Chatter {
  readonly sim: Sim<number, number>;
  /** One event and the nodes' reaction to it. False when the run is over. */
  step(): boolean;
}

const TIMER = 0;
const BEAT_MICROS = 50_000;
const POKE_MICROS = 20_000;

export function createChatter(config: ChatterConfig): Chatter {
  const { servers, clients } = config;
  const sim = createSim<number, number>({
    seed: config.seed,
    servers,
    clients,
    chaos: config.chaos,
    blankDisk: 0,
    digest: (message) => message >>> 0,
    interventions: config.interventions,
  });

  function firstBeat(server: NodeId): void {
    sim.setTimer(server, TIMER, micros(sim.random('timers').between(150_000, 300_000)));
  }

  function beat(server: NodeId): void {
    const count = sim.read(server) + 1;
    sim.write(server, count);
    if (count % 2 === 0) {
      sim.sync(server);
    }
    for (let other = 0; other < servers; other += 1) {
      if (other !== server) {
        sim.send(server, nodeId(other), count);
      }
    }
    sim.setTimer(server, TIMER, micros(BEAT_MICROS));
  }

  function poke(client: NodeId): void {
    sim.send(client, nodeId(sim.random('clients').below(servers)), 1);
    sim.setTimer(client, TIMER, micros(POKE_MICROS));
  }

  function react(occurrence: Occurrence<number>): void {
    switch (occurrence.kind) {
      case 'timer':
        if (occurrence.node < servers) {
          beat(occurrence.node);
        } else {
          poke(occurrence.node);
        }
        return;
      case 'delivered':
        if (occurrence.message > 0) {
          sim.send(occurrence.to, occurrence.from, -occurrence.message);
        }
        return;
      case 'fault':
        if (occurrence.applied && occurrence.fault.kind === 'restart') {
          firstBeat(occurrence.fault.node);
        }
        return;
      case 'lost':
        return;
      default:
        unreachable(occurrence);
    }
  }

  for (let server = 0; server < servers; server += 1) {
    firstBeat(nodeId(server));
  }
  for (let client = servers; client < servers + clients; client += 1) {
    sim.setTimer(nodeId(client), TIMER, micros(sim.random('clients').between(1, 20_000)));
  }

  return {
    sim,
    step() {
      const occurrence = sim.step();
      if (occurrence === undefined) {
        return false;
      }
      react(occurrence);
      return true;
    },
  };
}

/** Every step is an event, and a run has MAX_EVENTS at most. */
export function runToEnd(chatter: Chatter): void {
  for (let count = 0; count <= MAX_EVENTS; count += 1) {
    if (!chatter.step()) {
      return;
    }
  }
}
