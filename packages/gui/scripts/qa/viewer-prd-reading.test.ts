// T-884 (T-860 / T-874): the open PRD's reading screen — outline hierarchy, folds with the approved
// initial open set, the 「결정할 것」 box, What cards with 「N줄」, and the h3/h4 heading split.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PRD_READING_SCRIPT } from '@productune/viewer/lib/prd-reading.mjs'
import { renderPage } from '@productune/viewer/lib/render.mjs'
import { plainInline, parsePrdTree, parseQuestions, openDecisionTickets, renderPrdReading, PRD_READING_CSS } from '@productune/viewer/lib/prd-reading.mjs'
import { PRD_READING } from '@productune/viewer/lib/labels.mjs'
import { fileURLToPath } from 'node:url'
const PRD_READING_SRC = join(dirname(fileURLToPath(import.meta.url)), '../../../viewer/lib/prd-reading.mjs')

const PRD = `# PRD: demo

preface line

## Why — 비전

one

## v1.12 — round

round intro

### 이 버전 직전

as-is

### 합격선

- a
- b

### What — 스코프 두 항목

| 항목 key | 티켓 | 무엇이 바뀌나 |
|:--|:--|:--|
| \`alpha\` | T-1 · T-2 | alpha one-liner |
| \`beta\` | T-3 | beta one-liner |

#### alpha — Alpha title

alpha body

\`\`\`
## not a heading
\`\`\`

#### beta — Beta \`code\` title

beta body

### Non-goals

none

### Open Questions

**사용자가 답할 것**

1. first question with \`code\`
2. second question

**설계가 답하고, 화면 승인 때 볼 것**

3. third
4. fourth

**답이 난 것**: done.
`

