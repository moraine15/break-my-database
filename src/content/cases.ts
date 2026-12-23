import type { InvariantName } from '../engine/check/invariants.ts';
import type { PlantedBug } from '../engine/raft/bugs.ts';

// The eight cases: for each planted bug, the words of its page and where its code stands. {{name}}
// in a sentence is a value of the bug's known run, which src/build/cases.ts replays and reads: none
// is written here. The build stops if it finds no value for one, or if the run no longer does what
// the sentence around it says. The code is named by the text of its lines, so the page shows the
// real source however far the lines move.
//
// Sections and figures are those of the Raft paper (Ongaro and Ousterhout, "In Search of an
// Understandable Consensus Algorithm (Extended Version)").

/** A piece of a source file, as its first and its last line say, spaces at the start left out. */
export interface Excerpt {
  readonly file: 'src/engine/raft/step.ts' | 'src/engine/kv/sessions.ts';
  /**
   * Text that stands in the file once. Where one line stands there several times, it is given with
   * the lines after it (`first`) or before it (`last`).
   */
  readonly first: string;
  readonly last: string;
  /**
   * The lines the bug changes, beside those whose code names it: each stands in the excerpt once.
   */
  readonly changed?: readonly string[];
}

export interface Case {
  /** The case's name, as its page's headline. */
  readonly title: string;
  /** What goes wrong, in one line, for the list of all eight. */
  readonly line: string;
  /** The mistake alone, in as few words, for its card on the home page. */
  readonly card: string;
  readonly meta: { readonly title: string; readonly description: string };
  /** The rule its known run breaks first, or the checker where every rule holds to the end. */
  readonly caughtBy: InvariantName | 'checker';
  /** The mistake in one sentence. */
  readonly lead: string;
  readonly consequence: string;
  /** What the picture shows, in seconds of the run. */
  readonly window: { readonly from: number; readonly to: number };
  /** How much of the run is drawn as a strip over the picture, where its story is longer. */
  readonly strip?: { readonly from: number; readonly to: number };
  readonly caption: string;
  readonly code: readonly [Excerpt, ...Excerpt[]];
  readonly difference: string;
  /** Where the rest of the mistake is, if the excerpts are not all of it. */
  readonly rest?: { readonly text: string; readonly file: string };
  readonly paper: string;
  /** What catches it, and why nothing else does. */
  readonly catches: string;
  /** How its known run was found. */
  readonly found: string;
}

/**
 * How many seeds of random faults the hunt tried for each of the three bugs it did not find
 * (src/engine/search/known.ts and the README say the same): a measurement, not a value of a run.
 */
export const SEEDS_WITHOUT_A_FAILURE = 5_000;
/** The engine they were tried on: another one has to be tried again (tests/site/method.test.ts). */
export const SEEDS_TRIED_ON_ENGINE = 1;

/**
 * At how many faults the hunt of today stops for "read from memory", whose known run was cut down
 * by an earlier version (src/engine/search/known.ts). tests/site/hunts.test.ts runs that hunt.
 */
export const FAULTS_LEFT_TODAY = 4;

/**
 * Beside the way to the Lab, where the mistake shows in the run before the picture's failure, which
 * is the one the checker names when the whole run is over.
 */
export const SHOWS_EARLIER =
  'In this run the mistake shows before the picture too, first at {{first}}\u00a0s. The Lab opens just before that.';

/** Where a leader takes a read: answered at once, or put in the log like a write. */
const A_READ_ARRIVES: Excerpt = {
  file: 'src/engine/raft/step.ts',
  first: "if (request.op.kind === 'read' && readsFromMemory(server, clock)) {",
  last: 'const committed = commit({ ...server, log, matchIndex }, effects);\nreplicate(committed, clock, effects);\nreturn committed;',
  changed: [
    "if (request.op.kind === 'read' && readsFromMemory(server, clock)) {",
    'const { result } = applyOp(server.machine.store, request.op);',
    "effects.push({ kind: 'answer', client, number: request.number, result, index: null });",
    'return server;',
    '}',
  ],
};

