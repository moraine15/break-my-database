import { assert } from '../assert.ts';
import type { Fault, Intervention } from './faults.ts';
import { createRng } from './rng.ts';
import type { Seed } from './rng.ts';
import { MAX_NODES, micros, nodeId } from './units.ts';
import type { Micros, NodeId } from './units.ts';

/**
 * The most faults a schedule holds. With the 160 a run takes from outside, this fills the
 * kernel's room for faults, MAX_INTERVENTIONS, exactly (decision 0008).
 */
export const MAX_CHAOS_FAULTS = 96;

const SECOND = 1_000_000;

/**
 * The faults a run with chaos on has from its seed alone, in time order, all before `until`.
 *
 * Made before the run starts, on a stream of its own, so it is the same whatever the run does and
 * whatever faults a visitor adds (decision 0008). A fault that cuts or crashes is followed by the
 * fault that undoes it, so the cluster gets a chance to recover, except where that follow-up would
 * fall at or past the run's end: then it is left out.
 */
export function chaosSchedule(seed: Seed, servers: number, until: Micros): readonly Intervention[] {
  assert(
    Number.isInteger(servers) && servers >= 2 && servers <= MAX_NODES,
    'chaos needs 2 to 16 servers',
  );
  const draws = createRng(seed, 'faults');
  const made: Intervention[] = [];

  // In the order made. A later fault goes after every fault of its own time or earlier, so faults
  // of one instant keep the order they were made in. At most MAX_CHAOS_FAULTS turns.
  function add(at: number, fault: Fault): void {
    let place = made.length;
    while (place > 0 && (made[place - 1]?.at ?? 0) > at) {
      place -= 1;
    }
    made.splice(place, 0, { at: micros(at), fault });
  }

  // A follow-up that would fall at or after the run's end is left out.
  function addLater(at: number, fault: Fault): void {
    if (at < until) {
      add(at, fault);
    }
  }

  // Each turn makes two faults at most, and the turn stops first if two would not fit.
  let at = 0;
  for (let turn = 0; turn < MAX_CHAOS_FAULTS; turn += 1) {
    at += draws.between(SECOND, 4 * SECOND);
    if (at >= until || made.length + 2 > MAX_CHAOS_FAULTS) {
      break;
    }
    const pick = draws.below(20);
    const node = nodeId(draws.below(servers));
    if (pick <= 3) {
      add(at, { kind: 'crash', node });
      addLater(at + draws.between(SECOND, 8 * SECOND), { kind: 'restart', node });
    } else if (pick <= 6) {
      add(at, { kind: 'isolate', node });
      addLater(at + draws.between(SECOND, 6 * SECOND), { kind: 'heal-all' });
    } else if (pick <= 9) {
      // Every set of servers but none and all: both sides keep at least one. At most 16 turns.
      const members = draws.between(1, (1 << servers) - 2);
      const side: NodeId[] = [];
      for (let member = 0; member < servers; member += 1) {
        if (((members >>> member) & 1) === 1) {
          side.push(nodeId(member));
        }
      }
      add(at, { kind: 'partition', side });
      addLater(at + draws.between(SECOND, 6 * SECOND), { kind: 'heal-all' });
    } else if (pick <= 11) {
      const other = nodeId((node + 1 + draws.below(servers - 1)) % servers);
      add(at, { kind: 'cut-link', a: node, b: other });
      addLater(at + draws.between(SECOND, 6 * SECOND), { kind: 'heal-all' });
    } else if (pick <= 14) {
      add(at, { kind: 'pause', node, forMicros: micros(draws.between(100_000, 3 * SECOND)) });
    } else if (pick <= 17) {
      add(at, { kind: 'clock-rate', node, partsPerMillion: draws.between(500_000, 2_000_000) });
    } else {
      const other = nodeId((node + 1 + draws.below(servers - 1)) % servers);
      add(at, {
        kind: 'slow-link',
        a: node,
        b: other,
        extraMicros: micros(draws.between(20_000, 500_000)),
      });
    }
  }
  return made;
}
