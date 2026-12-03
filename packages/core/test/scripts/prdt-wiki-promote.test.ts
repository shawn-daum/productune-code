/**
 * prdt-wiki-promote.test.ts — T-477, black-box over the real `prdt` CLI in a
 * sandbox (PRDT_HOME + HOME redirected; the real machine wiki is never touched).
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI = path.join(path.resolve(__dirname, '..', '..'), 'scripts', 'prdt')
let sandbox: string, proj: string, other: string, home: string, env: NodeJS.ProcessEnv

function run(cwd: string, args: string[]): { out: string; code: number } {
  try {
    const out = execFileSync('python3', [PRDT_CLI, ...args], {
      cwd, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli') })
    return { out, code: 0 }
  } catch (e: any) {
    if (typeof e.status !== 'number') throw e
    return { out: `${e.stdout || ''}${e.stderr || ''}`, code: e.status }
  }
}
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf-8')
const mach = (n: string) => path.join(home, '.prdt', 'wiki', `${n}.md`)
const pw = (n: string) => path.join(proj, 'docs', 'wiki', `${n}.md`)

const PAGE = '---\ntitle: APFS 대소문자 (APFS case)\ntype: fact\nstatus: live\nversion: v1.1\nlinks: []\n---\n\n' +
  '# APFS\n\nintro\n\n## 증상\n\nsymptom text\n\n### 세부\n\ndetail\n\n## 대응\n\nfix text\n'

beforeEach(() => {
  sandbox = tmpDir('prdt-promote-')
  home = path.join(sandbox, 'home')
  fs.mkdirSync(path.join(home, '.prdt', 'wiki'), { recursive: true })
  env = { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt') }
  for (const n of ['proj', 'other']) {
    const d = path.join(sandbox, n)
    fs.mkdirSync(path.join(d, '.prdt'), { recursive: true })
    fs.mkdirSync(path.join(d, 'docs', 'wiki'), { recursive: true })
    fs.writeFileSync(path.join(d, '.prdt', 'config.json'), JSON.stringify({ slug: n }))
    fs.writeFileSync(path.join(d, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.1', current_task: null }))
  }
  proj = path.join(sandbox, 'proj'); other = path.join(sandbox, 'other')
  fs.writeFileSync(pw('fact--apfs'), PAGE)
})
afterEach(() => fs.rmSync(sandbox, { recursive: true, force: true }))

test('whole page moves; project keeps a pointer; both indexes correct; other project resolves it', () => {
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  expect(r.code).toBe(0)
  expect(read(mach('fact--apfs'))).toBe(PAGE)                    // moved verbatim
  const ptr = read(pw('fact--apfs'))
  expect(ptr).not.toContain('symptom text')                      // pointer, not copy
  expect(ptr).toContain('[[machine:fact--apfs]]')
  expect(read(proj, 'docs', 'wiki', 'index.md')).toContain('[[fact--apfs]]')
  expect(read(home, '.prdt', 'wiki', 'index.md')).toContain('[[machine:fact--apfs]]')
  expect(run(proj, ['wiki', 'lint']).out).not.toContain('does not exist')
  const s = run(other, ['wiki', 'search', 'symptom'])            // another project finds the target
  expect(s.out).toContain('machine:fact--apfs')
})

test('named section moves; heading stays with a pointer under it', () => {
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--section', '증상', '--as', 'fact--apfs-symptom', '--yes'])
  expect(r.code).toBe(0)
  const m = read(mach('fact--apfs-symptom'))
  expect(m).toContain('symptom text'); expect(m).toContain('### 세부'); expect(m).not.toContain('fix text')
  const p = read(pw('fact--apfs'))
  expect(p).toContain('## 증상'); expect(p).toContain('[[machine:fact--apfs-symptom]]')
  expect(p).not.toContain('symptom text'); expect(p).toContain('fix text'); expect(p).toContain('## 대응')
  expect(read(home, '.prdt', 'wiki', 'index.md')).toContain('machine:fact--apfs-symptom')
})

test('existing machine page → refuses, writes nothing', () => {
  fs.writeFileSync(mach('fact--apfs'), '---\ntitle: x\ntype: fact\n---\n\nold\n')
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  expect(r.code).not.toBe(0)
  expect(r.out).toContain('refused'); expect(r.out).toContain('--as')
  expect(read(mach('fact--apfs'))).toContain('old'); expect(read(pw('fact--apfs'))).toBe(PAGE)
})

test('no confirm → plan shown, exit 2, nothing written', () => {
  const r = run(proj, ['wiki', 'promote', 'fact--apfs'])
  expect(r.code).toBe(2)
  expect(r.out).toContain('promote plan'); expect(r.out).toContain('not confirmed')
  expect(fs.existsSync(mach('fact--apfs'))).toBe(false); expect(read(pw('fact--apfs'))).toBe(PAGE)
})

test('missing section / re-promoting a pointer / batch of pages are refused', () => {
  expect(run(proj, ['wiki', 'promote', 'fact--apfs', '--section', 'nope', '--yes']).code).not.toBe(0)
  expect(run(proj, ['wiki', 'promote', 'fact--apfs', 'fact--b', '--yes']).code).not.toBe(0)
  run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  const again = run(proj, ['wiki', 'promote', 'fact--apfs', '--as', 'fact--copy2', '--yes'])
  expect(again.code).not.toBe(0); expect(again.out).toContain('already a pointer')
  expect(fs.existsSync(mach('fact--copy2'))).toBe(false)
})

// T-1079 — the two QA repros (d-v113-sec-1): promote never reads or writes outside docs/wiki/.
test('traversal <page> is refused before any read or write', () => {
  const victim = path.join(sandbox, 'victim')
  fs.mkdirSync(victim, { recursive: true })
  const outside = path.join(victim, 'outside.md')
  fs.writeFileSync(outside, 'secret outside text\n')
  for (const bad of ['../../../victim/outside', '../../victim/outside', 'a/b/c', '.hidden', '/abs/outside', 'sub/..', '../x']) {
    const r = run(proj, ['wiki', 'promote', bad, '--as', 'fact--stolen', '--yes'])
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('not a usable page name')
    expect(r.out).not.toContain('promote plan')
  }
  expect(read(outside)).toBe('secret outside text\n')
  expect(fs.existsSync(mach('fact--stolen'))).toBe(false)
})

test('symlinked project page is refused; its target is never read or overwritten', () => {
  const victim = path.join(sandbox, 'victim')
  fs.mkdirSync(victim, { recursive: true })
  const target = path.join(victim, 'target.md')
  fs.writeFileSync(target, PAGE)
  fs.symlinkSync(target, pw('fact--linked'))
  const r = run(proj, ['wiki', 'promote', 'fact--linked', '--yes'])
  expect(r.code).not.toBe(0)
  expect(r.out).toContain('symlink')
  expect(r.out).not.toContain('promote plan')
  expect(read(target)).toBe(PAGE)
  expect(fs.lstatSync(pw('fact--linked')).isSymbolicLink()).toBe(true)
  expect(fs.existsSync(mach('fact--linked'))).toBe(false)
})

test('symlinked docs/wiki directory is refused', () => {
  const victim = path.join(sandbox, 'victim')
  fs.mkdirSync(victim, { recursive: true })
  fs.writeFileSync(path.join(victim, 'fact--x.md'), PAGE)
  fs.rmSync(path.join(proj, 'docs', 'wiki'), { recursive: true })
  fs.symlinkSync(victim, path.join(proj, 'docs', 'wiki'))
  const r = run(proj, ['wiki', 'promote', 'fact--x', '--yes'])
  expect(r.code).not.toBe(0)
  expect(r.out).toContain('symlink')
  expect(read(path.join(victim, 'fact--x.md'))).toBe(PAGE)
  expect(fs.existsSync(mach('fact--x'))).toBe(false)
})

// T-1079 round 2 (QA grill): the index rebuild that promote runs must not follow links either.
test('symlinked docs/wiki/index.md: promote refuses and the link target is untouched; reindex skips it', () => {
  const victim = path.join(home, 'victim.md')
  fs.writeFileSync(victim, 'victim bytes\n')
  fs.symlinkSync(victim, pw('index'))
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  expect(r.code).not.toBe(0)
  expect(r.out).toContain('symlink')
  expect(read(victim)).toBe('victim bytes\n')
  expect(read(pw('fact--apfs'))).toBe(PAGE)
  expect(fs.existsSync(mach('fact--apfs'))).toBe(false)
  expect(run(proj, ['wiki', 'reindex']).code).toBe(0)   // warns on stderr, keeps reindexing
  expect(read(victim)).toBe('victim bytes\n')
  expect(fs.lstatSync(pw('index')).isSymbolicLink()).toBe(true)
})

test('symlinked machine index.md: promote refuses; reindex never writes through it', () => {
  const victim = path.join(sandbox, 'mvictim.md')
  fs.writeFileSync(victim, 'machine victim\n')
  fs.symlinkSync(victim, path.join(home, '.prdt', 'wiki', 'index.md'))
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  expect(r.code).not.toBe(0)
  expect(r.out).toContain('symlink')
  expect(read(pw('fact--apfs'))).toBe(PAGE)
  run(proj, ['wiki', 'reindex'])
  expect(read(victim)).toBe('machine victim\n')
})

test('a symlinked project page is never read into the regenerated index', () => {
  const outside = path.join(sandbox, 'outside')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'secret.md'), '---\ntitle: TOPSECRETTITLE\ntype: fact\n---\n\nTOPSECRETBODY\n')
  fs.symlinkSync(path.join(outside, 'secret.md'), pw('fact--evil'))
  const r = run(proj, ['wiki', 'promote', 'fact--apfs', '--yes'])
  expect(r.code).toBe(0)
  const idx = read(pw('index'))
  expect(idx).not.toContain('TOPSECRETTITLE'); expect(idx).not.toContain('fact--evil')
  expect(run(proj, ['wiki', 'search', 'TOPSECRETBODY']).out).not.toContain('fact--evil')
})

test('empty, case-folded reserved and over-long <page> are refused with one line', () => {
  fs.writeFileSync(pw(''), PAGE)                     // docs/wiki/.md
  const e = run(proj, ['wiki', 'promote', '', '--as', 'fact--dot', '--yes'])
  expect(e.code).not.toBe(0); expect(e.out).toContain('not a usable page name')
  expect(fs.existsSync(mach('fact--dot'))).toBe(false); expect(read(pw(''))).toBe(PAGE)
  run(proj, ['wiki', 'reindex'])
  const before = read(pw('index'))
  for (const n of ['INDEX', 'Index', 'Inbox', 'LOG']) {
    const r = run(proj, ['wiki', 'promote', n, '--as', 'fact--foo', '--yes'])
    expect(r.code).not.toBe(0); expect(r.out).not.toContain('promote plan')
  }
  expect(fs.existsSync(mach('fact--foo'))).toBe(false); expect(read(pw('index'))).toBe(before)
  const long = run(proj, ['wiki', 'promote', 'a'.repeat(300), '--yes'])
  expect(long.code).not.toBe(0); expect(long.out).not.toContain('Traceback')
  expect(long.out).toContain('not a usable page name')
  const longAs = run(proj, ['wiki', 'promote', 'fact--apfs', '--as', 'b'.repeat(300), '--yes'])
  expect(longAs.code).not.toBe(0); expect(longAs.out).not.toContain('Traceback')
})

// T-1723 — a split page is a chunk directory; promote moves ONE chunk under the same address.
const CHUNK = (title: string, body: string, links = '[]') =>
  `---\ntitle: ${title}\nstatus: live\nversion: v1.1\nlinks: ${links}\n---\n\n${body}\n`
const pc = (page: string, chunk: string) => path.join(proj, 'docs', 'wiki', page, `${chunk}.md`)
const mc = (page: string, chunk: string) => path.join(home, '.prdt', 'wiki', page, `${chunk}.md`)
function seedChunks() {
  fs.mkdirSync(path.join(proj, 'docs', 'wiki', 'fact--hooks'), { recursive: true })
  fs.writeFileSync(pc('fact--hooks', 'truncation'), CHUNK('잘림은 hook 명령마다', 'trunc body [[fact--hooks/order]]'))
  fs.writeFileSync(pc('fact--hooks', 'order'), CHUNK('순서는 등록순', 'order body [[fact--hooks/truncation]]'))
  // another page links the chunk that moves — it must not go dead
  fs.writeFileSync(pw('fact--apfs'), PAGE.replace('links: []', 'links: [fact--hooks/truncation]'))
}

test('chunk moves to the same machine address; siblings stay; both stores lint clean', () => {
  seedChunks()
  const before = read(pc('fact--hooks', 'truncation'))
  const r = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--yes'])
  expect(r.code).toBe(0)
  expect(r.out).toContain('sibling chunks stay')
  expect(read(mc('fact--hooks', 'truncation'))).toBe(before)                 // moved verbatim
  expect(read(pc('fact--hooks', 'order'))).toContain('order body')          // sibling untouched
  expect(fs.existsSync(mc('fact--hooks', 'order'))).toBe(false)
  const ptr = read(pc('fact--hooks', 'truncation'))
  expect(ptr).not.toContain('trunc body')
  expect(ptr).toContain('[[machine:fact--hooks/truncation]]')
  expect(ptr).toContain('promoted_to: machine:fact--hooks/truncation')
  expect(read(home, '.prdt', 'wiki', 'index.md')).toContain('- [[machine:fact--hooks]] fact · v1.1 · 1 chunk\n')   // slice 5: one line per page, chunks via refs
  const lint = run(proj, ['wiki', 'lint']).out
  expect(lint).not.toContain('does not exist')
  expect(lint).not.toContain('orphan')
  expect(lint).not.toContain('two shapes')
  expect(run(other, ['wiki', 'search', 'trunc']).out).toContain('machine:fact--hooks/truncation')
  const again = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--as', 'fact--hooks/t2', '--yes'])
  expect(again.code).not.toBe(0); expect(again.out).toContain('already a pointer')
})

test('chunk promote refusals: --section, shape-mismatched --as, existing target, machine single file, missing chunk', () => {
  seedChunks()
  const before = read(pc('fact--hooks', 'truncation'))
  const sec = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--section', 'x', '--yes'])
  expect(sec.code).not.toBe(0); expect(sec.out).toContain('--section')
  const asPage = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--as', 'fact--flat', '--yes'])
  expect(asPage.code).not.toBe(0); expect(asPage.out).toContain('chunk address')
  const pageAsChunk = run(proj, ['wiki', 'promote', 'fact--apfs', '--as', 'fact--apfs/one', '--yes'])
  expect(pageAsChunk.code).not.toBe(0); expect(pageAsChunk.out).toContain('chunk address')
  fs.mkdirSync(path.join(home, '.prdt', 'wiki', 'fact--hooks'), { recursive: true })
  fs.writeFileSync(mc('fact--hooks', 'truncation'), 'machine old\n')
  const exists = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--yes'])
  expect(exists.code).not.toBe(0); expect(exists.out).toContain('refused')
  expect(read(mc('fact--hooks', 'truncation'))).toBe('machine old\n')
  fs.writeFileSync(mach('fact--hooks2'), '---\ntitle: x\n---\n\nflat\n')
  const twoShapes = run(proj, ['wiki', 'promote', 'fact--hooks/truncation', '--as', 'fact--hooks2/truncation', '--yes'])
  expect(twoShapes.code).not.toBe(0); expect(twoShapes.out).toContain('two shapes')
  expect(fs.existsSync(path.join(home, '.prdt', 'wiki', 'fact--hooks2'))).toBe(false)
  const missing = run(proj, ['wiki', 'promote', 'fact--hooks/nope', '--yes'])
  expect(missing.code).not.toBe(0); expect(missing.out).toContain('no project wiki page')
  expect(read(pc('fact--hooks', 'truncation'))).toBe(before)
})

test('symlinked project chunk directory is refused; its target is never read', () => {
  const victim = path.join(sandbox, 'victim')
  fs.mkdirSync(victim, { recursive: true })
  fs.writeFileSync(path.join(victim, 'c.md'), PAGE)
  fs.symlinkSync(victim, path.join(proj, 'docs', 'wiki', 'fact--linkdir'))
  const r = run(proj, ['wiki', 'promote', 'fact--linkdir/c', '--yes'])
  expect(r.code).not.toBe(0); expect(r.out).toContain('symlink'); expect(r.out).not.toContain('promote plan')
  expect(fs.existsSync(mc('fact--linkdir', 'c'))).toBe(false)
})
