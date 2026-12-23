import type { Operation } from '../engine/clients/history.ts';
import { micros } from '../engine/kernel/units.ts';
import type { Micros } from '../engine/kernel/units.ts';
import { encodeRunLink } from '../engine/record/link.ts';
import { opText, resultText, seconds, seedText } from '../engine/record/print.ts';
import { createRun, SERVERS } from '../engine/run.ts';
import type { RunDescription } from '../engine/run.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import { STRETCH } from '../lab/first-screen.ts';
import { caption, picture } from '../picture/model.ts';
import type { Picture } from '../picture/model.ts';
import { curly } from '../picture/words.ts';
import { recordedRun } from './recorded-run.ts';
import type { RecordedRun } from './recorded-run.ts';

// What the build works out for the method page: the recorded run beside the railway's timetable,
// and a history of four operations in which one answer cannot be explained.

const TENTH = 100_000;
const MILLISECOND = 1_000;

export interface RecordedPicture {
  readonly seed: string;
  readonly title: string;
  /** What the window shows, in the words of every page that shows this run. */
  readonly said: string;
  /** What the five rules and the checker said of the whole recording. */
  readonly checks: string;
  readonly picture: Picture;
  readonly from: Micros;
  /** The Lab with this run in it, stopped where the picture starts. */
  readonly href: string;
}

/** The pages have words for a recording in which every check held, and for no other. */
function checksOf({ trace, linearizable }: RecordedRun): string {
  if (trace.some(({ kind }) => kind === 'violation') || linearizable.kind !== 'linearizable') {
    throw new Error('the pages say that every check held in the recorded run, and one did not');
  }
  return 'No acknowledged write lost in this run, and one order explains every answer.';
}

/**
 * The recorded run as the home page and the method page draw it, from the tenth of a second before
 * the leader is cut off, for as long as the live picture shows (first-screen.ts): the cut, the
 * election and the first answers after it.
 */
export function recordedPicture(): RecordedPicture {
  const run = recordedRun();
  const from = micros(Math.floor((run.cutAt - TENTH) / TENTH) * TENTH);
  const to = micros(from + STRETCH);
  const seed = seedText(run.description.seed);
  const tenths = (time: number): string => (time / (10 * TENTH)).toFixed(1);

  const start = createRun(run.description, { trace: false });
  start.runUntil(from);
  const link = {
    description: run.description,
    events: start.events(),
    fingerprint: start.fingerprint(),
  };
  return {
    seed,
    title: `The trace of run ${seed}, from ${tenths(from)}\u00a0s to ${tenths(to)}\u00a0s`,
    said: caption(run, { from, to }),
    checks: checksOf(run),
    picture: picture(run.trace, SERVERS, { from, to, heartbeats: false }),
    from,
    href: `/lab#r=${encodeRunLink(link)}`,
  };
}

/** One operation as a row of the table: times in seconds, with every digit the trace prints. */
export interface HistoryRow {
  readonly client: string;
  readonly asked: string;
  readonly operation: string;
  readonly answered: string;
  readonly answer: string;
}

export interface WorkedHistory {
  /**
   * The write of the old value, the write of the new one, a read that may see the old value, and
   * one that may not.
   */
  readonly rows: readonly HistoryRow[];
  /** The one key they are all on. */
  readonly key: string;
  /** Who wrote the new value. */
  readonly writer: string;
  readonly old: string;
  /** The checker's explanation, with the page's apostrophes. */
  readonly sentence: string;
}

/**
 * The stale read of the known run of "trust the clock", with the operations it takes to see that it
 * is one. The page's sentences around the table hold for this story only, so the build stops when
 * the run no longer tells it.
 */
export function workedHistory(
  description: RunDescription = KNOWN_RUNS['trust-the-clock'].description,
): WorkedHistory {
  function must<T>(found: T | null | undefined, what: string): T {
    if (found === null || found === undefined) {
      throw new Error(`the worked history of the method page: its run has no ${what}`);
    }
    return found;
  }
  const run = createRun(description, { trace: false });
  // Ends by itself: 120 simulated seconds or 60,000 events.
  while (run.step());
  const { violations, explanation } = run.verdict();
  const { shape, sentence } = must(explanation, 'answer that no order explains');
  must(shape === 'stale-read' ? shape : null, 'stale read');
  must(violations.length === 0 ? true : null, 'end without a broken rule');

  const operations = run.operations();
  const client = ({ client: node }: Operation): string => `c${String(node - SERVERS + 1)}`;
  const answeredAt = ({ completedAt }: Operation): string =>
    completedAt === null ? '' : seconds(completedAt);
  const [, reader, key, old, heard, writer, value, acknowledged] = must(
    /^(c\d) read (\w) = (\d+) at ([\d.]+) s, after (c\d)'s write of \w = (\d+) had been acknowledged at ([\d.]+) s\.$/.exec(
      sentence,
    ),
    `explanation of the form the page tells: "${sentence}"`,
  );
  const write = (of: string | undefined): Operation =>
    must(
      operations.find(({ op }) => op.kind === 'write' && op.key === key && String(op.value) === of),
      `write of ${String(of)}`,
    );
  const reads = operations.filter(
    ({ op, result }) =>
      op.kind === 'read' &&
      op.key === key &&
      result?.kind === 'read' &&
      String(result.value) === old,
  );

  const oldWrite = write(old);
  const newWrite = write(value);
  const done = must(newWrite.completedAt, 'answer to the write of the new value');
  must(
    client(newWrite) === writer && answeredAt(newWrite) === acknowledged ? true : null,
    'write that the explanation names',
  );
  const staleRead = must(
    reads.find((read) => client(read) === reader && answeredAt(read) === heard),
    'read that the explanation names',
  );
  // Nothing about the order of time explains it: it was asked once the new value was acknowledged.
  must(staleRead.invokedAt > done ? true : null, 'read asked after the write was answered');
  // The last read of the old value that the write of the new one can still come after.
  const goodRead = must(
    reads.findLast(({ completedAt }) => completedAt !== null && completedAt < done),
    'read of the old value while the new one was being written',
  );

  return {
    rows: [oldWrite, newWrite, goodRead, staleRead].map((operation) => ({
      client: client(operation),
      asked: seconds(operation.invokedAt),
      operation: opText(operation.op),
      answered: answeredAt(operation),
      answer: resultText(must(operation.result, 'answer to an operation of the table')),
    })),
    key: must(key, 'key'),
    writer: must(writer, 'writer'),
    old: must(old, 'old value'),
    sentence: curly(sentence),
  };
}

/** How long the server that forgets its vote is down in its known run, in milliseconds. */
export function downFor(): string {
  const [crash, restart] = KNOWN_RUNS['forget-the-vote'].description.interventions;
  if (crash?.fault.kind !== 'crash' || restart?.fault.kind !== 'restart') {
    throw new Error('the known run of "forget-the-vote" is not a crash and a restart');
  }
  return ((restart.at - crash.at) / MILLISECOND).toFixed(1);
}
