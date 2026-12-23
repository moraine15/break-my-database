import type { Micros } from '../engine/kernel/units.ts';
import { seedText } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { SERVERS } from '../engine/run.ts';
import { geometry } from '../picture/geometry.ts';
import type { Form } from '../picture/geometry.ts';
import { createLiveCaption, NO_MAJORITY } from '../picture/live-caption.ts';
import { createPictureModel } from '../picture/model.ts';
import { called } from '../picture/words.ts';
import { drawOn, readLook } from './canvas.ts';
import type { Look } from './canvas.ts';
import { placeBatch, RESTARTED, startLab } from './client.ts';
import type { Ended, LabClient } from './client.ts';
import { newRun, randomLow } from './controls.ts';
import {
  ALL_HELD,
  BEGINS_AT,
  CHECK_FAILED,
  checksSay,
  seenTo,
  shareSeen,
  stopsAt,
  stretchAt,
} from './first-screen.ts';
import type { Checked } from './first-screen.ts';
import type { FromWorker } from './protocol.ts';
import workerUrl from './worker.ts?worker&url';

// The home page's script: the still picture in the open folder gives way to a fresh run, which
// plays at 1/20 speed, and "Break it" cuts off its leader. It starts once the page has loaded.
//
// The run plays only while it is in front of the visitor (the folder in view, the tab seen) and
// nothing holds it: the visitor's Pause, or the run's own stop (first-screen.ts). With reduced
// motion asked for, the still picture stays until "Break it" is pressed; asked for while the run
// plays, it pauses it. If no worker will start, the page is the still page again, and "Break it"
// the link to the Lab it was.
//
// The caption tells what a cut led to, and ends with what the rules and the checker say of it. A
// screen reader hears of a press at once, that the leader is cut off, and then, in one message,
// what came of it, when that is settled and checked. It has a region of its own, where nothing is
// said twice.

type State = Extract<FromWorker, { kind: 'state' }>;

/** The least time between two changes of the link's address while the run plays, in milliseconds. */
const LINK_EVERY = 250;
/** A stretch of the trace lost this many times in a row ends the live picture. */
const MOST_GAPS = 2;
const PLAY_AGAIN = 'Play starts a new run.';
const WAITING = 'Waiting for a leader to cut off.';
/** With less of the trace than this in the window, in pixels, a press brings it in. */
const ENOUGH_TRACE = 240;

/**
 * The still picture's own measures, which the live one takes over: its size and its time axis, in
 * its units.
 */
interface Still {
  readonly svg: SVGSVGElement;
  readonly form: Form;
  readonly width: number;
  readonly height: number;
  readonly start: number;
  readonly length: number;
}

function measure(form: Form, stage: Element): Still | null {
  const svg = stage.querySelector<SVGSVGElement>(`svg.trace-picture--${form}`);
  const frame = svg?.querySelector<SVGRectElement>('clipPath rect');
  if (svg === null || frame === null || frame === undefined) return null;
  const { width, height } = svg.viewBox.baseVal;
  const tall = form === 'tall';
  return {
    svg,
    form,
    width,
    height,
    start: (tall ? frame.y : frame.x).baseVal.value,
    length: (tall ? frame.height : frame.width).baseVal.value,
  };
}

const folder = document.getElementById('lab')?.closest('section') ?? null;
const figure = document.getElementById('trace');
const stage = document.getElementById('trace-stage');
const caption = document.getElementById('trace-caption');
const told = document.getElementById('trace-told');
const breakLink = document.getElementById('break-link');
const breakIt = document.getElementById('break-it');
const toLab = document.getElementById('to-lab');
const pause = document.getElementById('run-pause');
const runId = document.getElementById('run-id');
const wideStill = stage === null ? null : measure('wide', stage);
const tallStill = stage === null ? null : measure('tall', stage);

