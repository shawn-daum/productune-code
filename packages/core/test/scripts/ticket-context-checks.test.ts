/**
 * T-1424 — the ticket carries its context: K1 (designer return), K2 (PO reply, notify
 * first), K3 (`tickets fmt --check` · `doctor`). Spec:
 * docs/productune/artifacts/v1.17/ticket-context-proposal.md §2 · §3.3 (T-1418 replay).
 *
 * K2 replay fixtures (test/fixtures/ticket-context/): the six T-1418 PO replies of
 * 2026-11-04 (transcript 80e1a0fa), the ticket before its `### 시안 링크` existed (as it
 * stood 05:45–06:16, file names in `## log` only) and after (07:16 on). The replies also
 * name T-1354 · T-1359 · T-1360 · T-1361 (impl) and T-1415 (design); the replay holds them
 * as known non-eligible tickets, as the real project does.
 */

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { scratchCwd } from '../helpers/scratch-cwd'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const QC = path.join(CORE, 'scripts', 'hooks', 'prdt-question-check.sh')
const RC = path.join(CORE, 'scripts', 'hooks', 'prdt-return-check.sh')
const SCRIPTS = path.join(CORE, 'scripts')
const FIX = path.join(CORE, 'test', 'fixtures', 'ticket-context')
const PY = spawnSync('python3', ['--version']).status === 0
const SCRATCH_CWD = scratchCwd()
const REPLIES: Array<{ ts: string; line: number; text: string }> = JSON.parse(fs.readFileSync(path.join(FIX, 't1418-replies.json'), 'utf8'))

