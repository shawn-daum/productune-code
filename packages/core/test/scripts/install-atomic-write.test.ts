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

  // T-1650 grill (QA d-v117-t1650-qa1): what the old `cp` did that the first temp+rename cut dropped.
  // One fresh install under umask 077 with every planted condition at once (installs are ~3 s each).
  test('file symlinks are written through, leftovers swept everywhere, modes follow umask', () => {
    const root = fs.realpathSync(tmpDir('core-install-atomic-grill-'))
    const a = makePayload(root, 'payload', false)
    const home = path.join(root, 'home')
    const prdtHome = path.join(root, 'prdt')
    const claudeDir = path.join(root, 'claude')
    const ext = path.join(root, 'ext')
    const realAgents = path.join(root, 'real-agents')
    for (const d of [home, prdtHome, claudeDir, ext, realAgents, path.join(prdtHome, 'bin', 'prdt_cmd'), path.join(prdtHome, 'hooks')]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{}')
    // directory symlink: ~/.claude/agents -> real-agents (written into, link kept — unchanged behavior)
    fs.symlinkSync(realAgents, path.join(claudeDir, 'agents'))
    // file symlinks: agents/prdt-qa.md -> ext/prdt-qa.md, bin/statusline-prdt.sh -> ext/statusline-prdt.sh
    fs.writeFileSync(path.join(ext, 'prdt-qa.md'), 'old agent')
    fs.symlinkSync(path.join(ext, 'prdt-qa.md'), path.join(realAgents, 'prdt-qa.md'))
    fs.writeFileSync(path.join(ext, 'statusline-prdt.sh'), 'old statusline', { mode: 0o755 })
    fs.symlinkSync(path.join(ext, 'statusline-prdt.sh'), path.join(prdtHome, 'bin', 'statusline-prdt.sh'))
    // leftover temps from a killed run in every directory the installer writes
    const leftovers = [
      path.join(prdtHome, 'bin', '.prdt.prdt-new.Ab12_x'),
      path.join(prdtHome, 'bin', 'prdt_cmd', '.menus.py.prdt-new.Cd34yz'),
      path.join(prdtHome, 'hooks', '.prdt-session-start.sh.prdt-new.Ef56gh'),
      path.join(realAgents, '.prdt-po.md.prdt-new.Gh78ij'),
      path.join(prdtHome, '.doctrine.md.prdt-new.Ij90kl'),
    ]
    for (const f of leftovers) fs.writeFileSync(f, 'leftover')
    // look-alikes that are not our temp shape stay
    const keepers = [path.join(prdtHome, 'bin', 'prdt-new.notes'), path.join(realAgents, 'my.prdt-new.md.bak.')]
    for (const f of keepers) fs.writeFileSync(f, 'mine')

    const r = spawnSync('bash', ['-c', 'umask 077; exec bash "$0"', path.join(a, 'scripts', 'install.sh')], {
      env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CLAUDE_DIR: claudeDir },
      encoding: 'utf8',
    })
    if (r.status !== 0) throw new Error(`install.sh exit ${r.status}: ${r.stderr}`)

    // (1) file symlinks kept, their targets carry the new bytes; the dir symlink kept
    for (const [link, real, src] of [
      [path.join(realAgents, 'prdt-qa.md'), path.join(ext, 'prdt-qa.md'), path.join(a, 'agents', 'prdt-qa.md')],
      [path.join(prdtHome, 'bin', 'statusline-prdt.sh'), path.join(ext, 'statusline-prdt.sh'), path.join(a, 'scripts', 'statusline-prdt.sh')],
    ]) {
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      expect(fs.readlinkSync(link)).toBe(real)
      expect(fs.readFileSync(real)).toEqual(fs.readFileSync(src))
    }
    expect(fs.lstatSync(path.join(claudeDir, 'agents')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(path.join(realAgents, 'prdt-po.md'))).toEqual(fs.readFileSync(path.join(a, 'agents', 'prdt-po.md')))

    // (2) leftovers swept from bin/, bin/prdt_cmd/, hooks/, agents/, PRDT_HOME top level; look-alikes kept
    for (const f of leftovers) expect(fs.existsSync(f), f).toBe(false)
    for (const f of keepers) expect(fs.readFileSync(f, 'utf8')).toBe('mine')
    for (const d of [prdtHome, path.join(prdtHome, 'bin'), path.join(prdtHome, 'hooks'), realAgents, ext]) {
      expect(fs.readdirSync(d).filter((n) => n.includes('.prdt-new.') && n.startsWith('.'))).toEqual([])
    }

    // (4) modes = source bits under umask 077, as `cp` gave a new file
    const mode = (p: string) => fs.statSync(p).mode & 0o777
    expect(mode(path.join(prdtHome, 'doctrine.md'))).toBe(0o600)
    expect(mode(path.join(prdtHome, 'bin', 'prdt'))).toBe(0o700)
    expect(mode(path.join(prdtHome, 'hooks', 'prdt-session-start.sh'))).toBe(0o700)
    expect(mode(path.join(realAgents, 'prdt-po.md'))).toBe(0o600)
    expect(mode(path.join(prdtHome, 'discipline', 'contracts.md'))).toBe(0o600)
    expect(mode(path.join(prdtHome, 'discipline', 'developer', 'playbooks', '_index.md'))).toBe(0o600)
  }, 60000)
})

// (3) `prdt menus` writes playbooks/_index.md via temp + os.replace, keeping the old file's mode.
describe('prdt menus write_menu (T-1650)', () => {
  const CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
  const DRIVER = String.raw`
import importlib.util, importlib.machinery, os, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
m.write_menu(sys.argv[2], sys.argv[3])
`
  test('replaces the file (new inode, never truncated in place), keeps its mode', () => {
    const root = fs.realpathSync(tmpDir('core-menus-atomic-'))
    const home = path.join(root, 'home')
    fs.mkdirSync(home)
    const idx = path.join(root, '_index.md')
    fs.writeFileSync(idx, 'old menu')
    fs.chmodSync(idx, 0o600)
    const before = fs.statSync(idx).ino
    execFileSync('python3', ['-c', DRIVER, CLI, idx, 'new menu\n'], {
      env: { ...process.env, HOME: home, PRDT_HOME: path.join(root, 'prdt') },
      cwd: root,
    })
    expect(fs.readFileSync(idx, 'utf8')).toBe('new menu\n')
    expect(fs.statSync(idx).ino).not.toBe(before)
    expect(fs.statSync(idx).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([])
    // the live CLI's menus step goes through write_menu, not an in-place write_text
    const src = fs.readFileSync(path.join(CORE_ROOT, 'scripts', 'prdt_cmd', 'menus.py'), 'utf8')
    expect(src).not.toMatch(/_index\.md"\)\.write_text/)
  })
})

