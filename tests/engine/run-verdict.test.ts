import { describe, expect, it, vi } from 'vitest';
import { explain } from '../../src/engine/check/explain.ts';
import { checkLinearizable } from '../../src/engine/check/linearizable.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { Run, RunDescription } from '../../src/engine/run.ts';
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
