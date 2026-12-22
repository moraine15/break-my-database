import type { InvariantName } from '../engine/check/invariants.ts';
import type { Intervention } from '../engine/kernel/faults.ts';
import type { Micros } from '../engine/kernel/units.ts';
import { eventText, faultText, invariantWords, seconds } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import type { ClusterView, Verdict } from '../engine/run.ts';

// The Lab's tables and lists, live: the cluster, the faults, the verdict and the events, in the
// same words as the still page and the tools (print.ts). The rows are worked out as plain data;
// the page fills its own table bodies and lists with them, through `createElement` and text.

/** How many events the events table shows: the last ones up to the moment shown. */
export const SHOWN_EVENTS = 12;
const SERVERS = 5;

// All five rules, by name: a rule added to the checker cannot be left off the verdict.
const RULES: Record<InvariantName, null> = {
  'one-leader-per-term': null,
  'log-matching': null,
  'state-machine-safety': null,
  'leader-completeness': null,
  'acknowledged-write-kept': null,
};

const name = (node: number) => `n${String(node + 1)}`;
const capital = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
/** A time to the hundredth that has passed: 4120500 is "4.12". */
export const hundredths = (time: number): string => {
  const counted = Math.floor(time / 10_000);
  return `${String(Math.floor(counted / 100))}.${String(counted % 100).padStart(2, '0')}`;
};

export interface ClusterRow {
  readonly node: string;
  readonly role: string;
  readonly term: string;
  readonly log: string;
  readonly leader: boolean;
}

export function clusterRows(cluster: ClusterView): ClusterRow[] {
  return cluster.map((server) => ({
    node: name(server.node),
    role: server.state,
    term: String(server.term),
    log: String(server.logLength),
    leader: server.state === 'leader',
  }));
}

export interface TimedRow {
  readonly at: string;
  readonly text: string;
}

/** The faults among the first `upTo` trace entries, in order. */
export function faultRows(trace: readonly TraceEvent[], upTo: number): TimedRow[] {
  const rows: TimedRow[] = [];
  // At most the trace's length: the page holds a run's trace, 60,000 events' worth at most.
  for (const event of trace.slice(0, upTo)) {
    if (event.kind === 'fault') {
      const text = faultText(event.fault, SERVERS);
      rows.push({ text: event.applied ? text : `${text} (not applied)`, at: seconds(event.at) });
    }
  }
  return rows;
}

/**
 * The faults asked for at the moment `now` that the run has not reached yet: a fault takes effect
 * a microsecond after it is asked for, so one asked while the run rests is not in its trace until
 * the run goes on. From the run's description (its link), whose faults are in time order.
 */
export function dueRows(asked: readonly Intervention[], now: Micros): TimedRow[] {
  return asked
    .filter((intervention) => intervention.at === now + 1)
    .map((intervention) => ({
      text: faultText(intervention.fault, SERVERS),
      at: seconds(intervention.at),
    }));
}

/** The last SHOWN_EVENTS of the first `upTo` trace entries. */
export function eventRows(trace: readonly TraceEvent[], upTo: number): TimedRow[] {
  const end = Math.max(0, Math.min(upTo, trace.length));
  return trace
    .slice(Math.max(0, end - SHOWN_EVENTS), end)
    .map((event) => ({ at: seconds(event.at), text: eventText(event, SERVERS) }));
}

export interface VerdictRow {
  readonly name: string;
  /** "held", "broken at 4.120500 s", "broken" or "not decided within the budget". */
  readonly state: string;
  /** What broke, in the checker's words. */
  readonly detail: string | null;
  readonly broken: boolean;
  /** How many operations the answers' check took, when it held. */
  readonly checked: number | null;
}

/** What a rule's row says before the run has a verdict: nothing about it is known yet. */
const UNCHECKED = 'not checked yet';

/**
 * Each rule, held or broken at its first violation, then the answers' check; with no verdict yet,
 * every row is not checked yet.
 */
export function verdictRows(verdict: Verdict | null): VerdictRow[] {
  const names = [
    ...(Object.keys(RULES) as InvariantName[]).map((rule) => capital(invariantWords(rule))),
    'Answers linearizable',
  ];
  if (verdict === null) {
    return names.map((named) => ({
      name: named,
      state: UNCHECKED,
      detail: null,
      broken: false,
      checked: null,
    }));
  }
  const rules = (Object.keys(RULES) as InvariantName[]).map((rule): VerdictRow => {
    const first = verdict.violations.find((violation) => violation.invariant === rule);
    return {
      name: capital(invariantWords(rule)),
      state: first === undefined ? 'held' : `broken at ${seconds(first.at)} s`,
      detail: first?.detail ?? null,
      broken: first !== undefined,
      checked: null,
    };
  });
  const { linearizable, explanation } = verdict;
  const answers: VerdictRow =
    linearizable.kind === 'linearizable'
      ? {
          name: 'Answers linearizable',
          state: 'held',
          detail: null,
          broken: false,
          checked: linearizable.operations,
        }
      : linearizable.kind === 'violation'
        ? {
            name: 'Answers linearizable',
            state: 'broken',
            detail: explanation?.sentence ?? null,
            broken: true,
            checked: null,
          }
        : {
            name: 'Answers linearizable',
            state: 'not decided within the budget',
            detail: null,
            broken: false,
            checked: null,
          };
  return [...rules, answers];
}

