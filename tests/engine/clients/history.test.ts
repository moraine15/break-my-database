import { describe, expect, it } from 'vitest';
import { createHistory } from '../../../src/engine/clients/history.ts';
import type { History } from '../../../src/engine/clients/history.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { Op, Result } from '../../../src/engine/kv/store.ts';
import { n } from '../kernel/world.ts';

const at = micros;
const write: Op = { kind: 'write', key: 'x', value: 21 };
const read: Op = { kind: 'read', key: 'y' };
const written: Result = { kind: 'written' };
const readNull: Result = { kind: 'read', value: null };

function twoClients(): History {
  const history = createHistory();
  history.invoked(at(10), n(5), 1, write);
  history.invoked(at(12), n(6), 1, read);
  history.completed(at(30), n(6), 1, readNull);
  history.completed(at(44), n(5), 1, written);
  return history;
}

describe('the history', () => {
  it('lists operations in the order they were invoked', () => {
    expect(twoClients().operations()).toEqual([
      {
        client: n(5),
        number: 1,
        op: write,
        invokedAt: 10,
        completedAt: 44,
        result: written,
      },
      {
        client: n(6),
        number: 1,
        op: read,
        invokedAt: 12,
        completedAt: 30,
        result: readNull,
      },
    ]);
  });

  it('leaves an operation without a result when none came', () => {
    const history = createHistory();
    history.invoked(at(10), n(5), 1, write);
    const [only] = history.operations();
    expect(history.operations()).toHaveLength(1);
    expect(only?.completedAt).toBeNull();
    expect(only?.result).toBeNull();
  });

  it('keeps every event with its time', () => {
    expect(twoClients().events()).toEqual([
      { kind: 'invoked', at: 10, client: n(5), number: 1, op: write },
      { kind: 'invoked', at: 12, client: n(6), number: 1, op: read },
      { kind: 'completed', at: 30, client: n(6), number: 1, result: readNull },
      { kind: 'completed', at: 44, client: n(5), number: 1, result: written },
    ]);
  });

  it('refuses a result nobody is waiting for', () => {
    const history = createHistory();
    expect(() => {
      history.completed(at(5), n(5), 1, written);
    }).toThrow('no such invocation');
    history.invoked(at(10), n(5), 1, write);
    expect(() => {
      history.completed(at(11), n(5), 2, written);
    }).toThrow('no such invocation');
    history.completed(at(12), n(5), 1, written);
    expect(() => {
      history.completed(at(13), n(5), 1, written);
    }).toThrow('no such invocation');
  });

  it('refuses a second invocation while a client still waits on its first', () => {
    const history = createHistory();
    history.invoked(at(10), n(5), 1, write);
    expect(() => {
      history.invoked(at(11), n(5), 2, read);
    }).toThrow('a client has one invocation at a time');
    history.invoked(at(12), n(6), 1, read);
    history.completed(at(13), n(5), 1, written);
    history.invoked(at(14), n(5), 2, read);
    expect(history.operations()).toHaveLength(3);
  });

  it('goes back to a snapshot, twice', () => {
    const history = createHistory();
    history.invoked(at(10), n(5), 1, write);
    history.invoked(at(12), n(6), 1, read);
    const snapshot = history.snapshot();
    const prefix = [...history.events()];
    expect(prefix).toHaveLength(2);

    history.completed(at(30), n(6), 1, readNull);
    history.completed(at(44), n(5), 1, written);
    expect(history.events()).toHaveLength(4);

    history.restore(snapshot);
    expect(history.events()).toEqual(prefix);
    history.completed(at(50), n(5), 1, { kind: 'written' });
    expect(history.events()).toHaveLength(3);

    history.restore(snapshot);
    expect(history.events()).toEqual(prefix);
    // Both clients are still waiting, as at the snapshot.
    history.completed(at(60), n(6), 1, readNull);
    expect(history.operations().map((operation) => operation.completedAt)).toEqual([null, 60]);
  });
});
