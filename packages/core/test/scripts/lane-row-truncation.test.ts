/**
 * lane-row-truncation.test.ts — T-1580 (T-1545 QA grill low-risk pair):
 * (1) a lane-record row (`레인1 : 묶음 … → 묶음 …`) is monotone in width — a wider statusline never
 *     shows less of it than a narrower one, and `다음` is never cut away;
 * (2) an empty lane record (no bundle record of its version held) is named by the doctor check, and
 *     the schedule · statusline keep lane numbering contiguous past it.
 * Drives the REAL statusline-prdt.sh (width sweep) and calls the doctor check directly.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const STATUSLINE_SH = path.join(CORE, 'scripts', 'statusline-prdt.sh')
const PRDT_CLI = path.join(CORE, 'scripts', 'prdt')
const PYTHON3 = (() => { try { return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim() || null } catch { return null } })()

let tmpRoot: string
let root: string
let prdtHome: string

const OSC8_RE = /\x1b\]8;;[^\x1b]*\x1b\\([^\x1b]*)\x1b\]8;;\x1b\\/g
const unwrap = (s: string) => s.replace(OSC8_RE, '$1')
const env = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: tmpRoot, PRDT_HOME: prdtHome, PRDT_LANG: 'ko', PRDT_META_BACKUP: '0', ...extra }) as NodeJS.ProcessEnv

function cli(args: string[]): string {
  return execFileSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'), env: env(),
  })
}
function statusline(cols?: number): string[] {
  const e = env(cols ? { COLUMNS: String(cols) } : {})
  if (!cols) delete (e as Record<string, unknown>).COLUMNS
  return unwrap(execFileSync('bash', [STATUSLINE_SH], {
    input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8', env: e, timeout: subprocessTimeout('cli'),
  })).replace(/\n$/, '').split('\n')
}

function ticket(id: string, fm: { type?: string; status?: string; assignee?: string; deps?: string; extra?: string[] } = {}) {
  const dir = path.join(root, 'docs', 'tickets', 'v0.1')
  fs.mkdirSync(dir, { recursive: true })
  const lines = ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${fm.type ?? 'impl'}`,
    `status: ${fm.status ?? 'open'}`, `assignee: ${fm.assignee ?? 'developer'}`]
  if (fm.deps) lines.push(`deps: ${fm.deps}`)
  if (fm.extra) lines.push(...fm.extra)
  lines.push('created: 2026-10-15', '---', '', '## problem', '', 'x', '', '## acceptance', '', '- x', '')
  fs.writeFileSync(path.join(dir, `${id}.md`), lines.join('\n'))
}
const bundle = (id: string, name: string, deps: string, status = 'open') =>
  ticket(id, { type: 'ops', assignee: 'po', status, deps, extra: [`lane: ${name}`, ...(status === 'done' ? ['closed: 2026-10-20'] : [])] })
const laneRec = (id: string, bundles: string, status = 'open') =>
  ticket(id, { type: 'ops', assignee: 'po', status, extra: [`bundles: ${bundles}`] })

function setStage(stage: string) {
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, current_task: null, stage, version: 'v0.1' }))
}

/** The QA repro shape: lane 1 = finished 묶음 1, current 묶음 2 with a long name, later 묶음 3;
 *  lane 2 = one bundle. The current bundle carries a decision blocker, so the row has 다음 + 블로커. */
function plan() {
  ticket('T-001', { status: 'done' })
  ticket('T-002'); ticket('T-003'); ticket('T-004'); ticket('T-005')
  ticket('T-006', { type: 'decision', assignee: 'user' })
  ticket('T-007', { deps: '[T-006]' })
  bundle('T-010', '묶음 1 시작', '[T-001]', 'done')
  bundle('T-011', '묶음 2 오버라이드 정리와 상태줄 레인 줄 개선', '[T-002, T-003, T-007]')
  bundle('T-012', '묶음 3 마무리 검증', '[T-004]')
  bundle('T-013', '묶음 4 다른 레인', '[T-005]')
  laneRec('T-020', '[T-010, T-011, T-012]')
  laneRec('T-021', '[T-013]')
  setStage('build')
}

/** What a row SHOWS, as a set: ids, words, counts. `+N` folds and persona tags are presentation of
 *  the same id, so `T-002(developer)` counts as `T-002` and `+2` counts as nothing. */
function shown(row: string): Set<string> {
  return new Set(row.split(/[\s|]+/).filter(Boolean)
    .filter(t => !t.startsWith('+') && !t.includes('…'))
    .map(t => t.replace(/\(.*\)$/, '')))
}

