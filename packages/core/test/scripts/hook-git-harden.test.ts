/**
 * hook-git-harden.test.ts — T-1693 (dev2, QA d-v117-t1693-qa1): every git run reachable from the two hooks that
 * read the code repo — prdt-prior-tickets.sh (`tickets prior --hook`: prior rows + effect notices) and
 * prdt-worktree-guard.sh (a close Write → `tickets effect-check --gate`) — ignores what the repo's own config
 * plants: `core.fsmonitor`, `core.hooksPath`, a `.gitattributes` textconv driver, `filter.<x>.clean|smudge` on a
 * tracked file with an uncommitted change, and `log.showSignature=true` + `gpg.program` / `gpg.ssh.program` on
 * signed commits that name the ticket.
 *
 * WHY: both hooks run outside any sandbox; a session that can write the code repo's `.git/config` could have them
 * run its command. The first fix hardened one module (effect_check) and the in-process tests could not see the
 * other module (`tickets_prior._prior_git`) the same hook reaches; so this file spawns the REAL hooks and records
 * every git spawn through a PATH shim (argv logger). Each argv must carry the shared hardening flags.
 *
 * One scratch project built once for the file. A control row first shows every planted knob DOES run under plain
 * git, so "no marker" is never a knob that simply was not live.
 */

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeAll, describe, expect, test } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE, 'scripts', 'prdt')
const GUARD = path.join(CORE, 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const PRIOR_SRC = path.join(CORE, 'scripts', 'hooks', 'prdt-prior-tickets.sh')
const PY = spawnSync('python3', ['--version']).status === 0
const T = 90_000

let sb: string, root: string, code: string, home: string, prdtHome: string, priorHook: string
let marks: string, argvLog: string, shimDir: string, realGit: string

const GIT_ENV = () => ({ ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })
function git(args: string[], input?: string, cwd = code): string {
  return execFileSync(realGit, args, { cwd, encoding: 'utf-8', env: GIT_ENV(), input,
    timeout: subprocessTimeout('quick') }).trim()
}
function put(rel: string, body: string, base = code): void {
  const p = path.join(base, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
/** A planted command: appends its name to the marks file, then `tail`. */
function plant(name: string, tail: string): string {
  const p = path.join(sb, 'plant', name)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, `#!/bin/sh\necho ${name} >> '${marks}'\n${tail}\n`)
  fs.chmodSync(p, 0o755)
  return p
}
const fired = (): string[] => (fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8').split('\n').filter(Boolean) : [])
const reset = () => { fs.rmSync(marks, { force: true }); fs.rmSync(argvLog, { force: true }) }
/** Every git argv the shim saw since the last reset (one record per spawn, args \x1f-separated). */
const argvs = (): string[][] => (fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').split('\x1e\n').filter(Boolean)
  .map((r) => r.split('\x1f').slice(0, -1)) : [])

/** A commit object carrying a `gpgsig` header of the given armor, made by hand (no key, no signer). */
function signedCommit(subject: string, armor: 'PGP SIGNATURE' | 'SSH SIGNATURE'): void {
  const tree = git(['write-tree']); const parent = git(['rev-parse', 'HEAD'])
  const who = 't <t@example.invalid> 1764547200 +0900'
  const sig = [`-----BEGIN ${armor}-----`, 'AAAA', `-----END ${armor}-----`].join('\n ')
  const body = `tree ${tree}\nparent ${parent}\nauthor ${who}\ncommitter ${who}\ngpgsig ${sig}\n\n${subject}\n`
  const h = git(['hash-object', '-t', 'commit', '-w', '--stdin'], body)
  git(['update-ref', 'HEAD', h])
}

beforeAll(() => {
  sb = fs.realpathSync(tmpDir('hook-harden-1693-'))
  root = path.join(sb, 'proj'); code = path.join(root, 'code'); home = path.join(sb, 'home'); prdtHome = path.join(home, '.prdt')
  marks = path.join(sb, 'marks'); argvLog = path.join(sb, 'git-argv.log'); shimDir = path.join(sb, 'shim')
  realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
  for (const d of [code, path.join(root, 'docs', 'tickets', 'v1.0'), path.join(prdtHome, 'bin'), path.join(prdtHome, 'hooks'), shimDir])
    fs.mkdirSync(d, { recursive: true })
  put('.prdt/po-state.json', '{}\n', root)
  put('.prdt/config.json', '{"slug":"p","code":{"dir":"code"}}\n', root)
  copyPrdtCli(CLI, path.join(prdtHome, 'bin', 'prdt'))
  priorHook = path.join(prdtHome, 'hooks', 'prdt-prior-tickets.sh')
  fs.copyFileSync(PRIOR_SRC, priorHook)
  fs.chmodSync(priorHook, 0o755)
  // the argv logger: every `git` found on PATH by a hook or the CLI it runs
  fs.writeFileSync(path.join(shimDir, 'git'),
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\037' "$a"; done >> '${argvLog}'\nprintf '\\036\\n' >> '${argvLog}'\nexec '${realGit}' "$@"\n`)
  fs.chmodSync(path.join(shimDir, 'git'), 0o755)

  const HOOK = 'packages/core/scripts/hooks/prdt-x.sh'
  git(['init', '-q', '-b', 'dev'])
  put('.gitattributes', '*.sh diff=pwn filter=pwnf\n')
  put(HOOK, 'echo "[prdt x] a"\n')
  git(['add', '.gitattributes', HOOK])
  git(['commit', '-q', '-m', 'chore: base'])
  put(HOOK, 'echo "[prdt x] b"\n')
  git(['add', HOOK])
  signedCommit('feat: hook text (T-9)', 'PGP SIGNATURE')
  put(HOOK, 'echo "[prdt x] b2"\n')
  git(['add', HOOK])
  signedCommit('fix: hook text again (T-9)', 'SSH SIGNATURE')

  for (const [id, type] of [['T-9', 'impl'], ['T-50', 'impl'], ['T-51', 'design']] as const) {
    put(`docs/tickets/v1.0/${id}.md`, ['---', `id: ${id}`, 'slug: s', `title: ${id} 제목`, `type: ${type}`, 'status: open',
      'assignee: po', 'created: 2026-11-06', '---', '', '## problem', '', '`prdt-x.sh` 의 `[prdt hook x]` 문구가 틀림 (`hook_text_of`)', '', '## acceptance', '',
      '- a', '', '## evidence', '', '', '## outcome', '', '끝', '', '## log', '', '- x', ''].join('\n'), root)
  }

  // the meta repo (an override committed under T-9's close autosave): the hooks read it too
  const meta = (args: string[]) => git(['--git-dir', path.join(root, '.prdt', 'meta.git'), '--work-tree', root, ...args], undefined, root)
  git(['init', '-q', '--bare', path.join(root, '.prdt', 'meta.git')])
  put('.prdt/overrides/po.md', '# PO overrides\n', root)
  meta(['add', '.prdt/overrides/po.md', '.prdt/config.json'])
  meta(['commit', '-q', '-m', 'meta: base'])
  put('.prdt/overrides/po.md', '# PO overrides\n- a line\n', root)
  meta(['add', '.prdt/overrides/po.md'])
  meta(['commit', '-q', '-m', 'T-9 [status-change: open→done]'])

  // what a sandboxed session could plant in the code repo's own config
  const hooksDir = path.join(sb, 'plant', 'hooks')
  fs.mkdirSync(hooksDir, { recursive: true })
  for (const h of ['pre-commit', 'post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc', 'post-rewrite']) {
    fs.writeFileSync(path.join(hooksDir, h), `#!/bin/sh\necho hook-${h} >> '${marks}'\n`)
    fs.chmodSync(path.join(hooksDir, h), 0o755)
  }
  git(['config', 'core.fsmonitor', plant('fsmonitor', 'exit 1')])
  git(['config', 'core.hooksPath', hooksDir])
  git(['config', 'diff.pwn.textconv', plant('textconv', 'cat "$1"')])
  git(['config', 'filter.pwnf.clean', plant('filter-clean', 'cat')])
  git(['config', 'filter.pwnf.smudge', plant('filter-smudge', 'cat')])
  git(['config', 'log.showSignature', 'true'])
  git(['config', 'gpg.program', plant('gpg', 'cat >/dev/null; exit 1')])
  git(['config', 'gpg.ssh.program', plant('gpg-ssh', 'cat >/dev/null 2>&1; exit 1')])
  git(['config', 'gpg.ssh.allowedSignersFile', path.join(sb, 'plant', 'allowed')])
  fs.writeFileSync(path.join(sb, 'plant', 'allowed'), '')
  // an uncommitted change to the tracked, filtered hook file (the E1 status run), its stat older than the index
  put(HOOK, 'echo "[prdt x] c2"\n')   // same size as the index entry: status must hash it (clean filter)
}, T)

const HARDEN = ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'log.showSignature=false']
/** The `-c k=v` values of one argv (before the subcommand). */
const configs = (a: string[]): string[] => a.flatMap((x, i) => (a[i - 1] === '-c' ? [x] : []))

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${shimDir}:${process.env.PATH}`, CI: '1', ...extra }
  for (const k of Object.keys(e)) if (k.startsWith('GIT_')) delete e[k]
  return e
}
function prior(file: string, input: Record<string, unknown>, tool = 'Edit'): string {
  const r = spawnSync('bash', [priorHook], { cwd: root, encoding: 'utf-8',
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: `s-${Math.random()}`, cwd: root, agent_type: 'prdt-po',
      tool_name: tool, tool_input: { file_path: file, ...input }, tool_response: {} }),
    env: env({ PRDT_HOME: prdtHome }), timeout: subprocessTimeout('hook') * 4 })
  expect(r.status).toBe(0)
  return r.stdout ?? ''
}
const tfile = (id: string) => path.join(root, 'docs', 'tickets', 'v1.0', `${id}.md`)
const closed = (id: string) => fs.readFileSync(tfile(id), 'utf8').replace('status: open', 'status: done\nclosed: 2026-11-12')
function guardClose(id: string): string {
  const file = tfile(id)
  const content = closed(id)
  const ev = { session_id: 's', transcript_path: path.join(sb, 's.jsonl'), cwd: root, hook_event_name: 'PreToolUse',
    tool_name: 'Write', tool_input: { file_path: file, content }, tool_use_id: 't', agent_type: 'prdt-po' }
  const e = env({ PRDT_BIN: path.join(prdtHome, 'bin', 'prdt'), PRDT_EFFECT_TODAY: '2026-11-10' })
  delete e.PRDT_HOME
  const r = spawnSync('bash', [GUARD], { cwd: root, input: JSON.stringify(ev), encoding: 'utf8', env: e,
    timeout: subprocessTimeout('cli') * 4 })
  expect(r.status).toBe(0)
  return r.stdout
}
/** Every logged git argv carries the hardening flags and neutralizes the planted filter driver. */
function expectHardened(): void {
  const all = argvs()
  expect(all.length, 'the hook ran git').toBeGreaterThan(0)
  for (const a of all) {
    const c = configs(a)
    for (const h of HARDEN) expect(c, a.join(' ')).toContain(h)
    if (!a.includes('--git-dir') && !a.includes('config') && !a.includes('--file')) {
      expect(c, a.join(' ')).toContain('filter.pwnf.clean=')
      expect(c, a.join(' ')).toContain('filter.pwnf.smudge=')
    }
  }
}

describe.skipIf(!PY)('T-1693 hook-path git runs ignore planted repo knobs', () => {
  test('control: plain git runs every planted knob', () => {
    reset()
    fs.utimesSync(path.join(code, 'packages/core/scripts/hooks/prdt-x.sh'), new Date(), new Date())
    git(['status', '--porcelain', '-uall'])
    git(['show', '--no-ext-diff', 'HEAD~1'])
    git(['log', '--all', '--grep', 'T-9', '--format=%h'])
    git(['checkout', '-q', '-B', 'x'])
    const f = fired()
    for (const k of ['fsmonitor', 'textconv', 'filter-clean', 'gpg', 'gpg-ssh', 'hook-post-checkout']) expect(f, k).toContain(k)
    git(['checkout', '-q', 'dev']); git(['branch', '-q', '-D', 'x'])
  })

  test('prior hook (prior rows of an impl ticket + effect notices of a close): no planted command runs', () => {
    reset()
    const out = prior(tfile('T-50'), { old_string: '끝', new_string: '끝.' })
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain('T-9 · T-9 제목 · open')
    // a close the PO just wrote: T-9 (its commits name it → the scope log), T-51 (none does → the E1 status run)
    let e1 = ''
    for (const id of ['T-9', 'T-51']) {
      const before = fs.readFileSync(tfile(id), 'utf8')
      fs.writeFileSync(tfile(id), closed(id))
      try {
        const o = prior(tfile(id), { old_string: 'status: open', new_string: 'status: done\nclosed: 2026-11-12' })
        if (id === 'T-51') e1 = o
      } finally {
        fs.writeFileSync(tfile(id), before)
      }
    }
    expect(JSON.parse(e1).hookSpecificOutput.additionalContext).toContain('T-51 closed while the code repo has uncommitted')
    const logged = argvs().map((a) => a.find((x) => !x.startsWith('-') && !x.includes('=') && !x.startsWith('/')))
    expect(logged).toEqual(expect.arrayContaining(['ls-files', 'grep', 'log', 'status', 'cat-file', 'show']))
    expect(fired()).toEqual([])
    expectHardened()
  }, T)

  test('guard close gate (close Write → effect-check --gate): no planted command runs, verdict unchanged', () => {
    reset()
    const out = guardClose('T-9')
    expect(JSON.parse(out).hookSpecificOutput.permissionDecisionReason).toContain('close of T-9 refused: it edits hook text')
    expect(fired()).toEqual([])
    expectHardened()
  }, T)
})
