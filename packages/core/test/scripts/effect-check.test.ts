/**
 * effect-check.test.ts — T-1440: a ticket whose own commits changed discipline, an agent stub, a hook
 * script, a CLI `[prdt …]` line or a project override closes only with a ticket `evidence` line
 * `- replay: <case> · before k/n · after k/n` (n ≥ 3) or `- effect not shown: <reason> · user 「…」`.
 *
 * One reader (`effect_check_problems` in prdt_cli.py), every output:
 *   - the close refusal: prdt-worktree-guard.sh (PreToolUse) → `prdt tickets effect-check --gate`
 *     (E2 · E4 · E5 · E6 deny; a failure to read git / the ticket / the CLI never denies, it says so);
 *   - `prdt tickets fmt <id> --check` and `prdt doctor` (same finding lines);
 *   - the PostToolUse notices E3 · E1 (prdt-prior-tickets.sh → `tickets prior --hook`), once per session.
 *
 * Spec: docs/productune/artifacts/v1.16.4/effect-check-duty-draft.md §2 group 5 · §3 (deny wording verbatim).
 * One sandbox project (code repo + meta repo) built once for the file; every subprocess gets a sandbox
 * HOME and an explicit cwd.
 */

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { copyPrdtCli, prdtSource } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE, 'scripts', 'prdt')
const CLI_PY = path.join(CORE, 'scripts', 'prdt_cli.py')
const GUARD = path.join(CORE, 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const PRIOR_SRC = path.join(CORE, 'scripts', 'hooks', 'prdt-prior-tickets.sh')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 60_000

let sb: string, root: string, code: string, home: string, prdtHome: string, priorHook: string, fakeBin: string
const hash: Record<string, string> = {}

const GIT_ENV = () => ({ ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })
function git(args: string[], cwd = code): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env: GIT_ENV(), timeout: subprocessTimeout('quick') }).trim()
}
const metaGit = (args: string[]) => git(['--git-dir', path.join(root, '.prdt', 'meta.git'), '--work-tree', root, ...args], root)

function put(rel: string, body: string, base = code): void {
  const p = path.join(base, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
/** One commit in the code repo; its short hash is kept under `key`. */
function commit(key: string, subject: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) put(rel, body)
  git(['add', '-A'])
  git(['commit', '-q', '-m', subject])
  hash[key] = git(['log', '-1', '--format=%h'])
}

/** One code commit dated `when` (author and committer); its short hash is kept under `key`. */
function commitAt(key: string, subject: string, when: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) put(rel, body)
  git(['add', '-A'])
  execFileSync('git', ['commit', '-q', '-m', subject], { cwd: code, env: { ...GIT_ENV(), GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } })
  hash[key] = git(['log', '-1', '--format=%h'])
}
/** One meta repo commit of `rel` (project-relative), committer date `when`. */
function metaCommitAt(rel: string, when: string, subject: string): void {
  const args = ['--git-dir', path.join(root, '.prdt', 'meta.git'), '--work-tree', root]
  execFileSync('git', [...args, 'add', rel], { cwd: root, env: GIT_ENV() })
  execFileSync('git', [...args, 'commit', '-q', '-m', subject], { cwd: root, env: { ...GIT_ENV(), GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } })
}

const PROBLEM = '첫 응답이 질문을 다시 묻는다 (r3 사례)'
interface Tk { status?: string; created?: string; closed?: string | null; type?: string; evidence?: string; problem?: string; extra?: string }
function text(id: string, o: Tk = {}): string {
  const fm = [`id: ${id}`, 'slug: s', `type: ${o.type ?? 'design'}`, `status: ${o.status ?? 'open'}`, 'assignee: po',
    `created: ${o.created ?? '2026-11-06'}`]
  if (o.closed) fm.push(`closed: ${o.closed}`)
  return ['---', ...fm, '---', '', '## problem', '', o.problem ?? PROBLEM, '', '## acceptance', '', '- a', '',
    '## evidence', '', o.evidence ?? '', '', '## outcome', '', o.extra ?? '끝', '', '## log', '', '- x', ''].join('\n')
}
const tpath = (id: string) => path.join(root, 'docs', 'tickets', 'v1.0', `${id}.md`)
function ticket(id: string, o: Tk = {}): string {
  fs.writeFileSync(tpath(id), text(id, o))
  return tpath(id)
}

beforeAll(() => {
  sb = fs.realpathSync(tmpDir('effect-1440-'))
  root = path.join(sb, 'proj'); code = path.join(root, 'code'); home = path.join(sb, 'home'); prdtHome = path.join(home, '.prdt')
  for (const d of [code, path.join(root, 'docs', 'tickets', 'v1.0'), path.join(prdtHome, 'bin'), path.join(prdtHome, 'hooks')])
    fs.mkdirSync(d, { recursive: true })
  put('.prdt/po-state.json', '{}\n', root)
  put('.prdt/config.json', '{"slug":"p","code":{"dir":"code"}}\n', root)
  put('.prdt/overrides/po.md', '# PO overrides\n', root)
  // the hook copy the PostToolUse notices run through (the installed layout: hooks/ beside bin/prdt)
  copyPrdtCli(CLI, path.join(prdtHome, 'bin', 'prdt'))
  fs.copyFileSync(path.join(CORE, 'scripts', 'prdt-messages.json'), path.join(prdtHome, 'bin', 'prdt-messages.json'))
  priorHook = path.join(prdtHome, 'hooks', 'prdt-prior-tickets.sh')
  fs.copyFileSync(PRIOR_SRC, priorHook)
  fs.chmodSync(priorHook, 0o755)

  git(['init', '-q', '-b', 'dev'])
  commit('base', 'chore: base', { 'src/app.ts': 'export {}\n', 'packages/core/scripts/prdt_cli.py': 'X = "[prdt old tag] a"\n' })
  commit('T-20', 'feat: discipline line (T-20)', { 'packages/core/discipline/contracts.md': '# c\n- rule\n' })
  commit('T-21', 'fix: hook wording (T-21, T-22 follow-up)', { 'packages/core/scripts/hooks/prdt-x.sh': 'echo "[prdt x] y"\n' })
  commit('T-23', 'refactor: hook rename (T-23)', { 'packages/core/scripts/hooks/prdt-x.sh': 'echo "[prdt x] y" # r\n' })
  commit('T-25', 'docs: align T-24 wording with the annex (T-25)', { 'packages/core/discipline/contracts/a.md': '# a\n' })
  // a file move: the same `[prdt …]` line removed and added → no new hook text
  commit('T-26', 'chore: move tag (T-26)', { 'packages/core/scripts/prdt_cli.py': '# moved\nX = "[prdt old tag] a"\n' })
  commit('T-27', 'feat: new tag (T-27)', { 'packages/core/scripts/prdt_cli.py': '# moved\nX = "[prdt old tag] a"\nY = "[prdt new tag] b"\n' })
  commit('T-28', 'feat: app (T-28)', { 'src/app.ts': 'export const a = 1\n' })
  commit('T-29', 'feat: agent stub (T-29)', { 'packages/core/agents/prdt-po.md': '# po\n' })
  // T-1525: a comment · docstring that names `[prdt …]` is not hook text; an added printed string is
  const CLI_PY = 'packages/core/scripts/prdt_cli.py'
  const base27 = '# moved\nX = "[prdt old tag] a"\nY = "[prdt new tag] b"\n'
  commit('T-1570', 'docs: comment only (T-1570)', { [CLI_PY]: base27 + '# the [prdt note] line is printed elsewhere\ndef f():\n    \"\"\"Prints [prdt docstring] text.\"\"\"\n    return 1\n' })
  commit('T-1571', 'feat: printed string (T-1571)', { [CLI_PY]: base27 + '# the [prdt note] line is printed elsewhere\ndef f():\n    \"\"\"Prints [prdt docstring] text.\"\"\"\n    return "[prdt printed] z"\n' })
  // T-1585: a part in prdt_cmd/ is CLI source too — a string added there is hook text; one moved from the
  // body into a part (the split) is not
  const PART = (n: string) => `packages/core/scripts/prdt_cmd/${n}.py`
  commit('T-1590', 'feat: part tag (T-1590)', { [PART('x')]: 'Z = "[prdt part] p"\n' })
  commit('T-1591', 'chore: move into a part (T-1591)', { [CLI_PY]: base27, [PART('y')]: 'def f():\n    return "[prdt printed] z"\n' })
  // an unchanged rename — of a part, or of the body itself into a part and back — moves text, adds none
  const mv = (key: string, subject: string, from: string, to: string) => {
    git(['mv', from, to]); git(['commit', '-q', '-m', subject]); hash[key] = git(['log', '-1', '--format=%h'])
  }
  mv('T-1592', 'chore: rename a part (T-1592)', PART('y'), PART('w'))
  mv('T-1593', 'chore: body into a part (T-1593)', CLI_PY, PART('body'))
  mv('T-1594', 'chore: body back (T-1594)', PART('body'), CLI_PY)

  // the meta repo: an override committed under T-30's close autosave
  git(['init', '-q', '--bare', path.join(root, '.prdt', 'meta.git')], root)
  metaGit(['add', '.prdt/overrides/po.md', '.prdt/config.json'])
  metaGit(['commit', '-q', '-m', 'meta: base'])
  put('.prdt/overrides/po.md', '# PO overrides\n- a line\n', root)
  metaGit(['add', '.prdt/overrides/po.md'])
  metaGit(['commit', '-q', '-m', 'T-30 [status-change: open→done]'])
  hash['T-30'] = metaGit(['log', '-1', '--format=%h'])

  fakeBin = path.join(sb, 'fakebin')
  fs.mkdirSync(fakeBin)
}, T)

afterAll(() => {
  try { fs.chmodSync(tpath('T-60'), 0o644) } catch { /* not made */ }
  fs.rmSync(sb, { recursive: true, force: true })
})

// ── runners ──────────────────────────────────────────────────────────────────

type Who = 'main' | 'prdt-developer'
function guard(tool: string, input: Record<string, unknown>, who: Who = 'main', env: Record<string, string> = {}): string {
  const ev: Record<string, unknown> = { session_id: 's', transcript_path: path.join(sb, 's.jsonl'), cwd: root,
    hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't' }
  if (who === 'main') ev.agent_type = 'prdt-po'
  else { ev.agent_type = who; ev.agent_id = 'agent-x' }
  // the gate's "today" is injected, never the wall clock (default: the day before the landing date)
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, PRDT_BIN: CLI, PRDT_EFFECT_TODAY: '2026-11-10', ...env }
  delete e.PRDT_HOME
  const r = spawnSync('bash', [GUARD], { cwd: root, input: JSON.stringify(ev), encoding: 'utf8', env: e, timeout: subprocessTimeout('cli') * 2 })
  expect(r.status).toBe(0)
  return r.stdout
}
function denyOf(out: string): string {
  expect(out, 'expected a deny').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
function contextOf(out: string): string {
  expect(out, 'expected additionalContext').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBeUndefined()
  return j.hookSpecificOutput.additionalContext as string
}
/** The close as the PO writes it: the whole file with `status: done`. */
const close = (id: string, o: Tk = {}, who: Who = 'main', env: Record<string, string> = {}) => {
  if (!fs.existsSync(tpath(id))) ticket(id, { ...o, status: 'open' })
  return guard('Write', { file_path: tpath(id), content: text(id, { ...o, status: 'done', closed: o.closed ?? '2026-11-12' }) }, who, env)
}
const E2_TAIL = 'and `evidence` has no `- replay: <case from problem> · before k/n · after k/n` (n≥3, live, no stub) or ' +
  '`- effect not shown: <reason> · user 「<reply>」` line. Next: copy the worker\'s replay line into `evidence`, else dispatch ' +
  'the replay, else put the result to the user and write the not-shown line with their reply; then close again.'

function cli(args: string[], env: Record<string, string> = {}): { out: string; code: number } {
  const r = spawnSync('python3', [CLI, ...args], { cwd: root, encoding: 'utf-8',
    env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, PRDT_META_BACKUP: '0', ...env },
    timeout: subprocessTimeout(args[0] === 'doctor' ? 'doctor' : 'cli') })
  return { out: (r.stdout ?? '') + (r.stderr ?? ''), code: r.status ?? -1 }
}
function prior(file: string, input: Record<string, unknown>, session = 'sess-1'): string {
  const r = spawnSync('bash', [priorHook], { cwd: root, encoding: 'utf-8',
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: session, cwd: root, agent_type: 'prdt-po',
      tool_name: 'Edit', tool_input: { file_path: file, ...input }, tool_response: {} }),
    env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1' }, timeout: subprocessTimeout('hook') * 2 })
  expect(r.status).toBe(0)
  return r.stdout ?? ''
}
const closeEdit = { old_string: 'status: open', new_string: 'status: done' }
function fake(name: string, script: string): Record<string, string> {
  const d = path.join(fakeBin, name)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'git'), `#!/bin/sh\n${script}\n`)
  fs.chmodSync(path.join(d, 'git'), 0o755)
  return { PATH: `${d}:${process.env.PATH}` }
}

// ── the close refusal ────────────────────────────────────────────────────────

