import { seedText } from '../engine/record/print.ts';
import { CALM, ENGINE_VERSION } from '../engine/run.ts';
import type { RunDescription } from '../engine/run.ts';
import { startLab } from './client.ts';
import type { FromWorker } from './protocol.ts';
import workerUrl from './worker.ts?worker&url';

// The Lab page's script. It starts the worker with a fresh run, or the run in the address after
// "#r=", and once the worker answers, the still sentence under the finding gives way to the live
// state in one line. If no worker will start, the still sentence stays.

const RESTARTED = 'The simulation stopped answering and was restarted.';

/** A fresh run: calm, no bug, no fault, and a seed of 32 random bits, so its id reads XXXX-XXXX. */
function fresh(): RunDescription {
  const [low = 0] = crypto.getRandomValues(new Uint32Array(1));
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug: null,
    chaos: CALM,
    seed: { high: 0, low },
    interventions: [],
  };
}

/** A time in microseconds as seconds to the hundredth that has passed: 1204500 is "1.20". */
function hundredths(time: number): string {
  const counted = Math.floor(time / 10_000);
  return `${String(Math.floor(counted / 100))}.${String(counted % 100).padStart(2, '0')}`;
}

function line(run: string, state: Extract<FromWorker, { kind: 'state' }>): string {
  const doing = state.playing ? 'playing' : 'paused';
  const events = `${state.events.toLocaleString('en')} ${state.events === 1 ? 'event' : 'events'}`;
  return `Run ${run}, ${doing} at ${hundredths(state.now)} s, ${events}.`;
}

const status = document.getElementById('lab-status');
if (status !== null) {
  const still = status.textContent;
  const lab = startLab(workerUrl);
  let run = '';
  let notice = '';

  /** What the page asks for at its start, and again after a restart: the run in the address, or a fresh one. */
  const begin = (): void => {
    const link = location.hash.startsWith('#r=') ? location.hash.slice('#r='.length) : null;
    lab.send(link === null ? { kind: 'start', description: fresh() } : { kind: 'open', link });
  };

  lab.onMessage((message) => {
    if (message.kind === 'started') {
      run = seedText(message.description.seed);
    } else if (message.kind === 'state' && run !== '') {
      // The restart is said on the first line of the run that replaced it, and then not again.
      status.textContent = `${notice}${line(run, message)}`;
      notice = '';
    }
  });
  lab.onRestart(() => {
    notice = `${RESTARTED} `;
    run = '';
    begin();
  });
  // No worker would start: the page is the still page again, with its own sentence.
  lab.onGaveUp(() => {
    status.textContent = still;
  });

  begin();
}
