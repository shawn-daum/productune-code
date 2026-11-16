/**
 * vitest-timeout-tally.ts — T-649. The run's failures, sorted into TIMEOUT
 * DEATHS and ASSERTION FAILURES, printed once at the end.
 *
 * A red run on this machine has been either of two things: a regression, or a
 * busy machine. vitest's summary (`Tests 3 failed`) does not say which, and on
 * 2026-09-17 the PO read the second as the first twice in one day. This
 * reporter adds one block after the default reporter:
 *
 *   [timeouts] budget: scale 2.4 (load 9.8/14 cpus) · subprocess quick 12s …
 *   [timeouts] timeout deaths 3 (subprocess 2 · test 1 · hook 0) · assertion failures 0
 *   [timeouts]   test/scripts/x.test.ts > case name — subprocess
 *
 * "timeout deaths N · assertion failures 0" is the busy-machine signature; a
 * non-zero assertion count is the thing to read.
 *
 * Classification, per failed test case, by the FIRST error attached:
 *   subprocess  `SubprocessTimeout` (scripts/vitest-subprocess-timeout-shim.cjs)
 *   test        vitest: "Test timed out in Nms."
 *   hook        vitest: "Hook timed out in Nms." / "… hook timed out after Nms."
 *   assertion   anything else — a real failure, or an error this run cannot
 *               tell from one
 *
 * This is NOT a floor: `--reporter=<x>` on the CLI replaces the config's
 * reporter list and this block goes with it. The run's exit code is unchanged
 * either way. The floor that must survive every flag is the T-450 verdict in
 * vitest-real-home-verdict.ts, and this file does not touch it.
 *
 * T-1577 — the EXIT line. `prdt track merge` re-runs timed-out files alone only
 * when the run's non-zero exit comes from timeout deaths and nothing else. The
 * tally above cannot say that alone: other code can set `process.exitCode`
 * before, during or after the run, and Node does not let it be wrapped (the
 * property is non-configurable). So the reporter WATCHES it:
 *
 *   - onInit (the reporter's earliest hook, after the config module ran):
 *     anything already set → tainted (a config-module writer, a plugin).
 *   - every run hook up to onTestRunEnd, seen by two probe reporters this one
 *     puts FIRST and LAST in vitest's reporter list: anything set → tainted (a
 *     globalSetup setup(), another reporter's hook, a stray write).
 *   - vitest's own failure write is `if (state !== 'passed') process.exitCode = 1`
 *     in TestRun.end, the one write that sits between the last run hook and
 *     onTestRunEnd. The FIRST probe's onTestRunEnd runs before every other
 *     reporter's: untainted, reason 'failed' and exitCode 1 there = that write.
 *
 * Then, when the tally is timeout-only (deaths, no assertion failure, no
 * unhandled error, no module- or suite-level error), the first probe swaps that
 * 1 for a sentinel (97, still a failure) and onClose (after every globalSetup
 * teardown — the T-450 / T-703 / T-846 verdicts) checks it again. Any later
 * writer (another reporter's onTestRunEnd, a verdict, coverage thresholds, a
 * signal) overwrites the sentinel. Still the sentinel: it is put back to 1 and
 * one last line is printed:
 *
 *   [timeouts] exit 1 is timeout deaths only — 3 in 2 file(s); nothing else set the exit code
 *
 * A run that never reaches onClose exits 97 — a failure, never a pass. Blind
 * spot: an async write landing after the last run hook and before vitest's own
 * write reads as vitest's; no hook runs in that gap. Probes missing (a vitest
 * whose reporter list cannot be extended) → no sentinel, no line.
 *
 * The timeouts module is INJECTED (constructor argument) rather than required
 * here: the config file is bundled by esbuild, so a `createRequire` in this
 * module would resolve relative to the wrong file.
 */

import type { Reporter, TestCase, TestModule, TestRunEndReason, Vitest } from 'vitest/node'

export type TimeoutKind = 'subprocess' | 'test' | 'hook'
export type FailureKind = TimeoutKind | 'assertion'

interface TimeoutsModule {
  describe(): string
  maxWorkers(): number
}

interface ErrorLike {
  name?: string
  message?: string
}

const TEST_TIMED_OUT = /^Test timed out in \d+ms/
const HOOK_TIMED_OUT = /^Hook timed out in \d+ms|hook timed out after \d+ms/

export function classify(errors: ReadonlyArray<ErrorLike> | undefined): FailureKind {
  const first = errors?.[0]
  if (!first) return 'assertion'
  const message = first.message ?? ''
  if (first.name === 'SubprocessTimeout' || message.includes('[SUBPROCESS TIMEOUT]')) return 'subprocess'
  if (TEST_TIMED_OUT.test(message)) return 'test'
  if (HOOK_TIMED_OUT.test(message)) return 'hook'
  return 'assertion'
}

interface Row {
  file: string
  name: string
  kind: FailureKind
}

/** Exit code held while the close-time verdicts run (see the T-1577 note above). */
export const TIMEOUT_ONLY_PENDING = 97

