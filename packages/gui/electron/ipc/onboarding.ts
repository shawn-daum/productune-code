import { app, ipcMain, BrowserWindow } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFile, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { promisify } from 'util'
import { setUiLanguage, setAudienceMode, setUserLangIfUnset, getUserLang, atomicWriteFileSync, stateWriteFileSync } from '@productune/core'
import type { UiLanguage, AudienceMode } from '@productune/core'
import { withLoginShellPath, resetLoginShellPathCache } from '../surface-runner'
import { installClaudeCli, resolveClaudeCli } from '../claude-installer'
import type { InstallResult } from '../claude-installer'
import { prewarmPlaywrightMcp } from '../prewarm'
import type { PrewarmState } from '../prewarm'
import { onboardingPath as projectOnboardingPath, detectProjectKind } from '../project-paths'
import type { ProjectKind } from '../project-paths'
// T-414: the prdt hook roster (basenames + event/matcher/order) is no longer
// hand-written here — it's imported from the SAME JSON manifest install.sh §4
// derives its jq registration from (packages/core/scripts/hook-manifest.json).
// This is a static ES module import (resolveJsonModule), so Vite/esbuild inline
// its contents into dist-electron/main.js at BUILD time — no runtime fs read of
// packages/core/ happens, which matters because T-311 dropped the `../core`
// extraResource from the packaged app (nothing under Resources/core is read at
// runtime anymore). A relative cross-package import mirrors the established
// pattern in onboarding.rosterParity.test.ts (which reads install.sh the same
// relative-path way, from the same directory).
import hookManifestJson from '../../../core/scripts/hook-manifest.json'

const execFileAsync = promisify(execFile)

// ── Types ─────────────────────────────────────────────────────────────────────

interface OnboardingCompleteOpts {
  engine: 'claude'
  uiLanguage?: UiLanguage
  /** T-326: per-user PO conversational register, chosen at onboarding. */
  audienceMode?: AudienceMode
  /** T-1281: the chat language code (ko, en …) — stored as `~/.prdt/user-lang`. */
  chatLanguage?: string
}

