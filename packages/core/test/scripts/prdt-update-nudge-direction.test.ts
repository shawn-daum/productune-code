/**
 * prdt-update-nudge-direction.test.ts — T-456 direction gates + T-749 prompt shape.
 *
 * The nudge greets the user in every project on the machine, before their actual
 * command, and T-393 made silence the failure mode on every degrade path. The
 * T-456 defect was the one path whose polarity was backwards: `remote_ahead`
 * compared SHAs without direction, so a clone AHEAD of origin (every dev clone,
 * all cycle long) got a daily prompt no choice could satisfy — and the version it
 * offered came from the REMOTE RELEASES.md, i.e. a downgrade.
 *
 * T-749 replaced the gum/fzf arrow-select the prompt used to call with a plain
 * `1`/`2` number prompt: the reproduced defect (ticket `outcome`) was gum/fzf's
 * arrow-select confirming its PRE-HIGHLIGHTED first option — "update now" — on a
 * single bare Enter with zero navigation, so a reflexive keypress (typed for the
 * command the nudge interrupted) silently installed. A typed digit has no such
 * default. It also made the non-tty path print the pending version instead of
 * staying fully silent (CI keeps the fully-silent, no-network-call degrade).
 *
 * Fixtures are throwaway clones off a local BARE remote in a temp dir — this suite
 * never touches ~/.prdt or the real install (the update path re-runs install.sh).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

// T-1100: remote_ahead's git calls cap at 2 s; under machine load that returns None.
// Child processes inherit this load-scaled budget (default stays 2 s in production).
process.env.PRDT_REMOTE_AHEAD_TIMEOUT_S = String(subprocessTimeout('quick') / 1000)

// T-1518: each test starts python3 + a real git clone/fetch (and some a real pty), several per test. A fixed 15 s-class per-test budget (vitest's scaled testTimeout) is shorter than the
// test's own subprocess chain under load 9-20; this file's tests take the shared load-scaled `cli` budget
// (scripts/vitest-timeouts.cjs, T-649) as their per-test cap — still hang detection, not permission to be slow.
vi.setConfig({ testTimeout: subprocessTimeout('cli') })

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

/** Write docs/RELEASES.md with `versions` as `## ` sections, newest first. */
function writeReleases(repo: string, versions: string[]): void {
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true })
  fs.writeFileSync(
    path.join(repo, 'docs', 'RELEASES.md'),
    `# Releases\n\npreamble ignored by the parser\n\n` +
      versions.map((v) => `## ${v} — section (2026-01-01)\n\n### Added\n- ${v} line\n`).join('\n'),
  )
}

function commit(repo: string, msg: string): void {
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', msg)
}

/** A no-op `scripts/install.sh` that only marks it ran (`.install-ran`) — T-749b
 * "answer 1" coverage needs the run-time path to actually be able to install. */
function writeInstallSh(repo: string): void {
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  fs.writeFileSync(
    path.join(repo, 'scripts', 'install.sh'),
    '#!/bin/sh\ntouch "$(dirname "$0")/../.install-ran"\nexit 0\n',
  )
  fs.chmodSync(path.join(repo, 'scripts', 'install.sh'), 0o755)
}

/**
 * A bare `origin` on branch `dev` with one commit + RELEASES.md at v1.5 + a
 * no-op install.sh, and a clone of it. Returns both paths; callers move either
 * side to shape the case.
 */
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

/** Add a commit to `origin` by pushing from a scratch clone (leaves `clone` behind). */
function advanceOrigin(origin: string, releases: string[] = ['v1.6', 'v1.5']): void {
  const scratch = fs.mkdtempSync(path.join(tmpRoot, 'push-'))
  const wc = path.join(scratch, 'wc')
  git(scratch, 'clone', '-q', origin, wc)
  writeReleases(wc, releases)
  commit(wc, 'origin moves')
  git(wc, 'push', '-q', 'origin', 'dev')
}

/** Load scripts/prdt as a module and evaluate `expr`, printing it as JSON. */
function py(expr: string, cwd = tmpRoot): unknown {
  const script = `
import importlib.util, importlib.machinery, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
print(json.dumps(${expr}))
`
  return JSON.parse(execFileSync('python3', ['-c', script], { encoding: 'utf-8', cwd, timeout: subprocessTimeout('cli') }))
}

