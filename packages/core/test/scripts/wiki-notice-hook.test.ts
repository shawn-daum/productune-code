/**
 * prdt-wiki-notice.sh + the shared reader scripts/hooks/shared/wiki_notice.py — T-1769.
 *
 * WHY (user 「2-a」, 2026-12-16): the wiki stays on-demand, but some facts are hard to find unless named at the
 * moment of work. A trigger table (docs/_shared/wiki-notice.md, T-1840 「a」) maps moment inputs to wiki chunk
 * addresses; one `[prdt wiki]` line names ≤3 not yet shown this session. Precision over recall.
 *
 * Every run uses a sandbox project, PRDT_HOME and transcripts (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const HOOK = path.join(SCRIPTS, 'hooks', 'prdt-wiki-notice.sh')
const PROMPT_HOOK = path.join(SCRIPTS, 'hooks', 'prdt-user-prompt.sh')
const FRAG = path.join(SCRIPTS, 'hooks', 'shared', 'wiki_notice.py')
const PRDT = path.join(SCRIPTS, 'prdt')
const FX = path.resolve(__dirname, '..', 'fixtures', 'wiki-notice')
const PY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-1'
const AID = 'w1a2'
const HEAD = '[prdt wiki] May bear on this work; Read one only if it does: '

let sb: string, root: string, home: string, parentTp: string

function put(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
const FEATURE_ROW = '| feature | `viewer` | - | `fact--static-viewer/interaction-tests-v110` | test |\n'
function mk(extraRows = FEATURE_ROW): void {
  sb = fs.realpathSync(tmpDir('wiki-notice-'))
  root = path.join(sb, 'proj')
  home = path.join(sb, 'home')
  fs.mkdirSync(path.join(home, 'wiki'), { recursive: true })
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.0', current_task: null }))
  fs.mkdirSync(path.join(root, 'code', '.git'), { recursive: true })
  put('docs/_shared/wiki-notice.md', fs.readFileSync(path.join(FX, 'wiki-notice.md'), 'utf8') + extraRows)
  fs.cpSync(path.join(FX, 'wiki'), path.join(root, 'docs', '_shared', 'wiki'), { recursive: true })
  fs.cpSync(path.join(FX, 'machine-wiki'), path.join(home, 'wiki'), { recursive: true })
  put('docs/pa/tickets/v1.0/T-7.md', '---\nid: T-7\ntitle: t\ntype: impl\nstatus: open\nfeature: viewer\n---\n## problem\n')
  parentTp = path.join(sb, 'tx', `${SID}.jsonl`)
  fs.mkdirSync(path.dirname(parentTp), { recursive: true })
  fs.writeFileSync(parentTp, '')
}

function agentCall(id: string, ctx: Record<string, unknown> | null, atype = 'prdt-developer'): string {
  const prompt = (ctx ? `[ctx] ${JSON.stringify(ctx)}\n\n` : '') + 'do it'
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: atype, prompt } }] } }) + '\n'
}
function toolResult(id: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }) + '\n'
}
const ctxOf = (files: string[], extra: Record<string, unknown> = {}) =>
  ({ slug: 's', change_meta: { files, user_facing: false, risk_flags: [], stage: 'build' }, ...extra })

function hook(ev: Record<string, unknown>, env: Record<string, string> = {}): string {
  const full = { session_id: SID, agent_id: AID, agent_type: 'prdt-developer', transcript_path: parentTp, cwd: root, ...ev }
  for (const k of Object.keys(full)) if ((full as any)[k] === undefined) delete (full as any)[k]
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(full), encoding: 'utf8', env: { ...process.env, PRDT_HOME: home, ...env } })
  expect(r.status).toBe(0)
  return r.stdout
}
const start = (ev: Record<string, unknown> = {}) => hook({ hook_event_name: 'SubagentStart', ...ev })
const write = (file: string, ev: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  hook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x', ...extra }, ...ev })
const bash = (command: string, cwd = root) => hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd })

function line(out: string, event: string): string {
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.hookEventName).toBe(event)
  expect(j.hookSpecificOutput.permissionDecision).toBeUndefined()
  const t = j.hookSpecificOutput.additionalContext as string
  expect(t.startsWith(HEAD)).toBe(true)
  expect(t).not.toContain('\n')
  return t
}
/** The addresses a line names — absolute paths only (`<root>/docs/_shared/wiki/{a,b}.md` · `<PRDT_HOME>/wiki/m.md`):
 *  Read takes no relative or `~` path, and a worker's cwd may be a track worktree with no docs/_shared/ under it. */
