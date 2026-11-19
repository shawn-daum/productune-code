// T-1256: an idle product's Home shows the last closed version's progress as at close — headed by its id and a
// "no next version is open" line; the backlog count line stays; no closed version keeps the old idle text;
// a product with an open version renders as before.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterAll } from 'vitest'
import { setViewerLang } from '@productune/viewer/lib/labels.mjs'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { renderPage } from '@productune/viewer/lib/render.mjs'

const render = (data: unknown) => renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
function write(root: string, rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const ticket = (id: string, extra = '', status = 'done') => `---\nid: ${id}\nslug: s-${id}\ntype: impl\nstatus: ${status}\nassignee: developer\n${extra}---\nbody ${id}\n`

function mk(opts: { closed: boolean; stage?: string; lang?: string }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-idle-last-')))
  write(root, '.prdt/config.json', JSON.stringify({ slug: 'ntf-pm', products: [{ name: 'ntf-archive' }], ...(opts.lang ? { user_lang: opts.lang } : {}) }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v2.2', current_task: null, products: { 'ntf-archive': { stage: opts.stage ?? 'idle', version: 'v1.1' } } }))
  write(root, 'docs/prd/PRD.md', '# PRD\n\nhead\n\n## v2.2 — round\n\n#### a — Item A\n')
  if (opts.closed) write(root, 'docs/prd/versions/ntf-archive/v1.1.md', '## ntf-archive v1.1 — closed\n\nbody\n')
  write(root, 'docs/tickets/ntf-archive/v1.1/T-5.md', ticket('T-5'))
  write(root, 'docs/tickets/ntf-archive/v1.1/T-7.md', ticket('T-7', 'deps: [T-5]\nlane: A\n'))
  write(root, 'docs/tickets/ntf-archive/v1.1/T-6.md', ticket('T-6', '', 'open'))
  write(root, 'docs/tickets/ntf-archive/backlog/T-8.md', ticket('T-8', '', 'open'))
  write(root, 'docs/tickets/ntf-archive/backlog/T-9.md', ticket('T-9', '', 'open'))
  return render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') }))
}
const progress = (html: string) => {
  const i = html.indexOf('data-last-version')
  return i < 0 ? '' : html.slice(i, i + 6000)
}

describe('T-1256 idle Home shows the last closed version', () => {
  const html = mk({ closed: true })
  it('heads the block with the closed version id and says no next version is open', () => {
    expect(progress(html)).toContain('v1.1')
    expect(html).toContain('ntf-archive 는 지금 진행 중인 버전이 없어요.')
  })
  it('shows ticket counts as at close', () => {
    expect(progress(html)).toContain('티켓 완료 2/3')
  })
  it('shows each lane with its gate result', () => {
    const p = progress(html)
    expect(p).toContain('<span class="sc-lab">기본</span>')
    expect(p).not.toContain('레인 기본') // T-1608: the lane name already says 레인; no doubled prefix
    expect(p).toContain('2/2')
    expect(p).toContain('합격선 통과')
  })
  it('keeps the backlog count line', () => {
    expect(html).toContain('backlog 티켓 2건이 대기 중이에요.')
  })
})

// T-1376 option A (user 2026-11-03): the approved To-Be strings, evidence lines 1-1 · 1-2 · 2-1 · 3-1 · 3-2.
describe('T-1376 approved wording', () => {
  afterAll(() => setViewerLang('ko'))
  it('ko: head 1-1, gate result 2-1, sentence under the block 3-1; lane line unchanged', () => {
    const html = mk({ closed: true })
    const p = progress(html)
    expect(p).toContain('완료한 버전 v1.1 · 완료 시점 진행 상황')
    expect(p).toContain('<span class="sc-lab">기본</span>')
    expect(p).not.toContain('레인 기본')
    expect(p).toContain('합격선 통과')
    expect(html).not.toContain('게이트')
    expect(html).toContain('backlog 티켓 2건이 대기 중이에요. 새 버전을 시작하면 이 화면에 그 버전의 진행 상황이 보여요.')
  })
  it('ko: an open lane reads 합격선 미통과', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-idle-open-')))
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'ntf-pm', products: [{ name: 'ntf-archive' }] }))
    write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v2.2', current_task: null, products: { 'ntf-archive': { stage: 'idle', version: 'v1.1' } } }))
    write(root, 'docs/prd/PRD.md', '# PRD\n\nhead\n\n## v2.2 — round\n\n#### a — Item A\n')
    write(root, 'docs/prd/versions/ntf-archive/v1.1.md', '## ntf-archive v1.1 — closed\n\nbody\n')
    write(root, 'docs/tickets/ntf-archive/v1.1/T-5.md', ticket('T-5', '', 'open'))
    write(root, 'docs/tickets/ntf-archive/v1.1/T-7.md', ticket('T-7', 'deps: [T-5]\nlane: A\n'))
    expect(progress(render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') })))).toContain('합격선 미통과')
  })
  it('en: head 1-2 and sentence under the block 3-2', () => {
    const html = mk({ closed: true, lang: 'en' })
    expect(progress(html)).toContain('Finished version v1.1 · progress at completion')
    expect(html).toContain('2 backlog tickets are waiting. Once a new version starts, this screen shows that version&#39;s progress.')
  })
  it('no closed version: the sentence stays today\'s (ko and en)', () => {
    expect(mk({ closed: false, lang: 'en' })).toContain('2 backlog tickets are waiting. Progress shows on this screen once a new version starts.')
    setViewerLang('ko')
  })
})

// QA d-v116-t1256-qa1: at 1280px the gate result sat at the far right; the lane rows size their columns to content.
describe('T-1256 lane rows layout', () => {
  it('lane rows use content-sized columns and every row has three cells', () => {
    const p = progress(mk({ closed: true }))
    expect(p).toContain('<div class="sc-rows" style="grid-template-columns:max-content max-content 1fr">')
  })
})

describe('T-1256 unchanged cases', () => {
  it('no closed version keeps today\'s idle text and no last-version block', () => {
    const html = mk({ closed: false })
    expect(html).toContain('ntf-archive 는 지금 진행 중인 버전이 없어요.')
    expect(html).toContain('backlog 티켓 2건이 대기 중이에요. 새 버전을 시작하면 이 화면에 진행 상황이 보여요.')
    expect(html).not.toContain('data-last-version')
  })
  it('a product with an open version has no last-version block', () => {
    const html = mk({ closed: true, stage: 'build' })
    expect(html).not.toContain('data-last-version')
  })
})

// T-1256 round 2: lanes of a closed version whose section left PRD.md (PRD table fallback from prd/versions/), and the single-product page.
const GATE = 'docs/gates/a.md'
const rows = `### 합격선\n\n| 항목 | 문언 |\n|:--|:--|\n| **합격선** | **레인 기본 · \`${GATE}\` 가 돈다** |\n\n`
function tk(id: string, status: string, extra = '', body = 'body') {
  return `---\nid: ${id}\nslug: s-${id}\ntype: impl\nstatus: ${status}\nassignee: developer\n${extra}---\n${body}\n`
}
function single(opts: { stage: string; closed: boolean }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-idle-single-')))
  write(root, '.prdt/config.json', JSON.stringify({ slug: 'demo' }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: opts.stage, version: 'v1.1', current_task: null }))
  write(root, 'docs/prd/PRD.md', opts.stage === 'idle' ? '# PRD\n\nhead\n' : `# PRD\n\nhead\n\n## v1.1 — round\n\n${rows}#### a — A\n`)
  if (opts.closed) write(root, 'docs/prd/versions/v1.1.md', `## v1.1 — closed\n\n${rows}`)
  write(root, 'docs/tickets/v1.1/T-5.md', tk('T-5', 'done'))
  write(root, 'docs/tickets/v1.1/T-7.md', tk('T-7', 'done', 'deps: [T-5]\n', `gate ${GATE}`))
  write(root, 'docs/tickets/backlog/T-8.md', tk('T-8', 'open'))
  return render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') }))
}

