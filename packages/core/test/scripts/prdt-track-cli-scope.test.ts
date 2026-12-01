/**
 * prdt-track-cli-scope.test.ts — T-1584: `prdt track merge` selects the tests of a CLI-body change by the
 * commands the change reaches, not by the file. In-process over the selection functions themselves
 * (one python run for every case): a change to one command's code still selects that command's tests;
 * a test RECORDED running only other commands is skipped; a test with no usable record always runs;
 * anything not attributable reaches every command.
 */
import path from 'path'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const BODY = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')

// a two-command CLI: alpha reaches the shared `helper`, beta does not
const SRC = [
  'import os',                                    // 1
  'LIMIT = 3',                                    // 2
  'def helper():',                                // 3
  '    return LIMIT',                             // 4
  'def other():',                                 // 5
  '    return 1',                                 // 6
  'def cmd_alpha(args):',                         // 7
  '    return helper()',                          // 8
  'def cmd_beta(args):',                          // 9
  '    return other()',                           // 10
  'def main():',                                  // 11
  '    ap = object()',                            // 12
  '    sub = ap.add_subparsers(dest="cmd")',      // 13
  '    p = sub.add_parser("alpha")',              // 14
  '    p.set_defaults(fn=cmd_alpha)',             // 15
  '    p = sub.add_parser("beta")',               // 16
  '    p.add_argument("--x")',                    // 17
  '    p.set_defaults(fn=cmd_beta)',              // 18
  '    args = ap.parse_args()',                   // 19
  '    args.fn(args)',                            // 20
  '',
].join('\n')