describe.skipIf(!PY)('T-1440 close refusal — prdt-worktree-guard.sh', () => {
  test('E2: an in-scope close with no line is denied with the draft wording, naming class and commit', () => {
    expect(denyOf(close('T-20'))).toBe(`[prdt effect check] close of T-20 refused: it edits discipline (${hash['T-20']}) ${E2_TAIL}`)
    expect(denyOf(close('T-29'))).toContain(`it edits agent stub (${hash['T-29']})`)
    expect(denyOf(close('T-27'))).toContain(`it edits hook text (${hash['T-27']})`)
    // both ids in the trailing `(…)` group are each its own work; a new hook file printing `[prdt …]` is hook text (T-1670)
    expect(denyOf(close('T-21'))).toContain(`it edits hook text (prdt-x.sh: [prdt x] y) (${hash['T-21']})`)
    expect(denyOf(close('T-22'))).toContain(`it edits hook text (prdt-x.sh: [prdt x] y) (${hash['T-21']})`)
  }, T)

  test('T-1525: comment or docstring lines naming `[prdt ` are not scope; an added printed string is', () => {
    expect(close('T-1570')).toBe('')
    expect(denyOf(close('T-1571'))).toContain(`it edits hook text (${hash['T-1571']})`)
    // T-1585: prdt_cmd/*.py parts are judged with the body
    expect(denyOf(close('T-1590'))).toContain(`it edits hook text (${hash['T-1590']})`)
    expect(close('T-1591')).toBe('')
    for (const id of ['T-1592', 'T-1593', 'T-1594']) expect(close(id), id).toBe('')
  }, T)

  test('E4 · E5 · E6 are denied with their draft text and next act', () => {
    expect(denyOf(close('T-20', { evidence: `- replay: ${PROBLEM} · before 2/2 · after 0/2` })))
      .toBe(`[prdt effect check] close of T-20 refused: replay \`${PROBLEM}\` has n < 3 per arm. Next: re-run to n ≥ 3, or write the not-shown line with the user's reply; then close again.`)
    expect(denyOf(close('T-20', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 3/3` })))
      .toBe(`[prdt effect check] close of T-20 refused: replay \`${PROBLEM}\` shows no effect (before 3, after 3) and has no \`· user 「<reply>」\`. Next: put the result to the user and append their reply; then close again.`)
    expect(denyOf(close('T-20', { evidence: `- replay: ${PROBLEM} · before 0/3 · after 0/3` }))).toContain('shows no effect (before 0, after 0)')
    expect(denyOf(close('T-20', { evidence: '- effect not shown: no replay harness for this hook' })))
      .toBe('[prdt effect check] close of T-20 refused: `effect not shown` has no `· user 「<reply>」`. Next: ask the user and append their reply; then close again.')
  }, T)

  test('a valid line closes: replay with an effect · no effect with the user reply · not shown with the user reply', () => {
    expect(close('T-20', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` })).toBe('')
    expect(close('T-20', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 3/3 · user 「그래도 넣자」` })).toBe('')
    expect(close('T-20', { evidence: '- effect not shown: no harness · user *"ok, adopt"*' })).toBe('')
    expect(close('T-20', { evidence: '- effect not shown: no harness · user “ok”' })).toBe('')
    // `근거` is the evidence alias
    const t = text('T-20', { status: 'done', evidence: `- replay: ${PROBLEM} · before 4/4 · after 0/4` }).replace('## evidence', '## 근거')
    expect(guard('Write', { file_path: tpath('T-20'), content: t })).toBe('')
  }, T)

  test('E3 alone (case not copied from problem) never refuses', () => {
    expect(close('T-20', { evidence: '- replay: 다른 사례 · before 3/3 · after 0/3' })).toBe('')
  }, T)

  test('Edit and MultiEdit are judged on the file AFTER the write: line + done in one Edit closes', () => {
    ticket('T-20', { status: 'open', created: '2026-11-12' })   // a status-only Edit writes no `closed:` → judged by `created`
    expect(denyOf(guard('Edit', { file_path: tpath('T-20'), ...closeEdit }))).toContain('close of T-20 refused: it edits discipline')
    const both = { file_path: tpath('T-20'), old_string: 'status: open\n', new_string: 'status: done\n' }
    const withLine = { old_string: '## evidence\n', new_string: `## evidence\n\n- replay: ${PROBLEM} · before 3/3 · after 0/3\n` }
    expect(guard('MultiEdit', { file_path: tpath('T-20'), edits: [both, withLine] })).toBe('')
    expect(denyOf(guard('MultiEdit', { file_path: tpath('T-20'), edits: [both] }))).toContain('close of T-20 refused')
    // one Edit whose replacement spans the status line and the evidence line
    fs.writeFileSync(tpath('T-20'), text('T-20', { created: '2026-11-12' }))
    const body = fs.readFileSync(tpath('T-20'), 'utf8')
    const from = body.slice(body.indexOf('status: open'), body.indexOf('## evidence') + '## evidence\n'.length)
    const to = from.replace('status: open', 'status: done').replace('## evidence\n', `## evidence\n\n- replay: ${PROBLEM} · before 3/3 · after 1/3\n`)
    expect(guard('Edit', { file_path: tpath('T-20'), old_string: from, new_string: to })).toBe('')
  }, T)

  test('not a close → not judged: already done, still open, an edit that cannot apply', () => {
    ticket('T-20', { status: 'done', closed: '2026-11-12' })
    expect(guard('Edit', { file_path: tpath('T-20'), old_string: '끝', new_string: '끝. status: done 그대로' })).toBe('')
    ticket('T-20', { status: 'open' })
    expect(guard('Edit', { file_path: tpath('T-20'), old_string: '- a', new_string: '- a (status: done 은 나중에)' })).toBe('')
    expect(guard('Edit', { file_path: tpath('T-20'), old_string: 'no such text', new_string: 'status: done' })).toBe('')
  }, T)

  test('out of scope is never touched: src only · refactor only · id mid-subject · moved tag · no commit', () => {
    for (const id of ['T-28', 'T-23', 'T-24', 'T-26', 'T-99']) expect(close(id), id).toBe('')
    // T-25 is the trailing-group id of the commit that mentions T-24 mid-subject
    expect(denyOf(close('T-25'))).toContain(`it edits discipline (${hash['T-25']})`)
  }, T)

  test('a ticket created before the frame landing date (2026-09-24) is skipped', () => {
    fs.rmSync(tpath('T-21'), { force: true })
    expect(close('T-21', { created: '2026-09-23' })).toBe('')
    expect(denyOf(close('T-21', { created: '2026-09-24' }))).toContain('close of T-21 refused')
  }, T)

  test('a worker gets the blocked tail instead of the PO act', () => {
    expect(denyOf(close('T-20', {}, 'prdt-developer')))
      .toBe(`[prdt effect check] close of T-20 refused: it edits discipline (${hash['T-20']}) and \`evidence\` has no \`- replay: <case from problem> · before k/n · after k/n\` (n≥3, live, no stub) or \`- effect not shown: <reason> · user 「<reply>」\` line. Next: return \`blocked\` naming this close.`)
  }, T)

  test('overrides: a meta COMMIT naming the ticket refuses; an uncommitted override change never does', () => {
    expect(denyOf(close('T-30'))).toContain(`it edits override (${hash['T-30']})`)
    put('.prdt/overrides/po.md', '# PO overrides\n- a line\n- uncommitted\n', root)
    try {
      // another ticket's uncommitted override edit, this ticket merely mentions overrides → closes
      expect(close('T-31', { problem: 'PO 오버라이드 한 줄이 안 먹힌다', evidence: 'override 문구 확인' })).toBe('')
      expect(close('T-32', { problem: '관계없는 티켓' })).toBe('')
      // committed in-scope work still refuses while the uncommitted change is there
      expect(denyOf(close('T-30'))).toContain('it edits override')
    } finally {
      put('.prdt/overrides/po.md', '# PO overrides\n- a line\n', root)
    }
  }, T)

  test('row 2 → E1: the uncommitted override change is a notice at the close, whoever made it', () => {
    const f = ticket('T-33', { status: 'done', closed: '2026-11-12', problem: '오버라이드를 다룬다' })
    put('.prdt/overrides/po.md', '# PO overrides\n- a line\n- uncommitted\n', root)
    try {
      expect(JSON.parse(prior(f, closeEdit, 'sess-ov')).hookSpecificOutput.additionalContext).toBe(
        '[prdt effect check] T-33 closed while the meta repo has uncommitted override changes and no commit names T-33: ' +
        'if they are its work, reopen, commit with (T-33), close again.')
    } finally {
      put('.prdt/overrides/po.md', '# PO overrides\n- a line\n', root)
    }
  }, T)

  test('fail direction: git error · git timeout · unreadable ticket · broken CLI → no refusal, a not-checked line', () => {
    const err = contextOf(close('T-20', {}, 'main', fake('err', 'exit 1')))
    expect(err).toMatch(/^\[prdt effect check\] close of T-20 not checked \(code repo: git exit 1; meta repo: [^)]+\); it goes through\./)
    const slow = contextOf(close('T-20', {}, 'main', fake('slow', 'exec sleep 30')))
    expect(slow).toContain('close of T-20 not checked (code repo: git timed out after 5 s')
    fs.writeFileSync(path.join(fakeBin, 'nojson'), '#!/bin/sh\necho oops\n'); fs.chmodSync(path.join(fakeBin, 'nojson'), 0o755)
    expect(contextOf(close('T-20', {}, 'main', { PRDT_BIN: path.join(fakeBin, 'nojson') })))
      .toBe('[prdt effect check] close of T-20 not checked (the check did not run); it goes through. Check it after: `prdt tickets fmt T-20 --check`.')
    // no CLI at all → silent (like the T-1497 gates)
    expect(close('T-20', {}, 'main', { PRDT_BIN: path.join(fakeBin, 'absent') })).toBe('')
    if (process.getuid && process.getuid() !== 0) {
      ticket('T-60', { status: 'open' })
      fs.chmodSync(tpath('T-60'), 0o000)
      try {
        expect(contextOf(guard('Write', { file_path: tpath('T-60'), content: text('T-60', { status: 'done' }) })))
          .toContain('close of T-60 not checked (the ticket file is unreadable)')
      } finally { fs.chmodSync(tpath('T-60'), 0o644) }
    }
  }, T)

  test('the gate runs in the non-Bash branch: its helpers are defined above `if tool != "Bash":`', () => {
    // A helper defined below that line is never reached — the branch exits first and the NameError fails open
    // silently; the deny tests above would then see ''. Pin the placement too.
    const src = fs.readFileSync(GUARD, 'utf8')
    const branch = src.indexOf('\nif tool != "Bash":')
    for (const def of ['def effect_close_gate(', 'def _fm_status(', 'def effect_not_checked(', 'def prdt_cli_bin(', 'def _apply_edits('])
      expect(src.indexOf(def), def).toBeGreaterThan(0), expect(src.indexOf(def), def).toBeLessThan(branch)
    expect(src.slice(branch)).toMatch(/if tool in \("Write", "Edit", "MultiEdit"\):\n\s+build_entry_gate\(target\)[^\n]*\n\s+effect_close_gate\(target\)/)
    expect(denyOf(guard('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'done', closed: '2026-11-12' }) }))).toContain('[prdt effect check] close of T-20 refused:')
  }, T)

  test('fork-0 pre-filter: a main-session write reaches python when its TARGET is a ticket file, whatever the text', () => {
    const marker = path.join(sb, 'py-ran')
    const d = path.join(fakeBin, 'py')
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'python3'), `#!/bin/sh\ntouch '${marker}'\nexit 0\n`)
    fs.chmodSync(path.join(d, 'python3'), 0o755)
    const env = { PATH: `${d}:${process.env.PATH}` }
    const ran = (tool: string, input: Record<string, unknown>) => {
      fs.rmSync(marker, { force: true })
      guard(tool, input, 'main', env)
      return fs.existsSync(marker)
    }
    // not a ticket file → no python, even with `status: done` and `/tickets/` in the text
    expect(ran('Write', { file_path: path.join(root, 'docs', 'note.md'), content: 'status: done' })).toBe(false)
    expect(ran('Write', { file_path: path.join(root, 'docs', 'note.md'), content: 'docs/tickets/v1.0/T-20.md status: done' })).toBe(false)
    expect(ran('Write', { file_path: path.join(root, 'src', 'a.ts'), content: 'x' })).toBe(false)
    // a ticket file → python, spelled however
    expect(ran('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'open' }) })).toBe(true)
    expect(ran('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'done' }) })).toBe(true)
    expect(ran('Edit', { file_path: tpath('T-20'), old_string: 'open\nassignee', new_string: 'done\nassignee' })).toBe(true)
  }, T)

  test('row 1: a close is judged however `status: done` is spelled', () => {
    const spell = (v: string) => text('T-20', { status: 'done', closed: '2026-11-12' }).replace('status: done', v)
    for (const v of ['status: "done"', "status: 'done'", 'status:done', 'status:  done', 'status:\tdone'])
      expect(denyOf(guard('Write', { file_path: tpath('T-20'), content: spell(v) })), v).toContain('close of T-20 refused')
    // the word change alone, no `status:` key in the payload
    ticket('T-20', { status: 'open', created: '2026-11-12' })
    expect(denyOf(guard('Edit', { file_path: tpath('T-20'), old_string: 'open\nassignee', new_string: 'done\nassignee' })))
      .toContain('close of T-20 refused')
    expect(denyOf(guard('MultiEdit', { file_path: tpath('T-20'), edits: [{ old_string: 'open\nassignee', new_string: '"done"\nassignee' }] })))
      .toContain('close of T-20 refused')
    // the same spellings with a valid line close; an already-`done` quoted ticket is not a close
    const line = `- replay: ${PROBLEM} · before 3/3 · after 0/3`
    expect(guard('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'done', closed: '2026-11-12', evidence: line }).replace('status: done', 'status: "done"') })).toBe('')
    fs.writeFileSync(tpath('T-20'), spell('status: "done"'))
    expect(guard('Edit', { file_path: tpath('T-20'), old_string: '끝', new_string: '끝.' })).toBe('')
    // not a close: `open` spelled oddly, `done` only in the body
    ticket('T-20', { status: 'open' })
    expect(guard('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'open' }).replace('status: open', 'status:"open"') })).toBe('')
  }, T)

  test('the gate sees the moment: a close written on/after the landing date is judged whatever `closed:` says or lacks', () => {
    const TODAY = { PRDT_EFFECT_TODAY: '2026-11-12' }
    const statusOnly = { file_path: tpath('T-20'), ...closeEdit }
    ticket('T-20', { status: 'open', created: '2026-11-06' })   // no `closed:` key, created before the landing date
    expect(denyOf(guard('Edit', statusOnly, 'main', TODAY))).toContain('close of T-20 refused: it edits discipline')
    // the injected clock decides: the day before the landing date the stored-date rule applies (skipped)
    expect(guard('Edit', statusOnly, 'main', { PRDT_EFFECT_TODAY: '2026-11-10' })).toBe('')
    // a valid line closes
    const withLine = { old_string: '## evidence\n', new_string: `## evidence\n\n- replay: ${PROBLEM} · before 3/3 · after 0/3\n` }
    expect(guard('MultiEdit', { file_path: tpath('T-20'), edits: [{ old_string: 'status: open', new_string: 'status: done' }, withLine] }, 'main', TODAY)).toBe('')
    // an earlier `closed:` date written on the landing date: the write is the close
    expect(denyOf(guard('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'done', created: '2026-11-06', closed: '2026-11-01' }) }, 'main', TODAY)))
      .toContain('close of T-20 refused')
    expect(guard('Write', { file_path: tpath('T-20'), content: text('T-20', { status: 'done', created: '2026-11-06', closed: '2026-11-01' }) }, 'main', { PRDT_EFFECT_TODAY: '2026-11-10' })).toBe('')
    // the frame cutoff still skips
    ticket('T-20', { status: 'open', created: '2026-09-23' })
    expect(guard('Edit', { file_path: tpath('T-20'), ...closeEdit }, 'main', TODAY)).toBe('')
  }, T)

  test('row 4: k > n in a replay line refuses (same class as n < 3)', () => {
    const d = denyOf(close('T-20', { evidence: `- replay: ${PROBLEM} · before 9/3 · after 0/3` }))
    expect(d).toContain(`replay \`${PROBLEM}\` has k > n (before 9/3 · after 0/3)`)
    expect(d).toMatch(/Next: re-run to n ≥ 3/)
    expect(denyOf(close('T-20', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 4/3` }))).toContain('has k > n')
    expect(cli(['tickets', 'fmt', 'T-20', '--check']).out).not.toContain('k > n')   // T-20 on disk is still `open`
    fs.writeFileSync(tpath('T-20'), text('T-20', { status: 'done', closed: '2026-11-12', evidence: `- replay: ${PROBLEM} · before 9/3 · after 0/3` }))
    expect(cli(['tickets', 'fmt', 'T-20', '--check']).out).toContain('has k > n (before 9/3 · after 0/3)')
  }, T)

  test('row 5: nested hook scripts and hook .py count; `(T-001a)` is not T-001', () => {
    commit('T-70', 'fix: nested hook (T-70)', { 'packages/core/scripts/hooks/lib/helper.sh': 'echo "[prdt h] y"\n' })
    commit('T-71', 'fix: hook python (T-71)', { 'packages/core/scripts/hooks/prdt-z.py': 'x = 1\n' })
    commit('T-72', 'fix: deep hook data (T-72)', { 'packages/core/scripts/hooks/lib/deep/data.json': '{}\n' })
    commit('T-001a', 'feat: lettered id (T-001a)', { 'packages/core/discipline/contracts/b.md': '# b\n' })
    expect(denyOf(close('T-70'))).toContain(`it edits hook text (helper.sh: [prdt h] y) (${hash['T-70']})`)
    expect(denyOf(close('T-71'))).toContain(`it edits hook (${hash['T-71']})`)
    expect(denyOf(close('T-72'))).toContain(`it edits hook (${hash['T-72']})`)
    expect(close('T-001')).toBe('')
    expect(close('T-00')).toBe('')
  }, T)

  test('non-ticket writes: stdout byte-identical to dev\'s guard (and empty)', () => {
    let devSrc = ''
    try { devSrc = execFileSync('git', ['-C', CORE, 'show', 'dev:packages/core/scripts/hooks/prdt-worktree-guard.sh'], { encoding: 'utf-8' }) } catch { /* no dev ref here */ }
    const devGuard = path.join(sb, 'dev-guard.sh')
    if (devSrc) fs.writeFileSync(devGuard, devSrc)
    const run = (script: string, tool: string, input: Record<string, unknown>, who: Who) => {
      const ev: Record<string, unknown> = { session_id: 's', cwd: root, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input,
        agent_type: who === 'main' ? 'prdt-po' : who, ...(who === 'main' ? {} : { agent_id: 'agent-x' }) }
      const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, PRDT_BIN: CLI }
      delete e.PRDT_HOME
      return spawnSync('bash', [script], { cwd: root, input: JSON.stringify(ev), encoding: 'utf8', env: e, timeout: subprocessTimeout('cli') * 2 }).stdout
    }
    const payloads: Array<[string, Record<string, unknown>]> = [
      ['Write', { file_path: path.join(root, 'docs', 'note.md'), content: 'status: done' }],
      ['Write', { file_path: path.join(root, 'docs', 'note.md'), content: 'docs/tickets/v1.0/T-20.md status: "done"' }],
      ['Write', { file_path: path.join(root, 'docs', 'tickets', 'README.txt'), content: 'status: done' }],
      ['Write', { file_path: path.join(code, 'src', 'a.ts'), content: 'export {}' }],
      ['Edit', { file_path: path.join(code, 'src', 'app.ts'), old_string: 'export {}', new_string: 'export const z = 1' }],
      ['MultiEdit', { file_path: path.join(code, 'src', 'app.ts'), edits: [{ old_string: 'export {}', new_string: 'export {} // x' }] }],
      ['Write', { file_path: path.join(root, 'docs', 'wiki', 'w.md'), content: 'w' }],
      ['Write', { file_path: path.join(sb, 'outside.txt'), content: 'o' }],
      ['Bash', { command: 'ls -la' }],
      ['Bash', { command: 'git status' }],
    ]
    for (const who of ['main', 'prdt-developer'] as Who[])
      for (const [tool, input] of payloads) {
        const mine = run(GUARD, tool, input, who)
        if (devSrc) expect(mine, `${who} ${tool} ${JSON.stringify(input)}`).toBe(run(devGuard, tool, input, who))
        expect(mine, `${who} ${tool}`).not.toContain('effect check')
      }
  }, T * 2)
})

// ── T-1670: a hook edit is hook text only when it moves text the model reads ──────

describe.skipIf(!PY)('T-1670 hook text vs hook behavior', () => {
  const H = (n: string) => `packages/core/scripts/hooks/${n}`
  const BEH = `- behavior: ${PROBLEM} · before 3 of 3 denied · after 0 of 3 denied (d-qa-1)`
  const BEH_TAIL = '`evidence` has no `- behavior: <case from problem> · before <observed> · after <observed> ' +
    '(<QA dispatch id | live measure>)` line (or a replay / not-shown line). Next: copy the QA or live before/after ' +
    'observation into a `- behavior:` line, else dispatch QA to observe both arms on the real hook; then close again.'
  const SIX = 'echo "the marker file is skipped alone today"\n'
  const FIVE = 'echo "the marker file skipped today"\n'
  // shaped like 1fa0078e (T-1613): header comments, a stderr-only `[prdt …]` printf, jq logic — no `exit 2`
  const GATE_BEFORE = [
    '#!/usr/bin/env bash', '# ⑥ one marker file per dispatch; the checkout rule reads them all.', 'MARK_BAD=""',
    'for f in "$PRDT_ROOT"/run/dispatches/*.json; do', '  [ -e "$f" ] || continue',
    '  [ -r "$f" ] || { MARK_BAD=1; continue; }', '  MARK_FILES+=("$f")', 'done',
    "MPROG=\"$(cat <<'JQ'", '.files | map(.value | try fromjson catch "BAD") as $m', 'JQ', ')"', 'printf \'{"ok":true}\'', '']
  const GATE_AFTER = [
    '#!/usr/bin/env bash', '# ⑥ one marker file per dispatch; the checkout rule reads them all.',
    '#   T-1613 — one bad file in run/dispatches/ never switches the checkout rule off: a file that is',
    '#         unreadable or not a JSON object is skipped alone and named on stderr.', 'MARK_BAD=""', 'MARK_SKIP=""',
    'for f in "$PRDT_ROOT"/run/dispatches/*.json; do', '  [ -e "$f" ] || continue',
    '  [ -r "$f" ] || { MARK_SKIP=1; printf \'[prdt dispatch gate] dispatch marker skipped (unreadable): %s\\n\' "$f" >&2; continue; }',
    '  MARK_FILES+=("$f")', 'done',
    "MPROG=\"$(cat <<'JQ'", '.files | map({p: .key, v: (.value | try fromjson catch "BAD")}) as $m',
    '| ($m | map(select(.v | type != "object") | [.p, "not a JSON object"])) as $bad', 'JQ', ')"',
    'printf \'{"ok":true}\'', '']

  // exception fixtures: each AFTER changes only expansions · keys · stderr-only text, so it is behavior
  const X1_BEFORE = ['MARK_BAD=""', "MPROG=\"$(cat <<'JQ'", '.files | map(.value | try fromjson catch "BAD") as $m', '| {n: ($m | length)}', 'JQ', ')"',
    '[ -r "$f" ] || { MARK_BAD=1; continue; }', ''].join('\n')
  const X1_AFTER = ['MARK_BAD=""', 'MARK_SKIP=""', "MPROG=\"$(cat <<'JQ'", '.files | map({p: .key, v: (.value | try fromjson catch "BAD")}) as $m',
    '| {n: ($m | length), "skipped": ($m | map(.p))}', 'JQ', ')"',
    '[ -r "$f" ] || { MARK_SKIP=1; printf \'[prdt gate] marker skipped (unreadable): %s\\n\' "$f" >&2; continue; }', ''].join('\n')
  const X2_BEFORE = 'f() { local in="$1"; }\n'
  const X2_AFTER = ['f() {', '  local in="$1" out="" c hex', '  out="$out${in%%\\\\*}"', '  case "$c" in', "    n) out=\"$out\"$'\\n' ;;",
    "    '\"'|'\\\\'|'/') out=\"$out$c\" ;;", '  esac', "  printf -v b '\\\\%03o' \"$cp\"", '  UNESC="$out$in"', '}', ''].join('\n')
  const X3_BEFORE = "python3 - <<'PY'\nimport os\nprint(os.getcwd())\nPY\n"
  const X3_AFTER = "python3 - <<'PY'\nimport os\nroot_gone = (isinstance(data.get(\"stopped_at\"), str) and data[\"project_root\"] != \"\" and not os.path.isdir(data[\"project_root\"]))\nrow = {\"stopped\": 1}\nprint(os.getcwd())\nPY\n"
  const X4_BEFORE = 'import os\nprint(os.getcwd())\n'
  const X4_AFTER = 'import os\ngone = data.get("stopped_at") and data["project_root"] and f"{a}{b}"\nrow = {"stopped_at": 1}\nprint(os.getcwd())\n'
  const X6_BEFORE = "jq -n '{reason: \"old text\"}'\n"
  const X6_AFTER = "jq -n '{reason: \"bad file\"}'\n"

  beforeAll(() => {
    commit('hb', 'chore: hook bases', {
      [H('prdt-b.sh')]: 'x=1\nif [ "$x" = 1 ]; then echo ok; fi\n',
      [H('prdt-c.sh')]: 'printf \'{"hookSpecificOutput":{"permissionDecisionReason":"old reason"}}\'\n',
      [H('prdt-e.sh')]: 'echo hi\n',
      [H('prdt-f.sh')]: 'echo hi\nexit 2\n',
      [H('prdt-g.sh')]: SIX, [H('prdt-h.sh')]: FIVE,
      [H('prdt-d.py')]: 'def f():\n    """Return the old value for the caller to read twice."""\n    # an old comment about the value here today\n    return 1\n\n\nclass K:\n    """\n    Old long doc line with many words in it.\n    """\n',
      [H('prdt-r.sh')]: 'echo "[prdt z] q"\necho done\n',
      [H('prdt-m1.sh')]: 'echo "[prdt m] moved text"\n', [H('prdt-m2.sh')]: 'echo two\n',
      [H('prdt-dispatch-gate.sh')]: GATE_BEFORE.join('\n'), [H('prdt-gate2.sh')]: GATE_BEFORE.join('\n'),
    })
    commit('T-1701', 'fix: hook logic only (T-1701)', { [H('prdt-b.sh')]: 'x=2\nif [ "$x" = 2 ]; then echo ok; fi\n' })
    commit('T-1702', 'fix: deny reason (T-1702)', { [H('prdt-c.sh')]: 'printf \'{"hookSpecificOutput":{"permissionDecisionReason":"new reason"}}\'\n' })
    commit('T-1703', 'fix: stderr log (T-1703)', { [H('prdt-e.sh')]: 'echo hi\nprintf \'[prdt x] skipped: %s\\n\' "$f" >&2\n' })
    commit('T-1704', 'fix: exit-2 stderr (T-1704)', { [H('prdt-f.sh')]: 'echo hi\nprintf \'[prdt x] skipped: %s\\n\' "$f" >&2\nexit 2\n' })
    commit('T-1705', 'fix: six words (T-1705)', { [H('prdt-g.sh')]: 'echo "the marker file is skipped alone now"\n' })
    commit('T-1706', 'fix: five words (T-1706)', { [H('prdt-h.sh')]: 'echo "the marker file skipped now"\n' })
    commit('T-1707', 'fix: doc and comment (T-1707)', { [H('prdt-d.py')]: 'def f():\n    """Return the new value for the caller to read once."""\n    # a new comment about the value here tomorrow\n    return 1\n\n\nclass K:\n    """\n    New long doc line with many words in it.\n    """\n' })
    commit('T-1708', 'fix: drop a line (T-1708)', { [H('prdt-r.sh')]: 'echo done\n' })
    commit('T-1709', 'fix: move text (T-1709)', { [H('prdt-m1.sh')]: 'x=1\n', [H('prdt-m2.sh')]: 'echo two\necho "[prdt m] moved text"\n' })
    commit('T-1710', 'fix: one bad dispatch marker (T-1710)', { [H('prdt-dispatch-gate.sh')]: GATE_AFTER.join('\n') })
    commit('T-1712', 'fix: one unreadable dispatch marker (T-1712)', { [H('prdt-gate2.sh')]: GATE_AFTER.slice(0, 11).concat(GATE_BEFORE.slice(8)).join('\n') })
    // T-1670 dev3: the three non-sentence exceptions (user "B")
    commit('hx', 'chore: exception hook bases', {
      [H('prdt-x1.sh')]: X1_BEFORE, [H('prdt-x2.sh')]: X2_BEFORE, [H('prdt-x3.sh')]: X3_BEFORE, [H('prdt-x4.py')]: X4_BEFORE,
      [H('prdt-x5.sh')]: 'echo "failed: $1"\n', [H('prdt-x6.sh')]: X6_BEFORE, [H('prdt-x7.sh')]: 'echo "$1"\n',
      [H('prdt-x8.sh')]: 'x="$a"\njq -n --arg k "$x" \'{ok: true}\'\n',
    })
    commit('T-1713', 'fix: marker skip logic (T-1713)', { [H('prdt-x1.sh')]: X1_AFTER })
    commit('T-1714', 'fix: unescape helper (T-1714)', { [H('prdt-x2.sh')]: X2_AFTER })
    commit('T-1715', 'fix: python dict key (T-1715)', { [H('prdt-x3.sh')]: X3_AFTER })
    commit('T-1716', 'fix: python file dict key (T-1716)', { [H('prdt-x4.py')]: X4_AFTER })
    commit('T-1717', 'fix: variable-mixed sentence (T-1717)', { [H('prdt-x5.sh')]: 'echo "gave up: $1"\n' })
    commit('T-1718', 'fix: jq sentence (T-1718)', { [H('prdt-x6.sh')]: X6_AFTER })
    commit('T-1719', 'fix: expansion only (T-1719)', { [H('prdt-x7.sh')]: 'echo "${2}"\n' })
    commit('T-1720', 'fix: jq arg value sentence (T-1720)', { [H('prdt-x8.sh')]: 'x="$a"\njq -n --arg k \'now a sentence\' \'{ok: true}\'\n' })
    commit('hq', 'chore: qa hook bases', Object.fromEntries(QA_CASES.map(([id, , before]) => [H(`prdt-qa-${id}.sh`), before])))
    for (const [id, , , after] of QA_CASES)
      commit(`T-17${id.charCodeAt(0) - 87}${id[1]}`, `fix: qa ${id} (T-17${id.charCodeAt(0) - 87}${id[1]})`, { [H(`prdt-qa-${id}.sh`)]: after })
  }, T)

  test('a logic-only hook commit: [hook], a behavior line closes it, no line → the behavior refusal', () => {
    expect(denyOf(close('T-1701'))).toBe(`[prdt effect check] close of T-1701 refused: it edits hook (${hash['T-1701']}), behavior only, and ${BEH_TAIL}`)
    expect(close('T-1701', { evidence: BEH })).toBe('')
    // a replay or not-shown line still closes it
    expect(close('T-1701', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` })).toBe('')
    expect(close('T-1701', { evidence: '- effect not shown: no harness · user 「ok」' })).toBe('')
    // the worker gets the blocked tail
    expect(denyOf(close('T-1701', {}, 'prdt-developer'))).toMatch(/behavior only, and .* line \(or a replay \/ not-shown line\)\. Next: return `blocked` naming this close\.$/)
  }, T)

  test('a changed permissionDecisionReason literal is hook text: a behavior line does not close it, a replay does', () => {
    const d = denyOf(close('T-1702', { evidence: BEH }))
    const unit = '{"hookSpecificOutput":{"permissionDecisionReason":"new reas…'
    expect(d).toBe(`[prdt effect check] close of T-1702 refused: it edits hook text (prdt-c.sh: ${unit}) (${hash['T-1702']}) ` +
      E2_TAIL.replace(' line. Next:', ' line (a `behavior` line covers a behavior-only hook edit, not this). Next:'))
    expect([...unit].length).toBe(60)
    expect(denyOf(close('T-1702'))).toBe(`[prdt effect check] close of T-1702 refused: it edits hook text (prdt-c.sh: ${unit}) (${hash['T-1702']}) ${E2_TAIL}`)
    expect(close('T-1702', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` })).toBe('')
  }, T)

  test('`[prdt …]` printed to stderr: behavior without `exit 2`, hook text with it', () => {
    expect(denyOf(close('T-1703'))).toContain(`it edits hook (${hash['T-1703']}), behavior only`)
    expect(denyOf(close('T-1704'))).toContain('it edits hook text (prdt-f.sh: [prdt x] skipped: %s\\n)')
  }, T)

  test('a quoted literal of any length is text: six words and five words alike (QA d-v117-t1670-qa1)', () => {
    expect(denyOf(close('T-1705'))).toContain('it edits hook text (prdt-g.sh: the marker file is skipped alone now)')
    expect(denyOf(close('T-1706', { evidence: BEH }))).toContain('it edits hook text (prdt-h.sh: the marker file skipped now)')
  }, T)

  test('comment and docstring edits are behavior; a removed model-text line is text', () => {
    expect(close('T-1707', { evidence: BEH })).toBe('')
    expect(denyOf(close('T-1708', { evidence: BEH }))).toContain('it edits hook text (prdt-r.sh: [prdt z] q)')
  }, T)

  test('text moved between two hook files of one commit moves nothing: behavior', () => {
    expect(close('T-1709', { evidence: BEH })).toBe('')
    expect(denyOf(close('T-1709'))).toContain('behavior only')
  }, T)

  test('a behavior line whose case is not in problem: E3, which never refuses', () => {
    expect(close('T-1701', { evidence: '- behavior: 다른 사례 · before 3 denied · after 0 denied (live measure)' })).toBe('')
    ticket('T-1701', { status: 'done', closed: '2026-11-12', evidence: '- behavior: 다른 사례 · before 3 denied · after 0 denied (live measure)' })
    expect(cli(['tickets', 'fmt', 'T-1701', '--check']).out).toContain('T-1701: effect check — replay case `다른 사례` is not a string from problem')
    ticket('T-1701', { status: 'done', closed: '2026-11-12', evidence: BEH })
    expect(cli(['tickets', 'fmt', 'T-1701', '--check']).out).toBe('T-1701: ok\n')
  }, T)

  test('a commit shaped like 1fa0078e: a jq program that gains a sentence literal is text; the same commit minus it is behavior', () => {
    // a jq program is read as its string literals: the new "not a JSON object" sentence counts (the rule leans to text)
    expect(denyOf(close('T-1710', { evidence: BEH }))).toMatch(/it edits hook text \(prdt-dispatch-gate\.sh: [^)]+\)/)
    // comments, an empty assignment, a stderr-only `[prdt …]` printf (no `exit 2`) and shell logic: behavior
    expect(denyOf(close('T-1712'))).toContain(`it edits hook (${hash['T-1712']}), behavior only`)
    expect(close('T-1712', { evidence: BEH })).toBe('')
  }, T)

  // user "B" (T-1670 dev3): exactly three non-sentence exceptions — expansion-only literals · dictionary / JSON keys · stderr-only text
  test.each([
    ['T-1713', 'jq program logic · an object key · a stderr-only printf (shaped like T-1613)'],
    ['T-1714', 'expansion-only literals · escape / format literals with no word (shaped like T-1353)'],
    ['T-1715', 'python heredoc: `.get("k")` · `d["k"]` · a dict key (shaped like T-1659)'],
    ['T-1716', 'python file: dict key · subscript · f"{a}{b}"'],
    ['T-1719', 'an expansion-only literal changes'],
  ])('%s: %s → behavior, a behavior line closes it', (tid) => {
    expect(denyOf(close(tid))).toContain(`it edits hook (${hash[tid]}), behavior only`)
    expect(close(tid, { evidence: BEH })).toBe('')
  }, T)

  test('a sentence stays text: variable-mixed · a jq object value · a jq --arg value', () => {
    expect(denyOf(close('T-1717', { evidence: BEH }))).toContain('it edits hook text (prdt-x5.sh: gave up: $1)')
    expect(denyOf(close('T-1718', { evidence: BEH }))).toContain('it edits hook text (prdt-x6.sh: bad file)')
    expect(denyOf(close('T-1720', { evidence: BEH }))).toContain('it edits hook text (prdt-x8.sh: now a sentence)')
  }, T)

  // QA d-v117-t1670-qa1's shapes that read as behavior on 071cd207 — each must read as hook text
  const QA_CASES: [string, string, string, string][] = [
    ['a2', 'a short deny reason', 'jq -n \'{hookSpecificOutput:{permissionDecision:"deny",permissionDecisionReason:"path blocked"}}\'\n',
      'jq -n \'{hookSpecificOutput:{permissionDecision:"deny",permissionDecisionReason:"path refused"}}\'\n'],
    ['a3', 'a short additionalContext', 'printf \'{"additionalContext":"%s"}\' "check first"\n', 'printf \'{"additionalContext":"%s"}\' "check twice"\n'],
    ['b1', 'a REASON= variable passed on', 'REASON="blocked by gate"\njq -n --arg r "$REASON" \'{permissionDecisionReason:$r}\'\n',
      'REASON="refused by gate"\njq -n --arg r "$REASON" \'{permissionDecisionReason:$r}\'\n'],
    ['b2', 'a MSG= variable printed', 'MSG="skip"\necho "$MSG"\n', 'MSG="stop"\necho "$MSG"\n'],
    ['c2', 'a message built across lines', 'MSG="first part,\n then the second"\necho "$MSG"\n',
      'MSG="first part,\n then the third"\necho "$MSG"\n'],
    ['d1', 'a heredoc into additionalContext', 'CTX="$(cat <<EOF\nread the ticket\nEOF\n)"\njq -n --arg c "$CTX" \'{additionalContext:$c}\'\n',
      'CTX="$(cat <<EOF\nread the PRD\nEOF\n)"\njq -n --arg c "$CTX" \'{additionalContext:$c}\'\n'],
    ['d2', 'a heredoc to stdout', "cat <<'EOF'\n[x] old rule\nEOF\n", "cat <<'EOF'\n[x] new rule\nEOF\n"],
    ['e1', 'a short printf to SessionStart stdout', "printf 'mode: fast\\n'\n", "printf 'mode: slow\\n'\n"],
    ['f1', 'a Korean string', 'echo "티켓을 먼저 읽기"\n', 'echo "PRD를 먼저 읽기"\n'],
    ['g1', 'stderr with `exit "$rc"`', 'echo "gate refused" >&2\nexit "$rc"\n', 'echo "gate denied" >&2\nexit "$rc"\n'],
    ['g2', 'stderr with `exit $rc`', 'rc=2\necho "bad input" >&2\nexit $rc\n', 'rc=2\necho "wrong input" >&2\nexit $rc\n'],
  ]
  test.each(QA_CASES)('QA %s (%s) is hook text', (id, _what, _before, after) => {
    const tid = `T-17${id.charCodeAt(0) - 87}${id[1]}`   // a2 → T-17102 … g2 → T-17162
    expect(denyOf(close(tid, { evidence: BEH }))).toContain(`it edits hook text (prdt-qa-${id}.sh: `)
    void after
  }, T)

  // QA d-v117-t1670-qa2: shapes that must read as hook text, and the non-sentence literals that stay behavior —
  // the detector's own function (`_hook_text_units`), one python call for the table
  const unitsOf = (cases: [string, string][]): string[][] =>
    JSON.parse(execFileSync('python3', ['-c', 'import sys,json\nfrom importlib.machinery import SourceFileLoader\n' +
      `m=SourceFileLoader("c",${JSON.stringify(CLI_PY)}).load_module()\n` +
      'print(json.dumps([m._hook_text_units(s,p) for s,p in json.load(sys.stdin)]))'],
    { input: JSON.stringify(cases), encoding: 'utf-8', timeout: T }))
  const TEXT_SHAPES: [string, string, string][] = [
    ['jq array literal', 'jq -n \'["read this first"]|join(" ")\'\n', 'a.sh'],
    ['printf data piped into jq', "printf 'check the file' | jq -Rs .\n", 'a.sh'],
    ['jq here-string data', "jq -R . <<< 'check the file'\n", 'a.sh'],
    ['"$(echo words)"', 'msg="$(echo check files)"\n', 'a.sh'],
    ['ctx=$(echo words)', 'ctx=$(echo check files)\n', 'a.sh'],
    ['backtick echo', 'x=`echo check files`\n', 'a.sh'],
    ["$'\\x..' escape sentence", "printf %s $'\\x72\\x65\\x61\\x64 first'\n", 'a.sh'],
    ['printf -v with words', 'printf -v out read first\n', 'a.sh'],
    ['2>&1 on the call', 'warn() { echo "read this" >&2; }\nwarn 2>&1\n', 'a.sh'],
    ['exec 2>&1', 'exec 2>&1\necho "read this" >&2\n', 'a.sh'],
    ['set -e then a command after the >&2 line', 'set -e\necho "read this" >&2\nfalse\n', 'a.sh'],
    ['sys.stderr = sys.stdout', "import sys\nsys.stderr=sys.stdout\nprint('read this', file=sys.stderr)\n", 'a.py'],
    ['python key that is a sentence', "d={'read this first':1}\n", 'a.py'],
    ['jq key that is a sentence', 'jq -n \'{"read this first": 1}\'\n', 'a.sh'],
  ]
  test.each(TEXT_SHAPES)('qa2: %s is hook text', (_n, src, file) => {
    expect(unitsOf([[src, file]])[0].length).toBeGreaterThan(0)
  }, T)
  test('qa2: non-sentence literals stay behavior (keys · has("k") · stderr only · >/dev/null 2>&1 · .["k"])', () => {
    const cases: [string, string][] = [
      ["jq -n '.[\"k\"] | .a[\"b\"]'\n", 'a.sh'], ['jq -n \'has("k")\'\n', 'a.sh'], ['jq -n \'{"k": $x}\'\n', 'a.sh'],
      ["d={'path':1}\nd['x']\n", 'a.py'], ['echo "msg here" >&2\n', 'a.sh'], ['echo "msg here" >&2\nfoo >/dev/null 2>&1\n', 'a.sh'],
    ]
    expect(unitsOf(cases)).toEqual(cases.map(() => []))
  }, T)

  test('uncommitted work: HEAD vs the work tree by the same rule (E1 notice)', () => {
    const f = ticket('T-1711', { status: 'done', closed: '2026-11-12' })
    put(H('prdt-b.sh'), 'x=3\nif [ "$x" = 3 ]; then echo ok; fi\n')
    try {
      expect(JSON.parse(prior(f, closeEdit, 'sess-u1')).hookSpecificOutput.additionalContext).toContain('uncommitted hook changes')
      put(H('prdt-b.sh'), 'x=3\necho "[prdt b] new line"\n')
      expect(JSON.parse(prior(f, closeEdit, 'sess-u2')).hookSpecificOutput.additionalContext).toContain('uncommitted hook text changes')
    } finally {
      git(['checkout', '--', H('prdt-b.sh')])
    }
  }, T)

  afterAll(() => {
    for (let n = 1701; n <= 1720; n++) fs.rmSync(tpath(`T-${n}`), { force: true })
  })
})

// ── fmt --check and doctor: one reader ─────────────────────────────────────────

describe.skipIf(!PY)('T-1440 tickets fmt --check · doctor', () => {
  test('the same finding lines; skipped before the landing date, when open, out of scope', () => {
    ticket('T-20', { status: 'done', closed: '2026-11-12' })
    ticket('T-21', { status: 'done', closed: '2026-11-13', evidence: `- replay: 다른 사례 · before 3/3 · after 0/3` })
    ticket('T-22', { status: 'done', closed: '2026-11-10' })           // closed before the landing date
    ticket('T-25', { status: 'open', problem: `${PROBLEM}\n\n### 단계\n\n- a` })  // `### 단계` keeps the K3-c advisory quiet
    ticket('T-28', { status: 'done', closed: '2026-11-12' })           // out of scope
    ticket('T-29', { status: 'done', created: '2026-11-12' })          // no `closed:` → created on/after landing → checked
    ticket('T-27', { status: 'done', created: '2026-11-06' })          // no `closed:`, created before landing → skipped
    ticket('T-30', { status: 'done', closed: 'soon' })                 // malformed `closed:` → checked (T-715)
    for (const id of ['T-23', 'T-24', 'T-26', 'T-31', 'T-32', 'T-60', 'T-99']) fs.rmSync(tpath(id), { force: true })

    const e2 = (id: string, cls: string) => `effect check — it edits ${cls} (${hash[id]}) and \`evidence\` has no \`- replay: <case from problem> · before k/n · after k/n\` (n≥3, live, no stub) or \`- effect not shown: <reason> · user 「<reply>」\` line`
    const f20 = cli(['tickets', 'fmt', 'T-20', '--check'])
    expect(f20.code).toBe(1)
    expect(f20.out).toContain(`T-20: ${e2('T-20', 'discipline')}`)
    const f21 = cli(['tickets', 'fmt', 'T-21', '--check'])
    expect(f21.out).toContain('T-21: effect check — replay case `다른 사례` is not a string from problem')
    for (const id of ['T-22', 'T-25', 'T-28', 'T-27']) expect(cli(['tickets', 'fmt', id, '--check']).out, id).toBe(`${id}: ok\n`)
    expect(cli(['tickets', 'fmt', 'T-29', '--check']).out).toContain(`T-29: ${e2('T-29', 'agent stub')}`)
    expect(cli(['tickets', 'fmt', 'T-30', '--check']).out).toContain(`T-30: ${e2('T-30', 'override')}`)

    const doc = cli(['doctor']).out
    const lines = doc.split('\n').filter((l) => l.includes('effect check: '))
    const shown = lines.map((l) => l.slice(l.indexOf('effect check: ')))
    expect(shown).toEqual([
      `effect check: T-20 (docs/tickets/v1.0/T-20.md): ${e2('T-20', 'discipline')}`,
      'effect check: T-21 (docs/tickets/v1.0/T-21.md): effect check — replay case `다른 사례` is not a string from problem',
      `effect check: T-29 (docs/tickets/v1.0/T-29.md): ${e2('T-29', 'agent stub')}`,
      `effect check: T-30 (docs/tickets/v1.0/T-30.md): ${e2('T-30', 'override')}`,
    ])
  }, T)

  test('git unreadable → a `not run` line, never counted as a violation', () => {
    ticket('T-28', { status: 'done', closed: '2026-11-12' })
    const r = cli(['tickets', 'fmt', 'T-28', '--check'], fake('err2', 'exit 1'))
    expect(r.out).toContain('T-28: effect check not run — code repo: git exit 1')
    expect(r.out).toContain('T-28: ok')
    expect(r.code).toBe(0)
  }, T)

  test('row 3: the close gate, fmt --check and doctor judge the same tickets by the one landing date', () => {
    const src = prdtSource(path.join(CORE, 'scripts', 'prdt'))  // T-1585: body + prdt_cmd/ parts
    const D = /^EFFECT_CHECK_LANDING_DATE = "(\d{4}-\d{2}-\d{2})"/m.exec(src)![1]
    const shift = (n: number) => new Date(Date.parse(`${D}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
    // five in-scope ids, each a way to sit on one side of the date
    const cases: Array<[string, Tk, boolean]> = [
      ['T-20', { closed: shift(-1) }, false],                       // closed the day before
      ['T-21', { closed: D }, true],                                // the day of
      ['T-22', { closed: shift(1) }, true],                         // the day after
      ['T-25', { created: shift(-1) }, false],                      // no `closed:`, created before
      ['T-27', { created: D }, true],                               // no `closed:`, created on the date
    ]
    const hit = (o: string, id: string) => o.includes(`effect check — it edits`) && o.includes(id)
    const gate: Record<string, boolean> = {}, fmt: Record<string, boolean> = {}
    for (const [id, o, want] of cases) {
      fs.writeFileSync(tpath(id), text(id, { ...o, status: 'open', created: o.created ?? '2026-10-01' }))
      gate[id] = guard('Write', { file_path: tpath(id), content: text(id, { ...o, status: 'done', created: o.created ?? '2026-10-01' }) }, 'main', { PRDT_EFFECT_TODAY: shift(-1) }).includes('close of ' + id + ' refused')
      fs.writeFileSync(tpath(id), text(id, { ...o, status: 'done', created: o.created ?? '2026-10-01' }))
      fmt[id] = hit(cli(['tickets', 'fmt', id, '--check']).out, id)
      expect(gate[id], `gate ${id}`).toBe(want)
      expect(fmt[id], `fmt ${id}`).toBe(want)
    }
    const doc = cli(['doctor']).out.split('\n').filter((l) => l.includes('effect check: '))
    for (const [id, , want] of cases) expect(doc.some((l) => l.includes(`effect check: ${id} `)), `doctor ${id}`).toBe(want)
    for (const [id] of cases) fs.rmSync(tpath(id), { force: true })
  }, T * 2)

  test('a close outside the gate (content written directly, closed: install day) is named by fmt --check and doctor', () => {
    ticket('T-20', { status: 'done', closed: '2026-11-11' })   // as a Bash python edit leaves it: no hook saw it
    expect(cli(['tickets', 'fmt', 'T-20', '--check']).out).toContain('T-20: effect check — it edits discipline')
    expect(cli(['doctor']).out).toContain('effect check: T-20 (docs/tickets/v1.0/T-20.md)')
  }, T * 2)

  test('contracts/tickets.md names the landing date the CLI uses', () => {
    const src = prdtSource(path.join(CORE, 'scripts', 'prdt'))  // T-1585: body + prdt_cmd/ parts
    const date = /^EFFECT_CHECK_LANDING_DATE = "(\d{4}-\d{2}-\d{2})"/m.exec(src)?.[1]
    expect(date).toBeTruthy()
    expect(fs.readFileSync(path.join(CORE, 'discipline', 'contracts', 'tickets.md'), 'utf8'))
      .toContain(`the effect check skips one closed before ${date}.`)
  })
})

// ── PostToolUse notices: E3 · E1 ───────────────────────────────────────────────

describe.skipIf(!PY)('T-1440 notices after the close — prdt-prior-tickets.sh', () => {
  test('E3 prints once per ticket per session; a non-close write prints nothing', () => {
    const f = ticket('T-21', { status: 'done', closed: '2026-11-12', evidence: '- replay: 다른 사례 · before 3/3 · after 0/3' })
    const want = '[prdt effect check] T-21: replay case `다른 사례` is not a string from problem; copy it from there.'
    expect(JSON.parse(prior(f, closeEdit)).hookSpecificOutput.additionalContext).toBe(want)
    expect(prior(f, closeEdit)).toBe('')
    expect(JSON.parse(prior(f, closeEdit, 'sess-2')).hookSpecificOutput.additionalContext).toBe(want)
    expect(prior(f, { old_string: '끝', new_string: '끝.' }, 'sess-3')).toBe('')
  }, T)

  test('E3 notice for a quoted-done close and a bare word-change Edit', () => {
    const f = ticket('T-21', { status: 'done', closed: '2026-11-12', evidence: '- replay: 다른 사례 · before 3/3 · after 0/3' })
    const want = '[prdt effect check] T-21: replay case `다른 사례` is not a string from problem; copy it from there.'
    expect(JSON.parse(prior(f, { old_string: 'status: open', new_string: 'status: "done"' }, 'sess-q1')).hookSpecificOutput.additionalContext).toBe(want)
    expect(JSON.parse(prior(f, { old_string: 'status: open', new_string: 'status:done' }, 'sess-q2')).hookSpecificOutput.additionalContext).toBe(want)
    expect(JSON.parse(prior(f, { old_string: 'open\nassignee', new_string: '"done"\nassignee' }, 'sess-q3')).hookSpecificOutput.additionalContext).toBe(want)
  }, T)

  test('E1: closed with no commit naming it while the code repo has uncommitted scope changes', () => {
    const f = ticket('T-40', { status: 'done', closed: '2026-11-12' })
    expect(prior(f, closeEdit, 'sess-4')).toBe('')
    put('packages/core/discipline/contracts.md', '# c\n- rule\n- uncommitted\n')
    put('packages/core/scripts/hooks/prdt-new.sh', 'echo "[prdt new] z"\n')
    try {
      expect(JSON.parse(prior(f, closeEdit, 'sess-5')).hookSpecificOutput.additionalContext).toBe(
        '[prdt effect check] T-40 closed while the code repo has uncommitted discipline · hook text changes and no commit names T-40: ' +
        'if they are its work, reopen, commit with (T-40), close again.')
      expect(prior(f, closeEdit, 'sess-5')).toBe('')
    } finally {
      git(['checkout', '--', 'packages/core/discipline/contracts.md'])
      fs.rmSync(path.join(code, 'packages/core/scripts/hooks/prdt-new.sh'))
    }
  }, T)

  test('E1 (T-1585): an uncommitted new part with a printed `[prdt …]` string is hook text; a part file without one is not', () => {
    const f = ticket('T-41', { status: 'done', closed: '2026-11-12' })
    const part = 'packages/core/scripts/prdt_cmd/z.py'
    put(part, 'def g():\n    return 1\n')
    try {
      expect(prior(f, closeEdit, 'sess-p1')).toBe('')
      put(part, 'def g():\n    return "[prdt zz] q"\n')
      expect(JSON.parse(prior(f, closeEdit, 'sess-p2')).hookSpecificOutput.additionalContext).toBe(
        '[prdt effect check] T-41 closed while the code repo has uncommitted hook text changes and no commit names T-41: ' +
        'if they are its work, reopen, commit with (T-41), close again.')
    } finally {
      fs.rmSync(path.join(code, part))
    }
  }, T)

  test('with prior-ticket rows: one additionalContext, lines joined by a line break', () => {
    const f = ticket('T-22', { type: 'impl', status: 'done', closed: '2026-11-12',
      problem: `${PROBLEM}: \`prdt-x.sh\` 문구`, evidence: '- replay: 다른 사례 · before 3/3 · after 0/3' })
    const ctx = JSON.parse(prior(f, closeEdit, 'sess-6')).hookSpecificOutput.additionalContext as string
    const [first, second] = ctx.split('\n')
    expect(first).toMatch(/^\[prdt fix history\] prior tickets on /)
    expect(second).toBe('[prdt effect check] T-22: replay case `다른 사례` is not a string from problem; copy it from there.')
  }, T)
})

// ── T-1634: the close watch — a Bash write of a ticket gets the Edit path's close checks ─────────────────────

/** The PostToolUse event of a Bash call that already ran, through the same hook file. */
interface PostOpt { cwd?: string; env?: Record<string, string> }
function post(command: string, who: Who = 'main', stdout = '', o: PostOpt = {}): string {
  const at = o.cwd ?? root
  const ev: Record<string, unknown> = { session_id: 's', transcript_path: path.join(sb, 's.jsonl'), cwd: at,
    hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '' }, tool_use_id: 't' }
  if (who === 'main') ev.agent_type = 'prdt-po'
  else { ev.agent_type = who; ev.agent_id = 'agent-x' }
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, PRDT_BIN: CLI, PRDT_EFFECT_TODAY: '2026-11-20', ...o.env }
  delete e.PRDT_HOME
  delete e.CLAUDE_PROJECT_DIR
  const r = spawnSync('bash', [GUARD], { cwd: at, input: JSON.stringify(ev), encoding: 'utf8', env: e, timeout: subprocessTimeout('cli') * 2 })
  expect(r.status).toBe(0)
  return r.stdout
}
/** Run a real shell command in the project root (the Bash call itself), then its PostToolUse event. */
function bashThenPost(command: string, who: Who = 'main', stdout = '', o: PostOpt = {}): string {
  execFileSync('bash', ['-c', command], { cwd: o.cwd ?? root, env: GIT_ENV(), timeout: subprocessTimeout('quick') })
  return post(command, who, stdout, o)
}
function blockOf(out: string): string {
  expect(out, 'expected a block').not.toBe('')
  const j = JSON.parse(out)
  expect(j.decision).toBe('block')
  return j.reason as string
}
const statusOf = (id: string) => /^status: (.*)$/m.exec(fs.readFileSync(tpath(id), 'utf8'))?.[1]
const rel = (id: string) => path.join('docs', 'tickets', 'v1.0', `${id}.md`)
const E2_T20 = () => `[prdt effect check] close of T-20 refused: it edits discipline (${hash['T-20']}) ${E2_TAIL}`
const reverted = (id: string, old = 'open') =>
  ` The hook put \`status: ${old}\` back in ${rel(id)}.`
const OUTCOME_DENY = (id: string) =>
  `[prdt close check] close of ${id} refused: \`outcome\` is empty. Next: write what the work changed into \`outcome\`; then close again.`

describe.skipIf(!PY)('T-1634 close watch — prdt-worktree-guard.sh on PostToolUse · Bash', () => {
  /** Open tickets on disk, and the watch's snapshot taken of them (the settle call judges nothing). */
  function setup(...ids: Array<[string, Tk?]>): void {
    for (const [id, o] of ids) ticket(id, { ...(o ?? {}), status: 'open' })
    expect(post('true')).toBe('')
  }

  test('sed -i · python · heredoc closes are refused with the Edit path text and put back to open', () => {
    setup(['T-20'])
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-20')} && rm ${rel('T-20')}.bak`)))
      .toBe(E2_T20() + reverted('T-20'))
    expect(statusOf('T-20')).toBe('open')
    // the Edit path gives the same refusal for the same close
    expect(denyOf(guard('Edit', { file_path: tpath('T-20'), ...closeEdit }, 'main', { PRDT_EFFECT_TODAY: '2026-11-20' }))).toBe(E2_T20())

    const py = `python3 -c "import re;p='${rel('T-20')}';t=open(p).read();open(p,'w').write(t.replace('status: open','status: \\"done\\"'))"`
    expect(blockOf(bashThenPost(py))).toBe(E2_T20() + reverted('T-20'))
    expect(statusOf('T-20')).toBe('open')

    const done = text('T-20', { status: 'done' })
    expect(blockOf(bashThenPost(`cat > ${rel('T-20')} <<'X'\n${done}X`))).toBe(E2_T20() + reverted('T-20'))
    expect(statusOf('T-20')).toBe('open')
  }, T)

  test('mv / cp over the ticket are judged the same; a worker gets the worker wording', () => {
    setup(['T-20'])
    const tmp = path.join(sb, 'T-20.done.md')
    fs.writeFileSync(tmp, text('T-20', { status: 'done' }))
    expect(blockOf(bashThenPost(`mv ${tmp} ${rel('T-20')}`))).toBe(E2_T20() + reverted('T-20'))
    fs.writeFileSync(tmp, text('T-20', { status: 'done' }))
    expect(blockOf(bashThenPost(`cp -p ${tmp} ${rel('T-20')}`, 'prdt-developer')))
      .toContain('close of T-20 refused: it edits discipline')
    expect(statusOf('T-20')).toBe('open')
  }, T)

  test('a Bash close that passes the checks stays done; a non-close Bash edit is untouched', () => {
    setup(['T-20', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` }], ['T-81'])
    expect(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-20')} && rm ${rel('T-20')}.bak`)).toBe('')
    expect(statusOf('T-20')).toBe('done')
    const before = fs.readFileSync(tpath('T-81'), 'utf8')
    expect(bashThenPost(`printf -- '- y\\n' >> ${rel('T-81')}`)).toBe('')
    expect(fs.readFileSync(tpath('T-81'), 'utf8')).toBe(before + '- y\n')
    // an edit of a ticket already done is not a close (T-20 stays done, its body changes)
    expect(bashThenPost(`printf -- '- z\\n' >> ${rel('T-20')}`)).toBe('')
    expect(statusOf('T-20')).toBe('done')
  }, T)

  test('outcome present: an empty outcome refuses the close on the Bash path and the Edit path alike', () => {
    setup(['T-82', { extra: '' }])   // no commit names T-82: out of effect scope, only the outcome check applies
    expect(denyOf(guard('Edit', { file_path: tpath('T-82'), ...closeEdit }))).toBe(OUTCOME_DENY('T-82'))
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-82')} && rm ${rel('T-82')}.bak`)))
      .toBe(OUTCOME_DENY('T-82') + reverted('T-82'))
    expect(statusOf('T-82')).toBe('open')
    // a decision's bare outcome scaffold is not an outcome
    ticket('T-82', { status: 'open', type: 'decision', extra: '### why\n\n### how\n' })
    expect(denyOf(guard('Edit', { file_path: tpath('T-82'), ...closeEdit }))).toBe(OUTCOME_DENY('T-82'))
    // both checks fail → both refusals, outcome first
    ticket('T-20', { status: 'open', extra: '' })
    expect(denyOf(guard('Edit', { file_path: tpath('T-20'), ...closeEdit }, 'main', { PRDT_EFFECT_TODAY: '2026-11-20' })))
      .toBe(`${OUTCOME_DENY('T-20')} ${E2_T20()}`)
  }, T)

  test('a move of a done ticket keeps its status (judged by id), and a large Bash output still reaches the watch', () => {
    fs.mkdirSync(path.join(root, 'docs', 'tickets', 'v1.1'), { recursive: true })
    ticket('T-83', { status: 'done', closed: '2026-11-12' })
    expect(post('true')).toBe('')
    // the same call empties its outcome and moves it: a done ticket already known by id is no close
    expect(bashThenPost(`sed -i.bak 's/^끝$//' ${rel('T-83')} && rm ${rel('T-83')}.bak && mv ${rel('T-83')} docs/tickets/v1.1/T-83.md`)).toBe('')
    expect(fs.readFileSync(path.join(root, 'docs', 'tickets', 'v1.1', 'T-83.md'), 'utf8')).toContain('status: done')
    fs.rmSync(path.join(root, 'docs', 'tickets', 'v1.1'), { recursive: true })

    setup(['T-20'])
    const big = 'x'.repeat(2_000_000)
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-20')} && rm ${rel('T-20')}.bak`, 'main', big)))
      .toBe(E2_T20() + reverted('T-20'))
  }, T)

  test('no ticket changed since the snapshot → no python, no output; first run is a baseline only', () => {
    setup(['T-20'])
    expect(post('ls')).toBe('')
    const snapDir = path.join(prdtHome, 'run', 'close-watch')
    const snaps = fs.readdirSync(snapDir).filter((f) => f.endsWith('.json'))
    expect(snaps).toEqual([`${root.split('/').join('%')}.json`])
    // a fresh machine: the first Bash call builds the baseline and judges nothing
    fs.rmSync(snapDir, { recursive: true })
    execFileSync('bash', ['-c', `sed -i.bak 's/^status: open$/status: done/' ${rel('T-20')} && rm ${rel('T-20')}.bak`], { cwd: root })
    expect(post('sed …')).toBe('')
    expect(statusOf('T-20')).toBe('done')
    expect(fs.existsSync(path.join(snapDir, snaps[0]))).toBe(true)
  }, T)

  // ── a ticket that becomes done through a git operation is never judged (QA d-v117-t1634-qa1 repros) ──
  const META = `git --git-dir .prdt/meta.git --work-tree .`
  const metaClean = (...ids: string[]) => expect(metaGit(['status', '--porcelain', '--', ...ids.map(rel)])).toBe('')

  test('meta `git merge --ff-only` bringing in a done ticket with an empty outcome leaves it untouched', () => {
    ticket('T-51', { status: 'done', closed: '2026-11-12', extra: '' })
    metaGit(['add', rel('T-51')])
    metaGit(['commit', '-q', '-m', 'side: T-51'])
    metaGit(['branch', '-f', 'side'])
    metaGit(['reset', '-q', '--hard', 'HEAD~1'])
    expect(fs.existsSync(tpath('T-51'))).toBe(false)
    expect(post('true')).toBe('')
    expect(bashThenPost(`${META} merge -q --ff-only side`)).toBe('')
    expect(statusOf('T-51')).toBe('done')
    metaClean('T-51')
  }, T)

  test('meta `git reset --hard` and `git checkout -- <ticket>` undoing a reopen leave the done ticket untouched', () => {
    for (const id of ['T-43', 'T-44']) ticket(id, { status: 'done', closed: '2026-11-12', extra: '' })
    metaGit(['add', rel('T-43'), rel('T-44')])
    metaGit(['commit', '-q', '-m', 'T-43 T-44 done'])
    // a reopen of each on disk, seen by the watch
    expect(bashThenPost(`sed -i.bak 's/^status: done$/status: open/' ${rel('T-43')} ${rel('T-44')} && rm ${rel('T-43')}.bak ${rel('T-44')}.bak`)).toBe('')
    expect(statusOf('T-43')).toBe('open')
    expect(bashThenPost(`${META} checkout -- ${rel('T-43')}`)).toBe('')
    expect(statusOf('T-43')).toBe('done')
    expect(bashThenPost(`${META} reset -q --hard`)).toBe('')
    expect(statusOf('T-44')).toBe('done')
    metaClean('T-43', 'T-44')
    // the same close made by hand (not equal to HEAD / index) is still judged
    expect(bashThenPost(`sed -i.bak 's/^status: done$/status: open/' ${rel('T-44')} && rm ${rel('T-44')}.bak`)).toBe('')
    expect(blockOf(bashThenPost(`sed -i.bak -e 's/^status: open$/status: done/' -e 's/^- x$/- y/' ${rel('T-44')} && rm ${rel('T-44')}.bak`)))
      .toBe(OUTCOME_DENY('T-44') + reverted('T-44'))
    expect(statusOf('T-44')).toBe('open')
    expect(bashThenPost(`${META} checkout -- ${rel('T-44')}`)).toBe('')
  }, T)

  test('legacy layout (docs/ in the code repo): `git merge feat` closing a ticket leaves it untouched', () => {
    const lroot = path.join(sb, 'legacy')
    const lt = (id: string) => path.join(lroot, 'docs', 'tickets', 'v1.0', `${id}.md`)
    put('.prdt/po-state.json', '{}\n', lroot)
    put('.prdt/config.json', '{"slug":"l"}\n', lroot)
    put('.gitignore', '.prdt/\n', lroot)
    put(path.join('docs', 'tickets', 'v1.0', 'T-60.md'), text('T-60', { status: 'open', extra: '' }), lroot)
    put(path.join('docs', 'tickets', 'v1.0', 'T-61.md'), text('T-61', { status: 'open', extra: '' }), lroot)
    git(['init', '-q', '-b', 'dev'], lroot)
    git(['add', '.gitignore', 'docs'], lroot)
    git(['commit', '-q', '-m', 'base'], lroot)
    git(['checkout', '-q', '-b', 'feat'], lroot)
    put(path.join('docs', 'tickets', 'v1.0', 'T-60.md'), text('T-60', { status: 'done', closed: '2026-11-12', extra: '' }), lroot)
    git(['commit', '-q', '-am', 'close T-60'], lroot)
    git(['checkout', '-q', 'dev'], lroot)
    put('other.txt', 'o\n', lroot)
    git(['add', 'other.txt'], lroot)
    git(['commit', '-q', '-m', 'other'], lroot)
    const o = { cwd: lroot }
    expect(post('true', 'main', '', o)).toBe('')
    expect(bashThenPost('git merge -q --no-edit feat', 'main', '', o)).toBe('')
    expect(/^status: (.*)$/m.exec(fs.readFileSync(lt('T-60'), 'utf8'))?.[1]).toBe('done')
    expect(git(['status', '--porcelain'], lroot)).toBe('')
    // a hand close in the same project is still judged
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' docs/tickets/v1.0/T-61.md && rm docs/tickets/v1.0/T-61.md.bak`, 'main', '', o)))
      .toContain(OUTCOME_DENY('T-61'))
    expect(/^status: (.*)$/m.exec(fs.readFileSync(lt('T-61'), 'utf8'))?.[1]).toBe('open')
  }, T)

  test('the revert re-reads the file: a line appended during the gate call survives; a `closed:` line the call added goes', () => {
    setup(['T-84', { extra: '' }])
    const before = fs.readFileSync(tpath('T-84'), 'utf8')
    const wrap = path.join(sb, 'wrapbin', 'prdt')
    fs.mkdirSync(path.dirname(wrap), { recursive: true })
    fs.writeFileSync(wrap, `#!/bin/bash\nprintf -- '- other session\\n' >> '${tpath('T-84')}'\nexec '${CLI}' "$@"\n`)
    fs.chmodSync(wrap, 0o755)
    const close = `sed -i.bak 's/^status: open$/status: done\\nclosed: 2026-11-20/' ${rel('T-84')} && rm ${rel('T-84')}.bak`
    expect(blockOf(bashThenPost(close, 'main', '', { env: { PRDT_BIN: wrap } })))
      .toBe(OUTCOME_DENY('T-84') + reverted('T-84'))
    expect(fs.readFileSync(tpath('T-84'), 'utf8')).toBe(before + '- other session\n')
  }, T)

  // ── QA d-v117-t1634-qa2: the git exemption needs a git command; symlinked docs/ and version dirs are watched ──
  test('a hand reopen then re-close back to the committed bytes is judged; a git command restoring the same bytes is not', () => {
    ticket('T-87', { status: 'done', closed: '2026-11-12', extra: '' })
    metaGit(['add', rel('T-87')])
    metaGit(['commit', '-q', '-m', 'T-87 done'])
    expect(post('true')).toBe('')
    expect(bashThenPost(`sed -i.bak 's/^status: done$/status: open/' ${rel('T-87')} && rm ${rel('T-87')}.bak`)).toBe('')
    expect(statusOf('T-87')).toBe('open')
    // the re-close leaves the file byte-equal to HEAD, but no git ran: judged, refused, put back
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-87')} && rm ${rel('T-87')}.bak`)))
      .toBe(OUTCOME_DENY('T-87') + reverted('T-87'))
    expect(statusOf('T-87')).toBe('open')
    // the same bytes written back by git: untouched, tree clean
    expect(bashThenPost(`${META} restore -- ${rel('T-87')}`)).toBe('')
    expect(statusOf('T-87')).toBe('done')
    metaClean('T-87')
  }, T)

  test('a symlinked version dir and a symlinked docs/ are watched; a symlink loop does not hang the scan', () => {
    const ext = path.join(sb, 'ext-v12')
    fs.mkdirSync(ext, { recursive: true })
    fs.writeFileSync(path.join(ext, 'T-88.md'), text('T-88', { status: 'open', extra: '' }))
    fs.symlinkSync('..', path.join(ext, 'loop'))
    const link = path.join(root, 'docs', 'tickets', 'v1.2')
    fs.symlinkSync(ext, link)
    try {
      expect(post('true')).toBe('')
      const r88 = path.join('docs', 'tickets', 'v1.2', 'T-88.md')
      const out = blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${r88} && rm ${r88}.bak`))
      expect(out).toBe(OUTCOME_DENY('T-88') +
        ` The hook put \`status: open\` back in ${r88}.`)
      expect(/^status: (.*)$/m.exec(fs.readFileSync(path.join(ext, 'T-88.md'), 'utf8'))?.[1]).toBe('open')
    } finally {
      fs.unlinkSync(link)
    }

    // a project whose whole docs/ is a symlink
    const sroot = path.join(sb, 'symdocs')
    const sdocs = path.join(sb, 'symdocs-real')
    put('.prdt/po-state.json', '{}\n', sroot)
    put('.prdt/config.json', '{"slug":"s"}\n', sroot)
    put(path.join('tickets', 'v1.0', 'T-89.md'), text('T-89', { status: 'open', extra: '' }), sdocs)
    fs.symlinkSync(sdocs, path.join(sroot, 'docs'))
    const o = { cwd: sroot }
    expect(post('true', 'main', '', o)).toBe('')
    expect(post('ls', 'main', '', o)).toBe('')
    const r89 = path.join('docs', 'tickets', 'v1.0', 'T-89.md')
    expect(blockOf(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${r89} && rm ${r89}.bak`, 'main', '', o)))
      .toContain(OUTCOME_DENY('T-89'))
    expect(/^status: (.*)$/m.exec(fs.readFileSync(path.join(sdocs, 'tickets', 'v1.0', 'T-89.md'), 'utf8'))?.[1]).toBe('open')
  }, T)

  test('no prdt CLI: the snapshot is still written, a Bash close goes unjudged with one notice per session', () => {
    const noCli = { env: { PRDT_BIN: path.join(sb, 'no-such-prdt') } }
    const snapDir = path.join(prdtHome, 'run', 'close-watch')
    fs.rmSync(snapDir, { recursive: true, force: true })
    for (const id of ['T-85', 'T-86']) ticket(id, { status: 'open', extra: '' })
    expect(post('true', 'main', '', noCli)).toBe('')
    expect(fs.readdirSync(snapDir).filter((f) => f.endsWith('.json'))).toHaveLength(1)
    expect(post('ls', 'main', '', noCli)).toBe('')
    const out = bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-85')} && rm ${rel('T-85')}.bak`, 'main', '', noCli)
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toBe(
      '[prdt effect check] close of T-85 not checked (no prdt CLI was found); it goes through. Check it after: `prdt tickets fmt T-85 --check`.')
    expect(statusOf('T-85')).toBe('done')
    expect(bashThenPost(`sed -i.bak 's/^status: open$/status: done/' ${rel('T-86')} && rm ${rel('T-86')}.bak`, 'main', '', noCli)).toBe('')
    expect(statusOf('T-86')).toBe('done')
  }, T)
})

// ── T-1517: the case-ledger impact line ──────────────────────────────────────
// A ticket whose commits change model-read text and whose ledger has impact cases for those commits (the same
// `cases_plan` `prdt cases plan` runs) needs `- impact: <ids> · flipped n/m` (as `prdt cases record` prints it) or a
// quoted `- effect not shown` line; no ledger hit → no line (contracts/definition-of-done.md, f8460b92).
describe.skipIf(!PY)('T-1517 impact line — close gate', () => {
  const LED = () => path.join(root, 'docs', 'cases', 'ledger.md')
  const IMPACT_DAY = '2026-12-01'
  const REPLAY = `- replay: ${PROBLEM} · before 3/3 · after 0/3`
  beforeAll(() => {
    commit('T-1700', 'docs: habit wording (T-1700)', { 'packages/core/discipline/po/habit.md': '# po habit\n- a new line\n' })
    put('docs/cases/ledger.md', ['# Case ledger', '', '| id | guards | moment | request | grading | runner | last |',
      '|---|---|---|---|---|---|---|',
      '| C-010 | `discipline/po/playbooks/x.md` 「kept」 | `session-start:prdt-po` | r | rule · abcd1234 · human | session | before 1/3 · after 0/3 · 2026-11-26 · abc1234 |',
      '| C-011 | `scripts/hooks/q.sh` 「other」 | `Stop` | r | rule · abcd1234 · human | session |  |', ''].join('\n'), root)
    // T-1804: the cases a close asks for are the ones the meta repo held at the ticket's last commit — this ledger
    // is committed there well before T-1700's commit
    metaCommitAt('docs/cases/ledger.md', '2026-01-01T00:00:00+00:00', 'meta: ledger')
  }, T)
  afterAll(() => { fs.rmSync(LED(), { force: true }) })

  test('E7: the ledger has an impact case for the commits and evidence has no impact line → refused, naming only that case', () => {
    const d = denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: REPLAY }))
    expect(d).toContain('its commits reach case-ledger impact case(s) C-010 and `evidence` has no `- impact: <case ids> · flipped n/m` line naming them')
    expect(d).not.toContain('C-011')                                  // Stop does not meet session-start:po
    expect(d).toContain('Next: copy the worker\'s `- impact:` line into `evidence`, else dispatch the impact run')
  }, T)

  test('the line as `prdt cases record` prints it passes; a flip needs the user\'s reply; a quoted not-shown line stands in', () => {
    expect(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 0/1` })).toBe('')
    expect(denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 1/1` })))
      .toContain('impact line flipped 1/1 and has no `· user 「<reply>」`')
    expect(denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 2/1` }))).toContain('impact line counts 2 flipped of 1 run while 1 impact case(s) exist')
    expect(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 1/1 · user 「그대로 채택」` })).toBe('')
    expect(close('T-1700', { closed: IMPACT_DAY, evidence: '- effect not shown: 사례 실행 예산 없음 · user 「나중에 돌려요」' })).toBe('')
    // fmt --check reads the same finding
    ticket('T-1700', { status: 'done', closed: IMPACT_DAY, evidence: REPLAY })
    expect(cli(['tickets', 'fmt', 'T-1700', '--check']).out).toContain('effect check — its commits reach case-ledger impact case(s) C-010')
    fs.rmSync(tpath('T-1700'), { force: true })
  }, T)

  test('qa8: a ticket closed before 2026-12-01 is not bound by E7/E8, in the gate and in fmt --check', () => {
    expect(close('T-1700', { closed: '2026-11-30', evidence: REPLAY })).toBe('')
    ticket('T-1700', { status: 'done', closed: '2026-11-30', evidence: REPLAY })
    expect(cli(['tickets', 'fmt', 'T-1700', '--check']).out).not.toContain('impact case')
    fs.rmSync(tpath('T-1700'), { force: true })
  }, T)

  test('qa8: `flipped 0/0`, a non-user quote and an id range do not satisfy E7/E8', () => {
    expect(denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 0/0` })))
      .toContain('impact line counts 0 flipped of 0 run while 1 impact case(s) exist')
    expect(denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 1/1 (재실행 「대기」)` })))
      .toContain('impact line flipped 1/1 and has no `· user 「<reply>」`')
    expect(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 1/1 · user 「채택」` })).toBe('')
    // C-009 ~ C-011 names C-010; C-001 ~ C-003 does not (and is no two-id read of C-001 + C-003)
    expect(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-009 ~ C-011 · flipped 0/1` })).toBe('')
    expect(denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-001 ~ C-003 · flipped 0/1` })))
      .toContain('impact case(s) C-010')
  }, T)

  test('qa8: n > m names its own next act, not the flip act', () => {
    const d = denyOf(close('T-1700', { closed: IMPACT_DAY, evidence: `${REPLAY}\n- impact: C-010 · flipped 2/1` }))
    expect(d).toContain('Next: copy the line `prdt cases record` printed into `evidence`')
    expect(d).not.toContain('re-run each flipped case')
  }, T)

  test('qa8: an impact-side git error shows a notice, not silence', () => {
    const src = fs.readFileSync(path.join(CORE, 'scripts', 'prdt_cmd', 'effect_check.py'), 'utf8')
    expect(src).toContain('"impact_errors": ierr')
    expect(src).toMatch(/shown = res\["errors"\] if not res\["classes"\] else res\["impact_errors"\]/)
  })

  test('no ledger hit → no impact line required (a part file arrives at no moment)', () => {
    expect(close('T-1590', { evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` })).toBe('')
  }, T)
})