/** Run hooks the probes watch `process.exitCode` in (every one vitest 4 reports before onTestRunEnd). */
const WATCHED_HOOKS = [
  'onTestRunStart', 'onTestModuleQueued', 'onTestModuleCollected', 'onTestModuleStart', 'onTestModuleEnd',
  'onTestSuiteReady', 'onTestSuiteResult', 'onTestCaseReady', 'onTestCaseResult', 'onTestCaseAnnotate',
  'onTestCaseArtifactRecord', 'onHookStart', 'onHookEnd', 'onTaskUpdate', 'onUserConsoleLog', 'onCoverage',
] as const

type Verdict = { deaths: number; files: number }

export class TimeoutTallyReporter implements Reporter {
  private readonly timeouts: TimeoutsModule
  private readonly out: (line: string) => void
  private pending: Verdict | null = null
  /** something other than vitest's own failure write set the exit code (see the T-1577 note) */
  private tainted = false
  /** the first probe's onTestRunEnd ran: later writes are the sentinel's business, not the watch's */
  private runEnded = false
  private wired = false

  constructor(timeouts: TimeoutsModule, out: (line: string) => void = (l) => process.stdout.write(`${l}\n`)) {
    this.timeouts = timeouts
    this.out = out
  }

  onInit(vitest: Vitest): void {
    if (process.exitCode !== undefined) this.tainted = true
    if (this.wired) return
    this.wired = true
    vitest.onClose(() => this.closeVerdict())
    // vitest is iterating its reporter list right now (report('onInit')): extend it after that pass
    queueMicrotask(() => {
      const list = (vitest as unknown as { reporters?: unknown }).reporters
      if (!Array.isArray(list)) return
      list.unshift(this.probe(true))
      list.push(this.probe(false))
    })
  }

  private probe(first: boolean): Reporter {
    const p: Record<string, unknown> = {}
    for (const h of WATCHED_HOOKS) p[h] = () => this.watch()
    if (first) {
      p.onTestRunStart = () => {
        this.pending = null
        this.runEnded = false
        this.watch()
      }
      p.onTestRunEnd = (m: ReadonlyArray<TestModule>, u: ReadonlyArray<unknown> = [], r?: TestRunEndReason) =>
        this.arm(m, u, r)
    }
    return p as Reporter
  }

  private watch(): void {
    if (!this.runEnded && process.exitCode !== undefined) this.tainted = true
  }

  /** First probe's onTestRunEnd — before every other reporter's. */
  private arm(testModules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<unknown>, reason?: TestRunEndReason): void {
    this.runEnded = true
    const v = this.timeoutOnly(testModules, unhandledErrors, reason)
    if (v && !this.tainted && process.exitCode === 1) {
      this.pending = v
      process.exitCode = TIMEOUT_ONLY_PENDING
    }
  }

  onTestRunStart(): void {
    this.out(`[timeouts] budget: ${this.timeouts.describe()} · maxWorkers ${this.timeouts.maxWorkers()}`)
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const rows = this.rows(testModules)
    const count = (k: FailureKind) => rows.filter((r) => r.kind === k).length
    const deaths = count('subprocess') + count('test') + count('hook')
    this.out(`[timeouts] budget: ${this.timeouts.describe()}`)
    this.out(
      `[timeouts] timeout deaths ${deaths} (subprocess ${count('subprocess')} · test ${count('test')} · hook ${count('hook')})` +
        ` · assertion failures ${count('assertion')}`,
    )
    for (const r of rows) this.out(`[timeouts]   ${r.file} > ${r.name} — ${r.kind}`)
  }

  /** The run's failures are timeout deaths and nothing else → their counts, else null. */
  private timeoutOnly(
    testModules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<unknown>,
    reason?: TestRunEndReason,
  ): Verdict | null {
    const rows = this.rows(testModules)
    const deaths = rows.filter((r) => r.kind !== 'assertion').length
    const outsideTests = testModules.some(
      (mod) => mod.errors().length > 0 || [...mod.children.allSuites()].some((s) => s.errors().length > 0),
    )
    if (reason !== 'failed' || deaths === 0 || deaths !== rows.length || unhandledErrors.length > 0 || outsideTests) {
      return null
    }
    return { deaths, files: new Set(rows.map((r) => r.file)).size }
  }

  /** vitest onClose: every globalSetup teardown has run. */
  closeVerdict(): void {
    const p = this.pending
    this.pending = null
    if (!p || process.exitCode !== TIMEOUT_ONLY_PENDING) return
    process.exitCode = 1
    this.out(
      `[timeouts] exit 1 is timeout deaths only — ${p.deaths} in ${p.files} file(s); nothing else set the exit code`,
    )
  }

  private rows(testModules: ReadonlyArray<TestModule>): Row[] {
    const rows: Row[] = []
    for (const mod of testModules) {
      for (const tc of mod.children.allTests('failed')) rows.push(this.row(mod, tc))
    }
    return rows
  }

  private row(mod: TestModule, tc: TestCase): Row {
    return { file: mod.relativeModuleId, name: tc.fullName, kind: classify(tc.result().errors) }
  }
}
