/**
 * T-1553 (T-1207 M3) — prdt-user-prompt.sh carries the reply · stage · dispatch ·
 * rule-text · return moments when their `discipline/moments/<m>.md` is installed.
 * Fixtures are the M1 drafts (test/fixtures/moments-m1). Real hook runs, sandboxed
 * PRDT_HOME; the real `prdt moment mark` writes the per-session marks.
 *
 * The guard: with NO moment file installed the hook's output is byte-identical to
 * the hook at dev 9dca3812 (user prompt · task-notification · hand-back).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'

vi.setConfig({ testTimeout: 60000 })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-user-prompt.sh')
const FIX = path.join(CORE_ROOT, 'test', 'fixtures', 'moments-m1')
const BASE_REF = '9dca3812'
const SID = 'sess-m3-0001'

const MARKERS: Record<string, string> = {
  reply: 'Operation you or a worker can run',
  stage: 'Checks attach to ENTERING a stage',
  dispatch: 'Tier ladder:',
  'rule-text': 'Wording for hook-injected text',
  return: "A return is one worker's",
}

let tmp = ''
let home = ''
let proj = ''

function setup(moments: string[]) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1553-'))
  home = path.join(tmp, 'home')
  proj = path.join(tmp, 'proj')
  fs.mkdirSync(path.join(home, 'discipline', 'moments'), { recursive: true })
  for (const m of moments) fs.copyFileSync(path.join(FIX, `${m}.md`), path.join(home, 'discipline', 'moments', `${m}.md`))
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  writeState('build')
  fs.mkdirSync(path.join(proj, 'docs', '_shared'), { recursive: true })
  fs.mkdirSync(path.join(proj, 'docs', 'productune', 'tickets', 'v1.17'), { recursive: true })
}
function writeState(stage: string) {
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage, version: 'v1.17', current_task: null }))
}
function writeTicket(id: string, status: string, extra = '', body = '') {
  const p = path.join(proj, 'docs', 'productune', 'tickets', 'v1.17', `${id}.md`)
  fs.writeFileSync(p, `---\nid: ${id}\nstatus: ${status}\ntype: impl\nassignee: developer\n${extra}---\n\n${body}\n`)
  return p
}
function run(event: Record<string, unknown>, env: Record<string, string> = {}, hook = HOOK): string {
  const r = spawnSync('bash', [hook], {
    input: JSON.stringify({ session_id: SID, cwd: proj, ...event }), encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: home, ...env },
  })
  return r.stdout
}
function ctx(out: string): string {
  return out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
}
const ups = (prompt: string, extra: Record<string, unknown> = {}) =>
  ctx(run({ hook_event_name: 'UserPromptSubmit', prompt, ...extra }))
const post = (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown = '', sid = SID) =>
  ctx(run({ hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name, tool_input, tool_response, tool_use_id: 'tu1', session_id: sid }))
const bash = (command: string, tool_response: unknown = '', sid = SID) => post('Bash', { command }, tool_response, sid)
const marked = (m: string, sid = SID) => fs.existsSync(path.join(home, 'run', 'moments', sid, m))
const has = (c: string, m: string) => c.includes(MARKERS[m])

afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = '' })

describe('reply', () => {
  beforeEach(() => setup(['reply', 'stage', 'dispatch', 'rule-text', 'return']))
  test('fires on `prdt wordlist check` once per session and marks', () => {
    expect(has(bash('ls -la'), 'reply')).toBe(false)
    expect(marked('reply')).toBe(false)
    const c = bash('prdt wordlist check /tmp/draft.md')
    expect(has(c, 'reply')).toBe(true)
    expect(c).toContain('[prdt moment reply]')
    expect(marked('reply')).toBe(true)
    expect(has(bash('prdt wordlist check /tmp/draft.md'), 'reply')).toBe(false)
  })
  test('a PostToolUse stays the existing reply hot line when nothing matches', () => {
    expect(bash('ls')).not.toContain('[prdt moment')
  })
})

describe('stage', () => {
  beforeEach(() => setup(['stage', 'reply', 'dispatch', 'rule-text', 'return']))
  test('first prompt fires, same stage does not, a changed stage does', () => {
    writeTicket('T-1', 'open')
    expect(has(ups('hello'), 'stage')).toBe(true)
    expect(marked('stage')).toBe(true)
    expect(has(ups('again'), 'stage')).toBe(false)
    writeState('ship')
    expect(has(ups('now ship'), 'stage')).toBe(true)
    expect(has(ups('and again'), 'stage')).toBe(false)
  })
  test('open tickets reaching 0 fires once', () => {
    writeTicket('T-1', 'open')
    ups('a')
    writeTicket('T-1', 'done')
    expect(has(ups('b'), 'stage')).toBe(true)
    expect(has(ups('c'), 'stage')).toBe(false)
  })
  test('PostToolUse after a po-state write fires when the stage changed, not otherwise', () => {
    writeTicket('T-1', 'open')
    ups('a')
    expect(has(post('Write', { file_path: path.join(proj, '.prdt', 'po-state.json') }), 'stage')).toBe(false)
    writeState('ship')
    expect(has(post('Write', { file_path: path.join(proj, '.prdt', 'po-state.json') }), 'stage')).toBe(true)
    expect(has(ups('next'), 'stage')).toBe(false)
  })
  test('a compaction (marks emptied) lets it render again', () => {
    writeTicket('T-1', 'open')
    ups('a')
    for (const f of fs.readdirSync(path.join(home, 'run', 'moments', SID))) fs.unlinkSync(path.join(home, 'run', 'moments', SID, f))
    expect(has(ups('b'), 'stage')).toBe(true)
  })
})

describe('dispatch and rule-text', () => {
  beforeEach(() => setup(['dispatch', 'rule-text', 'reply', 'stage', 'return']))
  test('early-moment commands fire dispatch once; others do not', () => {
    expect(has(bash('git status'), 'dispatch')).toBe(false)
    for (const [i, cmd] of ['prdt tickets new --slug x', 'prdt tickets fmt T-1', 'prdt track open T-1', 'prdt schedule',
      'prdt wiki refs foo', 'prdt dispatch caps', 'prdt tickets options T-1'].entries()) {
      const sid = `sess-cmd-${i}`
      expect(has(bash(cmd, '', sid), 'dispatch')).toBe(true)
      expect(marked('dispatch', sid)).toBe(true)
      expect(has(bash(cmd, '', sid), 'dispatch')).toBe(false)
    }
  })
  test('a ticket Write/Edit under docs/*/tickets/** fires dispatch', () => {
    const p = writeTicket('T-2', 'open')
    expect(has(post('Write', { file_path: p }), 'dispatch')).toBe(true)
    expect(has(post('Write', { file_path: path.join(proj, 'src', 'a.ts') }, '', 'other'), 'dispatch')).toBe(false)
  })
  test('rule-text rides dispatch only for a discipline ticket (feature: or body)', () => {
    const plain = writeTicket('T-3', 'open', '', 'change the button color')
    const c1 = post('Write', { file_path: plain })
    expect(has(c1, 'dispatch')).toBe(true)
    expect(has(c1, 'rule-text')).toBe(false)
    expect(marked('rule-text')).toBe(false)
    const byFeature = writeTicket('T-4', 'open', 'feature: discipline\n', 'x')
    expect(has(post('Edit', { file_path: byFeature }), 'rule-text')).toBe(true)
    expect(marked('rule-text')).toBe(true)
    const byBody = writeTicket('T-5', 'open', '', 'edit packages/core/scripts/hooks/prdt-x.sh')
    const c3 = post('Write', { file_path: byBody }, '', 'sess-b')
    expect(has(c3, 'dispatch') && has(c3, 'rule-text')).toBe(true)
  })
  test('rule-text via `prdt tickets new` finds the ticket from the response', () => {
    writeTicket('T-6', 'open', '', 'rewrite discipline/po/habit.md wording')
    const c = bash('prdt tickets new --slug y', 'created T-6')
    expect(has(c, 'dispatch') && has(c, 'rule-text')).toBe(true)
  })
})

describe('return', () => {
  beforeEach(() => setup(['return', 'reply', 'stage', 'dispatch', 'rule-text']))
  test('fires on a hand-back prompt only — not on a task-notification or a user prompt', () => {
    expect(has(ups('<task-notification>x</task-notification>'), 'return')).toBe(false)
    expect(has(ups('please continue'), 'return')).toBe(false)
    expect(marked('return')).toBe(false)
    const c = ups('<agent-message from="a1b2">[Subagent hand-back] {"persona":"developer"}</agent-message>')
    expect(has(c, 'return')).toBe(true)
    expect(marked('return')).toBe(true)
    expect(has(ups('<agent-message from="a1b2">[Subagent hand-back] {}</agent-message>'), 'return')).toBe(false)
  })
})

describe('scoping, refusals, failure', () => {
  test('a moment for another persona is not injected; a hot-for-po section is left to session start', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: reply\npersona: designer\nhook: prdt-user-prompt.sh\n---\n## Think\n- DESIGNER-ONLY\n')
    expect(bash('prdt wordlist check x')).not.toContain('DESIGNER-ONLY')
    expect(marked('reply')).toBe(false)
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: reply\npersona: po\nhot_for: {shared: [po]}\n---\n## Shared\n- HOT-FOR-PO\n\n## Think\n- COLD-LINE\n')
    const c = bash('prdt wordlist check x')
    expect(c).toContain('COLD-LINE')
    expect(c).not.toContain('HOT-FOR-PO')
  })
  test('refused names stay silent: bad file name, name/file mismatch, bad session id', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: other\npersona: po\n---\n## Think\n- MISMATCH\n')
    expect(bash('prdt wordlist check x')).not.toContain('MISMATCH')
    fs.copyFileSync(path.join(FIX, 'reply.md'), path.join(d, 'reply.md'))
    expect(has(bash('prdt wordlist check x', '', 'bad sid!'), 'reply')).toBe(false)
    expect(fs.existsSync(path.join(home, 'run', 'moments', 'bad sid!'))).toBe(false)
    fs.rmSync(path.join(d, 'reply.md'))
    expect(bash('prdt wordlist check x')).not.toContain('[prdt moment')
    expect(marked('reply')).toBe(false)
  })
  test('a moment file that fails to parse never drops the prompt or its [prdt …] lines', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'stage.md'), Buffer.from([0xff, 0xfe, 0x00, 0x2d, 0x2d, 0x2d, 0x0a, 0x80]))
    fs.writeFileSync(path.join(d, 'return.md'), '---\nmoment: return\npersona: po\nhot_for: {{{\n')
    const c = ups('<agent-message from="a">[Subagent hand-back] x</agent-message>')
    expect(c).toContain('[prdt state] stage=build')
    expect(c).toContain('[prdt reply]')
    expect(c).not.toContain('[prdt moment')
  })
  test('moments dir unreadable as a directory (a file) → no moments, normal output', () => {
    setup([])
    fs.rmSync(path.join(home, 'discipline', 'moments'), { recursive: true })
    fs.writeFileSync(path.join(home, 'discipline', 'moments'), 'not a dir')
    expect(ups('hi')).toContain('[prdt state] stage=build')
  })
})

describe('no moment file installed — byte-identical to dev 9dca3812', () => {
  const baseScript = (): string | null => {
    try {
      return execFileSync('git', ['-C', CORE_ROOT, 'show', `${BASE_REF}:packages/core/scripts/hooks/prdt-user-prompt.sh`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 << 20 })
    } catch { return null }
  }
  const events = [
    { hook_event_name: 'UserPromptSubmit', prompt: 'hello there' },
    { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification><task-id>x</task-id></task-notification>' },
    { hook_event_name: 'UserPromptSubmit', prompt: '<agent-message from="a1">[Subagent hand-back] {"persona":"qa"}</agent-message>' },
    { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: 'prdt wordlist check x' }, tool_response: '', tool_use_id: 't' },
    { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: 'prdt tickets fmt T-1' }, tool_response: '', tool_use_id: 't' },
  ]
  for (const variant of ['no moments dir', 'empty moments dir']) {
    test(variant, () => {
      setup([])
      if (variant === 'no moments dir') fs.rmSync(path.join(home, 'discipline', 'moments'), { recursive: true })
      const base = baseScript()
      if (base === null) return   // git cannot show the base ref here
      const baseFile = path.join(tmp, 'base-user-prompt.sh')
      fs.writeFileSync(baseFile, base)
      for (const e of events) {
        const now = run(e)
        expect(now.length).toBeGreaterThan(0)
        expect(now).toBe(run(e, {}, baseFile))
      }
    })
  }
})
