/**
 * prdt-cases.test.ts — T-1517 slice 1: the case ledger (`docs/<product>/cases/ledger.md`, 7 columns) and the
 * run list a wording diff yields (`prdt cases plan`): changed-line cases (a guard's quote sits in a changed
 * line) · impact cases (moment meets the changed file's arrival moment) · the reduced arm, with the design's
 * run counts (3+3 · 1 · 3) and a cost line; a guard whose quote is gone from the new text is reported stale.
 *
 * Spec: docs/productune/artifacts/v1.17/discipline-as-code-design.md §사례 장부 형식 (meta repo).
 * Selection logic is called in-process (SourceFileLoader); the CLI is spawned only for argv wiring, exit code
 * and output shape, in one sandbox project (code repo + product layout) built once for the file.
 */

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeAll, describe, expect, test } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE, 'scripts', 'prdt')
const MANIFEST = path.join(CORE, 'scripts', 'hook-manifest.json')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 60_000

const LEDGER = [
  '# Case ledger', '',
  '| id | guards | moment | request | grading | runner | last |',
  '|---|---|---|---|---|---|---|',
  '| C-001 | `scripts/hooks/q.sh` 「asks again a decision」 | `PostToolUse:Bash` · `Stop` | r1 | rule · abcd1234 · human | session | before 3/3 · after 0/3 · 2026-11-26 · b7171ad5 |',
  '| C-002 | `scripts/hooks/q.sh` 「decisions asked at once」 | `Stop` | r2 | rule · abcd1234 · human | session | before 3/3 · after 3/3 · 2026-11-26 · b7171ad5 |',
  '| C-003 | `discipline/moments/rule-text.md` 「inject-edit」 | `moment:rule-text` | r3 | rule · abcd1234 · human | session |  |',
  '| C-004 | `discipline/po/habit.md` 「load-bearing」 | `session-start:prdt-po` | r4 | rule · abcd1234 · human | session | before 1/3 · after 0/3 · 2026-11-26 · b7171ad5 |',
  '| C-005 | `prompts/flower.txt` 「Hangul」 | `UserPromptSubmit` | r5 | rule · abcd1234 · script:eval.py | scripts/eval.py | before 0/3 · after 0/3 · 2026-11-26 · b7171ad5 |',
  '',
].join('\n')
const HOOKS = { 'q.sh': ['PostToolUse:Bash', 'Stop'] }

/** A one-hunk unified diff of `file`, `old` lines → `new` lines. */
function diff(file: string, oldLines: string[], newLines: string[]): string {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@',
    ...oldLines.map((l) => '-' + l), ...newLines.map((l) => '+' + l), ''].join('\n')
}

