/**
 * T-1445 B3: the per-session `turns/` records of the question-check and lane-check hooks
 * are pruned after 30 days, like `inbox-seen/`. `prune_turn_files` is called directly.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, afterEach } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOKS = path.resolve(__dirname, '..', '..', 'scripts', 'hooks')
const dirs: string[] = []
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true }) })

const PY = `
import os, sys, time
src = open(sys.argv[1]).read().split("# ---- python ----\\n", 1)[1]
src = src[src.index("def prune_turn_files"):]
src = src[:src.index("\\n\\n\\ndef ")]
exec("import os, time\\n" + src)
prune_turn_files(sys.argv[2])
`

test.each(['prdt-question-check.sh', 'prdt-lane-check.sh'])('%s drops turn records older than 30 days, keeps recent ones', (hook) => {
  const d = tmpDir('prdt-t1445-turns-')
  dirs.push(d)
  const old = path.join(d, 'old.json')
  const fresh = path.join(d, 'fresh.json')
  fs.writeFileSync(old, '{}')
  fs.writeFileSync(fresh, '{}')
  const t = (Date.now() - 31 * 86400 * 1000) / 1000
  fs.utimesSync(old, t, t)
  const r = spawnSync('python3', ['-I', '-c', PY, path.join(HOOKS, hook), d], { encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  expect(fs.existsSync(old)).toBe(false)
  expect(fs.existsSync(fresh)).toBe(true)
})
