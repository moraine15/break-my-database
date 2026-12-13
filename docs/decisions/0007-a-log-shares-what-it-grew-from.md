# A log shares what it grew from

13 December 2026

A server is a value that never changes, so every append makes a new log. A healthy run appends about 20,000 times to logs that hold thousands of entries, and copying them each time would leave hundreds of megabytes of garbage. Going back in time makes it harder: a snapshot of a run is a handful of references, so the old versions of every log must stay alive and stay exactly as they were.

A log is a length over an array that it may share with the versions it grew from. Appending pushes onto the array when the log is the longest version of it, and copies first otherwise. Keeping a prefix only lowers the length. An entry below any version's length is never written again, so no version can change under a holder. Only `raft/log.ts` reads the array.

The cost: one field that no other file may touch, and a rule that a reader has to learn before changing the log. A test holds it to account by running thousands of random appends, prefixes and copies on logs and on plain arrays and comparing every version with its plain twin after each step.
