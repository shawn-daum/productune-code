/**
 * prdt-tool-notes.sh decision table — T-1639.
 *
 * Rows = docs/productune/artifacts/v1.18/wiki-rule-moves-1.md §2 (rule · event ·
 * when) + §3 (false positive: an array assigned in the same command is exempt from
 * zsh-word-split; missed path: clustered `pgrep -fl` is caught). The wording a
 * row expects is read from discipline/tool-notes/bash.md — the hook's only
 * source — so a wording edit never touches this file.
 *
 * Machine facts the hook checks at run time (BSD sed, `timeout` on PATH, Darwin)
 * are pinned with PATH stubs where a stub can show them; rows that need the real
 * OS fact skip elsewhere.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { describe, test, expect, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-tool-notes.sh')
const NOTES = path.join(CORE_ROOT, 'discipline', 'tool-notes', 'bash.md')

const darwin = os.platform() === 'darwin'
const sysHas = (bin: string): boolean => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0
const sysBsdSed = spawnSync('sed', ['--version']).status !== 0

function noteText(rule: string): string {
  const src = fs.readFileSync(NOTES, 'utf8')
  const sec = src.split(/^## /m).find((s) => s.split('\n', 1)[0].trim() === rule)
  if (!sec) throw new Error(`no section ${rule} in bash.md`)
  return sec.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join('\n')
}

let stubs: { timeout: string; gnuSed: string; spyPy: string; marker: string }

beforeAll(() => {
  const root = fs.realpathSync(tmpDir('tool-notes-'))
  const mk = (dir: string, name: string, body: string): string => {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return path.join(root, dir)
  }
  const realPy = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim()
  const marker = path.join(root, 'python-ran')
  stubs = {
    timeout: mk('timeout-bin', 'timeout', 'exit 0'),
    gnuSed: mk('gnu-sed-bin', 'sed', 'exit 0'),
    spyPy: mk('spy-bin', 'python3', `: > "${marker}"\nexec "${realPy}" "$@"`),
    marker,
  }
})

interface Run { shell?: string; pathPrefix?: string; prdtHome?: string }

function run(payload: unknown, o: Run = {}): { status: number | null; out: any; raw: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, PRDT_HOME: o.prdtHome ?? CORE_ROOT, SHELL: o.shell ?? '/bin/zsh' }
  delete env.CLAUDE_CODE_SHELL
  if (o.pathPrefix) env.PATH = `${o.pathPrefix}:${process.env.PATH}`
  const res = spawnSync('bash', [HOOK], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env, encoding: 'utf8', timeout: subprocessTimeout('hook'),
  })
  const raw = res.stdout ?? ''
  return { status: res.status, out: raw.trim() ? JSON.parse(raw) : null, raw }
}

const pre = (command: string, o?: Run) =>
  run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'x' } }, o)

function expectDeny(command: string, rules: string[], o?: Run): void {
  const { status, out } = pre(command, o)
  expect(status).toBe(0)
  expect(out?.hookSpecificOutput?.permissionDecision, `expected deny for: ${command}`).toBe('deny')
  expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse')
  expect(out.hookSpecificOutput.permissionDecisionReason)
    .toBe('[prdt tool-note] ' + rules.map(noteText).join('\n'))
}

function expectSilent(command: string, o?: Run): void {
  const { status, raw } = pre(command, o)
  expect(status).toBe(0)
  expect(raw, `expected no output for: ${command}`).toBe('')
}

describe('sed-bsd (PreToolUse deny, Darwin + BSD sed)', () => {
  const t = test.skipIf(!darwin || !sysBsdSed)
  t.each([
    ["sed -i 's/a/b/' f && git commit -m x"],
    ["sed --in-place 's/a/b/' f"],
    ["sed -i '' 's/\\bfoo/bar/' f"],
    ["sed -i '' '1a hello' f"],
    ["sed -i '' 's/a/한글/' f"],
    ["sed -i '' 's/a/b\nc/' f"],
    ["ls | xargs sed -i 's/a/b/'"],
    ["cd x\nsed -i 's/a/b/' f"],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['sed-bsd']))
  t.each([
    ["sed -i '' 's/a/b/' f"],
    ["sed -i.bak 's/a/b/' f"],
    ["sed -n '1,5p' f"],
    ['git commit -m "use sed -i to edit"'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test.skipIf(!darwin)('GNU sed on PATH: no deny', () =>
    expectSilent("sed -i 's/a/b/' f", { pathPrefix: stubs.gnuSed }))
})

describe('pgrep-self (PreToolUse deny)', () => {
  test.each([
    ['pgrep -f worker'],
    ['pgrep -fl worker'], // §3 missed path: clustered options
    ['while pgrep -f vitest >/dev/null; do sleep 1; done'],
    ['pgrep -lf "node server"'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['pgrep-self']))
  test.each([
    ["pgrep -f '[w]orker'"],
    ['pgrep worker'],
    ['pgrep -l worker'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('timeout-missing (PreToolUse deny when `timeout` is not on PATH)', () => {
  test.skipIf(sysHas('timeout'))('deny: timeout 5 ls', () => expectDeny('timeout 5 ls', ['timeout-missing']))
  test.skipIf(sysHas('timeout'))('deny after an operator', () =>
    expectDeny('cd x && timeout 60 pnpm test', ['timeout-missing']))
  test('allow when timeout exists', () => expectSilent('timeout 5 ls', { pathPrefix: stubs.timeout }))
  test('allow: the word inside quotes', () => expectSilent('git commit -m "add timeout handling"'))
})

describe('log-builtin (PreToolUse deny, Darwin)', () => {
  const t = test.skipIf(!darwin)
  t.each([
    ['log show --last 1m'],
    ['cd x && log stream --predicate x'],
    ['cd x\nlog show'],
    ['echo $(log show --last 1m)'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['log-builtin']))
  t.each([
    ['/usr/bin/log show --last 1m'],
    ['git log -3'],
    ['tail -f build.log show'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('find-root (PreToolUse deny)', () => {
  test.each([['find / -name foo'], ['find /'], ['sudo find / -type f']])('deny: %s', (cmd) =>
    expectDeny(cmd, ['find-root']))
  test.each([['find /Users/x -name foo'], ['find . -name foo']])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('zsh-equals (PreToolUse deny, shell zsh)', () => {
  test.each([['echo ==='], ['[ a == b ]'], ['[ "$a" == "$b" ] && echo y'], ['test x == y']])(
    'deny: %s', (cmd) => expectDeny(cmd, ['zsh-equals']))
  test.each([
    ['[[ a == b ]]'],
    ['[ a = b ]'],
    ['echo "==="'],
    ['git log --format=%H'],
    ["python3 - <<'EOF'\nif a == b:\n    print(1)\nEOF"],
    ['echo $(( 1 == 1 ))'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test('bash shell: no deny', () => expectSilent('echo ===', { shell: '/bin/bash' }))
})

describe('zsh-path-var (PreToolUse deny, shell zsh)', () => {
  test.each([['for path in a b; do echo $path; done'], ['local path=/x'], ['path=/x; ls'], ['GID=5 id']])(
    'deny: %s', (cmd) => expectDeny(cmd, ['zsh-path-var']))
  test.each([['file_path=/x; ls'], ['ls --path=/x'], ['export PATH=/x:$PATH']])('allow: %s', (cmd) =>
    expectSilent(cmd))
  test('bash shell: no deny', () => expectSilent('for path in a b; do :; done', { shell: '/bin/bash' }))
})

describe('zsh-word-split (PreToolUse deny, shell zsh)', () => {
  test.each([
    ['files=$(ls); for f in $files; do echo $f; done'],
    ['for f in ${files}; do echo $f; done'],
    ['F="a.test.ts b.test.ts"; vitest run $F'],
    ['env $VARS node x.js'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['zsh-word-split']))
  test.each([
    ['files=(a b); for f in $files; do echo $f; done'], // §3 false positive: array in the same command
    ['files+=(c); for f in $files; do echo $f; done'],
    ['for f in ${=F}; do echo $f; done'],
    ['vitest run ${=F}'],
    ['for f in "$F"; do echo $f; done'],
    ['for f in $(ls); do echo $f; done'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test('bash shell: no deny', () => expectSilent('for f in $files; do :; done', { shell: '/bin/bash' }))
  test('CLAUDE_CODE_SHELL outranks SHELL', () => {
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'for f in $F; do :; done' } }),
      env: { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/zsh', CLAUDE_CODE_SHELL: '/bin/bash' },
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
    })
    expect(res.stdout).toBe('')
  })
})

describe('several rules in one command', () => {
  test('find-root + zsh-equals → both lines, table order', () =>
    expectDeny('find / -name x; echo ===', ['find-root', 'zsh-equals']))
})

describe('post events (additionalContext notes)', () => {
  const post = (event: string, extra: Record<string, unknown>) =>
    run({ hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'x' }, ...extra })

  test('glob-nomatch: PostToolUseFailure with `no matches found`', () => {
    const { out } = post('PostToolUseFailure', { error: 'Exit code 1\n(eval):1: no matches found: *.ts' })
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'PostToolUseFailure',
      additionalContext: '[prdt tool-note] ' + noteText('glob-nomatch'),
    })
  })
  test('glob-nomatch: never on PostToolUse (success)', () => {
    const { raw } = post('PostToolUse', { tool_response: { stdout: 'no matches found', stderr: '' } })
    expect(raw).toBe('')
  })
  test('npx-tsc: PostToolUse stdout', () => {
    const { out } = post('PostToolUse', { tool_response: { stdout: 'This is not the tsc command you are looking for', stderr: '' } })
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'PostToolUse',
      additionalContext: '[prdt tool-note] ' + noteText('npx-tsc'),
    })
  })
  test('npx-tsc: PostToolUseFailure error', () => {
    const { out } = post('PostToolUseFailure', { error: 'Exit code 1\nThis is not the tsc command you are looking for' })
    expect(out.hookSpecificOutput.additionalContext).toBe('[prdt tool-note] ' + noteText('npx-tsc'))
  })
  test('unrelated failure: silent', () => {
    expect(post('PostToolUseFailure', { error: 'Exit code 2\nboom' }).raw).toBe('')
  })
})

describe('cost and fail-open', () => {
  test('a command with no trigger word never starts python3', () => {
    fs.rmSync(stubs.marker, { force: true })
    expectSilent('ls -la && git status --short', { pathPrefix: stubs.spyPy })
    expect(fs.existsSync(stubs.marker)).toBe(false)
  })
  test('a trigger word does start python3 (the spy works)', () => {
    fs.rmSync(stubs.marker, { force: true })
    expectSilent('find . -name x; pgrep worker', { pathPrefix: stubs.spyPy })
    expect(fs.existsSync(stubs.marker)).toBe(true)
  })
  test('bash shell: zsh-only trigger words never start python3', () => {
    fs.rmSync(stubs.marker, { force: true })
    expectSilent('for f in $F; do echo ===; done', { pathPrefix: stubs.spyPy, shell: '/bin/bash' })
    expect(fs.existsSync(stubs.marker)).toBe(false)
  })
  test('no bash.md under PRDT_HOME: silent', () => {
    const empty = tmpDir('tool-notes-empty-')
    expectSilent('find / -name x', { prdtHome: empty })
  })
  test('a section without a `> ` line: that rule stays silent', () => {
    const h = tmpDir('tool-notes-partial-')
    fs.mkdirSync(path.join(h, 'discipline', 'tool-notes'), { recursive: true })
    const src = fs.readFileSync(NOTES, 'utf8').replace(/^> `find \/`.*$/m, '')
    fs.writeFileSync(path.join(h, 'discipline', 'tool-notes', 'bash.md'), src)
    expectSilent('find / -name x', { prdtHome: h })
  })
  test('malformed payload: exit 0, silent', () => {
    expect(run('{"hook_event_name":"PreToolUse","tool_input":{"command":"find / x"', {}).raw).toBe('')
  })
  test('another tool: silent', () => {
    expect(run({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { command: 'find / x' } }).raw).toBe('')
  })
  test('the hook holds no copy of any rule line', () => {
    const hook = fs.readFileSync(HOOK, 'utf8')
    for (const rule of ['sed-bsd', 'pgrep-self', 'timeout-missing', 'log-builtin', 'find-root',
      'zsh-equals', 'zsh-path-var', 'zsh-word-split', 'glob-nomatch', 'npx-tsc']) {
      expect(hook).not.toContain(noteText(rule))
    }
  })
})
