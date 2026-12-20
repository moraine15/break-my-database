// Prints one run of the database as text, one line per event of its trace, and then how far it
// got and its fingerprint. Seed n is { high: 0, low: n }, the same seed the fuzz command names.
import { parseArgs } from 'node:util';
import { micros } from '../src/engine/kernel/units.ts';
import { seconds, traceLine } from '../src/engine/record/print.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION, SERVERS } from '../src/engine/run.ts';
import type { Run } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';

const USAGE = 'usage: node tools/trace.ts --seed <0 to 4294967295> [--calm] [--until <1 to 120>]';
const LAST_SEED = 0xffff_ffff;
const LAST_SECOND = 120;
const MICROS_PER_SECOND = 1_000_000;

interface Asked {
  readonly seed: number;
  readonly calm: boolean;
  readonly until: number;
}

/** The run the command line asks for, or undefined if it asks for anything else. */
function runAsked(args: string[]): Asked | undefined {
  let values: { seed?: string[]; calm?: boolean[]; until?: string[] };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seed: { type: 'string', multiple: true },
        calm: { type: 'boolean', multiple: true },
        until: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const { seed: seeds = [], calm: calms = [], until: untils = [String(LAST_SECOND)] } = values;
  // A seed is required, and anything said twice is not an answer.
  if (seeds.length !== 1 || untils.length !== 1 || calms.length > 1) {
    return undefined;
  }
  const calm = calms.length === 1;
  const seed = wholeNumber(seeds[0], 0, LAST_SEED);
  const until = wholeNumber(untils[0], 1, LAST_SECOND);
  return seed === undefined || until === undefined ? undefined : { seed, calm, until };
}

function trace({ seed, calm, until }: Asked): void {
  let run: Run | undefined;
  let stopped: string | undefined;
  try {
    run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: calm ? CALM : CHAOS,
      seed: { high: 0, low: seed },
      interventions: [],
    });
    run.runUntil(micros(until * MICROS_PER_SECOND));
  } catch (error) {
    // The engine never catches: an impossible state stops the run, and the lines before it show how.
    stopped = error instanceof Error ? error.message : String(error);
  }
  const lines = (run?.trace() ?? []).map((event) => traceLine(event, SERVERS));
  if (stopped !== undefined) {
    lines.push(`stopped: ${stopped}`);
    process.exitCode = 1;
  } else if (run !== undefined) {
    const print = run.fingerprint().toString(16).padStart(8, '0');
    lines.push(`${String(run.events())} events to ${seconds(run.now())} s, fingerprint ${print}`);
  }
  // One write: a whole run is over a hundred thousand lines.
  console.log(lines.join('\n'));
}

const asked = runAsked(ownArguments(process.argv.slice(2)));
if (asked === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  trace(asked);
}
