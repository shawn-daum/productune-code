/**
 * prdt_lanes pending-choice pieces — T-1836 (decision T-1839 = B).
 *
 * WHY: the 7th po/unticketed-question recurrence (story-studio T-STR-126 · 128): the PO left the user's
 * choices only in work-ticket log lines, no open `type: decision` ticket carried them, `dec` stayed empty.
 * A wording-only matcher failed QA d-v119-t1836-qa1 both ways, so the gate is a broad wording pre-filter
 * (recall only) + a haiku judge on what it flags. These tests pin the deterministic pieces: pre-filter
 * recall over QA's crafted pending lines, the body-line structure, carrying, the Bash written-text
 * extraction, open-decision listing that fails open, and the judge call's parse/fail-open (stub CLI).
 * The judge's accuracy is a live measurement (real model), reported by the T-1836 return, not asserted here.
 *
 * Every run uses a scratch dir (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT } from '../helpers/install-fixture'

const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const READY = spawnSync('python3', ['--version']).status === 0
export const GRILL: { ordinary: string[]; pending: string[]; real_false: Array<{ ticket: string; line: string; section: string; before: string }> } =
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pending-choice-grill.json'), 'utf8'))

function py(code: string, input: unknown): any {
  const r = spawnSync('python3', ['-I', '-c', `import json,sys\nsys.path.insert(0, ${JSON.stringify(SCRIPTS)})\nimport prdt_lanes as L\nd=json.load(sys.stdin)\n${code}`],
    { input: JSON.stringify(input), encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}
const pre = (lines: string[]): boolean[] => py('print(json.dumps([L.pc_prefilter_line(l) for l in d]))', lines)

describe.skipIf(!READY)('T-1836 — pending-choice gate pieces', () => {
  test('pre-filter recall: every crafted pending line of QA d-v119-t1836-qa1 reaches the judge', () => {
    const got = pre(GRILL.pending)
    GRILL.pending.forEach((l, i) => expect(got[i], l).toBe(true))
    expect(GRILL.pending).toHaveLength(28)
  })

  test('pre-filter is a filter: plain status lines never reach the judge', () => {
    expect(pre(['- 2026-12-16 PO: dev1 반환 9917b70f, 전체 7312 통과. QA grill 보냄.', '- 내가 직접 확인함: 문구 표 ko · en 일치.', ''])).toEqual([false, false, false])
    const share = pre(GRILL.ordinary).filter(x => !x).length
    console.log(`[T-1836 pre-filter] crafted ordinary lines never reaching the judge: ${share}/${GRILL.ordinary.length}`)
  })

  test('pc_candidates: body lines only — frontmatter, fences, headings, blockquotes, a quote continued from the line above left out; section + line above kept', () => {
    const text = ['---', 'id: T-1', 'slug: forks-pending-user', '---', '## problem', '- 션님 (2026-12-16): *"스토리 po가',
      '확인 대기 중: T-STR-126 선택을 기다리고 있어요."*', '> - fork pending user', '```', '- forks pending 션님', '```', '## log',
      '- 2026-12-16 PO: dev1 dispatched.', '- 2026-12-16 PO: No.5/No.6 forks pending 션님.'].join('\n')
    const lines = text.split('\n')
    const got = py('print(json.dumps(L.pc_candidates(d[0], d[1])))', [lines, text])
    expect(got).toEqual([{ line: '- 2026-12-16 PO: No.5/No.6 forks pending 션님.', section: '## log', before: '- 2026-12-16 PO: dev1 dispatched.' }])
  })

  test('carrying: a line naming an open decision carries that line only, never the other pending lines of the ticket', () => {
    const cands = [{ line: '- No.5/No.6 forks pending 션님 → T-13', section: '## log', before: '' }, { line: '- PDF 읽기 방식 선택 대기', section: '## log', before: '' }]
    expect(py('print(json.dumps([c["line"] for c in L.pc_uncarried(d, {"T-13": ("t", "T-12 의 No.5")})]))', cands)).toEqual(['- PDF 읽기 방식 선택 대기'])
    expect(py('print(json.dumps([c["line"] for c in L.pc_uncarried(d, {})]))', cands)).toHaveLength(2)
  })

  test('open_decisions_in: open unanswered decisions only; None (fail open) when the folder or a ticket cannot be read', () => {
    const v = path.join(fs.realpathSync(tmpDir('pc-match-')), 'docs', 'p', 'tickets', 'v1.0')
    fs.mkdirSync(v, { recursive: true })
    const dec = (id: string, fm = '') => `---\nid: ${id}\ntitle: PDF 읽기 방식\ntype: decision\nstatus: open\nassignee: user\n${fm}created: 2026-12-16\n---\n## problem\nx\n## outcome\n`
    fs.writeFileSync(path.join(v, 'T-12.md'), '---\nid: T-12\ntype: impl\nstatus: open\n---\n')
    fs.writeFileSync(path.join(v, 'T-13.md'), dec('T-13'))
    fs.writeFileSync(path.join(v, 'T-14.md'), dec('T-14', 'answered: 2026-12-16\nanswer_quote: "b"\n'))
    fs.writeFileSync(path.join(v, 'T-15.md'), dec('T-15').replace('status: open', 'status: done'))
    const ids = () => py('r=L.open_decisions_in(d)\nprint(json.dumps(None if r is None else sorted(r)))', v)
    expect(ids()).toEqual(['T-13'])
    if (process.getuid && process.getuid() !== 0) {
      fs.writeFileSync(path.join(v, 'T-16.md'), Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x0a]))
      expect(ids()).toBeNull()                                     // non-UTF-8 ticket
      fs.unlinkSync(path.join(v, 'T-16.md'))
      fs.chmodSync(path.join(v, 'T-13.md'), 0o000)
      expect(ids()).toBeNull()                                     // unreadable ticket
      fs.chmodSync(path.join(v, 'T-13.md'), 0o644)
      fs.chmodSync(v, 0o300)
      expect(ids()).toBeNull()                                     // unlistable folder
      fs.chmodSync(v, 0o755)
    }
  })

  test('bash_ticket_writes: the text written into the ticket, never the command line', () => {
    const root = fs.realpathSync(tmpDir('pc-bash-'))
    const v = path.join(root, 'docs', 'p', 'tickets', 'v1.0')
    fs.mkdirSync(v, { recursive: true })
    const t = path.join(v, 'T-12.md')
    fs.writeFileSync(t, '---\nid: T-12\n---\n## log\n')
    const w = (cmd: string) => py('print(json.dumps(L.bash_ticket_writes(d[0], d[1])))', [cmd, root])
    // reads and deletions write nothing (QA d-v119-t1836-qa1: all six were refused before)
    expect(w(`grep -n '선택 대기' ${t} > /tmp/hits.txt`)).toEqual([])
    expect(w(`grep -q 'forks pending' ${t} >/dev/null`)).toEqual([])
    expect(w(`wc -l ${t} > /tmp/n  # pending fork check`)).toEqual([])
    expect(w(`sed -i '/션님 선택 대기/d' ${t}`)).toEqual([])
    expect(w(`echo hi 2> ${t}`)).toEqual([])
    expect(w(`prdt tickets new --type decision --slug x && echo '- PO: 션님 선택 대기 → 새 결정 티켓' >> ${t}`)).toEqual([])
    // a resolution writes its replacement text only
    expect(w(`sed -i 's/션님 선택 대기/션님 A 고름 (T-20)/' ${t}`)).toEqual([[t, ['션님 A 고름 (T-20)']]])
    // writers
    expect(w(`echo '- PO: 션님 선택 대기' >> ${t}`)).toEqual([[t, ['- PO: 션님 선택 대기']]])
    expect(w(`printf '%s\\n' '- PO: pending 션님: A/B' >> ${t}`)).toEqual([[t, ['- PO: pending 션님: A/B', '']]])
    expect(w(`cat >> ${t} <<'EOF'\n- PO: options A/B awaiting 션님\nEOF`)).toEqual([[t, ['- PO: options A/B awaiting 션님']]])
    expect(w(`echo '- x 선택 대기' | tee -a ${t} >/dev/null`)).toEqual([[t, ['- x 선택 대기']]])
    expect(w(`sed -i '$ a - PO: 션님 선택 대기' ${t}`)).toEqual([[t, ['- PO: 션님 선택 대기']]])
    expect(w(`cd docs/p/tickets && echo '- 대기 A/B' >> v1.0/T-12.md`)).toEqual([[t, ['- 대기 A/B']]])
    const pyw = w(`python3 - <<'PY'\nopen('${t}','a').write('- PO: 션님 결정 필요: A vs B\\n')\nPY`)
    expect(pyw[0][0]).toBe(t)
    expect(pyw[0][1]).toContain('- PO: 션님 결정 필요: A vs B')
    expect(w(`echo 'x' >> ${path.join(root, 'docs', 'p', 'notes.md')}`)).toEqual([])   // not a ticket
    expect(w(`echo 'unbalanced >> ${t}`)).toEqual([])                                   // unparsable: nothing
  })

  test('pc_judge: reads the pending numbers; None (fail open) on an error result, a non-zero exit, garbage, a timeout, no CLI', () => {
    const dir = fs.realpathSync(tmpDir('pc-judge-'))
    const stub = path.join(dir, 'claude')
    const mk = (body: string) => { fs.writeFileSync(stub, `#!/bin/bash\ncat > ${JSON.stringify(path.join(dir, 'in.txt'))}\n${body}\n`); fs.chmodSync(stub, 0o755) }
    const cands = [{ line: '- A/B 션님 선택 대기', section: '## log', before: '- x' }, { line: '- QA pending', section: '## log', before: '' }]
    const judge = (timeout = 5) => py(`r=L.pc_judge(d, {"T-13": ("PDF 읽기 방식", "")}, "T-12", timeout=${timeout}, cli=${JSON.stringify(stub)})\nprint(json.dumps(r))`, cands)
    mk(`echo '{"type":"result","is_error":false,"structured_output":{"pending":[1]},"total_cost_usd":0.0002}'`)
    expect(judge()).toEqual([[0], 0.0002])
    const sent = fs.readFileSync(path.join(dir, 'in.txt'), 'utf8')
    expect(sent).toContain('1| - A/B 션님 선택 대기')
    expect(sent).toContain('- T-13: PDF 읽기 방식')
    mk(`echo '{"type":"result","is_error":true,"result":"Not logged in"}'`)
    expect(judge()).toBeNull()
    mk(`echo '{"structured_output":{"pending":[1]}}'; exit 3`)
    expect(judge()).toBeNull()
    mk(`echo 'not json'`)
    expect(judge()).toBeNull()
    mk(`sleep 3; echo '{"structured_output":{"pending":[1]}}'`)
    const t0 = Date.now()
    expect(judge(1)).toBeNull()
    expect(Date.now() - t0).toBeLessThan(2900)
    expect(py(`print(json.dumps(L.pc_judge(d, {}, "T-12", cli=${JSON.stringify(path.join(dir, 'absent'))})))`, cands)).toBeNull()
  })
})
