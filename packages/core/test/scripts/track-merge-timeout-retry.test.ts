/**
 * T-1577: `prdt track merge` re-runs timeout-only failures alone before deciding. A run qualifies only when
 * its LAST line is the tally reporter's `[timeouts] exit 1 is timeout deaths only` (printed after every
 * globalSetup verdict, scripts/vitest-timeout-tally.ts), its exit is 1, and it holds one tally / totals block.
 * A fake runner stands in for the test run in the shape cases; real nested vitest runs cover the reporter
 * and every other exit-code writer it must not mistake for vitest's own failure write: a globalSetup
 * teardown verdict, a globalSetup setup(), a config-module write, a reporter listed before the tally.
 * Only a step that names its files may retry — the whole-package fallback's bare `vitest run` never does.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE, 'scripts', 'prdt_cli.py')
const TALLY = path.resolve(CORE, '..', '..', 'scripts', 'vitest-timeout-tally.ts')
const VBIN = path.join(CORE, 'node_modules', '.bin', 'vitest')

// argv: cli, pkg dir, scenario JSON. scenario = {first:[rc,text], retries:{file:rc}}, or {real:true} for the
// real runner (`vitest run [selected…]` in the pkg dir); `selected` = the files the step names (fake default:
// both test files; [] = the whole-package fallback's bare `vitest run`); prints a JSON result.
const PY = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
sc = json.loads(sys.argv[3]); calls = []; said = []; texts = []
def fake(cmd, cwd, label, env=None):
    calls.append(cmd)
    if len(calls) == 1:
        return sc["first"][0], sc["first"][1]
    f = cmd.split()[-1]
    return sc["retries"][f], ""
def real(cmd, cwd, label, env=None):
    calls.append(cmd)
    rc, text = m._track_run_tee(cmd, cwd, label, env)
    texts.append(m._RE_ANSI.sub("", text))
    return rc, text
vbin = sc.get("vbin", "/bin/vitest")
sel = sc.get("selected", [] if sc.get("real") else ["test/a.test.ts", "test/b.test.ts"])
rc = m._track_run_retrying(" ".join([vbin, "run", *sel]), sys.argv[2], "t", vitests=[(sys.argv[2], vbin)],
                           runner=real if sc.get("real") else fake, say=said.append, selected=sel)
print(json.dumps({"rc": rc, "calls": calls, "said": said, "texts": texts}))
`

const EXIT = (deaths: number, files: number) =>
  `[timeouts] exit 1 is timeout deaths only — ${deaths} in ${files} file(s); nothing else set the exit code`

/** One vitest run's output: totals, tally, rows, and (exit=true) the reporter's exit line last. */
const out = (deaths: number, assertions: number, rows: string[], failedFiles: number, failedTests: number, exit = true) =>
  [
    ` Test Files  ${failedFiles} failed | 9 passed (${failedFiles + 9})`,
    `      Tests  ${failedTests} failed | 90 passed`,
    `[timeouts] budget: scale 2.4`,
    `[timeouts] timeout deaths ${deaths} (subprocess ${deaths} · test 0 · hook 0) · assertion failures ${assertions}`,
    ...rows.map((r) => `[timeouts]   ${r} — subprocess`),
    ...(exit ? [EXIT(deaths, new Set(rows.map((r) => r.split(' > ')[0])).size)] : []),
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

type R = { rc: number; calls: string[]; said: string[]; texts: string[] }
const run = (sc: unknown, dir = pkg): R =>
  JSON.parse(
    // the real runner prints its label line on stdout first; the result is the last line
    execFileSync('python3', ['-I', '-c', PY, CLI, dir, JSON.stringify(sc)], {
      encoding: 'utf8',
      timeout: subprocessTimeout('cli'),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').at(-1)!,
  ) as R

const twoTimeouts = () => out(2, 0, ['test/a.test.ts > x', 'test/b.test.ts > y'], 2, 2)

describe('merge retries timeout-only failures alone', () => {
  it('(a) timeouts only → each file retried one at a time, all green → rc 0, files named, rule printed once', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 } })
    expect(r.rc).toBe(0)
    expect(r.calls).toHaveLength(3)
    expect(r.calls[1]).toContain('test/a.test.ts')
    expect(r.calls[2]).toContain('test/b.test.ts')
    expect(r.said.filter((l) => l.startsWith('retry rule:'))).toHaveLength(1)
    expect(r.said.join('\n')).toContain('test/a.test.ts, test/b.test.ts')
  })

  it('(b) a timeout plus an assertion failure → fails, no retry', () => {
    const r = run({ first: [1, out(1, 1, ['test/a.test.ts > x'], 2, 2, false)], retries: {} })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('(c) a timeout that fails again alone → fails', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 1 } })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(3)
  })

  it('vitest totals the tally does not account for (a file that failed to load) → no retry', () => {
    const r = run({ first: [1, out(1, 0, ['test/a.test.ts > x'], 2, 1)], retries: {} })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })
})

