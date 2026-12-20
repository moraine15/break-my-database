import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIRST_ANSWER,
  judge,
  MOST_FAILED_STARTS,
  onlyTheWorker,
  placeBatch,
  SILENCE,
  startLab,
} from '../../src/lab/client.ts';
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
    ['the same file, protocol-relative on another host', `//example.com${WORKER}`],
    ['a longer path that starts with the right text', `${WORKER}x`],
    ['a path further down that starts with the right text', `${WORKER}/../../evil.js`],
    ['the same file in another case', WORKER.toUpperCase()],
    ['the same file with percent-encoded characters', '/_astro/worker%2DB1x9qZ.js'],
    ['the same file written relative', '_astro/worker-B1x9qZ.js'],
    ['the same file written from here', './_astro/worker-B1x9qZ.js'],
    ['the same file with backslashes', '\\_astro\\worker-B1x9qZ.js'],
    ['the same file after a backslash host', `/\\example.com${WORKER}`],
    ['a data address', 'data:text/javascript,postMessage(1)'],
    ['a blob address', 'blob:http://127.0.0.1:4322/6c1d6e0e-9c9b-4b55-8a8e-6b7f0f0e0e0e'],
    ['the same file with a query', `${WORKER}?x=1`],
    ['the same file with a fragment', `${WORKER}#x`],
    ['the same file with a space after it', `${WORKER} `],
    ['nothing', ''],
  ])('refuses %s', (_, input) => {
    expect(() => rule(input)).toThrow();
  });
});

describe('the watchdog', () => {
  it('gives a worker that has not spoken yet 15 s for its first answer', () => {
    expect(FIRST_ANSWER).toBe(15_000);
    const waiting = { spoke: false, heard: false, since: 1_000 };
    expect(judge(waiting, 1_000)).toEqual({ call: 'wait', since: 1_000 });
    expect(judge(waiting, 15_999)).toEqual({ call: 'wait', since: 1_000 });
    expect(judge(waiting, 16_000).call).toBe('never-started');
  });

  it('gives a worker that has spoken 4 s of silence, then calls it stopped', () => {
    expect(SILENCE).toBe(4_000);
    const silent = { spoke: true, heard: false, since: 1_000 };
    expect(judge(silent, 4_999)).toEqual({ call: 'wait', since: 1_000 });
    expect(judge(silent, 5_000).call).toBe('stopped');
    expect(judge(silent, 60_000).call).toBe('stopped');
  });

  it('counts the silence from the last tick that heard the worker', () => {
    expect(judge({ spoke: true, heard: true, since: 1_000 }, 9_000)).toEqual({
      call: 'wait',
      since: 9_000,
    });
  });

  // A hidden tab: the browser lets the page's timer run once a minute, while the worker's
  // answers still arrive at once.
  it('keeps a healthy worker in a hidden tab whose ticks come a minute apart', () => {
    let since = 0;
    for (const now of [60_000, 120_000, 180_000, 240_000]) {
      // The ping of the tick before was answered long before this tick.
      const judged = judge({ spoke: true, heard: true, since }, now);
      expect(judged.call).toBe('wait');
      since = judged.since;
    }
  });

  it('ends a worker that died in a hidden tab at the second tick', () => {
    // The first tick hears the worker's last answer; the worker then dies.
    const first = judge({ spoke: true, heard: true, since: 0 }, 60_000);
    expect(first.call).toBe('wait');
    expect(judge({ spoke: true, heard: false, since: first.since }, 120_000).call).toBe('stopped');
  });
});

type Behaviour = 'never' | 'pong' | 'other' | 'hang' | 'error' | 'throw';

/** A worker made by hand: it keeps what it is sent and answers as the test says. */
class StandIn implements LabWorker {
  readonly sent: ToWorker[] = [];
  ended = false;
  private answered = 0;
  private readonly heard: ((event: { readonly data: FromWorker }) => void)[] = [];
  private readonly failed: (() => void)[] = [];
  readonly behaviour: Behaviour;

  constructor(behaviour: Behaviour) {
    this.behaviour = behaviour;
    if (behaviour === 'error') {
      queueMicrotask(() => {
        for (const listener of this.failed) listener();
      });
    }
  }

  postMessage(message: ToWorker): void {
    this.sent.push(message);
    if (this.ended || message.kind !== 'ping') return;
    const answer =
      this.behaviour === 'hang' ? (this.answered === 0 ? 'pong' : 'never') : this.behaviour;
    this.answered += 1;
    if (answer === 'pong') this.say({ kind: 'pong', id: message.id });
    if (answer === 'other') this.say({ kind: 'replayed', matches: true });
  }

  terminate(): void {
    this.ended = true;
  }

