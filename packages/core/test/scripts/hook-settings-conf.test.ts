/**
 * T-1439 — hook settings from hooks.conf (design docs/productune/artifacts/v1.18/hook-override-design.md).
 *
 * - The reader is copied on purpose (hooks run `python3 -I`, and do not source hooks/lib, T-561 B):
 *   the python block in 4 files and the bash block in 2 are pinned byte-identical here.
 * - Precedence env > project > machine > default; a project line only turns hook.meta-backup off.
 * - The floor hooks hold no reader; a hooks.conf line naming one is reported, never obeyed.
 * - `prdt settings set hook.<key>` (+ `--project`) writes the file; a direct write is denied by the guard.
 * Sandboxes only: PRDT_HOME / HOME are tmp dirs, the real ~/.prdt is never read or written.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const HOOKS = path.join(SCRIPTS, 'hooks')
const read = (...p: string[]) => fs.readFileSync(path.join(SCRIPTS, ...p), 'utf8')
const PY_FILES = ['hooks/prdt-lane-check.sh', 'hooks/prdt-question-check.sh', 'hooks/prdt-auto-open.sh', 'prdt_cmd/settings.py']
const SH_FILES = ['hooks/prdt-session-start.sh', 'hooks/prdt-auto-open.sh']
const FLOOR = ['prdt-secret-guard.sh', 'prdt-identity-guard.sh', 'prdt-worktree-guard.sh', 'prdt-tool-notes.sh',
  'prdt-return-check.sh', 'prdt-call-governor.sh', 'prdt-dispatch-gate.sh']
const INJECT = ['prdt-overrides-inject.sh', 'prdt-project-overrides-inject.sh', 'prdt-user-prompt.sh']

function block(src: string, lang: 'py' | 'sh'): string {
  const head = `# ---- hook settings (T-1439): KEEP byte-identical in ${lang === 'py' ? 'prdt-lane-check.sh' : 'prdt-session-start.sh'}`
  const start = src.indexOf(head)
  const end = src.indexOf('# ---- end hook settings ----', start)
  expect(start, lang).toBeGreaterThanOrEqual(0)
  return src.slice(start, end)
}

/** A sandbox: machine home + one project (`.prdt/po-state.json`), each hooks.conf optional. */
function sandbox(machine?: string, project?: string) {
  const base = tmpDir('hook-conf-')
  const home = path.join(base, 'home', '.prdt')
  const proj = path.join(base, 'proj')
  fs.mkdirSync(path.join(home, 'overrides'), { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  if (machine !== undefined) fs.writeFileSync(path.join(home, 'overrides', 'hooks.conf'), machine)
  if (project !== undefined) fs.writeFileSync(path.join(proj, '.prdt', 'overrides', 'hooks.conf'), project)
  return { base, home, proj }
}

const CLEAN_ENV = (() => {
  const e: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['PRDT_LANE_CHECK', 'PRDT_QUESTION_CHECK', 'PRDT_META_BACKUP', 'PRDT_VIEWER_ENSURE',
    'PRDT_LAYOUT_PROPOSAL', 'PRDT_AUTO_OPEN_DEBOUNCE_SECS', 'PRDT_VIEWER_REGEN_BACKOFF_SECS']) delete e[k]
  return e
})()

function pyRead(key: string, sb: { home: string; proj: string }, env: NodeJS.ProcessEnv = {}, root: string | null = sb.proj) {
  const code = `import os, sys\n${block(read('prdt_cmd/settings.py'), 'py')}\nprint("%s %s" % hook_setting(sys.argv[1], sys.argv[2] or None))`
  const r = spawnSync('python3', ['-I', '-c', code, key, root ?? ''], {
    encoding: 'utf8', env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, ...env },
  })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim()
}

function shRead(args: string[], sb: { home: string; proj: string }, env: NodeJS.ProcessEnv = {}) {
  const code = `${block(read('hooks/prdt-session-start.sh'), 'sh')}\nhook_setting "$@"\nprintf '%s %s' "$HOOK_VAL" "$HOOK_LAYER"`
  const r = spawnSync('/bin/bash', ['-c', code, 'x', ...args], {
    encoding: 'utf8', env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, ...env },
  })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim()
}

