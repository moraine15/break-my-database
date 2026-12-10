/** A start tag. A ">" inside a quoted attribute value does not end it. */
const START_TAG = /<[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi;

// An attribute name comes after a space, a quote or a slash. That keeps
// data-src and data-style from being taken for src and style.
const SOURCE = /[\s"'/]src\s*=/i;
const STYLE_OR_HANDLER = /[\s"'/](?:style|on[a-z]+)\s*=/i;

/**
 * Every tag in a page that carries code of its own: a script with no source, a
 * style element, a style attribute or an event-handler attribute. The content
 * policy forbids all four. A structured-data block is data, not code.
 *
 * When in doubt it reports: markup quoted inside a comment or a data block is
 * listed as well.
 */
export function inlineCode(html: string): string[] {
  const tags = html.match(START_TAG) ?? [];
  return tags.filter((tag) => {
    if (/^<script\b/i.test(tag)) {
      return !SOURCE.test(tag) && !tag.includes('type="application/ld+json"');
    }
    return /^<style\b/i.test(tag) || STYLE_OR_HANDLER.test(tag);
  });
}
