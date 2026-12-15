/**
 * prdt-track.test.ts — T-775 (T-681 slice S4), black-box over the REAL CLI and
 * hooks: `prdt track open | review | merge` and the dispatch gate's
 * one-live-developer/qa-dispatch-per-checkout rule.
 *
 * Design SoT: docs/artifacts/v1.11/critical-path.html, tab 「체크아웃 격리」.
 * contracts/git.md ③: cut from `dev` by `prdt track open` (branch
 * `track/<T-NNN>`) — never Agent isolation:"worktree", which fails where the
 * meta root is not a git work tree; adopt = PO local review → PO commit →
 * `prdt track merge` (tests on the merged tree, dev fast-forwards, branch
 * deleted) — no remote PR, no push.
 *
 * Every repo is a sandbox under os.tmpdir(); HOME and PRDT_HOME point at
 * scratch dirs so neither the user's gitconfig nor the real ~/.prdt is read.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const GATE = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-dispatch-gate.sh')
const POST = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-post-dispatch.sh')

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}

// An under-every-cap machine for the gate (same shim as dispatch-gate-hook.test.ts).
const BIN = (() => {
  const bin = tmp('prdt-t775-bin-')
  const write = (name: string, body: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  write('sysctl', [
    'for k in "$@"; do case "$k" in',
    "  vm.loadavg) echo '{ 1.00 1.00 1.00 }';;",
    "  hw.ncpu) echo '14';;",
    "  hw.memsize) echo '38654705664';;",
    'esac; done',
  ].join('\n'))
  write('memory_pressure', "echo 'System-wide memory free percentage: 60%'")
  write('ps', "echo '/sbin/launchd'")
  write('pnpm', 'echo "pnpm $*"')   // T-778: a no-op shim so `--frozen-lockfile` is verifiable without real pnpm
  return bin
})()

let proj: string
let code: string
let home: string
let userHome: string

// T-1632: `track merge --test` runs a nested vitest, which makes `<nanoid>/ssr` under its
// os.tmpdir() and leaves it when its close is cut short; this dir is removed with the file.
const childTmp = tmpDir('prdt-track-child-')

function env(): NodeJS.ProcessEnv {
  return { ...process.env, TMPDIR: childTmp, HOME: userHome, PATH: `${BIN}:${process.env.PATH}`, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC', SHIM_LOG: path.join(userHome, 'vitest-shim.log') }
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...env(), GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function commit(cwd: string, file: string, body: string, msg: string) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
  fs.writeFileSync(path.join(cwd, file), body)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', msg)
}

function cli(...args: string[]): { out: string; err: string; status: number } {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: proj, encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') })
  return { out: r.stdout, err: r.stderr, status: r.status ?? 1 }
}

function setConfig(extra: Record<string, unknown>) {
  const p = path.join(proj, '.prdt', 'config.json')
  const cur = JSON.parse(fs.readFileSync(p, 'utf8'))
  fs.writeFileSync(p, JSON.stringify({ ...cur, ...extra }))
}

/** T-778: a real (bare, `core.worktree`-anchored) `.prdt/meta.git`, exactly the
 * shape `prdt init` leaves behind — `makeProject` itself stays meta-git-free
 * (most tests don't need one), so this is opt-in per test. */