const aheadOf = (clone: string) => py(`m.remote_ahead(${JSON.stringify(clone)})`)

// T-1281: a stored chat language, so a tty `cmd_update` asks nothing before the update menu
function pinnedPrdtHome(): string {
  const d = fs.mkdtempSync(path.join(tmpRoot, 'prdthome-'))
  fs.writeFileSync(path.join(d, 'user-lang'), 'ko\n')
  return d
}
beforeEach(() => { tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-nudge-'))) })
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('T-456 · remote_ahead asserts direction', () => {
  test('remote strictly ahead → True (the normal user still gets the prompt)', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin)
    expect(aheadOf(clone)).toBe(true)
  })

  test('local ahead of origin → False (the dev-clone defect)', () => {
    const { clone } = makeRemoteAndClone()
    writeReleases(clone, ['v1.6', 'v1.5'])
    commit(clone, 'local moves')
    expect(aheadOf(clone)).toBe(false)
  })

  test('diverged (both sides moved) → False', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin)
    fs.writeFileSync(path.join(clone, 'local.txt'), 'x')
    commit(clone, 'local moves too')
    expect(aheadOf(clone)).toBe(false)
  })

  test('identical → False, and no fetch is needed to say so', () => {
    const { clone } = makeRemoteAndClone()
    expect(aheadOf(clone)).toBe(false)
  })
})

describe.skipIf(!PYTHON3)('T-456 · degrade paths stay silent (None)', () => {
  test('branch exists locally but not on origin', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'checkout', '-q', '-b', 'local-only')
    expect(aheadOf(clone)).toBeNull()
  })

  test('detached HEAD', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'checkout', '-q', '--detach', 'HEAD')
    expect(aheadOf(clone)).toBeNull()
  })

  test('no remote at all', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'remote', 'remove', 'origin')
    expect(aheadOf(clone)).toBeNull()
  })

  test('unreachable remote (offline-equivalent) — and the 2s timeout is not exceeded', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'remote', 'set-url', 'origin', path.join(tmpRoot, 'gone.git'))
    const t0 = Date.now()
    expect(aheadOf(clone)).toBeNull()
    expect(Date.now() - t0).toBeLessThan(subprocessTimeout('quick') * 4) // 20 s at scale 1; python start-up dominates; the git side is 2s-capped
  })

  test('not a git repo', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'plain-'))
    expect(aheadOf(dir)).toBeNull()
  })
})

describe.skipIf(!PYTHON3)('T-456 · the offered version is never <= the local one', () => {
  const pyLit = (s: string | null) => (s === null ? 'None' : JSON.stringify(s))
  const newer = (r: string | null, l: string | null) => py(`m._newer_version(${pyLit(r)}, ${pyLit(l)})`)

  test('strictly newer remote version → offer', () => {
    expect(newer('v1.6', 'v1.5')).toBe(true)
    expect(newer('v1.5.1', 'v1.5')).toBe(true)
    expect(newer('v2.0', 'v1.12')).toBe(true)
  })

  test('equal or lower remote version → no offer (the advertised downgrade)', () => {
    expect(newer('v1.5', 'v1.5')).toBe(false)
    expect(newer('v1.5', 'v1.6')).toBe(false)
    expect(newer('v1.5', 'v1.5.1')).toBe(false)
    expect(newer('v1.9', 'v1.10')).toBe(false) // numeric, not lexicographic
  })

  test('unparseable REMOTE version → no offer; unreadable LOCAL → offer stands', () => {
    expect(newer(null, 'v1.5')).toBe(false)
    expect(newer('nightly', 'v1.5')).toBe(false)
    // remote_ahead already proved the clone is behind — failing closed here would
    // strand an install whose RELEASES.md is missing.
    expect(newer('v1.6', null)).toBe(true)
  })

  test('local RELEASES.md is read from the clone, missing file degrades to (None, None)', () => {
    const { clone } = makeRemoteAndClone()
    expect(py(`m.releases_local(${JSON.stringify(clone)})[0]`)).toBe('v1.5')
    fs.rmSync(path.join(clone, 'docs', 'RELEASES.md'))
    expect(py(`m.releases_local(${JSON.stringify(clone)})[0]`)).toBeNull()
  })

  test('composite: SHAs differ but the remote release section is older → silent', () => {
    // origin moves forward in git while its RELEASES.md newest section stays BELOW
    // the clone's — the second gate is what stops this one.
    const { origin, clone } = makeRemoteAndClone()
    writeReleases(clone, ['v1.6', 'v1.5'])
    commit(clone, 'local is on v1.6')
    git(clone, 'push', '-q', 'origin', 'dev')
    advanceOrigin(origin, ['v1.5']) // origin rewinds its RELEASES.md to v1.5, ahead in git
    git(clone, 'fetch', '-q', 'origin', 'dev')
    expect(aheadOf(clone)).toBe(true) // gate 1 says yes...
    const localV = py(`m.releases_local(${JSON.stringify(clone)})[0]`)
    expect(localV).toBe('v1.6')
    // ...gate 2 says no: no remote section sits above the installed one.
    expect(py(`list(m.releases_pending_between(${JSON.stringify(clone)}, ${JSON.stringify(localV)}))`)).toEqual([null, []])
  })
})

