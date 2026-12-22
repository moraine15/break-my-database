import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { MAX_RATE, MIN_RATE } from '../../../src/engine/kernel/clock.ts';
import { MAX_INTERVENTIONS, MAX_PAUSE } from '../../../src/engine/kernel/faults.ts';
import type { Fault, Intervention } from '../../../src/engine/kernel/faults.ts';
import { MAX_EXTRA_DELAY } from '../../../src/engine/kernel/network.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import type { Rng } from '../../../src/engine/kernel/rng.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../../src/engine/kernel/units.ts';
import {
  decodeRunLink,
  encodeRunLink,
  LINK_FORMAT,
  MAX_LINK_CHARS,
} from '../../../src/engine/record/link.ts';
import type { LinkProblem, RunLink } from '../../../src/engine/record/link.ts';
import { seedText } from '../../../src/engine/record/print.ts';
import {
  CALM,
  CHAOS,
  checkDescription,
  MAX_OUTSIDE_FAULTS,
  PLANTED_BUGS,
  SERVERS,
} from '../../../src/engine/run.ts';
import type { RunDescription } from '../../../src/engine/run.ts';

const n = nodeId;
const at = micros;

const CALM_SEED = { high: 0, low: 0x9c4107e2 };
// Of the 100,000 changed links the fuzz below decodes, how many are still valid links.
const ACCEPTED_AFTER_CHANGES = 11_276;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function description(overrides: Partial<RunDescription> = {}): RunDescription {
  return {
    engineVersion: 1,
    plantedBug: null,
    chaos: CALM,
    seed: CALM_SEED,
    interventions: [],
    ...overrides,
  };
}

function link(overrides: Partial<RunDescription> = {}, events = 0, fingerprint = 0): RunLink {
  return { description: description(overrides), events, fingerprint };
}

/** One fault of each of the nine kinds, in the kernel's order of kind numbers. */
const NINE: readonly Fault[] = [
  { kind: 'cut-link', a: n(0), b: n(4) },
  { kind: 'isolate', node: n(1) },
  { kind: 'partition', side: [n(0), n(2)] },
  { kind: 'crash', node: n(3) },
  { kind: 'restart', node: n(3) },
  { kind: 'pause', node: n(2), forMicros: at(MAX_PAUSE) },
  { kind: 'clock-rate', node: n(4), partsPerMillion: MIN_RATE },
  { kind: 'slow-link', a: n(1), b: n(2), extraMicros: at(MAX_EXTRA_DELAY) },
  { kind: 'heal-all' },
];

// The binary form written out by hand, independently of the codec, with Node's own base64url.

/** Unsigned LEB128. */
function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
}

/** Four bytes, low byte first. */
function word(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
}

function textOf(bytes: readonly number[]): string {
  return Buffer.from(bytes).toString('base64url');
}

function bytesOf(text: string): number[] {
  return [...Buffer.from(text, 'base64url')];
}

interface Raw {
  readonly format?: number;
  readonly version?: number[];
  readonly events?: number[];
  readonly flags?: number;
  readonly seed?: readonly [number, number];
  readonly fingerprint?: number;
  readonly count?: number[];
  readonly faults?: readonly (readonly number[])[];
}

/** A link's bytes: the calm seed, 0 events, fingerprint 0 and no fault unless told otherwise. */
function raw(parts: Raw = {}): number[] {
  const faults = parts.faults ?? [];
  const [high, low] = parts.seed ?? [CALM_SEED.high, CALM_SEED.low];
  return [
    parts.format ?? 1,
    ...(parts.version ?? varint(1)),
    ...(parts.events ?? varint(0)),
    parts.flags ?? 0,
    ...word(high),
    ...word(low),
    ...word(parts.fingerprint ?? 0),
    ...(parts.count ?? varint(faults.length)),
    ...faults.flat(),
  ];
}

const refused = (reason: LinkProblem) => ({ ok: false, reason });