interface OnboardingRecord {
  status: 'pending' | 'done'
  source: 'gui-create' | 'install-at' | 'legacy-fallback'
  updated_at: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// T-PATCH-199: hidden-spawn browser-OAuth login (osascript→Terminal removed).
// `claude auth login` is spawned with piped stdio (no TTY, no terminal window).
// The spawned CLI opens the system browser itself; we parse its stdout to
// (a) surface the OAuth URL as a "reopen browser" button, and (b) detect the
// "paste code" fallback prompt. The child lives for the whole browser handshake,
// so the IPC handler must NOT await it — it returns once the child is spawned,
// and progress is streamed via webContents.send.

/** The single in-flight login child process. Kept at module scope so
 *  submitLoginCode / cancelLogin can reach it across IPC calls. */
let loginChild: ChildProcess | null = null

/** Strip OSC-8 hyperlink escapes (`\x1b]8;;<url>\x07<text>\x1b]8;;\x07`) and any
 *  other ANSI/OSC control sequences so a clean `https://…` URL can be extracted. */
function stripAnsi(s: string): string {
  return s
    // OSC sequences terminated by BEL (\x07) or ST (\x1b\\)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // CSI sequences (colors, cursor moves, etc.)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

/** Extract the first https URL from a (de-escaped) chunk, if any. */
function extractUrl(clean: string): string | null {
  const m = clean.match(/https?:\/\/[^\s'"<>]+/)
  return m ? m[0] : null
}

/** Heuristic: does this output ask the user to paste a code? Generic so it
 *  matches claude's "Paste code here if prompted >" variants. */
function isPasteCodePrompt(clean: string): boolean {
  return /paste\s+(the\s+)?code|enter\s+(the\s+)?code|authorization\s+code|verification\s+code/i.test(clean)
}

/** Broadcast an onboarding login event to all renderer windows. */
function emitLogin(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/** Build a child env whose PATH includes the user's login-shell PATH, so a
 *  globally-installed `claude` (Homebrew, npm-global, `~/.local/bin`)
 *  resolves even when the app was launched from Finder. A packaged-app launch
 *  inherits launchd's minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), so a bare
 *  `claude` spawn would exit ENOENT and the browser would never open — same
 *  failure surface-runner already fixes for build/run spawns (T-PATCH-186).
 *  Earlier entries win; deduped. */
function loginShellEnv(): NodeJS.ProcessEnv {
  return withLoginShellPath(process.env)
}

/** T-439: bounded wait for the auth URL. Both the URL and the paste-code
 *  detection are stdout string-matching — when the CLI's output format drifts
 *  and neither is ever recognized, the renderer used to spin forever. If
 *  nothing recognizable arrives within this window, the child is killed and a
 *  login-exit with error 'auth-url-timeout' is emitted so the renderer can
 *  offer a retry instead of an indefinite spinner. */
export const LOGIN_URL_WAIT_MS = 30_000

/** Test-only injection points for startHiddenLogin (fake CLI + captured emit). */
export interface HiddenLoginOpts {
  cmd?: string
  args?: string[]
  urlWaitMs?: number
  emit?: (channel: string, payload: unknown) => void
}

/** Spawn a hidden login process (`claude auth login`) and wire its stdout/stderr
 *  to the renderer via webContents.send. Returns immediately; does NOT block on
 *  the browser OAuth handshake. Exported for the loginTimeout test. */
export function startHiddenLogin(engine: 'claude', opts: HiddenLoginOpts = {}): { ok: boolean; error?: string } {
  const emit = opts.emit ?? emitLogin
  // Kill any prior in-flight login before starting a new one.
  if (loginChild && loginChild.exitCode === null) {
    try { loginChild.kill() } catch { /* ok */ }
  }
  loginChild = null

  const cmd = opts.cmd ?? 'claude'
  const args = opts.args ?? ['auth', 'login']

  let child: ChildProcess
  try {
    child = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // T-PATCH-199 fix: augment PATH with the login-shell PATH so the globally
      // installed CLI resolves under a Finder/packaged-app launch (launchd's
      // minimal PATH otherwise → ENOENT, browser never opens). See loginShellEnv.
      env: loginShellEnv(),
    })
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'spawn failed' }
  }

  loginChild = child
  let urlSent = false
  let exitEmitted = false

  // T-439: arm the bounded URL wait. Disarmed on ANY recognized progress (URL
  // or paste-code prompt) and on exit. On fire: kill + single timeout exit —
  // the kill's own 'exit' event must not double-emit (exitEmitted guard).
  const urlTimer = setTimeout(() => {
    if (exitEmitted || child.exitCode !== null) return
    exitEmitted = true
    try { child.kill() } catch { /* ok */ }
    emit('onboarding:login-exit', { engine, code: null, error: 'auth-url-timeout' })
    if (loginChild === child) loginChild = null
  }, opts.urlWaitMs ?? LOGIN_URL_WAIT_MS)

  const handleChunk = (raw: Buffer) => {
    const clean = stripAnsi(raw.toString('utf-8'))
    if (!urlSent) {
      const url = extractUrl(clean)
      if (url) {
        urlSent = true
        clearTimeout(urlTimer)
        emit('onboarding:login-url', { engine, url })
      }
    }
    if (isPasteCodePrompt(clean)) {
      clearTimeout(urlTimer)
      emit('onboarding:login-needs-code', { engine })
    }
  }

  child.stdout?.on('data', handleChunk)
  // Some claude builds write the prompt/URL to stderr.
  child.stderr?.on('data', handleChunk)

  child.on('error', (err) => {
    clearTimeout(urlTimer)
    if (!exitEmitted) {
      exitEmitted = true
      emit('onboarding:login-exit', { engine, code: null, error: err?.message })
    }
    if (loginChild === child) loginChild = null
  })

  child.on('exit', (code) => {
    clearTimeout(urlTimer)
    if (!exitEmitted) {
      exitEmitted = true
      emit('onboarding:login-exit', { engine, code })
    }
    if (loginChild === child) loginChild = null
  })

  return { ok: true }
}

// T-440: the Playwright-MCP prewarm moved to ../prewarm.ts. The old inline
// version spawned a bare `npx` with the inherited launchd PATH and resolved
// void on EVERY outcome — on a participant Mac with no JS toolchain it failed
// instantly and silently (T-439 unresolved). The new one runs under the
// toolchain-augmented login-shell PATH and reports ready|failed|timeout,
// which onboarding:complete forwards to the renderer.

export function writeOnboardingPending(projectDir: string, source: OnboardingRecord['source']): void {
  const onboardingPath = projectOnboardingPath(projectDir)
  const record: OnboardingRecord = {
    status: 'pending',
    source,
    updated_at: new Date().toISOString(),
  }
  // Symlink-safe under the project root; an existing file keeps its mode (T-848 S4).
  stateWriteFileSync(projectDir, onboardingPath, JSON.stringify(record, null, 2))
}

// ── Claude hooks install (prdt-only; legacy downgraded to read-only, T-311) ────
//
// T-311: GUI legacy dual-mode was downgraded to read-only. The legacy hook set
// (T-PATCH-246's 18 pdt-* enforcement hooks + statusline-productune) is no longer
// installed from the GUI — installClaudeHooks now installs ONLY the prdt hook set
// (T-289 adapter A6; the full roster, derived from hook-manifest.json rather than
// written down here — a literal count in this header went stale the moment
// T-490 added the 11th hook) for prdt-kind projects, and is a NO-OP for legacy/undefined
// projects. Legacy projects keep working for file/ticket/po-state VIEWING; only
// the machine-provisioning wiring is cut. prdt install stays the single
// go-forward path: install.sh (mirror + agents + hooks) plus the T-305
// on-demand banner. `homeDir` is injectable (defaults to os.homedir()) so tests
// can exercise the prdt branch against a throwaway fixture HOME instead of the
// developer's real ~/.claude / ~/.prdt.

/** One {event, matcher?, hooks[]} entry of the hook-manifest.json `registrations`
 *  array — see that file's `$comment` for the full contract. `hooks` are
 *  basenames; `matcher` is absent for matcher-less events (UserPromptSubmit). */
interface HookRegistration {
  event: string
  matcher?: string
  /** T-1639: the handler permission-rule filter (`Bash(*)`), copied onto every handler of the entry. */
  if?: string
  hooks: readonly string[]
}

interface HookManifest {
  basenames: readonly string[]
  /** T-1156: hooks removed from the roster: stripped from settings.json, never registered. */
  retired?: readonly string[]
  registrations: readonly HookRegistration[]
}

const HOOK_MANIFEST = hookManifestJson as unknown as HookManifest

/**
 * The prdt discipline hook basenames install.sh §4 registers, imported from
 * the SAME hook-manifest.json (T-414) install.sh's jq --slurpfile reduces over —
 * this is no longer a hand-synced literal. The parity test in
 * onboarding.rosterParity.test.ts actually RUNS install.sh and installPrdtHooks
 * against the same fixture home and diffs the resulting settings.json.hooks, so
 * an event/matcher/order drift between the two derivations fails loudly even
 * though both now read the identical manifest. audience-inject (T-326) and
 * overrides-inject (T-358) were the two missing from the pre-T-413 GUI list;
 * their omission left a GUI-only user (the north-star persona) without the
 * register object (audience included, since T-586) or machine overrides ever
 * reaching their PO.
 */
export const PRDT_HOOK_BASENAMES = HOOK_MANIFEST.basenames

function readSettings(settingsPath: string): any {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  let settings: any = {}
  if (fs.existsSync(settingsPath)) {
    try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) || {} } catch { settings = {} }
    if (typeof settings !== 'object' || settings === null) settings = {}
  }
  return settings
}

