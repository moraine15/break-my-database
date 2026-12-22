import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import { seedText } from '../../src/engine/record/print.ts';
import { createRun } from '../../src/engine/run.ts';
import { failureOf } from '../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import {
  CUT_AT,
  CUT_ROOM,
  ELECTED,
  eventsBefore,
  folderAsked,
  healthyRun,
  openingLink,
} from '../../tools/record-demo.ts';

// The parts that need no browser. Nothing here records a video.

describe('the command line of the demo video', () => {
  const root = resolve('.');

  it('writes to a folder git ignores, or to one outside the repository that is named', () => {
    expect(folderAsked([])).toBe('test-results/demo');
    expect(folderAsked(['../demo'], root)).toBe('../demo');
    const whole = resolve(root, '../demo');
    expect(folderAsked([whole], root)).toBe(whole);
  });

  it('takes no folder of the repository, and nothing else', () => {
    const refused = [
      ['.'],
      ['docs'],
      [resolve(root, 'public')],
      ['..demo'],
      ['a', 'b'],
      ['--help'],
      [''],
    ];
    for (const args of refused) {
      expect(folderAsked(args, root), args.join(' ')).toBeUndefined();
    }
  });
});

describe('the run of the demo video', { timeout: 60_000 }, () => {
  it('opens as the home page’s seed, with no fault, no bug and one leader', () => {
    const decoded = decodeRunLink(openingLink());
    if (!decoded.ok) throw new Error(decoded.reason);
    const { description, events, fingerprint } = decoded.link;
    expect(seedText(description.seed)).toBe('9C41-07E2');
    expect(description).toEqual(healthyRun());
    expect(description).toMatchObject({ plantedBug: null, interventions: [] });
    const run = createRun(description, { trace: false });
    while (run.events() < events) run.step();
    expect(run.fingerprint()).toBe(fingerprint);
    expect(run.now()).toBeLessThan(CUT_AT * 1_000_000);
    expect(run.cluster().filter(({ state }) => state === 'leader')).toHaveLength(1);
  });

  it('elects the same server wherever in its time the click comes', () => {
    const run = createRun(healthyRun(), { trace: false });
    run.runUntil(micros(CUT_AT * 1_000_000));
    const last = CUT_AT * 1_000_000 + CUT_ROOM * 1_000;
    const elected: string[] = [];
    while (run.now() <= last) {
      const here = run.snapshot();
      const old = run.cluster().find(({ state }) => state === 'leader');
      if (old === undefined) throw new Error('nobody leads');
      expect(old.node).toBe(3);
      run.inject({ kind: 'isolate', node: old.node });
      const next = () =>
        run.cluster().find(({ state, term }) => state === 'leader' && term > old.term);
      while (next() === undefined) run.step();
      elected.push(`n${String((next()?.node ?? NaN) + 1)}`);
      run.restore(here);
      run.step();
    }
    expect(elected.length).toBeGreaterThan(5);
    expect(new Set(elected)).toEqual(new Set([ELECTED]));
    // What the README says of the still, for whoever cannot see it.
    expect(readFileSync('README.md', 'utf8')).toContain(
      `the leader n4 is cut off and ${ELECTED} is elected.](docs/demo.png)`,
    );
  });

  it('goes back to before the planted bug’s first fault', () => {
    const { description } = KNOWN_RUNS['trust-the-clock'];
    const run = createRun(description, { trace: false });
    const events = eventsBefore();
    while (run.events() < events) run.step();
    const [first] = description.interventions;
    expect(run.now()).toBeLessThan(first?.at ?? 0);
    expect(run.now()).toBeLessThan(failureOf(description)?.at ?? 0);
    expect(run.verdict()).toMatchObject({
      violations: [],
      linearizable: { kind: 'linearizable' },
    });
  });
});
