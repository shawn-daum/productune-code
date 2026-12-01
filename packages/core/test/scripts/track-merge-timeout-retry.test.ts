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
import { tmpDir } from '../helpers/tmp-dir'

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
sc = json.loads(sys.argv[3]); calls = []; said = []; texts = []; logged = []; timeouts = []; clk = [0.0]
def clock():
    clk[0] += sc.get("tick", 0.0)
    return clk[0]
def fake(cmd, cwd, label, env=None, timeout=None):
    calls.append(cmd)
    timeouts.append(timeout)
    if len(calls) == 1:
        return sc["first"][0], sc["first"][1]
    for f, rc in sc["retries"].items():
        if cmd.split()[-1] == f:
            return rc, ""
    return sc.get("extras", {}).get(cmd, 0), ""
def real(cmd, cwd, label, env=None, timeout=None):
    calls.append(cmd)
    rc, text = m._track_run_tee(cmd, cwd, label, env, timeout=timeout)
    texts.append(m._RE_ANSI.sub("", text))
    return rc, text
vbin = sc.get("vbin", "/bin/vitest")
sel = sc.get("selected", [] if sc.get("real") else ["test/a.test.ts", "test/b.test.ts"])
rc = m._track_run_retrying(" ".join([vbin, "run", *sel]), sys.argv[2], "t", vitests=[(sys.argv[2], vbin)],
                           runner=real if sc.get("real") else fake, say=said.append, selected=sel,
                           whole=sc.get("whole", False), log=logged.append, budget_s=sc.get("budget"), clock=clock,
                           load=lambda: "load 1.5/14 cpus")
print(json.dumps({"rc": rc, "calls": calls, "said": said, "texts": texts, "logged": logged, "timeouts": timeouts}))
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
  pkg = tmpDir('prdt-retry-')
  for (const f of ['test/a.test.ts', 'test/b.test.ts']) {
    fs.mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true })
    fs.writeFileSync(path.join(pkg, f), '')
  }
})
afterEach(() => fs.rmSync(pkg, { recursive: true, force: true }))

// T-1632: the real runner starts a nested vitest, which makes `<nanoid>/ssr` under its
// os.tmpdir() and leaves it when its close is cut short; this dir is removed with the file.
const childTmp = tmpDir('prdt-track-retry-child-')

type R = { rc: number; calls: string[]; said: string[]; texts: string[]; logged: string[]; timeouts: (number | null)[] }
const run = (sc: unknown, dir = pkg): R =>
  JSON.parse(
    // the real runner prints its label line on stdout first; the result is the last line
    execFileSync('python3', ['-I', '-c', PY, CLI, dir, JSON.stringify(sc)], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: childTmp },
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

describe('rerun record (T-1601)', () => {
  it('reruns at concurrency 1, names files, results and the load, and keeps the same lines in the merge log', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 } })
    expect(r.rc).toBe(0)
    expect(r.calls[1]).toContain('--maxWorkers=1')
    expect(r.calls[2]).toContain('--maxWorkers=1')
    const said = r.said.join('\n')
    expect(said).toContain('load 1.5/14 cpus')
    expect(said).toMatch(/retry alone test\/a\.test\.ts: pass/)
    expect(said).toMatch(/retry alone test\/b\.test\.ts: pass/)
    // everything about the rerun that was printed is in the log (the rule line is printed once, not logged)
    for (const l of r.logged) expect(r.said).toContain(l)
    const logged = r.logged.join('\n')
    expect(logged).toContain('test/a.test.ts, test/b.test.ts')
    expect(logged).toContain('load 1.5/14 cpus')
    expect(logged).toMatch(/retry alone test\/b\.test\.ts: pass/)
  })

  it('a rerun that fails is recorded as failed, with its exit code', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 1 } })
    expect(r.rc).toBe(1)
    expect(r.logged.join('\n')).toMatch(/retry alone test\/b\.test\.ts: FAIL \(exit 1/)
  })

  it('the rerun phase has a total time bound: each rerun gets the time left, none left → fails without running it', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 0, 'test/b.test.ts': 0 }, budget: 100, tick: 60 })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(2) // the first run + a.test.ts; b.test.ts had no time left
    expect(r.timeouts[1]).toBeGreaterThan(0)
    expect(r.timeouts[1]).toBeLessThanOrEqual(100)
    expect(r.logged.join('\n')).toMatch(/retry budget of 100 s used up/)
  })

  it('a rerun killed by the time bound (exit 124) fails the merge', () => {
    const r = run({ first: [1, twoTimeouts()], retries: { 'test/a.test.ts': 124, 'test/b.test.ts': 0 } })
    expect(r.rc).toBe(124)
    expect(r.calls).toHaveLength(2)
  })
})

