# Break My Database

A replicated database that runs in your browser, built to be broken: you cut its network and crash its servers, and a checker tells you whether any answer was wrong.

Live at <https://breakmydb.piercejosse.my.id>.

https://github.com/user-attachments/assets/09e8ef1a-c1c5-46d6-9113-9955260d6495

The video, in order: n4, the leader of a healthy run, is cut off and n5 is elected; then another run is loaded, led by n3 and with the bug `trust-the-clock` switched on, plays until a client reads an old value, and is taken back to before its faults.

## What it is

Five servers keep the same three keys in step with the Raft consensus algorithm, and four clients read and write them. The servers, their disks, their clocks and the network between them are simulated in one deterministic program. A run starts from a seed, the number that all its random choices are made from. On the same version of the engine, the same seed and the same faults always give the same run, so any run can be replayed from a link.

In [the Lab](https://breakmydb.piercejosse.my.id/lab) you can cut links, crash, pause and restart servers, slow a link, or make a server’s clock run fast or slow. After every event that may have changed a server, five rules are checked inside the servers. A separate checker looks only at what the clients were told, and asks whether a single machine could have given those answers, doing one operation at a time, each between its request and its answer. Answers for which that is possible are called linearizable. Eight bugs can be switched on, one at a time, to see the check catch them.

![The Lab: a trace of five servers in which the leader n4 is cut off and n5 is elected.](docs/demo.png)

In the picture each server is a line, and time runs to the right. The heavy line is a server that leads, a slanting line is a message, and a cross is a message that was lost. n4 has been cut off, and the others have elected n5.

If a run fails with no bug switched on, that is a real bug, in the database or in its checks, and the Lab links to [a form](.github/ISSUE_TEMPLATE/violation.yml) with the run’s address filled in.

## Run it

It needs Node 24, which brings Corepack; Corepack brings the pnpm version this project pins.

```sh
corepack enable    # once: puts pnpm on your path
pnpm install
pnpm dev           # the site at http://localhost:4321
```

The other commands:

```sh
pnpm exec playwright install             # once: the three browsers the tests drive
pnpm check                               # lint, types, tests, build, browser tests
pnpm fuzz                                # 100 seeds with random faults; names the first that fails
pnpm trace --seed 9C41-07E2              # one run, printed line by line
pnpm hunt --bug read-from-memory         # finds a run that shows the bug, shrinks it, and exits 1
pnpm trace --known count-old-terms       # the known run that shows the bug
pnpm bench                               # simulated events per second on this machine
pnpm count-tests                         # after a build: counts the tests, for the pages to print
pnpm social                              # after a build: draws the pictures that go with links to the site
pnpm demo                                # after a build: records the demo video
```

A trace has a line for everything that happens, often over a hundred thousand of them for a whole run. A broken rule is a line with `VIOLATION`. Near the end one line says how many rules were broken, and which. The very last line is the checker’s answer, which is about the clients alone: it can say “linearizable” when a rule was broken and no client was given a wrong answer. This prints only the broken rules:

```sh
pnpm trace --known count-old-terms | grep VIOLATION    # in PowerShell: | Select-String VIOLATION
```

## How it works

**The simulator** is a loop over one queue of events in virtual time ([`kernel/sim.ts`](src/engine/kernel/sim.ts)). Everything random comes from one seed, in a separate stream for each part ([`kernel/rng.ts`](src/engine/kernel/rng.ts)). A fault is an event in the same queue ([`kernel/faults.ts`](src/engine/kernel/faults.ts)). Every event is folded into a fingerprint, which shows whether a replay is the same run. The engine may not read a clock, wait or call the machine it runs on; the compiler and the linter together hold it to that ([decision 4](docs/decisions/0004-the-engine-is-fenced-twice.md)).

**The database** follows Raft, which numbers its elections: a term is the time from one election to the next, and has one leader at most. It is one function per server, [`raft/step.ts`](src/engine/raft/step.ts): it takes the server’s state and one input, and returns the new state and what to send, save or answer. [`run.ts`](src/engine/run.ts) carries that out, the save first. Each server builds its key-value store from the log and applies a retried request once ([`kv/sessions.ts`](src/engine/kv/sessions.ts)).

**The checks** are the five rules in [`check/invariants.ts`](src/engine/check/invariants.ts) and the linearizability checker in [`check/linearizable.ts`](src/engine/check/linearizable.ts), a Wing and Gong search with Lowe’s memoisation, one key at a time. When no order of the operations explains the answers, [`check/explain.ts`](src/engine/check/explain.ts) says why in one sentence.

**The hunt** runs seeds with random faults until one fails ([`search/hunt.ts`](src/engine/search/hunt.ts)), then leaves faults out while the run still fails in the same way ([`search/shrink.ts`](src/engine/search/shrink.ts)). It stops when no single fault can be left out, or after 300 runs, so what is left is not always the fewest faults there are. The Lab has the same hunt in a panel, over up to 2,000 seeds.

**The Lab** runs all this in a web worker, so the page stays responsive. [`lab/session.ts`](src/lab/session.ts) plays the run, keeps a snapshot every 500 events and goes back in time from the nearest one. A run link holds the version of the engine, the seed, the planted bug, the two chaos switches (messages lost, repeated or late at random; faults at random), the faults with their times, a count of events, and the fingerprint the run has there. It sits after the `#` in the address, so opening it sends it to no server. [`record/link.ts`](src/engine/record/link.ts) decodes it strictly.

**The site** is static pages. No page runs inline code or carries inline style, so one fixed content policy in [`vercel.json`](vercel.json) covers them all ([decision 1](docs/decisions/0001-one-static-security-policy.md)). There are no cookies, and nothing is loaded from another site. The home page’s first screen plays a live run, unless the visitor asks for less motion. The runs under it are made while the site is built ([`build/runs.ts`](src/build/runs.ts)), and the counts of the tests and of the last campaign come from files that two tools write ([`src/content`](src/content)).

The reasons for the other main choices are in [`docs/decisions`](docs/decisions).

## What the tests prove

| Tests                                                                                                                    | Count | What they prove                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`tests/engine`](tests/engine)                                                                                           | 549   | The same seed gives the same run. Raft keeps its rules through 100 rounds of 400 random steps. The checker agrees with a search that tries every order on 2,000 small histories. Each planted bug fails in its known run, and the same run is clean without it. |
| [`tests/lab`](tests/lab), [`tests/picture`](tests/picture), [`tests/site`](tests/site)                                   | 475   | Going back in time and on again ends where the run would have, and the pictures show what the trace holds.                                                                                                                                                      |
| [`tests/tools`](tests/tools)                                                                                             | 154   | The command-line tools compute the same runs under plain Node as the tests do.                                                                                                                                                                                  |
| [`tests/lint`](tests/lint), [`tests/config`](tests/config), [`tests/repo`](tests/repo), [`tests/support`](tests/support) | 121   | The engine’s fence refuses what it should, every security header has its expected value, every CI action is pinned to a commit, and no build output and no file named like a secret is tracked.                                                                 |
| [`tests/build`](tests/build)                                                                                             | 294   | No built page runs inline code or carries inline style, and each has its title, description and address.                                                                                                                                                        |
| [`tests/e2e`](tests/e2e)                                                                                                 | 376   | Chromium, Firefox and WebKit compute four whole runs exactly as Node does. The Lab works by keyboard, a copied link replays to the same moment, every page passes the axe accessibility checker, and no page breaks the content policy.                         |
| [`tests/live`](tests/live)                                                                                               | 6     | The deployed site sends the headers this repository says it does. Runs after each deployment and once a week.                                                                                                                                                   |

