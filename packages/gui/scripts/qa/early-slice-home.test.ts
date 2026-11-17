// T-1567 (deploy design I6, docs/productune/artifacts/v1.17/deploy-target-and-version-boundary.md §4.2): the viewer
// home draws one 「먼저 배포」 line per slice record of the schedule JSON (`early`), above the scope card.
import { describe, it, expect } from 'vitest'
import { renderPage } from '@productune/viewer/lib/render.mjs'
import { earlySlices } from '@productune/viewer/lib/home-graph.mjs'
import { scheduleForView } from '@productune/viewer/lib/collect.mjs'

const tk = (id: string) => ({
  bucket: 'v1.12', rel: `docs/tickets/v1.12/${id}.md`,
  frontmatter: { id, slug: `slug-${id}`, type: 'impl', status: 'open', assignee: 'developer', deps: [], prd_item: '' }, body: '',
})

function home(schedule: unknown) {
  const data = {
    poState: { stage: 'build', version: 'v1.12', current_task: null },
    currentVersion: 'v1.12',
    lanes: [{ name: '기본 레인', besteffort: true, linked: true, done: 0, total: 1, tickets: ['T-1'] }],
    schedule,
    prd: { current: { body: '', rel: 'docs/prd/PRD.md', frontmatter: {} }, closed: [], openItems: [], gatePath: '' },
    tickets: { included: [tk('T-1')], omitted: [] },
    wiki: [], features: [], featureTaxonomy: null, artifacts: { entries: [] },
  }
  const html = renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
  return /<section class="store-section active" data-store="home"[\s\S]*?<\/section>/.exec(html)![0]
}

// the compute_schedule JSON (python shape) — QA fixture: one of three slice tickets done
const pending = { ticket: 'T-10', version: 'v1.11.4', status: 'open', done: 1, total: 3, deployed: null, decision: null,
  deps: [{ id: 'T-2', status: 'done', version: 'v1.12' }, { id: 'T-3', status: 'open', version: 'v1.12' }, { id: 'T-4', status: 'open', version: 'v1.12' }] }
// what collect.mjs stores: the python JSON through scheduleForView — the ONE mapping
const collected = (early: unknown[]) => scheduleForView({ critical_path: [], cp_length: 0, rows: [], early })

describe('home 「먼저 배포」 line (T-1567)', () => {
  it('earlySlices keeps what the line draws; a missing or malformed `early` is []', () => {
    expect(earlySlices({ early: [pending] })).toEqual([{ ticket: 'T-10', version: 'v1.11.4', deps: [{ id: 'T-2', done: true }, { id: 'T-3', done: false }, { id: 'T-4', done: false }], done: 1, total: 3, deployed: null }])
    expect(earlySlices({})).toEqual([])
    expect(earlySlices(undefined)).toEqual([])
    expect(earlySlices({ early: [{ version: 'v1' }] })).toEqual([])
  })

  it('before deploy, from the COLLECTED shape: head · ops ticket · each slice ticket ✓ / … · n/m as compute_schedule says · 배포 전, above the scope card', () => {
    const h = home(collected([pending]))
    const row = /<div class="home-early">[\s\S]*?<\/div>/.exec(h)?.[0] ?? ''
    expect(row).toBe('<div class="home-early"><span>먼저 배포 v1.11.4 T-10</span><span>← T-2 ✓ · T-3 … · T-4 …</span><span>1/3</span><span>배포 전</span></div>')
    expect(h.indexOf('class="home-early"')).toBeLessThan(h.indexOf('class="cp-h">스코프'))
  })

  it('after deploy: 먼저 배포 <v> · 배포 <day> · 측정 시작 (<ops> acceptance)', () => {
    const shipped = { ...pending, deployed: '2026-11-13', decision: 'T-11' }
    const h = home(collected([shipped]))
    expect(h).toContain('<div class="home-early"><span>먼저 배포 v1.11.4</span><span>배포 2026-11-13</span><span>측정 시작 (T-10 acceptance)</span></div>')
  })

  it('no slice record: no line', () => {
    expect(home(collected([]))).not.toContain('home-early')
    expect(home({ critical_path: [], cp_length: 0, rows: [] })).not.toContain('home-early')
    expect(home(undefined)).not.toContain('home-early')
  })
})
