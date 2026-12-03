/**
 * prdt-wiki-split.test.ts — T-1723 slice 4: `scripts/prdt_wiki_split.py` cuts a
 * wiki page into `<page>/<chunk>.md` from a split map, by anchors only.
 *
 * - rows cut at `from` · `to` anchors (BOF/EOF, whole-line headings with `@k`
 *   for duplicates, line-prefix text); `(drop)` rows written nowhere; chunk =
 *   frontmatter per the map + the span verbatim; the page file is removed.
 * - refusal (anchor misses or hits twice, gap between rows, a `links` cell that
 *   is not the span's own links, an existing chunk dir) writes nothing.
 * - `--relink` re-points one code span per the map's §「청크로 바꿀 것」 table.
 *
 * Logic is called as functions (SourceFileLoader); the script is spawned for
 * the argv / exit-code / nothing-written contract only.
 */

import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const SPLIT = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_wiki_split.py')
const CAN_RUN = spawnSync('python3', ['--version']).status === 0

const PAGE = [
  '---', 'title: X', 'links: [fact--y]', '---', '# X', '',
  'Intro line about scope.', '',
  '## Alpha', 'alpha body [[fact--y]]', '',
  '## Notes', '- first note', '- second note', '',
  '## Notes', 'beta body with `[[fact--z]] §sec` here', '',
].join('\n')

const HEAD = '| chunk | title | from | to | KB | status | version | ticket | links |\n|:--|:--|:--|:--|--:|:--|:--|:--|:--|'

function map(rows: string[], extra = ''): string {
  return ['# map', '', '## 3. fact--x', '', '- note', '', HEAD, ...rows, '', '## 17. links', '', extra].join('\n')
}

const ROWS = [
  '| (drop) | page head | BOF | Intro line | 0.1 | — | — | — | — |',
  '| scope | 범위 사실 | Intro line | ## Alpha | 0.1 | live | v1.1 | — | — |',
  '| alpha | 알파 사실 | ## Alpha | ## Notes @1 | 0.1 | live | v1.2 | T-9, T-10 | fact--y |',
  '| first-note | 첫 메모 | ## Notes @1 | - second note | 0.1 | live | — | — | — |',
  '| second-note | 둘째 메모 | - second note | ## Notes @2 | 0.1 | live | — | — | — |',
  '| beta | 베타 사실 | ## Notes @2 | EOF | 0.1 | superseded | — | T-3 | fact--z |',
]

const RELINK = [
  '### 본문 안 링크 — 청크로 바꿀 것', '',
  '| 있는 곳 (새 청크) | 원문 줄 | 지금 | 바꿀 주소 | 이유 |', '|:--|:--|:--|:--|:--|',
  '| fact--x/beta | L17 | `[[fact--z]] §sec` | `[[fact--x/alpha]]` | one fact |', '',
].join('\n')

let wiki: string
let mapFile: string

beforeEach(() => {
  const dir = tmpDir('prdt-wikisplit-')
  wiki = path.join(dir, 'wiki')
  fs.mkdirSync(wiki)
  fs.writeFileSync(path.join(wiki, 'fact--x.md'), PAGE)
  mapFile = path.join(dir, 'map.md')
})

/** `plan(map, wiki, only, relink)` → {ok, files: {page: {chunk: text}}} or {ok: false, error}. */
function plan(mapText: string, relink = false): { ok: boolean; files?: Record<string, Record<string, string>>; error?: string } {
  const py = `
import importlib.util, importlib.machinery, sys, json
from pathlib import Path
loader = importlib.machinery.SourceFileLoader("split", sys.argv[1])
spec = importlib.util.spec_from_loader("split", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
try:
    out = m.plan(Path(sys.argv[2]).read_text(), Path(sys.argv[3]), (), sys.argv[4] == "1")
    print(json.dumps({"ok": True, "files": {p: dict(f) for p, f in out.items()}}))
except m.Refused as e:
    print(json.dumps({"ok": False, "error": str(e)}))
`
  fs.writeFileSync(mapFile, mapText)
  const r = spawnSync('python3', ['-I', '-c', py, SPLIT, mapFile, wiki, relink ? '1' : '0'],
    { encoding: 'utf8', timeout: subprocessTimeout('quick') })
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}

