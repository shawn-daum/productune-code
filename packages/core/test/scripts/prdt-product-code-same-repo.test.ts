/**
 * prdt-product-code-same-repo.test.ts — T-1529 (QA d-v117-t1529-qa2): two products are the same code repository
 * when their git common dir matches (a `git worktree`) OR a push remote URL matches after normalization (a second
 * clone). An added product whose `code.dir` is another checkout of another product's repo used to pass as its own
 * toplevel, so `prdt deploy push` sent an unprefixed tag `v1.2` to the other product's origin.
 *
 * Fixtures: fake bare remotes under a mkdtemp sandbox; nothing leaves it.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const T = 180_000

type P = { base: string; root: string; home: string; userHome: string }

function env(p: P): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: p.userHome, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  return e
}
function sandbox(): P {
  const base = fs.realpathSync(tmpDir('prdt-t1529-same-'))
  const p = { base, root: path.join(base, 'proj'), home: path.join(base, 'prdt-home'), userHome: path.join(base, 'user-home') }
  for (const d of [p.root, p.home, p.userHome]) fs.mkdirSync(d, { recursive: true })
  return p
}
function put(p: P, rel: string, body: string) {
  const f = path.join(p.root, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, body)
}
function git(p: P, cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: env(p) })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function cli(p: P, args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', env: env(p), timeout: 150_000 })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
function py(p: P, code: string) {
  const src = ['import sys, json', `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})`, 'import prdt_cli as c', 'R = sys.argv[1]', code].join('\n')
  const r = spawnSync('python3', ['-c', src, p.root], { cwd: p.root, encoding: 'utf8', env: env(p), timeout: 60_000 })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}
/** A git repo at `dir` (absolute) with main + dev, `docs/RELEASES.md` carrying `## v1.2` on dev; → dev sha. */
function repo(p: P, dir: string): string {
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true })
  git(p, dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'docs/RELEASES.md'), '# Releases\n\n## v1.0 — base\n')
  git(p, dir, 'add', '-A'); git(p, dir, 'commit', '-q', '-m', 'base'); git(p, dir, 'tag', 'v1.0')
  git(p, dir, 'checkout', '-q', '-b', 'dev')
  fs.writeFileSync(path.join(dir, 'docs/RELEASES.md'), '# Releases\n\n## v1.2 — x\n\n## v1.0 — base\n')
  git(p, dir, 'commit', '-q', '-am', 'docs: v1.2')
  const sha = git(p, dir, 'rev-parse', 'HEAD')
  git(p, dir, 'checkout', '-q', 'main')
  return sha
}
function origin(p: P, dir: string, name: string): string {
  const o = path.join(p.base, `${name}.git`)
  git(p, p.base, 'init', '-q', '--bare', '-b', 'main', o)
  git(p, dir, 'push', '-q', o, 'main', 'dev', 'v1.0')
  git(p, dir, 'remote', 'add', 'origin', o)
  return o
}
function deployDecision(p: P, product: string, tid: string, sha: string) {
  put(p, `docs/${product}/tickets/v1.2/${tid}.md`, ['---', `id: ${tid}`, 'slug: dep', 'type: decision', 'status: done', 'assignee: user',
    'place: deploy', `target: ${sha}`, 'created: 2026-11-16', '---', '', '## options', '', `| A | dev ${sha} | recommend |`, '',
    '## outcome', '', '사용자 「a」', 'Notes: RELEASES.md#v1.2', ''].join('\n'))
}
function base(p: P, cfg: object, products: string[]) {
  put(p, '.prdt/config.json', JSON.stringify(cfg) + '\n')
  const ps: Record<string, object> = {}
  for (const n of products.slice(1)) ps[n] = { stage: 'ship', version: 'v1.2' }
  put(p, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.2', current_task: null, products: ps }) + '\n')
  put(p, 'docs/_shared/.keep', '')
  for (const n of products) put(p, `docs/${n}/prd/PRD.md`, '# PRD\n')
}
const codeDirErr = (p: P, prod: string) => py(p, `print(json.dumps(c.product_code_dir_error(R, ${JSON.stringify(prod)})))`)

function homeWithOrigin(p: P, webDir: string) {
  base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'web', code: { dir: webDir } }] }, ['home', 'web'])
  const code = path.join(p.root, 'code')
  const sha = repo(p, code)
  const o = origin(p, code, 'home-origin')
  return { code, sha, o, main0: git(p, p.base, '--git-dir', o, 'rev-parse', 'main') }
}
function refusedNoTag(p: P, o: string, main0: string) {
  const err = codeDirErr(p, 'web')
  expect(err).toContain('web')
  expect(err).toContain('home')
  expect(py(p, 'print(json.dumps(c.deploy_config(R, "web")["error"]))')).toBeTruthy()
  expect(py(p, 'print(json.dumps([ps for ps, d in c.product_code_repos(R)]))')).toEqual([['home']])
  expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('web/v1.2')
  const cp = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'web/v1.2', '--json'])
  expect(cp.code).toBe(1)
  const r = cli(p, ['deploy', 'push', 'T-9'])
  expect(r.code).not.toBe(0)
  expect(r.out + r.err).toContain('is not a deploy destination of its own')
  expect(git(p, p.base, '--git-dir', o, 'rev-parse', 'main')).toBe(main0)
  expect(git(p, p.base, '--git-dir', o, 'tag')).toBe('v1.0')
}

