/**
 * track-load-closure.test.ts — T-1641: merge-time relevant-test selection.
 *   load closure: a change to a module the CLI body or a hook imports (prdt_lanes.py · prdt_safe_fs.py) selects
 *     every test that names a script loading it — the wrapper, the body, the hook — not only tests naming the file;
 *     a mere mention (an install copy list) is no edge.
 *   CLI run record: a test that reaches a command only through a hook or a GUI IPC path (its text never names the
 *     CLI) is selected from its test-read-map "c" record when that command's code changes.
 *   delete · rename (dev2): the merged diff lists both sides of a rename and deleted paths, and a path missing
 *     from the post-change tree still selects through the loaders that name it.
 *   loader shapes (dev2): `python3 -c "import m"`, `importlib.import_module("m")`, a by-path loader whose path sits
 *     on an earlier line or a later argument line, and a viewer lib .mjs importing a module inside a code string.
 * In-process: `_track_relevant_set` of the real CLI body over a small git fixture and a vitest `list` shim.
 */
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { test, expect, beforeAll } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const BODY = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')
const S = 'packages/core/scripts/'

const PY = String.raw`
import importlib.machinery, importlib.util, json, os, sys, io, contextlib
body, wt, base, mp = sys.argv[1:5]
sys.path.insert(0, os.path.dirname(body))
l = importlib.machinery.SourceFileLoader("prdt_cli_t1641", body)
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("prdt_cli_t1641", l))
l.exec_module(m)
# "merge" = the changed list the merge computes from the diff base..HEAD
changed = m._track_merge_changed(wt, base) if sys.argv[5] == "merge" else json.loads(sys.argv[5])
# a record of the test's current text (hash matches), as a green traced run writes it
tmap = {t: {"f": set(), "d": set(), "t": set(), "c": set(c), "h": m._track_test_hash(os.path.join(wt, t))}
        for t, c in json.loads(mp).items()}
with contextlib.redirect_stdout(io.StringIO()):
    plan, _c, _t, _h, _f = m._track_relevant_set(wt, base, changed, tmap)
print(json.dumps({"sel": sorted(os.path.basename(f) for _p, _v, fs, _e in plan for f in fs), "changed": sorted(changed)}))
`

const SHIM = '#!/bin/sh\n[ "$1" = list ] || exit 0\nfor a in "$@"; do [ "$a" = --changed ] && { echo "[]"; exit 0; }; done\n' +
  'printf "["; sep=""; for t in test/*.test.ts; do printf "%s{\\"file\\":\\"%s/%s\\"}" "$sep" "$PWD" "$t"; sep=","; done; echo "]"\n'

const CLI_BODY = [
  'from prdt_lanes import lane', '_cli_part("part")',
  'def helper():', '    return 1', 'def cmd_alpha(args):', '    return helper()', 'def cmd_beta(args):', '    return 2',
  'def main():', '    sub = object()',
  '    p = sub.add_parser("alpha")', '    p.set_defaults(fn=cmd_alpha)',
  '    p = sub.add_parser("beta")', '    p.set_defaults(fn=part_fn)', '',
].join('\n')

