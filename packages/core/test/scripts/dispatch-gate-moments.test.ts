/**
 * prdt-dispatch-gate.sh — T-1555 (T-1207 M5): the `dispatch` / `rule-text`
 * moment backstops.
 *
 * Contract under test:
 * - OFF until the moment file is installed: with no `discipline/moments/*.md`
 *   every output is the one a home without moments gives (the byte-identity
 *   guard against today's gate is the replay in the T-1555 handback; here the
 *   same payloads are compared across both homes).
 * - A: `dispatch.md` installed, a `prdt-*` dispatch with no `dispatch` mark this
 *   session → ONE deny carrying the frame (sections hot for po left out) and the
 *   dispatched persona's menu; the gate marks the moment, so the retry passes. A
 *   mark the gate cannot write → no deny (never a loop).
 * - B: `rule-text.md` installed, a `prdt-designer` dispatch on a rule-text
 *   ticket with no user quote under `### 확인` → deny.
 * - C: an explicit model below the persona's menu floor for its `change_meta` is
 *   raised with `updatedInput`; the session's last user `/model` naming the
 *   requested model wins; no model → untouched.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-dispatch-gate.sh')

function tmp(prefix: string): string {
  return fs.realpathSync(tmpDir(prefix))
}

const DISPATCH_MD = `---
moment: dispatch
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "Bash \`prdt tickets new\`"
hot_for: {shared: [designer, developer, qa], pohot: [po]}
---
## Think
- THINK-LINE dispatch

## Pohot
- HOT-FOR-PO-LINE

## Shared
- SHARED-LINE dispatch
`
const RULE_MD = `---
moment: rule-text
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
---
## Skill
- RULE-LINE
`

// Caps far over anything a host reaches, so the resource cap never decides here.
const CAPS = { load_ratio: 100000, mem_free_pct_min: 0, inflight_max: 100000, suites_max: 100000, vms_max: 100000 }

/** A PRDT_HOME with the repo discipline and the given moment files. */
function makeHome(moments: Record<string, string>): string {
  const home = tmp('prdt-t1555-home-')
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(home, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(home, 'doctrine.md'))   // the registry (--plan) needs it
  fs.rmSync(path.join(home, 'discipline', 'moments'), { recursive: true, force: true })
  if (Object.keys(moments).length) {
    fs.mkdirSync(path.join(home, 'discipline', 'moments'), { recursive: true })
    for (const [n, t] of Object.entries(moments)) fs.writeFileSync(path.join(home, 'discipline', 'moments', n), t)
  }
  fs.writeFileSync(path.join(home, 'dispatch-caps.json'), JSON.stringify(CAPS))
  return home
}

function makeProject(files: Record<string, string> = {}): string {
  const root = tmp('prdt-t1555-proj-')
  fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
  return root
}

function mark(home: string, sid: string): void {
  fs.mkdirSync(path.join(home, 'run', 'moments', sid), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(home, 'run', 'moments', sid, 'dispatch'), 'x\n')
}

const PRD = 'docs/productune/prd/PRD.md#v1.17'

interface Ev {
  cwd: string
  sid?: string
  sub?: string
  model?: string
  risk?: string[]
  files?: string[]
  slug?: string
  extra?: string
  agentType?: string
  noCtx?: boolean
  acc?: unknown
  goal?: string
  ticket?: string
}

function event(o: Ev): string {
  const ctx = {
    slug: o.slug ?? 'some-slug', goal: o.goal ?? 'g', acceptance: o.acc ?? 'a', wiki_refs: [], user_lang: 'ko', prd_path: PRD,
    ...(o.ticket ? { ticket: o.ticket } : {}),
    change_meta: { files: o.files ?? ['src/a.ts'], user_facing: false, risk_flags: o.risk ?? [], stage: 'build' },
    dispatch_id: 'd-t1555-01',
  }
  return JSON.stringify({
    session_id: o.sid ?? 'sess-t1555',
    transcript_path: path.join(o.cwd, 'transcript.jsonl'),
    cwd: o.cwd,
    ...(o.agentType ? { agent_id: 'a1', agent_type: o.agentType } : {}),
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_input: {
      description: 'd',
      prompt: o.noCtx ? 'just do it' : `[ctx] ${JSON.stringify(ctx)}\n\nWHAT · WHY${o.extra ?? ''}`,
      subagent_type: o.sub ?? 'prdt-developer',
      ...(o.model ? { model: o.model } : {}),
    },
    tool_use_id: 'toolu_t1555',
  })
}

