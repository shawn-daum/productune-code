/**
 * tickets-new-lane.test.ts — T-1734: in a version with 2+ `lane:` records (자투리 included),
 * — and, PO 2026-12-03, in any version with a gate lane (the 레인 미배정 condition) —
 * `prdt tickets new` makes a work ticket name its lane (`--lane <record id | name | 자투리>`) or writes
 * nothing; with one it appends the new id to that record's `deps`, so no 「레인 미배정」 is born.
 * `lane_pick` (the suggestion) is called directly; the CLI is spawned for exit code · writes.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE, 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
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

const DIR = () => path.join(root, 'docs', 'tickets', 'v0.1')
function ticket(id: string, fm: { type?: string; deps?: string; extra?: string[] } = {}) {
  fs.mkdirSync(DIR(), { recursive: true })
  const lines = ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${fm.type ?? 'impl'}`, 'status: open', 'assignee: developer']
  if (fm.deps) lines.push(`deps: ${fm.deps}`)
  if (fm.extra) lines.push(...fm.extra)
  lines.push('created: 2026-10-15', '---', '', '## problem', '', 'x', '', '## acceptance', '', '- x', '')
  fs.writeFileSync(path.join(DIR(), `${id}.md`), lines.join('\n'))
}
const bundle = (id: string, name: string, deps: string) => ticket(id, { deps, extra: [`lane: ${name}`] })
const jatturi = (id: string, deps: string) => ticket(id, { deps, extra: ['lane: 자투리'] })
const depsOf = (id: string) => (fs.readFileSync(path.join(DIR(), `${id}.md`), 'utf8').match(/^deps: (.*)$/m) ?? [])[1]
const exists = (id: string) => fs.existsSync(path.join(DIR(), `${id}.md`))
const unassigned = () => JSON.parse(run(['schedule', '--json']).out).unassigned

/** `lane_pick` over the fixture, loaded the way prdt loads it (SourceFileLoader). */
function lanePick(hints: string[]): { choices: [string, string][]; suggested: string | null; required: boolean } {
  const py = [
    'import sys, json',
    `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})`,
    'from importlib.machinery import SourceFileLoader',
    `m = SourceFileLoader('prdt_lanes', ${JSON.stringify(path.join(SCRIPTS, 'prdt_lanes.py'))}).load_module()`,
    `root = ${JSON.stringify(root)}`,
    'c, s, q = m.lane_pick(root, m._schedule_tickets(root), {}, None, "v0.1", json.loads(sys.argv[1]))',
    'print(json.dumps({"choices": c, "suggested": s, "required": q}))',
  ].join('\n')
  return JSON.parse(execFileSync('python3', ['-c', py, JSON.stringify(hints)], { encoding: 'utf8', timeout: subprocessTimeout('cli') }))
}

