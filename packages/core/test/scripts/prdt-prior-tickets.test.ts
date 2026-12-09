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
 *
 * T-1771: the Bash path reads the ticket files the call CHANGED (a PreToolUse marker + `find -cnewer`), never
 * the command text; the tests run each command for real between the PreToolUse and PostToolUse payloads.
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
    env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', CLAUDE_PROJECT_DIR: project },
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

  // QA round 2: the payload's first 4096 bytes come by the read builtin, the rest by cat
  test('a payload past 4096 bytes (multibyte, a character split at the cut) prints the same line as a short one', () => {
    const f = ticket('T-14', { slug: 'long', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    const short = run(payload(f, { session_id: 'sess-long-1' })).out
    expect(short).toContain('[prdt fix history]')
    for (const n of [1300, 1340, 1341, 1342, 1343, 4097]) {
      const long = run(payload(f, { session_id: `sess-long-${n}`, tool_input: { file_path: f, content: '가'.repeat(n) } })).out
      expect(long).toBe(short)
    }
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

// T-1771: a Bash call is judged on the ticket files it changed — PreToolUse marks, the command runs for real
// (bash -c, cwd = the project), then PostToolUse (PostToolUseFailure on a non-zero exit) reads the change.
let tuN = 0
const hasRuby = spawnSync('ruby', ['-e', '0'], { encoding: 'utf-8' }).status === 0
function sh(cmd: string, sid: string, extra: Record<string, unknown> = {}): { out: string; pre: string; event: string } {
  const tool_use_id = `toolu_t1771_${++tuN}`
  const base = { session_id: sid, cwd: project, agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: cmd }, tool_use_id, ...extra }
  const pre = run({ hook_event_name: 'PreToolUse', ...base }).out
  const r = spawnSync('bash', ['-c', cmd], {
    cwd: project, encoding: 'utf-8', env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, GIT_CONFIG_NOSYSTEM: '1' },
    timeout: subprocessTimeout('cli'),
  })
  const event = r.status === 0 ? 'PostToolUse' : 'PostToolUseFailure'
  const out = run({ hook_event_name: event, ...base, tool_response: { stdout: r.stdout ?? '', stderr: r.stderr ?? '', interrupted: false } }).out
  return { out, pre, event }
}
const markerDir = () => path.join(prdtHome, 'run', 'prior-tickets', 'bash')
const relp = (f: string) => path.relative(project, f)

describe('T-1556 · T-1771 Bash write: the [prdt fix history] rows', () => {
  test('a Bash call that changes a ticket: the same [prdt fix history] line as a Write of that ticket', () => {
    const f = ticket('T-20', { slug: 'fmt-fh', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    const viaBash = sh(`printf '\\n' >> ${relp(f)}`, 'sess-b1')
    expect(viaBash.pre).toBe('')
    const ctx = context(viaBash.out)
    expect(ctx).toMatch(/^\[prdt fix history\] prior tickets on [^:]*prdt-foo-check\.sh[^:]*: /)
    expect(ctx).toContain('T-3 · foo-scope · done')
    expect(ctx).not.toContain('\n')
    // once per session: the Write of the same ticket in the same session prints nothing new
    expect(run(payload(f, { session_id: 'sess-b1' })).out).toBe('')
  })

  test('a new ticket file (the `prdt tickets new` shape) and product-prefixed ids are read', () => {
    const body = '---\nid: T-21\nslug: new-fh\ntype: decision\nstatus: open\nassignee: user\n---\n\n## problem\n\n`foo_subject` 가 문제다.\n'
    fs.writeFileSync(path.join(sandbox, 'T-21.src'), body)
    expect(context(sh(`cp ${path.join(sandbox, 'T-21.src')} docs/tickets/v1.0/T-21.md`, 'sess-b2').out)).toContain('T-2 · foo check 처음 · done')
    const g = ticket('T-RCH-020', { slug: 'pref-fmt', type: 'impl', status: 'open', assignee: 'developer' },
      '## problem\n\n`foo_subject` 가 id 위치로 주제를 정한다.')
    expect(context(sh(`echo >> ${relp(g)}`, 'sess-b5').out)).toContain('T-3 · foo-scope · done')
  })

  test('no output for a worker, a call that changes no ticket, or a call with no PreToolUse marker', () => {
    const f = ticket('T-22', { slug: 'quiet', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject`.')
    expect(sh(`echo x >> ${relp(f)}`, 'sess-b3', { agent_type: 'prdt-developer' }).out).toBe('')
    expect(sh(`echo "run prdt tickets fmt T-22 later"`, 'sess-b3').out).toBe('')
    // a PostToolUse whose PreToolUse never ran (hook installed mid-call): nothing, even after a write
    fs.appendFileSync(f, 'x\n')
    expect(run({ hook_event_name: 'PostToolUse', session_id: 'sess-b3', cwd: project, agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: `echo x >> ${relp(f)}` }, tool_use_id: 'toolu_never_marked', tool_response: {} }).out).toBe('')
  })

  test('a finished call marks its marker; the next PO Bash call deletes it; a worker\'s PreToolUse writes none', () => {
    sh('true', 'sess-b4')
    const f = ticket('T-25', { slug: 'mk', type: 'qa', status: 'open', assignee: 'qa' }, '## problem\n\n화면.')
    const id1 = `toolu_t1771_${tuN + 1}`
    sh(`echo x >> ${relp(f)}`, 'sess-b4')
    expect(fs.readFileSync(path.join(markerDir(), id1), 'utf-8')).toBe('x')
    sh('true', 'sess-b4')
    const id3 = `toolu_t1771_${tuN + 1}`
    sh(`echo x >> ${relp(f)}`, 'sess-b4', { agent_type: 'prdt-qa' })
    expect(fs.existsSync(path.join(markerDir(), id3))).toBe(false)
    expect(fs.readdirSync(markerDir())).toEqual([`toolu_t1771_${tuN - 1}`])
  })

  // QA round 2 (bd3a6131): Claude Code fires no PostToolUse(Failure) after a PreToolUse/permission deny — the
  // marker of such a call is never removed by its own Post; any later PO Bash Post sweeps the old ones
  test('20 denied calls leave markers; the next PO Bash call removes those over an hour old, keeps young ones', () => {
    const denied = (sid: string, n: number) => Array.from({ length: n }, (_, i) => {
      const id = `toolu_denied_${sid}_${i}`
      run({ hook_event_name: 'PreToolUse', session_id: sid, cwd: project, agent_type: 'prdt-po', tool_name: 'Bash',
        tool_input: { command: 'rm -rf /' }, tool_use_id: id })
      return path.join(markerDir(), id)
    })
    const old = denied('sess-d1', 20)
    for (const m of old) expect(fs.statSync(m).size).toBe(0)
    const t = new Date(Date.now() - 2 * 3600_000)
    for (const m of old) fs.utimesSync(m, t, t)
    const young = denied('sess-d2', 3)
    sh('true', 'sess-d3')
    for (const m of old) expect(fs.existsSync(m)).toBe(false)
    for (const m of young) expect(fs.existsSync(m)).toBe(true)
    // left: the 3 young denials (or calls still in flight) and the one finished call's marked marker
    expect(fs.readdirSync(markerDir()).length).toBe(4)
    for (const m of young) fs.rmSync(m)
  })

  test('a symlinked version folder under a ticket dir is read; a planted marker link is never written through', () => {
    const real = path.join(project, 'archive', 'tickets', 'v9')
    fs.mkdirSync(real, { recursive: true })
    const link = path.join(project, 'docs', 'tickets', 'vlink')
    fs.symlinkSync(real, link)
    try {
      const f = path.join(link, 'T-26.md')
      fs.writeFileSync(f, '---\nid: T-26\nslug: lk\ntype: impl\nstatus: open\nassignee: developer\n---\n\n## problem\n\n`foo_subject` 가 문제다.\n')
      expect(context(sh(`echo >> docs/tickets/vlink/T-26.md`, 'sess-l1').out)).toContain('T-3 · foo-scope · done')
    } finally { fs.rmSync(link); fs.rmSync(path.join(project, 'archive'), { recursive: true, force: true }) }
    // a link planted at the marker path: PreToolUse writes nothing through it
    const target = path.join(sandbox, 'marker-target')
    fs.mkdirSync(markerDir(), { recursive: true })
    fs.symlinkSync(target, path.join(markerDir(), 'toolu_planted'))
    run({ hook_event_name: 'PreToolUse', session_id: 'sess-l2', cwd: project, agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: 'true' }, tool_use_id: 'toolu_planted' })
    expect(fs.existsSync(target)).toBe(false)
    fs.rmSync(path.join(markerDir(), 'toolu_planted'))
  })

  // QA round 3 (6c255e89): Post's `find -H` followed a symlinked marker dir and deleted the link target's
  // marked (non-empty) and 60-min-old files; a FIFO at a marker name blocked Pre's `set -C; : >`
  const victimTree = () => {
    const victim = path.join(sandbox, 'victim')
    fs.mkdirSync(path.join(victim, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(victim, 'a.txt'), 'keep')
    fs.writeFileSync(path.join(victim, 'sub', 'b.txt'), 'keep')
    fs.writeFileSync(path.join(victim, 'empty.txt'), '')
    const t = new Date(Date.now() - 2 * 3600_000)
    for (const f of ['a.txt', 'sub/b.txt', 'empty.txt', 'sub']) fs.utimesSync(path.join(victim, f), t, t)
    return victim
  }
  const listTree = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).sort()
  const preAndPost = (sid: string) =>
    sh(`echo x >> ${relp(ticket('T-27', { slug: 'vt', type: 'impl', status: 'open', assignee: 'developer' }, '## problem\n\n`foo_subject`.'))}`, sid)

  test('a marker dir (or run/ parent) that is a symlink or not a directory: no marker, nothing deleted, silent', () => {
    const runDir = path.join(prdtHome, 'run')
    const saved = path.join(sandbox, 'run-saved')
    if (fs.existsSync(runDir)) fs.renameSync(runDir, saved)
    try {
      for (const plant of ['mdir-link', 'parent-link', 'mdir-file'] as const) {
        const victim = victimTree()
        fs.mkdirSync(path.join(runDir, 'prior-tickets'), { recursive: true })
        if (plant === 'mdir-link') fs.symlinkSync(victim, markerDir())
        if (plant === 'parent-link') {
          fs.rmSync(path.join(runDir, 'prior-tickets'), { recursive: true })
          fs.mkdirSync(path.join(victim, 'bash'))
          fs.symlinkSync(victim, path.join(runDir, 'prior-tickets'))
        }
        if (plant === 'mdir-file') fs.writeFileSync(markerDir(), '')
        const before2 = listTree(victim)
        const r = preAndPost(`sess-v-${plant}`)
        expect(r.pre).toBe('')
        expect(r.out).toBe('')
        expect(listTree(victim)).toEqual(before2)
        for (const f of ['a.txt', 'sub/b.txt']) expect(fs.readFileSync(path.join(victim, f), 'utf-8')).toBe('keep')
        fs.rmSync(runDir, { recursive: true, force: true })
        fs.rmSync(victim, { recursive: true, force: true })
      }
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true })
      if (fs.existsSync(saved)) fs.renameSync(saved, runDir)
    }
  })

  test('a FIFO at a marker name never blocks PreToolUse: it returns promptly and prints nothing', () => {
    fs.mkdirSync(markerDir(), { recursive: true })
    const fifo = path.join(markerDir(), 'toolu_fifo')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    try {
      const t0 = Date.now()
      const r = spawnSync('bash', [hook], {
        cwd: project, encoding: 'utf-8', timeout: 5000,
        input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sess-f1', cwd: project, agent_type: 'prdt-po',
          tool_name: 'Bash', tool_input: { command: 'true' }, tool_use_id: 'toolu_fifo' }),
        env: { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', CLAUDE_PROJECT_DIR: project },
      })
      expect(r.error).toBeUndefined()
      expect(r.status).toBe(0)
      expect(r.stdout).toBe('')
      expect(Date.now() - t0).toBeLessThan(5000)
      expect(fs.lstatSync(fifo).isFIFO()).toBe(true)
    } finally { fs.rmSync(fifo) }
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
    const first = context(sh(`echo >> ${relp(f)}`, sid).out)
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

// T-1771: QA grill of f3aaa315 — reading the command's shape misfired both ways. The Bash path is judged on the
// ticket files the call changed: every write shape QA listed carries the frame, every read carries nothing.
describe('T-1771 Bash call that changed a ticket file', () => {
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
  const BODY_ONLY = '[prdt moment ticket]\n## Skill\n- SKILL-LINE ticket body'
  const DONE_ONLY = '[prdt moment ticket]\n## Done\n- DONE-LINE close frame'
  const mdir = () => path.join(prdtHome, 'discipline', 'moments')
  beforeAll(() => {
    fs.mkdirSync(mdir(), { recursive: true }); fs.writeFileSync(path.join(mdir(), 'ticket.md'), BODY)
    // git mv needs the tickets in a work tree: a repo at docs/ (the code repo stays separate)
    for (const a of [['init', '-q', '-b', 'dev'], ['add', '-A'], ['commit', '-q', '-m', 'tickets']]) {
      execFileSync('git', ['-C', path.join(project, 'docs'), ...a], { env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' } })
    }
  })
  afterAll(() => {
    fs.rmSync(mdir(), { recursive: true, force: true })
    fs.rmSync(path.join(project, 'docs', '.git'), { recursive: true, force: true })
  })
  const sidN = (() => { let n = 0; return () => `sess-w${++n}` })()
  let n = 60
  const fresh = (fm: Record<string, string> = {}) => {
    const id = `T-${n++}`
    return { id, f: ticket(id, { slug: `w${id}`, type: 'qa', status: 'open', assignee: 'qa', ...fm }, '## problem\n\n화면.') }
  }
  const scratch = () => path.join(sandbox, 'scratch')
  const bash = (cmd: string, sid = sidN()) => sh(cmd, sid).out

  const SHAPES: Record<string, (f: string, id: string) => string> = {
    'python -c': (f) => `python3 -c "from pathlib import Path; p=Path('${relp(f)}'); p.write_text(p.read_text().replace('open','open'))"`,
    'python heredoc': (f) => `python3 - <<'EOF'\np = '${f}'\ns = open(p).read()\nopen(p, 'w').write(s)\nEOF`,
    'python rglob by id': (_f, id) => `python3 <<'EOF'\nfrom pathlib import Path\nfor t in ['${id}']:\n    p = next(Path('docs').rglob(t + '.md'))\n    p.write_text(p.read_text() + '\\n')\nEOF`,
    'sed -i (BSD)': (f) => `sed -i '' 's/^status: open/status: open/' ${relp(f)}`,
    'perl -pi': (f) => `perl -pi -e 's/x/y/' ${relp(f)}`,
    'perl -0pi': (f) => `perl -0pi -e 's/\\n\\z/\\n/' ${relp(f)}`,
    'cat >>': (f) => `cat >> ${relp(f)} <<'EOF'\n\n## log\n- 2026-12-09 PO: 닫음\nEOF`,
    'cat > heredoc': (f) => `cat <<EOF > '${f}'\n---\nid: x\ntype: qa\n---\nEOF`,
    'tee -a': (f) => `printf '%s\\n' '- line' | tee -a ${relp(f)} >/dev/null`,
    'printf >>': (f) => `printf -- '- 2026-12-09 PO: note\\n' >> ${relp(f)}`,
    'echo >> after cd': (f, id) => `cd ${path.dirname(relp(f))} && echo x >> ${id}.md`,
    'variable target': (f) => `F=${relp(f)}; echo x >> "$F"`,
    'xargs sed -i': (f) => `echo ${relp(f)} | xargs sed -i '' 's/x/x/'`,
    'find -exec sed -i': (_f, id) => `find docs -name ${id}.md -exec sed -i '' 's/x/x/' {} +`,
    'bash -c': (f) => `bash -c 'echo x >> ${relp(f)}'`,
    'mv tmp into place': (f) => `mkdir -p ${scratch()} && cp ${relp(f)} ${scratch()}/x.md && mv ${scratch()}/x.md ${relp(f)}`,
    'git mv': (f, id) => `git -C docs add -A && git -C docs mv ${path.relative(path.join(project, 'docs'), f)} tickets/v1.0/${id}-tmp.x && git -C docs mv tickets/v1.0/${id}-tmp.x ${path.relative(path.join(project, 'docs'), f)}`,
    ...(hasRuby ? { 'ruby -i': (f: string) => `ruby -i -pe 'sub(/x/, "x")' ${relp(f)}` } : {}),
  }
  for (const [shape, mk] of Object.entries(SHAPES)) {
    test(`${shape}: the same moment frame a Write of the ticket carries`, () => {
      const { id, f } = fresh()
      const ctx = context(bash(mk(f, id)))
      const viaWrite = context(run(payload(f, { session_id: sidN() })).out)
      expect(ctx).toBe(viaWrite)
      expect(ctx).toBe(BODY_ONLY)
    })
  }

  test('a read of a ticket, or a mention of one, carries nothing', () => {
    const { id, f } = fresh()
    fs.mkdirSync(scratch(), { recursive: true })
    const reads = [
      `cat ${relp(f)}`, `grep -n status ${relp(f)}`, `grep -c '>' ${relp(f)}`, `echo x '>' ${relp(f)}`, `echo "x > ${relp(f)}"`,
      `sed -n '1,10p' ${relp(f)}`, `head -5 "${f}"`, `cat ${relp(f)} > ${scratch()}/copy.md`,
      `cp ${relp(f)} ${relp(f)}.bak`, `cp ${relp(f)} ${scratch()}/copy.md`, `diff ${relp(f)} ${scratch()}/copy.md; true`,
      `python3 -c "print(open('${relp(f)}').read())"`, `python3 -c "open('${scratch()}/o.md','w').write(open('${relp(f)}').read())"`,
      `perl -ne 'print if /status/' ${relp(f)}`, `echo "sed -i ${relp(f)} later; status: done ${id}"`,
      `ls docs/tickets && wc -l ${relp(f)}`, `grep -c x ${relp(f)} 2>/dev/null >/dev/null; true`,
    ]
    for (const cmd of reads) expect(bash(cmd), cmd).toBe('')
  })

  test('a close (sed to status: done) adds the Done section, once per ticket per session', () => {
    const sid = sidN()
    const { f } = fresh()
    const close = `sed -i '' 's/^status: open$/status: done/' ${relp(f)}`
    const first = context(bash(close, sid))
    expect(first).toBe(BODY_ONLY + '\n\n## Done\n- DONE-LINE close frame')
    // the same close again in the session (the file is rewritten, still done): nothing
    expect(bash(`sed -i '' 's/x/x/' ${relp(f)}`, sid)).toBe('')
    // python close of another ticket in the same session: Done alone
    const g = fresh().f
    const second = context(bash(`python3 -c "import pathlib; p=pathlib.Path('${g}'); p.write_text(p.read_text().replace('status: open', 'status: done'))"`, sid))
    expect(second).toBe(DONE_ONLY)
  })

  test('a two-file command closing the SECOND file still carries Done; the body rides once', () => {
    const sid = sidN()
    const a = fresh(), b = fresh()
    const ctx = context(bash(`echo x >> ${relp(a.f)} && sed -i '' 's/^status: open$/status: done/' ${relp(b.f)}`, sid))
    expect(ctx).toBe(BODY_ONLY + '\n\n## Done\n- DONE-LINE close frame')
    // two closes in one call: Done once, both marked
    const c = fresh(), d = fresh()
    expect(context(bash(`sed -i '' 's/^status: open$/status: done/' ${relp(c.f)} ${relp(d.f)}`, sid))).toBe(DONE_ONLY)
    expect(bash(`echo x >> ${relp(d.f)}`, sid)).toBe('')
  })

  test('a rename of a done ticket (git mv) carries the body, never Done', () => {
    const { id, f } = fresh({ status: 'done' })
    const rel = path.relative(path.join(project, 'docs'), f)
    const ctx = context(bash(`git -C docs add -A && git -C docs mv ${rel} tickets/v1.0/${id}-x.tmp && git -C docs mv tickets/v1.0/${id}-x.tmp ${rel}`))
    expect(ctx).toBe(BODY_ONLY)
  })

  test('a call that writes and then exits non-zero: PostToolUseFailure carries the same frame', () => {
    const { f } = fresh()
    const r = sh(`echo x >> ${relp(f)}; false`, sidN())
    expect(r.event).toBe('PostToolUseFailure')
    const o = JSON.parse(r.out).hookSpecificOutput
    expect(o.hookEventName).toBe('PostToolUseFailure')
    expect(o.additionalContext).toBe(BODY_ONLY)
  })

  test('once per session across paths: a Bash write after a Write carries no second body', () => {
    const sid = sidN()
    const { f } = fresh()
    expect(context(run(payload(f, { session_id: sid })).out)).toContain('SKILL-LINE')
    expect(bash(`echo x >> ${relp(f)}`, sid)).toBe('')
  })

  test('a worker session and a non-ticket file stay silent', () => {
    const { f } = fresh()
    expect(sh(`echo x >> ${relp(f)}`, sidN(), { agent_type: 'prdt-developer' }).out).toBe('')
    fs.mkdirSync(path.join(project, 'docs', 'cases'), { recursive: true })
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

