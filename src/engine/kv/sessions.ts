import { MAX_NODES } from '../kernel/units.ts';
import type { NodeId } from '../kernel/units.ts';
import { applyOp, emptyStore } from './store.ts';
import type { Op, Result, Store } from './store.ts';

/** The last request of one client that was applied, and what it answered. */
export interface Session {
  readonly number: number;
  readonly result: Result;
}

/** The state machine every server builds from its log: the store, and one session per client. */
export interface Machine {
  readonly store: Store;
  readonly sessions: readonly (Session | undefined)[]; // by the client's node id, MAX_NODES long
}

export function blankMachine(): Machine {
  return { store: emptyStore(), sessions: Array.from({ length: MAX_NODES }, () => undefined) };
}

/**
 * Applies one client request, once. The same request again changes nothing and gives the first
 * answer. A request older than the client's last gives no answer: the client had it long ago.
 *
 * A retry can reach the log twice, so the state machine must not apply it twice (Raft paper,
 * section 8): a client numbers its requests and the machine remembers the last one it applied.
 * One session per client is enough because a client sends request k + 1 only after it has the
 * answer to k, so no older request of that client is still wanted.
 *
 * `once` false is the planted bug "apply-twice": the machine does not look at the session, so a
 * request it has applied before is applied again.
 */
export function applyRequest(
  machine: Machine,
  client: NodeId,
  number: number,
  op: Op,
  once = true,
): { readonly machine: Machine; readonly result: Result | undefined } {
  const last = machine.sessions[client];
  if (once && last !== undefined && number <= last.number) {
    return { machine, result: number === last.number ? last.result : undefined };
  }
  const applied = applyOp(machine.store, op);
  const sessions = machine.sessions.slice();
  sessions[client] = { number, result: applied.result };
  return { machine: { store: applied.store, sessions }, result: applied.result };
}
