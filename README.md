# Break My Database

A replicated database that runs in your browser, built to be broken. You cut the network, crash servers and skew clocks, and a checker tells you whether any data was lost.

This is the early part of the build. The site shell, its security headers and the test setup are in place. The simulator and the database come next.

What exists so far is live at <https://breakmydb.piercejosse.my.id>.

## Run it

Needs Node 24 and pnpm 12 (through Corepack).

```sh
pnpm install
pnpm dev      # the site at http://localhost:4321
pnpm check    # lint, types, tests, build, browser tests
```

## How the site is served

Static pages on Vercel. No server code, no cookies, nothing loaded from another site. Every response header that matters is set in `vercel.json`, and `tests/support/expected-headers.ts` holds the expected values. The build fails if any page contains inline script or style.

The reasons behind the main choices are in `docs/decisions/`.

## Licence

MIT. See `LICENSE`.
