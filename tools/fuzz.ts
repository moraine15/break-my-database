// Runs many seeds of the database with chaos on, each to its end, and stops at the first one that
// breaks a rule or stops the engine with an assertion. Seed n is { high: 0, low: n }, so a seed
// it names is one `node tools/trace.ts --seed n` prints.
import { parseArgs } from 'node:util';
import { MAX_RUN_MICROS } from '../src/engine/kernel/sim.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { invariantWords, seconds } from '../src/engine/record/print.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../src/engine/run.ts';
import type { Run } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';

const USAGE = 'usage: node tools/fuzz.ts [--seeds <1 to 100000>] [--from <0 to 4294967295>]';
const MAX_SEEDS = 100_000;
const LAST_SEED = 0xffff_ffff;

interface Asked {
  readonly seeds: number;
  readonly from: number;
}

/** The seeds the command line asks for, or undefined if it asks for anything else. */
function seedsAsked(args: string[]): Asked | undefined {
  let values: { seeds?: string[]; from?: string[] };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seeds: { type: 'string', multiple: true },
        from: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const { seeds = ['100'], from = ['1'] } = values;
  // Said twice is not an answer.
  if (seeds.length !== 1 || from.length !== 1) {
    return undefined;
  }
  const count = wholeNumber(seeds[0], 1, MAX_SEEDS);
  const first = wholeNumber(from[0], 0, LAST_SEED);
  if (count === undefined || first === undefined || first + count - 1 > LAST_SEED) {
    return undefined;
  }
  return { seeds: count, from: first };
}

/** The line that says which rule a run broke first, if it broke one. */
function brokenRule(name: string, run: Run): string | undefined {
  const [violation] = run.verdict().violations;
  if (violation === undefined) {
    return undefined;
  }
  const rule = invariantWords(violation.invariant);
  return `${name} broke a rule at ${seconds(violation.at)} s: ${rule}: ${violation.detail}`;
}

/** The run of one seed to its end, or the lines that say what went wrong in it. */
function runSeed(seed: number): { readonly run: Run } | { readonly found: readonly string[] } {
  const name = `seed ${String(seed)}`;
  let run: Run | undefined;
  try {
    run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: seed },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
  } catch (error) {
    // The engine never catches: an impossible state stops the run, and that is a finding too.
    // A rule the run broke before it stopped is reported first: it is what went wrong first.
    const message = error instanceof Error ? error.message : String(error);
    const stopped = `${name} stopped after ${String(run?.events() ?? 0)} events: ${message}`;
    const broken = run === undefined ? undefined : brokenRule(name, run);
    return { found: broken === undefined ? [stopped] : [broken, stopped] };
  }
  const broken = brokenRule(name, run);
  return broken === undefined ? { run } : { found: [broken] };
}

function fuzz({ seeds, from }: Asked): void {
  let events = 0;
  let answered = 0;
  for (let seed = from; seed < from + seeds; seed += 1) {
    const outcome = runSeed(seed);
    if ('found' in outcome) {
      for (const line of outcome.found) {
        console.log(line);
      }
      console.log(`see it with: node tools/trace.ts --seed ${String(seed)}`);
      process.exitCode = 1;
      return;
    }
    events += outcome.run.events();
    answered += outcome.run.operations().filter((operation) => operation.result !== null).length;
  }
  console.log(
    `${String(seeds)} seeds from ${String(from)}, ${String(events)} events, ${String(answered)} operations answered`,
  );
  console.log('no rule broken');
}

const asked = seedsAsked(ownArguments(process.argv.slice(2)));
if (asked === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  fuzz(asked);
}
