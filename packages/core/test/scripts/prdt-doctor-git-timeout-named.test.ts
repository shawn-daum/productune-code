/**
 * T-1667 — the doctor's remaining git sites name a git timeout, never an empty result.
 * Function-level (SourceFileLoader) per fact--test-suite §doctor: `_git` / `_meta_git` are
 * replaced with a stub that raises TimeoutExpired, so no real git has to be slow.
 *   - ticket_close_drift_warnings: code-repo `git log`, and meta `git log` (close times)
 *   - _build_gate_met → _build_entry_date: meta `git log` of po-state.json
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = process.env.T1667_PRDT_CLI || path.join(CORE_ROOT, 'scripts', 'prdt')
const PYTHON3 = spawnSync('which', ['python3']).status === 0

const LOADER = `
import importlib.util, importlib.machinery, sys, json, subprocess
from pathlib import Path
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
root = Path(sys.argv[2])
(root / "meta.git").mkdir(parents=True, exist_ok=True)
(root / "meta.git" / "HEAD").write_text("ref: refs/heads/main\\n")
m.meta_git_dir = lambda r: root / "meta.git"
def boom(*a, **k):
    raise subprocess.TimeoutExpired("git", k.get("timeout", 10))
`

function py(body: string): any {
  const root = tmpDir('prdt-t1667-')
  const r = spawnSync('python3', ['-c', LOADER + body, PRDT_CLI, root], {
    encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, PRDT_DOCTOR_GIT_TIMEOUT_S: '0.001', PRDT_README_GIT_TIMEOUT_S: '0.001' },
  })
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}

describe.skipIf(!PYTHON3)('T-1667 git timeout is named, never empty', () => {
  test('close drift: a code-repo git log timeout is a named warning', () => {
    const out = py(`
m._meta_status_done_times = lambda r: {}
m.code_root = lambda r: root
m._git = boom
print(json.dumps(m.ticket_close_drift_warnings(root, {"T-1": {"status": "done", "closed": "2026-01-01"}})))
`)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/close-drift: code `git log` did not answer within 0\.001 s/)
  })

  test('close drift: a meta git log timeout is a named warning, not a silent closed: fallback', () => {
    const out = py(`
m._meta_git = boom
m._git = lambda *a, **k: (_ for _ in ()).throw(AssertionError("code git must not be reached"))
print(json.dumps(m.ticket_close_drift_warnings(root, {"T-1": {"status": "done", "closed": "2026-01-01"}})))
`)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/close-drift: meta `git log` did not answer within 0\.001 s/)
  })

  test('build gate: a meta git log timeout names itself in the slice note, not "no meta-git record"', () => {
    const out = py(`
m._meta_git = boom
m.lanes_for = lambda r, l: []
tk = [{"id": "T-1", "status": "open", "created": "2026-01-01"}]
met, note, date = m._build_gate_met(root, None, tk, "v1.0")
print(json.dumps([met, note, date]))
`)
    expect(out[0]).toBe(false)
    expect(out[1]).toMatch(/did not answer within 0\.001 s/)
    expect(out[1]).not.toMatch(/no meta-git record/)
  })
})
