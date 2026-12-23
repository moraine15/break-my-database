import type { Micros } from '../engine/kernel/units.ts';
import type { PlantedBug } from '../engine/run.ts';
import { invariantWords, seedText } from '../engine/record/print.ts';
import type { Failure } from '../engine/search/hunt.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import { hundredths, printed } from '../picture/words.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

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
  const said = `${tried.toLocaleString('en')} of ${counted(HUNT_SEEDS, 'seed')} tried`;
  return rate === null ? said : `${said}, ${rate.toFixed(rate < 10 ? 1 : 0)} a second`;
}

/** What went wrong, as a clause that ends the sentence. */
function failureSaid(failure: Failure): string {
  return printed(
    failure.kind === 'rule'
      ? `${failure.detail}, which breaks the rule “${invariantWords(failure.invariant)}”.`
      : failure.sentence,
  );
}

/** What the page knows of a hunt that the worker's last message does not say. */
export interface Hunted {
  /** The first seed's low half. */
  readonly from: number;
  readonly bug: PlantedBug | null;
  /** Whether the run loaded has message chaos on: the smallest failing run, after a find. */
  readonly messages: boolean;
  /** The bug whose known run is the one loaded, or null when another run is. */
  readonly knownLoaded: PlantedBug | null;
  /** The run loaded is one an earlier hunt found. */
  readonly foundLoaded: boolean;
}

/** Whether random faults rarely reach this bug, so that its known run was aimed at it by hand. */
const isAimedAt = (bug: PlantedBug | null): bug is PlantedBug =>
  bug !== null && KNOWN_RUNS[bug].found.by === 'directed';

/** Whether the panel offers the run aimed at the bug: the hunt found nothing, and it is not loaded. */
export function aimedRunOffered(
  { outcome }: HuntDone,
  bug: PlantedBug | null,
  knownLoaded: PlantedBug | null,
): boolean {
  return outcome === 'nothing' && isAimedAt(bug) && knownLoaded !== bug;
}

/** The hunt's end, in a sentence or two. */
export function endSaid(done: HuntDone, hunted: Hunted): string {
  const { outcome, tried, undecided, faults, failure } = done;
  const { from, bug, messages, knownLoaded, foundLoaded } = hunted;
  const seeds = counted(tried, 'seed');
  // The seed that failed is the last one tried: asked for only when one did.
  const last = (): string => seedText({ high: 0, low: from + tried - 1 });
  if (outcome === 'found' && failure !== null) {
    const network = messages ? ', on a network that loses, repeats and delays messages' : '';
    return `Seed ${last()} fails with ${faultsSaid(faults ?? 0)} by ${hundredths(failure.at)} s${network}: ${failureSaid(failure)}`;
  }
  const said: string[] = [];
  if (outcome === 'cancelled') {
    said.push(`Cancelled after ${seeds}.`);
    if (failure !== null) said.push(`The last one, ${last()}, fails.`);
  } else {
    said.push(`No failure in ${seeds}.`);
    if (undecided > 0) {
      said.push(
        `The checker could not decide ${undecided.toLocaleString('en')} of their histories within its budget.`,
      );
    }
    if (isAimedAt(bug)) {
      said.push(
        knownLoaded === bug
          ? 'Random faults rarely reach this bug, and the run loaded now is aimed at it.'
          : 'Random faults rarely reach this bug.',
      );
    }
  }
  if (foundLoaded) said.push('The failing run found before is still loaded.');
  return said.join(' ');
}

/**
 * What is added once the found run has stopped at its first failure, if that is earlier than the
 * failure the sentence tells of: the hunt judges finished runs, and names one of their failures.
 */
export function firstFailsSaid(failure: Failure, stoppedAt: Micros): string | null {
  const first = hundredths(stoppedAt);
  return stoppedAt < failure.at && first !== hundredths(failure.at)
    ? `It first fails at ${first} s.`
    : null;
}

