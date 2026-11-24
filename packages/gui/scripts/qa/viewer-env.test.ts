// T-958 (T-956 = A): the viewer's env screen and Home env block — key names
// with 설정됨 / 비어 있음 only (screen set docs/artifacts/v1.13/
// define-screen-set.html #screen-env). Every fixture value below is a dummy
// sentinel; the generated page and the collected data must carry none of them.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { collectAll } from '@productune/viewer/lib/collect.mjs'
import { envKeyStatus, collectEnv, collectMachineEnv } from '@productune/viewer/lib/env-status.mjs'
import { renderPage } from '@productune/viewer/lib/render.mjs'
import { generate } from '@productune/viewer/generate.mjs'

const SENTINEL = 'SENTINELvalue9x7Q'
const render = (data: unknown) => renderPage({ data, dark: new Map(), light: new Map(), fontFaceCss: '', tokensSha256: '' })
const status = (text: string) => envKeyStatus(Buffer.from(text, 'utf8'))

function write(root: string, rel: string, text: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}

describe('envKeyStatus — same set/empty verdict as `prdt env check`', () => {
  it('reads names and set/empty, never a value', () => {
    const rows = status([
      '# comment',
      '',
      `A=${SENTINEL}`,
      'B=',
      'C=""',
      "D=''",
      `export E="${SENTINEL}"`,
      'F = ',
      `G="${SENTINEL}" # note`,
      'not a key line',
      '1BAD=x',
      `A=`,
    ].join('\n'))
    expect(rows).toEqual([
      { name: 'A', set: false },
      { name: 'B', set: false },
      { name: 'C', set: false },
      { name: 'D', set: false },
      { name: 'E', set: true },
      { name: 'F', set: false },
      { name: 'G', set: true },
    ])
    expect(JSON.stringify(rows)).not.toContain(SENTINEL)
  })

  it('CRLF, a BOM, and a multi-line quoted value whose lines are never read as keys', () => {
    expect(status('﻿X=1\r\nY=\r\n')).toEqual([{ name: 'X', set: true }, { name: 'Y', set: false }])
    const rows = status(`M="line one\nFAKE_KEY=${SENTINEL}\nend"\nN=2\n`)
    expect(rows).toEqual([{ name: 'M', set: true }, { name: 'N', set: true }])
  })

  it('a key whose bytes are not ASCII is skipped', () => {
    expect(status('KÉY=1\nOK=1')).toEqual([{ name: 'OK', set: true }])
  })
})

// T-958 QA: the line and key trim must strip exactly Python str.strip()'s set,
// or an open-quote line is skipped and its continuation reads as a key.
const PRDT_CLI = path.resolve(__dirname, '../../../core/scripts/prdt')
const NBSP = Buffer.from([0xc2, 0xa0])
const ws = (bytes: number[]) => Buffer.from(bytes)
const WS_CASES: Array<[string, Buffer]> = [
  ['J1 NBSP-led open quote', Buffer.concat([NBSP, Buffer.from(`J1="open ${SENTINEL}\nJ_LEAK_${SENTINEL}=v\n"\n`)])],
  ['J3 NBSP before =', Buffer.concat([Buffer.from('J3'), NBSP, Buffer.from(`=${SENTINEL}\n`)])],
  ['J4 \\x1c before key', Buffer.concat([ws([0x1c]), Buffer.from(`J4=${SENTINEL}\n`)])],
  ['KEY=NBSP', Buffer.concat([Buffer.from('KEY='), NBSP, Buffer.from('\n')])],
  ['KEY=\\x1c', Buffer.concat([Buffer.from('KEY='), ws([0x1c]), Buffer.from('\n')])],
  ['U+0085 · U+2028 · U+3000 around lines', Buffer.concat([ws([0xc2, 0x85]), Buffer.from('A=1'), ws([0xe2, 0x80, 0xa8]), Buffer.from('\nB='), ws([0xe3, 0x80, 0x80]), Buffer.from('\n'), ws([0xe2, 0x80, 0x89]), Buffer.from(`export C="${SENTINEL}\nD_LEAK=x"\n`)])],
]

