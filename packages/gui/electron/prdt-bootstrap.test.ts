/**
 * T-431: GUI in-app prdt bootstrap — unit tests against a fixture HOME + the
 * REAL packages/core payload (same relative-path pattern as
 * onboarding.rosterParity.test.ts). No real ~/.prdt / ~/.claude is touched.
 *
 * The bootstrap is the TS equivalent of install.sh §1/§2/§3/§5 (mirror, env,
 * agents, PATH symlink) plus the SAME installPrdtHooks (§4/§6) the T-305 banner
 * uses, gated by a provenance policy:
 *   - `~/.prdt/bin/prdt` missing            → provision (participant first launch)
 *   - mirror incomplete (hook/doctrine gone) → provision (repair)
 *   - gui marker present, app version drift  → provision (app update refresh)
 *   - complete mirror, NO gui marker         → NEVER touch (repo-managed install:
 *     install.sh/`prdt update` own that machine — the bundled payload must not
 *     downgrade a newer repo mirror)
 */

import fs from 'fs'
import path from 'path'
import os from 'os'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { test, expect, beforeEach, afterEach } from 'vitest'
import {
  decideBootstrap,
  runBootstrap,
  ensurePrdtProvisioned,
  guiMarkerPath,
  cliPartsPresent,
  installOriginText,
} from './prdt-bootstrap'
import hookManifest from '../../core/scripts/hook-manifest.json'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// packages/gui/electron → packages/core (the real payload shape the app bundles)
const PAYLOAD = path.resolve(HERE, '..', '..', 'core')

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-bootstrap-test-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const APP_V = '0.5.0'
// Real install.sh run: ~7 s alone now (the mirror grew), several times that at a land's load. A fixed
// 15 s literal overrode the load-scaled per-test budget (T-790/T-649) and died on "Test timed out in
// 15000ms" in a 55-file land run while it passes alone (same cause as onboarding.rosterParity, T-1244).
// Both numbers come from the one shared module, so the budget grows with load and stays hang detection.
const timeouts = createRequire(import.meta.url)('../../../scripts/vitest-timeouts.cjs') as {
  testTimeoutMs: () => number
  subprocessMs: (tier: 'cli') => number
}
const INSTALL_SH_TEST_TIMEOUT_MS = timeouts.testTimeoutMs()
const INSTALL_SH_SUBPROCESS_TIMEOUT_MS = timeouts.subprocessMs('cli')
const paths = (over: Partial<{ appVersion: string }> = {}) => ({
  payloadRoot: PAYLOAD,
  homeDir: home,
  appVersion: over.appVersion ?? APP_V,
})

function seedCompleteMirror(homeDir: string): void {
  // Minimal "complete" ~/.prdt as a repo install.sh would leave it.
  const prdt = path.join(homeDir, '.prdt')
  fs.mkdirSync(path.join(prdt, 'hooks'), { recursive: true })
  fs.mkdirSync(path.join(prdt, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(prdt, 'discipline'), { recursive: true })
  fs.writeFileSync(path.join(prdt, 'doctrine.md'), '# doctrine\n')
  fs.writeFileSync(path.join(prdt, 'bin', 'prdt'), '#!/usr/bin/env python3\n', { mode: 0o755 })
  fs.writeFileSync(path.join(prdt, 'bin', 'statusline-prdt.sh'), '#!/bin/bash\n', { mode: 0o755 })
  fs.writeFileSync(path.join(prdt, 'bin', 'prdt_safe_fs.py'), '# helper\n')
  fs.writeFileSync(path.join(prdt, 'bin', 'prdt_lanes.py'), '# lanes\n')
  fs.writeFileSync(path.join(prdt, 'bin', 'prdt_cli.py'), '# cli body\nCLI_PARTS = ("usage",)\n')
  fs.mkdirSync(path.join(prdt, 'bin', 'prdt_cmd'), { recursive: true })
  fs.writeFileSync(path.join(prdt, 'bin', 'prdt_cmd', 'usage.py'), '# part\n')
  for (const b of hookManifest.basenames) {
    fs.writeFileSync(path.join(prdt, 'hooks', b), '#!/bin/bash\n', { mode: 0o755 })
  }
}

// ── decideBootstrap ───────────────────────────────────────────────────────────

test('T-431: empty HOME (no ~/.prdt) → provision, reason missing-bin', () => {
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'missing-bin' })
})