describe('T-1256 lanes of a closed version from prd/versions/', () => {
  it('multi-product idle: PRD-table lane of the closed version shows with its gate result', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-idle-vers-')))
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'ntf-pm', products: [{ name: 'ntf-archive' }] }))
    write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v2.2', current_task: null, products: { 'ntf-archive': { stage: 'idle', version: 'v1.1' } } }))
    write(root, 'docs/prd/PRD.md', '# PRD\n\nhead\n\n## v2.2 — round\n\n#### a — Item A\n')
    write(root, 'docs/prd/versions/ntf-archive/v1.1.md', `## ntf-archive v1.1 — closed\n\n${rows}`)
    write(root, 'docs/tickets/ntf-archive/v1.1/T-5.md', tk('T-5', 'done'))
    write(root, 'docs/tickets/ntf-archive/v1.1/T-7.md', tk('T-7', 'done', 'deps: [T-5]\n', `gate ${GATE}`))
    const p = progress(render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') })))
    expect(p).toContain('<span class="sc-lab">기본</span>')
    expect(p).not.toContain('레인 기본') // T-1608: the lane name already says 레인; no doubled prefix
    expect(p).toContain('2/2')
    expect(p).toContain('합격선 통과')
  })
  it('lanes_for with no version is unchanged: current version still from the open section', () => {
    const html = single({ stage: 'build', closed: false })
    expect(html).toContain('레인')
    expect(html).not.toContain('data-last-version')
  })
})

