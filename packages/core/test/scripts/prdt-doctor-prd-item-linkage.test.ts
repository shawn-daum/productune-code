/**
 * prdt-doctor-prd-item-linkage.test.ts — T-674 slice 2b, black-box over the
 * real `prdt` CLI (mirrors prdt-doctor-linkage-edges.test.ts).
 *
 * Design SoT: docs/artifacts/v1.10/linkage-design.md §2.4 · §2.7. Literals
 * and grades: docs/tickets/v1.10/T-663.md Outcome "고정 리터럴" / "P1 넷째
 * 줄이 내는 판정 — 등급표", byte-exact.
 *
 *   P1 — the OPEN `## v` section's form: as-is/to-be pair (advisory) · every
 *        H4 is item-address form `#### <key> — <label>` (warning; duplicate
 *        key = violation) · the `### 이 버전이 뒤집은 것 (reversed)` heading +
 *        its row grammar incl. `- 없음` (mixed grades) · every target row
 *        resolving (violation).
 *   E4 — a ticket's `prd_item: <version>#<key>` resolves to an item key of
 *        that version (open section, or a closed versions/<id>.md once the
 *        round has moved there); malformed shape warns, unresolved violates.
 *
 * `edges` in `.prdt/index.db` and widening `wiki lint` to docs/prd/** are out
 * of scope here (next slice) — this file asserts nothing about them.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'
import { prdtCall, doctorLines } from '../helpers/prdt-call'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

let sandbox: string
let projectRoot: string
let env: NodeJS.ProcessEnv

function runPrdt(args: string[]): { out: string; code: number } {
  try {
    const out = execFileSync('python3', [PRDT_CLI, ...args], {
      cwd: projectRoot,
      env,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: subprocessTimeout('cli'),
    })
    return { out, code: 0 }
  } catch (e: any) {
    if (typeof e.status !== 'number') throw new Error(`prdt ${args.join(' ')}: ${e.stderr || e.message}`)
    return { out: `${e.stdout || ''}${e.stderr || ''}`, code: e.status }
  }
}

/** The three checks this file is about (P1 · E4 · E4 coverage), each by its own function — not the whole
 *  `prdt doctor` roster (T-1636). The two tests below that read the exit code and the tail line keep a whole run. */
const doctor = () => doctorLines(prdtCall(projectRoot, [
  'prd_form_warnings(root, st, tickets)',
  'prd_item_edge_warnings(root, st, trows)',
  'Advisory(prd_item_coverage_notes(root, st, trows))',
], env)).join('\n')

function poState(version: string): void {
  fs.writeFileSync(path.join(projectRoot, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version, current_task: null }))
}

function ticket(id: string, version: string, extra: Record<string, string> = {}, status = 'open'): void {
  const dir = path.join(projectRoot, 'docs', 'tickets', version)
  fs.mkdirSync(dir, { recursive: true })
  const extraLines = Object.entries(extra).map(([k, v]) => `${k}: ${v}`).join('\n')
  fs.writeFileSync(path.join(dir, `${id}.md`),
    `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\nstatus: ${status}\n` +
    `assignee: developer\ncreated: 2026-01-01\n${extraLines}${extraLines ? '\n' : ''}---\n\nbody\n`)
}

function wikiPage(name: string, fm: Record<string, string>, body = ''): void {
  const dir = path.join(projectRoot, 'docs', 'wiki')
  fs.mkdirSync(dir, { recursive: true })
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')
  fs.writeFileSync(path.join(dir, `${name}.md`), `---\n${lines}\n---\n\n# ${name}\n\n${body}\n`)
}

// The reversed heading's default legal row — kept out of the base template's
// arguments so every test that does not care about ⓒ/ⓓ still exercises a
// realistic, fully-resolving section (a decision page named `decision--x`).
const DEFAULT_REVERSED = '- [[decision--x]] — 뒤집었다.'

