/**
 * scratch-cwd.ts — T-1632. A small empty dir to hand a subprocess (or a hook
 * event's `cwd`) where a test only needs "some dir that is not a project".
 *
 * Never `os.tmpdir()` itself: T-1631 measured `python3` started with cwd =
 * TMPDIR listing that dir on every import (15-38 s per process with ~600k
 * entries). Call once at a test file's module scope; removed after its last test.
 */
import { tmpDir } from './tmp-dir'

export function scratchCwd(): string {
  return tmpDir('prdt-scratch-cwd-')
}
