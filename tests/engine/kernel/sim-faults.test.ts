import { describe, expect, it } from 'vitest';
import type { Fault } from '../../../src/engine/kernel/faults.ts';
import { MAX_PENDING } from '../../../src/engine/kernel/queue.ts';
import { MAX_INTERVENTIONS, MAX_TIMER_MICROS, MAX_TIMERS } from '../../../src/engine/kernel/sim.ts';
import type { Sim } from '../../../src/engine/kernel/sim.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import { arrivals, n, world } from './world.ts';

const crash0: Fault = { kind: 'crash', node: n(0) };
const linkCut = { kind: 'dropped', why: 'link-cut' };
const steps = (sim: Sim<number, number>, count: number) =>
  Array.from({ length: count }, () => sim.step());

describe('faults in the simulation loop', () => {
  it('lands an injected fault one microsecond later, as an event of the run', () => {
    const sim = world();
    expect(sim.inject(crash0)).toEqual({ ok: true, at: 1 });
    expect(sim.step()).toEqual({ kind: 'fault', at: 1, fault: crash0, applied: true });
    expect(sim.interventions()).toEqual([{ at: 1, fault: crash0 }]);
    expect(sim.events()).toBe(1);
  });

  it('refuses a fault that names what does not exist, and queues nothing', () => {
    const sim = world();
    expect(sim.inject({ kind: 'crash', node: n(3) })).toEqual({
      ok: false,
      reason: 'no such server',
    });
    expect(sim.interventions()).toEqual([]);
    expect(sim.step()).toBeUndefined();
  });

  it('loses a message sent over a cut link, and one in flight when the link is cut', () => {
    const sim = world();
    const [arrival] = arrivals(sim.send(n(0), n(1), 7));
    sim.inject({ kind: 'cut-link', a: n(0), b: n(1) });
    expect(sim.step()?.kind).toBe('fault');
    expect(sim.step()).toEqual({
      kind: 'lost',
      at: arrival,
      from: 0,
      to: 1,
      message: 7,
      why: 'link-cut',
      held: false,
    });
    expect(sim.send(n(0), n(1), 8)).toEqual(linkCut);
    expect(sim.send(n(1), n(0), 9)).toEqual(linkCut);
    expect(arrivals(sim.send(n(0), n(2), 10))).toHaveLength(1);
  });

  it('says why a message was not sent: its link is cut, or chaos dropped it', () => {
    const sim = world({ chaos: true });
    sim.inject({ kind: 'cut-link', a: n(0), b: n(1) });
    sim.step();
    expect(sim.send(n(0), n(1), 1)).toEqual(linkCut);
    const results = Array.from({ length: 500 }, () => sim.send(n(0), n(2), 1));
    const dropped = results.filter((result) => result.kind === 'dropped');
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.every((result) => result.why === 'chaos')).toBe(true);
    const sent = results.find((result) => result.kind === 'sent');
    expect(sent?.arrivals.length).toBeGreaterThanOrEqual(1);
  });

  it('cuts an isolated server from the other servers and from no client', () => {
    const sim = world();
    sim.inject({ kind: 'isolate', node: n(0) });
    sim.step();
    expect(sim.send(n(0), n(1), 1)).toEqual(linkCut);
    expect(sim.send(n(2), n(0), 1)).toEqual(linkCut);
    expect(arrivals(sim.send(n(3), n(0), 1))).toHaveLength(1);
    expect(arrivals(sim.send(n(0), n(3), 1))).toHaveLength(1);
  });

  it('splits the servers, slows a link, and heals both', () => {
    const sim = world();
    sim.inject({ kind: 'partition', side: [n(0)] });
    sim.inject({ kind: 'slow-link', a: n(1), b: n(2), extraMicros: micros(1_000_000) });
    steps(sim, 2);
    expect(sim.send(n(0), n(1), 1)).toEqual(linkCut);
    expect(arrivals(sim.send(n(1), n(2), 1))[0]).toBeGreaterThanOrEqual(1_002_001);
    sim.inject({ kind: 'heal-all' });
    sim.step();
    expect(arrivals(sim.send(n(0), n(1), 1))).toHaveLength(1);
    expect(arrivals(sim.send(n(1), n(2), 1))[0]).toBeLessThanOrEqual(sim.now() + 10_000);
  });

  it('a crash forgets timers, loses unsynced writes and messages on their way in', () => {
    const sim = world();
    sim.write(n(0), 1);
    sim.sync(n(0));
    sim.write(n(0), 2);
    sim.setTimer(n(0), 0, micros(50_000));
    const [arrival] = arrivals(sim.send(n(1), n(0), 7));
    sim.inject(crash0);
    expect(sim.step()).toEqual({ kind: 'fault', at: 1, fault: crash0, applied: true });
    expect(sim.up(n(0))).toBe(false);
    expect(sim.read(n(0))).toBe(1);
    expect(sim.step()).toEqual({
      kind: 'lost',
      at: arrival,
      from: 1,
      to: 0,
      message: 7,
      why: 'server-down',
      held: false,
    });
    expect(sim.step()).toBeUndefined();
  });

  it('records a fault that changes nothing as not applied, and never throws for it', () => {
    const sim = world();
    sim.inject({ kind: 'restart', node: n(0) }); // it is running
    sim.inject(crash0);
    sim.inject(crash0); // already down
    sim.inject({ kind: 'pause', node: n(0), forMicros: micros(1_000) }); // down
    sim.inject({ kind: 'restart', node: n(0) });
    expect(
      steps(sim, 5).map((occurrence) => occurrence?.kind === 'fault' && occurrence.applied),
    ).toEqual([false, true, false, false, true]);
    expect(sim.up(n(0))).toBe(true);
  });

  it('stops loudly if the layer above sends from a server that is down', () => {
    const sim = world();
    sim.inject(crash0);
    sim.step();
    expect(() => sim.send(n(0), n(1), 1)).toThrow('down');
    expect(() => {
      sim.setTimer(n(0), 0, micros(1));
    }).toThrow('down');
  });

  it('stops loudly if the layer above writes to or syncs a server that is down, and lets it read', () => {
    const sim = world();
    sim.write(n(0), 1);
    sim.sync(n(0));
    sim.inject(crash0);
    sim.step();
    expect(() => {
      sim.write(n(0), 2);
    }).toThrow('down');
    expect(() => {
      sim.sync(n(0));
    }).toThrow('down');
    expect(sim.read(n(0))).toBe(1);
  });

  it('holds what reaches a paused server and hands it over when the pause ends, in order', () => {
    const sim = world();
    expect(sim.inject({ kind: 'pause', node: n(0), forMicros: micros(500_000) })).toEqual({
      ok: true,
      at: 1,
    });
    sim.send(n(1), n(0), 7);
    sim.setTimer(n(0), 0, micros(100_000));
    expect(sim.step()?.kind).toBe('fault');
    expect(sim.step()).toEqual({ kind: 'delivered', at: 500_001, from: 1, to: 0, message: 7 });
    expect(sim.step()).toEqual({ kind: 'timer', at: 500_001, node: 0, timer: 0 });
    expect(sim.clock(n(0))).toBe(500_001);
  });

  it('extends a pause by a second one that ends later, and keeps it when one ends sooner', () => {
    const pausedTwice = (forMicros: number) => {
      const sim = world();
      sim.inject({ kind: 'pause', node: n(0), forMicros: micros(500_000) });
      sim.send(n(1), n(0), 7);
      sim.step();
      sim.setTimer(n(2), 0, micros(100_000)); // something to step to, while the message is held
      sim.step();
      expect(sim.inject({ kind: 'pause', node: n(0), forMicros: micros(forMicros) })).toEqual({
        ok: true,
        at: 100_002,
      });
      expect(sim.step()).toMatchObject({ kind: 'fault', applied: true });
      return sim.step();
    };
    expect(pausedTwice(500_000)).toEqual({
      kind: 'delivered',
      at: 600_002,
      from: 1,
      to: 0,
      message: 7,
    });
    expect(pausedTwice(1_000)).toEqual({
      kind: 'delivered',
      at: 500_001,
      from: 1,
      to: 0,
      message: 7,
    });
  });

  it('forgets a timer held for a paused server when that server crashes', () => {
    const sim = world();
    sim.inject({ kind: 'pause', node: n(0), forMicros: micros(500_000) });
    sim.setTimer(n(0), 0, micros(100_000));
    sim.setTimer(n(2), 0, micros(200_000)); // something to step to, while the timer is held
    sim.step();
    expect(sim.step()).toEqual({ kind: 'timer', at: 200_000, node: 2, timer: 0 });
    sim.inject(crash0);
    sim.inject({ kind: 'restart', node: n(0) });
    steps(sim, 2);
    expect(sim.up(n(0))).toBe(true);
    expect(sim.step()).toBeUndefined();
  });

  it('keeps a held message through a cut, and loses it in a crash', () => {
    const pause: Fault = { kind: 'pause', node: n(0), forMicros: micros(500_000) };
    const held = world();
    held.inject(pause);
    held.send(n(1), n(0), 7);
    held.step();
    held.setTimer(n(2), 0, micros(20_000)); // something to step to, after the message has arrived
    held.step();
    held.inject({ kind: 'cut-link', a: n(0), b: n(1) });
    held.step();
    expect(held.step()).toEqual({ kind: 'delivered', at: 500_001, from: 1, to: 0, message: 7 });

    const crashed = world();
    crashed.inject(pause);
    const [arrival] = arrivals(crashed.send(n(1), n(0), 7));
    crashed.step();
    crashed.inject(crash0);
    crashed.step();
    expect(crashed.step()).toEqual({
      kind: 'lost',
      at: arrival,
      from: 1,
      to: 0,
      message: 7,
      why: 'server-down',
      held: false,
    });
  });

  it('loses a held message when its server crashes, even if it is back before the pause ends', () => {
    const sim = world();
    sim.inject({ kind: 'pause', node: n(0), forMicros: micros(500_000) });
    sim.send(n(1), n(0), 7);
    sim.step();
    sim.setTimer(n(2), 0, micros(20_000)); // something to step to, after the message has arrived
    sim.step();
    sim.inject(crash0);
    sim.inject({ kind: 'restart', node: n(0) });
    steps(sim, 2);
    expect(sim.step()).toEqual({
      kind: 'lost',
      at: 500_001,
      from: 1,
      to: 0,
      message: 7,
      why: 'server-down',
      held: true,
    });
  });

  it('fires a pending timer by the server’s own clock after its rate changes, once', () => {
    const fast = world();
    fast.setTimer(n(0), 0, micros(100_000));
    fast.inject({ kind: 'clock-rate', node: n(0), partsPerMillion: 2_000_000 });
    fast.step();
    expect(fast.step()).toEqual({ kind: 'timer', at: 50_001, node: 0, timer: 0 });
    expect(fast.clock(n(0))).toBe(100_001);
    expect(fast.step()).toBeUndefined();

    const slow = world();
    slow.setTimer(n(0), 0, micros(100_000));
    slow.inject({ kind: 'clock-rate', node: n(0), partsPerMillion: 500_000 });
    slow.step();
    expect(slow.step()).toEqual({ kind: 'timer', at: 199_999, node: 0, timer: 0 });
    expect(slow.clock(n(0))).toBe(100_000);
    expect(slow.step()).toBeUndefined();
  });

  it('leaves a clock and its timers alone when a fault sets the rate it already has', () => {
    const sim = world();
    // Setting a timer again leaves its old entry in the queue until that entry's time. 500 rounds
    // over all 24 timers fill the queue with 12,000 entries, three quarters of what it holds.
    for (let round = 0; round < 500; round += 1) {
      for (let server = 0; server < 3; server += 1) {
        for (let timer = 0; timer < MAX_TIMERS; timer += 1) {
          sim.setTimer(n(server), timer, micros(MAX_TIMER_MICROS));
        }
      }
    }
    for (let count = 0; count < MAX_INTERVENTIONS; count += 1) {
      sim.inject({ kind: 'heal-all' });
    }
    // Had each heal-all set its timers again, the 6,144 new entries would overflow the queue.
    expect(
      steps(sim, MAX_INTERVENTIONS).every(
        (occurrence) => occurrence?.kind === 'fault' && occurrence.applied,
      ),
    ).toBe(true);
    expect(sim.step()).toEqual({ kind: 'timer', at: MAX_TIMER_MICROS, node: 0, timer: 0 });
  });

  it('heal-all sets a clock back to true speed without moving its reading', () => {
    const sim = world();
    sim.inject({ kind: 'clock-rate', node: n(0), partsPerMillion: 2_000_000 });
    sim.step();
    sim.setTimer(n(1), 0, micros(50_000));
    sim.step(); // now 50,001; node 0 reads 100,001
    sim.inject({ kind: 'heal-all' });
    sim.step(); // now 50,002; node 0 reads 100,003
    sim.setTimer(n(0), 0, micros(1_000));
    expect(sim.step()).toEqual({ kind: 'timer', at: 51_002, node: 0, timer: 0 });
    expect(sim.clock(n(0))).toBe(101_003);
  });

  it('replays a live fault exactly, even when another event shares its instant', () => {
    const play = (sim: Sim<number, number>) => {
      sim.setTimer(n(0), 0, micros(1)); // due at the instant the fault lands
      return sim;
    };
    const live = play(world());
    live.inject(crash0);
    expect(live.step()?.kind).toBe('fault');
    expect(live.step()).toBeUndefined(); // the crash forgot the timer

    const replay = play(world({ interventions: live.interventions() }));
    expect(replay.step()?.kind).toBe('fault');
    expect(replay.step()).toBeUndefined();
    expect(replay.fingerprint()).toBe(live.fingerprint());
    expect(replay.interventions()).toEqual(live.interventions());
  });

  it('keeps a run’s faults in time order when one is injected before a known one', () => {
    const restart: Fault = { kind: 'restart', node: n(0) };
    const play = (sim: Sim<number, number>) => {
      sim.send(n(1), n(2), 7);
      return [sim, steps(sim, 4)] as const;
    };
    const [live, liveSteps] = play(
      world({ interventions: [{ at: micros(50_000), fault: restart }] }),
    );
    expect(liveSteps.map((occurrence) => occurrence?.kind)).toEqual([
      'delivered',
      'fault',
      undefined,
      undefined,
    ]);

    const injected = world({ interventions: [{ at: micros(50_000), fault: restart }] });
    injected.send(n(1), n(2), 7);
    expect(injected.inject(crash0)).toEqual({ ok: true, at: 1 });
    const injectedSteps = steps(injected, 4);
    expect(injected.interventions()).toEqual([
      { at: 1, fault: crash0 },
      { at: 50_000, fault: restart },
    ]);

    const [replay, replaySteps] = play(world({ interventions: injected.interventions() }));
    expect(replaySteps).toEqual(injectedSteps);
    expect(replay.fingerprint()).toBe(injected.fingerprint());
    expect(replay.fingerprint()).not.toBe(live.fingerprint());
  });

  it('replays a fault injected into a full queue, since faults have their own room in it', () => {
    const play = (sim: Sim<number, number>) => {
      for (let count = 0; count < MAX_PENDING; count += 1) {
        sim.send(n(1), n(2), count);
      }
      sim.step();
      return sim;
    };
    const live = play(world());
    expect(live.inject(crash0).ok).toBe(true);
    steps(live, MAX_PENDING); // the messages play did not take, and the fault
    expect(live.step()).toBeUndefined();

    const replay = play(world({ interventions: live.interventions() }));
    steps(replay, MAX_PENDING);
    expect(replay.step()).toBeUndefined();
    expect(replay.events()).toBe(MAX_PENDING + 1);
    expect(replay.fingerprint()).toBe(live.fingerprint());
  });

  it('refuses a fault after the run is over, and the 257th fault of a run', () => {
    const over = world();
    over.setTimer(n(0), 0, micros(60_000_000));
    over.step();
    over.setTimer(n(0), 0, micros(60_000_000));
    over.step();
    expect(over.inject(crash0)).toEqual({ ok: false, reason: 'the run is over' });

    const busy = world();
    for (let count = 0; count < MAX_INTERVENTIONS; count += 1) {
      expect(busy.inject({ kind: 'heal-all' }).ok).toBe(true);
    }
    expect(busy.inject({ kind: 'heal-all' })).toEqual({ ok: false, reason: 'too many faults' });
  });

  it('keeps its own copy of each fault, so a caller that changes one later changes nothing', () => {
    const side = [n(0)];
    const live = world();
    live.inject({ kind: 'partition', side });
    side.push(n(1), n(2)); // a partition with no server outside it
    const injected = [{ at: 1, fault: { kind: 'partition', side: [0] } }];
    expect(live.interventions()).toEqual(injected);
    expect(world({ interventions: live.interventions() }).interventions()).toEqual(injected);

    const knownSide = [n(1)];
    const replay = world({
      interventions: [{ at: micros(5), fault: { kind: 'partition', side: knownSide } }],
    });
    knownSide.push(n(0), n(2));
    expect(replay.interventions()).toEqual([{ at: 5, fault: { kind: 'partition', side: [1] } }]);
  });

  it('stops loudly if it is created with faults that were not checked or are out of order', () => {
    const heal: Fault = { kind: 'heal-all' };
    expect(() =>
      world({
        interventions: [
          { at: micros(5), fault: heal },
          { at: micros(4), fault: heal },
        ],
      }),
    ).toThrow('time order');
    expect(() =>
      world({ interventions: [{ at: micros(5), fault: { kind: 'crash', node: n(3) } }] }),
    ).toThrow('no such server');
  });
});