describe('T-1256 single-product page', () => {
  it('idle with a closed version shows the last-version block, lanes and the backlog line', () => {
    const html = single({ stage: 'idle', closed: true })
    const p = progress(html)
    expect(p).toContain('v1.1')
    expect(p).toContain('티켓 완료 2/2')
    expect(p).toContain('<span class="sc-lab">기본</span>')
    expect(p).not.toContain('레인 기본') // T-1608: the lane name already says 레인; no doubled prefix
    expect(p).toContain('합격선 통과')
    expect(html).toContain('demo 는 지금 진행 중인 버전이 없어요.')
    expect(html).toContain('backlog 티켓 1건이 대기 중이에요.')
  })
  it('idle without a closed version has no last-version block', () => {
    expect(single({ stage: 'idle', closed: false })).not.toContain('data-last-version')
  })
})

// T-1608: with 2+ gate lanes the closed version's labels are 레인1 · 레인2 — never 「레인 레인1」
describe('T-1608 closed-version lane label has no doubled prefix', () => {
  const GB = 'docs/gates/b.md'
  const rows2 = `### 합격선\n\n| 항목 | 문언 |\n|:--|:--|\n| **합격선** | **레인 A · \`${GATE}\` 가 돈다** |\n| **합격선** | **레인 B · \`${GB}\` 가 돈다** |\n\n`
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-idle-two-')))
  write(root, '.prdt/config.json', JSON.stringify({ slug: 'demo' }))
  write(root, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'idle', version: 'v1.1', current_task: null }))
  write(root, 'docs/prd/PRD.md', '# PRD\n\nhead\n')
  write(root, 'docs/prd/versions/v1.1.md', `## v1.1 — closed\n\n${rows2}`)
  write(root, 'docs/tickets/v1.1/T-5.md', tk('T-5', 'done'))
  write(root, 'docs/tickets/v1.1/T-7.md', tk('T-7', 'done', 'deps: [T-5]\n', `gate ${GATE}`))
  write(root, 'docs/tickets/v1.1/T-9.md', tk('T-9', 'done', '', `gate ${GB}`))
  const p = progress(render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') })))
  it('2 lanes: 레인1 and 레인2', () => {
    expect(p).toContain('<span class="sc-lab">레인1</span>')
    expect(p).toContain('<span class="sc-lab">레인2</span>')
    expect(p).not.toContain('레인 레인')
  })
  it('en: the same bare names', () => {
    setViewerLang('en')
    try {
      const pe = progress(render(collectAll(root, { disciplineRoot: path.join(root, 'no-discipline') })))
      expect(pe).toContain('<span class="sc-lab">레인1</span>')
      expect(pe).not.toContain('Lane 레인')
    } finally {
      setViewerLang('ko')
    }
  })
})
