import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

function htmlFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return htmlFiles(path);
    return entry.name.endsWith('.html') ? [path] : [];
  });
}

/**
 * Every HTML file the build produced, so that no page can escape the checks.
 * The address is where the site serves the file: / for index.html, /colophon
 * for colophon.html.
 */
export const pages = htmlFiles('dist').map((path) => {
  const file = relative('dist', path).replaceAll('\\', '/');
  return {
    file,
    address: file === 'index.html' ? '/' : `/${file.slice(0, -'.html'.length)}`,
    html: readFileSync(path, 'utf8'),
  };
});
