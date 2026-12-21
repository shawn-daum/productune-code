/**
 * installClaudeHooks — prdt-only hook install (T-289 A6; legacy → read-only, T-311).
 *
 * Proves the acceptance at the settings-merge layer, entirely against fixture
 * dirs (mkdtemp HOME + project dirs) — the developer's real ~/.claude / ~/.prdt
 * are NEVER touched:
 *   1. prdt project → EXACTLY the hook roster hook-manifest.json names (the SoT
 *      both this test's fixture and installClaudeHooks derive from — never a
 *      hand-copied list, T-445/T-491) + statusline-prdt.sh
 *      are registered, pointing at the
 *      ~/.prdt mirror with the same matchers and quoted-command form install.sh
 *      §4/§6 writes; no legacy pdt hook leaks in.
 *   2. legacy project (and the projectDir-less default) → NO-OP: T-311 downgraded
 *      legacy dual-mode to read-only, so the GUI no longer installs the 18-hook
 *      legacy set. settings.json is not written at all for a legacy/omitted path.
 *   3. prdt install is idempotent (re-run → no change), CLI-parity idempotent
 *      (a settings.json already written by install.sh stays identical),
 *      and preserves unrelated user hooks AND coexisting legacy pdt entries.
 *   4. ~/.prdt/hooks mirror absent (install.sh never ran) → skip, never
 *      register hook commands that point at nonexistent scripts.
 *
 * Mirrors the framework-free case-list + vitest driver idiom of
 * costArchive.test.ts / project-paths.test.ts.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { installClaudeHooks } from './onboarding'
import hookManifest from '../../../core/scripts/hook-manifest.json'

interface Case {
  readonly label: string
  readonly run: () => { ok: boolean; detail?: string }
}

const ok = { ok: true } as const
const fail = (detail: string) => ({ ok: false, detail })

// T-491: derived from the manifest SoT, never a hand-copied list — this literal
// was 9 basenames and went stale the moment the roster grew to 10, which is the
// exact drift class T-445 was about.
const PRDT_HOOKS: readonly string[] = hookManifest.basenames

/** One {event, matcher?, hooks[]} entry of hook-manifest.json's `registrations`
 *  — mirrors the interface onboarding.ts casts the same JSON import to. */
interface HookRegistration {
  event: string
  matcher?: string
  if?: string
  hooks: readonly string[]
}
const REGISTRATIONS = hookManifest.registrations as unknown as readonly HookRegistration[]

