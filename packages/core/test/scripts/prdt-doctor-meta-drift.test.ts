/**
 * prdt-doctor-meta-drift.test.ts — T-428 meta silent-drift surfacing,
 * black-box over the REAL `prdt` CLI (mirrors prdt-init-meta-split.test.ts /
 * prdt-trust-accept.test.ts).
 *
 * Root cause (T-427): meta state going wrong (backup remote 100-commit lag,
 * docs/design.md silently uncaptured for 56 lines) had ZERO surface anywhere
 * — `prdt doctor` is the one signal point in prdt's design, so these three
 * classes must show up there, warning-only, never a gate.
 *
 * Acceptance (docs/tickets/v1.6/T-428.md):
 *  1. backup-remote lag (unpushed count + last-push age) — no remote is
 *     surfaced too, one line, not silence.
 *  2. a meta-shaped file outside the effective allowlist with an uncommitted
 *     change — the docs/design.md failure class, generalized.
 *  3. the CLI's default allowlist lints against core's DEFAULT_META_ALLOWLIST
 *     (meta-git.ts) — the same T-427-audited fixed-path set, parity-checked.
 *  3b. (T-513) the CLI's default EXCLUDE list lints against core's
 *     DEFAULT_META_EXCLUDE the same way — item 3's allowlist-only coverage is
 *     exactly how `.return-flags.json` landed on one side only, unwarned.
 */

import path from 'path'
import { copyPrdtCli, prdtSource } from '../helpers/copy-prdt'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { networkAlias } from '../helpers/network-remote'
import { tmpDir } from '../helpers/tmp-dir'
import { prdtCall, doctorLines } from '../helpers/prdt-call'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

let projectDir: string
let binDir: string

/** T-668: doctor's own "resident machine resources" check (T-592) shells out
 * to the REAL `uptime` — on THIS machine, whenever host load happens to sit
 * at/above LOAD_AVG_WARN (10.0), it prints a `⚠ machine: docker-stack …`
 * line that this file never asked for and has no fixture for. That line
 * breaks the literal `doctor: clean` assertion below and, because it embeds
 * the LIVE load number, breaks any before/after warning-set comparison too.
 * `resident_resource_lines()` gates itself on load BEFORE it ever looks at
 * docker/lume state, so faking only `uptime` (fixed, low) is sufficient to
 * silence the whole check deterministically — same fixture technique as
 * `prdt-doctor-resident-resources.test.ts`'s FAKE_LOAD, applied here just to
 * keep this file's actual subject (meta drift) machine-independent. */
function fakeUptimeBinDir(): string {
  const dir = tmpDir('prdt-meta-drift-bin-')
  fs.writeFileSync(path.join(dir, 'uptime'),
    '#!/bin/sh\necho "12:00  up 1 day, 2 users, load averages: 1.00 1.00 1.00"\n')
  fs.chmodSync(path.join(dir, 'uptime'), 0o755)
  return dir
}

function runPrdt(cli: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('python3', [cli, ...args], {
    cwd: projectDir,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PRDT_LANG: 'en', PATH: `${binDir}:${process.env.PATH}`, ...env },
    timeout: subprocessTimeout('cli'),
  })
}

function runInit(): any {
  // T-1104: a fixture about legacy behavior starts As-Is (docs/prd before init), so init keeps the legacy shape.
  fs.mkdirSync(`${projectDir}/docs/prd`, { recursive: true })
  return JSON.parse(runPrdt(PRDT_CLI, ['init', '--json', '--slug', 'proj', '--yes']))
}

// PRDT_META_BACKUP=0 by default: doctor's own live tick (maybe_meta_backup)
// runs detached on every `prdt` invocation and would otherwise race a
// hand-written prdt-backup-state.json fixture — same technique as
// meta-backup-trigger.test.ts. Only doctor's LATCH-reading path is under
// test here, never the tick itself.
function wholeDoctor(cli = PRDT_CLI, env: Record<string, string> = { PRDT_META_BACKUP: '0' }): string {
  // doctor never fails the process (non-blocking) — but reindex/db work could
  // theoretically throw, so surface stderr on unexpected non-zero exit.
  try {
    return runPrdt(cli, ['doctor'], env)
  } catch (e: any) {
    throw new Error(`prdt doctor failed: ${e.stderr || e.message}`)
  }
}

