/**
 * tmp-dir.ts — T-1632. `tmpDir(prefix)` is `fs.mkdtempSync(path.join(os.tmpdir(), prefix))`
 * plus its removal: every dir it returns is removed after the test file's last test
 * (one `afterAll`, registered when a test file first imports this module).
 *
 * WHY: core test files made ~640k temp dirs in the developer's TMPDIR and removed
 * few of them (measured 2026-11-23); T-1631 then measured what that costs. A dir a
 * test makes some other way (a subprocess, a raw mkdtemp) is not tracked here and
 * still has to be removed by that test: scripts/vitest-tmpdir-verdict.ts fails the
 * run on any entry left in the run's TMPDIR.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll } from 'vitest'

const made: string[] = []

/** Remove `dir`; a tree a test left read-only gets its write bits back first. */
export function removeTree(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
    return
  } catch { /* EACCES under a chmod'd subdir — open it up and retry */ }
  const open = (p: string): void => {
    let st: fs.Stats
    try { st = fs.lstatSync(p) } catch { return }
    if (!st.isDirectory()) return
    try { fs.chmodSync(p, 0o700) } catch { /* not ours to open */ }
    let names: string[] = []
    try { names = fs.readdirSync(p) } catch { return }
    for (const n of names) open(path.join(p, n))
  }
  open(dir)
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* the TMPDIR verdict reports it */ }
}

try {
  afterAll(() => { for (const d of made.splice(0)) removeTree(d) })
} catch { /* imported outside a collecting test file (e.g. inside a running test): nothing to hook */ }

export function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.push(dir)
  return dir
}
