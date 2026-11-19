/**
 * gate-met-date.test.ts — T-1544 (T-1467 I2, design prd-hand-structures-to-records §1 · §5):
 * the gate-met date comes from the bundle records. A bundle's date = its `closed:`; a lane's date =
 * the latest `closed:` of its bundles; the version's date = the latest of all. The build-stage signal
 * carries that date; `prdt schedule` `lanes done:` carries each lane's. A done bundle record without
 * a usable `closed:` → `?` in the date slot (the signal still fires). A version with no bundle record
 * (PRD 합격선 table lanes) → no date anywhere, as before. Drives the REAL prdt CLI.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { cloneTree } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const PRDT_CLI = path.join(path.resolve(__dirname, '..', '..'), 'scripts', 'prdt')
const PYTHON3 = (() => { try { return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim() || null } catch { return null } })()

let tmpRoot: string
let projectDir: string
let prdtHome: string
let templateRoot: string

function run(args: string[], tier: 'cli' | 'doctor' = 'cli'): string {
  try {
    return execFileSync('python3', [PRDT_CLI, ...args], {
      cwd: projectDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout(tier),
      env: { ...process.env, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0' },
    })
  } catch (e: any) {
    return (e.stdout ?? '') + (e.stderr ?? '')
  }
}

function ticket(id: string, fm: { type?: string; status?: string; assignee?: string; deps?: string; extra?: string[]; body?: string } = {}) {
  const dir = path.join(projectDir, 'docs', 'tickets', 'v0.1')
  fs.mkdirSync(dir, { recursive: true })
  const lines = ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${fm.type ?? 'impl'}`,
    `status: ${fm.status ?? 'open'}`, `assignee: ${fm.assignee ?? 'developer'}`]
  if (fm.deps) lines.push(`deps: ${fm.deps}`)
  if (fm.extra) lines.push(...fm.extra)
  lines.push('created: 2026-10-15', '---', '', '## problem', '', fm.body ?? 'x', '', '## acceptance', '', '- x', '')
  fs.writeFileSync(path.join(dir, `${id}.md`), lines.join('\n'))
}
/** A bundle record; `closed` undefined → no `closed:` line. */
const bundle = (id: string, name: string, deps: string, status: string, closed?: string) =>
  ticket(id, { type: 'ops', assignee: 'po', status, deps, extra: [`lane: ${name}`, ...(closed ? [`closed: ${closed}`] : [])] })
const laneRec = (id: string, bundles: string) => ticket(id, { type: 'ops', assignee: 'po', extra: [`bundles: ${bundles}`] })

function writePrd(gateRows: string[]) {
  const table = gateRows.length === 0 ? [] : ['### 합격선', '', '| 항목 | 문언 |', '|:--|:--|', ...gateRows, '']
  fs.writeFileSync(path.join(projectDir, 'docs', 'prd', 'PRD.md'), ['# PRD', '', '## v0.1 — test round', '', ...table, '#### alpha — item', '', 'a', ''].join('\n'))
}

function setStage(stage: string) {
  const p = path.join(projectDir, '.prdt', 'po-state.json')
  const st = JSON.parse(fs.readFileSync(p, 'utf-8'))
  st.stage = stage
  st.version = 'v0.1'
  fs.writeFileSync(p, JSON.stringify(st))
}

const lanesDone = (out: string) => (out.match(/^lanes done: .*$/m) ?? [''])[0]

beforeAll(() => {
  if (!PYTHON3) return
  templateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-gate-date-tpl-'))
  projectDir = path.join(templateRoot, 'proj')
  prdtHome = path.join(templateRoot, 'home')
  fs.mkdirSync(path.join(projectDir, 'docs', 'prd'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  run(['init', '--json', '--slug', 'proj', '--yes'])
  fs.rmSync(path.join(projectDir, 'docs', 'tickets'), { recursive: true, force: true })
})
afterAll(() => { if (templateRoot) fs.rmSync(templateRoot, { recursive: true, force: true }) })
beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-gate-date-'))
  projectDir = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  if (PYTHON3) cloneTree(templateRoot, tmpRoot)
  else fs.mkdirSync(projectDir, { recursive: true })
  writePrd([])
})
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('gate-met date from the bundle records (T-1544)', () => {
  test('signal: every bundle done → `gate met <latest closed>`', () => {
    ticket('T-001', { status: 'done' }); ticket('T-002', { status: 'done' })
    bundle('T-010', 'B1', '[T-001]', 'done', '2026-10-21')
    bundle('T-011', 'B2', '[T-002]', 'done', '2026-10-19')
    setStage('build')
    expect(run(['doctor'], 'doctor')).toMatch(/stage: v0\.1 gate met 2026-10-21 at stage=build — consider Ship entry/)
  })

  test('signal: a done bundle without `closed:` → `gate met ?`, still raised', () => {
    ticket('T-001', { status: 'done' }); ticket('T-002', { status: 'done' })
    bundle('T-010', 'B1', '[T-001]', 'done', '2026-10-21')
    bundle('T-011', 'B2', '[T-002]', 'done')
    setStage('build')
    expect(run(['doctor'], 'doctor')).toMatch(/stage: v0\.1 gate met \? at stage=build — consider Ship entry/)
  })

  test('§5: 합격선 table lanes, no bundle record → the signal carries no date (as before)', () => {
    const gate = 'docs/artifacts/v0.1/a.md'
    writePrd([`| **합격선** | **레인 A · \`${gate}\` 가 있다** |`])
    ticket('T-001', { status: 'done', body: `Produces \`${gate}\`.` })
    setStage('build')
    const out = run(['doctor'], 'doctor')
    expect(out).toMatch(/stage: v0\.1 gate met at stage=build — consider Ship entry/)
    expect(out).not.toMatch(/gate met (\d|\?)/)
  })

  test('schedule, no lane record: each finished bundle shows its `closed:`; `?` when missing; an unfinished one is not listed', () => {
    ticket('T-001', { status: 'done' }); ticket('T-002', { status: 'done' }); ticket('T-003')
    bundle('T-010', 'B1', '[T-001]', 'done', '2026-10-21')
    bundle('T-011', 'B2', '[T-002]', 'done')
    bundle('T-012', 'B3', '[T-003]', 'open')
    expect(lanesDone(run(['schedule']))).toBe('lanes done: 레인1 2/2 2026-10-21 · 레인2 2/2 ?')
  })

  test('schedule, lane records: a finished lane shows the latest `closed:` of its bundles', () => {
    ticket('T-001', { status: 'done' }); ticket('T-002', { status: 'done' }); ticket('T-003', { status: 'done' })
    bundle('T-010', 'B1', '[T-001]', 'done', '2026-10-22')
    bundle('T-011', 'B2', '[T-002]', 'done', '2026-10-20')
    bundle('T-012', 'B3', '[T-003]', 'done')
    laneRec('T-020', '[T-010, T-011]')
    laneRec('T-021', '[T-012]')
    expect(lanesDone(run(['schedule']))).toBe('lanes done: 레인1 4/4 2026-10-22 · 레인2 2/2 ?')
  })

  test('§5: schedule over 합격선 table lanes keeps `lanes done:` without a date', () => {
    const gate = 'docs/artifacts/v0.1/a.md'
    writePrd([`| **합격선** | **레인 A · \`${gate}\` 가 있다** |`])
    ticket('T-001', { status: 'done', body: `Produces \`${gate}\`.` })
    expect(lanesDone(run(['schedule']))).toBe('lanes done: 기본 1/1') // T-1608: one lane is 기본, the PRD row's name is not shown
  })
})
