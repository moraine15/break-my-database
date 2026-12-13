import { describe, expect, it } from 'vitest';
import { micros } from '../../../src/engine/kernel/units.ts';
import { createTrace } from '../../../src/engine/record/trace.ts';
import type { TraceEvent } from '../../../src/engine/record/trace.ts';
import { n } from '../kernel/world.ts';

const at = micros;

function invoked(time: number, number: number): TraceEvent {
  return { kind: 'invoked', at: at(time), client: n(5), number, op: { kind: 'read', key: 'x' } };
}

function heard(time: number, number: number): TraceEvent {
  return {
    kind: 'completed',
    at: at(time),
    client: n(5),
    number,
    result: { kind: 'read', value: null },
  };
}

describe('the trace', () => {
  it('gives events back in the order they were added', () => {
    const trace = createTrace();
    expect(trace.events()).toEqual([]);
    const events = [invoked(10, 1), heard(20, 1), invoked(30, 2)];
    for (const event of events) {
      trace.add(event);
    }
    expect(trace.events()).toEqual(events);
  });

  it('goes back to a snapshot, twice, with a detour gone', () => {
    const trace = createTrace();
    trace.add(invoked(10, 1));
    trace.add(heard(20, 1));
    const snapshot = trace.snapshot();
    const prefix = [...trace.events()];
    expect(prefix).toHaveLength(2);

    trace.add(invoked(30, 2));
    trace.add({ kind: 'fault', at: at(31), fault: { kind: 'heal-all' }, applied: true });
    expect(trace.events()).toHaveLength(4);

    trace.restore(snapshot);
    expect(trace.events()).toEqual(prefix);
    trace.add(heard(40, 2));
    expect(trace.events()).toHaveLength(3);

    trace.restore(snapshot);
    expect(trace.events()).toEqual(prefix);
    trace.add(invoked(50, 2));
    expect(trace.events()).toEqual([...prefix, invoked(50, 2)]);
  });

  it('keeps a snapshot unchanged by what is added after it', () => {
    const trace = createTrace();
    trace.add(invoked(10, 1));
    const snapshot = trace.snapshot();
    trace.add(heard(20, 1));
    expect(snapshot.length).toBe(1);
    trace.restore(snapshot);
    expect(trace.events()).toEqual([invoked(10, 1)]);
  });
});
