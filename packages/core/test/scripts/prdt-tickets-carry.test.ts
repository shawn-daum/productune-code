/**
 * prdt-tickets-carry.test.ts — T-1547 (T-1467 I5): `prdt tickets carry` records a carry-over to
 * the next version (design prd-hand-structures-to-records §2): the ticket moves to the next
 * version folder (`git mv` when a git tracks it), one `carried:` entry is appended, one `## log`
 * line is added, and a bundle record leaves its lane record's `bundles:`. `prdt tickets --carried`
 * lists the carried-over tickets; a ticket without the key is an ordinary ticket (§5).
 * Expectations are literals fixed by the fixture writer.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const CAN_RUN = (() => { try { execFileSync('python3', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
const TZ = 'Asia/Seoul'

let sandbox: string
let projectRoot: string
let env: NodeJS.ProcessEnv

function today(): string { return new Date().toLocaleDateString('en-CA', { timeZone: TZ }) }

function run(args: string[]): { out: string; err: string; status: number } {
  try {
    const out = execFileSync('python3', [PRDT_CLI, ...args], {
      cwd: projectRoot, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
    })
    return { out, err: '', status: 0 }
  } catch (e: any) {
    return { out: e.stdout ?? '', err: e.stderr ?? '', status: e.status ?? 1 }
  }
}

function tdir(v: string): string { return path.join(projectRoot, 'docs', 'tickets', v) }
function read(v: string, id: string): string { return fs.readFileSync(path.join(tdir(v), `${id}.md`), 'utf8') }

function ticket(version: string, id: string, extra = '', body = '## problem\n\nx\n\n## log\n- 2026-01-01 PO: opened\n'): void {
  fs.mkdirSync(tdir(version), { recursive: true })
  fs.writeFileSync(path.join(tdir(version), `${id}.md`),
    `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\nstatus: open\n` +
    `assignee: developer\n${extra}created: 2026-01-01\n---\n\n${body}`)
}

beforeEach(() => {
  sandbox = tmpDir('prdt-carry-')
  const home = path.join(sandbox, 'home')
  fs.mkdirSync(home, { recursive: true })
  env = {
    ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), TZ,
    PRDT_DISCIPLINE: path.join(CORE_ROOT, 'discipline'), PRDT_BRIDGE_CHECK: '0', PRDT_META_BACKUP: '0', PRDT_LANG: 'en',
  }
  projectRoot = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(projectRoot, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(projectRoot, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
  fs.writeFileSync(path.join(projectRoot, '.prdt', 'config.json'), JSON.stringify({ slug: 'proj' }))
  for (const d of ['docs/prd', 'docs/tickets', 'docs/wiki', 'docs/features']) {
    fs.mkdirSync(path.join(projectRoot, d), { recursive: true })
  }
})

afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

describe.skipIf(!CAN_RUN)('prdt tickets carry (T-1547)', () => {
  test('moves to the next version folder, appends a carried entry and a log line', () => {
    ticket('v1.17', 'T-10')
    const r = run(['tickets', 'carry', 'T-10', '--when', 'gate-met', '--ground', 'dependency', '--note', 'T-9 not done'])
    expect(r.err).toBe('')
    expect(r.status).toBe(0)
    expect(fs.existsSync(path.join(tdir('v1.17'), 'T-10.md'))).toBe(false)
    const t = read('v1.18', 'T-10')
    expect(t).toContain(`status: open\nassignee: developer\ncarried: [v1.17 gate-met ${today()} dependency]\ncreated: 2026-01-01\n`)
    expect(t).toContain(`## log\n- 2026-01-01 PO: opened\n- ${today()} PO: carried v1.17 → v1.18 (gate-met, ground: dependency) — T-9 not done\n`)
  })

  test('a second carry appends, never overwrites', () => {
    ticket('v1.16', 'T-11', 'carried: [v1.15 ship-entry 2026-10-22 none]\n')
    expect(run(['tickets', 'carry', 'T-11', '--when', 'intake']).status).toBe(0)
    expect(read('v1.17', 'T-11')).toContain(`carried: [v1.15 ship-entry 2026-10-22 none, v1.16 intake ${today()} none]\n`)
  })

  test('a block-form carried list is folded into one line with the new entry', () => {
    ticket('v1.16', 'T-12', 'carried:\n  - v1.15 gate-met 2026-10-26 observation\n')
    expect(run(['tickets', 'carry', 'T-12', '--when', 'ship-entry', '--ground', 'none']).status).toBe(0)
    const t = read('v1.17', 'T-12')
    expect(t).toContain(`carried: [v1.15 gate-met 2026-10-26 observation, v1.16 ship-entry ${today()} none]\ncreated:`)
    expect(t).not.toContain('  - v1.15')
  })

  test('a ticket without a log section gets one', () => {
    ticket('v1.17', 'T-13', '', '## problem\n\nx\n')
    expect(run(['tickets', 'carry', 'T-13', '--when', 'intake']).status).toBe(0)
    expect(read('v1.18', 'T-13')).toMatch(new RegExp(`\\n## log\\n\\n- ${today()} PO: carried v1\\.17 → v1\\.18 \\(intake, ground: none\\)\\n$`))
  })

  test('a bundle record leaves its lane record bundles (inline and block form)', () => {
    ticket('v1.17', 'T-20', 'lane: 묶음 2\n')
    ticket('v1.17', 'T-21', 'lane: 묶음 3\n')
    ticket('v1.17', 'T-30', 'bundles: [T-20, T-21]\n')
    ticket('v1.17', 'T-31', 'bundles:\n  - T-21\n  - T-20\n')
    ticket('v1.17', 'T-32', 'bundles: [T-21]\n')
    expect(run(['tickets', 'carry', 'T-20', '--when', 'gate-met', '--ground', 'observation']).status).toBe(0)
    expect(read('v1.17', 'T-30')).toContain('bundles: [T-21]\ncreated:')
    expect(read('v1.17', 'T-31')).toContain('bundles: [T-21]\ncreated:')
    expect(read('v1.17', 'T-32')).toBe(
      '---\nid: T-32\nslug: s-t-32\ntype: impl\nstatus: open\nassignee: developer\nbundles: [T-21]\ncreated: 2026-01-01\n---\n\n' +
      '## problem\n\nx\n\n## log\n- 2026-01-01 PO: opened\n')
  })

  test('--carried lists only tickets with the key; the plain listing is unchanged', () => {
    ticket('v1.17', 'T-40')
    ticket('v1.17', 'T-41')
    ticket('v1.18', 'T-42')
    const before = run(['tickets', '--version', 'v1.18']).out
    expect(run(['tickets', 'carry', 'T-40', '--when', 'intake']).status).toBe(0)
    const listed = run(['tickets', '--version', 'v1.18', '--carried'])
    expect(listed.status).toBe(0)
    const lines = listed.out.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^T-40 .* carried=v1\\.17 intake ${today()} none$`))
    expect(run(['tickets', '--version', 'v1.17', '--carried']).out.trim()).toBe('(no tickets)')
    const after = run(['tickets', '--version', 'v1.18']).out
    expect(after.split('\n').filter(l => l.startsWith('T-42'))).toEqual(before.split('\n').filter(l => l.startsWith('T-42')))
    expect(after).not.toContain('carried=')
  })

  test('--dry-run writes nothing', () => {
    ticket('v1.17', 'T-50')
    ticket('v1.17', 'T-51', 'bundles: [T-50]\n')
    const before = read('v1.17', 'T-51')
    const r = run(['tickets', 'carry', 'T-50', '--when', 'intake', '--dry-run'])
    expect(r.status).toBe(0)
    expect(r.out).toContain('would move docs/tickets/v1.17/T-50.md → docs/tickets/v1.18/T-50.md')
    expect(r.out).toContain('bundles: T-50 out of docs/tickets/v1.17/T-51.md')
    expect(fs.existsSync(path.join(tdir('v1.17'), 'T-50.md'))).toBe(true)
    expect(fs.existsSync(tdir('v1.18'))).toBe(false)
    expect(read('v1.17', 'T-51')).toBe(before)
  })

  test('refusals: missing ground, ground on intake, not open, backlog, id in two files', () => {
    ticket('v1.17', 'T-60')
    expect(run(['tickets', 'carry', 'T-60', '--when', 'gate-met']).err).toContain('takes --ground')
    expect(run(['tickets', 'carry', 'T-60', '--when', 'intake', '--ground', 'dependency']).err).toContain('writes no ground')
    fs.writeFileSync(path.join(tdir('v1.17'), 'T-61.md'), read('v1.17', 'T-60').replace(/T-60/g, 'T-61').replace('status: open', 'status: done'))
    expect(run(['tickets', 'carry', 'T-61', '--when', 'intake']).err).toContain('is done')
    ticket('backlog', 'T-62')
    expect(run(['tickets', 'carry', 'T-62', '--when', 'intake']).err).toContain('not a version folder')
    // the same id already in the next version folder blocks the move
    ticket('v1.17', 'T-64')
    ticket('v1.18', 'T-64')
    const r = run(['tickets', 'carry', 'T-64', '--when', 'intake'])
    expect(r.status).not.toBe(0)
    expect(r.err).toContain('is in more than one file')
    expect(read('v1.17', 'T-64')).not.toContain('carried:')
  })

  test('a file the meta repo tracks moves with git mv (staged rename)', () => {
    ticket('v1.17', 'T-70')
    const meta = path.join(projectRoot, '.prdt', 'meta.git')
    const g = (...a: string[]) => execFileSync('git', ['--git-dir', meta, '--work-tree', projectRoot, ...a],
      { cwd: projectRoot, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    execFileSync('git', ['init', '--bare', '-q', meta], { env })
    g('add', 'docs/tickets/v1.17/T-70.md')
    g('commit', '-q', '-m', 'seed')
    const r = run(['tickets', 'carry', 'T-70', '--when', 'intake'])
    expect(r.err).toBe('')
    expect(r.out).toContain('git mv (meta)')
    expect(g('diff', '--cached', '--name-status', '-M').trim()).toMatch(/^R\d*\tdocs\/tickets\/v1\.17\/T-70\.md\tdocs\/tickets\/v1\.18\/T-70\.md$/)
  })
})