test('T-906: bin/prdt_safe_fs.py missing from our mirror → provision incomplete-mirror; provisioning restores it', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  fs.rmSync(path.join(home, '.prdt', 'bin', 'prdt_safe_fs.py'))
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'incomplete-mirror' })
  expect(runBootstrap({ ...paths() }).ok).toBe(true)
  expect(fs.existsSync(path.join(home, '.prdt', 'bin', 'prdt_safe_fs.py'))).toBe(true)
})

test('T-1147: bin/prdt_lanes.py missing from our mirror → provision incomplete-mirror; provisioning restores it', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  fs.rmSync(path.join(home, '.prdt', 'bin', 'prdt_lanes.py'))
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'incomplete-mirror' })
  expect(runBootstrap({ ...paths() }).ok).toBe(true)
  expect(fs.existsSync(path.join(home, '.prdt', 'bin', 'prdt_lanes.py'))).toBe(true)
})

test('T-1170: bin/prdt_cli.py (the CLI body the bin/prdt launcher loads) missing → provision incomplete-mirror; provisioning restores it', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  fs.rmSync(path.join(home, '.prdt', 'bin', 'prdt_cli.py'))
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'incomplete-mirror' })
  expect(runBootstrap({ ...paths() }).ok).toBe(true)
  expect(fs.existsSync(path.join(home, '.prdt', 'bin', 'prdt_cli.py'))).toBe(true)
})

test('T-1585: a listed CLI part missing (empty bin/prdt_cmd/) → provision incomplete-mirror; provisioning restores every part the payload body lists', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  fs.rmSync(path.join(home, '.prdt', 'bin', 'prdt_cmd', 'usage.py'))
  expect(fs.readdirSync(path.join(home, '.prdt', 'bin', 'prdt_cmd'))).toEqual([])
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'incomplete-mirror' })
  expect(runBootstrap({ ...paths() }).ok).toBe(true)
  expect(cliPartsPresent(path.join(home, '.prdt', 'bin'))).toBe(true)
  expect(fs.existsSync(path.join(home, '.prdt', 'bin', 'prdt_cmd', 'usage.py'))).toBe(true)
  expect(decideBootstrap(paths())).toEqual({ action: 'skip', reason: 'current' })
})

test('T-1585: a payload whose body lists a part its prdt_cmd/ lacks is not a valid payload', () => {
  const pay = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1585-pay-'))
  try {
    fs.mkdirSync(path.join(pay, 'prdt_cmd'))
    fs.writeFileSync(path.join(pay, 'prdt_cli.py'), 'CLI_PARTS = (\n    "usage",\n    "preflight",\n)\n')
    fs.writeFileSync(path.join(pay, 'prdt_cmd', 'usage.py'), '# part\n')
    expect(cliPartsPresent(pay)).toBe(false)
    fs.writeFileSync(path.join(pay, 'prdt_cmd', 'preflight.py'), '# part\n')
    expect(cliPartsPresent(pay)).toBe(true)
  } finally {
    fs.rmSync(pay, { recursive: true, force: true })
  }
})

test('T-1585: CLI_PARTS shapes other than the one literal tuple fail closed (reprovision); a body without CLI_PARTS is pre-split', () => {
  const pay = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1585-shape-'))
  try {
    fs.mkdirSync(path.join(pay, 'prdt_cmd'))
    fs.writeFileSync(path.join(pay, 'prdt_cmd', 'usage.py'), '# part\n')   // preflight.py absent throughout
    const shapes = [
      'CLI_PARTS = ["usage", "preflight"]\n',
      'CLI_PARTS: tuple = ("usage", "preflight")\n',
      'CLI_PARTS = tuple(["usage", "preflight"])\n',
      'CLI_PARTS = "usage", "preflight"\n',
      'CLI_PARTS = ("usage",) + ("preflight",)\n',
      'if True:\n    CLI_PARTS = ("usage", "preflight")\n',
      'CLI_PARTS = ("usage", "pre-flight")\n',
      'CLI_PARTS = ("usage",  # a ) here\n             "preflight")\n',
      'CLI_PARTS = ("usage",)\nCLI_PARTS += ("preflight",)\n',
    ]
    for (const body of shapes) {
      fs.writeFileSync(path.join(pay, 'prdt_cli.py'), body)
      expect(cliPartsPresent(pay), body).toBe(false)
    }
    fs.writeFileSync(path.join(pay, 'prdt_cli.py'), '# pre-split body\n')
    expect(cliPartsPresent(pay)).toBe(true)
  } finally {
    fs.rmSync(pay, { recursive: true, force: true })
  }
})

