# Chaos is a schedule made from the seed

13 December 2026

With chaos on, a run has to meet faults at random: crashes, cuts, pauses, clocks that run fast or slow. A run link has to replay that run exactly, and it has to do so also when a visitor added faults by hand, perhaps at the same instant as one of chaos's own. A fault that chaos decided on in the middle of the run, from what the run had done so far, would have to land in the same place in the replay as live, next to the visitor's faults, and nothing would make sure it did.

Chaos is a list of faults made from the seed before the run starts, on a random stream of its own, `faults`. It waits in the queue from the first event, exactly like the faults of a run link, so a live run and its replay hold the same list from the start. At one instant the schedule's faults come first, and a fault the visitor injects there comes after them, live and in the replay alike. The schedule holds 96 faults at most, which leaves 160 of the kernel's 256 for the visitor. Each crash is followed by a restart and each cut by a heal, so the cluster always gets a chance to recover. The run's description lists only the visitor's faults: the seed and the chaos switch make the rest.

The cost: chaos cannot react to what the cluster does. It cannot aim at the current leader or strike just as an election ends, so some histories that a reacting chaos would find are found only by luck. A hunt that shrinks a chaos run to its smallest failing form (Plan 5) cannot drop single faults from a schedule that no description lists: it has to turn the schedule into listed faults first.
