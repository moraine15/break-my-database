import { assert } from '../assert.ts';
import { MAX_NODES } from './units.ts';
import type { NodeId } from './units.ts';

/** `S` is a value that never changes once written; a snapshot shares it. */
export interface Disks<S> {
  /** What the node reads back at once. Lost in a crash until it is synced. */
  write(node: NodeId, state: S): void;
  /** Everything written so far is now safe. */
  sync(node: NodeId): void;
  read(node: NodeId): S;
  /** Throws away whatever was written after the last sync. */
  crash(node: NodeId): void;
  snapshot(): DisksSnapshot<S>;
  restore(snapshot: DisksSnapshot<S>): void;
}

/** One disk: `written` is what a read sees, `safe` is what a crash leaves behind. */
interface DiskState<S> {
  readonly written: S;
  readonly safe: S;
}

export interface DisksSnapshot<S> {
  readonly states: readonly DiskState<S>[];
}

export function createDisks<S>(nodes: number, blank: S): Disks<S> {
  assert(Number.isInteger(nodes) && nodes >= 1 && nodes <= MAX_NODES, 'a run has 1 to 16 nodes');
  let states: DiskState<S>[] = Array.from({ length: nodes }, () => ({
    written: blank,
    safe: blank,
  }));

  function stateOf(node: NodeId): DiskState<S> {
    const state = states[node];
    assert(state !== undefined, 'a disk exists for every node');
    return state;
  }

  return {
    write(node, state) {
      states[node] = { written: state, safe: stateOf(node).safe };
    },
    sync(node) {
      const { written } = stateOf(node);
      states[node] = { written, safe: written };
    },
    read(node) {
      return stateOf(node).written;
    },
    crash(node) {
      const { safe } = stateOf(node);
      states[node] = { written: safe, safe };
    },
    snapshot() {
      return { states: states.slice() };
    },
    restore(snapshot) {
      states = snapshot.states.slice();
    },
  };
}
