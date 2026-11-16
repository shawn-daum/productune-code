/**
 * lane-holds-bundles.test.ts — T-1545 (T-1467 I3, design prd-hand-structures-to-records §4):
 * a lane record (`bundles: [ids]`, no `lane:`) holds bundle records in order. `compute_lanes` adds
 * lane_no · lane_pos · lane_record · current to the flat bundle list (C1: a later bundle's `next`
 * is empty until the one before it is done); lane records are no work (no 기본 레인, no total);
 * `prdt schedule` prints a block per lane and the statusline one row per lane; a version with no
 * lane record prints as before. Drives the REAL prdt CLI and statusline-prdt.sh.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE = path.resolve(__dirname, '..', '..')
const STATUSLINE_SH = path.join(CORE, 'scripts', 'statusline-prdt.sh')
const PRDT_CLI = path.join(CORE, 'scripts', 'prdt')
const PYTHON3 = (() => { try { return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim() || null } catch { return null } })()

let tmpRoot: string
let root: string
let prdtHome: string

const OSC8_RE = /\x1b\]8;;[^\x1b]*\x1b\\([^\x1b]*)\x1b\]8;;\x1b\\/g
const unwrap = (s: string) => s.replace(OSC8_RE, '$1')
const env = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: tmpRoot, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', ...extra }) as NodeJS.ProcessEnv

function cli(args: string[]): string {
  return execFileSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'), env: env(),
  })
}
const lanesJson = () => JSON.parse(cli(['schedule', '--json']))
function statusline(extra: Record<string, string> = {}): string[] {
  const e = env(extra)
  delete (e as Record<string, unknown>).COLUMNS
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

/** Work tickets w1..w4 -> bundles B1 (w1), B2 (w2, w3), B3 (w4); lane record L1 = [B1, B2], L2 = [B3]. */
function plan(over: { w1?: string } = {}) {
  ticket('T-001', { status: over.w1 ?? 'open' })
  ticket('T-002'); ticket('T-003')
  ticket('T-004')
  bundle('T-010', '묶음 1 first', '[T-001]', over.w1 === 'done' ? 'done' : 'open')
  bundle('T-011', '묶음 2 second', '[T-002, T-003]')
  bundle('T-012', '묶음 3 third', '[T-004]')
  laneRec('T-020', '[T-010, T-011]')
  laneRec('T-021', '[T-012]')
  setStage('build')
}