  addEventListener(type: 'message', listener: (event: { readonly data: FromWorker }) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(
    type: 'message' | 'error',
    listener: ((event: { readonly data: FromWorker }) => void) | (() => void),
  ): void {
    if (type === 'message') this.heard.push(listener);
    else this.failed.push(listener as () => void);
  }

  /**
   * Posts a message to the page, as a worker would: later, not inside the call that asked. Called
   * by the test on an ended worker, it is a message the worker posted before it was ended.
   */
  say(data: FromWorker): void {
    queueMicrotask(() => {
      for (const listener of this.heard) listener({ data });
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

  /**
   * Starts a client whose workers behave as the script says, one entry for each worker made in
   * turn and 'pong' after its end, and keeps the workers and what the client told its listeners.
   */
  function start(...script: Behaviour[]) {
    const made: StandIn[] = [];
    let asked = 0;
    const client = startLab(WORKER, (url) => {
      expect(url).toBe(WORKER);
      const behaviour = script[asked] ?? 'pong';
      asked += 1;
      if (behaviour === 'throw') throw new Error('no worker today');
      const worker = new StandIn(behaviour);
      made.push(worker);
      return worker;
    });
    const restarts: number[] = [];
    const gaveUp: number[] = [];
    client.onRestart(() => restarts.push(Date.now()));
    client.onGaveUp(() => gaveUp.push(Date.now()));
    return { client, made, restarts, gaveUp, asked: () => asked };
  }

  it('restarts a worker that answered once and then hung, within 5 s of its answer', async () => {
    const { client, made, restarts } = start('hang');
    // The first ping, at 1 s, is the one it answers.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(made).toHaveLength(2);
    expect(made[0]?.ended).toBe(true);
    expect(made[1]?.ended).toBe(false);
    expect(restarts).toHaveLength(1);
    // The fresh worker answers, so it is kept.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(2);
    expect(restarts).toHaveLength(1);
    client.stop();
  });

  it('ends a worker that never speaks only after the first-answer limit, without a restart', async () => {
    const { client, made, restarts } = start('never');
    client.send({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(FIRST_ANSWER - 500);
    expect(made).toHaveLength(1);
    expect(made[0]?.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(made[0]?.ended).toBe(true);
    expect(made).toHaveLength(2);
    // The page has heard nothing yet: what it sent goes to the fresh worker, and nothing restarted.
    expect(made[1]?.sent[0]).toEqual({ kind: 'pause' });
    expect(restarts).toHaveLength(0);
    client.stop();
  });

  it('ends a worker that fails as it starts at once', async () => {
    const { client, made } = start('error');
    expect(made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(made[0]?.ended).toBe(true);
    expect(made).toHaveLength(2);
    client.stop();
  });

  it('gives up after 3 failed starts in a row, and says so once', async () => {
    expect(MOST_FAILED_STARTS).toBe(3);
    const { client, made, restarts, gaveUp } = start('error', 'never', 'error', 'pong');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(made).toHaveLength(3);
    expect(made.every((worker) => worker.ended)).toBe(true);
    expect(gaveUp).toHaveLength(1);
    expect(restarts).toHaveLength(0);
    // Nothing more is asked or sent once the client has given up.
    const sent = made.map((worker) => worker.sent.length);
    client.send({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.map((worker) => worker.sent.length)).toEqual(sent);
    expect(gaveUp).toHaveLength(1);
    client.stop();
  });

  it('counts a throw from making the worker as a failed start', async () => {
    const { client, made, gaveUp, asked } = start('throw', 'throw', 'throw', 'pong');
    expect(() => {
      client.send({ kind: 'pause' });
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked()).toBe(3);
    expect(made).toHaveLength(0);
    expect(gaveUp).toHaveLength(1);
    client.stop();
  });

  it('starts a worker that throws once and then comes up', async () => {
    const { client, made, gaveUp } = start('throw', 'pong');
    client.send({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(1);
    expect(made[0]?.ended).toBe(false);
    expect(made[0]?.sent[0]).toEqual({ kind: 'pause' });
    expect(gaveUp).toHaveLength(0);
    client.stop();
  });

  it('keeps restarting a worker that answers, hangs, and whose replacement answers', async () => {
    const { client, made, restarts, gaveUp } = start('hang', 'hang', 'hang', 'hang', 'pong');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(made).toHaveLength(5);
    expect(restarts).toHaveLength(4);
    expect(gaveUp).toHaveLength(0);
    client.stop();
  });

  it('begins a fresh count of failed starts once a worker has spoken', async () => {
    const { client, made, restarts, gaveUp } = start(
      'never',
      'never',
      'hang',
      'never',
      'never',
      'never',
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(restarts).toHaveLength(1);
    expect(made).toHaveLength(6);
    expect(gaveUp).toHaveLength(1);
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
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(1);
    expect(restarts).toHaveLength(0);
    client.stop();
  });

  it('passes on every message from the worker, in order, and none from one it ended', async () => {
    const { client, made } = start('hang');
    const heard: FromWorker[] = [];
    client.onMessage((message) => heard.push(message));
    const first = made[0];
    first?.say({ kind: 'pong', id: 0 });
    first?.say({ kind: 'replayed', matches: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([
      { kind: 'pong', id: 0 },
      { kind: 'replayed', matches: false },
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(made).toHaveLength(2);
    heard.length = 0;
    // A message the ended worker had already posted is not passed on.
    first?.say({ kind: 'pong', id: 98 });
    made[1]?.say({ kind: 'pong', id: 99 });
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([{ kind: 'pong', id: 99 }]);
    client.stop();
  });

  it('sends to the worker that is running, and never throws', async () => {
    const { client, made } = start('hang');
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
    const { client, made, restarts, gaveUp } = start('never');
    client.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(1);
    expect(made[0]?.sent).toEqual([]);
    expect(restarts).toHaveLength(0);
    expect(gaveUp).toHaveLength(0);
  });
});

describe('where a batch of trace entries goes in what the page holds', () => {
  it('adds what is past the end, and skips what the page holds already', () => {
    expect(placeBatch(10, 10, 5)).toEqual({ kind: 'new', skip: 0 });
    expect(placeBatch(10, 7, 5)).toEqual({ kind: 'new', skip: 3 });
  });

  it('has nothing new in a batch the page holds whole', () => {
    expect(placeBatch(10, 4, 6)).toEqual({ kind: 'held' });
    expect(placeBatch(10, 10, 0)).toEqual({ kind: 'held' });
  });

  it('says when a batch starts past the end: entries between were lost', () => {
    expect(placeBatch(10, 11, 5)).toEqual({ kind: 'gap' });
    expect(placeBatch(0, 3, 1)).toEqual({ kind: 'gap' });
  });
});