describe('anything outside the timeout tally → no retry, the merge fails', () => {
  const noRetry = (rc: number, text: string) => {
    const r = run({ first: [rc, text], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 } })
    expect(r.rc).toBe(rc)
    expect(r.calls).toHaveLength(1)
    expect(r.said).toEqual([])
  }

  it('a floor verdict set the exit code (T-450 FAILURE, no exit line) → no retry', () => {
    noRetry(
      1,
      out(1, 0, ['test/a.test.ts > x'], 1, 1, false) +
        '\nT-450: the real home was mutated during this vitest run. The run is a FAILURE\n',
    )
  })

  it('the tally alone, without the reporter exit line → no retry', () => {
    noRetry(1, out(2, 0, ['test/a.test.ts > x', 'test/b.test.ts > y'], 2, 2, false))
  })

  it('anything printed after the exit line (`vitest run; node guard`, "error during close") → no retry', () => {
    noRetry(1, `${twoTimeouts()}\nschema-v guard: FAILED — 1 file out of date`)
    noRetry(1, `${twoTimeouts()}\nerror during close Error: boom`)
  })

  it('two runs in one output (first asserts, second times out) → no retry', () => {
    noRetry(1, `${out(0, 1, [], 1, 1, false)}\n${out(1, 0, ['test/a.test.ts > x'], 1, 1)}`)
  })

  it('two timeout-only runs in one output → no retry', () => {
    noRetry(1, `${out(1, 0, ['test/a.test.ts > x'], 1, 1)}\n${out(1, 0, ['test/b.test.ts > y'], 1, 1)}`)
  })

  it('an exit code other than 1 → no retry', () => {
    noRetry(2, twoTimeouts())
    noRetry(130, twoTimeouts())
  })

  it('the whole-package fallback (bare `vitest run`, no file named) → never a retry', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 }, selected: [] })
    expect(r.rc).toBe(1)
    expect(r.calls).toEqual(['/bin/vitest run'])
    expect(r.said).toEqual([])
  })

  it('a failed file the step did not name → no retry', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 }, selected: ['test/a.test.ts'] })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('an exit line whose counts disagree with the tally → no retry', () => {
    noRetry(1, twoTimeouts().replace('only — 2 in 2', 'only — 3 in 2'))
    noRetry(1, twoTimeouts().replace('only — 2 in 2', 'only — 2 in 1'))
  })
})

