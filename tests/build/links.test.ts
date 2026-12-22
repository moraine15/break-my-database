import { statSync } from 'node:fs';
import { expect, it } from 'vitest';
import { site } from '../../src/site.config';
import { brokenLinks, linksOf } from '../support/links';
import { pages } from '../support/pages';

const isFile = (path: string): boolean =>
  statSync(`dist${path}`, { throwIfNoEntry: false })?.isFile() ?? false;

it.each(pages)('every link on $file leads to a page, a file or a part of a page', (page) => {
  expect(linksOf(page.html).length).toBeGreaterThan(0);
  const lines = brokenLinks(pages, isFile, site.url);
  expect(lines.filter((line) => line.startsWith(`${page.file}: `))).toEqual([]);
});
