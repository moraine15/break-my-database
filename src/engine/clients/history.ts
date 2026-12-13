import { assert } from '../assert.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import { MAX_NODES } from '../kernel/units.ts';
import type { Op, Result } from '../kv/store.ts';

export type HistoryEvent =
  | {
      readonly kind: 'invoked';
      readonly at: Micros;
      readonly client: NodeId;
      readonly number: number;
      readonly op: Op;
    }
  | {
      readonly kind: 'completed';
      readonly at: Micros;
      readonly client: NodeId;
      readonly number: number;
      readonly result: Result;
    };

/** One operation as the checker will read it. Without a result it may or may not have happened. */
export interface Operation {
  readonly client: NodeId;
  readonly number: number;
  readonly op: Op;
  readonly invokedAt: Micros;
  readonly completedAt: Micros | null;
  readonly result: Result | null;
}

/**
 * The events array as it was and how many of its events counted then, with the request number
 * each client was waiting on. Whatever is recorded after the snapshot only appends past `length`,
 * and a restore carries on from a copy, so a snapshot stays valid for as many restores as wanted.
 */
export interface HistorySnapshot {
  readonly events: readonly HistoryEvent[];
  readonly length: number;
  readonly open: readonly (number | null)[];
}

/** Every invocation and every result of a run, in the order they happened. */
export interface History {
  /** Throws 'a client has one invocation at a time' while that client's last one is still open. */
  invoked(at: Micros, client: NodeId, number: number, op: Op): void;
  /** Throws 'no such invocation' unless that client's invocation with that number is still open. */
  completed(at: Micros, client: NodeId, number: number, result: Result): void;
  /** The list as it stands now; it grows as the run goes on, so copy it to keep it. */
  events(): readonly HistoryEvent[];
  /** In the order they were invoked. */
  operations(): readonly Operation[];
  snapshot(): HistorySnapshot;
  restore(snapshot: HistorySnapshot): void;
}

// A run records at most one invocation per event of the run, and a result takes an event of its
// own too, so the history never holds more than the run's 60,000 events.
export function createHistory(): History {
  let events: HistoryEvent[] = [];
  // The number of the request each client is waiting on, by node id. A client has one at a time.
  let open: (number | null)[] = Array.from({ length: MAX_NODES }, () => null);

  return {
    invoked(at, client, number, op) {
      assert(open[client] === null, 'a client has one invocation at a time');
      events.push({ kind: 'invoked', at, client, number, op });
      open[client] = number;
    },
    completed(at, client, number, result) {
      assert(open[client] === number, 'no such invocation');
      events.push({ kind: 'completed', at, client, number, result });
      open[client] = null;
    },
    events: () => events,
    operations() {
      const operations: Operation[] = [];
      // Where in `operations` each client's open invocation is, by node id.
      const position: (number | undefined)[] = [];
      for (const event of events) {
        if (event.kind === 'invoked') {
          position[event.client] = operations.length;
          operations.push({
            client: event.client,
            number: event.number,
            op: event.op,
            invokedAt: event.at,
            completedAt: null,
            result: null,
          });
        } else {
          const place = position[event.client];
          const invoked = place === undefined ? undefined : operations[place];
          assert(place !== undefined && invoked !== undefined, 'a result follows its invocation');
          operations[place] = { ...invoked, completedAt: event.at, result: event.result };
        }
      }
      return operations;
    },
    snapshot: () => ({ events, length: events.length, open: open.slice() }),
    restore(snapshot) {
      events = snapshot.events.slice(0, snapshot.length);
      open = snapshot.open.slice();
    },
  };
}
