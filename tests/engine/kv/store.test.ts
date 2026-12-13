import { describe, expect, it } from 'vitest';
import { applyOp, emptyStore } from '../../../src/engine/kv/store.ts';

describe('the key-value store', () => {
  it('reads null from a key never written', () => {
    const store = emptyStore();
    const { store: after, result } = applyOp(store, { kind: 'read', key: 'y' });
    expect(result).toEqual({ kind: 'read', value: null });
    expect(after).toEqual(store);
  });

  it('reads back what was written', () => {
    const written = applyOp(emptyStore(), { kind: 'write', key: 'x', value: 21 });
    expect(written.result).toEqual({ kind: 'written' });
    const read = applyOp(written.store, { kind: 'read', key: 'x' });
    expect(read.result).toEqual({ kind: 'read', value: 21 });
    expect(read.store.y).toBeNull();
    expect(read.store.z).toBeNull();
  });

  it('swaps when the value is the one expected', () => {
    const { store } = applyOp(emptyStore(), { kind: 'write', key: 'x', value: 21 });
    const swapped = applyOp(store, { kind: 'cas', key: 'x', from: 21, to: 37 });
    expect(swapped.result).toEqual({ kind: 'cas', swapped: true });
    expect(swapped.store.x).toBe(37);
  });

  it('leaves the value when it is not the one expected', () => {
    const { store } = applyOp(emptyStore(), { kind: 'write', key: 'x', value: 21 });
    const refused = applyOp(store, { kind: 'cas', key: 'x', from: 5, to: 37 });
    expect(refused.result).toEqual({ kind: 'cas', swapped: false });
    expect(refused.store.x).toBe(21);

    const never = applyOp(emptyStore(), { kind: 'cas', key: 'z', from: 0, to: 1 });
    expect(never.result).toEqual({ kind: 'cas', swapped: false });
    expect(never.store.z).toBeNull();
  });

  it('never changes the store it was given', () => {
    const first = emptyStore();
    applyOp(first, { kind: 'write', key: 'x', value: 1 });
    expect(applyOp(first, { kind: 'read', key: 'x' }).result).toEqual({
      kind: 'read',
      value: null,
    });
  });
});