test('T-1585: the REAL core body — complete with every part, incomplete with any one part removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1585-real-'))
  try {
    const scripts = path.join(PAYLOAD, 'scripts')
    fs.copyFileSync(path.join(scripts, 'prdt_cli.py'), path.join(dir, 'prdt_cli.py'))
    fs.cpSync(path.join(scripts, 'prdt_cmd'), path.join(dir, 'prdt_cmd'), { recursive: true })
    expect(cliPartsPresent(dir)).toBe(true)
    const parts = fs.readdirSync(path.join(dir, 'prdt_cmd')).filter((f) => f.endsWith('.py'))
    expect(parts.length).toBeGreaterThan(1)
    for (const f of parts) {
      fs.renameSync(path.join(dir, 'prdt_cmd', f), path.join(dir, f + '.off'))
      expect(cliPartsPresent(dir), f).toBe(false)
      fs.renameSync(path.join(dir, f + '.off'), path.join(dir, 'prdt_cmd', f))
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('T-431: complete mirror WITHOUT gui marker (repo install) → skip, never touched', () => {
  seedCompleteMirror(home)
  expect(decideBootstrap(paths())).toEqual({ action: 'skip', reason: 'foreign-install' })
})

test('T-431: complete mirror + gui marker at CURRENT app version → skip current', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  expect(decideBootstrap(paths())).toEqual({ action: 'skip', reason: 'current' })
})

test('T-431: gui marker at OLDER app version → provision gui-stale (app-update refresh)', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: '0.4.0' }))
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'gui-stale' })
})

test('T-431: bin/prdt present, gui marker present, but a manifest hook missing → provision incomplete-mirror (OUR mirror, ours to repair)', () => {
  seedCompleteMirror(home)
  fs.writeFileSync(guiMarkerPath(home), JSON.stringify({ app_version: APP_V }))
  fs.rmSync(path.join(home, '.prdt', 'hooks', hookManifest.basenames[0]))
  expect(decideBootstrap(paths())).toEqual({ action: 'provision', reason: 'incomplete-mirror' })
})

// QA V4b regression (T-431 follow-up): decideBootstrap used to check
// mirrorComplete BEFORE the foreign-install guard, so an older repo-managed
// install missing one hook file got silently hijacked — provisioned over AND
// stamped with a gui-bootstrap.json marker, even though install.sh/`prdt
// update` (not the GUI) own that machine. Absence of the marker must be
// decisive regardless of mirror completeness.
test('T-431 QA V4b: bin/prdt present, NO gui marker, mirror INCOMPLETE (older repo install missing a hook) → skip foreign-install, sentinel survives, no marker planted', () => {
  seedCompleteMirror(home)
  const sentinelPath = path.join(home, '.prdt', 'doctrine.md')
  const sentinel = '# doctrine (older repo checkout, pre-dates a new hook)\n'
  fs.writeFileSync(sentinelPath, sentinel)
  fs.rmSync(path.join(home, '.prdt', 'hooks', hookManifest.basenames[0])) // incomplete mirror
  // no marker written — this is a foreign (repo-managed) install

  expect(decideBootstrap(paths())).toEqual({ action: 'skip', reason: 'foreign-install' })

  const res = ensurePrdtProvisioned(paths())
  expect(res.performed).toBe(false)
  expect(res.ok).toBe(true)
  expect(fs.readFileSync(sentinelPath, 'utf-8')).toBe(sentinel) // untouched
  expect(fs.existsSync(guiMarkerPath(home))).toBe(false)        // no marker planted
  expect(fs.existsSync(path.join(home, '.prdt', 'hooks', hookManifest.basenames[0]))).toBe(false) // still missing — not repaired
})

// ── runBootstrap end-to-end on a fresh HOME ───────────────────────────────────

