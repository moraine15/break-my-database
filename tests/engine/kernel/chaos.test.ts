import { describe, expect, it } from 'vitest';
import { chaosSchedule, MAX_CHAOS_FAULTS } from '../../../src/engine/kernel/chaos.ts';
import { checkInterventions } from '../../../src/engine/kernel/faults.ts';
import type { Fault, Intervention } from '../../../src/engine/kernel/faults.ts';
import type { Seed } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';

const UNTIL = micros(120_000_000);
const SECOND = 1_000_000;

const seedOf = (low: number): Seed => ({ high: 0, low });

const schedules = (): (readonly Intervention[])[] =>
  Array.from({ length: 200 }, (_, place) => chaosSchedule(seedOf(place + 1), 5, UNTIL));

/**
 * True when a fault `wanted` follows the one at `at` between `soonest` and `latest` after it, or
 * when the latest it could follow falls at or past the run's end, where it is left out.
 */
function followed(
  schedule: readonly Intervention[],
  at: number,
  wanted: (fault: Fault) => boolean,
  soonest: number,
  latest: number,
): boolean {
  return (
    schedule.some(
      (later) => wanted(later.fault) && later.at >= at + soonest && later.at <= at + latest,
    ) || at + latest >= UNTIL
  );
}

describe('the schedule of faults', () => {
  it('gives the same schedule for the same seed', () => {
    expect(chaosSchedule(seedOf(1), 5, UNTIL)).toEqual(chaosSchedule(seedOf(1), 5, UNTIL));
  });

  it('gives another schedule for another seed', () => {
    expect(chaosSchedule(seedOf(1), 5, UNTIL)).not.toEqual(chaosSchedule(seedOf(2), 5, UNTIL));
  });

  it('is in time order, inside the run, and within the limit', () => {
    for (const [place, schedule] of schedules().entries()) {
      const seed = `seed 0-${String(place + 1)}`;
      expect(schedule.length, seed).toBeGreaterThanOrEqual(1);
      expect(schedule.length, seed).toBeLessThanOrEqual(MAX_CHAOS_FAULTS);
      // One assertion per schedule: the faults whose time is out of order or outside the run.
      const wrong = schedule.filter(
        ({ at }, index) => at < (schedule[index - 1]?.at ?? 0) || at < SECOND || at >= UNTIL,
      );
      expect(wrong, seed).toEqual([]);
      expect(checkInterventions(schedule, 5).ok, seed).toBe(true);
    }
  });

  it('restarts what it crashes and heals what it cuts', () => {
    const heal = (later: Fault): boolean => later.kind === 'heal-all';
    for (const [place, schedule] of schedules().entries()) {
      // One assertion per schedule: the faults that are not undone in time.
      const left = schedule.filter(({ at, fault }) => {
        if (fault.kind === 'crash') {
          const restart = (later: Fault): boolean =>
            later.kind === 'restart' && later.node === fault.node;
          return !followed(schedule, at, restart, SECOND, 8 * SECOND);
        }
        if (fault.kind === 'isolate' || fault.kind === 'partition' || fault.kind === 'cut-link') {
          return !followed(schedule, at, heal, SECOND, 6 * SECOND);
        }
        return false;
      });
      expect(left, `seed 0-${String(place + 1)}`).toEqual([]);
    }
  });

  it('uses every kind of fault', () => {
    const kinds = new Set(
      schedules().flatMap((schedule) => schedule.map(({ fault }) => fault.kind)),
    );
    expect([...kinds].sort()).toEqual(
      [
        'crash',
        'restart',
        'isolate',
        'partition',
        'cut-link',
        'pause',
        'clock-rate',
        'slow-link',
        'heal-all',
      ].sort(),
    );
  });

  it('ends early for a short run', () => {
    // Seed 0-16 crashes a server at 1.56 s and restarts it at 9.05 s: past the end of this run.
    const schedule = chaosSchedule(seedOf(16), 5, micros(3 * SECOND));
    expect(schedule.length).toBeGreaterThan(0);
    expect(schedule.filter(({ at }) => at >= 3 * SECOND)).toEqual([]);
    const crashed = schedule.flatMap(({ fault }) => (fault.kind === 'crash' ? [fault.node] : []));
    expect(crashed).toHaveLength(1);
    const restarted = (list: readonly Intervention[]): boolean =>
      list.some(({ fault }) => fault.kind === 'restart' && fault.node === crashed[0]);
    expect(restarted(chaosSchedule(seedOf(16), 5, UNTIL))).toBe(true);
    expect(restarted(schedule)).toBe(false);
  });

  it('refuses a cluster of one', () => {
    expect(() => chaosSchedule(seedOf(1), 1, UNTIL)).toThrow('chaos needs 2 to 16 servers');
  });

  it('refuses a cluster of more than 16', () => {
    expect(() => chaosSchedule(seedOf(1), 17, UNTIL)).toThrow('chaos needs 2 to 16 servers');
  });
});
