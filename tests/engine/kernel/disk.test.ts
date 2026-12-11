import { describe, expect, it } from 'vitest';
import { createDisks } from '../../../src/engine/kernel/disk.ts';
import { nodeId } from '../../../src/engine/kernel/units.ts';

const n = nodeId;

describe('node disks', () => {
  it('reads the blank state before anything is written', () => {
    expect(createDisks(2, 'blank').read(n(1))).toBe('blank');
  });

  it('reads back what was written, synced or not', () => {
    const disks = createDisks(1, 0);
    disks.write(n(0), 5);
    expect(disks.read(n(0))).toBe(5);
  });

  it('loses in a crash whatever was written after the last sync', () => {
    const disks = createDisks(2, 0);
    disks.write(n(0), 1);
    disks.sync(n(0));
    disks.write(n(0), 2);
    disks.write(n(1), 9);
    disks.crash(n(0));
    expect(disks.read(n(0))).toBe(1);
    expect(disks.read(n(1))).toBe(9);
    disks.crash(n(1));
    expect(disks.read(n(1))).toBe(0);
  });

  it('goes back to a snapshot', () => {
    const disks = createDisks(1, 0);
    disks.write(n(0), 1);
    disks.sync(n(0));
    disks.write(n(0), 2);
    const saved = disks.snapshot();
    disks.sync(n(0));
    disks.write(n(0), 3);
    disks.restore(saved);
    expect(disks.read(n(0))).toBe(2);
    disks.crash(n(0));
    expect(disks.read(n(0))).toBe(1);
  });
});