describe('envKeyStatus — Unicode whitespace parity with Python str.strip() (T-958 QA)', () => {
  it('J1: an NBSP-led open-quote line is set and its continuation never becomes a key', () => {
    expect(envKeyStatus(WS_CASES[0][1])).toEqual([{ name: 'J1', set: true }])
  })

  it('J3 · J4 set; KEY=NBSP and KEY=\\x1c empty', () => {
    expect(envKeyStatus(WS_CASES[1][1])).toEqual([{ name: 'J3', set: true }])
    expect(envKeyStatus(WS_CASES[2][1])).toEqual([{ name: 'J4', set: true }])
    expect(envKeyStatus(WS_CASES[3][1])).toEqual([{ name: 'KEY', set: false }])
    expect(envKeyStatus(WS_CASES[4][1])).toEqual([{ name: 'KEY', set: false }])
    expect(envKeyStatus(WS_CASES[5][1])).toEqual([{ name: 'A', set: true }, { name: 'B', set: false }, { name: 'C', set: true }])
  })

  let py: string | null = null
  try { py = execFileSync('which', ['python3']).toString().trim() || null } catch { py = null }
  it.skipIf(!py)('agrees with `prdt env check` on every case', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-env-parity-'))
    try {
      for (const [label, bytes] of WS_CASES) {
        // T-1349 D: env check reads a fixed name in a project's code folder
        fs.mkdirSync(path.join(dir, '.prdt'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'code'), { recursive: true })
        fs.writeFileSync(path.join(dir, '.prdt', 'po-state.json'), PO_STATE())
        fs.writeFileSync(path.join(dir, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
        fs.writeFileSync(path.join(dir, 'code', '.env.local'), bytes)
        const out = execFileSync(py!, [PRDT_CLI, 'env', 'check', '.env.local'], { cwd: dir }).toString()
        const want = out.trim().split('\n').filter(Boolean).map((l) => { const [name, st] = l.split(/\s+/); return { name, set: st === 'set' } })
        const got = envKeyStatus(bytes).slice().sort((x: { name: string }, y: { name: string }) => (x.name < y.name ? -1 : 1))
        expect(got, label).toEqual(want)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('collectEnv', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-env-dir-'))
    write(dir, 'code/.env.local', `DB_URL=${SENTINEL}\nTOKEN=\n`)
    write(dir, 'code/.env.example', 'DB_URL=\nTOKEN=\nONLY_SAMPLE=\n')
    write(dir, 'code/.envrc', `RC=${SENTINEL}\n`)
    fs.mkdirSync(path.join(dir, 'code/.env.d'))
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('T-1349 D + T-1629: reads .env.dev · .env.local · .env and the .env.example sample (real first, sample last; a sample-only key counts as empty in the real file); .envrc is neither read nor listed', () => {
    const env = collectEnv(dir, 'code')
    expect(env.dir).toBe('code')
    expect(env.files.map((f: { name: string; sample: boolean }) => [f.name, f.sample])).toEqual([['.env.local', false], ['.env.example', true]])
    expect(env.files[0].keys).toEqual([{ name: 'DB_URL', set: true }, { name: 'TOKEN', set: false }, { name: 'ONLY_SAMPLE', set: false }])
    expect(JSON.stringify(env)).not.toContain(SENTINEL)
  })

  it('a missing folder or no folder → no files', () => {
    expect(collectEnv(dir, 'nope').files).toEqual([])
    expect(collectEnv(dir, null)).toEqual({ dir: null, files: [] })
  })
})

const PO_STATE = (lines?: object) => JSON.stringify({ schema_version: 1, stage: 'build', version: 'v2.2', current_task: null, ...(lines ? { lines } : {}) })

describe('env item + Home env block — several lines', () => {
  let base: string
  let root: string
  let html: string
  let data: ReturnType<typeof collectAll>
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-env-'))
    root = path.join(base, 'ntf-pm')
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'ntf-pm', lines: [{ name: 'ntf-archive', code: { dir: '../ntf-archive/code' } }] }))
    write(root, '.prdt/po-state.json', PO_STATE({ 'ntf-archive': { stage: 'build', version: 'v1.2' } }))
    write(root, 'docs/prd/PRD.md', '# PRD\n\n## v2.2 — home\n\n## ntf-archive v1.2 — arch\n')
    write(root, 'code/README.md', 'code\n')
    write(base, 'ntf-archive/code/.env.local', `POSTGRES_URL=${SENTINEL}\nSESSION_SECRET="${SENTINEL}"\nCRON_SECRET=\n`)
    write(base, 'ntf-archive/code/.env.example', 'POSTGRES_URL=\nSESSION_SECRET=\nCRON_SECRET=\nPM_INGEST_SECRET=\n')
    data = collectAll(root, { disciplineRoot: base })
    html = render(data)
  })
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

  const home = () => html.split('id="store-home"')[1].split('</section>')[0]
  // T-1227: env is its own store; a pane = one file (group key `<line>/<file>`, the home line's bare, `none` = no file).
  const envStore = (h = html) => h.split('id="store-env"')[1].split('</section>')[0]
  const envPane = (group: string, h = html) => envStore(h).split(`data-group="${group}">`)[1].split('<div class="view-pane')[0]

  it('T-1227: env is an activity-bar store after 아티팩트; T-1397: home also lists a per-product env group', () => {
    const order = [...html.matchAll(/class="activity-btn[^"]*" data-store="([a-z]+)"/g)].map((m) => m[1])
    expect(order).toEqual(['home', 'prd', 'ticket', 'wiki', 'feature', 'artifact', 'env', 'release', 'disc'])
    expect(home()).toContain('data-group-select="env"')
    expect(home()).toContain('data-group-select="ntf-archive/env"')
  })

  it('current-version sidebar: env follows 결정, 용어 사전 follows env on each line (T-1397)', () => {
    const side = home().split('<nav class="sidebar">')[1].split('</nav>')[0]
    expect(side).toMatch(/data-group-select="ntf-archive\/decision"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="ntf-archive\/env"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="ntf-archive\/glossary"/)
    expect(side).toMatch(/data-group-select="decision"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="env"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="glossary"/)
  })

  it('env sidebar: a group per product, one item per file (samples included, counted by keys); no progress card', () => {
    const side = envStore().split('<nav class="sidebar">')[1].split('</nav>')[0]
    expect(side).not.toContain('class="sp"')
    expect(side).toMatch(/<div class="ls-h"><b>ntf-pm v2\.2<\/b>[\s\S]*?data-group-select="none"[\s\S]*?<div class="ls-h"><b>ntf-archive v1\.2<\/b>[\s\S]*?data-group-select="ntf-archive\/\.env\.local"[^>]*><span>\.env\.local<\/span><span class="nav-item-count">4<\/span><\/button>\s*<button[^>]*data-group-select="ntf-archive\/\.env\.example"[^>]*><span>\.env\.example · 견본<\/span><span class="nav-item-count">4<\/span>/)
  })

  it('env pane: every file card shows its key names by default (samples too) — no eye toggle, no value, length or edit control', () => {
    const pane = envPane('ntf-archive/.env.local') + envPane('ntf-archive/.env.example')
    expect(pane).toContain('<b>.env.local</b><span class="env-dir">../ntf-archive/code</span>')
    expect(pane).toContain('<div class="erow"><code>POSTGRES_URL</code><span class="est on">설정됨</span></div>')
    expect(pane).toContain('<div class="erow"><code>CRON_SECRET</code><span class="est off">비어 있음</span></div>')
    expect(pane).toContain('키 이름과 설정 여부만 보여요. 값은 이 화면에 없어요.')
    const cards = pane.split('<div class="dash-card env-card">').slice(1)
    expect(cards).toHaveLength(2)
    for (const c of cards) {
      expect(c).toContain('<div class="erows">')
      expect(c).not.toContain('hidden')
      expect(c).not.toContain('data-env-eye')
    }
    // the sample card: key names, no set / empty count
    expect(cards[1]).toContain('<b>.env.example</b><span class="env-dir">견본 · 4개 키</span>')
    expect(cards[1]).toContain('견본 파일은 설정 여부를 세지 않아요.')
    expect(cards[1]).toContain('<div class="erow"><code>PM_INGEST_SECRET</code></div>')
    expect(pane).not.toMatch(/len=|<input|<textarea|contenteditable/i)
    expect(html).not.toContain('data-env-eye')
  })

  it('T-1191: per file card — 텍스트 편집기로 열기 (prdt link: project root + line + file name, never a path), VS Code 로 열기 only when VS Code is found, 경로 복사', () => {
    const realRoot = fs.realpathSync(root)
    const realFile = path.join(fs.realpathSync(path.join(base, 'ntf-archive/code')), '.env.local')
    const noCode = render({ ...data, editors: { vscode: false } })
    const cards = [envPane('ntf-archive/.env.local', noCode), envPane('ntf-archive/.env.example', noCode)]
    const q = (file: string) => `prdt://open-env?root=${encodeURIComponent(realRoot)}&amp;line=ntf-archive&amp;file=${encodeURIComponent(file)}`
    expect(cards[0]).toContain(`<a class="env-act" href="${q('.env.local')}">텍스트 편집기로 열기</a>`)
    expect(cards[1]).toContain(`<a class="env-act" href="${q('.env.example')}">텍스트 편집기로 열기</a>`)
    expect(cards[0]).toContain(`<button type="button" class="env-act" data-env-copy="${realFile}" data-label-done="경로를 복사했어요">경로 복사</button>`)
    // VS Code: the button follows data.editors.vscode
    expect(noCode).not.toContain('vscode://')
    const withCode = render({ ...data, editors: { vscode: true } })
    const vs = envPane('ntf-archive/.env.local', withCode)
    expect(vs).toContain(`<a class="env-act" href="vscode://file${realFile.split('/').map(encodeURIComponent).join('/')}">VS Code 로 열기</a>`)
    // the home line (no env file) and the machine card carry no open control
    expect(envPane('none')).not.toContain('env-act')
    expect(envPane('@machine')).not.toContain('env-act')
  })

  it('T-1191: the copy handler writes the path to the clipboard', () => {
    expect(html).toContain("ev.target.closest('[data-env-copy]')")
  })

  it('a line without env files: the empty state names the folder and names searched', () => {
    const none = envPane('none')
    expect(none).toContain('이 제품에는 env 파일이 없어요.')
    expect(none).toContain('찾은 폴더: code · 찾은 이름: .env · .env.*')
    expect(none).not.toContain('—')
  })

  it('T-1227: old ?view=env&group=<line>/<file> links open that file in the env store; no redirect to home remains', () => {
    expect(html).not.toContain("if (view === 'env') {")
    expect(html).toContain("if (group && findByAttr('.view-pane', 'data-group', group, section)) selectGroup(section, group);")
    expect(envStore()).toContain('data-group="ntf-archive/.env.local"')
  })

  it('T-1179 C: 진행 상황 carries no env block on any line', () => {
    for (const g of ['ntf-archive/progress', 'progress']) {
      const pane = home().split(`data-group="${g}">`)[1].split('<div class="view-pane')[0]
      expect(pane).not.toContain('env-blk')
      expect(pane).not.toContain('.env.local')
    }
  })

  it('no sentinel value in the collected data or the page', () => {
    expect(JSON.stringify(data)).not.toContain(SENTINEL)
    expect(html).not.toContain(SENTINEL)
  })
})

describe('env item — single-line project', () => {
  let root: string
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-env-single-'))
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'shop' }))
    write(root, '.prdt/po-state.json', PO_STATE())
    write(root, 'docs/prd/PRD.md', '# PRD\n\n## v2.2 — round\n')
    write(root, 'code/.env.local', `DATABASE_URL=${SENTINEL}\nPUSH_CERT_PASSWORD=\n`)
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('env store: one product group with its one file item; home lists its own env group (T-1397) between 결정 and 용어 사전; 진행 상황 has no env block', () => {
    const html = render(collectAll(root, { disciplineRoot: root }))
    const store = html.split('id="store-env"')[1].split('</section>')[0]
    expect(store.split('<nav class="sidebar">')[1].split('</nav>')[0]).toMatch(/<div class="ls-h"><b>shop v2\.2<\/b><span class="ls-st">build<\/span><\/div>\s*<button[^>]*data-group-select="\.env\.local"[^>]*><span>\.env\.local<\/span><span class="nav-item-count">2<\/span>/)
    expect(html).toContain('.ls-h {')
    const home = html.split('id="store-home"')[1].split('</section>')[0]
    const side = home.split('<nav class="sidebar">')[1].split('</nav>')[0]
    expect(side).not.toContain('ls-h')
    expect(side).toMatch(/data-group-select="decision"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="env"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*data-group-select="glossary"/)
    expect(home).not.toContain('env-blk')
    expect(store).toContain(`prdt://open-env?root=${encodeURIComponent(fs.realpathSync(root))}&amp;file=.env.local`)
    expect(html).not.toContain(SENTINEL)
  })

  it('no env file → the env item names the folder searched', () => {
    fs.rmSync(path.join(root, 'code/.env.local'))
    const html = render(collectAll(root, { disciplineRoot: root }))
    expect(html).not.toContain('env-none')
    expect(html).toContain('찾은 폴더: code · 찾은 이름: .env · .env.*')
  })

  it('the generated files (page · data files · build file) carry no sentinel value', async () => {
    write(root, 'code/.env.local', `DATABASE_URL=${SENTINEL}\nSTRIPE_SECRET_KEY="${SENTINEL}"\n`)
    fs.writeFileSync(path.join(root, 'code/.env'), WS_CASES[0][1])
    write(root, 'docs/tickets/v2.1/T-1.md', '---\nid: T-1\nslug: s\ntype: impl\nstatus: done\nassignee: developer\n---\nbody\n')
    const { html, dataFiles, buildFile } = await generate({ repoRoot: root, outputPath: path.join(root, 'out/viewer.html'), disciplineRoot: root })
    expect(html).toContain('<code>STRIPE_SECRET_KEY</code>')
    expect(html).toContain('<code>J1</code>')
    expect(html).not.toContain('J_LEAK_')
    for (const text of [html, buildFile.content, ...dataFiles.map((f: { content: string }) => f.content)]) expect(text).not.toContain(SENTINEL)
  }, 60_000)
})

