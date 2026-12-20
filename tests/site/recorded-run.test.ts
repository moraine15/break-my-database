import { beforeAll, describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import type { RecordedRun } from '../../src/build/recorded-run.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import type { NodeId } from '../../src/engine/kernel/units.ts';
import { createRun, SERVERS } from '../../src/engine/run.ts';
import type { Role } from '../../src/engine/raft/types.ts';

// Moves whenever the engine's behaviour does, and the pictures on the site move with it: when it
// changes, read the new run's trace and its summary again before writing the new number here.
const FINGERPRINT = 3_310_169_704;

const SECOND = 1_000_000;

describe('the recorded run', { timeout: 60_000 }, () => {
  let run: RecordedRun;

  beforeAll(() => {
    run = recordedRun();
  });

  it('cuts the leader off just after 2 s and heals just after 4 s', () => {
    expect(run.cutAt).toBe(micros(2 * SECOND + 1));
    expect(run.healedAt).toBe(micros(4 * SECOND + 1));
    expect(run.until).toBe(micros(6 * SECOND));
  });

  it('stops at or just past 6 s with no rule broken', () => {
    const replay = createRun(run.description);
    while (replay.events() < run.events) {
      expect(replay.step()).toBe(true);
    }
    expect(replay.now()).toBeGreaterThanOrEqual(run.until);
    expect(replay.now()).toBeLessThan(run.until + 50_000);
    expect(run.trace.filter((event) => event.kind === 'violation')).toEqual([]);
    expect(replay.verdict().violations).toEqual([]);
  });

  it('replays from its description to the same fingerprint', () => {
    const replay = createRun(run.description);
    while (replay.events() < run.events) {
      replay.step();
    }
    expect(replay.fingerprint()).toBe(run.fingerprint);
    expect(replay.trace()).toEqual(run.trace);
  });

  it('pins its fingerprint', () => {
    expect(run.fingerprint).toBe(FINGERPRINT);
  });

  it('has a new leader that is not the old one', () => {
    expect(run.newLeader).not.toBe(run.oldLeader);
  });

  it('holds exactly two faults: the old leader cut off, then everything healed', () => {
    const faults = run.trace.filter((event) => event.kind === 'fault');
    expect(faults).toEqual([
      {
        kind: 'fault',
        at: run.cutAt,
        fault: { kind: 'isolate', node: run.oldLeader },
        applied: true,
      },
      { kind: 'fault', at: run.healedAt, fault: { kind: 'heal-all' }, applied: true },
    ]);
  });

  it('elects a leader of a higher term within a second of the cut', () => {
    const oldTerm = run.trace.reduce(
      (found, event) =>
        event.kind === 'role' &&
        event.node === run.oldLeader &&
        event.role === 'leader' &&
        event.at <= run.cutAt
          ? event.term
          : found,
      -1,
    );
    expect(oldTerm).toBeGreaterThan(0);
    const elected = run.trace.some(
      (event) =>
        event.kind === 'role' &&
        event.role === 'leader' &&
        event.term > oldTerm &&
        event.at > run.cutAt &&
        event.at <= run.cutAt + SECOND,
    );
    expect(elected).toBe(true);
  });

  it('ends with exactly one server whose last role is leader: the new leader', () => {
    const last = new Map<NodeId, Role>();
    for (const event of run.trace) {
      if (event.kind === 'role') {
        last.set(event.node, event.role);
      }
    }
    expect(last.size).toBe(SERVERS);
    const leaders = [...last].filter(([, role]) => role === 'leader').map(([node]) => node);
    expect(leaders).toEqual([run.newLeader]);
  });

  it('counts its events and keeps its operations', () => {
    expect(run.events).toBeGreaterThan(1_000);
    expect(run.operations.length).toBeGreaterThan(0);
    expect(run.operations.filter((operation) => operation.result !== null).length).toBeGreaterThan(
      0,
    );
  });
});
