import { assert } from '../assert.ts';
import type { Micros } from './units.ts';

/**
 * The most pushed items that can wait at once. A run that needs more has a bug, not a big
 * workload.
 */
export const MAX_PENDING = 16_384;
/**
 * The most items pushed ahead that can wait at once. They have their own room, so they never take
 * the place of a pushed item, and pushed items never take theirs.
 */
export const MAX_AHEAD = 256;

export interface Entry<T> {
  readonly time: Micros;
  readonly item: T;
}

/** Items are treated as values that never change; a snapshot shares them. */
export interface EventQueue<T> {
  push(time: Micros, item: T): void;
  /**
   * Like push, but at its instant the item comes before every item that was only pushed.
   * It exists for faults: a fault must run before the other events of its instant, whether it
   * was known from the start or injected a moment before, and plain push order cannot give that.
   */
  pushAhead(time: Micros, item: T): void;
  pop(): Entry<T> | undefined;
  nextTime(): Micros | undefined;
  size(): number;
  snapshot(): QueueSnapshot<T>;
  restore(snapshot: QueueSnapshot<T>): void;
}

interface Slot<T> {
  readonly time: Micros;
  /** Breaks ties between slots at one instant: the lower number pops first. */
  readonly order: number;
  readonly item: T;
}

export interface QueueSnapshot<T> {
  readonly slots: readonly Slot<T>[];
  readonly nextPushOrder: number;
  readonly nextAheadOrder: number;
  readonly aheadWaiting: number;
}

// Order numbers below this belong to pushAhead, the rest to push. Both counters count up by one, so
// two items never share a number and the numbers stay far below 2^53.
const FIRST_PUSH_ORDER = 1_048_576;

// The heap holds MAX_PENDING + MAX_AHEAD = 16,640 slots at most. Level k of a heap holds the indices
// 2^k - 1 to 2^(k+1) - 2, so the last index, 16,639, is on level 14 (16,383 to 32,766): no slot is
// more than 14 steps from the root, and sifting climbs or descends one level per step. The bound
// holds for any heap of up to 32,767 slots.
const HEAP_DEPTH = 14;

function comesBefore<T>(first: Slot<T>, second: Slot<T>): boolean {
  return first.time < second.time || (first.time === second.time && first.order < second.order);
}

export function createQueue<T>(): EventQueue<T> {
  const heap: Slot<T>[] = [];
  let nextPushOrder = FIRST_PUSH_ORDER;
  let nextAheadOrder = 0;
  // Items pushed ahead that are still in the heap; the rest of the heap was only pushed.
  let aheadWaiting = 0;

  function slotAt(index: number): Slot<T> {
    const slot = heap[index];
    assert(slot !== undefined, 'a heap index is inside the heap');
    return slot;
  }

  // Both sifts carry the moving slot down or up as a hole, and write it once at the end.
  function siftUp(from: number): void {
    const moving = slotAt(from);
    let index = from;
    for (let level = 0; level < HEAP_DEPTH && index > 0; level += 1) {
      const parentIndex = (index - 1 - ((index - 1) % 2)) / 2;
      const parent = slotAt(parentIndex);
      if (!comesBefore(moving, parent)) {
        break;
      }
      heap[index] = parent;
      index = parentIndex;
    }
    heap[index] = moving;
  }

  function siftDown(from: number): void {
    const moving = slotAt(from);
    let index = from;
    for (let level = 0; level < HEAP_DEPTH; level += 1) {
      const left = 2 * index + 1;
      if (left >= heap.length) {
        break;
      }
      const right = left + 1;
      const childIndex =
        right < heap.length && comesBefore(slotAt(right), slotAt(left)) ? right : left;
      const child = slotAt(childIndex);
      if (!comesBefore(child, moving)) {
        break;
      }
      heap[index] = child;
      index = childIndex;
    }
    heap[index] = moving;
  }

  function add(time: Micros, order: number, item: T): void {
    heap.push({ time, order, item });
    siftUp(heap.length - 1);
  }

  return {
    push(time, item) {
      assert(heap.length - aheadWaiting < MAX_PENDING, 'queue is full');
      add(time, nextPushOrder, item);
      nextPushOrder += 1;
    },
    pushAhead(time, item) {
      assert(aheadWaiting < MAX_AHEAD, 'queue is full of items pushed ahead');
      assert(nextAheadOrder < FIRST_PUSH_ORDER, 'too many items pushed ahead');
      add(time, nextAheadOrder, item);
      nextAheadOrder += 1;
      aheadWaiting += 1;
    },
    pop() {
      if (heap.length === 0) {
        return undefined;
      }
      const first = slotAt(0);
      if (first.order < FIRST_PUSH_ORDER) {
        aheadWaiting -= 1;
      }
      const last = heap.pop();
      assert(last !== undefined, 'a heap that had a first slot has a last');
      if (heap.length > 0) {
        heap[0] = last;
        siftDown(0);
      }
      return { time: first.time, item: first.item };
    },
    nextTime() {
      return heap.length === 0 ? undefined : slotAt(0).time;
    },
    size() {
      return heap.length;
    },
    snapshot() {
      return { slots: heap.slice(), nextPushOrder, nextAheadOrder, aheadWaiting };
    },
    restore(snapshot) {
      heap.length = 0;
      for (const slot of snapshot.slots) {
        heap.push(slot);
      }
      nextPushOrder = snapshot.nextPushOrder;
      nextAheadOrder = snapshot.nextAheadOrder;
      aheadWaiting = snapshot.aheadWaiting;
    },
  };
}