/** The four meta checks `prdt doctor` runs (backup lag · drift · allowlist parity · exclude parity), each by its
 *  own function in roster order, printed the way doctor prints them (T-1636). Whole-command runs stay where a test
 *  reads the verdict tail or the roster wiring. */
function doctor(cli = PRDT_CLI, env: Record<string, string> = { PRDT_META_BACKUP: '0' }): string {
  return doctorLines(prdtCall(projectDir, [
    'meta_backup_lag_warnings(root)',
    'meta_drift_warnings(root)',
    '[w for w in [meta_allowlist_parity_warning()] if w]',
    '[w for w in [meta_exclude_parity_warning()] if w]',
  ], { PATH: `${binDir}:${process.env.PATH}`, ...env }, cli)).join('\n')
}

function metaGitArgs(): string[] {
  return ['--git-dir', path.join(projectDir, '.prdt', 'meta.git'), '--work-tree', projectDir]
}

function metaGit(args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', [...metaGitArgs(), ...args], {
    cwd: projectDir,
    encoding: 'utf-8',
    env: { ...process.env, PRDT_LANG: 'en', ...env },
  }).trim()
}

beforeEach(() => {
  projectDir = path.join(tmpDir('prdt-doctor-meta-'), 'proj')
  fs.mkdirSync(projectDir, { recursive: true })
  binDir = fakeUptimeBinDir()
})

afterEach(() => {
  fs.rmSync(path.dirname(projectDir), { recursive: true, force: true })
  fs.rmSync(binDir, { recursive: true, force: true })
})

