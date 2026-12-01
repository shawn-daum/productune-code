// T-1612: each per-version screen shows the current version first and, below it, a collapsed
// 「지난 버전」 block (version · summary · ship date) whose rows fill from the version's own pane;
// the sidebar folds past versions into 「지난 버전 N」 only with 2+ products; the PRD 「결정할 것」
// box is not drawn at count 0. Hi-fi: docs/productune/artifacts/v1.17/viewer-past-versions-archive.html.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, it, expect, beforeAll } from 'vitest'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { renderPage } from '@productune/viewer/lib/render.mjs'
import { prdRoundTitle, releaseSummaryLine, releaseDateOf, shipDate, versionSummary } from '@productune/viewer/lib/version-archive.mjs'

const render = (data: unknown) => renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
function write(root: string, rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const ticket = (id: string, status = 'open', type = 'impl', body = '') => `---\nid: ${id}\nslug: s-${id}\ntype: ${type}\nstatus: ${status}\nassignee: developer\n---\n${body || `body ${id}`}\n`
const RELEASES = '# Releases\n\n## v1.1\n\n**next**\n\n## v1.0 — 2026-10-01\n\n**One-line v1.0.**\n\n## v0.9\n\n**Patch nine fixed a thing.**\n\n## v0.8\n\nplain first line\n'
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_DATE: '2026-09-15T10:00:00', GIT_COMMITTER_DATE: '2026-09-15T10:00:00', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } })

function project(products: boolean): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-arc-')))
  write(root, '.prdt/config.json', JSON.stringify({ slug: 'alpha', code: { dir: 'code' }, ...(products ? { products: [{ name: 'beta' }] } : {}) }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.1', current_task: null, ...(products ? { products: { beta: { stage: 'build', version: 'v2.1' } } } : {}) }))
  write(root, 'docs/prd/PRD.md', '# PRD\n\nhead\n\n## v1.1 — round\n\n#### a — Item A\n')
  write(root, 'docs/prd/versions/v1.0.md', '## v1.0 — First real round\n\nround body v1.0\n')
  write(root, 'docs/prd/versions/v0.9.md', 'no PRD section — patch round\n')
  write(root, 'docs/prd/versions/v0.8.md', 'no PRD section — ticket-direct\n')
  write(root, 'docs/tickets/v1.1/T-11.md', ticket('T-11'))
  write(root, 'docs/tickets/v1.2/T-12.md', ticket('T-12'))
  write(root, 'docs/tickets/v1.0/T-1.md', ticket('T-1', 'done'))
  write(root, 'docs/tickets/v1.0/T-2.md', ticket('T-2', 'open'))
  write(root, 'docs/tickets/v1.0/T-3.md', ticket('T-3', 'done', 'decision', '## problem\n\n- pick one\n\n## outcome\n\n- 사용자 *"A"* → A 로 간다.\n'))
  write(root, 'docs/tickets/v0.9/T-4.md', ticket('T-4', 'done'))
  write(root, 'docs/tickets/backlog/T-9.md', ticket('T-9'))
  write(root, 'docs/artifacts/manifest.json', JSON.stringify({ entries: [{ bucket: 'v1.0', path: 'a.md', ticket: 'T-1', kind: 'doc', status: 'approved', lang: 'ko', added_at: '2026-09-01' }] }))
  write(root, 'docs/artifacts/v1.0/a.md', '# a\n')
  write(root, 'code/docs/RELEASES.md', RELEASES)
  git(path.join(root, 'code'), 'init', '-q')
  git(path.join(root, 'code'), 'add', '-A')
  git(path.join(root, 'code'), 'commit', '-qm', 'c')
  git(path.join(root, 'code'), 'tag', 'v0.9')
  if (products) {
    write(root, 'docs/prd/versions/beta/v2.0.md', '## beta v2.0 — Beta two\n\nbeta body\n')
    write(root, 'docs/tickets/beta/v2.1/T-21.md', ticket('T-21'))
    write(root, 'docs/tickets/beta/v2.0/T-20.md', ticket('T-20', 'done'))
  }
  return root
}
const page = (root: string) => render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') }))
/** The markup of one store section. */
const store = (html: string, key: string) => {
  const i = html.indexOf(`data-store="${key}" id="store-${key}">`)
  return html.slice(i, html.indexOf('</section>', i))
}
/** The markup of one view pane (by group key) inside a store section. */
const pane = (sec: string, group: string) => {
  const at = sec.indexOf(`data-group="${group}">`)
  if (at === -1) return ''
  const next = sec.indexOf('<div class="view-pane', at)
  return sec.slice(at, next === -1 ? undefined : next)
}

describe('T-1612 archive facts (pure)', () => {
  it('reads a round title, else null for a stub', () => {
    expect(prdRoundTitle('## v2.7 — Daily shape\n\nx')).toBe('Daily shape')
    expect(prdRoundTitle('## ntf-archive v1.7 — Calendar\n')).toBe('Calendar')
    expect(prdRoundTitle('no PRD section — patch round\n')).toBeNull()
  })
  it('reads the release first line and a bare-date heading', () => {
    expect(releaseSummaryLine('\n**Bold line.**\n\n### Fixed\n')).toBe('Bold line.')
    expect(releaseSummaryLine('Plain line.\n')).toBe('Plain line.')
    expect(releaseSummaryLine('### Fixed\n')).toBe(null)
  })
  it('strips inline markdown from the chosen line (shapes QA saw)', () => {
    expect(releaseSummaryLine('**Fixed the sync** and kept the rest.\n')).toBe('Fixed the sync and kept the rest.')
    expect(releaseSummaryLine('- Shipped **v1.3** today, *really*.\n')).toBe('Shipped v1.3 today, really.')
    expect(releaseSummaryLine('> 패치 릴리스입니다. 기능 변경은 없어요.\n')).toBe('패치 릴리스입니다. 기능 변경은 없어요.')
    expect(releaseSummaryLine('>패치 릴리스입니다.\n')).toBe('패치 릴리스입니다.')
    expect(releaseSummaryLine('- `↳` 표시가 이어져요\n')).toBe('↳ 표시가 이어져요')
    expect(releaseSummaryLine('See [the guide](https://x.test/a_b) and `code`.\n')).toBe('See the guide and code.')
    expect(releaseSummaryLine('snake_case_name and 2 * 3 * 4 stay\n')).toBe('snake_case_name and 2 * 3 * 4 stay')
    expect(releaseSummaryLine('>\n\n**Real line.**\n')).toBe('Real line.')
    expect(releaseSummaryLine('> **2) Fixed**\n\nA line.\n')).toBe('A line.')
  })
  it('skips a section-label line (productune RELEASES shape) and takes the next content line', () => {
    const productune = '1. 요약\n\n- 1-1 재생 근거 검사: 규율 문구를 고친 티켓은 재생 근거 없이 닫을 수 없어요\n- 1-2 기본 레인: …\n\n2. 재생 근거 검사\n'
    expect(releaseSummaryLine(productune)).toBe('1-1 재생 근거 검사: 규율 문구를 고친 티켓은 재생 근거 없이 닫을 수 없어요')
    expect(releaseSummaryLine('요약\n\n**Real line.**\n')).toBe('Real line.')
    expect(releaseSummaryLine('1. 요약\n\n2) Fixed\n')).toBe(null)
    expect(releaseDateOf({ title: '2026-11-19', date: '' })).toBe('2026-11-19')
  })
  it('ship date = RELEASES date, else tag date, else null', () => {
    const meta = { releases: [{ version: 'v1', title: '', date: '2026-01-02', body: '' }, { version: 'v2', title: '', date: '', body: '' }], tags: { v2: '2026-03-04' } }
    expect(shipDate('v1', meta)).toEqual({ date: '2026-01-02', source: 'releases' })
    expect(shipDate('v2', meta)).toEqual({ date: '2026-03-04', source: 'tag' })
    expect(shipDate('v3', meta)).toBeNull()
  })
  it('summary = PRD title, else RELEASES line', () => {
    const closed = [{ name: 'v1.md', body: '## v1 — T\n' }, { name: 'v2.md', body: 'no PRD section\n' }]
    const meta = { releases: [{ version: 'v2', title: '', date: '', body: '**Release two.**' }], tags: {} }
    expect(versionSummary('v1', { closed, meta })).toEqual({ text: 'T', prdSection: true })
    expect(versionSummary('v2', { closed, meta })).toEqual({ text: 'Release two.', prdSection: false })
    expect(versionSummary('v9', { closed, meta })).toEqual({ text: null, prdSection: false })
  })
})

describe('T-1612 two products', () => {
  let html = ''
  beforeAll(() => {
    html = page(project(true))
  })
  it('PRD: the open pane carries a collapsed block, rows newest first, past only, sources the version pane', () => {
    const open = pane(store(html, 'prd'), 'open')
    expect(open).toContain('<details class="arc">')
    const rows = [...open.matchAll(/<details class="arc-row" data-arc-src="prd\|([^"]+)"/g)].map((m) => m[1])
    expect(rows).toEqual(['v1.0', 'v0.9', 'v0.8'])
    expect(open).toContain('First real round')
    // v0.9: no PRD section → tag + RELEASES summary + tag date
    expect(open).toMatch(/v0\.9<\/span><span class="arc-t">Patch nine fixed a thing\.<\/span><span class="arc-m"><span class="arc-tag">PRD 섹션 없음<\/span><\/span><span class="arc-d mono" title="git tag v0\.9 만든 날">2026-09-15<\/span>/)
    expect(open).toMatch(/v1\.0<\/span><span class="arc-t">First real round<\/span><span class="arc-m"><\/span><span class="arc-d mono" title="RELEASES\.md 날짜">2026-10-01<\/span>/)
    expect(open).toMatch(/v0\.8<\/span><span class="arc-t">plain first line<\/span>.*<span class="arc-d mono arc-none">배포일 기록 없음<\/span>/)
  })
  it('PRD: the added product has its own block keyed by its prefixed group', () => {
    expect(store(html, 'prd')).toContain('data-arc-src="prd|beta/v2.0"')
  })
  it('tickets: current pane block with done/total, next version and backlog not in it', () => {
    const cur = pane(store(html, 'ticket'), 'v1.1')
    const rows = [...cur.matchAll(/data-arc-src="ticket\|([^"]+)"/g)].map((m) => m[1])
    expect(rows).toEqual(['v1.0', 'v0.9'])
    expect(cur).toMatch(/<span class="arc-c mono">2\/3<\/span> <span>완료<\/span>/)
  })
  it('sidebar: past versions sit in one collapsed 「지난 버전 N」 toggle per product; next version and backlog outside', () => {
    const prd = store(html, 'prd')
    expect(prd).toMatch(/<details class="nav-past"><summary><span class="arc-chev" aria-hidden="true"><\/span><span>지난 버전<\/span><span class="nav-item-count">3<\/span><\/summary>/)
    const tk = store(html, 'ticket')
    const toggle = tk.slice(tk.indexOf('<details class="nav-past">'), tk.indexOf('</details>', tk.indexOf('<details class="nav-past">')))
    expect(toggle).toContain('data-group-select="v1.0"')
    expect(toggle).not.toContain('data-group-select="v1.2"')
    expect(toggle).not.toContain('data-group-select="backlog"')
    expect((tk.match(/<details class="nav-past">/g) || []).length).toBe(2)
  })
  it('artifacts: a current-version item leads the sidebar; the past bucket is in the block', () => {
    const art = store(html, 'artifact')
    expect(art.indexOf('data-group-select="v1.1"')).toBeGreaterThan(-1)
    expect(art.indexOf('data-group-select="v1.1"')).toBeLessThan(art.indexOf('data-group-select="v1.0"'))
    expect(pane(art, 'v1.1')).toContain('data-arc-src="artifact|v1.0"')
  })
  it('home: artifact · PRD · ticket · decision panes carry blocks; decision rows ride in a template', () => {
    const home = store(html, 'home')
    expect(pane(home, 'prd')).toContain('data-arc-src="prd|v1.0"')
    expect(pane(home, 'ticket')).toContain('data-arc-src="ticket|v1.0"')
    expect(pane(home, 'artifact')).toContain('data-arc-src="artifact|v1.0"')
    const dec = pane(home, 'decision')
    expect(dec).toMatch(/<details class="arc-row"><summary>.*v1\.0.*<span class="arc-c mono">1<\/span><span>건<\/span>/)
    expect(dec).toContain('<template>')
    expect(dec).toContain('T-3')
    expect(pane(home, 'progress')).not.toContain('class="arc"')
  })
  it('PRD: no 「결정할 것」 box or outline row at count 0', () => {
    const open = pane(store(html, 'prd'), 'open')
    expect(open).not.toContain('class="pr-decide"')
    expect(open).not.toContain('ol-decide')
  })
  it('the fill script is in the page', () => {
    expect(html).toContain("closest('details.nav-past')")
    expect(html).toContain('data-arc-src')
  })
})

describe('T-1612 one product', () => {
  let html = ''
  beforeAll(() => {
    const root = project(false)
    write(root, 'docs/tickets/v1.1/T-13.md', ticket('T-13', 'open', 'decision'))
    html = page(root)
  })
  it('sidebar: every version listed open, no toggle', () => {
    expect(html).not.toContain('<details class="nav-past">')
    const prd = store(html, 'prd')
    expect(prd.indexOf('data-group-select="v1.0"')).toBeLessThan(prd.indexOf('data-group-select="v0.9"'))
  })
  it('PRD block still drawn under the open section', () => {
    expect(pane(store(html, 'prd'), 'open')).toContain('data-arc-src="prd|v1.0"')
  })
  it('PRD: the 「결정할 것」 box is drawn when a decision is open', () => {
    expect(pane(store(html, 'prd'), 'open')).toContain('class="pr-decide"')
  })
})