describe.skipIf(!PYTHON3)('T-749 · releases_pending_between — notes for every version in the gap', () => {
  test('every remote section strictly above installed, newest first', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.7', 'v1.6', 'v1.5'])
    const [newVersion, sections] = py(
      `list(m.releases_pending_between(${JSON.stringify(clone)}, "v1.5"))`,
    ) as [string, [string, string][]]
    expect(newVersion).toBe('v1.7')
    expect(sections.map(([v]) => v)).toEqual(['v1.7', 'v1.6'])
    expect(sections.every(([, text]) => text.includes('line'))).toBe(true)
  })

  test('installed already at the newest remote section → nothing qualifies', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    expect(py(`list(m.releases_pending_between(${JSON.stringify(clone)}, "v1.6"))`)).toEqual([null, []])
  })

  test('unreadable/unset installed version → every parseable remote section qualifies', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const [newVersion, sections] = py(
      `list(m.releases_pending_between(${JSON.stringify(clone)}, None))`,
    ) as [string, [string, string][]]
    expect(newVersion).toBe('v1.6')
    expect(sections.map(([v]) => v)).toEqual(['v1.6', 'v1.5'])
  })

  test('offline/no-remote degrades to (None, [])', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'remote', 'remove', 'origin')
    expect(py(`list(m.releases_pending_between(${JSON.stringify(clone)}, "v1.4"))`)).toEqual([null, []])
  })
})

