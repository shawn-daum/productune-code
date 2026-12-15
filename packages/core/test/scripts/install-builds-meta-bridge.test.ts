/**
 * install-builds-meta-bridge.test.ts — T-731.
 *
 * WHY: `dist/bin/meta-cli.cjs` is a BUILD ARTIFACT of `packages/core/src`
 * (tsc + esbuild), `dist/` is gitignored, and install.sh used to have no
 * build step — a fix committed to core/src bound nothing until someone ran
 * `npm run build` by hand (T-686's lock fix landed 2026-09-26, the bug it
 * fixed recurred 2026-09-27 because the running bridge was still a
 * 2026-09-22 build). This asserts the REAL install.sh (run against the real
 * repo checkout — same shape every `install-fixture.ts` test already uses;
 * only HOME/PRDT_HOME/CLAUDE_DIR are sandboxed) now rebuilds the bridge from
 * a stale state, and leaves it untouched when it is already current.
 *
 * dist/ is a derived, gitignored build output — rebuilding it here is the
 * same side effect `npm run build` already has; nothing about the repo's
 * tracked content changes.
 */

import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { CORE_ROOT as REAL_CORE_ROOT, makeSandbox, hasJq, type InstallSandbox } from '../helpers/install-fixture'
import { tmpDir } from '../helpers/tmp-dir'

/**
 * T-1087: these tests age dist/bin/meta-cli.cjs and touch src/ · package.json ·
 * tsconfig.json to force a rebuild. Against the real checkout that aged a live
 * bridge mid-suite for every other file. They now run install.sh from a SCRATCH
 * copy of packages/core (own src/, scripts/, dist/, build lock; node_modules
 * symlinked, read-only use), so the real checkout is never touched.
 */
let CORE_ROOT = REAL_CORE_ROOT
let SCRATCH: string | undefined
function copyCore(): string {
  const base = fs.realpathSync(tmpDir('core-bridge-scratch-'))
  const dst = path.join(base, 'packages', 'core')
  fs.mkdirSync(dst, { recursive: true })
  fs.cpSync(REAL_CORE_ROOT, dst, {
    recursive: true,
    filter: (src) => !['node_modules', 'dist', 'test'].includes(path.basename(src)) || src !== path.join(REAL_CORE_ROOT, path.basename(src)),
  })
  fs.symlinkSync(path.join(REAL_CORE_ROOT, 'node_modules'), path.join(dst, 'node_modules'))
  SCRATCH = base
  return dst
}
function runInstall(sb: InstallSandbox): void {
  execFileSync('bash', [path.join(CORE_ROOT, 'scripts', 'install.sh')], { env: sb.env, stdio: 'ignore' })
}

let BRIDGE = ''
let SRC_ENTRY = ''

