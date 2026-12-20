import { describe, expect, it } from 'vitest';
import { chaosSchedule } from '../../src/engine/kernel/chaos.ts';
import type { Fault, Intervention } from '../../src/engine/kernel/faults.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { Micros, NodeId } from '../../src/engine/kernel/units.ts';
import { traceLine } from '../../src/engine/record/print.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import {
  CALM,
  CHAOS,
  checkDescription,
  createRun,
  ENGINE_VERSION,
  PLANTED_BUGS,
  SERVERS,
} from '../../src/engine/run.ts';
import type { Run, RunDescription } from '../../src/engine/run.ts';
import { n } from './kernel/world.ts';

const SECOND = 1_000_000;

/** A copy of `list` with a hole at `place`. */
function withHole<T>(list: readonly T[], place: number): T[] {
  const copy: T[] = [];
  for (const [index, item] of list.entries()) {
    if (index !== place) {
      copy[index] = item;
    }
  }
  copy.length = list.length;
  return copy;
}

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

const toEnd = (run: Run): void => {
  run.runUntil(micros(MAX_RUN_MICROS));
};

const faultsIn = (run: Run): { at: number; fault: Fault }[] =>
  run
    .trace()
    .flatMap((event) => (event.kind === 'fault' ? [{ at: event.at, fault: event.fault }] : []));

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

  it('finds the answers of a calm run linearizable, with nothing to explain', () => {
    const run = createRun(calm(1));
    toEnd(run);
    const { linearizable, explanation } = run.verdict();
    const answered = run.operations().filter((operation) => operation.result !== null).length;
    expect(linearizable).toMatchObject({ kind: 'linearizable', operations: answered });
    expect(answered).toBeGreaterThan(0);
    expect(explanation).toBeNull();
  });

  it('checks the answers again only when the history has grown', () => {
    const run = createRun(calm(1));
    run.runUntil(micros(2 * SECOND));
    const first = run.verdict().linearizable;
    expect(run.verdict().linearizable).toBe(first);
    run.runUntil(micros(3 * SECOND));
    const later = run.verdict().linearizable;
    expect(later).not.toBe(first);
    expect(run.verdict().linearizable).toBe(later);
  });

  it('checks the answers again after a restore', () => {
    const run = createRun(calm(1));
    run.runUntil(micros(2 * SECOND));
    const saved = run.snapshot();
    const before = run.verdict().linearizable;
    run.runUntil(micros(3 * SECOND));
    // Back to the same length of history: only forgetting can make the answer new.
    run.restore(saved);
    const after = run.verdict().linearizable;
    expect(after).not.toBe(before);
    expect(after).toEqual(before);
  });

  it('lists the rules broken so far without checking, as the verdict does', () => {
    // It breaks one-leader-per-term at 0.168318 s.
    const run = createRun(KNOWN_RUNS['forget-the-vote'].description);
    for (const moment of [100_000, 200_000, 5 * SECOND]) {
      run.runUntil(micros(moment));
      expect(run.violations()).toEqual(run.verdict().violations);
    }
    expect(run.violations().map(({ invariant }) => invariant)).toContain('one-leader-per-term');
    // A copy each time: the caller cannot change the run's own list.
    expect(run.violations()).not.toBe(run.violations());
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
    const heals = (count: number): Intervention[] =>
      Array.from({ length: count }, (_, at) => heal(at));
    const wrong: RunDescription[] = [
      { ...calm(1), seed: { high: -1, low: 0 } },
      { ...calm(1), seed: { high: 0, low: 2 ** 32 } },
      { ...calm(1), engineVersion: 0 },
      { ...calm(1), interventions: [heal(Number.NaN)] },
      { ...calm(1), interventions: [heal(-1)] },
      { ...calm(1), interventions: [heal(0.5)] },
      { ...calm(1), interventions: [heal(120_000_000)] },
      { ...calm(1), chaos: CHAOS, interventions: heals(161) },
      { ...calm(1), interventions: heals(257) },
      { ...calm(1), plantedBug: 'no-such' as never },
      { ...calm(1), chaos: true as never },
      { ...calm(1), chaos: { messages: true } as never },
      {
        ...calm(1),
        interventions: [{ at: micros(1), fault: { kind: 'crash', node: n(9) } }],
      },
      { ...calm(1), interventions: [heal(2), heal(1)] },
    ];
    const seedReason = 'a seed is two unsigned 32-bit numbers';
    const timeReason = 'a fault happens at a whole microsecond inside the run';
    const countReason = 'a run takes 160 faults from outside with the schedule on, 256 with it off';
    const chaosReason = 'chaos is two switches, messages and schedule';
    expect(wrong.map((description) => checkDescription(description))).toEqual([
      { ok: false, reason: seedReason },
      { ok: false, reason: seedReason },
      { ok: false, reason: 'an engine version is a whole number from 1' },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: timeReason },
      { ok: false, reason: countReason },
      { ok: false, reason: countReason },
      { ok: false, reason: 'no such planted bug' },
      { ok: false, reason: chaosReason },
      { ok: false, reason: chaosReason },
      { ok: false, reason: 'no such server' },
      { ok: false, reason: 'faults are listed in time order' },
    ]);
  });

  it('refuses a list of faults with a hole, or with an entry that is not a fault, without throwing', () => {
    const heal: Intervention = { at: micros(1), fault: { kind: 'heal-all' } };
    // A structured clone keeps holes, so a description from a page can hold one.
    const holed = withHole([heal, heal, heal], 1);
    const notEntries = [null, 7, { at: micros(2) }, { at: micros(2), fault: null }];
    const partition = (side: unknown): Intervention[] => [
      { at: micros(1), fault: { kind: 'partition', side: side as NodeId[] } },
    ];
    const timeReason = 'a fault happens at a whole microsecond inside the run';
    expect(checkDescription({ ...calm(1), interventions: holed })).toEqual({
      ok: false,
      reason: timeReason,
    });
    for (const entry of notEntries) {
      expect(
        checkDescription({ ...calm(1), interventions: [heal, entry as Intervention] }),
      ).toEqual({ ok: false, reason: timeReason });
    }
    for (const side of [withHole([0, 1, 2], 0), [0, 'x'], [0, -1]]) {
      expect(checkDescription({ ...calm(1), interventions: partition(side) })).toEqual({
        ok: false,
        reason: 'no such server',
      });
    }
  });

  it('accepts 256 faults from outside with the schedule off, and every planted bug', () => {
    const heals = Array.from({ length: 256 }, (_, at) => ({
      at: micros(at),
      fault: { kind: 'heal-all' } as const,
    }));
    expect(checkDescription({ ...calm(1), interventions: heals })).toEqual({ ok: true });
    expect(checkDescription({ ...calm(1), chaos: CHAOS, interventions: heals.slice(96) })).toEqual({
      ok: true,
    });
    for (const plantedBug of PLANTED_BUGS) {
      expect(checkDescription({ ...calm(1), plantedBug })).toEqual({ ok: true });
    }
  });

  it('runs without a trace to the same end as with one', () => {
    const traced = createRun(calm(1));
    toEnd(traced);
    const untraced = createRun(calm(1), { trace: false });
    toEnd(untraced);
    expect(untraced.fingerprint()).toBe(traced.fingerprint());
    expect(untraced.events()).toBe(traced.events());
    expect(untraced.operations()).toEqual(traced.operations());
    expect(untraced.verdict()).toEqual(traced.verdict());
    expect(untraced.description()).toEqual(traced.description());
    expect(traced.trace().length).toBeGreaterThan(0);
    expect(untraced.trace()).toEqual([]);
  });

  it('disturbs messages without a schedule of faults', () => {
    const calmRun = createRun(calm(1));
    toEnd(calmRun);
    const run = createRun({ ...calm(1), chaos: { messages: true, schedule: false } });
    toEnd(run);
    expect(faultsIn(run)).toEqual([]);
    expect(run.fingerprint()).not.toBe(calmRun.fingerprint());
  });

  it('runs the schedule of faults without disturbing messages', () => {
    const description = { ...calm(1), chaos: { messages: false, schedule: true } };
    const run = createRun(description);
    toEnd(run);
    const scheduled = chaosSchedule(description.seed, SERVERS, micros(MAX_RUN_MICROS)).filter(
      ({ at }) => at <= run.now(),
    );
    expect(scheduled.length).toBeGreaterThan(0);
    expect(faultsIn(run)).toEqual(scheduled);
    expect(run.trace().some((event) => event.kind === 'dropped' && event.why === 'chaos')).toBe(
      false,
    );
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
