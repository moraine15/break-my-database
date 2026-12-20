import { describe, expect, it } from 'vitest';
import { chaosSchedule } from '../../src/engine/kernel/chaos.ts';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { traceLine } from '../../src/engine/record/print.ts';
import {
  CALM,
  CHAOS,
  checkDescription,
  createRun,
  ENGINE_VERSION,
  SERVERS,
} from '../../src/engine/run.ts';
import type { Run, RunDescription } from '../../src/engine/run.ts';
import { n } from './kernel/world.ts';

const calm = (seedLow: number): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: { high: 0, low: seedLow },
  interventions: [],
});

const stormy = (seedLow: number): RunDescription => ({ ...calm(seedLow), chaos: CHAOS });

const toEnd = (run: Run): void => {
  run.runUntil(micros(MAX_RUN_MICROS));
};

const steps = (run: Run, count: number): void => {
  for (let done = 0; done < count; done += 1) run.step();
};

const lines = (run: Run): string[] => run.trace().map((event) => traceLine(event, SERVERS));

/** A whole run from its description, run to its end. */
function finish(description: RunDescription): Run {
  const run = createRun(description);
  toEnd(run);
  return run;
}

const faultsIn = (run: Run): { at: number; fault: Fault }[] =>
  run
    .trace()
    .flatMap((event) => (event.kind === 'fault' ? [{ at: event.at, fault: event.fault }] : []));

// Written down once the tests above passed. They change only when the engine's behaviour does,
// and the commit that changes them says why.
const PINNED_CALM = 0x472330b7;
const PINNED_CHAOS = 0x583dea73;

describe('a run with chaos on', { timeout: 60_000 }, () => {
  it('runs its schedule of faults when chaos is on', () => {
    const description = stormy(1);
    const run = finish(description);
    const scheduled = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS)).filter(
      ({ at }) => at <= run.now(),
    );
    expect(scheduled.length).toBeGreaterThan(0);
    expect(faultsIn(run)).toEqual(scheduled);
    expect(run.description().interventions).toEqual([]);
  });

  // Seeds 0-1 to 0-25, five to a test so that each stays well inside its timeout while the other
  // files run beside it. Each five answer more than 2,000 operations, so all 25 more than 10,000.
  it.each<[number, number]>([
    [1, 5],
    [6, 10],
    [11, 15],
    [16, 20],
    [21, 25],
  ])('breaks no rule under chaos, seeds 0-%i to 0-%i', (first, last) => {
    let answered = 0;
    for (let low = first; low <= last; low += 1) {
      const run = finish(stormy(low));
      expect(run.verdict().violations, `seed 0-${String(low)}`).toEqual([]);
      expect(run.finished(), `seed 0-${String(low)}`).toBe(true);
      answered += run.operations().filter((operation) => operation.result !== null).length;
    }
    expect(answered).toBeGreaterThan(2_000);
  });

  it('gives the same run with the schedule off and its faults listed from outside', () => {
    const description = stormy(1);
    const scheduled = finish(description);
    const schedule = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS));
    const listed = {
      ...description,
      chaos: { messages: true, schedule: false },
      interventions: schedule,
    };
    expect(checkDescription(listed)).toEqual({ ok: true });
    const run = finish(listed);
    expect(run.fingerprint()).toBe(scheduled.fingerprint());
    expect(lines(run)).toEqual(lines(scheduled));
    expect(run.operations()).toEqual(scheduled.operations());
  });

  it('replays a fault injected at the instant of a scheduled one', () => {
    const description = stormy(1);
    const [first] = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS));
    if (first === undefined) {
      throw new Error('seed 0-1 has no scheduled fault');
    }
    const t = first.at;
    const live = createRun({
      ...description,
      interventions: [{ at: micros(t - 1), fault: { kind: 'heal-all' } }],
    });
    for (let count = 0; count < 60_000 && live.trace().at(-1)?.kind !== 'fault'; count += 1) {
      live.step();
    }
    expect(live.now()).toBe(t - 1);
    const crash: Fault = { kind: 'crash', node: n(0) };
    expect(live.inject(crash)).toEqual({ ok: true, at: t });
    toEnd(live);
    expect(faultsIn(live).filter(({ at }) => at === t)).toEqual([
      { at: t, fault: first.fault },
      { at: t, fault: crash },
    ]);
    const replay = finish(live.description());
    expect(replay.fingerprint()).toBe(live.fingerprint());
    expect(lines(replay)).toEqual(lines(live));
  });

  it('replays chaos with faults injected live', () => {
    const live = createRun(stormy(4));
    const faults: Fault[] = [
      { kind: 'isolate', node: n(0) },
      { kind: 'crash', node: n(1) },
      { kind: 'heal-all' },
      { kind: 'restart', node: n(1) },
      { kind: 'pause', node: n(2), forMicros: micros(500_000) },
      { kind: 'clock-rate', node: n(3), partsPerMillion: 2_000_000 },
    ];
    for (const fault of faults) {
      steps(live, 3_000);
      expect(live.inject(fault).ok).toBe(true);
    }
    toEnd(live);
    expect(live.description().interventions).toHaveLength(6);
    expect(checkDescription(live.description()).ok).toBe(true);
    const replay = finish(live.description());
    expect(replay.fingerprint()).toBe(live.fingerprint());
    expect(lines(replay)).toEqual(lines(live));
    expect(replay.operations()).toEqual(live.operations());
  });

  it('still gives the runs it gave when this was written', () => {
    expect(finish(calm(1)).fingerprint()).toBe(PINNED_CALM);
    expect(finish(stormy(1)).fingerprint()).toBe(PINNED_CHAOS);
  });
});