describe.skipIf(!PYTHON3)('prdt doctor — meta backup lag (T-428 item 1)', () => {
  test('no backup remote configured → one-line notice, not silence', () => {
    runInit()
    const out = wholeDoctor()   // whole run: the lag check is registered in the roster and reaches the output
    expect(out).toContain('no backup remote configured')
    expect(out).toMatch(/prdt meta remote add/)
  })

  test('remote configured but never pushed', () => {
    runInit()
    const bare = tmpDir('prdt-doctor-bare-')
    execFileSync('git', ['init', '--bare', '-q', bare])
    metaGit(['remote', 'add', 'backup', networkAlias(bare)])
    const out = doctor()
    expect(out).toContain("backup remote 'backup' never pushed")
    fs.rmSync(bare, { recursive: true, force: true })
  })

  test('healthy: pushed, low unpushed count, fresh → silent', () => {
    runInit()
    const bare = tmpDir('prdt-doctor-bare-')
    execFileSync('git', ['init', '--bare', '-q', bare])
    metaGit(['remote', 'add', 'backup', networkAlias(bare)])
    metaGit(['push', 'backup', 'main'])
    const out = wholeDoctor()   // whole run: reads the verdict tail (`doctor: clean`, no-evidence=)
    expect(out).not.toContain('meta:')
    // "silent" here has always meant "no meta: line", and that is what this
    // asserts. T-564 made the promotion check state what it MEASURED, so this
    // fixture (no local PR evidence anywhere) carries that statement — but
    // T-560 moved WHERE it is said: no-evidence is the third state of the
    // discipline↔execution verdict line, not a standing ⚠ nobody can act on.
    // So the fixture is back to zero warnings, and the measurement is still
    // reported — now where a reader looks for a judgment.
    expect(out).not.toMatch(/^⚠.*promotion path/m)
    expect(out).toMatch(/\bno-evidence=[1-9]/)
    expect(out).toContain('doctor: clean')
    fs.rmSync(bare, { recursive: true, force: true })
  })

  test('unpushed COMMIT COUNT past threshold warns (even same-day)', () => {
    runInit()
    const bare = tmpDir('prdt-doctor-bare-')
    execFileSync('git', ['init', '--bare', '-q', bare])
    metaGit(['remote', 'add', 'backup', networkAlias(bare)])
    metaGit(['push', 'backup', 'main'])
    // empty commits — no file churn needed to exceed the count threshold, keeps
    // this test fast under full-suite parallel load (avoids the timeout).
    for (let i = 0; i < 55; i++) {
      metaGit(['commit', '-q', '--allow-empty', '-m', `note ${i}`])
    }
    const out = doctor()
    expect(out).toMatch(/backup remote 'backup' lag — \d+ unpushed commit/)
    expect(out).toMatch(/55 unpushed commit/)
    fs.rmSync(bare, { recursive: true, force: true })
  }, 20000)

  test('stale last-push AGE past threshold warns even with zero new commits', () => {
    runInit()
    const bare = tmpDir('prdt-doctor-bare-')
    execFileSync('git', ['init', '--bare', '-q', bare])
    metaGit(['remote', 'add', 'backup', networkAlias(bare)])
    const old = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
    metaGit(['commit', '--amend', '--no-edit', '--date', old], { GIT_COMMITTER_DATE: old })
    metaGit(['push', 'backup', 'main'])
    // zero unpushed commits (just pushed) — only the backdated push age should trigger.
    expect(metaGit(['rev-list', '--count', 'refs/remotes/backup/main..HEAD'])).toBe('0')
    const out = doctor()
    expect(out).toMatch(/backup remote 'backup' lag — 0 unpushed commit\(s\), last push ~(2[89]|3[01])d ago/)
    fs.rmSync(bare, { recursive: true, force: true })
  })

  // T-699 (last piece): the As-is bug (user report, different machine,
  // 2026-09-26) — meta.backup_remote defaults to 'backup', a meta repo whose
  // only remote is 'origin' fails every automatic push with `reason:
  // remote-missing`, and the old FAILED-line hint always suggested `prdt meta
  // push backup` — a push that cannot ever succeed until the config or the
  // remote changes. The fixture below reproduces the latch directly (same
  // technique as meta-backup-trigger.test.ts) rather than racing the live
  // detached tick, and drives the real `prdt doctor` over it.
  test('T-699: remote-missing FAILED latch (only remote is origin, meta.backup_remote unset) names both fixes, never the push', () => {
    runInit()
    const bare = tmpDir('prdt-doctor-bare-')
    execFileSync('git', ['init', '--bare', '-q', bare])
    metaGit(['remote', 'add', 'origin', networkAlias(bare)])
    fs.writeFileSync(path.join(projectDir, '.prdt', 'meta.git', 'prdt-backup-state.json'), JSON.stringify({
      remote: 'backup', last_attempt_at: '2026-09-26T06:14:00.000Z', last_ok: false,
      last_error: "meta.backup_remote 'backup' names no remote of the meta repo (have: origin)",
    }))
    const out = doctor()
    expect(out).toMatch(/meta: automatic backup push FAILED at 2026-09-26T06:14Z .*names no remote of the meta repo \(have: origin\)/)
    // fix 1: repoint .prdt/config.json meta.backup_remote at an existing remote
    expect(out).toContain('meta.backup_remote 를 위에 나열된 원격 중 하나로 바꾸거나')
    // fix 2: add the remote the config already names
    expect(out).toContain('prdt meta remote add backup <url>')
    // never the push that is guaranteed to fail again
    expect(out).not.toContain('prdt meta push backup')
    fs.rmSync(bare, { recursive: true, force: true })
  })
})

