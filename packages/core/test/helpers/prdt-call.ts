// T-1636: call ONE function of `scripts/prdt` in-process-style (one python3 start, no `prdt doctor`
// roster, no index rebuild) and get its JSON-able return value back. The rule it serves
// (developer habit): a check inside an aggregating command (doctor · lint · verify) is
// called as its own function; the whole command is spawned only for argv wiring · exit
// code · output shape · the verdict tail.
//
// The return is the warning lines `prdt doctor` would print for that check's result.
// `expr` (or a list of them, concatenated in order — the roster order) is a Python expression evaluated in the loaded module's namespace, with the names
// `root` (the project root, `require_root()` from `cwd`), `st` (`.prdt/po-state.json`)
// `droot` (`discipline_root()`), `trows` (ticket rows) and `tickets` (id-keyed) bound the way `cmd_doctor` binds them.
import { spawnSync } from 'child_process'
import path from 'path'
import { subprocessTimeout } from './subprocess-timeout'

const PRDT_CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')

const LOADER = `
import importlib.util, importlib.machinery, sys, json, os
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
os.chdir(sys.argv[2])
ns = dict(vars(m))
ns["root"] = m.require_root()
ns["st"] = m.read_json(ns["root"] / ".prdt" / "po-state.json")
ns["droot"] = m.discipline_root()
ns["trows"] = [r for r, _, _ in (m.scan_tickets(ns["root"]) or [])]
ns["tickets"] = {r["id"]: r for r in ns["trows"]}
# the lines doctor prints for this result: Skipped · NoEvidence · Attested print none, Advisory its lines
print(json.dumps([w for e in json.loads(sys.argv[3])
                  for w in m.doctor_record("check", m.FAMILY_DE, eval(e, ns))["warnings"]]))
`

export function prdtCall(cwd: string, expr: string | string[], env: NodeJS.ProcessEnv = {}): string[] {
  const r = spawnSync('python3', ['-c', LOADER, PRDT_CLI, cwd, JSON.stringify([expr].flat())], {
    cwd,
    encoding: 'utf8',
    // T-1074: the meta-cli bridge check judges the real checkout, not the sandbox.
    env: { ...process.env, PRDT_BRIDGE_CHECK: '0', ...env },
    timeout: subprocessTimeout('cli'),
  })
  if (r.status !== 0) throw new Error(`prdt call failed (${[expr].flat().join(' + ')}): ${r.stderr || r.stdout}`)
  return JSON.parse(r.stdout)
}

/** The lines `prdt doctor` prints for one check's findings: `⚠ <warning>` (a `✗ ` one stays bare). */
export function doctorLines(warnings: string[]): string[] {
  return warnings.map((w) => (w.startsWith('✗ ') ? w : `⚠ ${w}`))
}
