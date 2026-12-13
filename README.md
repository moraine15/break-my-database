# Break My Database

A replicated database that runs in your browser, built to be broken. You cut the network, crash servers and skew clocks, and a checker tells you whether any data was lost.

This is the early part of the build. The site shell, its security headers and the test setup are in place, and so is the simulator's kernel in `src/engine/kernel`: seeded random numbers, an event queue, a clock and a disk for each server, a network, and faults that arrive as events. The same seed and the same faults always give the same run; `tests/engine/kernel/determinism.test.ts` holds that. The database runs on top of it: five servers that agree on one log with Raft, a key-value store that applies each request once, and four simulated clients whose every request and answer is recorded. After every event the run checks five rules, among them one leader per term and that an acknowledged write is never lost. In the last campaign, 10,000 seeds with random faults ran to their end and broke no rule; what the simulator has found so far is in [`docs/found-bugs.md`](docs/found-bugs.md). A check that the answers clients saw are linearizable, and eight bugs you can switch on to watch the checks catch them, come next. The database is not on the site yet.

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
pnpm fuzz                                # 100 seeds with random faults; says which seed broke a rule
pnpm trace --seed 1                      # one run, printed line by line
```

## How the site is served

Static pages on Vercel. No server code, no cookies, nothing loaded from another site. Every response header that matters is set in `vercel.json`, and `tests/support/expected-headers.ts` holds the expected values. `pnpm check` fails if any built page contains inline script or style.

The reasons behind the main choices are in `docs/decisions/`.

## Licence

MIT. See `LICENSE`.
