# Dependencies wait seven days

10 December 2026

Most poisoned npm releases are noticed and removed within days of being published. A project that installs the newest version of everything the moment it appears is the one that gets them.

pnpm is set to install nothing younger than seven days (`minimumReleaseAge` in `pnpm-workspace.yaml`), and it runs no dependency's install script unless that package is on an allow list. `tests/repo/hygiene.test.ts` fails if either setting is weakened. Dependabot waits the same seven days before proposing an update.

The cost showed up on the first day: Astro 7.5.0 had been out for a few hours, so the project started on 7.4.14. A security fix in a dependency also arrives a week late unless it is exempted by hand.
