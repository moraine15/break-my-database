import { describe, expect, it, vi } from 'vitest';
import { explain } from '../../src/engine/check/explain.ts';
import { checkLinearizable } from '../../src/engine/check/linearizable.ts';
import { CHAOS, createRun, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';
import type { Run, RunDescription } from '../../src/engine/run.ts';
import { chaosSchedule } from '../../src/engine/kernel/chaos.ts';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// What a run's verdict says of a failure at the moment it happens, and after. Both are the real
// ones, watched: how often the checker runs, and what the explanation is told.
vi.mock(import('../../src/engine/check/explain.ts'), async (original) => {
  const real = await original();
  return { ...real, explain: vi.fn(real.explain) };
});
vi.mock(import('../../src/engine/check/linearizable.ts'), async (original) => {
  const real = await original();
  return { ...real, checkLinearizable: vi.fn(real.checkLinearizable) };
});

/** The run after `events` events, the first at which its answers cannot be explained. */
function atFailure(description: RunDescription, events: number): Run {
  const run = createRun(description, { trace: false });
  while (run.events() < events - 1) run.step();
  expect(run.verdict().linearizable.kind).toBe('linearizable');
  run.step();
  expect(run.verdict().linearizable.kind).toBe('violation');
  return run;
}

// At its first failure no later read can have been answered yet, so nothing shows a write lost.
describe('the verdict of a run at its failure and after it', { timeout: 60_000 }, () => {
  it.each([
    {
      what: 'the known run of "read-from-memory"',
      description: KNOWN_RUNS['read-from-memory'].description,
      events: 37_303,
      // Until 80.9 s, where a mistake on another key comes, which the checker names first.
      playsOn: 1_500,
      sentence:
        "c3 read z = 12917 at 76.440837 s, after c3's write of z = 13655 had been acknowledged at 76.010264 s.",
    },
    {
      what: 'seed 4, as the hunt finds it',
      description: {
        engineVersion: ENGINE_VERSION,
        plantedBug: 'read-from-memory',
        chaos: CHAOS,
        seed: { high: 0, low: 4 },
        interventions: [],
      } satisfies RunDescription,
      events: 5_644,
      playsOn: 60_000,
      sentence:
        "c3 read y = 1942 at 13.117424 s, after c1's write of y = 1973 had been acknowledged at 13.094796 s.",
    },
  ])(
    'says the same of $what while it plays on: a read of an old value',
    ({ description, events, playsOn, sentence }) => {
      const run = atFailure(description, events);
      expect(run.verdict().explanation?.sentence).toBe(sentence);
      for (let stepped = 0; stepped < playsOn && !run.finished(); stepped += 300) {
        for (let step = 0; step < 300; step += 1) run.step();
        expect(run.verdict().explanation, String(run.now())).toMatchObject({
          shape: 'stale-read',
          sentence,
        });
      }
    },
  );

  // c1 reads an old value 0.1 s before c3 hears that its write of the newer one is done.
  describe('of a write whose answer has not come', () => {
    const seed = { high: 0, low: 21 };
    const chaotic: RunDescription = {
      engineVersion: ENGINE_VERSION,
      plantedBug: 'vote-for-anyone',
      chaos: CHAOS,
      seed,
      interventions: [],
    };
    const read = "c1 read z = 423 at 7.137699 s, after c3's write of z = 1095";
    const AT = 7_150_000;

    it('says that it is not answered yet while the run goes on, and nothing of it once it is', () => {
      const run = createRun(chaotic, { trace: false });
      run.runUntil(micros(AT));
      expect(run.verdict().explanation?.sentence).toBe(
        `${read}, which is not answered yet, had taken effect.`,
      );
      run.runUntil(micros(7_240_132));
      const answered = run
        .operations()
        .find(({ op }) => op.kind === 'write' && op.key === 'z' && op.value === 1_095);
      expect(answered).toMatchObject({ completedAt: 7_240_132, result: { kind: 'written' } });
      const later = run.verdict().explanation?.sentence;
      expect(later).toMatch(
        /^c4 read z = 423 at 7\.209964 s, after c4's write of z = 1128 had been /,
      );
    });

    it('says that it was never answered once the run is over, though the answers are the same', () => {
      // The same run up to there, with its schedule listed; then every server crashes for good.
      const before = chaosSchedule(seed, SERVERS, micros(MAX_RUN_MICROS)).filter(
        ({ at }) => at < AT,
      );
      const crashes = Array.from({ length: SERVERS }, (_, server) => ({
        at: micros(AT),
        fault: { kind: 'crash' as const, node: nodeId(server) },
      }));
      const run = createRun(
        {
          ...chaotic,
          chaos: { messages: true, schedule: false },
          interventions: [...before, ...crashes],
        },
        { trace: false },
      );
      run.runUntil(micros(MAX_RUN_MICROS - 1_000_000));
      const answers = run.operations();
      // An answer that was on its way when they crashed.
      const lastRead = "c4 read z = 423 at 7.209964 s, after c3's write of z = 1095";
      expect(run.verdict().explanation?.sentence).toBe(
        `${lastRead}, which is not answered yet, had taken effect.`,
      );
      while (run.step());
      expect(run.finished()).toBe(true);
      expect(run.operations()).toEqual(answers);
      expect(run.verdict().explanation?.sentence).toBe(
        `${lastRead}, which was never answered, had taken effect.`,
      );
    });
  });

  it('explains the same answers anew once the run is over, and does not check them again', () => {
    const { description } = KNOWN_RUNS['trust-the-clock'];
    const whole = createRun(description, { trace: false });
    while (whole.step());
    // After its last event the run is not over yet: the next step finds that its time is.
    const run = createRun(description, { trace: false });
    while (run.events() < whole.events()) run.step();
    expect(run.finished()).toBe(false);
    const answers = run.operations();
    vi.mocked(explain).mockClear();
    vi.mocked(checkLinearizable).mockClear();
    const told = (): unknown[] => vi.mocked(explain).mock.calls.map((call) => call[3]);
    run.verdict();
    run.verdict();
    expect(told()).toEqual([false]);
    run.step();
    expect(run.finished()).toBe(true);
    expect(run.operations()).toEqual(answers);
    run.verdict();
    run.verdict();
    expect(told()).toEqual([false, true]);
    expect(checkLinearizable).toHaveBeenCalledTimes(1);
  });
});
