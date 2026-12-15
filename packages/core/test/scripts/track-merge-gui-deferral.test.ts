/**
 * T-1813: while the GUI is deferred (po-state version major < 2, fact--gui-deferral), a merge's tests skip
 * @productune/gui unless the merged diff touches packages/gui/.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')
const PY = `
import importlib.machinery, importlib.util, json, sys
from pathlib import Path
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
root = Path(sys.argv[2]); changed = json.loads(sys.argv[3])
skip = m._track_gui_skip(root, changed)
plan = m._track_relevant_set(root, "HEAD", changed, None, skip_gui=skip)[0]
print(json.dumps({"skip": skip,
  "pkgs": sorted(Path(p).name for p, _v, _f, _e in plan),
  "turbo": m._track_gui_filtered("turbo run test", skip),
  "pnpm": m._track_gui_filtered("pnpm test", skip),
  "custom": m._track_gui_filtered("vitest run", skip)}))
`

let root: string
const put = (rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), body)
}
const run = (version: string | null, changed: string[]) => {
  if (version) put('.prdt/po-state.json', JSON.stringify({ version }))
  return JSON.parse(execFileSync('python3', ['-c', PY, CLI, root, JSON.stringify(changed)], { encoding: 'utf8' }))
}

beforeEach(() => {
  root = tmpDir('prdt-gui-defer-')
  put('packages/core/package.json', '{"name":"@productune/core"}')
  put('packages/core/vitest.config.ts', 'export default {}')
  put('packages/gui/package.json', '{"name":"@productune/gui"}')
  put('packages/gui/vitest.config.ts', 'export default {}')
  for (const pkg of ['core', 'gui']) {
    put(`packages/${pkg}/node_modules/.bin/vitest`, '#!/bin/sh\necho "[]"\n')
    fs.chmodSync(path.join(root, `packages/${pkg}/node_modules/.bin/vitest`), 0o755)
  }
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('GUI deferral in the merge test scope', () => {
  it('core-only diff in major 1 skips gui everywhere', () => {
    const r = run('v1.18', ['packages/core/scripts/x.py'])
    expect(r.skip).toBe(true)
    expect(r.turbo).toBe("turbo run test --filter='!@productune/gui'")
    expect(r.pnpm).toBe("pnpm test --filter='!@productune/gui'")
    expect(r.custom).toBe('vitest run')
  })
  it('a diff touching packages/gui runs gui as today', () => {
    const r = run('v1.18', ['packages/gui/src/a.ts'])
    expect(r.skip).toBe(false)
    expect(r.turbo).toBe('turbo run test')
  })
  it('major 2 turns gui back on', () => {
    expect(run('v2.0', ['packages/core/x.py']).skip).toBe(false)
  })
  it('unreadable version keeps gui on', () => {
    expect(run(null, ['packages/core/x.py']).skip).toBe(false)
  })
  it('relevant set drops the gui package only when skipping', () => {
    expect(run('v1.18', ['packages/core/x.py']).pkgs).toEqual(['core'])
    expect(run('v2.0', ['packages/core/x.py']).pkgs).toEqual(['core'])
    expect(run('v1.18', ['packages/gui/src/a.ts']).pkgs).toContain('gui')
  })
})
