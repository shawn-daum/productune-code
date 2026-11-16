/**
 * T-1577: `prdt track merge` re-runs timeout-only failures alone before deciding. A fake runner stands
 * in for the test run: (a) timeouts only → retried and merged, (b) a timeout plus an assertion failure →
 * fails without retry, (c) a timeout that fails again alone → fails.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')

// argv: cli, pkg dir, scenario JSON. scenario = {first:[rc,text], retries:{file:rc}}; prints a JSON result.
const PY = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
sc = json.loads(sys.argv[3]); calls = []; said = []
def runner(cmd, cwd, label, env=None):
    calls.append(cmd)
    if len(calls) == 1:
        return sc["first"][0], sc["first"][1]
    f = cmd.split()[-1]
    return sc["retries"][f], ""
rc = m._track_run_retrying("vitest run", sys.argv[2], "t", vitests=[(sys.argv[2], "/bin/vitest")], runner=runner, say=said.append)
print(json.dumps({"rc": rc, "calls": calls, "said": said}))
`

const out = (deaths: number, assertions: number, rows: string[], failedFiles: number, failedTests: number) =>
  [
    ` Test Files  ${failedFiles} failed | 9 passed (${failedFiles + 9})`,
    `      Tests  ${failedTests} failed | 90 passed`,
    `[timeouts] budget: scale 2.4`,
    `[timeouts] timeout deaths ${deaths} (subprocess ${deaths} · test 0 · hook 0) · assertion failures ${assertions}`,
    ...rows.map((r) => `[timeouts]   ${r} — subprocess`),
  ].join('\n')

let pkg: string
beforeEach(() => {
  pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-retry-'))
  for (const f of ['test/a.test.ts', 'test/b.test.ts']) {
    fs.mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true })
    fs.writeFileSync(path.join(pkg, f), '')
  }
})
afterEach(() => fs.rmSync(pkg, { recursive: true, force: true }))

const run = (sc: unknown) =>
  JSON.parse(
    execFileSync('python3', ['-I', '-c', PY, CLI, pkg, JSON.stringify(sc)], {
      encoding: 'utf8',
      timeout: subprocessTimeout('cli'),
    }),
  ) as { rc: number; calls: string[]; said: string[] }

describe('merge retries timeout-only failures alone', () => {
  it('(a) timeouts only → each file retried one at a time, all green → rc 0, files named, rule printed once', () => {
    const text = out(2, 0, ['test/a.test.ts > x', 'test/b.test.ts > y'], 2, 2)
    const r = run({ first: [1, text], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 } })
    expect(r.rc).toBe(0)
    expect(r.calls).toHaveLength(3)
    expect(r.calls[1]).toContain('test/a.test.ts')
    expect(r.calls[2]).toContain('test/b.test.ts')
    expect(r.said.filter((l) => l.startsWith('retry rule:'))).toHaveLength(1)
    expect(r.said.join('\n')).toContain('test/a.test.ts, test/b.test.ts')
  })

  it('(b) a timeout plus an assertion failure → fails, no retry', () => {
    const text = out(1, 1, ['test/a.test.ts > x'], 2, 2)
    const r = run({ first: [1, text], retries: {} })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('(c) a timeout that fails again alone → fails', () => {
    const text = out(2, 0, ['test/a.test.ts > x', 'test/b.test.ts > y'], 2, 2)
    const r = run({ first: [1, text], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 1 } })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(3)
  })

  it('vitest totals the tally does not account for (a file that failed to load) → no retry', () => {
    const text = out(1, 0, ['test/a.test.ts > x'], 2, 1)
    const r = run({ first: [1, text], retries: {} })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })
})
