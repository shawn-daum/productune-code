/**
 * shipped-folder-guard.test.ts — T-1566 (deploy design §3.1 · I5): a version folder at or below the product's
 * DEPLOY.md `deployed.version` takes no new ticket file and no `git mv` / `mv` into it (prdt-worktree-guard.sh);
 * writes and moves into an open folder pass exactly as before (silent hook). `prdt doctor` reports origin/main
 * matching no closed deploy decision, and a shipped version still open in po-state outside ship.
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOK = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 120_000

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}
function put(root: string, rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
const TICKET = (id: string, status = 'open') =>
  ['---', `id: ${id}`, 'slug: x', 'type: impl', `status: ${status}`, 'assignee: developer', 'created: 2026-11-17', '---', '', '## problem', '', 'x', ''].join('\n')
const DEPLOY = (rec: string) => `---\nname: home\n${rec}---\n\n# Deploy\n`

// ── guard ────────────────────────────────────────────────────────────────────
let sb: string, root: string, prdtHome: string
const tk = (v: string, f = '') => path.join(root, 'docs', 'home', 'tickets', v, f)

function project(legacy = false, rec = 'deployed: {version: v1.16.4, at: 2026-11-13, ref: v1.16.4}\n') {
  sb = tmp('t1566-guard-')
  root = path.join(sb, 'proj')
  prdtHome = path.join(sb, 'prdt')
  fs.mkdirSync(prdtHome, { recursive: true })
  put(root, '.prdt/po-state.json', JSON.stringify({ stage: 'build', version: 'v1.17' }))
  put(root, '.prdt/config.json', JSON.stringify({ slug: 'home' }))
  const docs = legacy ? 'docs' : 'docs/home'
  if (!legacy) put(root, 'docs/_shared/.keep', '')
  if (rec !== null) put(root, `${docs}/DEPLOY.md`, DEPLOY(rec))
  for (const v of ['v1.16', 'v1.16.4', 'v1.17']) put(root, `${docs}/tickets/${v}/T-${v.replace(/\D/g, '')}.md`, TICKET('T-1'))
  put(root, `${docs}/tickets/backlog/T-77.md`, TICKET('T-77'))
}

interface Ev { worker?: boolean; tool: string; input: Record<string, unknown>; cwd?: string }
function run(e: Ev): string {
  const ev: Record<string, unknown> = { session_id: 's', transcript_path: path.join(sb, 'none.jsonl'), cwd: e.cwd ?? root }
  if (e.worker) Object.assign(ev, { agent_id: 'agent-w', agent_type: 'prdt-developer' })
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: 'toolu_1' })
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify(ev), encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: prdtHome, PRDT_BIN: path.join(sb, 'no-cli') },
  })
  expect(r.status).toBe(0)
  return r.stdout
}
function denied(out: string): string {
  expect(out).not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
const write = (file: string, worker = false) => run({ tool: 'Write', input: { file_path: file, content: TICKET('T-50') }, worker })
const bash = (command: string, cwd?: string, worker = false) => run({ tool: 'Bash', input: { command }, cwd, worker })

describe.skipIf(!PY)('T-1566 guard — a shipped version folder takes no new ticket', () => {
  beforeEach(() => project())

  test('Write of a new ticket into the shipped folder (and an older one) is denied, naming the folder and the record', () => {
    const why = denied(write(tk('v1.16.4', 'T-50.md')))
    expect(why).toContain('v1.16.4')
    expect(why).toContain('docs/home/DEPLOY.md')
    expect(why).toContain('a redeploy inside Ship appends')
    denied(write(tk('v1.16', 'T-51.md')))
    expect(denied(write(tk('v1.16.4', 'T-52.md'), true))).toContain('return `blocked`')
    // relative path from the project root
    denied(run({ tool: 'Write', input: { file_path: 'docs/home/tickets/v1.16.4/T-53.md', content: 'x' } }))
  })

  test('git mv / mv into the shipped folder are denied (dir or file destination, -C, cd, -f, --)', () => {
    denied(bash('git mv docs/home/tickets/v1.17/T-117.md docs/home/tickets/v1.16.4/'))
    denied(bash('git mv -f docs/home/tickets/backlog/T-77.md docs/home/tickets/v1.16.4/T-77.md'))
    denied(bash(`git -C ${root} mv -- docs/home/tickets/v1.17/T-117.md docs/home/tickets/v1.16.4`))
    denied(bash('cd docs/home/tickets && git mv v1.17/T-117.md v1.16.4/T-117.md'))
    denied(bash('git mv docs/home/tickets/v1.17/T-117.md docs/home/tickets/v1.16/', undefined, true))
    expect(denied(bash('mv docs/home/tickets/v1.17/T-117.md docs/home/tickets/v1.16.4/'))).toContain('Bash mv')
  })

  test('legacy layout (docs/tickets + docs/DEPLOY.md) and the block-form record are read the same', () => {
    project(true)
    denied(write(path.join(root, 'docs', 'tickets', 'v1.16.4', 'T-50.md')))
    denied(bash('git mv docs/tickets/v1.17/T-117.md docs/tickets/v1.16.4/'))
    project(false, 'deployed:\n  version: v1.16.4\n  at: 2026-11-13\n')
    denied(write(tk('v1.16.4', 'T-50.md')))
  })
})

describe.skipIf(!PY)('T-1566 guard — open folders and existing tickets behave exactly as before (silent)', () => {
  beforeEach(() => project())

  test('new ticket Write into an open folder (newer than shipped: minor and next patch) is silent, main and worker', () => {
    for (const v of ['v1.17', 'v1.16.5', 'v2']) {
      expect(write(tk(v, 'T-60.md'))).toBe('')
      expect(write(tk(v, 'T-60.md'), true)).toBe('')
    }
  })

  test('moves into an open folder, out of the shipped one, and a rename inside it are silent', () => {
    expect(bash('git mv docs/home/tickets/backlog/T-77.md docs/home/tickets/v1.17/')).toBe('')
    expect(bash('mv docs/home/tickets/backlog/T-77.md docs/home/tickets/v1.17/T-77.md')).toBe('')
    expect(bash('git mv docs/home/tickets/v1.16.4/T-1164.md docs/home/tickets/v1.17/')).toBe('')
    expect(bash('git mv docs/home/tickets/v1.16.4/T-1164.md docs/home/tickets/v1.16.4/T-1165.md')).toBe('')
    expect(bash('git mv docs/home/tickets/backlog/T-77.md docs/home/tickets/v1.16.5/', undefined, true)).toBe('')
  })

  test('editing or rewriting a ticket already in the shipped folder is silent (a redeploy appends to its ops ticket)', () => {
    const f = tk('v1.16.4', 'T-1164.md')
    expect(run({ tool: 'Write', input: { file_path: f, content: TICKET('T-1164') } })).toBe('')
    expect(run({ tool: 'Edit', input: { file_path: f, old_string: 'x', new_string: 'y' } })).toBe('')
  })

  test('no deployed record → every folder is open', () => {
    project(false, '')
    expect(write(tk('v1.16.4', 'T-50.md'))).toBe('')
    expect(bash('git mv docs/home/tickets/v1.17/T-117.md docs/home/tickets/v1.16.4/')).toBe('')
  })
})

// ── doctor ───────────────────────────────────────────────────────────────────
function git(cwd: string, args: string[]) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** Product-layout project that is its own code repo: dev commit with RELEASES.md `## v1.2`, PR-style merge into
 *  main (same tree), pushed to a bare origin with tag v1.2. `decision` = a closed `place: deploy` decision of
 *  v1.2 whose `target:` is the dev commit; `legacy` = the same decision without `target:` (written before T-1565). */