const deps = {
  md: (t: string) => `<p>${t.trim().replace(/\n+/g, ' ')}</p>`,
  inline: (t: string) => t,
  esc: (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
  sameVersion: (a: string, b: string) => a.replace(/^v/, '').split('.').slice(0, 2).join('.') === b.replace(/^v/, '').split('.').slice(0, 2).join('.'),
  ticketPill: (a: string) => `<span class="pill">${a}</span>`,
}
const render = (over: Record<string, unknown> = {}) =>
  renderPrdReading({ body: PRD, currentVersion: 'v1.12', decisionTickets: [], idPrefix: 'prd', deps, ...over }) as string

describe('parsePrdTree', () => {
  it('builds ## / ### / #### levels, ignores headings in code fences, counts non-blank lines incl. descendant headings', () => {
    const t = parsePrdTree(PRD)
    expect(t.title.title).toBe('PRD: demo')
    expect(t.sections.map((s: any) => s.title)).toEqual(['Why — 비전', 'v1.12 — round'])
    const round = t.sections[1]
    expect(round.children.map((c: any) => [c.level, c.title])).toEqual([
      [3, '이 버전 직전'],
      [3, '합격선'],
      [3, 'What — 스코프 두 항목'],
      [3, 'Non-goals'],
      [3, 'Open Questions'],
    ])
    const what = round.children[2]
    expect(what.children.map((c: any) => [c.level, c.title])).toEqual([
      [4, 'alpha — Alpha title'],
      [4, 'beta — Beta `code` title'],
    ])
    expect(what.children[0].ownText).toContain('## not a heading')
    // table 4 rows + 0 text, plus two #### headings, plus their bodies (alpha: 4 incl. fence lines, beta: 1)
    expect(what.lines).toBe(4 + (1 + 4) + (1 + 1))
  })
  it('reads both As-Is/To-Be heading forms — the open section\'s English pair and a closed section\'s Korean pair', () => {
    const body = '## v1.13 — open\n\n### As-Is\n\n- a\n\n### To-Be\n\n- b\n\n'
      + '## v1.12 — closed\n\n### 이 버전 직전 (as-is)\n\nold a\n\n### 이 버전 직후 (to-be)\n\nold b\n'
    const t = parsePrdTree(body)
    expect(t.sections.map((s: any) => s.children.map((c: any) => [c.level, c.title]))).toEqual([
      [[3, 'As-Is'], [3, 'To-Be']],
      [[3, '이 버전 직전 (as-is)'], [3, '이 버전 직후 (to-be)']],
    ])
    const html = renderPrdReading({ body, currentVersion: 'v1.13', decisionTickets: [], idPrefix: 'prd', deps }) as string
    for (const s of ['As-Is', 'To-Be', '이 버전 직전 (as-is)', '이 버전 직후 (to-be)']) expect(html).toContain(s)
  })
  it('a level jump hangs the node under the nearest shallower heading', () => {
    const t = parsePrdTree('## v1\n\n#### k — x\n\nbody\n')
    expect(t.sections[0].children[0].level).toBe(4)
  })
})

describe('parseQuestions', () => {
  it('groups by the bold line and numbers like markdown', () => {
    const q = parseQuestions(PRD.slice(PRD.indexOf('**사용자가')))
    expect(q.main.map((x: any) => [x.n, x.text])).toEqual([[1, 'first question with code'], [2, 'second question']])
    expect(q.review.map((x: any) => x.n)).toEqual([3, 4])
  })
})

describe('openDecisionTickets', () => {
  const t = (id: string, type: string, status: string) => ({ frontmatter: { id, slug: `s-${id}`, type, status, assignee: 'user' } })
  it('takes type decision + status open from every bucket, in id order', () => {
    const out = openDecisionTickets({
      included: [t('T-20', 'decision', 'open'), t('T-5', 'impl', 'open'), t('T-7', 'decision', 'done')],
      omitted: [{ tickets: [t('T-3', 'decision', 'open')] }],
    })
    expect(out.map((x: any) => x.id)).toEqual(['T-3', 'T-20'])
  })
})

describe('renderPrdReading', () => {
  it('opens exactly the approved set: open version, 합격선, What, Open Questions', () => {
    const html = render()
    const open = [...html.matchAll(/<details class="pr-sec ([^"]*)" id="([^"]+)" data-fold="[^"]*" data-open0="1" open>/g)].length
    expect(open).toBe(4)
    expect(html).toMatch(/data-open0="0"><summary><span class="pr-mark mono">##<\/span><span class="pr-t">Why/)
    expect(html).toMatch(/pr-card" id="prd-s\d+" data-fold="[^"]*" data-open0="0"><summary>/)
  })
  it('outline carries ##, ###, #### marks with hierarchy classes, What badge and card keys', () => {
    const html = render()
    for (const c of ['ol-l2', 'ol-l3', 'ol-l4']) expect(html).toContain(`class="ol ${c}`)
    expect(html).toMatch(/ol-l3 ol-what[^>]*>.*?ol-badge mono">2</)
    expect(html).toContain('<span class="ol-key mono">alpha</span><span class="ol-tk mono">T-1 +1</span>')
  })
  it('What cards show key, title, tickets, one-liner and 「N줄」', () => {
    const html = render()
    expect(html).toContain('<span class="pr-key mono">alpha</span>')
    expect(html).toContain('<span class="pr-tk mono"><span class="pr-id">T-1</span> · <span class="pr-id">T-2</span></span>')
    expect(html).toContain('<span class="pr-one">alpha one-liner</span>')
    expect(html).toContain(`<span class="pr-meta mono">${PRD_READING.lineCount(4)}</span>`)
    expect(html).toContain(PRD_READING.cardsHeading(2))
  })
  it('decide box: 남은 질문 first, review questions folded, empty tickets line; count = questions + tickets', () => {
    const html = render()
    expect(html).toContain(`${PRD_READING.decideHeading} <span class="ol-badge mono">2</span>`)
    expect(html).toContain(PRD_READING.noTickets)
    expect(html).toContain(PRD_READING.reviewQuestions(2))
    expect(html).toContain('data-oq="prd-oq-1"')
    const withTicket = render({ decisionTickets: [{ id: 'T-9', name: 'pick-one', assignee: 'user' }] })
    expect(withTicket).toContain('data-detail-kind="ticket" data-detail-id="T-9"')
    expect(withTicket).toContain(`${PRD_READING.decideHeading} <span class="ol-badge mono">3</span>`)
  })
  // T-1612 (user: "prd에 결정할것없으면 빼줘"): count 0 → no box and no outline row.
  it('nothing to decide → no 「결정할 것」 box and no outline row', () => {
    const html = render({ body: '## v1.12 — r\n\n### Open Questions\n\n**답이 난 것**: all.\n' })
    expect(html).not.toContain('class="pr-decide"')
    expect(html).not.toContain('ol-decide')
    expect(html).not.toContain(PRD_READING.noDecide)
  })
  it('two copies of the same PRD never share an id', () => {
    const ids = (h: string) => [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
    const a = ids(render({ idPrefix: 'prd' }))
    const b = ids(render({ idPrefix: 'home-prd' }))
    expect(new Set(a).size).toBe(a.length)
    expect(a.filter((x) => b.includes(x))).toEqual([])
  })
  it('CSS is token-only', () => {
    expect(PRD_READING_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/)
  })
})

describe('generated page', () => {
  const data = {
    poState: { stage: 'build', version: 'v1.12', current_task: null },
    currentVersion: 'v1.12',
    prd: { current: { body: PRD }, closed: [{ name: 'v1.11.md', rel: 'docs/prd/versions/v1.11.md', body: '## v1.11\n\n### Sub\n\n#### Deep\n\nx' }], openItems: [] },
    tickets: {
      included: [{ bucket: 'v1.12', rel: 'docs/tickets/v1.12/T-9.md', frontmatter: { id: 'T-9', slug: 'pick-one', type: 'decision', status: 'open', assignee: 'user' }, body: 'b' }],
      omitted: [],
    },
    wiki: [],
    features: [],
    featureTaxonomy: { areas: [], kinds: [], entries: [] },
    artifacts: { entries: [] },
  }
  it('renders the reading screen in the PRD pane and keeps the script hash-pinned; closed versions stay plain', () => {
    const html = renderPage({ data: data as any, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: 'x' }) as string
    expect(html).toContain('class="pr-wrap"')
    // T-1007: outline sits to the right of the body (DOM after the body, grid column 2)
    expect(html.indexOf('class="pr-doc"')).toBeLessThan(html.indexOf('<nav class="pr-outline"'))
    expect(html).toContain('grid-template-columns: minmax(0, 1fr) 264px')
    expect(html).toContain('<li id="prd-oq-3">') // numbered like the markdown list (starts at 3)
    expect(html).toContain('<ol start="3">')
    expect(html).toContain('data-detail-kind="ticket" data-detail-id="T-9"')
    expect(html).toContain('function prdClick')
    expect(html).toContain('prdRestoreFolds(RESTORE.folds)')
    expect(html).toContain('<h4 class="pill pill-heading-4">Deep</h4>')
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1]
    expect(csp).toContain("default-src 'none'")
    expect(/script-src[^;]*/.exec(csp)![0]).not.toContain('unsafe-inline')
  })
})

describe('plainInline', () => {
  it('keeps _ and * inside code spans, strips emphasis markers outside', () => {
    expect(plainInline('`version_outcome` and **bold** *it* `a*b`')).toBe('version_outcome and bold it a*b')
    expect(plainInline('[`snake_case`](x.md) tail')).toBe('snake_case tail')
  })
  it('outline entries and 「남은 질문」 lines carry the code text intact', () => {
    const body = '## v1.12 — r\n\n### Open Questions\n\n**사용자가 답할 것**\n\n1. pick `version_outcome` now\n\n#### `my_key` — T\n'
    expect(parseQuestions(body.slice(body.indexOf('**사용자가'))).main[0].text).toBe('pick version_outcome now')
    expect(render({ body })).toContain('version_outcome')
    expect(render({ body })).not.toContain('versionoutcome')
  })
})

describe('plainInline — unbackticked underscores (T-884 fix2)', () => {
  it('keeps intraword _ and still strips real emphasis', () => {
    expect(plainInline('Success metrics → version_outcome')).toBe('Success metrics → version_outcome')
    expect(plainInline('feature_name_with_underscores')).toBe('feature_name_with_underscores')
    expect(plainInline('*a* _a_ **b** __c__ x _d e_ y')).toBe('a a b c x d e y')
  })
  it('real heading reads the same in the outline; card with _ key finds its ticket pill', () => {
    const body = '## v1.12 — r\n\n### Success metrics → version_outcome\n\nx\n\n### What — items\n\n| 항목 key | 티켓 | 무엇 |\n|:--|:--|:--|\n| feature_name_with_underscores | T-808 | one |\n\n#### feature_name_with_underscores — Title\n'
    const html = render({ body })
    expect(html).toContain('Success metrics → version_outcome')
    expect(html).not.toContain('versionoutcome')
    expect(html).toMatch(/pr-key mono">feature_name_with_underscores<\/span>/)
    expect(html).toMatch(/pr-tk[^>]*><span class="pr-id">T-808/)
  })
  it('.pr-key is shrinkable and clipped inside the card (layout rule)', () => {
    expect(PRD_READING_CSS).toMatch(/\.pr-key \{[^}]*flex: 0 1 auto;[^}]*max-width: 100%;[^}]*text-overflow: ellipsis;/)
  })
})

describe('fold identity', () => {
  const foldKeys = (html: string) => [...html.matchAll(/<details [^>]*id="([^"]+)" data-fold="([^"]*)"/g)].map((m) => [m[1], m[2]])
  it('keys by heading path, not by sequence; repeats get ~n', () => {
    const base = foldKeys(render())
    const shifted = foldKeys(render({ body: PRD.replace('## Why', '## Inserted\n\nx\n\n## Why') }))
    const keyOf = (rows: string[][], k: string) => rows.find((r) => r[1] === k)
    expect(keyOf(base, '/v1.12 — round/What — 스코프 두 항목')).toBeTruthy()
    for (const [, k] of base) expect(keyOf(shifted, k)).toBeTruthy()
    expect(keyOf(base, '/Why — 비전')![0]).not.toBe(keyOf(shifted, '/Why — 비전')![0])
    const dup = foldKeys(render({ body: '## v1.12\n\n### A\n\n### A\n' })).map((r) => r[1])
    expect(dup).toEqual(['/v1.12', '/v1.12/A', '/v1.12/A~2'])
  })
})

describe('What-card title width (layout rule; measured in headless chromium by QA/dev, not launchable under the vitest isolation tripwire)', () => {
  it('.pr-t in a card summary is a wrapping flex item with a floor, so chips never crush it', () => {
    expect(PRD_READING_CSS).toMatch(/\.pr-card > summary \.pr-t \{[^}]*flex: 1 1 14em;[^}]*min-width: 10em;/)
    expect(PRD_READING_CSS).toMatch(/\.pr-card > summary \{[^}]*flex-wrap: wrap;/)
  })
  it('.pr-tk may shrink and wrap inside the card (many tickets), every id stays visible', () => {
    const rule = PRD_READING_CSS.match(/\.pr-tk \{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/flex: 0 1 auto;/)
    expect(rule).toMatch(/min-width: 0;/)
    expect(rule).toMatch(/max-width: 100%;/)
    expect(rule).toMatch(/white-space: normal;/)
    expect(rule).not.toMatch(/overflow-wrap: anywhere;/)
    expect(rule).not.toMatch(/flex: 0 0 auto/)
  })
  it('a ticket id never splits (T-888): ids are nowrap, the pill breaks only between them', () => {
    expect(PRD_READING_CSS).toMatch(/\.pr-tk \.pr-id \{[^}]*white-space: nowrap;/)
  })
  it('card titles wrap Korean by word (T-888)', () => {
    expect(PRD_READING_CSS).toMatch(/\.pr-t \{[^}]*word-break: keep-all;/)
  })
})

describe('fold state script', () => {
  it('saves and restores by data-fold key; unknown keys keep the section default', () => {
    expect(PRD_READING_SCRIPT).toContain("getAttribute('data-fold')")
    expect(PRD_READING_SCRIPT).toContain('hasOwnProperty.call(state, k)')
    // run the restore against a minimal DOM stand-in
    const mk = (fold: string, open: boolean) => ({ id: `prd-s-${fold}`, open, getAttribute: (a: string) => (a === 'data-fold' ? fold : null) })
    const secs = [mk('/A', true), mk('/B', false), mk('/NEW', true)]
    const wrap = { querySelectorAll: (sel: string) => (sel === 'details.pr-sec' ? secs : []) }
    const doc = { querySelectorAll: (sel: string) => (sel === '.pr-wrap' ? [wrap] : secs) }
    const fn = new Function('document', `${PRD_READING_SCRIPT}; function findByAttr(){return null}; return { prdRestoreFolds: prdRestoreFolds, prdFoldState: prdFoldState };`)
    // prdSyncDots needs links; give it none
    const api = fn(Object.assign(doc, {}))
    const saved = { '/A': false, '/B': true }
    api.prdRestoreFolds(saved)
    expect(secs.map((x) => x.open)).toEqual([false, true, true])
    expect(api.prdFoldState()).toEqual({ '/A': false, '/B': true, '/NEW': true })
  })
})

describe('T-928 PRD screen scanability', () => {
  const OPEN = (extra: string) => `# PRD: demo\n\n**Slug**: demo  **Created**: 2026-01-01\n\n> file layout note\n\n## v1.13 — open\n\n${extra}`
  const run = (body: string) => renderPrdReading({ body, currentVersion: 'v1.13', decisionTickets: [], idPrefix: 'prd', deps }) as string

  it('folds the head meta paragraph behind one summary line, closed by default', () => {
    const html = run(OPEN('### 합격선\n\n- a\n'))
    expect(html).toMatch(/<details class="pr-pre"><summary>이 문서에 대해: 만든 날 · 상태 · 파일 구성<\/summary>/)
    expect(html).not.toMatch(/<details class="pr-pre"[^>]* open/)
    expect(html).toContain('Slug')
  })

  it('shows As-Is + To-Be as one fold labelled `As-Is → To-Be`, a paired table with English column heads, open at first', () => {
    const html = run(OPEN('### As-Is\n\n- 지금 하나\n- 지금 둘\n\n### To-Be\n\n- 뒤 하나\n- 뒤 둘\n\n### 합격선\n\n- a\n'))
    expect(html).toContain('As-Is → To-Be')
    expect(html).toContain('2쌍')
    expect(html).toContain('<th>As-Is</th><th></th><th>To-Be</th>')
    expect(html).toContain('<td>지금 하나</td><td class="pr-arr">→</td><td>뒤 하나</td>')
    expect(html).not.toMatch(/<span class="pr-t">As-Is<\/span>/)
    expect(html).toMatch(/<details class="pr-sec pr-l3" id="prd-s2" data-fold="[^"]*As-Is → To-Be" data-open0="1" open>/)
  })

  it('leaves As-Is / To-Be as plain folds when the item counts differ or the body is prose', () => {
    const uneven = run(OPEN('### As-Is\n\n- a\n- b\n\n### To-Be\n\n- c\n'))
    expect(uneven).not.toContain('pr-pair')
    expect(uneven).toMatch(/<span class="pr-t">As-Is<\/span>/)
    const prose = run(OPEN('### As-Is\n\n한 문단 산문이다.\n\n### To-Be\n\n또 산문이다.\n'))
    expect(prose).not.toContain('pr-pair')
  })

  it('tags markdown tables with their column count inside a scroll box, and ships the row-scan table CSS', () => {
    const html = run(OPEN('### 합격선\n\n| 항목 | 문언 |\n|:--|:--|\n| a | b |\n'))
    // the test md stub flattens tables; the tagger itself is exercised through a md that emits one
    const md = (t: string) => '<table><thead><tr><th>항목</th><th>문언</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>' + t.length
    const tagged = renderPrdReading({ body: OPEN('### 합격선\n\nx\n'), currentVersion: 'v1.13', decisionTickets: [], idPrefix: 'prd', deps: { ...deps, md } }) as string
    expect(tagged).toContain('<div class="pr-tw"><table class="pr-tbl pr-cols-2">')
    expect(html).toBeTruthy()
    expect(PRD_READING_CSS).toContain('table.pr-tbl')
    expect(PRD_READING_CSS).toContain('border-bottom: 1px solid var(--border-section)')
  })
})

describe('T-1282 wide tables scroll instead of crushing cells', () => {
  it('every column count from 3 up carries a min-width of >= 80px a column, so .pr-tw scrolls', () => {
    const rule = (c: number) => {
      const m = [...PRD_READING_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((x) => x[1].split(',').some((q) => q.trim().endsWith(`table.pr-cols-${c}`)))
      return Number(/min-width:\s*(\d+)px/.exec(m?.[2] ?? '')?.[1])
    }
    for (let c = 3; c <= 9; c++) expect(rule(c)).toBeGreaterThanOrEqual(c * 80)
    expect(rule(5)).toBeGreaterThanOrEqual(540)
    expect(PRD_READING_CSS).toContain('.pr-tw { overflow-x: auto;')
  })
})

describe('T-1048 As-Is → To-Be meaning groups', () => {
  const OPEN = (extra: string) => `# PRD: demo\n\n## v1.13 — open\n\n${extra}`
  const run = (body: string) => renderPrdReading({ body, currentVersion: 'v1.13', decisionTickets: [], idPrefix: 'prd', deps }) as string
  const GROUPED =
    '### As-Is\n\n#### 기기 위키 · 지식을 한곳에서\n\n지금 요약\n\n- a1\n- a2\n\n#### 줄 · 릴리스 줄\n\n- a3\n- a4\n\n#### 화면 · 화면 세트\n\n- a5\n\n' +
    '### To-Be\n\n#### 기기 위키 · 지식을 한곳에서\n\n뒤 요약\n\n- b1\n- b2\n\n#### 줄 · 릴리스 줄\n\n- (v1.14 로 옮김, T-1021) b3\n- (v1.14 로 옮김, T-1021) b4\n\n#### 화면 · 화면 세트\n\n- b5\n'

  it('renders one folded group per #### heading with its summary line, moved pairs last and muted', () => {
    const html = run(OPEN(GROUPED))
    const groups = html.match(/<details class="pr-sec pr-grp[^"]*"[^>]*>/g) ?? []
    expect(groups).toHaveLength(3)
    for (const g of groups) expect(g).toContain('data-open0="0"')
    expect(groups.join('')).not.toMatch(/ open>/)
    expect(html).toContain('묶음 3 · 5쌍')
    expect(html).toContain('<div class="pr-gt">기기 위키</div>')
    expect(html).toContain('<div class="pr-gl">지식을 한곳에서</div>')
    expect(html).toContain('<div class="pr-gsum"><span class="a">지금 요약</span><span class="ar">→</span><span class="b">뒤 요약</span></div>')
    // order: 기기 위키, 화면, then the moved group last
    const order = [...html.matchAll(/<div class="pr-gt">([^<]*)/g)].map((m) => m[1])
    expect(order).toEqual(['기기 위키', '화면', '줄'])
    expect(html).toContain('<details class="pr-sec pr-grp is-moved"')
    expect(html).toContain('<span class="pr-gtag">v1.14 로 옮김 · T-1021</span>')
    expect(html).toContain('<div class="pr-pr is-moved"><span class="a">a3</span><span class="ar">→</span><span class="b">(v1.14 로 옮김, T-1021) b3</span></div>')
    expect(html).not.toContain('pr-tbl pr-pair')
  })

  it('falls back to the pair table when the #### headings differ, are reordered, or counts differ', () => {
    const swap = GROUPED.replace('#### 화면 · 화면 세트\n\n- b5', '#### 다른 · 제목\n\n- b5')
    expect(run(OPEN(swap))).not.toContain('pr-grp')
    const reorder = '### As-Is\n\n#### x\n\n- a\n\n#### y\n\n- b\n\n### To-Be\n\n#### y\n\n- b\n\n#### x\n\n- a\n'
    expect(run(OPEN(reorder))).not.toContain('pr-grp')
    const uneven = '### As-Is\n\n#### x\n\n- a\n- b\n\n### To-Be\n\n#### x\n\n- c\n'
    expect(run(OPEN(uneven))).not.toContain('pr-grp')
  })

  it('leaves an ungrouped PRD as the T-928 pair table', () => {
    const html = run(OPEN('### As-Is\n\n- 지금 하나\n\n### To-Be\n\n- 뒤 하나\n'))
    expect(html).toContain('pr-tbl pr-pair')
    expect(html).not.toContain('pr-grp')
  })

  it('the real v1.13 PRD (no #### groups yet) still renders as the pair table', () => {
    let dir = process.cwd()
    let prd = ''
    for (let i = 0; i < 8 && !prd; i++, dir = dirname(dir)) {
      const f = join(dir, 'docs/prd/PRD.md')
      if (existsSync(f)) prd = readFileSync(f, 'utf8')
    }
    if (!prd || !/^### As-Is/m.test(prd)) return // meta repo not reachable from this checkout
    const start = prd.search(/^## v1\.13 /m)
    if (start < 0) return
    const rest = prd.slice(start)
    const end = rest.slice(3).search(/^## /m)
    const sec = end < 0 ? rest : rest.slice(0, end + 3)
    const html = run(sec)
    if (/^#### .* · /m.test(sec.slice(sec.indexOf('### As-Is'), sec.indexOf('### To-Be')))) return // PRD already carries groups
    expect(html).toContain('pr-tbl pr-pair')
    expect(html).toContain('As-Is → To-Be')
  })
})

// T-1282: the stack switch follows the reading area (.main-inner container), not the viewport. Vitest
// cannot launch a browser, so the doc-column widths below are a model of the shell's own CSS numbers; the
// measured render (360/390/699/701/768/900/1024/1280) was a headless Chrome run, table in the T-1282 return.
describe('PRD reading screen stacks by reading-area width (T-1282)', () => {
  const css = PRD_READING_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const m = /@container prdmain \(max-width: (\d+)px\) \{([\s\S]*)\}\s*$/.exec(css)
  const stack = m?.[2] ?? ''
  const threshold = Number(m?.[1])
  const decl = (sel: string) => [...stack.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((x) => x[1].trim() === sel)?.[2] ?? ''
  const OUTLINE = 264, GAP = 32 // the desktop rule below pins both

  it('the reading area is the size container', () => {
    expect(css).toContain('.store-section[data-store="prd"] .main-inner { container: prdmain / inline-size; }')
    expect(css).not.toMatch(/@media \(max-width: 700px\)/)
  })

  it('stacks to one full-width column with the outline above the doc', () => {
    expect(decl('.pr-wrap')).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(decl('.pr-outline')).toContain('order: -1')
    expect(decl('.pr-outline')).toContain('position: static')
    expect(decl('.pr-doc')).toContain('max-width: none')
  })

  it('keeps the outline a short scroll box so the doc starts near the top', () => {
    expect(Number(/max-height:\s*(\d+)px/.exec(decl('.pr-outline'))?.[1])).toBeLessThanOrEqual(200)
  })

  it('desktop two-column rule is unchanged', () => {
    expect(PRD_READING_CSS).toContain('.pr-wrap { display: grid; grid-template-columns: minmax(0, 1fr) 264px; gap: var(--space-32);')
  })

  it('no viewport width from 360 to 1280 gives a doc column under 320px', () => {
    const shell = readFileSync(join(dirname(PRD_READING_SRC), 'render.mjs'), 'utf8')
    const px = (re: RegExp) => Number(re.exec(shell)?.[1])
    const rail = px(/\.activity \{\s*width: (\d+)px/) + px(/\.sidebar \{\s*width: (\d+)px/)
    const pad = 2 * px(/\.frame-body \{[^}]*padding: var\(--space-32\) var\(--space-(\d+)\)/)
    const phonePad = 24 // .frame-body padding: var(--space-16) var(--space-12) at <= 700px
    expect([rail, pad]).toEqual([298, 80])
    for (let w = 360; w <= 1280; w++) {
      const area = w > 700 ? w - rail - pad : w - phonePad
      const doc = area <= threshold ? area : area - OUTLINE - GAP
      expect(doc, `viewport ${w}`).toBeGreaterThanOrEqual(320)
    }
  })

  it('the outline jump scrolls whichever ancestor scrolls, not only .frame-body', () => {
    expect(PRD_READING_SCRIPT).toContain('getComputedStyle(p).overflowY')
    expect(PRD_READING_SCRIPT).not.toContain("closest('.frame-body')")
  })

  it('phone shell clips the parked detail panel sideways (no 331px scrollWidth under the page)', () => {
    const shell = readFileSync(join(dirname(PRD_READING_SRC), 'render.mjs'), 'utf8')
    expect(shell).toMatch(/\.frame-main-col \{[^}]*overflow-x: clip; overflow-y: visible;/)
  })
})
