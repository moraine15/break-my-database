import { describe, expect, it } from 'vitest';
import { createNetwork, MAX_DELAY, MIN_DELAY } from '../../../src/engine/kernel/network.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import type { Seed } from '../../../src/engine/kernel/rng.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';

const n = nodeId;

const seed: Seed = { high: 7, low: 7 };

function network(chaos = false) {
  const delayDraws = createRng(seed, 'network');
  const chaosDraws = createRng(seed, 'chaos');
  return {
    net: createNetwork({ servers: 5, clients: 4, chaos, delayDraws, chaosDraws }),
    delayDraws,
    chaosDraws,
  };
}

describe('the network', () => {
  it('carries one copy of each message in 2 to 10 ms', () => {
    const { net, chaosDraws } = network();
    const before = chaosDraws.state();
    for (let sent = 0; sent < 1_000; sent += 1) {
      const copies = net.transit(n(sent % 5), n((sent + 1) % 5));
      expect(copies).toHaveLength(1);
      expect(copies[0]).toBeGreaterThanOrEqual(MIN_DELAY);
      expect(copies[0]).toBeLessThanOrEqual(MAX_DELAY);
    }
    expect(chaosDraws.state()).toEqual(before);
  });

  it('carries nothing over a cut link, in either direction, and draws nothing for it', () => {
    const { net, delayDraws } = network();
    net.cut(n(0), n(1));
    const before = delayDraws.state();
    expect(net.transit(n(0), n(1))).toEqual([]);
    expect(net.transit(n(1), n(0))).toEqual([]);
    expect(delayDraws.state()).toEqual(before);
    expect(net.connected(n(0), n(1))).toBe(false);
    expect(net.transit(n(0), n(2))).toHaveLength(1);
  });

  it('cuts an isolated server from the other servers and from no client', () => {
    const { net } = network();
    net.isolate(n(2));
    for (const other of [0, 1, 3, 4]) {
      expect(net.connected(n(2), n(other)), String(other)).toBe(false);
    }
    expect(net.connected(n(0), n(1))).toBe(true);
    expect(net.transit(n(5), n(2))).toHaveLength(1);
    expect(net.transit(n(2), n(8))).toHaveLength(1);
  });

  it('splits the servers in two and leaves each side whole', () => {
    const { net } = network();
    net.partition([n(0), n(1)]);
    expect(net.connected(n(0), n(1))).toBe(true);
    expect(net.connected(n(2), n(4))).toBe(true);
    expect(net.connected(n(1), n(2))).toBe(false);
    expect(net.connected(n(6), n(0))).toBe(true);
  });

  it('adds the extra delay of a slow link until it is taken away', () => {
    const { net } = network();
    net.slow(n(0), n(1), micros(1_000_000));
    for (const [from, to] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const [delay] = net.transit(n(from), n(to));
      expect(delay).toBeGreaterThanOrEqual(1_000_000 + MIN_DELAY);
      expect(delay).toBeLessThanOrEqual(1_000_000 + MAX_DELAY);
    }
    net.slow(n(0), n(1), micros(0));
    expect(net.transit(n(0), n(1))[0]).toBeLessThanOrEqual(MAX_DELAY);
  });

  it('heals every cut and every slow link at once', () => {
    const { net } = network();
    net.isolate(n(0));
    net.slow(n(1), n(2), micros(500_000));
    net.heal();
    expect(net.connected(n(0), n(3))).toBe(true);
    expect(net.transit(n(1), n(2))[0]).toBeLessThanOrEqual(MAX_DELAY);
  });

  it('with chaos on, drops some messages, doubles some and delays some', () => {
    const { net } = network(true);
    let dropped = 0;
    let doubled = 0;
    let delayed = 0;
    for (let sent = 0; sent < 10_000; sent += 1) {
      const copies = net.transit(n(0), n(1));
      if (copies.length === 0) dropped += 1;
      if (copies.length === 2) doubled += 1;
      if (copies.some((delay) => delay > MAX_DELAY)) delayed += 1;
      expect(copies.length).toBeLessThanOrEqual(2);
    }
    expect(dropped).toBeGreaterThan(100); // 1 in 50
    expect(dropped).toBeLessThan(300);
    expect(doubled).toBeGreaterThan(40); // 1 in 100 of the rest
    expect(doubled).toBeLessThan(160);
    expect(delayed).toBeGreaterThan(300); // 1 in 20 of the copies
    expect(delayed).toBeLessThan(700);
  });

  it('refuses a link from a node to itself, and a cut that names a client', () => {
    const { net } = network();
    expect(() => net.transit(n(1), n(1))).toThrow('itself');
    expect(() => {
      net.cut(n(0), n(5));
    }).toThrow('between servers');
    expect(() => {
      net.isolate(n(5));
    }).toThrow('between servers');
  });

  it('refuses a node that is not in the run', () => {
    const { net } = network();
    expect(() => net.transit(n(0), n(9))).toThrow('no such node');
  });

  it('goes back to a snapshot', () => {
    const { net } = network();
    net.cut(n(0), n(1));
    const saved = net.snapshot();
    net.heal();
    net.restore(saved);
    expect(net.connected(n(0), n(1))).toBe(false);
  });
});
