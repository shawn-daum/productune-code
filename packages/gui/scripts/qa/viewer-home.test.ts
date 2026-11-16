// T-881: Home 「현재 버전」 — the graph logic (home-graph.mjs), the screen
// the approved screen set draws (docs/artifacts/v1.12/define-screen-set.html,
// home-progress + home-cases), and the T-796 acceptance lines that live in
// the generated page.
import { describe, it, expect } from 'vitest'
import { renderPage, TEMPLATE_CSS, buildAnchors } from '@productune/viewer/lib/render.mjs'
import { collectPrdGatePath, laneFacts, laneRecordFields, scheduleFacts } from '@productune/viewer/lib/collect.mjs'
import { buildLaneGraph } from '@productune/viewer/lib/lane-graph.mjs'
import { buildHomeGraph, findGateTicket, waitLists, stageSegments, stageOfTicketType } from '@productune/viewer/lib/home-graph.mjs'

type T = { id: string; type?: string; status?: string; assignee?: string; deps?: string[]; prd_item?: string; body?: string }
const tk = (o: T) => ({
  bucket: 'v1.12',
  rel: `docs/tickets/v1.12/${o.id}.md`,
  frontmatter: { id: o.id, slug: `slug-${o.id}`, type: o.type ?? 'impl', status: o.status ?? 'open', assignee: o.assignee ?? 'developer', deps: o.deps ?? [], prd_item: o.prd_item ?? '' },
  body: o.body ?? '',
})
const GATE = 'docs/artifacts/v1.12/obs.md'
const gate = (deps: string[]) => tk({ id: 'T-90', type: 'ops', assignee: 'po', deps, body: `acceptance: \`${GATE}\` exists` })
const ids = (s: Set<string>) => [...s].sort()

describe('home graph — which route is drawn (T-796 / T-865)', () => {
  it('before Build (no gate ticket, or a gate with no deps) the main path is not connected and only the critical path draws', () => {
    const g = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] }), tk({ id: 'T-3' })], gatePath: GATE })
    expect(g.connected).toBe(false)
    expect(g.nodes.map((n) => n.id)).toEqual(['T-1', 'T-2'])
    expect(g.nodes.every((n) => !n.sp)).toBe(true)
    const noDeps = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), gate([])], gatePath: GATE })
    expect(noDeps.connected).toBe(false)
  })

  it('case 1/2: a main path at least as long as the longest chain is one route — main path and critical path together', () => {
    const g = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] }), tk({ id: 'T-3', deps: ['T-2'] }), gate(['T-3']), tk({ id: 'T-7' })], gatePath: GATE })
    expect(g.connected).toBe(true)
    expect(ids(g.spine)).toEqual(['T-1', 'T-2', 'T-3', 'T-90'])
    expect(g.cpIsSpine).toBe(true)
    expect(g.nodes.find((n) => n.id === 'T-90')!.gate).toBe(true)
  })

  it('case 3: a rider chain longer than the main path draws as its own critical path, never a main path longer than it', () => {
    const g = buildHomeGraph({
      tickets: [tk({ id: 'T-1' }), gate(['T-1']), ...['T-11', 'T-12', 'T-13', 'T-14'].map((id, i, a) => tk({ id, deps: i ? [a[i - 1]] : [], prd_item: 'v1.12#riders' }))],
      gatePath: GATE,
    })
    expect(g.cpIsSpine).toBe(false)
    expect(ids(g.cp)).toEqual(['T-11', 'T-12', 'T-13', 'T-14'])
    expect(g.nodes.find((n) => n.id === 'T-11')!.rider).toBe(true)
    // the spine's longest chain (2) is shorter than the critical path (4)
    expect(g.spine.size).toBe(2)
  })

  it('cases 4-8: fork, join, diamond and uneven lanes keep the longest chain as the critical path', () => {
    const fork = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] }), tk({ id: 'T-3', deps: ['T-1'] }), tk({ id: 'T-4', deps: ['T-3'] })], gatePath: '' })
    expect(ids(fork.cp)).toEqual(['T-1', 'T-3', 'T-4'])
    const join = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), tk({ id: 'T-2' }), tk({ id: 'T-3', deps: ['T-1', 'T-2'] }), tk({ id: 'T-0' }), tk({ id: 'T-5', deps: ['T-0'] }), tk({ id: 'T-6', deps: ['T-5'] }), tk({ id: 'T-7', deps: ['T-6'] })], gatePath: '' })
    expect(ids(join.cp)).toEqual(['T-0', 'T-5', 'T-6', 'T-7'])
    const lanes = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] }), tk({ id: 'T-3', deps: ['T-2'] }), tk({ id: 'T-4' })], gatePath: '' })
    expect(ids(lanes.cp)).toEqual(['T-1', 'T-2', 'T-3'])
  })

  it('a dependency on a closed or other-version ticket is no edge; a closed dependency of a rider shows as a done node', () => {
    const g = buildHomeGraph({ tickets: [tk({ id: 'T-1' }), gate(['T-1']), tk({ id: 'T-5', status: 'done' }), tk({ id: 'T-6', deps: ['T-5', 'T-999'] })], gatePath: GATE })
    expect(g.nodes.find((n) => n.id === 'T-5')!.done).toBe(true)
    expect(g.edges).toContainEqual({ from: 'T-5', to: 'T-6' })
    expect(g.edges.some((e) => e.from === 'T-999')).toBe(false)
  })

  it('case 9: a drawn open decision or assignee-user ticket carries the waits mark', () => {
    const g = buildHomeGraph({ tickets: [tk({ id: 'T-1', type: 'decision', assignee: 'user' }), tk({ id: 'T-2', deps: ['T-1'] })], gatePath: '' })
    expect(g.nodes.find((n) => n.id === 'T-1')!.waits).toBe(true)
    expect(g.nodes.find((n) => n.id === 'T-2')!.waits).toBe(false)
  })

})