test('T-431: runBootstrap on empty HOME provisions mirror + agents + hooks + statusline + env + marker', () => {
  const res = runBootstrap(paths())
  expect(res.ok).toBe(true)

  const prdt = path.join(home, '.prdt')
  // §1 mirror
  expect(fs.existsSync(path.join(prdt, 'doctrine.md'))).toBe(true)
  expect(fs.existsSync(path.join(prdt, 'discipline', 'contracts.md'))).toBe(true)
  for (const b of hookManifest.basenames) {
    expect(fs.existsSync(path.join(prdt, 'hooks', b))).toBe(true)
  }
  const binPrdt = path.join(prdt, 'bin', 'prdt')
  expect(fs.existsSync(binPrdt)).toBe(true)
  expect(fs.statSync(binPrdt).mode & 0o111).not.toBe(0) // executable
  expect(fs.existsSync(path.join(prdt, 'bin', 'statusline-prdt.sh'))).toBe(true)
  // menus regenerated against the installed mirror (real `prdt menus` run)
  expect(fs.existsSync(path.join(prdt, 'discipline', 'developer', 'playbooks', '_index.md'))).toBe(true)

  // §2 prdt.env
  const env = fs.readFileSync(path.join(prdt, 'prdt.env'), 'utf-8')
  expect(env).toContain(`PRDT_REPO=${PAYLOAD}`)
  expect(env).toContain('PRDT_HOOKS_INSTALLED=true')

  // §3 agents
  expect(fs.existsSync(path.join(home, '.claude', 'agents', 'prdt-po.md'))).toBe(true)
  expect(fs.existsSync(path.join(home, '.claude', 'agents', 'prdt-developer.md'))).toBe(true)

  // §4/§6 settings.json — all 8 hook commands + statusline registered
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf-8'))
  const commands: string[] = []
  for (const entries of Object.values(settings.hooks as Record<string, any[]>)) {
    for (const entry of entries) for (const h of entry.hooks) commands.push(h.command)
  }
  for (const b of hookManifest.basenames) {
    expect(commands.some((c) => c.includes(b))).toBe(true)
  }
  expect(settings.statusLine?.command).toContain('statusline-prdt.sh')
  // statusline registered on a fresh install → env flag flipped, install.sh §6 parity
  expect(fs.readFileSync(path.join(prdt, 'prdt.env'), 'utf-8')).toContain('PRDT_STATUSLINE_INSTALLED=true')

  // §5 PATH symlink
  const link = path.join(home, '.local', 'bin', 'prdt')
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)

  // marker
  const marker = JSON.parse(fs.readFileSync(guiMarkerPath(home), 'utf-8'))
  expect(marker.app_version).toBe(APP_V)
})

test('T-431: re-running bootstrap is idempotent — no duplicate hook registration, custom statusLine + prdt.env preserved', () => {
  expect(runBootstrap(paths()).ok).toBe(true)

  // User customizes between runs: custom statusLine + edited prdt.env
  const settingsPath = path.join(home, '.claude', 'settings.json')
  const s1 = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
  s1.statusLine = { type: 'command', command: '/custom/statusline.sh' }
  fs.writeFileSync(settingsPath, JSON.stringify(s1, null, 2))
  const envPath = path.join(home, '.prdt', 'prdt.env')
  const envBefore = fs.readFileSync(envPath, 'utf-8') + 'USER_CUSTOM=1\n'
  fs.writeFileSync(envPath, envBefore)

  expect(runBootstrap(paths({ appVersion: '0.6.0' })).ok).toBe(true)

  const s2 = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
  // custom statusLine preserved (install.sh §6 "auto" semantics)
  expect(s2.statusLine.command).toBe('/custom/statusline.sh')
  // each hook basename registered exactly once
  const commands: string[] = []
  for (const entries of Object.values(s2.hooks as Record<string, any[]>)) {
    for (const entry of entries) for (const h of entry.hooks) commands.push(h.command)
  }
  for (const b of hookManifest.basenames) {
    const uses = commands.filter((c) => c.includes(b))
    // session-start-family hooks ride 2 events (SessionStart + SubagentStart);
    // parity with the manifest, but never MORE than the manifest says.
    const expected = hookManifest.registrations.filter((r) => r.hooks.includes(b)).length
    expect(uses.length).toBe(expected)
  }
  // prdt.env untouched on re-run (existing env is never rewritten/repointed)
  expect(fs.readFileSync(envPath, 'utf-8')).toBe(envBefore)
  // marker refreshed to the new app version
  expect(JSON.parse(fs.readFileSync(guiMarkerPath(home), 'utf-8')).app_version).toBe('0.6.0')
})

