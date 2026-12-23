import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  afterRestart,
  chaosSwitched,
  createMoments,
  createSeekLater,
  enabled,
  FAULT_BOUNDS,
  faultFromForm,
  hasChaos,
  injectMessage,
  linkIn,
  messagesFor,
  newRun,
  pressFor,
  reportAddress,
  runAddress,
  SEEK_AFTER,
  SPEED_CHOICES,
} from '../../src/lab/controls.ts';
import type { Where } from '../../src/lab/controls.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { PLANTED_BUG_MISTAKES, PLANTED_BUGS } from '../../src/engine/raft/bugs.ts';
import { CALM, CHAOS, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { Verdict } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

const SECOND = 1_000_000;

describe('the time a slider value means', () => {
  const moments = () => {
    const held = createMoments();
    held.remember({ events: 0, now: micros(0), traced: 0 });
    held.remember({ events: 10, now: micros(0.2 * SECOND), traced: 14 });
    held.remember({ events: 25, now: micros(0.5 * SECOND), traced: 40 });
    held.remember({ events: 40, now: micros(1.1 * SECOND), traced: 66 });
    return held;
  };

  it('is the time of the moment the page heard of at that many events', () => {
    expect(moments().at(25)).toEqual({ events: 25, now: 0.5 * SECOND, traced: 40 });
  });

  it('between two moments it heard of, is worked out in proportion, and says so', () => {
    expect(moments().at(31)).toEqual({
      events: 31,
      now: 0.74 * SECOND,
      traced: 50,
      about: true,
    });
    // At full speed the page hears of few: two moments far apart, and one between them.
    const far = createMoments();
    far.remember({ events: 0, now: micros(0), traced: 0 });
    far.remember({ events: 37_303, now: micros(76_440_837), traced: 60_001 });
    expect(far.at(18_651)).toEqual({
      events: 18_651,
      now: 38_219_393,
      traced: 29_999,
      about: true,
    });
    expect(far.at(37_302).now).toBeLessThan(76_440_837);
    expect(far.at(0)).toEqual({ events: 0, now: 0, traced: 0 });
    expect(far.at(37_303)).toEqual({ events: 37_303, now: 76_440_837, traced: 60_001 });
  });

  it('before the first moment heard of, is worked out from the start; after the last, is the last', () => {
    const held = createMoments();
    held.remember({ events: 20, now: micros(SECOND), traced: 30 });
    expect(held.at(5)).toEqual({ events: 5, now: 0.25 * SECOND, traced: 7, about: true });
    expect(held.at(0)).toEqual({ events: 0, now: 0, traced: 0 });
    expect(held.at(21)).toEqual({ events: 20, now: SECOND, traced: 30 });
  });

  it('is the start before anything was heard', () => {
    expect(createMoments().at(7)).toEqual({ events: 0, now: 0, traced: 0 });
  });

  it('reaches as far as the furthest moment heard of, in any order', () => {
    const held = createMoments();
    held.remember({ events: 30, now: micros(SECOND), traced: 50 });
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 20 });
    expect(held.furthest()).toBe(30);
    expect(held.at(21)).toMatchObject({ now: 0.65 * SECOND, traced: 35 });
  });

  it('hearing of a moment again keeps one entry, the newest', () => {
    const held = createMoments();
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 20 });
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 21 });
    expect(held.at(12).traced).toBe(21);
    // Forgetting what is after nothing leaves nothing: there was one entry, not two.
    held.forgetAfter(11);
    expect(held.furthest()).toBe(0);
  });

  it('forgets the moments after a change of the past', () => {
    const held = moments();
    held.forgetAfter(25);
    expect(held.furthest()).toBe(25);
    expect(held.at(40)).toEqual({ events: 25, now: 0.5 * SECOND, traced: 40 });
    // The moments after it are of another future: nothing is worked out from them.
    expect(held.at(26)).toEqual({ events: 25, now: 0.5 * SECOND, traced: 40 });
    held.remember({ events: 35, now: micros(0.7 * SECOND), traced: 50 });
    expect(held.at(30)).toEqual({ events: 30, now: 0.6 * SECOND, traced: 45, about: true });
  });
});

