/**
 * T-431: GUI in-app prdt bootstrap — a participant's Mac must reach a usable
 * project-create state from the packaged app alone (zero terminal, zero repo
 * credentials, north-star rehearsal R-40).
 *
 * This is the TS equivalent of packages/core/scripts/install.sh:
 *   §1 mirror discipline/doctrine/hooks/bin → ~/.prdt  (+ `prdt menus` regen)
 *   §1b package-default override lines (T-1736) → ~/.prdt/overrides/<persona>.md, through the
 *       same installed `prdt _override-defaults` install.sh §1d calls
 *   §2 ~/.prdt/prdt.env             (created only when absent — NEVER rewritten:
 *       repointing a repo install's PRDT_REPO at the app bundle would break
 *       `prdt update` on that machine)
 *   §3 agents → ~/.claude/agents
 *   §4/§6 settings.json hooks + statusline — NOT re-implemented here: reuses
 *       onboarding.ts installPrdtHooks, whose registration is derived from the
 *       same hook-manifest.json SoT install.sh reduces over (T-414 parity test)
 *   §5 ~/.local/bin/prdt symlink    (best-effort)
 *   §7 ~/.prdt/install-origin       (T-608: commit · tag · ahead · dirty · changed files, same file
 *       format as install.sh; a bundled payload outside git → `commit=none`. Unlike install.sh
 *       there is NO dirty-tree refusal: a packaged app has no working tree to be dirty, and a
 *       dev run from a checkout records dirty=true so `prdt doctor` warns, as for --allow-uncommitted)
 *
 * Why TS instead of spawning the bundled install.sh: install.sh hard-requires
 * `jq` (and python3), and a fresh participant Mac ships neither jq nor working
 * Xcode CLT — spawning it would fail exactly on the machines this exists for.
 * The settings.json merge is done natively; the only external dependency left
 * is python3 for `prdt menus` (and for the prdt CLI itself at project-create),
 * which is preflighted WITHOUT triggering Apple's CLT install dialog.
 *
 * Provenance policy (decideBootstrap) — checked IN THIS ORDER; the foreign-
 * install guard (marker absence) is decisive BEFORE mirror completeness is even
 * looked at, so an incomplete repo-managed mirror is never mistaken for ours:
 *   1. ~/.prdt/bin/prdt missing            → provision  (participant first launch —
 *        nothing to protect; there is no foreign install to hijack)
 *   2. no gui marker (any mirror state)    → skip       (repo-managed install —
 *       install.sh / `prdt update` own that machine, EVEN IF its mirror is
 *       incomplete, e.g. an older repo checkout predating a new hook file; the
 *       bundled payload must never touch a mirror it didn't plant the marker for)
 *   3. gui marker present, mirror incomplete → provision (repair OUR broken install)
 *   4. gui marker present, app version ≠     → provision (refresh after app update)
 *   5. gui marker present, app version =     → skip      (current)
 *
 * The marker (~/.prdt/gui-bootstrap.json) is written ONLY by this module, so a
 * repo-managed ~/.prdt is never reclassified as app-managed.
 */

import fs from 'fs'
import path from 'path'
import os from 'os'
import { execFileSync } from 'child_process'
import { appPackageRoot } from './app-root'
import { installPrdtHooks } from './ipc/onboarding'
import hookManifestJson from '../../core/scripts/hook-manifest.json'
import { stateWriteFileSync } from '../../core/src/fs/state-write'

const HOOK_BASENAMES: readonly string[] = (hookManifestJson as { basenames: string[] }).basenames

// ── Types ─────────────────────────────────────────────────────────────────────

export interface BootstrapPaths {
  /** Root of the bundled installer payload (packages/core shape). */
  payloadRoot: string
  homeDir: string
  appVersion: string
  /** Test-only injection — replaces the python3 preflight. */
  checkPython?: () => boolean
  /** Test-only injection — replaces the git preflight (CLT / non-stub git) for install-origin. */
  checkGit?: () => boolean
}

