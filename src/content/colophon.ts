// The colophon's own words for what it reads from the project's files: a line for each response
// header of vercel.json, and a reason for each package of package.json. src/build/colophon.ts puts
// them together, and stops the build when one of them is missing or left over.

export interface HeaderLine {
  readonly does: string;
  /** Said after it once a second rule of vercel.json sends the header with another value. */
  readonly exception?: string;
}

export const HEADER_LINES: Readonly<Record<string, HeaderLine>> = {
  'Content-Security-Policy': {
    does: 'Lets a page load files from this site only and run no script or style written into the page. The one Trusted Types policy it names may only start the Lab’s worker.',
  },
  'Strict-Transport-Security': {
    does: 'Tells the browser to use HTTPS for this site and its subdomains for the next two years.',
  },
  'X-Content-Type-Options': {
    does: 'Stops the browser guessing that a file is something other than what the server says it is.',
  },
  'Referrer-Policy': {
    does: 'When you follow a link to another site, tells that site which site you came from and not which page.',
  },
  'Cross-Origin-Opener-Policy': {
    does: 'Keeps a window that another site opened from holding on to this one.',
  },
  'Cross-Origin-Resource-Policy': {
    does: 'Stops other sites loading these files into their own pages.',
    exception: 'The social preview images are the exception.',
  },
  'X-Frame-Options': {
    does: 'Forbids framing in older browsers. The content policy forbids it in the rest.',
  },
  'Permissions-Policy': {
    does: 'Turns off the camera, the microphone, location and every other device feature on its list.',
  },
  'Cache-Control': {
    does: 'Only for files with a fingerprint in their name: the browser may keep them for a year.',
  },
};

/** In the order of the table. */
export const PACKAGE_REASONS: Readonly<Record<string, string>> = {
  astro: 'Builds the pages to static HTML and bundles the Lab’s scripts.',
  '@astrojs/sitemap': 'Writes the sitemap from the built pages.',
  '@astrojs/check': 'Checks the types in .astro files.',
  typescript: 'The language, kept on 6.0 because two of the tools here do not accept 7 yet.',
  '@types/node': 'The types of Node, for the command-line tools and the tests.',
  vitest: 'Runs every test that needs no browser.',
  '@playwright/test': 'Drives real browsers against the built site.',
  '@axe-core/playwright': 'Runs the axe accessibility checker inside those browser tests.',
  eslint: 'Holds the code to its rules, the engine’s fence among them.',
  '@eslint/js': 'ESLint’s own recommended rules.',
  'typescript-eslint': 'Lint rules that know the types.',
  'eslint-plugin-astro': 'Lint rules for .astro files.',
  prettier: 'One format for every file.',
  'prettier-plugin-astro': 'The same for .astro files.',
  '@fontsource/besley': 'The display typeface, as files the site serves itself.',
  '@fontsource-variable/libre-franklin': 'The text typeface, the same way.',
};
