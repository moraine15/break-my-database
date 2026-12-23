import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { credits } from '../../src/content/credits.ts';
import type { Credit, PictureFile } from '../../src/content/credits.ts';

const KB = 1024;
/** What a picture may weigh, by its width in pixels. A width that is not here is not allowed. */
const LIMITS = new Map([
  [264, 40 * KB],
  [800, 150 * KB],
  [1100, 200 * KB],
  [1600, 400 * KB],
  [2400, 600 * KB],
]);
/**
 * The licences a picture may have, each with the one address it is linked to. A page that says only
 * where a picture is in the public domain names no licence text: those words have no address.
 */
const LICENCES = new Map<string, string | null>([
  ['public domain in the United States', null],
  ['public domain', 'https://creativecommons.org/publicdomain/mark/1.0/'],
  ['CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
  ['CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'],
]);
const ARCHIVES = ['commons.wikimedia.org', 'www.loc.gov', 'loc.gov'];

const entries: [string, Credit][] = Object.entries(credits);
const filesOf = (credit: Credit): PictureFile[] => [
  ...credit.files,
  ...(credit.stamp === undefined ? [] : [credit.stamp]),
];
const files = entries.flatMap(([, credit]) => filesOf(credit));

/** A lossy WebP's width and height, from the frame header at its start. */
function webpSize(file: Buffer): { width: number; height: number } {
  expect(file.toString('latin1', 0, 4)).toBe('RIFF');
  expect(file.toString('latin1', 8, 16)).toBe('WEBPVP8 ');
  // The two high bits of each number are a scale for the decoder, not part of the size.
  return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
}

describe('the archive pictures', () => {
  it.each(files)('$file is in the build, at the size its credit says', ({ file, ...size }) => {
    expect(webpSize(readFileSync(`dist/pictures/${file}`))).toEqual(size);
  });

  it.each(files)('$file weighs no more than its width allows', ({ file, width }) => {
    expect(statSync(`dist/pictures/${file}`).size).toBeLessThan(LIMITS.get(width) ?? 0);
  });

  it('are the only files in their folder', () => {
    expect(readdirSync('dist/pictures').sort()).toEqual(files.map(({ file }) => file).sort());
  });

  it.each(entries)('%s has its widths in order, all in one shape', (_, { files: widths }) => {
    expect(widths.map(({ width }) => width)).toEqual(
      widths.map(({ width }) => width).sort((a, b) => a - b),
    );
    // To the nearest whole pixel.
    const [first] = widths;
    for (const { width, height } of widths) {
      expect(height).toBe(Math.round((width * first.height) / first.width));
    }
  });

  it.each(entries)('%s has a licence from the list, linked to its text', (_, { licence }) => {
    expect(LICENCES.get(licence.name)).toBe(licence.url);
  });

  it.each(entries)('%s names its page in the archive it comes from', (_, { source }) => {
    const page = new URL(source);
    expect(page.protocol).toBe('https:');
    expect(ARCHIVES).toContain(page.hostname);
  });

  // PictureCredit.astro makes a link of each of the two, so each is there once.
  it.each(entries)(
    '%s has a credit line that names its licence and its archive once',
    (_, credit) => {
      expect(credit.credit.split(credit.licence.name)).toHaveLength(2);
      expect(credit.credit.split('Wikimedia Commons')).toHaveLength(2);
    },
  );

  it('does not say that the Card Division carries the Public Domain Mark: its page does not', () => {
    const { licence, credit } = credits.cardDivision;
    expect(licence).toEqual({ name: 'public domain in the United States', url: null });
    expect(credit).toContain('public domain in the United States');
  });

  // CC BY asks for the work's title, its author, and word of any change made to it.
  it.each(entries.filter(([, { licence }]) => licence.name.startsWith('CC BY')))(
    '%s is credited as CC BY asks',
    (_, { credit, title, author }) => {
      expect(credit).toContain(title);
      expect(credit).toContain(author);
      expect(credit).toMatch(/cropped/);
    },
  );

  it.each(entries)('%s is described in one plain sentence', (_, { alt }) => {
    expect(alt).toMatch(/^[A-Z][^.]{20,}\.$/);
  });
});

describe("the pictures' one ink", () => {
  // The stylesheet multiplies a gray picture onto --paper-plate, then screens the ink over it.
  // Black has to come out as the ink, and white as the paper.
  it('turns white into the paper exactly', () => {
    const tokens = readFileSync('src/styles/tokens.css', 'utf8');
    const token = (name: string): number[] => {
      const hex = new RegExp(`--${name}: #([0-9a-f]{6});`).exec(tokens)?.[1] ?? '';
      return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    };
    const [plate, ink] = [token('paper-plate'), token('ink')];
    const white = plate.map((value, at) => {
      const over = ink[at] ?? NaN;
      return Math.round(value + over - (value * over) / 255);
    });
    expect(white).toEqual(token('paper'));
  });
});