describe('home wait lists — the T-849 rule the statusline dec / req uses', () => {
  const row = (bucket: string, o: T) => ({ bucket, fm: tk(o).frontmatter })
  it('dec = open decisions, req = open assignee-user non-decisions, across every version directory', () => {
    const r = waitLists([
      row('v1.12', { id: 'T-5', type: 'decision', assignee: 'user' }),
      row('v1.11', { id: 'T-3', type: 'decision', assignee: 'user' }),
      row('v1.11', { id: 'T-4', type: 'ops', assignee: 'user' }),
      row('v1.12', { id: 'T-6', type: 'decision', assignee: 'user', status: 'done' }),
      row('v1.12', { id: 'T-7', type: 'impl', assignee: 'developer' }),
      row('backlog', { id: 'T-8', type: 'ops', assignee: 'user' }),
    ])
    expect(r.dec.map((f) => f.id)).toEqual(['T-3', 'T-5'])
    expect(r.req.map((f) => f.id)).toEqual(['T-4'])
  })
})

describe('home wait lists — req hides blocked user tasks (T-961)', () => {
  const row = (bucket: string, o: T) => ({ bucket, fm: tk(o).frontmatter })
  it('req keeps an assignee-user ticket only when no dep is still open', () => {
    const r = waitLists([
      row('v1.13', { id: 'T-1', type: 'impl', assignee: 'developer' }),
      row('v1.13', { id: 'T-2', type: 'impl', assignee: 'developer', status: 'done' }),
      row('v1.13', { id: 'T-10', type: 'ops', assignee: 'user', deps: ['T-1'] }),
      row('v1.13', { id: 'T-11', type: 'ops', assignee: 'user', deps: ['T-2'] }),
      row('v1.13', { id: 'T-12', type: 'ops', assignee: 'user' }),
    ])
    expect(r.req.map((f) => f.id)).toEqual(['T-11', 'T-12'])
  })
  it('a dep that is open in another line blocks too (allRows spans every line); backlog never blocks', () => {
    const mine = [row('v2.2', { id: 'T-720', type: 'ops', assignee: 'user', deps: ['T-9102'] }), row('v2.2', { id: 'T-721', type: 'ops', assignee: 'user', deps: ['T-9103'] })]
    const other = [row('v1.2', { id: 'T-9102', type: 'impl', assignee: 'developer' }), row('backlog', { id: 'T-9103', type: 'impl', assignee: 'developer' })]
    expect(waitLists(mine).req.map((f) => f.id)).toEqual(['T-720', 'T-721'])
    expect(waitLists(mine, [...mine, ...other]).req.map((f) => f.id)).toEqual(['T-721'])
  })
})

describe('home stage bar and PRD gate path', () => {
  it('reads design and decision as define, qa and ops as ship, everything else as build; retro stays empty', () => {
    expect(['design', 'decision', 'impl', 'qa', 'ops', 'x'].map(stageOfTicketType)).toEqual(['define', 'define', 'build', 'ship', 'ship', 'build'])
    const segs = stageSegments([tk({ id: 'T-2', type: 'design' }), tk({ id: 'T-1', type: 'design', status: 'done' }), tk({ id: 'T-3', status: 'dropped' })])
    expect(segs.map((s) => s.stage)).toEqual(['define', 'build', 'ship', 'retro'])
    expect(segs[0].tickets).toEqual([{ id: 'T-1', done: true }, { id: 'T-2', done: false }])
    expect(segs[3].tickets).toEqual([])
  })
  it('names the gate artifact path from the open PRD section 합격선 row', () => {
    const prd = '## v1.12 — x\n\n| **합격선** | **`docs/artifacts/v1.12/obs.md` 가 존재하고** |\n\n## v1.13\n| **합격선** | `docs/other.md` |'
    expect(collectPrdGatePath(prd, 'v1.12')).toBe('docs/artifacts/v1.12/obs.md')
    expect(collectPrdGatePath('## v1.12\nnothing', 'v1.12')).toBe('')
  })
})

