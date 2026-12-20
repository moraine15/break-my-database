import type { Micros, NodeId } from '../engine/kernel/units.ts';
import { seedText } from '../engine/record/print.ts';
import { CALM, ENGINE_VERSION, SERVERS } from '../engine/run.ts';
import type { ClusterView, RunDescription } from '../engine/run.ts';
import { geometry } from '../picture/geometry.ts';
import type { Drawing, Form } from '../picture/geometry.ts';
import { createPictureModel } from '../picture/model.ts';
import { drawOn, readLook, upToNow, windowFor } from './canvas.ts';
import type { Look, View } from './canvas.ts';
import { startLab } from './client.ts';
import type { FromWorker, Speed } from './protocol.ts';
import workerUrl from './worker.ts?worker&url';

// The Lab page's script. It starts the worker with a fresh run, which plays at 1/20 speed (or
// stays paused at its start when reduced motion is asked for), or the run in the address after
// "#r=". Once the worker answers, the still sentence under the finding gives way to the live
// state in one line; once the first trace arrives, the still pictures give way to the live ones:
// the strip of the whole run so far, an SVG drawn again at most four times a second, and the
// detail on a canvas, drawn again on an animation frame when something changed. If no worker will
// start, the page is the still page again.

type State = Extract<FromWorker, { kind: 'state' }>;

const RESTARTED = 'The simulation stopped answering and was restarted.';
/** How long the restart is said at the head of the status line, in milliseconds: a playing run rewrites the line many times a second. */
const NOTICE_FOR = 6_000;
const SVG = 'http://www.w3.org/2000/svg';
/** The least time between two drawings of the strip, in milliseconds. */
const STRIP_EVERY = 250;
/** The shortest stretch the strip shows, in microseconds: a run's first second. */
const SECOND = 1_000_000;

/** A fresh run: calm, no bug, no fault, and a seed of 32 random bits, so its id reads XXXX-XXXX. */
function fresh(): RunDescription {
  const [low = 0] = crypto.getRandomValues(new Uint32Array(1));
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug: null,
    chaos: CALM,
    seed: { high: 0, low },
    interventions: [],
  };
}

/** A time in microseconds as seconds to the hundredth that has passed: 1204500 is "1.20". */
function hundredths(time: number): string {
  const counted = Math.floor(time / 10_000);
  return `${String(Math.floor(counted / 100))}.${String(counted % 100).padStart(2, '0')}`;
}

const SPEEDS: Record<Speed, string> = {
  fiftieth: 'at 1/50 speed',
  twentieth: 'at 1/20 speed',
  fifth: 'at 1/5 speed',
  real: 'at real time',
  full: 'as fast as it goes',
};

function leads(leader: NodeId | null, cluster: ClusterView): string {
  const term = cluster.find((server) => server.node === leader)?.term;
  return leader === null || term === undefined
    ? 'no leader'
    : `n${String(leader + 1)} leads term ${String(term)}`;
}

