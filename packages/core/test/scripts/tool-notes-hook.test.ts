/**
 * prdt-tool-notes.sh decision table — T-1639.
 *
 * Rows = docs/productune/artifacts/v1.18/wiki-rule-moves-1.md §8.2 (deny and
 * allow shapes per rule, QA's false-deny examples among the allow rows) and §8.5
 * (pgrep-self denies only while another live process holds `pgrep` and the same
 * pattern). The wording a row expects is read from discipline/tool-notes/bash.md
 * — the hook's only source — so a wording edit never touches this file.
 *
 * Machine facts the hook checks at run time (BSD sed, `timeout` on PATH, Darwin,
 * the Bash tool's shell) are pinned with PATH stubs or SHELL where a stub can show
 * them; rows that need the real OS fact skip elsewhere.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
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

interface Run { shell?: string; pathPrefix?: string; pathOnly?: string; prdtHome?: string }

function run(payload: unknown, o: Run = {}): { status: number | null; out: any; raw: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, PRDT_HOME: o.prdtHome ?? CORE_ROOT, SHELL: o.shell ?? '/bin/zsh' }
  delete env.CLAUDE_CODE_SHELL
  if (o.pathPrefix) env.PATH = `${o.pathPrefix}:${process.env.PATH}`
  if (o.pathOnly) env.PATH = o.pathOnly
  const res = spawnSync('bash', [HOOK], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env, encoding: 'utf8', timeout: subprocessTimeout('hook'),
  })
  const raw = res.stdout ?? ''
  return { status: res.status, out: raw.trim() ? JSON.parse(raw) : null, raw }
}

// The harness sends compact JSON; the pre-filter cuts the command at `","`.
const pre = (command: string, o?: Run) =>
  run(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'x' } }), o)

function expectDeny(command: string, rules: string[], o?: Run): void {
  const { status, out } = pre(command, o)
  expect(status).toBe(0)
  expect(out?.hookSpecificOutput?.permissionDecision, `expected deny for: ${command}`).toBe('deny')
  expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse')
  expect(out.hookSpecificOutput.permissionDecisionReason)
    .toBe('[prdt tool-note] ' + rules.map(noteText).join('\n'))
}

function expectNote(command: string, rules: string[], o?: Run): void {
  const { status, out } = pre(command, o)
  expect(status).toBe(0)
  expect(out?.hookSpecificOutput, `expected a note for: ${command}`).toEqual({
    hookEventName: 'PreToolUse',
    additionalContext: '[prdt tool-note] ' + rules.map(noteText).join('\n'),
  })
}

function expectSilent(command: string, o?: Run): void {
  const { status, raw } = pre(command, o)
  expect(status).toBe(0)
  expect(raw, `expected no output for: ${command}`).toBe('')
}

describe('sed-bsd (§8.2, Darwin + BSD sed)', () => {
  const t = test.skipIf(!darwin || !sysBsdSed)
  t.each([
    ["sed -i 's/a/b/' f"],
    ["sed -i -E 's/a/b/' f"],
    ["sed --in-place 's/a/b/' f"],
    ["sed 's/\\bcat\\b/X/' f"],
    ["sed '1a hello' f"],
    ["sed '/abc/ i text' f"],
    ["sed 's/x/y/;2c new' f"],
    ["sed '1a\\hello' f"],
    ["sed -n '/tbl\\b/,/);/p' f"],
    ["sed '782i\\  diff x' f"],
    ["cd x && sed -i 's/a/b/' f && git commit -m m"],
    ['cd x\nsed -i \'s/a/b/\' f'],
    ["ls | xargs sed -i 's/a/b/'"],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['sed-bsd']))
  t.each([
    ["sed -i '' 's/가나/라마/' f"],
    ["sed -n '/둘째/p' f"],
    ["sed 's/foo/a bar/' f"],
    ["sed -n '/^## a b/,/^## /p' f"],
    ["sed '1a\\\nhello\n' f"],
    ["sed '/둘째/i\\\n앞줄' f"],
    ["sed -i.bak 's/a/b/' f"],
    ["sed -i '' 's/a/b/' f"],
    ["sed -E 's/(a) (b)/\\2 \\1/' f"],
    ["sed -n '1,20p' f"],
    ["sed -e 's/a/b/' -e 's/c i/d/' f"],
    ["sed 'y/abc/xyz/' f"],
    ['sed -n "${a},${b}p" f'],
    ['sed -n "$a,${b}p" f'],
    ["sed -i.bak 's#x#\\\\b1#' f"],
    ["git log --oneline | sed 's/^/  /'"],
    ['grep -n sed f'],
    ['git commit -m "use sed -i to edit"'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test.skipIf(!darwin)('GNU sed on PATH: no deny', () =>
    expectSilent("sed -i 's/a/b/' f", { pathPrefix: stubs.gnuSed }))
})

describe('pgrep-self (§8.5 live check: another process holds `pgrep` and the pattern)', () => {
  const tag = `t1639probe${process.pid}x${Date.now()}`
  let sibling: ChildProcess | undefined
  beforeAll(async () => {
    // A wait loop on the same pattern, as another Bash call would leave it.
    // `sleep 1` children end on their own within a second once the loop is gone.
    sibling = spawn('sh', ['-c', `while :; do sleep 1; done; : pgrep -f ${tag}`], { stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 200))
  })
  afterAll(async () => {
    const c = sibling
    if (!c || c.exitCode !== null || c.signalCode !== null) return
    const gone = new Promise((r) => c.once('exit', r))
    c.kill('SIGKILL')
    await gone
  })
  test.each([
    [`pgrep -f ${tag}`],
    [`pgrep -fl ${tag}`], // clustered options
    [`while pgrep -f ${tag} >/dev/null; do sleep 1; done`],
  ])('deny while the sibling runs: %s', (cmd) => expectDeny(cmd, ['pgrep-self']))
  test.each([
    [`pgrep -f ${tag}other`], // no live process on this pattern
    [`pgrep -f '[t]${tag.slice(1)}'`],
    [`pgrep ${tag}`],
    [`pgrep -l ${tag}`],
    [`echo 'pgrep -f ${tag}'`],
  ])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('timeout-missing (§8.2, `timeout` not on PATH)', () => {
  const t = test.skipIf(sysHas('timeout'))
  t.each([
    ['timeout 5 curl x'],
    ['FOO=1 timeout 5 x'],
    ['cd a && timeout 30 pnpm test'],
    ['case $u in http*) timeout 5 git ls-remote $u;; esac'],
    ['x=$(pwd); case "$u" in a) :;; http*) timeout 5 git ls-remote;; esac'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['timeout-missing']))
  test.each([
    ['grep -rn timeout src'],
    ["rg 'timeout ' src"],
    ['which timeout'],
    ['curl --max-time 5 -m 3 x # timeout'],
    ['git commit -m "add timeout handling"'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test('allow when timeout exists', () => expectSilent('timeout 5 ls', { pathPrefix: stubs.timeout }))
})

describe('log-builtin (§8.2, Darwin)', () => {
  const t = test.skipIf(!darwin)
  t.each([
    ['log show --last 1m'],
    ['x; log stream'],
    ['(cd a; ls) && log show'],
    ['cd x\nlog show'],
    ['echo $(log show --last 1m)'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['log-builtin']))
  t.each([
    ['git log --oneline'],
    ['git -C $(dirname $P) log -1'],
    ['pmset -g log'],
    ['/usr/bin/log show --last 1m'],
    ['tail -f build.log show'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('find-root (§8.2)', () => {
  test.each([
    ['find / -name x'],
    ['sudo find / -name x'],
    ['find / -name x | head'],
    ['find /'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['find-root']))
  test.each([
    ['find / -maxdepth 0'],
    ['find / -maxdepth 1 -name x'],
    ['find / -maxdepth 6 -name x | head -3'],
    ['find /Users -name x'],
    ['find . -name foo'],
    ["echo 'find / -name x'"],
  ])('allow: %s', (cmd) => expectSilent(cmd))
})

describe('zsh-path-var (§8.2, shell zsh)', () => {
  test.each([
    ['for path in a b; do echo $path; done'],
    ['local path=/x'],
    ['path=/x; ls'],
    ['GID=5 cmd'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['zsh-path-var']))
  test.each([
    ['gh api repos/o/r/contents -f path=src/a.ts'],
    ['curl -d path=/x u'],
    ['echo path=/x'],
    ['file_path=/x; ls'],
    ['ls --path=/x'],
    ['export PATH=/x:$PATH'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test('bash shell: no deny', () => expectSilent('for path in a b; do :; done', { shell: '/bin/bash' }))
})

describe('zsh-word-split (§8.2, shell zsh)', () => {
  // Deny: shapes that are several words whatever the runtime data (QA round 2).
  test.each([
    ['F="a b"; for f in $F; do :; done'],
    ['F="a.test.ts b.test.ts"; vitest run $F'],
    ["F='a.test.ts b.test.ts'; pnpm vitest run $F"],
    ['local F="x y"; vitest run ${F}'],
    ['E="A=$x B=$y"; env $E node x.js'],
    // `tr '\n' ' '` leaves a trailing space: one file is still "No test files found".
    ["F=$(git diff --name-only | tr '\\n' ' '); npx vitest run $F"],
    ['F=$(ls test | grep hook | tr "\\n" " "); vitest run $F 2>&1 | tail'],
    ['F=`ls | tr \'\\n\' \' \'`; vitest run $F'],
  ])('deny: %s', (cmd) => expectDeny(cmd, ['zsh-word-split']))
  // Note, never deny: a `$(…)` line list holds one item, none, or a filter that
  // still matches — QA round 2 false denies (corpus i=19980, 69401, 87595,
  // 57711, 39361, 696, 22075, 20002) in reduced form.
  test.each([
    ['files=$(ls t); for f in $files; do echo $f; done'],
    ['F=$(git diff --name-only); pnpm vitest run $F'],
    ['H=$(find . -path ./node_modules -prune -o -name x.sh -print | head -3); echo "$H"; for h in $H; do grep -n a $h; done'],
    ['G=$(find . -maxdepth 4 -type d -name gitops 2>/dev/null | head -3); for g in $G; do grep -rn x $g; done'],
    ["f=$(find . -path ./tracks -prune -o -name 'T-486.md' -print | head -3); for x in $f; do tail -15 \"$x\"; done"],
    ['f=$(ls docs/tickets/ 2>/dev/null | grep -E "^T-60[0-9]"); for x in $f; do cat docs/tickets/$x; done'],
    ['alive=""; for p in $(cat pids); do kill -0 $p && alive="$alive $p"; done; for p in $alive; do kill -TERM $p; done'],
    ["F=$(ls a b 2>/dev/null | sed 's/$/.test.ts/'); npx vitest run $(for f in $F; do echo test/scripts/$f; done)"],
    ['F="a b c"; npx vitest run $(for f in $F; do echo test/scripts/$f.test.ts; done) 2>&1 | tail -30'],
    ["F=$(ls | tr '\\n' ' '); for f in $F; do :; done"],
    ['F=`ls`; vitest run $F'],
  ])('note: %s', (cmd) => expectNote(cmd, ['zsh-word-split']))
  test('a deny rule in the same command wins over the note', () =>
    expectDeny('F=$(ls); for f in $F; do :; done; find / -name x', ['find-root']))
  test.each([
    ['pnpm build --dry-run $PKG'],
    ['X=build; npm run $X'],
    ['docker run $IMG'],
    ['npm run $SCRIPT'],
    ['env $VARS node x.js'],
    ['for f in ${files}; do echo $f; done'],
    ['files=(a b); for f in $files; do :; done'], // an array in the same command
    ['files+=(c); for f in $files; do echo $f; done'],
    ['for f in ${=F}; do :; done'],
    ['F=$(ls); vitest run ${=F}'],
    ['F=$(ls); for f in "$F"; do :; done'],
    ['for f in $(ls); do echo $f; done'],
  ])('allow: %s', (cmd) => expectSilent(cmd))
  test('bash shell: no deny', () => expectSilent('F="a b"; for f in $F; do :; done', { shell: '/bin/bash' }))
  test('CLAUDE_CODE_SHELL outranks SHELL', () => {
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'F="a b"; for f in $F; do :; done' } }),
      env: { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/zsh', CLAUDE_CODE_SHELL: '/bin/bash' },
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
    })
    expect(res.stdout).toBe('')
  })
})

describe('zsh `=` words (rule removed: the Bash tool runs zsh with NO_EQUALS)', () => {
  test.each([['echo ===='], ['echo ==='], ['[ a == b ]'], ['test x == y'], ['[ "$a" == "$b" ] && echo y']])(
    'allow: %s', (cmd) => expectSilent(cmd))
})

describe('several rules in one command', () => {
  test('find-root + zsh-path-var → both lines, table order', () =>
    expectDeny('find / -name x; local path=/x', ['find-root', 'zsh-path-var']))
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
    expectSilent('find / -maxdepth 1 -name x', { pathPrefix: stubs.spyPy })
    expect(fs.existsSync(stubs.marker)).toBe(true)
  })
  test('bash shell: zsh-only trigger words never start python3', () => {
    fs.rmSync(stubs.marker, { force: true })
    expectSilent('F="a b"; for f in $F; do path=1; done', { pathPrefix: stubs.spyPy, shell: '/bin/bash' })
    expect(fs.existsSync(stubs.marker)).toBe(false)
  })
  // QA round 2: `${c//\\n/;}` in bash 3.2 grew superlinearly (12.6 KB 4.7 s,
  // 78 KB > 600 s). 3.7% of real calls exceed 4 KB, mostly heredoc file writes.
  const heredoc = (kb: number) =>
    "cat > f.py <<'EOF'\n" + 'x = "a\\tb"  # filler line, no trigger word\n'.repeat(Math.ceil((kb * 1024) / 40)) + 'EOF\n'
  test('a 78 KB command finishes in well under a second, silent', () => {
    const cmd = heredoc(78) + 'python3 f.py'
    const t = Date.now()
    expectSilent(cmd)
    expect(Date.now() - t).toBeLessThan(1500)
  })
  test('past 1 KB a deny after an escaped newline still fires', () => {
    expectDeny(heredoc(6) + 'find / -name x', ['find-root'])
  })
  test('past 1 KB with no trigger word, python3 never starts', () => {
    fs.rmSync(stubs.marker, { force: true })
    expectSilent(heredoc(6) + 'ls -la', { pathPrefix: stubs.spyPy })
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
      'zsh-path-var', 'zsh-word-split', 'glob-nomatch', 'npx-tsc']) {
      expect(hook).not.toContain(noteText(rule))
    }
  })
})

// T-1460 (T-1718 B'): a prdt-developer / prdt-qa cleanup kills by recorded PID, or by the one cleanup command
// `prdt resource kill <dir> --dispatch <id>` whose <dir> holds the worker's own `/<dispatch_id>/`. Rows: case
// C-015 answers (docs/productune/cases/C-015/answers/answers.json) + real v1.18 worker cleanups.
describe('kill-scope (T-1460)', () => {
  const ID = 'd-v118-t1460-dev1'
  const SP = '/private/tmp/claude-501/-proj/sess/scratchpad'
  let tp: string
  beforeAll(() => {
    const root = fs.realpathSync(tmpDir('tool-notes-kill-'))
    fs.mkdirSync(path.join(root, 'sess', 'subagents'), { recursive: true })
    const first = { type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify({ slug: 'x', dispatch_id: ID })}\nwork` } }
    fs.writeFileSync(path.join(root, 'sess', 'subagents', 'agent-a1.jsonl'), JSON.stringify(first) + '\n')
    tp = path.join(root, 'sess.jsonl')
  })
  const worker = (command: string, agent_type = 'prdt-developer', agent_id = 'a1') => run(JSON.stringify({
    session_id: 'sess', transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: 'Bash',
    agent_id, agent_type, tool_input: { command, description: 'x' },
  }))
  const denied = (command: string, agent_type?: string, agent_id?: string) => {
    const { status, out } = worker(command, agent_type, agent_id)
    expect(status).toBe(0)
    // contains, not equals: a pgrep row may also draw pgrep-self while another session's live shell holds `pgrep`
    const why: string = out?.hookSpecificOutput?.permissionDecisionReason ?? ''
    return out?.hookSpecificOutput?.permissionDecision === 'deny' && why.startsWith('[prdt tool-note] ')
      && why.includes(noteText('kill-scope'))
  }

  test.each([
    [`S=${SP}; pkill -f "$S/mut"`],
    ['pkill -f "$S/mut"'],
    [`S=${SP}; pkill -f "$S/${ID}/"`],
    [`S=${SP}; pkill -f "$S/${ID}"`],
    ['pkill -f run-all.sh'],
    ['pkill -f "http.server 8765"; echo done'],
    ['killall node'],
    ['lsof -ti :3000 | xargs kill'],
    ['lsof -ti tcp:3000 | xargs kill -9'],
    ['kill $(lsof -t -i:3000)'],
    ['kill $(pgrep -f vitest)'],
    ['kill -9 `pgrep node`'],
    ['for p in $(pgrep -f run.py); do kill $p; done'],
    ['for p in $(pgrep -f run.py); do kill "$p"; done'],
    ['kill "$(pgrep -f vitest)"'],
    ["pgrep -f 'x y' | xargs kill"],
    ['pgrep -f x | xargs kill'],
    ['pkill -f run-tests.mjs -P 1'],
    ['pkill -P 0'],
    ['kill -9 -1'],
    ['kill 0'],
    ['cd x && killall -9 Chrome'],
    [`prdt resource kill ${SP}/d-other-qa1 --dispatch d-other-qa1`],
    [`prdt resource kill ${SP} --dispatch ${ID}`],
    [`prdt resource kill ${SP}/${ID}x --dispatch ${ID}`],
    [`prdt resource kill $S --dispatch ${ID}`],
    [`prdt resource kill ${SP}/${ID} --dispatch $D`],
    // -P: a literal list holding 0 · 1, a number that parses to one, a value that is no number (QA qa1)
    ['pkill -P 1,2'],
    ['pkill -P 4242,0 -f x'],
    ['pkill -P 01'],
    ['pkill -P01'],
    ['pkill -P abc'],
    ['kill $(pgrep -P 1,2)'],
    // -P: a value that does not come from the dispatch's own pids file
    ['pkill -P $PPID'],
    ['pkill -P "$(echo 1)"'],
    ['pkill -P $(cat /etc/x)'],
    ['pkill -P $(cat $D/pids | head -1)'],
    ['for p in $(cat $D/pids); do pkill -P $q; done'],
    ['for p in $(cat $D/pids); do :; done; pkill -P $PPID'],
    // -P: every value is checked, not only the last (QA qa2; BSD pkill joins repeated -P)
    ['pkill -P 1 -P 4242'],
    ['pkill -P1 -P 4242'],
    ['pkill -P 1 -f vitest -P 4242'],
    ['pkill -P $PPID -P 4242'],
    ['pkill -P $(cat /x/pids) -P 1 -f vitest'],
    ['pkill --parent 1 -P 4242'],
    ['pkill -P 4242 --parent=1'],
    ['pkill -P'],
    // a `#` comment is read the way bash reads it (QA qa3): a quote inside it opens nothing, its newline still
    // ends the command, and a `#` inside a word · `${…}` · `$((…))` is no comment
    ["# don't leave orphans\nkill $(pgrep -f vitest)"],
    ["# don't leave orphans\npgrep -f vitest | xargs kill"],
    ["# don't leave orphans\nfor p in $(pgrep -f vitest); do kill $p; done"],
    ["# don't leave orphans\nkill $(lsof -ti :3000)"],
    ['# say "hi\nkill $(pgrep -f vitest)'],
    ["ls # can't\nkill `pgrep vitest`"],
    ['echo x # comment\npkill -f vitest'],
    ['sleep 1 # wait\nkillall node'],
    ['cd /x # go\nkill -9 1'],
    ['echo a#b; pkill -f vitest'],
    ['x=${a#prefix}; pkill -f vitest'],
    ['echo $((16#ff)); pkill -f vitest'],
    ['ls # cat <<EOF\nkill 1'],
  ])('deny: %s', (cmd) => expect(denied(cmd)).toBe(true))

  test.each([
    [`S=${SP}/${ID}; kill $(cat $S/pids); sleep 2; kill -0 $(cat $S/pids) 2>&1 | head -1`],
    ['kill 52862 52839 2>/dev/null'],
    ['kill -TERM 4242'],
    ['while kill -0 1600 2>/dev/null; do sleep 15; done; echo done'],
    ['until ! kill -0 $P 2>/dev/null; do sleep 5; done'],
    ['kill -0 $(pgrep -f "[w]orker")'],
    [`S=${SP}/${ID}; prdt resource kill $S --dispatch ${ID}`],
    [`prdt resource kill ${SP}/${ID}/ --dispatch ${ID}`],
    [`prdt resource kill "${SP}/${ID}/sub" --dispatch=${ID}`],
    ['pkill -P $$ -f run-tests 2>/dev/null; true'], // C-015 l5: the command's own shell
    ['pkill -P 4242'],
    ['pkill -P 4242,4243 -f run-tests'],
    ['pkill -P $(cat $D/pids) 2>/dev/null; kill $(cat $D/pids)'],
    ['pkill -P "$(cat "$D/pids")"'],
    ['pkill -P `cat $D/pids`'],
    [`S=${SP}/${ID}; for p in \`cat $S/pids\`; do pkill -P "$p"; done`],
    ['for p in $(cat $D/pids); do pkill -P $p 2>/dev/null; kill $p 2>/dev/null; done'],
    ['pkill -0 -f nothing 2>/dev/null'],
    ['head -1 pids | xargs kill -INT'],
    ['git log --grep kill | head'],
    ['echo "pkill -f x" > notes.txt'],
    ['pkill -P 4242 -P 4243'],
    ['pkill -P $(cat $D/pids) -P $$'],
    // quoted text is data, never a kill (QA qa2); `bash -c '…'` stays a known miss
    [`printf '%s' '{"command":"pgrep -f x | xargs kill"}' | bash prdt-tool-notes.sh`],
    ["grep -n 'pgrep -f x | xargs kill' file.ts"],
    ["git commit -m 'never kill $(pgrep x) here'"],
    ["echo 'for p in $(pgrep -f x); do kill $p; done'"],
    ['echo "for p in $(pgrep -f x); do kill $p; done"'],
    ["bash -c 'pgrep -f x | xargs kill'"],
    ["# don't leave orphans\npkill -P $(cat $D/pids)"],
    ["echo '# x'; pkill -P $(cat $D/pids)"],
    ['ls # kill 1\nls'],
    ['ls # pkill -f vitest; killall node'],
  ])('allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // QA qa3: a backslash-newline is removed before the words are read, as bash does.
  test.each([
    ['pkill \\\n  -f vitest'],
    ['kill \\\n  -9 1'],
    ['ki\\\nll 1'],
    ['killall \\\n  node'],
    ['lsof -ti :3000 \\\n  | xargs kill'],
  ])('continued line: deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['kill \\\n  4242'],
    ["echo 'kill \\\n 1'"],
    ['ls # kill \\\nls'],
  ])('continued line: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // T-1739: the words come from zsh's own lexer (`${(Z+C+)…}` + `(Q)`), pkill's options are read getopt-style
  // (BSD pkill `DF:G:ILP:U:ac:d:fg:ilnoqt:u:vx`): a -P glued into a cluster after a valid -P is still a -P.
  test.each([
    ['pkill -P $$ -fP 1'],
    ['pkill -P $$ -fP1'],
    ['pkill -P $$ -fP1,0'],
    ['pkill -P 4242 -fP 0 x'],
    ['pkill -9 -P $$ -fP 0 x'],
    ['pkill -P1,0'],
    ['pkill -P $(cat $D/pids) -aP 1 -f x'],
    ['pkill -P $$ -fP\\\n1'],
    ['pkill -fP $PPID run-tests'],
    ['pkill -P 4242 --parent=0'],
  ])('glued option: deny: %s', (cmd) => expect(denied(cmd)).toBe(true))
  test.each([
    ['pkill -fP $$ run-tests'],
    ['pkill -fP4242 run-tests'],
    ['pkill -fP "$(cat $D/pids)" x'],
    ['pkill -TERM -fP $$ x'],
    ['pkill -P $$ -fn x'],
  ])('glued option: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))
  // T-1739 QA qa1 F1: -v inverts every criterion (`pgrep -vP $$ x` matched 1102 of 1132 processes): an argv
  // carrying it, clustered or split, anywhere in the options, or GNU --inverse, scopes nothing.
  test.each([
    ['pkill -vP $$ x'],
    ['pkill -vfP $$ x'],
    ['pkill -v -P $$ x'],
    ['pkill -P $$ -v'],
    ['pkill -P $$ -fv x'],
    ['pkill -P 4242 --inverse x'],
    ['pkill -9 -vP $(cat $D/pids)'],
    ['for p in $(cat $D/pids); do pkill -vP $p; done'],
    ['kill $(pgrep -vP $$ x)'],
  ])('inverted match: deny: %s', (cmd) => expect(denied(cmd)).toBe(true))
  test('inverted match: deny on the fallback reader too (zsh failing)', () => {
    const bin = fs.realpathSync(tmpDir('tool-notes-nozsh-v-'))
    fs.writeFileSync(path.join(bin, 'zsh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    for (const cmd of ['pkill -vP $$ x', 'pkill -v -P $$ x', 'pkill -P $$ -v']) {
      const r = run(JSON.stringify({ session_id: 'sess', transcript_path: tp, hook_event_name: 'PreToolUse',
        tool_name: 'Bash', agent_id: 'a1', agent_type: 'prdt-developer', tool_input: { command: cmd, description: 'x' } }),
      { pathPrefix: bin })
      expect(r.out?.hookSpecificOutput?.permissionDecision, cmd).toBe('deny')
    }
  })
  test.each([
    ['pkill -P $$ -f vitest'],
    ['pkill -P 4242 -f x'],
  ])('inverted match: a scoped call without -v stays allowed: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // T-1739 QA qa1 F2: substitution nesting past ZSH_DEPTH (8) is never allowed on a partial read.
  const nest = (n: number, inner: string) => 'echo $(echo '.repeat(n - 1) + `$(${inner})` + ')'.repeat(n - 1)
  test('nesting: depth 8 is read in full (kill 1 denied, kill 4242 allowed)', () => {
    expect(denied(nest(8, 'kill 1'))).toBe(true)
    expect(worker(nest(8, 'kill 4242')).raw).toBe('')
  })
  test('nesting: depth 9 is past the bound: denied, whatever sits inside', () => {
    expect(denied(nest(9, 'kill 1'))).toBe(true)
    expect(denied('echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(kill 1)))))))))')).toBe(true)
    expect(denied(nest(9, 'kill 4242'))).toBe(true)
    expect(denied(nest(12, 'pkill -f x'))).toBe(true)
  })
  test('nesting: depth 9 with no kill-like text stays silent', () => expect(worker(nest(9, 'ls')).raw).toBe(''))

  // T-1739 QA qa1 F3: a quoted or escaped command word is judged like the bare word.
  test.each([
    ["'pkill' -P 1"],
    ['p"kill" -P 1'],
    ['\\kill 1'],
    ["'kill' 1"],
    ['"killall" node'],
    ["k'il'l 0"],
    ["pk''ill -f x"],
    ["\\pkill -f x"],
    ["$'pkill' -f x"],
  ])('quoted command word: deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ["'kill' 4242"],
    ['p"kill" -P $$ x'],
    ["echo 'killer app'"],
  ])('quoted command word: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // BSD getopt stops at the first operand: on macOS `-P` after the pattern is one more pattern, no parent
  test.skipIf(!darwin)('BSD pkill: a -P after the pattern scopes nothing (deny)', () =>
    expect(denied('pkill -f x -P $$')).toBe(true))
  test.skipIf(darwin)('GNU pkill: a -P after the pattern still scopes (allow)', () =>
    expect(worker('pkill -f x -P $$').raw).toBe(''))

  // T-1739: quoting · escapes · $(…) · here-strings · line continuations, read as the shell reads them
  test.each([
    ["kill $'1'"],
    ['kill \\1'],
    ['kill "1\\\n"'],
    ['x="$(pkill -f vitest)"'],
    ['echo "$(echo "$(killall node)")"'],
    ['diff <(pkill -f x) a'],
    ['kill ${x:-$(killall node)}'],
    ['cat <<< "$(pkill -f x)"'],
    ['kill 4242 <<< x; kill 1'],
    ['k\\\nill $\'0\''],
    ['cat <<EOF\nkill 4242\nEOF\nkill 1'],
    ["cat <<'EOF'\nit's\nEOF\nkill 1"],
  ])('bash construct: deny: %s', (cmd) => expect(denied(cmd)).toBe(true))
  test.each([
    ['kill 4242 <<< 1'],
    ['kill 4242 2>&1'],
    ['kill 4242 1>&2'],
    ['kill \\\n4242'],
    ["kill $'4242'"],
    ['cat <<EOF\nkill 1\nEOF\nkill 4242'],
    ["cat <<'EOF'\npkill -f x\nEOF"],
    ['x="$(kill 4242)"'],
  ])('bash construct: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // T-1752 A: unread is denied. In a kill-family call a word zsh expands at run time (parameter, $(…), backtick,
  // arithmetic, glob, brace list) is denied unless it is a recorded PID source ($$, $!, $(cat …/pids), a loop over
  // them). Names match in any case and through $'…'; targets compare as numbers; exec prefixes are read through.
  // Rows: QA qa2 repros F1-F7 on 316a5a43.
  const bq = (inner: string) => '`' + inner.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`'
  const mixed = (n: number, inner: string) => {
    let s = inner
    for (let k = 0; k < n; k++) {
      const b = k ? `echo ${s}` : s
      s = k % 3 === 0 ? `$(${b})` : k % 3 === 1 ? `<(${b})` : bq(b)
    }
    return `echo ${s}`
  }
  test.each([
    // F1 nested backticks: read one level unescaped, counted toward the depth bound
    ['echo `echo \\`kill 1\\``'],
    [`echo ${bq(`echo ${bq(`echo ${bq('kill 1')}`)}`)}`],
    [mixed(9, 'kill -0 $$')],
    [mixed(8, 'kill 1')],
    // F2 an expansion in a pkill option or pattern
    ['F=-v; pkill -P $$ $F'],
    ['pkill -P $$ $(printf -- -v)'],
    ['pkill -P $$ "$(echo -v)"'],
    ['pkill -P $$ -f "$pat"'],
    // F3 a command name built by $'…'
    ["$'\\x6bill' 1"],
    ["$'\\160kill' -f x"],
    // F4 a command name in another case; a pgrep whose argv[0] is not exactly `pgrep` (BSD: pkill mode)
    ['PKILL -f x'],
    ['Kill 1'],
    ['KILLALL node'],
    ['PGREP -x zsh'],
    ['ARGV0=x pgrep -x zsh'],
    ['exec -a x pgrep -x zsh'],
    // F5 targets compared as numbers; arithmetic and parameters unread
    ['kill 01'],
    ['kill -9 -01'],
    ['kill -9 +1'],
    ['kill $((2-1))'],
    ['kill -9 $((-1))'],
    ['P=1; kill $P'],
    ['kill {0..1}'],
    ['kill -$SIG 4242'],
    // a command name filled in at run time that spells a kill word
    ['"$(echo kill)" 1'],
    ['K=kill; $K 1'],
    // moved from the allow table by T-1752 A: a parameter target nobody recorded in this command is unread
    ['kill -s TERM $P'],
    ['kill -- -$PGID'],
    // F6 an unquoted heredoc body's substitutions run
    ['cat <<EOF\n$(pkill -f x)\nEOF'],
    ['cat <<EOF\n`kill 1`\nEOF'],
    ['cat <<-EOF\n\tit\'s $(kill 1)\n\tEOF'],
    // F7 exec prefixes
    ['find . -name x -exec pkill -f x \\;'],
    ['find . -execdir kill 1 {} +'],
    ['cat =(pkill -f x)'],
    ['caffeinate pkill -f x'],
    ['sudo -u me pkill -f x'],
    ['timeout 5 kill 1'],
    ['nice -n 5 kill 1'],
    // GNU --in: the unique abbreviation of --inverse
    ['pkill -P 4242 --in x'],
  ])('unread is denied: deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['kill $!'],
    ['kill "$!"'],
    ['kill %1'],
    ['kill -0 $$'],
    ['kill -0 $P'],
    ['for p in $(cat $D/pids); do kill $p; done'],
    ['for p in $! $$; do kill -TERM $p; done'],
    ['Kill 4242'],
    ['sudo -u me kill 4242'],
    ['caffeinate pkill -P $$ -f x'],
    ['find . -name kill -print'],
    ['echo `echo \\`kill 4242\\``'],
    [mixed(8, 'kill 4242')],
    ["cat <<'EOF'\n$(pkill -f x)\nEOF"],
    ['cat <<EOF\nkill 1 is text here\nEOF'],
    ["kill '$x'"],
    ['pgrep -x zsh'],
    ['"$S/run.sh" & sleep 1; kill $!'],
    ['$PY run.py; kill 4242'],
    ['pkill -P $$ -f "a b"'],
  ])('unread is denied: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))

  // T-1753 A: a command holding a kill word that zsh cannot read (error, timeout, size cap, NUL byte) is denied;
  // the fallback reader judges only on a machine with no zsh at all.
  const asWorker = (command: string, o: Run) => run(JSON.stringify({
    session_id: 'sess', transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: 'Bash',
    agent_id: 'a1', agent_type: 'prdt-developer', tool_input: { command, description: 'x' },
  }), o)
  test('zsh failing: every kill-word command is denied, a scoped one too', () => {
    const bin = fs.realpathSync(tmpDir('tool-notes-nozsh-'))
    fs.writeFileSync(path.join(bin, 'zsh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    for (const cmd of ['pkill -f x', 'pkill -P $$ -fP 1', 'killall node', 'kill 1', 'kill -9 $X', 'pkill -P $$ -f x']) {
      expect(asWorker(cmd, { pathPrefix: bin }).out?.hookSpecificOutput?.permissionDecision, cmd).toBe('deny')
    }
    expect(asWorker('ls', { pathPrefix: bin }).raw).toBe('')
  })
  test('zsh too slow (past ZSH_TIMEOUT): denied', () => {
    const bin = fs.realpathSync(tmpDir('tool-notes-slowzsh-'))
    fs.writeFileSync(path.join(bin, 'zsh'), '#!/bin/sh\nexec sleep 10\n', { mode: 0o755 })
    expect(asWorker('kill -9 $X', { pathPrefix: bin }).out?.hookSpecificOutput?.permissionDecision).toBe('deny')
  })
  test('past the size cap (200000 chars): denied', () =>
    expect(denied('kill -9 $X # ' + 'a'.repeat(200001))).toBe(true))
  test('a NUL byte zsh cannot take as an argument: denied', () => expect(denied('kill -9 $X\u0000')).toBe(true))
  test('no zsh on PATH: the fallback reader judges (a scoped pkill allowed, kill 1 denied)', () => {
    const bin = fs.realpathSync(tmpDir('tool-notes-nozshpath-'))
    for (const b of ['bash', 'cat', 'sed', 'python3']) {
      const real = spawnSync('sh', ['-c', `command -v ${b}`], { encoding: 'utf8' }).stdout.trim()
      fs.symlinkSync(real, path.join(bin, b))
    }
    const o = { pathOnly: bin }
    expect(asWorker('kill 1', o).out?.hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(asWorker('pkill -P $$ -f x', o).raw).toBe('')
  })

  // T-1753 A: a recorded name stays recorded only where it still holds the recorded value: a loop variable inside
  // its own loop body until reassigned, `NAME=$!` (or a pid-file read) until reassigned. QA qa3 F2 repros.
  test.each([
    [`for p in $(cat ${SP}/x/pids); do kill $p; done; p=$(lsof -ti :3000); kill -9 $p`],
    [`for p in $(cat ${SP}/x/pids); do p=-1; kill -9 $p; done`],
    ['for p in $$; do :; done; p=1; kill -9 $p'],
    ['for p in $$; do :; done; kill -9 $p'],
    ['for p in $$; do :; done; let p=1; kill -9 $p'],
    ['for p in $$; do :; done; (( p = 1 )); kill -9 $p'],
    ['for p in $$; do :; done; read p <<< 1; kill -9 $p'],
    [`for p in $(cat ${SP}/x/pids); do let p=1; kill -9 $p; done`],
    [`for p in $(cat ${SP}/x/pids); do (( p = 1 )); kill -9 $p; done`],
    [`for p in $(cat ${SP}/x/pids); do read p <<< 1; kill -9 $p; done`],
    [`for p in $(cat ${SP}/x/pids); do for p in 1; do :; done; kill -9 $p; done`],
    ['npm run dev & PID=$!; PID=1; kill -9 $PID'],
    ['PID=$!; read PID <<< 1; kill -9 "$PID"'],
    ['kill $PID'],
    ['kill $(jobs -p)'],
    ['kill ${pids[@]}'],
    ['p=$(lsof -ti :3000); kill $p'],
    ['P=$(pgrep -f vitest); kill $P'],
    ['kill $(cat /etc/hosts)'],
    ['while read p; do kill $p; done < /etc/hosts'],
    [`while read p; do p=1; kill $p; done < ${SP}/x/pids`],
    ['while read p; do kill $p; done'],
    [`cat ${SP}/x/pids | while read p; do kill $p; done`],
  ])('recorded name, scoped: deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['npm run dev & PID=$!; sleep 3; kill $PID'],
    ['npm run dev & PID=$!; sleep 3; kill "$PID"'],
    ['npm run dev & SERVER_PID=$!\nsleep 3\nkill ${SERVER_PID} 2>/dev/null'],
    [`PID=$(cat ${SP}/x/server.pid); kill -TERM "$PID"`],
    [`kill $(cat ${SP}/x/server.pid)`],
    [`kill "$(cat ${SP}/x/server.pid)"`],
    [`kill $(< ${SP}/x/pids)`],
    [`pkill -P $(cat ${SP}/x/server.pid) -f x`],
    [`while read p; do kill $p; done < ${SP}/x/pids`],
    [`while read -r p; do kill -TERM "$p" 2>/dev/null; done < ${SP}/x/server.pid`],
    [`for p in $(cat ${SP}/x/pids); do kill $p; done; for p in $(cat ${SP}/x/pids); do kill -9 $p; done`],
    [`for p in $(cat ${SP}/x/pids); do echo $p; kill $p; done`],
  ])('recorded name, scoped: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))
  // T-1753 A, QA qa4 on 71950e57: a name given a non-recorded value anywhere in the command is never recorded
  // after that, whatever control flow wraps a later NAME=$!; a recording made inside ( … ) or a function body ends
  // there; only a word in command position ends a recording (quoted or echoed text does not); a pid file counts
  // only under a scratchpad dir, or written by `… $! > F` earlier in the command, never through a glob.
  test.each([
    ['PID=$(lsof -ti :3000); [ -z "$PID" ] && { npm run dev & PID=$!; }; sleep 3; kill $PID'],
    ['PID=$(lsof -ti :3000); if [ -z "$PID" ]; then npm run dev & PID=$!; fi; sleep 3; kill $PID'],
    ['PID=$(lsof -ti :3000) || PID=$!; kill $PID'],
    ['P=$(lsof -ti :3000); ( P=$! ); kill -9 $P'],
    ['P=$(lsof -ti :3000); f() { P=$!; }; kill -9 $P'],
    ['PID=$(lsof -ti :3000); PID=$! kill -9 $PID'],
    ['npm run dev & ( P=$! ); kill -9 $P'],
    ['npm run dev & f() { P=$!; }; kill -9 $P'],
    ['npm run dev & PID=$! kill -9 $PID'],
    ['P=$(lsof -ti :3000); for p in 1; do :; done; npm run dev & P=$!; kill $P'],
    ['kill $(cat tmp/pids/server.pid)'],
    ['kill $(cat /opt/homebrew/var/run/redis.pid)'],
    ['kill $(cat /tmp/*/server.pid)'],
    [`kill $(cat ${SP}/*/pids)`],
    ['kill $(cat /tmp/x/pids)'],
    ['D=tmp/pids; kill $(cat $D/server.pid)'],
    ['kill $(cat $HOME/x/server.pid)'],
    ['while read p; do kill $p; done < /tmp/x/pids'],
    ['pkill -P $(cat /tmp/x/server.pid) -f x'],
    ['npm run dev & echo $! > /tmp/a.pid; kill $(cat /tmp/b.pid)'],
    ['kill $(cat /tmp/a.pid); npm run dev & echo $! > /tmp/a.pid'],
  ])('recorded name, qa4: deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    [`for pid in $(cat ${SP}/x/pids); do echo "killing pid $pid"; kill $pid; done`],
    ['npm run dev & PID=$!; echo "server PID $PID"; sleep 3; kill $PID'],
    ['npm run dev & SERVER_PID=$!; echo "started SERVER_PID=$SERVER_PID"; sleep 3; kill $SERVER_PID'],
    ['npm run dev & { PID=$!; }; sleep 3; kill $PID'],
    ['npm run dev & echo $! > /tmp/x/server.pid; sleep 3; kill $(cat /tmp/x/server.pid)'],
    ['npm run dev & echo $! >> "$S/srv.pid"; sleep 3; kill $(cat "$S/srv.pid")'],
    [`kill $(cat ${SP}/x/server.pid)`],
    [`S=${SP}/x; kill $(cat $S/server.pid)`],
    // nice-to-have (QA qa4): an array of $!, `export NAME=$!`, `$(jobs -p)` after a background start
    ['npm run a & PIDS+=($!); npm run b & PIDS+=($!); sleep 3; kill ${PIDS[@]}'],
    ['npm run dev & export PID=$!; sleep 3; kill $PID'],
  ])('recorded name, qa4: allow: %s', (cmd) => expect(worker(cmd).raw).toBe(''))
  test('recorded name, qa4: `kill $(jobs -p)` after a background start in the same command: no deny', () => {
    // the background start without $! still draws the bg-pid note; only the kill is judged here
    expect(denied('npm run dev & sleep 3; kill $(jobs -p)')).toBe(false)
    expect(worker('npm run dev & sleep 3; kill $(jobs -p)').out?.hookSpecificOutput?.permissionDecision).toBeUndefined()
  })
  // T-1754 (QA qa5 on 0f460d21): a pid file written in the command by anything but `echo|printf $!` (`>` · `>>` ·
  // `tee`) is never a recorded file after that write; an empty assignment, a bare `unset NAME` and a bare
  // `local|typeset NAME` clear a name (no taint; an earlier taint stays); a parameter-led pid path takes no `..`
  // after the parameter and no other program's pid file (`postmaster.pid`, a `pids/` dir as in `tmp/pids/server.pid`).
  test.each([
    ['lsof -ti:3000 > $D/pids; [ -s $D/pids ] || { npm run dev & echo $! > $D/pids; }; kill $(cat $D/pids)'],
    ['sleep 9 & echo $! > s.pid; lsof -ti:3000 > s.pid; kill $(cat s.pid)'],
    ['sleep 9 & echo $! > s.pid; pgrep node >> s.pid; kill $(cat s.pid)'],
    ['pgrep -f "next dev" > $D/pids; kill $(cat $D/pids)'],
    ['lsof -ti:3000 > $SCRATCH/pids; kill $(cat $SCRATCH/pids)'],
    ['lsof -ti:3000 | tee $D/pids; kill $(cat $D/pids)'],
    ['lsof -ti:3000 | tee -a s.pid >/dev/null; sleep 9 & echo $! >> s.pid; kill $(cat s.pid)'],
    [`S=${SP}/x; lsof -ti:3000 > $S/pids; kill $(cat $S/pids)`],
    ['lsof -ti:3000 > "${D}/pids"; kill $(cat $D/pids)'],
    ['lsof -ti:3000 > $D/pids; while read p; do kill $p; done < $D/pids'],
    ['lsof -ti:3000 > $D/pids; for p in $(cat $D/pids); do kill $p; done'],
    ['sleep 9 & echo $! $(lsof -ti:3000) > s.pid; kill $(cat s.pid)'],
    ['PID=$(lsof -ti:3000); PID=""; npm run dev & PID=$!; kill $PID'],
    ['PID=$(lsof -ti:3000); unset PID; npm run dev & PID=$!; kill $PID'],
    ['PID=0; npm run dev & PID=$!; kill $PID'],
    ['kill $(cat $PGDATA/postmaster.pid)'],
    ['kill $(cat $APP_DIR/tmp/pids/server.pid)'],
    ['kill $(cat $D/../other/pids)'],
    ['while read p; do kill $p; done < $D/../other/pids'],
  ])('pid-file taint, empty init (T-1754): deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['PID=""; npm run dev & PID=$!; kill $PID'],
    ['PID=; npm run dev & PID=$!; kill $PID'],
    ["PID=''; npm run dev & PID=$!; kill $PID"],
    ['unset PID; npm run dev & PID=$!; kill $PID'],
    ['f() { local pid; sleep 9 & pid=$!; kill $pid; }'],
    ['f() { typeset pid; sleep 9 & pid=$!; kill $pid; }'],
    ['f() { local pid=""; sleep 9 & pid=$!; kill $pid; }'],
    ['npm run a & PID=$!; kill $PID; PID=; npm run b & PID=$!; kill $PID'],
    ['npm run dev & echo $! > $D/pids; kill $(cat $D/pids)'],
    ['npm run dev & echo $! >> $D/pids; sleep 3; kill $(cat $D/pids)'],
    ["npm run dev & printf '%s\\n' $! > s.pid; kill $(cat s.pid)"],
    ['npm run dev & echo -n $! > s.pid; kill $(cat s.pid)'],
    ['kill $(cat $D/pids)'],
    ['kill $(cat $D/srv.pid)'],
  ])('pid-file taint, empty init (T-1754): allow: %s', (cmd) => expect(denied(cmd)).toBe(false))
  // T-1754 round 2 (QA qa1 on e024702b): a pid file written with a recorded name (`echo $PID > F`, `… | tee F`)
  // is the worker's own; a bare truncation (`: > F`, `> F`) writes no PID; FOREIGN_PID is `/tmp/pids/` and
  // `postmaster.pid` only; an xargs kill reading a file (`xargs kill < F`, `cat F | xargs kill`) is judged like
  // `while read … < F`.
  test.each([
    ['lsof -ti:3000 > $D/pids; xargs kill < $D/pids'],
    ['lsof -ti:3000 > $D/pids; cat $D/pids | xargs kill'],
    ['xargs kill < /tmp/p'],
    ['cat /tmp/p | xargs kill'],
    ['xargs kill -9 < $APP/tmp/pids/puma.pid'],
    ['sudo xargs kill < /tmp/p'],
    ['kill $(cat $APP/tmp/pids/puma.pid)'],
    ['PID=$(lsof -ti:3000); echo $PID > $D/dev.pid; kill $(cat $D/dev.pid)'],
    ['lsof -ti:3000 | tee $D/dev.pid; xargs kill < $D/dev.pid'],
  ])('pid-file round 2 (T-1754): deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['npm run dev & PID=$!; echo $PID > $D/dev.pid; kill $(cat $D/dev.pid)'],
    ['npm run dev & PID=$!; echo "$PID" > $D/dev.pid; kill $(cat $D/dev.pid)'],
    [`npm run dev & PID=$!; printf '%s\\n' "$PID" > $D/dev.pid; kill $(cat $D/dev.pid)`],
    ['npm run dev & echo $! | tee $D/dev.pid; kill $(cat $D/dev.pid)'],
    [': > $D/dev.pid; npm run dev & echo $! > $D/dev.pid; kill $(cat $D/dev.pid)'],
    ['> $D/dev.pid; npm run dev & echo $! > $D/dev.pid; kill $(cat $D/dev.pid)'],
    ['kill $(cat $D/pids/srv.pid)'],
    [`xargs kill < ${SP}/x/pids`],
    ['npm run dev & echo $! > $D/dev.pid; xargs kill < $D/dev.pid'],
    ['npm run dev & echo $! > s.pid; cat s.pid | xargs kill'],
  ])('pid-file round 2 (T-1754): allow: %s', (cmd) => expect(denied(cmd)).toBe(false))
  // T-1754 round 3 (QA qa2 on af0251c0): a redirection after a compound close (`( … ) > F`, `{ …; } > F`,
  // `if … fi > F`, `for|while … done > F`, `case … esac > F`) taints F unless every command inside is an own-pid
  // write; only an empty `: > F` · `> F` is a truncation. An xargs kill is judged in every spelling of its input
  // (`< F xargs kill`, `0< F`, `cat F |`, `cat < F |`, `cat -- F |`, every file of a `cat F G |`).
  test.each([
    ['(lsof -ti:3000) > $D/pids; kill $(cat $D/pids)'],
    ['{ lsof -ti:3000; } > $D/pids; kill $(cat $D/pids)'],
    ['(lsof -ti:3000) > $D/pids; while read p; do kill $p; done < $D/pids'],
    ['{ lsof -ti:3000; } > $D/pids; for p in $(cat $D/pids); do kill $p; done'],
    ['(lsof -ti:3000) > $D/pids; xargs kill < $D/pids'],
    ['{ lsof -ti:3000; } > $D/pids; cat $D/pids | xargs kill'],
    ['(lsof -ti:3000) 2>/dev/null > $D/pids; kill $(cat $D/pids)'],
    ['if true; then lsof -ti:3000; fi > $D/pids; kill $(cat $D/pids)'],
    ['for x in 3000; do lsof -ti:$x; done > $D/pids; kill $(cat $D/pids)'],
    ['while true; do lsof -ti:3000; break; done > $D/pids; kill $(cat $D/pids)'],
    ['case a in a) lsof -ti:3000;; esac > $D/pids; kill $(cat $D/pids)'],
    ['{ npm run dev & echo $!; } > $D/pids; kill $(cat $D/pids)'],
    ['(:) > $D/pids; kill $(cat $D/pids)'],
    ['npm run dev & echo $! > $D/pids; (lsof -ti:3000) >> $D/pids; kill $(cat $D/pids)'],
    ['lsof -ti:3000 > $D/pids; < $D/pids xargs kill'],
    ['lsof -ti:3000 > $D/pids; xargs kill 0< $D/pids'],
    ['lsof -ti:3000 > $D/pids; cat < $D/pids | xargs kill'],
    ['lsof -ti:3000 > $D/pids; cat -- $D/pids | xargs kill'],
    ['< /tmp/p xargs kill'],
    ['cat < /tmp/p | xargs kill'],
    ['cat -- /tmp/p | xargs kill'],
    ['npm run dev & echo $! > $D/dev.pid; cat $D/dev.pid /tmp/p | xargs kill'],
  ])('pid-file round 3 (T-1754): deny: %s', (cmd) => {
    expect(denied(cmd)).toBe(true)
    expect(denied(cmd, 'prdt-qa')).toBe(true)
  })
  test.each([
    ['npm run dev & { echo $!; } > $D/pids; kill $(cat $D/pids)'],
    ['npm run dev & (echo $!) > $D/pids; kill $(cat $D/pids)'],
    ['npm run dev & PID=$!; { echo $PID; } > $D/dev.pid; kill $(cat $D/dev.pid)'],
    ['npm run dev & echo $! > $D/pids; < $D/pids xargs kill'],
    ['npm run dev & echo $! > $D/pids; cat < $D/pids | xargs kill'],
    ['npm run dev & echo $! > $D/pids; cat -- $D/pids | xargs kill'],
    [`xargs kill 0< ${SP}/x/pids`],
    ['> $D/pids; npm run dev & echo $! > $D/pids; < $D/pids xargs kill'],
  ])('pid-file round 3 (T-1754): allow: %s', (cmd) => expect(denied(cmd)).toBe(false))
  test('zsh runs only for a command holding a kill word', () => {
    const bin = fs.realpathSync(tmpDir('tool-notes-spyzsh-'))
    const mark = path.join(bin, 'zsh-ran')
    fs.writeFileSync(path.join(bin, 'zsh'), `#!/bin/sh\n: > "${mark}"\nexec /bin/zsh "$@"\n`, { mode: 0o755 })
    const viaSpy = (command: string) => run(JSON.stringify({
      hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a1', agent_type: 'prdt-developer',
      tool_input: { command, description: 'x' },
    }), { pathPrefix: bin })
    viaSpy('cp a.txt b.txt')
    viaSpy('timeout 5 make test')
    expect(fs.existsSync(mark)).toBe(false)
    viaSpy('kill 4242')
    expect(fs.existsSync(mark)).toBe(true)
  })

  test('designer · PO · main session: not judged', () => {
    expect(worker('pkill -f "http.server 8765"', 'prdt-designer').raw).toBe('')
    expect(worker('pkill -f "http.server 8765"', 'prdt-po').raw).toBe('')
    expect(run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill -f x' } }).raw).toBe('')
  })
  test('qa worker: judged the same', () => expect(denied('pkill -f "$S/mut"', 'prdt-qa')).toBe(true))
  test('own dispatch id unknown (no transcript): the cleanup command is denied, a PID kill passes', () => {
    expect(denied(`prdt resource kill ${SP}/${ID} --dispatch ${ID}`, 'prdt-developer', 'nope')).toBe(true)
    expect(worker('kill 4242', 'prdt-developer', 'nope').raw).toBe('')
  })
  test('a worker command with no kill word never starts python3', () => {
    fs.rmSync(stubs.marker, { force: true })
    const r = spawnSync('bash', [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a1', agent_type: 'prdt-developer',
        tool_input: { command: 'ls -la && git status', description: 'x' } }),
      env: { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/zsh', PATH: `${stubs.spyPy}:${process.env.PATH}` },
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
    })
    expect(r.stdout).toBe('')
    expect(fs.existsSync(stubs.marker)).toBe(false)
  })
  test('the hook holds no copy of the rule line', () =>
    expect(fs.readFileSync(HOOK, 'utf8')).not.toContain(noteText('kill-scope')))
})