test('T-1736: a machine po.md that is not UTF-8 text → ok:true with the skip note, file untouched, no record line', () => {
  const bytes = Buffer.from('# x\n- caf\xe9 rule\n', 'latin1')
  fs.mkdirSync(path.join(home, '.prdt', 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(home, '.prdt', 'overrides', 'po.md'), bytes)
  const res = runBootstrap(paths())
  expect(res.ok).toBe(true)
  const catalog = JSON.parse(fs.readFileSync(path.join(PAYLOAD, 'scripts', 'prdt-messages.json'), 'utf-8'))
  const skip = Object.values(catalog as Record<string, Record<string, string>>)
    .map((m) => m['override_defaults.not_text']?.replace('{persona}', 'po'))
  expect(res.notes).toHaveLength(1)
  expect(skip).toContain(res.notes![0])
  expect(fs.readFileSync(path.join(home, '.prdt', 'overrides', 'po.md')).equals(bytes)).toBe(true)
  expect(fs.existsSync(path.join(home, '.prdt', 'override-defaults.json'))).toBe(false)
  // the provision ran past the seam: settings.json hooks + marker written
  expect(fs.existsSync(path.join(home, '.claude', 'settings.json'))).toBe(true)
  expect(fs.existsSync(guiMarkerPath(home))).toBe(true)
})

test.skipIf(process.getuid?.() === 0)('T-1736: an unreadable machine po.md (mode 000) → ok:true with the skip note, file untouched, no record line', () => {
  const po = path.join(home, '.prdt', 'overrides', 'po.md')
  fs.mkdirSync(path.dirname(po), { recursive: true })
  fs.writeFileSync(po, '# x\n- my rule\n')
  fs.chmodSync(po, 0o000)
  try {
    const res = runBootstrap(paths())
    expect(res.ok).toBe(true)
    const catalog = JSON.parse(fs.readFileSync(path.join(PAYLOAD, 'scripts', 'prdt-messages.json'), 'utf-8'))
    const skip = Object.values(catalog as Record<string, Record<string, string>>)
      .map((m) => m['override_defaults.not_readable']?.replace('{persona}', 'po'))
    expect(res.notes).toHaveLength(1)
    expect(skip).toContain(res.notes![0])
    expect(fs.existsSync(path.join(home, '.prdt', 'override-defaults.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.claude', 'settings.json'))).toBe(true)
    expect(fs.existsSync(guiMarkerPath(home))).toBe(true)
  } finally {
    fs.chmodSync(po, 0o644)
  }
  expect(fs.readFileSync(po, 'utf-8')).toBe('# x\n- my rule\n')
})

test.skipIf(process.getuid?.() === 0)('T-1736: a machine po.md that cannot be written (mode 444) → ok:true with the skip note, file untouched, no record line', () => {
  const po = path.join(home, '.prdt', 'overrides', 'po.md')
  fs.mkdirSync(path.dirname(po), { recursive: true })
  fs.writeFileSync(po, '# x\n- my rule\n')
  fs.chmodSync(po, 0o444)
  try {
    const res = runBootstrap(paths())
    expect(res.ok).toBe(true)
    const catalog = JSON.parse(fs.readFileSync(path.join(PAYLOAD, 'scripts', 'prdt-messages.json'), 'utf-8'))
    const skip = Object.values(catalog as Record<string, Record<string, string>>)
      .map((m) => m['override_defaults.not_writable']?.replace('{persona}', 'po'))
    expect(res.notes).toHaveLength(1)
    expect(skip).toContain(res.notes![0])
    expect(fs.readFileSync(po, 'utf-8')).toBe('# x\n- my rule\n')
    expect(fs.existsSync(path.join(home, '.prdt', 'override-defaults.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.claude', 'settings.json'))).toBe(true)
    expect(fs.existsSync(guiMarkerPath(home))).toBe(true)
  } finally {
    fs.chmodSync(po, 0o644)
  }
})

test.skipIf(process.getuid?.() === 0)('T-1736: an unreadable record (mode 000) after the user removed the default → ok:true with the record note, nothing re-added, record kept (QA d-v118-t1736-qa3)', () => {
  expect(runBootstrap(paths()).ok).toBe(true)
  const po = path.join(home, '.prdt', 'overrides', 'po.md')
  const rec = path.join(home, '.prdt', 'override-defaults.json')
  const user = '# PO overrides — this machine.\n- My own line instead.\n'
  fs.writeFileSync(po, user)
  const recBytes = fs.readFileSync(rec)
  fs.chmodSync(rec, 0o000)
  try {
    const res = runBootstrap(paths())
    expect(res.ok).toBe(true)
    const catalog = JSON.parse(fs.readFileSync(path.join(PAYLOAD, 'scripts', 'prdt-messages.json'), 'utf-8'))
    const note = Object.values(catalog as Record<string, Record<string, string>>)
      .map((m) => m['override_defaults.record_not_readable'])
    expect(res.notes).toHaveLength(1)
    expect(note).toContain(res.notes![0])
    expect(fs.statSync(rec).mode & 0o777).toBe(0)
  } finally {
    fs.chmodSync(rec, 0o644)
  }
  expect(fs.readFileSync(rec).equals(recBytes)).toBe(true)
  expect(fs.readFileSync(po, 'utf-8')).toBe(user)
})

test('T-1736: `prdt _override-defaults` printing more than 1 MiB → still ok:true and provisioned (QA d-v118-t1736-qa2: was ENOBUFS step-failed)', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-bigout-'))
  try {
    const payload = path.join(fixture, 'payload')
    fs.cpSync(PAYLOAD, payload, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.endsWith('.git') })
    // stub bin/prdt: `menus` is a no-op, `_override-defaults` prints ~2.1 MB on stdout
    fs.writeFileSync(path.join(payload, 'scripts', 'prdt'),
      '#!/bin/sh\nif [ "$1" = _override-defaults ]; then yes "override: stub note line" | head -c 2200000; fi\nexit 0\n')
    const h = path.join(fixture, 'h')
    fs.mkdirSync(h)
    const res = runBootstrap({ payloadRoot: payload, homeDir: h, appVersion: APP_V, checkPython: () => true })
    expect(res.error).toBeUndefined()
    expect(res.ok).toBe(true)
    expect(res.notes!.length).toBeGreaterThan(1024 * 1024 / 32)
    expect(fs.existsSync(path.join(h, '.claude', 'settings.json'))).toBe(true)
    expect(fs.existsSync(guiMarkerPath(h))).toBe(true)
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, INSTALL_SH_TEST_TIMEOUT_MS)

test('T-431: ensurePrdtProvisioned on a repo-managed install performs nothing', () => {
  seedCompleteMirror(home)
  const doctrine = path.join(home, '.prdt', 'doctrine.md')
  const before = fs.readFileSync(doctrine, 'utf-8')
  const res = ensurePrdtProvisioned(paths())
  expect(res.performed).toBe(false)
  expect(res.ok).toBe(true)
  expect(fs.readFileSync(doctrine, 'utf-8')).toBe(before) // untouched
  expect(fs.existsSync(guiMarkerPath(home))).toBe(false)  // no marker planted
})

test('T-431: missing python3 → fails BEFORE touching disk, actionable code', () => {
  const res = runBootstrap({ ...paths(), checkPython: () => false })
  expect(res.ok).toBe(false)
  expect(res.code).toBe('missing-python3')
  expect(fs.existsSync(path.join(home, '.prdt'))).toBe(false)
})

// ── Full parity with install.sh (beyond the T-414 hook-shape parity) ──────────
//
// Runs the REAL install.sh into fixture home A and runBootstrap into fixture
// home B, then diffs the machine state both leave behind: the ~/.prdt mirror
// file set, the ~/.claude/agents roster, the settings.json hooks+statusLine
// shape (home-prefix-normalized), and the prdt.env key set. Because both sides
// are the real production code paths, any future install.sh step change that
// the TS bootstrap misses fails loudly here.
test('T-431: runBootstrap leaves the same machine state as install.sh (mirror/agents/settings/env parity)', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-bootstrap-parity-'))
  const homeA = path.join(fixture, 'a') // install.sh
  const homeB = path.join(fixture, 'b') // runBootstrap
  fs.mkdirSync(homeA, { recursive: true })
  fs.mkdirSync(homeB, { recursive: true })
  try {
    const { execFileSync } = require('child_process') as typeof import('child_process')
    execFileSync('bash', [path.join(PAYLOAD, 'scripts', 'install.sh')], {
      env: {
        ...process.env,
        HOME: homeA,
        PRDT_HOME: path.join(homeA, '.prdt'),
        CLAUDE_DIR: path.join(homeA, '.claude'),
        // the checkout under test may be dirty; the refusal is install.sh's, the record is what is compared
        PRDT_INSTALL_ALLOW_UNCOMMITTED: '1',
      },
      timeout: INSTALL_SH_SUBPROCESS_TIMEOUT_MS,
      stdio: 'ignore',
    })
    expect(runBootstrap({ payloadRoot: PAYLOAD, homeDir: homeB, appVersion: APP_V }).ok).toBe(true)

    const listRec = (dir: string, base = dir): string[] => {
      const out: string[] = []
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) out.push(...listRec(p, base))
        else out.push(path.relative(base, p))
      }
      return out.sort()
    }

    // ~/.prdt mirror file set — identical apart from the documented app-managed
    // marker (gui-bootstrap.json, written only by the GUI bootstrap).
    const setA = listRec(path.join(homeA, '.prdt'))
    const setB = listRec(path.join(homeB, '.prdt')).filter((f) => f !== 'gui-bootstrap.json')
    expect(setB).toEqual(setA)

    // T-1736: package-default override lines — both writers go through the same installed
    // `prdt _override-defaults`, so the override files and the record are byte-identical
    for (const rel of ['overrides/po.md', 'override-defaults.json']) {
      expect(fs.readFileSync(path.join(homeB, '.prdt', rel), 'utf-8'), rel)
        .toBe(fs.readFileSync(path.join(homeA, '.prdt', rel), 'utf-8'))
    }
    expect(fs.readFileSync(path.join(homeB, '.prdt', 'overrides', 'po.md'), 'utf-8'))
      .toBe(fs.readFileSync(path.join(PAYLOAD, 'override-defaults', 'po.md'), 'utf-8'))

    // install-origin (T-608): same keys and same values except installed_at
    const originKV = (home: string) =>
      Object.fromEntries(
        fs.readFileSync(path.join(home, '.prdt', 'install-origin'), 'utf-8')
          .split('\n').filter(Boolean).map((l) => l.split('=') as [string, string])
          .map(([k, v]) => [k, k === 'installed_at' ? '<ts>' : v]),
      )
    expect(originKV(homeB)).toEqual(originKV(homeA))

    // agents roster
    expect(fs.readdirSync(path.join(homeB, '.claude', 'agents')).sort())
      .toEqual(fs.readdirSync(path.join(homeA, '.claude', 'agents')).sort())

    // settings.json hooks + statusLine (normalize the differing home prefixes)
    const norm = (home: string) =>
      JSON.parse(
        fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf-8')
          .split(path.join(home, '.prdt')).join('~PRDT~'),
      )
    const a = norm(homeA)
    const b = norm(homeB)
    expect(b.hooks).toEqual(a.hooks)
    expect(b.statusLine).toEqual(a.statusLine)

    // prdt.env — same keys, same values except created_at (timestamps differ)
    const envKV = (home: string) =>
      Object.fromEntries(
        fs.readFileSync(path.join(home, '.prdt', 'prdt.env'), 'utf-8')
          .split('\n').filter(Boolean)
          .map((l) => l.split('=') as [string, string])
          .map(([k, v]) => [k, k === 'created_at' ? '<ts>' : v]),
      )
    expect(envKV(homeB)).toEqual(envKV(homeA))
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, INSTALL_SH_TEST_TIMEOUT_MS)

