import { describe, expect, it } from 'vitest';
import { createClocks, EXACT_RATE, MAX_RATE, MIN_RATE } from '../../../src/engine/kernel/clock.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';

const n = nodeId;

describe('node clocks', () => {
  it('reads true time at the exact rate', () => {
    expect(createClocks(3).local(n(1), micros(123_456))).toBe(123_456);
  });

  it('runs fast or slow from the moment its rate changes, without a jump', () => {
    const clocks = createClocks(2);
    clocks.setRate(n(0), micros(1_000_000), 2_000_000);
    expect(clocks.local(n(0), micros(1_000_000))).toBe(1_000_000);
    expect(clocks.local(n(0), micros(3_000_000))).toBe(5_000_000);
    clocks.setRate(n(0), micros(3_000_000), 500_000);
    expect(clocks.local(n(0), micros(3_000_001))).toBe(5_000_000);
    expect(clocks.local(n(0), micros(5_000_000))).toBe(6_000_000);
    expect(clocks.local(n(1), micros(5_000_000))).toBe(5_000_000);
  });

  it('turns a delay on its own clock into true time, rounded up', () => {
    const clocks = createClocks(3);
    clocks.setRate(n(1), micros(0), 2_000_000);
    clocks.setRate(n(2), micros(0), 3_000_000);
    expect(clocks.trueDelay(n(0), micros(150_000))).toBe(150_000);
    expect(clocks.trueDelay(n(1), micros(150_000))).toBe(75_000);
    expect(clocks.trueDelay(n(2), micros(100))).toBe(34);
    clocks.setRate(n(1), micros(0), 500_000);
    expect(clocks.trueDelay(n(1), micros(150_000))).toBe(300_000);
  });

  it('never lets a timer fire early by the clock that set it', () => {
    const rng = createRng({ high: 5, low: 5 }, 'timers');
    const clocks = createClocks(1);
    let now = 0;
    for (let round = 0; round < 2_000; round += 1) {
      now += rng.between(0, 50_000);
      clocks.setRate(n(0), micros(now), rng.between(MIN_RATE, MAX_RATE));
      const delay = micros(rng.between(1, 1_000_000));
      const due = micros(now + clocks.trueDelay(n(0), delay));
      expect(clocks.local(n(0), due) - clocks.local(n(0), micros(now))).toBeGreaterThanOrEqual(
        delay,
      );
    }
  });

  it('tells the rate a clock runs at', () => {
    const clocks = createClocks(2);
    expect(clocks.rate(n(0))).toBe(EXACT_RATE);
    const saved = clocks.snapshot();
    clocks.setRate(n(0), micros(10), 2_000_000);
    expect(clocks.rate(n(0))).toBe(2_000_000);
    expect(clocks.rate(n(1))).toBe(EXACT_RATE);
    clocks.restore(saved);
    expect(clocks.rate(n(0))).toBe(EXACT_RATE);
  });

  it('refuses a rate outside a quarter to four times true speed', () => {
    const clocks = createClocks(1);
    for (const bad of [MIN_RATE - 1, MAX_RATE + 1, 1_000_000.5]) {
      expect(() => {
        clocks.setRate(n(0), micros(0), bad);
      }, String(bad)).toThrow('clock rate');
    }
  });

  it('goes back to a snapshot', () => {
    const clocks = createClocks(1);
    const saved = clocks.snapshot();
    clocks.setRate(n(0), micros(0), 2_000_000);
    clocks.restore(saved);
    expect(clocks.local(n(0), micros(1_000))).toBe(1_000);
  });
});