/**
 * C5 (T-316): atomic settings.json write — tmp + rename-swap, matching
 * mcp.ts writeClaudeSettings. Claude Code reads ~/.claude/settings.json on
 * startup and on a watch-based reread; a plain writeFileSync leaves a
 * partial-write window that a concurrent read can catch mid-flush. rename(2) is
 * atomic on the same POSIX filesystem, so there is no torn-read window.
 */
function writeSettingsAtomic(settingsPath: string, settings: any): void {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  atomicWriteFileSync(settingsPath, JSON.stringify(settings, null, 2))
}

/** Same rule as install.sh §4 `cmdBasename`: strip one wrapping quote, take the last
 *  path segment — identity is EXACT basename membership, never a substring match. */
function hookCmdBasename(c: unknown): string {
  if (typeof c !== 'string') return ''
  let t = c
  if (t.startsWith('"')) t = t.slice(1)
  if (t.endsWith('"')) t = t.slice(0, -1)
  return t.split('/').pop() ?? ''
}

/**
 * prdt branch (T-289): install exactly the 9 discipline hooks + statusline-prdt.sh,
 * producing the SAME settings.json registration install.sh §4/§6 writes —
 * same `~/.prdt` mirror paths, same matchers, same quoted-command form — so GUI
 * and CLI installs can never diverge or double-register: either one re-run strips
 * its own entries (basename match ⊇ the CLI's path-prefix strip) and re-adds
 * identical values. Coexists with legacy pdt-* entries — only prdt-basename hooks
 * are stripped/replaced.
 *
 * T-413/T-445: the four small inject hooks (audience, plan-tier, machine
 * overrides, project overrides) ride the SAME matcher as the discipline hook on
 * SessionStart(startup|resume|clear), SessionStart(compact) AND
 * SubagentStart(^prdt-), each as its OWN command entry (never merged into another
 * hook's additionalContext string), in precedence order — machine overrides
 * second-to-last, project overrides LAST for `canonical < machine < project`;
 * matching install.sh §4 (T-326/T-358/T-445). The order is intent, not
 * enforcement: T-445 measured co-registered hooks rendering in COMPLETION order,
 * so each override payload states its own precedence in text. The strip is
 * per-hook (not per-entry), so a re-install/repair over a complete CLI install
 * preserves the full set instead of wiping audience/overrides.
 *
 * Commands point at the `~/.prdt/hooks/` MIRROR, not the bundled coreDir: the prdt
 * hook scripts are mirrored home by install.sh (§1 cp block, the SoT for this
 * shape) and the legacy GUI bundle does not carry them.
 * If the mirror is absent (prdt never installed on this machine), registration is
 * SKIPPED with a warn instead of writing hook entries that point at nonexistent
 * scripts — a prdt project can't spawn its PO without `~/.prdt/prdt.env` anyway
 * (po-runner canSpawnClaude), so install.sh runs first either way.
 */
