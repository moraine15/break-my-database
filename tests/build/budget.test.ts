import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// The design's budget for the home page: its HTML and the stylesheets it links, compressed, under
// 60 KB. Fonts and pictures are counted on their own.
const BUDGET = 60 * 1024;

describe('the home page', () => {
  it('weighs under 60 KB compressed, HTML and stylesheets together', () => {
    const html = readFileSync('dist/index.html');
    const sheets = [...html.toString('utf8').matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
      .map((link) => link[1] ?? '')
      .filter((href) => href.startsWith('/'));
    expect(sheets.length).toBeGreaterThan(0);
    const weight = [html, ...sheets.map((href) => readFileSync(`dist${href}`))]
      .map((file) => gzipSync(file).length)
      .reduce((sum, size) => sum + size, 0);
    expect(weight).toBeLessThan(BUDGET);
  });
});