describe('findGateTicket — the real gate survives later tickets that merely mention the path (T-914)', () => {
  const mention = (id: string, o: Partial<T> = {}) => tk({ id, body: `see \`${GATE}\``, ...o })
  const pick = (ts: ReturnType<typeof tk>[]) => findGateTicket(ts, GATE)?.frontmatter.id ?? null
  const chain = [tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] })]

  it('a later open or done ticket that only mentions the path does not displace the end of the dependency chain', () => {
    expect(pick([...chain, gate(['T-2']), mention('T-95')])).toBe('T-90')
    expect(pick([...chain, gate(['T-2']), mention('T-95', { status: 'done' })])).toBe('T-90')
    expect(pick([...chain, gate(['T-2']), mention('T-95', { deps: ['T-1'] })])).toBe('T-90') // shorter chain behind it
  })
  it('a dropped ticket is never the gate, however late or deep', () => {
    expect(pick([...chain, gate(['T-2']), mention('T-95', { status: 'dropped', deps: ['T-2', 'T-90'] })])).toBe('T-90')
    expect(pick([mention('T-95', { status: 'dropped' })])).toBeNull()
  })
  it('null without a path or without any live ticket naming it; ties go to the higher number; cycles do not hang', () => {
    expect(findGateTicket([gate([])], '')).toBeNull()
    expect(pick([tk({ id: 'T-1' })])).toBeNull()
    expect(pick([mention('T-3'), mention('T-7')])).toBe('T-7')
    expect(pick([mention('T-1', { deps: ['T-2'] }), mention('T-2', { deps: ['T-1'] })])).not.toBeNull()
  })
})

function page(tickets: ReturnType<typeof tk>[], opts: { gatePath?: string; stage?: string; lanes?: unknown[]; schedule?: unknown } = {}) {
  const data = {
    poState: { stage: opts.stage ?? 'build', version: 'v1.12', current_task: null },
    currentVersion: 'v1.12',
    lanes: opts.lanes,
    schedule: opts.schedule,
    prd: { current: { body: '', rel: 'docs/prd/PRD.md', frontmatter: {} }, closed: [], openItems: [{ key: 'a', label: '기능 화면: 영역 사이드바' }], gatePath: opts.gatePath ?? '' },
    tickets: { included: tickets, omitted: [{ bucket: 'v1.11', count: 1, bytes: 1, tickets: [{ rel: 'docs/tickets/v1.11/T-3.md', frontmatter: { id: 'T-3', slug: 'old-decision', type: 'decision', status: 'open', assignee: 'user' } }], bodies: {} }] },
    wiki: [],
    features: [],
    featureTaxonomy: null,
    artifacts: { entries: [] },
  }
  const html = renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
  const home = /<section class="store-section active" data-store="home"[\s\S]*?<\/section>/.exec(html)![0]
  return { html, home }
}