function decodedReason(text: string): LinkProblem | 'accepted' {
  const decoded = decodeRunLink(text);
  return decoded.ok ? 'accepted' : decoded.reason;
}

// The longest link a valid run can have: 256 slow links of 5 seconds (seven bytes each but the
// time), the engine version at 2^32 - 1, the event count at its most, and times spaced so that as
// many differences as fit take four bytes (2^21 microseconds or more) and the rest three (2^14).
// 55 four-byte gaps and 201 three-byte gaps end at 118,636,544 microseconds; a 56th four-byte gap
// would pass 120 seconds.
function longestLink(): RunLink {
  const interventions: Intervention[] = [];
  let time = 0;
  for (let count = 0; count < MAX_INTERVENTIONS; count += 1) {
    time += count < 55 ? 0x20_0000 : 0x4000;
    interventions.push({
      at: at(time),
      fault: { kind: 'slow-link', a: n(3), b: n(4), extraMicros: at(MAX_EXTRA_DELAY) },
    });
  }
  return {
    description: {
      engineVersion: 0xffff_ffff,
      plantedBug: 'keep-the-wrong-tail',
      chaos: { messages: true, schedule: false },
      seed: { high: 0xffff_ffff, low: 0xffff_ffff },
      interventions,
    },
    events: MAX_EVENTS,
    fingerprint: 0xffff_ffff,
  };
}

function drawFault(rng: Rng): Fault {
  const node = () => n(rng.below(SERVERS));
  const a = rng.below(SERVERS);
  const b = (a + 1 + rng.below(SERVERS - 1)) % SERVERS;
  switch (rng.below(9)) {
    case 0:
      return { kind: 'cut-link', a: n(a), b: n(b) };
    case 1:
      return { kind: 'isolate', node: node() };
    case 2: {
      // Not empty, not all five; listed in ascending order, as one bit per server gives it back.
      const members = 1 + rng.below(30);
      const side = [0, 1, 2, 3, 4].filter((member) => (members >>> member) & 1).map(n);
      return { kind: 'partition', side };
    }
    case 3:
      return { kind: 'crash', node: node() };
    case 4:
      return { kind: 'restart', node: node() };
    case 5:
      return { kind: 'pause', node: node(), forMicros: at(rng.between(1, MAX_PAUSE)) };
    case 6:
      return { kind: 'clock-rate', node: node(), partsPerMillion: rng.between(MIN_RATE, MAX_RATE) };
    case 7:
      return {
        kind: 'slow-link',
        a: n(a),
        b: n(b),
        extraMicros: at(rng.between(0, MAX_EXTRA_DELAY)),
      };
    default:
      return { kind: 'heal-all' };
  }
}

function drawLink(rng: Rng): RunLink {
  const chaos = { messages: rng.chance(1, 2), schedule: rng.chance(1, 2) };
  const most = chaos.schedule ? MAX_OUTSIDE_FAULTS : MAX_INTERVENTIONS;
  const count = rng.below(most + 1);
  // Half the runs crowd their faults into one millisecond, so that many share an instant.
  const span = rng.chance(1, 2) ? MAX_RUN_MICROS : 1000;
  const times = Array.from({ length: count }, () => rng.below(span)).sort((x, y) => x - y);
  const bug = rng.below(PLANTED_BUGS.length + 1);
  return {
    description: {
      engineVersion: 1 + rng.below(0xffff_ffff),
      plantedBug: bug === 0 ? null : (PLANTED_BUGS[bug - 1] ?? null),
      chaos,
      seed: { high: rng.uint32(), low: rng.uint32() },
      interventions: times.map((time) => ({ at: at(time), fault: drawFault(rng) })),
    },
    events: rng.below(MAX_EVENTS + 1),
    fingerprint: rng.uint32(),
  };
}

