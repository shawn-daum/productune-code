/**
 * prdt-pending-choice-gate.sh — T-1836 (decision T-1839 = B).
 *
 * WHY: po/unticketed-question, 7th recurrence (story-studio T-STR-126 · 128): the PO wrote the user's pending
 * choices only into work-ticket log lines, no open decision ticket carried them. The hook pre-filters the
 * lines a PO ticket write adds, asks a haiku judge about what is left, and refuses once (PreToolUse deny
 * naming `prdt tickets options <id of this ticket>`); the identical write again passes without a second judge call.
 * Every failure to read or judge passes silently (QA d-v119-t1836-qa1 found unreadable tickets denied).
 *
 * The judge here is a stub `claude` on PATH (records its input, answers per mode); the real model's
 * accuracy is measured live by the T-1836 return. Every run uses a sandbox PRDT_HOME and project.
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT } from '../helpers/install-fixture'

const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-pending-choice-gate.sh')
const READY = spawnSync('python3', ['--version']).status === 0
const PY3 = READY ? fs.realpathSync(spawnSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).stdout.trim()) : ''
const SID = 'sess-1836'
const ROOT_USER = process.getuid ? process.getuid() === 0 : true

let sb: string, home: string, proj: string, vdir: string, bin: string, n = 0
const work = () => '---\nid: T-12\nslug: w\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-12-16\n---\n## problem\n- x\n\n## log\n- 2026-12-16 PO: dev1 dispatched.\n'
const decision = (id: string, body: string) => `---\nid: ${id}\ntitle: ${body}\nslug: d\ntype: decision\nstatus: open\nassignee: user\ncreated: 2026-12-16\n---\n## problem\n${body}\n\n## options\n\n## outcome\n`

// stub judge: mode file decides the answer; every call appends its stdin to calls.txt
function stub(mode: 'all' | 'none' | 'error' | 'exit' | 'garbage' | 'sleep' | 'slowpart'): void {
  fs.writeFileSync(path.join(sb, 'mode'), mode)
}
function mk(): void {
  sb = fs.realpathSync(tmpDir('pc-gate-'))
  home = path.join(sb, 'prdt')
  fs.mkdirSync(home, { recursive: true })
  proj = path.join(sb, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  vdir = path.join(proj, 'docs', 'p', 'tickets', 'v1.0')
  fs.mkdirSync(vdir, { recursive: true })
  fs.writeFileSync(path.join(vdir, 'T-12.md'), work())
  bin = path.join(sb, 'bin')
  fs.mkdirSync(bin)
  fs.symlinkSync(PY3, path.join(bin, 'python3'))
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash
in=$(cat); printf '%s\\n----\\n' "$in" >> ${JSON.stringify(path.join(sb, 'calls.txt'))}
nums=$(printf '%s\\n' "$in" | grep -oE '^[0-9]+\\|' | tr -d '|' | paste -sd, -)
case "$(cat ${JSON.stringify(path.join(sb, 'mode'))})" in
  all) echo "{\\"is_error\\":false,\\"structured_output\\":{\\"pending\\":[$nums]},\\"total_cost_usd\\":0.0002}" ;;
  none) echo '{"is_error":false,"structured_output":{"pending":[]}}' ;;
  error) echo '{"is_error":true,"result":"Not logged in"}' ;;
  exit) echo '{"structured_output":{"pending":[1]}}'; exit 1 ;;
  garbage) echo 'oops' ;;
  sleep) sleep 9; echo '{"structured_output":{"pending":[1]}}' ;;
  slowpart) printf '%s\\n' "$in" | grep -qE '^[0-9]+\\| .*SLOW' && sleep 9; echo "{\\"is_error\\":false,\\"structured_output\\":{\\"pending\\":[$nums]}}" ;;
esac
`)
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  stub('all')
}
const T12 = () => path.join(vdir, 'T-12.md')
const calls = (): string[] => { try { return fs.readFileSync(path.join(sb, 'calls.txt'), 'utf8').split('\n----\n').filter(Boolean) } catch { return [] } }

interface Ev { atype?: string | null; tool: string; input: Record<string, unknown>; sid?: string }
function run(e: Ev, opt: { hook?: string; noClaude?: boolean } = {}): { out: string; err: string; ms: number } {
  const ev: Record<string, unknown> = { session_id: e.sid ?? SID, transcript_path: path.join(sb, 't.jsonl'), cwd: proj }
  if (e.atype !== null) ev.agent_type = e.atype ?? 'prdt-po'
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: `toolu_${++n}` })
  let PATH = `${bin}:/usr/bin:/bin`
  if (opt.noClaude) {
    const nb = path.join(sb, 'nobin')
    if (!fs.existsSync(nb)) { fs.mkdirSync(nb); fs.symlinkSync(PY3, path.join(nb, 'python3')) }
    PATH = `${nb}:/bin`
  }
  const t0 = process.hrtime.bigint()
  const r = spawnSync('/bin/bash', [opt.hook ?? HOOK], { input: JSON.stringify(ev), encoding: 'utf8', cwd: proj, env: { HOME: sb, PATH, PRDT_HOME: home }, timeout: 30000 })   // T-1862: a blocked hook fails, never hangs
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  expect(r.status, r.stderr).toBe(0)
  return { out: r.stdout, err: r.stderr, ms }
}
function deny(out: string): string {
  expect(out, 'expected a deny').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
const LINE = '- 2026-12-16 PO: No.5/No.6 forks pending 션님.'
const editLog = (line: string, file = T12()) => ({ tool: 'Edit', input: { file_path: file, old_string: '- 2026-12-16 PO: dev1 dispatched.\n', new_string: `- 2026-12-16 PO: dev1 dispatched.\n${line}\n` } })
const bash = (command: string) => ({ tool: 'Bash', input: { command } })

describe.skipIf(!READY)('T-1836 — a pending user choice written into a work ticket', () => {
  beforeEach(mk)

  test('Edit: the judge sees the added line with its section; refused once naming `prdt tickets options`; the identical write again passes with no judge call', () => {
    const r = deny(run(editLog(LINE)).out)
    expect(r).toMatch(/^\[prdt pending choice\] /)
    expect(r).toContain('`prdt tickets options <id of this ticket>`')
    expect(r).toContain('naming the decision id it prints')
    expect(r).toContain('No.5/No.6 forks pending')
    expect(Buffer.byteLength(r)).toBeLessThan(400)
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).toContain(`1| ${LINE}`)
    expect(calls()[0]).toContain('section: ## log')
    expect(run(editLog(LINE)).out).toBe('')
    expect(calls()).toHaveLength(1)
    // another pending line in the same session is judged and refused on its own
    expect(deny(run(editLog('- 2026-12-16 PO: 입력 방식 두 갈래 션님 선택 대기.')).out)).toContain('선택 대기')
    expect(fs.readdirSync(path.join(home, 'run', 'pending-choice')).every(f => f.startsWith(`${SID}.`))).toBe(true)
  })

  test('the judge decides: an answer of none → no refusal, no marker', () => {
    stub('none')
    expect(run(editLog(LINE)).out).toBe('')
    expect(calls()).toHaveLength(1)
    expect(fs.existsSync(path.join(home, 'run', 'pending-choice'))).toBe(false)
  })

  test('pre-filter miss: an ordinary line never calls the judge', () => {
    expect(run(editLog('- 2026-12-16 PO: dev2 → abc123, 관련 시험 통과.')).out).toBe('')
    expect(calls()).toHaveLength(0)
  })

  test('Write of a new ticket: body lines go to the judge, a quote continued from the line above and blockquotes do not', () => {
    stub('none')
    const content = work().replace('## problem\n- x\n', '## problem\n- 션님: *"po가 이렇게만\n확인 대기 중: 선택을 기다리고 있어요."*\n> - forks pending user\n- 확인 대기 중: PDF 읽기 방식\n')
    expect(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-20.md'), content } }).out).toBe('')
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).toContain('1| - 확인 대기 중: PDF 읽기 방식')
    expect(calls()[0]).not.toMatch(/^\d+\| .*선택을 기다리고 있어요/m)   // judged lines only; the line above may show it
    expect(calls()[0]).not.toMatch(/^\d+\| .*forks pending user/m)
  })

  test('Write of a whole ticket: many lines go to the judge in chunks under one cap — a chunk past the cap passes, an answered chunk still refuses', () => {
    stub('slowpart')
    const lines = Array.from({ length: 30 }, (_, i) => `- 2026-12-16 PO: 갈래 ${i} 션님 선택 대기${i < 6 ? ' SLOW' : ''}.`)
    const content = work().replace('- 2026-12-16 PO: dev1 dispatched.\n', lines.join('\n') + '\n')
    const r = run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-21.md'), content } })
    expect(r.ms).toBeLessThan(7000)
    expect(deny(r.out)).toContain('갈래 6 션님 선택 대기')       // first line of the first answered chunk
    expect(calls()).toHaveLength(5)                                // 30 lines → 5 chunks of 6, side by side
    stub('sleep')
    const all = run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-22.md'), content } })
    expect([all.out, all.err]).toEqual(['', ''])                   // no chunk answered in time: fails open
    expect(all.ms).toBeLessThan(7000)
  })

  test('frame placeholders under ### 목적 / ### 확인 never reach the judge; a real pending line under the same heading does', () => {
    const frame = work().replace('## problem\n- x\n', '## problem\n- x\n\n### 목적\n- (확인 대기)\n\n### 확인\n- (답 대기: 정리 자리)\n')
    expect(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-23.md'), content: frame } }).out).toBe('')
    expect(calls()).toHaveLength(0)
    const real = frame.replace('- (답 대기: 정리 자리)\n', '- (답 대기: 정리 자리)\n- 션님 확인 대기: 표 A/B 중 고르기\n')
    expect(deny(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-24.md'), content: real } }).out)).toContain('표 A/B 중 고르기')
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).not.toMatch(/^\d+\| .*\((확인|답) 대기/m)   // judged lines only; the line above may show it
  })

  test('Bash: the judged text is what the command writes into the ticket — reads, deletions and resolutions call no judge', () => {
    const t = T12()
    for (const c of [`grep -n '선택 대기' ${t} > ${sb}/hits.txt`, `grep -q 'forks pending' ${t} >/dev/null`, `wc -l ${t} > ${sb}/n  # pending fork check`,
      `sed -i '' '/션님 선택 대기/d' ${t}`, `sed -i '' 's/션님 선택 대기/션님 A 고름 (T-20)/' ${t}`,
      `prdt tickets new --type decision --slug x && echo '- PO: 션님 선택 대기 → 새 결정 티켓' >> ${t}`]) {
      expect(run(bash(c)).out, c).toBe('')
    }
    expect(calls()).toHaveLength(0)
    const r = deny(run(bash(`cd ${path.join(proj, 'docs', 'p', 'tickets')} && printf '%s\\n' "${LINE}" >> v1.0/T-12.md`)).out)
    expect(r).toContain('No.5/No.6 forks pending')
    expect(r).not.toContain('printf')
    expect(calls()[0]).toContain(`1| ${LINE}`)
    expect(calls()[0]).not.toContain('>>')
    expect(deny(run(bash(`cat >> ${t} <<'EOF'\n- PO: options A/B awaiting 션님\nEOF`)).out)).toContain('options A/B awaiting')
  })

  test('Bash: awk into a temp file moved onto the ticket — the judge sees the new file minus the old (QA d-v119-t1836-qa2)', () => {
    const t = T12()
    const add = '- 2026-12-16 PO: 션님 선택 기다림 (A 유지 / B 교체)'
    const r = deny(run(bash(`awk '/^## log/{print; print "${add}"; next}1' ${t} > ${sb}/t.tmp && mv ${sb}/t.tmp ${t}`)).out)
    expect(r).toContain('A 유지 / B 교체')
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).toContain(`1| ${add}`)
    expect(calls()[0]).not.toMatch(/^\d+\| (## log|- 2026-12-16 PO: dev1 dispatched\.)$/m)   // lines the ticket already holds
    expect(run(bash(`awk '{print} END{print "- 2026-12-16 PO: dev1 dispatched."}' ${t} > ${sb}/u.tmp && mv ${sb}/u.tmp ${t}`)).out).toBe('')
    expect(calls()).toHaveLength(1)
  })

  test('an `assignee: user` ticket waits on the user in its own lane: its `### decisions` lines call no judge', () => {
    const user = work().replace('assignee: developer', 'assignee: user').replace('## log', '### decisions\n- 키를 로컬 테스트 키와 같이 쓸지 따로 발급할지: 션님 결정.\n\n## log')
    expect(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-30.md'), content: user } }).out).toBe('')
    fs.writeFileSync(path.join(vdir, 'T-30.md'), user)
    expect(run(editLog(LINE, path.join(vdir, 'T-30.md'))).out).toBe('')
    expect(calls()).toHaveLength(0)
  })

  test('carrying: a line naming an open decision passes without a judge call; it carries no other pending line of the ticket', () => {
    fs.writeFileSync(path.join(vdir, 'T-13.md'), decision('T-13', 'T-12 의 No.5 · No.6'))
    expect(run(editLog(LINE + ' → T-13')).out).toBe('')
    expect(calls()).toHaveLength(0)
    expect(deny(run(editLog('- 2026-12-16 PO: PDF 읽기 방식 션님 선택 대기.')).out)).toContain('PDF 읽기 방식')   // QA: a decision naming T-12 no longer carries all
    expect(calls()[0]).toContain('- T-13: T-12 의 No.5 · No.6')                                                      // the judge is told the open decisions
  })

  test('no refusal and no judge call: decision ticket · non-PO · plain session · non-ticket file', () => {
    fs.writeFileSync(path.join(vdir, 'T-13.md'), decision('T-13', 'No.5 vs No.6'))
    expect(run(editLog(LINE, path.join(vdir, 'T-13.md'))).out).toBe('')
    expect(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-14.md'), content: decision('T-14', LINE) } }).out).toBe('')
    expect(run({ ...editLog(LINE), atype: 'prdt-developer' }).out).toBe('')
    expect(run({ ...editLog(LINE), atype: null }).out).toBe('')
    expect(run({ tool: 'Write', input: { file_path: path.join(proj, 'docs', 'p', 'artifacts', 'v1.0', 'a.md'), content: LINE } }).out).toBe('')
    expect(calls()).toHaveLength(0)
  })

  test('fails open with no output: judge error result · non-zero exit · garbage · timeout (≤ 5 s) · no claude CLI', () => {
    for (const m of ['error', 'exit', 'garbage'] as const) {
      stub(m)
      const r = run(editLog(LINE))
      expect([r.out, r.err], m).toEqual(['', ''])
    }
    stub('sleep')
    const r = run(editLog(LINE))
    expect([r.out, r.err]).toEqual(['', ''])
    expect(r.ms).toBeLessThan(7000)
    expect(run(editLog(LINE), { noClaude: true }).out).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'pending-choice'))).toBe(false)
  })

  // T-1862 (QA d-v119-t1860-qa1 S3): the fail-open used to leave nothing behind.
  test('T-1862: each judge failure appends one line (UTC time · reason class, no ticket text) to run/pending-choice-judge.log, 0600', () => {
    const log = path.join(home, 'run', 'pending-choice-judge.log')
    const cases: [string, () => void, Parameters<typeof run>[1]][] = [
      ['error', () => stub('error'), {}], ['error', () => stub('exit'), {}], ['unreadable', () => stub('garbage'), {}],
      ['timeout', () => stub('sleep'), {}], ['no-claude', () => {}, { noClaude: true }],
    ]
    cases.forEach(([cls, set, opt], i) => {
      set()
      expect(run(editLog(LINE), opt).out, cls).toBe('')
      const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
      expect(lines, cls).toHaveLength(i + 1)
      expect(lines[i]).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ judge-fail ${cls}$`))
    })
    const body = fs.readFileSync(log, 'utf8')
    for (const leak of ['T-12', 'No.5', 'forks', proj]) expect(body).not.toContain(leak)
    expect(fs.statSync(log).mode & 0o777).toBe(0o600)
    // an answer (refusal or none) logs nothing
    stub('none')
    run(editLog(LINE))
    expect(fs.readFileSync(log, 'utf8')).toBe(body)
  })

  test('T-1862: the judge-fail log is bounded, refuses a symlink, and never breaks the fail-open', () => {
    const run_ = path.join(home, 'run')
    fs.mkdirSync(run_, { recursive: true })
    const log = path.join(run_, 'pending-choice-judge.log')
    fs.writeFileSync(log, 'x'.repeat(64 * 1024), { mode: 0o644 })
    stub('error')
    expect(run(editLog(LINE)).out).toBe('')
    expect(fs.readFileSync(log, 'utf8')).toMatch(/^\S+ judge-fail error\n$/)
    expect(fs.statSync(log).mode & 0o777).toBe(0o600)
    fs.rmSync(log)
    const target = path.join(sb, 'elsewhere.txt')
    fs.writeFileSync(target, 'keep\n')
    fs.symlinkSync(target, log)
    const r = run(editLog(LINE))
    expect([r.out, r.err]).toEqual(['', ''])
    expect(fs.readFileSync(target, 'utf8')).toBe('keep\n')
  })

  // T-1862 (QA d-v119-t1862-qa1): a hardlinked log let the truncate reach another file; a FIFO blocked the hook.
  test('T-1862: the judge-fail log refuses a hardlink (other file untouched, even past the cap) and a FIFO (no block)', () => {
    const run_ = path.join(home, 'run')
    fs.mkdirSync(run_, { recursive: true })
    const log = path.join(run_, 'pending-choice-judge.log')
    const other = path.join(sb, 'other.txt')
    const big = 'k'.repeat(64 * 1024)
    fs.writeFileSync(other, big)
    fs.linkSync(other, log)
    stub('error')
    const r = run(editLog(LINE))
    expect([r.out, r.err]).toEqual(['', ''])
    expect(fs.readFileSync(other, 'utf8')).toBe(big)
    fs.rmSync(log)
    expect(spawnSync('mkfifo', [log]).status).toBe(0)
    const f = run(editLog(LINE))
    expect([f.out, f.err]).toEqual(['', ''])
    expect(f.ms).toBeLessThan(5000)
    expect(fs.lstatSync(log).isFIFO()).toBe(true)
  })

  test.skipIf(ROOT_USER)('fails open with no output: unreadable or non-UTF-8 ticket · unlistable version folder', () => {
    fs.chmodSync(T12(), 0o000)
    expect(run(editLog(LINE)).out).toBe('')
    expect(run(bash(`echo '${LINE}' >> ${T12()}`)).out).toBe('')
    fs.chmodSync(T12(), 0o644)
    fs.writeFileSync(T12(), Buffer.concat([Buffer.from(work()), Buffer.from([0xff, 0xfe, 0x0a])]))
    expect(run(editLog(LINE)).out).toBe('')
    fs.writeFileSync(T12(), work())
    fs.chmodSync(vdir, 0o300)
    expect(run(editLog(LINE)).out).toBe('')
    fs.chmodSync(vdir, 0o755)
    expect(calls()).toHaveLength(0)
  })

  test('fails open with no output: prdt_lanes missing, broken, or stale (no pending-choice functions)', () => {
    const hooks = path.join(sb, 'inst', 'hooks')
    fs.mkdirSync(hooks, { recursive: true })
    const h = path.join(hooks, 'prdt-pending-choice-gate.sh')
    fs.copyFileSync(HOOK, h)
    for (const lanes of [null, 'raise ImportError("x")\n', 'def (:\n', 'def read_ticket_text(p):\n    return open(p).read()\n']) {
      const lp = path.join(sb, 'inst', 'prdt_lanes.py')
      if (lanes === null) fs.rmSync(lp, { force: true }); else fs.writeFileSync(lp, lanes)
      const r = run(editLog(LINE), { hook: h })
      expect([r.out, r.err], String(lanes)).toEqual(['', ''])
    }
  })

  test('per-call cost (N=40 each): non-PO · PO pre-filter miss · PO judge path (stub judge) · refusal', () => {
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    const other = Array.from({ length: 40 }, () => run({ ...editLog('- x'), atype: 'prdt-developer' }).ms)
    const miss = Array.from({ length: 40 }, () => run(editLog('- 2026-12-16 PO: dev2 → abc123, 관련 시험 통과.')).ms)
    stub('none')
    const judged = Array.from({ length: 40 }, () => run(editLog(LINE)).ms)
    stub('all')
    const refuse = Array.from({ length: 40 }, (_, i) => run({ ...editLog(LINE), sid: `cost-${i}` }).ms)
    console.log(`[T-1836 cost] median ms (N=40) — non-PO: ${med(other).toFixed(1)} · PO pre-filter miss: ${med(miss).toFixed(1)} · PO judge path, stub judge: ${med(judged).toFixed(1)} · refusal, stub judge: ${med(refuse).toFixed(1)}`)
    expect(med(other)).toBeLessThan(med(judged))
  })
})
