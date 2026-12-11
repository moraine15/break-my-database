import { describe, expect, it } from 'vitest';
import {
  MAX_EVENTS,
  MAX_RUN_MICROS,
  MAX_TIMER_MICROS,
  MAX_TIMERS,
} from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { arrivals, n, world } from './world.ts';

describe('the simulation loop', () => {
  it('delivers a message 2 to 10 ms after it was sent', () => {
    const sim = world();
    const [arrival] = arrivals(sim.send(n(0), n(1), 7));
    expect(arrival).toBeGreaterThanOrEqual(2_000);
    expect(arrival).toBeLessThanOrEqual(10_000);
    expect(sim.step()).toEqual({ kind: 'delivered', at: arrival, from: 0, to: 1, message: 7 });
    expect(sim.now()).toBe(arrival);
    expect(sim.events()).toBe(1);
    expect(sim.step()).toBeUndefined();
    expect(sim.finished()).toBe(false);
  });

  it('carries messages to and from a client', () => {
    const sim = world();
    expect(arrivals(sim.send(n(3), n(0), 1))).toHaveLength(1);
    expect(arrivals(sim.send(n(0), n(3), 2))).toHaveLength(1);
    expect(sim.step()?.kind).toBe('delivered');
    expect(sim.step()?.kind).toBe('delivered');
  });

  it('fires a timer when the node’s clock has moved on by the delay', () => {
    const sim = world();
    sim.setTimer(n(0), 2, micros(150_000));
    expect(sim.step()).toEqual({ kind: 'timer', at: 150_000, node: 0, timer: 2 });
    expect(sim.clock(n(0))).toBe(150_000);
    expect(sim.step()).toBeUndefined();
  });

  it('replaces a timer that is set again, and forgets one that is cancelled', () => {
    const sim = world();
    sim.setTimer(n(0), 0, micros(150_000));
    sim.setTimer(n(0), 0, micros(50_000));
    sim.setTimer(n(1), 0, micros(60_000));
    sim.cancelTimer(n(1), 0);
    expect(sim.step()).toEqual({ kind: 'timer', at: 50_000, node: 0, timer: 0 });
    expect(sim.step()).toBeUndefined();
    expect(sim.events()).toBe(1);
  });

  it('runs events of one instant in the order they were asked for', () => {
    const sim = world();
    sim.setTimer(n(2), 0, micros(1_000));
    sim.setTimer(n(0), 0, micros(1_000));
    sim.setTimer(n(1), 0, micros(1_000));
    const order = [sim.step(), sim.step(), sim.step()].map((occurrence) =>
      occurrence?.kind === 'timer' ? occurrence.node : undefined,
    );
    expect(order).toEqual([2, 0, 1]);
  });

  it('ends the run at 120 virtual seconds', () => {
    const sim = world();
    sim.setTimer(n(0), 0, micros(60_000_000));
    expect(sim.step()?.at).toBe(60_000_000);
    sim.setTimer(n(0), 0, micros(60_000_000));
    expect(sim.step()).toBeUndefined();
    expect(sim.now()).toBe(MAX_RUN_MICROS);
    expect(sim.finished()).toBe(true);
    expect(sim.events()).toBe(1);
  });

  it('ends the run at 60,000 events', () => {
    const sim = world();
    sim.setTimer(n(0), 0, micros(1_000));
    let count = 0;
    while (sim.step() !== undefined) {
      count += 1;
      if (!sim.finished()) sim.setTimer(n(0), 0, micros(1_000));
    }
    expect(count).toBe(MAX_EVENTS);
    expect(sim.events()).toBe(MAX_EVENTS);
    expect(sim.finished()).toBe(true);
    expect(sim.now()).toBe(60_000_000);
  });

  it('keeps what a node saves, through the sim', () => {
    const sim = world();
    expect(sim.read(n(1))).toBe(0);
    sim.write(n(1), 4);
    sim.sync(n(1));
    expect(sim.read(n(1))).toBe(4);
    expect(sim.up(n(1))).toBe(true);
  });

  it('gives the layer above its own two streams', () => {
    const sim = world({ seed: { high: 0, low: 0 } });
    expect(sim.random('timers').uint32()).toBe(2593616288);
    expect(sim.random('clients').uint32()).toBe(3753829717);
  });

  it('lets the layer above draw from its streams, and not save or restore them', () => {
    const sim = world();
    for (const stream of ['timers', 'clients'] as const) {
      expect(Object.keys(sim.random(stream)).sort()).toEqual([
        'below',
        'between',
        'chance',
        'uint32',
      ]);
    }
  });

  it('fingerprints the run: equal for equal runs, different when one message differs', () => {
    const play = (message: number): number => {
      const sim = world();
      sim.setTimer(n(0), 0, micros(5_000));
      sim.send(n(0), n(1), message);
      sim.step();
      sim.step();
      return sim.fingerprint();
    };
    expect(world().fingerprint()).toBe(0x811c9dc5);
    expect(play(7)).toBe(play(7));
    expect(play(7)).not.toBe(play(8));
  });

  it('stops loudly on a call that could only be a bug in the layer above', () => {
    const sim = world();
    expect(() => sim.send(n(1), n(1), 0)).toThrow('itself');
    expect(() => sim.send(n(0), n(4), 0)).toThrow('no such node');
    expect(() => {
      sim.setTimer(n(0), MAX_TIMERS, micros(1));
    }).toThrow('timer id');
    expect(() => {
      sim.setTimer(n(0), 0, micros(0));
    }).toThrow('timer length');
    expect(() => {
      sim.setTimer(n(0), 0, micros(MAX_TIMER_MICROS + 1));
    }).toThrow('timer length');
    expect(() => world({ servers: 0 })).toThrow('servers');
    expect(() => world({ servers: 12, clients: 5 })).toThrow('nodes');
  });
});
