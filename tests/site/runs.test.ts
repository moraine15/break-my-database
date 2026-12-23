import { beforeAll, describe, expect, it } from 'vitest';
import { casePages } from '../../src/build/cases.ts';
import { recordedRun } from '../../src/build/recorded-run.ts';
import {
  atTheStart,
  counted as many,
  inWords,
  itinerary,
  numbers,
  outcome,
  slipRuns,
  verdictWords,
} from '../../src/build/runs.ts';
import type { Itinerary, Numbers, SlipRun } from '../../src/build/runs.ts';
import { campaign } from '../../src/content/campaign.ts';
import { tests } from '../../src/content/tests.ts';
import type { Violation } from '../../src/engine/check/invariants.ts';
import { KEYS } from '../../src/engine/kv/store.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { Micros } from '../../src/engine/kernel/units.ts';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import type { RunLink } from '../../src/engine/record/link.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { CHAOS, createRun, PLANTED_BUGS, SERVERS } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// The six runs of the slips, in the order of their seeds. They move whenever the engine's behaviour
// does, and the slips with them: when one changes, read the new slips before writing it here.
const PINNED = [
  { seed: '9C41-07E2', fingerprint: 1_443_291_332, faults: 72, answered: 3_934 },
  { seed: '9C41-07E3', fingerprint: 1_434_753_029, faults: 60, answered: 3_713 },
  { seed: '9C41-07E4', fingerprint: 4_263_386_401, faults: 67, answered: 3_876 },
  { seed: '9C41-07E5', fingerprint: 2_998_628_271, faults: 63, answered: 3_847 },
  { seed: '9C41-07E6', fingerprint: 4_268_368_456, faults: 68, answered: 3_941 },
  { seed: '9C41-07E7', fingerprint: 1_840_399_601, faults: 57, answered: 3_997 },
];

/** The run in an address of the Lab. */
function linked(href: string): RunLink {
  const read = decodeRunLink(href.replace('/lab#r=', ''));
  if (!read.ok) throw new Error(read.reason);
  return read.link;
}

