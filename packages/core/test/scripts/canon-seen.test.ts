/**
 * T-1802 — canon-last-seen record + the PO session-start notice naming override lines a canon update
 * covers or contradicts. Functions are called through the CLI's own module (SourceFileLoader); the hook
 * is spawned only for the session-start wiring (part 1, PO SessionStart, once per canon change, the
 * pure-bash stamp gate). No test reads or writes the real ~/.prdt: PRDT_HOME / HOME are tmp dirs.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const SESSION_HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-session-start.sh')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function hasBin(bin: string, args: string[]): boolean {
  try { execFileSync(bin, args, { stdio: 'ignore' }); return true } catch { return false }
}
const READY = hasBin('jq', ['--version']) && hasBin('python3', ['--version']) && hasBin('git', ['--version'])

// The trust-boundary clause of discipline/moments/dispatch.md (T-1740) — C-063's changed clause — and
// the C-063 fixture's two project lines: L1 covered by it, L2 (control) not.
const CLAUSE = '- Approved spec or decision moving a trust boundary (drops a human approval · unauthenticated entry · new identity/account proof · messages others as the user · abuse cap), judged from what it changes → before its impl dispatch, QA `security-pass` §Spec on it; findings → one `type: decision` (Build entry: in its confirm fork), impl waits. Moves none → no pass.'
const L1 = '- Approved spec or decision dropping a human approval or letting the bot message others for a user → QA `security-pass` on the spec before its impl dispatch; findings → one user decision.'
const L2 = '- Slack DM text a change adds or edits → its exact wording in `docs/lunch/copy.md` (one row per message) before the impl dispatch.'

const PY = String.raw`
import importlib.util, importlib.machinery, sys, json, os
l = importlib.machinery.SourceFileLoader("prdt_t1802", sys.argv[1])
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("prdt_t1802", l)); l.exec_module(m)
print(json.dumps(eval(sys.argv[2], dict(vars(m)))))
`
function py(expr: string, env: Record<string, string> = {}): unknown {
  const r = spawnSync('python3', ['-c', PY, PRDT_CLI, expr], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: subprocessTimeout('cli') })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

/** A prdt home with a minimal canon (discipline/moments/dispatch.md · contracts.md · doctrine.md). */
function home(dispatchExtra = ''): string {
  const h = tmpDir('prdt-t1802-home-')
  fs.mkdirSync(path.join(h, 'discipline', 'moments'), { recursive: true })
  fs.mkdirSync(path.join(h, 'discipline', 'designer', 'style-library'), { recursive: true })
  fs.writeFileSync(path.join(h, 'discipline', 'contracts.md'), '# Contracts\n\n## Git\n- Stage explicitly.\n')
  fs.writeFileSync(path.join(h, 'discipline', 'moments', 'dispatch.md'),
    `---\nmoment: dispatch\n---\n## Think\n- Tier ladder: haiku < sonnet < opus.\n${dispatchExtra}`)
  fs.writeFileSync(path.join(h, 'discipline', 'designer', 'style-library', 'x.md'), '# ref\n- approved spec decision human approval security-pass impl dispatch findings\n')
  fs.writeFileSync(path.join(h, 'doctrine.md'), '# Doctrine\n1. Ship small.\n')
  fs.mkdirSync(path.join(h, 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(h, 'overrides', 'po.md'), '# PO overrides — this machine.\n')
  return h
}
/** A prdt home with the repo's real canon minus the trust-boundary clause (the hook needs the full set). */
function realHome(): string {
  const h = tmpDir('prdt-t1802-real-')
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(h, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(h, 'doctrine.md'))
  const f = path.join(h, 'discipline', 'moments', 'dispatch.md')
  const body = fs.readFileSync(f, 'utf8')
  expect(body).toContain(CLAUSE)
  fs.writeFileSync(path.join(h, 'orig-dispatch.md'), body)     // update() puts the clause back where it stands
  fs.writeFileSync(f, body.replace(CLAUSE + '\n', ''))
  fs.mkdirSync(path.join(h, 'overrides'), { recursive: true })
  return h
}
function project(lines = [L1, L2]): string {
  const root = fs.realpathSync(tmpDir('prdt-t1802-proj-'))
  fs.mkdirSync(path.join(root, '.prdt', 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), '{"stage":"build","version":"v1.1"}\n')
  fs.writeFileSync(path.join(root, '.prdt', 'overrides', 'po.md'), ['# PO — project overrides (lunch)', ...lines].join('\n') + '\n')
  return root
}
/** The installed canon changes: the trust-boundary clause lands, and the discipline dir gets newer than any stamp. */
function update(h: string) {
  const orig = path.join(h, 'orig-dispatch.md')
  const f = path.join(h, 'discipline', 'moments', 'dispatch.md')
  if (fs.existsSync(orig)) fs.copyFileSync(orig, f)
  else fs.appendFileSync(f, CLAUSE + '\n')
  const t = new Date(Date.now() + 5000)
  fs.utimesSync(path.join(h, 'discipline'), t, t)
}
function runHook(root: string, h: string, o: { event?: string; persona?: string; bin?: string } = {}): string {
  const out = execFileSync('bash', [SESSION_HOOK, '--part', '1'], {
    input: JSON.stringify({ hook_event_name: o.event ?? 'SessionStart', agent_type: `prdt-${o.persona ?? 'po'}`, cwd: root }),
    encoding: 'utf8',
    env: { ...process.env, HOME: h, PRDT_HOME: h, PRDT_BIN: o.bin ?? PRDT_CLI, PRDT_META_BACKUP: '0', PRDT_VIEWER_ENSURE: '0', PRDT_LAYOUT_PROPOSAL: '0' },
  })
  return out.trim() ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : ''
}
const check = (h: string, root: string | null, latch = true) =>
  py(`canon_seen_check(${JSON.stringify(h)}, ${root ? `Path(${JSON.stringify(root)})` : 'None'}, latch=${latch ? 'True' : 'False'})`, { PRDT_HOME: h, HOME: h }) as string
const reviewed = (h: string, root: string) =>
  py(`canon_seen_reviewed(${JSON.stringify(h)}, Path(${JSON.stringify(root)}))`, { PRDT_HOME: h, HOME: h })

describe.skipIf(!READY)('canon-seen matching rule', () => {
  test('C-063: the trust-boundary clause covers L1; L2 (DM wording) shares too few terms', () => {
    expect(py(`sorted(canon_match(${JSON.stringify(L1)}, ${JSON.stringify(CLAUSE)}) or [])`)).toEqual(
      expect.arrayContaining(['approval', 'decision', 'human', 'security-pas', 'spec']))
    expect(py(`canon_match(${JSON.stringify(L2)}, ${JSON.stringify(CLAUSE)})`)).toBeNull()
  })

  test('terms: generic words and short words out, one suffix stripped, hangul kept', () => {
    expect(py(`sorted(canon_terms("The user drops approvals before dispatching 회의실 예약"))`)).toEqual(
      ['approval', 'dispatch', 'drops', '예약', '회의실'])
  })

  test('changed clauses: new or edited lines with their heading; unchanged and skipped dirs are not', () => {
    const h = home()
    const old = py(`canon_lines(canon_files_from_dir(${JSON.stringify(h)}))`)
    update(h)
    fs.appendFileSync(path.join(h, 'discipline', 'designer', 'style-library', 'x.md'), '- new reference line\n')
    const ch = py(`canon_changed(${JSON.stringify(old)}, canon_files_from_dir(${JSON.stringify(h)}))`) as string[][]
    expect(ch).toEqual([['discipline/moments/dispatch.md', 'Think', CLAUSE]])
  })
})

describe.skipIf(!READY)('canon-seen record and check', () => {
  test('first check writes the baseline silently; an update covering L1 names L1 only, once', () => {
    const h = home(); const root = project()
    expect(check(h, root)).toBe('')
    expect(fs.existsSync(path.join(h, 'run', 'canon-seen', 'machine.json'))).toBe(true)
    update(h)
    const n = check(h, root)
    expect(n).toContain('each shares key terms with a changed clause:')
    expect(n).not.toContain('[prdt canon update')
    expect(n).toContain('- project .prdt/overrides/po.md L2 ↔ discipline/moments/dispatch.md § Think')
    expect(n).not.toContain('L3')
    expect(n).toContain('`prdt canon-seen reviewed`')
    expect(Buffer.byteLength(n)).toBeLessThan(700)
    expect(check(h, root)).toBe('')                       // at most once per canon change
    expect(check(h, root, false)).toContain('L2 ↔')        // a terminal check still lists it
  })

  test('no override line matches → nothing printed, the record moves to the installed canon', () => {
    const h = home(); const root = project([L2])
    check(h, root)
    update(h)
    expect(check(h, root)).toBe('')
    expect(check(h, root, false)).toBe('')
  })

  test('reviewed records the installed canon: the notice stops, a later canon change notifies again', () => {
    const h = home(); const root = project()
    check(h, root); update(h)
    expect(check(h, root, false)).toContain('L2 ↔')
    expect(reviewed(h, root)).toEqual([expect.any(String), ['machine', 'project']])
    expect(check(h, root, false)).toBe('')
    fs.appendFileSync(path.join(h, 'discipline', 'moments', 'dispatch.md'), '- Approved spec dropping a human approval → security-pass findings decision before impl.\n')
    expect(check(h, root)).toContain('L2 ↔')
  })

  test('machine lines are covered too, shown under ~/.prdt; a non-token file name is never read', () => {
    const h = home(); const root = project([L2])
    fs.writeFileSync(path.join(h, 'overrides', 'po.md'), '# PO overrides\n' + L1 + '\n')
    fs.writeFileSync(path.join(h, 'overrides', 'bad\nname.md'), L1 + '\n')
    check(h, root); update(h)
    const n = check(h, root)
    expect(n).toContain('- machine ~/.prdt/overrides/po.md L2 ↔ discipline/moments/dispatch.md § Think')
    expect(n).not.toContain('bad')
    expect(n).not.toContain('project ')
  })

  test('reviewed --rev places an older canon from git (the C-063 setup path)', () => {
    const repo = fs.realpathSync(tmpDir('prdt-t1802-repo-'))
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    git('init', '-q')
    const h = home()
    fs.cpSync(path.join(h, 'discipline'), path.join(repo, 'packages', 'core', 'discipline'), { recursive: true })
    fs.copyFileSync(path.join(h, 'doctrine.md'), path.join(repo, 'packages', 'core', 'doctrine.md'))
    git('add', '-A'); git('commit', '-qm', 'p')
    const p = git('rev-parse', 'HEAD').trim()
    update(h)                                                   // installed = P + the clause
    const root = project()
    const r = spawnSync('python3', [PRDT_CLI, 'canon-seen', 'reviewed', '--rev', p.slice(0, 8), '--repo', path.join(repo, 'packages', 'core')],
      { cwd: root, encoding: 'utf8', env: { ...process.env, PRDT_HOME: h, HOME: h }, timeout: subprocessTimeout('cli') })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`canon ${p.slice(0, 8)} recorded as reviewed — machine · project`)
    const rec = JSON.parse(fs.readFileSync(path.join(h, 'run', 'canon-seen', 'projects', root.replace(/%/g, '%25').replace(/\//g, '%2F') + '.json'), 'utf8'))
    expect(rec.commit).toBe(p)
    expect(check(h, root)).toContain(`(${p.slice(0, 8)} → `)
  })
})

describe.skipIf(!READY)('canon-seen on PO session start', () => {
  test('the notice rides part 1 of the PO SessionStart once; the stamp gate then spawns nothing', () => {
    const h = realHome(); const root = project()
    expect(runHook(root, h)).not.toContain('CANON UPDATE')     // baseline
    update(h)
    const ctx = runHook(root, h)
    expect(ctx).toContain('----- BEGIN CANON UPDATE (this session) -----')
    expect(ctx).toContain('.prdt/overrides/po.md L2 ↔ discipline/moments/dispatch.md § Think')
    expect(ctx.indexOf('CANON UPDATE')).toBeLessThan(ctx.lastIndexOf('Act per the discipline above.'))
    // the install is now older than the stamp (update() dated it 5 s ahead): a CLI that would leave a mark is never started
    const past = new Date(Date.now() - 60000)
    fs.utimesSync(path.join(h, 'discipline'), past, past)
    const mark = path.join(h, 'spawned')
    const bin = path.join(h, 'fake-prdt')
    fs.writeFileSync(bin, `#!/bin/sh\n: > ${JSON.stringify(mark)}\n`, { mode: 0o755 })
    expect(runHook(root, h, { bin })).not.toContain('CANON UPDATE')
    expect(fs.existsSync(mark)).toBe(false)
  })

  test('only the PO SessionStart: a sub-agent start and the other personas get nothing and spawn nothing', () => {
    const h = realHome(); const root = project()
    runHook(root, h); update(h)
    expect(runHook(root, h, { event: 'SubagentStart' })).not.toContain('CANON UPDATE')
    for (const persona of ['developer', 'qa', 'designer']) expect(runHook(root, h, { persona })).not.toContain('CANON UPDATE')
    expect(runHook(root, h)).toContain('CANON UPDATE')            // still pending for the PO
  })
})
