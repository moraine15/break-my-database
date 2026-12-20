// Prints one run of the database as text, one line per event of its trace, then how far it got
// and its fingerprint, and last whether one order of its operations explains every answer. Seed n
// is the same seed the fuzz command names; `--bug <name>` makes every server make that planted mistake.
import { parseArgs } from 'node:util';
import { unreachable } from '../src/engine/assert.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { seconds, traceLine } from '../src/engine/record/print.ts';
import { CALM, CHAOS, createRun, SERVERS } from '../src/engine/run.ts';
import type { PlantedBug, Run, Verdict } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';
import { describeSeed, fingerprintText, parseBug, parseSeed } from './seeds.ts';

const USAGE =
  'usage: node tools/trace.ts --seed <0 to 4294967295, or 0000-0000 to FFFF-FFFF> [--calm] [--until <1 to 120>] [--bug <name>]';
const LAST_SECOND = 120;
const MICROS_PER_SECOND = 1_000_000;

interface Asked {
  readonly seed: number;
  readonly calm: boolean;
  readonly until: number;
  readonly bug: PlantedBug | null;
}

/** The run the command line asks for, or undefined if it asks for anything else. */
function runAsked(args: string[]): Asked | undefined {
  let values: { seed?: string[]; calm?: boolean[]; until?: string[]; bug?: string[] };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seed: { type: 'string', multiple: true },
        calm: { type: 'boolean', multiple: true },
        until: { type: 'string', multiple: true },
        bug: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const {
    seed: seeds = [],
    calm: calms = [],
    until: untils = [String(LAST_SECOND)],
    bug: bugs = [],
  } = values;
  // A seed is required, and anything said twice is not an answer.
  if (seeds.length !== 1 || untils.length !== 1 || calms.length > 1 || bugs.length > 1) {
    return undefined;
  }
  const calm = calms.length === 1;
  const seed = parseSeed(seeds[0]);
  const until = wholeNumber(untils[0], 1, LAST_SECOND);
  const bug = bugs.length === 0 ? null : parseBug(bugs[0]);
  return seed === undefined || until === undefined || bug === undefined
    ? undefined
    : { seed, calm, until, bug };
}

/** The checker's answer as the last line: "linearizable", or why not in one sentence. */
function linearizability({ linearizable, explanation }: Verdict): string {
  switch (linearizable.kind) {
    case 'linearizable':
      return 'linearizable';
    case 'violation':
      return explanation?.sentence ?? 'not linearizable';
    case 'undecided':
      return 'could not be decided within the budget';
    default:
      return unreachable(linearizable);
  }
}

function trace({ seed, calm, until, bug }: Asked): void {
  let run: Run | undefined;
  let stopped: string | undefined;
  try {
    run = createRun(describeSeed(seed, calm ? CALM : CHAOS, bug));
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
    const print = fingerprintText(run.fingerprint());
    lines.push(`${String(run.events())} events to ${seconds(run.now())} s, fingerprint ${print}`);
    lines.push(linearizability(run.verdict()));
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
