/**
 * install.sh — the node-bridge build lock does not stay stuck forever (T-732).
 *
 * WHY: T-731 added a `dist/.build.lock` mkdir-mutex around the bridge build
 * (install.sh §1b) so several installs racing on the same repo never invoke
 * the compiler concurrently. QA (grilling T-731 on an isolated fixture) found
 * three ways that lock recreated the exact "bridge stays stale" symptom
 * T-731 exists to remove:
 *   1. an install SIGKILLed mid-build leaves the lock behind (its cleanup
 *      trap never runs for an untrappable signal) — every later install then
 *      waited the ~30s ceiling and skipped its rebuild, FOREVER, since
 *      nothing ever broke the lock;
 *   2. that ~30s "busy" message never named which lock it meant;
 *   3. an install SIGTERMed mid-build released the lock immediately (its
 *      cleanup trap ran) while the npm child it started — a SEPARATE
 *      process — kept building, unsupervised: a second install racing in
 *      right after could start a CONCURRENT build against the same dist/.
 * Plus a fourth, unrelated finding: with node_modules absent (a fresh
 * clone), the build fails and the failure line pointed at `npm run build`,
 * which fails for the identical reason — the real remedy is `npm install`.
 *
 * The fix (install.sh, this same commit): the lock's holder writes the
 * actual npm child's OWN pid into `<lock>/pid` the moment it starts that
 * child (backgrounded, not command-substituted, so the pid is knowable
 * WHILE it runs). A waiter — or the holder's own exit trap — judges the lock
 * by that pid's liveness: dead → abandoned, safe to break and rebuild; alive
 * → genuinely busy, named by path, never broken out from under it.
 *
 * Every test here runs the REAL install.sh against a throwaway fixture root
 * standing in for packages/core (its own copy of discipline/ + agents/ +
 * scripts/ + doctrine.md, per the same "no source tree" contract
 * install-fail-loud.test.ts / install-fixture-contract.test.ts already rely
 * on, plus a minimal package.json + src/bin/meta-cli.ts so §1b's build path
 * is actually reached) — never the developer's real HOME, PRDT_HOME or
 * CLAUDE_DIR, and never the shared real CORE_ROOT/dist the T-731 tests use.
 * A fake `npm` on PATH stands in for the compiler in three of the four
 * cases, so this file controls build TIMING deterministically (marker file
 * + a controllable sleep) instead of racing the real tsc/esbuild; the
 * node_modules-absent case runs the REAL npm, because that finding is
 * specifically about what real npm prints when it fails.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import { test, expect, describe, afterEach, afterAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * T-1781: every wait in this file is on an EVENT, never on a wall-clock
 * budget. The earlier fixes (T-732, T-734, T-1225) shared one assumption —
 * that an install reaches a given step, or finishes a given act, within a
 * fixed time (a 10 s / 15 s poll deadline, a 500 ms / 4 s pause). Load
 * stretches every install's preamble (mirror copy, applet build) past those
 * numbers, and the test then fails — or, for a pause, passes without having
 * checked anything. waitFor() instead polls until `cond` holds, and gives up
 * early (false) only on the one event that means it never will: `child`
 * exited first. The vitest timeout is the sole cap, a backstop for a hang.
 */
async function waitFor(cond: () => boolean, child?: ChildProcess): Promise<boolean> {
  for (;;) {
    if (cond()) return true
    if (child && (child.exitCode !== null || child.signalCode !== null)) return cond()
    await sleep(20)
  }
}
/** Exit promise attached at spawn time, so an early exit is never missed. */
function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise(resolve => child.on('exit', code => resolve(code)))
}

function hasJq(): boolean {
  try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}
