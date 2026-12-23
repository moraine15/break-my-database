import type { Fault, Intervention } from '../engine/kernel/faults.ts';
import { MAX_INTERVENTIONS } from '../engine/kernel/sim.ts';
import { MAX_NODES } from '../engine/kernel/units.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { PlantedBug, RunDescription } from '../engine/run.ts';

// Checks of what comes from the page. Its messages are typed, but the session answers anything
// without throwing, so a fault or a description is looked at before the engine sees it.

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/** A whole number from 0; the kernel's own checks say whether it is in range. */
export function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** A whole number, as a server id: the kernel's `checkFault` says whether there is such a server. */
function asNode(value: unknown): NodeId | null {
  return isWhole(value) ? (value as NodeId) : null;
}

/** A whole number of microseconds; the kernel's checks say whether it is in range. */
function asMicros(value: unknown): Micros | null {
  return isWhole(value) ? (value as Micros) : null;
}

/**
 * The servers of a partition's side. A for..of gives a hole as undefined, so a hole is seen (a
 * structured clone keeps holes, and `every` would skip one). At most MAX_NODES turns: a longer
 * side is refused first.
 */
function asSide(value: unknown): NodeId[] | null {
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null;
  }
  const side: NodeId[] = [];
  for (const item of value as readonly unknown[]) {
    const member = asNode(item);
    if (member === null) {
      return null;
    }
    side.push(member);
  }
  return side;
}

/**
 * A fault from the page, rebuilt from the fields its kind has and nothing else, or null when it
 * is not shaped like one. `checkFault`, through `Run.inject`, says whether it can happen.
 */
export function cleanFault(value: unknown): Fault | null {
  if (!isRecord(value)) {
    return null;
  }
  switch (value.kind) {
    case 'cut-link': {
      const [a, b] = [asNode(value.a), asNode(value.b)];
      return a === null || b === null ? null : { kind: 'cut-link', a, b };
    }
    case 'slow-link': {
      const [a, b, extraMicros] = [asNode(value.a), asNode(value.b), asMicros(value.extraMicros)];
      return a === null || b === null || extraMicros === null
        ? null
        : { kind: 'slow-link', a, b, extraMicros };
    }
    case 'isolate':
    case 'crash':
    case 'restart': {
      const node = asNode(value.node);
      return node === null ? null : { kind: value.kind, node };
    }
    case 'pause': {
      const [node, forMicros] = [asNode(value.node), asMicros(value.forMicros)];
      return node === null || forMicros === null ? null : { kind: 'pause', node, forMicros };
    }
    case 'clock-rate': {
      const node = asNode(value.node);
      const partsPerMillion = value.partsPerMillion;
      return node === null || !isWhole(partsPerMillion)
        ? null
        : { kind: 'clock-rate', node, partsPerMillion };
    }
    case 'partition': {
      const side = asSide(value.side);
      return side === null ? null : { kind: 'partition', side };
    }
    case 'heal-all':
      return { kind: 'heal-all' };
    default:
      return null;
  }
}

/**
 * A description from the page, rebuilt from its known fields, or null when it is not shaped like
 * one; `checkDescription` then says whether it can run. A for..of gives a hole in its faults as
 * undefined, so a hole is seen; at most MAX_INTERVENTIONS + 1 turns, since checkDescription refuses
 * a longer list.
 */
export function cleanDescription(value: unknown): RunDescription | null {
  if (!isRecord(value)) {
    return null;
  }
  const { engineVersion, plantedBug, chaos, seed, interventions } = value;
  if (
    !isRecord(seed) ||
    !isRecord(chaos) ||
    !Array.isArray(interventions) ||
    interventions.length > MAX_INTERVENTIONS + 1
  ) {
    return null;
  }
  const faults: Intervention[] = [];
  for (const intervention of interventions as readonly unknown[]) {
    if (!isRecord(intervention)) {
      return null;
    }
    const at = asMicros(intervention.at);
    const fault = cleanFault(intervention.fault);
    if (at === null || fault === null) {
      return null;
    }
    faults.push({ at, fault });
  }
  return {
    engineVersion: engineVersion as number,
    plantedBug: plantedBug as PlantedBug | null,
    chaos: { messages: chaos.messages as boolean, schedule: chaos.schedule as boolean },
    seed: { high: seed.high as number, low: seed.low as number },
    interventions: faults,
  };
}