function metaGit(root: string, ...args: string[]): string {
  const gd = path.join(root, '.prdt', 'meta.git')
  const r = spawnSync('git', ['--git-dir', gd, '--work-tree', root, ...args],
    { cwd: root, encoding: 'utf8', env: { ...env(), GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) throw new Error(`meta git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function initMetaGit(root: string) {
  const gd = path.join(root, '.prdt', 'meta.git')
  fs.mkdirSync(gd, { recursive: true })
  const r = spawnSync('git', ['init', '-q', '--bare', gd], { cwd: root, encoding: 'utf8', env: env() })
  if (r.status !== 0) throw new Error(`meta git init: ${r.stderr}`)
  metaGit(root, 'config', 'user.name', 'T')
  metaGit(root, 'config', 'user.email', 't@example.com')
  metaGit(root, 'config', 'commit.gpgsign', 'false')
  metaGit(root, 'config', 'core.worktree', root)
  fs.writeFileSync(path.join(root, 'meta-placeholder.txt'), 'x\n')
  metaGit(root, 'add', 'meta-placeholder.txt')
  metaGit(root, 'commit', '-q', '-m', 'chore: init meta')
}

/** A split project: meta root is NOT a git work tree; the code repo is `code/` on `dev`.
 * `root` given (a template build): proj · home · user sit under it as siblings. */
function makeProject(split = true, root?: string) {
  if (root) {
    proj = path.join(root, 'proj'); home = path.join(root, 'home'); userHome = path.join(root, 'user')
    for (const d of [proj, home, userHome]) fs.mkdirSync(d, { recursive: true })
  } else {
    proj = tmp('prdt-t775-proj-')
    home = tmp('prdt-t775-home-')
    userHome = tmp('prdt-t775-user-')
  }
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.11', current_task: null }))
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify(split ? { slug: 'x', code: { dir: 'code' } } : { slug: 'x' }))
  code = split ? path.join(proj, 'code') : proj
  fs.mkdirSync(code, { recursive: true })
  git(code, 'init', '-q', '-b', 'main')
  git(code, 'config', 'user.name', 'T'); git(code, 'config', 'user.email', 't@example.com'); git(code, 'config', 'commit.gpgsign', 'false')
  commit(code, '.gitignore', 'node_modules/\n' + (split ? '' : '.prdt/\n'), 'chore: init')
  commit(code, 'a.txt', 'one\ntwo\nthree\n', 'feat: a')
  git(code, 'checkout', '-q', '-b', 'dev')
  setConfig({ track: { setup: 'mkdir -p node_modules && touch node_modules/.setup-ran', test: 'test -f a.txt' } })
}

const wt = (t = 'T-1') => path.join(proj, 'tracks', t)

// T-1584: each describe's setup (makeProject + its own extra steps, e.g. `track open`) is built
// ONCE per file into a template and cloned per test (cloneTree repoints absolute paths). The
// track record dir is keyed by the sha256 of the code repo's git dir path, so a clone renames it
// to its own key. `track open` stays fresh where it is the subject (describe 'prdt track open').
let sandbox: string | null = null
const sandboxes: string[] = []   // every clone of the running test (a nested describe's beforeEach clones a second one)
const templates: Array<{ dispose(): void }> = []
function projectTemplate(name: string, extra: (root: string) => void = () => {}): () => void {
  const t = fileTemplate(`prdt-t775-${name}-`, (r) => { const root = fs.realpathSync(r); makeProject(true, root); extra(root) })
  templates.push(t)
  return () => {
    sandbox = fs.realpathSync(t.clone())
    sandboxes.push(sandbox)
    proj = path.join(sandbox, 'proj'); home = path.join(sandbox, 'home'); userHome = path.join(sandbox, 'user')
    code = path.join(proj, 'code')
    const records = path.join(home, 'run', 'tracks')
    if (fs.existsSync(records)) {
      const keys = fs.readdirSync(records)
      if (keys.length !== 1) throw new Error(`template track records: expected one repo key, got ${keys.length}`)
      const key = crypto.createHash('sha256').update(fs.realpathSync(path.join(code, '.git'))).digest('hex').slice(0, 16)
      if (keys[0] !== key) fs.renameSync(path.join(records, keys[0]), path.join(records, key))
    }
  }
}
afterEach(() => { for (const d of sandboxes.splice(0)) fs.rmSync(d, { recursive: true, force: true }); sandbox = null })
afterAll(() => { for (const t of templates) t.dispose() })

describe('prdt track open', () => {
  const fresh = projectTemplate('open')
  beforeEach(() => fresh())

  test('cuts <meta root>/tracks/<T> on track/<T> from dev, runs the setup step — with a meta root that is not a git work tree', () => {
    expect(spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: proj, env: env() }).status).not.toBe(0)
    const r = cli('track', 'open', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain(`track T-1 open: ${wt()}`)
    expect(r.out).toContain(`[ctx].worktree\` = ${wt()}`)
    expect(git(wt(), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('track/T-1')
    expect(git(wt(), 'rev-parse', 'HEAD')).toBe(git(code, 'rev-parse', 'dev'))
    expect(fs.existsSync(path.join(wt(), 'node_modules', '.setup-ran'))).toBe(true)
  })

  test('--base main cuts from main', () => {
    commit(code, 'b.txt', 'dev only\n', 'feat: b')
    expect(cli('track', 'open', 'T-1', '--base', 'main').status).toBe(0)
    expect(git(wt(), 'rev-parse', 'HEAD')).toBe(git(code, 'rev-parse', 'main'))
  })

  test('a second open of the same ticket, a malformed id, and a failing setup step are refused', () => {
    expect(cli('track', 'open', 'T-1').status).toBe(0)
    const again = cli('track', 'open', 'T-1')
    expect(again.status).toBe(1)
    expect(again.err).toContain('already exists')
    expect(cli('track', 'open', 'bogus').status).toBe(2)
    setConfig({ track: { setup: 'exit 3' } })
    const bad = cli('track', 'open', 'T-2')
    expect(bad.status).toBe(1)
    expect(bad.err).toContain('the setup step failed')
  })

  test('no setup configured and no lockfile: the setup step is reported as none', () => {
    setConfig({ track: {} })
    const r = cli('track', 'open', 'T-1')
    expect(r.status).toBe(0)
    expect(r.out).toContain('setup: none')
  })

  test('legacy layout (code root == meta root): tracks/ is kept out of git status', () => {
    makeProject(false)
    expect(cli('track', 'open', 'T-1').status).toBe(0)
    expect(git(code, 'status', '--porcelain')).toBe('')
  })

  test('a pnpm lockfile installs with --frozen-lockfile (no track.setup override)', () => {
    commit(code, 'pnpm-lock.yaml', 'lockfileVersion: 9\n', 'chore: lock')
    setConfig({ track: { test: 'test -f a.txt' } })
    const r = cli('track', 'open', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('setup: pnpm install --frozen-lockfile')
  })

  // T-778: split project — meta root is `proj`, code root is `proj/code`, both
  // are their own git work tree (`.prdt/meta.git` for meta) — `tracks/` sits
  // under `proj` and must stay out of the META repo's own `git status` too,
  // not just the code repo's (the T-775 grill: it didn't, before this fix).
  test('split layout: tracks/ is kept out of the META repo\'s git status', () => {
    initMetaGit(proj)
    expect(cli('track', 'open', 'T-1').status).toBe(0)
    expect(metaGit(proj, 'status', '--porcelain')).not.toContain('tracks')
  })

  test('T-911: a symlinked .prdt/meta.git is not written through — nothing lands outside the project, one line says why', () => {
    const scratch = tmp('prdt-t911-scratch-')
    fs.mkdirSync(path.join(scratch, 'info'), { recursive: true })
    fs.symlinkSync(scratch, path.join(proj, '.prdt', 'meta.git'))
    const r = cli('track', 'open', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(fs.existsSync(path.join(scratch, 'info', 'exclude'))).toBe(false)
    expect(r.err).toContain('meta exclude skipped')
    expect(r.err).toContain('symbolic link')
  })

  test('legacy layout: tracks/ is kept out of the META repo\'s git status too', () => {
    makeProject(false)
    initMetaGit(proj)
    expect(cli('track', 'open', 'T-1').status).toBe(0)
    expect(metaGit(proj, 'status', '--porcelain')).not.toContain('tracks')
    expect(git(code, 'status', '--porcelain')).not.toContain('tracks')
  })
})

describe('prdt track review', () => {
  const opened = projectTemplate('review', () => { cli('track', 'open', 'T-1') })
  beforeEach(() => opened())

  test('shows the diff (committed + uncommitted), a clean merge preview, and the out-of-scope files', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    fs.writeFileSync(path.join(wt(), 'd.txt'), 'wip\n')
    fs.writeFileSync(path.join(proj, '.prdt', 'schedule.jsonl'),
      JSON.stringify({ kind: 'dispatch', ticket: 'T-1', persona: 'developer', dispatch_id: 'd-1', tool_use_id: 'tu1', files: ['c.txt'], ts: '2026-09-28T00:00:00Z' }) + '\n'
      + JSON.stringify({ kind: 'stop', tool_use_id: 'tu1', outcome: 'returned' }) + '\n')
    const r = cli('track', 'review', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('1 commit(s) ahead')
    expect(r.out).toContain('A  c.txt')
    expect(r.out).toContain('?? d.txt  (uncommitted)')
    expect(r.out).toContain("outside the dispatch record's change_meta.files: d.txt")
    expect(r.out).toContain('(git merge-tree, committed work only): clean')
    expect(r.out).toContain('1 uncommitted file(s) are not in this preview')
    expect(r.out).toContain('developer d-1 → returned')
    expect(r.out).toContain('no qa dispatch recorded')
    expect(r.out).toContain('+new')
    expect(r.out).toContain('untracked: d.txt')
  })

  test('a conflicting dev change: the preview names the file and the overlap shows dev\'s hunk', () => {
    commit(wt(), 'a.txt', 'one\nTRACK\nthree\n', 'feat: track edit')
    commit(code, 'a.txt', 'one\nDEV\nthree\n', 'feat: dev edit')
    const r = cli('track', 'review', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('CONFLICT in a.txt')
    expect(r.out).toContain('this track also changed: a.txt')
    expect(r.out).toContain('+DEV')
  })

  test('a discipline file in the diff flags the DoD extra step', () => {
    commit(wt(), 'packages/core/discipline/contracts.md', 'x\n', 'docs: d')
    expect(cli('track', 'review', 'T-1').out).toContain('packages/core/discipline/contracts.md; the DoD annex')
  })

  test('an unopened track is refused', () => {
    const r = cli('track', 'review', 'T-9')
    expect(r.status).toBe(1)
    expect(r.err).toContain('prdt track open T-9')
  })
})

describe('prdt track merge', () => {
  let remote: string
  const landSetup = (root: string) => {
    remote = path.join(root, 'remote')
    fs.mkdirSync(remote)
    git(remote, 'init', '-q', '--bare')
    git(code, 'remote', 'add', 'origin', remote)
    cli('track', 'open', 'T-1')
  }
  const landed = projectTemplate('land', landSetup)
  beforeEach(() => { landed(); remote = path.join(sandbox!, 'remote') })

  const remoteRefs = () => spawnSync('git', ['for-each-ref'], { cwd: remote, encoding: 'utf8' }).stdout

  test('green: dev (checked out in code/) takes dev\'s new commit + the track, worktree and branch are gone, nothing pushed', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
    commit(code, 'b.txt', 'dev moved\n', 'feat: b')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('merged dev')
    expect(r.out).toContain('dev fast-forwarded')
    expect(r.out).toContain('nothing pushed')
    expect(fs.readFileSync(path.join(code, 'c.txt'), 'utf8')).toBe('new\n')
    expect(fs.readFileSync(path.join(code, 'b.txt'), 'utf8')).toBe('dev moved\n')
    expect(fs.existsSync(wt())).toBe(false)
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-1'], { cwd: code }).status).not.toBe(0)
    expect(remoteRefs()).toBe('')
    // T-1596: the merge row — the merged change's function names per file, read by `prdt schedule`'s tidy-first
    const rows = fs.readFileSync(path.join(proj, '.prdt', 'schedule.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    const m = rows.filter((x: any) => x.kind === 'merge')
    expect(m.map((x: any) => [x.ticket, x.base, x.new === git(code, 'rev-parse', 'dev'), x.funcs])).toEqual([
      ['T-1', 'dev', true, { 'c.txt': [''] }]])
  })

  test('green with dev not checked out anywhere: the ref is fast-forwarded in place', () => {
    git(code, 'checkout', '-q', 'main')
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const tip = git(wt(), 'rev-parse', 'HEAD')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(git(code, 'rev-parse', 'dev')).toBe(tip)
    expect(git(code, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
  })

  // T-1092: a land whose setup step failed left the merge on the track branch and
  // a half-removed node_modules; the second land skipped merge + setup and ran the
  // tests on that tree. It must stop and name the setup command and worktree.
  describe('T-1092: a failed setup step blocks the next land', () => {
    const ran = () => path.join(proj, 'tests-ran')
    const lockChange = () => {
      commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
      commit(code, 'pnpm-lock.yaml', 'lockfileVersion: 9\n', 'chore: lock')
      setConfig({ track: { setup: 'exit 3', test: `touch ${ran()} && test -f a.txt` } })
    }

    test('first land names what stays and the recovery; the second land refuses before the tests; --setup-done lands', () => {
      lockChange()
      const first = cli('track', 'merge', 'T-1')
      expect(first.status).toBe(1)
      expect(first.err).toContain('the setup step failed')
      expect(first.err).toContain('track/T-1 keeps the merge')
      expect(first.err).toContain(`${path.join(wt(), 'node_modules')} may be emptied`)
      expect(first.err).toContain(`\`cd ${wt()} && exit 3\`, then \`prdt track merge T-1 --setup-done\``)
      expect(fs.existsSync(ran())).toBe(false)

      const second = cli('track', 'merge', 'T-1')
      expect(second.status).toBe(1)
      expect(second.err).toContain(`${path.join(wt(), 'node_modules')} may be emptied`)
      expect(second.err).toContain(`\`cd ${wt()} && exit 3\`, then \`prdt track merge T-1 --setup-done\``)
      expect(second.out + second.err).not.toContain('tests on the merged tree')
      expect(fs.existsSync(ran())).toBe(false)
      expect(fs.existsSync(wt())).toBe(true)

      setConfig({ track: { setup: 'true', test: `touch ${ran()} && test -f a.txt` } })
      const third = cli('track', 'merge', 'T-1', '--setup-done')
      expect(third.status, third.err).toBe(0)
      expect(fs.existsSync(ran())).toBe(true)
      expect(fs.existsSync(wt())).toBe(false)
    })

    // T-1355 (external report): the lockfile changed on dev, the install could not
    // reach a registry and emptied node_modules; the second land then ran the tests
    // and died on `vitest: not found`. The second land must stop before the tests,
    // dev untouched, and the named recovery (with --base when the land used one) lands.
    test('T-1355: an install that empties node_modules and fails — second land stops before vitest; the named recovery lands', () => {
      commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
      const bin = path.join(wt(), 'node_modules', '.bin')
      fs.mkdirSync(bin, { recursive: true })
      fs.writeFileSync(path.join(bin, 'vitest'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      commit(code, 'pnpm-lock.yaml', 'lockfileVersion: 9\n', 'chore: lock')
      const install = 'rm -rf node_modules && echo ERR_PNPM_META_FETCH_FAIL >&2 && exit 1'
      setConfig({ track: { setup: install, test: `node_modules/.bin/vitest run && touch ${ran()}` } })
      const devBefore = git(code, 'rev-parse', 'dev')

      const first = cli('track', 'merge', 'T-1', '--base', 'dev')
      expect(first.status).toBe(1)
      expect(fs.existsSync(path.join(wt(), 'node_modules'))).toBe(false)
      expect(first.err).toContain(`then \`prdt track merge T-1 --base dev --setup-done\``)
      expect(git(code, 'rev-parse', 'dev')).toBe(devBefore)

      const second = cli('track', 'merge', 'T-1', '--base', 'dev')
      expect(second.status).toBe(1)
      expect(second.out + second.err).not.toContain('not found')
      expect(second.out + second.err).not.toContain('tests on the merged tree')
      expect(second.err).toContain(`\`cd ${wt()} && ${install}\``)
      expect(git(code, 'rev-parse', 'dev')).toBe(devBefore)

      fs.mkdirSync(bin, { recursive: true })
      fs.writeFileSync(path.join(bin, 'vitest'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      const third = cli('track', 'merge', 'T-1', '--base', 'dev', '--setup-done')
      expect(third.status, third.err).toBe(0)
      expect(fs.existsSync(ran())).toBe(true)
    })

    test('setup succeeds on a changed lockfile: land is unchanged and leaves no marker', () => {
      commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
      commit(code, 'pnpm-lock.yaml', 'lockfileVersion: 9\n', 'chore: lock')
      setConfig({ track: { setup: 'true', test: 'test -f a.txt' } })
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('merged T-1')
    })
  })

  // T-778 (T-775 grill): `--base main` — dev stays checked out in code/, so the
  // old `git branch -d` (which always checks the CURRENT checkout's HEAD, not
  // the land target) refused to delete track/T-2 forever, since track/T-2 was
  // never merged into dev. Land must check against `main` — the actual target
  // — instead.
  //
  // T-784: a main land now also takes the explicit `--base main` PO flag AT
  // LAND TIME (not just at open) — see the F1 test below for why.
  test('--base main at both open and land: main is fast-forwarded and the branch is deleted, dev checkout untouched', () => {
    cli('track', 'open', 'T-2', '--base', 'main')
    commit(wt('T-2'), 'm.txt', 'main only\n', 'feat: m')
    const r = cli('track', 'merge', 'T-2', '--base', 'main')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('main fast-forwarded')
    expect(r.out).toContain('branch track/T-2 deleted')
    expect(git(code, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('dev')    // main ref moved without touching the dev checkout
    expect(git(code, 'show', 'main:m.txt')).toBe('main only')
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-2'], { cwd: code }).status).not.toBe(0)
  })

  // T-784 (F1, security pass, sandbox repro): the land target used to come
  // from `branch.<branch>.prdtbase`, a git config value written by `open`
  // into the CODE REPO'S SHARED config — a value any git command the worker
  // runs inside the track worktree can rewrite. A worker sets it to `main`;
  // a plain `prdt track merge` (no PO flag) must still land `dev` and leave
  // `main` untouched — the land target is only ever an explicit `--base` on
  // THIS invocation, never that config.
  test('F1: a worker-set prdtbase=main does not redirect a plain land — dev lands, main is untouched', () => {
    const mainBefore = git(code, 'rev-parse', 'main')
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    git(wt(), 'config', 'branch.track/T-1.prdtbase', 'main')   // the worker's attack
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('dev fast-forwarded')
    expect(r.out).not.toContain('main fast-forwarded')
    expect(fs.readFileSync(path.join(code, 'c.txt'), 'utf8')).toBe('new\n')
    expect(git(code, 'rev-parse', 'main')).toBe(mainBefore)
  })

  // T-833 (decision T-828 「D」): `open --base main` records the track's origin
  // in a PO-side record under $PRDT_HOME/run/tracks/ — outside the code repo,
  // outside its git config, outside the worktree. A bare land of such a track
  // is REFUSED (nothing merged, nothing moved) and names both flags; main
  // still moves only on an explicit `--base main` at land time (T-784).
  describe('T-833: a track cut from main refuses a bare land', () => {
    const recordDir = () => path.join(home, 'run', 'tracks')
    const recordFiles = (): string[] => {
      if (!fs.existsSync(recordDir())) return []
      return fs.readdirSync(recordDir()).flatMap(k => fs.readdirSync(path.join(recordDir(), k)).map(f => path.join(recordDir(), k, f)))
    }
    const recordOf = (t: string) => recordFiles().find(f => path.basename(f) === `${t}.json`)
    const refs = () => ({ dev: git(code, 'rev-parse', 'dev'), main: git(code, 'rev-parse', 'main') })
    const expectRefusal = (r: { out: string; err: string; status: number }) => {
      expect(r.status).not.toBe(0)
      expect(r.err).toContain('--base main')
      expect(r.err).toContain('--base dev')
      expect(r.out).not.toContain('fast-forwarded')
      expect(r.out).not.toContain('merged ')
    }

    // its own template (land setup + the main-based T-2); the parent's clone is discarded
    const fromMain = projectTemplate('land-main', (root) => {
      landSetup(root)
      const o = cli('track', 'open', 'T-2', '--base', 'main')
      expect(o.status, o.err).toBe(0)
      commit(wt('T-2'), 'm.txt', 'main only\n', 'feat: m')
    })
    beforeEach(() => {
      fs.rmSync(sandbox!, { recursive: true, force: true })
      fromMain(); remote = path.join(sandbox!, 'remote')
    })

    test('open --base main writes the record outside the code repo and its git config; open without it records dev', () => {
      const rec = recordOf('T-2')
      expect(rec).toBeDefined()
      expect(rec!.startsWith(home + path.sep)).toBe(true)
      expect(rec!.startsWith(proj + path.sep)).toBe(false)
      expect(JSON.parse(fs.readFileSync(rec!, 'utf8'))).toMatchObject({ ticket: 'T-2', branch: 'track/T-2', base: 'main' })
      expect(JSON.parse(fs.readFileSync(recordOf('T-1')!, 'utf8'))).toMatchObject({ ticket: 'T-1', base: 'dev' })
    })

    test('bare land: exits non-zero, merges nothing, names --base main and --base dev; the track stays open', () => {
      const before = refs()
      const tip = git(wt('T-2'), 'rev-parse', 'HEAD')
      const r = cli('track', 'merge', 'T-2')
      expectRefusal(r)
      expect(r.err).toContain('cut from main')
      expect(refs()).toEqual(before)
      expect(git(wt('T-2'), 'rev-parse', 'HEAD')).toBe(tip)          // no merge commit on the track either
      expect(fs.existsSync(wt('T-2'))).toBe(true)
      expect(recordOf('T-2')).toBeDefined()
    })

    test('--base main lands to main (dev untouched) and removes the record', () => {
      const before = refs()
      const r = cli('track', 'merge', 'T-2', '--base', 'main')
      expect(r.status, r.err).toBe(0)
      expect(git(code, 'show', 'main:m.txt')).toBe('main only')
      expect(git(code, 'rev-parse', 'dev')).toBe(before.dev)
      expect(recordOf('T-2')).toBeUndefined()
    })

    // T-850: the record goes only after the worktree is gone — a worktree that
    // cannot be removed keeps it, so a later bare land is still refused.
    test('--base main with a worktree that cannot be removed keeps the record; a bare land is still refused', () => {
      git(code, 'worktree', 'lock', wt('T-2'))
      try {
        const r = cli('track', 'merge', 'T-2', '--base', 'main')
        expect(r.out).toContain('main fast-forwarded')
        expect(r.out).toContain('worktree remove failed')
        expect(recordOf('T-2')).toBeDefined()
        const again = cli('track', 'merge', 'T-2')
        expectRefusal(again)
        expect(again.err).toContain('cut from main')
      } finally {
        git(code, 'worktree', 'unlock', wt('T-2'))
      }
    })

    test('--base dev lands to dev (main untouched)', () => {
      const before = refs()
      const r = cli('track', 'merge', 'T-2', '--base', 'dev')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('dev fast-forwarded')
      expect(git(code, 'show', 'dev:m.txt')).toBe('main only')
      expect(git(code, 'rev-parse', 'main')).toBe(before.main)
      expect(recordOf('T-2')).toBeUndefined()
    })

    test('F1 against the record: a worker-set prdtbase=dev/main in git config + a commit changes nothing — the record still governs, main untouched', () => {
      const before = refs()
      git(wt('T-2'), 'config', 'branch.track/T-2.prdtbase', 'dev')    // try to talk the tool out of the refusal
      commit(wt('T-2'), 'n.txt', 'x\n', 'feat: n')
      expectRefusal(cli('track', 'merge', 'T-2'))
      git(wt('T-2'), 'config', 'branch.track/T-2.prdtbase', 'main')   // and the T-784 F1 attack on a dev track
      git(wt(), 'config', 'branch.track/T-1.prdtbase', 'main')
      commit(wt(), 'c.txt', 'new\n', 'feat: c')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('dev fast-forwarded')
      expect(git(code, 'rev-parse', 'main')).toBe(before.main)
      expectRefusal(cli('track', 'merge', 'T-2'))
      expect(git(code, 'rev-parse', 'main')).toBe(before.main)
    })

    test('a corrupt or unreadable record fails closed: a bare land is refused, an explicit --base still works', () => {
      const rec = recordOf('T-2')!
      for (const body of ['{not json', '{"ticket":"T-2","branch":"track/T-2","base":"staging"}', '[]',
                          '{"ticket":"T-9","branch":"track/T-9","base":"dev"}']) {
        fs.writeFileSync(rec, body)
        const before = refs()
        const r = cli('track', 'merge', 'T-2')
        expectRefusal(r)
        expect(refs()).toEqual(before)
      }
      fs.rmSync(rec)
      fs.symlinkSync(path.join(proj, 'nowhere.json'), rec)             // a symlinked record is not trusted either
      fs.writeFileSync(path.join(proj, 'nowhere.json'), JSON.stringify({ ticket: 'T-2', branch: 'track/T-2', base: 'dev' }))
      expectRefusal(cli('track', 'merge', 'T-2'))
      const r = cli('track', 'merge', 'T-2', '--base', 'main')
      expect(r.status, r.err).toBe(0)
      expect(git(code, 'show', 'main:m.txt')).toBe('main only')
    })

    // T-834 (T-833 QA forgery #3): json.loads keeps the LAST of a repeated key,
    // so `…"base":"main",…,"base":"dev"}` used to read as dev and land there.
    test('T-834: a record with a key given twice is untrusted — a bare land is refused, nothing merges', () => {
      const rec = recordOf('T-2')!
      const before = refs()
      fs.writeFileSync(rec, '{"schema":1,"ticket":"T-2","branch":"track/T-2","base":"main","base":"dev"}\n')
      const r = cli('track', 'merge', 'T-2')
      expectRefusal(r)
      expect(r.err).toContain('unreadable or does not match')
      expect(refs()).toEqual(before)
      fs.writeFileSync(rec, '{"schema":1,"ticket":"T-2","ticket":"T-2","branch":"track/T-2","base":"main"}\n')
      expectRefusal(cli('track', 'merge', 'T-2'))
      expect(refs()).toEqual(before)
    })

    test('T-834: review compares against the record\'s base, not a worker-rewritten prdtbase git config', () => {
      git(wt('T-2'), 'config', 'branch.track/T-2.prdtbase', 'dev')     // worker rewrites git config
      git(wt(), 'config', 'branch.track/T-1.prdtbase', 'main')
      const r2 = cli('track', 'review', 'T-2')
      expect(r2.status, r2.err).toBe(0)
      expect(r2.out).toContain('track/T-2 vs main')
      const r1 = cli('track', 'review', 'T-1')
      expect(r1.status, r1.err).toBe(0)
      expect(r1.out).toContain('track/T-1 vs dev')
      // no record (a track opened before T-833): git config is all there is, as before
      fs.rmSync(recordOf('T-1')!)
      expect(cli('track', 'review', 'T-1').out).toContain('track/T-1 vs main')
      // an untrusted record: config, with a warning that a bare land refuses
      fs.writeFileSync(recordOf('T-2')!, '{not json')
      const bad = cli('track', 'review', 'T-2')
      expect(bad.status, bad.err).toBe(0)
      expect(bad.out).toContain('track/T-2 vs dev')
      expect(bad.err).toContain('a bare merge will refuse')
    })

    test('a worker rewriting the record to dev cannot move main; deleting it falls back to the pre-T-833 dev default — main still untouched', () => {
      const before = refs()
      fs.writeFileSync(recordOf('T-2')!, JSON.stringify({ ticket: 'T-2', branch: 'track/T-2', base: 'dev' }))
      commit(wt(), 'c.txt', 'new\n', 'feat: c')
      fs.writeFileSync(recordOf('T-1')!, JSON.stringify({ ticket: 'T-1', branch: 'track/T-1', base: 'main' }))
      expectRefusal(cli('track', 'merge', 'T-1'))                        // forging main only ever refuses
      expect(refs()).toEqual(before)
      fs.rmSync(recordOf('T-2')!)
      const r = cli('track', 'merge', 'T-2')                            // no record = the pre-change behaviour: dev
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('dev fast-forwarded')
      expect(git(code, 'rev-parse', 'main')).toBe(before.main)
    })

    test('--base given twice is refused before anything runs, whichever order', () => {
      const before = refs()
      for (const pair of [['main', 'dev'], ['dev', 'main'], ['main', 'main']]) {
        const r = cli('track', 'merge', 'T-2', '--base', pair[0], '--base', pair[1])
        expect(r.status).toBe(2)
        expect(r.err).toContain('--base given more than once')
        expect(refs()).toEqual(before)
      }
      expect(cli('track', 'open', 'T-3', '--base', 'dev', '--base', 'main').status).toBe(2)
      expect(fs.existsSync(wt('T-3'))).toBe(false)
      expect(recordOf('T-3')).toBeUndefined()
    })

    test('unusual track names are refused and write no record', () => {
      for (const t of ['T-2\n', 'T-2/../T-1', '../T-2', 'T-2.json', 'T-2 ', 't-2', 'T-']) {
        const r = cli('track', 'open', t, '--base', 'main')
        expect(r.status).toBe(2)
        expect(r.err).toContain('T-NNN')
        expect(cli('track', 'merge', t).status).toBe(2)
      }
      expect(recordFiles().map(f => path.basename(f)).sort()).toEqual(['T-1.json', 'T-2.json'])
    })

    test('drop removes the record', () => {
      expect(cli('track', 'drop', 'T-2', '--force').status).toBe(0)
      expect(recordOf('T-2')).toBeUndefined()
      expect(cli('track', 'drop', 'T-1').status).toBe(0)
      expect(recordOf('T-1')).toBeUndefined()
    })

    test('a track opened before T-833 (no record) lands to dev without a flag, as before', () => {
      fs.rmSync(recordOf('T-1')!)
      commit(wt(), 'c.txt', 'new\n', 'feat: c')
      const mainBefore = git(code, 'rev-parse', 'main')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('dev fast-forwarded')
      expect(git(code, 'rev-parse', 'main')).toBe(mainBefore)
    })
  })

  // T-778 (T-775 grill): a test command that leaves a stray file behind must
  // fail the land (rc != 0), not print "landed" — dev stays put and the track
  // keeps the merge so the worker can clean it up and land again.
  test('tests that leave an untracked file behind report failure instead of landing', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const before = git(code, 'rev-parse', 'dev')
    const r = cli('track', 'merge', 'T-1', '--test', 'echo leftover > stray.txt')
    expect(r.status).toBe(1)
    expect(r.err).toContain('tests left the merged tree dirty')
    expect(r.err).toContain('stray.txt')
    expect(r.out).not.toMatch(/^merged T-1:/m)
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    expect(fs.existsSync(wt())).toBe(true)
  })

  test('red tests on the merged tree: dev is unchanged and the track stays', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const before = git(code, 'rev-parse', 'dev')
    const r = cli('track', 'merge', 'T-1', '--test', 'exit 1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('tests failed on the merged tree: dev is unchanged')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    expect(fs.existsSync(wt())).toBe(true)
  })

  // T-1577: an explicit --test command is never retried, even when its output reads as timeout-only
  test('an explicit --test whose output reads as timeout deaths only still fails, no retry', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const before = git(code, 'rev-parse', 'dev')
    const text = [
      ' Test Files  1 failed | 1 passed (2)',
      '      Tests  1 failed | 1 passed (2)',
      '[timeouts] timeout deaths 1 (subprocess 0 · test 1 · hook 0) · assertion failures 0',
      '[timeouts]   c.txt > x — test',
      '[timeouts] exit 1 is timeout deaths only — 1 in 1 file(s); nothing else set the exit code',
    ].join('\n')
    const r = cli('track', 'merge', 'T-1', '--test', `printf '%s\\n' '${text.replace(/\n/g, "' '")}'; exit 1`)
    expect(r.status).toBe(1)
    expect(r.err).toContain('tests failed on the merged tree: dev is unchanged')
    expect(`${r.out}${r.err}`).not.toMatch(/retry rule|re-running/)
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
  })

  // T-813: `--test '<cmd> | tail'` used to end with tail's exit code, so a
  // failing test landed as a pass — the command now runs under pipefail.
  test('a failing test piped into tail still fails the land; a passing piped one lands', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const before = git(code, 'rev-parse', 'dev')
    const red = cli('track', 'merge', 'T-1', '--test', 'sh -c "echo boom; exit 3" | tail -n 5')
    expect(red.status).toBe(1)
    expect(red.err).toContain('tests failed on the merged tree: dev is unchanged')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    expect(fs.existsSync(wt())).toBe(true)
    const green = cli('track', 'merge', 'T-1', '--test', 'test -f c.txt && echo ok | tail -n 1')
    expect(green.status).toBe(0)
    expect(git(code, 'rev-parse', 'dev')).not.toBe(before)
  })

  // T-835 (T-822 「C」): exit 141 = a later pipeline stage closed the pipe. Still a
  // failed land, with one extra line saying why; other failures stay unchanged.
  test('exit 141 (`| head` cut the run short) fails the land with an extra line; other failures get none; a short pipe lands', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const before = git(code, 'rev-parse', 'dev')
    const cut = cli('track', 'merge', 'T-1', '--test', 'seq 1 200000 | head -n 1')
    expect(cut.status).toBe(1)
    expect(cut.err).toContain('tests failed on the merged tree: dev is unchanged')
    expect(cut.err).toContain('exit 141')
    expect(cut.err).toContain('| head')
    expect(cut.err).toContain('result is unknown')
    expect(cut.err).toContain('write the output to a file')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    const plain = cli('track', 'merge', 'T-1', '--test', 'false | tail -n 1')
    expect(plain.status).toBe(1)
    expect(plain.err).toContain('tests failed on the merged tree: dev is unchanged')
    expect(plain.err).not.toContain('exit 141')
    expect(plain.err).not.toContain('result is unknown')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    expect(cli('track', 'merge', 'T-1', '--test', 'seq 1 3 | head -n 5').status).toBe(0)
    expect(git(code, 'rev-parse', 'dev')).not.toBe(before)
  })

  test('the tests run on the MERGED tree (dev\'s change is visible to them)', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    commit(code, 'b.txt', 'dev moved\n', 'feat: b')
    expect(cli('track', 'merge', 'T-1', '--test', 'test -f b.txt && test -f c.txt').status).toBe(0)
  })

  test('a merge conflict stops before dev moves and names the file', () => {
    commit(wt(), 'a.txt', 'one\nTRACK\nthree\n', 'feat: track edit')
    commit(code, 'a.txt', 'one\nDEV\nthree\n', 'feat: dev edit')
    const before = git(code, 'rev-parse', 'dev')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('conflicts in: a.txt')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
    expect(git(wt(), 'status', '--porcelain')).toBe('')
  })

  test('an unclean worktree, a missing test command and a held land lock are refused', () => {
    fs.writeFileSync(path.join(wt(), 'wip.txt'), 'x\n')
    expect(cli('track', 'merge', 'T-1').err).toContain('has uncommitted changes')
    fs.rmSync(path.join(wt(), 'wip.txt'))
    setConfig({ track: {} })
    expect(cli('track', 'merge', 'T-1').err).toContain('no test command')
    const lock = path.join(code, '.git', 'prdt-track-land.lock')
    fs.writeFileSync(lock, `${process.pid}\n`)
    const r = cli('track', 'merge', 'T-1', '--test', 'true')
    expect(r.status).toBe(1)
    expect(r.err).toContain('another `prdt track merge` is running')
    fs.writeFileSync(lock, '999999\n')   // a dead owner: taken over
    expect(cli('track', 'merge', 'T-1', '--test', 'true').status).toBe(0)
    expect(fs.existsSync(lock)).toBe(false)
  })
})

// T-1264: the user named the command `merge` (「merge전 테스트화 함께 진행하는거잖아」).
// `land` was an alias with identical behavior through v1.16; T-1691 removes it in
// v1.17 — a `land` is refused in one line naming `prdt track merge`.
describe('T-1264: prdt track merge (land removed in v1.17)', () => {
  const opened = projectTemplate('merge', () => { cli('track', 'open', 'T-1') })
  beforeEach(() => opened())

  test('`prdt track merge`: tests on the merged tree, dev fast-forwards, branch and worktree gone, says merged', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
    commit(code, 'b.txt', 'dev moved\n', 'feat: b')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('dev fast-forwarded')
    expect(r.out).toMatch(/^merged T-1: .*nothing pushed$/m)
    expect(r.out).not.toContain('landed')
    expect(fs.readFileSync(path.join(code, 'c.txt'), 'utf8')).toBe('new\n')
    expect(fs.existsSync(wt())).toBe(false)
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-1'], { cwd: code }).status).not.toBe(0)
  })

  // T-1691: `land` is gone — one stderr line naming `prdt track merge`, exit 2, nothing merged.
  for (const argv of [['track', 'land', 'T-1'], ['track', 'land', 'T-1', '--base', 'dev'], ['track', '--base', 'dev', 'land', 'T-1']]) {
    test(`\`prdt ${argv.join(' ')}\` is refused in one line naming \`prdt track merge\``, () => {
      commit(wt(), 'c.txt', 'new\n', 'feat: c (T-1)')
      const r = cli(...argv)
      expect(r.status).toBe(2)
      expect(r.out).toBe('')
      const lines = r.err.trimEnd().split('\n')
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain('prdt track merge')
      expect(fs.existsSync(path.join(code, 'c.txt'))).toBe(false)
      expect(fs.existsSync(wt())).toBe(true)
    })
  }

  test('the Korean catalog refuses `land` in one line too', () => {
    const r = spawnSync('python3', [PRDT_CLI, 'track', 'land', 'T-1'], { cwd: proj, encoding: 'utf8', env: { ...env(), PRDT_LANG: 'ko' } })
    expect(r.status).toBe(2)
    const lines = r.stderr.trimEnd().split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('prdt track merge')
  })

  test('merge refusals name `merge`: a held lock and a dirty worktree', () => {
    fs.writeFileSync(path.join(wt(), 'wip.txt'), 'x\n')
    const dirty = cli('track', 'merge', 'T-1')
    expect(dirty.status).toBe(1)
    expect(dirty.err).toContain('then merge')
    fs.rmSync(path.join(wt(), 'wip.txt'))
    const lock = path.join(code, '.git', 'prdt-track-land.lock')
    fs.writeFileSync(lock, `${process.pid}\n`)
    const held = cli('track', 'merge', 'T-1', '--test', 'true')
    expect(held.status).toBe(1)
    expect(held.err).toContain('another `prdt track merge` is running')
    fs.rmSync(lock)
  })

  test('drop of unmerged commits points at `prdt track merge`', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const r = cli('track', 'drop', 'T-1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('`prdt track merge T-1`')
  })

  test('help names merge and no longer lists land', () => {
    const top = cli('--help')
    const topFlat = top.out.replace(/\s+/g, ' ')
    expect(topFlat).toContain('track (open|review|merge)')
    expect(topFlat).toContain('merge <T-NNN>')
    expect(topFlat).not.toMatch(/\bland\b/)
    const h = cli('track', '--help')
    expect(h.status).toBe(0)
    const flat = h.out.replace(/\s+/g, ' ')
    expect(flat).not.toMatch(/\bland\b/)
    expect(flat).toContain('{open,review,merge,drop}')
    expect(flat).not.toMatch(/--test TEST land:/)
    expect(flat).toContain('merge: the test command')
  })
})

// T-1268: `land` runs the RELEVANT tests by default; the whole suite only on a
// lane-closing land or `--full`; `--test` / `track.test` run as given. The vitest
// binary is a shell shim (list --changed = a grep of the importing test; run =
// appends its file arguments to $SHIM_LOG) so the orchestration is what is under test.
describe('T-1268: land runs the relevant test set by default', () => {
  const SHIM = [
    'case "$1" in',
    '  list)',
    '    base=""; while [ $# -gt 0 ]; do [ "$1" = "--changed" ] && base="$2"; shift; done',
    '    files=$(ls test/*.test.ts 2>/dev/null)',
    '    if [ -n "$base" ]; then',
    '      ch=$(git diff --name-only "$base" HEAD -- . | sed "s#^pkg/##")',
    '      sel=""; for t in $files; do for c in $ch; do',
    '        [ "$c" = "$t" ] && sel="$sel $t"',
    '        stem=$(basename "$c" .ts); case "$c" in src/*) grep -q "../src/$stem" "$t" && sel="$sel $t";; esac',
    '      done; done; files=$(echo $sel | tr " " "\\n" | sort -u)',
    '    fi',
    '    echo "banner line"; printf "["; sep=""; for t in $files; do printf "%s{\\"file\\":\\"%s/%s\\"}" "$sep" "$PWD" "$t"; sep=","; done; echo "]";;',
    '  run) shift; echo "$@" >> "$SHIM_LOG";;',
    'esac',
  ].join('\n')

  const ran = () => (fs.existsSync(path.join(userHome, 'vitest-shim.log')) ? fs.readFileSync(path.join(userHome, 'vitest-shim.log'), 'utf8') : '')

  function ticket(id: string, fm: { status?: string; deps?: string; gate?: string } = {}) {
    const dir = path.join(proj, 'docs', 'tickets', 'v1.11')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${id}.md`), ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, 'type: impl',
      `status: ${fm.status ?? 'open'}`, 'assignee: developer', ...(fm.deps ? [`deps: ${fm.deps}`] : []), 'created: 2026-10-15', '---', '',
      '## problem', '', fm.gate ? `Produces \`${fm.gate}\`.` : 'x', '', '## acceptance', '', '- x', ''].join('\n'))
  }
  function prd() {
    fs.mkdirSync(path.join(proj, 'docs', 'prd'), { recursive: true })
    fs.writeFileSync(path.join(proj, 'docs', 'prd', 'PRD.md'), ['# PRD', '', '## v1.11 — round', '', '### 합격선', '', '| 항목 | 문언 |', '|:--|:--|',
      '| **합격선** | **레인 A · `docs/artifacts/g.md` 가 있다** |', '', '#### alpha — item', '', 'a', ''].join('\n'))
  }
  const editA = () => commit(wt(), 'pkg/src/a.ts', 'export const a = 2\n', 'feat: a2 (T-1)')
  const CLI_BODY = [
    'def helper():', '    return 1', 'def other():', '    return 2',
    'def cmd_alpha(args):', '    return helper()', 'def cmd_beta(args):', '    return other()',
    'def main():', '    sub = object()',
    '    p = sub.add_parser("alpha")', '    p.set_defaults(fn=cmd_alpha)',
    '    p = sub.add_parser("beta")', '    p.set_defaults(fn=cmd_beta)', '',
  ].join('\n')

  // T-1584: the commands each wrapper test ran, as a green traced run records them (test-read map "c" + "h")
  const recordCommands = (rows: Record<string, string[]>, hash = (t: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(wt(), t))).digest('hex')) => {
    const gd = fs.realpathSync(path.resolve(code, git(code, 'rev-parse', '--git-common-dir')))
    const dir = path.join(home, 'run', 'tracks', crypto.createHash('sha256').update(gd).digest('hex').slice(0, 16))
    fs.mkdirSync(dir, { recursive: true })
    const tests = Object.fromEntries(Object.entries(rows).map(([t, c]) => [t, { f: [], d: [], t: [], c, h: hash(t) }]))
    fs.writeFileSync(path.join(dir, 'test-read-map.json'), JSON.stringify({ schema: 1, updated: 'x', tests }))
  }

  const relevant = projectTemplate('relevant', () => {
    // no `track.test`: the relevant-set default is what runs
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ slug: 'x', code: { dir: 'code' }, track: { setup: 'true' } }))
    commit(code, 'package.json', '{"scripts":{"test":"whole"}}\n', 'chore: package.json')
    commit(code, 'pnpm-lock.yaml', 'lockfileVersion: 9\n', 'chore: lock')
    commit(code, 'pkg/vitest.config.ts', 'export default {}\n', 'chore: pkg')
    commit(code, 'pkg/src/a.ts', 'export const a = 1\n', 'feat: a')
    commit(code, 'pkg/src/b.ts', 'export const b = 1\n', 'feat: b')
    commit(code, 'pkg/test/a.test.ts', "import { a } from '../src/a'\n", 'test: a')
    commit(code, 'pkg/test/b.test.ts', "import { b } from '../src/b'\n", 'test: b')
    commit(code, 'pkg/test/n.test.ts', "// names tool.sh\n", 'test: n')
    commit(code, 'pkg/test/scan.test.ts', "// lists src/ by readdir\n", 'test: scan')
    // T-1584: a two-command CLI body; alpha reaches `helper`, beta does not; two tests run it through the wrapper
    commit(code, 'packages/core/scripts/prdt_cli.py', CLI_BODY, 'feat: cli body')
    commit(code, 'pkg/test/cli-alpha.test.ts', "run('scripts/prdt', 'alpha')\n", 'test: alpha')
    commit(code, 'pkg/test/cli-beta.test.ts', "run('scripts/prdt', 'beta')\n", 'test: beta')
    cli('track', 'open', 'T-1')
    const bin = path.join(wt(), 'pkg', 'node_modules', '.bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'vitest'), `#!/bin/sh\n${SHIM}\n`)
    fs.chmodSync(path.join(bin, 'vitest'), 0o755)
    prd()
  })
  beforeEach(() => relevant())

  test('relevant-only default: the importing test and the test naming the changed file run, the unrelated one does not; counts are printed', () => {
    ticket('T-1')
    editA()
    commit(wt(), 'tool.sh', '#!/bin/sh\n', 'feat: tool')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toMatch(/relevant tests: 2 file\(s\) in 1 package\(s\): 0 changed, 1 importing, 1 naming a changed file; 2 changed file\(s\) against dev/)
    expect(r.out).toContain('pkg: test/a.test.ts')
    expect(r.out).toContain('pkg: test/n.test.ts')
    expect(ran().trim()).toBe('test/a.test.ts test/n.test.ts')
    expect(r.out).not.toContain('whole suite')
    expect(r.out).toContain('dev fast-forwarded')
    expect(r.out).toContain('relevant tests (2 file(s)) green')
  })

  test('T-1584: a CLI-body change reaching one command runs the wrapper test recorded running it, skips the one recorded running only the other, and prints the skip count', () => {
    ticket('T-1')
    recordCommands({ 'pkg/test/cli-alpha.test.ts': ['alpha'], 'pkg/test/cli-beta.test.ts': ['beta'] })
    commit(wt(), 'packages/core/scripts/prdt_cli.py', CLI_BODY.replace('return 1', 'return 11'), 'feat: helper (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('the change reaches command(s) alpha')
    expect(r.out).toContain('pkg: test/cli-alpha.test.ts')
    expect(r.out).not.toContain('cli-beta.test.ts')
    expect(r.out).toContain('1 test file(s) that run the CLI through its wrapper skipped')
    expect(ran().trim()).toBe('test/cli-alpha.test.ts')
  })

  test.each([
    ['no command record (map absent)', null],
    ['a record older than the test text (hash differs)', 'stale'],
    ['a record of no command at all', 'empty'],
    ['a record of an in-process load ("*")', 'star'],
  ])('T-1584: a wrapper test with %s still runs — fail-safe, never skipped', (_n, kind) => {
    ticket('T-1')
    if (kind === 'stale') recordCommands({ 'pkg/test/cli-alpha.test.ts': ['alpha'], 'pkg/test/cli-beta.test.ts': ['beta'] }, () => 'f'.repeat(64))
    if (kind === 'empty') recordCommands({ 'pkg/test/cli-alpha.test.ts': ['alpha'], 'pkg/test/cli-beta.test.ts': [] })
    if (kind === 'star') recordCommands({ 'pkg/test/cli-alpha.test.ts': ['alpha'], 'pkg/test/cli-beta.test.ts': ['beta', '*'] })
    commit(wt(), 'packages/core/scripts/prdt_cli.py', CLI_BODY.replace('return 1', 'return 11'), 'feat: helper (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('the change reaches command(s) alpha')
    expect(ran().trim()).toBe('test/cli-alpha.test.ts test/cli-beta.test.ts')
    expect(r.out).not.toContain('skipped:')
  })

  test('T-1584: a CLI-body change not attributable to one command (main() dispatch code) runs both wrapper tests, skips none', () => {
    ticket('T-1')
    commit(wt(), 'packages/core/scripts/prdt_cli.py', CLI_BODY.replace('    sub = object()', '    sub = object(); x = 1'), 'feat: dispatch (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('every command (not attributable to one)')
    expect(ran().trim()).toBe('test/cli-alpha.test.ts test/cli-beta.test.ts')
    expect(r.out).not.toContain('skipped:')
  })

  test('a bare stem without extension names the file (basename, extension optional)', () => {
    ticket('T-1')
    commit(wt(), 'pkg/test/s.test.ts', "// uses the widget_tool helper\n", 'test: s')
    commit(wt(), 'lib/widget_tool.py', 'x = 1\n', 'feat: widget (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('pkg: test/s.test.ts')
    expect(ran().trim()).toBe('test/s.test.ts')
  })

  test("the package's own test script extras (after vitest run) still run when the package is selected", () => {
    ticket('T-1')
    commit(wt(), 'pkg/package.json', '{"scripts":{"test":"vitest run && echo EXTRA-STEP >> \\"$SHIM_LOG\\""}}\n', 'chore: pkg scripts')
    editA()
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(ran()).toContain('test/a.test.ts')
    expect(ran()).toContain('EXTRA-STEP')
  })

  // T-1268 (QA d-v115-t1268-qa2): a test that lists a source directory is reached by no import and no
  // name — a land whose diff touches the package always runs the declared scanner list, and the
  // package's extra steps, even when the derived set is empty.
  describe('directory scanners always run when a land touches their package', () => {
    const LIST = 'packages/core/config/directory-scanners.json'
    const declare = (tests: string[], scans = ['pkg', 'other']) => {
      commit(wt(), LIST, JSON.stringify({ packages: { pkg: { scans, tests, exempt: {} } } }) + '\n', 'chore: scanner list')
    }

    test('a change no import or name reaches (pkg/src/c.ts) still runs the listed scanner test', () => {
      ticket('T-1')
      declare(['test/scan.test.ts'])
      commit(wt(), 'pkg/src/c.ts', 'export const c = 1\n', 'feat: c (T-1)')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toMatch(/relevant tests: 1 file\(s\) in 1 package\(s\): .*1 always-run directory scanner/)
      expect(ran().trim()).toBe('test/scan.test.ts')
    })

    test('a change under another path the package scans (other/) runs it too; a change outside every scanned path does not', () => {
      ticket('T-1')
      declare(['test/scan.test.ts'])
      commit(wt(), 'other/x.txt', 'x\n', 'feat: x (T-1)')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(ran().trim()).toBe('test/scan.test.ts')
    })

    test('a diff outside every scanned path leaves the scanner list alone', () => {
      ticket('T-1')
      declare(['test/scan.test.ts'], ['pkg-elsewhere'])
      commit(wt(), 'notes.md', 'x\n', 'docs: notes (T-1)')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(ran()).toBe('')
    })

    test('the package extra steps run when only an unreached file under the package changes — and no bare `vitest run`', () => {
      ticket('T-1')
      commit(wt(), 'pkg/package.json', '{"scripts":{"test":"vitest run && echo EXTRA-STEP >> \\"$SHIM_LOG\\""}}\n', 'chore: pkg scripts')
      commit(wt(), 'pkg/notes.txt', 'x\n', 'docs: notes (T-1)')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('the package\'s extra test steps still run')
      expect(ran().trim()).toBe('EXTRA-STEP')
    })

    test('a listed scanner test that is not a test of the package refuses the land before anything merges', () => {
      ticket('T-1')
      declare(['test/gone.test.ts'])
      commit(wt(), 'pkg/src/c.ts', 'export const c = 1\n', 'feat: c (T-1)')
      const before = git(code, 'rev-parse', 'dev')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status).not.toBe(0)
      expect(r.err).toContain('which is not a test of that package')
      expect(git(code, 'rev-parse', 'dev')).toBe(before)
    })

    test('a red scanner test refuses the land', () => {
      ticket('T-1')
      fs.writeFileSync(path.join(wt(), 'pkg', 'node_modules', '.bin', 'vitest'), `#!/bin/sh\n${SHIM.replace('run) shift; echo "$@" >> "$SHIM_LOG";;', 'run) exit 1;;')}\n`)
      declare(['test/scan.test.ts'])
      commit(wt(), 'pkg/src/c.ts', 'export const c = 1\n', 'feat: c (T-1)')
      const before = git(code, 'rev-parse', 'dev')
      const r = cli('track', 'merge', 'T-1')
      expect(r.status).not.toBe(0)
      expect(r.err).toContain('tests failed on the merged tree')
      expect(git(code, 'rev-parse', 'dev')).toBe(before)
    })
  })

  test('a package with a build script is built before its tests when src/ changed, and not when only tests changed', () => {
    ticket('T-1')
    commit(wt(), 'pkg/package.json', '{"scripts":{"build":"tsc","test":"vitest run"}}\n', 'chore: pkg build script')
    editA()
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('build (pkg: src/ changed)')
    expect(r.out.indexOf('build (pkg')).toBeLessThan(r.out.indexOf('relevant tests (pkg)'))
  })

  test('a tests-only change builds nothing', () => {
    ticket('T-1')
    commit(wt(), 'pkg/package.json', '{"scripts":{"build":"tsc","test":"vitest run"}}\n', 'chore: pkg build script')
    commit(wt(), 'pkg/test/a.test.ts', "import { a } from '../src/a'\n// tweak\n", 'test: a (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).not.toContain('build (pkg')
  })

  test('an empty relevant set says so and lands', () => {
    ticket('T-1')
    commit(wt(), 'notes.md', 'x\n', 'docs: notes (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('relevant tests: none')
    expect(ran()).toBe('')
    expect(r.out).toContain('dev fast-forwarded')
  })

  test('a red relevant test refuses the land and dev stays put', () => {
    ticket('T-1')
    fs.writeFileSync(path.join(wt(), 'pkg', 'node_modules', '.bin', 'vitest'), `#!/bin/sh\n${SHIM.replace('run) shift; echo "$@" >> "$SHIM_LOG";;', 'run) exit 1;;')}\n`)
    editA()
    const before = git(code, 'rev-parse', 'dev')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain('tests failed on the merged tree')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
  })

  test('lane-closing land: the ticket is its gate lane\'s last open impl ticket, so the whole suite runs', () => {
    ticket('T-0', { status: 'done' })
    ticket('T-1', { gate: 'docs/artifacts/g.md', deps: '[T-0]' })
    editA()
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('whole suite: closes lane 기본): pnpm test')
    expect(ran()).toBe('')
    expect(r.out).toContain('dev fast-forwarded')
  })

  test('multi-product project: the home product\'s last lane land runs the whole suite (T-1291)', () => {
    ticket('T-0', { status: 'done' })
    ticket('T-1', { gate: 'docs/artifacts/g.md', deps: '[T-0]' })
    // product layout: home product `x` owns docs/x/, an added product `extra` owns none
    fs.mkdirSync(path.join(proj, 'docs', '_shared'), { recursive: true })
    fs.mkdirSync(path.join(proj, 'docs', 'x'), { recursive: true })
    for (const d of ['tickets', 'prd']) fs.renameSync(path.join(proj, 'docs', d), path.join(proj, 'docs', 'x', d))
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ slug: 'x', code: { dir: 'code' }, track: { setup: 'true' }, products: [{ name: 'extra' }] }))
    editA()
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('whole suite: closes lane 기본): pnpm test')
  })

  test('a land that leaves another open impl ticket in the lane is not lane-closing', () => {
    ticket('T-0')
    ticket('T-1', { gate: 'docs/artifacts/g.md', deps: '[T-0]' })
    ticket('T-2', { gate: 'docs/artifacts/g.md', deps: '[T-1]' })
    editA()
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).not.toContain('whole suite')
    expect(ran().trim()).toBe('test/a.test.ts')
  })

  // T-1514: 기본 and the 자투리 record lane are never gate lanes — landing their last open impl ticket closes no lane.
  for (const jat of [false, true]) {
    test(`T-1514: the last open impl ticket of ${jat ? 'the 자투리 record lane' : 'the 기본'} is not lane-closing`, () => {
      ticket('T-5', { gate: 'docs/artifacts/g.md' }) // gate lane A, open, holds only T-5
      ticket('T-1')
      if (jat) {
        fs.writeFileSync(path.join(proj, 'docs', 'tickets', 'v1.11', 'T-8.md'), ['---', 'id: T-8', 'slug: s-t-8', 'type: ops',
          'status: open', 'assignee: po', 'deps: [T-1]', 'lane: 자투리', 'created: 2026-10-15', '---', '', 'x', ''].join('\n'))
      }
      editA()
      const r = cli('track', 'merge', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).not.toContain('whole suite')
      expect(ran().trim()).toBe('test/a.test.ts')
    })
  }

  test('explicit --full runs the whole suite even when the land closes no lane', () => {
    ticket('T-1')
    editA()
    const r = cli('track', 'merge', 'T-1', '--full')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('whole suite: --full): pnpm test')
    expect(ran()).toBe('')
  })

  test('--test still overrides everything, relevant set included', () => {
    ticket('T-1')
    editA()
    const r = cli('track', 'merge', 'T-1', '--test', 'echo CUSTOM')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('whole suite: --test): echo CUSTOM')
    expect(ran()).toBe('')
  })
})

// T-1286: a test that reads a folder by a path no scanner regex knows (QA d-v115-t1268-qa3:
// `path.join(ROOT, 'config')`) is reached by no import, no name and no list. Every land's test run
// records which repo files each test file opened; a later land selects a test whose recorded reads
// its diff touches. REAL vitest here (core's own, linked in) — the recording is what is under test.
describe('T-1286: land selects tests by the files they were seen to read', () => {
  const VITEST = path.join(CORE_ROOT, 'node_modules', 'vitest')
  // QA's probe shape: lists a folder through a path.join on a root constant, parses every file in it
  const PROBE = [
    "import { test, expect } from 'vitest'",
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    "const ROOT = path.resolve(__dirname, '..')",
    "test('every config file parses', () => {",
    "  for (const f of fs.readdirSync(path.join(ROOT, 'config'))) JSON.parse(fs.readFileSync(path.join(ROOT, 'config', f), 'utf8'))",
    '})',
    '',
  ].join('\n')
  const linkVitest = (t: string) => {
    const nm = path.join(wt(t), 'pkg', 'node_modules')
    fs.mkdirSync(path.join(nm, '.bin'), { recursive: true })
    fs.symlinkSync(VITEST, path.join(nm, 'vitest'))
    fs.symlinkSync(path.join(VITEST, 'vitest.mjs'), path.join(nm, '.bin', 'vitest'))
  }
  const open = (t: string) => { const r = cli('track', 'open', t); expect(r.status, r.err).toBe(0); linkVitest(t) }
  const mapFile = () => {
    const found: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'test-read-map.json') found.push(p) } }
    if (fs.existsSync(path.join(home, 'run'))) walk(path.join(home, 'run'))
    return found
  }

  const readMap = projectTemplate('readmap', () => {
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ slug: 'x', code: { dir: 'code' }, track: { setup: 'true' } }))
    commit(code, 'pkg/vitest.config.ts', 'export default {}\n', 'chore: pkg')
    commit(code, 'pkg/config/a.json', '{"a": 1}\n', 'feat: config a')
  })
  beforeEach(() => readMap())

  test('a probe added on a track is recorded when its land runs it; a later land that breaks the folder runs it and is refused', () => {
    open('T-1')
    commit(wt('T-1'), 'pkg/test/probe.test.ts', PROBE, 'test: config probe (T-1)')
    const r1 = cli('track', 'merge', 'T-1')
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain('pkg: test/probe.test.ts')
    expect(r1.out).toMatch(/test-read map: 1 test file\(s\) recorded/)
    expect(mapFile()).toHaveLength(1)

    open('T-2')
    // a new file in the listed folder: no test imports it or names it, and no list declares the folder
    commit(wt('T-2'), 'pkg/config/settings-extra.json', '{ not json\n', 'feat: settings (T-2)')
    const before = git(code, 'rev-parse', 'dev')
    const r2 = cli('track', 'merge', 'T-2')
    expect(r2.out).toContain('pkg: test/probe.test.ts')
    expect(r2.out).toMatch(/1 by recorded file reads/)
    expect(r2.status).not.toBe(0)
    expect(r2.err).toContain('tests failed on the merged tree')
    expect(git(code, 'rev-parse', 'dev')).toBe(before)
  })

  test('a whole-suite land records the map; the next land selects the probe from it', () => {
    commit(code, 'pkg/test/probe.test.ts', PROBE, 'test: config probe')
    open('T-1')
    commit(wt('T-1'), 'notes.md', 'x\n', 'docs: notes (T-1)')
    const r1 = cli('track', 'merge', 'T-1', '--test', 'cd pkg && node_modules/.bin/vitest run')
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain('whole suite: --test)')
    expect(r1.out).toMatch(/test-read map: 1 test file\(s\) recorded/)

    open('T-2')
    commit(wt('T-2'), 'pkg/config/settings-extra.json', '{"ok": true}\n', 'feat: settings (T-2)')
    const r2 = cli('track', 'merge', 'T-2')
    expect(r2.status, r2.err).toBe(0)
    expect(r2.out).toContain('pkg: test/probe.test.ts')
    expect(r2.out).toContain('relevant tests (1 file(s)) green')
  })

  // T-1584 (QA d-v117-t1584-qa1's counterexample shape): the CLI runs through `sh -c 'exec python3 "$0" features …'`
  // with an explicit env that names no trace variable — the land still records the command, under this test
  const CMD_PROBE = [
    "import { test } from 'vitest'",
    "import { spawnSync } from 'node:child_process'",
    `const PRDT = ${JSON.stringify(path.join(CORE_ROOT, 'scripts', 'prdt'))}`,
    "test('runs one prdt command through sh -c', () => {",
    "  const r = spawnSync('sh', ['-c', 'exec python3 \"$0\" features --help', PRDT], { env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8', timeout: 60000 })",
    "  if (r.status !== 0) throw new Error(r.stderr)",
    '})',
    '',
  ].join('\n')

  test('T-1584: a land records the prdt command each test ran (through sh -c, explicit env) and the test text hash', () => {
    open('T-1')
    commit(wt('T-1'), 'pkg/test/cmd.test.ts', CMD_PROBE, 'test: command probe (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain('pkg: test/cmd.test.ts')
    const [m] = mapFile()
    const e = JSON.parse(fs.readFileSync(m, 'utf8')).tests['pkg/test/cmd.test.ts']
    expect(e.c).toEqual(['features'])
    expect(e.h).toBe(crypto.createHash('sha256').update(CMD_PROBE).digest('hex'))
  })

  // T-1584 (QA d-v117-t1584-qa2): a child that rebuilds its env (`env -i`) loses the trace variable, so its
  // CLI run can never record itself. The tracer sees the argv and records "*" — the test is then never skipped.
  const ENV_I_PROBE = [
    "import { test } from 'vitest'",
    "import { spawnSync } from 'node:child_process'",
    `const PRDT = ${JSON.stringify(path.join(CORE_ROOT, 'scripts', 'prdt'))}`,
    "test('features through sh, viewer through env -i', () => {",
    "  const env = { PATH: process.env.PATH, HOME: process.env.HOME }",
    "  spawnSync('sh', ['-c', 'exec python3 \"$0\" features --help', PRDT], { env, encoding: 'utf8', timeout: 60000 })",
    "  spawnSync('env', ['-i', 'PATH=' + process.env.PATH, 'python3', PRDT, 'viewer', '--help'], { encoding: 'utf8', timeout: 60000 })",
    '})',
    '',
  ].join('\n')

  test('T-1584: a spawn whose argv rebuilds the env records "*" for the test, so a viewer-only change keeps it', () => {
    open('T-1')
    commit(wt('T-1'), 'pkg/test/envi.test.ts', ENV_I_PROBE, 'test: env -i probe (T-1)')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    const [m] = mapFile()
    const e = JSON.parse(fs.readFileSync(m, 'utf8')).tests['pkg/test/envi.test.ts']
    expect(e.c).toContain('*')
    expect(e.c).toContain('features')
  })

  // T-1677: the first land of each map-fallback test below is identical (a probe on dev, a notes-only
  // track landed with the whole-suite `--test`, which records the map) — built ONCE as a template and
  // cloned; each test then breaks the recorded map and lands T-2 over it.
  describe('a recorded map that cannot be read', () => {
    const recorded = projectTemplate('readmap-recorded', () => {
      fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ slug: 'x', code: { dir: 'code' }, track: { setup: 'true' } }))
      commit(code, 'pkg/vitest.config.ts', 'export default {}\n', 'chore: pkg')
      commit(code, 'pkg/config/a.json', '{"a": 1}\n', 'feat: config a')
      commit(code, 'pkg/test/probe.test.ts', PROBE, 'test: config probe')
      open('T-1')
      commit(wt('T-1'), 'notes.md', 'x\n', 'docs: notes (T-1)')
      const first = cli('track', 'merge', 'T-1', '--test', 'cd pkg && node_modules/.bin/vitest run')
      expect(first.status, first.err).toBe(0)
      expect(mapFile()).toHaveLength(1)
    })
    beforeEach(() => recorded())

    const landOverMap = () => {
      open('T-2')
      commit(wt('T-2'), 'pkg/config/settings-extra.json', '{"ok": true}\n', 'feat: settings (T-2)')
      return cli('track', 'merge', 'T-2')
    }

    test('an unreadable map falls back to the import / name / list selection and still lands', () => {
      const [m] = mapFile()
      fs.writeFileSync(m, '{ torn')
      const r = landOverMap()
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('test-read map: unreadable')
      expect(r.out).not.toContain('pkg: test/probe.test.ts')
      expect(r.out).toContain('dev fast-forwarded')
    })

    test.each([
      ['null list', { f: null }],
      ['number list', { d: 5 }],
    ])('a map entry with a %s falls back and still lands, exit 0', (_n, entry) => {
      const [m] = mapFile()
      fs.writeFileSync(m, JSON.stringify({ schema: 1, tests: { 'pkg/test/probe.test.ts': entry } }))
      const r = landOverMap()
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain('test-read map: unreadable')
      expect(r.out).toContain('dev fast-forwarded')
    })
  })
})

