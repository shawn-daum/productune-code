/**
 * dispatch-gate-marker-fail-open.test.ts — T-1613 (QA d-v117-t1589-qa2): one bad file in
 * `$PRDT_HOME/run/dispatches/` never turns the one-live-developer/qa-dispatch-per-checkout rule
 * (T-775) off. A malformed, empty, unreadable or non-object marker file is skipped alone and named
 * on stderr; a marker whose `checkout` is not a string is skipped by the checkout check alone, named
 * on stderr; every other live marker still denies. A project cwd spelled in another letter case is
 * the same project on macOS (case-insensitive APFS).
 */

import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const GATE = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-dispatch-gate.sh')

// An under-every-cap machine for the gate (same shim as prdt-track.test.ts).
const BIN = (() => {
  const bin = fs.realpathSync(tmpDir('prdt-t1613-bin-'))
  const write = (name: string, body: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  write('sysctl', [
    'for k in "$@"; do case "$k" in',
    "  vm.loadavg) echo '{ 1.00 1.00 1.00 }';;",
    "  hw.ncpu) echo '14';;",
    "  hw.memsize) echo '38654705664';;",
    'esac; done',
  ].join('\n'))
  write('memory_pressure', "echo 'System-wide memory free percentage: 60%'")
  write('ps', "echo '/sbin/launchd'")
  return bin
})()

let proj: string
let home: string
let userHome: string
let sandbox: string | null = null

function env(): NodeJS.ProcessEnv {
  return { ...process.env, HOME: userHome, PATH: `${BIN}:${process.env.PATH}`, PRDT_HOME: home, PRDT_LANG: 'en',
    PRDT_META_BACKUP: '0', TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1' }
}

const tpl = fileTemplate('prdt-t1613-', (r) => {
  const root = fs.realpathSync(r)
  const p = path.join(root, 'proj')
  for (const d of [path.join(p, '.prdt'), path.join(p, 'code'), path.join(root, 'home'), path.join(root, 'user')]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(p, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.11', current_task: null }))
  fs.writeFileSync(path.join(p, '.prdt', 'config.json'), JSON.stringify({ slug: 'x', code: { dir: 'code' } }))
})
afterEach(() => {
  if (sandbox) {
    const dir = path.join(sandbox, 'home', 'run', 'dispatches')
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o644)
    fs.rmSync(sandbox, { recursive: true, force: true })
  }
  sandbox = null
})
afterAll(() => tpl.dispose())
beforeEach(() => {
  sandbox = fs.realpathSync(tpl.clone())
  proj = path.join(sandbox, 'proj'); home = path.join(sandbox, 'home'); userHome = path.join(sandbox, 'user')
})

const REAL_LAST = '{"type":"assistant","message":{"model":"claude-sonnet-5","role":"assistant","content":[{"type":"text","text":"Working."}]}}'
const dispatches = () => path.join(home, 'run', 'dispatches')

function marker(name: string, m: Record<string, unknown> = {}) {
  fs.mkdirSync(dispatches(), { recursive: true })
  const tdir = path.join(home, 'transcripts', 'subagents')
  fs.mkdirSync(tdir, { recursive: true })
  const t = path.join(tdir, `agent-${name}.jsonl`)
  fs.writeFileSync(t, REAL_LAST + '\n')
  const since = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  fs.writeFileSync(path.join(dispatches(), `${name}.json`), JSON.stringify({
    agent_id: name, persona: 'developer', ticket_id: 'T-7', since, transcript: t, project_root: proj, model: 'default',
    pairing: 'confirmed', checkout: 'code', ...m,
  }))
}
/** A file in run/dispatches/ holding `body` verbatim. */
function rawMarker(name: string, body: string, mode = 0o644): string {
  fs.mkdirSync(dispatches(), { recursive: true })
  const p = path.join(dispatches(), `${name}.json`)
  fs.writeFileSync(p, body)
  fs.chmodSync(p, mode)
  return p
}

const ctx = (extra: Record<string, unknown> = {}) => ({
  slug: 's', goal: 'Build.', change_meta: { files: [], user_facing: false, risk_flags: [], stage: 'build' },
  acceptance: 'x', wiki_refs: [], user_lang: 'ko', prd_path: 'docs/prd/PRD.md#v1.11', dispatch_id: 'd-9', ...extra,
})

function gate(c: Record<string, unknown>, cwd = proj, subagentType = 'prdt-developer'): { deny: string | null; err: string; out: string } {
  const ev = {
    session_id: 'sess-1', transcript_path: path.join(proj, 'parent.jsonl'), cwd, hook_event_name: 'PreToolUse',
    tool_name: 'Agent', tool_input: { description: 'x', prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.`, subagent_type: subagentType }, tool_use_id: 'tu-9',
  }
  const r = spawnSync('bash', [GATE], { input: JSON.stringify(ev), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
  expect(r.status).toBe(0)
  const o = r.stdout.trim() === '' ? null : JSON.parse(r.stdout).hookSpecificOutput
  return { deny: o?.permissionDecision === 'deny' ? o.permissionDecisionReason as string : null, err: r.stderr, out: r.stdout }
}

const BUSY = 'the shared code checkout already has a live developer dispatch (T-7)'

describe('T-1613: a bad marker file is skipped alone, never the whole checkout rule', () => {
  const shapes: Array<[string, string]> = [
    ['malformed', '{"agent_id": "half-writ'],
    ['empty', ''],
    ['not an object', '["agent_id", "x"]'],
  ]
  for (const [label, body] of shapes) {
    test(`${label} file beside a live developer marker: the second developer dispatch is still denied; the file is named on stderr`, () => {
      marker('ag1')
      const bad = rawMarker('zz-bad', body)
      const g = gate(ctx())
      expect(g.deny).toContain(BUSY)
      expect(g.err).toContain(bad)
      expect(g.err).toContain('not a JSON object')
    })
  }

  test.skipIf(process.getuid?.() === 0)('unreadable file beside a live developer marker: still denied; named on stderr', () => {
    marker('ag1')
    const bad = rawMarker('zz-bad', '{}', 0o000)
    const g = gate(ctx())
    expect(g.deny).toContain(BUSY)
    expect(g.err).toContain(bad)
    expect(g.err).toContain('unreadable')
  })

  test('a bad file alone denies nothing by itself, and the dispatches axis stays unmeasured (it cannot count that file)', () => {
    const bad = rawMarker('zz-bad', '{')
    const g = gate(ctx())
    expect(g.deny).toBeNull()
    expect(g.err).toContain(bad)
    // T-1812: in-flight counts hold no dispatch, so nothing is said at dispatch — the caps report shows the axis unmeasured
    expect(g.out).toBe('')
    const rep = spawnSync('bash', [GATE], { input: '', encoding: 'utf8', env: { ...env(), PRDT_GATE_CAPS_REPORT: '1' }, timeout: subprocessTimeout('hook') })
    expect(rep.stdout).toContain('in-flight dispatches: unmeasured')
  })

  test('non-string `checkout` beside a live developer marker: still denied by the good one; the bad one is named', () => {
    marker('ag1')
    marker('ag2', { checkout: 42, ticket_id: 'T-8' })
    const g = gate(ctx())
    expect(g.deny).toContain(BUSY)
    expect(g.err).toContain(path.join(dispatches(), 'ag2.json'))
    expect(g.err).toContain('`checkout` is not a string')
  })

  test('non-string `checkout` alone: that marker is skipped by the checkout check, named on stderr', () => {
    for (const co of [42, { dir: 'code' }, ['code'], true]) {
      fs.rmSync(path.join(home, 'run'), { recursive: true, force: true })
      marker('ag2', { checkout: co })
      const g = gate(ctx())
      expect(g.deny).toBeNull()
      expect(g.err).toContain(path.join(dispatches(), 'ag2.json'))
    }
  })

  test('good markers only: nothing on stderr (no notice on a clean run)', () => {
    marker('ag1')
    marker('ag3', { checkout: null })   // legacy shape: no checkout recorded — never matches, never named
    const g = gate(ctx())
    expect(g.deny).toContain(BUSY)
    expect(g.err).toBe('')
    expect(g.out).not.toContain('unmeasured')
  })
})

describe('T-1613: a project spelled in another letter case is the same project (macOS)', () => {
  test.skipIf(process.platform !== 'darwin')('marker `project_root` in upper case: the second developer dispatch is denied', () => {
    marker('ag1', { project_root: proj.toUpperCase() })
    expect(gate(ctx()).deny).toContain(BUSY)
  })

  test.skipIf(process.platform !== 'darwin')('the incoming event cwd in upper case: denied the same', () => {
    marker('ag1')
    expect(gate(ctx(), proj.toUpperCase()).deny).toContain(BUSY)
  })
})
