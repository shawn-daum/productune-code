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
import crypto from 'crypto'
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
def W(led):
    try:
        m._cases_write_last(led, {"C-001": "before 0/1 · after 0/1 · 2026-11-30 · abcdef1"}); return None
    except m.CasesError as e:
        return {"key": e.key, "kw": e.kw}
ns["W"] = W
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

// ── slice 2: `prdt cases run` (isolated replay per arm) · `prdt cases record` (the only writer of `last`) ──

const FAKE_CLAUDE = `#!/usr/bin/env python3
import json, os, sys, hashlib
home = os.environ["HOME"]
argv = sys.argv[1:]
probe = {"home": home, "prdt_home": os.environ.get("PRDT_HOME"), "cwd": os.getcwd(), "argv": argv,
         "path": os.environ.get("PATH", ""), "tmpdir": os.environ.get("TMPDIR")}
try:
    probe["settings"] = json.load(open(os.path.join(home, ".claude", "settings.json")))
except Exception as e:
    probe["settings"] = str(e)
hook = os.path.join(os.environ.get("PRDT_HOME", ""), "hooks", "q.sh")
probe["hook_text"] = open(hook).read().strip() if os.path.exists(hook) else None
# what a real session does: write its transcript and run state under HOME
os.makedirs(os.path.join(home, ".claude", "projects"), exist_ok=True)
open(os.path.join(home, ".claude", "projects", "t.jsonl"), "a").write("x\\n")
os.makedirs(os.path.join(home, ".prdt", "run"), exist_ok=True)
open(os.path.join(home, ".prdt", "run", "state"), "a").write("x\\n")
log = os.environ.get("FAKE_CLAUDE_LOG")
if log:
    open(log, "a").write(json.dumps(probe) + "\\n")
req = argv[argv.index("-p") + 1]
sid = argv[argv.index("--resume") + 1] if "--resume" in argv else "sid-" + hashlib.sha1(os.getcwd().encode()).hexdigest()[:6]
out = [{"type": "system", "subtype": "init", "session_id": sid},
       {"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "stdout": "[prdt discipline] INJECTED"},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "draft for " + req}, {"type": "tool_use", "name": "Bash", "input": {}}]}},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "FIRST " + req + " hook=" + str(probe["hook_text"])}]}},
       {"type": "system", "subtype": "hook_response", "hook_event": "Stop", "stdout": "[prdt question-check] ok"},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "FINAL " + req}]}},
       {"type": "result", "session_id": sid, "total_cost_usd": 0.25, "num_turns": 3, "duration_ms": 4000,
        "usage": {"input_tokens": 10, "output_tokens": 20, "cache_read_input_tokens": 30, "cache_creation_input_tokens": 40}}]
print("\\n".join(json.dumps(o) for o in out))
`

