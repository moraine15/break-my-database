import { describe, expect, it } from 'vitest';
import {
  clusterRows,
  dueRows,
  eventRows,
  faultsAmong,
  HELD,
  leadSaid,
  rowsUpTo,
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

describe('who leads, on the status line', () => {
  const cluster = (...leaders: readonly (number | null)[]): ClusterView =>
    leaders.map((leads, node) => ({
      node: nodeId(node),
      state: leads === null ? 'follower' : 'leader',
      term: term(leads ?? 1),
      logLength: 1,
      commitIndex: 0 as never,
      clock: micros(0),
    }));

  it('names the leader and its term, or says there is none', () => {
    expect(leadSaid(nodeId(1), cluster(null, 3, null))).toBe('n2 leads term 3');
    expect(leadSaid(null, cluster(null, null, null))).toBe('no leader');
    // One that was cut off and still believes it leads does not take the place of who does.
    expect(leadSaid(nodeId(1), cluster(2, 3, null))).toBe('n2 leads term 3');
  });

  it('says who is cut off while the table still calls it the leader, the latest of two', () => {
    expect(leadSaid(null, cluster(null, null, null, 1, null))).toBe(
      'n4 is cut off, and no other server leads',
    );
    expect(leadSaid(null, cluster(null, 2, null, 1, null))).toBe(
      'n2 is cut off, and no other server leads',
    );
  });
});

describe('the faults list', () => {
  it('lists the faults up to the moment shown, in the trace own words', () => {
    const trace = [role(10, 2, 'leader'), isolate(2_310_000, 2), isolate(3_000_000, 1, false)];
    const faults = faultsAmong(trace, 0);
    expect(rowsUpTo(faults, 2)).toEqual([{ text: 'cut off n3', at: '2.310000' }]);
    expect(rowsUpTo(faults, 3)).toEqual([
      { text: 'cut off n3', at: '2.310000' },
      { text: 'cut off n2 (not applied)', at: '3.000000' },
    ]);
    expect(rowsUpTo(faults, 1)).toEqual([]);
  });

  it('is the same worked out from each batch as it comes', () => {
    const trace = [isolate(1, 0), role(10, 2, 'leader'), isolate(20, 2), isolate(30, 1)];
    const pieces = [0, 1, 3].flatMap((first, piece) =>
      faultsAmong(trace.slice(first, [1, 3, 4][piece]), first),
    );
    expect(pieces).toEqual(faultsAmong(trace, 0));
    expect(pieces.map(({ place }) => place)).toEqual([0, 2, 3]);
  });
});

describe('a fault asked for while the run rests', () => {
  it('is listed as due: it happens a microsecond after the moment it was asked at', () => {
    const asked = [
      { at: micros(1_000_000), fault: { kind: 'crash' as const, node: nodeId(1) } },
      { at: micros(2_310_001), fault: { kind: 'isolate' as const, node: nodeId(2) } },
      { at: micros(4_000_000), fault: { kind: 'heal-all' as const } },
    ];
    expect(dueRows(asked, micros(2_310_000))).toEqual([{ text: 'cut off n3', at: '2.310001' }]);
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

  it('says every rule held at a moment before the first failure, and no number it does not know', () => {
    const uncounted = verdictRows(held).map((row) => ({ ...row, checked: null }));
    expect(verdictRows(HELD)).toEqual(uncounted);
    expect(verdictSaid(HELD)).toEqual(verdictSaid(held));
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
      said: 'A rule was broken: one leader per term, at 4.12\u00a0s. n2 and n4 lead term 3.',
    });
  });

  // The checker's own words for each rule (invariants.ts), with the tools' apostrophes.
  it.each([
    [
      'one-leader-per-term',
      'n2 and n3 both led term 1',
      'A rule was broken: one leader per term, at 13.17\u00a0s. n2 and n3 both led term 1.',
    ],
    [
      'log-matching',
      "n4's log matches an earlier log at position 9, term 2, and differs from it there or just before",
      'A rule was broken: log matching, at 13.17\u00a0s. n4’s log matches an earlier log at position 9, term 2, and differs from it there or just before.',
    ],
    [
      'state-machine-safety',
      'n5 applied a different command at position 459',
      'A rule was broken: state machine safety, at 13.17\u00a0s. n5 applied a different command at position 459.',
    ],
    [
      'leader-completeness',
      'n1 leads term 12 without the committed entry at position 239',
      'A rule was broken: leader completeness, at 13.17\u00a0s. n1 leads term 12 without the committed entry at position 239.',
    ],
    [
      'acknowledged-write-kept',
      'the write acknowledged at position 5 is on 2 of 5 servers',
      'A rule was broken: acknowledged write kept, at 13.17\u00a0s. The write acknowledged at position 5 is on 2 of 5 servers.',
    ],
  ] as const)('says in whole sentences that %s was broken', (invariant, detail, said) => {
    const broken: Verdict = {
      ...held,
      violations: [{ invariant, at: micros(13_176_778), detail }],
    };
    expect(verdictSaid(broken).said).toBe(said);
    // The row says the same words, and they begin alike.
    const row = verdictRows(broken).find((one) => one.broken)?.detail ?? 'no row';
    expect(said).toContain(`\u00a0s. ${row}.`);
    expect(row).not.toContain("'");
  });

  it('writes the page’s apostrophes in the explanation and in the events', () => {
    const lost: Verdict = {
      violations: [],
      linearizable: { kind: 'violation', blocked: {} as Blocked, steps: 12 },
      explanation: {
        shape: 'lost-write',
        sentence:
          "c3's write of x = 5 was acknowledged at 1.000000 s, but c1 read x = 4 at 2.000000 s, and no later read saw 5.",
        at: micros(2_000_000),
      },
    };
    const words =
      'c3’s write of x\u00a0=\u00a05 was acknowledged at 1.000000\u00a0s, but c1 read x\u00a0=\u00a04 at 2.000000\u00a0s, and no later read saw 5.';
    expect(verdictSaid(lost).said).toBe(words);
    expect(verdictRows(lost).at(-1)?.detail).toBe(words);
    const broken: TraceEvent = {
      kind: 'violation',
      at: micros(1),
      invariant: 'log-matching',
      detail: "n4's log differs",
    };
    expect(eventRows([broken], 1)[0]?.text).toBe('VIOLATION log matching: n4’s log differs');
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
      detail: 'Client 2 read x\u00a0=\u00a03 after x\u00a0=\u00a05 had been acknowledged.',
      broken: true,
      checked: null,
    });
    expect(verdictSaid(notLinearizable)).toEqual({
      failed: true,
      badge: 'Answers not linearizable',
      said: 'Client 2 read x\u00a0=\u00a03 after x\u00a0=\u00a05 had been acknowledged.',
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