/** Throwaway HOME fixture. `withMirror` seeds ~/.prdt/hooks/* + bin/statusline. */
function makeHome(withMirror = true): string {
  // T-670: realpath'd immediately — installPrdtHooks now resolves its homeDir
  // to a physical path before building any hook command (parity with
  // install.sh's resolve_path), so an unresolved fixture home (macOS
  // os.tmpdir() sits under the symlink /var -> /private/var) would make every
  // "expected" path this file hand-builds from `home` differ textually from
  // what installClaudeHooks actually writes. Resolving here once keeps this
  // whole file's literal path-building consistent with the code under test.
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-a6-home-')))
  if (withMirror) {
    const hooksDir = path.join(home, '.prdt', 'hooks')
    fs.mkdirSync(hooksDir, { recursive: true })
    for (const b of PRDT_HOOKS) fs.writeFileSync(path.join(hooksDir, b), '#!/bin/bash\n')
    const binDir = path.join(home, '.prdt', 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    fs.writeFileSync(path.join(binDir, 'statusline-prdt.sh'), '#!/bin/bash\n')
  }
  return home
}

/** Throwaway project dir with the given state dir ('.prdt' | '.productune'). */
function makeProject(stateDirName: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-a6-proj-'))
  fs.mkdirSync(path.join(root, stateDirName), { recursive: true })
  return root
}

function settingsPath(home: string): string {
  return path.join(home, '.claude', 'settings.json')
}

function readSettings(home: string): any {
  return JSON.parse(fs.readFileSync(settingsPath(home), 'utf8'))
}

/** Flatten every hook command string across all events. */
function allCommands(settings: any): string[] {
  const out: string[] = []
  for (const entries of Object.values(settings.hooks ?? {})) {
    for (const entry of entries as any[]) {
      for (const hk of entry?.hooks ?? []) {
        if (typeof hk?.command === 'string') out.push(hk.command)
      }
    }
  }
  return out
}

/** The exact hooks block install.sh §4 produces for a given prdt home.
 *  T-413/T-445: every discipline matcher — SessionStart(startup|resume|clear),
 *  SessionStart(compact) and SubagentStart(^prdt-) — carries the discipline hook
 *  followed by the four small inject hooks in precedence order (load-bearing:
 *  machine overrides second-to-last, project overrides LAST, since render order
 *  IS the precedence). On the compact matcher the discipline hook is
 *  prdt-post-compact.sh, a thin exec wrapper around prdt-session-start.sh. */
function cliHooksBlock(home: string): any {
  const h = (b: string) => ({ type: 'command', command: `"${path.join(home, '.prdt', 'hooks', b)}"` })
  const fromManifest = (r: HookRegistration) => ({
    ...(r.matcher !== undefined ? { matcher: r.matcher } : {}),
    hooks: r.hooks.map(b => ({ ...h(b), ...(r.if !== undefined ? { if: r.if } : {}) })),
  })
  const injectors = [
    h('prdt-audience-inject.sh'),
    h('prdt-plan-tier-inject.sh'),
    h('prdt-overrides-inject.sh'),
    h('prdt-project-overrides-inject.sh'),
  ]
  // T-577: the discipline set is delivered in PARTS, one registered command per
  // part. Derived from the manifest, never a hand-copied p2..pN list — the same
  // reason PRDT_HOOKS above is derived (T-491: a literal roster went stale the
  // moment the roster grew, and this one grows whenever a slot is added).
  const partSlots = PRDT_HOOKS.filter(b => /^prdt-session-start-p\d+\.sh$/.test(b)).map(h)
  const disciplineEntry = [h('prdt-session-start.sh'), ...partSlots, ...injectors]
  return {
    SessionStart: [
      { matcher: 'startup|resume|clear', hooks: disciplineEntry },
      { matcher: 'compact', hooks: [h('prdt-post-compact.sh'), ...partSlots, ...injectors] },
      // T-479: the cross-project inbox line is its OWN SessionStart entry (PO only, never compact/SubagentStart).
      { matcher: 'startup|resume|clear', hooks: [h('prdt-inbox-inject.sh')] },
    ],
    // T-682 slice 3: prdt-post-dispatch.sh rides SubagentStart too (the
    // mode-independent START of a dispatch — its in-flight marker), as its OWN
    // second `^prdt-` entry: the discipline entry's shape (16 commands, project
    // overrides LAST) stays untouched, and one settings entry per manifest
    // registration is what both derivations emit.
    SubagentStart: [
      { matcher: '^prdt-', hooks: disciplineEntry },
      { matcher: '^prdt-', hooks: [h('prdt-post-dispatch.sh')] },
      // T-1196: non-prdt subagents / forks get the in-flight marker too.
      { matcher: '^(?!prdt-)', hooks: [h('prdt-post-dispatch.sh')] },
      // T-1769: prdt-wiki-notice.sh's own `^prdt-` entry, last — derived from the manifest.
      ...REGISTRATIONS.filter(r => r.event === 'SubagentStart' && r.hooks.includes('prdt-wiki-notice.sh')).map(fromManifest),
    ],
    SubagentStop: [
      { matcher: '^prdt-', hooks: [h('prdt-post-dispatch.sh'), h('prdt-return-check.sh')] },
      { matcher: '^(?!prdt-)', hooks: [h('prdt-post-dispatch.sh')] },
    ],
    PostToolUse: [
      { matcher: 'Agent', hooks: [h('prdt-post-dispatch.sh')] },
      { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-auto-open.sh')] },
      // T-794: a second registration of the SAME script — the CLI no longer
      // opens its own hand-offs; this is the main-session-only relay that
      // reads a completed `prdt` Bash call's own printed stdout instead.
      { matcher: 'Bash', hooks: [h('prdt-auto-open.sh')] },
      // T-977: prdt-wordlist-check.sh — its own Write|Edit|MultiEdit entry.
      { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-wordlist-check.sh')] },
      // T-1471: prdt-prior-tickets.sh — its own Write|Edit|MultiEdit entry, after the word list's.
      { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-prior-tickets.sh')] },
      // T-1556: the same script's second entry — a completed `prdt tickets new|fmt` Bash call.
      { matcher: 'Bash', hooks: [h('prdt-prior-tickets.sh')] },
      // T-1634: prdt-worktree-guard.sh's second entry — the close watch after every Bash call.
      { matcher: 'Bash', hooks: [h('prdt-worktree-guard.sh')] },
      // T-1779: prdt-artifact-sync.sh — Write|Edit|MultiEdit and Bash entries (the manifest sync after an artifacts write).
      { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-artifact-sync.sh')] },
      { matcher: 'Bash', hooks: [h('prdt-artifact-sync.sh')] },
      // T-1025: prdt-user-prompt.sh's matcher-less PostToolUse entry (form=outline hot line).
      { hooks: [h('prdt-user-prompt.sh')] },
      // T-1389: the question check (Bash: the reply draft of `prdt wordlist check -`) and
      // the lane check report on PostToolUse first; their Stop entries are the last resort.
      { matcher: 'Bash', hooks: [h('prdt-question-check.sh')] },
      { hooks: [h('prdt-lane-check.sh')] },
      // T-1639: prdt-tool-notes.sh (Bash, `if: Bash(npx *)`), derived from the manifest.
      ...REGISTRATIONS.filter(r => r.event === 'PostToolUse' && r.hooks.includes('prdt-tool-notes.sh')).map(fromManifest),
    ],
    UserPromptSubmit: [{ hooks: [h('prdt-user-prompt.sh')] }],
    // T-491 call governor: matcher-less on both halves, and LAST in event order
    // because that is the manifest's registration order both derivations replay.
    // T-490: prdt-dispatch-gate.sh shares PreToolUse with the governor but
    // carries the `Agent` matcher — a second, separate entry, registered AFTER
    // the matcher-less governor entry (manifest registration order: the
    // unconditional hook, then the narrowed one).
    PostToolBatch: [{ hooks: [h('prdt-call-governor.sh')] }],
    // PreToolUse entries: derived from the manifest's own PreToolUse
    // registrations, in order — never hand-copied (T-491/T-445's drift class):
    // matcher-less governor, `Agent`-matched dispatch gate, T-688 개정 1's
    // `SubagentHandback`-matched return-check (the handback-side half of the
    // gate — see prdt-return-check.sh), then `Read|Bash`-matched secret-guard
    // (T-677), same manifest registration order as every other entry above.
    PreToolUse: REGISTRATIONS
      .filter(r => r.event === 'PreToolUse')
      .map(fromManifest),
    // T-985: the PO's unticketed-question check — matcher-less, Stop takes none.
    // T-1022: prdt-user-prompt.sh's own second Stop entry (the PO form=outline reply check).
    // T-1272: the PO's idle gate lane check — its own matcher-less entry after question-check.
    Stop: [{ hooks: [h('prdt-question-check.sh')] }, { hooks: [h('prdt-lane-check.sh')] }, { hooks: [h('prdt-user-prompt.sh')] }],
    // T-1143: prdt-message-display-autolink.sh, the only MessageDisplay entry — matcher-less (the event takes none).
    MessageDisplay: [{ hooks: [h('prdt-message-display-autolink.sh')] }],
    // T-1639: prdt-tool-notes.sh's PostToolUseFailure entry, derived with its `if`.
    PostToolUseFailure: REGISTRATIONS.filter(r => r.event === 'PostToolUseFailure').map(fromManifest),
  }
}

export const A6_CASES: readonly Case[] = [
  {
    label: 'prdt project → exactly the manifest roster (mirror paths) + statusline-prdt.sh',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      installClaudeHooks(proj, home)
      const s = readSettings(home)

      const cmds = allCommands(s)
      // Every registered command is one of the prdt hooks, quoted, under ~/.prdt/hooks.
      const mirrorPrefix = `"${path.join(home, '.prdt', 'hooks')}${path.sep}`
      const nonPrdt = cmds.filter(c => !(c.startsWith(mirrorPrefix) && PRDT_HOOKS.some(b => c.endsWith(`${b}"`))))
      if (nonPrdt.length > 0) return fail(`unexpected hooks registered: ${nonPrdt.join(', ')}`)
      for (const b of PRDT_HOOKS) {
        if (!cmds.some(c => c.includes(b))) return fail(`missing hook ${b}`)
      }
      // Registration shape mirrors install.sh §4 exactly.
      const want = cliHooksBlock(home)
      if (JSON.stringify(s.hooks) !== JSON.stringify(want)) {
        return fail(`hooks block deviates from install.sh shape: ${JSON.stringify(s.hooks)}`)
      }
      // Statusline = quoted ~/.prdt/bin/statusline-prdt.sh (install.sh §6 shape).
      const wantSl = `"${path.join(home, '.prdt', 'bin', 'statusline-prdt.sh')}"`
      if (s.statusLine?.command !== wantSl) return fail(`statusLine=${s.statusLine?.command}`)
      return ok
    },
  },
  {
    label: 'legacy project → NO-OP (read-only downgrade): settings.json not written, no hooks',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.productune')
      installClaudeHooks(proj, home)
      if (fs.existsSync(settingsPath(home))) return fail('settings.json written for a legacy project (should be read-only)')
      return ok
    },
  },
  {
    label: 'projectDir omitted (current onboarding:complete call site) → NO-OP',
    run: () => {
      const home = makeHome()
      installClaudeHooks(undefined, home)
      if (fs.existsSync(settingsPath(home))) return fail('settings.json written for the projectDir-less default (should be read-only)')
      return ok
    },
  },
  {
    label: 'legacy no-op preserves a pre-existing settings.json untouched',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.productune')
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      const preexisting = JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: '/Users/me/custom-hook.sh' }] }] }, otherSetting: true }, null, 2)
      fs.writeFileSync(settingsPath(home), preexisting)
      installClaudeHooks(proj, home)
      if (fs.readFileSync(settingsPath(home), 'utf8') !== preexisting) return fail('legacy no-op mutated an existing settings.json')
      return ok
    },
  },
  {
    label: 'retired hook (manifest `retired`) → its settings.json entry and mirror file are removed, foreign hooks kept (T-1156)',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      const retired = (hookManifest as any).retired as string[]
      if (!retired?.includes('prdt-link-check.sh')) return fail('manifest.retired lacks prdt-link-check.sh')
      const hooksDir = path.join(home, '.prdt', 'hooks')
      const nearMiss = [
        '/opt/other/run.sh --skip prdt-link-check.sh',
        '/Users/me/my-prdt-link-check.sh',
        '/Users/me/prdt-link-check.sh.bak',
      ]
      for (const b of retired) fs.writeFileSync(path.join(hooksDir, b), '#!/bin/bash\n')
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      fs.writeFileSync(settingsPath(home), JSON.stringify({ hooks: { Stop: [
        { hooks: [{ type: 'command', command: `"${path.join(hooksDir, 'prdt-link-check.sh')}"` }] },
        { hooks: [{ type: 'command', command: '/Users/me/own-stop.sh' }] },
        ...nearMiss.map(command => ({ hooks: [{ type: 'command', command }] })),
      ] } }))
      installClaudeHooks(proj, home)
      const cmds = allCommands(readSettings(home))
      if (cmds.some(c => c.includes('prdt-link-check.sh') && !nearMiss.includes(c))) return fail('retired registration survived')
      if (!cmds.includes('/Users/me/own-stop.sh')) return fail('foreign hook dropped')
      for (const c of nearMiss) if (!cmds.includes(c)) return fail(`near-miss foreign command stripped: ${c}`)
      if (fs.existsSync(path.join(hooksDir, 'prdt-link-check.sh'))) return fail('retired mirror file survived')
      return ok
    },
  },
  {
    label: 'retired mirror file removed even when the mirror is incomplete (install.sh parity, T-1156)',
    run: () => {
      const home = makeHome(false)
      const proj = makeProject('.prdt')
      const hooksDir = path.join(home, '.prdt', 'hooks')
      fs.mkdirSync(hooksDir, { recursive: true })
      fs.writeFileSync(path.join(hooksDir, 'prdt-link-check.sh'), '#!/bin/bash\n')
      installClaudeHooks(proj, home)
      if (fs.existsSync(path.join(hooksDir, 'prdt-link-check.sh'))) return fail('retired mirror file survived the incomplete-mirror gate')
      return ok
    },
  },
  {
    label: 'prdt install is idempotent — re-run changes nothing',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      installClaudeHooks(proj, home)
      const once = fs.readFileSync(settingsPath(home), 'utf8')
      installClaudeHooks(proj, home)
      const twice = fs.readFileSync(settingsPath(home), 'utf8')
      if (once !== twice) return fail('second run changed settings.json')
      return ok
    },
  },
  {
    label: 'CLI parity — settings already written by install.sh stay identical',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      // Seed settings.json exactly as install.sh --statusline leaves it.
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      const cliWritten = {
        hooks: cliHooksBlock(home),
        statusLine: { type: 'command', command: `"${path.join(home, '.prdt', 'bin', 'statusline-prdt.sh')}"` },
      }
      fs.writeFileSync(settingsPath(home), JSON.stringify(cliWritten, null, 2))
      installClaudeHooks(proj, home)
      const after = readSettings(home)
      if (JSON.stringify(after) !== JSON.stringify(cliWritten)) {
        return fail(`GUI run altered CLI-written settings: ${JSON.stringify(after)}`)
      }
      return ok
    },
  },
  {
    label: 'prdt install preserves user hooks AND coexisting legacy pdt entries',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      fs.writeFileSync(settingsPath(home), JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: 'startup', hooks: [{ type: 'command', command: '/Users/me/custom-hook.sh' }] },
            { matcher: 'startup|resume', hooks: [{ type: 'command', command: '/legacy/core/scripts/hooks/session-start-doctrine.sh' }] },
          ],
        },
        otherSetting: true,
      }))
      installClaudeHooks(proj, home)
      const s = readSettings(home)
      const cmds = allCommands(s)
      if (!cmds.includes('/Users/me/custom-hook.sh')) return fail('user hook dropped')
      if (!cmds.some(c => c.includes('session-start-doctrine.sh'))) return fail('coexisting legacy pdt hook dropped')
      if (s.otherSetting !== true) return fail('unrelated setting dropped')
      return ok
    },
  },
  {
    label: 'T-413: re-install over a complete install preserves audience + plan-tier + overrides (no destructive whole-entry strip)',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      // First install → complete 8-hook set, with audience+plan-tier+overrides
      // sharing session-start's SessionStart(startup|resume|clear) entry.
      installClaudeHooks(proj, home)
      // Re-run (repair / second onboarding). A per-ENTRY strip would match
      // session-start's basename, drop the WHOLE combined entry, and (pre-T-413)
      // re-add session-start alone — silently wiping audience + plan-tier + overrides.
      installClaudeHooks(proj, home)
      const s = readSettings(home)
      const cmds = allCommands(s)
      for (const b of ['prdt-audience-inject.sh', 'prdt-plan-tier-inject.sh', 'prdt-overrides-inject.sh']) {
        if (!cmds.some(c => c.includes(b))) return fail(`${b} wiped by re-install (destructive strip)`)
      }
      // And no duplication crept in on the shared entry.
      if (JSON.stringify(s.hooks) !== JSON.stringify(cliHooksBlock(home))) {
        return fail(`re-install deviates from install.sh shape: ${JSON.stringify(s.hooks)}`)
      }
      return ok
    },
  },
  {
    label: 'T-413: a user hook co-located in a prdt entry survives (per-hook strip, not per-entry)',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      // A user hook sharing the SAME entry object as a prdt hook — a per-entry
      // strip would collateral-drop it; a per-hook strip keeps it.
      fs.writeFileSync(settingsPath(home), JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: 'startup|resume|clear', hooks: [
              { type: 'command', command: `"${path.join(home, '.prdt', 'hooks', 'prdt-session-start.sh')}"` },
              { type: 'command', command: '/Users/me/co-located-hook.sh' },
            ] },
          ],
        },
      }))
      installClaudeHooks(proj, home)
      const cmds = allCommands(readSettings(home))
      if (!cmds.includes('/Users/me/co-located-hook.sh')) return fail('co-located user hook dropped by per-entry strip')
      return ok
    },
  },
  {
    label: 'C5: atomic write leaves no settings.json.tmp artifact behind',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      installClaudeHooks(proj, home)
      if (fs.existsSync(settingsPath(home) + '.tmp')) return fail('leftover settings.json.tmp after atomic write')
      if (!fs.existsSync(settingsPath(home))) return fail('settings.json not written')
      return ok
    },
  },
  {
    label: 'T-414: a pre-existing custom statusLine survives installClaudeHooks (no unconditional clobber)',
    run: () => {
      const home = makeHome()
      const proj = makeProject('.prdt')
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      const customStatusLine = { type: 'command', command: '/Users/me/my-custom-statusline.sh' }
      fs.writeFileSync(settingsPath(home), JSON.stringify({ statusLine: customStatusLine }))
      installClaudeHooks(proj, home)
      const s = readSettings(home)
      if (JSON.stringify(s.statusLine) !== JSON.stringify(customStatusLine)) {
        return fail(`custom statusLine clobbered: ${JSON.stringify(s.statusLine)}`)
      }
      return ok
    },
  },
  {
    label: '~/.prdt/hooks mirror absent → skip (no broken hook registration)',
    run: () => {
      const home = makeHome(false) // no mirror — install.sh never ran
      const proj = makeProject('.prdt')
      installClaudeHooks(proj, home)
      if (fs.existsSync(settingsPath(home))) return fail('settings.json written despite missing mirror')
      return ok
    },
  },
]

export function runA6Cases(): { passed: number; failures: string[] } {
  const failures: string[] = []
  for (const c of A6_CASES) {
    let res: { ok: boolean; detail?: string }
    try {
      res = c.run()
    } catch (e) {
      res = { ok: false, detail: String(e) }
    }
    if (!res.ok) failures.push(`${c.label}${res.detail ? `: ${res.detail}` : ''}`)
  }
  return { passed: A6_CASES.length - failures.length, failures }
}

// ── vitest driver ─────────────────────────────────────────────────────────────

import { test, expect } from 'vitest'

test('adapter A6: installClaudeHooks dual-mode cases pass', () => {
  const { passed, failures } = runA6Cases()
  if (failures.length > 0) {
    throw new Error(`${failures.length} failure(s):\n  ${failures.join('\n  ')}`)
  }
  expect(passed).toBe(A6_CASES.length)
})
