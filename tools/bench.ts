// Measures how fast the database runs: whole runs with chaos on, start to end, on this machine.
// Run i uses seed i, so every machine measures the same runs, and the first run's fingerprint
// shows that plain Node computed the same run as the tests did.
import { parseArgs } from 'node:util';
import { MAX_RUN_MICROS } from '../src/engine/kernel/sim.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';

const USAGE = 'usage: node tools/bench.ts [--runs <1 to 1000>]';
const DEFAULT_RUNS = 20;
const MAX_RUNS = 1000;

/** The number of runs the command line asks for, or undefined if it is anything else. */
function runsAsked(args: string[]): number | undefined {
  let given: string[] | undefined;
  try {
    // An unknown option, a missing value or a stray word.
    given = parseArgs({ args, options: { runs: { type: 'string', multiple: true } } }).values.runs;
  } catch {
    return undefined;
  }
  if (given === undefined) {
    return DEFAULT_RUNS;
  }
  // Said twice is not an answer.
  return given.length === 1 ? wholeNumber(given[0], 1, MAX_RUNS) : undefined;
}

const runs = runsAsked(ownArguments(process.argv.slice(2)));
if (runs === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  let events = 0;
  let firstPrint = 0;
  const started = performance.now();
  for (let seed = 1; seed <= runs; seed += 1) {
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: seed },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    events += run.events();
    if (seed === 1) {
      firstPrint = run.fingerprint();
    }
  }
  const milliseconds = performance.now() - started;
  // A clock that did not move would give a speed of Infinity; one microsecond is below its reach.
  const seconds = Math.max(milliseconds, 0.001) / 1000;
  console.log(
    `${String(runs)} runs, ${String(events)} events, ${String(Math.round(milliseconds))} ms`,
  );
  console.log(`${String(Math.floor(events / seconds))} events per second`);
  console.log(`first run ${firstPrint.toString(16).padStart(8, '0')}`);
}
