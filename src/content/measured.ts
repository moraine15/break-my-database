// What outside tools said of the live site, measured by hand. The colophon prints a table of these
// as soon as there is one; until then it says that they are run at launch.

export interface Measured {
  /** The tool by its name. */
  readonly tool: string;
  /** Its address, or its page about this site; null for a tool of the repository's own. */
  readonly href: string | null;
  /** The grade or the score as the tool gives it. */
  readonly result: string;
  /** The day it was measured: "2026-12-30". */
  readonly day: string;
}

export const measured: readonly Measured[] = [
  {
    tool: 'MDN HTTP Observatory',
    href: 'https://developer.mozilla.org/en-US/observatory/analyze?host=breakmydb.piercejosse.my.id',
    result: 'A+: 140 of 100 points, 12 of 12 tests passed.',
    day: '2026-12-23',
  },
  {
    tool: 'Google’s CSP Evaluator',
    href: 'https://csp-evaluator.withgoogle.com/?csp=https://breakmydb.piercejosse.my.id',
    result:
      "Nothing to say against 13 of the 14 directives. Its one remark: script-src 'self' is weak where a site also serves JSONP, AngularJS or uploaded files. This one serves none.",
    day: '2026-12-23',
  },
  {
    tool: 'Qualys SSL Labs',
    href: 'https://www.ssllabs.com/ssltest/analyze.html?d=breakmydb.piercejosse.my.id',
    result:
      'A+ on one of the site’s two addresses, A on the other. That one turned the tool away, so it did not see the header there that asks for HTTPS.',
    day: '2026-12-23',
  },
  {
    tool: 'PageSpeed Insights, on a phone',
    href: 'https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fbreakmydb.piercejosse.my.id%2F',
    result:
      '100 of 100 for performance, accessibility, best practices and search: the home page, the Lab, the method page and one case.',
    day: '2026-12-23',
  },
  {
    tool: 'Google’s Rich Results Test',
    href: 'https://search.google.com/test/rich-results?url=https%3A%2F%2Fbreakmydb.piercejosse.my.id%2Fcases%2Ftrust-the-clock',
    result: 'The article and its breadcrumbs are valid: one case.',
    day: '2026-12-23',
  },
  {
    tool: 'The Nu HTML checker',
    href: 'https://github.com/validator/validator',
    result: 'No errors on any of the 13 pages.',
    day: '2026-12-23',
  },
];
