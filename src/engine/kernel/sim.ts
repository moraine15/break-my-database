import { assert, unreachable } from '../assert.ts';
import { createClocks } from './clock.ts';
import { createDisks } from './disk.ts';
import type { Fault } from './faults.ts';
import { createFingerprint } from './fingerprint.ts';
import { createNetwork } from './network.ts';
import { createQueue, MAX_PENDING } from './queue.ts';
import { createRng } from './rng.ts';
import type { Rng, Seed } from './rng.ts';
import { MAX_NODES, micros } from './units.ts';
import type { Micros, NodeId } from './units.ts';

export const MAX_RUN_MICROS = 120_000_000;
export const MAX_EVENTS = 60_000;
/** Timer ids are 0 to 7, per node. */
export const MAX_TIMERS = 8;
export const MAX_TIMER_MICROS = 60_000_000;

/** `M` is the message type and `S` the saved state; both are values that never change. */
export interface SimConfig<M, S> {
  readonly seed: Seed;
  /** 1 or more. */
  readonly servers: number;
  /** Servers and clients together are MAX_NODES at most. */
  readonly clients: number;
  readonly chaos: boolean;
  readonly blankDisk: S;
  /** An unsigned 32-bit number that stands for the message in the fingerprint. */
  readonly digest: (message: M) => number;
}

export type Occurrence<M> =
  | {
      readonly kind: 'delivered';
      readonly at: Micros;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: M;
    }
  | {
      readonly kind: 'lost';
      readonly at: Micros;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: M;
      readonly why: 'link-cut' | 'server-down';
    }
  | { readonly kind: 'timer'; readonly at: Micros; readonly node: NodeId; readonly timer: number }
  | {
      readonly kind: 'fault';
      readonly at: Micros;
      readonly fault: Fault;
      readonly applied: boolean;
    };

export interface Sim<M, S> {
  /** The time of the last event, or the end of the run. */
  now(): Micros;
  /** Occurrences so far. */
  events(): number;
  /** 120 virtual seconds or 60,000 events. */
  finished(): boolean;
  /** Exactly one event. Undefined when the run is finished or nothing is left to happen. */
  step(): Occurrence<M> | undefined;
  /** Returns when each copy will arrive: none if the link is cut or chaos dropped the message. */
  send(from: NodeId, to: NodeId, message: M): readonly Micros[];
  /** `after` is time on the node's own clock. Setting a timer that is already set replaces it. */
  setTimer(node: NodeId, timer: number, after: Micros): void;
  cancelTimer(node: NodeId, timer: number): void;
  /** The node's own clock now. */
  clock(node: NodeId): Micros;
  /** Clients are always up. */
  up(node: NodeId): boolean;
  write(node: NodeId, state: S): void;
  sync(node: NodeId): void;
  read(node: NodeId): S;
  /** The streams the layer above draws from. The network and chaos streams stay inside. */
  random(stream: 'timers' | 'clients'): Rng;
  fingerprint(): number;
}

/** What waits in the queue. A timer carries the ticket it was set with, so a stale one is known. */
type Pending<M> =
  | { readonly kind: 'delivery'; readonly from: NodeId; readonly to: NodeId; readonly message: M }
  | {
      readonly kind: 'timer';
      readonly node: NodeId;
      readonly timer: number;
      readonly ticket: number;
    };

/** A set timer: the ticket of its live queue entry, and the reading of the node's clock it is due at. */
interface TimerSlot {
  readonly ticket: number;
  readonly dueLocal: Micros;
}

// Replacing or cancelling a timer leaves its old queue entry where it is: only the slot changes.
// Each queue entry can be dropped as stale at most once, and the queue holds MAX_PENDING at most,
// so one step looks at no more than that many before it finds an event. Twice is a safe margin.
const MAX_LOOKS = 2 * MAX_PENDING;

