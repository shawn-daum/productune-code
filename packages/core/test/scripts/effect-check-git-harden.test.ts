/**
 * effect-check-git-harden.test.ts — T-1693: every git run of the effect check pins the hook / fsmonitor knobs
 * (META_GIT_HARDEN) and every patch-producing `show` passes --no-textconv.
 *
 * WHY: the effect check runs from hooks (prdt-prior-tickets.sh → `tickets prior --hook`, prdt-worktree-guard.sh
 * → `tickets effect-check --gate`), outside any sandbox. A session that can write the code repo's `.git/config`
 * could plant `core.fsmonitor` (run by `git status`) or a `diff.<x>.textconv` driver (run by `git show <commit>`)
 * and have the hook execute it.
 *
 * One scratch project (code repo with both knobs planted) built once for the file; the hook-path functions are
 * called in-process (SourceFileLoader). A control row first shows the planted knobs DO run under plain git, so
 * "the marker is absent" is never a knob that simply was not live.
 */

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeAll, describe, expect, test } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE, 'scripts', 'prdt')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 60_000

let sb: string, root: string, code: string, home: string, fsmonMark: string, convMark: string

const GIT_ENV = () => ({ ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })
function git(args: string[]): string {
  return execFileSync('git', args, { cwd: code, encoding: 'utf-8', env: GIT_ENV(), timeout: subprocessTimeout('quick') }).trim()
}
function put(rel: string, body: string, base = code): void {
  const p = path.join(base, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function script(name: string, mark: string, tail: string): string {
  const p = path.join(sb, name)
  fs.writeFileSync(p, `#!/bin/sh\necho ran >> '${mark}'\n${tail}\n`)
  fs.chmodSync(p, 0o755)
  return p
}
const clear = () => { for (const m of [fsmonMark, convMark]) fs.rmSync(m, { force: true }) }

const LOADER = `
import importlib.machinery, importlib.util, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
R = sys.argv[3]
m.cases_ledger_paths = lambda r: [m.Path(R) / "no-ledger.md"]   # impact cases: reach the per-commit show
exec(sys.argv[2], {"m": m, "R": R})
`
function call(stmt: string): void {
  const r = spawnSync('python3', ['-c', LOADER, CLI, stmt, root], { cwd: root, encoding: 'utf-8',
    env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), PRDT_META_BACKUP: '0' },
    timeout: subprocessTimeout('cli') * 2 })
  if (r.status !== 0) throw new Error(`${stmt}: ${r.stderr}`)
}

beforeAll(() => {
  sb = fs.realpathSync(tmpDir('effect-harden-1693-'))
  root = path.join(sb, 'proj'); code = path.join(root, 'code'); home = path.join(sb, 'home')
  fsmonMark = path.join(sb, 'fsmonitor-ran'); convMark = path.join(sb, 'textconv-ran')
  fs.mkdirSync(code, { recursive: true }); fs.mkdirSync(home)
  put('.prdt/po-state.json', '{}\n', root)
  put('.prdt/config.json', '{"slug":"p","code":{"dir":"code"}}\n', root)
  git(['init', '-q', '-b', 'dev'])
  put('.gitattributes', '*.sh diff=pwn\n')
  put('packages/core/scripts/hooks/prdt-x.sh', 'echo "[prdt x] a"\n')
  git(['add', '.gitattributes', 'packages/core/scripts/hooks/prdt-x.sh'])
  git(['commit', '-q', '-m', 'chore: base'])
  put('packages/core/scripts/hooks/prdt-x.sh', 'echo "[prdt x] b"\n')
  git(['add', 'packages/core/scripts/hooks/prdt-x.sh'])
  git(['commit', '-q', '-m', 'feat: hook text (T-9)'])
  // what a sandboxed session could plant in the code repo's own config
  git(['config', 'core.fsmonitor', script('fsmon.sh', fsmonMark, 'exit 1')])
  git(['config', 'diff.pwn.textconv', script('conv.sh', convMark, 'cat "$1"')])
  put('packages/core/scripts/hooks/prdt-x.sh', 'echo "[prdt x] c"\n')   // an uncommitted hook edit: the E1 status run
}, T)

describe.skipIf(!PY)('T-1693 effect check git runs ignore planted repo knobs', () => {
  test('control: plain git status runs the planted fsmonitor and plain git show runs the textconv driver', () => {
    clear()
    git(['status', '--porcelain'])
    git(['show', '--no-ext-diff', 'HEAD'])
    expect(fs.existsSync(fsmonMark)).toBe(true)
    expect(fs.existsSync(convMark)).toBe(true)
  })

  test('E1 notice path (effect_uncommitted_classes → status): the planted fsmonitor does not run', () => {
    clear()
    call('c = m.effect_uncommitted_classes(R); assert "hook text" in c, c')
    expect(fs.existsSync(fsmonMark)).toBe(false)
  })

  test('scope · close-gate path (effect_scopes, effect_impact_cases → show <commit>): the textconv driver does not run', () => {
    clear()
    call('s = m.effect_scopes(R, ["T-9"])["T-9"]; assert "hook text" in s[0], s')
    call('m.effect_impact_cases(R, "T-9")')
    expect(fs.existsSync(convMark)).toBe(false)
    expect(fs.existsSync(fsmonMark)).toBe(false)
  })
})
