import { describe, expect, it } from 'vitest';
import { cases } from '../../src/content/cases.ts';
import { SECTIONS } from '../../src/content/sections.ts';
import { site } from '../../src/site.config';
import { meta, metas, read } from '../support/meta-tags';
import { pages } from '../support/pages';

// What a search engine and a link preview read of every built page.

const titles = (html: string): string[] =>
  [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((found) => read(found[1] ?? ''));
const canonicals = (html: string): string[] =>
  [...html.matchAll(/<link rel="canonical" href="([^"]*)">/g)].map((found) => found[1] ?? '');

/** The words between the tags of a piece of a page. */
const words = (html: string): string =>
  html
    .split(/<[^>]*>/)
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();
const headline = (html: string): string => words(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '');

type Item = Record<string, unknown> & { '@type': string };

const blocks = (html: string): string[] =>
  html
    .split('<script type="application/ld+json">')
    .slice(1)
    .map((rest) => rest.split('</script>')[0] ?? '');

/** The items of the page's one block of structured data. */
function items(html: string): Item[] {
  const [block, ...more] = blocks(html);
  if (block === undefined || more.length > 0) throw new Error('not one block of data');
  const data = JSON.parse(block) as { '@context': string; '@graph': Item[] };
  expect(data['@context']).toBe('https://schema.org');
  return data['@graph'];
}

/** Every web address in a piece of data, however deep. */
function addressesIn(data: unknown): string[] {
  if (typeof data === 'string') return /^https?:/.test(data) ? [data] : [];
  return typeof data === 'object' && data !== null ? Object.values(data).flatMap(addressesIn) : [];
}

const typeOf = (address: string): string => {
  if (address === '/') return 'WebSite';
  if (address === '/lab') return 'WebApplication';
  return address === '/method' || address.startsWith('/cases/') ? 'Article' : 'WebPage';
};

const shown = pages.filter(({ file }) => file !== '404.html');
const page = (address: string): string =>
  pages.find((each) => each.address === address)?.html ?? '';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const author = {
  '@type': 'Person',
  name: 'Pierce Josse',
  url: 'https://piercejosse.my.id/',
  sameAs: ['https://github.com/moraine15'],
};

describe('what a page says about itself', () => {
  it.each(shown)('$file has one title, one description and one address', ({ address, html }) => {
    expect(titles(html)).toHaveLength(1);
    expect(metas(html, 'description')).toHaveLength(1);
    expect(canonicals(html)).toEqual([`${site.url}${address}`]);
    if (address !== '/') expect(canonicals(html)[0]).not.toMatch(/\/$/);
  });

  it('is told by no two pages in the same words', () => {
    const said = shown.map(({ html }) => meta(html, 'description'));
    expect(new Set(said).size).toBe(said.length);
  });

  it.each(shown)('$file has the tags of a link preview', ({ address, html }) => {
    // The name of the site has a tag of its own, so the title goes without it. The method page's
    // title is one word: its preview has the page's headline.
    const [title = ''] = titles(html);
    expect(meta(html, 'og:title')).toBe(
      address === '/method' ? headline(html) : title.replace(' · Break My Database', ''),
    );
    expect(meta(html, 'og:description')).toBe(meta(html, 'description'));
    expect(meta(html, 'og:type')).toBe(typeOf(address) === 'Article' ? 'article' : 'website');
    expect(meta(html, 'og:url')).toBe(`${site.url}${address}`);
    expect(meta(html, 'og:site_name')).toBe('Break My Database');
    const image = meta(html, 'og:image');
    expect(image.startsWith(`${site.url}/social/`), image).toBe(true);
    expect(image).toMatch(/\/[a-z-]+\.png$/);
    expect(meta(html, 'og:image:width')).toBe('1200');
    expect(meta(html, 'og:image:height')).toBe('630');
    expect(meta(html, 'og:image:alt').length).toBeGreaterThan(20);
    expect(meta(html, 'twitter:card')).toBe('summary_large_image');
  });

  it('is nothing on the not-found page, which has no address of its own', () => {
    const html = page('/404');
    expect(canonicals(html)).toEqual([]);
    expect(html).not.toMatch(/og:|twitter:/);
    expect(blocks(html)).toEqual([]);
  });
});

describe('the structured data', () => {
  it.each(shown)('of $file has the type of its page and names only our own addresses', (built) => {
    const { address, html } = built;
    const [main, ...others] = items(html);
    expect(main?.['@type']).toBe(typeOf(address));
    expect(main?.url).toBe(`${site.url}${address}`);
    expect(main?.description).toBe(meta(html, 'description'));
    expect(others.map((item) => item['@type'])).toEqual(address === '/' ? [] : ['BreadcrumbList']);
    // The site's own pages, the page's picture, and the two addresses of its author.
    const allowed = new Set([
      ...shown.map((each) => `${site.url}${each.address}`),
      meta(html, 'og:image'),
      author.url,
      ...author.sameAs,
    ]);
    expect(addressesIn(items(html)).filter((one) => !allowed.has(one))).toEqual([]);
    // No "<" stands in it as it is: nothing in it can end the block.
    expect(blocks(html)[0]).not.toContain('<');
  });

  it('names the site and its author on the home page', () => {
    expect(items(page('/'))[0]).toMatchObject({ name: 'Break My Database', author });
  });

  it('says that the Lab is free, for learning, and what it needs', () => {
    const [app] = items(page('/lab'));
    expect(app).toMatchObject({
      name: 'The Lab',
      applicationCategory: 'EducationalApplication',
      operatingSystem: 'Any',
      offers: { '@type': 'Offer', price: 0 },
      author,
    });
    expect(app?.browserRequirements).toMatch(/JavaScript/);
    // There is no rating, so none is claimed.
    expect(app).not.toHaveProperty('aggregateRating');
    expect(app).not.toHaveProperty('review');
  });

  it.each(shown.filter(({ address }) => typeOf(address) === 'Article'))(
    'of $file is an article with its headline, author, day and picture',
    ({ html }) => {
      const [article] = items(html);
      expect(article).toMatchObject({
        headline: meta(html, 'og:title'),
        author,
        datePublished: site.published,
        image: meta(html, 'og:image'),
      });
      expect(article).not.toHaveProperty('dateModified');
      // A reader finds the same day and the same author on the page.
      const [year, month, day] = site.published.slice(0, 10).split('-').map(Number);
      const written = `${String(day)} ${MONTHS[(month ?? 0) - 1] ?? ''} ${String(year)}`;
      const line = /<p class="published">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '';
      expect(words(line)).toBe(`Published ${written} by ${site.author.name}`);
      expect(line).toContain(`<time datetime="${site.published}">`);
    },
  );

  it('gives the moment an article came out with its zone, as a search engine asks for it', () => {
    expect(site.published).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    expect(Number.isNaN(Date.parse(site.published))).toBe(false);
  });

  it('is of no article without a day to read, and no other page has one', () => {
    const dated = shown.filter(({ html }) => html.includes('class="published"'));
    expect(dated.map(({ address }) => typeOf(address))).toEqual(dated.map(() => 'Article'));
    expect(dated).toHaveLength(9);
  });

  it.each(shown.filter(({ address }) => address !== '/'))(
    'of $file leads from the home page to it',
    ({ address, html }) => {
      const own = SECTIONS.find(({ path }) => path === address);
      const bug = address.slice('/cases/'.length) as keyof typeof cases;
      const steps =
        own === undefined
          ? [
              ['Cases', '/cases'],
              [cases[bug].title, address],
            ]
          : [[own.name, address]];
      expect(items(html)[1]?.itemListElement).toEqual(
        [['Home', '/'], ...steps].map(([name, path = ''], place) => ({
          '@type': 'ListItem',
          position: place + 1,
          name,
          item: `${site.url}${path}`,
        })),
      );
    },
  );
});
