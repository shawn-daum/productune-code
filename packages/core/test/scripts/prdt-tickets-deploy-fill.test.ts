/**
 * prdt-tickets-deploy-fill.test.ts — T-1568 (deploy design §6 I7): `prdt tickets new --type decision
 * --place deploy` writes `target:` = the full oid of local `dev` and row A of `options`: that commit, its
 * tree, the commits since the last version tag (n, merges excluded), how many name no ticket of this
 * version folder (k; `deps` of the folder's `type: ops` tickets count as in it), and whether RELEASES.md at
 * that commit has `## <version>`. Once the user answers and the ticket closes, `check-place --target`
 * (the reader `prdt deploy merge|push|record` use) accepts it.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000

const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function tmp(prefix: string) { return fs.realpathSync(tmpDir(prefix)) }

// Legacy code layout (the project root is the code repo). Tickets and .prdt are git-ignored.
// main: base, tag v1.1. dev: 4 non-merge commits after v1.1 — T-005 (filed in v1.2), T-077 (an ops
// ticket's dep), one with no id, the notes commit (T-005) — so n = 4, k = 1.
function repo(o: { notes?: boolean; tag?: boolean } = {}) {
  const root = path.join(tmp('prdt-t1568-'), 'proj')
  const home = tmp('prdt-t1568-home-')
  const put = (rel: string, body: string) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
  put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.2', current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  put('docs/home/prd/PRD.md', '# PRD\n')
  put('.gitignore', '.prdt/\ndocs/home/\ndocs/_shared/\n')
  put('docs/RELEASES.md', '# Releases\n\n## v1.1 — base\n')
  git(root, ['init', '-q', '-b', 'main']); git(root, ['add', '.gitignore', 'docs/RELEASES.md']); git(root, ['commit', '-q', '-m', 'base'])
  if (o.tag !== false) git(root, ['tag', 'v1.1'])
  git(root, ['tag', 'vendor-sync'])   // not a version tag: never the "last tag"
  git(root, ['checkout', '-q', '-b', 'dev'])
  const commit = (f: string, msg: string) => { put(f, msg); git(root, ['add', f]); git(root, ['commit', '-q', '-m', msg]) }
  commit('a.txt', 'feat: a (T-005)')
  commit('b.txt', 'fix: b (T-077)')
  commit('c.txt', 'chore: stray')
  if (o.notes !== false) {
    put('docs/RELEASES.md', '# Releases\n\n## v1.2 — next\n\n## v1.1 — base\n')
    git(root, ['add', 'docs/RELEASES.md']); git(root, ['commit', '-q', '-m', 'docs: v1.2 release notes (T-005)'])
  } else commit('d.txt', 'docs: more (T-005)')
  put('docs/home/tickets/v1.2/T-005.md', '---\nid: T-005\nslug: a\ntype: impl\nstatus: done\nassignee: developer\ncreated: 2026-11-16\n---\n')
  put('docs/home/tickets/v1.2/T-006.md', '---\nid: T-006\nslug: ops\ntype: ops\nstatus: open\nassignee: po\ndeps: [T-077]\ncreated: 2026-11-16\n---\n')
  put('docs/home/tickets/v1.3/T-077.md', '---\nid: T-077\nslug: b\ntype: impl\nstatus: done\nassignee: developer\ncreated: 2026-11-16\n---\n')
  return { root, home, put, dev: git(root, ['rev-parse', 'dev']) }
}
function cli(p: { root: string; home: string }, args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC' } })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const newDeploy = (p: any, extra: string[] = []) =>
  cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'ship', '--place', 'deploy', ...extra])
const created = (p: any, ver = 'v1.2', id = 'T-078') =>
  fs.readFileSync(path.join(p.root, 'docs/home/tickets', ver, `${id}.md`), 'utf8')

describe('prdt tickets new --place deploy fills what ships (T-1568)', () => {
  test('writes target: = dev oid and row A with tree · n · k · notes; check-place accepts it once closed', () => {
    const p = repo()
    const r = newDeploy(p)
    expect(r.code, r.err).toBe(0)
    const text = created(p)
    const tree = git(p.root, ['rev-parse', `${p.dev}^{tree}`])
    expect(text).toMatch(new RegExp(`\\nplace: deploy\\ntarget: ${p.dev}\\n`))
    expect(text).toContain(`| A. 이대로 배포 | 대상: dev \`${p.dev}\` (tree \`${tree.slice(0, 8)}\`) · v1.1 뒤 커밋 4개 · 이 버전 티켓 밖 커밋 1개 · RELEASES.md \`## v1.2\` 포함 |`)
    expect(text).toContain('| B. 번호로 고침 |')
    expect(cli(p, ['tickets', 'fmt', '--check']).out).not.toContain('T-078')

    // still open → refused; the user answers, the PO closes it → the merge commit's tree matches
    const chk = (sha: string) => cli(p, ['tickets', 'check-place', '--place', 'deploy', '--target', sha, '--json'])
    expect(JSON.parse(chk(p.dev).out)).toMatchObject({ ok: false, missing: 'not-closed', ticket: 'T-078' })
    const f = path.join(p.root, 'docs/home/tickets/v1.2/T-078.md')
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('status: open', 'status: done')
      .replace('## outcome\n', '## outcome\n\n사용자 「a」\n'))
    git(p.root, ['checkout', '-q', 'main']); git(p.root, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #2', 'dev'])
    const merge = git(p.root, ['rev-parse', 'HEAD'])
    for (const sha of [p.dev, merge]) {
      const c = chk(sha)
      expect(c.code, c.out).toBe(0)
      expect(JSON.parse(c.out)).toMatchObject({ ok: true, ticket: 'T-078', version: 'v1.2' })
    }
  }, T)

  test('without the notes section the row says so and a hint names the order; without a version tag, n counts from the root', () => {
    const p = repo({ notes: false, tag: false })
    const r = newDeploy(p)
    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain('has no `## v1.2`')
    expect(created(p)).toContain('· 직전 tag 없음 · 커밋 5개 · 이 버전 티켓 밖 커밋 2개 · RELEASES.md 에 `## v1.2` 없음 |')
  }, T)

  test('k is counted against the folder the decision lands in (--version)', () => {
    const p = repo()
    expect(newDeploy(p, ['--version', 'v1.3']).code).toBe(0)
    // v1.3 holds T-077 only: T-005 (×2) and the stray commit are outside
    expect(created(p, 'v1.3')).toContain('· v1.1 뒤 커밋 4개 · 이 버전 티켓 밖 커밋 3개 · RELEASES.md 에 `## v1.3` 없음 |')
  }, T)

  test('no dev branch → written as before (no target:, plain scaffold) with a hint', () => {
    const p = repo()
    git(p.root, ['checkout', '-q', 'main']); git(p.root, ['branch', '-q', '-D', 'dev'])
    const r = newDeploy(p)
    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain('no `dev` branch')
    const t = created(p)
    expect(t).not.toContain('target:')
    expect(t).toContain('| 선택지 | pros | cons | trade-off | recommend |')
  }, T)

  test('other places and types are unchanged: no target:, the plain options scaffold', () => {
    const p = repo()
    expect(cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'gate', '--place', 'build-entry']).code).toBe(0)
    const t = created(p)
    expect(t).not.toContain('target:')
    expect(t).toContain('| 선택지 | pros | cons | trade-off | recommend |')
    expect(cli(p, ['tickets', 'new', '--type', 'impl', '--slug', 'work']).code).toBe(0)
    expect(created(p, 'v1.2', 'T-079')).not.toContain('target:')
  }, T)

  test('an added product reads its own code.dir and folder', () => {
    const root = path.join(tmp('prdt-t1568-mp-'), 'proj')
    const home = tmp('prdt-t1568-mp-home-')
    const put = (rel: string, body: string) => { const q = path.join(root, rel); fs.mkdirSync(path.dirname(q), { recursive: true }); fs.writeFileSync(q, body) }
    put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'app', code: { dir: 'app-code' } }] }) + '\n')
    put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.2', current_task: null,
      products: { app: { stage: 'ship', version: 'v2.0' } } }) + '\n')
    put('docs/_shared/.keep', ''); put('docs/home/prd/PRD.md', '# PRD\n'); put('docs/app/prd/PRD.md', '# PRD\n')
    const code = path.join(root, 'app-code')
    put('app-code/docs/RELEASES.md', '# Releases\n\n## v2.0 — app\n')
    git(code, ['init', '-q', '-b', 'dev']); git(code, ['add', '.']); git(code, ['commit', '-q', '-m', 'feat: app (T-APP-001)'])
    put('docs/app/tickets/v2.0/T-APP-001.md', '---\nid: T-APP-001\nslug: a\ntype: impl\nstatus: done\nassignee: developer\ncreated: 2026-11-16\n---\n')
    const p = { root, home }
    const r = cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'ship', '--place', 'deploy', '--product', 'app'])
    expect(r.code, r.err).toBe(0)
    const dir = path.join(root, 'docs/app/tickets/v2.0')
    const f = fs.readdirSync(dir).find(n => n !== 'T-APP-001.md')!
    const t = fs.readFileSync(path.join(dir, f), 'utf8')
    expect(t).toContain(`target: ${git(code, ['rev-parse', 'dev'])}`)
    expect(t).toContain('· 직전 tag 없음 · 커밋 1개 · 이 버전 티켓 밖 커밋 0개 · RELEASES.md `## v2.0` 포함 |')
  }, T)

  // QA d-v117-t1568-qa1: a git wrapper first on PATH fails one call; row A must not show a confident value
  test('a failing tree · tag --merged · log call leaves that value unfilled with a hint; target: still written', () => {
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    const bin = tmp('prdt-t1568-bin-')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case "$FAIL_GIT" in
  tree) for a in "$@"; do case "$a" in *'^{tree}') exit 128;; esac; done;;
  tag) [ "$3" = tag ] && [ "$4" = --merged ] && exit 128;;
  log) [ "$3" = log ] && exit 128;;
esac
exec "${realGit}" "$@"
`, { mode: 0o755 })
    const run = (p: any, fail: string) => {
      const r = spawnSync('python3', [PRDT_CLI, 'tickets', 'new', '--type', 'decision', '--slug', 'ship', '--place', 'deploy'], {
        cwd: p.root, encoding: 'utf8', timeout: 90_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAIL_GIT: fail, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC' } })
      return { err: r.stderr, code: r.status, text: created(p) }
    }
    const cases: [string, string, string][] = [
      ['tree', 'git rev-parse', '(tree 읽지 못함) · v1.1 뒤 커밋 4개 · 이 버전 티켓 밖 커밋 1개 ·'],
      ['tag', 'git tag --merged', ' · 직전 tag · 커밋 수 · 이 버전 티켓 밖 커밋 수 읽지 못함 ·'],
      ['log', 'git log', ' · v1.1 뒤 커밋 수 · 이 버전 티켓 밖 커밋 수 읽지 못함 ·'],
    ]
    for (const [fail, named, row] of cases) {
      const p = repo()
      const r = run(p, fail)
      expect(r.code, r.err).toBe(0)
      expect(r.err).toContain(named)
      expect(r.err).toContain('failed or timed out')
      expect(r.text).toContain(`target: ${p.dev}\n`)
      expect(r.text).toContain(row)
      expect(r.text).not.toMatch(/커밋 0개|직전 tag 없음|tree ``/)
    }
  }, T)
})

describe('the last tag is the product own tag (T-1581)', () => {
  test('a product sharing the first product code repo counts from its last `<product>/vX` tag, not the first product vX', () => {
    const p = repo()
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'home2' }] }) + '\n')
    p.put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.3', current_task: null,
      products: { home2: { stage: 'ship', version: 'v1.2' } } }) + '\n')
    p.put('docs/home2/prd/PRD.md', '# PRD\n')
    p.put('docs/home2/tickets/v1.2/T-005.md', '---\nid: T-005\nslug: a\ntype: impl\nstatus: done\nassignee: developer\ncreated: 2026-11-16\n---\n')
    git(p.root, ['tag', 'home2/v1.0', 'dev~3'])   // on `feat: a (T-005)`; the first product v1.1 sits on base
    const r = cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'ship', '--place', 'deploy', '--product', 'home2'])
    expect(r.code, r.err).toBe(0)
    const dir = path.join(p.root, 'docs/home2/tickets/v1.2')
    const f = fs.readdirSync(dir).find(n => n !== 'T-005.md')!
    expect(fs.readFileSync(path.join(dir, f), 'utf8')).toContain('· home2/v1.0 뒤 커밋 3개 · 이 버전 티켓 밖 커밋 2개 · RELEASES.md `## v1.2` 포함 |')
  }, T)
})
