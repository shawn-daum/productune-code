/**
 * T-921 — `prdt --version` shows the installed build from $PRDT_HOME/install-origin;
 * the doctor verdict's count line names the checks it counted.
 * Logic is called directly (SourceFileLoader); one spawn pins argv wiring of `--version`.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe, afterAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })

const LOADER = `
import importlib.util, importlib.machinery, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
`
function home(record: string | null): string {
  const h = fs.realpathSync(tmpDir('t921-'))
  roots.push(h)
  if (record !== null) fs.writeFileSync(path.join(h, 'install-origin'), record)
  return h
}
function py(body: string, h: string) {
  const r = spawnSync('python3', ['-c', LOADER + body, PRDT_CLI], {
    encoding: 'utf8', timeout: 60_000, env: { ...process.env, PRDT_HOME: h, PRDT_LANG: 'en', PRDT_REPO: '' },
  })
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}
const build = (h: string, v: string | null) => py(`print(json.dumps(m.install_build_line(${v === null ? 'None' : JSON.stringify(v)})))`, h)

describe('install_build_line', () => {
  const C = '0b7ee6f1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  test('tag and commit on one line', () => {
    expect(build(home(`commit=${C}\ntag=v1.17\ndirty=false\nchanged_files=0\n`), 'v1.17'))
      .toBe('prdt v1.17 · installed build commit 0b7ee6f1 · tag v1.17')
  })
  test('no tag', () => {
    expect(build(home(`commit=${C}\ntag=\ndirty=false\nchanged_files=0\n`), 'v1.17')).toContain('commit 0b7ee6f1 · no tag')
  })
  test('dirty shows the changed file count', () => {
    expect(build(home(`commit=${C}\ntag=\ndirty=true\nchanged_files=3\n`), 'v1.17')).toContain('+ 3 uncommitted file(s)')
  })
  test('none (not a git checkout)', () => {
    expect(build(home('commit=none\n'), 'v1.17')).toContain('no origin commit')
  })
  test('no record', () => {
    expect(build(home(null), 'v1.17')).toBe('prdt v1.17 · installed build has no origin record')
  })
  test('version unknown falls back to the recorded tag', () => {
    expect(build(home(`commit=${C}\ntag=v1.16\ndirty=false\n`), null)).toContain('prdt v1.16 ·')
  })
  test('an empty commit value reads as unrecorded, never a blank commit (QA G3)', () => {
    expect(build(home('commit=\ntag=\n'), 'v1.17')).toBe('prdt v1.17 · installed build has no origin record')
  })
  test('a non-UTF-8 record reads as unrecorded (QA G2)', () => {
    const h = home(null)
    fs.writeFileSync(path.join(h, 'install-origin'), Buffer.from([0xff, 0xfe, 0x63, 0x0a]))
    expect(build(h, 'v1.17')).toBe('prdt v1.17 · installed build has no origin record')
    expect(py(`print(json.dumps(m._install_origin_judge()[0]))`, h)).toBe('unrecorded')
    expect(py(`w = m.install_origin_warnings(); print(json.dumps([type(w).__name__, len(w.lines)]))`, h)).toEqual(['Advisory', 1])
  })
  test('--version wiring prints the build line', () => {
    const h = home(`commit=${C}\ntag=v9.9\ndirty=false\n`)
    const r = spawnSync('python3', [PRDT_CLI, '--version'], {
      encoding: 'utf8', timeout: 60_000, env: { ...process.env, PRDT_HOME: h, PRDT_LANG: 'en' },
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^prdt \S+ · installed build commit 0b7ee6f1 · tag v9\.9\n$/)
  })
})

describe('doctor verdict names the counted mismatches', () => {
  const rec = (name: string, warnings: string[], violations?: number) =>
    ({ name, family: 'discipline↔execution', state: 'ran', reason: null, warnings, ...(violations === undefined ? {} : { violations }) })
  const head = (records: unknown[]) =>
    py(`print(json.dumps(m.doctor_verdict_lines(json.loads(sys.argv[2]))[0]))`.replace('sys.argv[2]', JSON.stringify(JSON.stringify(records))), home(null))

  test('names each check with a mismatch once, before the machine tail', () => {
    const l = head([rec('resource stop failures', ['a: x', 'a: y']), rec('state', []), rec('install origin', ['z: q'])])
    expect(l).toContain('3 mismatch(es) across 3 check(s) that ran: resource stop failures, install origin [verdict=violations violations=3')
  })
  test('an Advisory (violations 0) is not named', () => {
    const l = head([rec('state', ['w: x'], 0), rec('lint', ['k: y'])])
    expect(l).toContain('1 mismatch(es) across 2 check(s) that ran: lint [verdict=')
  })
})
