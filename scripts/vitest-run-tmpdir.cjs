/**
 * vitest-run-tmpdir.cjs — T-1632. One scratch TMPDIR per vitest run, and the
 * verdict that fails the run when a test leaves anything in it.
 *
 * WHY THIS EXISTS
 *
 * Measured 2026-11-23: the developer host's TMPDIR held ~640k entries, almost
 * all of them `mkdtemp` dirs that core test files created and never removed
 * (prdt-t490-proj 49k, prdt-vitest-machine-stub 44k, …). T-1631 then showed
 * what that costs: `python3` started with that dir as cwd lists it on every
 * import (15-38 s per process), and tests timed out on it.
 *
 * DESIGN
 *
 *   arm()     at vitest.config.ts MODULE SCOPE (the main process, before the
 *             worker pool forks): makes `<TMPDIR>/prdt-vitest-runs/<pid>-XXXX`
 *             and points TMPDIR at it. Workers, and every subprocess they
 *             spawn with an inherited env (python `tempfile`, a shell
 *             `mktemp "${TMPDIR:-/tmp}/x.XXXXXX"`), then create their temp
 *             entries there, never in the real TMPDIR. Blind spot: macOS
 *             `mktemp` / `mktemp -t` with no path template ignores TMPDIR
 *             (it asks confstr for the per-user dir — measured), so such an
 *             entry lands in the real TMPDIR and this verdict cannot see it.
 *             Harness-owned dirs (per-worker HOME sandbox, PATH stubs) go
 *             under `<run>/.harness`, which the verdict does not count.
 *   verify()  at globalSetup teardown: every entry in the run dir except
 *             `.harness` is a test's leftover. Any → report + exitCode 1.
 *   dispose() AFTER verify: removes the run dir, so the real TMPDIR gets no
 *             new entry either way. The leak is reported before it is removed
 *             — removal never hides it. `PRDT_VITEST_KEEP_TMPDIR=1` keeps the
 *             dir for inspection.
 *
 * A run killed before teardown leaves its run dir; the next arm() removes
 * every sibling whose owning pid is gone. The sweep lists `prdt-vitest-runs/`
 * only — never the real TMPDIR itself, which is the dir too big to list.
 */
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')

const RUNS_DIRNAME = 'prdt-vitest-runs'
const HARNESS_DIRNAME = '.harness'
const ENV_DIR = 'PRDT_VITEST_RUN_TMPDIR'
const ENV_OWNER = 'PRDT_VITEST_RUN_TMPDIR_OWNER'
const ENV_HARNESS = 'PRDT_VITEST_HARNESS_TMPDIR'
const REPORT_LIMIT = 40
// Harness state a nested harness realm (a test that starts vitest or the
// isolation bootstrap in a child) keeps under ITS os.tmpdir() — this run dir.
// Bounded, self-sweeping, and removed with the run dir; not a test's leftover.
const HARNESS_NAMES = new Set([
  HARNESS_DIRNAME,
  'productune-tripwire',
  'productune-vitest-cwd-tripwire',
  'productune-vitest-home',
  'productune-pw-sandbox',
  RUNS_DIRNAME,
])

function ownerGone(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true
  if (pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    return e.code === 'ESRCH'
  }
}

function sweepRuns(runsRoot) {
  let names
  try { names = fs.readdirSync(runsRoot) } catch { return }
  for (const name of names) {
    const pid = Number.parseInt(name.split('-')[0] ?? '', 10)
    if (!ownerGone(pid)) continue
    try { fs.rmSync(path.join(runsRoot, name), { recursive: true, force: true }) } catch { /* a concurrent sweep won */ }
  }
}

/**
 * Point TMPDIR at a fresh per-run dir. Idempotent within one process (the
 * config module may be evaluated more than once). `baseOverride` is for tests.
 */
