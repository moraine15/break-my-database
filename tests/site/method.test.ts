import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { downFor, recordedPicture, workedHistory } from '../../src/build/method.ts';
import { campaign, whatItFound } from '../../src/content/campaign.ts';
import { SEEDS_TRIED_ON_ENGINE, SEEDS_WITHOUT_A_FAILURE } from '../../src/content/cases.ts';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import { createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import { createRng } from '../../src/engine/kernel/rng.ts';
import { KEYS } from '../../src/engine/kv/store.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import { STRETCH } from '../../src/lab/first-screen.ts';
import { validHistory, withImpossibleRead } from '../engine/check/drawn.ts';

// What the build works out for the method page, and the numbers in its words that no value of the
// code gives: each is held to the line of the source it was read from.

describe('the worked history', { timeout: 60_000 }, () => {
  it('is the four operations on key z that show the stale read, in the order they were asked', () => {
    expect(workedHistory().rows).toEqual([
      {
        client: 'c1',
        asked: '1.627772',
        operation: 'write z = 293',
        answered: '1.652120',
        answer: 'written',
      },
      {
        client: 'c3',
        asked: '2.041467',
        operation: 'write z = 391',
        answered: '2.276191',
        answer: 'written',
      },
      {
        client: 'c4',
        asked: '2.217016',
        operation: 'read z',
        answered: '2.228848',
        answer: '293',
      },
      {
        client: 'c4',
        asked: '2.290750',
        operation: 'read z',
        answered: '2.297680',
        answer: '293',
      },
    ]);
  });

  it('ends with the checker’s own sentence', () => {
    const { key, writer, old, sentence } = workedHistory();
    expect(key).toBe('z');
    expect(writer).toBe('c3');
    expect(old).toBe('293');
    expect(sentence).toBe(
      'c4 read z\u00a0=\u00a0293 at 2.297680\u00a0s, after c3’s write of z\u00a0=\u00a0391 had been acknowledged at 2.276191\u00a0s.',
    );
  });

  it('stops the build for a run that tells another story', () => {
    const { description } = KNOWN_RUNS['forget-the-vote'];
    expect(() => workedHistory(description)).toThrow('the worked history of the method page');
  });
});

describe('the recorded run on the method page and the home page', { timeout: 60_000 }, () => {
  it('is drawn for as long as the live picture shows, and said to have held every check', () => {
    const { picture, checks } = recordedPicture();
    expect(picture.to - picture.from).toBe(STRETCH);
    expect(checks).toBe(
      'No acknowledged write lost in this run, and one order explains every answer.',
    );
    const run = createRun(recordedRun().description);
    run.runUntil(recordedRun().until);
    const { violations, linearizable } = run.verdict();
    expect([violations, linearizable.kind]).toEqual([[], 'linearizable']);
  });

  it('opens in the Lab where the picture starts, before the leader is cut off', () => {
    const { from, href } = recordedPicture();
    const read = decodeRunLink(href.replace('/lab#r=', ''));
    if (!read.ok) throw new Error(read.reason);
    const { description, events, fingerprint } = read.link;
    const run = createRun(description, { trace: false });
    for (let event = 0; event < events; event += 1) run.step();
    expect(run.fingerprint()).toBe(fingerprint);
    expect(run.now()).toBeGreaterThanOrEqual(from);
    expect(run.now()).toBeLessThan(description.interventions[0]?.at ?? 0);
  });
});

describe('what the pages and the README say of the last campaign', () => {
  const said = (failed: number, undecided: number): string =>
    whatItFound({ ...campaign, failed, undecided });

  it('is that nothing failed only when nothing did, and how many were not decided', () => {
    expect(said(0, 0)).toBe(
      'It broke no rule, and every history could be explained by one order of its operations.',
    );
    expect(said(0, 1_200)).toBe(
      'It broke no rule, and every history but 1,200, which the checker did not decide, could be explained by one order of its operations.',
    );
    expect(said(3, 0)).toBe('In 3 of its seeds a run failed.');
    expect(said(1, 2)).toBe(
      'In 1 of its seeds a run failed, and the checker did not decide 2 of the histories.',
    );
  });
});

// What was measured on an engine that is gone says nothing of this one.
describe('the measurements that no test repeats', () => {
  it('has a campaign of the engine as it is', () => {
    expect(
      campaign.engineVersion,
      'the home page, the method page and the README print what a campaign on another engine found: run `node tools/fuzz.ts --seeds 10000 --record src/content/campaign.json` again (20 to 30 minutes)',
    ).toBe(ENGINE_VERSION);
  });

  it('tried the three bugs that random faults miss on the engine as it is', () => {
    const missed = Object.entries(KNOWN_RUNS).flatMap(([bug, { found }]) =>
      found.by === 'directed' ? [bug] : [],
    );
    const again = missed.map(
      (bug) => `node tools/hunt.ts --bug ${bug} --seeds ${String(SEEDS_WITHOUT_A_FAILURE)}`,
    );
    expect(
      SEEDS_TRIED_ON_ENGINE,
      `the case pages, the method page and the README say what random faults missed on another engine: run these again, then set the version beside the number in src/content/cases.ts:\n${again.join('\n')}`,
    ).toBe(ENGINE_VERSION);
  });
});

it('the server that forgets its vote is down for 1.4 ms', () => {
  expect(downFor()).toBe('1.4');
});

it('five of the eight bugs were hunted, and failed by seed 2; the other three were aimed at', () => {
  const found = Object.values(KNOWN_RUNS).map((known) => known.found);
  const seeds = found.flatMap((each) => (each.by === 'hunt' ? [each.seedsTried] : []));
  expect([found.length, seeds.length, Math.max(...seeds)]).toEqual([8, 5, 2]);
  const aimed = Object.entries(KNOWN_RUNS).filter(([, known]) => known.found.by === 'directed');
  expect(aimed.map(([bug]) => bug).sort()).toEqual([
    'count-old-terms',
    'forget-the-vote',
    'trust-the-clock',
  ]);
});

it('all but one of the 300 drawn histories have a read to give an impossible answer to', () => {
  // Drawn as tests/engine/check/linearizable.test.ts draws them, from the same seed.
  const rng = createRng({ high: 21, low: 21 }, 'clients');
  const changed = Array.from({ length: 300 }, () =>
    withImpossibleRead(validHistory(rng, 40, KEYS)),
  );
  expect(changed.filter((history) => history !== null)).toHaveLength(299);
});

/** Each file, and the lines of it that a sentence of the page repeats in words. */
const REPEATED: Readonly<Record<string, readonly string[]>> = {
  'src/engine/kernel/network.ts': [
    'DROP_ODDS = { numerator: 1, denominator: 50 }',
    'DOUBLE_ODDS = { numerator: 1, denominator: 100 }',
    'LATE_ODDS = { numerator: 1, denominator: 20 }',
    'LATE_MIN = 10_000',
    'LATE_MAX = 100_000',
  ],
  'src/engine/kernel/rng.ts': [
    "type Stream = 'network' | 'timers' | 'clients' | 'chaos' | 'faults'",
  ],
  'tests/engine/raft/properties.test.ts': ['ROUNDS = 100', 'STEPS = 400'],
  'tests/engine/check/linearizable.test.ts': [
    'createRng({ high: 21, low: 21 }',
    'withImpossibleRead(validHistory(rng, 40, KEYS))',
    'round < 300',
    'round < 2_000',
  ],
  'tests/engine/record/link.test.ts': [
    'never throws for 20,000 strings of random letters',
    'never throws for 20,000 strings of random bytes, nor for 20,000 random bodies',
    'never throws for 100,000 valid links changed a little',
  ],
  '.github/workflows/ci.yml': [
    'branches: [main]',
    'pull_request:',
    'node tools/fuzz.ts --seconds 90',
  ],
  '.github/workflows/fuzz.yml': ['41 2 * * *', 'node tools/fuzz.ts --seconds 1500'],
  '.github/workflows/live-check.yml': ['deployment_status:', '17 3 * * 1'],
};

it.each(Object.entries(REPEATED))('%s still says what the page repeats', (file, lines) => {
  const text = readFileSync(file, 'utf8');
  for (const line of lines) expect(text).toContain(line);
});
