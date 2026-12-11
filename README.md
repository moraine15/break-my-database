# Break My Database

A replicated database that runs in your browser, built to be broken. You cut the network, crash servers and skew clocks, and a checker tells you whether any data was lost.

This is the early part of the build. The site shell, its security headers and the test setup are in place, and so is the simulator's kernel in `src/engine/kernel`: seeded random numbers, an event queue, a clock and a disk for each server, a network, and faults that arrive as events. The same seed and the same faults always give the same run; `tests/engine/kernel/determinism.test.ts` holds that. The database that runs on top of it comes next.

What exists so far is live at <https://breakmydb.piercejosse.my.id>.

## Run it

Needs Node 24. It brings Corepack, and Corepack brings the pnpm version this project pins.

```sh
corepack enable                          # once: puts pnpm on your path
pnpm install
pnpm exec playwright install chromium    # once: the browser the tests drive
pnpm dev                                 # the site at http://localhost:4321
pnpm check                               # lint, types, tests, build, browser tests
pnpm bench                               # simulated events per second on this machine
```

## How the site is served

Static pages on Vercel. No server code, no cookies, nothing loaded from another site. Every response header that matters is set in `vercel.json`, and `tests/support/expected-headers.ts` holds the expected values. `pnpm check` fails if any built page contains inline script or style.

The reasons behind the main choices are in `docs/decisions/`.

## Licence

MIT. See `LICENSE`.