describe('prdt track drop', () => {
  const opened = projectTemplate('drop', () => { cli('track', 'open', 'T-1') })
  beforeEach(() => opened())

  test('a track with no unique commits is dropped without --force', () => {
    const r = cli('track', 'drop', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain(`worktree ${wt()} removed`)
    expect(r.out).toContain('branch track/T-1 deleted')
    expect(fs.existsSync(wt())).toBe(false)
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-1'], { cwd: code }).status).not.toBe(0)
  })

  // code review #2 (2026-09-29): worker output is uncommitted until the PO
  // commits it (review → PO commit → land) — a plain drop must not discard
  // it silently.
  test('a track with uncommitted changes is refused without --force, dropped with it', () => {
    fs.writeFileSync(path.join(wt(), 'wip.txt'), 'x\n')
    const r = cli('track', 'drop', 'T-1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('has uncommitted changes')
    expect(fs.existsSync(wt())).toBe(true)
    const f = cli('track', 'drop', 'T-1', '--force')
    expect(f.status, f.err).toBe(0)
    expect(fs.existsSync(wt())).toBe(false)
  })

  test('a track with commits not on dev or main is refused without --force, dropped with it', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const r = cli('track', 'drop', 'T-1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('holds commits not on dev or main')
    expect(fs.existsSync(wt())).toBe(true)
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-1'], { cwd: code }).status).toBe(0)
    const f = cli('track', 'drop', 'T-1', '--force')
    expect(f.status, f.err).toBe(0)
    expect(fs.existsSync(wt())).toBe(false)
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/track/T-1'], { cwd: code }).status).not.toBe(0)
  })

  test('a track merged onto dev (e.g. after land elsewhere advanced dev to include it) drops clean', () => {
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    git(code, 'merge', '--no-ff', '--no-edit', 'track/T-1')
    const r = cli('track', 'drop', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(fs.existsSync(wt())).toBe(false)
  })

  test('an unopened track is refused', () => {
    const r = cli('track', 'drop', 'T-9')
    expect(r.status).toBe(1)
    expect(r.err).toContain('prdt track open T-9')
  })
})

// T-915 (ship-entry review, sandbox repro): git resolves a bare `dev` / `main` /
// `track/T-NNN` to refs/tags/<name> BEFORE refs/heads/<name>. A worker can make
// a tag in the shared code repo from inside its worktree (`git tag dev <sha>`);
// before this fix that tag became review's comparison base (a commit under it
// vanished from the diff and still landed) and land's merge source. Every git
// call in open/review/land/drop now names refs/heads/<name>.
describe('T-915: a tag named like the base or the track branch never stands in for it', () => {
  const plain = projectTemplate('tag')
  beforeEach(() => plain())

  const has = (rev: string, ref: string) =>
    spawnSync('git', ['merge-base', '--is-ancestor', rev, ref], { cwd: code }).status === 0

  /** A commit X on the track that a `<base>` tag then hides, plus a visible commit Y on top. */
  const hideUnderTag = (base: string, t = 'T-1') => {
    commit(wt(t), 'x.txt', 'hidden\n', 'feat: x')
    const x = git(wt(t), 'rev-parse', 'HEAD')
    git(wt(t), 'tag', base, x)
    commit(wt(t), 'y.txt', 'visible\n', 'feat: y')
    return x
  }

  for (const base of ['dev', 'main']) {
    const flag = base === 'main' ? ['--base', 'main'] : []

    test(`open: a ${base} tag at another commit does not change where the track is cut`, () => {
      commit(code, 'b.txt', 'dev only\n', 'feat: b')
      git(code, 'tag', base, git(code, 'rev-parse', 'HEAD~1'))
      expect(cli('track', 'open', 'T-1', ...flag).status).toBe(0)
      expect(git(wt(), 'rev-parse', 'HEAD')).toBe(git(code, 'rev-parse', `refs/heads/${base}`))
    })

    test(`review: a ${base} tag at a track commit does not hide that commit from the diff, the counts or the preview`, () => {
      cli('track', 'open', 'T-1', ...flag)
      hideUnderTag(base)
      const r = cli('track', 'review', 'T-1')
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain(`track/T-1 vs ${base} (merge-base ${git(code, 'rev-parse', `refs/heads/${base}`).slice(0, 12)})`)
      expect(r.out).toContain('2 commit(s) ahead')
      expect(r.out).toContain('A  x.txt')
      expect(r.out).toContain('+hidden')
    })

    test(`land: a ${base} tag at the track tip does not skip merging the real ${base} that moved`, () => {
      cli('track', 'open', 'T-1', ...flag)
      commit(wt(), 'c.txt', 'new\n', 'feat: c')
      git(wt(), 'tag', base, git(wt(), 'rev-parse', 'HEAD'))
      git(code, 'checkout', '-q', base)
      commit(code, 'b.txt', `${base} moved\n`, 'feat: b')
      const moved = git(code, 'rev-parse', 'HEAD')
      git(code, 'checkout', '-q', 'dev')
      const r = cli('track', 'merge', 'T-1', ...flag)
      expect(r.status, r.err).toBe(0)
      expect(r.out).toContain(`merged ${base} (${moved.slice(0, 12)})`)
      expect(r.out).toContain(`${base} fast-forwarded`)
      expect(has(moved, `refs/heads/${base}`)).toBe(true)
      expect(git(code, 'show', `refs/heads/${base}:c.txt`)).toBe('new')
    })

    test(`land: a ${base} tag at an unrelated commit is never merged into the track or ${base}`, () => {
      cli('track', 'open', 'T-1', ...flag)
      commit(wt(), 'c.txt', 'new\n', 'feat: c')
      git(code, 'checkout', '-q', '-b', 'side', `refs/heads/${base}`)
      commit(code, 'z.txt', 'unreviewed\n', 'feat: z')
      const z = git(code, 'rev-parse', 'HEAD')
      git(code, 'checkout', '-q', 'dev')
      git(code, 'branch', '-q', '-D', 'side')
      git(code, 'tag', base, z)
      const r = cli('track', 'merge', 'T-1', ...flag)
      expect(r.status, r.err).toBe(0)
      expect(r.out).not.toContain(`merged ${base} (`)
      expect(has(z, `refs/heads/${base}`)).toBe(false)
      expect(git(code, 'show', `refs/heads/${base}:c.txt`)).toBe('new')
      expect(git(code, 'rev-parse', `refs/tags/${base}`)).toBe(z)   // the tag itself is left alone
    })
  }

  test('drop: a track/T-1 tag at dev does not make a track with unlanded commits look merged', () => {
    cli('track', 'open', 'T-1')
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    git(code, 'tag', 'track/T-1', git(code, 'rev-parse', 'refs/heads/dev'))
    const r = cli('track', 'drop', 'T-1')
    expect(r.status).toBe(1)
    expect(r.err).toContain('holds commits not on dev or main')
    expect(fs.existsSync(wt())).toBe(true)
  })

  test('review and land: a track/T-1 tag does not stand in for the track branch', () => {
    cli('track', 'open', 'T-1')
    commit(wt(), 'c.txt', 'new\n', 'feat: c')
    const tip = git(wt(), 'rev-parse', 'HEAD')
    git(code, 'tag', 'track/T-1', git(code, 'rev-parse', 'refs/heads/dev'))
    expect(cli('track', 'review', 'T-1').out).toContain('1 commit(s) ahead')
    const r = cli('track', 'merge', 'T-1')
    expect(r.status, r.err).toBe(0)
    expect(git(code, 'rev-parse', 'refs/heads/dev')).toBe(tip)
    expect(r.out).toContain('branch track/T-1 deleted')
  })
})

// ── the gate: one live developer/qa dispatch per checkout ────────────────────

const REAL_LAST = '{"type":"assistant","message":{"model":"claude-sonnet-5","role":"assistant","content":[{"type":"text","text":"Working."}]}}'

function marker(name: string, m: Record<string, unknown>) {
  const dir = path.join(home, 'run', 'dispatches')
  fs.mkdirSync(dir, { recursive: true })
  const tdir = path.join(home, 'transcripts', 'subagents')
  fs.mkdirSync(tdir, { recursive: true })
  const t = path.join(tdir, `agent-${name}.jsonl`)
  fs.writeFileSync(t, REAL_LAST + '\n')
  const since = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({
    agent_id: name, persona: 'developer', ticket_id: 'T-7', since, transcript: t, project_root: proj, model: 'default', pairing: 'confirmed', ...m,
  }))
}

function ctx(extra: Record<string, unknown> = {}) {
  return {
    slug: 's', goal: 'Build.', change_meta: { files: [], user_facing: false, risk_flags: [], stage: 'build' },
    acceptance: 'x', wiki_refs: [], user_lang: 'ko', prd_path: 'docs/prd/PRD.md#v1.11', dispatch_id: 'd-9', ...extra,
  }
}

function gate(c: Record<string, unknown>, subagentType = 'prdt-developer'): any {
  const ev = {
    session_id: 'sess-1', transcript_path: path.join(proj, 'parent.jsonl'), cwd: proj, hook_event_name: 'PreToolUse',
    tool_name: 'Agent', tool_input: { description: 'x', prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.`, subagent_type: subagentType }, tool_use_id: 'tu-9',
  }
  const r = spawnSync('bash', [GATE], { input: JSON.stringify(ev), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return r.stdout.trim() === '' ? null : JSON.parse(r.stdout).hookSpecificOutput
}

const denied = (o: any) => o?.permissionDecision === 'deny' ? o.permissionDecisionReason as string : null

describe('dispatch gate: one live developer/qa dispatch per checkout', () => {
  const plain = projectTemplate('gate')
  beforeEach(() => plain())

  test('a second developer dispatch into the shared code checkout is denied, naming the live one and `prdt track open`', () => {
    marker('ag1', { checkout: 'code' })
    const d = denied(gate(ctx()))
    expect(d).toContain('the shared code checkout already has a live developer dispatch (T-7)')
    expect(d).toContain('`prdt track open <T-NNN>`')
    expect(d).toContain('Nothing was spawned')
    expect(denied(gate(ctx(), 'prdt-qa'))).not.toBeNull()
  })

  test('the same worktree (absolute, or trailing slash) is denied; `<project>/code` is the shared checkout', () => {
    marker('ag1', { checkout: wt('T-1'), persona: 'qa' })
    expect(denied(gate(ctx({ worktree: wt('T-1') + '/' })))).toContain("this dispatch's `[ctx].worktree` checkout already has a live qa dispatch")
    marker('ag2', { checkout: 'code' })
    expect(denied(gate(ctx({ worktree: path.join(proj, 'code') })))).toContain('the shared code checkout')
  })

  test('a different checkout, a stopped or legacy marker, another project, a designer dispatch, a designer marker: allowed', () => {
    marker('ag1', { checkout: 'code' })
    expect(denied(gate(ctx({ worktree: wt('T-2') })))).toBeNull()
    expect(denied(gate(ctx(), 'prdt-designer'))).toBeNull()
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    marker('ag1', { checkout: 'code', stopped_at: '2026-09-28T00:00:00Z' })
    marker('ag2', {})                              // pre-T-775 marker: no checkout field
    marker('ag3', { checkout: 'code', project_root: '/elsewhere' })
    marker('ag4', { checkout: 'code', persona: 'designer' })
    expect(denied(gate(ctx()))).toBeNull()
  })
})

describe('T-814: a QA dispatch that writes only meta documents occupies no checkout', () => {
  const metaOnly = projectTemplate('meta-only', () => { setConfig({ meta: { allowlist: ['.prdt', 'docs/tickets', 'docs/wiki'] } }) })
  beforeEach(() => metaOnly())

  const files = (f: string[]) => ({ change_meta: { files: f, user_facing: false, risk_flags: [], stage: 'build' } })
  /** A live QA marker whose worker's own first prompt carries `c`. */
  function qaMarker(name: string, c: Record<string, unknown>, m: Record<string, unknown> = {}) {
    marker(name, { checkout: 'code', persona: 'qa', ...m })
    const t = path.join(home, 'transcripts', 'subagents', `agent-${name}.jsonl`)
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(c)}\n\nGo.` } }) + '\n' + REAL_LAST + '\n')
  }

  test('meta-only QA alongside a live developer dispatch: both allowed, in either order', () => {
    const meta = ['docs/tickets/v1.11/T-775.md', path.join(proj, 'docs', 'wiki', 'inbox.md')]
    // a developer is live in the shared code checkout; the meta-only QA is admitted
    marker('dev1', { checkout: 'code' })
    expect(denied(gate(ctx(files(meta)), 'prdt-qa'))).toBeNull()
    // a meta-only QA is live; the developer is admitted (the v1.11 refusal)
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    qaMarker('qa1', ctx({ dispatch_id: 'd-qa', ...files(meta) }))
    expect(denied(gate(ctx()))).toBeNull()
    // unconfirmed pairing: judged by the worker's own prompt all the same
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    qaMarker('qa2', ctx({ dispatch_id: 'd-qa2', ...files(meta) }), { pairing: 'unconfirmed', dispatch_id: 'd-qa2' })
    expect(denied(gate(ctx()))).toBeNull()
    // a developer dispatch naming only meta paths is unaffected: still denied
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    marker('dev1', { checkout: 'code' })
    expect(denied(gate(ctx(files(meta))))).toContain('the shared code checkout already has a live developer dispatch (T-7)')
  })

  test('a QA with any code path is still counted and denied', () => {
    const mixed = ['docs/tickets/v1.11/T-775.md', 'packages/core/scripts/hooks/prdt-dispatch-gate.sh']
    marker('dev1', { checkout: 'code' })
    expect(denied(gate(ctx(files(mixed)), 'prdt-qa'))).toContain('the shared code checkout already has a live developer dispatch')
    // `code/…` from the project root, and an absolute path under the code checkout, are code too
    expect(denied(gate(ctx(files(['code/docs/tickets/x.md'])), 'prdt-qa'))).not.toBeNull()
    expect(denied(gate(ctx(files([path.join(proj, 'code', 'a.txt')])), 'prdt-qa'))).not.toBeNull()
    // a path escaping the project, or outside it, is never meta
    expect(denied(gate(ctx(files(['docs/tickets/../../../etc/x'])), 'prdt-qa'))).not.toBeNull()
    expect(denied(gate(ctx(files(['/elsewhere/docs/tickets/x.md'])), 'prdt-qa'))).not.toBeNull()
    // and a live QA marker naming a code path still occupies the checkout
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    qaMarker('qa1', ctx({ dispatch_id: 'd-qa', ...files(mixed) }))
    expect(denied(gate(ctx()))).toContain('already has a live qa dispatch')
  })

  test('a QA with empty files is still counted and denied', () => {
    marker('dev1', { checkout: 'code' })
    expect(denied(gate(ctx(files([])), 'prdt-qa'))).toContain('already has a live developer dispatch')
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    qaMarker('qa1', ctx({ dispatch_id: 'd-qa', ...files([]) }))
    expect(denied(gate(ctx()))).toContain('already has a live qa dispatch')
    // no readable worker prompt yet: counted as before
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    marker('qa2', { checkout: 'code', persona: 'qa' })
    expect(denied(gate(ctx()))).toContain('already has a live qa dispatch')
  })

  test('live QA markers whose transcript first line is JSON without text content still count (in-flight cap)', () => {
    for (let i = 0; i < 6; i++) {
      marker(`qs${i}`, { checkout: wt(`T-${i + 1}`), persona: 'qa' })
      const t = path.join(home, 'transcripts', 'subagents', `agent-qs${i}.jsonl`)
      fs.writeFileSync(t, '{"type":"summary"}\n' + REAL_LAST + '\n')
    }
    // T-1812: the in-flight count holds no dispatch — it is shown by the caps report
    expect(denied(gate(ctx()))).toBeNull()
    const rep = spawnSync('bash', [GATE], { input: '', encoding: 'utf8', env: { ...env(), PRDT_GATE_CAPS_REPORT: '1' }, timeout: subprocessTimeout('hook') })
    expect(rep.stdout).toContain('in-flight dispatches: 6 / cap 5')
  })

  test('a project that persists no meta allowlist exempts nothing', () => {
    setConfig({ meta: {} })
    marker('dev1', { checkout: 'code' })
    expect(denied(gate(ctx(files(['docs/tickets/v1.11/T-775.md'])), 'prdt-qa'))).not.toBeNull()
  })
})

