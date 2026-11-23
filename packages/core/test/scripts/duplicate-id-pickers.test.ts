/**
 * T-1610 (T-1529 QA d) — two more ticket pickers refuse a ticket id that sits under two product folders,
 * naming both files, the way `ticket_product` (T-1529) does, instead of taking the first product's copy:
 *  - `_resource_line` (`prdt resource up` → the marker's `product=`): refused, no marker written.
 *  - `_rd_ticket_file` (rule-draft hook, moment A): the block names both files instead of the first's slots.
 * A unique id keeps today's behaviour. Every run uses a scratch project and a scratch PRDT_HOME.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const T = 60_000

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}
function put(root: string, rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function cli(root: string, home: string, args: string[], input?: string) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', timeout: 30_000, input,
    env: { ...process.env, HOME: home, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC', CI: '1', PRDT_DISCIPLINE: '' },
  })
  return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status }
}
const ticket = (id: string) => ['---', `id: ${id}`, 'slug: s', 'type: impl', 'status: open', 'feature: discipline',
  'created: 2026-11-19', '---', '', '## problem', '', '- x', '', '## acceptance', '', '- x', '', '## outcome', '', '## log', ''].join('\n')

/** product layout: `home` (first) + `arc`; T-7 under both when `dup`, else only under arc. */
function project(dup: boolean): string {
  const root = tmp('prdt-t1610-')
  put(root, '.prdt/config.json', JSON.stringify({ slug: 'home', products: [{ name: 'arc' }] }) + '\n')
  put(root, '.prdt/po-state.json', JSON.stringify({
    schema_version: 1, stage: 'build', version: 'v1.0',
    current_task: { ticket_id: 'T-7', slug: 's', assignee: 'developer' },
    products: { arc: { stage: 'build', version: 'v2.0' } },
  }) + '\n')
  put(root, 'docs/_shared/prd/PRD.md', '# PRD\n')
  for (const n of ['home', 'arc']) put(root, `docs/${n}/prd/PRD.md`, '# PRD\n')
  put(root, 'docs/arc/tickets/v2.0/T-7.md', ticket('T-7'))
  if (dup) put(root, 'docs/home/tickets/v1.0/T-7.md', ticket('T-7'))
  return root
}

describe('T-1610 duplicate ticket id pickers', () => {
  test('_resource_line: an id under two products refuses `resource up` naming both files; no marker', () => {
    const root = project(true)
    const home = tmp('prdt-t1610-home-')
    const r = cli(root, home, ['resource', 'up', 'emu', '--dispatch', 'd-1'])
    expect(r.code).not.toBe(0)
    expect(r.out + r.err).toContain('ticket T-7 is found under 2 products')
    expect(r.out + r.err).toContain('docs/home/tickets/v1.0/T-7.md')
    expect(r.out + r.err).toContain('docs/arc/tickets/v2.0/T-7.md')
    expect(fs.existsSync(path.join(home, 'run/resources/emu/d-1.json'))).toBe(false)
  }, T)

  test('_resource_line: a unique id keeps today\'s marker (product=arc)', () => {
    const root = project(false)
    const home = tmp('prdt-t1610-home-')
    const r = cli(root, home, ['resource', 'up', 'emu', '--dispatch', 'd-1'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('product=arc')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'run/resources/emu/d-1.json'), 'utf8')).product).toBe('arc')
  }, T)

  const hookEv = (root: string, sid: string) => JSON.stringify({
    hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: root, session_id: sid,
    tool_input: { file_path: path.join(root, 'tracks', 'T-7', 'packages', 'core', 'discipline', 'po', 'habit.md') }, tool_response: {},
  })

  test('_rd_ticket_file: an id under two products → the rule-draft block names both files, once', () => {
    const root = project(true)
    const home = tmp('prdt-t1610-home-')
    const r = cli(root, home, ['wordlist', 'hook'], hookEv(root, 's1'))
    expect(r.code).toBe(0)
    const j = JSON.parse(r.out)
    expect(j.decision).toBe('block')
    expect(j.reason).toMatch(/^\[prdt rule-draft\] ticket T-7 is found under 2 products/)
    expect(j.reason).toContain('docs/home/tickets/v1.0/T-7.md')
    expect(j.reason).toContain('docs/arc/tickets/v2.0/T-7.md')
    expect(j.reason).not.toContain('misses slot')
    expect(cli(root, home, ['wordlist', 'hook'], hookEv(root, 's1')).out).toBe('')
  }, T)

  test('_rd_ticket_file: a unique id keeps today\'s slot block for that ticket', () => {
    const root = project(false)
    const home = tmp('prdt-t1610-home-')
    const j = JSON.parse(cli(root, home, ['wordlist', 'hook'], hookEv(root, 's2')).out)
    expect(j.reason).toMatch(/^\[prdt rule-draft\] T-7 misses slot\(s\): /)
    expect(j.reason).toContain('docs/arc/tickets/v2.0/T-7.md')
  }, T)
})