function shippedProject(o: { decision: boolean; rec: string; stage: string; version: string; legacy?: boolean }) {
  const r = path.join(tmp('t1566-doc-'), 'proj')
  put(r, '.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put(r, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: o.stage, version: o.version, current_task: null }) + '\n')
  put(r, 'docs/_shared/.keep', '')
  put(r, 'docs/home/prd/PRD.md', '# PRD\n')
  put(r, 'docs/home/DEPLOY.md', DEPLOY(o.rec))
  put(r, '.gitignore', '.prdt/\ndocs/home/\ndocs/_shared/\n')
  put(r, 'docs/RELEASES.md', '# Releases\n')
  git(r, ['init', '-q', '-b', 'main']); git(r, ['add', '.gitignore', 'docs/RELEASES.md']); git(r, ['commit', '-q', '-m', 'base'])
  git(r, ['checkout', '-q', '-b', 'dev'])
  put(r, 'docs/RELEASES.md', '# Releases\n\n## v1.2 — x\n')
  git(r, ['add', 'docs/RELEASES.md']); git(r, ['commit', '-q', '-m', 'notes'])
  const dev = git(r, ['rev-parse', 'HEAD'])
  git(r, ['checkout', '-q', 'main']); git(r, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'dev'])
  const bare = path.join(tmp('t1566-remote-'), 'origin.git')
  git(path.dirname(bare), ['init', '-q', '--bare', bare])
  git(r, ['remote', 'add', 'origin', bare])
  git(r, ['push', '-q', 'origin', 'main', 'dev'])
  git(r, ['tag', '-a', '-m', 'v1.2', 'v1.2', 'main']); git(r, ['push', '-q', 'origin', 'v1.2'])
  if (o.decision) put(r, 'docs/home/tickets/v1.2/T-912.md', [
    '---', 'id: T-912', 'slug: dep', 'type: decision', 'status: done', 'assignee: user', 'place: deploy',
    ...(o.legacy ? [] : [`target: ${dev}`]), 'created: 2026-11-16', '---', '', '## problem', '', 'x', '', '## options', '',
    `| A | dev ${dev} | recommend |`, '', '## outcome', '', '사용자 「a」', 'Notes: RELEASES.md#v1.2', ''].join('\n'))
  return r
}
/** The full `prdt doctor` run (roster wiring) — the lines of this check only. */
function doctor(r: string): string[] {
  const res = spawnSync('python3', [PRDT_CLI, 'doctor'], { cwd: r, encoding: 'utf8', timeout: 110_000,
    env: { ...process.env, PRDT_HOME: tmp('t1566-home-'), PRDT_LANG: 'en', PRDT_META_BACKUP: '0' } })
  return (res.stdout || '').split('\n').filter((l) => l.includes('deploy: home'))
}
/** The check alone (the CLI module loaded, ~0.1 s instead of a full doctor). */
const PY_CHECK = `
import importlib.util, importlib.machinery, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
from pathlib import Path
root = Path(sys.argv[2])
print(json.dumps(m.shipped_version_warnings(root, m.read_json(root / ".prdt" / "po-state.json"))))
`
function check(r: string): string[] {
  const res = spawnSync('python3', ['-c', PY_CHECK, PRDT_CLI, r], { cwd: r, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, PRDT_HOME: tmp('t1566-home-'), PRDT_LANG: 'en', PRDT_META_BACKUP: '0' } })
  if (res.status !== 0) throw new Error(res.stderr)
  return JSON.parse(res.stdout)
}