describe('a run link', () => {
  it('reads the calm seed as the run id it is', () => {
    expect(seedText(CALM_SEED)).toBe('9C41-07E2');
  });

  it.each<[string, RunLink]>([
    ['the calm seed', link()],
    ['chaos', link({ chaos: CHAOS }, 1234, 0x472330b7)],
    ['messages only', link({ chaos: { messages: true, schedule: false } })],
    ['the schedule only', link({ chaos: { messages: false, schedule: true } })],
    ...PLANTED_BUGS.map((bug): [string, RunLink] => [bug, link({ plantedBug: bug })]),
    ...NINE.map((fault): [string, RunLink] => [
      fault.kind,
      link({ interventions: [{ at: at(1_500_000), fault }] }),
    ]),
    [
      '256 faults with the schedule off',
      link({
        interventions: Array.from({ length: MAX_INTERVENTIONS }, (_, index) => ({
          at: at(index * 400_000),
          fault: NINE[index % NINE.length] ?? { kind: 'heal-all' },
        })),
      }),
    ],
    [
      'a seed with both halves at 2^32 - 1',
      link({ seed: { high: 0xffff_ffff, low: 0xffff_ffff } }),
    ],
    ['engine version 7', link({ engineVersion: 7 })],
    ['the most events', link({}, MAX_EVENTS, 0xffff_ffff)],
    ['the longest a valid run has', longestLink()],
  ])('goes there and back unchanged: %s', (_, original) => {
    expect(checkDescription(original.description)).toEqual({ ok: true });
    const text = encodeRunLink(original);
    expect(decodeRunLink(text)).toEqual({ ok: true, link: original });
  });

  it('writes the binary form the format describes', () => {
    expect(LINK_FORMAT).toBe(1);
    expect(encodeRunLink(link())).toBe(textOf(raw()));
    const flagged = link(
      {
        plantedBug: 'trust-the-clock',
        chaos: CHAOS,
        seed: { high: 0x0102_0304, low: 0xa0b0_c0d0 },
      },
      60_000,
      0x0d0c_2051,
    );
    expect(encodeRunLink(flagged)).toBe(
      textOf(
        raw({
          events: [0xe0, 0xd4, 0x03],
          // Bits 0 and 1: both kinds of chaos; bits 2 to 5: the sixth planted bug, plus one.
          flags: 0b0001_1011,
          seed: [0x0102_0304, 0xa0b0_c0d0],
          fingerprint: 0x0d0c_2051,
        }),
      ),
    );
  });

  it('writes each fault as its time from the one before, its kind and its fields', () => {
    const interventions = NINE.map((fault, index) => ({ at: at(1000 + index * 100), fault }));
    expect(encodeRunLink(link({ interventions }))).toBe(
      textOf(
        raw({
          faults: [
            [...varint(1000), 0, 0, 4],
            [...varint(100), 1, 1],
            [...varint(100), 2, 0b0_0101],
            [...varint(100), 3, 3],
            [...varint(100), 4, 3],
            [...varint(100), 5, 2, ...varint(MAX_PAUSE)],
            [...varint(100), 6, 4, ...varint(MIN_RATE)],
            [...varint(100), 7, 1, 2, ...varint(MAX_EXTRA_DELAY)],
            [...varint(100), 8],
          ],
        }),
      ),
    );
  });

  it('gives the calm seed with 0 events in at most 24 characters', () => {
    expect(encodeRunLink(link()).length).toBeLessThanOrEqual(24);
  });

  it(`fits the longest a valid run has in ${String(MAX_LINK_CHARS)} characters`, () => {
    // 2,639 bytes; see longestLink.
    const text = encodeRunLink(longestLink());
    expect(bytesOf(text)).toHaveLength(2639);
    expect(text).toHaveLength(3519);
    expect(text.length).toBeLessThanOrEqual(MAX_LINK_CHARS);
  });

  it('takes 2,000 descriptions drawn from valid ranges there and back', { timeout: 60_000 }, () => {
    const rng = createRng({ high: 6, low: 6 }, 'clients');
    for (let drawn = 0; drawn < 2000; drawn += 1) {
      const original = drawLink(rng);
      expect(checkDescription(original.description)).toEqual({ ok: true });
      const text = encodeRunLink(original);
      expect(text.length).toBeLessThanOrEqual(MAX_LINK_CHARS);
      expect(decodeRunLink(text)).toEqual({ ok: true, link: original });
    }
  });
});

