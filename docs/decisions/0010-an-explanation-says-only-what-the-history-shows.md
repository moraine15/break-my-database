# An explanation says only what the history shows

20 December 2026

When no order of the operations explains the answers, the checker gives the longest order it found and the answers that do not fit after it. That is one order of many. A sentence made from it alone, such as "this write was lost", can be false: in another order the same write was merely overwritten. A reader who checks the sentence against the trace would find the tool wrong about its own finding.

`check/explain.ts` takes from the search where it got stuck, and holds what it says to the history itself. A read is called stale only if the newer value had been acknowledged, or read, before the read was asked for, and the history shows the value it saw to be the older one. That rests on clients never writing the same value twice. A write is called lost only if, besides, no later read saw it or a value that could have replaced it, and the sentence says that no later read saw it. When nothing of this can be shown, the sentence is "No order of the operations on x explains ...", which is always true.

The cost: some failures get the plain sentence where a person reading the trace could say more. A sentence can also change while a run goes on: a lost write becomes a stale read once somebody reads the new value.
