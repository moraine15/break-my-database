import { assert } from '../assert.ts';

/** A time or a duration, in whole virtual microseconds. */
export type Micros = number & { readonly unit: 'micros' };

/** Which node: 0 to MAX_NODES - 1. */
export type NodeId = number & { readonly unit: 'node' };

export const MAX_NODES = 16;

// The two functions below cast the kernel's units from plain numbers. Raft's units are cast
// in raft/types.ts. Everything else gets its units from one of the two places, so a node id
// cannot be passed where a time is wanted.

export function micros(value: number): Micros {
  assert(Number.isSafeInteger(value) && value >= 0, 'a time is a whole number of microseconds');
  return value as Micros;
}

export function nodeId(value: number): NodeId {
  assert(Number.isInteger(value) && value >= 0 && value < MAX_NODES, 'a node id is 0 to 15');
  return value as NodeId;
}
