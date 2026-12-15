// T-1567 → T-1720 (T-1700 supersedes T-1511 X1; screen set T-1719 screen 1): the viewer home draws one 「먼저 써 보기」
// line per record of the schedule JSON (`early`), above the scope card — no public-patch 「먼저 배포」 line any more.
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
    lanes: [{ name: '기본', besteffort: true, linked: true, done: 0, total: 1, tickets: ['T-1'] }],
    schedule,
    prd: { current: { body: '', rel: 'docs/prd/PRD.md', frontmatter: {} }, closed: [], openItems: [], gatePath: '' },
    tickets: { included: [tk('T-1')], omitted: [] },
    wiki: [], features: [], featureTaxonomy: null, artifacts: { entries: [] },
  }
  const html = renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
  return /<section class="store-section active" data-store="home"[\s\S]*?<\/section>/.exec(html)![0]
}

// the compute_schedule JSON (python shape): an install record, one of three tickets to try done
const pending = { ticket: 'T-10', path: 'install', status: 'open', done: 1, total: 3, tried: null,
  deps: [{ id: 'T-2', status: 'done', version: 'v1.12' }, { id: 'T-3', status: 'open', version: 'v1.12' }, { id: 'T-4', status: 'open', version: 'v1.12' }] }
// what collect.mjs stores: the python JSON through scheduleForView — the ONE mapping
const collected = (early: unknown[]) => scheduleForView({ critical_path: [], cp_length: 0, rows: [], early })

describe('home 「먼저 써 보기」 line (T-1720)', () => {
  it('earlySlices keeps what the line draws; a missing or malformed `early`, or the old X1 shape, is []', () => {
    expect(earlySlices({ early: [pending] })).toEqual([{ ticket: 'T-10', path: 'install', deps: [{ id: 'T-2', done: true }, { id: 'T-3', done: false }, { id: 'T-4', done: false }], done: 1, total: 3, tried: null }])
    expect(earlySlices({})).toEqual([])
    expect(earlySlices(undefined)).toEqual([])
    expect(earlySlices({ early: [{ ticket: 'T-10', version: 'v1.11.4', deployed: null }] })).toEqual([])
    expect(earlySlices({ early: [{ ...pending, path: 'prod' }] })).toEqual([])
  })

  it('before trying, from the COLLECTED shape: 먼저 써 보기 <path> · ops · 써 볼 티켓 n/m (완료 / 열림) · 써 보기 전, above the scope card', () => {
    const h = home(collected([pending]))
    const row = /<div class="home-early">[\s\S]*?<\/div>/.exec(h)?.[0] ?? ''
    expect(row).toBe('<div class="home-early"><span>먼저 써 보기 이 기기 설치</span><span>T-10</span><span>써 볼 티켓 1/3 (T-2 완료 · T-3 열림 · T-4 열림)</span><span>써 보기 전</span></div>')
    expect(h.indexOf('class="home-early"')).toBeLessThan(h.indexOf('class="cp-h">스코프'))
    expect(h).not.toContain('먼저 배포')
  })

  it('after trying: 먼저 써 보기 <path> · <tried> <MM-DD> · <ops> 완료 기준 측정 시작, for each of the three paths', () => {
    const h = home(collected([{ ...pending, status: 'done', tried: '2026-12-09' }]))
    expect(h).toContain('<div class="home-early"><span>먼저 써 보기 이 기기 설치</span><span>이 기기에 설치됨 12-09</span><span>T-10 완료 기준 측정 시작</span></div>')
    expect(home(collected([{ ...pending, path: 'local', tried: '' }]))).toContain('<span>먼저 써 보기 dev 로컬 테스트</span><span>dev 로컬 테스트함</span>')
    expect(home(collected([{ ...pending, path: 'staging', tried: '2026-12-10' }]))).toContain('<span>먼저 써 보기 staging에 올리기</span><span>staging에 올림 12-10</span>')
  })

  it('no record: no line', () => {
    expect(home(collected([]))).not.toContain('home-early')
    expect(home({ critical_path: [], cp_length: 0, rows: [] })).not.toContain('home-early')
    expect(home(undefined)).not.toContain('home-early')
  })
})
