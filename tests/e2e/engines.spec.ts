import { expect, test } from '@playwright/test';
import type { Page, Worker } from '@playwright/test';
import { recordedRun } from '../../src/build/recorded-run.ts';
import type { InvariantName } from '../../src/engine/check/invariants.ts';
import { decodeRunLink, encodeRunLink } from '../../src/engine/record/link.ts';
import { seedText } from '../../src/engine/record/print.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { RunDescription, Verdict } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import { verdictRows, verdictSaid } from '../../src/lab/tables.ts';

// The one file that runs in Chromium, Firefox and WebKit (playwright.config.ts): the same
// description gives the same run in each of them as in Node, to the last event, with the same
// verdict, and the Lab starts its worker under the real content policy in each. A page with a block
// of structured data keeps to that policy in each of them too.

const ANOTHER_VERSION =
  'This link was made by another version of the engine. The replay below is what this version computes.';

function chaosRun(low: number, plantedBug: RunDescription['plantedBug']): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug,
    chaos: CHAOS,
    seed: { high: 0, low },
    interventions: [],
  };
}

const RUNS: readonly {
  readonly name: string;
  readonly description: RunDescription;
  /** What the checker finds in its answers. */
  readonly answers: Verdict['linearizable']['kind'];
  /** The first of the five rules it breaks, or null for none. */
  readonly breaks: InvariantName | null;
}[] = [
  {
    name: 'a run with chaos on',
    description: chaosRun(0x9c41_07e3, null),
    answers: 'linearizable',
    breaks: null,
  },
  {
    name: 'a run with chaos on and a planted bug',
    description: chaosRun(1, 'read-from-memory'),
    answers: 'violation',
    breaks: null,
  },
  {
    name: 'the recorded run, played on to its end',
    description: recordedRun().description,
    answers: 'linearizable',
    breaks: null,
  },
  {
    name: 'the known run of a planted bug that breaks a rule',
    description: KNOWN_RUNS['forget-the-vote'].description,
    answers: 'linearizable',
    breaks: 'one-leader-per-term',
  },
];

/** The run as Node computes it, to its end. */
function computedHere(description: RunDescription): {
  readonly at: { readonly events: number; readonly fingerprint: number };
  readonly verdict: Verdict;
} {
  const run = createRun(description, { trace: false });
  // Ends by itself: 120 simulated seconds or 60,000 events.
  while (run.step());
  return {
    at: { events: run.events(), fingerprint: run.fingerprint() },
    verdict: run.verdict(),
  };
}

/** The page's list under "Verdict", read back into the rows it was made from. */
async function verdictShown(page: Page): Promise<unknown[]> {
  return page.locator('#lab-verdict-list > li').evaluateAll((items) =>
    items.map((item) => {
      const state = item.querySelector('.lab-state');
      const checked = state?.querySelector('.lab-checked .num')?.textContent;
      return {
        name: item.querySelector('span')?.textContent,
        // The state's own words, without the count of answers before them.
        state: state?.lastChild?.textContent,
        detail: item.querySelector('.lab-detail')?.textContent ?? null,
        broken: item.classList.contains('is-broken'),
        checked: checked === undefined ? null : Number(checked),
      };
    }),
  );
}

/** What the page did that it should not: a console message, an error, a violation of the policy. */
interface Watched {
  readonly problems: readonly string[];
  /** The names of the Trusted Types policies the page made, or null where there are none to make. */
  policies(): Promise<string[] | null>;
}

/** Watches the page from before its first script. */
async function watch(page: Page): Promise<Watched> {
  const problems: string[] = [];
  page.on('console', (message) => problems.push(`${message.type()}: ${message.text()}`));
  page.on('pageerror', (error) => problems.push(`error: ${error.message}`));
  await page.exposeFunction('__violated', (directive: string) => {
    problems.push(`policy violation: ${directive}`);
  });
  await page.addInitScript(() => {
    interface Factory {
      createPolicy: (name: string, rules: unknown) => unknown;
    }
    const seen = window as unknown as {
      __violated: (directive: string) => void;
      __policies: string[] | null;
      trustedTypes?: Factory;
    };
    addEventListener('securitypolicyviolation', (event) => {
      seen.__violated(event.violatedDirective);
    });
    seen.__policies = null;
    if ('trustedTypes' in window && seen.trustedTypes !== undefined) {
      const made: string[] = [];
      seen.__policies = made;
      const prototype = Object.getPrototypeOf(seen.trustedTypes) as Factory;
      const real = Reflect.get(prototype, 'createPolicy');
      prototype.createPolicy = function (this: Factory, name, rules) {
        made.push(name);
        return real.call(this, name, rules);
      };
    }
  });
  return {
    problems,
    policies: () =>
      page.evaluate(() => (window as unknown as { __policies: string[] | null }).__policies),
  };
}

