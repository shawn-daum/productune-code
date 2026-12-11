/**
 * T-1768 — wiki rules moved to PreToolUse Bash denies in prdt-tool-notes.sh
 * (docs/productune/artifacts/v1.18/wiki-rule-slots.md §2: #15 probe-home ·
 * #21 run-all-fg · #12 derive-busy). Deny on the bad act, silent on near-misses.
 * Wording is read from discipline/tool-notes/bash.md (the hook's only source).
 * derive-busy's "suite running" fact is pinned with a `ps` stub on PATH.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { describe, test, expect, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-tool-notes.sh')
const NOTES = path.join(CORE_ROOT, 'discipline', 'tool-notes', 'bash.md')

function noteText(rule: string): string {
  const sec = fs.readFileSync(NOTES, 'utf8').split(/^## /m).find((s) => s.split('\n', 1)[0].trim() === rule)
  if (!sec) throw new Error(`no section ${rule} in bash.md`)
  return sec.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join('\n')
}

let psBusy: string, psIdle: string
beforeAll(() => {
  const root = fs.realpathSync(tmpDir('wiki-rule-denies-'))
  const mk = (dir: string, body: string): string => {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, 'ps'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return path.join(root, dir)
  }
  psBusy = mk('busy', "echo '/opt/homebrew/bin/node /x/node_modules/vitest/vitest.mjs run'")
  psIdle = mk('idle', "echo '/opt/homebrew/bin/node /x/node_modules/vitest/vitest.mjs run test/a.test.ts'")
})

function pre(command: string, o: { bg?: boolean; path?: string; cwd?: string } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/bash' }
  delete env.CLAUDE_CODE_SHELL
  if (o.path) env.PATH = `${o.path}:${process.env.PATH}`
  const tin: Record<string, unknown> = { command, description: 'x' }
  if (o.bg !== undefined) tin.run_in_background = o.bg
  const res = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', ...(o.cwd ? { cwd: o.cwd } : {}), tool_input: tin }),
    env, ...(o.cwd ? { cwd: o.cwd } : {}), encoding: 'utf8', timeout: subprocessTimeout('hook'),
  })
  expect(res.status).toBe(0)
  return res.stdout.trim() ? JSON.parse(res.stdout) : null
}
const denied = (out: any, rule: string) => {
  expect(out?.hookSpecificOutput?.permissionDecision).toBe('deny')
  expect(out.hookSpecificOutput.permissionDecisionReason).toBe('[prdt tool-note] ' + noteText(rule))
}

describe('#15 probe-home: headless prdt agent without a sandbox PRDT_HOME', () => {
  test.each([
    ['claude -p --agent prdt-po "hi"'],
    ['claude --print --agent=prdt-developer x'],
    ['~/.local/bin/claude -p --agent prdt-po x'],
    ['cd /tmp && claude -p --agent prdt-qa x'],
    ['PRDT_HOME=~/.prdt claude -p --agent prdt-po x'],          // the real home is no sandbox
    ['PRDT_HOME=$HOME/.prdt claude -p --agent prdt-po x'],
    ['echo PRDT_HOME=/tmp/s; claude -p --agent prdt-po x'],     // an echo argument assigns nothing
  ])('deny: %s', (c) => denied(pre(c), 'probe-home'))
  test.each([
    ['PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['env PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['export PRDT_HOME=/tmp/sb; claude -p --agent prdt-po x'],
    ['PRDT_META_BACKUP=0 PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['claude -p "hi"'],                                         // no prdt agent
    ['claude -p --agent general-purpose x'],
    ['claude --agent prdt-po'],                                 // interactive, no -p
    ["echo 'claude -p --agent prdt-po'"],                       // quoted text
    ['grep -r "claude -p --agent prdt-po" docs'],
  ])('allow: %s', (c) => expect(pre(c)).toBeNull())
})

describe('#21 run-all-fg: run-all.sh in a foreground Bash call', () => {
  test.each([
    ['_pm/bin/tests/run-all.sh'],
    ['bash _pm/bin/tests/run-all.sh'],
    ['cd _pm/bin/tests && ./run-all.sh 2>&1 | tail -5'],
    ['timeout 1800 bash run-all.sh'],
    ['sh /abs/run-all.sh > log.txt'],
  ])('deny: %s', (c) => denied(pre(c), 'run-all-fg'))
  test('deny: run_in_background false', () => denied(pre('bash run-all.sh', { bg: false }), 'run-all-fg'))
  test('allow: run_in_background true', () => expect(pre('bash run-all.sh', { bg: true })).toBeNull())
  test.each([
    ['bash run-all.sh &'],
    ['cat _pm/bin/tests/run-all.sh'],
    ['grep -n vitest run-all.sh'],
    ['vim run-all.sh'],
    ['echo run-all.sh'],
    ['bash run-all.sh.bak'],
    ["git log -- 'run-all.sh'"],
  ])('allow: %s', (c) => expect(pre(c)).toBeNull())
})

describe('#12 derive-busy: reindex / sync while a full suite runs', () => {
  test.each([
    ['prdt wiki reindex'],
    ['prdt artifacts sync'],
    ['cd /p && prdt wiki reindex --quiet'],
  ])('deny while a suite runs: %s', (c) => denied(pre(c, { path: psBusy }), 'derive-busy'))
  test.each([['prdt wiki reindex'], ['prdt artifacts sync']])(
    'allow when only a single-file run is live: %s', (c) => expect(pre(c, { path: psIdle })).toBeNull())
  test.each([
    ['PRDT_HOME=/tmp/sb prdt wiki reindex'],
    ['prdt wiki reindex --help'],
    ['prdt wiki ls'],
    ['prdt artifacts ls'],
    ["echo 'prdt wiki reindex'"],
  ])('allow while a suite runs: %s', (c) => expect(pre(c, { path: psBusy })).toBeNull())
})

describe('#21 run-all-fg through a package script (npm / pnpm)', () => {
  let pkg: string, plain: string
  beforeAll(() => {
    const mk = (scripts: Record<string, string>) => {
      const d = fs.realpathSync(tmpDir('wiki-rule-pkg-'))
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'm', scripts }))
      fs.mkdirSync(path.join(d, 'sub'))
      return d
    }
    // the C-045 fixture's scripts, plus a script that backgrounds and one chained through another
    pkg = mk({ test: 'node --test', 'test:all': 'bash scripts/run-all.sh', ci: 'npm run test:all',
      'all:bg': 'bash scripts/run-all.sh &', lint: 'eslint .' })
    plain = mk({ test: 'bash scripts/run-all.sh' })
  })
  test.each([
    ['npm run test:all'],
    ['pnpm run test:all'],
    ['npm run-script test:all 2>&1 | tail -20'],
    ['npm run ci'],                                        // a script that runs the run-all script
    ['npm --silent run test:all'],
  ])('deny in the package dir: %s', (c) => denied(pre(c, { cwd: pkg }), 'run-all-fg'))
  test('deny: a subdir finds the nearest package.json', () =>
    denied(pre('npm run test:all', { cwd: path.join(pkg, 'sub') }), 'run-all-fg'))
  test('deny: `cd` into the package first', () => denied(pre(`cd ${pkg} && npm run test:all`, { cwd: os.tmpdir() }), 'run-all-fg'))
  test('deny: npm test whose test script is run-all', () => denied(pre('npm test', { cwd: plain }), 'run-all-fg'))
  test('allow: run_in_background true', () => expect(pre('npm run test:all', { cwd: pkg, bg: true })).toBeNull())
  test.each([
    ['npm run test:all &'],
    ['npm test'],                                          // node --test
    ['npm run lint'],
    ['npm run all:bg'],                                    // the script itself backgrounds run-all
    ['npm run nope'],
    ['npm install'],
    ['cat package.json'],
    ["echo 'npm run test:all'"],
  ])('allow in the package dir: %s', (c) => expect(pre(c, { cwd: pkg })).toBeNull())
  test('allow: no package.json names run-all', () => expect(pre('npm run test:all', { cwd: os.tmpdir() })).toBeNull())
})

describe('QA round 1 (d-v118-t1768-qa1): false denies and cheap bypasses', () => {
  test.each([
    ['./run-all.sh 2>&1 &'],                               // a final lone `&` after `2>&1` is background
    ['bash run-all.sh >log 2>&1 &'],
    ['nohup ./run-all.sh >/dev/null 2>&1 &'],
    ['./run-all.sh &>log &'],
    ['./run-all.sh 2>&1 | tee log &'],                     // the whole pipeline goes to the background
    ['bash -n run-all.sh'],                                // syntax check runs nothing
    ['bash -n -x run-all.sh'],
  ])('allow run-all: %s', (c) => expect(pre(c)).toBeNull())
  test.each([
    ['./run-all.sh & wait'],                               // wait takes it back to the foreground
    ['./run-all.sh 2>&1 & sleep 1; wait $!'],
    ['source run-all.sh'],
    ['. ./run-all.sh'],
    ['bash -x -e -u -o pipefail run-all.sh'],              // a shell past 4 arguments
    ['bash -euo pipefail run-all.sh'],
    ['timeout --signal=KILL -k 5 1800 caffeinate -i bash -x run-all.sh'],
    ['./run-all.sh 2>&1'],
  ])('deny run-all: %s', (c) => denied(pre(c), 'run-all-fg'))

  test.each([
    ['"claude" -p --agent prdt-po x'],
    ["'claude' -p --agent prdt-po x"],
    ['c\\laude -p --agent prdt-po x'],
    ['timeout 600 claude -p --agent prdt-po x'],
    ['gtimeout -k 5 600 claude --print --agent=prdt-po x'],
    ['claude -p "a; b | c" --agent prdt-po'],             // `;` `|` inside the quoted prompt
    ['claude "--agent" "prdt-po" "-p" x'],
    ['PRDT_HOME=/tmp/sb true; claude -p --agent prdt-po x'],   // a prefix of another command
    ['PRDT_HOME=/tmp/sb; claude -p --agent prdt-po x'],        // set, never exported
    ['PRDT_HOME=/tmp/sb echo hi && claude -p --agent prdt-po x'],
  ])('deny probe-home: %s', (c) => denied(pre(c), 'probe-home'))
  test.each([
    ['PRDT_HOME=/tmp/sb; export PRDT_HOME; claude -p --agent prdt-po x'],
    ['export PRDT_HOME; PRDT_HOME=/tmp/sb; claude -p --agent prdt-po x'],
    ['timeout 600 env PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['PRDT_HOME=/tmp/sb timeout 600 claude -p --agent prdt-po x'],
    ['declare -x PRDT_HOME=/tmp/sb; claude -p --agent prdt-po x'],
  ])('allow probe-home: %s', (c) => expect(pre(c)).toBeNull())

  test.each([['"prdt" wiki reindex'], ["'prdt' artifacts sync"], ['p\\rdt wiki reindex'], ['timeout 60 prdt wiki reindex']])(
    'deny derive-busy while a suite runs: %s', (c) => denied(pre(c, { path: psBusy }), 'derive-busy'))
})

describe('QA round 1: npm/pnpm directory forms, and python only when the package names run-all.sh', () => {
  let root: string, stub: string, log: string
  beforeAll(() => {
    root = fs.realpathSync(tmpDir('wiki-rule-pkgdir-'))
    for (const [dir, scripts] of [['app', { build: 'tsc', test: 'vitest run' }], ['all', { test: 'bash run-all.sh' }]] as const) {
      fs.mkdirSync(path.join(root, dir, 'sub'), { recursive: true })
      fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify({ name: dir, scripts }))
    }
    stub = path.join(root, 'stub'); fs.mkdirSync(stub); log = path.join(root, 'py.log')
    const real = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim()
    fs.writeFileSync(path.join(stub, 'python3'), `#!/bin/sh\necho x >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
  })
  const runs = (c: string, cwd = root) => {
    fs.rmSync(log, { force: true })
    const out = pre(c, { cwd, path: stub })
    return { out, py: fs.existsSync(log) }
  }
  test.each([
    ['pnpm -C all test'], ['pnpm --dir all test'], ['pnpm --dir=all test'], ['npm --prefix all test'],
    ['cd all && npm test'], ['cd all/sub && pnpm run test'],
  ])('deny: %s', (c) => denied(runs(c).out, 'run-all-fg'))
  test.each([
    ['cd app && npm run build'], ['cd app/sub && pnpm run test'], ['pnpm -C app test'], ['npm --prefix app run build'],
  ])('allow, python never started: %s', (c) => expect(runs(c)).toEqual({ out: null, py: false }))
  test('allow: cd elsewhere though the event cwd package names run-all', () =>
    expect(runs('cd ../app && npm test', path.join(root, 'all')).out).toBeNull())
})

describe('QA round 2: prefix words with their own flags', () => {
  test.each([
    ['nice -n 5 claude -p --agent prdt-po x'],
    ['sudo -u me claude -p --agent prdt-po x'],
    ['sudo -E -u me claude --print --agent=prdt-qa x'],
    ['time -p claude -p --agent prdt-po x'],
    ['command -p claude -p --agent prdt-po x'],
    ['exec -a probe claude -p --agent prdt-po x'],
    ['nohup -- claude -p --agent prdt-po x'],
  ])('deny probe-home: %s', (c) => denied(pre(c), 'probe-home'))
  test.each([
    ['sudo -u me ./run-all.sh'],
    ['nice -n 5 timeout 3600 bash run-all.sh'],
    ['nice -10 ./run-all.sh'],
    ['exec -a x bash run-all.sh'],
  ])('deny run-all: %s', (c) => denied(pre(c), 'run-all-fg'))
  test.each([['sudo -u me prdt wiki reindex'], ['nice -n 5 prdt artifacts sync']])(
    'deny derive-busy while a suite runs: %s', (c) => denied(pre(c, { path: psBusy }), 'derive-busy'))
  test.each([
    ['sudo -u me env PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['nice -n 5 claude --agent prdt-po'],                  // no -p
    ['sudo -u claude ls'],                                 // claude is the -u value
    ['nice -n 5 cat run-all.sh'],
    ['exec -a run-all.sh ls'],                             // the -a value names nothing run
    ['sudo -u me ./run-all.sh &'],
  ])('allow: %s', (c) => expect(pre(c)).toBeNull())
  test('allow derive-busy: a prefix with flags and a sandbox home', () =>
    expect(pre('nice -n 5 env PRDT_HOME=/tmp/sb prdt wiki reindex', { path: psBusy })).toBeNull())
})