test('T-608: payload outside git → install-origin is commit=none (install.sh state for a tree outside git)', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-origin-none-'))
  try {
    const payload = path.join(fixture, 'payload')
    fs.cpSync(PAYLOAD, payload, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.endsWith('.git') })
    const home = path.join(fixture, 'h')
    fs.mkdirSync(home)
    expect(runBootstrap({ payloadRoot: payload, homeDir: home, appVersion: APP_V, checkPython: () => true }).ok).toBe(true)
    const t = fs.readFileSync(path.join(home, '.prdt', 'install-origin'), 'utf-8')
    expect(t).toMatch(/^commit=none\ninstalled_at=\d{4}-\d\d-\d\dT[\d:]+Z\n$/)
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, INSTALL_SH_TEST_TIMEOUT_MS)

test('T-431: missing payload → fails with payload-missing, nothing written', () => {
  const res = runBootstrap({ ...paths(), payloadRoot: path.join(home, 'nowhere') })
  expect(res.ok).toBe(false)
  expect(res.code).toBe('payload-missing')
  expect(fs.existsSync(path.join(home, '.prdt'))).toBe(false)
})

// T-719 (QA d-v118-t719 round 2): the packaged payload is `../core` THROUGH electron-builder.yml's
// prdt-core filter, not the raw core tree the tests above use. A filter that left out
// `override-defaults/superseded.json` let every app update append the new default line beside the old
// one. These read the filter itself and build the payload the app actually ships.
const BUILDER_YML = path.resolve(HERE, '..', 'electron-builder.yml')
function prdtCoreFilter(): string[] {
  const lines = fs.readFileSync(BUILDER_YML, 'utf-8').split('\n')
  const at = lines.findIndex((l) => /^\s*-\s*from:\s*\.\.\/core\s*$/.test(l))
  expect(at, 'electron-builder.yml has a `from: ../core` entry').toBeGreaterThanOrEqual(0)
  expect(lines[at + 1]).toMatch(/^\s*to:\s*prdt-core\s*$/)
  expect(lines[at + 2]).toMatch(/^\s*filter:\s*$/)
  const out: string[] = []
  for (const l of lines.slice(at + 3)) {
    const m = l.match(/^\s*-\s*"([^"]+)"\s*$/)
    if (!m) break
    out.push(m[1])
  }
  return out
}
/** electron-builder's file filter globs (minimatch subset used there: `**` and `*`). */
const globRe = (g: string) => new RegExp('^' + g.split('**').map((p) =>
  p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$')
function shippedPayload(dest: string) {
  const res = prdtCoreFilter().map(globRe)
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(PAYLOAD, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.name === 'node_modules' || e.name === '.git') continue
      if (e.isDirectory()) walk(r)
      else if (res.some((re) => re.test(r))) {
        fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true })
        fs.copyFileSync(path.join(PAYLOAD, r), path.join(dest, r))
        fs.chmodSync(path.join(dest, r), fs.statSync(path.join(PAYLOAD, r)).mode & 0o777)
      }
    }
  }
  walk('')
}

