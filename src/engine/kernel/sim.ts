import { assert, unreachable } from '../assert.ts';
import { createClocks, EXACT_RATE } from './clock.ts';
import type { ClocksSnapshot } from './clock.ts';
import { createDisks } from './disk.ts';
import type { DisksSnapshot } from './disk.ts';
import { checkFault, checkInterventions, faultWords, MAX_INTERVENTIONS } from './faults.ts';
import type { Fault, FaultProblem, Intervention } from './faults.ts';
import { createFingerprint } from './fingerprint.ts';
import { createNetwork } from './network.ts';
import type { NetworkSnapshot } from './network.ts';
import { createQueue, MAX_PENDING } from './queue.ts';
import type { QueueSnapshot } from './queue.ts';
import { createRng } from './rng.ts';
import type { Rng, RngState, Seed } from './rng.ts';
import { MAX_NODES, micros, nodeId } from './units.ts';
import type { Micros, NodeId } from './units.ts';

export const MAX_RUN_MICROS = 120_000_000;
export const MAX_EVENTS = 60_000;
/** Timer ids are 0 to 7, per node. */
export const MAX_TIMERS = 8;
export const MAX_TIMER_MICROS = 60_000_000;
export { MAX_INTERVENTIONS };

/** A stream the layer above can draw from, but not save or restore: the sim does that. */
export type Draws = Pick<Rng, 'uint32' | 'below' | 'between' | 'chance'>;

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
  /** Already checked with checkInterventions. */
  readonly interventions: readonly Intervention[];
}

export type InjectResult =
  | { readonly ok: true; readonly at: Micros }
  | {
      readonly ok: false;
      readonly reason: FaultProblem | 'the run is over' | 'too many faults';
    };

/** What became of a message handed to `send`. */
export type SendResult =
  | {
      readonly kind: 'sent';
      /** One arrival time for each copy on the wire. */
      readonly arrivals: readonly Micros[];
    }
  | { readonly kind: 'dropped'; readonly why: 'link-cut' | 'chaos' };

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
      /**
       * It had reached a paused server and was held there, so it is lost at the end of the pause,
       * which can be long after the crash that lost it. Only a crash loses a held message.
       */
      readonly held: boolean;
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
  /** When each copy will arrive, or why the message was not sent. */
  send(from: NodeId, to: NodeId, message: M): SendResult;
  /**
   * `after` is time on the node's own clock. Setting a timer that is already set replaces it.
   * A timer that is replaced or cancelled keeps its place in the queue until its old due time, so
   * a layer that keeps resetting a long timer fills the queue.
   */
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
  random(stream: 'timers' | 'clients'): Draws;
  fingerprint(): number;
  /**
   * For a fault from outside. It takes effect at now + 1, ahead of every other event at that
   * instant. Never throws.
   */
  inject(fault: Fault): InjectResult;
  /**
   * Every fault of this run with its time, the ones it was created with and the injected ones, in
   * the order they take effect.
   */
  interventions(): readonly Intervention[];
  /** Everything the sim holds, as a value that later steps do not change. */
  snapshot(): SimSnapshot<M, S>;
  /** Puts the sim back to a snapshot it made itself. Faults injected after the snapshot are gone. */
  restore(snapshot: SimSnapshot<M, S>): void;
}

/**
 * What waits in the queue. A timer carries the ticket it was set with, so a stale one is known.
 * A delivery that reached a paused server is held: it has arrived, so a cut no longer loses it, and
 * `life` says which life of the server it reached, so a crash in between still does.
 */
type Pending<M> =
  | {
      readonly kind: 'delivery';
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: M;
      readonly held: boolean;
      readonly life: number;
    }
  | {
      readonly kind: 'timer';
      readonly node: NodeId;
      readonly timer: number;
      readonly ticket: number;
    }
  | { readonly kind: 'fault'; readonly fault: Fault };

/** A set timer: the ticket of its live queue entry, and the reading of the node's clock it is due at. */
interface TimerSlot {
  readonly ticket: number;
  readonly dueLocal: Micros;
}

/**
 * Everything a sim holds. Queue items, saved disk states and faults never change, so it shares
 * them; every array is its own copy.
 */
export interface SimSnapshot<M, S> {
  readonly now: Micros;
  readonly events: number;
  readonly nextTicket: number;
  readonly queue: QueueSnapshot<Pending<M>>;
  readonly draws: {
    readonly network: RngState;
    readonly chaos: RngState;
    readonly timers: RngState;
    readonly clients: RngState;
  };
  readonly clocks: ClocksSnapshot;
  readonly disks: DisksSnapshot<S>;
  readonly network: NetworkSnapshot;
  readonly fingerprint: number;
  readonly timerSlots: readonly (TimerSlot | undefined)[];
  readonly up: readonly boolean[];
  readonly pausedUntil: readonly number[];
  readonly lives: readonly number[];
  readonly interventions: readonly Intervention[];
}

