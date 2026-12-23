import type { Linearizability } from '../engine/check/linearizable.ts';
import type { Operation } from '../engine/clients/history.ts';
import { micros } from '../engine/kernel/units.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { Role } from '../engine/raft/types.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { CALM, createRun, ENGINE_VERSION } from '../engine/run.ts';
import type { ClusterView, RunDescription } from '../engine/run.ts';

// The one run the pages show. It is computed in every build, so a change in the engine's
// behaviour changes the pictures with it and none of them is ever stale.

const SECOND = 1_000_000;
const CUT = 2 * SECOND;
const HEAL = 4 * SECOND;
const UNTIL = 6 * SECOND;
// The seed the design's own sketches show: a run link reads it as 9C41-07E2.
export const SEED = { high: 0, low: 0x9c4107e2 } as const;

export interface RecordedRun {
  /** Replays this run exactly. */
  readonly description: RunDescription;
  /** At the moment the recording stops. */
  readonly fingerprint: number;
  /** 6 s: where the recording stops. */
  readonly until: Micros;
  /** The time of the first event at or past `until`, where the run stands still. */
  readonly stoppedAt: Micros;
  /** When the old leader was cut off: 2 s and 1 microsecond. */
  readonly cutAt: Micros;
  /** 4 s and 1 microsecond. */
  readonly healedAt: Micros;
  readonly oldLeader: NodeId;
  readonly newLeader: NodeId;
  readonly events: number;
  readonly trace: readonly TraceEvent[];
  readonly operations: readonly Operation[];
  /** The checker's answer for those operations: whether one order explains every answer. */
  readonly linearizable: Linearizability;
  /** The cluster where the recording stops. */
  readonly cluster: ClusterView;
}

const calm = (interventions: RunDescription['interventions']): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: SEED,
  interventions,
});

/** Each server's last role among the trace's first `count` events. */
function lastRoles(trace: readonly TraceEvent[], count: number): Map<NodeId, Role> {
  const roles = new Map<NodeId, Role>();
  for (const event of trace.slice(0, count)) {
    if (event.kind === 'role') {
      roles.set(event.node, event.role);
    }
  }
  return roles;
}

/** The one server whose last role is leader, or a build that stops: the pages show no other run. */
function onlyLeader(roles: Map<NodeId, Role>, when: string): NodeId {
  const leaders = [...roles].filter(([, role]) => role === 'leader').map(([node]) => node);
  const [leader] = leaders;
  if (leader === undefined || leaders.length !== 1) {
    throw new Error(`the recorded run has ${String(leaders.length)} leaders ${when}`);
  }
  return leader;
}

/**
 * Seed 9C41-07E2, no chaos: run to 2 s, cut off the leader, run to 4 s, heal everything, run to 6 s.
 * The faults are written into the description at 2 s and 4 s plus one microsecond, so the cut
 * lands at that exact moment; a first, shorter run finds who leads then.
 */
function record(): RecordedRun {
  const probe = createRun(calm([]));
  probe.runUntil(micros(CUT));
  const upToCut = probe.trace().filter((event) => event.at <= CUT).length;
  const oldLeader = onlyLeader(lastRoles(probe.trace(), upToCut), 'at 2 s');

  const cutAt = micros(CUT + 1);
  const healedAt = micros(HEAL + 1);
  const description = calm([
    { at: cutAt, fault: { kind: 'isolate', node: oldLeader } },
    { at: healedAt, fault: { kind: 'heal-all' } },
  ]);
  const run = createRun(description);
  run.runUntil(micros(UNTIL));
  const trace = run.trace();

  const cut = trace.findIndex((event) => event.kind === 'fault');
  if (cut < 0 || lastRoles(trace, cut).get(oldLeader) !== 'leader') {
    throw new Error('the server cut off in the recorded run was not its leader');
  }
  const newLeader = onlyLeader(lastRoles(trace, trace.length), 'at the end');

  return {
    description,
    fingerprint: run.fingerprint(),
    until: micros(UNTIL),
    stoppedAt: run.now(),
    cutAt,
    healedAt,
    oldLeader,
    newLeader,
    events: run.events(),
    trace,
    operations: run.operations(),
    linearizable: run.verdict().linearizable,
    cluster: run.cluster(),
  };
}

let remembered: RecordedRun | undefined;

/** The recorded run, computed once in a build or a test file and then remembered. */
export function recordedRun(): RecordedRun {
  remembered ??= record();
  return remembered;
}
