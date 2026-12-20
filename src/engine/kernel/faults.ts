import { unreachable } from '../assert.ts';
import { MAX_RATE, MIN_RATE } from './clock.ts';
import { MAX_EXTRA_DELAY } from './network.ts';
import { MAX_AHEAD } from './queue.ts';
import type { Micros, NodeId } from './units.ts';

export type Fault =
  | { readonly kind: 'cut-link'; readonly a: NodeId; readonly b: NodeId }
  | { readonly kind: 'isolate'; readonly node: NodeId }
  | { readonly kind: 'partition'; readonly side: readonly NodeId[] }
  | { readonly kind: 'crash'; readonly node: NodeId }
  | { readonly kind: 'restart'; readonly node: NodeId }
  | { readonly kind: 'pause'; readonly node: NodeId; readonly forMicros: Micros }
  | { readonly kind: 'clock-rate'; readonly node: NodeId; readonly partsPerMillion: number }
  | {
      readonly kind: 'slow-link';
      readonly a: NodeId;
      readonly b: NodeId;
      readonly extraMicros: Micros;
    }
  | { readonly kind: 'heal-all' };

/** A fault at a moment of the run. */
export interface Intervention {
  readonly at: Micros;
  readonly fault: Fault;
}

/**
 * The most faults one run can have, from the start and injected together. A fault waits in the
 * queue's room for items pushed ahead, and this is all of that room, so a fault always finds a
 * place.
 */
export const MAX_INTERVENTIONS = MAX_AHEAD;

/** The longest a node can be paused: 30 seconds. */
export const MAX_PAUSE = 30_000_000;

export type FaultProblem =
  | 'no such server'
  | 'a link joins two different servers'
  | 'a partition names each server once'
  | 'a partition leaves servers on both sides'
  | 'a pause lasts between 1 microsecond and 30 seconds'
  | 'a clock runs between a quarter and four times true speed'
  | 'a slow link adds 5 seconds at most';

type FaultCheck = { readonly ok: true } | { readonly ok: false; readonly reason: FaultProblem };

const fine: FaultCheck = { ok: true };

function refuse(reason: FaultProblem): FaultCheck {
  return { ok: false, reason };
}

/**
 * A server of this run. From outside anything can stand where a server id should, a hole in an
 * array included (a structured clone keeps holes), so this looks at the value itself.
 */
function isServer(value: unknown, servers: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < servers;
}

/** For a fault that comes from outside: the Lab's controls or a run link. Never throws. */
export function checkFault(fault: Fault, servers: number): FaultCheck {
  switch (fault.kind) {
    case 'cut-link':
    case 'slow-link': {
      if (!isServer(fault.a, servers) || !isServer(fault.b, servers)) {
        return refuse('no such server');
      }
      if (fault.a === fault.b) {
        return refuse('a link joins two different servers');
      }
      if (fault.kind === 'slow-link' && fault.extraMicros > MAX_EXTRA_DELAY) {
        return refuse('a slow link adds 5 seconds at most');
      }
      return fine;
    }
    case 'partition': {
      const { side } = fault;
      // By index, so a hole is looked at too. At most servers + 1 turns: a longer side names some
      // server twice, or one that does not exist.
      for (let place = 0; place < side.length && place <= servers; place += 1) {
        if (!isServer(side[place], servers)) {
          return refuse('no such server');
        }
      }
      if (side.length > servers || new Set(side).size !== side.length) {
        return refuse('a partition names each server once');
      }
      if (side.length === 0 || side.length === servers) {
        return refuse('a partition leaves servers on both sides');
      }
      return fine;
    }
    case 'isolate':
    case 'crash':
    case 'restart':
      return isServer(fault.node, servers) ? fine : refuse('no such server');
    case 'pause':
      if (!isServer(fault.node, servers)) {
        return refuse('no such server');
      }
      return fault.forMicros >= 1 && fault.forMicros <= MAX_PAUSE
        ? fine
        : refuse('a pause lasts between 1 microsecond and 30 seconds');
    case 'clock-rate':
      if (!isServer(fault.node, servers)) {
        return refuse('no such server');
      }
      return Number.isInteger(fault.partsPerMillion) &&
        fault.partsPerMillion >= MIN_RATE &&
        fault.partsPerMillion <= MAX_RATE
        ? fine
        : refuse('a clock runs between a quarter and four times true speed');
    case 'heal-all':
      return fine;
    default:
      return unreachable(fault);
  }
}

export type InterventionsProblem =
  FaultProblem | 'a run has 256 faults at most' | 'faults are listed in time order';

/** `index` is the first entry at fault. */
export type InterventionsCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: InterventionsProblem; readonly index: number };

/** For a run's whole list of faults from outside, such as a run link. Never throws. */
export function checkInterventions(
  interventions: readonly Intervention[],
  servers: number,
): InterventionsCheck {
  // At most MAX_INTERVENTIONS + 1 turns: the entry after the last one allowed is refused.
  for (const [index, intervention] of interventions.entries()) {
    if (index >= MAX_INTERVENTIONS) {
      return { ok: false, reason: 'a run has 256 faults at most', index };
    }
    const check = checkFault(intervention.fault, servers);
    if (!check.ok) {
      return { ok: false, reason: check.reason, index };
    }
    const before = interventions[index - 1];
    if (before !== undefined && intervention.at < before.at) {
      return { ok: false, reason: 'faults are listed in time order', index };
    }
  }
  return { ok: true };
}

/**
 * The fault as unsigned 32-bit numbers, for the fingerprint. The first is the kind's number. These
 * numbers are part of every recorded run: changing one breaks every run link made before.
 */
export function faultWords(fault: Fault): readonly number[] {
  switch (fault.kind) {
    case 'cut-link':
      return [0, fault.a, fault.b];
    case 'isolate':
      return [1, fault.node];
    case 'partition': {
      // One bit per server, so the order the side is written in does not matter.
      // A run has at most 16 nodes, so the loop makes at most 16 turns.
      let members = 0;
      for (const member of fault.side) {
        members |= 1 << member;
      }
      return [2, members];
    }
    case 'crash':
      return [3, fault.node];
    case 'restart':
      return [4, fault.node];
    case 'pause':
      return [5, fault.node, fault.forMicros];
    case 'clock-rate':
      return [6, fault.node, fault.partsPerMillion];
    case 'slow-link':
      return [7, fault.a, fault.b, fault.extraMicros];
    case 'heal-all':
      return [8];
    default:
      return unreachable(fault);
  }
}
