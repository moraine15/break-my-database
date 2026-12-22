import type { Excerpt } from '../content/cases.ts';
import type { PlantedBug } from '../engine/raft/bugs.ts';
import { site } from '../site.config.ts';
import { stop } from './case-values.ts';

// The engine's source as a case page shows it: a piece found by the text of its first and its last
// line, with the lines a planted bug changes marked. The build stops with the case's name when a
// line is gone, or stands there twice.

/** The code of one excerpt, as the page shows it. */
export interface CodeCut {
  readonly file: string;
  /** Counted from 1, both included. */
  readonly from: number;
  readonly to: number;
  /** These lines on GitHub. */
  readonly href: string;
  readonly lines: readonly {
    readonly text: string;
    /** The bug changes what this line does. */
    readonly changed: boolean;
  }[];
}

/** A file of the repository on GitHub. */
export const onGitHub = (file: string): string => `${site.repository}/blob/main/${file}`;

/** One excerpt of a source file, its lines as they stand there, those the bug changes marked. */
export function cutCode(bug: PlantedBug, source: string, excerpt: Excerpt): CodeCut {
  const { file, first, last, changed = [] } = excerpt;
  const lines = source.split('\n');
  /** Where these lines start between two places of the file, which must be one place. */
  const find = (text: string, from: number, to: number): number => {
    const wanted = text.split('\n').map((line) => line.trim());
    const places: number[] = [];
    for (let place = from; place + wanted.length <= to; place += 1) {
      if (wanted.every((line, offset) => lines[place + offset]?.trim() === line))
        places.push(place);
    }
    const [only] = places;
    if (only === undefined || places.length > 1) {
      return stop(
        bug,
        `${file} has ${only === undefined ? 'no line' : `${String(places.length)} lines`} "${text}"`,
      );
    }
    return only;
  };
  const start = find(first, 0, lines.length);
  const end = find(last, start, lines.length) + last.split('\n').length;
  const marked = new Set(changed.map((text) => find(text, start, end)));
  const cut = lines.slice(start, end).map((text, offset) => ({
    text,
    // In code the name stands in single quotes; in a comment, in double ones.
    changed: marked.has(start + offset) || text.includes(`'${bug}'`),
  }));
  if (!cut.some((line) => line.changed)) {
    stop(bug, `no line of its excerpt from ${file} is the bug's`);
  }
  return {
    file,
    from: start + 1,
    to: end,
    href: `${onGitHub(file)}#L${String(start + 1)}-L${String(end)}`,
    lines: cut,
  };
}
