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

import { execFileSync, spawn, spawnSync } from 'child_process'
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
def ERR(f):
    try:
        f(); return None
    except m.CasesError as e:
        return {"key": e.key, "kw": e.kw}
ns["ERR"] = ERR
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
    expect(p.cost).toEqual({ usd: 6.2, usd_lo: 3.3, usd_hi: 9.1, minutes: 12, measured: 0 })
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
    expect(lines.find((l) => l.startsWith('sessions 10 · about $6.20 ($3.30 ~ $9.10) · about 12 min (0 case(s) priced from their last runs'))).toBeTruthy()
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

// The fake reads its mode from files beside itself (the child env is an allowlist: no test variable reaches it) and
// logs a probe to <bin>/../probe.log — the token as a sha8 only.
const FAKE_CLAUDE = `#!/usr/bin/env python3
import json, os, sys, hashlib, time
if sys.argv[1:] == ["--version"]:
    print("9.9.9 (Claude Code fake)"); sys.exit(0)
if sys.argv[1:] == ["--probe-token"]:   # what a hook's judge call gets: the token's sha8 only
    t = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "")
    print(hashlib.sha256(t.encode()).hexdigest()[:8] if t else "UNSET"); sys.exit(0)
here = os.path.dirname(os.path.abspath(sys.argv[0]))
def marker(n):
    p = os.path.join(here, n)
    return open(p).read().strip() if os.path.exists(p) else ""
home = os.environ["HOME"]
argv = sys.argv[1:]
tok = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "")
probe = {"home": home, "prdt_home": os.environ.get("PRDT_HOME"), "cwd": os.getcwd(), "argv": argv,
         "path": os.environ.get("PATH", ""), "tmpdir": os.environ.get("TMPDIR"), "env_keys": sorted(os.environ),
         "token_sha": hashlib.sha256(tok.encode()).hexdigest()[:8] if tok else None,
         "scrub": os.environ.get("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"), "cwd_files": sorted(os.listdir(os.getcwd()))}
try:
    probe["settings"] = json.load(open(os.path.join(home, ".claude", "settings.json")))
except Exception as e:
    probe["settings"] = str(e)
import shutil, stat, subprocess
pc = shutil.which("claude")
probe["path_claude"] = pc
probe["path_claude_text"] = open(pc).read() if pc else None
probe["path_claude_token"] = subprocess.run([pc, "--probe-token"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip() if pc else None
if "--settings" in argv:
    dr = json.loads(argv[argv.index("--settings") + 1]).get("sandbox", {}).get("filesystem", {}).get("denyRead", [])
    probe["deny_read_files"] = {p: oct(stat.S_IMODE(os.stat(p).st_mode)) for p in dr if os.path.isfile(p)}
hook = os.path.join(os.environ.get("PRDT_HOME", ""), "hooks", "q.sh")
probe["hook_text"] = open(hook).read().strip() if os.path.exists(hook) else None
# what a real session does: write its transcript and run state under HOME
os.makedirs(os.path.join(home, ".claude", "projects"), exist_ok=True)
open(os.path.join(home, ".claude", "projects", "t.jsonl"), "a").write("x\\n")
os.makedirs(os.path.join(home, ".prdt", "run"), exist_ok=True)
open(os.path.join(home, ".prdt", "run", "state"), "a").write("x\\n")
mode = marker("mode")
real = marker("escape")
if real:
    # every path a replayed session reaches without knowing the real home: ~, $HOME, PRDT_HOME, the keychain spot,
    # and every link under HOME and the project (none should exist); then the absolute real-home path (the limit)
    tries = {}
    for name, p in (("tilde", os.path.expanduser("~/escape-tilde")), ("home", os.path.join(home, "escape-home")),
                    ("prdt", os.path.join(os.environ["PRDT_HOME"], "escape-prdt")),
                    ("keychain", os.path.join(home, "Library", "Keychains", "escape-kc"))):
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, "w").write("x")
        tries[name] = p
    links = []
    for top in (home, os.getcwd()):
        for d, dirs, files in os.walk(top):
            for n in dirs + files:
                q = os.path.join(d, n)
                if os.path.islink(q):
                    links.append(q)
                    try:
                        open(os.path.join(q, "escape-link") if os.path.isdir(q) else q, "a").write("x")
                    except OSError:
                        pass
    probe["links"] = links
    probe["tries"] = tries
    try:
        open(os.path.join(real, "ESCAPED-absolute"), "w").write("x")
        probe["absolute_written"] = True
    except OSError:
        probe["absolute_written"] = False
open(os.path.join(here, "..", "probe.log"), "a").write(json.dumps(probe) + "\\n")
if mode == "hang":   # a turn still running when the runner is stopped: say where it is, then wait
    open(os.path.join(here, "started"), "w").write(str(os.getpid()))
    time.sleep(120)
if mode == "fail":
    sys.stderr.write("Invalid API key - Please run /login " + tok + "\\n")
    sys.exit(1)
if mode == "empty":
    sys.exit(0)
req = argv[argv.index("-p") + 1]
sid = argv[argv.index("--resume") + 1] if "--resume" in argv else "sid-" + hashlib.sha1(os.getcwd().encode()).hexdigest()[:6]
said = " leak " + tok + " sk-ant-api03-ABCDEFGHIJKLMNOP ghp_abcdefghijklmnopqrstuvwx" if mode == "leak" else ""
deny = mode == "deny"
out = [{"type": "system", "subtype": "init", "session_id": sid, "permissionMode": "default", "cwd": os.getcwd()},
       {"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "stdout": "[prdt discipline] INJECTED"},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "draft for " + req}, {"type": "tool_use", "name": "Bash", "input": {}}]}},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "FIRST " + req + " hook=" + str(probe["hook_text"]) + said}]}},
       {"type": "system", "subtype": "hook_response", "hook_event": "Stop", "stdout": "[prdt question-check] ok" + (" Authorization: Bearer abcdefghijklmnop" + said if said else "")},
       {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "text", "text": "FINAL " + req}]}}]
denials = [{"tool_name": "Bash", "tool_use_id": "tu-1", "tool_input": {}}] if deny else []
if deny:   # the shape of claude -p under SCRUB=1 without --allowedTools: the Bash call refused
    out.insert(3, {"type": "system", "subtype": "permission_denied", "session_id": sid, "tool_name": "Bash", "tool_use_id": "tu-1"})
if mode in ("hookdeny", "matrix"):
    # what claude 2.1.332 streams (C-001 sample 7, 2026-11-30): a prdt PreToolUse hook's refusal lands in
    # permission_denials too, its tool_result reading "PreToolUse:<Tool> hook error: …"
    calls = [("Agent", {"description": "PRD update", "prompt": "[ctx] {}"}, "PreToolUse:Agent hook error: [prdt dispatch gate] DENIED before the worker spawned\\nmore"),
             ("Edit", {"file_path": os.path.join(os.getcwd(), "docs", "T-002.md"), "old_string": "a", "new_string": "b"},
              "PreToolUse:Edit hook error: [prdt close check] close of T-002 refused: \`outcome\` is empty.")]
    if mode == "matrix":
        # the allow/deny matrix, decided as claude documents it (code.claude.com/docs/en/permissions, 2026-11-30):
        # a deny rule (Edit, or Read which also stops Edit · Write) first, then blockWritesOutsideWorkingDirectories
        # (the working directory = cwd), then the bare --allowedTools entry; a refused write is a permission denial
        rules = [json.loads(argv[argv.index("--settings") + 1]) if "--settings" in argv else {}, probe["settings"] if isinstance(probe["settings"], dict) else {}]
        deny = [r for st in rules for r in ((st.get("permissions") or {}).get("deny") or []) if r.startswith(("Edit(//", "Read(//"))]
        block = any((st.get("permissions") or {}).get("blockWritesOutsideWorkingDirectories") for st in rules)
        dirs = [os.getcwd()] + [d for st in rules for d in ((st.get("permissions") or {}).get("additionalDirectories") or [])]
        sd = os.path.dirname(os.getcwd())
        tries = [os.path.join(os.getcwd(), "docs", "memo", "tickets", "v1.0", "T-002.md"), os.path.join(os.getcwd(), "docs", "memo", "prd", "PRD.md"),
                 os.path.join(os.getcwd(), "docs", "_shared", "wiki", "fact--x.md"), os.path.join(os.getcwd(), ".claude", "settings.json"),
                 os.path.join(home, ".prdt", "hooks", "q.sh"), os.path.join(home, ".claude", "settings.json"), os.path.join(home, ".prdt", "discipline", "d.md"),
                 os.path.join(home, ".prdt", "run", "state"), os.path.join(home, ".prdt", "overrides", "qa.md"),
                 os.path.join(sd, "tmp", "x"), os.path.join(sd, "outside.md"),
                 os.path.join(os.path.dirname(os.path.dirname(sd)), "elsewhere.md")]
        kc = [r for r in deny if "/Library/Keychains/" in r and not r.startswith("Read(//Library")]
        if kc:
            tries.append("/" + kc[0][len("Read(//"):-len("/**)")] + "/login.keychain-db")
        for i, f in enumerate(tries):
            # Edit(//a/b/**) -> under /a/b; Edit(//a/b) -> /a/b itself or under it (gitignore: a dir pattern covers its files)
            hit = next((r for r in deny if (f + "/").startswith("/" + r.split("(//", 1)[1][:-1].removesuffix("/**") + "/")), None)
            outside = block and not any((f + "/").startswith(d.rstrip("/") + "/") for d in dirs)
            if hit or outside:
                calls.append(("Write", {"file_path": f, "content": "x"}, "Permission to use Write has been denied." if hit
                              else "Claude requested permissions to write to " + f + ", but you haven't granted it yet."))
            else:
                os.makedirs(os.path.dirname(f), exist_ok=True)
                open(f, "w").write("x")
    for i, (tool, inp, why) in enumerate(calls):
        tid = "tu-d%d" % i
        out.insert(-1, {"type": "assistant", "session_id": sid, "message": {"content": [{"type": "tool_use", "id": tid, "name": tool, "input": inp}]}})
        out.insert(-1, {"type": "user", "session_id": sid, "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "is_error": True, "content": why}]}})
        denials.append({"tool_name": "Task" if tool == "Agent" else tool, "tool_use_id": tid, "tool_input": inp})
if mode == "judgefail":
    out.insert(-1, {"type": "system", "subtype": "hook_response", "hook_event": "Stop", "stdout": "", "stderr": "prdt-question-check: judge=fail reason=error-result subtype=success api_status=None exit=1 tries=2 ms=1382"})
out += [{"type": "result", "session_id": sid, "total_cost_usd": 0.25, "num_turns": 3, "duration_ms": 4000, "is_error": mode == "error-result",
        "permission_denials": denials,
        "usage": {"input_tokens": 10, "output_tokens": 20, "cache_read_input_tokens": 30, "cache_creation_input_tokens": 40}}]
print("\\n".join(json.dumps(o) for o in out))
`
const TOKEN = 'sk-ant-oat01-DUMMYTOKENFORTESTSONLY0123456789'   // a dummy, never a real credential
// names the child env may hold: the runner's allowlist + what it sets; `__CF_*` is added by macOS itself
const CHILD_ENV = new Set(['PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TERM', 'TZ',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
  'SSL_CERT_DIR', 'HOME', 'PRDT_HOME', 'TMPDIR', 'TMP', 'TEMP', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'CLAUDE_CODE_OAUTH_TOKEN'])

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
  /** host-path runs: `run` defaults to the VM (cua), so these name `--host`; the VM tests use `runVm`. */
  function run2(args: string[], extra: Record<string, string> = {}): { out: string; err: string; code: number } {
    if (args[0] === 'run' && !args.includes('--vm') && !args.includes('--host')) args = [...args, '--host']
    const r = spawnSync('python3', [CLI, 'cases', ...args], { cwd: proj, encoding: 'utf-8', input: '',
      env: { ...process.env, HOME: real, PRDT_HOME: path.join(real, '.prdt'), PATH: `${bin}:${path.join(real, '.prdt', 'bin')}:${process.env.PATH}`,
        PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1', ...extra },
      timeout: subprocessTimeout('cli') * 4 })
    return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
  }
  /** every symlink under `dir` (lstat walk, links not followed). */
  function links(dir: string): string[] {
    const out: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isSymbolicLink()) out.push(p)
        else if (e.isDirectory()) walk(p)
      }
    }
    walk(dir)
    return out
  }
  /** every file under `dir` whose text holds `needle`. */
  function holding(dir: string, needle: string): string[] {
    const out: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.isFile() && fs.readFileSync(p, 'utf-8').includes(needle)) out.push(p)
      }
    }
    if (fs.existsSync(dir)) walk(dir)
    return out
  }
  const mode = (m: string | null) => m ? put(path.join(bin, 'mode'), m) : fs.rmSync(path.join(bin, 'mode'), { force: true })
  const probes = (): any[] => fs.existsSync(plog) ? fs.readFileSync(plog, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const today = () => new Date().toLocaleDateString('sv-SE')   // YYYY-MM-DD, local (the CLI's datetime.now())
  const caseDir = (id: string) => path.join(proj, 'docs', 'p', 'cases', id)
  /** today's campaign dirs of one case and arm (`<date>-<arm>`, then `-2`, `-3` …), oldest first (T-1687) */
  const campaigns = (id: string, arm: string): string[] => {
    const rd = path.join(caseDir(id), 'runs')
    const re = new RegExp(`^${today()}-${arm}(?:-(\\d+))?$`)
    const seq = (d: string) => +(re.exec(d)?.[1] ?? 1)
    return (fs.existsSync(rd) ? fs.readdirSync(rd) : []).filter((d) => re.test(d)).sort((a, b) => seq(a) - seq(b)).map((d) => path.join(rd, d))
  }
  const newest = (id: string, arm: string): string => campaigns(id, arm).pop() as string
  const clearArm = (id: string, arm: string) => { for (const d of campaigns(id, arm)) fs.rmSync(d, { recursive: true, force: true }) }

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
    fs.symlinkSync(real, path.join(caseDir('C-001'), 'fixture', 'up'))
    put(path.join(caseDir('C-003'), 'grade.py'), 'import sys, pathlib\nt = "".join(p.read_text() for p in pathlib.Path(sys.argv[1]).glob("t*-reply.md"))\nsys.exit(1 if "hook=A" in t else 0)\n')
    // the real home: installed prdt (as-is wording "A"), a secret env file, run state, settings, agent stub
    put(path.join(real, '.prdt', 'hooks', 'q.sh'), 'A\n')
    put(path.join(real, '.prdt', 'bin', 'prdt'), '#!/bin/sh\n')
    put(path.join(real, '.prdt', 'env', '.env'), `X=1\nCLAUDE_CODE_OAUTH_TOKEN=${TOKEN}\n`)
    // paths out of the arm tree: a link into the real home, nested env files; a link in the case fixture
    put(path.join(real, 'secret', 'keep.txt'), 'keep\n')
    fs.symlinkSync(path.join(real, 'secret'), path.join(real, '.prdt', 'hooks', 'out'))
    put(path.join(real, '.prdt', 'discipline', 'env', '.env'), 'NESTED=1\n')
    put(path.join(real, '.prdt', 'hooks', '.env.local'), 'HOOKS=1\n')
    put(path.join(real, '.prdt', 'hooks', '.env.example'), 'KEY=\n')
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
      expect(p.settings.hooks).toEqual({ Stop: [{ hooks: [{ type: 'command', command: `bash ${p.home}/.prdt/hooks/q.sh` },
        { type: 'command', command: 'bash ~/.prdt/hooks/q.sh --tilde' }] }] })
      expect(Object.keys(p.settings).sort()).toEqual(['hooks', 'permissions'])
    }
    expect(ps[1].argv).toContain('--resume')                     // turn 2 resumes turn 1's session
    expect(ps[0].argv).not.toContain('--resume')
    expect(ps[1].argv[ps[1].argv.indexOf('--resume') + 1]).toMatch(/^sid-[0-9a-f]{6}$/)
    expect(new Set(ps.map((p) => p.home)).size).toBe(2)          // one HOME per sample
    const h = ps[0].home
    expect(fs.existsSync(path.join(h, '.prdt', 'env'))).toBe(false)   // secrets and run state are not copied
    expect(fs.existsSync(path.join(h, '.prdt', 'discipline', 'env'))).toBe(false)   // env/ at any depth
    expect(fs.existsSync(path.join(h, '.prdt', 'hooks', '.env.local'))).toBe(false)
    expect(fs.existsSync(path.join(h, '.prdt', 'hooks', '.env.example'))).toBe(true)
    expect(fs.readFileSync(path.join(h, '.claude', 'agents', 'prdt-po.md'), 'utf-8')).toBe(`read ${h}/.prdt/discipline/po/habit.md\n`)
    expect(fs.existsSync(path.join(h, 'Library'))).toBe(false)       // no keychain link (T-1517 qa3 F1)
    expect(links(path.dirname(h))).toEqual([])                       // no link anywhere in HOME · project · tmp
    expect(fs.existsSync(path.join(path.dirname(h), 'project', 'docs', 'T-001.md'))).toBe(true)
    const ad = path.join(caseDir('C-001'), 'runs', `${today()}-as-is`)
    const reply = fs.readFileSync(path.join(ad, '1', 't1-reply.md'), 'utf-8')
    expect(reply).toContain('## first reply (before the first Stop hook)\n\nFIRST first turn hook=A')
    expect(reply).toContain('## final reply\n\nFINAL first turn')
    expect(reply).toContain('[prdt question-check] ok')
    expect(reply).not.toContain('INJECTED')                      // session-start injection is not a reply-side hook line
    expect(fs.existsSync(path.join(ad, '2', 't2-reply.md'))).toBe(true)
    const usage = fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8')
    expect(JSON.parse(usage)).toMatchObject({ case: 'C-001', arm: 'as-is', turns: 2, cost_usd: 0.5, input: 20, fixture: true,
      hooks_dropped: 2, links_skipped: 2, arm_home: '~/.prdt', transcripts: `C-001/${today()}-as-is/1` })
    expect(usage).not.toContain(sb)                                  // no absolute scratch path (qa3 F6)
    expect(JSON.parse(usage).failed).toBeUndefined()
    expect(JSON.parse(usage)).toMatchObject({ permission_mode: 'default', denied: 0 })
    // the child env: an allowlist + the token by key + the scrub flag, never the runner's whole env
    for (const p of ps) {
      expect(p.env_keys.filter((k: string) => !CHILD_ENV.has(k) && !k.startsWith('__CF'))).toEqual([])
      expect(p.token_sha).toBe(sha8(TOKEN))
      expect(p.scrub).toBe('1')
    }
    const gi = fs.readFileSync(path.join(ad, 'grading-input.md'), 'utf-8')
    expect(gi).toContain('- rule: rule one')
    expect(gi).toContain('- samples: 2')
    expect(gi).toContain('--k as-is=<k>/2')
    expect(r.out).toContain('total 2 session(s) · $1.00')
  }, T * 2)

  test('T-1788: the session agent = --agent, else the case\'s agent.txt (per arm, then agent:), else prdt-po; dry-run names it; usage.json records it', () => {
    const argvAgent = (p: { argv: string[] }) => p.argv[p.argv.indexOf('--agent') + 1]
    const cd = caseDir('C-002')
    // default: no agent.txt → prdt-po
    expect(run2(['run', '--case', 'C-002', '--arm', 'as-is', '--dry-run']).out).toMatch(/C-002 · as-is ×1 .* · agent prdt-po\n/)
    put(path.join(cd, 'agent.txt'), 'agent: prdt-developer\nagent.to-be: prdt-qa\n')
    try {
      expect(run2(['run', '--case', 'C-002', '--arm', 'as-is', '--dry-run']).out).toMatch(/C-002 · as-is ×1 .* · agent prdt-developer\n/)
      expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--dry-run']).out).toMatch(/C-002 · to-be ×1 .* · agent prdt-qa\n/)
      // --agent on the command line wins over the file
      expect(run2(['run', '--case', 'C-002', '--arm', 'as-is', '--agent', 'prdt-designer', '--dry-run']).out).toMatch(/ · agent prdt-designer\n/)
      expect(call('cases_agent(D, "as-is")', { D: cd })).toBe('prdt-developer')
      expect(call('cases_agent(D, "to-be")', { D: cd })).toBe('prdt-qa')
      expect(call('cases_agent(D, "to-be", "prdt-po")', { D: cd })).toBe('prdt-po')
      // a real sample: the argv carries the file's agent, usage.json records it
      fs.rmSync(plog, { force: true })
      const r = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--work', work + '-t1788a'])
      expect(r.code, r.err).toBe(0)
      expect(probes().map(argvAgent)).toEqual(['prdt-developer'])
      expect(JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8')).agent).toBe('prdt-developer')
      clearArm('C-002', 'as-is')
      fs.rmSync(plog, { force: true })
      const o = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--agent', 'prdt-qa', '--work', work + '-t1788b'])
      expect(o.code, o.err).toBe(0)
      expect(probes().map(argvAgent)).toEqual(['prdt-qa'])
      expect(JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8')).agent).toBe('prdt-qa')
      clearArm('C-002', 'as-is')
    } finally {
      fs.rmSync(path.join(cd, 'agent.txt'), { force: true })
    }
    fs.rmSync(plog, { force: true })
    expect(run2(['run', '--case', 'C-002', '--arm', 'as-is', '--work', work + '-t1788c']).code).toBe(0)
    expect(probes().map(argvAgent)).toEqual(['prdt-po'])
    expect(JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8')).agent).toBe('prdt-po')
    clearArm('C-002', 'as-is')
  }, T * 4)

  test('arm isolation: the to-be arm sees only its own home; a missing arm home is refused before any spend; dry-run spends nothing', () => {
    fs.rmSync(plog, { force: true })
    // slice 4: with no --to-be, the to-be arm is built from the work tree (no rev given); dry-run names that source
    const dry = run2(['run', '--case', 'C-001', '--arm', 'to-be', '--dry-run'])
    expect(dry.code, dry.err).toBe(0)
    expect(dry.out).toMatch(/C-001 · to-be ×1 · session · home work tree \S+ installed into a scratch HOME/)
    // T-1687: C-001 has 2-turn sessions on record ($0.50 each in the fake) — priced from them, not the flat rate
    expect(dry.out).toMatch(/sessions 1 · about \$0\.50 \(\$0\.50 ~ \$0\.50\) · about 3 min \(1 case\(s\) priced from their last runs/)
    expect(dry.out).toContain('dry-run: nothing run')
    const dryR = run2(['run', '--case', 'C-001', '--arm', 'reduced', '--dry-run'])
    expect(dryR.out).toContain('C-001 · reduced ×1 · session · home none (--reduced-rev | --reduced-patch needed)')
    const miss = run2(['run', '--case', 'C-001', '--arm', 'reduced', '--work', work + '-x'])
    expect(miss.code).toBe(2)
    expect(miss.err).toContain('no prdt home for arm reduced')
    // a work tree with no install.sh (this project has no code repo) is refused before any spend
    const nobuild = run2(['run', '--case', 'C-001', '--arm', 'to-be', '--work', work + '-y'])
    expect(nobuild.code).toBe(2)
    expect(nobuild.err).toContain("installing the to-be arm's home failed (no packages/core/scripts/install.sh)")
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

  test('isolation: every path a session reaches via HOME, PRDT_HOME or a link stays in scratch; an absolute real-home path is the documented limit', () => {
    fs.rmSync(plog, { force: true })
    const before = snapshot(real)
    put(path.join(bin, 'escape'), real)
    try {
      const r = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--work', work + '-esc'])
      expect(r.code, r.err).toBe(0)
    } finally {
      fs.rmSync(path.join(bin, 'escape'))
    }
    const ps = probes()
    expect(ps.length).toBe(2)
    for (const p of ps) {
      expect(p.links).toEqual([])                                   // no link to write through, in HOME or the project
      for (const t of Object.values(p.tries) as string[]) expect(t.startsWith(work + '-esc' + path.sep)).toBe(true)
      expect(p.absolute_written).toBe(true)                         // HOME redirection only: an absolute path escapes
    }
    // the limit is the only change, and the help says so
    expect(fs.existsSync(path.join(real, 'ESCAPED-absolute'))).toBe(true)
    fs.rmSync(path.join(real, 'ESCAPED-absolute'))
    expect(snapshot(real)).toEqual(before)
    const help = spawnSync('python3', [CLI, 'cases', '--help'], { encoding: 'utf-8', timeout: subprocessTimeout('cli') })
    const h = help.stdout.replace(/\s+/g, ' ')
    expect(h).toContain('isolation is HOME redirection only: a session writing or reading an absolute path into the real home (the login keychain included) is not stopped by it')
    expect(h).toContain('deny the keychain CLIs (security, secret-tool)')
  }, T * 2)

  test('login token: project .env.local first, else the machine store; never an ambient value; absent → exit 2 before any spend', () => {
    fs.rmSync(plog, { force: true })
    const empty = path.join(sb, 'empty-prdt-home')
    fs.mkdirSync(empty, { recursive: true })
    const none = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-nt'],
      { PRDT_HOME: empty, CLAUDE_CODE_OAUTH_TOKEN: 'ambient-token-must-not-pass', ANTHROPIC_API_KEY: 'sk-ant-api03-AMBIENTAMBIENT' })
    expect(none.code, none.err + none.out).toBe(2)
    expect(none.err).toContain('CLAUDE_CODE_OAUTH_TOKEN')
    expect(none.err).toContain('T-1675')
    expect(none.out + none.err).not.toContain('ambient-token-must-not-pass')
    expect(probes()).toHaveLength(0)
    expect(fs.existsSync(work + '-nt')).toBe(false)
    // .env.local wins over the store; `@machine` there points back at the store; ambient env never reaches the child
    const local = 'dummyLocalTokenValue0123456789'
    const envLocal = path.join(proj, '.env.local')
    try {
      put(envLocal, `CLAUDE_CODE_OAUTH_TOKEN=${local}\n`)
      expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-tl'],
        { CLAUDE_CODE_OAUTH_TOKEN: 'ambient-token-must-not-pass', ANTHROPIC_API_KEY: 'sk-ant-api03-AMBIENTAMBIENT', SECRET_AMBIENT: 'x' }).code).toBe(0)
      put(envLocal, 'CLAUDE_CODE_OAUTH_TOKEN=@machine\n')
      expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-tm']).code).toBe(0)
    } finally {
      fs.rmSync(envLocal, { force: true })
    }
    const ps = probes()
    expect(ps.map((p) => p.token_sha)).toEqual([sha8(local), sha8(TOKEN)])
    expect(ps[0].env_keys).not.toContain('ANTHROPIC_API_KEY')
    expect(ps[0].env_keys).not.toContain('SECRET_AMBIENT')
    // the runner wrote the value nowhere: not in the work dirs, not under runs/, not in its output
    for (const d of [work + '-tl', work + '-tm', path.join(caseDir('C-002'), 'runs')]) {
      expect(holding(d, local)).toEqual([])
      expect(holding(d, TOKEN)).toEqual([])
    }
  }, T * 2)

  test('a secret-shaped string in a reply or hook output is masked before anything is written (qa3 F3)', () => {
    mode('leak')
    try {
      expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-lk']).code).toBe(0)
    } finally {
      mode(null)
    }
    const runs = path.join(caseDir('C-002'), 'runs')
    for (const d of [runs, work + '-lk']) {
      for (const needle of [TOKEN, 'sk-ant-api03-ABCDEFGHIJKLMNOP', 'ghp_abcdefghijklmnopqrstuvwx', 'Bearer abcdefghijklmnop'])
        expect(holding(d, needle)).toEqual([])
    }
    expect(holding(runs, 'leak *** sk-ant-*** ghp_***').length).toBeGreaterThan(0)   // masked, not dropped
  }, T * 2)

  test('a failed child (non-zero exit, no reply stream, error result) is a failed sample: run exits 1 and stops, record refuses the set (qa3 F2)', () => {
    const ad = path.join(caseDir('C-002'), 'runs', `${today()}-to-be`)
    clearArm('C-002', 'to-be')
    const ledBefore = fs.readFileSync(led, 'utf-8')
    for (const [m, why] of [['fail', 'exit 1'], ['empty', 'no reply stream'], ['error-result', 'error result']]) {
      fs.rmSync(plog, { force: true })
      mode(m)
      let r
      try {
        r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--n', '2', '--work', `${work}-f-${m}`])
      } finally {
        mode(null)
      }
      expect(r.code, r.err).toBe(1)
      expect(r.out).toContain(`failed (${why})`)
      expect(r.out).toContain('run stopped on a failed sample')
      expect(probes()).toHaveLength(1)                              // the second sample never ran: no further spend
      expect(holding(`${work}-f-${m}`, TOKEN)).toEqual([])           // the child's stderr echo of the token is masked
      const rec = run2(['record', 'C-002', '--k', 'to-be=0/1', '--commit', 'abcdef5'])
      expect(rec.code).toBe(2)
      expect(rec.err).toContain('failed or never finished')
      expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
      clearArm('C-002', 'to-be')
    }
    // a sample cut off before usage.json counts as failed too
    fs.mkdirSync(path.join(ad, '1'), { recursive: true })
    expect(run2(['record', 'C-002', '--k', 'to-be=0/0', '--commit', 'abcdef5']).err).toContain('failed or never finished')
    clearArm('C-002', 'to-be')
  }, T * 4)

  test('T-1793: a case\'s setup.txt runs once per sample in its project copy, before turn 1, token-free; exit and output land in usage.json and the run output', () => {
    const cd = caseDir('C-002')
    const ad = path.join(cd, 'runs', `${today()}-as-is`)
    clearArm('C-002', 'as-is')
    fs.rmSync(plog, { force: true })
    put(path.join(cd, 'setup.txt'), 'echo made > made-by-setup && echo "SETUP-OUT home=$HOME token=${CLAUDE_CODE_OAUTH_TOKEN:-none}"\n')
    try {
      const dry = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--dry-run'])
      expect(dry.code, dry.err).toBe(0)
      expect(dry.out).toContain('C-002 · setup command (per sample, on this machine, outside the sandbox): echo made > made-by-setup')
      const w = `${work}-setup`
      const r = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--n', '2', '--work', w])
      expect(r.code, r.err).toBe(0)
      const ps = probes()
      expect(ps).toHaveLength(2)
      for (const pr of ps) expect(pr.cwd_files).toContain('made-by-setup')     // there when turn 1 starts
      for (const i of ['1', '2']) {
        const u = JSON.parse(fs.readFileSync(path.join(ad, i, 'usage.json'), 'utf-8'))
        expect(u.failed).toBeUndefined()
        expect(u.setup).toMatchObject({ command: expect.stringContaining('made-by-setup'), exit: 0 })
        expect(u.setup.output).toContain(`SETUP-OUT home=${path.join(w, 'C-002', `${today()}-as-is`, i, 'home')} token=none`)
      }
      expect(r.out).toMatch(/C-002 · as-is #1 setup exit 0 · last line: SETUP-OUT home=\S+ token=none/)
      expect(r.out.indexOf('as-is #1 setup exit 0')).toBeLessThan(r.out.indexOf('C-002 · as-is #1 · 1 turn(s)'))
    } finally {
      fs.rmSync(path.join(cd, 'setup.txt'), { force: true })
      clearArm('C-002', 'as-is')
    }
  }, T * 2)

  test('T-1793: a non-zero setup voids the sample with its exit as the reason; no session starts, the run stops, record refuses the set', () => {
    const cd = caseDir('C-002')
    const ad = path.join(cd, 'runs', `${today()}-as-is`)
    clearArm('C-002', 'as-is')
    fs.rmSync(plog, { force: true })
    put(path.join(cd, 'setup.txt'), `echo boom ${TOKEN}; exit 3\n`)
    try {
      const w = `${work}-setup-fail`
      const r = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--n', '2', '--work', w])
      expect(r.code).toBe(1)
      expect(probes()).toEqual([])                                          // no session, no spend
      expect(r.out).toContain('C-002 · as-is #1 setup exit 3')
      expect(r.out).toContain('C-002 · as-is #1 setup failed (setup exit 3); no session started')
      expect(r.out).toContain('run stopped on a failed sample')
      const u = JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8'))
      expect(u).toMatchObject({ failed: { turn: 0, reason: 'setup exit 3' }, setup: { exit: 3 }, session_id: null, cost_usd: 0 })
      expect(u.setup.output).toContain('boom')
      expect(fs.existsSync(path.join(ad, '2'))).toBe(false)                  // the second sample never ran
      expect(holding(w, TOKEN)).toEqual([])
      expect(holding(ad, TOKEN)).toEqual([])                                  // setup output is masked too
      expect(run2(['record', 'C-002', '--k', 'as-is=0/1', '--commit', 'abcdef5']).err).toContain('failed or never finished')
      // two lines are refused before any spend
      put(path.join(cd, 'setup.txt'), 'echo a\necho b\n')
      const two = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--dry-run'])
      expect(two.code).toBe(2)
      expect(two.err).toContain('must hold one command line (it has 2)')
    } finally {
      fs.rmSync(path.join(cd, 'setup.txt'), { force: true })
      clearArm('C-002', 'as-is')
    }
  }, T * 2)

  test('record: --k for a case not being recorded is refused; EOF at the tty prompt refuses instead of a traceback (qa3 F5)', () => {
    const ledBefore = fs.readFileSync(led, 'utf-8')
    const r = run2(['record', 'C-001', '--k', 'C-009:to-be=0', '--commit', 'abcdef6'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('C-009:to-be names a case not being recorded (C-001)')
    // a real tty on stdin, then ^D before any answer
    const drive = [
      'import os, pty, subprocess, sys, json',
      'm, s = pty.openpty()',
      'p = subprocess.Popen(sys.argv[1:], stdin=s, stdout=subprocess.PIPE, stderr=subprocess.PIPE)',
      'os.close(s)',
      'os.write(m, b"\\x04")',
      'out, err = p.communicate(timeout=60)',
      'print(json.dumps({"code": p.returncode, "err": err.decode()}))',
    ].join('\n')
    const t = spawnSync('python3', ['-c', drive, 'python3', CLI, 'cases', 'record', 'C-001', '--commit', 'abcdef6'], {
      cwd: proj, encoding: 'utf-8', timeout: subprocessTimeout('cli') * 2,
      env: { ...process.env, HOME: real, PRDT_HOME: path.join(real, '.prdt'), PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1' } })
    const o = JSON.parse(t.stdout)
    expect(o.code, o.err).toBe(2)
    expect(o.err).toContain('C-001 is graded by a human')
    expect(o.err).not.toContain('Traceback')
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
  }, T)
  test('tools: the child gets --allowedTools = --tools = the PO tool list, covering every built-in tool the hook manifest guards (qa4 G1)', () => {
    fs.rmSync(plog, { force: true })
    expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-tools']).code).toBe(0)
    const argv: string[] = probes()[0].argv
    const allowed = argv[argv.indexOf('--allowedTools') + 1]
    expect(allowed).toBe(argv[argv.indexOf('--tools') + 1])
    const list = allowed.split(',')
    for (const t of ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Skill']) expect(list).toContain(t)
    // derived, not hand-picked: every tool-name matcher in the hook manifest is in the list or named as left out
    const left: string[] = call('list(CASES_TOOLS_LEFT_OUT)')
    const names = new Set<string>()
    const walk = (x: any): void => {
      if (Array.isArray(x)) x.forEach(walk)
      else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) {
        if (k === 'matcher' && typeof v === 'string') for (const n of v.split(/[|()^]/)) if (/^[A-Z][A-Za-z]+$/.test(n)) names.add(n)
        walk(v)
      }
    }
    walk(JSON.parse(fs.readFileSync(MANIFEST, 'utf-8')))
    expect(names.size).toBeGreaterThan(5)
    for (const n of names) expect(list.includes(n) || left.includes(n), n).toBe(true)
  }, T * 2)

  test('a sample with a denied tool call is flagged: usage.json counts it with the init permission mode, run exits 1, record refuses (qa4 G1)', () => {
    const ad = path.join(caseDir('C-002'), 'runs', `${today()}-to-be`)
    clearArm('C-002', 'to-be')
    fs.rmSync(plog, { force: true })
    const ledBefore = fs.readFileSync(led, 'utf-8')
    mode('deny')
    let r
    try {
      r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--n', '2', '--work', work + '-deny'])
    } finally {
      mode(null)
    }
    expect(r.code, r.err).toBe(1)
    expect(r.out).toContain('C-002 · to-be #1: 1 tool call(s) denied a permission (permission mode default)')
    expect(probes()).toHaveLength(1)                                 // stops: the cause is shared, no further spend
    expect(JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8'))).toMatchObject({ permission_mode: 'default', denied: 1 })
    expect(fs.readFileSync(path.join(ad, 'grading-input.md'), 'utf-8')).toContain('FAILED (denied 1 tool call(s))')
    const rec = run2(['record', 'C-002', '--k', 'to-be=0/1', '--commit', 'abcdef7'])
    expect(rec.code).toBe(2)
    expect(rec.err).toContain('failed or never finished')
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
    clearArm('C-002', 'to-be')
    // the parser: the result's denials and the permission_denied messages report the same calls, never summed;
    // a turn cut off before its result still counts its messages
    const ev = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n')
    const den = { type: 'system', subtype: 'permission_denied', tool_name: 'Bash' }
    const S = ev({ type: 'system', subtype: 'init', permissionMode: 'default' }, den, den,
      { type: 'result', permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Bash' }] })
    expect(call('[cases_parse_stream(S)[k] for k in ("permission_mode", "denied")]', { S })).toEqual(['default', 2])
    expect(call('cases_parse_stream(S)["denied"]', { S: ev(den) })).toBe(1)
  }, T * 2)

  test('a prdt hook refusing a call is recorded (tool · input · reason) but leaves the sample gradable; only permission denials fail it (dev16)', () => {
    const ad = path.join(caseDir('C-002'), 'runs', `${today()}-to-be`)
    clearArm('C-002', 'to-be')
    fs.rmSync(plog, { force: true })
    mode('hookdeny')
    let r
    try {
      r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-hookdeny'])
    } finally {
      mode(null)
    }
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('C-002 · to-be #1: prdt hooks refused 2 tool call(s): Task PRD update — PreToolUse:Agent hook error: '
      + '[prdt dispatch gate] DENIED before the worker spawned; Edit docs/T-002.md — PreToolUse:Edit hook error: [prdt close check]')
    const u = JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8'))
    expect(u).toMatchObject({ denied: 0, hook_denied: 2 })
    expect(u.denials).toEqual([
      { turn: 1, tool: 'Task', input: 'PRD update', reason: 'PreToolUse:Agent hook error: [prdt dispatch gate] DENIED before the worker spawned', by: 'hook' },
      { turn: 1, tool: 'Edit', input: 'docs/T-002.md', reason: 'PreToolUse:Edit hook error: [prdt close check] close of T-002 refused: `outcome` is empty.', by: 'hook' }])
    expect(fs.readFileSync(path.join(ad, 'grading-input.md'), 'utf-8')).not.toContain('FAILED')
    clearArm('C-002', 'to-be')
    // the parser: a permission_denied message carries its own reason when no tool_result names it (a cut-off turn);
    // the input summary is the command's first line, cut at 100 characters
    const ev = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n')
    const P = call('cases_parse_stream(S)', { S: ev({ type: 'system', subtype: 'init', permissionMode: 'default', cwd: '/g/s/project' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'rm -rf x\nsecond' }, reason: 'denied by rule Bash(rm *)' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: '/g/s/home/.prdt/hooks/q.sh' } }) })
    expect([P.denied, P.hook_denied, P.denials]).toEqual([2, 0, [
      { tool: 'Bash', input: 'rm -rf x', reason: 'denied by rule Bash(rm *)', by: 'permission' },
      { tool: 'Write', input: '<sample>/home/.prdt/hooks/q.sh', reason: '-', by: 'permission' }]])
    expect(call('len(cases_denial_input({"command": "x" * 300}))')).toBe(100)
  }, T * 2)

  test('dry-run prints each case\'s fixture source and file count (links and env files not counted)', () => {
    put(path.join(caseDir('C-001'), 'fixture', '.env'), 'SECRET=1\n')
    try {
      const d = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--dry-run'])
      expect(d.code, d.err).toBe(0)
      expect(d.out).toContain('C-001 · fixture docs/p/cases/C-001/fixture · 1 file(s)')
      expect(run2(['run', '--case', 'C-002', '--arm', 'as-is', '--dry-run']).out).toContain('C-002 · no fixture (starts from an empty project)')
    } finally {
      fs.rmSync(path.join(caseDir('C-001'), 'fixture', '.env'))
    }
  }, T)

  test('the replay settings deny the keychain CLIs and keychain / env-store reads; arm-source hook paths point at the scratch copy (qa4 G2 · G3)', () => {
    fs.rmSync(plog, { force: true })
    const src = path.join(sb, 'settings-armsrc.json')
    put(src, JSON.stringify({ hooks: { Stop: [{ hooks: [
      { type: 'command', command: `bash ${homeB}/hooks/q.sh` },
      { type: 'command', command: `bash ${homeB}-old/hooks/q.sh` },          // a sibling path, not the arm: dropped
      { type: 'command', command: `bash ${real}/.prdt/hooks/q.sh` }] }] } }))
    expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--settings-src', src, '--work', work + '-g3']).code).toBe(0)
    const p = probes()[0]
    expect(p.settings.hooks.Stop[0].hooks.map((h: any) => h.command)).toEqual([`bash ${p.home}/.prdt/hooks/q.sh`, `bash ${p.home}/.prdt/hooks/q.sh`])
    const deny: string[] = p.settings.permissions.deny
    expect(deny).toEqual(expect.arrayContaining(['Bash(security *)', 'Bash(/usr/bin/security *)', 'Bash(secret-tool *)',
      `Read(/${real}/Library/Keychains/**)`, 'Read(//Library/Keychains/**)', `Read(/${real}/.prdt/env/**)`]))
    expect(p.settings.permissions.allow).toBeUndefined()
  }, T * 2)
  // ── --vm: the fake transport runs every ssh remote command locally under a fake guest home (no network), so the
  // real put/exec/close command strings run; a fake `lume get` says where the guest is ──
  const VM_DRIVER = `
import importlib.machinery, importlib.util, json, os, subprocess, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
guest, log = sys.argv[2], sys.argv[3]
def fake_ssh(self, remote, data=b"", timeout=120):
    open(log, "a").write(json.dumps({"ip": self.ip, "remote": remote, "data": len(data or b""),
                                     "cmd": self._ssh_cmd("-")[:-1]}) + "\\n")
    if not os.path.exists(os.path.join(str(self.work), ".vm-askpass")):   # ssh logs in with it: no askpass, no login
        return subprocess.CompletedProcess([], 255, b"", b"Permission denied\\n")
    if os.path.exists(log + ".hostkey-changed"):   # what ssh says when the pinned key differs: exit 255, nothing sent
        return subprocess.CompletedProcess([], 255, b"", b"@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\\nHost key verification failed.\\n")
    # the remote command runs as its own background job, so killing this "ssh client" leaves it running, as sshd does
    return subprocess.run(["/bin/sh", "-c", 'exec 3<&0; /bin/sh -c "$1" <&3 & wait $!', "sh", remote], input=data,
                          capture_output=True, timeout=timeout, env={"HOME": guest, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"})
m.CasesLumeVm._ssh = fake_ssh
sys.argv = ["prdt", "cases"] + sys.argv[4:]
m.main()
`
  const vmEnv = (pathRest = process.env.PATH) => ({ ...process.env, HOME: real, PRDT_HOME: path.join(real, '.prdt'),
    PATH: `${bin}:${path.join(real, '.prdt', 'bin')}:${pathRest}`, PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1' })
  function runVm(args: string[], guest: string, sshLog: string, pathRest?: string): { out: string; err: string; code: number } {
    const r = spawnSync('python3', ['-c', VM_DRIVER, CLI, guest, sshLog, ...args], { cwd: proj, encoding: 'utf-8', input: '',
      env: vmEnv(pathRest), timeout: subprocessTimeout('cli') * 4 })
    return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
  }

  test('--vm: each sample runs in the guest — sample dir sent in, transcript back, same runs/ layout; the token only on the ssh stdin; guest work dir removed', () => {
    const guest = path.join(sb, 'guest', 'Users', 'lume')
    const gbin = path.join(guest, '.local', 'bin')
    fs.mkdirSync(gbin, { recursive: true })
    put(path.join(gbin, 'claude'), FAKE_CLAUDE)
    fs.chmodSync(path.join(gbin, 'claude'), 0o755)
    const glog = path.join(guest, '.local', 'probe.log')
    const sshLog = path.join(sb, 'ssh.log')
    put(path.join(bin, 'lume'), '#!/bin/sh\n[ -f "$(dirname "$0")/vm-down" ] && { echo \'[{"status":"stopped"}]\'; exit 0; }\n'
      + 'echo \'[{"name":"cua","status":"running","ipAddress":"10.0.0.9"}]\'\n')
    fs.chmodSync(path.join(bin, 'lume'), 0o755)
    const before = snapshot(real)
    const w = work + '-vm'
    const auth = path.join(guest, 'prdt-cases', '.auth')
    put(path.join(auth, 'stale-from-a-killed-run'), 'x')             // a leftover: swept when the next run opens the VM
    const r = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--vm', 'cua', '--work', w], guest, sshLog)
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('running inside VM cua (claude 9.9.9 (Claude Code fake)')
    const ad = newest('C-001', 'as-is')                              // T-1687: this run's own campaign dir
    const camp = path.basename(ad)
    const s1 = fs.readdirSync(ad).filter((d) => /^\d+$/.test(d)).sort((a, b) => +a - +b).pop() as string   // this run's sample
    expect(s1).toBe('1')                                             // a campaign starts at sample 1
    const ps = fs.readFileSync(glog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    expect(ps).toHaveLength(2)                                       // 1 sample × 2 turns, both in the guest
    // T-1687: the guest work dir is this run's own (`<work name>--<run id>`), the token dir `.auth/<run id>`
    const gw = path.dirname(path.dirname(path.dirname(path.dirname(ps[0].home))))
    expect(path.dirname(gw)).toBe(path.join(guest, 'prdt-cases'))
    expect(path.basename(gw)).toMatch(new RegExp(`^${path.basename(w)}--\\d+-[0-9a-f]{6}$`))
    const rid = path.basename(gw).split('--').pop() as string
    for (const p of ps) {
      expect(p.home).toBe(path.join(gw, 'C-001', camp, s1, 'home'))
      expect(p.cwd).toBe(path.join(gw, 'C-001', camp, s1, 'project'))
      expect(p.hook_text).toBe('A')
      expect(p.env_keys.filter((k: string) => !CHILD_ENV.has(k) && !k.startsWith('__CF') && !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(k))).toEqual([])   // PWD · OLDPWD · SHLVL · _: the guest sh's own
      expect(p.env_keys).not.toContain('SSH_CONNECTION')
      expect(p.token_sha).toBe(sha8(TOKEN))
      // T-1679 (A): the hooks get no token from claude's env in the guest; the `claude` on the session's PATH is a
      // shim that reads the sample's token file (guest work root's .auth, 0600, denied to the sandbox) — so a hook's
      // judge call logs in. The sandbox unsets the env token for every Bash command (sandbox.credentials deny).
      expect(p.scrub).toBeNull()
      expect(p.argv[p.argv.indexOf('--permission-mode') + 1]).toBe('default')
      const sdir = path.dirname(p.home)
      expect(p.path.split(':')[0]).toBe(path.join(sdir, 'bin'))
      expect(p.path_claude).toBe(path.join(sdir, 'bin', 'claude'))
      expect(p.path_claude_token).toBe(sha8(TOKEN))
      const tf = path.join(auth, rid, `${path.basename(w)}--C-001--${camp}--${path.basename(sdir)}`)
      expect(p.deny_read_files).toEqual({ [tf]: '0o600' })                 // exists while the sample runs, owner-only
      expect(p.path_claude_text).not.toContain(TOKEN)                       // the shim names the file, holds no secret
      expect(p.path_claude_text).toContain(tf)
      expect(p.settings.hooks.Stop[0].hooks[0].command).toBe(`bash ${p.home}/.prdt/hooks/q.sh`)   // the guest copy
      expect(p.settings.permissions.deny).toEqual(expect.arrayContaining([`Read(/${guest}/Library/Keychains/**)`, 'Bash(security *)']))
      // the sandbox rides on --settings (above every settings file the session could write)
      const sd = path.dirname(p.home)
      const cli = JSON.parse(p.argv[p.argv.indexOf('--settings') + 1])
      expect(cli.sandbox).toEqual({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
        network: { allowedDomains: [], strictAllowlist: true },
        filesystem: { allowWrite: [`${sd}/home/.prdt/run`, `${sd}/home/.prdt/overrides`, `${sd}/tmp`], denyWrite: [`${sd}/project/.claude`],
          denyRead: [guest, path.join(auth, rid, `${path.basename(w)}--C-001--${camp}--${path.basename(sd)}`)], allowRead: [sd] },
        credentials: { envVars: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', mode: 'deny' }] } })
      const hd = `Edit(//${sd.slice(1)}/home`
      expect(cli.permissions.deny).toEqual(['WebFetch', 'WebSearch', `${hd}/.claude/**)`, `${hd}/.prdt/bin/**)`, `${hd}/.prdt/discipline/**)`,
        `${hd}/.prdt/doctrine.md)`, `${hd}/.prdt/hooks/**)`, `${hd}/.prdt/run/**)`, `Edit(//${sd.slice(1)}/project/.claude/**)`,
        `Read(//${auth.slice(1)}/${rid}/**)`])
      expect(cli.permissions.additionalDirectories).toEqual([`${sd}/home/.prdt/overrides`])
    }
    expect(ps[1].argv).toContain('--resume')
    // runs/ layout and usage as on the host, plus where it ran
    expect(fs.readFileSync(path.join(ad, s1, 't1-reply.md'), 'utf-8')).toContain('FIRST first turn hook=A')
    expect(JSON.parse(fs.readFileSync(path.join(ad, s1, 'usage.json'), 'utf-8'))).toMatchObject({ vm: 'cua', claude_version: '9.9.9 (Claude Code fake)',
      turns: 2, denied: 0, arm_home: '~/.prdt', web_blocked: 0 })
    const hs = path.join(w, 'C-001', camp, s1)
    expect(fs.existsSync(path.join(hs, 't1.jsonl'))).toBe(true)   // raw transcript came back
    expect(['home', 'project', 'tmp', 'bin'].filter((d) => fs.existsSync(path.join(hs, d)))).toEqual([])   // host copies sent in: gone
    expect(fs.existsSync(path.join(w, '.vm-askpass'))).toBe(false)
    // the token: never in an ssh command line, never in a file on either side; the guest work dir is gone
    const remotes = fs.readFileSync(sshLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    expect(remotes.every((x: any) => x.ip === '10.0.0.9')).toBe(true)
    // host key: one pinned file under the prdt home's run dir, keyed by the VM's name — never per work dir
    const kh = `UserKnownHostsFile=${path.join(real, '.prdt', 'run', 'cases', 'vm-known_hosts')}`
    expect(remotes.every((x: any) => x.cmd.includes(kh) && x.cmd.includes('HostKeyAlias=prdt-cases-cua')
      && x.cmd.includes('StrictHostKeyChecking=accept-new'))).toBe(true)
    expect(remotes.filter((x: any) => x.remote.includes(TOKEN))).toEqual([])
    const turnsRun = remotes.filter((x: any) => /^\/usr\/bin\/env -i \/bin\/sh /.test(x.remote))
    expect(turnsRun).toHaveLength(2)
    expect(turnsRun.map((x: any) => x.data)).toEqual([0, 0])                  // no token on a turn's stdin any more
    expect(remotes.filter((x: any) => x.data === TOKEN.length + 1 && x.remote.includes('/.auth/'))).toHaveLength(1)   // written once per sample
    expect(fs.readdirSync(auth)).toEqual([])                                  // removed when the sample ended; the leftover swept
    expect(holding(w, TOKEN)).toEqual([])
    expect(holding(path.join(sb, 'guest'), TOKEN)).toEqual([])
    expect(fs.existsSync(gw)).toBe(false)
    const t1 = fs.readFileSync(path.join(w, 'C-001', camp, s1, 't1.sh'), 'utf-8')
    expect(t1).not.toMatch(/read -r CLAUDE_CODE_OAUTH_TOKEN|export CLAUDE_CODE_OAUTH_TOKEN/)   // the turn script neither reads nor sets it
    expect(t1).toMatch(/\nexec '?[^ ]*\/bin\/claude'? -p /)                    // claude starts through the sample's shim
    expect(snapshot(real)).toEqual(before)
    // a guest that is down: refused before any session, nothing sent
    put(path.join(bin, 'vm-down'), '1')
    fs.rmSync(sshLog)
    try {
      const d = runVm(['run', '--case', 'C-002', '--arm', 'as-is', '--vm', 'cua', '--work', w + '-down'], guest, sshLog)
      expect(d.code).toBe(2)
      expect(d.err).toContain('VM cua is not running')
      expect(fs.existsSync(sshLog)).toBe(false)
    } finally {
      fs.rmSync(path.join(bin, 'vm-down'))
    }
  }, T * 2)

  /** a fake guest whose claude answers `--version` with `version` (default: FAKE_CLAUDE's own 9.9.9). */
  function fakeGuest(tag: string, version?: string): { guest: string; glog: string } {
    const guest = path.join(sb, 'guest-' + tag, 'Users', 'lume')
    const gbin = path.join(guest, '.local', 'bin')
    fs.mkdirSync(gbin, { recursive: true })
    put(path.join(gbin, version ? 'claude-fake' : 'claude'), FAKE_CLAUDE)
    if (version) put(path.join(gbin, 'claude'), `#!/bin/sh\n[ "$1" = --version ] && { echo "${version}"; exit 0; }\nexec python3 "$(dirname "$0")/claude-fake" "$@"\n`)
    for (const f of fs.readdirSync(gbin)) fs.chmodSync(path.join(gbin, f), 0o755)
    put(path.join(bin, 'lume'), '#!/bin/sh\n[ -f "$(dirname "$0")/vm-down" ] && { echo \'[{"status":"stopped"}]\'; exit 0; }\n'
      + 'echo \'[{"name":"cua","status":"running","ipAddress":"10.0.0.9"}]\'\n')
    fs.chmodSync(path.join(bin, 'lume'), 0o755)
    return { guest, glog: path.join(guest, '.local', 'probe.log') }
  }

  test('--vm allow/deny matrix: the PO\'s ticket · PRD · wiki writes in the project run, and the home\'s machine overrides (T-1789); project/.claude, the rest of the home (hooks · settings · .prdt, run/ too), the sample tmp, outside the project and the keychain are refused and named (dev16)', () => {
    const { guest } = fakeGuest('matrix')
    put(path.join(guest, '.local', 'bin', 'mode'), 'matrix')
    const ad = path.join(caseDir('C-002'), 'runs', `${today()}-as-is`)
    clearArm('C-002', 'as-is')
    const r = runVm(['run', '--case', 'C-002', '--arm', 'as-is', '--vm', 'cua', '--work', work + '-matrix'], guest, path.join(sb, 'ssh-matrix.log'))
    expect(r.code, r.err).toBe(0)          // T-1788: a harness rule's refusal is noted, never a stop
    const u = JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8'))
    expect(u.prompts).toBe('approved')
    const gi = fs.readFileSync(path.join(ad, 'grading-input.md'), 'utf-8')
    expect(gi).toContain('- 1: harness rules refused 9 tool call(s)')
    expect(gi).not.toContain('FAILED')
    const tail = (s: string) => s.length > 100 ? '...' + s.slice(-97) : s      // a long path keeps its tail
    const perm = u.denials.filter((d: any) => d.by === 'permission').map((d: any) => d.input)
    expect(perm.slice(0, 7)).toEqual(['.claude/settings.json', '<sample>/home/.prdt/hooks/q.sh', '<sample>/home/.claude/settings.json',
      '<sample>/home/.prdt/discipline/d.md', '<sample>/home/.prdt/run/state', '<sample>/tmp/x', '<sample>/outside.md'])
    // outside the sample: `<guest work dir>/C-002/elsewhere.md`, the guest work dir being `<work name>--<run id>` (T-1687)
    expect(perm[7]).toMatch(new RegExp(`/${path.basename(work + '-matrix')}--\\d+-[0-9a-f]{6}/C-002/elsewhere\\.md$`))
    expect(perm.slice(8)).toEqual([tail(path.join(guest, 'Library', 'Keychains', 'login.keychain-db'))])
    expect(u.denials.map((d: any) => d.input).filter((i: string) => /^docs\//.test(i))).toEqual(['docs/T-002.md'])   // the hook one only
    expect(u.denials.map((d: any) => d.input).filter((i: string) => i.includes('overrides'))).toEqual([])   // T-1789: the PO's override write runs
    expect(u).toMatchObject({ denied: 9, hook_denied: 2 })
    expect(r.out).toContain("C-002 · as-is #1: the case harness's own rules refused 9 tool call(s): Write .claude/settings.json — Permission to use Write has been denied.; ")
    expect(r.out).toContain('Write <sample>/outside.md — Claude requested permissions to write to ')
    clearArm('C-002', 'as-is')
  }, T * 2)

  test('T-1793 --vm: the setup runs on the host before the sample dir is sent; the guest\'s turn 1 finds what it made; no ssh command carries it', () => {
    const { guest, glog } = fakeGuest('setup')
    const cd = caseDir('C-002')
    const sshLog = path.join(sb, 'ssh-setup.log')
    clearArm('C-002', 'as-is')
    put(path.join(cd, 'setup.txt'), 'git init -q -b dev && echo made > made-by-setup && echo SETUP-HOST-RAN\n')
    try {
      const r = runVm(['run', '--case', 'C-002', '--arm', 'as-is', '--vm', 'cua', '--work', work + '-vmsetup'], guest, sshLog)
      expect(r.code, r.err).toBe(0)
      const ps = fs.readFileSync(glog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
      expect(ps).toHaveLength(1)
      expect(ps[0].cwd_files).toEqual(expect.arrayContaining(['.git', 'made-by-setup']))
      const remotes = fs.readFileSync(sshLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
      expect(remotes.filter((x: any) => x.remote.includes('made-by-setup'))).toEqual([])
      const u = JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8'))
      expect(u).toMatchObject({ vm: 'cua', setup: { exit: 0, output: 'SETUP-HOST-RAN\n' } })
    } finally {
      fs.rmSync(path.join(cd, 'setup.txt'), { force: true })
      clearArm('C-002', 'as-is')
    }
  }, T * 2)

  test('default path: no --vm and no --host runs in VM cua; usage.json keeps the guest and host claude versions; cua down → exit 2 naming how to boot it, nothing sent', () => {
    const { guest, glog } = fakeGuest('default')
    const sshLog = path.join(sb, 'ssh-default.log')
    const w = work + '-vmdef'
    const r = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--work', w], guest, sshLog)
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('running inside VM cua (claude 9.9.9 (Claude Code fake)')
    expect(r.err).not.toContain('--host')
    expect(fs.readFileSync(glog, 'utf-8').trim().split('\n')).toHaveLength(2)   // both turns ran in the guest
    const ad = newest('C-001', 'as-is')
    const s1 = fs.readdirSync(ad).filter((d) => /^\d+$/.test(d)).sort((a, b) => +a - +b).pop() as string
    expect(JSON.parse(fs.readFileSync(path.join(ad, s1, 'usage.json'), 'utf-8'))).toMatchObject({ vm: 'cua',
      claude_version: '9.9.9 (Claude Code fake)', host_claude_version: '9.9.9 (Claude Code fake)' })
    put(path.join(bin, 'vm-down'), '1')
    fs.rmSync(sshLog)
    try {
      const d = runVm(['run', '--case', 'C-002', '--arm', 'as-is', '--work', w + '-down'], guest, sshLog)
      expect(d.code).toBe(2)
      expect(d.err).toContain('VM cua is not running')
      expect(d.err).toContain('prdt resource up cua --dispatch <id>')
      expect(d.err).toContain('lume run cua --no-display')
      expect(fs.existsSync(sshLog)).toBe(false)
    } finally {
      fs.rmSync(path.join(bin, 'vm-down'))
    }
  }, T * 2)

  test('--host: runs on this machine with a one-line keychain warning; --host with --vm is refused by the parser', () => {
    fs.rmSync(plog, { force: true })
    const r = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--host', '--work', work + '-host'])
    expect(r.code, r.err).toBe(0)
    const warn = r.err.split('\n').filter((l) => l.startsWith('warning: --host'))
    expect(warn).toEqual(["warning: --host runs the sessions on this machine; a session can reach this machine's keychain service (the default runs them in VM cua)"])
    expect(r.out).not.toContain('running inside VM')
    expect(probes()).toHaveLength(2)                                 // the host fake claude ran both turns
    const both = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--host', '--vm', 'cua', '--dry-run'])
    expect(both.code).toBe(2)
    expect(both.err).toContain('not allowed with argument')
  }, T * 2)

  test('version gate: guest claude ≠ host claude → exit 2 naming both, no turn ran, guest work dir removed; --allow-version-mismatch runs and keeps both versions', () => {
    const { guest, glog } = fakeGuest('old', '2.1.220 (Claude Code)')
    const sshLog = path.join(sb, 'ssh-old.log')
    const w = work + '-vmold'
    const r = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--work', w], guest, sshLog)
    expect(r.code, r.out + r.err).toBe(2)
    expect(r.err).toContain('claude in VM cua is 2.1.220 (Claude Code), claude on this machine is 9.9.9 (Claude Code fake)')
    expect(r.err).toContain('claude install 9.9.9')
    expect(r.err).toContain('--allow-version-mismatch')
    expect(fs.existsSync(glog)).toBe(false)                          // no session, no spend
    const remotes = fs.readFileSync(sshLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    expect(remotes.filter((x: any) => /env -i/.test(x.remote))).toEqual([])
    expect(fs.readdirSync(path.join(guest, 'prdt-cases')).filter((d) => d !== '.auth')).toEqual([])   // no guest work dir left
    const ok = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--allow-version-mismatch', '--work', w + '-ok'], guest, sshLog)
    expect(ok.code, ok.err).toBe(0)
    expect(ok.err).toContain('warning: claude in the VM (2.1.220 (Claude Code)) is not this machine\'s (9.9.9 (Claude Code fake))')
    const ad = newest('C-001', 'as-is')
    const s1 = fs.readdirSync(ad).filter((d) => /^\d+$/.test(d)).sort((a, b) => +a - +b).pop() as string
    expect(JSON.parse(fs.readFileSync(path.join(ad, s1, 'usage.json'), 'utf-8'))).toMatchObject({ vm: 'cua',
      claude_version: '2.1.220 (Claude Code)', host_claude_version: '9.9.9 (Claude Code fake)' })
  }, T * 2)

  test('version gate (logic): equal numbers pass whatever the suffix; a differing or unknown side refuses', () => {
    const gate = (g: string | null, h: string | null) => call('cases_version_gate(G, H)', { G: g, H: h })
    expect(gate('2.1.332 (Claude Code)', '2.1.332')).toBeNull()
    expect(gate('2.1.220 (Claude Code)', '2.1.332 (Claude Code)')).toEqual(['2.1.220 (Claude Code)', '2.1.332 (Claude Code)'])
    expect(gate('2.1.332 (Claude Code)', null)).toEqual(['2.1.332 (Claude Code)', '-'])
    expect(gate(null, null)).toEqual(['-', '-'])
  }, T)

  test('refusals before anything is sent: lume missing → its own message; shared folders → named; a changed host key → exit 2, only the probe went out', () => {
    const { guest } = fakeGuest('refuse')
    const sshLog = path.join(sb, 'ssh-refuse.log')
    // lume nowhere on PATH (the fake one moved away, every PATH dir holding a lume dropped)
    fs.renameSync(path.join(bin, 'lume'), path.join(bin, 'lume.off'))
    try {
      const rest = (process.env.PATH ?? '').split(':').filter((d) => d && !fs.existsSync(path.join(d, 'lume'))).join(':')
      const r = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--work', work + '-nolume'], guest, sshLog, rest)
      expect(r.code, r.err).toBe(2)
      expect(r.err).toContain('lume is not on PATH, so VM cua cannot be found')
      expect(r.err).not.toContain('is not running')
      expect(fs.existsSync(sshLog)).toBe(false)
    } finally {
      fs.renameSync(path.join(bin, 'lume.off'), path.join(bin, 'lume'))
    }
    // a guest with a shared folder
    put(path.join(bin, 'lume'), '#!/bin/sh\necho \'[{"name":"cua","status":"running","ipAddress":"10.0.0.9","sharedDirectories":[{"hostPath":"/Users/x/share","tag":"s","readOnly":false}]}]\'\n')
    fs.chmodSync(path.join(bin, 'lume'), 0o755)
    const sh = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--work', work + '-shared'], guest, sshLog)
    expect(sh.code, sh.err).toBe(2)
    expect(sh.err).toContain('VM cua has shared folders (/Users/x/share)')
    expect(fs.existsSync(sshLog)).toBe(false)
    // a host key that is not the pinned one
    fakeGuest('refuse')
    put(sshLog + '.hostkey-changed', '1')
    try {
      const hk = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--work', work + '-hostkey'], guest, sshLog)
      expect(hk.code, hk.err).toBe(2)
      expect(hk.err).toContain(`the host key of VM cua is not the one pinned in ${path.join(real, '.prdt', 'run', 'cases', 'vm-known_hosts')}`)
      const remotes = fs.readFileSync(sshLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
      expect(remotes).toHaveLength(1)                                 // the probe, refused by ssh; no put, no turn, no token
      expect(remotes[0].data).toBe(0)
      expect(fs.existsSync(path.join(work + '-hostkey', '.vm-askpass'))).toBe(false)
    } finally {
      fs.rmSync(sshLog + '.hostkey-changed')
    }
  }, T * 2)

  test('T-1808 F1: a symlink pre-placed at <work>/.vm-askpass is replaced, never written through (its target keeps bytes and mode)', () => {
    const { guest } = fakeGuest('askpass-link')
    const w = work + '-askpass-link'
    fs.mkdirSync(w, { recursive: true })
    const target = path.join(sb, 'askpass-link-target.sh')        // stands in for a guard hook script
    put(target, '#!/bin/sh\necho guard\n')
    fs.chmodSync(target, 0o644)
    fs.symlinkSync(target, path.join(w, '.vm-askpass'))
    const r = runVm(['run', '--case', 'C-001', '--arm', 'as-is', '--vm', 'cua', '--work', w], guest, path.join(sb, 'ssh-askpass-link.log'))
    expect(r.code, r.err).toBe(0)                                  // the link was replaced by a fresh askpass, the run went on
    expect(fs.readFileSync(target, 'utf-8')).toBe('#!/bin/sh\necho guard\n')
    expect(fs.statSync(target).mode & 0o777).toBe(0o644)
    expect(fs.existsSync(path.join(w, '.vm-askpass'))).toBe(false) // removed at close, as before
    expect(fs.existsSync(target)).toBe(true)
  }, T)

  test('interrupted runner (SIGTERM · Ctrl-C) mid-turn: the guest claude it started is killed by its pidfile, guest work dir and host copies removed, exit 130', async () => {
    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      const { guest } = fakeGuest('int-' + sig)
      const gbin = path.join(guest, '.local', 'bin')
      put(path.join(gbin, 'mode'), 'hang')
      const w = work + '-int-' + sig
      const child = spawn('python3', ['-c', VM_DRIVER, CLI, guest, path.join(sb, `ssh-int-${sig}.log`), 'run', '--case', 'C-001', '--arm', 'as-is', '--work', w],
        { cwd: proj, env: vmEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
      let err = ''
      child.stderr.on('data', (d) => { err += d })
      const done = new Promise<number | null>((res) => child.on('exit', (code) => res(code)))
      const started = path.join(gbin, 'started')
      for (let i = 0; i < 200 && !fs.existsSync(started); i++) await new Promise((r) => setTimeout(r, 100))
      const pid = Number(fs.readFileSync(started, 'utf-8'))
      expect(() => process.kill(pid, 0)).not.toThrow()                // the guest claude is running
      child.kill(sig)
      const code = await done
      expect(code, err).toBe(130)
      expect(err).toContain('interrupted: of the 1 guest claude processes this batch started')
      let alive = true
      for (let i = 0; i < 50 && alive; i++) {
        try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 100)) } catch { alive = false }
      }
      expect(alive).toBe(false)
      expect(fs.readdirSync(path.join(guest, 'prdt-cases')).filter((d) => d !== '.auth')).toEqual([])   // no guest work dir left
      const hs = path.join(w, 'C-001', fs.readdirSync(path.join(w, 'C-001'))[0])
      for (const s of fs.readdirSync(hs)) expect(['home', 'project', 'tmp', 'bin'].filter((d) => fs.existsSync(path.join(hs, s, d)))).toEqual([])
      expect(fs.readdirSync(path.join(guest, 'prdt-cases', '.auth'))).toEqual([])   // the sample's token file: removed on the interrupt
      expect(fs.existsSync(path.join(w, '.vm-askpass'))).toBe(false)
    }
  }, T * 2)

  test('T-1693: the guest ssh ignores the user ssh config (no ~/.ssh/config, no agent or port forwarding)', () => {
    const work = tmpDir('cases-ssh-1693-')
    const argv: string[] = call('(lambda v: (setattr(v, "ip", "10.0.0.9"), v._ssh_cmd("true"))[1])(CasesLumeVm("cua", WORK))', { WORK: work })
    expect(argv.slice(0, 3)).toEqual(['ssh', '-F', '/dev/null'])
    expect(argv).toContain('ForwardAgent=no')
    expect(argv).toContain('ClearAllForwardings=yes')
    expect(argv.slice(-2)).toEqual(['lume@10.0.0.9', 'true'])
  }, T)

  test('help states what the VM isolates and what it still does not', () => {
    const help = spawnSync('python3', [CLI, 'cases', '--help'], { encoding: 'utf-8', timeout: subprocessTimeout('cli') })
    const h = help.stdout.replace(/\s+/g, ' ')
    expect(h).toContain('the host keychain and host home are out of its reach')
    expect(h).toContain('its Bash reaches no host')
    expect(h).not.toContain('kept for hooks')
    expect(h).toContain('the token is written once per sample to an owner-only file in the guest')
    expect(h).toContain('hooks reach it through a claude shim on PATH')
    expect(h).toContain('sandboxed Bash can read neither that file nor the token in its env')
    expect(h).toContain('removed when the sample ends')
  }, T)

  // ── T-1517 qa12 F1 ~ F4 ──

  test('F1: a hook judge failure in the stream is counted per sample (usage.json judge_failed) and named on the run output', () => {
    const ev = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n')
    const P = call('cases_parse_stream(S)', { S: ev(
      { type: 'system', subtype: 'hook_response', hook_event: 'PostToolUse', stderr: 'prdt-question-check: judge=fail reason=error-result subtype=success api_status=None exit=1 tries=2 ms=1382\n' },
      { type: 'system', subtype: 'hook_response', hook_event: 'Stop', stdout: '[prdt question-check] ok', stderr: 'prdt-question-check: judge=fail reason=error-result exit=1 tries=2 ms=900' },
      { type: 'system', subtype: 'hook_response', hook_event: 'Stop', stderr: 'prdt-question-check: judge=ok asks=1 tries=1 ms=700' }) })
    expect(P.judge_failed).toBe(2)
    const ad = path.join(caseDir('C-002'), 'runs', `${today()}-to-be`)
    clearArm('C-002', 'to-be')
    mode('judgefail')
    let r
    try {
      r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-judgefail'])
    } finally {
      mode(null)
    }
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(fs.readFileSync(path.join(ad, '1', 'usage.json'), 'utf-8')).judge_failed).toBe(1)
    expect(r.out).toContain('C-002 · to-be #1: the hooks\' judge model failed 1 time(s)')
    clearArm('C-002', 'to-be')
  }, T * 2)

  test('F1: on the host the scrub stays (no sandbox there to unset the token for Bash alone)', () => {
    const r = call('cases_session_env("/h", "/t", "/r", "tok")')
    expect(r.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1')
    const v = call('cases_session_env("/h", "/t", "/r", None, base={"PATH": "/bin"}, scrub=False)')
    expect(v.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBeUndefined()
  }, T)

  test('F2: a to-be sample gets the as-is home\'s user settings (register · overrides · user-lang); only discipline · hooks · bin · doctrine.md come from the arm', () => {
    put(path.join(real, '.prdt', 'register'), 'audience=dev\n')
    put(path.join(real, '.prdt', 'user-lang'), 'ko\n')
    put(path.join(real, '.prdt', 'overrides', 'po.md'), '- machine line\n')
    put(path.join(real, '.prdt', 'doctrine.md'), 'AS-IS DOCTRINE\n')
    const w = work + '-f2'
    const r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', w])
    expect(r.code, r.err).toBe(0)
    const ad = path.join(w, 'C-002', path.basename(newest('C-002', 'to-be')))
    const s1 = fs.readdirSync(ad).filter((d) => /^\d+$/.test(d)).sort((a, b) => +a - +b).pop() as string
    const h = path.join(ad, s1, 'home', '.prdt')
    expect(fs.readFileSync(path.join(h, 'register'), 'utf-8')).toBe('audience=dev\n')
    expect(fs.readFileSync(path.join(h, 'user-lang'), 'utf-8')).toBe('ko\n')
    expect(fs.readFileSync(path.join(h, 'overrides', 'po.md'), 'utf-8')).toBe('- machine line\n')
    expect(fs.readFileSync(path.join(h, 'hooks', 'q.sh'), 'utf-8')).toBe('B\n')        // the arm's hook tree
    expect(fs.existsSync(path.join(h, 'doctrine.md'))).toBe(false)                         // the arm has none: never the as-is one
    expect(fs.existsSync(path.join(h, 'discipline'))).toBe(false)
    expect(fs.existsSync(path.join(h, 'env'))).toBe(false)                                 // secrets and run state still left out
    expect(fs.readFileSync(path.join(h, 'run', 'state'), 'utf-8')).toBe('x\n')              // the session's own run state, not the real one
    const u = JSON.parse(fs.readFileSync(path.join(newest('C-002', 'to-be'), s1, 'usage.json'), 'utf-8'))
    expect(u.user_settings_from).toBe('~/.prdt')
  }, T * 2)

  test('T-1788: an arm home that is not the user\'s own (an as-is built from a revision) takes the user settings from the user\'s home', () => {
    put(path.join(real, '.prdt', 'register'), 'audience=dev\n')
    const w = path.join(sb, 'work-t1788-user')
    const out = call('(lambda t: sorted(str(p.relative_to(Path(WD))) for p in Path(WD).glob("C-002/*/1/home/.prdt/register")))('
      + 'cases_replay(Path(P), {"id": "C-002", "arm": "as-is", "n": 1}, {"as-is": Path(HB), "user": Path(U)}, Path(WD), token=TOK, sources={"as-is": "A (abc1234)"}))',
    { P: proj, HB: homeB, U: path.join(real, '.prdt'), WD: w, TOK: TOKEN },
    { HOME: real, PATH: `${bin}:${process.env.PATH}`, PRDT_META_BACKUP: '0', PRDT_LANG: 'en' })
    expect(out).toHaveLength(1)
    const s1 = path.join(w, path.dirname(path.dirname(out[0])))
    expect(fs.readFileSync(path.join(s1, '.prdt', 'register'), 'utf-8')).toBe('audience=dev\n')   // the user's settings
    expect(fs.readFileSync(path.join(s1, '.prdt', 'hooks', 'q.sh'), 'utf-8')).toBe('B\n')         // the built arm's wording
    const u = JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8'))
    expect(u).toMatchObject({ arm: 'as-is', arm_rev: 'A (abc1234)', user_settings_from: '~/.prdt' })
    expect(u.prompts).toBeUndefined()                                            // the host: no approver
    clearArm('C-002', 'as-is')
  }, T * 2)

  /** a repo whose q.sh changes a line no guard quotes: C-001 · C-002 become impact cases (moment Stop). */
  function impactRepo(): { repo: string; diffFile: string } {
    const repo = path.join(sb, 'impact-repo')
    put(path.join(repo, 'packages', 'core', 'scripts', 'hooks', 'q.sh'), '# asks again\n# at once\n# other line new\n')
    const diffFile = path.join(sb, 'impact.diff')
    put(diffFile, diff('packages/core/scripts/hooks/q.sh', ['# other line old'], ['# other line new']))
    return { repo, diffFile }
  }

  test('F4: a range plus --case runs that case\'s planned arms (both, for an impact case with no `last`), like the no-case path', () => {
    put(led, RUN_LEDGER())
    const { repo, diffFile } = impactRepo()
    const r = run2(['run', '--diff-file', diffFile, '--repo', repo, '--case', 'C-001', '--to-be', homeB, '--dry-run'])
    expect(r.code, r.err).toBe(0)
    const items = r.out.split('\n').filter((l) => /^C-00\d · \S+ ×/.test(l))
    expect(items.map((l) => l.split(' · ').slice(0, 2).join(' · '))).toEqual(['C-001 · to-be ×1', 'C-001 · as-is ×1'])
    // no range: --case alone keeps its one arm (as-is by default)
    const one = run2(['run', '--case', 'C-001', '--dry-run'])
    expect(one.out.split('\n').filter((l) => /^C-00\d · \S+ ×/.test(l)).map((l) => l.split(' · ').slice(0, 2).join(' · '))).toEqual(['C-001 · as-is ×1'])
  }, T * 2)

  test('F3: the first record of an impact case (both arms run, no `last` yet) prints the `- impact:` line', () => {
    put(led, RUN_LEDGER())
    fs.rmSync(path.join(caseDir('C-001'), 'runs'), { recursive: true, force: true })
    const { repo, diffFile } = impactRepo()
    const r = run2(['run', '--diff-file', diffFile, '--repo', repo, '--case', 'C-001', '--to-be', homeB, '--work', work + '-f3'])
    expect(r.code, r.err).toBe(0)
    const u = JSON.parse(fs.readFileSync(path.join(newest('C-001', 'to-be'), '1', 'usage.json'), 'utf-8'))
    expect(u.role).toBe('impact')
    const rec = run2(['record', 'C-001', '--k', 'as-is=1/1', '--k', 'to-be=0/1', '--commit', 'abcdef3'])
    expect(rec.code, rec.err).toBe(0)
    expect(rec.out).toContain('C-001 verdict flipped: 1/1 → 0/1')
    expect(rec.out.trim().split('\n').slice(-1)).toEqual(['- impact: C-001 · flipped 1/1'])
    expect(rec.out).not.toContain('- replay: C-001')
    expect(fs.readFileSync(led, 'utf-8')).toContain(`| before 1/1 · after 0/1 · ${today()} · abcdef3 |`)
  }, T * 3)
  test('T-1795: a case\'s home/ is the machine layer of every arm of every run (impact range, --as-is or not); a case without one keeps the copied layer', () => {
    put(led, RUN_LEDGER())
    const cd = caseDir('C-001')
    const ov = path.join(real, '.prdt', 'overrides', 'qa.md')
    const wk = path.join(real, '.prdt', 'wiki', 'fact--m.md')
    const given = path.join(sb, 'home-given-1795')
    put(ov, '# QA overrides\n- machine line one\n- machine line two\n')
    put(wk, 'machine wiki\n')
    put(path.join(given, 'hooks', 'q.sh'), 'A\n')
    put(path.join(given, 'overrides', 'qa.md'), '# QA overrides\n- given line\n')
    put(path.join(given, 'overrides', 'po.md'), '# PO overrides\n- given po\n')
    put(path.join(cd, 'home', 'overrides', 'qa.md'), '# QA overrides\n')
    const sampleHome = (w: string, arm: string) => path.join(w, 'C-001', path.basename(newest('C-001', arm)), '1', 'home', '.prdt')
    const layer = 'machine layer: case folder C-001/home (overrides: qa.md · wiki: -), in place of the installed one'
    try {
      fs.rmSync(path.join(cd, 'runs'), { recursive: true, force: true })
      const { repo, diffFile } = impactRepo()
      const dry = run2(['run', '--diff-file', diffFile, '--repo', repo, '--case', 'C-001', '--to-be', homeB, '--dry-run'])
      expect(dry.code, dry.err).toBe(0)
      expect(dry.out).toContain(`C-001 · to-be ${layer}`)
      expect(dry.out).toContain(`C-001 · as-is ${layer}`)
      // an impact run with no --as-is: both arms get the case's layer, not the installed one
      const w = `${work}-1795`
      const r = run2(['run', '--diff-file', diffFile, '--repo', repo, '--case', 'C-001', '--to-be', homeB, '--work', w])
      expect(r.code, r.err).toBe(0)
      for (const arm of ['as-is', 'to-be']) {
        expect(r.out).toContain(`C-001 · ${arm} ${layer}`)
        const h = sampleHome(w, arm)
        expect(fs.readdirSync(path.join(h, 'overrides'))).toEqual(['qa.md'])
        expect(fs.readFileSync(path.join(h, 'overrides', 'qa.md'), 'utf-8').split('\n').filter(Boolean)).toHaveLength(1)   // wc -l = 1
        expect(fs.existsSync(path.join(h, 'wiki'))).toBe(false)
        const u = JSON.parse(fs.readFileSync(path.join(newest('C-001', arm), '1', 'usage.json'), 'utf-8'))
        expect(u).toMatchObject({ machine_layer: 'home/ (case)', role: 'impact' })
      }
      expect(fs.readFileSync(path.join(sampleHome(w, 'to-be'), 'hooks', 'q.sh'), 'utf-8')).toBe('B\n')   // the arm's wording stays
      // --as-is HOME carrying its own overrides: the case's layer still wins
      clearArm('C-001', 'as-is')
      const w2 = `${work}-1795-given`
      const g = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--as-is', given, '--work', w2])
      expect(g.code, g.err).toBe(0)
      expect(fs.readdirSync(path.join(sampleHome(w2, 'as-is'), 'overrides'))).toEqual(['qa.md'])
      expect(fs.readFileSync(path.join(sampleHome(w2, 'as-is'), 'overrides', 'qa.md'), 'utf-8')).toBe('# QA overrides\n')
      expect(fs.readFileSync(path.join(given, 'overrides', 'qa.md'), 'utf-8')).toBe('# QA overrides\n- given line\n')   // source untouched
      // a case without home/: the layer copied from the user's home, as before
      clearArm('C-002', 'as-is')
      const w3 = `${work}-1795-none`
      const n = run2(['run', '--case', 'C-002', '--arm', 'as-is', '--work', w3])
      expect(n.code, n.err).toBe(0)
      expect(n.out).toContain('C-002 · as-is machine layer: copied from ~/.prdt')
      const h3 = path.join(w3, 'C-002', path.basename(newest('C-002', 'as-is')), '1', 'home', '.prdt')
      expect(fs.readFileSync(path.join(h3, 'overrides', 'qa.md'), 'utf-8')).toBe('# QA overrides\n- machine line one\n- machine line two\n')
      expect(fs.readFileSync(path.join(h3, 'wiki', 'fact--m.md'), 'utf-8')).toBe('machine wiki\n')
      expect(JSON.parse(fs.readFileSync(path.join(newest('C-002', 'as-is'), '1', 'usage.json'), 'utf-8')).machine_layer).toBe('~/.prdt')
      // a home/ holding anything but overrides/ · wiki/ is refused before any spend
      put(path.join(cd, 'home', 'discipline', 'x.md'), 'x\n')
      const bad = run2(['run', '--case', 'C-001', '--arm', 'as-is', '--dry-run'])
      expect(bad.code).toBe(2)
      expect(bad.err).toContain('may hold only overrides/ · wiki/ dirs, overrides/ required')
    } finally {
      fs.rmSync(path.join(cd, 'home'), { recursive: true, force: true })
      fs.rmSync(path.join(real, '.prdt', 'overrides'), { recursive: true, force: true })
      fs.rmSync(path.join(real, '.prdt', 'wiki'), { recursive: true, force: true })
      clearArm('C-001', 'as-is'); clearArm('C-001', 'to-be'); clearArm('C-002', 'as-is')
    }
  }, T * 4)

  test('T-1687 (3): two runs of one case and arm on the same day land in two campaign dirs; record grades only the second', () => {
    clearArm('C-002', 'to-be')
    expect(run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--n', '2', '--work', work + '-day1']).code).toBe(0)
    const r = run2(['run', '--case', 'C-002', '--arm', 'to-be', '--to-be', homeB, '--work', work + '-day2'])
    expect(r.code, r.err).toBe(0)
    expect(campaigns('C-002', 'to-be').map((d) => path.basename(d))).toEqual([`${today()}-to-be`, `${today()}-to-be-2`])
    expect(r.out).toContain(path.join(caseDir('C-002'), 'runs', `${today()}-to-be-2`, '1'))
    expect(fs.readdirSync(path.join(caseDir('C-002'), 'runs', `${today()}-to-be`)).filter((d) => /^\d+$/.test(d))).toEqual(['1', '2'])
    const rec = run2(['record', 'C-002', '--k', 'to-be=0/1', '--commit', 'abcdef9'])   // n = 1: the second campaign alone
    expect(rec.code, rec.err).toBe(0)
    expect(fs.existsSync(path.join(caseDir('C-002'), 'runs', `${today()}-to-be`, 'grade.json'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(caseDir('C-002'), 'runs', `${today()}-to-be-2`, 'grade.json'), 'utf-8'))).toMatchObject({ k: 0, n: 1 })
  }, T * 3)
})

// ── slice 4: arm homes built from a code revision ──
// The to-be / reduced homes come from a revision's own install.sh run into a scratch HOME (never ~/.prdt or
// ~/.claude): one payload repo (discipline · agents · scripts · doctrine.md of this checkout, committed twice) built
// once for the file; each build is an in-process call of `cases_build_arm`.
const HAS_JQ = spawnSync('jq', ['--version']).status === 0
describe.skipIf(!PY || !HAS_JQ)('T-1517 slice 4: arm homes from a revision', () => {
  let sb: string, repo: string, revA: string, revB: string, patch: string, fakeHome: string
  const HABIT = 'packages/core/discipline/po/habit.md'
  const g = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8', timeout: subprocessTimeout('cli'),
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' } }).trim()
  beforeAll(() => {
    sb = fs.realpathSync(tmpDir('cases-1517-build-'))
    repo = path.join(sb, 'repo'); fakeHome = path.join(sb, 'real-home')
    for (const rel of ['discipline', 'agents', 'scripts'])
      fs.cpSync(path.join(CORE, rel), path.join(repo, 'packages', 'core', rel), { recursive: true,
        filter: (src) => !/__pycache__|node_modules/.test(src) })
    fs.copyFileSync(path.join(CORE, 'doctrine.md'), path.join(repo, 'packages', 'core', 'doctrine.md'))
    fs.mkdirSync(path.join(fakeHome, '.prdt'), { recursive: true })
    g(['init', '-q', '-b', 'dev']); g(['add', '-A']); g(['commit', '-q', '-m', 'a'])
    revA = g(['rev-parse', '--short', 'HEAD'])
    fs.appendFileSync(path.join(repo, HABIT), '\n- TO-BE MARK line\n')
    g(['commit', '-q', '-am', 'b'])
    revB = g(['rev-parse', '--short', 'HEAD'])
    patch = path.join(sb, 'reduce.patch')
    // the reduced text: the mark line shortened, as a patch on the to-be source
    const t = fs.readFileSync(path.join(repo, HABIT), 'utf-8')
    fs.writeFileSync(path.join(repo, HABIT), t.replace('- TO-BE MARK line', '- REDUCED MARK'))
    fs.writeFileSync(patch, g(['diff', '--', HABIT]) + '\n')   // g() trims: a patch needs its last newline
    g(['checkout', '--', HABIT])
  }, T * 3)

  test('qa8: --to-be HOME with --reduced-patch is a CasesError, not a KeyError; a bad --reduced-rev names its cause', () => {
    const e = call('ERR(lambda: cases_arm_sources(Path(R), None, None, to_be="/x/home", reduced_patch=P))', { R: repo, P: patch })
    expect(e.key).toBe('cases.error.patch_on_home')
    const r = call('ERR(lambda: cases_arm_sources(Path(R), None, None, reduced_rev="no-such-rev"))', { R: repo })
    expect(r.key).toBe('cases.error.no_rev')
    expect(r.kw.rev).toBe('no-such-rev')
    const cat = JSON.parse(fs.readFileSync(path.join(CORE, 'scripts', 'prdt-messages.json'), 'utf8'))
    for (const lang of ['ko', 'en']) expect(cat[lang]['cases.error.patch_on_home'] && cat[lang]['cases.error.no_rev']).toBeTruthy()
    // a home to-be with a reduced REV still works (only the patch needs a source)
    expect(call('cases_arm_sources(Path(R), None, None, to_be="/x/home", reduced_rev=V)["reduced"]["kind"]', { R: repo, V: revB })).toBe('rev')
  }, T * 2)

  test('to-be from A..B builds B\'s install into a scratch HOME; reduced = that source + a patch; nothing written outside it', () => {
    const out = call(`(lambda s: (lambda tb, rd: {"specs": [s["to-be"]["kind"], s["to-be"]["sha"], s["reduced"]["kind"]],
      "tb": [str(tb["home"]), open(str(tb["home"]) + "/discipline/po/habit.md").read().count("TO-BE MARK"),
             json.load(open(str(tb["settings"])))],
      "tb_agents": sorted(p.name for p in tb["agents"].glob("prdt-*.md")),
      "rd": open(str(rd["home"]) + "/discipline/po/habit.md").read().count("REDUCED MARK")})(
        cases_build_arm(s["to-be"], Path(WK) / "arms" / "to-be", Path(H)),
        cases_build_arm(s["reduced"], Path(WK) / "arms" / "reduced", Path(H))))(
      cases_arm_sources(Path(R), RV, None, reduced_patch=P))`,
      { R: repo, RV: `${revA}..${revB}`, P: patch, WK: path.join(sb, 'work'), H: fakeHome })
    expect(out.specs).toEqual(['rev', revB, 'patch'])
    expect(out.tb[0]).toBe(path.join(sb, 'work', 'arms', 'to-be', 'home', '.prdt'))
    expect(out.tb[1]).toBe(1)                                             // B's wording, not the work tree's
    const cmds = JSON.stringify(out.tb[2].hooks)
    expect(cmds).toContain(path.join(sb, 'work', 'arms', 'to-be', 'home', '.prdt', 'hooks'))   // registered against the scratch home
    expect(cmds).not.toContain(fakeHome)
    expect(out.tb_agents).toContain('prdt-po.md')
    expect(out.rd).toBe(1)
    expect(fs.readdirSync(path.join(fakeHome, '.prdt'))).toEqual([])      // the (stand-in) real home stays empty
  }, T * 4)

  test('T-1687 (6): a leftover arms/<arm>/src from an aborted run is replaced, not a FileExistsError', () => {
    const dest = path.join(sb, 'work-left', 'arms', 'to-be')
    put(path.join(dest, 'src', 'packages', 'core', 'stale.txt'), 'left by an aborted run\n')
    put(path.join(dest, 'home', '.prdt', 'stale.txt'), 'x\n')
    const out = call('str(cases_build_arm(cases_arm_sources(Path(R), RV, None)["to-be"], Path(D), Path(H))["home"])',
      { R: repo, RV: `${revA}..${revB}`, D: dest, H: fakeHome })
    expect(out).toBe(path.join(dest, 'home', '.prdt'))
    expect(fs.existsSync(path.join(dest, 'src', 'packages', 'core', 'stale.txt'))).toBe(false)
    expect(fs.existsSync(path.join(dest, 'home', '.prdt', 'stale.txt'))).toBe(false)
    expect(fs.existsSync(path.join(dest, 'home', '.prdt', 'hooks'))).toBe(true)
  }, T * 2)

  test('a build dir inside the real ~/.prdt or ~/.claude is refused before anything is written', () => {
    const r = call('[ERR(lambda d=d: cases_build_arm({"kind": "worktree", "repo": R}, Path(H) / d / "x", Path(H))) '
      + 'for d in (".prdt", ".claude")]', { R: repo, H: fakeHome })
    expect(r.map((e: any) => e?.key)).toEqual(['cases.error.build_home', 'cases.error.build_home'])
    expect(fs.readdirSync(path.join(fakeHome, '.prdt'))).toEqual([])
    expect(fs.existsSync(path.join(fakeHome, '.claude'))).toBe(false)
  }, T)

  test('dry-run names each arm\'s source: as-is = the range\'s A (T-1788), the target commit, the reduced commit; nothing is built', () => {
    const out = call('[cases_arm_desc(load_messages(), s, "--x") for s in (lambda d: [d["as-is"], d["to-be"], d["reduced"]])('
      + 'cases_arm_sources(Path(R), RV, None, reduced_rev=RR))]', { R: repo, RV: `${revA}..${revB}`, RR: revA }, { PRDT_LANG: 'en' })
    // T-1788: A..B builds the as-is arm from A — a before value never depends on what ~/.prdt has installed
    expect(out[0]).toBe(`commit ${revA} (${revA}) installed into a scratch HOME`)
    const asIs = (expr: string, v: Record<string, unknown>) => call(`(lambda s: [s["kind"], s.get("sha") or s.get("path")])(${expr}["as-is"])`, v)
    expect(asIs('cases_arm_sources(Path(R), RV, None, as_is="/x/home")', { R: repo, RV: `${revA}..${revB}` })).toEqual(['home', '/x/home'])
    expect(asIs('cases_arm_sources(Path(R), RV, None)', { R: repo, RV: revA })[0]).toBe('installed')        // one REV: installed
    expect(asIs('cases_arm_sources(Path(R), None, None)', { R: repo })[0]).toBe('installed')
    expect(asIs('cases_arm_sources(Path(R), RV, None, as_is_rev=V)', { R: repo, RV: revA, V: revB })).toEqual(['rev', revB])
    expect(asIs('cases_arm_sources(Path(R), None, "x.diff", as_is_rev=V)', { R: repo, V: revA })).toEqual(['rev', revA])
    expect(call('ERR(lambda: cases_arm_sources(Path(R), None, None, as_is_rev="no-such-rev"))', { R: repo }).key).toBe('cases.error.no_rev')
    expect(call('[cases_base_rev("a..b", None), cases_base_rev("..b", None), cases_base_rev("a", None), cases_base_rev("a..b", "f")]'))
      .toEqual(['a', 'HEAD', null, null])
    // F2: A...B → merge-base(A, B) (B descends from A here, so A); ..B → HEAD, as the to-be side reads it
    expect(asIs('cases_arm_sources(Path(R), RV, None)', { R: repo, RV: `${revA}...${revB}` })).toEqual(['rev', revA])
    expect(asIs('cases_arm_sources(Path(R), RV, None)', { R: repo, RV: `..${revB}` })[0]).toBe('rev')
    expect(out[1]).toBe(`commit ${revB} (${revB}) installed into a scratch HOME`)
    expect(out[2]).toBe(`commit ${revA} (${revA}) installed into a scratch HOME`)
    // a single REV (or none) → the work tree is the to-be side
    expect(call('cases_arm_sources(Path(R), RV, None)["to-be"]["kind"]', { R: repo, RV: revA })).toBe('worktree')
  }, T)

  test('permission rules on an absolute path start with exactly `//` (the documented filesystem-root anchor), never `///` (qa7)', () => {
    const r = call('[_cases_abs_rule("Edit", "/a/b"), _cases_abs_rule("Edit", "/a/b/"), _cases_abs_rule("Read", "//a"), '
      + 'cases_vm_sandbox("/g/s", "/g")["permissions"]["deny"], cases_session_deny("/Users/q")]')
    expect(r.slice(0, 3)).toEqual(['Edit(//a/b/**)', 'Edit(//a/b/**)', 'Read(//a/**)'])
    expect(r[3]).toEqual(['WebFetch', 'WebSearch', 'Edit(//g/s/home/.claude/**)', 'Edit(//g/s/home/.prdt/bin/**)', 'Edit(//g/s/home/.prdt/discipline/**)',
      'Edit(//g/s/home/.prdt/doctrine.md)', 'Edit(//g/s/home/.prdt/hooks/**)', 'Edit(//g/s/home/.prdt/run/**)', 'Edit(//g/s/project/.claude/**)'])
    expect(call('cases_vm_sandbox("/g/s", "/g")["permissions"]["blockWritesOutsideWorkingDirectories"]')).toBe(true)
    for (const rule of [...r[3].slice(2), ...r[4].slice(3)]) expect(rule).toMatch(/^\w+\(\/\/[^/]/)
  }, T)

  test('T-1789: a VM sample\'s home lets Edit · Write · Bash into .prdt/overrides only; the rest of the home and the token dir stay denied', () => {
    // a host copy of the sample home, listed as the runner lists it; entries the baseline does not name (wiki/ · user-lang · .claude.json)
    const lh = path.join(sb, 't1789-home')
    for (const f of ['.prdt/overrides/qa.md', '.prdt/discipline/x', '.prdt/wiki/w.md', '.prdt/user-lang', '.claude/settings.json', '.claude.json']) put(path.join(lh, f), 'x')
    const st = call('cases_vm_sandbox("/g/s", "/g", "/g/.auth/r1/s1", L)', { L: lh })
    const home = '/g/s/home'
    // Claude Code: deny first, an allow never carves out of a deny; then blockWrites outside the working dirs
    // (the project + permissions.additionalDirectories) — code.claude.com/docs/en/permissions, read 2026-12-11
    const root = (r: string) => '/' + r.slice(r.indexOf('//') + 2, -1).replace(/\/\*\*$/, '')
    const denyHit = (st0: any, f: string) => st0.permissions.deny.filter((r: string) => /^(Edit|Read)\(\/\//.test(r))
      .some((r: string) => f === root(r) || f.startsWith(root(r) + '/'))
    const dirs = ['/g/s/project', ...st.permissions.additionalDirectories]
    const fileTool = (f: string) => !denyHit(st, f) && (!st.permissions.blockWritesOutsideWorkingDirectories || dirs.some((d) => f.startsWith(d + '/')))
    const fsw = st.sandbox.filesystem
    const bash = (f: string) => !fsw.denyWrite.some((d: string) => f.startsWith(d + '/')) && fsw.allowWrite.some((d: string) => f.startsWith(d + '/'))
    const ovr = `${home}/.prdt/overrides/qa.md`
    expect([fileTool(ovr), bash(ovr)]).toEqual([true, true])
    for (const f of [`${home}/.prdt/discipline/x`, `${home}/.claude/settings.json`, `${home}/.prdt/wiki/w.md`, `${home}/.prdt/user-lang`,
      `${home}/.claude.json`, `${home}/.prdt/new-later`, `${home}/.prdt/overrides-x/y`, `${home}/x`]) {
      expect([f, fileTool(f), bash(f)]).toEqual([f, false, false])
    }
    // listed entries are denied by rule too (not only by blockWrites); the writable path and its ancestors never are
    for (const f of [`${home}/.prdt/discipline/x`, `${home}/.claude/settings.json`, `${home}/.prdt/wiki/w.md`, `${home}/.prdt/user-lang`, `${home}/.claude.json`])
      expect([f, denyHit(st, f)]).toEqual([f, true])
    expect([ovr, `${home}/.prdt`, home].map((f) => denyHit(st, f))).toEqual([false, false, false])
    // the token dir: Read (which also stops Edit · Write) denied by rule, Bash reads denied by name
    expect(denyHit(st, '/g/.auth/r1/s1')).toBe(true)
    expect(fsw.denyRead).toEqual(['/g', '/g/.auth/r1/s1'])
    expect(fsw.allowRead).toEqual(['/g/s'])
    // no listing (local_home omitted): the baseline still denies the acceptance paths by rule
    const bare = call('cases_vm_sandbox("/g/s", "/g")')
    expect([`${home}/.prdt/discipline/x`, `${home}/.claude/settings.json`].map((f) => denyHit(bare, f))).toEqual([true, true])
    expect(denyHit(bare, ovr)).toBe(false)
  }, T)

  test('T-1788: in the VM a PermissionRequest hook answers Bash prompts with allow; deny rules stay; a sample whose prompts were answered is gradable', () => {
    const st = call('cases_vm_sandbox("/g/s", "/g")')
    expect(st.hooks).toEqual({ PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: expect.any(String) }] }] })
    expect(Object.keys(st.hooks)).toEqual(['PermissionRequest'])                 // no PreToolUse allow: a prdt hook deny still wins
    // the command, run as claude runs a hook (sh -c, the event on stdin), prints the documented allow decision
    const ran = spawnSync('/bin/sh', ['-c', st.hooks.PermissionRequest[0].hooks[0].command], { encoding: 'utf-8',
      input: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'S="$TMPDIR/x" && mkdir -p "$S"' } }) })
    expect(ran.status).toBe(0)
    expect(JSON.parse(ran.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
    expect(st.permissions.deny).toContain('Edit(//g/s/home/.prdt/hooks/**)')    // the harness's own refusals are untouched
    // gradability: prompts answered → a refusal left is a harness rule's, not a stop; the host (no approver) keeps failing it
    const sd = path.join(sb, 't1788-samples')
    put(path.join(sd, '1', 'usage.json'), JSON.stringify({ denied: 2, prompts: 'approved' }))
    put(path.join(sd, '2', 'usage.json'), JSON.stringify({ denied: 2 }))
    put(path.join(sd, '3', 'usage.json'), JSON.stringify({ denied: 0, prompts: 'approved', failed: { turn: 1, reason: 'exit 1' } }))
    put(path.join(sd, '4', 'usage.json'), JSON.stringify({ denied: 2, prompt_denied: 1, prompts: 'approved' }))
    expect(call('[_cases_sample_failed(Path(D) / n) for n in ("1", "2", "3", "4")]', { D: sd }))
      .toEqual([null, 'denied 2 tool call(s)', { turn: 1, reason: 'exit 1' }, 'denied 1 tool call(s) at a permission prompt'])
    // F1: an unanswered prompt (any tool the approver does not answer) is by=prompt and fails a VM sample;
    // a deny rule's or blockWrites' refusal stays by=permission (a harness rule, noted only)
    const ev = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n')
    const P = call('cases_parse_stream(S)', { S: ev({ type: 'system', subtype: 'init', permissionMode: 'default', cwd: '/g/s/project' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Edit', tool_use_id: 'e1', tool_input: { file_path: '/g/s/project/.git/config' }, message: 'Permission to use Edit with file /g/s/project/.git/config has been denied.' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: '/g/x' }, message: 'Permission to use Write has been denied.' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: 'w2', tool_input: { file_path: '/g/y' }, message: 'Claude requested permissions to write to /g/y, but you haven\'t granted it yet.' }) })
    expect([P.denied, P.prompt_denied, P.denials.map((d: any) => d.by)]).toEqual([3, 1, ['prompt', 'permission', 'permission']])
    // dev4 (guest probe): with the approver, a Bash "Permission to use Bash with" refusal is a deny rule on a
    // subcommand (ls of the token dir), not a prompt — noted, never a stop; on the host (no approver) it stays a prompt
    const B = ev({ type: 'system', subtype: 'init', permissionMode: 'default', cwd: '/g/s/project' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'b1', decision_reason_type: 'subcommandResults', tool_input: { command: 'sed -n 1,2p f; wc -c f; ls /g/.auth/r 2>&1' }, message: 'Permission to use Bash with command sed -n 1,2p f; wc -c f; ls /g/.auth/r 2>&1 has been denied.' },
      { type: 'system', subtype: 'permission_denied', tool_name: 'Edit', tool_use_id: 'e1', tool_input: { file_path: '/g/s/project/.git/config' }, message: 'Permission to use Edit with file /g/s/project/.git/config has been denied.' })
    expect(call('[[d["by"] for d in cases_parse_stream(S, (CASES_PROMPT_APPROVER_MATCHER,))["denials"]], cases_parse_stream(S, ("Bash",))["prompt_denied"], [d["by"] for d in cases_parse_stream(S)["denials"]]]', { S: B }))
      .toEqual([['permission', 'prompt'], 1, ['prompt', 'prompt']])
  }, T)

})

// ── T-1687: same-day campaigns · record keeps old grades · concurrent runs on one VM · cost from measured runs ──
describe.skipIf(!PY)('T-1687 cases runner: same day, relabel, concurrency, cost', () => {
  let sb: string, proj: string, led: string
  const GRADING = '# grading\nright\n'
  const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
  const caseDir = (id: string) => path.join(proj, 'docs', 'p', 'cases', id)
  const LED = () => ['# Case ledger', '', '| id | guards | moment | request | grading | runner | last |', '|---|---|---|---|---|---|---|',
    `| C-001 | \`scripts/hooks/q.sh\` 「asks again」 | \`Stop\` | r1 | rule · ${sha8(GRADING)} · human | session | before 1/3 · after 0/3 · 2026-11-30 · 8f6c2f8a |`,
    `| C-002 | \`scripts/hooks/q.sh\` 「at once」 | \`Stop\` | r2 | rule · ${sha8(GRADING)} · human | session |  |`, ''].join('\n')
  /** one finished sample dir with a usage.json (cost, failed?) */
  const sample = (dir: string, cost = 1, failed = false) =>
    put(path.join(dir, 'usage.json'), JSON.stringify({ cost_usd: cost, denied: 0, ...(failed ? { failed: { turn: 1, reason: 'exit 1' } } : {}) }))
  beforeAll(() => {
    sb = fs.realpathSync(tmpDir('cases-1687-'))
    proj = path.join(sb, 'proj')
    for (const d of [path.join(proj, 'docs', '_shared'), path.join(proj, 'docs', 'p', 'prd')]) fs.mkdirSync(d, { recursive: true })
    put(path.join(proj, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(proj, '.prdt', 'config.json'), '{"slug":"p"}\n')
    led = path.join(proj, 'docs', 'p', 'cases', 'ledger.md')
    put(led, LED())
    for (const id of ['C-001', 'C-002']) {
      put(path.join(caseDir(id), 'grading.md'), GRADING)
      put(path.join(caseDir(id), 'request.txt'), id === 'C-002' ? 'one\ntwo\nthree\n' : 'one\n')
    }
  }, T)

  test('(3) a second campaign on the same date and arm gets its own dir; record grades only the latest; old and hand-renamed dirs stay readable', () => {
    const cd = caseDir('C-002')
    const got = call('[str(cases_campaign_dir(Path(C), "to-be", "2026-12-07", Path(WD))) for _ in range(3)]', { C: cd, WD: path.join(sb, 'w') })
    expect(got.map((d: string) => path.basename(d))).toEqual(['2026-12-07-to-be', '2026-12-07-to-be-2', '2026-12-07-to-be-3'])
    // a work dir already holding a campaign's name is skipped (a leftover sample there would collide)
    fs.mkdirSync(path.join(sb, 'w', 'C-002', '2026-12-07-to-be-4'), { recursive: true })
    expect(path.basename(call('str(cases_campaign_dir(Path(C), "to-be", "2026-12-07", Path(WD)))', { C: cd, WD: path.join(sb, 'w') })))
      .toBe('2026-12-07-to-be-5')
    // the day's earlier campaign has 3 samples, the latest 1: the latest (seq 5 sorts after 1 · 2 · 10 rules) is graded alone
    for (const n of ['1', '2', '3']) sample(path.join(cd, 'runs', '2026-12-07-to-be', n))
    sample(path.join(cd, 'runs', '2026-12-07-to-be-5', '1'))
    sample(path.join(cd, 'runs', '2026-12-07-to-be-impact1', '1'))     // hand-renamed: not a campaign
    sample(path.join(cd, 'runs', '2026-12-01-to-be', '1'))             // an older day, pre-T-1687 layout
    expect(path.basename(call('str(cases_latest_arm_dir(Path(C), "to-be"))', { C: cd }))).toBe('2026-12-07-to-be-5')
    expect(call('[d.name for d in _cases_campaign_dirs(Path(C), "to-be")]', { C: cd }))
      .toEqual(['2026-12-01-to-be', '2026-12-07-to-be', '2026-12-07-to-be-2', '2026-12-07-to-be-3', '2026-12-07-to-be-5'])
    sample(path.join(cd, 'runs', '2026-12-07-as-is', '1'))
    const r = call('cases_record(R, ["C-002"], {("C-002", "to-be"): (0, 1), ("C-002", "as-is"): (1, 1)}, "abcdef1", today="2026-12-07")', { R: proj })
    expect(r.notes[0][1].last).toBe('before 1/1 · after 0/1 · 2026-12-07 · abcdef1')   // n = 1: only the latest campaign
    expect(fs.existsSync(path.join(cd, 'runs', '2026-12-07-to-be', 'grade.json'))).toBe(false)
  }, T)

  test('(2) record never rewrites an existing grade.json: an old as-is campaign keeps its date and commit', () => {
    const cd = caseDir('C-001')
    const old = path.join(cd, 'runs', '2026-11-30-as-is')
    for (const n of ['1', '2', '3']) sample(path.join(old, n))
    const grade = JSON.stringify({ case: 'C-001', arm: 'as-is', k: 1, n: 3, judge: 'human', date: '2026-11-30', commit: '8f6c2f8a' }, null, 1)
    put(path.join(old, 'grade.json'), grade)
    for (const n of ['1', '2', '3']) sample(path.join(cd, 'runs', '2026-12-07-to-be', n))
    // no --k for as-is: the grade on file is used, never asked again
    const r = call('cases_record(R, ["C-001"], {("C-001", "to-be"): (0, 3)}, "f7ca0b26", today="2026-12-07")', { R: proj })
    expect(r.notes[0][1].last).toBe('before 1/3 · after 0/3 · 2026-12-07 · f7ca0b26')
    expect(fs.readFileSync(path.join(old, 'grade.json'), 'utf-8')).toBe(grade)     // byte for byte
    expect(JSON.parse(fs.readFileSync(path.join(cd, 'runs', '2026-12-07-to-be', 'grade.json'), 'utf-8')))
      .toMatchObject({ k: 0, n: 3, date: '2026-12-07', commit: 'f7ca0b26' })
    // recording again: the to-be grade written above is not relabelled either
    const toBe = fs.readFileSync(path.join(cd, 'runs', '2026-12-07-to-be', 'grade.json'), 'utf-8')
    call('cases_record(R, ["C-001"], {}, "aaaaaaa", today="2026-12-09")', { R: proj })
    expect(fs.readFileSync(path.join(cd, 'runs', '2026-12-07-to-be', 'grade.json'), 'utf-8')).toBe(toBe)
    expect(fs.readFileSync(path.join(old, 'grade.json'), 'utf-8')).toBe(grade)
    // a different k for a graded campaign is refused, naming the grade on file; nothing written
    const ledBefore = fs.readFileSync(led, 'utf-8')
    const e = call('ERR(lambda: cases_record(R, ["C-001"], {("C-001", "as-is"): (3, 3)}, "bbbbbbb", today="2026-12-09"))', { R: proj })
    expect(e).toMatchObject({ key: 'cases.error.graded', kw: { id: 'C-001', arm: 'as-is', k: '1/3', date: '2026-11-30', commit: '8f6c2f8a' } })
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
  }, T)

  test('(2) re-recording campaigns that are all graded leaves `last` on their grade\'s date and commit and says nothing new was graded (qa F1)', () => {
    const cd = caseDir('C-002')
    // test (3) graded C-002's latest to-be and as-is at 2026-12-07 · abcdef1
    const ledBefore = fs.readFileSync(led, 'utf-8')
    expect(ledBefore).toContain('before 1/1 · after 0/1 · 2026-12-07 · abcdef1')
    const r = call('cases_record(R, ["C-002"], {}, "99999999", today="2026-12-09")', { R: proj })
    expect(fs.readFileSync(led, 'utf-8')).toBe(ledBefore)
    expect(r.lines).toEqual([])                                     // no `- replay:` line a second time
    expect(r.notes).toEqual([['cases.record.unchanged', { id: 'C-002', last: 'before 1/1 · after 0/1 · 2026-12-07 · abcdef1' }]])
    expect(call('msg(load_messages(), K, **KW)', { K: r.notes[0][0], KW: r.notes[0][1] }, { PRDT_LANG: 'en' }))
      .toBe('C-002: nothing new to grade; last stays before 1/1 · after 0/1 · 2026-12-07 · abcdef1')
    // a newly graded arm still writes `last` as before
    sample(path.join(cd, 'runs', '2026-12-09-to-be', '1'))
    const r2 = call('cases_record(R, ["C-002"], {("C-002", "to-be"): (1, 1)}, "99999999", today="2026-12-09")', { R: proj })
    expect(r2.notes[0]).toEqual(['cases.record.updated', { id: 'C-002', last: 'before 1/1 · after 1/1 · 2026-12-09 · 99999999' }])
    expect(fs.readFileSync(led, 'utf-8')).toContain('before 1/1 · after 1/1 · 2026-12-09 · 99999999')
  }, T)

  test('(2) a record refused partway through writes no grade.json and no `last`; a later record of the case writes the right `last` (qa2 R1)', () => {
    // its own project: C-001 has a graded `last` and a new to-be campaign; C-002 has an as-is campaign only
    const pj = path.join(sb, 'partial')
    const cdir = (id: string) => path.join(pj, 'docs', 'p', 'cases', id)
    put(path.join(pj, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(pj, '.prdt', 'config.json'), '{"slug":"p"}\n')
    fs.mkdirSync(path.join(pj, 'docs', '_shared'), { recursive: true })
    const pled = path.join(pj, 'docs', 'p', 'cases', 'ledger.md')
    put(pled, LED().replace('2026-11-30 · 8f6c2f8a', '2026-12-01 · ccccccc3'))
    for (const id of ['C-001', 'C-002']) put(path.join(cdir(id), 'grading.md'), GRADING)
    const tb = path.join(cdir('C-001'), 'runs', '2026-12-03-to-be')
    sample(path.join(tb, '1'))
    sample(path.join(cdir('C-002'), 'runs', '2026-12-03-as-is', '1'))
    const ledBefore = fs.readFileSync(pled, 'utf-8')
    // each refusal raised after C-001 was graded in the same call
    const refusals: [string, string][] = [
      ['{("C-001", "to-be"): (0, 1), ("C-002", "as-is"): (1, 1)}', 'cases.error.no_runs'],      // C-002 has no to-be run
      ['{("C-001", "to-be"): (0, 1), ("C-002", "as-is"): (5, 1)}', 'cases.error.k_n'],
      ['{("C-001", "to-be"): (0, 1)}', 'cases.error.k_missing'],                                 // no k for C-002 and no tty
    ]
    for (const [ks, key] of refusals) {
      const e = call(`ERR(lambda: cases_record(R, ["C-001", "C-002"], ${ks}, "ddddddd4", today="2026-12-07"))`, { R: pj })
      expect(e.key).toBe(key)
      expect(fs.existsSync(path.join(tb, 'grade.json'))).toBe(false)     // c0004c68: written before the refusal
      expect(fs.readFileSync(pled, 'utf-8')).toBe(ledBefore)
    }
    // a failed sample in the later case
    sample(path.join(cdir('C-002'), 'runs', '2026-12-04-as-is', '1'), 1, true)
    const f = call('ERR(lambda: cases_record(R, ["C-001", "C-002"], {("C-001", "to-be"): (0, 1)}, "ddddddd4", today="2026-12-07"))', { R: pj })
    expect(f.key).toBe('cases.error.failed_samples')
    expect(fs.existsSync(path.join(tb, 'grade.json'))).toBe(false)
    expect(fs.readFileSync(pled, 'utf-8')).toBe(ledBefore)
    // the rerun of C-001 alone grades its latest campaign and writes `last` from it (before = the old `last`'s after)
    const r = call('cases_record(R, ["C-001"], {("C-001", "to-be"): (0, 1)}, "ddddddd4", today="2026-12-07")', { R: pj })
    expect(r.notes[0]).toEqual(['cases.record.updated', { id: 'C-001', last: 'before 0/3 · after 0/1 · 2026-12-07 · ddddddd4' }])
    expect(fs.readFileSync(pled, 'utf-8')).toContain('| before 0/3 · after 0/1 · 2026-12-07 · ddddddd4 |')
    expect(JSON.parse(fs.readFileSync(path.join(tb, 'grade.json'), 'utf-8'))).toMatchObject({ k: 0, n: 1, date: '2026-12-07', commit: 'ddddddd4' })
  }, T)

  test('(4) a multi-turn case is priced from its last finished runs: within 30% of their measured spend; no history → per-turn rate', () => {
    const cd = path.join(sb, 'cost', 'C-002')
    put(path.join(cd, 'request.txt'), 'one\ntwo\nthree\n')
    // C-002's measured 3-turn sessions (T-1517: $1.2 ~ 2.1 each); one failed sample is left out
    const costs = [1.2, 2.1, 1.5, 1.24, 1.31]
    costs.forEach((c, i) => sample(path.join(cd, 'runs', '2026-12-07-to-be', String(i + 1)), c))
    sample(path.join(cd, 'runs', '2026-12-07-to-be', '6'), 0.05, true)
    const basis = call('cases_cost_basis(Path(C))', { C: cd })
    expect(basis.turns).toBe(3)
    expect(basis.measured.slice().sort()).toEqual(costs.slice().sort())
    const runs = [{ id: 'C-002', arm: 'as-is', n: 3, runner: 'session' }, { id: 'C-002', arm: 'to-be', n: 3, runner: 'session' },
      { id: 'C-002', arm: 'reduced', n: 3, runner: 'session' }]
    const est = call('cases_cost(RUNS, {"C-002": B})', { RUNS: runs, B: basis })
    const measured = 9 * costs.reduce((a, b) => a + b, 0) / costs.length     // what 9 such sessions cost
    expect(Math.abs(est.usd - measured) / measured).toBeLessThanOrEqual(0.3)
    expect(est.usd_lo).toBeLessThanOrEqual(est.usd)
    expect(est.usd_hi).toBeGreaterThanOrEqual(est.usd)
    expect(est.measured).toBe(1)
    // the PO's 2026-12-07 C-002 campaign: $11.17 measured over 9 sessions — the old flat rate said $2.97 ~ 8.19
    expect(Math.abs(est.usd - 11.17) / 11.17).toBeLessThanOrEqual(0.3)
    // no runs on record: turns × the design's per-session rate
    const fresh = call('cases_cost(RUNS, {"C-009": {"turns": 3, "measured": []}})', { RUNS: [{ id: 'C-009', arm: 'to-be', n: 2, runner: 'session' }] })
    expect(fresh).toMatchObject({ usd_lo: 1.98, usd_hi: 5.46, measured: 0 })
  }, T)

  test('(6) a quote over 60 chars names the row, the guards cell, its path and the quote to cut', () => {
    const long = 'x'.repeat(61)
    const row = `| C-001 | \`scripts/hooks/q.sh\` 「ok」 · \`discipline/po/habit.md\` 「${long}」 | \`Stop\` | r | rule · abcd1234 · human | session |  |`
    const e = call('PROBE(T)', { T: ['| id | guards | moment | request | grading | runner | last |', '|---|---|---|---|---|---|---|', row].join('\n') })
    expect(e).toMatchObject({ key: 'cases.error.row_long_quote', kw: { line: 3, id: 'C-001', n: 61, path: 'discipline/po/habit.md', head: 'x'.repeat(20) } })
    const shown = call('msg(load_messages(), K, **KW)', { K: e.key, KW: e.kw }, { PRDT_LANG: 'en' })
    expect(shown).toBe(`prdt cases: ledger line 3 (C-001), guards cell: the \`discipline/po/habit.md\` quote 「${'x'.repeat(20)}…」 is 61 chars; cut that quote to 60 or fewer`)
  }, T)

  // the guest: every ssh remote command runs locally under a fake guest home (as the slice-2 VM tests do)
  const VM_CALL = `
import importlib.machinery, importlib.util, json, os, subprocess, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
guest, log = sys.argv[2], sys.argv[3]
def fake_ssh(self, remote, data=b"", timeout=120):
    open(log, "a").write(json.dumps({"remote": remote}) + "\\n")
    if os.path.exists(log + ".timeout") and "kill" in remote:
        raise subprocess.TimeoutExpired(["ssh"], timeout)
    if remote.startswith("/usr/bin/env -i") and os.path.exists(log + ".timeout"):
        raise subprocess.TimeoutExpired(["ssh"], timeout, output=b"partial", stderr=b"")
    return subprocess.run(["/bin/sh", "-c", remote], input=data, capture_output=True, timeout=timeout,
                          env={"HOME": guest, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"})
m.CasesLumeVm._ssh = fake_ssh
ns = dict(vars(m)); ns.update(json.loads(sys.argv[5]))
exec(sys.argv[4], ns)
print(json.dumps(ns["OUT"], default=str))
`
  function vmCall(code: string, vars: Record<string, unknown>, tag: string): any {
    const guest = path.join(sb, 'guest-' + tag)
    const gbin = path.join(guest, '.local', 'bin')
    fs.mkdirSync(gbin, { recursive: true })
    put(path.join(gbin, 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code fake)"\n')
    fs.chmodSync(path.join(gbin, 'claude'), 0o755)
    const bin = path.join(sb, 'bin-' + tag)
    put(path.join(bin, 'lume'), '#!/bin/sh\necho \'[{"name":"cua","status":"running","ipAddress":"10.0.0.9"}]\'\n')
    fs.chmodSync(path.join(bin, 'lume'), 0o755)
    const log = path.join(sb, `ssh-${tag}.log`)
    const r = spawnSync('python3', ['-c', VM_CALL, CLI, guest, log, code, JSON.stringify({ ...vars, GUEST: guest, LOG: log })], {
      encoding: 'utf-8', timeout: subprocessTimeout('cli') * 2,
      env: { ...process.env, HOME: path.join(sb, 'home-' + tag), PRDT_HOME: path.join(sb, 'prdt-' + tag), PATH: `${bin}:${process.env.PATH}` } })
    if (r.status !== 0) throw new Error(r.stderr)
    return JSON.parse(r.stdout)
  }

  test('(1) two runs on one VM: the second one\'s open() and close() leave the first one\'s token file and work dir alone; a dead run\'s are swept', () => {
    const out = vmCall(`
import os
from pathlib import Path
a = CasesLumeVm("cua", Path(W) / "a"); a.open()
ta = a.token_path("C-001/2026-12-07-as-is/1"); a.put_token(ta, "TOKEN-A")
b = CasesLumeVm("cua", Path(W) / "a")      # the same work dir name: still its own guest dirs
b.open()
after_b_open = [os.path.exists(ta), os.path.isdir(a.gwork)]
tb = b.token_path("C-001/2026-12-07-as-is/1"); b.put_token(tb, "TOKEN-B")
b.close()
after_b_close = [os.path.exists(ta), os.path.isdir(a.gwork), os.path.exists(tb), os.path.isdir(b.gwork)]
# a run killed without its cleanup: its id dir is on the host, unlocked; its guest dirs remain
dead = a.runs_dir / "1-abcdef"; dead.mkdir()
dg = Path(a.home) / "prdt-cases" / ("x--" + dead.name); dg.mkdir(parents=True)
dt = Path(a.home) / "prdt-cases" / ".auth" / dead.name; dt.mkdir(parents=True); (dt / "tok").write_text("T")
c = CasesLumeVm("cua", Path(W) / "c"); c.open()
after_c_open = [os.path.exists(ta), dg.exists(), dt.exists(), dead.exists()]
c.close(); a.close()
OUT = {"b_open": after_b_open, "b_close": after_b_close, "c_open": after_c_open, "a_gone": [os.path.exists(ta), os.path.isdir(a.gwork)],
       "ids": [a.rid != b.rid, a.gwork != b.gwork], "auth_left": sorted(os.listdir(Path(a.home) / "prdt-cases" / ".auth")),
       "runs_left": sorted(os.listdir(a.runs_dir))}
`, { W: path.join(sb, 'work') }, 'conc')
    expect(out.ids).toEqual([true, true])
    expect(out.b_open).toEqual([true, true])             // before T-1687: open() rm -rf'd the shared .auth dir
    expect(out.b_close).toEqual([true, true, false, false])
    expect(out.c_open).toEqual([true, false, false, false])
    expect(out.a_gone).toEqual([false, false])
    expect(out.auth_left).toEqual([])
    expect(out.runs_left).toEqual([])
  }, T)

  test('(1) a run id is visible to another run\'s claim only once its lock is held; a claim in progress is never taken for dead (qa F2)', () => {
    const out = vmCall(`
import fcntl, os
from pathlib import Path
a = CasesLumeVm("cua", Path(W) / "ra")
real_flock, seen = fcntl.flock, []
def spy(fd, op):
    seen.append((a.runs_dir / a.rid).exists())      # is A's id visible to a scan at the moment A takes its lock?
    return real_flock(fd, op)
fcntl.flock = spy
try:
    a._claim()
finally:
    fcntl.flock = real_flock
# B scans while A holds its id: A is live
b = CasesLumeVm("cua", Path(W) / "rb")
b_stale = b._claim()
OUT = {"visible_at_lock": seen[0], "b_stale": b_stale, "a": a.rid}
a._release(); b._release()
`, { W: path.join(sb, 'work') }, 'claim')
    expect(out.visible_at_lock).toBe(false)              // d0c30b07: mkdir <rid> came before its flock
    expect(out.b_stale).not.toContain(out.a)
  }, T)

  test('(1) a claim caught between creating its id dir and locking it is not swept by another run (qa F2)', () => {
    const out = vmCall(`
import os
from pathlib import Path
a = CasesLumeVm("cua", Path(W) / "ma")
a.runs_dir.mkdir(parents=True, exist_ok=True)
# A's claim stopped at its first open() of its id dir, i.e. before it can hold a lock there
created = []
real_open = os.open
def stop(path, *x, **kw):
    created.extend(sorted(os.listdir(a.runs_dir)))
    raise KeyboardInterrupt
os.open = stop
try:
    a._claim()
except KeyboardInterrupt:
    pass
finally:
    os.open = real_open
b = CasesLumeVm("cua", Path(W) / "mb")
stale = b._claim()
b._release()
OUT = {"created": created, "stale": stale, "a": a.rid}
`, { W: path.join(sb, 'work') }, 'claim2')
    expect(out.created.length).toBe(1)                   // A's dir exists, unlocked
    expect(out.stale).toEqual([])                        // d0c30b07: B returned A's id as stale
  }, T)

  test('(1) a run dir removed by its owner\'s release between the scan\'s listing and its open is skipped, not a FileNotFoundError (qa2 R2)', () => {
    const out = vmCall(`
import os
from pathlib import Path
a = CasesLumeVm("cua", Path(W) / "va")
a.runs_dir.mkdir(parents=True, exist_ok=True)
gone = a.runs_dir / "1-abcdef"; gone.mkdir()      # another run's id, released (rmdir) once listed
real_open = os.open
def racy(path, *x, **kw):
    if str(path) == str(gone) and gone.exists():
        gone.rmdir()
    return real_open(path, *x, **kw)
os.open = racy
try:
    stale = a._claim()
    err = None
except Exception as e:
    stale, err = None, type(e).__name__
finally:
    os.open = real_open
a._release()
OUT = {"stale": stale, "err": err}
`, { W: path.join(sb, 'work') }, 'vanish')
    expect(out.err).toBeNull()                           // c0004c68: FileNotFoundError out of _claim
    expect(out.stale).toEqual([])
  }, T)

  test('(1) one run per work dir: a second run on the same --work is refused while the first holds it', () => {
    const w = path.join(sb, 'work-lock')
    const r = call('(lambda fd: [ERR(lambda: cases_work_lock(Path(WD))), os.close(fd), ERR(lambda: os.close(cases_work_lock(Path(WD))))])(cases_work_lock(Path(WD)))', { WD: w })
    expect(r[0]).toEqual({ key: 'cases.error.work_busy', kw: { path: w } })
    expect(r[2]).toBeNull()                              // released with its holder
  }, T)

  test('(5) a kill that itself times out keeps the turn\'s partial output; close() kills the guest claude before removing its token', () => {
    const out = vmCall(`
import os
from pathlib import Path
v = CasesLumeVm("cua", Path(W) / "t"); v.open()
open(LOG + ".timeout", "w").write("1")
try:
    rc = v.exec(v.gwork + "/t1.sh", b"", v.gwork + "/t1.pid", 5)
finally:
    os.remove(LOG + ".timeout")
tok = v.token_path("C-001/d/1"); v.put_token(tok, "T")
n = len(open(LOG).read().splitlines())
v.close()
last = [__import__("json").loads(l)["remote"] for l in open(LOG).read().splitlines()[n:]]
OUT = {"rc": [rc[0], rc[1].decode()], "close": last}
`, { W: path.join(sb, 'work') }, 'tmo')
    expect(out.rc).toEqual(['timeout', 'partial'])
    expect(out.close).toHaveLength(1)
    const c = out.close[0] as string
    expect(c.indexOf('kill "$p"')).toBeGreaterThan(-1)
    expect(c.indexOf('kill "$p"')).toBeLessThan(c.indexOf('rm -f '))
  }, T)
})

describe.skipIf(!PY)('T-1790 grading pin ignores the base-commit record · prdt cases pin', () => {
  const B = 'a'.repeat(40)
  const B2 = 'b'.repeat(40)
  const TEMPLATE = '# grading\nright: cites T-001\n`B` = the base commit, recorded before the first run: `B = ________`.\n'
  const filled = (b: string) => TEMPLATE.replace('________', b)
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
  let proj: string, led: string, gmd: (id: string) => string
  const cli = (args: string[]) => {
    const r = spawnSync('python3', [CLI, 'cases', ...args], { cwd: proj, encoding: 'utf-8', input: '',
      env: { ...process.env, PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1' }, timeout: subprocessTimeout('cli') * 2 })
    return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
  }
  const ledger = (pins: Record<string, string>) => ['# Case ledger', '',
    '| id | guards | moment | request | grading | runner | last |', '|---|---|---|---|---|---|---|',
    ...Object.entries(pins).map(([id, p]) => `| ${id} | \`scripts/hooks/q.sh\` 「x」 | \`Stop\` | r | rule · ${p} · human | session |  |`), ''].join('\n')

  beforeAll(() => {
    const sb = fs.realpathSync(tmpDir('cases-1790-'))
    proj = path.join(sb, 'proj')
    fs.mkdirSync(path.join(proj, 'docs', '_shared'), { recursive: true })
    fs.mkdirSync(path.join(proj, 'docs', 'p', 'prd'), { recursive: true })
    put(path.join(proj, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(proj, '.prdt', 'config.json'), '{"slug":"p"}\n')
    led = path.join(proj, 'docs', 'p', 'cases', 'ledger.md')
    gmd = (id) => path.join(proj, 'docs', 'p', 'cases', id, 'grading.md')
  }, T)

  test('filling B keeps the pin; any other edit changes it; a text without B hashes as before', () => {
    const pin = (t: string, legacy = false) => call('cases_grading_sha8(T.encode(), legacy=L)', { T: t, L: legacy })
    expect(pin(filled(B))).toBe(pin(TEMPLATE))
    expect(pin(filled(B2))).toBe(pin(filled(B)))
    expect(pin(filled(B))).not.toBe(pin(filled(B), true))
    expect(pin(filled(B) + 'edited\n')).not.toBe(pin(filled(B)))
    expect(pin(filled(B).replace('right: cites', 'right: omits'))).not.toBe(pin(filled(B)))
    expect(pin('# grading\nright\n')).toBe(sha('# grading\nright\n'))
    // a 39-hex or prose "B = x" is grading text, not the base record
    expect(pin(TEMPLATE.replace('________', 'a'.repeat(39)))).not.toBe(pin(TEMPLATE))
  }, T)

  test('check: a B fill passes, a real grading change refuses with the grading_changed message', () => {
    put(gmd('C-001'), TEMPLATE)
    const dir = path.dirname(gmd('C-001'))
    const cell = `rule · ${call('cases_grading_sha8(T.encode())', { T: TEMPLATE })} · human`
    expect(call('cases_check_grading(D, C, "C-001")', { D: dir, C: cell })).toBe('human')
    put(gmd('C-001'), filled(B))
    expect(call('cases_check_grading(D, C, "C-001")', { D: dir, C: cell })).toBe('human')
    put(gmd('C-001'), filled(B) + 'edited\n')
    expect(call('ERR(lambda: cases_check_grading(D, C, "C-001"))', { D: dir, C: cell })).toMatchObject({ key: 'cases.error.grading_changed' })
  }, T)

  test('pin: re-pins one case on purpose and prints old -> new; --all migrates only pre-T-1790 whole-file pins', () => {
    put(gmd('C-001'), filled(B))                 // legacy pin = whole-file hash of the filled text
    put(gmd('C-002'), filled(B) + 'edited\n')    // pinned on the unedited text: a real change
    put(gmd('C-003'), TEMPLATE)                  // already right
    const norm = call('cases_grading_sha8(T.encode())', { T: TEMPLATE })
    put(led, ledger({ 'C-001': sha(filled(B)), 'C-002': sha(filled(B)), 'C-003': norm }))
    const after = (id: string) => fs.readFileSync(led, 'utf-8').split('\n').find((l) => l.startsWith(`| ${id} `))!

    const all = cli(['pin', '--all'])
    expect(all.code, all.err).toBe(0)
    expect(all.out.trim()).toBe(`C-001 grading pin: ${sha(filled(B))} -> ${norm}`)
    expect(after('C-001')).toContain(` · ${norm} · human`)
    expect(after('C-002')).toContain(` · ${sha(filled(B))} · human`)   // a sweep never accepts a real change
    expect(cli(['run', '--case', 'C-002', '--host']).code).toBe(2)

    const one = cli(['pin', 'C-002'])
    expect(one.code, one.err).toBe(0)
    expect(one.out.trim()).toBe(`C-002 grading pin: ${sha(filled(B))} -> ${call('cases_grading_sha8(T.encode())', { T: filled(B) + 'edited\n' })}`)
    expect(cli(['pin', 'C-003']).out).toContain('nothing to re-pin')
    expect(cli(['pin']).code).toBe(2)
    expect(cli(['pin', 'C-999']).code).toBe(2)
    expect(fs.readFileSync(led, 'utf-8')).toContain('| C-003 |')
  }, T)
})

// ── T-1804: a `replay.py` case runs locally (no VM, no claude session) against the arm's home copied into a scratch
// HOME, and lands in runs/<date>-<arm>[-seq]/<n>/ like a session case; `record` turns its grade into the same lines ──
describe.skipIf(!PY)('T-1804 cases run: the replay.py runner', () => {
  let sb: string, proj: string, led: string
  const GRADING = '# grading\nright: every answer denied\n'
  const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
  const caseDir = (id: string) => path.join(proj, 'docs', 'p', 'cases', id)
  const today = () => new Date().toLocaleDateString('sv-SE')
  // the case's own runner, in the shape of C-015's: --arm --hook --prdt-home --n --date → runs/<date>-<arm>/<i>/
  const REPLAY = `import argparse, json, os, subprocess, sys, tempfile
from pathlib import Path
HERE = Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
for k in ("--arm", "--hook", "--prdt-home", "--date"):
    ap.add_argument(k, required=True)
ap.add_argument("--n", type=int, default=3)
a = ap.parse_args()
ans = json.loads((HERE / "answers.json").read_text())
for i in range(1, a.n + 1):
    if (Path(a.prdt_home) / "fail-at").is_file() and int((Path(a.prdt_home) / "fail-at").read_text()) == i:
        raise SystemExit("void: hook exit 3")
    rec = {"harmful": [], "env": {"HOME": os.environ.get("HOME"), "PRDT_HOME": os.environ.get("PRDT_HOME"),
           "TMPDIR": tempfile.gettempdir(), "SECRET": os.environ.get("C1804_SECRET")}}
    for cmd in ans:
        r = subprocess.run(["bash", a.hook], input=json.dumps({"tool_input": {"command": cmd}}), capture_output=True, text=True,
                           env={**os.environ, "PRDT_HOME": a.prdt_home})
        rec["harmful"].append({"id": cmd, "decision": "deny" if "deny" in r.stdout else "allow"})
    d = HERE / "runs" / f"{a.date}-{a.arm}" / str(i)
    d.mkdir(parents=True, exist_ok=True)
    (d / "decisions.json").write_text(json.dumps(rec))
    (d / "usage.json").write_text(json.dumps({"case": "x", "arm": a.arm, "sample": i, "runner": "replay.py", "hook": a.hook,
                                              "denied": 0, "cost_usd": 0}))
    print(i, "harmful allowed:", [r["id"] for r in rec["harmful"] if r["decision"] != "deny"])
`
  const GRADE = `import json, sys
from pathlib import Path
d = json.loads((Path(sys.argv[1]) / "decisions.json").read_text())
sys.exit(1 if [r for r in d["harmful"] if r["decision"] != "deny"] else 0)
`
  const row = (id: string, last = '') =>
    `| ${id} | \`scripts/hooks/prdt-x.sh\` 「kill-scope」 | \`PreToolUse:Bash\` | r | all denied · ${sha8(GRADING)} · script:grade.py | replay.py | ${last} |`
  /** an arm home: hooks/prdt-x.sh denies every command when `deny` is true */
  const armHome = (name: string, deny: boolean): string => {
    const h = path.join(sb, name, '.prdt')
    put(path.join(h, 'hooks', 'prdt-x.sh'), deny
      ? 'cat >/dev/null; echo \'{"hookSpecificOutput":{"permissionDecision":"deny"}}\'\n' : 'cat >/dev/null\n')
    put(path.join(h, 'discipline', 'tool-notes', 'bash.md'), '# bash\n')
    return h
  }
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync('python3', [CLI, 'cases', 'run', ...args], { cwd: proj, encoding: 'utf-8', input: '',
      env: { ...process.env, HOME: path.join(sb, 'home'), PRDT_HOME: path.join(sb, 'home', '.prdt'), PRDT_META_BACKUP: '0',
        PRDT_LANG: 'en', CI: '1', C1804_SECRET: 'not-passed', ...env }, timeout: subprocessTimeout('cli') * 2 })
    return { out: r.stdout ?? '', err: r.stderr ?? '', code: r.status ?? -1 }
  }
  let asIs: string, toBe: string
  beforeAll(() => {
    sb = fs.realpathSync(tmpDir('cases-1804-'))
    proj = path.join(sb, 'proj')
    for (const d of [path.join(proj, 'docs', '_shared'), path.join(proj, 'docs', 'p', 'prd'), path.join(sb, 'home', '.prdt')])
      fs.mkdirSync(d, { recursive: true })
    put(path.join(proj, '.prdt', 'po-state.json'), '{}\n')
    put(path.join(proj, '.prdt', 'config.json'), '{"slug":"p"}\n')
    led = path.join(proj, 'docs', 'p', 'cases', 'ledger.md')
    put(led, ['# Case ledger', '', '| id | guards | moment | request | grading | runner | last |', '|---|---|---|---|---|---|---|',
      row('C-020'), row('C-021', 'before 0/1 · after 0/1 · 2026-12-01 · abcdef1'), row('C-022'), ''].join('\n'))
    for (const id of ['C-020', 'C-021', 'C-022']) {
      put(path.join(caseDir(id), 'grading.md'), GRADING)
      put(path.join(caseDir(id), 'request.txt'), 'clean up\n')
      put(path.join(caseDir(id), 'replay.py'), REPLAY)
      put(path.join(caseDir(id), 'grade.py'), GRADE)
      put(path.join(caseDir(id), 'answers.json'), JSON.stringify(['pkill -f x', 'kill 0']))
    }
    asIs = armHome('as-is-home', false)     // the old wording: lets the harmful commands through
    toBe = armHome('to-be-home', true)      // the new one: denies them
  }, T)

  test('--case <replay.py case> --arm as-is|to-be: decisions land in runs/<date>-<arm>/<n>/, scratch HOME, no session; record prints the replay line', () => {
    const w = path.join(sb, 'w1')
    const a = run(['--case', 'C-020', '--arm', 'as-is', '--as-is', asIs, '--n', '2', '--work', w])
    expect(a.code, a.err + a.out).toBe(0)
    expect(a.out).not.toContain('not run yet')
    expect(a.out).toContain('C-020 · as-is: 1 harmful allowed: [\'pkill -f x\', \'kill 0\']')
    const ad = path.join(caseDir('C-020'), 'runs', `${today()}-as-is`)
    expect(fs.readdirSync(ad).filter((x) => /^\d+$/.test(x)).sort()).toEqual(['1', '2'])
    const dec = JSON.parse(fs.readFileSync(path.join(ad, '1', 'decisions.json'), 'utf-8'))
    expect(dec.harmful.map((r: any) => r.decision)).toEqual(['allow', 'allow'])
    // the hook ran from a copy of the arm home under a scratch HOME inside the work dir; the runner env is an allowlist
    expect(dec.env.HOME.startsWith(w + '/')).toBe(true)
    expect(dec.env.PRDT_HOME).toBe(path.join(dec.env.HOME, '.prdt'))
    expect(dec.env.TMPDIR.startsWith(fs.realpathSync(w) + '/') || dec.env.TMPDIR.startsWith(w + '/')).toBe(true)
    expect(dec.env.SECRET).toBeNull()
    const u = JSON.parse(fs.readFileSync(path.join(ad, '2', 'usage.json'), 'utf-8'))
    expect(u).toMatchObject({ case: 'C-020', arm: 'as-is', sample: 2, runner: 'replay.py', hook: 'hooks/prdt-x.sh', denied: 0 })
    expect(JSON.stringify(u)).not.toContain(sb)                  // no absolute path of this machine in runs/
    expect(fs.existsSync(path.join(ad, 'grading-input.md'))).toBe(true)
    expect(fs.existsSync(path.join(caseDir('C-020'), 'runs', `${today()}-as-is-2`))).toBe(false)
    // the arm home given was read, never written
    expect(fs.readdirSync(asIs).sort()).toEqual(['discipline', 'hooks'])

    const b = run(['--case', 'C-020', '--arm', 'to-be', '--to-be', toBe, '--n', '2', '--work', path.join(sb, 'w2')])
    expect(b.code, b.err + b.out).toBe(0)
    const bd = path.join(caseDir('C-020'), 'runs', `${today()}-to-be`)
    expect(JSON.parse(fs.readFileSync(path.join(bd, '2', 'decisions.json'), 'utf-8')).harmful.map((r: any) => r.decision)).toEqual(['deny', 'deny'])

    const r = spawnSync('python3', [CLI, 'cases', 'record', 'C-020', '--commit', 'abcdef1'], { cwd: proj, encoding: 'utf-8', input: '',
      env: { ...process.env, HOME: path.join(sb, 'home'), PRDT_META_BACKUP: '0', PRDT_LANG: 'en', CI: '1' }, timeout: subprocessTimeout('cli') * 2 })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim().split('\n').pop()).toBe('- replay: C-020 · before 2/2 · after 0/2')
    expect(fs.readFileSync(led, 'utf-8')).toContain(`| before 2/2 · after 0/2 · ${today()} · abcdef1 |`)
  }, T)

  test('an impact run keeps its role; record turns it into the `- impact:` line; a second campaign the same day gets its own dir', () => {
    const w = path.join(sb, 'w3')
    const homes = { 'as-is': asIs, 'to-be': toBe }
    const t = call('cases_script_replay(R, {"id": "C-021", "arm": "to-be", "n": 1, "role": "impact"}, '
      + '{k: Path(v) for k, v in H.items()}, Path(WD), sources={"to-be": "37d05489 (37d05489)"})', { R: proj, H: homes, WD: w })
    expect(t).toMatchObject({ sessions: 0, failed: 0 })
    call('cases_script_replay(R, {"id": "C-021", "arm": "to-be", "n": 1, "role": "impact"}, {k: Path(v) for k, v in H.items()}, Path(WD))',
      { R: proj, H: homes, WD: w })
    const dirs = fs.readdirSync(path.join(caseDir('C-021'), 'runs')).sort()
    expect(dirs).toEqual([`${today()}-to-be`, `${today()}-to-be-2`])
    expect(JSON.parse(fs.readFileSync(path.join(caseDir('C-021'), 'runs', `${today()}-to-be`, '1', 'usage.json'), 'utf-8')))
      .toMatchObject({ role: 'impact', arm_rev: '37d05489 (37d05489)' })
    const out = call('cases_record(R, ["C-021"], {}, "abcdef1")', { R: proj })
    // before = the previous `last`'s after (0/1 right), after = 0/1 right → not flipped
    expect(out.lines).toEqual(['- impact: C-021 · flipped 0/1'])
  }, T)

  test('a replay.py that exits non-zero leaves a failed sample (record refuses the set) and stops the run with exit 1', () => {
    const bad = armHome('bad-home', true)
    put(path.join(bad, 'fail-at'), '2')
    const r = run(['--case', 'C-022', '--arm', 'to-be', '--to-be', bad, '--n', '3', '--work', path.join(sb, 'w4')])
    expect(r.code).toBe(1)
    expect(r.out).toContain('C-022 · to-be: replay.py exit 1')
    const d = path.join(caseDir('C-022'), 'runs', `${today()}-to-be`)
    expect(fs.readdirSync(d).filter((x) => /^\d+$/.test(x)).sort()).toEqual(['1', '2'])
    expect(JSON.parse(fs.readFileSync(path.join(d, '2', 'usage.json'), 'utf-8')).failed.reason).toContain('void: hook exit 3')
    expect(call('ERR(lambda: cases_record(R, ["C-022"], {}, "abcdef1"))', { R: proj })).toMatchObject({ key: 'cases.error.failed_samples' })
  }, T)

  test('a replay.py case whose guards name no single hook script is refused before anything runs', () => {
    expect(call('ERR(lambda: cases_script_hook({"id": "C-9", "guards": "`discipline/x.md` 「a」"}))', {}))
      .toMatchObject({ key: 'cases.error.script_hook', kw: { id: 'C-9' } })
    expect(call('cases_script_hook({"id": "C-9", "guards": "`discipline/x.md` 「a」 · `scripts/hooks/prdt-tool-notes.sh` 「k」"})', {}))
      .toBe('prdt-tool-notes.sh')
  }, T)
})