// T-1109 (screens env-viewer): the machine-scope section — names, set/empty,
// 「제품 코드 값이 우선」; never a value or length.
describe('machine-scope env (T-1109)', () => {
  let tmp: string
  beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1109-viewer-')) })
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })
  const productEnv = (text: string) => {
    const root = fs.mkdtempSync(path.join(tmp, 'p-'))
    write(root, '.env.local', text)
    return collectEnv(root, '.')
  }

  it('names + set/empty; a non-empty product-code value wins, an empty one does not; no value in the data', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'h-'))
    write(home, 'env/.env', `A='${SENTINEL}'\nB='${SENTINEL}'\nC=\nD='${SENTINEL}'\n`)
    const m = collectMachineEnv(home, productEnv(`A=${SENTINEL}\nB=\nC=x\n`))
    expect(m).toEqual({ dir: '~/.prdt/env', absDir: expect.any(String), keys: [
      { name: 'A', set: true, codeWins: true }, { name: 'B', set: true, codeWins: false },
      { name: 'C', set: false, codeWins: false }, { name: 'D', set: true, codeWins: false },
    ] })
    expect(JSON.stringify(m)).not.toContain(SENTINEL)
  })

  it('T-1121 B: `# prdt:plain` directly above a key marks it plain (last occurrence decides); no marker = secret; no value in the data', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'h-'))
    write(home, 'env/.env', `# prdt:plain\nA='${SENTINEL}'\nB='${SENTINEL}'\n# prdt:plain\n\nC='${SENTINEL}'\n# prdt:plain\nD='${SENTINEL}'\nD='${SENTINEL}'\n# prdt:plain\nE=\n`)
    const m = collectMachineEnv(home, null)
    expect(m.keys).toEqual([
      { name: 'A', set: true, codeWins: false, plain: true }, { name: 'B', set: true, codeWins: false },
      { name: 'C', set: true, codeWins: false }, { name: 'D', set: true, codeWins: false },
      { name: 'E', set: false, codeWins: false },
    ])
    expect(JSON.stringify(m)).not.toContain(SENTINEL)
  })

  it('T-1121 B: a product-code env file never reads the marker', () => {
    expect(productEnv(`# prdt:plain\nA=${SENTINEL}\n`)).toEqual({ dir: '.', absDir: expect.any(String), files: [{ name: '.env.local', sample: false, keys: [{ name: 'A', set: true }] }] })
  })

  it('page: a plain key carries the 보통 값 tag', () => {
    const root = fs.mkdtempSync(path.join(tmp, 'plain-'))
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'shop' }))
    write(root, '.prdt/po-state.json', PO_STATE())
    write(root, 'docs/prd/PRD.md', '# PRD\n\n## v2.2 — round\n')
    const home = fs.mkdtempSync(path.join(tmp, 'h-'))
    write(home, 'env/.env', `# prdt:plain\nPORT='3000'\nAPPLE_TEAM_ID='${SENTINEL}'\n`)
    const prev = process.env.PRDT_HOME
    process.env.PRDT_HOME = home
    try {
      const html = render(collectAll(root, { disciplineRoot: root }))
      expect(html).toContain('<code>PORT</code><span class="tagw">보통 값</span>')
      expect(html).toContain('<code>APPLE_TEAM_ID</code><span class="est on">')
      expect(html).not.toContain(SENTINEL)
    } finally {
      if (prev === undefined) delete process.env.PRDT_HOME
      else process.env.PRDT_HOME = prev
    }
  })

  it('no store, or a link at the store directory → no keys', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'h-'))
    expect(collectMachineEnv(home, null).keys).toEqual([])
    const real = fs.mkdtempSync(path.join(tmp, 'real-'))
    write(real, '.env', `A='${SENTINEL}'\n`)
    fs.symlinkSync(real, path.join(home, 'env'))
    expect(collectMachineEnv(home, null).keys).toEqual([])
  })

  it('page: 기기 범위 card with the approved copy, none-stored empty card, no sentinel', () => {
    const root = fs.mkdtempSync(path.join(tmp, 'single-'))
    write(root, '.prdt/config.json', JSON.stringify({ slug: 'shop' }))
    write(root, '.prdt/po-state.json', PO_STATE())
    write(root, 'docs/prd/PRD.md', '# PRD\n\n## v2.2 — round\n')
    write(root, 'code/.env.local', `GOOGLE_OIDC_CLIENT_ID=${SENTINEL}\n`)
    const home = fs.mkdtempSync(path.join(tmp, 'h-'))
    const prev = process.env.PRDT_HOME
    process.env.PRDT_HOME = home
    try {
      const none = render(collectAll(root, { disciplineRoot: root }))
      expect(none).toContain('기기 범위에 저장된 키가 없어요.')
      expect(none).toContain('터미널에서 prdt env set &lt;KEY&gt; 로 저장하면 키 이름이 여기에 보여요.')
      write(home, 'env/.env', `APPLE_TEAM_ID='${SENTINEL}'\nGOOGLE_OIDC_CLIENT_ID='${SENTINEL}'\nPUSH_CERT_PASSWORD=\n`)
      const withKeys = render(collectAll(root, { disciplineRoot: root }))
      expect(withKeys).toContain('<b>.env</b><span class="env-dir">~/.prdt/env</span>')
      expect(withKeys).toContain('기기 범위')
      expect(withKeys).toContain('<code>APPLE_TEAM_ID</code>')
      expect(withKeys).toContain('<code>GOOGLE_OIDC_CLIENT_ID</code><span class="tagw">제품 코드 값이 우선</span>')
      expect(withKeys).toContain('<code>PUSH_CERT_PASSWORD</code><span class="est off">비어 있음</span>')
      expect(withKeys + none).not.toContain(SENTINEL)
      // T-1395: the machine store's card carries the open links (the URL names only scope=machine, no path)
      const machineCard = withKeys.split('id="store-env"')[1].split('data-group="@machine">')[1].split('<div class="view-pane')[0]
      expect(machineCard).toContain('<a class="env-act" href="prdt://open-env?scope=machine">')
      expect(machineCard).toContain(`data-env-copy="${path.join(home, 'env')}/.env"`)
    } finally {
      if (prev === undefined) delete process.env.PRDT_HOME
      else process.env.PRDT_HOME = prev
    }
  })
})
