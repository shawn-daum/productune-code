/**
 * T-1618 — the stage-act line: after a PO tool call that starts work belonging to another
 * stage or version than po-state records (a new `## v<N>.<m>` PRD section = define, a ticket
 * opened in a next-version folder, retro material: `wiki/retro--v<N>.<m>.md` or the PRD
 * close into `prd/versions/v<N>.<m>.md`), prdt-user-prompt.sh's PostToolUse output carries
 * ONE line naming both. Nothing is blocked; patch versions (x.y.z) are exempt on either side;
 * the same (record, act) pair is said once per session.
 *
 * Replay fixtures: the three cases in ntf-pm's meta history (.prdt/meta.git, read-only,
 * 2026-11-23) — po-state as the snapshot before the act recorded it, the act's path and PRD
 * heading as the next snapshot wrote them. Bodies are not copied, only states · paths · headings.
 *   1. 786be42b ship v2.3 (ntf-archive ship v1.2) → 23385100 retro--v2.3.md · c321956d `## v2.4` + tickets/v2.4/T-776
 *   2. 9a062ff1 ship v2.5 (ntf-archive ship v1.4) → 20e405b1 retro--v2.5.md · tickets/v2.6/T-882
 *   3. ntf-archive build v1.5 (top build v2.6) → e1cdb665 ntf-archive retro--v1.5.md · a82a4324 prd/versions/v1.5.md · tickets/v1.6/T-1087
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'

vi.setConfig({ testTimeout: 60000 })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-user-prompt.sh')
const SID = 'sess-t1618-0001'
const TAG = '[prdt stage-act]'

let tmp = ''
let home = ''
let proj = ''

type St = { stage: string; version: string; arc?: [string, string] }

/** ntf-pm's shape: first product `ntf-pm` (config slug) at po-state's top level, `ntf-archive` under `products`. */
function setup(st: St) {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1618-')))
  home = path.join(tmp, 'home')
  proj = path.join(tmp, 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'),
    JSON.stringify({ slug: 'ntf-pm', products: [{ name: 'ntf-archive' }] }))
  for (const d of ['docs/_shared/wiki', 'docs/ntf-pm/prd', 'docs/ntf-pm/tickets', 'docs/ntf-archive/prd', 'docs/ntf-archive/tickets'])
    fs.mkdirSync(path.join(proj, d), { recursive: true })
  writeState(st)
}
function writeState(st: St) {
  const s: Record<string, unknown> = { schema_version: 1, stage: st.stage, version: st.version, current_task: null }
  if (st.arc) s.products = { 'ntf-archive': { stage: st.arc[0], version: st.arc[1] } }
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify(s))
}
function post(tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown = '', sid = SID, agent = 'prdt-po'): string {
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', agent_type: agent, session_id: sid, cwd: proj,
      tool_name, tool_input, tool_response, tool_use_id: 'tu1' }),
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
  })
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : ''
}
const P = (rel: string) => path.join(proj, rel)
const write = (rel: string, content = 'x\n', sid = SID) => post('Write', { file_path: P(rel), content }, '', sid)
const edit = (rel: string, old_string: string, new_string: string) =>
  post('Edit', { file_path: P(rel), old_string, new_string })
/** The stage-act lines of one PostToolUse output. */
const lines = (ctx: string) => ctx.split('\n').filter(l => l.startsWith(TAG))

afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = '' })

describe('replay: ntf-pm case 1 — v2.3 ship, then retro and v2.4 define', () => {
  beforeEach(() => setup({ stage: 'ship', version: 'v2.3', arc: ['ship', 'v1.2'] }))
  test('retro material for v2.3 while ship v2.3 → one line', () => {
    expect(lines(write('docs/ntf-pm/wiki/retro--v2.3.md'))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.3 ship. 이 일은 v2.3 retro 일.`])
  })
  test('a new `## v2.4` PRD section while ship v2.3 → one line, retro first', () => {
    expect(lines(edit('docs/ntf-pm/prd/PRD.md', '## v2.3 — 백로그', '## v2.4 — 다음\n\n## v2.3 — 백로그'))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.3 ship. 이 일은 v2.4 define 일. v2.3 회고 먼저.`])
  })
  test('a ticket in tickets/v2.4/ while ship v2.3 → one line', () => {
    expect(lines(write('docs/ntf-pm/tickets/v2.4/T-776.md'))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.3 ship. 이 일은 v2.4 define 일. v2.3 회고 먼저.`])
  })
})

