import type { FromWorker, ToWorker } from './protocol.ts';

// The page's side of the worker: it makes the worker through the one Trusted Types policy the
// site allows, passes on what the worker says, and watches that it still answers.
//
// A worker that has spoken and then stays silent, or fails, is ended and a fresh one started in its
// place, and the page is told. A worker that never comes up (its file is slow or missing, it fails as it
// starts, or it cannot be made) is a failed start: the page is not told, and what it sent is sent
// again to the next worker. After MOST_FAILED_STARTS in a row the client gives up, so that a
// worker that cannot load is not fetched again for as long as the tab is open. It gives up too
// after MOST_SHORT_LIVES workers in a row that spoke and were ended within SHORT_LIFE.

/** Why a worker that had spoken was ended: it stayed silent, or an error came from it. */
export type Ended = 'stopped' | 'failed';
/** Why no worker runs any more: none would start, or one after another was ended soon after it spoke. */
export type GaveUp = 'not-started' | 'kept-failing';
/** What a page says of a restart. */
export const RESTARTED: Record<Ended, string> = {
  stopped: 'The simulation stopped answering and was restarted.',
  failed: 'The simulation failed and was restarted.',
};

export interface LabClient {
  send(message: ToWorker): void;
  /** Called for every message from the worker, in order. */
  onMessage(listener: (message: FromWorker) => void): void;
  /** Called when a worker that had spoken was ended, and why; a fresh one is already running. */
  onRestart(listener: (why: Ended) => void): void;
  /** Called once when the client stopped trying, and why; nothing more comes. */
  onGaveUp(listener: (why: GaveUp) => void): void;
  stop(): void;
}

/** As much of a worker as the client uses, so that a test can stand in for one. */
export interface LabWorker {
  postMessage(message: ToWorker): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: { readonly data: FromWorker }) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
}

/** The name of the one policy, as the content policy's `trusted-types` names it. */
export const POLICY = 'lab-worker';
/** How often the client asks the worker whether it still answers, in milliseconds. */
export const PING_EVERY = 1_000;
/** How long a worker that has spoken may stay silent before it is ended, in milliseconds. */
export const SILENCE = 8_000;
/** How long a new worker has for its first answer: its file may come over a slow link. */
export const FIRST_ANSWER = 15_000;
/** How many workers in a row may fail to start before the client stops trying. */
export const MOST_FAILED_STARTS = 3;
/** A worker that spoke and was ended before it was this old, in milliseconds, had a short life. */
export const SHORT_LIFE = 10_000;
/** How many workers in a row may have a short life before the client stops trying. */
export const MOST_SHORT_LIVES = 3;
/**
 * The most a tick adds to a worker's silence, in milliseconds. A tick that comes later than that was
 * late itself: the page's own timer stood still, in a hidden tab or on a busy machine, and the
 * worker's answer to the tick before may be waiting behind it.
 */
const MOST_A_TICK = 1.5 * PING_EVERY;
/** The most messages kept for the next worker while none has spoken; the rest are dropped. */
const MOST_KEPT = 256;

/** The policy's rule: the site's own worker file, exactly as the bundler named it, and nothing else. */
export function onlyTheWorker(workerUrl: string): (input: string) => string {
  return (input) => {
    if (input !== workerUrl) {
      throw new TypeError(`${POLICY} makes only the Lab's worker, not ${input}`);
    }
    return input;
  };
}

/** What the watchdog knows at a tick. */
export interface Watch {
  /** The worker has spoken at least once. */
  readonly spoke: boolean;
  /** A message came from it since the last tick. */
  readonly heard: boolean;
  /** How long nothing was heard, in milliseconds, up to the last tick. */
  readonly silent: number;
  /** When the last tick came; before the first, when the worker was made. */
  readonly tick: number;
}

/**
 * The watchdog's decision at a tick, and how long the worker has been silent by then. The silence is
 * counted in ticks that came on time: each adds the time since the last one, but never more than
 * MOST_A_TICK, so a page whose own timer was late does not take that for the worker's silence.
 */
export function judge(
  watch: Watch,
  now: number,
): { readonly call: 'wait' | 'stopped' | 'never-started'; readonly silent: number } {
  if (watch.heard) {
    return { call: 'wait', silent: 0 };
  }
  const silent = watch.silent + Math.min(now - watch.tick, MOST_A_TICK);
  if (silent < (watch.spoke ? SILENCE : FIRST_ANSWER)) {
    return { call: 'wait', silent };
  }
  return { call: watch.spoke ? 'stopped' : 'never-started', silent };
}

/**
 * Where a `trace-batch` goes in the trace a page holds (`held` entries): what is past the page's
 * end is new, from `skip` on; a batch the page holds whole adds nothing. A batch never starts past
 * the page's end (protocol.ts); one that does means entries between were lost, and the page must
 * not draw on with a hole in its trace.
 */
export function placeBatch(
  held: number,
  first: number,
  count: number,
): { readonly kind: 'new'; readonly skip: number } | { readonly kind: 'held' | 'gap' } {
  if (first > held) {
    return { kind: 'gap' };
  }
  return first + count > held ? { kind: 'new', skip: held - first } : { kind: 'held' };
}

// Trusted Types are not in the compiler's DOM types yet: the little of them this file uses.
interface TrustedTypes {
  createPolicy(
    name: string,
    rules: { createScriptURL: (input: string) => string },
  ): { createScriptURL(input: string): unknown };
}

