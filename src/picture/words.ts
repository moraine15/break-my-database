import type { NodeId } from '../engine/kernel/units.ts';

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

/** A server's name: n1, n2, .... */
export const called = (node: NodeId): string => `n${String(node + 1)}`;

/** Words with their first letter in capitals: "forget the vote" is "Forget the vote". */
export const capital = (words: string): string =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/**
 * The words the engine gives, as a sentence of a page: with a capital, unless they begin with the
 * name of a server or a client ("n1 is cut off already"), and with the page's curly apostrophes.
 */
export function sentence(words: string): string {
  const said = curly(words);
  return /^[nc]\d/.test(said) ? said : capital(said);
}

/** The page's apostrophes in place of the tools' straight ones: "c3's read" is "c3’s read". */
export const curly = (words: string): string => words.replaceAll("'", '’');
