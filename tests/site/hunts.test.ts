import { describe, expect, it } from 'vitest';
import { casePage } from '../../src/build/cases.ts';
import { FAULTS_LEFT_TODAY } from '../../src/content/cases.ts';
import { CHAOS, PLANTED_BUGS } from '../../src/engine/run.ts';
import { createHunt, failureOf } from '../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import { createShrink } from '../../src/engine/search/shrink.ts';
import type { Shrunk } from '../../src/engine/search/shrink.ts';
import { SHRINK_RUNS } from '../../src/lab/session.ts';

// The pages of the five bugs that random faults find say at which seed the hunt found each, and how
// many faults were left when it had cut the run down. This is that hunt: `node tools/hunt.ts --bug
// <name>`, from seed 1 and with its budget of 300 runs. About ten seconds for the five together.

const HUNTED = PLANTED_BUGS.filter((bug) => KNOWN_RUNS[bug].found.by === 'hunt');
/** The one whose known run was cut down by an earlier version. */
const EARLIER = 'read-from-memory';

/** The hunt from seed 1 to the first seed that fails, and that run cut down as far as it goes. */
function hunted(plantedBug: (typeof HUNTED)[number]): { tried: number; best: Shrunk } {
  const hunt = createHunt({ plantedBug, chaos: CHAOS, from: 1, seeds: 5 });
  while (!hunt.done()) hunt.next();
  const found = hunt.found();
  if (found === undefined) throw new Error(`no seed from 1 to 5 fails with "${plantedBug}"`);
  const shrink = createShrink(found.description, found.failure, SHRINK_RUNS);
  while (!shrink.done()) shrink.next();
  return { tried: hunt.tried(), best: shrink.best() };
}

describe('the hunt for each bug that random faults find', { timeout: 60_000 }, () => {
  it.each(HUNTED.filter((bug) => bug !== EARLIER))('finds and cuts down the run of "%s"', (bug) => {
    const { description, found } = KNOWN_RUNS[bug];
    const { tried, best } = hunted(bug);
    expect(found).toEqual({ by: 'hunt', seedsTried: tried });
    expect(best.description).toEqual(description);
    const left = description.interventions.length;
    expect(casePage(bug).told.found).toContain(
      `It found this one at seed ${String(tried)}, then cut the run down to ${String(left)} fault${left === 1 ? '' : 's'}`,
    );
  });

  it(`finds the seed of "${EARLIER}", and stops at more faults than its known run has`, () => {
    const { description, found } = KNOWN_RUNS[EARLIER];
    const { tried, best } = hunted(EARLIER);
    expect(found).toEqual({ by: 'hunt', seedsTried: tried });
    expect(best.faults).toBe(FAULTS_LEFT_TODAY);
    expect(description.interventions).toHaveLength(1);
    expect(casePage(EARLIER).told.found).toBe(
      'The hunt runs seed after seed with random faults. It found this one at seed 1. Cut down, the run here has 1 fault, the split, on a network that still loses, doubles and delays messages. An earlier version of the hunt went that way; today’s stops at 4 faults, where no single fault can be left out.',
    );
    // Without any one of them the run does not fail at all.
    const { interventions } = best.description;
    for (const fault of interventions) {
      const fewer = interventions.filter((each) => each !== fault);
      expect(failureOf({ ...best.description, interventions: fewer })).toBeUndefined();
    }
  });
});