const tpl = fileTemplate('prdt-t1734-', (r) => {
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

// T-001 in Alpha (T-002), T-003 in Beta (T-004), T-005 in 자투리 (T-006)
function twoLanes() {
  ticket('T-001'); bundle('T-002', 'Alpha', '[T-001]')
  ticket('T-003'); bundle('T-004', 'Beta', '[T-003]')
  ticket('T-005'); jatturi('T-006', '[T-005]')
}

describe.skipIf(!PYTHON3)('T-1734 tickets new picks a lane', () => {
  test('lane_pick: choices in ticket order; one agreeing lane is suggested, disagreement or none is not', () => {
    twoLanes()
    const all = lanePick([])
    expect(all.choices).toEqual([['T-002', 'Alpha'], ['T-004', 'Beta'], ['T-006', '자투리']])
    expect(all.suggested).toBeNull()
    expect(lanePick(['T-001']).suggested).toBe('T-002')
    expect(lanePick(['T-005']).suggested).toBe('T-006')
    expect(lanePick(['T-001', 'T-999']).suggested).toBe('T-002')   // an id in no lane does not disagree
    expect(lanePick(['T-001', 'T-003']).suggested).toBeNull()
  })

  test('2+ records, no --lane → nothing written, lanes and 자투리 named; --deps adds the suggestion', () => {
    twoLanes()
    const r = run(['tickets', 'new', '--type', 'impl', '--slug', 'new-one'])
    expect(r.status).not.toBe(0)
    expect(r.out).toContain('T-002 (Alpha), T-004 (Beta), T-006 (자투리)')
    expect(r.out).not.toContain('suggested')
    expect(exists('T-007')).toBe(false)
    const s = run(['tickets', 'new', '--type', 'impl', '--slug', 'new-one', '--deps', 'T-003'])
    expect(s.status).not.toBe(0)
    expect(s.out).toContain('suggested: --lane T-004')
    expect(exists('T-007')).toBe(false)
  })

  test('replay (T-1731 / T-1733, 2026-12-02): before, a new ticket is 레인 미배정; with --lane none is', () => {
    twoLanes()
    ticket('T-007')                                   // the old path: a ticket opened, no lane written
    expect(unassigned()).toEqual(['T-007'])
    fs.rmSync(path.join(DIR(), 'T-007.md'))
    expect(run(['tickets', 'new', '--type', 'design', '--slug', 'a', '--deps', 'T-001', '--lane', 'T-002']).status).toBe(0)
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'b', '--lane', '자투리']).status).toBe(0)
    expect(depsOf('T-002')).toBe('[T-001, T-007]')
    expect(depsOf('T-006')).toBe('[T-005, T-008]')
    expect(unassigned()).toBeUndefined()
  })

  test('--lane by name; an unknown lane writes nothing', () => {
    twoLanes()
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'a', '--lane', 'Beta']).status).toBe(0)
    expect(depsOf('T-004')).toBe('[T-003, T-007]')
    const r = run(['tickets', 'new', '--type', 'impl', '--slug', 'b', '--lane', 'Gamma'])
    expect(r.status).not.toBe(0)
    expect(r.out).toContain('--lane Gamma is no lane record of v0.1')
    expect(exists('T-008')).toBe(false)
  })

  test('a decision ticket needs no lane (it follows the work ticket waiting on it, T-1662)', () => {
    twoLanes()
    expect(run(['tickets', 'new', '--type', 'decision', '--slug', 'd']).status).toBe(0)
    expect(exists('T-007')).toBe(true)
    // `--options` on a work ticket: the work ticket picks; the opened decision rides in its deps
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'w', '--options', '--lane', 'T-002']).status).toBe(0)
    expect(depsOf('T-002')).toBe('[T-001, T-008]')
    expect(unassigned()).toBeUndefined()
  })

  test('1 gate lane record, no 자투리: schedule names a lane-less ticket 레인 미배정, so --lane is required', () => {
    ticket('T-001'); bundle('T-002', 'Alpha', '[T-001]')
    ticket('T-003')
    expect(unassigned()).toEqual(['T-003'])
    fs.rmSync(path.join(DIR(), 'T-003.md'))
    expect(lanePick([]).required).toBe(true)
    const r = run(['tickets', 'new', '--type', 'impl', '--slug', 'a'])
    expect(r.status).not.toBe(0)
    expect(r.out).toContain('T-002 (Alpha)')
    expect(exists('T-003')).toBe(false)
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'a', '--lane', 'Alpha']).status).toBe(0)
    expect(depsOf('T-002')).toBe('[T-001, T-003]')
    expect(unassigned()).toBeUndefined()
  })

  test('no gate lane (no record, or a 자투리 record only): unchanged, no prompt, no write', () => {
    ticket('T-001')
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'a']).status).toBe(0)
    jatturi('T-003', '[T-001]')
    expect(lanePick([]).required).toBe(false)
    expect(run(['tickets', 'new', '--type', 'impl', '--slug', 'b']).status).toBe(0)
    expect(exists('T-004')).toBe(true)
    expect(depsOf('T-003')).toBe('[T-001]')
    expect(unassigned()).toBeUndefined()
  })
})
