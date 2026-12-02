/**
 * install.sh mirrors and registers prdt-tool-notes.sh (T-1639) from the manifest
 * roster, carrying each registration's `if` onto its handler — asserted against
 * the REAL install.sh under a sandboxed HOME/PRDT_HOME/CLAUDE_DIR (shared
 * fixture, one install for this file). Expected shapes are read from the
 * manifest, never retyped here.
 */

import path from 'path'
import fs from 'fs'
import { test, expect } from 'vitest'
import { CORE_ROOT, installedMachine, hasJq } from '../helpers/install-fixture'

const MANIFEST = path.join(CORE_ROOT, 'scripts', 'hook-manifest.json')
const HOOK = 'prdt-tool-notes.sh'
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
const regs = (manifest.registrations as any[]).filter((r) => r.hooks.includes(HOOK))

test('the manifest registers the hook on the three Bash events with their `if` filters', () => {
  expect(manifest.basenames).toContain(HOOK)
  expect(regs.map((r) => [r.event, r.matcher, r.if, r.hooks])).toEqual([
    ['PreToolUse', 'Bash', 'Bash(*)', [HOOK]],
    ['PostToolUse', 'Bash', 'Bash(npx *)', [HOOK]],
    ['PostToolUseFailure', 'Bash', 'Bash(*)', [HOOK]],
  ])
})

test.skipIf(!hasJq())('install.sh writes every manifest `if` onto its handler, and none where the manifest has none', () => {
  const { settings, prdtHome } = installedMachine()
  const script = path.join(prdtHome, 'hooks', HOOK)
  expect(fs.statSync(script).mode & 0o111).not.toBe(0)
  for (const r of regs) {
    const entry = (settings.hooks?.[r.event] ?? []).find((e: any) =>
      (e.hooks ?? []).some((h: any) => String(h.command).includes(HOOK)))
    expect(entry?.matcher).toBe(r.matcher)
    expect(entry.hooks).toEqual([{ type: 'command', command: `"${script}"`, if: r.if }])
  }
  // existing registrations unchanged: no handler of another basename gained an `if`
  const others = Object.values(settings.hooks as Record<string, any[]>)
    .flatMap((es) => es.flatMap((e) => e.hooks ?? []))
    .filter((h: any) => !String(h.command).includes(HOOK))
  expect(others.length).toBeGreaterThan(0)
  expect(others.filter((h: any) => 'if' in h)).toEqual([])
})