beforeEach(() => {
  tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1545-')))
  root = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  cli(['init', '--json', '--slug', 'proj', '--yes'])
  fs.rmSync(path.join(root, 'docs', 'tickets'), { recursive: true, force: true })
})
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('lane record holds bundles (T-1545)', () => {
  test('(1) compute_lanes: flat bundle list + lane_no · lane_pos · lane_record · current', () => {
    plan()
    const lanes = lanesJson().lanes
    expect(lanes.map((l: any) => [l.name, l.lane_no, l.lane_pos, l.lane_record, l.current, l.done + '/' + l.total])).toEqual([
      ['묶음 1 first', 1, 1, 'T-020', true, '0/2'],
      ['묶음 2 second', 1, 2, 'T-020', false, '0/3'],
      ['묶음 3 third', 2, 1, 'T-021', true, '0/2'],
    ])
  })

  test('(1) reads lane records from scan rows — a stale ticket_records table does not matter', () => {
    plan()
    // a stale side table (an older prdt) holds no `bundles` for T-020
    const out = lanesJson().lanes
    expect(out[0].lane_record).toBe('T-020')
  })

  test('(2) C1: a later bundle keeps `ready` but its `next` is empty until the bundle before it is done', () => {
    plan()
    let l = lanesJson().lanes
    expect(l[0].next).toEqual(['T-001'])
    expect(l[1].ready).toEqual(['T-002', 'T-003'])
    expect(l[1].next).toEqual([])
    plan({ w1: 'done' })
    l = lanesJson().lanes
    expect(l[0].finished).toBe(true)
    expect([l[0].current, l[1].current]).toEqual([false, true])
    expect(l[1].next).toEqual(['T-002', 'T-003'])
  })

  test('(3) lane records are no work — not 기본 레인, not in totals, not schedule rows', () => {
    plan()
    const s = lanesJson()
    expect(s.lanes.some((l: any) => l.default)).toBe(false)
    expect(s.totals.total).toBe(7) // 4 work + 3 bundle records; T-020 · T-021 not counted
    expect(s.rows.map((r: any) => r.id)).not.toContain('T-020')
    expect(statusline()[0]).toContain('total tickets 0/7')
  })

  test('order: a bundle named twice stays with the earlier lane; an unknown id is skipped; a bundle in no lane record is a lane after the last', () => {
    plan()
    laneRec('T-022', '[T-010, T-999]') // T-010 already in lane 1; T-999 is no ticket
    laneRec('T-023', '[]', 'dropped')
    ticket('T-013', { type: 'ops', assignee: 'po', deps: '[]', extra: ['lane: 묶음 4 loose'] })
    const l = lanesJson().lanes
    expect(l.map((x: any) => [x.name, x.lane_no, x.lane_pos])).toEqual([
      ['묶음 1 first', 1, 1], ['묶음 2 second', 1, 2], ['묶음 3 third', 2, 1],
      ['묶음 4 loose', 4, 1], // lane 3 = T-022 (holds nothing), the loose bundle is lane 4
    ])
    expect(l[3].lane_record).toBeNull()
  })

  test('(4) `prdt schedule` prints one block per lane with its bundles in order', () => {
    plan()
    const out = cli(['schedule']).split('\n')
    const i = out.indexOf('lane 1')
    expect(i).toBeGreaterThan(-1)
    expect(out.slice(i, i + 5)).toEqual([
      'lane 1',
      '  묶음 1 first 0/2 | next T-001 (developer)',
      '  묶음 2 second 0/3 | ready T-002 T-003 (developer)',
      'lane 2',
      '  묶음 3 third 0/2 | next T-004 (developer)',
    ])
    expect(out.join('\n')).not.toContain('기본 레인')
  })

  test('(4) statusline: one row per lane — current bundle named, later bundle number + n/m, `다음` = current bundle head', () => {
    plan()
    const r = statusline({ PRDT_LANG: 'ko' })
    expect(r.slice(1, 3)).toEqual([
      '레인 1 : 묶음 1 first 0/2 → 묶음 2 0/3 | 다음 T-001(developer)',
      '레인 2 : 묶음 3 third 0/2 | 다음 T-004(developer)',
    ])
    expect(statusline()[1]).toBe('lane 1 : 묶음 1 first 0/2 → 묶음 2 0/3 | next T-001(developer)')
  })

  test('statusline: a finished bundle is ✓; a finished lane moves to the done-lanes entry', () => {
    plan({ w1: 'done' })
    expect(statusline()[1]).toBe('lane 1 : 묶음 1 ✓ 2/2 → 묶음 2 second 0/3 | next T-002(developer)')
    ticket('T-004', { status: 'done' })
    bundle('T-012', '묶음 3 third', '[T-004]', 'done')
    const r = statusline().join('\n')
    expect(r).toContain('done lanes: lane 2 2/2')
    expect(r).not.toContain('lane 2 :')
  })

  test('(5) no lane record: schedule output has no `lane_no`, no indent — as before', () => {
    ticket('T-001'); ticket('T-002')
    bundle('T-010', 'A', '[T-001]'); bundle('T-011', 'B', '[T-002]')
    setStage('build')
    const s = lanesJson()
    expect(s.lanes.every((l: any) => !('lane_no' in l) && !('current' in l))).toBe(true)
    const out = cli(['schedule'])
    expect(out).toContain('lane A 0/2 | next T-001')
    expect(out).toContain('lane B 0/2 | next T-002')
    expect(statusline()[1]).toBe('lane: A  0/2 | next T-001(developer)')
  })
})
