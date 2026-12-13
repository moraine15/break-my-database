import { describe, expect, it } from 'vitest';
import { MAX_NODES } from '../../../src/engine/kernel/units.ts';
import { applyRequest, blankMachine } from '../../../src/engine/kv/sessions.ts';
import { n } from '../kernel/world.ts';

describe('client sessions', () => {
  it("applies a client's first request", () => {
    const { machine, result } = applyRequest(blankMachine(), n(5), 1, {
      kind: 'write',
      key: 'x',
      value: 21,
    });
    expect(result).toEqual({ kind: 'written' });
    expect(machine.store.x).toBe(21);
    expect(machine.sessions[5]).toEqual({ number: 1, result: { kind: 'written' } });
  });

  it('applies the same request once and repeats its answer', () => {
    const start = applyRequest(blankMachine(), n(5), 1, { kind: 'write', key: 'x', value: 21 });
    const cas = { kind: 'cas', key: 'x', from: 21, to: 37 } as const;
    const first = applyRequest(start.machine, n(5), 2, cas);
    const again = applyRequest(first.machine, n(5), 2, cas);
    expect(first.result).toEqual({ kind: 'cas', swapped: true });
    expect(again.result).toEqual({ kind: 'cas', swapped: true });
    expect(again.machine).toBe(first.machine);
    expect(again.machine.store.x).toBe(37);
  });

  it("gives no answer to a request older than the client's last", () => {
    const first = applyRequest(blankMachine(), n(5), 1, { kind: 'write', key: 'x', value: 21 });
    const second = applyRequest(first.machine, n(5), 2, {
      kind: 'cas',
      key: 'x',
      from: 21,
      to: 37,
    });
    const old = applyRequest(second.machine, n(5), 1, { kind: 'write', key: 'x', value: 99 });
    expect(old.result).toBeUndefined();
    expect(old.machine).toBe(second.machine);
  });

  it("keeps each client's numbers apart", () => {
    const first = applyRequest(blankMachine(), n(5), 1, { kind: 'write', key: 'x', value: 21 });
    const second = applyRequest(first.machine, n(6), 1, { kind: 'write', key: 'x', value: 22 });
    expect(first.result).toEqual({ kind: 'written' });
    expect(second.result).toEqual({ kind: 'written' });
    expect(second.machine.store.x).toBe(22);
  });

  it('starts blank', () => {
    const machine = blankMachine();
    expect(machine.store).toEqual({ x: null, y: null, z: null });
    expect(machine.sessions).toHaveLength(MAX_NODES);
    expect(machine.sessions.every((session) => session === undefined)).toBe(true);
    expect(blankMachine().sessions).not.toBe(machine.sessions);
  });
});
