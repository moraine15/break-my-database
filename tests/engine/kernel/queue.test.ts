import { describe, expect, it } from 'vitest';
import { createQueue, MAX_AHEAD, MAX_PENDING } from '../../../src/engine/kernel/queue.ts';
import type { EventQueue } from '../../../src/engine/kernel/queue.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';

function drain<T>(queue: EventQueue<T>): T[] {
  const items: T[] = [];
  for (let entry = queue.pop(); entry !== undefined; entry = queue.pop()) items.push(entry.item);
  return items;
}

describe('event queue', () => {
  it('pops in time order', () => {
    const queue = createQueue<string>();
    queue.push(micros(30), 'c');
    queue.push(micros(10), 'a');
    queue.push(micros(20), 'b');
    expect(drain(queue)).toEqual(['a', 'b', 'c']);
  });

  it('pops items at one instant in the order they were pushed', () => {
    const queue = createQueue<number>();
    for (let item = 0; item < 100; item += 1) queue.push(micros(7), item);
    expect(drain(queue)).toEqual(Array.from({ length: 100 }, (_, item) => item));
  });

  it('pops an item pushed ahead before the others at its instant, and after every earlier instant', () => {
    const queue = createQueue<string>();
    queue.push(micros(5), 'early');
    queue.push(micros(10), 'first');
    queue.pushAhead(micros(10), 'fault 1');
    queue.push(micros(10), 'second');
    queue.pushAhead(micros(10), 'fault 2');
    expect(drain(queue)).toEqual(['early', 'fault 1', 'fault 2', 'first', 'second']);
  });

  it('tells the next time and the size without taking anything', () => {
    const queue = createQueue<string>();
    expect(queue.nextTime()).toBeUndefined();
    expect(queue.pop()).toBeUndefined();
    queue.push(micros(9), 'x');
    queue.push(micros(4), 'y');
    expect(queue.nextTime()).toBe(4);
    expect(queue.size()).toBe(2);
  });

  it('keeps any mix of pushes in order', () => {
    const rng = createRng({ high: 4, low: 4 }, 'network');
    for (let round = 0; round < 200; round += 1) {
      const queue = createQueue<number>();
      const expected: { time: number; order: number }[] = [];
      for (let order = 0; order < 300; order += 1) {
        const time = rng.below(50);
        queue.push(micros(time), order);
        expected.push({ time, order });
      }
      expected.sort((a, b) => a.time - b.time || a.order - b.order);
      expect(drain(queue)).toEqual(expected.map((entry) => entry.order));
    }
  });

  it('stops loudly when it is full', () => {
    const queue = createQueue<number>();
    for (let item = 0; item < MAX_PENDING; item += 1) queue.push(micros(0), item);
    expect(() => {
      queue.push(micros(0), 0);
    }).toThrow('queue is full');
  });

  it('keeps its own room for items pushed ahead, which a queue full of pushed items still has', () => {
    const queue = createQueue<number>();
    for (let item = 0; item < MAX_PENDING; item += 1) queue.push(micros(0), item);
    for (let item = 0; item < MAX_AHEAD; item += 1) queue.pushAhead(micros(0), item);
    expect(queue.size()).toBe(MAX_PENDING + MAX_AHEAD);
    expect(() => {
      queue.pushAhead(micros(0), 0);
    }).toThrow('queue is full');
    queue.pop(); // an item pushed ahead comes first, and leaves its room free
    queue.pushAhead(micros(0), 0);
    expect(() => {
      queue.push(micros(0), 0);
    }).toThrow('queue is full');
  });

  it('takes as many pushed items when it holds items pushed ahead', () => {
    const queue = createQueue<number>();
    for (let item = 0; item < MAX_AHEAD; item += 1) queue.pushAhead(micros(0), item);
    for (let item = 0; item < MAX_PENDING; item += 1) queue.push(micros(0), item);
    expect(() => {
      queue.push(micros(0), 0);
    }).toThrow('queue is full');
  });

  it('remembers through a snapshot how many items pushed ahead it holds', () => {
    const queue = createQueue<number>();
    for (let item = 0; item < MAX_AHEAD; item += 1) queue.pushAhead(micros(0), item);
    const full = queue.snapshot();
    drain(queue);
    queue.restore(full);
    expect(() => {
      queue.pushAhead(micros(0), 0);
    }).toThrow('queue is full');

    const empty = createQueue<number>();
    const none = empty.snapshot();
    for (let item = 0; item < MAX_AHEAD; item += 1) empty.pushAhead(micros(0), item);
    empty.restore(none);
    for (let item = 0; item < MAX_AHEAD; item += 1) empty.pushAhead(micros(0), item);
    expect(empty.size()).toBe(MAX_AHEAD);
  });

  it('goes back to a snapshot, which later pushes and pops do not change', () => {
    const queue = createQueue<string>();
    queue.push(micros(2), 'b');
    queue.pushAhead(micros(2), 'a');
    const saved = queue.snapshot();
    queue.push(micros(1), 'later');
    queue.pop();
    queue.restore(saved);
    queue.push(micros(2), 'c');
    expect(drain(queue)).toEqual(['a', 'b', 'c']);
    queue.restore(saved);
    expect(drain(queue)).toEqual(['a', 'b']);
  });
});
