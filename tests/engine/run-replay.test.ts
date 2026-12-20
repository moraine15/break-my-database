import { describe, expect, it } from 'vitest';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { NodeId } from '../../src/engine/kernel/units.ts';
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

/** The one server that calls itself leader with the highest term. */
function leader(run: Run): NodeId {
  const leaders = run.cluster().filter((server) => server.state === 'leader');
  const [first] = leaders.sort((a, b) => b.term - a.term);
  if (first === undefined) {
    throw new Error('no server leads');
  }
  return first.node;
}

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

describe('replaying a run', { timeout: 60_000 }, () => {
  it('gives the same run twice', () => {
    for (const description of [calm(1), stormy(1)]) {
      const first = finish(description);
      const second = finish(description);
      expect(second.fingerprint()).toBe(first.fingerprint());
      expect(second.events()).toBe(first.events());
      expect(second.trace().length).toBe(first.trace().length);
    }
  });

  it('gives a different run for a different seed, or with chaos', () => {
    const base = finish(calm(1)).fingerprint();
    expect(finish(calm(2)).fingerprint()).not.toBe(base);
    expect(finish(stormy(1)).fingerprint()).not.toBe(base);
  });

  it('keeps two runs in one process apart', () => {
    const one = createRun(calm(1));
    const other = createRun(stormy(2));
    let running = true;
    while (running) {
      const a = one.step();
      const b = other.step();
      running = a || b;
    }
    expect(one.fingerprint()).toBe(finish(calm(1)).fingerprint());
    expect(other.fingerprint()).toBe(finish(stormy(2)).fingerprint());
  });

  it('replays a run with injected faults from its description', () => {
    const live = createRun(calm(4));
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

  it('keeps its own copy of each fault from outside', () => {
    const given = [n(0), n(1)];
    const run = createRun({
      ...calm(5),
      interventions: [{ at: micros(1_000_000), fault: { kind: 'partition', side: given } }],
    });
    given.push(n(2));
    const injected = [n(3)];
    expect(run.inject({ kind: 'partition', side: injected }).ok).toBe(true);
    injected.push(n(4));
    expect(run.description().interventions).toEqual([
      { at: 1, fault: { kind: 'partition', side: [n(3)] } },
      { at: 1_000_000, fault: { kind: 'partition', side: [n(0), n(1)] } },
    ]);
  });

  it('goes back in time, twice, and ends where it would have', () => {
    const run = createRun(calm(5));
    steps(run, 4_000);
    const saved = run.snapshot();
    toEnd(run);
    const noted = {
      fingerprint: run.fingerprint(),
      traceLength: run.trace().length,
      operations: run.operations(),
      verdict: run.verdict(),
    };

    run.restore(saved);
    expect(run.inject({ kind: 'crash', node: leader(run) }).ok).toBe(true);
    steps(run, 3_000);
    expect(run.description().interventions).toHaveLength(1);

    run.restore(saved);
    toEnd(run);
    expect({
      fingerprint: run.fingerprint(),
      traceLength: run.trace().length,
      operations: run.operations(),
      verdict: run.verdict(),
    }).toEqual(noted);
    expect(run.description().interventions).toEqual([]);
  });

  it('continues a restored run exactly as a fresh one', () => {
    const run = createRun(stormy(6));
    steps(run, 4_000);
    const saved = run.snapshot();
    toEnd(run);
    const print = run.fingerprint();
    const trace = lines(run);

    run.restore(saved);
    toEnd(run);
    expect(run.fingerprint()).toBe(print);
    expect(lines(run)).toEqual(trace);
  });
});
