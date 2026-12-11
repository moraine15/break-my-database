# A fault lands on the next microsecond

11 December 2026

A run link has to replay a run exactly, the visitor's faults included. Live, a fault arrives between two events. In a replay it is known from the start. If the fault and another event fall on the same instant, the two cases could put them in a different order, and the runs would part.

An injected fault takes effect at the start of the next microsecond, ahead of every other event of that instant, in the order the faults were injected. The run's description stores that time. No event of that instant can have run yet when the fault is injected, so the live run and the replay agree.

The cost: a fault is never instant. It is one microsecond late, which nobody can see at any playback speed.
