// T-1576: a link to an added product's artifact (`prdt viewer docs/<product>/artifacts/<bucket>/<file>`) opens it
// instead of the 「옮겨지거나 지워졌어요」 notice. Cause: collectAll read only the home product's manifest.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterAll } from 'vitest'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { buildAnchors, renderPage } from '@productune/viewer/lib/render.mjs'

function write(root: string, rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const manifest = (bucket: string, file: string) => JSON.stringify({ entries: [{ bucket, path: file, kind: 'screen-set', status: 'draft', added_at: '2026-01-01' }] })

const roots: string[] = []
function project(two: boolean): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1576-')))
  roots.push(root)
  write(root, '.prdt/config.json', JSON.stringify(two ? { slug: 'ntf-pm', products: [{ name: 'ntf-archive' }] } : { slug: 'ntf-pm' }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'define', version: 'v2.2', current_task: null, ...(two ? { lines: { 'ntf-archive': { stage: 'build', version: 'v1.7' } } } : {}) }))
  write(root, 'docs/_shared/wiki/.keep', '')
  write(root, 'docs/ntf-pm/artifacts/manifest.json', manifest('v2.2', 'home-set.html'))
  write(root, 'docs/ntf-pm/artifacts/v2.2/home-set.html', '<p>home</p>')
  if (two) {
    write(root, 'docs/ntf-archive/artifacts/manifest.json', manifest('v1.7', 'v1-7-screen-set.html'))
    write(root, 'docs/ntf-archive/artifacts/v1.7/v1-7-screen-set.html', '<p>archive</p>')
  }
  return root
}
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

describe('T-1576: second product artifact link', () => {
  it('the anchor table resolves both products artifact paths', () => {
    const data = collectAll(project(true))
    expect(data.docsLayout.layout).toBe('product')
    const a = buildAnchors(data)
    expect(a['docs/ntf-pm/artifacts/v2.2/home-set.html']).toMatchObject({ s: 'home', g: 'artifact', k: 'artifact', i: 'v2.2/home-set.html' })
    expect(a['docs/ntf-archive/artifacts/v1.7/v1-7-screen-set.html']).toMatchObject({ s: 'artifact', g: 'ntf-archive/v1.7', k: 'artifact', i: 'ntf-archive/v1.7/v1-7-screen-set.html' })
  })

  it('the artifact panel for the second product links its real file', () => {
    const html = renderPage({ data: collectAll(project(true)), dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '', repoRootHref: '..' })
    expect(html).toContain('docs/ntf-archive/artifacts/v1.7/v1-7-screen-set.html')
  })

  it('one-product project: same anchors as before, no line keys', () => {
    const a = buildAnchors(collectAll(project(false)))
    expect(Object.keys(a).filter((k) => k.includes('/artifacts/'))).toEqual(['docs/ntf-pm/artifacts/v2.2/home-set.html'])
  })
})
