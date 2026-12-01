/**
 * cli-message-catalog.test.ts — T-1521: every human-facing line a `prdt` subcommand prints
 * (stdout or stderr, the non-`--json` path) comes from scripts/prdt-messages.json, with a
 * `ko` and an `en` entry. Static scan over prdt_cli.py and every exec'd part prdt_cmd/*.py
 * (T-1585), plus an in-process `prdt init` run in both languages.
 *
 * WHAT THE SCAN COUNTS AS A BYPASS — a string literal holding at least one letter that reaches
 *   print() · input() · sys.exit() · sys.stdout/stderr.write(), or a positional parameter of a
 *   function that hands that parameter to one of those (die/say-style wrappers, found by the scan).
 * ALLOWLIST — explicit, three kinds:
 *   1. EXCLUDED BY CONSTRUCTION (never listed): `--json` / machine output built by json.dumps(...);
 *      a literal with no letter (layout: "  ", " · ", "{}={}"); a catalog lookup msg(table, "key")
 *      (its literal is a key); a literal used as a str-method argument or a subscript ("x".join,
 *      res["root"]); argparse help= / description= text (not a print sink — `prdt --help` stays
 *      English, outside this ticket's scope).
 *   2. CATALOGUED — parts that must carry ZERO bypasses: CATALOGUED below. A catalogued part may
 *      still print a literal listed in MACHINE below — a machine token, not a sentence.
 *   3. PENDING — the bypasses that existed when this test landed, grouped by part, in
 *      test/fixtures/cli-message-bypass-allowlist.json. Later slices move a part's lines into the
 *      catalog and delete that part's entry. The test fails on any literal not listed there (a NEW
 *      bypass) and on any listed literal the code no longer has (shrink the list as you go).
 *      Regenerate after moving lines: CLI_BYPASS_ALLOWLIST_WRITE=1 vitest run <this file>.
 */
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const ALLOWLIST = path.resolve(__dirname, '..', 'fixtures', 'cli-message-bypass-allowlist.json')
const CATALOG = JSON.parse(fs.readFileSync(path.join(SCRIPTS, 'prdt-messages.json'), 'utf8'))

/** Parts whose every human line is catalogued — they may carry no bypass and no allowlist entry. */
const CATALOGUED = ['init', 'init_prompt', 'settings', 'update', 'viewer', 'po', 'menus', 'index', 'preflight',
  'prd_layout', 'prdt_cli', 'tickets', 'tickets_cmd', 'tickets_prior', 'decisions', 'track', 'doctor', 'wordlist']

/** Literals the scan reaches that are machine tokens, not human sentences — the same in every
 *  language, so never catalogued. Each entry is one occurrence; an entry the code no longer has fails. */
const MACHINE: Record<string, string[]> = {
  // `prdt register` show: field labels of the resolver's answer (`governs` · `binding` · `warnings`),
  // the same column as the register key names, and `none` = an unset value, as `--json` writes it
  settings: ['  binding    {}', '  governs    {}', '  warning    {}', 'none'],
  // the `[viewer](file://…)` link prdt-auto-open.sh parses; `prdt viewer: ` prefix over a message built elsewhere
  viewer: ['[viewer](file://{})', 'prdt viewer: {}'],
  // `prdt --version` output (`prdt v1.17`); `prdt: ` prefix over a StateLinkError's own text
  prdt_cli: ['prdt {}', 'prdt: {}'],
  // `prdt tickets new`: the `[T-NNN](file://…)` link prdt-auto-open.sh and the prior-tickets hook parse;
  // `prdt tickets fmt --check`: `<id>: ok`, the pass line beside the finding lines the worktree guard relays
  tickets: ['[{}](file://{})', '{}: ok'],
  // `prdt track`: `prdt track: ` prefix over a message built from the catalog; git arguments (`diff`, `--stat`)
  // and the build command (`pnpm run build`) that a print wrapper receives
  track: ['prdt track: {}', 'diff', 'diff', 'diff', '--stat', 'pnpm run build'],
}

