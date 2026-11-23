/**
 * prdt-deploy-record.test.ts — T-1250: `prdt deploy record [<product>]` is the only writer of
 * `deployed: {version, at, ref}` in `docs/<product>/DEPLOY.md` frontmatter; it rewrites that
 * one line and leaves every other byte alone. T-1565 (deploy design I4): the version is the folder of
 * the closed `place: deploy` decision whose `target:` tree is origin/main's tree in the product's code
 * repo (never po-state); ref = that version's tag in the same repo.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}
function put(root: string, rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function cli(root: string, home: string, args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC', ...extra },
  })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
function git(cwd: string, args: string[]) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

const BODY = '\n# Deploy\n\n- body line with deployed: inside prose\n'
const FM = (extra: string) => `---\nname: home\ntarget: github\n${extra}url: https://example.test/x\n---\n`
const NOTES = '# Releases\n\n## v1.2 — x\n\n## v1.16.4 — y\n\n## v3 — z\n'

/** A closed `place: deploy` decision of `version` whose `target:` is `target` (written in `options` too). */
function decision(root: string, version: string, target: string, o: { product?: string; id?: string; status?: string } = {}) {
  const id = o.id ?? `T-9${version.replace(/\D/g, '')}`
  put(root, `docs/${o.product ?? 'home'}/tickets/${version}/${id}.md`, [
    '---', `id: ${id}`, 'slug: dep', 'type: decision', `status: ${o.status ?? 'done'}`, 'assignee: user', 'place: deploy',
    `target: ${target}`, 'created: 2026-11-16', '---', '', '## problem', '', 'x', '', '## options', '',
    `| A | dev ${target} | recommend |`, '', '## outcome', '', '사용자 「a」', `Notes: RELEASES.md#${version}`, ''].join('\n'))
}

/** A code repo at `dir` (tickets and .prdt ignored): dev commit with RELEASES.md, merged into main by a PR-style
 *  merge commit (same tree, other hash), pushed to a bare `origin`; tag `tag` (when given) on the merge, pushed
 *  too. `salt` makes this repo's tree differ from another fixture repo's. */
function codeRepo(dir: string, tag?: string, salt = '') {
  put(dir, '.gitignore', '.prdt/\ndocs/home/\ndocs/arc/\narc/\n')
  put(dir, 'docs/RELEASES.md', '# Releases\n')
  git(dir, ['init', '-q', '-b', 'main']); git(dir, ['add', '.gitignore', 'docs/RELEASES.md']); git(dir, ['commit', '-q', '-m', 'base'])
  git(dir, ['checkout', '-q', '-b', 'dev'])
  put(dir, 'docs/RELEASES.md', NOTES + salt)
  git(dir, ['add', 'docs/RELEASES.md']); git(dir, ['commit', '-q', '-m', 'docs: notes'])
  const dev = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['checkout', '-q', 'main']); git(dir, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'dev'])
  const merge = git(dir, ['rev-parse', 'HEAD'])
  const bare = path.join(tmp('prdt-t1565-remote-'), 'origin.git')
  git(path.dirname(bare), ['init', '-q', '--bare', bare])
  git(dir, ['remote', 'add', 'origin', bare])
  git(dir, ['push', '-q', 'origin', 'main', 'dev'])
  if (tag) { git(dir, ['tag', '-a', '-m', tag, tag, merge]); git(dir, ['push', '-q', 'origin', tag]) }
  return { dev, merge, bare }
}

/** A product-layout project (docs/_shared/ + docs/home/); the project root is the code repo. po-state names
 *  ANOTHER version (v1.17) than the shipped decision's folder (v1.2), so a po-state read would show. */
