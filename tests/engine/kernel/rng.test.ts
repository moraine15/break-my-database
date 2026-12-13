import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import type { Rng, Seed, Stream } from '../../../src/engine/kernel/rng.ts';

const zero: Seed = { high: 0, low: 0 };
const take = (rng: Rng, count: number): number[] =>
  Array.from({ length: count }, () => rng.uint32());

describe('rng', () => {
  it('matches the reference output of xoshiro128**', () => {
    const rng = createRng(zero, 'network');
    rng.restore([1, 2, 3, 4]);
    expect(take(rng, 10)).toEqual([
      11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849, 3729100597,
      4258142804,
    ]);
  });

  it.each<[Seed, Stream, number[]]>([
    [zero, 'network', [3809008728, 4276790655, 770135221]],
    [zero, 'timers', [2593616288, 4209408505, 2527753147]],
    [zero, 'clients', [3753829717, 3801601893, 2337265129]],
    [zero, 'chaos', [3635081482, 1849055994, 3090077702]],
    [{ high: 0x9c4107e2, low: 0x5eed5eed }, 'network', [4162604576, 2628942201, 237894606]],
    [{ high: 0x9c4107e2, low: 0x5eed5eed }, 'timers', [1052253249, 2747477883, 3774303860]],
    [{ high: 0x9c4107e2, low: 0x5eed5eed }, 'clients', [3145406682, 454734031, 894806774]],
    [{ high: 0x9c4107e2, low: 0x5eed5eed }, 'chaos', [2788700038, 2937389766, 3612041317]],
    [zero, 'faults', [1773511526, 792415593, 1693574557]],
    [{ high: 0x9c4107e2, low: 0x5eed5eed }, 'faults', [456431091, 1234889845, 4153431642]],
  ])('gives seed %o, stream %s its own numbers', (seed, stream, expected) => {
    expect(take(createRng(seed, stream), 3)).toEqual(expected);
  });

  it('never starts from the all-zero state, which would give zero for ever', () => {
    // The one seed whose first two state words are both zero.
    const rng = createRng({ high: 0x61c88647, low: 0xc3910c8e }, 'network');
    expect(rng.state()).toEqual([0, 0, 0x92ca2f0e, 0x1b147dcc]);
  });

  it('draws below a bound without favouring any value', () => {
    const rng = createRng(zero, 'network');
    const counts = [0, 0, 0, 0, 0, 0];
    for (let roll = 0; roll < 60_000; roll += 1) {
      const face = rng.below(6);
      counts[face] = (counts[face] ?? 0) + 1;
    }
    expect(counts).toEqual([10018, 9973, 10090, 10080, 9944, 9895]);
  });

  it('reaches both ends of a range and never leaves it', () => {
    const rng = createRng(zero, 'network');
    let smallest = Infinity;
    let largest = -Infinity;
    for (let draw = 0; draw < 100_000; draw += 1) {
      const value = rng.between(2_000, 10_000);
      smallest = Math.min(smallest, value);
      largest = Math.max(largest, value);
    }
    expect(smallest).toBe(2_000);
    expect(largest).toBe(10_000);
  });

  it('says yes as often as the odds given', () => {
    const rng = createRng(zero, 'chaos');
    let yes = 0;
    for (let draw = 0; draw < 50_000; draw += 1) {
      if (rng.chance(1, 50)) yes += 1;
    }
    expect(yes).toBeGreaterThan(850);
    expect(yes).toBeLessThan(1_150);
    expect(rng.chance(0, 5)).toBe(false);
    expect(rng.chance(5, 5)).toBe(true);
  });

  it('continues the same sequence from a saved state', () => {
    const rng = createRng(zero, 'timers');
    take(rng, 5);
    const saved = rng.state();
    const next = take(rng, 5);
    rng.restore(saved);
    expect(take(rng, 5)).toEqual(next);
  });

  it('accepts the largest bound and refuses bounds, ranges, odds and seeds that are wrong', () => {
    const rng = createRng({ high: 0xffffffff, low: 0xffffffff }, 'network');
    expect(rng.below(1)).toBe(0);
    expect(rng.below(2 ** 32)).toBeLessThan(2 ** 32);
    for (const bad of [0, -1, 1.5, 2 ** 32 + 1]) {
      expect(() => rng.below(bad), String(bad)).toThrow('bound');
    }
    expect(() => rng.between(5, 4)).toThrow('range');
    expect(() => rng.between(1.5, 3)).toThrow('range');
    expect(() => rng.between(1, 2.5)).toThrow('range');
    expect(() => rng.chance(6, 5)).toThrow('odds');
    expect(() => rng.chance(-1, 5)).toThrow('odds');
    expect(() => rng.chance(0.5, 5)).toThrow('odds');
    expect(() => createRng({ high: -1, low: 0 }, 'network')).toThrow('seed');
    expect(() => createRng({ high: 0, low: 2 ** 32 }, 'network')).toThrow('seed');
  });
});
