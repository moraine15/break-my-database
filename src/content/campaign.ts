import recorded from './campaign.json' with { type: 'json' };

// The last campaign of random faults: `node tools/fuzz.ts --record src/content/campaign.json`
// writes it when the campaign is over, whatever it found.

export interface Campaign {
  /** The day it ended, in UTC: "2026-12-23". */
  readonly day: string;
  /** As a plain number: its seeds are this one and those that follow it. */
  readonly firstSeed: number;
  readonly seeds: number;
  readonly events: number;
  /** The clients' operations that got an answer. */
  readonly operations: number;
  /** Seeds that broke a rule, whose answers no one order explains, or that stopped the engine. */
  readonly failed: number;
  /** Seeds whose history the checker could not decide within its budget. */
  readonly undecided: number;
  readonly engineVersion: number;
}

export const campaign: Campaign = recorded;

const grouped = (count: number): string => count.toLocaleString('en');

/** What a campaign found, in a sentence that stands after its size: the pages and the README say it. */
export function whatItFound({ failed, undecided }: Campaign): string {
  if (failed > 0) {
    const left =
      undecided === 0
        ? ''
        : `, and the checker did not decide ${grouped(undecided)} of the histories`;
    return `In ${grouped(failed)} of its seeds a run failed${left}.`;
  }
  const but =
    undecided === 0 ? '' : ` but ${grouped(undecided)}, which the checker did not decide,`;
  return `It broke no rule, and every history${but} could be explained by one order of its operations.`;
}