describe('a link that is not one', () => {
  it('is at most 4,600 characters', () => {
    expect(decodedReason('A'.repeat(MAX_LINK_CHARS + 1))).toBe(
      'a link is at most 4,600 characters',
    );
    expect(decodedReason('A'.repeat(100_000))).toBe('a link is at most 4,600 characters');
    expect(decodedReason('+'.repeat(100_000))).toBe('a link is at most 4,600 characters');
    // At the limit the length passes; this one's first byte is 0.
    expect(decodedReason('A'.repeat(MAX_LINK_CHARS))).toBe(
      'this link was made in a format this page does not read',
    );
  });

  it('is written in letters, digits, "-" and "_"', () => {
    const text = encodeRunLink(link());
    for (const stranger of ['+', '/', '=', ' ', '\u00e9', '\u{1f600}', '\n', '%']) {
      expect(decodedReason(`${text.slice(0, 5)}${stranger}${text.slice(5)}`)).toBe(
        'a link is written in letters, digits, "-" and "_"',
      );
    }
    expect(decodedReason(`${text}==`)).toBe('a link is written in letters, digits, "-" and "_"');
  });

  it('is in the one format this page reads', () => {
    for (const format of [0, 2, 0xff]) {
      expect(decodeRunLink(textOf(raw({ format })))).toEqual(
        refused('this link was made in a format this page does not read'),
      );
    }
  });

  it('is cut short at every byte, and never throws', () => {
    const interventions = NINE.map((fault, index) => ({ at: at(1000 + index * 100), fault }));
    const whole = bytesOf(encodeRunLink(link({ interventions }, 5000, 0x583dea73)));
    for (let cut = 1; cut <= whole.length; cut += 1) {
      expect(decodeRunLink(textOf(whole.slice(0, whole.length - cut)))).toEqual(
        refused('the link is cut short'),
      );
    }
  });

  it('is cut short when its text ends partway through a byte', () => {
    const fault: Fault = { kind: 'cut-link', a: n(0), b: n(4) };
    const text = encodeRunLink(link({ interventions: [{ at: at(5), fault }] }));
    // Every length of text but the whole: some end partway through a byte, some at a byte's end.
    for (let length = 0; length < text.length; length += 1) {
      expect(decodedReason(text.slice(0, length))).toBe('the link is cut short');
    }
    // A link of 17 bytes ends in three letters for two bytes, the last holding 4 bits of a byte
    // and 2 left over; one of 19 ends in two letters for one byte, the last holding 2 bits and 4
    // left over. Those bits are 0: one more on the last letter sets the lowest of them.
    const heal: Intervention = { at: at(0), fault: { kind: 'heal-all' } };
    for (const [ending, length] of [
      [encodeRunLink(link()), 23],
      [encodeRunLink(link({ interventions: [heal] })), 26],
    ] as const) {
      expect(ending).toHaveLength(length);
      const next = ALPHABET[ALPHABET.indexOf(ending.at(-1) ?? 'A') + 1] ?? 'A';
      expect(decodedReason(`${ending.slice(0, -1)}${next}`)).toBe('the link is cut short');
    }
  });

  it('has nothing after its end', () => {
    for (const extra of [0, 1, 0xff]) {
      expect(decodeRunLink(textOf([...raw(), extra]))).toEqual(
        refused('the link has something after its end'),
      );
    }
    const interventions = NINE.map((fault, index) => ({ at: at(index), fault }));
    const whole = bytesOf(encodeRunLink(link({ interventions })));
    expect(decodeRunLink(textOf([...whole, 0]))).toEqual(
      refused('the link has something after its end'),
    );
  });

  it.each<[string, Raw]>([
    ['a fault count of 4,000,000,000', { count: varint(4_000_000_000) }],
    ['a fault count of 257', { count: varint(MAX_INTERVENTIONS + 1) }],
    ['an event count of 60,001', { events: varint(MAX_EVENTS + 1) }],
    ['a number of six bytes', { version: [0x81, 0x80, 0x80, 0x80, 0x80, 0x00] }],
    ['a number of five bytes past 2^32 - 1', { version: [0x80, 0x80, 0x80, 0x80, 0x10] }],
    ['a number written longer than it needs', { events: [0x85, 0x00] }],
    ['flag bit 6', { flags: 0b0100_0000 }],
    ['flag bit 7', { flags: 0b1000_0000 }],
    ['a ninth planted bug', { flags: 9 << 2 }],
    ['a fault kind of 9', { faults: [[0, 9]] }],
    ['a fault kind of 255', { faults: [[0, 0xff]] }],
  ])('has no number out of range: %s', (_, parts) => {
    expect(decodeRunLink(textOf(raw(parts)))).toEqual(
      refused('a number in the link is out of range'),
    );
  });

  it('refuses itself a server id no run can have, past the 16 a node id holds', () => {
    expect(decodeRunLink(textOf(raw({ faults: [[0, 3, ...varint(200)]] })))).toEqual(
      refused('no such server'),
    );
    expect(decodeRunLink(textOf(raw({ faults: [[0, 2, ...varint(1 << 20)]] })))).toEqual(
      refused('no such server'),
    );
  });

  it('leaves the rest of a fault to the check of the description', () => {
    expect(decodeRunLink(textOf(raw({ faults: [[0, 0, 1, 7]] })))).toEqual(
      refused('no such server'),
    );
    expect(decodeRunLink(textOf(raw({ faults: [[0, 2, 0b10_0001]] })))).toEqual(
      refused('no such server'),
    );
    expect(decodeRunLink(textOf(raw({ faults: [[0, 2, 0]] })))).toEqual(
      refused('a partition leaves servers on both sides'),
    );
    expect(decodeRunLink(textOf(raw({ faults: [[0, 5, 1, 0]] })))).toEqual(
      refused('a pause lasts between 1 microsecond and 30 seconds'),
    );
  });

  it('has no fault at or past the end of the run', () => {
    const late = [...varint(MAX_RUN_MICROS), 8];
    expect(decodeRunLink(textOf(raw({ faults: [late] })))).toEqual(
      refused('a fault happens at a whole microsecond inside the run'),
    );
    // Two gaps that each fit, and add up past the end.
    const half = [...varint(MAX_RUN_MICROS / 2), 8];
    expect(decodeRunLink(textOf(raw({ faults: [half, half] })))).toEqual(
      refused('a fault happens at a whole microsecond inside the run'),
    );
    const lastInside = [...varint(MAX_RUN_MICROS - 1), 8];
    expect(decodeRunLink(textOf(raw({ faults: [lastInside] }))).ok).toBe(true);
  });

  it('keeps the schedule room: 161 faults with the schedule on', () => {
    const faults = Array.from({ length: MAX_OUTSIDE_FAULTS + 1 }, () => [0, 8]);
    expect(decodeRunLink(textOf(raw({ flags: 0b10, faults })))).toEqual(
      refused('a run takes 160 faults from outside with the schedule on, 256 with it off'),
    );
  });
});

