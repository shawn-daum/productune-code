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
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000
const ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8',
    env: { ...process.env, ...ID, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

// gh stub: acts on the bare repo its own `--repo` (or `repo view <repo>`) names, `$GH_STUB_REPOS/<repo>.git` —
// so a gh call aimed at another repository than git's lands there. `pr list` prints $GH_STUB_LIST;
// `pr merge N --merge --match-head-commit SHA` refuses when that repo's dev is not SHA (GitHub's
// --match-head-commit), else merges dev into main there with --no-ff; GH_STUB_BREAK makes origin unreadable after.
const GH_STUB = `#!/bin/bash
set -u
echo "$* GH_REPO=\${GH_REPO:-unset}" >> "$GH_STUB_LOG"
repo=""
for a in "$@"; do case "$a" in --repo=*) repo="\${a#--repo=}" ;; esac; done
[ "$1 $2" = "repo view" ] && repo="$3"
GH_STUB_BARE="$GH_STUB_REPOS/$repo.git"
[ -n "$repo" ] && [ -d "$GH_STUB_BARE" ] || { echo "HTTP 404: no repo $repo" >&2; exit 1; }
[ -n "\${GH_STUB_SLEEP:-}" ] && [ "$1 $2" = "pr merge" ] && sleep "$GH_STUB_SLEEP"
if [ "$1 $2" = "pr list" ]; then cat "$GH_STUB_LIST"; exit 0; fi
if [ "$1 $2" = "repo view" ]; then
  [ "\${GH_STUB_AUTODEL:-false}" = unreadable ] && { echo "HTTP 403: Resource not accessible" >&2; exit 1; }
  echo "{\\"deleteBranchOnMerge\\":\${GH_STUB_AUTODEL:-false}}"; exit 0
fi
if [ "$1 $2" = "pr view" ]; then
  [ -n "\${GH_STUB_VIEW_FAIL:-}" ] && { echo "HTTP 502" >&2; exit 1; }
  echo "{\\"baseRefName\\":\\"\${GH_STUB_RETARGET:-main}\\"}"; exit 0
fi
if [ "$1 $2" = "pr merge" ]; then
  [ -n "\${GH_STUB_FAIL:-}" ] && { echo "GraphQL: Pull request is not mergeable" >&2; exit 1; }
  head=$(git --git-dir="$GH_STUB_BARE" rev-parse refs/heads/dev)
  [ "$6" = "$head" ] || { echo "head branch was modified" >&2; exit 1; }
  w="$GH_STUB_TMP/merge-work"
  git clone -q "$GH_STUB_BARE" "$w" || exit 1
  cd "$w" || exit 1
  base="\${GH_STUB_RETARGET:-main}"
  git checkout -q -B "$base" origin/main && git merge -q --no-ff -m "Merge pull request #$3" origin/dev || exit 1
  if [ -n "\${GH_STUB_EXTRA:-}" ]; then echo extra > extra.txt; git add extra.txt; git commit -q -m extra; fi
  git push -q origin "$base" || exit 1
  [ -n "\${GH_STUB_BREAK:-}" ] && touch "$GH_STUB_REPOS/broken"
  exit 0
fi
exit 2
`

const dec = (target: string, o: { status?: string; type?: string; place?: string; id?: string; ver?: string } = {}) =>
  `---\nid: ${o.id ?? 'T-9'}\nslug: dep\ntype: ${o.type ?? 'decision'}\nstatus: ${o.status ?? 'done'}\nassignee: user\n` +
  `place: ${o.place ?? 'deploy'}\ntarget: ${target}\ncreated: 2026-11-16\n---\n\n## problem\n\nx\n\n## options\n\n` +
  `| A | dev ${target} | recommend |\n\n## related\n\n## acceptance\n\n- x\n\n## evidence\n\n## outcome\n\n사용자 「a」\n` +
  `Notes: RELEASES.md#${o.ver ?? 'v1.2'}\n\n## log\n`

// git remote helper for `testgh://<host>/<owner>/<name>.git`: `connect` straight to the scratch bare repo
// `<reposDir>/<host>/<owner>/<name>.git` — one bare repo per URL, none on a real host (an unknown URL fails).
// Each connect is logged as `<service> <url>`, so a test reads which URL git actually pushed to. The
// environment reaches the bare repo's hooks; `<reposDir>/broken` makes every connect fail (origin unreadable).
const HELPER = (reposDir: string) => `#!/bin/bash
unset GIT_DIR GIT_WORK_TREE GIT_PREFIX
url="$2"
case "$url" in testgh://*) ;; *) echo "not a testgh URL" >&2; exit 1 ;; esac
dir='${reposDir}'/"\${url#testgh://}"
while IFS= read -r line; do
  case "$line" in
    capabilities) printf 'connect\\n\\n' ;;
    "connect "*)
      [ -e '${reposDir}/broken' ] && { echo "fatal: unable to access test remote" >&2; exit 1; }
      [ -d "$dir" ] || { echo "fatal: no test repo for $url" >&2; exit 1; }
      echo "\${line#connect } $url" >> '${reposDir}/helper.log'
      printf '\\n'; exec git "\${line#connect git-}" "$dir" ;;
    "") exit 0 ;;
    *) echo "unsupported: $line" >&2; exit 1 ;;
  esac
done
`

// A project whose root is the code repo (tickets, .prdt and docs/_shared ignored, so no ticket changes the tree):
// main = base, dev = base + RELEASES.md `## v1.2` (the target), both pushed to a scratch bare `origin`.
function setup(stage = 'ship', version = 'v1.2', rel = 'v1.2') {
  const tmp = fs.realpathSync(tmpDir('prdt-t1563-'))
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
  put('docs/RELEASES.md', `# Releases\n\n## ${rel} — shipped\n\n## v1.0 — base\n`)
  git(root, ['add', 'docs/RELEASES.md']); git(root, ['commit', '-q', '-m', 'docs: v1.2 notes'])
  const dev = git(root, ['rev-parse', 'HEAD'])
  // two scratch bare repos with the same main · dev: origin (acme/home) and another repository (evil/other)
  const repos = path.join(tmp, 'testgh')
  const bare = path.join(repos, 'github.com', 'acme', 'home.git')
  const other = path.join(repos, 'github.com', 'evil', 'other.git')
  for (const b of [bare, other]) {
    fs.mkdirSync(path.dirname(b), { recursive: true })
    git(tmp, ['init', '-q', '--bare', '-b', 'main', b])
    git(root, ['push', '-q', b, 'main', 'dev'])
  }
  git(root, ['remote', 'add', 'origin', bare])
  // origin is a GitHub-shaped URL that git uses as is (raw == resolved): the `testgh://` remote helper on PATH
  // connects it to the scratch bare repo, so gh's --repo and git's origin are the same github.com/acme/home
  const home = path.join(tmp, 'home'); fs.mkdirSync(home)
  const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'git-remote-testgh'), HELPER(repos), { mode: 0o755 })
  const helperLog = path.join(repos, 'helper.log'); fs.writeFileSync(helperLog, '')
  git(root, ['remote', 'set-url', 'origin', 'testgh://github.com/acme/home.git'])
  const ghList = path.join(tmp, 'gh-list.json')
  fs.writeFileSync(ghList, JSON.stringify([{ number: 7, headRefOid: dev }]))
  const ghLog = path.join(tmp, 'gh.log'); fs.writeFileSync(ghLog, '')
  return { tmp, root, put, base, dev, bare, other, repos, helperLog, home, bin, ghList, ghLog }
}
type P = ReturnType<typeof setup>
// git through the testgh helper (on the fixture's PATH)
const gp = (p: P, args: string[]) => git(p.root, args, { PATH: `${p.bin}:${process.env.PATH}` })
// a server-side hook in the bare repo (never run by a dry run)
const srv = (p: P, name: string, body: string) => fs.writeFileSync(path.join(p.bare, 'hooks', name), `#!/bin/sh\n${body}`, { mode: 0o755 })

function cli(p: P, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, ...ID, HOME: p.home, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC',
      PATH: `${p.bin}:${process.env.PATH}`, GH_STUB_LIST: p.ghList, GH_STUB_LOG: p.ghLog, GH_STUB_REPOS: p.repos,
      GH_STUB_TMP: p.tmp, ...env } })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const remoteRefs = (p: P, b = p.bare) => git(p.tmp, ['--git-dir', b, 'for-each-ref', '--format=%(refname) %(objectname)'])
