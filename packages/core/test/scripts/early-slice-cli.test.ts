/**
 * early-slice-cli.test.ts — T-1720 CLI call site: `prdt schedule` text carries the 「먼저 써 보기」 line and lane cell
 * (screen set T-1719 screen 2), and no 「먼저 배포」 line for the old public-patch record. Helpers as early-slice-row.test.ts.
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

function plan(extra: string[] = ['try: install'], status = 'open') {
  ticket('v0.1', 'T-002', { status: 'done', extra: ['closed: 2026-11-01'] })
  ticket('v0.1', 'T-003')
  ticket('v0.1', 'T-004')
  ticket('v0.1', 'T-020', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004]', extra: ['lane: 묶음 1 one'] })
  ticket('v0.1', 'T-010', { type: 'ops', assignee: 'po', status, deps: '[T-002, T-003, T-004]', extra })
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

function schedText(lang: string): string {
  return execFileSync('python3', [PRDT_CLI, 'schedule'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    env: { ...env(), PRDT_LANG: lang },
  })
}

describe.skipIf(!PYTHON3)('`prdt schedule` prints the 「먼저 써 보기」 line (T-1720 call site)', () => {
  const BEFORE = '먼저 써 보기 이 기기 설치 · T-010 · 써 볼 티켓 1/3 (T-002 완료 · T-003 열림 · T-004 열림) · 써 보기 전'

  test('ko and en: the line and the lane cell appear in the CLI text, each in the CLI language (T-1731)', () => {
    plan()
    const ko = schedText('ko')
    expect(ko.split('\n')).toContain(BEFORE)
    expect(ko).toContain('먼저 써 보기 이 기기 설치: T-002 · T-003 · T-004')
    expect(ko).not.toContain('먼저 배포')
    const en = schedText('en')
    expect(en.split('\n')).toContain(
      'Try first (Install on this machine) · T-010 · Tickets to try 1/3 (T-002 done · T-003 open · T-004 open) · Not tried yet')
    expect(en).toContain('Try first (Install on this machine): T-002 · T-003 · T-004')
    expect(en).not.toMatch(/써 보기|설치|완료|열림/)
  })

  test('done record → the tried line (ko + en)', () => {
    plan(['try: install', 'closed: 2026-12-09'], 'done')
    expect(schedText('ko').split('\n')).toContain('먼저 써 보기 이 기기 설치 · 이 기기에 설치됨 12-09 · T-010 완료 기준 측정 시작')
    expect(schedText('en').split('\n')).toContain(
      'Try first (Install on this machine) · Installed on this machine 12-09 · Measuring T-010 against its acceptance')
  })

  test('the old public-patch record (ops in an earlier version folder) prints no 먼저 line', () => {
    plan([])
    ticket('v0.0.1', 'T-011', { type: 'ops', assignee: 'po', deps: '[T-002, T-003, T-004]', extra: ['prd_item: v0.1#alpha'] })
    const out = schedText('ko')
    expect(out).not.toContain('먼저 배포')
    expect(out).not.toContain('먼저 써 보기')
  })
})
