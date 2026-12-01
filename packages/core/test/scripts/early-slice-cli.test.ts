/**
 * early-slice-cli.test.ts — T-1567 CLI call site: `prdt schedule` text carries the early-slice line.
 * (helpers copied from early-slice-row.test.ts)
 * was: early-slice-row.test.ts — T-1567 (deploy design I6, T-1511 = X1): a 「먼저」 slice is a `type: ops`
 * ticket in another version folder (the patch folder) whose `deps` sit in the current version folder
 * (or, after the slice tickets moved to the patch folder, whose `prd_item` names the current version).
 * `compute_schedule` carries it as `early`, puts an open slice's deps first in the rank order
 * (`first pick`), and marks the slice tickets on their lane (`early: {id: patch version}`);
 * `early_slice_lines` is the one-line text. Design SoT:
 * docs/productune/artifacts/v1.17/deploy-target-and-version-boundary.md §4.1 · §4.2 · §6 I6.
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
 * v0.1 work: T-002 done · T-003 · T-004 (slice) and T-005 → T-006 (a two-step chain: slack 0, ranks first
 * without the slice). Lane record T-020 holds all of it. Slice record: v0.0.1/T-010 ops, deps T-002..T-004.
 */
function plan() {
  ticket('v0.1', 'T-002', { status: 'done', extra: ['closed: 2026-11-01'] })
  ticket('v0.1', 'T-003')
  ticket('v0.1', 'T-004')
  ticket('v0.1', 'T-005')
  ticket('v0.1', 'T-006', { deps: '[T-005]' })
  ticket('v0.1', 'T-020', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004, T-005, T-006]', extra: ['lane: 묶음 1 one'] })
  ticket('v0.0.1', 'T-010', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004]', extra: ['prd_item: v0.1#alpha'] })
}

beforeEach(() => {
  tmpRoot = fs.realpathSync(tmpDir('prdt-t1567-'))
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


function schedText(lang: string): string {
  return execFileSync('python3', [PRDT_CLI, 'schedule'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    env: { ...env(), PRDT_LANG: lang },
  })
}

function deployed(closed: string | null) {
  ticket('v0.1', 'T-005')
  ticket('v0.1', 'T-006', { deps: '[T-005]' })
  for (const id of ['T-002', 'T-003', 'T-004']) ticket('v0.0.1', id, { status: 'done', extra: ['closed: 2026-11-12'] })
  ticket('v0.1', 'T-020', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004, T-005, T-006]', extra: ['lane: 묶음 1 one'] })
  ticket('v0.0.1', 'T-011', { type: 'decision', assignee: 'user', status: 'done', extra: ['place: deploy', ...(closed ? [`closed: ${closed}`] : [])] })
  ticket('v0.0.1', 'T-010', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004, T-011]', extra: ['prd_item: v0.1#alpha'] })
}

describe.skipIf(!PYTHON3)('`prdt schedule` prints the 「먼저」 slice line (T-1567 call site)', () => {
  const BEFORE = '먼저 배포 v0.0.1 · T-010 · 선행 티켓 1/3 완료 (T-002 완료 · T-003 열림 · T-004 열림) · 배포 전'

  test('ko: the slice line and the lane cell appear in the CLI text', () => {
    plan()
    const out = schedText('ko')
    expect(out.split('\n')).toContain(BEFORE)
    expect(out).toContain('먼저 배포 v0.0.1: T-002 · T-003 · T-004')
  })

  test('en: same line under PRDT_LANG=en', () => {
    plan()
    expect(schedText('en').split('\n')).toContain(BEFORE)
  })

  test('no-date: deploy decision closed without a day → 배포됨; with a day → 배포 <day>', () => {
    deployed(null)
    expect(schedText('en').split('\n')).toContain('먼저 배포 v0.0.1 · 배포됨 · T-010 완료 기준 측정 시작')
    fs.rmSync(path.join(root, 'docs', 'tickets'), { recursive: true, force: true })
    deployed('2026-11-13')
    expect(schedText('ko').split('\n')).toContain('먼저 배포 v0.0.1 · 배포 2026-11-13 · T-010 완료 기준 측정 시작')
  })

  test('no slice record: no 먼저 line', () => {
    plan()
    fs.rmSync(path.join(root, 'docs', 'tickets', 'v0.0.1'), { recursive: true })
    expect(schedText('ko')).not.toContain('먼저 배포')
  })
})
