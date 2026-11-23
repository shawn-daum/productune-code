/**
 * statusline-update-segment.test.ts — T-1615 (design table ① P1,
 * docs/productune/artifacts/v1.17/update-nudge-c.html).
 *
 * The statusline's last row (`dec … | req …`) ends with a `prdt …` segment read
 * from the T-1614 cache `~/.prdt/update-state.json` (UPDATE_STATE_SHAPE):
 *   new     → `prdt v1.16.4 있음 · prdt update`
 *   norepo  → `prdt 업데이트 확인 불가 · 저장소 경로 없음`
 *   failed  → `prdt 업데이트 확인 불가 · 마지막 확인 11-17` (last good check > 3 days old)
 *   else    → nothing.
 * The decision is `update_notice` (prdt_cli.py). The statusline embeds a copy so a
 * tick reads one JSON file and imports nothing; the parity block pins the copy to
 * the CLI's function over the T-1614 table ④ cases.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const STATUSLINE_SH = path.join(SCRIPTS, 'statusline-prdt.sh')
const PRDT_CLI_PY = path.join(SCRIPTS, 'prdt_cli.py')
const hasPy = (() => { try { execFileSync('python3', ['-c', 'pass']); return true } catch { return false } })()

let tmpRoot: string
let root: string
beforeAll(() => {
  tmpRoot = fs.realpathSync(tmpDir('prdt-t1615-'))
  root = path.join(tmpRoot, 'proj')
  fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({ slug: 'proj' }))
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
  const d = path.join(root, 'docs', 'tickets', 'v1.17')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'T-1.md'), '---\nid: T-1\ntype: impl\nstatus: open\nassignee: developer\n---\n')
})
afterAll(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

const localDay = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000); const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A fresh HOME whose `.prdt/update-state.json` holds `state` (raw string written as-is; undefined = no file). */
function home(state?: object | string): string {
  const h = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
  fs.mkdirSync(path.join(h, '.prdt'), { recursive: true })
  if (state !== undefined)
    fs.writeFileSync(path.join(h, '.prdt', 'update-state.json'), typeof state === 'string' ? state : JSON.stringify(state))
  return h
}

function lastRow(h: string, lang: 'ko' | 'en' = 'ko'): string {
  const out = execFileSync('bash', [STATUSLINE_SH], {
    input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8',
    env: { ...process.env, HOME: h, PRDT_HOME: path.join(h, '.prdt'), PRDT_LANG: lang },
  }).replace(/\n$/, '').split('\n')
  return out[out.length - 1].replace(/\x1b\]8;;[^\x1b]*\x1b\\([^\x1b]*)\x1b\]8;;\x1b\\/g, '$1')
}

describe.skipIf(!hasPy)('T-1615 · statusline `prdt` update segment on the dec/req row', () => {
  test('a newer version known → `prdt <v> 있음 · prdt update` after `req …`', () => {
    expect(lastRow(home({ last_result: 'ok', known_update: { new: 'v1.16.4' } })))
      .toBe('결정사항 0 | 요청사항 0 | prdt v1.16.4 있음 · prdt update')
  })
  test('english catalog', () => {
    expect(lastRow(home({ last_result: 'ok', known_update: { new: 'v1.16.4' } }), 'en'))
      .toBe('decision 0 | request 0 | prdt v1.16.4 available · prdt update')
  })
  test('repo path missing → check-unavailable mark with the reason', () => {
    expect(lastRow(home({ last_result: 'norepo' })))
      .toBe('결정사항 0 | 요청사항 0 | prdt 업데이트 확인 불가 · 저장소 경로 없음')
  })
  test('failed, last good check more than 3 days old → mark with its MM-DD; never had one → mark alone', () => {
    expect(lastRow(home({ last_result: 'failed', last_ok_at: `${localDay(-4)}T10:00:00+09:00` })))
      .toBe(`결정사항 0 | 요청사항 0 | prdt 업데이트 확인 불가 · 마지막 확인 ${localDay(-4).slice(5)}`)
    expect(lastRow(home({ last_result: 'failed' })))
      .toBe('결정사항 0 | 요청사항 0 | prdt 업데이트 확인 불가')
  })
  test('up to date, fresh failure, no cache, unreadable cache → nothing added', () => {
    for (const st of [
      { last_result: 'ok', last_check: localDay() },
      { last_result: 'failed', last_ok_at: `${localDay(-1)}T10:00:00+09:00` },
      undefined, '{not json', '[]',
    ]) expect(lastRow(home(st))).toBe('결정사항 0 | 요청사항 0')
  })
  test('a control byte or `|` in the cached version never reaches the row', () => {
    expect(lastRow(home({ last_result: 'ok', known_update: { new: 'v9\x1b[31m|x\n' } })))
      .toBe('결정사항 0 | 요청사항 0 | prdt v9[31mx 있음 · prdt update')
  })
})

