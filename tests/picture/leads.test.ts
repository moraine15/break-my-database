import { describe, expect, it } from 'vitest';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { nodeId } from '../../src/engine/kernel/units.ts';
import { createCutOff, whoLeads } from '../../src/picture/leads.ts';

const n = nodeId;
const cutOffAfter = (...faults: readonly Fault[]): number[] => {
  const cutOff = createCutOff(5);
  for (const fault of faults) cutOff.add(fault);
  return [0, 1, 2, 3, 4].filter((node) => cutOff.has(n(node)));
};

describe('which servers are cut off', () => {
  it('is none at first, and none for a fault that cuts no link', () => {
    expect(cutOffAfter()).toEqual([]);
    expect(cutOffAfter({ kind: 'crash', node: n(1) }, { kind: 'restart', node: n(1) })).toEqual([]);
  });

  it('is a server whose every link to another is cut, whichever faults cut them', () => {
    expect(cutOffAfter({ kind: 'isolate', node: n(2) })).toEqual([2]);
    expect(cutOffAfter({ kind: 'partition', side: [n(3)] })).toEqual([3]);
    expect(cutOffAfter({ kind: 'partition', side: [n(0), n(1), n(2), n(4)] })).toEqual([3]);
    expect(cutOffAfter({ kind: 'partition', side: [n(0), n(1)] })).toEqual([]);
    const links = [1, 2, 3, 4].map((other): Fault => ({ kind: 'cut-link', a: n(0), b: n(other) }));
    expect(cutOffAfter(...links.slice(0, 3))).toEqual([]);
    expect(cutOffAfter(...links)).toEqual([0]);
  });

  it('is none again after everything is healed', () => {
    expect(cutOffAfter({ kind: 'isolate', node: n(2) }, { kind: 'heal-all' })).toEqual([]);
  });
});

describe('who leads', () => {
  it('is the leader of the highest term among those not cut off', () => {
    const cutOff = createCutOff(5);
    const leading = [
      { node: n(0), term: 3 },
      { node: n(1), term: 7 },
      { node: n(4), term: 5 },
    ];
    expect(whoLeads(leading, cutOff)).toBe(1);
    cutOff.add({ kind: 'isolate', node: n(1) });
    expect(whoLeads(leading, cutOff)).toBe(4);
    expect(whoLeads([], cutOff)).toBeNull();
    expect(whoLeads([{ node: n(1), term: 9 }], cutOff)).toBeNull();
  });
});
