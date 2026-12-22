# The Lab goes back from snapshots, in a worker

21 December 2026

The Lab has to play a run, go back in it and change its past while the page keeps answering. A run can hold 60,000 events: replaying it from its start at every move of the time slider would take longer the later the moment is. At full speed the engine on the page's own thread would hold up every click.

The engine runs in a web worker and talks to the page in messages (`lab/protocol.ts`). What a message does is in `lab/session.ts`, which knows no browser, so tests drive it by hand. It works in slices of 2,000 events at most, and messages are taken in between.

The session keeps a snapshot every 500 events. To go back it restores the last one before the moment and steps on from there. Servers, logs and saved states never change, so a snapshot shares them with the run and copies only the lists and tables around them. A fault put in by hand is kept with the event count it went in at, and goes in again when a replay reaches that count. One put into the past drops the faults and the snapshots after it.

The cost: the page knows only what it was last told, so it has to cope with late answers and with a worker that has gone quiet. A whole run's 121 snapshots stay in memory until another run starts.
