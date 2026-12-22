import { HEADER_LINES, PACKAGE_REASONS } from '../content/colophon.ts';

// The colophon's two tables, from the text of vercel.json and of package.json. The page says that
// they are complete, so a row that has no words stops the build, and so do words without a row.

export interface HeaderRow {
  readonly name: string;
  /** Exactly as it is sent. */
  readonly value: string;
  readonly does: string;
}

export interface PackageRow {
  readonly name: string;
  readonly why: string;
}

/** The headers in the order vercel.json sends them. */
export function headerRows(vercelJson: string): HeaderRow[] {
  const { headers: rules } = JSON.parse(vercelJson) as {
    headers: { headers: { key: string; value: string }[] }[];
  };
  const rows = new Map<string, HeaderRow>();
  for (const { key, value } of rules.flatMap(({ headers }) => headers)) {
    const line = HEADER_LINES[key];
    if (line === undefined) {
      throw new Error(`the colophon has no line for the header ${key}`);
    }
    // The first rule is the one for every address; a later one changes the header for some.
    const first = rows.get(key);
    if (first === undefined) {
      rows.set(key, { name: key, value, does: line.does });
    } else if (line.exception === undefined) {
      throw new Error(
        `a second rule of vercel.json sends ${key}, and the colophon has no words for that`,
      );
    } else {
      rows.set(key, { ...first, does: `${line.does} ${line.exception}` });
    }
  }
  for (const name of Object.keys(HEADER_LINES)) {
    if (!rows.has(name)) {
      throw new Error(
        `the colophon has a line for the header ${name}, which vercel.json does not send`,
      );
    }
  }
  return [...rows.values()];
}

/** The packages in the order of the colophon's own list. */
export function packageRows(packageJson: string): PackageRow[] {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(packageJson) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  if (Object.keys(dependencies).length > 0) {
    throw new Error('the colophon says that there is no runtime dependency, and there is one');
  }
  for (const name of Object.keys(devDependencies)) {
    if (PACKAGE_REASONS[name] === undefined) {
      throw new Error(`the colophon has no line for the package ${name}`);
    }
  }
  return Object.entries(PACKAGE_REASONS).map(([name, why]) => {
    if (devDependencies[name] === undefined) {
      throw new Error(
        `the colophon has a line for the package ${name}, which package.json does not list`,
      );
    }
    return { name, why };
  });
}
