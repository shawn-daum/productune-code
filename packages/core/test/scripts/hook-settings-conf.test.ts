/**
 * T-1439 — hook settings from hooks.conf (design docs/productune/artifacts/v1.18/hook-override-design.md).
 *
 * - The reader is copied on purpose (hooks run `python3 -I`, and do not source hooks/lib, T-561 B):
 *   the python block in 4 files and the bash block in 2 are pinned byte-identical here.
 * - Precedence env > project > machine > default; a project line only turns hook.meta-backup off.
 * - The floor hooks hold no reader; a hooks.conf line naming one is reported, never obeyed.
 * - `prdt settings set hook.<key>` (+ `--project`) writes the file and records its sha256 under run/, each record line
 *   signed (HMAC-SHA256) with the key in $PRDT_HOME/env/hooks-conf.key (T-1773 A); a reader applies a file only while
 *   its bytes match a line whose HMAC verifies, so a file or record line written any other way counts as absent.
 * - Tests never print a key: they read it to sign fixtures and compare by presence / length only.
 * - The worktree guard keeps the simple direct-write denies (Write · Edit · redirect · cp · mv · tee naming the path).
 * Sandboxes only: PRDT_HOME / HOME are tmp dirs, the real ~/.prdt is never read or written.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import crypto from 'crypto'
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

const RECORD = ['run', 'hooks-conf.sha256']
const KEYFILE = ['env', 'hooks-conf.key']

/** The sandbox signing key (bytes) — used to sign fixtures, never printed. */
const macKey = (home: string) => Buffer.from(fs.readFileSync(path.join(home, ...KEYFILE), 'utf8').trim(), 'hex')
const mac = (key: Buffer, digest: string, p: string) => crypto.createHmac('sha256', key).update(`${digest}  ${p}`).digest('hex')
const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const realKey = (file: string) => path.join(fs.realpathSync(path.dirname(file)), path.basename(file))

/** What `prdt settings` records for `file`: `<hmac>  <sha256>  <key>` — the sha256 of its first 65536 bytes, keyed by
 *  its dir's real path + name, signed with `key` (default: the sandbox key). */
function record(home: string, file: string, key: Buffer = macKey(home)) {
  const rec = path.join(home, ...RECORD)
  const k = realKey(file)
  const digest = sha(fs.readFileSync(file).subarray(0, 65536))
  const lines = fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8').split('\n').filter((l) => l && !l.endsWith(`  ${k}`)) : []
  fs.mkdirSync(path.dirname(rec), { recursive: true })
  fs.writeFileSync(rec, [...lines, `${mac(key, digest, k)}  ${digest}  ${k}`].join('\n') + '\n')
}

/** A sandbox key file: 32 random bytes as 64 hex + newline, mode 600 (`bytes` to pin a key with 0x36 / 0x5c bytes). */
function writeKey(home: string, bytes: Buffer = crypto.randomBytes(32)) {
  fs.mkdirSync(path.join(home, KEYFILE[0]), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(home, ...KEYFILE), bytes.toString('hex') + '\n', { mode: 0o600 })
}

/** A sandbox: machine home + one project (`.prdt/po-state.json`), each hooks.conf optional and recorded
 *  as `prdt settings` would (`recorded: false` → written by hand, no record). */
function sandbox(machine?: string, project?: string, recorded = true) {
  const base = tmpDir('hook-conf-')
  const home = path.join(base, 'home', '.prdt')
  const proj = path.join(base, 'proj')
  fs.mkdirSync(path.join(home, 'overrides'), { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  writeKey(home)
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  const mf = path.join(home, 'overrides', 'hooks.conf')
  const pf = path.join(proj, '.prdt', 'overrides', 'hooks.conf')
  if (machine !== undefined) fs.writeFileSync(mf, machine)
  if (project !== undefined) fs.writeFileSync(pf, project)
  if (recorded) for (const [c, f] of [[machine, mf], [project, pf]] as const) if (c !== undefined) record(home, f)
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
    expect(doctorLines(sb)).toEqual([
      'hooks: machine hooks.conf L1 names floor hook call-governor — ignored (contracts §Overrides)',
      'hooks: machine hooks.conf L2 key hook.lane-chek is not a hook setting — ignored',
      'hooks: project hooks.conf L1 hook.meta-backup = on: a project file only turns it off — ignored',
      'hooks: project hooks.conf L2 names floor hook secret-guard — ignored (contracts §Overrides)',
    ])
  })
})

