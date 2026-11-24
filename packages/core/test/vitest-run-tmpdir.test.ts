/**
 * vitest-run-tmpdir.test.ts — T-1632. The per-run TMPDIR guard fires on a
 * leftover, ignores the harness dir, reports before it removes, and never
 * removes a dir outside `prdt-vitest-runs/`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'node:module'
import { test, expect, afterEach, beforeEach } from 'vitest'
import { tmpDir } from './helpers/tmp-dir'

const cjs = createRequire(import.meta.url)
const runTmp = cjs('../../../scripts/vitest-run-tmpdir.cjs') as {
  arm: (base?: string) => { dir: string; harness: string }
  verify: (dir?: string) => { ok: boolean; report: string; leftovers: string[] }
  dispose: (dir?: string) => boolean
  prefixOf: (name: string) => string
}

let base: string
beforeEach(() => { base = tmpDir('prdt-runtmp-test-') })
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }) })

test('this run itself: TMPDIR is the armed per-run dir, not the real one', () => {
  const dir = process.env.PRDT_VITEST_RUN_TMPDIR
  expect(dir).toBeTruthy()
  expect(os.tmpdir()).toBe(dir)
  expect(path.basename(path.dirname(dir!))).toBe('prdt-vitest-runs')
})

test('an empty run dir (harness dir only) passes', () => {
  const { dir, harness } = runTmp.arm(base)
  fs.mkdirSync(path.join(harness, 'productune-vitest-home'))
  fs.writeFileSync(path.join(harness, 'stub'), '')
  expect(runTmp.verify(dir)).toEqual({ ok: true, report: '', leftovers: [] })
})

test('a leftover entry fails the verdict and is named by its prefix', () => {
  const { dir } = runTmp.arm(base)
  fs.mkdtempSync(path.join(dir, 'prdt-t490-proj-'))
  fs.mkdtempSync(path.join(dir, 'prdt-t490-proj-'))
  fs.writeFileSync(path.join(dir, 'tmpabc123'), '')
  const r = runTmp.verify(dir)
  expect(r.ok).toBe(false)
  expect(r.leftovers).toHaveLength(3)
  expect(r.report).toMatch(/T-1632 TMPDIR LEAK: 3 entries/)
  expect(r.report).toMatch(/\s2\s+prdt-t490-proj\n/)
})

test('fixed-name per-uid caches reused across runs are not leftovers; look-alikes still are', () => {
  const { dir } = runTmp.arm(base)
  const uid = process.getuid!()
  for (const n of ['node-compile-cache', `playwright-transform-cache-${uid}`, `prdt-stage-hist-${uid}`]) {
    fs.mkdirSync(path.join(dir, n))
  }
  expect(runTmp.verify(dir).ok).toBe(true)
  fs.mkdirSync(path.join(dir, `prdt-stage-hist-${uid + 1}`))
  fs.mkdirSync(path.join(dir, 'node-compile-cache-x'))
  expect(runTmp.verify(dir).leftovers).toEqual(['node-compile-cache-x', `prdt-stage-hist-${uid + 1}`])
})

test('dispose removes the run dir after verify, and nothing outside prdt-vitest-runs/', () => {
  // A run started with PRDT_VITEST_KEEP_TMPDIR=1 (inspection mode) makes dispose
  // a no-op by design; this case asserts the default path, so unset it here.
  const keep = process.env.PRDT_VITEST_KEEP_TMPDIR
  delete process.env.PRDT_VITEST_KEEP_TMPDIR
  try {
  const { dir } = runTmp.arm(base)
  fs.mkdirSync(path.join(dir, 'leak'))
  expect(runTmp.verify(dir).ok).toBe(false)
  expect(runTmp.dispose(dir)).toBe(true)
  expect(fs.existsSync(dir)).toBe(false)
  const outside = fs.mkdtempSync(path.join(base, 'not-a-run-'))
  expect(runTmp.dispose(outside)).toBe(false)
  expect(fs.existsSync(outside)).toBe(true)
  } finally {
    if (keep === undefined) delete process.env.PRDT_VITEST_KEEP_TMPDIR
    else process.env.PRDT_VITEST_KEEP_TMPDIR = keep
  }
})

test('arm sweeps a run dir whose owning pid is gone, keeps a live one', () => {
  const runs = path.join(base, 'prdt-vitest-runs')
  fs.mkdirSync(runs)
  const dead = path.join(runs, '999999-dead00')
  const live = path.join(runs, `${process.ppid}-live00`)
  fs.mkdirSync(dead)
  fs.mkdirSync(live)
  runTmp.arm(base)
  expect(fs.existsSync(dead)).toBe(false)
  expect(fs.existsSync(live)).toBe(true)
})

test('prefixOf strips the mkdtemp suffix only', () => {
  expect(runTmp.prefixOf('prdt-t490-proj-AbC123')).toBe('prdt-t490-proj')
  expect(runTmp.prefixOf('wt-guard-x9Y8z7')).toBe('wt-guard')
})
