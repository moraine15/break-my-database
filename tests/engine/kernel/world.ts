import { createSim } from '../../../src/engine/kernel/sim.ts';
import type { Sim, SimConfig } from '../../../src/engine/kernel/sim.ts';
import { nodeId } from '../../../src/engine/kernel/units.ts';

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
