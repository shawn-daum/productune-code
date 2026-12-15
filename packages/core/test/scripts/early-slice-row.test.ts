/**
 * early-slice-row.test.ts — T-1720 (T-1700 supersedes T-1567's X1 shape): a 「먼저 써 보기」 piece is a `type: ops`
 * ticket in the OPEN version's own folder carrying `try: install|local|staging`, its `deps` the tickets to try.
 * `compute_schedule` carries it as `early`, puts an open record's deps first (`first pick`) and marks them on their
 * lane (`early: {id: path}`); `early_slice_lines` / `early_lane_cell` are the text (screen set T-1719 screen 2).
 * The old public-patch record (an ops ticket in an earlier version folder) is no longer a row.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE, 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const PYTHON3 = (() => { try { return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim() || null } catch { return null } })()

let tmpRoot: string
let root: string
let prdtHome: string

const env = () => ({ ...process.env, HOME: tmpRoot, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0' }) as NodeJS.ProcessEnv

function cli(args: string[]): string {
  return execFileSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'), env: env(),
  })
}

/** compute_schedule + early_slice_lines straight from the module (the text renderer in prdt_cli is not this ticket's file). */
function sched(): { s: any; lines: string[]; cells: Record<string, string> } {
  const code = 'import sys,json\nsys.path.insert(0,sys.argv[2])\nimport prdt_lanes as m\n'
    + 's=m.compute_schedule(sys.argv[1])\nprint(json.dumps({"s":s,"lines":m.early_slice_lines(s, str),'
    + '"cells":{l["name"]:m.early_lane_cell(l, str) for l in s["lanes"]}}, ensure_ascii=False))'
  return JSON.parse(execFileSync('python3', ['-I', '-c', code, root, SCRIPTS], {
    cwd: root, encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli'),
  }))
}

