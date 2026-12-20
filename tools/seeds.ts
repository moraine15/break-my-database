// What the three tools share about seeds. Seed n is { high: 0, low: n }: a tool takes it written
// as a plain whole number (2621507554) or as the site prints it (9C41-07E2), and prints both.
import { seedText } from '../src/engine/record/print.ts';
import { ENGINE_VERSION } from '../src/engine/run.ts';
import type { Chaos, PlantedBug, RunDescription } from '../src/engine/run.ts';
import { wholeNumber } from './arguments.ts';

export const LAST_SEED = 0xffff_ffff;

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

/** Seed n from "2621507554" or "9C41-07E2" (either letter case); undefined for anything else. */
export function parseSeed(text: string | undefined): number | undefined {
  if (text !== undefined && /^[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}$/.test(text)) {
    return Number.parseInt(text.replace('-', ''), 16);
  }
  return wholeNumber(text, 0, LAST_SEED);
}
