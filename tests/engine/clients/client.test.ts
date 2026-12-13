import { describe, expect, it } from 'vitest';
import { startClient, stepClient } from '../../../src/engine/clients/client.ts';
import type {
  Client,
  ClientEffect,
  ClientInput,
  ClientStepped,
} from '../../../src/engine/clients/client.ts';
import type { Draws } from '../../../src/engine/kernel/sim.ts';
import type { NodeId } from '../../../src/engine/kernel/units.ts';
import type { Op, Result } from '../../../src/engine/kv/store.ts';
import type { Reply } from '../../../src/engine/raft/messages.ts';
import { n } from '../kernel/world.ts';

/** A stream that hands out the given values to `below`, in turn; the other draws fail the test. */
function draws(...values: readonly number[]): Draws {
  let next = 0;
  const fail = (): never => {
    throw new Error('the client drew something other than below');
  };
  return {
    uint32: fail,
    between: fail,
    chance: fail,
    below: (bound) => {
      const value = values[next];
      next += 1;
      if (value === undefined || value >= bound) {
        throw new Error(`draw ${String(next - 1)} is missing or not below ${String(bound)}`);
      }
      return value;
    },
  };
}

const id = n(5);
const timer: ClientInput = { kind: 'timer' };
const result = (number: number, value: Result, from: NodeId): ClientInput => ({
  kind: 'reply',
  from,
  reply: { kind: 'result', number, result: value },
});
const notLeader = (number: number, leader: NodeId | null, from: NodeId): ClientInput => ({
  kind: 'reply',
  from,
  reply: { kind: 'not-leader', number, leader } satisfies Reply,
});
const sendTo = (to: NodeId, number: number, op: Op): ClientEffect => ({
  kind: 'send',
  to,
  request: { kind: 'request', number, op },
});

/** Steps through inputs in order, each with its own draws; returns the last step. */
function run(
  from: ClientStepped,
  ...inputs: readonly (readonly [ClientInput, Draws?])[]
): ClientStepped {
  let current = from;
  for (const [input, stream] of inputs) {
    current = stepClient(current.client, input, stream ?? draws());
  }
  return current;
}

const start = (): ClientStepped => startClient(id, 5);

/** The client has asked `n(3)` to write `x` 21 (request 1) and is waiting. */
function waitingOnWrite(): ClientStepped {
  return run(start(), [timer, draws(6, 0, 3)]);
}