const PY = String.raw`
import importlib.machinery, importlib.util, json, sys
sys.path.insert(0, sys.argv[2])
l = importlib.machinery.SourceFileLoader("prdt_cli_t1584", sys.argv[1])
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("prdt_cli_t1584", l)); l.exec_module(m)
src = json.loads(sys.stdin.read())
def reach(old, new, ol, nl):
    c, names, every = m._track_cli_reach(old, new, set(ol), set(nl))
    return {"commands": None if c is None else sorted(c), "names": sorted(names), "every": sorted(every)}
def keeps(scope, text, ran):
    return m._track_cli_keeps(text, (None if scope["commands"] is None else set(scope["commands"]), set(scope["names"]), set(scope["every"])),
                              None if ran is None else set(ran))
helper = src.replace("    return LIMIT", "    return LIMIT + 1")
out = {}
out["helper"] = reach(src, helper, [4], [4])
out["keep"] = {k: keeps(out["helper"], t, ran) for k, (t, ran) in {
    "alpha": ("cli('alpha', '--x')", ["alpha"]),
    "beta": ("cli('beta', '--x')", ["beta"]),
    "beta_no_record": ("cli('beta', '--x')", None),
    "none_text": ("cli(...args)", ["beta"]),
    # QA d-v117-t1584-qa1: the text names only 'beta'; the run also ran alpha through sh -c "$0"
    "sh_dollar0": ("cli('beta'); spawnSync('sh', ['-c', 'exec python3 \"$0\" alpha --seed', prdt])", ["beta", "alpha"]),
    "sh_dollar0_no_record": ("cli('beta'); spawnSync('sh', ['-c', 'exec python3 \"$0\" alpha --seed', prdt])", None),
    "hook": ("cli('beta'); run(path.join(HOOKS, 'prdt-gate.sh'))", ["beta", "alpha"]),
    "hook_beta_only": ("cli('beta'); run(path.join(HOOKS, 'prdt-gate.sh'))", ["beta"]),
    "text_adds": ("cli('alpha')", ["beta"]),
    "beta_inprocess": ("cli('beta'); python('m.helper()')", ["beta"]),
}.items()}
h = "a" * 64
out["ran"] = {k: (lambda r: None if r is None else sorted(r))(m._track_cli_ran(e, h)) for k, e in {
    "recorded": {"c": {"beta", "alpha"}, "h": h},
    "no_entry": None,
    "no_c": {"c": None, "h": h},
    "stale": {"c": {"beta"}, "h": "b" * 64},
    "empty": {"c": set(), "h": h},
    "star": {"c": {"beta", "*"}, "h": h},
}.items()}
out["constant"] = reach(src, src.replace("LIMIT = 3", "LIMIT = 4"), [2], [2])
out["block"] = reach(src, src.replace('p.add_argument("--x")', 'p.add_argument("--y")'), [17], [17])
out["prelude"] = reach(src, src.replace("    args.fn(args)", "    print(1)\n    args.fn(args)"), [], [20])
out["import"] = reach(src, src.replace("import os", "import os, re"), [1], [1])
out["deletion"] = reach(src, src.replace("    return other()", "    pass"), [10], [10])
lines = src.split("\n")
lines.insert(6, "X = other()")
out["import_time_call"] = reach("\n".join(lines).replace("    return 2", "    return 1"), "\n".join(lines).replace("    return 1", "    return 2"), [6], [6])
out["syntax"] = reach(src, src + "def (:\n", [], [21])
# T-1585: cmd_alpha moved into a per-command part the body executes at its _cli_part call
part = "def cmd_alpha(args):\n    return helper()\n"
body = src.replace("def cmd_alpha(args):\n    return helper()", '_cli_part("alpha_part")')
def reach_p(old, new, ol, nl, parts):
    c, names, every = m._track_cli_reach(old, new, set(ol), set(nl), parts)
    return {"commands": None if c is None else sorted(c), "names": sorted(names)}
out["part"] = reach_p(body, body.replace("    return LIMIT", "    return LIMIT + 1"), [4], [4], {"alpha_part": part})
out["part_missing"] = reach_p(body, body.replace("    return LIMIT", "    return LIMIT + 1"), [4], [4], {})
out["part_broken"] = reach_p(body, body.replace("    return LIMIT", "    return LIMIT + 1"), [4], [4], {"alpha_part": "def (:\n"})
lines = body.split("\n")
lines.insert(2, "def _cli_part(name):\n    return name")
loader = "\n".join(lines)
out["part_loader"] = reach_p(loader, loader.replace("    return name", "    return name + 1"), [4], [4], {"alpha_part": part})
out["part_same_as_inline"] = reach_p(body, body.replace("    return other()", "    pass"), [9], [9], {"alpha_part": part})
# T-1585 QA d-v117-t1585-qa6: only a literal, top-level _cli_part("x") is inlined; any other call shape hides
# the part's code from the reach graph, so it reaches every command
helper_fix = lambda b: b.replace("    return LIMIT", "    return LIMIT + 1")
shapes = {
    "loop": body.replace('_cli_part("alpha_part")', 'for _n in ("alpha_part",):\n    _cli_part(_n)'),
    "under_if": body.replace('_cli_part("alpha_part")', 'if True:\n    _cli_part("alpha_part")'),
    "variable": body.replace('_cli_part("alpha_part")', 'PART = "alpha_part"\n_cli_part(PART)'),
    "in_function": body.replace('_cli_part("alpha_part")', 'def _load():\n    _cli_part("alpha_part")\n_load()'),
}
out["part_shapes"] = {k: reach_p(v, helper_fix(v), [4], [4], {"alpha_part": part})["commands"] for k, v in shapes.items()}
out["part_shapes"]["nested_in_part"] = reach_p(body, helper_fix(body), [4], [4],
    {"alpha_part": part + '_cli_part("inner")\n', "inner": "def inner():\n    return 1\n"})["commands"]
out["stems"] = {p: m._track_stem_re(p) is not None for p in
    ["packages/core/test/fixtures/moments-m1/return.md", "lib/widget_tool.py", "docs/definition-of-done.md",
     "src/config.ts", "src/projectTemplate.ts", "a/x-y.md"]}
out["stem_text"] = m._track_stem_re("lib/widget_tool.py").search("uses the widget_tool helper") is not None
print(json.dumps(out))
`