function run(home: string, o: Ev): string {
  const res = spawnSync('bash', [HOOK], { input: event(o), encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
  expect(res.stderr).toBe('')
  expect(res.status).toBe(0)
  return res.stdout
}

function hso(out: string): any {
  return out === '' ? {} : JSON.parse(out).hookSpecificOutput
}

describe('T-1555: no moment file installed — the gate decides as before', () => {
  test('every M5 trigger shape gives the same output as a home without the moments dir', () => {
    const bare = makeHome({})
    const other = makeHome({})
    fs.mkdirSync(path.join(other, 'discipline', 'moments'))   // an empty moments dir is "none installed" too
    const proj = makeProject()
    const shapes: Ev[] = [
      { cwd: proj, model: 'haiku' },
      { cwd: proj, model: 'sonnet', risk: ['auth'] },
      { cwd: proj, sub: 'prdt-qa', model: 'haiku', risk: ['x'] },
      { cwd: proj, sub: 'prdt-designer', model: 'sonnet', files: ['discipline/po/habit.md'] },
      { cwd: proj, sub: 'Explore' },
    ]
    for (const s of shapes) {
      const a = hso(run(bare, s))
      expect(a.permissionDecision, JSON.stringify(s)).toBeUndefined()
      expect(a.updatedInput?.model ?? null, JSON.stringify(s)).toBe(s.sub === 'Explore' ? 'sonnet' : null)
      expect(hso(run(other, s))).toEqual(a)
    }
    expect(hso(run(bare, { cwd: proj, noCtx: true })).permissionDecisionReason).toContain('no `[ctx]` line')
    expect(fs.existsSync(path.join(bare, 'run', 'moments'))).toBe(false)
  })
})

describe('T-1555 A: the `dispatch` frame, once per session', () => {
  test('first prdt dispatch is denied with the frame + persona menu; the retry passes', () => {
    const home = makeHome({ 'dispatch.md': DISPATCH_MD })
    const proj = makeProject()
    const first = hso(run(home, { cwd: proj, sid: 's-a1', model: 'opus' }))
    expect(first.permissionDecision).toBe('deny')
    const r = first.permissionDecisionReason as string
    expect(r).toContain('[prdt dispatch gate] DENIED')
    expect(r).toContain('THINK-LINE dispatch')
    expect(r).toContain('SHARED-LINE dispatch')
    expect(r).not.toContain('HOT-FOR-PO-LINE')       // already in the PO session start
    expect(r).toContain('prdt-developer playbook menu')
    expect(r).toContain('| plan-first |')
    expect(r).not.toContain('moment: dispatch')       // frontmatter stays out
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-a1', 'dispatch'))).toBe(true)
    expect(hso(run(home, { cwd: proj, sid: 's-a1', model: 'opus' })).permissionDecision).toBeUndefined()
    // another session gets its own deny; a qa dispatch gets the qa menu
    const qa = hso(run(home, { cwd: proj, sid: 's-a2', sub: 'prdt-qa', model: 'opus' }))
    expect(qa.permissionDecisionReason).toContain('prdt-qa playbook menu')
  })

  test('a marked session (early moment fired) is never denied', () => {
    const home = makeHome({ 'dispatch.md': DISPATCH_MD })
    mark(home, 's-a3')
    expect(hso(run(home, { cwd: makeProject(), sid: 's-a3', model: 'opus' })).permissionDecision).toBeUndefined()
  })

  test('non-prdt dispatches, unusable session ids and unwritable marks never get the deny', () => {
    const home = makeHome({ 'dispatch.md': DISPATCH_MD })
    const proj = makeProject()
    expect(hso(run(home, { cwd: proj, sid: 's-a4', sub: 'Explore' })).permissionDecision).toBeUndefined()
    expect(hso(run(home, { cwd: proj, sid: 'bad sid/..', model: 'opus' })).permissionDecision).toBeUndefined()
    // run/moments/<sid> is a symlink: the mark cannot be written → fail open
    const elsewhere = tmp('prdt-t1555-elsewhere-')
    fs.mkdirSync(path.join(home, 'run', 'moments'), { recursive: true })
    fs.symlinkSync(elsewhere, path.join(home, 'run', 'moments', 's-a5'))
    expect(hso(run(home, { cwd: proj, sid: 's-a5', model: 'opus' })).permissionDecision).toBeUndefined()
    expect(fs.readdirSync(elsewhere)).toEqual([])
  })

  test('a malformed `[ctx]` keeps its own deny and leaves no mark', () => {
    const home = makeHome({ 'dispatch.md': DISPATCH_MD })
    const d = hso(run(home, { cwd: makeProject(), sid: 's-a6', noCtx: true }))
    expect(d.permissionDecisionReason).toContain('no `[ctx]` line')
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-a6', 'dispatch'))).toBe(false)
  })

  test('a moment file with no frontmatter is no frame: no deny, no mark', () => {
    const home = makeHome({ 'dispatch.md': '## Think\n- x\n' })
    expect(hso(run(home, { cwd: makeProject(), sid: 's-a7', model: 'opus' })).permissionDecision).toBeUndefined()
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-a7', 'dispatch'))).toBe(false)
  })
})

describe('T-1555 round 2: a moment file the registry reads with errors makes no new decision', () => {
  test('dispatch.md with a frontmatter error: no frame deny, no raise; rule-text.md likewise', () => {
    const broken = DISPATCH_MD.replace('moment: dispatch', 'moment: dispatcher')
    const home = makeHome({ 'dispatch.md': broken, 'rule-text.md': RULE_MD.replace('hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh\n', '') })
    const proj = makeProject({ 'docs/productune/tickets/v1.17/T-9002.md':
      ['---', 'id: T-9002', 'slug: rt-broken', 'type: design', 'status: open', 'feature: discipline', '---', '', '## problem', '', '- x', ''].join('\n') })
    const h = hso(run(home, { cwd: proj, sid: 's-r2', model: 'haiku', risk: ['x'], slug: 'rt-broken' }))
    expect(h.permissionDecision).toBeUndefined()
    expect(h.updatedInput).toBeUndefined()
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-r2', 'dispatch'))).toBe(false)
    const d = hso(run(home, { cwd: proj, sid: 's-r2', sub: 'prdt-designer', model: 'opus', slug: 'rt-broken', extra: '\nTicket: T-9002' }))
    expect(d.permissionDecision).toBeUndefined()
  })
})

describe('T-1555 C: a model below the menu floor is raised with updatedInput', () => {
  const home = makeHome({ 'dispatch.md': DISPATCH_MD })
  const SID = 's-c'
  mark(home, SID)
  const model = (o: Omit<Ev, 'cwd' | 'sid'>, proj = makeProject()) => {
    const h = hso(run(home, { cwd: proj, sid: SID, ...o }))
    expect(h.permissionDecision).toBeUndefined()
    if (h.updatedInput) {
      const ev = JSON.parse(event({ cwd: proj, sid: SID, ...o }))
      expect({ ...h.updatedInput, model: undefined }).toEqual({ ...ev.tool_input, model: undefined })
    }
    return h.updatedInput?.model ?? null
  }

  test('developer: risk_flags → plan-first floor (opus); none → lowest floor (sonnet)', () => {
    expect(model({ model: 'sonnet', risk: ['auth'] })).toBe('opus')
    expect(model({ model: 'haiku', risk: ['auth'] })).toBe('opus')
    expect(model({ model: 'haiku' })).toBe('sonnet')
    expect(model({ model: 'sonnet' })).toBe(null)
    expect(model({ model: 'opus', risk: ['auth'] })).toBe(null)
    expect(model({ model: 'fable' })).toBe(null)
  })

  test('qa: risk_flags → grill (opus); none → smoke haiku, nothing to raise', () => {
    expect(model({ sub: 'prdt-qa', model: 'haiku', risk: ['x'] })).toBe('opus')
    expect(model({ sub: 'prdt-qa', model: 'haiku' })).toBe(null)
  })

  test('designer: rule-text change_meta.files → inject-edit (opus); else sonnet', () => {
    expect(model({ sub: 'prdt-designer', model: 'sonnet', files: ['packages/core/discipline/po/habit.md'] })).toBe('opus')
    expect(model({ sub: 'prdt-designer', model: 'sonnet', files: ['scripts/hooks/prdt-x.sh'] })).toBe('opus')
    expect(model({ sub: 'prdt-designer', model: 'sonnet', files: ['docs/p/prd/PRD.md'] })).toBe(null)
    expect(model({ sub: 'prdt-designer', model: 'haiku' })).toBe('sonnet')
  })

  test('no model is never touched (the tier is not visible to the gate)', () => {
    expect(model({ risk: ['auth'] })).toBe(null)
  })

  test("the session's last user /model naming the requested model wins; another model does not", () => {
    const proj = makeProject()
    const t = path.join(proj, 'transcript.jsonl')
    const line = (m: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: `<local-command-stdout>Set model to \`${m}\` and saved as your default</local-command-stdout>` } })
    fs.writeFileSync(t, [line('Opus 5.5'), line('Sonnet 4.6')].join('\n') + '\n')
    expect(model({ model: 'sonnet', risk: ['auth'] }, proj)).toBe(null)
    expect(model({ model: 'haiku', risk: ['auth'] }, proj)).toBe('opus')
    fs.writeFileSync(t, [line('Sonnet 4.6'), line('Opus 5.5')].join('\n') + '\n')
    expect(model({ model: 'sonnet', risk: ['auth'] }, proj)).toBe('opus')
    // round 2 (QA row 3): later lines QUOTING the marker never hide the real pick
    fs.writeFileSync(t, [line('Opus 5.5'), line('Sonnet 4.6'),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: '<local-command-stdout>Set model to `Haiku`' }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '<local-command-stdout>Set model to `Haiku`' }] } }),
      JSON.stringify({ type: 'user', message: { content: 'hand-back quoting <local-command-stdout>Set model to `Haiku`' } }),
      'not json <local-command-stdout>Set model to `Haiku`'].join('\n') + '\n')
    expect(model({ model: 'sonnet', risk: ['auth'] }, proj)).toBe(null)
    expect(model({ model: 'haiku', risk: ['auth'] }, proj)).toBe('opus')
    // the same text inside an assistant record is not the user's pick
    fs.writeFileSync(t, JSON.stringify({ type: 'assistant', message: { content: '<local-command-stdout>Set model to `Sonnet`' } }) + '\n')
    expect(model({ model: 'sonnet', risk: ['auth'] }, proj)).toBe('opus')
  })

  test('the floor is read from the installed menu; a fable floor raises to opus at most', () => {
    const h2 = makeHome({ 'dispatch.md': DISPATCH_MD })
    mark(h2, SID)
    const menu = path.join(h2, 'discipline', 'developer', 'playbooks', '_index.md')
    fs.writeFileSync(menu, fs.readFileSync(menu, 'utf8').replace(/\| plan-first \|(.*)\| opus\/high \|/, '| plan-first |$1| fable/high |'))
    const h = hso(run(h2, { cwd: makeProject(), sid: SID, model: 'sonnet', risk: ['x'] }))
    expect(h.updatedInput.model).toBe('opus')
    fs.rmSync(menu)
    expect(hso(run(h2, { cwd: makeProject(), sid: SID, model: 'haiku', risk: ['x'] })).updatedInput).toBeUndefined()
  })

  test('the raised tier rides the schedule row', () => {
    const proj = makeProject()
    run(home, { cwd: proj, sid: SID, model: 'haiku', risk: ['x'] })
    const rows = fs.readFileSync(path.join(proj, '.prdt', 'schedule.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.at(-1).model).toBe('opus')
  })

  test('a Hangul warning and the raise travel in one output', () => {
    const proj = makeProject()
    const ev = JSON.parse(event({ cwd: proj, sid: SID, model: 'haiku', risk: ['x'] }))
    ev.tool_input.prompt = ev.tool_input.prompt.replace('"goal":"g"', '"goal":"디스패치 게이트를 고친다"')
    const res = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
    const h = hso(res.stdout)
    expect(h.additionalContext).toContain('Hangul-heavy')
    expect(h.updatedInput.model).toBe('opus')
  })
})

