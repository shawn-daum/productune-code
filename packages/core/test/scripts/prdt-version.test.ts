/**
 * prdt --version (T-941) — prints the installed release version, from the repo
 * script AND from an installed copy that has no repo beside it (the copy at
 * ~/.prdt/bin finds the repo through `PRDT_REPO` in prdt.env).
 */
import path from 'path'
import { copyPrdtCli } from '../helpers/copy-prdt'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const REPO_ROOT = path.resolve(CORE_ROOT, '..', '..')

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}

let sandbox: string
let expected: string

function run(cli: string, env: Record<string, string>) {
  return spawnSync('python3', [cli, '--version'], {
    cwd: sandbox, encoding: 'utf-8', timeout: subprocessTimeout('cli'),
    env: { ...process.env, ...env },
  })
}

beforeAll(() => {
  sandbox = tmpDir('prdt-version-')
  const first = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'RELEASES.md'), 'utf8')
    .split('\n').find((l) => l.startsWith('## '))!
  expected = first.slice(3).split(/\s+/)[0]
})
afterAll(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

describe.skipIf(!which('python3'))('prdt --version', () => {
  test('repo script prints the newest RELEASES.md version', () => {
    const r = run(PRDT_CLI, { PRDT_HOME: path.join(sandbox, 'empty-home') })
    expect(r.status).toBe(0)
    expect(r.stdout.trim().startsWith(`prdt ${expected}`)).toBe(true) // T-921: the build part follows
  })

  test('installed copy, prdt.env in the real install.sh form (PRDT_REPO=<clone>/packages/core)', () => {
    const home = path.join(sandbox, 'home-core')
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true })
    const copy = path.join(home, 'bin', 'prdt')
    copyPrdtCli(PRDT_CLI, copy)
    fs.writeFileSync(path.join(home, 'prdt.env'), `PRDT_REPO=${CORE_ROOT}\n`)
    const r = run(copy, { PRDT_HOME: home })
    expect(r.status).toBe(0)
    expect(r.stdout.trim().startsWith(`prdt ${expected}`)).toBe(true) // T-921: the build part follows
  })

  test('an installed copy with PRDT_REPO at the clone root also resolves', () => {
    const home = path.join(sandbox, 'home')
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true })
    const copy = path.join(home, 'bin', 'prdt')
    copyPrdtCli(PRDT_CLI, copy)
    fs.writeFileSync(path.join(home, 'prdt.env'), `PRDT_REPO=${REPO_ROOT}\n`)
    const r = run(copy, { PRDT_HOME: home })
    expect(r.status).toBe(0)
    expect(r.stdout.trim().startsWith(`prdt ${expected}`)).toBe(true) // T-921: the build part follows
  })

  test('no readable RELEASES.md anywhere fails loud, never prints a guessed version', () => {
    const home = path.join(sandbox, 'bare')
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true })
    const copy = path.join(home, 'bin', 'prdt')
    copyPrdtCli(PRDT_CLI, copy)
    const r = run(copy, { PRDT_HOME: home })
    expect(r.status).not.toBe(0)
    expect(r.stdout.trim()).toBe('')
  })

  // T-921 QA G1: no RELEASES.md reachable — only a recorded release tag stands in for the
  // version; every other install-origin state keeps the T-941 fail-loud exit.
  const C = '0b7ee6f1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const cases: [string, string | Buffer, boolean][] = [
    ['empty file', '', false],
    ['no commit key', 'tag=v1.16\n', false],
    ['empty commit value', 'commit=\ntag=v1.16\n', false],
    ['non-UTF-8 bytes', Buffer.from([0xff, 0xfe, 0x63, 0x6f, 0x0a]), false],
    ['commit, no tag', `commit=${C}\ntag=\ndirty=false\n`, false],
    ['commit=none, no tag', 'commit=none\n', false],
    ['commit and tag', `commit=${C}\ntag=v1.16\ndirty=false\n`, true],
  ]
  test.each(cases)('no RELEASES.md + install-origin %s', (name, record, ok) => {
    const home = path.join(sandbox, `rec-${name.replace(/\W+/g, '-')}`)
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true })
    const copy = path.join(home, 'bin', 'prdt')
    copyPrdtCli(PRDT_CLI, copy)
    fs.writeFileSync(path.join(home, 'install-origin'), record)
    const r = run(copy, { PRDT_HOME: home, PRDT_LANG: 'en' })
    expect(r.stderr).not.toContain('Traceback')
    if (ok) {
      expect(r.status).toBe(0)
      expect(r.stdout.trim()).toBe('prdt v1.16 · installed build commit 0b7ee6f1')
    } else {
      expect(r.status).toBe(1)
      expect(r.stdout.trim()).toBe('')
      expect(r.stderr).toContain('version unknown')
    }
  })

  // T-1731: dirty on a build past its tag names the distance; ahead=0 · no key · no tag keep the dirty line
  const dirtyCases: [string, string, string, string][] = [
    ['dirty ahead', `commit=${C}\ntag=v1.16\nahead=3\ndirty=true\nchanged_files=2\n`,
      'prdt v1.16 · 설치본 커밋 0b7ee6f1 (v1.16 뒤 커밋 3개) + 미커밋 파일 2개',
      'prdt v1.16 · installed build commit 0b7ee6f1 (3 commit(s) after v1.16) + 2 uncommitted file(s)'],
    ['dirty ahead=0', `commit=${C}\ntag=v1.16\nahead=0\ndirty=true\nchanged_files=2\n`,
      'prdt v1.16 · 설치본 커밋 0b7ee6f1 + 미커밋 파일 2개',
      'prdt v1.16 · installed build commit 0b7ee6f1 + 2 uncommitted file(s)'],
    ['dirty no ahead key', `commit=${C}\ntag=v1.16\ndirty=true\nchanged_files=2\n`,
      'prdt v1.16 · 설치본 커밋 0b7ee6f1 + 미커밋 파일 2개',
      'prdt v1.16 · installed build commit 0b7ee6f1 + 2 uncommitted file(s)'],
  ]
  test.each(dirtyCases)('install-origin %s: --version ko and en', (name, record, ko, en) => {
    const home = path.join(sandbox, `drt-${name.replace(/\W+/g, '-')}`)
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true })
    const copy = path.join(home, 'bin', 'prdt')
    copyPrdtCli(PRDT_CLI, copy)
    fs.writeFileSync(path.join(home, 'install-origin'), record)
    expect(run(copy, { PRDT_HOME: home, PRDT_LANG: 'ko' }).stdout.trim()).toBe(ko)
    expect(run(copy, { PRDT_HOME: home, PRDT_LANG: 'en' }).stdout.trim()).toBe(en)
  })
})