const LOADER = `
import importlib.machinery, importlib.util, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
ns = dict(vars(m)); ns.update(json.loads(sys.argv[3]))
def PROBE(t):
    try:
        m.cases_parse_ledger(t); return None
    except m.CasesError as e:
        return {"key": e.key, "kw": e.kw}
ns["PROBE"] = PROBE
print(json.dumps(eval(sys.argv[2], ns), default=sorted, ensure_ascii=False))
`
/** One expression over the CLI body, in-process; `vars` become names in its namespace. Its JSON-able value. */
function call(expr: string, vars: Record<string, unknown> = {}, env: Record<string, string> = {}): any {
  const r = spawnSync('python3', ['-c', LOADER, CLI, expr, JSON.stringify(vars)], { encoding: 'utf-8', env: { ...process.env, ...env },
    timeout: subprocessTimeout('cli') * 2 })
  if (r.status !== 0) throw new Error(`${expr}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

/** plan(diff text, {path: new text | null}) over the test ledger and hook map. */
function plan(diffText: string, newText: Record<string, string | null> = {}): any {
  return call('cases_plan_view(cases_plan(cases_parse_ledger(L), cases_diff_changes(D), lambda p: N.get(p), '
    + '{k: set(v) for k, v in H.items()}))', { L: LEDGER, D: diffText, N: newText, H: HOOKS })
}

describe.skipIf(!PY)('T-1517 case ledger · run list', () => {
  test('guard hit: the case whose quote sits in a changed line runs 3+3, moment-sharing cases run once, the reduced arm 3', () => {
    const p = plan(diff('packages/core/scripts/hooks/q.sh', ['# asks again a decision already answered'], ['# asks again a decision answered before']),
      { 'packages/core/scripts/hooks/q.sh': '# asks again a decision answered before\n# decisions asked at once\n' })
    expect(p.changed).toEqual(['C-001'])
    expect(p.impact).toEqual(['C-002'])          // Stop meets the hook's Stop; C-003 · C-004 · C-005 arrive elsewhere
    expect(p.reduced).toEqual(['C-001'])
    expect(p.runs).toEqual([
      { id: 'C-001', arm: 'as-is', n: 3, runner: 'session' }, { id: 'C-001', arm: 'to-be', n: 3, runner: 'session' },
      { id: 'C-002', arm: 'to-be', n: 1, runner: 'session' }, { id: 'C-001', arm: 'reduced', n: 3, runner: 'session' }])
    expect(p.sessions).toBe(10)
    expect(p.cost).toEqual({ usd_lo: 3.3, usd_hi: 9.1, minutes: 12 })
    expect(p.stale).toEqual([])
    expect(p.evidence).toEqual(['- replay: C-001 · before <k>/3 · after <k>/3', '- impact: C-002 · flipped <n>/1'])
  }, T)

  test('moment overlap: a changed file no quote of which changed still pulls the cases that share its arrival moment', () => {
    // rule-text.md arrives at moment:rule-text (layout table); C-003 guards it but its quote is not in the changed line
    const a = plan(diff('packages/core/discipline/moments/rule-text.md', ['- old line'], ['- new line']),
      { 'packages/core/discipline/moments/rule-text.md': '- new line\n- inject-edit alone\n' })
    expect(a.changed).toEqual([])
    expect(a.impact).toEqual(['C-003'])
    // no `last` → the As-Is side has nothing recorded, so it runs once too
    expect(a.runs).toEqual([{ id: 'C-003', arm: 'to-be', n: 1, runner: 'session' }, { id: 'C-003', arm: 'as-is', n: 1, runner: 'session' }])
    expect(a.sessions).toBe(2)
    expect(a.impact_no_last).toEqual(['C-003'])
    // contracts.md arrives at every persona's session start: `session-start:*` meets C-004's `session-start:prdt-po`
    const b = plan(diff('packages/core/discipline/contracts.md', ['- a'], ['- b']), { 'packages/core/discipline/contracts.md': '- b\n' })
    expect(b.impact).toEqual(['C-004'])
    expect(b.changed).toEqual([])
  }, T)

  test('no-hit diff: a file that arrives nowhere and no guard names yields no runs and no evidence lines', () => {
    const p = plan(diff('packages/core/test/x.test.ts', ['a'], ['b']), { 'packages/core/test/x.test.ts': 'b\n' })
    expect(p).toMatchObject({ changed: [], impact: [], reduced: [], runs: [], sessions: 0, stale: [], evidence: [] })
  }, T)

  test('stale guard: a quote no longer in the new text is reported, and the case still runs as a changed-line case', () => {
    const p = plan(diff('packages/core/scripts/hooks/q.sh', ['# decisions asked at once'], ['# several decisions in one reply']),
      { 'packages/core/scripts/hooks/q.sh': '# asks again a decision already answered\n# several decisions in one reply\n' })
    expect(p.changed).toEqual(['C-002'])
    expect(p.stale).toEqual([{ id: 'C-002', path: 'scripts/hooks/q.sh', quote: 'decisions asked at once', file: 'packages/core/scripts/hooks/q.sh' }])
    // a deleted file: every guard on it is stale
    const d = call('cases_plan_view(cases_plan(cases_parse_ledger(L), {"prompts/flower.txt": ["Hangul only"]}, lambda p: None, {}))', { L: LEDGER })
    expect(d.stale.map((s: any) => s.id)).toEqual(['C-005'])
  }, T)

  test('a product-script case is listed with its runner and left out of the session count and cost', () => {
    const p = plan(diff('prompts/flower.txt', ['written in Hangul'], ['in Korean']), { 'prompts/flower.txt': 'in Korean\nHangul\n' })
    expect(p.changed).toEqual(['C-005'])
    expect(p.sessions).toBe(0)
    expect(p.script_runs).toBe(9)
  }, T)

  test('hook arrival moments are derived from the hook roster (event + matcher), not a hand table', () => {
    const m = call('{k: sorted(v) for k, v in cases_hook_moments(json.load(open(F))["registrations"]).items()}', { F: MANIFEST })
    expect(m['prdt-question-check.sh']).toEqual(['PostToolUse:Bash', 'PreToolUse:AskUserQuestion', 'Stop'])
    expect(m['prdt-session-start-p2.sh']).toEqual(['session-start:*'])
    expect(m['prdt-user-prompt.sh']).toEqual(['PostToolUse:*', 'Stop', 'UserPromptSubmit'])
    expect(m['prdt-message-display-autolink.sh']).toBeUndefined()   // MessageDisplay never reaches the model
  }, T)

  test('diff reader: added and removed lines per new-side path; a deleted file keys on its old path', () => {
    const d = [diff('a/x.md', ['- old'], ['- new']), 'diff --git a/gone.md b/gone.md', '--- a/gone.md', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye', ''].join('\n')
    expect(call('cases_diff_changes(D)', { D: d })).toEqual({ 'a/x.md': ['- old', '- new'], 'gone.md': ['bye'] })
  }, T)
})

describe.skipIf(!PY)('T-1517 ledger and roster guards (QA qa1 F1-F6)', () => {
  const HEAD = LEDGER.split('\n').slice(0, 4).join('\n')   // title · blank · header · separator
  const ROW1 = LEDGER.split('\n')[4]
  const probe = (text: string): { key: string; kw: Record<string, unknown> } | null => call(
    'PROBE(L)', { L: text })

  test('a ledger row with a wrong cell count (an unescaped pipe) is refused with its line and id', () => {
    const bad = HEAD + '\n' + ROW1.replace('「asks again a decision」', '「a | b」') + '\n'
    expect(probe(bad)).toMatchObject({ key: 'cases.error.row_cells', kw: { line: 5, id: 'C-001', got: 8, want: 7 } })
    expect(probe(HEAD + '\n' + ROW1 + '\n')).toBeNull()
    expect(probe(HEAD + '\n| C-009 | `a/b` 「x」 | `Stop` |\n')).toMatchObject({ key: 'cases.error.row_cells', kw: { id: 'C-009', got: 3 } })
  }, T)

  test('a duplicate id, an empty id, a quote over 60 chars and a row below a blank line are each refused', () => {
    expect(probe(HEAD + '\n' + ROW1 + '\n' + ROW1 + '\n')).toMatchObject({ key: 'cases.error.row_dup_id', kw: { line: 6, id: 'C-001' } })
    expect(probe(HEAD + '\n' + ROW1.replace('C-001', '') + '\n')).toMatchObject({ key: 'cases.error.row_empty_id', kw: { line: 5 } })
    const long = HEAD + '\n' + ROW1.replace('asks again a decision', 'x'.repeat(61)) + '\n'
    expect(probe(long)).toMatchObject({ key: 'cases.error.row_long_quote', kw: { id: 'C-001', n: 61 } })
    expect(probe(HEAD + '\n' + ROW1 + '\n\n' + ROW1.replace('C-001', 'C-002') + '\n'))
      .toMatchObject({ key: 'cases.error.row_orphan', kw: { line: 7, id: 'C-002' } })
  }, T)

  test('a non-dict hook group in settings.json is skipped, no traceback', () => {
    const h = fs.realpathSync(tmpDir('cases-1517-home-'))
    put(path.join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [5, null, { matcher: 'Bash', hooks: [{ command: 'bash ~/x/prdt-a.sh' }] }, { hooks: 7 }] } }))
    const regs = call('(cases_hook_registrations.__globals__.__setitem__("__file__", "/nonexistent/prdt_cli.py"), '
      + 'cases_hook_registrations("/nonexistent-repo"))[1]', {}, { HOME: h })
    expect(regs).toEqual([{ event: 'PostToolUse', matcher: 'Bash', hooks: ['prdt-a.sh'] }])
  }, T)

  test('an empty hook roster with a hook file in the diff warns, naming the sources looked at', () => {
    const w = call('cases_roster_warning([], {"packages/core/scripts/hooks/x.sh": []}, "/r", load_messages())', {}, { PRDT_LANG: 'en' })
    expect(w).toContain('hook roster is empty')
    expect(w).toContain('/r/packages/core/scripts/hook-manifest.json')
    expect(w).toContain('settings.json')
    expect(call('cases_roster_warning([], {"docs/a.md": []}, "/r", load_messages())')).toBeNull()
    expect(call('cases_roster_warning([{"event": "Stop"}], {"a/hooks/x.sh": []}, "/r", load_messages())')).toBeNull()
  }, T)

  test('a quote on more than one line of its file is reported as an ambiguous guard', () => {
    const p = plan(diff('packages/core/scripts/hooks/q.sh', ['# decisions asked at once'], ['# decisions asked at once (v2)']),
      { 'packages/core/scripts/hooks/q.sh': '# decisions asked at once\n# again decisions asked at once\n' })
    expect(p.ambiguous).toEqual([{ id: 'C-002', path: 'scripts/hooks/q.sh', quote: 'decisions asked at once', file: 'packages/core/scripts/hooks/q.sh', lines: 2 }])
    expect(plan(diff('packages/core/scripts/hooks/q.sh', ['# a'], ['# decisions asked at once']),
      { 'packages/core/scripts/hooks/q.sh': '# decisions asked at once\n' }).ambiguous).toEqual([])
  }, T)
})

// ── CLI: argv wiring, exit code, output shape ──

let root: string, code: string, home: string, base: string
const GIT_ENV = () => ({ ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })
const git = (args: string[]) => execFileSync('git', args, { cwd: code, encoding: 'utf-8', env: GIT_ENV(), timeout: subprocessTimeout('quick') }).trim()
function put(p: string, body: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function commit(rel: string, body: string): string {
  put(path.join(code, rel), body)
  git(['add', rel])
  git(['commit', '-q', '-m', 'chore: x'])
  return git(['rev-parse', 'HEAD'])
}
function cli(args: string[]): { out: string; err: string; code: number } {
  const r = spawnSync('python3', [CLI, 'cases', ...args], { cwd: root, encoding: 'utf-8',
    env: { ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1' },
    timeout: subprocessTimeout('cli') * 2 })
  return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
}

describe.skipIf(!PY)('T-1517 prdt cases plan (CLI)', () => {
  beforeAll(() => {
    const sb = fs.realpathSync(tmpDir('cases-1517-'))
    root = path.join(sb, 'proj'); code = path.join(root, 'code'); home = path.join(sb, 'home')
    for (const d of [code, path.join(root, 'docs', '_shared'), path.join(root, 'docs', 'p', 'prd'), path.join(home, '.prdt')])
      fs.mkdirSync(d, { recursive: true })
    put(path.join(root, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(root, '.prdt', 'config.json'), '{"slug":"p","code":{"dir":"code"}}\n')
    put(path.join(root, 'docs', 'p', 'cases', 'ledger.md'), LEDGER)
    git(['init', '-q', '-b', 'dev'])
    base = commit('packages/core/scripts/hooks/prdt-question-check.sh', '# asks again a decision already answered\n# decisions asked at once\n')
  }, T)

  test('a commit range prints the three groups, the cost line and the evidence skeleton; a stale guard exits 1', () => {
    const LEDGER_Q = LEDGER.replace(/scripts\/hooks\/q\.sh/g, 'scripts/hooks/prdt-question-check.sh')
    put(path.join(root, 'docs', 'p', 'cases', 'ledger.md'), LEDGER_Q)
    const head = commit('packages/core/scripts/hooks/prdt-question-check.sh', '# asks again a decision answered before\n# decisions asked at once\n')
    const r = cli(['plan', `${base}..${head}`, '--repo', code])
    expect(r.code, r.err).toBe(0)
    const lines = r.out.trim().split('\n')
    expect(lines).toContain('changed-line cases (as-is · to-be, 3 each): C-001')
    expect(lines).toContain('impact cases (to-be once, as-is from `last`): C-002')
    expect(lines).toContain('reduced arm (changed-line cases on the reduced text, 3 each): C-001')
    expect(lines.find((l) => l.startsWith('sessions 10 · $3.30 ~ $9.10 · about 12 min'))).toBeTruthy()
    expect(lines.slice(-2)).toEqual(['- replay: C-001 · before <k>/3 · after <k>/3', '- impact: C-002 · flipped <n>/1'])

    const j = cli(['plan', `${base}..${head}`, '--repo', code, '--json'])
    expect(j.code, j.err).toBe(0)
    expect(JSON.parse(j.out).ledgers[0]).toMatchObject({ changed: ['C-001'], impact: ['C-002'], sessions: 10 })

    const gone = commit('packages/core/scripts/hooks/prdt-question-check.sh', '# asks again a decision answered before\n')
    const s = cli(['plan', `${head}..${gone}`, '--repo', code])
    expect(s.code).toBe(1)
    expect(s.out).toContain('stale guard: C-002 `scripts/hooks/prdt-question-check.sh` 「decisions asked at once」')
  }, T)

  test('a diff with no hit says so and exits 0', () => {
    const a = git(['rev-parse', 'HEAD'])
    const b = commit('README.md', 'x\n')
    const r = cli(['plan', `${a}..${b}`, '--repo', code])
    expect(r.code, r.err).toBe(0)
    expect(r.out.trim()).toBe('no cases to run')
  }, T)

  test('a malformed ledger exits 2 naming the row and prints no run list', () => {
    const led = path.join(root, 'docs', 'p', 'cases', 'ledger.md')
    const good = fs.readFileSync(led, 'utf-8')
    put(led, good.replace('「asks again a decision」', '「a | b」'))
    try {
      const r = cli(['plan', '--diff-file', '-', '--repo', code])
      expect(r.code).toBe(2)
      expect(r.err).toContain('C-001')
      expect(r.out).toBe('')
    } finally {
      put(led, good)
    }
  }, T)
})
