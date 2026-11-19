/**
 * lane-naming.test.ts — T-1608: one lane naming rule on schedule, statusline and doctor.
 *   lane count 0–1 → 기본 (+ 자투리 when a 자투리 record exists); 2+ → 레인1 레인2 … (+ 자투리), no 기본 bucket;
 *   with a gate lane, an open version ticket in no lane and not in 자투리 → 「레인 미배정」 warning, in no lane's count.
 * Black-box over the REAL prdt CLI and statusline.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE, 'scripts', 'prdt')
const STATUSLINE_SH = path.join(CORE, 'scripts', 'statusline-prdt.sh')
const PYTHON3 = (() => { try { return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim() || null } catch { return null } })()

let tmpRoot: string
let root: string
let prdtHome: string

function run(args: string[]): { out: string; status: number } {
  try {
    const out = execFileSync('python3', [PRDT_CLI, ...args], {
      cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
      env: { ...process.env, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0' },
    })
    return { out, status: 0 }
  } catch (e: any) { return { out: (e.stdout ?? '') + (e.stderr ?? ''), status: e.status ?? 1 } }
}
const lanes = (): any[] => JSON.parse(run(['schedule', '--json']).out).lanes
const names = () => lanes().map((l) => l.name)
const text = () => run(['schedule']).out

function statusline(lang: 'ko' | 'en'): string {
  const e: Record<string, string | undefined> = { ...process.env, HOME: tmpRoot, PRDT_HOME: prdtHome, PRDT_LANG: lang, COLUMNS: undefined }
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k]
  return execFileSync('bash', [STATUSLINE_SH], {
    input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8', env: e as NodeJS.ProcessEnv, timeout: subprocessTimeout('cli'),
  }).replace(/\x1b\]8;;[^\x1b]*\x1b\\([^\x1b]*)\x1b\]8;;\x1b\\/g, '$1')
}

function ticket(id: string, fm: { status?: string; deps?: string; extra?: string[] } = {}) {
  const dir = path.join(root, 'docs', 'tickets', 'v0.1')
  fs.mkdirSync(dir, { recursive: true })
  const lines = ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, 'type: impl', `status: ${fm.status ?? 'open'}`, 'assignee: developer']
  if (fm.deps) lines.push(`deps: ${fm.deps}`)
  if (fm.extra) lines.push(...fm.extra)
  lines.push('created: 2026-10-15', '---', '', '## problem', '', 'x', '', '## acceptance', '', '- x', '')
  fs.writeFileSync(path.join(dir, `${id}.md`), lines.join('\n'))
}
const bundle = (id: string, name: string, deps: string, status = 'open') => ticket(id, { status, deps, extra: [`lane: ${name}`] })
const jatturi = (id: string, deps: string) => ticket(id, { deps, extra: ['lane: 자투리'] })
const laneRecord = (id: string, bundles: string) => ticket(id, { extra: [`bundles: [${bundles}]`] })

const tpl = fileTemplate('prdt-t1608-', (r) => {
  tmpRoot = fs.realpathSync(r)
  root = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  expect(run(['init', '--json', '--slug', 'proj', '--yes']).status).toBe(0)
  fs.rmSync(path.join(root, 'docs', 'tickets'), { recursive: true, force: true })
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, current_task: null, stage: 'build', version: 'v0.1' }))
})
afterAll(() => tpl.dispose())
beforeEach(() => {
  tmpRoot = fs.realpathSync(tpl.clone())
  root = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  fs.writeFileSync(path.join(root, 'docs', 'prd', 'PRD.md'), ['# PRD', '', '## v0.1 — test round', '', '#### alpha — item', '', 'a', ''].join('\n'))
})
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('T-1608 lane names', () => {
  test('0 lane records, no 자투리 → one lane 기본', () => {
    ticket('T-001'); ticket('T-002')
    expect(names()).toEqual(['기본'])
    expect(text()).toMatch(/^lane 기본 0\/2 — no lane record/m)
  })

  test('0 lane records, 자투리 record → 기본 / 자투리', () => {
    ticket('T-001'); ticket('T-002'); jatturi('T-003', '[T-002]')
    expect(names()).toEqual(['자투리', '기본'].sort((a, b) => (a === '자투리' ? 0 : 1) - (b === '자투리' ? 0 : 1)))
  })

  test('1 lane record, no 자투리 → the lane is 기본 (not 레인1), schedule head is 기본', () => {
    ticket('T-001'); bundle('T-002', 'Alpha', '[T-001]')
    expect(names()).toEqual(['기본'])
    expect(lanes()[0].record_name).toBe('Alpha')
    expect(text()).toMatch(/^기본 0\/2 \| next T-001/m)
    expect(text()).not.toContain('기본 레인')
  })

  test('1 lane record + 자투리 → 기본 / 자투리, nothing else', () => {
    ticket('T-001'); bundle('T-002', 'Alpha', '[T-001]'); ticket('T-003'); jatturi('T-004', '[T-003]')
    expect(names()).toEqual(['기본', '자투리'])
    expect(run(['schedule']).out).not.toContain('레인 미배정')
  })

  test('2 lane records → 레인1 레인2, no 기본 bucket', () => {
    ticket('T-001'); bundle('T-002', 'Alpha', '[T-001]'); ticket('T-003'); bundle('T-004', 'Beta', '[T-003]')
    expect(names()).toEqual(['레인1', '레인2'])
    expect(text()).toMatch(/^레인1 0\/2 \| next/m)
    expect(text()).toMatch(/^레인2 0\/2 \| next/m)
    expect(text()).not.toMatch(/기본/)
  })

  test('2 lane records + 자투리 → 레인1 레인2 / 자투리', () => {
    ticket('T-001'); bundle('T-002', 'A', '[T-001]'); ticket('T-003'); bundle('T-004', 'B', '[T-003]'); ticket('T-005'); jatturi('T-006', '[T-005]')
    expect(names()).toEqual(['레인1', '레인2', '자투리'])
  })

  test('lane records holding bundles: head per lane 레인1 / 레인2; one lane record → 기본', () => {
    bundle('T-001', 'Alpha', '[]'); bundle('T-002', 'Beta', '[]'); bundle('T-003', 'Gamma', '[]')
    laneRecord('T-004', 'T-001, T-002'); laneRecord('T-005', 'T-003')
    expect(lanes().map((l) => l.lane_name)).toEqual(['레인1', '레인1', '레인2'])
    expect(text()).toMatch(/^레인1$/m)
    fs.rmSync(path.join(root, 'docs', 'tickets', 'v0.1', 'T-005.md'))
    bundle('T-003', 'Gamma', '[]')
    expect(new Set(lanes().filter((l) => l.lane_no === 1).map((l) => l.lane_name))).toEqual(new Set(['레인1']))
    fs.rmSync(path.join(root, 'docs', 'tickets', 'v0.1', 'T-003.md'))
    expect(new Set(lanes().map((l) => l.lane_name))).toEqual(new Set(['기본']))
    expect(text()).toMatch(/^기본$/m)
  })
})

describe.skipIf(!PYTHON3)('T-1608 레인 미배정 warning', () => {
  function two() { ticket('T-001'); bundle('T-002', 'A', '[T-001]'); ticket('T-003'); bundle('T-004', 'B', '[T-003]') }

  test('2+ lanes: an open ticket in no lane and not in 자투리 is warned by id, counted in no lane', () => {
    two(); ticket('T-010')
    expect(names()).toEqual(['레인1', '레인2'])
    expect(lanes().every((l) => !l.tickets.includes('T-010'))).toBe(true)
    expect(JSON.parse(run(['schedule', '--json']).out).unassigned).toEqual(['T-010'])
    const t = text()
    expect(t).toMatch(/^warning: 레인 미배정 1 open ticket\(s\).*T-010/m)
    expect(t).not.toMatch(/outside the lanes/)
    expect(t).not.toContain('기본')
  })

  test('a 자투리 ticket, a done ticket and a version with no lane are never warned', () => {
    two(); ticket('T-010'); jatturi('T-011', '[T-010]'); ticket('T-012', { status: 'done' })
    expect(JSON.parse(run(['schedule', '--json']).out).unassigned).toBeUndefined()
    expect(text()).not.toContain('레인 미배정')
  })

  test('doctor names the unassigned ticket', () => {
    two(); ticket('T-010')
    const d = run(['doctor']).out
    expect(d).toMatch(/레인 미배정 T-010/)
  })

  test('statusline: ko row 레인 미배정 N with the id; lane rows are 레인1 레인2, no 기본 row', () => {
    two(); ticket('T-010')
    const ko = statusline('ko')
    expect(ko).toMatch(/^레인: 레인1 {2}0\/2/m)
    expect(ko).toMatch(/^레인: 레인2 {2}0\/2/m)
    expect(ko).toMatch(/^레인 미배정 1 \| T-010$/m)
    expect(ko).not.toContain('기본')
    expect(statusline('en')).toMatch(/^unassigned 1 \| T-010$/m)
  })

  test('statusline: 1 lane → 레인: 기본, no 기본 레인', () => {
    ticket('T-001'); bundle('T-002', 'A', '[T-001]')
    const ko = statusline('ko')
    expect(ko).toMatch(/^레인: 기본 {2}0\/2/m)
    expect(ko).not.toContain('기본 레인')
  })
})
