import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import { decodeRunLink, encodeRunLink } from '../../src/engine/record/link.ts';
import type { RunLink } from '../../src/engine/record/link.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { CALM, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { RunDescription, Verdict } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import type { FromWorker, ToWorker } from '../../src/lab/protocol.ts';
import { createSession, SLICE_EVENTS } from '../../src/lab/session.ts';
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
function settle(page: Page): FromWorker[] {
  const out: FromWorker[] = [];
  for (let call = 0; call < MOST_CALLS; call += 1) {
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

  it('opens a link at its moment', () => {
    const link = encodeRunLink(twoFaultLink());
    const page = open();
    take(page, { kind: 'open', link });
    settle(page);
    const opened = last(ofKind(page.all, 'started'));
    expect(opened.opened).toBe('link');
    expect(opened.reason).toBeNull();
    expect(lastState(page).events).toBe(2_500);
    expect(lastState(page).playing).toBe(false);
    expect(lastState(page).link).toBe(link);
    expect(page.trace).toHaveLength(lastState(page).traced);
  });

  it("says when a link's replay differs", () => {
    const made = twoFaultLink();
    const link = encodeRunLink({ ...made, fingerprint: (made.fingerprint ^ 0xff) >>> 0 });
    const page = open();
    take(page, { kind: 'open', link });
    settle(page);
    const opened: Started = last(ofKind(page.all, 'started'));
    expect(opened.opened).toBe('link-differs');
    expect(opened.reason).not.toBeNull();
    expect(lastState(page).events).toBe(2_500);
    expect(lastState(page).link).toBe(encodeRunLink(made));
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
      let before = lastState(page);
      let out: readonly FromWorker[] = [];
      for (let call = 0; call < MOST_CALLS && page.session.busy(); call += 1) {
        before = lastState(page);
        out = work(page);
      }
      const paused = last(ofKind(out, 'state'));
      expect(paused.playing).toBe(false);
      expect(paused.pausedBy).toBe('failure');
      expect(paused.ending).toBeNull();
      const { violations } = last(ofKind(out, 'verdict')).verdict;
      expect(violations.map(({ invariant }) => invariant)).toContain('one-leader-per-term');
      const failedAt = violations[0]?.at ?? 0;
      // Within one slice: the failure came during the last one.
      expect(before.now).toBeLessThan(failedAt);
      expect(paused.now).toBeGreaterThanOrEqual(failedAt);

      take(page, { kind: 'play', speed: 'full' });
      const rest = settle(page);
      expect(ofKind(rest, 'state').filter((state) => state.pausedBy === 'failure')).toEqual([]);
      expect(lastState(page).ending).not.toBeNull();
    });

    // A long run: it plays tens of thousands of events.
    it('pauses for a failure only the checker sees', { timeout: 120_000 }, () => {
      const page = open();
      take(page, { kind: 'known', plantedBug: 'read-from-memory' });
      work(page);
      take(page, { kind: 'play', speed: 'full' });
      settle(page);
      expect(lastState(page).pausedBy).toBe('failure');
      const verdict = lastVerdict(page);
      expect(verdict.violations).toEqual([]);
      expect(verdict.linearizable.kind).toBe('violation');
      expect(verdict.explanation).not.toBeNull();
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
    expect(ofKind(out, 'refused').map(({ what }) => what)).toEqual([
      'seek',
      'seek',
      'seek',
      'seek',
      'fault',
      'fault',
      'fault',
    ]);
    expect(ofKind(out, 'state')).toEqual([]);
    expect(page.session.busy()).toBe(false);

    take(page, { kind: 'hunt', plantedBug: null, seeds: 100 });
    expect(work(page)).toEqual([
      { kind: 'hunt-done', found: false, tried: 0, faults: 0, sentence: null },
    ]);

    for (const message of [
      { kind: 'start', description: { ...calm(1), seed: null } },
      { kind: 'start', description: { ...calm(1), interventions: [{ at: 5, fault: {} }] } },
      { kind: 'known', plantedBug: 'no-such-bug' },
      { kind: 'open', link: 42 },
    ] as unknown as ToWorker[]) {
      const fresh = open();
      take(fresh, message);
      work(fresh);
      const said = last(ofKind(fresh.all, 'started'));
      expect(said.description).toEqual(calm(1));
      expect(said.reason).not.toBeNull();
      expect(lastState(fresh).link).toBe(before);
    }

    const fault: Fault = { kind: 'crash', node: n(1) };
    take(page, { kind: 'inject', fault, atEvents: null });
    work(page);
    expect(decoded(lastState(page).link).description.interventions).toHaveLength(1);
  });
});
