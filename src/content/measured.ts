// What outside tools said of the live site, measured by hand. The colophon prints a table of these
// as soon as there is one; until then it says that they are run at launch.

export interface Measured {
  /** The tool by its name. */
  readonly tool: string;
  /** Its address, or its page about this site; null for a tool of the repository's own. */
  readonly href: string | null;
  /** The grade or the score as the tool gives it. */
  readonly result: string;
  /** The day it was measured: "2026-12-30". */
  readonly day: string;
}

export const measured: readonly Measured[] = [];
