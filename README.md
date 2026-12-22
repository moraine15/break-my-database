# Break My Database

A replicated database that runs in your browser, built to be broken. You cut the network, crash servers and skew clocks, and a checker tells you whether any data was lost.

This is the early part of the build. The site shell, its security headers and the test setup are in place, and so is the simulator's kernel in `src/engine/kernel`: seeded random numbers, an event queue, a clock and a disk for each server, a network, and faults that arrive as events. The same seed and the same faults always give the same run; `tests/engine/kernel/determinism.test.ts` holds that. The database runs on top of it: five servers that agree on one log with Raft, a key-value store that applies each request once, and four simulated clients whose every request and answer is recorded. After every event the run checks five rules, among them one leader per term and that an acknowledged write is never lost. In the last campaign, 10,000 seeds with random faults ran to their end and broke no rule. The mistakes found so far are in [`docs/found-bugs.md`](docs/found-bugs.md). The database is not on the site yet.

## The checker and the eight bugs

The five rules look inside the servers. The checker looks only at what the clients saw: every request and every answer, with their times. It searches for one order of the operations that a single machine could have produced, each taking effect between its request and its answer. If there is none, it says why in one sentence, for example that a client read a value after a newer one had been acknowledged. Eight bugs can be switched on, one at a time, each breaking a part of the Raft paper: `vote-for-anyone`, `count-old-terms`, `forget-the-vote`, `answer-before-saving`, `read-from-memory`, `trust-the-clock`, `apply-twice` and `keep-the-wrong-tail`. Seven of them change the code at one place; `trust-the-clock` is a real lease, and its bookkeeping changes the code at seven (`src/engine/raft/bugs.ts` names them). Five of them break one of the five rules. The other three, `read-from-memory`, `trust-the-clock` and `apply-twice`, break none of them, so only the checker sees them.

`pnpm hunt --bug <name>` runs seeds with random faults until one fails, then cuts that run down to the fewest faults it finds that still fail, and prints how the smallest run fails, whether the network still loses, doubles and delays messages in it, and its faults. That is not always the fewest there are: the cutting stops when no single fault can be left out. A run that breaks a rule still breaks the same rule, and a failure only the checker sees keeps the shape of its explanation, a stale read still a stale read; its time and the values in its sentence may differ. Random faults catch five of the eight bugs within the first two seeds. In 5,000 seeds they catch none of the other three, because each needs a fault at the right few milliseconds:

- `forget-the-vote` needs a server to crash and come back between two requests for its vote in the same term.
- `trust-the-clock` needs the leader's clock to slow down and the leader to be cut off while its lease still runs.
- `count-old-terms` needs a newly elected leader to meet a server that lacks at least 64 of its old entries, so that one message carries old entries alone. Then a server without those entries has to win an election before three servers hold an entry of that leader's new term.

For those three a run aimed at the bug places each fault at an exact time. `src/engine/search/known.ts` keeps one failing run for each of the eight bugs, `pnpm trace --known <name>` prints it, and `tests/engine/bugs/matrix.test.ts` checks that each still fails and that each runs clean without its bug.

What exists so far is live at <https://breakmydb.piercejosse.my.id>.

## Run it

Needs Node 24. It brings Corepack, and Corepack brings the pnpm version this project pins.

```sh
corepack enable                          # once: puts pnpm on your path
pnpm install
pnpm exec playwright install             # once: the three browsers the tests drive
pnpm dev                                 # the site at http://localhost:4321
pnpm check                               # lint, types, tests, build, browser tests, and the count of the tests
pnpm count-tests                         # after a build: writes how many tests there are for the pages to print
pnpm bench                               # simulated events per second on this machine
pnpm fuzz                                # 100 seeds with random faults; says which seed broke a rule
pnpm trace --seed 1                      # one run, printed line by line
pnpm hunt --bug read-from-memory         # a seed that shows the bug, cut down to the fewest faults it finds
pnpm trace --known count-old-terms       # the known run that shows the bug, line by line
```

What runs when: on every push to `main` and every pull request, CI runs `pnpm check` and then `node tools/fuzz.ts --seconds 90`, 90 seconds of seeds with random faults. Every night `.github/workflows/fuzz.yml` runs `node tools/fuzz.ts --seconds 1500`, 25 minutes, starting 100,000 seeds past the night before, so it runs seeds no earlier night ran. On this project's development machine a seed takes about a second; how many seeds a run in CI got through is in the last lines of its log. A seed that breaks a rule, whose answers no one order explains, or that stops the engine with an assertion fails the run and names the seed.

## How the site is served

Static pages on Vercel. No server code, no cookies, nothing loaded from another site. Every response header that matters is set in `vercel.json`, and `tests/support/expected-headers.ts` holds the expected values. `pnpm check` fails if any built page contains inline script or style.

The reasons behind the main choices are in `docs/decisions/`.

## The Lab

The Lab, at `/lab`, runs the database in your browser, in a web worker, and draws it as it happens. A fresh run plays by itself, slowly, unless your device asks for reduced motion; then it waits at its start until you press Play. You can play, pause, step, go one event back or drag a slider back in time, and choose one of five speeds. "Cut off the leader" is one button; nine forms do the rest: eight put in a fault (cut a link, cut a server off, split the cluster, crash, restart, pause, run a clock fast or slow, slow a link) and one heals everything. A chaos switch makes the network lose, double and delay messages and adds random faults. Choosing a planted bug loads a run known to fail with it, and "Run to the failure" plays it to the point where the check catches it. A run pauses by itself where the check finds a failure.

The home page's first screen is live in the same way: a fresh run plays at 1/20 speed in its open folder while that is on your screen, "Break it" cuts off the leader, and a link then opens that run in the Lab; with reduced motion asked for, nothing plays until you press "Break it". Under it the page prints runs made while the site was built: six seeds in a row with random faults, each a slip that opens its run in the Lab, and the recorded run as an itinerary. The eight bugs follow, then the counts of events, operations, seeds and tests.

"Hunt for a failing seed" runs up to 2,000 seeds in the worker, with chaos on and the chosen planted bug or none, until the check catches a failure. It then leaves out faults for as long as the run still fails the same way, and loads the smallest run it found, paused at its start.

"Copy link" gives the address of the run: the text after `#r=` holds its description, a count of events and a fingerprint, in at most 4,600 characters. It is after the `#`, so opening a link sends it to no server. It leaves your browser only if you choose to report the run: that puts the whole address into the issue form on GitHub. The worker decodes it strictly and replays the run, and says so if the replay gives another fingerprint.

The worker is started through one Trusted Types policy, `lab-worker`. The content policy in `vercel.json` names it, and `src/lab/client.ts` makes it; it hands out a script address only for the site's own worker file.

If a run fails with no planted bug switched on, that is a real bug in the database. The Lab then links to [the issue form](.github/ISSUE_TEMPLATE/violation.yml) with the run's address filled in.

## Licence

MIT. See `LICENSE`.
