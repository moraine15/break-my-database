import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { cutCode } from '../../src/build/case-code.ts';
import { casePage, casePages } from '../../src/build/cases.ts';
import type { CasePage } from '../../src/build/cases.ts';
import { CASE_ORDER, cases } from '../../src/content/cases.ts';
import type { Excerpt } from '../../src/content/cases.ts';
import { nodeId } from '../../src/engine/kernel/units.ts';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import { createRun, PLANTED_BUGS } from '../../src/engine/run.ts';
import type { PlantedBug, Verdict } from '../../src/engine/run.ts';
import { failureIn, failureOf } from '../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import type { FromWorker } from '../../src/lab/protocol.ts';
import { createSession } from '../../src/lab/session.ts';
import { verdictSaid } from '../../src/lab/tables.ts';

// The eight known runs as the case pages show them. The numbers move whenever the engine's
// behaviour does, and the words with them: when one changes, read the new run's trace
// (`node tools/trace.ts --known <name>`) and its page again before writing the new one here.
const PINNED: Readonly<Record<PlantedBug, { fingerprint: number; caption: string; said: string }>> =
  {
    'vote-for-anyone': {
      fingerprint: 0x30bf8e84,
      caption:
        'n1 is cut off at 4.96 s with 238 entries in its log. Back at 7.22 s, it asks for votes and gets one from each of the other four, whose logs are longer. At 7.37 s it leads term 12 without the entry at position 239: c2’s write of z = 966, acknowledged at 4.98 s.',
      said: 'A rule was broken: leader completeness, at 7.37 s. n1 leads term 12 without the committed entry at position 239.',
    },
    'count-old-terms': {
      fingerprint: 0x9ee87a7a,
      caption:
        'n2, cut off since 2.00 s, holds entries of term 1 that it never committed. Reconnected and elected again, it copies 64 of them to n1 and n3 and commits them at 13.07 s. It is cut off again. n5, whose last entry is from term 56, wins term 60 at 13.31 s without them.',
      said: 'A rule was broken: leader completeness, at 13.31 s. n5 leads term 60 without the committed entry at position 90.',
    },
    'forget-the-vote': {
      fingerprint: 0xcf95d751,
      caption:
        'n2 and n3 both ask for votes in term 1. n4 votes for n2 at 0.1590 s and crashes. It restarts 1.4 ms later, and n3’s request reaches it: it votes again. n2 leads at 0.1642 s and n3 at 0.1683 s, in the same term.',
      said: 'A rule was broken: one leader per term, at 0.16 s. n2 and n3 both led term 1.',
    },
    'answer-before-saving': {
      fingerprint: 0xa4f5ad6d,
      caption:
        'n4 leads from 0.16 s to the end. n1 crashes at 8.08 s, n5 at 11.17 s and n3 at 13.17 s, and each loses its whole log. c2’s write of y = 22, acknowledged at 0.21 s, is then held by n2 and n4 only.',
      said: 'A rule was broken: acknowledged write kept, at 13.17 s. The write acknowledged at position 5 is on 2 of 5 servers.',
    },
    'keep-the-wrong-tail': {
      fingerprint: 0xdc47e934,
      caption:
        'n5 leads term 19 and is paused at 11.23 s; n4 wins term 20 at 11.41 s. At 13.11 s n5 resumes, still taking itself for the leader, and adds 3 waiting requests to its log. n4’s entries for the same positions arrive in the same instant. n5 keeps its own and applies one at position 459.',
      said: 'A rule was broken: state machine safety, at 13.11 s. n5 applied a different command at position 459.',
    },
    'read-from-memory': {
      fingerprint: 0xfa494ed3,
      caption:
        'n2 and n1 have been cut off since 75.13 s, and n5 has led since 75.36 s. c3 writes x = 14199 through n5 and is told so at 80.83 s. c1 then asks n2, which still takes itself for the leader and answers with 12374.',
      said: 'c1 read x = 12374 at 80.925672 s, after c3’s write of x = 14199 had been acknowledged at 80.833209 s.',
    },
    'trust-the-clock': {
      fingerprint: 0x365bef32,
      caption:
        'At 2.00 s n3’s clock drops to a quarter of true speed and it is cut off, so its lease of 100 ms lasts 400 ms. n2 wins at 2.18 s and acknowledges c3’s write of z = 391 at 2.27 s. At 2.29 s c4 hears the old value, 293, from n3.',
      said: 'c4 read z = 293 at 2.297680 s, after c3’s write of z = 391 had been acknowledged at 2.276191 s.',
    },
    'apply-twice': {
      fingerprint: 0x68ee3443,
      caption:
        'c3 asks n2 at 66.14 s to change x from 10711 to 10727. It is done, but the answer is lost on the way. After 200 ms c3 asks again, and at 66.38 s hears that the change did not happen. c4 reads 10727 at 66.38 s.',
      said: 'c3 was told at 66.381414 s that its change of x from 10711 to 10727 did not happen, but c4 read x = 10727 at 66.386444 s.',
    },
  };