const SCAN = String.raw`
import ast, json, os, sys
scripts = sys.argv[1]
CATALOG_FUNCS = {"msg"}                     # catalog lookups: their literal is a key, not text
STR_METHODS = {"get", "startswith", "endswith", "split", "rsplit", "strip", "lstrip", "rstrip",
               "replace", "join", "partition", "rpartition", "count", "find", "index", "removeprefix",
               "removesuffix", "encode", "decode"}
def name_of(f):
    return f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else None)
def texts(node):
    out = []
    def walk(n):
        if isinstance(n, ast.Call):
            nm = name_of(n.func)
            if nm in CATALOG_FUNCS or nm == "dumps":
                return
            if isinstance(n.func, ast.Attribute) and nm in STR_METHODS:
                walk(n.func.value); return
        if isinstance(n, ast.Subscript):
            walk(n.value); return
        if isinstance(n, ast.JoinedStr):
            lit = "".join(v.value for v in n.values if isinstance(v, ast.Constant))
            if any(c.isalpha() for c in lit):
                out.append("".join(v.value if isinstance(v, ast.Constant) else "{}" for v in n.values))
            for v in n.values:
                if isinstance(v, ast.FormattedValue): walk(v.value)
            return
        if isinstance(n, ast.Constant) and isinstance(n.value, str):
            if any(c.isalpha() for c in n.value): out.append(n.value)
            return
        for c in ast.iter_child_nodes(n): walk(c)
    walk(node)
    return out
def builtin_sink(call):
    f = call.func
    if isinstance(f, ast.Name) and f.id in ("print", "input"): return True
    if isinstance(f, ast.Attribute):
        if f.attr == "exit" and isinstance(f.value, ast.Name) and f.value.id == "sys": return True
        if f.attr == "write" and isinstance(f.value, ast.Attribute) and f.value.attr in ("stdout", "stderr"): return True
    return False
def parts():
    yield "prdt_cli", os.path.join(scripts, "prdt_cli.py")
    d = os.path.join(scripts, "prdt_cmd")
    for p in sorted(os.listdir(d)):
        if p.endswith(".py"): yield p[:-3], os.path.join(d, p)
trees = {k: ast.parse(open(fp, encoding="utf-8").read()) for k, fp in parts()}
# wrappers: a function that hands one of its own parameters to a sink is a sink for that position
wrappers = {}
for tree in trees.values():
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)): continue
        params = [a.arg for a in fn.args.args]
        for c in ast.walk(fn):
            if isinstance(c, ast.Call) and builtin_sink(c):
                used = set()
                for a in c.args:   # the parameter itself, or spliced into an f-string or a + concat
                    stack = [a]
                    while stack:
                        x = stack.pop()
                        if isinstance(x, ast.Name): used.add(x.id)
                        elif isinstance(x, ast.JoinedStr): stack += [v.value for v in x.values if isinstance(v, ast.FormattedValue)]
                        elif isinstance(x, ast.BinOp) and isinstance(x.op, ast.Add): stack += [x.left, x.right]
                for i, p in enumerate(params):
                    if p in used: wrappers.setdefault(fn.name, set()).add(i)
res, keys = {}, set()
for part, tree in trees.items():
    rows = []
    for n in ast.walk(tree):
        if not isinstance(n, ast.Call): continue
        if name_of(n.func) in CATALOG_FUNCS and len(n.args) >= 2 and isinstance(n.args[1], ast.Constant):
            keys.add(n.args[1].value)
        if builtin_sink(n):
            args = n.args
        elif isinstance(n.func, ast.Name) and n.func.id in wrappers:
            args = [a for i, a in enumerate(n.args) if i in wrappers[n.func.id]]
        else:
            continue
        rows += [t for a in args for t in texts(a)]
    res[part] = sorted(rows)
print(json.dumps({"bypass": {k: v for k, v in res.items() if v}, "keys": sorted(keys)}, ensure_ascii=False))
`

