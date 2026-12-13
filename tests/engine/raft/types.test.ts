import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { index, term } from '../../../src/engine/raft/types.ts';

describe('raft units', () => {
  it.each([0, 1, 60000])('makes a term of %i', (value) => {
    expect(term(value)).toBe(value);
  });

  it.each([-1, 0.5, Number.NaN, 2 ** 54])('refuses a term of %f', (value) => {
    expect(() => term(value)).toThrow('a term is a whole number from 0');
  });

  it.each([0, 1, 60000])('makes a log position of %i', (value) => {
    expect(index(value)).toBe(value);
  });

  it.each([-1, 0.5, Number.NaN, 2 ** 54])('refuses a log position of %f', (value) => {
    expect(() => index(value)).toThrow('a log position is a whole number from 0');
  });
});

describe('raft types file', () => {
  it('imports the log and the messages as types only, so the three files do not load each other in a circle', () => {
    const source = readFileSync('src/engine/raft/types.ts', 'utf8');
    const imports = source.match(/^import[^;]*;/gm) ?? [];
    const ofSiblings = imports.filter((line) => /'\.\/(log|messages)\.ts'/.test(line));
    expect(ofSiblings.length).toBeGreaterThan(0);
    for (const line of ofSiblings) {
      expect(line).toMatch(/^import type /);
    }
  });
});
