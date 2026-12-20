import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawOn, upToNow, windowFor } from '../../src/lab/canvas.ts';
import type { CanvasLike, Look, PathLook } from '../../src/lab/canvas.ts';
import type { Speed } from '../../src/lab/protocol.ts';
import type { Drawing } from '../../src/picture/geometry.ts';
import type { Picture } from '../../src/picture/model.ts';
import { micros } from '../../src/engine/kernel/units.ts';

const SECOND = 1_000_000;

describe('the stretch of time the live picture shows', () => {
  it.each<[Speed, number]>([
    ['fiftieth', 0.5],
    ['twentieth', 1],
    ['fifth', 4],
    ['real', 4],
    ['full', 10],
  ])('following the run at %s, it is %f s wide and ends at the newest moment', (speed, width) => {
    const now = micros(42 * SECOND);
    expect(windowFor({ now, speed }, { kind: 'following' })).toEqual({
      from: now - width * SECOND,
      to: now,
    });
  });

  it.each<[Speed, number]>([
    ['fiftieth', 0.5],
    ['twentieth', 1],
    ['fifth', 4],
    ['real', 4],
    ['full', 10],
  ])(
    'following a run younger than its width at %s, it starts at 0 and the run grows into it',
    (speed, width) => {
      expect(windowFor({ now: micros(0.2 * SECOND), speed }, { kind: 'following' })).toEqual({
        from: 0,
        to: width * SECOND,
      });
      expect(windowFor({ now: micros(0), speed }, { kind: 'following' })).toEqual({
        from: 0,
        to: width * SECOND,
      });
    },
  );

  it.each<Speed>(['fiftieth', 'twentieth', 'fifth', 'real', 'full'])(
    'fixed, at %s, it is where the visitor put it, whatever the run does',
    (speed) => {
      const view = { kind: 'fixed', from: micros(3 * SECOND), to: micros(4.5 * SECOND) } as const;
      expect(windowFor({ now: micros(0), speed }, view)).toEqual({
        from: 3 * SECOND,
        to: 4.5 * SECOND,
      });
      expect(windowFor({ now: micros(90 * SECOND), speed }, view)).toEqual({
        from: 3 * SECOND,
        to: 4.5 * SECOND,
      });
    },
  );
});

// A recording stand-in for a canvas and its context: what it was asked to draw, with the look in
// force, and the clip in force, at each call.
interface Call {
  readonly op: string;
  readonly d?: string;
  readonly text?: string;
  readonly strokeStyle: string;
  readonly fillStyle: string;
  readonly lineWidth: number;
  readonly dash: readonly number[];
  readonly font: string;
  readonly textAlign: string;
  readonly clip: string | null;
}

class FakePath {
  readonly d: string;
  constructor(d: string) {
    this.d = d;
  }
}

function recorder(clientWidth: number) {
  const calls: Call[] = [];
  const transforms: number[][] = [];
  let dash: readonly number[] = [];
  let clip: string | null = null;
  let pending: string | null = null;
  const saved: (string | null)[] = [];
  const context = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    record(op: string, extra: { d?: string; text?: string } = {}) {
      calls.push({
        op,
        ...extra,
        strokeStyle: this.strokeStyle,
        fillStyle: this.fillStyle,
        lineWidth: this.lineWidth,
        dash,
        font: this.font,
        textAlign: this.textAlign,
        clip,
      });
    },
    setTransform(...values: number[]) {
      transforms.push(values);
    },
    clearRect() {
      this.record('clearRect');
    },
    save() {
      saved.push(clip);
    },
    restore() {
      clip = saved.pop() ?? null;
    },
    beginPath() {
      pending = null;
    },
    rect(x: number, y: number, width: number, height: number) {
      pending = `${String(x)} ${String(y)} ${String(width)} ${String(height)}`;
    },
    clip() {
      clip = pending;
    },
    fillRect(x: number, y: number, width: number, height: number) {
      this.record('fillRect', {
        d: `${String(x)} ${String(y)} ${String(width)} ${String(height)}`,
      });
    },
    setLineDash(segments: number[]) {
      dash = [...segments];
    },
    stroke(path: FakePath) {
      this.record('stroke', { d: path.d });
    },
    fill(path: FakePath) {
      this.record('fill', { d: path.d });
    },
    fillText(text: string) {
      this.record('fillText', { text });
    },
    translate(x: number, y: number) {
      transforms.push([x, y]);
    },
    scale(x: number, y: number) {
      transforms.push([x, y]);
    },
  };
  const canvas = { width: 300, height: 150, clientWidth, getContext: () => context };
  // Its methods take the stand-in's paths where a real context takes Path2D objects.
  return { canvas: canvas as unknown as CanvasLike, calls, transforms };
}

