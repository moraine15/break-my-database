import { describe, expect, it } from 'vitest';
import type { Fault } from '../../../src/engine/kernel/faults.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { createChatter } from '../../support/chatter.ts';
import { arrivals, config, finish, n, world } from './world.ts';

describe('a snapshot of the sim', { timeout: 60_000 }, () => {
  it('goes on from a snapshot to the same end', () => {
    const chatter = createChatter(config());
    for (let count = 0; count < 10_000; count += 1) chatter.step();
    const saved = chatter.sim.snapshot();
    const at = {
      now: chatter.sim.now(),
      events: chatter.sim.events(),
      print: chatter.sim.fingerprint(),
    };
    const end = finish(chatter);

    chatter.sim.restore(saved);
    expect({
      now: chatter.sim.now(),
      events: chatter.sim.events(),
      print: chatter.sim.fingerprint(),
    }).toEqual(at);
    expect(chatter.sim.finished()).toBe(false);
    expect(finish(chatter)).toBe(end);

    chatter.sim.restore(saved); // the snapshot itself was not changed by the second run
    expect(finish(chatter)).toBe(end);
  });

  it('forgets the faults injected after the snapshot, and takes a new one in their place', () => {
    const chatter = createChatter(config({ interventions: [] }));
    for (let count = 0; count < 5_000; count += 1) chatter.step();
    const saved = chatter.sim.snapshot();
    chatter.sim.inject({ kind: 'crash', node: n(0) });
    const crashed = finish(chatter);

    chatter.sim.restore(saved);
    expect(chatter.sim.interventions()).toEqual([]);
    chatter.sim.inject({ kind: 'isolate', node: n(0) });
    expect(chatter.sim.interventions()).toHaveLength(1);
    expect(finish(chatter)).not.toBe(crashed);
  });

  it('replays a run that was rewound to a snapshot and then given a new fault', () => {
    const chatter = createChatter(config());
    for (let count = 0; count < 3_000; count += 1) chatter.step();
    const saved = chatter.sim.snapshot();
    finish(chatter);
    chatter.sim.restore(saved);
    expect(chatter.sim.inject({ kind: 'crash', node: n(1) }).ok).toBe(true);
    const print = finish(chatter);
    const replay = createChatter(config({ interventions: chatter.sim.interventions() }));
    expect(finish(replay)).toBe(print);
  });

  it('puts back the disks, the clocks, the links and who is up', () => {
    const sim = world();
    sim.write(n(0), 5);
    const saved = sim.snapshot();
    sim.sync(n(0));
    sim.write(n(0), 6);
    for (const fault of [
      { kind: 'crash', node: n(1) },
      { kind: 'isolate', node: n(2) },
      { kind: 'clock-rate', node: n(0), partsPerMillion: 2_000_000 },
    ] satisfies Fault[])
      sim.inject(fault);
    sim.step();
    sim.step();
    sim.step();
    sim.restore(saved);
    expect(sim.read(n(0))).toBe(5);
    expect(sim.up(n(1))).toBe(true);
    expect(arrivals(sim.send(n(2), n(0), 1))).toHaveLength(1);
    sim.setTimer(n(0), 0, micros(1_000));
    expect(sim.step()).toEqual({ kind: 'timer', at: 1_000, node: 0, timer: 0 });
  });

  // A restart draws the server's first beat from the timers stream, and a crash ends a pause and
  // loses what the pause held; the three tests above never come to either.
  it('puts back a pause, the deliveries it holds and the draws for a restart', () => {
    const chatter = createChatter(config({ interventions: [] }));
    for (let count = 0; count < 2_000; count += 1) chatter.step();
    chatter.sim.inject({ kind: 'pause', node: n(0), forMicros: micros(500_000) });
    for (let count = 0; count < 200; count += 1) chatter.step();
    const saved = chatter.sim.snapshot();
    const quiet = finish(chatter);
    const crashAndRestart = (): number => {
      chatter.sim.inject({ kind: 'crash', node: n(0) });
      for (let count = 0; count < 100; count += 1) chatter.step();
      chatter.sim.inject({ kind: 'restart', node: n(0) });
      return finish(chatter);
    };

    chatter.sim.restore(saved);
    const broken = crashAndRestart();
    expect(broken).not.toBe(quiet);
    chatter.sim.restore(saved);
    expect(crashAndRestart()).toBe(broken);
    chatter.sim.restore(saved);
    expect(finish(chatter)).toBe(quiet);
  });

  // Tickets only have to differ from each other, so no run shows where the count restarts from.
  it('gives back the snapshot it was restored from', () => {
    const chatter = createChatter(config());
    for (let count = 0; count < 3_000; count += 1) chatter.step();
    const saved = chatter.sim.snapshot();
    finish(chatter);
    chatter.sim.restore(saved);
    expect(chatter.sim.snapshot()).toEqual(saved);
  });
});