describe('a simulated client', () => {
  it('starts by thinking', () => {
    const { client, effects } = start();
    expect(client.id).toBe(id);
    expect(client.number).toBe(0);
    expect(client.waiting).toBeNull();
    expect(client.guess).toBeNull();
    expect(client.seen).toEqual({ x: null, y: null, z: null });
    expect(effects).toEqual([{ kind: 'set-timer', wait: 'think' }]);
  });

  it('asks a server it picks when it has no guess', () => {
    const { client, effects } = waitingOnWrite();
    const op: Op = { kind: 'write', key: 'x', value: 21 };
    expect(client.number).toBe(1);
    expect(client.waiting).toEqual({ op, target: n(3) });
    expect(effects).toEqual([
      { kind: 'invoked', number: 1, op },
      sendTo(n(3), 1, op),
      { kind: 'set-timer', wait: 'timeout' },
    ]);
  });

  it('reads', () => {
    const { client } = run(start(), [timer, draws(2, 1, 0)]);
    expect(client.waiting).toEqual({ op: { kind: 'read', key: 'y' }, target: n(0) });
  });

  it('writes instead when it has seen no value to compare with', () => {
    const { client } = run(start(), [timer, draws(9, 2, 4)]);
    expect(client.waiting).toEqual({ op: { kind: 'write', key: 'z', value: 21 }, target: n(4) });
  });

  it('compares with the value it last saw', () => {
    const { client, effects } = run(
      waitingOnWrite(),
      [result(1, { kind: 'written' }, n(3)), draws()],
      [timer, draws(8, 0)],
    );
    const op: Op = { kind: 'cas', key: 'x', from: 21, to: 37 };
    expect(client.number).toBe(2);
    expect(client.waiting).toEqual({ op, target: n(3) });
    expect(effects).toEqual([
      { kind: 'invoked', number: 2, op },
      sendTo(n(3), 2, op),
      { kind: 'set-timer', wait: 'timeout' },
    ]);
  });

  it('remembers what an answer told it', () => {
    // A read of y that finds 54.
    const read = run(
      start(),
      [timer, draws(2, 1, 0)],
      [result(1, { kind: 'read', value: 54 }, n(0))],
    );
    expect(read.client.seen.y).toBe(54);
    expect(read.client.guess).toBe(n(0));
    expect(read.client.waiting).toBeNull();
    expect(read.effects).toEqual([
      { kind: 'completed', number: 1, result: { kind: 'read', value: 54 } },
      { kind: 'set-timer', wait: 'think' },
    ]);

    // A swap of x from 21 to 37 that succeeds, then one of x from 37 to 53 that does not, each
    // answered by a server other than the one it guessed.
    const wrote = run(waitingOnWrite(), [result(1, { kind: 'written' }, n(3))]);
    expect(wrote.client.seen.x).toBe(21);
    expect(wrote.client.guess).toBe(n(3));
    const swapped = run(
      wrote,
      [timer, draws(8, 0)],
      [result(2, { kind: 'cas', swapped: true }, n(1))],
    );
    expect(swapped.client.seen.x).toBe(37);
    expect(swapped.client.guess).toBe(n(1));
    expect(swapped.effects).toEqual([
      { kind: 'completed', number: 2, result: { kind: 'cas', swapped: true } },
      { kind: 'set-timer', wait: 'think' },
    ]);
    const refused = run(
      swapped,
      [timer, draws(8, 0)],
      [result(3, { kind: 'cas', swapped: false }, n(2))],
    );
    expect(refused.client.seen.x).toBe(37);
    expect(refused.client.guess).toBe(n(2));
    expect(refused.effects).toEqual([
      { kind: 'completed', number: 3, result: { kind: 'cas', swapped: false } },
      { kind: 'set-timer', wait: 'think' },
    ]);
  });

  it('takes its answer from any server', () => {
    const { client, effects } = run(waitingOnWrite(), [result(1, { kind: 'written' }, n(1))]);
    expect(client.guess).toBe(n(1));
    expect(client.waiting).toBeNull();
    expect(effects[0]).toEqual({ kind: 'completed', number: 1, result: { kind: 'written' } });
  });

  it('goes to the next server when nobody answers', () => {
    const waiting = run(start(), [timer, draws(6, 0, 4)]);
    const op: Op = { kind: 'write', key: 'x', value: 21 };
    const { client, effects } = run(waiting, [timer]);
    expect(client.number).toBe(1);
    expect(client.waiting).toEqual({ op, target: n(0) });
    expect(client.guess).toBeNull();
    expect(effects).toEqual([sendTo(n(0), 1, op), { kind: 'set-timer', wait: 'timeout' }]);
  });

  it('forgets its guess when nobody answers', () => {
    const answered = run(waitingOnWrite(), [result(1, { kind: 'written' }, n(3))]);
    const asking = run(answered, [timer, draws(0, 0)]);
    expect(asking.client.waiting?.target).toBe(n(3));
    expect(run(asking, [timer]).client.guess).toBeNull();
  });

  it('follows a redirect', () => {
    const op: Op = { kind: 'write', key: 'x', value: 21 };
    const { client, effects } = run(waitingOnWrite(), [notLeader(1, n(1), n(3))]);
    expect(client.waiting).toEqual({ op, target: n(1) });
    expect(effects).toEqual([sendTo(n(1), 1, op), { kind: 'set-timer', wait: 'timeout' }]);
  });

  it('waits a little when a server names nobody, or itself', () => {
    for (const leader of [null, n(3)]) {
      const backing = run(waitingOnWrite(), [notLeader(1, leader, n(3))]);
      expect(backing.effects).toEqual([{ kind: 'set-timer', wait: 'backoff' }]);
      expect(backing.client.waiting?.target).toBe(n(3));
      const after = run(backing, [timer]);
      expect(after.client.waiting?.target).toBe(n(4));
    }
  });

  it('ignores a reply it has no use for', () => {
    const waiting = waitingOnWrite();
    const older = stepClient(waiting.client, result(0, { kind: 'written' }, n(3)), draws());
    expect(older.effects).toEqual([]);
    expect(older.client).toBe(waiting.client);

    const stranger = stepClient(waiting.client, notLeader(1, n(1), n(2)), draws());
    expect(stranger.effects).toEqual([]);
    expect(stranger.client).toBe(waiting.client);

    const idle: Client = run(waitingOnWrite(), [result(1, { kind: 'written' }, n(3))]).client;
    const late = stepClient(idle, result(1, { kind: 'written' }, n(3)), draws());
    expect(late.effects).toEqual([]);
    expect(late.client).toBe(idle);
  });
});
