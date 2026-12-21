/**
 * T-1439 — hook settings from hooks.conf (design docs/productune/artifacts/v1.18/hook-override-design.md).
 *
 * - The reader is copied on purpose (hooks run `python3 -I`, and do not source hooks/lib, T-561 B):
 *   the python block in 4 files and the bash block in 2 are pinned byte-identical here.
 * - Precedence env > project > machine > default; a project line only turns hook.meta-backup off.
 * - The floor hooks hold no reader; a hooks.conf line naming one is reported, never obeyed.
 * - `prdt settings set hook.<key>` (+ `--project`) writes the file and records its sha256 under run/; the record ends
 *   in one `sig <hex>` line, an ECDSA P-256 signature made with the private key read from the login keychain behind
 *   its allow dialog (T-1774 A). Readers verify it with the public key pinned in a root-owned file (T-1785 A:
 *   /Library/Application Support/prdt/hooks-conf.pub); the keychain item's comment is never read for that.
 * - `security` and `osascript` are ALWAYS stubs here (a sandbox file that models the keychain item: comment = public
 *   key, secret = private key, every secret read logged as `dialog`; the admin dialog runs its script minus the
 *   chown, logged as `admin`); the real login keychain and the real /Library are never read or written. The pin
 *   lives in the sandbox: readers take its path and the owner uid it must have from constants the tests repoint
 *   (HOOK_CONF_PIN · HOOK_CONF_PIN_UID · HS_PIN · HS_PIN_UID → the sandbox file, this test's uid); hooks run as
 *   sandbox copies with those constants replaced.
 * - Tests never print a private key: they compare by presence only.
 * - The worktree guard keeps the simple direct-write denies (Write · Edit · redirect · cp · mv · tee naming the path).
 * Sandboxes only: PRDT_HOME / HOME are tmp dirs, the real ~/.prdt is never read or written.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import crypto from 'crypto'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { pinDir } from '../helpers/pin-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const HOOKS = path.join(SCRIPTS, 'hooks')
const read = (...p: string[]) => fs.readFileSync(path.join(SCRIPTS, ...p), 'utf8')
const PY_FILES = ['hooks/prdt-lane-check.sh', 'hooks/prdt-question-check.sh', 'hooks/prdt-auto-open.sh', 'hooks/prdt-user-prompt.sh', 'prdt_cmd/settings.py']
const SH_FILES = ['hooks/prdt-session-start.sh', 'hooks/prdt-auto-open.sh', 'hooks/prdt-call-governor.sh', 'hooks/prdt-dispatch-gate.sh']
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
const PY_PIN = 'HOOK_CONF_PIN = "/Library/Application Support/prdt/hooks-conf.pub"'
const PY_UID = 'HOOK_CONF_PIN_UID = 0'
const SH_PIN = 'HS_PIN="/Library/Application Support/prdt/hooks-conf.pub"'
const SH_UID = 'HS_PIN_UID=0'
const UID = process.getuid!()

type Keys = { pub: string; priv: string; key: crypto.KeyObject }
/** An ECDSA P-256 pair in the keychain item's shapes: public = base64 SPKI DER, private = base64 PKCS#8 DER. */
function keypair(): Keys {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    priv: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), key: privateKey }
}

/** A `security` stub in `dir`: `find-generic-password` without -w prints the item's attributes (comment = `pub`),
 *  with -w logs `dialog` and prints `priv` (exit 128 while `deny` exists); `-i` takes one add-generic-password line
 *  on stdin and stores its -j · -w · -T. Absent `pub` → the item is absent (exit 44). Logs never carry a key. */
function writeStub(dir: string, keys?: Keys) {
  fs.mkdirSync(dir, { recursive: true })
  if (keys) {
    fs.writeFileSync(path.join(dir, 'pub'), keys.pub)
    fs.writeFileSync(path.join(dir, 'priv'), keys.priv)
  }
  const sec = path.join(dir, 'security')
  fs.writeFileSync(sec, `#!/bin/bash
D=${JSON.stringify(dir)}
if [ "$1" = -i ]; then
  echo "add argv=$*" >> "$D/log"
  exec /usr/bin/python3 -I -c '
import shlex, sys
t = shlex.split(sys.stdin.read()); d = sys.argv[1]
assert t[0] == "add-generic-password", t[0]
o, i = {}, 1
while i < len(t) - 1:
    o[t[i]] = t[i + 1]; i += 2
open(d + "/pub", "w").write(o["-j"]); open(d + "/priv", "w").write(o["-w"]); open(d + "/acl", "w").write(repr(o["-T"]))
open(d + "/kc", "w").write(t[-1])
' "$D"
fi
[ "$1" = find-generic-password ] || exit 2
w=0; for a in "$@"; do [ "$a" = -w ] && w=1; done
echo "find w=$w" >> "$D/log"
[ -f "$D/pub" ] || { echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44; }
if [ $w = 1 ]; then echo dialog >> "$D/log"; [ -f "$D/deny" ] && exit 128; cat "$D/priv"; echo; exit 0; fi
printf 'keychain: "%s"\\nclass: "genp"\\nattributes:\\n    "acct"<blob>="signing-key"\\n    "icmt"<blob>="%s"\\n    "svce"<blob>="prdt-hooks-conf"\\n' "\${@: -1}" "$(cat "$D/pub")"
`, { mode: 0o755 })
  return sec
}
/** An `osascript` stub in `dir` (the admin dialog): logs `admin` + the prompt, exits 1 while `deny` exists, else
 *  runs the `do shell script` body with /bin/sh minus its `chown root:wheel` (a test cannot chown to root). */
