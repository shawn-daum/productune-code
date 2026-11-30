/**
 * T-1087 — `prdt menus` never rewrites the installed mirror by default.
 * Scratch layouts only; PRDT_HOME / HOME point into a temp dir.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_SRC = path.join(CORE_ROOT, 'scripts', 'prdt')

function seedDiscipline(dir: string, marker: string): string {
  const pb = path.join(dir, 'developer', 'playbooks')
  fs.mkdirSync(pb, { recursive: true })
  fs.writeFileSync(path.join(pb, 'implement.md'), '---\nname: implement\nwhen: any\nmodel_floor: sonnet\neffort: medium\n---\nbody\n')
  const idx = path.join(pb, '_index.md')
  fs.writeFileSync(idx, marker)
  return idx
}

function run(bin: string, root: string, extra: Record<string, string> = {}) {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), ...extra }
  delete env.PRDT_DISCIPLINE
  Object.assign(env, extra)
  return spawnSync('python3', [bin, 'menus'], { env, cwd: root, encoding: 'utf8' })
}

test('run from the installed mirror: refuses, mirror menu untouched', () => {
  const root = fs.realpathSync(tmpDir('menus-mirror-'))
  const prdtHome = path.join(root, 'home', '.prdt')
  fs.mkdirSync(path.join(prdtHome, 'bin'), { recursive: true })
  copyPrdtCli(PRDT_SRC, path.join(prdtHome, 'bin', 'prdt'))
  const idx = seedDiscipline(path.join(prdtHome, 'discipline'), 'OLD')
  const r = run(path.join(prdtHome, 'bin', 'prdt'), root)
  expect(r.status).not.toBe(0)
  expect(fs.readFileSync(idx, 'utf8')).toBe('OLD')
})

test('explicit PRDT_DISCIPLINE (install.sh) still writes the mirror', () => {
  const root = fs.realpathSync(tmpDir('menus-env-'))
  const prdtHome = path.join(root, 'home', '.prdt')
  fs.mkdirSync(path.join(prdtHome, 'bin'), { recursive: true })
  copyPrdtCli(PRDT_SRC, path.join(prdtHome, 'bin', 'prdt'))
  const idx = seedDiscipline(path.join(prdtHome, 'discipline'), 'OLD')
  const r = run(path.join(prdtHome, 'bin', 'prdt'), root, { PRDT_DISCIPLINE: path.join(prdtHome, 'discipline') })
  expect(r.status).toBe(0)
  expect(fs.readFileSync(idx, 'utf8')).toMatch(/\| implement \| any \| sonnet\/medium \|/)
})

test('repo checkout default: writes the repo copy, leaves the mirror alone', () => {
  const root = fs.realpathSync(tmpDir('menus-repo-'))
  const core = path.join(root, 'core')
  fs.mkdirSync(path.join(core, 'scripts'), { recursive: true })
  copyPrdtCli(PRDT_SRC, path.join(core, 'scripts', 'prdt'))
  const repoIdx = seedDiscipline(path.join(core, 'discipline'), 'OLD')
  const mirrorIdx = seedDiscipline(path.join(root, 'home', '.prdt', 'discipline'), 'MIRROR')
  const r = run(path.join(core, 'scripts', 'prdt'), root)
  expect(r.status).toBe(0)
  expect(fs.readFileSync(repoIdx, 'utf8')).toMatch(/\| implement \|/)
  expect(fs.readFileSync(mirrorIdx, 'utf8')).toBe('MIRROR')
})
