import type { Micros } from '../engine/kernel/units.ts';
import { PLANTED_BUG_MISTAKES, PLANTED_BUGS } from '../engine/raft/bugs.ts';
import { decodeRunLink } from '../engine/record/link.ts';
import { seedText } from '../engine/record/print.ts';
import { SERVERS } from '../engine/run.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import type { ClusterView, PlantedBug, RunDescription, Verdict } from '../engine/run.ts';
import { geometry } from '../picture/geometry.ts';
import type { Drawing, Form } from '../picture/geometry.ts';
import { createPictureModel } from '../picture/model.ts';
import { called, capital, hundredths, sentence } from '../picture/words.ts';
import { drawOn, readLook, windowFor } from './canvas.ts';
import type { Look } from './canvas.ts';
import { placeBatch, RESTARTED, startLab } from './client.ts';
import type { Ended, GaveUp } from './client.ts';
import {
  afterRestart,
  chaosSwitched,
  createMoments,
  createSeekLater,
  enabled,
  faultFromForm,
  hasChaos,
  injectMessage,
  linkIn,
  messagesFor,
  newRun,
  pressFor,
  randomLow,
  reportAddress,
  runAddress,
} from './controls.ts';
import type { Control, FaultFields, Moment, Where } from './controls.ts';
import type { Fault } from '../engine/kernel/faults.ts';
import { findHuntPanel, huntMessage } from './hunt.ts';
import type { FromWorker, Speed, ToWorker } from './protocol.ts';
import type { PlacedFault } from './tables.ts';
import {
  dueRows,
  eventRows,
  faultsAmong,
  fillCluster,
  fillEvents,
  fillFaults,
  fillVerdict,
  fillWaiting,
  HELD,
  leadSaid,
  rowsUpTo,
  verdictRows,
  verdictSaid,
} from './tables.ts';
import workerUrl from './worker.ts?worker&url';

// The Lab page's script. It starts the worker with a fresh run, which plays at 1/20 speed (or
// stays paused at its start when reduced motion is asked for), or the run in the address after
// "#r=". Once the worker answers, the still sentence under the finding gives way to the live
// state in one line; once the first trace arrives, the still pictures give way to the live ones:
// the strip of the whole run so far, an SVG drawn again at most four times a second, and the
// detail on a canvas, drawn again on an animation frame when something changed. If no worker will
// start, the page is the still page again.
//
// Once the live picture is first drawn, the whole page is the live run's: its heading, the verdict
// beside it, the controls (in the page with `hidden` until then). The finding and the line saying
// where the recording stops give way to the live state. The page shows one moment of the run: the
// newest while it follows the run, or the one the time slider points at; the worker is asked to go
// there once the slider has rested.
//
// The run rests while the tab is hidden and goes on when it is seen again, unless the visitor paused
// it; a hunt goes on. A control that has to wait (a link replays, the worker was started again) gets
// the keyboard's focus back once it works again.
//
// While a hunt is under way (hunt.ts) every other control that acts on the run waits: the run is
// where it was, and either stays so or gives way to the run the hunt found.

type State = Extract<FromWorker, { kind: 'state' }>;

const REOPENED =
  'Part of the trace was lost on its way to the page, so the run was opened again from its link.';
/** The same, before the page knew the run's link: a fresh run takes its place. */
const REFRESHED = 'Part of the trace was lost on its way to the page, so a fresh run was started.';
/** A second restart with a run in the address: that run may be what stops the worker. */
const INSTEAD: Record<Ended, string> = {
  stopped:
    'The simulation stopped answering again, so a fresh run was started in place of the link’s.',
  failed: 'The simulation failed, so a fresh run was started in place of the link’s.',
};
/** Why the page is the still page again: in the sentence for a run in the address, and in the one without. */
const NOT_SHOWN: Record<GaveUp | 'trace-lost', string> = {
  'not-started': 'the Lab’s worker did not start',
  'kept-failing': 'the simulation stopped three times in a row',
  'trace-lost': 'part of the trace was lost on its way to the page, twice',
};
const ANOTHER_VERSION =
  'This link was made by another version of the engine. The replay below is what this version computes.';
const COPIED = 'Link copied';
const NOT_COPIED = 'The clipboard is not open to this page: the link is in the field, selected.';
/**
 * How long the restart is said at the head of the status line once the new run speaks, in
 * milliseconds. A playing run rewrites the line many times a second, so a notice written once would
 * be gone in a frame; six seconds is long enough to be read, and short enough that the line is
 * the run's own again soon.
 */
const NOTICE_FOR = 6_000;
/** How long the live region is empty before it says the same words again, in milliseconds. */
const EMPTY_FOR = 100;
/** The page's controls, as a selector: what the keyboard's focus is given back to. */
const CONTROLS = '.lab button, .lab input, .lab select';
/** Messages that leave a run that plays playing. */
const KEEPS_GOING: ReadonlySet<ToWorker['kind']> = new Set<ToWorker['kind']>([
  'inject',
  'cut-off-the-leader',
  'cancel',
]);
const SVG = 'http://www.w3.org/2000/svg';
/** The least time between two drawings of the strip, in milliseconds. */
const STRIP_EVERY = 250;
/** The shortest stretch the strip shows, in microseconds: a run's first second. */
const SECOND = 1_000_000;

/** A fresh run: calm, no bug, no fault, and a random seed. */
const fresh = (): RunDescription => newRun(null, false, randomLow());

const SPEEDS: Record<Speed, string> = {
  fiftieth: 'at 1/50 speed',
  twentieth: 'at 1/20 speed',
  fifth: 'at 1/5 speed',
  real: 'at real time',
  full: 'as fast as it goes',
};

/** The status line: "Run 9C41-07E2, playing at 1/20 speed: 2.31 s, n4 leads term 2, 1,870 events." */
function line(run: string, state: State, cluster: ClusterView, reduced: boolean): string {
  const time = `${hundredths(state.now)} s`;
  const doing = state.playing
    ? `playing ${SPEEDS[state.speed]}: ${time}`
    : `${state.ending === null ? 'paused' : 'finished'} at ${time}`;
  const events = `${state.events.toLocaleString('en')} ${state.events === 1 ? 'event' : 'events'}`;
  const said = `Run ${run}, ${doing}, ${leadSaid(state.leader, cluster)}, ${events}.`;
  return reduced && !state.playing && state.ending === null
    ? `${said} It does not play by itself while your device asks for reduced motion.`
    : said;
}

/** An element of an SVG, with its attributes. */
function svgElement(tag: string, attributes: Record<string, string | number>): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, String(value));
  }
  return element;
}

function text(said: { x: number; y: number; text: string; anchor: string }): SVGElement {
  const element = svgElement('text', { x: said.x, y: said.y, 'text-anchor': said.anchor });
  element.textContent = said.text;
  return element;
}