/** The statusline's copy of `update_notice`, lifted verbatim between its markers. */
function mirrorSnippet(): string {
  const src = fs.readFileSync(STATUSLINE_SH, 'utf8')
  const a = src.indexOf('# >>> T-1615 update_notice mirror')
  const b = src.indexOf('# <<< T-1615 update_notice mirror')
  expect(a).toBeGreaterThan(0)
  expect(b).toBeGreaterThan(a)
  return 'import re\nfrom datetime import datetime\n' + src.slice(a, b)
}

describe.skipIf(!hasPy)('T-1615 · parity: the statusline copy answers what prdt_cli.update_notice answers', () => {
  test('every table ④ case, a pre-T-1614 state and malformed fields', () => {
    const cases: Array<[unknown, string]> = [
      [{}, '2026-11-20'],
      [{ last_check: '2026-11-20', last_result: 'ok' }, '2026-11-20'],
      [{ last_result: 'ok', known_update: { new: 'v1.18' } }, '2026-11-20'],
      [{ last_result: 'ok', known_update: { new: 'v1.18\x1b[0m' } }, '2026-11-20'],
      [{ last_result: 'ok', known_update: { new: '' } }, '2026-11-20'],
      [{ last_result: 'ok', known_update: 'v1.18' }, '2026-11-20'],
      [{ last_result: 'norepo', known_update: { new: 'v1.18' } }, '2026-11-20'],
      [{ last_result: 'failed', last_ok_at: '2026-11-17T10:00:00+09:00' }, '2026-11-20'],
      [{ last_result: 'failed', last_ok_at: '2026-11-16T10:00:00+09:00' }, '2026-11-20'],
      [{ last_result: 'failed' }, '2026-11-20'],
      [{ last_result: 'failed', last_check: '2026-11-10', last_check_basis: 'local' }, '2026-11-20'],
      [{ last_result: 'failed', last_ok_at: '2026-11-01T10:00:00+09:00', known_update: { new: 'v1.18' } }, '2026-11-20'],
      [{ last_result: 'failed', last_ok_at: 'garbage' }, '2026-11-20'],
      [{ last_result: 'failed', last_ok_at: 7 }, '2026-11-20'],
      [{ last_result: 'failed', last_check: 7 }, '2026-11-20'],
      [[], '2026-11-20'],
      ['x', '2026-11-20'],
    ]
    const driver = `
import json, sys
out = []
for st, td in json.loads(sys.stdin.read()):
    out.append(update_notice(st, today=td))
print(json.dumps(out))
`
    const cli = `
import importlib.util, importlib.machinery
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI_PY)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
update_notice = m.update_notice
`
    const run = (prog: string) => {
      const r = spawnSync('python3', ['-c', prog + driver], {
        input: JSON.stringify(cases), encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, HOME: home(), CI: '1' },
      })
      expect(r.stderr).toBe('')
      return JSON.parse(r.stdout)
    }
    const want = run(cli)
    expect(run(mirrorSnippet())).toEqual(want)
    expect(want.filter((x: unknown) => x !== null).length).toBeGreaterThan(4)   // the table is not all-null
  })
})