// the URLs git pushed to (receive-pack connects through the testgh helper, dry runs included)
const pushedUrls = (p: P) => [...new Set(fs.readFileSync(p.helperLog, 'utf8').split('\n')
  .filter(l => l.startsWith('git-receive-pack ')).map(l => l.slice('git-receive-pack '.length)))]
const remoteRef = (p: P, ref: string) => {
  const r = spawnSync('git', ['--git-dir', p.bare, 'rev-parse', '-q', '--verify', ref], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
const tree = (p: P, c: string) => git(p.tmp, ['--git-dir', p.bare, 'rev-parse', `${c}^{tree}`])
// T-1720: a patch-cycle hotfix target — a commit built on main's base (never on dev) adding `## <rel>` notes;
// dev stays checked out. A dev commit is what a mid-version release would send instead.
function hotfix(p: P, rel: string) {
  git(p.root, ['checkout', '-q', '-b', `hf-${rel}`, p.base])
  p.put('docs/RELEASES.md', `# Releases\n\n## ${rel} — hotfix\n\n## v1.0 — base\n`)
  git(p.root, ['add', 'docs/RELEASES.md']); git(p.root, ['commit', '-q', '-m', `fix: ${rel} hotfix`])
  const oid = git(p.root, ['rev-parse', 'HEAD'])
  git(p.root, ['checkout', '-q', 'dev'])
  return oid
}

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

  test('A9: a decoy ref whose path merely ends in refs/tags/v1.2 is not read as the deploy tag being present', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['push', '-q', p.bare, `${p.base}:refs/tags/x/refs/tags/v1.2`])
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
  }, T)

  test('refuses a non-fast-forward main, sending nothing', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['checkout', '-q', 'main']); p.put('hot.txt', 'x'); git(p.root, ['add', 'hot.txt']); git(p.root, ['commit', '-q', '-m', 'hot'])
    gp(p, ['push', '-q', 'origin', 'main'])
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('is not an ancestor of')
    expect(r.err).toContain('nothing sent')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  // T-1581 (user answer 2026-11-18 "a"): prdt's own main push carries ALLOW_MAIN_PUSH=1, so a hook honoring that
  // escape passes without the caller setting it; a policy that blocks main outright still refuses, no tag.
  test('the repo pre-push policy stays in force: a main block without the escape refuses, no tag; the escape passes', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const hook = path.join(p.root, '.git', 'hooks', 'pre-push')
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read -r _l _ls remote_ref _rs; do\n  [ "$remote_ref" = refs/heads/main ] || continue\n  [ -z "${HARD:-}" ] && [ "${ALLOW_MAIN_PUSH:-}" = 1 ] || { echo "main push blocked by policy" >&2; exit 1; }\ndone\n', { mode: 0o755 })
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-9'], { HARD: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('main push refused')
    expect(remoteRefs(p)).toBe(before)
    const ok = cli(p, ['deploy', 'push', 'T-9'])
    expect(ok.code).toBe(0)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
  }, T)

  test('ship entry is read for the decision folder version: build of another version refuses, its N/A-skip line passes', () => {
    const p = setup('build', 'v1.3')   // a v1.2 patch while v1.3 is in Build: a hotfix built on main (T-1720)
    const hf = hotfix(p, 'v1.2')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(hf))
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('v1.2 has not entered ship')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.base)
    // real log.md lines 10 · 13 · 15 (verbatim), another version's skip, a comparison in parentheses: none is v1.2's own skip
    for (const line of [
      '- 2026-07-16 readiness v1.2: review ✓(C1·C2 must-fix → T-370 패치·QA PASS) · ds ✓(위반 7건 → T-368 패치) · security N/A-skip(판단: injection·파괴적 git·env 오염은 QA grill 3라운드 커버, auth/PII/자동 push surface 없음) · prd ✓(잔여 = T-362 dogfood, ship 작업 자체)',
      '- 2026-07-16 v1.2.1 개시 (shawn 승인): 타기기 meta 부트스트랩 도구화 T-374 단건 — define N/A-skip (스코프 = T-374 + PRD §v1.2 연장, 별도 PRD 작업 불요 판단)',
      '- 2026-07-16 v1.2.1 ship: T-374 QA PASS(28체크) → CLI 재배포 → backup repo 7개 생성(shawn-kim-axz/<name>-meta, private) → 전 repo 메타 push → productune 코드 push. readiness N/A-skip(단건 패치, QA 적대검증으로 대체 판단).',
      '- 2026-11-17 PO: v1.2.1 readiness N/A-skip (patch)',
      '- 2026-11-17 PO: v1.3 readiness N/A-skip (v1.2 처럼)',
      '- 2026-11-17 PO: (v1.2 readiness N/A-skip 은 하지 않음)',
    ]) {
      p.put('docs/_shared/wiki/log.md', `# log\n\n${line}\n`)
      const r2 = cli(p, ['deploy', 'push', 'T-9'])
      expect(r2.code, line).not.toBe(0)
      expect(r2.err).toContain('no `v1.2 readiness N/A-skip` line')
    }
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-17 PO: v1.2 readiness N/A-skip (patch)\n')
    const ok = cli(p, ['deploy', 'push', 'T-9'])
    expect(ok.code).toBe(0)
    expect(remoteRef(p, 'refs/heads/main')).toBe(hf)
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
    fail(['deploy', 'push', 'T-9'], 'local tag v1.2 points at')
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

  test('C4: the PR was retargeted to another base before the merge — the failure line names that base, never main', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_RETARGET: 'staging' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('PR #7 merged into staging (already on origin)')
    expect(r.err).not.toContain('merged into main')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    // gh could not say the base: the line states it was not read instead of guessing main
    const q = setup()
    q.put('docs/home/tickets/v1.2/T-9.md', dec(q.dev))
    const u = cli(q, ['deploy', 'merge', 'T-9'], { GH_STUB_RETARGET: 'staging', GH_STUB_VIEW_FAIL: '1' })
    expect(u.code).not.toBe(0)
    expect(u.err).toContain('PR #7 merged (base branch not read')
    expect(u.err).not.toContain('merged into main')
  }, T)

  test('origin/dev not at the target refuses before gh runs — a forged local origin/dev does not count', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('more.txt', 'x'); git(p.root, ['add', 'more.txt']); git(p.root, ['commit', '-q', '-m', 'more'])
    gp(p, ['push', '-q', 'origin', 'dev'])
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
    expect(r.err).toContain('PR #7 merged into main (already on origin); origin/main')
    expect(r.err).toContain('so no tag was sent — a re-run does not finish this deploy')
    expect(r.err).not.toContain('nothing sent')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
  }, T)

  test('origin/main not an ancestor of the target refuses before gh runs', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['checkout', '-q', 'main']); p.put('hot.txt', 'x'); git(p.root, ['add', 'hot.txt']); git(p.root, ['commit', '-q', '-m', 'hot'])
    gp(p, ['push', '-q', 'origin', 'main'])
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('is not an ancestor of')
    expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
  }, T)
})

