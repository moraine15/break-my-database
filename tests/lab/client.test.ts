import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIRST_ANSWER,
  judge,
  MOST_FAILED_STARTS,
  MOST_SHORT_LIVES,
  onlyTheWorker,
  PING_EVERY,
  placeBatch,
  SHORT_LIFE,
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
  /** Ticks at these moments, none of which heard the worker, after one that did (or its making) at `from`. */
  const silentTicks = (spoke: boolean, from: number, ticks: readonly number[]): string[] => {
    let watch = { spoke, heard: false, silent: 0, tick: from };
    return ticks.map((now) => {
      const { call, silent } = judge(watch, now);
      watch = { spoke, heard: false, silent, tick: now };
      return call;
    });
  };
  const onTime = (count: number): number[] =>
    Array.from({ length: count }, (_, tick) => 1_000 + (tick + 1) * PING_EVERY);

  it('gives a worker that has not spoken yet 15 s of ticks on time for its first answer', () => {
    expect(FIRST_ANSWER).toBe(15_000);
    const calls = silentTicks(false, 1_000, onTime(15));
    expect(calls.slice(0, 14).every((call) => call === 'wait')).toBe(true);
    expect(calls[14]).toBe('never-started');
  });

  it('gives a worker that has spoken 8 s of silence on time, then calls it stopped', () => {
    expect(SILENCE).toBe(8_000);
    const calls = silentTicks(true, 1_000, onTime(8));
    expect(calls.slice(0, 7).every((call) => call === 'wait')).toBe(true);
    expect(calls[7]).toBe('stopped');
  });

  it('a message sets the silence to nothing', () => {
    expect(judge({ spoke: true, heard: true, silent: 7_900, tick: 1_000 }, 2_000)).toEqual({
      call: 'wait',
      silent: 0,
    });
  });

  // A page kept on the slow cores of a laptop: its own timer comes late, and that is not the
  // worker's silence.
  it('counts a tick that comes 30 s late as one and a half on time, never as the silence it took', () => {
    const watch = { spoke: true, heard: false, silent: 0, tick: 1_000 };
    expect(judge(watch, 32_000)).toEqual({ call: 'wait', silent: 1.5 * PING_EVERY });
    expect(silentTicks(true, 0, [30_000, 60_000, 90_000, 120_000, 150_000])).toEqual(
      Array(5).fill('wait'),
    );
    expect(judge({ ...watch, spoke: false }, 32_000).call).toBe('wait');
  });

  it('ends a worker that died in a hidden tab, whose ticks come a minute apart, after a few', () => {
    const calls = silentTicks(
      true,
      0,
      [1, 2, 3, 4, 5, 6].map((minute) => minute * 60_000),
    );
    expect(calls).toEqual(['wait', 'wait', 'wait', 'wait', 'wait', 'stopped']);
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
        this.fail();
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

  /** Fails, as a worker does whose script throws. */
  fail(): void {
    for (const listener of this.failed) listener();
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
    // Why, each time.
    const restarts: string[] = [];
    const gaveUp: string[] = [];
    client.onRestart((why) => restarts.push(why));
    client.onGaveUp((why) => gaveUp.push(why));
    return { client, made, restarts, gaveUp, asked: () => asked };
  }

  it('restarts a worker that answered once and then hung, 8 s after its answer', async () => {
    const { client, made, restarts } = start('hang');
    // The first ping, at 1 s, is the one it answers.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(1);
    // The tick after the answer hears it; eight more on time hear nothing.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(2);
    expect(made[0]?.ended).toBe(true);
    expect(made[1]?.ended).toBe(false);
    expect(restarts).toEqual(['stopped']);
    // The fresh worker answers, so it is kept.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(2);
    expect(restarts).toHaveLength(1);
    client.stop();
  });

  it('keeps a worker whose page stood still for half a minute, more than once', async () => {
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { client, made, restarts, gaveUp } = start('hang');
    const tick = async (after: number): Promise<void> => {
      now += after;
      await vi.advanceTimersByTimeAsync(PING_EVERY);
    };
    await tick(PING_EVERY);
    // Late ticks one after another, and nothing heard at them: the answers wait behind them.
    for (let late = 0; late < 5; late += 1) await tick(30_000);
    expect(made).toHaveLength(1);
    // Then the page is itself again: what is left of the 8 s, on time, and no answer.
    for (let onTime = 0; onTime < 3; onTime += 1) await tick(PING_EVERY);
    expect(made).toHaveLength(2);
    expect(restarts).toHaveLength(1);
    expect(gaveUp).toHaveLength(0);
    client.stop();
    clock.mockRestore();
  });

  it('ends a worker that fails after it has spoken, and starts a fresh one with the notice', async () => {
    const { client, made, restarts, gaveUp } = start('pong');
    const heard: FromWorker[] = [];
    client.onMessage((message) => heard.push(message));
    await vi.advanceTimersByTimeAsync(3_500);
    expect(restarts).toHaveLength(0);
    heard.length = 0;
    made[0]?.fail();
    // It is ended at once, and nothing more it says counts.
    expect(made[0]?.ended).toBe(true);
    made[0]?.say({ kind: 'replayed', matches: true });
    client.send({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(PING_EVERY);
    expect(heard).toEqual([]);
    expect(made).toHaveLength(2);
    expect(restarts).toEqual(['failed']);
    // What was asked of the run that is gone is not asked of the next.
    expect(made[1]?.sent).not.toContainEqual({ kind: 'pause' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(2);
    expect(gaveUp).toHaveLength(0);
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
    expect(gaveUp).toEqual(['not-started']);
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

  /** Each worker in turn speaks as it is made, and fails when it has lived this long, in milliseconds. */
  async function liveAndFail(
    { made }: { readonly made: readonly StandIn[] },
    lives: readonly number[],
  ): Promise<void> {
    for (const [index, life] of lives.entries()) {
      // A worker that failed is replaced at the next tick.
      while (made.length <= index) await vi.advanceTimersByTimeAsync(100);
      made[index]?.say({ kind: 'pong', id: 0 });
      await vi.advanceTimersByTimeAsync(life);
      made[index]?.fail();
    }
  }

  it('gives up after 3 workers in a row that spoke and failed within 10 s', async () => {
    expect([MOST_SHORT_LIVES, SHORT_LIFE]).toEqual([3, 10_000]);
    const started = start();
    const { client, made, restarts, gaveUp } = started;
    await liveAndFail(started, [300, 4_000, 9_000]);
    expect(restarts).toEqual(['failed', 'failed']);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(made).toHaveLength(3);
    expect(made.every((worker) => worker.ended)).toBe(true);
    expect(gaveUp).toEqual(['kept-failing']);
    expect(restarts).toHaveLength(2);
    client.stop();
  });

  it('counts afresh after a worker that lived 10 s', async () => {
    const started = start();
    const { client, made, restarts, gaveUp } = started;
    await liveAndFail(started, [300, 300, 10_000, 300, 300, 10_000]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(restarts).toHaveLength(6);
    expect(made).toHaveLength(7);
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
