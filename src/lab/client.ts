import type { FromWorker, ToWorker } from './protocol.ts';

// The page's side of the worker: it makes the worker through the one Trusted Types policy the
// site allows, passes on what the worker says, and watches that it still answers.
//
// A worker that has spoken and then stays silent is ended and a fresh one started in its place,
// and the page is told. A worker that never comes up (its file is slow or missing, it fails as it
// starts, or it cannot be made) is a failed start: the page is not told, and what it sent is sent
// again to the next worker. After MOST_FAILED_STARTS in a row the client gives up, so that a
// worker that cannot load is not fetched again for as long as the tab is open.

export interface LabClient {
  send(message: ToWorker): void;
  /** Called for every message from the worker, in order. */
  onMessage(listener: (message: FromWorker) => void): void;
  /** Called when the worker was ended because it stopped answering; a fresh one is already running. */
  onRestart(listener: () => void): void;
  /** Called once when no worker would start and the client stopped trying; nothing more comes. */
  onGaveUp(listener: () => void): void;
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
export const SILENCE = 4_000;
/** How long a new worker has for its first answer: its file may come over a slow link. */
export const FIRST_ANSWER = 15_000;
/** How many workers in a row may fail to start before the client stops trying. */
export const MOST_FAILED_STARTS = 3;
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
  /** When the page began to wait on it: when it was made, or the last tick that heard it. */
  readonly since: number;
}

/**
 * The watchdog's decision at a tick, and when the page has been waiting since. The silence is
 * counted from the last tick that heard the worker, not from its last message: a hidden tab's
 * timer may come a minute late, and the worker's answer to the tick before is not its silence.
 */
export function judge(
  watch: Watch,
  now: number,
): { readonly call: 'wait' | 'stopped' | 'never-started'; readonly since: number } {
  if (watch.heard) {
    return { call: 'wait', since: now };
  }
  if (now - watch.since >= (watch.spoke ? SILENCE : FIRST_ANSWER)) {
    return { call: watch.spoke ? 'stopped' : 'never-started', since: watch.since };
  }
  return { call: 'wait', since: watch.since };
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
  const restarted: (() => void)[] = [];
  const gaveUp: (() => void)[] = [];
  // What the page sent since the last worker that spoke, for a worker that replaces a failed start.
  let kept: ToWorker[] = [];
  let worker: LabWorker | null = null;
  let watch: Watch = { spoke: false, heard: false, since: performance.now() };
  let failedStarts = 0;
  let pings = 0;
  let stopped = false;

  /** Makes a worker and gives it what the page sent. A throw is a failed start. */
  function begin(): void {
    watch = { spoke: false, heard: false, since: performance.now() };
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
      if (made === worker && !stopped && !watch.spoke) failedStart();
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

  function tryAgain(): void {
    if (failedStarts >= MOST_FAILED_STARTS) {
      giveUp();
      return;
    }
    begin();
  }

  function giveUp(): void {
    end();
    for (const listener of gaveUp) listener();
  }

  function end(): void {
    stopped = true;
    clearInterval(watchdog);
    worker?.terminate();
    worker = null;
  }

  const watchdog = setInterval(() => {
    if (worker === null) {
      // The last worker could not be made: the next tick is the next try.
      tryAgain();
      return;
    }
    const now = performance.now();
    const judged = judge(watch, now);
    watch = { ...watch, heard: false, since: judged.since };
    if (judged.call === 'never-started') {
      // A fresh worker, if there is one, is first asked at the next tick.
      failedStart();
      return;
    }
    if (judged.call === 'stopped') {
      worker.terminate();
      failedStarts = 0;
      kept = [];
      begin();
      for (const listener of restarted) listener();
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