// A deploy that stopped half way: main landed, the tag did not. The re-run sends the tag only.
describe('prdt deploy resume and the dev branch (T-1563)', () => {
  const HOOK = '#!/bin/sh\nwhile read l ls r rs; do\n  case "$r" in\n' +
    '    refs/heads/main) [ "${MAIN_POLICY:-}" = 1 ] && [ "${ALLOW_MAIN_PUSH:-}" != 1 ] && { echo "main push blocked by policy" >&2; exit 1; }\n' +
    '      [ "${MAIN_POLICY:-}" = hard ] && { echo "main push blocked outright" >&2; exit 1; } ;;\n' +
    '  esac\ndone\nexit 0\n'
  // main policy: the client pre-push hook; tag block: the server (so the dry run passes and the real tag push fails)
  const hook = (p: P) => {
    fs.writeFileSync(path.join(p.root, '.git', 'hooks', 'pre-push'), HOOK, { mode: 0o755 })
    srv(p, 'pre-receive', 'while read o n r; do case "$r" in refs/tags/*) [ -n "${BLOCK_TAGS:-}" ] && { echo "tag push blocked" >&2; exit 1; } ;; esac; done\nexit 0\n')
  }
  const merges = (p: P) => fs.readFileSync(p.ghLog, 'utf8').split('\n').filter(l => l.startsWith('pr merge')).length

  test('merge: PR merged but tag refused → re-run tags main only (no gh merge); a local tag on another tree refuses; then R1', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    hook(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'], { BLOCK_TAGS: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('merged PR #7 (main')
    expect(r.err).toContain('tag v1.2 push refused')
    expect(r.err).toContain('(already on origin); tag v1.2 push refused')
    expect(r.err).toContain('it resumes and sends only the tag')
    expect(r.err).not.toContain('nothing sent')
    const main = remoteRef(p, 'refs/heads/main')!
    expect(tree(p, main)).toBe(tree(p, p.dev))
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    git(p.root, ['tag', '-f', 'v1.2', p.base])   // the leftover local tag moved to another tree
    const bad = cli(p, ['deploy', 'merge', 'T-9'])
    expect(bad.code).not.toBe(0)
    expect(bad.err).toContain('local tag v1.2 points at')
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
    expect(r.err).toContain('(already on origin); tag v1.2 push refused')
    expect(r.err).toContain('it resumes and sends only the tag')
    expect(r.err).not.toContain('nothing sent')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    const ok = cli(p, ['deploy', 'push', 'T-9'], { MAIN_POLICY: 'hard' })   // a main push now would be blocked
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

describe('prdt deploy QA round 1 (T-1563)', () => {
  test('real log.md line 1241 (`v1.16.2 readiness N/A-skip`) counts as v1.16.2 ship entry while po-state is another version', () => {
    const p = setup('build', 'v1.17', 'v1.16.2')
    const hf = hotfix(p, 'v1.16.2')   // T-1720: mid-version, only a hotfix built on main passes
    p.put('docs/home/tickets/v1.16.2/T-9.md', dec(hf, { ver: 'v1.16.2' }))
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-10 PO: v1.16.2 readiness N/A-skip (패치: 마지막 QA 전체 229/4685 · live-verify 5/5 가 대신함), 단계 ship. 배포 진행 (션님 「진행하자그럼」): dev → main PR · 태그 v1.16.2 push.\n')
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(remoteRef(p, 'refs/tags/v1.16.2')).toBe(hf)
  }, T)

  test('merge: a local version tag on the dev commit (same tree, v1.16.3 shape) refuses before any gh call and stays put; push accepts it', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['tag', 'v1.2', p.dev])
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('local tag v1.2 points at')
    expect(r.err).toContain('a PR merge makes a new commit')
    expect(r.err).toContain('nothing sent')
    expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
    expect(remoteRefs(p)).toBe(before)
    expect(git(p.root, ['rev-parse', 'refs/tags/v1.2'])).toBe(p.dev)   // never moved or deleted
    const ok = cli(p, ['deploy', 'push', 'T-9'])   // push ends main at the dev commit: that tag is the final one
    expect(ok.code).toBe(0)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
  }, T)

  test('gh runs against origin: --repo from origin URL, GH_REPO and GIT_* never reach it', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'merge', 'T-9'], { GH_REPO: 'evil/other', GIT_DIR: '/nonexistent' })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const log = fs.readFileSync(p.ghLog, 'utf8')
    expect(log).toContain('repo view github.com/acme/home --json deleteBranchOnMerge GH_REPO=unset')
    expect(log).toContain('--repo=github.com/acme/home GH_REPO=unset')
    expect(log).toContain(`pr merge 7 --merge --match-head-commit ${p.dev} --repo=github.com/acme/home GH_REPO=unset`)
    expect(log).not.toContain('evil')
  }, T)

  test('a send that times out says the outcome is unknown and to re-run, not "nothing sent"', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    srv(p, 'pre-receive', '[ -n "${HOOK_SLEEP:-}" ] && sleep "$HOOK_SLEEP"\nexit 0\n')
    const t = cli(p, ['deploy', 'push', 'T-9'], { HOOK_SLEEP: '15', PRDT_DEPLOY_NET_TIMEOUT_S: '4' })
    expect(t.code).not.toBe(0)
    expect(t.err).toContain('main push timed out after 4s — outcome unknown')
    expect(t.err).toContain('re-run `prdt deploy push T-9`')
    expect(t.err).not.toContain('nothing sent')
    const g = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_SLEEP: '15', PRDT_DEPLOY_NET_TIMEOUT_S: '4' })
    expect(g.code).not.toBe(0)
    expect(g.err).toContain('gh pr merge #7 timed out after 4s — outcome unknown')
    expect(g.err).not.toContain('nothing sent')
  }, T)
})

describe('prdt deploy QA round 2 (T-1563)', () => {
  test('git reads, git pushes and gh act on one repository: a pushurl, two url values, insteadOf or pushInsteadOf to another repo refuse before gh or any push', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const OTHER = 'testgh://github.com/evil/other.git'
    const before = remoteRefs(p), otherBefore = remoteRefs(p, p.other)
    const shapes: [string[], string, string[]][] = [
      [['remote.origin.pushurl', OTHER], 'remote.origin.pushurl is set', ['merge', 'push']],
      [['--add', 'remote.origin.url', OTHER], 'origin has 2 `url` values', ['merge', 'push']],
      [[`url.${OTHER}.pushInsteadOf`, 'testgh://github.com/acme/home.git'], "origin's push URL differs from the URL it is read from", ['merge', 'push']],
      // insteadOf moves reads and pushes together (push stays on one repo); gh's --repo would not follow it
      [[`url.${OTHER}.insteadOf`, 'testgh://github.com/acme/home.git'],
        'origin is configured as github.com/acme/home but git resolves it to github.com/evil/other', ['merge']],
    ]
    for (const [cfgArgs, want, acts] of shapes) {
      const cfg = fs.readFileSync(path.join(p.root, '.git', 'config'), 'utf8')
      git(p.root, ['config', ...cfgArgs])
      for (const act of acts) {
        const r = cli(p, ['deploy', act, 'T-9'])
        expect(r.code, `${act} ${want}`).not.toBe(0)
        expect(r.err).toContain(want)
        expect(r.err).toContain('nothing sent')
        expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
        expect(pushedUrls(p)).toEqual([])          // no push, not even a dry run
        expect(remoteRefs(p)).toBe(before)
        expect(remoteRefs(p, p.other)).toBe(otherBefore)
      }
      fs.writeFileSync(path.join(p.root, '.git', 'config'), cfg)
    }
    // the same repository for all four gh calls: gh's --repo, the URL git pushed to, and the bare repo that moved
    const ok = cli(p, ['deploy', 'merge', 'T-9'])
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    const gh = fs.readFileSync(p.ghLog, 'utf8').trim().split('\n')
    expect(gh.length).toBe(4) // repo view, pr list, pr merge, pr view (T-1603 C4)
    for (const l of gh) expect(l).toMatch(/(--repo=| view )github\.com\/acme\/home( |$)/)
    expect(pushedUrls(p)).toEqual(['testgh://github.com/acme/home.git'])
    const main = remoteRef(p, 'refs/heads/main')!
    expect(main).not.toBe(p.base)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(main)
    expect(remoteRefs(p, p.other)).toBe(otherBefore)
  }, T)

  test('push: with origin clean the pushed URL is origin and the other repository stays untouched', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const otherBefore = remoteRefs(p, p.other)
    const ok = cli(p, ['deploy', 'push', 'T-9'])
    expect(ok.code).toBe(0)
    expect(pushedUrls(p)).toEqual(['testgh://github.com/acme/home.git'])
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
    expect(remoteRefs(p, p.other)).toBe(otherBefore)
  }, T)

  test('after the PR merged, a failure names what was sent and the resume, never "nothing sent"; the re-run sends the tag only', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const r = cli(p, ['deploy', 'merge', 'T-9'], { GH_STUB_BREAK: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('PR #7 merged into main (already on origin); origin could not be read')
    expect(r.err).toContain('re-run `prdt deploy merge T-9`: it resumes and sends only the tag')
    expect(r.err).not.toContain('nothing sent')
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
    fs.rmSync(path.join(p.repos, 'broken'))
    const ok = cli(p, ['deploy', 'merge', 'T-9'])
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('resumed: tag only')
    expect(fs.readFileSync(p.ghLog, 'utf8').split('\n').filter(l => l.startsWith('pr merge')).length).toBe(1)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(remoteRef(p, 'refs/heads/main'))
  }, T)

  test('added product: ship entry needs `home2/v1.2 readiness N/A-skip` as one token; the refusal names home2/v1.2', () => {
    const p = setup('build', 'v1.3')
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'home2' }] }) + '\n')
    p.put('docs/home2/prd/PRD.md', '# PRD\n')
    p.put('docs/home2/tickets/v1.2/T-9.md', dec(p.dev))
    for (const line of ['- PO: v1.2 readiness N/A-skip (the first product)', '- PO: xhome2/v1.2 readiness N/A-skip',
      '- PO: other/home2/v1.2 readiness N/A-skip', '- PO: home2/v1.2.1 readiness N/A-skip']) {
      p.put('docs/_shared/wiki/log.md', `# log\n\n${line}\n`)
      const r = cli(p, ['deploy', 'push', 'T-9'])
      expect(r.code, line).not.toBe(0)
      expect(r.err).toContain('home2/v1.2 has not entered ship')
      expect(r.err).toContain('no `home2/v1.2 readiness N/A-skip` line')
      expect(remoteRef(p, 'refs/heads/main')).toBe(p.base)
    }
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-17 PO: home2/v1.2 readiness N/A-skip (patch)\n')
    const ok = cli(p, ['deploy', 'push', 'T-9'])
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('T-9: home2/v1.2 shipped')
    expect(ok.out).toContain('prdt deploy record home2 --version v1.2')
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    // T-1581: home2 shares the first product's code repo → its tag is `home2/v1.2` (contracts/git.md)
    expect(remoteRef(p, 'refs/tags/home2/v1.2')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBeNull()
  }, T)

  test('re-run after the tag landed but its push timed out reports shipped (exit 0, nothing sent); a tag on another tree is R1', () => {
    for (const act of ['push', 'merge']) {
      const p = setup()
      p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
      srv(p, 'post-receive', 'while read o n r; do case "$r" in refs/tags/*) [ -n "${TAG_SLEEP:-}" ] && sleep "$TAG_SLEEP" ;; esac; done\nexit 0\n')
      const t = cli(p, ['deploy', act, 'T-9'], { TAG_SLEEP: '25', PRDT_DEPLOY_NET_TIMEOUT_S: '10' })
      expect(t.code).not.toBe(0)
      expect(t.err).toContain('tag v1.2 push timed out after 10s — outcome unknown')
      const main = remoteRef(p, 'refs/heads/main')!
      expect(remoteRef(p, 'refs/tags/v1.2')).toBe(main)   // it landed
      const before = remoteRefs(p)
      const gh = fs.readFileSync(p.ghLog, 'utf8')
      const ok = cli(p, ['deploy', act, 'T-9'])
      expect(ok.code).not.toBe(0)
      expect(ok.err).toContain('T-9 already shipped as tag v1.2 on the remote')
      expect(ok.err).toContain(`this deploy is complete (tag on origin/main ${main.slice(0, 8)}`)
      expect(ok.err).toContain('nothing sent')
      expect(ok.err).toContain('Next: live-verify, then `prdt deploy record --version v1.2`')
      expect(ok.err).not.toContain('open a new deploy decision')
      expect(remoteRefs(p)).toBe(before)
      expect(fs.readFileSync(p.ghLog, 'utf8')).toBe(gh)
    }
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    gp(p, ['push', '-q', 'origin', `${p.base}:refs/tags/v1.2`])   // the version tag on another tree
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('T-9 already shipped as tag v1.2 on the remote')
    expect(r.err).toContain('nothing sent')
  }, T)

  test('push-blocking config is caught before gh or any send: remote.origin.mirror, push.pushOption the server lacks', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const before = remoteRefs(p)
    for (const [k, v, want] of [['remote.origin.mirror', 'true', 'remote.origin.mirror is true'],
      ['push.pushOption', 'x', 'push refused in a dry run (fatal: the receiving end does not support push options)']]) {
      git(p.root, ['config', k, v])
      for (const act of ['merge', 'push']) {
        const r = cli(p, ['deploy', act, 'T-9'])
        expect(r.code, `${act} ${k}`).not.toBe(0)
        expect(r.err).toContain(want)
        expect(r.err).toContain('nothing sent')
        expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
        expect(remoteRefs(p)).toBe(before)
      }
      git(p.root, ['config', '--unset', k])
    }
  }, T)
})