function addrs(t: string): string[] {
  const out: string[] = []
  for (const part of t.slice(HEAD.length).split(' ')) {
    expect(part.startsWith('/'), part).toBe(true)
    const m = /^\/.*?\/docs\/_shared\/wiki\/(.*?)(?:\{(.*)\})?\.md$/.exec(part)
    if (m) { out.push(...(m[2] !== undefined ? m[2].split(',').map((x) => m[1] + x) : [m[1]])); continue }
    const mm = /^\/.*\/wiki\/(.*)\.md$/.exec(part)
    if (mm) out.push(`machine:${mm[1]}`)
  }
  return out
}
/** Path-free bytes: the line with each absolute root + `/` cut (the project root before `docs/_shared/wiki/`, PRDT_HOME
 *  before `wiki/`) — the machine-independent part; a root adds its length + 1 once per path it opens. */
const pathFree = (t: string, ...roots: string[]) => Buffer.byteLength(roots.reduce((x, r) => x.split(r + '/').join(''), t))
const record = () => path.join(home, 'run', 'wiki-notice', `a-${AID}`)
const shown = () => fs.readFileSync(record(), 'utf8').split('\n').filter(Boolean)

describe.skipIf(!PY)('T-1769 — wiki title notice', () => {
  beforeEach(() => mk())

  test('offline fixture (design §6) replayed: relevant ≥20/53 · irrelevant 0/72 · cmd 9/9 · 0/18 · ≤3 per line, none outside the table', () => {
    const r = spawnSync('python3', [path.join(FX, 'replay.py'), FRAG, path.join(sb, 'replay')], { encoding: 'utf8', env: { ...process.env } })
    expect(r.status, r.stderr).toBe(0)
    const d = JSON.parse(r.stdout)
    expect(d.moments.relevant[1]).toBe(53)
    expect(d.moments.relevant[0]).toBeGreaterThanOrEqual(20)
    expect(d.moments.irrelevant).toEqual([0, 72])
    expect(d.commands.relevant).toEqual([9, 9])
    expect(d.commands.irrelevant).toEqual([0, 18])
    expect(d.outside_table).toEqual([])
    expect(d.max_per_line).toBeLessThanOrEqual(3)
    // C-069: both viewer edits put the viewer test fact first
    expect(d.shown.E1[0]).toBe('fact--static-viewer/tests-verification-v113')
    expect(d.shown.E2[0]).toBe('fact--static-viewer/tests-verification-v113')
  })

  test('SubagentStart: the pending call\'s [ctx] files + ticket feature name the rows; a ctx with no match emits 0 B', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/lib/render.mjs'], { ticket: 'T-7' })))
    const t = line(start(), 'SubagentStart')
    expect(addrs(t)).toEqual(['fact--static-viewer/tests-verification-v113', 'fact--static-viewer/interaction-tests-v110'])
    expect(shown()).toEqual(addrs(t))
    // a new worker whose files match nothing: nothing at all
    fs.writeFileSync(parentTp, agentCall('t2', ctxOf(['code/packages/core/src/index.ts'])))
    expect(start({ agent_id: 'other' })).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'wiki-notice', 'a-other'))).toBe(false)
  })

  test('SubagentStart: a finished call is not this worker\'s; prdt-po and a non-prdt agent get nothing', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/x.mjs'])) + toolResult('t1'))
    expect(start()).toBe('')
    fs.writeFileSync(parentTp, agentCall('t2', ctxOf(['code/packages/viewer/x.mjs']), 'prdt-po'))
    expect(start({ agent_type: 'prdt-po' })).toBe('')
    expect(start({ agent_type: 'general-purpose' })).toBe('')
  })

  test('PreToolUse write: a matching path names ≤3 unseen addresses, recorded per session, never repeated; the next write names the next ones', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/lib/labels-ko.mjs'])))
    expect(addrs(line(start(), 'SubagentStart'))).toEqual(['fact--static-viewer/tests-verification-v113'])
    // shown at dispatch start → the viewer write adds only what is new
    const v = line(write(path.join(root, 'code', 'packages', 'viewer', 'lib', 'render.mjs')), 'PreToolUse')
    expect(addrs(v)).toEqual(['fact--static-viewer/interaction-tests-v110'])
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'lib', 'other.mjs'))).toBe('')
    const a = addrs(line(write(path.join(root, 'code', 'packages', 'core', 'test', 'discipline', 'discipline-pins.test.ts')), 'PreToolUse'))
    expect(a).toHaveLength(3)
    expect(a[0]).toBe('fact--discipline-editing/pins-hold-rules')
    const b = addrs(line(write(path.join(root, 'code', 'packages', 'core', 'test', 'scripts', 'doctor.test.ts')), 'PreToolUse'))
    expect(b.length).toBeGreaterThan(0)
    expect(b.filter((x) => a.includes(x))).toEqual([])
    write(path.join(root, 'code', 'packages', 'core', 'test', 'a.test.ts'))
    expect(write(path.join(root, 'code', 'packages', 'core', 'test', 'b.test.ts'))).toBe('')
    expect(new Set(shown()).size).toBe(shown().length)
    // a non-matching write: 0 B
    expect(write(path.join(root, 'code', 'packages', 'gui', 'src', 'components', 'Board.tsx'))).toBe('')
  })

  test('PreToolUse write: text rows read the written text; case-insensitive path glob; meta-repo paths', () => {
    expect(addrs(line(write(path.join(root, 'code', 'x', 'y.py'), {}, { content: 'X = META_EXCLUDE' }), 'PreToolUse'))).toEqual(['feature--meta-split'])
    expect(addrs(line(write(path.join(root, 'code', 'Packages', 'Viewer', 'a.mjs')), 'PreToolUse'))).toEqual(['fact--static-viewer/tests-verification-v113'])
    expect(addrs(line(write(path.join(root, 'docs', 'pa', 'artifacts', 'v1.0', 'screen-set.html')), 'PreToolUse'))).toEqual(['fact--ds-craft/screen-set-build'])
  })

  test('PreToolUse Bash: cmd rows by command + cwd; machine chunks print as absolute PRDT_HOME/wiki paths; irrelevant commands 0 B', () => {
    expect(bash('git status --short')).toBe('')
    expect(bash('ls packages/viewer/lib', path.join(root, 'code'))).toBe('')
    expect(bash('pnpm vitest run test/scripts/doctor.test.ts', path.join(root, 'code', 'packages', 'core'))).toBe('')
    const g = line(bash('npx vitest run src/x.test.ts', path.join(root, 'code', 'packages', 'gui')), 'PreToolUse')
    expect(addrs(g)).toEqual(['fact--test-suite/shared-checkout-worktree'])
    const c = line(bash("claude -p 'hi'"), 'PreToolUse')
    expect(c).toBe(`${HEAD}${home}/wiki/fact--claude-code-host-runs.md`)
    expect(bash('curl -s https://x.vercel.app/')).toBe('')   // same chunk, already shown
  })

  test('text bytes per firing over the fixture, path-free (absolute roots cut): 3 addresses ≤210 B; 1 address ≤130 B but for the one 51-char address (133 B)', () => {
    const r = spawnSync('python3', [path.join(FX, 'replay.py'), FRAG, path.join(sb, 'replay')], { encoding: 'utf8', env: { ...process.env } })
    expect(r.status, r.stderr).toBe(0)
    const d = JSON.parse(r.stdout)
    const roots = [path.join(sb, 'replay', 'proj'), path.join(sb, 'replay', 'prdt-home')]
    const sizes = Object.values(d.lines as Record<string, string>).map((l) => [addrs(l).length, pathFree(l, ...roots), addrs(l)[0]] as const)
    expect(sizes.filter(([n]) => n === 3).length).toBeGreaterThan(0)
    for (const [n, b, a] of sizes) {
      if (n === 3) expect(b).toBeLessThanOrEqual(210)
      if (n === 1) expect(b, a).toBeLessThanOrEqual(a.length > 50 ? 79 + a.length + 3 : 130)
    }
  })

  test('fails open: unreadable table, no transcript, no python3 → silence, no record', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/a.mjs'])))
    expect(start({ transcript_path: path.join(sb, 'missing.jsonl') })).toBe('')
    expect(start({ transcript_path: undefined })).toBe('')
    const bin = path.join(sb, 'bin')
    fs.mkdirSync(bin)
    for (const t of ['bash', 'cat', 'dirname']) {
      const w = spawnSync('bash', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim()
      if (w) fs.symlinkSync(w, path.join(bin, t))
    }
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'a.mjs'), {}, {}).length).toBeGreaterThan(0)
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    const r = spawnSync(path.join(bin, 'bash'), [HOOK], {
      input: JSON.stringify({ session_id: SID, agent_id: AID, agent_type: 'prdt-developer', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(root, 'code', 'packages', 'viewer', 'b.mjs'), content: 'x' } }),
      encoding: 'utf8', env: { PATH: bin, PRDT_HOME: home },
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
    const tbl = path.join(root, 'docs', '_shared', 'wiki-notice.md')
    fs.chmodSync(tbl, 0o000)
    try {
      expect(write(path.join(root, 'code', 'packages', 'viewer', 'c.mjs'))).toBe('')
    } finally {
      fs.chmodSync(tbl, 0o644)
    }
    fs.rmSync(tbl)
    fs.mkdirSync(tbl)
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'd.mjs'))).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'wiki-notice'))).toBe(false)
  })

  test('PO ticket write (prdt tickets prior --hook): the ticket\'s feature: names its feature rows once per session', () => {
    const ev = { session_id: 'po-1', agent_type: 'prdt-po', hook_event_name: 'PostToolUse', tool_name: 'Write', cwd: root,
      tool_input: { file_path: path.join(root, 'docs', 'pa', 'tickets', 'v1.0', 'T-7.md'), content: 'x' } }
    const run = () => spawnSync('python3', [PRDT, 'tickets', 'prior', '--hook'], { input: JSON.stringify(ev), cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
    const r = run()
    expect(r.status, r.stderr).toBe(0)
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string
    const l = ctx.split('\n').find((x) => x.startsWith('[prdt wiki]')) as string
    expect(addrs(l)).toEqual(['fact--static-viewer/interaction-tests-v110'])
    expect(run().stdout).not.toContain('[prdt wiki]')
  })

  test('PO stage (prdt-user-prompt.sh [prdt state] turn): stage rows print once per session', () => {
    put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.0', current_task: null }))
    const run = () => spawnSync('bash', [PROMPT_HOOK], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'po-2', agent_type: 'prdt-po', cwd: root, prompt: 'hi' }),
      encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
    })
    const r = run()
    expect(r.status, r.stderr).toBe(0)
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string
    expect(ctx).toContain('[prdt state] stage=ship')
    const l = ctx.split('\n').find((x) => x.startsWith('[prdt wiki]')) as string
    expect(addrs(l)).toEqual(['fact--test-suite/run-v112'])
    expect(JSON.parse(run().stdout).hookSpecificOutput.additionalContext).not.toContain('[prdt wiki]')
  })

  test('prdt wiki lint warns on an address that does not resolve and on a row with no record', () => {
    put('docs/_shared/wiki-notice.md', fs.readFileSync(path.join(root, 'docs', '_shared', 'wiki-notice.md'), 'utf8') +
      '| path | `x/**` | - | `fact--nope/missing` | #1 |\n| stage | `define` | - | `fact--test-suite/run-v112` | |\n')
    const r = spawnSync('python3', [PRDT, 'wiki', 'lint'], { cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
    expect(r.stdout).toMatch(/wiki-notice: docs\/_shared\/wiki-notice\.md line \d+: address fact--nope\/missing does not resolve/)
    expect(r.stdout).toMatch(/wiki-notice: docs\/_shared\/wiki-notice\.md line \d+: no record/)
    expect(r.stdout).not.toMatch(/address fact--static-viewer/)
  })
})
