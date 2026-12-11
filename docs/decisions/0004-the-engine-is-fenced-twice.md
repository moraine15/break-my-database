# The engine is fenced twice

11 December 2026

The simulator has to compute the same run in every browser and in Node, or a run link means nothing. So the code in `src/engine` may not read a clock, use chance, wait for anything, or call the machine it runs on.

A list of forbidden names cannot keep that promise alone, because every host has names the list has not heard of. So the engine has its own `tsconfig.json`, which shows the compiler the language library and nothing else: no browser types, no Node types, no JavaScript files, nothing from outside the folder. A host API has no name there and does not compile.

Lint covers what the language itself offers and the engine may not use: `Date`, `Math.random`, promises and async code, the Math functions and the `**` operator whose rounding a browser may choose, methods whose answer depends on the machine's language, `sort()` without a comparator, `try`, and any import that leaves the folder. A comment in an engine file cannot switch a rule off.

`tests/lint/engine-purity.test.ts` holds one forbidden line for each of these, and fails when a rule, a name or a compiler setting is taken away.

The cost: a path may climb one folder at most, so the engine stays one folder deep. Lint refuses a `let` at the top of a module, but two things neither tool can see stay a matter of review: recursion, and a `const` at the top of a module that holds a Map or an array.