// T-1581 (deploy design §2.1, T-1593 G A · user answer 2026-11-18 "a"): each product's deploy remote
// (`deploy.remote`, default origin, registered remotes only), the per-product tag name (`<product>/vX` for a
// product sharing its code repo, first product `vX`), and prdt's own main push passing the managed pre-push hook.
describe('prdt deploy remote, product tag, own main push (T-1581)', () => {
  const refAt = (p: P, bare: string, ref: string) => {
    const r = spawnSync('git', ['--git-dir', bare, 'rev-parse', '-q', '--verify', ref], { encoding: 'utf8' })
    return r.status === 0 ? r.stdout.trim() : null
  }
  const withRemote = (p: P, deploy: unknown, extra: Record<string, unknown> = {}) => {
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, deploy, ...extra }) + '\n')
    git(p.root, ['remote', 'add', 'legacy', 'testgh://github.com/evil/other.git'])
  }
  const DEPLOY_MD = '---\nname: home\n---\n\n# Deploy\n'

  test('deploy.remote: push sends main and the tag to that remote only; R1 and record read it; origin untouched', () => {
    const p = setup()
    withRemote(p, { remote: 'legacy' })
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('docs/home/DEPLOY.md', DEPLOY_MD)
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(refAt(p, p.other, 'refs/heads/main')).toBe(p.dev)
    expect(refAt(p, p.other, 'refs/tags/v1.2')).toBe(p.dev)
    expect(remoteRefs(p)).toBe(before)
    expect(pushedUrls(p)).toEqual(['testgh://github.com/evil/other.git'])
    // R1 on the deploy remote: the same decision is used
    const again = cli(p, ['deploy', 'push', 'T-9'])
    expect(again.code).not.toBe(0)
    expect(again.err).toContain('T-9 already shipped as tag v1.2 on the remote')
    expect(again.err).toContain(`this deploy is complete (tag on legacy/main ${p.dev.slice(0, 8)}`)
    // record: what shipped = legacy/main (origin/main is still the base and matches no decision)
    const rec = cli(p, ['deploy', 'record'])
    expect(rec.err).toBe('')
    expect(rec.code).toBe(0)
    expect(fs.readFileSync(path.join(p.root, 'docs/home/DEPLOY.md'), 'utf8')).toMatch(/deployed: \{version: v1\.2, at: [0-9-]+, ref: v1\.2\}\n/)
  }, T)

  test('deploy.remote: merge needs that remote dev at the target, merges there through gh --repo of that remote, tags there', () => {
    const p = setup()
    withRemote(p, { remote: 'legacy' })
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'merge', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const main = refAt(p, p.other, 'refs/heads/main')!
    expect(git(p.tmp, ['--git-dir', p.other, 'rev-parse', `${main}^{tree}`])).toBe(tree(p, p.dev))
    expect(refAt(p, p.other, 'refs/tags/v1.2')).toBe(main)
    expect(fs.readFileSync(p.ghLog, 'utf8')).toContain('--repo=github.com/evil/other')
    expect(fs.readFileSync(p.ghLog, 'utf8')).not.toContain('acme/home')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('refused before anything is sent: an unregistered remote (names listed, URL never printed), a bad name, a malformed deploy object', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    git(p.root, ['remote', 'add', 'legacy', 'testgh://github.com/evil/other.git'])
    const before = remoteRefs(p)
    const other0 = remoteRefs(p, p.other)
    const fail = (deploy: unknown, want: string) => {
      p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, deploy }) + '\n')
      for (const act of ['push', 'merge']) {
        const r = cli(p, ['deploy', act, 'T-9'])
        expect(r.code, `${act} ${JSON.stringify(deploy)}`).not.toBe(0)
        expect(r.err).toContain(want)
        expect(r.err).toContain('nothing sent')
        expect(r.err).not.toContain('testgh://')
        expect(remoteRefs(p)).toBe(before)
        expect(remoteRefs(p, p.other)).toBe(other0)
        expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
      }
    }
    fail({ remote: 'nope' }, '`nope` is not a remote of')
    fail({ remote: 'nope' }, '(registered: legacy, origin); set `deploy.remote` in .prdt/config.json to one of them')
    fail({ remote: '--upload-pack=x' }, 'is not a remote name')
    fail(['vercel', 'deploy', '--prod'], '`deploy` in .prdt/config.json is not an object with `remote` / `vercel` / `run`')
    fail({ remote: 'origin', target: 'x' }, '`deploy` in .prdt/config.json is not an object with `remote` / `vercel` / `run`')
    fail({ remote: 3 }, '`deploy` in .prdt/config.json is not an object with `remote` / `vercel` / `run`')
    // an added product reads only its own products[] entry: the first product's deploy.remote is not inherited
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, deploy: { remote: 'legacy' },
      products: [{ name: 'home2', deploy: { remote: 'nope' } }] }) + '\n')
    p.put('docs/home2/prd/PRD.md', '# PRD\n')
    fs.rmSync(path.join(p.root, 'docs/home/tickets/v1.2/T-9.md'))   // move the decision away from T-9 (T-1529: one id, one file)
    p.put('docs/home/tickets/v1.2/T-8.md', dec(p.dev, { id: 'T-8' }))
    p.put('docs/home2/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('docs/_shared/wiki/log.md', '# log\n\n- PO: home2/v1.2 readiness N/A-skip\n')
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('set `deploy.remote` in .prdt/config.json `products[home2]` to one of them')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('a product sharing the first product code repo tags <product>/vX: the first product vX tag is not its R1; record ref is its tag', () => {
    const p = setup()
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, products: [{ name: 'home2' }] }) + '\n')
    p.put('docs/home2/prd/PRD.md', '# PRD\n')
    p.put('docs/home2/DEPLOY.md', DEPLOY_MD)
    p.put('docs/home2/tickets/v1.2/T-9.md', dec(p.dev))
    p.put('docs/_shared/wiki/log.md', '# log\n\n- PO: home2/v1.2 readiness N/A-skip\n')
    gp(p, ['push', '-q', 'origin', `${p.base}:refs/tags/v1.2`])   // the FIRST product's v1.2, on another tree
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toContain('tag home2/v1.2 on')
    expect(remoteRef(p, 'refs/tags/home2/v1.2')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.base)
    const again = cli(p, ['deploy', 'push', 'T-9'])
    expect(again.code).not.toBe(0)
    expect(again.err).toContain('T-9 already shipped as tag home2/v1.2 on the remote')
    const rec = cli(p, ['deploy', 'record', 'home2'])
    expect(rec.err).toBe('')
    expect(rec.code).toBe(0)
    expect(fs.readFileSync(path.join(p.root, 'docs/home2/DEPLOY.md'), 'utf8')).toMatch(/deployed: \{version: v1\.2, at: [0-9-]+, ref: home2\/v1\.2\}\n/)
  }, T)

  // prdt's managed pre-push hook (the real text, PREPUSH_SCRIPT) behind a wrapper that logs each ref with the
  // ALLOW_MAIN_PUSH value the hook saw
  const managed = (p: P) => {
    const r = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import prdt_cli; sys.stdout.write(prdt_cli.PREPUSH_SCRIPT)',
      path.dirname(PRDT_CLI)], { encoding: 'utf8' })
    expect(r.stdout).toContain('# productune managed pre-push hook')
    const real = path.join(p.tmp, 'managed-pre-push'); fs.writeFileSync(real, r.stdout, { mode: 0o755 })
    const log = path.join(p.tmp, 'hook.log'); fs.writeFileSync(log, '')
    fs.writeFileSync(path.join(p.root, '.git', 'hooks', 'pre-push'),
      `#!/bin/sh\nin=$(cat)\nprintf '%s\\n' "$in" | while read a b r d; do [ -n "$r" ] && echo "$r \${ALLOW_MAIN_PUSH:-none}" >> '${log}'; done\n` +
      `printf '%s\\n' "$in" | '${real}' "$@"\n`, { mode: 0o755 })
    return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).sort()
  }

  test('push passes prdt\'s own managed pre-push hook: ALLOW_MAIN_PUSH=1 on its main push only (dry run + push), never on the tag, whatever the caller set', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const seen = managed(p)
    const r = cli(p, ['deploy', 'push', 'T-9'], { ALLOW_MAIN_PUSH: '0' })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(remoteRef(p, 'refs/heads/main')).toBe(p.dev)
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
    expect(seen()).toEqual(['refs/heads/main 1', 'refs/heads/main 1', 'refs/tags/v1.2 none', 'refs/tags/v1.2 none'])
    // a used decision (R1) runs no push at all
    const again = cli(p, ['deploy', 'push', 'T-9'], { ALLOW_MAIN_PUSH: '1' })
    expect(again.code).not.toBe(0)
    expect(seen()).toHaveLength(4)
  }, T)

  test('push: the escape is never set before the decision and ship-entry checks pass; merge never sets it (the caller value is dropped)', () => {
    const p = setup('build', 'v1.3')   // v1.2 has not entered ship
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const seen = managed(p)
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('v1.2 has not entered ship')
    expect(seen()).toEqual([])
    const q = setup()
    q.put('docs/home/tickets/v1.2/T-9.md', dec(q.dev))
    const seenQ = managed(q)
    const m = cli(q, ['deploy', 'merge', 'T-9'], { ALLOW_MAIN_PUSH: '1' })
    expect(m.err).toBe('')
    expect(m.code).toBe(0)
    expect(seenQ()).toEqual(['refs/tags/v1.2 none', 'refs/tags/v1.2 none'])
  }, T)
})

