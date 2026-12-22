import type { PlantedBug } from '../engine/run.ts';
import { invariantWords, seedText } from '../engine/record/print.ts';
import type { Failure } from '../engine/search/hunt.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import type { FromWorker, ToWorker } from './protocol.ts';
import { hundredths } from './tables.ts';

// The Lab's "Hunt" panel: what it asks the worker for, what it says while the worker hunts and at
// the end, and its own elements. The page's script (lab.ts) passes it the worker's messages, and
// keeps every other control waiting while `working` is true.

export type HuntProgress = Extract<FromWorker, { kind: 'hunt-progress' }>;
export type HuntDone = Extract<FromWorker, { kind: 'hunt-done' }>;

/** The most seeds one hunt runs. */
export const HUNT_SEEDS = 2_000;
/** How long a hunt runs before its rate is said, in milliseconds: before that it jumps about. */
const RATE_AFTER = 1_000;

/**
 * A hunt for `plantedBug` from a random seed. `random` is 32 random bits and the seed is 31 of them:
 * it is below half of the last seed, which leaves room for all the hunt's seeds after it, and every
 * first seed is as likely as every other, which a remainder would not give.
 */
export function huntMessage(
  plantedBug: PlantedBug | null,
  random: number,
): Extract<ToWorker, { kind: 'hunt' }> {
  return {
    kind: 'hunt',
    plantedBug,
    from: random >>> 1,
    seeds: HUNT_SEEDS,
  };
}

const counted = (count: number, one: string): string =>
  `${count.toLocaleString('en')} ${one}${count === 1 ? '' : 's'}`;
const faultsSaid = (count: number): string => (count === 0 ? 'no fault' : counted(count, 'fault'));

/** Seeds a second, by the page's clock; null until it means something. */
export function seedsPerSecond(tried: number, elapsed: number): number | null {
  return tried === 0 || elapsed < RATE_AFTER ? null : (tried * 1_000) / elapsed;
}

/** The line while the hunt works, `elapsed` milliseconds after it began. */
export function progressSaid(
  { phase, tried, faults }: Pick<HuntProgress, 'phase' | 'tried' | 'faults'>,
  elapsed: number,
): string {
  if (phase === 'shrinking') {
    return `Shrinking: ${faultsSaid(faults ?? 0)} left`;
  }
  const rate = seedsPerSecond(tried, elapsed);
  const said = `${counted(tried, 'seed')} tried`;
  return rate === null ? said : `${said}, ${rate.toFixed(rate < 10 ? 1 : 0)} a second`;
}

/** What went wrong, as a clause that ends the sentence. */
function failureSaid(failure: Failure): string {
  return failure.kind === 'rule'
    ? `${failure.detail}, which breaks the rule “${invariantWords(failure.invariant)}”.`
    : failure.sentence;
}

/** What the page knows of a hunt that the worker's last message does not say. */
export interface Hunted {
  /** The first seed's low half. */
  readonly from: number;
  readonly bug: PlantedBug | null;
  /** Whether the smallest failing run still has message chaos on. */
  readonly messages: boolean;
}

/** The hunt's end, in a sentence or two. */
export function endSaid(done: HuntDone, { from, bug, messages }: Hunted): string {
  const { outcome, tried, undecided, faults, failure } = done;
  const seeds = counted(tried, 'seed');
  // The seed that failed is the last one tried.
  const last = seedText({ high: 0, low: from + tried - 1 });
  if (outcome === 'cancelled') {
    const stopped = `Cancelled after ${seeds}.`;
    return failure === null ? stopped : `${stopped} The last one, ${last}, fails.`;
  }
  if (failure !== null) {
    const network = messages ? ', on a network that loses, repeats and delays messages' : '';
    return `Seed ${last} fails with ${faultsSaid(faults ?? 0)} by ${hundredths(failure.at)} s${network}: ${failureSaid(failure)}`;
  }
  const said = [`No failure in ${seeds}.`];
  if (undecided > 0) {
    said.push(
      `The checker could not decide ${undecided.toLocaleString('en')} of their histories within its budget.`,
    );
  }
  if (bug !== null && KNOWN_RUNS[bug].found.by === 'directed') {
    said.push(
      'Random faults rarely reach this one. Choose it under "Planted bug" to load a run aimed at it.',
    );
  }
  return said.join(' ');
}

export interface HuntPanel {
  readonly panel: HTMLElement;
  /** Hunt for a failing seed; Cancel; Run to the failure. The page's script listens to them. */
  readonly start: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly toFailure: HTMLButtonElement;
  /** A hunt was asked for and has not ended. */
  readonly working: () => boolean;
  /** The last hunt found a failing run, and the panel still says so. */
  readonly found: () => boolean;
  /** This hunt was sent: the panel is clean and counts its seeds. */
  begin(hunt: { readonly from: number; readonly bug: PlantedBug | null }): void;
  progress(message: HuntProgress): void;
  /** The hunt's end, shown; gives back what it says. `messages`: the run loaded has message chaos on. */
  end(message: HuntDone, messages: boolean): string;
  /** The panel as it was at the start: no hunt, and nothing said of one. */
  reset(): void;
}

/** The panel in the page, or null on a page without it. */
export function findHuntPanel(): HuntPanel | null {
  const panel = document.getElementById('hunt')?.closest('section') ?? null;
  const about = document.getElementById('lab-hunt-about');
  const said = document.getElementById('lab-hunt-said');
  const start = document.getElementById('lab-hunt-start') as HTMLButtonElement | null;
  const cancel = document.getElementById('lab-hunt-cancel') as HTMLButtonElement | null;
  const toFailure = document.getElementById('lab-hunt-to-failure') as HTMLButtonElement | null;
  if (
    panel === null ||
    about === null ||
    said === null ||
    start === null ||
    cancel === null ||
    toFailure === null
  ) {
    return null;
  }

  // The hunt under way, and when it began by the page's clock.
  let hunt: {
    readonly from: number;
    readonly bug: PlantedBug | null;
    readonly since: number;
  } | null = null;

  let found = false;

  /** Shows `words`, or what a hunt is when there are none. */
  const say = (words: string | null): void => {
    said.textContent = words ?? '';
    said.hidden = words === null;
    about.hidden = words !== null;
  };

  /** One button takes another's place: shown and working first, so that the focus can go to it. */
  const swap = (from: HTMLButtonElement, to: HTMLButtonElement): void => {
    to.hidden = false;
    to.disabled = false;
    if (document.activeElement === from) to.focus();
    from.hidden = true;
  };

  return {
    panel,
    start,
    cancel,
    toFailure,
    working: () => hunt !== null,
    found: () => found,
    begin(asked) {
      hunt = { ...asked, since: performance.now() };
      found = false;
      say(progressSaid({ phase: 'hunting', tried: 0, faults: null }, 0));
      swap(start, cancel);
      toFailure.hidden = true;
    },
    progress(message) {
      if (hunt === null) return;
      say(progressSaid(message, performance.now() - hunt.since));
    },
    end(message, messages) {
      if (hunt === null) return '';
      const words = endSaid(message, { ...hunt, messages });
      hunt = null;
      found = message.outcome === 'found';
      say(words);
      start.hidden = false;
      swap(cancel, found ? toFailure : start);
      return words;
    },
    reset() {
      hunt = null;
      found = false;
      say(null);
      swap(cancel, start);
      toFailure.hidden = true;
    },
  };
}
