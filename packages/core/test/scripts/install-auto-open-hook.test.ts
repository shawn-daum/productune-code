/**
 * install.sh registers prdt-auto-open.sh — T-409.
 *
 * Unlike prdt-audience-inject.sh/prdt-plan-tier-inject.sh/prdt-overrides-
 * inject.sh (which ride SessionStart/SubagentStart alongside prdt-session-
 * start.sh), prdt-auto-open.sh rides its OWN PostToolUse registrations —
 * matcher "Write|Edit|MultiEdit" (T-802 widened this from plain "Write") and
 * a second matcher "Bash" (T-794) — both distinct event/matcher pairs from
 * the existing PostToolUse:Agent entry (prdt-post-dispatch.sh), so all three
 * must coexist as separate {matcher, hooks[]} entries under the same
 * "PostToolUse" key. It must be mirrored executable. Re-running install.sh
 * must stay idempotent.
 *
 * Drives the REAL install.sh under a sandboxed HOME / PRDT_HOME / CLAUDE_DIR
 * via the shared fixture (T-536: installed-state assertions share ONE install
 * for this file; only the idempotency test runs its own installs, because its
 * subject is the re-RUN) — required isolation: a subprocess install.sh run
 * against the real $HOME has broken the developer's own CLI before
 * (install-audience-hook.test.ts precedent).
 */

import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect } from 'vitest'
import { installedMachine, freshInstall, hasJq } from '../helpers/install-fixture'

test.skipIf(!hasJq())('mirrors prdt-auto-open.sh executable', () => {
  const { prdtHome } = installedMachine()
  const script = path.join(prdtHome, 'hooks', 'prdt-auto-open.sh')
  expect(fs.existsSync(script)).toBe(true)
  expect(fs.statSync(script).mode & 0o111).not.toBe(0)
})

test.skipIf(!hasJq())('PostToolUse carries the pre-existing Agent entry and BOTH auto-open entries (Write|Edit|MultiEdit — T-802, Bash — T-794)', () => {
  const { settings } = installedMachine()
  const entries = settings.hooks.PostToolUse as any[]
  const agentEntry = entries.find((e) => e.matcher === 'Agent')
  const writeEntry = entries.find((e) => e.matcher === 'Write|Edit|MultiEdit')
  const bashEntry = entries.find((e) => e.matcher === 'Bash')
  expect(agentEntry?.hooks?.[0]?.command).toContain('prdt-post-dispatch.sh')
  expect(writeEntry?.hooks?.[0]?.command).toContain('prdt-auto-open.sh')
  expect(bashEntry?.hooks?.[0]?.command).toContain('prdt-auto-open.sh')
  // T-1025: plus the matcher-less prdt-user-prompt.sh entry (form=outline hot line).
  const hot = entries.find((e) => e.matcher === undefined)
  expect(hot?.hooks?.[0]?.command).toContain('prdt-user-prompt.sh')
  // T-977: plus prdt-wordlist-check.sh as its OWN Write|Edit|MultiEdit entry, after auto-open's.
  const wordlist = entries.filter((e) => e.matcher === 'Write|Edit|MultiEdit')[1]
  expect(wordlist?.hooks?.[0]?.command).toContain('prdt-wordlist-check.sh')
  // T-1389: plus the question check (Bash, after auto-open's Bash entry) and the matcher-less lane check.
  // T-1556: prdt-prior-tickets.sh's Bash entry sits between auto-open's and the question check's.
  const priorBash = entries.filter((e) => e.matcher === 'Bash')[1]
  expect(priorBash?.hooks?.[0]?.command).toContain('prdt-prior-tickets.sh')
  const question = entries.filter((e) => e.matcher === 'Bash')[2]
  expect(question?.hooks?.[0]?.command).toContain('prdt-question-check.sh')
  const lane = entries.filter((e) => e.matcher === undefined)[1]
  expect(lane?.hooks?.[0]?.command).toContain('prdt-lane-check.sh')
  // T-1471: plus prdt-prior-tickets.sh as its OWN Write|Edit|MultiEdit entry, after the word list's.
  const prior = entries.filter((e) => e.matcher === 'Write|Edit|MultiEdit')[2]
  expect(prior?.hooks?.[0]?.command).toContain('prdt-prior-tickets.sh')
  expect(entries.length).toBe(9)
})

test.skipIf(!hasJq())('re-running install.sh is idempotent (single auto-open entry per matcher, single command each)', () => {
  // its own installs ON PURPOSE: the subject is the second RUN, not the state
  const { settings } = freshInstall({ times: 2 })
  for (const matcher of ['Write|Edit|MultiEdit', 'Bash']) {
    const entries = (settings.hooks.PostToolUse as any[]).filter((e) =>
      e.matcher === matcher && String(e.hooks?.[0]?.command ?? '').includes('prdt-auto-open.sh'))
    expect(entries.length, matcher).toBe(1)
    expect(entries[0].hooks.length, matcher).toBe(1)
  }
})

// T-750: the message catalog is mirrored beside bin/prdt, so the INSTALLED
// `prdt settings` prints catalog lines — never the bare message keys.
test.skipIf(!hasJq())('installed prdt settings reads the mirrored message catalog', () => {
  const { prdtHome } = installedMachine()
  expect(fs.existsSync(path.join(prdtHome, 'bin', 'prdt-messages.json'))).toBe(true)
  // T-906: the shared symlink-safe walk the statusline + hooks import sits beside the statusline
  expect(fs.existsSync(path.join(prdtHome, 'bin', 'prdt_safe_fs.py'))).toBe(true)
  // T-1147: the lane computation `prdt` imports sits beside it (an installed prdt cannot start without it)
  expect(fs.existsSync(path.join(prdtHome, 'bin', 'prdt_lanes.py'))).toBe(true)
  const out = execFileSync('python3', [path.join(prdtHome, 'bin', 'prdt'), 'settings'], {
    cwd: prdtHome, encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: prdtHome, PRDT_DISCIPLINE: path.join(prdtHome, 'discipline'), PRDT_LANG: 'ko' },
  })
  expect(out).toContain('PO가 건네는 파일 자동 열기')
  expect(out).not.toContain('settings.list.')
})