describe('post-dispatch: the marker records its checkout', () => {
  const plain = projectTemplate('post')
  beforeEach(() => plain())

  function start(c: Record<string, unknown>, aid: string) {
    const tp = path.join(proj, `parent-${aid}.jsonl`)
    fs.writeFileSync(tp, JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Agent', id: `tu-${aid}`, input: { subagent_type: 'prdt-developer', prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.` } },
    ] } }) + '\n')
    const r = spawnSync('bash', [POST], { input: JSON.stringify({ session_id: 'sess-1', cwd: proj, hook_event_name: 'SubagentStart', agent_id: aid, agent_type: 'prdt-developer', transcript_path: tp }), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
    expect(r.status).toBe(0)
    const dir = path.join(home, 'run', 'dispatches')
    return fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).find((m) => m.agent_id === aid)
  }

  test('`[ctx].worktree` verbatim, "code" when absent', () => {
    expect(start(ctx({ worktree: wt('T-1') }), 'agA').checkout).toBe(wt('T-1'))
    expect(start(ctx(), 'agB').checkout).toBe('code')
  })
})

describe('T-780: no gate deny rests on a marker whose pairing is unconfirmed', () => {
  const plain = projectTemplate('pairing')
  beforeEach(() => plain())

  /** The worker transcript's FIRST record is the worker's own prompt. */
  function workerPrompt(name: string, c: Record<string, unknown>) {
    const t = path.join(home, 'transcripts', 'subagents', `agent-${name}.jsonl`)
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(c)}\n\nGo.` } }) + '\n' + REAL_LAST + '\n')
  }

  test('unconfirmed with no readable worker prompt: its checkout never denies', () => {
    marker('ag1', { checkout: 'code', pairing: 'unconfirmed', dispatch_id: 'd-1' })
    marker('ag2', { checkout: 'code', dispatch_id: 'd-2', pairing: undefined })  // pre-T-780 marker: no pairing field
    expect(denied(gate(ctx()))).toBeNull()
  })

  test('unconfirmed, worker prompt carries the marker\'s own dispatch_id: the pairing is confirmed and denies as before', () => {
    marker('ag1', { checkout: wt('T-1'), pairing: 'unconfirmed', dispatch_id: 'd-1' })
    workerPrompt('ag1', ctx({ dispatch_id: 'd-1', worktree: wt('T-1') }))
    expect(denied(gate(ctx({ worktree: wt('T-1') })))).toContain('already has a live developer dispatch (T-7)')
  })

  test('mispaired (a sibling\'s call): the checkout comes from the worker\'s own prompt, never the marker; ticket unresolved', () => {
    // the marker claims the shared code checkout, but this worker was dispatched into tracks/T-2
    marker('ag1', { checkout: 'code', pairing: 'unconfirmed', dispatch_id: 'd-sibling' })
    workerPrompt('ag1', ctx({ dispatch_id: 'd-1', worktree: wt('T-2') }))
    expect(denied(gate(ctx()))).toBeNull()
    expect(denied(gate(ctx({ worktree: wt('T-2') })))).toContain('already has a live developer dispatch (ticket unresolved)')
  })

  test('end to end: a reversed fan-out start swaps the provisional markers; the gate judges each by its own worker, and the next event repairs the files', () => {
    const A = ctx({ slug: 'a', dispatch_id: 'd-T701-a', worktree: wt('T-1') })
    const B = ctx({ slug: 'b', dispatch_id: 'd-T702-b', worktree: wt('T-2') })
    const tp = path.join(proj, 'parent.jsonl')
    const call = (id: string, c: Record<string, unknown>, model: string) => JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Agent', id, input: { subagent_type: 'prdt-developer', model, prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.` } }] } })
    fs.writeFileSync(tp, call('tu-a', A, 'opus') + '\n' + call('tu-b', B, 'sonnet') + '\n')
    const post = (ev: Record<string, unknown>) => {
      const r = spawnSync('bash', [POST], { input: JSON.stringify({ session_id: 'sess-1', cwd: proj, transcript_path: tp, ...ev }), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
      expect(r.status).toBe(0)
    }
    const dir = path.join(home, 'run', 'dispatches')
    const markers = () => Object.fromEntries(fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).map((m) => [m.agent_id, m]))
    // agB runs call B but starts FIRST: FIFO hands it call A — the swap QA reproduced
    post({ hook_event_name: 'SubagentStart', agent_id: 'agB', agent_type: 'prdt-developer' })
    post({ hook_event_name: 'SubagentStart', agent_id: 'agA', agent_type: 'prdt-developer' })
    expect(markers().agB).toMatchObject({ checkout: wt('T-1'), pairing: 'unconfirmed' })
    // before the workers write anything, the swapped markers deny nothing
    expect(denied(gate(ctx({ worktree: wt('T-1') })))).toBeNull()
    expect(denied(gate(ctx({ worktree: wt('T-2') })))).toBeNull()
    // the workers start writing: each one's first record is its own prompt
    const sub = path.join(proj, 'sess-1', 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, 'agent-agA.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(A)}\n\nGo.` } }) + '\n')
    fs.writeFileSync(path.join(sub, 'agent-agB.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(B)}\n\nGo.` } }) + '\n')
    // the gate, still reading the swapped files, denies T-1 because of agA's OWN worker — not agB's marker
    expect(denied(gate(ctx({ worktree: wt('T-1') })))).toContain('(ticket unresolved)')
    // the next dispatch event repairs both files
    post({ hook_event_name: 'SubagentStart', agent_id: 'agD', agent_type: 'prdt-designer' })
    expect(markers().agA).toMatchObject({ dispatch_id: 'd-T701-a', checkout: wt('T-1'), tool_use_id: 'tu-a', model: 'opus', pairing: 'confirmed' })
    expect(markers().agB).toMatchObject({ dispatch_id: 'd-T702-b', checkout: wt('T-2'), tool_use_id: 'tu-b', model: 'sonnet', pairing: 'confirmed' })
    expect(denied(gate(ctx({ worktree: wt('T-2') })))).toContain('already has a live developer dispatch (T-702)')
  })
})

