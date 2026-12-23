import { assert, unreachable } from '../assert.ts';
import type { Draws } from '../kernel/sim.ts';
import { nodeId } from '../kernel/units.ts';
import type { NodeId } from '../kernel/units.ts';
import { KEYS } from '../kv/store.ts';
import type { Key, Op, Result } from '../kv/store.ts';
import type { ClientRequest, Reply } from '../raft/messages.ts';

export const THINK_MIN = 20_000; // between an answer and the next request
export const THINK_MAX = 100_000;
export const REQUEST_TIMEOUT = 200_000; // then the same request goes to the next server
export const BACKOFF = 20_000; // after a server said it does not lead and named nobody

/**
 * One simulated client: a value, like a Raft server. It has one request in flight at a time, so
 * a server that applies a client's requests once needs no more than the last one (see sessions).
 */
export interface Client {
  readonly id: NodeId;
  readonly servers: number;
  /** Of the request it is on, or of its last; 0 before the first. */
  readonly number: number;
  readonly waiting: { readonly op: Op; readonly target: NodeId } | null;
  /** The server that answered last. */
  readonly guess: NodeId | null;
  /** The last value this client knows each key had. */
  readonly seen: Readonly<Record<Key, number | null>>;
}

export type ClientInput =
  | { readonly kind: 'timer' }
  | { readonly kind: 'reply'; readonly from: NodeId; readonly reply: Reply };

export type ClientEffect =
  | { readonly kind: 'send'; readonly to: NodeId; readonly request: ClientRequest }
  | { readonly kind: 'set-timer'; readonly wait: 'think' | 'timeout' | 'backoff' } // a client has one timer
  | { readonly kind: 'invoked'; readonly number: number; readonly op: Op }
  | { readonly kind: 'completed'; readonly number: number; readonly result: Result };

export interface ClientStepped {
  readonly client: Client;
  readonly effects: readonly ClientEffect[];
}

export function startClient(id: NodeId, servers: number): ClientStepped {
  assert(Number.isInteger(servers) && servers >= 1, 'a cluster has at least one server');
  return {
    client: {
      id,
      servers,
      number: 0,
      waiting: null,
      guess: null,
      seen: { x: null, y: null, z: null },
    },
    effects: [{ kind: 'set-timer', wait: 'think' }],
  };
}

/**
 * `draws` is the run's `clients` stream: a new request draws its kind, its key and, with no guess,
 * its server.
 */
export function stepClient(client: Client, input: ClientInput, draws: Draws): ClientStepped {
  switch (input.kind) {
    case 'timer':
      return client.waiting === null ? invoke(client, draws) : resend(client, client.waiting);
    case 'reply':
      return onReply(client, input.from, input.reply);
    default:
      return unreachable(input);
  }
}

/** It has thought: the next request, of a kind drawn in the proportions 5 reads, 3 writes, 2 swaps in 10. */
function invoke(client: Client, draws: Draws): ClientStepped {
  const number = client.number + 1;
  const kind = draws.below(10);
  const key = KEYS[draws.below(KEYS.length)];
  assert(key !== undefined, 'a drawn key is one of the keys');
  // Unique in a run without any shared counter: the number and the client tell each value apart.
  const value = number * 16 + client.id;
  const expected = client.seen[key];
  const op: Op =
    kind < 5
      ? { kind: 'read', key }
      : kind < 8 || expected === null
        ? { kind: 'write', key, value }
        : { kind: 'cas', key, from: expected, to: value };
  // Drawn last, and only when there is no server that answered before.
  const target = client.guess ?? nodeId(draws.below(client.servers));
  return {
    client: { ...client, number, waiting: { op, target } },
    effects: [
      { kind: 'invoked', number, op },
      send(target, number, op),
      { kind: 'set-timer', wait: 'timeout' },
    ],
  };
}

/** Nobody answered in time, or the backoff is over: the same request, to the next server. */
function resend(
  client: Client,
  waiting: { readonly op: Op; readonly target: NodeId },
): ClientStepped {
  const target = nodeId((waiting.target + 1) % client.servers);
  return {
    client: { ...client, waiting: { op: waiting.op, target }, guess: null },
    effects: [send(target, client.number, waiting.op), { kind: 'set-timer', wait: 'timeout' }],
  };
}

function onReply(client: Client, from: NodeId, reply: Reply): ClientStepped {
  const waiting = client.waiting;
  if (waiting === null || reply.number !== client.number) {
    return { client, effects: [] };
  }
  switch (reply.kind) {
    case 'result':
      return {
        client: {
          ...client,
          waiting: null,
          guess: from,
          seen: learn(client.seen, waiting.op, reply.result),
        },
        effects: [
          { kind: 'completed', number: reply.number, result: reply.result },
          { kind: 'set-timer', wait: 'think' },
        ],
      };
    case 'not-leader': {
      // Only the server it asked may redirect it: an old answer from an earlier target is stale.
      if (from !== waiting.target) {
        return { client, effects: [] };
      }
      if (reply.leader === null || reply.leader === from) {
        return { client, effects: [{ kind: 'set-timer', wait: 'backoff' }] };
      }
      return {
        client: { ...client, waiting: { op: waiting.op, target: reply.leader } },
        effects: [
          send(reply.leader, client.number, waiting.op),
          { kind: 'set-timer', wait: 'timeout' },
        ],
      };
    }
    default:
      return unreachable(reply);
  }
}

function send(to: NodeId, number: number, op: Op): ClientEffect {
  return { kind: 'send', to, request: { kind: 'request', number, op } };
}

/** What an answer tells the client about the key it asked of. A refused swap tells it nothing. */
function learn(
  seen: Readonly<Record<Key, number | null>>,
  op: Op,
  result: Result,
): Readonly<Record<Key, number | null>> {
  switch (op.kind) {
    case 'read':
      assert(result.kind === 'read', 'a read is answered with a read');
      return { ...seen, [op.key]: result.value };
    case 'write':
      assert(result.kind === 'written', 'a write is answered with written');
      return { ...seen, [op.key]: op.value };
    case 'cas':
      assert(result.kind === 'cas', 'a swap is answered with a swap');
      return result.swapped ? { ...seen, [op.key]: op.to } : seen;
    default:
      return unreachable(op);
  }
}
