/**
 * prdt-wiki-chunks-lint.test.ts — T-1723 slice 2: the wiki surfaces besides
 * `refs` read a chunk directory (T-1703 format, `<page>/<chunk>.md`).
 *
 * - `wiki_lint`: `[[page]]` resolves to the chunk directory, `[[page/chunk]]` to
 *   one chunk; a split page is one page for the orphan test; file/dir name
 *   collision = error line; a directory inside a chunk directory is reported;
 *   a chunk over 4 KB warns.
 * - `render_wiki_index`: an unsplit store renders exactly as before; a chunk
 *   directory is one page line carrying its chunk count, chunks not listed
 *   (slice 5: index.md is read every PO turn; chunks are reached via `wiki refs`).
 * - `wiki_single_site_warnings` · the `edges` table: chunk rows are seen.
 *
 * Checks are called as functions (SourceFileLoader); the CLI is spawned once,
 * for `wiki reindex` (index.md + edges written by the real command).
 * `PRDT_HOME` points into the sandbox — the real ~/.prdt is never read.
 */

import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function has(bin: string, args: string[]): boolean {
  try { execFileSync(bin, args, { stdio: 'ignore' }); return true } catch { return false }
}
const CAN_RUN = has('python3', ['--version'])

let sandbox: string
let proj: string
let env: NodeJS.ProcessEnv

beforeEach(() => {
  sandbox = tmpDir('prdt-wikichunks-')
  const home = path.join(sandbox, 'home')
  fs.mkdirSync(path.join(home, '.prdt', 'wiki'), { recursive: true })
  env = { ...process.env, PRDT_LANG: 'en', HOME: home, PRDT_HOME: path.join(home, '.prdt'),
          PRDT_DISCIPLINE: path.join(CORE_ROOT, 'discipline') }
  proj = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.1', current_task: null }))
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ slug: 'proj' }))
  for (const d of ['docs/prd', 'docs/tickets', 'docs/wiki', 'docs/features']) {
    fs.mkdirSync(path.join(proj, d), { recursive: true })
  }
})

afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

/** Write `<store>/<rel>.md` with frontmatter `extra` lines + body. */
function page(store: string, rel: string, title: string, body = '', extra: string[] = []) {
  const p = path.join(store, `${rel}.md`)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, ['---', `title: ${title}`, 'status: live', ...extra, '---', body, ''].join('\n'))
}
const wiki = () => path.join(proj, 'docs', 'wiki')
const mwiki = () => path.join(env.PRDT_HOME as string, 'wiki')

/** Run python `code` with `m` = the prdt module, `root` = the project; returns parsed JSON stdout. */
function probe(code: string): any {
  const src = `
import importlib.machinery, importlib.util, json, pathlib, os
loader = importlib.machinery.SourceFileLoader("prdt", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
root = pathlib.Path(${JSON.stringify(proj)})
${code}
`
  return JSON.parse(execFileSync('python3', ['-c', src],
    { cwd: proj, env, encoding: 'utf8', timeout: subprocessTimeout('cli') }))
}
const lint = (): string[] => probe('print(json.dumps(m.wiki_lint(root)))')

