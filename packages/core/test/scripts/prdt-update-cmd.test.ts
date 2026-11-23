/**
 * prdt-update-cmd.test.ts — T-749, explicit `prdt update`.
 *
 * As-is (ticket `problem`, read 2026-09-28): `cmd_update` pulled --ff-only and
 * ran install.sh unconditionally, with no prompt at all — it printed a commit
 * hash `old → new` and nothing about the version or what changed. T-749 makes it
 * show the installed → new VERSION and the RELEASES.md notes for every version
 * in the gap, then ask a plain `1. update` / `2. skip` number prompt — nothing
 * is pulled or installed before the answer.
 *
 * Fixtures are throwaway clones off a local BARE remote in a temp dir, with a
 * no-op `scripts/install.sh` — this suite never touches ~/.prdt, the real prdt
 * clone, or a real remote.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

let tmpRoot: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    },
  })
}

function writeReleases(repo: string, versions: string[]): void {
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true })
  fs.writeFileSync(
    path.join(repo, 'docs', 'RELEASES.md'),
    `# Releases\n\npreamble ignored by the parser\n\n` +
      versions.map((v) => `## ${v} — section (2026-01-01)\n\n### Added\n- ${v} line\n`).join('\n'),
  )
}

function writeInstallSh(repo: string): void {
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  // marks that it ran, then no-ops — never touches the real install
  fs.writeFileSync(
    path.join(repo, 'scripts', 'install.sh'),
    '#!/bin/sh\ntouch "$(dirname "$0")/../.install-ran"\nexit 0\n',
  )
  fs.chmodSync(path.join(repo, 'scripts', 'install.sh'), 0o755)
}

function commit(repo: string, msg: string): void {
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', msg)
}

/** A bare `origin` on branch `dev`, one commit at v1.5 + a no-op install.sh, and a clone. */
function makeRemoteAndClone(): { origin: string; clone: string } {
  const base = fs.mkdtempSync(path.join(tmpRoot, 'case-'))
  const seed = path.join(base, 'seed')
  fs.mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'dev')
  writeReleases(seed, ['v1.5'])
  writeInstallSh(seed)
  commit(seed, 'seed')
  const origin = path.join(base, 'origin.git')
  git(base, 'clone', '-q', '--bare', seed, origin)
  const clone = path.join(base, 'clone')
  git(base, 'clone', '-q', origin, clone)
  return { origin, clone }
}

function advanceOrigin(origin: string, releases: string[]): void {
  const scratch = fs.mkdtempSync(path.join(tmpRoot, 'push-'))
  const wc = path.join(scratch, 'wc')
  git(scratch, 'clone', '-q', origin, wc)
  writeReleases(wc, releases)
  commit(wc, 'origin moves')
  git(wc, 'push', '-q', 'origin', 'dev')
}

/** Advance `origin`'s `branch` (which must already exist on origin) with a new
 * commit carrying `releases` — used to shape the mismatched-upstream repro. */
function advanceOriginBranch(origin: string, branch: string, releases: string[]): void {
  const scratch = fs.mkdtempSync(path.join(tmpRoot, 'push-'))
  const wc = path.join(scratch, 'wc')
  git(scratch, 'clone', '-q', '-b', branch, origin, wc)
  writeReleases(wc, releases)
  commit(wc, `${branch} moves`)
  git(wc, 'push', '-q', 'origin', branch)
}

/**
 * T-749c (QA sandbox repro, round 3): a local `dev` whose upstream is
 * misconfigured to `origin/main` — `remote_ahead`/`releases_pending_between`
 * read `origin/<branch-name>` (i.e. `origin/dev`), NOT `@{upstream}`, so this
 * mismatch is exactly what let a plain `git pull --ff-only` (which DOES
 * follow `@{upstream}`) install something the version/notes check never saw.
 */