function hasNpm(): boolean {
  try { execFileSync('npm', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

// --- fixture root (packages/core stand-in, WITH a bridge to build) --------

let payloadTemplate: string | undefined
function payloadSrc(): string {
  if (payloadTemplate === undefined) {
    const dir = fs.realpathSync(tmpDir('core-install-lock-payload-'))
    for (const entry of ['discipline', 'agents', 'scripts', 'doctrine.md']) {
      execFileSync('cp', ['-R', path.join(CORE_ROOT, entry), path.join(dir, entry)])
    }
    // A minimal, real package.json whose `build` script fails deterministically
    // (and quickly — no globally-installed tsc needed) when node_modules is
    // absent, and which a fake `npm` on PATH simply never reads.
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: 'bridge-fixture', private: true, version: '0.0.0',
      scripts: { build: 'node_modules/.bin/tsc -p tsconfig.json' },
    }))
    fs.mkdirSync(path.join(dir, 'src', 'bin'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'bin', 'meta-cli.ts'), '// fixture entry — content never read by these tests\n')
    payloadTemplate = dir
  }
  return payloadTemplate
}

let sandboxRoots: string[] = []
interface Sandbox { sb: string; root: string; home: string; prdtHome: string; claudeDir: string }
function makeSandbox(): Sandbox {
  const sb = fs.realpathSync(tmpDir('core-install-lock-'))
  sandboxRoots.push(sb)
  const root = path.join(sb, 'root')
  fs.cpSync(payloadSrc(), root, { recursive: true })
  const home = path.join(sb, 'home')
  const prdtHome = path.join(sb, 'prdt')
  const claudeDir = path.join(sb, 'claude')
  for (const d of [home, prdtHome, claudeDir]) fs.mkdirSync(d, { recursive: true })
  return { sb, root, home, prdtHome, claudeDir }
}
function installEnv(sbx: Sandbox, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, HOME: sbx.home, PRDT_HOME: sbx.prdtHome, CLAUDE_DIR: sbx.claudeDir, ...extra }
}
function installSh(sbx: Sandbox): string {
  return path.join(sbx.root, 'scripts', 'install.sh')
}

afterEach(() => {
  for (const root of sandboxRoots) fs.rmSync(root, { recursive: true, force: true })
  sandboxRoots = []
})
afterAll(() => {
  if (payloadTemplate !== undefined) fs.rmSync(payloadTemplate, { recursive: true, force: true })
})

// --- fake npm: a controllable stand-in for the compiler --------------------
//
// Reads its behavior from env vars set per test (never regenerated per case):
//   FAKE_NPM_LOG    — append this invocation's pid, one per line
//   FAKE_NPM_MARKER — write this invocation's pid here the instant it starts
//   FAKE_NPM_SLEEP  — seconds to sleep before finishing (simulates "building")
//   FAKE_NPM_HOLD   — keep "building" until this file exists (T-1781: the
//                     test, not a sleep length, decides when the build ends)
//   FAKE_NPM_BRIDGE — on completion, create this file (simulates a built bridge)
//   FAKE_NPM_EXIT   — exit code (default 0)

let fakeNpmDir: string | undefined
function fakeNpmPathPrefix(): string {
  if (fakeNpmDir === undefined) {
    const dir = tmpDir('core-install-lock-fakenpm-')
    const script = [
      '#!/usr/bin/env bash',
      'set -u',
      '[ -z "${FAKE_NPM_LOG:-}" ] || printf \'%s\\n\' "$$" >> "$FAKE_NPM_LOG"',
      '[ -z "${FAKE_NPM_MARKER:-}" ] || printf \'%s\\n\' "$$" > "$FAKE_NPM_MARKER"',
      '[ -z "${FAKE_NPM_SLEEP:-}" ] || sleep "$FAKE_NPM_SLEEP"',
      'if [ -n "${FAKE_NPM_HOLD:-}" ]; then while [ ! -e "$FAKE_NPM_HOLD" ]; do sleep 0.05; done; fi',
      'if [ -n "${FAKE_NPM_BRIDGE:-}" ]; then mkdir -p "$(dirname "$FAKE_NPM_BRIDGE")"; printf \'built\\n\' > "$FAKE_NPM_BRIDGE"; fi',
      'exit "${FAKE_NPM_EXIT:-0}"',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(dir, 'npm'), script)
    fs.chmodSync(path.join(dir, 'npm'), 0o755)
    fakeNpmDir = dir
  }
  return fakeNpmDir
}
afterAll(() => {
  if (fakeNpmDir !== undefined) fs.rmSync(fakeNpmDir, { recursive: true, force: true })
})
function withFakeNpm(): string {
  return `${fakeNpmPathPrefix()}:${process.env.PATH ?? ''}`
}

