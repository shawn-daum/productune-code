/**
 * frame-keys.test.ts — T-1832: the user-started frame keys (`started_by: user` · `problem_confirmed:
 * <YYYY-MM-DD>`, contracts/tickets.md §The frame) are read first by ONE judgement (prdt_lanes.problem_frame,
 * JS twin problemFrame); a key absent → each reader's own prose reading. Also the fixed acceptance slot:
 * `prdt_lanes.acceptance_items` (→ `[ctx].acceptance`) skips the lines under `### 이전` / `### superseded`.
 */
import path from 'path'
import { execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { ticketBodyWaitsOnReadback, workTicketWaitsOnOptions } from '../../../viewer/lib/home-graph.mjs'
import { parseFrontmatter } from '../../../viewer/lib/frontmatter.mjs'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
function py(fn: string, texts: string[]): unknown[] {
  return JSON.parse(execFileSync('python3', ['-I', '-c',
    'import sys,json\nsys.path.insert(0,sys.argv[1])\nimport prdt_lanes as m\nf=getattr(m,sys.argv[2],None) or (lambda t: m.problem_frame(t,lambda _t: False,lambda _t: False)["keyed_confirmed"])\nprint(json.dumps([f(t) for t in json.loads(sys.stdin.read())]))',
    SCRIPTS, fn], { input: JSON.stringify(texts), encoding: 'utf8' }))
}
const tk = (keys: string[], body: string, type = 'impl') =>
  ['---', 'id: T-1', 'slug: s', `type: ${type}`, ...keys, 'status: open', 'assignee: developer', 'created: 2026-12-16', '---', '', body].join('\n')
const ASKED = '## problem\n\n- 사용자 *"정렬을 바꿔줘"*\n\n## acceptance\n\n- x\n'
const BARE = '## problem\n\n- 정렬을 바꿔 달라는 요청\n\n## acceptance\n\n- x\n'
const CONF_ONLY = '## problem\n\n- 정렬을 바꿔 달라는 요청\n\n### 확인\n\n- 션님 *"응"*\n\n## acceptance\n\n- x\n'
const CONFIRMED = '## problem\n\n- 사용자 *"정렬을 바꿔줘"*\n\n### 목적\n\n- *"빨리 찾으려고"*\n\n### 확인\n\n- *"응"*\n\n## acceptance\n\n- x\n'

describe('T-1832: keyed ticket = its prose twin, python and viewer twin agree', () => {
  const pairs: [string, string][] = [
    [tk([], ASKED), tk(['started_by: user'], BARE)],                                       // waits / gate: both
    [tk([], CONFIRMED), tk(['started_by: user', 'problem_confirmed: 2026-12-16'], BARE)],  // released
    [tk([], BARE), tk([], BARE)],                                                          // not user-started
    [tk([], CONFIRMED), tk(['problem_confirmed: 2026-12-16'], ASKED)],
  ]
  test('read-back wait (schedule · lanes · req · statusline · viewer)', () => {
    const texts = pairs.flat()
    const p = py('ticket_body_waits_on_readback', texts) as boolean[]
    expect(p).toEqual([true, true, false, false, false, false, false, false])
    const js = texts.map((t) => { const { data, body } = parseFrontmatter(t); return ticketBodyWaitsOnReadback(body, data) })
    expect(js).toEqual(p)
    const w = texts.map((t) => { const { data, body } = parseFrontmatter(t); return workTicketWaitsOnOptions(data.type, body, data) })
    expect(w).toEqual(p)
  })
  test('dispatch gate verdict', () => {
    // T-1862: the date key alone (no user quote under 목적 / 확인) no longer passes the gate
    const v = py('dispatch_frame_verdict', pairs.flat())
    expect(v).toEqual(['both', 'both', '', 'both', '', '', '', 'both'])
    expect(py('dispatch_frame_verdict', [tk(['started_by: user'], BARE, 'qa')])).toEqual([''])
  })
  test('a key not of its shape is no key', () => {
    expect(py('ticket_body_waits_on_readback', [tk(['started_by: po'], BARE), tk(['problem_confirmed: pending'], ASKED)])).toEqual([false, true])
  })
  test('problem_confirmed must be a real calendar day in ASCII digits (gate keyed_confirmed · read-back wait · viewer)', () => {
    const dates = ['2026-12-16', '2024-02-29', '2026-13-45', '2026-02-30', '2025-02-29', '２０２６-１２-１６', '0000-01-01']
    const want = [true, true, false, false, false, false, false]
    expect(py('is_calendar_date', dates)).toEqual(want)
    const texts = dates.map((d) => tk(['started_by: user', `problem_confirmed: ${d}`], BARE))
    const keyed = (py('problem_frame_keyed', texts) as boolean[])
    expect(keyed).toEqual(want)
    const waits = want.map((w) => !w)
    expect(py('ticket_body_waits_on_readback', texts)).toEqual(waits)
    expect(py('dispatch_frame_verdict', texts)).toEqual(texts.map(() => 'both'))   // T-1862: no quote → no pass
    const quoted = dates.map((d) => tk(['started_by: user', `problem_confirmed: ${d}`], CONF_ONLY))
    expect(py('dispatch_frame_verdict', quoted)).toEqual(want.map((w) => (w ? '' : 'purpose')))
    const js = texts.map((t) => { const { data, body } = parseFrontmatter(t); return ticketBodyWaitsOnReadback(body, data) })
    expect(js).toEqual(waits)
  })
})

// T-1862 (QA d-v119-t1860-qa1 S1): a date the PO writes is no confirmation without the user's words beside it.
describe('T-1862: problem_confirmed counts at the gate only with a user quote and a date not after today', () => {
  const PO_ONLY = '## problem\n\n- PO 요약만 있음\n\n## acceptance\n\n- x\n'
  const WHY_ONLY = '## problem\n\n- x\n\n### 목적\n\n- *"빨리 찾으려고"*\n\n## acceptance\n\n- x\n'
  const GO = '## problem\n\n- x\n\n### 확인 (바로 진행)\n\n- 「그대로 가」\n\n## acceptance\n\n- x\n'
  const EMPTY = '## problem\n\n- x\n\n### 확인\n\n- *" "*\n\n### 목적\n\n- (확인 대기)\n\n## acceptance\n\n- x\n'
  const k = (d: string, body: string) => tk(['started_by: user', `problem_confirmed: ${d}`], body)
  test('QA inputs denied: PO summary only, today\'s date and a far-future date', () => {
    expect(py('dispatch_frame_verdict', [k('2026-12-18', PO_ONLY), k('2099-01-01', PO_ONLY)])).toEqual(['both', 'both'])
  })
  test('a user quote under ### 확인 / ### 목적 / ### 확인 (바로 진행) with a past date passes; a future date does not', () => {
    expect(py('dispatch_frame_verdict', [k('2026-12-16', CONF_ONLY), k('2026-12-16', WHY_ONLY), k('2026-12-16', GO), k('2026-12-16', CONFIRMED)]))
      .toEqual(['', '', '', ''])
    expect(py('dispatch_frame_verdict', [k('2099-01-01', CONF_ONLY), k('2099-01-01', WHY_ONLY)])).toEqual(['purpose', 'confirm'])
    // the prose twin needs no key: both quotes, or the 바로 진행 one, still pass with any date
    expect(py('dispatch_frame_verdict', [k('2099-01-01', GO), k('2099-01-01', CONFIRMED)])).toEqual(['', ''])
  })
  test('an empty quote or a placeholder is no quote', () => {
    expect(py('dispatch_frame_verdict', [k('2026-12-16', EMPTY)])).toEqual(['both'])
  })
  test('gate_keyed_confirmed: today counts, tomorrow does not (today pinned)', () => {
    const out = JSON.parse(execFileSync('python3', ['-I', '-c',
      'import sys,json\nsys.path.insert(0,sys.argv[1])\nimport prdt_lanes as m\nt=json.loads(sys.stdin.read())\nprint(json.dumps([m.gate_keyed_confirmed(x,today="2026-12-18") for x in t]))',
      SCRIPTS], { input: JSON.stringify([k('2026-12-18', CONF_ONLY), k('2026-12-19', CONF_ONLY), k('2026-12-18', PO_ONLY), tk(['started_by: user'], CONF_ONLY)]), encoding: 'utf8' }))
    expect(out).toEqual([true, false, false, false])
  })
  // T-1862 (QA d-v119-t1862-qa1): a date + one line that only looks like a user quote passed.
  test('QA bypasses denied: placeholder, code span, indented / fenced code, HTML comment, inexact or deeper heading, slice outside ## problem', () => {
    const P = '## problem\n\n- 사용자 *"정렬을 바꿔줘"*\n\n'
    const bypass = [
      '### 목적\n\n- 「…」\n', '### 확인\n\n- *"…"*\n', '### 확인\n\n- 「...」\n', '### 확인\n\n- 「(확인 대기)」\n',
      '### 확인\n\n- ``「x」``\n', '### 확인\n\n- `「x」`\n', '### 확인\n\n    「x」\n', '### 확인\n\n```\n「x」\n```\n',
      '### 확인\n\n<!-- 「x」 -->\n', '### 확인\n\n<!--\n- 「x」\n-->\n',
      '### 확인 필요 없음\n\n- 「x」\n', '### why-not\n\n- 「x」\n', '### 목적\n\n#### PO 메모\n\n- 「x」\n',
      '## log\n\n### 목적\n\n- 「x」\n',
    ]
    const v = py('dispatch_frame_verdict', bypass.map((b) => k('2026-12-16', P + b)))
    v.forEach((x, i) => expect(x, bypass[i]).not.toBe(''))
    const real = [
      '### 확인\n\n- 션님 *"응"*\n', '### 목적\n\n- 「빨리 찾으려고」\n', '### 확인 (바로 진행)\n\n- 「그대로 가」\n',
      '### why\n\n- “fast”\n', '### confirm\n\n- 「ok」\n', '### 확인\n\n- 션님\n\n    - 「응」\n',
      '### 확인\n\n- 「응」 `code` 끝\n',
    ]
    expect(py('dispatch_frame_verdict', real.map((b) => k('2026-12-16', P + b)))).toEqual(real.map(() => ''))
  })
  test('CRLF and quoted / commented `type:` read as LF / plain: QA S1-with-CRLF denied', () => {
    const S1 = '## problem\n\n- 사용자 *"정렬을 바꿔줘"*\n\n## acceptance\n\n- x\n'
    const t = (type: string) => tk(['started_by: user', 'problem_confirmed: 2026-12-16'], S1, type)
    const texts = [t('impl'), t('impl').replace(/\n/g, '\r\n'), t('"impl"'), t('impl # c'), t("'design'"), t('"impl" # c')]
    expect(py('dispatch_frame_verdict', texts)).toEqual(texts.map(() => 'both'))
    const ok = k('2026-12-16', CONF_ONLY).replace(/\n/g, '\r\n')
    expect(py('dispatch_frame_verdict', [ok])).toEqual([''])
  })
  test('the read-back wait (problem_frame) keeps reading the key alone', () => {
    expect(py('ticket_body_waits_on_readback', [k('2026-12-18', PO_ONLY)])).toEqual([false])
  })
})

describe('T-1832: acceptance fixed slot', () => {
  test('acceptance_names_case (gate check D) reads current items only', () => {
    const t = (acc: string) => `## problem\n\n- x\n\n## acceptance\n\n${acc}\n\n## log\n`
    expect(py('acceptance_names_case', [
      t('- replay C-001 holds'), t('- a\n\n### 이전\n\n- replay C-001 holds'), t('- a\n\n### superseded (v1)\n\n- C-002'),
      t('- a\n\n### 이전\n\n- C-001\n\n### 추가\n\n- flips C-003'), t('- C-01 · ABC-001 · C-001x'),
    ])).toEqual([true, false, false, true, false])
  })
  test('lines under ### 이전 / ### superseded are skipped; other ### additions kept', () => {
    const body = '## acceptance\n\n- a\n- b\n\n### 이전\n\n- old one\n- old two\n\n### 추가 (2026-12-16)\n\n- c\n\n### Superseded (v2)\n\n- older\n\n## log\n\n- d\n'
    expect(py('acceptance_items', [body])).toEqual([['a', 'b', 'c']])
    expect(py('acceptance_items', ['## acceptance\n\n- a\n### 이전된 줄\n- kept\n'])).toEqual([['a', 'kept']])
  })
})
