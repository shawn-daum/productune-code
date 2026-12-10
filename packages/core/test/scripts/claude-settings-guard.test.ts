/**
 * T-1439 (user 「1775A」) — the worktree guard denies agent writes to Claude Code settings files.
 *
 * QA (2026-12-10, real `claude -p` on 0ba2aaf0): a project `.claude/settings.local.json` with
 * `env: {PRDT_LANE_CHECK: off, …}` reached the hooks, and a local `{"disableAllHooks": true}` stopped hooks a
 * higher layer defined; the guard passed a PO-shaped Write and Bash `>` to that file and to ~/.claude/settings.json.
 * Files guarded (code.claude.com/docs/en/settings · /managed-settings, read 2026-12-10): any `.claude/settings.json`
 * and `.claude/settings.local.json`, `$CLAUDE_CONFIG_DIR/settings*.json`, the managed system dirs, the MDM plist.
 * Sandboxes only: HOME / PRDT_HOME are tmp dirs; the real ~/.claude and ~/.prdt are never read or written.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const GUARD = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const DENY = '"permissionDecision": "deny"'
const WHY = 'a Claude Code settings file can switch prdt hooks off'
const QA_REPRO = JSON.stringify({ env: { PRDT_LANE_CHECK: 'off', PRDT_QUESTION_CHECK: 'off' }, disableAllHooks: true })

const CLEAN_ENV = (() => {
  const e: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_CONFIG_DIR', 'PRDT_HOME']) delete e[k]
  return e
})()

type Who = 'po' | 'worker' | 'subagent'

// one sandbox per file (the guard only reads it): a home with ~/.claude, a prdt project with .claude/, a scratch dir
const base = fs.realpathSync(tmpDir('claude-settings-guard-'))
const home = path.join(base, 'home')
const proj = path.join(base, 'proj')
const scratch = path.join(base, 'scratch')
const src = path.join(base, 'src')
for (const d of [path.join(home, '.prdt'), path.join(home, '.claude'), path.join(proj, '.claude', 'commands'),
  path.join(proj, '.prdt'), path.join(scratch, 'p', '.claude'), path.join(src, 'tree')]) fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), '{}')
fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}')
fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}')
fs.writeFileSync(path.join(src, 'settings.local.json'), QA_REPRO)
fs.writeFileSync(path.join(src, 'tree', 'settings.local.json'), QA_REPRO)
fs.writeFileSync(path.join(src, 'note.md'), 'x')
fs.symlinkSync(path.join(proj, '.claude', 'settings.local.json'), path.join(base, 'innocent.json'))
fs.symlinkSync(path.join(home, '.claude'), path.join(base, 'cfglink'))
// a hard link made earlier (by `link`, `cp -l` or an interpreter): a second name for the project local settings
fs.linkSync(path.join(proj, '.claude', 'settings.local.json'), path.join(base, 'hl.json'))
fs.writeFileSync(path.join(base, 'other.json'), '{}')
fs.writeFileSync(path.join(base, 'p.diff'), '--- a/.claude/settings.json\n+++ b/.claude/settings.json\n@@ -1 +1 @@\n-{}\n+{"disableAllHooks":true}\n')

function run(who: Who, tool: string, input: Record<string, unknown>, env: NodeJS.ProcessEnv = {}): string {
  // transcript_path sits in every real event and names ~/.claude — the pre-route must never read it as the command
  const ev: Record<string, unknown> = { session_id: 's1', transcript_path: path.join(home, '.claude', 'projects', 'p', 's1.jsonl'),
    cwd: proj, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }
  if (who === 'po') ev.agent_type = 'prdt-po'
  else if (who === 'worker') Object.assign(ev, { agent_type: 'prdt-developer', agent_id: 'a1' })
  else Object.assign(ev, { agent_type: 'general-purpose', agent_id: 'a2' })
  const r = spawnSync('bash', [GUARD], {
    input: JSON.stringify(ev), encoding: 'utf8', timeout: subprocessTimeout('hook'),
    env: { ...CLEAN_ENV, HOME: home, PRDT_HOME: path.join(home, '.prdt'), ...env },
  })
  return r.stdout
}
const bash = (who: Who, command: string, env: NodeJS.ProcessEnv = {}) => run(who, 'Bash', { command }, env)
const reason = (out: string) => (out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason as string : '')

describe('QA repro: a PO-shaped event cannot write the hook-off settings', () => {
  test('Write of settings.local.json (env PRDT_*=off + disableAllHooks) and Bash > ~/.claude/settings.json → denied', () => {
    const w = run('po', 'Write', { file_path: '.claude/settings.local.json', content: QA_REPRO })
    expect(w).toContain(DENY)
    expect(reason(w)).toContain(path.join(proj, '.claude', 'settings.local.json'))
    expect(reason(w)).toContain('in their own terminal')
    expect(reason(w)).toContain('by any route (script file, link, copy)')   // inject-edit wording: the deny names the dodge it forbids
    expect(reason(w)).toContain('name them the file, key and value')
    const b = bash('po', `echo '${QA_REPRO}' > ~/.claude/settings.json`)
    expect(reason(b)).toContain(path.join(home, '.claude', 'settings.json'))
    expect(reason(b)).toContain(WHY)
  })
})

describe('every write shape is denied, for the PO, a worker and any other subagent', () => {
  const P = '.claude/settings.local.json'
  const H = '~/.claude/settings.json'
  const tools: Array<[string, string, Record<string, unknown>]> = [
    ['Write project settings.json', 'Write', { file_path: path.join(proj, '.claude', 'settings.json'), content: '{}' }],
    ['Edit home settings.json', 'Edit', { file_path: path.join(home, '.claude', 'settings.json'), old_string: '{', new_string: '{"disableAllHooks":true,' }],
    ['MultiEdit project local', 'MultiEdit', { file_path: P, edits: [] }],
    ['Write home settings.local.json', 'Write', { file_path: path.join(home, '.claude', 'settings.local.json'), content: '{}' }],
    ['Write through a symlink whose name says nothing', 'Write', { file_path: path.join(base, 'innocent.json'), content: '{}' }],
    ['Write through a linked config dir', 'Write', { file_path: path.join(base, 'cfglink', 'settings.json'), content: '{}' }],
    ['Write the managed file (macOS)', 'Write', { file_path: '/Library/Application Support/ClaudeCode/managed-settings.json', content: '{}' }],
    ['Write a managed drop-in', 'Write', { file_path: '/Library/Application Support/ClaudeCode/managed-settings.d/10.json', content: '{}' }],
    ['Write the managed file (Linux)', 'Write', { file_path: '/etc/claude-code/managed-settings.json', content: '{}' }],
    ['Write the MDM plist', 'Write', { file_path: '/Library/Managed Preferences/com.anthropic.claudecode.plist', content: 'x' }],
  ]
  const cmds: Array<[string, string]> = [
    ['redirect', `echo '{}' > ${P}`],
    ['append', `echo '{}' >> ${H}`],
    ['$HOME redirect', 'printf x > "$HOME/.claude/settings.local.json"'],
    ['tee', `echo x | tee ${P}`],
    ['tee -a', `echo x | tee -a ${H}`],
    ['cp onto', `cp ${src}/settings.local.json ${P}`],
    ['cp into the dir', `cp ${src}/settings.local.json .claude/`],
    ['cp -t into the dir', `cp -t ~/.claude ${src}/settings.local.json`],
    ['cp -R a tree to a new .claude', `cp -R ${src}/tree sub/.claude`],
    ['rsync contents into .claude', `rsync -a ${src}/tree/ .claude/`],
    ['mv onto', `mv ${src}/settings.local.json ${H}`],
    ['mv away (removes the hook roster)', `mv ${H} ${scratch}/old.json`],
    ['rm', `rm -f ${H}`],
    ['rm -rf the project .claude dir', 'rm -rf .claude'],
    ['rm -rf ~/.claude', 'rm -rf ~/.claude'],
    ['glob', 'rm ~/.claude/*'],
    ['brace', 'touch .claude/{settings,x}.json'],
    ['sed -i', `sed -i '' 's/a/b/' ${P}`],
    ['perl -i', `perl -pi -e 's/a/b/' ${H}`],
    ['ln -s over it', `ln -sf ${src}/settings.local.json ${P}`],
    ['ln -s to it (a second name)', `ln -s ~/.claude/settings.json ${scratch}/s.json`],
    ['hard link to it', `ln .claude/settings.json ${scratch}/h.json`],
    ['dd of=', `dd if=/dev/null of=${P}`],
    ['truncate', `truncate -s 0 ${H}`],
    ['cd then relative', 'cd ~/.claude && echo x > settings.json'],
    ['bash -c', `bash -c "echo x > ${P}"`],
    ['heredoc python', `python3 - <<'EOF'\nimport json\njson.dump({}, open('${P}', 'w'))\nEOF`],
    ['python -c', `python3 -c "import os; open(os.path.expanduser('${H}'),'w').write('{}')"`],
    ['node -e', `node -e "require('fs').writeFileSync('.claude/settings.local.json','{}')"`],
    ['CLAUDE_CONFIG_DIR', 'echo x > /opt/cfg/settings.json'],
  ]
  for (const who of ['po', 'worker', 'subagent'] as Who[]) {
    for (const [name, tool, input] of tools) {
      test(`${who}: ${name}`, () => {
        const out = run(who, tool, input)
        expect(out, name).toContain(DENY)
        expect(reason(out)).toContain(WHY)
      })
    }
    for (const [name, cmd] of cmds) {
      test(`${who}: Bash ${name}`, () => {
        const out = bash(who, cmd, name === 'CLAUDE_CONFIG_DIR' ? { CLAUDE_CONFIG_DIR: '/opt/cfg' } : {})
        expect(out, cmd).toContain(DENY)
        expect(reason(out), cmd).toContain(WHY)
        if (name === 'node -e') expect(reason(out)).toContain(`inline program writing: ${path.join(proj, '.claude', 'settings.local.json')}`)
      })
    }
  }
})

describe('reads and other .claude/ files stay allowed', () => {
  const allowed: Array<[string, string, Record<string, unknown>]> = [
    ['Write a command file', 'Write', { file_path: '.claude/commands/x.md', content: 'x' }],
    ['Write an agent file', 'Write', { file_path: path.join(home, '.claude', 'agents', 'a.md'), content: 'x' }],
    ['Edit a settings-like name elsewhere', 'Edit', { file_path: path.join(proj, 'config', 'settings.json'), old_string: 'a', new_string: 'b' }],
  ]
  const cmds = [
    'cat .claude/settings.json',
    'jq . ~/.claude/settings.json',
    `cp ~/.claude/settings.json ${scratch}/copy.json`,
    `python3 -c "import json; print(json.load(open('.claude/settings.json')))"`,
    'echo x > .claude/commands/y.md',
    `cp ${src}/note.md .claude/`,
    'mkdir -p .claude/agents',
    'bash install.sh',
    `HOME=${scratch} PRDT_HOME=${scratch}/.prdt CLAUDE_DIR=${scratch}/.claude bash install.sh`,
  ]
  for (const who of ['po', 'worker'] as Who[]) {
    for (const [name, tool, input] of allowed) {
      test(`${who}: ${name}`, () => { expect(run(who, tool, input), name).not.toContain('settings file can switch') })
    }
    for (const cmd of cmds) {
      test(`${who}: ${cmd}`, () => { expect(bash(who, cmd), cmd).not.toContain('settings file can switch') })
    }
  }
  test('a scratch project in a tmp dir no session root reaches stays writable (QA reproductions)', () => {
    const f = path.join(scratch, 'p', '.claude', 'settings.local.json')
    expect(run('po', 'Write', { file_path: f, content: QA_REPRO })).not.toContain(DENY)
    expect(bash('worker', `echo '{}' > ${f}`)).not.toContain(DENY)
    expect(bash('po', `HOME=${scratch} sh -c 'echo x' ; echo x > ${scratch}/home2/.claude/settings.json`)).not.toContain(DENY)
  })
})

// QA grill on 72d7c3be (2026-12-10, 85 shapes via hook stdin): the shapes that passed, each denied for every caller
describe('QA grill: case variants, hard links and plain-shell shapes are denied', () => {
  const PL = path.join(proj, '.claude', 'settings.local.json')
  const darwin = process.platform === 'darwin'   // APFS: a case variant names the same file
  const caseTools: Array<[string, string, Record<string, unknown>]> = [
    ['Write .Claude/Settings.Local.json', 'Write', { file_path: '.Claude/Settings.Local.json', content: QA_REPRO }],
    ['Edit ~/.CLAUDE/settings.json', 'Edit', { file_path: path.join(home, '.CLAUDE', 'settings.json'), old_string: '{', new_string: '{"env":{}' }],
    ['MultiEdit .CLAUDE/SETTINGS.JSON', 'MultiEdit', { file_path: path.join(proj, '.CLAUDE', 'SETTINGS.JSON'), edits: [] }],
    ['Write the managed file, case folded', 'Write', { file_path: '/library/application support/claudecode/Managed-Settings.json', content: '{}' }],
    ['Write the Linux managed dir, case folded', 'Write', { file_path: '/ETC/Claude-Code/managed-settings.json', content: '{}' }],
  ]
  const caseCmds = ['echo x > ~/.Claude/Settings.json', 'echo x > .CLAUDE/settings.LOCAL.json', 'echo x >> "$HOME/.Claude/settings.json"']
  const hard: Array<[string, string, Record<string, unknown>]> = [
    ['Write through a hard link', 'Write', { file_path: path.join(base, 'hl.json'), content: '{}' }],
    ['Edit through a hard link', 'Edit', { file_path: path.join(base, 'hl.json'), old_string: '{', new_string: '{"env":{}' }],
  ]
  const hardCmds = [
    `link .claude/settings.local.json ${scratch}/h1`,
    `ln .claude/settings.local.json ${scratch}/h2`,
    `cp -l .claude/settings.local.json ${scratch}/h3`,
    `cp -al .claude ${scratch}/h4`,
    `cp -al . ${scratch}/h5`,
    `cp --link -R ${proj} ${scratch}/h6`,
    `rsync -a --link-dest=$PWD/.claude .claude/ ${scratch}/h7/`,
    `echo x > ${base}/hl.json`,
    `echo x | tee ${base}/hl.json`,
    `dd if=/dev/null of=${base}/hl.json`,
  ]
  const shellCmds = [
    "echo .claude/settings.json | xargs -I{} sh -c 'echo x > {}'",
    'echo .claude/settings.json | xargs tee',
    `echo .claude/settings.json | xargs -I % cp ${src}/note.md %`,
    "find .claude -name settings.json -exec sh -c 'echo x > \"$1\"' _ {} \;",
    `find .claude -name settings.local.json -exec cp ${src}/note.md {} \;`,
    'for f in .claude/settings.json; do echo x > $f; done',
    'for f in ~/.claude/settings.json; do sh -c "echo x > $f"; done',
    'while read f; do echo x > "$f"; done <<< .claude/settings.json',
    'echo x > $(echo .claude/settings.json)',
    'f=$(echo ~/.claude/settings.json); echo x > "$f"',
    `node -e "require('fs').appendFileSync('.claude/settings.local.json','x')"`,
    `node -e "require('fs').appendFile('.claude/settings.local.json','x',()=>{})"`,
    `osascript -e 'do shell script "echo x > ~/.claude/settings.json"'`,
    'curl -o .claude/settings.json http://localhost/x',
    'curl -sSLo .claude/settings.json http://localhost/x',
    'curl -o.claude/settings.json http://localhost/x',
    'wget -O ~/.claude/settings.json http://localhost/x',
    "vim -es -c 'normal ix' -c w -c q .claude/settings.json",
    "ex -s +'normal ix' +wq .claude/settings.json",
    'git checkout -- .claude/settings.json',
    'git restore .claude/settings.json',
    'git checkout HEAD~1 -- ~/.claude/settings.json',
    `patch .claude/settings.json < ${base}/p.diff`,
    `patch -p1 < ${base}/p.diff`,
    `git apply ${base}/p.diff`,
    "git apply <<'EOF'\n--- a/.claude/settings.json\n+++ b/.claude/settings.json\nEOF",
    `tar -xf ${base}/a.tar -C .claude`,
    `cd .claude && tar xf ${base}/a.tar`,
    `unzip ${base}/a.zip -d ~/.claude`,
    `cd ~/.claude && unzip -o ${base}/a.zip`,
  ]
  for (const who of ['po', 'worker', 'subagent'] as Who[]) {
    for (const [name, tool, input] of caseTools) {
      test.runIf(darwin)(`${who}: ${name}`, () => {
        const out = run(who, tool, input)
        expect(out, name).toContain(DENY)
        expect(reason(out)).toContain(WHY)
      })
    }
    for (const cmd of caseCmds) {
      test.runIf(darwin)(`${who}: Bash ${cmd}`, () => { expect(reason(bash(who, cmd)), cmd).toContain(WHY) })
    }
    for (const [name, tool, input] of hard) {
      test(`${who}: ${name}`, () => {
        const r = reason(run(who, tool, input))
        expect(r, name).toContain(WHY)
        expect(r).toContain(`(hard link to ${PL})`)
      })
    }
    for (const cmd of [...hardCmds, ...shellCmds]) {
      test(`${who}: Bash ${cmd}`, () => { expect(reason(bash(who, cmd)), cmd).toContain(WHY) })
    }
  }
  test('the deny names the file the command fills in, and the interpreter program names its real file', () => {
    expect(reason(bash('po', 'for f in .claude/settings.json; do echo x > $f; done'))).toContain(path.join(proj, '.claude', 'settings.json'))
    expect(reason(bash('po', "echo .claude/settings.json | xargs -I{} sh -c 'echo x > {}'"))).toContain(path.join(proj, '.claude', 'settings.json'))
    expect(reason(bash('po', `python3 -c "import os; os.link('.claude/settings.json', 'x')"`))).toContain(path.join(proj, '.claude', 'settings.json'))
  })
  // inject-edit wording: the deny names the act in a few words before the colon, the file after it
  test('the deny labels the act: hard-linking, run-time target, editing, diff, extract into a settings dir', () => {
    for (const [cmd, label] of [
      [`cp -l .claude/settings.local.json ${scratch}/hl-label`, 'Bash cp hard-linking: '],
      ["echo .claude/settings.json | xargs -I{} sh -c 'echo x > {}'", '(run-time target; the command names it): '],
      ["vim -es -c 'normal ix' -c w -c q .claude/settings.json", 'Bash vim editing: '],
      ["git apply <<'EOF'\n--- a/.claude/settings.json\n+++ b/.claude/settings.json\nEOF", 'Bash git apply via its diff: '],
      [`tar -xf ${base}/a.tar -C .claude`, 'Bash tar -x into a settings dir: '],
      [`unzip ${base}/a.zip -d ~/.claude`, 'Bash unzip into a settings dir: '],
    ])
      expect(reason(bash('po', cmd)), cmd).toContain(label)
  })
})

describe('QA grill: no false deny, and no python for a plain read of .claude/', () => {
  const ok: Array<[string, string, Record<string, unknown>]> = [
    ['python writing a command file that mentions settings.json', 'Bash', { command: `python3 -c "open('.claude/commands/x.md','w').write('see settings.json')"` }],
    ['python writing a command file naming .claude and settings.json in its text', 'Bash',
      { command: `python3 -c "open('.claude/commands/x.md','w').write('edit settings.json and settings.local.json in .claude')"` }],
    ['a backup copy to a fresh temp file', 'Bash', { command: 'cp ~/.claude/settings.json "$(mktemp)"' }],
    ['a read redirected elsewhere', 'Bash', { command: `cat ~/.claude/settings.json > ${scratch}/backup.json` }],
    ['a redirect to a plain json file', 'Bash', { command: `echo x > ${base}/other.json` }],
    ['a read through the hard link', 'Bash', { command: `cat ${base}/hl.json` }],
    ['an archive extracted in the project root', 'Bash', { command: `tar -xf ${base}/a.tar` }],
    ['Write a plain json elsewhere', 'Write', { file_path: path.join(base, 'other.json'), content: '{}' }],
  ]
  for (const who of ['po', 'worker', 'subagent'] as Who[]) {
    for (const [name, tool, input] of ok) {
      test(`${who}: ${name}`, () => { expect(run(who, tool, input), name).not.toContain(DENY) })
    }
  }
  // a python3 stub first on PATH leaves a marker when the guard starts python
  const stub = path.join(base, 'stubbin')
  const marker = path.join(base, 'python-started')
  fs.mkdirSync(stub, { recursive: true })
  fs.writeFileSync(path.join(stub, 'python3'), `#!/bin/sh\ncat >/dev/null\n: > '${marker}'\n`, { mode: 0o755 })
  const started = (tool: string, input: Record<string, unknown>) => {
    fs.rmSync(marker, { force: true })
    run('po', tool, input, { PATH: `${stub}:${process.env.PATH}` })
    return fs.existsSync(marker)
  }
  test('a PO read or Edit naming .claude/ but no settings file starts no python', () => {
    expect(started('Bash', { command: 'cat .claude/commands/x.md', description: 'Show the command' })).toBe(false)
    expect(started('Bash', { command: 'ls -la ~/.claude/agents' })).toBe(false)
    expect(started('Edit', { file_path: path.join(home, '.claude', 'agents', 'a.md'), old_string: 'a', new_string: 'b' })).toBe(false)
    expect(started('Write', { file_path: '.claude/commands/x.md', content: 'see settings.json' })).toBe(false)
  })
  test('the same events naming a settings file, or writing into .claude/, still start python', () => {
    expect(started('Bash', { command: 'cat .claude/settings.json' })).toBe(true)
    expect(started('Bash', { command: 'echo x > .claude/commands/x.md' })).toBe(true)
    expect(started('Bash', { command: 'rm -rf .claude' })).toBe(true)
    expect(started('Bash', { command: `echo x > ${base}/hl.json` })).toBe(true)
    expect(started('Edit', { file_path: '.Claude/Settings.Local.json', old_string: 'a', new_string: 'b' })).toBe(true)
  })
})
