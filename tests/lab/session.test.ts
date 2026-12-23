import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { chaosSchedule } from '../../src/engine/kernel/chaos.ts';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { NodeId } from '../../src/engine/kernel/units.ts';
import { PLANTED_BUGS } from '../../src/engine/raft/bugs.ts';
import { decodeRunLink, encodeRunLink } from '../../src/engine/record/link.ts';
import type { RunLink } from '../../src/engine/record/link.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { RunDescription, Verdict } from '../../src/engine/run.ts';
import { createTrial, failureOf } from '../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import type { FromWorker, ToWorker } from '../../src/lab/protocol.ts';
import {
  createSession,
  MOST_WAITING,
  PROGRESS_EVERY,
  SLICE_EVENTS,
} from '../../src/lab/session.ts';
import type { Session } from '../../src/lab/session.ts';

const n = nodeId;
const FRAME = 16;
// Enough calls of `work` for any run to end at full speed: 60,000 events at 2,000 a slice, and
// room for the slices that play less.
const MOST_CALLS = 200;

type State = Extract<FromWorker, { kind: 'state' }>;
type Started = Extract<FromWorker, { kind: 'started' }>;
type Batch = Extract<FromWorker, { kind: 'trace-batch' }>;

const calm = (
  low: number,
  interventions: RunDescription['interventions'] = [],
): RunDescription => ({
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: { high: 0, low },
  interventions,
});

/**
 * The page's side, as the Lab will keep it: every message that came, the trace rebuilt from the
 * batches and `kept`, and every time a batch repeated an entry the page already had and it differed.
 */
interface Page {
  readonly session: Session;
  readonly all: FromWorker[];
  trace: TraceEvent[];
  repeated: number;
  differed: number;
}

function open(): Page {
  return { session: createSession(), all: [], trace: [], repeated: 0, differed: 0 };
}

function take(page: Page, ...messages: readonly ToWorker[]): void {
  for (const message of messages) {
    page.session.take(message);
  }
}

/** One call of `work`; what came out, which the page has also taken in. */
function work(page: Page, elapsed = FRAME): readonly FromWorker[] {
  const out = page.session.work(elapsed);
  for (const message of out) {
    page.all.push(message);
    if (message.kind === 'started') {
      page.trace = [];
    } else if (message.kind === 'kept') {
      if (message.events > page.trace.length) {
        throw new Error(
          `kept ${String(message.events)} of a trace of ${String(page.trace.length)}`,
        );
      }
      page.trace.length = message.events;
    } else if (message.kind === 'trace-batch') {
      if (message.first > page.trace.length) {
        throw new Error(
          `a gap in the trace: ${String(message.first)} after ${String(page.trace.length)}`,
        );
      }
      for (const [offset, event] of message.events.entries()) {
        const place = message.first + offset;
        const held = page.trace[place];
        if (held === undefined) {
          page.trace.push(event);
        } else {
          page.repeated += 1;
          if (!isDeepStrictEqual(held, event)) {
            page.differed += 1;
          }
        }
      }
    }
  }
  return out;
}

/** `work` until the session has nothing to do; everything that came out. */
function settle(page: Page, most = MOST_CALLS): FromWorker[] {
  const out: FromWorker[] = [];
  for (let call = 0; call < most; call += 1) {
    out.push(...work(page));
    if (!page.session.busy()) {
      return out;
    }
  }
  throw new Error('the session is still busy');
}

const ofKind = <K extends FromWorker['kind']>(
  out: readonly FromWorker[],
  kind: K,
): Extract<FromWorker, { kind: K }>[] =>
  out.filter((message): message is Extract<FromWorker, { kind: K }> => message.kind === kind);

function last<T>(list: readonly T[]): T {
  const item = list.at(-1);
  if (item === undefined) {
    throw new Error('nothing came');
  }
  return item;
}

const lastState = (page: Page): State => last(ofKind(page.all, 'state'));
const lastVerdict = (page: Page): Verdict => last(ofKind(page.all, 'verdict')).verdict;

function decoded(text: string): RunLink {
  const result = decodeRunLink(text);
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.link;
}

/** A session with this run started, the first output taken in. */
function started(description: RunDescription): Page {
  const page = open();
  take(page, { kind: 'start', description });
  work(page);
  return page;
}

/** Plays at full speed until the run has made at least `events` events, then goes to exactly that moment. */
function playTo(page: Page, events: number): void {
  take(page, { kind: 'play', speed: 'full' });
  for (let call = 0; call < MOST_CALLS && lastState(page).events < events; call += 1) {
    work(page);
  }
  take(page, { kind: 'seek', events });
  work(page);
  expect(lastState(page).events).toBe(events);
}