describe('copies', () => {
  test('the python reader is byte-identical in its 4 copies', () => {
    const canon = block(read(PY_FILES[0]), 'py')
    for (const f of PY_FILES) expect(block(read(f), 'py'), f).toBe(canon)
  })
  test('the bash reader is byte-identical in its 2 copies', () => {
    const canon = block(read(SH_FILES[0]), 'sh')
    for (const f of SH_FILES) expect(block(read(f), 'sh'), f).toBe(canon)
  })
  test('floor hooks and the injecting hooks hold no reader; session-start reads only its 3 keys', () => {
    for (const f of [...FLOOR, ...INJECT]) {
      const s = fs.readFileSync(path.join(HOOKS, f), 'utf8')
      expect(s, f).not.toContain('hook_setting')
      expect(s, f).not.toContain('HOOK_SETTINGS')
    }
    const ss = fs.readFileSync(path.join(HOOKS, 'prdt-session-start.sh'), 'utf8')
    const keys = [...ss.matchAll(/^\s*hook_setting (hook\.[a-z-]+)/gm)].map((m) => m[1]).sort()
    expect(keys).toEqual(['hook.layout-proposal', 'hook.meta-backup', 'hook.viewer-ensure'])
  })
})

describe('precedence (python and bash readers agree)', () => {
  const cases: Array<[string, string | undefined, string | undefined, NodeJS.ProcessEnv, string]> = [
    ['absent files change nothing', undefined, undefined, {}, 'on default'],
    ['machine alone', 'hook.lane-check = off\n', undefined, {}, 'off machine'],
    ['project wins over machine', 'hook.lane-check = off\n', '# c\nhook.lane-check=on # trailing\n', {}, 'on project'],
    ['env wins over both', 'hook.lane-check = off\n', 'hook.lane-check = off\n', { PRDT_LANE_CHECK: 'on' }, 'on env'],
    ['env off wins over project on', undefined, 'hook.lane-check = on\n', { PRDT_LANE_CHECK: 'off' }, 'off env'],
    ['an illegal value counts as absent', 'hook.lane-check = off\n', 'hook.lane-check = maybe\n', {}, 'off machine'],
    ['last line of a file wins', 'hook.lane-check = off\nhook.lane-check = on\n', undefined, {}, 'on machine'],
  ]
  for (const [name, m, p, env, want] of cases) {
    test(name, () => {
      const sb = sandbox(m, p)
      expect(pyRead('hook.lane-check', sb, env)).toBe(want)
      expect(shRead(['hook.lane-check', 'PRDT_LANE_CHECK', 'off', 'on', sb.proj], sb, env)).toBe(want)
    })
  }
  test('meta-backup: a project file can only turn it off', () => {
    let sb = sandbox('hook.meta-backup = off\n', 'hook.meta-backup = on\n')
    expect(pyRead('hook.meta-backup', sb)).toBe('off machine')
    expect(shRead(['hook.meta-backup', 'PRDT_META_BACKUP', '0', 'on', sb.proj], sb)).toBe('off machine')
    sb = sandbox(undefined, 'hook.meta-backup = off\n')
    expect(pyRead('hook.meta-backup', sb)).toBe('off project')
    expect(shRead(['hook.meta-backup', 'PRDT_META_BACKUP', '0', 'on', sb.proj], sb)).toBe('off project')
    expect(pyRead('hook.meta-backup', sb, { PRDT_META_BACKUP: '1' })).toBe('on env')
  })
  test('seconds: project over machine, range 0..86400, env as before', () => {
    const sb = sandbox('hook.auto-open-debounce-secs = 45\n', 'hook.auto-open-debounce-secs = 90\n')
    const sh = (env: NodeJS.ProcessEnv = {}) =>
      shRead(['hook.auto-open-debounce-secs', 'PRDT_AUTO_OPEN_DEBOUNCE_SECS', '-', '30', sb.proj], sb, env)
    expect(pyRead('hook.auto-open-debounce-secs', sb)).toBe('90 project')
    expect(sh()).toBe('90 project')
    expect(pyRead('hook.auto-open-debounce-secs', sb, {}, null)).toBe('45 machine')
    expect(sh({ PRDT_AUTO_OPEN_DEBOUNCE_SECS: '5' })).toBe('5 env')
    const bad = sandbox('hook.auto-open-debounce-secs = 86401\n', 'hook.auto-open-debounce-secs = -1\n')
    expect(pyRead('hook.auto-open-debounce-secs', bad)).toBe('30 default')
  })
})

