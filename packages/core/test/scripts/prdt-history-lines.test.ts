/**
 * prdt-history-lines.test.ts — T-609: a line in an injected file (override · hot
 * discipline) that only says where a rule came from is named at write time (the
 * PostToolUse word-list hook) and by `prdt doctor`, beside the line caps.
 *
 * Contrast fixtures: PO_AFTER is the project PO override as first committed to the
 * meta repo (51969d6ec, 307 B). PO_BEFORE is that file plus the three history lines
 * the 2026-09-11 log describes (`Source:` · `Precedent:` · `Symptom:`, 471 B → 778 B);
 * the before file was never committed, so those three lines are a reconstruction
 * held to the logged sizes.
 */

import path from 'path'
import fs from 'fs'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { prdtCall } from '../helpers/prdt-call'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-wordlist-check.sh')
const REPO_DISCIPLINE = path.join(CORE_ROOT, 'discipline')

const PO_AFTER = [
  '# PO — project overrides (productune)',
  '',
  '- Rule goes where fact lives. Actor that knows fact by itself owns rule.',
  '- PO needs worker playbook name to fix defect → fix sits wrong place.',
  "- Before writing ticket acceptance: fix adds line to PO layer, fact is worker's own → move acceptance to worker layer.",
].join('\n') + '\n'
const HISTORY = [
  '- Source: user, verbatim 2026-09-11 — "규율 후보는 프로젝트 오버라이드겠다 그치. 얘도 english caveman으로." Approval = this line; no 2-observation wait.',
  '- Precedent: T-586 (override store shape fix), T-578 (agent stub restated discipline), T-607 (PO acceptance named worker playbook `ds-3up`).',
  '- Symptom: PO draft acceptance told `define-entry` to call `ds-3up` → PO habit grew one line carried every turn; the designer already owned this fact.',
]
const PO_BEFORE = PO_AFTER + HISTORY.join('\n') + '\n'

let sandbox: string
let machineHome: string
let projectDir: string

const tpl = fileTemplate('prdt-history-lines-', (r) => {
  sandbox = r
  machineHome = path.join(sandbox, 'prdt-home')
  fs.mkdirSync(machineHome, { recursive: true })
  projectDir = path.join(sandbox, 'proj')
  fs.mkdirSync(projectDir, { recursive: true })
  execFileSync('python3', [PRDT_CLI, 'init', '--json', '--slug', 'proj', '--yes'], {
    cwd: projectDir, env: { ...process.env, PRDT_LANG: 'en', PRDT_HOME: machineHome },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
})
afterAll(() => tpl.dispose())
beforeEach(() => {
  sandbox = tpl.clone()
  machineHome = path.join(sandbox, 'prdt-home')
  projectDir = path.join(sandbox, 'proj')
})
afterEach(() => fs.rmSync(sandbox, { recursive: true, force: true }))

const env = () => ({ PRDT_HOME: machineHome, PRDT_DISCIPLINE: REPO_DISCIPLINE })
const projectPo = () => path.join(projectDir, '.prdt', 'overrides', 'po.md')

function writeFile(f: string, body: string) {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, body)
}

function runHook(ev: object): string {
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's-t609', cwd: projectDir, ...ev }),
    env: { ...process.env, ...env() }, encoding: 'utf-8', timeout: subprocessTimeout('cli'),
  })
  const out = r.stdout.trim()
  return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : ''
}

describe('history_line_reasons — what counts as history', () => {
  const reasons = (line: string) =>
    prdtCall(projectDir, `[" · ".join(history_line_reasons(${JSON.stringify(line)})) or "-"]`, env())[0]

  test('each class, and a behavior line stays clean', () => {
    expect(reasons('- Source: user said so')).toBe('provenance label')
    expect(reasons('- **출처**: 사용자 축자')).toBe('provenance label')
    expect(reasons('- Run the probe before relaying (T-1462).')).toBe('ticket id')
    expect(reasons('- measured 2026-08-12 on this machine')).toBe('date')
    expect(reasons('- this mistake was seen 3 times in v1.15')).toBe('precedent count')
    expect(reasons('- 같은 형태 9건째')).toBe('precedent count')
    expect(reasons('- Kill only PIDs this dispatch wrote, never by name.')).toBe('-')
    expect(reasons('- Close `T-NNN` before opening the next one.')).toBe('-')
  })

  test('a wiki citation survives, even when its slug holds a date or an id', () => {
    expect(reasons('- Details: `machine:fact--qa-cua-vm`.')).toBe('-')
    expect(reasons('- Details: machine:fact--2026-09-11-incident.')).toBe('-')
    expect(reasons('- Details: `docs/_shared/wiki/learning--T-609-probe.md`.')).toBe('-')
  })
})

