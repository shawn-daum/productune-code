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
export const GRILL: { ordinary: string[]; pending: string[]; pending_qa2: string[]; real_false: Array<{ ticket: string; line: string; section: string; before: string }> } =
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

  test('pre-filter by shape (QA d-v119-t1836-qa2): the user named + a choice or wait shape reaches the judge, whatever the verbs', () => {
    const got = pre(GRILL.pending_qa2)
    GRILL.pending_qa2.forEach((l, i) => expect(got[i], l).toBe(true))
    expect(GRILL.pending_qa2).toHaveLength(10)
    // each door alone is not enough: the user named with no shape, a shape with no user
    expect(pre(['- 2026-12-16 PO: 션님이 만든 시안 반영함.', '- 이메일 링크로 갈지 비밀번호로 갈지 정리.', '- user-facing 문구 1안 반영.', '- users table migrated.']))
      .toEqual([false, false, false, false])
    // 「-ㄹ지 / -ㄹ까」 by syllable shape, not a word list; 님 ending with a particle; 사용자 · user
    expect(pre(['- 레인을 나눌지 션님께 묻기 전', '- 사용자, 리포트 주기 주간으로 할까요', '- 션님께 표 보내드림, OK 오면 반영', '- the user still has to say yes or no']))
      .toEqual([true, true, true, true])
  })

  test('pre-filter: this machine\'s register `address` names the user too', () => {
    const home = fs.realpathSync(tmpDir('pc-addr-'))
    const line = 'Up to Shawn: keep the free tier or drop it.'
    const run = (env: Record<string, string>) => spawnSync('python3', ['-I', '-c', `import sys\nsys.path.insert(0, ${JSON.stringify(SCRIPTS)})\nimport prdt_lanes as L\nprint(L.pc_prefilter_line(${JSON.stringify(line)}))`],
      { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home, PRDT_HOME: home, ...env } }).stdout.trim()
    expect(run({})).toBe('False')
    fs.writeFileSync(path.join(home, 'register'), 'audience=developer\naddress=Shawn\n')
    expect(run({})).toBe('True')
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

  test('frame placeholders: a whole-parenthesized line under ### 목적 / ### 확인 (### why / ### confirm) never reaches the judge; a real pending line there still does', () => {
    const text = ['---', 'id: T-1', '---', '## problem', '- x', '### 목적', '- (확인 대기)', '(사용자 답 대기)', '- 션님 확인 대기: A/B 중 고르기',
      '### 확인 (10-19 답)', '- (답 대기: 정리 자리)', '### why', '- (awaiting the user)', '### confirm', '* (pending reply: wording)',
      '## log', '- (션님 답 대기: A/B)', '### 목적된 일', '- (확인 대기 중)'].join('\n')
    const got = py('print(json.dumps([c["line"] for c in L.pc_candidates(d[0], d[1])]))', [text.split('\n'), text])
    expect(got).toEqual(['- 션님 확인 대기: A/B 중 고르기', '- (션님 답 대기: A/B)', '- (확인 대기 중)'])
    const ph = (l: string, h: string): boolean => py('print(json.dumps(L.pc_frame_placeholder(d[0], d[1])))', [l, h])
    expect(ph('- (확인 대기) 그리고 (A/B 선택 대기)', '### 목적')).toBe(false)   // two parentheses, not one placeholder
    expect(ph('- (확인 대기', '### 목적')).toBe(false)
    expect(ph('- （답 대기）', '### 확인')).toBe(true)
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
    // awk / sed into a file then moved onto the ticket (QA d-v119-t1836-qa2): the text it adds
    expect(w(`awk '/^## log/{print; print "- PO: 션님 선택 기다림 (A 유지 / B 교체)"; next}1' ${t} > ${t}.tmp && mv ${t}.tmp ${t}`))
      .toEqual([[t, ['- PO: 션님 선택 기다림 (A 유지 / B 교체)']]])
    expect(w(`awk -v l='- PO: 1안/2안 션님 몫' '{print} END{print l}' ${t} > /tmp/pc.$$ && mv -f /tmp/pc.$$ ${t}`)).toEqual([[t, ['- PO: 1안/2안 션님 몫']]])
    expect(w(`sed '$ a - PO: 션님 답 오면 진행' ${t} > /tmp/pc.y; mv /tmp/pc.y ${t}`)).toEqual([[t, ['- PO: 션님 답 오면 진행']]])
    expect(w(`awk '{print}' ${t} > /tmp/pc.z && mv /tmp/pc.z ${t}`)).toEqual([])          // copies the old text: adds none
    expect(w(`awk '/x/' ${t} > /tmp/pc.hits`)).toEqual([])                                  // a read into elsewhere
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

  test('pc_judge chunks: many lines go out in parallel chunks under one time cap; a chunk past the cap passes, the answered chunks still count', () => {
    const dir = fs.realpathSync(tmpDir('pc-chunk-'))
    const stub = path.join(dir, 'claude')
    // each call: its input saved under a fresh name; a chunk holding a SLOW line answers after 3 s; every chunk calls its line 1 pending
    fs.writeFileSync(stub, `#!/bin/bash\nf=$(mktemp ${JSON.stringify(dir)}/in.XXXXXX)\ncat > "$f"\ngrep -q SLOW "$f" && sleep 3\necho '{"is_error":false,"structured_output":{"pending":[1]},"total_cost_usd":0.001}'\n`)
    fs.chmodSync(stub, 0o755)
    const cands = (n: number, slow: number[] = []) => Array.from({ length: n }, (_, i) => ({ line: `- line ${i}${slow.includes(i) ? ' SLOW' : ''} 선택 대기`, section: '## log', before: '' }))
    const judge = (c: unknown, timeout = 5) => py(`r=L.pc_judge(d, {}, "T-12", timeout=${timeout}, cli=${JSON.stringify(stub)}, chunk=2)\nprint(json.dumps(r))`, c)
    const t0 = Date.now()
    const all = judge(cands(5))
    expect(Date.now() - t0).toBeLessThan(2900)                   // 3 calls side by side, not one after another
    expect(all[0]).toEqual([0, 2, 4])                             // chunk-local 1 → its own first line
    expect(all[1]).toBeCloseTo(0.003)
    const ins = fs.readdirSync(dir).filter(n => n.startsWith('in.'))
    expect(ins).toHaveLength(3)
    ins.forEach(n => expect(fs.readFileSync(path.join(dir, n), 'utf8')).toMatch(/^1\| - line \d/m))
    const t1 = Date.now()
    expect(judge(cands(5, [2]), 1)).toEqual([[0, 4], 0.002])     // the SLOW chunk (lines 2-3) is past the cap: those lines pass
    expect(Date.now() - t1).toBeLessThan(2900)
    expect(judge(cands(2, [0]), 1)).toBeNull()                    // no chunk answered: fail open
  })
})

describe.skipIf(!READY)('T-1860 — ship-review fixes (F2 F4 F5 F6)', () => {
  test('F2: an unclosed quote never hides a later list item, heading or paragraph from pc_body_lines', () => {
    const text = '---\nid: T-1\n---\n## log\n- 메모: “닫히지 않은 인용\n- PO: 션님 선택 대기\n\n그 다음 문단 선택 대기\n'
    const got = py('print(json.dumps([x[1] for x in L.pc_body_lines(d)]))', text)
    expect(got).toEqual(['- 메모: “닫히지 않은 인용', '- PO: 션님 선택 대기', '그 다음 문단 선택 대기'])
    // a quote that closes on a continuation line still hides that line's words
    const cont = '## log\n- 말: “첫 줄\n둘째 줄 선택 대기” 끝\n'
    expect(py('print(json.dumps([x[1] for x in L.pc_body_lines(d)]))', cont)).toEqual(['- 말: “첫 줄'])
  })

  test('F4: `1>>` / `1>` is stdout (the text is read); `2>>` stays stderr', () => {
    const root = fs.realpathSync(tmpDir('pc-bash-f4-'))
    const v = path.join(root, 'docs', 'p', 'tickets', 'v1.0')
    fs.mkdirSync(v, { recursive: true })
    const t = path.join(v, 'T-12.md')
    fs.writeFileSync(t, '---\nid: T-12\n---\n## log\n')
    const w = (cmd: string) => py('print(json.dumps(L.bash_ticket_writes(d[0], d[1])))', [cmd, root])
    expect(w(`echo '- PO: 션님 선택 대기' 1>> ${t}`)).toEqual([[t, ['- PO: 션님 선택 대기']]])
    expect(w(`echo '- PO: 션님 선택 대기' 1> ${t}`)).toEqual([[t, ['- PO: 션님 선택 대기']]])
    expect(w(`echo hi 2>> ${t}`)).toEqual([])
  })

  test('F5: CRLF frontmatter keys are read (started_by · problem_confirmed · answer_quote)', () => {
    const text = '---\r\nid: T-1\r\nstarted_by: user\r\nproblem_confirmed: 2026-12-18\r\nanswer_quote: "A로 가자"\r\n---\r\n## problem\r\n'
    const got = py('f=L.problem_frame(d, lambda t: False, lambda t: False)\nprint(json.dumps([f["keyed_started"], f["keyed_confirmed"], L._fm_quote_value(d, "answer_quote")]))', text)
    expect(got).toEqual([true, true, 'A로 가자'])
  })

  test('F6: U+2028 / U+2029 inside a frontmatter value does not cut the block', () => {
    const q = 'a\u2028b\u2029c'
    const text = `---\nid: T-1\nanswer_quote: "${q}"\nstarted_by: user\n---\n## problem\n`
    const got = py('fm, _b = L.parse_frontmatter_text(d)\nprint(json.dumps([fm.get("started_by"), fm.get("answer_quote")], ensure_ascii=False))', text)
    expect(got).toEqual(['user', q])
  })
})

