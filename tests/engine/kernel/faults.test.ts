import { describe, expect, it } from 'vitest';
import {
  checkFault,
  checkInterventions,
  faultWords,
  MAX_INTERVENTIONS,
  MAX_PAUSE,
} from '../../../src/engine/kernel/faults.ts';
import type {
  Fault,
  FaultProblem,
  Intervention,
  InterventionsProblem,
} from '../../../src/engine/kernel/faults.ts';
import { MAX_RATE, MIN_RATE } from '../../../src/engine/kernel/clock.ts';
import { MAX_EXTRA_DELAY } from '../../../src/engine/kernel/network.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';

const n = nodeId;

const ok = { ok: true };
const no = (reason: FaultProblem) => ({ ok: false, reason });

describe('checking a fault that comes from outside', () => {
  it.each<Fault>([
    { kind: 'cut-link', a: n(0), b: n(4) },
    { kind: 'isolate', node: n(4) },
    { kind: 'partition', side: [n(0), n(1)] },
    { kind: 'partition', side: [n(3)] },
    { kind: 'crash', node: n(0) },
    { kind: 'restart', node: n(0) },
    { kind: 'pause', node: n(2), forMicros: micros(1) },
    { kind: 'pause', node: n(2), forMicros: micros(MAX_PAUSE) },
    { kind: 'clock-rate', node: n(1), partsPerMillion: MIN_RATE },
    { kind: 'clock-rate', node: n(1), partsPerMillion: MAX_RATE },
    { kind: 'slow-link', a: n(1), b: n(2), extraMicros: micros(0) },
    { kind: 'slow-link', a: n(1), b: n(2), extraMicros: micros(MAX_EXTRA_DELAY) },
    { kind: 'heal-all' },
  ])('accepts %o for five servers', (fault) => {
    expect(checkFault(fault, 5)).toEqual(ok);
  });

  it.each<[Fault, FaultProblem]>([
    [{ kind: 'crash', node: n(5) }, 'no such server'],
    [{ kind: 'cut-link', a: n(0), b: n(5) }, 'no such server'],
    [{ kind: 'cut-link', a: n(2), b: n(2) }, 'a link joins two different servers'],
    [
      { kind: 'slow-link', a: n(2), b: n(2), extraMicros: micros(1) },
      'a link joins two different servers',
    ],
    [{ kind: 'partition', side: [n(0), n(7)] }, 'no such server'],
    [{ kind: 'partition', side: [n(0), n(0)] }, 'a partition names each server once'],
    [{ kind: 'partition', side: [] }, 'a partition leaves servers on both sides'],
    [
      { kind: 'partition', side: [n(0), n(1), n(2), n(3), n(4)] },
      'a partition leaves servers on both sides',
    ],
    [
      { kind: 'pause', node: n(0), forMicros: micros(0) },
      'a pause lasts between 1 microsecond and 30 seconds',
    ],
    [
      { kind: 'pause', node: n(0), forMicros: micros(MAX_PAUSE + 1) },
      'a pause lasts between 1 microsecond and 30 seconds',
    ],
    [
      { kind: 'clock-rate', node: n(0), partsPerMillion: MIN_RATE - 1 },
      'a clock runs between a quarter and four times true speed',
    ],
    [
      { kind: 'clock-rate', node: n(0), partsPerMillion: 1_000_000.5 },
      'a clock runs between a quarter and four times true speed',
    ],
    [
      { kind: 'slow-link', a: n(0), b: n(1), extraMicros: micros(MAX_EXTRA_DELAY + 1) },
      'a slow link adds 5 seconds at most',
    ],
  ])('refuses %o: %s', (fault, reason) => {
    expect(checkFault(fault, 5)).toEqual(no(reason));
  });

  it('refuses a server id that is not one, wherever it stands, and a side with a hole', () => {
    // From outside anything can stand where a server id should: a structured clone keeps holes.
    const holed = [n(0), n(1), n(2)];
    // eslint-disable-next-line @typescript-eslint/no-array-delete
    delete holed[0];
    const notIds = [-1, 1.5, Number.NaN, '1', null] as unknown as NodeId[];
    const faults: Fault[] = [
      { kind: 'partition', side: holed },
      ...notIds.map((member): Fault => ({ kind: 'partition', side: [n(0), member] })),
      ...notIds.map((node): Fault => ({ kind: 'crash', node })),
      ...notIds.map((a): Fault => ({ kind: 'cut-link', a, b: n(1) })),
    ];
    for (const fault of faults) {
      expect(checkFault(fault, 5)).toEqual(no('no such server'));
    }
  });

  it('looks at no more of a side than the servers there are', () => {
    const long = Array.from({ length: 1_000 }, () => n(1));
    expect(checkFault({ kind: 'partition', side: long }, 5)).toEqual(
      no('a partition names each server once'),
    );
  });
});

describe('checking the whole list of a run’s faults', () => {
  const heal: Fault = { kind: 'heal-all' };
  const at = (time: number, fault: Fault = heal): Intervention => ({ at: micros(time), fault });
  const wrong = (reason: InterventionsProblem, index: number) => ({ ok: false, reason, index });

  it('accepts an empty list, and a list in time order with faults at one instant', () => {
    expect(checkInterventions([], 5)).toEqual(ok);
    expect(
      checkInterventions([at(1), at(5, { kind: 'crash', node: n(4) }), at(5), at(9)], 5),
    ).toEqual(ok);
  });

  it('names the first fault that is not legal', () => {
    expect(checkInterventions([at(1), at(2, { kind: 'crash', node: n(5) }), at(1)], 5)).toEqual(
      wrong('no such server', 1),
    );
  });

  it('names the first fault that comes earlier than the one before it', () => {
    expect(checkInterventions([at(1), at(3), at(2), at(1)], 5)).toEqual(
      wrong('faults are listed in time order', 2),
    );
  });

  it('names the first fault past the most a run can have', () => {
    const list = Array.from({ length: MAX_INTERVENTIONS + 2 }, (_, index) => at(index));
    expect(checkInterventions(list.slice(0, MAX_INTERVENTIONS), 5)).toEqual(ok);
    expect(checkInterventions(list, 5)).toEqual(
      wrong('a run has 256 faults at most', MAX_INTERVENTIONS),
    );
  });
});

describe('writing a fault as numbers', () => {
  it('writes different faults as different numbers, and a partition the same in any order', () => {
    expect(faultWords({ kind: 'crash', node: n(1) })).not.toEqual(
      faultWords({ kind: 'restart', node: n(1) }),
    );
    expect(faultWords({ kind: 'crash', node: n(1) })).not.toEqual(
      faultWords({ kind: 'crash', node: n(2) }),
    );
    expect(faultWords({ kind: 'partition', side: [n(0), n(3)] })).toEqual(
      faultWords({ kind: 'partition', side: [n(3), n(0)] }),
    );
    expect(faultWords({ kind: 'heal-all' })).toEqual([8]);
  });
});
