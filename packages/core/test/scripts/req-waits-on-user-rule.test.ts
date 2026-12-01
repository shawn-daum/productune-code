/**
 * req-waits-on-user-rule.test.ts — T-1583.
 *
 * One rule decides whether an open ticket waits on the user NOW (user-confirmed 2026-11-20):
 * open · assignee user (or a T-1491 options fork) · not a decision · every dep closed.
 * `prdt_lanes.waits_on_user_now` (python) and `waitsOnUserNow` (viewer JS twin) hold it; the lane
 * `request` blocker, the statusline `request` row, the PO's per-turn `[prdt state] … req=` and the
 * viewer 요청사항 list (`homeWaitLists`), the schedule state `waiting-user`, `prdt tickets --waiting` and the
 * viewer graph `waits` mark all read it. A ticket is on all of them or on none.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, afterEach } from 'vitest'
import { waitsOnUserNow, buildHomeGraph } from '../../../viewer/lib/home-graph.mjs'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const STATUSLINE_SH = path.join(SCRIPTS, 'statusline-prdt.sh')
const PROMPT_HOOK = path.join(SCRIPTS, 'hooks', 'prdt-user-prompt.sh')
const COLLECT = path.resolve(CORE_ROOT, '..', 'viewer', 'lib', 'collect.mjs')
const RENDER = path.resolve(CORE_ROOT, '..', 'viewer', 'lib', 'render.mjs')
const VERSION = 'v9.8'

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })

function ticket(id: string, o: { status?: string; assignee?: string; deps?: string[]; type?: string } = {}): string {
  const deps = o.deps ? `deps: [${o.deps.join(', ')}]\n` : ''
  return `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: ${o.type ?? 'impl'}\nstatus: ${o.status ?? 'open'}\n` +
    `assignee: ${o.assignee ?? 'developer'}\n${deps}created: 2026-01-01\n---\n\nbody\n`
}
function put(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
function makeProject(): string {
  const r = fs.realpathSync(tmpDir('prdt-t1583-'))
  roots.push(r)
  put(r, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: VERSION, current_task: null }))
  put(r, '.prdt/config.json', JSON.stringify({ slug: 'pa' }))
  put(r, 'docs/pa/prd/PRD.md', `# PRD\n\n## ${VERSION} — r\n\n#### a — x\n\nx\n`)
  fs.mkdirSync(path.join(r, 'docs', '_shared'), { recursive: true })
  fs.mkdirSync(path.join(r, 'home'), { recursive: true })
  return r
}

/** The ids each surface names as waiting on the user (`request`), sorted. */
function laneRequests(root: string): string[] {
  const out = execFileSync('python3', [PRDT_CLI, 'schedule', '--json'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(root, 'home'), PRDT_LANG: 'en' },
  })
  return JSON.parse(out).lanes.flatMap((l: any) => l.blockers.filter((b: any) => b.kind === 'request').map((b: any) => b.id)).sort()
}
function statusline(root: string): { lane: string[]; req: string[] } {
  const out = execFileSync('bash', [STATUSLINE_SH], { input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8', env: { ...process.env, PRDT_LANG: 'en' } })
  const lane = [...out.matchAll(/(T-\d+)\(request\)/g)].map((m) => m[1]).sort()
  const row = /^decision .* \| request (.*)$/m.exec(out)
  const req = row && row[1].trim() !== '0' ? [...row[1].matchAll(/T-\d+/g)].map((m) => m[0]).sort() : []
  return { lane, req }
}
function hookReq(root: string): string[] {
  const out = execFileSync('bash', [PROMPT_HOOK], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 't1583', cwd: root, prompt: 'hi' }),
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(root, 'home') },
  })
  const line = (JSON.parse(out).hookSpecificOutput.additionalContext as string).split('\n').find((l) => l.startsWith('[prdt state] ')) as string
  const v = / · req=(\S+)$/.exec(line)![1]
  return v === 'none' ? [] : v.split(',').sort()
}
function viewerReq(root: string): string[] {
  const code = `import { collectAll } from ${JSON.stringify(COLLECT)}\nimport { homeWaitLists } from ${JSON.stringify(RENDER)}\n` +
    `const d = collectAll(${JSON.stringify(root)})\nconsole.log(JSON.stringify(homeWaitLists(d).req.map((f) => f.id)))`
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim()).sort()
}
function cli(root: string, args: string[]): string {
  return execFileSync('python3', [PRDT_CLI, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(root, 'home'), PRDT_LANG: 'en' },
  })
}
function scheduleWaiting(root: string): string[] {
  return JSON.parse(cli(root, ['schedule', '--json'])).rows.filter((x: any) => x.state === 'waiting-user').map((x: any) => x.id).sort()
}
function ticketsWaiting(root: string): string[] {
  return [...cli(root, ['tickets', '--waiting']).matchAll(/^\s*(T-\d+)\b/gm)].map((m) => m[1]).sort()
}
function graphWaits(root: string): string[] {
  const code = `import { collectAll } from ${JSON.stringify(COLLECT)}\n` +
    `const d = collectAll(${JSON.stringify(root)})\nconsole.log(JSON.stringify(d.tickets.included))`
  const included = JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim())
  return buildHomeGraph({ tickets: included.filter((t: any) => t.bucket === VERSION) }).nodes.filter((n: any) => n.waits).map((n: any) => n.id).sort()
}
function surfaces(root: string) {
  const s = statusline(root)
  return { lane: laneRequests(root), statuslineLane: s.lane, statuslineReq: s.req, hookReq: hookReq(root), viewerReq: viewerReq(root),
    scheduleState: scheduleWaiting(root), ticketsWaiting: ticketsWaiting(root), graphWaits: graphWaits(root) }
}
const every = (ids: string[]) => ({ lane: ids, statuslineLane: ids, statuslineReq: ids, hookReq: ids, viewerReq: ids,
  scheduleState: ids, ticketsWaiting: ids, graphWaits: ids })

