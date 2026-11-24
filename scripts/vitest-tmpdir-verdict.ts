/**
 * vitest-tmpdir-verdict.ts — T-1632. THE VERDICT for the per-run TMPDIR armed in
 * packages/core/vitest.config.ts (scripts/vitest-run-tmpdir.cjs).
 *
 * Same mechanism as vitest-cwd-verdict.ts and for the same reason:
 * `process.exitCode = 1` from a globalSetup teardown is the one failure signal
 * that is durable and reaches the exit code. Last in the globalSetup array, so
 * its teardown runs FIRST; it must never throw (an escape aborts vitest's
 * teardown loop before the other verdicts run).
 *
 * Order inside the teardown: verify, report, THEN dispose — the run dir is
 * removed only after its leftovers have been counted and printed.
 */
/* eslint-disable @typescript-eslint/no-var-requires */
type VerifyResult = { ok: boolean; report: string; leftovers: string[] }
const runTmp = require('./vitest-run-tmpdir.cjs') as {
  verify: (dir?: string) => VerifyResult
  dispose: (dir?: string) => boolean
}

export default function setup(): () => void {
  return function teardown(): void {
    try {
      const result = runTmp.verify()
      if (!result.ok) {
        process.stdout.write(result.report)
        process.exitCode = 1
      }
    } catch (err) {
      process.stdout.write(
        `\nT-1632 TMPDIR VERDICT THREW: ${err instanceof Error ? err.message : String(err)}\nFailing the run.\n`,
      )
      process.exitCode = 1
    }
    try { runTmp.dispose() } catch { /* the next run's arm() sweeps it */ }
  }
}