test('T-719: the builder prdt-core filter ships every file of override-defaults/ (superseded.json included)', () => {
  const res = prdtCoreFilter().map(globRe)
  const files = fs.readdirSync(path.join(PAYLOAD, 'override-defaults'))
  expect(files).toContain('superseded.json')
  for (const f of files) expect(res.some((re) => re.test(`override-defaults/${f}`)), f).toBe(true)
})

test('T-719: GUI-path upgrade over the shipped payload → po.md holds the new 199 B default line only', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t719-gui-'))
  try {
    const payload = path.join(fixture, 'payload')
    shippedPayload(payload)
    expect(fs.existsSync(path.join(payload, 'override-defaults', 'superseded.json'))).toBe(true)
    const h = path.join(fixture, 'h')
    fs.mkdirSync(h)
    expect(runBootstrap({ payloadRoot: payload, homeDir: h, appVersion: '0.4.0', checkPython: () => true }).ok).toBe(true)
    const sup = JSON.parse(fs.readFileSync(path.join(PAYLOAD, 'override-defaults', 'superseded.json'), 'utf-8'))
    const [[oldLine, newLine]] = Object.entries(sup.po as Record<string, string>)
    // the home an earlier app version left: the old wording, package-added
    const po = path.join(h, '.prdt', 'overrides', 'po.md')
    fs.writeFileSync(po, `# PO overrides — this machine.\n${oldLine}\n`)
    fs.writeFileSync(path.join(h, '.prdt', 'override-defaults.json'),
      JSON.stringify({ lines: { po: [{ line: oldLine, added: true }] } }))
    expect(decideBootstrap({ payloadRoot: payload, homeDir: h, appVersion: APP_V })).toEqual({ action: 'provision', reason: 'gui-stale' })
    expect(runBootstrap({ payloadRoot: payload, homeDir: h, appVersion: APP_V, checkPython: () => true }).ok).toBe(true)
    const body = fs.readFileSync(po, 'utf-8')
    expect(body).toBe(`# PO overrides — this machine.\n${newLine}\n`)
    expect(Buffer.byteLength(newLine)).toBe(199)
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, 2 * INSTALL_SH_TEST_TIMEOUT_MS)

// T-1810: install-origin must not spawn git unless it is a checkout payload AND git passes the CLT/non-stub check
function withStubGit(fn: (calls: string) => void): void {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-stubgit-'))
  const oldPath = process.env.PATH
  try {
    const bin = path.join(fixture, 'bin')
    fs.mkdirSync(bin)
    const calls = path.join(fixture, 'git-calls')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> "${calls}"\nexit 1\n`, { mode: 0o755 })
    process.env.PATH = `${bin}:${oldPath}`
    fn(calls)
  } finally {
    process.env.PATH = oldPath
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}

test('T-1810: payload outside a git checkout (app bundle) → git never called, commit=none', () => {
  withStubGit((calls) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-nogit-'))
    try {
      const t = installOriginText(root, () => true)
      expect(t).toMatch(/^commit=none\n/)
      expect(fs.existsSync(calls)).toBe(false)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})

test('T-1810: checkout payload but git fails the CLT check → install-origin written, git not called', () => {
  withStubGit((calls) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-gitdir-'))
    try {
      fs.mkdirSync(path.join(root, '.git'))
      const t = installOriginText(root, () => false)
      expect(t).toMatch(/^commit=none\ninstalled_at=/)
      expect(fs.existsSync(calls)).toBe(false)
      // control: the same payload with the check passing does call git
      installOriginText(root, () => true)
      expect(fs.existsSync(calls)).toBe(true)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})