function scan(): { bypass: Record<string, string[]>; keys: string[]; machineGone: string[] } {
  const r = spawnSync('python3', ['-c', SCAN, SCRIPTS], { encoding: 'utf8', timeout: subprocessTimeout('cli') })
  expect(r.status, r.stderr).toBe(0)
  const out = JSON.parse(r.stdout) as { bypass: Record<string, string[]>; keys: string[] }
  const machineGone: string[] = []
  for (const [part, lits] of Object.entries(MACHINE)) {
    const { added, gone } = diff(out.bypass[part] ?? [], lits)
    for (const s of gone) machineGone.push(`${part}: ${JSON.stringify(s)}`)
    if (added.length) out.bypass[part] = added
    else delete out.bypass[part]
  }
  return { ...out, machineGone }
}

function diff(have: string[], want: string[]): { added: string[]; gone: string[] } {
  const left = [...want]
  const added: string[] = []
  for (const s of have) {
    const i = left.indexOf(s)
    if (i < 0) added.push(s)
    else left.splice(i, 1)
  }
  return { added, gone: left }
}

describe('prdt CLI human lines come from prdt-messages.json (T-1521)', () => {
  const { bypass, keys, machineGone } = scan()

  test('every MACHINE exclusion is still in the code', () => {
    expect(machineGone).toEqual([])
  })

  test('no part prints a literal outside the catalog except the listed pending ones', () => {
    if (process.env.CLI_BYPASS_ALLOWLIST_WRITE === '1') {
      const prev = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'))
      fs.writeFileSync(ALLOWLIST, JSON.stringify({ _note: prev._note, pending: bypass }, null, 2) + '\n')
    }
    const pending: Record<string, string[]> = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8')).pending
    const problems: string[] = []
    for (const part of new Set([...Object.keys(bypass), ...Object.keys(pending)])) {
      const { added, gone } = diff(bypass[part] ?? [], pending[part] ?? [])
      for (const s of added) problems.push(`${part}: NEW bypass — route it through prdt-messages.json (ko + en): ${JSON.stringify(s)}`)
      for (const s of gone) problems.push(`${part}: allowlist entry no longer in the code — delete it: ${JSON.stringify(s)}`)
    }
    expect(problems).toEqual([])
  })

  test('catalogued parts carry no bypass and no allowlist entry', () => {
    const pending = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8')).pending
    for (const part of CATALOGUED) {
      const file = part === 'prdt_cli' ? path.join(SCRIPTS, 'prdt_cli.py') : path.join(SCRIPTS, 'prdt_cmd', `${part}.py`)
      expect(fs.existsSync(file), part).toBe(true)
      expect(bypass[part] ?? [], part).toEqual([])
      expect(pending[part], part).toBeUndefined()
    }
  })

  test('no catalog value carries an em dash (user decision, T-1521)', () => {
    const hits = (['ko', 'en'] as const).flatMap((l) =>
      Object.entries(CATALOG[l] as Record<string, string>).filter(([, v]) => v.includes('\u2014')).map(([k]) => `${l}.${k}`))
    expect(hits).toEqual([])
  })

  test('every catalog key the code looks up has a ko and an en line; both tables hold the same keys', () => {
    expect(Object.keys(CATALOG.ko).sort()).toEqual(Object.keys(CATALOG.en).sort())
    const missing = keys.filter((k) => typeof CATALOG.ko[k] !== 'string' || typeof CATALOG.en[k] !== 'string')
    expect(missing).toEqual([])
  })
})

