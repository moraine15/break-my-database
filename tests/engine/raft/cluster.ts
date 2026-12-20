import { micros } from '../../../src/engine/kernel/units.ts';
import type { Micros, NodeId } from '../../../src/engine/kernel/units.ts';
import type { Op } from '../../../src/engine/kv/store.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { append, emptyLog } from '../../../src/engine/raft/log.ts';
import type { PeerMessage } from '../../../src/engine/raft/messages.ts';
import { blankSaved, boot, step } from '../../../src/engine/raft/step.ts';
import { term } from '../../../src/engine/raft/types.ts';
import type {
  Effect,
  Entry,
  Input,
  Saved,
  Server,
  Stepped,
  TimerName,
} from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';

export interface Wire {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly message: PeerMessage;
}

export type Reply = Extract<Effect, { kind: 'answer' | 'redirect' }> & { readonly from: NodeId };

export interface Cluster {
  server(node: NodeId): Server;
  up(node: NodeId): boolean;
  saved(node: NodeId): Saved; // the last `save` of the node, or blank: what its disk reads back
  safe(node: NodeId): Saved; // the last safe `save` of the node, or blank: what a crash leaves
  timers(node: NodeId): ReadonlySet<TimerName>; // set and not cancelled or fired
  readonly wires: Wire[]; // sent and not yet delivered, oldest first
  readonly replies: Reply[];
  timeout(node: NodeId, timer: TimerName): void; // the timer fires
  deliver(position?: number): void; // hands over wires[position] (default the oldest)
  drop(position?: number): void;
  settle(): void; // delivers oldest first until no wire is left; 10,000 at most
  request(node: NodeId, client: NodeId, number: number, op: Op): void;
  crash(node: NodeId): void; // the server is gone, and its disk is back to safe(node); wires to it are dropped as they come up
  restart(node: NodeId): void; // boot from saved(node), which a crash made safe(node)
  /** The effects of the last step, for tests that look at them directly. */
  last(): readonly Effect[];
  /** What the node's own clock reads from now on, given to every step it takes; 0 until set. */
  setClock(node: NodeId, reading: number): void;
}

const MAX_SETTLE = 10_000;

/**
 * Every server booted from a blank disk, each with `bug` (none unless named), restarts included.
 * `watch`, when given, sees the effects of every step the cluster takes and the server that took
 * it, once they are carried out, for a test that checks something of them all.
 */
export function createCluster(
  servers: number,
  watch?: (effects: readonly Effect[], node: NodeId) => void,
  bug: PlantedBug | null = null,
): Cluster {
  const running: (Server | undefined)[] = [];
  const disks: Saved[] = [];
  const safeDisks: Saved[] = [];
  const timerSets: Set<TimerName>[] = [];
  const wires: Wire[] = [];
  const replies: Reply[] = [];
  const clocks: Micros[] = [];
  let lastEffects: readonly Effect[] = [];

  function slot<T>(list: readonly T[], node: NodeId): T {
    const found = list[node];
    if (found === undefined) {
      throw new Error(`no server ${String(node)} in this cluster`);
    }
    return found;
  }

  function carryOut(node: NodeId, stepped: Stepped): void {
    running[node] = stepped.server;
    lastEffects = stepped.effects;
    const timers = slot(timerSets, node);
    for (const effect of stepped.effects) {
      switch (effect.kind) {
        case 'save':
          disks[node] = effect.saved;
          if (effect.safe) {
            safeDisks[node] = effect.saved;
          }
          break;
        case 'send':
          wires.push({ from: node, to: effect.to, message: effect.message });
          break;
        case 'set-timer':
          timers.add(effect.timer);
          break;
        case 'cancel-timer':
          timers.delete(effect.timer);
          break;
        case 'answer':
        case 'redirect':
          replies.push({ ...effect, from: node });
          break;
      }
    }
    watch?.(stepped.effects, node);
  }

  function server(node: NodeId): Server {
    const found = running[node];
    if (found === undefined) {
      throw new Error(`server ${String(node)} is down`);
    }
    return found;
  }

  function stepNode(node: NodeId, input: Input): void {
    carryOut(node, step(server(node), input, slot(clocks, node)));
  }

  function take(position: number): Wire {
    const [wire] = wires.splice(position, 1);
    if (wire === undefined) {
      throw new Error(`no wire at ${String(position)}`);
    }
    return wire;
  }

  function deliver(position = 0): void {
    const wire = take(position);
    if (running[wire.to] !== undefined) {
      stepNode(wire.to, { kind: 'message', from: wire.from, message: wire.message });
    }
  }

  for (let id = 0; id < servers; id += 1) {
    const blank = blankSaved();
    disks.push(blank);
    safeDisks.push(blank);
    timerSets.push(new Set());
    clocks.push(micros(0));
    running.push(undefined);
    carryOut(n(id), boot(n(id), servers, blank, bug, slot(clocks, n(id))));
  }

  return {
    server,
    up: (node) => running[node] !== undefined,
    saved: (node) => slot(disks, node),
    safe: (node) => slot(safeDisks, node),
    timers: (node) => slot(timerSets, node),
    wires,
    replies,
    timeout(node, timer) {
      slot(timerSets, node).delete(timer);
      stepNode(node, { kind: 'timer', timer });
    },
    deliver,
    drop(position = 0) {
      take(position);
    },
    settle() {
      for (let done = 0; wires.length > 0; done += 1) {
        if (done === MAX_SETTLE) {
          throw new Error('the cluster did not settle in 10,000 deliveries');
        }
        deliver();
      }
    },
    request(node, client, number, op) {
      stepNode(node, { kind: 'request', from: client, request: { kind: 'request', number, op } });
    },
    crash(node) {
      server(node);
      running[node] = undefined;
      disks[node] = slot(safeDisks, node);
      slot(timerSets, node).clear();
    },
    restart(node) {
      if (running[node] !== undefined) {
        throw new Error(`server ${String(node)} is running`);
      }
      carryOut(node, boot(node, servers, slot(disks, node), bug, slot(clocks, node)));
    },
    last: () => lastEffects,
    setClock(node, reading) {
      slot(clocks, node);
      clocks[node] = micros(reading);
    },
  };
}

/** Where the oldest wire from one server to another lies; fails the test if there is none. */
export function wireAt(cluster: Cluster, from: NodeId, to: NodeId): number {
  const position = cluster.wires.findIndex((wire) => wire.from === from && wire.to === to);
  if (position === -1) {
    throw new Error(`no wire from ${String(from)} to ${String(to)}`);
  }
  return position;
}

/** The server stands for election and everything it causes is delivered. */
export function lead(cluster: Cluster, node: NodeId): void {
  cluster.timeout(node, 'election');
  cluster.settle();
}

/** A no-op entry of term `of`. */
export function e(of: number): Entry {
  return { term: term(of), command: { kind: 'noop' } };
}

/** A disk in term `now`, with no vote, holding no-op entries of the given terms. */
export function diskOf(now: number, terms: readonly number[]): Saved {
  return { term: term(now), votedFor: null, log: terms.map(e).reduce(append, emptyLog()) };
}

/** The messages among the effects, in order. */
export function sends(effects: readonly Effect[]): Extract<Effect, { kind: 'send' }>[] {
  return effects.filter((effect) => effect.kind === 'send');
}
