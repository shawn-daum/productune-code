/**
 * prdt-tickets-place.test.ts — T-1497: a decision ticket names its fixed place in `place:`
 * (closed list define-direction · build-entry · deploy · prod-access). `tickets new --place`
 * writes it, `tickets fmt --check` and `prdt doctor` flag a value outside the list on
 * `type: decision` tickets only; `tickets check-place` is the matcher the gates use.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000

function project() {
  const root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1497-'))), 'proj')
  const put = (rel: string, body: string) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
  put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.2', current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  put('docs/home/prd/PRD.md', '# PRD\n')
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1497-home-')))
  return { root, home, put }
}
function cli(p: { root: string; home: string }, args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC' } })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
describe('prdt tickets --place (T-1497)', () => {
  test('new --type decision --place deploy writes `place: deploy` after assignee; an unknown value or a non-decision type is refused', () => {
    const p = project()
    const ok = cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'ship-it', '--place', 'deploy'])
    expect(ok.code).toBe(0)
    const dir = path.join(p.root, 'docs/home/tickets/v1.2')
    const f = fs.readdirSync(dir).find(n => n.endsWith('.md'))!
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    expect(text).toMatch(/\nassignee: user\nplace: deploy\n/)
    expect(cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'x', '--place', 'nowhere']).code).not.toBe(0)
    const nonDec = cli(p, ['tickets', 'new', '--type', 'impl', '--slug', 'y', '--place', 'deploy'])
    expect(nonDec.code).not.toBe(0)
    expect(nonDec.err).toContain('--place is for `--type decision` only')
    expect(fs.readdirSync(dir).filter(n => n.endsWith('.md'))).toHaveLength(1)
  }, T)

  test('without --place no `place:` line is written', () => {
    const p = project()
    expect(cli(p, ['tickets', 'new', '--type', 'decision', '--slug', 'plain']).code).toBe(0)
    const dir = path.join(p.root, 'docs/home/tickets/v1.2')
    expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')).not.toContain('place:')
  }, T)

  test('fmt --check flags a decision with an unknown place; a non-decision with the same key and a decision with a valid place pass', () => {
    const p = project()
    const mkT = (id: string, type: string, place: string) => p.put(`docs/home/tickets/v1.2/${id}.md`,
      `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: ${type}\nstatus: open\nassignee: ${type === 'decision' ? 'user' : 'po'}\nplace: ${place}\ncreated: 2026-11-10\n---\n\n` +
      ['request', 'problem', 'related', 'acceptance', 'evidence', 'outcome', 'log'].map(k => `## ${k}\n\n`).join('') + (type === 'decision' ? '## options\n\n' : ''))
    mkT('T-1', 'decision', 'depoly'); mkT('T-2', 'decision', 'build-entry'); mkT('T-3', 'impl', 'depoly')
    const r1 = cli(p, ['tickets', 'fmt', 'T-1', '--check'])
    expect(r1.code).not.toBe(0)
    expect(r1.out).toContain("T-1: place: 'depoly' is not one of define-direction · build-entry · deploy · prod-access")
    expect(cli(p, ['tickets', 'fmt', 'T-2', '--check']).out).not.toContain('place:')
    expect(cli(p, ['tickets', 'fmt', 'T-3', '--check']).out).not.toContain('place:')
  }, T)

  test('doctor reports a decision with an unknown place, and stays silent for valid ones', () => {
    const p = project()
    const mkT = (id: string, place: string) => p.put(`docs/home/tickets/v1.2/${id}.md`,
      `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: decision\nstatus: open\nassignee: user\nplace: ${place}\ncreated: 2026-11-10\n---\n\n## outcome\n\n`)
    mkT('T-1', 'depoly'); mkT('T-2', 'deploy')
    const out = cli(p, ['doctor']).out
    expect(out).toContain("decision place: T-1 (docs/home/tickets/v1.2/T-1.md): place: 'depoly' is not one of")
    expect(out).not.toContain('decision place: T-2')
  }, T)

  test('check-place --json: exit 0 with the ticket when closed; exit 1 with `missing` otherwise', () => {
    const p = project()
    const r0 = cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--version', 'v1.2', '--json'])
    expect(r0.code).toBe(1)
    expect(JSON.parse(r0.out)).toMatchObject({ ok: false, missing: 'no-ticket', place: 'build-entry', version: 'v1.2' })
    p.put('docs/home/tickets/v1.2/T-7.md', '---\nid: T-7\nslug: be\ntype: decision\nstatus: done\nassignee: user\nplace: build-entry\ncreated: 2026-11-10\n---\n\n## outcome\n\n사용자 「진행해」\n')
    const r1 = cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--version', 'v1.2', '--json'])
    expect(r1.code).toBe(0)
    expect(JSON.parse(r1.out)).toMatchObject({ ok: true, ticket: 'T-7', missing: null })
    expect(cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--version', 'banana']).code).not.toBe(0)
  }, T)

  test('T-1528: check-place --place deploy for `<product>/v<N>.<m>` reads that product\'s own code.dir RELEASES.md', () => {
    const p = project()
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc', code: { dir: 'arc' } }] }) + '\n')
    p.put('docs/arc/prd/PRD.md', '# PRD\n')
    p.put('docs/arc/tickets/v1.6/T-8.md', '---\nid: T-8\nslug: dep\ntype: decision\nstatus: done\nassignee: user\nplace: deploy\ncreated: 2026-11-13\n---\n\n## outcome\n\n사용자 「배포해」\nNotes: arc/docs/RELEASES.md#v1.6\n')
    p.put('code/docs/RELEASES.md', '# Releases\n\n## v1.6 — x\n')
    fs.mkdirSync(path.join(p.root, 'arc'), { recursive: true })
    expect(spawnSync('git', ['init', '-q', path.join(p.root, 'arc')]).status).toBe(0)   // T-1529: code.dir = its own repo's toplevel
    const miss = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'arc/v1.6', '--json'])
    expect(miss.code).toBe(1)
    expect(JSON.parse(miss.out)).toMatchObject({ ok: false, missing: 'no-section', ticket: 'T-8', dir: 'docs/arc/tickets/v1.6',
      fact: 'T-8 cites `RELEASES.md` `## v1.6`, but arc/docs/RELEASES.md has no `## v1.6`' })
    p.put('arc/docs/RELEASES.md', '# Releases\n\n## v1.6 — x\n')
    const ok = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'arc/v1.6', '--json'])
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.out)).toMatchObject({ ok: true, ticket: 'T-8' })
    // an added product without its own code.dir shares the project code repo
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc' }] }) + '\n')
    expect(cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'arc/v1.6', '--json']).code).toBe(0)
  }, T)

  test('T-1529: an added product whose code.dir is rejected is refused, never read from the first product\'s repo', () => {
    const p = project()
    p.put('docs/arc/prd/PRD.md', '# PRD\n')
    p.put('docs/arc/tickets/v1.6/T-8.md', '---\nid: T-8\nslug: dep\ntype: decision\nstatus: done\nassignee: user\nplace: deploy\ncreated: 2026-11-13\n---\n\n## outcome\n\n사용자 「배포해」\nNotes: RELEASES.md#v1.6\n')
    p.put('code/docs/RELEASES.md', '# Releases\n\n## v1.6 — x\n')   // the first product's repo holds a `## v1.6`
    for (const code of [{ dir: '../arc' }, { dir: '/abs/arc' }, { dir: '' }, 'arc']) {
      p.put('.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' }, products: [{ name: 'arc', code }] }) + '\n')
      const r = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'arc/v1.6', '--json'])
      expect(r.code, JSON.stringify(code)).toBe(1)
      expect(JSON.parse(r.out), JSON.stringify(code)).toMatchObject({ ok: false, missing: 'code-dir' })
      expect(JSON.parse(r.out).fact, JSON.stringify(code)).toContain('.prdt/config.json `products[arc]`')
    }
  }, T)
})

// T-1562: a `place: deploy` decision records the confirmed commit in `target:`; check-place --target compares trees
describe('prdt tickets target (T-1562)', () => {
  const git = (cwd: string, args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  // a code repo = the project root (legacy code layout); tickets and .prdt are ignored so a ticket never changes the tree
  function repo() {
    const p = project()
    p.put('.gitignore', '.prdt/\ndocs/home/\n')
    p.put('docs/RELEASES.md', '# Releases\n\n## v1.0 — base\n')
    git(p.root, ['init', '-q', '-b', 'main']); git(p.root, ['add', '.gitignore', 'docs/RELEASES.md']); git(p.root, ['commit', '-q', '-m', 'base'])
    git(p.root, ['checkout', '-q', '-b', 'dev'])
    p.put('docs/RELEASES.md', '# Releases\n\n## v1.2 — shipped\n\n## v1.9 — a\n\n## v1.10 — b\n\n## v1.0 — base\n')
    git(p.root, ['add', 'docs/RELEASES.md']); git(p.root, ['commit', '-q', '-m', 'docs: notes'])
    const dev = git(p.root, ['rev-parse', 'HEAD'])
    git(p.root, ['checkout', '-q', 'main']); git(p.root, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'dev'])
    const merge = git(p.root, ['rev-parse', 'HEAD'])
    return { ...p, dev, merge }
  }
  const dec = (target: string, o: { status?: string; opts?: string; type?: string; place?: string } = {}) =>
    `---\nid: T-9\nslug: dep\ntype: ${o.type ?? 'decision'}\nstatus: ${o.status ?? 'done'}\nassignee: user\nplace: ${o.place ?? 'deploy'}\ntarget: ${target}\ncreated: 2026-11-16\n---\n\n` +
    `## problem\n\nx\n\n## options\n\n${o.opts ?? `| A | dev ${target} | recommend |`}\n\n## related\n\n## acceptance\n\n- x\n\n## evidence\n\n## outcome\n\n사용자 「a」\nNotes: RELEASES.md#v1.2\n\n## log\n`
  const chk = (p: any, sha: string) => cli(p, ['tickets', 'check-place', '--place', 'deploy', '--target', sha, '--json'])

  test('PR-merge case: the merge commit and the dev commit share a tree; passes and returns the decision folder version', () => {
    const p = repo()
    expect(git(p.root, ['rev-parse', `${p.dev}^{tree}`])).toBe(git(p.root, ['rev-parse', `${p.merge}^{tree}`]))
    expect(p.dev).not.toBe(p.merge)
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    for (const sha of [p.merge, p.dev]) {
      const r = chk(p, sha)
      expect(r.code).toBe(0)
      expect(JSON.parse(r.out)).toMatchObject({ ok: true, ticket: 'T-9', version: 'v1.2', missing: null })
    }
  }, T)

  test('a different tree is refused', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('x.txt', 'x'); git(p.root, ['add', 'x.txt']); git(p.root, ['commit', '-q', '-m', 'more'])
    const r = chk(p, git(p.root, ['rev-parse', 'HEAD']))
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, missing: 'tree-differs', ticket: 'T-9' })
    expect(chk(p, 'deadbeef').code).toBe(1)
    expect(JSON.parse(chk(p, 'deadbeef').out).missing).toBe('unknown-commit')
  }, T)

  // QA d-v117-t1562-qa1: `git rev-parse <short hex>` prefers a same-named tag or branch over the object id
  function other(p: any) {   // a commit with a different tree than dev
    p.put('x.txt', 'x'); git(p.root, ['add', 'x.txt']); git(p.root, ['commit', '-q', '-m', 'more'])
    return git(p.root, ['rev-parse', 'HEAD'])
  }
  test('a tag or a branch named like the stored short target does not stand for it', () => {
    for (const kind of ['tag', 'branch']) {
      const p = repo()
      p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev.slice(0, 8)))
      const x = other(p)
      git(p.root, kind === 'tag' ? ['tag', p.dev.slice(0, 8), x] : ['branch', p.dev.slice(0, 8), x])
      const r = chk(p, x)
      expect(r.code).toBe(1)
      expect(JSON.parse(r.out).ok).toBe(false)
      expect(chk(p, p.merge).code).toBe(0)   // the real object id still answers
    }
  }, T)

  test('a tag named like the --target argument does not stand for it', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const x = other(p)
    git(p.root, ['tag', x.slice(0, 8), p.dev])   // the name points at dev, whose tree the decision matches
    const r = chk(p, x.slice(0, 8))
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, missing: 'tree-differs' })
    // a hex that no object answers to, only a ref: refused, not followed
    git(p.root, ['tag', 'abcdef12', p.dev])
    const r2 = chk(p, 'abcdef12')
    expect(r2.code).toBe(1)
    expect(JSON.parse(r2.out)).toMatchObject({ ok: false, missing: 'ambiguous-or-ref' })
  }, T)

  test('check-place refuses a decision whose target is not written in its options', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev, { opts: '| A | some other commit | recommend |' }))
    const r = chk(p, p.merge)
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, missing: 'no-options', ticket: 'T-9' })
  }, T)

  // QA d-v117-t1562-qa2: `target:` matches a whole hex token or a token's prefix in options, never a substring of another hex
  test('check-place: target inside a longer different hex in options is no-options; a target that prefixes the written hash passes', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev, { opts: `| A | dev f${p.dev} | recommend |` }))
    expect(JSON.parse(chk(p, p.merge).out)).toMatchObject({ ok: false, missing: 'no-options', ticket: 'T-9' })
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev.slice(0, 8), { opts: `| A | dev ${p.dev} | recommend |` }))
    expect(JSON.parse(chk(p, p.merge).out)).toMatchObject({ ok: true, ticket: 'T-9' })
  }, T)

  test('several unused passing decisions: the highest version wins by number (v1.10 after v1.9)', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.9/T-9.md', dec(p.dev).replace('RELEASES.md#v1.2', 'RELEASES.md#v1.9'))
    p.put('docs/home/tickets/v1.10/T-10.md', dec(p.dev).replace('id: T-9', 'id: T-10').replace('RELEASES.md#v1.2', 'RELEASES.md#v1.10'))
    const r = chk(p, p.merge)
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, version: 'v1.10', ticket: 'T-10' })
  }, T)

  test('an open decision, and one whose version has no RELEASES.md section at the target tree, are refused', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev, { status: 'open' }))
    expect(JSON.parse(chk(p, p.merge).out)).toMatchObject({ ok: false, missing: 'not-closed' })
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    fs.rmSync(path.join(p.root, 'docs/home/tickets/v1.2/T-9.md'))
    p.put('docs/home/tickets/v1.3/T-9.md', dec(p.dev).replace('v1.2', 'v1.3'))
    expect(JSON.parse(chk(p, p.merge).out)).toMatchObject({ ok: false, missing: 'no-section', version: 'v1.3' })
  }, T)

  test('a used decision (its version tag exists on the remote) is refused; no tag there passes', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const bare = path.join(path.dirname(p.root), 'remote.git')
    git(path.dirname(p.root), ['init', '-q', '--bare', bare])
    git(p.root, ['remote', 'add', 'origin', bare])
    expect(chk(p, p.merge).code).toBe(0)
    git(p.root, ['tag', 'v1.2', p.dev]); git(p.root, ['push', '-q', 'origin', 'v1.2'])
    const r = chk(p, p.merge)
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, missing: 'used', ticket: 'T-9' })
  }, T)

  test('without --target, check-place behaves as before (needs --version)', () => {
    const p = repo()
    expect(cli(p, ['tickets', 'check-place', '--place', 'deploy']).code).not.toBe(0)
    expect(JSON.parse(cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'v1.2', '--json']).out)).toMatchObject({ ok: false, missing: 'no-ticket' })
    expect(cli(p, ['tickets', 'check-place', '--place', 'deploy', '--version', 'v1.2', '--target', 'abcdef1']).code).not.toBe(0)
    expect(cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--target', 'abcdef1']).code).not.toBe(0)
  }, T)

  test('fmt --check flags target on a non-deploy ticket, malformed, or absent from options; accepts a matching one', () => {
    const p = repo()
    p.put('docs/home/tickets/v1.2/T-1.md', dec('abcdef1234', { type: 'impl' }))
    p.put('docs/home/tickets/v1.2/T-2.md', dec('abcdef1234', { place: 'build-entry' }).replace('id: T-9', 'id: T-2'))
    p.put('docs/home/tickets/v1.2/T-3.md', dec('XYZ').replace('id: T-9', 'id: T-3'))
    p.put('docs/home/tickets/v1.2/T-4.md', dec('abcdef1234', { opts: '| A | other | recommend |' }).replace('id: T-9', 'id: T-4'))
    p.put('docs/home/tickets/v1.2/T-5.md', dec('abcdef1234', { opts: '| A | dev abcdef1234 | recommend |' }).replace('id: T-9', 'id: T-5'))
    p.put('docs/home/tickets/v1.2/T-6.md', dec('1234567', { opts: '| A | 1234567 | recommend |' }).replace('id: T-9', 'id: T-6'))
    p.put('docs/home/tickets/v1.2/T-1.md', dec('abcdef1234', { type: 'impl' }).replace('id: T-9', 'id: T-1'))
    const out = (id: string) => cli(p, ['tickets', 'fmt', id, '--check']).out
    expect(out('T-1')).toContain('T-1: target: is for `type: decision` + `place: deploy` only')
    expect(out('T-2')).toContain('T-2: target: is for `type: decision` + `place: deploy` only')
    expect(out('T-3')).toContain('is not a commit hash')
    expect(out('T-4')).toContain('is not written in `options`')
    expect(out('T-5')).not.toContain('target:')
    expect(out('T-6')).not.toContain('target:')
    p.put('docs/home/tickets/v1.2/T-7.md', dec('bcdef12', { opts: '| A | dev abcdef1234 | recommend |' }).replace('id: T-9', 'id: T-7'))
    p.put('docs/home/tickets/v1.2/T-8.md', dec('abcdef1', { opts: '| A | dev abcdef1234 | recommend |' }).replace('id: T-9', 'id: T-8'))
    expect(out('T-7')).toContain('T-7: target: bcdef12 is not written in `options`')
    expect(out('T-8')).not.toContain('target:')
  }, T)

  // T-1581 (deploy design §2.1 「Vercel 배포 id 기록」): `vercel_deployment:` sits on a deploy decision only, shape dpl_…
  test('fmt --check flags vercel_deployment off a deploy decision or malformed; accepts dpl_<alnum> on one', () => {
    const p = repo()
    const okDec = (id: string, v: string, o: { type?: string; place?: string } = {}) =>
      dec('abcdef1234', { opts: '| A | dev abcdef1234 | recommend |', ...o }).replace('id: T-9', `id: ${id}`)
        .replace('created: ', `vercel_deployment: ${v}\ncreated: `)
    p.put('docs/home/tickets/v1.2/T-1.md', okDec('T-1', 'dpl_AbC123'))
    p.put('docs/home/tickets/v1.2/T-2.md', okDec('T-2', 'dpl_AbC123', { place: 'build-entry' }).replace(/^target: .*\n/m, ''))
    p.put('docs/home/tickets/v1.2/T-3.md', okDec('T-3', 'dpl_ab-c'))
    p.put('docs/home/tickets/v1.2/T-4.md', okDec('T-4', 'https://x.vercel.app'))
    p.put('docs/home/tickets/v1.2/T-5.md', okDec('T-5', 'dpl_x', { type: 'impl' }).replace(/^target: .*\n/m, ''))
    const out = (id: string) => cli(p, ['tickets', 'fmt', id, '--check']).out
    expect(out('T-1')).not.toContain('vercel_deployment')
    expect(out('T-2')).toContain('T-2: vercel_deployment: is for `type: decision` + `place: deploy` only')
    expect(out('T-3')).toContain("T-3: vercel_deployment: 'dpl_ab-c' is not a Vercel deployment id (dpl_<letters/digits>)")
    expect(out('T-4')).toContain('is not a Vercel deployment id')
    expect(out('T-5')).toContain('T-5: vercel_deployment: is for `type: decision` + `place: deploy` only')
  }, T)
})