const FILES: Record<string, string> = {
  'pkg/vitest.config.ts': 'export default {}\n',
  [`${S}prdt`]: 'import os\nfrom importlib.machinery import SourceFileLoader\n_BODY = os.path.join(_HERE, "prdt_cli.py")\nexec(SourceFileLoader("prdt_cli", _BODY).get_code("prdt_cli"), globals())\n',
  [`${S}prdt_cli.py`]: CLI_BODY,
  [`${S}prdt_cmd/part.py`]: 'def part_fn(args):\n    return 3\n',
  [`${S}prdt_lanes.py`]: 'from prdt_safe_fs import safe\ndef lane():\n    return 1\n',
  [`${S}prdt_safe_fs.py`]: 'def safe():\n    return 1\n',
  [`${S}hooks/c-hook.sh`]: 'python3 -c "import prdt_safe_fs; print(1)"\n',
  [`${S}hooks/im-hook.sh`]: 'python3 - <<PY\nimport importlib\nm = importlib.import_module("prdt_safe_fs")\nPY\n',
  [`${S}hooks/spec-hook.sh`]: 'python3 - <<PY\nsrc = os.path.join(here, "prdt_safe_fs.py")\nspec = importlib.util.spec_from_file_location("x", src)\nPY\n',
  [`${S}hooks/specml-hook.sh`]: 'python3 - <<PY\nspec = importlib.util.spec_from_file_location(\n    "x",\n    os.path.join(here, "prdt_safe_fs.py"),\n)\nPY\n',
  [`${S}hooks/other-hook.sh`]: 'cp prdt_safe_fs.py "$d"\npython3 - <<PY\nspec = importlib.util.spec_from_file_location("y", other)\nPY\n',
  'packages/viewer/lib/collect.mjs': "const code = 'import sys,json\\nsys.path.insert(0,sys.argv[3])\\nimport prdt_lanes as m\\nprint(1)'\n",
  [`${S}hooks/lane-hook.sh`]: 'python3 - <<PY\nimport prdt_lanes\nPY\n',
  [`${S}hooks/cli-hook.sh`]: '"${PRDT_BIN:-$PRDT_HOME/bin/prdt}" alpha\n',
  [`${S}hooks/gate-hook.sh`]: 'python3 - <<PY\nspec = importlib.util.spec_from_file_location("prdt_cli", os.path.join(here, "prdt_cli.py"))\nPY\n',
  [`${S}hooks/note-hook.sh`]: '# reads prdt_lanes.py lanes (a comment is no edge)\necho hi\n',
  [`${S}install.sh`]: 'cp prdt_lanes.py "$dest"\n',
  'pkg/test/wrapper.test.ts': "run(path.join(ROOT, 'scripts', 'prdt'), 'beta')\n",
  'pkg/test/lane.test.ts': "const H = path.join(ROOT, 'hooks', 'lane-hook.sh')\n",
  'pkg/test/cli.test.ts': "const H = path.join(ROOT, 'hooks', 'cli-hook.sh')\n",
  'pkg/test/gate.test.ts': "const H = path.join(ROOT, 'hooks', 'gate-hook.sh')\n",
  'pkg/test/note.test.ts': "const H = path.join(ROOT, 'hooks', 'note-hook.sh')\n",
  'pkg/test/install.test.ts': "const I = path.join(ROOT, 'scripts', 'install.sh')\n",
  'pkg/test/ipc.test.ts': "await ipc.invoke('project:create')\n",
  'pkg/test/plain.test.ts': 'expect(1).toBe(1)\n',
  'pkg/test/c.test.ts': "const H = path.join(ROOT, 'hooks', 'c-hook.sh')\n",
  'pkg/test/im.test.ts': "const H = path.join(ROOT, 'hooks', 'im-hook.sh')\n",
  'pkg/test/spec.test.ts': "const H = path.join(ROOT, 'hooks', 'spec-hook.sh')\n",
  'pkg/test/specml.test.ts': "const H = path.join(ROOT, 'hooks', 'specml-hook.sh')\n",
  'pkg/test/other.test.ts': "const H = path.join(ROOT, 'hooks', 'other-hook.sh')\n",
  'pkg/test/viewer.test.ts': "import { collect } from '../lib/collect.mjs'\n",
}

let wt: string
let base: string
const git = (...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: wt, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim()
}

beforeAll(() => {
  wt = fs.realpathSync(tmpDir('prdt-t1641-'))
  for (const [f, body] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true })
    fs.writeFileSync(path.join(wt, f), body)
  }
  const bin = path.join(wt, 'pkg', 'node_modules', '.bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'vitest'), SHIM, { mode: 0o755 })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'base')
  base = git('rev-parse', 'HEAD')
})

