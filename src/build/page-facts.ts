import { SECTIONS } from '../content/sections.ts';
import { site } from '../site.config.ts';

// What a page says about itself: the one object it gives to the layout, and from it the title, the
// description, the tags a link preview reads and the structured data a search engine reads.

type SectionPath = (typeof SECTIONS)[number]['path'];
type CasePath = `/cases/${string}`;

export type PageFacts = {
  /** The page's own title, then " · " and the site's name. The home page's is the name alone. */
  readonly title: string;
  readonly description: string;
} & (
  | {
      /** The home page, or `null` for the not-found page, which has no address of its own. */
      readonly path: '/' | null;
      readonly kind?: undefined;
      readonly name?: undefined;
      readonly headline?: undefined;
    }
  | {
      readonly path: SectionPath;
      /** The Lab is an app; a list or a colophon is a page. */
      readonly kind: 'app' | 'page';
      readonly name?: undefined;
      readonly headline?: undefined;
    }
  | {
      readonly path: SectionPath;
      /** A page that explains something. */
      readonly kind: 'article';
      readonly name?: undefined;
      /** The page's own headline, where its title is only the word the bar has for it. */
      readonly headline: string;
    }
  | {
      readonly path: CasePath;
      readonly kind: 'article';
      /** What the page is called in the trail that leads to it, and in its picture's description. */
      readonly name: string;
      readonly headline?: undefined;
    }
);

/** A page with an address: every page but the not-found page. */
type Addressed = PageFacts & { readonly path: string };

type Item = Readonly<Record<string, unknown>>;

const absolute = (path: string): string => `${site.url}${path}`;

/** The page's title without the name of the site, which has a place of its own beside it. */
const ownTitle = ({ title, headline }: PageFacts): string =>
  headline ?? title.replace(` · ${site.name}`, '');

export interface SocialImage {
  /** From the top of the site. */
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
}

/** The size of every social image, in pixels: tools/social-image.ts draws them so. */
export const SOCIAL_SIZE = { width: 1200, height: 630 } as const;

/** The picture a link to the page is shown with: a case has its own, every other page the site's. */
export function socialImage({ path, name }: PageFacts): SocialImage {
  return name === undefined
    ? {
        path: '/social/break-my-database.png',
        ...SOCIAL_SIZE,
        alt: 'The name Break My Database, over the trace of a run: five servers, the leader cut off, and another one elected.',
      }
    : {
        path: `/social/${path.slice('/cases/'.length)}.png`,
        ...SOCIAL_SIZE,
        alt: `The name of the case, “${name}”, over the trace of its run that fails.`,
      };
}

/** The tags of a link preview, by property. The not-found page has none. */
export function previewTags(facts: PageFacts): [property: string, content: string][] {
  if (facts.path === null) return [];
  const image = socialImage(facts);
  return [
    ['og:title', ownTitle(facts)],
    ['og:description', facts.description],
    ['og:type', facts.kind === 'article' ? 'article' : 'website'],
    ['og:url', absolute(facts.path)],
    ['og:site_name', site.name],
    ['og:image', absolute(image.path)],
    ['og:image:width', String(image.width)],
    ['og:image:height', String(image.height)],
    ['og:image:alt', image.alt],
  ];
}

const author: Item = {
  '@type': 'Person',
  name: site.author.name,
  url: site.author.url,
  sameAs: [site.author.github],
};

/** The page itself, as what it is. */
function mainItem(facts: Addressed): Item {
  const url = absolute(facts.path);
  const { description } = facts;
  switch (facts.kind) {
    case undefined:
      return { '@type': 'WebSite', name: site.name, url, description, author };
    case 'app':
      return {
        '@type': 'WebApplication',
        name: ownTitle(facts),
        url,
        description,
        author,
        applicationCategory: 'EducationalApplication',
        operatingSystem: 'Any',
        browserRequirements: 'Needs JavaScript, module workers and canvas.',
        offers: { '@type': 'Offer', price: 0 },
      };
    case 'article':
      return {
        '@type': 'Article',
        headline: ownTitle(facts),
        url,
        description,
        author,
        datePublished: site.published,
        image: absolute(socialImage(facts).path),
      };
    case 'page':
      return { '@type': 'WebPage', name: ownTitle(facts), url, description };
  }
}

/** The way from the home page to this one. */
function trail({ path, name }: Addressed): Item {
  const steps = [
    { name: 'Home', path: '/' },
    ...SECTIONS.filter((section) => path === section.path || path.startsWith(`${section.path}/`)),
    ...(name === undefined ? [] : [{ name, path }]),
  ];
  return {
    '@type': 'BreadcrumbList',
    itemListElement: steps.map((step, place) => ({
      '@type': 'ListItem',
      position: place + 1,
      name: step.name,
      item: absolute(step.path),
    })),
  };
}

const hasAddress = (facts: PageFacts): facts is Addressed => facts.path !== null;

/** The structured data of a page, or `null` for the not-found page. */
export function structuredData(facts: PageFacts): Item | null {
  if (!hasAddress(facts)) return null;
  return {
    '@context': 'https://schema.org',
    '@graph': facts.path === '/' ? [mainItem(facts)] : [mainItem(facts), trail(facts)],
  };
}