function writePrd(opts: {
  asis?: boolean; tobe?: boolean; oldPair?: boolean; reversedHeading?: string | null;
  reversedRows?: string[]; items?: string[]; asisBody?: string; tobeBody?: string;
} = {}): void {
  const {
    asis = true, tobe = true, oldPair = false,
    reversedHeading = '### 이 버전이 뒤집은 것 (reversed)',
    reversedRows = [DEFAULT_REVERSED],
    items = ['#### alpha — 첫 항목\n\n본문.', '#### beta — 둘째 항목\n\n본문.'],
    asisBody = '- as-is 본문.', tobeBody = '- to-be 본문.',
  } = opts
  const parts = ['## v1.10 — test round', '']
  if (asis) parts.push(oldPair ? '### 이 버전 직전 (as-is)' : '### As-Is', '', asisBody, '')
  if (tobe) parts.push(oldPair ? '### 이 버전 직후 (to-be)' : '### To-Be', '', tobeBody, '')
  if (reversedHeading !== null) {
    parts.push(reversedHeading, '')
    parts.push(...reversedRows, '')
  }
  parts.push('### Why', '', 'why 본문.', '')
  parts.push(...items, '')
  const dir = path.join(projectRoot, 'docs', 'prd')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'PRD.md'), parts.join('\n') + '\n')
}