/** The status line: "Run 9C41-07E2, playing at 1/20 speed: 2.31 s, n4 leads term 2, 1,870 events." */
function line(run: string, state: State, cluster: ClusterView, reduced: boolean): string {
  const time = `${hundredths(state.now)} s`;
  const doing = state.playing
    ? `playing ${SPEEDS[state.speed]}: ${time}`
    : `${state.ending === null ? 'paused' : 'finished'} at ${time}`;
  const events = `${state.events.toLocaleString('en')} ${state.events === 1 ? 'event' : 'events'}`;
  const said = `Run ${run}, ${doing}, ${leads(state.leader, cluster)}, ${events}.`;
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

const status = document.getElementById('lab-status');
const figure = document.querySelector('.lab-trace');
const caption = document.getElementById('trace-window');
if (status !== null && figure !== null && caption !== null) {
  const stillStatus = status.textContent;
  const stillCaption = [...caption.childNodes];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const wide = matchMedia('(min-width: 80rem)');
  const lab = startLab(workerUrl);

  let run = '';
  let notice = '';
  // When the notice leaves the line: counted from the first line of the run that replaced the old one.
  let noticeEnds: number | null = null;
  let state: State | null = null;
  let model = createPictureModel(SERVERS);
  // The next task lets the visitor fix the view where they want it.
  const view: View = { kind: 'following' };

  // The live pictures, made when the first trace arrives.
  let live: { canvas: HTMLCanvasElement; strip: SVGSVGElement; look: Look } | null = null;
  // The largest drawing of this run in this form, so that the canvas keeps its size when a
  // client's row comes and goes.
  let room = { width: 0, height: 0 };
  let changed = false;
  let stripChanged = false;
  let stripAt = -Infinity;
  let frame: number | null = null;
  let stripLater: ReturnType<typeof setTimeout> | null = null;

  const form = (): Form => (wide.matches ? 'wide' : 'tall');

  /** What the page asks for at its start, and again after a restart: the run in the address, or a fresh one. */
  const begin = (): void => {
    const link = location.hash.startsWith('#r=') ? location.hash.slice('#r='.length) : null;
    if (link === null) {
      lab.send({ kind: 'start', description: fresh() });
      if (!reduced.matches) lab.send({ kind: 'play', speed: 'twentieth' });
    } else {
      lab.send({ kind: 'open', link });
    }
  };

  const paint = (now: number): void => {
    frame = null;
    if (live === null || state === null) return;
    const { from, to } = windowFor(state, view);
    // A window that starts after the newest event shows nothing the page knows: the last
    // drawing stays.
    if (model.events() === 0 || model.indexAt(from) >= model.events()) return;
    if (changed) {
      changed = false;
      const drawing = geometry(upToNow(model.window(from, to, false)), {
        form: form(),
        length: form() === 'wide' ? 780 : 640,
      });
      room = {
        width: Math.max(room.width, drawing.width),
        height: Math.max(room.height, drawing.height),
      };
      drawOn(live.canvas, { ...drawing, ...room }, live.look);
      // The still pictures give way only to a drawn one. Hidden until then, the canvas had no
      // width on the page to draw for, so it is drawn once more at the width it now has.
      if (!figure.classList.contains('is-live')) {
        figure.classList.add('is-live');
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
      const end = Math.max(state.now, to, SECOND) as Micros;
      const drawing = geometry(upToNow(model.window(0 as Micros, end, false)), {
        form: 'strip',
        length: form() === 'wide' ? 780 : 300,
        marked: { from, to },
      });
      drawStrip(
        live.strip,
        drawing,
        `The whole of run ${run} so far, from 0 s to ${hundredths(end)} s`,
      );
      caption.textContent = `Above, the run so far. Below, ${hundredths(from)}–${hundredths(to)} s in detail, marked on the run above.`;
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
    room = { width: 0, height: 0 };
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

  /** Back to the still page: no worker would start. */
  const goStill = (): void => {
    if (frame !== null) cancelAnimationFrame(frame);
    if (stripLater !== null) clearTimeout(stripLater);
    frame = null;
    stripLater = null;
    live?.canvas.remove();
    live?.strip.remove();
    figure.querySelector('.lab-sample')?.remove();
    live = null;
    figure.classList.remove('is-live');
    caption.replaceChildren(...stillCaption);
    status.textContent = stillStatus;
  };

  /** Forgets the run the page holds: a new one begins, and fills the cleared pictures again. */
  const forget = (): void => {
    model = createPictureModel(SERVERS);
    state = null;
    room = { width: 0, height: 0 };
    changed = false;
    stripChanged = false;
    if (live !== null) {
      live.canvas.getContext('2d')?.clearRect(0, 0, live.canvas.width, live.canvas.height);
      live.strip.replaceChildren();
      live.canvas.setAttribute('aria-label', `The trace of run ${run} as it runs`);
    }
  };

  lab.onMessage((message) => {
    switch (message.kind) {
      case 'started':
        run = seedText(message.description.seed);
        forget();
        break;
      case 'trace-batch': {
        // A batch may repeat entries the page holds: only what is past its end is new.
        const held = model.events();
        if (message.first <= held && message.first + message.events.length > held) {
          model.add(message.events.slice(held - message.first));
          changed = true;
          stripChanged = true;
          goLive();
        }
        break;
      }
      case 'kept':
        model.keep(message.events);
        changed = true;
        stripChanged = true;
        break;
      case 'state':
        state = message;
        changed = true;
        break;
      case 'cluster':
        // A state comes just before its cluster: the line is written when both are in.
        if (state !== null && run !== '') {
          // The restart is said at the head of the line of the run that replaced it, for a few
          // seconds, and then not again.
          const now = performance.now();
          if (notice !== '') {
            noticeEnds ??= now + NOTICE_FOR;
            if (now > noticeEnds) {
              notice = '';
              noticeEnds = null;
            }
          }
          status.textContent = `${notice}${line(run, state, message.cluster, reduced.matches)}`;
        }
        break;
      default:
        break;
    }
    ask();
  });
  lab.onRestart(() => {
    notice = `${RESTARTED} `;
    noticeEnds = null;
    run = '';
    forget();
    begin();
  });
  // No worker would start: the page is the still page again, with its own pictures and sentence.
  lab.onGaveUp(goStill);

  document.addEventListener('visibilitychange', ask);
  wide.addEventListener('change', shape);
  addEventListener('resize', () => {
    changed = true;
    ask();
  });

  begin();
}