describe.skipIf(!PYTHON3)('prdt doctor — meta allowlist drift (T-428 item 2)', () => {
  test('a new docs/*.md file outside the allowlist, uncommitted, is flagged', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', 'scratch-note.md'), 'hello\n')
    const out = doctor()
    expect(out).toContain('docs/scratch-note.md')
    expect(out).toMatch(/outside the effective meta allowlist/)
  })

  test('a modified file INSIDE the allowlist is normal pending work, not drift', () => {
    runInit()
    fs.appendFileSync(path.join(projectDir, 'docs', 'wiki', 'log.md'), '- normal edit\n')
    const out = doctor()
    expect(out).not.toMatch(/outside the effective meta allowlist/)
  })

  test('adding the file to config.json meta.allowlist silences the warning (the actual fix path)', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', 'scratch-note.md'), 'hello\n')
    expect(doctor()).toContain('docs/scratch-note.md')

    const cfgPath = path.join(projectDir, '.prdt', 'config.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
    cfg.meta.allowlist.push('docs/scratch-note.md')
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))

    const out = doctor()
    expect(out).not.toContain('docs/scratch-note.md')
  })

  // T-428 QA fail: `git status --porcelain` C-quotes non-ASCII/space paths
  // (leading `"` + octal escapes for non-ASCII, or just `"..."` for a bare
  // space) — covered() was prefix-matching that quoted string against the
  // allowlist's plain unquoted entries, so an allowlisted file with such a
  // name still warned (silent-noise discipline violated), AND a genuinely
  // outside file could never be silenced via the advertised config.json fix
  // (quoted path added there would never equal the quoted git status path
  // either, since quoting isn't stable input a human would type).
  test('non-ASCII filename INSIDE the allowlist (docs/wiki) stays silent', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', 'wiki', '회고노트.md'), 'hello\n')
    const out = doctor()
    expect(out).not.toMatch(/outside the effective meta allowlist/)
  })

  test('space-containing filename INSIDE the allowlist (docs/wiki) stays silent', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', 'wiki', 'my note.md'), 'hello\n')
    const out = doctor()
    expect(out).not.toMatch(/outside the effective meta allowlist/)
  })

  test('non-ASCII filename OUTSIDE the allowlist warns with the UNQUOTED path, and adding it to config.json silences it', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', '회고노트.md'), 'hello\n')
    const out = doctor()
    expect(out).toContain('docs/회고노트.md')
    expect(out).not.toMatch(/\\355\\232\\214/) // no octal-escaped C-quoting leaked into the message
    expect(out).toMatch(/outside the effective meta allowlist/)

    const cfgPath = path.join(projectDir, '.prdt', 'config.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
    cfg.meta.allowlist.push('docs/회고노트.md')
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))

    const silenced = doctor()
    expect(silenced).not.toContain('docs/회고노트.md')
  })

  test('space-containing filename OUTSIDE the allowlist warns with the UNQUOTED path, and adding it to config.json silences it', () => {
    runInit()
    fs.writeFileSync(path.join(projectDir, 'docs', 'my note.md'), 'hello\n')
    const out = doctor()
    expect(out).toContain('docs/my note.md')
    expect(out).not.toContain('"docs/my note.md"') // no quote-wrapping leaked into the message
    expect(out).toMatch(/outside the effective meta allowlist/)

    const cfgPath = path.join(projectDir, '.prdt', 'config.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
    cfg.meta.allowlist.push('docs/my note.md')
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))

    const silenced = doctor()
    expect(silenced).not.toContain('docs/my note.md')
  })
})

describe.skipIf(!PYTHON3)('prdt doctor — allowlist fixed-path parity vs core (T-428 item 3)', () => {
  /** The python CLI's OWN default, parsed out of the real script rather than
   * hand-copied here. T-476 tripped the hand-copied version: adding
   * docs/features to both real defaults (they stayed in parity) still failed
   * the "matching fixture" test below, because the fixture was a stale THIRD
   * copy of the list this suite exists to keep at two. */
  const PY_DEFAULT: string[] = (() => {
    const m = /META_ALLOWLIST_DEFAULT\s*=\s*\[([^\]]*)\]/.exec(prdtSource(PRDT_CLI))
    if (!m) throw new Error('META_ALLOWLIST_DEFAULT not found in the prdt CLI')
    const entries = m[1].split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    if (entries.length < 5) throw new Error(`parsed a suspiciously short default: ${entries.join()}`)
    return entries
  })()

  /** A throwaway copy of the CLI script + a fixture TS sibling at the SAME
   * relative path (`../src/git-workflow/meta-git.ts`) the real repo has — lets
   * us flip the TS-side default without ever touching the real repo file. */
  function cliWithTsAllowlist(entries: string[]): string {
    const tmp = tmpDir('prdt-cli-copy-')
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    const cli = path.join(tmp, 'scripts', 'prdt')
    copyPrdtCli(PRDT_CLI, cli)
    fs.chmodSync(cli, 0o755)
    fs.mkdirSync(path.join(tmp, 'src', 'git-workflow'), { recursive: true })
    const body = entries.map((e) => `  '${e}',`).join('\n')
    fs.writeFileSync(
      path.join(tmp, 'src', 'git-workflow', 'meta-git.ts'),
      `export const DEFAULT_META_ALLOWLIST: string[] = [\n${body}\n]\n`,
    )
    return cli
  }

  test('real repo: python default and core meta-git.ts default are in parity (no warning)', () => {
    runInit()
    const out = doctor()
    expect(out).not.toMatch(/allowlist default drift/)
  })

  test('matching TS fixture → no parity warning', () => {
    runInit()
    const cli = cliWithTsAllowlist(PY_DEFAULT)
    const out = doctor(cli)
    expect(out).not.toMatch(/allowlist default drift/)
  })

  test('TS fixture missing an entry the python default carries → parity warning names it', () => {
    runInit()
    const cli = cliWithTsAllowlist(PY_DEFAULT.filter((e) => e !== 'docs/design.md'))
    const out = doctor(cli)
    expect(out).toMatch(/allowlist default drift vs core meta-git\.ts/)
    expect(out).toContain('docs/design.md')
  })

  test('installed mirror (no TS sibling at all) skips the check silently — never raises', () => {
    runInit()
    const tmp = tmpDir('prdt-cli-noTS-')
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    const cli = path.join(tmp, 'scripts', 'prdt')
    copyPrdtCli(PRDT_CLI, cli)
    fs.chmodSync(cli, 0o755)
    const out = doctor(cli)
    expect(out).not.toMatch(/allowlist default drift/)
  })
})