// `pnpm test` through turbo (the whole-suite path: a merge that closes a gate lane, --full, --test): every line
// carries `<pkg>:test: `, pnpm adds an ELIFECYCLE line, turbo ends with a task summary. Sample = a real
// `turbo run test` (2.9.6) where one of two packages timed out.
const task = (name: string, body: string[]) => body.map((l) => `${name}:test: ${l}`)
const turboRun = (opts: { groups: string[][]; failed: string[]; successful: number; total: number }) =>
  [
    '• turbo 2.9.6',
    '   • Running test in 2 packages',
    ...opts.groups.flat(),
    ' ERROR  run failed: command  exited (1)',
    '',
    ` Tasks:    ${opts.successful} successful, ${opts.total} total`,
    'Cached:    0 cached, 2 total',
    '  Time:    3.138s ',
    `Failed:    ${opts.failed.join(', ')}`,
    '',
  ].join('\n')
const timedOutTask = (name: string, rows: string[], files: number) => [
  ...task(name, [
    ' Test Files  1 failed | 1 passed (2)',
    '      Tests  1 failed | 1 passed (2)',
    '[timeouts] budget: x',
    '[timeouts] timeout deaths 1 (subprocess 0 · test 1 · hook 0) · assertion failures 0',
    ...rows.map((r) => `[timeouts]   ${r} — test`),
    EXIT(rows.length, files),
    ' ELIFECYCLE  Test failed. See above for more details.',
  ]),
]
const passedTask = (name: string) => task(name, [' Test Files  1 passed (1)', '      Tests  1 passed (1)', 'guard ok'])
const assertTask = (name: string) =>
  task(name, [
    ' Test Files  1 failed | 1 passed (2)',
    '      Tests  1 failed | 1 passed (2)',
    '[timeouts] timeout deaths 0 (subprocess 0 · test 0 · hook 0) · assertion failures 1',
    '[timeouts]   test/a.test.ts > x — assertion',
    ' ELIFECYCLE  Test failed. See above for more details.',
  ])