describe.skipIf(!PYTHON3)('one waiting-on-the-user rule on every surface (T-1583)', () => {
  test('a user ticket with an open dep is on no surface; once the dep closes it is on all of them', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1'))
    put(r, `docs/pa/tickets/${VERSION}/T-2.md`, ticket('T-2', { assignee: 'user', deps: ['T-1'] }))
    expect(surfaces(r)).toEqual(every([]))
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { status: 'done' }))
    expect(surfaces(r)).toEqual(every(['T-2']))
  })

  test('a dropped dep is closed; a dep in backlog never blocks', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { status: 'dropped' }))
    put(r, 'docs/pa/tickets/backlog/T-3.md', ticket('T-3'))
    put(r, `docs/pa/tickets/${VERSION}/T-2.md`, ticket('T-2', { assignee: 'user', deps: ['T-1', 'T-3'] }))
    expect(surfaces(r)).toEqual(every(['T-2']))
  })

  test('a previous-version user ticket with an open dep is in no wait list (the viewer reads its deps too)', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1'))
    put(r, 'docs/pa/tickets/v9.7/T-5.md', ticket('T-5', { assignee: 'user', deps: ['T-1'] }))
    const s = statusline(r)
    expect([s.req, hookReq(r), viewerReq(r)]).toEqual([[], [], []])
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { status: 'done' }))
    expect([statusline(r).req, hookReq(r), viewerReq(r)]).toEqual([['T-5'], ['T-5'], ['T-5']])
  })

  test('python waits_on_user_now and JS waitsOnUserNow agree on every case', () => {
    const cases: Array<[string, string, string[], string[], boolean]> = []
    for (const type of ['impl', 'decision', 'design'])
      for (const assignee of ['user', 'developer'])
        for (const [deps, open] of [[[], []], [['T-1'], ['T-1']], [['T-1'], []], [['T-1', 'T-2'], ['T-2']]] as Array<[string[], string[]]>)
          for (const opt of [false, true]) cases.push([type, assignee, deps, open, opt])
    const code = 'import sys,json\nsys.path.insert(0,sys.argv[1])\nimport prdt_lanes as m\n' +
      'print(json.dumps([m.waits_on_user_now(t,a,d,lambda x,o=o:x in o,lambda w=w:w) for t,a,d,o,w in json.loads(sys.argv[2])]))'
    const py = JSON.parse(execFileSync('python3', ['-I', '-c', code, SCRIPTS, JSON.stringify(cases)], { encoding: 'utf8' }))
    const js = cases.map(([type, assignee, deps, open, opt]) => waitsOnUserNow({ type, assignee, deps, depOpen: (d: string) => open.includes(d), optionsWait: () => opt }))
    expect(py).toEqual(js)
    expect(js.filter(Boolean).length).toBeGreaterThan(0)
  })
})