// T-1581 slice 2 (deploy design §2.1 「Vercel 배포 id 기록」 · 「`promote`」 · 「Vercel 인증 확인」) and the two QA
// d-v117-t1581-qa1 fixes. `vercel` is a stub on PATH (every PATH dir holding a real `vercel` is dropped, so no
// real Vercel call can happen); its `list --json` prints the shape of Vercel CLI 56.4.1
// (dist/commands/list/index.js: {contextName, deployments: [{id, url, name, state, target, createdAt, creator,
// meta}], pagination}), with a production deployment for any `--meta githubCommitSha=<sha>`.
const VERCEL_STUB = `#!/bin/bash
set -u
echo "$*" >> "$VERCEL_STUB_LOG"
case "$1" in
  whoami) echo "alice alice@example.com"; exit "\${VERCEL_STUB_AUTH:-0}" ;;
  list)
    [ -n "\${VERCEL_STUB_LIST_RC:-}" ] && { echo "Error: team-secret-x not accessible" >&2; exit "$VERCEL_STUB_LIST_RC"; }
    sha=""; for a in "$@"; do case "$a" in githubCommitSha=*) sha="\${a#githubCommitSha=}" ;; esac; done
    n=$(cat "$VERCEL_STUB_COUNT" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$VERCEL_STUB_COUNT"
    if [ -n "$sha" ] && [ "$n" -gt "\${VERCEL_STUB_LATE:-0}" ] && [ -z "\${VERCEL_STUB_NONE:-}" ]; then
      s8=\${sha:0:8}
      printf '{"contextName":"acme","deployments":[{"id":"dpl_new%s","url":"m-new.vercel.app","state":"READY","target":"production","createdAt":200,"creator":{"uid":"u1","username":"alice"},"meta":{"githubCommitSha":"%s"}},{"id":"dpl_old%s","url":"m-old.vercel.app","state":"READY","target":"production","createdAt":100,"creator":{"uid":"u1","username":"alice"},"meta":{"githubCommitSha":"%s"}}],"pagination":null}\\n' "$s8" "$sha" "$s8" "$sha"
    else
      printf '{"deployments":[],"pagination":null,"contextName":"acme"}\\n'
    fi ;;
  promote) echo "promoting for alice"; exit "\${VERCEL_STUB_PROMOTE_RC:-0}" ;;
  *) exit 2 ;;
esac
`
const NO_VERCEL_PATH = (process.env.PATH ?? '').split(':').filter(d => d && !fs.existsSync(path.join(d, 'vercel'))).join(':')

