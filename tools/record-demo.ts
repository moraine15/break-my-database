// Records the demo video of the Lab from the built site, as a WebM and one still picture: a healthy
// run, its leader cut off and the election that follows, then a planted bug run to its failure, and
// the run taken back to before it went wrong. It comes out the same on any computer: the page is
// opened with a link to one seed, and each click waits for what the page shows, not for a time. The
// instant of the cut moves by some milliseconds, and the same server is elected wherever it falls.
// The times below are only rests, for whoever watches to read what is there.
// The files go to the folder named, or to one git ignores: the video is too large for the
// repository, and the still is copied to docs/demo.png by hand, once somebody has looked at it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { chromium } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { micros } from '../src/engine/kernel/units.ts';
import type { PlantedBug } from '../src/engine/raft/bugs.ts';
import { encodeRunLink } from '../src/engine/record/link.ts';
import { CALM, createRun } from '../src/engine/run.ts';
import type { RunDescription } from '../src/engine/run.ts';
import { KNOWN_RUNS } from '../src/engine/search/known.ts';
import { ownArguments } from './arguments.ts';
import { describeSeed, parseSeed } from './seeds.ts';

const USAGE = 'usage: node tools/record-demo.ts [<folder outside the repository>]';
/** Git ignores it. The browser tests empty it when they start. */
const DEFAULT_FOLDER = 'test-results/demo';
const VIDEO = 'demo.webm';
const STILL = 'demo.png';

const SIZE = { width: 1280, height: 720 } as const;
/** Of the frames the browser hands to the encoder. The best: a lower one makes the video no smaller. */
const QUALITY = 100;
const FPS = 25;
/** Its own, so that a server left running for the tests is never the one that is filmed. */
const PORT = 4335;

/** The healthy run: the seed of the run the home page shows, with no fault in it yet. */
const SEED = '9C41-07E2';
/** Where the video begins in it, in microseconds: the trace is full by then. */
const BEGIN_AT = 1_880_000;
/**
 * When the leader is cut off, in seconds as the page shows them. Cut off anywhere in the next
 * CUT_ROOM milliseconds, n4 is followed by n5: at 1/20 speed that is most of a second to click in.
 */
export const CUT_AT = 2.02;
export const CUT_ROOM = 45;
/** Who is elected then: the words beside the still in the README say so. */
export const ELECTED = 'n5';
/** Two servers lead at once in its run, and a write that was acknowledged is not read back. */
const BUG: PlantedBug = 'trust-the-clock';
/** Where the run goes back to, in microseconds: just before the faults, with one leader. */
const BACK_TO = 1_990_000;
/**
 * The run of the planted bug plays, out of the picture, while the mistake is read: up to each of
 * these times, in seconds, at the speed beside it. It fails at 2.298 s, which is left to the button.
 * The page can only draw the moments it has heard of, so without this the way back would be blank.
 */
const PLAYED = [
  { until: 2, speed: 'Real time' },
  { until: 2.22, speed: '1/5' },
] as const;

// The rests, in milliseconds.
const REST_FIRST_FRAME = 600;
const REST_ELECTION = 2_000;
const REST_BUG_PANEL = 500;
const REST_MISTAKE = 3_200;
const REST_FAILURE = 4_600;
const REST_BACK = 2_200;

/** How long the pointer takes to a control, and how long a button is held down, in milliseconds. */
const POINTER = 500;
const PRESS = 80;
/** How long the slider takes to where the run goes back to, in milliseconds. */
const WAY_BACK = 2_200;
/** How wide the slider's thumb is, in pixels. */
const THUMB = 16;
/** What stays free above a panel that is scrolled to, in pixels: beside the verdict, the trace's times. */
const ABOVE_BUG = 36;
const ABOVE_VERDICT = 84;

/** How often the page is looked at while something is waited for, and for how long, in milliseconds. */
const LOOK_EVERY = 20;
const LONGEST_WAIT = 30_000;

/**
 * The folder the command line names, or the default one; undefined for anything else, and for a
 * folder of the repository, which holds no video.
 */
export function folderAsked(args: readonly string[], root = resolve('.')): string | undefined {
  const [folder = DEFAULT_FOLDER, ...more] = args;
  if (more.length > 0 || folder === '' || folder.startsWith('-')) return undefined;
  const from = relative(root, resolve(root, folder));
  // On Windows a folder on another drive has no relative path: it stays a whole one.
  const outside = from === '..' || from.startsWith(`..${sep}`) || resolve(from) === from;
  return outside || folder === DEFAULT_FOLDER ? folder : undefined;
}

/**
 * Keeps the browser painting: it hands over a frame only when it has painted one, and may leave out
 * the last before a rest, so a change could be missing for as long as the page then stands still.
 * One pixel in the corner takes turns between two blues that nobody can tell apart.
 */
