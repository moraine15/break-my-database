import { assert } from '../assert.ts';
import { faultWords, MAX_INTERVENTIONS } from '../kernel/faults.ts';
import type { Fault, Intervention } from '../kernel/faults.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../kernel/sim.ts';
import { MAX_NODES, micros, nodeId } from '../kernel/units.ts';
import type { NodeId } from '../kernel/units.ts';
import { PLANTED_BUGS } from '../raft/bugs.ts';
import { checkDescription } from '../run.ts';
import type { DescriptionProblem, RunDescription } from '../run.ts';

// A run as the text of a link, and back. The text is base64url, without padding, of a binary
// form:
//
//   one byte: LINK_FORMAT
//   number:   the engine version
//   number:   how many events the fingerprint was taken at
//   one byte: flags. Bit 0 message chaos, bit 1 the schedule, bits 2 to 5 the planted bug (0 for
//             none, else its place in PLANTED_BUGS plus 1), bits 6 and 7 zero
//   4 bytes:  the seed's high half, low byte first
//   4 bytes:  the seed's low half
//   4 bytes:  the fingerprint
//   number:   how many faults
//   each fault: number, its time less the time of the fault before (or of 0); one byte, its
//             kind's number; then its fields as numbers, kind and fields as `faultWords` gives
//             them (so a partition's side is one bit per server)
//
// A number is unsigned LEB128: seven bits to a byte, low bits first, the top bit set on every
// byte but the last; at most five bytes and 2^32 - 1, and never written longer than it needs, so
// every link has exactly one text. The decoder takes text from anyone: it never throws, and every
// loop in it has a bound that does not depend on what the text says. Since a partition's side is
// one bit per server, a decoded partition lists its servers in ascending order, whatever order
// the description that was encoded gave them in.

export const LINK_FORMAT = 1;
/**
 * The longest valid link today is 3,519 characters (2,639 bytes: 256 slow links of 7 bytes, their
 * time gaps, and the header; the tests build it). The limit is deliberately above that: a roomy
 * bound on a stranger's text costs nothing, and leaves room for a later format.
 */
export const MAX_LINK_CHARS = 4_600;

/** A run as a link carries it: what to run, how far, and what that must give. */
export interface RunLink {
  readonly description: RunDescription;
  readonly events: number; // 0 to MAX_EVENTS: how many events the fingerprint was taken at
  readonly fingerprint: number; // unsigned 32-bit
}

export type LinkProblem =
  | DescriptionProblem
  | 'a link is at most 4,600 characters'
  | 'a link is written in letters, digits, "-" and "_"'
  | 'this link was made in a format this page does not read'
  | 'the link is cut short'
  | 'the link has something after its end'
  | 'a number in the link is out of range';

type Decoded =
  | { readonly ok: true; readonly link: RunLink }
  | { readonly ok: false; readonly reason: LinkProblem };

const CUT_SHORT = 'the link is cut short';
const OUT_OF_RANGE = 'a number in the link is out of range';
const NO_SUCH_SERVER = 'no such server';

const WORD_MAX = 0xffff_ffff;
const NUMBER_BYTES = 5;
const FLAG_MESSAGES = 0b01;
const FLAG_SCHEDULE = 0b10;
const BUG_SHIFT = 2;
const FLAGS_MAX = 0b0011_1111;
const KIND_MAX = 8;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const NOT_A_LETTER = -1;

/** By character code below 128: the letter's value, 0 to 63, or NOT_A_LETTER. */
const LETTER_VALUES: readonly number[] = letterValues();

function letterValues(): number[] {
  const values = Array.from({ length: 128 }, () => NOT_A_LETTER);
  // 64 turns.
  for (let value = 0; value < ALPHABET.length; value += 1) {
    values[ALPHABET.charCodeAt(value)] = value;
  }
  return values;
}

function refuse(reason: LinkProblem): { readonly ok: false; readonly reason: LinkProblem } {
  return { ok: false, reason };
}

function isWord(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= WORD_MAX;
}

// Writing.

function writeNumber(bytes: number[], value: number): void {
  let rest = value;
  // At most four turns: a value below 2^32 has at most 32 bits, and each turn takes seven.
  for (let turn = 0; turn < NUMBER_BYTES - 1 && rest >= 0x80; turn += 1) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = rest >>> 7;
  }
  bytes.push(rest);
}

function writeWord(bytes: number[], value: number): void {
  bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24);
}

function toText(bytes: readonly number[]): string {
  const letters: string[] = [];
  // One turn per three bytes.
  for (let start = 0; start < bytes.length; start += 3) {
    const left = bytes.length - start;
    const group =
      ((bytes[start] ?? 0) << 16) | ((bytes[start + 1] ?? 0) << 8) | (bytes[start + 2] ?? 0);
    letters.push(ALPHABET.charAt(group >>> 18), ALPHABET.charAt((group >>> 12) & 63));
    if (left > 1) {
      letters.push(ALPHABET.charAt((group >>> 6) & 63));
    }
    if (left > 2) {
      letters.push(ALPHABET.charAt(group & 63));
    }
  }
  return letters.join('');
}

