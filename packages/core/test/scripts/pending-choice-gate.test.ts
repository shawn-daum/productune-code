/**
 * prdt-pending-choice-gate.sh — T-1836.
 *
 * WHY: po/unticketed-question, 7th recurrence (story-studio T-STR-126 · 128): the PO wrote the user's pending
 * choices only into work-ticket log lines, no open decision ticket carried them. The hook refuses that write
 * once (PreToolUse deny naming `prdt tickets new --type decision`); the identical write again passes.
 *
 * Every run uses a sandbox PRDT_HOME and project (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT } from '../helpers/install-fixture'
import { RECORDED } from './pending-choice-matcher.test'

const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-pending-choice-gate.sh')
const READY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-1836'

let sb: string, home: string, proj: string, vdir: string, n = 0
const work = () => '---\nid: T-12\nslug: w\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-12-16\n---\n## problem\n- x\n\n## log\n- 2026-12-16 PO: dev1 dispatched.\n'
const decision = (id: string, body: string) => `---\nid: ${id}\nslug: d\ntype: decision\nstatus: open\nassignee: user\ncreated: 2026-12-16\n---\n## problem\n${body}\n\n## options\n\n## outcome\n`

function mk(): void {
  sb = fs.realpathSync(tmpDir('pc-gate-'))
  home = path.join(sb, 'prdt')
  fs.mkdirSync(home, { recursive: true })
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(home, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(home, 'doctrine.md'))
  proj = path.join(sb, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  vdir = path.join(proj, 'docs', 'p', 'tickets', 'v1.0')
  fs.mkdirSync(vdir, { recursive: true })
  fs.writeFileSync(path.join(vdir, 'T-12.md'), work())
}
const T12 = () => path.join(vdir, 'T-12.md')

interface Ev { atype?: string | null; tool: string; input: Record<string, unknown>; sid?: string }
function run(e: Ev): { out: string; ms: number } {
  const ev: Record<string, unknown> = { session_id: e.sid ?? SID, transcript_path: path.join(sb, 't.jsonl'), cwd: proj }
  if (e.atype !== null) ev.agent_type = e.atype ?? 'prdt-po'
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: `toolu_${++n}` })
  const t0 = process.hrtime.bigint()
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', cwd: proj, env: { ...process.env, PRDT_HOME: home } })
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  expect(r.status, r.stderr).toBe(0)
  return { out: r.stdout, ms }
}
function deny(out: string): string {
  expect(out, 'expected a deny').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
const editLog = (line: string, file = T12()) => ({ tool: 'Edit', input: { file_path: file, old_string: '- 2026-12-16 PO: dev1 dispatched.\n', new_string: `- 2026-12-16 PO: dev1 dispatched.\n${line}\n` } })
const echoLog = (line: string) => ({ tool: 'Bash', input: { command: `cd ${path.join(proj, 'docs', 'p', 'tickets')} && printf '%s\\n' "${line}" >> v1.0/T-12.md` } })
const pyLog = (line: string) => ({ tool: 'Bash', input: { command: `python3 - <<'EOF'\np='docs/p/tickets/v1.0/T-12.md'; s=open(p).read()\nopen(p,'w').write(s+${JSON.stringify(line + '\n')})\nEOF` } })

describe.skipIf(!READY)('T-1836 — a pending user choice written into a work ticket', () => {
  beforeEach(mk)

  test('Edit: refused once naming `prdt tickets new --type decision`; the identical write again passes', () => {
    const line = '- 2026-12-16 PO: No.5/No.6 forks pending 션님.'
    const r = deny(run(editLog(line)).out)
    expect(r).toMatch(/^\[prdt pending choice\] /)
    expect(r).toContain('`prdt tickets new --type decision`')
    expect(r).toContain('No.5/No.6 forks pending')
    expect(Buffer.byteLength(r)).toBeLessThan(400)
    expect(run(editLog(line)).out).toBe('')
    // another pending choice in the same session is refused on its own
    expect(deny(run(editLog('- 2026-12-16 PO: 입력 방식 두 갈래 션님 선택 대기.')).out)).toContain('선택 대기')
    expect(fs.readdirSync(path.join(home, 'run', 'pending-choice')).every(f => f.startsWith(`${SID}.`))).toBe(true)
  })

  test('replay of the recorded shapes as fixture writes: each refused (Edit · printf >> · python heredoc · Write)', () => {
    for (const [name, line] of RECORDED) {
      for (const shape of [editLog, echoLog, pyLog]) {
        mk()
        expect(deny(run(shape(line)).out), `${name} via ${shape.name}`).toContain('[prdt pending choice]')
      }
      mk()
      expect(deny(run({ tool: 'Write', input: { file_path: T12(), content: work() + line + '\n' } }).out), `${name} via Write`).toContain('`prdt tickets new --type decision`')
    }
  })

  test('no refusal: decision ticket · line naming an open decision · decision in deps · quoted answer · non-PO · non-ticket · ordinary line', () => {
    const line = '- 2026-12-16 PO: No.5/No.6 forks pending 션님.'
    fs.writeFileSync(path.join(vdir, 'T-13.md'), decision('T-13', 'No.5 vs No.6'))
    expect(run(editLog(line, path.join(vdir, 'T-13.md'))).out).toBe('')                       // the decision ticket itself
    expect(run({ tool: 'Write', input: { file_path: path.join(vdir, 'T-14.md'), content: decision('T-14', line) } }).out).toBe('') // a new decision
    expect(run(editLog(line + ' → T-13')).out).toBe('')                                        // names the open decision
    fs.writeFileSync(T12(), work().replace('created:', 'deps: [T-13]\ncreated:'))
    expect(run(editLog(line)).out).toBe('')                                                    // deps carry it
    fs.writeFileSync(T12(), work())
    expect(run(editLog('- 2026-12-16 PO: 션님 「b」 → No.6 으로 감, 선택 대기 끝.')).out).toBe('') // closed, quoting the answer
    expect(run({ ...editLog(line), atype: 'prdt-developer' }).out).toBe('')                   // not the PO
    expect(run({ ...editLog(line), atype: null }).out).toBe('')                               // plain session
    const doc = path.join(proj, 'docs', 'p', 'artifacts', 'v1.0', 'a.md')
    expect(run({ tool: 'Write', input: { file_path: doc, content: line } }).out).toBe('')      // not a ticket
    expect(run(editLog('- 2026-12-16 PO: 병합 통과, dev 반영. 설치 여부 션님 답 대기.')).out).toBe('') // a whether-ask
    expect(run({ tool: 'Bash', input: { command: `grep -n "forks pending 션님" docs/p/tickets/v1.0/T-12.md` } }).out).toBe('') // a read
    expect(fs.existsSync(path.join(home, 'run', 'pending-choice'))).toBe(false)
  })

  test('per-call cost (N=40 each): PO ticket write that passes, a non-PO write, the refusal', () => {
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    const pass = Array.from({ length: 40 }, () => run(editLog('- 2026-12-16 PO: dev2 → abc123, 관련 시험 통과. 병합 대기.')).ms)
    const other = Array.from({ length: 40 }, () => run({ ...editLog('- x'), atype: 'prdt-developer' }).ms)
    const refuse = Array.from({ length: 40 }, (_, i) => run({ ...editLog('- 2026-12-16 PO: No.5/No.6 forks pending 션님.'), sid: `cost-${i}` }).ms)
    // reported by the T-1836 return; asserted only loosely (host load varies)
    console.log(`[T-1836 cost] median ms — PO ticket write passing: ${med(pass).toFixed(1)} · non-PO: ${med(other).toFixed(1)} · refusal: ${med(refuse).toFixed(1)}`)
    expect(med(other)).toBeLessThan(med(refuse))
  })
})