// T-1225: install.sh's busy ceiling is a COUNTED loop (150 x `sleep 0.2`), so
// its wall-clock is 150 x (sleep + per-iteration fork cost) — stretches past
// the test timeout when the machine is loaded. A `sleep` shim that returns at
// once keeps the real 150-iteration path (and the real message) but makes the
// wait cost CPU only, never wall-clock. Used by the installs that must run
// into a busy or abandoned lock (T-1781); a holder spawned from the test's own PATH is unaffected.
// T-1781: with SLEEP_LOG set, each call also appends a line there — the
// installer's ONLY `sleep` is its busy-wait tick, so the line count is how
// many times it waited: a count, which load cannot stretch, where a
// wall-clock "finished fast" bound could.
let noSleepDir: string | undefined
function withFakeNpmNoSleep(): string {
  if (noSleepDir === undefined) {
    noSleepDir = tmpDir('core-install-lock-nosleep-')
    fs.writeFileSync(path.join(noSleepDir, 'sleep'), '#!/bin/sh\n[ -z "${SLEEP_LOG:-}" ] || echo "$*" >> "$SLEEP_LOG"\nexit 0\n')
    fs.chmodSync(path.join(noSleepDir, 'sleep'), 0o755)
  }
  return `${noSleepDir}:${withFakeNpm()}`
}
afterAll(() => {
  if (noSleepDir !== undefined) fs.rmSync(noSleepDir, { recursive: true, force: true })
})

/** SIGKILL a process and every descendant (bash install.sh → its backgrounded
 *  npm-run-build subshell → fake npm → its `sleep`), found by walking the
 *  host's `ps` parent links — same technique dispatch-gate-hook.test.ts uses
 *  for a real process tree, never `detached` (T-442 isolation rule). */
