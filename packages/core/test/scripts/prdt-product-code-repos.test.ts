/**
 * prdt-product-code-repos.test.ts — T-1529: the push · tag · promotion checks read each product's own code repo.
 *
 * Fixture: first product `home` (code/), added product `arc` with its own repo (arc-code/), added product `bee`
 * without `code.dir` (shares code/, T-1528 — a PO decision). Each check must look at arc-code/ for arc, and must
 * read code/ once only (bee never doubles a line).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const T = 180_000

let root: string
let home: string
let userHome: string

function env(): NodeJS.ProcessEnv {
  return { ...process.env, HOME: userHome, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
}
function put(rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: env() })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function cli(args: string[], cwd = root) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd, encoding: 'utf8', env: env(), timeout: 150_000 })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
function py(code: string, cwd = root) {
  const src = ['import sys, json', `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})`, 'import prdt_cli as c', code].join('\n')
  const r = spawnSync('python3', ['-c', src, root], { cwd, encoding: 'utf8', env: env(), timeout: 60_000 })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}
function repo(dir: string) {
  const d = path.join(root, dir)
  fs.mkdirSync(d, { recursive: true })
  git(d, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(d, 'a.txt'), 'a\n')
  git(d, 'add', 'a.txt')
  git(d, 'commit', '-q', '-m', 'init')
  git(d, 'branch', 'dev')
  return d
}
const hookPath = (dir: string) => path.join(root, dir, '.git', 'hooks', 'pre-push')
// doctor prints a finding twice by design: its `⚠` line, and again (tag stripped, cut at 160 chars) as a
// `doctor:    mismatch ·` line under the verdict. Whether that second copy still holds the whole hook path
// depends on the temp dir's length (TMPDIR=/tmp keeps it, macOS /var/folders/… cuts it), so "installed once"
// counts the finding lines only.
const findings = (out: string, needle: string) => out.split('\n').filter((l) => l.startsWith('⚠ ') && l.includes(needle)).length

beforeAll(() => {
  const base = fs.realpathSync(tmpDir('prdt-t1529-'))
  root = path.join(base, 'proj')
  home = path.join(base, 'prdt-home')
  userHome = path.join(base, 'user-home')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(userHome, { recursive: true })
  put('.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' },
    products: [{ name: 'arc', code: { dir: 'arc-code' } }, { name: 'bee' }] }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.2', current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  for (const p of ['home', 'arc', 'bee']) put(`docs/${p}/prd/PRD.md`, '# PRD\n')
  put('docs/arc/tickets/v1.0/T-9.md', '---\nid: T-9\nslug: arc-work\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-11-19\n---\n')
  put('docs/bee/tickets/v1.0/T-7.md', '---\nid: T-7\nslug: bee-work\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-11-19\n---\n')
  repo('code')
  const arc = repo('arc-code')
  // arc's main: a PR merge (promotion evidence), a cut tag with no release-notes section, a README naming a dead path
  fs.writeFileSync(path.join(arc, 'README.md'), '# arc\n\n```bash\ncat docs/missing-file.md\n```\n')
  fs.mkdirSync(path.join(arc, 'packages/core/scripts'), { recursive: true })
  fs.writeFileSync(path.join(arc, 'packages/core/scripts/prdt_cli.py'), 'PERSONAS = ("po",)\nSTAGES = ("build",)\n')
  fs.mkdirSync(path.join(arc, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(arc, 'docs/RELEASES.md'), '# Releases\n')
  git(arc, 'add', '-A')
  git(arc, 'commit', '-q', '-m', 'Merge pull request #3 from someone/feature')
  git(arc, 'tag', 'v1.0')
  fs.mkdirSync(path.join(arc, '.git', 'prdt-cloud'), { recursive: true })
  fs.writeFileSync(path.join(arc, '.git', 'prdt-cloud', 'carve-out-off.json'), JSON.stringify({ ts: '2026-11-19', reason: 'arc-off-marker' }))
  fs.writeFileSync(path.join(arc, '.env.dev'), 'ARC_ONLY_KEY=@machine\n')
  fs.writeFileSync(path.join(root, 'code', '.env.dev'), 'HOME_ONLY_KEY=@machine\n')
})

describe('T-1529: push · tag · promotion checks per product code repo', () => {
  test('product_code_repos: arc has its own repo, bee is counted under the shared one', () => {
    const r = py('print(json.dumps([[ps, str(cd)] for ps, cd in c.product_code_repos(sys.argv[1])]))')
    expect(r).toEqual([[['home', 'bee'], path.join(root, 'code')], [['arc'], path.join(root, 'arc-code')]])
  }, T)

  test('doctor installs the managed pre-push in each repo once and reads arc-code for promotion · release notes · README · cloud', () => {
    const r = cli(['doctor'])
    const out = r.out + r.err
    expect(fs.readFileSync(hookPath('code'), 'utf8')).toContain('productune managed pre-push hook')
    expect(fs.readFileSync(hookPath('arc-code'), 'utf8')).toContain('productune managed pre-push hook')
    expect(findings(out, `installed at ${hookPath('arc-code')}`)).toBe(1)
    expect(findings(out, `installed at ${hookPath('code')}`)).toBe(1)
    expect(out).toMatch(/promotion to main here goes through a PR[^\n]*Merge pull request #3/)
    expect(out).toContain('release-notes: tag(s) v1.0 cut with no matching `## <version>` section in arc-code/docs/RELEASES.md')
    expect(out).toMatch(/readme: arc-code\/README.md names path `[^`]*missing-file.md`/)
    expect(out).toContain('arc-off-marker')
    expect(out).not.toMatch(/\(bee\)|\(home, bee\)/)
  }, T)

  test('attest prepush --product arc pins arc-code\'s own foreign hook; an unknown product is refused', () => {
    const body = '#!/bin/sh\n# org hook\nexit 0\n'
    fs.writeFileSync(hookPath('arc-code'), body, { mode: 0o755 })
    try {
      const r = cli(['attest', 'prepush', '--product', 'arc', '--blocks-main', 'no', '--hotfix-escape', 'no', '--reason', 'read it: exits 0'])
      expect(r.code, r.err).toBe(0)
      const cfg = JSON.parse(fs.readFileSync(path.join(root, '.prdt/config.json'), 'utf8'))
      expect(cfg.git.prepush_reading.sha256).toBe(crypto.createHash('sha256').update(body).digest('hex'))
      expect(cfg.products).toHaveLength(2)
      const bad = cli(['attest', 'prepush', '--product', 'nope', '--blocks-main', 'no', '--hotfix-escape', 'no', '--reason', 'x'])
      expect(bad.code).not.toBe(0)
      expect(bad.err).toContain('is not a product of this project')
    } finally {
      const cfgP = path.join(root, '.prdt/config.json')
      const cfg = JSON.parse(fs.readFileSync(cfgP, 'utf8'))
      delete cfg.git
      fs.writeFileSync(cfgP, JSON.stringify(cfg) + '\n')
      fs.rmSync(hookPath('arc-code'))
    }
  }, T)

  test('track open cuts an arc ticket\'s track from arc-code, a bee ticket\'s from the shared code repo', () => {
    const a = cli(['track', 'open', 'T-9'])
    expect(a.code, a.err).toBe(0)
    expect(git(path.join(root, 'arc-code'), 'branch', '--list', 'track/T-9')).toContain('track/T-9')
    expect(git(path.join(root, 'code'), 'branch', '--list', 'track/T-9')).toBe('')
    const b = cli(['track', 'open', 'T-7'])
    expect(b.code, b.err).toBe(0)
    expect(git(path.join(root, 'code'), 'branch', '--list', 'track/T-7')).toContain('track/T-7')
    expect(cli(['track', 'drop', 'T-9', '--force']).code).toBe(0)
    expect(cli(['track', 'drop', 'T-7', '--force']).code).toBe(0)
  }, T)

  test('test cloud T-9 --reenable clears arc-code\'s carve-out-off record, not the first product\'s', () => {
    const off = path.join(root, 'arc-code', '.git', 'prdt-cloud', 'carve-out-off.json')
    const before = fs.readFileSync(off, 'utf8')
    try {
      const r = cli(['test', 'cloud', 'T-9', '--reenable'])
      expect(r.code, r.err).toBe(0)
      expect(r.out).toContain('re-enabled')
      expect(fs.existsSync(off)).toBe(false)
    } finally { fs.writeFileSync(off, before) }
  }, T)

  test('env: inside arc-code the product code keys are arc-code\'s, named arc; inside code/ they stay the first product\'s', () => {
    const q = 'print(json.dumps(c._env_dev_refs()))'
    expect(py(q, path.join(root, 'arc-code'))).toEqual(['arc', '.env.dev', ['ARC_ONLY_KEY'], []])
    expect(py(q, path.join(root, 'code'))).toEqual(['proj', '.env.dev', ['HOME_ONLY_KEY'], []])
  }, T)
})
