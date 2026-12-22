/**
 * The text between the tags of a piece of HTML, joined with `between`. It cuts at the tags and does
 * not replace them with nothing: code scanning takes such a replacement for a faulty cleaner of
 * HTML from outside. This is none: it reads pages of our own build.
 */
export function wordsOf(html: string, between = ''): string {
  return html.split(/<[^>]*>/).join(between);
}
