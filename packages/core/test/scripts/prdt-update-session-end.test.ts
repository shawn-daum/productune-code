/**
 * prdt-update-session-end.test.ts — T-1616 (T-1447 C-3, design P3 in
 * docs/productune/artifacts/v1.17/update-nudge-c.html): after the Claude Code
 * session started by bare `prdt` exits, one terminal line names a newer prdt
 * version (or that the check is unavailable) from the T-1614 cache
 * `~/.prdt/update-state.json`; nothing when up to date; nothing on non-tty runs;
 * the session's own exit code is kept.
 *
 * In-process: the CLI module is loaded with SourceFileLoader and
 * `run_claude_then_restore` runs a stand-in child (`sh -c 'exit N'`).
 * Fake HOME only — never touches ~/.prdt.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

vi.setConfig({ testTimeout: subprocessTimeout('cli') })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const hasPy = (() => { try { execFileSync('python3', ['-V']); return true } catch { return false } })()

let tmpRoot: string
beforeEach(() => { tmpRoot = fs.realpathSync(tmpDir('prdt-upd-end-')) })
afterEach(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

/** Fake HOME with a cache and (optionally) a clone whose local RELEASES.md names the installed version. */
function fakeHome(state: object | null, installed: string | null = null): string {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'))
  fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
  if (installed) {
    const clone = path.join(home, 'clone')
    fs.mkdirSync(path.join(clone, 'docs'), { recursive: true })
    fs.writeFileSync(path.join(clone, 'docs', 'RELEASES.md'), `# Releases\n\n## ${installed} — s (2026-01-01)\n\n- x\n`)
    execFileSync('git', ['init', '-q'], { cwd: clone, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
    fs.mkdirSync(path.join(clone, 'packages', 'core'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'prdt.env'), `PRDT_REPO=${path.join(clone, 'packages', 'core')}\n`)
  }
  if (state) fs.writeFileSync(path.join(home, '.prdt', 'update-state.json'), JSON.stringify(state))
  return home
}

const LOAD = `
import importlib.util, importlib.machinery, sys, io, json, os
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
`
const TTY = `
class Tty:
    def __init__(self, s): self._s = s
    def isatty(self): return True
    def __getattr__(self, n): return getattr(self._s, n)
sys.stdout = Tty(sys.stdout)
`

/** Run `run_claude_then_restore` over a child that exits with `code`; stdout is what the user's terminal gets after the session. */
function session(home: string, o: { tty: boolean; code?: number; lang?: string }) {
  const r = spawnSync('python3', ['-c', LOAD + (o.tty ? TTY : '') +
    `m.run_claude_then_restore(["sh", "-c", "exit ${o.code ?? 0}"])\n`], {
    encoding: 'utf-8', cwd: tmpRoot, timeout: subprocessTimeout('cli'),
    env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), PRDT_LANG: o.lang ?? 'ko', NO_COLOR: '1' },
  })
  return { out: r.stdout, err: r.stderr, status: r.status }
}

const today = () => {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const newState = { last_check: today(), last_check_basis: 'local', last_result: 'ok', last_ok_at: `${today()}T08:00:00+09:00`, known_update: { new: 'v1.16.4' } }

describe.skipIf(!hasPy)('T-1616 · session-end line after bare `prdt`', () => {
  test('newer version known: one line naming it and the installed one (hi-fi P3 wording), exit code kept', () => {
    const r = session(fakeHome(newState, 'v1.16.3'), { tty: true, code: 0 })
    expect(r.status).toBe(0)
    expect(r.out).toBe('prdt v1.16.4 가 나왔어요 (설치됨 v1.16.3). 설치: prdt update\n')
    expect(r.err).toBe('')
  })

  test('the session\'s non-zero exit code is preserved with the line printed', () => {
    const r = session(fakeHome(newState, 'v1.16.3'), { tty: true, code: 3 })
    expect(r.status).toBe(3)
    expect(r.out).toBe('prdt v1.16.4 가 나왔어요 (설치됨 v1.16.3). 설치: prdt update\n')
  })

  test('English catalog', () => {
    const r = session(fakeHome(newState, 'v1.16.3'), { tty: true, lang: 'en' })
    expect(r.out).toBe('prdt v1.16.4 is out (installed v1.16.3). Install: prdt update\n')
  })

  test('up to date: nothing printed', () => {
    const { known_update: _k, ...upToDate } = newState
    expect(session(fakeHome(upToDate, 'v1.16.3'), { tty: true }).out).toBe('')
    expect(session(fakeHome(null, 'v1.16.3'), { tty: true }).out).toBe('')
    // cache still names a version the user has since installed
    expect(session(fakeHome(newState, 'v1.16.4'), { tty: true }).out).toBe('')
  })

  test('non-tty run: nothing printed, exit code kept', () => {
    const r = session(fakeHome(newState, 'v1.16.3'), { tty: false, code: 5 })
    expect(r.out).toBe('')
    expect(r.status).toBe(5)
  })

  test('check unavailable: repo path missing', () => {
    expect(session(fakeHome({ last_result: 'norepo' }), { tty: true }).out).toBe('prdt 업데이트 확인 불가 · 저장소 경로 없음\n')
  })

  test('check unavailable: last good check older than 3 days names its day; none ever → bare line', () => {
    expect(session(fakeHome({ last_result: 'failed', last_ok_at: '2026-01-02T10:00:00+09:00' }, 'v1.16.3'), { tty: true }).out)
      .toBe('prdt 업데이트 확인 불가 · 마지막 확인 01-02\n')
    expect(session(fakeHome({ last_result: 'failed' }, 'v1.16.3'), { tty: true }).out).toBe('prdt 업데이트 확인 불가\n')
  })

  test('an unreadable cache never breaks the exit', () => {
    const home = fakeHome(null, 'v1.16.3')
    fs.writeFileSync(path.join(home, '.prdt', 'update-state.json'), '{not json')
    const r = session(home, { tty: true, code: 2 })
    expect(r.status).toBe(2)
    expect(r.out).toBe('')
  })
})