async function keepPainting(page: Page): Promise<void> {
  await page.evaluate((every) => {
    const pixel = document.createElement('div');
    Object.assign(pixel.style, { position: 'fixed', right: '0', bottom: '0' });
    Object.assign(pixel.style, { width: '1px', height: '1px' });
    document.body.append(pixel);
    let turn = 0;
    setInterval(() => {
      turn = 1 - turn;
      pixel.style.backgroundColor = `rgb(6 43 ${String(137 + turn)})`;
    }, every);
  }, 1_000 / FPS);
}

/** The run the video opens with. */
export function healthyRun(): RunDescription {
  const seed = parseSeed(SEED);
  if (seed === undefined) throw new Error(`"${SEED}" is no seed`);
  return describeSeed(seed, CALM, null);
}

/** The text of the link the video opens: the healthy run, paused where the video begins. */
export function openingLink(): string {
  const description = healthyRun();
  const run = createRun(description, { trace: false });
  run.runUntil(micros(BEGIN_AT));
  return encodeRunLink({ description, events: run.events(), fingerprint: run.fingerprint() });
}

/** How many events the run of the planted bug has had at the moment the video goes back to. */
export function eventsBefore(): number {
  const run = createRun(KNOWN_RUNS[BUG].description, { trace: false });
  run.runUntil(micros(BACK_TO));
  return run.events();
}

/** Waits until `holds` says so, which looks at the page. */
async function until(page: Page, what: string, holds: () => Promise<boolean>): Promise<void> {
  const started = performance.now();
  while (!(await holds())) {
    if (performance.now() - started > LONGEST_WAIT) {
      throw new Error(`the page did not show ${what}`);
    }
    await page.waitForTimeout(LOOK_EVERY);
  }
}

const slider = (page: Page): Locator => page.getByRole('slider', { name: 'Time' });

/** The run's time as the slider says it, in seconds; not a number while it says none. */
async function secondsShown(page: Page): Promise<number> {
  return Number.parseFloat((await slider(page).getAttribute('aria-valuetext')) ?? '');
}

/** Plays the run, or pauses it. The space bar does that only while no control has the keyboard. */
async function playOrPause(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Space');
}

/** Scrolls until a panel's top is `above` pixels under the window's, as a hand would, and waits for the page to rest. */
async function scrollTo(page: Page, heading: string, above: number): Promise<void> {
  const panel = page.locator('section', {
    has: page.getByRole('heading', { name: heading, exact: true }),
  });
  await panel.evaluate((element, free) => {
    const { top } = element.getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + top - free, behavior: 'smooth' });
  }, above);
  let before = -1;
  await until(page, `"${heading}" at rest`, async () => {
    await page.waitForTimeout(5 * LOOK_EVERY);
    const now = await page.evaluate(() => window.scrollY);
    const rests = now === before;
    before = now;
    return rests;
  });
}

