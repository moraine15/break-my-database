# Tools run as plain TypeScript

11 December 2026

The engine runs in the browser, in tests, at build time and from command-line tools such as the benchmark. Node 24 runs a TypeScript file by stripping its types, with no build step. It asks two things: a relative import names its file with `.ts`, and the code uses no syntax that has to be rewritten, such as enums, namespaces and parameter properties.

Tools are `.ts` files run by `node` itself. Every import inside `src/engine` ends in `.ts`, held by a lint rule. The compiler refuses syntax that cannot be stripped. A test runs the benchmark under plain Node on every check.

The cost: paths that look unusual to some readers, and no enums. Tagged unions do that work here anyway.
