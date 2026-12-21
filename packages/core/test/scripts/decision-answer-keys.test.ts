/**
 * decision-answer-keys.test.ts — T-1831.
 *
 * One decision-answer judgement: `prdt_lanes.decision_answer` (Python) and its JS twin `decisionAnswer`
 * (packages/viewer/lib/decision-answer.mjs) read the answer keys (`answer` · `answered` · `answer_quote` ·
 * `recommend` · `reversed_by`); a decision without them keeps each reader's prose verdict. Fixtures: the
 * T-1541 no-quote shape (place gate) and the `*`-inside-quote shape (T-752.md:42).
 */
import path from 'path'
import { execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { decisionAnswer } from '../../../viewer/lib/decision-answer.mjs'
import { parseFrontmatter } from '../../../viewer/lib/frontmatter.mjs'
import { decisionRecord, decisionChosen } from '../../../viewer/lib/render.mjs'
import { decisionAnswered } from '../../../viewer/lib/home-graph.mjs'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')

const head = (extra = '') => `---\nid: T-9\nslug: s\ntype: decision\nstatus: done\nassignee: user\nplace: build-entry\n${extra}created: 2026-12-16\n---\n\n`
// T-1541 shape: a filled outcome with no user quote line anywhere
const T1541 = '## problem\n\nx\n\n## outcome\n\n### why\n\n이유.\n\n### what\n\nv1.17 Build 가 시작한다.\n\n## log\n'
// T-752.md:42 shape: a `*` inside the `*"…"*` quote — the prose quote reader misses it
const T752 = '## outcome\n\n- 사용자 답 (2026-09-28, 축자): *"Never- * lists 이거만 빼줘"* — 승인.\n\n## log\n'
const KEYS = 'recommend: B\nanswer: [B]\nanswered: 2026-12-16\nanswer_quote: "B로 \\"가자\\" * 둘다"\n'

const FIXTURES: string[] = [
  head() + T1541,
  head() + T752,
  head(KEYS) + T1541,
  head(KEYS) + T752,
  head('answer: []\nanswered: 2026-12-16\n') + '## outcome\n\n### why\n\n',
  head('answer: [A, C]\n') + '## outcome\n\n',
  head('reversed_by: T-12\n') + '## outcome\n\n- = B\n',
  head() + '## outcome\n\n### why\n\n### how\n\n',
  '## outcome\n\nB\n',
]

function py(texts: string[]): Array<Record<string, unknown>> {
  const code = 'import sys,json\nfrom importlib.machinery import SourceFileLoader\nsys.path.insert(0,sys.argv[1])\n' +
    'cli=SourceFileLoader("prdt_cli_t1831",sys.argv[1]+"/prdt_cli.py").load_module()\nimport prdt_lanes as m\n' +
    'out=[]\nfor t in json.loads(sys.argv[2]):\n' +
    '  a=m.decision_answer(t, prose_reversed=lambda b: "PROSE")\n' +
    '  a["gate_quote"]=m.decision_answer(t, prose_quote=cli._dec_outcome_quote)["quote"]\n' +
    '  a["lanes"]=m.decision_answered(t)\n  out.append(a)\nprint(json.dumps(out))'
  return JSON.parse(execFileSync('python3', ['-I', '-c', code, SCRIPTS, JSON.stringify(texts)], { encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(SCRIPTS, '__no_home__') } }))
}

describe('T-1831 decision answer judgement', () => {
  const pyOut = py(FIXTURES)

  test('python decision_answer and JS decisionAnswer agree on every fixture', () => {
    const js = FIXTURES.map((t) => {
      const { data, body } = parseFrontmatter(t)
      const a = decisionAnswer(data, body, { proseReversed: () => 'PROSE' })
      return { keyed: a.keyed, answered: a.answered, picks: a.picks, quote: a.quote, date: a.date, recommend: a.recommend, reversed_by: a.reversedBy }
    })
    const pyCore = pyOut.map((a) => ({ keyed: a.keyed, answered: a.answered, picks: a.picks, quote: a.quote, date: a.date, recommend: a.recommend, reversed_by: a.reversed_by }))
    expect(pyCore).toEqual(js)
    expect(pyOut.map((a) => a.lanes)).toEqual(FIXTURES.map((t) => { const { data, body } = parseFrontmatter(t); return decisionAnswered(body, data) }))
  })

  test('keys win: picks, unescaped quote, date, recommend, reversed_by', () => {
    expect(pyOut[2]).toMatchObject({ keyed: true, answered: true, picks: ['B'], quote: 'B로 "가자" * 둘다', date: '2026-12-16', recommend: 'B' })
    expect(pyOut[4]).toMatchObject({ keyed: true, answered: true, picks: [] })
    expect(pyOut[5]).toMatchObject({ keyed: true, answered: true, picks: ['A', 'C'] })
    expect(pyOut[6]).toMatchObject({ keyed: false, reversed_by: 'T-12' })
    expect(pyOut[0]).toMatchObject({ keyed: false, reversed_by: 'PROSE' })
  })

  test('keyless decisions keep today\'s prose verdicts (T-1541 no-quote, T-752 `*` inside the quote)', () => {
    expect(pyOut[0]).toMatchObject({ keyed: false, answered: true, gate_quote: '' })
    expect(pyOut[1]).toMatchObject({ keyed: false, answered: true, gate_quote: '' })
    expect(pyOut[7]).toMatchObject({ answered: false })
    expect(pyOut[8]).toMatchObject({ answered: true })
  })

  test('with answer_quote the place gate reads the quote', () => {
    expect(pyOut[2].gate_quote).toBe('B로 "가자" * 둘다')
    expect(pyOut[3].gate_quote).toBe('B로 "가자" * 둘다')
  })

  test('viewer readers: option card pick and decision row answer come from the keys', () => {
    const keyed = parseFrontmatter(FIXTURES[3])
    expect(decisionChosen(keyed.body, keyed.data)).toBe('B')
    expect(decisionRecord(keyed.body, keyed.data)).toMatchObject({ answer: 'B', recommend: 'B' })
    const two = parseFrontmatter(FIXTURES[5])
    expect(decisionChosen(two.body, two.data)).toBe('A · C')
    const prose = parseFrontmatter(FIXTURES[6])
    expect(decisionChosen(prose.body, prose.data)).toBe('B')
    expect(decisionChosen(prose.body)).toBe('B')
  })
})