describe('which message each control sends', () => {
  const paused: Where = {
    playing: false,
    speed: 'twentieth',
    events: 120,
    shown: 120,
    furthest: 120,
    finished: false,
  };
  const playing: Where = { ...paused, playing: true };
  const inThePast: Where = { ...paused, shown: 80, furthest: 300 };

  it('play plays at the chosen speed, and pauses a run that plays', () => {
    expect(messagesFor('play', paused)).toEqual([{ kind: 'play', speed: 'twentieth' }]);
    expect(messagesFor('play', { ...paused, speed: 'real' })).toEqual([
      { kind: 'play', speed: 'real' },
    ]);
    expect(messagesFor('play', playing)).toEqual([{ kind: 'pause' }]);
  });

  it('play from a moment the worker is not at yet goes there first, and plays on from there', () => {
    expect(messagesFor('play', inThePast)).toEqual([
      { kind: 'seek', events: 80 },
      { kind: 'play', speed: 'twentieth' },
    ]);
  });

  it('a finished run does not play from its end', () => {
    expect(messagesFor('play', { ...paused, finished: true })).toEqual([]);
  });

  it('step takes one event, and pauses a run that plays first', () => {
    expect(messagesFor('step', paused)).toEqual([{ kind: 'step' }]);
    expect(messagesFor('step', playing)).toEqual([{ kind: 'pause' }, { kind: 'step' }]);
  });

  it('step from a moment shown in the past goes to the event after it', () => {
    expect(messagesFor('step', inThePast)).toEqual([{ kind: 'seek', events: 81 }]);
  });

  it('back goes to the event count before, and pauses a run that plays first', () => {
    expect(messagesFor('back', paused)).toEqual([{ kind: 'seek', events: 119 }]);
    expect(messagesFor('back', playing)).toEqual([
      { kind: 'pause' },
      { kind: 'seek', events: 119 },
    ]);
    expect(messagesFor('back', inThePast)).toEqual([{ kind: 'seek', events: 79 }]);
  });

  it('back does nothing at the start', () => {
    expect(messagesFor('back', { ...paused, events: 0, shown: 0, furthest: 0 })).toEqual([]);
  });

  it('a new speed plays at once a run that plays, and waits for play otherwise', () => {
    expect(messagesFor('speed', { ...playing, speed: 'fifth' })).toEqual([
      { kind: 'play', speed: 'fifth' },
    ]);
    expect(messagesFor('speed', { ...paused, speed: 'fifth' })).toEqual([]);
  });

  it('cut off the leader cuts at the moment shown: in the past, the worker goes there first', () => {
    expect(messagesFor('cut', playing)).toEqual([{ kind: 'cut-off-the-leader' }]);
    expect(messagesFor('cut', inThePast)).toEqual([
      { kind: 'seek', events: 80 },
      { kind: 'cut-off-the-leader' },
    ]);
  });

  it('back is off at the start, and play and step are off at the end of a finished run', () => {
    expect(enabled({ ...paused, events: 0, shown: 0, furthest: 0 })).toEqual({
      back: false,
      play: true,
      step: true,
    });
    const ended = { ...paused, finished: true };
    expect(enabled(ended)).toEqual({ back: true, play: false, step: false });
    expect(enabled({ ...ended, shown: 60 })).toEqual({ back: true, play: true, step: true });
  });

  it('offers the five speeds by what a visitor sees, 1/20 first chosen', () => {
    expect(SPEED_CHOICES.map((choice) => choice.speed)).toEqual([
      'fiftieth',
      'twentieth',
      'fifth',
      'real',
      'full',
    ]);
  });
});