function run(mapText: string, ...args: string[]) {
  fs.writeFileSync(mapFile, mapText)
  return spawnSync('python3', ['-I', SPLIT, '--map', mapFile, '--wiki', wiki, ...args],
    { encoding: 'utf8', timeout: subprocessTimeout('quick') })
}

describe.skipIf(!CAN_RUN)('prdt_wiki_split', () => {
  test('cuts by anchors: chunk = frontmatter per the map + the span verbatim; drops and chunks re-join to the page', () => {
    const r = plan(map(ROWS))
    expect(r.ok).toBe(true)
    const files = r.files!['fact--x']
    expect(Object.keys(files)).toEqual(['scope', 'alpha', 'first-note', 'second-note', 'beta'])
    // several ids → a YAML list (doctor E2 reads `T-9, T-10` as one bad id)
    expect(files.alpha).toBe([
      '---', 'title: 알파 사실', 'order: 3', 'status: live', 'version: v1.2', 'ticket: [T-9, T-10]', 'links: [fact--y]', '---',
      '## Alpha', 'alpha body [[fact--y]]', '', '',
    ].join('\n'))
    // `—` writes no key; the first chunk carries the page's title (page_title) and
    // the page frontmatter's links, so the page keeps its index line and its edges
    expect(files.scope).toBe(['---', 'title: 범위 사실', 'order: 2', 'page_title: X', 'status: live', 'version: v1.1',
      'links: [fact--y]', '---', 'Intro line about scope.', '', ''].join('\n'))
    expect(files.beta).not.toContain('page_title')
    // the duplicate heading: @1 starts first-note, @2 starts beta
    expect(files['first-note']).toContain('## Notes\n- first note\n')
    expect(files['second-note'].endsWith('---\n- second note\n\n')).toBe(true)
    expect(files.beta).toContain('order: 6\nstatus: superseded\nticket: T-3\nlinks: [fact--z]\n---\n## Notes\nbeta body')
    const bodies = Object.values(files).map((t) => t.slice(t.indexOf('\n---\n', 3) + 5)).join('')
    const head = PAGE.slice(0, PAGE.indexOf('Intro line'))
    expect(head + bodies).toBe(PAGE)
  })

  test('page_title falls back to the first H1 when the page frontmatter has no title; block-list links carry', () => {
    fs.writeFileSync(path.join(wiki, 'fact--x.md'),
      PAGE.replace('title: X\nlinks: [fact--y]', 'type: fact\nlinks:\n  - fact--w\n  - fact--y'))
    const r = plan(map(ROWS))
    expect(r.ok).toBe(true)
    expect(r.files!['fact--x'].scope).toMatch(/^---\ntitle: 범위 사실\norder: 2\npage_title: X\nstatus: live\nversion: v1\.1\nlinks: \[fact--w, fact--y\]\n---\n/)
  })

  test('a write that fails mid-page leaves the page file as it was and no directory behind', () => {
    fs.writeFileSync(mapFile, map(ROWS))
    const py = `
import importlib.util, importlib.machinery, sys
from pathlib import Path
loader = importlib.machinery.SourceFileLoader("split", sys.argv[1])
spec = importlib.util.spec_from_loader("split", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
planned = m.plan(Path(sys.argv[2]).read_text(), Path(sys.argv[3]))
real, n = m._write_chunk, [0]
def flaky(p, t):
    n[0] += 1
    if n[0] == 3:
        raise OSError(28, "No space left on device")
    real(p, t)
m._write_chunk = flaky
try:
    m.write(Path(sys.argv[3]), planned)
    print("wrote")
except OSError as e:
    print("failed", e.errno)
`
    const r = spawnSync('python3', ['-I', '-c', py, SPLIT, mapFile, wiki], { encoding: 'utf8', timeout: subprocessTimeout('quick') })
    expect(r.stderr).toBe('')
    expect(r.stdout.trim()).toBe('failed 28')
    expect(fs.readFileSync(path.join(wiki, 'fact--x.md'), 'utf8')).toBe(PAGE)
    expect(fs.readdirSync(wiki)).toEqual(['fact--x.md'])   // no chunk dir, no temp dir left
  })

  test('refuses an anchor that misses, an anchor that hits twice, a gap between rows, a wrong links cell', () => {
    const miss = ROWS.map((r) => r.replace('| ## Alpha | ## Notes @1 |', '| ## Alpha | ## Nope |'))
    expect(plan(map(miss)).error).toMatch(/anchor '## Nope': 0 lines match/)
    const twice = ROWS.map((r) => r.replace('| - second note | ## Notes @2 |', '| - second note | ## Notes |'))
    expect(plan(map(twice)).error).toMatch(/anchor '## Notes': 2 lines match, expected exactly 1/)
    const gap = ROWS.map((r) => r.replace('| Intro line | ## Alpha |', '| Intro line | ## Notes @1 |'))
    expect(plan(map(gap)).error).toMatch(/is not the next row's from '## Alpha'/)
    const links = ROWS.map((r) => r.replace('| T-9, T-10 | fact--y |', '| T-9, T-10 | — |'))
    expect(plan(map(links)).error).toMatch(/links cell \[\] differs from the span's \[\[…\]\] \['fact--y'\]/)
    const name = ROWS.map((r) => r.replace('| alpha |', '| Alpha_1 |'))
    expect(plan(map(name)).error).toMatch(/chunk name 'Alpha_1' is not kebab-case/)
  })

  test('--relink re-points the one code span and the chunk links follow; an unknown target refuses', () => {
    const r = plan(map(ROWS, RELINK), true)
    expect(r.ok).toBe(true)
    expect(r.files!['fact--x'].beta).toContain('links: [fact--x/alpha]\n---\n## Notes\nbeta body with `[[fact--x/alpha]]` here')
    const bad = plan(map(ROWS, RELINK.replace('[[fact--x/alpha]]', '[[fact--x/nope]]')), true)
    expect(bad.error).toMatch(/relink target \[\[fact--x\/nope\]\] is not a chunk in the map/)
  })

  test('CLI: writes <page>/<chunk>.md and removes the page; a refusal exits 1 and writes nothing', () => {
    const bad = run(map(ROWS.map((r) => r.replace('## Notes @1 |', '## Nope |'))))
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/refused — nothing written/)
    expect(fs.existsSync(path.join(wiki, 'fact--x'))).toBe(false)
    expect(fs.readFileSync(path.join(wiki, 'fact--x.md'), 'utf8')).toBe(PAGE)

    const dry = run(map(ROWS), '--dry-run')
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain('would split 1 pages into 5 chunks')
    expect(fs.existsSync(path.join(wiki, 'fact--x'))).toBe(false)

    const ok = run(map(ROWS))
    expect(ok.status).toBe(0)
    expect(fs.existsSync(path.join(wiki, 'fact--x.md'))).toBe(false)
    expect(fs.readdirSync(path.join(wiki, 'fact--x')).sort())
      .toEqual(['alpha.md', 'beta.md', 'first-note.md', 'scope.md', 'second-note.md'])
    expect(fs.readdirSync(wiki)).toEqual(['fact--x'])   // the temp dir was renamed, none left
    expect(fs.statSync(path.join(wiki, 'fact--x')).mode & 0o777).toBe(0o777 & ~process.umask())

    // a second run meets the chunk directory and refuses
    fs.writeFileSync(path.join(wiki, 'fact--x.md'), PAGE)
    const again = run(map(ROWS))
    expect(again.status).toBe(1)
    expect(again.stderr).toMatch(/fact--x: .*fact--x already exists/)
  })
})