describe('replay: ntf-pm case 2 — v2.5 ship, then v2.6 tickets (no retro)', () => {
  beforeEach(() => setup({ stage: 'ship', version: 'v2.5', arc: ['ship', 'v1.4'] }))
  test('a ticket in tickets/v2.6/ while ship v2.5 → one line', () => {
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-882.md'))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.5 ship. 이 일은 v2.6 define 일. v2.5 회고 먼저.`])
  })
  test('`prdt tickets new --version v2.6` → the line, read from the path it printed', () => {
    const out = `[T-883](file://${P('docs/ntf-pm/tickets/v2.6/T-883.md')})\n`
    expect(lines(post('Bash', { command: 'prdt tickets new --type impl --slug x --version v2.6' }, out))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.5 ship. 이 일은 v2.6 define 일. v2.5 회고 먼저.`])
  })
  test('retro--v2.5.md while ship v2.5 → one line', () => {
    expect(lines(write('docs/ntf-pm/wiki/retro--v2.5.md'))).toEqual(
      [`${TAG} 기록은 ntf-pm v2.5 ship. 이 일은 v2.5 retro 일.`])
  })
})

describe('replay: ntf-pm case 3 — ntf-archive v1.5 build, then retro and v1.6', () => {
  beforeEach(() => setup({ stage: 'build', version: 'v2.6', arc: ['build', 'v1.5'] }))
  test('ntf-archive retro--v1.5.md while its build v1.5 → one line', () => {
    expect(lines(write('docs/ntf-archive/wiki/retro--v1.5.md'))).toEqual(
      [`${TAG} 기록은 ntf-archive v1.5 build. 이 일은 v1.5 retro 일.`])
  })
  test('closing the v1.5 PRD section into prd/versions/v1.5.md while build v1.5 → retro line', () => {
    expect(lines(write('docs/ntf-archive/prd/versions/v1.5.md', '## v1.5 — x\n'))).toEqual(
      [`${TAG} 기록은 ntf-archive v1.5 build. 이 일은 v1.5 retro 일.`])
  })
  test('a ticket in ntf-archive tickets/v1.6/ while build v1.5 → ship and retro first', () => {
    expect(lines(write('docs/ntf-archive/tickets/v1.6/T-1087.md'))).toEqual(
      [`${TAG} 기록은 ntf-archive v1.5 build. 이 일은 v1.6 define 일. v1.5 ship · 회고 먼저.`])
  })
  test('the other product follows its own record: ntf-pm v2.6 build work stays silent', () => {
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-901.md'))).toEqual([])
  })
})

describe('normal flow stays silent', () => {
  test.each<[string, St, () => string]>([
    ['define v2.4 · writing its `## v2.4` section', { stage: 'define', version: 'v2.4' },
      () => edit('docs/ntf-pm/prd/PRD.md', '# PRD', '# PRD\n\n## v2.4 — x')],
    ['build v2.4 · a v2.4 ticket', { stage: 'build', version: 'v2.4' }, () => write('docs/ntf-pm/tickets/v2.4/T-1.md')],
    ['build v2.4 · rewriting the PRD that holds only `## v2.4`', { stage: 'build', version: 'v2.4' },
      () => write('docs/ntf-pm/prd/PRD.md', '# PRD\n\n## v2.4 — x\n')],
    ['ship v2.4 · a v2.4.1 patch ticket', { stage: 'ship', version: 'v2.4' }, () => write('docs/ntf-pm/tickets/v2.4.1/T-2.md')],
    ['ship v2.4 · a v2.4 ticket', { stage: 'ship', version: 'v2.4' }, () => write('docs/ntf-pm/tickets/v2.4/T-3.md')],
    ['retro v2.4 · retro--v2.4.md', { stage: 'retro', version: 'v2.4' }, () => write('docs/ntf-pm/wiki/retro--v2.4.md')],
    ['retro v2.4 · closing into prd/versions/v2.4.md', { stage: 'retro', version: 'v2.4' },
      () => write('docs/ntf-pm/prd/versions/v2.4.md')],
    ['retro v2.4 · opening `## v2.5` (retro close, define branch)', { stage: 'retro', version: 'v2.4' },
      () => edit('docs/ntf-pm/prd/PRD.md', '# PRD', '# PRD\n\n## v2.5 — next')],
    ['idle v2.4 · opening `## v2.5`', { stage: 'idle', version: 'v2.4' },
      () => edit('docs/ntf-pm/prd/PRD.md', '# PRD', '# PRD\n\n## v2.5 — next')],
    ['idle v2.4 · a v2.5 ticket', { stage: 'idle', version: 'v2.4' }, () => write('docs/ntf-pm/tickets/v2.5/T-4.md')],
    ['define v2.5 · amending an older retro--v2.3.md', { stage: 'define', version: 'v2.5' },
      () => write('docs/ntf-pm/wiki/retro--v2.3.md')],
    ['recorded patch ship v2.7.3 · `## v2.8` (patch follows its own flow)', { stage: 'ship', version: 'v2.7.3' },
      () => edit('docs/ntf-pm/prd/PRD.md', '# PRD', '# PRD\n\n## v2.8 — next')],
    ['build v2.4 · a backlog ticket', { stage: 'build', version: 'v2.4' }, () => write('docs/_shared/tickets/backlog/T-5.md')],
    ['build v2.4 · a non-act file', { stage: 'build', version: 'v2.4' }, () => write('docs/_shared/wiki/log.md')],
    ['build v2.4 · an Edit inside an existing `## v2.5` heading already in old_string', { stage: 'build', version: 'v2.4' },
      () => edit('docs/ntf-pm/prd/PRD.md', '## v2.5 — a', '## v2.5 — b')],
  ])('%s', (_name, st, act) => {
    setup(st)
    expect(lines(act())).toEqual([])
  })
})

