/** The words of an attribute as a reader gets them. */
export const read = (written: string): string =>
  written.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&');

/** The contents of every meta tag of a page with this name, or this property. */
export function metas(html: string, key: string): string[] {
  const tags = html.match(/<meta [^>]*>/g) ?? [];
  return tags
    .filter((tag) => tag.includes(`name="${key}"`) || tag.includes(`property="${key}"`))
    .map((tag) => read(/content="([^"]*)"/.exec(tag)?.[1] ?? ''));
}

/** The one content of a tag that stands in the page once. */
export function meta(html: string, key: string): string {
  const [content, ...more] = metas(html, key);
  if (content === undefined || more.length > 0) throw new Error(`not one tag ${key}`);
  return content;
}