// one change on top of base per call; the commit is undone after the selection is read. `changed` = the
// changed list given to the selection, or "merge" = the list the merge derives from the diff base..HEAD.
function run(mutate: () => void, changed: string[] | 'merge', map: Record<string, string[]> = {}): { sel: string[], changed: string[] } {
  mutate()
  git('add', '-A')
  git('commit', '-qm', 'change')
  try {
    const r = spawnSync('python3', ['-B', '-c', PY, BODY, wt, base, JSON.stringify(map), changed === 'merge' ? 'merge' : JSON.stringify(changed)],
      { encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(r.status, r.stderr).toBe(0)
    return JSON.parse(r.stdout)
  } finally {
    git('reset', '-q', '--hard', base)
  }
}

function select(file: string, edit: (s: string) => string, map: Record<string, string[]> = {}): string[] {
  return run(() => fs.writeFileSync(path.join(wt, file), edit(fs.readFileSync(path.join(wt, file), 'utf8'))), [file], map).sel
}

const REC = { 'pkg/test/ipc.test.ts': ['beta'], 'pkg/test/install.test.ts': ['menus'], 'pkg/test/plain.test.ts': [] }

test('load closure: a prdt_lanes.py change selects the tests naming the wrapper, the importing hook, a hook running the CLI and one loading the body — not a mention-only or comment-only script', () => {
  const sel = select(`${S}prdt_lanes.py`, (s) => s.replace('return 1', 'return 2'))
  expect(sel).toEqual(['cli.test.ts', 'gate.test.ts', 'lane.test.ts', 'viewer.test.ts', 'wrapper.test.ts'])
})

test('CLI run record: with the map, a module the body imports also selects every test recorded running any command (install · GUI IPC), never one with no record', () => {
  const sel = select(`${S}prdt_lanes.py`, (s) => s.replace('return 1', 'return 2'), REC)
  expect(sel).toEqual(['cli.test.ts', 'gate.test.ts', 'install.test.ts', 'ipc.test.ts', 'lane.test.ts', 'viewer.test.ts', 'wrapper.test.ts'])
})

test('CLI run record: a part change (file-level, every command) selects the IPC test recorded running a command', () => {
  const sel = select(`${S}prdt_cmd/part.py`, (s) => s.replace('return 3', 'return 4'), REC)
  expect(sel).toContain('ipc.test.ts')
  expect(sel).toContain('install.test.ts')
  expect(sel).not.toContain('plain.test.ts')
  expect(sel).not.toContain('lane.test.ts')
})

test('command-scoped body change (alpha only): the record route adds the test recorded running alpha, the in-process loader always runs, a hook-runner recorded running only beta is skipped', () => {
  const map = { 'pkg/test/ipc.test.ts': ['alpha'], 'pkg/test/cli.test.ts': ['beta'], 'pkg/test/wrapper.test.ts': ['beta'], 'pkg/test/install.test.ts': ['beta'] }
  const sel = select(`${S}prdt_cli.py`, (s) => s.replace('    return 1', '    return 11'), map)
  expect(sel).toEqual(['gate.test.ts', 'ipc.test.ts'])
})

test('command-scoped body change without a map: tests reaching the CLI through a hook are kept (fail-safe); no record, no IPC test', () => {
  const sel = select(`${S}prdt_cli.py`, (s) => s.replace('    return 1', '    return 11'))
  expect(sel).toEqual(['cli.test.ts', 'gate.test.ts', 'wrapper.test.ts'])
})

const FS = `${S}prdt_safe_fs.py`
// every loader of prdt_safe_fs: the four hook shapes, prdt_lanes.py (import) and through it the lanes hook, the
// viewer lib, the CLI body and every hook or wrapper reaching it — not the copy-list hook with an unrelated loader
const FS_LOADERS = ['c.test.ts', 'cli.test.ts', 'gate.test.ts', 'im.test.ts', 'lane.test.ts', 'spec.test.ts', 'specml.test.ts', 'viewer.test.ts', 'wrapper.test.ts']
const scripts = () => Object.keys(FILES).filter((f) => f.startsWith(S) || f.startsWith('packages/viewer/lib/'))

test('loader shapes: a prdt_safe_fs.py edit selects python3 -c import, import_module, a by-path loader with the path on an earlier line or a later argument line — not a copy list beside an unrelated loader', () => {
  const sel = select(FS, (s) => s.replace('return 1', 'return 2'))
  expect(sel).toEqual(FS_LOADERS)
})

test('viewer lib loader: a prdt_lanes.py import inside a code string in packages/viewer/lib selects the test naming that .mjs', () => {
  const sel = select(`${S}prdt_lanes.py`, (s) => s.replace('return 1', 'return 2'))
  expect(sel).toContain('viewer.test.ts')
})

test('delete: removing prdt_safe_fs.py selects every test its edit selects (the changed path is missing from the post-change tree)', () => {
  const r = run(() => fs.rmSync(path.join(wt, FS)), 'merge')
  expect(r.changed).toEqual([FS])
  expect(r.sel).toEqual(FS_LOADERS)
})

test('bare rename: importers still on the old name — the merge lists both paths and the old path selects every loader', () => {
  const r = run(() => git('mv', FS, `${S}prdt_fs.py`), 'merge')
  expect(r.changed).toEqual([`${S}prdt_fs.py`, FS])
  expect(r.sel).toEqual(FS_LOADERS)
})

test('rename with every importer updated: the new path selects every loader', () => {
  const r = run(() => {
    git('mv', FS, `${S}prdt_fs.py`)
    // the copy-list hook stays as is: edited, it would select its own test as a changed file
    for (const f of scripts().filter((x) => !x.endsWith('other-hook.sh'))) {
      const p = path.join(wt, f)
      if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('prdt_safe_fs', 'prdt_fs'))
    }
  }, 'merge')
  expect(r.changed).toContain(FS)
  expect(r.changed).toContain(`${S}prdt_fs.py`)
  expect(r.sel).toEqual(FS_LOADERS)
})
