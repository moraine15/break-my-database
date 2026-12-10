# One static security policy

10 December 2026

The site is static files on a host where the only place to set response headers is a configuration file. A strict content policy normally needs a hash or a nonce for every inline script and style, and those change with every build.

So no page contains inline script or inline style at all. Astro writes every script and stylesheet as its own file, fonts come in through ordinary stylesheets, and `tests/build/no-inline.test.ts` fails if an inline one appears. The whole policy is then a single fixed header in `vercel.json`, and `tests/support/expected-headers.ts` holds the value it must have.

The cost is a separate request for small things that could have been inlined. A feature that really needs inline code will have to bring a hashing step with it.