describe('home screen — T-796 acceptance in the generated page', () => {
  const tickets = [tk({ id: 'T-1', prd_item: 'v1.12#a' }), tk({ id: 'T-2', deps: ['T-1'], assignee: 'user', type: 'ops' }), gate(['T-2'])]
  const connected = page(tickets, { gatePath: GATE })
  const before = page([tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] })], { stage: 'define' })

  it('names the tab 「현재 버전」 and the heading 「현재 버전 · v1.12」; the matrix is gone', () => {
    expect(connected.html).toContain('aria-label="현재 버전"')
    expect(connected.home).toContain('현재 버전 · v1.12')
    expect(connected.home).not.toContain('stage-matrix')
    expect(connected.home).not.toContain('>홈<')
  })
  it('T-961: stage-bar labels read 「티켓 n」 per stage and 「티켓 완료 n/m」 for the version (v1.13 screen set, T-955)', () => {
    expect(connected.home).toContain('<span class="sb-n">티켓 1</span>')
    expect(connected.home).toContain('<span class="sb-n">티켓 0</span>')
    expect(connected.home).toContain('<span class="sb-total">티켓 완료 0/3</span>')
  })
  it('draws the stage bar, 스코프, both wait lists and the dependency block (named 「dependency」)', () => {
    expect(connected.home).toContain('class="sb"')
    expect(connected.home).toContain('스코프')
    expect(connected.home).toContain('결정사항')
    expect(connected.home).toContain('요청사항')
    expect(connected.home).toContain('dependency')
    expect(connected.home).not.toContain('메인 패스')
  })
  it('T-961 (T-1343 spellings): 결정사항 · 요청사항 sit left of 스코프, dependency stays below', () => {
    const h = connected.home
    const w = h.indexOf('class="sc-waits"')
    const sc = h.indexOf('class="cp-h">스코프')
    const dep = h.indexOf('class="cp-h">dependency')
    expect(w).toBeGreaterThan(-1)
    expect(w).toBeLessThan(sc)
    expect(sc).toBeLessThan(dep)
  })
  it('T-1572: no 「메인 패스」 notice, chip or legend at any stage — before Build included', () => {
    for (const stage of ['define', 'build', 'ship']) {
      const h = page([tk({ id: 'T-1' }), tk({ id: 'T-2', deps: ['T-1'] })], { stage }).home
      expect(h).not.toContain('메인 패스')
      expect(h).not.toContain('Build 진입')
      expect(h).not.toContain('cp-spine-none')
    }
  })
  it('T-904 B: 0 open tickets shows only 「열린 티켓이 없어요.」 at define, build and ship', () => {
    for (const stage of ['define', 'build', 'ship']) {
      const h = page([tk({ id: 'T-1', status: 'done' })], { stage }).home
      expect(h).toContain('열린 티켓이 없어요.')
      expect(h).not.toContain('메인 패스가 아직 이어지지 않았어요')
      expect(h).not.toContain('Build 진입 전')
    }
  })
  it('the wait lists list a previous-version decision and each entry opens its detail in place', () => {
    expect(connected.home).toContain('class="cp-went" data-detail-kind="ticket" data-detail-id="T-3"')
    expect(connected.html).toContain('"T-3"') // its detail entry exists in the page data
  })
  it('a ticket anchor opens inside Home', () => {
    const anchors = buildAnchors({ currentVersion: 'v1.12', tickets: { included: tickets, omitted: [] }, wiki: [], features: [], featureTaxonomy: null, prd: { current: { body: '' }, closed: [], openItems: [] }, artifacts: { entries: [] } } as never)
    expect(anchors['T-2'].s).toBe('home')
  })
  it('role pills render lowercase and `user` is a solid ink chip, everywhere', () => {
    expect(TEMPLATE_CSS).toMatch(/\.pill\[class\*="pill-role-"\], \.pill-user-ink \{ text-transform: none;/)
    expect(TEMPLATE_CSS).toMatch(/\.pill-user-ink \{ background: var\(--text-primary\); color: var\(--bg-surface-base\); \}/)
    expect(connected.html).toContain("'<span class=\"pill pill-user-ink\">user</span>'") // detail panel assignee
  })
  it('thinner arrows and the detail panel keeps its shipped width; × sits left of the title', () => {
    expect(TEMPLATE_CSS).toMatch(/\.dg-e \{[^}]*stroke-width: 1\.25;/)
    expect(TEMPLATE_CSS).toContain('width: min(820px, 92%)')
    expect(connected.html).toMatch(/<div class="detail-panel-header"><button type="button" class="detail-panel-close"[\s\S]*?<\/button><span class="detail-panel-title">/)
  })
  it('keeps the strict CSP (no inline-script relaxation) for the new home markup', () => {
    expect(connected.html).toMatch(/Content-Security-Policy" content="default-src 'none'; script-src 'sha256-/)
    expect(/script-src [^;]*'unsafe-inline'/.test(connected.html)).toBe(false)
  })
})