describe('frequency', () => {
  beforeEach(() => setup({ stage: 'ship', version: 'v2.5', arc: ['ship', 'v1.4'] }))
  test('the same record + act fires once per session; a new act or a changed record fires again', () => {
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-1.md'))).toHaveLength(1)
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-2.md'))).toEqual([])
    expect(lines(write('docs/ntf-pm/wiki/retro--v2.5.md'))).toHaveLength(1)
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-3.md', 'x', 'sess-t1618-other'))).toHaveLength(1)
    writeState({ stage: 'retro', version: 'v2.5', arc: ['ship', 'v1.4'] })
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-4.md'))).toEqual([])
    writeState({ stage: 'build', version: 'v2.5', arc: ['ship', 'v1.4'] })
    expect(lines(write('docs/ntf-pm/tickets/v2.6/T-5.md'))).toHaveLength(1)
  })
  test('one tool call carries at most one line (MultiEdit with two new headings)', () => {
    const c = post('MultiEdit', { file_path: P('docs/ntf-pm/prd/PRD.md'),
      edits: [{ old_string: 'a', new_string: '## v2.6 — a' }, { old_string: 'b', new_string: '## v2.7 — b' }] })
    expect(lines(c)).toHaveLength(1)
  })
  test('a worker (non-PO) tool call never carries it', () => {
    expect(post('Write', { file_path: P('docs/ntf-pm/tickets/v2.6/T-9.md'), content: 'x' }, '', SID, 'prdt-developer')).toBe('')
  })
})

describe('legacy layout (no docs/_shared): top-level record', () => {
  test('docs/tickets/v1.3/ while ship v1.2 → the line without a product name', () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1618-')))
    home = path.join(tmp, 'home'); proj = path.join(tmp, 'proj')
    fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    writeState({ stage: 'ship', version: 'v1.2' })
    expect(lines(write('docs/tickets/v1.3/T-1.md'))).toEqual(
      [`${TAG} 기록은 v1.2 ship. 이 일은 v1.3 define 일. v1.2 회고 먼저.`])
  })
})
