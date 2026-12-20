import type { FromWorker, ToWorker } from './protocol.ts';
import { createSession } from './session.ts';

// The worker that runs the database: a thin shell around one session. A message from the page is
// taken and worked on at once; while the session is busy it works again every TICK milliseconds.
// Each call of `work` stays within one slice, so a `pause` or a `cancel` is always answered soon.

// The project's types are the page's, where `self` is a window: what a worker's scope has that
// this file uses.
interface WorkerScope {
  addEventListener(type: 'message', listener: (event: { readonly data: ToWorker }) => void): void;
  postMessage(message: FromWorker): void;
}

const TICK = 12;

const scope = self as unknown as WorkerScope;
const session = createSession();
let last = performance.now();
let waiting: ReturnType<typeof setTimeout> | null = null;

function work(): void {
  const now = performance.now();
  for (const message of session.work(now - last)) {
    scope.postMessage(message);
  }
  last = now;
  if (waiting === null && session.busy()) {
    waiting = setTimeout(() => {
      waiting = null;
      work();
    }, TICK);
  }
}

scope.addEventListener('message', (event) => {
  session.take(event.data);
  work();
});
