import { statSync } from 'node:fs';
import { site } from '../site.config.ts';

/**
 * A file or a folder of this repository on GitHub, by its path from the top. A path that is not in
 * the checkout the site is built from stops the build.
 */
export function onGitHub(path: string): string {
  const found = statSync(path, { throwIfNoEntry: false });
  if (found === undefined) {
    throw new Error(`a page links to "${path}", which is not in the repository`);
  }
  return `${site.repository}/${found.isDirectory() ? 'tree' : 'blob'}/main/${path}`;
}