/**
 * The verdict in a few words for the badge beside the run's name, and in a sentence to announce,
 * when it failed: the first rule broken, or else the explanation of the answers.
 */
export function verdictSaid(verdict: Verdict | null): {
  readonly failed: boolean;
  readonly badge: string;
  readonly said: string | null;
} {
  if (verdict === null) {
    return { failed: false, badge: 'Not checked yet', said: null };
  }
  const first = verdict.violations[0];
  if (first !== undefined) {
    const words = invariantWords(first.invariant);
    return {
      failed: true,
      badge: `Rule broken: ${words}`,
      said: `A rule was broken: ${words}, at ${hundredths(first.at)} s. ${first.detail}.`,
    };
  }
  if (verdict.linearizable.kind === 'violation') {
    return {
      failed: true,
      badge: 'Answers not linearizable',
      said: verdict.explanation?.sentence ?? 'The answers are not linearizable.',
    };
  }
  return { failed: false, badge: 'No rule broken so far', said: null };
}

/** A table body's rows, made again from `cells`: a header cell for the first, data cells after. */
export function fillRows(
  body: HTMLTableSectionElement,
  rows: readonly { readonly cells: readonly string[]; readonly numeric: readonly boolean[] }[],
  classOf: (index: number) => string | null = () => null,
): void {
  body.replaceChildren(
    ...rows.map((row, index) => {
      const line = document.createElement('tr');
      const named = classOf(index);
      if (named !== null) line.className = named;
      row.cells.forEach((text, place) => {
        const cell = document.createElement(place === 0 && row.numeric[0] !== true ? 'th' : 'td');
        if (cell.tagName === 'TH') cell.setAttribute('scope', 'row');
        if (row.numeric[place] === true) cell.className = 'num';
        cell.textContent = text;
        line.append(cell);
      });
      return line;
    }),
  );
}

/** The cluster table's body. */
export function fillCluster(body: HTMLTableSectionElement, cluster: ClusterView): void {
  const rows = clusterRows(cluster);
  fillRows(
    body,
    rows.map((row) => ({
      cells: [row.node, row.role, row.term, row.log],
      numeric: [false, false, true, true],
    })),
    (index) => (rows[index]?.leader === true ? 'is-leader' : null),
  );
}

/** The events table's body. */
export function fillEvents(body: HTMLTableSectionElement, rows: readonly TimedRow[]): void {
  fillRows(
    body,
    rows.map((row) => ({ cells: [row.at, row.text], numeric: [true, false] })),
  );
}

/** A span of text, with a class if it has one. */
function span(text: string, className: string | null = null): HTMLSpanElement {
  const element = document.createElement('span');
  if (className !== null) element.className = className;
  element.textContent = text;
  return element;
}

/** A table body or a list that waits for the run: one line, across it, saying so. */
export function fillWaiting(element: HTMLElement): void {
  const words = 'Waiting for the run';
  if (element instanceof HTMLTableSectionElement) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = element.parentElement?.querySelectorAll('thead th').length ?? 1;
    cell.className = 'lab-none';
    cell.textContent = words;
    row.append(cell);
    element.replaceChildren(row);
    return;
  }
  const item = document.createElement('li');
  item.className = 'lab-none';
  item.textContent = words;
  element.replaceChildren(item);
}

/** The faults list, or one line saying there is none yet. */
export function fillFaults(list: HTMLElement, rows: readonly TimedRow[]): void {
  if (rows.length === 0) {
    const item = document.createElement('li');
    item.className = 'lab-none';
    item.append(span('None so far'));
    list.replaceChildren(item);
    return;
  }
  list.replaceChildren(
    ...rows.map((row) => {
      const item = document.createElement('li');
      item.append(span(row.text), span(`${row.at}\u00a0s`, 'num'));
      return item;
    }),
  );
}

/** The verdict's list: a rule a row, its state beside it, and what broke under it. */
export function fillVerdict(list: HTMLElement, rows: readonly VerdictRow[]): void {
  list.replaceChildren(
    ...rows.map((row) => {
      const item = document.createElement('li');
      if (row.broken) item.className = 'is-broken';
      const state = span('', 'lab-state');
      if (row.checked !== null) {
        const checked = span('', 'lab-checked');
        checked.append(span(String(row.checked), 'num'), ' checked');
        state.append(checked);
      }
      state.append(row.state);
      item.append(span(row.name), state);
      if (row.detail !== null) item.append(span(row.detail, 'lab-detail'));
      return item;
    }),
  );
}
