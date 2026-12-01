/**
 * statusline-track-cwd.test.ts — T-1676.
 *
 * OBSERVED (2026-11-30, session transcript): the user's statusline went blank from
 * 04:11:43Z to 04:17:16Z — exactly while the PO session's working directory sat in
 * `<project>/tracks/T-1517` (a Bash `cd` there carries to the next call). Claude Code
 * passes that directory as `workspace.current_dir`; T-1112 makes a track worktree a
 * project boundary, so the walk found no project, the script printed nothing, and
 * Claude Code shows an empty output as a blank line. It came back when the cwd
 * returned to the project root. Slowness was not it: under a full `prdt track merge`
 * suite (load 12–16) and during installs every run printed, 0.8–4.1 s.
 *
 * Fix: when `current_dir` resolves to no project, resolve from
 * `workspace.project_dir` (the directory the session was launched in) with the SAME
 * walk and the SAME T-1112 boundary. A session launched inside a track still gets
 * nothing — the boundary is unchanged; only a session whose own project is the
 * enclosing one keeps its line while its cwd visits a track.
 */
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const STATUSLINE = path.join(CORE_ROOT, 'scripts', 'statusline-prdt.sh')

const hasBin = (bin: string) => { try { execFileSync('command', ['-v', bin], { stdio: 'ignore', shell: '/bin/bash' }); return true } catch { return false } }
const READY = hasBin('jq') && hasBin('python3')

interface Fx { proj: string; wt: string; deep: string; wtOwn: string; home: string }
let f: Fx

beforeAll(() => {
  const base = fs.realpathSync(tmpDir('prdt-t1676-'))
  const seed = (root: string, slug: string, version: string) => {
    fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version }))
    fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({ slug }))
  }
  const proj = path.join(base, 'real'); seed(proj, 'realproj', 'v1.6')
  const wt = path.join(proj, 'tracks', 'T-1517')
  const deep = path.join(wt, 'packages', 'core')
  fs.mkdirSync(deep, { recursive: true })
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /nonexistent\n')
  // a worker-planted marker inside another track: never a project (T-1112)
  const wtOwn = path.join(proj, 'tracks', 'T-7'); seed(wtOwn, 'ownproj', 'v7.7')
  fs.writeFileSync(path.join(wtOwn, '.git'), 'gitdir: /nonexistent\n')
  f = { proj, wt, deep, wtOwn, home: tmpDir('prdt-t1676-home-') }
})

const render = (workspace: Record<string, string>) =>
  execFileSync('bash', [STATUSLINE], {
    input: JSON.stringify({ workspace }), encoding: 'utf8',
    env: { ...process.env, HOME: f.home, PRDT_LANG: 'en' },
  })

describe.skipIf(!READY)('statusline while the session cwd visits a track worktree (T-1676)', () => {
  test('control: from the project root the line renders', () => {
    expect(render({ current_dir: f.proj, project_dir: f.proj })).toContain('v1.6')
  })

  test('cwd inside a track, session launched at the project root → the project line, not blank', () => {
    for (const cwd of [f.wt, f.deep]) {
      const out = render({ current_dir: cwd, project_dir: f.proj })
      expect(out.trim(), cwd).not.toBe('')
      expect(out).toContain('v1.6')
      expect(out).not.toContain('v7.7')
    }
  })

  test('T-1112 boundary kept: a session launched inside a track gets no project', () => {
    expect(render({ current_dir: f.deep, project_dir: f.wt }).trim()).toBe('')
    expect(render({ current_dir: f.wtOwn, project_dir: f.wtOwn }).trim()).toBe('')
    expect(render({ current_dir: f.wt }).trim()).toBe('')   // no project_dir → unchanged
  })

  test('a marker planted in a track never wins over the launch project', () => {
    const out = render({ current_dir: f.wtOwn, project_dir: f.proj })
    expect(out).toContain('v1.6')
    expect(out).not.toContain('v7.7')
  })
})