describe.skipIf(!CAN_RUN)('wiki lint — chunk directories (T-1723)', () => {
  test('[[page]] and [[page/chunk]] resolve; a split page raises no orphan or dead-link line', () => {
    page(wiki(), 'fact--hooks/truncation', 'cut per hook', 'see [[fact--other]]')
    page(wiki(), 'fact--hooks/order', 'hooks run in order')
    page(wiki(), 'fact--other', 'other', '[[fact--hooks]] · [[fact--hooks/order]] · [[machine:fact--m]] · [[machine:fact--m/one]]')
    page(wiki(), 'fact--x', 'x', '[[fact--hooks/missing]] [[fact--other]]')
    page(mwiki(), 'fact--m/one', 'machine chunk one')
    page(mwiki(), 'fact--m/two', 'machine chunk two')
    const w = lint()
    expect(w.filter((l) => /orphan/.test(l) && /fact--(hooks|other)/.test(l))).toEqual([])
    expect(w.filter((l) => /does not exist/.test(l))).toEqual(
      ['wiki: [[fact--hooks/missing]] referenced from fact--x does not exist'])
  })

  test('a chunk directory no link reaches and that links nowhere is ONE orphan page line', () => {
    page(wiki(), 'fact--lonely/a', 'a')
    page(wiki(), 'fact--lonely/b', 'b')
    expect(lint().filter((l) => /orphan/.test(l))).toEqual(['wiki: orphan page fact--lonely (no links in or out)'])
  })

  test('a live page citing a directory whose chunks are all superseded is reported', () => {
    fs.mkdirSync(path.join(wiki(), 'decision--old'), { recursive: true })
    fs.writeFileSync(path.join(wiki(), 'decision--old', 'a.md'), '---\ntitle: a\nstatus: superseded\n---\n[[fact--live]]\n')
    page(wiki(), 'fact--live', 'live', '[[decision--old]]')
    expect(lint()).toContain('wiki: live page fact--live references superseded [[decision--old]]')
  })

  test('file/dir collision is an error; a two-level directory is reported; a chunk over 4 KB warns', () => {
    page(wiki(), 'fact--dup', 'dup file', '[[fact--dup/c]]')
    page(wiki(), 'fact--dup/c', 'dup chunk', '[[fact--dup]]')
    page(wiki(), 'fact--deep/top', 'top', '[[fact--big]]')
    page(wiki(), 'fact--deep/inner/x', 'never read')
    page(wiki(), 'fact--big/large', 'large', 'y'.repeat(5000) + ' [[fact--deep]]')
    page(wiki(), 'fact--wholefile', 'a one-case page is not size-checked', 'z'.repeat(5000) + ' [[fact--big]]')
    page(mwiki(), 'fact--mdup', 'machine dup')
    page(mwiki(), 'fact--mdup/c', 'machine dup chunk')
    const w = lint()
    expect(w).toContain('wiki: error: docs/wiki/fact--dup.md and docs/wiki/fact--dup/ both exist — one page, two shapes; keep the file or the chunk directory')
    expect(w).toContain('wiki: error: machine:fact--mdup.md and machine:fact--mdup/ both exist — one page, two shapes; keep the file or the chunk directory')
    expect(w).toContain('wiki: docs/wiki/fact--deep/inner/ is a directory inside a chunk directory — not read (one level only)')
    expect(w.filter((l) => /> 4 KB/.test(l))).toEqual(['wiki: chunk fact--big/large is 4.9 KB (> 4 KB) — one case per chunk'])
  })
})

describe.skipIf(!CAN_RUN)('wiki store — only <type>--<slug> directories are chunk dirs (T-1809)', () => {
  test('machine `ref/` (dir + file) is skipped: no page row, no lint line; fact--a/ is read', () => {
    page(mwiki(), 'ref/x/inner', 'never read')
    page(mwiki(), 'ref/y', 'never read')
    page(mwiki(), 'fact--a/one', 'one', '[[fact--a/one]]')
    const names = probe('print(json.dumps([p["name"] for p in m.scan_machine_wiki()]))')
    expect(names).toEqual(['machine:fact--a/one'])
    expect(lint().filter((l) => /ref/.test(l))).toEqual([])
    const files = probe(`print(json.dumps([n for n, _p, _t in m._wiki_store_files(m.machine_wiki_root(), False)]))`)
    expect(files).toEqual(['fact--a/one'])
  })
})