export function installPrdtHooks(settingsPath: string, homeDir: string): void {
  const prdtHomeRaw = path.join(homeDir, '.prdt')
  const hooksDirRaw = path.join(prdtHomeRaw, 'hooks')
  // T-1156: a retired hook's mirror copy goes even when the roster mirror is incomplete
  // (install.sh §1 removes it unconditionally); never touches anything else.
  for (const b of HOOK_MANIFEST.retired ?? []) fs.rmSync(path.join(hooksDirRaw, b), { force: true })
  const missing = PRDT_HOOK_BASENAMES.filter(b => !fs.existsSync(path.join(hooksDirRaw, b)))
  if (missing.length > 0) {
    console.warn(`[onboarding] prdt hook mirror incomplete (${missing.join(', ')} not in ${hooksDirRaw}) — run install.sh first; skipping hook registration`)
    return
  }
  // T-670: install.sh resolves PRDT_HOME to its physical path (resolve_path,
  // python3 os.path.realpath) before building any hook command it registers —
  // a symlinked path component (macOS /var -> /private/var; a symlinked
  // ~/.prdt; T-450's firmlink note) must not make this run's registered
  // command strings differ textually from install.sh's for the identical
  // physical mirror. The mirror's existence was just confirmed above, so
  // resolving here is safe (T-645 already made the strip/dedup predicate
  // basename-only on both sides, so this resolution is for cross-installer
  // TEXTUAL parity, not for idempotency — that no longer depends on path
  // spelling on either side).
  const prdtHome = fs.realpathSync(prdtHomeRaw)
  const hooksDir = path.join(prdtHome, 'hooks')

  const settings = readSettings(settingsPath)

  // Quoted (mirrors install.sh's jq concat) so the registered command
  // resolves as ONE shell arg even if the home path ever contains spaces.
  const h = (name: string) => `"${path.join(hooksDir, name)}"`
  const statusline = `"${path.join(prdtHome, 'bin', 'statusline-prdt.sh')}"`
  const cmd = (c: string) => ({ type: 'command', command: c })

  const oursSet = new Set<string>([...PRDT_HOOK_BASENAMES, ...(HOOK_MANIFEST.retired ?? [])])
  const isPrdtHook = (c: unknown): boolean => oursSet.has(hookCmdBasename(c))
  // Per-hook strip (mirrors install.sh §4's `strip`): drop only the prdt hook
  // COMMANDS from each entry, then drop any entry left empty — never the whole
  // entry on a single-hook match. A per-entry strip would (a) wipe audience +
  // overrides when re-run over a complete install (they share session-start's
  // entry) and (b) collateral-drop a user hook co-located in a prdt entry.
  const stripPrdt = (arr: any): any[] =>
    (Array.isArray(arr) ? arr : [])
      .map((entry: any) => ({
        ...entry,
        hooks: (Array.isArray(entry?.hooks) ? entry.hooks : []).filter((hk: any) => !isPrdtHook(hk?.command)),
      }))
      .filter((entry: any) => Array.isArray(entry.hooks) && entry.hooks.length > 0)

  // T-414: the per-event entry list below used to be 5 hand-written assignments
  // (one per event) that had to be kept byte-for-byte in sync with install.sh
  // §4's jq block by hand — the exact drift class T-413 caught. Both now reduce
  // over the SAME hook-manifest.json `registrations` array, in order, so an
  // event/matcher/hook-order change only has to be made once.
  const H = (settings.hooks && typeof settings.hooks === 'object') ? settings.hooks : {}
  const events = [...new Set(HOOK_MANIFEST.registrations.map((r) => r.event))]
  for (const ev of events) {
    const entries = HOOK_MANIFEST.registrations
      .filter((r) => r.event === ev)
      .map((r) => ({
        ...(r.matcher !== undefined ? { matcher: r.matcher } : {}),
        hooks: r.hooks.map((b) => ({ ...cmd(h(b)), ...(r.if !== undefined ? { if: r.if } : {}) })),
      }))
    H[ev] = [...stripPrdt(H[ev]), ...entries]
  }

  settings.hooks = H
  // T-414: preserve an existing statusLine instead of unconditionally clobbering
  // it (T-413 QA finding). install.sh §6 is the same "auto" default: it only
  // registers the prdt statusline when NOTHING is currently set, and never
  // stomps a pre-existing one (ours or a custom one) without --statusline. The
  // GUI call sites (onboarding wizard, T-305 on-demand banner) have no
  // equivalent --statusline force flag, so they only ever get the "auto" half of
  // install.sh's behavior — a user who set a custom statusLine, then later opens
  // a prdt project in the GUI, no longer has it silently replaced.
  if (!settings.statusLine) {
    settings.statusLine = { type: 'command', command: statusline }
  }
  writeSettingsAtomic(settingsPath, settings)  // C5 (T-316): tmp+rename, no torn-read window
}