const line = (stroke: string, width: number, dash: number[] = []): PathLook => ({
  stroke,
  fill: null,
  width,
  dash,
});
const INK = 'rgb(20, 20, 20)';
const PAPER = 'rgb(250, 248, 240)';
const LOOKS: Record<string, PathLook> = {
  mark: line(INK, 2),
  'message message--vote-request': line(INK, 1.5, [5, 3]),
  'message message--entries': line(INK, 0.75),
  'message message--cross': line(INK, 2),
  'lane lane--follower': line(INK, 1.5),
  'lane lane--leader': line(INK, 7),
  operation: { stroke: null, fill: INK, width: 1, dash: [] },
};
const look: Look = {
  path: (kind) => LOOKS[kind] ?? line('rgb(255, 0, 0)', 99),
  ticks: { fill: 'rgb(90, 90, 90)', font: '400 14px Franklin' },
  names: { fill: INK, font: '400 14px Franklin' },
  label: { fill: INK, font: '400 14px Franklin' },
  strong: { fill: INK, font: '600 14px Franklin' },
  operationLabel: { fill: PAPER, font: '600 14px Franklin' },
  ground: PAPER,
  window: 'rgb(200, 200, 190)',
};

// A small drawing in the geometry's shape: its paths in the SVG's order, three of them cut to the frame.
const drawing: Drawing = {
  width: 400,
  height: 200,
  frame: { x: 40, y: 0, width: 340, height: 200 },
  ticks: [{ x: 40, y: 14, text: '0.0\u00a0s', anchor: 'middle' }],
  names: [{ x: 0, y: 73, text: 'n1', anchor: 'start' }],
  marked: null,
  paths: [
    { kind: 'mark', d: 'M100 24L100 200', clipped: false },
    { kind: 'message message--vote-request', d: 'M40 68L90 108', clipped: true },
    { kind: 'message message--entries', d: 'M50 68L95 148', clipped: true },
    { kind: 'message message--cross', d: 'M95 104L104 113', clipped: false },
    { kind: 'lane lane--follower', d: 'M40 108L380 108', clipped: false },
    { kind: 'lane lane--leader', d: 'M40 68L380 68', clipped: false },
    { kind: 'operation', d: 'M60 170L80 170L80 180L60 180z', clipped: true },
  ],
  operationLabels: [{ x: 68, y: 179, text: 'put x', anchor: 'start' }],
  labels: [
    {
      x: 108,
      y: 42,
      text: 'n1 cut off',
      anchor: 'start',
      strong: true,
      ground: { x: 104, y: 28, width: 80, height: 18 },
      scale: 1,
    },
  ],
};

