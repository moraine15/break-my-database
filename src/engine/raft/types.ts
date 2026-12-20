import { assert } from '../assert.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import type { Machine } from '../kv/sessions.ts';
import type { Op, Result } from '../kv/store.ts';
import type { PlantedBug } from './bugs.ts';
import type { Log } from './log.ts';
import type { ClientRequest, PeerMessage } from './messages.ts';

export type Term = number & { readonly unit: 'term' };
/** A position in a log, counted from 1 as in the paper. 0 stands for "before the first entry". */
export type Index = number & { readonly unit: 'index' };

// With `micros()` and `nodeId()` in the kernel, these two are the only places a plain number
// becomes a unit.

export function term(value: number): Term {
  assert(Number.isSafeInteger(value) && value >= 0, 'a term is a whole number from 0');
  return value as Term;
}

export function index(value: number): Index {
  assert(Number.isSafeInteger(value) && value >= 0, 'a log position is a whole number from 0');
  return value as Index;
}

export type Command =
  | { readonly kind: 'noop' }
  | { readonly kind: 'request'; readonly client: NodeId; readonly number: number; readonly op: Op };

export interface Entry {
  readonly term: Term;
  readonly command: Command;
}

/** What a server keeps on disk (Figure 2, "persistent state"). */
export interface Saved {
  readonly term: Term;
  readonly votedFor: NodeId | null;
  readonly log: Log;
}

export type Role = 'follower' | 'candidate' | 'leader';
export type TimerName = 'election' | 'heartbeat';

/** One server, whole: a value that never changes. */
export interface Server {
  readonly id: NodeId;
  readonly servers: number; // the size of the cluster; its ids are 0 to servers - 1
  readonly role: Role;
  readonly term: Term;
  readonly votedFor: NodeId | null;
  readonly log: Log;
  readonly commitIndex: Index; // also the last position applied: entries are applied as they commit
  readonly machine: Machine;
  readonly leader: NodeId | null; // who this server believes leads its term
  readonly votes: number; // as a candidate: one bit per server that granted its vote
  readonly nextIndex: readonly Index[]; // as a leader, per server; empty otherwise
  readonly matchIndex: readonly Index[]; // as a leader, per server; empty otherwise
  readonly bug: PlantedBug | null; // the mistake this server makes on purpose; null for none
  // What the lease of the planted bug "trust-the-clock" needs; 0 or empty without it.
  readonly promisedUntil: Micros; // as a follower: no vote for another candidate before this, on its own clock
  readonly stamps: readonly Micros[]; // as a leader, per server: the newest stamp it has echoed
  readonly leaseUntil: Micros; // as a leader: it may answer reads from its store before this, on its own clock
}

export type Input =
  | { readonly kind: 'timer'; readonly timer: TimerName }
  | { readonly kind: 'message'; readonly from: NodeId; readonly message: PeerMessage }
  | { readonly kind: 'request'; readonly from: NodeId; readonly request: ClientRequest };

export type Effect =
  /**
   * Write it before anything after it in the list; `safe`: and make it safe from a crash (and
   * everything written before it). Only a planted bug ever asks for a save that is not safe.
   */
  | { readonly kind: 'save'; readonly saved: Saved; readonly safe: boolean }
  | { readonly kind: 'send'; readonly to: NodeId; readonly message: PeerMessage }
  | { readonly kind: 'set-timer'; readonly timer: TimerName } // the run decides how long
  | { readonly kind: 'cancel-timer'; readonly timer: TimerName }
  | {
      readonly kind: 'answer';
      readonly client: NodeId;
      readonly number: number;
      readonly result: Result;
      /** The entry the answer is for; null for an answer given without one (only a planted bug). */
      readonly index: Index | null;
    }
  | {
      readonly kind: 'redirect';
      readonly client: NodeId;
      readonly number: number;
      readonly leader: NodeId | null;
    };

export interface Stepped {
  readonly server: Server;
  readonly effects: readonly Effect[];
}