// T-1614: the start-time prompt is gone (prdt-update-check-background.test.ts covers the
// detached check and its cache). The prompt itself lives on in `prdt update`: its number-path
// edge cases (T-749 / T-749b) are driven through `cmd_update` here.
describe.skipIf(!PYTHON3)('T-749 · the update prompt (cmd_update, number path: tty shim without a real tty)', () => {
  const fakeHome = (clone: string): string => {
    const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
    fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
    return home
  }
  const stateOf = (home: string) => path.join(home, '.prdt', 'update-state.json')
  const LOAD = `
import importlib.util, importlib.machinery, sys, io, builtins
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
`
  /** `prdt update` with isatty() shimmed on stdin+stdout (no real tty → number prompt) and `answer` on stdin. */
  function runUpdate(clone: string, answer: string, extra = '', env: Record<string, string> = {}): string {
    const script = `${LOAD}
sys.stdin = Tty(io.StringIO(${JSON.stringify(answer)}))
sys.stdout = Tty(sys.stdout)
${extra}
m.cmd_update(None)
print("AFTER_UPDATE")
`
    return execFileSync(PYTHON3 as string, ['-c', script], {
      encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
      env: { ...process.env, HOME: fakeHome(clone), PRDT_HOME: pinnedPrdtHome(), CI: '', ...env },
    })
  }

  test('a bare Enter (no digit) never confirms anything — it re-prompts, then skip on "2"', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin)
    const out = runUpdate(clone, '\n2\n')
    expect(out).toContain('설치됨 v1.5 → 새 버전 v1.6')
    expect(out).toContain('1 또는 2 를 입력하세요.')
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(false)
  })

  test('EOF (Ctrl-D) at the prompt → a fresh line, read as skip, nothing installs', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const out = runUpdate(clone, '')
    expect(out).toContain('번호를 고르세요 [1/2]: \n')
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(false)
  })

  test('Ctrl-C at the prompt → one catalog line, no traceback, nothing installs, the call returns', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin)
    const before = git(clone, 'rev-parse', 'HEAD').trim()
    const out = runUpdate(clone, '', `
def raise_kbi(prompt=""):
    sys.stdout.write(prompt)
    raise KeyboardInterrupt()
builtins.input = raise_kbi
`)
    expect(out).not.toContain('Traceback')
    expect((out.match(/취소했어요/g) || []).length).toBe(1)
    expect(out).toContain('AFTER_UPDATE')
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(before)
    expect(fs.existsSync(path.join(clone, '.install-ran'))).toBe(false)
  })

  test('no gum/fzf on PATH at all → the prompt still renders (T-749 dropped the dependency)', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin)
    const emptyBin = fs.mkdtempSync(path.join(tmpRoot, 'nobin-'))
    const out = runUpdate(clone, '2\n', '', { PATH: `${emptyBin}:${process.env.PATH}` })
    expect(out).toContain('1. update')
    expect(out).toContain('2. skip')
  })

  test('T-1100: piped inside a terminal (stdout pipe, stderr tty) with a known update → one stderr line, state untouched; hook-shaped run silent', () => {
    const { clone } = makeRemoteAndClone()
    const home = fakeHome(clone)
    const run = (errTty: boolean) => spawnSync(PYTHON3 as string, ['-c', `${LOAD}
${errTty ? 'sys.stderr = Tty(sys.stderr)' : ''}
m.maybe_start_update_check("status")
`], { encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'), env: { ...process.env, HOME: home, CI: '' } })
    const cold = run(true)
    expect(cold.stdout + cold.stderr).toBe('')
    expect(fs.existsSync(stateOf(home))).toBe(false)
    fs.writeFileSync(stateOf(home), JSON.stringify({ last_check: '2000-01-01', last_check_basis: 'local', last_result: 'ok', known_update: { new: 'v1.6' } }))
    const before = fs.readFileSync(stateOf(home), 'utf-8')
    const piped = run(true)
    expect(piped.stdout).toBe('')
    expect(piped.stderr).toContain('v1.5')
    expect(piped.stderr).toContain('v1.6')
    expect(fs.readFileSync(stateOf(home), 'utf-8')).toBe(before)
    const hook = run(false)
    expect(hook.stdout + hook.stderr).toBe('')
    expect(fs.readFileSync(stateOf(home), 'utf-8')).toBe(before)
  })
})

// T-785 F4: a remote docs/RELEASES.md is shown on a consent screen before the
// user has approved anything — a control character in there (cursor move,
// alt-screen switch, an OSC/BEL sequence) must never land on the terminal
// verbatim. `_strip_control_chars` is the one place that gets applied; these
// tests exercise every print site fed by REMOTE text (found by a grep sweep
// over every place `new_version`/`sections` reach a `print()` — two of the
// four sites below were still unstripped before this pass: `cmd_update`'s own
// non-tty line, and the "update.done" confirmation both callers print after
// an actual install).
// eslint-disable-next-line no-control-regex
const HAS_RAW_CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/
const POISON_VERSION = 'v1.6\x1b[31m\x07' // parses as v1.6 (_version_key stops at the digits), carries a raw ESC+BEL

function writeReleasesRaw(repo: string, body: string): void {
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'docs', 'RELEASES.md'), body)
}

