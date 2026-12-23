import { describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { Micros, NodeId } from '../../src/engine/kernel/units.ts';
import { CALM, createRun, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';
import type { Run } from '../../src/engine/run.ts';
import { createLiveCaption } from '../../src/picture/live-caption.ts';
import type { LiveCaption } from '../../src/picture/live-caption.ts';
import { caption } from '../../src/picture/model.ts';

// The live caption beside the engine itself: every sentence is held against the run's own cluster
// and operations at the moment it is said, never against another reading of the trace.

const SEEDS = [1, 2, 3, 0x9c4107e2, 0xffff_ffff];
/**
 * The longest a message is on its way in a calm run: an answer already sent when a leader is cut
 * off still arrives.
 */
const LONGEST_TRIP = 10_000;

const calm = (low: number): Run =>
  createRun({
    engineVersion: ENGINE_VERSION,
    plantedBug: null,
    chaos: CALM,
    seed: { high: 0, low },
    interventions: [],
  });

const called = (node: NodeId): string => `n${String(node + 1)}`;
/** A length of time, to the nearest hundredth, with a non-breaking space before the unit. */
const seconds = (time: number): string => `${(Math.round(time / 10_000) / 100).toFixed(2)}\u00a0s`;
/** A moment, cut to the hundredth that has passed, as the Lab writes it. */
const clock = (time: number): string => `${(Math.floor(time / 10_000) / 100).toFixed(2)}\u00a0s`;

/** Who leads by the engine's own account: of the servers not in `cut`, the leader of the highest term. */
function leading(run: Run, cut: readonly NodeId[]): { node: NodeId; term: number } | null {
  let found: { node: NodeId; term: number } | null = null;
  for (const server of run.cluster()) {
    if (server.state === 'leader' && !cut.includes(server.node)) {
      if (found === null || server.term > found.term) {
        found = { node: server.node, term: server.term };
      }
    }
  }
  return found;
}

/** A run and its caption, fed as the page feeds it. */
interface Told {
  readonly run: Run;
  readonly live: LiveCaption;
  fed: number;
}

function told(low: number): Told {
  return { run: calm(low), live: createLiveCaption(), fed: 0 };
}

/** One event of the run, and its trace entries to the caption. False when the run is over. */
function step(at: Told): boolean {
  const more = at.run.step();
  const trace = at.run.trace();
  at.live.add(trace.slice(at.fed));
  at.fed = trace.length;
  return more;
}

/** Steps until `done`, at most a whole run's events. */
function until(at: Told, done: () => boolean, each: () => void = () => undefined): void {
  for (let turn = 0; turn < 60_000 && !done(); turn += 1) {
    if (!step(at)) {
      throw new Error('the run ended first');
    }
    each();
  }
}

/** Waits for a leader that is not cut off yet, cuts it off, and steps to the cut. */
function cutTheLeader(at: Told, cut: NodeId[]): Micros {
  until(at, () => leading(at.run, cut) !== null);
  const leader = leading(at.run, cut);
  if (leader === null) {
    throw new Error('no server leads');
  }
  expect(at.run.inject({ kind: 'isolate', node: leader.node }).ok).toBe(true);
  cut.push(leader.node);
  until(at, () => at.live.cuts().length === cut.length);
  return at.run.now();
}

describe('the live caption', { timeout: 120_000 }, () => {
  it('says that no server leads yet, and then who leads, at every moment of a calm run', () => {
    for (const low of SEEDS) {
      const at = told(low);
      expect(at.live.said()).toBe('No server leads yet.');
      let led = false;
      const check = (): void => {
        const leader = leading(at.run, []);
        led ||= leader !== null;
        const said = !led
          ? 'No server leads yet.'
          : leader === null
            ? 'No server leads right now.'
            : `${called(leader.node)} leads term ${String(leader.term)}.`;
        expect(at.live.said()).toBe(said);
        expect(at.live.leader()).toBe(leader?.node ?? null);
      };
      until(at, () => at.run.events() === 3_000, check);
      expect(led).toBe(true);
    }
  });

  it('says that a leader was cut off, then who won the next term, in the still caption’s own words', () => {
    let waited = 0;
    for (const low of SEEDS) {
      const at = told(low);
      const cut: NodeId[] = [];
      until(at, () => at.run.events() === 1_000);
      const cutAt = cutTheLeader(at, cut);
      const [old] = cut;
      if (old === undefined) {
        throw new Error('nothing was cut');
      }
      expect(at.live.cuts()).toEqual([{ node: old, at: cutAt }]);
      expect(at.live.settledAt()).toBeNull();
      const alone = `${called(old)} was cut off at ${clock(cutAt)}.`;
      expect(at.live.said()).toBe(alone);
      // Until another server leads, by the engine's account, the caption says no more than that.
      until(
        at,
        () => leading(at.run, cut) !== null,
        () => {
          if (leading(at.run, cut) === null) {
            expect(at.live.settledAt()).toBeNull();
            expect(at.live.came()).toBe('');
            expect(at.live.said()).toBe(alone);
            expect(at.live.leader()).toBeNull();
          }
        },
      );
      const wonAt = at.run.now();
      expect(at.live.settledAt()).toBe(wonAt);
      expect(at.live.said()).toBe(`${alone} ${at.live.came()}`);
      const won = leading(at.run, cut);
      expect(at.live.leader()).toBe(won?.node);
      expect(at.live.said()).toContain(
        `${alone} ${seconds(wonAt - cutAt)} later ${called(won?.node ?? nodeId(0))} won term ${String(won?.term)}`,
      );
      // From then on it is the still caption's sentence for the same run, word for word.
      for (let turn = 0; turn < 2_000; turn += 1) {
        if (turn % 100 === 0) {
          const said = caption(
            {
              trace: at.run.trace(),
              oldLeader: old,
              cutAt,
              operations: at.run.operations(),
              linearizable: at.run.verdict().linearizable,
            },
            { from: micros(0), to: at.run.now() },
          );
          expect(at.live.said()).toBe(said);
          waited += said.includes('waited for a leader') ? 1 : 0;
        }
        step(at);
      }
    }
    expect(waited).toBeGreaterThan(0);
  });

  it('says of each further cut what it said of the first', () => {
    const at = told(1);
    const cut: NodeId[] = [];
    until(at, () => at.run.events() === 1_000);
    cutTheLeader(at, cut);
    const second = cutTheLeader(at, cut);
    const alone = `${called(cut[1] ?? nodeId(0))} was cut off at ${clock(second)}.`;
    expect(at.live.said()).toBe(alone);
    until(at, () => leading(at.run, cut) !== null);
    const won = leading(at.run, cut);
    expect(at.live.said()).toContain(
      `${alone} ${seconds(at.run.now() - second)} later ${called(won?.node ?? nodeId(0))} won term ${String(won?.term)}`,
    );
    expect(at.live.cuts().map(({ node }) => node)).toEqual(cut);
  });

  it('says that three cut off leave no majority, and all it says is so to the end of the run', () => {
    for (const low of SEEDS) {
      const at = told(low);
      const cut: NodeId[] = [];
      until(at, () => at.run.events() === 1_000);
      cutTheLeader(at, cut);
      cutTheLeader(at, cut);
      const third = cutTheLeader(at, cut);
      expect(new Set(cut).size).toBe(3);
      // Nobody is left to elect: what the third cut led to is settled as it comes.
      expect(at.live.settledAt()).toBe(third);
      // Once the run has stopped by itself the page says how to go on, in fewer words.
      expect(at.live.said(true)).toBe(
        `${called(cut[2] ?? nodeId(0))} was cut off at ${clock(third)}. Three of the five servers are cut off now: the two left cannot elect a leader.`,
      );
      const said = `${called(cut[2] ?? nodeId(0))} was cut off at ${clock(third)}. Three of the five servers are cut off now: the two left cannot elect a leader, so no more operations can be carried out.`;
      expect(at.live.said()).toBe(said);
      // The two left never lead, whatever terms they try; checked at every event for two seconds,
      // and then every hundredth event to the end of the run.
      const committed = Math.max(...at.run.cluster().map(({ commitIndex }) => commitIndex));
      let tried = 0;
      for (let turn = 0; turn < 60_000 && step(at); turn += 1) {
        if (at.run.now() < third + 2_000_000 || turn % 100 === 0) {
          expect(leading(at.run, cut)).toBeNull();
          expect(at.live.said()).toBe(said);
          // Nothing more is carried out: no server commits an entry past the last one of the cut.
          expect(Math.max(...at.run.cluster().map(({ commitIndex }) => commitIndex))).toBe(
            committed,
          );
        }
      }
      for (const event of at.run.trace()) {
        if (event.kind === 'role' && event.at > third && !cut.includes(event.node)) {
          expect(event.role).not.toBe('leader');
          tried += event.role === 'candidate' ? 1 : 0;
        }
      }
      expect(tried).toBeGreaterThan(0);
      // Clients still reach every server and go on waiting. The only answers that come are those
      // already on their way at the cut, which is why the caption does not say that none do.
      const operations = at.run.operations();
      expect(operations.filter(({ result }) => result === null).length).toBeGreaterThan(0);
      for (const { completedAt } of operations) {
        expect(completedAt ?? 0).toBeLessThanOrEqual(third + LONGEST_TRIP);
      }
    }
  });

  it('takes no notice of a server cut off twice, or of any other fault', () => {
    const at = told(1);
    const cut: NodeId[] = [];
    until(at, () => at.run.events() === 1_000);
    cutTheLeader(at, cut);
    const said = at.live.said();
    at.run.inject({ kind: 'isolate', node: cut[0] ?? nodeId(0) });
    at.run.inject({ kind: 'slow-link', a: nodeId(0), b: nodeId(1), extraMicros: micros(1) });
    step(at);
    step(at);
    expect(at.run.trace().filter((event) => event.kind === 'fault')).toHaveLength(3);
    expect(at.live.said()).toBe(said);
    expect(at.live.cuts()).toHaveLength(1);
  });

  it('says the same fed whole as fed as it comes', () => {
    const { trace, oldLeader, cutAt } = recordedRun();
    const whole = createLiveCaption();
    whole.add(trace);
    const piece = createLiveCaption();
    for (let start = 0; start < trace.length; start += 7) {
      piece.add(trace.slice(start, start + 7));
    }
    expect(piece.said()).toBe(whole.said());
    expect(whole.said()).toBe(caption(recordedRun(), { from: micros(0), to: recordedRun().until }));
    expect(whole.cuts()).toEqual([{ node: oldLeader, at: cutAt }]);
    expect(SERVERS).toBe(5);
  });
});
