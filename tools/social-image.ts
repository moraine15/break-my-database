// Draws the pictures a link to the site is shown with, from the built site: one for the site and one
// for each case, 1200 by 630 pixels, into public/social. Each is the first screen as a card: the
// name, one line, and the real trace on paper, taken with the typefaces and the stylesheet from the
// page that shows it. The card is laid out in the browser only (social-card.css); no page is added
// to the site for it. Beside the pictures, run.json says which run each one shows and which words
// stand on it, so that a test can tell when a picture has grown old, and keeps a digest of each file,
// so that one changed by hand is seen. The test compares the trace, the words and the digests only: a
// change of a stylesheet or a typeface alone goes unnoticed, and whoever makes one that a card would
// show runs this again.
// With `--repository <folder>` it draws the site's card once more, 1280 by 640 as GitHub asks, into
// that folder and nowhere else.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import type { Browser } from '@playwright/test';
import { casePages } from '../src/build/cases.ts';
import { SOCIAL_SIZE } from '../src/build/page-facts.ts';
import { recordedRun } from '../src/build/recorded-run.ts';
import { seedText } from '../src/engine/record/print.ts';
import { site } from '../src/site.config.ts';
import { ownArguments } from './arguments.ts';

const USAGE = 'usage: node tools/social-image.ts [--repository <folder>]';
const FOLDER = 'public/social';
const REPOSITORY_SIZE = { width: 1280, height: 640 } as const;
/** No server is started: every request of the browser to this address is answered from dist/. */
const ORIGIN = 'http://dist.invalid';

export interface Card {
  /** The file's name, without its ending. */
  readonly name: string;
  /** The page whose name and trace the card shows. */
  readonly page: string;
  readonly line: string;
  /** What stands on the folder's tab. */
  readonly tab: string;
  readonly seed: string;
  readonly fingerprint: string;
}

/** What run.json keeps of a card. */
export type Drawn = Pick<Card, 'seed' | 'fingerprint' | 'line'> & {
  readonly title: string;
  /** The digest of the trace as it stood in the page. */
  readonly trace: string;
  /** The digest of the file. */
  readonly picture: string;
};

const inHex = (fingerprint: number): string => fingerprint.toString(16).padStart(8, '0');

const digest = (of: string | Buffer): string =>
  createHash('sha256').update(of).digest('hex').slice(0, 16);

/** A digest of a picture's own bytes: a picture that was not drawn here has another. */
export const pictureDigest = (file: Buffer): string => digest(file);

/**
 * A digest of the wide trace of a built page, the one a card shows: it changes with every word and
 * every line of the drawing. The names a build gives, which no eye sees, are left out: the ids, what
 * points to them, and the marks of a component's own styles.
 */