/**
 * Install claude hooks for the current onboarding path. `projectDir`, when given,
 * decides the branch via A1's detectProjectKind (never re-implemented ad hoc
 * here): 'prdt' → installPrdtHooks. Any other kind — legacy `.productune`, or an
 * omitted `projectDir` — is a NO-OP: T-311 downgraded legacy dual-mode to
 * read-only, so the GUI no longer installs the legacy enforcement hooks. `homeDir`
 * is test-only.
 */
export function installClaudeHooks(projectDir?: string, homeDir: string = os.homedir()): void {
  const kind: ProjectKind = projectDir ? detectProjectKind(projectDir) : 'productune'
  if (kind !== 'prdt') return
  const settingsPath = path.join(homeDir, '.claude', 'settings.json')
  installPrdtHooks(settingsPath, homeDir)
}

// ── prdt hook install status / on-demand install (T-305) ──────────────────────
//
// A6 (T-289) built installClaudeHooks's prdt branch but nothing ever called it
// for a real project open — the global onboarding wizard (onboarding:complete)
// runs before a project is picked, so it always takes the legacy branch. T-305
// gives the renderer a way to (a) read whether THIS machine already has the
// prdt hooks registered, distinguishing "not installed" from "can't be
// installed yet" (mirror missing → install.sh never ran here), and
// (b) trigger the same installPrdtHooks the CLI installer uses, scoped to a
// projectDir the user has explicitly opened. No settings.json write happens
// without an explicit renderer call — never on project open by itself.

