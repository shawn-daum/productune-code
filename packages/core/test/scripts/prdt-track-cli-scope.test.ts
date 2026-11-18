/**
 * prdt-track-cli-scope.test.ts — T-1584: `prdt track land` selects the tests of a CLI-body change by the
 * commands the change reaches, not by the file. In-process over the selection functions themselves
 * (one python run for every case): a change to one command's code still selects that command's tests;
 * a test that runs only other commands is skipped; anything not attributable reaches every command.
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
def keeps(scope, text):
    return m._track_cli_keeps(text, (None if scope["commands"] is None else set(scope["commands"]), set(scope["names"]), set(scope["every"])))
helper = src.replace("    return LIMIT", "    return LIMIT + 1")
out = {}
out["helper"] = reach(src, helper, [4], [4])
out["keep"] = {k: keeps(out["helper"], t) for k, t in {
    "alpha": "cli('alpha', '--x')",
    "beta": "cli('beta', '--x')",
    "none": "cli(...args)",
    "beta_inprocess": "cli('beta'); python('m.helper()')",
    "beta_hook": "cli('beta'); run(path.join(HOOKS, 'prdt-gate.sh'))",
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

  test("that command's test still runs; a test of only the other command is skipped", () => {
    expect(out.keep.alpha).toBe(true)
    expect(out.keep.beta).toBe(false)
  })

  test('a test naming no command, calling a reached function in-process, or running a hook script still runs', () => {
    expect(out.keep.none).toBe(true)
    expect(out.keep.beta_inprocess).toBe(true)
    expect(out.keep.beta_hook).toBe(true)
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