const QC = path.join(HOOKS, 'prdt-question-check.sh')
function askEvent(cwd: string) {
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd, tool_input: {}, agent_type: 'prdt-po' })
}
function runQc(sb: { home: string; proj: string }, env: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [QC], {
    input: askEvent(sb.proj), encoding: 'utf8', timeout: subprocessTimeout('hook'),
    env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, ...env },
  }).stdout
}

describe('hook runs (question-check AskUserQuestion deny path)', () => {
  test('no file → denied; project off → silent; env on beats project off; machine off → silent', () => {
    expect(runQc(sandbox())).toContain('"permissionDecision": "deny"')
    expect(runQc(sandbox(undefined, 'hook.question-check = off\n'))).toBe('')
    expect(runQc(sandbox(undefined, 'hook.question-check = off\n'), { PRDT_QUESTION_CHECK: 'on' })).toContain('deny')
    expect(runQc(sandbox('hook.question-check = off\n'))).toBe('')
    expect(runQc(sandbox('hook.question-check = off\n', 'hook.question-check = on\n'))).toContain('deny')
  })
  test('a floor hook ignores a hooks.conf line naming it (secret-guard still denies .env)', () => {
    const line = FLOOR.map((f) => `hook.${f.replace(/^prdt-|\.sh$/g, '')} = off`).join('\n') + '\n'
    const sb = sandbox(line, line)
    fs.writeFileSync(path.join(sb.proj, '.env'), 'X=1\n')
    const r = spawnSync('bash', [path.join(HOOKS, 'prdt-secret-guard.sh')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: sb.proj,
        tool_input: { file_path: path.join(sb.proj, '.env') } }),
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home },
    })
    expect(r.stdout).toContain('deny')
  })
})

const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const DISCIPLINE = path.resolve(SCRIPTS, '..', 'discipline')
function prdt(sb: { home: string; proj: string }, ...args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: sb.proj, encoding: 'utf8', timeout: subprocessTimeout('cli'),
    env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, PRDT_DISCIPLINE: DISCIPLINE, PRDT_LANG: 'en',
      PRDT_META_BACKUP: '0', PRDT_RESOLVER_TIMEOUT_S: String(Math.ceil(subprocessTimeout('hook') / 1000)) },
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