export type BootstrapDecision =
  | { action: 'provision'; reason: 'missing-bin' | 'incomplete-mirror' | 'gui-stale' }
  | { action: 'skip'; reason: 'current' | 'foreign-install' }

export interface BootstrapResult {
  ok: boolean
  /** true when a provision actually ran (false on skip and on preflight fail). */
  performed: boolean
  reason: string
  /** Machine-readable failure class for the renderer/IPC error surface. */
  code?: 'missing-python3' | 'payload-missing' | 'step-failed'
  error?: string
  /** Lines the provision printed for the user (today: `prdt _override-defaults` notes, T-1736). */
  notes?: string[]
}

// ── Path helpers ──────────────────────────────────────────────────────────────

export function guiMarkerPath(homeDir: string): string {
  return path.join(homeDir, '.prdt', 'gui-bootstrap.json')
}

/** The bundled payload root: packaged app → <Resources>/prdt-core (electron-
 *  builder extraResources, T-431); dev/non-packaged → the repo's packages/core
 *  (same relative hop onboarding.ts already uses for coreDir). */
export function resolveDefaultPaths(app: {
  isPackaged: boolean
  getAppPath: () => string
  getVersion: () => string
}): BootstrapPaths {
  // T-442 F2: the dev hop is relative to the PACKAGE ROOT, not to
  // `app.getAppPath()` — those differ whenever Electron is handed a main script
  // rather than a directory (`electron dist-electron/main.js`), which is how
  // every Playwright spec boots. The old form produced `<gui>/core`, so
  // provisioning silently no-op'd for the entire suite. See app-root.ts.
  const payloadRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'prdt-core')
    : path.join(appPackageRoot(app.getAppPath()), '..', 'core')
  return { payloadRoot, homeDir: os.homedir(), appVersion: app.getVersion() }
}

// ── python3 preflight (no CLT-dialog side effect) ─────────────────────────────

/**
 * True when a WORKING python3 is available. On macOS, `command -v python3`
 * always hits the /usr/bin/python3 CLT stub, and actually RUNNING the stub on a
 * CLT-less machine pops Apple's blocking install dialog — so instead:
 * CLT installed (`xcode-select -p` exit 0) counts, and any non-/usr/bin python3
 * (Homebrew, python.org, pyenv) counts. Non-darwin: plain PATH lookup.
 */
function pythonUsable(): boolean { return toolUsable('python3') }

