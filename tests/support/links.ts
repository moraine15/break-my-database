import { decodeRunLink } from '../../src/engine/record/link.ts';

/** A built page, as tests/support/pages.ts reads it. */
export interface Built {
  readonly file: string;
  /** Where the site serves it. */
  readonly address: string;
  readonly html: string;
}

/** A start tag. A ">" inside a quoted attribute value does not end it. */
const START_TAG = /<[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTRIBUTE = /\s(href|src|srcset|poster)="([^"]*)"/g;

/** Every address a page's tags name, as they are written. */
export function linksOf(html: string): string[] {
  return (html.match(START_TAG) ?? []).flatMap((tag) =>
    [...tag.matchAll(ATTRIBUTE)].flatMap(([, name, value = '']) => {
      const written = value.replaceAll('&amp;', '&');
      // A set of sources: each an address, and after a space the width it has.
      return name === 'srcset'
        ? written.split(',').map((source) => source.trim().split(/\s/)[0] ?? '')
        : [written];
    }),
  );
}

/**
 * The links that lead nowhere, each with its page: to a page or a file the site does not serve
 * under that very address, or to a part of a page that no element there is named for. A link to
 * another site is not followed. `isFile` says whether the build made a file at a path. Left out: a
 * link that a script writes, an address in a stylesheet, and what stands after a "?", which a page
 * of this site does not read.
 */
export function brokenLinks(
  pages: readonly Built[],
  isFile: (path: string) => boolean,
  siteUrl: string,
): string[] {
  const ids = new Map(
    pages.map(({ address, html }) => [
      address,
      new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((found) => found[1] ?? '')),
    ]),
  );
  return pages.flatMap(({ file, address, html }) =>
    linksOf(html)
      .filter((link) => {
        const url = new URL(link, `${siteUrl}${address}`);
        if (url.origin !== new URL(siteUrl).origin) return false;
        const path = decodeURIComponent(url.pathname);
        const part = decodeURIComponent(url.hash.slice(1));
        const there = ids.get(path);
        // A page answers under its clean address alone: any other form of it is a redirect.
        if (there === undefined) return path.endsWith('.html') || part !== '' || !isFile(path);
        // The Lab's own script reads a run from what follows "r=".
        if (path === '/lab' && part.startsWith('r=')) return !decodeRunLink(part.slice(2)).ok;
        return part !== '' && !there.has(part);
      })
      .map((link) => `${file}: ${link}`),
  );
}
