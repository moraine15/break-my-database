import { assert } from '../assert.ts';
import { MAX_NODES, micros } from './units.ts';
import type { Micros, NodeId } from './units.ts';

/** A rate is parts per million of true speed: 1,000,000 is exact, 2,000,000 runs twice as fast. */
export const EXACT_RATE = 1_000_000;
export const MIN_RATE = 250_000;
export const MAX_RATE = 4_000_000;

export interface Clocks {
  /** What the node's own clock reads at true time `now`. */
  local(node: NodeId, now: Micros): Micros;
  /** From `now` on the clock runs at this rate. Its reading does not jump. */
  setRate(node: NodeId, now: Micros, partsPerMillion: number): void;
  /** The rate the node's clock runs at now, in parts per million. */
  rate(node: NodeId): number;
  /**
   * True time until the node's clock has moved on by `localDelay`, rounded up, so a timer never
   * fires early by the clock that set it.
   */
  trueDelay(node: NodeId, localDelay: Micros): Micros;
  snapshot(): ClocksSnapshot;
  restore(snapshot: ClocksSnapshot): void;
}

/** One clock: it read `reading` at true time `changedAt`, and has run at `rate` since. */
interface ClockState {
  readonly changedAt: number;
  readonly reading: number;
  readonly rate: number;
}

export interface ClocksSnapshot {
  readonly states: readonly ClockState[];
}

// Every product below stays far under 2^53 (9.0e15): a run lasts at most 120,000,000 microseconds,
// so a reading is at most 4 x 120,000,000, and a product with a rate is at most
// 120,000,000 x 4,000,000 = 4.8e14.
export function createClocks(nodes: number): Clocks {
  assert(Number.isInteger(nodes) && nodes >= 1 && nodes <= MAX_NODES, 'a run has 1 to 16 nodes');
  let states: ClockState[] = Array.from({ length: nodes }, () => ({
    changedAt: 0,
    reading: 0,
    rate: EXACT_RATE,
  }));

  function stateOf(node: NodeId): ClockState {
    const state = states[node];
    assert(state !== undefined, 'a clock exists for every node');
    return state;
  }

  function reading(state: ClockState, now: Micros): number {
    assert(now >= state.changedAt, 'a clock is not read before its last rate change');
    const scaled = (now - state.changedAt) * state.rate;
    return state.reading + (scaled - (scaled % EXACT_RATE)) / EXACT_RATE;
  }

  return {
    local(node, now) {
      return micros(reading(stateOf(node), now));
    },
    setRate(node, now, partsPerMillion) {
      assert(
        Number.isInteger(partsPerMillion) &&
          partsPerMillion >= MIN_RATE &&
          partsPerMillion <= MAX_RATE,
        'clock rate is a whole number from 250,000 to 4,000,000',
      );
      const state = stateOf(node);
      states[node] = { changedAt: now, reading: reading(state, now), rate: partsPerMillion };
    },
    rate(node) {
      return stateOf(node).rate;
    },
    trueDelay(node, localDelay) {
      const { rate } = stateOf(node);
      const scaled = localDelay * EXACT_RATE;
      const floor = (scaled - (scaled % rate)) / rate;
      return micros(scaled % rate === 0 ? floor : floor + 1);
    },
    snapshot() {
      return { states: states.slice() };
    },
    restore(snapshot) {
      states = snapshot.states.slice();
    },
  };
}