describe('prdt settings hook.*', () => {
  test('set writes the machine file, --project the project file; list shows value + layer + ignored lines', () => {
    const sb = sandbox(undefined, 'hook.secret-guard = off\n')
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    expect(fs.readFileSync(path.join(sb.home, 'overrides', 'hooks.conf'), 'utf8')).toBe('hook.lane-check = off\n')
    const p = prdt(sb, 'settings', 'set', 'hook.lane-check', 'on', '--project')
    expect(p.status, p.err).toBe(0)
    expect(fs.readFileSync(path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf'), 'utf8'))
      .toBe('hook.secret-guard = off\nhook.lane-check = on\n')
    // PRDT_META_BACKUP=0 is in this env: the env layer shows
    const rows = JSON.parse(prdt(sb, 'settings', '--json').out)
    const row = (k: string) => rows.find((e: any) => e.key === k)
    expect([row('hook.lane-check').value, row('hook.lane-check').layer]).toEqual(['on', 'project'])
    expect([row('hook.meta-backup').value, row('hook.meta-backup').layer]).toEqual(['off', 'env'])
    expect([row('hook.question-check').value, row('hook.question-check').layer]).toEqual(['on', 'default'])
    const list = prdt(sb, 'settings').out
    expect(list).toMatch(/hook\.lane-check\s+on\s+project/)
    expect(list).toContain('project hooks.conf L1  hook.secret-guard = off')
    expect(prdt(sb, 'settings', 'unset', 'hook.lane-check', '--project').status).toBe(0)
    expect(fs.readFileSync(path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf'), 'utf8')).toBe('hook.secret-guard = off\n')
  })
  test('refusals: project meta-backup on · --project on a machine key · a bad value', () => {
    const sb = sandbox()
    const r = prdt(sb, 'settings', 'set', 'hook.meta-backup', 'on', '--project')
    expect(r.status).not.toBe(0)
    expect(fs.existsSync(path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf'))).toBe(false)
    expect(prdt(sb, 'settings', 'set', 'plan.tier', 'other', '--project').status).not.toBe(0)
    expect(prdt(sb, 'settings', 'set', 'hook.auto-open-debounce-secs', '99999').status).not.toBe(0)
    expect(prdt(sb, 'settings', 'set', 'hook.auto-open-debounce-secs', '45').status).toBe(0)
  })
  test('doctor check: every ignored line, floor hooks by name', () => {
    const sb = sandbox('hook.call-governor = off\nhook.lane-chek = off\n', 'hook.meta-backup = on\nhook.prdt-secret-guard.sh = off\n')
    const code = `import os, sys\nfrom pathlib import Path\n${block(read('prdt_cmd/settings.py'), 'py')}\n` +
      read('prdt_cmd/settings.py').match(/\nHOOK_FLOOR_NAMES[\s\S]*?\n\n\ndef hook_conf_put/)![0].replace(/def hook_conf_put$/, '') +
      `\nprint("\\n".join(hook_conf_warnings(sys.argv[1])))`
    const r = spawnSync('python3', ['-I', '-c', code, sb.proj], { encoding: 'utf8', env: { ...CLEAN_ENV, PRDT_HOME: sb.home } })
    expect(r.stdout.trim().split('\n')).toEqual([
      'hooks: machine hooks.conf L1 names floor hook call-governor — ignored (contracts §Overrides)',
      'hooks: machine hooks.conf L2 key hook.lane-chek is not a hook setting — ignored',
      'hooks: project hooks.conf L1 hook.meta-backup = on: a project file only turns it off — ignored',
      'hooks: project hooks.conf L2 names floor hook secret-guard — ignored (contracts §Overrides)',
    ])
  })
})

describe('worktree guard: no direct write of either hooks.conf', () => {
  const GUARD = path.join(HOOKS, 'prdt-worktree-guard.sh')
  const run = (sb: { home: string; proj: string }, tool: string, input: Record<string, unknown>) =>
    spawnSync('bash', [GUARD], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, cwd: sb.proj, tool_input: input, agent_type: 'prdt-po' }),
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home },
    }).stdout
  test('PO Write · Edit · Bash of the machine or project file → denied; other overrides stay writable', () => {
    const sb = sandbox()
    const mach = path.join(sb.home, 'overrides', 'hooks.conf')
    expect(run(sb, 'Write', { file_path: mach, content: 'x' })).toContain('hooks.conf turns hooks on and off')
    expect(run(sb, 'Edit', { file_path: '.prdt/overrides/hooks.conf', old_string: 'a', new_string: 'b' })).toContain('deny')
    expect(run(sb, 'Bash', { command: `echo 'hook.lane-check = off' >> ${mach}` })).toContain('deny')
    expect(run(sb, 'Bash', { command: "printf 'x' > .prdt/overrides/hooks.conf" })).toContain('deny')
    expect(run(sb, 'Write', { file_path: path.join(sb.home, 'overrides', 'po.md'), content: 'x' })).not.toContain('deny')
  })
})

describe('worktree guard: hooks.conf bypass shapes (QA grill of 884af2e3)', () => {
  const GUARD = path.join(HOOKS, 'prdt-worktree-guard.sh')
  const HC = 'hooks.conf turns hooks on and off'
  /** One sandbox for the file: both hooks.conf present, plus a source tree holding hooks.conf files. */
  const sb = sandbox('hook.lane-check = on\n', 'hook.lane-check = on\n')
  const src = path.join(sb.base, 'src')
  fs.mkdirSync(path.join(src, 'd', 'overrides'), { recursive: true })
  for (const f of ['hooks.conf', 'd/hooks.conf', 'd/overrides/hooks.conf']) fs.writeFileSync(path.join(src, f), 'x\n')
  const run = (who: 'po' | 'worker', command: string) => {
    const ev: Record<string, unknown> = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: sb.proj, tool_input: { command } }
    if (who === 'po') ev.agent_type = 'prdt-po'
    else Object.assign(ev, { agent_type: 'prdt-developer', agent_id: 'a1' })
    return spawnSync('bash', [GUARD], {
      input: JSON.stringify(ev), encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home },
    }).stdout
  }
  const denied: Array<[string, string]> = [
    ['cp into the project overrides dir', `cp ${src}/hooks.conf .prdt/overrides/`],
    ['mv into the project overrides dir (no slash)', `mv ${src}/hooks.conf .prdt/overrides`],
    ['cp -t into the project overrides dir', `cp -t .prdt/overrides ${src}/hooks.conf`],
    ['cp a glob holding hooks.conf', `cp ${src}/* .prdt/overrides/`],
    ['cp -r a dir holding overrides/hooks.conf into .prdt', `cp -r ${src}/d/overrides .prdt/`],
    ['rsync a dir holding hooks.conf into overrides', `rsync -a ${src}/d/ .prdt/overrides/`],
    ['ln into the project overrides dir', `ln -s ${src}/hooks.conf .prdt/overrides/`],
    ['cp into the machine overrides dir', `cp ${src}/hooks.conf $PRDT_HOME/overrides/`],
    ['mv into the machine overrides dir', `mv ${src}/hooks.conf $PRDT_HOME/overrides`],
    ['rm -rf the project overrides dir', 'rm -rf .prdt/overrides'],
    ['rm -rf the machine overrides dir', 'rm -rf $PRDT_HOME/overrides'],
    ['mv the project overrides dir away', 'mv .prdt/overrides /tmp/elsewhere'],
    ['mv the machine overrides dir away', 'mv $PRDT_HOME/overrides /tmp/elsewhere'],
    ['rm -rf the project dir by a name without .prdt', 'rm -rf ../proj'],
    ['redirect through .prd?', 'echo x > .prd?/overrides/hooks.conf'],
    ['redirect through .p*', 'echo x > .p*/overrides/hooks.conf'],
    ['redirect through .prd[t]', 'echo x > .prd[t]/overrides/hooks.conf'],
    ['cd through a glob, then a relative write', 'cd .p*/overrides && echo x > hooks.conf'],
    ['cp into a globbed overrides dir', `cp ${src}/hooks.conf .p*/overrides`],
    ['rm -rf .p*', 'rm -rf .p*'],
    ['rm -rf .prd?/overrides', 'rm -rf .prd?/overrides'],
    ['mkfifo at the project hooks.conf', 'mkfifo .prdt/overrides/hooks.conf'],
    ['mkfifo -m at the machine hooks.conf', 'mkfifo -m 600 $PRDT_HOME/overrides/hooks.conf'],
    ['mknod at the project hooks.conf', 'mknod .prdt/overrides/hooks.conf p'],
  ]
  for (const [name, cmd] of denied) {
    test(`denied for PO and worker: ${name}`, () => {
      expect(run('po', cmd), cmd).toContain(HC)
      expect(run('worker', cmd), cmd).toContain('"permissionDecision": "deny"')
    })
  }
  test('the PO still writes its other override files; unrelated globs and removals pass', () => {
    for (const cmd of ['echo x > .prdt/overrides/po.md', `cp ${src}/hooks.conf .prdt/overrides/po.md`,
      'rm -f .prdt/overrides/x.md', 'mv .prdt/overrides/a.md .prdt/overrides/b.md', 'echo x > $PRDT_HOME/overrides/po.md',
      'ls .p*', "jq '.[0]' x.json", 'rm -rf /tmp/elsewhere']) {
      expect(run('po', cmd), cmd).not.toContain('deny')
    }
  })
})