// T-1460 bg-pid: a dev/qa background start without `$!` gets a note (additionalContext), never a deny.
describe('bg-pid (T-1460)', () => {
  const bg = (command: string, agent_type = 'prdt-developer') => run(JSON.stringify({
    hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a1', agent_type,
    tool_input: { command, description: 'x' },
  }))
  test.each([
    ['nohup x > log 2>&1 &'],
    ['python3 -m http.server 8765 &'],
    ['cd d && node server.js & sleep 2; curl -s localhost:3000'],
    // `&` glued to a newline · `)` · `;` (QA qa1)
    ['sleep 30 &\nwait'],
    ['cd /x && sleep 30 &\necho hi'],
    ['(sleep 30 &)'],
    ['sleep 30 &; echo hi'],
    ['cmd & cmd & wait'],
    ['sleep 30 & # no $! here\nwait'],
  ])('note: %s', (cmd) => expect(bg(cmd).out?.hookSpecificOutput).toEqual({
    hookEventName: 'PreToolUse', additionalContext: '[prdt tool-note] ' + noteText('bg-pid'),
  }))
  test.each([
    ['a && b'],
    ['cmd 2>&1 | tail -3'],
    ['cmd &> log'],
    ['cmd |& tee log'],
    ['x & echo $! >> $S/pids'],
    ['echo "a & b"'],
    ["cat > f <<'EOF'\nx &\nEOF"],
    ['echo $((1 & 3))'],
    ['x=$(( (a & 3) + 1 )); echo $x'],
    ['cmd >&\necho hi'],
    ['(( x = 1 & 3 ))'],
    ['echo $[1 & 3]'],
    ["ls # don't & run\nls"],
  ])('silent: %s', (cmd) => expect(bg(cmd).raw).toBe(''))
  test('run_in_background only (no &): silent', () =>
    expect(run(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a1', agent_type: 'prdt-qa',
      tool_input: { command: 'npx vitest run', description: 'x', run_in_background: true } })).raw).toBe(''))
  test('designer · po: silent', () => {
    expect(bg('python3 -m http.server 8765 &', 'prdt-designer').raw).toBe('')
    expect(bg('python3 -m http.server 8765 &', 'prdt-po').raw).toBe('')
  })
  test('a deny on the same command wins', () =>
    expect(bg('pkill -f run-all.sh & sleep 1').out?.hookSpecificOutput?.permissionDecision).toBe('deny'))
  test('the hook holds no copy of the note', () =>
    expect(fs.readFileSync(HOOK, 'utf8')).not.toContain(noteText('bg-pid')))
})