/** Every prdt hook basename is registered as a command somewhere in `settings.hooks`. */
function hasPrdtHooksRegistered(settingsPath: string): boolean {
  if (!fs.existsSync(settingsPath)) return false
  let settings: any
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  } catch {
    return false
  }
  const commands: string[] = []
  for (const entries of Object.values((settings?.hooks ?? {}) as Record<string, any>)) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
        if (typeof hook?.command === 'string') commands.push(hook.command)
      }
    }
  }
  return PRDT_HOOK_BASENAMES.every((b) => commands.some((c) => hookCmdBasename(c) === b))
}

export interface PrdtHooksStatus {
  /** All 7 prdt hooks present under ~/.prdt/hooks — install.sh has run on this machine. */
  mirrorPresent: boolean
  /** settings.json already carries all 7 prdt hook commands (the COMPLETE set —
   *  can't read true while audience/overrides are silently absent, T-413). */
  installed: boolean
}

/** Read-only: never writes. `homeDir` is test-only (defaults to os.homedir()). */
export function checkPrdtHooksStatus(homeDir: string = os.homedir()): PrdtHooksStatus {
  const hooksDir = path.join(homeDir, '.prdt', 'hooks')
  const mirrorPresent = PRDT_HOOK_BASENAMES.every((b) => fs.existsSync(path.join(hooksDir, b)))
  const settingsPath = path.join(homeDir, '.claude', 'settings.json')
  return { mirrorPresent, installed: mirrorPresent && hasPrdtHooksRegistered(settingsPath) }
}

/**
 * Install the prdt hooks for `projectDir` (must be a prdt-kind project — callers
 * check `checkPrdtHooksStatus().mirrorPresent` first; a missing mirror silently
 * no-ops here too, via installPrdtHooks's own warn-skip; a legacy projectDir is a
 * no-op via installClaudeHooks's read-only downgrade). `homeDir` is test-only.
 */
export function installPrdtHooksForProject(
  projectDir: string,
  homeDir: string = os.homedir(),
): { ok: boolean; installed: boolean } {
  installClaudeHooks(projectDir, homeDir)
  return { ok: true, installed: checkPrdtHooksStatus(homeDir).installed }
}

/**
 * Seed the user-global onboarding marker: `~/.productune/productune.env`. This is
 * the ONLY machine-level artifact the GUI onboarding wizard writes now — App.tsx's
 * checkEnv() gates the wizard on this file's presence.
 *
 * T-311: legacy dual-mode was downgraded to read-only. The wizard no longer
 * symlinks pdt-* / prdt-* agents into ~/.claude/agents, copies po-instructions.md
 * into ~/.productune, or installs the 18 legacy enforcement hooks — prdt
 * provisioning is install.sh's job (agents + hooks + mirror), plus the T-305
 * banner for per-project hook opt-in. `homeDir` is test-only (defaults to
 * os.homedir()). The productune.env body is byte-identical to the pre-T-311 seed
 * so the legacy po-runner env gate (canSpawnClaude → productune.env presence) is
 * unaffected.
 */
export function provisionUserGlobals(coreDir: string, homeDir: string = os.homedir()): void {
  const productuneDir = path.join(homeDir, '.productune')
  fs.mkdirSync(productuneDir, { recursive: true })

  const envPath = path.join(productuneDir, 'productune.env')
  let envContent = `MY_PO_ENGINE=claude\n`
  envContent += `PRODUCTUNE_REPO=${coreDir}\n`
  envContent += `created_at=${new Date().toISOString()}\n`
  fs.writeFileSync(envPath, envContent, { mode: 0o600 })
}

// ── Register ──────────────────────────────────────────────────────────────────

