import type { Fault } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import { CALM, CHAOS, ENGINE_VERSION, SERVERS } from '../engine/run.ts';
import type { Chaos, PlantedBug, RunDescription, Verdict } from '../engine/run.ts';
import type { Speed, ToWorker } from './protocol.ts';

// The Lab's controls, the parts that need no page: what a slider value means, which messages a
// control sends in each state of the run, which controls are on, which key does what, the rule
// that asks the worker to go where the slider rests only once it has rested, what each fault's form
// sends, the runs that New run and the chaos switch start, a run's address, and when a failure is
// a real bug to report.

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

/**
 * A moment of the run the page has heard of: after `events` events, the run's time and the trace
 * entries it held.
 */
export interface Moment {
  readonly events: number;
  readonly now: Micros;
  readonly traced: number;
  /** The page has not heard of it: its time and its place in the trace are worked out. */
  readonly about?: true;
}

/** The moments of this timeline the page has heard of, by event count. */
export interface Moments {
  remember(moment: Moment): void;
  /**
   * The moment after this many events: as it was heard of, or worked out in proportion between the
   * two heard of around it, the first of which may be the run's start. After the last, the last. At
   * full speed the page hears of few, and what it shows still follows the slider at once.
   */
  at(events: number): Moment;
  /** The most events of any moment heard of: as far as the slider reaches. */
  furthest(): number;
  /** Forgets the moments after this many events: the past changed there. */
  forgetAfter(events: number): void;
}

const START: Moment = { events: 0, now: 0 as Micros, traced: 0 };

