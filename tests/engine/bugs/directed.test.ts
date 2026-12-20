import { describe, expect, it } from 'vitest';
import { KNOWN_RUNS } from '../../../src/engine/search/known.ts';
import { aimAtCountOldTerms, aimAtForgetTheVote, aimAtTrustTheClock } from './directed.ts';

// The directed runs in src/engine/search/known.ts are data; these are the scripts that made them.
// If the engine changes how a run goes, a script builds another description, and this says so.
describe('the runs aimed at the bugs random faults miss', { timeout: 60_000 }, () => {
  it('builds the known run of "count-old-terms" from seed 1', () => {
    expect(aimAtCountOldTerms(1)).toEqual(KNOWN_RUNS['count-old-terms'].description);
  });

  it('builds the known run of "forget-the-vote" from seed 14', () => {
    expect(aimAtForgetTheVote(14)).toEqual(KNOWN_RUNS['forget-the-vote'].description);
  });

  it('builds the known run of "trust-the-clock" from seed 67', () => {
    expect(aimAtTrustTheClock(67)).toEqual(KNOWN_RUNS['trust-the-clock'].description);
  });
});
