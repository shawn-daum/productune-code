/**
 * T-1618 — ship's end is signalled once its deploy is recorded. `deployed.version` in a product's
 * DEPLOY.md is written only by `prdt deploy record`, after live-verify passes (PO habit), so a
 * record of the version po-state holds at stage=ship (or a patch of it, the in-ship loop) means
 * ship is over: doctor's stage signal says Retro is next per product instead of waiting for open
 * tickets to reach 0. A recorded patch version (x.y.z) follows its own flow and is not judged.
 * `_stage_signal_one` is called directly (SourceFileLoader), never through `prdt doctor`.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, afterEach } from 'vitest'

const CLI_PY = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')
let tmp = ''
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = '' })

function put(rel: string, body: string) {
  const p = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
const deploy = (rel: string, v: string) => put(rel, `---\nname: x\ndeployed: {version: ${v}, at: 2026-11-04, ref: ${v}}\n---\n# Deploy\n`)

/** `_stage_signal_one(stage, version, tickets, root, line)`; `open` = one open ticket of `version`. */
function signal(stage: string, version: string, line: string | null, open = false): string[] {
  const tickets = open ? { 'T-1': { id: 'T-1', version, status: 'open', path: 'x', deps: [], created: '2026-11-01' } } : {}
  const out = execFileSync('python3', ['-c', `
import importlib.machinery, importlib.util, json, sys
l = importlib.machinery.SourceFileLoader("m", ${JSON.stringify(CLI_PY)})
s = importlib.util.spec_from_loader("m", l); m = importlib.util.module_from_spec(s); l.exec_module(m)
from pathlib import Path
a = json.loads(sys.argv[1])
print(json.dumps(m._stage_signal_one(a[0], a[1], a[2], Path(a[3]), a[4])))
`, JSON.stringify([stage, version, tickets, tmp, line])], { encoding: 'utf8' })
  return JSON.parse(out)
}

function legacy() {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1618-ship-')))
  put('.prdt/po-state.json', '{}')
}
function products() {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1618-ship-')))
  put('.prdt/config.json', JSON.stringify({ slug: 'home', products: [{ name: 'arc' }] }))
  put('docs/_shared/.keep', '')
  put('docs/home/prd/PRD.md', '# PRD\n')
  put('docs/arc/prd/PRD.md', '# PRD\n')
}

test('ship v2.5 with v2.5 recorded as deployed → ship over, Retro next — even with an open ticket', () => {
  legacy(); deploy('docs/DEPLOY.md', 'v2.5')
  expect(signal('ship', 'v2.5', null, true)).toEqual(['stage: v2.5 deployed (v2.5) at stage=ship — ship over, consider Retro entry'])
})

test('ship v2.5 with the in-ship patch v2.5.1 recorded → the same signal', () => {
  legacy(); deploy('docs/DEPLOY.md', 'v2.5.1')
  expect(signal('ship', 'v2.5', null, true)).toEqual(['stage: v2.5 deployed (v2.5.1) at stage=ship — ship over, consider Retro entry'])
})

test('ship v2.5 with the previous v2.4 recorded → unchanged (open ticket: silent)', () => {
  legacy(); deploy('docs/DEPLOY.md', 'v2.4')
  expect(signal('ship', 'v2.5', null, true)).toEqual([])
})

test('ship v2.5, no DEPLOY.md, no open ticket → the existing open-tickets signal', () => {
  legacy()
  const t = { 'T-1': { id: 'T-1', version: 'v2.5', status: 'done', path: 'x', deps: [], created: '2026-11-01' } }
  const out = execFileSync('python3', ['-c', `
import importlib.machinery, importlib.util, json, sys
l = importlib.machinery.SourceFileLoader("m", ${JSON.stringify(CLI_PY)})
s = importlib.util.spec_from_loader("m", l); m = importlib.util.module_from_spec(s); l.exec_module(m)
from pathlib import Path
print(json.dumps(m._stage_signal_one("ship", "v2.5", json.loads(sys.argv[1]), Path(sys.argv[2]), None)))
`, JSON.stringify(t), tmp], { encoding: 'utf8' })
  expect(JSON.parse(out)).toEqual(['stage: v2.5 has no open tickets at stage=ship — consider Retro entry'])
})

test('a recorded patch version at ship (x.y.z) is not judged', () => {
  legacy(); deploy('docs/DEPLOY.md', 'v2.7.3')
  expect(signal('ship', 'v2.7.3', null, true)).toEqual([])
})

test('per product: the added product reads its own DEPLOY.md', () => {
  products()
  deploy('docs/arc/DEPLOY.md', 'v1.4')
  deploy('docs/home/DEPLOY.md', 'v2.4')
  expect(signal('ship', 'arc/v1.4', 'arc', true)).toEqual(
    ['stage: arc/v1.4 deployed (v1.4) at stage=ship — ship over, consider Retro entry'])
  expect(signal('ship', 'v2.5', null, true)).toEqual([])
})