/** Same no-dialog check for any CLT-stubbed tool (python3, git). */
function toolUsable(tool: string): boolean {
  if (process.platform === 'darwin') {
    try {
      execFileSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' })
      return true
    } catch { /* no CLT — check for a real (non-stub) python3 below */ }
    const fixed = [`/opt/homebrew/bin/${tool}`, `/usr/local/bin/${tool}`]
    const fromPath = (process.env.PATH ?? '')
      .split(':')
      .filter((d) => d && d !== '/usr/bin')
      .map((d) => path.join(d, tool))
    return [...fixed, ...fromPath].some((p) => {
      try { return fs.existsSync(p) } catch { return false }
    })
  }
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [tool], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// ── Decision ──────────────────────────────────────────────────────────────────

/** T-1585: every part the CLI body at `bodyDir/prdt_cli.py` declares in `CLI_PARTS` is a file in
 *  `bodyDir/prdt_cmd/` — the body execs each one at load, so an empty or partial parts dir is a broken CLI.
 *  Fails closed: a body that never names CLI_PARTS is pre-split (needs none); one that names it must hold
 *  exactly one top-level `CLI_PARTS = ("a", "b", …)` assignment of plain name literals (one line or
 *  several, no comment inside) — any other shape, a second assignment or an unreadable body is incomplete. */
export function cliPartsPresent(bodyDir: string): boolean {
  let src: string
  try { src = fs.readFileSync(path.join(bodyDir, 'prdt_cli.py'), 'utf-8') } catch { return false }
  if (!/\bCLI_PARTS\b/.test(src)) return true
  const assigns = src.split('\n').filter((l) => /^\s*CLI_PARTS\s*(?::[^=]*)?[-+*|]?=/.test(l))
  if (assigns.length !== 1) return false
  const lit = String.raw`(?:"[A-Za-z0-9_]+"|'[A-Za-z0-9_]+')`
  const m = new RegExp(String.raw`^CLI_PARTS = \(\s*((?:${lit}\s*,\s*)*(?:${lit}\s*,?\s*)?)\)[ \t]*$`, 'm').exec(src)
  if (!m) return false
  const names = [...m[1].matchAll(/["']([A-Za-z0-9_]+)["']/g)].map((x) => x[1])
  return names.every((n) => {
    try { return fs.statSync(path.join(bodyDir, 'prdt_cmd', `${n}.py`)).isFile() } catch { return false }
  })
}

function mirrorComplete(homeDir: string): boolean {
  const prdt = path.join(homeDir, '.prdt')
  const required = [
    path.join(prdt, 'bin', 'prdt'),
    path.join(prdt, 'bin', 'statusline-prdt.sh'),
    path.join(prdt, 'bin', 'prdt_safe_fs.py'),
    path.join(prdt, 'bin', 'prdt_lanes.py'),
    path.join(prdt, 'bin', 'prdt_cli.py'),
    path.join(prdt, 'bin', 'prdt_cmd'),  // T-1585: the CLI body's per-command parts
    path.join(prdt, 'doctrine.md'),
    path.join(prdt, 'discipline'),
    ...HOOK_BASENAMES.map((b) => path.join(prdt, 'hooks', b)),
  ]
  return required.every((p) => {
    try { return fs.existsSync(p) } catch { return false }
  }) && cliPartsPresent(path.join(prdt, 'bin'))
}

export function decideBootstrap(paths: BootstrapPaths): BootstrapDecision {
  const binPrdt = path.join(paths.homeDir, '.prdt', 'bin', 'prdt')
  if (!fs.existsSync(binPrdt)) return { action: 'provision', reason: 'missing-bin' }

  // QA V4b regression: the foreign-install guard MUST be decided before the
  // mirror-completeness check. A repo-managed ~/.prdt (install.sh/`prdt update`
  // own it) never carries our marker — an older repo install can legitimately be
  // missing a hook file (e.g. a hook added to hook-manifest.json after that repo
  // checkout), and that incompleteness is NOT ours to repair. Only a mirror WE
  // planted the marker for is ours to repair when incomplete.
  let marker: { app_version?: string } | null = null
  try {
    marker = JSON.parse(fs.readFileSync(guiMarkerPath(paths.homeDir), 'utf-8'))
  } catch { marker = null }
  if (!marker) return { action: 'skip', reason: 'foreign-install' }

  if (!mirrorComplete(paths.homeDir)) return { action: 'provision', reason: 'incomplete-mirror' }
  if (marker.app_version !== paths.appVersion) return { action: 'provision', reason: 'gui-stale' }
  return { action: 'skip', reason: 'current' }
}

// ── install-origin (install.sh §7 parity) ─────────────────────────────────────

function gitOut(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim()
  } catch { return null }
}

/** True when payloadRoot sits inside a git checkout (a `.git` dir or worktree file up the tree).
 *  The app bundle's payload has none — then git is never spawned. */
function insideGitCheckout(payloadRoot: string): boolean {
  let d = path.resolve(payloadRoot)
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return true
    const up = path.dirname(d)
    if (up === d) return false
    d = up
  }
}

/** The install-origin record text, field-for-field what install.sh §7 writes.
 *  git runs only for a checkout payload AND after the same CLT/non-stub check the python3
 *  preflight uses (/usr/bin/git on a CLT-less Mac pops Apple's install dialog, T-1810). */
export function installOriginText(payloadRoot: string, checkGit: () => boolean = () => toolUsable('git')): string {
  const lines: string[] = []
  const gitOk = insideGitCheckout(payloadRoot) && checkGit()
  const commit = gitOk && gitOut(payloadRoot, ['rev-parse', '--git-dir']) !== null ? gitOut(payloadRoot, ['rev-parse', 'HEAD']) : null
  if (commit) {
    const tag = gitOut(payloadRoot, ['describe', '--tags', '--abbrev=0']) ?? ''
    // T-1731: commits from that tag to HEAD (install.sh §7 `ahead=`), only when a tag exists
    const ahead = tag ? (gitOut(payloadRoot, ['rev-list', '--count', `${tag}..HEAD`]) ?? '') : ''
    const status = gitOut(payloadRoot, ['status', '--porcelain', '--untracked-files=normal', '--', '.']) ?? ''
    const changed = status ? status.split('\n').length : 0
    lines.push(`commit=${commit}`, `tag=${tag}`)
    if (ahead) lines.push(`ahead=${ahead}`)
    lines.push(`dirty=${changed > 0}`, `changed_files=${changed}`)
  } else {
    lines.push('commit=none')
  }
  lines.push(`installed_at=${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}`)
  return lines.join('\n') + '\n'
}

// ── Provision ─────────────────────────────────────────────────────────────────

function payloadValid(payloadRoot: string): boolean {
  return ['scripts/prdt', 'scripts/prdt-messages.json', 'scripts/statusline-prdt.sh', 'scripts/prdt_safe_fs.py', 'scripts/prdt_lanes.py', 'scripts/prdt_cli.py', 'scripts/prdt_cmd', 'doctrine.md', 'discipline']
    .every((rel) => {
      try { return fs.existsSync(path.join(payloadRoot, rel)) } catch { return false }
    }) && cliPartsPresent(path.join(payloadRoot, 'scripts'))
}

/** Unconditional provision — the install.sh-equivalent steps. Synchronous by
 *  design (a few hundred KB of copies + one short `prdt menus` run). */
export function runBootstrap(paths: BootstrapPaths): BootstrapResult {
  const { payloadRoot, homeDir, appVersion } = paths

  // Preflights — fail BEFORE touching disk so a broken state is never half-built.
  if (!payloadValid(payloadRoot)) {
    return {
      ok: false, performed: false, reason: 'payload-missing', code: 'payload-missing',
      error: `installer payload not found at ${payloadRoot}`,
    }
  }
  const pythonOk = paths.checkPython ? paths.checkPython() : pythonUsable()
  if (!pythonOk) {
    return {
      ok: false, performed: false, reason: 'missing-python3', code: 'missing-python3',
      error: 'python3 unavailable (macOS Command Line Tools not installed)',
    }
  }

  const prdtHome = path.join(homeDir, '.prdt')
  const claudeDir = path.join(homeDir, '.claude')
  try {
    // §1 mirror (1-way: payload → home; user files live in overrides/, never in the mirror)
    fs.mkdirSync(path.join(prdtHome, 'overrides'), { recursive: true })
    fs.mkdirSync(path.join(prdtHome, 'hooks'), { recursive: true })
    fs.mkdirSync(path.join(prdtHome, 'bin'), { recursive: true })
    fs.rmSync(path.join(prdtHome, 'discipline'), { recursive: true, force: true })
    fs.cpSync(path.join(payloadRoot, 'discipline'), path.join(prdtHome, 'discipline'), { recursive: true })
    fs.copyFileSync(path.join(payloadRoot, 'doctrine.md'), path.join(prdtHome, 'doctrine.md'))
    for (const b of HOOK_BASENAMES) {
      const dst = path.join(prdtHome, 'hooks', b)
      fs.copyFileSync(path.join(payloadRoot, 'scripts', 'hooks', b), dst)
      fs.chmodSync(dst, 0o755)
    }
    const binPrdt = path.join(prdtHome, 'bin', 'prdt')
    fs.copyFileSync(path.join(payloadRoot, 'scripts', 'prdt'), binPrdt)
    fs.chmodSync(binPrdt, 0o755)
    // T-750: the CLI's message catalog lives beside bin/prdt (install.sh parity)
    fs.copyFileSync(path.join(payloadRoot, 'scripts', 'prdt-messages.json'), path.join(prdtHome, 'bin', 'prdt-messages.json'))
    const statusline = path.join(prdtHome, 'bin', 'statusline-prdt.sh')
    fs.copyFileSync(path.join(payloadRoot, 'scripts', 'statusline-prdt.sh'), statusline)
    fs.chmodSync(statusline, 0o755)
    // T-906: the shared symlink-safe walk the statusline + hooks import; T-1147: the lane computation
    // `prdt` + the statusline import; T-1170: the CLI body bin/prdt (a launcher) loads (install.sh parity)
    for (const m of ['prdt_safe_fs.py', 'prdt_lanes.py', 'prdt_cli.py']) {
      fs.copyFileSync(path.join(payloadRoot, 'scripts', m), path.join(prdtHome, 'bin', m))
    }
    // T-1585: the per-command parts the CLI body executes (install.sh parity: *.py into bin/prdt_cmd/)
    fs.mkdirSync(path.join(prdtHome, 'bin', 'prdt_cmd'), { recursive: true })
    for (const f of fs.readdirSync(path.join(payloadRoot, 'scripts', 'prdt_cmd')).filter((n) => n.endsWith('.py'))) {
      fs.copyFileSync(path.join(payloadRoot, 'scripts', 'prdt_cmd', f), path.join(prdtHome, 'bin', 'prdt_cmd', f))
    }

    // T-1191: prdt:// URL scheme (install.sh §1a parity) — best-effort: a payload without it, a
    // non-macOS host or a failed build leaves the viewer's 경로 복사 working; never fails provision.
    // The script registers with LaunchServices only when prdtHome is the login user's own ~/.prdt.
    const schemeSh = path.join(payloadRoot, 'scripts', 'prdt-url-scheme.sh')
    const openPy = path.join(payloadRoot, 'scripts', 'prdt_open_url.py')
    if (process.platform === 'darwin' && fs.existsSync(schemeSh) && fs.existsSync(openPy)) {
      try {
        for (const [src, name] of [[openPy, 'prdt_open_url.py'], [schemeSh, 'prdt-url-scheme.sh']] as const) {
          const dst = path.join(prdtHome, 'bin', name)
          fs.copyFileSync(src, dst)
          fs.chmodSync(dst, 0o755)
        }
        execFileSync('bash', [path.join(prdtHome, 'bin', 'prdt-url-scheme.sh'), 'install'], {
          env: { ...process.env, PRDT_HOME: prdtHome },
          stdio: 'ignore',
          timeout: 60_000,
        })
      } catch { /* best-effort — see above */ }
    }

    // menus are derived — regenerate against the installed mirror (install.sh §1)
    execFileSync(binPrdt, ['menus'], {
      env: { ...process.env, PRDT_DISCIPLINE: path.join(prdtHome, 'discipline') },
      stdio: 'ignore',
      timeout: 30_000,
    })

    // §1b T-1736: package-default override lines (install.sh §1d parity — the SAME installed
    // `prdt _override-defaults`, so both writers produce identical override files and record).
    // Its stdout is the same notes install.sh prints (a skipped file included) → result.notes.
    const notes: string[] = []
    const overrideDefaults = path.join(payloadRoot, 'override-defaults')
    if (fs.existsSync(overrideDefaults)) {
      const out = execFileSync(binPrdt, ['_override-defaults', overrideDefaults], {
        env: { ...process.env, PRDT_HOME: prdtHome },
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf-8',
        timeout: 30_000,
        // piped stdout has no size cap, like the 'ignore' it replaced (the default 1 MiB cap would
        // turn a large output into ENOBUFS → step-failed)
        maxBuffer: Infinity,
      })
      notes.push(...out.split('\n').filter((l) => l.trim() !== ''))
    }

    // §2 prdt.env — created only when absent; an existing env is NEVER rewritten
    // (deliberate divergence from install.sh, which repoints PRDT_REPO: here an
    // existing env means a repo install being repaired — its PRDT_REPO must keep
    // pointing at the git clone or `prdt update` dies on that machine).
    const envFile = path.join(prdtHome, 'prdt.env')
    const envCreated = !fs.existsSync(envFile)
    if (envCreated) {
      const lines = [
        `PRDT_REPO=${payloadRoot}`,
        `created_at=${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}`,
        'PRDT_HOOKS_INSTALLED=true',
        'PRDT_STATUSLINE_INSTALLED=false',
        'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1',
      ]
      fs.writeFileSync(envFile, lines.join('\n') + '\n', { mode: 0o600 })
    }

    // §3 agents (copy — additive)
    const agentsSrc = path.join(payloadRoot, 'agents')
    const agentsDst = path.join(claudeDir, 'agents')
    fs.mkdirSync(agentsDst, { recursive: true })
    for (const f of fs.readdirSync(agentsSrc)) {
      if (/^prdt-.*\.md$/.test(f)) {
        fs.copyFileSync(path.join(agentsSrc, f), path.join(agentsDst, f))
      }
    }

    // §4/§6 settings.json hooks + statusline — the SAME derivation install.sh
    // reduces over (hook-manifest.json SoT; idempotent strip+re-add; existing
    // statusLine preserved). Runs AFTER the mirror copy so its completeness
    // check passes.
    const settingsPath = path.join(claudeDir, 'settings.json')
    installPrdtHooks(settingsPath, homeDir)

    // install.sh §6 parity: when OUR statusline ended up registered, flip the
    // env flag (string replace, exactly like install.sh's python snippet).
    try {
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
      if (String(settings?.statusLine?.command ?? '').includes('statusline-prdt.sh')) {
        const env = fs.readFileSync(envFile, 'utf-8')
        fs.writeFileSync(envFile, env.replace('PRDT_STATUSLINE_INSTALLED=false', 'PRDT_STATUSLINE_INSTALLED=true'))
      }
    } catch { /* flag update is best-effort */ }

    // §5 PATH symlink (best-effort — a GUI-only participant never needs it, but
    // it gives terminal parity with install.sh at zero cost)
    try {
      const localBin = path.join(homeDir, '.local', 'bin')
      fs.mkdirSync(localBin, { recursive: true })
      const link = path.join(localBin, 'prdt')
      try { fs.unlinkSync(link) } catch { /* absent */ }
      fs.symlinkSync(binPrdt, link)
    } catch { /* non-fatal, mirrors install.sh's `|| true` posture */ }

    // §7 install-origin — written last among the mirror steps, atomically (temp in the same dir + rename)
    // T-908: through the sanctioned link-refusing writer (tmp + rename by default), rooted at $PRDT_HOME
    stateWriteFileSync(prdtHome, 'install-origin', installOriginText(payloadRoot, paths.checkGit), { mode: 0o644 })

    // marker — records this ~/.prdt as app-managed so app updates refresh it
    fs.writeFileSync(guiMarkerPath(homeDir), JSON.stringify({
      app_version: appVersion,
      payload_root: payloadRoot,
      bootstrapped_at: new Date().toISOString(),
    }, null, 2) + '\n')

    return { ok: true, performed: true, reason: 'provisioned', ...(notes.length ? { notes } : {}) }
  } catch (e: any) {
    return {
      ok: false, performed: true, reason: 'step-failed', code: 'step-failed',
      error: e?.message ?? String(e),
    }
  }
}

/** Decide + (maybe) run. The single entry point main.ts / project.ts call. */
export function ensurePrdtProvisioned(paths: BootstrapPaths): BootstrapResult {
  const decision = decideBootstrap(paths)
  if (decision.action === 'skip') {
    return { ok: true, performed: false, reason: decision.reason }
  }
  const res = runBootstrap(paths)
  return res.ok ? { ...res, reason: decision.reason } : res
}
