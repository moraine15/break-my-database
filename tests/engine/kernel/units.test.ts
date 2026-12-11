import { describe, expect, it } from 'vitest';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';

describe('units', () => {
  it('accepts whole microseconds from zero up', () => {
    expect(micros(0)).toBe(0);
    expect(micros(120_000_000)).toBe(120_000_000);
    expect(micros(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    'refuses %s as a time',
    (value) => {
      expect(() => micros(value)).toThrow('whole number of microseconds');
    },
  );

  it('accepts node ids 0 to 15 and nothing else', () => {
    expect(nodeId(0)).toBe(0);
    expect(nodeId(15)).toBe(15);
    for (const bad of [-1, 16, 1.5]) {
      expect(() => nodeId(bad), String(bad)).toThrow('node id');
    }
  });
});
