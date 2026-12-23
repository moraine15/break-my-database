// What the three tools share about seeds. Seed n is { high: 0, low: n }: a tool takes it written
// as a plain whole number (2621507554) or as the site prints it (9C41-07E2), and prints both.
import { seedText } from '../src/engine/record/print.ts';
import { ENGINE_VERSION, PLANTED_BUGS } from '../src/engine/run.ts';
import type { Chaos, PlantedBug, RunDescription } from '../src/engine/run.ts';
import { LAST_SEED } from '../src/engine/search/hunt.ts';
import { wholeNumber } from './arguments.ts';

export { LAST_SEED };

/** Seed n's run, with no fault from outside. */
export function describeSeed(
  n: number,
  chaos: Chaos,
  plantedBug: PlantedBug | null,
): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug,
    chaos,
    seed: { high: 0, low: n },
    interventions: [],
  };
}

/** A fingerprint as eight hex digits: "583dea73". */
export function fingerprintText(value: number): string {
  return value.toString(16).padStart(8, '0');
}

/** "2621507554 (9C41-07E2)". */
export function seedInBothForms(n: number): string {
  return `${String(n)} (${seedText({ high: 0, low: n })})`;
}

/**
 * The line a search of `tried` seeds ends with when none failed; `undecided` of them the checker
 * could not decide.
 */
export function noFailureIn(tried: number, undecided: number): string {
  const all = `no failure in ${String(tried)} seeds`;
  return undecided === 0
    ? all
    : `${all} (${String(undecided)} not decided within the checker's budget)`;
}

/** A planted bug by its name, as in "read-from-memory"; undefined for anything else. */
export function parseBug(text: string | undefined): PlantedBug | undefined {
  return PLANTED_BUGS.find((name) => name === text);
}

/** Seed n from "2621507554" or "9C41-07E2" (either letter case); undefined for anything else. */
export function parseSeed(text: string | undefined): number | undefined {
  if (text !== undefined && /^[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}$/.test(text)) {
    return Number.parseInt(text.replace('-', ''), 16);
  }
  return wholeNumber(text, 0, LAST_SEED);
}
