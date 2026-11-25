/**
 * install.sh replaces installed files atomically — T-1650.
 *
 * OBSERVED (PO, 2026-11-25): an install at 11:02:44 rewrote
 * ~/.prdt/bin/statusline-prdt.sh IN PLACE (`cp src dst` truncates and rewrites the
 * same inode); another session's statusline went blank right after, while the
 * script itself ran fine afterwards. A reader that opens the file between the
 * truncate and the last write sees an empty or half file — and bash reads a script
 * incrementally, so a run already in progress can read the new bytes mid-run.
 *
 * Contract: every file install.sh puts under $PRDT_HOME is written to a temp file
 * in the same directory and renamed over the target, so a concurrent reader sees
 * the old bytes or the new bytes, never a partial file and never a missing one.
 * The discipline/ sync still removes files and dirs the source no longer has.
 *
 * Two payload versions (A = repo tree, B = every file padded with 64 KiB of
 * newlines, which widens the write window) are installed alternately into one
 * sandboxed PRDT_HOME while a reader process loops over every installed file
 * (each read must hash to its A or B content) and runs the installed statusline
 * stand-in (its last line must print). Real ~/.prdt is never touched.
 */

import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { hasJq } from '../helpers/install-fixture'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PAD = '\n'.repeat(65536)
const STATUSLINE_STANDIN =
  '#!/usr/bin/env bash\n' + '# stand-in statusline body line\n'.repeat(4000) + 'echo STATUSLINE-END\n'

function walk(dir: string, rel = ''): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name)
    if (e.isDirectory()) out.push(...walk(dir, r))
    else if (e.isFile()) out.push(r)
  }
  return out
}

function makePayload(root: string, name: string, pad: boolean): string {
  const p = path.join(root, name)
  fs.mkdirSync(p)
  for (const entry of ['discipline', 'agents', 'scripts', 'doctrine.md']) {
    execFileSync('cp', ['-R', path.join(CORE_ROOT, entry), path.join(p, entry)])
  }
  fs.writeFileSync(path.join(p, 'scripts', 'statusline-prdt.sh'), STATUSLINE_STANDIN, { mode: 0o755 })
  if (pad) {
    for (const top of ['discipline', 'scripts']) {
      for (const r of walk(path.join(p, top))) fs.appendFileSync(path.join(p, top, r), PAD)
    }
    fs.appendFileSync(path.join(p, 'doctrine.md'), PAD)
  }
  return p
}