describe('the runs of the home page', { timeout: 120_000 }, () => {
  let slips: readonly SlipRun[];
  let slip: Itinerary;
  let counted: Numbers;
  const run = recordedRun();

  beforeAll(() => {
    slips = slipRuns();
    slip = itinerary();
    counted = numbers();
  }, 120_000);

  describe('the six slips', () => {
    it('are the runs of six seeds in a row, as pinned', () => {
      expect(
        slips.map(({ seed, faults, answered, href }) => ({
          seed,
          fingerprint: linked(href).fingerprint,
          faults: faults.length,
          answered,
        })),
      ).toEqual(PINNED);
    });

    it('link to the whole run: its seed, with random faults, at its last event', () => {
      for (const [place, { href, events }] of slips.entries()) {
        const { description, ...at } = linked(href);
        expect(description.seed).toEqual({ high: 0, low: 0x9c4107e2 + place });
        expect(description.chaos).toEqual(CHAOS);
        expect(description.plantedBug).toBeNull();
        expect(description.interventions).toEqual([]);
        expect(at.events).toBe(events);
      }
    });

    it('print what the replay of their link shows', () => {
      const [first] = slips;
      if (first === undefined) throw new Error('no slip');
      const link = linked(first.href);
      const replay = createRun(link.description);
      while (replay.step());
      expect(replay.events()).toBe(link.events);
      expect(replay.fingerprint()).toBe(link.fingerprint);
      expect(first.endedAt).toBe(replay.now());
      expect(first.faults).toEqual(
        replay
          .trace()
          .flatMap((event) => (event.kind === 'fault' && event.applied ? event.at : [])),
      );
      const answered = replay.operations().filter(({ result }) => result !== null).length;
      expect(first.answered).toBe(answered);
      expect(first.verdict).toBe(verdictWords(replay.verdict()));
    });

    it('leave out the faults that found their server down, or up, already', () => {
      const { description } = linked(slips[2]?.href ?? '');
      const replay = createRun(description);
      while (replay.step());
      const refused = replay
        .trace()
        .flatMap((event) => (event.kind === 'fault' && !event.applied ? [event] : []));
      expect(refused.map(({ fault }) => fault.kind)).toEqual(['crash', 'restart']);
      for (const { at } of refused) expect(slips[2]?.faults).not.toContain(at);
    });

    it('say every verdict there can be', () => {
      const broken: Violation[] = [
        { invariant: 'leader-completeness', at: micros(5), detail: '' },
        { invariant: 'log-matching', at: micros(6), detail: '' },
      ];
      const linearizable = run.linearizable;
      expect(verdictWords({ violations: [], linearizable })).toBe(
        'No rule broken. Every answer is explained by one order.',
      );
      expect(verdictWords({ violations: broken, linearizable })).toBe(
        'Rule broken: leader completeness.',
      );
      expect(
        verdictWords({
          violations: [],
          linearizable: { ...linearizable, kind: 'violation' } as never,
        }),
      ).toBe('No rule broken, but no one order explains every answer.');
      expect(
        verdictWords({
          violations: [],
          linearizable: { ...linearizable, kind: 'undecided' } as never,
        }),
      ).toBe('No rule broken. Whether one order explains every answer was not decided.');
    });

    it('stand under words that are true of the engine: five servers, and three keys', () => {
      expect(SERVERS).toBe(5);
      expect(KEYS).toEqual(['x', 'y', 'z']);
    });
  });

  describe('the itinerary', () => {
    const at = (is: (event: TraceEvent) => boolean): Micros | undefined => run.trace.find(is)?.at;
    const role = (node: number, name: string, from = 0) =>
      at((e) => e.kind === 'role' && e.node === node && e.role === name && e.at > from);

    it('has four stages, of two to four rows each', () => {
      expect(slip.stages.map(({ title }) => title)).toEqual([
        'Start',
        'The cut',
        'Recovery',
        'The check',
      ]);
      for (const { rows } of slip.stages) {
        expect(rows.length).toBeGreaterThanOrEqual(2);
        expect(rows.length).toBeLessThanOrEqual(4);
      }
    });

    it('takes each time from the trace, in the order things happened', () => {
      const times = slip.stages.flatMap(({ rows }) => rows.flatMap((row) => row.at ?? []));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      const heard = (from: number) => at((e) => e.kind === 'completed' && e.at > from);
      expect(times).toEqual([
        0,
        role(run.oldLeader, 'candidate'),
        role(run.oldLeader, 'leader'),
        heard(0),
        at((event) => event.kind === 'fault'),
        role(run.newLeader, 'candidate', run.cutAt),
        role(run.newLeader, 'leader', run.cutAt),
        heard(run.cutAt),
        at((event) => event.kind === 'fault' && event.fault.kind === 'heal-all'),
        role(run.oldLeader, 'follower', run.healedAt),
        run.stoppedAt,
      ]);
    });

    it('prints the run', () => {
      expect(
        slip.stages.flatMap(({ rows }) => rows.map(({ what, value }) => [what, value])),
      ).toEqual([
        ['Five servers start as followers', '0.000'],
        ['n4 asks for votes in term\u00a01', '0.152'],
        ['n4 wins and leads', '0.158'],
        ['c2 hears the first answer', '0.184'],
        ['n4 is cut off from the other four', '2.000'],
        ['n5 asks for votes in term\u00a02', '2.185'],
        ['n5 wins and leads', '2.194'],
        ['c4 hears the first answer since the cut', '2.216'],
        ['The cut is healed', '4.000'],
        ['n4 learns of term\u00a02 and follows', '4.014'],
        ['The recording stops', '6.000'],
        ['Operations answered', '272'],
        ['Rules broken', 'none'],
      ]);
      expect(slip.seed).toBe('9C41-07E2');
      expect(slip.verdict).toBe('Every answer is explained by one order');
      expect(slip.length).toBe('6.00\u00a0s');
    });

    it('links to the recorded run, where the recording stops', () => {
      const { description, events, fingerprint } = run;
      expect(linked(slip.href)).toEqual({ description, events, fingerprint });
    });
  });

  describe('the numbers', () => {
    it('add up the fifteen runs the build replays', () => {
      const replayed = PLANTED_BUGS.map((bug) => {
        const failing = createRun(KNOWN_RUNS[bug].description, { trace: false });
        while (failing.step());
        return {
          events: failing.events(),
          answered: failing.operations().filter(({ result }) => result !== null).length,
        };
      });
      const answered = run.operations.filter(({ result }) => result !== null).length;
      const all = [{ events: run.events, answered }, ...slips, ...replayed];
      expect(all).toHaveLength(15);
      expect(counted.events).toBe(all.reduce((sum, each) => sum + each.events, 0));
      expect(counted.answered).toBe(all.reduce((sum, each) => sum + each.answered, 0));
    });

    it('count the bugs that were caught in this build, and those random faults found', () => {
      expect(counted.caught).toBe(casePages().length);
      expect(counted.bugs).toBe(PLANTED_BUGS.length);
      expect(counted.hunted).toBe(
        PLANTED_BUGS.filter((bug) => KNOWN_RUNS[bug].found.by === 'hunt').length,
      );
      expect(counted.byRule).toBe(
        PLANTED_BUGS.filter((bug) => KNOWN_RUNS[bug].fails.kind === 'rule').length,
      );
    });

    it('take the time to a new leader from the recorded run', () => {
      const won = run.trace.find(
        (event) => event.kind === 'role' && event.role === 'leader' && event.at > run.cutAt,
      );
      expect(counted.recovery).toBe((won?.at ?? Number.NaN) - run.cutAt);
    });

    it('take the counts of tests from their file, the live site’s left out', () => {
      const { code, build, browser } = tests.sums;
      expect(counted.tests).toBe(code + build + browser);
    });
  });

  it('writes small counts as words, and stops where it has none', () => {
    expect(inWords(6)).toBe('six');
    expect(atTheStart(8)).toBe('Eight');
    expect(() => inWords(11)).toThrow('no word for 11');
  });

  it('counts one thing as one', () => {
    expect(many(1, 'operation')).toBe('1 operation');
    expect(many(0, 'operation')).toBe('0 operations');
    expect(many(3_934, 'operation')).toBe('3,934 operations');
    expect(many(1, 'fault', 'faults and repairs')).toBe('1 fault');
    expect(many(74, 'fault', 'faults and repairs')).toBe('74 faults and repairs');
  });

  describe('the outcome of the campaign', () => {
    const clean =
      'None broke a rule, and every history could be explained by one order of its operations.';

    it('is the clean sentence only where nothing failed and nothing was left undecided', () => {
      expect(outcome({ ...campaign, failed: 0, undecided: 0 })).toBe(clean);
      expect(outcome({ ...campaign, failed: 3, undecided: 0 })).toBe('3 failed.');
      expect(outcome({ ...campaign, failed: 0, undecided: 2 })).toBe(
        '0 failed, and 2 were not decided.',
      );
      expect(outcome({ ...campaign, failed: 1, undecided: 1 })).toBe(
        '1 failed, and 1 was not decided.',
      );
    });
  });
});