/**
 * T-513: item 3's allowlist parity had no EXCLUDE-list twin — nothing compared
 * META_EXCLUDE_DEFAULT (python) against DEFAULT_META_EXCLUDE (meta-git.ts),
 * which is exactly how `.return-flags.json` landed in the TS list (T-490
 * slice 3) but not here, silently. Mirrors the allowlist parity suite above,
 * fixture-for-fixture, plus coverage for the two reviewed, named divergences
 * (`worktrees/`, `meta.git/`) that must NOT be flagged as drift.
 */
describe.skipIf(!PYTHON3)('prdt doctor — exclude-list fixed-path parity vs core (T-513)', () => {
  const PY_EXCLUDE: string[] = (() => {
    const m = /META_EXCLUDE_DEFAULT\s*=\s*\[([^\]]*)\]/.exec(prdtSource(PRDT_CLI))
    if (!m) throw new Error('META_EXCLUDE_DEFAULT not found in the prdt CLI')
    const entries = m[1].split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    if (entries.length < 5) throw new Error(`parsed a suspiciously short default: ${entries.join()}`)
    return entries
  })()

  /** Same throwaway-copy trick as cliWithTsAllowlist above, but for the
   * exclude list, so the real repo file is never touched. */
  function cliWithTsExclude(entries: string[]): string {
    const tmp = tmpDir('prdt-cli-copy-excl-')
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    const cli = path.join(tmp, 'scripts', 'prdt')
    copyPrdtCli(PRDT_CLI, cli)
    fs.chmodSync(cli, 0o755)
    fs.mkdirSync(path.join(tmp, 'src', 'git-workflow'), { recursive: true })
    const body = entries.map((e) => `  '${e}',`).join('\n')
    fs.writeFileSync(
      path.join(tmp, 'src', 'git-workflow', 'meta-git.ts'),
      `export const DEFAULT_META_EXCLUDE: string[] = [\n${body}\n]\n`,
    )
    return cli
  }

  test('real repo: python exclude default and core meta-git.ts default are in parity (no warning)', () => {
    runInit()
    const out = doctor()
    expect(out).not.toMatch(/exclude default drift/)
  })

  test('matching TS fixture → no parity warning', () => {
    runInit()
    const cli = cliWithTsExclude(PY_EXCLUDE)
    const out = doctor(cli)
    expect(out).not.toMatch(/exclude default drift/)
  })

  // Positive control (T-513 acceptance): proves the check actually fires
  // before any "clean run" above is trusted as meaningful.
  test('TS fixture missing an entry the python default carries → parity warning names it', () => {
    runInit()
    const cli = cliWithTsExclude(PY_EXCLUDE.filter((e) => e !== '.return-flags.json'))
    const out = doctor(cli)
    expect(out).toMatch(/exclude default drift vs core meta-git\.ts/)
    expect(out).toContain('.return-flags.json')
  })

  test('a TS-only entry not in the python default is named on the ts-only side', () => {
    runInit()
    const cli = cliWithTsExclude([...PY_EXCLUDE, '.some-new-artifact.json'])
    const out = doctor(cli)
    expect(out).toMatch(/exclude default drift vs core meta-git\.ts/)
    expect(out).toContain('.some-new-artifact.json')
  })

  // The two reviewed, permanent divergences (META_EXCLUDE_KNOWN_DIVERGENCE in
  // the CLI) must be named as intended rather than flagged — a TS default that
  // only differs from python by exactly these two entries is exactly today's
  // real state and must stay silent.
  test('the known divergences (worktrees/ python-only) do not trigger a warning on their own', () => {
    runInit()
    const cli = cliWithTsExclude(PY_EXCLUDE.filter((e) => e !== 'worktrees/'))
    const out = doctor(cli)
    expect(out).not.toMatch(/exclude default drift/)
  })

  test('installed mirror (no TS sibling at all) skips the check silently — never raises', () => {
    runInit()
    const tmp = tmpDir('prdt-cli-noTS-excl-')
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    const cli = path.join(tmp, 'scripts', 'prdt')
    copyPrdtCli(PRDT_CLI, cli)
    fs.chmodSync(cli, 0o755)
    const out = doctor(cli)
    expect(out).not.toMatch(/exclude default drift/)
  })
})

