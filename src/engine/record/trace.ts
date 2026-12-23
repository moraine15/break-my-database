import type { Fault } from '../kernel/faults.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import type { InvariantName } from '../check/invariants.ts';
import type { Op, Result } from '../kv/store.ts';
import type { Message } from '../raft/messages.ts';
import type { Role, Term } from '../raft/types.ts';

/**
 * `id` numbers the messages of a run from 1 in the order they were sent; both copies of a doubled
 * message share it.
 */
export type TraceEvent =
  | {
      readonly kind: 'sent';
      readonly at: Micros;
      readonly id: number;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: Message;
      readonly arrivals: readonly Micros[];
    }
  | {
      readonly kind: 'dropped';
      readonly at: Micros;
      readonly id: number;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: Message;
      readonly why: 'link-cut' | 'chaos';
    }
  | {
      readonly kind: 'delivered';
      readonly at: Micros;
      readonly id: number;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: Message;
    }
  | {
      readonly kind: 'lost';
      readonly at: Micros;
      readonly id: number;
      readonly from: NodeId;
      readonly to: NodeId;
      readonly message: Message;
      readonly why: 'link-cut' | 'server-down';
      /** It had been held at a paused server: see the kernel's `lost` occurrence. */
      readonly held: boolean;
    }
  | {
      readonly kind: 'role';
      readonly at: Micros;
      readonly node: NodeId;
      readonly role: Role;
      readonly term: Term;
    }
  | {
      readonly kind: 'fault';
      readonly at: Micros;
      readonly fault: Fault;
      readonly applied: boolean;
    }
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
    }
  | {
      readonly kind: 'violation';
      readonly at: Micros;
      readonly invariant: InvariantName;
      readonly detail: string;
    };

/**
 * The events array as it was and how many of its events counted then. Whatever is added after the
 * snapshot only appends past `length`, and a restore carries on from a copy, so a snapshot stays
 * valid for as many restores as wanted.
 */
export interface TraceSnapshot {
  readonly events: readonly TraceEvent[];
  readonly length: number;
}

/** The record of a run, which the screen draws from. */
export interface Trace {
  add(event: TraceEvent): void;
  /** Everything so far, oldest first. It only grows, except through `restore`. */
  events(): readonly TraceEvent[];
  snapshot(): TraceSnapshot;
  restore(snapshot: TraceSnapshot): void;
}

// An event of the run adds a handful of entries at most (its own, and one per message it caused),
// and a run has 60,000 events, so the trace stays within a few hundred thousand entries.
export function createTrace(): Trace {
  let events: TraceEvent[] = [];

  return {
    add(event) {
      events.push(event);
    },
    events: () => events,
    snapshot: () => ({ events, length: events.length }),
    restore(snapshot) {
      events = snapshot.events.slice(0, snapshot.length);
    },
  };
}