let sb: string, proj: string, prdtHome: string
beforeAll(() => {
  sb = fs.realpathSync(tmpDir('t1424-'))
  proj = path.join(sb, 'proj')
  prdtHome = path.join(sb, 'prdt-home')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.mkdirSync(path.join(proj, 'docs', 'tickets', 'v1.16'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{"stage":"build"}')
})
afterAll(() => fs.rmSync(sb, { recursive: true, force: true }))

const tfile = (id: string) => path.join(proj, 'docs', 'tickets', 'v1.16', `${id}.md`)
function putTicket(id: string, body: string): void {
  fs.writeFileSync(tfile(id), body)
  const old = (Date.now() - 86_400_000) / 1000
  fs.utimesSync(tfile(id), old, old)
}
const simple = (id: string, type: string, extra = '', log = '') =>
  `---\nid: ${id}\ntype: ${type}\nstatus: open\nassignee: po\ncreated: 2026-11-20\n---\n\n## problem\n\nx\n${extra}\n## acceptance\n\n- a\n\n## log\n${log}\n`

// ── K2 ──────────────────────────────────────────────────────────────────────
const QC_ENV = () => ({ ...process.env, PRDT_HOME: prdtHome, PRDT_QUESTION_CHECK: 'on', PATH: `/nonexistent-claude:${process.env.PATH}` })
function transcript(reply: string): string {
  const p = path.join(sb, `s-${Math.random().toString(36).slice(2)}.jsonl`)
  const ts = (ago: number) => new Date(Date.now() - ago).toISOString()
  fs.writeFileSync(p, [
    { type: 'user', isSidechain: false, timestamp: ts(60_000), message: { role: 'user', content: 'go' } },
    { type: 'assistant', isSidechain: false, timestamp: ts(1_000), message: { content: [{ type: 'text', text: reply }] } },
  ].map(r => JSON.stringify(r)).join('\n') + '\n')
  return p
}
const qcLog = () => { try { return fs.readFileSync(path.join(prdtHome, 'run', 'question-check.log'), 'utf8') } catch { return '' } }
function qcStop(reply: string): { out: string; logged: string[] } {
  const before = qcLog().split('\n').length
  const out = execFileSync('bash', [QC], { cwd: SCRATCH_CWD, encoding: 'utf8', timeout: 20_000, env: QC_ENV(), input: JSON.stringify({
    session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, cwd: proj,
    transcript_path: transcript(reply), last_assistant_message: reply }) })
  return { out, logged: qcLog().split('\n').slice(before - 1).filter(l => l.includes(' k2=')) }
}
function qcDraft(reply: string): string {
  const cmd = `prdt wordlist check --lang ko - <<'EOF'\n${reply}\nEOF`
  return execFileSync('bash', [QC], { cwd: SCRATCH_CWD, encoding: 'utf8', timeout: 20_000, env: QC_ENV(), input: JSON.stringify({
    session_id: 's2', prompt_id: `p-${Math.random()}`, hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', cwd: proj,
    transcript_path: transcript('x'), tool_input: { command: cmd } }) })
}

describe.skipIf(!PY)('T-1424 K2 — an artifact shown beside a decision ticket must be linked in it (notify first)', () => {
  test('T-1418 replay (§3.3): the five replies before the link are caught 5/5, logged, never blocked; after the link 0', () => {
    for (const id of ['T-1354', 'T-1359', 'T-1360', 'T-1361']) putTicket(id, simple(id, 'impl'))
    putTicket('T-1415', simple('T-1415', 'design'))
    putTicket('T-1418', fs.readFileSync(path.join(FIX, 'T-1418-before.md'), 'utf8'))
    const before = REPLIES.filter(r => r.ts < '2026-11-04T07:16')
    expect(before).toHaveLength(5)
    const caught = before.map(r => qcStop(r.text))
    for (const c of caught) {
      expect(c.out).toBe('')                                  // notify only: no block
      expect(c.logged).toHaveLength(1)
      expect(c.logged[0]).toMatch(/ k2=notify T-1418:scope-numbers-mock(-d)?\.html$/)
    }
    putTicket('T-1418', fs.readFileSync(path.join(FIX, 'T-1418-after.md'), 'utf8'))
    for (const r of REPLIES) expect(qcStop(r.text).logged).toEqual([])
  })

  test('the draft notice names file and ticket, prints only on a hit, once per turn key', () => {
    putTicket('T-1418', fs.readFileSync(path.join(FIX, 'T-1418-before.md'), 'utf8'))
    const ctx = JSON.parse(qcDraft(REPLIES[0].text)).hookSpecificOutput.additionalContext as string
    expect(ctx).toContain('[prdt ticket link] scope-numbers-mock.html')
    expect(ctx).toContain('T-1418')
    expect(ctx).not.toContain('Fix the draft')
    putTicket('T-1418', fs.readFileSync(path.join(FIX, 'T-1418-after.md'), 'utf8'))
    expect(qcDraft(REPLIES[0].text)).toBe('')
  })

  test('silent: non-eligible ticket, two tickets in the paragraph, two files, name only in log', () => {
    putTicket('T-901', simple('T-901', 'impl'))
    putTicket('T-902', simple('T-902', 'decision', '\n## options\n\n| a | recommend |\n'))
    putTicket('T-903', simple('T-903', 'decision', '\n## options\n\n| a | recommend |\n'))
    putTicket('T-904', simple('T-904', 'decision', '\n## options\n\n| a | recommend |\n', '- 2026-11-20 PO: m.html'))
    expect(qcStop('시안: docs/p/artifacts/v1.17/m.html 은 T-901 이에요.').logged).toEqual([])
    expect(qcStop('시안: docs/p/artifacts/v1.17/m.html (T-902 · T-903)').logged).toEqual([])
    expect(qcStop('T-902: artifacts/v1.17/a.html · artifacts/v1.17/b.html').logged).toEqual([])
    expect(qcStop('시안: artifacts/v1.17/m.html (T-904)').logged).toHaveLength(1)
    // a work ticket with `## options` counts; `.md` drafts count; the paragraph-less id falls back to the reply's one ticket
    putTicket('T-905', simple('T-905', 'impl', '\n## options\n\n| a | recommend |\n'))
    expect(qcStop('초안: artifacts/v1.17/draft.md\n\n결정은 T-905 에서요.').logged).toEqual([expect.stringMatching(/k2=notify T-905:draft\.md$/)])
  })

  test('in a paragraph ids of every type count (a non-eligible one silences it); with none, the fallback takes the reply\'s one eligible id (QA repro)', () => {
    putTicket('T-93', simple('T-93', 'impl'))
    putTicket('T-91', simple('T-91', 'decision', '\n## options\n\n| a | recommend |\n'))
    putTicket('T-92', simple('T-92', 'decision', '\n## options\n\n| a | recommend |\n'))
    // the wrong-pairing shapes stay silent: the file's paragraph names a non-eligible ticket
    expect(qcStop('T-93 결과: docs/p/artifacts/v1.17/m.html\n\nT-91 대기').logged).toEqual([])
    expect(qcStop('T-93(impl) 결과: docs/p/artifacts/v1.17/m.html · T-91 대기').logged).toEqual([])
    expect(qcStop('T-93 결과: docs/p/artifacts/v1.17/m.html\n\nT-91 · T-92 대기').logged).toEqual([])
    // no id in the paragraph: non-eligible ids elsewhere do not count, eligible ones do
    expect(qcStop('결과: docs/p/artifacts/v1.17/m.html\n\nT-93 · T-91 대기').logged).toEqual([expect.stringMatching(/k2=notify T-91:m\.html$/)])
    expect(qcStop('결과: docs/p/artifacts/v1.17/m.html\n\nT-91 대기').logged).toEqual([expect.stringMatching(/k2=notify T-91:m\.html$/)])
    expect(qcStop('결과: docs/p/artifacts/v1.17/m.html\n\nT-91 · T-92 대기').logged).toEqual([])
    expect(qcStop('결과: docs/p/artifacts/v1.17/m.html\n\nT-93 대기').logged).toEqual([])
  })

  test('file pattern: nested dirs, no version dir, %20 names; a whole-name match only', () => {
    putTicket('T-94', simple('T-94', 'decision', '\n## evidence\n\n- [old-m.html](docs/p/artifacts/v1.17/old-m.html)\n- [a b.png](<docs/p/artifacts/v1.17/a b.png>)\n'))
    expect(qcStop('T-94: docs/p/artifacts/v1.14/x/approved.png').logged).toEqual([expect.stringMatching(/k2=notify T-94:approved\.png$/)])
    expect(qcStop('T-94: docs/p/artifacts/plain.html').logged).toEqual([expect.stringMatching(/k2=notify T-94:plain\.html$/)])
    expect(qcStop('T-94: [c](file:///r/docs/p/artifacts/v1.17/c%20d.html)').logged).toEqual([expect.stringMatching(/k2=notify T-94:c%20d\.html$/)])
    expect(qcStop('T-94: [a](file:///r/docs/p/artifacts/v1.17/a%20b.png)').logged).toEqual([])
    expect(qcStop('T-94: docs/p/artifacts/v1.17/m.html').logged).toEqual([expect.stringMatching(/k2=notify T-94:m\.html$/)])
    expect(qcStop('T-94: docs/p/artifacts/v1.17/old-m.html').logged).toEqual([])
  })

  const OPT = '\n## options\n\n| a | recommend |\n'
  test('T-1681 case 1: a path-form record in the cited ticket (log included) is a record; every path form counts, a bare name in the log still does not', () => {
    putTicket('T-618', simple('T-618', 'decision', OPT, '- 2026-11-26 PO: artifacts/v0.9/similarity-viz.html (124쌍)'))
    const abs = '[열기](file:///Users/x/dev/ntf-products/community-lunch-bot/docs/community-lunch-bot/artifacts/v0.9/similarity-viz.html)'
    expect(qcStop(`T-618 비슷함 시안: ${abs}`).logged).toEqual([])
    expect(qcStop('T-618 비슷함 시안: docs/community-lunch-bot/artifacts/v0.9/similarity-viz.html').logged).toEqual([])
    expect(qcStop('T-618 비슷함 시안: artifacts/v0.9/similarity-viz.html').logged).toEqual([])
    // a different version dir of the same name is another file
    expect(qcStop('T-618 비슷함 시안: docs/c/artifacts/v0.8/similarity-viz.html').logged).toEqual([expect.stringMatching(/k2=notify T-618:similarity-viz\.html$/)])
  })

  test('T-1681 case 2: the artifact recorded in another ticket of the version (not cited) pairs there and stays silent; unrecorded still notifies the cited one', () => {
    for (const id of ['T-600', 'T-354']) putTicket(id, simple(id, 'impl'))
    putTicket('T-628', simple('T-628', 'decision', OPT))
    putTicket('T-629', simple('T-629', 'design', '\n→ 결과: docs/community-lunch-bot/artifacts/v0.9/screen-set.html\n3. v0.8 (`artifacts/v0.8/old-set.html`)\n'))
    const reply = (f: string) => `T-600 · T-354 · 이전 결정은 닫혔어요.\n\nT-628 화면 세트: [열기](file:///Users/x/docs/community-lunch-bot/artifacts/${f})`
    expect(qcStop(reply('v0.9/screen-set.html')).logged).toEqual([])
    // recorded for another version dir only → not a record of this file
    expect(qcStop(reply('v0.8/screen-set.html')).logged).toEqual([expect.stringMatching(/k2=notify T-628:screen-set\.html$/)])
    expect(qcStop(reply('v0.9/unrecorded-set.html')).logged).toEqual([expect.stringMatching(/k2=notify T-628:unrecorded-set\.html$/)])
  })
})

// ── K1 ──────────────────────────────────────────────────────────────────────
function worker(aid: string, ctx: Record<string, unknown>): string {
  const parent = path.join(sb, 'parent.jsonl')
  fs.writeFileSync(parent, '')
  const dir = path.join(sb, 'parent', 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `agent-${aid}.jsonl`), JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(ctx)}\n\ndo` } }) + '\n')
  return parent
}
const designerEnv = (files: string[]) => JSON.stringify({ persona: 'designer', task: 't', summary: 's', confidence: 0.9, files_written: files })
function handback(aid: string, parent: string, message: string, agentType = 'prdt-designer'): string {
  const r = spawnSync('bash', [RC], { cwd: SCRATCH_CWD, encoding: 'utf8', env: { ...process.env, PRDT_HOME: prdtHome }, input: JSON.stringify({
    hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', agent_id: aid, agent_type: agentType, cwd: proj,
    session_id: 'parent', transcript_path: parent, tool_input: { message } }) })
  expect(r.status).toBe(0)
  return r.stdout
}
function subStop(aid: string, parent: string, last: string, refire: boolean): string {
  return spawnSync('bash', [RC], { cwd: SCRATCH_CWD, encoding: 'utf8', env: { ...process.env, PRDT_HOME: prdtHome }, input: JSON.stringify({
    hook_event_name: 'SubagentStop', agent_id: aid, agent_type: 'prdt-designer', cwd: proj, session_id: 'parent',
    transcript_path: parent, last_assistant_message: last, stop_hook_active: refire }) }).stdout
}

describe.skipIf(!PY)('T-1424 K1 — a designer artifact absent from its ticket refuses the return once', () => {
  const ART = 'docs/p/artifacts/v1.17/mock-a.html'
  test('refused once naming file and place; the retry passes; linked → silent', () => {
    putTicket('T-911', simple('T-911', 'decision', '', '- 2026-11-20 PO: mock-a.html'))
    const parent = worker('k1a', { slug: 's', dispatch_id: 'd-v117-t911-des1' })
    const out = handback('k1a', parent, designerEnv([ART, 'docs/p/artifacts/v1.17/notes.md']))
    const reason = JSON.parse(out).hookSpecificOutput.permissionDecisionReason as string
    expect(reason).toContain('mock-a.html')
    expect(reason).toContain('T-911')
    expect(reason).toContain('### 시안')
    expect(reason).not.toContain('notes.md')
    expect(handback('k1a', parent, designerEnv([ART]))).toBe('')
    putTicket('T-911', simple('T-911', 'decision', '\n## evidence\n\n### 시안\n\n- [mock-a.html](docs/p/artifacts/v1.17/mock-a.html)\n'))
    const p2 = worker('k1b', { slug: 's', ticket: 'T-911', dispatch_id: 'd-x' })
    expect(handback('k1b', p2, designerEnv([ART]))).toBe('')
  })

  test('silent: ticket unknown, file outside artifacts, not a designer', () => {
    putTicket('T-912', simple('T-912', 'decision'))
    expect(handback('k1c', worker('k1c', { slug: 's', dispatch_id: 'd-none' }), designerEnv([ART]))).toBe('')
    expect(handback('k1d', worker('k1d', { slug: 's', ticket: 'T-999' }), designerEnv([ART]))).toBe('')
    expect(handback('k1e', worker('k1e', { slug: 's', ticket: 'T-912' }), designerEnv(['src/mock-a.html', 'docs/p/design.png']))).toBe('')
    const dev = JSON.stringify({ persona: 'developer', task: 't', summary: 's', confidence: 0.9, files_written: [ART] })
    expect(handback('k1f', worker('k1f', { slug: 's', ticket: 'T-912' }), dev, 'prdt-developer')).toBe('')
  })

  test('one refusal per return overall: an envelope refusal then K1 → passes; a K1 refusal then an envelope violation → passes', () => {
    putTicket('T-914', simple('T-914', 'decision'))
    const bad = JSON.stringify({ persona: 'designer', task: 't', summary: 's', files_written: [ART] })   // no confidence
    const p1 = worker('k1h', { slug: 's', ticket: 'T-914' })
    expect(JSON.parse(handback('k1h', p1, bad)).hookSpecificOutput.permissionDecisionReason).toContain('confidence')
    expect(handback('k1h', p1, designerEnv([ART]))).toBe('')
    const p2 = worker('k1i', { slug: 's', ticket: 'T-914' })
    expect(JSON.parse(handback('k1i', p2, designerEnv([ART]))).hookSpecificOutput.permissionDecisionReason).toContain('mock-a.html')
    expect(handback('k1i', p2, bad)).toBe('')
  })

  test('a retry after an envelope refusal that still misses a link passes and is logged as a K1 miss', () => {
    putTicket('T-916', simple('T-916', 'decision'))
    const rows = (aid: string) => fs.readFileSync(path.join(proj, '.prdt', '.return-gate.jsonl'), 'utf8').trim().split('\n')
      .map(l => JSON.parse(l)).filter(r => r.agent_id === aid).map(r => [r.outcome, r.codes.join(',')])
    const bad = JSON.stringify({ persona: 'designer', task: 't', summary: 's', files_written: [ART] })   // no confidence
    const p = worker('k1n', { slug: 's', ticket: 'T-916' })
    expect(JSON.parse(handback('k1n', p, bad)).hookSpecificOutput.permissionDecisionReason).toContain('confidence')
    expect(handback('k1n', p, designerEnv([ART]))).toBe('')
    expect(rows('k1n')).toEqual([['blocked', 'missing-key:confidence'], ['repaired', 'missing-key:confidence'], ['missed', 'artifact-not-in-ticket']])
    // the retry links the file → no miss row
    const q = worker('k1o', { slug: 's', ticket: 'T-916' })
    handback('k1o', q, bad)
    putTicket('T-916', simple('T-916', 'decision', '\n## evidence\n\n### 시안\n\n- [mock-a.html](docs/p/artifacts/v1.17/mock-a.html)\n'))
    expect(handback('k1o', q, designerEnv([ART]))).toBe('')
    expect(rows('k1o').map(r => r[0])).toEqual(['blocked', 'repaired'])
  })

  test('whole file name only; silent on refused or needs_info returns', () => {
    putTicket('T-915', simple('T-915', 'decision', '\n## evidence\n\n### 시안\n\n- [old](docs/p/artifacts/v1.17/old-qa-probe-mock.html)\n'))
    const probe = 'docs/p/artifacts/v1.17/qa-probe-mock.html'
    const out = handback('k1j', worker('k1j', { slug: 's', ticket: 'T-915' }), designerEnv([probe]))
    expect(JSON.parse(out).hookSpecificOutput.permissionDecisionReason).toContain('qa-probe-mock.html')
    const env = (extra: Record<string, unknown>) => JSON.stringify({ persona: 'designer', task: 't', summary: 's', confidence: 0.5, files_written: [probe], ...extra })
    expect(handback('k1k', worker('k1k', { slug: 's', ticket: 'T-915' }), env({ refused: true }))).toBe('')
    expect(handback('k1l', worker('k1l', { slug: 's', ticket: 'T-915' }), env({ needs_info: true, next_question: 'q?' }))).toBe('')
    expect(handback('k1m', worker('k1m', { slug: 's', ticket: 'T-915' }), designerEnv(['docs/p/artifacts/v1.17/old-qa-probe-mock.html']))).toBe('')
  })

  test('a return that did not hand back: SubagentStop blocks once, the re-fire passes', () => {
    putTicket('T-913', simple('T-913', 'decision'))
    const parent = worker('k1g', { slug: 's', ticket: 'T-913' })
    expect(JSON.parse(subStop('k1g', parent, designerEnv([ART]), false)).reason).toContain('mock-a.html')
    expect(subStop('k1g', parent, designerEnv([ART]), true)).toBe('')
  })
})

// ── K3 ──────────────────────────────────────────────────────────────────────
function k3(cases: Record<string, string>, files: string[] = []): Record<string, [string[], string[]]> {
  const root = path.join(sb, 'k3')
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), 'x') }
  const py = `
import importlib.machinery, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_k3", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
out = {}
for k, text in json.loads(sys.stdin.read()).items():
    fm, _ = cli.parse_frontmatter_text(text)
    _h, body = cli.split_ticket_header_body(text)
    out[k] = cli.ticket_context_report(Path(${JSON.stringify(root)}), fm, body, Path(${JSON.stringify(root)}) / "docs/tickets/v1/T-1.md")
print(json.dumps(out))
`
  return JSON.parse(execFileSync('python3', ['-c', py], { cwd: SCRATCH_CWD, input: JSON.stringify(cases), encoding: 'utf8', timeout: 30_000 }))
}
const tk = (fm: string, body: string, created = '2026-11-24') => `---\nid: T-1\n${fm}\ncreated: ${created}\n---\n\n${body}`

describe.skipIf(!PY)('T-1424 K3 — exact-visible ticket context rules', () => {
  test('each rule fires on its case and stays silent on the compliant twin', () => {
    const r = k3({
      aBad: tk('type: decision\nstatus: open', '## problem\n\nx\n\n## evidence\n\n### 본문\n\n**1. a**\n1-1. b\n'),
      aOk: tk('type: decision\nstatus: open', '## problem\n\nx\n\n## evidence\n\n### 본문\n\n[d.md](docs/p/artifacts/v1/d.md) · uncommitted\n'),
      bBad: tk('type: decision\nstatus: open', '## options\n\n| A | [m](docs/p/artifacts/v1/gone.html) |\n'),
      bOk: tk('type: decision\nstatus: open', '## options\n\n| A | [m](docs/p/artifacts/v1/here.html) |\n'),
      cBad: tk('type: impl\nstatus: open\nassignee: developer', '## problem\n\nx\n'),
      cOkSteps: tk('type: impl\nstatus: open\nassignee: developer', '## problem\n\n### 단계\n\n1. a\n'),
      cOkDoc: tk('type: design\nstatus: open', '## problem\n\nsee docs/p/artifacts/v1/plan.md §2\n'),
      cGate: tk('type: ops\nstatus: open\ngate: docs/x.md', '## problem\n\nx\n'),
      cUser: tk('type: ops\nstatus: open\nassignee: user', '## problem\n\nx\n'),
      dBad: tk('type: ops\nstatus: done\nassignee: po', '## problem\n\nx\n\n## outcome\n\ndone\n'),
      dOk: tk('type: ops\nstatus: done\nassignee: po', '## problem\n\n### 단계\n\n1. run\n2. → 결과: docs/p/run.md\n\n## outcome\n\ndone\n'),
      dropped: tk('type: impl\nstatus: dropped', '## problem\n\n### 본문\n\nx\n'),
      cOkDesign: tk('type: impl\nstatus: open\nassignee: developer', '## problem\n\nsee [x](docs/productune/design/x.md) §3\n'),
      cOkFeature: tk('type: impl\nstatus: open\nassignee: developer', '## related\n\n§1 of docs/_shared/features/x.md\n'),
      cNoSection: tk('type: impl\nstatus: open\nassignee: developer', '## problem\n\nsee docs/productune/design/x.md\n'),
    }, ['docs/p/artifacts/v1/here.html', 'docs/p/artifacts/v1/d.md'])
    expect(r.aBad[0].join('|')).toMatch(/no file link.*\|.*no state/)
    expect(r.aOk).toEqual([[], []])
    expect(r.bBad[0]).toEqual([expect.stringContaining('gone.html')])
    expect(r.bOk).toEqual([[], []])
    expect(r.cBad).toEqual([[], [expect.stringMatching(/^advisory: .*K3-c/)]])
    for (const k of ['cOkSteps', 'cOkDoc', 'cGate', 'cUser', 'dOk', 'dropped']) expect(r[k], k).toEqual([[], []])
    expect(r.dBad[0]).toEqual([expect.stringContaining('K3-d')])
    for (const k of ['cOkDesign', 'cOkFeature']) expect(r[k], k).toEqual([[], []])
    expect(r.cNoSection[1]).toEqual([expect.stringContaining('K3-c')])
  })

  test('K3-a · b · d bind tickets created or closed on/after K3_LANDING_DATE; older ones get advisories only', () => {
    const r = k3({
      aOld: tk('type: decision\nstatus: open', '## problem\n\nx\n\n## evidence\n\n### 본문\n\n**1. a**\n', '2026-11-20'),
      bOld: tk('type: decision\nstatus: done\nclosed: 2026-11-21', '## options\n\n| A | [m](docs/p/artifacts/v1/gone.html) |\n\n## outcome\n\nA\n', '2026-11-20'),
      dOld: tk('type: ops\nstatus: done\nassignee: po\nclosed: 2026-11-23', '## problem\n\nx\n\n## outcome\n\ndone\n', '2026-11-20'),
      dOldClosedNew: tk('type: ops\nstatus: done\nassignee: po\nclosed: 2026-11-24', '## problem\n\nx\n\n## outcome\n\ndone\n', '2026-11-20'),
    })
    expect(r.aOld[0]).toEqual([])
    expect(r.aOld[1]).toEqual([expect.stringMatching(/^advisory: .*K3-a/), expect.stringMatching(/^advisory: .*K3-a/)])
    expect(r.bOld).toEqual([[], [expect.stringMatching(/^advisory: .*gone\.html.*K3-b/)]])
    expect(r.dOld).toEqual([[], [expect.stringMatching(/^advisory: .*K3-d/)]])
    expect(r.dOldClosedNew[0]).toEqual([expect.stringContaining('K3-d')])
  })
})