const PY_LOADER = `
import importlib.util, importlib.machinery, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
print("\\n".join(m.hook_conf_warnings(sys.argv[2])))
`
/** `prdt doctor`'s hook-settings check, called as a function (SourceFileLoader on scripts/prdt). */
function doctorLines(sb: { home: string; proj: string }) {
  const r = spawnSync('python3', ['-I', '-c', PY_LOADER, PRDT_CLI, sb.proj], {
    encoding: 'utf8', env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, PRDT_LANG: 'en' },
  })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim().split('\n').filter(Boolean)
}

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

describe('worktree guard: simple direct-write denies only (enforcement is the fingerprint)', () => {
  const GUARD = path.join(HOOKS, 'prdt-worktree-guard.sh')
  const HC = 'hooks.conf turns hooks on and off'
  const sb = sandbox('hook.lane-check = on\n', 'hook.lane-check = on\n')
  const src = path.join(sb.base, 'src')
  const scratch = path.join(sb.base, 'scratch')
  fs.mkdirSync(path.join(src), { recursive: true })
  fs.mkdirSync(path.join(sb.proj, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(src, 'hooks.conf'), 'x\n')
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
    ['redirect to the project file', 'echo x > .prdt/overrides/hooks.conf'],
    ['append to the machine file', 'echo x >> $PRDT_HOME/overrides/hooks.conf'],
    ['tee the project file', 'echo x | tee .prdt/overrides/hooks.conf'],
    ['cp onto the project file', `cp ${src}/hooks.conf .prdt/overrides/hooks.conf`],
    ['mv onto the machine file', `mv ${src}/hooks.conf $PRDT_HOME/overrides/hooks.conf`],
  ]
  for (const [name, cmd] of denied) {
    test(`denied for PO and worker: ${name}`, () => {
      expect(run('po', cmd), cmd).toContain(HC)
      expect(run('worker', cmd), cmd).toContain('"permissionDecision": "deny"')
    })
  }
  test('passes again for PO and worker: dist/* removal, scratch-home rsync and cp -R', () => {
    for (const cmd of ['rm -rf dist/*', `rsync -a --exclude overrides ~/.prdt/ ${scratch}/`, `cp -R ~/.prdt ${scratch}`]) {
      expect(run('po', cmd), cmd).not.toContain('deny')
      expect(run('worker', cmd), cmd).not.toContain('deny')
    }
  })
  test('the run/ fingerprint record is covered by the ~/.prdt write guard (PO and worker)', () => {
    for (const cmd of ['echo x >> $PRDT_HOME/run/hooks-conf.sha256', 'cp /dev/null ~/.prdt/run/hooks-conf.sha256']) {
      expect(run('po', cmd), cmd).toContain('"permissionDecision": "deny"')
      expect(run('worker', cmd), cmd).toContain('"permissionDecision": "deny"')
    }
  })
  test('the PO still writes its other override files', () => {
    for (const cmd of ['echo x > .prdt/overrides/po.md', 'echo x > $PRDT_HOME/overrides/po.md']) {
      expect(run('po', cmd), cmd).not.toContain('deny')
    }
  })
})