export function traceDigest(html: string): string {
  const drawings = html.split(/(?=<svg\b)/);
  const wide = drawings.find((drawing) =>
    /^<svg\b[^>]*\bclass="[^"]*\btrace-picture--wide\b/.test(drawing),
  );
  if (wide === undefined) throw new Error('the page has no wide trace');
  const drawn = (wide.split('</svg>')[0] ?? '')
    .replaceAll(/\s(?:id|aria-labelledby|aria-describedby)="[^"]*"/g, '')
    .replaceAll(/\sdata-astro-[\w-]+(?:="[^"]*")?/g, '')
    .replaceAll(/url\(#[^)]*\)/g, 'url()');
  return digest(drawn);
}

/** The site's own card, then one for each case. */
export function cards(): Card[] {
  const { description, fingerprint } = recordedRun();
  const seed = seedText(description.seed);
  // The first sentence says what it is; the second, what to do with it.
  const [line = ''] = /^[^.]+\./.exec(site.description) ?? [];
  return [
    {
      name: 'break-my-database',
      page: '/',
      line,
      tab: `Run ${seed}`,
      seed,
      fingerprint: inHex(fingerprint),
    },
    ...casePages().map((page) => ({
      name: page.bug,
      page: `/cases/${page.bug}`,
      line: page.told.line,
      tab: site.name,
      seed: seedText(page.link.description.seed),
      fingerprint: inHex(page.fingerprint),
    })),
  ];
}

/** Draws one card, and gives the picture, the title that stands on it and the digest of its trace. */
async function draw(
  browser: Browser,
  card: Card,
  viewport: { width: number; height: number },
): Promise<{ picture: Buffer; title: string; trace: string }> {
  // Without script the page keeps the trace it was built with. The policy would refuse the card's
  // own stylesheet, which is no part of the site.
  const page = await browser.newPage({ viewport, javaScriptEnabled: false, bypassCSP: true });
  const missing: string[] = [];
  try {
    await page.route('**/*', async (route) => {
      const { pathname } = new URL(route.request().url());
      const path = pathname === '/' ? '/index.html' : pathname;
      const file = [path, `${path}.html`].find((name) => existsSync(join('dist', name)));
      if (file === undefined) {
        missing.push(pathname);
        await route.abort();
      } else {
        await route.fulfill({ path: join('dist', file) });
      }
    });
    const answer = await page.goto(`${ORIGIN}${card.page}`);
    const trace = traceDigest((await answer?.text()) ?? '');
    const title = await page.evaluate(
      ({ line, tab, seed }) => {
        const heading = document.querySelector('h1');
        const trace = document.querySelector('.trace-picture--wide');
        if (heading === null || trace === null) throw new Error('the page has no name or no trace');
        if (trace.querySelector('title')?.textContent.includes(seed) !== true) {
          throw new Error(`the trace is not that of run ${seed}: build the site again`);
        }
        const make = (tag: string, name: string, ...inside: (string | Node)[]): HTMLElement => {
          const element = document.createElement(tag);
          element.className = name;
          element.append(...inside);
          return element;
        };
        const words = heading.textContent.trim();
        document.body.replaceChildren(
          make(
            'div',
            'card',
            make('div', 'card-words', make('h1', '', words), make('p', 'card-line', line)),
            make('div', 'card-folder paper', make('p', 'card-tab', tab), trace),
          ),
        );
        return words;
      },
      { line: card.line, tab: card.tab, seed: card.seed },
    );
    await page.evaluate(
      async (css) => {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        await document.fonts.ready;
      },
      readFileSync('tools/social-card.css', 'utf8'),
    );
    const over = await page.evaluate(() => {
      const heading = document.querySelector('h1');
      return heading === null ? 0 : heading.scrollWidth - heading.clientWidth;
    });
    if (over > 0) throw new Error(`the name "${title}" is wider than its card`);
    const picture = await page.screenshot();
    // A card without its stylesheet or a typeface would be drawn all the same, and badly.
    if (missing.length > 0) {
      throw new Error(`${card.page} asks for ${missing.join(', ')}, which is not in dist/`);
    }
    return { picture, title, trace };
  } finally {
    await page.close();
  }
}

/**
 * The folder the repository's picture goes to, null for the site's own pictures, or undefined for
 * anything else.
 */
export function folderAsked(args: readonly string[]): string | null | undefined {
  const [option, folder, ...more] = args;
  if (option === undefined) return null;
  return option === '--repository' && folder !== undefined && more.length === 0
    ? folder
    : undefined;
}

async function main(args: string[]): Promise<void> {
  const folder = folderAsked(args);
  if (folder === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (folder !== null && statSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) {
    console.error(`"${folder}" is not a folder`);
    process.exitCode = 2;
    return;
  }
  if (!existsSync('dist')) {
    console.error('Build the site first: pnpm build');
    process.exitCode = 1;
    return;
  }
  const [own, ...ofCases] = cards();
  if (own === undefined) throw new Error('there is no card');
  const browser = await chromium.launch();
  try {
    if (folder !== null) {
      const { picture } = await draw(browser, own, REPOSITORY_SIZE);
      const file = join(folder, 'repository.png');
      writeFileSync(file, picture);
      console.log(`${file}: ${String(Math.ceil(picture.length / 1024))} KB`);
      return;
    }
    mkdirSync(FOLDER, { recursive: true });
    const drawn: Record<string, Drawn> = {};
    for (const card of [own, ...ofCases]) {
      const { picture, title, trace } = await draw(browser, card, SOCIAL_SIZE);
      const file = `${FOLDER}/${card.name}.png`;
      writeFileSync(file, picture);
      const { seed, fingerprint, line } = card;
      drawn[card.name] = {
        seed,
        fingerprint,
        title,
        line,
        trace,
        picture: pictureDigest(picture),
      };
      console.log(`${file}: ${String(Math.ceil(picture.length / 1024))} KB`);
    }
    writeFileSync(`${FOLDER}/run.json`, `${JSON.stringify(drawn, null, 2)}\n`);
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  await main(ownArguments(process.argv.slice(2)));
}