describe('the session that drives a run', { timeout: 60_000 }, () => {
  it('starts a run paused and says so', () => {
    const page = open();
    take(page, { kind: 'start', description: calm(1) });
    const out = work(page);
    expect(out[0]).toEqual({
      kind: 'started',
      description: calm(1),
      opened: 'fresh',
      reason: null,
    });
    const state = last(ofKind(out, 'state'));
    expect(state.events).toBe(0);
    expect(state.playing).toBe(false);
    expect(state.pausedBy).toBeNull();
    expect(state.leader).toBeNull();
    const { cluster } = last(ofKind(out, 'cluster'));
    expect(cluster.map((server) => server.state)).toEqual(Array(5).fill('follower'));
    expect(ofKind(out, 'verdict')).toHaveLength(1);
    expect(page.session.busy()).toBe(false);
  });

  it('plays at the speed asked for', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'twentieth' });
    for (let call = 0; call < 60; call += 1) {
      work(page);
    }
    // 60 frames of 16 ms at 50 microseconds of the run per millisecond: the run stops after its
    // first event at or past 48,000 microseconds, as runUntil does.
    const reference = createRun(calm(1));
    reference.runUntil(micros(48_000));
    const state = lastState(page);
    expect(state.now).toBe(reference.now());
    expect(state.events).toBe(reference.events());
    expect(state.playing).toBe(true);
    const batches = ofKind(page.all, 'trace-batch');
    for (const [place, batch] of batches.entries()) {
      const before = batches[place - 1];
      expect(batch.first).toBe(before === undefined ? 0 : before.first + before.events.length);
    }
    expect(page.trace).toEqual(reference.trace());
  });

  it('steps one event', () => {
    const page = started(calm(1));
    const reference = createRun(calm(1));
    const atStart = reference.trace().length;
    for (let turn = 1; turn <= 3; turn += 1) {
      take(page, { kind: 'step' });
      const out = work(page);
      expect(last(ofKind(out, 'state')).events).toBe(turn);
      expect(ofKind(out, 'trace-batch')).toHaveLength(1);
      expect(ofKind(out, 'verdict')).toHaveLength(1);
      reference.step();
    }
    const batches = ofKind(page.all, 'trace-batch').slice(-3);
    expect(batches.flatMap((batch: Batch) => batch.events)).toEqual(
      reference.trace().slice(atStart),
    );
  });

  it('never steps more than a slice', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'full' });
    work(page);
    expect(lastState(page).events).toBeLessThanOrEqual(SLICE_EVENTS);
    expect(lastState(page).events).toBeGreaterThan(0);
    expect(page.session.busy()).toBe(true);
    // A call that comes within the same millisecond still plays at full speed.
    work(page, 0);
    expect(lastState(page).events).toBe(2 * SLICE_EVENTS);
  });

  it('says where the run stands only when it stepped: a tick with no event posts nothing', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'fiftieth' });
    work(page);
    let quiet = 0;
    let before = lastState(page).events;
    for (let call = 0; call < 300; call += 1) {
      const out = work(page, 12);
      const states = ofKind(out, 'state');
      const clusters = ofKind(out, 'cluster');
      expect(clusters).toHaveLength(states.length);
      if (states.length === 0) {
        quiet += 1;
        expect(ofKind(out, 'trace-batch')).toEqual([]);
      } else {
        expect(last(states).events).toBeGreaterThan(before);
        before = last(states).events;
      }
    }
    expect(quiet).toBeGreaterThan(50);
    expect(before).toBeGreaterThan(0);
  });

  it('answers a ping while busy', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'full' }, { kind: 'ping', id: 7 });
    expect(work(page)).toContainEqual({ kind: 'pong', id: 7 });
    expect(page.session.busy()).toBe(true);
  });

  it('goes back and comes to the same place', () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    const noted = lastState(page).link;
    const trace = page.trace.slice();
    take(page, { kind: 'seek', events: 1_200 });
    work(page);
    expect(lastState(page).events).toBe(1_200);
    expect(lastState(page).traced).toBeLessThan(trace.length);
    take(page, { kind: 'seek', events: 3_000 });
    work(page);
    expect(lastState(page).link).toBe(noted);
    expect(page.trace).toEqual(trace);
    expect(ofKind(page.all, 'kept')).toEqual([]);
  });

  it("plays on from the past without changing the page's trace", () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    const trace = page.trace.slice();
    take(page, { kind: 'seek', events: 1_200 });
    work(page);
    take(page, { kind: 'play', speed: 'full' });
    for (let call = 0; call < MOST_CALLS && lastState(page).events < 3_000; call += 1) {
      work(page);
    }
    expect(ofKind(page.all, 'kept')).toEqual([]);
    expect(page.repeated).toBeGreaterThan(0);
    expect(page.differed).toBe(0);
    expect(page.trace.slice(0, trace.length)).toEqual(trace);
  });

  it('changes the past', () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    const firstFuture = page.trace.slice();
    take(page, { kind: 'seek', events: 1_200 });
    work(page);
    const { now: then, traced } = lastState(page);
    take(page, { kind: 'inject', fault: { kind: 'crash', node: n(1) }, atEvents: 1_200 });
    const out = work(page);
    expect(ofKind(out, 'kept')).toEqual([{ kind: 'kept', events: traced }]);
    expect(page.trace).toHaveLength(traced);
    take(page, { kind: 'play', speed: 'full' });
    for (let call = 0; call < MOST_CALLS && lastState(page).events < 3_000; call += 1) {
      work(page);
    }
    expect(page.trace.length).toBeGreaterThan(traced);
    expect(page.trace.slice(traced)).not.toEqual(firstFuture.slice(traced, page.trace.length));
    expect(decoded(lastState(page).link).description.interventions).toEqual([
      { at: then + 1, fault: { kind: 'crash', node: n(1) } },
    ]);
  });

  it('says the past changed for a fault one event back, so the page drops its later trace', () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    const reached = lastState(page).events;
    take(page, { kind: 'seek', events: reached - 1 });
    work(page);
    const { traced } = lastState(page);
    take(page, { kind: 'cut-off-the-leader' });
    const out = work(page);
    expect(ofKind(out, 'kept')).toEqual([{ kind: 'kept', events: traced }]);
    expect(page.trace).toHaveLength(traced);
  });

  it('changes the past twice, and the link says only the last timeline', () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    take(page, { kind: 'inject', fault: { kind: 'crash', node: n(1) }, atEvents: 1_200 });
    work(page);
    take(page, { kind: 'play', speed: 'full' });
    for (let call = 0; call < MOST_CALLS && lastState(page).events < 3_000; call += 1) {
      work(page);
    }
    take(page, { kind: 'inject', fault: { kind: 'heal-all' }, atEvents: 600 });
    const out = work(page);
    const { now: then, events, traced } = last(ofKind(out, 'state'));
    expect(events).toBe(600);
    expect(ofKind(out, 'kept')).toEqual([{ kind: 'kept', events: traced }]);
    take(page, { kind: 'play', speed: 'full' });
    settle(page);
    const end = lastState(page);
    expect(end.ending).not.toBeNull();
    expect(decoded(end.link).description.interventions).toEqual([
      { at: then + 1, fault: { kind: 'heal-all' } },
    ]);

    const second = open();
    take(second, { kind: 'open', link: end.link });
    settle(second);
    expect(last(ofKind(second.all, 'started')).opened).toBe('link');
    expect(lastState(second).events).toBe(end.events);
    expect(lastState(second).link).toBe(end.link);
    // The page's trace is the last timeline's: the second session, which knew only the link, has
    // the same one.
    expect(second.trace).toEqual(page.trace);
  });

  it('cuts off whoever leads', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'real' });
    for (let call = 0; call < 20; call += 1) {
      work(page, 100);
    }
    const leader = lastState(page).leader;
    expect(leader).not.toBeNull();
    take(page, { kind: 'cut-off-the-leader' });
    for (let call = 0; call < 20; call += 1) {
      work(page, 100);
    }
    expect(ofKind(page.all, 'refused')).toEqual([]);
    expect(decoded(lastState(page).link).description.interventions).toEqual([
      { at: expect.any(Number) as number, fault: { kind: 'isolate', node: leader } },
    ]);
    const after = lastState(page).leader;
    expect(after).not.toBeNull();
    expect(after).not.toBe(leader);
  });

  it('never cuts off a server that is cut off already: the next leader, or a refusal that says so', () => {
    const page = started(calm(1));
    const isolated = (): (NodeId | null)[] =>
      decoded(lastState(page).link).description.interventions.map(({ fault }) =>
        fault.kind === 'isolate' ? fault.node : null,
      );
    take(page, { kind: 'play', speed: 'real' });
    for (let call = 0; call < 20; call += 1) work(page, 100);
    take(page, { kind: 'pause' });
    settle(page);
    const { leader } = lastState(page);
    expect(leader).not.toBeNull();
    const refusal = {
      kind: 'refused',
      what: 'fault',
      reason: `n${String((leader ?? 0) + 1)} is cut off already, and no other server leads yet`,
    };
    // Pressed twice while the run rests: the first cut comes a microsecond on, and counts already.
    take(page, { kind: 'cut-off-the-leader' }, { kind: 'cut-off-the-leader' });
    expect(ofKind(work(page), 'refused')).toEqual([refusal]);
    expect(isolated()).toEqual([leader]);
    // And again once it has come, before the next election: the old leader still believes it leads.
    take(page, { kind: 'step' });
    settle(page);
    expect(lastState(page).leader).toBeNull();
    const { cluster } = last(ofKind(page.all, 'cluster'));
    expect(cluster[leader ?? 0]?.state).toBe('leader');
    take(page, { kind: 'cut-off-the-leader' });
    expect(ofKind(work(page), 'refused')).toEqual([refusal]);
    expect(isolated()).toEqual([leader]);

    take(page, { kind: 'play', speed: 'real' });
    for (let call = 0; call < 40 && lastState(page).leader === null; call += 1) work(page, 50);
    const next = lastState(page).leader;
    expect(next).not.toBeNull();
    expect(next).not.toBe(leader);
    take(page, { kind: 'cut-off-the-leader' });
    work(page);
    expect(isolated()).toEqual([leader, next]);

    // Back to before the first cut: nobody is cut off there, and the old leader can be cut again.
    const cutAt = decoded(lastState(page).link).description.interventions[0]?.at ?? 0;
    const events = ofKind(page.all, 'state').findLast(
      (state) => state.now < cutAt - 100_000,
    )?.events;
    take(page, { kind: 'seek', events: events ?? 0 });
    settle(page);
    expect(lastState(page).leader).toBe(leader);
    take(page, { kind: 'cut-off-the-leader' });
    work(page);
    expect(isolated()).toEqual([leader]);
  });

  // A fault asked for at a moment belongs to it, though the run's trace has it a microsecond later:
  // the link holds it, and so does the page's list of faults.
  it.each(['inject', 'cut-off-the-leader'] as const)(
    'counts a cut asked for while the run rests at once, and after going back to it: %s',
    (kind) => {
      const page = started(calm(1));
      playTo(page, 3_000);
      const { leader, events } = lastState(page);
      expect(leader).not.toBeNull();
      const node = leader ?? n(0);
      take(
        page,
        kind === 'inject' ? { kind, fault: { kind: 'isolate', node }, atEvents: null } : { kind },
      );
      const { now, link } = last(ofKind(work(page), 'state'));
      expect(decoded(link).description.interventions).toEqual([
        { at: now + 1, fault: { kind: 'isolate', node } },
      ]);
      expect(lastState(page)).toMatchObject({ events, leader: null });
      // The server itself believes it still leads.
      expect(last(ofKind(page.all, 'cluster')).cluster[node]?.state).toBe('leader');

      // Before it the server leads; at its moment again it is cut off.
      take(page, { kind: 'seek', events: events - 5 });
      settle(page);
      expect(lastState(page)).toMatchObject({ events: events - 5, leader });
      take(page, { kind: 'seek', events });
      settle(page);
      expect(lastState(page)).toMatchObject({ events, leader: null });
    },
  );

  it('refuses what cannot be done, in words', () => {
    const page = started(calm(1));
    const before = lastState(page).link;
    take(page, { kind: 'cut-off-the-leader' });
    expect(ofKind(work(page), 'refused')).toEqual([
      { kind: 'refused', what: 'fault', reason: 'no server leads right now' },
    ]);
    take(page, { kind: 'inject', fault: { kind: 'crash', node: n(9) }, atEvents: null });
    expect(ofKind(work(page), 'refused')).toEqual([
      { kind: 'refused', what: 'fault', reason: 'no such server' },
    ]);
    take(page, { kind: 'seek', events: 10 });
    const refused = ofKind(work(page), 'refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]?.what).toBe('seek');
    expect(refused[0]?.reason).not.toBe('');
    take(page, { kind: 'seek', events: 0 });
    work(page);
    expect(lastState(page).link).toBe(before);
    expect(lastState(page).events).toBe(0);
  });

  /** A link made outside the session, from a run with two faults, at 2,500 events. */
  function twoFaultLink(): RunLink {
    const description = calm(3, [
      { at: micros(400_000), fault: { kind: 'crash', node: n(2) } },
      { at: micros(900_000), fault: { kind: 'restart', node: n(2) } },
    ]);
    const run = createRun(description);
    for (let event = 0; event < 2_500; event += 1) {
      run.step();
    }
    return { description, events: run.events(), fingerprint: run.fingerprint() };
  }

  /** The index in everything that came of the first message of a kind, and of the last. */
  function places(page: Page, kind: FromWorker['kind']): { first: number; last: number } {
    const at = page.all.flatMap((message, place) => (message.kind === kind ? [place] : []));
    return { first: at[0] ?? -1, last: at.at(-1) ?? -1 };
  }

  it('opens a link at its moment', () => {
    const link = encodeRunLink(twoFaultLink());
    const page = open();
    take(page, { kind: 'open', link });
    const first = work(page);
    expect(first[0]).toEqual({
      kind: 'started',
      description: decoded(link).description,
      opened: 'link',
      reason: null,
    });
    settle(page);
    expect(ofKind(page.all, 'replayed')).toEqual([{ kind: 'replayed', matches: true }]);
    expect(places(page, 'replayed').last).toBeGreaterThan(places(page, 'trace-batch').last);
    expect(lastState(page).events).toBe(2_500);
    expect(lastState(page).playing).toBe(false);
    expect(lastState(page).link).toBe(link);
    expect(places(page, 'verdict').last).toBeGreaterThan(places(page, 'replayed').last);
    expect(page.trace).toHaveLength(lastState(page).traced);
  });

  it("says when a link's replay differs", () => {
    const made = twoFaultLink();
    const link = encodeRunLink({ ...made, fingerprint: (made.fingerprint ^ 0xff) >>> 0 });
    const page = open();
    take(page, { kind: 'open', link });
    settle(page);
    const opened: Started = last(ofKind(page.all, 'started'));
    expect(opened.opened).toBe('link');
    expect(ofKind(page.all, 'replayed')).toEqual([{ kind: 'replayed', matches: false }]);
    expect(lastState(page).events).toBe(2_500);
    expect(lastState(page).link).toBe(encodeRunLink(made));
  });

  describe('a link to a whole run', () => {
    // The chaos run of seed 1 ends at 60,000 events.
    function wholeRun(): string {
      const description: RunDescription = { ...calm(1), chaos: CHAOS };
      const run = createRun(description);
      run.runUntil(micros(MAX_RUN_MICROS));
      expect(run.events()).toBe(MAX_EVENTS);
      return encodeRunLink({ description, events: run.events(), fingerprint: run.fingerprint() });
    }

    it('is replayed a slice at a time, said as it goes', () => {
      const link = wholeRun();
      const page = open();
      take(page, { kind: 'open', link });
      let events = 0;
      let pinged = 0;
      for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
        if (call % 5 === 1) {
          pinged += 1;
          take(page, { kind: 'ping', id: pinged });
        }
        const out = work(page);
        if (call % 5 === 1) {
          expect(out).toContainEqual({ kind: 'pong', id: pinged });
        }
        // One slice's worth: each batch of the replay is followed by the state it ends at, or by
        // `replayed` and then that state (the run's first entries come with `started`).
        for (const [place, message] of out.entries()) {
          const after = out[place + 1];
          const next = after?.kind === 'replayed' ? out[place + 2] : after;
          if (message.kind === 'trace-batch' && out[place - 1]?.kind !== 'started') {
            expect(next?.kind === 'state' ? next.traced : -1).toBe(
              message.first + message.events.length,
            );
          }
        }
        const state = ofKind(out, 'state').at(0);
        if (state !== undefined) {
          expect(state.events - events).toBeLessThanOrEqual(SLICE_EVENTS);
          expect(state.playing).toBe(false);
          ({ events } = state);
        }
      }
      expect(pinged).toBeGreaterThan(3);
      expect(places(page, 'started').first).toBe(0);
      expect(places(page, 'started').first).toBeLessThan(places(page, 'trace-batch').first);
      expect(places(page, 'replayed').first).toBeGreaterThan(places(page, 'trace-batch').last);
      expect(ofKind(page.all, 'replayed')).toEqual([{ kind: 'replayed', matches: true }]);
      expect(lastState(page).events).toBe(MAX_EVENTS);
      expect(lastState(page).link).toBe(link);
      expect(page.trace).toHaveLength(lastState(page).traced);
    });

    it('keeps what acts on the run until the replay is done, and stops on cancel', () => {
      const link = wholeRun();
      const page = open();
      take(page, { kind: 'open', link });
      work(page);
      work(page);
      // Waits: it plays from the link's moment once the replay is done.
      take(page, { kind: 'play', speed: 'full' }, { kind: 'step' });
      const out = work(page);
      expect(ofKind(out, 'state').every((state) => !state.playing)).toBe(true);
      settle(page);
      const replayedAt = places(page, 'replayed').first;
      expect(replayedAt).toBeGreaterThan(0);
      const after = page.all.slice(replayedAt);
      // At the link's moment the run has ended, so the play does nothing and the step neither.
      expect(ofKind(after, 'state').every((state) => !state.playing)).toBe(true);
      expect(lastState(page).events).toBe(MAX_EVENTS);

      const stopped = open();
      take(stopped, { kind: 'open', link });
      work(stopped);
      work(stopped);
      const reachedBefore = lastState(stopped).events;
      take(stopped, { kind: 'cancel' });
      settle(stopped);
      expect(ofKind(stopped.all, 'replayed')).toEqual([]);
      expect(lastState(stopped).events).toBe(reachedBefore);
      expect(lastState(stopped).playing).toBe(false);
      expect(stopped.session.busy()).toBe(false);
      // The run is there to act on, at the moment the replay got to.
      take(stopped, { kind: 'step' });
      work(stopped);
      expect(lastState(stopped).events).toBe(reachedBefore + 1);
    });

    it('waits with a play during the replay, and then plays', () => {
      const page = open();
      take(page, { kind: 'open', link: encodeRunLink(twoFaultLink()) });
      take(page, { kind: 'play', speed: 'full' });
      work(page);
      expect(lastState(page).playing).toBe(false);
      for (
        let call = 0;
        call < MOST_CALLS && ofKind(page.all, 'replayed').length === 0;
        call += 1
      ) {
        work(page);
      }
      work(page);
      work(page);
      expect(lastState(page).playing).toBe(true);
      expect(lastState(page).events).toBeGreaterThan(2_500);
    });
  });

  describe('a start some way into the run', () => {
    const at = (events: number): RunLink => {
      const run = createRun(calm(1));
      for (let turn = 0; turn < events; turn += 1) {
        run.step();
      }
      return { description: calm(1), events, fingerprint: run.fingerprint() };
    };

    it('comes to rest at exactly that moment, as a run stepped there', () => {
      const page = open();
      take(page, { kind: 'start', description: calm(1), events: 1_000 });
      expect(work(page)[0]).toEqual({
        kind: 'started',
        description: calm(1),
        opened: 'fresh',
        reason: null,
      });
      settle(page);
      const reference = createRun(calm(1));
      for (let turn = 0; turn < 1_000; turn += 1) {
        reference.step();
      }
      const state = lastState(page);
      expect(state).toMatchObject({ events: 1_000, playing: false, pausedBy: null });
      expect(state.now).toBe(reference.now());
      expect(state.link).toBe(encodeRunLink(at(1_000)));
      expect(page.trace).toEqual(reference.trace());
      // There is no fingerprint to compare with, so nothing says how a replay went.
      expect(ofKind(page.all, 'replayed')).toEqual([]);
      expect(lastVerdict(page).violations).toEqual([]);
      expect(page.session.busy()).toBe(false);
    });

    it('goes there a slice at a time, and what acts on the run waits', () => {
      const page = open();
      take(page, { kind: 'start', description: calm(1), events: 4_500 });
      take(page, { kind: 'play', speed: 'twentieth' }, { kind: 'ping', id: 1 });
      expect(work(page)).toContainEqual({ kind: 'pong', id: 1 });
      expect(lastState(page)).toMatchObject({ events: SLICE_EVENTS, playing: false });
      work(page);
      expect(lastState(page)).toMatchObject({ events: 2 * SLICE_EVENTS, playing: false });
      work(page);
      expect(lastState(page)).toMatchObject({ events: 4_500, playing: false });
      // The play begins at that moment: this call steps nothing, since the checker runs in it.
      const out = work(page);
      expect(ofKind(out, 'state')).toHaveLength(1);
      expect(lastState(page)).toMatchObject({
        events: 4_500,
        playing: true,
        link: encodeRunLink(at(4_500)),
      });
      const { now } = lastState(page);
      for (let call = 0; call < 20; call += 1) {
        work(page);
      }
      // 21 frames of 16 ms at 50 microseconds of the run per millisecond, the first of them with
      // the checker: the run stops after its first event at or past that time.
      const reference = createRun(calm(1));
      reference.runUntil(micros(now + 21 * FRAME * 50));
      expect(lastState(page).events).toBe(reference.events());
      expect(page.trace).toEqual(reference.trace());
    });

    it('is the same as today from 0, and with no number', () => {
      const fresh = started(calm(1));
      const page = open();
      take(page, { kind: 'start', description: calm(1), events: 0 });
      work(page);
      expect(page.all).toEqual(fresh.all);
    });

    it('goes back before that moment, and rests at the end of a run that ends before it', () => {
      const page = open();
      take(page, { kind: 'start', description: calm(1), events: 1_000 });
      settle(page);
      take(page, { kind: 'seek', events: 400 });
      settle(page);
      expect(lastState(page).link).toBe(encodeRunLink(at(400)));

      const ended = open();
      take(ended, { kind: 'start', description: calm(1), events: MAX_EVENTS });
      settle(ended);
      expect(lastState(ended).ending).not.toBeNull();
      expect(lastState(ended).playing).toBe(false);
      expect(ofKind(ended.all, 'replayed')).toEqual([]);
    });

    it('starts the run at its start for a number that is no moment', () => {
      for (const events of [-1, 1.5, Number.NaN, '7', null, MAX_EVENTS + 1]) {
        const page = open();
        take(page, { kind: 'start', description: calm(2), events } as unknown as ToWorker);
        settle(page);
        expect(last(ofKind(page.all, 'started'))).toEqual({
          kind: 'started',
          description: calm(2),
          opened: 'fresh',
          reason: null,
        });
        expect(lastState(page).events).toBe(0);
      }
    });
  });

  it('starts fresh on a damaged link', () => {
    const whole = encodeRunLink(twoFaultLink());
    for (const link of ['!!!', whole.slice(0, whole.length / 2)]) {
      const problem = decodeRunLink(link);
      expect(problem.ok).toBe(false);
      const page = open();
      take(page, { kind: 'open', link });
      settle(page);
      expect(last(ofKind(page.all, 'started'))).toEqual({
        kind: 'started',
        description: calm(1),
        opened: 'link-damaged',
        reason: problem.ok ? null : problem.reason,
      });
      expect(lastState(page).events).toBe(0);
    }
  });

  it('ends a run and says why', () => {
    const page = started(calm(1));
    take(page, { kind: 'play', speed: 'full' });
    settle(page);
    const end = lastState(page);
    expect(['events', 'time']).toContain(end.ending);
    expect(end.playing).toBe(false);
    expect(page.session.busy()).toBe(false);
    take(page, { kind: 'play', speed: 'full' });
    expect(work(page)).toEqual([]);
    expect(page.session.busy()).toBe(false);
  });

  describe('a run known to fail', () => {
    it('starts the run known to fail with a bug, and pauses by itself at the first failure', () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'forget-the-vote' });
      work(page);
      const opened = last(ofKind(page.all, 'started'));
      expect(opened.opened).toBe('known');
      expect(opened.description).toEqual(KNOWN_RUNS['forget-the-vote'].description);
      expect(lastState(page).events).toBe(0);
      expect(lastState(page).playing).toBe(false);

      take(page, { kind: 'play', speed: 'full' });
      const out = settle(page);
      const paused = last(ofKind(out, 'state'));
      expect(paused.playing).toBe(false);
      expect(paused.pausedBy).toBe('failure');
      expect(paused.ending).toBeNull();
      const { violations } = last(ofKind(out, 'verdict')).verdict;
      expect(violations.map(({ invariant }) => invariant)).toContain('one-leader-per-term');
      // At the failure's own moment: the event that broke the rule, at 0.168318 s.
      expect(violations[0]?.at).toBe(168_318);
      expect(paused.now).toBe(168_318);
      // State, cluster and verdict of that moment come last, together.
      expect(out.slice(-3).map(({ kind }) => kind)).toEqual(['state', 'cluster', 'verdict']);

      take(page, { kind: 'play', speed: 'full' });
      const rest = settle(page);
      expect(ofKind(rest, 'state').filter((state) => state.pausedBy === 'failure')).toEqual([]);
      expect(lastState(page).ending).not.toBeNull();
    });

    it.each(PLANTED_BUGS)(
      'stops at the failure of %s every time the visitor goes back before it and plays',
      { timeout: 120_000 },
      (plantedBug) => {
        const page = open();
        take(page, { kind: 'known', plantedBug }, { kind: 'play', speed: 'full' });
        settle(page);
        const first = lastState(page);
        expect(first.pausedBy).toBe('failure');
        for (const events of [0, Math.floor(first.events / 2)]) {
          take(page, { kind: 'seek', events });
          settle(page);
          expect(lastState(page).pausedBy).toBeNull();
          take(page, { kind: 'play', speed: 'full' });
          settle(page);
          expect(lastState(page)).toEqual(first);
        }
        // From the failure itself the run plays on, as before.
        take(page, { kind: 'play', speed: 'full' });
        settle(page);
        expect(lastState(page).ending).not.toBeNull();
      },
    );

    // How often the checker runs while a run plays depends on the machine: with a call every
    // millisecond it notices the failure thousands of events after its moment.
    it.each(['apply-twice', 'read-from-memory'] as const)(
      'stops %s at the same event however late the checker notices its failure',
      { timeout: 120_000 },
      (plantedBug) => {
        const stops = [1, 16, 250].map((frame) => {
          const page = open();
          take(page, { kind: 'known', plantedBug }, { kind: 'play', speed: 'full' });
          for (let call = 0; call < 1_000 && (call === 0 || page.session.busy()); call += 1) {
            work(page, frame);
          }
          expect(page.session.busy()).toBe(false);
          expect(lastState(page).pausedBy).toBe('failure');
          return lastState(page).events;
        });
        expect(new Set(stops).size).toBe(1);
      },
    );

    it('pauses at the same moment at a slow speed', () => {
      const page = open();
      take(
        page,
        { kind: 'known', plantedBug: 'forget-the-vote' },
        { kind: 'play', speed: 'twentieth' },
      );
      // 0.17 s of the run at 50 microseconds a millisecond: about 210 calls of 16 ms.
      settle(page, 400);
      expect(lastState(page).pausedBy).toBe('failure');
      expect(lastState(page).now).toBe(168_318);
    });

    it('holds the pause only while the run rests where the failure paused it', () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'forget-the-vote' }, { kind: 'play', speed: 'full' });
      settle(page);
      expect(lastState(page).pausedBy).toBe('failure');
      // A refused fault changes nothing, and nothing is said of the run.
      take(page, { kind: 'inject', fault: { kind: 'crash', node: n(9) }, atEvents: null });
      expect(ofKind(work(page), 'state')).toEqual([]);
      take(page, { kind: 'inject', fault: { kind: 'crash', node: n(1) }, atEvents: null });
      work(page);
      expect(lastState(page).pausedBy).toBeNull();
    });

    // A long run: the failure shows at 76.4 s, tens of thousands of events in.
    it('pauses for a failure only the checker sees at its own moment', { timeout: 120_000 }, () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'read-from-memory' });
      work(page);
      take(page, { kind: 'play', speed: 'full' });
      settle(page);
      const paused = lastState(page);
      expect(paused.pausedBy).toBe('failure');
      expect(paused.playing).toBe(false);
      expect(paused.ending).toBeNull();
      const verdict = lastVerdict(page);
      expect(verdict.violations).toEqual([]);
      expect(verdict.linearizable.kind).toBe('violation');
      expect(paused.now).toBe(verdict.explanation?.at);
      // Two clients had read 13655 and a third had changed it: it was not lost, and no later read
      // can say so yet.
      expect(verdict.explanation?.sentence).toBe(
        "c3 read z = 12917 at 76.440837 s, after c3's write of z = 13655 had been acknowledged at 76.010264 s.",
      );
      // The first event the verdict fails after: one event before, every answer is explained.
      const reference = createRun(KNOWN_RUNS['read-from-memory'].description);
      while (reference.events() < paused.events - 1) reference.step();
      expect(reference.verdict().linearizable.kind).toBe('linearizable');
      reference.step();
      expect(reference.verdict().linearizable.kind).toBe('violation');
      // Going back kept the page's trace; playing on repeats what it has, entry for entry.
      expect(ofKind(page.all, 'kept')).toEqual([]);
      const held = page.trace.length;
      expect(paused.traced).toBeLessThan(held);
      take(page, { kind: 'play', speed: 'full' });
      const rest = settle(page);
      expect(page.repeated).toBeGreaterThan(0);
      expect(page.differed).toBe(0);
      expect(ofKind(rest, 'state').filter((state) => state.pausedBy === 'failure')).toEqual([]);
      expect(lastState(page).ending).not.toBeNull();
    });
  });

  describe('a failure already there when a timeline begins', () => {
    const FAILS_AT = 168_318;

    /** States from this place on in what the page took in. */
    const statesFrom = (page: Page, from: number): State[] => ofKind(page.all.slice(from), 'state');

    it('is not paused for after a link opened past it, with play sent during the replay', () => {
      const run = createRun(KNOWN_RUNS['forget-the-vote'].description);
      for (let event = 0; event < 6_000; event += 1) {
        run.step();
      }
      const link = encodeRunLink({
        description: KNOWN_RUNS['forget-the-vote'].description,
        events: run.events(),
        fingerprint: run.fingerprint(),
      });
      const page = open();
      take(page, { kind: 'open', link });
      work(page);
      expect(ofKind(page.all, 'replayed')).toEqual([]);
      take(page, { kind: 'play', speed: 'full' });
      for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
        work(page);
      }
      expect(ofKind(page.all, 'replayed')).toEqual([{ kind: 'replayed', matches: true }]);
      const after = statesFrom(page, places(page, 'replayed').first);
      expect(after.some((state) => state.playing)).toBe(true);
      expect(Math.min(...after.map((state) => state.events))).toBeGreaterThanOrEqual(6_000);
      expect(ofKind(page.all, 'state').filter((state) => state.pausedBy === 'failure')).toEqual([]);
      expect(lastState(page).events).toBeGreaterThan(6_000);
    });

    it('is not paused for after an inject in the past, sent with play in one call', () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'forget-the-vote' }, { kind: 'play', speed: 'full' });
      settle(page);
      expect(lastState(page).pausedBy).toBe('failure');
      take(page, { kind: 'play', speed: 'full' });
      for (let call = 0; call < MOST_CALLS && lastState(page).events < 4_000; call += 1) {
        work(page);
      }
      take(page, { kind: 'pause' });
      settle(page);
      const from = page.all.length;
      take(
        page,
        { kind: 'inject', fault: { kind: 'heal-all' }, atEvents: 3_000 },
        { kind: 'play', speed: 'full' },
      );
      for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
        work(page);
      }
      const after = statesFrom(page, from);
      expect(after[0]?.events).toBe(3_000);
      expect(Math.min(...after.map((state) => state.events))).toBeGreaterThanOrEqual(3_000);
      expect(after.filter((state) => state.pausedBy === 'failure')).toEqual([]);
      expect(lastState(page).ending).not.toBeNull();
    });

    it('is still paused for when it comes after the moment the timeline began', () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'forget-the-vote' }, { kind: 'play', speed: 'full' });
      settle(page);
      expect(lastState(page).now).toBe(FAILS_AT);
      take(page, { kind: 'play', speed: 'full' });
      for (let call = 0; call < MOST_CALLS && lastState(page).events < 4_000; call += 1) {
        work(page);
      }
      take(page, { kind: 'pause' });
      settle(page);
      // A heal with nothing to heal, before the failure: the run still fails, on a new timeline.
      const from = page.all.length;
      take(
        page,
        { kind: 'inject', fault: { kind: 'heal-all' }, atEvents: 20 },
        { kind: 'play', speed: 'full' },
      );
      settle(page);
      const paused = lastState(page);
      expect(paused.pausedBy).toBe('failure');
      expect(paused.now).toBe(FAILS_AT);
      expect(statesFrom(page, from)[0]?.events).toBe(20);
      expect(decoded(paused.link).description.interventions).toHaveLength(
        KNOWN_RUNS['forget-the-vote'].description.interventions.length + 1,
      );
    });
  });

  describe('a fault injected, then the run gone back past it', () => {
    it('keeps the fault when the run plays through its moment again', () => {
      const page = started(calm(1));
      playTo(page, 2_100);
      take(page, { kind: 'inject', fault: { kind: 'crash', node: n(2) }, atEvents: null });
      work(page);
      take(page, { kind: 'seek', events: 1_100 }, { kind: 'play', speed: 'full' });
      for (let call = 0; call < MOST_CALLS && lastState(page).events < 3_000; call += 1) {
        work(page);
      }
      take(page, { kind: 'pause' });
      settle(page);
      const { link } = lastState(page);
      expect(decoded(link).description.interventions).toHaveLength(1);
      expect(page.differed).toBe(0);

      const second = open();
      take(second, { kind: 'open', link });
      settle(second);
      expect(ofKind(second.all, 'replayed')).toEqual([{ kind: 'replayed', matches: true }]);
      expect(second.trace).toEqual(page.trace.slice(0, lastState(page).traced));
    });

    it('changes the past with a fault injected now, after a seek back', () => {
      const page = started(calm(1));
      playTo(page, 3_000);
      take(page, { kind: 'seek', events: 1_200 });
      work(page);
      const { now: then, traced } = lastState(page);
      take(page, { kind: 'inject', fault: { kind: 'crash', node: n(3) }, atEvents: null });
      expect(ofKind(work(page), 'kept')).toEqual([{ kind: 'kept', events: traced }]);
      take(page, { kind: 'play', speed: 'full' });
      for (let call = 0; call < MOST_CALLS && lastState(page).events < 2_000; call += 1) {
        work(page);
      }
      take(page, { kind: 'pause' });
      settle(page);
      const { link } = lastState(page);
      expect(decoded(link).description.interventions).toEqual([
        { at: then + 1, fault: { kind: 'crash', node: n(3) } },
      ]);
      const second = open();
      take(second, { kind: 'open', link });
      settle(second);
      expect(ofKind(second.all, 'replayed')).toEqual([{ kind: 'replayed', matches: true }]);
      expect(second.trace).toEqual(page.trace.slice(0, lastState(page).traced));
    });
  });

  describe('a hunt', () => {
    // More calls than a hunt of a few seeds and a whole shrink take, 31 a run at most.
    const MOST_HUNTING = 20_000;

    /** The calls of `work` a hunt takes for a seed: its slices, and the judging. */
    function callsFor(low: number): number {
      const trial = createTrial({ ...calm(low), chaos: CHAOS });
      let calls = 0;
      while (!trial.done()) {
        trial.advance(SLICE_EVENTS);
        calls += 1;
      }
      return calls;
    }

    const done = (outcome: string, more: object = {}) => ({
      kind: 'hunt-done',
      outcome,
      tried: 0,
      undecided: 0,
      faults: null,
      failure: null,
      ...more,
    });

    /** `work` until the hunt has tried this many seeds, as its progress says. */
    function untilTried(page: Page, tried: number): void {
      for (let call = 0; call < MOST_HUNTING; call += 1) {
        if (work(page).some((said) => said.kind === 'hunt-progress' && said.tried >= tried)) {
          return;
        }
      }
      throw new Error(`the hunt did not try ${String(tried)} seeds`);
    }

    it('finds a failing seed, shrinks its run and loads the smallest', { timeout: 120_000 }, () => {
      const page = started(calm(9));
      take(page, { kind: 'hunt', plantedBug: 'vote-for-anyone', from: 1, seeds: 5 });
      expect(work(page)[0]).toEqual({
        kind: 'hunt-progress',
        phase: 'hunting',
        tried: 0,
        faults: null,
      });
      const from = page.all.length;
      expect(page.session.hurried()).toBe(true);
      settle(page, MOST_HUNTING);
      expect(page.session.hurried()).toBe(false);
      const out = page.all.slice(from);

      // Shrinking begins with the first failing run's faults, and they only go down.
      const shrinking = ofKind(out, 'hunt-progress').filter(({ phase }) => phase === 'shrinking');
      const failing = failureOf({ ...calm(1), plantedBug: 'vote-for-anyone', chaos: CHAOS });
      const schedule = chaosSchedule({ high: 0, low: 1 }, 5, micros(MAX_RUN_MICROS));
      expect(shrinking[0]).toEqual({
        kind: 'hunt-progress',
        phase: 'shrinking',
        tried: 1,
        faults: schedule.length,
      });
      expect(shrinking.length).toBeGreaterThan(2);
      for (const [place, progress] of shrinking.entries()) {
        const before = shrinking[place - 1];
        expect(progress.faults).toBeLessThanOrEqual(before?.faults ?? Infinity);
      }

      // In one call: the smallest run started and told as any new run is, then the hunt's end;
      // its verdict comes in a later call.
      const kinds = out.map(({ kind }) => kind);
      const at = kinds.indexOf('started');
      expect(kinds.slice(at)).toEqual([
        'started',
        'trace-batch',
        'state',
        'cluster',
        'hunt-done',
        'verdict',
      ]);
      const { description } = KNOWN_RUNS['vote-for-anyone'];
      expect(out[at]).toEqual({ kind: 'started', description, opened: 'hunt', reason: null });
      const failure = failureOf(description);
      expect(failure?.kind).toBe('rule');
      expect(failing?.kind).toBe('rule');
      expect(ofKind(out, 'hunt-done')).toEqual([
        done('found', { tried: 1, faults: description.interventions.length, failure }),
      ]);
      const state = lastState(page);
      expect(state.events).toBe(0);
      expect(state.playing).toBe(false);

      // It is a run like any other: played, it pauses at its failure.
      take(page, { kind: 'play', speed: 'full' });
      settle(page);
      expect(lastState(page).pausedBy).toBe('failure');
      expect(lastState(page).now).toBe(failure?.at);
    });

    it('ends with nothing after its seeds, a slice or a judging a call', () => {
      const page = started(calm(1));
      const before = lastState(page);
      const from = page.all.length;
      take(page, { kind: 'hunt', plantedBug: null, from: 1, seeds: 3 });
      let calls = 0;
      do {
        work(page);
        calls += 1;
      } while (page.session.busy() && calls < MOST_HUNTING);
      // Every slice is whole and every judging has its own call, so the count is exact.
      expect(calls).toBe(callsFor(1) + callsFor(2) + callsFor(3));
      const out = page.all.slice(from);
      expect(out.at(-1)).toEqual(done('nothing', { tried: 3 }));
      // Nothing is said of the run, which is where it was.
      expect(new Set(out.map(({ kind }) => kind))).toEqual(new Set(['hunt-progress', 'hunt-done']));
      take(page, { kind: 'step' });
      work(page);
      expect(lastState(page).events).toBe(before.events + 1);
    });

    it('says how far it is at most every 250 ms', () => {
      const page = started(calm(1));
      take(page, { kind: 'hunt', plantedBug: null, from: 1, seeds: 100 });
      work(page, 0);
      let since = 0;
      let said = 0;
      let tried = 0;
      for (let call = 0; call < 80; call += 1) {
        since += 20;
        for (const message of work(page, 20)) {
          expect(message.kind).toBe('hunt-progress');
          expect(since).toBeGreaterThanOrEqual(PROGRESS_EVERY);
          since = 0;
          said += 1;
          tried = message.kind === 'hunt-progress' ? message.tried : -1;
        }
      }
      // One in every 13 calls of 20 ms, and 31 calls or so to a seed.
      expect(said).toBe(6);
      expect(tried).toBe(2);
    });

    it('stops at once on cancel, with the run as it was and paused', () => {
      const page = started(calm(1));
      take(page, { kind: 'play', speed: 'full' });
      work(page);
      work(page);
      const from = page.all.length;
      take(page, { kind: 'hunt', plantedBug: null, from: 1, seeds: 100 });
      work(page);
      // Paused first, and its state said.
      const paused = lastState(page);
      expect(ofKind(page.all.slice(from), 'state')).toEqual([paused]);
      expect(paused.playing).toBe(false);
      untilTried(page, 2);
      const asked = page.all.length;
      take(page, { kind: 'cancel' });
      const [answer, ...others] = work(page);
      expect(others).toEqual([]);
      const { tried } = last(ofKind(page.all.slice(from, asked), 'hunt-progress'));
      expect(answer).toEqual(
        done('cancelled', { tried: answer?.kind === 'hunt-done' ? answer.tried : -1 }),
      );
      expect(answer?.kind === 'hunt-done' ? answer.tried : -1).toBeGreaterThanOrEqual(tried);
      expect(page.session.busy()).toBe(false);
      take(page, { kind: 'step' });
      settle(page);
      // One event on from where it was.
      const reference = createRun(calm(1));
      for (let event = 0; event <= paused.events; event += 1) {
        reference.step();
      }
      expect(lastState(page).events).toBe(paused.events + 1);
      expect(decoded(lastState(page).link).fingerprint).toBe(reference.fingerprint());
      expect(page.trace).toEqual(reference.trace());
    });

    it('says what it had found when it is cancelled while shrinking', () => {
      const page = started(calm(1));
      take(page, { kind: 'hunt', plantedBug: 'vote-for-anyone', from: 1, seeds: 5 });
      for (let call = 0; call < MOST_HUNTING; call += 1) {
        if (ofKind(work(page), 'hunt-progress').some(({ phase }) => phase === 'shrinking')) {
          break;
        }
      }
      work(page);
      take(page, { kind: 'cancel' });
      const out = work(page);
      expect(out).toEqual([
        done('cancelled', {
          tried: 1,
          faults: last(ofKind(page.all, 'hunt-progress')).faults,
          failure: failureOf({ ...calm(1), plantedBug: 'vote-for-anyone', chaos: CHAOS }),
        }),
      ]);
      expect(ofKind(page.all, 'started')).toHaveLength(1);
      expect(page.session.busy()).toBe(false);
    });

    it('answers what comes while it is under way, and goes on', () => {
      const page = started(calm(1));
      playTo(page, 1_000);
      settle(page);
      const { link } = lastState(page);
      take(page, { kind: 'hunt', plantedBug: null, from: 1, seeds: 100 });
      work(page);
      const reason = 'a hunt is under way';
      take(
        page,
        { kind: 'seek', events: 10 },
        { kind: 'inject', fault: { kind: 'heal-all' }, atEvents: null },
        { kind: 'cut-off-the-leader' },
        { kind: 'play', speed: 'full' },
        { kind: 'pause' },
        { kind: 'step' },
        { kind: 'hunt', plantedBug: 'apply-twice', from: 5, seeds: 1 },
        { kind: 'ping', id: 3 },
      );
      expect(work(page)).toEqual([
        { kind: 'refused', what: 'seek', reason },
        { kind: 'refused', what: 'fault', reason },
        { kind: 'refused', what: 'fault', reason },
        { kind: 'pong', id: 3 },
      ]);
      expect(page.session.hurried()).toBe(true);
      untilTried(page, 1);
      take(page, { kind: 'cancel' });
      work(page);
      take(page, { kind: 'pause' }, { kind: 'cancel' }, { kind: 'seek', events: 1_000 });
      work(page);
      expect(lastState(page).link).toBe(link);
    });

    it('ends when another run replaces the one there, which starts at once', () => {
      const other = calm(7);
      const link = encodeRunLink({
        description: other,
        events: 0,
        fingerprint: createRun(other).fingerprint(),
      });
      for (const message of [
        { kind: 'start', description: other },
        { kind: 'known', plantedBug: 'forget-the-vote' },
        { kind: 'open', link },
      ] as const satisfies readonly ToWorker[]) {
        const page = started(calm(1));
        take(page, { kind: 'hunt', plantedBug: null, from: 1, seeds: 100 });
        work(page);
        take(page, message);
        expect(
          work(page)
            .slice(0, 2)
            .map((said) => (said.kind === 'hunt-done' ? said.outcome : said.kind)),
        ).toEqual(['cancelled', 'started']);
        settle(page);
        expect(page.session.hurried()).toBe(false);
        expect(ofKind(page.all, 'hunt-done')).toHaveLength(1);
      }
    });

    it('waits for the replay of a link, and a cancel then ends both', () => {
      const run = createRun(calm(1));
      run.runUntil(micros(20_000_000));
      const link = encodeRunLink({
        description: calm(1),
        events: run.events(),
        fingerprint: run.fingerprint(),
      });
      const hunt = { kind: 'hunt', plantedBug: null, from: 1, seeds: 1 } as const;
      const page = open();
      take(page, { kind: 'open', link }, hunt);
      settle(page, MOST_HUNTING);
      const kinds = page.all.map(({ kind }) => kind);
      expect(kinds.indexOf('hunt-progress')).toBeGreaterThan(kinds.indexOf('replayed'));
      expect(page.all.at(-1)).toEqual(done('nothing', { tried: 1 }));

      const stopped = open();
      take(stopped, { kind: 'open', link }, hunt);
      work(stopped);
      take(stopped, { kind: 'cancel' });
      settle(stopped);
      expect(ofKind(stopped.all, 'replayed')).toEqual([]);
      expect(ofKind(stopped.all, 'hunt-progress')).toEqual([]);
      expect(ofKind(stopped.all, 'hunt-done')).toEqual([done('cancelled')]);

      // Another run in place of the link's: the hunt that waited for it is answered too.
      for (const [message, opened] of [
        [{ kind: 'start', description: calm(7) }, 'fresh'],
        [{ kind: 'known', plantedBug: 'forget-the-vote' }, 'known'],
        [{ kind: 'open', link: '!!!' }, 'link-damaged'],
      ] as const satisfies readonly (readonly [ToWorker, string])[]) {
        const replaced = open();
        take(replaced, { kind: 'open', link }, hunt);
        work(replaced);
        take(replaced, message);
        settle(replaced);
        expect(ofKind(replaced.all, 'hunt-progress')).toEqual([]);
        expect(ofKind(replaced.all, 'hunt-done')).toEqual([done('cancelled')]);
        expect(last(ofKind(replaced.all, 'started')).opened).toBe(opened);
      }
    });

    it('is answered when a full inbox drops it', () => {
      const hunt = { kind: 'hunt', plantedBug: null, from: 1, seeds: 1 } as const;
      const page = started(calm(1));
      // The oldest that acts on the run makes room for the last step.
      take(page, hunt);
      take(page, ...Array.from({ length: MOST_WAITING }, (): ToWorker => ({ kind: 'step' })));
      settle(page);
      expect(ofKind(page.all, 'hunt-done')).toEqual([done('cancelled')]);
      expect(lastState(page).events).toBe(MOST_WAITING);

      // Only pings wait: there is nothing to drop for it.
      const flooded = started(calm(1));
      for (let id = 0; id < MOST_WAITING; id += 1) {
        take(flooded, { kind: 'ping', id });
      }
      take(flooded, hunt);
      settle(flooded);
      expect(ofKind(flooded.all, 'hunt-done')).toEqual([done('cancelled')]);
    });
  });

  it('answers what makes no sense without throwing', () => {
    const page = started(calm(1));
    const before = lastState(page).link;
    const nonsense = [
      { kind: 'seek', events: -1 },
      { kind: 'seek', events: 1.5 },
      { kind: 'seek', events: Number.NaN },
      { kind: 'inject', fault: { kind: 'crash', node: n(1) }, atEvents: 7 },
      { kind: 'inject', fault: { kind: 'melt', node: 1 }, atEvents: null },
      { kind: 'inject', fault: { kind: 'crash', node: -1 }, atEvents: null },
      { kind: 'inject', fault: null, atEvents: null },
      { kind: 'play', speed: 'warp' },
      { kind: 'cancel' },
      { kind: 'teleport' },
      null,
    ] as unknown as ToWorker[];
    take(page, ...nonsense);
    const out = work(page);
    // The three seeks in a row come to the last one.
    expect(ofKind(out, 'refused').map(({ what }) => what)).toEqual([
      'seek',
      'seek',
      'fault',
      'fault',
      'fault',
    ]);
    expect(ofKind(out, 'state')).toEqual([]);
    expect(page.session.busy()).toBe(false);

    // A hunt for no bug there is, from no seed there is, or past the last seed: nothing is tried.
    const last32 = 0xffff_ffff;
    for (const asked of [
      { plantedBug: 'no-such-bug', from: 1, seeds: 10 },
      { from: 1, seeds: 10 },
      { plantedBug: null, from: -1, seeds: 10 },
      { plantedBug: null, from: 1.5, seeds: 10 },
      { plantedBug: null, from: '1', seeds: 10 },
      { plantedBug: null, from: 1 },
      { plantedBug: null, from: 1, seeds: Number.NaN },
      { plantedBug: null, from: 1, seeds: 0 },
      { plantedBug: null, from: last32, seeds: 2 },
    ]) {
      take(page, { kind: 'hunt', ...asked } as unknown as ToWorker);
      expect(work(page)).toEqual([
        {
          kind: 'hunt-done',
          outcome: 'nothing',
          tried: 0,
          undecided: 0,
          faults: null,
          failure: null,
        },
      ]);
      expect(page.session.busy()).toBe(false);
    }

    // A structured clone keeps holes: a side or a list of faults with one is refused, not run.
    const side = [n(1), n(2), n(3)];
    // eslint-disable-next-line @typescript-eslint/no-array-delete
    delete side[0];
    take(page, { kind: 'inject', fault: { kind: 'partition', side }, atEvents: null });
    expect(ofKind(work(page), 'refused')).toEqual([
      { kind: 'refused', what: 'fault', reason: 'that is not a fault this database knows' },
    ]);
    take(page, { kind: 'play', speed: 'full' });
    work(page);
    take(page, { kind: 'seek', events: 0 });
    settle(page);
    expect(lastState(page).link).toBe(before);
    const holed: unknown[] = [{ at: 5, fault: { kind: 'heal-all' } }];
    holed.length = 2;

    for (const message of [
      { kind: 'start', description: { ...calm(1), seed: null } },
      { kind: 'start', description: { ...calm(1), interventions: [{ at: 5, fault: {} }] } },
      { kind: 'start', description: { ...calm(1), interventions: holed } },
      { kind: 'start', description: { ...calm(1), engineVersion: 2 } },
      { kind: 'known', plantedBug: 'no-such-bug' },
      { kind: 'open', link: 42 },
    ] as unknown as ToWorker[]) {
      const fresh = open();
      take(fresh, message);
      work(fresh);
      const said = last(ofKind(fresh.all, 'started'));
      expect(said.description).toEqual(calm(1));
      expect(said.reason === null).toBe(said.opened !== 'link-damaged');
      expect(lastState(fresh).link).toBe(before);
    }

    // A fault is rebuilt from the fields its kind has; the page's object is not kept.
    const fault = { kind: 'crash', node: n(1), extra: 'ignored' } as Fault;
    take(page, { kind: 'inject', fault, atEvents: null });
    work(page);
    expect(decoded(lastState(page).link).description.interventions).toEqual([
      { at: 1, fault: { kind: 'crash', node: n(1) } },
    ]);
  });

  it('only takes a message: the work is done in work, and seeks in a row come to the last', () => {
    const page = started(calm(1));
    playTo(page, 3_000);
    settle(page);
    const before = page.all.length;
    take(page, { kind: 'seek', events: 1_000 }, { kind: 'seek', events: 2_000 });
    take(page, { kind: 'seek', events: 1_700 });
    expect(page.all).toHaveLength(before);
    const out = work(page);
    expect(ofKind(out, 'state').map(({ events }) => events)).toEqual([1_700]);
    // The checker has a call of its own after a seek that stepped.
    expect(ofKind(out, 'verdict')).toEqual([]);
    expect(page.session.busy()).toBe(true);
    expect(ofKind(work(page), 'verdict')).toHaveLength(1);
    expect(page.session.busy()).toBe(false);
  });

  describe('more messages than it keeps', () => {
    const steps = (count: number): ToWorker[] =>
      Array.from({ length: count }, () => ({ kind: 'step' }));

    it('keeps what answers the page or replaces the run, and lets the oldest that acts on the run go', () => {
      const page = started(calm(1));
      take(page, ...steps(MOST_WAITING));
      // The play, the ping and the cancel each take the place of the oldest step.
      take(page, { kind: 'play', speed: 'real' }, { kind: 'ping', id: 11 }, { kind: 'cancel' });
      const out = work(page);
      expect(ofKind(out, 'pong')).toEqual([{ kind: 'pong', id: 11 }]);
      const states = ofKind(out, 'state');
      // The steps that were left, and then the play.
      expect(states.filter(({ playing }) => !playing).at(-1)?.events).toBe(MOST_WAITING - 3);
      expect(states.some(({ playing }) => playing)).toBe(true);

      for (const [message, opened] of [
        [{ kind: 'start', description: calm(5) }, 'fresh'],
        [{ kind: 'known', plantedBug: 'forget-the-vote' }, 'known'],
        [{ kind: 'open', link: '!!!' }, 'link-damaged'],
      ] as const satisfies readonly (readonly [ToWorker, string])[]) {
        const full = started(calm(1));
        take(full, ...steps(MOST_WAITING), message);
        expect(ofKind(work(full), 'started').map((said) => said.opened)).toEqual([opened]);
      }
    });

    it('keeps every ping of a flood of them, and lets a step go when only pings wait', () => {
      const page = started(calm(1));
      for (let id = 0; id < MOST_WAITING + 10; id += 1) {
        take(page, { kind: 'ping', id });
      }
      take(page, { kind: 'step' });
      const out = work(page);
      expect(ofKind(out, 'pong').map(({ id }) => id)).toEqual(
        Array.from({ length: MOST_WAITING + 10 }, (_, id) => id),
      );
      expect(ofKind(out, 'state')).toEqual([]);
    });
  });

  it('steps no more than a slice for the messages of one call, and does the rest in later ones, in order', () => {
    const page = started(calm(1));
    playTo(page, 4_000);
    settle(page);
    const from = page.all.length;
    // Each pair goes to 499 events past a snapshot, and one more; the pairs go up and down.
    const pairs = Array.from({ length: 60 }, (_, pair): readonly ToWorker[] => [
      { kind: 'seek', events: (pair % 7) * 500 + 499 },
      { kind: 'step' },
    ]).flat();
    take(page, ...pairs, { kind: 'ping', id: 4 });
    const wanted = Array.from({ length: 60 }, (_, pair) => [
      (pair % 7) * 500 + 499,
      (pair % 7) * 500 + 500,
    ]).flat();
    const first = work(page);
    // The ping does not wait behind them.
    expect(ofKind(first, 'pong')).toEqual([{ kind: 'pong', id: 4 }]);
    // Four pairs of at most 500 events are a slice.
    expect(ofKind(first, 'state').length).toBeLessThanOrEqual(8);
    let most = 0;
    for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
      most = Math.max(most, ofKind(work(page), 'state').length);
    }
    expect(most).toBeLessThanOrEqual(8);
    expect(ofKind(page.all.slice(from), 'state').map(({ events }) => events)).toEqual(wanted);
    expect(lastState(page).events).toBe(wanted.at(-1));
  });

  it('posts in the order protocol.ts says: the end of a replay, and the end of a run', () => {
    const kindsOf = (out: readonly FromWorker[]) => out.map(({ kind }) => kind);
    const page = open();
    take(page, { kind: 'open', link: encodeRunLink(twoFaultLink()) });
    expect(kindsOf(work(page))).toEqual([
      'started',
      'trace-batch',
      'trace-batch',
      'state',
      'cluster',
    ]);
    expect(kindsOf(work(page))).toEqual(['trace-batch', 'replayed', 'state', 'cluster']);
    expect(kindsOf(work(page))).toEqual(['verdict']);

    take(page, { kind: 'play', speed: 'full' });
    const calls: (readonly FromWorker[])[] = [];
    for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
      calls.push(work(page));
    }
    const [slice = [], end = []] = calls.slice(-2);
    expect(kindsOf(slice)).toEqual(['trace-batch', 'state', 'cluster']);
    expect(last(ofKind(slice, 'state'))).toMatchObject({ playing: true });
    expect(last(ofKind(slice, 'state')).ending).not.toBeNull();
    expect(kindsOf(end)).toEqual(['state', 'cluster', 'verdict']);
    expect(last(ofKind(end, 'state'))).toMatchObject({ playing: false });
    expect(last(ofKind(end, 'state')).ending).not.toBeNull();
  });
});
