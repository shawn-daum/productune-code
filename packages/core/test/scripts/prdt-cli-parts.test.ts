/**
 * prdt-cli-parts.test.ts — T-1585: the CLI body executes its per-command parts (prdt_cmd/<name>.py)
 * into its own namespace. In-process: every listed part exists and its names land on the body module;
 * a part never replaces the body's docstring (`prdt --help` description); a missing part fails the
 * load naming the file and the repair; `track merge` maps a part change to the wrapper's tests.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { test, expect } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')

const PY = String.raw`
import ast, importlib.machinery, importlib.util, json, os, sys
body = sys.argv[1]
sys.path.insert(0, os.path.dirname(body))
l = importlib.machinery.SourceFileLoader("prdt_cli_t1585", body)
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("prdt_cli_t1585", l))
try:
    l.exec_module(m)
except ImportError as e:
    print(json.dumps({"error": str(e)})); sys.exit(0)
src = open(body, encoding="utf-8").read()
print(json.dumps({
    "parts": list(m.CLI_PARTS),
    "files": [os.path.isfile(os.path.join(os.path.dirname(body), "prdt_cmd", p + ".py")) for p in m.CLI_PARTS],
    "has_usage": callable(getattr(m, "cmd_usage", None)) and callable(getattr(m, "cmd_estimate", None)),
    "doc_same": m.__doc__ == ast.get_docstring(ast.parse(src), clean=False),
    "helpers": [h for h in m.BIN_HELPER_MODULES if h.startswith("prdt_cmd/")],
    "names": sorted(m._track_names_of("packages/core/scripts/prdt_cmd/usage.py")),
    "calls": [n.args[0].value for n in ast.walk(ast.parse(src)) if isinstance(n, ast.Call)
              and isinstance(n.func, ast.Name) and n.func.id == "_cli_part"
              and len(n.args) == 1 and isinstance(n.args[0], ast.Constant)],
    "on_disk": sorted(f[:-3] for f in os.listdir(os.path.join(os.path.dirname(body), "prdt_cmd")) if f.endswith(".py")),
}))
`

function load(body: string) {
  const r = spawnSync('python3', ['-c', PY, body], { encoding: 'utf8', timeout: subprocessTimeout('cli') })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

test('every listed part ships, loads into the body namespace, and leaves the body docstring alone', () => {
  const out = load(path.join(SCRIPTS, 'prdt_cli.py'))
  expect(out.parts).toContain('usage')
  expect(out.files.every(Boolean)).toBe(true)
  expect(out.has_usage).toBe(true)
  expect(out.doc_same).toBe(true)
  expect(out.helpers).toEqual(out.parts.map((p: string) => `prdt_cmd/${p}.py`))
  // a part change selects the tests that exec the wrapper or load the body in-process
  expect(out.names).toEqual(expect.arrayContaining(["'scripts', 'prdt'", 'prdt_cli', 'prdtSource']))
})

test('CLI_PARTS, the body\'s `_cli_part(name)` calls and prdt_cmd/*.py name the same parts, each called once', () => {
  // CLI_PARTS is what install.sh · the GUI mirror · doctor ship and check: a part called but unlisted would
  // load from the repo yet be missing from an install; a listed part never called would never run
  const out = load(path.join(SCRIPTS, 'prdt_cli.py'))
  expect([...out.calls].sort()).toEqual([...new Set(out.calls as string[])].sort())
  expect([...out.calls].sort()).toEqual([...out.parts].sort())
  expect(out.on_disk).toEqual([...out.parts].sort())
})

test('a missing part fails the load, naming the file and the repair', () => {
  const dir = tmpDir('prdt-t1585-parts-')
  try {
    copyPrdtCli(path.join(SCRIPTS, 'prdt'), path.join(dir, 'prdt'))
    fs.rmSync(path.join(dir, 'prdt_cmd', 'usage.py'))
    const out = load(path.join(dir, 'prdt_cli.py'))
    expect(out.error).toContain(path.join(fs.realpathSync(dir), 'prdt_cmd', 'usage.py'))
    expect(out.error).toContain('install.sh')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
