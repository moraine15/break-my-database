import { describe, expect, it } from 'vitest';
import type { Intervention } from '../../src/engine/kernel/faults.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { Micros, NodeId } from '../../src/engine/kernel/units.ts';
import { traceLine } from '../../src/engine/record/print.ts';
import { checkDescription, createRun, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';
import type { Run, RunDescription } from '../../src/engine/run.ts';
import { n } from './kernel/world.ts';

const SECOND = 1_000_000;

const calm = (seedLow: number): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  chaos: false,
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

const toEnd = (run: Run): void => {
  run.runUntil(micros(MAX_RUN_MICROS));
};

describe('a run of the database', { timeout: 60_000 }, () => {
  it('elects one leader within two seconds', () => {
    const run = createRun(calm(1));
    run.runUntil(micros(2 * SECOND));
    const cluster = run.cluster();
    const leaders = cluster.filter((server) => server.state === 'leader');
    expect(leaders).toHaveLength(1);
    const [only] = leaders;
    const followers = cluster.filter((server) => server.state === 'follower');
    expect(followers).toHaveLength(4);
    for (const follower of followers) {
      expect(follower.term).toBe(only?.term);
    }
    expect(run.now()).toBeGreaterThanOrEqual(2 * SECOND);
  });

  it('answers clients, in order, with what was written', () => {
    const run = createRun(calm(1));
    toEnd(run);
    const operations = run.operations();
    expect(operations.filter((operation) => operation.result !== null).length).toBeGreaterThan(
      2_000,
    );
    const numbers = new Map<NodeId, number[]>();
    for (const operation of operations) {
      const list = numbers.get(operation.client) ?? [];
      list.push(operation.number);
      numbers.set(operation.client, list);
    }
    expect(numbers.size).toBe(4);
    for (const list of numbers.values()) {
      expect(list).toEqual(list.map((_, place) => place + 1));
    }
    for (const read of operations) {
      if (read.op.kind !== 'read' || read.result?.kind !== 'read') continue;
      const { value } = read.result;
      const key = read.op.key;
      const completedAt = read.completedAt ?? 0;
      // A swap writes too: its `to` is a value only it was invoked with.
      const written = operations.some(
        (write) =>
          write.op.key === key &&
          write.invokedAt <= completedAt &&
          ((write.op.kind === 'write' && write.op.value === value) ||
            (write.op.kind === 'cas' && write.op.to === value)),
      );
      expect(value === null || written).toBe(true);
    }
    for (const operation of operations) {
      if (operation.completedAt !== null) {
        expect(operation.completedAt).toBeGreaterThanOrEqual(operation.invokedAt);
      }
    }
  });

  it('breaks no rule in a calm run', () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      const run = createRun(calm(seed));
      toEnd(run);
      expect(run.verdict().violations).toEqual([]);
      expect(run.finished()).toBe(true);
      expect(run.ending()).toBe(run.events() === MAX_EVENTS ? 'events' : 'time');
    }
  });

  it("keeps every server's log and commit index close together", () => {
    const run = createRun(calm(2));
    toEnd(run);
    const cluster = run.cluster();
    const lead = cluster[leader(run)];
    for (const server of cluster) {
      expect(Math.abs(server.commitIndex - (lead?.commitIndex ?? 0))).toBeLessThanOrEqual(64);
      expect(server.term).toBe(lead?.term);
    }
  });

  it('records what happened in order', () => {
    const run = createRun(calm(3));
    run.runUntil(micros(2 * SECOND));
    const trace = run.trace();
    const sent = new Set<number>();
    let last = 0;
    for (const event of trace) {
      expect(event.at).toBeGreaterThanOrEqual(last);
      last = event.at;
      if (event.kind === 'sent') sent.add(event.id);
      if (event.kind === 'delivered' || event.kind === 'lost') {
        expect(sent.has(event.id)).toBe(true);
      }
      const line = traceLine(event, SERVERS);
      expect(typeof line).toBe('string');
      expect(line.length).toBeGreaterThan(0);
    }
    expect(trace.slice(0, 5)).toEqual(
      [0, 1, 2, 3, 4].map((node) => ({
        kind: 'role',
        at: 0,
        node,
        role: 'follower',
        term: 0,
      })),
    );
    const firstAsked = (client: NodeId): boolean =>
      trace.some(
        (event) => event.kind === 'invoked' && event.client === client && event.number === 1,
      ) &&
      trace.some(
        (event) => event.kind === 'completed' && event.client === client && event.number === 1,
      );
    expect([n(5), n(6), n(7), n(8)].some(firstAsked)).toBe(true);
  });

  it('says nothing about an ending while it runs', () => {
    const run = createRun(calm(1));
    for (let count = 0; count < 10; count += 1) {
      expect(run.step()).toBe(true);
    }
    expect(run.ending()).toBeUndefined();
    expect(run.finished()).toBe(false);
    expect(run.step()).toBe(true);
  });

  it('reports each server as it is', () => {
    const run = createRun(calm(1));
    run.runUntil(micros(2 * SECOND));
    const chief = leader(run);
    const victim = n(chief === 0 ? 1 : 0);
    const before = run.cluster()[victim];
    expect(run.inject({ kind: 'crash', node: victim }).ok).toBe(true);
    for (let count = 0; count < 100 && run.cluster()[victim]?.state !== 'crashed'; count += 1) {
      run.step();
    }
    const crashed = run.cluster()[victim];
    expect(crashed?.state).toBe('crashed');
    expect(crashed?.commitIndex).toBe(0);
    expect(crashed?.term).toBe(before?.term);
    expect(crashed?.logLength).toBe(before?.logLength);
    expect(run.cluster()[chief]?.clock).toBe(run.now());
  });

  it('refuses a description that is wrong, by name', () => {
    const heal = (at: number): Intervention => ({ at: at as Micros, fault: { kind: 'heal-all' } });
    const wrong: RunDescription[] = [
      { ...calm(1), seed: { high: -1, low: 0 } },
      { ...calm(1), seed: { high: 0, low: 2 ** 32 } },
      { ...calm(1), engineVersion: 0 },
      { ...calm(1), interventions: [heal(Number.NaN)] },
      { ...calm(1), interventions: [heal(-1)] },
      { ...calm(1), interventions: [heal(0.5)] },
      { ...calm(1), interventions: [heal(120_000_000)] },
      { ...calm(1), interventions: Array.from({ length: 161 }, (_, at) => heal(at)) },
      {
        ...calm(1),
        interventions: [{ at: micros(1), fault: { kind: 'crash', node: n(9) } }],
      },
      { ...calm(1), interventions: [heal(2), heal(1)] },
    ];
    const seedReason = 'a seed is two unsigned 32-bit numbers';
    const timeReason = 'a fault happens at a whole microsecond inside the run';
    expect(wrong.map((description) => checkDescription(description))).toEqual([
      { ok: false, reason: seedReason },
      { ok: false, reason: seedReason },
      { ok: false, reason: 'an engine version is a whole number from 1' },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: 'a run takes 160 faults from outside at most' },
      { ok: false, reason: 'no such server' },
      { ok: false, reason: 'faults are listed in time order' },
    ]);
  });

  it('accepts a description of another engine version', () => {
    const other = { ...calm(1), engineVersion: 7 };
    expect(checkDescription(other)).toEqual({ ok: true });
    expect(createRun(other).description().engineVersion).toBe(ENGINE_VERSION);
  });

  it('stops on a description nobody checked', () => {
    expect(() => createRun({ ...calm(1), seed: { high: -1, low: 0 } })).toThrow();
  });
});