function versionsFile(id: string, body: string): void {
  const dir = path.join(projectRoot, 'docs', 'prd', 'versions')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${id}.md`), body)
}

describe('T-674 slice 2b — P1 (prd form) + E4 (prd_item edge)', () => {
  beforeEach(() => {
    sandbox = tmpDir('prdt-prd-item-')
    const home = path.join(sandbox, 'home')
    fs.mkdirSync(home, { recursive: true })
    env = { ...process.env, PRDT_LANG: 'en', HOME: home, PRDT_HOME: path.join(home, '.prdt'),
             PRDT_DISCIPLINE: path.join(CORE_ROOT, 'discipline') }
    projectRoot = path.join(sandbox, 'proj')
    fs.mkdirSync(path.join(projectRoot, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(projectRoot, '.prdt', 'config.json'), JSON.stringify({ slug: 'proj' }, null, 2))
    for (const d of ['docs/prd', 'docs/tickets', 'docs/wiki', 'docs/artifacts']) {
      fs.mkdirSync(path.join(projectRoot, d), { recursive: true })
    }
    poState('v1.10')
    wikiPage('decision--x', { type: 'decision', status: 'live' })
  })
  afterEach(() => fs.rmSync(sandbox, { recursive: true, force: true }))

  test('a fully-formed open section (as-is/to-be, item-address H4s, resolving reversed row) is silent', () => {
    writePrd()
    const d = doctor()
    expect(d).not.toContain('v1.10:')
  })

  // ── ⓐ as-is/to-be pair — advisory ───────────────────────────────────────────

  test('missing as-is/to-be pair is advisory (still a ⚠ line, exit 0, non-blocking)', () => {
    writePrd({ asis: false, tobe: false })
    const r = runPrdt(['doctor'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('v1.10: missing As-Is/To-Be pair ("### As-Is" / "### To-Be")')
    expect(r.out).toContain('(non-blocking)')
  })

  test('only one of the pair (As-Is without To-Be) is still a missing pair', () => {
    writePrd({ tobe: false })
    expect(doctor()).toContain('v1.10: missing As-Is/To-Be pair')
  })

  test('an open section with only the old Korean pair gets a rename advisory, not "missing pair"', () => {
    writePrd({ oldPair: true })
    const r = runPrdt(['doctor'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('v1.10: old as-is/to-be headings ("### 이 버전 직전 (as-is)" / '
      + '"### 이 버전 직후 (to-be)") — rename them to "### As-Is" / "### To-Be"')
    expect(r.out).not.toContain('missing As-Is/To-Be pair')
  })

  test('a closed section keeping the old Korean pair is never graded', () => {
    writePrd()
    versionsFile('v1.9', '## v1.9 — old round\n\n### 이 버전 직전 (as-is)\n\n옛 본문.\n\n'
      + '### 이 버전 직후 (to-be)\n\n옛 본문.\n')
    const d = doctor()
    expect(d).not.toContain('v1.9:')
    expect(d).not.toContain('v1.10:')
  })

  // ── ⓑ H4 item-address form ──────────────────────────────────────────────────

  test('a numbered #### heading (not item-address form) warns', () => {
    writePrd({ items: ['#### 1. 첫 항목\n\n본문.'] })
    expect(doctor()).toContain('is not item-address form')
  })

  test('a duplicated item key violates', () => {
    writePrd({ items: ['#### alpha — 첫 항목\n\n본문.', '#### alpha — 다른 라벨\n\n본문.'] })
    expect(doctor()).toContain("item key 'alpha' duplicated")
  })

  // ── ⓒ reversed heading + row grammar ────────────────────────────────────────

  test('no reversed heading at all is advisory', () => {
    writePrd({ reversedHeading: null, reversedRows: [] })
    expect(doctor()).toContain('v1.10: no "### 이 버전이 뒤집은 것 (reversed)"')
  })

  test('a near-miss heading (suffix added) warns with the actual string', () => {
    writePrd({ reversedHeading: '### 이 버전이 뒤집은 것 (reversed) — 요약' })
    expect(doctor()).toContain('reversed heading near-miss "### 이 버전이 뒤집은 것 (reversed) — 요약"')
  })

  test('heading present, zero rows below it, violates', () => {
    writePrd({ reversedRows: [] })
    expect(doctor()).toContain('v1.10: reversed section has no rows')
  })

  test('a prose row with no leading target key violates', () => {
    writePrd({ reversedRows: ['그냥 산문으로 적은 줄입니다.'] })
    expect(doctor()).toContain('v1.10: reversed row without leading target key:')
  })

  test('"- 없음" mixed with a target row violates', () => {
    writePrd({ reversedRows: [DEFAULT_REVERSED, '- 없음'] })
    expect(doctor()).toContain('"- 없음" mixed with target rows')
  })

  test('two "- 없음" rows alone violate', () => {
    writePrd({ reversedRows: ['- 없음', '- 없음'] })
    expect(doctor()).toContain('"- 없음" mixed with target rows')
  })

  test('a single "- 없음" row alone is silent (the legal empty case)', () => {
    writePrd({ reversedRows: ['- 없음'] })
    expect(doctor()).not.toContain('v1.10: reversed')
    expect(doctor()).not.toContain('v1.10: "- 없음"')
  })

  // ── ⓓ target resolution ─────────────────────────────────────────────────────

  test('a reversed row citing a decision page that does not exist violates', () => {
    writePrd({ reversedRows: ['- [[decision--ghost]] — 없는 결정.'] })
    expect(doctor()).toContain('v1.10: reversed target [[decision--ghost]] does not resolve')
  })

  test('a reversed row citing a ticket that does not exist violates', () => {
    writePrd({ reversedRows: ['- T-9999 — 없는 티켓.'] })
    expect(doctor()).toContain('v1.10: reversed target T-9999 does not resolve')
  })

  test('a reversed row citing a real ticket (any status) resolves silently', () => {
    ticket('T-1', 'v1.10', {}, 'dropped')
    writePrd({ reversedRows: ['- T-1 — 뒤집힌 결정의 티켓.'] })
    expect(doctor()).not.toContain('v1.10: reversed target')
  })

  // ── T-663 개정 1 — dotted decision slugs (separator class `[.-]`) ───────────

  test('a dotted decision slug (e.g. decision--v1.10-structure-round) resolves silently', () => {
    wikiPage('decision--v1.10-structure-round', { type: 'decision', status: 'live' })
    writePrd({ reversedRows: ['- [[decision--v1.10-structure-round]] — 분리 뒤집음.'] })
    const d = doctor()
    expect(d).not.toContain('v1.10: reversed target')
    expect(d).not.toContain('v1.10: reversed row without leading target key')
  })

  test('a doubled dot in a decision slug still violates as a malformed row', () => {
    writePrd({ reversedRows: ['- [[decision--v1..10-structure-round]] — x.'] })
    expect(doctor()).toContain('v1.10: reversed row without leading target key:')
  })

  test('a leading dot right after the decision-- prefix still violates as a malformed row', () => {
    writePrd({ reversedRows: ['- [[decision--.v1.10]] — x.'] })
    expect(doctor()).toContain('v1.10: reversed row without leading target key:')
  })

  test('a trailing dot at the end of a decision slug still violates as a malformed row', () => {
    writePrd({ reversedRows: ['- [[decision--v1.10.]] — x.'] })
    expect(doctor()).toContain('v1.10: reversed row without leading target key:')
  })

  // ── E4 — prd_item edge ───────────────────────────────────────────────────────

  test('E4: a malformed prd_item warns', () => {
    writePrd()
    ticket('T-1', 'v1.10', { prd_item: 'not-a-prd-item' })
    expect(doctor()).toContain("ticket: T-1 prd_item: 'not-a-prd-item' is not `<version>#<key>` form")
  })

  test('E4: a well-formed prd_item pointing at a key the open section does not have violates', () => {
    writePrd()
    ticket('T-1', 'v1.10', { prd_item: 'v1.10#ghost' })
    expect(doctor()).toContain('ticket: T-1 prd_item: v1.10#ghost does not resolve to an item of v1.10')
  })

  test('E4: a prd_item resolving to a real open-section item key is silent', () => {
    writePrd()
    ticket('T-1', 'v1.10', { prd_item: 'v1.10#alpha' })
    expect(doctor()).not.toContain('T-1 prd_item')
  })

  test('E4: a prd_item resolving against a CLOSED versions/<id>.md file is silent', () => {
    versionsFile('v1.9', '## v1.9 — closed round\n\n#### gamma — 셋째 항목\n\n본문.\n')
    ticket('T-1', 'v1.9', { prd_item: 'v1.9#gamma' })
    expect(doctor()).not.toContain('T-1 prd_item')
  })

  test('E4: a prd_item naming a version with no record anywhere violates', () => {
    ticket('T-1', 'v0.1', { prd_item: 'v0.1#anything' })
    expect(doctor()).toContain('ticket: T-1 prd_item: v0.1#anything does not resolve to an item of v0.1')
  })

  // ── T-1057 — As-Is / To-Be `####` meaning groups ───────────────────────────

  const grp = (title: string, ...items: string[]) =>
    `#### ${title}\n\n${items.map((i) => `- ${i}`).join('\n')}`

  test('T-1057: matching As-Is/To-Be groups are silent (no item-address P1, no parity warning)', () => {
    writePrd({
      asisBody: [grp('a · 하나', 'x', 'y'), grp('b · 둘', 'z')].join('\n\n'),
      tobeBody: [grp('a · 하나', 'x2', 'y2'), grp('b · 둘', 'z2')].join('\n\n'),
    })
    const d = doctor()
    expect(d).not.toContain('is not item-address form')
    expect(d).not.toContain('As-Is/To-Be groups')
  })

  test('T-1057: a group summary line inside a group is allowed', () => {
    writePrd({
      asisBody: '#### a · 하나\n\n요약 한 줄.\n\n- x',
      tobeBody: '#### a · 하나\n\n요약 한 줄.\n\n- x2',
    })
    expect(doctor()).not.toContain('As-Is/To-Be groups')
  })

  test('T-1057: a What-section H4 outside the pair is still graded', () => {
    writePrd({
      asisBody: grp('a · 하나', 'x'), tobeBody: grp('a · 하나', 'x2'),
      items: ['#### 1. 번호 항목\n\n본문.'],
    })
    const d = doctor()
    expect(d).toContain('is not item-address form')
    expect(d).not.toContain('#### a · 하나')
  })

  test('T-1057: headings that differ in text warn', () => {
    writePrd({ asisBody: grp('a · 하나', 'x'), tobeBody: grp('a · 다른', 'x2') })
    expect(doctor()).toContain('headings differ in text or order')
  })

  test('T-1057: headings in a different order warn', () => {
    writePrd({
      asisBody: [grp('a · 하나', 'x'), grp('b · 둘', 'y')].join('\n\n'),
      tobeBody: [grp('b · 둘', 'y'), grp('a · 하나', 'x')].join('\n\n'),
    })
    expect(doctor()).toContain('headings differ in text or order')
  })

  test('T-1057: only one side grouped warns', () => {
    writePrd({ asisBody: grp('a · 하나', 'x'), tobeBody: '- x2' })
    expect(doctor()).toContain('only As-Is is grouped')
  })

  test('T-1057: a group whose item counts differ warns', () => {
    writePrd({ asisBody: grp('a · 하나', 'x', 'y'), tobeBody: grp('a · 하나', 'x2') })
    expect(doctor()).toContain('item counts differ (As-Is 2, To-Be 1)')
  })

  test('T-1057: loose text under the section heading, outside any group, warns', () => {
    writePrd({ asisBody: '떠도는 문장.\n\n' + grp('a · 하나', 'x'), tobeBody: grp('a · 하나', 'x2') })
    expect(doctor()).toContain('loose text under As-Is')
  })

  test('T-1057: a flat (ungrouped) pair stays silent', () => {
    writePrd()
    expect(doctor()).not.toContain('As-Is/To-Be groups')
  })
})