function project(opts: { deploy?: string | null; tag?: string | null; seed?: boolean } = {}) {
  const root = path.join(tmp('prdt-t1250-'), 'proj')
  put(root, '.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }) + '\n')
  put(root, 'docs/_shared/.keep', '')
  put(root, 'docs/home/prd/PRD.md', '# PRD\n')
  if (opts.deploy !== null) put(root, 'docs/home/DEPLOY.md', opts.deploy ?? FM('') + BODY)
  const { dev, merge, bare } = codeRepo(root, opts.tag === null ? undefined : (opts.tag ?? 'v1.2'))
  if (opts.seed !== false) decision(root, 'v1.2', dev)
  return { root, home: tmp('prdt-t1250-home-'), dev, merge, bare, file: path.join(root, 'docs/home/DEPLOY.md') }
}
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
const refuse = (p: ReturnType<typeof project>, flags: string[] = [], product: string[] = []) => {
  const before = fs.existsSync(p.file) ? fs.readFileSync(p.file, 'utf8') : null
  const r = cli(p.root, p.home, ['deploy', 'record', ...product, ...flags])
  expect(r.code).not.toBe(0)
  expect(fs.existsSync(p.file) ? fs.readFileSync(p.file, 'utf8') : null).toBe(before)
  return r.err
}

describe('prdt deploy record', () => {
  test('no line yet: adds exactly one line before the closing fence; version = the decision folder, ref = its tag', () => {
    const p = project()
    const before = fs.readFileSync(p.file, 'utf8')
    const r = cli(p.root, p.home, ['deploy', 'record'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const line = `deployed: {version: v1.2, at: ${today()}, ref: v1.2}\n`
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before.replace('---\n\n# Deploy', line + '---\n\n# Deploy'))
    expect(r.out.trim()).toBe(`deployed: (없음) → v1.2 · ${today()} · v1.2 (docs/home/DEPLOY.md)`)
  }, T)

  test('replaces an existing line in place (the ntf-pm shape), every other byte unchanged', () => {
    const p = project({ deploy: FM('deployed: {version: v1.1, at: 2026-09-07, ref: 921da1d}\n') + BODY })
    const before = fs.readFileSync(p.file, 'utf8')
    const r = cli(p.root, p.home, ['deploy', 'record', '--at', '2026-10-23'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(p.file, 'utf8')).toBe(
      before.replace('deployed: {version: v1.1, at: 2026-09-07, ref: 921da1d}', 'deployed: {version: v1.2, at: 2026-10-23, ref: v1.2}'))
    expect(r.out.trim()).toBe('deployed: v1.1 · 2026-09-07 · 921da1d → v1.2 · 2026-10-23 · v1.2 (docs/home/DEPLOY.md)')
  }, T)

  test('CRLF file: the written line carries the file own line ending, the rest stays', () => {
    const crlf = (FM('') + BODY).replace(/\n/g, '\r\n')
    const p = project({ deploy: crlf })
    expect(cli(p.root, p.home, ['deploy', 'record']).code).toBe(0)
    expect(fs.readFileSync(p.file, 'utf8')).toBe(
      crlf.replace('---\r\n\r\n# Deploy', `deployed: {version: v1.2, at: ${today()}, ref: v1.2}\r\n---\r\n\r\n# Deploy`))
  }, T)

  test('refuses (≠0, file untouched) when DEPLOY.md is missing, naming the path', () => {
    const p = project({ deploy: null })
    expect(refuse(p)).toContain('docs/home/DEPLOY.md does not exist')
    expect(fs.existsSync(p.file)).toBe(false)
  }, T)

  test.each([
    [['--version', 'banana'], 'is not a version id'],
    [['--version', 'backlog'], 'is not a version id'],
    [['--at', '2026-13-40'], 'is not a date'],
    [['--at', '10/23/2026'], 'is not a date'],
    [['--ref', 'a, b}'], 'is not a tag or commit name'],
  ])('refuses %j, writes nothing', (flags, msg) => {
    expect(refuse(project(), flags)).toContain(msg)
  }, T)

  test('refuses an unknown product and a file without frontmatter', () => {
    const p = project({ deploy: '# no frontmatter\n' })
    expect(cli(p.root, p.home, ['deploy', 'record', 'nope']).code).not.toBe(0)
    expect(refuse(p)).toContain('no frontmatter')
  }, T)

  // ── T-1565: what shipped decides the version and the ref ──
  describe('version and ref from origin/main (T-1565)', () => {
    test('po-state is not read: v1.17 open there, origin/main carries the v1.2 decision tree → v1.2', () => {
      const p = project()
      expect(cli(p.root, p.home, ['deploy', 'record']).code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain(`deployed: {version: v1.2, at: ${today()}, ref: v1.2}\n`)
      expect(fs.readFileSync(p.file, 'utf8')).not.toContain('v1.17')
    }, T)

    test('a patch decision folder gives the patch version (the decision folder, wherever po-state is)', () => {
      const p = project({ seed: false, tag: 'v1.16.4' })
      decision(p.root, 'v1.16.4', p.dev.slice(0, 8))
      expect(cli(p.root, p.home, ['deploy', 'record']).code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain(`deployed: {version: v1.16.4, at: ${today()}, ref: v1.16.4}\n`)
    }, T)

    // T-1603 A4: between the main push and the tag push another clone put v1.2 on a different commit
    test('remote tag on a commit with another tree than the shipped one: refused, DEPLOY.md untouched', () => {
      const p = project()
      git(p.root, ['checkout', '-q', '-b', 'stray', 'dev']); put(p.root, 'stray.txt', 's')
      git(p.root, ['add', 'stray.txt']); git(p.root, ['commit', '-q', '-m', 'stray'])
      git(p.root, ['push', '-q', '-f', 'origin', 'HEAD:refs/tags/v1.2']); git(p.root, ['checkout', '-q', 'main'])
      const err = refuse(p)
      expect(err).toContain('tag v1.2 on origin')
      expect(err).toContain('different tree')
    }, T)

    test('no decision whose target tree is origin/main tree → refused, nothing written', () => {
      const p = project()
      put(p.root, 'x.txt', 'x'); git(p.root, ['add', 'x.txt']); git(p.root, ['commit', '-q', '-m', 'more'])
      git(p.root, ['push', '-q', 'origin', 'main'])
      const err = refuse(p)
      expect(err).toContain('matches no closed `place: deploy` decision')
      expect(err).toContain('T-912: its `target:` has a different tree than')
      expect(err).toContain('— nothing written.')
    }, T)

    test('no deploy decision at all, and an open one, are refused', () => {
      expect(refuse(project({ seed: false }))).toContain('no `place: deploy` decision with a `target:` there')
      const p = project({ seed: false })
      decision(p.root, 'v1.2', p.dev, { status: 'open' })
      expect(refuse(p)).toContain('T-912 still open')
    }, T)

    test('fetch failure (no origin remote, or an unreachable one) → refused, nothing written', () => {
      const p = project()
      git(p.root, ['remote', 'set-url', 'origin', path.join(p.bare, 'gone.git')])
      expect(refuse(p)).toContain('could not fetch main from origin in')
      git(p.root, ['remote', 'remove', 'origin'])
      expect(refuse(p)).toContain('could not fetch main from origin in')
    }, T)

    // QA d-v117-t1565-qa1: a server-side PR merge never moves the local tracking ref
    test('remote main ahead of local origin/main (merge pushed from another clone): fetched first, the shipped version written', () => {
      const p = project()
      decision(p.root, 'v1.2', p.dev)
      const other = path.join(tmp('prdt-t1565-clone-'), 'c')
      git(path.dirname(other), ['clone', '-q', p.bare, other])
      git(other, ['checkout', '-q', 'dev'])
      put(other, 'docs/RELEASES.md', NOTES + '\n## v1.3 — w\n')
      git(other, ['add', 'docs/RELEASES.md']); git(other, ['commit', '-q', '-m', 'docs: v1.3 notes'])
      const dev3 = git(other, ['rev-parse', 'HEAD'])
      git(other, ['checkout', '-q', 'main']); git(other, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #2', 'dev'])
      git(other, ['tag', '-a', '-m', 'v1.3', 'v1.3']); git(other, ['push', '-q', 'origin', 'main', 'v1.3'])
      decision(p.root, 'v1.3', dev3)
      const before = git(p.root, ['rev-parse', 'refs/remotes/origin/main'])
      expect(before).toBe(p.merge)   // local tracking ref is stale
      const r = cli(p.root, p.home, ['deploy', 'record'])
      expect(r.err).toBe('')
      expect(r.code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain(`deployed: {version: v1.3, at: ${today()}, ref: v1.3}\n`)
    }, T)

    test('local origin/main still differing from ls-remote after the fetch → refused, nothing written', () => {
      const p = project()
      const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
      const bin = tmp('prdt-t1565-bin-')
      put(bin, 'git', `#!/bin/sh\nfor a in "$@"; do [ "$a" = ls-remote ] && { printf '%s\\trefs/heads/main\\n' ${'1'.repeat(40)}; exit 0; }; done\nexec ${realGit} "$@"\n`)
      fs.chmodSync(path.join(bin, 'git'), 0o755)
      const before = fs.readFileSync(p.file, 'utf8')
      const r = cli(p.root, p.home, ['deploy', 'record'], { PATH: `${bin}:${process.env.PATH}` })
      expect(r.code).not.toBe(0)
      expect(r.err).toContain("is not the remote's main (11111111)")
      expect(fs.readFileSync(p.file, 'utf8')).toBe(before)
    }, T)

    test('the version tag missing, or on another tree, is refused; never main short hash', () => {
      expect(refuse(project({ tag: null }))).toContain('no tag v1.2 in')
      const p = project({ tag: null })
      git(p.root, ['tag', 'v1.2', 'HEAD~1'])   // main before the merge: another tree
      expect(refuse(p)).toContain('tag v1.2 in')
      expect(refuse(p)).toContain('has a different tree than origin/main')
    }, T)

    test('--version is a check only: the decision folder version passes, another is refused', () => {
      const p = project()
      expect(refuse(p, ['--version', 'v1.17'])).toContain('--version v1.17, but origin/main matches deploy decision T-912 of v1.2')
      expect(cli(p.root, p.home, ['deploy', 'record', '--version', 'v1.2']).code).toBe(0)
    }, T)

    test('--ref takes a tag only, carrying origin/main tree: HEAD · main · origin/main · a branch are refused', () => {
      const p = project()
      for (const ref of ['HEAD', 'main', 'origin/main', 'dev'])
        expect(refuse(p, ['--ref', ref])).toContain(`--ref ${ref} is not a tag in`)
      git(p.root, ['tag', 'old', 'HEAD~1'])
      expect(refuse(p, ['--ref', 'old'])).toContain('tag old in')
      expect(refuse(p, ['--ref', 'old'])).toContain('has a different tree than origin/main')
      git(p.root, ['tag', 'same', p.dev])   // the dev commit: same tree as the merge
      expect(cli(p.root, p.home, ['deploy', 'record', '--ref', 'same']).code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain(`deployed: {version: v1.2, at: ${today()}, ref: same}\n`)
    }, T)

    test('the version tag already on the remote is the shipped state, not a refusal (R1 applies to deploy, not record)', () => {
      const p = project()
      expect(git(p.root, ['ls-remote', 'origin', 'refs/tags/v1.2'])).toContain('refs/tags/v1.2')
      expect(cli(p.root, p.home, ['deploy', 'record']).code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain(`deployed: {version: v1.2, at: ${today()}, ref: v1.2}\n`)
    }, T)

    test('an added product with its own code.dir: matched in its own repo and tickets; ref = its own tag', () => {
      const p = project()
      put(p.root, '.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'arc', code: { dir: 'arc' } }] }) + '\n')
      put(p.root, 'docs/arc/prd/PRD.md', '# PRD\n')
      put(p.root, 'docs/arc/DEPLOY.md', FM('') + BODY)
      const arc = codeRepo(path.join(p.root, 'arc'), 'v3', '\n<!-- arc -->\n')
      expect(git(p.root, ['rev-parse', `${p.merge}^{tree}`])).not.toBe(git(path.join(p.root, 'arc'), ['rev-parse', `${arc.merge}^{tree}`]))
      const arcFile = path.join(p.root, 'docs/arc/DEPLOY.md')
      const home0 = fs.readFileSync(p.file, 'utf8')
      // the home decision's commit is not in arc's repo; arc has no decision yet
      expect(cli(p.root, p.home, ['deploy', 'record', 'arc']).code).not.toBe(0)
      expect(fs.readFileSync(arcFile, 'utf8')).toBe(FM('') + BODY)
      decision(p.root, 'v3', arc.dev, { product: 'arc' })
      const r = cli(p.root, p.home, ['deploy', 'record', 'arc'])
      expect(r.err).toBe('')
      expect(r.code).toBe(0)
      expect(fs.readFileSync(arcFile, 'utf8')).toContain(`deployed: {version: v3, at: ${today()}, ref: v3}\n`)
      expect(fs.readFileSync(p.file, 'utf8')).toBe(home0)
      // the first product still matches only its own decisions
      expect(cli(p.root, p.home, ['deploy', 'record', 'home']).code).toBe(0)
      expect(fs.readFileSync(p.file, 'utf8')).toContain('version: v1.2,')
    }, T)
  })
})

// T-1618: a record of the version po-state holds at ship (or a patch of it) ends ship — the output says retro is next.
describe('prdt deploy record — ship end (T-1618)', () => {
  const SHIP_DONE = (label: string) => `${label} ship is over (deploy recorded · live-verify passed). Retro is next: the stage record still says ship.`
  const state = (root: string, s: Record<string, unknown>) =>
    put(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, current_task: null, ...s }) + '\n')

  test('ship v1.2 recorded as v1.2 → the deployed line, then one ship-end line', () => {
    const p = project()
    state(p.root, { stage: 'ship', version: 'v1.2' })
    const r = cli(p.root, p.home, ['deploy', 'record'])
    expect(r.code).toBe(0)
    expect(r.out.trim().split('\n')).toEqual([
      `deployed: (없음) → v1.2 · ${today()} · v1.2 (docs/home/DEPLOY.md)`, SHIP_DONE('v1.2')])
  }, T)

  test('ship v1.1 recorded as v1.2, or a patch po-state version → only the deployed line', () => {
    const p = project()
    state(p.root, { stage: 'ship', version: 'v1.1' })
    expect(cli(p.root, p.home, ['deploy', 'record']).out.trim().split('\n')).toHaveLength(1)
    state(p.root, { stage: 'ship', version: 'v1.2.1' })
    expect(cli(p.root, p.home, ['deploy', 'record']).out.trim().split('\n')).toHaveLength(1)
  }, T)

  test('per product: the added product reads its own po-state entry, named in the line', () => {
    const p = project()
    put(p.root, '.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'arc', code: { dir: 'arc' } }] }) + '\n')
    put(p.root, 'docs/arc/prd/PRD.md', '# PRD\n')
    put(p.root, 'docs/arc/DEPLOY.md', FM('') + BODY)
    const arc = codeRepo(path.join(p.root, 'arc'), 'v3', '\n<!-- arc -->\n')
    decision(p.root, 'v3', arc.dev, { product: 'arc' })
    state(p.root, { stage: 'build', version: 'v1.17', products: { arc: { stage: 'ship', version: 'v3' } } })
    const r = cli(p.root, p.home, ['deploy', 'record', 'arc'])
    expect(r.code).toBe(0)
    expect(r.out.trim().split('\n')[1]).toBe(SHIP_DONE('arc v3'))
    expect(cli(p.root, p.home, ['deploy', 'record', 'home']).out.trim().split('\n')).toHaveLength(1)
  }, T)
})
