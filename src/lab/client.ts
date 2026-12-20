import type { FromWorker, ToWorker } from './protocol.ts';

// The page's side of the worker: it makes the worker through the one Trusted Types policy the
// site allows, passes on what the worker says, and watches that it still answers. A worker that
// stays silent is ended and a fresh one started in its place.

export interface LabClient {
  send(message: ToWorker): void;
  /** Called for every message from the worker, in order. */
  onMessage(listener: (message: FromWorker) => void): void;
  /** Called when the worker was ended because it stopped answering; a fresh one is already running. */
  onRestart(listener: () => void): void;
  stop(): void;
}

/** As much of a worker as the client uses, so that a test can stand in for one. */
export interface LabWorker {
  postMessage(message: ToWorker): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: { readonly data: FromWorker }) => void): void;
}

/** The name of the one policy, as the content policy's `trusted-types` names it. */
export const POLICY = 'lab-worker';
/** How often the client asks the worker whether it still answers, in milliseconds. */
export const PING_EVERY = 1_000;
/** How long a worker may stay silent after being asked before it is ended, in milliseconds. */
export const SILENCE = 4_000;

/** The policy's rule: the site's own worker file, exactly as the bundler named it, and nothing else. */
export function onlyTheWorker(workerUrl: string): (input: string) => string {
  return (input) => {
    if (input !== workerUrl) {
      throw new TypeError(`${POLICY} makes only the Lab's worker, not ${input}`);
    }
    return input;
  };
}

/** Whether a worker the page has waited on since `since` has stopped answering by `now`. */
export function stoppedAnswering(since: number, now: number): boolean {
  return now - since >= SILENCE;
}

// Trusted Types are not in the compiler's DOM types yet: the little of them this file uses.
interface TrustedTypes {
  createPolicy(
    name: string,
    rules: { createScriptURL: (input: string) => string },
  ): { createScriptURL(input: string): unknown };
}

// The policy, made at most once: a second policy of the same name is refused under the header.
let madeBy: ((input: string) => unknown) | null = null;

/** The worker's address as the browser takes it: through the policy where there is one. */
function scriptUrl(workerUrl: string): unknown {
  if (madeBy === null) {
    const factory = (globalThis as { trustedTypes?: TrustedTypes }).trustedTypes;
    if (factory === undefined) {
      madeBy = (input) => input;
    } else {
      const policy = factory.createPolicy(POLICY, { createScriptURL: onlyTheWorker(workerUrl) });
      madeBy = (input) => policy.createScriptURL(input);
    }
  }
  return madeBy(workerUrl);
}

function moduleWorker(workerUrl: string): LabWorker {
  // A TrustedScriptURL where the browser has them; the compiler's types know only strings.
  return new Worker(scriptUrl(workerUrl) as string, { type: 'module' });
}

/** `workerUrl` is the site's own worker file, as the bundler names it. */
export function startLab(
  workerUrl: string,
  makeWorker: (workerUrl: string) => LabWorker = moduleWorker,
): LabClient {
  const heard: ((message: FromWorker) => void)[] = [];
  const restarted: (() => void)[] = [];
  let worker = begin();
  // The silence is counted from the first time the page asked and heard nothing since, so a page
  // whose timers the browser held back (a hidden tab) never takes its own sleep for the worker's.
  let answered = false;
  let since = performance.now();
  let pings = 0;
  let stopped = false;

  function begin(): LabWorker {
    const made = makeWorker(workerUrl);
    made.addEventListener('message', (event) => {
      if (made !== worker || stopped) return;
      answered = true;
      for (const listener of heard) listener(event.data);
    });
    return made;
  }

  const watchdog = setInterval(() => {
    const now = performance.now();
    if (answered) {
      answered = false;
      since = now;
    } else if (stoppedAnswering(since, now)) {
      worker.terminate();
      worker = begin();
      since = now;
      for (const listener of restarted) listener();
    }
    pings += 1;
    worker.postMessage({ kind: 'ping', id: pings });
  }, PING_EVERY);

  return {
    send(message) {
      if (!stopped) worker.postMessage(message);
    },
    onMessage(listener) {
      heard.push(listener);
    },
    onRestart(listener) {
      restarted.push(listener);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(watchdog);
      worker.terminate();
    },
  };
}
