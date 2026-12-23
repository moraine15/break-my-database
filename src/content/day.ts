/** A day as the pages write it: "2026-12-30" as "30 December 2026", its number kept to its month. */
export const written = (day: string): string =>
  new Date(`${day}T00:00:00Z`)
    .toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    })
    .replace(' ', '\u00a0');

/**
 * The day of a moment, "2026-12-30" of "2026-12-30T09:00:00+07:00": the day in the zone the moment
 * is given in, whatever the zone of the machine that builds the page.
 */
export function dayOf(moment: string): string {
  const day = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.exec(moment)?.[1];
  if (day === undefined) throw new Error(`"${moment}" is no moment with its zone`);
  return day;
}