if (
  folder !== null &&
  figure !== null &&
  stage !== null &&
  caption !== null &&
  told !== null &&
  breakLink !== null &&
  breakIt !== null &&
  toLab !== null &&
  pause !== null &&
  runId !== null &&
  wideStill !== null &&
  tallStill !== null
) {
  const stillCaption = [...caption.childNodes];
  const stillId = runId.textContent;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 39.99rem)');

  let lab: LabClient | null = null;
  // The run the page holds: its id, every trace entry sent, and what is made of them.
  let run = '';
  let trace: TraceEvent[] = [];
  let model = createPictureModel(SERVERS);
  let live = createLiveCaption();
  let state: State | null = null;
  // Between a run's end on the page and the next one's `started`: what comes is not to be used.
  let between = true;
  let gaps = 0;

  // The live picture, made when it is first needed, and whether it has taken the still one's place.
  let canvas: { readonly element: HTMLCanvasElement; readonly look: Look } | null = null;
  let shown = false;
  let changed = false;
  let frame: number | null = null;

  // What holds the run: the visitor (Pause, or a wish for less motion), or its own stop.
  let held: 'visitor' | 'itself' | null = null;
  let inView = false;
  // Whether the worker was last asked to play.
  let playing = false;
  // Where the run stops by itself; no more once the visitor has played on from there.
  let stop = stopsAt([]);

  // "Break it" was pressed and nobody is cut off for it yet; and whether the worker was asked to.
  let asked = false;
  let sent = false;
  let linkAt = -Infinity;
  // The worker was restarted: said at the head of the caption, for as long as the caption says
  // what it said first of the fresh run (null until it speaks).
  let restarted: { readonly why: Ended; said: string | null } | null = null;
  // The last verdict of this run, and the moment it is about: that of the state before it.
  let checked: Checked | null = null;
  // The visitor has pressed "Break it", so what comes of it is announced; whether that is owed;
  // and what was announced since the last cut.
  let pressed = false;
  let owed = false;
  const heard = new Set<string>();

  // The live caption: what happened, what the checks say (a piece of its own, or none), and what
  // the run does now.
  const happened = new Text();
  const doing = new Text();
  const allHeld = document.createElement('strong');
  allHeld.textContent = ALL_HELD;
  const oneFailed = document.createElement('strong');
  const door = document.createElement('a');
  door.textContent = CHECK_FAILED[1];
  oneFailed.append(CHECK_FAILED[0], door, CHECK_FAILED[2]);

  const still = (): Still => (narrow.matches ? tallStill : wideStill);

  /** Plays or pauses the run, as what holds it and what the visitor sees ask for. */
  const sync = (): void => {
    const wanted = shown && held === null && inView && !document.hidden && !between;
    if (wanted === playing) return;
    playing = wanted;
    lab?.send(wanted ? { kind: 'play', speed: 'twentieth' } : { kind: 'pause' });
  };

  /**
   * Nothing more comes of this run: it has ended, or it stopped by itself with too few servers left
   * to elect a leader. Play starts a new one then.
   */
  const over = (): boolean =>
    held !== null &&
    state !== null &&
    (state.ending !== null || (held === 'itself' && live.cuts().length >= NO_MAJORITY));

  /** The live caption, in its three pieces: each is changed only when its words are others. */
  const write = (first: string, checks: HTMLElement | null, last: string): void => {
    const pieces = [
      happened,
      ...(checks === null ? [] : [checks]),
      ...(last === '' ? [] : [doing]),
    ];
    const words = checks === null && last === '' ? first : `${first} `;
    if (happened.data !== words) happened.data = words;
    const after = checks === null ? last : ` ${last}`;
    if (doing.data !== after) doing.data = after;
    const now = [...caption.childNodes];
    if (now.length === pieces.length && now.every((node, place) => node === pieces[place])) return;
    // Another run took this one's place, and the link in the words goes with it.
    if (checks !== oneFailed && document.activeElement === door) {
      breakIt.focus({ preventScroll: true });
    }
    caption.replaceChildren(...pieces);
  };

  /**
   * Has a screen reader say, in one message, those of these sentences it has not said yet. Nothing
   * before the visitor has pressed "Break it" on this page.
   */
  const tell = (...sentences: readonly string[]): void => {
    if (!pressed) return;
    const fresh = sentences.filter((words) => words !== '' && !heard.has(words));
    if (fresh.length === 0) return;
    for (const words of fresh) heard.add(words);
    told.textContent = fresh.join(' ');
  };

  const say = (): void => {
    // Until a fresh run has spoken, what was said last stands.
    if (!shown || state === null) return;
    const stopped = over();
    const said = live.said(stopped);
    // With no majority left the caption itself says that nothing goes on.
    const saysSo = stopped && live.cuts().length >= NO_MAJORITY;
    if (restarted !== null) {
      restarted.said ??= said;
      if (restarted.said !== said) restarted = null;
    }
    const checks = checksSay(checked, {
      events: state.events,
      rests: held !== null && !state.playing,
      settledAt: live.settledAt(),
    });
    const verdict = checks === 'held' ? allHeld : checks === 'failed' ? oneFailed : null;
    // Asked for while nobody leads: the press was heard, and waits.
    const waits = asked && live.leader() === null;
    const rest = [
      ...((stopped || held === 'itself') && !saysSo ? ['Paused.'] : []),
      ...(stopped ? [PLAY_AGAIN] : []),
    ].join(' ');
    write(
      restarted === null ? said : `${RESTARTED[restarted.why]} ${said}`,
      verdict,
      [...(waits ? [WAITING] : []), ...(rest === '' ? [] : [rest])].join(' '),
    );
    if (checks === 'failed') door.setAttribute('href', `/lab#r=${state.link}`);
    if (waits) tell(WAITING);
    // What came of the press, or that the run stopped by itself: once the checks have spoken of it.
    if (
      owed &&
      !asked &&
      checks !== 'waiting' &&
      (live.settledAt() !== null || held === 'itself')
    ) {
      owed = false;
      tell(live.came(), verdict?.textContent ?? '', rest);
    }
  };

  /** "Break it" has a leader to cut off, now or as soon as one is elected. */
  const freeBreakIt = (): void => {
    breakIt.removeAttribute('aria-disabled');
    breakIt.removeAttribute('aria-describedby');
  };

  /** Pause or Play, the link into the Lab, and whether there is still a leader to cut off. */
  const showControls = (): void => {
    pause.textContent = held === null ? 'Pause' : 'Play';
    const cut = live.cuts().length;
    const gone = !shown || cut === 0;
    // Another run took this one's place: the link goes, and hands on the focus if it had it.
    if (gone && document.activeElement === toLab) breakIt.focus({ preventScroll: true });
    toLab.hidden = gone;
    if (cut >= NO_MAJORITY) {
      breakIt.setAttribute('aria-disabled', 'true');
      breakIt.setAttribute('aria-describedby', 'trace-caption');
    } else {
      freeBreakIt();
    }
    if (toLab.hidden || state === null) return;
    const now = performance.now();
    if (state.playing && now < linkAt + LINK_EVERY) return;
    linkAt = now;
    toLab.setAttribute('href', `/lab#r=${state.link}`);
  };

  const draw = (): void => {
    if (canvas === null || state === null) return;
    changed = false;
    const { form, width, height, start, length } = still();
    const size = form === 'tall' ? height : width;
    const place = canvas.element.getBoundingClientRect();
    const edges = { right: figure.getBoundingClientRect().right, bottom: innerHeight };
    const share = shareSeen(form, { start, length, size }, place, edges);
    const { from, to } = stretchAt(state.now, share);
    const picture = model.window(from, Math.max(from, state.now) as Micros, false);
    const drawing = geometry(
      { ...picture, to },
      { form, length, roles: form === 'wide', seen: seenTo(form, size, place, edges) },
    );
    drawOn(canvas.element, { ...drawing, width, height }, canvas.look);
  };

  /** Asks for a frame if there is something new to draw and somebody to see it. */
  const ask = (): void => {
    if (frame === null && changed && shown && inView && !document.hidden) {
      frame = requestAnimationFrame(() => {
        frame = null;
        draw();
      });
    }
  };

  /** The canvas's class, for the form the still picture has at this width. */
  const shape = (): void => {
    canvas?.element.setAttribute(
      'class',
      `trace-live trace-picture trace-picture--${still().form}`,
    );
    changed = true;
    ask();
  };

  const nameCanvas = (): void => {
    canvas?.element.setAttribute('aria-label', `The trace of run ${run} as it runs`);
  };

  /** Puts one of the two "Break it"s in the other's place, with the focus if it had it. */
  const swap = (gone: HTMLElement, there: HTMLElement): void => {
    if (gone.hidden) return;
    const focused = document.activeElement === gone;
    there.hidden = false;
    gone.hidden = true;
    if (focused) there.focus({ preventScroll: true });
  };

  /** The live picture takes the still one's place, drawn already. */
  const show = (): void => {
    if (shown || state === null) return;
    if (canvas === null) {
      const element = document.createElement('canvas');
      element.setAttribute('data-ui', '');
      element.setAttribute('role', 'img');
      element.setAttribute('aria-describedby', 'trace-caption');
      stage.append(element);
      canvas = { element, look: readLook(stage) };
    }
    shape();
    nameCanvas();
    draw();
    shown = true;
    figure.classList.add('is-live');
    runId.textContent = run;
    swap(breakLink, breakIt);
    pause.hidden = false;
    say();
    showControls();
    sync();
  };

  /** Back to the still picture and its words. */
  const goStill = (): void => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    const focused = document.activeElement;
    shown = false;
    figure.classList.remove('is-live');
    canvas?.element.remove();
    stage.querySelector('.lab-sample')?.remove();
    canvas = null;
    caption.replaceChildren(...stillCaption);
    owed = false;
    heard.clear();
    told.textContent = '';
    runId.textContent = stillId;
    if (focused === pause || focused === toLab || focused === door) {
      (breakIt.hidden ? breakLink : breakIt).focus({ preventScroll: true });
    }
    pause.hidden = true;
    toLab.hidden = true;
    freeBreakIt();
  };

  /** No worker answers: the page is the one it was. */
  const giveUp = (): void => {
    goStill();
    swap(breakIt, breakLink);
    seen.disconnect();
    lab?.stop();
    lab = null;
    between = true;
  };

  /** Asks for a fresh run, some way in; what still comes from the one before is not used. */
  const begin = (): void => {
    between = true;
    state = null;
    checked = null;
    // Nobody is cut off in the run to come, so "Break it" can be pressed before it speaks.
    live = createLiveCaption();
    playing = false;
    sent = false;
    asked = false;
    owed = false;
    heard.clear();
    if (held === 'itself') held = null;
    lab?.send({
      kind: 'start',
      description: newRun(null, false, randomLow()),
      events: BEGINS_AT,
    });
  };

  /** Cuts off whoever leads, if that was asked for and somebody does. */
  const cutOff = (): void => {
    if (!asked || sent || between || state === null || live.leader() === null) return;
    sent = true;
    lab?.send({ kind: 'cut-off-the-leader' });
  };

  /** Files trace entries, and takes note of a cut among them. */
  const file = (events: readonly TraceEvent[]): void => {
    const before = live.cuts().length;
    trace.push(...events);
    model.add(events);
    live.add(events);
    changed = true;
    // The fault came: it cut off a leader, or (one cut off already) it is asked for again.
    if (events.some((event) => event.kind === 'fault')) sent = false;
    const cut = live.cuts().at(-1);
    if (cut !== undefined && live.cuts().length > before) {
      heard.clear();
      if (asked) tell(`${called(cut.node)} is cut off.`);
      asked = false;
      stop = stopsAt(live.cuts());
      linkAt = -Infinity;
    }
  };

  const onState = (message: State): void => {
    const first = state === null;
    state = message;
    gaps = 0;
    changed = true;
    // It stopped by itself: at its own stop, at a failure (which would be a real bug, in the
    // database or in its checks: the Lab says more), or because the run is over.
    if (held === null && playing) {
      if (message.now >= stop) {
        held = 'itself';
        owed = true;
        sync();
      } else if (!message.playing && (message.pausedBy !== null || message.ending !== null)) {
        held = 'itself';
        owed = true;
        playing = false;
      }
    }
    cutOff();
    if (first && !shown) {
      if (asked) {
        show();
      } else if (reduced.matches) {
        swap(breakLink, breakIt);
      } else {
        // The still picture draws itself in when the page opens: it is let finish.
        const entrance = still().svg.getAnimations();
        void Promise.allSettled(entrance.map((animation) => animation.finished)).then(() => {
          if (lab === null) return;
          if (reduced.matches) swap(breakLink, breakIt);
          else show();
        });
      }
      return;
    }
    if (first) sync();
    say();
    showControls();
  };

  const onMessage = (message: FromWorker): void => {
    if (between && message.kind !== 'started') return;
    switch (message.kind) {
      case 'started':
        between = false;
        run = seedText(message.description.seed);
        trace = [];
        model = createPictureModel(SERVERS);
        live = createLiveCaption();
        checked = null;
        stop = stopsAt([]);
        if (shown) {
          runId.textContent = run;
          nameCanvas();
        }
        break;
      case 'trace-batch': {
        const place = placeBatch(trace.length, message.first, message.events.length);
        if (place.kind === 'new') {
          file(message.events.slice(place.skip));
        } else if (place.kind === 'gap') {
          // Entries were lost, and the page cannot draw on with a hole: a fresh run, or none.
          gaps += 1;
          if (gaps >= MOST_GAPS) giveUp();
          else begin();
        }
        break;
      }
      case 'kept':
        // Only a cut just after a failure's pause changes this run's past.
        trace.length = Math.min(trace.length, message.events);
        model.keep(message.events);
        live = createLiveCaption();
        live.add(trace);
        checked = null;
        break;
      case 'state':
        onState(message);
        break;
      case 'verdict':
        // The worker gives it of the moment the last state told of.
        if (state !== null) {
          checked = { verdict: message.verdict, at: state.now, events: state.events };
          say();
        }
        break;
      case 'refused':
        // Nobody led at that very moment: asked for again when somebody does.
        sent = false;
        break;
      default:
        break;
    }
    ask();
  };

  const seen = new IntersectionObserver((entries) => {
    inView = entries.at(-1)?.isIntersecting ?? false;
    sync();
    ask();
  });

  /**
   * A press is answered in words and in the trace, so both have to be in front of the visitor. A
   * window with room for them stays as it is. In a lower one the button's row goes to the top, and
   * the answer and the trace come in under it.
   */
  const bringIn = (): void => {
    const { top, bottom } = stage.getBoundingClientRect();
    const seenOfTrace = Math.min(bottom, innerHeight) - Math.max(top, 0);
    if (seenOfTrace < ENOUGH_TRACE) breakIt.parentElement?.scrollIntoView({ block: 'start' });
    else caption.scrollIntoView({ block: 'nearest' });
  };

  breakIt.addEventListener('click', () => {
    if (live.cuts().length >= NO_MAJORITY) return;
    // The visitor asked for what comes next, so it is announced.
    pressed = true;
    if (state?.ending != null) begin();
    owed = true;
    asked = true;
    held = null;
    stop = Infinity;
    show();
    cutOff();
    sync();
    say();
    showControls();
    bringIn();
  });

  pause.addEventListener('click', () => {
    if (held === null) {
      held = 'visitor';
    } else {
      if (over()) begin();
      else if (state !== null && state.now >= stop) stop = Infinity;
      held = null;
    }
    sync();
    say();
    showControls();
  });

  document.addEventListener('visibilitychange', () => {
    sync();
    ask();
  });
  const again = (): void => {
    changed = true;
    ask();
  };
  addEventListener('resize', again);
  // Running downward, the newest moment stands at the bottom of the screen, wherever that is.
  addEventListener(
    'scroll',
    () => {
      if (narrow.matches) again();
    },
    { passive: true },
  );
  narrow.addEventListener('change', shape);
  // Forced colours switched on or off, or their theme changed: the canvas takes the new look.
  for (const query of ['(forced-colors: active)', '(prefers-color-scheme: dark)']) {
    matchMedia(query).addEventListener('change', () => {
      if (canvas === null) return;
      stage.querySelector('.lab-sample')?.remove();
      canvas = { ...canvas, look: readLook(stage) };
      again();
    });
  }
  reduced.addEventListener('change', () => {
    // Asked for while the run plays: it rests as if the visitor had pressed Pause.
    if (!reduced.matches || !shown || held !== null) return;
    held = 'visitor';
    sync();
    say();
    showControls();
  });

  const start = (): void => {
    lab = startLab(workerUrl);
    lab.onMessage(onMessage);
    lab.onGaveUp(giveUp);
    lab.onRestart((why) => {
      begin();
      if (reduced.matches) {
        // Nothing moves until it is asked for, in the fresh run as in the first.
        goStill();
        return;
      }
      if (!shown) return;
      restarted = { why, said: null };
      write(RESTARTED[why], null, '');
      tell(RESTARTED[why]);
      showControls();
    });
    seen.observe(folder);
    begin();
  };
  if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
}