function makeMismatchedUpstreamCase(): { origin: string; clone: string } {
  const { origin, clone } = makeRemoteAndClone() // origin: branch `dev` @ v1.5 only
  // birth `main` at `dev`'s current tip — same commit, no new commit needed
  const scratch = fs.mkdtempSync(path.join(tmpRoot, 'mkmain-'))
  const wc = path.join(scratch, 'wc')
  git(scratch, 'clone', '-q', origin, wc)
  git(wc, 'push', '-q', 'origin', 'dev:refs/heads/main')
  git(clone, 'fetch', '-q', 'origin', 'main')
  git(clone, 'branch', '--set-upstream-to=origin/main', 'dev')
  return { origin, clone }
}

/** Run `cmd_update(None)` against `clone` (PRDT_REPO), feeding `stdinAnswer` when a tty. */
function runCmdUpdate(clone: string, opts: { tty: boolean; stdinAnswer?: string }): string {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
  fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
  fs.writeFileSync(path.join(home, '.prdt', 'user-lang'), 'ko\n') // T-1281: a stored chat language → cmd_update asks nothing first
  const ttyShim = opts.tty
    ? `
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdin = Tty(io.StringIO(${JSON.stringify(opts.stdinAnswer || '')}))
sys.stdout = Tty(sys.stdout)
`
    : '' // real streams here are pipes under execFileSync capture → isatty() False
  const script = `
import importlib.util, importlib.machinery, sys, io
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
${ttyShim}
m.cmd_update(None)
`
  return execFileSync('python3', ['-c', script], {
    encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
    env: { ...process.env, HOME: home },
  })
}