function arm(baseOverride) {
  const env = process.env
  if (!baseOverride && env[ENV_OWNER] === String(process.pid) && env[ENV_DIR] && fs.existsSync(env[ENV_DIR])) {
    return { dir: env[ENV_DIR], harness: env[ENV_HARNESS] }
  }
  const base = baseOverride ?? os.tmpdir()
  const runsRoot = path.join(base, RUNS_DIRNAME)
  fs.mkdirSync(runsRoot, { recursive: true })
  sweepRuns(runsRoot)
  const dir = fs.mkdtempSync(path.join(runsRoot, `${process.pid}-`))
  const harness = path.join(dir, HARNESS_DIRNAME)
  fs.mkdirSync(harness)
  if (!baseOverride) {
    env.TMPDIR = dir
    env[ENV_DIR] = dir
    env[ENV_HARNESS] = harness
    env[ENV_OWNER] = String(process.pid)
  }
  return { dir, harness }
}

// Fixed-name per-uid caches that tools keep under os.tmpdir() and REUSE across
// runs: one entry each, ever, in the real TMPDIR — not a per-test leak, so not
// counted. Exact names only; anything else with a similar prefix still fails.
//   node-compile-cache                  node's module compile cache (NODE_COMPILE_CACHE / module.enableCompileCache)
//   playwright-transform-cache-<uid>    Playwright's TS transform cache (`npx playwright test --list` in a test)
//   prdt-stage-hist-<uid>               prdt_lanes.py `_stage_cache_path` (stage history cache)
const UID = typeof process.getuid === 'function' ? process.getuid() : null
const SHARED_CACHE_NAMES = new Set([
  'node-compile-cache',
  ...(UID === null ? [] : [`playwright-transform-cache-${UID}`, `prdt-stage-hist-${UID}`]),
])

/** Entries a test left in the run dir: everything but the harness-owned names and shared caches. */
function leftovers(dir) {
  let names
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names.filter((n) => !HARNESS_NAMES.has(n) && !SHARED_CACHE_NAMES.has(n)).sort()
}

/** `prdt-t490-proj-AbC123` → `prdt-t490-proj` (the mkdtemp prefix a test chose). */
function prefixOf(name) {
  return name.replace(/[-_.][A-Za-z0-9]{6,}$/, '')
}

function formatReport(dir, names) {
  const byPrefix = new Map()
  for (const n of names) byPrefix.set(prefixOf(n), (byPrefix.get(prefixOf(n)) ?? 0) + 1)
  const rows = [...byPrefix.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const lines = rows.slice(0, REPORT_LIMIT).map(([p, c]) => `  ${String(c).padStart(5)}  ${p}`)
  if (rows.length > REPORT_LIMIT) lines.push(`  … ${rows.length - REPORT_LIMIT} more prefixes`)
  return (
    `\nT-1632 TMPDIR LEAK: ${names.length} entr${names.length === 1 ? 'y' : 'ies'} left in this run's TMPDIR (${dir}).\n` +
    'count  mkdtemp prefix — grep the test sources for it, then remove the dir in afterEach/afterAll:\n' +
    lines.join('\n') +
    '\nThe run is a FAILURE even though the tests passed: every leftover becomes a\n' +
    'permanent entry in the real TMPDIR outside this harness. (verdict at vitest globalSetup teardown)\n'
  )
}

/** Verdict over `dir` (default: this run's). Never throws. */
function verify(dir) {
  const target = dir ?? process.env[ENV_DIR]
  if (!target) return { ok: true, report: '', leftovers: [] }
  const names = leftovers(target)
  return { ok: names.length === 0, report: names.length ? formatReport(target, names) : '', leftovers: names }
}

/** Remove the run dir. Only a dir under `prdt-vitest-runs/` is ever removed. */
function dispose(dir) {
  const target = dir ?? process.env[ENV_DIR]
  if (!target || path.basename(path.dirname(target)) !== RUNS_DIRNAME) return false
  if (process.env.PRDT_VITEST_KEEP_TMPDIR === '1') return false
  try { fs.rmSync(target, { recursive: true, force: true }) } catch { return false }
  return true
}

module.exports = { arm, verify, dispose, leftovers, prefixOf, formatReport, RUNS_DIRNAME, HARNESS_DIRNAME }