describe('prdt doctor — override history lines, beside the cap (T-609)', () => {
  const doctor = () => prdtCall(projectDir, 'override_history_warnings(root)', env()).join('\n')

  test('positive: the 778 B before file names its three history lines', () => {
    expect(Buffer.byteLength(PO_BEFORE)).toBe(778)
    writeFile(projectPo(), PO_BEFORE)
    const out = doctor()
    expect(out).toMatch(/override: project po\.md L6 is a history line \(provenance label · date\)/)
    expect(out).toMatch(/override: project po\.md L7 is a history line \(provenance label · ticket id\)/)
    expect(out).toMatch(/override: project po\.md L8 is a history line \(provenance label\)/)
    expect(out.split('\n')).toHaveLength(3)
  })

  test('negative: the 307 B corrected file says nothing', () => {
    expect(Buffer.byteLength(PO_AFTER)).toBe(307)
    writeFile(projectPo(), PO_AFTER)
    expect(doctor()).toBe('')
  })

  test('the machine layer and the playbook store are read too', () => {
    writeFile(path.join(machineHome, 'overrides', 'qa.md'), '- Boot the VM first (T-591).\n')
    writeFile(path.join(machineHome, 'overrides', 'playbooks', 'grill.md'), '- History: added after v1.9.\n')
    const out = doctor()
    expect(out).toMatch(/override: machine qa\.md L1 is a history line \(ticket id\)/)
    expect(out).toMatch(/override: machine playbooks\/grill\.md L1 is a history line \(provenance label\)/)
  })
})

describe('prdt doctor — hot discipline history lines (T-609)', () => {
  test('silent on the repo discipline set; names a line added to a copy of it', () => {
    expect(prdtCall(projectDir, 'discipline_history_warnings(droot)', env())).toEqual([])
    const copy = path.join(sandbox, 'pkg', 'discipline')
    fs.cpSync(REPO_DISCIPLINE, copy, { recursive: true })
    fs.appendFileSync(path.join(copy, 'developer', 'habit.md'), '- Learned 2026-09-10 the hard way.\n')
    const out = prdtCall(projectDir, 'discipline_history_warnings(droot)', { ...env(), PRDT_DISCIPLINE: copy })
    expect(out.join('\n')).toMatch(/discipline: developer\/habit\.md L\d+ is a history line \(date\)/)
  })
})

describe('write-time notice — the session that wrote it hears it that turn (T-609)', () => {
  test('positive: Write of the before file names lines 6-8', () => {
    writeFile(projectPo(), PO_BEFORE)
    const ctx = runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: PO_BEFORE }, tool_response: {} })
    expect(ctx).toMatch(/^\[prdt history-line\] \.prdt\/overrides\/po\.md is injected into sessions; 3 added line/)
    expect(ctx).toMatch(/- line 6 \(provenance label · date\)/)
    expect(ctx).toMatch(/- line 7 \(provenance label · ticket id\)/)
    expect(ctx).toMatch(/- line 8 \(provenance label\)/)
  })

  test('negative: Write of the corrected file is silent', () => {
    writeFile(projectPo(), PO_AFTER)
    expect(runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: PO_AFTER }, tool_response: {} })).toBe('')
  })

  test('an Edit is judged by the lines it adds, not the history already in the file', () => {
    writeFile(projectPo(), PO_BEFORE.replace('owns rule.', 'owns the rule.'))
    const ctx = runHook({ tool_name: 'Edit', tool_input: { file_path: projectPo(),
      old_string: 'Actor that knows fact by itself owns rule.', new_string: 'Actor that knows fact by itself owns the rule.' } })
    expect(ctx).toBe('')
  })

  test('a hot discipline file is covered; a non-injected docs file is not', () => {
    const habit = path.join(sandbox, 'pkg', 'discipline', 'qa', 'habit.md')
    writeFile(habit, '# QA habit\n- Smoke first.\n- Recorded twice in v1.15 retro.\n')
    const ctx = runHook({ tool_name: 'Edit', tool_input: { file_path: habit, old_string: '- Smoke first.',
      new_string: '- Smoke first.\n- Recorded twice in v1.15 retro.' } })
    expect(ctx).toMatch(/line 3 \(precedent count\)/)
    const note = path.join(projectDir, 'docs', 'notes.md')
    writeFile(note, '- Source: T-1 2026-01-01\n')
    expect(runHook({ tool_name: 'Write', tool_input: { file_path: note, content: '- Source: T-1 2026-01-01\n' } }))
      .not.toMatch(/history-line/)
  })
})
