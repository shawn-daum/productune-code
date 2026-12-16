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
    const v = py('dispatch_frame_verdict', pairs.flat())
    expect(v).toEqual(['both', 'both', '', '', '', '', '', ''])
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
    expect(py('dispatch_frame_verdict', texts)).toEqual(waits.map((w) => (w ? 'both' : '')))
    const js = texts.map((t) => { const { data, body } = parseFrontmatter(t); return ticketBodyWaitsOnReadback(body, data) })
    expect(js).toEqual(waits)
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
