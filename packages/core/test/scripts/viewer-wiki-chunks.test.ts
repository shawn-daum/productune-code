/**
 * T-1723 — the viewer's wiki store lists a chunk directory (`<page>/<chunk>.md`,
 * T-1703) as ONE page, the way `prdt wiki reindex` lists it: title from a
 * chunk's `page_title:`, type from the `<type>--` head, superseded only when
 * every chunk is, version when every chunk shares it, body = the chunk spans.
 * A hidden (`.`) directory — the split script's temp dir — and a linked
 * directory are not pages; a product page shadows the shared page of that name
 * in either shape.
 */
import path from 'path'
import fs from 'fs'
import { test, expect, beforeEach, afterEach } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const viewerLib = path.resolve(__dirname, '../../../viewer/lib')
let root: string

function write(rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const fm = (lines: string[], body: string) => ['---', ...lines, '---', body, ''].join('\n')

beforeEach(() => { root = fs.realpathSync(tmpDir('prdt-viewer-wiki-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

async function wiki(dirs: string[]) {
  const { collectWiki } = await import(path.join(viewerLib, 'collect.mjs'))
  return collectWiki(root, { layout: dirs.length > 1 ? 'product' : 'legacy', layerDirs: () => dirs.map((d) => path.join(root, d)) })
}

test('a chunk directory is one page beside the flat pages, in name order', async () => {
  write('docs/wiki/index.md', '# index\n')
  write('docs/wiki/fact--a.md', fm(['title: A', 'type: fact', 'status: live'], 'a body'))
  write('docs/wiki/fact--hooks/order.md', fm(['title: hooks run in order', 'status: live', 'version: v1.2'], '## Order\nfirst'))
  write('docs/wiki/fact--hooks/truncation.md', fm(['title: cut per hook', 'page_title: Claude hooks', 'status: live', 'version: v1.2'], '## Cut\nsecond'))
  write('docs/wiki/fact--old/x.md', fm(['title: x', 'status: superseded', 'version: v1.1'], 'x'))
  write('docs/wiki/fact--old/y.md', fm(['title: y', 'status: superseded', 'version: v1.2'], 'y'))
  write('docs/wiki/.fact--tmp.split-1/a.md', fm(['title: tmp', 'status: live'], 'tmp'))
  fs.mkdirSync(path.join(root, 'docs/wiki/fact--empty'))
  const docs = await wiki(['docs/wiki'])
  expect(docs.map((d: any) => d.rel)).toEqual(['docs/wiki/fact--a.md', 'docs/wiki/fact--hooks', 'docs/wiki/fact--old'])
  const hooks = docs[1]
  expect(hooks.frontmatter).toEqual({ title: 'Claude hooks', type: 'fact', status: 'live', version: 'v1.2', chunks: 2 })
  expect(hooks.body).toContain('## Order\nfirst')
  expect(hooks.body).toContain('## Cut\nsecond')
  expect(docs[2].frontmatter).toEqual({ title: 'fact--old', type: 'fact', status: 'superseded', chunks: 2 })
})

test('a linked directory is not read; a product page shadows the shared page of that name in either shape', async () => {
  write('outside/fact--evil/a.md', fm(['title: evil', 'status: live'], 'evil'))
  fs.mkdirSync(path.join(root, 'docs/_shared/wiki'), { recursive: true })
  fs.symlinkSync(path.join(root, 'outside/fact--evil'), path.join(root, 'docs/_shared/wiki/fact--evil'))
  write('docs/_shared/wiki/fact--x/a.md', fm(['title: shared chunk', 'status: live'], 'shared'))
  write('docs/p/wiki/fact--x.md', fm(['title: product x', 'type: fact', 'status: live'], 'product'))
  const docs = await wiki(['docs/p/wiki', 'docs/_shared/wiki'])
  expect(docs.map((d: any) => d.rel)).toEqual(['docs/p/wiki/fact--x.md'])
})

test('chunk bodies join by `order:` (map row order), not file name; a chunk without it follows the numbered ones in name order', async () => {
  write('docs/wiki/fact--ord/a-late.md', fm(['title: late', 'order: 3', 'status: live'], '## Third'))
  write('docs/wiki/fact--ord/b-first.md', fm(['title: first', 'order: 1', 'status: live'], '## First'))
  write('docs/wiki/fact--ord/c-second.md', fm(['title: second', 'order: 2', 'status: live'], '## Second'))
  write('docs/wiki/fact--ord/0-legacy.md', fm(['title: legacy', 'status: live'], '## Legacy'))
  const docs = await wiki(['docs/wiki'])
  const heads = docs[0].body.split('\n').filter((l: string) => l.startsWith('## '))
  expect(heads).toEqual(['## First', '## Second', '## Third', '## Legacy'])
})

test('T-1811: a flat page without `type:` takes its type from the name head; frontmatter type wins', async () => {
  write('docs/wiki/fact--x.md', fm(['title: X', 'status: live'], 'x'))
  write('docs/wiki/term--y.md', fm(['title: Y', 'status: live'], 'y'))
  write('docs/wiki/fact--z.md', fm(['title: Z', 'type: term', 'status: live'], 'z'))
  const docs = await wiki(['docs/wiki'])
  const t = Object.fromEntries(docs.map((d: any) => [d.rel.split('/').pop(), d.frontmatter.type]))
  expect(t).toEqual({ 'fact--x.md': 'fact', 'term--y.md': 'term', 'fact--z.md': 'term' })
})