describe.skipIf(!CAN_RUN)('wiki index — chunk lines grouped under their page (T-1723)', () => {
  test('a chunk directory line: shared version kept, superseded only when every chunk is', () => {
    const out = probe(`
c = lambda n, v, st: {"name": n, "type": "fact", "version": v, "status": st, "title": "t " + n}
pages = [c("fact--p/a", "v1.2", "superseded"), c("fact--p/b", "v1.2", "superseded"),
         c("fact--q/a", "v1.2", "live"), c("fact--q/b", None, "superseded")]
print(json.dumps(m.render_wiki_index(pages, "H")))`)
    expect(out).toBe('H\n\n- [[fact--p]] fact · v1.2 ⚠superseded · 2 chunks\n- [[fact--q]] fact · 2 chunks\n')
  })

  test('a chunk directory line carries the page title from a chunk\'s page_title (T-1723 grill)', () => {
    const out = probe(`
c = lambda n, pt=None: {"name": n, "type": "fact", "version": None, "status": "live", "title": "t " + n, "page_title": pt}
pages = [c("fact--p/a"), c("fact--p/b", "Hooks — what the harness does"), c("fact--q/a")]
print(json.dumps(m.render_wiki_index(pages, "H")))`)
    expect(out).toBe('H\n\n- [[fact--p]] fact · Hooks — what the harness does · 2 chunks\n- [[fact--q]] fact · 1 chunk\n')
  })

  test('flat pages list in file-path order, as before chunk directories (term--lane-check before term--lane)', () => {
    page(wiki(), 'term--lane', 'lane')
    page(wiki(), 'term--lane-check', 'lane check')
    const names = probe('print(json.dumps([p["name"] for p in m.scan_wiki(root)]))')
    expect(names).toEqual(['term--lane-check', 'term--lane'])
  })

  test('unsplit pages render the pre-chunk line, byte for byte', () => {
    const out = probe(`
pages = [{"name": "fact--a", "type": "fact", "version": "v1.2", "status": "live", "title": "A"},
         {"name": "decision--b", "type": "decision", "version": None, "status": "superseded", "title": "B"}]
print(json.dumps(m.render_wiki_index(pages, "H")))`)
    expect(out).toBe('H\n\n- [[fact--a]] fact · v1.2 — A\n- [[decision--b]] decision ⚠superseded — B\n')
  })

  test('`prdt wiki reindex` writes one line per chunk directory with its chunk count, no chunk lines (slice 5)', () => {
    page(wiki(), 'fact--hooks/truncation', 'cut per hook', '', ['version: v1.18', 'page_title: Claude hooks'])
    fs.mkdirSync(path.join(wiki(), 'fact--hooks'), { recursive: true })
    fs.writeFileSync(path.join(wiki(), 'fact--hooks', 'order.md'), '---\ntitle: hooks run in order\nstatus: superseded\n---\n')
    page(wiki(), 'term--x', 'X term', '', ['type: term'])
    execFileSync('python3', [PRDT_CLI, 'wiki', 'reindex'],
      { cwd: proj, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli') })
    const idx = fs.readFileSync(path.join(wiki(), 'index.md'), 'utf8').split('\n').slice(2).join('\n')
    expect(idx).toBe([
      '- [[fact--hooks]] fact · Claude hooks · 2 chunks',
      '- [[term--x]] term — X term',
      '',
    ].join('\n'))
  })
})

describe.skipIf(!CAN_RUN)('single_site and edges see chunk rows (T-1723)', () => {
  test('a chunk carrying single_site is a site; citing its page or chunk clears the restatement', () => {
    fs.mkdirSync(path.join(wiki(), 'fact--tool'), { recursive: true })
    fs.writeFileSync(path.join(wiki(), 'fact--tool', 'limit.md'), [
      '---', 'title: tool limit', 'status: live', 'single_site:',
      '  subject: ["widget"]', '  claim: ["caps at 9"]', '---', 'body', ''].join('\n'))
    fs.writeFileSync(path.join(proj, 'docs', 'prd', 'PRD.md'),
      '# PRD\n\nthe widget caps at 9 here\nthe widget caps at 9 [[fact--tool]]\nthe widget caps at 9 [[fact--tool/limit]]\n')
    const w = probe('r = m.wiki_single_site_warnings(root, []); print(json.dumps(list(r) if isinstance(r, list) else ["SKIPPED"]))')
    expect(w).toEqual(['wiki-single-site: docs/prd/PRD.md:3 restates fact--tool/limit without citing it'])
  })

  test('a chunk\'s ticket: lands in the edges table under its chunk address', () => {
    page(wiki(), 'fact--hooks/truncation', 'cut per hook', '', ['ticket: T-999'])
    execFileSync('python3', [PRDT_CLI, 'wiki', 'reindex'],
      { cwd: proj, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli') })
    const rows = probe(`
import sqlite3
con = sqlite3.connect(str(root / ".prdt" / "index.db"))
print(json.dumps(con.execute("SELECT src, rel, dst, resolved FROM edges WHERE rel='ticket'").fetchall()))`)
    expect(rows).toEqual([['fact--hooks/truncation', 'ticket', 'T-999', 0]])
  })

  test('a chunk\'s ticket: list is one edge per id and E2 checks each id, no shape warning', () => {
    page(wiki(), 'fact--hooks/truncation', 'cut per hook', '', ['ticket: [T-1, T-999]'])
    const got = probe(`
pg = [p for p in m.scan_wiki(root) if p["name"] == "fact--hooks/truncation"][0]
tickets = {"T-1": {"status": "open"}}
print(json.dumps({"ticket": pg["ticket"], "problems": pg["problems"],
                  "e2": m.wiki_ticket_edge_warnings(root, tickets)}))`)
    expect(got.ticket).toEqual(['T-1', 'T-999'])
    expect(got.problems).toEqual([])
    expect(got.e2).toEqual(['wiki: fact--hooks/truncation ticket: T-999 does not exist in the ticket index'])
    execFileSync('python3', [PRDT_CLI, 'wiki', 'reindex'],
      { cwd: proj, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli') })
    const rows = probe(`
import sqlite3
con = sqlite3.connect(str(root / ".prdt" / "index.db"))
print(json.dumps(con.execute("SELECT src, rel, dst FROM edges WHERE rel='ticket' ORDER BY dst").fetchall()))`)
    expect(rows).toEqual([['fact--hooks/truncation', 'ticket', 'T-1'], ['fact--hooks/truncation', 'ticket', 'T-999']])
  })
})