describe.skipIf(!PYTHON3)('T-785 F4 · control characters never reach the terminal', () => {
  test('_strip_control_chars removes C0/C1/DEL, keeps tab and newline', () => {
    const script = `
import importlib.util, importlib.machinery, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
s = "a\\x00b\\x1bc\\x7fd\\x9ee\\tf\\ng"
print(json.dumps(m._strip_control_chars(s)))
`
    const out = JSON.parse(execFileSync('python3', ['-c', script], { encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli') }))
    expect(out).toBe('abcde\tf\ng')
  })

  test('_render_update_notes strips a poisoned version token and a poisoned body line', () => {
    const script = `
import importlib.util, importlib.machinery
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
msgs = m.load_messages()
section = ("v1.6", "## v1.6\\x1b[2J — title\\nbody line\\x07 with BEL\\n")
m._render_update_notes(msgs, "v1.5", ${JSON.stringify(POISON_VERSION)}, [section])
`
    const out = execFileSync('python3', ['-c', script], { encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli') })
    expect(HAS_RAW_CONTROL.test(out)).toBe(false)
    expect(out).toContain('v1.6[31m') // ESC gone, the literal bracket text it wrapped stays
    expect(out).toContain('body line with BEL')
  })

  test('cmd_update — its OWN non-tty branch (bypasses _render_update_notes entirely) strips the remote version too', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, [POISON_VERSION, 'v1.5'])
    const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
    fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
    const script = `
import importlib.util, importlib.machinery
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
m.cmd_update(None)   # stdin/stdout are real pipes here -> not a tty, hits cmd_update's own early branch
`
    const r = spawnSync('python3', ['-c', script], {
      encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
      env: { ...process.env, HOME: home, PRDT_HOME: pinnedPrdtHome(), CI: '' },
    })
    expect(r.status).toBe(0)
    expect(HAS_RAW_CONTROL.test(r.stdout)).toBe(false)
    expect(r.stdout).toContain('v1.6[31m')
  })

  test('the final "update.done" confirmation line strips the remote version too (cmd_update; the run-time caller is gone, T-1614)', () => {
    // cmd_update's own "install now" path — separate call site, separate fixture.
    const { origin: origin2, clone: clone2 } = makeRemoteAndClone()
    advanceOrigin(origin2, [POISON_VERSION, 'v1.5'])
    const home2 = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
    fs.mkdirSync(path.join(home2, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(home2, '.prdt', 'prdt.env'), `PRDT_REPO=${clone2}\n`)
    const script2 = `
import importlib.util, importlib.machinery, sys, io
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdin = Tty(io.StringIO("1\\n"))
sys.stdout = Tty(sys.stdout)
m.cmd_update(None)
`
    const out2 = execFileSync('python3', ['-c', script2], {
      encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
      env: { ...process.env, HOME: home2, PRDT_HOME: pinnedPrdtHome(), CI: '' },
    })
    expect(HAS_RAW_CONTROL.test(out2)).toBe(false)
    expect(out2).toContain('v1.6[31m')
    expect(fs.existsSync(path.join(clone2, '.install-ran'))).toBe(true)
  })
})

// T-785 F3 / code review #1: `main()`'s `skip_update_nudge` must make the
// nudge a full no-op — no daily-slot write, no network check — for every
// call a hook shells out to (`prdt viewer --no-open`, install.sh's own
// `_shared-state-guard` seam) or any `--json`-flagged command a tool parses
// (`prdt schedule --json`). Drives the REAL CLI entry point (`main()`), not
// `maybe_start_update_check` directly, since the skip decision lives in `main()`
// itself — a direct call would bypass the very branch under test.
describe.skipIf(!PYTHON3)('T-785 F3 / code review #1 · skip_update_nudge (main(), real subprocess)', () => {
  function homeWithRepo(clone: string): string {
    const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
    fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
    return home
  }

  const stateFile = (home: string) => path.join(home, '.prdt', 'update-state.json')

  /** Runs the real `prdt` CLI (not the module directly) so `main()`'s own
   * skip_update_nudge branch is exercised. HOME carries the daily-slot file
   * under test; PRDT_HOME is sandboxed per-call so no other machine state
   * (hooks lookups, meta-backup latches) leaks in or out. Exit status is
   * ignored — `require_root()` legitimately fails downstream in this
   * project-less fixture, but `main()` decides skip_update_nudge and (when
   * applicable) calls `maybe_start_update_check` BEFORE that dispatch, so the
   * assertion under test is already settled by then. */
  // T-1231: the tty prompt is an arrow menu that flushes type-ahead (a reflexive Enter must not
  // install), so the answer is sent only once the menu is drawn: Down + Enter = skip. Exits when
  // the child does; a child that never draws a menu is simply reaped.
  const TTY_DRIVER = `
import os, pty, sys, select, time
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
buf, sent, end = b"", False, time.time() + ${subprocessTimeout('quick') * 8 / 1000}  # 40 s at scale 1, load-scaled (T-1518)
while time.time() < end:
    if select.select([fd], [], [], 0.1)[0]:
        try:
            d = os.read(fd, 4096)
        except OSError:
            break
        if not d:
            break
        buf += d
        if not sent and "❯".encode() in buf:
            time.sleep(0.2)
            os.write(fd, b"\\x1b[B\\r")
            sent = True
    elif os.waitpid(pid, os.WNOHANG)[0]:
        sys.exit(0)
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
`

  function runCli(args: string[], home: string, tty = true): void {
    // T-1100: the nudge only fires for a tty run, so the default drives the CLI under a
    // real pty (pty.spawn gives the child a tty on stdin AND stdout); the answer Down+Enter is
    // fed on the parent's stdin so a prompt, if one appears, ends in skip.
    const cmd = tty
      ? ['python3', '-c', TTY_DRIVER, 'python3', PRDT_CLI, ...args]
      : ['python3', PRDT_CLI, ...args]
    spawnSync(cmd[0], cmd.slice(1), {
      encoding: 'utf-8',
      cwd: tmpRoot,
            timeout: subprocessTimeout('cli'),
      env: {
        ...process.env, HOME: home,
        PRDT_HOME: pinnedPrdtHome(),
        CI: '', PRDT_META_BACKUP: '0',
      },
    })
  }

  test('schedule --json / viewer --no-open / _shared-state-guard leave update-state.json absent even with a real update pending; an ordinary command then writes it', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin) // origin strictly ahead — a real check here WOULD normally fire
    const home = homeWithRepo(clone)
    const target = path.join(tmpRoot, 'note.md')
    fs.writeFileSync(target, 'x')

    runCli(['schedule', '--json'], home)
    expect(fs.existsSync(stateFile(home))).toBe(false)

    runCli(['viewer', '--no-open', target], home)
    expect(fs.existsSync(stateFile(home))).toBe(false)

    runCli(['_shared-state-guard', 'artifacts sync'], home)
    expect(fs.existsSync(stateFile(home))).toBe(false)

    // same repo, same "ahead" fixture, but an ordinary nudge-eligible command
    // (no --json, not viewer --no-open, not _shared-state-guard) — the daily
    // slot IS consumed, proving the three calls above were skipped on their
    // own merits and not because the nudge can never fire against this fixture.
    // T-1614: the check runs detached after `prdt` returns — wait for its write.
    runCli(['schedule'], home)
    const deadline = Date.now() + subprocessTimeout('cli') / 2
    while (!fs.existsSync(stateFile(home)) && Date.now() < deadline) execFileSync('sleep', ['0.1'])
    expect(fs.existsSync(stateFile(home))).toBe(true)
  })
})

describe.skipIf(!PYTHON3)('T-927 · the once-a-day check counts LOCAL days (non-UTC TZ)', () => {
  /** Evaluate `expr` in scripts/prdt with the process TZ pinned. */
  function pyTz(tz: string, expr: string): unknown {
    const script = `
import importlib.util, importlib.machinery, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
print(json.dumps(${expr}))
`
    return JSON.parse(execFileSync('python3', ['-c', script], {
      encoding: 'utf-8', cwd: os.tmpdir(), timeout: subprocessTimeout('cli'), env: { ...process.env, TZ: tz },
    }))
  }
  // 2026-10-10T14:59:59Z = 23:59:59 KST Oct 10 · 15:00:00Z = 00:00:00 KST Oct 11
  const BEFORE = Date.UTC(2026, 9, 10, 14, 59, 59) / 1000
  const AFTER = Date.UTC(2026, 9, 10, 15, 0, 0) / 1000
  const EARLY_UTC = Date.UTC(2026, 9, 10, 1, 0, 0) / 1000 // 10:00 KST Oct 10

  test('KST rolls over at 00:00 KST, not 09:00 KST', () => {
    expect(pyTz('Asia/Seoul', `m._local_day(${BEFORE})`)).toBe('2026-10-10')
    expect(pyTz('Asia/Seoul', `m._local_day(${AFTER})`)).toBe('2026-10-11')
    // a check consumed at 23:59:59 KST is due again one second later (new local day)
    const st = `{"last_check": "2026-10-10", "last_check_basis": "local"}`
    expect(pyTz('Asia/Seoul', `m._update_check_due(${st}, None, ${BEFORE})`)).toBe(false)
    expect(pyTz('Asia/Seoul', `m._update_check_due(${st}, None, ${AFTER})`)).toBe(true)
    // 09:00 KST (00:00 UTC) is NOT a rollover: a check at 10:00 KST blocks 20:00 KST same day
    const eve = Date.UTC(2026, 9, 10, 11, 0, 0) / 1000
    expect(pyTz('Asia/Seoul', `m._update_check_due(${st}, None, ${eve})`)).toBe(false)
  })

  test('a western TZ (America/Los_Angeles) also follows its own midnight', () => {
    // 06:59:59Z = 23:59:59 PDT Oct 9 · 07:00:00Z = 00:00:00 PDT Oct 10
    const a = Date.UTC(2026, 9, 10, 6, 59, 59) / 1000
    const b = Date.UTC(2026, 9, 10, 7, 0, 0) / 1000
    const st = `{"last_check": "2026-10-09", "last_check_basis": "local"}`
    expect(pyTz('America/Los_Angeles', `m._update_check_due(${st}, None, ${a})`)).toBe(false)
    expect(pyTz('America/Los_Angeles', `m._update_check_due(${st}, None, ${b})`)).toBe(true)
  })

  test('legacy UTC last_check: judged by the state file mtime as a local day (no 2nd prompt, no skipped day)', () => {
    // legacy "2026-10-10" (UTC) written at 00:30 KST Oct 11 (= 15:30Z Oct 10)
    const written = Date.UTC(2026, 9, 10, 15, 30, 0) / 1000
    const legacy = `{"last_check": "2026-10-10"}`
    const laterSameLocalDay = Date.UTC(2026, 9, 10, 16, 0, 0) / 1000 // 01:00 KST Oct 11
    expect(pyTz('Asia/Seoul', `m._update_check_due(${legacy}, ${written}, ${laterSameLocalDay})`)).toBe(false)
    // written 20:00 KST Oct 10 (11:00Z) → next local day Oct 11 is due, not skipped
    const writtenPrev = Date.UTC(2026, 9, 10, 11, 0, 0) / 1000
    expect(pyTz('Asia/Seoul', `m._update_check_due(${legacy}, ${writtenPrev}, ${laterSameLocalDay})`)).toBe(true)
    // no mtime available → plain local-date comparison
    expect(pyTz('Asia/Seoul', `m._update_check_due(${legacy}, None, ${EARLY_UTC})`)).toBe(false)
  })

  test('start + check end to end: legacy state written today (mtime) throttles; stale legacy state checks and stamps the local basis', () => {
    const { origin, clone } = makeRemoteAndClone()
    advanceOrigin(origin, ['v1.6', 'v1.5'])
    const run = (stateBody: string, ageDays: number) => {
      const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
      fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
      fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${clone}\n`)
      const sf = path.join(home, '.prdt', 'update-state.json')
      fs.writeFileSync(sf, stateBody)
      const t = new Date(Date.now() - ageDays * 86400_000)
      fs.utimesSync(sf, t, t)
      const script = `
import importlib.util, importlib.machinery, sys, io
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
class Tty:                       # T-1100: only a tty run checks
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdin = Tty(io.StringIO(""))
sys.stdout = Tty(sys.stdout)
real_popen = m.subprocess.Popen
def popen(argv, **kw):           # T-1614: run the detached check inline so its write can be read
    print("SPAWNED")
    assert argv[-1] == "_update-check"
    m.subprocess.Popen = real_popen
    # the child inherits the start's locked file (pass_fds); a dup stands in for it here
    m.os.environ[m._UPDATE_CHECK_LOCK_ENV] = str(m.os.dup(int(kw["env"][m._UPDATE_CHECK_LOCK_ENV])))
    m.run_update_check()
m.subprocess.Popen = popen
m.maybe_start_update_check("status")
`
      const r = spawnSync('python3', ['-c', script], {
        encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
        env: { ...process.env, HOME: home, CI: '', TZ: 'Asia/Seoul' },
      })
      return { err: r.stdout.trim(), state: JSON.parse(fs.readFileSync(sf, 'utf-8')) }
    }
    const fresh = run(`{"last_check": "2000-01-01"}`, 0) // mtime = now → same local day
    expect(fresh.err).toBe('')
    expect(fresh.state.last_check_basis).toBeUndefined()
    const stale = run(`{"last_check": "2000-01-01"}`, 2) // mtime two days old → due
    expect(stale.err).toBe('SPAWNED')
    expect(stale.state.last_check_basis).toBe('local')
    expect(stale.state.known_update).toEqual({ new: 'v1.6' })
  })
})