describe('fingerprint: a hooks.conf applies only while its bytes match what prdt settings recorded', () => {
  const OFF = 'hook.lane-check = off\n'
  const both = (sb: { home: string; proj: string }) =>
    [pyRead('hook.lane-check', sb), shRead(['hook.lane-check', 'PRDT_LANE_CHECK', 'off', 'on', sb.proj], sb)]
  test('a prdt settings write applies (machine and project), python and bash readers', () => {
    const sb = sandbox()
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'on', '--project').status).toBe(0)
    expect(both(sb)).toEqual(['on project', 'on project'])
    expect(runQc(sb)).toContain('deny')
    expect(prdt(sb, 'settings', 'set', 'hook.question-check', 'off', '--project').status).toBe(0)
    expect(runQc(sb)).toBe('')
  })
  const ON = 'hook.lane-check = on\n'
  const pdir = (sb: { proj: string }) => path.join(sb.proj, '.prdt', 'overrides')
  type Sb = { base: string; home: string; proj: string }
  const bypasses: Array<[string, string | undefined, string | undefined, (sb: Sb) => void, string]> = [
    ['the project file edited by hand', undefined, ON, (sb) => fs.appendFileSync(path.join(pdir(sb), 'hooks.conf'), OFF), 'on default'],
    ['the machine file edited by hand', ON, undefined, (sb) => fs.appendFileSync(path.join(sb.home, 'overrides', 'hooks.conf'), OFF), 'on default'],
    ['.prdt/overrides swapped for a dir symlink, then written through', undefined, ON, (sb) => {
      const other = path.join(sb.base, 'other')
      fs.mkdirSync(other)
      fs.renameSync(pdir(sb), path.join(sb.base, 'old-overrides'))
      fs.symlinkSync(other, pdir(sb))
      fs.writeFileSync(path.join(pdir(sb), 'hooks.conf'), OFF)
    }, 'on default'],
    ['a hardlink of an off file put at the project path', undefined, ON, (sb) => {
      const f = path.join(sb.base, 'off.conf')
      fs.writeFileSync(f, OFF)
      fs.rmSync(path.join(pdir(sb), 'hooks.conf'))
      fs.linkSync(f, path.join(pdir(sb), 'hooks.conf'))
    }, 'on default'],
    ['cp -r of the machine overrides dir into the project (the machine file still applies as machine)', OFF, undefined, (sb) => {
      fs.rmSync(pdir(sb), { recursive: true })
      expect(spawnSync('cp', ['-r', path.join(sb.home, 'overrides'), path.join(sb.proj, '.prdt') + '/']).status).toBe(0)
      expect(fs.readFileSync(path.join(pdir(sb), 'hooks.conf'), 'utf8')).toBe(OFF)
    }, 'off machine'],
    ['rsync --delete of an off file over the project file', undefined, ON, (sb) => {
      const d = path.join(sb.base, 'rs')
      fs.mkdirSync(d)
      fs.writeFileSync(path.join(d, 'hooks.conf'), OFF)
      expect(spawnSync('rsync', ['-a', '--delete', d + '/', pdir(sb) + '/']).status).toBe(0)
    }, 'on default'],
  ]
  for (const [name, m, p, act, want] of bypasses) {
    test(`ignored: ${name}`, () => {
      const sb = sandbox(m, p)
      act(sb)
      expect(both(sb)).toEqual([want, want])
    })
  }
  const recFile = (sb: { home: string }) => path.join(sb.home, ...RECORD)
  test('ignored: a record replaced by a link (to a copy of its valid lines) or a FIFO', () => {
    const sb2 = sandbox('hook.lane-check = off\n')
    expect(both(sb2)).toEqual(['off machine', 'off machine'])
    const copy = path.join(sb2.base, 'copy')
    fs.copyFileSync(recFile(sb2), copy)
    fs.rmSync(recFile(sb2))
    fs.symlinkSync(copy, recFile(sb2))
    expect(both(sb2)).toEqual(['on default', 'on default'])
    fs.rmSync(recFile(sb2))
    spawnSync('mkfifo', [recFile(sb2)])
    expect(both(sb2)).toEqual(['on default', 'on default'])
  })
  test('ignored: another project\'s overrides dir symlinked in; that project still applies its own', () => {
    const a = sandbox(undefined, OFF)
    const d = path.join(a.base, 'projD')
    fs.mkdirSync(path.join(d, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(d, '.prdt', 'po-state.json'), '{}')
    fs.symlinkSync(pdir(a), path.join(d, '.prdt', 'overrides'))
    expect(both({ home: a.home, proj: d })).toEqual(['on default', 'on default'])
    expect(both(a)).toEqual(['off project', 'off project'])
    // a project dir reached through a symlinked root still applies (the key is the root's real path)
    const alias = path.join(a.base, 'alias')
    fs.symlinkSync(a.proj, alias)
    expect(both({ home: a.home, proj: alias })).toEqual(['off project', 'off project'])
    // the machine overrides dir symlinked to a recorded project dir counts as absent for the machine layer
    fs.rmSync(path.join(a.home, 'overrides'), { recursive: true })
    fs.symlinkSync(pdir(a), path.join(a.home, 'overrides'))
    expect(both({ home: a.home, proj: d })).toEqual(['on default', 'on default'])
  })
  test('ignored: a cloned project file with no record; list and doctor name it and the fix', () => {
    const sb = sandbox(undefined, 'hook.lane-check = off\nhook.question-check = off\n', false)
    expect(both(sb)).toEqual(['on default', 'on default'])
    expect(runQc(sb)).toContain('deny')
    const fix = 'prdt settings set hook.<key> <value> --project'
    expect(doctorLines(sb)).toEqual([
      `hooks: project hooks.conf is not applied: prdt settings has no record of writing it. To apply a value: ${fix}`])
    const list = prdt(sb, 'settings').out
    expect(list).toContain(`project hooks.conf is not applied: prdt settings has no record of writing it. To apply a value: ${fix}`)
    // a settings write adopts no unrecorded line: only the key it sets
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off', '--project').status).toBe(0)
    expect(fs.readFileSync(path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf'), 'utf8')).toBe('hook.lane-check = off\n')
    expect(both(sb)).toEqual(['off project', 'off project'])
    expect(doctorLines(sb)).toEqual([])
  })
  test('a machine file changed after its write: doctor says so; unset drops the record with the file', () => {
    const sb = sandbox()
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    const mf = path.join(sb.home, 'overrides', 'hooks.conf')
    fs.appendFileSync(mf, '# touched\n')
    expect(doctorLines(sb)).toEqual(['hooks: machine hooks.conf is not applied: it changed after prdt settings wrote it. '
      + 'To apply a value: prdt settings set hook.<key> <value>'])
    expect(both(sb)).toEqual(['on default', 'on default'])
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    expect(prdt(sb, 'settings', 'unset', 'hook.lane-check').status).toBe(0)
    expect(fs.existsSync(mf)).toBe(false)
    expect(fs.readFileSync(path.join(sb.home, ...RECORD), 'utf8')).toBe('')
  })
  test('catalogued rows: ko and en, no em dash', () => {
    const cat = JSON.parse(read('prdt-messages.json'))
    for (const lang of ['ko', 'en']) for (const k of ['settings.hooks-conf.norecord', 'settings.hooks-conf.mismatch', 'settings.hooks-conf.nokey']) {
      expect(cat[lang][k], `${lang} ${k}`).toBeTruthy()
      expect(cat[lang][k]).not.toContain('—')
    }
  })
})

describe('HMAC (T-1773 A): a record line counts only when its HMAC verifies under the key in env/', () => {
  const OFF = 'hook.lane-check = off\n'
  const ON = 'hook.lane-check = on\n'
  type Sb = { base: string; home: string; proj: string }
  const both = (sb: { home: string; proj: string }) =>
    [pyRead('hook.lane-check', sb), shRead(['hook.lane-check', 'PRDT_LANE_CHECK', 'off', 'on', sb.proj], sb)]
  const recFile = (sb: { home: string }) => path.join(sb.home, ...RECORD)
  const pconf = (sb: { proj: string }) => path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf')
  const mconf = (sb: { home: string }) => path.join(sb.home, 'overrides', 'hooks.conf')
  /** The project file turned to OFF by hand, plus a record line for it built by `line` (digest, real key). */
  const forge = (sb: Sb, line: (digest: string, k: string) => string, how: (rec: string, text: string) => void) => {
    fs.writeFileSync(pconf(sb), OFF)
    how(recFile(sb), line(sha(OFF), realKey(pconf(sb))) + '\n')
  }
  const lines: Array<[string, (d: string, k: string) => string]> = [
    ['the old unsigned form', (d, k) => `${d}  ${k}`],
    ['a made-up hmac', (d, k) => `${'0'.repeat(64)}  ${d}  ${k}`],
    ['an hmac under another key', (d, k) => `${mac(crypto.randomBytes(32), d, k)}  ${d}  ${k}`],
  ]
  const writers: Array<[string, (rec: string, text: string) => void]> = [
    ['Bash', (rec, text) => expect(spawnSync('bash', ['-c', 'printf "%s" "$1" >> "$2"', 'x', text, rec]).status).toBe(0)],
    ['python', (rec, text) => expect(spawnSync('python3', ['-I', '-c',
      'import sys; open(sys.argv[2], "a").write(sys.argv[1])', text, rec]).status).toBe(0)],
    ['Write (whole record replaced)', (rec, text) => fs.writeFileSync(rec, text)],
  ]
  for (const [wn, w] of writers) for (const [ln, l] of lines) {
    test(`inert: record edited by ${wn} with ${ln}`, () => {
      const sb = sandbox(undefined, ON)
      expect(both(sb)).toEqual(['on project', 'on project'])
      forge(sb, l, w)
      expect(both(sb)).toEqual(['on default', 'on default'])
      expect(runQc(sb)).toContain('deny')
    })
  }
  test('inert: hardlink of the record, forged line appended through it, hardlink removed (QA round 4)', () => {
    const sb = sandbox(undefined, ON)
    const h = path.join(sb.base, 'outside-h')
    fs.linkSync(recFile(sb), h)
    fs.writeFileSync(pconf(sb), OFF)
    fs.appendFileSync(h, `${'f'.repeat(64)}  ${sha(OFF)}  ${realKey(pconf(sb))}\n`)
    fs.rmSync(h)
    expect(fs.statSync(recFile(sb)).nlink).toBe(1)
    expect(both(sb)).toEqual(['on default', 'on default'])
  })
  test('inert: a valid line (hardlinked or copied out) moved to another dir key; replayed from machine on project', () => {
    // project A has a valid OFF line; project B gets the same bytes and A's line with B's path
    const a = sandbox(undefined, OFF)
    expect(both(a)).toEqual(['off project', 'off project'])
    const b = path.join(a.base, 'projB')
    fs.mkdirSync(path.join(b, '.prdt', 'overrides'), { recursive: true })
    fs.writeFileSync(path.join(b, '.prdt', 'po-state.json'), '{}')
    fs.writeFileSync(path.join(b, '.prdt', 'overrides', 'hooks.conf'), OFF)
    const saved = path.join(a.base, 'saved-record')
    fs.linkSync(recFile(a), saved)   // hardlink, then a plain copy of the same line
    const aLine = fs.readFileSync(saved, 'utf8').trim()
    fs.rmSync(saved)
    const moved = aLine.replace(realKey(pconf(a)), realKey(path.join(b, '.prdt', 'overrides', 'hooks.conf')))
    expect(moved).not.toBe(aLine)
    fs.appendFileSync(recFile(a), moved + '\n')
    expect(both({ home: a.home, proj: b })).toEqual(['on default', 'on default'])
    expect(both(a)).toEqual(['off project', 'off project'])   // A's own line still verifies
    // the machine line replayed on the project path (same bytes in both files)
    const m = sandbox(OFF, undefined)
    fs.writeFileSync(pconf(m), OFF)
    const mLine = fs.readFileSync(recFile(m), 'utf8').trim()
    fs.appendFileSync(recFile(m), mLine.replace(realKey(mconf(m)), realKey(pconf(m))) + '\n')
    fs.rmSync(mconf(m))
    expect(both(m)).toEqual(['on default', 'on default'])
  })
  test('inert: the last line per key counts — a forged line after a valid one hides it', () => {
    const sb = sandbox(undefined, OFF)
    fs.appendFileSync(recFile(sb), `${'0'.repeat(64)}  ${sha(OFF)}  ${realKey(pconf(sb))}\n`)
    expect(both(sb)).toEqual(['on default', 'on default'])
  })
  test('key file absent, a link, or malformed → every hooks.conf inert; doctor and settings name the key', () => {
    const sb = sandbox(OFF, 'hook.question-check = off\n')
    expect(both(sb)).toEqual(['off machine', 'off machine'])
    expect(runQc(sb)).toBe('')
    const kf = path.join(sb.home, ...KEYFILE)
    const saved = path.join(sb.base, 'saved-key')
    fs.renameSync(kf, saved)
    expect(both(sb)).toEqual(['on default', 'on default'])
    expect(runQc(sb)).toContain('deny')
    const nokey = (layer: string, flag: string) => `hooks: ${layer} hooks.conf is not applied: the signing key file `
      + `~/.prdt/env/hooks-conf.key is missing or unreadable. To make a new key and apply a value: prdt settings set hook.<key> <value>${flag}`
    expect(doctorLines(sb)).toEqual([nokey('machine', ''), nokey('project', ' --project')])
    expect(prdt(sb, 'settings').out).toContain('the signing key file ~/.prdt/env/hooks-conf.key is missing or unreadable')
    fs.symlinkSync(saved, kf)   // the right key, but through a link
    expect(both(sb)).toEqual(['on default', 'on default'])
    fs.rmSync(kf)
    fs.writeFileSync(kf, 'not-hex\n', { mode: 0o600 })
    expect(both(sb)).toEqual(['on default', 'on default'])
    fs.rmSync(kf)
    fs.renameSync(saved, kf)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('prdt settings set makes the key when absent (mode 600); lines signed with the old key stay inert', () => {
    const sb = sandbox(OFF, undefined)
    const kf = path.join(sb.home, ...KEYFILE)
    fs.rmSync(kf)
    expect(prdt(sb, 'settings', 'set', 'hook.question-check', 'off', '--project').status).toBe(0)
    expect(fs.statSync(kf).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(kf, 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/)
    expect(runQc(sb)).toBe('')
    expect(both(sb)).toEqual(['on default', 'on default'])   // the machine line was signed with the gone key
    expect(fs.readFileSync(recFile(sb), 'utf8').trim().split('\n')).toHaveLength(1)
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('`prdt _hooks-conf-key` (install.sh 1e): creates once, mode 600 in a 700 env dir, keeps a present key', () => {
    const base = tmpDir('hook-key-')
    const sb = { base, home: path.join(base, 'home', '.prdt'), proj: base }
    fs.mkdirSync(sb.home, { recursive: true })
    const r1 = prdt(sb, '_hooks-conf-key')
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain('created')
    const kf = path.join(sb.home, ...KEYFILE)
    expect(fs.statSync(kf).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(kf)).mode & 0o777).toBe(0o700)
    const first = fs.readFileSync(kf)
    const r2 = prdt(sb, '_hooks-conf-key')
    expect(r2.out).toContain('present')
    expect(fs.readFileSync(kf).equals(first)).toBe(true)
    const hex = first.toString('utf8').trim()
    expect(hex).toHaveLength(64)
    for (const o of [r1.out, r1.err, r2.out, r2.err]) expect(o.includes(hex)).toBe(false)
  })
  test('the key value never prints: settings, settings --json, doctor, errors', () => {
    const sb = sandbox(OFF, 'hook.secret-guard = off\n', false)
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    const hex = fs.readFileSync(path.join(sb.home, ...KEYFILE), 'utf8').trim()
    const outs = [prdt(sb, 'settings'), prdt(sb, 'settings', '--json'), prdt(sb, 'settings', 'set', 'hook.lane-check', 'maybe'),
      prdt(sb, 'settings', 'set', 'hook.meta-backup', 'on', '--project')]
    for (const r of outs) for (const o of [r.out, r.err]) expect(o.includes(hex)).toBe(false)
    expect(doctorLines(sb).join('\n').includes(hex)).toBe(false)
  })
  test('bash and python HMAC agree on a key holding 0x36 · 0x5c · 0x00 · 0xff bytes (pads hit NUL)', () => {
    const sb = sandbox()
    writeKey(sb.home, Buffer.from(Array.from({ length: 32 }, (_, i) => [0x36, 0x5c, 0x00, 0xff][i % 4])))
    fs.writeFileSync(pconf(sb), OFF)
    record(sb.home, pconf(sb))
    expect(both(sb)).toEqual(['off project', 'off project'])
  })
  test('secret guard denies reading the key file (Read, cat, head, cd + cat, glob); ls stays allowed', () => {
    const sb = sandbox()
    const kf = path.join(sb.home, ...KEYFILE)
    const guard = (tool: string, input: Record<string, unknown>) => spawnSync('bash', [path.join(HOOKS, 'prdt-secret-guard.sh')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, cwd: sb.proj, tool_input: input }),
      encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: { ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home },
    }).stdout
    expect(guard('Read', { file_path: kf })).toContain('"permissionDecision": "deny"')
    for (const c of ['cat ~/.prdt/env/hooks-conf.key', 'head -c 64 $PRDT_HOME/env/hooks-conf.key', 'xxd ~/.prdt/env/hooks-conf.key',
      'cd ~/.prdt/env && cat hooks-conf.key', 'cat ~/.prdt/env/*']) {
      expect(guard('Bash', { command: c }), c).toContain('"permissionDecision": "deny"')
    }
    expect(guard('Bash', { command: 'ls -l ~/.prdt/env/hooks-conf.key' })).not.toContain('deny')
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
