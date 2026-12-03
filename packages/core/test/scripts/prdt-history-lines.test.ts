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
// Pinned whole (QA grill on T-609): the rows' quoted text is the line cut at 80 code points.
const TAIL = ' — keep the rule, move the provenance to the ticket or the wiki log'
const ROW6 = '(provenance label · date): "- Source: user, verbatim 2026-09-11 — "규율 후보는 프로젝트 오버라이드겠다 그치. 얘도 english cavema"'
const ROW7 = '(provenance label · ticket id): "- Precedent: T-586 (override store shape fix), T-578 (agent stub restated discip"'
const ROW8 = '(provenance label): "- Symptom: PO draft acceptance told `define-entry` to call `ds-3up` → PO habit g"'
const notice = (shown: string, n: number) =>
  `[prdt history-line] ${shown} is injected; ${n} added line(s) are history. ` +
  'This turn: keep the rule, move the provenance to the ticket or the wiki log.'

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

  test('a prefixed ticket id is an id too (T-PATCH-003 · T-ARC-001); a placeholder is not', () => {
    expect(reasons('- Re-run the smoke after a patch (T-PATCH-003).')).toBe('ticket id')
    expect(reasons('- Keep the boundary (T-ARC-001).')).toBe('ticket id')
    expect(reasons('- Name the patch `T-PATCH-NNN` in the commit.')).toBe('-')
    expect(reasons('- Use GPT-4 for the probe.')).toBe('-')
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
    expect(doctor().split('\n')).toEqual([
      `override: project po.md L6 history line ${ROW6}${TAIL}`,
      `override: project po.md L7 history line ${ROW7}${TAIL}`,
      `override: project po.md L8 history line ${ROW8}${TAIL}`,
    ])
  })

  test('negative: the 307 B corrected file says nothing', () => {
    expect(Buffer.byteLength(PO_AFTER)).toBe(307)
    writeFile(projectPo(), PO_AFTER)
    expect(doctor()).toBe('')
  })

  test('the machine layer and the playbook store are read too', () => {
    writeFile(path.join(machineHome, 'overrides', 'qa.md'), '- Boot the VM first (T-591).\n')
    writeFile(path.join(machineHome, 'overrides', 'playbooks', 'grill.md'), '- History: added after v1.9.\n')
    expect(doctor().split('\n')).toEqual([
      `override: machine qa.md L1 history line (ticket id): "- Boot the VM first (T-591)."${TAIL}`,
      `override: machine playbooks/grill.md L1 history line (provenance label): "- History: added after v1.9."${TAIL}`,
    ])
  })
})

describe('prdt doctor — hot discipline history lines (T-609)', () => {
  test('silent on the repo discipline set; names a line added to a copy of it', () => {
    expect(prdtCall(projectDir, 'discipline_history_warnings(droot)', env())).toEqual([])
    const copy = path.join(sandbox, 'pkg', 'discipline')
    fs.cpSync(REPO_DISCIPLINE, copy, { recursive: true })
    const habitCopy = path.join(copy, 'developer', 'habit.md')
    const addedAt = fs.readFileSync(habitCopy, 'utf8').split('\n').length
    fs.appendFileSync(habitCopy, '- Learned 2026-09-10 the hard way.\n')
    const out = prdtCall(projectDir, 'discipline_history_warnings(droot)', { ...env(), PRDT_DISCIPLINE: copy })
    expect(out).toEqual([
      `discipline: developer/habit.md L${addedAt} history line (date): "- Learned 2026-09-10 the hard way."${TAIL}`,
    ])
  })
})

describe('write-time notice — the session that wrote it hears it that turn (T-609)', () => {
  test('positive: Write of the before file names lines 6-8', () => {
    writeFile(projectPo(), PO_BEFORE)
    const ctx = runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: PO_BEFORE }, tool_response: {} })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 3), `- L6 ${ROW6}`, `- L7 ${ROW7}`, `- L8 ${ROW8}`].join('\n'))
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
    expect(ctx).toBe([notice(habit, 1), '- L3 (precedent count): "- Recorded twice in v1.15 retro."'].join('\n'))
    const note = path.join(projectDir, 'docs', 'notes.md')
    writeFile(note, '- Source: T-1 2026-01-01\n')
    expect(runHook({ tool_name: 'Write', tool_input: { file_path: note, content: '- Source: T-1 2026-01-01\n' } }))
      .not.toMatch(/history-line/)
  })
})