/** The text after "#r=". Asserts that `checkDescription` accepts the description. */
export function encodeRunLink(link: RunLink): string {
  const { description, events, fingerprint } = link;
  const { engineVersion, plantedBug, chaos, seed, interventions } = description;
  assert(checkDescription(description).ok, 'a link is made from a description that was checked');
  assert(engineVersion <= WORD_MAX, 'a link carries an engine version below 2^32');
  assert(
    Number.isInteger(events) && events >= 0 && events <= MAX_EVENTS,
    'a link counts 0 to 60,000 events',
  );
  assert(isWord(fingerprint), 'a fingerprint is an unsigned 32-bit number');

  const bytes: number[] = [LINK_FORMAT];
  writeNumber(bytes, engineVersion);
  writeNumber(bytes, events);
  const bug = plantedBug === null ? 0 : PLANTED_BUGS.indexOf(plantedBug) + 1;
  bytes.push(
    (chaos.messages ? FLAG_MESSAGES : 0) |
      (chaos.schedule ? FLAG_SCHEDULE : 0) |
      (bug << BUG_SHIFT),
  );
  writeWord(bytes, seed.high);
  writeWord(bytes, seed.low);
  writeWord(bytes, fingerprint);
  writeNumber(bytes, interventions.length);
  let before = 0;
  // At most MAX_INTERVENTIONS turns, as checkDescription holds.
  for (const { at, fault } of interventions) {
    // checkDescription holds the faults in time order, so no difference is negative.
    writeNumber(bytes, at - before);
    before = at;
    // At most four turns: the kind and three fields.
    for (const [place, word] of faultWords(fault).entries()) {
      if (place === 0) {
        bytes.push(word);
      } else {
        writeNumber(bytes, word);
      }
    }
  }
  return toText(bytes);
}

// Reading.

type Bytes =
  | { readonly ok: true; readonly bytes: readonly number[] }
  | { readonly ok: false; readonly reason: LinkProblem };

/** Base64url without padding. The length has been checked: at most MAX_LINK_CHARS letters. */
function fromText(text: string): Bytes {
  const values: number[] = [];
  // At most MAX_LINK_CHARS turns.
  for (let place = 0; place < text.length; place += 1) {
    const code = text.charCodeAt(place);
    const value =
      code < LETTER_VALUES.length ? (LETTER_VALUES[code] ?? NOT_A_LETTER) : NOT_A_LETTER;
    if (value === NOT_A_LETTER) {
      return refuse('a link is written in letters, digits, "-" and "_"');
    }
    values.push(value);
  }
  // Four letters make three bytes. Two make one and three make two, with bits left over that
  // must be 0; one alone does not make a byte. A text that ends partway through a byte is cut.
  const rest = values.length % 4;
  const last = values[values.length - 1] ?? 0;
  if (rest === 1 || (rest === 2 && (last & 0x0f) !== 0) || (rest === 3 && (last & 0x03) !== 0)) {
    return refuse(CUT_SHORT);
  }
  const bytes: number[] = [];
  // One turn per four letters.
  for (let start = 0; start < values.length; start += 4) {
    const left = values.length - start;
    const group =
      ((values[start] ?? 0) << 18) |
      ((values[start + 1] ?? 0) << 12) |
      ((values[start + 2] ?? 0) << 6) |
      (values[start + 3] ?? 0);
    bytes.push(group >>> 16);
    if (left > 2) {
      bytes.push((group >>> 8) & 0xff);
    }
    if (left > 3) {
      bytes.push(group & 0xff);
    }
  }
  return { ok: true, bytes };
}

/** What has been read. A read that fails gives FAILED and leaves its reason in `problem`. */
interface Reader {
  readonly bytes: readonly number[];
  place: number;
  problem: LinkProblem;
}

const FAILED = -1;

function fail(reader: Reader, problem: LinkProblem): number {
  reader.problem = problem;
  return FAILED;
}

function readByte(reader: Reader): number {
  const byte = reader.bytes[reader.place];
  if (byte === undefined) {
    return fail(reader, CUT_SHORT);
  }
  reader.place += 1;
  return byte;
}

function readNumber(reader: Reader): number {
  let value = 0;
  let scale = 1;
  // At most NUMBER_BYTES turns.
  for (let length = 1; length <= NUMBER_BYTES; length += 1) {
    const byte = readByte(reader);
    if (byte === FAILED) {
      return FAILED;
    }
    // The fifth byte holds the top four of 32 bits, and ends the number.
    if (length === NUMBER_BYTES && byte > 0x0f) {
      return fail(reader, OUT_OF_RANGE);
    }
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) {
      // A last byte of 0 after others writes the number longer than it needs.
      return byte === 0 && length > 1 ? fail(reader, OUT_OF_RANGE) : value;
    }
    scale *= 0x80;
  }
  return fail(reader, OUT_OF_RANGE);
}

function readWord(reader: Reader): number {
  let value = 0;
  let scale = 1;
  // Four turns.
  for (let place = 0; place < 4; place += 1) {
    const byte = readByte(reader);
    if (byte === FAILED) {
      return FAILED;
    }
    value += byte * scale;
    scale *= 0x100;
  }
  return value;
}

