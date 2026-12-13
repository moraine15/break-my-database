import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import {
  append,
  emptyLog,
  entriesFrom,
  entryAt,
  grewFrom,
  keepUpTo,
  lastIndex,
  termAt,
} from '../../../src/engine/raft/log.ts';
import type { Log } from '../../../src/engine/raft/log.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Entry } from '../../../src/engine/raft/types.ts';

const entry = (at: number): Entry => ({ term: term(at), command: { kind: 'noop' } });
const logOf = (...entries: Entry[]): Log => entries.reduce(append, emptyLog());
function pick<T>(items: readonly T[], at: number): T {
  const found = items[at];
  if (found === undefined) {
    throw new Error('no such slot');
  }
  return found;
}
/** Where the log and the array first part (compared with ===), or -1 when they are the same. */
function firstDifference(log: Log, array: readonly Entry[]): number {
  if (log.length !== array.length) {
    return Math.min(log.length, array.length);
  }
  for (let at = 0; at < array.length; at += 1) {
    if (entryAt(log, index(at + 1)) !== array[at]) {
      return at;
    }
  }
  return -1;
}
const entriesOf = (log: Log): Entry[] =>
  Array.from({ length: log.length }, (_, i) => entryAt(log, index(i + 1)));

describe('log', () => {
  it('counts positions from 1', () => {
    const [e1, e2, e3] = [entry(1), entry(1), entry(2)] as const;
    const log = logOf(e1, e2, e3);
    expect(lastIndex(log)).toBe(3);
    expect([0, 1, 2, 3].map((at) => termAt(log, index(at)))).toEqual([0, 1, 1, 2]);
    expect(entryAt(log, index(3))).toBe(e3);
  });

  it('refuses a position it does not have', () => {
    const log = logOf(entry(1), entry(1), entry(2));
    expect(() => termAt(log, index(4))).toThrow('no such position');
    expect(() => entryAt(log, index(0))).toThrow('no such position');
    expect(() => keepUpTo(log, index(4))).toThrow('no such position');
  });

  it('leaves an older version as it was', () => {
    const [e1, e2, e3, e4] = [entry(1), entry(1), entry(2), entry(3)] as const;
    const a = logOf(e1, e2);
    const b = append(a, e3);
    const c = append(a, e4);
    expect(entriesOf(a)).toEqual([e1, e2]);
    expect(entryAt(b, index(3))).toBe(e3);
    expect(entryAt(c, index(3))).toBe(e4);
    expect(entryAt(b, index(3))).toBe(e3);
    expect(lastIndex(a)).toBe(2);
  });

  it('keeps a prefix and grows again from it', () => {
    const [e1, e2, e3, e5] = [entry(1), entry(1), entry(2), entry(4)] as const;
    const b = logOf(e1, e2, e3);
    const d = keepUpTo(b, index(1));
    const f = append(d, e5);
    expect(entriesOf(d)).toEqual([e1]);
    expect(entriesOf(f)).toEqual([e1, e5]);
    expect(entriesOf(b)).toEqual([e1, e2, e3]);
  });

  it('hands out entries as an array of their own', () => {
    const [e1, e2, e3] = [entry(1), entry(1), entry(2)] as const;
    const log = logOf(e1, e2, e3);
    expect(entriesFrom(log, index(2), 64)).toEqual([e2, e3]);
    expect(entriesFrom(log, index(2), 1)).toEqual([e2]);
    expect(entriesFrom(log, index(4), 64)).toEqual([]);
    (entriesFrom(log, index(2), 64) as Entry[]).push(entry(9));
    expect(entriesOf(log)).toEqual([e1, e2, e3]);
  });

  it('knows a log that only grew', () => {
    const [e1, e2, e3, e4, e5] = [entry(1), entry(1), entry(2), entry(3), entry(4)] as const;
    const a = logOf(e1, e2);
    const b = append(a, e3);
    const c = append(a, e4);
    const f = append(keepUpTo(b, index(1)), e5);
    expect(grewFrom(b, a)).toBe(true);
    expect(grewFrom(a, a)).toBe(true);
    expect(grewFrom(a, b)).toBe(false);
    expect(grewFrom(c, b)).toBe(false);
    expect(grewFrom(f, b)).toBe(false);
  });

  it('behaves like a plain array under any mix of steps', () => {
    const rng = createRng({ high: 3, low: 3 }, 'network');
    const POOL = 8;
    const versions: Log[] = Array.from({ length: POOL }, () => emptyLog());
    const plain: Entry[][] = Array.from({ length: POOL }, () => []);
    for (let step = 0; step < 3000; step += 1) {
      const slot = rng.below(POOL);
      const action = rng.below(3);
      const current = pick(versions, slot);
      const array = pick(plain, slot);
      if (action === 0) {
        const added = entry(rng.below(5));
        versions[slot] = append(current, added);
        plain[slot] = array.concat([added]);
      } else if (action === 1) {
        const keep = rng.below(array.length + 1);
        versions[slot] = keepUpTo(current, index(keep));
        plain[slot] = array.slice(0, keep);
      } else {
        const into = rng.below(POOL);
        versions[into] = current;
        plain[into] = array.slice();
      }
      for (let at = 0; at < POOL; at += 1) {
        expect(firstDifference(pick(versions, at), pick(plain, at))).toBe(-1);
      }
    }
  });
});
