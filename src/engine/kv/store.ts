import { unreachable } from '../assert.ts';

export type Key = 'x' | 'y' | 'z';
export const KEYS: readonly Key[] = ['x', 'y', 'z'];

export type Op =
  | { readonly kind: 'read'; readonly key: Key }
  | { readonly kind: 'write'; readonly key: Key; readonly value: number }
  | { readonly kind: 'cas'; readonly key: Key; readonly from: number; readonly to: number };

export type Result =
  | { readonly kind: 'read'; readonly value: number | null } // null: never written
  | { readonly kind: 'written' }
  | { readonly kind: 'cas'; readonly swapped: boolean };

/** What each key holds; null until it is first written. */
export type Store = Readonly<Record<Key, number | null>>;

export function emptyStore(): Store {
  return { x: null, y: null, z: null };
}

/** Carries out one operation. The store it is given is never changed: the new one comes back. */
export function applyOp(store: Store, op: Op): { readonly store: Store; readonly result: Result } {
  switch (op.kind) {
    case 'read':
      return { store, result: { kind: 'read', value: store[op.key] } };
    case 'write':
      return { store: { ...store, [op.key]: op.value }, result: { kind: 'written' } };
    case 'cas':
      // A key never written holds null, which no number equals, so it never swaps.
      return store[op.key] === op.from
        ? { store: { ...store, [op.key]: op.to }, result: { kind: 'cas', swapped: true } }
        : { store, result: { kind: 'cas', swapped: false } };
    default:
      return unreachable(op);
  }
}