export function createSim<M, S>(config: SimConfig<M, S>): Sim<M, S> {
  const { seed, servers, clients, chaos, blankDisk, digest } = config;
  assert(Number.isInteger(servers) && servers >= 1, 'a run has 1 or more servers');
  assert(Number.isInteger(clients) && clients >= 0, 'a run has a whole number of clients');
  const nodes = servers + clients;
  assert(nodes <= MAX_NODES, 'a run has 16 nodes at most');

  const queue = createQueue<Pending<M>>();
  // All four streams are held here, so the whole run can be saved and put back.
  const delayDraws = createRng(seed, 'network');
  const chaosDraws = createRng(seed, 'chaos');
  const timerDraws = createRng(seed, 'timers');
  const clientDraws = createRng(seed, 'clients');
  const network = createNetwork({ servers, clients, chaos, delayDraws, chaosDraws });
  const clocks = createClocks(nodes);
  const disks = createDisks(nodes, blankDisk);
  const print = createFingerprint();

  let now = micros(0);
  let events = 0;
  // Tickets start at 1 and only count up, so no two settings of a timer share one.
  let nextTicket = 1;
  // One slot per timer id per node: node * MAX_TIMERS + timer.
  const timerSlots: (TimerSlot | undefined)[] = Array.from(
    { length: nodes * MAX_TIMERS },
    () => undefined,
  );

  function slotIndex(node: NodeId, timer: number): number {
    assert(node < nodes, 'no such node');
    assert(Number.isInteger(timer) && timer >= 0 && timer < MAX_TIMERS, 'a timer id is 0 to 7');
    return node * MAX_TIMERS + timer;
  }

  function finished(): boolean {
    return now >= MAX_RUN_MICROS || events >= MAX_EVENTS;
  }

  return {
    now() {
      return now;
    },
    events() {
      return events;
    },
    finished,
    step() {
      if (finished()) {
        return undefined;
      }
      for (let look = 0; look < MAX_LOOKS; look += 1) {
        const next = queue.nextTime();
        if (next === undefined) {
          return undefined;
        }
        if (next >= MAX_RUN_MICROS) {
          now = micros(MAX_RUN_MICROS);
          return undefined;
        }
        const entry = queue.pop();
        assert(entry !== undefined, 'a queue with a next time has an entry');
        const { time: at, item } = entry;
        switch (item.kind) {
          case 'delivery': {
            now = at;
            events += 1;
            print.add(1);
            print.add(at);
            print.add(item.from);
            print.add(item.to);
            print.add(digest(item.message));
            return { kind: 'delivered', at, from: item.from, to: item.to, message: item.message };
          }
          case 'timer': {
            const index = slotIndex(item.node, item.timer);
            if (timerSlots[index]?.ticket !== item.ticket) {
              continue;
            }
            timerSlots[index] = undefined;
            now = at;
            events += 1;
            print.add(3);
            print.add(at);
            print.add(item.node);
            print.add(item.timer);
            return { kind: 'timer', at, node: item.node, timer: item.timer };
          }
          default:
            return unreachable(item);
        }
      }
      assert(false, 'more stale entries than the queue can hold');
    },
    send(from, to, message) {
      const delays = network.transit(from, to);
      const delivery: Pending<M> = { kind: 'delivery', from, to, message };
      const arrivals: Micros[] = [];
      for (const delay of delays) {
        const arrival = micros(now + delay);
        queue.push(arrival, delivery);
        arrivals.push(arrival);
      }
      return arrivals;
    },
    setTimer(node, timer, after) {
      const index = slotIndex(node, timer);
      assert(after >= 1 && after <= MAX_TIMER_MICROS, 'a timer length is 1 microsecond to 60 s');
      const ticket = nextTicket;
      nextTicket += 1;
      timerSlots[index] = { ticket, dueLocal: micros(clocks.local(node, now) + after) };
      queue.push(micros(now + clocks.trueDelay(node, after)), {
        kind: 'timer',
        node,
        timer,
        ticket,
      });
    },
    cancelTimer(node, timer) {
      timerSlots[slotIndex(node, timer)] = undefined;
    },
    clock(node) {
      return clocks.local(node, now);
    },
    up(node) {
      assert(node < nodes, 'no such node');
      return true;
    },
    write(node, state) {
      disks.write(node, state);
    },
    sync(node) {
      disks.sync(node);
    },
    read(node) {
      return disks.read(node);
    },
    random(stream) {
      return stream === 'timers' ? timerDraws : clientDraws;
    },
    fingerprint() {
      return print.value();
    },
  };
}
