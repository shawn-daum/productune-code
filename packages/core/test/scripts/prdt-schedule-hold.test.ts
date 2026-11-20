/**
 * prdt-schedule-hold.test.ts — T-1596 (design T-1595 §2): `prdt schedule hold`
 * records per-file holds in `.prdt/schedule.jsonl`; `prdt schedule` (text and
 * `--json`) and `hold` print `held on …` and a measured `tidy-first <file>:
 * open|no|unmeasured` line. `prdt track merge` writes the `merge` row the
 * measure reads (the hunk-header function names of the merged change).
 *
 * Logic is called in-process (SourceFileLoader over scripts/prdt); the CLI is
 * spawned only for argv wiring and output shape.
 *
 * Fixture test/fixtures/tidy-first-v117/schedule.jsonl replays the v1.17 holds of
 * .prdt/scratch/T-1591/cost-table.md §1 (meta repo): each held ticket's hold
 * starts at its first dispatch minus the table's lower-bound hours; the function
 * names of each merged change are the hunk headers of that ticket's commits in
 * the code repo (`git log -p -U0 --grep '(T-NNNN)'`). §1 gives only the total
 * different-function hours (20.2 h), not each partner's record time, so T-1563 /
 * T-1565's holds behind T-1545 · T-1577 start 2.25 h before dispatch to reproduce
 * it. Merge times put the median first dispatch → merge of the 9 prdt_cli.py
 * changes at the table's 1.8 h.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const FIXTURE = path.join(CORE_ROOT, 'test', 'fixtures', 'tidy-first-v117', 'schedule.jsonl')
const CLI_F = 'packages/core/scripts/prdt_cli.py'
const RENDER_F = 'packages/viewer/lib/render.mjs'

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

// One python process, the CLI module loaded once, every in-process check's result as JSON.
function py(body: string, args: string[] = []): any {
  const src = `
import sys, json, importlib.util, importlib.machinery
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
${body}
`
  const out = execFileSync('python3', ['-c', src, PRDT_CLI, ...args], {
    encoding: 'utf-8', timeout: subprocessTimeout('cli'), env: { ...process.env, PRDT_LANG: 'en' },
  })
  return JSON.parse(out)
}

describe.skipIf(!PYTHON3)('tidy-first measure (in-process)', () => {
  let r: any
  beforeAll(() => {
    r = py(`
rows = [json.loads(l) for l in open(sys.argv[2]) if l.strip()]
ids = {x["ticket"] for x in rows}
tickets = {t: ({"version": "v1.17"}, None) for t in ids}
from datetime import datetime
now = datetime.fromisoformat("2026-11-17T05:06:00+00:00").timestamp()
res = m.tidy_first(rows, tickets, "v1.17", now=now)
render = m.tidy_first_file(rows, tickets, "v1.17", "${RENDER_F}")
# unmeasured: the same holds, no merge row yet
early = m.tidy_first_file([x for x in rows if x["kind"] != "merge"], tickets, "v1.17", "${CLI_F}")
# another version's merges never count
other = m.tidy_first_file(rows, {t: ({"version": "v1.16"}, None) for t in ids}, "v1.17", "${CLI_F}")
print(json.dumps({"res": res, "lines": m.tidy_first_lines(res), "render": render, "early": early, "other": other}))
`, [FIXTURE])
  })

  test('v1.17 replay: prdt_cli.py open (s 2.2 > D 1.8)', () => {
    const cli = r.res.files.find((f: any) => f.file === CLI_F)
    expect(cli.verdict).toBe('open')
    expect(cli.held_hours).toBeCloseTo(20.2, 5)
    expect(cli.changes).toBe(9)
    expect(cli.s).toBeCloseTo(20.2 / 9, 5)
    expect(cli.d).toBeCloseTo(1.8, 5)
    expect(cli.line).toBe(`tidy-first ${CLI_F}: open — s 2.2 h > D 1.8 h `
      + '(s = 20.2 h held on different functions ÷ 9 changes; D = median first dispatch → merge of those 9; '
      + 'shared cmd_doctor jatturi_record_warnings main wiki_version_edge_warnings)')
  })

  test('v1.17 replay: render.mjs no (s 0, shared pageIdentityOf)', () => {
    expect(r.render.verdict).toBe('no')
    expect(r.render.s).toBe(0)
    expect(r.render.shared).toEqual(['pageIdentityOf'])
    expect(r.render.line).toMatch(new RegExp(`^tidy-first ${RENDER_F}: no — s 0\\.0 h ≤ D [0-9.]+ h \\(.*shared pageIdentityOf\\)$`))
  })

  test('held on lines: the unended holds only, one line per (file, behind)', () => {
    // T-1544 · T-1547 · T-1566 · T-1568 were not dispatched at 14:06 KST; every other hold ended at its dispatch
    expect(r.res.files.map((f: any) => f.file)).toEqual([CLI_F])
    const held = r.lines.filter((l: string) => l.startsWith('held on '))
    expect(held).toEqual([
      `held on ${CLI_F} behind T-1545: T-1544 T-1547 T-1566 T-1568`,
      `held on ${CLI_F} behind T-1552: T-1544 T-1547 T-1566 T-1568`,
      `held on ${CLI_F} behind T-1562: T-1544 T-1547`,
      `held on ${CLI_F} behind T-1565: T-1566`,
      `held on ${CLI_F} behind T-1577: T-1544 T-1547 T-1566 T-1568`,
    ])
    expect(r.lines[r.lines.length - 1]).toMatch(new RegExp(`^tidy-first ${CLI_F}: open — `))
  })

  test('unmeasured when no held pair on the file is merged yet; another version does not count', () => {
    expect(r.early.verdict).toBe('unmeasured')
    expect(r.early.line).toBe(`tidy-first ${CLI_F}: unmeasured — no held pair on this file merged yet`)
    expect(r.other.verdict).toBe('unmeasured')
  })
})

describe.skipIf(!PYTHON3)('merge row function names (git diff -U0 hunk headers)', () => {
  let repo: string
  beforeAll(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1596-git-')))
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf-8' })
    g('init', '-q')
    const body = (x: string) => ['def alpha():', '    a = 1', '    b = 2', '    c = 3', '    return a', '', '',
      'def beta():', '    a = 1', '    b = 2', '    c = 3', `    return ${x}`, ''].join('\n')
    fs.mkdirSync(path.join(repo, 'pkg'))
    fs.writeFileSync(path.join(repo, 'pkg', 'm.py'), body('a'))
    fs.writeFileSync(path.join(repo, 'gone.txt'), 'x\n')
    g('add', '.'); g('commit', '-qm', 'one')
    fs.writeFileSync(path.join(repo, 'pkg', 'm.py'), body('c'))
    fs.rmSync(path.join(repo, 'gone.txt'))
    g('add', '-A'); g('commit', '-qm', 'two')
  })
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }))

  test('merge_change_funcs names the changed function per file', () => {
    const r = py(`print(json.dumps(m.merge_change_funcs(sys.argv[2], "HEAD~1", "HEAD")))`, [repo])
    expect(r).toEqual({ 'pkg/m.py': ['beta'], 'gone.txt': [''] })
  })

  test('hunk_funcs parses def / function / const headers and keeps other text whole', () => {
    const diff = [
      'diff --git a/a.mjs b/a.mjs', '--- a/a.mjs', '+++ b/a.mjs',
      '@@ -3 +3 @@ export function pageIdentityOf(x) {', '-a', '+b',
      '@@ -9 +9 @@ const groupedStore = (s) => {', '-a', '+b',
      '@@ -20,0 +21 @@ from prdt_lanes import (', '+c',
      'diff --git a/n.py b/n.py', 'new file mode 100644', '--- /dev/null', '+++ b/n.py', '@@ -0,0 +1 @@', '+x',
    ].join('\n')
    const r = py(`print(json.dumps(m.hunk_funcs(sys.argv[2])))`, [diff])
    expect(r).toEqual({ 'a.mjs': ['from prdt_lanes import (', 'groupedStore', 'pageIdentityOf'], 'n.py': [''] })
  })
})

describe.skipIf(!PYTHON3)('prdt schedule hold (CLI)', () => {
  let tmpRoot: string, projectDir: string, prdtHome: string
  const run = (args: string[]) => {
    try {
      return { out: execFileSync('python3', [PRDT_CLI, ...args], {
        cwd: projectDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
        env: { ...process.env, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0' },
      }), err: '', status: 0 }
    } catch (e: any) {
      return { out: e.stdout ?? '', err: e.stderr ?? '', status: e.status ?? 1 }
    }
  }
  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1596-'))
    projectDir = path.join(tmpRoot, 'proj')
    prdtHome = path.join(tmpRoot, 'home')
    fs.mkdirSync(path.join(projectDir, 'docs', 'prd'), { recursive: true })
    fs.mkdirSync(prdtHome, { recursive: true })
    expect(run(['init', '--json', '--slug', 'proj', '--yes']).status).toBe(0)
  })
  afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

  test('hold appends one row per held ticket, prints the tidy-first line; schedule and --json show both lines', () => {
    const h = run(['schedule', 'hold', 'T-11', 'T-12', '--on', './src/a.py', '--behind', 'T-10'])
    expect(h.status).toBe(0)
    expect(h.out).toContain('tidy-first src/a.py: unmeasured — no held pair on this file merged yet')
    const rows = fs.readFileSync(path.join(projectDir, '.prdt', 'schedule.jsonl'), 'utf-8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l))
    expect(rows.map(x => [x.kind, x.ticket, x.file, x.behind])).toEqual([
      ['hold', 'T-11', 'src/a.py', 'T-10'], ['hold', 'T-12', 'src/a.py', 'T-10']])
    expect(rows.every(x => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(x.ts))).toBe(true)

    const s = run(['schedule'])
    expect(s.out).toContain('held on src/a.py behind T-10: T-11 T-12')
    expect(s.out).toContain('tidy-first src/a.py: unmeasured — no held pair on this file merged yet')
    const j = JSON.parse(run(['schedule', '--json']).out)
    expect(j.tidy_first.lines).toEqual([
      'held on src/a.py behind T-10: T-11 T-12',
      'tidy-first src/a.py: unmeasured — no held pair on this file merged yet'])
    expect(j.tidy_first.files[0].verdict).toBe('unmeasured')
  })

  test('hold refuses a missing --on / --behind or a bad id, writing nothing', () => {
    const before = fs.readFileSync(path.join(projectDir, '.prdt', 'schedule.jsonl'), 'utf-8')
    expect(run(['schedule', 'hold', 'T-11', '--behind', 'T-10']).status).not.toBe(0)
    expect(run(['schedule', 'hold', 'T-11', '--on', 'a.py']).status).not.toBe(0)
    expect(run(['schedule', 'hold', 'nope', '--on', 'a.py', '--behind', 'T-10']).status).not.toBe(0)
    expect(run(['schedule', 'hold', '--on', 'a.py', '--behind', 'T-10']).status).not.toBe(0)
    expect(fs.readFileSync(path.join(projectDir, '.prdt', 'schedule.jsonl'), 'utf-8')).toBe(before)
  })
})
