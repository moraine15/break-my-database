import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMoments,
  createSeekLater,
  enabled,
  messagesFor,
  pressFor,
  SEEK_AFTER,
  SPEED_CHOICES,
} from '../../src/lab/controls.ts';
import type { Where } from '../../src/lab/controls.ts';
import { micros } from '../../src/engine/kernel/units.ts';

const SECOND = 1_000_000;

describe('the time a slider value means, and back', () => {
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

  it('between two moments it heard of, is the earlier one: the run is known to have been there', () => {
    expect(moments().at(30)).toEqual({ events: 25, now: 0.5 * SECOND, traced: 40 });
  });

  it('is the start before anything was heard', () => {
    expect(createMoments().at(7)).toEqual({ events: 0, now: 0, traced: 0 });
  });

  it('goes back from a time to the last moment heard of at or before it', () => {
    const held = moments();
    expect(held.eventsAt(micros(0.5 * SECOND))).toBe(25);
    expect(held.eventsAt(micros(0.9 * SECOND))).toBe(25);
    expect(held.eventsAt(micros(5 * SECOND))).toBe(40);
    expect(held.eventsAt(micros(0))).toBe(0);
  });

  it('a value and its time go back to the same value', () => {
    const held = moments();
    for (const events of [0, 10, 25, 40]) {
      expect(held.eventsAt(held.at(events).now)).toBe(events);
    }
  });

  it('reaches as far as the furthest moment heard of, in any order', () => {
    const held = createMoments();
    held.remember({ events: 30, now: micros(SECOND), traced: 50 });
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 20 });
    expect(held.furthest()).toBe(30);
    expect(held.at(20).events).toBe(12);
  });

  it('hearing of a moment again keeps one entry, the newest', () => {
    const held = createMoments();
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 20 });
    held.remember({ events: 12, now: micros(0.3 * SECOND), traced: 21 });
    expect(held.size()).toBe(1);
    expect(held.at(12).traced).toBe(21);
  });

  it('forgets the moments after a change of the past', () => {
    const held = moments();
    held.forgetAfter(25);
    expect(held.furthest()).toBe(25);
    expect(held.at(40).events).toBe(25);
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