describe('home fix round 1 (T-881 grill) — what a DOM-free test can pin; widths are browser-only', () => {
  it('(1) the stage bar and the scope rows wrap inside the card instead of forcing a fixed width (measured in Chromium, not here)', () => {
    expect(TEMPLATE_CSS).toMatch(/\.sb \{[^}]*max-width: 100%/)
    expect(TEMPLATE_CSS).toMatch(/\.sb-seg \{[^}]*flex: 0 1 auto; min-width: 56px/)
    expect(TEMPLATE_CSS).toMatch(/\.sb-sq \{[^}]*flex-wrap: wrap/)
    expect(TEMPLATE_CSS).toMatch(/\.sb-total \{[^}]*flex: 0 0 auto/)
    expect(TEMPLATE_CSS).toMatch(/\.sc-grid \{[^}]*grid-template-columns: 280px minmax\(0, 1fr\)/)
    expect(TEMPLATE_CSS).toMatch(/\.sc-sq \{[^}]*flex-wrap: wrap/)
    expect(TEMPLATE_CSS).toMatch(/\.sc-waits \{ min-width: 0;/)
  })

  it('(3) opening a ticket clears the outline from every clickable [data-detail-kind] that is not a table row, on open and on close', () => {
    const { html } = page([tk({ id: 'T-1' })])
    const clears = html.match(/querySelectorAll\('\.detail-row\.is-open, \[data-detail-kind\]\.is-open'\)/g) || []
    expect(clears.length).toBe(2)
  })
})

describe('home scope: one line per lane, lane numbers only (T-1415, shape E)', () => {
  const scope = (tickets: ReturnType<typeof tk>[], lanes?: unknown[]) => /<div class="sc-e"><div class="cp-h">스코프[\s\S]*?<\/div><\/div>(?=<\/div>|<div class="cp-block">)/.exec(page(tickets, { lanes }).home)?.[0] ?? ''
  it('no lane record and no 합격선 row (T-1513): the computed 「기본 레인」 draws one line holding every ticket (decisions included), n/m of that line', () => {
    const tickets = [tk({ id: 'T-1', status: 'done' }), tk({ id: 'T-2' }), tk({ id: 'T-3', type: 'decision' })]
    const s = scope(tickets, [{ name: '기본 레인', besteffort: true, linked: true, done: 1, total: 3, tickets: ['T-1', 'T-2', 'T-3'] }])
    expect([...s.matchAll(/class="e-row"/g)]).toHaveLength(1)
    expect(s).toContain('기본 레인')
    expect(s).toContain('1/3')
    expect(s).toContain('data-detail-id="T-3"')
  })
  it('no lanes and no tickets draws no row — no 0/0 line (T-1513); a failed read with tickets draws one 기본 레인 row (T-1524)', () => {
    expect([...scope([]).matchAll(/class="e-row"/g)]).toHaveLength(0)
    const s = scope([tk({ id: 'T-1' })])
    expect([...s.matchAll(/class="e-row"/g)]).toHaveLength(1)
    expect(s).toContain('title="기본 레인"')
  })
  it('drops the item rows, the 「PRD 항목 밖 티켓」 row, the decision note and every explanatory line', () => {
    const s = scope([tk({ id: 'T-1', prd_item: 'v1.12#a' }), tk({ id: 'T-2', prd_item: 'nope' }), tk({ id: 'T-3', type: 'decision' })])
    for (const gone of ['PRD 항목 밖 티켓', '결정 ', '형식이 틀린', '형식 고치기', '레인 숫자 =', '항목별 숫자', 'sc-why', 'sc-sep', 'sc-grp']) expect(s).not.toContain(gone)
  })
})

describe('lane graph — bundle nodes, cross-lane waits, critical path (T-1571, T-1520 V1)', () => {
  // v1.17 shape: three lane records over bundles 2-6 (flat bundle list as compute_lanes returns it, T-1545), plus a 자투리.
  const b = (name: string, lane_no: number, lane_pos: number, current: boolean, tickets: string[], lane_record: string) => ({ name, lane_no, lane_pos, lane_record, current, besteffort: false, linked: true, done: 0, total: tickets.length, tickets })
  const lanes = [
    b('묶음 3', 1, 2, false, ['T-1534', 'T-1535'], 'T-1560'),
    b('묶음 2', 1, 1, true, ['T-1413', 'T-1414'], 'T-1560'),
    b('묶음 6', 2, 2, false, ['T-1538'], 'T-1561'),
    b('묶음 4', 2, 1, true, ['T-1507', 'T-1515', 'T-1518', 'T-1536'], 'T-1561'),
    b('묶음 5', 3, 1, true, ['T-1537'], 'T-1562'),
    { name: '자투리', besteffort: true, linked: true, done: 0, total: 1, tickets: ['T-1526'] },
  ]
  // `prdt schedule --json` shape (rows carry waits_on, the schedule's open deps; critical_path from python)
  const row = (id: string, waits_on: string[] = []) => ({ id, slug: `slug-${id}`, state: waits_on.length ? 'blocked' : 'ready', waits_on })
  const schedule = {
    critical_path: ['T-1413', 'T-1507', 'T-1515', 'T-1536'],
    cp_length: 4,
    rows: [row('T-1413'), row('T-1507', ['T-1413']), row('T-1515', ['T-1507']), row('T-1518'), row('T-1536', ['T-1515', 'T-1518']), row('T-1526', ['T-1518']), row('T-1414'), row('T-1534'), row('T-1535'), row('T-1538'), row('T-1537')],
  }
  const g = buildLaneGraph({ lanes, schedule: scheduleFacts(schedule) })
  it('bundle nodes sit per lane in lane_pos order, a 자투리 apart', () => {
    expect(g.hasLanes).toBe(true)
    expect(g.lanes.map((l) => [l.no, l.record, l.bundles.map((x) => x.name)])).toEqual([
      [1, 'T-1560', ['묶음 2', '묶음 3']], [2, 'T-1561', ['묶음 4', '묶음 6']], [3, 'T-1562', ['묶음 5']],
    ])
    expect(g.lanes[0].bundles[0].current).toBe(true)
    expect(g.lanes[0].bundles[1].current).toBe(false)
    expect(g.besteffort.map((x) => x.name)).toEqual(['자투리'])
  })
  it('cross-lane waits: T-1507 waits T-1413, T-1526 waits T-1518 — a dep inside the same lane is no wait', () => {
    expect(g.waits).toEqual([
      { ticket: 'T-1507', bundle: '묶음 4', dep: 'T-1413', depBundle: '묶음 2' },
      { ticket: 'T-1526', bundle: '자투리', dep: 'T-1518', depBundle: '묶음 4' },
    ])
  })
  it('critical path = the schedule\'s critical_path, each id placed in its bundle', () => {
    expect(g.criticalPath.map((n) => n.id)).toEqual(['T-1413', 'T-1507', 'T-1515', 'T-1536'])
    expect(g.criticalPath.map((n) => n.bundle)).toEqual(['묶음 2', '묶음 4', '묶음 4', '묶음 4'])
  })
  it('the path and waits are the schedule\'s: a changed schedule changes them, nothing is recomputed; no lane record → hasLanes false, one lane per bundle', () => {
    const g2 = buildLaneGraph({ lanes, schedule: scheduleFacts({ critical_path: ['T-1507'], cp_length: 1, rows: [row('T-1507'), row('T-1526', ['T-1518'])] }) })
    expect(g2.waits.map((w) => w.ticket)).toEqual(['T-1526'])
    expect(g2.criticalPath.map((n) => n.id)).toEqual(['T-1507'])
    const g3 = buildLaneGraph({ lanes: [{ name: 'A', done: 0, total: 1, tickets: ['T-1'] }, { name: 'B', done: 0, total: 1, tickets: ['T-2'] }], schedule: scheduleFacts({ critical_path: ['T-1', 'T-2'], rows: [row('T-1'), row('T-2', ['T-1'])] }) })
    expect(g3.hasLanes).toBe(false)
    expect(g3.lanes.map((l) => l.bundles[0].name)).toEqual(['A', 'B'])
    expect(g3.waits).toHaveLength(1)
    expect(buildLaneGraph({ lanes, schedule: scheduleFacts(null) }).criticalPath).toEqual([])
  })
  it('collect carries lane_no / lane_pos / lane_record / current, and nothing extra when absent', () => {
    expect(laneRecordFields({ lane_no: 2, lane_pos: 1, lane_record: 'T-1561', current: true })).toEqual({ lane_no: 2, lane_pos: 1, lane_record: 'T-1561', current: true })
    expect(laneRecordFields({ lane_no: 3, lane_pos: 1, lane_record: null, current: false })).toEqual({ lane_no: 3, lane_pos: 1, lane_record: null, current: false })
    expect(laneRecordFields({ name: 'x' })).toEqual({})
  })
})

describe('home dependency block — lane rows, bundle nodes, waits, critical path (T-1572, T-1520 V2, option A)', () => {
  const b = (name: string, lane_no: number, lane_pos: number, tickets: string[]) => ({ name, lane_no, lane_pos, lane_record: 'T-1560', current: true, besteffort: false, linked: true, done: 0, total: tickets.length, tickets, gate_ticket: tickets[tickets.length - 1] })
  const lanes = [
    b('묶음 3', 1, 2, ['T-1534']),
    b('묶음 2', 1, 1, ['T-1413']),
    b('묶음 6', 2, 2, ['T-1538']),
    b('묶음 4', 2, 1, ['T-1507', 'T-1515', 'T-1518', 'T-1536']),
    b('묶음 5', 3, 1, ['T-1537']),
    { name: '자투리', besteffort: true, linked: true, done: 0, total: 1, tickets: ['T-1526'] },
  ]
  const row = (id: string, waits_on: string[] = []) => ({ id, waits_on })
  const schedule = scheduleFacts({
    critical_path: ['T-1413', 'T-1507', 'T-1515', 'T-1536'],
    cp_length: 4,
    rows: [row('T-1413'), row('T-1507', ['T-1413']), row('T-1515', ['T-1507']), row('T-1518'), row('T-1536', ['T-1515', 'T-1518']), row('T-1526', ['T-1518']), row('T-1534'), row('T-1538'), row('T-1537')],
  })
  const open = ['T-1413', 'T-1507', 'T-1515', 'T-1518', 'T-1536', 'T-1526', 'T-1534', 'T-1538', 'T-1537'].map((id) => tk({ id }))
  const block = (h: string) => /<div class="cp-block"><div class="cp-h">dependency[\s\S]*?<\/ul><\/div>|<div class="cp-block"><div class="cp-h">dependency[\s\S]*?<\/p><\/div>/.exec(h)?.[0] ?? ''
  const { home } = page(open, { stage: 'define', lanes, schedule })
  const dep = block(home)
  const form = (d: string, f: 'w' | 's') => new RegExp(`<svg class="dg-svg dg-${f}"[\\s\\S]*?<\\/svg>`).exec(d)?.[0] ?? ''
  const wide = form(dep, 'w')

  it('draws one row per lane (레인 1 · 2 · 3 and 자투리) with a bundle node each, the heading naming lane and bundle counts', () => {
    expect(dep).toContain('레인 3 · 묶음 5 · 순서와 기다림')
    for (const l of ['레인 1', '레인 2', '레인 3', '자투리']) expect(dep).toContain(`>${l}</text>`)
    for (const n of ['묶음 2', '묶음 3', '묶음 4', '묶음 5', '묶음 6']) expect(dep).toContain(`>${n}</text>`)
    expect([...wide.matchAll(/class="dg-n[ "]/g)]).toHaveLength(6)
  })
  it('solid → inside a lane, a dashed wait and an accent critical wait between lanes', () => {
    for (const f of [wide, form(dep, 's')]) {
      expect([...f.matchAll(/class="dg-e" /g)]).toHaveLength(2) // 묶음 2 → 3, 묶음 4 → 6
      expect([...f.matchAll(/class="dg-e dg-e-w"/g)]).toHaveLength(1) // T-1526 waits T-1518
      expect([...f.matchAll(/class="dg-e dg-e-cp"/g)]).toHaveLength(1) // T-1507 waits T-1413, both on the critical path
    }
  })
  it('QA r1: both forms are drawn; the wide one only shows when the card holds it at full size (container rule per column count)', () => {
    expect(dep).toContain('<div class="dg-wrap dg-c2">')
    expect(form(dep, 's')).toContain('data-form="s"')
    expect(TEMPLATE_CSS).toMatch(/\.dg-w \{ display: none; \}/)
    expect(TEMPLATE_CSS).toContain('@container dg (min-width: 628px) { .dg-c2 > .dg-w { display: block; } .dg-c2 > .dg-s { display: none; } }')
    expect(TEMPLATE_CSS).toMatch(/\.dg-t \{[^}]*font-size: 11px;/)
  })
  it('QA r1: each bundle node carries 「합격선 T-xxxx」 from python\'s gate_ticket and opens that ticket; 자투리 carries its note', () => {
    expect(wide).toMatch(/<g class="dg-n dg-n-cp dg-btn" transform="translate\(96,83\)" data-detail-kind="ticket" data-detail-id="T-1536" role="button" tabindex="0" aria-label="T-1536 상세 열기"><title>묶음 4<\/title>/)
    expect(wide).toContain('<text class="dg-g" x="12" y="38"><tspan>합격선</tspan> <tspan class="dg-gid">T-1536</tspan></text>')
    expect(wide).toMatch(/<title>자투리<\/title>[^]*?<text class="dg-t" x="12" y="35">합격선을 막지 않는 티켓<\/text>/)
    expect(laneFacts({ name: '묶음 4', gate_ticket: 'T-1536', lane_no: 2 })).toMatchObject({ gate_ticket: 'T-1536', lane_no: 2 })
    expect(laneFacts({ name: '자투리', gate_ticket: null, besteffort: true })).not.toHaveProperty('gate_ticket')
  })
  it('QA r1: a critical-path step inside one lane (묶음 4 → 묶음 6) accents that order edge in both forms', () => {
    const sched = scheduleFacts({ critical_path: ['T-1413', 'T-1507', 'T-1538'], rows: [row('T-1413'), row('T-1507', ['T-1413']), row('T-1538', ['T-1507'])] })
    const d = block(page(open, { stage: 'define', lanes, schedule: sched }).home)
    expect(form(d, 'w')).toContain('<path class="dg-e dg-e-cp" d="M340 112 H378" marker-end="url(#home-dg-wahc)"></path>')
    expect(form(d, 's')).toMatch(/<path class="dg-e dg-e-cp" d="M\d+ \d+ V\d+" marker-end="url\(#home-dg-sahc\)">/)
  })
  it('QA r1: ticket ids and 「외 N건」 never break inside the wait sentences', () => {
    expect(TEMPLATE_CSS).toContain('.dg-waits .dg-tid, .dg-waits .dg-more { white-space: nowrap; }')
    expect(TEMPLATE_CSS).not.toMatch(/\.dg-waits li \{[^}]*overflow-wrap: anywhere/)
  })
  it('the bundles holding the schedule\'s critical path are accented, no others', () => {
    const cp = [...wide.matchAll(/<g class="dg-n dg-n-cp[ "][^>]*><title>([^<]*)<\/title>/g)].map((m) => m[1])
    expect(cp.sort()).toEqual(['묶음 2', '묶음 4'])
  })
  it('lists both waits as sentences and the critical path as ticket buttons, in the schedule\'s order', () => {
    expect(dep).toMatch(/묶음 4 의 <span[^>]*data-detail-id="T-1507"[^>]*>T-1507<\/span> 은 묶음 2 의 <span[^>]*data-detail-id="T-1413"[^>]*>T-1413<\/span> 을 기다려요\./)
    expect(dep).toMatch(/자투리의 <span[^>]*data-detail-id="T-1526"[^>]*>T-1526<\/span> 은 묶음 4 의 <span[^>]*data-detail-id="T-1518"[^>]*>T-1518<\/span> 을 기다려요\./)
    const cpl = /class="dg-cpl">([\s\S]*?)<\/li>/.exec(dep)![1]
    expect([...cpl.matchAll(/data-detail-id="(T-\d+)"/g)].map((m) => m[1])).toEqual(['T-1413', 'T-1507', 'T-1515', 'T-1536'])
  })
  it('the legend names the three line kinds; no 메인 패스 notice, chip or legend, no ticket-node markup', () => {
    for (const t of ['크리티컬 패스', '한 레인 안의 묶음 순서', '다른 레인의 티켓을 기다림']) expect(dep).toContain(t)
    expect(home).not.toContain('메인 패스')
    expect(home).not.toContain('dg-chip')
    expect(home).not.toContain('dg-role')
  })
  it('reads the schedule, never recomputes: no critical path and no waits in the schedule → none drawn', () => {
    const d = block(page(open, { stage: 'define', lanes, schedule: scheduleFacts({ critical_path: [], rows: [] }) }).home)
    expect(d).not.toContain('dg-e-w')
    expect(d).not.toContain('dg-e-cp')
    expect(d).not.toContain('dg-n-cp')
    expect(d).not.toContain('dg-waits')
  })
  it('many waits between the same two bundles are one edge and one sentence; a long bundle name is split into number and title', () => {
    const long = [b('묶음 2 첫 응답 줄이기', 1, 1, ['T-1', 'T-2', 'T-3']), b('묶음 4 Define 의 묶음', 2, 1, ['T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9'])]
    const sched = scheduleFacts({ critical_path: [], rows: ['T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9'].map((id, i) => row(id, [['T-1', 'T-2', 'T-3'][i % 3]])) })
    const d = block(page(['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9'].map((id) => tk({ id })), { lanes: long, schedule: sched }).home)
    expect([...form(d, 'w').matchAll(/class="dg-e dg-e-w"/g)]).toHaveLength(1)
    expect([...d.matchAll(/<li>/g)]).toHaveLength(1)
    expect(d).toContain('<span class="dg-more">외 2건</span>')
    expect(d).toContain('묶음 4 의 ')
    expect(d).toContain('>묶음 2</text><text class="dg-c"')
    expect(d).toContain('>첫 응답 줄이기</text>')
  })
  it('a version without lane records draws one row per bundle, no lane labels', () => {
    const d = block(page([tk({ id: 'T-1' }), tk({ id: 'T-2' })], { lanes: [{ name: 'A', done: 0, total: 1, tickets: ['T-1'] }, { name: 'B', done: 0, total: 1, tickets: ['T-2'] }], schedule: scheduleFacts({ critical_path: [], rows: [row('T-1'), row('T-2')] }) }).home)
    expect(d).toContain('묶음 2 · 순서와 기다림')
    expect([...form(d, 'w').matchAll(/class="dg-n[ "]/g)]).toHaveLength(2)
    expect(d).not.toContain('class="dg-lane"')
  })
  it('no open ticket keeps 「열린 티켓이 없어요.」; the CSS draws the wait dashed and the critical path in the accent', () => {
    expect(block(page([tk({ id: 'T-1', status: 'done' })], { lanes, schedule }).home)).toContain('열린 티켓이 없어요.')
    expect(TEMPLATE_CSS).toMatch(/\.dg-e-w \{[^}]*stroke-dasharray/)
    expect(TEMPLATE_CSS).toMatch(/\.dg-e-cp \{[^}]*var\(--accent\)/)
    expect(TEMPLATE_CSS).toMatch(/\.dg-n-cp \.dg-box \{[^}]*var\(--accent\)/)
  })
})
