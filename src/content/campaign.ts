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
