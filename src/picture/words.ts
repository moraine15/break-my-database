import type { NodeId } from '../engine/kernel/units.ts';
import { SERVERS } from '../engine/run.ts';

// The few ways the site writes a time, a server and a sentence, each in one place: the pictures'
// captions, the Lab's panels and the pages share them.

const SECOND = 1_000_000;

/** A time in seconds with this many decimals, brought to a whole count of the last of them first. */
function inSeconds(time: number, digits: number, whole: (count: number) => number): string {
  const parts = 10 ** digits;
  return (whole(time / (SECOND / parts)) / parts).toFixed(digits);
}

/**
 * A moment of a run, cut to the last hundredth of a second that has passed (or a finer part) and
 * never rounded to one that has not: 13176778 is "13.17". The captions, the verdict's sentence and
 * the Lab's clock stand beside each other, and all write a moment in this way.
 */
export const moment = (time: number, digits = 2): string => inSeconds(time, digits, Math.floor);

/** A moment to the hundredth: 4129900 is "4.12". */
export const hundredths = (time: number): string => moment(time);

/** A length of time, rounded to the nearest hundredth of a second (or a finer part): 206000 is "0.21". */
export const lasting = (length: number, digits = 2): string =>
  inSeconds(length, digits, Math.round);

/** A server is n1, n2, ...; a client, whose id comes after the servers', is c1, c2, .... */
export const called = (node: NodeId, servers: number = SERVERS): string =>
  node < servers ? `n${String(node + 1)}` : `c${String(node - servers + 1)}`;

/** Words with their first letter in capitals: "forget the vote" is "Forget the vote". */
export const capital = (words: string): string =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/**
 * The words the engine gives, as a sentence of a page: with a capital, unless they begin with the
 * name of a server or a client ("n1 is cut off already"), printed as the page prints them.
 */
export function sentence(words: string): string {
  const said = printed(words);
  return /^[nc]\d/.test(said) ? said : capital(said);
}

/** The page's apostrophes in place of the tools' straight ones: "c3's read" is "c3’s read". */
export const curly = (words: string): string => words.replaceAll("'", '’');

/**
 * What the checker or a rule says, as a page prints it: with the page's apostrophes, and with no
 * line broken between a number and its unit, or on either side of "=". The engine keeps plain
 * spaces.
 */
export const printed = (words: string): string =>
  curly(words)
    .replaceAll(/(\d) (m?s)\b/g, '$1\u00a0$2')
    .replaceAll(' = ', '\u00a0=\u00a0');
