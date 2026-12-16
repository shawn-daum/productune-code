/**
 * checkPrdtHooksStatus / installPrdtHooksForProject (T-305).
 *
 * A6 (T-289) built installClaudeHooks's prdt branch, but no renderer call site
 * ever reached it — the global onboarding wizard runs before a project is
 * picked. T-305 adds the missing detection + on-demand install surface so a
 * prdt project open can offer to install the hooks. This proves, entirely
 * against fixture dirs (mkdtemp HOME + project dirs — the developer's real
 * ~/.claude / ~/.prdt are NEVER touched):
 *
 *   1. mirror absent → { mirrorPresent:false, installed:false }, no settings.json write.
 *   2. mirror present, no settings.json yet → { mirrorPresent:true, installed:false }.
 *   3. mirror present, settings.json has an UNRELATED/partial hook set → installed:false
 *      (all 8 prdt hooks must be present, not just some).
 *   4. mirror present, settings.json already carries all 8 prdt hooks (CLI-written
 *      or a prior GUI install) → installed:true.
 *   5. installPrdtHooksForProject on a prdt project with the mirror present installs
 *      the hooks and checkPrdtHooksStatus flips to installed:true afterward.
 *   6. installPrdtHooksForProject with the mirror absent silently no-ops (A6's own
 *      warn-skip) — returns ok:true/installed:false, never writes settings.json.
 *   7. installPrdtHooksForProject called against a LEGACY (.productune) projectDir
 *      is a NO-OP (T-311 read-only downgrade) — settings.json is never written and
 *      no prdt hooks leak in.
 *
 * Mirrors the framework-free case-list + vitest driver idiom of onboarding.hooks.test.ts.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { checkPrdtHooksStatus, installPrdtHooksForProject } from './onboarding'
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
// T-577: the discipline part slots, derived from that same roster.
const partSlots: readonly string[] = PRDT_HOOKS.filter(b => /^prdt-session-start-p\d+\.sh$/.test(b))

function makeHome(withMirror: boolean): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t305-home-'))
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

function makeProject(stateDirName: '.prdt' | '.productune'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t305-proj-'))
  fs.mkdirSync(path.join(root, stateDirName), { recursive: true })
  return root
}

function settingsPath(home: string): string {
  return path.join(home, '.claude', 'settings.json')
}

export const CASES: readonly Case[] = [
  {
    label: 'mirror absent → not installed, not writable-yet; no settings.json created',
    run: () => {
      const home = makeHome(false)
      const status = checkPrdtHooksStatus(home)
      if (status.mirrorPresent !== false) return fail(`mirrorPresent=${status.mirrorPresent}`)
      if (status.installed !== false) return fail(`installed=${status.installed}`)
      if (fs.existsSync(settingsPath(home))) return fail('settings.json created by a read-only check')
      return ok
    },
  },
  {
    label: 'mirror present, settings.json absent → mirrorPresent:true, installed:false',
    run: () => {
      const home = makeHome(true)
      const status = checkPrdtHooksStatus(home)
      if (status.mirrorPresent !== true) return fail(`mirrorPresent=${status.mirrorPresent}`)
      if (status.installed !== false) return fail(`installed=${status.installed}`)
      return ok
    },
  },
  {
    label: 'mirror present, settings.json has only a partial prdt hook set → installed:false',
    run: () => {
      const home = makeHome(true)
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      fs.writeFileSync(settingsPath(home), JSON.stringify({
        hooks: {
          SessionStart: [{ matcher: 'startup|resume|clear', hooks: [{ type: 'command', command: `"${path.join(home, '.prdt', 'hooks', 'prdt-session-start.sh')}"` }] }],
        },
      }))
      const status = checkPrdtHooksStatus(home)
      if (status.installed !== false) return fail(`installed=${status.installed} (only 1/9 hooks present)`)
      return ok
    },
  },
  {
    label: 'mirror present, settings.json already has the whole manifest roster → installed:true',
    run: () => {
      const home = makeHome(true)
      const h = (b: string) => ({ type: 'command', command: `"${path.join(home, '.prdt', 'hooks', b)}"` })
      fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true })
      const seeded = {
        hooks: {
          SessionStart: [
            // T-577: the discipline part slots (prdt-session-start-p<k>.sh) ride
            // every matcher part 1 rides. Derived from the manifest roster, not
            // hand-listed — "installed" means the WHOLE roster is registered, so a
            // literal list here would have quietly redefined what installed means.
            { matcher: 'startup|resume|clear', hooks: [h('prdt-session-start.sh'), ...partSlots.map(h), h('prdt-audience-inject.sh'), h('prdt-plan-tier-inject.sh'), h('prdt-overrides-inject.sh'), h('prdt-project-overrides-inject.sh')] },
            // T-479: prdt-inbox-inject.sh, its own startup|resume|clear entry (PO-only inbox lines).
            { matcher: 'startup|resume|clear', hooks: [h('prdt-inbox-inject.sh')] },
            { matcher: 'compact', hooks: [h('prdt-post-compact.sh'), ...partSlots.map(h), h('prdt-audience-inject.sh'), h('prdt-plan-tier-inject.sh'), h('prdt-overrides-inject.sh'), h('prdt-project-overrides-inject.sh')] },
          ],
          SubagentStop: [{ matcher: '^prdt-', hooks: [h('prdt-post-dispatch.sh'), h('prdt-return-check.sh')] }],
          PostToolUse: [
            { matcher: 'Agent', hooks: [h('prdt-post-dispatch.sh')] },
            { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-auto-open.sh')] },
            // T-794: a second registration of the same script — main-session-only
            // relay for the CLI's own hand-offs, off the Bash tool's stdout.
            { matcher: 'Bash', hooks: [h('prdt-auto-open.sh')] },
            // T-977: prdt-wordlist-check.sh — its own Write|Edit|MultiEdit entry.
            { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-wordlist-check.sh')] },
            // T-1471: prdt-prior-tickets.sh — its own Write|Edit|MultiEdit entry, after the word list's.
            { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-prior-tickets.sh')] },
            // T-1556: the same script's second entry — a completed `prdt tickets new|fmt` Bash call.
            { matcher: 'Bash', hooks: [h('prdt-prior-tickets.sh')] },
            // T-1779: prdt-artifact-sync.sh — Write|Edit|MultiEdit and Bash entries.
            { matcher: 'Write|Edit|MultiEdit', hooks: [h('prdt-artifact-sync.sh')] },
            { matcher: 'Bash', hooks: [h('prdt-artifact-sync.sh')] },
          ],
          UserPromptSubmit: [{ hooks: [h('prdt-user-prompt.sh')] }],
          PostToolBatch: [{ hooks: [h('prdt-call-governor.sh')] }],
          // T-490: prdt-dispatch-gate.sh is a SEPARATE PreToolUse entry (matcher
          // `Agent`), sharing the event with the matcher-less governor entry —
          // both must be present for the roster to read as fully installed.
          // T-677: prdt-secret-guard.sh is a THIRD PreToolUse entry (matcher
          // `Read|Bash`) — all three must be present for the roster to read
          // as fully installed.
          PreToolUse: [
            { hooks: [h('prdt-call-governor.sh')] },
            { matcher: 'Agent', hooks: [h('prdt-dispatch-gate.sh')] },
            // T-1812: prdt-suite-gate.sh, the full-suite count at suite start (a Bash call that starts a full vitest run).
            { matcher: 'Bash', hooks: [h('prdt-suite-gate.sh')] },
            { matcher: 'Read|Bash', hooks: [h('prdt-secret-guard.sh')] },
            // T-779: prdt-worktree-guard.sh, a FOURTH PreToolUse entry (the write-shaped tools).
            { matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: [h('prdt-worktree-guard.sh')] },
            // T-976: prdt-identity-guard.sh, a FIFTH PreToolUse entry (outbound + write tools).
            { matcher: 'Bash|WebFetch|WebSearch|Write|Edit|MultiEdit|NotebookEdit', hooks: [h('prdt-identity-guard.sh')] },
          ],
          // T-985: prdt-question-check.sh, matcher-less on Stop (PO only).
          // T-1272: prdt-lane-check.sh, its own matcher-less Stop entry (PO only).
          Stop: [{ hooks: [h('prdt-question-check.sh')] }, { hooks: [h('prdt-lane-check.sh')] }],
          // T-1143: prdt-message-display-autolink.sh, the only MessageDisplay entry (matcher-less).
          MessageDisplay: [{ hooks: [h('prdt-message-display-autolink.sh')] }],
        },
      }
      // T-1639: prdt-tool-notes.sh's three entries · T-1797: prdt-playbook-notice.sh's PreToolUse
      // entry · T-1801: prdt-moment-overrides-gate.sh's PreToolUse entry · T-1836: prdt-pending-choice-gate.sh's
      // PreToolUse entry · T-1769: prdt-wiki-notice.sh's SubagentStart + PreToolUse entries — derived from the manifest (with their `if`, when set), not hand-listed.
      const derived = ['prdt-tool-notes.sh', 'prdt-playbook-notice.sh', 'prdt-moment-overrides-gate.sh', 'prdt-pending-choice-gate.sh', 'prdt-wiki-notice.sh']
      for (const r of (hookManifest.registrations as any[]).filter((x) => derived.some((b) => x.hooks.includes(b)))) {
        const ev = (seeded.hooks as any)[r.event] ?? ((seeded.hooks as any)[r.event] = [])
        ev.push({ matcher: r.matcher, hooks: r.hooks.map((b: string) => ({ ...h(b), if: r.if })) })
      }
      fs.writeFileSync(settingsPath(home), JSON.stringify(seeded))
      const status = checkPrdtHooksStatus(home)
      if (status.installed !== true) return fail(`installed=${status.installed}`)
      return ok
    },
  },
  {
    label: 'installPrdtHooksForProject (mirror present, prdt project) installs → status flips to installed:true',
    run: () => {
      const home = makeHome(true)
      const proj = makeProject('.prdt')
      const before = checkPrdtHooksStatus(home)
      if (before.installed !== false) return fail('precondition: already installed')
      const result = installPrdtHooksForProject(proj, home)
      if (result.ok !== true || result.installed !== true) return fail(`result=${JSON.stringify(result)}`)
      const after = checkPrdtHooksStatus(home)
      if (after.installed !== true) return fail('checkPrdtHooksStatus did not reflect the install')
      return ok
    },
  },
  {
    label: 'installPrdtHooksForProject (mirror absent) silently no-ops — no settings.json write',
    run: () => {
      const home = makeHome(false)
      const proj = makeProject('.prdt')
      const result = installPrdtHooksForProject(proj, home)
      if (result.ok !== true || result.installed !== false) return fail(`result=${JSON.stringify(result)}`)
      if (fs.existsSync(settingsPath(home))) return fail('settings.json written despite missing mirror')
      return ok
    },
  },
  {
    label: 'installPrdtHooksForProject against a legacy (.productune) projectDir is a NO-OP (read-only) — no settings.json, no prdt leak',
    run: () => {
      const home = makeHome(true)
      const proj = makeProject('.productune')
      const result = installPrdtHooksForProject(proj, home)
      if (result.ok !== true || result.installed !== false) return fail(`result=${JSON.stringify(result)}`)
      const status = checkPrdtHooksStatus(home)
      if (status.installed !== false) return fail('prdt hooks registered for a legacy project')
      if (fs.existsSync(settingsPath(home))) return fail('legacy projectDir wrote settings.json (should be read-only no-op)')
      return ok
    },
  },
]

export function runCases(): { passed: number; failures: string[] } {
  const failures: string[] = []
  for (const c of CASES) {
    let res: { ok: boolean; detail?: string }
    try {
      res = c.run()
    } catch (e) {
      res = { ok: false, detail: String(e) }
    }
    if (!res.ok) failures.push(`${c.label}${res.detail ? `: ${res.detail}` : ''}`)
  }
  return { passed: CASES.length - failures.length, failures }
}

// ── vitest driver ─────────────────────────────────────────────────────────────

import { test, expect } from 'vitest'

test('T-305: checkPrdtHooksStatus / installPrdtHooksForProject cases pass', () => {
  const { passed, failures } = runCases()
  if (failures.length > 0) {
    throw new Error(`${failures.length} failure(s):\n  ${failures.join('\n  ')}`)
  }
  expect(passed).toBe(CASES.length)
})