describe('T-1555 B: a rule-text designer dispatch needs `### 확인`', () => {
  const SLUG = 'habit-line-edit'
  const REL = 'docs/productune/tickets/v1.17/T-9001.md'
  const tk = (fm: string, body: string) =>
    ['---', 'id: T-9001', `slug: ${SLUG}`, 'type: design', 'status: open', 'assignee: designer', fm, '---', '', body].join('\n')
  // acceptance names a case (C-001) so the T-1712 case-id deny never decides these
  const NO_CONF = '## problem\n\n- PO: habit 27 줄을 줄인다.\n\n## acceptance\n\n- x (C-001)\n'
  const WITH_CONF = '## problem\n\n### 목적\n\n- *"짧게"*\n\n### 확인\n\n- 션님 *"그 To-Be 로 가"*\n\n## acceptance\n\n- x (C-001)\n'
  const judge = (home: string, file: string, sub = 'prdt-designer', model = 'opus') => {
    const proj = makeProject({ [REL]: file })
    return hso(run(home, { cwd: proj, sid: 's-b', sub, model, slug: SLUG, extra: '\nTicket: T-9001' }))
  }
  const homeR = makeHome({ 'rule-text.md': RULE_MD })

  test('feature: discipline, no `### 확인` quote → denied, naming the ticket', () => {
    const d = judge(homeR, tk('feature: discipline', NO_CONF))
    expect(d.permissionDecision).toBe('deny')
    expect(d.permissionDecisionReason).toContain('T-9001')
    expect(d.permissionDecisionReason).toContain('### 확인')
  })

  test('a body naming a hook script / agent stub / overrides path is rule text too', () => {
    for (const p of ['`packages/core/scripts/hooks/prdt-user-prompt.sh`', '`~/.claude/agents/prdt-po.md`', '`~/.prdt/overrides/po.md`', '`discipline/po/habit.md`']) {
      expect(judge(homeR, tk('feature: viewer', NO_CONF.replace('줄을 줄인다', `${p} 줄을 줄인다`))).permissionDecision, p).toBe('deny')
    }
  })

  test('with a user quote under `### 확인` → passes', () => {
    expect(judge(homeR, tk('feature: discipline', WITH_CONF)).permissionDecision).toBeUndefined()
  })

  test('T-1832 / T-1862: `problem_confirmed: <date>` passes only beside a user quote (목적) and on a day not after today', () => {
    const WHY = NO_CONF.replace('## acceptance', '### 목적\n\n- *"짧게"*\n\n## acceptance')
    expect(judge(homeR, tk('feature: discipline\nproblem_confirmed: 2026-12-16', WHY)).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk('feature: discipline\nproblem_confirmed: 2026-12-16', NO_CONF)).permissionDecision).toBe('deny')
    expect(judge(homeR, tk('feature: discipline\nproblem_confirmed: 2099-01-01', WHY)).permissionDecision).toBe('deny')
    expect(judge(homeR, tk('feature: discipline\nproblem_confirmed: pending', NO_CONF)).permissionDecision).toBe('deny')
  })

  test('not rule text, a developer dispatch, or no rule-text moment file → not judged', () => {
    expect(judge(homeR, tk('feature: viewer', NO_CONF)).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk('feature: discipline', NO_CONF), 'prdt-developer').permissionDecision).toBeUndefined()
    expect(judge(makeHome({}), tk('feature: discipline', NO_CONF)).permissionDecision).toBeUndefined()
  })

  test('with `dispatch` installed too, a rule-text ticket raises a sonnet designer to the inject-edit floor', () => {
    const both = makeHome({ 'rule-text.md': RULE_MD, 'dispatch.md': DISPATCH_MD })
    mark(both, 's-b')
    const h = judge(both, tk('feature: discipline', WITH_CONF), 'prdt-designer', 'sonnet')
    expect(h.permissionDecision).toBeUndefined()
    expect(h.updatedInput.model).toBe('opus')
  })
})