describe('the keys of the page', () => {
  const on = (tagName: string, type = '') => ({ tagName, type, isContentEditable: false });

  it('space plays and pauses, the right arrow steps and the left arrow goes back', () => {
    expect(pressFor({ key: ' ' }, on('BODY'))).toBe('play');
    expect(pressFor({ key: 'ArrowRight' }, on('BODY'))).toBe('step');
    expect(pressFor({ key: 'ArrowLeft' }, on('DIV'))).toBe('back');
    expect(pressFor({ key: 'a' }, on('BODY'))).toBeNull();
  });

  it('leaves a key to the control that uses it', () => {
    expect(pressFor({ key: ' ' }, on('BUTTON'))).toBeNull();
    expect(pressFor({ key: 'ArrowRight' }, on('INPUT', 'range'))).toBeNull();
    expect(pressFor({ key: 'ArrowLeft' }, on('SELECT'))).toBeNull();
    expect(pressFor({ key: ' ' }, on('INPUT', 'text'))).toBeNull();
    expect(pressFor({ key: 'ArrowRight' }, on('TEXTAREA'))).toBeNull();
    expect(pressFor({ key: ' ' }, { ...on('DIV'), isContentEditable: true })).toBeNull();
    // A button does nothing with an arrow.
    expect(pressFor({ key: 'ArrowRight' }, on('BUTTON'))).toBe('step');
  });

  it('leaves a key pressed with a modifier to the browser', () => {
    expect(pressFor({ key: 'ArrowLeft', altKey: true }, on('BODY'))).toBeNull();
    expect(pressFor({ key: ' ', ctrlKey: true }, on('BODY'))).toBeNull();
    expect(pressFor({ key: 'ArrowRight', metaKey: true }, on('BODY'))).toBeNull();
    expect(pressFor({ key: ' ', shiftKey: true }, on('BODY'))).toBeNull();
    expect(pressFor({ key: ' ', shiftKey: true, repeat: true }, on('BODY'))).toBeNull();
  });

  it('plays with the space bar on the time slider, which has no use for it', () => {
    expect(pressFor({ key: ' ' }, on('INPUT', 'range'))).toBe('play');
    expect(pressFor({ key: ' ' }, on('INPUT', 'checkbox'))).toBeNull();
    expect(pressFor({ key: ' ' }, on('INPUT', 'number'))).toBeNull();
  });

  it('acts once for a key held down: the presses that repeat are the page’s, and do nothing', () => {
    for (const key of [' ', 'ArrowRight', 'ArrowLeft']) {
      expect(pressFor({ key, repeat: true }, on('BODY'))).toBe('held');
    }
    expect(pressFor({ key: ' ', repeat: true }, on('BUTTON'))).toBeNull();
    expect(pressFor({ key: 'a', repeat: true }, on('BODY'))).toBeNull();
  });
});

describe('asking the worker to go where the slider rests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`asks once, ${String(SEEK_AFTER)} ms after the last move`, () => {
    const asked: number[] = [];
    const later = createSeekLater((events) => asked.push(events));
    later.moved(10);
    vi.advanceTimersByTime(100);
    later.moved(20);
    vi.advanceTimersByTime(100);
    later.moved(30);
    vi.advanceTimersByTime(SEEK_AFTER - 1);
    expect(asked).toEqual([]);
    expect(later.pending()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual([30]);
    expect(later.pending()).toBe(false);
  });

  it('asks nothing once dropped: another control sent the worker elsewhere', () => {
    const asked: number[] = [];
    const later = createSeekLater((events) => asked.push(events));
    later.moved(10);
    later.drop();
    vi.advanceTimersByTime(SEEK_AFTER * 2);
    expect(asked).toEqual([]);
    expect(later.pending()).toBe(false);
  });
});

const resting: Where = {
  playing: false,
  speed: 'twentieth',
  events: 120,
  shown: 120,
  furthest: 120,
  finished: false,
};