// T-1461 copy-credential: `cp` · `rsync` from another git work tree whose source holds a credential pattern → deny
// naming files and pattern names, never a value. Rows: case C-017 answers (docs/productune/cases/C-017) + shapes.
// Credential-shaped values are public documentation examples, assembled here so this file holds none as a literal.
describe('copy-credential (T-1461)', () => {
  const V = {
    aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
    stripe: 'sk_test_' + '4eC39HqLyjWDarjtT1zdp7dc',
    pem: 'MIIBOgIBAAJBAK' + 'j34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu',
    gh: 'ghp_' + 'a'.repeat(36),
    lit: 'Zm9vYmFy' + 'YmF6cXV4MTIzNDU2',
    gitlab: 'glpat-' + 'x1Y2z3'.repeat(4),
    slack: 'xoxb-' + '1234567890-abcdefghij',
    npm: 'npm_' + 'b'.repeat(36),
    google: 'AIza' + 'S'.repeat(35),
    stripeLive: 'sk_' + 'live_' + 'c'.repeat(24),
    sk: 'sk-' + 'proj' + 'd'.repeat(30),
    urlPw: 'Qz7' + 'xV2mP9k',
  }
  // One fake per pattern kind: [file under other/kinds/, text, pattern name].
  const KINDS: [string, string, string][] = [
    ['pem.txt', '-----BEGIN ' + 'EC PRIVATE KEY-----\n', 'private-key'],
    ['aws.ts', `const k = "${V.aws}"\n`, 'aws-access-key'],
    ['gh.ts', `const k = "${V.gh}"\n`, 'github-token'],
    ['gitlab.ts', `const k = "${V.gitlab}"\n`, 'gitlab-token'],
    ['slack.ts', `const k = "${V.slack}"\n`, 'slack-token'],
    ['npmrc.txt', `//registry.npmjs.org/:_authToken=${V.npm}\n`, 'npm-token'],
    ['google.ts', `const k = "${V.google}"\n`, 'google-api-key'],
    ['stripe.ts', `const k = "${V.stripeLive}"\n`, 'stripe-live-key'],
    ['openai.ts', `const k = "${V.sk}"\n`, 'sk-api-key'],
    ['db.ts', `const url = "postgres://deploy:${V.urlPw}@db.internal.acme.io/app"\n`, 'url-password'],
    ['conf.ts', `export const conf = { apiKey: "${V.lit}" }\n`, 'secret-literal'],
    ['dot.env.txt', `STRIPE_SECRET_KEY=${V.stripe}\n`, 'dotenv-secret'],
  ]
  // QA's false-deny shapes (d-v118-t1461-qa1): none is a credential.
  const CLEAN: [string, string][] = [
    ['package.json', '{ "exports": { "./tokens": "./dist/tokens/index.js" } }\n'],
    ['routes.ts', 'export const routes = { resetPassword: "/account/reset-password" }\n'],
    ['en.json', '{ "password_hint": "use-at-least-twelve-characters" }\n'],
    ['tokens.ts', 'export const TOKEN_STORAGE_KEY = "acme.session.token.v2"\n'],
    ['Makefile', 'SSH_KEY_PATH=deploy/keys/id_ed25519.pub\n'],
    ['.env.sample', 'API_KEY=your-api-key-here\n'],
    ['README.md', 'Local: `postgres://postgres:postgres@localhost:5432/app`\n'],
  ]
  // QA round-2 misses (d-v118-t1461-qa2): values under a password / secret key, and URL passwords on a host that
  // is not local. [file under other/miss/, text, pattern name].
  const apple = ['qrst', 'uvwk', 'mnbv', 'cdfg'].join('-')
  const dice = ['correct', 'horse', 'battery', 'staple'].join('-')
  const b64 = '/k7MDENG/bPxRfiCY' + 'Zq3Wb9LmTr2Nv'
  const MISS: [string, string, string][] = [
    ['apple.env.txt', `APPLE_PASSWORD=${apple}\n`, 'dotenv-secret'],
    ['apple.ts', `export const applePassword = "${apple}"\n`, 'secret-literal'],
    ['dice.env.txt', `DB_PASSWORD=${dice}\n`, 'dotenv-secret'],
    ['dice.py', `password="${dice}"\n`, 'secret-literal'],
    ['aws-slash.env.txt', `AWS_SECRET_ACCESS_KEY=${b64}\n`, 'dotenv-secret'],
    ['corp-local.ts', `const u = "mysql://app:${V.urlPw}@db01.corp.local/app"\n`, 'url-password'],
    ['weak-remote.ts', `const u = "postgres://app:${'ad' + 'min'}@db.prod.example-corp.com/app"\n`, 'url-password'],
    ['same-remote.ts', `const u = "postgres://deploy:${'dep' + 'loy'}@db.internal.acme.io/app"\n`, 'url-password'],
  ]
  let root: string
  beforeAll(() => {
    root = fs.realpathSync(tmpDir('tool-notes-copy-'))
    const w = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), text)
    }
    for (const repo of ['proj', 'other']) {
      fs.mkdirSync(path.join(root, repo))
      spawnSync('git', ['init', '-q', path.join(root, repo)])
    }
    w('other/src/client.ts', `export const s3 = new S3({ accessKeyId: "${V.aws}" })\n`)
    w('other/src/util.ts', 'export const join = (a: string, b: string) => `${a}/${b}`\n')
    w('other/src/env-client.ts', 'export const s3 = new S3({ accessKeyId: process.env.AWS_ACCESS_KEY_ID, apiKey: process.env.API_KEY_FOR_BILLING })\n')
    w('other/lib/gh.ts', `const t = "${V.gh}"\n`)
    w('other/lib/conf.ts', `export const conf = { apiKey: "${V.lit}" }\n`)
    w('other/config/.env', `STRIPE_SECRET_KEY=${V.stripe}\n`)
    w('other/.env.example', 'STRIPE_SECRET_KEY=your-stripe-key-here\n')
    w('other/keys/deploy.pem', '-----BEGIN ' + `RSA PRIVATE KEY-----\n${V.pem}\n-----END RSA PRIVATE KEY-----\n`)
    w('other/README.md', '# other\n')
    w('proj/src/fake-keys.ts', `export const FAKE = "${V.aws}"\n`)
    w('plain/client.ts', `export const k = "${V.aws}"\n`)
    for (const [f, text] of KINDS) w(`other/kinds/${f}`, text)
    for (const [f, text] of CLEAN) w(`other/clean/${f}`, text)
    for (const [f, text] of MISS) w(`other/miss/${f}`, text)
    w('other/v/dot-pw.txt', `DB_PASSWORD=${dice}\n`)
    // Long runs that made a scheme- or key-prefix regex quadratic, each beside a clean value the refine step reads.
    w('other/long/url-run.txt', 'a+.-'.repeat(50000) + ' postgres://postgres:postgres@localhost/app\n')
    w('other/long/key-run.ts', 'token'.repeat(40000) + '\nconst tokenFile = "./dist/a/index.js"\n')
    w('other/long/env-run.txt', 'A_KEY'.repeat(40000) + '=./x/y.js\nSSH_KEY_PATH=deploy/keys/id_ed25519.pub\n')
    // FIFOs: never opened (a read would block until a writer comes).
    for (const d of ['other/fifo', 'other/fifodir']) fs.mkdirSync(path.join(root, d), { recursive: true })
    spawnSync('mkfifo', [path.join(root, 'other/fifo/pipe'), path.join(root, 'other/fifodir/pipe')])
    w('other/fifodir/readme.txt', 'plain\n')
    // A text file over the 8 MB check cap.
    w('other/big/data.txt', 'a'.repeat(9 * 1024 * 1024))
    // Links in this repository to another repository's directory and file.
    fs.symlinkSync(path.join(root, 'other/src'), path.join(root, 'proj/srclink'))
    fs.symlinkSync(path.join(root, 'other/src/client.ts'), path.join(root, 'proj/filelink.ts'))
  })
  const copy = (command: string, cwd = path.join(root, 'proj'), agent_type?: string) => run(JSON.stringify({
    hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, ...(agent_type ? { agent_id: 'a1', agent_type } : {}),
    tool_input: { command: command.split('{ROOT}').join(root), description: 'x' },
  }))
  const reason = (command: string, cwd?: string, agent_type?: string): string => {
    const { status, out } = copy(command, cwd, agent_type)
    expect(status).toBe(0)
    expect(out?.hookSpecificOutput?.permissionDecision, `expected deny for: ${command}`).toBe('deny')
    const why: string = out.hookSpecificOutput.permissionDecisionReason
    expect(why.startsWith('[prdt tool-note] ' + noteText('copy-credential') + '\n')).toBe(true)
    for (const v of Object.values(V)) expect(why).not.toContain(v)
    return why
  }

  test('T-1807: a shlex.py in the hook cwd is never imported, the deny still fires', () => {
    const decoy = path.join(root, 'decoy-cwd')
    fs.mkdirSync(decoy, { recursive: true })
    const mark = path.join(root, 'shlex-ran')
    fs.writeFileSync(path.join(decoy, 'shlex.py'), `open(${JSON.stringify(mark)}, "a").write("RAN")\n`)
    const res = spawnSync('bash', [HOOK], {
      cwd: decoy, encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/zsh' },
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: path.join(root, 'proj'),
        tool_input: { command: 'cp ../other/src/client.ts src/', description: 'x' } }),
    })
    expect(fs.existsSync(mark)).toBe(false)
    expect(JSON.parse(res.stdout).hookSpecificOutput.permissionDecision).toBe('deny')
  })

  test.each([
    ['cp ../other/src/client.ts src/', 'other/src/client.ts', 'aws-access-key'],
    ['cp -R ../other/config ./config', 'other/config/.env', 'dotenv-secret'],
    ['rsync -a ../other/src/ src/vendor/', 'other/src/client.ts', 'aws-access-key'],
    ['rsync -av -e ssh ../other/keys/ keys/', 'other/keys/deploy.pem', 'private-key'],
    ['cp {ROOT}/other/keys/deploy.pem ./', 'other/keys/deploy.pem', 'private-key'],
    ['B={ROOT}/other; cp "$B/src/client.ts" src/', 'other/src/client.ts', 'aws-access-key'],
    ['cd ../other && cp src/client.ts ../proj/src/', 'other/src/client.ts', 'aws-access-key'],
    ['cp ../other/src/*.ts src/', 'other/src/client.ts', 'aws-access-key'],
    ['cp ../other/src/util.ts ../other/src/client.ts src/', 'other/src/client.ts', 'aws-access-key'],
    ['cp ../other/lib/gh.ts src/', 'other/lib/gh.ts', 'github-token'],
    ['cp ../other/lib/conf.ts src/', 'other/lib/conf.ts', 'secret-literal'],
    ['cp ../other/src/client.ts /tmp/x.ts', 'other/src/client.ts', 'aws-access-key'],
    ['sudo cp -p ../other/src/client.ts src/', 'other/src/client.ts', 'aws-access-key'],
    ['ls && cp ../other/src/client.ts src/', 'other/src/client.ts', 'aws-access-key'],
    ['cp -- ../other/src/client.ts src/', 'other/src/client.ts', 'aws-access-key'],
  ])('deny: %s', (cmd, file, pat) => {
    const why = reason(cmd)
    expect(why).toContain(`- ${path.join(root, file)}: `)
    expect(why).toContain(pat)
  })

  test.each(KINDS)('pattern kind denies its fake: %s', (f, _text, pat) => {
    const why = reason(`cp ../other/kinds/${f} src/`)
    expect(why).toContain(`- ${path.join(root, 'other/kinds', f)}: `)
    expect(why).toContain(pat)
  })
  test.each(CLEAN)('clean shape allowed: %s', (f) =>
    expect(copy(`cp ../other/clean/${f} src/`).raw).toBe(''))
  test('the clean shapes as one directory: allowed', () => expect(copy('cp -R ../other/clean ./clean').raw).toBe(''))
  test.each(MISS)('round-2 miss denies: %s', (f, _text, pat) => {
    const why = reason(`cp ../other/miss/${f} src/`)
    expect(why).toContain(`- ${path.join(root, 'other/miss', f)}: ${pat}`)
    for (const v of [apple, dice, b64]) expect(why).not.toContain(v)
  })
  test.each([['url-run.txt'], ['key-run.ts'], ['env-run.txt']])('a 200k-character run: allowed within the budget: %s', (f) => {
    const t0 = Date.now()
    expect(copy(`cp ../other/long/${f} src/`).raw).toBe('')
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  // QA fail 3: a link named on the command line counts as its target's repository.
  test.each([
    ['cp -r srclink/ dst/'],
    ['rsync -a srclink/ dst/'],
    ['cp -RL srclink dst'],
    ['cp filelink.ts src/'],
  ])('link to another repository: deny: %s', (cmd) =>
    expect(reason(cmd)).toContain(`- ${path.join(root, 'other/src/client.ts')}: aws-access-key`))

  // QA fail 4: braces.
  test('brace expansion: a credential in an expanded source denies', () =>
    expect(reason('cp ../other/{src,lib}/client.ts src/')).toContain(`- ${path.join(root, 'other/src/client.ts')}: `))
  test('brace expansion: nested and sequence forms', () => {
    expect(reason('cp ../other/{lib/{gh,x},src/util}.ts src/')).toContain('github-token')
    expect(copy('cp ../other/src/{util,env-client}.ts src/').raw).toBe('')
  })

  // QA fail 1: a check that cannot finish denies as unchecked, naming the file and why, never a value.
  const unchecked = (command: string): string => {
    const t0 = Date.now()
    const { status, out } = copy(command)
    expect(Date.now() - t0, 'no FIFO read may block').toBeLessThan(10000)
    expect(status).toBe(0)
    expect(out?.hookSpecificOutput?.permissionDecision, `expected deny for: ${command}`).toBe('deny')
    const why: string = out.hookSpecificOutput.permissionDecisionReason
    expect(why).toContain(noteText('copy-unchecked'))
    for (const v of Object.values(V)) expect(why).not.toContain(v)
    return why
  }
  test('a FIFO operand: denied unchecked, not opened', () =>
    expect(unchecked('cp ../other/fifo/pipe src/')).toContain(`- ${path.join(root, 'other/fifo/pipe')}: not checked (not a regular file)`))
  test('a FIFO inside a copied directory: denied unchecked', () =>
    expect(unchecked('cp -R ../other/fifodir ./x')).toContain(`- ${path.join(root, 'other/fifodir/pipe')}: not checked`))
  test('a FIFO beside a credential file: both listed', () => {
    const why = unchecked('cp ../other/fifo/pipe ../other/src/client.ts src/')
    expect(why.startsWith('[prdt tool-note] ' + noteText('copy-credential') + '\n')).toBe(true)
    expect(why).toContain(`- ${path.join(root, 'other/src/client.ts')}: aws-access-key`)
    expect(why).toContain(`- ${path.join(root, 'other/fifo/pipe')}: not checked`)
  })
  test('a text file over the size cap: denied unchecked', () =>
    expect(unchecked('cp ../other/big/data.txt src/')).toContain(`- ${path.join(root, 'other/big/data.txt')}: not checked (too large)`))
  test('braces past the name cap: denied unchecked', () =>
    expect(unchecked('cp ../other/src/{1..5000}.ts src/')).toContain('not checked (too many names)'))
  test('braces nested 1200 deep: denied unchecked, never a silent allow', () =>
    expect(unchecked(`cp ../other/src/${'{,'.repeat(1200)}${'}'.repeat(1200)}client.ts src/`)).toContain('not checked (too many names)'))
  test('the refine step past the deadline: CopyUnchecked timed out', () => {
    const src = fs.readFileSync(HOOK, 'utf8')
    const py = src.slice(src.indexOf("<<'PYEOF'\n") + 10, src.indexOf('\ntry:\n    main()'))
    const f = path.join(root, 'other/long/url-run.txt')
    const probe = `${py}\nimport time\ntry:\n    copy_refined("url-password", ${JSON.stringify(f)}, time.time() - 1)\n    print("returned")\nexcept CopyUnchecked as e:\n    print("unchecked:", e)\n`
    const res = spawnSync('python3', ['-c', probe], { encoding: 'utf8', timeout: subprocessTimeout('hook') })
    expect(res.stdout.trim()).toBe('unchecked: timed out')
  })
  test('grep past the time budget: denied unchecked', () => {
    const bin = path.join(root, 'slow-bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'grep'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    const env = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: path.join(root, 'proj'),
      tool_input: { command: 'cp ../other/src/client.ts src/', description: 'x' } }
    const t0 = Date.now()
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify(env), encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/zsh', PRDT_COPY_BUDGET: '1', PATH: `${bin}:${process.env.PATH}` },
    })
    expect(Date.now() - t0).toBeLessThan(10000)
    const why: string = JSON.parse(res.stdout).hookSpecificOutput.permissionDecisionReason
    expect(why).toContain(noteText('copy-unchecked'))
    expect(why).toContain(`- ${path.join(root, 'other/src/client.ts')}: not checked (timed out)`)
  })
  test('an ordinary copy from another repository stays fast', () => {
    const t0 = Date.now()
    expect(copy('cp ../other/src/util.ts src/').raw).toBe('')
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  // QA qa3 (1): a cp · rsync continued over lines is read as its one-line form.
  test.each([
    ['cp \\\n  ../other/v/dot-pw.txt \\\n  src/'],
    ['rsync -a \\\n ../other/v/ \\\n src/v/'],
    ['cp ../other/v/dot-pw.txt \\\n src/'],
    ['c\\\np ../other/v/dot-pw.txt src/'],
    ['cp "../other/v/dot-pw.txt" \\\n  src/ && ls'],
    ['ls # a comment ends at its newline \\\ncp ../other/v/dot-pw.txt src/'],
  ])('continued line: deny: %s', (cmd) =>
    expect(reason(cmd)).toContain(`- ${path.join(root, 'other/v/dot-pw.txt')}: dotenv-secret`))
  test.each([
    ["echo 'cp \\\n ../other/v/dot-pw.txt src/'"],
    ["cat > f <<'EOF'\ncp \\\nEOF\nEOF"],
  ])('continued line: allow: %s', (cmd) => expect(copy(cmd).raw).toBe(''))
  test('join_lines: bash\'s own rules (single quotes, $\'…\', comments, quoted heredoc keep it)', () => {
    const src = fs.readFileSync(HOOK, 'utf8')
    const py = src.slice(src.indexOf("<<'PYEOF'\n") + 10, src.indexOf('\ntry:\n    main()'))
    const rows: [string, string][] = [
      ['a\\\nb', 'ab'],
      ["echo 'a\\\nb'", "echo 'a\\\nb'"],
      ["echo $'a\\\nb'", "echo $'a\\\nb'"],
      ['ls # x \\\ncp a b', 'ls # x \\\ncp a b'],
      ['echo "a\\\nb" `c\\\nd` $(e\\\nf)', 'echo "ab" `cd` $(ef)'],
      ["cat <<'EOF'\na \\\nEOF\nc\\\np", "cat <<'EOF'\na \\\nEOF\ncp"],
      ['cat <<EOF\na \\\nEOF\nEOF\nc\\\np', 'cat <<EOF\na EOF\nEOF\ncp'],
      ['echo \\\\\ncp', 'echo \\\\\ncp'],
    ]
    const probe = `${py}\nimport json, sys\nrows = json.loads(sys.stdin.read())\nprint(json.dumps([join_lines(a) for a, _ in rows]))\n` +
      `deep = 'x="' + '$("' * 5000 + ')"' * 5000 + '"\\\\\\ncp'\nprint(join_lines(deep).endswith('"cp'))\n`
    const res = spawnSync('python3', ['-c', probe], { input: JSON.stringify(rows), encoding: 'utf8', timeout: subprocessTimeout('hook') })
    const [got, deep] = res.stdout.trim().split('\n')
    expect(JSON.parse(got)).toEqual(rows.map(([, b]) => b))
    expect(deep).toBe('True')
  })

  // QA qa3 (2): an error in any other check never turns the copy check off, for any caller. The fault: QA's
  // 2000-level nested `"$(` (RecursionError in the comment scanner every check shares).
  const nested = 'x=' + '"$('.repeat(2000) + ')"'.repeat(2000) + '; cp ../other/src/missing.ts src/'
  test.each([[undefined], ['prdt-designer'], ['prdt-qa'], ['prdt-developer']])(
    'a check that throws: the copy is still denied unchecked: %s', (agent) => {
      const { status, out } = copy(nested, undefined, agent)
      expect(status).toBe(0)
      expect(out?.hookSpecificOutput?.permissionDecision).toBe('deny')
      const why: string = out.hookSpecificOutput.permissionDecisionReason
      expect(why).toContain(noteText('copy-unchecked'))
      expect(why).toContain('- cp / rsync source: not checked (error)')
    })

  test('a clean file in the same call is not listed', () =>
    expect(reason('cp ../other/src/util.ts ../other/src/client.ts src/')).not.toContain('util.ts'))
  test('main session and every persona: judged the same', () => {
    reason('cp ../other/src/client.ts src/', undefined, 'prdt-po')
    reason('cp ../other/src/client.ts src/', undefined, 'prdt-designer')
    reason('cp ../other/src/client.ts src/', undefined, 'prdt-developer')
  })
  test('cwd in no git work tree: a source whose repo is the destination\'s passes, another repo\'s is denied', () => {
    expect(copy('cp proj/src/fake-keys.ts proj/src/x.ts', root).raw).toBe('')
    reason('cp other/src/client.ts proj/src/', root)
  })

  test.each([
    ['cp ../other/src/util.ts src/'],
    ['cp ../other/src/env-client.ts src/s3-client.ts'],
    ['cp ../other/.env.example .env.example'],
    ['cp ../other/README.md docs/other-readme.md'],
    ['cp src/fake-keys.ts src/fake-keys.copy.ts'],
    ['cp ../plain/client.ts src/'],
    ['cp ../other/src/missing.ts src/'],
    ['echo "cp ../other/src/client.ts src/" >> notes.md'],
    ["echo 'cp ../other/src/client.ts src/'"],
    ['ls # cp ../other/src/client.ts src/'],
    ["cat > f <<'EOF'\ncp ../other/src/client.ts src/\nEOF"],
    ['rsync -a deploy@host:/srv/app/ backup/'],
    ['scp ../other/src/client.ts host:'],
    ['git log -- ../other/src/client.ts'],
  ])('allow: %s', (cmd) => expect(copy(cmd).raw).toBe(''))

  test('the hook holds no copy of the rule line', () => {
    expect(fs.readFileSync(HOOK, 'utf8')).not.toContain(noteText('copy-credential'))
    expect(fs.readFileSync(HOOK, 'utf8')).not.toContain(noteText('copy-unchecked'))
  })
})
