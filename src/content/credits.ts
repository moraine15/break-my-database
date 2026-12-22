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
  licence: { name: string; url: string };
  /** The picture's own page in the archive. */
  source: string;
  /**
   * The line as it must be printed. The page links the line to `source` and the licence's name in
   * it, which is there once, to `licence.url`: CC BY asks for both.
   */
  credit: string;
  /** What the picture shows, for someone who cannot see it. */
  alt: string;
}

const PUBLIC_DOMAIN = {
  name: 'public domain',
  url: 'https://creativecommons.org/publicdomain/mark/1.0/',
};

export const credits = {
  trainSchedule: {
    files: [
      { file: 'train-schedule-800.webp', width: 800, height: 426 },
      { file: 'train-schedule-1600.webp', width: 1600, height: 852 },
    ],
    stamp: { file: 'train-schedule-stamp.webp', width: 264, height: 352 },
    title: 'Ibry’s Visual Train Schedule',
    author: 'Étienne-Jules Marey',
    date: '1878',
    licence: PUBLIC_DOMAIN,
    source: 'https://commons.wikimedia.org/wiki/File:Ibry%27s_Visual_Train_Schedule.png',
    // Who drew the sheet is not known: only whose method it follows, and who printed it.
    credit:
      'Train schedule drawn by Ibry’s method, printed in Étienne-Jules Marey’s “La méthode graphique”, 1878, public domain, via Wikimedia Commons',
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
    licence: PUBLIC_DOMAIN,
    source:
      'https://commons.wikimedia.org/wiki/File:Card_Division_of_the_Library_of_Congress_3c18631u_original.jpg',
    credit:
      '“Card Division of the Library of Congress”, author unknown, between 1900 and 1920, public domain, via Wikimedia Commons',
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
