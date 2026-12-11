import type { Intervention } from '../../../src/engine/kernel/faults.ts';
import type { Seed } from '../../../src/engine/kernel/rng.ts';
import { createSim } from '../../../src/engine/kernel/sim.ts';
import type { SendResult, Sim, SimConfig } from '../../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';
import type { Micros } from '../../../src/engine/kernel/units.ts';
import { runToEnd } from '../../support/chatter.ts';
import type { Chatter, ChatterConfig } from '../../support/chatter.ts';

export const n = nodeId;

/** Three servers (0 to 2) and one client (3), chaos off, numbers as messages and as saved state. */
export function world(overrides: Partial<SimConfig<number, number>> = {}): Sim<number, number> {
  return createSim({
    seed: { high: 1, low: 2 },
    servers: 3,
    clients: 1,
    chaos: false,
    blankDisk: 0,
    digest: (message) => message >>> 0,
    interventions: [],
    ...overrides,
  });
}

/** When each copy of a message that was sent arrives. Fails the test if it was dropped. */
export function arrivals(result: SendResult): readonly Micros[] {
  if (result.kind !== 'sent') {
    throw new Error(`the message was dropped: ${result.why}`);
  }
  return result.arrivals;
}

export const seed: Seed = { high: 0x9c4107e2, low: 0x5eed5eed };

/** One fault of each kind but cut-link, a second apart, for the chatter's five servers. */
export const story: Intervention[] = [
  { at: micros(1_000_000), fault: { kind: 'isolate', node: n(2) } },
  { at: micros(2_000_000), fault: { kind: 'crash', node: n(0) } },
  { at: micros(3_000_000), fault: { kind: 'clock-rate', node: n(1), partsPerMillion: 2_000_000 } },
  { at: micros(4_000_000), fault: { kind: 'pause', node: n(3), forMicros: micros(500_000) } },
  {
    at: micros(5_000_000),
    fault: { kind: 'slow-link', a: n(1), b: n(4), extraMicros: micros(200_000) },
  },
  { at: micros(6_000_000), fault: { kind: 'restart', node: n(0) } },
  { at: micros(7_000_000), fault: { kind: 'partition', side: [n(0), n(1)] } },
  { at: micros(8_000_000), fault: { kind: 'heal-all' } },
];

/** Five servers and four clients, chaos on, with the story's faults. */
export const config = (overrides: Partial<ChatterConfig> = {}): ChatterConfig => ({
  seed,
  chaos: true,
  interventions: story,
  servers: 5,
  clients: 4,
  ...overrides,
});

/** Runs the chatter to its end and gives the fingerprint it ends with. */
export const finish = (chatter: Chatter): number => {
  runToEnd(chatter);
  return chatter.sim.fingerprint();
};