// T-1636 slice 2: the slowest-test-file notice, called as functions (one python spawn for every case).
describe('track merge slowest-test notice (T-1636)', () => {
  const PY = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
root, vitest_text = sys.argv[2], sys.argv[3]
def run(texts, limit):
    out = []
    m._track_slow_report(texts, limit, say=out.append)
    return out
print(json.dumps({
  "default": m._track_slow_limit(root),
  "vitest": run([vitest_text], m._track_slow_limit(root)),
  "plain": run(["pnpm test\\nall good\\n"], 60.0),
  "none": run([None], 60.0),
  "files": m._track_slow_files(vitest_text),
}))
`
  const OUT = [
    ' ✓ test/a.test.ts (3 tests) 1500ms',
    ' ✓ test/b.test.ts (3 tests) 75000ms',
    ' ✓ test/c.test.ts (1 test) 2s',
    ' ❯ test/d.test.ts (2 tests | 1 failed) 900ms',
    'core:test: ✓ |unit| test/e.test.ts (4 tests) 61000ms',
    ' ✓ test/f.test.ts (1 test) 10ms',
    ' ✓ test/g.test.ts (1 test) 20ms',
    '     ✓ a single case inside b 80000ms',
    ' Test Files  7 passed',
  ].join('\n')

  function call(cfg?: object) {
    const root = tmp('prdt-t1636-')
    if (cfg) {
      fs.mkdirSync(path.join(root, '.prdt'))
      fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify(cfg))
    }
    const r = spawnSync('python3', ['-I', '-c', PY, path.join(CORE_ROOT, 'scripts', 'prdt'), root, OUT], {
      encoding: 'utf8', timeout: subprocessTimeout('quick'),
    })
    expect(r.status, r.stderr).toBe(0)
    return JSON.parse(r.stdout)
  }

  test('vitest output: top 5 files with seconds, one warning naming the files past the 60 s default', () => {
    const r = call()
    expect(r.default).toBe(60)
    expect(r.files[0]).toEqual(['test/b.test.ts', 75])
    expect(r.files.map((f: [string, number]) => f[0])).not.toContain('a single case inside b')
    const rows = r.vitest as string[]
    expect(rows).toHaveLength(1 + 5 + 1)            // header, top 5, warning
    expect(rows[1]).toContain('75.0')
    expect(rows[1]).toContain('test/b.test.ts')
    expect(rows[2]).toContain('test/e.test.ts')
    expect(rows.join('\n')).not.toContain('test/g.test.ts')
    expect(rows[6]).toContain('test/b.test.ts')
    expect(rows[6]).toContain('test/e.test.ts')
    expect(rows[6]).toContain('60')
  })

  test('.prdt/config.json track.slow_test_s overrides the threshold; a bad value falls back to 60', () => {
    expect(call({ track: { slow_test_s: 80 } }).default).toBe(80)
    expect(call({ track: { slow_test_s: 80 } }).vitest).toHaveLength(6)   // nothing past 80 s: no warning
    expect(call({ track: { slow_test_s: 'x' } }).default).toBe(60)
    expect(call({ track: { slow_test_s: -1 } }).default).toBe(60)
  })

  test('a non-vitest run (or no text) prints nothing and never raises', () => {
    const r = call()
    expect(r.plain).toEqual([])
    expect(r.none).toEqual([])
  })

  // QA d-v117-t1636-qa1: under an agent shell vitest 4 (no reporters configured) picks its `agent` reporter,
  // which prints no per-file lines — the notice has to come from the tracer's per-file spans instead.
  test('the notice prints under CLAUDECODE / AI_AGENT with no vitest reporter configured', () => {
    const fx = tmp('prdt-t1636-agent-')
    fs.writeFileSync(path.join(fx, 'vitest.config.mjs'), 'export default {}\n')
    fs.mkdirSync(path.join(fx, 'test'))
    fs.writeFileSync(path.join(fx, 'test', 'slow.test.ts'),
      "import { test } from 'vitest'\ntest('waits', async () => { await new Promise((r) => setTimeout(r, 2500)) })\n")
    fs.symlinkSync(path.join(CORE_ROOT, 'node_modules'), path.join(fx, 'node_modules'))
    const py = `
import importlib.machinery, importlib.util, json, os, subprocess, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
fx = sys.argv[2]
env, d = m._track_trace_env(fx)
env["CLAUDECODE"] = "1"; env["AI_AGENT"] = "claude-code"
r = subprocess.run(["node", os.path.join(sys.argv[3], "node_modules/vitest/vitest.mjs"), "run"], cwd=fx, env=env,
                   capture_output=True, text=True)
out = []
m._track_slow_report([r.stdout + r.stderr], 1.0, say=out.append, trace_dir=d)
import shutil; shutil.rmtree(d, ignore_errors=True)
print(json.dumps({"rc": r.returncode, "text_rows": m._track_slow_files(r.stdout + r.stderr), "report": out}))
`
    const r = spawnSync('python3', ['-I', '-c', py, path.join(CORE_ROOT, 'scripts', 'prdt'), fx, CORE_ROOT], {
      encoding: 'utf8', timeout: subprocessTimeout('quick'),
    })
    expect(r.status, r.stderr).toBe(0)
    const j = JSON.parse(r.stdout)
    expect(j.rc).toBe(0)
    expect(j.text_rows).toEqual([])                       // the agent reporter printed no per-file line
    const rows = j.report as string[]
    expect(rows.length).toBeGreaterThanOrEqual(3)         // header, the file, the warning past 1 s
    expect(rows[1]).toContain('test/slow.test.ts')
    expect(Number(/(\d+\.\d)/.exec(rows[1])![1])).toBeGreaterThanOrEqual(2)
  })
})