test('the Lab starts its worker under the content policy, with Trusted Types or without', async ({
  page,
  browser,
  browserName,
}) => {
  const watched = await watch(page);
  const workers: Worker[] = [];
  page.on('worker', (worker) => workers.push(worker));

  await page.goto('/lab');
  await expect(page.locator('#lab-status')).toHaveText(
    /^Run [0-9A-F]{4}-[0-9A-F]{4}, playing at 1\/20 speed: /,
    { timeout: 15_000 },
  );
  await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: 15_000 });
  expect(workers).toHaveLength(1);
  // Asked now, not when the worker was made: Firefox tells the test its address a little later.
  expect(new URL(workers[0]?.url() ?? '', page.url()).pathname).toMatch(/^\/_astro\/[\w-]+\.js$/);

  // Which way the worker's address went: through the one named policy, or its rule alone.
  const policies = await watched.policies();
  const way =
    policies === null ? 'no Trusted Types, by the rule alone' : 'Trusted Types, by the policy';
  console.log(`${browserName} ${browser.version()}: ${way}`);
  if (policies !== null) expect(policies).toEqual(['lab-worker']);
  expect(watched.problems).toEqual([]);
});

test('a page with structured data, code and pictures breaks no rule of the content policy', async ({
  page,
}) => {
  const watched = await watch(page);
  await page.goto('/cases/trust-the-clock');
  await expect(page.locator('pre').first()).toBeVisible();
  await expect(page.getByRole('img', { name: /^The trace of run/ }).first()).toBeVisible();
  // The block is data: it is there to be read, whole, and the policy that stops every script
  // written into a page has nothing to say about it.
  const block = page.locator('script[type="application/ld+json"]');
  await expect(block).toHaveCount(1);
  const data = JSON.parse((await block.textContent()) ?? '') as { '@graph': { '@type': string }[] };
  expect(data['@graph'].map((item) => item['@type'])).toEqual(['Article', 'BreadcrumbList']);
  expect(watched.problems).toEqual([]);
});

for (const { name, description, answers, breaks } of RUNS) {
  // A link with a wrong fingerprint shows that the page compares, and that the link it gives back
  // holds what this browser computed: it can only have got the right one by running the run.
  for (const made of ['right', 'wrong'] as const) {
    test(`${name} is the run Node computes, opened from a link with the ${made} fingerprint`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const { at: here, verdict } = computedHere(description);
      expect(verdict.linearizable.kind).toBe(answers);
      expect(verdict.violations[0]?.invariant ?? null).toBe(breaks);
      const link = encodeRunLink({
        description,
        events: here.events,
        fingerprint: made === 'right' ? here.fingerprint : (here.fingerprint ^ 1) >>> 0,
      });
      const watched = await watch(page);
      const started = performance.now();
      await page.goto(`/lab#r=${link}`);
      // A run that ends by its time is "paused" at its last event: only one step more would find
      // that nothing is left. One that ends by its count of events is "finished" there.
      await expect(page.locator('#lab-status')).toHaveText(
        new RegExp(
          `^Run ${seedText(description.seed)}, (paused|finished) at .*, ${here.events.toLocaleString('en')} events\\.$`,
        ),
        { timeout: 90_000 },
      );
      const took = Math.round(performance.now() - started);
      const copy = page.getByRole('button', { name: 'Copy link' });
      await expect(copy).toBeEnabled();
      await expect(page.locator('#lab-note')).toHaveText(made === 'right' ? '' : ANOTHER_VERSION);

      // The checker's answer: the five rules, how many answers were checked, and the outcome.
      await expect(page.locator('#lab-verdict')).toHaveText(verdictSaid(verdict).badge);
      expect(await verdictShown(page)).toEqual(verdictRows(verdict));

      await copy.click();
      await expect(page.locator('#lab-copy-said')).not.toBeEmpty();
      const address = page.url();
      const given = decodeRunLink(address.slice(address.indexOf('#r=') + 3));
      if (!given.ok) throw new Error(given.reason);
      test.info().annotations.push({
        type: 'fingerprint',
        description: `Node ${here.fingerprint.toString(16)}, browser ${given.link.fingerprint.toString(16)}, ${String(here.events)} events, opened and replayed in ${String(took)} ms`,
      });
      expect(given.link).toEqual({ description, ...here });
      expect(watched.problems).toEqual([]);
    });
  }
}