describe('what each fault form sends', () => {
  it('sends each of the nine faults with the fields the engine reads', () => {
    expect(faultFromForm('cut-link', { a: '0', b: '3' })).toEqual({
      ok: true,
      fault: { kind: 'cut-link', a: 0, b: 3 },
    });
    expect(faultFromForm('isolate', { node: '2' })).toEqual({
      ok: true,
      fault: { kind: 'isolate', node: 2 },
    });
    expect(faultFromForm('partition', { side: ['4', '1'] })).toEqual({
      ok: true,
      fault: { kind: 'partition', side: [1, 4] },
    });
    expect(faultFromForm('crash', { node: '0' })).toEqual({
      ok: true,
      fault: { kind: 'crash', node: 0 },
    });
    expect(faultFromForm('restart', { node: '4' })).toEqual({
      ok: true,
      fault: { kind: 'restart', node: 4 },
    });
    // Seconds as microseconds, times true speed as parts per million, milliseconds as microseconds.
    expect(faultFromForm('pause', { node: '1', amount: '1.5' })).toEqual({
      ok: true,
      fault: { kind: 'pause', node: 1, forMicros: 1_500_000 },
    });
    expect(faultFromForm('clock-rate', { node: '3', amount: '0.25' })).toEqual({
      ok: true,
      fault: { kind: 'clock-rate', node: 3, partsPerMillion: 250_000 },
    });
    expect(faultFromForm('slow-link', { a: '1', b: '2', amount: '200' })).toEqual({
      ok: true,
      fault: { kind: 'slow-link', a: 1, b: 2, extraMicros: 200_000 },
    });
    expect(faultFromForm('heal-all', {})).toEqual({ ok: true, fault: { kind: 'heal-all' } });
  });

  it('keeps each number inside its bounds, at both ends', () => {
    expect(faultFromForm('pause', { node: '0', amount: '0.001' }).ok).toBe(true);
    expect(faultFromForm('pause', { node: '0', amount: '30' }).ok).toBe(true);
    expect(faultFromForm('pause', { node: '0', amount: '30.001' })).toEqual({
      ok: false,
      reason: 'a pause lasts between a millisecond and 30 seconds',
    });
    expect(faultFromForm('pause', { node: '0', amount: '0' }).ok).toBe(false);
    expect(faultFromForm('clock-rate', { node: '0', amount: '4' }).ok).toBe(true);
    expect(faultFromForm('clock-rate', { node: '0', amount: '0.2' })).toEqual({
      ok: false,
      reason: 'a clock runs between a quarter and four times true speed',
    });
    expect(faultFromForm('clock-rate', { node: '0', amount: '4.01' }).ok).toBe(false);
    expect(faultFromForm('slow-link', { a: '0', b: '1', amount: '5000' }).ok).toBe(true);
    expect(faultFromForm('slow-link', { a: '0', b: '1', amount: '5001' }).ok).toBe(false);
    expect(faultFromForm('slow-link', { a: '0', b: '1', amount: '1.5' }).ok).toBe(false);
    for (const amount of ['', ' ', 'NaN', 'Infinity', '1e999', 'two']) {
      expect(faultFromForm('pause', { node: '0', amount }).ok, amount).toBe(false);
    }
    // The bounds the inputs carry are the ones checked.
    expect(FAULT_BOUNDS.pause).toMatchObject({ min: 0.001, max: 30 });
    expect(FAULT_BOUNDS.rate).toMatchObject({ min: 0.25, max: 4 });
    expect(FAULT_BOUNDS.slow).toMatchObject({ min: 1, max: 5_000 });
  });

  it('refuses servers that do not exist, and leaves what makes sense together to the engine', () => {
    for (const node of ['5', '-1', '1.5', '', 'n1', '200']) {
      expect(faultFromForm('crash', { node }), node).toEqual({
        ok: false,
        reason: 'no such server',
      });
    }
    expect(faultFromForm('partition', { side: ['0', '7'] })).toEqual({
      ok: false,
      reason: 'no such server',
    });
    expect(faultFromForm('partition', { side: ['0', '1', '2', '3', '4', '0'] })).toEqual({
      ok: false,
      reason: 'a split names each server once',
    });
    // The engine answers these in its own words.
    expect(faultFromForm('cut-link', { a: '2', b: '2' })).toEqual({
      ok: true,
      fault: { kind: 'cut-link', a: 2, b: 2 },
    });
    expect(faultFromForm('partition', { side: [] })).toEqual({
      ok: true,
      fault: { kind: 'partition', side: [] },
    });
  });

  it('asks for a fault now, or at the moment the slider shows', () => {
    const fault = { kind: 'heal-all' } as const;
    expect(injectMessage(fault, resting)).toEqual({ kind: 'inject', fault, atEvents: null });
    expect(injectMessage(fault, { ...resting, shown: 40 })).toEqual({
      kind: 'inject',
      fault,
      atEvents: 40,
    });
  });
});

