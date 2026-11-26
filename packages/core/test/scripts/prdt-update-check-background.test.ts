/**
 * prdt-update-check-background.test.ts — T-1614 (T-1447 C-1): `prdt` start never asks
 * about an update. A tty run whose daily check is due starts ONE detached
 * `prdt _update-check` and goes on without waiting; that check writes the cache
 * `~/.prdt/update-state.json` the statusline (T-1615) and session-end line (T-1616)
 * read. `update_notice` maps the cache to what those surfaces show (design
 * docs/productune/artifacts/v1.17/update-nudge-c.html table ④).
 *
 * Cache shape (the contract T-1615 · T-1616 read — also documented above
 * `UPDATE_STATE_SHAPE` in prdt_cmd/update_check.py):
 *   last_check        "YYYY-MM-DD" local day the last check reached a verdict (day spent)
 *   last_check_basis  "local"
 *   last_result       "ok" | "norepo" | "failed"
 *   last_ok_at        local ISO time of the last successful check (absent: never)
 *   known_update      {"new": "<version>"} — only while the last good check saw a newer release
 *
 * Isolation setup (fake HOME, local bare remote) moved from track/T-1447's
 * prdt-update-nudge-skip-reason.test.ts. Never touches ~/.prdt.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

process.env.PRDT_REMOTE_AHEAD_TIMEOUT_S = String(subprocessTimeout('quick') / 1000)
vi.setConfig({ testTimeout: subprocessTimeout('cli') })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const hasPy = (() => { try { execFileSync('python3', ['-V']); return true } catch { return false } })()

let tmpRoot: string
beforeEach(() => { tmpRoot = fs.realpathSync(tmpDir('prdt-upd-bg-')) })
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd, encoding: 'utf-8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })
}
function writeReleases(repo: string, versions: string[]): void {
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'docs', 'RELEASES.md'),
    '# Releases\n\n' + versions.map((v) => `## ${v} — s (2026-01-01)\n\n- ${v}\n`).join('\n'))
}
function commit(repo: string, m: string): void { git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', m) }
function pushFromScratch(origin: string, mutate: (wc: string) => void): void {
  const wc = path.join(fs.mkdtempSync(path.join(tmpRoot, 'push-')), 'wc')
  git(path.dirname(wc), 'clone', '-q', origin, wc)
  mutate(wc); commit(wc, 'origin moves'); git(wc, 'push', '-q', 'origin', 'dev')
}
function makeRemoteAndClone(): { origin: string; clone: string } {
  const base = fs.mkdtempSync(path.join(tmpRoot, 'case-'))
  const seed = path.join(base, 'seed'); fs.mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'dev'); writeReleases(seed, ['v1.5']); commit(seed, 'seed')
  const origin = path.join(base, 'origin.git'); git(base, 'clone', '-q', '--bare', seed, origin)
  const clone = path.join(base, 'clone'); git(base, 'clone', '-q', origin, clone)
  return { origin, clone }
}
function fakeHome(repoLine: string | null, state?: object): string {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
  fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
  if (repoLine !== null) fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${repoLine}\n`)
  if (state) fs.writeFileSync(stateOf(home), JSON.stringify(state))
  return home
}
const stateOf = (home: string) => path.join(home, '.prdt', 'update-state.json')
const readState = (home: string) => JSON.parse(fs.readFileSync(stateOf(home), 'utf-8'))
const today = () => {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const LOAD = `
import importlib.util, importlib.machinery, sys, io, json, os
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
`
const TTY = `
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdin = Tty(io.StringIO("1\\n"))
sys.stdout = Tty(sys.stdout)
`
function py(home: string, body: string, env: Record<string, string> = {}): { stdout: string; stderr: string; status: number | null } {
  const r = spawnSync('python3', ['-c', LOAD + body], {
    encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
    env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), CI: '', ...env },
  })
  return { stdout: r.stdout, stderr: r.stderr, status: r.status }
}

/** The start-time step with Popen recorded instead of run: what it would spawn, and how long it took. */
function start(home: string, o: { tty: boolean; cmd?: string; env?: Record<string, string> }) {
  const r = py(home, `
spawned = []
class FakePopen:
    def __init__(self, argv, **kw):
        spawned.append({"argv": argv, "kw": {k: str(v) for k, v in kw.items()}})
m.subprocess.Popen = FakePopen
${o.tty ? TTY : ''}
import time
t = time.monotonic()
m.maybe_start_update_check(${JSON.stringify(o.cmd ?? 'menus')})
sys.__stdout__.write("\\n@@" + json.dumps({"spawned": spawned, "s": time.monotonic() - t}) + "\\n")
`, o.env)
  const i = r.stdout.lastIndexOf('\n@@')
  return { out: r.stdout.slice(0, i), stderr: r.stderr, ...JSON.parse(r.stdout.slice(i + 3)) as { spawned: { argv: string[]; kw: Record<string, string> }[]; s: number } }
}

