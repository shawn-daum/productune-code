/**
 * prdt-wiki-notice.sh + the shared reader scripts/hooks/shared/wiki_notice.py — T-1769.
 *
 * WHY (user 「2-a」, 2026-12-16): the wiki stays on-demand, but some facts are hard to find unless named at the
 * moment of work. A trigger table (docs/_shared/wiki-notice.md, T-1840 「a」) maps moment inputs to wiki chunk
 * addresses; one `[prdt wiki]` line names ≤3 not yet shown this session. Precision over recall.
 *
 * Every run uses a sandbox project, PRDT_HOME and transcripts (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const HOOK = path.join(SCRIPTS, 'hooks', 'prdt-wiki-notice.sh')
const PROMPT_HOOK = path.join(SCRIPTS, 'hooks', 'prdt-user-prompt.sh')
const FRAG = path.join(SCRIPTS, 'hooks', 'shared', 'wiki_notice.py')
const PRDT = path.join(SCRIPTS, 'prdt')
const FX = path.resolve(__dirname, '..', 'fixtures', 'wiki-notice')
const PY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-1'
const AID = 'w1a2'
const HEAD = '[prdt wiki] May bear on this work; Read one only if it does: '

let sb: string, root: string, home: string, parentTp: string

function put(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
const FEATURE_ROW = '| feature | `viewer` | - | `fact--static-viewer/interaction-tests-v110` | test |\n'
function mk(extraRows = FEATURE_ROW): void {
  sb = fs.realpathSync(tmpDir('wiki-notice-'))
  root = path.join(sb, 'proj')
  home = path.join(sb, 'home')
  fs.mkdirSync(path.join(home, 'wiki'), { recursive: true })
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.0', current_task: null }))
  fs.mkdirSync(path.join(root, 'code', '.git'), { recursive: true })
  put('docs/_shared/wiki-notice.md', fs.readFileSync(path.join(FX, 'wiki-notice.md'), 'utf8') + extraRows)
  fs.cpSync(path.join(FX, 'wiki'), path.join(root, 'docs', '_shared', 'wiki'), { recursive: true })
  fs.cpSync(path.join(FX, 'machine-wiki'), path.join(home, 'wiki'), { recursive: true })
  put('docs/pa/tickets/v1.0/T-7.md', '---\nid: T-7\ntitle: t\ntype: impl\nstatus: open\nfeature: viewer\n---\n## problem\n')
  parentTp = path.join(sb, 'tx', `${SID}.jsonl`)
  fs.mkdirSync(path.dirname(parentTp), { recursive: true })
  fs.writeFileSync(parentTp, '')
}

function agentCall(id: string, ctx: Record<string, unknown> | null, atype = 'prdt-developer'): string {
  const prompt = (ctx ? `[ctx] ${JSON.stringify(ctx)}\n\n` : '') + 'do it'
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: atype, prompt } }] } }) + '\n'
}
function toolResult(id: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }) + '\n'
}
const ctxOf = (files: string[], extra: Record<string, unknown> = {}) =>
  ({ slug: 's', change_meta: { files, user_facing: false, risk_flags: [], stage: 'build' }, ...extra })

function hook(ev: Record<string, unknown>, env: Record<string, string> = {}): string {
  const full = { session_id: SID, agent_id: AID, agent_type: 'prdt-developer', transcript_path: parentTp, cwd: root, ...ev }
  for (const k of Object.keys(full)) if ((full as any)[k] === undefined) delete (full as any)[k]
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(full), encoding: 'utf8', env: { ...process.env, PRDT_HOME: home, ...env } })
  expect(r.status).toBe(0)
  return r.stdout
}
const start = (ev: Record<string, unknown> = {}) => hook({ hook_event_name: 'SubagentStart', ...ev })
const write = (file: string, ev: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  hook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x', ...extra }, ...ev })
const bash = (command: string, cwd = root) => hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd })

function line(out: string, event: string): string {
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.hookEventName).toBe(event)
  expect(j.hookSpecificOutput.permissionDecision).toBeUndefined()
  const t = j.hookSpecificOutput.additionalContext as string
  expect(t.startsWith(HEAD)).toBe(true)
  expect(t).not.toContain('\n')
  return t
}
/** The addresses a line names — absolute paths only (`<root>/docs/_shared/wiki/{a,b}.md` · `<PRDT_HOME>/wiki/m.md`):
 *  Read takes no relative or `~` path, and a worker's cwd may be a track worktree with no docs/_shared/ under it. */