describe('T-1584: a CLI-body change selects tests by the commands it reaches', () => {
  const r = spawnSync('python3', ['-c', PY, BODY, path.dirname(BODY)], {
    input: JSON.stringify(SRC), encoding: 'utf8', timeout: subprocessTimeout('cli'),
  })
  const out = r.status === 0 ? JSON.parse(r.stdout) : null

  test('the probe ran', () => {
    expect(r.status, r.stderr).toBe(0)
  })

  test("a change to a helper one command calls reaches that command and its callers, not the other", () => {
    expect(out.helper.commands).toEqual(['alpha'])
    expect(out.helper.names).toEqual(['cmd_alpha', 'helper'])
    expect(out.helper.every).toEqual(['alpha', 'beta'])
  })

  test("a test recorded running that command still runs; one recorded running only the other is skipped", () => {
    expect(out.keep.alpha).toBe(true)
    expect(out.keep.beta).toBe(false)
    expect(out.keep.hook_beta_only).toBe(false)
  })

  test('the record decides, not the text: a command run through sh -c "$0" or a hook runs the test; no record runs it', () => {
    expect(out.keep.sh_dollar0).toBe(true)
    expect(out.keep.sh_dollar0_no_record).toBe(true)
    expect(out.keep.hook).toBe(true)
    expect(out.keep.beta_no_record).toBe(true)
    expect(out.keep.none_text).toBe(false)
  })

  test('the text only adds: a reached command it names or a reached function it calls in-process keeps it', () => {
    expect(out.keep.text_adds).toBe(true)
    expect(out.keep.beta_inprocess).toBe(true)
  })

  test('a record is usable only when it matches the test text and names commands, none of them "*"', () => {
    expect(out.ran).toEqual({ recorded: ['alpha', 'beta'], no_entry: null, no_c: null, stale: null, empty: null, star: null })
  })

  test("a constant reaches the commands whose functions read it; a parser-block line reaches that block's command", () => {
    expect(out.constant.commands).toEqual(['alpha'])
    expect(out.block.commands).toEqual(['beta'])
  })

  test("an import line reaches what reads the imported name; a deleted line reaches its function's command", () => {
    expect(out.import.commands).toEqual([])
    expect(out.deletion.commands).toEqual(['beta'])
  })

  test("main()'s shared dispatch code, an import-time call, or a body that does not parse reaches every command", () => {
    expect(out.prelude.commands).toBeNull()
    expect(out.import_time_call.commands).toBeNull()
    expect(out.syntax.commands).toBeNull()
  })

  test('T-1585: a helper change reaches a command whose code sits in a part, as it did inline; an unreadable part reaches every command', () => {
    expect(out.part).toEqual({ commands: ['alpha'], names: ['cmd_alpha', 'helper'] })
    expect(out.part_same_as_inline.commands).toEqual(['beta'])
    expect(out.part_loader.commands).toBeNull()
    expect(out.part_missing.commands).toBeNull()
    expect(out.part_broken.commands).toBeNull()
  })

  test('T-1585: a _cli_part call that is not a literal top-level statement of the body (loop, if, variable, function, inside a part) reaches every command', () => {
    expect(out.part_shapes).toEqual({ loop: null, under_if: null, variable: null, in_function: null, nested_in_part: null })
  })

  test('a one-word stem (return, config) is no name; a compound stem still is', () => {
    expect(out.stems).toEqual({
      'packages/core/test/fixtures/moments-m1/return.md': false,
      'lib/widget_tool.py': true,
      'docs/definition-of-done.md': true,
      'src/config.ts': false,
      'src/projectTemplate.ts': true,
      'a/x-y.md': false,
    })
    expect(out.stem_text).toBe(true)
  })
})