/** One background check, run in the foreground of this test. */
function check(home: string): { stdout: string; stderr: string } {
  const r = py(home, 'm.run_update_check()')
  expect(r.status).toBe(0)
  return r
}

describe.skipIf(!hasPy)('T-1614 · start never prompts; the due check is started detached', () => {
  test('due tty run with an update pending: nothing printed, no prompt read, one detached `_update-check` spawned, no state written', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
    const home = fakeHome(clone)
    const r = start(home, { tty: true })
    expect(r.out).toBe('')
    expect(r.stderr).toBe('')
    expect(r.spawned).toHaveLength(1)
    expect(r.spawned[0].argv.slice(-2)).toEqual([PRDT_CLI, '_update-check'])
    expect(r.spawned[0].kw.start_new_session).toBe('True')
    expect(r.spawned[0].kw.stdin).toBe(String(-3)) // subprocess.DEVNULL — never the user's tty (T-1352)
    expect(fs.existsSync(stateOf(home))).toBe(false)
    expect(git(clone, 'rev-parse', 'HEAD')).not.toBe(git(origin, 'rev-parse', 'HEAD')) // nothing installed
  })

  test('already checked today → no spawn; CI · non-tty · `prdt update` / `preflight` → no spawn', () => {
    const { clone } = makeRemoteAndClone()
    expect(start(fakeHome(clone, { last_check: today(), last_check_basis: 'local' }), { tty: true }).spawned).toHaveLength(0)
    expect(start(fakeHome(clone), { tty: true, env: { CI: '1' } }).spawned).toHaveLength(0)
    const nonTty = start(fakeHome(clone), { tty: false })
    expect(nonTty.spawned).toHaveLength(0)
    expect(nonTty.out + nonTty.stderr).toBe('')
    for (const cmd of ['update', 'preflight']) expect(start(fakeHome(clone), { tty: true, cmd }).spawned).toHaveLength(0)
  })

  test('the start step does no network or git work: a due run with an unreachable remote returns at once', () => {
    const { clone } = makeRemoteAndClone()
    git(clone, 'remote', 'set-url', 'origin', 'ssh://192.0.2.1/x.git') // TEST-NET: would hang until the timeout
    const r = start(fakeHome(clone), { tty: true })
    expect(r.spawned).toHaveLength(1)
    expect(r.s).toBeLessThan(0.5)
  })

  test('end to end under a real pty: `prdt` returns without a prompt and the detached check writes the cache', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
    const home = fakeHome(clone)
    const driver = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
out = b""
while True:
    try:
        d = os.read(fd, 4096)
    except OSError:
        break
    if not d:
        break
    out += d
os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf-8", "replace"))
`
    const r = spawnSync('python3', ['-c', driver, 'python3', PRDT_CLI, 'tickets'], {
      encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
      env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), CI: '', PRDT_META_BACKUP: '0' },
    })
    expect(r.stdout).not.toContain('v1.6')
    expect(r.stdout).not.toContain('❯')
    const deadline = Date.now() + subprocessTimeout('cli') / 2
    while (!fs.existsSync(stateOf(home)) && Date.now() < deadline) execFileSync('sleep', ['0.1'])
    const st = readState(home)
    expect(st.last_result).toBe('ok')
    expect(st.known_update).toEqual({ new: 'v1.6' })
  })
})

describe.skipIf(!hasPy)('T-1614 · run_update_check writes the cache (T-1447 reasons, table ④)', () => {
  test('new release on origin → ok, known_update, day spent, last_ok_at now; nothing printed, nothing installed', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
    const home = fakeHome(clone)
    const r = check(home)
    expect(r.stdout + r.stderr).toBe('')
    const st = readState(home)
    expect(st).toMatchObject({ last_check: today(), last_check_basis: 'local', last_result: 'ok', known_update: { new: 'v1.6' } })
    expect(st.last_ok_at.slice(0, 10)).toBe(today())
    expect(git(clone, 'rev-parse', 'HEAD')).not.toBe(git(origin, 'rev-parse', 'HEAD'))
  })

  test('reason "no newer release" (up to date · local ahead · origin ahead without a newer section) → ok, no known_update', () => {
    const a = makeRemoteAndClone()
    const b = makeRemoteAndClone(); writeReleases(b.clone, ['v1.6', 'v1.5']); commit(b.clone, 'local moves')
    const c = makeRemoteAndClone(); pushFromScratch(c.origin, (wc) => fs.writeFileSync(path.join(wc, 'x'), '1'))
    for (const clone of [a.clone, b.clone, c.clone]) {
      const home = fakeHome(clone, { last_check: '2000-01-01', last_check_basis: 'local', known_update: { new: 'v1.4' } })
      check(home)
      const st = readState(home)
      expect(st).toMatchObject({ last_check: today(), last_result: 'ok' })
      expect(st.known_update).toBeUndefined()
    }
  })

  test('reason "repo path missing" (no prdt.env · dir gone · not a git repo) → norepo, day NOT spent, earlier fields kept', () => {
    const plain = fs.mkdtempSync(path.join(tmpRoot, 'plain-'))
    for (const line of [null, '/nonexistent/prdt-clone', plain]) {
      const prev = { last_check: '2026-11-01', last_check_basis: 'local', last_result: 'ok', last_ok_at: '2026-11-01T09:00:00+09:00', known_update: { new: 'v1.6' } }
      const home = fakeHome(line, prev)
      check(home)
      expect(readState(home)).toEqual({ ...prev, last_result: 'norepo' })
    }
  })

  test('reason "check failed" (offline) → failed, day NOT spent so the next start retries, known_update kept', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
    git(clone, 'remote', 'set-url', 'origin', path.join(tmpRoot, 'gone.git'))
    const prev = { last_check: '2026-11-01', last_check_basis: 'local', known_update: { new: 'v1.5.1' } }
    const home = fakeHome(clone, prev)
    check(home)
    expect(readState(home)).toEqual({ ...prev, last_result: 'failed' })
    expect(start(home, { tty: true }).spawned).toHaveLength(1) // next start retries
    git(clone, 'remote', 'set-url', 'origin', origin)
    check(home)
    expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok', known_update: { new: 'v1.6' } })
  })

  test('reason "already checked today" is no longer a skip: the cache stays and still says the news', () => {
    const st = { last_check: today(), last_check_basis: 'local', last_result: 'ok', last_ok_at: `${today()}T08:00:00+09:00`, known_update: { new: 'v1.6' } }
    const home = fakeHome(null, st)
    expect(start(home, { tty: true }).spawned).toHaveLength(0)
    expect(readState(home)).toEqual(st)
    expect(JSON.parse(py(home, `print(json.dumps(m.update_notice(json.load(open(m._update_state_path())), installed="v1.5")))`).stdout))
      .toEqual({ kind: 'new', new: 'v1.6' })
  })

  test('a remote version with control bytes is stored stripped', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6\x1b[31m', 'v1.5']))
    const home = fakeHome(clone)
    check(home)
    expect(readState(home).known_update).toEqual({ new: 'v1.6[31m' })
  })
})

describe.skipIf(!hasPy)('T-1614 · update_notice: what the statusline / session-end line show (table ④)', () => {
  const notice = (state: object, todayStr: string, installed: string | null = null) =>
    JSON.parse(py(fakeHome(null), 'print(json.dumps(m.update_notice(json.loads(os.environ["ST"]), today=os.environ["TD"], installed=os.environ.get("INS") or None)))',
      { ST: JSON.stringify(state), TD: todayStr, INS: installed ?? '' }).stdout)

  test('nothing known, check fine → nothing shown', () => {
    expect(notice({}, '2026-11-20')).toBeNull()
    expect(notice({ last_check: '2026-11-20', last_result: 'ok' }, '2026-11-20')).toBeNull()
  })
  test('known newer version → new; already installed (equal or older) → nothing', () => {
    const st = { last_result: 'ok', known_update: { new: 'v1.18' } }
    expect(notice(st, '2026-11-20', 'v1.17')).toEqual({ kind: 'new', new: 'v1.18' })
    expect(notice(st, '2026-11-20')).toEqual({ kind: 'new', new: 'v1.18' })
    expect(notice(st, '2026-11-20', 'v1.18')).toBeNull()
  })
  test('repo path missing → norepo, ahead of a remembered version', () => {
    expect(notice({ last_result: 'norepo', known_update: { new: 'v1.18' } }, '2026-11-20')).toEqual({ kind: 'norepo' })
  })
  test('check failed: shown only once the last good check is more than 3 days old (or never happened)', () => {
    const f = (last_ok_at?: string, extra: object = {}) => ({ last_result: 'failed', ...(last_ok_at ? { last_ok_at } : {}), ...extra })
    expect(notice(f('2026-11-17T10:00:00+09:00'), '2026-11-20')).toBeNull()
    expect(notice(f('2026-11-16T10:00:00+09:00'), '2026-11-20')).toEqual({ kind: 'failed', last_ok: '2026-11-16' })
    expect(notice(f(), '2026-11-20')).toEqual({ kind: 'failed', last_ok: null })
    // a state written before T-1614 carries its last good day in last_check only
    expect(notice(f(undefined, { last_check: '2026-11-10', last_check_basis: 'local' }), '2026-11-20')).toEqual({ kind: 'failed', last_ok: '2026-11-10' })
    // a remembered newer version outranks a failed check
    expect(notice(f('2026-11-01T10:00:00+09:00', { known_update: { new: 'v1.18' } }), '2026-11-20')).toEqual({ kind: 'new', new: 'v1.18' })
  })
})

// ── T-1614 QA qa1 fail rows: single flight, every failed step → failed, serialized write ──

/** A `git` on PATH that logs each network/remote step (`ls-remote` · `fetch` · `show`) and
 *  fails the one named by SHIM_FAIL (`<step>` = every call, `<step>:<n>` = the n-th call
 *  of that step in this home's log). SHIM_SLEEP holds `ls-remote` open that many seconds. */
function gitShim(): { dir: string; log: string } {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'shim-'))
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
  const log = path.join(dir, 'calls.log')
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/bash
if [ "$1" = "-C" ]; then sub="$3"; else sub="$1"; fi
case "$sub" in
  ls-remote|fetch|show)
    echo "$sub" >> "$SHIM_LOG"
    n=$(grep -cx "$sub" "$SHIM_LOG")
    if [ "$sub" = ls-remote ] && [ -n "$SHIM_SLEEP" ]; then sleep "$SHIM_SLEEP"; fi
    if [ "$SHIM_FAIL" = "$sub" ] || [ "$SHIM_FAIL" = "$sub:$n" ]; then echo "shim: $sub failed" >&2; exit 128; fi
    ;;
esac
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o755 })
  return { dir, log }
}
const shimEnv = (s: { dir: string; log: string }, extra: Record<string, string> = {}) =>
  ({ PATH: `${s.dir}:${process.env.PATH}`, SHIM_LOG: s.log, SHIM_FAIL: '', SHIM_SLEEP: '', ...extra })
const calls = (s: { log: string }) =>
  (fs.existsSync(s.log) ? fs.readFileSync(s.log, 'utf-8').split('\n').filter(Boolean) : [])
const lockOf = (home: string) => path.join(home, '.prdt', 'run', 'update-check.lock')

/** Run `body` in N python processes at once (each loads prdt_cli), wait for all. */
function parallel(home: string, n: number, body: string, envFor: (i: number) => Record<string, string>): string[] {
  const driver = `
import json, os, subprocess, sys
jobs = json.loads(os.environ["JOBS"])
ps = [subprocess.Popen([sys.executable, "-c", j["code"]], env={**os.environ, **j["env"]},
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) for j in jobs]
print(json.dumps([p.communicate()[0] for p in ps]))
`
  const jobs = Array.from({ length: n }, (_, i) => ({ code: LOAD + body, env: envFor(i) }))
  const r = spawnSync('python3', ['-c', driver], {
    encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
    env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), CI: '', JOBS: JSON.stringify(jobs) },
  })
  expect(r.status).toBe(0)
  return JSON.parse(r.stdout) as string[]
}
/** Block until no process holds the check lock (the detached checks are done). */
function waitLockFree(home: string): void {
  const r = py(home, `
import fcntl, time
p = m.prdt_home() / "run" / "update-check.lock"
deadline = time.monotonic() + float(os.environ["WAIT_S"])
while time.monotonic() < deadline:
    if p.exists():
        with open(p, "a") as fh:
            try:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB); break
            except OSError:
                pass
    time.sleep(0.05)
`, { WAIT_S: String(subprocessTimeout('cli') / 2000) })
  expect(r.status).toBe(0)
}

describe.skipIf(!hasPy)('T-1614 · a failing network/git step records failed (qa1 row 2)', () => {
  // origin ahead with a newer section → the check runs ls-remote, fetch (remote_ahead),
  // fetch + show (releases_pending_between).
  for (const step of ['ls-remote', 'fetch:1', 'fetch:2', 'show']) {
    test(`${step} fails → failed, known_update kept, day not spent`, () => {
      const { origin, clone } = makeRemoteAndClone()
      pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.7', 'v1.6', 'v1.5']))
      const prev = { last_check: '2026-11-01', last_check_basis: 'local', last_result: 'ok', last_ok_at: '2026-11-01T09:00:00+09:00', known_update: { new: 'v1.6' } }
      const home = fakeHome(clone, prev)
      const s = gitShim()
      const r = py(home, 'm.run_update_check()', shimEnv(s, { SHIM_FAIL: step }))
      expect(r.status).toBe(0)
      expect(calls(s)).toContain(step.split(':')[0])
      expect(readState(home)).toEqual({ ...prev, last_result: 'failed' })
    })
  }

  test('control: no step fails → ok with the newer version, all four steps seen', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.7', 'v1.6', 'v1.5']))
    const home = fakeHome(clone, { last_check: '2026-11-01', last_check_basis: 'local', known_update: { new: 'v1.6' } })
    const s = gitShim()
    expect(py(home, 'm.run_update_check()', shimEnv(s)).status).toBe(0)
    expect(calls(s)).toEqual(['ls-remote', 'fetch', 'fetch', 'show'])
    expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok', known_update: { new: 'v1.7' } })
  })
})

describe.skipIf(!hasPy)('T-1614 · single flight (qa1 row 1) and serialized state write (qa1 row 3)', () => {
  test('a start while a check holds the lock spawns nothing; a free lock spawns one that inherits it', () => {
    const { clone } = makeRemoteAndClone()
    const home = fakeHome(clone)
    fs.mkdirSync(path.dirname(lockOf(home)), { recursive: true })
    const held = py(home, `
import fcntl
fh = open(m.prdt_home() / "run" / "update-check.lock", "a")
fcntl.flock(fh, fcntl.LOCK_EX)
sys.stdout = sys.__stdout__
spawned = []
class FakePopen:
    def __init__(self, argv, **kw): spawned.append(kw)
m.subprocess.Popen = FakePopen
${TTY}
m.maybe_start_update_check("menus")
sys.__stdout__.write(str(len(spawned)))
`)
    expect(held.stdout.trim()).toBe('0')
    const free = start(home, { tty: true })
    expect(free.spawned).toHaveLength(1)
    expect(free.spawned[0].kw.pass_fds).toMatch(/^\(\d+,\)$/)
  })

  test('20 parallel due tty starts → one detached check: one ls-remote, two fetches, state ok', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
    const home = fakeHome(clone)
    const s = gitShim()
    const outs = parallel(home, 20, `
spawned = []
real = m.subprocess.Popen
def rec(argv, **kw):
    spawned.append(1); return real(argv, **kw)
m.subprocess.Popen = rec
${TTY}
m.maybe_start_update_check("menus")
sys.__stdout__.write("@@%d" % len(spawned))
`, () => shimEnv(s, { SHIM_SLEEP: '1' }))
    const spawned = outs.reduce((a, o) => a + Number(o.slice(o.lastIndexOf('@@') + 2)), 0)
    expect(spawned).toBe(1)
    waitLockFree(home)
    expect(calls(s).filter((c) => c === 'ls-remote')).toHaveLength(1)
    expect(calls(s).filter((c) => c === 'fetch')).toHaveLength(2)
    expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok', known_update: { new: 'v1.6' } })
  })

  test('1 ok writer vs 19 slower failed writers started together, 3 rounds → ok every round, known_update kept', () => {
    // A failed writer that finishes after the ok one used to overwrite last_result (QA: 27/30
    // rounds ended failed). Serialized under the check lock, a writer that gets its turn after
    // today's ok verdict finds the check no longer due and writes nothing.
    for (let round = 0; round < 3; round++) {
      const { origin, clone } = makeRemoteAndClone()
      pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
      const home = fakeHome(clone, { last_check: '2026-11-01', last_check_basis: 'local' })
      const s = gitShim()
      const okAt = [0, 10, 19][round]
      parallel(home, 20, 'm.run_update_check()', (i) => shimEnv(s, i === okAt ? {} : { SHIM_FAIL: 'ls-remote', SHIM_SLEEP: '0.2' }))
      expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok', known_update: { new: 'v1.6' } })
    }
  })
})

describe.skipIf(!hasPy)('T-1614 · a non-object update-state.json is read as empty (qa1 row 4)', () => {
  for (const body of ['[]', '"x"', '3', 'null']) {
    test(`state ${body}: tty start spawns the check, the check writes an object, the pipe nudge stays quiet`, () => {
      const { clone } = makeRemoteAndClone()
      const home = fakeHome(clone)
      fs.writeFileSync(stateOf(home), body)
      const r = start(home, { tty: true })
      expect(r.stderr).toBe('')
      expect(r.spawned).toHaveLength(1)
      const piped = py(home, 'm._nudge_known_update_to_stderr()')
      expect(piped.status).toBe(0)
      expect(piped.stderr).toBe('')
      check(home)
      expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok' })
    })
  }
})

describe.skipIf(!hasPy || process.getuid?.() === 0)('T-1614 · an unusable lock path never silently stops the check (qa2 row 1)', () => {
  // run/ read-only (no lock file can be created), the lock file read-only, run/ a regular file.
  const breakers: Record<string, (home: string) => void> = {
    'run/ mode 555': (home) => { fs.mkdirSync(path.dirname(lockOf(home))); fs.chmodSync(path.dirname(lockOf(home)), 0o555) },
    'run/update-check.lock mode 444': (home) => { fs.mkdirSync(path.dirname(lockOf(home))); fs.writeFileSync(lockOf(home), ''); fs.chmodSync(lockOf(home), 0o444) },
    'run/ a regular file': (home) => { fs.writeFileSync(path.dirname(lockOf(home)), '') },
  }
  afterEach(() => { // let the tmp cleanup remove a read-only run/
    for (const d of fs.readdirSync(tmpRoot)) {
      const run = path.join(tmpRoot, d, '.prdt', 'run')
      try { if (fs.statSync(run).isDirectory()) fs.chmodSync(run, 0o755) } catch { /* absent */ }
    }
  })
  for (const [name, breakLock] of Object.entries(breakers)) {
    test(`${name}: a due tty start still spawns the check, and the check writes its verdict`, () => {
      const { origin, clone } = makeRemoteAndClone()
      pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.6', 'v1.5']))
      const home = fakeHome(clone)
      breakLock(home)
      const r = start(home, { tty: true })
      expect(r.stderr).toBe('')
      expect(r.spawned).toHaveLength(1)
      const c = check(home)
      expect(c.stderr).toBe('')
      expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok', known_update: { new: 'v1.6' } })
    })

    test(`${name}: a direct \`prdt _update-check\` prints no traceback and writes the verdict`, () => {
      const { clone } = makeRemoteAndClone()
      const home = fakeHome(clone)
      breakLock(home)
      const r = spawnSync(PRDT_CLI, ['_update-check'], {
        encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
        env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), CI: '' },
      })
      expect(r.stderr).not.toMatch(/Traceback|Error/)
      expect(r.status).toBe(0)
      expect(readState(home)).toMatchObject({ last_check: today(), last_result: 'ok' })
    })
  }

  test('run/update-check.lock mode 444: the read-only lock still gives single flight', () => {
    const { clone } = makeRemoteAndClone()
    const home = fakeHome(clone)
    breakers['run/update-check.lock mode 444'](home)
    const held = py(home, `
import fcntl
fh = open(m.prdt_home() / "run" / "update-check.lock", "r")
fcntl.flock(fh, fcntl.LOCK_EX)
spawned = []
class FakePopen:
    def __init__(self, argv, **kw): spawned.append(kw)
m.subprocess.Popen = FakePopen
${TTY}
m.maybe_start_update_check("menus")
sys.__stdout__.write(str(len(spawned)))
`)
    expect(held.stdout.trim()).toBe('0')
  })
})