describe('T-1712 D: a rule-text dispatch needs a case-ledger id in its acceptance', () => {
  const SLUG = 'hook-rule-move'
  const REL = 'docs/productune/tickets/v1.18/T-9101.md'
  const tk = (o: { fm?: string; title?: string; problem?: string; acc?: string } = {}) =>
    ['---', 'id: T-9101', `slug: ${SLUG}`, `title: ${o.title ?? 'x'}`, 'type: impl', 'status: open', 'assignee: developer',
      o.fm ?? 'feature: viewer', '---', '', '## problem', '', o.problem ?? '- PO: x', '', '## acceptance', '', o.acc ?? '- behaves', ''].join('\n')
  const homeR = makeHome({ 'rule-text.md': RULE_MD })
  const judge = (home: string, file: string | null, o: Partial<Ev> = {}) => {
    const proj = makeProject(file === null ? {} : { [REL]: file })
    return hso(run(home, { cwd: proj, sid: 's-d', slug: SLUG, extra: file === null ? '' : '\nTicket: T-9101', ...o }))
  }
  const DISC = ['packages/core/discipline/contracts/runtime-writes.md']

  test('injected-text files, no case id in either acceptance → denied, naming the ticket and how to add a case', () => {
    const d = judge(homeR, tk(), { files: DISC })
    expect(d.permissionDecision).toBe('deny')
    const r = d.permissionDecisionReason as string
    expect(r).toContain('T-9101')
    expect(r).toContain('cases/ledger.md')
    expect(r).toContain('C-NNN')
    expect(r).toContain('request.txt')
    expect(r).toContain('grading.md')
  })

  test('every injected-text path shape, and `feature: discipline`, is judged', () => {
    for (const f of ['discipline/po/habit.md', 'packages/core/override-defaults/po.md', '.prdt/overrides/developer.md', 'packages/core/agents/prdt-po.md']) {
      expect(judge(homeR, tk(), { files: [f] }).permissionDecision, f).toBe('deny')
    }
    expect(judge(homeR, tk({ fm: 'feature: discipline' }), { files: ['src/a.ts'] }).permissionDecision).toBe('deny')
  })

  test('a case id in the ticket `## acceptance` or in `[ctx].acceptance` (existing or new) → passes', () => {
    expect(judge(homeR, tk({ acc: '- replay C-001..C-003 hold' }), { files: DISC }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk(), { files: DISC, acc: ['flips C-004 (new case)'] }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk(), { files: DISC, acc: 'C-1234 holds' }).permissionDecision).toBeUndefined()
  })

  test('T-1832: an id only on a superseded acceptance line (`### 이전` · `### superseded`) does not count — with or without prdt_lanes', () => {
    const old = (h: string) => tk({ acc: `- behaves\n\n${h}\n\n- replay C-001 holds` })
    for (const h of ['### 이전', '### superseded (v1)', '### Superseded']) {
      expect(judge(homeR, old(h), { files: DISC }).permissionDecision, h).toBe('deny')
    }
    expect(judge(homeR, tk({ acc: '- a\n\n### 이전\n\n- C-001\n\n### 추가\n\n- flips C-003' }), { files: DISC }).permissionDecision).toBeUndefined()
    // no prdt_lanes beside the hook copy → the awk alone, which skips those slices too
    const root = tmp('prdt-t1832-d-')
    fs.cpSync(path.dirname(HOOK), path.join(root, 'hooks'), { recursive: true })   // the moment registry (session-start --plan) beside it
    expect(fs.existsSync(path.join(root, 'prdt_lanes.py')) || fs.existsSync(path.join(root, 'bin', 'prdt_lanes.py'))).toBe(false)
    const bare = (file: string) => {
      const proj = makeProject({ [REL]: file })
      const res = spawnSync('bash', [path.join(root, 'hooks', 'prdt-dispatch-gate.sh')], {
        input: event({ cwd: proj, sid: 's-d', slug: SLUG, extra: '\nTicket: T-9101', files: DISC }), encoding: 'utf8', env: { ...process.env, PRDT_HOME: homeR } })
      expect(res.stderr).toBe('')
      return hso(res.stdout)
    }
    expect(bare(old('### 이전')).permissionDecision).toBe('deny')
    expect(bare(old('### 이전')).permissionDecisionReason).toBe(judge(homeR, old('### 이전'), { files: DISC }).permissionDecisionReason)
    expect(bare(tk({ acc: '- replay C-001 holds' })).permissionDecision).toBeUndefined()
  })

  test('an id outside `## acceptance`, or not C-NNN shaped, does not count', () => {
    expect(judge(homeR, tk({ problem: '- PO: C-001 이 깨짐' }), { files: DISC }).permissionDecision).toBe('deny')
    for (const a of ['C-01 holds', 'ABC-001 holds', 'C-001x']) {
      expect(judge(homeR, tk(), { files: DISC, acc: a }).permissionDecision, a).toBe('deny')
    }
  })

  test('a hook script moving a named rule source in → judged; a hook script alone (bugfix shape) → not', () => {
    const HOOK = ['packages/core/scripts/hooks/prdt-question-check.sh']
    expect(judge(homeR, tk({ title: 'po.md:3 을 prdt-question-check.sh 로 옮긴다' }), { files: HOOK }).permissionDecision).toBe('deny')
    expect(judge(homeR, tk({ problem: '### 목적\n\n- PO: `~/.prdt/overrides/po.md` 줄을 훅으로' }), { files: HOOK }).permissionDecision).toBe('deny')
    expect(judge(homeR, tk({ acc: '- wording only from discipline/tool-notes/bash.md' }), { files: HOOK }).permissionDecision).toBe('deny')
    expect(judge(homeR, tk({ title: 'worktree guard 가 sed -i 인자를 쓰기 경로로 읽음' }), { files: HOOK }).permissionDecision).toBeUndefined()
  })

  test('round 2: the rule source is read from the ticket only — never [ctx], log, evidence or fences', () => {
    const HOOK = ['packages/core/scripts/hooks/prdt-question-check.sh']
    expect(judge(homeR, tk(), { files: HOOK, goal: 'move the line out of ~/.prdt/overrides/po.md into the hook' }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk(), { files: HOOK, acc: ['wording only from discipline/tool-notes/bash.md'] }).permissionDecision).toBeUndefined()
    const tail = (extra: string) => tk() + extra
    expect(judge(homeR, tail('\n## log\n\n- 2026-12-03 PO: overrides/po.md 확인\n'), { files: HOOK }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tail('\n## evidence\n\n- discipline/po/habit.md\n'), { files: HOOK }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk({ problem: '- x\n\n```\ndiscipline/po/habit.md\n```' }), { files: HOOK }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk({ fm: 'feature: viewer\nprd_item: overrides/x' }), { files: HOOK }).permissionDecision).toBeUndefined()
  })

  test('round 2: `## Acceptance Criteria` · `## acceptance (v2)` hold the case id; CRLF tolerated', () => {
    const t = tk({ acc: '- replay C-001 holds' })
    expect(judge(homeR, t.replace('## acceptance', '## Acceptance Criteria'), { files: DISC }).permissionDecision).toBeUndefined()
    expect(judge(homeR, t.replace('## acceptance', '## acceptance (v2)'), { files: DISC }).permissionDecision).toBeUndefined()
    expect(judge(homeR, t.replace(/\n/g, '\r\n'), { files: DISC }).permissionDecision).toBeUndefined()
    expect(judge(homeR, tk().replace(/\n/g, '\r\n').replace('feature: viewer', 'feature: discipline'), { files: ['src/a.ts'] }).permissionDecision).toBe('deny')
    expect(judge(homeR, t.replace('## acceptance', '## acceptances'), { files: DISC }).permissionDecision).toBe('deny')
  })

  test('round 2: doctrine.md and a bare injected-text dir path are ①', () => {
    for (const f of ['packages/core/doctrine.md', 'packages/core/discipline', 'override-defaults', '.prdt/overrides']) {
      expect(judge(homeR, tk(), { files: [f] }).permissionDecision, f).toBe('deny')
    }
    expect(judge(homeR, tk(), { files: ['packages/core/disciplines.md'] }).permissionDecision).toBeUndefined()
  })

  test('an unrelated impl dispatch, or no rule-text moment file → not judged', () => {
    expect(judge(homeR, tk(), { files: ['packages/core/scripts/prdt_cmd/wiki.py'] }).permissionDecision).toBeUndefined()
    expect(judge(makeHome({}), tk({ fm: 'feature: discipline' }), { files: DISC }).permissionDecision).toBeUndefined()
  })

  test('qa and a confirmed designer dispatch are judged too', () => {
    expect(judge(homeR, tk(), { files: DISC, sub: 'prdt-qa' }).permissionDecision).toBe('deny')
    const conf = tk({ problem: '### 목적\n\n- *"짧게"*\n\n### 확인\n\n- 션님 *"그 To-Be 로 가"*' })
    const d = judge(homeR, conf, { files: DISC, sub: 'prdt-designer' })
    expect(d.permissionDecision).toBe('deny')
    expect(d.permissionDecisionReason).toContain('C-NNN')
  })

  test('no ticket (`ticket: none`) → judged on `[ctx]` alone, naming this dispatch', () => {
    const d = judge(homeR, null, { files: DISC, ticket: 'none' })
    expect(d.permissionDecision).toBe('deny')
    expect(d.permissionDecisionReason).toContain('this dispatch')
    expect(judge(homeR, null, { files: DISC, ticket: 'none', acc: 'C-002' }).permissionDecision).toBeUndefined()
  })
})

