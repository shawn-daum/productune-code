/**
 * prdt-tickets-new-multi-product.test.ts — T-1587 (v1.17 multi-product diagnosis
 * §3.3 C1+C2, §4 row 2). In a project of two or more products `prdt tickets new`
 * never defaults to the first product:
 *  C1 — no product named (neither --product nor --version <product>/…) → refused,
 *       naming every product with its open version and the flag to pass.
 *  C2 — a bare --version must be the named product's open version, a later one,
 *       or a folder that already exists; another product's version is refused
 *       with the exact `--version <product>/vX.Y` to use.
 * A single-product project keeps the dev behavior (no product flag needed).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const T = 120_000

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}
function put(root: string, rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function cli(root: string, home: string, args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, HOME: path.join(home, 'user-home'), PRDT_HOME: home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC' },
  })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
function tickets(root: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name))
      else if (/^T-.*\.md$/.test(e.name)) out.push(path.relative(root, path.join(d, e.name)))
    }
  }
  walk(path.join(root, 'docs'))
  return out.sort()
}
// Two products, product-first layout: ntf-pm (first, open v2.7) · ntf-archive (open v1.5).
function twoProducts() {
  const root = path.join(tmp('prdt-t1587-'), 'proj')
  put(root, '.prdt/config.json', JSON.stringify({ slug: 'ntf-pm', surfaces: {}, products: [{ name: 'ntf-archive' }] }, null, 2) + '\n')
  put(root, '.prdt/po-state.json', JSON.stringify({
    schema_version: 1, stage: 'build', current_task: null, version: 'v2.7',
    products: { 'ntf-archive': { stage: 'build', version: 'v1.5' } },
  }) + '\n')
  put(root, 'docs/_shared/wiki/index.md', '# wiki\n')
  put(root, 'docs/ntf-pm/prd/PRD.md', '# PRD\n\n## v2.7 — pm\n\n#### web — web\n\n- w\n')
  put(root, 'docs/ntf-archive/prd/PRD.md', '# PRD\n\n## v1.5 — arc\n\n#### api — api\n\n- a\n')
  return { root, home: tmp('prdt-t1587-home-') }
}
function oneProduct() {
  const root = path.join(tmp('prdt-t1587-one-'), 'proj')
  put(root, '.prdt/config.json', JSON.stringify({ slug: 'solo', surfaces: {} }, null, 2) + '\n')
  put(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', current_task: null, version: 'v1.0' }) + '\n')
  put(root, 'docs/_shared/wiki/index.md', '# wiki\n')
  put(root, 'docs/solo/prd/PRD.md', '# PRD\n\n## v1.0 — solo\n\n#### web — web\n\n- w\n')
  return { root, home: tmp('prdt-t1587-one-home-') }
}
const mk = (...extra: string[]) => ['tickets', 'new', '--type', 'impl', '--slug', 'x', ...extra]

describe('C1 — two products: no product named → refused, nothing written', () => {
  for (const extra of [[], ['--backlog'], ['--version', 'v2.7'], ['--dry-run']]) {
    test(`tickets new ${extra.join(' ') || '(no flags)'}`, () => {
      const { root, home } = twoProducts()
      const r = cli(root, home, mk(...extra))
      expect(r.code).not.toBe(0)
      expect(r.err).toContain('prdt tickets new: 2 products here (ntf-pm v2.7 · ntf-archive v1.5) — pass --product <name> or --version <product>/vX.Y')
      expect(r.err).toContain('no ticket written')
      expect(tickets(root)).toEqual([])
      expect(JSON.parse(fs.readFileSync(path.join(root, '.prdt/config.json'), 'utf8')).ticket_prefixes).toBeUndefined()
    }, T)
  }

  test('bare --version that is the second product\'s open version: the refusal names the exact flag', () => {
    const { root, home } = twoProducts()
    const r = cli(root, home, mk('--version', 'v1.5'))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('v1.5 is ntf-archive\'s open version — use --version ntf-archive/v1.5')
    expect(fs.existsSync(path.join(root, 'docs/ntf-pm/tickets/v1.5'))).toBe(false)
    expect(tickets(root)).toEqual([])
  }, T)

  test('bare --version of the first product names it the same way', () => {
    const { root, home } = twoProducts()
    const r = cli(root, home, mk('--version', 'v2.7'))
    expect(r.err).toContain('v2.7 is ntf-pm\'s open version — use --version ntf-pm/v2.7')
  }, T)
})

describe('C2 — two products: a bare --version is checked against the named product', () => {
  test('--product ntf-pm --version v1.5 (another product\'s version, no folder) → refused with the flag', () => {
    const { root, home } = twoProducts()
    const r = cli(root, home, mk('--product', 'ntf-pm', '--version', 'v1.5'))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('--version v1.5 is not ntf-pm\'s open version (v2.7) nor a later one, and no docs/ntf-pm/tickets/v1.5/ exists')
    expect(r.err).toContain('v1.5 is ntf-archive\'s open version — use --version ntf-archive/v1.5')
    expect(fs.existsSync(path.join(root, 'docs/ntf-pm/tickets/v1.5'))).toBe(false)
    expect(tickets(root)).toEqual([])
  }, T)

  test('--product ntf-archive --version v0.9 (older, no folder) → refused', () => {
    const { root, home } = twoProducts()
    const r = cli(root, home, mk('--product', 'ntf-archive', '--version', 'v0.9'))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('--version v0.9 is not ntf-archive\'s open version (v1.5)')
    expect(tickets(root)).toEqual([])
  }, T)

  test('accepted: the open version, a later version, an existing folder, backlog, and the <product>/ form', () => {
    const { root, home } = twoProducts()
    fs.mkdirSync(path.join(root, 'docs/ntf-pm/tickets/v2.5'), { recursive: true })
    const cases: string[][] = [
      ['--product', 'ntf-pm', '--version', 'v2.7'],
      ['--product', 'ntf-pm', '--version', 'v2.8'],
      ['--product', 'ntf-pm', '--version', 'v2.5'],
      ['--product', 'ntf-pm', '--backlog'],
      ['--product', 'ntf-pm'],
      ['--product', 'ntf-archive'],
      ['--version', 'ntf-archive/v1.5'],
      ['--version', 'ntf-archive/v1.6'],
    ]
    for (const c of cases) {
      const r = cli(root, home, mk(...c))
      expect(r.code, `${c.join(' ')}: ${r.err}`).toBe(0)
    }
    expect(tickets(root)).toEqual([
      'docs/ntf-archive/tickets/v1.5/T-RCH-001.md',
      'docs/ntf-archive/tickets/v1.5/T-RCH-002.md',
      'docs/ntf-archive/tickets/v1.6/T-RCH-003.md',
      'docs/ntf-pm/tickets/backlog/T-PM-004.md',
      'docs/ntf-pm/tickets/v2.5/T-PM-003.md',
      'docs/ntf-pm/tickets/v2.7/T-PM-001.md',
      'docs/ntf-pm/tickets/v2.7/T-PM-005.md',
      'docs/ntf-pm/tickets/v2.8/T-PM-002.md',
    ])
  }, T)
})

describe('single product: behaves as on dev', () => {
  test('no product flag: open version; bare --version of any number creates its folder; --backlog', () => {
    const { root, home } = oneProduct()
    for (const c of [[], ['--version', 'v0.3'], ['--version', 'v1.1'], ['--backlog']]) {
      const r = cli(root, home, mk(...c))
      expect(r.code, `${c.join(' ')}: ${r.err}`).toBe(0)
    }
    expect(tickets(root)).toEqual([
      'docs/solo/tickets/backlog/T-004.md',
      'docs/solo/tickets/v0.3/T-002.md',
      'docs/solo/tickets/v1.0/T-001.md',
      'docs/solo/tickets/v1.1/T-003.md',
    ])
  }, T)
})