/** Holds the place of what is in the window while the list of faults above it grows; gives what lets go. */
async function holdStill(control: Locator): Promise<() => Promise<void>> {
  const held = await control.evaluateHandle((element) => {
    const { top } = element.getBoundingClientRect();
    const hold = { on: true };
    // After the page's own change and before it is painted.
    const look = (): void => {
      if (!hold.on) return;
      const moved = element.getBoundingClientRect().top - top;
      if (moved !== 0) window.scrollBy({ top: moved, behavior: 'instant' });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return hold;
  });
  return () =>
    held.evaluate((hold) => {
      hold.on = false;
    });
}

/**
 * Brings the pointer to a control. The recorder waits out the pointer's way before every action,
 * so it is given none for the actions that follow, which come when they are asked for.
 */
async function pointAt(
  page: Page,
  control: Locator,
  position?: { readonly x: number; readonly y: number },
): Promise<void> {
  const actions = { style: { title: 'display: none' } };
  await page.screencast.showActions({ ...actions, duration: POINTER });
  await control.hover(position === undefined ? {} : { position });
  await page.screencast.showActions({ ...actions, duration: 0 });
}

/** Presses what the pointer is on. */
async function press(page: Page): Promise<void> {
  await page.mouse.down();
  await page.waitForTimeout(PRESS);
  await page.mouse.up();
}

/** Brings the pointer to the slider's thumb. */
async function pointAtThumb(page: Page): Promise<void> {
  const box = await slider(page).boundingBox();
  if (box === null) throw new Error('the slider is not on the page');
  const share = await slider(page).evaluate((element) => {
    const { value, max } = element as HTMLInputElement;
    return Number(value) / Number(max);
  });
  // The thumb stays inside the slider at both ends.
  const x = THUMB / 2 + share * (box.width - THUMB);
  await pointAt(page, slider(page), { x, y: box.height / 2 });
}

/**
 * Takes the slider back to the moment after `events` events, an event at a time by its arrow key.
 * The pointer could not: how far the run went past its failure before the check saw it differs from
 * one computer to the next, and with it how many events a pixel of the slider stands for.
 */
async function goBackTo(page: Page, events: number): Promise<void> {
  const from = Number(await slider(page).inputValue());
  await slider(page).focus();
  const began = performance.now();
  for (let now = from - 1; now >= events; now -= 1) {
    await page.keyboard.press('ArrowLeft');
    const due = began + (WAY_BACK * (from - now)) / (from - events);
    await page.waitForTimeout(Math.max(0, due - performance.now()));
  }
}

/** What the video shows, from its first frame to its last. */
async function play(page: Page, still: string): Promise<void> {
  const cut = page.getByRole('button', { name: 'Cut off the leader' });
  await page.waitForTimeout(REST_FIRST_FRAME);
  await playOrPause(page);
  await pointAt(page, cut);
  await until(page, `${String(CUT_AT)} s`, async () => (await secondsShown(page)) >= CUT_AT);
  await press(page);
  // The one that is cut off goes on believing that it leads.
  const leaders = page
    .getByRole('table', { name: 'Cluster now' })
    .getByRole('row')
    .filter({ hasText: 'leader' });
  await until(page, 'a second leader', async () => (await leaders.count()) === 2);
  if ((await leaders.filter({ hasText: ELECTED }).count()) === 0) {
    throw new Error(`the click came too late, and ${ELECTED} was not elected: record it again`);
  }
  await page.waitForTimeout(REST_ELECTION);
  await page.screenshot({ path: still });

  await scrollTo(page, 'Planted bug', ABOVE_BUG);
  await page.waitForTimeout(REST_BUG_PANEL);
  const choice = page.getByRole('combobox', { name: 'Planted bug' });
  await pointAt(page, choice);
  await choice.selectOption(BUG);
  await page.getByText('This run is known to fail with this bug.').waitFor();
  const letGo = await holdStill(choice);
  const began = performance.now();
  for (const [place, { until: time, speed }] of PLAYED.entries()) {
    await page.getByRole('combobox', { name: 'Speed' }).selectOption({ label: speed });
    if (place === 0) await playOrPause(page);
    await until(page, `${String(time)} s`, async () => (await secondsShown(page)) >= time);
  }
  await playOrPause(page);
  await page.waitForTimeout(Math.max(0, REST_MISTAKE - (performance.now() - began)));
  const toFailure = page.getByRole('button', { name: 'Run to the failure' });
  await pointAt(page, toFailure);
  await press(page);
  const verdict = page.getByRole('list', { name: 'Verdict' });
  await verdict.getByText('broken', { exact: true }).waitFor({ timeout: LONGEST_WAIT });
  await letGo();
  await scrollTo(page, 'Verdict', ABOVE_VERDICT);
  await pointAtThumb(page);
  await page.waitForTimeout(REST_FAILURE);

  await goBackTo(page, eventsBefore());
  await until(
    page,
    'the run with nothing broken in it',
    async () => (await verdict.getByText('broken', { exact: true }).count()) === 0,
  );
  await page.waitForTimeout(REST_BACK);
}

/** Serves the built site for as long as `use` takes. */
async function served(use: (address: string) => Promise<void>): Promise<void> {
  const server = spawn(process.execPath, ['tools/serve-dist.mjs', '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    // It says its address once it listens; it ends at once where the port is taken.
    const [said] = (await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(() => {
        throw new Error(`the site could not be served on port ${String(PORT)}`);
      }),
    ])) as [Buffer];
    await use(said.toString().trim());
  } finally {
    server.kill();
  }
}

async function record(folder: string): Promise<void> {
  const video = join(folder, VIDEO);
  const still = join(folder, STILL);
  // First, so that after a recording that failed no older file can be taken for its own.
  for (const file of [video, still]) rmSync(file, { force: true });
  await served(async (address) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: SIZE });
      await page.goto(`${address}/lab#r=${openingLink()}`);
      await until(page, 'the run', async () => (await secondsShown(page)) >= BEGIN_AT / 1e6 - 0.01);
      await page.evaluate(() => document.fonts.ready);
      await keepPainting(page);
      await page.screencast.start({ path: video, size: SIZE, quality: QUALITY, fps: FPS });
      await play(page, still);
      await page.screencast.stop();
    } finally {
      await browser.close();
    }
  });
  for (const file of [video, still]) {
    console.log(`${file}: ${String(Math.ceil(statSync(file).size / 1024))} KB`);
  }
}

if (import.meta.main) {
  const folder = folderAsked(ownArguments(process.argv.slice(2)));
  if (folder === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
  } else if (!existsSync('dist')) {
    console.error('Build the site first: pnpm build');
    process.exitCode = 1;
  } else {
    mkdirSync(folder, { recursive: true });
    await record(folder);
  }
}
