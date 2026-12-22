import type { NodeId } from '../engine/kernel/units.ts';

// The few ways the site writes a time, a server and a sentence, each in one place: the pictures'
// captions, the Lab's panels and the pages share them.

const HUNDREDTH = 10_000;

/** A count of hundredths of a second, in seconds: 412 is "4.12". */
function inSeconds(count: number): string {
  return `${String(Math.floor(count / 100))}.${String(count % 100).padStart(2, '0')}`;
}

/** A moment of a run, cut to the hundredth of a second that has passed: 4129900 is "4.12". */
export const hundredths = (moment: number): string => inSeconds(Math.floor(moment / HUNDREDTH));

/** A length of time, rounded to the nearest hundredth of a second: 206000 is "0.21". */
export const lasting = (length: number): string => inSeconds(Math.round(length / HUNDREDTH));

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
