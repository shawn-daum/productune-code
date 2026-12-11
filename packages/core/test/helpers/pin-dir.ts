/**
 * pin-dir.ts — T-1785. A dir for a sandbox hooks.conf pin whose real path chain passes the readers' pin check
 * (every dir up to / owned by root or this uid, writable by no group or other).
 *
 * WHY: the full suite runs with TMPDIR=/tmp, so tmpDir() lands under /private/tmp (1777) and every sandbox pin
 * there fails the check by design (reproduced: hook-conf-pubkey-swap preconditions 'on default'). The production
 * check stays as it is; the test pin moves. tmpDir() is used when its chain passes, else a dir under
 * packages/core/.test-pins/ (a repo path), removed after the test file's last test.
 */
import fs from 'fs'
import path from 'path'
import { afterAll } from 'vitest'
import { tmpDir } from './tmp-dir'

const made: string[] = []
const ROOT = path.resolve(__dirname, '..', '..', '.test-pins')

/** True when `dir` and every dir above its real path are owned by root or this uid and not group/other writable. */
export function pinChainOk(dir: string): boolean {
  let p = fs.realpathSync(dir)
  for (;;) {
    const st = fs.statSync(p)
    if ((st.uid !== 0 && st.uid !== process.getuid!()) || (st.mode & 0o022)) return false
    if (path.dirname(p) === p) return true
    p = path.dirname(p)
  }
}

/** A fresh dir to hold `prdt/hooks-conf.pub` in a sandbox. */
export function pinDir(prefix: string): string {
  const t = tmpDir(prefix)
  if (pinChainOk(t)) return t
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o755 })
  const d = fs.mkdtempSync(path.join(ROOT, prefix))
  made.push(d)
  return d
}

try {
  afterAll(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true })
    try { fs.rmdirSync(ROOT) } catch { /* not empty: another file's pins still in use */ }
  })
} catch { /* imported outside a collecting test file */ }
