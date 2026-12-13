# Found bugs

These are the mistakes found so far in the database or in the checks that watch it. For each one: how it showed, the cause, the fix, and the test that now forces it without a seed, because a seed only replays on the engine version that produced it. The simulator runs its own database with random faults (servers crash and restart, links are cut and healed, servers pause, clocks run fast or slow) and checks five rules after every event.

## The leader completeness check reported a late leader of an older term

The check was wrong here, not the database, and the mistake was seen by reading before the simulator ever ran the check. It is written down because the simulator, given the old check later, found it by itself.

Rule 4 of the checks, Leader Completeness, was first worded in the plan as: a server that has just become leader holds every entry committed so far. The paper's property (section 5.4, Figure 3) is narrower: an entry committed in a term is held by the leaders of all higher terms. An older term can still be won after a later one has committed, by a candidate whose votes arrive late, and that is correct Raft.

With the first wording put back in a copy of the engine, version 1, `node tools/fuzz.ts` stopped at seed 74, at 65.116791 s of virtual time:

```
seed 74 broke a rule at 65.116791 s: leader completeness: n1 leads term 123 without the committed entry at position 2416
```

The trace of seed 74 shows how. n1 asks for votes in term 123 and is paused 6 ms later. All four other servers grant the vote, but the votes reach n1 only when it resumes, 0.68 s later. n5 wins term 124, appends its no-op at position 2416, and commits it once n4's answer makes a majority. When n1 resumes, the votes of n3 and n5 make it the leader of term 123, without that entry. In the same instant it handles the rest of what waited through the pause: the votes of n4 and n2, then four client requests, from c1, c4, c3 and c2, each appended to its log as leader of term 123. Only then does n5's append-entries #32502 reach it and make it a follower of term 124.

Only the lines that matter are shown; `...` marks where lines are left out.

```
 64.427740  n1 is a candidate in term 123
 ...
 64.433653  fault: pause n1 for 0.683138 s
 ...
 64.687035  n5 is the leader of term 124
 ...
 64.694857  n5 => n3  #32504 append-entries term 124, after 2415 in term 89, 1 entry, commit 2414
 ...
 64.848317  n4 => n5  #32559 append-result term 124 matches to 2418
 ...
 64.861086  n5 -> n2  #32570 append-entries term 124, after 2377 in term 89, 43 entries, commit 2419
 ...
 65.116791  n3 => n1  #32474 vote term 123 granted
 65.116791  n5 => n1  #32477 vote term 123 granted
 65.116791  n1 is the leader of term 123
 ...
 65.116791  n4 => n1  #32475 vote term 123 granted
 65.116791  n2 => n1  #32476 vote term 123 granted
 65.116791  c1 => n1  #32482 request 576: write z = 9221
 ...
 65.116791  c4 => n1  #32488 request 552: read x
 ...
 65.116791  c3 => n1  #32493 request 573: read z
 ...
 65.116791  c2 => n1  #32494 request 581: write y = 9302
 ...
 65.116791  n1 -> n5  #32697 append-entries term 123, after 2415 in term 89, 5 entries, commit 2414
 65.116791  n5 => n1  #32502 append-entries term 124, after 2415 in term 89, 1 entry, commit 2414
 65.116791  n1 is a follower in term 124
```

The fix, made before the check first ran: a new leader is asked only for the positions committed in a term below its own. With it, seed 74 runs to its end with no rule broken. The test is "lets a late leader of an older term be" in `tests/engine/check/invariants.test.ts`.
