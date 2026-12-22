import type { FromWorker, ToWorker } from './protocol.ts';
import { createSession } from './session.ts';

// The worker that runs the database: a thin shell around one session. A message from the page is
// taken and worked on at once. While the session is busy the shell works again: every TICK
// milliseconds while a run plays, which keeps time with the clock; and for a hunt, or while it looks
// for the moment of a failure, which have no clock to keep, one slice after another for about HURRY milliseconds, then again as soon as the
// messages that came in between are taken. Each call of `work` stays within one slice, so a
// `pause` or a `cancel` is always answered soon.

// The project's types are the page's, where `self` is a window: what a worker's scope has that
// this file uses.
interface WorkerScope {
  addEventListener(type: 'message', listener: (event: { readonly data: ToWorker }) => void): void;
  postMessage(message: FromWorker): void;
}

const TICK = 12;
const HURRY = 10;

const scope = self as unknown as WorkerScope;
const session = createSession();
// A message to itself comes behind the page's and without a timer's least wait of 4 ms.
const again = new MessageChannel();
let last = performance.now();
let waiting = false;

function work(): void {
  const began = performance.now();
  let now = began;
  // The clock ends it: one slice past HURRY at most.
  do {
    for (const message of session.work(now - last)) {
      scope.postMessage(message);
    }
    last = now;
    now = performance.now();
  } while (session.hurried() && now - began < HURRY);
  if (waiting || !session.busy()) {
    return;
  }
  waiting = true;
  if (session.hurried()) {
    again.port2.postMessage(null);
  } else {
    setTimeout(goOn, TICK);
  }
}

function goOn(): void {
  waiting = false;
  work();
}

again.port1.onmessage = goOn;

scope.addEventListener('message', (event) => {
  session.take(event.data);
  work();
});