/** The place of the last moment at or before this many events in a list in their order, or -1. */
function lastAtOrBefore(list: readonly Moment[], events: number): number {
  let low = 0;
  let high = list.length;
  // A binary search: about 16 turns for a whole run's 60,000 events.
  while (low < high) {
    const middle = (low + high) >>> 1;
    const moment = list[middle];
    if (moment !== undefined && moment.events <= events) {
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
  return {
    remember(moment) {
      const place = lastAtOrBefore(list, moment.events);
      if (list[place]?.events === moment.events) {
        list[place] = moment;
      } else {
        list.splice(place + 1, 0, moment);
      }
    },
    at(events) {
      const place = lastAtOrBefore(list, events);
      const before = list[place] ?? START;
      const after = list[place + 1];
      if (before.events === events || after === undefined) return before;
      /** As far from the one to the other as `events` is, cut to a whole number. */
      const between = (from: number, to: number): number =>
        Math.floor(
          from + ((to - from) * (events - before.events)) / (after.events - before.events),
        );
      return {
        events,
        now: between(before.now, after.now) as Micros,
        traced: between(before.traced, after.traced),
        about: true,
      };
    },
    furthest: () => list.at(-1)?.events ?? 0,
    forgetAfter(events) {
      list.length = lastAtOrBefore(list, events) + 1;
    },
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

export type Control = 'play' | 'step' | 'back' | 'speed' | 'cut' | 'to-the-failure';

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
    case 'to-the-failure':
      // As fast as it goes: the session pauses by itself when the failure shows.
      return there && where.finished ? [] : [...go, { kind: 'play', speed: 'full' }];
    default:
      return [];
  }
}

/** A fault, asked for at the moment the page shows: now, or there first. */
export function injectMessage(fault: Fault, where: Where): ToWorker {
  return { kind: 'inject', fault, atEvents: where.shown === where.events ? null : where.shown };
}

/** The bounds of the fault forms' number inputs, in the units the forms show. */
export const FAULT_BOUNDS = {
  /** A pause, in seconds: a millisecond to the engine's 30 seconds. */
  pause: { min: 0.001, max: 30, step: 0.001, value: 1 },
  /** A clock's rate, in times true speed: a quarter to four times. */
  rate: { min: 0.25, max: 4, step: 0.05, value: 2 },
  /** A slow link's extra delay, in milliseconds: one to the engine's 5 seconds. */
  slow: { min: 1, max: 5_000, step: 1, value: 200 },
} as const;

/** What a fault's form holds, as the form gives it: text. */
export interface FaultFields {
  readonly a?: string | undefined;
  readonly b?: string | undefined;
  readonly node?: string | undefined;
  /** The servers ticked on one side of a split. */
  readonly side?: readonly string[] | undefined;
  readonly amount?: string | undefined;
}

export type FaultForm =
  { readonly ok: true; readonly fault: Fault } | { readonly ok: false; readonly reason: string };

const NO_SUCH_SERVER = 'no such server';

/** A server's place, 0 to servers - 1, from a select's value; null for anything else. */
function server(value: string | undefined, servers: number): NodeId | null {
  if (value === undefined || !/^\d{1,2}$/.test(value)) return null;
  const place = Number(value);
  return place < servers ? (place as NodeId) : null;
}

/** A number from an input, inside [min, max]; null for anything else. */
function amount(value: string | undefined, bounds: { min: number; max: number }): number | null {
  if (value === undefined || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= bounds.min && number <= bounds.max ? number : null;
}

/**
 * The fault a form asks for, or why the page will not send it. The page bounds what it sends:
 * servers that exist, numbers inside their inputs' bounds. What makes sense of them together (a
 * link between two servers, a split with servers on both sides) is the engine's to say: it
 * checks every fault again and answers with its own reason.
 */
export function faultFromForm(
  kind: Fault['kind'],
  fields: FaultFields,
  servers = SERVERS,
): FaultForm {
  const refuse = (reason: string): FaultForm => ({ ok: false, reason });
  switch (kind) {
    case 'heal-all':
      return { ok: true, fault: { kind } };
    case 'cut-link':
    case 'slow-link': {
      const a = server(fields.a, servers);
      const b = server(fields.b, servers);
      if (a === null || b === null) return refuse(NO_SUCH_SERVER);
      if (kind === 'cut-link') return { ok: true, fault: { kind, a, b } };
      const extra = amount(fields.amount, FAULT_BOUNDS.slow);
      return extra === null || !Number.isInteger(extra)
        ? refuse('a slow link adds a whole number of milliseconds, from 1 to 5,000')
        : { ok: true, fault: { kind, a, b, extraMicros: (extra * 1_000) as Micros } };
    }
    case 'partition': {
      const ticked = fields.side ?? [];
      // A side longer than the cluster is refused before the loop, so it makes at most `servers`
      // turns.
      if (ticked.length > servers) return refuse('a split names each server once');
      const side: NodeId[] = [];
      for (const value of ticked) {
        const node = server(value, servers);
        if (node === null) return refuse(NO_SUCH_SERVER);
        side.push(node);
      }
      return { ok: true, fault: { kind, side: side.sort((x, y) => x - y) } };
    }
    case 'isolate':
    case 'crash':
    case 'restart':
    case 'pause':
    case 'clock-rate': {
      const node = server(fields.node, servers);
      if (node === null) return refuse(NO_SUCH_SERVER);
      if (kind === 'pause') {
        const seconds = amount(fields.amount, FAULT_BOUNDS.pause);
        return seconds === null
          ? refuse('a pause lasts between a millisecond and 30 seconds')
          : { ok: true, fault: { kind, node, forMicros: Math.round(seconds * 1e6) as Micros } };
      }
      if (kind === 'clock-rate') {
        const rate = amount(fields.amount, FAULT_BOUNDS.rate);
        return rate === null
          ? refuse('a clock runs between a quarter and four times true speed')
          : { ok: true, fault: { kind, node, partsPerMillion: Math.round(rate * 1e6) } };
      }
      return { ok: true, fault: { kind, node } };
    }
    default:
      return refuse('that is not a fault this database knows');
  }
}

/** Whether a run's description has chaos on: either kind of it. */
export const hasChaos = (chaos: Chaos): boolean => chaos.messages || chaos.schedule;

/** 32 random bits for a fresh run's seed, so that its id reads XXXX-XXXX. */
export function randomLow(): number {
  const [low = 0] = crypto.getRandomValues(new Uint32Array(1));
  return low;
}

/**
 * The run New run starts: a fresh seed, the chosen bug kept. A planted bug shows only under
 * faults, so with one chosen the run has chaos on; with none, chaos is as the switch shows.
 */
export function newRun(plantedBug: PlantedBug | null, chaos: boolean, low: number): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug,
    chaos: chaos || plantedBug !== null ? CHAOS : CALM,
    seed: { high: 0, low: low >>> 0 },
    interventions: [],
  };
}

/** The chaos switch: the same seed and bug from the beginning, chaos switched, no fault asked for. */
export function chaosSwitched(description: RunDescription): RunDescription {
  return {
    ...description,
    engineVersion: ENGINE_VERSION,
    chaos: hasChaos(description.chaos) ? CALM : CHAOS,
    interventions: [],
  };
}

/** The text after "#r=" in an address's fragment, or null when it holds no run. */
export function linkIn(hash: string): string | null {
  return hash.startsWith('#r=') ? hash.slice('#r='.length) : null;
}

/**
 * A run's address: the page's own, and "#r=" with the run's link. The page's fragment and its query
 * are left out: a query may say where a visitor came from, and the address is there to be shared.
 */
export function runAddress(page: string, link: string): string {
  return `${page.replace(/[?#].*$/s, '')}#r=${link}`;
}

/**
 * What the page opens after its worker was restarted, the restarts counted from 1: the run in the
 * address the first time; after that a fresh run, said so when it takes the place of the address's
 * run (a run that makes the worker hang would otherwise be opened again forever).
 */
export function afterRestart(restarts: number, link: string | null): 'link' | 'fresh' | 'instead' {
  if (link === null) return 'fresh';
  return restarts <= 1 ? 'link' : 'instead';
}

/** The repository's form for a violation found in the Lab. */
export const REPORT_FORM =
  'https://github.com/moraine15/break-my-database/issues/new?template=violation.yml';

/**
 * A failure with no planted bug switched on is a real bug, in the database or in its checks: the
 * address of the form to report it, with the run's whole address attached. Null when there is
 * nothing to report: no verdict, no failure, or a planted bug that explains it.
 */
export function reportAddress(
  verdict: Verdict | null,
  plantedBug: PlantedBug | null,
  address: string,
): string | null {
  if (verdict === null || plantedBug !== null) return null;
  const failed = verdict.violations.length > 0 || verdict.linearizable.kind === 'violation';
  return failed ? `${REPORT_FORM}&run=${encodeURIComponent(address)}` : null;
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
  readonly shiftKey?: boolean;
  /** The key is held down, and this is the press again. */
  readonly repeat?: boolean;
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
      // A slider moves with the arrows and has no use for the space bar.
      return key !== ' ' || focused.type !== 'range';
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
 * arrow goes one event back; nothing (null) when a modifier is held or the focused control uses the
 * key. A key held down acts once: its repeats are still the page's ('held'), so that the browser
 * does not scroll with them, and do nothing.
 */
export function pressFor(press: Press, focused: Focused): 'play' | 'step' | 'back' | 'held' | null {
  const action = KEYS[press.key];
  if (
    action === undefined ||
    press.altKey ||
    press.ctrlKey ||
    press.metaKey ||
    press.shiftKey ||
    usesKey(press.key, focused)
  ) {
    return null;
  }
  return press.repeat === true ? 'held' : action;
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