describe.skipIf(!hasPy)('T-1614 · merge-base exit codes other than 0/1 record failed (qa2 row 2)', () => {
  test('merge-base --is-ancestor exits 128 → failed, known_update kept, day not spent', () => {
    const { origin, clone } = makeRemoteAndClone()
    pushFromScratch(origin, (wc) => writeReleases(wc, ['v1.7', 'v1.6', 'v1.5']))
    const prev = { last_check: '2026-11-01', last_check_basis: 'local', last_result: 'ok', last_ok_at: '2026-11-01T09:00:00+09:00', known_update: { new: 'v1.6' } }
    const home = fakeHome(clone, prev)
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'shim-mb-'))
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
    fs.writeFileSync(path.join(dir, 'git'), `#!/bin/bash
if [ "$1" = "-C" ] && [ "$3" = merge-base ]; then echo "fatal: shim" >&2; exit 128; fi
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o755 })
    expect(py(home, 'm.run_update_check()', { PATH: `${dir}:${process.env.PATH}` }).status).toBe(0)
    expect(readState(home)).toEqual({ ...prev, last_result: 'failed' })
  })

  test('remote_ahead: 0 → True, 1 → False, any other exit → None', () => {
    const r = py(fs.mkdtempSync(path.join(tmpRoot, 'home-')), `
class R:
    def __init__(self, rc, out=""): self.returncode, self.stdout = rc, out
out = []
for mb in (0, 1, 128, 129):
    def run(argv, **kw):
        sub = argv[3]
        if sub == "rev-parse": return R(0, "dev\\n" if "--abbrev-ref" in argv else "aaa\\n")
        if sub == "ls-remote": return R(0, "bbb\\trefs/heads/dev\\n")
        if sub == "fetch": return R(0)
        return R(mb)
    m.subprocess.run = run
    out.append(m.remote_ahead("/x"))
print(json.dumps(out))
`)
    expect(JSON.parse(r.stdout.trim())).toEqual([true, false, null, null])
  })
})

describe.skipIf(!hasPy)('T-1614 · the lock and the state share one home base (qa2 row 3)', () => {
  test('two PRDT_HOMEs under one HOME: a check held under one blocks a start under the other', () => {
    const { clone } = makeRemoteAndClone()
    const home = fakeHome(clone)
    const a = path.join(tmpRoot, 'prdt-home-a'); const b = path.join(tmpRoot, 'prdt-home-b')
    const held = py(home, `
import fcntl
os.environ["PRDT_HOME"] = ${JSON.stringify(a)}
fh = m._update_check_lock_try()
assert fh is not None and fh is not m._UPDATE_CHECK_UNLOCKED
os.environ["PRDT_HOME"] = ${JSON.stringify(b)}
spawned = []
class FakePopen:
    def __init__(self, argv, **kw): spawned.append(kw)
m.subprocess.Popen = FakePopen
${TTY}
m.maybe_start_update_check("menus")
sys.__stdout__.write(str(len(spawned)))
`)
    expect(held.stderr).toBe('')
    expect(held.stdout.trim()).toBe('0')
    expect(fs.existsSync(lockOf(home))).toBe(true) // under HOME/.prdt, beside update-state.json
  })
})
