/**
 * T-1659 — `prdt resource sweep` removes in-flight dispatch markers
 * (`<PRDT_HOME>/run/dispatches/*.json`) that are STOPPED (`stopped_at` set) and whose
 * `project_root` no longer exists — the same guard as the hook's marker_prune: a
 * running marker is never judged by its root alone.
 * PRDT_HOME is a scratch dir, never the real ~/.prdt.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')

test('sweep drops stopped markers with a missing project_root, keeps running and live ones', () => {
  const home = fs.realpathSync(tmpDir('prdt-t1659-home-'))
  const live = fs.realpathSync(tmpDir('prdt-t1659-live-'))
  const dir = path.join(home, 'run', 'dispatches')
  fs.mkdirSync(dir, { recursive: true })
  const put = (name: string, body: unknown) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  const gone = path.join(home, 'deleted-scratch')
  const stopped = '2026-01-01T00:00:00Z'
  put('stopped-gone.json', { agent_id: 'a1', project_root: gone, stopped_at: stopped })
  put('running-gone.json', { agent_id: 'a4', project_root: gone })
  put('stopped-live.json', { agent_id: 'a2', project_root: live, stopped_at: stopped })
  put('noroot.json', { agent_id: 'a3' })
  put('garbage.json', '{not json')

  const r = spawnSync('python3', [PRDT_CLI, 'resource', 'sweep'], { env: { ...process.env, PRDT_HOME: home }, encoding: 'utf8' })
  expect(r.status).toBe(0)
  expect(r.stdout).toContain('sweep: 1 stale dispatch marker(s) removed')
  expect(r.stdout).toContain(gone) // full root path, not cut mid-way
  expect(fs.existsSync(path.join(dir, 'stopped-gone.json'))).toBe(false)
  for (const keep of ['running-gone.json', 'stopped-live.json', 'noroot.json', 'garbage.json']) expect(fs.existsSync(path.join(dir, keep))).toBe(true)
})