function hasNpm(): boolean {
  try { execFileSync('npm', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

/**
 * T-734 (review finding 5, test flake): CORE_ROOT/dist/.build.lock is shared
 * with every OTHER file's install.sh calls running concurrently under the
 * full parallel suite. install.sh's own ~30s wait ceiling means a single
 * invocation here can legitimately print "busy 30s+ — skipping" when another
 * file's build is still holding the lock past that ceiling — a correct
 * outcome of the mutex, not a defect in the install run THIS test made, and
 * not evidence the bridge is stale. Re-running install.sh picks it back up:
 * either the other build has finished by then (bridge already fresh —
 * "already up to date") or this run wins the lock itself ("Building node
 * bridge"). Looping past "busy" here is what makes this test assert on the
 * bridge's actual end state instead of on which install happened to observe
 * lock contention.
 */
function runInstallSettling(env: NodeJS.ProcessEnv, maxAttempts = 5): string {
  let r = ''
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    r = execFileSync('bash', [path.join(CORE_ROOT, 'scripts', 'install.sh')], { env, encoding: 'utf8' })
    if (!/busy 30s\+/.test(r)) return r
  }
  return r // exhausted retries — let the assertions below fail with a readable diff
}

/**
 * The shared CORE_ROOT/dist means a concurrent install from another test file
 * can rebuild the bridge between this test's mtime touch and install.sh's FIRST
 * staleness check — install.sh then sees a fresh bridge and prints no `1b)`
 * line at all (neither "Building" nor "already up to date"). That is a correct
 * outcome of the race, not a missed rebuild; the mtime assertions in each test
 * pin the behavior. So the output check only rules out the failure/skip lines.
 */
function expectInstallDidNotFail(out: string): void {
  expect(out).not.toMatch(/node bridge build FAILED|node bridge NOT rebuilt|busy 30s\+/)
}

describe.skipIf(!hasJq() || !hasNpm())('install.sh rebuilds the node bridge (T-731)', () => {
  beforeAll(() => {
    CORE_ROOT = copyCore()
    BRIDGE = path.join(CORE_ROOT, 'dist', 'bin', 'meta-cli.cjs')
    SRC_ENTRY = path.join(CORE_ROOT, 'src', 'bin', 'meta-cli.ts')
  }, 60000)
  afterAll(() => { if (SCRATCH) fs.rmSync(SCRATCH, { recursive: true, force: true }) })

  test('a bridge older than the newest src file is rebuilt newer by install', () => {
    // Bring the bridge to a KNOWN-fresh state first (skip if this machine
    // cannot build at all — same posture as the rest of this suite: a
    // missing prerequisite is silence, never a false failure).
    const sb0 = makeSandbox('core-install-bridge-prime-')
    runInstall(sb0)
    fs.rmSync(sb0.root, { recursive: true, force: true })
    expect(fs.existsSync(BRIDGE), 'priming install did not produce a bridge').toBe(true)

    const beforeMtime = fs.statSync(BRIDGE).mtimeMs
    // age the bridge behind the source entry without touching its bytes —
    // reproduces "src changed after the last build" without requiring an
    // actual source EDIT (which would dirty the developer's tree).
    const past = (Date.now() - 60_000) / 1000
    fs.utimesSync(BRIDGE, past, past)
    const now = Date.now() / 1000
    fs.utimesSync(SRC_ENTRY, now, now)

    const sb = makeSandbox('core-install-bridge-')
    const r = runInstallSettling(sb.env)
    fs.rmSync(sb.root, { recursive: true, force: true })

    // CORE_ROOT (and its dist/.build.lock) is the real repo checkout, shared
    // by every install.sh invocation across the whole suite — including
    // other test FILES' own `runInstall()` calls, running concurrently in
    // their own worker under the full parallel run. Whichever one wins the
    // mkdir-lock race rebuilds the bridge and the others print "already up
    // to date (built by another install while this one waited)" on the
    // guaranteed re-check — a correct outcome install.sh's own mutex exists
    // to produce, not a failure of THIS call to build. "Building node
    // bridge" pins the happy, uncontended path; the mtime assertions below
    // are what actually pins the behavior under test — the bridge ends up
    // rebuilt after the source touch regardless of which install did it.
    // (runInstallSettling already retries past a transient "busy 30s+".)
    expectInstallDidNotFail(r)
    const afterMtime = fs.statSync(BRIDGE).mtimeMs
    expect(afterMtime).toBeGreaterThan(beforeMtime)
    expect(afterMtime / 1000).toBeGreaterThanOrEqual(now - 1)
  }, 180000) // runInstallSettling may retry past several ~30s "busy" ceilings

  // T-734 (review finding 3, install half): staleness used to be judged by
  // src/ alone — a commit touching ONLY package.json (an esbuild flag) or
  // tsconfig.json rebinds the build's OWN inputs without ever touching a
  // file under src/, so the old check called that bridge fresh forever.
  // T-1677: the input's path resolves INSIDE the test. A `path.join(CORE_ROOT, …)` in the
  // test.each table ran at collection time, before beforeAll swapped CORE_ROOT to the scratch
  // copy, so this test touched the REAL checkout's package.json / tsconfig.json and every
  // concurrent doctor test saw the real bridge STALE.
  test.each([
    ['package.json'],
    ['tsconfig.json'],
  ])('a %s change alone (no src/ edit) makes install rebuild the bridge', (inputName) => {
    const buildInput = path.join(CORE_ROOT, inputName)
    expect(buildInput.startsWith(REAL_CORE_ROOT + path.sep), 'must touch the scratch copy, never the real checkout').toBe(false)
    const sb0 = makeSandbox('core-install-bridge-prime3-')
    runInstall(sb0)
    fs.rmSync(sb0.root, { recursive: true, force: true })
    expect(fs.existsSync(BRIDGE), 'priming install did not produce a bridge').toBe(true)

    const beforeMtime = fs.statSync(BRIDGE).mtimeMs
    const past = (Date.now() - 60_000) / 1000
    fs.utimesSync(BRIDGE, past, past)
    const now = Date.now() / 1000
    fs.utimesSync(buildInput, now, now) // the ONLY thing touched — src/ stays as primed

    const sb = makeSandbox('core-install-bridge-input-')
    const r = runInstallSettling(sb.env)
    fs.rmSync(sb.root, { recursive: true, force: true })

    expectInstallDidNotFail(r)
    const afterMtime = fs.statSync(BRIDGE).mtimeMs
    expect(afterMtime).toBeGreaterThan(beforeMtime)
    expect(afterMtime / 1000).toBeGreaterThanOrEqual(now - 1)
  }, 180000)

  test('a bridge already newer than every src file is left untouched (no rebuild)', () => {
    const sb0 = makeSandbox('core-install-bridge-prime2-')
    runInstall(sb0)
    fs.rmSync(sb0.root, { recursive: true, force: true })
    expect(fs.existsSync(BRIDGE)).toBe(true)

    const beforeMtime = fs.statSync(BRIDGE).mtimeMs
    const sb = makeSandbox('core-install-bridge-clean-')
    const r = execFileSync('bash', [path.join(CORE_ROOT, 'scripts', 'install.sh')], {
      env: sb.env, encoding: 'utf8',
    })
    fs.rmSync(sb.root, { recursive: true, force: true })

    expect(r).not.toMatch(/Building node bridge/)
    expect(fs.statSync(BRIDGE).mtimeMs).toBe(beforeMtime)
  }, 60000)
})
