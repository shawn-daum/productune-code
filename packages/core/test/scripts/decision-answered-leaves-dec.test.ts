/**
 * decision-answered-leaves-dec.test.ts — T-1803.
 *
 * An open `type: decision` ticket whose `## outcome` holds the user's answer is the PO's to apply: it
 * stays `open` but is no longer waiting on the user. Every `dec` reader (statusline, the per-turn
 * `[prdt state] dec=`, the viewer wait list, the schedule `waiting-user` state, the viewer graph `waits`)
 * reads `prdt_lanes.decision_answered` / the JS twin `decisionAnswered`.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, afterEach } from 'vitest'
import { buildHomeGraph, decisionAnswered } from '../../../viewer/lib/home-graph.mjs'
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

function ticket(id: string, o: { status?: string; assignee?: string; deps?: string[]; type?: string; outcome?: string } = {}): string {
  const deps = o.deps ? `deps: [${o.deps.join(', ')}]\n` : ''
  return `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: ${o.type ?? 'impl'}\nstatus: ${o.status ?? 'open'}\n` +
    `assignee: ${o.assignee ?? 'developer'}\n${deps}created: 2026-01-01\n---\n\nbody\n` +
    (o.outcome === undefined ? '' : `\n## outcome\n\n### 결정\n\n${o.outcome}\n\n### 이유\n\n`)
}
function put(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
function makeProject(): string {
  const r = fs.realpathSync(tmpDir('prdt-t1803-'))
  roots.push(r)
  put(r, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: VERSION, current_task: null }))
  put(r, '.prdt/config.json', JSON.stringify({ slug: 'pa' }))
  put(r, 'docs/pa/prd/PRD.md', `# PRD\n\n## ${VERSION} — r\n\n#### a — x\n\nx\n`)
  fs.mkdirSync(path.join(r, 'docs', '_shared'), { recursive: true })
  fs.mkdirSync(path.join(r, 'home'), { recursive: true })
  return r
}

function decStatusline(root: string): string[] {
  const out = execFileSync('bash', [STATUSLINE_SH], { input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8', env: { ...process.env, PRDT_LANG: 'en' } })
  const row = /^decision (.*) \| request /m.exec(out)
  return row ? [...row[1].matchAll(/T-\d+/g)].map((m) => m[0]).sort() : []
}
function hookDec(root: string): string[] {
  const out = execFileSync('bash', [PROMPT_HOOK], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 't1803', cwd: root, prompt: 'hi' }),
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(root, 'home') },
  })
  const line = (JSON.parse(out).hookSpecificOutput.additionalContext as string).split('\n').find((l) => l.startsWith('[prdt state] ')) as string
  const v = / · dec=(\S+) · req=/.exec(line)![1]
  return v === 'none' ? [] : v.split(',').sort()
}
function viewerDec(root: string): string[] {
  const code = `import { collectAll } from ${JSON.stringify(COLLECT)}\nimport { homeWaitLists } from ${JSON.stringify(RENDER)}\n` +
    `const d = collectAll(${JSON.stringify(root)})\nconsole.log(JSON.stringify(homeWaitLists(d).dec.map((f) => f.id)))`
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim()).sort()
}
function scheduleWaiting(root: string): string[] {
  const out = execFileSync('python3', [PRDT_CLI, 'schedule', '--json'], { cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(root, 'home'), PRDT_LANG: 'en' } })
  return JSON.parse(out).rows.filter((x: any) => x.state === 'waiting-user').map((x: any) => x.id).sort()
}
function graphWaits(root: string): string[] {
  const code = `import { collectAll } from ${JSON.stringify(COLLECT)}\n` +
    `const d = collectAll(${JSON.stringify(root)})\nconsole.log(JSON.stringify(d.tickets.included))`
  const included = JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim())
  return buildHomeGraph({ tickets: included.filter((t: any) => t.bucket === VERSION) }).nodes.filter((n: any) => n.waits).map((n: any) => n.id).sort()
}
function surfaces(root: string) {
  return { statusline: decStatusline(root), hook: hookDec(root), viewer: viewerDec(root), schedule: scheduleWaiting(root), graph: graphWaits(root) }
}
const every = (ids: string[]) => ({ statusline: ids, hook: ids, viewer: ids, schedule: ids, graph: ids })

describe.skipIf(!PYTHON3)('an answered open decision leaves dec on every surface (T-1803)', () => {
  test('empty outcome counts; a recorded answer does not, whatever the status stays', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { type: 'decision', assignee: 'user', outcome: '' }))
    put(r, `docs/pa/tickets/${VERSION}/T-2.md`, ticket('T-2', { type: 'decision', assignee: 'user', outcome: '1799 b' }))
    expect(surfaces(r)).toEqual(every(['T-1']))
  })

  test('a done decision never counts; a decision with no outcome section counts', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { type: 'decision', assignee: 'user', status: 'done', outcome: '' }))
    put(r, `docs/pa/tickets/${VERSION}/T-2.md`, ticket('T-2', { type: 'decision', assignee: 'user' }))
    expect(surfaces(r)).toEqual(every(['T-2']))
  })

  test('an answer far below the 2000-byte head still counts as answered', () => {
    const r = makeProject()
    put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', { type: 'decision', assignee: 'user' }).replace('body\n', 'x'.repeat(3000) + '\n') + '\n## outcome\n\n### 결정\n\nB\n')
    expect(surfaces(r)).toEqual(every([]))
  })

  test('python decision_answered and JS decisionAnswered agree', () => {
    const bodies = ['', 'body\n', '## outcome\n\n', '## outcome\n\n### 결정\n\n### 이유\n\n', '## outcome\n\n### 결정\n\nB\n',
      '## outcome\nB\n\n## log\n', '## outcome\n\n### 결정\n\n## log\n\ntext\n', '## options\n\nx\n\n## outcome\n\n- 션님: *"b"*\n']
    const code = 'import sys,json\nsys.path.insert(0,sys.argv[1])\nimport prdt_lanes as m\n' +
      'print(json.dumps([m.decision_answered(b) for b in json.loads(sys.argv[2])]))'
    const py = JSON.parse(execFileSync('python3', ['-I', '-c', code, SCRIPTS, JSON.stringify(bodies)], { encoding: 'utf8' }))
    expect(py).toEqual(bodies.map((b) => decisionAnswered(b)))
    expect(py).toEqual([false, false, false, false, true, true, false, true])
  })
})
