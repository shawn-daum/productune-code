/**
 * prdt-doctor-bundle-records.test.ts — T-1543 (T-1467 I1): the `bundles:` (lane record) and
 * `carried:` ticket keys are indexed, and `prdt doctor` checks their shape (design
 * prd-hand-structures-to-records §4 · §2). Expectations are fixed by construction: the fixture
 * writer states which key goes in which ticket and the assertions quote ids as literals.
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

let sandbox: string
let projectRoot: string
let env: NodeJS.ProcessEnv

function makeFixture(): void {
  sandbox = tmpDir('prdt-bundles-')
  const home = path.join(sandbox, 'home')
  fs.mkdirSync(home, { recursive: true })
  const binDir = path.join(sandbox, 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  fs.writeFileSync(path.join(binDir, 'uptime'),
    '#!/bin/sh\necho "12:00  up 1 day, 2 users, load averages: 1.00 1.00 1.00"\n')
  fs.chmodSync(path.join(binDir, 'uptime'), 0o755)
  env = {
    ...process.env, PRDT_LANG: 'en', HOME: home, PRDT_HOME: path.join(home, '.prdt'),
    PRDT_DISCIPLINE: path.join(CORE_ROOT, 'discipline'),
    PATH: `${binDir}:${process.env.PATH}`, PRDT_BRIDGE_CHECK: '0', PRDT_META_BACKUP: '0',
  }
  projectRoot = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(projectRoot, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(projectRoot, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
  fs.writeFileSync(path.join(projectRoot, '.prdt', 'config.json'), JSON.stringify({ slug: 'proj' }))
  for (const d of ['docs/prd', 'docs/tickets', 'docs/wiki', 'docs/features']) {
    fs.mkdirSync(path.join(projectRoot, d), { recursive: true })
  }
}

function ticket(version: string, id: string, extra: string, status = 'open'): void {
  const dir = path.join(projectRoot, 'docs', 'tickets', version)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${id}.md`),
    `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\nstatus: ${status}\n` +
    `assignee: developer\n${extra}created: 2026-01-01\n---\n\nbody\n`)
}

function doctorLines(): string[] {
  const out = execFileSync('python3', [PRDT_CLI, 'doctor'],
    { cwd: projectRoot, encoding: 'utf8', env, timeout: subprocessTimeout('doctor') })
  expect(out).toMatch(/^doctor: (clean|\d+ warning\(s\)) \(non-blocking\)$/m)
  return out.split('\n').filter(l => /^(⚠|✗) (bundles|bundle|carried):/.test(l))
}

beforeEach(() => { if (CAN_RUN) makeFixture() })
afterEach(() => { if (sandbox) fs.rmSync(sandbox, { recursive: true, force: true }) })

describe.skipIf(!CAN_RUN)('index', () => {
  test('bundles keeps order, carried keeps entries; absent keys are None; both known keys', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-11', 'lane: 묶음 2\n')
    ticket('v1.17', 'T-20', 'bundles: [T-11, T-10]\ncarried: [v1.16 gate-met 2026-11-01 none]\n')
    ticket('v1.17', 'T-30', '')
    const hp = path.join(sandbox, 'h.py')
    fs.writeFileSync(hp, String.raw`
import json, sys, sqlite3
from importlib.machinery import SourceFileLoader
import importlib.util
loader = SourceFileLoader('prdt_uut', sys.argv[1])
spec = importlib.util.spec_from_loader('prdt_uut', loader)
mod = importlib.util.module_from_spec(spec); loader.exec_module(mod)
rows = {r['id']: r for r, _, _ in mod.scan_tickets(__import__('pathlib').Path(sys.argv[2]))}
con = sqlite3.connect(':memory:'); con.executescript(mod.SCHEMA); mod.reindex_tickets(__import__('pathlib').Path(sys.argv[2]), con)
print(json.dumps({"rows": {k: [v['bundles'], v['carried']] for k, v in rows.items()},
  "db": con.execute("select id, bundles, carried from ticket_records order by id").fetchall(),
  "known": sorted(k for k in ('bundles','carried') if k in mod._TICKET_KNOWN_KEYS)}))
`)
    const o = JSON.parse(execFileSync('python3', [hp, PRDT_CLI, projectRoot], { encoding: 'utf8', env }))
    expect(o.rows['T-20']).toEqual([['T-11', 'T-10'], ['v1.16 gate-met 2026-11-01 none']])
    expect(o.rows['T-30']).toEqual([null, null])
    expect(o.rows['T-10']).toEqual([null, null])
    expect(o.db).toEqual([['T-20', '["T-11", "T-10"]', '["v1.16 gate-met 2026-11-01 none"]']])
    expect(o.known).toEqual(['bundles', 'carried'])
  })

  test('the new keys are not flagged as unknown relation keys', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-20', 'bundles: [T-10]\n')
    const out = execFileSync('python3', [PRDT_CLI, 'doctor'], { cwd: projectRoot, encoding: 'utf8', env, timeout: subprocessTimeout('doctor') })
    expect(out).not.toMatch(/relation key.*(bundles|carried)|(bundles|carried).*relation/)
  })
})

describe.skipIf(!CAN_RUN)('doctor checks', () => {
  test('compat: no bundles/carried keys → only genuine v1.16+ closed-less done bundle records are named', () => {
    ticket('v0.5', 'T-PATCH-1', 'lane: normal\n', 'done')   // legacy lane: value, silent by the version bound
    ticket('v1.16', 'T-1', 'lane: L1 a\nclosed: 2026-11-01\n', 'done')
    ticket('v1.16', 'T-2', 'lane: L4 b\n', 'done')           // no lane record in this version — still named
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-11', 'lane: 묶음 2\n', 'done')
    const l = doctorLines()
    expect(l).toHaveLength(2)
    expect(l.some(x => x.includes('T-2 is a done bundle record without `closed:`'))).toBe(true)
    expect(l.some(x => x.includes('T-11 is a done bundle record without `closed:`'))).toBe(true)
  })

  test('a duplicate id inside one bundles: list is named', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-20', 'bundles: [T-10, T-10]\n')
    const l = doctorLines()
    expect(l).toHaveLength(1)
    expect(l[0]).toContain('T-20 lists T-10 more than once')
  })

  test('an impossible carried date is malformed', () => {
    ticket('v1.17', 'T-10', 'carried: [v1.16 gate-met 2026-13-45 none, v1.16 gate-met 2026-02-28 none]\n')
    const l = doctorLines()
    expect(l).toHaveLength(1)
    expect(l[0]).toContain('2026-13-45')
  })

  test('a clean lane record set is silent', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n', 'done')
    ticket('v1.17', 'T-11', 'lane: 묶음 2\n')
    ticket('v1.17', 'T-20', 'bundles: [T-10, T-11]\n')
    ticket('v1.17', 'T-39', 'lane: 자투리\n')
    ticket('v1.17', 'T-10b', '')  // an ordinary ticket is never a bundle record
    const l = doctorLines()
    // T-10 is done without closed → exactly that line, nothing else
    expect(l).toHaveLength(1)
    expect(l[0]).toContain('T-10')
    expect(l[0]).toContain('done bundle record without `closed:`')
  })

  test('done bundle record with closed: silent', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\nclosed: 2026-11-10\n', 'done')
    ticket('v1.17', 'T-20', 'bundles: [T-10]\n')
    expect(doctorLines()).toEqual([])
  })

  test('malformed carried entries are named; well-formed ones pass', () => {
    ticket('v1.17', 'T-10',
      'carried: [v1.14 ship-entry 2026-10-22 none, v1.15 gate-met 2026-10-26 dependency, v1.16 intake 2026-11-01 none]\n')
    ticket('v1.17', 'T-11', 'carried: [v1.16 later 2026-11-01 none, v1.16 gate-met 11-01 none, v1.16 gate-met 2026-11-01 whim, v1.16 intake 2026-11-01 dependency]\n')
    ticket('v1.17', 'T-12', 'carried: v1.16 gate-met 2026-11-01 observation\n')
    const l = doctorLines()
    expect(l).toHaveLength(4)
    expect(l.every(x => x.startsWith('⚠ carried: T-11 '))).toBe(true)
  })

  test('bundles id that is not a bundle record of this version: named, three reasons', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.16', 'T-5', 'lane: L1 x\n')
    ticket('v1.17', 'T-6', '')
    ticket('v1.17', 'T-20', 'bundles: [T-10, T-5, T-6, T-999]\n')
    const l = doctorLines()
    expect(l).toHaveLength(3)
    expect(l.find(x => x.includes('T-5,'))).toContain('another version')
    expect(l.find(x => x.includes('T-6,'))).toContain('not a bundle record')
    expect(l.find(x => x.includes('T-999,'))).toContain('not a ticket')
  })

  test('one bundle record in two lane records: named, the earlier lane keeps it', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-20', 'bundles: [T-10]\n')
    ticket('v1.17', 'T-21', 'bundles: [T-10]\n')
    const l = doctorLines()
    expect(l).toHaveLength(2)
    expect(l[0]).toContain('T-10 is in 2 lane records (T-20, T-21)')
    // T-1580: the later record keeps nothing, so it draws no lane — named too
    expect(l[1]).toContain('T-21 holds no bundle record of v1.17')
  })

  test('a bundle record in no bundles: while lane records exist', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    ticket('v1.17', 'T-11', 'lane: 묶음 2\n')
    ticket('v1.17', 'T-20', 'bundles: [T-10]\n')
    const l = doctorLines()
    expect(l).toHaveLength(1)
    expect(l[0]).toContain('bundle record T-11 is in no lane record')
  })

  test('lane: and bundles: on one ticket is an error line (✗)', () => {
    ticket('v1.17', 'T-10', 'lane: 묶음 1\nbundles: [T-11]\n')
    const l = doctorLines()
    expect(l.some(x => x.startsWith('✗ bundles: T-10 has both `lane:` and `bundles:`'))).toBe(true)
  })

  test('lane records of another version do not satisfy this version', () => {
    ticket('v1.16', 'T-1', 'lane: L1 a\n')
    ticket('v1.16', 'T-2', 'bundles: [T-1]\n')
    ticket('v1.17', 'T-10', 'lane: 묶음 1\n')
    expect(doctorLines()).toEqual([])
  })
})