/** Draws a strip into `svg` as the still page's own strip is drawn (TracePicture.astro). */
function drawStrip(svg: SVGSVGElement, drawing: Drawing, title: string): void {
  const { width, height } = drawing;
  svg.setAttribute('viewBox', `0 0 ${String(width)} ${String(height)}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  const named = svgElement('title', { id: 'lab-live-strip-title' });
  named.textContent = title;
  const ticks = svgElement('g', { class: 'trace-ticks' });
  ticks.append(...drawing.ticks.map(text));
  const names = svgElement('g', { class: 'trace-names' });
  names.append(...drawing.names.map(text));
  const parts: SVGElement[] = [named, ticks, names];
  if (drawing.marked !== null) {
    parts.push(svgElement('rect', { class: 'trace-window', ...drawing.marked }));
  }
  // A strip has no messages and no operations, so none of its paths is cut to the frame.
  parts.push(...drawing.paths.map((path) => svgElement('path', { class: path.kind, d: path.d })));
  const labels = svgElement('g', { class: 'trace-labels' });
  for (const label of drawing.labels) {
    if (label.ground !== null) {
      labels.append(svgElement('rect', { class: 'label-ground', ...label.ground }));
    }
  }
  for (const label of drawing.labels) {
    const element = text(label);
    if (label.strong) element.setAttribute('class', 'mark-label');
    if (label.scale !== 1) {
      element.removeAttribute('x');
      element.removeAttribute('y');
      element.setAttribute(
        'transform',
        `translate(${String(label.x)} ${String(label.y)}) scale(${String(label.scale)})`,
      );
    }
    labels.append(element);
  }
  parts.push(labels);
  svg.replaceChildren(...parts);
}

const sheet = document.querySelector('.lab');
const title = document.querySelector<HTMLElement>('.lab-title');
const status = document.getElementById('lab-status');
const figure = document.querySelector('.lab-trace');
const caption = document.getElementById('trace-window');
const seed = document.getElementById('lab-seed');
const badge = document.getElementById('lab-verdict');
const finding = document.getElementById('finding');
const meta = document.getElementById('lab-meta');
const cut = document.getElementById('lab-cut') as HTMLButtonElement | null;
const transport = document.getElementById('lab-transport');
const back = document.getElementById('lab-back') as HTMLButtonElement | null;
const play = document.getElementById('lab-play') as HTMLButtonElement | null;
const step = document.getElementById('lab-step') as HTMLButtonElement | null;
const speed = document.getElementById('lab-speed') as HTMLSelectElement | null;
const slider = document.getElementById('lab-time') as HTMLInputElement | null;
const timeSaid = document.getElementById('lab-time-said');
const note = document.getElementById('lab-note');
const clusterBody = document.getElementById('lab-cluster-rows') as HTMLTableSectionElement | null;
const eventsBody = document.getElementById('lab-events-rows') as HTMLTableSectionElement | null;
const eventsNote = document.getElementById('lab-events-note');
const faultsList = document.getElementById('lab-faults-list');
const verdictList = document.getElementById('lab-verdict-list');
const bugSaid = document.getElementById('lab-bug-said');
const announce = document.getElementById('lab-announce');
const runRow = document.getElementById('lab-run');
const copy = document.getElementById('lab-copy') as HTMLButtonElement | null;
const copySaid = document.getElementById('lab-copy-said');
const linkLabel = document.getElementById('lab-link');
const linkField = document.getElementById('lab-link-field') as HTMLInputElement | null;
const newButton = document.getElementById('lab-new') as HTMLButtonElement | null;
const chaosButton = document.getElementById('lab-chaos') as HTMLButtonElement | null;
const bugChoice = document.getElementById('lab-bug-choice');
const bugSelect = document.getElementById('lab-bug-select') as HTMLSelectElement | null;
const bugMistake = document.getElementById('lab-bug-mistake');
const bugNumbers = document.getElementById('lab-bug-numbers');
const bugKnown = document.getElementById('lab-bug-known');
const toFailure = document.getElementById('lab-to-failure') as HTMLButtonElement | null;
const realBug = document.getElementById('lab-real-bug');
const report = document.getElementById('lab-report');
const injectPanel = document.getElementById('inject')?.closest('section') ?? null;
const hunt = findHuntPanel();
const faultForms = [...document.querySelectorAll<HTMLFormElement>('#lab-inject form[data-fault]')];
if (
  sheet !== null &&
  title !== null &&
  status !== null &&
  figure !== null &&
  caption !== null &&
  seed !== null &&
  badge !== null &&
  finding !== null &&
  meta !== null &&
  cut !== null &&
  transport !== null &&
  back !== null &&
  play !== null &&
  step !== null &&
  speed !== null &&
  slider !== null &&
  timeSaid !== null &&
  note !== null &&
  clusterBody !== null &&
  eventsBody !== null &&
  eventsNote !== null &&
  faultsList !== null &&
  verdictList !== null &&
  bugSaid !== null &&
  announce !== null &&
  runRow !== null &&
  copy !== null &&
  copySaid !== null &&
  linkLabel !== null &&
  linkField !== null &&
  newButton !== null &&
  chaosButton !== null &&
  bugChoice !== null &&
  bugSelect !== null &&
  bugMistake !== null &&
  bugNumbers !== null &&
  bugKnown !== null &&
  toFailure !== null &&
  realBug !== null &&
  report !== null &&
  injectPanel !== null &&
  hunt !== null
) {
  const stillStatus = status.textContent;
  const stillCaption = [...caption.childNodes];
  const stillSeed = seed.textContent;
  const stillBadge = badge.textContent;
  const stillBroken = badge.classList.contains('is-broken');
  // The recorded run's panels, put back on the still page: copies, since the live run's words are
  // written into the rows that are there.
  const stills = [clusterBody, eventsBody, eventsNote, faultsList, verdictList, bugSaid].map(
    (element) => ({
      element,
      children: [...element.childNodes].map((node) => node.cloneNode(true)),
    }),
  );
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const wide = matchMedia('(min-width: 80rem)');
  const lab = startLab(workerUrl);

  let run = '';
  let notice = '';
  // When the notice leaves the line: counted from the first line of the run that replaced the old
  // one.
  let noticeEnds: number | null = null;
  let state: State | null = null;
  let verdict: Verdict | null = null;
  // The first moment at which this timeline fails, in events, once the run has paused there; and the
  // verdict the page last showed.
  let failsAt: number | null = null;
  let shownVerdict: Verdict | null = null;
  let cluster: ClusterView | null = null;
  let plantedBug: PlantedBug | null = null;
  // The description of the run as it started, and how it was opened: null between two runs, and
  // 'changed' once a run known to fail, or one a hunt found, holds a fault the visitor put in. It is
  // another run from then on, whatever moment the visitor goes back to.
  let started: RunDescription | null = null;
  let opened: Extract<FromWorker, { kind: 'started' }>['opened'] | 'changed' | null = null;
  // The run reopened after a lost stretch of trace was a known run, or one a hunt found: it still
  // is.
  let keepAs: 'known' | 'hunt' | null = null;
  // The run aimed at a bug was asked for from the hunt's answer: the focus goes on to the way to its
  // failure once that is there.
  let onToFailure = false;
  // Every trace entry of this timeline the page has been sent, by index.
  let trace: TraceEvent[] = [];
  // The faults among them, kept as they come.
  let faults: PlacedFault[] = [];
  // How many times in a row part of the trace was lost; reset when a reopened run has replayed.
  let gaps = 0;
  let freshAfterGap = false;
  // The last verdict said in the live region, or null for none broken.
  let announced: string | null = null;
  let model = createPictureModel(SERVERS);
  // The moments of this timeline the page has heard of, for the slider.
  let moments = createMoments();
  // The moment the slider points at while the visitor holds it there, in events; null while the
  // page follows the worker's run.
  let shown: number | null = null;
  // The run's past changed (`kept`): the next state says from when.
  let changedThePast = false;
  // The controls work: the worker has said where its run stands since it started.
  let ready = false;
  // The page asked for its run again after losing part of its trace, or for a fresh run in place
  // of a damaged link, and waits for it to start.
  let reopening = false;
  // A link is being replayed to its moment: the controls wait until it is there.
  let replaying = false;
  // How many times the worker was restarted.
  let restarts = 0;
  // The live region says that a run was lost: what forgets that run, or starts the one in its place,
  // leaves it there.
  let lossSaid = false;
  // The loss it said last, and the timer that says it again.
  let lossWords = '';
  let lossLater: ReturnType<typeof setTimeout> | undefined;
  // Why no worker runs any more, once the page is the still page again for good.
  let stillFor: keyof typeof NOT_SHOWN | null = null;
  // A line for the note that outlives the start of the next run: why a link was not opened.
  let carried = '';
  // Where the engine's answer to the last fault sent from a form is said: beside that form.
  let askedFrom: HTMLElement | null = null;

  // The run was asked to play and nothing has asked it to stop since. While the tab is hidden it
  // rests, and this is the speed it goes on at.
  let goes = false;
  let resting: Speed | null = null;
  // The last thing asked for was a fault: what became of it is said in the note or beside its form.
  let faultAsked = false;
  // It was "Cut off the leader", and the next state says whom it cut off; and what the note says
  // then.
  let cutAsked = false;
  let cutSaid = '';
  // Whether reduced motion was asked for when the page last looked, or last asked the run to play.
  let wasReduced = reduced.matches;
  // A control that had the keyboard's focus when it had to wait: it gets it back when it works.
  let heldFocus: HTMLElement | null = null;

  // The live pictures, made when the run first speaks.
  let live: { canvas: HTMLCanvasElement; strip: SVGSVGElement; look: Look } | null = null;
  // The largest drawing of this run in this form, so that the canvas keeps its size when a
  // client's row comes and goes. At first it is as large as the still picture it takes over from.
  let room = { width: 0, height: 0 };
  let changed = false;
  let stripChanged = false;
  let stripAt = -Infinity;
  let frame: number | null = null;
  let stripLater: ReturnType<typeof setTimeout> | null = null;

  const form = (): Form => (wide.matches ? 'wide' : 'tall');
  const stillRoom = (): typeof room => {
    const still = figure.querySelector<SVGSVGElement>(`svg.lab-still.trace-picture--${form()}`);
    const { width = 0, height = 0 } = still?.viewBox.baseVal ?? {};
    return { width, height };
  };
  const isLive = (): boolean => figure.classList.contains('is-live');

  /** The moment the page shows: the worker's, or the one the slider holds. */
  const moment = (): Moment | null => {
    if (state === null) return null;
    if (shown === null) return { events: state.events, now: state.now, traced: state.traced };
    const at = moments.at(shown);
    if (at.about !== true) return at;
    // Worked out: the time is that of the trace's entry there, so that the picture, which goes by
    // time, and the rows, which go by place, end at the same event.
    const traced = Math.min(at.traced, trace.length);
    return { ...at, traced, now: trace[traced - 1]?.at ?? at.now };
  };

  /**
   * The verdict of the moment the page shows. Back before the failure it is known to be another
   * before the worker is there and says so: nothing was broken yet.
   */
  const verdictHere = (): Verdict | null =>
    failsAt !== null && verdictSaid(verdict).failed && (moment()?.events ?? failsAt) < failsAt
      ? HELD
      : verdict;

  const where = (): Where | null =>
    state === null
      ? null
      : {
          playing: state.playing,
          speed: speed.value as Speed,
          events: state.events,
          shown: shown ?? state.events,
          furthest: Math.max(moments.furthest(), state.events),
          finished: state.ending !== null,
        };

  /** Sends the worker a message of the page's own or the visitor's, and notes whether the run goes on. */
  const send = (message: ToWorker): void => {
    if (message.kind === 'play') {
      goes = true;
      // Asked for with the setting as it is now: only a change from here on pauses it.
      wasReduced = reduced.matches;
    } else if (!KEEPS_GOING.has(message.kind)) goes = false;
    resting = null;
    cutAsked = message.kind === 'cut-off-the-leader';
    faultAsked = message.kind === 'inject' || cutAsked;
    lab.send(message);
  };

  /** Rests a run that plays while nobody sees it. */
  const rest = (): void => {
    if (!document.hidden || !goes || resting !== null || state?.playing !== true) return;
    resting = state.speed;
    lab.send({ kind: 'pause' });
  };

  /**
   * Reduced motion was switched on while the run goes, or rests in a hidden tab: it pauses, as if
   * the visitor had. The browser does not always say that the setting changed, so the page also
   * looks for itself at every state.
   */
  const heedReduced = (): void => {
    const turnedOn = reduced.matches && !wasReduced;
    wasReduced = reduced.matches;
    if (turnedOn && goes) send({ kind: 'pause' });
  };

  /** Not to be used now: turned off, by itself or with its form, or not shown. */
  const isHidden = (control: Element): boolean => control.closest('[hidden]') !== null;
  const isOff = (control: Element): boolean => control.matches(':disabled') || isHidden(control);

  /** The focus goes to the name of the panel this control is in, or of the page. */
  const focusHeading = (control: Element): void => {
    const name = control.closest('.panel')?.querySelector('h2') ?? title;
    const heading = isHidden(name) ? title : name;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  };

  /**
   * Focuses a control that may be far from what the visitor pressed, and brings it into sight: the
   * page glides there, so that the visitor sees where it goes, or goes at once where less motion is
   * asked for. Said here and not in the stylesheet, which would slow the keyboard's own moves too.
   */
  const goTo = (control: HTMLElement): void => {
    control.focus({ preventScroll: true });
    const { top, bottom } = control.getBoundingClientRect();
    if (top >= 0 && bottom <= innerHeight) return;
    control.scrollIntoView({ block: 'center', behavior: reduced.matches ? 'auto' : 'smooth' });
  };

  /**
   * The focus of a transport button that has nothing left to do goes to Play, or at the run's end
   * to Back.
   */
  const handOn = (): void => {
    if (!play.disabled) goTo(play);
    else if (!back.disabled) goTo(back);
    else focusHeading(play);
  };

  /** This control has to wait, and has the focus: it is given back once the control works again. */
  const hold = (control: HTMLElement): void => {
    // The field with the link goes with its run; the button that showed it stays.
    heldFocus = control === linkField ? copy : control;
    control.blur();
  };

  /** Every control is about to wait: whichever has the focus is remembered. */
  const holdFocus = (): void => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.matches(CONTROLS)) hold(focused);
  };

  /** Gives the focus back, unless the visitor has taken it elsewhere since. */
  const giveBack = (): void => {
    const control = heldFocus;
    heldFocus = null;
    const focused = document.activeElement;
    if (control === null || (focused !== null && focused !== document.body)) return;
    if (!isOff(control)) control.focus({ preventScroll: true });
    else if (isHidden(control)) focusHeading(control);
    else handOn();
  };

  /** The buttons, the slider and its label, as the run and the page stand. */
  const showControls = (): void => {
    const here = where();
    const at = moment();
    const focused = document.activeElement;
    const playing = state?.playing ?? false;
    // Its name says what it will do, so it carries no pressed state; it looks pressed in.
    play.textContent = playing ? 'Pause' : 'Play';
    play.classList.toggle('is-playing', playing);
    const working = ready && !replaying && !hunt.working();
    const on = here === null || !working ? null : enabled(here);
    back.disabled = on?.back !== true;
    play.disabled = on?.play !== true;
    step.disabled = on?.step !== true;
    cut.disabled = !working;
    slider.disabled = !working;
    speed.disabled = !working;
    // The run does not move while a hunt is under way: its link can still be copied.
    copy.disabled = !ready || replaying;
    // Starting another run or a hunt works at any time but while a link replays or a hunt is under
    // way: these are not turned off between runs, so that the keyboard's focus stays where the
    // visitor left it.
    newButton.disabled = replaying || hunt.working();
    chaosButton.disabled = replaying || hunt.working() || started === null;
    bugSelect.disabled = replaying || hunt.working();
    hunt.start.disabled = replaying;
    toFailure.disabled = !working;
    hunt.toFailure.disabled = !working;
    for (const form of faultForms) {
      const fields = form.querySelector('fieldset');
      if (fields !== null) fields.disabled = !working;
    }
    // A control turned off under the keyboard's focus would drop it.
    if (focused instanceof HTMLElement && isOff(focused)) {
      if (working) handOn();
      else hold(focused);
    }
    if (working) giveBack();
    // The speed shown follows the run's, but never under the visitor's hand.
    if (
      state?.playing === true &&
      document.activeElement !== speed &&
      speed.value !== state.speed
    ) {
      speed.value = state.speed;
    }
    if (here !== null && at !== null) {
      slider.max = String(here.furthest);
      if (shown === null) slider.value = String(state?.events ?? 0);
      const time = `${hundredths(at.now)} s`;
      timeSaid.textContent = time;
      // The time only when the page knows the time of the slider's own moment exactly.
      const after = `after ${here.shown.toLocaleString('en')} of ${here.furthest.toLocaleString('en')} events`;
      slider.setAttribute('aria-valuetext', at.about === true ? after : `${time}, ${after}`);
    }
  };

  /**
   * Says in the note what the visitor's action led to: it is announced, and `silently` only what is
   * announced elsewhere at that moment. The note is not on the page until the run is; what is said
   * before then is announced in the region that is.
   */
  const say = (words: string, silently = false): void => {
    note.setAttribute('aria-live', silently ? 'off' : 'polite');
    note.textContent = words;
    if (words !== '' && !silently && transport.hidden) announce.textContent = words;
  };

  /**
   * Announces that the visitor's run, or the one in the address, was lost and what came of it. The
   * same loss again is the same words, and a region that already holds them would not be heard to
   * say them: it is empty for a moment first.
   */
  const announceLoss = (words: string): void => {
    clearTimeout(lossLater);
    const again = lossWords === words;
    lossWords = words;
    lossSaid = true;
    announce.textContent = again ? '' : words;
    if (!again) return;
    lossLater = setTimeout(() => {
      // Unless something newer was said meanwhile.
      if (announce.textContent === '') announce.textContent = words;
    }, EMPTY_FOR);
  };

  /** Empties the live region, and drops a loss that waits to be said. */
  const hush = (): void => {
    clearTimeout(lossLater);
    lossWords = '';
    announce.textContent = '';
  };

  /**
   * After a press of "Cut off the leader": who was cut off, once, from the run's link, which holds
   * the fault a microsecond after the moment it was asked for; "" while the answer has not come.
   */
  const whoWasCut = ({ link, now }: State): string => {
    if (!cutAsked) return '';
    const decoded = decodeRunLink(link);
    const fault = decoded.ok
      ? decoded.link.description.interventions.findLast(
          (each) => each.at === now + 1 && each.fault.kind === 'isolate',
        )?.fault
      : undefined;
    if (fault?.kind !== 'isolate') return '';
    cutAsked = false;
    return `${called(fault.node)} is cut off.`;
  };

  const seekLater = createSeekLater((events) => {
    send({ kind: 'seek', events });
  });

  /** Sends what a control asks for, at the moment the page shows. */
  const act = (control: Control): void => {
    const here = where();
    if (here === null || !ready || replaying || hunt.working()) return;
    const messages = messagesFor(control, here);
    if (messages.length === 0) return;
    seekLater.drop();
    say('');
    for (const message of messages) {
      // The slider shows at once where the worker is sent; the worker's answer then confirms it.
      if (message.kind === 'seek') shown = message.events;
      send(message);
    }
    changed = true;
    stripChanged = true;
    showControls();
    ask();
  };

  /**
   * Shows Run to the failure in the panel that loaded a run known to fail, until it has failed:
   * the planted bug's, or the hunt's when a hunt found it. Neither shows while no run is there.
   * Hidden under the keyboard's focus, it hands it to Play once the run has failed; between runs the
   * focus is held.
   */
  const showToFailure = (run = true): void => {
    const { failed } = verdictSaid(verdictHere());
    for (const [button, shown] of [
      [toFailure, run && opened === 'known' && !failed],
      [hunt.toFailure, run && opened === 'hunt' && !failed && !hunt.working()],
    ] as const) {
      if (!shown && document.activeElement === button) {
        if (run) handOn();
        else hold(button);
      }
      button.hidden = !shown;
    }
  };

  /** The verdict beside the run's name: in words, and in the red with a word when it failed. */
  const showVerdict = (): void => {
    if (!isLive()) return;
    const verdict = verdictHere();
    shownVerdict = verdict;
    const said = verdictSaid(verdict);
    badge.textContent = said.badge;
    badge.classList.toggle('is-broken', said.failed);
    fillVerdict(verdictList, verdictRows(verdict));
    // A failure with no planted bug is the database's own: it is reported with the run attached.
    const address =
      state === null
        ? null
        : reportAddress(verdict, plantedBug, runAddress(location.href, state.link));
    realBug.hidden = address === null;
    if (address === null) {
      report.removeAttribute('href');
    } else {
      report.setAttribute('href', address);
    }
    // The known run has failed: there is nothing left to run to.
    showToFailure();
  };

  /**
   * Says the verdict in the live region when it changes, and only then. That no rule is broken any
   * more goes unsaid when a fault was asked for, whose own answer is announced: one press speaks
   * once.
   */
  const announceVerdict = (): void => {
    if (verdict === null) return;
    const { said } = verdictSaid(verdict);
    if (said === announced) return;
    announce.textContent = said ?? (faultAsked ? '' : 'No rule is broken at this moment.');
    announced = said;
  };

  /** The faults and the events up to the moment the page shows, and the verdict there. */
  const showPanels = (): void => {
    const at = moment();
    if (!isLive() || at === null) return;
    const events = eventRows(trace, at.traced);
    fillEvents(eventsBody, events);
    eventsNote.textContent =
      events.length === 0
        ? `None yet at ${hundredths(at.now)} s`
        : `The last ${String(events.length)} up to ${hundredths(at.now)} s`;
    // A fault asked for while the run rests is in the run's link before it is in its trace.
    const decoded =
      state !== null && !state.playing && shown === null ? decodeRunLink(state.link) : null;
    const due = decoded?.ok === true ? dueRows(decoded.link.description.interventions, at.now) : [];
    fillFaults(faultsList, [...rowsUpTo(faults, at.traced), ...due]);
    if (verdictHere() !== shownVerdict) showVerdict();
  };

  const showCluster = (): void => {
    if (!isLive()) return;
    if (cluster === null) {
      fillWaiting(clusterBody);
    } else {
      fillCluster(clusterBody, cluster);
    }
  };

  /**
   * The chaos switch's state: pressed for assistive technology, and in a visible word, "on" or
   * "off", so that it never rests on the paper's tone alone. The word is not part of its name.
   */
  const chaosSaid = chaosButton.querySelector('.lab-toggle-state');
  const showChaos = (on: boolean): void => {
    chaosButton.setAttribute('aria-pressed', String(on));
    if (chaosSaid !== null) chaosSaid.textContent = on ? 'on' : 'off';
  };

  const showBug = (): void => {
    if (!isLive()) return;
    bugSaid.textContent =
      plantedBug === null
        ? 'None is switched on in this run.'
        : `This run has the planted bug “${capital(plantedBug.replaceAll('-', ' '))}” switched on.`;
    bugMistake.textContent = plantedBug === null ? '' : PLANTED_BUG_MISTAKES[plantedBug];
    bugMistake.hidden = plantedBug === null;
    bugNumbers.hidden = plantedBug === null;
    bugKnown.hidden = opened !== 'known';
    showToFailure();
    bugChoice.hidden = false;
    // The choice shows the run's own bug, whoever chose it: a link, a restart or the visitor.
    bugSelect.value = plantedBug ?? '';
    showChaos(started !== null && hasChaos(started.chaos));
  };

  /**
   * The status line, once the page is live and a state and its cluster are in (a state comes just
   * before its cluster). The restart is said at the head of the line of the run that replaced it,
   * for a few seconds, and then not again.
   */
  const writeLine = (): void => {
    if (!isLive() || state === null || cluster === null || run === '') return;
    const now = performance.now();
    if (notice !== '') {
      noticeEnds ??= now + NOTICE_FOR;
      if (now > noticeEnds) {
        notice = '';
        noticeEnds = null;
      }
    }
    status.textContent = replaying
      ? `${notice}Replaying the link: ${state.events.toLocaleString('en')} ${state.events === 1 ? 'event' : 'events'}.`
      : `${notice}${line(run, state, cluster, reduced.matches)}`;
  };

  /** The page is the live run's: its heading and verdict, and the controls. */
  const showLive = (): void => {
    seed.textContent = run;
    finding.hidden = true;
    meta.hidden = true;
    runRow.hidden = false;
    injectPanel.hidden = false;
    hunt.panel.hidden = false;
    transport.hidden = false;
    cut.hidden = false;
    showVerdict();
    showControls();
    showPanels();
    showCluster();
    showBug();
    writeLine();
  };

  const paint = (now: number): void => {
    frame = null;
    const at = moment();
    // The still page gives way in one frame: to the picture and to the rows beside it, whose
    // cluster comes right after the first state.
    if (live === null || state === null || at === null || (!isLive() && cluster === null)) return;
    // At rest the picture is for reading: no wider than at 1/20 speed, so that a run paused after
    // playing as fast as it goes (at its failure, say) shows the stretch just before it, close up.
    const looking = state.playing || state.speed === 'fiftieth' ? state.speed : 'twentieth';
    const { from, to } = windowFor({ now: at.now, speed: looking });
    // A window that starts after the newest event shows nothing the page knows: the last
    // drawing stays.
    if (model.events() > 0 && model.indexAt(from) >= model.events()) return;
    if (changed) {
      changed = false;
      // The picture ends at the moment shown: in the run's past, the page holds the later part
      // too, which has not happened yet at that moment. The frame keeps the window's width.
      const picture = model.window(from, Math.max(from, at.now) as Micros, false);
      const drawing = geometry(
        { ...picture, to },
        {
          form: form(),
          length: form() === 'wide' ? 780 : 640,
        },
      );
      room = {
        width: Math.max(room.width, drawing.width),
        height: Math.max(room.height, drawing.height),
      };
      drawOn(live.canvas, { ...drawing, ...room }, live.look);
      // Said with the detail it names, so that the two never show different stretches.
      caption.textContent = `Above, the run so far. Below, ${hundredths(from)}–${hundredths(to)} s in detail, marked on the run above.`;
      showPanels();
      // The still page gives way only to a drawn picture. Hidden until then, the canvas had no
      // width on the page to draw for, so it is drawn once more at the width it now has.
      if (!isLive()) {
        figure.classList.add('is-live');
        showLive();
        changed = true;
        ask();
      }
    }
    if (stripChanged) {
      const wait = stripAt + STRIP_EVERY - now;
      if (wait > 0) {
        stripLater ??= setTimeout(() => {
          stripLater = null;
          ask();
        }, wait);
        return;
      }
      stripChanged = false;
      stripAt = now;
      const furthest = moments.at(moments.furthest()).now;
      const end = Math.max(furthest, state.now, to, SECOND) as Micros;
      const drawing = geometry(model.window(0 as Micros, end, false, 'lanes'), {
        form: 'strip',
        length: form() === 'wide' ? 780 : 300,
        marked: { from, to },
      });
      drawStrip(
        live.strip,
        drawing,
        `The whole of run ${run} so far, from 0 s to ${hundredths(end)} s`,
      );
    }
  };

  /** Asks for a frame if there is something to draw and the tab is seen. */
  const ask = (): void => {
    if (frame === null && live !== null && (changed || stripChanged) && !document.hidden) {
      frame = requestAnimationFrame(paint);
    }
  };

  /** The live pictures' classes, for the form the screen's width asks for. */
  const shape = (): void => {
    if (live === null) return;
    const tall = form() === 'tall';
    live.canvas.setAttribute(
      'class',
      `lab-live trace-picture ${tall ? 'trace-picture--tall' : 'trace-picture--wide'}`,
    );
    live.strip.setAttribute(
      'class',
      `lab-live trace-picture trace-picture--strip ${tall ? 'lab-strip--narrow' : 'lab-strip--wide'}`,
    );
    room = stillRoom();
    changed = true;
    stripChanged = true;
    ask();
  };

  const goLive = (): void => {
    if (live !== null) return;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-ui', '');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `The trace of run ${run} as it runs`);
    canvas.setAttribute('aria-describedby', 'lab-status');
    const strip = document.createElementNS(SVG, 'svg');
    strip.setAttribute('data-ui', '');
    strip.setAttribute('role', 'img');
    strip.setAttribute('aria-labelledby', 'lab-live-strip-title');
    strip.setAttribute('aria-describedby', 'trace-window');
    figure.prepend(strip);
    figure.append(canvas);
    live = { canvas, strip, look: readLook(figure) };
    shape();
  };

  /**
   * With a run in the address, that this is not it, and why; without one, what happened, or, where
   * no worker would start, the still page's own sentence, which says what the live Lab needs.
   */
  const sayStill = (why: keyof typeof NOT_SHOWN): void => {
    const recorded = 'This is a recorded run, held still.';
    if (linkIn(location.hash) !== null) {
      status.textContent = `The run in this link cannot be shown here: ${NOT_SHOWN[why]}. ${recorded}`;
    } else if (why === 'not-started') {
      status.textContent = stillStatus;
    } else {
      status.textContent = `${capital(NOT_SHOWN[why])}. ${recorded}`;
    }
  };

  /** Back to the still page, for good: no worker runs any more. */
  const goStill = (why: keyof typeof NOT_SHOWN): void => {
    // A page that never showed a run, and was asked for none, is what it was: nothing to announce.
    const lost = isLive() || linkIn(location.hash) !== null;
    stillFor = why;
    const focused = heldFocus ?? document.activeElement;
    heldFocus = null;
    if (frame !== null) cancelAnimationFrame(frame);
    if (stripLater !== null) clearTimeout(stripLater);
    seekLater.drop();
    frame = null;
    stripLater = null;
    ready = false;
    live?.canvas.remove();
    live?.strip.remove();
    figure.querySelector('.lab-sample')?.remove();
    live = null;
    figure.classList.remove('is-live');
    sheet.classList.add('is-still');
    caption.replaceChildren(...stillCaption);
    sayStill(why);
    seed.textContent = stillSeed;
    badge.textContent = stillBadge;
    badge.classList.toggle('is-broken', stillBroken);
    finding.hidden = false;
    meta.hidden = false;
    for (const still of stills) still.element.replaceChildren(...still.children);
    hush();
    if (lost) announceLoss(status.textContent.trim());
    transport.hidden = true;
    runRow.hidden = true;
    injectPanel.hidden = true;
    hunt.reset();
    hunt.panel.hidden = true;
    bugChoice.hidden = true;
    bugMistake.hidden = true;
    bugNumbers.hidden = true;
    bugKnown.hidden = true;
    toFailure.hidden = true;
    realBug.hidden = true;
    cut.hidden = true;
    say('');
    if (focused?.matches(CONTROLS) === true) focusHeading(focused);
  };

  /** Forgets the run the page holds: a new one begins, and fills the cleared pictures again. */
  const forget = (): void => {
    model = createPictureModel(SERVERS);
    moments = createMoments();
    state = null;
    verdict = null;
    failsAt = null;
    cluster = null;
    trace = [];
    faults = [];
    opened = null;
    resting = null;
    replaying = false;
    announced = null;
    if (!lossSaid) hush();
    shown = null;
    changedThePast = false;
    ready = false;
    seekLater.drop();
    room = stillRoom();
    changed = false;
    stripChanged = false;
    if (live !== null) {
      live.canvas.getContext('2d')?.clearRect(0, 0, live.canvas.width, live.canvas.height);
      live.strip.replaceChildren();
    }
    // Nothing of the run that was is said beside the picture of the next: until it speaks, the
    // heading names no run and the panels wait for it.
    if (isLive()) {
      seed.textContent = '—';
      eventsNote.textContent = '';
      for (const waiting of [clusterBody, eventsBody, faultsList]) fillWaiting(waiting);
      bugSaid.textContent = 'Waiting for the run';
      bugMistake.hidden = true;
      bugNumbers.hidden = true;
      bugKnown.hidden = true;
      showToFailure(false);
      realBug.hidden = true;
      timeSaid.textContent = '0.00 s';
      caption.textContent = 'Waiting for the run';
      live?.canvas.setAttribute('aria-label', 'The trace of the next run, once it starts');
      showVerdict();
    }
    copySaid.textContent = '';
    linkLabel.hidden = true;
    linkField.value = '';
    // The engine's answers beside the forms were about the run that was.
    for (const form of faultForms) {
      const line = form.querySelector('.lab-refused');
      if (line !== null) line.textContent = '';
    }
    askedFrom = null;
    showControls();
  };

  /**
   * A run known to fail, or one a hunt found, that holds a fault more than it began with is the
   * visitor's own: nothing is known of how it ends, and nothing on the page says so any longer.
   */
  const noteChange = (link: string): void => {
    if ((opened !== 'known' && opened !== 'hunt') || started === null) return;
    const decoded = decodeRunLink(link);
    if (!decoded.ok) return;
    if (decoded.link.description.interventions.length <= started.interventions.length) return;
    opened = 'changed';
    onToFailure = false;
    hunt.runChanged();
    showBug();
  };

  /**
   * What the page asks for at its start, and again after a restart: the run in the address, or a
   * fresh one.
   */
  const begin = (): void => {
    const link = linkIn(location.hash);
    if (link === null) {
      send({ kind: 'start', description: fresh() });
      if (!reduced.matches) send({ kind: 'play', speed: 'twentieth' });
    } else {
      send({ kind: 'open', link });
    }
  };

  /**
   * Entries of the trace were lost: the page cannot draw on with a hole in it. It forgets the
   * trace and opens the run again from its own link, which replays it and sends the whole trace;
   * what the worker sends before that run starts belongs to the run with the hole.
   */
  const reopen = (): void => {
    gaps += 1;
    if (gaps > 1) {
      // Lost again before the run could be replayed: the page stops trying and is still again.
      lab.stop();
      goStill('trace-lost');
      return;
    }
    const link = state?.link ?? null;
    reopening = true;
    // A known run, or one a hunt found, comes back from its link: it still fails as it was said to.
    keepAs = link !== null && (opened === 'known' || opened === 'hunt') ? opened : null;
    if (keepAs !== 'hunt' || hunt.working()) hunt.reset();
    const said = link === null ? REFRESHED : REOPENED;
    // A fresh run in its place has no replay to wait for: its first state is the run back whole.
    freshAfterGap = link === null;
    notice = `${said} `;
    noticeEnds = null;
    lossSaid = true;
    forget();
    if (isLive()) status.textContent = said;
    announceLoss(said);
    if (link === null) {
      begin();
    } else {
      send({ kind: 'open', link });
    }
  };

  lab.onMessage((message) => {
    if (reopening && message.kind !== 'started') return;
    reopening = false;
    switch (message.kind) {
      case 'started':
        if (message.opened === 'link-damaged') {
          // The worker opened a stand-in run: a fresh one takes its place, and the address no
          // longer holds the link that could not be read. Nothing of the link reaches the page.
          carried = `This link could not be read (${message.reason ?? 'no reason given'}). Here is a fresh run instead.`;
          history.replaceState(null, '', `${location.pathname}${location.search}`);
          hunt.reset();
          forget();
          speed.value = 'twentieth';
          send({ kind: 'start', description: fresh() });
          if (!reduced.matches) send({ kind: 'play', speed: 'twentieth' });
          reopening = true;
          break;
        }
        // What the panel says of a hunt goes with its run. A hunt under way is not about this run:
        // it found it and ends next, or was asked for just after it. Whatever ends a hunt from the
        // page's side (a link in the address, a restart) has put the panel back already.
        if ((keepAs ?? message.opened) !== 'hunt' && !hunt.working()) hunt.reset();
        // A run starts at the default speed, whatever the last one ran at.
        if (message.opened === 'hunt') speed.value = 'twentieth';
        // Another run than the address's: the address no longer names it, so that a reload, a
        // restart or a shared address bar does not bring back the old run.
        if (message.opened !== 'link' && linkIn(location.hash) !== null) {
          history.replaceState(null, '', `${location.pathname}${location.search}`);
        }
        forget();
        run = seedText(message.description.seed);
        plantedBug = message.description.plantedBug;
        started = message.description;
        opened = keepAs !== null && message.opened === 'link' ? keepAs : message.opened;
        keepAs = null;
        if (opened !== 'known') onToFailure = false;
        replaying = message.opened === 'link';
        showBug();
        say(carried);
        carried = '';
        live?.canvas.setAttribute('aria-label', `The trace of run ${run} as it runs`);
        if (isLive()) seed.textContent = run;
        showVerdict();
        // The next run's start clears the live region as ever.
        lossSaid = false;
        break;
      case 'trace-batch': {
        // A batch may repeat entries the page holds: only what is past its end is new.
        const place = placeBatch(model.events(), message.first, message.events.length);
        if (place.kind === 'new') {
          const added = message.events.slice(place.skip);
          faults.push(...faultsAmong(added, trace.length));
          model.add(added);
          trace.push(...added);
          // "n4 is cut off." is true until everything is healed, which chaos does by itself.
          const healed = added.some(
            (event) => event.kind === 'fault' && event.fault.kind === 'heal-all' && event.applied,
          );
          if (healed && cutSaid !== '' && note.textContent.startsWith(cutSaid)) say('');
          changed = true;
          stripChanged = true;
        } else if (place.kind === 'gap') {
          reopen();
        }
        break;
      }
      case 'kept':
        model.keep(message.events);
        trace.length = Math.min(trace.length, message.events);
        faults = faults.filter((fault) => fault.place < message.events);
        changedThePast = true;
        changed = true;
        stripChanged = true;
        break;
      case 'state': {
        const cut = whoWasCut(message);
        if (cut !== '') cutSaid = cut;
        if (changedThePast) {
          // The later part of the run was dropped: the slider reaches no further than here.
          changedThePast = false;
          moments.forgetAfter(message.events);
          if (failsAt !== null && message.events < failsAt) {
            // The failure went with it.
            failsAt = null;
            verdict = HELD;
          }
          const from = `The run continues from ${hundredths(message.now)} s on a new timeline.`;
          say(cut === '' ? from : `${cut} ${from}`);
        } else if (cut !== '') {
          say(cut);
        }
        moments.remember({ events: message.events, now: message.now, traced: message.traced });
        if (freshAfterGap) {
          freshAfterGap = false;
          gaps = 0;
        }
        if (message.pausedBy === 'failure' && state?.pausedBy !== 'failure') {
          // The verdict, which comes with it, is what is announced.
          say('Paused: the run has just failed.', true);
          failsAt = message.events;
          if (opened === 'hunt') hunt.stoppedAt(message.now);
        }
        state = message;
        heedReduced();
        // The worker is where the slider was let go: the page follows the run again.
        if (shown === message.events && !seekLater.pending()) shown = null;
        ready = true;
        changed = true;
        stripChanged = true;
        goLive();
        noteChange(message.link);
        rest();
        if (onToFailure && opened === 'known') {
          onToFailure = false;
          // From the button that asked for this run to the way to its failure.
          if (heldFocus === null || heldFocus === hunt.aimed) heldFocus = toFailure;
        }
        showControls();
        break;
      }
      case 'cluster':
        cluster = message.cluster;
        showCluster();
        writeLine();
        break;
      case 'replayed':
        // The reopened run came back whole.
        gaps = 0;
        replaying = false;
        if (!message.matches) say(ANOTHER_VERSION);
        showControls();
        break;
      case 'verdict':
        // A replay that was cancelled ends with its verdict and no `replayed`.
        if (replaying) {
          replaying = false;
          showControls();
        }
        verdict = message.verdict;
        showVerdict();
        announceVerdict();
        break;
      case 'refused':
        if (message.what === 'seek') shown = null;
        if (message.what === 'fault' && askedFrom !== null) {
          askedFrom.textContent = `${sentence(message.reason)}.`;
        } else {
          say(`${sentence(message.reason)}.`);
        }
        askedFrom = null;
        showControls();
        break;
      case 'hunt-progress':
        hunt.progress(message);
        break;
      case 'hunt-done':
        if (!hunt.working()) break;
        // The visitor asked for this and may be anywhere on the page when it comes: it is said in
        // the live region too, once.
        announce.textContent = hunt.end(message, {
          messages: started?.chaos.messages === true,
          knownLoaded: opened === 'known' ? plantedBug : null,
          foundLoaded: opened === 'hunt',
        });
        showToFailure();
        showControls();
        break;
      default:
        break;
    }
    ask();
  });
  lab.onRestart((why) => {
    // The old run is gone: the notice stands alone on the line, the controls wait for the new
    // run's first state, and the canvas is named again when the new run starts.
    restarts += 1;
    const opens = afterRestart(restarts, linkIn(location.hash));
    const said = opens === 'instead' ? INSTEAD[why] : RESTARTED[why];
    notice = `${said} `;
    noticeEnds = null;
    run = '';
    // The link's replay will hold the panel's buttons.
    if (opens === 'link') holdFocus();
    hunt.reset();
    lossSaid = true;
    forget();
    say('');
    if (isLive()) status.textContent = said;
    announceLoss(said);
    if (opens === 'instead') {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }
    begin();
  });

  /** Starts a run the page describes: it plays at once, unless reduced motion is asked for. */
  const startRun = (description: RunDescription, said: string): void => {
    seekLater.drop();
    carried = said;
    say('');
    // A run starts at the default speed, whatever the last one ran at, and the select says so.
    speed.value = 'twentieth';
    send({ kind: 'start', description });
    if (!reduced.matches) send({ kind: 'play', speed: 'twentieth' });
  };

  newButton.addEventListener('click', () => {
    if (replaying || hunt.working()) return;
    startRun(newRun(plantedBug, started !== null && hasChaos(started.chaos), randomLow()), '');
  });
  chaosButton.addEventListener('click', () => {
    if (replaying || hunt.working() || started === null) return;
    const switched = chaosSwitched(started);
    // The faults the run had: its own planned ones, and the visitor's, which are in its link.
    const decoded = state === null ? null : decodeRunLink(state.link);
    const had =
      started.interventions.length > 0 ||
      (decoded?.ok === true && decoded.link.description.interventions.length > 0);
    // Pressed at once: the run that answers says the same.
    showChaos(hasChaos(switched.chaos));
    startRun(
      switched,
      `Chaos is ${hasChaos(switched.chaos) ? 'on' : 'off'}: the same seed starts again from the beginning${had ? ', without the faults it had' : ''}.`,
    );
  });
  /** Loads the run known to fail with this bug, paused at its start. */
  const loadKnown = (bug: PlantedBug): void => {
    seekLater.drop();
    carried = '';
    say('');
    speed.value = 'twentieth';
    send({ kind: 'known', plantedBug: bug });
  };

  bugSelect.addEventListener('change', () => {
    if (replaying || hunt.working()) return;
    const bug = PLANTED_BUGS.find((name) => name === bugSelect.value);
    if (bug === undefined) {
      startRun(newRun(null, started !== null && hasChaos(started.chaos), randomLow()), '');
      return;
    }
    loadKnown(bug);
  });
  hunt.aimed.addEventListener('click', () => {
    // The select shows the bug of the hunt that ended: another choice starts another run, and the
    // answer with this button goes.
    const bug = PLANTED_BUGS.find((name) => name === bugSelect.value);
    if (bug === undefined || replaying || hunt.working() || onToFailure) return;
    onToFailure = true;
    loadKnown(bug);
  });
  for (const button of [toFailure, hunt.toFailure]) {
    button.addEventListener('click', () => {
      act('to-the-failure');
    });
  }
  hunt.start.addEventListener('click', () => {
    if (replaying || hunt.working()) return;
    // The slider has not rested: the run goes where it points before the hunt holds it there.
    if (seekLater.pending() && shown !== null) send({ kind: 'seek', events: shown });
    seekLater.drop();
    say('');
    hush();
    // The bug the select shows: the run just asked for with it may not have started yet.
    const bug = PLANTED_BUGS.find((name) => name === bugSelect.value) ?? null;
    const message = huntMessage(bug, randomLow());
    hunt.begin({ from: message.from, bug });
    send(message);
    showControls();
  });
  hunt.cancel.addEventListener('click', () => {
    send({ kind: 'cancel' });
  });

  copy.addEventListener('click', () => {
    if (state === null || !ready || replaying) return;
    const address = runAddress(location.href, state.link);
    // The address bar follows the run when its link is copied, and only then.
    history.replaceState(null, '', `#r=${state.link}`);
    // A new link in the address: no restart so far has been about it.
    restarts = 0;
    linkLabel.hidden = true;
    copySaid.textContent = '';
    const showField = (): void => {
      // Where the clipboard is refused, the link is in a field to copy by hand, selected.
      linkField.value = address;
      linkLabel.hidden = false;
      copySaid.textContent = NOT_COPIED;
      linkField.focus();
      linkField.select();
    };
    try {
      navigator.clipboard.writeText(address).then(() => {
        copySaid.textContent = COPIED;
      }, showField);
    } catch {
      showField();
    }
  });
  // No worker runs any more: the page is the still page again, with its own pictures and sentence.
  lab.onGaveUp(goStill);

  play.addEventListener('click', () => {
    act('play');
  });
  step.addEventListener('click', () => {
    act('step');
  });
  back.addEventListener('click', () => {
    act('back');
  });
  cut.addEventListener('click', () => {
    askedFrom = null;
    act('cut');
  });
  for (const form of faultForms) {
    const said = form.querySelector<HTMLElement>('.lab-refused');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const here = where();
      if (here === null || !ready || replaying || hunt.working() || said === null) return;
      const data = new FormData(form);
      const text = (key: string): string | undefined => {
        const value = data.get(key);
        return typeof value === 'string' ? value : undefined;
      };
      const fields: FaultFields = {
        a: text('a'),
        b: text('b'),
        node: text('node'),
        side: data.getAll('side').filter((value) => typeof value === 'string'),
        amount: text('amount'),
      };
      const asked = faultFromForm((form.dataset.fault ?? '') as Fault['kind'], fields);
      for (const other of faultForms) {
        const line = other.querySelector('.lab-refused');
        if (line !== null) line.textContent = '';
      }
      if (!asked.ok) {
        said.textContent = `${capital(asked.reason)}.`;
        return;
      }
      seekLater.drop();
      say('');
      askedFrom = said;
      const message = injectMessage(asked.fault, here);
      // The slider shows at once the moment the fault is asked for.
      if (message.kind === 'inject' && message.atEvents !== null) shown = message.atEvents;
      send(message);
      changed = true;
      stripChanged = true;
      showControls();
      ask();
    });
  }
  speed.addEventListener('change', () => {
    act('speed');
  });
  slider.addEventListener('input', () => {
    if (!ready || state === null || hunt.working()) return;
    // The visitor takes the slider: a playing run stops where it is, and the picture goes at once
    // where the slider points; the worker follows once the slider rests.
    if (state.playing) send({ kind: 'pause' });
    shown = Number(slider.value);
    say('');
    seekLater.moved(shown);
    changed = true;
    stripChanged = true;
    showControls();
    ask();
  });
  document.addEventListener('keydown', (event) => {
    if (!isLive() || event.defaultPrevented) return;
    const focused = document.activeElement ?? document.body;
    const action = pressFor(event, {
      tagName: focused.tagName,
      type: focused instanceof HTMLInputElement ? focused.type : '',
      isContentEditable: focused instanceof HTMLElement && focused.isContentEditable,
    });
    if (action === null) return;
    event.preventDefault();
    if (action !== 'held') act(action);
  });

  // A link put into the address of the open page (pasted, or followed from the same page) opens
  // that run. The page's own `replaceState` does not come here; a fragment taken away does nothing.
  addEventListener('hashchange', () => {
    if (stillFor !== null) {
      sayStill(stillFor);
      if (linkIn(location.hash) === null) hush();
      else announceLoss(status.textContent);
      return;
    }
    const link = linkIn(location.hash);
    if (link === null) return;
    seekLater.drop();
    restarts = 0;
    carried = '';
    holdFocus();
    hunt.reset();
    forget();
    say('');
    send({ kind: 'open', link });
    // The page has forgotten the old run already: whatever is still on its way from it (a batch, a
    // state) is ignored until the link's run starts, as for a damaged link.
    reopening = true;
    keepAs = null;
  });
  document.addEventListener('visibilitychange', () => {
    rest();
    if (!document.hidden && resting !== null) {
      const speed = resting;
      resting = null;
      if (state?.pausedBy !== 'failure') lab.send({ kind: 'play', speed });
    }
    ask();
  });
  reduced.addEventListener('change', () => {
    heedReduced();
    writeLine();
  });
  // Forced colours switched on or off, or their theme changed: the canvas takes the new look.
  for (const query of ['(forced-colors: active)', '(prefers-color-scheme: dark)']) {
    matchMedia(query).addEventListener('change', () => {
      if (live === null) return;
      figure.querySelector('.lab-sample')?.remove();
      live = { ...live, look: readLook(figure) };
      changed = true;
      ask();
    });
  }
  wide.addEventListener('change', shape);
  addEventListener('resize', () => {
    changed = true;
    ask();
  });

  begin();
}