describe('prdt deploy promote, Vercel deployment id, QA fixes (T-1581 slice 2)', () => {
  const vsetup = (o: { stub?: boolean; vercel?: unknown } = {}) => {
    const p = setup()
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {},
      deploy: { vercel: o.vercel ?? { project: 'minigame', scope: 'acme' } } }) + '\n')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const vlog = path.join(p.tmp, 'vercel.log'); fs.writeFileSync(vlog, '')
    if (o.stub !== false) fs.writeFileSync(path.join(p.bin, 'vercel'), VERCEL_STUB, { mode: 0o755 })
    const env = { PATH: `${p.bin}:${NO_VERCEL_PATH}`, VERCEL_STUB_LOG: vlog, VERCEL_STUB_COUNT: path.join(p.tmp, 'vercel.count'),
      PRDT_DEPLOY_VERCEL_WAIT_S: '0' }
    const run = (args: string[], extra: Record<string, string> = {}) => cli(p, args, { ...env, ...extra })
    const vcalls = () => fs.readFileSync(vlog, 'utf8').split('\n').filter(Boolean)
    const decision = () => fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-9.md'), 'utf8')
    return { p, run, vcalls, decision }
  }

  test('QA fix 1: a caller-set ALLOW_MAIN_PUSH reaches no git call of prdt deploy push · merge · record but its own main push and dry run', () => {
    const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    expect(realGit).not.toBe('')
    for (const act of ['push', 'merge']) {
      const p = setup()
      p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
      p.put('docs/home/DEPLOY.md', '---\nname: home\n---\n\n# Deploy\n')
      // a PATH git logging ALLOW_MAIN_PUSH for each top-level call (calls git makes itself — remote helper,
      // receive-pack — carry the marker and are not logged)
      const wbin = path.join(p.tmp, 'wbin'); fs.mkdirSync(wbin)
      const glog = path.join(p.tmp, 'git-env.log'); fs.writeFileSync(glog, '')
      fs.writeFileSync(path.join(wbin, 'git'), `#!/bin/bash\nif [ -z "\${GITWRAP_IN:-}" ]; then printf '%s | %s\\n' "\${ALLOW_MAIN_PUSH-unset}" "$*" >> '${glog}'; fi\n` +
        `export GITWRAP_IN=1\nexec '${realGit}' "$@"\n`, { mode: 0o755 })
      const env = { ALLOW_MAIN_PUSH: '1', PATH: `${wbin}:${p.bin}:${process.env.PATH}` }
      const r = cli(p, ['deploy', act, 'T-9'], env)
      expect(r.err).toBe('')
      expect(r.code).toBe(0)
      expect(cli(p, ['deploy', 'record'], env).code).toBe(0)
      const rows = fs.readFileSync(glog, 'utf8').split('\n').filter(Boolean)
      expect(rows.length).toBeGreaterThan(15)
      const mainPush = (row: string) => / push .*:refs\/heads\/main$/.test(row)
      for (const row of rows) expect(row, row).toMatch(mainPush(row) ? /^1 \| / : /^unset \| /)
      expect(rows.filter(mainPush)).toHaveLength(act === 'push' ? 2 : 0)
    }
  }, T)

  test('QA fix 2: R1 with an explicit deploy.remote that is not registered reads as cannot-check — check-place refuses, never passes', () => {
    const p = setup()
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    expect(cli(p, ['tickets', 'check-place', '--place', 'deploy', '--target', p.dev]).code).toBe(0)
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {}, deploy: { remote: 'nope' } }) + '\n')
    const r = cli(p, ['tickets', 'check-place', '--place', 'deploy', '--target', p.dev, '--json'])
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, missing: 'remote-unreadable', ticket: 'T-9' })
  }, T)

  test('push on a Vercel product: auth by exit code only, then after the tag writes vercel_deployment (newest production deployment of main), printing id + sha8 only', () => {
    const { p, run, vcalls, decision } = vsetup()
    const r = run(['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const id = `dpl_new${p.dev.slice(0, 8)}`
    expect(r.out).toContain(`vercel_deployment: ${id} (main ${p.dev.slice(0, 8)})`)
    expect(r.out).not.toMatch(/alice|example\.com|dpl_old|vercel\.app/)
    expect(decision()).toMatch(new RegExp(`^vercel_deployment: ${id}$`, 'm'))
    expect(remoteRef(p, 'refs/tags/v1.2')).toBe(p.dev)
    const calls = vcalls()
    expect(calls[0]).toBe('whoami --non-interactive --scope acme')
    expect(calls.slice(1)).toEqual(Array(2).fill(`list minigame --environment production --meta githubCommitSha=${p.dev} --json --non-interactive --scope acme`))
    expect(calls.join('\n')).not.toContain('--token')
    // fmt --check accepts the written key
    expect(cli(p, ['tickets', 'fmt', 'T-9', '--check']).out).not.toContain('vercel_deployment')
  }, T)

  test('merge on a Vercel product records the deployment of the merge commit; a deployment that appears late is waited for', () => {
    const { p, run, decision } = vsetup()
    const r = run(['deploy', 'merge', 'T-9'], { PRDT_DEPLOY_VERCEL_WAIT_S: '3', VERCEL_STUB_LATE: '2' })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const main = remoteRef(p, 'refs/heads/main')!
    expect(main).not.toBe(p.dev)
    expect(decision()).toMatch(new RegExp(`^vercel_deployment: dpl_new${main.slice(0, 8)}$`, 'm'))
  }, T)

  test('missing Vercel auth or CLI, or no team access, refuses before anything is sent, naming what the user sets and never a value', () => {
    for (const [extra, want, stub] of [
      [{ VERCEL_STUB_AUTH: '1' }, 'Vercel CLI is not logged in on this machine (vercel whoami exited 1)', true],
      [{}, 'vercel (Vercel CLI) not found on PATH', false],
    ] as const) {
      const { p, run, vcalls } = vsetup({ stub })
      const before = remoteRefs(p)
      for (const act of ['push', 'merge']) {
        const r = run(['deploy', act, 'T-9'], extra)
        expect(r.code).not.toBe(0)
        expect(r.err).toContain(want)
        expect(r.err).toContain('`vercel login` (once per machine) or the VERCEL_TOKEN environment variable in your own shell')
        expect(r.err).toContain('team acme / project minigame — nothing sent')
        expect(r.err).not.toMatch(/alice|example\.com/)
        expect(remoteRefs(p)).toBe(before)
        expect(pushedUrls(p)).toEqual([])
        expect(fs.readFileSync(p.ghLog, 'utf8')).toBe('')
      }
      if (stub) expect(vcalls().every(c => c.startsWith('whoami '))).toBe(true)
    }
    const { p, run } = vsetup()
    const before = remoteRefs(p)
    const r = run(['deploy', 'push', 'T-9'], { VERCEL_STUB_LIST_RC: '1' })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('vercel list for project minigame (scope acme) exited 1 — check this machine\'s Vercel account has access to that team and project — nothing sent')
    expect(r.err).not.toContain('team-secret-x')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('deployment not found in time: the deploy still exits 0 without the key; promote looks it up, writes it and promotes exactly it', () => {
    const { p, run, vcalls, decision } = vsetup()
    const r = run(['deploy', 'push', 'T-9'], { VERCEL_STUB_NONE: '1' })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toContain(`Vercel production deployment for ${p.dev.slice(0, 8)} not found in 0s — \`vercel_deployment\` not written; \`prdt deploy promote T-9\` looks it up again`)
    expect(decision()).not.toContain('vercel_deployment')
    const miss = run(['deploy', 'promote', 'T-9'], { VERCEL_STUB_NONE: '1' })
    expect(miss.code).not.toBe(0)
    expect(miss.err).toContain('nothing sent')
    expect(vcalls().some(c => c.startsWith('promote'))).toBe(false)
    const ok = run(['deploy', 'promote', 'T-9'])
    expect(ok.err).toBe('')
    expect(ok.code).toBe(0)
    const id = `dpl_new${p.dev.slice(0, 8)}`
    expect(decision()).toMatch(new RegExp(`^vercel_deployment: ${id}$`, 'm'))
    expect(ok.out).toContain(`promoted ${id} (T-9, main ${p.dev.slice(0, 8)})`)
    expect(ok.out).toContain('Next: live-verify, then `prdt deploy record --version v1.2`')
    expect(ok.out).not.toMatch(/alice|vercel\.app/)
    expect(vcalls().filter(c => c.startsWith('promote'))).toEqual([`promote ${id} --non-interactive --scope acme`])
    expect(vcalls().join('\n')).not.toContain('--token')
    // the recorded id is checked again, then promoted
    const again = run(['deploy', 'promote', 'T-9'])
    expect(again.code).toBe(0)
    expect(vcalls().filter(c => c.startsWith('promote'))).toHaveLength(2)
  }, T)

  test('promote refuses, promoting nothing: not shipped yet, not a Vercel product, main holds other content, a recorded id that is not main\'s production deployment, no auth, vercel promote failing', () => {
    const { p, run, vcalls, decision } = vsetup()
    const promotes = () => vcalls().filter(c => c.startsWith('promote')).length
    const fail = (want: string, extra: Record<string, string> = {}) => {
      const r = run(['deploy', 'promote', 'T-9'], extra)
      expect(r.code, want).not.toBe(0)
      expect(r.err).toContain(want)
      expect(r.err).not.toMatch(/alice|example\.com|team-secret-x/)
      return r
    }
    fail('T-9 has not shipped (tag v1.2 is not on origin); ship it with `prdt deploy merge|push T-9` — nothing sent')
    expect(run(['deploy', 'push', 'T-9']).code).toBe(0)
    const id = `dpl_new${p.dev.slice(0, 8)}`
    expect(decision()).toContain(`vercel_deployment: ${id}`)
    fail('Vercel CLI is not logged in on this machine', { VERCEL_STUB_AUTH: '1' })
    fail('vercel promote exited 1', { VERCEL_STUB_PROMOTE_RC: '1' })
    expect(promotes()).toBe(1)
    const n = promotes()
    // a recorded id that the lookup does not return for main's commit
    const path9 = path.join(p.root, 'docs/home/tickets/v1.2/T-9.md')
    fs.writeFileSync(path9, decision().replace(id, 'dpl_other1'))
    fail(`T-9 records vercel_deployment dpl_other1, which is not a production deployment of project minigame for main ${p.dev.slice(0, 8)} — nothing sent`)
    fs.writeFileSync(path9, decision().replace('dpl_other1', id))
    // main moved on to other content: promoting T-9's deployment would put other content in production
    git(p.root, ['checkout', '-q', 'main']); git(p.root, ['reset', '-q', '--hard', p.dev]); p.put('hot.txt', 'x')
    git(p.root, ['add', 'hot.txt']); git(p.root, ['commit', '-q', '-m', 'hot']); gp(p, ['push', '-q', 'origin', 'main'])
    fail(`T-9 targets ${tree(p, p.dev).slice(0, 8)}, but origin/main holds ${tree(p, 'refs/heads/main').slice(0, 8)}; promoting it would put other content in production — open a new deploy decision (R1) — nothing sent`)
    expect(promotes()).toBe(n)
    // not a Vercel product
    p.put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
    fail('promote is for a Vercel product: no `deploy.vercel` in .prdt/config.json — nothing sent')
    expect(promotes()).toBe(n)
  }, T)
})

// T-1720 (T-1700 supersedes T-1511 X1): mid-version (the decision's line at stage define/build) a public release
// passes only as a patch-cycle hotfix; anything else is refused with the three private alternatives (screen set
// T-1719 screen 3, option A) and sends nothing. Version end (stage ship) is the suite above.
describe('prdt deploy: no public release in the middle of a version (T-1720)', () => {
  const ALT_KO = ['공개 배포는 버전 끝에 한 번이에요 (긴급 hotfix 만 예외). 지금 보내면 외부 사용자의 서비스가 바뀌어요.',
    '먼저 써 보려면 셋 중 하나로 하세요:',
    '  1. 이 기기 설치  커밋한 것만 이 기기에 설치해요. 설치본이 어느 커밋인지 기록돼요.',
    '  2. dev 로컬 테스트  dev 의 코드를 이 기기에서 돌려 봐요. 공개 서비스는 그대로예요.',
    '  3. staging에 올리기  공개하지 않는 staging 에 올려 써 봐요.',
    '어느 쪽으로 할지 PO 에게 말해 주세요.']
  const refusedKo = (r: { err: string; code: number | null }, open: string) => {
    expect(r.code).not.toBe(0)
    const lines = r.err.trimEnd().split('\n')
    expect(lines.slice(0, 7)).toEqual([`거절: 지금은 ${open} 개발 중이라 공개 배포를 할 수 없어요.`, ...ALT_KO])
    expect(lines[7]).toMatch(/^근거: .*보낸 것은 없어요\.$/)
    return lines[7]
  }
  // the v1.17 case: v1.17 in Define, T-1440 · T-1508 merged on dev, shipped as patch v1.16.4 through the dev→main
  // PR (decision T-1532, `v1.16.4 readiness N/A-skip`, slice tickets moved into the v1.16.4 folder on close)
  function v1164(p: P) {
    p.put('docs/home/tickets/v1.16.4/T-1532.md', dec(p.dev, { id: 'T-1532', ver: 'v1.16.4' }))
    for (const id of ['T-1440', 'T-1508']) p.put(`docs/home/tickets/v1.16.4/${id}.md`, `---\nid: ${id}\nslug: s\ntype: design\nstatus: done\nassignee: po\ncreated: 2026-11-06\n---\n`)
    p.put('docs/_shared/wiki/log.md', '# log\n\n- 2026-11-13 PO: v1.16.4 readiness N/A-skip (v1.17 조각 T-1440 · T-1508)\n')
    fs.writeFileSync(p.ghList, JSON.stringify([{ number: 22, headRefOid: p.dev }]))
  }

  test('replay v1.17 → v1.16.4 (T-1440 · T-1508): merge and push of the dev commit are refused with the three alternatives, nothing sent', () => {
    const p = setup('define', 'v1.17', 'v1.16.4')
    v1164(p)
    const before = remoteRefs(p)
    for (const act of ['merge', 'push']) {
      const r = cli(p, ['deploy', act, 'T-1532'], { PRDT_LANG: 'ko' })
      expect(refusedKo(r, 'v1.17')).toContain('dev 커밋 1개')
      expect(remoteRefs(p)).toBe(before)
    }
    expect(fs.readFileSync(p.ghLog, 'utf8')).not.toContain('pr merge')
    // the same release at version end (stage ship of v1.16.4's own round) is not this refusal
    p.put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.16.4', current_task: null }) + '\n')
    const ok = cli(p, ['deploy', 'push', 'T-1532'])
    expect(ok.err).toBe('')
    expect(remoteRef(p, 'refs/tags/v1.16.4')).toBe(p.dev)
  }, T)

  test('en: the same refusal in English, alternatives in the same order', () => {
    const p = setup('build', 'v1.17', 'v1.16.4')
    v1164(p)
    const r = cli(p, ['deploy', 'push', 'T-1532'])
    expect(r.code).not.toBe(0)
    const lines = r.err.trimEnd().split('\n')
    expect(lines[0]).toBe('Refused: v1.17 is still in development, so a public deploy is not allowed now.')
    expect(lines.slice(3, 6).map(l => l.split('  ')[1])).toEqual(['1. Install on this machine', '2. Local test from dev', '3. Push to staging'])
    expect(lines[7]).toContain('Nothing was sent.')
  }, T)

  test('a patch folder holding an early-release record of the open version is refused even when the target is built on main', () => {
    const p = setup('build', 'v1.17', 'v1.16.4')
    const hf = hotfix(p, 'v1.16.4')
    p.put('docs/home/tickets/v1.16.4/T-1532.md', dec(hf, { id: 'T-1532', ver: 'v1.16.4' }))
    p.put('docs/home/tickets/v1.17/T-1440.md', '---\nid: T-1440\nslug: s\ntype: design\nstatus: done\nassignee: po\ncreated: 2026-11-06\n---\n')
    p.put('docs/home/tickets/v1.16.4/T-1533.md', '---\nid: T-1533\nslug: s\ntype: ops\nstatus: open\nassignee: po\ndeps: [T-1440]\ncreated: 2026-11-13\n---\n')
    p.put('docs/_shared/wiki/log.md', '# log\n\n- PO: v1.16.4 readiness N/A-skip\n')
    const before = remoteRefs(p)
    const r = cli(p, ['deploy', 'push', 'T-1532'], { PRDT_LANG: 'ko' })
    expect(refusedKo(r, 'v1.17')).toContain('T-1533')
    // the X1 record tied by `prd_item` instead of deps
    p.put('docs/home/tickets/v1.16.4/T-1533.md', '---\nid: T-1533\nslug: s\ntype: ops\nstatus: open\nassignee: po\nprd_item: v1.17#early\ncreated: 2026-11-13\n---\n')
    expect(refusedKo(cli(p, ['deploy', 'push', 'T-1532'], { PRDT_LANG: 'ko' }), 'v1.17')).toContain('T-1533')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('the open version itself while still in Build is refused with the alternatives', () => {
    const p = setup('build', 'v1.2')
    p.put('docs/home/tickets/v1.2/T-9.md', dec(p.dev))
    const before = remoteRefs(p)
    expect(refusedKo(cli(p, ['deploy', 'push', 'T-9'], { PRDT_LANG: 'ko' }), 'v1.2')).toContain('build')
    expect(remoteRefs(p)).toBe(before)
  }, T)

  test('patch-cycle hotfix still passes mid-version: a fix built on main, dev untouched', () => {
    const p = setup('build', 'v1.17', 'v1.16.5')
    const hf = hotfix(p, 'v1.16.5')
    p.put('docs/home/tickets/v1.16.5/T-9.md', dec(hf, { ver: 'v1.16.5' }))
    p.put('docs/_shared/wiki/log.md', '# log\n\n- PO: v1.16.5 readiness N/A-skip (hotfix)\n')
    const r = cli(p, ['deploy', 'push', 'T-9'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(remoteRef(p, 'refs/heads/main')).toBe(hf)
    expect(remoteRef(p, 'refs/tags/v1.16.5')).toBe(hf)
    expect(remoteRef(p, 'refs/heads/dev')).toBe(p.dev)
  }, T)

  // QA grill of b0c0665f, hole 1: the open version's own `readiness N/A-skip` line is not a ship entry mid-version
  test('the open version\'s own N/A-skip log line lets no mid-Build release through (v1.17 and v1.17.0 spelling); a real ship entry does', () => {
    for (const [stage, ver] of [['build', 'v1.17'], ['define', 'v1.17.0'], ['build', 'v1.17.0']]) {
      const p = setup(stage, 'v1.17', ver)
      p.put(`docs/home/tickets/${ver}/T-9.md`, dec(p.dev, { ver }))
      p.put('docs/_shared/wiki/log.md', `# log\n\n- PO: ${ver} readiness N/A-skip\n`)
      const before = remoteRefs(p)
      expect(refusedKo(cli(p, ['deploy', 'push', 'T-9'], { PRDT_LANG: 'ko' }), 'v1.17')).toContain(stage)
      expect(refusedKo(cli(p, ['deploy', 'merge', 'T-9'], { PRDT_LANG: 'ko' }), 'v1.17')).toContain(stage)
      expect(remoteRefs(p)).toBe(before)
      expect(fs.readFileSync(p.ghLog, 'utf8')).not.toContain('pr merge')
      if (ver === 'v1.17') {
        p.put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.17', current_task: null }) + '\n')
        const ok = cli(p, ['deploy', 'push', 'T-9'])
        expect(ok.err).toBe('')
        expect(remoteRef(p, 'refs/tags/v1.17')).toBe(p.dev)
      }
    }
  }, T)

  // holes 2 · 3: dev work copied onto main (cherry-pick · squash · rebase) and a hotfix merged into dev before push.
  // main already carries the v1.16.5 notes (p.dev); dev then holds three round commits, none with main as parent
  // except s1 — so every copy below gets a new sha (QA fixture trap: a copy onto its own parent can rebuild the sha).
  function round(p: P) {
    git(p.root, ['update-ref', 'refs/heads/main', p.dev]); git(p.root, ['push', '-q', p.bare, 'main'])
    const c = (file: string, body: string, m: string) => {
      p.put(file, body); git(p.root, ['add', file]); git(p.root, ['commit', '-q', '-m', m]); return git(p.root, ['rev-parse', 'HEAD'])
    }
    const s1 = c('a.txt', '1\n', 'feat: s1'), s2 = c('b.txt', 'x\n', 'feat: s2'), s3 = c('a.txt', '1\n2\n', 'feat: s3')
    git(p.root, ['push', '-q', p.bare, 'dev'])
    p.put('docs/_shared/wiki/log.md', '# log\n\n- PO: v1.16.5 readiness N/A-skip\n')
    return { s1, s2, s3 }
  }
  // a branch from main, `build` run on it, its tip = the decision's target; dev stays checked out
  function onMain(p: P, name: string, build: () => void) {
    git(p.root, ['checkout', '-q', '-b', name, p.dev]); build()
    const oid = git(p.root, ['rev-parse', 'HEAD'])
    git(p.root, ['checkout', '-q', '-f', 'dev'])
    p.put('docs/home/tickets/v1.16.5/T-9.md', dec(oid, { ver: 'v1.16.5' }))
    return oid
  }
  const commitAll = (p: P, m: string, files: string[]) => { git(p.root, ['add', ...files]); git(p.root, ['commit', '-q', '-m', m]) }

  test('dev work copied onto main — cherry-pick -x, merge --squash, rebase --onto main, a file taken from dev — is refused mid-version', () => {
    const p = setup('build', 'v1.17', 'v1.16.5')
    const { s1, s2 } = round(p)
    const before = remoteRefs(p)
    const shapes: [string, () => void][] = [
      ['cherry-pick', () => git(p.root, ['cherry-pick', '-x', s2])],
      ['squash', () => { git(p.root, ['merge', '--squash', 'dev']); git(p.root, ['commit', '-q', '-m', 'squash dev']) }],
      ['rebase', () => { git(p.root, ['reset', '-q', '--hard', s2]); git(p.root, ['rebase', '-q', '--onto', p.dev, s1]) }],
      // a file touched twice on dev, brought over whole: only the cumulative dev change matches it
      ['file', () => { git(p.root, ['checkout', 'dev', '--', 'a.txt']); commitAll(p, 'fix: a', ['a.txt']) }],
    ]
    for (const [name, build] of shapes) {
      const oid = onMain(p, `copy-${name}`, build)
      expect(spawnSync('git', ['-C', p.root, 'merge-base', '--is-ancestor', oid, 'dev']).status, name).toBe(1)   // a copy, not dev's own commit
    }
    for (const [name] of shapes) {
      const oid = git(p.root, ['rev-parse', `copy-${name}`])
      p.put('docs/home/tickets/v1.16.5/T-9.md', dec(oid, { ver: 'v1.16.5' }))
      const fact = refusedKo(cli(p, ['deploy', 'push', 'T-9'], { PRDT_LANG: 'ko' }), 'v1.17')
      expect(fact, name).toContain(oid.slice(0, 8))
      expect(fact, name).toContain('--hotfix')
      expect(remoteRefs(p)).toBe(before)
    }
  }, T)

  test('--hotfix lets an emergency cherry-pick through mid-version, and the output and wiki/log.md record it; a main-built fix needs no flag', () => {
    const p = setup('build', 'v1.17', 'v1.16.5')
    const { s2 } = round(p)
    const oid = onMain(p, 'hf-pick', () => git(p.root, ['cherry-pick', '-x', s2]))
    const r = cli(p, ['deploy', 'push', 'T-9', '--hotfix'], { PRDT_LANG: 'ko' })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toContain('--hotfix')
    expect(r.out).toContain(oid.slice(0, 8))
    expect(remoteRef(p, 'refs/heads/main')).toBe(oid)
    expect(remoteRef(p, 'refs/tags/v1.16.5')).toBe(oid)
    const log = fs.readFileSync(path.join(p.root, 'docs/_shared/wiki/log.md'), 'utf8').trimEnd().split('\n')
    expect(log[log.length - 1]).toMatch(/^- \d{4}-\d{2}-\d{2} prdt deploy: T-9 v1\.16\.5 --hotfix/)
    expect(log[log.length - 1]).toContain(oid.slice(0, 8))
    // a fix written on main with no dev counterpart: no flag, nothing logged
    const q = setup('build', 'v1.17', 'v1.16.5')
    round(q)
    const fix = onMain(q, 'hf-own', () => { q.put('hot.txt', 'fix\n'); commitAll(q, 'fix: hot', ['hot.txt']) })
    const ok = cli(q, ['deploy', 'push', 'T-9'])
    expect(ok.err).toBe('')
    expect(remoteRef(q, 'refs/tags/v1.16.5')).toBe(fix)
    expect(fs.readFileSync(path.join(q.root, 'docs/_shared/wiki/log.md'), 'utf8')).not.toContain('--hotfix')
  }, T)

  test('a hotfix merged into dev before the push is refused with the order: release from main first, then merge back to dev', () => {
    const p = setup('build', 'v1.17', 'v1.16.5')
    round(p)
    const fix = onMain(p, 'hf-early', () => { p.put('hot.txt', 'fix\n'); commitAll(p, 'fix: hot', ['hot.txt']) })
    git(p.root, ['merge', '-q', '--no-ff', '-m', 'merge hotfix', 'hf-early'])   // on dev, before deploy push
    const before = remoteRefs(p)
    for (const extra of [[], ['--hotfix']]) {
      const r = cli(p, ['deploy', 'push', 'T-9', ...extra], { PRDT_LANG: 'ko' })
      const fact = refusedKo(r, 'v1.17')
      expect(fact).toContain(fix.slice(0, 8))
      expect(fact).toContain('main 에서 먼저 공개 배포한 뒤 dev 로 merge 해요')
      expect(remoteRefs(p)).toBe(before)
    }
  }, T)
})