export const cases: Readonly<Record<PlantedBug, Case>> = {
  'vote-for-anyone': {
    title: 'Vote for anyone',
    line: 'A server votes without comparing logs, and a leader is elected that lacks committed writes.',
    card: 'A server votes for a candidate without comparing logs.',
    meta: {
      title: 'Vote for anyone: a planted Raft bug · Break My Database',
      description:
        'What happens when a Raft server votes without comparing logs: a server that missed the last writes is elected and erases them. A run that shows it.',
    },
    caughtBy: 'leader-completeness',
    lead: 'A server grants its vote without checking that the candidate’s log is as up to date as its own.',
    consequence:
      'A server that was cut off misses the writes made while it was away. With this bug the others elect it anyway. It then makes their logs match its own, and writes that clients were told had succeeded are erased.',
    window: { from: 7.2, to: 7.4 },
    caption:
      '{{old}} is cut off at {{cut}}\u00a0s with {{old.log}} entries in its log. Back at {{heal}}\u00a0s, it asks for votes and gets one from each of the other four, whose logs are longer. At {{leads}}\u00a0s it leads term {{term}} without the entry at position {{lost}}: {{writer}}’s write of {{write}}, acknowledged at {{acked}}\u00a0s.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first:
          "// 5.4.1: a vote goes only to a log at least as up to date as the voter's own. A later last",
        last: '(message.lastLogTerm === lastTerm && message.lastLogIndex >= last);',
      },
    ],
    difference:
      'The correct test compares the last entries of the two logs. The bug’s guard comes first in the same test and is true for every candidate, so the comparison no longer matters.',
    paper:
      'Section 5.4.1 has a voter refuse a candidate whose log is less up to date than its own. The later last term wins; with equal terms, the longer log.',
    catches:
      'The rule “leader completeness” catches it first: a leader must hold every entry committed in an earlier term. Within {{after}}\u00a0ms two more rules break, and the checker also finds an answer it cannot explain.',
    found:
      'The hunt runs seed after seed with random faults. It found this one at seed {{found.seeds}}, then cut the run down to {{faults}}: the cut and its repair.',
  },

  'count-old-terms': {
    title: 'Count old terms',
    line: 'A leader counts copies of an old entry, calls it committed, and the next leader erases it.',
    card: 'A leader commits an entry of an earlier term by counting its copies.',
    meta: {
      title: 'Count old terms: a planted Raft bug · Break My Database',
      description:
        'Figure 8 of the Raft paper as a run you can replay: a leader commits an old entry by counting its copies, and the next leader erases it.',
    },
    caughtBy: 'leader-completeness',
    lead: 'A leader treats an entry of an earlier term as committed once three of the five servers store it.',
    consequence:
      'An entry stored on three servers looks settled, but a server that never had it can still win the next election if its last entry is from a later term. The old leader has already applied the entry by then. The new one replaces it, and the two copies of the data no longer come from the same requests.',
    window: { from: 12.6, to: 13.35 },
    caption:
      '{{old}}, cut off since {{cut}}\u00a0s, holds entries of term {{old.term}} that it never committed. Reconnected and elected again, it copies {{batch}} of them to {{r1}} and {{r2}} and commits them at {{commits}}\u00a0s. It is cut off again. {{new}}, whose last entry is from term {{new.last}}, wins term {{term}} at {{leads}}\u00a0s without them.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first:
          '// 5.4.2: an entry of an earlier term is never committed by counting copies of it. It commits',
        last: 'return applyUpTo(leader, highest, effects);',
      },
    ],
    difference:
      'The correct leader looks at the term of the highest entry that three servers hold and commits only if it is its own. With the bug, that test is skipped and the count alone decides.',
    paper:
      'Section 5.4.2 says that only entries of the leader’s current term are committed by counting copies; older ones are committed along with them. Figure 8 shows an old entry held by a majority and still overwritten.',
    catches:
      'The rule “leader completeness” catches it first. No client had been told that these entries succeeded, so the checker finds an order for every answer in this run.',
    found:
      'This run was aimed by hand. Random faults showed no failure in {{hunt.limit}} seeds. A leader sends at most {{batch.max}} entries in one message, so a server must lack at least that many old ones for a message to carry none of the new term. Then a server without those entries must win an election before three servers hold an entry of the new term. Here {{old}} is cut off for {{away}}\u00a0s to collect them.',
  },

  'forget-the-vote': {
    title: 'Forget the vote',
    line: 'A server crashes, forgets its vote and votes again, so one term has two leaders.',
    card: 'A vote is not saved, so a crash erases it and the server can vote again.',
    meta: {
      title: 'Forget the vote: a planted Raft bug · Break My Database',
      description:
        'A Raft server crashes 1 microsecond after voting, comes back without its vote and votes again. One term gets two leaders. A run you can replay.',
    },
    caughtBy: 'one-leader-per-term',
    lead: 'A server does not save its vote, so after a crash it can vote a second time in the same term.',
    consequence:
      'Raft numbers its elections, and each number, a term, may have one leader. A server that votes twice in a term can give it two. Both then take requests under the same term, and a follower cannot tell their messages apart by it.',
    window: { from: 0.15, to: 0.172 },
    caption:
      '{{a}} and {{b}} both ask for votes in term {{term}}. {{voter}} votes for {{a}} at {{vote1}}\u00a0s and crashes. It restarts {{down}}\u00a0ms later, and {{b}}’s request reaches it: it votes again. {{a}} leads at {{leads1}}\u00a0s and {{b}} at {{leads2}}\u00a0s, in the same term.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first:
          '// Planted bug "forget-the-vote" breaks 5.2 and Figure 2: it saves the term and not the vote.',
        last: 'const saved: Saved = { term: next.term, votedFor, log: next.log };',
      },
    ],
    difference:
      'Both versions write to disk before they answer. The correct one writes the term, the vote and the log; the bug writes an empty vote in its place.',
    paper:
      'Section 5.2 allows each server one vote per term. Figure 2 lists that vote among the state that must be on stable storage before a server answers.',
    catches:
      'The rule “one leader per term” catches it at the moment the second leader is elected. The checker finds an order for every answer in this run, so only the rule sees it here.',
    // Almost never: in 32 of the schedules of seeds 1 to 5,000 (tests/engine/kernel/chaos.test.ts).
    found:
      'This run was aimed by hand. Random faults showed no failure in {{hunt.limit}} seeds. The server has to be back while the second request is still on its way, a few milliseconds, and the random schedule almost never brings a crashed server back within a second.',
  },

  'answer-before-saving': {
    title: 'Answer before saving',
    line: 'Followers confirm writes that are not on disk yet, and three crashes erase them.',
    card: 'A follower confirms new entries before they are safe on its disk.',
    meta: {
      title: 'Answer before saving: a Raft bug · Break My Database',
      description:
        'Raft followers confirm new entries before they are safe on disk. After three crashes, the first acknowledged write is on two of five servers.',
    },
    caughtBy: 'acknowledged-write-kept',
    lead: 'A follower tells the leader that it has new entries before they are safe on its disk.',
    consequence:
      'The leader counts three copies and tells the client that the write is done. If a follower then crashes, its copy is gone, because it was never made safe. After enough crashes, a write that was acknowledged is no longer held by three servers.',
    window: { from: 13.15, to: 13.2 },
    strip: { from: 0, to: 24 },
    caption:
      '{{leader}} leads from {{leads}}\u00a0s to the end. {{d1}} crashes at {{t1}}\u00a0s, {{d2}} at {{t2}}\u00a0s and {{d3}} at {{t3}}\u00a0s, and each loses its whole log. {{writer}}’s write of {{write}}, acknowledged at {{acked}}\u00a0s, is then held by {{left}} only.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first:
          '// Planted bug "answer-before-saving" breaks Figure 2: a follower\'s new entries are written but',
        last: "return { server: next, effects: [{ kind: 'save', saved, safe }, ...effects] };",
        changed: [
          "input.kind !== 'message' ||",
          "input.message.kind !== 'append-entries' ||",
          'next.term !== server.term ||',
          'next.votedFor !== server.votedFor;',
        ],
      },
    ],
    difference:
      'The correct code marks every save as safe, and the simulator flushes it to disk before any message of that step leaves. With the bug, new entries are written without the flush unless the term or the vote changed too.',
    paper:
      'Figure 2 lists the log among the state that is updated on stable storage before a server responds.',
    catches:
      'The rule “acknowledged write kept” catches it at the third crash: a write a client was told about must stay with three of the five servers. In this run no server comes back, so no client is given a wrong answer and the checker finds nothing.',
    found:
      'The hunt runs seed after seed with random faults. It found this one at seed {{found.seeds}}, then cut the run down to {{faults}}, the three crashes.',
  },

  'keep-the-wrong-tail': {
    title: 'Keep the wrong tail',
    line: 'A follower keeps its own entries where the leader’s log has others, and applies them.',
    card: 'A follower keeps its own entry where the leader’s log has another.',
    meta: {
      title: 'Keep the wrong tail: a planted Raft bug · Break My Database',
      description:
        'A Raft follower keeps its own log entries where the leader has others, then applies them. Its copy of the data no longer matches. A run you can replay.',
    },
    caughtBy: 'state-machine-safety',
    lead: 'Where its log and the leader’s disagree, a follower keeps its own entries instead of deleting them.',
    consequence:
      'The follower reports that its log matches the leader’s, and it does not. It applies requests that the others never applied, in place of the ones they did. From then on its copy of the data is a different one, and it would answer from that copy if it were elected.',
    window: { from: 11.2, to: 13.2 },
    caption:
      '{{old}} leads term {{old.term}} and is paused at {{pause}}\u00a0s; {{new}} wins term {{term}} at {{leads}}\u00a0s. At {{resume}}\u00a0s {{old}} resumes, still taking itself for the leader, and adds {{own}} waiting requests to its log. {{new}}’s entries for the same positions arrive in the same instant. {{old}} keeps its own and applies one at position {{lost}}.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first:
          '// 5.3: an entry the log already holds with the same term is the same entry, so it stays, and',
        last: 'log = append(log, entry);\n}',
      },
    ],
    difference:
      'The correct code compares the terms of the two entries at each position. If they differ, it cuts its own log there and takes the leader’s entries. With the bug it treats every position it already holds as a match.',
    paper:
      'Section 5.3 has the leader make its followers’ logs copies of its own. Figure 2 gives the step: delete the conflicting entry and all that follow it.',
    catches:
      'The rule “state machine safety” catches it first: no two servers may apply different requests at one position. “Log matching” breaks in the same instant. The checker finds an order for every answer in this run.',
    found:
      'The hunt runs seed after seed with random faults. It found this one at seed {{found.seeds}}, then cut the run down to {{faults}} on a network that still loses, doubles and delays messages.',
  },

  'read-from-memory': {
    title: 'Read from memory',
    line: 'A leader that was replaced without knowing it goes on answering reads with old values.',
    card: 'A leader answers a read without confirming that it still leads.',
    meta: {
      title: 'Read from memory: a planted Raft bug · Break My Database',
      description:
        'A Raft leader that was replaced keeps answering reads from its own memory. Every internal rule holds, and a client still reads an old value.',
    },
    caughtBy: 'checker',
    lead: 'A leader answers a read from its own copy of the data without confirming that it still leads.',
    consequence:
      'A leader that is cut off does not know that the others have elected a new one. With this bug it goes on answering reads, and a client can be told a value that another client has already replaced.',
    window: { from: 80.79, to: 80.94 },
    caption:
      '{{old}} and {{with}} have been cut off since {{cut}}\u00a0s, and {{new}} has led since {{leads}}\u00a0s. {{writer}} writes {{write}} through {{new}} and is told so at {{acked}}\u00a0s. {{reader}} then asks {{old}}, which still takes itself for the leader and answers with {{seen}}.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first: 'function readsFromMemory(leader: Server, clock: Micros): boolean {',
        last: 'return true;\n}',
        changed: ['return true;', '}'],
      },
      A_READ_ARRIVES,
    ],
    difference:
      'In the correct code a read goes into the log like a write and is answered once three servers hold it, which a leader that is cut off cannot achieve. With the bug the leader answers at once and nothing is written down.',
    paper:
      'Section 8 says that a leader must check whether it has been deposed before it answers a read. The paper does it by exchanging heartbeats with a majority; this database sends the read through the log.',
    catches:
      'Only the checker sees it. The five rules compare terms, logs, commit positions and acknowledged writes, and a read answered from memory leaves no mark on any of them.',
    found:
      'The hunt runs seed after seed with random faults. It found this one at seed {{found.seeds}}. Cut down, the run here has {{faults}}, the split, on a network that still loses, doubles and delays messages. An earlier version of the hunt went that way; today’s stops at {{found.today}}, where no single fault can be left out.',
  },

  'trust-the-clock': {
    title: 'Trust the clock',
    line: 'A read lease outlives its promise when the servers’ clocks drift far apart.',
    card: 'A leader answers reads under a time lease that fails when the clocks drift too far apart.',
    meta: {
      title: 'Trust the clock: a planted Raft bug · Break My Database',
      description:
        'A Raft read lease that holds while clocks agree. In this run the leader’s clock slows, and it answers a read after a new leader has taken writes.',
    },
    caughtBy: 'checker',
    lead: 'A leader answers reads under a time lease, which fails when the servers’ clocks drift too far apart.',
    consequence:
      'The lease is a real shortcut. When a majority has heard from the leader, those servers promise not to vote for another for {{promise}}\u00a0ms, and for {{lease}}\u00a0ms the leader answers reads without asking again. Where the clocks drift far enough apart, its {{lease}}\u00a0ms outlast their {{promise}}, and it can answer from old data after a new leader has taken writes.',
    window: { from: 1.98, to: 2.32 },
    caption:
      'At {{fault}}\u00a0s {{old}}’s clock drops to a quarter of true speed and it is cut off, so its lease of {{lease}}\u00a0ms lasts {{stretched}}. {{new}} wins at {{leads}}\u00a0s and acknowledges {{writer}}’s write of {{write}} at {{acked}}\u00a0s. At {{heard}}\u00a0s {{reader}} hears the old value, {{seen}}, from {{old}}.',
    code: [
      {
        file: 'src/engine/raft/step.ts',
        first: 'function readsFromMemory(leader: Server, clock: Micros): boolean {',
        last: 'termAt(leader.log, leader.commitIndex) === leader.term\n);\n}',
        changed: [
          'clock < leader.leaseUntil &&',
          'termAt(leader.log, leader.commitIndex) === leader.term',
        ],
      },
      A_READ_ARRIVES,
    ],
    difference:
      'The correct code sends every read through the log. The lines here let a leader answer at once while its lease runs. They are not the whole difference: the lease keeps its books at six other places in the same file.',
    rest: { text: 'See all seven in step.ts', file: 'src/engine/raft/step.ts' },
    paper:
      'Section 8 says that heartbeats could serve as a lease for reads, and that this would rely on timing for safety: it assumes that the clocks never differ by more than a bound.',
    catches:
      'Only the checker sees it. The new leader is elected by the rules and every log is as it should be. The only thing wrong is an answer given from memory, and no rule looks at answers to reads.',
    found:
      'This run was aimed by hand. Random faults showed no failure in {{hunt.limit}} seeds. They would have to set the clocks far enough apart and let a new leader win while the old one’s lease still runs, and they never slow a clock below half speed or run one faster than twice.',
  },

  'apply-twice': {
    title: 'Apply twice',
    line: 'A change succeeds, its answer is lost, and the retry is told that it failed.',
    card: 'A retried request is not recognised, so it can be applied twice.',
    meta: {
      title: 'Apply twice: a planted Raft bug · Break My Database',
      description:
        'A change succeeds, its answer is lost, and the retry is applied again. The client is told that its change failed. Every internal rule holds.',
    },
    caughtBy: 'checker',
    lead: 'The database does not recognise a request it has already applied, so a retry can be applied a second time.',
    consequence:
      'When an answer is lost, a client can only ask again. With this bug the second request is carried out like a new one. A repeated write can put an old value back over a newer one, and a repeated “change x from this to that” can fail because the first one worked.',
    window: { from: 66.14, to: 66.39 },
    caption:
      '{{client}} asks {{leader}} at {{asked}}\u00a0s to change x from {{from.value}} to {{to.value}}. It is done, but the answer is lost on the way. After {{timeout}}\u00a0ms {{client}} asks again, and at {{told}}\u00a0s hears that the change did not happen. {{reader}} reads {{to.value}} at {{heard}}\u00a0s.',
    code: [
      {
        file: 'src/engine/kv/sessions.ts',
        first: 'const last = machine.sessions[client];',
        last: 'return { machine: { store: applied.store, sessions }, result: applied.result };',
        changed: ['if (once && last !== undefined && number <= last.number) {'],
      },
      {
        file: 'src/engine/raft/step.ts',
        first: 'const { client, number, op } = entry.command;',
        last: "const applied = applyRequest(machine, client, number, op, server.bug !== 'apply-twice');",
      },
    ],
    difference:
      'Clients number their requests. The correct code remembers the last number it applied for each client and its answer, and gives that answer to a retry. With the bug it never looks at the number.',
    paper:
      'Section 8 gives each request a serial number. The state machine remembers the latest one for each client with its answer, and does not run it a second time.',
    catches:
      'Only the checker sees it. In the correct database too, a retry can stand in the log twice, and here every server applies the same log in the same way. The rules compare logs, and no log is wrong.',
    found:
      'The hunt runs seed after seed with random faults. It found this one at seed {{found.seeds}}, then cut the run down to {{faults}}, a pause of {{paused}}\u00a0s, on a network that still loses, doubles and delays messages. The pause comes {{before}}\u00a0s before the failure. Without it the run fails in another way, so it was kept.',
  },
};

/** The order they are listed in, and the way from each page to the next: the rules', the checker's. */
export const CASE_ORDER: readonly PlantedBug[] = [
  'vote-for-anyone',
  'count-old-terms',
  'forget-the-vote',
  'answer-before-saving',
  'keep-the-wrong-tail',
  'read-from-memory',
  'trust-the-clock',
  'apply-twice',
];
