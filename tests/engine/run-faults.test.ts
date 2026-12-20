import { describe, expect, it } from 'vitest';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { NodeId } from '../../src/engine/kernel/units.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { Run, RunDescription, ServerNow } from '../../src/engine/run.ts';
import { n } from './kernel/world.ts';

const MS = 1_000;

const calm = (seedLow: number): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: { high: 0, low: seedLow },
  interventions: [],
});

/** The one server that calls itself leader with the highest term. */
function leader(run: Run): NodeId {
  const leaders = run.cluster().filter((server) => server.state === 'leader');
  const [first] = leaders.sort((a, b) => b.term - a.term);
  if (first === undefined) {
    throw new Error('no server leads');
  }
  return first.node;
}

function server(run: Run, node: NodeId): ServerNow {
  const found = run.cluster()[node];
  if (found === undefined) {
    throw new Error(`no server ${String(node)}`);
  }
  return found;
}

const settle = (run: Run, ms: number): void => {
  run.runUntil(micros(run.now() + ms * MS));
};

const inject = (run: Run, fault: Fault): void => {
  expect(run.inject(fault).ok).toBe(true);
};

const leaders = (run: Run): number => run.cluster().filter((one) => one.state === 'leader').length;

const terms = (run: Run): Set<number> => new Set(run.cluster().map((one) => one.term));

const highestTerm = (run: Run): number => Math.max(...run.cluster().map((one) => one.term));

/** The lowest server that is not `node`. */
const another = (node: NodeId): NodeId => n(node === 0 ? 1 : 0);

const completedAfter = (run: Run, time: number): number =>
  run.operations().filter((operation) => (operation.completedAt ?? -1) > time).length;

/** Two seconds of a calm run, then its leader is cut off from the other servers. */
function cutOffLeader(): { run: Run; old: NodeId; oldTerm: number; cutAt: number } {
  const run = createRun(calm(1));
  settle(run, 2_000);
  const old = leader(run);
  const oldTerm = server(run, old).term;
  const cutAt = run.now();
  inject(run, { kind: 'isolate', node: old });
  settle(run, 2_000);
  return { run, old, oldTerm, cutAt };
}

describe('a run with faults', { timeout: 60_000 }, () => {
  it('elects a new leader when the old one is cut off', () => {
    const { run, old, oldTerm, cutAt } = cutOffLeader();
    const now = leader(run);
    expect(now).not.toBe(old);
    expect(server(run, now).term).toBeGreaterThan(oldTerm);
    expect(server(run, old)).toMatchObject({ state: 'leader', term: oldTerm });
    expect(run.verdict().violations).toEqual([]);
    expect(completedAfter(run, cutAt)).toBeGreaterThan(0);
  });

  it('brings the old leader back as a follower after the heal', () => {
    const { run, old } = cutOffLeader();
    inject(run, { kind: 'heal-all' });
    settle(run, 1_000);
    expect(leaders(run)).toBe(1);
    expect(server(run, old).state).toBe('follower');
    expect(terms(run).size).toBe(1);
    expect(run.verdict().violations).toEqual([]);
  });

  it('lets a minority make no progress', () => {
    const run = createRun(calm(1));
    settle(run, 2_000);
    const old = leader(run);
    const oldTerm = server(run, old).term;
    const mate = another(old);
    inject(run, { kind: 'partition', side: [old, mate] });
    settle(run, 100);
    const early = [server(run, old).commitIndex, server(run, mate).commitIndex];
    settle(run, 2_900);
    const chief = leader(run);
    expect([old, mate]).not.toContain(chief);
    expect(server(run, chief).term).toBeGreaterThan(oldTerm);
    expect([server(run, old).commitIndex, server(run, mate).commitIndex]).toEqual(early);
    expect(run.verdict().violations).toEqual([]);
  });

  it('catches up a server that was down', () => {
    const run = createRun(calm(1));
    settle(run, 2_000);
    const victim = another(leader(run));
    inject(run, { kind: 'crash', node: victim });
    settle(run, 5_000);
    inject(run, { kind: 'restart', node: victim });
    settle(run, 2_000);
    const chief = server(run, leader(run));
    expect(chief.commitIndex - server(run, victim).commitIndex).toBeLessThanOrEqual(64);
    expect(run.verdict().violations).toEqual([]);
  });

  it('survives a pause of its leader', () => {
    const run = createRun(calm(1));
    settle(run, 2_000);
    const old = leader(run);
    const oldTerm = server(run, old).term;
    const pausedAt = run.now();
    inject(run, { kind: 'pause', node: old, forMicros: micros(2_000 * MS) });
    settle(run, 5_000);
    const electedMeanwhile = run
      .trace()
      .some(
        (event) =>
          event.kind === 'role' &&
          event.role === 'leader' &&
          event.term > oldTerm &&
          event.at > pausedAt &&
          event.at < pausedAt + 2_000 * MS,
      );
    expect(electedMeanwhile).toBe(true);
    expect(leaders(run)).toBe(1);
    expect(run.verdict().violations).toEqual([]);
  });

  it("holds an election when a follower's clock runs fast", () => {
    const run = createRun(calm(1));
    settle(run, 2_000);
    const before = highestTerm(run);
    inject(run, { kind: 'clock-rate', node: another(leader(run)), partsPerMillion: 4_000_000 });
    settle(run, 3_000);
    expect(highestTerm(run)).toBeGreaterThan(before);
    expect(run.verdict().violations).toEqual([]);
    inject(run, { kind: 'heal-all' });
    settle(run, 2_000);
    expect(leaders(run)).toBe(1);
  });

  it('comes back after every server was down', () => {
    const run = createRun(calm(1));
    settle(run, 2_000);
    const crashAt = run.now();
    for (let node = 0; node < 5; node += 1) inject(run, { kind: 'crash', node: n(node) });
    const restartAt = crashAt + 5_000 * MS;
    for (let count = 0; count < 100_000 && run.now() < restartAt; count += 1) {
      expect(run.step()).toBe(true);
    }
    expect(run.now()).toBeGreaterThanOrEqual(restartAt);
    expect(completedAfter(run, crashAt + 100 * MS)).toBe(0);
    const restartedAt = run.now();
    for (let node = 0; node < 5; node += 1) inject(run, { kind: 'restart', node: n(node) });
    settle(run, 5_000);
    expect(completedAfter(run, restartedAt)).toBeGreaterThan(0);
    expect(run.verdict().violations).toEqual([]);
    run.runUntil(micros(MAX_RUN_MICROS));
    expect(run.finished()).toBe(true);
    expect(run.verdict().violations).toEqual([]);
  });

  it('keeps running with a majority down for most of the run', () => {
    const run = createRun(calm(1));
    settle(run, 1_000);
    for (const node of [n(0), n(1), n(2)]) inject(run, { kind: 'crash', node });
    run.runUntil(micros(MAX_RUN_MICROS));
    expect(run.finished()).toBe(true);
    expect(run.ending()).toBe('time');
    expect(run.verdict().violations).toEqual([]);
  });

  it('refuses the 161st fault from outside with the schedule on, the 257th with it off', () => {
    for (const [chaos, limit] of [
      [CHAOS, 160],
      [CALM, 256],
    ] as const) {
      const run = createRun({ ...calm(1), chaos });
      for (let count = 0; count < limit; count += 1) {
        expect(run.inject({ kind: 'heal-all' })).toMatchObject({ ok: true });
        run.step();
      }
      expect(run.inject({ kind: 'heal-all' })).toEqual({ ok: false, reason: 'too many faults' });
    }
  });
});