describe('write-time notice — which lines, at which line number (T-609 QA grill)', () => {
  const PO = ['# PO', '- Kill only own PIDs.', '- Boot the VM first (T-591).', '- Smoke first.'].join('\n') + '\n'

  test('a Write whose structuredPatch is [] (no-op rewrite) prints nothing', () => {
    writeFile(projectPo(), PO_BEFORE)
    expect(runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: PO_BEFORE },
      tool_response: { type: 'update', filePath: projectPo(), content: PO_BEFORE, structuredPatch: [], originalFile: PO_BEFORE } })).toBe('')
  })

  test('a create (structuredPatch [], type create) judges the whole content', () => {
    writeFile(projectPo(), PO)
    const ctx = runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: PO },
      tool_response: { type: 'create', filePath: projectPo(), content: PO, structuredPatch: [], originalFile: null } })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 1), '- L3 (ticket id): "- Boot the VM first (T-591)."'].join('\n'))
  })

  test('a Write patch places a duplicated line on the occurrence it added', () => {
    const after = PO + '- Boot the VM first (T-591).\n'
    writeFile(projectPo(), after)
    const ctx = runHook({ tool_name: 'Write', tool_input: { file_path: projectPo(), content: after },
      tool_response: { type: 'update', structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3,
        lines: [' - Boot the VM first (T-591).', ' - Smoke first.', '+- Boot the VM first (T-591).'] }] } })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 1), '- L5 (ticket id): "- Boot the VM first (T-591)."'].join('\n'))
  })

  const MID = '- L2 (ticket id): "- Kill only own PIDs (T-12)."'
  test('a mid-line Edit that appends an id reports its real line, without a patch', () => {
    writeFile(projectPo(), PO.replace('own PIDs.', 'own PIDs (T-12).'))
    const ctx = runHook({ tool_name: 'Edit', tool_input: { file_path: projectPo(), old_string: 'own PIDs.', new_string: 'own PIDs (T-12).' } })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 1), MID].join('\n'))
  })

  test('a mid-line Edit reports its real line from the patch', () => {
    writeFile(projectPo(), PO.replace('own PIDs.', 'own PIDs (T-12).'))
    const ctx = runHook({ tool_name: 'Edit', tool_input: { file_path: projectPo(), old_string: 'own PIDs.', new_string: 'own PIDs (T-12).' },
      tool_response: { structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3,
        lines: [' # PO', '-- Kill only own PIDs.', '+- Kill only own PIDs (T-12).', ' - Boot the VM first (T-591).'] }] } })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 1), MID].join('\n'))
  })

  test('an Edit that duplicates a line reports the added occurrence, not the first match', () => {
    writeFile(projectPo(), PO + '- Boot the VM first (T-591).\n')
    const ctx = runHook({ tool_name: 'Edit', tool_input: { file_path: projectPo(), old_string: '- Smoke first.',
      new_string: '- Smoke first.\n- Boot the VM first (T-591).' } })
    expect(ctx).toBe([notice('.prdt/overrides/po.md', 1), '- L5 (ticket id): "- Boot the VM first (T-591)."'].join('\n'))
  })
})

describe('fork-0 filter — `/.prdt/overrides/` is judged on tool_input.file_path only (T-609 QA grill)', () => {
  // The hook copied beside a stub `prdt` that only says it started: whether python3 runs
  // is the cost question, so the stub's word is the observation.
  function stubRun(ev: object): string {
    const dir = path.join(sandbox, 'stub', 'scripts')
    fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true })
    fs.copyFileSync(HOOK, path.join(dir, 'hooks', 'prdt-wordlist-check.sh'))
    fs.writeFileSync(path.join(dir, 'prdt'), 'import sys\nsys.stdin.read()\nprint("STARTED")\n')
    return spawnSync('bash', [path.join(dir, 'hooks', 'prdt-wordlist-check.sh')], {
      input: JSON.stringify({ hook_event_name: 'PostToolUse', cwd: projectDir, ...ev }),
      env: { ...process.env, PRDT_HOME: path.join(sandbox, 'no-home') }, encoding: 'utf-8', timeout: subprocessTimeout('cli'),
    }).stdout.trim()
  }

  test('a script whose content names an override path does not start python3', () => {
    const sh = path.join(projectDir, 'tools', 'flip.sh')
    expect(stubRun({ tool_name: 'Edit',
      tool_input: { file_path: sh, old_string: 'a', new_string: 'f="$HOME/.prdt/overrides/qa.md"' },
      tool_response: { filePath: sh, originalFile: 'cat "$HOME/.prdt/overrides/po.md"\n', structuredPatch: [] } })).toBe('')
  })

  test('a write to an override file still starts it (either layer, the playbook store)', () => {
    const home = path.join(sandbox, 'home', '.prdt', 'overrides')   // the default PRDT_HOME shape
    for (const fp of [projectPo(), path.join(home, 'qa.md'), path.join(home, 'playbooks', 'grill.md')]) {
      expect(stubRun({ tool_name: 'Edit', tool_input: { file_path: fp, old_string: 'a', new_string: 'b' },
        tool_response: { filePath: fp, originalFile: 'a\n' } })).toBe('STARTED')
    }
  })
})
