// The pictures from open archives: their files in public/pictures, and what is owed for each. Each
// is a scan cut to the picture itself, in gray; the stylesheet prints it in the site's one ink.

export interface PictureFile {
  /** Its name in public/pictures. */
  file: string;
  width: number;
  height: number;
}

export interface Credit {
  /** One picture in several widths, the narrowest first. */
  files: readonly [PictureFile, ...PictureFile[]];
  /** A small upright cut of it, to be shown very small. */
  stamp?: PictureFile;
  /** The title and the author as the archive's page gives them, without a scan's file number. */
  title: string;
  author: string;
  /** When the picture was made, not when it was put in the archive. */
  date: string;
  /** `url` is null where the archive's page names no licence text, only where the work is free. */
  licence: { name: string; url: string | null };
  /** The picture's own page in the archive. */
  source: string;
  /**
   * The line as it must be printed, by PictureCredit.astro. The archive's name and the licence's are
   * in it once each: the first is linked to `source`, the second to `licence.url`. CC BY asks for
   * both links.
   */
  credit: string;
  /** The words of that line in another language than the page's, there once: a screen reader has to know. */
  foreign?: { words: string; lang: string };
  /** What the picture shows, for someone who cannot see it. */
  alt: string;
}

const PUBLIC_DOMAIN_MARK = {
  name: 'public domain',
  url: 'https://creativecommons.org/publicdomain/mark/1.0/',
};

export const credits = {
  trainSchedule: {
    files: [
      { file: 'train-schedule-800.webp', width: 800, height: 426 },
      // A phone with three pixels to the point draws it so wide.
      { file: 'train-schedule-1100.webp', width: 1100, height: 586 },
      { file: 'train-schedule-1600.webp', width: 1600, height: 852 },
    ],
    stamp: { file: 'train-schedule-stamp.webp', width: 264, height: 352 },
    title: 'Ibry’s Visual Train Schedule',
    author: 'Étienne-Jules Marey',
    date: '1878',
    licence: PUBLIC_DOMAIN_MARK,
    source: 'https://commons.wikimedia.org/wiki/File:Ibry%27s_Visual_Train_Schedule.png',
    // Who drew the sheet is not known: only whose method it follows, and who printed it.
    credit:
      'Train schedule drawn by Ibry’s method, printed in Étienne-Jules Marey’s “La méthode graphique”, 1878, public domain, via Wikimedia Commons',
    foreign: { words: 'La méthode graphique', lang: 'fr' },
    alt: 'Graph of a day’s trains between Paris and Lyon, with the stations down the side, the hours across, and each train a slanting line.',
  },
  cardDivision: {
    files: [
      { file: 'card-division-800.webp', width: 800, height: 635 },
      { file: 'card-division-1600.webp', width: 1600, height: 1270 },
      { file: 'card-division-2400.webp', width: 2400, height: 1905 },
    ],
    title: 'Card Division of the Library of Congress',
    author: 'Unknown author',
    date: 'between 1900 and 1920',
    // Its page does not carry the Public Domain Mark, which speaks for every country.
    licence: { name: 'public domain in the United States', url: null },
    source:
      'https://commons.wikimedia.org/wiki/File:Card_Division_of_the_Library_of_Congress_3c18631u_original.jpg',
    credit:
      '“Card Division of the Library of Congress”, author unknown, between 1900 and 1920, public domain in the United States, via Wikimedia Commons',
    alt: 'People working at card files in a high room, behind long tables covered with rows of cards.',
  },
  switchboard: {
    files: [
      { file: 'switchboard-800.webp', width: 800, height: 600 },
      { file: 'switchboard-1600.webp', width: 1600, height: 1200 },
    ],
    title: 'Marine Field Telephone Switchboard Operator, Guadalcanal, circa 1942',
    author: 'Archives Branch, USMC History Division',
    date: 'about 1942',
    licence: { name: 'CC BY 2.0', url: 'https://creativecommons.org/licenses/by/2.0/' },
    source:
      'https://commons.wikimedia.org/wiki/File:Marine_Field_Telephone_Switchboard_Operator,_Guadalcanal,_circa_1942.jpg',
    credit:
      '“Marine Field Telephone Switchboard Operator, Guadalcanal, circa 1942” by Archives Branch, USMC History Division, CC BY 2.0, via Wikimedia Commons, cropped and printed in one ink',
    alt: 'A Marine in a headset sits at a field telephone switchboard with its cords plugged in.',
  },
} as const satisfies Record<string, Credit>;

export type PictureName = keyof typeof credits;

/** The pictures that have a stamp: only one of these may be asked for as one. */
export type StampedPicture = {
  [Name in PictureName]: (typeof credits)[Name] extends { readonly stamp: PictureFile }
    ? Name
    : never;
}[PictureName];

/** The archive every picture comes from, as each credit line names it. */
const ARCHIVE = 'Wikimedia Commons';

/**
 * A piece of a credit line: `href` is where its words lead, and `lang` their language where it is
 * not the page's. Both are null for plain words.
 */
export interface CreditPart {
  readonly text: string;
  readonly href: string | null;
  readonly lang: string | null;
}

/** A credit line in pieces, in order, with nothing added and nothing left out. */
export function creditParts({ credit, source, licence, foreign }: Credit): CreditPart[] {
  const marked: CreditPart[] = [
    { text: ARCHIVE, href: source, lang: null },
    { text: licence.name, href: licence.url, lang: null },
    ...(foreign === undefined ? [] : [{ text: foreign.words, href: null, lang: foreign.lang }]),
  ];
  const parts: CreditPart[] = [];
  let rest = credit;
  // One turn per marked piece, the one that comes first in the line first.
  for (const piece of marked.sort((a, b) => credit.indexOf(a.text) - credit.indexOf(b.text))) {
    const at = rest.indexOf(piece.text);
    if (at < 0) {
      throw new Error(`the credit line "${credit}" does not name "${piece.text}"`);
    }
    parts.push({ text: rest.slice(0, at), href: null, lang: null }, piece);
    rest = rest.slice(at + piece.text.length);
  }
  parts.push({ text: rest, href: null, lang: null });
  return parts.filter(({ text }) => text !== '');
}