export interface HuntPanel {
  readonly panel: HTMLElement;
  /**
   * Hunt for a failing seed; Cancel; Run to the failure; Load a run aimed at it. The page's script
   * listens to them, and shows and hides Run to the failure.
   */
  readonly start: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly toFailure: HTMLButtonElement;
  readonly aimed: HTMLButtonElement;
  /** A hunt was asked for and has not ended. */
  readonly working: () => boolean;
  /** This hunt was sent: the panel is clean and counts its seeds. */
  begin(hunt: { readonly from: number; readonly bug: PlantedBug | null }): void;
  progress(message: HuntProgress): void;
  /** The hunt's end, shown; gives back what it says. */
  end(message: HuntDone, loaded: Omit<Hunted, 'from' | 'bug'>): string;
  /** The run the hunt found, as it found it, has stopped at its first failure. */
  stoppedAt(now: Micros): void;
  /** The panel as it was at the start: no hunt, and nothing said of one. */
  reset(): void;
  /**
   * The visitor changed the run that is loaded, so it is neither the one aimed at the bug nor the
   * one an earlier hunt found: the panel no longer says so.
   */
  runChanged(): void;
}

/** The panel in the page, or null on a page without it. */
export function findHuntPanel(): HuntPanel | null {
  const panel = document.getElementById('hunt')?.closest('section') ?? null;
  const about = document.getElementById('lab-hunt-about');
  const said = document.getElementById('lab-hunt-said');
  const start = document.getElementById('lab-hunt-start') as HTMLButtonElement | null;
  const cancel = document.getElementById('lab-hunt-cancel') as HTMLButtonElement | null;
  const toFailure = document.getElementById('lab-hunt-to-failure') as HTMLButtonElement | null;
  const aimed = document.getElementById('lab-hunt-aimed') as HTMLButtonElement | null;
  if (
    panel === null ||
    about === null ||
    said === null ||
    start === null ||
    cancel === null ||
    toFailure === null ||
    aimed === null
  ) {
    return null;
  }

  // The hunt under way, and when it began by the page's clock.
  let hunt: {
    readonly from: number;
    readonly bug: PlantedBug | null;
    readonly since: number;
  } | null = null;

  // The last hunt's end and what was loaded then, for as long as the panel says it.
  let ended: { readonly message: HuntDone; readonly hunted: Hunted } | null = null;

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
    aimed,
    working: () => hunt !== null,
    begin(asked) {
      hunt = { ...asked, since: performance.now() };
      ended = null;
      say(progressSaid({ phase: 'hunting', tried: 0, faults: null }, 0));
      swap(start, cancel);
      toFailure.hidden = true;
      aimed.hidden = true;
    },
    progress(message) {
      if (hunt === null) return;
      say(progressSaid(message, performance.now() - hunt.since));
    },
    end(message, loaded) {
      if (hunt === null) return '';
      const { from, bug } = hunt;
      const hunted = { ...loaded, from, bug };
      const words = endSaid(message, hunted);
      hunt = null;
      ended = { message, hunted };
      say(words);
      aimed.hidden = !aimedRunOffered(message, bug, loaded.knownLoaded);
      start.hidden = false;
      swap(cancel, message.outcome === 'found' ? toFailure : start);
      return words;
    },
    stoppedAt(now) {
      const failure = ended?.message.failure ?? null;
      // A hunt cancelled over an earlier find says nothing of how the run that is loaded fails.
      if (ended?.message.outcome !== 'found' || failure === null) return;
      const more = firstFailsSaid(failure, now);
      if (more !== null) say(`${endSaid(ended.message, ended.hunted)} ${more}`);
    },
    reset() {
      hunt = null;
      ended = null;
      say(null);
      swap(cancel, start);
      toFailure.hidden = true;
      aimed.hidden = true;
    },
    runChanged() {
      if (ended === null) return;
      const { message } = ended;
      const hunted = { ...ended.hunted, knownLoaded: null, foundLoaded: false };
      ended = { message, hunted };
      say(endSaid(message, hunted));
      aimed.hidden = !aimedRunOffered(message, hunted.bug, null);
    },
  };
}