describe('a link from a stranger', { timeout: 180_000 }, () => {
  it('never throws for 20,000 strings of random letters', () => {
    const rng = createRng({ high: 7, low: 1 }, 'faults');
    for (let drawn = 0; drawn < 20_000; drawn += 1) {
      const length = rng.below(300);
      let text = '';
      for (let place = 0; place < length; place += 1) {
        text += ALPHABET[rng.below(64)] ?? 'A';
      }
      expect(() => decodeRunLink(text)).not.toThrow();
    }
  });

  it('never throws for 20,000 strings of random bytes, nor for 20,000 random bodies', () => {
    const rng = createRng({ high: 7, low: 2 }, 'faults');
    for (let drawn = 0; drawn < 20_000; drawn += 1) {
      const length = rng.below(300);
      const bytes = Array.from({ length }, () => rng.below(256));
      expect(() => decodeRunLink(String.fromCharCode(...bytes))).not.toThrow();
      // The same bytes behind a good first byte, so that the reader goes past it.
      expect(() => decodeRunLink(textOf([LINK_FORMAT, ...bytes]))).not.toThrow();
    }
  });

  // Random text is refused at its first bytes. Small changes to valid links reach every field of
  // every kind of fault: a changed link is refused, or it is a link whose own text it is, so two
  // texts never give one link.
  it('never throws for 100,000 valid links changed a little, and accepts only their one text', () => {
    const rng = createRng({ high: 8, low: 8 }, 'faults');
    const many = link(
      {
        plantedBug: 'apply-twice',
        chaos: { messages: true, schedule: false },
        seed: { high: 0x0102_0304, low: 0xa0b0_c0d0 },
        interventions: Array.from({ length: 36 }, (_, index) => ({
          at: at(1000 + index * 70_000),
          fault: NINE[index % NINE.length] ?? { kind: 'heal-all' },
        })),
      },
      5000,
      0x583dea73,
    );
    const drawn = drawLink(createRng({ high: 8, low: 9 }, 'clients'));
    const valid = [bytesOf(encodeRunLink(many)), bytesOf(encodeRunLink(drawn))];
    const letter = () => ALPHABET[rng.below(64)] ?? 'A';
    let accepted = 0;
    for (let input = 0; input < 100_000; input += 1) {
      const first = valid[rng.below(2)] ?? [];
      let bytes = first.slice();
      if (rng.chance(1, 8)) {
        // Splice the start of one valid link to the end of another.
        const second = valid[rng.below(2)] ?? [];
        bytes = [
          ...first.slice(0, rng.below(first.length)),
          ...second.slice(rng.below(second.length)),
        ];
      }
      for (let edit = rng.between(1, 3); edit > 0; edit -= 1) {
        const place = rng.below(bytes.length + 1);
        switch (rng.below(4)) {
          case 0:
            bytes[place] = (bytes[place] ?? 0) ^ (1 << rng.below(8));
            break;
          case 1:
            bytes[place] = [0, 1, 4, 7, 8, 9, 0x0f, 0x10, 0x7f, 0x80, 0xff][rng.below(11)] ?? 0;
            break;
          case 2:
            bytes.splice(place, 0, rng.below(256));
            break;
          default:
            bytes.splice(place, 1);
        }
      }
      let text = textOf(bytes);
      if (rng.chance(1, 4)) {
        const place = rng.below(text.length + 1);
        switch (rng.below(4)) {
          case 0:
            text = `${text.slice(0, place)}${letter()}${text.slice(place + 1)}`;
            break;
          case 1:
            text = `${text.slice(0, place)}${letter()}${text.slice(place)}`;
            break;
          case 2:
            text = `${text.slice(0, place)}${text.slice(place + 1)}`;
            break;
          default:
            text = text.slice(0, place);
        }
      }
      const decoded = decodeRunLink(text);
      if (decoded.ok) {
        accepted += 1;
        expect(encodeRunLink(decoded.link)).toBe(text);
      }
    }
    // The same every time: the changes are drawn from a seed.
    expect(accepted).toBe(ACCEPTED_AFTER_CHANGES);
  });

  it('decodes the longest valid link in well under 5 ms', () => {
    const text = encodeRunLink(longestLink());
    const start = performance.now();
    for (let turn = 0; turn < 1000; turn += 1) {
      expect(decodeRunLink(text).ok).toBe(true);
    }
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
