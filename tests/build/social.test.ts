import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { site } from '../../src/site.config';
import { cards, pictureDigest, traceDigest } from '../../tools/social-image.ts';
import type { Drawn } from '../../tools/social-image.ts';
import { meta } from '../support/meta-tags';
import { pages } from '../support/pages';

// The pictures a link is shown with. `pnpm social` draws them from the built site, and a person
// commits them: these tests say when that has to be done again. They read the pictures in dist,
// which a build copies there, so the site is built once more after it.
const AGAIN = 'draw the social images again: pnpm build && pnpm social && pnpm build';

const FOLDER = 'dist/social';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The size a PNG's own header gives. */
function sizeOf(file: Buffer): { width: number; height: number } {
  expect(file.subarray(0, 8)).toEqual(PNG);
  expect(file.toString('latin1', 12, 16)).toBe('IHDR');
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

const shown = pages.filter(({ file }) => file !== '404.html');

describe('the social images', { timeout: 60_000 }, () => {
  it.each(shown)('$file names one that is there, in its real size', ({ html }) => {
    const address = meta(html, 'og:image');
    expect(address.startsWith(`${site.url}/social/`), address).toBe(true);
    const file = `dist${address.slice(site.url.length)}`;
    expect(existsSync(file), file).toBe(true);
    expect(sizeOf(readFileSync(file))).toEqual({
      width: Number(meta(html, 'og:image:width')),
      height: Number(meta(html, 'og:image:height')),
    });
  });

  it('are one for the site and one for each case, and nothing else is in their folder', () => {
    expect(readdirSync(FOLDER).sort()).toEqual(
      [...cards().map(({ name }) => `${name}.png`), 'run.json'].sort(),
    );
    for (const { name, page } of cards()) {
      const html = pages.find(({ address }) => address === page)?.html ?? '';
      expect(meta(html, 'og:image'), page).toBe(`${site.url}/social/${name}.png`);
    }
  });

  it('weigh under 200 KB each and under 1 MB together', () => {
    const weights = cards().map(({ name }) => readFileSync(`${FOLDER}/${name}.png`).length);
    expect(Math.max(...weights)).toBeLessThan(200 * 1024);
    expect(weights.reduce((sum, weight) => sum + weight, 0)).toBeLessThan(1024 * 1024);
  });

  const drawn = JSON.parse(readFileSync(`${FOLDER}/run.json`, 'utf8')) as Record<string, Drawn>;

  it('are the files that were drawn, byte for byte', () => {
    const changed = cards().filter(
      ({ name }) => drawn[name]?.picture !== pictureDigest(readFileSync(`${FOLDER}/${name}.png`)),
    );
    expect(
      changed.map(({ name }) => `${name}.png`),
      AGAIN,
    ).toEqual([]);
  });

  it('show the traces of today, under the words of today', () => {
    expect(Object.keys(drawn), AGAIN).toEqual(cards().map(({ name }) => name));
    const old = cards().flatMap(({ name, page, seed, fingerprint, line }) => {
      const html = pages.find(({ address }) => address === page)?.html ?? '';
      const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '';
      const title = heading
        .split(/<[^>]*>/)
        .join('')
        .trim();
      const today: Omit<Drawn, 'picture'> = {
        seed,
        fingerprint,
        title,
        line,
        trace: traceDigest(html),
      };
      return Object.entries(today)
        .filter(([key, value]) => drawn[name]?.[key as keyof Drawn] !== value)
        .map(([key]) => `the picture of ${page} has an old ${key}`);
    });
    expect(old, AGAIN).toEqual([]);
  });
});
