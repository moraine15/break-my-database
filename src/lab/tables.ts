import type { InvariantName } from '../engine/check/invariants.ts';
import type { Intervention } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import { eventText, faultText, invariantWords, seconds } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { SERVERS } from '../engine/run.ts';
import type { ClusterView, Verdict } from '../engine/run.ts';
import { highest } from '../picture/leads.ts';
import { called, capital, curly, hundredths, printed, sentence } from '../picture/words.ts';

// The Lab's tables and lists, live: the cluster, the faults, the verdict and the events, in the
// same words as the still page and the tools (print.ts), with the page's own apostrophes. The rows
// are worked out as plain data; the page fills its own table bodies and lists with them, through
// `createElement` and text.

/** How many events the events table shows: the last ones up to the moment shown. */
export const SHOWN_EVENTS = 12;

// All five rules, by name: a rule added to the checker cannot be left off the verdict.
const RULES: Record<InvariantName, null> = {
  'one-leader-per-term': null,
  'log-matching': null,
  'state-machine-safety': null,
  'leader-completeness': null,
  'acknowledged-write-kept': null,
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
    node: called(server.node),
    role: server.state,
    term: String(server.term),
    log: String(server.logLength),
    leader: server.state === 'leader',
  }));
}

/**
 * Who leads, for the status line. `leader` is by the rule in leads.ts, which leaves out a server
 * that is cut off. Such a server goes on taking itself for the leader, and the cluster table says
 * so: until another leads, the line names it (of two, the one of the latest term) and says why it
 * does not count.
 */
export function leadSaid(leader: NodeId | null, cluster: ClusterView): string {
  const term = cluster.find((server) => server.node === leader)?.term;
  if (leader !== null && term !== undefined) return `${called(leader)} leads term ${String(term)}`;
  const old = highest(cluster.filter((server) => server.state === 'leader'));
  return old === null ? 'no leader' : `${called(old)} is cut off, and no other server leads`;
}

export interface TimedRow {
  readonly at: string;
  readonly text: string;
}

/** A fault of the trace: its place among the trace's entries, and its row. */
export interface PlacedFault {
  readonly place: number;
  readonly row: TimedRow;
}

/** The faults among these trace entries, the first of which is the trace's entry number `first`. */
export function faultsAmong(events: readonly TraceEvent[], first: number): PlacedFault[] {
  const faults: PlacedFault[] = [];
  events.forEach((event, index) => {
    if (event.kind === 'fault') {
      const text = faultText(event.fault, SERVERS);
      faults.push({
        place: first + index,
        row: { text: event.applied ? text : `${text} (not applied)`, at: seconds(event.at) },
      });
    }
  });
  return faults;
}

/** The rows of the faults among the trace's first `upTo` entries, in order. */
export function rowsUpTo(faults: readonly PlacedFault[], upTo: number): TimedRow[] {
  return faults.filter(({ place }) => place < upTo).map(({ row }) => row);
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
    .map((event) => ({ at: seconds(event.at), text: curly(eventText(event, SERVERS)) }));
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

/**
 * The verdict of a moment before the first failure of its run, before the worker has said it: no
 * rule was broken yet. How many operations the check took is not known, and not said.
 */
export const HELD: Verdict = {
  violations: [],
  linearizable: { kind: 'linearizable', operations: 0, steps: 0 },
  explanation: null,
};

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
      detail: first === undefined ? null : sentence(first.detail),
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
          checked: verdict === HELD ? null : linearizable.operations,
        }
      : linearizable.kind === 'violation'
        ? {
            name: 'Answers linearizable',
            state: 'broken',
            detail: explanation === null ? null : sentence(explanation.sentence),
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
      said: printed(
        `A rule was broken: ${words}, at ${hundredths(first.at)} s. ${sentence(first.detail)}.`,
      ),
    };
  }
  if (verdict.linearizable.kind === 'violation') {
    return {
      failed: true,
      badge: 'Answers not linearizable',
      said: printed(verdict.explanation?.sentence ?? 'The answers are not linearizable.'),
    };
  }
  return { failed: false, badge: 'No rule broken so far', said: null };
}

/**
 * A table body's rows from `cells`: a header cell for the first, data cells after. A row or a cell
 * that is there already is kept and only its text changes, when it does, so that a table that is
 * filled many times a second while a run plays costs little and keeps a screen reader's place.
 */
export function fillRows(
  body: HTMLTableSectionElement,
  rows: readonly { readonly cells: readonly string[]; readonly numeric: readonly boolean[] }[],
  classOf: (index: number) => string | null = () => null,
): void {
  rows.forEach((row, index) => {
    const line = body.rows[index] ?? body.insertRow();
    const named = classOf(index) ?? '';
    if (line.className !== named) line.className = named;
    row.cells.forEach((text, place) => {
      const heads = place === 0 && row.numeric[0] !== true;
      let cell = line.cells[place];
      if (cell?.tagName !== (heads ? 'TH' : 'TD') || cell.colSpan !== 1) {
        const made = document.createElement(heads ? 'th' : 'td');
        if (heads) made.setAttribute('scope', 'row');
        if (row.numeric[place] === true) made.className = 'num';
        if (cell === undefined) line.append(made);
        else cell.replaceWith(made);
        cell = made;
      }
      if (cell.textContent !== text) cell.textContent = text;
    });
  });
  while (body.rows.length > rows.length) body.deleteRow(-1);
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
  filledWith.delete(element);
  const item = document.createElement('li');
  item.className = 'lab-none';
  item.textContent = words;
  element.replaceChildren(item);
}

/** What each list was last filled with, as text: filled with the same, it is left alone. */
const filledWith = new WeakMap<HTMLElement, string>();
function holds(list: HTMLElement, rows: unknown): boolean {
  const said = JSON.stringify(rows);
  if (filledWith.get(list) === said) return true;
  filledWith.set(list, said);
  return false;
}

/** The faults list, or one line saying there is none yet. */
export function fillFaults(list: HTMLElement, rows: readonly TimedRow[]): void {
  if (holds(list, rows)) return;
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
  if (holds(list, rows)) return;
  list.replaceChildren(
    ...rows.map((row) => {
      const item = document.createElement('li');
      if (row.broken) item.className = 'is-broken';
      const state = span('', 'lab-state');
      if (row.checked !== null) {
        const checked = span('', 'lab-checked');
        checked.append(span(String(row.checked), 'num'), ' checked');
        // A space of its own: without it a reader hears one word, "checkedheld".
        state.append(checked, ' ');
      }
      state.append(row.state);
      item.append(span(row.name), state);
      if (row.detail !== null) item.append(span(row.detail, 'lab-detail'));
      return item;
    }),
  );
}
