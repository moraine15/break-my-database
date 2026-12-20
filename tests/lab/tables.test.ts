import { describe, expect, it } from 'vitest';
import {
  clusterRows,
  dueRows,
  eventRows,
  faultRows,
  SHOWN_EVENTS,
  verdictRows,
  verdictSaid,
} from '../../src/lab/tables.ts';
import type { Blocked } from '../../src/engine/check/linearizable.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { term } from '../../src/engine/raft/types.ts';
import type { ClusterView, Verdict } from '../../src/engine/run.ts';

const role = (at: number, node: number, which: 'leader' | 'follower'): TraceEvent => ({
  kind: 'role',
  at: micros(at),
  node: nodeId(node),
  role: which,
  term: term(2),
});
const isolate = (at: number, node: number, applied = true): TraceEvent => ({
  kind: 'fault',
  at: micros(at),
  fault: { kind: 'isolate', node: nodeId(node) },
  applied,
});

describe('the cluster table', () => {
  it('names each server and says its role, term and log length, marking the leader', () => {
    const cluster: ClusterView = [
      {
        node: nodeId(0),
        state: 'leader',
        term: term(3),
        logLength: 12,
        commitIndex: 11 as never,
        clock: micros(0),
      },
      {
        node: nodeId(1),
        state: 'crashed',
        term: term(2),
        logLength: 9,
        commitIndex: 0 as never,
        clock: micros(0),
      },
    ];
    expect(clusterRows(cluster)).toEqual([
      { node: 'n1', role: 'leader', term: '3', log: '12', leader: true },
      { node: 'n2', role: 'crashed', term: '2', log: '9', leader: false },
    ]);
  });
});

describe('the faults list', () => {
  it('lists the faults up to the moment shown, in the trace own words', () => {
    const trace = [role(10, 2, 'leader'), isolate(2_310_000, 2), isolate(3_000_000, 1, false)];
    expect(faultRows(trace, 2)).toEqual([{ text: 'isolate n3', at: '2.310000' }]);
    expect(faultRows(trace, 3)).toEqual([
      { text: 'isolate n3', at: '2.310000' },
      { text: 'isolate n2 (not applied)', at: '3.000000' },
    ]);
    expect(faultRows(trace, 1)).toEqual([]);
  });
});

describe('a fault asked for while the run rests', () => {
  it('is listed as due: it happens a microsecond after the moment it was asked at', () => {
    const asked = [
      { at: micros(1_000_000), fault: { kind: 'crash' as const, node: nodeId(1) } },
      { at: micros(2_310_001), fault: { kind: 'isolate' as const, node: nodeId(2) } },
      { at: micros(4_000_000), fault: { kind: 'heal-all' as const } },
    ];
    expect(dueRows(asked, micros(2_310_000))).toEqual([{ text: 'isolate n3', at: '2.310001' }]);
    // Faults of an earlier or a later moment are the trace's, or not yet asked on this timeline.
    expect(dueRows(asked, micros(2_309_999))).toEqual([]);
  });
});

describe('the events table', () => {
  it(`shows the last ${String(SHOWN_EVENTS)} events up to the moment shown`, () => {
    const trace = Array.from({ length: 30 }, (_, index) =>
      role(index * 1_000, index % 5, 'follower'),
    );
    const rows = eventRows(trace, 20);
    expect(rows).toHaveLength(SHOWN_EVENTS);
    expect(rows[0]).toEqual({ at: '0.008000', text: 'n4 is a follower in term 2' });
    expect(rows.at(-1)).toEqual({ at: '0.019000', text: 'n5 is a follower in term 2' });
    expect(eventRows(trace, 3)).toHaveLength(3);
    expect(eventRows(trace, 0)).toEqual([]);
  });
});

const held: Verdict = {
  violations: [],
  linearizable: { kind: 'linearizable', operations: 41, steps: 90 },
  explanation: null,
};

describe('the verdict panel', () => {
  it('says every rule is not checked yet while the run has no verdict, and the badge says so too', () => {
    const rows = verdictRows(null);
    expect(rows).toHaveLength(6);
    expect(
      rows.every((row) => row.state === 'not checked yet' && !row.broken && row.checked === null),
    ).toBe(true);
    expect(verdictSaid(null)).toEqual({ failed: false, badge: 'Not checked yet', said: null });
  });

  it('says every rule held, and how many operations the answers check took', () => {
    const rows = verdictRows(held);
    expect(rows.map((row) => row.name)).toEqual([
      'One leader per term',
      'Log matching',
      'State machine safety',
      'Leader completeness',
      'Acknowledged write kept',
      'Answers linearizable',
    ]);
    expect(rows.every((row) => !row.broken && row.state === 'held')).toBe(true);
    expect(rows.at(-1)?.checked).toBe(41);
    expect(verdictSaid(held)).toEqual({
      failed: false,
      badge: 'No rule broken so far',
      said: null,
    });
  });

  it('says when a rule was first broken, with its detail, and only that row is broken', () => {
    const broken: Verdict = {
      ...held,
      violations: [
        {
          invariant: 'one-leader-per-term',
          at: micros(4_120_500),
          detail: 'n2 and n4 lead term 3',
        },
        { invariant: 'one-leader-per-term', at: micros(5_000_000), detail: 'later' },
      ],
    };
    const rows = verdictRows(broken);
    expect(rows[0]).toEqual({
      name: 'One leader per term',
      state: 'broken at 4.120500 s',
      detail: 'n2 and n4 lead term 3',
      broken: true,
      checked: null,
    });
    expect(rows.filter((row) => row.broken)).toHaveLength(1);
    expect(verdictSaid(broken)).toEqual({
      failed: true,
      badge: 'Rule broken: one leader per term',
      said: 'A rule was broken: one leader per term, at 4.12 s. n2 and n4 lead term 3.',
    });
  });

  it('says the explanation when the answers are not linearizable', () => {
    const notLinearizable: Verdict = {
      violations: [],
      linearizable: { kind: 'violation', blocked: {} as Blocked, steps: 12 },
      explanation: {
        shape: 'stale-read' as never,
        sentence: 'Client 2 read x = 3 after x = 5 had been acknowledged.',
        at: micros(2_000_000),
      },
    };
    const answers = verdictRows(notLinearizable).at(-1);
    expect(answers).toEqual({
      name: 'Answers linearizable',
      state: 'broken',
      detail: 'Client 2 read x = 3 after x = 5 had been acknowledged.',
      broken: true,
      checked: null,
    });
    expect(verdictSaid(notLinearizable)).toEqual({
      failed: true,
      badge: 'Answers not linearizable',
      said: 'Client 2 read x = 3 after x = 5 had been acknowledged.',
    });
  });

  it('says when the check could not decide in its budget, which is not a failure', () => {
    const undecided: Verdict = { ...held, linearizable: { kind: 'undecided', steps: 9 } };
    expect(verdictRows(undecided).at(-1)).toEqual({
      name: 'Answers linearizable',
      state: 'not decided within the budget',
      detail: null,
      broken: false,
      checked: null,
    });
    expect(verdictSaid(undecided).failed).toBe(false);
  });
});