// The policy, made at most once: a second policy of the same name is refused under the header.
// It serves the one worker file a page has, the first it was asked for.
let madeBy: ((input: string) => unknown) | null = null;

/** The worker's address as the browser takes it: through the policy, or its rule where there is none. */
function scriptUrl(workerUrl: string): unknown {
  if (madeBy === null) {
    const factory = (globalThis as { trustedTypes?: TrustedTypes }).trustedTypes;
    if (factory === undefined) {
      madeBy = onlyTheWorker(workerUrl);
    } else {
      const policy = factory.createPolicy(POLICY, { createScriptURL: onlyTheWorker(workerUrl) });
      madeBy = (input) => policy.createScriptURL(input);
    }
  }
  return madeBy(workerUrl);
}

function moduleWorker(workerUrl: string): LabWorker {
  // A TrustedScriptURL where the browser has them; the compiler's types know only strings.
  // The built file is one self-contained script, which runs as a module as well; `astro dev`
  // serves the same import as an ES module, which runs only as one. So it starts as a module.
  return new Worker(scriptUrl(workerUrl) as string, { type: 'module' });
}

/** `workerUrl` is the site's own worker file, as the bundler names it. */
export function startLab(
  workerUrl: string,
  makeWorker: (workerUrl: string) => LabWorker = moduleWorker,
): LabClient {
  const heard: ((message: FromWorker) => void)[] = [];
  const restarted: ((why: Ended) => void)[] = [];
  const gaveUp: ((why: GaveUp) => void)[] = [];
  // What the page sent since the last worker that spoke, for a worker that replaces a failed start.
  let kept: ToWorker[] = [];
  let worker: LabWorker | null = null;
  let watch: Watch = { spoke: false, heard: false, silent: 0, tick: performance.now() };
  // The worker failed after it had spoken: it is ended, and the next tick starts a fresh one.
  let failed = false;
  let failedStarts = 0;
  // When the worker was made, and how many that had spoken had a short life, in a row.
  let madeAt = 0;
  let shortLives = 0;
  let pings = 0;
  let stopped = false;

  /** Makes a worker and gives it what the page sent. A throw is a failed start. */
  function begin(): void {
    madeAt = performance.now();
    watch = { spoke: false, heard: false, silent: 0, tick: madeAt };
    let made: LabWorker;
    try {
      made = makeWorker(workerUrl);
    } catch {
      worker = null;
      failedStarts += 1;
      return;
    }
    worker = made;
    made.addEventListener('message', (event) => {
      if (made !== worker || stopped) return;
      if (!watch.spoke) {
        failedStarts = 0;
        kept = [];
      }
      watch = { ...watch, spoke: true, heard: true };
      for (const listener of heard) listener(event.data);
    });
    made.addEventListener('error', () => {
      if (made !== worker || stopped) return;
      if (!watch.spoke) {
        failedStart();
        return;
      }
      // An error of the engine: what the worker says after it is not to be trusted. The fresh one
      // waits for the tick, so that a run that fails at once is not started over and over at speed.
      made.terminate();
      worker = null;
      failed = true;
      countLife();
    });
    for (const message of kept) made.postMessage(message);
  }

  /** Ends a worker that did not come up, and makes another unless that was one too many. */
  function failedStart(): void {
    worker?.terminate();
    worker = null;
    failedStarts += 1;
    tryAgain();
  }

  /** A worker that had spoken ends now: one more short life in a row, or none. */
  function countLife(): void {
    shortLives = performance.now() - madeAt < SHORT_LIFE ? shortLives + 1 : 0;
  }

  function tryAgain(): void {
    if (failedStarts >= MOST_FAILED_STARTS) {
      giveUp('not-started');
      return;
    }
    begin();
  }

  function giveUp(why: GaveUp): void {
    end();
    for (const listener of gaveUp) listener(why);
  }

  function end(): void {
    stopped = true;
    clearInterval(watchdog);
    worker?.terminate();
    worker = null;
  }

  /** A fresh worker in place of one that had spoken, and the page is told; none after too many. */
  function restart(why: Ended): void {
    if (shortLives >= MOST_SHORT_LIVES) {
      giveUp('kept-failing');
      return;
    }
    worker?.terminate();
    failed = false;
    failedStarts = 0;
    kept = [];
    begin();
    for (const listener of restarted) listener(why);
  }

  const watchdog = setInterval(() => {
    if (failed) {
      restart('failed');
      return;
    }
    if (worker === null) {
      // The last worker could not be made: the next tick is the next try.
      tryAgain();
      return;
    }
    const now = performance.now();
    const judged = judge(watch, now);
    watch = { ...watch, heard: false, silent: judged.silent, tick: now };
    if (judged.call === 'never-started') {
      // A fresh worker, if there is one, is first asked at the next tick.
      failedStart();
      return;
    }
    if (judged.call === 'stopped') {
      countLife();
      restart('stopped');
      return;
    }
    pings += 1;
    worker.postMessage({ kind: 'ping', id: pings });
  }, PING_EVERY);

  begin();

  return {
    send(message) {
      if (stopped) return;
      if (!watch.spoke && kept.length < MOST_KEPT) kept.push(message);
      worker?.postMessage(message);
    },
    onMessage(listener) {
      heard.push(listener);
    },
    onRestart(listener) {
      restarted.push(listener);
    },
    onGaveUp(listener) {
      gaveUp.push(listener);
    },
    stop() {
      if (!stopped) end();
    },
  };
}
