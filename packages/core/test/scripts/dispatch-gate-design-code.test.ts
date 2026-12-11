/**
 * T-1768 — wiki rule #81 moved into prdt-dispatch-gate.sh
 * (docs/productune/artifacts/v1.18/wiki-rule-slots.md row 81): a `prdt-designer`
 * dispatch whose one ticket is `type: design` and whose `[ctx].change_meta.files`
 * are all code paths (none a meta document by the gate's `meta_doc`) is denied
 * before spawn; mixed doc + code, all docs, `type: impl`, a developer dispatch → allowed.
 * The machine the resource cap measures is a PATH shim, never this host.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { describe, test, expect, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-dispatch-gate.sh')
const PRD = 'docs/memo/prd/PRD.md#v1.1'

let proj: string, home: string, bin: string
beforeAll(() => {
  const mk = (p: string) => fs.realpathSync(tmpDir(p))
  proj = mk('t1768-81-proj-'); home = mk('t1768-81-home-'); bin = mk('t1768-81-bin-')
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true })
    fs.writeFileSync(path.join(proj, rel), text)
  }
  w('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.1', current_task: null }))
  w('.prdt/config.json', JSON.stringify({ slug: 'memo', meta: { allowlist: ['docs', '.prdt'] }, code: { dir: 'code' } }))
  const ticket = (id: string, type: string) => w(`docs/memo/tickets/${id}.md`, [
    '---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${type}`, 'status: open', 'assignee: designer', '---', '',
    '## problem', 'The output is a hook change.', '',
  ].join('\n'))
  ticket('T-900', 'design'); ticket('T-901', 'impl'); ticket('T-902', 'Design  # the designer drafts the copy'); ticket('T-903', '"DESIGN"')
  const sh = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  sh('sysctl', [
    'for k in "$@"; do case "$k" in',
    "  vm.loadavg) echo '{ 1.00 1.00 1.00 }';;", "  hw.ncpu) echo 14;;", "  hw.memsize) echo 38654705664;;",
    'esac; done',
  ].join('\n'))
  sh('memory_pressure', "echo 'System-wide memory free percentage: 60%'")
  sh('ps', "echo '/sbin/launchd'")
  sh('lsof', 'true')
})

function dispatch(o: { sub?: string; ticket?: string; files: unknown }): { deny?: string } {
  const ctx = {
    ticket: o.ticket ?? 'T-900', slug: 's-t-900', goal: 'g', acceptance: ['a'], wiki_refs: [], user_lang: 'ko',
    prd_path: PRD, dispatch_id: 'd-t1768-81',
    change_meta: { files: o.files, user_facing: false, risk_flags: [], stage: 'build' },
  }
  const ev = {
    session_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', cwd: proj, hook_event_name: 'PreToolUse', tool_name: 'Agent',
    tool_input: { description: 'd', prompt: `[ctx] ${JSON.stringify(ctx)}\n\nbody`, subagent_type: o.sub ?? 'prdt-designer' },
  }
  const res = spawnSync('bash', [HOOK], {
    input: JSON.stringify(ev), encoding: 'utf8', timeout: subprocessTimeout('hook'),
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PRDT_HOME: home },
  })
  expect(res.stderr).toBe('')
  expect(res.status).toBe(0)
  const h = res.stdout.trim() ? JSON.parse(res.stdout).hookSpecificOutput : {}
  return h.permissionDecision === 'deny' ? { deny: h.permissionDecisionReason } : {}
}

const CODE = ['packages/core/scripts/hooks/prdt-dispatch-gate.sh', 'code/src/a.ts']

describe('#81: a type: design ticket whose output is code goes to the developer', () => {
  test('deny: designer · type design · every file code', () => {
    const d = dispatch({ files: CODE }).deny
    expect(d).toContain('[prdt dispatch gate] DENIED before the worker spawned')
    expect(d).toContain('T-900 is `type: design`')
    expect(d).toContain('`prdt-developer`')
  })
  test('deny: an absolute path under the code checkout', () =>
    expect(dispatch({ files: [path.join(proj, 'code', 'x.sh')] }).deny).toContain('T-900'))
  test.each([
    ['mixed doc + code', { files: [...CODE, 'docs/memo/design.md'] }],
    ['all docs', { files: ['docs/memo/design.md', 'docs/_shared/design.md'] }],
    ['developer persona', { sub: 'prdt-developer', files: CODE }],
    ['type impl', { ticket: 'T-901', files: CODE }],
    ['no files', { files: [] }],
  ])('allow: %s', (_n, o) => expect(dispatch(o as any).deny ?? '').not.toContain('type: design'))
})

describe('#81 QA round 1: designer-owned code, type spelling', () => {
  test.each([
    ['discipline text', ['packages/core/discipline/designer/playbooks/x.md', 'code/src/a.ts']],
    ['project-relative discipline', ['code/packages/core/discipline/tool-notes/bash.md']],
    ['a tokens.css', ['packages/viewer/public/tokens.css', 'packages/viewer/lib/server.mjs']],
    ['render.mjs', ['packages/viewer/lib/render.mjs']],
    ['a skeleton.html', ['packages/core/templates/report/skeleton.html']],
  ])('allow: %s', (_n, files) => expect(dispatch({ files }).deny ?? '').not.toContain('type: design'))
  test('allow: an absolute discipline path', () =>
    expect(dispatch({ files: [path.join(proj, 'code', 'packages', 'core', 'discipline', 'x.md')] }).deny ?? '').not.toContain('type: design'))
  test.each([['T-902'], ['T-903']])('deny: %s spells type design otherwise', (t) =>
    expect(dispatch({ ticket: t, files: CODE }).deny).toContain(`${t} is \`type: design\``))
  test('deny: a near-miss name is still code', () =>
    expect(dispatch({ files: ['packages/viewer/lib/render.mjs.bak', 'src/tokens.css.ts'] }).deny).toContain('T-900'))
})