describe('a drawing on a canvas', () => {
  beforeEach(() => {
    vi.stubGlobal('Path2D', FakePath);
    vi.stubGlobal('devicePixelRatio', 2);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws each path once, from the same path text, in the order the SVG draws them', () => {
    const { canvas, calls } = recorder(800);
    drawOn(canvas, drawing, look);
    const drawn = calls.filter((call) => call.op === 'stroke' || call.op === 'fill');
    expect(drawn.map((call) => call.d)).toEqual(drawing.paths.map((path) => path.d));
  });

  it('draws each path with the look of its kind', () => {
    const { canvas, calls } = recorder(800);
    drawOn(canvas, drawing, look);
    for (const path of drawing.paths) {
      const call = calls.find((each) => each.d === path.d);
      const own = LOOKS[path.kind];
      expect(own).toBeDefined();
      if (call === undefined || own === undefined) continue;
      if (own.fill === null) {
        expect(call).toMatchObject({ op: 'stroke', strokeStyle: own.stroke, lineWidth: own.width });
        expect(call.dash).toEqual(own.dash);
      } else {
        expect(call).toMatchObject({ op: 'fill', fillStyle: own.fill });
      }
    }
  });

  it('cuts the messages and the operations to the frame, and nothing else', () => {
    const { canvas, calls } = recorder(800);
    drawOn(canvas, drawing, look);
    const { x, y, width, height } = drawing.frame;
    const frame = `${String(x)} ${String(y)} ${String(width)} ${String(height)}`;
    for (const path of drawing.paths) {
      const call = calls.find((each) => each.d === path.d);
      expect(call?.clip).toBe(path.clipped ? frame : null);
    }
    // The words are drawn after the clip is lifted.
    expect(calls.filter((call) => call.op === 'fillText').every((call) => call.clip === null)).toBe(
      true,
    );
  });

  it('writes the ticks, the names and the labels, with a ground under a label', () => {
    const { canvas, calls } = recorder(800);
    drawOn(canvas, drawing, look);
    const written = calls.filter((call) => call.op === 'fillText');
    expect(written.map((call) => call.text)).toEqual(['0.0\u00a0s', 'n1', 'put x', 'n1 cut off']);
    expect(written[0]).toMatchObject({ fillStyle: look.ticks.fill, textAlign: 'center' });
    expect(written[2]).toMatchObject({ fillStyle: look.operationLabel.fill });
    expect(written[3]).toMatchObject({ font: look.strong.font, textAlign: 'left' });
    const ground = calls.findIndex((call) => call.op === 'fillRect' && call.d === '104 28 80 18');
    expect(calls[ground]?.fillStyle).toBe(look.ground);
    expect(ground).toBeLessThan(calls.findIndex((call) => call.text === 'n1 cut off'));
  });

  it("is sized for the screen's pixel ratio, at the width the page gives it", () => {
    const { canvas, transforms } = recorder(800);
    drawOn(canvas, drawing, look);
    // 800 CSS pixels for 400 units, at 2 device pixels each.
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(800);
    expect(transforms.at(-1)).toEqual([4, 0, 0, 4, 0, 0]);
  });

  it('clears what was drawn before it draws', () => {
    const { canvas, calls } = recorder(800);
    drawOn(canvas, drawing, look);
    expect(calls[0]?.op).toBe('clearRect');
  });
});

describe('a picture of a running trace', () => {
  const span = (from: number, to: number, state: 'follower' | 'leader') => ({
    from: micros(from),
    to: micros(to),
    state,
    term: 1,
  });
  const running: Picture = {
    from: micros(0),
    to: micros(SECOND),
    lanes: [
      {
        node: 0 as Picture['lanes'][number]['node'],
        name: 'n1',
        spans: [span(0, 200_000, 'follower'), span(200_000, SECOND, 'leader')],
      },
      {
        node: 1 as Picture['lanes'][number]['node'],
        name: 'n2',
        spans: [span(0, 150_000, 'follower'), span(400_000, SECOND, 'leader')],
      },
    ],
    lines: [],
    bars: [],
    marks: [],
    violations: [],
    knownUntil: micros(300_000),
  };

  it('ends every lane at the newest moment the page knows, and drops what comes after it', () => {
    const cut = upToNow(running);
    expect(cut.lanes.map((lane) => lane.spans.map((each) => [each.from, each.to]))).toEqual([
      [
        [0, 200_000],
        [200_000, 300_000],
      ],
      [[0, 150_000]],
    ]);
    expect({ ...cut, lanes: [] }).toEqual({ ...running, lanes: [] });
  });

  it('leaves a picture known to its end as it is', () => {
    const whole = { ...running, knownUntil: micros(SECOND) };
    expect(upToNow(whole)).toEqual(whole);
  });
});