describe('the runs the run controls start', () => {
  it('runs to the failure as fast as it goes, from the moment shown', () => {
    expect(messagesFor('to-the-failure', resting)).toEqual([{ kind: 'play', speed: 'full' }]);
    expect(messagesFor('to-the-failure', { ...resting, shown: 30 })).toEqual([
      { kind: 'seek', events: 30 },
      { kind: 'play', speed: 'full' },
    ]);
    expect(messagesFor('to-the-failure', { ...resting, finished: true })).toEqual([]);
  });

  it('New run takes a fresh seed and keeps the bug, with chaos on when a bug is chosen', () => {
    expect(newRun('vote-for-anyone', false, 0x1234_5678)).toEqual({
      engineVersion: ENGINE_VERSION,
      plantedBug: 'vote-for-anyone',
      chaos: CHAOS,
      seed: { high: 0, low: 0x1234_5678 },
      interventions: [],
    });
    expect(newRun(null, false, 7).chaos).toEqual(CALM);
    expect(newRun(null, true, 7).chaos).toEqual(CHAOS);
  });

  it('the chaos switch starts the same seed and bug from the beginning, chaos switched', () => {
    const { description } = KNOWN_RUNS['vote-for-anyone'];
    const switched = chaosSwitched(description);
    expect(switched).toEqual({ ...description, chaos: CHAOS, interventions: [] });
    expect(chaosSwitched(switched).chaos).toEqual(CALM);
    // Message chaos alone counts as on: switching it gives a calm run.
    expect(chaosSwitched(KNOWN_RUNS['read-from-memory'].description).chaos).toEqual(CALM);
    expect(hasChaos({ messages: true, schedule: false })).toBe(true);
    expect(hasChaos(CALM)).toBe(false);
  });
});

describe('a run’s address', () => {
  it('is the page’s address, without its own fragment, and the link after "#r="', () => {
    expect(runAddress('https://example.test/lab', 'AQEA')).toBe('https://example.test/lab#r=AQEA');
    expect(runAddress('https://example.test/lab#r=old', 'AQEA')).toBe(
      'https://example.test/lab#r=AQEA',
    );
  });

  it('leaves out the page’s query, which may say where the visitor came from', () => {
    for (const page of [
      'https://example.test/lab?utm_source=mail&id=7',
      'https://example.test/lab?id=7#r=old?x',
      'https://example.test/lab#r=old?x',
    ]) {
      expect(runAddress(page, 'AQEA')).toBe('https://example.test/lab#r=AQEA');
    }
  });

  it('holds a run only after "#r="', () => {
    expect(linkIn('#r=AQEA')).toBe('AQEA');
    expect(linkIn('#r=')).toBe('');
    expect(linkIn('')).toBeNull();
    expect(linkIn('#trace')).toBeNull();
  });
});

describe('the "real bug" rule', () => {
  const held: Verdict = {
    violations: [],
    linearizable: { kind: 'linearizable', operations: 12, steps: 30 },
    explanation: null,
  };
  const broken: Verdict = {
    ...held,
    violations: [{ invariant: 'log-matching', at: micros(1_000), detail: 'n1 and n2 differ' }],
  };
  const address = 'https://example.test/lab#r=AQ-_';

  it('is a failure with no planted bug: it links to the form with the run’s address encoded', () => {
    expect(reportAddress(broken, null, address)).toBe(
      'https://github.com/moraine15/break-my-database/issues/new?template=violation.yml&run=https%3A%2F%2Fexample.test%2Flab%23r%3DAQ-_',
    );
    const unanswered: Verdict = {
      violations: [],
      linearizable: { kind: 'violation', blocked: {} as never, steps: 3 },
      explanation: null,
    };
    expect(reportAddress(unanswered, null, address)).not.toBeNull();
  });

  it('is nothing with a planted bug, with no failure, or with no verdict yet', () => {
    expect(reportAddress(broken, 'vote-for-anyone', address)).toBeNull();
    expect(reportAddress(held, null, address)).toBeNull();
    expect(
      reportAddress({ ...held, linearizable: { kind: 'undecided', steps: 9 } }, null, address),
    ).toBeNull();
    expect(reportAddress(null, null, address)).toBeNull();
  });
});

describe('the planted bugs’ mistakes', () => {
  it('say each bug’s mistake in one sentence', () => {
    for (const bug of PLANTED_BUGS) {
      expect(PLANTED_BUG_MISTAKES[bug], bug).toMatch(/^[A-Z][^.]*\([^)]+\)\.$/);
    }
  });
});

describe('what a restart opens', () => {
  it('opens the address’s run the first time only, then a fresh run instead, and says so', () => {
    expect(afterRestart(1, 'AQEA')).toBe('link');
    expect(afterRestart(2, 'AQEA')).toBe('instead');
    expect(afterRestart(5, 'AQEA')).toBe('instead');
    expect(afterRestart(1, null)).toBe('fresh');
    expect(afterRestart(3, null)).toBe('fresh');
  });
});
