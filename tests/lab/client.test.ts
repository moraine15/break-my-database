import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onlyTheWorker, SILENCE, startLab, stoppedAnswering } from '../../src/lab/client.ts';
import type { LabWorker } from '../../src/lab/client.ts';
import type { FromWorker, ToWorker } from '../../src/lab/protocol.ts';

const WORKER = '/_astro/worker-B1x9qZ.js';

describe('the policy that makes the worker', () => {
  const rule = onlyTheWorker(WORKER);

  it("returns the site's own worker file as it is", () => {
    expect(rule(WORKER)).toBe(WORKER);
  });

  it.each([
    ['another path', '/_astro/other-B1x9qZ.js'],
    ['another origin', `https://example.com${WORKER}`],
    ['the same file named in full', `http://127.0.0.1:4322${WORKER}`],
    ['a data address', 'data:text/javascript,postMessage(1)'],
    ['a blob address', 'blob:http://127.0.0.1:4322/6c1d6e0e-9c9b-4b55-8a8e-6b7f0f0e0e0e'],
    ['the same file with a query', `${WORKER}?x=1`],
    ['the same file with a fragment', `${WORKER}#x`],
    ['nothing', ''],
  ])('refuses %s', (_, input) => {
    expect(() => rule(input)).toThrow();
  });
});

describe('the watchdog', () => {
  it('waits through 4 s of silence and restarts at 4 s', () => {
    expect(SILENCE).toBe(4_000);
    expect(stoppedAnswering(1_000, 1_000)).toBe(false);
    expect(stoppedAnswering(1_000, 4_999)).toBe(false);
    expect(stoppedAnswering(1_000, 5_000)).toBe(true);
    expect(stoppedAnswering(1_000, 60_000)).toBe(true);
  });
});

/** A worker made by hand: it keeps what it is sent and answers only as the test says. */
class StandIn implements LabWorker {
  readonly sent: ToWorker[] = [];
  ended = false;
  private readonly listeners: ((event: { readonly data: FromWorker }) => void)[] = [];

  readonly answer: 'never' | 'pong' | 'other';

  constructor(answer: StandIn['answer']) {
    this.answer = answer;
  }

  postMessage(message: ToWorker): void {
    this.sent.push(message);
    if (this.ended || message.kind !== 'ping') return;
    if (this.answer === 'pong') this.say({ kind: 'pong', id: message.id });
    if (this.answer === 'other') this.say({ kind: 'replayed', matches: true });
  }

  terminate(): void {
    this.ended = true;
  }

  addEventListener(_: 'message', listener: (event: { readonly data: FromWorker }) => void): void {
    this.listeners.push(listener);
  }

  /** Posts a message to the page, as a worker would: later, not inside the call that asked. */
  say(data: FromWorker): void {
    queueMicrotask(() => {
      for (const listener of this.listeners) listener({ data });
    });
  }
}

describe('the client', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts a client whose workers are stand-ins answering as asked, and keeps them. */
  function start(answer: StandIn['answer']) {
    const made: StandIn[] = [];
    const client = startLab(WORKER, (url) => {
      expect(url).toBe(WORKER);
      const worker = new StandIn(made.length === 0 ? answer : 'pong');
      made.push(worker);
      return worker;
    });
    const restarts: number[] = [];
    client.onRestart(() => restarts.push(Date.now()));
    return { client, made, restarts };
  }

  it('ends a worker that never answers, makes a fresh one and tells its listeners', async () => {
    const { client, made, restarts } = start('never');
    expect(made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(made).toHaveLength(1);
    expect(restarts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(made).toHaveLength(2);
    expect(made[0]?.ended).toBe(true);
    expect(made[1]?.ended).toBe(false);
    expect(restarts).toHaveLength(1);
    // The fresh worker answers, so it is kept.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(made).toHaveLength(2);
    expect(restarts).toHaveLength(1);
    client.stop();
  });

  it('asks every second, and keeps a worker that answers', async () => {
    const { client, made, restarts } = start('pong');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(made).toHaveLength(1);
    expect(restarts).toHaveLength(0);
    const pings = made[0]?.sent.filter((message) => message.kind === 'ping') ?? [];
    expect(pings.length).toBeGreaterThanOrEqual(29);
    expect(pings.length).toBeLessThanOrEqual(31);
    client.stop();
  });

  it('counts a message of any kind as hearing from the worker', async () => {
    const { client, made, restarts } = start('other');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(made).toHaveLength(1);
    expect(restarts).toHaveLength(0);
    client.stop();
  });

  it('passes on every message from the worker, in order, and none from one it ended', async () => {
    const { client, made } = start('never');
    const heard: FromWorker[] = [];
    client.onMessage((message) => heard.push(message));
    const first = made[0];
    first?.say({ kind: 'pong', id: 1 });
    first?.say({ kind: 'replayed', matches: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([
      { kind: 'pong', id: 1 },
      { kind: 'replayed', matches: false },
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(made).toHaveLength(2);
    heard.length = 0;
    first?.say({ kind: 'pong', id: 2 });
    made[1]?.say({ kind: 'pong', id: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([{ kind: 'pong', id: 3 }]);
    client.stop();
  });

  it('sends to the worker that is running, and never throws', async () => {
    const { client, made } = start('never');
    client.send({ kind: 'pause' });
    expect(made[0]?.sent).toContainEqual({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(10_000);
    client.send({ kind: 'step' });
    expect(made[0]?.sent).not.toContainEqual({ kind: 'step' });
    expect(made[1]?.sent).toContainEqual({ kind: 'step' });
    client.stop();
    expect(made[1]?.ended).toBe(true);
    expect(() => {
      client.send({ kind: 'pause' });
    }).not.toThrow();
  });

  it('stops asking once stopped', async () => {
    const { client, made, restarts } = start('never');
    client.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(made).toHaveLength(1);
    expect(made[0]?.sent).toEqual([]);
    expect(restarts).toHaveLength(0);
  });
});