/** A node id the engine can hold; whether the run has that server is checkDescription's to say. */
function readNode(reader: Reader): NodeId | null {
  const value = readNumber(reader);
  if (value === FAILED) {
    return null;
  }
  if (value >= MAX_NODES) {
    fail(reader, NO_SUCH_SERVER);
    return null;
  }
  return nodeId(value);
}

function readMembers(reader: Reader): NodeId[] | null {
  const members = readNumber(reader);
  if (members === FAILED) {
    return null;
  }
  if (members >= 1 << MAX_NODES) {
    fail(reader, NO_SUCH_SERVER);
    return null;
  }
  const side: NodeId[] = [];
  // MAX_NODES turns.
  for (let member = 0; member < MAX_NODES; member += 1) {
    if (((members >>> member) & 1) === 1) {
      side.push(nodeId(member));
    }
  }
  return side;
}

/** The fields after the kind's number, in the order of `faultWords`. */
function readFault(reader: Reader): Fault | null {
  const kind = readByte(reader);
  if (kind === FAILED) {
    return null;
  }
  if (kind > KIND_MAX) {
    fail(reader, OUT_OF_RANGE);
    return null;
  }
  if (kind === 8) {
    return { kind: 'heal-all' };
  }
  if (kind === 2) {
    const side = readMembers(reader);
    return side === null ? null : { kind: 'partition', side };
  }
  const first = readNode(reader);
  if (first === null) {
    return null;
  }
  switch (kind) {
    case 1:
      return { kind: 'isolate', node: first };
    case 3:
      return { kind: 'crash', node: first };
    case 4:
      return { kind: 'restart', node: first };
    case 5:
    case 6: {
      const amount = readNumber(reader);
      if (amount === FAILED) {
        return null;
      }
      return kind === 5
        ? { kind: 'pause', node: first, forMicros: micros(amount) }
        : { kind: 'clock-rate', node: first, partsPerMillion: amount };
    }
    default:
      break;
  }
  // 0 and 7: a link, from the first to the second.
  const second = readNode(reader);
  if (second === null) {
    return null;
  }
  if (kind === 0) {
    return { kind: 'cut-link', a: first, b: second };
  }
  const extra = readNumber(reader);
  return extra === FAILED
    ? null
    : { kind: 'slow-link', a: first, b: second, extraMicros: micros(extra) };
}

/** Never throws, whatever the text. */
export function decodeRunLink(text: string): Decoded {
  if (text.length > MAX_LINK_CHARS) {
    return refuse('a link is at most 4,600 characters');
  }
  const read = fromText(text);
  if (!read.ok) {
    return read;
  }
  const reader: Reader = { bytes: read.bytes, place: 0, problem: CUT_SHORT };

  const format = readByte(reader);
  if (format === FAILED) {
    return refuse(reader.problem);
  }
  if (format !== LINK_FORMAT) {
    return refuse('this link was made in a format this page does not read');
  }
  const engineVersion = readNumber(reader);
  const events = engineVersion === FAILED ? FAILED : readNumber(reader);
  const flags = events === FAILED ? FAILED : readByte(reader);
  if (flags === FAILED) {
    return refuse(reader.problem);
  }
  const bug = flags >>> BUG_SHIFT;
  if (events > MAX_EVENTS || flags > FLAGS_MAX || bug > PLANTED_BUGS.length) {
    return refuse(OUT_OF_RANGE);
  }
  const high = readWord(reader);
  const low = high === FAILED ? FAILED : readWord(reader);
  const fingerprint = low === FAILED ? FAILED : readWord(reader);
  const count = fingerprint === FAILED ? FAILED : readNumber(reader);
  if (count === FAILED) {
    return refuse(reader.problem);
  }
  // The bound on the loop below, before it starts.
  if (count > MAX_INTERVENTIONS) {
    return refuse(OUT_OF_RANGE);
  }

  const interventions: Intervention[] = [];
  let time = 0;
  // At most MAX_INTERVENTIONS turns.
  for (let place = 0; place < count; place += 1) {
    const difference = readNumber(reader);
    if (difference === FAILED) {
      return refuse(reader.problem);
    }
    // Whole, and not before the fault before: what checkDescription asks of the times.
    time += difference;
    if (time >= MAX_RUN_MICROS) {
      return refuse('a fault happens at a whole microsecond inside the run');
    }
    const fault = readFault(reader);
    if (fault === null) {
      return refuse(reader.problem);
    }
    interventions.push({ at: micros(time), fault });
  }
  if (reader.place < reader.bytes.length) {
    return refuse('the link has something after its end');
  }

  const description: RunDescription = {
    engineVersion,
    plantedBug: PLANTED_BUGS[bug - 1] ?? null,
    chaos: {
      messages: (flags & FLAG_MESSAGES) !== 0,
      schedule: (flags & FLAG_SCHEDULE) !== 0,
    },
    seed: { high, low },
    interventions,
  };
  const checked = checkDescription(description);
  if (!checked.ok) {
    return refuse(checked.reason);
  }
  return { ok: true, link: { description, events, fingerprint } };
}