function install(payload: string, env: NodeJS.ProcessEnv) {
  const r = spawnSync('bash', [path.join(payload, 'scripts', 'install.sh')], { env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`install.sh exit ${r.status}: ${r.stderr}`)
}

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

/** Installed files worth reading concurrently: bin, hooks, discipline, doctrine.
 *  `_index.md` menus are excluded — `prdt menus` regenerates them after the copy
 *  (a separate writer, not one of install.sh's copies). */
function snapshot(prdtHome: string): Map<string, string> {
  const m = new Map<string, string>()
  for (const r of walk(prdtHome)) {
    if (!/^(bin|hooks|discipline)\//.test(r) && r !== 'doctrine.md') continue
    if (r.endsWith('_index.md') || r.includes('__pycache__')) continue
    m.set(r, sha(fs.readFileSync(path.join(prdtHome, r))))
  }
  return m
}

const READER = String.raw`
import hashlib, json, os, subprocess, sys
spec = json.load(open(sys.argv[1]))
home, stop, out = spec["home"], spec["stop"], spec["out"]
allowed = {k: set(v) for k, v in spec["allowed"].items()}
statusline = os.path.join(home, "bin", "statusline-prdt.sh")
reads = execs = 0
fails = []
while not os.path.exists(stop):
    for rel, ok in allowed.items():
        try:
            with open(os.path.join(home, rel), "rb") as f:
                h = hashlib.sha256(f.read()).hexdigest()
        except OSError as e:
            fails.append(f"{rel}: {e.__class__.__name__}")
            continue
        reads += 1
        if h not in ok:
            fails.append(f"{rel}: partial/unknown content")
    r = subprocess.run(["bash", statusline], capture_output=True, text=True)
    execs += 1
    if r.returncode != 0 or not r.stdout.rstrip().endswith("STATUSLINE-END"):
        fails.append(f"statusline run: rc={r.returncode} tail={r.stdout[-40:]!r} err={r.stderr[-200:]!r}")
json.dump({"reads": reads, "execs": execs, "fails": fails[:50], "nfails": len(fails)}, open(out, "w"))
`

describe.skipIf(!hasJq())('install.sh atomic replace (T-1650)', () => {
  test('a concurrent reader never sees a partial or missing installed file', async () => {
    const root = fs.realpathSync(tmpDir('core-install-atomic-'))
    const a = makePayload(root, 'payload-a', false)
    const b = makePayload(root, 'payload-b', true)
    const home = path.join(root, 'home')
    const prdtHome = path.join(root, 'prdt')
    const claudeDir = path.join(root, 'claude')
    for (const d of [home, prdtHome, claudeDir]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{}')
    const env = { ...process.env, HOME: home, PRDT_HOME: prdtHome, CLAUDE_DIR: claudeDir }

    install(a, env)
    const snapA = snapshot(prdtHome)
    install(b, env)
    const snapB = snapshot(prdtHome)
    expect([...snapA.keys()].sort()).toEqual([...snapB.keys()].sort())
    const allowed: Record<string, string[]> = {}
    for (const [k, v] of snapA) allowed[k] = [v, snapB.get(k)!]
    expect(Object.keys(allowed).length).toBeGreaterThan(100)

    const stop = path.join(root, 'stop')
    const out = path.join(root, 'reader.json')
    const specPath = path.join(root, 'spec.json')
    const readerPath = path.join(root, 'reader.py')
    fs.writeFileSync(specPath, JSON.stringify({ home: prdtHome, stop, out, allowed }))
    fs.writeFileSync(readerPath, READER)
    const reader = spawn('python3', ['-I', readerPath, specPath], { stdio: 'ignore' })
    const exited = new Promise<number | null>((res) => reader.on('exit', (c) => res(c)))
    try {
      for (let i = 0; i < 6; i++) install(i % 2 === 0 ? a : b, env)
    } finally {
      fs.writeFileSync(stop, '')
      const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 30000))])
      if (code === 'timeout') reader.kill('SIGKILL')
    }
    const result = JSON.parse(fs.readFileSync(out, 'utf8'))
    expect(result.execs).toBeGreaterThan(5)
    expect(result.reads).toBeGreaterThan(500)
    expect(result.fails).toEqual([])

    // no temp file left behind anywhere in the installed tree
    expect(walk(prdtHome).filter((r) => r.includes('.prdt-new.'))).toEqual([])
  }, 180000)

  test('discipline sync still removes stale files and dirs, keeps modes', () => {
    const root = fs.realpathSync(tmpDir('core-install-atomic-stale-'))
    const a = makePayload(root, 'payload', false)
    const home = path.join(root, 'home')
    const prdtHome = path.join(root, 'prdt')
    const claudeDir = path.join(root, 'claude')
    for (const d of [home, prdtHome, claudeDir]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{}')
    const env = { ...process.env, HOME: home, PRDT_HOME: prdtHome, CLAUDE_DIR: claudeDir }
    install(a, env)

    const disc = path.join(prdtHome, 'discipline')
    fs.writeFileSync(path.join(disc, 'zz-stale.md'), 'old')
    fs.mkdirSync(path.join(disc, 'zz-stale-dir', 'nested'), { recursive: true })
    fs.writeFileSync(path.join(disc, 'zz-stale-dir', 'nested', 'x.md'), 'old')
    fs.writeFileSync(path.join(disc, 'po', '.doctrine.md.prdt-new.AbC123'), 'leftover')
    install(a, env)

    expect(fs.existsSync(path.join(disc, 'zz-stale.md'))).toBe(false)
    expect(fs.existsSync(path.join(disc, 'zz-stale-dir'))).toBe(false)
    expect(fs.existsSync(path.join(disc, 'po', '.doctrine.md.prdt-new.AbC123'))).toBe(false)
    const srcFiles = walk(path.join(a, 'discipline')).sort()
    expect(walk(disc).sort()).toEqual(srcFiles)
    for (const r of srcFiles.filter((f) => !f.endsWith('_index.md'))) {
      expect(fs.readFileSync(path.join(disc, r))).toEqual(fs.readFileSync(path.join(a, 'discipline', r)))
    }
    for (const f of ['bin/prdt', 'bin/statusline-prdt.sh', 'hooks/prdt-session-start.sh']) {
      expect(fs.statSync(path.join(prdtHome, f)).mode & 0o111).not.toBe(0)
    }
    expect(fs.statSync(path.join(prdtHome, 'doctrine.md')).mode & 0o777).toBe(0o644)
  }, 60000)
})
