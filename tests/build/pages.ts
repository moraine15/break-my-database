import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

function htmlFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return htmlFiles(path);
    return entry.name.endsWith('.html') ? [path] : [];
  });
}

/** Every HTML file the build produced, so that no page can escape the checks. */
export const pages = htmlFiles('dist').map((path) => ({
  file: relative('dist', path).replaceAll('\\', '/'),
  html: readFileSync(path, 'utf8'),
}));