describe('T-1529: a worktree or a second clone of another product\'s repo is that repo', () => {
  // QA r2 (a): `git worktree add` of home's repo, set as web's code.dir — its own toplevel, same common dir
  test('a git worktree of the first product\'s repo is refused naming both products; no tag is pushed', () => {
    const p = sandbox()
    const { code, sha, o, main0 } = homeWithOrigin(p, 'web-wt')
    git(p, code, 'worktree', 'add', '-q', path.join(p.root, 'web-wt'), 'dev')
    deployDecision(p, 'web', 'T-9', sha)
    expect(codeDirErr(p, 'web')).toContain("git common dir with product home's code repository")
    refusedNoTag(p, o, main0)
  }, T)

  // QA r2 (b): a second clone of home's origin, set as web's code.dir — another common dir, same push URL
  test('a second clone of the first product\'s origin is refused naming both products; no tag is pushed', () => {
    const p = sandbox()
    const { sha, o, main0 } = homeWithOrigin(p, 'web-clone')
    git(p, p.root, 'clone', '-q', o, path.join(p.root, 'web-clone'))
    deployDecision(p, 'web', 'T-9', sha)
    expect(codeDirErr(p, 'web')).toContain('deploy remote `origin` and product home')
    refusedNoTag(p, o, main0)
  }, T)

  test('a worktree of a repo with no remote is judged by common dir alone; a separate repo with no remote passes', () => {
    const p = sandbox()
    base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'web', code: { dir: 'web-wt' } }] }, ['home', 'web'])
    const code = path.join(p.root, 'code')
    repo(p, code)
    git(p, code, 'worktree', 'add', '-q', path.join(p.root, 'web-wt'), 'dev')
    expect(codeDirErr(p, 'web')).toContain('git common dir')
    repo(p, path.join(p.root, 'web-own'))
    put(p, '.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' }, products: [{ name: 'web', code: { dir: 'web-own' } }] }) + '\n')
    expect(codeDirErr(p, 'web')).toBeNull()
    expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('v1.2')
  }, T)

  test('two added products that are checkouts of one repo are both refused, each naming the other', () => {
    const p = sandbox()
    base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc', code: { dir: 'arc-code' } }, { name: 'bee', code: { dir: 'bee-wt' } }] },
      ['home', 'arc', 'bee'])
    repo(p, path.join(p.root, 'code'))
    repo(p, path.join(p.root, 'arc-code'))
    git(p, path.join(p.root, 'arc-code'), 'worktree', 'add', '-q', path.join(p.root, 'bee-wt'), 'dev')
    const a = codeDirErr(p, 'arc'), b = codeDirErr(p, 'bee')
    expect(a).toContain('bee'); expect(b).toContain('arc')
  }, T)

  // QA r3 (high): a local clone of home's WORKING checkout (non-bare, on dev — a checkout on main would hide the
  // push behind receive.denyCurrentBranch) as web's code.dir: web's deploy remote `origin` is home's checkout
  test('a local clone of the first product\'s non-bare checkout is refused; no tag or main lands in that checkout', () => {
    const p = sandbox()
    const { code, sha, o, main0 } = homeWithOrigin(p, 'web-clone')
    git(p, code, 'checkout', '-q', 'dev')
    git(p, p.root, 'clone', '-q', code, path.join(p.root, 'web-clone'))
    deployDecision(p, 'web', 'T-9', sha)
    const codeMain0 = git(p, code, 'rev-parse', 'main')
    const err = codeDirErr(p, 'web')
    expect(err).toContain('web'); expect(err).toContain('home')
    expect(err).toContain('deploy remote `origin`')
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(git(p, code, 'tag')).toBe('v1.0')
    expect(git(p, code, 'rev-parse', 'main')).toBe(codeMain0)
    expect(git(p, p.base, '--git-dir', o, 'rev-parse', 'main')).toBe(main0)
    expect(git(p, p.base, '--git-dir', o, 'tag')).toBe('v1.0')
  }, T)

  /** home (code) with origin home-origin; web-own = a separate repo with its own origin web-origin. */
  function twoRepos(p: P, webDeploy?: object) {
    const web: Record<string, unknown> = { name: 'web', code: { dir: 'web-own' } }
    if (webDeploy) web.deploy = webDeploy
    base(p, { slug: 'home', code: { dir: 'code' }, products: [web] }, ['home', 'web'])
    const code = path.join(p.root, 'code'), own = path.join(p.root, 'web-own')
    repo(p, code); const webSha = repo(p, own)
    const ho = origin(p, code, 'home-origin')
    origin(p, own, 'web-origin')
    return { code, own, ho, webSha }
  }

  // QA r3 (medium): two separate repos that both keep a third remote are not one destination
  test('two separate repos sharing a third remote (template) pass; web keeps its unprefixed tag', () => {
    const p = sandbox()
    const { code, own } = twoRepos(p)
    const tpl = path.join(p.base, 'template.git')
    git(p, p.base, 'init', '-q', '--bare', '-b', 'main', tpl)
    git(p, code, 'remote', 'add', 'template', tpl)
    git(p, own, 'remote', 'add', 'template', 'https://github.com/acme/template.git')
    git(p, code, 'remote', 'add', 'tpl2', 'https://github.com/acme/template.git')
    expect(codeDirErr(p, 'web')).toBeNull()
    expect(py(p, 'print(json.dumps([ps for ps, d in c.product_code_repos(R)]))')).toEqual([['home'], ['web']])
    expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('v1.2')
  }, T)

  test('a fork keeping the first product\'s origin as `upstream` passes; deploying to that upstream is refused', () => {
    const p = sandbox()
    const { own, ho } = twoRepos(p)
    git(p, own, 'remote', 'add', 'upstream', ho)
    expect(codeDirErr(p, 'web')).toBeNull()
    expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('v1.2')
    const p2 = sandbox()
    const r2 = twoRepos(p2, { remote: 'upstream' })
    git(p2, r2.own, 'remote', 'add', 'upstream', r2.ho)
    const err = codeDirErr(p2, 'web')
    expect(err).toContain('deploy remote `upstream`'); expect(err).toContain('home')
  }, T)

  test('a destination given as a network URL matches across URL case, scp absolute path and `.GIT`', () => {
    const p = sandbox()
    const { code, own } = twoRepos(p)
    git(p, code, 'remote', 'set-url', 'origin', 'git@github.com:/Acme/Home.GIT')
    git(p, own, 'remote', 'set-url', 'origin', 'https://github.com/acme/home/')
    expect(codeDirErr(p, 'web')).toContain('home')
    git(p, own, 'remote', 'set-url', 'origin', 'https://github.com/acme/web')
    expect(codeDirErr(p, 'web')).toBeNull()
  }, T)

  test('push URLs compare without scheme, user, `.git` suffix or trailing slash', () => {
    const p = sandbox()
    const n = (u: string) => py(p, `print(json.dumps(c._norm_remote_url(${JSON.stringify(u)}, R)))`)
    const k = n('https://github.com/acme/web.git')
    for (const u of ['git@github.com:acme/web', 'ssh://git@github.com/acme/web/', 'https://user@GitHub.com/acme/web', 'git://github.com/acme/web.git/',
      'git@github.com:/acme/web.git', 'https://github.com/Acme/Web.GIT', 'ssh://git@github.com:22/ACME/web'])
      expect(n(u), u).toBe(k)
    expect(n('https://github.com/acme/web2.git')).not.toBe(k)
    expect(n(path.join(p.base, 'o.git'))).toBe(n(`file://${path.join(p.base, 'o.git')}/`))
  }, T)

  // QA r4 (high, d-v117-t1529-qa4): a local deploy remote is the repository git's local transport opens —
  // `<p>/.git`, `<p>`, `<p>.git/.git`, `<p>.git`, a gitfile — not the literal string of the path
  describe('a local deploy remote resolves to the repository git would open', () => {
    const variants: [string, (p: P, ho: string, own: string) => string][] = [
      ['absolute path without .git', (p, ho) => ho.replace(/\.git$/, '')],
      ['file:// URL without .git', (p, ho) => `file://${ho.replace(/\.git$/, '')}`],
      ['relative path without .git', (p, ho, own) => path.relative(own, ho).replace(/\.git$/, '')],
      ['a gitfile pointing at it', (p, ho) => { const f = path.join(p.base, 'home-link'); fs.writeFileSync(f, `gitdir: ${ho}\n`); return f }],
    ]
    for (const [name, url] of variants) {
      test(`web's deploy remote as ${name} of home's origin is refused; no ref lands in home's origin`, () => {
        const p = sandbox()
        const { own, ho, webSha } = twoRepos(p)
        const u = url(p, ho, own)
        git(p, own, 'remote', 'set-url', 'origin', u)
        // git itself opens home's origin through that URL
        expect(git(p, own, 'ls-remote', 'origin', 'refs/heads/main')).toContain(git(p, p.base, '--git-dir', ho, 'rev-parse', 'main'))
        deployDecision(p, 'web', 'T-9', webSha)
        const main0 = git(p, p.base, '--git-dir', ho, 'rev-parse', 'main')
        const err = codeDirErr(p, 'web')
        expect(err).toContain('web'); expect(err).toContain('home')
        expect(err).toContain('both push to')
        expect(py(p, 'print(json.dumps([ps for ps, d in c.product_code_repos(R)]))')).toEqual([['home']])
        const r = cli(p, ['deploy', 'push', 'T-9'])
        expect(r.code).not.toBe(0)
        expect(r.out + r.err).toContain('is not a deploy destination of its own')
        expect(git(p, p.base, '--git-dir', ho, 'rev-parse', 'main')).toBe(main0)
        expect(git(p, p.base, '--git-dir', ho, 'tag')).toBe('v1.0')
      }, T)
    }

    test('a symlinked last segment: `<p>.git` is taken off the literal path, not its realpath (QA r5)', () => {
      const p = sandbox()
      const { own, ho, webSha } = twoRepos(p)
      // URL = <b>/S/foo; S/foo -> T/bar (plain dir); S/foo.git -> home's origin; T/bar.git = web's own origin
      const S = path.join(p.base, 'S'), T2 = path.join(p.base, 'T')
      fs.mkdirSync(S); fs.mkdirSync(path.join(T2, 'bar'), { recursive: true })
      fs.symlinkSync(path.join(T2, 'bar'), path.join(S, 'foo'))
      fs.symlinkSync(ho, path.join(S, 'foo.git'))
      fs.renameSync(path.join(p.base, 'web-origin.git'), path.join(T2, 'bar.git'))
      git(p, own, 'remote', 'set-url', 'origin', path.join(S, 'foo'))
      const main0 = git(p, p.base, '--git-dir', ho, 'rev-parse', 'main')
      expect(git(p, own, 'ls-remote', 'origin', 'refs/heads/main')).toContain(main0)   // git opens home's origin
      deployDecision(p, 'web', 'T-9', webSha)
      const err = codeDirErr(p, 'web')
      expect(err).toContain('both push to')
      const r = cli(p, ['deploy', 'push', 'T-9'])
      expect(r.code).not.toBe(0)
      expect(r.out + r.err).toContain('is not a deploy destination of its own')
      expect(git(p, p.base, '--git-dir', ho, 'rev-parse', 'main')).toBe(main0)
      expect(git(p, p.base, '--git-dir', ho, 'tag')).toBe('v1.0')
    }, T)

    test('home origin `<path>` and web origin `<path>.git` are one destination', () => {
      const p = sandbox()
      const { code, own, ho } = twoRepos(p)
      git(p, code, 'remote', 'set-url', 'origin', ho.replace(/\.git$/, ''))
      git(p, own, 'remote', 'set-url', 'origin', ho)
      const err = codeDirErr(p, 'web')
      expect(err).toContain('both push to')
      expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('web/v1.2')
    }, T)

    test('a local deploy remote git would not open is refused with a reason (fail closed), not keyed by its string', () => {
      const p = sandbox()
      const { own } = twoRepos(p)
      fs.writeFileSync(path.join(p.base, 'junk'), 'not a repo\n')
      fs.mkdirSync(path.join(p.base, 'empty-dir'))
      for (const u of [path.join(p.base, 'nowhere'), path.join(p.base, 'junk'), path.join(p.base, 'empty-dir'), 'file://' + path.join(p.base, 'nowhere')]) {
        git(p, own, 'remote', 'set-url', 'origin', u)
        const err = codeDirErr(p, 'web')
        expect(err, u).toContain('git would not open as a repository')
        expect(err, u).toContain('deploy remote `origin`')
        expect(py(p, 'print(json.dumps([ps for ps, d in c.product_code_repos(R)]))')).toEqual([['home']])
      }
    }, T)
  })
})
