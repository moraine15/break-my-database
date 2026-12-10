# TypeScript 6, not 7

10 December 2026

TypeScript 7 is the current release. Two tools this project depends on do not accept it yet: typescript-eslint 8 supports versions below 6.1 and refuses to load under 7, and `@astrojs/check` asks for 5 or 6.

The project stays on TypeScript 6.0 until both tools support 7.

The cost is slower type checks than the new compiler would give. Nothing in the code depends on a 7-only feature, so moving later is a version bump.