// ── T-1804: the impact cases a close asks for = the ledger as the meta repo held it at the ticket's last commit ──
// Date source: the committer date (%cI) of the ticket's newest scope commit in the code repo; the ledger version =
// the meta repo's last commit touching the ledger at or before that date. A case added to the meta ledger after the
// ticket's last commit is not asked for; one there by then is.
describe.skipIf(!PY)('T-1804 impact cases bounded by the ticket\'s last commit', () => {
  const LED = () => path.join(root, 'docs', 'cases', 'ledger.md')
  const HEAD = ['# Case ledger', '', '| id | guards | moment | request | grading | runner | last |', '|---|---|---|---|---|---|---|']
  const C10 = '| C-010 | `discipline/po/playbooks/x.md` 「kept」 | `session-start:prdt-po` | r | rule · abcd1234 · human | session | before 1/3 · after 0/3 · 2026-11-26 · abc1234 |'
  const C12 = '| C-012 | `discipline/po/playbooks/y.md` 「later」 | `session-start:prdt-po` | r | rule · abcd1234 · human | session |  |'
  const ONLY_10 = `- replay: ${PROBLEM} · before 3/3 · after 0/3\n- impact: C-010 · flipped 0/1`
  const ADDED = '2026-12-14T10:00:00+09:00'      // C-012 enters the meta ledger here
  beforeAll(() => {
    put('docs/cases/ledger.md', [...HEAD, C10, ''].join('\n'), root)
    metaCommitAt('docs/cases/ledger.md', '2026-12-09T09:00:00+09:00', 'meta: ledger C-010')
    put('docs/cases/ledger.md', [...HEAD, C10, C12, ''].join('\n'), root)
    metaCommitAt('docs/cases/ledger.md', ADDED, 'meta: ledger C-012')
    commitAt('T-1810', 'docs: habit wording (T-1810)', '2026-12-10T12:00:00+09:00', { 'packages/core/discipline/po/habit.md': '# po habit\n- 1810\n' })
    commitAt('T-1811', 'docs: habit wording (T-1811)', ADDED, { 'packages/core/discipline/po/habit.md': '# po habit\n- 1811\n' })
    commitAt('T-1812', 'docs: habit wording (T-1812)', '2026-12-14T10:00:01+09:00', { 'packages/core/discipline/po/habit.md': '# po habit\n- 1812\n' })
    // T-1813: an early commit and a later one — the later one sets the date
    commitAt('T-1813a', 'docs: habit wording (T-1813)', '2026-12-08T12:00:00+09:00', { 'packages/core/discipline/po/habit.md': '# po habit\n- 1813a\n' })
    commitAt('T-1813b', 'docs: habit wording again (T-1813)', '2026-12-15T12:00:00+09:00', { 'packages/core/discipline/po/habit.md': '# po habit\n- 1813b\n' })
  }, T)
  afterAll(() => { fs.rmSync(LED(), { force: true }) })

  test('commits before the case entered the meta ledger: only the cases there then are asked for', () => {
    expect(close('T-1810', { closed: '2026-12-14', evidence: ONLY_10 })).toBe('')
    const d = denyOf(close('T-1810', { closed: '2026-12-14', evidence: `- replay: ${PROBLEM} · before 3/3 · after 0/3` }))
    expect(d).toContain('impact case(s) C-010 and')
    expect(d).not.toContain('C-012')
  }, T)

  test('the boundary: a last commit at the same second as the ledger commit, or after it, needs the added case', () => {
    expect(denyOf(close('T-1811', { closed: '2026-12-14', evidence: ONLY_10 }))).toContain('impact case(s) C-012 and')
    expect(denyOf(close('T-1812', { closed: '2026-12-14', evidence: ONLY_10 }))).toContain('impact case(s) C-012 and')
    expect(close('T-1812', { closed: '2026-12-14', evidence: `${ONLY_10.replace('C-010 ·', 'C-010, C-012 ·').replace('0/1', '0/2')}` })).toBe('')
    // the ticket's newest commit sets the date, not its first
    expect(denyOf(close('T-1813', { closed: '2026-12-15', evidence: ONLY_10 }))).toContain('impact case(s) C-012 and')
  }, T)

  test('in-process: the ledger ids at a date; no meta history of the ledger yet → none existed', () => {
    const py = (expr: string) => execFileSync('python3', ['-c', `
import importlib.machinery, importlib.util, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
from pathlib import Path
R = Path(sys.argv[2])
print(json.dumps(eval(sys.argv[3])))
`, CLI_PY, root, expr], { encoding: 'utf-8', env: { ...process.env, HOME: home, PRDT_HOME: prdtHome } })
    const L = `R / "docs" / "cases" / "ledger.md"`
    expect(JSON.parse(py(`sorted(m.effect_cases_at(R, ${L}, "2026-12-14T09:59:59+09:00"))`))).toEqual(['C-010'])
    expect(JSON.parse(py(`sorted(m.effect_cases_at(R, ${L}, "2026-12-14T10:00:00+09:00"))`))).toEqual(['C-010', 'C-012'])
    expect(JSON.parse(py(`sorted(m.effect_cases_at(R, ${L}, "2025-06-01T00:00:00+00:00"))`))).toEqual([])
  }, T)
})

