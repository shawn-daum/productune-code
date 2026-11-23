/**
 * prdt-product-code-toplevel.test.ts — T-1529 (QA d-v117-t1529-qa1): a product's code repo is judged by its git
 * toplevel, never by its path. git climbs from a folder to the enclosing repo, so an added product whose
 * `code.dir` is not the toplevel of its own repo (`.`, `docs`, `.prdt`, a subfolder of another product's repo,
 * a symlink out of the project) used to deploy, tag and be listed as if it were its own repo. A ticket id under
 * two products, and a config product name that is not a product key, used to be resolved silently.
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
  const base = fs.realpathSync(tmpDir('prdt-t1529-top-'))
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

describe('T-1529: an added product\'s code.dir must be the toplevel of its own git repo', () => {
  // QA sub.sh: `code/web` is a tracked subfolder of home's repo `code/`; git climbs to `code/`
  test('a subfolder of another product\'s repo is refused: deploy push sends nothing, doctor lists the repo once, the tag is prefixed', () => {
    const p = sandbox()
    base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'web', code: { dir: 'code/web' } }] }, ['home', 'web'])
    const code = path.join(p.root, 'code')
    fs.mkdirSync(path.join(code, 'web'), { recursive: true }); fs.writeFileSync(path.join(code, 'web/.keep'), 'k\n')
    const sha = repo(p, code)
    const o = origin(p, code, 'home-origin')
    const main0 = git(p, p.base, '--git-dir', o, 'rev-parse', 'main')
    deployDecision(p, 'web', 'T-9', sha)
    expect(codeDirErr(p, 'web')).toContain('is not the top folder of its own git repository')
    expect(py(p, 'print(json.dumps([[ps, str(d)] for ps, d in c.product_code_repos(R)]))')).toEqual([[['home'], code]])
    expect(py(p, 'print(json.dumps(c.deploy_tag(R, "web/v1.2")))')).toBe('web/v1.2')
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.out + r.err).toContain('is not the top folder of its own git repository')
    expect(git(p, p.base, '--git-dir', o, 'rev-parse', 'main')).toBe(main0)
    expect(git(p, p.base, '--git-dir', o, 'tag')).toBe('v1.0')
    const doc = cli(p, ['doctor'])
    // the `⚠` finding lines only: doctor repeats each finding under its verdict, cut at 160 chars, so a raw count
    // reads 2 when the temp dir is short (TMPDIR=/tmp) and 1 when it is long
    const installed = (doc.out + doc.err).split('\n')
      .filter((l) => l.startsWith('⚠ ') && l.includes(`installed at ${path.join(code, '.git/hooks/pre-push')}`))
    expect(installed.length).toBeLessThanOrEqual(1)
    expect(doc.out + doc.err).not.toContain('(web)')
  }, T)

  // QA climb.sh: the project root is itself a git repo; code.dir `h2` is a plain folder inside it
  test('a plain folder inside the project repo is refused: deploy push does not push the project repo\'s origin', () => {
    const p = sandbox()
    base(p, { slug: 'home', products: [{ name: 'home2', code: { dir: 'h2' } }] }, ['home', 'home2'])
    put(p, '.gitignore', '.prdt/\n/docs/*/\n'); put(p, 'h2/.keep', 'k\n')
    const sha = repo(p, p.root)
    const o = origin(p, p.root, 'proj-origin')
    const main0 = git(p, p.base, '--git-dir', o, 'rev-parse', 'main')
    deployDecision(p, 'home2', 'T-9', sha)
    expect(codeDirErr(p, 'home2')).toContain('is not the top folder of its own git repository')
    const cp = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'home2/v1.2', '--json'])
    expect(cp.code).toBe(1)
    expect(JSON.parse(cp.out)).toMatchObject({ ok: false, missing: 'code-dir' })
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(git(p, p.base, '--git-dir', o, 'rev-parse', 'main')).toBe(main0)
    expect(git(p, p.base, '--git-dir', o, 'tag')).toBe('v1.0')
  }, T)

  test('`.`, `./`, `docs`, `.prdt`, a symlink out of the project are refused; the product\'s own repo passes', () => {
    const p = sandbox()
    base(p, { slug: 'home', products: [{ name: 'arc' }] }, ['home', 'arc'])
    repo(p, p.root)   // the project root is a repo: `.` IS a toplevel, still refused
    const ext = path.join(p.base, 'ext')
    repo(p, ext)
    fs.symlinkSync(ext, path.join(p.root, 'ext-link'))
    repo(p, path.join(p.root, 'arc-code'))
    const set = (dir: string) => put(p, '.prdt/config.json', JSON.stringify({ slug: 'home', products: [{ name: 'arc', code: { dir } }] }) + '\n')
    for (const dir of ['.', './', 'docs', '.prdt', 'ext-link']) {
      set(dir)
      expect(codeDirErr(p, 'arc'), dir).toBeTruthy()
      expect(py(p, 'print(json.dumps(c.deploy_config(R, "arc")["error"]))'), dir).toBeTruthy()
      expect(py(p, 'print(json.dumps(len(c.product_code_repos(R))))'), dir).toBe(1)
    }
    set('ext-link')
    expect(codeDirErr(p, 'arc')).toContain('outside the project')
    set('arc-code')
    expect(codeDirErr(p, 'arc')).toBeNull()
    expect(py(p, 'print(json.dumps(len(c.product_code_repos(R))))')).toBe(2)
    // products without code.dir keep sharing the project repo
    put(p, '.prdt/config.json', JSON.stringify({ slug: 'home', products: [{ name: 'arc' }] }) + '\n')
    expect(codeDirErr(p, 'arc')).toBeNull()
  }, T)

  test('two products resolving to one toplevel are one repo: listed together, tags prefixed <product>/vX', () => {
    const p = sandbox()
    base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc', code: { dir: 'arc-code' } }, { name: 'bee', code: { dir: 'bee-link' } }] },
      ['home', 'arc', 'bee'])
    repo(p, path.join(p.root, 'code'))
    repo(p, path.join(p.root, 'arc-code'))
    fs.symlinkSync(path.join(p.root, 'arc-code'), path.join(p.root, 'bee-link'))
    const repos = py(p, 'print(json.dumps([[ps, str(d)] for ps, d in c.product_code_repos(R)]))')
    expect(repos.map((x: [string[], string]) => x[0])).toEqual([['home'], ['arc', 'bee']])
    expect(py(p, 'print(json.dumps([c.deploy_tag(R, "arc/v1.2"), c.deploy_tag(R, "bee/v1.2"), c.deploy_tag(R, "v1.2")]))'))
      .toEqual(['arc/v1.2', 'bee/v1.2', 'v1.2'])
    if (process.platform === 'darwin') {   // case-insensitive APFS: `ARC-CODE` is the same folder, so the same repo
      put(p, '.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' },
        products: [{ name: 'arc', code: { dir: 'arc-code' } }, { name: 'bee', code: { dir: 'ARC-CODE' } }] }) + '\n')
      const same = fs.existsSync(path.join(p.root, 'ARC-CODE'))
      if (same) {
        expect(py(p, 'print(json.dumps([ps for ps, d in c.product_code_repos(R)]))')).toEqual([['home'], ['arc', 'bee']])
        expect(py(p, 'print(json.dumps(c.deploy_tag(R, "bee/v1.2")))')).toBe('bee/v1.2')
      }
    }
  }, T)
})