describe.skipIf(!PY)('T-1566 doctor — shipped version lines', () => {
  test('origin/main matched by the shipped decision, record ≠ open version: no line', () => {
    const r = shippedProject({ decision: true, rec: 'deployed: {version: v1.2, at: 2026-11-13, ref: v1.2}\n', stage: 'build', version: 'v1.3' })
    expect(check(r)).toEqual([])
  }, T)

  test('origin/main with no matching decision → one line; shipped = open version outside ship → one line', () => {
    const r = shippedProject({ decision: false, rec: 'deployed: {version: v1.2, at: 2026-11-13, ref: v1.2}\n', stage: 'build', version: 'v1.2' })
    const lines = doctor(r)
    expect(lines.length).toBe(2)
    expect(lines.some((l) => /origin\/main [0-9a-f]{8} matches no closed `place: deploy` decision/.test(l))).toBe(true)
    expect(lines.some((l) => l.includes("shipped v1.2") && l.includes('stage is build, not ship'))).toBe(true)
  }, T)

  test('shipped = open version at stage ship: no line; no DEPLOY.md record of that version: no stage line', () => {
    const r = shippedProject({ decision: true, rec: 'deployed: {version: v1.2, at: 2026-11-13, ref: v1.2}\n', stage: 'ship', version: 'v1.2' })
    expect(check(r)).toEqual([])
    const r2 = shippedProject({ decision: true, rec: '', stage: 'build', version: 'v1.2' })
    expect(check(r2)).toEqual([])
  }, T)

  test('shipped decision predates `target:` (legacy, e.g. v1.16.4 T-1532): no origin/main line; stage line unchanged', () => {
    const r = shippedProject({ decision: true, legacy: true, rec: 'deployed: {version: v1.2, at: 2026-11-13, ref: v1.2}\n', stage: 'build', version: 'v1.3' })
    expect(check(r)).toEqual([])
    const r2 = shippedProject({ decision: true, legacy: true, rec: 'deployed: {version: v1.2, at: 2026-11-13, ref: v1.2}\n', stage: 'build', version: 'v1.2' })
    const lines = check(r2)
    expect(lines.length).toBe(1)
    expect(lines[0]).toContain('stage is build, not ship')
  }, T)
})