// In-process `prdt init` (project override: a scripts/prdt function → SourceFileLoader): tty stdin,
// recorded prompts, and the steps that reach outside the sandbox (index, trust, meta split, pre-push)
// stubbed. Answers are all Enter, so every default is taken.
const INIT = String.raw`
import argparse, builtins, contextlib, importlib.machinery, importlib.util, io, json, os, sys
body, proj, case = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, os.path.dirname(body))
l = importlib.machinery.SourceFileLoader("prdt_cli_t1521", body)
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("prdt_cli_t1521", l))
l.exec_module(m)
class Tty(io.StringIO):
    def isatty(self): return True
sys.stdin = Tty()
def fake_input(prompt=""):
    print(prompt); return ""   # the prompt joins the captured stream in the order the user sees it
builtins.input = fake_input
def fake_select(options, header):
    print(header); [print(label) for label, _ in options]; return None
m.select_choice = fake_select
m.rebuild_index = lambda root: None
m.trust_accept_project = lambda root: None
m.init_meta_split = lambda root: "no git"
m.ensure_prepush_hook = lambda root: {"action": "skipped", "detail": ""}
os.chdir(proj)
if case == "symlink":
    os.symlink(os.path.join(proj, "elsewhere"), os.path.join(proj, ".prdt"))
out, err = io.StringIO(), io.StringIO()
with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
    try:
        m.cmd_init(argparse.Namespace(slug=None, version="v0.1", yes=False, json=False))
    except SystemExit as e:
        err.write(str(e.code) + "\n")
lines = out.getvalue().splitlines() + err.getvalue().splitlines()
print(json.dumps(lines, ensure_ascii=False))
`

function runInit(lang: 'ko' | 'en' | null, kase: 'fresh' | 'symlink'): string[] {
  const sandbox = tmpDir('cli-msg-init-')
  fs.mkdirSync(path.join(sandbox, 'proj'))
  const proj = fs.realpathSync(path.join(sandbox, 'proj'))  // init resolves the root (macOS /var → /private/var)
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(sandbox, 'home'), PRDT_HOME: path.join(sandbox, 'prdt-home'), PRDT_META_BACKUP: '0' }
  delete env.PRDT_LANG
  if (lang) env.PRDT_LANG = lang
  const r = spawnSync('python3', ['-c', INIT, path.join(SCRIPTS, 'prdt_cli.py'), proj, kase],
    { encoding: 'utf8', env, timeout: subprocessTimeout('cli') })
  expect(r.status, r.stderr).toBe(0)
  return (JSON.parse(r.stdout) as string[]).map((s) => s.split(proj).join('<proj>'))
}

const HANGUL = /[가-힣]/

describe('prdt init speaks the CLI language (T-1521)', () => {
  test('cli.lang unset → every prompt and the result line is Korean', () => {
    const lines = runInit(null, 'fresh')
    expect(lines.length).toBeGreaterThanOrEqual(10)
    for (const line of lines) expect(line, line).toMatch(HANGUL)
    expect(lines).toContain(`초기화했어요: proj · v0.1 · define (<proj>/.prdt)`)
  })

  test('PRDT_LANG=en → the English lines, word for word as before T-1521', () => {
    const lines = runInit('en', 'fresh')
    for (const line of lines) expect(line, line).not.toMatch(HANGUL)
    expect(lines.filter((l) => !l.startsWith('chat language for PO replies'))).toEqual([
      'project slug [proj]: ',
      'first version v0.1: validating an idea, build first, ship date TBD (default)',
      '              v1:   shipping a solid idea with a launch plan',
      'first version',
      'v0.1: validate an idea (default)',
      'v1: ship a solid idea with a launch plan',
      'other: type a version manually',
      'first version (v0.1 / v1, or type your own) [v0.1]: ',
      'initialized proj · v0.1 · define at <proj>/.prdt',
      'prdt init: meta repository (.prdt/meta.git) not set up: no git',
    ])
  })

  test('a refusal speaks the CLI language too', () => {
    expect(runInit('en', 'symlink')).toEqual(
      ['prdt init: <proj>/.prdt is a symlink, not followed. Remove the link, then run `prdt init` again.'])
    const ko = runInit(null, 'symlink')
    expect(ko).toHaveLength(1)
    expect(ko[0]).toMatch(HANGUL)
  })
})