function writeOsa(dir: string) {
  fs.mkdirSync(dir, { recursive: true })
  const osa = path.join(dir, 'osascript')
  fs.writeFileSync(osa, `#!/usr/bin/python3 -I
import re, subprocess, sys
d = ${JSON.stringify(dir)}
assert sys.argv[1] == "-e", sys.argv
m = re.fullmatch(r'do shell script "((?:[^"\\\\]|\\\\.)*)" with prompt "((?:[^"\\\\]|\\\\.)*)" with administrator privileges', sys.argv[2])
un = lambda t: re.sub(r'\\\\(.)', r'\\1', t)
open(d + "/log", "a").write("admin " + un(m.group(2)) + "\\n")
try:
    open(d + "/deny").close(); sys.exit(1)
except FileNotFoundError:
    pass
sys.exit(subprocess.run(["/bin/sh", "-c", un(m.group(1)).replace("/usr/sbin/chown root:wheel", ":")]).returncode)
`, { mode: 0o755 })
  return osa
}
const stubLog = (sec: string) => { const f = path.join(path.dirname(sec), 'log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' }

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const realKey = (file: string) => path.join(fs.realpathSync(path.dirname(file)), path.basename(file))
/** `body` + its `sig <hex>` line, signed with `key`. */
const signed = (body: string, key: crypto.KeyObject) => body + `sig ${crypto.sign('sha256', Buffer.from(body), key).toString('hex')}\n`
const recBody = (rec: string) => fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8').split('\n').filter((l) => l && !l.startsWith('sig ')) : []

type Sb = { base: string; home: string; proj: string; sec: string; keys: Keys; pin: string }
/** What `prdt settings` records for `file`: the record with its `<sha256>  <key>` line set (sha256 of the first 65536
 *  bytes, keyed by its dir's real path + name), re-signed with `key` (default: the sandbox keychain's key). */
function record(sb: Sb, file: string, key: crypto.KeyObject = sb.keys.key) {
  const rec = path.join(sb.home, ...RECORD)
  const k = realKey(file)
  const lines = recBody(rec).filter((l) => !l.endsWith(`  ${k}`))
  fs.mkdirSync(path.dirname(rec), { recursive: true })
  fs.writeFileSync(rec, signed([...lines, `${sha(fs.readFileSync(file).subarray(0, 65536))}  ${k}`].join('\n') + '\n', key))
}

/** Pin `pub` at `pin` as install does (dir 0755, file 0644, owned by this test's uid in place of root). */
function writePin(pin: string, pub: string) {
  fs.mkdirSync(path.dirname(pin), { recursive: true, mode: 0o755 })
  fs.writeFileSync(pin, pub + '\n', { mode: 0o644 })
}

/** A sandbox: machine home + one project (`.prdt/po-state.json`), a login keychain file under its HOME and a `security`
 *  stub holding the signing item (`item: false` → no item), its public key pinned at `<base>/lib/prdt/hooks-conf.pub`
 *  (`pinned: false` → no pin), each hooks.conf optional and recorded as `prdt settings` would (`recorded: false` →
 *  written by hand, no record). */
function sandbox(machine?: string, project?: string, recorded = true, item = true, pinned = true): Sb {
  const base = tmpDir('hook-conf-')
  const home = path.join(base, 'home', '.prdt')
  const proj = path.join(base, 'proj')
  fs.mkdirSync(path.join(home, 'overrides'), { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  fs.mkdirSync(path.join(base, 'home', 'Library', 'Keychains'), { recursive: true })
  fs.writeFileSync(path.join(base, 'home', 'Library', 'Keychains', 'login.keychain-db'), '')
  const keys = keypair()
  const sec = writeStub(path.join(base, 'stub'), item ? keys : undefined)
  const pin = path.join(pinDir('hook-conf-pin-'), 'prdt', 'hooks-conf.pub')   // a chain the pin check passes
  if (pinned) writePin(pin, keys.pub)
  const sb = { base, home, proj, sec, keys, pin }
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  const mf = path.join(home, 'overrides', 'hooks.conf')
  const pf = path.join(proj, '.prdt', 'overrides', 'hooks.conf')
  if (machine !== undefined) fs.writeFileSync(mf, machine)
  if (project !== undefined) fs.writeFileSync(pf, project)
  if (recorded) for (const [c, f] of [[machine, mf], [project, pf]] as const) if (c !== undefined) record(sb, f)
  return sb
}

const CLEAN_ENV = (() => {
  const e: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['PRDT_LANE_CHECK', 'PRDT_QUESTION_CHECK', 'PRDT_META_BACKUP', 'PRDT_VIEWER_ENSURE',
    'PRDT_LAYOUT_PROPOSAL', 'PRDT_AUTO_OPEN_DEBOUNCE_SECS', 'PRDT_VIEWER_REGEN_BACKOFF_SECS']) delete e[k]
  return e
})()
const envFor = (sb: { home: string }, env: NodeJS.ProcessEnv = {}) =>
  ({ ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home, ...env })

function pyRead(key: string, sb: Sb, env: NodeJS.ProcessEnv = {}, root: string | null = sb.proj, pin = sb.pin, uid = UID) {
  const code = `import os, sys\n${block(read('prdt_cmd/settings.py'), 'py')}\n`
    + `HOOK_CONF_PIN = sys.argv[3]; HOOK_CONF_PIN_UID = int(sys.argv[4])\n`
    + `print("%s %s" % hook_setting(sys.argv[1], sys.argv[2] or None))`
  const r = spawnSync('python3', ['-I', '-c', code, key, root ?? '', pin, String(uid)], { encoding: 'utf8', env: envFor(sb, env) })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim()
}

function shRead(args: string[], sb: Sb, env: NodeJS.ProcessEnv = {}, pin = sb.pin, uid = UID) {
  const code = `${block(read('hooks/prdt-session-start.sh'), 'sh')}\nHS_PIN="$1"; HS_PIN_UID="$2"; shift 2\nhook_setting "$@"\n`
    + `printf '%s %s' "$HOOK_VAL" "$HOOK_LAYER"`
  const r = spawnSync('/bin/bash', ['-c', code, 'x', pin, String(uid), ...args], { encoding: 'utf8', env: envFor(sb, env) })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.trim()
}

/** Every hook copied into `<base>/hooks` with its pin constants pointed at the sandbox pin and this test's uid (the
 *  files that hold none are copied as they are). */
function hookCopies(sb: Sb) {
  const dir = path.join(sb.base, 'hooks')
  if (fs.existsSync(dir)) return dir
  fs.mkdirSync(dir)
  for (const f of fs.readdirSync(HOOKS)) {
    const src = path.join(HOOKS, f)
    if (!fs.statSync(src).isFile()) continue
    const text = fs.readFileSync(src, 'utf8').split(PY_PIN).join(`HOOK_CONF_PIN = ${JSON.stringify(sb.pin)}`)
      .split(PY_UID).join(`HOOK_CONF_PIN_UID = ${UID}`)
      .split(SH_PIN).join(`HS_PIN=${JSON.stringify(sb.pin)}`).split(SH_UID).join(`HS_PIN_UID=${UID}`)
    fs.writeFileSync(path.join(dir, f), text, { mode: fs.statSync(src).mode })
  }
  return dir
}

describe('copies', () => {
  test('the python reader is byte-identical in its 5 copies', () => {
    const canon = block(read(PY_FILES[0]), 'py')
    for (const f of PY_FILES) expect(block(read(f), 'py'), f).toBe(canon)
  })
  test('the bash reader is byte-identical in its 4 copies', () => {
    const canon = block(read(SH_FILES[0]), 'sh')
    for (const f of SH_FILES) expect(block(read(f), 'sh'), f).toBe(canon)
  })
  test('floor hooks and the injecting hooks hold no reader, but T-1822 thresholds; session-start reads only its 3 keys', () => {
    // T-1822: the threshold keys a floor / injecting hook reads (never an on/off switch, never its floor line)
    const READS: Record<string, string[]> = {
      'prdt-call-governor.sh': ['hook.governor-warn-at'],
      'prdt-dispatch-gate.sh': ['hook.dispatch-idle-mins', 'hook.dispatch-stale-hours'],
      'prdt-user-prompt.sh': ['hook.batch-ask-min', 'hook.hot-lines-every', 'hook.lang-min-share'],
    }
    for (const f of [...FLOOR, ...INJECT]) {
      const s = fs.readFileSync(path.join(HOOKS, f), 'utf8')
      const keys = [...s.matchAll(/^\s*(?:[A-Z_]+ = \w+\()?hook_setting[ (]"?(hook\.[a-z-]+)/gm)].map((m) => m[1]).sort()
      expect(keys, f).toEqual(READS[f] ?? [])
      if (!READS[f]) expect(s, f).not.toContain('HOOK_SETTINGS')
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
    ['env off is ignored for a PO check (T-1785 A): the project file applies', undefined, 'hook.lane-check = on\n', { PRDT_LANE_CHECK: 'off' }, 'on project'],
    ['env off is ignored for a PO check over a machine off too: the file decides', 'hook.lane-check = off\n', undefined, { PRDT_LANE_CHECK: 'off' }, 'off machine'],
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

describe('env layer (T-1785 A): the PO checks take no off from env; other keys keep env precedence', () => {
  const PO: Array<[string, string]> = [['hook.lane-check', 'PRDT_LANE_CHECK'], ['hook.question-check', 'PRDT_QUESTION_CHECK']]
  // the shape a Claude Code settings.json `env` block hands every hook process (QA repro, T-1439 / T-1775)
  const SETTINGS_ENV = (JSON.parse(JSON.stringify({ env: { PRDT_LANE_CHECK: 'off', PRDT_QUESTION_CHECK: 'off' } })) as { env: NodeJS.ProcessEnv }).env
  const rd = (key: string, v: string, sb: Sb, env: NodeJS.ProcessEnv) =>
    [pyRead(key, sb, env), shRead([key, v, 'off', 'on', sb.proj], sb, env)]
  test('env `off` (in process · settings.json env shape): no file → on default; a file on → on project', () => {
    for (const [key, v] of PO) {
      for (const env of [{ [v]: 'off' }, SETTINGS_ENV]) {
        expect(rd(key, v, sandbox(), env), `${key} ${JSON.stringify(env)}`).toEqual(['on default', 'on default'])
        expect(rd(key, v, sandbox(undefined, `${key} = on\n`), env)).toEqual(['on project', 'on project'])
      }
    }
  })
  test('empty value and case variants never turn a PO check off', () => {
    for (const [key, v] of PO) for (const val of ['', 'OFF', 'Off', ' off', 'off ', '0', 'false']) {
      expect(rd(key, v, sandbox(), { [v]: val }), `${key}=${JSON.stringify(val)}`).toEqual(['on env', 'on env'])
    }
  })
  test('env `on` still beats a file off for a PO check (turning a check on is no bypass)', () => {
    expect(rd('hook.lane-check', 'PRDT_LANE_CHECK', sandbox('hook.lane-check = off\n'), { PRDT_LANE_CHECK: 'on' })).toEqual(['on env', 'on env'])
  })
  test('other keys keep env precedence: meta-backup 0 → off env, seconds as given', () => {
    const sb = sandbox(undefined, 'hook.meta-backup = off\n')
    expect(pyRead('hook.meta-backup', sb, { PRDT_META_BACKUP: '0' })).toBe('off env')
    expect(shRead(['hook.meta-backup', 'PRDT_META_BACKUP', '0', 'on', sb.proj], sb, { PRDT_META_BACKUP: '0' })).toBe('off env')
    expect(pyRead('hook.viewer-ensure', sandbox(), { PRDT_VIEWER_ENSURE: '0' })).toBe('off env')
    expect(pyRead('hook.layout-proposal', sandbox(), { PRDT_LAYOUT_PROPOSAL: '0' })).toBe('off env')
    expect(pyRead('hook.viewer-regen-backoff-secs', sandbox(), { PRDT_VIEWER_REGEN_BACKOFF_SECS: '5' })).toBe('5 env')
  })
  test('question-check hook run (AskUserQuestion deny): env off from settings.json still denies', () => {
    expect(runQc(sandbox(), SETTINGS_ENV)).toContain('"permissionDecision": "deny"')
    expect(runQc(sandbox(undefined, 'hook.question-check = off\n'), SETTINGS_ENV)).toBe('')
  })
})

function askEvent(cwd: string) {
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd, tool_input: {}, agent_type: 'prdt-po' })
}
function runQc(sb: Sb, env: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [path.join(hookCopies(sb), 'prdt-question-check.sh')], {
    input: askEvent(sb.proj), encoding: 'utf8', timeout: subprocessTimeout('hook'), env: envFor(sb, env),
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
      env: envFor(sb),
    })
    expect(r.stdout).toContain('deny')
  })
})

const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const DISCIPLINE = path.resolve(SCRIPTS, '..', 'discipline')
/** `prdt <args>` as the CLI runs it, with its `security` constant pointed at `sec` (default: the sandbox stub), its
 *  `osascript` at the sandbox admin-dialog stub, its pin at the sandbox pin. */
const PRDT_RUN = `
import os, sys, importlib.util, importlib.machinery
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
m.HOOK_CONF_SECURITY, m.HOOK_CONF_OSASCRIPT, m.HOOK_CONF_PIN = sys.argv[2:5]
m.HOOK_CONF_PIN_UID = os.getuid()
sys.argv = ["prdt"] + sys.argv[5:]
m.main()
`
const osaFor = (sb: { base: string }) => writeOsa(path.join(sb.base, 'osa'))
function prdtAs(sb: Sb, sec: string, ...args: string[]) {
  const r = spawnSync('python3', ['-I', '-c', PRDT_RUN, PRDT_CLI, sec, osaFor(sb), sb.pin, ...args], {
    cwd: sb.proj, encoding: 'utf8', timeout: subprocessTimeout('cli'),
    env: envFor(sb, { PRDT_DISCIPLINE: DISCIPLINE, PRDT_LANG: 'en', PRDT_META_BACKUP: '0',
      PRDT_RESOLVER_TIMEOUT_S: String(Math.ceil(subprocessTimeout('hook') / 1000)) }),
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const prdt = (sb: Sb, ...args: string[]) => prdtAs(sb, sb.sec, ...args)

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
m.HOOK_CONF_SECURITY, m.HOOK_CONF_PIN, m.HOOK_CONF_PIN_UID = sys.argv[3], sys.argv[4], int(sys.argv[5])
print("\\n".join(m.hook_conf_warnings(sys.argv[2])))
`
/** `prdt doctor`'s hook-settings check, called as a function (SourceFileLoader on scripts/prdt). */
function doctorLines(sb: Sb, uid = UID) {
  const r = spawnSync('python3', ['-I', '-c', PY_LOADER, PRDT_CLI, sb.proj, sb.sec, sb.pin, String(uid)], {
    encoding: 'utf8', env: envFor(sb, { PRDT_LANG: 'en' }),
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
  const both = (sb: Sb) =>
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
    expect(both({ ...a, proj: d })).toEqual(['on default', 'on default'])
    expect(both(a)).toEqual(['off project', 'off project'])
    // a project dir reached through a symlinked root still applies (the key is the root's real path)
    const alias = path.join(a.base, 'alias')
    fs.symlinkSync(a.proj, alias)
    expect(both({ ...a, proj: alias })).toEqual(['off project', 'off project'])
    // the machine overrides dir symlinked to a recorded project dir counts as absent for the machine layer
    fs.rmSync(path.join(a.home, 'overrides'), { recursive: true })
    fs.symlinkSync(pdir(a), path.join(a.home, 'overrides'))
    expect(both({ ...a, proj: d })).toEqual(['on default', 'on default'])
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
    expect(fs.readFileSync(path.join(sb.home, ...RECORD), 'utf8')).toMatch(/^sig [0-9a-f]+\n$/)   // no line, still signed
  })
  test('catalogued rows: ko and en, no em dash', () => {
    const cat = JSON.parse(read('prdt-messages.json'))
    for (const lang of ['ko', 'en']) for (const k of ['settings.hooks-conf.norecord', 'settings.hooks-conf.mismatch', 'settings.hooks-conf.nopin',
      'settings.hooks-conf.badpin', 'settings.hooks-key.prompt',
      ...['pin_prompt', 'pin_prompt_replace', 'pin_present', 'pin_written', 'pin_replaced', 'pin_not_written', 'pin_kept'].map((r) => `settings.hooks-key.${r}`),
      ...['unsupported', 'missing', 'nopin', 'badpin', 'denied', 'mismatch'].map((r) => `settings.error.hooks-key.${r}`)]) {
      expect(cat[lang][k], `${lang} ${k}`).toBeTruthy()
      expect(cat[lang][k]).not.toContain('—')
    }
  })
})

describe('signature (T-1774 A · T-1785 A): the record counts only when its signature verifies under the pinned public key', () => {
  const OFF = 'hook.lane-check = off\n'
  const ON = 'hook.lane-check = on\n'
  const both = (sb: Sb, pin = sb.pin, uid = UID) =>
    [pyRead('hook.lane-check', sb, {}, sb.proj, pin, uid), shRead(['hook.lane-check', 'PRDT_LANE_CHECK', 'off', 'on', sb.proj], sb, {}, pin, uid)]
  const recFile = (sb: { home: string }) => path.join(sb.home, ...RECORD)
  const pconf = (sb: { proj: string }) => path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf')
  const mconf = (sb: { home: string }) => path.join(sb.home, 'overrides', 'hooks.conf')
  const dialogs = (sb: Sb) => stubLog(sb.sec).split('\n').filter((l) => l === 'dialog').length
  const EN = JSON.parse(read('prdt-messages.json')).en
  /** The project file turned OFF by hand, the record rewritten to vouch for it by `how`. */
  const forged: Array<[string, (sb: Sb, body: string) => string]> = [
    ['no sig line (the T-1773 shape)', (_sb, body) => body],
    ['a made-up sig', (_sb, body) => body + `sig ${'30'.repeat(36)}\n`],
    ['a sig under another key (the PO\'s own pair)', (_sb, body) => signed(body, keypair().key)],
    ['the old valid sig kept, a line added above it', (sb, body) => body + fs.readFileSync(recFile(sb), 'utf8').split('\n').find((l) => l.startsWith('sig ')) + '\n'],
  ]
  const writers: Array<[string, (rec: string, text: string) => void]> = [
    ['Bash', (rec, text) => expect(spawnSync('bash', ['-c', 'printf "%s" "$1" > "$2"', 'x', text, rec]).status).toBe(0)],
    ['a python script file', (rec, text) => expect(spawnSync('python3', ['-I', '-c',
      'import sys; open(sys.argv[2], "w").write(sys.argv[1])', text, rec]).status).toBe(0)],
    ['Write', (rec, text) => fs.writeFileSync(rec, text)],
  ]
  for (const [wn, w] of writers) for (const [fn, f] of forged) {
    test(`inert: record rewritten by ${wn} with ${fn}`, () => {
      const sb = sandbox(undefined, ON)
      expect(both(sb)).toEqual(['on project', 'on project'])
      fs.writeFileSync(pconf(sb), OFF)
      w(recFile(sb), f(sb, `${sha(OFF)}  ${realKey(pconf(sb))}\n`))
      expect(both(sb)).toEqual(['on default', 'on default'])
      expect(runQc(sb)).toContain('deny')
      expect(dialogs(sb)).toBe(0)
    })
  }
  test('PO Bash `prdt settings set hook.* off` reaches the keychain dialog; denied → catalogued refusal, nothing changes', () => {
    const sb = sandbox(undefined, 'hook.question-check = on\n')
    const before = fs.readFileSync(recFile(sb), 'utf8')
    fs.writeFileSync(path.join(path.dirname(sb.sec), 'deny'), '')
    const r = prdt(sb, 'settings', 'set', 'hook.lane-check', 'off')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.hooks-key.prompt'])
    expect(r.err).toContain(EN['settings.error.hooks-key.denied'])
    expect(dialogs(sb)).toBe(1)
    expect(fs.readFileSync(recFile(sb), 'utf8')).toBe(before)
    expect(fs.existsSync(mconf(sb))).toBe(false)
    expect(prdt(sb, 'settings', 'unset', 'hook.question-check', '--project').status).not.toBe(0)
    expect(fs.existsSync(pconf(sb))).toBe(true)
    expect(both(sb)).toEqual(['on default', 'on default'])
    fs.rmSync(path.join(path.dirname(sb.sec), 'deny'))   // the user clicks Allow
    const ok = prdt(sb, 'settings', 'set', 'hook.lane-check', 'off')
    expect(ok.status, ok.err).toBe(0)
    expect(dialogs(sb)).toBe(3)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('the secret is read in one place only (hook_conf_sign, with -w); no reader and no hook run asks for it', () => {
    const src = read('prdt_cmd/settings.py')
    expect([...src.matchAll(/"-w"/g)]).toHaveLength(1)
    const fn = src.slice(src.indexOf('def hook_conf_sign('), src.indexOf('def hook_conf_key_create('))
    expect(fn).toContain('"-w"')
    for (const f of [...PY_FILES, ...SH_FILES]) expect(block(read(f), f.endsWith('.py') || !SH_FILES.includes(f) ? 'py' : 'sh')).not.toMatch(/-w\b/)
    const sb = sandbox(OFF, 'hook.question-check = off\n')
    expect(runQc(sb)).toBe('')
    expect(both(sb)).toEqual(['off machine', 'off machine'])
    expect(dialogs(sb)).toBe(0)
  })
  test('a PO script importing the signer with its own `security` + key pair: refused (mismatch), readers unchanged', () => {
    const sb = sandbox(undefined, ON)
    const mine = keypair()
    const fake = writeStub(path.join(sb.base, 'po-stub'), mine)
    // its own public key on disk under PRDT_HOME too: no reader looks there
    fs.writeFileSync(path.join(sb.home, 'run', 'hooks-conf.pub'), mine.pub)
    const before = fs.readFileSync(recFile(sb), 'utf8')
    const r = prdtAs(sb, fake, 'settings', 'set', 'hook.lane-check', 'off')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.error.hooks-key.mismatch'].replace('{pin}', sb.pin))
    expect(fs.readFileSync(recFile(sb), 'utf8')).toBe(before)
    // a record it signs itself (no signer) is inert too: the pin holds the real key
    fs.writeFileSync(mconf(sb), OFF)
    fs.writeFileSync(recFile(sb), signed(`${sha(OFF)}  ${realKey(mconf(sb))}\n`, mine.key))
    expect(both(sb)).toEqual(['on default', 'on default'])
    expect(dialogs(sb)).toBe(0)
    expect(doctorLines(sb)).toContain('hooks: machine hooks.conf is not applied: prdt settings has no record of writing it. '
      + 'To apply a value: prdt settings set hook.<key> <value>')
  })
  test('keychain item absent → set refuses (missing); the pinned key still verifies the existing records', () => {
    const sb = sandbox(OFF, 'hook.question-check = off\n')
    fs.rmSync(path.join(path.dirname(sb.sec), 'pub'))
    expect(both(sb)).toEqual(['off machine', 'off machine'])
    expect(runQc(sb)).toBe('')
    const r = prdt(sb, 'settings', 'set', 'hook.lane-check', 'on')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.error.hooks-key.missing'])
    expect(dialogs(sb)).toBe(0)
  })
  test('no pin → every hooks.conf inert, set refuses (nopin) with no dialog, list and doctor name it', () => {
    const sb = sandbox(OFF, 'hook.question-check = off\n')
    expect(runQc(sb)).toBe('')
    fs.rmSync(sb.pin)
    expect(both(sb)).toEqual(['on default', 'on default'])
    expect(runQc(sb)).toContain('deny')
    const r = prdt(sb, 'settings', 'set', 'hook.lane-check', 'off')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.error.hooks-key.nopin'].replace('{pin}', sb.pin))
    expect(dialogs(sb)).toBe(0)
    const line = (st: string, layer: string) => `hooks: ${EN[`settings.hooks-conf.${st}`].replace('{layer}', layer).replace('{pin}', sb.pin)}`
    expect(doctorLines(sb)).toEqual([line('nopin', 'machine'), line('nopin', 'project')])
    expect(prdt(sb, 'settings').out).toContain(`the verify key file ${sb.pin} is missing`)
  })
  test('not macOS (no `security`) → set refuses (unsupported); readers need only the pin', () => {
    const sb = sandbox(OFF)
    const none = path.join(sb.base, 'no-such-security')
    const r = prdtAs(sb, none, 'settings', 'set', 'hook.lane-check', 'on')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.error.hooks-key.unsupported'])
    expect(both(sb)).toEqual(['off machine', 'off machine'])
    expect(both(sb, path.join(sb.base, 'no-such-pin'))).toEqual(['on default', 'on default'])
  })
  test('the keychain secret is not the pinned key → set refuses (mismatch), nothing changes', () => {
    const sb = sandbox(OFF)
    const before = fs.readFileSync(recFile(sb), 'utf8')
    fs.writeFileSync(path.join(path.dirname(sb.sec), 'priv'), keypair().priv)
    const r = prdt(sb, 'settings', 'set', 'hook.question-check', 'off')
    expect(r.status).not.toBe(0)
    expect(r.err).toContain(EN['settings.error.hooks-key.mismatch'].replace('{pin}', sb.pin))
    expect(fs.readFileSync(recFile(sb), 'utf8')).toBe(before)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('residual (stated, not closed): an older signed record replayed with the bytes it vouched for applies again', () => {
    const sb = sandbox()
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    const oldRec = fs.readFileSync(recFile(sb)); const oldConf = fs.readFileSync(mconf(sb))
    expect(prdt(sb, 'settings', 'unset', 'hook.lane-check').status).toBe(0)
    expect(both(sb)).toEqual(['on default', 'on default'])
    fs.writeFileSync(recFile(sb), oldRec); fs.writeFileSync(mconf(sb), oldConf)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('`prdt _hooks-conf-key` (install.sh 1e): item made through stdin, access list empty, no key on disk or argv', () => {
    const sb = sandbox(undefined, undefined, true, false, false)
    const old = path.join(sb.home, 'env', 'hooks-conf.key')
    fs.mkdirSync(path.dirname(old), { recursive: true })
    fs.writeFileSync(old, 'ab'.repeat(32) + '\n', { mode: 0o600 })
    const r1 = prdt(sb, '_hooks-conf-key')
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain('created')
    expect(fs.existsSync(old)).toBe(false)
    const sd = path.dirname(sb.sec)
    expect(fs.readFileSync(path.join(sd, 'acl'), 'utf8')).toBe("''")
    expect(fs.readFileSync(path.join(sd, 'kc'), 'utf8')).toBe(path.join(path.dirname(sb.home), 'Library', 'Keychains', 'login.keychain-db'))
    const priv = fs.readFileSync(path.join(sd, 'priv'), 'utf8')
    const der = Buffer.from(priv, 'base64')
    expect(der.length).toBeGreaterThan(100)
    expect(stubLog(sb.sec)).toContain('add argv=-i\n')
    const r2 = prdt(sb, '_hooks-conf-key')
    expect(r2.out).toContain('present')
    for (const o of [r1.out, r1.err, r2.out, r2.err, stubLog(sb.sec)]) expect(o.includes(priv)).toBe(false)
    // nothing under HOME holds the private key, in base64 or raw DER
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : [])
    for (const f of walk(path.dirname(sb.home))) {
      const b = fs.readFileSync(f)
      expect(b.includes(Buffer.from(priv)) || b.includes(der), f).toBe(false)
    }
    // the made key signs and verifies end to end (real openssl, stubbed keychain, pinned by the admin-dialog stub)
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    expect(both(sb)).toEqual(['off machine', 'off machine'])
  })
  test('`prdt _hooks-conf-key` pins the public key through one admin dialog, only when absent or different', () => {
    const sb = sandbox(undefined, undefined, true, false, false)
    const sd = path.dirname(sb.sec)
    const osaLog = () => stubLog(path.join(sb.base, 'osa', 'osascript')).split('\n').filter((l) => l.startsWith('admin '))
    const KO = JSON.parse(read('prdt-messages.json')).ko
    const r1 = prdt(sb, '_hooks-conf-key')
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain(EN['settings.hooks-key.pin_written'].replace('{path}', sb.pin))
    expect(osaLog()).toEqual([`admin ${EN['settings.hooks-key.pin_prompt']}`])
    expect(fs.readFileSync(sb.pin, 'utf8')).toBe(fs.readFileSync(path.join(sd, 'pub'), 'utf8') + '\n')
    expect((fs.statSync(sb.pin).mode & 0o777).toString(8)).toBe('644')
    expect((fs.statSync(path.dirname(sb.pin)).mode & 0o777).toString(8)).toBe('755')
    expect(fs.existsSync(sb.pin + '.new')).toBe(false)
    // present and equal → no dialog
    const r2 = prdt(sb, '_hooks-conf-key')
    expect(r2.out).toContain(EN['settings.hooks-key.pin_present'].replace('{path}', sb.pin))
    expect(osaLog()).toHaveLength(1)
    // key rotation: the item made again → one more dialog, with the replace prompt
    for (const k of ['pub', 'priv']) fs.rmSync(path.join(sd, k))
    const r3 = prdt(sb, '_hooks-conf-key')
    expect(r3.status, r3.err).toBe(0)
    expect(r3.out).toContain(EN['settings.hooks-key.pin_replaced'].replace('{path}', sb.pin))
    expect(osaLog()).toEqual([`admin ${EN['settings.hooks-key.pin_prompt']}`, `admin ${EN['settings.hooks-key.pin_prompt_replace']}`])
    expect(fs.readFileSync(sb.pin, 'utf8')).toBe(fs.readFileSync(path.join(sd, 'pub'), 'utf8') + '\n')
    // the replace dialog refused (forged comment, the user cancels) → pin kept, its records still apply, exit 1
    expect(prdt(sb, 'settings', 'set', 'hook.lane-check', 'off').status).toBe(0)
    const pinned = fs.readFileSync(sb.pin, 'utf8')
    fs.writeFileSync(path.join(sb.base, 'osa', 'deny'), '')
    fs.writeFileSync(path.join(sd, 'pub'), keypair().pub)
    const r4 = prdt(sb, '_hooks-conf-key')
    expect(r4.status).toBe(1)
    expect(r4.out).toContain(EN['settings.hooks-key.pin_kept'].replace('{path}', sb.pin))
    expect(r4.out).not.toContain(EN['settings.hooks-key.pin_not_written'].replace('{path}', sb.pin))
    expect(fs.readFileSync(sb.pin, 'utf8')).toBe(pinned)
    expect(pyRead('hook.lane-check', sb)).toBe('off machine')
    expect(osaLog()).toHaveLength(3)
    // no pin and the first dialog refused → nothing pinned, pin_not_written, every hooks.conf ignored
    const sb2 = sandbox(undefined, undefined, true, false, false)
    fs.mkdirSync(path.join(sb2.base, 'osa'), { recursive: true })
    fs.writeFileSync(path.join(sb2.base, 'osa', 'deny'), '')
    const r5 = prdt(sb2, '_hooks-conf-key')
    expect(r5.status).toBe(1)
    expect(r5.out).toContain(EN['settings.hooks-key.pin_not_written'].replace('{path}', sb2.pin))
    expect(r5.out).not.toContain(EN['settings.hooks-key.pin_kept'].replace('{path}', sb2.pin))
    expect(fs.existsSync(sb2.pin)).toBe(false)
    // the ko catalogue carries every line this step prints
    for (const k of ['pin_prompt', 'pin_prompt_replace', 'pin_present', 'pin_written', 'pin_replaced', 'pin_not_written', 'pin_kept']) {
      expect(KO[`settings.hooks-key.${k}`]).toMatch(/[가-힣]/)
    }
  })
  test('`prdt _hooks-conf-key` skips without calling `security`: no login keychain under HOME, or no `security`', () => {
    const sb = sandbox(undefined, undefined, true, false)
    fs.rmSync(path.join(path.dirname(sb.home), 'Library', 'Keychains', 'login.keychain-db'))
    const r = prdt(sb, '_hooks-conf-key')
    expect(r.status).toBe(0)
    expect(r.out).toContain('skipped, no login keychain')
    expect(stubLog(sb.sec)).toBe('')
    const r2 = prdtAs(sb, path.join(sb.base, 'nope'), '_hooks-conf-key')
    expect(r2.out).toContain('skipped, no macOS keychain')
    expect(fs.existsSync(path.join(sb.base, 'osa', 'log'))).toBe(false)
  })
  test('`bash -x` of every hook (sandbox copies, a signed hooks.conf present): no private key in the trace', () => {
    const sb = sandbox(OFF, 'hook.question-check = off\n')
    const dir = hookCopies(sb)
    const ev = (name: string) => JSON.stringify(name === 'prdt-session-start.sh'
      ? { hook_event_name: 'SessionStart', cwd: sb.proj, source: 'startup' }
      : { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: sb.proj, tool_input: { command: 'ls' }, agent_type: 'prdt-po' })
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.sh'))) {
      const r = spawnSync('bash', ['-x', path.join(dir, f)], { input: ev(f), encoding: 'utf8', timeout: subprocessTimeout('hook'),
        env: envFor(sb, { PRDT_META_BACKUP: '0', PRDT_VIEWER_ENSURE: '0', PRDT_LAYOUT_PROPOSAL: '0' }) })
      expect(`${r.stdout}${r.stderr}`.includes(sb.keys.priv), f).toBe(false)
    }
    expect(dialogs(sb)).toBe(0)
  })
})

describe('pin check (T-1785 A): one check, the same verdict in the python and bash readers', () => {
  const OFF = 'hook.lane-check = off\n'
  const both = (sb: Sb, uid = UID) =>
    [pyRead('hook.lane-check', sb, {}, sb.proj, sb.pin, uid), shRead(['hook.lane-check', 'PRDT_LANE_CHECK', 'off', 'on', sb.proj], sb, {}, sb.pin, uid)]
  test('the readers hold no keychain call and read the pin path from one constant each', () => {
    for (const f of PY_FILES) {
      const b = block(read(f), 'py')
      expect(b, f).not.toMatch(/security|icmt|keychain\(/)
      expect(b.split(PY_PIN)).toHaveLength(2)
      expect(b.split(PY_UID)).toHaveLength(2)
    }
    for (const f of SH_FILES) {
      const b = block(read(f), 'sh')
      expect(b, f).not.toMatch(/HS_SECURITY|find-generic-password|icmt"/)
      expect(b.split(SH_PIN)).toHaveLength(2)
      expect(b.split(SH_UID)).toHaveLength(2)
    }
  })
  test('a good pin: the signed record applies in both readers', () => {
    expect(both(sandbox(OFF))).toEqual(['off machine', 'off machine'])
  })
  const bad: Array<[string, (sb: Sb) => void]> = [
    ['a link to a good key file', (sb) => {
      const real = path.join(path.dirname(sb.pin), 'real.pub'); fs.renameSync(sb.pin, real); fs.symlinkSync(real, sb.pin)
    }],
    ['group-writable (0664)', (sb) => fs.chmodSync(sb.pin, 0o664)],
    ['other-writable (0646)', (sb) => fs.chmodSync(sb.pin, 0o646)],
    ['its directory group-writable', (sb) => fs.chmodSync(path.dirname(sb.pin), 0o775)],
    ['a directory two levels up other-writable', (sb) => fs.chmodSync(path.dirname(path.dirname(sb.pin)), 0o757)],
    ['two key lines', (sb) => fs.appendFileSync(sb.pin, keypair().pub + '\n')],
    ['empty', (sb) => fs.writeFileSync(sb.pin, '')],
    ['a directory', (sb) => { fs.rmSync(sb.pin); fs.mkdirSync(sb.pin) }],
    ['a FIFO', (sb) => { fs.rmSync(sb.pin); spawnSync('mkfifo', [sb.pin]) }],
  ]
  for (const [name, act] of bad) {
    test(`badpin: ${name} → inert in both readers; doctor names it`, () => {
      const sb = sandbox(OFF)
      act(sb)
      const t = Date.now()
      expect(both(sb)).toEqual(['on default', 'on default'])
      expect(Date.now() - t).toBeLessThan(5000)
      expect(doctorLines(sb)).toEqual([`hooks: ${JSON.parse(read('prdt-messages.json')).en['settings.hooks-conf.badpin']
        .replace('{layer}', 'machine').replace('{pin}', sb.pin)}`])
    })
  }
  test('badpin: owned by a user who is not root (the production uid 0 check)', () => {
    const sb = sandbox(OFF)
    expect(both(sb, 0)).toEqual(['on default', 'on default'])
    expect(doctorLines(sb, 0)[0]).toContain('is not admin-only')
  })
  test('a pin reached through a linked directory is checked at its real path', () => {
    const sb = sandbox(OFF)
    const alias = path.join(sb.base, 'alias')
    fs.symlinkSync(path.dirname(sb.pin), alias)
    const sb2 = { ...sb, pin: path.join(alias, 'hooks-conf.pub') }
    expect(both(sb2)).toEqual(['off machine', 'off machine'])
    fs.chmodSync(path.dirname(sb.pin), 0o777)
    expect(both(sb2)).toEqual(['on default', 'on default'])
  })
})

describe('readers: a FIFO or a /dev/zero link at a hooks.conf path counts as absent, promptly', () => {
  const specials = (sb: Sb) => {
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

describe('T-1822: hook thresholds as hooks.conf keys (default = the old constant)', () => {
  const COUNT: Array<[string, string]> = [['hook.governor-warn-at', '40'], ['hook.batch-ask-min', '4'],
    ['hook.hot-lines-every', '3'], ['hook.dispatch-stale-hours', '4'], ['hook.dispatch-idle-mins', '30']]
  const shCount = (key: string, dflt: string, sb: Sb) => shRead([key, '-', '+', dflt, sb.proj], sb)
  test('precedence project > machine > default, python and bash readers agree; env is no layer', () => {
    for (const [key, dflt] of COUNT) {
      expect(pyRead(key, sandbox()), key).toBe(`${dflt} default`)
      expect(shCount(key, dflt, sandbox()), key).toBe(`${dflt} default`)
      const sb = sandbox(`${key} = 7\n`, `${key} = 9\n`)
      expect(pyRead(key, sb), key).toBe('9 project')
      expect(shCount(key, dflt, sb), key).toBe('9 project')
      expect(pyRead(key, sb, {}, null), key).toBe('7 machine')
      expect(pyRead(key, sandbox(`${key} = 7\n`), { [key]: '1', PRDT_WARN_AT: '1' }), key).toBe('7 machine')
    }
    expect(pyRead('hook.lang-min-share', sandbox())).toBe('0.2 default')
    expect(pyRead('hook.lang-min-share', sandbox('hook.lang-min-share = .5\n', 'hook.lang-min-share = 0.35\n'))).toBe('0.35 project')
  })
  test('a malformed value (non-number, negative, empty, out of range) falls back to the default', () => {
    for (const [key, dflt] of COUNT) {
      for (const v of ['abc', '-3', '', '0', '1.5', '10000', '4x']) {
        const sb = sandbox(`${key} = ${v}\n`)
        expect(pyRead(key, sb), `${key}=${v}`).toBe(`${dflt} default`)
        expect(shCount(key, dflt, sb), `${key}=${v}`).toBe(`${dflt} default`)
      }
    }
    for (const v of ['abc', '-0.1', '', '1.5', '2', '0.2.1', '.']) {
      expect(pyRead('hook.lang-min-share', sandbox(`hook.lang-min-share = ${v}\n`)), v).toBe('0.2 default')
    }
  })

  /** One hook from the sandbox copies (pin constants repointed), `ev` on stdin. */
  function hookRun(sb: Sb, name: string, ev: Record<string, unknown> | null, env: NodeJS.ProcessEnv = {}) {
    const dir = hookCopies(sb)
    fs.writeFileSync(path.join(dir, 'prdt-audience-inject.sh'), '#!/usr/bin/env bash\nexit 0\n')
    const r = spawnSync('bash', [path.join(dir, name)], {
      input: ev ? JSON.stringify(ev) : '', encoding: 'utf8', timeout: subprocessTimeout('hook'),
      env: envFor(sb, { LC_ALL: '', LC_MESSAGES: '', LANG: 'C', ...env }),
    })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout
  }
  const ctx = (out: string) => (out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext as string : '')

  test('hook.governor-warn-at: a developer worker at 5 turns is warned only when the key says 5', () => {
    const turns = (sb: Sb) => {
      const run = path.join(sb.home, 'run', 'call-governor')
      fs.mkdirSync(run, { recursive: true })
      fs.writeFileSync(path.join(run, 'sess-t1822-ab.agent1822'), '.....')
      fs.writeFileSync(path.join(run, '.hw-sess-t1822-ab.agent1822'), '.....')
      return hookRun(sb, 'prdt-call-governor.sh', { hook_event_name: 'PreToolUse', session_id: 'sess-t1822-ab',
        agent_id: 'agent1822', agent_type: 'prdt-developer', cwd: sb.proj, tool_name: 'Read', tool_input: {} })
    }
    expect(turns(sandbox())).toBe('')
    expect(turns(sandbox('hook.governor-warn-at = 9\n', 'hook.governor-warn-at = 5\n'))).toContain('accumulated 5 API turns')
    expect(turns(sandbox('hook.governor-warn-at = -5\n'))).toBe('')
  })

  test('hook.governor-warn-at (T-1860 F3): a key at or past the deny line still warns an enforced worker before the stop', () => {
    const at = (sb: Sb, n: number) => {
      const run = path.join(sb.home, 'run', 'call-governor')
      fs.mkdirSync(run, { recursive: true })
      fs.writeFileSync(path.join(run, 'sess-t1860.agent1860'), '.'.repeat(n))
      fs.writeFileSync(path.join(run, '.hw-sess-t1860.agent1860'), '.'.repeat(n))
      return hookRun(sb, 'prdt-call-governor.sh', { hook_event_name: 'PreToolUse', session_id: 'sess-t1860',
        agent_id: 'agent1860', agent_type: 'prdt-developer', cwd: sb.proj, tool_name: 'Read', tool_input: {} })
    }
    expect(at(sandbox('hook.governor-warn-at = 80\n'), 59)).toContain('accumulated 59 API turns')
    expect(at(sandbox('hook.governor-warn-at = 60\n'), 59)).toContain('accumulated 59 API turns')
  })

  const MANY3 = '메모 앱 첫 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 메모 삭제 동작(휴지통 vs 즉시 삭제), 목록 정렬 기준(최신순 vs 수정순), 빈 화면 안내 문구 톤. 이것들 포함해서 물어볼 건 물어봐줘.'
  test('hook.batch-ask-min: a request listing 3 decisions gets the many-decisions line only when the key says 3', () => {
    const ask = (sb: Sb) => ctx(hookRun(sb, 'prdt-user-prompt.sh',
      { session_id: 'sess-t1822', cwd: sb.proj, hook_event_name: 'UserPromptSubmit', prompt: MANY3 }))
    expect(ask(sandbox())).not.toContain('[prdt many decisions]')
    expect(ask(sandbox(undefined, 'hook.batch-ask-min = 3\n'))).toContain('[prdt many decisions] this request lists 3 items')
  })

  function transcript(sb: Sb, text: string) {
    const t = path.join(sb.base, 'transcript.jsonl')
    fs.writeFileSync(t, [
      { type: 'user', isSidechain: false, message: { role: 'user', content: '진행해줘' } },
      { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text }] } },
      { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    fs.writeFileSync(path.join(sb.home, 'user-lang'), 'ko\n')
    return t
  }
  const post = (sb: Sb, t: string, id = 't1') => ctx(hookRun(sb, 'prdt-user-prompt.sh', { session_id: 's1', cwd: sb.proj,
    transcript_path: t, hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_use_id: id }))
  test('hook.lang-min-share: prose one third Korean drifts only when the key asks a higher share', () => {
    const MIXED = '확인 완료 Verify and commit the change.'
    let sb = sandbox()
    expect(post(sb, transcript(sb, MIXED))).not.toContain('[prdt lang check]')
    sb = sandbox('hook.lang-min-share = 0.5\n')
    expect(post(sb, transcript(sb, MIXED))).toContain('[prdt lang check]')
  })
  test('hook.hot-lines-every: the reply hot line repeats every 3rd call by default, every call at 1', () => {
    const hits = (sb: Sb) => {
      const t = transcript(sb, '진행할게요.')
      return [1, 2, 3, 4, 5, 6].map((i) => post(sb, t, `t${i}`).includes('[prdt reply]') ? 1 : 0).join('')
    }
    expect(hits(sandbox())).toBe('100100')
    expect(hits(sandbox('hook.hot-lines-every = 1\n'))).toBe('111111')
    expect(hits(sandbox('hook.hot-lines-every = x\n'))).toBe('100100')
  })
  test('hook.dispatch-stale-hours · hook.dispatch-idle-mins: the gate counts under them; the report states them', () => {
    const report = (sb: Sb) => {
      const dm = path.join(sb.home, 'run', 'dispatches')
      fs.mkdirSync(dm, { recursive: true })
      const t = path.join(sb.base, 'agent-a1822.jsonl')
      fs.writeFileSync(t, '{"type":"assistant","message":{"model":"claude"}}\n')
      const tm = new Date(Date.now() - 20 * 60 * 1000)
      fs.utimesSync(t, tm, tm)   // the worker last wrote 20 min ago
      fs.writeFileSync(path.join(dm, 'a1822.json'), JSON.stringify({ agent_id: 'a1822', transcript: t, persona: 'developer',
        project_root: fs.realpathSync(sb.proj), since: new Date(Date.now() - 2 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z') }))
      return hookRun(sb, 'prdt-dispatch-gate.sh', null,
        { PRDT_GATE_CAPS_REPORT: '1', PRDT_GATE_PERSONA: 'developer', PRDT_GATE_PROJECT_ROOT: sb.proj })
    }
    const base = report(sandbox())
    expect(base).toContain('since < 4 h')
    expect(base).toContain('within 30 min')
    const set = report(sandbox('hook.dispatch-idle-mins = 10\n', 'hook.dispatch-stale-hours = 1\n'))
    expect(set).toContain('since < 1 h')
    expect(set).toContain('within 10 min')
    const n = (out: string) => (out.match(/in-flight dispatches: (\d+)/) || [])[1]
    expect([n(base), n(set)]).toEqual(['1', '0'])
  })
  test('`prdt settings list` shows the 6 keys with value and layer', () => {
    const sb = sandbox('hook.governor-warn-at = 30\n', 'hook.lang-min-share = 0.5\n')
    const rows = JSON.parse(prdt(sb, 'settings', '--json').out)
    const row = (k: string) => rows.find((e: any) => e.key === k)
    expect([row('hook.governor-warn-at').value, row('hook.governor-warn-at').layer]).toEqual(['30', 'machine'])
    expect([row('hook.lang-min-share').value, row('hook.lang-min-share').layer]).toEqual(['0.5', 'project'])
    for (const [k, v] of [['hook.batch-ask-min', '4'], ['hook.hot-lines-every', '3'], ['hook.dispatch-stale-hours', '4'], ['hook.dispatch-idle-mins', '30']]) {
      expect([row(k).value, row(k).layer], k).toEqual([v, 'default'])
    }
    const list = prdt(sb, 'settings').out
    expect(list).toMatch(/hook\.governor-warn-at\s+30\s+machine/)
    expect(list).toMatch(/hook\.dispatch-idle-mins\s+30\s+default/)
    expect(prdt(sb, 'settings', 'set', 'hook.hot-lines-every', '0').status).not.toBe(0)
    expect(prdt(sb, 'settings', 'set', 'hook.lang-min-share', '1.5').status).not.toBe(0)
  })
})
