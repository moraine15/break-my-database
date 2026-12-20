import { seedText } from '../engine/record/print.ts';
import { CALM, ENGINE_VERSION } from '../engine/run.ts';
import type { RunDescription } from '../engine/run.ts';
import { startLab } from './client.ts';
import type { FromWorker } from './protocol.ts';
import workerUrl from './worker.ts?worker&url';

// The Lab page's script. It starts the worker with a fresh run, or the run in the address after
// "#r=", and once the worker answers, the still sentence under the finding gives way to the live
// state in one line.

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
  const lab = startLab(workerUrl);
  let run = '';
  let notice = '';

  lab.onMessage((message) => {
    if (message.kind === 'started') {
      run = seedText(message.description.seed);
    } else if (message.kind === 'state' && run !== '') {
      status.textContent = `${notice}${line(run, message)}`;
    }
  });
  lab.onRestart(() => {
    notice = `${RESTARTED} `;
    run = '';
    lab.send({ kind: 'start', description: fresh() });
  });

  const link = location.hash.startsWith('#r=') ? location.hash.slice('#r='.length) : null;
  lab.send(link === null ? { kind: 'start', description: fresh() } : { kind: 'open', link });
}
