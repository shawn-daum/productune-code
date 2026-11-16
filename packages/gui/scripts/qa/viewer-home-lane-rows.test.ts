// T-1546 (T-1467 I4; approved screen docs/productune/artifacts/v1.17/v117-screen-set.html home-progress): with lane records the
// home progress shows one row per lane holding its bundles in order (→), 「레인 N · 묶음 M」, a finished bundle / lane marked ✓.
// Without lane records the scope block is the one-row-per-lane block of T-1415, unchanged.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { renderPage } from '@productune/viewer/lib/render.mjs'

const page = (data: unknown) => renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' } as never)
const VERSION = 'v9.8'

function ticket(dir: string, id: string, status: string, extra = '') {
  fs.writeFileSync(path.join(dir, `${id}.md`), `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: ${extra.includes('lane:') || extra.includes('bundles:') ? 'ops' : 'impl'}\nstatus: ${status}\nassignee: developer\ncreated: 2026-01-01\n${extra}---\n\nbody\n`)
}

function project(withRecords: boolean): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1546-')))
  fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({ slug: 'demo' }))
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: VERSION, current_task: null }))
  fs.mkdirSync(path.join(root, 'docs', 'prd'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs', 'prd', 'PRD.md'), `# PRD\n\n## ${VERSION} — round\n\n### 항목\n\n#### a1 — a\n`)
  const dir = path.join(root, 'docs', 'tickets', VERSION)
  fs.mkdirSync(dir, { recursive: true })
  // bundles: G1 (T-11, T-12 done) → G2 (T-21 open); G3 alone (T-31 done, finished); one loose ticket T-90
  ticket(dir, 'T-11', 'done')
  ticket(dir, 'T-12', 'done')
  ticket(dir, 'T-21', 'open')
  ticket(dir, 'T-31', 'done')
  ticket(dir, 'T-90', 'open')
  ticket(dir, 'T-101', 'done', 'deps: [T-11, T-12]\nlane: 묶음 2 첫째 묶음\ngate: docs/g1.md\n')
  ticket(dir, 'T-102', 'open', 'deps: [T-21]\nlane: 묶음 3 둘째 묶음\ngate: docs/g2.md\n')
  ticket(dir, 'T-103', 'done', 'deps: [T-31]\nlane: 묶음 5 셋째 묶음\ngate: docs/g3.md\n')
  if (withRecords) {
    ticket(dir, 'T-201', 'open', 'bundles: [T-101, T-102]\n')
    ticket(dir, 'T-202', 'open', 'bundles: [T-103]\n')
  }
  return root
}

describe('with lane records', () => {
  // collect.mjs (T-1571) passes the compute_lanes keys; stubbed here with the values compute_lanes gives this fixture
  const data = collectAll(project(true)) as { lanes: Array<Record<string, unknown>> }
  const keys: Record<string, [number, number, boolean, boolean]> = { '묶음 2 첫째 묶음': [1, 1, true, false], '묶음 3 둘째 묶음': [1, 2, false, true], '묶음 5 셋째 묶음': [2, 1, true, false] }
  data.lanes = data.lanes.map((l) => (keys[String(l.name)] ? { ...l, lane_no: keys[String(l.name)][0], lane_pos: keys[String(l.name)][1], finished: keys[String(l.name)][2], current: keys[String(l.name)][3] } : l))
  const html = page(data)
  const scope = /<div class="sc-e sc-lanes">[\s\S]*?<\/div><\/div><p class="e-note">[^<]*<\/p><\/div>|<div class="sc-e sc-lanes">[\s\S]*?(?=<div class="sc-waits-row">)/.exec(html)?.[0] ?? ''
  const rows = [...scope.matchAll(/<div class="lr[^"]*" data-lane-no="(\d+)">([\s\S]*?)(?=<div class="lr[ "]|<p class="e-note"|<\/div><\/div><\/div>$|$)/g)]

  it('the sub-title counts lanes and bundles: 레인 2 · 묶음 3', () => {
    expect(scope).toContain('이번 버전 레인 2 · 묶음 3')
  })

  it('one row per lane, labelled 레인 N, bundles in order joined by →', () => {
    expect([...scope.matchAll(/class="lr-l">(레인 \d+)</g)].map((m) => m[1])).toEqual(['레인 1', '레인 2'])
    const lane1 = /data-lane-no="1">[\s\S]*?(?=data-lane-no="2")/.exec(scope)![0]
    expect([...lane1.matchAll(/data-lane-bundle="([^"]+)"/g)].map((m) => m[1])).toEqual(['묶음 2 첫째 묶음', '묶음 3 둘째 묶음'])
    expect(lane1).toContain('class="lr-ar" aria-hidden="true">→<')
    expect(rows.length).toBeGreaterThanOrEqual(2)
  })

  it('bundle number and title are two spans; n/m is the bundle\'s own', () => {
    expect(scope).toContain('<b class="bd-n">묶음 2</b><span class="bd-t">첫째 묶음</span>')
    expect(scope).toMatch(/묶음 3[\s\S]*?<span class="bd-c">0\/2<\/span>/)
  })

  it('a finished bundle and a finished lane carry ✓; the first unfinished bundle is active', () => {
    expect(scope).toMatch(/class="bd bd-done" data-lane-bundle="묶음 2[^"]*"><div class="bd-h"><span class="bd-ok" aria-hidden="true">✓<\/span>/)
    expect(scope).toMatch(/class="bd bd-active" data-lane-bundle="묶음 3/)
    expect(scope).toMatch(/class="lr lr-done" data-lane-no="2"><div class="lr-h"><span class="lr-l">레인 2<\/span><span class="lr-end">끝 ✓<\/span>/)
    expect(/data-lane-no="1">[\s\S]*?(?=data-lane-no="2")/.exec(scope)![0]).not.toContain('lr-end')
  })

  it('the loose ticket is a note line, lane records are no work and no square', () => {
    expect(scope).toContain('기본 레인 0/1 · 레인 기록에 없는 열린 티켓 1')
    expect(scope).not.toContain('T-201')
  })

  it('wait lists sit under the lane rows', () => {
    expect(html.indexOf('class="sc-waits-row"')).toBeGreaterThan(html.indexOf('class="sc-e sc-lanes"'))
  })

  it('light · dark · 390 px: only token colours, grid cells can shrink, mobile stacks the bundles', () => {
    const css = /\.lr \{[^}]*\}/.exec(html)![0]
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i)
    expect(/\.lr-b \{[^}]*\}/.exec(html)![0]).toContain('minmax(0, 1fr)')
    expect(html).toMatch(/@media \(max-width: 600px\) \{ \.lr \{ grid-template-columns: minmax\(0, 1fr\)/)
    expect(/\.bd-t \{[^}]*\}/.exec(html)![0]).toContain('overflow-wrap: anywhere')
  })
})

describe('without lane records, or lane keys not passed', () => {
  const html = page(collectAll(project(true)))
  it('the scope block is the one-row-per-lane block of T-1415', () => {
    expect(html).toContain('<div class="sc-e">')
    expect(html).not.toContain('class="sc-e sc-lanes"')
    expect(html).not.toContain('data-lane-no=')
    expect([...html.matchAll(/class="e-row"/g)].length).toBeGreaterThanOrEqual(3)
  })
})
