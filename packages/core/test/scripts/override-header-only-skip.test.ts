/**
 * T-1783 — an override file with no real line injects 0 B.
 *
 * Measured (2026-12-11, this machine): a project `po.md` holding only its
 * `# PO — project overrides` heading cost 1,929 B per PO session start, a
 * heading-only `developer.md` 1,958 B — the whole framing block around one
 * heading line. Both override hooks now gate every render (persona, playbook
 * scoped, moment-bound) on one shared check, `ov_has_body`: a body of only
 * markdown headings, blank lines and HTML comments renders nothing, and the
 * hook prints no output at all. One real line still renders exactly as before.
 */

import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOKS = path.join(path.resolve(__dirname, '..', '..'), 'scripts', 'hooks')
const MACHINE_HOOK = path.join(HOOKS, 'prdt-overrides-inject.sh')
const PROJECT_HOOK = path.join(HOOKS, 'prdt-project-overrides-inject.sh')

function hasJq(): boolean {
  try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

/** Input classes with no real line → 0 B. */
const EMPTY: Record<string, string> = {
  'heading-only': '# Developer overrides — this machine.\n',
  'heading + blanks': '\n# Developer overrides\n\n   \n## sub\n\n',
  CRLF: '# Developer overrides\r\n\r\n## sub\r\n',
  BOM: '﻿# Developer overrides\n\n',
  'comment-only': '<!-- one -->\n<!--\nmulti\nline\n-->\n',
  'whitespace-only': ' \t\n\n  \n',
}

/** Input classes that DO carry a line → render as before. */
const REAL: Record<string, string> = {
  'one real line': '# Developer overrides\n- REAL-LINE-MARKER keep this\n',
  'real line after a comment on one line': '# H\n<!-- c --> REAL-LINE-MARKER\n',
  'BOM + CRLF + real line': '﻿# H\r\n\r\n- REAL-LINE-MARKER\r\n',
  'unclosed comment (fails open)': '# H\n<!-- REAL-LINE-MARKER\n',
  '#hashtag is not a heading': '#REAL-LINE-MARKER\n',
}

function makeHome(body?: string, playbookBody?: string): string {
  const home = tmpDir('prdt-t1783-home-')
  fs.mkdirSync(path.join(home, 'discipline', 'developer', 'playbooks'), { recursive: true })
  fs.writeFileSync(path.join(home, 'discipline', 'developer', 'playbooks', 'implement.md'), '# implement\n')
  fs.mkdirSync(path.join(home, 'overrides', 'playbooks'), { recursive: true })
  if (body !== undefined) fs.writeFileSync(path.join(home, 'overrides', 'developer.md'), body)
  if (playbookBody !== undefined) fs.writeFileSync(path.join(home, 'overrides', 'playbooks', 'implement.md'), playbookBody)
  return home
}

function makeProject(body: string): string {
  const proj = tmpDir('prdt-t1783-proj-')
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  fs.writeFileSync(path.join(proj, '.prdt', 'overrides', 'developer.md'), body)
  return proj
}

function run(hook: string, prdtHome: string, cwd: string, args: string[] = []): string {
  const input = args.length ? '' : JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'prdt-developer', cwd })
  return execFileSync('bash', [hook, ...args], {
    input, cwd, encoding: 'utf8', env: { ...process.env, PRDT_HOME: prdtHome, HOME: prdtHome },
  })
}

describe.skipIf(!hasJq())('T-1783: no real line → 0 B', () => {
  for (const [name, body] of Object.entries(EMPTY)) {
    test(`machine persona override, ${name} → no output`, () => {
      const home = makeHome(body)
      expect(run(MACHINE_HOOK, home, home)).toBe('')
    })
    test(`project persona override, ${name} → no output`, () => {
      const home = makeHome()
      const proj = makeProject(body)
      expect(run(PROJECT_HOOK, home, proj)).toBe('')
    })
    test(`playbook-scoped override, ${name} → not indexed, --playbook prints nothing`, () => {
      const home = makeHome(undefined, body)
      expect(run(MACHINE_HOOK, home, home)).toBe('')
      expect(run(MACHINE_HOOK, home, home, ['--playbook', 'implement'])).toBe('')
    })
  }

  for (const [name, body] of Object.entries(REAL)) {
    test(`machine persona override, ${name} → rendered`, () => {
      const home = makeHome(body)
      const ctx = JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext
      expect(ctx).toContain('[prdt discipline — machine overrides for prdt-developer]')
      expect(ctx).toContain('REAL-LINE-MARKER')
    })
    test(`project persona override, ${name} → rendered`, () => {
      const home = makeHome()
      const ctx = JSON.parse(run(PROJECT_HOOK, home, makeProject(body))).hookSpecificOutput.additionalContext
      expect(ctx).toContain('[prdt discipline — PROJECT overrides for prdt-developer — highest layer]')
      expect(ctx).toContain('REAL-LINE-MARKER')
    })
    test(`playbook-scoped override, ${name} → indexed and rendered`, () => {
      const home = makeHome(undefined, body)
      expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext)
        .toContain('Playbook overrides on this machine for developer: implement')
      expect(run(MACHINE_HOOK, home, home, ['--playbook', 'implement'])).toContain('REAL-LINE-MARKER')
    })
  }

  test('a non-UTF-8 body still renders its withheld notice (fails open)', () => {
    const home = makeHome()
    fs.writeFileSync(path.join(home, 'overrides', 'developer.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]))
    expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext)
      .toContain('override body withheld: it is not valid UTF-8')
  })
})

test('source parity: the emptiness check is byte-identical in both override hooks', () => {
  const unit = (f: string) => {
    const m = fs.readFileSync(f, 'utf8').match(/PRDT_OV_BODY_PY='[\s\S]*?\nov_has_body\(\) \{[\s\S]*?\n\}/)
    expect(m, `no emptiness check in ${path.basename(f)}`).not.toBeNull()
    return m![0]
  }
  expect(unit(PROJECT_HOOK)).toBe(unit(MACHINE_HOOK))
})
