# An explanation says only what the history shows

23 December 2026

When no order of the operations explains the answers, the checker gives the longest order it found and the answers that do not fit after it. That is one order of many. A sentence made from it alone can be false, and a reader can check it against the trace.

`check/explain.ts` takes from the search where it got stuck, and holds what it says to the history itself. A read is called stale only if the newer value had been acknowledged or read before it was asked for, and the history shows its own value to be older. Clients never write a value twice, so this can be told. When none of this shows, the sentence is "No order of the operations on x explains ...", which is always true.

No sentence says that a write was lost. To the clients a lost write and a hidden one look the same: a server that is cut off can go on giving the old value. So when a run is over and nobody saw the new one, the sentence says that much, in this form: "c1's write of x = 37 was acknowledged at 3.101200 s, but c2 read x = 21 at 3.204500 s, and no later read saw 37." That one is of a history written by hand, in `tests/engine/check/explain.test.ts`.

The cost: some failures get the plain sentence where a person could say more. Whether a write is really gone is for the five rules, which look inside the servers.
