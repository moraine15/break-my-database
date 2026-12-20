import type { Shape } from '../../../src/engine/check/explain.ts';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import type { Linearizability } from '../../../src/engine/check/linearizable.ts';
import type { Intervention } from '../../../src/engine/kernel/faults.ts';
import { MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../../src/engine/run.ts';
import type { RunDescription } from '../../../src/engine/run.ts';

// A planted bug that breaks no internal rule shows only in what the clients heard, so its test is
// a whole run: real clients, real time and the real checker, with the faults listed in the
// description and no chaos. A first, shorter run finds who leads when the faults begin, as the
// recorded run does (src/build/recorded-run.ts).

export const SECOND = 1_000_000;

/** Seed `low` with no chaos, the faults listed, and every server making `bug`. */
export function described(
  low: number,
  bug: PlantedBug | null,
  interventions: readonly Intervention[],
): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug: bug,
    chaos: CALM,
    seed: { high: 0, low },
    interventions,
  };
}

/** The one server that leads at `time` in the seed's run with `bug` and no fault. */
export function leaderAt(low: number, bug: PlantedBug | null, time: number): NodeId {
  const probe = createRun(described(low, bug, []), { trace: false });
  probe.runUntil(micros(time));
  const leaders = probe.cluster().filter((server) => server.state === 'leader');
  const [leader] = leaders;
  if (leader === undefined || leaders.length !== 1) {
    throw new Error(`seed ${String(low)} has ${String(leaders.length)} leaders at ${String(time)}`);
  }
  return leader.node;
}

export interface Seen {
  readonly broken: readonly InvariantName[];
  readonly linearizable: Linearizability['kind'];
  readonly shape: Shape | null;
  readonly sentence: string | null;
}

/** Chaos seed `low` with `bug`, run to its end: whether it got there, and the rules it broke. */
export function chaosToEnd(
  low: number,
  bug: PlantedBug,
): { readonly finished: boolean; readonly broken: readonly InvariantName[] } {
  const run = createRun({ ...described(low, bug, []), chaos: CHAOS }, { trace: false });
  run.runUntil(micros(MAX_RUN_MICROS));
  return {
    finished: run.finished(),
    broken: run.verdict().violations.map((violation) => violation.invariant),
  };
}

/** The run of the description up to `until`: what the rules and the checker say of it. */
export function outcome(description: RunDescription, until: number): Seen {
  const run = createRun(description, { trace: false });
  run.runUntil(micros(until));
  const { violations, linearizable, explanation } = run.verdict();
  return {
    broken: violations.map((violation) => violation.invariant),
    linearizable: linearizable.kind,
    shape: explanation?.shape ?? null,
    sentence: explanation?.sentence ?? null,
  };
}