On every pull request and every push to `main`, CI runs `pnpm check` and then 90 seconds of seeds with random faults. Every night it runs 25 minutes more, from seeds that no earlier night has run. The last recorded campaign ran 10,000 seeds, 599,974,023 events and 39,608,573 answered operations. It broke no rule, and every history could be explained by one order of its operations.

## The eight planted bugs

Each breaks or bends one part of the Raft paper and is switched on by its name ([`raft/bugs.ts`](src/engine/raft/bugs.ts)). The last column says what catches it first in its known run, which `pnpm trace --known <name>` prints.

| Bug                    | The mistake                                                                                             | What catches it                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `vote-for-anyone`      | A vote is granted without comparing logs (5.4.1).                                                       | Rule: leader completeness                              |
| `count-old-terms`      | A leader commits an entry of an earlier term by counting its copies (5.4.2, Figure 8).                  | Rule: leader completeness                              |
| `forget-the-vote`      | A granted vote is not saved, so it does not survive a crash (5.2, Figure 2).                            | Rule: one leader per term                              |
| `answer-before-saving` | A follower answers for new entries before they are safe on its disk (Figure 2).                         | Rule: acknowledged write kept                          |
| `read-from-memory`     | A leader answers a read from its own memory without confirming that it still leads (section 8).         | The checker: a stale read                              |
| `trust-the-clock`      | A leader answers reads under a time lease, which fails when the clocks drift too far apart (section 8). | The checker: a stale read                              |
| `apply-twice`          | A retried request is not recognised, so it can be applied twice (section 8).                            | The checker: a change reported as failed that happened |
| `keep-the-wrong-tail`  | A follower keeps its own entry where the leader’s log has another of a different term (5.3).            | Rule: state machine safety                             |