/** The words with plain spaces: a number and its unit are held together by one that does not break. */
const plain = (words: string): string => words.replaceAll('\u00a0', ' ');
const BUGS = [...PLANTED_BUGS];

describe('the eight cases', { timeout: 120_000 }, () => {
  let pages: ReadonlyMap<PlantedBug, CasePage>;
  const page = (bug: PlantedBug): CasePage => {
    const found = pages.get(bug);
    if (found === undefined) throw new Error(`no page for "${bug}"`);
    return found;
  };

  beforeAll(() => {
    pages = new Map(casePages().map((each) => [each.bug, each]));
  }, 120_000);

  it('are the eight planted bugs, once each, those that break a rule first', () => {
    expect([...CASE_ORDER].sort()).toEqual(BUGS.sort());
    expect(casePages().map(({ bug }) => bug)).toEqual(CASE_ORDER);
    const byRule = CASE_ORDER.map((bug) => cases[bug].caughtBy !== 'checker');
    expect(byRule).toEqual([true, true, true, true, true, false, false, false]);
  });

  it('are computed once and remembered', () => {
    expect(casePages()).toBe(casePages());
  });

  it.each(BUGS)('"%s" fails as its page says, in the run that is pinned here', (bug) => {
    const { failure, fingerprint, told, said, detail } = page(bug);
    const { fails } = KNOWN_RUNS[bug];
    expect(failure).toMatchObject(fails);
    expect(told.caughtBy).toBe(fails.kind === 'rule' ? fails.invariant : 'checker');
    expect({ fingerprint, caption: plain(told.caption), said: plain(said) }).toEqual(PINNED[bug]);
    // The failure is in the picture.
    expect(failure.at).toBeGreaterThanOrEqual(detail.from);
    expect(failure.at).toBeLessThanOrEqual(detail.to);
  });

  it('marks the one answer that no order explains, where only the checker sees the mistake', () => {
    const marked = CASE_ORDER.flatMap((bug) => {
      const { wrong, detail, told } = page(bug);
      expect(wrong === null, bug).toBe(told.caughtBy !== 'checker');
      const bar = detail.picture.bars.find(
        ({ client, to }) => client === wrong?.client && to === wrong.at,
      );
      return bar === undefined ? [] : [`${bar.name} ${bar.label}`];
    });
    expect(marked).toEqual([
      'c1 read x: 12374',
      'c4 read z: 293',
      'c3 x from 10711 to 10727: not swapped',
    ]);
  });

  it.each(BUGS)('the run of "%s" passes every rule and the checker without the bug', (bug) => {
    expect(failureOf({ ...KNOWN_RUNS[bug].description, plantedBug: null })).toBeUndefined();
  });

  it.each(BUGS)('no sentence of "%s" is left with a value to fill in', (bug) => {
    const { consequence, caption, catches, found } = page(bug).told;
    expect([consequence, caption, catches, found].join('\n')).not.toMatch(/\{\{|undefined|NaN/);
  });

  it.each(BUGS)('the link of "%s" holds its known run, stopped before it fails', (bug) => {
    const { href, link } = page(bug);
    const read = decodeRunLink(href.slice('/lab#r='.length));
    if (!read.ok) throw new Error(read.reason);
    expect(read.link).toEqual(link);
    expect(link.description).toEqual(KNOWN_RUNS[bug].description);
    const run = createRun(link.description, { trace: false });
    while (run.events() < link.events) run.step();
    expect(run.fingerprint()).toBe(link.fingerprint);
    expect(failureIn(run)).toBeUndefined();
  });

  // The Lab's own session, without a page: opened from the link and played at the speed it opens
  // at. It stops by itself where the mistake first shows, which for two of the runs is before the
  // failure that the checker names once the whole run is over.
  it.each(BUGS)('the Lab opens "%s" before it fails, and Play runs into the failure', (bug) => {
    const { href, link, said, failure, detail, earlier } = page(bug);
    const session = createSession();
    let state: Extract<FromWorker, { kind: 'state' }> | undefined;
    let verdict: Verdict | null = null;
    const work = (): void => {
      for (let call = 0; call < 20_000 && (session.busy() || state?.playing === true); call += 1) {
        for (const message of session.work(16)) {
          if (message.kind === 'state') state = message;
          else if (message.kind === 'verdict') verdict = message.verdict;
        }
      }
    };
    session.take({ kind: 'open', link: href.slice('/lab#r='.length) });
    work();
    expect(state).toMatchObject({ events: link.events, playing: false, pausedBy: null });
    expect(verdictSaid(verdict).failed).toBe(false);

    session.take({ kind: 'play', speed: 'twentieth' });
    work();
    expect(state).toMatchObject({ playing: false, pausedBy: 'failure' });
    const stopped = state?.now ?? 0;
    const shown = verdictSaid(verdict);
    if (earlier === null) {
      expect(stopped).toBe(failure.at);
      // A rule's sentence comes with its name before it; the checker's is the page's, word for word.
      if (failure.kind === 'rule') expect(shown.said).toContain(said);
      else expect(shown.said).toBe(said);
    } else {
      expect(stopped).toBeLessThan(detail.from);
      expect(shown.badge).toBe('Answers not linearizable');
      // Nobody has read anything since: whatever went wrong, nothing shows that a write was lost.
      expect(shown.said).not.toMatch(/\blost\b/);
      expect(plain(earlier)).toContain(
        `first at ${(Math.floor(stopped / 10_000) / 100).toFixed(2)} s`,
      );
    }
  });

  it('two of the runs show their mistake before the picture, and their pages say when', () => {
    const said = CASE_ORDER.flatMap((bug) => {
      const { earlier } = page(bug);
      return earlier === null ? [] : [[bug, plain(earlier)]];
    });
    const words = (time: string): string =>
      `In this run the mistake shows before the picture too, first at ${time} s. The Lab opens just before that.`;
    expect(said).toEqual([
      ['read-from-memory', words('76.44')],
      ['apply-twice', words('44.05')],
    ]);
  });

  // Its lease can fail with no slow leader (tests/engine/bugs/trust-the-clock.test.ts), so only
  // what tells of the known run may name one.
  it('"trust-the-clock" names the slow leader as its run’s, not as what the mistake needs', () => {
    const { line, card, lead, consequence, catches, found, meta } = page('trust-the-clock').told;
    expect([line, card, lead, consequence, catches, found].join('\n')).not.toMatch(
      /\bslow the|(?:leader’s|its) clock (?:runs|has)/i,
    );
    expect(meta.description).toContain('In this run the leader’s clock slows');
    expect(found).toContain(
      'They would have to set the clocks far enough apart and let a new leader win while the old one’s lease still runs, and they never slow a clock below half speed or run one faster than twice.',
    );
  });

  // The last paragraph of its page.
  it('"apply-twice" fails in another way without its pause', () => {
    const { description, fails } = KNOWN_RUNS['apply-twice'];
    const without = failureOf({ ...description, interventions: [] });
    expect(without?.kind).toBe('not-linearizable');
    expect(without).not.toMatchObject(fails);
  });

  describe('a run that does not do what its page says', () => {
    it('stops the build with the case’s name when it does not fail', () => {
      const known = KNOWN_RUNS['vote-for-anyone'];
      const description = { ...known.description, plantedBug: null };
      expect(() => casePage('vote-for-anyone', { ...known, description })).toThrow(
        'the case "vote-for-anyone": its known run does not fail',
      );
    });

    it('stops it when the run fails in another way', () => {
      expect(() => casePage('vote-for-anyone', KNOWN_RUNS['read-from-memory'])).toThrow(
        /^the case "vote-for-anyone": its page says it is caught by leader-completeness, not by the checker/,
      );
      const known = KNOWN_RUNS['forget-the-vote'];
      expect(() =>
        casePage('forget-the-vote', {
          ...known,
          fails: { kind: 'rule', invariant: 'log-matching' },
        }),
      ).toThrow('fails by the rule one-leader-per-term, not by the rule log-matching');
    });

    it('stops it when the run still fails, and its story is another one', () => {
      // n1 is cut off where it crashed: the page tells of three crashes.
      const known = KNOWN_RUNS['answer-before-saving'];
      const interventions = known.description.interventions.map((each, place) =>
        place === 0 ? { ...each, fault: { kind: 'isolate' as const, node: nodeId(0) } } : each,
      );
      expect(() =>
        casePage('answer-before-saving', {
          ...known,
          description: { ...known.description, interventions },
        }),
      ).toThrow(/^the case "answer-before-saving": /);
    });
  });
});

describe('the code of a case', { timeout: 120_000 }, () => {
  it.each(BUGS)('of "%s" is the source as it stands, with the bug’s lines marked', (bug) => {
    const { code } = casePages().find((each) => each.bug === bug) ?? { code: [] };
    expect(code.length).toBeGreaterThan(0);
    for (const { file, from, to, lines, href } of code) {
      const source = readFileSync(file, 'utf8').split('\n');
      expect(lines.map(({ text }) => text)).toEqual(source.slice(from - 1, to));
      expect(href).toBe(
        `https://github.com/moraine15/break-my-database/blob/main/${file}#L${String(from)}-L${String(to)}`,
      );
      expect(lines.some(({ changed }) => changed)).toBe(true);
      // Every line whose code names this bug is marked, and none that names only another.
      for (const { text, changed } of lines) {
        if (text.includes(`'${bug}'`)) expect(changed, text).toBe(true);
        else if (PLANTED_BUGS.some((other) => text.includes(`'${other}'`))) {
          expect(changed, text).toBe(false);
        }
      }
    }
    // Its guard is on the page: a comparison with its name.
    const marked = code.flatMap(({ lines }) => lines.filter(({ changed }) => changed));
    expect(
      marked.some(
        ({ text }) => text.includes(`bug === '${bug}'`) || text.includes(`bug !== '${bug}'`),
      ),
    ).toBe(true);
  });

  const source = "one\n  if (bug === 'apply-twice') {\n    two\n  }\n  three\n    two\n  }\n";
  const excerpt = (rest: Partial<Excerpt>): Excerpt => ({
    file: 'src/engine/raft/step.ts',
    first: 'one',
    last: 'three',
    ...rest,
  });

  it('is cut from its first line to its last, both included', () => {
    const cut = cutCode('apply-twice', source, excerpt({ changed: ['two'] }));
    expect([cut.from, cut.to]).toEqual([1, 5]);
    expect(cut.lines.map(({ changed }) => changed)).toEqual([false, true, true, false, false]);
  });

  it('can be named by several lines where one of them stands there twice', () => {
    const cut = cutCode('apply-twice', source, excerpt({ last: 'three\ntwo\n}' }));
    expect([cut.from, cut.to]).toEqual([1, 7]);
  });

  it.each<[string, Partial<Excerpt>, string]>([
    ['a first line that is not there', { first: 'zero' }, 'has no line "zero"'],
    ['a last line that is not there', { last: 'four' }, 'has no line "four"'],
    ['a line that stands there twice', { last: 'two' }, 'has 2 lines "two"'],
    ['a changed line that is not in it', { changed: ['four'] }, 'has no line "four"'],
    ['no line of the bug', { first: 'three', last: 'three' }, "is the bug's"],
  ])('stops the build with the case’s name for %s', (_, rest, why) => {
    const cut = (): unknown => cutCode('apply-twice', source, excerpt(rest));
    expect(cut).toThrow('the case "apply-twice"');
    expect(cut).toThrow(why);
  });
});