describe('whole-suite path through turbo (T-1601)', () => {
  const whole = (text: string, retries: Record<string, number> = { 'test/a.test.ts': 0 }, extra: object = {}) =>
    run({ whole: true, first: [1, text], retries, ...extra }, wholePkg)
  let wholePkg: string
  beforeEach(() => {
    wholePkg = path.join(pkg, 'packages', 'core')
    fs.mkdirSync(path.join(wholePkg, 'test'), { recursive: true })
    fs.writeFileSync(path.join(wholePkg, 'test', 'a.test.ts'), '')
    fs.writeFileSync(
      path.join(wholePkg, 'package.json'),
      JSON.stringify({ name: 'core', scripts: { test: 'vitest run && node guard.mjs' } }),
    )
  })

  it('one package timed out, the rest passed, every task ran → the file is rerun alone, then the package\'s own extra step runs → lands', () => {
    const text = turboRun({
      groups: [timedOutTask('core', ['test/a.test.ts > x'], 1), passedTask('gui')],
      failed: ['core#test'],
      successful: 1,
      total: 2,
    })
    const r = whole(text)
    expect(r.rc).toBe(0)
    expect(r.calls[1]).toContain('test/a.test.ts')
    expect(r.calls[1]).toContain('--maxWorkers=1')
    // `vitest run && node guard.mjs` never reached the guard when vitest failed: it runs now
    expect(r.calls[2]).toBe('node guard.mjs')
    expect(r.calls).toHaveLength(3)
    expect(r.logged.join('\n')).toContain('test/a.test.ts')
  })

  it('the extra step fails → blocks', () => {
    const text = turboRun({ groups: [timedOutTask('core', ['test/a.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 1 })
    const r = whole(text, { 'test/a.test.ts': 0 }, { extras: { 'node guard.mjs': 1 } })
    expect(r.rc).toBe(1)
  })

  it('a file that times out again alone → blocks', () => {
    const text = turboRun({ groups: [timedOutTask('core', ['test/a.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 1 })
    const r = whole(text, { 'test/a.test.ts': 1 })
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(2)
  })

  it('another package has an assertion failure → no rerun', () => {
    const text = turboRun({
      groups: [timedOutTask('core', ['test/a.test.ts > x'], 1), assertTask('gui')],
      failed: ['core#test', 'gui#test'],
      successful: 0,
      total: 2,
    })
    const r = whole(text)
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('a failed task that is not a timeout-only package (turbo Failed: lists one more) → no rerun', () => {
    const text = turboRun({
      groups: [timedOutTask('core', ['test/a.test.ts > x'], 1), passedTask('gui')],
      failed: ['core#test', 'gui#build'],
      successful: 0,
      total: 2,
    })
    const r = whole(text)
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('tasks turbo cancelled or never started (successful + failed < total) → no rerun, their tests never ran', () => {
    const text = turboRun({ groups: [timedOutTask('core', ['test/a.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 2 })
    const r = whole(text)
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('no turbo summary (unknown shape) → no rerun', () => {
    const text = turboRun({ groups: [timedOutTask('core', ['test/a.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 1 })
    const r = whole(text.split('\n').filter((l) => !/^(\s*Tasks:|Failed:)/.test(l)).join('\n'))
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('a failed file that is in no vitest package of the tree → no rerun', () => {
    const text = turboRun({ groups: [timedOutTask('core', ['test/zzz.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 1 })
    const r = whole(text)
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
  })
})

describe('the whole-suite rerun never drops a step of the command (T-1601 QA)', () => {
  const PYG = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
a = json.loads(sys.argv[2])
print(json.dumps(m._track_whole_rerun_ok(a["cmd"], a["wt"], a.get("explicit", False))))
`
  const ok = (cmd: string, rootTest: string | null, explicit = false) => {
    const wt = fs.mkdtempSync(path.join(pkg, 'root-'))
    fs.writeFileSync(path.join(wt, 'package.json'), JSON.stringify({ scripts: rootTest === null ? {} : { test: rootTest } }))
    return JSON.parse(
      execFileSync('python3', ['-I', '-c', PYG, CLI, JSON.stringify({ cmd, wt, explicit })], { encoding: 'utf8' }).trim(),
    ) as boolean
  }

  it('the default command over a turbo or vitest-shaped root → eligible', () => {
    expect(ok('pnpm test', 'turbo run test')).toBe(true)
    expect(ok('npm test', 'vitest run && node guard.mjs')).toBe(true)
    expect(ok('turbo run test', 'turbo run test')).toBe(true)
  })

  it("`--test 'npm test && node -e …exit(3)'` (explicit, or a command that is not the default) → not eligible", () => {
    const cmd = `npm test && node -e "console.log('E2E-STEP-RAN');process.exit(3)"`
    expect(ok(cmd, 'turbo run test', true)).toBe(false)
    expect(ok(cmd, 'turbo run test')).toBe(false)
    expect(ok('pnpm test', 'turbo run test', true)).toBe(false) // track.test / --test equal to the default text
  })

  it('a root script of another shape → not eligible', () => {
    expect(ok('pnpm test', 'turbo run test && node e2e.mjs')).toBe(false)
    expect(ok('pnpm test', 'vitest run --config vitest.ci.ts')).toBe(false)
    expect(ok('pnpm test', 'vitest run && vitest run --project e2e')).toBe(false)
    expect(ok('pnpm test', null)).toBe(false)
  })

  describe('the failing package script', () => {
    const text = () =>
      turboRun({ groups: [timedOutTask('core', ['test/a.test.ts > x'], 1)], failed: ['core#test'], successful: 0, total: 1 })
    const withScript = (test: string) => {
      const d = path.join(pkg, 'packages', 'core')
      fs.mkdirSync(path.join(d, 'test'), { recursive: true })
      fs.writeFileSync(path.join(d, 'test', 'a.test.ts'), '')
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'core', scripts: { test } }))
      return run({ whole: true, first: [1, text()], retries: { 'test/a.test.ts': 0 } }, d)
    }
    it.each([
      'vitest run --project unit && vitest run --project e2e',
      'vitest run && vitest run --project e2e',
      'vitest run --config vitest.ci.ts',
      'vitest run --project unit',
      'vitest',
    ])('`%s` → no rerun, blocks', (script) => {
      const r = withScript(script)
      expect(r.rc).toBe(1)
      expect(r.calls).toHaveLength(1)
    })
    it('`vitest run` alone → rerun lands', () => {
      expect(withScript('vitest run').rc).toBe(0)
    })
  })

  it('TRACK_RETRY_RULE names both paths', () => {
    const src = fs.readFileSync(path.join(path.dirname(CLI), 'prdt_cmd', 'track.py'), 'utf8') // T-1585: track code is a part
    const rule = src.slice(src.indexOf('TRACK_RETRY_RULE = ('), src.indexOf('_RE_ANSI = '))
    expect(rule).toContain('Two paths')
    expect(rule).toContain('whole-suite')
    expect(rule).toContain('`--test` / `track.test`')
  })
})

// The real thing: a scratch package on vitest with the tally reporter, one test that times out on its first
// run only (a marker file), and one extra exit-code writer per case.
type Writer = 'none' | 'teardown' | 'setup' | 'config' | 'reporterBefore'
const SELECTED = ['t/ok.test.ts', 't/slow.test.ts']
describe('on real vitest', () => {
  let scratch: string
  beforeAll(() => {
    scratch = tmpDir('prdt-retry-real-')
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

// T-1601 fixtures on real vitest: what decides is how the file behaves, not a marker that flips on a rerun.
//   squeezed.test.ts  times out only while hog.test.ts runs beside it (parallel), passes alone
//   broken.test.ts    asserts wrong
//   stuck.test.ts     times out every time, alone too
describe('fixtures on real vitest (T-1601)', () => {
  let scratch: string
  beforeAll(() => {
    scratch = tmpDir('prdt-retry-fx-')
  })
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

  const makeFx = (name: string, files: Record<string, string>) => {
    const dir = path.join(scratch, name)
    fs.mkdirSync(path.join(dir, 't'), { recursive: true })
    const busy = path.join(dir, 'busy')
    const all: Record<string, string> = {
      'hog.test.ts': `import fs from 'node:fs'
test('hog', async () => { fs.writeFileSync(${JSON.stringify(busy)}, ''); await new Promise((r) => setTimeout(r, 4000)); fs.rmSync(${JSON.stringify(busy)}, { force: true }) }, 10000)
`,
      'squeezed.test.ts': `import fs from 'node:fs'
test('squeezed', async () => {
  const until = Date.now() + 2000
  while (Date.now() < until && !fs.existsSync(${JSON.stringify(busy)})) await new Promise((r) => setTimeout(r, 20))
  if (fs.existsSync(${JSON.stringify(busy)})) await new Promise((r) => setTimeout(r, 3000))
})
`,
      'broken.test.ts': `test('broken', () => { expect(1).toBe(2) })\n`,
      'stuck.test.ts': `test('stuck', async () => { await new Promise((r) => setTimeout(r, 3000)) })\n`,
      ...files,
    }
    for (const [f, body] of Object.entries(all)) fs.writeFileSync(path.join(dir, 't', f), body)
    fs.writeFileSync(
      path.join(dir, 'vitest.config.ts'),
      `import { TimeoutTallyReporter } from ${JSON.stringify(TALLY)}
export default { test: { globals: true, include: ['t/*.test.ts'], testTimeout: 2500,
  reporters: ['default', new TimeoutTallyReporter({ describe: () => 'fx', maxWorkers: () => 2 })] } }
`,
    )
    return dir
  }
  const sel = (...f: string[]) => f.map((x) => `t/${x}.test.ts`)
  const T = subprocessTimeout('cli') * 3

  it('a file that times out under a parallel run but passes alone lands', () => {
    const dir = makeFx('squeeze', {})
    const r = run({ real: true, vbin: VBIN, selected: sel('hog', 'squeezed') }, dir)
    expect(r.texts[0]).toContain('t/squeezed.test.ts > squeezed — test')
    expect(r.calls).toHaveLength(2)
    expect(r.calls[1]).toContain('t/squeezed.test.ts')
    expect(r.rc).toBe(0)
    expect(r.logged.join('\n')).toMatch(/retry alone t\/squeezed\.test\.ts: pass/)
  }, T)

  it('a file with an assertion failure never lands, even beside a timeout', () => {
    const dir = makeFx('assert', {})
    const r = run({ real: true, vbin: VBIN, selected: sel('hog', 'squeezed', 'broken') }, dir)
    expect(r.rc).toBe(1)
    expect(r.calls).toHaveLength(1)
    expect(r.logged).toEqual([])
  }, T)

  it('a file that times out again alone blocks', () => {
    const dir = makeFx('stuck', {})
    const r = run({ real: true, vbin: VBIN, selected: sel('stuck') }, dir)
    expect(r.texts[0].trim().split('\n').at(-1)).toBe(EXIT(1, 1))
    expect(r.calls).toHaveLength(2)
    expect(r.rc).not.toBe(0)
    expect(r.logged.join('\n')).toMatch(/retry alone t\/stuck\.test\.ts: FAIL/)
  }, T)
})
