// Prints one run of the database as text, one line per event of its trace, then how far it got
// and its fingerprint, which of the rules inside the servers were broken, and last whether one order
// of its operations explains every answer: a run can break a rule and its clients hear nothing.
// Seed n is the same seed the fuzz command names; `--bug <name>` makes every server make that
// planted mistake. `--known <name>` runs the one run known to show that planted bug
// (src/engine/search/known.ts).
import { parseArgs } from 'node:util';
import { unreachable } from '../src/engine/assert.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { invariantWords, seconds, traceLine } from '../src/engine/record/print.ts';
import { CALM, CHAOS, createRun, SERVERS } from '../src/engine/run.ts';
import type { Run, RunDescription, Verdict } from '../src/engine/run.ts';
import { KNOWN_RUNS } from '../src/engine/search/known.ts';
import { ownArguments, wholeNumber } from './arguments.ts';
import { describeSeed, fingerprintText, parseBug, parseSeed } from './seeds.ts';

const USAGE =
  'usage: node tools/trace.ts --seed <0 to 4294967295, or 0000-0000 to FFFF-FFFF> [--calm] [--until <1 to 120>] [--bug <name>], or --known <name> [--until <1 to 120>]';
const LAST_SECOND = 120;
const MICROS_PER_SECOND = 1_000_000;

interface Asked {
  readonly description: RunDescription;
  readonly until: number;
}

/** The run the command line asks for, or undefined if it asks for anything else. */
function runAsked(args: string[]): Asked | undefined {
  let values: {
    seed?: string[];
    calm?: boolean[];
    until?: string[];
    bug?: string[];
    known?: string[];
  };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seed: { type: 'string', multiple: true },
        calm: { type: 'boolean', multiple: true },
        until: { type: 'string', multiple: true },
        bug: { type: 'string', multiple: true },
        known: { type: 'string', multiple: true },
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
    known: knowns = [],
  } = values;
  // Anything said twice is not an answer.
  if (untils.length !== 1 || calms.length > 1 || bugs.length > 1 || knowns.length > 1) {
    return undefined;
  }
  const until = wholeNumber(untils[0], 1, LAST_SECOND);
  if (until === undefined) {
    return undefined;
  }
  // A known run is its own description: it takes no seed, chaos or bug.
  if (knowns.length === 1) {
    const known = parseBug(knowns[0]);
    return known === undefined || seeds.length > 0 || calms.length > 0 || bugs.length > 0
      ? undefined
      : { description: KNOWN_RUNS[known].description, until };
  }
  // Otherwise a seed is required.
  if (seeds.length !== 1) {
    return undefined;
  }
  const seed = parseSeed(seeds[0]);
  const bug = bugs.length === 0 ? null : parseBug(bugs[0]);
  return seed === undefined || bug === undefined
    ? undefined
    : { description: describeSeed(seed, calms.length === 1 ? CALM : CHAOS, bug), until };
}

/**
 * The rules that were broken, each at its first time: "1 rule broken: one leader per term, at
 * 0.168318 s".
 */
function rulesBroken({ violations }: Verdict): string {
  if (violations.length === 0) {
    return 'no rule broken';
  }
  const named = violations.map(
    ({ invariant, at }) => `${invariantWords(invariant)}, at ${seconds(at)} s`,
  );
  return `${String(named.length)} ${named.length === 1 ? 'rule' : 'rules'} broken: ${named.join('; ')}`;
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

function trace({ description, until }: Asked): void {
  let run: Run | undefined;
  let stopped: string | undefined;
  try {
    run = createRun(description);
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
    const verdict = run.verdict();
    lines.push(rulesBroken(verdict), linearizability(verdict));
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