beforeEach(() => { tmpRoot = fs.realpathSync(tmpDir('prdt-update-cmd-')) })
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('T-749 · prdt update — nothing installs before the answer', () => {
  test('already up to date → one line, no prompt, no pull, but install.sh still re-runs (T-749b mirror refresh)', () => {
    const { clone } = makeRemoteAndClone()
    const before = git(clone, 'rev-parse', 'HEAD').trim()
    const out = runCmdUpdate(clone, { tty: true }) // even a "1" answer must never be reached
    expect(out.trim()).toBe('지금 버전이 최신이에요 (v1.5). 업데이트할 것이 없어요.')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(before)
    // T-749b: GUI settings (settings.ts:192,220) and both READMEs point at
    // `prdt update` always re-running install.sh to refresh the mirror/menu,
    // even with nothing new to pull — the pre-T-749 contract, restored.
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  test('non-interactive (no tty) with a pending update → one line naming it, no install', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const before = git(clone, 'rev-parse', 'HEAD').trim()
    const out = runCmdUpdate(clone, { tty: false })
    expect(out.trim()).toBe(
      '업데이트 가능: v1.5 → v1.6 — 묻지 않아요(비대화형 실행). 설치하려면 `prdt update` 를 직접 실행하세요.',
    )
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(before)
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(false)
  })

  test('interactive, version+notes shown for every version in the gap, then pulls and installs', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.7', 'v1.6', 'v1.5'])
    const out = runCmdUpdate(clone, { tty: true })
    expect(out).toContain('설치됨 v1.5 → 새 버전 v1.7')
    expect(out).toContain('v1.7 line')
    expect(out).toContain('v1.6 line')
    expect(out).not.toContain('v1.5 line') // already installed — not "between"
    expect(out).not.toContain('1. update')
    expect(out).not.toContain('2. skip')
    expect(out).toContain('업데이트 완료: v1.5 → v1.7')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(git(origin, 'rev-parse', 'HEAD').trim())
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  // T-1624: the explicit command never asks — no update/skip menu, no stdin read.
  test('T-1624: tty, newer release → installs with no menu and no stdin answer (empty stdin)', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const out = runCmdUpdate(clone, { tty: true }) // empty stdin: any prompt would hit EOF and skip
    expect(out).not.toMatch(/1\. update|2\. skip|번호를 고르세요|↑↓|업데이트\s+새 버전을 받아/)
    expect(out).toContain('업데이트 완료: v1.5 → v1.6')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(git(origin, 'rev-parse', 'HEAD').trim())
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  test('notes come from the NEW version RELEASES.md, not the pre-update local copy', () => {
    const { origin, clone } = makeRemoteAndClone()
    // local copy (pre-update) has no idea what v1.6's note text will be
    advanceOrigin(origin, ['v1.6 — 원격 전용 제목', 'v1.5'])
    const out = runCmdUpdate(clone, { tty: true })
    expect(out).toContain('원격 전용 제목')
    expect(out.indexOf('원격 전용 제목')).toBeLessThan(out.indexOf('업데이트 완료')) // shown, then installed
  })

  // T-749b (QA grill finding #2): origin ahead in git with NO qualifying RELEASES.md
  // section still has to ask — the pre-T-749 contract was "always pull+install", and
  // silently doing that again (no prompt at all) would install unreviewed commits.
  function pushWithoutReleaseSection(origin: string): void {
    const scratch = fs.mkdtempSync(path.join(tmpRoot, 'norelnotes-'))
    const wc = path.join(scratch, 'wc')
    git(scratch, 'clone', '-q', origin, wc)
    fs.writeFileSync(path.join(wc, 'unrelated.txt'), 'x')
    commit(wc, 'unrelated change, no release notes')
    git(wc, 'push', '-q', 'origin', 'dev')
  }

  test('ahead in git but no new RELEASES.md section → "no release notes" line, then pulls+installs', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushWithoutReleaseSection(origin)
    const out = runCmdUpdate(clone, { tty: true })
    expect(out).toContain('설치됨 v1.5 →')
    expect(out).toContain('이 사이에 새 커밋은 있지만 릴리즈 노트는 없어요.')
    // T-789: the "new version" label is the shown target commit's first 7 chars.
    expect(out).toContain(git(origin, 'rev-parse', 'HEAD').trim().slice(0, 7))
    expect(out).not.toContain('2. skip')
    expect(out).toContain('업데이트 완료:')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(git(origin, 'rev-parse', 'HEAD').trim())
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  // T-749c (QA sandbox repro, round 3): `remote_ahead` compares `origin/dev` (the
  // CURRENT branch name), but the old `_run_pull_install` ran a bare
  // `git pull --ff-only`, which follows `@{upstream}` — here misconfigured to
  // `origin/main`. `origin/dev` is equal (→ "up to date", no prompt), but
  // `origin/main` is ahead: the old code silently installed it right after
  // printing "최신이에요".
  test('up-to-date verdict (origin/dev equal) never pulls @{upstream} (origin/main) even when it is ahead', () => {
    const { origin, clone } = makeMismatchedUpstreamCase()
    const before = git(clone, 'rev-parse', 'HEAD').trim()
    advanceOriginBranch(origin, 'main', ['v1.6', 'v1.5']) // @{upstream} now strictly ahead; origin/dev untouched
    const out = runCmdUpdate(clone, { tty: true }) // must never be reached either way
    expect(out.trim()).toBe('지금 버전이 최신이에요 (v1.5). 업데이트할 것이 없어요.')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(before) // nothing pulled from origin/main
    expect(fs.readFileSync(path.join(clone, 'docs', 'RELEASES.md'), 'utf-8')).not.toContain('v1.6')
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true) // mirror refresh still ran
  })

  // T-749c: the prompted path must pull the SAME ref its notes came from
  // (`origin/dev`), not `@{upstream}` (`origin/main`, diverging further here) —
  // even though a plain `git pull --ff-only` would have followed the latter.
  test('install pulls exactly origin/<branch> (origin/dev), never @{upstream} (origin/main)', () => {
    const { origin, clone } = makeMismatchedUpstreamCase()
    advanceOrigin(origin, ['v1.6', 'v1.5']) // origin/dev — the ref whose notes get shown
    advanceOriginBranch(origin, 'main', ['v1.9-should-never-be-seen', 'v1.5']) // @{upstream}, diverges further
    const out = runCmdUpdate(clone, { tty: true })
    expect(out).toContain('v1.6 line')
    expect(out).not.toContain('v1.9-should-never-be-seen')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(git(origin, 'rev-parse', 'dev').trim())
    expect(git(clone, 'rev-parse', 'HEAD').trim()).not.toBe(git(origin, 'rev-parse', 'main').trim())
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })
})

/**
 * T-1617 (design table ③ T, update-nudge-c.html): `prdt update` ends like codex —
 * install, print the result and a restart hint for open Claude Code sessions,
 * return to the shell (no re-run of the original command). The cached
 * `known_update` the installed version satisfies is cleared; the cache write
 * takes the check lock only when it is free (never waits on a running check).
 */
describe.skipIf(!PYTHON3)('T-1617 · prdt update ends at the shell', () => {
  const RESTART = '열려 있는 Claude Code 세션은 다시 시작해야 새 규칙이 들어가요.'

  function run(clone: string, answer: string, state: object | null, opts: { holdLock?: boolean } = {}) {
    const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
    fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
    fs.writeFileSync(path.join(home, '.prdt', 'user-lang'), 'ko\n')
    if (state) fs.writeFileSync(path.join(home, '.prdt', 'update-state.json'), JSON.stringify(state))
    const hold = opts.holdLock
      ? `
import fcntl, os
os.makedirs(os.path.join(os.environ["HOME"], ".prdt", "run"), exist_ok=True)
held = open(os.path.join(os.environ["HOME"], ".prdt", "run", "update-check.lock"), "a")
fcntl.flock(held, fcntl.LOCK_EX)   # a running background check holds the lock
`
      : ''
    const script = `
import importlib.util, importlib.machinery, sys, io, os
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
def no_execv(*a, **k): raise SystemExit("EXECV_CALLED")
os.execv = os.execvp = os.execvpe = os.execve = no_execv
${hold}
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdin = Tty(io.StringIO(${JSON.stringify(answer)}))
sys.stdout = Tty(sys.stdout)
m.cmd_update(None)
print("RETURNED_TO_SHELL")
`
    const out = execFileSync('python3', ['-c', script], {
      encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
      env: { ...process.env, HOME: home },
    })
    const p = path.join(home, '.prdt', 'update-state.json')
    const after = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : null
    return { out, after }
  }

  test('"1" → result line, then the restart hint, then back to the shell (no re-run)', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const { out } = run(clone, '', null)
    const lines = out.trimEnd().split('\n')
    expect(lines.at(-3)).toBe('업데이트 완료: v1.5 → v1.6')
    expect(lines.slice(-2)).toEqual([RESTART, 'RETURNED_TO_SHELL'])
    expect(out).not.toContain('EXECV_CALLED')
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  test('"1" clears the cached known_update the installed version satisfies, keeps the rest of the cache', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const state = { last_check: '2026-11-20', last_check_basis: 'local', last_result: 'ok', known_update: { new: 'v1.6' } }
    const { after } = run(clone, '', state)
    expect(after.known_update).toBeUndefined()
    expect(after.last_result).toBe('ok')
    expect(after.last_check).toBe('2026-11-20')
  })

  test('"1" keeps a known_update still above the installed version', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const { after } = run(clone, '', { last_result: 'ok', known_update: { new: 'v1.8' } })
    expect(after.known_update).toEqual({ new: 'v1.8' })
  })

  test('T-1624: a stray "2" on stdin is never read as a skip — it installs and prints the hint', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const { out, after } = run(clone, '2\n', null)
    expect(out).toContain(RESTART)
    expect(after?.known_update).toBeUndefined() // no skip stamp is written any more
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(true)
  })

  test('up to date → no restart hint; a stale known_update at the installed version is cleared', () => {
    const { clone } = makeRemoteAndClone()
    const { out, after } = run(clone, '', { last_result: 'ok', known_update: { new: 'v1.5' } })
    expect(out.trim().split('\n')).toEqual(['지금 버전이 최신이에요 (v1.5). 업데이트할 것이 없어요.', 'RETURNED_TO_SHELL'])
    expect(after.known_update).toBeUndefined()
  })

  test('a running background check holds the lock → the update never waits on it, cache still cleared', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const { out, after } = run(clone, '', { last_result: 'ok', known_update: { new: 'v1.6' } }, { holdLock: true })
    expect(out).toContain('RETURNED_TO_SHELL')
    expect(after.known_update).toBeUndefined()
  })
})