function killTree(rootPid: number): void {
  const ps = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout
  const kids = new Map<number, number[]>()
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) kids.set(Number(m[2]), [...(kids.get(Number(m[2])) ?? []), Number(m[1])])
  }
  const order: number[] = []
  const walk = (pid: number) => { for (const k of kids.get(pid) ?? []) walk(k); order.push(pid) }
  walk(rootPid)
  for (const pid of order) { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/**
 * T-734 (ship-entry review finding 2): breaking an abandoned lock used to be
 * check-THEN-act (`lock_abandoned && rm -rf "$LOCK"`) — several waiters can
 * all judge the SAME abandoned lock abandoned, and a slower one's `rm -rf`
 * then runs after a faster one already recreated the lock for itself,
 * deleting a live directory out from under its new owner: either two waiters
 * both `mkdir` a now-missing lock (a concurrent double build) or the fast
 * waiter's own pid write (`printf … > "$LOCK/pid"`) hits a directory that no
 * longer exists and aborts the whole install (ENOENT, unguarded, `set -e`).
 * The fix races several installs against ONE pre-seeded abandoned lock
 * (dead holder pid) at once — with the fix, breaking it is a single atomic
 * `mv` (rename), so at most one racer can ever win it, by construction, not
 * by luck; several racers make the window likelier to be hit if the fix ever
 * regresses back to check-then-act.
 */
describe.skipIf(!hasJq())('T-734: breaking an abandoned lock has a single winner', () => {
  test('several installs racing on one abandoned lock produce exactly one build and none aborts', async () => {
    const sbx = makeSandbox()
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')
    fs.mkdirSync(path.join(sbx.root, 'dist'), { recursive: true })
    fs.mkdirSync(lockPath)
    // A definitely-dead pid: spawnSync blocks until the child has already
    // exited, so this pid is gone before it's ever read as a "holder".
    const dead = spawnSync(process.execPath, ['-e', ''])
    fs.writeFileSync(path.join(lockPath, 'pid'), String(dead.pid))

    const marker = path.join(sbx.sb, 'npm-started')
    const log = path.join(sbx.sb, 'npm-invocations.log')
    const bridge = path.join(sbx.root, 'dist', 'bin', 'meta-cli.cjs')
    const npmPath = withFakeNpm()

    const RACERS = 8
    const homes = Array.from({ length: RACERS }, (_, i) => {
      const home = path.join(sbx.sb, `home${i}`)
      const prdtHome = path.join(sbx.sb, `prdt${i}`)
      const claudeDir = path.join(sbx.sb, `claude${i}`)
      for (const d of [home, prdtHome, claudeDir]) fs.mkdirSync(d, { recursive: true })
      return { home, prdtHome, claudeDir }
    })

    // All share sbx.root (so the SAME dist/.build.lock), each with its own
    // HOME/PRDT_HOME/CLAUDE_DIR (so the mirror/settings.json writes unrelated
    // to the lock don't collide with each other).
    const children = homes.map(h => spawn('bash', [installSh(sbx)], {
      env: {
        ...process.env, HOME: h.home, PRDT_HOME: h.prdtHome, CLAUDE_DIR: h.claudeDir,
        PATH: npmPath, FAKE_NPM_LOG: log, FAKE_NPM_MARKER: marker, FAKE_NPM_SLEEP: '1', FAKE_NPM_BRIDGE: bridge,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }))

    const results = await Promise.all(children.map(c => new Promise<{ code: number | null; out: string }>(resolve => {
      let out = ''
      c.stdout?.on('data', d => { out += d })
      c.stderr?.on('data', d => { out += d })
      c.on('exit', code => resolve({ code, out }))
    })))

    for (const r of results) {
      expect(r.code, `an install aborted instead of finishing cleanly:\n${r.out}`).toBe(0)
    }
    expect(fs.existsSync(bridge), 'the bridge must end up built').toBe(true)
    const invocations = fs.readFileSync(log, 'utf8').split('\n').filter(l => l.trim()).length
    expect(invocations, 'exactly one racer must have actually built — never a concurrent double build').toBe(1)
    // T-1781: no wait in this test is timed — it awaits every racer's exit.
    // The cap is the cost of 8 full installs at once, which load multiplies
    // (observed past 45 s with the file run 4× in parallel); it only bounds a hang.
  }, 120000)
})

/**
 * T-734 (ship-entry review finding 2, follow-up): the single-`mv`-winner fix
 * above stops two waiters from both deleting the SAME abandoned lock, but a
 * THIRD install's stale verdict slips past it: `lock_abandoned` is judged
 * once, and by the time that waiter's `steal_abandoned_lock` actually runs,
 * a DIFFERENT install can already have stolen the same dead lock, `mkdir`'d
 * a fresh one for itself, and be genuinely building under it. `mv` only
 * guarantees a single racer renames whatever CURRENTLY sits at $LOCK — it
 * says nothing about whether that content is still the lock a waiter judged
 * abandoned a moment ago. This test forces exactly that interleaving,
 * deterministically, via install.sh's test-only `PRDT_TEST_STEAL_HOOK` seam
 * (a script the installer calls, and blocks on, right after judging a lock
 * abandoned but before stealing it) rather than hoping real scheduling
 * happens to hit a race that would otherwise last a few CPU instructions.
 */
/** install.sh's PRDT_TEST_STEAL_HOOK: on `judged` touch that file and park
 *  until `go` exists; on `attempted` (the steal has returned) touch that. */
function makeStealHook(sbx: Sandbox): { hook: string; judged: string; go: string; attempted: string } {
  const judged = path.join(sbx.sb, 'a-judged')
  const go = path.join(sbx.sb, 'a-go')
  const attempted = path.join(sbx.sb, 'a-attempted')
  const hook = path.join(sbx.sb, 'steal-hook.sh')
  fs.writeFileSync(hook, [
    '#!/usr/bin/env bash',
    'case "${1:-}" in',
    `  judged) touch '${judged}'; while [ ! -e '${go}' ]; do sleep 0.05; done ;;`,
    `  attempted) touch '${attempted}' ;;`,
    'esac',
    '',
  ].join('\n'))
  fs.chmodSync(hook, 0o755)
  return { hook, judged, go, attempted }
}

describe.skipIf(!hasJq())('T-734: a stale abandoned-verdict never displaces a lock recreated by someone else', () => {
  test('install A pauses right after judging a dead lock abandoned; install B recreates a live one in the meantime; A must hand it back untouched', async () => {
    const sbx = makeSandbox()
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')
    fs.mkdirSync(path.join(sbx.root, 'dist'), { recursive: true })
    fs.mkdirSync(lockPath)
    const dead = spawnSync(process.execPath, ['-e', ''])
    fs.writeFileSync(path.join(lockPath, 'pid'), String(dead.pid))

    // The hook install A calls the instant it has judged the lock above
    // abandoned: signal "judged" and block until told to proceed, so the
    // test controls exactly when A's OWN steal attempt actually runs; and
    // again once that attempt has returned ("attempted").
    const { hook, judged, go, attempted } = makeStealHook(sbx)

    const markerB = path.join(sbx.sb, 'npm-started-b')
    const logB = path.join(sbx.sb, 'npm-invocations-b.log')
    const bridge = path.join(sbx.root, 'dist', 'bin', 'meta-cli.cjs')
    const npmPath = withFakeNpm()

    const homeA = { home: path.join(sbx.sb, 'homeA'), prdtHome: path.join(sbx.sb, 'prdtA'), claudeDir: path.join(sbx.sb, 'claudeA') }
    const homeB = { home: path.join(sbx.sb, 'homeB'), prdtHome: path.join(sbx.sb, 'prdtB'), claudeDir: path.join(sbx.sb, 'claudeB') }
    for (const h of [homeA, homeB]) for (const d of [h.home, h.prdtHome, h.claudeDir]) fs.mkdirSync(d, { recursive: true })

    // A: reaches the pre-seeded dead-pid lock first and parks in the hook,
    // holding a verdict ("abandoned") it never gets to act on yet.
    const childA = spawn('bash', [installSh(sbx)], {
      env: {
        ...process.env, HOME: homeA.home, PRDT_HOME: homeA.prdtHome, CLAUDE_DIR: homeA.claudeDir,
        // A shares B's build log: a build by A would count too.
        PATH: npmPath, PRDT_TEST_STEAL_HOOK: hook, FAKE_NPM_LOG: logB,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exitA = exitOf(childA)
    let outA = ''
    childA.stdout?.on('data', d => { outA += d }); childA.stderr?.on('data', d => { outA += d })

    expect(await waitFor(() => fs.existsSync(judged), childA), `install A never reached the steal hook:\n${outA}`).toBe(true)

    // B: a different install, unaware of A, finds the same lock still
    // sitting there (A has not stolen it yet), steals it for real, and
    // starts a genuine build under a FRESH, live lock of its own — held
    // open until the test releases it (FAKE_NPM_HOLD), never a sleep length.
    const releaseB = path.join(sbx.sb, 'b-release')
    const childB = spawn('bash', [installSh(sbx)], {
      env: {
        ...process.env, HOME: homeB.home, PRDT_HOME: homeB.prdtHome, CLAUDE_DIR: homeB.claudeDir,
        PATH: npmPath, FAKE_NPM_MARKER: markerB, FAKE_NPM_LOG: logB, FAKE_NPM_HOLD: releaseB, FAKE_NPM_BRIDGE: bridge,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exitB = exitOf(childB)
    let outB = ''
    childB.stdout?.on('data', d => { outB += d }); childB.stderr?.on('data', d => { outB += d })

    expect(await waitFor(() => fs.existsSync(markerB), childB), `install B never started its (live) build:\n${outB}`).toBe(true)
    // The pid install.sh's own lock actually records is the BACKGROUNDED
    // subshell's pid (`$!` on `(cd "$ROOT" && npm run build) &`), not fake
    // npm's own `$$` (a child the subshell forks to run "npm") — read it
    // from the lock itself, the exact value our fix's post-mv check reads.
    const lockPidFile = path.join(lockPath, 'pid')
    expect(await waitFor(() => fs.existsSync(lockPidFile), childB), 'B never wrote a pid into its fresh lock').toBe(true)
    const pidB = Number(fs.readFileSync(lockPidFile, 'utf8').trim())
    expect(isAlive(pidB), 'install B\'s build must genuinely be running').toBe(true)
    expect(fs.existsSync(lockPath), 'B must hold a fresh, live lock at this point').toBe(true)

    // Release A: its stale verdict now acts on a lock that has since
    // become someone else's live build. It must hand it back untouched.
    fs.writeFileSync(go, '')
    expect(await waitFor(() => fs.existsSync(attempted), childA), `install A never returned from its steal attempt:\n${outA}`).toBe(true)
    expect(isAlive(pidB), 'B\'s build must still be running — never displaced by A\'s stale steal').toBe(true)
    expect(fs.existsSync(lockPath), 'A must never have discarded B\'s live lock').toBe(true)
    expect(fs.readFileSync(path.join(lockPath, 'pid'), 'utf8').trim(),
      'the lock content must still be exactly B\'s, unchanged by A\'s failed steal').toBe(String(pidB))

    fs.writeFileSync(releaseB, '')
    const [codeA, codeB] = await Promise.all([exitA, exitB])
    expect(codeA, `install A aborted instead of finishing cleanly:\n${outA}`).toBe(0)
    expect(codeB, `install B aborted instead of finishing cleanly:\n${outB}`).toBe(0)
    expect(fs.existsSync(bridge), 'the bridge must end up built (by B)').toBe(true)
    const invocations = fs.readFileSync(logB, 'utf8').split('\n').filter(l => l.trim()).length
    expect(invocations, 'exactly one build must have happened — A never got to run one').toBe(1)
  }, 90000) // T-1781: a hang backstop only — every wait above is an event; two full installs under load

  test('install A pauses right after judging a dead lock abandoned; install B recreates the lock but has not yet written its pid; A must hand it back untouched', async () => {
    const sbx = makeSandbox()
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')
    fs.mkdirSync(path.join(sbx.root, 'dist'), { recursive: true })
    fs.mkdirSync(lockPath)
    const dead = spawnSync(process.execPath, ['-e', ''])
    fs.writeFileSync(path.join(lockPath, 'pid'), String(dead.pid))

    const { hook, judged, go, attempted } = makeStealHook(sbx)

    const homeA = { home: path.join(sbx.sb, 'homeA'), prdtHome: path.join(sbx.sb, 'prdtA'), claudeDir: path.join(sbx.sb, 'claudeA') }
    for (const d of [homeA.home, homeA.prdtHome, homeA.claudeDir]) fs.mkdirSync(d, { recursive: true })

    const childA = spawn('bash', [installSh(sbx)], {
      env: {
        ...process.env, HOME: homeA.home, PRDT_HOME: homeA.prdtHome, CLAUDE_DIR: homeA.claudeDir,
        PATH: withFakeNpm(), PRDT_TEST_STEAL_HOOK: hook,
      },
      stdio: 'ignore',
    })
    const exitA = exitOf(childA)

    expect(await waitFor(() => fs.existsSync(judged), childA), 'install A never reached the steal hook').toBe(true)

    // Simulate B directly: it steals the same dead lock for real (rename +
    // discard, exactly what install.sh's own steal does) and mkdir's a
    // fresh one of its own — but has not yet reached its own pid write.
    execFileSync('mv', [lockPath, `${lockPath}.stale.b`])
    fs.rmSync(`${lockPath}.stale.b`, { recursive: true, force: true })
    fs.mkdirSync(lockPath)

    fs.writeFileSync(go, '')
    expect(await waitFor(() => fs.existsSync(attempted), childA), 'install A never returned from its steal attempt').toBe(true)
    // A's failed steal must have handed the empty (pid-not-yet-written)
    // lock back rather than discarding it out from under B.
    expect(fs.existsSync(lockPath), 'A must never have discarded B\'s not-yet-written lock').toBe(true)
    expect(fs.existsSync(path.join(lockPath, 'pid')), 'no pid was ever written by this test\'s stand-in for B').toBe(false)

    // The assertions above are the whole point of this test; A itself now
    // has nothing left to prove (with no pid ever appearing, it would sit
    // out the full ~30s ceiling before treating the lock as abandoned on
    // its own, independent corroboration — a different, already-covered
    // path). Stop it here rather than pay that ceiling in every run.
    killTree(childA.pid!)
    await exitA
  }, 60000) // T-1781: a hang backstop only — every wait above is an event
})

describe.skipIf(!hasJq())('T-732: abandoned build lock', () => {
  test('a lock left by an install SIGKILLed mid-build is judged abandoned — a later install rebuilds, fast', async () => {
    const sbx = makeSandbox()
    const marker = path.join(sbx.sb, 'npm-started')
    const log = path.join(sbx.sb, 'npm-invocations.log')
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')

    const child = spawn('bash', [installSh(sbx)], {
      env: installEnv(sbx, {
        PATH: withFakeNpm(), FAKE_NPM_MARKER: marker, FAKE_NPM_LOG: log, FAKE_NPM_SLEEP: '30',
      }),
      stdio: 'ignore',
    })
    const exited = exitOf(child)
    expect(await waitFor(() => fs.existsSync(marker), child), 'fake npm never started — the build/lock path was not reached').toBe(true)
    expect(fs.existsSync(lockPath)).toBe(true)
    // The holder writes the pid right after starting the build — an event to
    // wait on, not an instant to assume.
    const pidFile = path.join(lockPath, 'pid')
    expect(await waitFor(() => fs.existsSync(pidFile), child), 'the lock must record its builder\'s pid').toBe(true)
    const holderPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    const npmPid = Number(fs.readFileSync(marker, 'utf8').trim())

    // SIGKILL the whole tree: install.sh's cleanup trap never runs for an
    // untrappable signal (this IS the reproduction — no code path releases
    // the lock), and the recorded pid dies along with everything else.
    killTree(child.pid!)
    await exited
    // Wait for the tree to be actually gone (the event), not a fixed pause.
    await waitFor(() => !isAlive(holderPid) && !isAlive(npmPid))

    expect(fs.existsSync(lockPath), 'the killed install left its lock behind').toBe(true)

    const bridge = path.join(sbx.root, 'dist', 'bin', 'meta-cli.cjs')
    // T-1781: "fast" is measured as the number of busy-wait ticks (the
    // counting `sleep` shim), not elapsed ms — a dead lock is stolen on the
    // first pass, so zero ticks; a regression to sitting out the ceiling
    // shows up as ~150, at any machine load.
    const sleepLog = path.join(sbx.sb, 'sleep-calls.log')
    const r = execFileSync('bash', [installSh(sbx)], {
      env: installEnv(sbx, { PATH: withFakeNpmNoSleep(), SLEEP_LOG: sleepLog, FAKE_NPM_LOG: log, FAKE_NPM_BRIDGE: bridge }),
      encoding: 'utf8',
    })
    const waits = fs.existsSync(sleepLog) ? fs.readFileSync(sleepLog, 'utf8').split('\n').filter(l => l.trim()).length : 0

    expect(r).toMatch(/Building node bridge/)
    expect(r).not.toMatch(/busy 30s\+/)
    expect(waits, 'must not wait on the abandoned lock at all — it is stolen on the first pass').toBe(0)
    expect(fs.existsSync(bridge), 'the later install must actually rebuild the bridge').toBe(true)
  }, 90000) // T-1781: a hang backstop only — every wait above is an event

  test('while genuinely busy, the printed line names the lock path', async () => {
    const sbx = makeSandbox()
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')
    fs.mkdirSync(path.join(sbx.root, 'dist'), { recursive: true })
    fs.mkdirSync(lockPath)
    // A real, long-lived process standing in for another install's still-
    // building npm child — outlives the install run; reaped in finally.
    const holder = spawn('sleep', ['120'], { stdio: 'ignore' })
    await sleep(50)
    fs.writeFileSync(path.join(lockPath, 'pid'), String(holder.pid))
    try {
      const r = execFileSync('bash', [installSh(sbx)], {
        env: installEnv(sbx, { PATH: withFakeNpmNoSleep() }),
        encoding: 'utf8',
      })
      expect(r).toContain(`node bridge build lock (${lockPath}) busy 30s+`)
    } finally {
      try { holder.kill('SIGKILL') } catch { /* already gone */ }
    }
  }, 45000)

  test('SIGTERM mid-build does not let a second install start a concurrent build while the child is still running', async () => {
    const sbx = makeSandbox()
    const marker = path.join(sbx.sb, 'npm-started')
    const log = path.join(sbx.sb, 'npm-invocations.log')
    const bridge = path.join(sbx.root, 'dist', 'bin', 'meta-cli.cjs')
    const lockPath = path.join(sbx.root, 'dist', '.build.lock')
    const npmPath = withFakeNpm()
    // T-1781: the first build runs until the test releases it — never a
    // 15 s sleep the second install had to land inside of.
    const release = path.join(sbx.sb, 'build1-release')

    const child1 = spawn('bash', [installSh(sbx)], {
      env: installEnv(sbx, {
        PATH: npmPath, FAKE_NPM_MARKER: marker, FAKE_NPM_LOG: log, FAKE_NPM_HOLD: release, FAKE_NPM_BRIDGE: bridge,
      }),
      stdio: 'ignore',
    })
    expect(await waitFor(() => fs.existsSync(marker), child1)).toBe(true)
    const buildPid = Number(fs.readFileSync(marker, 'utf8').trim())
    expect(isAlive(buildPid), 'the npm child should genuinely be running').toBe(true)

    // SIGTERM the INSTALLER only — never the npm child. This is the bug: the
    // installer's own cleanup trap fires (unlike SIGKILL) and used to drop
    // the lock immediately even though the child it started keeps building.
    const exited1 = exitOf(child1)
    child1.kill('SIGTERM')
    await exited1
    expect(isAlive(buildPid), 'the npm child must still be running, now orphaned').toBe(true)
    expect(fs.existsSync(lockPath), 'the lock must stay standing while its build is still alive').toBe(true)

    const countInvocations = () => fs.readFileSync(log, 'utf8').split('\n').filter(l => l.trim()).length
    expect(countInvocations()).toBe(1)

    // T-1781: the second install runs to its END (a 4 s pause used to stand
    // in for "it has had its chance"; under load it had not even reached
    // the lock). Its busy-wait ticks are no-ops, so its whole ~30s-ceiling
    // wait costs no wall-clock, while the first build is still held open.
    const r2 = spawnSync('bash', [installSh(sbx)], {
      env: installEnv(sbx, { PATH: withFakeNpmNoSleep(), FAKE_NPM_LOG: log }),
      encoding: 'utf8',
    })
    expect(isAlive(buildPid), 'the first build must still be running when the second install ends').toBe(true)
    expect(countInvocations(), 'a second npm build must not start while the first is still running').toBe(1)
    expect(fs.existsSync(bridge)).toBe(false)
    expect(r2.status, `the second install aborted:\n${r2.stdout}${r2.stderr}`).toBe(0)
    expect(r2.stdout + r2.stderr).toContain(`node bridge build lock (${lockPath}) busy 30s+`)

    fs.writeFileSync(release, '')
    try { process.kill(buildPid, 'SIGKILL') } catch { /* already gone */ }
    await waitFor(() => !isAlive(buildPid))
  }, 90000) // T-1781: a hang backstop only — every wait above is an event
})

describe.skipIf(!hasJq() || !hasNpm())('T-732: build-failure remedy', () => {
  test('node_modules absent: the failure line names npm install as the remedy, not only npm run build', () => {
    const sbx = makeSandbox()
    // No node_modules (a fresh clone) — the real npm genuinely fails, for the
    // exact reason QA reproduced.
    const r = execFileSync('bash', [installSh(sbx)], { env: installEnv(sbx), encoding: 'utf8' })
    expect(r).toMatch(/node bridge build FAILED/)
    expect(r).toMatch(/npm install/)
    expect(r).not.toMatch(/warn until it's fixed \(`cd [^`]* && npm run build`\)/)
  }, 20000)
})