function ticket(version: string, id: string, fm: { type?: string; status?: string; assignee?: string; deps?: string; extra?: string[] } = {}) {
  const dir = path.join(root, 'docs', 'tickets', version)
  fs.mkdirSync(dir, { recursive: true })
  const lines = ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${fm.type ?? 'impl'}`,
    `status: ${fm.status ?? 'open'}`, `assignee: ${fm.assignee ?? 'developer'}`]
  if (fm.deps) lines.push(`deps: ${fm.deps}`)
  if (fm.extra) lines.push(...fm.extra)
  lines.push('created: 2026-10-15', '---', '', '## problem', '', 'x', '', '## acceptance', '', '- x', '')
  fs.writeFileSync(path.join(dir, `${id}.md`), lines.join('\n'))
}

/**
 * v0.1 work: T-002 done · T-003 · T-004 (to try) and T-005 → T-006 (a two-step chain: slack 0, ranks first
 * without the record). Lane record T-020 holds all of it. Record: v0.1/T-010 ops, try install, deps T-002..T-004.
 */
function plan(tryPath = 'install', status = 'open', extra: string[] = []) {
  ticket('v0.1', 'T-002', { status: 'done', extra: ['closed: 2026-11-01'] })
  ticket('v0.1', 'T-003')
  ticket('v0.1', 'T-004')
  ticket('v0.1', 'T-005')
  ticket('v0.1', 'T-006', { deps: '[T-005]' })
  ticket('v0.1', 'T-020', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004, T-005, T-006]', extra: ['lane: 묶음 1 one'] })
  ticket('v0.1', 'T-010', { type: 'ops', assignee: 'po', status, deps: '[T-002, T-003, T-004]', extra: [`try: ${tryPath}`, ...extra] })
}

beforeEach(() => {
  tmpRoot = fs.realpathSync(tmpDir('prdt-t1720-'))
  root = path.join(tmpRoot, 'proj')
  prdtHome = path.join(tmpRoot, 'home')
  fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  cli(['init', '--json', '--slug', 'proj', '--yes'])
  fs.rmSync(path.join(root, 'docs', 'tickets'), { recursive: true, force: true })
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, current_task: null, stage: 'build', version: 'v0.1' }))
})
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

describe.skipIf(!PYTHON3)('「먼저 써 보기」 row (T-1720)', () => {
  test('before trying: one `early` entry and the line 먼저 써 보기 <path> · <ops> · 써 볼 티켓 n/m (…) · 써 보기 전', () => {
    plan()
    const { s, lines } = sched()
    expect(s.early).toEqual([{
      ticket: 'T-010', path: 'install', status: 'open', done: 1, total: 3, tried: null,
      deps: [{ id: 'T-002', status: 'done', version: 'v0.1' }, { id: 'T-003', status: 'open', version: 'v0.1' },
        { id: 'T-004', status: 'open', version: 'v0.1' }],
    }])
    expect(lines).toEqual(['먼저 써 보기 이 기기 설치 · T-010 · 써 볼 티켓 1/3 (T-002 완료 · T-003 열림 · T-004 열림) · 써 보기 전'])
  })

  test('first pick: an open record\'s ready deps rank first; the lane cell names the path', () => {
    plan()
    const { s, cells } = sched()
    const ready = s.rows.filter((r: any) => r.state === 'ready').sort((a: any, b: any) => a.rank - b.rank)
    expect(ready.map((r: any) => r.id)).toEqual(['T-003', 'T-004', 'T-005'])
    expect(ready[0].early).toBe('install')
    const lane = s.lanes.find((l: any) => l.name === '기본')
    expect(lane.early).toEqual({ 'T-002': 'install', 'T-003': 'install', 'T-004': 'install' })
    expect(cells['기본']).toBe('먼저 써 보기 이 기기 설치: T-002 · T-003 · T-004')
  })

  test('done: the tried line per path, day as MM-DD (none → no day); a done record no longer reorders', () => {
    plan('install', 'done', ['closed: 2026-12-09'])
    let r = sched()
    expect(r.lines).toEqual(['먼저 써 보기 이 기기 설치 · 이 기기에 설치됨 12-09 · T-010 완료 기준 측정 시작'])
    expect(r.s.rows.filter((x: any) => x.state === 'ready').sort((a: any, b: any) => a.rank - b.rank)[0].id).toBe('T-005')
    plan('local', 'done')
    expect(sched().lines).toEqual(['먼저 써 보기 dev 로컬 테스트 · dev 로컬 테스트함 · T-010 완료 기준 측정 시작'])
    plan('staging', 'done', ['closed: 2026-12-10'])
    expect(sched().lines).toEqual(['먼저 써 보기 staging에 올리기 · staging에 올림 12-10 · T-010 완료 기준 측정 시작'])
  })

  test('not a record: the old X1 public-patch record, no `try:`, an unknown path, another version folder, dropped', () => {
    plan()
    fs.rmSync(path.join(root, 'docs', 'tickets', 'v0.1', 'T-010.md'))
    ticket('v0.0.1', 'T-030', { type: 'ops', assignee: 'po', deps: '[T-003]', extra: ['prd_item: v0.1#alpha'] })  // X1 shape
    ticket('v0.0.1', 'T-031', { type: 'ops', assignee: 'po', deps: '[T-003]', extra: ['try: install'] })
    ticket('v0.1', 'T-032', { type: 'ops', assignee: 'po', deps: '[T-003]' })
    ticket('v0.1', 'T-033', { type: 'ops', assignee: 'po', deps: '[T-003]', extra: ['try: prod'] })
    ticket('v0.1', 'T-034', { type: 'impl', deps: '[T-003]', extra: ['try: install'] })
    ticket('v0.1', 'T-035', { type: 'ops', assignee: 'po', status: 'dropped', deps: '[T-003]', extra: ['try: install'] })
    ticket('v0.2', 'T-036', { type: 'ops', assignee: 'po', deps: '[T-003]', extra: ['try: install'] })
    const { s, lines } = sched()
    expect(s).not.toHaveProperty('early')
    expect(lines).toEqual([])
    for (const r of s.rows) expect(r).not.toHaveProperty('early')
    for (const l of s.lanes) expect(l).not.toHaveProperty('early')
  })
})