describe('T-1529: a ticket id under more than one product is refused', () => {
  test('track open · test cloud · deploy push name both paths; nothing is cut in either repo', () => {
    const p = sandbox()
    base(p, { slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc', code: { dir: 'arc-code' } }] }, ['home', 'arc'])
    repo(p, path.join(p.root, 'code'))
    const sha = repo(p, path.join(p.root, 'arc-code'))
    deployDecision(p, 'arc', 'T-9', sha)
    put(p, 'docs/home/tickets/backlog/T-9-stray.md', '---\nid: T-9\nslug: stray\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-11-19\n---\n')
    const both = ['docs/arc/tickets/v1.2/T-9.md', 'docs/home/tickets/backlog/T-9-stray.md']
    const t = cli(p, ['track', 'open', 'T-9'])
    expect(t.code).not.toBe(0)
    for (const f of both) expect(t.out + t.err).toContain(f)
    expect(git(p, path.join(p.root, 'code'), 'branch', '--list', 'track/T-9')).toBe('')
    expect(git(p, path.join(p.root, 'arc-code'), 'branch', '--list', 'track/T-9')).toBe('')
    const c = cli(p, ['test', 'cloud', 'T-9', '--reenable'])
    expect(c.code).not.toBe(0)
    for (const f of both) expect(c.out + c.err).toContain(f)
    const d = cli(p, ['deploy', 'push', 'T-9'])
    expect(d.code).not.toBe(0)
    for (const f of both) expect(d.out + d.err).toContain(f)
  }, T)
})

describe('T-1529: a config product name that is not a product key', () => {
  test('`Home2` is reported by deploy_config_warnings and refused by deploy', () => {
    const p = sandbox()
    base(p, { slug: 'home', products: [{ name: 'Home2', code: { dir: 'h2' } }] }, ['home', 'home2'])
    const sha = repo(p, p.root)
    repo(p, path.join(p.root, 'h2'))
    deployDecision(p, 'home2', 'T-9', sha)
    const w = py(p, 'print(json.dumps(c.deploy_config_warnings(R)))')
    expect(w.join('\n')).toContain('Home2')
    expect(w.length).toBe(1)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.out + r.err).toContain('Home2')
  }, T)
})
