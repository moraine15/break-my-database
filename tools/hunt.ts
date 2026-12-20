// Hunts for a seed that fails with a planted bug on (or with none, `--bug none`), with chaos on,
// then shrinks the failing run to the fewest faults it finds that still fail, and says how the
// smallest run fails (a checker's failure keeps its shape; its time and values may differ),
// whether message chaos is still on, and its faults.
// The seed it names is one `node tools/trace.ts --seed n --bug <name>` prints. Random faults miss
// some bugs; for those it says where a run aimed at the bug is (src/engine/search/known.ts).
import { parseArgs } from 'node:util';
import { faultText, invariantWords, seconds } from '../src/engine/record/print.ts';
import { CHAOS, SERVERS } from '../src/engine/run.ts';
import type { PlantedBug } from '../src/engine/run.ts';
import { createHunt } from '../src/engine/search/hunt.ts';
import type { Failure, Hunt } from '../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../src/engine/search/known.ts';
import { createShrink } from '../src/engine/search/shrink.ts';
import type { Shrink } from '../src/engine/search/shrink.ts';
import { ownArguments, wholeNumber } from './arguments.ts';
import { LAST_SEED, noFailureIn, parseBug, parseSeed, seedInBothForms } from './seeds.ts';

const USAGE =
  'usage: node tools/hunt.ts --bug <name, or none> [--seeds <1 to 100000>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>] [--shrink <0 to 2000>]';
const MAX_SEEDS = 100_000;
const MAX_SHRINK = 2_000;

interface Asked {
  readonly bug: PlantedBug | null;
  readonly seeds: number;
  readonly from: number;
  readonly shrink: number;
}

/** The hunt the command line asks for, or undefined if it asks for anything else. */
function huntAsked(args: string[]): Asked | undefined {
  let values: { bug?: string[]; seeds?: string[]; from?: string[]; shrink?: string[] };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        bug: { type: 'string', multiple: true },
        seeds: { type: 'string', multiple: true },
        from: { type: 'string', multiple: true },
        shrink: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const { bug: bugs = [], seeds = ['1000'], from = ['1'], shrink = ['300'] } = values;
  // A bug is required, and anything said twice is not an answer.
  if (bugs.length !== 1 || seeds.length !== 1 || from.length !== 1 || shrink.length !== 1) {
    return undefined;
  }
  const bug = bugs[0] === 'none' ? null : parseBug(bugs[0]);
  const count = wholeNumber(seeds[0], 1, MAX_SEEDS);
  const first = parseSeed(from[0]);
  const runs = wholeNumber(shrink[0], 0, MAX_SHRINK);
  if (
    bug === undefined ||
    count === undefined ||
    first === undefined ||
    runs === undefined ||
    first + count - 1 > LAST_SEED
  ) {
    return undefined;
  }
  return { bug, seeds: count, from: first, shrink: runs };
}

/** What went wrong, as the line after the seed says it. */
function failureText(failure: Failure): string {
  if (failure.kind === 'not-linearizable') {
    return failure.sentence;
  }
  const rule = invariantWords(failure.invariant);
  return `broke a rule at ${seconds(failure.at)} s: ${rule}: ${failure.detail}`;
}

/** The text of whatever stopped the engine: an assertion is an Error. */
function stopText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs the hunt to its end; false if the engine stopped, which it has said. */
function hunted(hunt: Hunt, from: number): boolean {
  try {
    // One seed a turn, and the hunt is done after its budget.
    while (!hunt.done()) {
      hunt.next();
    }
  } catch (error) {
    // The engine never catches: an impossible state stops the run, and that is a finding too.
    const seed = seedInBothForms(from + hunt.tried());
    console.log(
      `seed ${seed} after ${String(hunt.tried() + 1)} seeds stopped the engine: ${stopText(error)}`,
    );
    process.exitCode = 1;
    return false;
  }
  return true;
}

/**
 * Shrinks to the end of the budget and prints the smallest run: how it fails, whether message chaos
 * is on, and its faults. Says so if a run stops the engine.
 */
function shrunk(shrink: Shrink): void {
  let stopped: string | undefined;
  try {
    // One run a turn, and the shrinking is done after its budget.
    while (!shrink.done()) {
      shrink.next();
    }
  } catch (error) {
    stopped = stopText(error);
  }
  const { faults, failsBy, runs, description, failure } = shrink.best();
  console.log(
    `smallest so far: ${String(faults)} faults, fails by ${seconds(failsBy)} s, after ${String(runs)} runs`,
  );
  console.log(failureText(failure));
  console.log(`message chaos ${description.chaos.messages ? 'on' : 'off'}`);
  for (const { at, fault } of description.interventions) {
    console.log(`${seconds(at)}  ${faultText(fault, SERVERS)}`);
  }
  if (stopped !== undefined) {
    console.log(`a run while shrinking stopped the engine: ${stopped}`);
  }
}

function hunt({ bug, seeds, from, shrink }: Asked): void {
  const search = createHunt({ plantedBug: bug, chaos: CHAOS, from, seeds });
  if (!hunted(search, from)) {
    return;
  }
  const found = search.found();
  if (found === undefined) {
    console.log(noFailureIn(search.tried(), search.undecided()));
    if (bug !== null && KNOWN_RUNS[bug].found.by === 'directed') {
      console.log(`a run aimed at this bug is known: node tools/trace.ts --known ${bug}`);
    }
    return;
  }
  process.exitCode = 1;
  const seed = seedInBothForms(found.description.seed.low);
  console.log(`seed ${seed} after ${String(search.tried())} seeds: ${failureText(found.failure)}`);
  if (shrink > 0) {
    shrunk(createShrink(found.description, found.failure, shrink));
  }
}

const asked = huntAsked(ownArguments(process.argv.slice(2)));
if (asked === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  hunt(asked);
}