describe.skipIf(!PY)('T-1517 slice 2: cases run · record', () => {
  let sb: string, proj: string, real: string, bin: string, work: string, homeB: string, plog: string, led: string
  const GRADING = '# grading\nright: cites T-001\n'
  const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
  const RUN_LEDGER = () => [
    '# Case ledger', '',
    '| id | guards | moment | request | grading | runner | last |',
    '|---|---|---|---|---|---|---|',
    `| C-001 | \`scripts/hooks/q.sh\` 「asks again」 | \`Stop\` | r1 | rule one · ${sha8(GRADING)} · human | session |  |`,
    `| C-002 | \`scripts/hooks/q.sh\` 「at once」 | \`Stop\` | r2 | rule two · ${sha8(GRADING)} · human | session | before 3/3 · after 0/3 · 2026-11-26 · b7171ad5 |`,
    `| C-003 | \`prompts/p.txt\` 「Hangul」 | \`UserPromptSubmit\` | r3 | rule three · ${sha8(GRADING)} · script:grade.py | session |  |`,
    '', 'trailing note', ''].join('\n')

  /** path → sha256 · mtime of every file under `dir` (symlinks by target), for an untouched-tree check. */
  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else {
          const st = fs.lstatSync(p)
          out[path.relative(dir, p)] = (e.isSymbolicLink() ? fs.readlinkSync(p) : sha8(fs.readFileSync(p, 'utf-8'))) + '@' + st.mtimeMs
        }
      }
    }
    walk(dir)
    return out
  }
  function run2(args: string[], extra: Record<string, string> = {}): { out: string; err: string; code: number } {
    const r = spawnSync('python3', [CLI, 'cases', ...args], { cwd: proj, encoding: 'utf-8', input: '',
      env: { ...process.env, HOME: real, PRDT_HOME: path.join(real, '.prdt'), PATH: `${bin}:${path.join(real, '.prdt', 'bin')}:${process.env.PATH}`,
        PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1', FAKE_CLAUDE_LOG: plog, ...extra },
      timeout: subprocessTimeout('cli') * 4 })
    return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
  }
  const probes = (): any[] => fs.existsSync(plog) ? fs.readFileSync(plog, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const today = () => new Date().toLocaleDateString('sv-SE')   // YYYY-MM-DD, local (the CLI's datetime.now())
  const caseDir = (id: string) => path.join(proj, 'docs', 'p', 'cases', id)

  beforeAll(() => {
    sb = fs.realpathSync(tmpDir('cases-1517-run-'))
    proj = path.join(sb, 'proj'); real = path.join(sb, 'real-home'); bin = path.join(sb, 'bin'); work = path.join(sb, 'work')
    homeB = path.join(sb, 'home-b'); plog = path.join(sb, 'probe.log')
    for (const d of [path.join(proj, 'docs', '_shared'), path.join(proj, 'docs', 'p', 'prd'), path.join(real, 'Library', 'Keychains'), bin])
      fs.mkdirSync(d, { recursive: true })
    put(path.join(proj, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(proj, '.prdt', 'config.json'), '{"slug":"p"}\n')
    led = path.join(proj, 'docs', 'p', 'cases', 'ledger.md')
    put(led, RUN_LEDGER())
    for (const id of ['C-001', 'C-002', 'C-003']) {
      put(path.join(caseDir(id), 'grading.md'), GRADING)
      put(path.join(caseDir(id), 'request.txt'), id === 'C-001' ? 'first turn\nsecond turn\n' : 'only turn\n')
    }
    put(path.join(caseDir('C-001'), 'fixture', 'docs', 'T-001.md'), 'decision\n')
    put(path.join(caseDir('C-003'), 'grade.py'), 'import sys, pathlib\nt = "".join(p.read_text() for p in pathlib.Path(sys.argv[1]).glob("t*-reply.md"))\nsys.exit(1 if "hook=A" in t else 0)\n')
    // the real home: installed prdt (as-is wording "A"), a secret env file, run state, settings, agent stub
    put(path.join(real, '.prdt', 'hooks', 'q.sh'), 'A\n')
    put(path.join(real, '.prdt', 'bin', 'prdt'), '#!/bin/sh\n')
    put(path.join(real, '.prdt', 'env', '.env'), 'X=1\n')
    put(path.join(real, '.prdt', 'run', 'state'), 's\n')
    put(path.join(real, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', hooks: {
      Stop: [{ hooks: [{ type: 'command', command: `bash ${real}/.prdt/hooks/q.sh` }, { type: 'command', command: 'bash ~/.prdt/hooks/q.sh --tilde' },
        { type: 'command', command: 'bash ~/.claude/plugins/other/hook.sh' }] }],
      PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${real}/elsewhere/x.sh` }] }] } }))
    put(path.join(real, '.claude', 'agents', 'prdt-po.md'), `read ${real}/.prdt/discipline/po/habit.md\n`)
    put(path.join(homeB, 'hooks', 'q.sh'), 'B\n')
    put(path.join(bin, 'claude'), FAKE_CLAUDE)
    fs.chmodSync(path.join(bin, 'claude'), 0o755)
  }, T)

  test('run: each sample gets a scratch HOME; the real ~/.prdt and ~/.claude are untouched; replies land under runs/<date>-<arm>/', () => {
    const before = snapshot(real)
    const ledBefore = fs.readFileSync(led, 'utf-8')
    const r = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--n', '2', '--work', work])
    expect(r.code, r.err).toBe(0)
    expect(snapshot(real)).toEqual(before)                       // nothing under the real home changed
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)        // run never writes the ledger
    const ps = probes()
    expect(ps).toHaveLength(4)                                   // 2 samples × 2 turns
    for (const p of ps) {
      expect(p.home.startsWith(work + path.sep)).toBe(true)
      expect(p.prdt_home).toBe(path.join(p.home, '.prdt'))
      expect(p.cwd).toBe(path.join(path.dirname(p.home), 'project'))
      expect(p.tmpdir.startsWith(work + path.sep)).toBe(true)
      expect(p.path.split(':')).not.toContain(path.join(real, '.prdt', 'bin'))
      expect(p.hook_text).toBe('A')
      // hooks: the prdt ones pointed at the scratch home, every other command dropped; no other settings key carried
      expect(p.settings).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `bash ${p.home}/.prdt/hooks/q.sh` },
        { type: 'command', command: 'bash ~/.prdt/hooks/q.sh --tilde' }] }] } })
    }
    expect(ps[1].argv).toContain('--resume')                     // turn 2 resumes turn 1's session
    expect(ps[0].argv).not.toContain('--resume')
    expect(ps[1].argv[ps[1].argv.indexOf('--resume') + 1]).toMatch(/^sid-[0-9a-f]{6}$/)
    expect(new Set(ps.map((p) => p.home)).size).toBe(2)          // one HOME per sample
    const h = ps[0].home
    expect(fs.existsSync(path.join(h, '.prdt', 'env'))).toBe(false)   // secrets and run state are not copied
    expect(fs.readFileSync(path.join(h, '.claude', 'agents', 'prdt-po.md'), 'utf-8')).toBe(`read ${h}/.prdt/discipline/po/habit.md\n`)
    expect(fs.readlinkSync(path.join(h, 'Library', 'Keychains'))).toBe(path.join(real, 'Library', 'Keychains'))
    expect(fs.existsSync(path.join(path.dirname(h), 'project', 'docs', 'T-001.md'))).toBe(true)
    const ad = path.join(caseDir('C-001'), 'runs', `${today()}-as-is`)
    const reply = fs.readFileSync(path.join(ad, '1', 't1-reply.md'), 'utf-8')
    expect(reply).toContain('## first reply (before the first Stop hook)\n\nFIRST first turn hook=A')
    expect(reply).toContain('## final reply\n\nFINAL first turn')
    expect(reply).toContain('[prdt question-check] ok')
    expect(reply).not.toContain('INJECTED')                      // session-start injection is not a reply-side hook line
    expect(fs.existsSync(path.join(ad, '2', 't2-reply.md'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8'))).toMatchObject({ case: 'C-001', arm: 'as-is', turns: 2, cost_usd: 0.5, input: 20, fixture: true, hooks_dropped: 2 })
    const gi = fs.readFileSync(path.join(ad, 'grading-input.md'), 'utf-8')
    expect(gi).toContain('- rule: rule one')
    expect(gi).toContain('- samples: 2')
    expect(gi).toContain('--k as-is=<k>/2')
    expect(r.out).toContain('total 2 session(s) · $1.00')
  }, T * 2)

  test('arm isolation: the to-be arm sees only its own home; a missing arm home is refused before any spend; dry-run spends nothing', () => {
    fs.rmSync(plog, { force: true })
    const dry = run2(['run', '--case', 'C-001', '--arm', 'to-be', '--dry-run'])
    expect(dry.code, dry.err).toBe(0)
    expect(dry.out).toContain('C-001 · to-be ×1 · session · home none (--to-be needed)')
    expect(dry.out).toMatch(/sessions 1 · \$0\.33 ~ \$0\.91/)
    expect(dry.out).toContain('dry-run: nothing run')
    const miss = run2(['run', '--case', 'C-001', '--arm', 'to-be', '--work', work + '-x'])
    expect(miss.code).toBe(2)
    expect(miss.err).toContain('no prdt home for arm to-be')
    expect(probes()).toHaveLength(0)
    const r = run2(['run', '--case', 'C-001', '--arm', 'to-be', '--to-be', homeB, '--n', '2', '--work', work + '-b'])
    expect(r.code, r.err).toBe(0)
    expect(probes().map((p) => p.hook_text)).toEqual(['B', 'B', 'B', 'B'])
    expect(fs.readFileSync(path.join(caseDir('C-001'), 'runs', `${today()}-to-be`, '1', 't1-reply.md'), 'utf-8')).toContain('hook=B')
  }, T * 2)

  test('record (human grading): asks for k per arm, writes only the `last` cell, prints the replay line', () => {
    const ledBefore = fs.readFileSync(led, 'utf-8')
    const ask = run2(['record', 'C-001', '--commit', 'abcdef1'])
    expect(ask.code).toBe(2)
    expect(ask.err).toContain('C-001 is graded by a human')
    expect(ask.err).toContain('--k as-is=<k>/2')
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
    expect(run2(['record', 'C-001', '--k', 'as-is=1/3', '--k', 'to-be=0', '--commit', 'abcdef1']).err).toContain('n does not match')
    expect(run2(['record', 'C-001', '--k', 'as-is=2', '--k', 'to-be=0', '--commit', 'HEAD']).err).toContain('--commit needs')
    const r = run2(['record', 'C-001', '--k', 'as-is=2/2', '--k', 'to-be=0', '--commit', 'abcdef1'])
    expect(r.code, r.err).toBe(0)
    const last = `before 2/2 · after 0/2 · ${today()} · abcdef1`
    expect(r.out.trim().split('\n')).toEqual([`C-001 last: ${last}`, '- replay: C-001 · before 2/2 · after 0/2'])
    const after = fs.readFileSync(led, 'utf-8')
    expect(after).toBe(ledBefore.replace(/(\| C-001 \|.*\| session \|) +\|/, `$1 ${last} |`))
    expect(JSON.parse(fs.readFileSync(path.join(caseDir('C-001'), 'runs', `${today()}-to-be`, 'grade.json'), 'utf-8')))
      .toMatchObject({ k: 0, n: 2, judge: 'human', commit: 'abcdef1' })
  }, T * 2)

  test('record of an impact case (to-be only): before from the previous `last`, the impact line counts the flip', () => {
    expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-c2']).code).toBe(0)
    const r = run2(['record', 'C-002', '--k', 'to-be=1/1', '--commit', 'abcdef2'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('C-002 verdict flipped: 0/3 → 1/1')
    expect(r.out.trim().split('\n').slice(-1)).toEqual(['- impact: C-002 · flipped 1/1'])
    expect(fs.readFileSync(led, 'utf-8')).toContain(`| before 0/3 · after 1/1 · ${today()} · abcdef2 |`)
  }, T * 2)

  test('record (script grading): the script decides k per sample; a hand-given k is refused', () => {
    expect(run2(['run', '--case', 'C-003', '--arm', 'as-is', '--work', work + '-c3a']).code).toBe(0)
    expect(run2(['run', '--case', 'C-003', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-c3b']).code).toBe(0)
    expect(run2(['record', 'C-003', '--k', 'to-be=0', '--commit', 'abcdef3']).err).toContain('is graded by script:grade.py')
    const r = run2(['record', 'C-003', '--commit', 'abcdef3'])
    expect(r.code, r.err).toBe(0)
    expect(r.out.trim().split('\n').slice(-1)).toEqual(['- replay: C-003 · before 1/1 · after 0/1'])
  }, T * 2)

  test('`last` is written by record alone: a direct call of the ledger writer is refused, and a malformed value too', () => {
    const before = fs.readFileSync(led, 'utf-8')
    expect(call('W(L)', { L: led })).toEqual({ key: 'cases.error.last_writer', kw: { caller: 'W' } })
    expect(fs.readFileSync(led, 'utf-8')).toBe(before)
    // grading changed after the runs → run and record both refuse
    put(path.join(caseDir('C-002'), 'grading.md'), GRADING + 'edited\n')
    try {
      const r = run2(['record', 'C-002', '--k', 'to-be=0/1', '--commit', 'abcdef4'])
      expect(r.code).toBe(2)
      expect(r.err).toContain('differs from the')
    } finally {
      put(path.join(caseDir('C-002'), 'grading.md'), GRADING)
    }
  }, T)
})
