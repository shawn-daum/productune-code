/**
 * prdt-doctor-cross-product-ticket.test.ts — T-1588 (diagnosis v1.17 §3.3 C4 · §4 row 3).
 * In a project of two or more products, doctor names a ticket that sits in another
 * product's folder: a per-product id `T-<PREFIX>-<n>` whose recorded prefix
 * (`.prdt/config.json ticket_prefixes`) names a product other than the folder's, and an
 * OPEN ticket whose `also:` names another product (an id without a prefix — T-1076 in
 * ntf-pm's backlog). The check function is called directly (SourceFileLoader).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')

const LOADER = `
import importlib.util, importlib.machinery, sys, json
from pathlib import Path
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
root = Path(sys.argv[2])
rows = [r for r, _, _ in (m.scan_tickets(root) or [])]
print(json.dumps(m.cross_product_ticket_warnings(root, rows)))
`

let base: string
beforeAll(() => { base = fs.realpathSync(tmpDir('prdt-t1588-')) })
afterAll(() => { fs.rmSync(base, { recursive: true, force: true }) })

function put(root: string, rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function ticket(root: string, rel: string, fm: string) {
  const id = path.basename(rel, '.md')
  put(root, rel, `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\n${fm}\ncreated: 2026-11-17\n---\n\n## problem\n`)
}
function warnings(root: string): string[] {
  const r = spawnSync('python3', ['-c', LOADER, PRDT_CLI, root], {
    encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, HOME: path.join(base, 'home'), PRDT_HOME: path.join(base, 'prdt-home'), PRDT_LANG: 'en' },
  })
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}
function project(name: string, layout: 'product' | 'legacy', products = [{ name: 'ntf-archive' }]) {
  const root = path.join(base, name)
  put(root, '.prdt/config.json', JSON.stringify({
    slug: 'ntf-pm', products, ticket_prefixes: { 'ntf-pm': 'PM', 'ntf-archive': 'RCH' },
  }) + '\n')
  put(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v2.7', current_task: null }) + '\n')
  if (layout === 'product') fs.mkdirSync(path.join(root, 'docs', '_shared'), { recursive: true })
  return root
}

describe('doctor: a ticket in another product\'s folder (T-1588, C4)', () => {
  test('two-product fixture (product layout): prefixed id ↔ folder, and open also: tickets', () => {
    const root = project('two', 'product')
    const pm = 'docs/ntf-pm/tickets'
    const ar = 'docs/ntf-archive/tickets'
    ticket(root, `${pm}/v2.7/T-RCH-012.md`, 'status: open\nassignee: developer')          // wrong folder
    ticket(root, `${ar}/v1.7/T-RCH-013.md`, 'status: open\nassignee: developer')          // right folder
    ticket(root, `${ar}/v1.7/T-PM-001.md`, 'status: done\nassignee: developer')           // wrong folder, closed too
    ticket(root, `${pm}/backlog/T-1076.md`, 'status: open\nassignee: developer\nalso: [ntf-archive]')
    ticket(root, `${pm}/v2.7/T-1077.md`, 'status: done\nassignee: developer\nalso: [ntf-archive]')   // closed → history
    ticket(root, `${pm}/v2.7/T-1078.md`, 'status: open\nassignee: developer')
    ticket(root, `${pm}/v2.7/T-1079.md`, 'status: open\nassignee: developer\nalso: [ntf-pm]')        // names its own folder
    ticket(root, `${pm}/v2.7/T-XYZ-005.md`, 'status: open\nassignee: developer')         // prefix no product records
    ticket(root, 'docs/_shared/tickets/T-RCH-020.md', 'status: open\nassignee: developer') // shared backlog: no product
    expect(warnings(root)).toEqual([
      'ticket T-PM-001 sits in docs/ntf-archive/tickets/v1.7/ — its id names ntf-pm',
      'ticket T-1076 sits in docs/ntf-pm/tickets/backlog/ — also: [ntf-archive]; ntf-archive\'s work alone → move it to docs/ntf-archive/tickets/',
      'ticket T-RCH-012 sits in docs/ntf-pm/tickets/v2.7/ — its id names ntf-archive',
    ])
  })

  test('prd_item naming another product, no id prefix and no also: (T-1658)', () => {
    const root = project('prditem', 'product')
    const pm = 'docs/ntf-pm/tickets'
    const ar = 'docs/ntf-archive/tickets'
    ticket(root, `${pm}/v2.7/T-203.md`, 'status: open\nassignee: developer\nprd_item: ntf-archive/v1.7#list')   // wrong folder
    ticket(root, `${pm}/v2.7/T-204.md`, 'status: done\nassignee: developer\nprd_item: ntf-archive/v1.7#list')   // closed too
    ticket(root, `${pm}/v2.7/T-205.md`, 'status: open\nassignee: developer\nprd_item: v2.7#list')                // home product, no line
    ticket(root, `${pm}/v2.7/T-206.md`, 'status: open\nassignee: developer\nprd_item: ntf-pm/v2.7#list')         // names own folder
    ticket(root, `${ar}/v1.7/T-207.md`, 'status: open\nassignee: developer\nprd_item: v2.7#list')                // home item in archive folder
    ticket(root, `${ar}/v1.7/T-208.md`, 'status: open\nassignee: developer\nprd_item: ntf-archive/v1.7#list')    // right folder
    ticket(root, `${pm}/v2.7/T-209.md`, 'status: open\nassignee: developer\nprd_item: nowhere/v1.0#list')        // unknown line: E4's form error, not here
    expect(warnings(root)).toEqual([
      'ticket T-207 sits in docs/ntf-archive/tickets/v1.7/ — prd_item: v2.7#list names ntf-pm',
      'ticket T-203 sits in docs/ntf-pm/tickets/v2.7/ — prd_item: ntf-archive/v1.7#list names ntf-archive',
      'ticket T-204 sits in docs/ntf-pm/tickets/v2.7/ — prd_item: ntf-archive/v1.7#list names ntf-archive',
    ])
  })

  test('legacy layout with an added product line: same check over docs/tickets/<line>/', () => {
    const root = project('legacy', 'legacy')
    ticket(root, 'docs/tickets/v2.7/T-RCH-030.md', 'status: open\nassignee: developer')
    ticket(root, 'docs/tickets/ntf-archive/v1.7/T-RCH-031.md', 'status: open\nassignee: developer')
    ticket(root, 'docs/tickets/ntf-archive/v1.7/T-1100.md', 'status: open\nassignee: developer\nalso: [ntf-pm]')
    expect(warnings(root)).toEqual([
      'ticket T-1100 sits in docs/tickets/ntf-archive/v1.7/ — also: [ntf-pm]; ntf-pm\'s work alone → move it to docs/tickets/',
      'ticket T-RCH-030 sits in docs/tickets/v2.7/ — its id names ntf-archive',
    ])
  })

  test('one product: silent (an also: or a prefix means nothing without a second product)', () => {
    const root = project('one', 'product', [])
    ticket(root, 'docs/ntf-pm/tickets/v2.7/T-RCH-040.md', 'status: open\nassignee: developer')
    ticket(root, 'docs/ntf-pm/tickets/v2.7/T-1200.md', 'status: open\nassignee: developer\nalso: [elsewhere]')
    expect(warnings(root)).toEqual([])
  })
})
