/**
 * `prdt resource kill <dir> --dispatch <id>` (T-1460, T-1718 B'): the one cleanup command a worker may kill by
 * pattern with. The pattern is <dir> closed with `/` and must hold `/<id>/`; the command never kills its own
 * ancestry (the Bash tool's shell, whose command line holds the same path). Logic rows call the functions through
 * the module loader; one spawn row checks argv wiring against a real process.
 */
import path from 'path'
import fs from 'fs'
import { spawn, spawnSync } from 'child_process'
import { describe, test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function call(expr: string): any {
  const script = `
import importlib.util, importlib.machinery, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
print(json.dumps(eval(sys.argv[2], vars(m))))
`
  const r = spawnSync('python3', ['-c', script, PRDT_CLI, expr], {
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: tmpDir('rk-home-') }, timeout: subprocessTimeout('cli'),
  })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}

const SP = '/private/tmp/claude-501/-p/s/scratchpad'

describe('resource_kill_pattern', () => {
  test.each([
    [`${SP}/d-x1`, 'd-x1', `${SP}/d-x1/`],
    [`${SP}/d-x1/`, 'd-x1', `${SP}/d-x1/`],
    [`${SP}/d-x1/sub`, 'd-x1', `${SP}/d-x1/sub/`],
    [`${SP}/d-x1/../d-x1/a`, 'd-x1', `${SP}/d-x1/a/`],
  ])('%s · %s → %s', (d, id, want) => expect(call(`resource_kill_pattern(${JSON.stringify(d)}, ${JSON.stringify(id)})`)).toBe(want))
  test.each([
    [SP, 'd-x1'],                     // shared path
    [`${SP}/d-x10`, 'd-x1'],          // id prefix
    [`${SP}/d-x1/../d-x2`, 'd-x1'],   // leaves the dispatch dir
    ['/d-x1', 'd-x1'],                // empty variable before /<id>
    ['d-x1/a', 'd-x1'],               // relative
    [`${SP}/d-x1`, ''],
    [`${SP}/d-x1`, 'a/b'],
  ])('%s · %s → refused', (d, id) => expect(call(`resource_kill_pattern(${JSON.stringify(d)}, ${JSON.stringify(id)})`)).toBe(null))
})

describe('resource_kill_targets', () => {
  const procs = `{10: (1, "zsh -c S=${SP}/d-x1; prdt resource kill $S"), 11: (10, "python3 prdt resource kill ${SP}/d-x1"),
    20: (1, "node ${SP}/d-x1/mut/run.js"), 21: (1, "node ${SP}/d-x10/run.js"), 22: (1, "node ${SP}/mut/run.js"),
    23: (20, "sleep 9"), 1: (0, "launchd ${SP}/d-x1/")}`
  test('matches the /-closed path; skips its own ancestry, pid 1, a prefix-sharing dispatch and the shared path', () =>
    expect(call(`resource_kill_targets(["${SP}/d-x1/"], ${procs}, 11)`)).toEqual([20]))
})

// /tmp is a link to /private/tmp on macOS: a process started through either spelling is the dispatch's own (QA qa1).
describe('resource_kill_patterns', () => {
  test.each([
    ['/private/tmp/c/d-x1/', ['/private/tmp/c/d-x1/', '/tmp/c/d-x1/']],
    ['/tmp/c/d-x1/', ['/private/tmp/c/d-x1/', '/tmp/c/d-x1/']],
    ['/private/tmp/', ['/private/tmp/', '/tmp/']],
    ['/private/tmpx/d-x1/', ['/private/tmpx/d-x1/']],
    ['/var/x/d-x1/', ['/var/x/d-x1/']],
  ])('%s → %j', (pat, want) => expect(call(`[p for p in resource_kill_patterns(${JSON.stringify(pat)}) if not p.startswith('/private/var/')]`)).toEqual(want))
})

