/**
 * fixed-place-gates-hook.test.ts — T-1497: Build entry and deploy need that version's closed
 * fixed-place decision ticket, enforced by prdt-worktree-guard.sh (po-state stage write, push main ·
 * tag push) with `prdt tickets check-place` as the one matcher. Sandbox project + HOME per test.
 *
 * Deny wording is a placeholder (a designer replaces it); these tests pin the TRIGGERS and the facts.
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOK = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 60_000

let sb: string, root: string, home: string, state: string

function put(rel: string, body: string) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
const setState = (st: Record<string, unknown>) => fs.writeFileSync(state, JSON.stringify({ schema_version: 1, current_task: null, ...st }, null, 1))
function mk(st: Record<string, unknown> = { stage: 'define', version: 'v1.2' }, config: Record<string, unknown> = { slug: 'p' }) {
  sb = fs.realpathSync(tmpDir('wg-1497-'))
  root = path.join(sb, 'proj'); home = path.join(sb, 'home')
  fs.mkdirSync(path.join(home, '.prdt', 'run'), { recursive: true })
  state = path.join(root, '.prdt', 'po-state.json')
  put('.prdt/config.json', JSON.stringify(config))
  put('docs/_shared/wiki/log.md', '# Log\n')
  put('docs/p/prd/PRD.md', '# PRD\n')
  put('.git/HEAD', 'ref: refs/heads/dev\n')
  setState(st)
}
function decision(version: string, place: string, over: { status?: string; quote?: boolean; pointer?: string | null; product?: string; id?: string } = {}) {
  const id = over.id ?? `T-${Math.floor(Math.random() * 90000) + 10000}`
  put(`docs/${over.product ?? 'p'}/tickets/${version}/${id}.md`, ['---', `id: ${id}`, 'slug: d', 'type: decision', `status: ${over.status ?? 'done'}`,
    'assignee: user', `place: ${place}`, 'created: 2026-11-10', '---', '', '## outcome', '', over.quote === false ? 'nothing' : '사용자 「좋아요」',
    over.pointer ?? '', ''].join('\n'))
}
const releases = (version: string) => put('docs/RELEASES.md', `# Releases\n\n## ${version} — x (2026-11-10)\n\n1. 요약\n`)

function run(tool: string, input: Record<string, unknown>, who: 'main' | 'prdt-developer' = 'main', env: Record<string, string> = {}): string {
  const ev: Record<string, unknown> = { session_id: 's', transcript_path: path.join(sb, 's.jsonl'), cwd: root, hook_event_name: 'PreToolUse',
    tool_name: tool, tool_input: input, tool_use_id: 't' }
  if (who === 'main') ev.agent_type = 'prdt-po'
  else { ev.agent_type = who; ev.agent_id = 'agent-x' }
  const e = { ...process.env, HOME: home, PRDT_BIN: CLI, PRDT_LANG: 'en', ...env }
  delete e.PRDT_HOME
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', env: e })
  expect(r.status).toBe(0)
  return r.stdout
}
function reason(out: string): string {
  expect(out, 'expected a deny').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
const stageJson = (st: Record<string, unknown>) => JSON.stringify({ schema_version: 1, current_task: null, ...st })
const writeState = (st: Record<string, unknown>, who: 'main' | 'prdt-developer' = 'main', env: Record<string, string> = {}) =>
  run('Write', { file_path: state, content: stageJson(st) }, who, env)

describe.skipIf(!PY)('T-1497 Build entry gate — po-state stage → build', () => {
  beforeEach(() => mk())

  test('non-patch version, no decision ticket → denied naming version and what is missing; nothing written by the hook', () => {
    const why = reason(writeState({ stage: 'build', version: 'v1.2' }))
    expect(why).toContain('[prdt build-entry guard]')
    expect(why).toBe('[prdt build-entry guard] denied po-state write: stage → `build` for v1.2 needs, in docs/p/tickets/v1.2, a `type: decision` ticket with `place: build-entry`, `status: done`, user quote in `outcome`; none there. Next: put Build entry to the user on that ticket, reply verbatim → `outcome`, close, re-run.')
  }, T)

  test('a major-only version (v2) is gated like v<N>.<m>', () => {
    mk({ stage: 'define', version: 'v2' })
    expect(reason(writeState({ stage: 'build', version: 'v2' }))).toContain('for v2 needs')
  }, T)

  test('open ticket → not closed; closed without a user quote → no quote; wrong place / other version do not count', () => {
    decision('v1.2', 'build-entry', { status: 'open', id: 'T-1' })
    expect(reason(writeState({ stage: 'build', version: 'v1.2' }))).toContain('; T-1 still open. Next:')
    mk()
    decision('v1.2', 'build-entry', { quote: false, id: 'T-2' })
    expect(reason(writeState({ stage: 'build', version: 'v1.2' }))).toContain('; T-2 `outcome` holds no user quote. Next:')
    mk()
    decision('v1.2', 'deploy'); decision('v1.3', 'build-entry')
    expect(reason(writeState({ stage: 'build', version: 'v1.2' }))).toContain('; none there. Next:')
  }, T)

  test('a closed build-entry decision with a user quote lets Write, Edit and MultiEdit through', () => {
    decision('v1.2', 'build-entry')
    expect(writeState({ stage: 'build', version: 'v1.2' })).toBe('')
    const edit = { file_path: state, old_string: '"stage": "define"', new_string: '"stage": "build"' }
    expect(run('Edit', edit)).toBe('')
    expect(run('MultiEdit', { file_path: state, edits: [edit] })).toBe('')
  }, T)

  test('Edit and MultiEdit are judged on the file AFTER the replacement', () => {
    const edit = { file_path: state, old_string: '"stage": "define"', new_string: '"stage": "build"' }
    expect(reason(run('Edit', edit))).toContain('stage → `build` for v1.2 needs')
    expect(reason(run('MultiEdit', { file_path: state, edits: [{ old_string: '"v1.2"', new_string: '"v1.3"' }, { old_string: '"define"', new_string: '"build"' }] })))
      .toContain('for v1.3')
    // an edit that does not move the stage is silent, and one that cannot apply is the tool's own failure
    expect(run('Edit', { file_path: state, old_string: '"current_task": null', new_string: '"current_task": {"ticket_id": "T-1"}' })).toBe('')
    expect(run('Edit', { file_path: state, old_string: 'no such text', new_string: '"build"' })).toBe('')
  }, T)

  test('a patch version (v<N>.<m>.<p>) is not gated', () => {
    mk({ stage: 'idle', version: 'v1.2.1' })
    expect(writeState({ stage: 'build', version: 'v1.2.1' })).toBe('')
  }, T)

  test('only an ENTRY is gated: stage and version unchanged in build, other stages, other files', () => {
    mk({ stage: 'build', version: 'v1.2' })
    expect(writeState({ stage: 'build', version: 'v1.2', current_task: { ticket_id: 'T-1' } })).toBe('')
    expect(writeState({ stage: 'ship', version: 'v1.2' })).toBe('')
    expect(writeState({ stage: 'idle', version: 'v1.2' })).toBe('')
    expect(run('Write', { file_path: path.join(root, 'docs', 'p', 'prd', 'PRD.md'), content: '"stage": "build"' })).toBe('')
    // a version change while in build is a new entry
    expect(reason(writeState({ stage: 'build', version: 'v1.3' }))).toContain('for v1.3')
  }, T)

  test('an added product entering build is checked in its own tickets dir; the first product stays as it was', () => {
    mk({ stage: 'build', version: 'v1.2', products: { arc: { stage: 'define', version: 'v3' } } }, { slug: 'p', products: [{ name: 'arc' }] })
    put('docs/arc/prd/PRD.md', '# PRD\n')
    const next = { stage: 'build', version: 'v1.2', products: { arc: { stage: 'build', version: 'v3' } } }
    expect(reason(writeState(next))).toContain('stage → `build` for arc/v3 needs, in docs/arc/tickets/v3,')
    decision('v3', 'build-entry', { product: 'arc' })
    expect(writeState(next)).toBe('')
  }, T)

  test('an added product with no docs/<p>/ folder yet is told its real search dir docs/<p>/tickets/<v>', () => {
    mk({ stage: 'build', version: 'v1.2', products: { zed: { stage: 'define', version: 'v3' } } }, { slug: 'p' })
    const why = reason(writeState({ stage: 'build', version: 'v1.2', products: { zed: { stage: 'build', version: 'v3' } } }))
    expect(why).toContain('for zed/v3 needs, in docs/zed/tickets/v3,')
    expect(why).not.toContain('_shared')
  }, T)

  test('a worker is held to it too and told to return blocked', () => {
    const why = reason(writeState({ stage: 'build', version: 'v1.2' }, 'prdt-developer'))
    expect(why).toContain('Next: return `blocked` naming this write; the PO asks Build entry.')
  }, T)

  // T-1529 (QA d-v1164-t1528-qa1): a po-state product key that is not kebab made check-place exit with a
  // non-JSON error, and the guard let the write through
  test('denies naming the failure when check-place runs but gives no result (a non-kebab product key)', () => {
    const why = reason(writeState({ stage: 'define', version: 'v1.2', products: { Arc: { stage: 'build', version: 'v1.3' } } }))
    expect(why).toContain('[prdt build-entry guard] denied po-state write: stage → `build` for Arc/v1.3 could not be checked — `prdt tickets check-place` gave no result (exit 1: ')
    expect(why).toContain('is not a version id')
  }, T)

  test('fails OPEN when the prdt CLI is unusable (explicit PRDT_BIN missing)', () => {
    expect(writeState({ stage: 'build', version: 'v1.2' }, 'main', { PRDT_BIN: '/nonexistent/prdt' })).toBe('')
  }, T)

  test('a relative file_path is resolved against the event cwd', () => {
    expect(reason(run('Write', { file_path: '.prdt/po-state.json', content: stageJson({ stage: 'build', version: 'v1.2' }) }))).toContain('for v1.2')
  }, T)
})

// T-1564 (deploy design §2.2 · §2.3 · I3): the T-1497 deploy-decision half of this guard is gone — only the
// standalone `prdt deploy merge|push|promote <T-NNN>` passes, and `prdt deploy` checks its decision by `target:` itself.
describe.skipIf(!PY)('T-1564 deploy shape — only a standalone `prdt deploy …` passes', () => {
  const bash = (command: string, who: 'main' | 'prdt-developer' = 'main', env: Record<string, string> = {}) => run('Bash', { command }, who, env)
  beforeEach(() => mk({ stage: 'ship', version: 'v1.2' }))

  // §2.3, one row each (qa1 · qa2 · qa3); qa2's refspec-less row is five tools
  const TWELVE = [
    'git push origin v1.16.4 main',                                        // qa1 first refspec only read
    'git push origin main:v1.16.2',                                        // qa1 tag name only read
    'git tag -f v1.16.2 HEAD && git push origin v1.16.2',                  // qa1 tag -f moves an old tag
    'git push origin b3ae5df9:refs/heads/main',                            // qa1 push back to an old version
    'git push --tags', 'git push --all origin', 'vercel --prod', 'netlify deploy --prod', 'gh pr merge 21 --merge', // qa2 no refspec
    'git checkout main && git push origin HEAD',                           // qa2 checkout then push HEAD
    'git checkout main && prdt deploy push T-9',
    'git merge dev && git push origin main', 'git commit -qm x && prdt deploy push T-9', 'git checkout main && git reset --hard dev && git push', // qa2
    'git tag -f v1.2 HEAD && git push origin +refs/tags/v1.2',             // qa2 tag -f at Build
    'git log -1 --format=%H --output=.git/refs/heads/main && git push origin main', // qa3 read-only git writes a ref
    'git log -1 --format=%H --output=.git/refs/heads/main && prdt deploy push T-9',
    'git show -s --format=%H --output=.git/refs/tags/v1.2 && prdt deploy push T-9', // qa3 git show --output
    "git ls-remote --upload-pack='git push origin main' origin",          // qa3 --upload-pack runs a command
    "git ls-remote --upload-pack='prdt deploy push T-9' origin",
    'HOME=/x git push origin main', 'HOME=/x prdt deploy push T-9',        // qa3 env prefix
  ]

  test('the twelve bypass shapes of §2.3 are denied at stage ship, whatever decision exists', () => {
    decision('v1.2', 'deploy', { id: 'T-9', pointer: 'RELEASES.md#v1.2' }); releases('v1.2')
    for (const c of TWELVE) expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
  }, T)

  test('a prdt deploy that is not the whole input is denied: wrapper, redirect, runner, second command, interpreter', () => {
    decision('v1.2', 'deploy', { id: 'T-9' })
    for (const c of ['prdt deploy push T-9 > /tmp/o', 'prdt deploy push T-9; true', 'env prdt deploy merge T-9', 'npx prdt deploy push T-9',
      'bash -c "prdt deploy push T-9"', 'python3 -I /x/prdt deploy push T-9', 'prdt deploy push T-9 --ref v1', 'prdt deploy push "T-9" && echo',
      'prdt deploy push\nT-9', 'prdt deploy promote T-9 | tee x']) {
      const why = reason(bash(c))
      expect(why, c).toContain('inside a longer input')
    }
  }, T)

  test('the standalone shape passes once the decision folder version entered ship — not po-state\'s version', () => {
    decision('v1.16.4', 'deploy', { id: 'T-9' })
    for (const c of ['prdt deploy push T-9', '  prdt deploy merge T-9\n', 'prdt deploy promote T-9']) {
      setState({ stage: 'build', version: 'v1.17' })
      const why = reason(bash(c))
      expect(why, c).toContain('v1.16.4 (the folder of T-9) has not entered ship')
      expect(why, c).toContain('docs/_shared/wiki/log.md has no `v1.16.4 readiness N/A-skip` line')
    }
    setState({ stage: 'ship', version: 'v1.17' })
    expect(reason(bash('prdt deploy push T-9'))).toContain('v1.16.4 (the folder of T-9)')
    setState({ stage: 'ship', version: 'v1.16.4' })
    expect(bash('prdt deploy push T-9')).toBe('')
    setState({ stage: 'build', version: 'v1.17' })
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-11-17 v1.16.4 readiness N/A-skip (planned patch)\n')
    expect(bash('prdt deploy push T-9')).toBe('')
    expect(bash('prdt deploy merge T-9')).toBe('')
    expect(reason(bash('prdt deploy push T-9 && true'))).toContain('inside a longer input')
  }, T)

  test('a worker is told to return blocked; ship entry fails open on an unusable CLI (the command re-checks)', () => {
    decision('v1.3', 'deploy', { id: 'T-9' })
    expect(reason(bash('git push origin main', 'prdt-developer'))).toContain('Next: return `blocked` naming this deploy; the PO runs `prdt deploy`.')
    expect(reason(bash('prdt deploy push T-9', 'prdt-developer'))).toContain('Next: return `blocked` naming this deploy; the PO runs ship entry.')
    expect(bash('prdt deploy push T-9', 'main', { PRDT_BIN: '/nonexistent/prdt' })).toBe('')
    expect(reason(bash('git push origin main', 'main', { PRDT_BIN: '/nonexistent/prdt' }))).toContain('[prdt deploy guard]')
  }, T)

  // dev3 (T-1581 design §2.1 · T-1597 = A): promote is a pass shape; the product is the decision folder's
  test('standalone `prdt deploy promote <T-NNN>` passes after ship entry of its folder version, like merge|push; `run` is no deploy', () => {
    decision('v1.16.4', 'deploy', { id: 'T-9' })
    setState({ stage: 'build', version: 'v1.17' })
    expect(reason(bash('prdt deploy promote T-9'))).toContain('denied Bash prdt deploy promote T-9: v1.16.4 (the folder of T-9) has not entered ship')
    for (const c of ['prdt deploy promote T-9 && true', 'env prdt deploy promote T-9', 'npx prdt deploy promote T-9', 'prdt deploy promote T-9 > /tmp/o'])
      expect(reason(bash(c)), c).toContain('inside a longer input')
    setState({ stage: 'ship', version: 'v1.16.4' })
    expect(bash('prdt deploy promote T-9')).toBe('')
    expect(bash('prdt deploy promote --help')).toBe('')
    expect(bash('prdt deploy run T-9')).toBe('')   // not a CLI action (argparse refuses it): nothing ships
  }, T)

  // T-1844: `--hotfix` (T-1720) is taken on merge|push by the CLI's DEPLOY_ACTION_FLAGS — the guard reads that table
  test('standalone `prdt deploy merge|push` with one `--hotfix` before or after <T-NNN> passes after ship entry', () => {
    decision('v1.16.4', 'deploy', { id: 'T-9' })
    setState({ stage: 'build', version: 'v1.17' })
    expect(reason(bash('prdt deploy push --hotfix T-9'))).toBe(reason(bash('prdt deploy push T-9')))   // same ship-entry check, same text
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-12-17 v1.16.4 readiness N/A-skip (hotfix)\n')
    for (const c of ['prdt deploy push --hotfix T-9', 'prdt deploy push T-9 --hotfix', 'prdt deploy merge --hotfix T-9', 'prdt deploy merge T-9 --hotfix',
      'prdt\tdeploy\tpush\t--hotfix\tT-9', '  prdt deploy push  T-9   --hotfix\n'])
      expect(bash(c), c).toBe('')
  }, T)

  test('`--hotfix` still denied on promote, twice, beside another flag, as `=` form, quoted, with a prefix, a second command, a redirect or a wrapper', () => {
    decision('v1.16.4', 'deploy', { id: 'T-9' })
    setState({ stage: 'build', version: 'v1.17' })
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-12-17 v1.16.4 readiness N/A-skip (hotfix)\n')
    for (const c of ['prdt deploy promote --hotfix T-9', 'prdt deploy promote T-9 --hotfix', 'prdt deploy push --hotfix --hotfix T-9',
      'prdt deploy push --hotfix T-9 --hotfix', 'prdt deploy push --hotfix T-9 --ref v1', 'prdt deploy push --hotfix --dry-run T-9',
      'prdt deploy push --hotfix=1 T-9', 'prdt deploy push --hotfix= T-9', 'prdt deploy push "--hotfix" T-9', "prdt deploy push '--hotfix' T-9",
      'prdt deploy push --hot T-9', 'prdt deploy push --hotfix', 'prdt deploy push --hotfix T-9 T-10', 'HOME=/x prdt deploy push --hotfix T-9',
      'ALLOW_MAIN_PUSH=1 prdt deploy push --hotfix T-9', 'prdt deploy push --hotfix T-9; true', 'prdt deploy push --hotfix T-9 && echo',
      'prdt deploy push --hotfix T-9 > /tmp/o', 'prdt deploy push --hotfix T-9 | tee x', 'env prdt deploy push --hotfix T-9',
      'npx prdt deploy push --hotfix T-9', 'bash -c "prdt deploy push --hotfix T-9"', 'prdt deploy push --hotfix\nT-9'])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard] denied Bash prdt deploy ')
    // no CLI (or one without the table): the flag is no standalone shape — the guard keeps no copy of its own
    expect(reason(bash('prdt deploy push --hotfix T-9', 'main', { PRDT_BIN: '/nonexistent/prdt' }))).toContain('inside a longer input')
    expect(bash('prdt deploy push T-9', 'main', { PRDT_BIN: '/nonexistent/prdt' })).toBe('')
  }, T)

  // T-1844 replay (ntf-pm T-RCH-113): an added product builds its next version while a patch of it ships as a hotfix
  test('ntf-pm shape: added product at build of v2.0, patch decision in v1.10.5 with its N/A-skip line → `--hotfix` passes', () => {
    mk({ stage: 'idle', version: 'v3.0', products: { arc: { stage: 'build', version: 'v2.0' } } }, { slug: 'p', products: [{ name: 'arc' }] })
    put('docs/arc/prd/PRD.md', '# PRD\n')
    decision('v1.10.5', 'deploy', { id: 'T-RCH-113', product: 'arc' })
    expect(reason(bash('prdt deploy push --hotfix T-RCH-113'))).toContain('arc/v1.10.5 (the folder of T-RCH-113) has not entered ship')
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-12-17 arc/v1.10.5 readiness N/A-skip: emergency hotfix while v2.0 is in build\n')
    expect(bash('prdt deploy push --hotfix T-RCH-113')).toBe('')
    expect(bash('prdt deploy merge T-RCH-113 --hotfix')).toBe('')
    expect(reason(bash('prdt deploy promote --hotfix T-RCH-113'))).toContain('inside a longer input')
  }, T)

  // T-1844 QA d-v119-t1844-qa1: a table entry alone never widens the guard — a flag passes only when the CLI's parser
  // declares it store_true (a value flag would read <T-NNN> as its value). The stub CLI is the real one with one override.
  function stubCli(override: string): string {
    const dir = path.join(sb, `stub-cli-${Math.random().toString(36).slice(2)}`)
    fs.mkdirSync(dir, { recursive: true })
    const real = path.join(path.dirname(CLI), 'prdt_cli.py')
    fs.writeFileSync(path.join(dir, 'prdt_cli.py'), ['import sys', 'from importlib.machinery import SourceFileLoader',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(CLI))})`,
      `_m = SourceFileLoader("prdt_cli_real", ${JSON.stringify(real)}).load_module()`,
      'globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__")})', override, ''].join('\n'))
    fs.writeFileSync(path.join(dir, 'prdt'), `#!/bin/sh\nexec ${JSON.stringify(CLI)} "$@"\n`, { mode: 0o755 })
    return path.join(dir, 'prdt')
  }

  test('a value flag put in DEPLOY_ACTION_FLAGS (push=(--hotfix, --ref)) is still denied; an unreadable parser admits no flag', () => {
    decision('v1.16.4', 'deploy', { id: 'T-9' })
    setState({ stage: 'build', version: 'v1.17' })
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-12-17 v1.16.4 readiness N/A-skip (hotfix)\n')
    const today = reason(bash('prdt deploy push --ref T-9'))   // the real CLI: --ref is in no table entry
    expect(today).toContain('denied Bash prdt deploy push inside a longer input')
    const valueFlag = { PRDT_BIN: stubCli('DEPLOY_ACTION_FLAGS = {"merge": ("--hotfix",), "push": ("--hotfix", "--ref"), "promote": ()}') }
    for (const c of ['prdt deploy push --ref T-9', 'prdt deploy push T-9 --ref', 'prdt deploy push --hotfix --ref T-9'])
      expect(reason(bash(c, 'main', valueFlag)), c).toBe(today)
    expect(bash('prdt deploy push --hotfix T-9', 'main', valueFlag)).toBe('')   // the store_true entry still passes
    for (const override of ['def deploy_store_true(add_arguments=None):\n    raise RuntimeError("x")', 'del deploy_store_true']) {
      const env = { PRDT_BIN: stubCli(override) }
      expect(reason(bash('prdt deploy push --hotfix T-9', 'main', env)), override).toContain('inside a longer input')
      expect(bash('prdt deploy push T-9', 'main', env), override).toBe('')   // plain <T-NNN> unchanged
    }
  }, T)

  test('drift, read from the parser actions both ways: every store_true option of `prdt deploy` is in DEPLOY_ACTION_FLAGS (or excluded), every table flag is store_true', () => {
    const py = [
      'import json, sys',
      'from importlib.machinery import SourceFileLoader',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(CLI))})`,
      `m = SourceFileLoader("prdt_cli", ${JSON.stringify(path.join(path.dirname(CLI), 'prdt_cli.py'))}).load_module()`,
      'def alias(p):',
      '    m.deploy_add_arguments(p); p.add_argument("-n", "--dry-run", action="store_true")',
      'def mutex(p):',
      '    m.deploy_add_arguments(p); g = p.add_mutually_exclusive_group(); g.add_argument("--force", action="store_true"); g.add_argument("--quiet", action="store_true")',
      'T = m.DEPLOY_ACTION_FLAGS',
      'print(json.dumps({',
      '  "real": m.deploy_flag_drift(),',
      '  "bools": m.deploy_store_true(),',
      '  "alias": m.deploy_flag_drift(alias),',
      '  "alias_listed": m.deploy_flag_drift(alias, {**T, "push": T["push"] + ("--dry-run",)}),',
      '  "alias_excluded": m.deploy_flag_drift(alias, excluded=("--dry-run",)),',
      '  "mutex": m.deploy_flag_drift(mutex),',
      '  "mutex_listed": m.deploy_flag_drift(mutex, {**T, "merge": T["merge"] + ("--force", "--quiet")}),',
      '  "value": m.deploy_flag_drift(table={**T, "push": T["push"] + ("--ref",)}),',
      '  "short": m.deploy_flag_drift(alias, {**T, "push": T["push"] + ("-n",)}),',
      '}))',
    ].join('\n')
    const e = { ...process.env, HOME: home, PRDT_LANG: 'en' }
    delete e.PRDT_HOME
    const r = spawnSync('python3', ['-c', py], { encoding: 'utf8', env: e })
    expect(r.status, r.stderr).toBe(0)
    const d = JSON.parse(r.stdout.trim().split('\n').pop() as string)
    expect(d.real).toEqual([])   // the shipping CLI: parser and table agree
    expect(d.bools.length).toBeGreaterThan(0)   // the reader sees the parser's store_true options (not an empty pass)
    expect(d.alias).toEqual(['unlisted -n, --dry-run'])   // a short alias, shown `[-n]` in usage, is still seen
    expect(d.alias_listed).toEqual([])
    expect(d.alias_excluded).toEqual([])
    expect(d.mutex).toEqual(['unlisted --force', 'unlisted --quiet'])   // a mutually exclusive group's options are seen
    expect(d.mutex_listed).toEqual([])
    expect(d.value).toEqual(['not store_true --ref'])   // a value flag in the table is caught without a hard-coded literal
    expect(d.short).toEqual([])   // `-n` is a store_true string of that option — the guard still admits only `--name` words
  }, T)

  test('a caller-supplied ALLOW_MAIN_PUSH never rides a deploy: prefix, env, export — denied at stage ship', () => {
    decision('v1.2', 'deploy', { id: 'T-9' })
    for (const c of ['ALLOW_MAIN_PUSH=1 git push origin main', 'ALLOW_MAIN_PUSH=1 prdt deploy push T-9', 'ALLOW_MAIN_PUSH=1 prdt deploy promote T-9',
      'env ALLOW_MAIN_PUSH=1 prdt deploy merge T-9', 'export ALLOW_MAIN_PUSH=1; prdt deploy push T-9', 'export ALLOW_MAIN_PUSH=1 && git push origin main'])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
  }, T)

  test('added product: ship entry is read for <product>/<version> of the decision folder; a deploy object the CLI refuses is denied (T-1529)', () => {
    mk({ stage: 'ship', version: 'v1.2' }, { slug: 'p', products: [{ name: 'home2' }] })
    put('docs/home2/prd/PRD.md', '# PRD\n')
    decision('v1.2', 'deploy', { id: 'T-9', product: 'home2' })
    for (const act of ['push', 'merge', 'promote'])
      expect(reason(bash(`prdt deploy ${act} T-9`)), act).toContain('home2/v1.2 (the folder of T-9) has not entered ship')
    setState({ stage: 'ship', version: 'v1.2', products: { home2: { stage: 'ship', version: 'v1.2' } } })
    expect(bash('prdt deploy promote T-9')).toBe('')
    setState({ stage: 'ship', version: 'v1.2' })
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-11-18 home2/v1.2 readiness N/A-skip\n')
    expect(bash('prdt deploy push T-9')).toBe('')
    put('docs/_shared/wiki/log.md', '# Log\n')
    put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'home2', deploy: 'bad' }] }))
    // T-1529 (QA d-v117-t1564-qa2 row a): the guard used to open here, leaving only the command's refusal
    expect(reason(bash('prdt deploy push T-9'))).toBe('[prdt deploy guard] denied Bash prdt deploy push T-9: the deploy check could not pass — '
      + 'the deploy config is refused: `deploy` in .prdt/config.json `products[home2]` is not an object with `remote` / `vercel` / `run`. Next: fix that, then re-run.')
    expect(reason(bash('prdt deploy push T-9', 'prdt-developer'))).toContain('Next: return `blocked` naming this deploy and that fact.')
  }, T)

  // T-1529: the ship-entry check failing for any reason denies, naming the failure — never opens
  test('the deploy check failing denies naming it: no such decision, a non-kebab product folder, a code.dir the CLI cannot use', () => {
    mk({ stage: 'ship', version: 'v1.2' }, { slug: 'p', products: [{ name: 'home2' }] })
    put('docs/home2/prd/PRD.md', '# PRD\n')
    expect(reason(bash('prdt deploy push T-77'))).toContain('denied Bash prdt deploy push T-77: the deploy check could not pass — no ticket T-77 in a version folder')
    decision('v1.2', 'deploy', { id: 'T-8', product: 'Arc' })   // not a product key: never read as a decision folder
    expect(reason(bash('prdt deploy merge T-8'))).toContain('the deploy check could not pass — no ticket T-8 in a version folder')
    decision('v1.2', 'deploy', { id: 'T-9', product: 'home2' })
    put('docs/_shared/wiki/log.md', '# Log\n- 2026-11-18 home2/v1.2 readiness N/A-skip\n')
    fs.mkdirSync(path.join(root, 'h2', 'web'), { recursive: true })
    put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'home2', code: { dir: 'h2' } }] }))
    // T-1529 (QA d-v117-t1529-qa1): a folder that is not the toplevel of its own git repo is refused
    expect(reason(bash('prdt deploy push T-9'))).toContain('the deploy config is refused: `code.dir` `h2` in .prdt/config.json `products[home2]` is not the top folder of its own git repository')
    expect(spawnSync('git', ['init', '-q', path.join(root, 'h2')]).status).toBe(0)
    expect(bash('prdt deploy push T-9')).toBe('')   // its own code repo folder: passes
    put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'home2', code: { dir: 'h2/web' } }] }))
    expect(reason(bash('prdt deploy push T-9'))).toContain('is not the top folder of its own git repository (git climbs to the repo at ')
    put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'Home2', code: { dir: 'h2' } }] }))
    expect(reason(bash('prdt deploy push T-9'))).toContain('names `Home2`, not a product key')
    for (const [dir, fact] of [['../h2', '`code.dir` ../h2 in .prdt/config.json `products[home2]` is not a folder name inside the project'],
      [sb, 'is not a folder name inside the project'], ['nope', '`code.dir` `nope` in .prdt/config.json `products[home2]` is not a folder of the project']]) {
      put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'home2', code: { dir: dir } }] }))
      const why = reason(bash('prdt deploy push T-9'))
      expect(why, dir).toContain('the deploy check could not pass — the deploy config is refused: `code.dir` ')
      expect(why, dir).toContain(fact)
    }
    put('.prdt/config.json', JSON.stringify({ slug: 'p', products: [{ name: 'home2', code: 'h2' }] }))
    expect(reason(bash('prdt deploy push T-9'))).toContain('`code` in .prdt/config.json `products[home2]` is not an object with `dir`')
  }, T)

  // dev2 (QA d-v117-t1564-qa1): shapes an agent writes by habit, all passing on the guard before this change
  test('habitual shapes are denied: gh global flags, gh api merge, substitutions, xargs, find -exec, code piped into a shell, split words', () => {
    for (const c of ['gh -R o/r pr merge 3', 'gh --repo o/r pr merge 3', 'gh pr -R o/r merge 3', 'gh api -X PUT repos/o/r/pulls/3/merge',
      'gh api --method=put repos/{owner}/{repo}/pulls/3/merge -f merge_method=squash', 'echo `git push origin main`', 'echo "`gh pr merge 3`"',
      'x="$(git push origin "main")"', 'echo "$(gh pr merge "3")"', 'echo "$(echo "a"; git push origin main)"',
      'echo origin main | xargs git push', 'xargs -I{} git push origin {} <<< main', 'find . -maxdepth 0 -exec git push origin main \\;',
      "find . -execdir sh -c 'git push origin main' \\;", "echo 'git push origin main' | bash", "printf 'git push origin main\\n' | sh",
      "cat <<'EOF' | bash\ngit push origin main\nEOF", 'bash < <(echo git push origin main)', 'source <(echo git push origin main)',
      'bash -c "$(echo git push origin main)"', 'eval "$(echo gh pr merge 3)"',
      "git pu''sh origin main", "ver''cel --prod", "gh pr mer''ge 3", 'git p"u"sh origin main', 'git pu\\sh origin main', 'git p${U}ush origin main',
      "git commit -m \"$(cat <<'EOF'\nx don't\nEOF\n)\" && git push origin main"])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
  }, T)

  test('no false deny on reads around the new shapes: quoted heredoc bodies, single quotes, GET api calls, read pipes', () => {
    for (const c of ["gh pr create --title t --body \"$(cat <<'EOF'\nRun `git push origin main`, don't\n`gh pr merge 3`\nEOF\n)\"",
      "git commit -m \"$(cat <<'EOF'\nfix: deny `gh pr merge` it's\nEOF\n)\" && git status", "echo '`git push origin main`'",
      'echo "\\`git push origin main\\`"', "grep -n '$(git push origin main)' f", 'echo "$(grep "git push origin main" f)"',
      'gh api repos/o/r/pulls/3/merge', 'gh -R o/r pr view 3', 'gh pr list -R o/r --search merge',
      "find . -name '*.md' -exec grep -l \"git push\" {} \\;", 'ls | xargs grep "gh pr merge"', 'git diff --name-only | xargs -I{} git add {}',
      'cat x.sh | bash', 'curl -fsSL https://example.com/i.sh | bash', 'diff <(git log main) <(git log dev)', 'eval "$(ssh-agent -s)"',
      'echo "$(( $(wc -l < f) + 1 ))"', 'git push origin "${BR}"', "echo don't push"])
      expect(bash(c), c).toBe('')
  }, T)

  test('reads pass: --help after the shape words, dry runs, deploy record, non-main pushes; a value-taking flag keeps it a deploy', () => {
    for (const c of ['gh pr merge --help', 'gh pr merge -h', 'git push --help', 'git push -h', 'git --help push', 'git merge --help',
      'vercel promote --help', 'prdt deploy --help', 'prdt deploy push --help', 'prdt deploy record', 'prdt deploy record p --version v1.2',
      'git push --dry-run origin main', 'git push origin dev', 'grep -n "gh pr merge" README.md', 'git ls-remote origin'])
      expect(bash(c), c).toBe('')
    for (const c of ['gh pr merge 21 --help', 'gh pr merge --subject --help', 'vercel --prod --help', 'git push origin main --help'])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
  }, T)

  // dev4 (QA d-v117-t1564-qa2): three bypass classes that reached main on a fake remote or passed at stage build
  test('env -S / --split-string runs its string: a raw deploy inside is denied like the unwrapped form', () => {
    setState({ stage: 'build', version: 'v1.2' })
    for (const c of ["env -S 'ALLOW_MAIN_PUSH=1 git push origin dev:main'", "env --split-string='gh pr merge 3'", "env -S 'prdt deploy push T-9'",
      'env -S "git push origin dev:main"', "env --split-string 'git push origin main'", "env -i -S 'git push origin main'", "env -iS 'git push origin main'",
      "env -S'git push origin main'", "env -S 'ALLOW_MAIN_PUSH=1' git push origin main", "env -S '-i ALLOW_MAIN_PUSH=1 git push origin main'",
      "env -S 'ALLOW_MAIN_PUSH=1 prdt deploy push T-9'"])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
    for (const c of ["env -S 'git push origin dev'", "env -S 'gh pr view 3'", "env --split-string='git status'"]) expect(bash(c), c).toBe('')
  }, T)

  test('a git alias or remote push config set in the same input cannot reach main', () => {
    setState({ stage: 'build', version: 'v1.2' })
    for (const c of ["ALLOW_MAIN_PUSH=1 git -c alias.p='push origin dev:main' p", "git -c alias.p='push origin dev:main' p", "git -c alias.p=push p origin main",
      "git -c alias.p='!git push origin main' p", "git -c alias.m='!gh pr merge 3' m", "git -c Alias.P='push origin dev:main' p",
      "git config alias.p 'push origin dev:main' && git p", "git config --global alias.p 'push origin dev:main'", "git config --local alias.p push",
      "git config alias.p '!f() { git push origin main; }; f'", "git config set alias.p 'push origin main'", "git config --add alias.x 'checkout main'",
      'git config remote.origin.push refs/heads/dev:refs/heads/main && git push', 'git config --local remote.origin.push dev:main',
      "git config remote.origin.push 'refs/heads/*:refs/heads/*'", 'git config remote.origin.mirror true', 'git -c remote.origin.push=dev:main push origin',
      'git --config-env=alias.p=X p', "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0='push origin dev:main' git p",
      "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.push GIT_CONFIG_VALUE_0=dev:main; git push origin",
      "git config alias.m 'merge dev' && git checkout main && git m"])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
    for (const c of ['git config --get alias.p', 'git config --list', 'git config --get remote.origin.push', 'git config alias.st status',
      "git -c alias.lg='log --oneline' lg", 'git config --unset alias.p', 'git config remote.origin.push refs/heads/dev:refs/heads/dev',
      'git -c user.name=x commit -qm y', 'git config get alias.p'])
      expect(bash(c), c).toBe('')
  }, T)

  test('a remote mirror config is denied as a prdt-po (main session) event and as a worker event', () => {
    setState({ stage: 'build', version: 'v1.2' })
    for (const c of ['git config remote.origin.mirror true', 'git config --local Remote.Origin.MIRROR yes', 'git -c remote.origin.mirror=true fetch'])
      for (const who of ['main', 'prdt-developer'] as const) expect(reason(bash(c, who)), `${who}: ${c}`).toContain('[prdt deploy guard]')
    for (const who of ['main', 'prdt-developer'] as const) expect(bash('git config remote.origin.mirror false', who), who).toBe('')
  }, T)

  test('gh api writes to the main ref or merges are denied; GET stays a read', () => {
    setState({ stage: 'build', version: 'v1.2' })
    for (const c of ['gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc', 'gh api repos/o/r/merges -f base=main -f head=dev',
      'gh api --method DELETE /repos/o/r/git/refs/heads/main', 'gh api -XPATCH repos/{owner}/{repo}/git/refs/heads/main --input b.json',
      'gh api --method=post repos/o/r/merges --input b.json', 'gh api repos/o/r/git/refs -f ref=refs/heads/main -f sha=abc',
      'gh api -X PUT repos/o/r/git/refs/heads/main', 'gh api https://api.github.com/repos/o/r/git/refs/heads/main -X PATCH -F force=true',
      "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'"])
      expect(reason(bash(c)), c).toContain('[prdt deploy guard]')
    for (const c of ['gh api repos/o/r/git/refs/heads/main', 'gh api -X GET repos/o/r/git/refs/heads/main', 'gh api repos/o/r/merges',
      'gh api repos/o/r/git/refs -f ref=refs/heads/feat -f sha=abc', 'gh api -X PATCH repos/o/r/git/refs/heads/dev -f sha=abc',
      "gh api graphql -f query='{ viewer { login } }'", 'gh api --method GET repos/o/r/pulls -f state=open'])
      expect(bash(c), c).toBe('')
  }, T)
})