export function register(): void {
  ipcMain.handle('onboarding:checkClaude', async () => {
    // T-PATCH-199: detection must resolve the CLI under the login-shell PATH
    // (a Finder/packaged-app launch only inherits launchd's minimal PATH).
    //
    // T-439 QA BLOCKER: the login-shell PATH is NOT ENOUGH. The official native
    // installer we run from step 3 writes `~/.local/bin/claude` and no shell
    // integration whatsoever, and a fresh Mac has no `~/.local/bin` on PATH —
    // so `which claude` kept answering "no" for an install this very app had
    // just performed and code-signature-verified, and the participant was
    // trapped re-clicking Install forever. resolveClaudeCli therefore falls
    // back to confirming the native launcher by ABSOLUTE PATH, which cannot go
    // stale with the shell environment. The resolved absolute path is then what
    // we exec for `auth status`, so the auth probe cannot disagree with the
    // install verdict either.
    const env = loginShellEnv()
    const cli = await resolveClaudeCli()
    if (!cli) return { installed: false, authed: false }

    // Fast path: credentials file
    const credPath = path.join(os.homedir(), '.claude', 'credentials.json')
    if (fs.existsSync(credPath)) return { installed: true, authed: true }

    // Slow path: ask CLI (5 s timeout)
    try {
      const out = await execFileAsync(cli, ['auth', 'status'], { timeout: 5000, env }) as any
      const stdout: string = typeof out === 'string' ? out : (out?.stdout ?? '')
      const data = JSON.parse(stdout)
      return { installed: true, authed: data?.loggedIn === true }
    } catch {
      return { installed: true, authed: false }
    }
  })

  // T-PATCH-199: hidden-spawn browser-OAuth login. Returns once the child is
  // spawned (non-blocking); progress streams via onboarding:login-* events.
  // T-439: spawn the ABSOLUTE path resolveClaudeCli found. A bare `claude`
  // would ENOENT on a fresh Mac whose profile never exported ~/.local/bin, so
  // the browser never opened and the row sat in "installed, not logged in".
  ipcMain.handle('onboarding:claudeLogin', async () => {
    const cli = await resolveClaudeCli()
    return startHiddenLogin('claude', cli ? { cmd: cli } : {})
  })

  // T-439: in-app engine CLI install via the official native installer
  // (claude-installer.ts — no node/npm prerequisite, zero terminal). Progress
  // phases stream as onboarding:install-progress; the handler resolves with
  // the final InstallResult. A second invoke while one is running joins the
  // in-flight install instead of starting another.
  let installInFlight: Promise<InstallResult> | null = null
  ipcMain.handle('onboarding:installClaude', async (): Promise<InstallResult> => {
    if (installInFlight) return installInFlight
    installInFlight = installClaudeCli({
      onProgress: (phase) => emitLogin('onboarding:install-progress', { phase }),
    })
    try {
      return await installInFlight
    } finally {
      installInFlight = null
      // T-439 (QA fail row 2): loginShellPath() is memoized for the whole app
      // run and was already warmed on entry to step 3 — i.e. with the
      // PRE-install PATH. Drop it so the very next detection re-asks the shell
      // instead of replaying a snapshot taken before the install existed.
      // Detection does not DEPEND on this (resolveClaudeCli confirms the
      // launcher by absolute path); this is what lets an install that DID write
      // shell integration be seen without restarting the app.
      resetLoginShellPathCache()
    }
  })

  // Paste-code fallback: write the user-entered code to the login child's stdin.
  ipcMain.handle('onboarding:submitLoginCode', async (_event, code: string) => {
    if (!loginChild || loginChild.exitCode !== null || !loginChild.stdin) {
      return { ok: false, error: 'no active login process' }
    }
    try {
      loginChild.stdin.write(String(code ?? '').trim() + '\n')
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? 'stdin write failed' }
    }
  })

  // Cancel an in-flight login (user backs out / closes the card).
  ipcMain.handle('onboarding:cancelLogin', async () => {
    if (loginChild && loginChild.exitCode === null) {
      try { loginChild.kill() } catch { /* ok */ }
    }
    loginChild = null
    return { ok: true }
  })

  ipcMain.handle('onboarding:clearLocalStorage', async () => {
    const home = os.homedir()
    const platform = process.platform

    // OS-aware path resolution
    let appDataBase: string
    if (platform === 'darwin') {
      appDataBase = path.join(home, 'Library', 'Application Support')
    } else if (platform === 'win32') {
      appDataBase = path.join(home, 'AppData', 'Roaming')
    } else {
      // Linux and other POSIX
      appDataBase = path.join(home, '.config')
    }

    const targets = [
      path.join(appDataBase, '@productune', 'Local Storage'),
      path.join(appDataBase, '@productune', 'gui', 'Local Storage'),
    ]

    const removed: string[] = []
    const errors: string[] = []

    for (const target of targets) {
      try {
        fs.rmSync(target, { recursive: true, force: true })
        removed.push(target)
      } catch (e: any) {
        errors.push(`${target}: ${e?.message}`)
      }
    }

    return { ok: errors.length === 0, removed, errors }
  })

  // T-1281: the stored chat language (null → the wizard asks).
  ipcMain.handle('onboarding:getChatLanguage', () => getUserLang())

  ipcMain.handle('onboarding:checkEnv', () => {
    const envPath = path.join(os.homedir(), '.productune', 'productune.env')
    return fs.existsSync(envPath)
  })

  ipcMain.handle('onboarding:complete', async (_event, opts: OnboardingCompleteOpts) => {
    try {
      // Resolve packages/core/ from packages/gui/ (app.getAppPath())
      const coreDir = path.join(app.getAppPath(), '..', 'core')

      // 1. Seed ~/.productune/productune.env — the GUI onboarding-complete marker
      //    App.tsx's checkEnv() gates the wizard on. T-311: legacy dual-mode was
      //    downgraded to read-only, so the wizard NO LONGER symlinks pdt-* / prdt-*
      //    agents, copies po-instructions.md, or installs the 18 legacy enforcement
      //    hooks. prdt provisioning is install.sh's job (+ the T-305 banner).
      provisionUserGlobals(coreDir)

      // 2. Pre-warm Playwright MCP cache (used by QA's auto smoke gate).
      //    Best-effort: triggers `npx` to download @playwright/mcp now so the
      //    first QA invocation isn't slow. Does NOT block onboarding completion
      //    on failure — agent's mcpServers block will retry lazily. T-440: no
      //    longer SILENT though — the state travels to the renderer, and a
      //    non-ready state is logged with its output tail.
      const prewarm = await prewarmPlaywrightMcp()
      if (prewarm.state !== 'ready') {
        console.warn(`[onboarding] playwright-mcp prewarm ${prewarm.state}: ${prewarm.detail ?? ''}`)
      }

      // 3. Save UI language selection to settings.json
      if (opts.uiLanguage) {
        setUiLanguage(opts.uiLanguage)
      }

      // 4. Save audience mode (T-326) — per-USER, as the `audience` key of
      //    ~/.prdt/register (since T-586), which prdt-audience-inject.sh
      //    resolves at PO session start.
      if (opts.audienceMode === 'planner' || opts.audienceMode === 'developer') {
        setAudienceMode(opts.audienceMode)
      }

      // 5. T-1281: the chat language the user chose (the PO reply language check's
      //    SoT). Not asked / off-shape → nothing stored, the device language stays.
      if (typeof opts.chatLanguage === 'string') {
        setUserLangIfUnset(opts.chatLanguage) // never overwrites a stored value
      }

      return { ok: true, prewarm: prewarm.state satisfies PrewarmState }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? 'unknown error' }
    }
  })

  ipcMain.handle('onboarding:readProject', (_event, projectDir: string): 'pending' | 'done' | null => {
    try {
      const p = projectOnboardingPath(projectDir)
      const data = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<OnboardingRecord>
      return data.status ?? null
    } catch {
      return null
    }
  })

  // T-305: prdt hook install status/trigger for a project already open in the GUI.
  ipcMain.handle('onboarding:checkPrdtHooks', (): PrdtHooksStatus => checkPrdtHooksStatus())

  ipcMain.handle('onboarding:installPrdtHooksAt', (_event, projectDir: string): { ok: boolean; installed: boolean; error?: string } => {
    try {
      return installPrdtHooksForProject(projectDir)
    } catch (e: any) {
      return { ok: false, installed: false, error: e?.message ?? 'unknown error' }
    }
  })

  ipcMain.handle('onboarding:setDone', (_event, projectDir: string): { ok: boolean; error?: string } => {
    try {
      const p = projectOnboardingPath(projectDir)
      let data: Partial<OnboardingRecord> = {}
      try { data = JSON.parse(fs.readFileSync(p, 'utf-8')) } catch { /* new file */ }
      data.status = 'done'
      data.updated_at = new Date().toISOString()
      stateWriteFileSync(projectDir, p, JSON.stringify(data, null, 2))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? 'unknown error' }
    }
  })
}
