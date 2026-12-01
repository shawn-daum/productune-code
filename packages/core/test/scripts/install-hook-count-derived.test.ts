/**
 * install.sh's registered-hook count is DERIVED from hook-manifest.json — T-490.
 *
 * The defect: `say "4) Registering hook 10종 …"` was hard-coded, and so was the
 * literal in the file's own header comment, while the manifest roster had grown
 * to 11. A wrong count in a user-visible line during a load-bearing operation
 * (this is the step that decides whether the discipline reaches the machine at
 * all) is the whole defect — it invites the reader to trust a number the
 * installer is not actually acting on.
 *
 * hook-manifest.json is already the single roster SoT that install.sh §1/§4 and
 * the GUI's installPrdtHooks both reduce over (T-414). The count the user READS
 * now comes from the same place the registration does, so it cannot go stale on
 * its own — which is what these tests pin: not "the count is 11", but "the count
 * equals the manifest", plus the absence of any literal that could drift again.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const INSTALL_SH = path.join(CORE_ROOT, 'scripts', 'install.sh')
const MANIFEST = path.join(CORE_ROOT, 'scripts', 'hook-manifest.json')

function hasJq(): boolean {
  try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

function rosterSize(): number {
  return (JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).basenames as string[]).length
}

test('install.sh carries no hard-coded hook count anywhere', () => {
  const src = fs.readFileSync(INSTALL_SH, 'utf8')
  const literals = src.split('\n')
    .map((line, i) => [i + 1, line] as const)
    .filter(([, line]) => /\d+\s*종/.test(line))
  expect(literals, `a literal hook count is back: ${JSON.stringify(literals)}`).toEqual([])
})

test('the count comes from the manifest roster', () => {
  const src = fs.readFileSync(INSTALL_SH, 'utf8')
  expect(src).toMatch(/HOOK_COUNT="\$\(jq -r '\.basenames \| length' "\$MANIFEST"\)"/)
  expect(src).toContain('${HOOK_COUNT}종')
})

test('the roster is 32 hooks today — a canary on the number the user reads', () => {
  // Not the assertion that matters (the two above are), but the one that makes a
  // roster change visible in this file's diff as well as in the manifest's.
  // T-577: 12 + the eleven discipline part slots prdt-session-start-p2..p12.sh.
  // T-677: +1, prdt-secret-guard.sh (PreToolUse, matcher Read|Bash; T-1109 r4: + Write|Edit|MultiEdit|NotebookEdit).
  // T-779: +1, prdt-worktree-guard.sh (PreToolUse, matcher Edit|Write|MultiEdit|NotebookEdit|Bash).
  // T-479: +1, prdt-inbox-inject.sh (its own SessionStart startup|resume|clear entry).
  // T-985: +1, prdt-question-check.sh (Stop, matcher-less, PO only).
  // T-976: +1, prdt-identity-guard.sh (PreToolUse, matcher Bash|WebFetch|WebSearch|Write|Edit|MultiEdit|NotebookEdit).
  // T-977: +1, prdt-wordlist-check.sh (PostToolUse, matcher Write|Edit|MultiEdit, its own entry).
  // T-899: +1, prdt-link-check.sh; T-1156: -1, retired again (T-1143 links ids on screen).
  // T-1143: +1, prdt-message-display-autolink.sh (MessageDisplay, matcher-less, its own entry).
  // T-1272: +1, prdt-lane-check.sh (Stop, matcher-less, PO only).
  // T-1471: +1, prdt-prior-tickets.sh (PostToolUse, matcher Write|Edit|MultiEdit, its own entry, PO only).
  // T-1556: no new basename — prdt-prior-tickets.sh gets a SECOND registration (PostToolUse, matcher Bash).
  expect(rosterSize()).toBe(32)
})

test('prdt-prior-tickets.sh is registered for Write|Edit|MultiEdit and, T-1556, for Bash — one basename', () => {
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
  const regs = (m.registrations as any[]).filter((r) => r.event === 'PostToolUse' && r.hooks.includes('prdt-prior-tickets.sh'))
  expect(regs.map((r) => r.matcher)).toEqual(['Write|Edit|MultiEdit', 'Bash'])
  expect((m.basenames as string[]).filter((b) => b === 'prdt-prior-tickets.sh').length).toBe(1)
})

test.skipIf(!hasJq())('a real install prints the manifest count', () => {
  const sb = fs.realpathSync(tmpDir('core-install-count-'))
  const home = path.join(sb, 'home')
  const prdtHome = path.join(sb, 'prdt')
  const claudeDir = path.join(sb, 'claude')
  for (const d of [home, prdtHome, claudeDir]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{}')
  const out = execFileSync('bash', [INSTALL_SH], {
    env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CLAUDE_DIR: claudeDir },
    encoding: 'utf8',
  })
  expect(out).toContain(`4) Registering hook ${rosterSize()}종`)

  // …and the number is honest: that many hook scripts really were mirrored, and
  // every one of them really is registered in settings.json.
  const basenames = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).basenames as string[]
  const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'))
  const commands = Object.values(settings.hooks as Record<string, any[]>)
    .flatMap((entries) => entries.flatMap((e) => (e.hooks ?? []).map((h: any) => h.command as string)))
  for (const b of basenames) {
    expect(fs.existsSync(path.join(prdtHome, 'hooks', b)), `${b} not mirrored`).toBe(true)
    expect(commands.some((c) => c.includes(b)), `${b} not registered`).toBe(true)
  }
  // T-1556: the derived settings.json carries prdt-prior-tickets.sh under BOTH PostToolUse matchers
  const priorMatchers = (settings.hooks.PostToolUse as any[])
    .filter((e) => (e.hooks ?? []).some((h: any) => String(h.command).includes('prdt-prior-tickets.sh')))
    .map((e) => e.matcher)
  expect(priorMatchers).toEqual(['Write|Edit|MultiEdit', 'Bash'])
})
