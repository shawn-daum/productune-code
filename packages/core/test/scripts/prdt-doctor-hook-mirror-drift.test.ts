/**
 * prdt doctor — hook mirror↔repo drift (T-532).
 *
 * `~/.claude/settings.json` registers commands under the MIRROR path
 * (`~/.prdt/hooks/<basename>`), never the repo path — so a hook fix
 * committed to `packages/core/scripts/hooks/` binds nothing on a real
 * machine until `install.sh` resyncs the mirror. T-507 added the same class
 * of check for the discipline tree (`discipline_mirror_drift_warnings`) and
 * the CLI script itself (`prdt_script_drift_warnings`); this covers the gap
 * neither named. Measured live (PO, 2026-08-31): two hook fixes landed on
 * `dev`, both mirrored hooks differed from the repo, doctor's 27 warnings
 * named none of it, and the defect one of the fixes had just repaired fired
 * again in the same session because the harness was still running the
 * stale mirror copy.
 *
 * Both mirror-vs-repo drift checks this ticket builds on
 * (`discipline_mirror_drift_warnings`, `prdt_script_drift_warnings`)
 * resolve their own repo-checkout path relative to `Path(__file__)` — the
 * running script's OWN location. So does `hook_mirror_drift_warnings`'s
 * `_hooks_repo_path()`. That makes the check untestable against a
 * synthetic repo unless the CLI script itself is copied to a location that
 * recreates the `packages/core/scripts/{prdt,hooks/}` shape — which is what
 * this file does: a throwaway git checkout under a temp dir, with the real
 * CLI copied in and hook files committed to ITS OWN git history, never the
 * real repo's.
 *
 * Positive control first (machine:fact--discipline-editing): a clean pass
 * proves nothing on its own, so every scenario below that expects silence
 * has a sibling scenario proving the same fixture-shape reports when
 * deliberately drifted.
 */

import path from 'path'
import { copyPrdtCli } from '../helpers/copy-prdt'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { freshInstall, hasJq } from '../helpers/install-fixture'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

// T-1518: slow for a real reason: freshInstall() runs the real install.sh (~7 s alone), then init + doctor ×2 + the printed repair, all in one test; beforeAll builds a git history. A fixed 15 s-class per-test budget (vitest's scaled testTimeout) is shorter than the
// test's own subprocess chain under load 9-20; this file's tests take the shared load-scaled `doctor` budget
// (scripts/vitest-timeouts.cjs, T-649) as their per-test cap — still hang detection, not permission to be slow.
vi.setConfig({ testTimeout: subprocessTimeout('doctor'), hookTimeout: subprocessTimeout('doctor') })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const REAL_PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')
const GIT = which('git')

const GIT_ENV = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.example',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.example',
}

let sandbox: string
let repoRoot: string       // throwaway git checkout, shaped like the real repo
let hooksRepoDir: string   // <repoRoot>/packages/core/scripts/hooks
let cliCopy: string        // <repoRoot>/packages/core/scripts/prdt — a copy of the REAL script
let machineHome: string    // PRDT_HOME (the mirror lives at <machineHome>/hooks)
let projectDir: string
let template: string       // the seeded fixture, built ONCE per file (T-557)

function git(args: string[], cwd: string) {
  execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...GIT_ENV } })
}

