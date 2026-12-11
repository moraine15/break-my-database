// Measures how fast the kernel runs: whole runs of the chatter, start to end, on this machine.
// Run i uses seed i, so every machine measures the same runs, and the first run's fingerprint
// shows that plain Node computed the same run as the tests did.
import { parseArgs } from 'node:util';
import { createChatter, runToEnd } from '../tests/support/chatter.ts';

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
  const [runs] = given;
  if (given.length !== 1 || runs === undefined || !/^[1-9][0-9]*$/.test(runs)) {
    return undefined;
  }
  const count = Number(runs);
  return count <= MAX_RUNS ? count : undefined;
}

const runs = runsAsked(process.argv.slice(2));
if (runs === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  let events = 0;
  let firstPrint = 0;
  const started = performance.now();
  for (let run = 1; run <= runs; run += 1) {
    const chatter = createChatter({
      seed: { high: 0, low: run },
      chaos: true,
      interventions: [],
      servers: 5,
      clients: 4,
    });
    runToEnd(chatter);
    events += chatter.sim.events();
    if (run === 1) {
      firstPrint = chatter.sim.fingerprint();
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