// The real thing: a scratch package on vitest with the tally reporter, one test that times out on its first
// run only (a marker file), and one extra exit-code writer per case.
type Writer = 'none' | 'teardown' | 'setup' | 'config' | 'reporterBefore'
const SELECTED = ['t/ok.test.ts', 't/slow.test.ts']
describe('on real vitest', () => {
  let scratch: string
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-retry-real-'))
  })
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

  const makePkg = (name: string, writer: Writer) => {
    const dir = path.join(scratch, name)
    fs.mkdirSync(path.join(dir, 't'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'first-run'), '')
    fs.writeFileSync(
      path.join(dir, 't', 'slow.test.ts'),
      `import fs from 'node:fs'
import path from 'node:path'
test('slow on its first run', async () => {
  const m = path.join(${JSON.stringify(dir)}, 'first-run')
  if (fs.existsSync(m)) { fs.rmSync(m); await new Promise((r) => setTimeout(r, 3000)) }
})
`,
    )
    fs.writeFileSync(path.join(dir, 't', 'ok.test.ts'), `test('ok', () => { expect(1).toBe(1) })\n`)
    fs.writeFileSync(
      path.join(dir, 'verdict.ts'),
      `export default function setup() {
  return function teardown() {
    process.stdout.write('T-450: the real home was mutated during this vitest run. The run is a FAILURE\\n')
    process.exitCode = 1
  }
}
`,
    )
    fs.writeFileSync(
      path.join(dir, 'setup-writer.ts'),
      `export default function setup() {
  process.stdout.write('setup-writer: exitCode = 1\\n')
  process.exitCode = 1
}
`,
    )
    const globalSetup = writer === 'teardown' ? "['./verdict.ts']" : writer === 'setup' ? "['./setup-writer.ts']" : '[]'
    const before = writer === 'reporterBefore'
      ? "{ onTestRunEnd() { process.stdout.write('reporter-before: exitCode = 1\\n'); process.exitCode = 1 } }, "
      : ''
    fs.writeFileSync(
      path.join(dir, 'vitest.config.ts'),
      `import { TimeoutTallyReporter } from ${JSON.stringify(TALLY)}
${writer === 'config' ? "process.stdout.write('config-writer: exitCode = 1\\n')\nprocess.exitCode = 1\n" : ''}export default {
  test: {
    globals: true,
    include: ['t/*.test.ts'],
    testTimeout: 500,
    reporters: ['default', ${before}new TimeoutTallyReporter({ describe: () => 'scratch', maxWorkers: () => 1 })],
    globalSetup: ${globalSetup},
  },
}
`,
    )
    return dir
  }

  it('timeout only → the reporter prints the exit line last, the file is re-run alone and merges', () => {
    const dir = makePkg('plain', 'none')
    const r = run({ real: true, vbin: VBIN, selected: SELECTED }, dir)
    const first = r.texts[0].trim().split('\n')
    expect(first.at(-1)).toBe(EXIT(1, 1))
    expect(r.calls).toHaveLength(2)
    expect(r.calls[1]).toContain('t/slow.test.ts')
    expect(r.said.join('\n')).toContain('retried alone, all green: t/slow.test.ts')
    expect(r.rc).toBe(0)
  }, subprocessTimeout('cli') * 3)

  it('timeout only under the whole-package fallback (bare `vitest run`) → exit line, but no retry, rc 1', () => {
    const dir = makePkg('fallback', 'none')
    const r = run({ real: true, vbin: VBIN, selected: [] }, dir)
    expect(r.texts[0].trim().split('\n').at(-1)).toBe(EXIT(1, 1))
    expect(r.rc).toBe(1)
    expect(r.calls).toEqual([`${VBIN} run`])
    expect(r.said).toEqual([])
  }, subprocessTimeout('cli') * 3)

  // each extra writer: vitest still fails on the timeout, the exit is 1, and the reporter never vouches for it
  const masked: Array<[Writer, string, string]> = [
    ['teardown', 'a globalSetup teardown verdict', 'T-450: the real home was mutated'],
    ['setup', 'a globalSetup setup()', 'setup-writer: exitCode = 1'],
    ['config', 'a config-module-scope write', 'config-writer: exitCode = 1'],
    ['reporterBefore', "a reporter listed before the tally reporter (its onTestRunEnd)", 'reporter-before: exitCode = 1'],
  ]
  for (const [writer, what, marker] of masked) {
    it(`${what} sets exitCode = 1 on top of the timeout → no exit line, no retry, rc 1`, () => {
      const dir = makePkg(writer, writer)
      const r = run({ real: true, vbin: VBIN, selected: SELECTED }, dir)
      expect(r.texts[0]).toMatch(/Test Files\s+1 failed/)
      expect(r.texts[0]).toContain('timeout deaths 1 (subprocess 0 · test 1 · hook 0) · assertion failures 0')
      expect(r.texts[0]).toContain(marker)
      expect(r.texts[0]).not.toContain('[timeouts] exit 1')
      expect(r.rc).toBe(1)
      expect(r.calls).toHaveLength(1)
      expect(r.said).toEqual([])
    }, subprocessTimeout('cli') * 3)
  }
})