describe('T-1413: a dispatch frame whose every section the PO already carries still brings the menu', () => {
  const ALL_HOT = `---
moment: dispatch
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "Bash \`prdt tickets new\`"
hot_for: {think: [po]}
---
## Think
- HOT-FOR-PO-LINE
`
  test('the deny carries the dispatched persona menu rows alone, and marks', () => {
    const home = makeHome({ 'dispatch.md': ALL_HOT })
    const d = hso(run(home, { cwd: makeProject(), sid: 's-t1413a', model: 'opus' }))
    expect(d.permissionDecision).toBe('deny')
    const r = d.permissionDecisionReason as string
    expect(r).toContain('prdt-developer playbook menu:\n| playbook |')
    expect(r).toContain('| plan-first |')
    expect(r).not.toContain('HOT-FOR-PO-LINE')
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-t1413a', 'dispatch'))).toBe(true)
  })
  test('no menu rows and an all-hot body → no frame, no deny, no mark', () => {
    const home = makeHome({ 'dispatch.md': ALL_HOT })
    fs.writeFileSync(path.join(home, 'discipline', 'developer', 'playbooks', '_index.md'), '# no rows\n')
    expect(hso(run(home, { cwd: makeProject(), sid: 's-t1413b', model: 'opus' })).permissionDecision).toBeUndefined()
    expect(fs.existsSync(path.join(home, 'run', 'moments', 's-t1413b', 'dispatch'))).toBe(false)
  })
})
