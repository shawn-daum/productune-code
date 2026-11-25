/**
 * T-1659 — `prdt resource sweep` removes in-flight dispatch markers
 * (`<PRDT_HOME>/run/dispatches/*.json`) whose `project_root` no longer exists.
 * PRDT_HOME is a scratch dir, never the real ~/.prdt.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')

test('sweep drops markers with a missing project_root, keeps the rest', () => {
  const home = fs.realpathSync(tmpDir('prdt-t1659-home-'))
  const live = fs.realpathSync(tmpDir('prdt-t1659-live-'))
  const dir = path.join(home, 'run', 'dispatches')
  fs.mkdirSync(dir, { recursive: true })
  const put = (name: string, body: unknown) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  put('gone.json', { agent_id: 'a1', project_root: path.join(home, 'deleted-scratch') })
  put('here.json', { agent_id: 'a2', project_root: live })
  put('noroot.json', { agent_id: 'a3' })
  put('garbage.json', '{not json')

  const r = spawnSync('python3', [PRDT_CLI, 'resource', 'sweep'], { env: { ...process.env, PRDT_HOME: home }, encoding: 'utf8' })
  expect(r.status).toBe(0)
  expect(r.stdout).toContain('sweep: 1 stale dispatch marker(s) removed')
  expect(fs.existsSync(path.join(dir, 'gone.json'))).toBe(false)
  for (const keep of ['here.json', 'noroot.json', 'garbage.json']) expect(fs.existsSync(path.join(dir, keep))).toBe(true)
})