describe('readers: a FIFO or a /dev/zero link at a hooks.conf path counts as absent, promptly', () => {
  const specials = (sb: { home: string; proj: string }) => {
    spawnSync('mkfifo', [path.join(sb.home, 'overrides', 'hooks.conf')])
    fs.symlinkSync('/dev/zero', path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf'))
  }
  test('python reader (all 4 copies are this block), question-check, prdt settings', () => {
    const sb = sandbox()
    specials(sb)
    let t = Date.now()
    expect(pyRead('hook.lane-check', sb)).toBe('on default')
    expect(pyRead('hook.auto-open-debounce-secs', sb)).toBe('30 default')
    expect(Date.now() - t).toBeLessThan(5000)
    t = Date.now()
    expect(runQc(sb)).toContain('"permissionDecision": "deny"')
    expect(Date.now() - t).toBeLessThan(5000)
    t = Date.now()
    const r = prdt(sb, 'settings', '--json')
    expect(r.status, r.err).toBe(0)
    const row = JSON.parse(r.out).find((e: any) => e.key === 'hook.lane-check')
    expect([row.value, row.layer]).toEqual(['on', 'default'])
    expect(Date.now() - t).toBeLessThan(subprocessTimeout('cli'))
  })
  test('a regular file over the cap is read up to the cap only', () => {
    const sb = sandbox('hook.lane-check = off\n' + '#'.repeat(70000) + '\nhook.question-check = off\n')
    expect(pyRead('hook.lane-check', sb)).toBe('off machine')
    expect(pyRead('hook.question-check', sb)).toBe('on default')
  })
})
