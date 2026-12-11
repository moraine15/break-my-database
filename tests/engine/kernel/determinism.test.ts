import { describe, expect, it } from 'vitest';
import type { Intervention } from '../../../src/engine/kernel/faults.ts';
import type { Seed } from '../../../src/engine/kernel/rng.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { createChatter, runToEnd } from '../../support/chatter.ts';
import type { Chatter, ChatterConfig } from '../../support/chatter.ts';
import { n } from './world.ts';

const PINNED = 0x0d0c2051;

const seed: Seed = { high: 0x9c4107e2, low: 0x5eed5eed };
const story: Intervention[] = [
  { at: micros(1_000_000), fault: { kind: 'isolate', node: n(2) } },
  { at: micros(2_000_000), fault: { kind: 'crash', node: n(0) } },
  { at: micros(3_000_000), fault: { kind: 'clock-rate', node: n(1), partsPerMillion: 2_000_000 } },
  { at: micros(4_000_000), fault: { kind: 'pause', node: n(3), forMicros: micros(500_000) } },
  {
    at: micros(5_000_000),
    fault: { kind: 'slow-link', a: n(1), b: n(4), extraMicros: micros(200_000) },
  },
  { at: micros(6_000_000), fault: { kind: 'restart', node: n(0) } },
  { at: micros(7_000_000), fault: { kind: 'partition', side: [n(0), n(1)] } },
  { at: micros(8_000_000), fault: { kind: 'heal-all' } },
];
const config = (overrides: Partial<ChatterConfig> = {}): ChatterConfig => ({
  seed,
  chaos: true,
  interventions: story,
  servers: 5,
  clients: 4,
  ...overrides,
});
const finish = (chatter: Chatter): number => {
  runToEnd(chatter);
  return chatter.sim.fingerprint();
};

describe('the same seed and the same faults', { timeout: 60_000 }, () => {
  it('give the same run twice in one process', () => {
    const first = createChatter(config());
    const print = finish(first);
    expect(first.sim.events()).toBe(60_000);
    expect(finish(createChatter(config()))).toBe(print);
  });

  it('give the same run when two runs take turns', () => {
    const alone = finish(createChatter(config()));
    const one = createChatter(config());
    const other = createChatter(config({ seed: { high: 1, low: 1 } }));
    let running = true;
    while (running) {
      const a = one.step();
      const b = other.step();
      running = a || b;
    }
    expect(one.sim.fingerprint()).toBe(alone);
    expect(other.sim.fingerprint()).toBe(
      finish(createChatter(config({ seed: { high: 1, low: 1 } }))),
    );
  });

  it('give a different run when the seed, the chaos switch or one fault differs', () => {
    const base = finish(createChatter(config()));
    expect(
      finish(createChatter(config({ seed: { high: seed.high, low: seed.low + 1 } }))),
    ).not.toBe(base);
    expect(finish(createChatter(config({ chaos: false })))).not.toBe(base);
    expect(finish(createChatter(config({ interventions: story.slice(0, 7) })))).not.toBe(base);
  });

  it('give the same run whether the faults were injected live or read from its description', () => {
    const live = createChatter(config({ interventions: [] }));
    for (const { fault } of story) {
      for (let count = 0; count < 1_000; count += 1) live.step();
      expect(live.sim.inject(fault).ok).toBe(true);
    }
    const print = finish(live);
    expect(live.sim.interventions()).toHaveLength(story.length);
    const replay = createChatter(config({ interventions: live.sim.interventions() }));
    expect(finish(replay)).toBe(print);
  });

  it('end at 60,000 events when busy and at 120 seconds when quiet', () => {
    const busy = createChatter(config());
    runToEnd(busy);
    expect(busy.sim.events()).toBe(60_000);
    expect(busy.sim.now()).toBeLessThan(120_000_000);
    const quiet = createChatter(
      config({ servers: 1, clients: 0, chaos: false, interventions: [] }),
    );
    runToEnd(quiet);
    expect(quiet.sim.now()).toBe(120_000_000);
    expect(quiet.sim.events()).toBeLessThan(60_000);
    expect(quiet.sim.finished()).toBe(true);
  });

  it('run to the end for 25 seeds with chaos on, with no assertion failing', () => {
    for (let low = 1; low <= 25; low += 1) {
      const chatter = createChatter(config({ seed: { high: 0, low } }));
      runToEnd(chatter);
      expect(chatter.sim.finished(), `seed 0-${String(low)}`).toBe(true);
    }
  });

  // Written down once the tests above pass. It changes only when the kernel's
  // behaviour does, and then every run link made before stops replaying.
  it('still give the run they gave when this was written', () => {
    expect(finish(createChatter(config()))).toBe(PINNED);
  });
});