function mirrorHook(basename: string, content: string) {
  fs.mkdirSync(path.join(machineHome, 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(machineHome, 'hooks', basename), content)
}

/** Runs the COPIED cli (never the real one) so `Path(__file__)` inside it
 *  resolves to the throwaway checkout, not the real repo. */
function doctor(env: Record<string, string> = {}): string[] {
  const out = execFileSync('python3', [cliCopy, 'doctor'], {
    cwd: projectDir,
    env: { ...process.env, PRDT_HOME: machineHome, ...env },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
  return out.split('\n').filter((l) => l.includes('hooks: mirror'))
}

/** The empty shell every fixture starts from, under an arbitrary root: a
 *  throwaway checkout shaped like the real repo with the REAL cli copied in,
 *  plus the mirror-home and project dirs. Cheap — mkdirs, one copyFileSync
 *  and `git init`. The expensive half is what buildRepoHistory() adds. */
function scaffold(root: string) {
  const scriptsDir = path.join(root, 'repo', 'packages', 'core', 'scripts')
  fs.mkdirSync(path.join(scriptsDir, 'hooks'), { recursive: true })
  copyPrdtCli(REAL_PRDT_CLI, path.join(scriptsDir, 'prdt'))
  fs.chmodSync(path.join(scriptsDir, 'prdt'), 0o755)
  execFileSync('git', ['init', '-q'], { cwd: path.join(root, 'repo') })
  fs.mkdirSync(path.join(root, 'prdt-home', 'wiki'), { recursive: true })
  fs.mkdirSync(path.join(root, 'proj'), { recursive: true })
}

/** Common fixture: repo history carries an old (v1) and current (v2) body
 *  for one hook, a second hook with only one commit, and nothing else —
 *  then `prdt init` runs against the copied CLI so `doctor` has a project.
 *  T-557: two git commits plus a python `prdt init` spawn, rebuilt by 13 test
 *  bodies for a history none of them mutates (what the scenarios below vary
 *  is MIRROR state, which lives outside this tree) — so it is built ONCE, in
 *  beforeAll, and each test gets its own copy via seedRepoHistory(). */
function buildRepoHistory(root: string) {
  const repo = path.join(root, 'repo')
  const hooks = path.join(repo, 'packages', 'core', 'scripts', 'hooks')
  const writeHook = (basename: string, content: string) =>
    fs.writeFileSync(path.join(hooks, basename), content)
  const commitRepo = (message: string) => {
    git(['add', '-A'], repo)
    git(['commit', '-q', '-m', message], repo)
  }
  writeHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v1\n')
  writeHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
  commitRepo('v1')
  writeHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
  commitRepo('v2')
  execFileSync('python3', [path.join(repo, 'packages', 'core', 'scripts', 'prdt'),
    'init', '--json', '--slug', 'proj', '--yes'], {
    cwd: path.join(root, 'proj'),
    env: { ...process.env, PRDT_HOME: path.join(root, 'prdt-home') },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
}

/** `prdt init` bakes the project's ABSOLUTE path into `.prdt/meta.git/config`
 *  (core.worktree, core.hooksPath) — the only absolute path anywhere in what
 *  init writes, checked file-by-file when this hoist landed. A copy of the
 *  template therefore still points at the template, at a directory afterAll
 *  deletes. Fixture hygiene, stated plainly: a tripwire run with this call
 *  commented out left all 15 tests green, so NO assertion here depends on it —
 *  `doctor`'s `hooks: mirror` lines never reach the meta repo. It stays because
 *  the alternative is handing the next scenario in this file a worktree pointer
 *  into a deleted temp dir; it is not evidence of anything. */
function retargetMetaGit(root: string) {
  const cfg = path.join(root, 'proj', '.prdt', 'meta.git', 'config')
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf-8')
    .split(fs.realpathSync(template)).join(fs.realpathSync(root)))
}

beforeAll(() => {
  if (!PYTHON3 || !GIT) return
  template = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-doctor-hook-drift-seed-')))
  scaffold(template)
  buildRepoHistory(template)
})

afterAll(() => {
  if (template) fs.rmSync(template, { recursive: true, force: true })
})

beforeEach(() => {
  sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-doctor-hook-drift-')))
  repoRoot = path.join(sandbox, 'repo')
  hooksRepoDir = path.join(repoRoot, 'packages', 'core', 'scripts', 'hooks')
  cliCopy = path.join(repoRoot, 'packages', 'core', 'scripts', 'prdt')
  machineHome = path.join(sandbox, 'prdt-home')
  projectDir = path.join(sandbox, 'proj')
})

afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

/** This test's own private copy of the once-built fixture above — same bytes
 *  every scenario used to rebuild, minus the rebuild. */
function seedRepoHistory() {
  fs.cpSync(template, sandbox, { recursive: true })
  retargetMetaGit(sandbox)
}

describe.skipIf(!PYTHON3 || !GIT)('prdt doctor — hook mirror↔repo drift (T-532)', () => {
  test('a fully synced mirror is silent (clean-pass baseline)', () => {
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    expect(doctor()).toEqual([])
  })

  test('positive control: a stale (BEHIND) mirror copy fires, and reports BEHIND', () => {
    seedRepoHistory()
    // mirror still serves the v1 body — a real past commit of this same file
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v1\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    const out = doctor().join('\n')
    expect(out).toContain('BEHIND repo')
    expect(out).toContain('prdt-hook-a.sh')
    expect(out).not.toContain('AHEAD')
  })

  test('a hand-edited mirror body matching no commit is reported AHEAD, not BEHIND', () => {
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho HAND-EDITED, never committed\n')
    const out = doctor().join('\n')
    expect(out).toContain('AHEAD OF / HAND-EDITED')
    expect(out).toContain('prdt-hook-b.sh')
    expect(out).not.toContain('BEHIND')
  })

  test('a hook added to the repo but never mirrored is reported (roster-as-a-set, not file-by-file)', () => {
    seedRepoHistory()
    // mirror carries hook-a only — hook-b exists in the repo, never mirrored at all
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    const out = doctor().join('\n')
    expect(out).toContain('BEHIND repo')
    expect(out).toContain('prdt-hook-b.sh')
  })

  test('a stale hook left in the mirror after the repo drops it is reported (roster-as-a-set, not file-by-file)', () => {
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    mirrorHook('prdt-removed-from-repo.sh', '#!/usr/bin/env bash\necho gone\n')
    const out = doctor().join('\n')
    expect(out).toContain('AHEAD OF / HAND-EDITED')
    expect(out).toContain('prdt-removed-from-repo.sh')
  })

  test('an untracked stray file in the repo tree (e.g. .DS_Store) is not reported as BEHIND (T-532 QA G2)', () => {
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    // Never committed — a Finder/editor artifact merely sitting in the
    // checkout, present only in the repo tree the same way a real hook
    // added-but-not-yet-mirrored would be. Roster membership must tell
    // these apart by name shape (_hook_roster_files' prdt-*.sh filter), or
    // this reports BEHIND with wording claiming "these committed changes" —
    // false, it was never committed — and the repair it would name (re-run
    // install.sh) can never clear it, since install.sh only ever copies the
    // manifest's own basenames.
    fs.writeFileSync(path.join(hooksRepoDir, '.DS_Store'), 'finder junk, never git add-ed')
    expect(doctor()).toEqual([])
  })

  test('a stray file in the mirror only (editor swap file, .DS_Store) is not reported as AHEAD (T-532 QA G2)', () => {
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    // Same finding, mirror side: real machines accumulate these on their own
    // (~/.prdt/hooks on the machine this ticket was measured on already
    // carries a Finder-recreated .DS_Store) — neither is a hand-edited hook.
    fs.writeFileSync(path.join(machineHome, 'hooks', '.prdt-hook-a.sh.swp'), 'vim swap junk')
    fs.writeFileSync(path.join(machineHome, 'hooks', '.DS_Store'), 'finder junk')
    expect(doctor()).toEqual([])
  })

  test('PRDT_DISCIPLINE set does NOT silence the hook check — settings.json hardcodes the mirror path regardless (T-532 QA G4, T-507 precedent does NOT hold here)', () => {
    seedRepoHistory()
    // Identical drift to the positive control above: PRDT_DISCIPLINE only
    // redirects discipline_root()'s own fallback choice, never where
    // ~/.claude/settings.json points its hook commands (install.sh §4
    // hardcodes $PRDT_HOME/hooks/<basename> at install time) — so a stale
    // mirrored hook keeps executing whether or not this var is set, and
    // inheriting T-507's silence here would hide exactly the drift this
    // check exists to catch.
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v1\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    const out = doctor({ PRDT_DISCIPLINE: path.join(sandbox, 'unused-discipline-dir') }).join('\n')
    expect(out).toContain('BEHIND repo')
    expect(out).toContain('prdt-hook-a.sh')
  })

  test('no install mirror on this machine (~/.prdt/hooks absent) → not doctor’s business', () => {
    seedRepoHistory()
    // never call mirrorHook() — machineHome/hooks stays absent. Reachability:
    // assert the precondition this early-out actually depends on, not just
    // the eventual silence (T-532 QA G1 pattern — a fixture that never
    // reaches the branch it means to test still passes on the wrong signal).
    expect(fs.existsSync(path.join(machineHome, 'hooks'))).toBe(false)
    expect(doctor()).toEqual([])
  })

  test('no source tree nearby (repo hooks dir absent) → silent', () => {
    // no seedRepoHistory(): hooksRepoDir stays empty, but more importantly
    // simulate "no repo nearby" by removing the repo checkout's hooks dir
    // and git history entirely, then run `prdt init` off the copied CLI.
    // scaffold() explicitly, because this is the one scenario that wants the
    // bare shell rather than a copy of the seeded fixture (T-557).
    scaffold(sandbox)
    fs.rmSync(hooksRepoDir, { recursive: true, force: true })
    execFileSync('python3', [cliCopy, 'init', '--json', '--slug', 'proj', '--yes'], {
      cwd: projectDir,
      env: { ...process.env, PRDT_HOME: machineHome },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    })
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho anything\n')
    // Reachability: the branch this test means to exercise is `_hooks_repo_path()`
    // returning None because the directory genuinely doesn't exist, reached only
    // once the mirror-dir early-out is passed — assert both preconditions
    // explicitly (T-532 QA G1 pattern), not just the eventual silence.
    expect(fs.existsSync(hooksRepoDir)).toBe(false)
    expect(fs.existsSync(path.join(machineHome, 'hooks'))).toBe(true)
    expect(doctor()).toEqual([])
  })

  test('mirror-equals-repo path collapse (PRDT_HOME pointed at the repo checkout itself) → silent', () => {
    seedRepoHistory()
    // PRDT_HOME must resolve so its "hooks" child IS hooksRepoDir for this to
    // reach the collapse branch at all. packages/core/scripts, not
    // packages/core: `_hooks_repo_path()` computes `parent.parent/scripts/hooks`
    // from the copied CLI at packages/core/scripts/prdt, i.e. `parent.parent`
    // is packages/core — so PRDT_HOME=packages/core makes PRDT_HOME/hooks
    // resolve to packages/core/hooks, a directory that does not exist, not
    // packages/core/scripts/hooks. That fixture took the mirror-absent
    // early-out instead of this one and duplicated the "no install" test
    // above — a tripwire placed in the collapse branch never fired, and
    // deleting the early return changed nothing, because the fixture never
    // got there (T-532 QA G1). PRDT_HOME=packages/core/scripts is the
    // corrected fixture: its "hooks" child IS hooksRepoDir.
    const collapsedHome = path.join(repoRoot, 'packages', 'core', 'scripts')
    // Reachability, asserted directly rather than inferred from the outcome:
    // prove the fixture produces the exact collapse this test means to
    // exercise, independent of what doctor() then does with it.
    expect(path.join(collapsedHome, 'hooks')).toBe(hooksRepoDir)
    // This branch is behaviourally unobservable from outside even once
    // reached: repo.resolve() === mirror.resolve() means every subsequent
    // "differing" check compares a file's bytes against its own bytes, so
    // the result is silence whether or not the early return exists — QA
    // confirmed this two ways (a tripwire inside the branch never fires;
    // deleting the early return changes nothing). The assertion below is
    // therefore honest only as a reachability proof, not as a proof the
    // early return itself does anything — see the two notes above.
    expect(doctor({ PRDT_HOME: collapsedHome })).toEqual([])
  })
})

/** Adds the rest of what a REAL `install.sh` run needs beyond the hooks/
 *  history `seedRepoHistory()` already seeds — a copy of install.sh itself,
 *  a manifest naming exactly the two synthetic hooks, and the handful of
 *  other files §1/§3 touch. None of this is git-committed (install.sh
 *  doesn't care), so it never perturbs the git-history fixtures BEHIND/AHEAD
 *  verdicts read. `root` is the synthetic repo's `packages/core`. */
function addInstallScaffolding(root: string) {
  const scriptsDir = path.join(root, 'scripts')
  fs.copyFileSync(path.join(CORE_ROOT, 'scripts', 'install.sh'), path.join(scriptsDir, 'install.sh'))
  fs.chmodSync(path.join(scriptsDir, 'install.sh'), 0o755)
  fs.writeFileSync(path.join(scriptsDir, 'hook-manifest.json'), JSON.stringify({
    basenames: ['prdt-hook-a.sh', 'prdt-hook-b.sh'],
    registrations: [{ event: 'SessionStart', hooks: ['prdt-hook-a.sh', 'prdt-hook-b.sh'] }],
  }))
  fs.writeFileSync(path.join(scriptsDir, 'statusline-prdt.sh'), '#!/usr/bin/env bash\necho ok\n')
  fs.copyFileSync(path.join(CORE_ROOT, 'scripts', 'prdt-messages.json'), path.join(scriptsDir, 'prdt-messages.json'))
  fs.mkdirSync(path.join(root, 'discipline'), { recursive: true })
  fs.writeFileSync(path.join(root, 'doctrine.md'), 'test doctrine\n')
  fs.mkdirSync(path.join(root, 'agents'), { recursive: true })
  fs.writeFileSync(path.join(root, 'agents', 'prdt-x.md'), 'test agent\n')
}

/** Runs the extracted repair line for REAL — never a hand-written equivalent
 *  — against the synthetic repo's own copied install.sh, with HOME/PRDT_HOME/
 *  CLAUDE_DIR all pointed at a scratch sandbox (never the real machine). The
 *  bare `install.sh` word doctor's own text prints resolves via PATH here,
 *  exactly as a developer's shell would resolve it once cd'd next to the
 *  script. */
function runPrintedRepair(cmd: string) {
  const scriptsDir = path.join(repoRoot, 'packages', 'core', 'scripts')
  const installHome = path.join(sandbox, 'install-home')
  const installClaude = path.join(sandbox, 'install-claude')
  fs.mkdirSync(installHome, { recursive: true })
  fs.mkdirSync(installClaude, { recursive: true })
  execFileSync('bash', ['-c', cmd], {
    cwd: scriptsDir,
    env: { ...process.env, HOME: installHome, PRDT_HOME: machineHome, CLAUDE_DIR: installClaude,
           PATH: `${scriptsDir}:${process.env.PATH}` },
    stdio: 'ignore', timeout: subprocessTimeout('cli'),
  })
}

describe.skipIf(!PYTHON3 || !GIT || !hasJq())('prdt doctor — hook mirror repair actually converges (T-532 QA H1/H2)', () => {
  test('BEHIND: the printed repair (re-run install.sh) actually clears it', () => {
    seedRepoHistory()
    addInstallScaffolding(path.join(repoRoot, 'packages', 'core'))
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v1\n') // stale — matches the v1 commit
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    const before = doctor()
    expect(before.length).toBe(1)
    expect(before[0]).toContain('BEHIND repo')
    const match = before[0].match(/`([^`]+)`\s*$/)
    expect(match).not.toBeNull()
    runPrintedRepair(match![1])
    expect(doctor()).toEqual([])
  })

  test('AHEAD hand-edited (still shipped by the repo): the printed repair actually clears it', () => {
    seedRepoHistory()
    addInstallScaffolding(path.join(repoRoot, 'packages', 'core'))
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho HAND-EDITED, never committed\n')
    const before = doctor()
    expect(before.length).toBe(1)
    expect(before[0]).toContain('AHEAD OF / HAND-EDITED')
    const match = before[0].match(/`([^`]+)`\s*$/)
    expect(match).not.toBeNull()
    runPrintedRepair(match![1])
    expect(doctor()).toEqual([])
    expect(fs.readFileSync(path.join(machineHome, 'hooks', 'prdt-hook-b.sh'), 'utf8'))
      .toBe('#!/usr/bin/env bash\necho b\n')
  })

  test('AHEAD orphan + hand-edited together: the printed compound repair (rm ... && install.sh) actually clears both', () => {
    seedRepoHistory()
    addInstallScaffolding(path.join(repoRoot, 'packages', 'core'))
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho HAND-EDITED, never committed\n')
    mirrorHook('prdt-removed-from-repo.sh', '#!/usr/bin/env bash\necho gone\n')
    const before = doctor()
    expect(before.length).toBe(1)
    expect(before[0]).toContain('AHEAD OF / HAND-EDITED')
    expect(before[0]).toContain('prdt-removed-from-repo.sh')
    const match = before[0].match(/`([^`]+)`\s*$/)
    expect(match).not.toBeNull()
    expect(match![1]).toContain('&&') // compound: rm the orphan, then install.sh for the hand-edit
    runPrintedRepair(match![1])
    expect(doctor()).toEqual([])
    expect(fs.existsSync(path.join(machineHome, 'hooks', 'prdt-removed-from-repo.sh'))).toBe(false)
  })
})

describe.skipIf(!PYTHON3 || !hasJq())('prdt doctor — hook mirror AHEAD orphan repair, real repo (T-532 QA H1)', () => {
  // No synthetic repo needed here: `only_mirror` is unconditionally "ahead"
  // regardless of git history, so this drives the REAL install.sh against
  // the real repo (`freshInstall()`, HOME/PRDT_HOME/CLAUDE_DIR sandboxed —
  // never the developer's real mirror) — the closest thing to QA's own
  // "fully sandboxed install" repro.
  test('a hook-shaped file with no counterpart anywhere in the repo: the printed rm actually clears it, install.sh alone never would', () => {
    const sb = freshInstall()
    const orphan = 'prdt-t532-orphan-never-shipped.sh'
    fs.writeFileSync(path.join(sb.prdtHome, 'hooks', orphan), '#!/usr/bin/env bash\necho orphan\n')
    const projDir = path.join(sb.root, 'proj')
    fs.mkdirSync(projDir, { recursive: true })
    execFileSync('python3', [REAL_PRDT_CLI, 'init', '--json', '--slug', 'proj', '--yes'], {
      cwd: projDir, env: sb.env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    })
    const doctorLines = () => execFileSync('python3', [REAL_PRDT_CLI, 'doctor'], {
      cwd: projDir, env: sb.env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    }).split('\n').filter((l) => l.includes('hooks: mirror'))

    const before = doctorLines()
    expect(before.length).toBe(1)
    expect(before[0]).toContain('AHEAD')
    expect(before[0]).toContain(orphan)
    expect(before[0]).not.toContain('BEHIND')

    const match = before[0].match(/`([^`]+)`\s*$/)
    expect(match).not.toBeNull()
    expect(match![1]).not.toContain('install.sh') // rm-only: install.sh's copy loop could never clear this alone
    execFileSync('bash', ['-c', match![1]], { cwd: sb.root, env: sb.env, stdio: 'ignore', timeout: subprocessTimeout('cli') })

    expect(doctorLines()).toEqual([])
    expect(fs.existsSync(path.join(sb.prdtHome, 'hooks', orphan))).toBe(false)
  })
})

/**
 * T-565 C4 — the junk filter landed on ONE of the three drift checks.
 *
 * T-532 QA G2 added `_hook_roster_files` so a Finder-recreated `.DS_Store` in
 * `~/.prdt/hooks` could not be reported as a hand-edited hook. Its own docstring
 * records why that matters: `install.sh` copies the manifest's basenames, never
 * "whatever's in the directory", so "re-run install.sh" is false advice for a
 * name that was never a hook — the warning cannot be cleared by doing what it
 * says. The user deletes the file or lives with the line.
 *
 * `discipline_mirror_drift_warnings` is the same check over `~/.prdt/discipline`
 * and it kept raw `_tree_files`. Same Finder, same `.DS_Store`, same permanent
 * warning — and this one reads "mirror AHEAD OF / HAND-EDITED … promote it into
 * the repo", i.e. it tells the reader to commit a macOS metadata blob.
 *
 * The two scenarios below are the SAME fixture differing only in the junk file,
 * so the silence in the first is attributable to the filter and nothing else.
 * The hooks scenario is re-asserted alongside it on purpose: the point of the
 * ticket is that these two must not drift apart again, and one filter shared
 * between them is only worth something if a test reads both.
 */
function disciplineDoctor(env: Record<string, string> = {}): string[] {
  const out = execFileSync('python3', [cliCopy, 'doctor'], {
    cwd: projectDir,
    env: { ...process.env, PRDT_HOME: machineHome, PRDT_DISCIPLINE: '', ...env },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
  return out.split('\n').filter((l) => l.includes('discipline: mirror'))
}

/** An identical discipline tree on both sides — repo checkout and mirror. */
function seedDisciplineInSync() {
  const repoDisc = path.join(repoRoot, 'packages', 'core', 'discipline')
  const mirrorDisc = path.join(machineHome, 'discipline')
  for (const base of [repoDisc, mirrorDisc]) {
    fs.mkdirSync(path.join(base, 'developer'), { recursive: true })
    fs.writeFileSync(path.join(base, 'contracts.md'), '# Contracts\n\n- one rule\n')
    fs.writeFileSync(path.join(base, 'developer', 'habit.md'), '# Developer habit\n')
  }
  return { repoDisc, mirrorDisc }
}

describe.skipIf(!PYTHON3 || !GIT)('prdt doctor — discipline drift ignores filesystem junk (T-565 C4)', () => {
  test('positive control: an in-sync discipline mirror is silent', () => {
    seedRepoHistory()
    seedDisciplineInSync()
    expect(disciplineDoctor()).toEqual([])
  })

  test('positive control: a REAL hand-edit still fires AHEAD — the check is alive', () => {
    seedRepoHistory()
    const { mirrorDisc } = seedDisciplineInSync()
    fs.writeFileSync(path.join(mirrorDisc, 'developer', 'habit.md'),
      '# Developer habit\n\n- edited only in the mirror\n')
    const out = disciplineDoctor().join('\n')
    expect(out).toContain('AHEAD OF / HAND-EDITED')
    expect(out).toContain('developer/habit.md')
  })

  test('a Finder-created .DS_Store in the mirror is NOT reported as a hand-edit', () => {
    seedRepoHistory()
    const { mirrorDisc } = seedDisciplineInSync()
    fs.writeFileSync(path.join(mirrorDisc, '.DS_Store'), '\x00\x01binary junk')
    expect(disciplineDoctor()).toEqual([])
  })

  test('nor is one nested a directory down, nor an editor swap/backup file', () => {
    seedRepoHistory()
    const { mirrorDisc } = seedDisciplineInSync()
    fs.writeFileSync(path.join(mirrorDisc, 'developer', '.DS_Store'), 'junk')
    fs.writeFileSync(path.join(mirrorDisc, 'developer', '.habit.md.swp'), 'vim swap')
    fs.writeFileSync(path.join(mirrorDisc, 'developer', 'habit.md~'), 'emacs backup')
    expect(disciplineDoctor()).toEqual([])
  })

  test('junk on the REPO side is ignored too — it is not a missing mirror file', () => {
    // Symmetrical by construction: reported as BEHIND ("committed changes bind
    // no persona until synced") it would send the reader to run install.sh for
    // a file no commit has.
    seedRepoHistory()
    const { repoDisc } = seedDisciplineInSync()
    fs.writeFileSync(path.join(repoDisc, '.DS_Store'), 'junk')
    expect(disciplineDoctor()).toEqual([])
  })

  test('the hooks check keeps ignoring the same junk — one filter, both trees', () => {
    // The pairing IS the assertion (T-565 C4 acceptance: share it or pin that
    // they share it). Two checks over two trees, one filter, read together in
    // one test so a future divergence fails here rather than in a bug report.
    seedRepoHistory()
    mirrorHook('prdt-hook-a.sh', '#!/usr/bin/env bash\necho v2\n')
    mirrorHook('prdt-hook-b.sh', '#!/usr/bin/env bash\necho b\n')
    fs.writeFileSync(path.join(machineHome, 'hooks', '.DS_Store'), 'junk')
    seedDisciplineInSync()
    fs.writeFileSync(path.join(machineHome, 'discipline', '.DS_Store'), 'junk')
    expect(doctor()).toEqual([])
    expect(disciplineDoctor()).toEqual([])
  })
})

/**
 * T-576 — all three `_xxx_repo_path()` helpers used to compute their
 * repo-checkout candidate ONLY from `Path(__file__).resolve().parent.parent`,
 * the running script's OWN sibling path. Correct for a dev box invoking the
 * repo's own `scripts/prdt` directly; wrong for an INSTALLED copy
 * (`~/.prdt/bin/prdt`, a file that lives nowhere near any checkout):
 * `parent.parent` there is `~/.prdt` itself, which has no `scripts/`
 * directory at all — `_prdt_script_repo_path()`/`_hooks_repo_path()` always
 * returned None, and `_discipline_repo_path()` returned `~/.prdt/discipline`,
 * i.e. THE MIRROR ITSELF (`~/.prdt` carries a top-level `discipline/` — the
 * mirror — the way it never carries a top-level `scripts/`), tripping the
 * caller's own "installed-copy coincidence" early-out. All three checks were
 * therefore permanently Skipped on every installed machine, from any cwd,
 * regardless of whether a real drift existed.
 *
 * `prdt_repo_from_env()` already existed (parses `PRDT_REPO` out of
 * `$PRDT_HOME/prdt.env`) but none of the three helpers consulted it. This
 * proves all three now do, running the CLI from a location that recreates
 * the installed shape (`installedHome/bin/prdt`, nowhere near the throwaway
 * repo) with a cwd that is not inside — nor a sibling of — that repo either.
 */
describe.skipIf(!PYTHON3 || !GIT)('prdt doctor — installed copy finds the repo via PRDT_REPO (T-576)', () => {
  let root: string
  let repo: string
  let installedHome: string
  let installedCli: string
  let otherProjectDir: string

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t576-')))
    repo = path.join(root, 'source-repo')
    const scriptsDir = path.join(repo, 'packages', 'core', 'scripts')
    fs.mkdirSync(path.join(scriptsDir, 'hooks'), { recursive: true })
    fs.mkdirSync(path.join(repo, 'packages', 'core', 'discipline', 'developer'), { recursive: true })
    copyPrdtCli(REAL_PRDT_CLI, path.join(scriptsDir, 'prdt'))
    fs.chmodSync(path.join(scriptsDir, 'prdt'), 0o755)
    fs.writeFileSync(path.join(scriptsDir, 'hooks', 'prdt-hook-a.sh'), '#!/usr/bin/env bash\necho v2\n')
    fs.writeFileSync(path.join(repo, 'packages', 'core', 'discipline', 'developer', 'habit.md'),
      '# habit\n\nrepo version\n')
    // T-731: `meta_bridge_staleness_warnings()` joined the same drift roster
    // this describe block exercises, walking the same `_repo_root_candidates()`
    // path as the three checks above — but it only accepts a candidate that
    // carries `src/bin/meta-cli.ts`. Without one, this fixture's PRDT_REPO
    // candidate (real for the other three) falls through to that check's own
    // "no source tree nearby" skip, which prints regardless of the other
    // three checks' verdicts and trips this suite's `not.toContain('no source
    // tree nearby')` — a case this ticket exists to close, not open a new one
    // for. A source file plus an already-current build artifact gives the
    // check a real comparand and a real (clean) verdict, exactly the
    // production shape this suite otherwise recreates.
    const metaCliSrcDir = path.join(repo, 'packages', 'core', 'src', 'bin')
    fs.mkdirSync(metaCliSrcDir, { recursive: true })
    fs.writeFileSync(path.join(metaCliSrcDir, 'meta-cli.ts'), '// meta-cli source (T-731 fixture)\n')
    const metaCliDistDir = path.join(repo, 'packages', 'core', 'dist', 'bin')
    fs.mkdirSync(metaCliDistDir, { recursive: true })
    fs.writeFileSync(path.join(metaCliDistDir, 'meta-cli.cjs'), '// built meta-cli bridge (T-731 fixture)\n')
    // Bridge must read as newer than the source it was "built" from, or the
    // check reports it STALE instead of clean — back-date the source so
    // ordinary filesystem mtime resolution can't make them tie.
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(path.join(metaCliSrcDir, 'meta-cli.ts'), past, past)
    execFileSync('git', ['init', '-q'], { cwd: repo })
    git(['add', '-A'], repo)
    git(['commit', '-q', '-m', 'seed'], repo)

    // The "installed" copy: physically elsewhere, nowhere near `repo` — the
    // shape that made self-reference collapse onto `~/.prdt` on a real
    // machine. A byte-appended comment (T-576 marker) is what makes it a
    // REAL drift against the repo's committed `scripts/prdt` — copying the
    // same bytes twice would make `prdt_script_drift_warnings` compare the
    // file against itself and find nothing to report.
    installedHome = path.join(root, 'installed-home')
    fs.mkdirSync(path.join(installedHome, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(installedHome, 'discipline', 'developer'), { recursive: true })
    fs.mkdirSync(path.join(installedHome, 'hooks'), { recursive: true })
    installedCli = path.join(installedHome, 'bin', 'prdt')
    copyPrdtCli(REAL_PRDT_CLI, installedCli)
    fs.appendFileSync(installedCli, '\n# T-576 test drift marker — never committed anywhere\n')
    fs.chmodSync(installedCli, 0o755)
    fs.writeFileSync(path.join(installedHome, 'prdt.env'),
      `PRDT_REPO=${path.join(repo, 'packages', 'core')}\n`)
    // Deliberately drifted mirrors — a real difference each check must catch.
    fs.writeFileSync(path.join(installedHome, 'hooks', 'prdt-hook-a.sh'), '#!/usr/bin/env bash\necho STALE\n')
    fs.writeFileSync(path.join(installedHome, 'discipline', 'developer', 'habit.md'),
      '# habit\n\nHAND-EDITED, never committed\n')

    // A cwd that is neither inside `repo` nor a sibling of it — a plain
    // unrelated project, the "any project on this machine" the ticket names.
    otherProjectDir = path.join(root, 'unrelated-project')
    fs.mkdirSync(otherProjectDir, { recursive: true })
    execFileSync('python3', [installedCli, 'init', '--json', '--slug', 'proj', '--yes'], {
      cwd: otherProjectDir,
      env: { ...process.env, PRDT_HOME: installedHome },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    })
  })

  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

  function installedDoctor(): string {
    return execFileSync('python3', [installedCli, 'doctor'], {
      cwd: otherProjectDir,
      env: { ...process.env, PRDT_HOME: installedHome },
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    })
  }

  test('all four drift checks compare for real (not Skipped) via PRDT_REPO, from a cwd outside the repo', () => {
    const out = installedDoctor()
    expect(out).toContain('hooks: mirror')
    expect(out).toContain('discipline: mirror')
    expect(out).toContain('discipline: prdt script mirror')
    // T-731's meta-cli bridge staleness check rides the same PRDT_REPO
    // candidate: it neither skipped (no "could not look" line naming it) nor
    // warned (the fixture's bridge is fresher than its source).
    expect(out).not.toContain('meta-cli bridge staleness')
    expect(out).not.toContain('meta-cli bridge MISSING')
    expect(out).not.toContain('meta-cli bridge STALE')
    // None of the four took the "no source tree nearby" / "installed-copy
    // coincidence" skip this ticket exists to eliminate.
    expect(out).not.toContain('no source tree nearby')
    expect(out).not.toContain('installed-copy coincidence')
  })

  test('a bad PRDT_REPO (points nowhere real) is a skip with a reason — never a silent pass, never false drift', () => {
    fs.writeFileSync(path.join(installedHome, 'prdt.env'),
      `PRDT_REPO=${path.join(root, 'does-not-exist')}\n`)
    const out = installedDoctor()
    expect(out).toContain('no source tree nearby')
    expect(out).not.toContain('discipline: mirror BEHIND')
    expect(out).not.toContain('discipline: mirror AHEAD')
    expect(out).not.toContain('discipline: prdt script mirror BEHIND')
    expect(out).not.toContain('discipline: prdt script mirror AHEAD')
    expect(out).not.toContain('hooks: mirror BEHIND')
    expect(out).not.toContain('hooks: mirror AHEAD')
  })
})