beforeEach(() => {
  tmpRoot = fs.realpathSync(tmpDir('prdt-t1580-'))
  root = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  cli(['init', '--json', '--slug', 'proj', '--yes'])
  fs.rmSync(path.join(root, 'docs', 'tickets'), { recursive: true, force: true })
})
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('lane-record row width sweep (T-1580)', () => {
  test('a wider statusline never shows less of a lane-record row; 다음 survives at every width', () => {
    plan()
    const widths = [24, 32, 40, 48, 56, 60, 64, 72, 80, 90, 100, 110, 120, 140, 160, 200]
    const rows = widths.map(w => {
      const row = statusline(w).find(l => l.startsWith('레인1 :'))
      expect(row, `COLUMNS=${w}: no 레인1 row`).toBeDefined()
      return row as string
    })
    rows.forEach((r, i) => expect(r, `COLUMNS=${widths[i]}: ${r}`).toContain('다음 T-002'))
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const narrow = shown(rows[i]), wide = shown(rows[j])
        const lost = [...narrow].filter(t => !wide.has(t))
        expect(lost, `COLUMNS=${widths[j]} shows less than COLUMNS=${widths[i]}:\n  ${rows[j]}\n  ${rows[i]}`).toEqual([])
      }
    }
    // the widest row is the whole row: every bundle, the current one by name
    expect(rows[rows.length - 1]).toBe(
      '레인1 : 묶음 1 ✓ 2/2 → 묶음 2 오버라이드 정리와 상태줄 레인 줄 개선 0/5 → 묶음 3 0/2 | 다음 T-002(developer) | 블로커 T-006(결정사항)')
  })

  test('the current bundle by name stays whenever the old per-bundle row would have shown it', () => {
    plan()
    // 60 columns was the QA repro: the current bundle name was cut to `묶음 2 …`
    const row = statusline(60).find(l => l.startsWith('레인1 :')) as string
    expect(row).toContain('묶음 2 오버라이드 정리와 상태줄 레인 줄 개선 0/5')
    expect(row).not.toContain('…')
  })
})

describe.skipIf(!PYTHON3)('empty lane record (T-1580)', () => {
  function emptyFirst() {
    ticket('T-001'); ticket('T-002')
    bundle('T-010', '묶음 1 first', '[T-001]')
    bundle('T-011', '묶음 2 second', '[T-002]')
    laneRec('T-019', '[]')
    laneRec('T-020', '[T-010]')
    laneRec('T-021', '[T-011, T-999]')
    setStage('build')
  }

  test('schedule and statusline number lanes contiguously past an empty lane record', () => {
    emptyFirst()
    const out = cli(['schedule']).split('\n')
    expect(out).toContain('레인1')
    expect(out).toContain('레인2')
    expect(out).not.toContain('레인3')
    const r = statusline()
    expect(r.some(l => l.startsWith('레인1 : 묶음 1 first'))).toBe(true)
    expect(r.some(l => l.startsWith('레인2 : 묶음 2 second'))).toBe(true)
  })

  test('the doctor check names every lane record that holds no bundle record', () => {
    emptyFirst()
    laneRec('T-022', '[T-010]') // T-010 is already held by T-020 — T-022 draws nothing
    laneRec('T-023', '[]', 'dropped') // a dropped record is no lane record
    const hp = path.join(tmpRoot, 'h.py')
    fs.writeFileSync(hp, String.raw`
import json, sys, pathlib
from importlib.machinery import SourceFileLoader
import importlib.util
loader = SourceFileLoader('prdt_uut', sys.argv[1])
spec = importlib.util.spec_from_loader('prdt_uut', loader)
mod = importlib.util.module_from_spec(spec); loader.exec_module(mod)
rows = [r for r, _, _ in mod.scan_tickets(pathlib.Path(sys.argv[2]))]
print(json.dumps(mod.bundle_record_warnings(rows)))
`)
    const warns: string[] = JSON.parse(execFileSync('python3', [hp, PRDT_CLI, root], { encoding: 'utf8', env: env() }))
    const empty = warns.filter(w => w.includes('holds no bundle record'))
    expect(empty).toEqual([
      'bundles: T-019 holds no bundle record of v0.1 — it draws no lane, and the lanes after it are numbered without it; list its bundles or drop it',
      'bundles: T-022 holds no bundle record of v0.1 — it draws no lane, and the lanes after it are numbered without it; list its bundles or drop it',
    ])
  })
})
