// T-1519 (screen set docs/productune/artifacts/v1.17/v117-screen-set.html #screen-sidebar, 「제품 둘」): on a two-product page the
// sidebar's top line names the project only, and each product's 진행 상황 item carries that product's own progress card.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { renderPage, pageIdentityOf } from '@productune/viewer/lib/render.mjs'

const render = (data: unknown) => renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })

function write(root: string, rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const ticket = (id: string, o: { status?: string; type?: string; assignee?: string } = {}) =>
  `---\nid: ${id}\nslug: slug-${id}\ntype: ${o.type ?? 'impl'}\nstatus: ${o.status ?? 'open'}\nassignee: ${o.assignee ?? 'developer'}\ncreated: 2026-01-01\n---\nbody\n`

function project(two: boolean): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1519-')))
  write(root, '.prdt/config.json', JSON.stringify(two ? { slug: 'ntf-pm', lines: [{ name: 'ntf-archive' }] } : { slug: 'ntf-pm' }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'define', version: 'v2.2', current_task: null, ...(two ? { lines: { 'ntf-archive': { stage: 'build', version: 'v1.2' } } } : {}) }))
  write(root, 'docs/tickets/v2.2/T-101.md', ticket('T-101', { status: 'done' }))
  write(root, 'docs/tickets/v2.2/T-102.md', ticket('T-102'))
  if (two) {
    write(root, 'docs/tickets/ntf-archive/v1.2/T-201.md', ticket('T-201', { status: 'done', type: 'impl' }))
    write(root, 'docs/tickets/ntf-archive/v1.2/T-202.md', ticket('T-202'))
    write(root, 'docs/tickets/ntf-archive/v1.2/T-203.md', ticket('T-203', { type: 'decision', assignee: 'user' }))
  }
  return root
}

/** The home store's sidebar (the first `<nav class="sidebar">`). */
const homeSidebar = (html: string) => /<nav class="sidebar">[\s\S]*?<\/nav>/.exec(html)![0]
const cardsIn = (sb: string) => [...sb.matchAll(/<div class="sp" [\s\S]*?aria-label="[^"]*"><div class="sp-top"[\s\S]*?<div class="sp-wait">[\s\S]*?<\/div><\/div>/g)].map((m) => m[0])

describe('T-1519: two-product sidebar', () => {
  let root: string
  let data: ReturnType<typeof collectAll>
  let sb: string
  beforeAll(() => {
    root = project(true)
    data = collectAll(root)
    sb = homeSidebar(render(data))
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('top line is the project name only — no version, no stage', () => {
    const id = /<div class="sidebar-id"[^>]*>([\s\S]*?)<\/div>/.exec(sb)![1]
    expect(id).toBe('<b>ntf-pm</b>')
    expect(id).not.toMatch(/sid-v|sid-st|v2\.2|define/)
  })

  it('each product has its own card, right under its own 진행 상황 item', () => {
    expect(cardsIn(sb)).toHaveLength(2)
    const idx = (key: string) => sb.indexOf(`data-group-select="${key}"`)
    const cardIdx = (key: string) => sb.indexOf(`data-card-open="${key}"`)
    expect(idx('progress')).toBeGreaterThan(-1)
    expect(idx('ntf-archive/progress')).toBeGreaterThan(-1)
    // card follows its item and precedes the next item
    const next = (from: number) => sb.indexOf('<button', from + 10)
    for (const key of ['progress', 'ntf-archive/progress']) {
      expect(cardIdx(key)).toBeGreaterThan(idx(key))
      expect(cardIdx(key)).toBeLessThan(next(idx(key)))
    }
  })

  it("each card is filled from that product's own state", () => {
    const ids = pageIdentityOf(data)
    expect(ids.multi).toBe(true)
    expect(ids.cards['progress']).toMatchObject({ stage: 'define', done: 1, total: 2, dec: 0, req: 0 })
    expect(ids.cards['ntf-archive/progress']).toMatchObject({ stage: 'build', done: 1, total: 3, dec: 1, req: 0 })
    const [home, arch] = cardsIn(sb)
    expect(home).toContain('<b>1</b><span class="sp-of">/2</span>')
    expect(home).toContain('dec <b>0</b>')
    expect(arch).toContain('<b>1</b><span class="sp-of">/3</span>')
    expect(arch).toContain('dec <b>1</b>')
  })

  it("an added product's card equals what that product's own project shows (statusline-parity source)", () => {
    // the same numbers a one-product project with those tickets/stage yields
    const solo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1519-solo-')))
    try {
      write(solo, '.prdt/config.json', JSON.stringify({ slug: 'ntf-archive' }))
      write(solo, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.2', current_task: null }))
      write(solo, 'docs/tickets/v1.2/T-201.md', ticket('T-201', { status: 'done' }))
      write(solo, 'docs/tickets/v1.2/T-202.md', ticket('T-202'))
      write(solo, 'docs/tickets/v1.2/T-203.md', ticket('T-203', { type: 'decision', assignee: 'user' }))
      expect(pageIdentityOf(collectAll(solo)).card).toEqual(pageIdentityOf(data).cards['ntf-archive/progress'])
    } finally {
      fs.rmSync(solo, { recursive: true, force: true })
    }
  })
})

describe('T-1519: one-product sidebar unchanged', () => {
  it('top line keeps project · version · stage, one card under 진행 상황', () => {
    const root = project(false)
    try {
      const sb = homeSidebar(render(collectAll(root)))
      expect(/<div class="sidebar-id"[^>]*>([\s\S]*?)<\/div>/.exec(sb)![1]).toBe('<b>ntf-pm</b> <span class="sid-sep">·</span> <span class="sid-v">v2.2</span> <span class="sid-st">define</span>')
      expect(cardsIn(sb)).toHaveLength(1)
      expect(sb).toContain('data-card-open="progress"')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
