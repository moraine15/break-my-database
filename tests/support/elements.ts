/** An element of a built page: its name, its attributes as they are written, what stands in it. */
export interface PageElement {
  readonly name: string;
  readonly attributes: string;
  readonly parent: PageElement | null;
  readonly children: PageElement[];
}

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

/**
 * Every element of a page of our own build, in the order they open. The build closes every element
 * that has an end, so a list of the open ones is enough; a page where that is not so throws.
 */
export function elements(html: string): PageElement[] {
  const all: PageElement[] = [];
  let open: PageElement | null = null;
  for (const [tag, end, name = '', attributes = ''] of html.matchAll(
    /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g,
  )) {
    if (end === '/') {
      if (open?.name !== name) throw new Error(`${tag} closes <${open?.name ?? 'nothing'}>`);
      open = open.parent;
      continue;
    }
    const element: PageElement = { name, attributes, parent: open, children: [] };
    open?.children.push(element);
    all.push(element);
    if (!VOID.has(name) && !attributes.endsWith('/')) open = element;
  }
  if (open !== null) throw new Error(`<${open.name}> is not closed`);
  return all;
}
