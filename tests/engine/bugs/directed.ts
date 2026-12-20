import type { Intervention } from '../../../src/engine/kernel/faults.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';
import type { Micros, NodeId } from '../../../src/engine/kernel/units.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { createRun } from '../../../src/engine/run.ts';
import type { Run, RunDescription } from '../../../src/engine/run.ts';
import { described, leaderAt, SECOND } from './listed.ts';

// The scripts that built the directed runs in src/engine/search/known.ts: each steps a run, looks
// at it, and places each fault. Random faults miss these bugs, because each needs a fault inside
// a window a few milliseconds wide. tests/engine/bugs/directed.test.ts holds that each script
// still builds the description written there.

/** Steps the run until `holds`, which is asked before each event; throws if the run ends first. */
export function stepUntil(run: Run, holds: () => boolean, what: string): void {
  for (let event = 0; event <= 60_000; event += 1) {
    if (holds()) {
      return;
    }
    if (!run.step()) {
      break;
    }
  }
  throw new Error(`the run ended before ${what}`);
}

/** Injects the fault, which takes effect 1 µs from now; throws if the run refuses it. */
function inject(run: Run, fault: Intervention['fault']): void {
  const injected = run.inject(fault);
  if (!injected.ok) {
    throw new Error(`the run refused ${fault.kind}: ${injected.reason}`);
  }
}

const SERVERS = [0, 1, 2, 3, 4].map((node) => nodeId(node));

/**
 * "forget-the-vote" (Figure 2): in the seed's first second, a server V grants its vote to one
 * candidate while another candidate's request for the same term is on its way to V. V crashes 1 µs
 * after it grants and restarts 1 µs before the other request arrives. The first such moment whose
 * run then has two leaders of one term is the one kept.
 */
export function aimAtForgetTheVote(low: number): RunDescription {
  const bug: PlantedBug = 'forget-the-vote';
  const probe = createRun(described(low, bug, []));
  probe.runUntil(micros(SECOND));
  // Requests for votes sent and not yet delivered or lost, by message id.
  const onTheirWay = new Map<
    number,
    { readonly to: NodeId; readonly from: NodeId; readonly term: number; readonly arrives: Micros }
  >();
  const tries: Intervention[][] = [];
  for (const event of probe.trace()) {
    if (event.kind === 'sent' && event.message.kind === 'request-vote') {
      const arrives = micros(Math.min(...event.arrivals));
      onTheirWay.set(event.id, {
        to: event.to,
        from: event.from,
        term: event.message.term,
        arrives,
      });
    } else if (event.kind === 'delivered' || event.kind === 'lost') {
      onTheirWay.delete(event.id);
    } else if (event.kind === 'sent' && event.message.kind === 'vote' && event.message.granted) {
      const { at, from: voter, to: chosen, message } = event;
      for (const request of onTheirWay.values()) {
        if (
          request.to === voter &&
          request.from !== chosen &&
          request.term === message.term &&
          request.arrives - 1 > at + 1
        ) {
          tries.push([
            { at: micros(at + 1), fault: { kind: 'crash', node: voter } },
            { at: micros(request.arrives - 1), fault: { kind: 'restart', node: voter } },
          ]);
        }
      }
    }
  }
  for (const interventions of tries) {
    const description = described(low, bug, interventions);
    const run = createRun(description, { trace: false });
    run.runUntil(micros(2 * SECOND));
    if (run.verdict().violations.some(({ invariant }) => invariant === 'one-leader-per-term')) {
      return description;
    }
  }
  throw new Error(`seed ${String(low)} has no moment that gives two leaders of one term`);
}

/**
 * "count-old-terms" (5.4.2, Figure 8). O leads at 2 s. In this order:
 * 1. O is cut off, and two of the other four crash, so the two left cannot elect anyone. Clients
 *    still reach O, which appends their requests and commits none.
 * 2. When O holds 66 entries more than any of the others, the two restart, and the four elect W.
 * 3. 1 µs after W leads, W is cut off and crashes, its own first entry on its disk alone, and a
 *    third of the four, R3, crashes too. The two left are R1 and R2.
 * 4. 100 ms later every cut heals. Only O can be elected: R1 and R2 have shorter logs. O sends
 *    them 64 entries of its old term, without one of its own, and counting their copies commits
 *    them.
 * 5. 1 µs after O's commit index moves, O is cut off and W restarts. W's last entry has a later
 *    term than anything R1 and R2 hold, so they elect W, which lacks the 64.
 */
export function aimAtCountOldTerms(low: number): RunDescription {
  const run = createRun(described(low, 'count-old-terms', []), { trace: false });
  run.runUntil(micros(2 * SECOND));
  const server = (node: NodeId) => {
    const found = run.cluster()[node];
    if (found === undefined) {
      throw new Error('no such server');
    }
    return found;
  };
  const leaders = run.cluster().filter(({ state }) => state === 'leader');
  const [first] = leaders;
  if (first === undefined || leaders.length !== 1) {
    throw new Error(`seed ${String(low)} has ${String(leaders.length)} leaders at 2 s`);
  }
  const o = first.node;
  const oldTerm = first.term;
  const four = SERVERS.filter((node) => node !== o);
  const [down1, down2] = four;
  if (down1 === undefined || down2 === undefined) {
    throw new Error('five servers');
  }

  inject(run, { kind: 'isolate', node: o });
  inject(run, { kind: 'crash', node: down1 });
  inject(run, { kind: 'crash', node: down2 });
  stepUntil(
    run,
    () => server(o).logLength >= Math.max(...four.map((node) => server(node).logLength)) + 66,
    'the old leader held 66 entries more than the others',
  );

  inject(run, { kind: 'restart', node: down1 });
  inject(run, { kind: 'restart', node: down2 });
  stepUntil(
    run,
    () => four.some((node) => server(node).state === 'leader'),
    'the four elected a leader',
  );
  const w = four.find((node) => server(node).state === 'leader');
  const [r1, r2, r3] = four.filter((node) => node !== w);
  if (w === undefined || r1 === undefined || r2 === undefined || r3 === undefined) {
    throw new Error('one leader of the four');
  }

  inject(run, { kind: 'isolate', node: w });
  inject(run, { kind: 'crash', node: w });
  inject(run, { kind: 'crash', node: r3 });
  run.runUntil(micros(run.now() + 100_000));
  inject(run, { kind: 'heal-all' });
  stepUntil(
    run,
    () => server(o).state === 'leader' && server(o).term > oldTerm,
    'the old leader was elected again',
  );
  const committed = server(o).commitIndex;
  stepUntil(run, () => server(o).commitIndex > committed, "the old leader's commit index moved");

  inject(run, { kind: 'isolate', node: o });
  inject(run, { kind: 'restart', node: w });
  return run.description();
}

/**
 * "trust-the-clock" (section 8, leases), as its own test builds it
 * (tests/engine/bugs/trust-the-clock.test.ts): the server that leads at 2 s has its clock slowed
 * to a quarter of true speed 1 µs later, and is cut off at the same moment.
 */
export function aimAtTrustTheClock(low: number): RunDescription {
  const bug: PlantedBug = 'trust-the-clock';
  const cut = 2 * SECOND;
  const leader = leaderAt(low, bug, cut);
  return described(low, bug, [
    { at: micros(cut + 1), fault: { kind: 'clock-rate', node: leader, partsPerMillion: 250_000 } },
    { at: micros(cut + 1), fault: { kind: 'isolate', node: leader } },
  ]);
}