// Replacing, cancelling or re-timing a timer leaves its old queue entry where it is: only the slot
// changes. In one step each queue entry is either dropped as stale or held for a paused server, once
// (it is held until the pause's end, and no pause changes within a step), and the queue holds
// MAX_PENDING of them at most (a fault is never dropped or held), so one step looks at no more than
// that many before it finds an event. Twice is a safe margin.
const MAX_LOOKS = 2 * MAX_PENDING;

function drawsOnly(rng: Rng): Draws {
  return {
    uint32: () => rng.uint32(),
    below: (bound) => rng.below(bound),
    between: (low, high) => rng.between(low, high),
    chance: (numerator, denominator) => rng.chance(numerator, denominator),
  };
}

/** A copy that shares nothing with the caller's, so a later change to theirs cannot reach it. */
function copyFault(fault: Fault): Fault {
  return fault.kind === 'partition'
    ? { kind: 'partition', side: fault.side.slice() }
    : { ...fault };
}

export function createSim<M, S>(config: SimConfig<M, S>): Sim<M, S> {
  const { seed, servers, clients, chaos, blankDisk, digest } = config;
  assert(Number.isInteger(servers) && servers >= 1, 'a run has 1 or more servers');
  assert(Number.isInteger(clients) && clients >= 0, 'a run has a whole number of clients');
  const nodes = servers + clients;
  assert(nodes <= MAX_NODES, 'a run has 16 nodes at most');
  const known = checkInterventions(config.interventions, servers);
  if (!known.ok) {
    assert(false, `the faults of a run were not checked: ${known.reason}`);
  }

  const queue = createQueue<Pending<M>>();
  // All four streams are held here, so the whole run can be saved and put back.
  const delayDraws = createRng(seed, 'network');
  const chaosDraws = createRng(seed, 'chaos');
  const timerDraws = createRng(seed, 'timers');
  const clientDraws = createRng(seed, 'clients');
  const timerDrawsAbove = drawsOnly(timerDraws);
  const clientDrawsAbove = drawsOnly(clientDraws);
  const network = createNetwork({ servers, clients, chaos, delayDraws, chaosDraws });
  const clocks = createClocks(nodes);
  const disks = createDisks(nodes, blankDisk);
  // Each event adds a tag first: 1 delivered, 2 lost, 3 timer, 4 fault. These numbers are part of
  // every recorded run: changing one breaks every run link made before.
  const print = createFingerprint();

  let now = micros(0);
  let events = 0;
  // Tickets start at 1 and only count up, so no two settings of a timer share one.
  let nextTicket = 1;
  // One slot per timer id per node: node * MAX_TIMERS + timer.
  let timerSlots: (TimerSlot | undefined)[] = Array.from(
    { length: nodes * MAX_TIMERS },
    () => undefined,
  );

  // Per node. Clients are never down and never paused, since every fault names a server.
  let up: boolean[] = Array.from({ length: nodes }, () => true);
  // The true time a pause ends, or 0. A node is paused while the time is before it.
  let pausedUntil: number[] = Array.from({ length: nodes }, () => 0);
  // How many times the node has crashed: a held delivery is lost if this moved on.
  let lives: number[] = Array.from({ length: nodes }, () => 0);
  let interventions: Intervention[] = [];

  function slotIndex(node: NodeId, timer: number): number {
    assert(node < nodes, 'no such node');
    assert(Number.isInteger(timer) && timer >= 0 && timer < MAX_TIMERS, 'a timer id is 0 to 7');
    return node * MAX_TIMERS + timer;
  }

  function isUp(node: NodeId): boolean {
    assert(node < nodes, 'no such node');
    return up[node] === true;
  }

  function paused(node: NodeId, at: Micros): boolean {
    return at < (pausedUntil[node] ?? 0);
  }

  function lifeOf(node: NodeId): number {
    return lives[node] ?? 0;
  }

  function takeTicket(): number {
    const ticket = nextTicket;
    nextTicket += 1;
    return ticket;
  }

  function finished(): boolean {
    return now >= MAX_RUN_MICROS || events >= MAX_EVENTS;
  }

  function lose(
    at: Micros,
    from: NodeId,
    to: NodeId,
    message: M,
    why: 'link-cut' | 'server-down',
    held: boolean,
  ): Occurrence<M> {
    now = at;
    events += 1;
    print.add(2);
    print.add(at);
    print.add(from);
    print.add(to);
    print.add(digest(message));
    // Whether it was held is not added: it follows from the events before it.
    print.add(why === 'link-cut' ? 0 : 1);
    return { kind: 'lost', at, from, to, message, why, held };
  }

  // The new rate holds from now on. Each pending timer gets a new entry for the same reading of the
  // node's clock, and its old entry goes stale. A timer already due, being held, is due at once.
  // A clock already at the rate is left alone, so faults from outside cannot fill the queue: a
  // clock leaves EXACT_RATE only by a clock-rate fault, so each heal-all re-timing is paid for by
  // one earlier clock-rate fault. With 256 faults a run, at most 2 x 256 re-timings of 8 timers
  // each leave 4,096 stale entries, a quarter of MAX_PENDING.
  function setClockRate(node: NodeId, partsPerMillion: number): void {
    if (clocks.rate(node) === partsPerMillion) {
      return;
    }
    clocks.setRate(node, now, partsPerMillion);
    const reading = clocks.local(node, now);
    for (let timer = 0; timer < MAX_TIMERS; timer += 1) {
      const index = node * MAX_TIMERS + timer;
      const slot = timerSlots[index];
      if (slot !== undefined) {
        const ticket = takeTicket();
        timerSlots[index] = { ticket, dueLocal: slot.dueLocal };
        const left = micros(slot.dueLocal > reading ? slot.dueLocal - reading : 0);
        queue.push(micros(now + clocks.trueDelay(node, left)), {
          kind: 'timer',
          node,
          timer,
          ticket,
        });
      }
    }
  }

  /**
   * Changes the run as the fault says, at `now`. True, applied, when the fault fits the state of
   * the server it names: a crash or a pause needs the server up, a restart needs it down. Every
   * other fault fits any state and is applied even when it changes nothing, such as heal-all on a
   * whole network or a clock set to the rate it already has.
   */
  function apply(fault: Fault): boolean {
    switch (fault.kind) {
      case 'cut-link':
        network.cut(fault.a, fault.b);
        return true;
      case 'isolate':
        network.isolate(fault.node);
        return true;
      case 'partition':
        network.partition(fault.side);
        return true;
      case 'slow-link':
        network.slow(fault.a, fault.b, fault.extraMicros);
        return true;
      case 'heal-all':
        network.heal();
        for (let server = 0; server < servers; server += 1) {
          setClockRate(nodeId(server), EXACT_RATE);
        }
        return true;
      case 'clock-rate':
        setClockRate(fault.node, fault.partsPerMillion);
        return true;
      case 'crash': {
        const { node } = fault;
        if (!isUp(node)) {
          return false;
        }
        up[node] = false;
        pausedUntil[node] = 0;
        lives[node] = lifeOf(node) + 1;
        for (let timer = 0; timer < MAX_TIMERS; timer += 1) {
          timerSlots[node * MAX_TIMERS + timer] = undefined;
        }
        disks.crash(node);
        return true;
      }
      case 'restart':
        if (isUp(fault.node)) {
          return false;
        }
        up[fault.node] = true;
        return true;
      case 'pause': {
        const { node, forMicros } = fault;
        if (!isUp(node)) {
          return false;
        }
        const end = now + forMicros;
        if (end > (pausedUntil[node] ?? 0)) {
          pausedUntil[node] = end;
        }
        return true;
      }
      default:
        return unreachable(fault);
    }
  }

  // A run's faults are known from the start in a replay. Each goes ahead of the other events of its
  // instant, exactly where a live inject put it (decision 0006). At most MAX_INTERVENTIONS turns.
  for (const { at, fault: given } of config.interventions) {
    const fault = copyFault(given);
    queue.pushAhead(at, { kind: 'fault', fault });
    interventions.push({ at, fault });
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
            const { from, to, message, held } = item;
            if (!isUp(to) || (held && item.life !== lifeOf(to))) {
              return lose(at, from, to, message, 'server-down', held);
            }
            if (!held && !network.connected(from, to)) {
              return lose(at, from, to, message, 'link-cut', false);
            }
            if (paused(to, at)) {
              // Holding is not an event, so the time stays where it was.
              queue.push(
                micros(pausedUntil[to] ?? 0),
                held ? item : { kind: 'delivery', from, to, message, held: true, life: lifeOf(to) },
              );
              continue;
            }
            now = at;
            events += 1;
            print.add(1);
            print.add(at);
            print.add(from);
            print.add(to);
            print.add(digest(message));
            return { kind: 'delivered', at, from, to, message };
          }
          case 'timer': {
            const index = slotIndex(item.node, item.timer);
            if (timerSlots[index]?.ticket !== item.ticket) {
              continue;
            }
            if (paused(item.node, at)) {
              queue.push(micros(pausedUntil[item.node] ?? 0), item);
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
          case 'fault': {
            const { fault } = item;
            now = at;
            const applied = apply(fault);
            events += 1;
            print.add(4);
            print.add(at);
            print.add(applied ? 1 : 0);
            for (const word of faultWords(fault)) {
              print.add(word);
            }
            return { kind: 'fault', at, fault, applied };
          }
          default:
            return unreachable(item);
        }
      }
      assert(false, 'more stale or held entries than the queue can hold');
    },
    send(from, to, message) {
      assert(isUp(from), 'a server that is down sends nothing');
      // Asked first, so the layer above can tell a cut link from chaos. A cut link draws nothing
      // in transit either, so asking changes no run.
      if (!network.connected(from, to)) {
        return { kind: 'dropped', why: 'link-cut' };
      }
      const delays = network.transit(from, to);
      if (delays.length === 0) {
        return { kind: 'dropped', why: 'chaos' };
      }
      const delivery: Pending<M> = { kind: 'delivery', from, to, message, held: false, life: 0 };
      const arrivals: Micros[] = [];
      for (const delay of delays) {
        const arrival = micros(now + delay);
        queue.push(arrival, delivery);
        arrivals.push(arrival);
      }
      return { kind: 'sent', arrivals };
    },
    setTimer(node, timer, after) {
      const index = slotIndex(node, timer);
      assert(isUp(node), 'a server that is down sets no timer');
      assert(after >= 1 && after <= MAX_TIMER_MICROS, 'a timer length is 1 microsecond to 60 s');
      const ticket = takeTicket();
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
    up: isUp,
    write(node, state) {
      assert(isUp(node), 'a server that is down writes nothing');
      disks.write(node, state);
    },
    sync(node) {
      assert(isUp(node), 'a server that is down syncs nothing');
      disks.sync(node);
    },
    read(node) {
      return disks.read(node);
    },
    random(stream) {
      return stream === 'timers' ? timerDrawsAbove : clientDrawsAbove;
    },
    fingerprint() {
      return print.value();
    },
    inject(fault) {
      const check = checkFault(fault, servers);
      if (!check.ok) {
        return check;
      }
      if (finished() || now + 1 >= MAX_RUN_MICROS) {
        return { ok: false, reason: 'the run is over' };
      }
      if (interventions.length >= MAX_INTERVENTIONS) {
        return { ok: false, reason: 'too many faults' };
      }
      // The next microsecond, ahead of its other events: none of them can have run yet, so a
      // replay that knows the fault from the start puts it in the same place (decision 0006).
      const at = micros(now + 1);
      const kept = copyFault(fault);
      queue.pushAhead(at, { kind: 'fault', fault: kept });
      // A fault the run was created with may land later than this one. It goes after every fault
      // of its own time or earlier: at one instant the faults known from the start were pushed
      // ahead first, so this is the order the queue runs them in. At most MAX_INTERVENTIONS turns.
      let place = interventions.length;
      while (place > 0 && (interventions[place - 1]?.at ?? 0) > at) {
        place -= 1;
      }
      interventions.splice(place, 0, { at, fault: kept });
      return { ok: true, at };
    },
    interventions() {
      return interventions.slice();
    },
    snapshot() {
      return {
        now,
        events,
        nextTicket,
        queue: queue.snapshot(),
        draws: {
          network: delayDraws.state(),
          chaos: chaosDraws.state(),
          timers: timerDraws.state(),
          clients: clientDraws.state(),
        },
        clocks: clocks.snapshot(),
        disks: disks.snapshot(),
        network: network.snapshot(),
        fingerprint: print.value(),
        timerSlots: timerSlots.slice(),
        up: up.slice(),
        pausedUntil: pausedUntil.slice(),
        lives: lives.slice(),
        interventions: interventions.slice(),
      };
    },
    restore(snapshot) {
      assert(
        snapshot.up.length === nodes && snapshot.timerSlots.length === nodes * MAX_TIMERS,
        'a snapshot comes from a sim of the same size',
      );
      now = snapshot.now;
      events = snapshot.events;
      nextTicket = snapshot.nextTicket;
      queue.restore(snapshot.queue);
      delayDraws.restore(snapshot.draws.network);
      chaosDraws.restore(snapshot.draws.chaos);
      timerDraws.restore(snapshot.draws.timers);
      clientDraws.restore(snapshot.draws.clients);
      clocks.restore(snapshot.clocks);
      disks.restore(snapshot.disks);
      network.restore(snapshot.network);
      print.restore(snapshot.fingerprint);
      timerSlots = snapshot.timerSlots.slice();
      up = snapshot.up.slice();
      pausedUntil = snapshot.pausedUntil.slice();
      lives = snapshot.lives.slice();
      interventions = snapshot.interventions.slice();
    },
  };
}