/**
 * T-476: docs/features/ was outside every allowlist when the dir was created,
 * so meta autosave never committed it. The doctor side of that story matters
 * because the designer report claimed doctor stayed silent — it does NOT: item
 * 2's drift check reads the EFFECTIVE allowlist, so before the fix it would
 * have flagged the dir, and after the fix it must go quiet. Both directions are
 * asserted here so neither the fix nor the detector can regress unnoticed.
 */
describe.skipIf(!PYTHON3)('prdt doctor — docs/features is allowlisted (T-476)', () => {
  test('a fresh init writes docs/features into config.json meta.allowlist', () => {
    runInit()
    const cfg = JSON.parse(fs.readFileSync(path.join(projectDir, '.prdt', 'config.json'), 'utf-8'))
    expect(cfg.meta.allowlist).toContain('docs/features')
  })

  test('an uncommitted docs/features/<feature>.md spec is NOT flagged as drift', () => {
    runInit()
    fs.mkdirSync(path.join(projectDir, 'docs', 'features'), { recursive: true })
    fs.writeFileSync(path.join(projectDir, 'docs', 'features', 'meta-split.md'), '# meta-split\n')
    // A spec file is promoted BY a ticket carrying that value verbatim (T-547):
    // a file no ticket names is an orphan the feature-seam check reports on its
    // own (T-548), which is a different finding than meta drift. Complete the
    // fixture so the assertion below still isolates the drift check.
    fs.mkdirSync(path.join(projectDir, 'docs', 'tickets', 'v1.6'), { recursive: true })
    fs.writeFileSync(path.join(projectDir, 'docs', 'tickets', 'v1.6', 'T-428.md'),
      '---\nid: T-428\nslug: meta-split\ntype: impl\nstatus: done\nassignee: developer\n' +
      'feature: meta-split\ncreated: 2026-01-01\n---\n\nbody\n')
    const out = doctor()
    expect(out).not.toContain('docs/features/meta-split.md')
    expect(out).not.toMatch(/outside the effective meta allowlist/)
  })

  test('a project whose config.json predates docs/features stays silent too (self-heal)', () => {
    runInit()
    const cfgPath = path.join(projectDir, '.prdt', 'config.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
    cfg.meta.allowlist = cfg.meta.allowlist.filter((e: string) => e !== 'docs/features')
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))

    fs.mkdirSync(path.join(projectDir, 'docs', 'features'), { recursive: true })
    fs.writeFileSync(path.join(projectDir, 'docs', 'features', 'meta-split.md'), '# meta-split\n')
    const out = doctor()
    expect(out).not.toMatch(/outside the effective meta allowlist/)
  })

  // Positive control: the silence above is coverage, not a dead detector.
  test('a sibling docs dir that is NOT allowlisted still warns', () => {
    runInit()
    fs.mkdirSync(path.join(projectDir, 'docs', 'featurez'), { recursive: true })
    fs.writeFileSync(path.join(projectDir, 'docs', 'featurez', 'meta-split.md'), '# nope\n')
    const out = doctor()
    expect(out).toContain('docs/featurez/meta-split.md')
    expect(out).toMatch(/outside the effective meta allowlist/)
  })
})
