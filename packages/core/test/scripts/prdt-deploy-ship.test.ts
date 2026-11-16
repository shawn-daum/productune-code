/**
 * prdt-deploy-ship.test.ts — T-1563: `prdt deploy merge|push <T-NNN>` sends exactly the `target:` commit of
 * that closed `place: deploy` decision to `main` and tags main's commit with the decision folder's version
 * (spec: docs/productune/artifacts/v1.17/deploy-target-and-version-boundary.md §2.1 · §6 I2). Every remote here
 * is a scratch bare repo; `gh` is a stub on PATH that merges into that bare repo.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000
const ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8',
    env: { ...process.env, ...ID, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

// gh stub: `pr list` prints $GH_STUB_LIST; `pr merge N --merge --match-head-commit SHA` refuses when the bare
// repo's dev is not SHA (GitHub's --match-head-commit), else merges dev into main there with --no-ff.
const GH_STUB = `#!/bin/bash
set -u
echo "$*" >> "$GH_STUB_LOG"
if [ "$1 $2" = "pr list" ]; then cat "$GH_STUB_LIST"; exit 0; fi
if [ "$1 $2" = "repo view" ]; then
  [ "\${GH_STUB_AUTODEL:-false}" = unreadable ] && { echo "HTTP 403: Resource not accessible" >&2; exit 1; }
  echo "{\\"deleteBranchOnMerge\\":\${GH_STUB_AUTODEL:-false}}"; exit 0
fi
if [ "$1 $2" = "pr merge" ]; then
  [ -n "\${GH_STUB_FAIL:-}" ] && { echo "GraphQL: Pull request is not mergeable" >&2; exit 1; }
  head=$(git --git-dir="$GH_STUB_BARE" rev-parse refs/heads/dev)
  [ "$6" = "$head" ] || { echo "head branch was modified" >&2; exit 1; }
  w="$GH_STUB_TMP/merge-work"
  git clone -q "$GH_STUB_BARE" "$w" || exit 1
  cd "$w" || exit 1
  git checkout -q main && git merge -q --no-ff -m "Merge pull request #$3" origin/dev || exit 1
  if [ -n "\${GH_STUB_EXTRA:-}" ]; then echo extra > extra.txt; git add extra.txt; git commit -q -m extra; fi
  git push -q origin main || exit 1
  exit 0
fi
exit 2
`

const dec = (target: string, o: { status?: string; type?: string; place?: string; id?: string } = {}) =>
  `---\nid: ${o.id ?? 'T-9'}\nslug: dep\ntype: ${o.type ?? 'decision'}\nstatus: ${o.status ?? 'done'}\nassignee: user\n` +
  `place: ${o.place ?? 'deploy'}\ntarget: ${target}\ncreated: 2026-11-16\n---\n\n## problem\n\nx\n\n## options\n\n` +
  `| A | dev ${target} | recommend |\n\n## related\n\n## acceptance\n\n- x\n\n## evidence\n\n## outcome\n\n사용자 「a」\n` +
  `Notes: RELEASES.md#v1.2\n\n## log\n`

// A project whose root is the code repo (tickets, .prdt and docs/_shared ignored, so no ticket changes the tree):
// main = base, dev = base + RELEASES.md `## v1.2` (the target), both pushed to a scratch bare `origin`.
function setup(stage = 'ship', version = 'v1.2') {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1563-')))
  const root = path.join(tmp, 'proj')
  const put = (rel: string, body: string) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
  put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage, version, current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  put('docs/home/prd/PRD.md', '# PRD\n')
  put('.gitignore', '.prdt/\ndocs/home/\ndocs/_shared/\n')
  put('docs/RELEASES.md', '# Releases\n\n## v1.0 — base\n')
  git(root, ['init', '-q', '-b', 'main']); git(root, ['add', '.gitignore', 'docs/RELEASES.md']); git(root, ['commit', '-q', '-m', 'base'])
  const base = git(root, ['rev-parse', 'HEAD'])
  git(root, ['checkout', '-q', '-b', 'dev'])
  put('docs/RELEASES.md', '# Releases\n\n## v1.2 — shipped\n\n## v1.0 — base\n')
  git(root, ['add', 'docs/RELEASES.md']); git(root, ['commit', '-q', '-m', 'docs: v1.2 notes'])
  const dev = git(root, ['rev-parse', 'HEAD'])
  const bare = path.join(tmp, 'remote.git')
  git(tmp, ['init', '-q', '--bare', '-b', 'main', bare])
  git(root, ['remote', 'add', 'origin', bare])
  git(root, ['push', '-q', 'origin', 'main', 'dev'])
  const home = path.join(tmp, 'home'); fs.mkdirSync(home)
  const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 })
  const ghList = path.join(tmp, 'gh-list.json')
  fs.writeFileSync(ghList, JSON.stringify([{ number: 7, headRefOid: dev }]))
  const ghLog = path.join(tmp, 'gh.log'); fs.writeFileSync(ghLog, '')
  return { tmp, root, put, base, dev, bare, home, bin, ghList, ghLog }
}
type P = ReturnType<typeof setup>

function cli(p: P, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, ...ID, HOME: p.home, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC',
      PATH: `${p.bin}:${process.env.PATH}`, GH_STUB_LIST: p.ghList, GH_STUB_LOG: p.ghLog, GH_STUB_BARE: p.bare,
      GH_STUB_TMP: p.tmp, ...env } })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const remoteRefs = (p: P) => git(p.tmp, ['--git-dir', p.bare, 'for-each-ref', '--format=%(refname) %(objectname)'])
const remoteRef = (p: P, ref: string) => {
  const r = spawnSync('git', ['--git-dir', p.bare, 'rev-parse', '-q', '--verify', ref], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
const tree = (p: P, c: string) => git(p.tmp, ['--git-dir', p.bare, 'rev-parse', `${c}^{tree}`])

describe('prdt deploy push (T-1563)', () => {
  test('sends the target commit to main and tags it with the decision folder version — no other ref, no other tag', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    // an annotated local tag + push.followTags: a plain push would carry it along
    git(p.root, ['tag', '-a', '-m', 'old', 'v0.9', p.base]); git(p.root, ['config', 'push.followTags', 'true'])
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toContain('T-9: v1.2 shipped')
    expect(r.out).toContain('prdt deploy record --version v1.2')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
    expect(remoteRefs(p).split('\n').map(l => l.split(' ')[0]).sort())
      .toEqual(['refs/heads/dev', 'refs/heads/main', 'refs/tags/v1.2'])
    // R1: the decision is used once — a second run is refused and sends nothing
    const again = cli(p, ['deploy', 'push', 'T-9'])
    expect(again.code).not.toBe(0)
    expect(again.err).toContain('T-9 already shipped as tag v1.2 on the remote')
    expect(again.err).toContain('nothing sent')
  }, T)

  test('a short target is resolved as an object id; a branch or tag named like it never stands for it', () => {
    const p = setup()
    const short = p.dev.slice(0, 10)
    p.put('docs/home/tickets/v1.2/T-9.md', dec(short))
    git(p.root, ['branch', short, p.base])   // a branch named like the short target, on another commit
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).toBe(0)
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
  }, T)

  test('refuses a non-fast-forward main, sending nothing', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['checkout', '-q', 'main']); p.put('hot.txt', 'x'); git(p.root, ['add', 'hot.txt']); git(p.root, ['commit', '-q', '-m', 'hot'])
    git(p.root, ['push', '-q', 'origin', 'main'])
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('is not an ancestor of')
    expect(r.err).toContain('nothing sent')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('the repo pre-push policy stays in force: refused without ALLOW_MAIN_PUSH, no tag; passes with it', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const hook = path.join(p.root, '.git', 'hooks', 'pre-push')
    fs.writeFileSync(hook, '#!/bin/sh\n[ "${ALLOW_MAIN_PUSH:-}" = 1 ] || { echo "main push blocked by policy" >&2; exit 1; }\n', { mode: 0o755 })
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('main push refused')
    expect(remoteRefs(p)).toBe(before)
    const ok = cli(p, ['deploy', 'push', 'T-9'], { ALLOW_MAIN_PUSH: '1' })
    expect(ok.code).toBe(0)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
  }, T)

  test('ship entry is read for the decision folder version: build of another version refuses, its N/A-skip line passes', () => {
    const p = setup('build', 'v1.3')   // a v1.2 patch while v1.3 is in Build
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('v1.2 has not entered ship')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.base)
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-17 N/A-skip v1.20 readiness\n')   // another version's line
    expect(cli(p, ['deploy', 'push', 'T-9']).code).not.toBe(0)
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-17 N/A-skip v1.2 readiness (patch)\n')
    const ok = cli(p, ['deploy', 'push', 'T-9'])
    expect(ok.code).toBe(0)
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
  }, T)

  test('refuses before sending: unknown id, not a deploy decision, open decision, no target, flags of record, a local tag on another tree', () => {
    const p = setup()
    const before = remoteRefs(p)
    const fail = (args: string[], want: string) => {
      const r = cli(p, args)
      expect(r.code).not.toBe(0)
      expect(r.err).toContain(want)
      expect(r.err).toContain('nothing sent')
      expect(remoteRefs(p)).toBe(before)
    }
    fail(['deploy', 'push', 'T-9'], 'no ticket T-9 in a version folder')
    fail(['deploy', 'push', 'main'], 'usage: prdt deploy push <T-NNN>')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev, { place: 'build-entry' }))
    fail(['deploy', 'push', 'T-9'], 'is not a `type: decision` + `place: deploy` ticket')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev, { status: 'open' }))
    fail(['deploy', 'push', 'T-9'], 'T-9 still open')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev).replace(/^target: .*\n/m, ''))
    fail(['deploy', 'push', 'T-9'], 'records no `target:` commit')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    fail(['deploy', 'push', 'T-9', '--version', 'v1.3'], 'takes only <T-NNN>')
    git(p.root, ['tag', 'v1.2', p.base])   // a local tag of this version on a commit of another tree
    fail(['deploy', 'push', 'T-9'], 'local tag v1.2 has tree')
  }, T)
})

describe('prdt deploy merge (T-1563)', () => {
  test('merges the dev→main PR whose head is the target with --match-head-commit, then tags the merge commit', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const main = remoteRef(p, 'refs/heads/main')!
    expect(main).not.toBe(p.dev)
    expect(tree(p, main)).toBe(tree(p, p.dev))
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(main)
    expect(fs.readFileSync(p.ghLog, 'utf8')).toContain(`pr merge 7 --merge --match-head-commit ${p.dev}`)
    expect(remoteRefs(p).split('\n').map(l => l.split(' ')[0]).sort())
      .toEqual(['refs/heads/dev', 'refs/heads/main', 'refs/tags/v1.2'])
  }, T)

  test('origin/dev not at the target refuses before gh runs — a forged local origin/dev does not count', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('more.txt', 'x'); git(p.root, ['add', 'more.txt']); git(p.root, ['commit', '-q', '-m', 'more'])
    git(p.root, ['push', '-q', 'origin', 'dev'])
    git(p.root, ['update-ref', 'refs/remotes/origin/dev', p.dev])   // the local copy says "target"
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('origin/dev is')
    expect(r.err).toContain('nothing sent')
    expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('no open PR with the target head, or gh refusing the merge: nothing sent, no tag', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const before = remoteRefs(p)
    fs.writeFileSync(p.ghList, JSON.stringify([{ number: 7, headRefOid: p.base }]))
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('0 open dev→main pull requests have head')
    expect(fs.readFileSync(p.ghLog, 'utf8')).not.toContain('pr merge')
    fs.writeFileSync(p.ghList, JSON.stringify([{ number: 7, headRefOid: p.dev }]))
    const r2 = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_FAIL: '1' })
    expect(r2.code).not.toBe(0)
    expect(r2.err).toContain('gh pr merge #7 refused (GraphQL: Pull request is not mergeable)')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('a merged main whose tree is not the target tree gets no tag', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_EXTRA: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('PR #7 merged into main, but origin/main')
    expect(r.err).toContain('no tag sent')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
  }, T)

  test('origin/main not an ancestor of the target refuses before gh runs', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['checkout', '-q', 'main']); p.put('hot.txt', 'x'); git(p.root, ['add', 'hot.txt']); git(p.root, ['commit', '-q', '-m', 'hot'])
    git(p.root, ['push', '-q', 'origin', 'main'])
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('is not an ancestor of')
    expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
  }, T)
})

// A deploy that stopped half way: main landed, the tag did not. The re-run sends the tag only.
describe('prdt deploy resume and the dev branch (T-1563)', () => {
  const HOOK = '#!/bin/sh\nwhile read l ls r rs; do\n  case "$r" in\n' +
    '    refs/tags/*) [ -n "${BLOCK_TAGS:-}" ] && { echo "tag push blocked" >&2; exit 1; } ;;\n' +
    '    refs/heads/main) [ "${MAIN_POLICY:-}" = 1 ] && [ "${ALLOW_MAIN_PUSH:-}" != 1 ] && { echo "main push blocked by policy" >&2; exit 1; } ;;\n' +
    '  esac\ndone\nexit 0\n'
  const hook = (p: P) => fs.writeFileSync(path.join(p.root, '.git', 'hooks', 'pre-push'), HOOK, { mode: 0o755 })
  const merges = (p: P) => fs.readFileSync(p.ghLog, 'utf8').split('\n').filter(l => l.startsWith('pr merge')).length

  test('merge: PR merged but tag refused → re-run tags main only (no gh merge); a local tag on another tree refuses; then R1', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    hook(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'], { BLOCK_TAGS: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('merged PR #7 (main')
    expect(r.err).toContain('tag v1.2 push refused')
    const main = remoteRef(p, 'refs/heads/main')!
    expect(tree(p, main)).toBe(tree(p, p.dev))
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    git(p.root, ['tag', '-f', 'v1.2', p.base])   // the leftover local tag moved to another tree
    const bad = cli(p, ['deploy', 'merge', 'T-9'])
    expect(bad.code).not.toBe(0)
    expect(bad.err).toContain('local tag v1.2 has tree')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    git(p.root, ['tag', '-d', 'v1.2'])
    const ok = cli(p, ['deploy', 'merge', 'T-9'])
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('resumed: tag only')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(main)
    expect(remoteRef(p, 'refs/heads/main')).toBe(main)
    expect(merges(p)).toBe(1)
    const again = cli(p, ['deploy', 'merge', 'T-9'])
    expect(again.code).not.toBe(0)
    expect(again.err).toContain('T-9 already shipped as tag v1.2 on the remote')
  }, T)

  test('push: main landed but tag refused → re-run sends the tag only, no main push (passes a main-blocking policy)', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    hook(p)
    const r = cli(p, ['deploy', 'push', 'T-9'], { MAIN_POLICY: '1', ALLOW_MAIN_PUSH: '1', BLOCK_TAGS: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('tag v1.2 push refused')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    const ok = cli(p, ['deploy', 'push', 'T-9'], { MAIN_POLICY: '1' })   // a main push now would be blocked
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('resumed: tag only')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
  }, T)

  test('merge refuses when the repo auto-deletes head branches (dev would go) or the setting cannot be read', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_AUTODEL: 'true' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('merging the dev→main PR would delete dev')
    expect(r.err).toContain('nothing sent')
    const u = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_AUTODEL: 'unreadable' })
    expect(u.code).not.toBe(0)
    expect(u.err).toContain('setting could not be read (HTTP 403: Resource not accessible)')
    expect(merges(p)).toBe(0)
    expect(remoteRefs(p)).toBe(before)
    expect(fs.readFileSync(p.ghLog, 'utf8')).not.toContain('delete-branch')
  }, T)
})