The sections are those of Ongaro and Ousterhout, “In Search of an Understandable Consensus Algorithm”, extended version. Three of the bugs break none of the five rules, so only the checker sees them.

Random faults catch five of the eight within the first two seeds. In 5,000 seeds each they catch none of the other three:

- `forget-the-vote` needs a server to crash and come back between two requests for its vote in the same term.
- `trust-the-clock` needs the clocks to drift so far apart that the leader’s lease outlasts the others’ promise, and a new leader to be elected while that lease still runs.
- `count-old-terms` needs a newly elected leader to meet a server that lacks at least 64 of its old entries, so that one message carries old entries alone. Then a server without those entries has to win an election before three servers hold an entry of that leader’s new term.

For those three, [a script](tests/engine/bugs/directed.ts) places each fault at an exact time. [`search/known.ts`](src/engine/search/known.ts) keeps one failing run for each of the eight.

## Mistakes found so far

Random runs have not yet found a bug in the database itself. Two mistakes were found by reading: one of the five rules was first worded too strictly, and the lease in `trust-the-clock` forgot a promise when a server restarted. [`docs/found-bugs.md`](docs/found-bugs.md) has both, each with a run that shows it and the test that holds the fix.

## Limits

- Five servers, four clients, three keys. Servers cannot join or leave a cluster, and the log is never compacted.
- A run ends at 120 virtual seconds or 60,000 events. With random faults on, it is nearly always the events.
- A link made by another version of the engine may give another run. Its fingerprint shows a difference up to the link’s moment, and the Lab says so.
- A disk can lose what was not yet saved, but a save takes no time, and a crash comes between two events, never in the middle of a save. A message can be lost, repeated or late. Neither a disk nor a message is ever damaged, and a link is always cut in both directions.
- The checker has a budget of 2,000,000 steps for a history. Past it the answer is “not decided”, which is not counted as a failure.
- A clean fuzz run says that random faults found nothing in those seeds. The three bugs above show what they can miss.
- Every read goes through the log. That is correct and slower than a lease or a read index.

## Development dependencies

`package.json` has no `dependencies`, only these, for development:

| Package                               | Why it is here                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `astro`                               | Builds the pages to static HTML and bundles the Lab’s scripts                                                 |
| `@astrojs/sitemap`                    | Writes the sitemap from the built pages                                                                       |
| `@astrojs/check`                      | Checks the types in `.astro` files                                                                            |
| `typescript`                          | The language; on 6.0 until two of these packages accept 7 ([decision 2](docs/decisions/0002-typescript-6.md)) |
| `@types/node`                         | Node’s types, for the tools and the tests                                                                     |
| `vitest`                              | Runs every test that needs no browser                                                                         |
| `@playwright/test`                    | Drives a real browser against the built site                                                                  |
| `@axe-core/playwright`                | Runs the axe accessibility checker in those tests                                                             |
| `eslint`                              | Holds the code to its rules, the engine’s fence among them                                                    |
| `@eslint/js`                          | ESLint’s own recommended rules                                                                                |
| `typescript-eslint`                   | Lint rules that know the types                                                                                |
| `eslint-plugin-astro`                 | Lint rules for `.astro` files                                                                                 |
| `prettier`                            | One format for every file                                                                                     |
| `prettier-plugin-astro`               | The same for `.astro` files                                                                                   |
| `@fontsource/besley`                  | The display typeface, served from the site itself                                                             |
| `@fontsource-variable/libre-franklin` | The text typeface, served from the site itself                                                                |

No version younger than seven days is installed ([decision 3](docs/decisions/0003-dependencies-wait-seven-days.md)).

## Deploying it

Vercel builds the site from `main`. The project there needs one environment variable, `ENABLE_EXPERIMENTAL_COREPACK=1`. With it Vercel runs the pnpm version pinned in `package.json`.

## Credits and licence

Made by [Pierce Josse](https://piercejosse.my.id/). The code is under the MIT licence: see [`LICENSE`](LICENSE).

The database follows the Raft paper by Diego Ongaro and John Ousterhout. The random number generator is `xoshiro128**` by David Blackman and Sebastiano Vigna. The typefaces, Besley and Libre Franklin, are under the SIL Open Font License 1.1. The archive pictures are credited in [`src/content/credits.ts`](src/content/credits.ts) and on the [colophon](https://breakmydb.piercejosse.my.id/colophon).

To report a security problem, see [`SECURITY.md`](SECURITY.md).
