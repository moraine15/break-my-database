import type { Micros } from '../engine/kernel/units.ts';
import type { Speed, ToWorker } from './protocol.ts';

// The Lab's controls, the parts that need no page: what a slider value means, which messages a
// control sends in each state of the run, which controls are on, which key does what, and the rule
// that asks the worker to go where the slider rests only once it has rested.

/** The five speeds, in the order the select lists them, named by what a visitor sees. */
export const SPEED_CHOICES: readonly { readonly speed: Speed; readonly label: string }[] = [
  { speed: 'fiftieth', label: '1/50' },
  { speed: 'twentieth', label: '1/20' },
  { speed: 'fifth', label: '1/5' },
  { speed: 'real', label: 'Real time' },
  { speed: 'full', label: 'As fast as it goes' },
];

/** How long the slider rests before the worker is asked to go where it points, in milliseconds. */
export const SEEK_AFTER = 150;

/** A moment of the run the page has heard of: after `events` events, the run's time and the trace entries it held. */
export interface Moment {
  readonly events: number;
  readonly now: Micros;
  readonly traced: number;
}

/** The moments of this timeline the page has heard of, by event count. */
export interface Moments {
  remember(moment: Moment): void;
  /** The last moment heard of at or before this many events; the start when there is none. */
  at(events: number): Moment;
  /** The event count of the last moment heard of at or before this time. */
  eventsAt(time: Micros): number;
  /** The most events of any moment heard of: as far as the slider reaches. */
  furthest(): number;
  /** Forgets the moments after this many events: the past changed there. */
  forgetAfter(events: number): void;
  size(): number;
}

const START: Moment = { events: 0, now: 0 as Micros, traced: 0 };

/** The place of the last entry whose key is at or below `key` in a list sorted by it, or -1. */
function lastAtOrBelow(list: readonly Moment[], key: (moment: Moment) => number, value: number) {
  let low = 0;
  let high = list.length;
  // A binary search: about 16 turns for a whole run's 60,000 events.
  while (low < high) {
    const middle = (low + high) >>> 1;
    const moment = list[middle];
    if (moment !== undefined && key(moment) <= value) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low - 1;
}

/**
 * The moments heard of, one per event count. A run's moments come in order while it plays; after
 * a seek they may come again or out of order. A run holds 60,000 events at most, so the list does.
 */
export function createMoments(): Moments {
  const list: Moment[] = [];
  const byEvents = (moment: Moment) => moment.events;
  return {
    remember(moment) {
      const place = lastAtOrBelow(list, byEvents, moment.events);
      if (list[place]?.events === moment.events) {
        list[place] = moment;
      } else {
        list.splice(place + 1, 0, moment);
      }
    },
    at(events) {
      return list[lastAtOrBelow(list, byEvents, events)] ?? START;
    },
    eventsAt(time) {
      // Time never goes down as events go up, so the list is sorted by time too.
      return list[lastAtOrBelow(list, (moment) => moment.now, time)]?.events ?? 0;
    },
    furthest: () => list.at(-1)?.events ?? 0,
    forgetAfter(events) {
      list.length = lastAtOrBelow(list, byEvents, events) + 1;
    },
    size: () => list.length,
  };
}

/** Where the run and the page stand, as far as the controls care. */
export interface Where {
  readonly playing: boolean;
  /** The speed chosen in the select. */
  readonly speed: Speed;
  /** The moment the worker's run is at, in events. */
  readonly events: number;
  /** The moment the page shows (the slider's value), in events. */
  readonly shown: number;
  /** The slider's end: the furthest moment heard of. */
  readonly furthest: number;
  /** The run has ended (its time or its events ran out). */
  readonly finished: boolean;
}

export type Control = 'play' | 'step' | 'back' | 'speed' | 'cut';

/**
 * The messages a control sends. A control acts at the moment the page shows: when the worker is
 * not there yet (the slider moved and has not rested), it is sent there first. Step and back pause
 * a run that plays.
 */
export function messagesFor(control: Control, where: Where): ToWorker[] {
  const there = where.shown === where.events;
  const go: ToWorker[] = there ? [] : [{ kind: 'seek', events: where.shown }];
  const stop: ToWorker[] = where.playing ? [{ kind: 'pause' }] : [];
  switch (control) {
    case 'play':
      if (where.playing) {
        return [{ kind: 'pause' }];
      }
      if (there && where.finished) {
        return [];
      }
      return [...go, { kind: 'play', speed: where.speed }];
    case 'step':
      if (there) {
        return where.finished ? [] : [...stop, { kind: 'step' }];
      }
      return where.shown < where.furthest
        ? [...stop, { kind: 'seek', events: where.shown + 1 }]
        : [...stop, ...go, { kind: 'step' }];
    case 'back':
      return where.shown === 0 ? [] : [...stop, { kind: 'seek', events: where.shown - 1 }];
    case 'speed':
      return where.playing ? [{ kind: 'play', speed: where.speed }] : [];
    case 'cut':
      return [...go, { kind: 'cut-off-the-leader' }];
    default:
      return [];
  }
}

/** Which of the transport's buttons do something now. */
export function enabled(where: Where): {
  readonly back: boolean;
  readonly play: boolean;
  readonly step: boolean;
} {
  const atTheEnd = where.finished && where.shown === where.events;
  return { back: where.shown > 0, play: where.playing || !atTheEnd, step: !atTheEnd };
}

/** As much of a key press as the keys of the page need. */
export interface Press {
  readonly key: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

/** As much of the focused element as tells whether it uses a key. */
export interface Focused {
  readonly tagName: string;
  readonly type?: string;
  readonly isContentEditable: boolean;
}

const KEYS: Record<string, 'play' | 'step' | 'back'> = {
  ' ': 'play',
  ArrowRight: 'step',
  ArrowLeft: 'back',
};

/** Whether the focused element does something of its own with this key. */
function usesKey(key: string, focused: Focused): boolean {
  if (focused.isContentEditable) {
    return true;
  }
  switch (focused.tagName) {
    case 'INPUT':
    case 'SELECT':
    case 'TEXTAREA':
      return true;
    case 'BUTTON':
    case 'A':
    case 'SUMMARY':
      // They are pressed with the space bar; an arrow does nothing on them.
      return key === ' ';
    default:
      return false;
  }
}

/**
 * What a key does on the page: the space bar plays and pauses, the right arrow steps, the left
 * arrow goes one event back; nothing when a modifier is held or the focused control uses the key.
 */
export function pressFor(press: Press, focused: Focused): 'play' | 'step' | 'back' | null {
  const action = KEYS[press.key];
  if (action === undefined || press.altKey || press.ctrlKey || press.metaKey) {
    return null;
  }
  return usesKey(press.key, focused) ? null : action;
}

export interface SeekLater {
  /** The slider moved to this many events: ask the worker to go there once it rests. */
  moved(events: number): void;
  /** Another control sent the worker elsewhere: forget the asking. */
  drop(): void;
  pending(): boolean;
}

/** Asks the worker to go where the slider rests, SEEK_AFTER milliseconds after its last move. */
export function createSeekLater(ask: (events: number) => void): SeekLater {
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const drop = () => {
    if (waiting !== null) {
      clearTimeout(waiting);
      waiting = null;
    }
  };
  return {
    moved(events) {
      drop();
      waiting = setTimeout(() => {
        waiting = null;
        ask(events);
      }, SEEK_AFTER);
    },
    drop,
    pending: () => waiting !== null,
  };
}