describe('prdt resource kill (argv wiring)', () => {
  test('kills the process under the dispatch dir, leaves the sibling dispatch and its own shell', async () => {
    const sp = fs.realpathSync(tmpDir('rk-sp-'))
    const mine = path.join(sp, 'd-rk1'), other = path.join(sp, 'd-rk10')
    fs.mkdirSync(mine); fs.mkdirSync(other)
    const live = (d: string) => spawn('python3', ['-c', 'import time; time.sleep(60)', path.join(d, 'marker')], { stdio: 'ignore' })
    const a = live(mine), b = live(other)
    const exitA = new Promise<number | null>((res) => a.on('exit', (_c, s) => res(s as any)))
    await new Promise((r) => setTimeout(r, 300))
    try {
      // the shell's own command line holds the dispatch path: it must survive to print `after`
      const r = spawnSync('bash', ['-c', `python3 "${PRDT_CLI}" resource kill "${mine}" --dispatch d-rk1; echo after`], {
        encoding: 'utf8', env: { ...process.env, PRDT_HOME: tmpDir('rk-home-') }, timeout: subprocessTimeout('cli'),
      })
      expect(r.status).toBe(0)
      expect(r.stdout).toContain(String(a.pid))
      expect(r.stdout).not.toContain(String(b.pid))
      expect(r.stdout.trim().endsWith('after')).toBe(true)
      expect(await exitA).toBe('SIGTERM')
      expect(b.exitCode).toBe(null)
      const bad = spawnSync('python3', [PRDT_CLI, 'resource', 'kill', sp, '--dispatch', 'd-rk1'], {
        encoding: 'utf8', env: { ...process.env, PRDT_HOME: tmpDir('rk-home-') }, timeout: subprocessTimeout('cli'),
      })
      expect(bad.status).not.toBe(0)
      expect(b.exitCode).toBe(null)
    } finally {
      a.kill(); b.kill()
    }
  })

  // Real processes under /private/tmp (os.tmpdir() may not be /tmp): started through one spelling, killed through the other.
  test.runIf(process.platform === 'darwin')('/tmp ↔ /private/tmp: the own process dies either way, the sibling and the shell survive', async () => {
    const root = fs.mkdtempSync('/private/tmp/prdt-rk-')
    try {
      for (const [startVia, killVia] of [['/tmp', '/private/tmp'], ['/private/tmp', '/tmp']]) {
        const name = path.basename(root)
        const mine = path.join(root, `d-rk2${startVia.length}`), other = path.join(root, `d-rk2${startVia.length}0`)
        fs.mkdirSync(mine); fs.mkdirSync(other)
        const at = (base: string, d: string) => path.join(base, name, path.basename(d), 'marker')
        const a = spawn('python3', ['-c', 'import time; time.sleep(60)', at(startVia, mine)], { stdio: 'ignore' })
        const b = spawn('python3', ['-c', 'import time; time.sleep(60)', at(startVia, other)], { stdio: 'ignore' })
        const exitA = new Promise<number | null>((res) => a.on('exit', (_c, s) => res(s as any)))
        await new Promise((r) => setTimeout(r, 300))
        try {
          const dir = path.join(killVia, name, path.basename(mine))
          const r = spawnSync('bash', ['-c', `python3 "${PRDT_CLI}" resource kill "${dir}" --dispatch ${path.basename(mine)}; echo after`], {
            encoding: 'utf8', env: { ...process.env, PRDT_HOME: tmpDir('rk-home-') }, timeout: subprocessTimeout('cli'),
          })
          expect(r.status).toBe(0)
          expect(r.stdout).toContain(String(a.pid))
          expect(r.stdout).not.toContain(String(b.pid))
          expect(r.stdout.trim().endsWith('after')).toBe(true)
          expect(await exitA).toBe('SIGTERM')
          expect(b.exitCode).toBe(null)
        } finally {
          a.kill(); b.kill()
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