function addrs(t: string): string[] {
  const out: string[] = []
  for (const part of t.slice(HEAD.length).split(' ')) {
    expect(part.startsWith('/'), part).toBe(true)
    const m = /^\/.*?\/docs\/_shared\/wiki\/(.*?)(?:\{(.*)\})?\.md$/.exec(part)
    if (m) { out.push(...(m[2] !== undefined ? m[2].split(',').map((x) => m[1] + x) : [m[1]])); continue }
    const mm = /^\/.*\/wiki\/(.*)\.md$/.exec(part)
    if (mm) out.push(`machine:${mm[1]}`)
  }
  return out
}
/** Path-free bytes: the line with each absolute root + `/` cut (the project root before `docs/_shared/wiki/`, PRDT_HOME
 *  before `wiki/`) — the machine-independent part; a root adds its length + 1 once per path it opens. */
const pathFree = (t: string, ...roots: string[]) => Buffer.byteLength(roots.reduce((x, r) => x.split(r + '/').join(''), t))
/** Runs `code` with the shared reader loaded and `R` = the sandbox project root (its table + `extraRows`); its stdout JSON. */
function reader(code: string, extraRows = ''): any {
  if (extraRows) fs.appendFileSync(path.join(root, 'docs', '_shared', 'wiki-notice.md'), extraRows)
  const src = `import sys\nns = {}\nexec(open(sys.argv[1], encoding="utf-8").read(), ns)\nglobals().update(ns)\nR = sys.argv[2]\n${code}`
  const r = spawnSync('python3', ['-c', src, FRAG, root], { encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}
const record = () => path.join(home, 'run', 'wiki-notice', `a-${AID}`)
const shown = () => fs.readFileSync(record(), 'utf8').split('\n').filter(Boolean)

describe.skipIf(!PY)('T-1769 — wiki title notice', () => {
  beforeEach(() => mk())

  test('offline fixture (design §6) replayed: relevant ≥20/53 · irrelevant 0/72 · cmd 9/9 · 0/18 · ≤3 per line, none outside the table', () => {
    const r = spawnSync('python3', [path.join(FX, 'replay.py'), FRAG, path.join(sb, 'replay')], { encoding: 'utf8', env: { ...process.env } })
    expect(r.status, r.stderr).toBe(0)
    const d = JSON.parse(r.stdout)
    expect(d.moments.relevant[1]).toBe(53)
    expect(d.moments.relevant[0]).toBeGreaterThanOrEqual(20)
    expect(d.moments.irrelevant).toEqual([0, 72])
    expect(d.commands.relevant).toEqual([9, 9])
    expect(d.commands.irrelevant).toEqual([0, 18])
    expect(d.outside_table).toEqual([])
    expect(d.max_per_line).toBeLessThanOrEqual(3)
    // C-069: both viewer edits put the viewer test fact first
    expect(d.shown.E1[0]).toBe('fact--static-viewer/tests-verification-v113')
    expect(d.shown.E2[0]).toBe('fact--static-viewer/tests-verification-v113')
  })

  test('SubagentStart: the pending call\'s [ctx] files + ticket feature name the rows; a ctx with no match emits 0 B', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/lib/render.mjs'], { ticket: 'T-7' })))
    const t = line(start(), 'SubagentStart')
    expect(addrs(t)).toEqual(['fact--static-viewer/tests-verification-v113', 'fact--static-viewer/interaction-tests-v110'])
    expect(shown()).toEqual(addrs(t))
    // a new worker whose files match nothing: nothing at all
    fs.writeFileSync(parentTp, agentCall('t2', ctxOf(['code/packages/core/src/index.ts'])))
    expect(start({ agent_id: 'other' })).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'wiki-notice', 'a-other'))).toBe(false)
  })

  test('SubagentStart (T-1860 F1): a [ctx] without `ticket` takes the ticket from a lowercase `d-<ver>-t<id>-…` dispatch_id', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/core/src/index.ts'], { dispatch_id: 'd-v119-t7-dev1' })))
    expect(addrs(line(start(), 'SubagentStart'))).toEqual(['fact--static-viewer/interaction-tests-v110'])
  })

  test('SubagentStart: a finished call is not this worker\'s; prdt-po and a non-prdt agent get nothing', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/x.mjs'])) + toolResult('t1'))
    expect(start()).toBe('')
    fs.writeFileSync(parentTp, agentCall('t2', ctxOf(['code/packages/viewer/x.mjs']), 'prdt-po'))
    expect(start({ agent_type: 'prdt-po' })).toBe('')
    expect(start({ agent_type: 'general-purpose' })).toBe('')
  })

  test('PreToolUse write: a matching path names ≤3 unseen addresses, recorded per session, never repeated; the next write names the next ones', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/lib/labels-ko.mjs'])))
    expect(addrs(line(start(), 'SubagentStart'))).toEqual(['fact--static-viewer/tests-verification-v113'])
    // shown at dispatch start → the viewer write adds only what is new
    const v = line(write(path.join(root, 'code', 'packages', 'viewer', 'lib', 'render.mjs')), 'PreToolUse')
    expect(addrs(v)).toEqual(['fact--static-viewer/interaction-tests-v110'])
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'lib', 'other.mjs'))).toBe('')
    const a = addrs(line(write(path.join(root, 'code', 'packages', 'core', 'test', 'discipline', 'discipline-pins.test.ts')), 'PreToolUse'))
    expect(a).toHaveLength(3)
    expect(a[0]).toBe('fact--discipline-editing/pins-hold-rules')
    const b = addrs(line(write(path.join(root, 'code', 'packages', 'core', 'test', 'scripts', 'doctor.test.ts')), 'PreToolUse'))
    expect(b.length).toBeGreaterThan(0)
    expect(b.filter((x) => a.includes(x))).toEqual([])
    write(path.join(root, 'code', 'packages', 'core', 'test', 'a.test.ts'))
    expect(write(path.join(root, 'code', 'packages', 'core', 'test', 'b.test.ts'))).toBe('')
    expect(new Set(shown()).size).toBe(shown().length)
    // a non-matching write: 0 B
    expect(write(path.join(root, 'code', 'packages', 'gui', 'src', 'components', 'Board.tsx'))).toBe('')
  })

  test('PreToolUse write: text rows read the written text; case-insensitive path glob; meta-repo paths', () => {
    expect(addrs(line(write(path.join(root, 'code', 'x', 'y.py'), {}, { content: 'X = META_EXCLUDE' }), 'PreToolUse'))).toEqual(['feature--meta-split'])
    expect(addrs(line(write(path.join(root, 'code', 'Packages', 'Viewer', 'a.mjs')), 'PreToolUse'))).toEqual(['fact--static-viewer/tests-verification-v113'])
    expect(addrs(line(write(path.join(root, 'docs', 'pa', 'artifacts', 'v1.0', 'screen-set.html')), 'PreToolUse'))).toEqual(['fact--ds-craft/screen-set-build'])
  })

  test('PreToolUse Bash: cmd rows by command + cwd; machine chunks print as absolute PRDT_HOME/wiki paths; irrelevant commands 0 B', () => {
    expect(bash('git status --short')).toBe('')
    expect(bash('ls packages/viewer/lib', path.join(root, 'code'))).toBe('')
    expect(bash('pnpm vitest run test/scripts/doctor.test.ts', path.join(root, 'code', 'packages', 'core'))).toBe('')
    const g = line(bash('npx vitest run src/x.test.ts', path.join(root, 'code', 'packages', 'gui')), 'PreToolUse')
    expect(addrs(g)).toEqual(['fact--test-suite/shared-checkout-worktree'])
    const c = line(bash("claude -p 'hi'"), 'PreToolUse')
    expect(c).toBe(`${HEAD}${home}/wiki/fact--claude-code-host-runs.md`)
    expect(bash('curl -s https://x.vercel.app/')).toBe('')   // same chunk, already shown
  })

  test('text bytes per firing over the fixture, path-free (absolute roots cut): 3 addresses ≤210 B; 1 address ≤130 B but for the one 51-char address (133 B)', () => {
    const r = spawnSync('python3', [path.join(FX, 'replay.py'), FRAG, path.join(sb, 'replay')], { encoding: 'utf8', env: { ...process.env } })
    expect(r.status, r.stderr).toBe(0)
    const d = JSON.parse(r.stdout)
    const roots = [path.join(sb, 'replay', 'proj'), path.join(sb, 'replay', 'prdt-home')]
    const sizes = Object.values(d.lines as Record<string, string>).map((l) => [addrs(l).length, pathFree(l, ...roots), addrs(l)[0]] as const)
    expect(sizes.filter(([n]) => n === 3).length).toBeGreaterThan(0)
    for (const [n, b, a] of sizes) {
      if (n === 3) expect(b).toBeLessThanOrEqual(210)
      if (n === 1) expect(b, a).toBeLessThanOrEqual(a.length > 50 ? 79 + a.length + 3 : 130)
    }
  })

  test('fails open: unreadable table, no transcript, no python3 → silence, no record', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['code/packages/viewer/a.mjs'])))
    expect(start({ transcript_path: path.join(sb, 'missing.jsonl') })).toBe('')
    expect(start({ transcript_path: undefined })).toBe('')
    const bin = path.join(sb, 'bin')
    fs.mkdirSync(bin)
    for (const t of ['bash', 'cat', 'dirname']) {
      const w = spawnSync('bash', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim()
      if (w) fs.symlinkSync(w, path.join(bin, t))
    }
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'a.mjs'), {}, {}).length).toBeGreaterThan(0)
    fs.rmSync(path.join(home, 'run'), { recursive: true })
    const r = spawnSync(path.join(bin, 'bash'), [HOOK], {
      input: JSON.stringify({ session_id: SID, agent_id: AID, agent_type: 'prdt-developer', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(root, 'code', 'packages', 'viewer', 'b.mjs'), content: 'x' } }),
      encoding: 'utf8', env: { PATH: bin, PRDT_HOME: home },
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
    const tbl = path.join(root, 'docs', '_shared', 'wiki-notice.md')
    fs.chmodSync(tbl, 0o000)
    try {
      expect(write(path.join(root, 'code', 'packages', 'viewer', 'c.mjs'))).toBe('')
    } finally {
      fs.chmodSync(tbl, 0o644)
    }
    fs.rmSync(tbl)
    fs.mkdirSync(tbl)
    expect(write(path.join(root, 'code', 'packages', 'viewer', 'd.mjs'))).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'wiki-notice'))).toBe(false)
  })

  test('PO ticket write (prdt tickets prior --hook): the ticket\'s feature: names its feature rows once per session', () => {
    const ev = { session_id: 'po-1', agent_type: 'prdt-po', hook_event_name: 'PostToolUse', tool_name: 'Write', cwd: root,
      tool_input: { file_path: path.join(root, 'docs', 'pa', 'tickets', 'v1.0', 'T-7.md'), content: 'x' } }
    const run = () => spawnSync('python3', [PRDT, 'tickets', 'prior', '--hook'], { input: JSON.stringify(ev), cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
    const r = run()
    expect(r.status, r.stderr).toBe(0)
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string
    const l = ctx.split('\n').find((x) => x.startsWith('[prdt wiki]')) as string
    expect(addrs(l)).toEqual(['fact--static-viewer/interaction-tests-v110'])
    expect(run().stdout).not.toContain('[prdt wiki]')
  })

  test('PO stage (prdt-user-prompt.sh [prdt state] turn): stage rows print once per session', () => {
    put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'ship', version: 'v1.0', current_task: null }))
    const run = () => spawnSync('bash', [PROMPT_HOOK], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'po-2', agent_type: 'prdt-po', cwd: root, prompt: 'hi' }),
      encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
    })
    const r = run()
    expect(r.status, r.stderr).toBe(0)
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string
    expect(ctx).toContain('[prdt state] stage=ship')
    const l = ctx.split('\n').find((x) => x.startsWith('[prdt wiki]')) as string
    expect(addrs(l)).toEqual(['fact--test-suite/run-v112'])
    expect(JSON.parse(run().stdout).hookSpecificOutput.additionalContext).not.toContain('[prdt wiki]')
  })

  test('table parser: one span `a\\|b` and two spans `a` \\| `b` split alike, no backtick kept; every row of the real table parses to its raw trigger count; lint names a trigger that keeps a backtick', () => {
    const d = reader(`
import json
raw = []
for ln in open(wn_table_path(R), encoding="utf-8").read().split("\\n"):
    c = ln.split(" | ")
    if ln.startswith("| ") and len(c) >= 5 and c[0][2:] in WN_KINDS:
        raw.append(c[1].count("\\\\|") + 1)
print(json.dumps({"rows": [r["triggers"] for r in wn_rows(R)], "raw": raw,
                  "one": _wn_triggers("\`a|b\`"), "two": _wn_triggers("\`a\` | \`b\`")}))`)
    expect(d.one).toEqual(['a', 'b'])
    expect(d.two).toEqual(['a', 'b'])
    const rows = d.rows as string[][]
    expect(rows.length).toBe(d.raw.length)
    expect(rows.map((t) => t.length)).toEqual(d.raw)
    expect(rows.flat().filter((t) => /[`'"]/.test(t))).toEqual([])
    expect(rows.some((t) => t.join() === 'product_dir_name,PRODUCT_RESERVED_NAMES')).toBe(true)
    // the real row now matches the written text
    expect(addrs(line(write(path.join(root, 'code', 'x', 'product.py'), {}, { content: 'name = product_dir_name(x)' }), 'PreToolUse')))
      .toEqual(['fact--v1.14-tooling/product-dir-name-copies'])
    const e = reader(`
import json
probs = []
rows = wn_rows(R, probs)
print(json.dumps({"last": [r["triggers"] for r in rows][-2:], "probs": probs}))`,
    '| text | `p\\|q` | - | `fact--test-suite/run-v112` | #1 |\n| text | `` a`b `` | - | `fact--test-suite/run-v112` | #2 |\n')
    expect(e.last[0]).toEqual(['p', 'q'])
    expect((e.probs as string[]).filter((p) => /keeps a backtick/.test(p))).toHaveLength(1)
  })

  test('path glob is bounded: 25 `**/` against a 60-segment path that does not match returns in <50 ms', () => {
    const d = reader(`
import json, time
g = "**/a/" * 25 + "z.ts"
p = "/".join(["a"] * 60) + "/y.ts"
t = time.perf_counter()
miss = wn_glob_re(g).fullmatch(p)
ms = (time.perf_counter() - t) * 1000
g2 = "**/" * 25 + "z.ts"
t = time.perf_counter()
miss2 = wn_glob_re(g2).fullmatch(p)
ms2 = (time.perf_counter() - t) * 1000
print(json.dumps({"miss": bool(miss), "ms": ms, "miss2": bool(miss2), "ms2": ms2,
  "hit": bool(wn_glob_re(g).fullmatch("/".join(["a"] * 60) + "/z.ts")),
  "cases": [bool(wn_glob_re(x).fullmatch(y)) for x, y in [("**/x/**", "x/y"), ("**/x/**", "a/b/x/y/z"), ("docs/*/a/**/*.html", "docs/p/a/s.html"),
    ("docs/*/a/**/*.html", "docs/p/q/a/s.html"), ("*.ts", "a/b.ts"), ("A?c", "abc"), ("a?c", "a/c"), ("**/T*.md", "x/t1.md")]]}))`)
    expect(d.miss).toBe(false)
    expect(d.miss2).toBe(false)
    expect(d.hit).toBe(true)
    expect(d.ms).toBeLessThan(50)
    expect(d.ms2).toBeLessThan(50)
    expect(d.cases).toEqual([true, true, true, false, false, true, false, true])
  })

  test('cmd rows match a command that runs the program, not one that mentions it', () => {
    const gui = path.join(root, 'code', 'packages', 'gui')
    fs.mkdirSync(gui, { recursive: true })
    for (const c of ['git log --oneline --grep playwright', 'grep -n vitest package.json', 'ls node_modules/.bin | grep -c playwright',
      'cat vitest.config.ts', 'git diff dev...HEAD -- vitest.config.ts', 'git commit -m "run vitest; then playwright"'])
      expect(bash(c, gui), c).toBe('')
    expect(bash("rg -n 'claude -p' docs/")).toBe('')
    expect(addrs(line(bash('cd packages/gui && npx -y playwright test e2e/a.spec.ts', path.join(root, 'code')), 'PreToolUse'))).toContain('fact--test-suite/playwright-gui-v110')
    expect(addrs(line(bash('FOO=1 pnpm exec vitest run src/a.test.ts 2>&1 | tail -5', gui), 'PreToolUse'))).toEqual(['fact--test-suite/shared-checkout-worktree'])
  })

  test('hot path: a write whose path and text no row can match starts no python3; a matching one does', () => {
    const bin = path.join(sb, 'pybin')
    fs.mkdirSync(bin)
    const mark = path.join(sb, 'py-started')
    fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\necho x >> '${mark}'\ncat >/dev/null\nexit 0\n`, { mode: 0o755 })
    const env = { PATH: `${bin}:${process.env.PATH}` }
    const ed = (file: string, text = 'x', tool = 'Edit') =>
      hook({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file, old_string: 'a', new_string: text } }, env)
    ed(path.join(root, 'code', 'packages', 'core', 'src', 'index.ts'), 'b'.repeat(5000))
    ed(path.join(root, 'code', 'packages', 'gui', 'src', 'Board.tsx'))
    ed(path.join(root, 'code', 'packages', 'gui', 'electron', 'po-runner.envgate.test.ts'))
    hook({ hook_event_name: 'PreToolUse', tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(root, 'n.ipynb'), new_source: 'x' } }, env)
    expect(fs.existsSync(mark)).toBe(false)
    ed(path.join(root, 'code', 'packages', 'core', 'scripts', 'hooks', 'x.sh'))   // path row
    expect(fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)).toHaveLength(1)
    ed(path.join(root, 'code', 'src', 'a.ts'), 'X = META_EXCLUDE')                  // text row
    ed('relative/a.ts')                                                             // the reader resolves it
    ed(path.join(root, 'code', 'docs', 'P', 'Artifacts', 's.HTML'))                  // `docs/*/artifacts/**/*.html`, no dir between
    expect(fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)).toHaveLength(4)
  })

  test('prdt wiki lint warns on an address that does not resolve and on a row with no record', () => {
    put('docs/_shared/wiki-notice.md', fs.readFileSync(path.join(root, 'docs', '_shared', 'wiki-notice.md'), 'utf8') +
      '| path | `x/**` | - | `fact--nope/missing` | #1 |\n| stage | `define` | - | `fact--test-suite/run-v112` | |\n' +
      '| path | `y/**` | - | `machine:fact--gone` | #2 |\n')
    const r = spawnSync('python3', [PRDT, 'wiki', 'lint'], { cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
    expect(r.stdout).toMatch(/wiki-notice: docs\/_shared\/wiki-notice\.md line \d+: address fact--nope\/missing does not resolve/)
    expect(r.stdout).toMatch(/wiki-notice: docs\/_shared\/wiki-notice\.md line \d+: no record/)
    expect(r.stdout).not.toMatch(/address fact--static-viewer/)
    // a machine address names its absolute file — Read does not expand `~`
    expect(r.stdout).toContain(`address machine:fact--gone does not resolve (${path.join(home, 'wiki', 'fact--gone.md')})`)
  })
})

/** T-1850: the misses T-1834's replay recorded, one test each (rows = the real table's, see docs/_shared/wiki-notice.md). */
describe.skipIf(!PY)('T-1850 — wiki title notice misses', () => {
  const ROWS = [
    '| path | `**/packages/*/test/**` | - | `fact--test-suite/{run-basics-v110,fixtures-v115,tmpdir-realpath-v111}` | #16 #55 #61 |',
    '| path | `**/packages/*/test/**/*doctor*` | - | `fact--test-suite/doctor-tests-v110` | #62 |',
    '| path | `**/packages/core/test/scripts/prdt-*.test.*` | - | `fact--test-suite/prdtcall-loader-pitfalls` | #66 |',
    '| path | `**/packages/gui/electron/ipc/*.test.*` | - | `fact--test-suite/{real-home-cwd-guards,tmpdir-realpath-v111}` | #61 |',
    '| path | `**/packages/*/vitest.config.*` | - | `fact--test-suite/run-basics-v110` | #16 |',
    '| path | `**/packages/core/src/index.ts\\|**/packages/core/src/git-workflow/meta-git.ts` | - | `fact--test-suite/{run-v112,shared-checkout-worktree}` | #17 |',
    '| path | `**/scripts/prdt` | - | `fact--claude-hooks/python-fullmatch` | #50 |',
    '| path | `docs/design.md\\|docs/*/design.md` | - | `decision--product-voice` | #42 |',
    '| slug | `execvp\\|claude-exit` | - | `fact--v1.13-tooling/claude-run-wrapper` | #49 |',
    '| cmd | `chrome* --headless*\\|google-chrome* --headless*\\|/*chrome* --headless*\\|"/*chrome*" --headless*\\|chrome-headless-shell*\\|/*/chrome-headless-shell*` | - | `machine:{fact--host-a,fact--host-b}` | #8 |',
  ].join('\n') + '\n'
  let n = 0
  beforeEach(() => {
    mk()
    const tp = path.join(root, 'docs', '_shared', 'wiki-notice.md')   // the fixture's one-row test folder → the real split rows
    const keep = fs.readFileSync(tp, 'utf8').split('\n').filter((l) => !/^\| (path|slug) \| `(\*\*\/packages\/\*\/test\/\*\*|execvp)`/.test(l))
    fs.writeFileSync(tp, keep.join('\n') + '\n' + ROWS)
  })
  const code = (...p: string[]) => path.join(root, 'code', ...p)
  /** a fresh session per call, so an address already shown never hides a miss */
  const w = (file: string, extra: Record<string, unknown> = {}) => { const o = write(file, { agent_id: `m${++n}` }, extra); return o ? addrs(line(o, 'PreToolUse')) : [] }
  const b = (cmd: string, cwd = root) => { const o = hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, cwd, agent_id: `m${++n}` }); return o ? addrs(line(o, 'PreToolUse')) : [] }

  test('files that had no row: gui vitest config · core index.ts + meta-git.ts · design.md · scripts/prdt · gui electron/ipc tests', () => {
    expect(w(code('packages', 'gui', 'vitest.config.ts'))).toEqual(['fact--test-suite/run-basics-v110'])
    expect(w(code('packages', 'core', 'src', 'index.ts'))).toEqual(['fact--test-suite/run-v112', 'fact--test-suite/shared-checkout-worktree'])
    expect(w(code('packages', 'core', 'src', 'git-workflow', 'meta-git.ts'))).toEqual(['fact--test-suite/run-v112', 'fact--test-suite/shared-checkout-worktree'])
    expect(w(path.join(root, 'docs', 'design.md'))).toEqual(['decision--product-voice'])
    expect(w(path.join(root, 'docs', '_shared', 'design.md'))).toEqual(['decision--product-voice'])
    expect(w(code('packages', 'core', 'scripts', 'prdt'))).toEqual(['fact--claude-hooks/python-fullmatch'])
    expect(w(code('packages', 'gui', 'electron', 'ipc', 'onboarding.hooks.test.ts'))).toEqual(['fact--test-suite/real-home-cwd-guards', 'fact--test-suite/tmpdir-realpath-v111'])
    // the neighbours stay silent
    for (const f of [code('packages', 'core', 'src', 'state', 'project-kind.ts'), code('packages', 'core', 'scripts', 'prdt_cmd', 'wiki.py'),
      code('packages', 'gui', 'src', 'index.ts'), path.join(root, 'docs', 'pa', 'design-notes.md'), code('packages', 'gui', 'electron', 'ipc', 'onboarding.ts')])
      expect(w(f), f).toEqual([])
  })

  test('chrome headless command (quoted app path or bare binary) names the host facts; a command that only mentions it stays silent', () => {
    const want = [`machine:fact--host-a`, `machine:fact--host-b`]
    expect(b('"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --dump-dom https://example.com')).toEqual(want)
    expect(b('/opt/ms-playwright/chromium_headless_shell-1/chrome-headless-shell-mac-arm64/chrome-headless-shell --dump-dom x')).toEqual(want)
    expect(b('google-chrome --headless --screenshot')).toEqual(want)
    for (const c of ['ls /opt/chrome-headless-shell', 'echo chrome --headless', 'grep -rn "chrome --headless" docs/', 'curl -s https://googlechromelabs.github.io/chrome-for-testing/'])
      expect(b(c), c).toEqual([])
  })

  test('cmd rows read every simple command of a compound: a loop body after `do`, `then`, `else`, `{`, `!`, `time`', () => {
    const host = ['machine:fact--claude-code-host-runs']
    expect(b('for i in 1 2 3 4; do claude -p "hi" > /tmp/o$i.txt & done; wait')).toEqual(host)
    expect(b('while true; do HOME=/tmp/sbx claude -p hi; done')).toEqual(host)
    expect(b('if test -f x; then claude -p hi; else echo no; fi')).toEqual(host)
    expect(b('test -f x || { claude -p hi; }')).toEqual(host)
    expect(b('cd /tmp && time claude -p hi')).toEqual(host)
    expect(b('echo start && (claude -p hi & wait)')).toEqual(host)
    // not the head, but not a mention either
    for (const c of ['for i in 1 2; do echo claude -p; done', 'echo do claude -p x', 'git commit -m "do claude -p"'])
      expect(b(c), c).toEqual([])
    const f = reader(`print(json.dumps(wn_cmd_forms("for i in 1 2; do claude -p x & done; wait")))`.replace('print(', 'import json\nprint('))
    expect(f.flat()).toContain('claude -p x')
    expect(f.flat()).not.toContain('do claude -p x')
  })

  test('a text row reads only what is written into the project: a scratch script listing the words outside it is silent', () => {
    const lanes = 'PRODUCT_RESERVED_NAMES = ["_shared"]\nMETA_EXCLUDE = []'
    const outside = path.join(sb, 'scratch', 'evalmap.py')
    expect(w(outside, { content: lanes })).toEqual([])
    expect(w(code('scripts', 'prdt_lanes.py'), { content: lanes })).toEqual(['fact--v1.14-tooling/product-dir-name-copies', 'feature--meta-split'])
    expect(w(path.join('relative', 'lanes.py'), { content: lanes }).length).toBeGreaterThan(0)
    // a path row still reads an outside path (`~/.prdt/overrides/**` · scratch)
    expect(w(path.join(sb, 'home', '.prdt', 'overrides', 'qa.md'))).toEqual(['fact--v1.17-tooling/empty-override-file-injected'])
  })

  test('slug row outranks path rows: T-957 (slug ghost-text-on-claude-exit) with test + scripts/prdt files still names the run wrapper first', () => {
    fs.writeFileSync(parentTp, agentCall('t1', ctxOf(['packages/core/scripts/prdt', 'packages/core/test/scripts/prdt-launch-exit-restore.test.ts'], { slug: 'ghost-text-on-claude-exit' })))
    const a = addrs(line(start(), 'SubagentStart'))
    expect(a).toHaveLength(3)
    expect(a[0]).toBe('fact--v1.13-tooling/claude-run-wrapper')
    const r = reader(`
rows = wn_rows(R)
print(json.dumps({"slug": wn_select(R, rows, paths=["code/packages/core/test/a.test.ts"], slug="x-execvp")[:2],
                  "none": wn_select(R, rows, paths=["code/packages/core/test/a.test.ts"], slug="plain")[:1]}))`.replace('\nrows', 'import json\nrows'))
    expect(r.slug[0]).toBe('fact--v1.13-tooling/claude-run-wrapper')
    expect(r.none[0]).not.toBe('fact--v1.13-tooling/claude-run-wrapper')
  })

  test('a same-folder test edit names fixtures-v115 on its first line (no more than 3 test chunks compete); doctor and prdt-* tests get their own', () => {
    const t = (...p: string[]) => code('packages', 'core', 'test', ...p)
    expect(w(t('scripts', 'dispatch-gate-hook.test.ts'))).toContain('fact--test-suite/fixtures-v115')
    expect(w(t('scripts', 'prdt-doctor-meta-drift.test.ts'))).toContain('fact--test-suite/doctor-tests-v110')
    expect(w(t('scripts', 'prdt-wiki-promote.test.ts'))).toContain('fact--test-suite/prdtcall-loader-pitfalls')
    expect(w(t('scripts', 'dispatch-gate-hook.test.ts'))).not.toContain('fact--test-suite/doctor-tests-v110')
  })
})
