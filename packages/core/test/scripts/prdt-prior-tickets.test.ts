/**
 * T-1471 — prior tickets at ticket-write time. After the PO writes or edits a
 * `type: impl|decision` ticket, prdt-prior-tickets.sh (PostToolUse
 * Write|Edit|MultiEdit) lists the other tickets that touched the same file,
 * hook or feature the ticket names: ticket bodies that name the same anchor,
 * tickets whose id is in a commit subject that changed the anchor file, and
 * tickets that cite such a commit's hash. Every subprocess runs with a sandbox
 * HOME + PRDT_HOME and an explicit cwd.
 *
 * T-1556 (T-1207 M6): the same hook is registered for Bash too — a completed
 * `prdt tickets new|fmt` lists the same `[prdt fix history]` rows — and, with
 * discipline/moments/ticket.md installed, carries the ticket moment frame
 * (body once per session, `## Done` on a close write).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const HOOK_SRC = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-prior-tickets.sh')

let sandbox: string
let home: string
let prdtHome: string
let hook: string
let project: string
let code: string
let fixHash: string

function git(args: string[]): string {
  return execFileSync('git', ['-C', code, ...args], {
    encoding: 'utf-8',
    env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
}

function ticket(id: string, fm: Record<string, string>, body: string): string {
  const p = path.join(project, 'docs', 'tickets', 'v1.0', `${id}.md`)
  const head = Object.entries({ id, ...fm }).map(([k, v]) => `${k}: ${v}`).join('\n')
  fs.writeFileSync(p, `---\n${head}\n---\n\n${body}\n`, 'utf-8')
  return p
}

beforeAll(() => {
  sandbox = fs.realpathSync(tmpDir('prdt-t1471-'))
  home = path.join(sandbox, 'home')
  prdtHome = path.join(home, '.prdt')
  for (const d of ['bin', 'hooks']) fs.mkdirSync(path.join(prdtHome, d), { recursive: true })
  copyPrdtCli(PRDT_CLI, path.join(prdtHome, 'bin', 'prdt'))
  fs.copyFileSync(path.join(CORE_ROOT, 'scripts', 'prdt-messages.json'), path.join(prdtHome, 'bin', 'prdt-messages.json'))
  hook = path.join(prdtHome, 'hooks', 'prdt-prior-tickets.sh')
  fs.copyFileSync(HOOK_SRC, hook)
  fs.chmodSync(hook, 0o755)
  fs.copyFileSync(path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-session-start.sh'), path.join(prdtHome, 'hooks', 'prdt-session-start.sh'))
  fs.chmodSync(path.join(prdtHome, 'hooks', 'prdt-session-start.sh'), 0o755)
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(prdtHome, 'discipline'), { recursive: true })
  // the repo's canonical moments/ is removed: the fix-history rows are pinned on
  // their own; the moment frame is driven by the fixture the moment block installs
  fs.rmSync(path.join(prdtHome, 'discipline', 'moments'), { recursive: true, force: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(prdtHome, 'doctrine.md'))

  project = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(project, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(project, '.prdt', 'config.json'), '{"slug":"proj","code":{"dir":"code"}}\n')
  fs.writeFileSync(path.join(project, '.prdt', 'po-state.json'), '{}\n')   // the CLI's project marker
  fs.mkdirSync(path.join(project, 'docs', 'tickets', 'v1.0'), { recursive: true })

  // The code repo: one hook file whose history names two tickets.
  code = path.join(project, 'code')
  const hookFile = path.join(code, 'scripts', 'hooks', 'prdt-foo-check.sh')
  fs.mkdirSync(path.dirname(hookFile), { recursive: true })
  git(['init', '-q', '-b', 'dev'])
  fs.writeFileSync(hookFile, 'def foo_subject(lines):\n    return "[prdt foo check]"\n')
  fs.writeFileSync(path.join(code, 'other.py'), 'def unrelated_thing():\n    pass\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'feat: foo check (T-2)'])
  fs.appendFileSync(hookFile, '# narrowed\n')
  git(['commit', '-q', '-am', 'fix: foo check scope (T-3)'])
  fixHash = git(['rev-parse', '--short=8', 'HEAD'])
  fs.appendFileSync(path.join(code, 'other.py'), '# x\n')
  git(['commit', '-q', '-am', 'chore: other (T-5)'])

  ticket('T-2', { slug: 'foo-check', title: 'foo check 처음', type: 'impl', status: 'done', assignee: 'developer' }, '## problem\n\n점검을 만든다.')
  ticket('T-3', { slug: 'foo-scope', type: 'impl', status: 'done', assignee: 'developer' }, '## problem\n\n범위를 좁힌다.')
  ticket('T-4', { slug: 'foo-structural', title: '서식에 기댄 고침', type: 'impl', status: 'dropped', assignee: 'developer' },
    `## problem\n\nT-3 (commit ${fixHash}) 가 범위를 좁혔지만 서식에 기댄다.`)
  ticket('T-6', { slug: 'names-file', title: '파일을 이름으로 적은 티켓', type: 'impl', status: 'open', assignee: 'developer' },
    '## problem\n\n`prdt-foo-check.sh` 의 문구.')
  ticket('T-5', { slug: 'other', title: '관계없는 티켓', type: 'impl', status: 'done', assignee: 'developer' }, '## problem\n\n`other.py` 정리.')
})

afterAll(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

function run(payload: object): { out: string; code: number } {
  const r = spawnSync('bash', [hook], {
    cwd: project, encoding: 'utf-8', input: JSON.stringify(payload),
    env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1' },
    timeout: subprocessTimeout('hook'),
  })
  return { out: r.stdout ?? '', code: r.status ?? -1 }
}

function payload(file: string, extra: Record<string, unknown> = {}): object {
  return {
    hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: project, agent_type: 'prdt-po',
    tool_name: 'Write', tool_input: { file_path: file, content: '' }, tool_response: {}, ...extra,
  }
}

function context(out: string): string {
  return JSON.parse(out).hookSpecificOutput.additionalContext as string
}

describe('prdt-prior-tickets.sh', () => {
  test('a PO decision ticket naming a symbol lists every ticket that touched its file, once per session', () => {
    const f = ticket('T-10', { slug: 'foo-decision', type: 'decision', status: 'open', assignee: 'user' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    const r = run(payload(f))
    expect(r.code).toBe(0)
    const ctx = context(r.out)
    // git log subjects (T-2, T-3), the cited commit (T-4), the body naming the file (T-6)
    expect(ctx).toContain('T-2 · foo check 처음 · done')
    expect(ctx).toContain('T-3 · foo-scope · done')
    expect(ctx).toContain('T-4 · 서식에 기댄 고침 · dropped')
    expect(ctx).toContain('T-6 · 파일을 이름으로 적은 티켓 · open')
    expect(ctx).not.toContain('T-5')
    expect(ctx).not.toMatch(/T-10 ·/)
    // T-1472 wording (T-1473 = A), one line: names, then `; `-joined rows, then the Triage clause
    expect(ctx).toMatch(/^\[prdt fix history\] prior tickets on [^:]*prdt-foo-check\.sh[^:]*: /)
    expect(ctx).toMatch(/\. If 2\+ fixed this same defect → Triage: fix the assumption they share\.$/)
    expect(ctx).not.toContain('\n')
    // the same ticket edited again in the same session: nothing new to show
    expect(run(payload(f, { tool_name: 'Edit', tool_input: { file_path: f, old_string: 'a', new_string: 'b' } })).out).toBe('')
    // another session sees it again
    expect(context(run(payload(f, { session_id: 'sess-2' })).out)).toContain('T-2 · ')
  })

  test('a hook tag names the file that prints it', () => {
    const f = ticket('T-11', { slug: 'tag', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`[prdt foo check]` 가 오탐한다.')
    const ctx = context(run(payload(f)).out)
    expect(ctx).toContain('T-3 · ')
    expect(ctx).not.toContain('T-5')
  })

  test('nothing is printed when no prior ticket matches', () => {
    const f = ticket('T-12', { slug: 'none', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n화면 문구를 바꾼다. `missing_symbol_x` 는 어디에도 없다.')
    expect(run(payload(f)).out).toBe('')
  })

  test('a worker session prints nothing', () => {
    const f = ticket('T-13', { slug: 'worker', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 를 고친다.')
    for (const agent of ['prdt-developer', 'prdt-qa', 'prdt-designer']) {
      expect(run(payload(f, { agent_type: agent })).out, agent).toBe('')
    }
    const plain = payload(f) as Record<string, unknown>
    delete plain.agent_type
    expect(run(plain).out).toBe('')
  })

  test('only impl and decision tickets are checked', () => {
    const f = ticket('T-14', { slug: 'qa', type: 'qa', status: 'open', assignee: 'qa' },
      '## problem\n\n`foo_subject` 를 본다.')
    expect(run(payload(f)).out).toBe('')
  })

  test('`prdt tickets prior <id>` prints the same rows', () => {
    const r = spawnSync('python3', [PRDT_CLI, 'tickets', 'prior', 'T-10'], {
      cwd: project, encoding: 'utf-8', env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1' },
      timeout: subprocessTimeout('cli'),
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('- T-4 · 서식에 기댄 고침 · dropped')
    expect(r.stdout).not.toContain('T-5')
  })
})

function bashPayload(command: string, stdout: string, extra: Record<string, unknown> = {}): object {
  return {
    hook_event_name: 'PostToolUse', session_id: 'sess-b1', cwd: project, agent_type: 'prdt-po',
    tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '', interrupted: false }, ...extra,
  }
}

describe('T-1556 Bash `prdt tickets new|fmt`', () => {
  test('fmt names a ticket id: the same [prdt fix history] line as a Write of that ticket', () => {
    const f = ticket('T-20', { slug: 'fmt-fh', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    const viaBash = run(bashPayload('prdt tickets fmt T-20', 'T-20: already formatted\n'))
    const viaWrite = run(payload(f, { session_id: 'sess-b1' }))
    expect(viaBash.code).toBe(0)
    const ctx = context(viaBash.out)
    expect(ctx).toMatch(/^\[prdt fix history\] prior tickets on [^:]*prdt-foo-check\.sh[^:]*: /)
    expect(ctx).toContain('T-3 · foo-scope · done')
    expect(ctx).not.toContain('\n')
    // once per session: the Write of the same ticket in the same session prints nothing new
    expect(viaWrite.out).toBe('')
  })

  test('new names its ticket in the printed link; the path form of the command works too', () => {
    const f = ticket('T-21', { slug: 'new-fh', type: 'decision', status: 'open', assignee: 'user' },
      '## problem\n\n`foo_subject` 가 문제다.')
    const out = `[T-21](file://${f})\n`
    const r = run(bashPayload('cd /x && ~/.prdt/bin/prdt tickets new --type decision --slug new-fh', out, { session_id: 'sess-b2' }))
    expect(context(r.out)).toContain('T-2 · foo check 처음 · done')
  })

  // T-1588: a product-prefixed id `T-<PREFIX>-<n>` (T-1298) is read like `T-NNN` (QA d-v117-t1587-qa1: silent before).
  test('product-prefixed ids: fmt argument and new link both read', () => {
    ticket('T-RCH-020', { slug: 'pref-fmt', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    const viaFmt = run(bashPayload('prdt tickets fmt T-RCH-020', 'T-RCH-020: already formatted\n', { session_id: 'sess-b5' }))
    expect(context(viaFmt.out)).toContain('T-3 · foo-scope · done')
    const f = ticket('T-RCH-021', { slug: 'pref-new', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 문제다.')
    const viaNew = run(bashPayload('prdt tickets new --product arc --type impl --slug pref-new',
      `[T-RCH-021](file://${f})\n`, { session_id: 'sess-b6' }))
    expect(context(viaNew.out)).toContain('T-3 · foo-scope · done')
  })

  test('no output for a worker, a dry run, --check, other prdt commands, or an unknown id', () => {
    ticket('T-22', { slug: 'quiet', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject`.')
    const q = (cmd: string, extra: Record<string, unknown> = {}) =>
      run(bashPayload(cmd, 'T-22: ok\n', { session_id: 'sess-b3', ...extra })).out
    expect(q('prdt tickets fmt T-22', { agent_type: 'prdt-developer' })).toBe('')
    expect(q('prdt tickets fmt T-22 --check')).toBe('')
    expect(q('prdt tickets fmt T-22 --dry-run')).toBe('')
    expect(q('prdt tickets prior T-22')).toBe('')
    expect(q('prdt tickets --status open')).toBe('')
    expect(q('prdt tickets fmt T-9999')).toBe('')
    expect(q('git log -- tickets/new')).toBe('')
  })
})

describe('T-1556 Bash command filter', () => {
  const q = (cmd: string, out = 'T-23: ok\n') => run(bashPayload(cmd, out, { session_id: 'sess-f' + Math.random() })).out
  beforeAll(() => {
    ticket('T-23', { slug: 'filt', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject`.')
  })

  test('--dry / --chec are not spellings the CLI accepts (allow_abbrev=False): the call exits 2 and writes nothing, so the hook never sees a completed write', () => {
    const cli = path.join(__dirname, '..', '..', 'scripts', 'prdt_cli.py')
    for (const flag of ['--dry', '--chec']) {
      const r = spawnSync('python3', [cli, 'tickets', 'fmt', 'T-23', flag], { encoding: 'utf8', cwd: project })
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/unrecognized arguments/)
    }
    // full spellings still parse (exit is the CLI's own judgment, never an argparse error)
    const ok = spawnSync('python3', [cli, 'tickets', 'fmt', 'T-23', '--check'], { encoding: 'utf8', cwd: project })
    expect(ok.stderr).not.toMatch(/unrecognized arguments/)
    // the hook still treats the exact flags as no write
    expect(q('prdt tickets fmt T-23 --dry-run')).toBe('')
    expect(q('prdt tickets fmt T-23 --check')).toBe('')
  })

  test('text that only mentions the command (echo, commit message, heredoc) prints nothing', () => {
    expect(q('echo "run prdt tickets fmt T-23 later"')).toBe('')
    expect(q("git commit -m 'docs: prdt tickets fmt T-23'")).toBe('')
    expect(q('cat <<EOF\nprdt tickets fmt T-23\nEOF')).toBe('')
    expect(q('git commit -m "$(cat <<\'EOF\'\nfix: prdt tickets fmt T-23\nEOF\n)"')).toBe('')
  })

  test('command positions still fire: after cd &&, by path, behind env assignment', () => {
    expect(context(q('cd /x && prdt tickets fmt T-23'))).toContain('[prdt fix history]')
    expect(context(q('~/.prdt/bin/prdt tickets fmt T-23'))).toContain('[prdt fix history]')
    expect(context(q('FOO=1 prdt tickets fmt T-23'))).toContain('[prdt fix history]')
  })

  test('a real write whose --title value mentions --check still prints', () => {
    const f = ticket('T-24', { slug: 'titled', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject`.')
    const out = `[T-24](file://${f})\n`
    expect(context(q("prdt tickets new --type impl --slug titled --title 'drop --check flag'", out))).toContain('[prdt fix history]')
  })
})

describe('T-1556 ticket moment', () => {
  const BODY = `---
moment: ticket
persona: po
event: PostToolUse
hook: prdt-prior-tickets.sh
fires_on: "Write/Edit tickets · Bash prdt tickets new|fmt"
hot_for: {shared: [po]}
---
## Shared
- SHARED-LINE already at session start

## Skill
- SKILL-LINE ticket body

## Done
- DONE-LINE close frame
`
  const mdir = () => path.join(prdtHome, 'discipline', 'moments')
  const install = () => { fs.mkdirSync(mdir(), { recursive: true }); fs.writeFileSync(path.join(mdir(), 'ticket.md'), BODY) }
  const uninstall = () => fs.rmSync(mdir(), { recursive: true, force: true })
  const marks = (sid: string) => path.join(prdtHome, 'run', 'moments', sid)
  const sidN = (() => { let n = 0; return () => `sess-m${++n}` })()

  test('with no moment file: Write/Edit output is exactly the fix-history line, nothing more', () => {
    uninstall()
    const f = ticket('T-30', { slug: 'plain', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject` 를 본다.')
    const ctx = context(run(payload(f, { session_id: sidN() })).out)
    expect(ctx).toMatch(/^\[prdt fix history\] .*Triage: fix the assumption they share\.$/)
    expect(ctx).not.toContain('moment')
  })

  test('first ticket write of a session carries the body once; a Bash write and a second write do not repeat it', () => {
    install()
    const sid = sidN()
    const f = ticket('T-31', { slug: 'mom', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject` 를 본다.')
    const first = context(run(bashPayload('prdt tickets fmt T-31', 'T-31: already formatted\n', { session_id: sid })).out)
    expect(first).toContain('[prdt fix history]')
    expect(first).toContain('[prdt moment ticket]')
    expect(first).toContain('SKILL-LINE ticket body')
    expect(first).not.toContain('SHARED-LINE')   // hot for po: already in its session start
    expect(first).not.toContain('DONE-LINE')     // not a close write
    expect(fs.existsSync(path.join(marks(sid), 'ticket'))).toBe(true)
    // the same session again, by any path: no body
    const again = run(payload(f, { session_id: sid })).out
    expect(again).toBe('')
    // another session gets it again
    expect(context(run(payload(f, { session_id: sidN() })).out)).toContain('SKILL-LINE ticket body')
  })

  test('a ticket with no prior rows still carries the moment body', () => {
    install()
    const f = ticket('T-32', { slug: 'norows', type: 'qa', status: 'open', assignee: 'qa' }, '## problem\n\n화면.')
    const ctx = context(run(payload(f, { session_id: sidN() })).out)
    expect(ctx).not.toContain('[prdt fix history]')
    expect(ctx).toContain('SKILL-LINE ticket body')
  })

  test('a close write adds the Done section, once per ticket per session', () => {
    install()
    const sid = sidN()
    const f = ticket('T-33', { slug: 'close', type: 'qa', status: 'done', assignee: 'qa' }, '## problem\n\n화면.')
    const closeWrite = (extra = {}) => payload(f, { session_id: sid, tool_input: { file_path: f, content: 'status: done\n' }, ...extra })
    const first = context(run(closeWrite()).out)
    expect(first).toContain('SKILL-LINE ticket body')
    expect(first).toContain('DONE-LINE close frame')
    // the same ticket closed again in the session: neither part repeats
    expect(run(closeWrite()).out).toBe('')
    // body already marked, a different ticket's close still gets Done alone
    const g = ticket('T-34', { slug: 'close2', type: 'qa', status: 'done', assignee: 'qa' }, '## problem\n\n화면.')
    const second = context(run(payload(g, { session_id: sid, tool_input: { file_path: g, content: 'status: done\n' } })).out)
    expect(second).toContain('DONE-LINE close frame')
    expect(second).not.toContain('SKILL-LINE')
  })

  test('parallel first writes in one session fire the body exactly once', () => {
    install()
    const sid = sidN()
    const files = [40, 41, 42, 43].map((n) => ticket(`T-${n}`, { slug: `par${n}`, type: 'qa', status: 'open', assignee: 'qa' }, '## problem\n\n화면.'))
    const runs = files.map((f) => new Promise<string>((resolve) => {
      const c = spawn('bash', [hook], { cwd: project, env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1' } })
      let out = ''
      c.stdout.on('data', (d: Buffer) => { out += d })
      c.on('close', () => resolve(out))
      c.stdin.end(JSON.stringify(payload(f, { session_id: sid })))
    }))
    return Promise.all(runs).then((outs) => {
      expect(outs.filter((o) => o.includes('SKILL-LINE ticket body')).length).toBe(1)
    })
  })

  test('any failure in the moment code falls back to today\'s output', () => {
    install()
    const f = ticket('T-35', { slug: 'fault', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject` 를 본다.')
    // a moment file the registry rejects (no frontmatter) → the history line alone
    fs.writeFileSync(path.join(mdir(), 'ticket.md'), '## Skill\n- SKILL-LINE broken\n')
    const sid = sidN()
    const ctx = context(run(payload(f, { session_id: sid })).out)
    expect(ctx).toMatch(/^\[prdt fix history\] /)
    expect(ctx).not.toContain('SKILL-LINE')
    expect(fs.existsSync(path.join(marks(sid), 'ticket'))).toBe(false)
    // the plan itself failing (session-start hook faulted) → the same
    install()
    const r = spawnSync('bash', [hook], {
      cwd: project, encoding: 'utf-8', input: JSON.stringify(payload(f, { session_id: sidN() })),
      env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', PRDT_TEST_MOMENT_FAULT: '1' }, timeout: subprocessTimeout('hook'),
    })
    expect(context(r.stdout)).toMatch(/^\[prdt fix history\] .*share\.$/)
    uninstall()
  })
})

// T-1771: QA (T-1767 replays) — the PO wrote and closed tickets through Bash (python · sed -i · cat >>) and
// the ticket moment frame never arrived. Each write shape now carries it; a read of a ticket carries nothing.
describe('T-1771 Bash write of a ticket file by hand', () => {
  const BODY = `---
moment: ticket
persona: po
event: PostToolUse
hook: prdt-prior-tickets.sh
fires_on: "Write/Edit tickets · Bash"
hot_for: {shared: [po]}
---
## Shared
- SHARED-LINE already at session start

## Skill
- SKILL-LINE ticket body

## Done
- DONE-LINE close frame
`
  const mdir = () => path.join(prdtHome, 'discipline', 'moments')
  beforeAll(() => { fs.mkdirSync(mdir(), { recursive: true }); fs.writeFileSync(path.join(mdir(), 'ticket.md'), BODY) })
  afterAll(() => fs.rmSync(mdir(), { recursive: true, force: true }))
  const sidN = (() => { let n = 0; return () => `sess-w${++n}` })()
  let n = 60
  const fresh = (fm: Record<string, string> = {}) => {
    const id = `T-${n++}`
    return { id, f: ticket(id, { slug: `w${id}`, type: 'qa', status: 'open', assignee: 'qa', ...fm }, '## problem\n\n화면.') }
  }
  const rel = (f: string) => path.relative(project, f)
  const bash = (cmd: string, sid = sidN()) => run(bashPayload(cmd, '', { session_id: sid })).out

  const SHAPES: Record<string, (f: string, id: string) => string> = {
    'python -c': (f) => `python3 -c "from pathlib import Path; p=Path('${rel(f)}'); p.write_text(p.read_text().replace('open','done'))"`,
    'python heredoc': (f) => `python3 - <<'EOF'\nimport re\np = '${f}'\ns = open(p).read()\nopen(p, 'w').write(s)\nEOF`,
    'python heredoc, id only': (_f, id) => `python3 <<'EOF'\nfrom pathlib import Path\nfor t in ['${id}']:\n    p = next(Path('docs/tickets').rglob(t + '.md'))\n    p.write_text(p.read_text())\nEOF`,
    'sed -i (BSD)': (f) => `sed -i '' 's/^status: open/status: open/' ${rel(f)}`,
    'sed -i (GNU)': (f) => `sed -i -e 's/x/y/' "${f}"`,
    'perl -pi': (f) => `perl -pi -e 's/x/y/' ${rel(f)}`,
    'cat >>': (f) => `cat >> ${rel(f)} <<'EOF'\n\n## log\n- 2026-12-09 PO: 닫음\nEOF`,
    'cat > heredoc': (f) => `cat <<EOF > '${f}'\n---\nid: x\n---\nEOF`,
    'tee -a': (f) => `printf '%s\\n' '- line' | tee -a ${rel(f)} >/dev/null`,
    'printf >>': (f) => `printf -- '- 2026-12-09 PO: note\\n' >> ${rel(f)}`,
    'echo > after cd': (f, id) => `cd ${path.dirname(rel(f))} && echo x >> ${id}.md`,
    'mv tmp into place': (f) => `cp ${rel(f)} /tmp/x.md && mv /tmp/x.md ${rel(f)}`,
  }
  for (const [shape, mk] of Object.entries(SHAPES)) {
    test(`${shape}: the same moment frame a Write of the ticket carries`, () => {
      const { id, f } = fresh()
      const ctx = context(bash(mk(f, id)))
      const viaWrite = context(run(payload(f, { session_id: sidN() })).out)
      expect(ctx).toBe(viaWrite)
      expect(ctx).toBe('[prdt moment ticket]\n## Skill\n- SKILL-LINE ticket body')
    })
  }

  test('a read of a ticket, or a mention of one, carries nothing', () => {
    const { id, f } = fresh()
    const reads = [
      `cat ${rel(f)}`, `grep -n status ${rel(f)}`, `sed -n '1,10p' ${rel(f)}`, `head -5 "${f}"`,
      `cat ${rel(f)} > /tmp/copy.md`, `cp ${rel(f)} /tmp/copy.md`, `diff ${rel(f)} /tmp/copy.md`,
      `python3 -c "print(open('${rel(f)}').read())"`, `echo "edit ${rel(f)} > later"`,
      `git commit -m "docs: close ${id} (sed -i ${rel(f)})"`, `ls docs/tickets && wc -l ${rel(f)}`,
      `grep -c x ${rel(f)} 2>/dev/null >/dev/null`,
    ]
    for (const cmd of reads) expect(bash(cmd), cmd).toBe('')
  })

  test('an interpreter naming a ticket file it did not just write carries nothing (mtime check)', () => {
    const { f } = fresh()
    const old = new Date(Date.now() - 3600_000)
    fs.utimesSync(f, old, old)
    expect(bash(`python3 -c "open('/tmp/o.md','w').write(open('${rel(f)}').read())"`)).toBe('')
  })

  test('a Bash close (sed to status: done) adds the Done section, once per ticket per session', () => {
    const sid = sidN()
    const { f } = fresh({ status: 'done' })
    const close = `sed -i '' 's/^status: open$/status: done/' ${rel(f)}`
    const first = context(bash(close, sid))
    expect(first).toContain('SKILL-LINE ticket body')
    expect(first).toContain('DONE-LINE close frame')
    expect(bash(close, sid)).toBe('')
    // python close of another ticket in the same session: Done alone
    const g = fresh({ status: 'done' }).f
    const second = context(bash(`python3 -c "import pathlib; p=pathlib.Path('${g}'); p.write_text(p.read_text().replace('status: open', 'status: done'))"`, sid))
    expect(second).toBe('[prdt moment ticket]\n## Done\n- DONE-LINE close frame')
  })

  test('once per session across paths: a Bash write after a Write carries no second body', () => {
    const sid = sidN()
    const { f } = fresh()
    expect(context(run(payload(f, { session_id: sid })).out)).toContain('SKILL-LINE')
    expect(bash(`echo x >> ${rel(f)}`, sid)).toBe('')
  })

  test('a worker session and a non-ticket file stay silent', () => {
    const { f } = fresh()
    expect(run(bashPayload(`echo x >> ${rel(f)}`, '', { session_id: sidN(), agent_type: 'prdt-developer' })).out).toBe('')
    fs.mkdirSync(path.join(project, 'docs', 'cases'), { recursive: true })
    fs.writeFileSync(path.join(project, 'docs', 'cases', 'T-999.md'), 'x\n')
    expect(bash('echo x >> docs/cases/T-999.md')).toBe('')
  })
})

// (3) of T-1556: with no moment file, a Write/Edit payload prints exactly what dev bcdb4229 printed.
const BASE_REF = 'bcdb4229'
function baseFile(rel: string): string | null {
  try { return execFileSync('git', ['-C', CORE_ROOT, 'show', `${BASE_REF}:packages/core/${rel}`], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }) }
  catch { return null }
}
describe('T-1556 Write/Edit output without moment files is byte-identical to dev bcdb4229', () => {
  const baseHook = baseFile('scripts/hooks/prdt-prior-tickets.sh')
  test.skipIf(baseHook === null)('same bytes for the same payloads', () => {
    const baseHome = path.join(sandbox, 'base-home')
    const basePrdt = path.join(baseHome, '.prdt')
    fs.mkdirSync(path.join(basePrdt, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(basePrdt, 'hooks'), { recursive: true })
    for (const rel of ['scripts/prdt', 'scripts/prdt_cli.py', 'scripts/prdt_lanes.py', 'scripts/prdt_safe_fs.py', 'scripts/prdt-messages.json']) {
      const body = baseFile(rel)
      if (body !== null) fs.writeFileSync(path.join(basePrdt, 'bin', path.basename(rel)), body)
    }
    fs.chmodSync(path.join(basePrdt, 'bin', 'prdt'), 0o755)
    const bh = path.join(basePrdt, 'hooks', 'prdt-prior-tickets.sh')
    fs.writeFileSync(bh, baseHook!); fs.chmodSync(bh, 0o755)
    fs.rmSync(path.join(prdtHome, 'discipline', 'moments'), { recursive: true, force: true })
    const runBase = (pl: object) => spawnSync('bash', [bh], {
      cwd: project, encoding: 'utf-8', input: JSON.stringify(pl),
      env: { ...process.env, HOME: baseHome, PRDT_HOME: basePrdt, CI: '1' }, timeout: subprocessTimeout('hook'),
    }).stdout ?? ''
    const withRows = ticket('T-50', { slug: 'id1', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject` 를 고친다.')
    const noRows = ticket('T-51', { slug: 'id2', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n화면.')
    const qaT = ticket('T-52', { slug: 'id3', type: 'qa', status: 'open', assignee: 'qa' }, '## problem\n\n`foo_subject`.')
    const cases: object[] = [
      payload(withRows, { session_id: 'sess-id1' }),
      payload(withRows, { session_id: 'sess-id1' }),   // the repeat in one session
      payload(withRows, { session_id: 'sess-id1', tool_name: 'Edit', tool_input: { file_path: withRows, old_string: 'a', new_string: 'b' } }),
      payload(noRows, { session_id: 'sess-id1' }),
      payload(qaT, { session_id: 'sess-id1' }),
      payload(path.join(project, 'README.md'), { session_id: 'sess-id1', tool_input: { file_path: path.join(project, 'README.md') } }),
      payload(withRows, { session_id: 'sess-id2', agent_type: 'prdt-developer' }),
    ]
    cases.forEach((c, i) => { const n = run(c).out; expect(n, `case ${i}`).toBe(runBase(c)) })
    expect(run(cases[0]).out).toBe('')   // (the repeat) — and the first call printed something above
    expect(runBase(payload(withRows, { session_id: 'sess-id9' }))).not.toBe('')
  })
})