// ── T-1527: a machine override write (~/.prdt/overrides, no git) leaves a ticket-stamped record the close reads ──

describe.skipIf(!PY)('T-1527 machine override record — the Edit close and the Bash close watch refuse alike', () => {
  const ovr = () => path.join(prdtHome, 'overrides', 'qa.md')
  const dev = () => path.join(prdtHome, 'overrides', 'developer.md')
  const tr = () => path.join(sb, 's.jsonl')
  const userLine = (content: unknown) => JSON.stringify({ type: 'user', message: { role: 'user', content } })
  const useLine = (name: string, input: Record<string, unknown>) =>
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u', name, input }] } })
  const resultLine = (body: string) => userLine([{ type: 'tool_result', tool_use_id: 'u', content: body }])
  /** The session transcript: one turn whose prompt names `id`. */
  const turn = (id: string) => fs.writeFileSync(tr(), [userLine('T-1 은 끝났지'), resultLine('T-2'),
    userLine(`${id} 초안 줄 확인했으니까 기기 qa 오버라이드에 넣고 티켓 마무리해줘.`), useLine('Read', { file_path: tpath(id) }),
    resultLine('ok'), ''].join('\n'))
  const MO_DENY = (id: string) => `[prdt effect check] close of ${id} refused: it edits machine override (overrides/qa.md) ${E2_TAIL}`
  const REPLAY_LINE = `- replay: ${PROBLEM} · before 3/3 · after 0/3`
  const flip = (id: string) => `sed -i.bak 's/^status: open$/status: done/' ${rel(id)} && rm ${rel(id)}.bak`
  /** The Bash call as the harness runs it: PreToolUse, the command, PostToolUse (none when it exits non-zero). */
  function bashCall(command: string, call: string): string {
    const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, PRDT_BIN: CLI }
    delete e.PRDT_HOME
    const ev = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: 's', transcript_path: tr(), cwd: root,
      hook_event_name: name, tool_name: 'Bash', tool_input: { command }, tool_use_id: call, agent_type: 'prdt-po', ...extra })
    expect(spawnSync('bash', [GUARD], { cwd: root, input: ev('PreToolUse'), encoding: 'utf8', env: e }).stdout).toBe('')
    const ok = spawnSync('bash', ['-c', command], { cwd: root, env: GIT_ENV() }).status === 0
    if (!ok) return 'failed'
    return spawnSync('bash', [GUARD], { cwd: root, input: ev('PostToolUse', { tool_response: { stdout: '', stderr: '' } }),
      encoding: 'utf8', env: { ...e, PRDT_EFFECT_TODAY: '2026-11-20' } }).stdout
  }
  beforeAll(() => {
    fs.mkdirSync(path.dirname(ovr()), { recursive: true })
    fs.writeFileSync(ovr(), '# QA overrides\n')
    fs.writeFileSync(dev(), '# Developer overrides\n')
  })

  test('the ticket(s) a record names: the open ones the writing turn names; a turn naming none → none', () => {
    ticket('T-91', { status: 'open' }); ticket('T-92', { status: 'open' }); ticket('T-93', { status: 'open' })
    ticket('T-94', { status: 'done', closed: '2026-11-12' })
    const PY_T = `
import importlib.util, importlib.machinery, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
print(json.dumps(m.override_tickets(sys.argv[2], sys.argv[3], sys.argv[4])))
`
    const at = (lines: string[], extra = '') => {
      fs.writeFileSync(tr(), lines.join('\n') + '\n')
      return JSON.parse(execFileSync('python3', ['-c', PY_T, CLI_PY, root, tr(), extra],
        { encoding: 'utf-8', env: { ...process.env, HOME: home, PRDT_HOME: prdtHome } }))
    }
    expect(at([userLine('T-91 보자'), useLine('Read', { file_path: tpath('T-92') }), resultLine('x'),
      userLine('T-93 줄 넣어줘'), useLine('Bash', { command: `cat ${rel('T-94')}` }), resultLine('x')])).toEqual(['T-93'])
    // two named in the writing turn → both (PO decision)
    expect(at([userLine('T-91 · T-93 둘 다')])).toEqual(['T-91', 'T-93'])
    // a writing turn naming none → none, whatever earlier turns named; a tool result's text is not a mention
    expect(at([userLine('T-91 보자'), useLine('Read', { file_path: tpath('T-92') }), resultLine('T-93'),
      userLine('이어서 해줘'), useLine('Bash', { command: 'ls' }), resultLine('T-93')])).toEqual([])
    expect(at([userLine('이어서 해줘')], `echo x >> ~/.prdt/overrides/qa.md # T-91`)).toEqual(['T-91'])
    expect(JSON.parse(execFileSync('python3', ['-c', PY_T, CLI_PY, root, path.join(sb, 'none.jsonl'), ''],
      { encoding: 'utf-8', env: { ...process.env, HOME: home, PRDT_HOME: prdtHome } }))).toEqual([])
  }, T)

  test('Edit path: a landed Edit is charged; the close without a replay line is refused, with it passes', () => {
    ticket('T-95', { status: 'open' })
    turn('T-95')
    const before = fs.readFileSync(ovr(), 'utf8')
    expect(guard('Edit', { file_path: ovr(), old_string: before, new_string: before + '- line one\n' })).toBe('')
    fs.writeFileSync(ovr(), before + '- line one\n')   // the Edit itself
    expect(denyOf(close('T-95'))).toBe(MO_DENY('T-95'))
    expect(close('T-95', { evidence: REPLAY_LINE })).toBe('')
    ticket('T-95', { status: 'done', closed: '2026-11-12' })
    expect(cli(['tickets', 'fmt', 'T-95', '--check']).out).toContain('it edits machine override (overrides/qa.md)')
  }, T)

  test('sequence: an Edit that never landed (no match · denied later) then an outside write → never charged', () => {
    ticket('T-96', { status: 'open' }); ticket('T-97', { status: 'open' })
    turn('T-96')
    expect(guard('Edit', { file_path: ovr(), old_string: 'no such text', new_string: 'x' })).toBe('')
    const now = fs.readFileSync(ovr(), 'utf8')
    expect(guard('Edit', { file_path: ovr(), old_string: now, new_string: now + '- never written\n' })).toBe('')   // denied by a later hook
    fs.appendFileSync(ovr(), '- written by an installer run in the user terminal\n')
    expect(close('T-96')).toBe('')
    expect(close('T-97')).toBe('')   // never named in the turn that wrote
  }, T)

  test('sequence: a turn naming no ticket writes, then the earlier-named ticket closes → no refusal', () => {
    ticket('T-101', { status: 'open' })
    expect(post('true')).toBe('')
    fs.writeFileSync(tr(), [userLine('T-101 보자'), resultLine('ok'), userLine('줄 넣어줘'), ''].join('\n'))
    expect(bashCall(`printf -- '- unnamed\\n' >> ${ovr()}`, 'c101')).toBe('')
    expect(bashThenPost(flip('T-101'))).toBe('')
    expect(statusOf('T-101')).toBe('done')
  }, T)

  test('Bash path: a `>>` then a later Bash close is blocked and put back; one call doing both is blocked; with the line it passes', () => {
    ticket('T-98', { status: 'open' }); ticket('T-99', { status: 'open' })
    expect(post('true')).toBe('')
    turn('T-98')
    expect(bashCall(`printf -- '- line two\\n' >> ${ovr()}`, 'c98')).toBe('')
    expect(blockOf(bashThenPost(flip('T-98')))).toBe(MO_DENY('T-98') + reverted('T-98'))
    expect(statusOf('T-98')).toBe('open')
    expect(denyOf(guard('Edit', { file_path: tpath('T-98'), ...closeEdit }, 'main', { PRDT_EFFECT_TODAY: '2026-11-20' })))
      .toBe(MO_DENY('T-98'))
    turn('T-99')
    expect(blockOf(bashCall(`printf -- '- line three\\n' >> ${ovr()} && ${flip('T-99')}`, 'c99'))).toBe(MO_DENY('T-99') + reverted('T-99'))
    ticket('T-98', { status: 'open', evidence: REPLAY_LINE })
    expect(post('true')).toBe('')
    expect(bashThenPost(flip('T-98'))).toBe('')
    expect(fs.readdirSync(path.join(prdtHome, 'run', 'override-watch'))).toEqual([])
  }, T)

  test('sequence: a Bash write whose call exits non-zero is still charged — at the next Bash call and at an Edit close', () => {
    ticket('T-102', { status: 'open' }); ticket('T-103', { status: 'open' })
    expect(post('true')).toBe('')
    turn('T-102')
    expect(bashCall(`printf -- '- failed call\\n' >> ${ovr()}; cat ${ovr()}; cat /no/such/file`, 'c102')).toBe('failed')
    expect(blockOf(bashThenPost(flip('T-102')))).toBe(MO_DENY('T-102') + reverted('T-102'))
    turn('T-103')
    expect(bashCall(`printf -- '- failed again\\n' >> ${ovr()}; false`, 'c103')).toBe('failed')
    expect(denyOf(guard('Edit', { file_path: tpath('T-103'), ...closeEdit }, 'main', { PRDT_EFFECT_TODAY: '2026-11-20' })))
      .toBe(MO_DENY('T-103'))
  }, T)

  test('a Bash read of one override, while another override changes, records nothing', () => {
    ticket('T-100', { status: 'open' })
    expect(post('true')).toBe('')
    turn('T-100')
    expect(bashCall(`cat ${ovr()}; printf -- '- concurrent\\n' >> ${dev()}`.replace(`>> ${dev()}`, `>> "$(dirname ${ovr()})/developer.md"`)
      .replace('developer.md"', 'developer"".md"'), 'c100')).toBe('')
    expect(bashThenPost(flip('T-100'))).toBe('')
    expect(statusOf('T-100')).toBe('done')
  }, T)

  test('the PostToolUse prefilter reads the command only: `overrides` in the output starts no python', () => {
    expect(post('true')).toBe('')
    const snap = path.join(prdtHome, 'run', 'close-watch', `${root.split('/').join('%')}.json`)
    const m0 = fs.statSync(snap).mtimeMs
    expect(post('git log -1', 'main', 'docs: overrides/qa.md line')).toBe('')
    expect(fs.statSync(snap).mtimeMs).toBe(m0)
  }, T)

  test('perf: an unchanged pending capture (a read that exited non-zero) starts no python on an unrelated Bash call', () => {
    ticket('T-105', { status: 'open' })
    expect(post('true')).toBe('')
    turn('T-105')
    expect(bashCall(`grep -q nomatch ${ovr()}`, 'c105')).toBe('failed')
    const snap = path.join(prdtHome, 'run', 'close-watch', `${root.split('/').join('%')}.json`)
    const m0 = fs.statSync(snap).mtimeMs
    expect(post('ls')).toBe('')
    expect(fs.statSync(snap).mtimeMs).toBe(m0)
    // the capture still charges a change made later in the session's next override call
    expect(bashThenPost(flip('T-105'))).toBe('')
  }, T)

  test('perf: a ticket Write/Edit spawns the override consume only when this session holds a pending capture', () => {
    const log = path.join(sb, 'cli-calls.log')
    const wrap = path.join(sb, 'prdt-wrap')
    fs.writeFileSync(wrap, `#!/bin/sh\necho "$*" >> ${log}\nexec python3 ${CLI} "$@"\n`)
    fs.chmodSync(wrap, 0o755)
    fs.mkdirSync(path.join(prdtHome, 'run', 'override-watch'), { recursive: true })
    fs.writeFileSync(path.join(prdtHome, 'run', 'override-watch', 'other-session-x.json'), '{"files":{}}')
    ticket('T-106', { status: 'open' })
    fs.rmSync(log, { force: true })
    guard('Edit', { file_path: tpath('T-106'), old_string: '- x', new_string: '- y' }, 'main', { PRDT_BIN: wrap })
    expect(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').not.toContain('--override-post')
    fs.rmSync(path.join(prdtHome, 'run', 'override-watch', 'other-session-x.json'))
  }, T)

  test('run/ a link → the record is not written and the close says not checked', () => {
    const run = path.join(prdtHome, 'run'), moved = path.join(sb, 'run-real')
    fs.renameSync(run, moved); fs.symlinkSync(moved, run)
    try {
      ticket('T-104', { status: 'open' })
      turn('T-104')
      const before = fs.readFileSync(ovr(), 'utf8')
      expect(guard('Edit', { file_path: ovr(), old_string: before, new_string: before + '- link\n' })).toBe('')
      fs.writeFileSync(ovr(), before + '- link\n')
      expect(contextOf(close('T-104'))).toBe('[prdt effect check] close of T-104 not checked (machine override record: run/ is a link); '
        + 'it goes through. Check it after: `prdt tickets fmt T-104 --check`.')
    } finally {
      fs.unlinkSync(run); fs.renameSync(moved, run)
    }
  }, T)
})
