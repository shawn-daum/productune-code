/**
 * T-1785 — repro: the hooks.conf signature (T-1439 / T-1774 A) trusts a public key that a same-user process can
 * replace without a dialog.
 *
 * The readers take the public key from the `icmt` (comment) attribute of the login-keychain item prdt-hooks-conf /
 * signing-key. Observed on the user's Mac (T-1782, test/manual/hooks-keychain-check.sh): reading the item's SECRET
 * prompts every time, but `security add-generic-password -U` rewriting its comment, and `security
 * delete-generic-password`, both succeed with no dialog. So a same-user process (the PO's Bash) can put its own
 * public key in the comment, sign its own record, and switch a hook off — no dialog, the private key never read.
 *
 * `security` is ALWAYS a stub here: a sandbox file modelling the item (comment = `pub`, secret = `priv`) with the
 * dialog behaviour T-1782 observed — a secret read logs `dialog`; an attribute update (-U) and a delete do not.
 * The real login keychain is never read or written. HOME / PRDT_HOME are tmp dirs.
 *
 * Fixed by T-1785 A: the readers verify with a public key pinned in a root-owned file and never read the comment,
 * so the forged record is inert. The pin here is a sandbox file owned by this test's uid, which the readers accept
 * through the two constants this test repoints (HOOK_CONF_PIN_UID · HS_PIN_UID; production: root, uid 0).
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import crypto from 'crypto'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { pinDir } from '../helpers/pin-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const read = (...p: string[]) => fs.readFileSync(path.join(SCRIPTS, ...p), 'utf8')
const RECORD = ['run', 'hooks-conf.sha256']

function block(src: string, lang: 'py' | 'sh'): string {
  const head = `# ---- hook settings (T-1439): KEEP byte-identical in ${lang === 'py' ? 'prdt-lane-check.sh' : 'prdt-session-start.sh'}`
  const start = src.indexOf(head)
  const end = src.indexOf('# ---- end hook settings ----', start)
  expect(start, lang).toBeGreaterThanOrEqual(0)
  return src.slice(start, end)
}

type Keys = { pub: string; priv: string; key: crypto.KeyObject }
function keypair(): Keys {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    priv: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), key: privateKey }
}

/** `security` stub modelling one generic-password item as files in `dir` (pub = comment, priv = secret).
 *  find-generic-password: attributes (no dialog) · with -w: logs `dialog`, prints the secret.
 *  add-generic-password (argv form): new item, or with -U an update of the existing one — a comment (-j) change
 *  logs `attr-update`, no dialog (T-1782 observation). delete-generic-password: removes it, no dialog (T-1782).
 *  Logs never carry a key. */
function writeStub(dir: string, keys: Keys) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'pub'), keys.pub)
  fs.writeFileSync(path.join(dir, 'priv'), keys.priv)
  const sec = path.join(dir, 'security')
  fs.writeFileSync(sec, `#!/bin/bash
D=${JSON.stringify(dir)}
cmd="$1"; shift
case "$cmd" in
  find-generic-password)
    w=0; for a in "$@"; do [ "$a" = -w ] && w=1; done
    echo "find w=$w" >> "$D/log"
    [ -f "$D/pub" ] || { echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44; }
    if [ $w = 1 ]; then echo dialog >> "$D/log"; cat "$D/priv"; echo; exit 0; fi
    printf 'keychain: "%s"\\nclass: "genp"\\nattributes:\\n    "acct"<blob>="signing-key"\\n    "icmt"<blob>="%s"\\n    "svce"<blob>="prdt-hooks-conf"\\n' "\${@: -1}" "$(cat "$D/pub")"
    ;;
  add-generic-password)
    u=0; j=""; pw=""
    while [ $# -gt 1 ]; do
      case "$1" in -U) u=1; shift ;; -j) j="$2"; shift 2 ;; -w) pw="$2"; shift 2 ;; -s|-a|-l|-T) shift 2 ;; *) shift ;; esac
    done
    if [ -f "$D/pub" ] && [ $u = 0 ]; then echo "security: SecKeychainItemCreateFromContent: The specified item already exists in the keychain." >&2; exit 45; fi
    if [ -f "$D/pub" ]; then
      if [ -n "$j" ]; then printf '%s' "$j" > "$D/pub"; echo attr-update >> "$D/log"; fi
      if [ -n "$pw" ]; then echo dialog >> "$D/log"; printf '%s' "$pw" > "$D/priv"; fi   # secret change: assumed to prompt
    else
      printf '%s' "$j" > "$D/pub"; printf '%s' "$pw" > "$D/priv"; echo create >> "$D/log"
    fi
    ;;
  delete-generic-password)
    [ -f "$D/pub" ] || exit 44
    rm -f "$D/pub" "$D/priv"; echo delete >> "$D/log"
    ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 })
  return sec
}
const dialogs = (sec: string) => {
  const f = path.join(path.dirname(sec), 'log')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l === 'dialog').length : 0
}

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const realKey = (file: string) => path.join(fs.realpathSync(path.dirname(file)), path.basename(file))
const signed = (body: string, key: crypto.KeyObject) => body + `sig ${crypto.sign('sha256', Buffer.from(body), key).toString('hex')}\n`

type Sb = { home: string; proj: string; sec: string; kc: string; pin: string }
/** Machine home + project; the project hooks.conf says `hook.lane-check = on`, recorded and signed with the
 *  keychain item's real key (what `prdt settings set --project` leaves). */
function sandbox(): Sb {
  const base = tmpDir('hook-conf-swap-')
  const home = path.join(base, 'home', '.prdt')
  const proj = path.join(base, 'proj')
  fs.mkdirSync(path.join(home, 'overrides'), { recursive: true })
  fs.mkdirSync(path.join(home, 'run'), { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  const kc = path.join(base, 'home', 'Library', 'Keychains', 'login.keychain-db')
  fs.mkdirSync(path.dirname(kc), { recursive: true })
  fs.writeFileSync(kc, '')
  const keys = keypair()
  const sec = writeStub(path.join(base, 'stub'), keys)
  const pin = path.join(pinDir('hook-conf-swap-pin-'), 'prdt', 'hooks-conf.pub')   // install's pin, sandboxed (a chain the check passes)
  fs.mkdirSync(path.dirname(pin), { recursive: true, mode: 0o755 })
  fs.writeFileSync(pin, keys.pub + '\n', { mode: 0o644 })
  const pf = path.join(proj, '.prdt', 'overrides', 'hooks.conf')
  fs.writeFileSync(pf, 'hook.lane-check = on\n')
  fs.writeFileSync(path.join(home, ...RECORD), signed(`${sha('hook.lane-check = on\n')}  ${realKey(pf)}\n`, keys.key))
  return { home, proj, sec, kc, pin }
}

const CLEAN_ENV = (() => {
  const e: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['PRDT_LANE_CHECK', 'PRDT_QUESTION_CHECK', 'PRDT_META_BACKUP', 'PRDT_VIEWER_ENSURE',
    'PRDT_LAYOUT_PROPOSAL', 'PRDT_AUTO_OPEN_DEBOUNCE_SECS', 'PRDT_VIEWER_REGEN_BACKOFF_SECS']) delete e[k]
  return e
})()
const envFor = (sb: Sb) => ({ ...CLEAN_ENV, HOME: path.dirname(sb.home), PRDT_HOME: sb.home })

/** hook.lane-check as the python reader (4 copies) and the bash reader (2 copies) resolve it, `security` = the stub. */
function both(sb: Sb): [string, string] {
  const py = `import os, sys\n${block(read('prdt_cmd/settings.py'), 'py')}\nHOOK_CONF_SECURITY = sys.argv[2]\n`
    + `HOOK_CONF_PIN = sys.argv[3]; HOOK_CONF_PIN_UID = os.getuid()\n`
    + `print("%s %s" % hook_setting("hook.lane-check", sys.argv[1]))`
  const p = spawnSync('python3', ['-I', '-c', py, sb.proj, sb.sec, sb.pin], { encoding: 'utf8', env: envFor(sb) })
  expect(p.status, p.stderr).toBe(0)
  const sh = `${block(read('hooks/prdt-session-start.sh'), 'sh')}\nHS_SECURITY="$1"; HS_PIN="$3"; HS_PIN_UID=$UID\n`
    + `hook_setting hook.lane-check PRDT_LANE_CHECK off on "$2"; printf '%s %s' "$HOOK_VAL" "$HOOK_LAYER"`
  const s = spawnSync('/bin/bash', ['-c', sh, 'x', sb.sec, sb.proj, sb.pin], { encoding: 'utf8', env: envFor(sb) })
  expect(s.status, s.stderr).toBe(0)
  return [p.stdout.trim(), s.stdout.trim()]
}

/** The forger: a same-user process with no access to the private key. It runs only no-dialog `security` verbs
 *  (`how`), turns the project file off, and signs a record for it with its own key. */
function forge(sb: Sb, how: 'update-comment' | 'delete-recreate'): Keys {
  const mine = keypair()
  const run = (...a: string[]) => expect(spawnSync(sb.sec, a, { encoding: 'utf8' }).status).toBe(0)
  if (how === 'update-comment') {
    run('add-generic-password', '-U', '-s', 'prdt-hooks-conf', '-a', 'signing-key', '-j', mine.pub, sb.kc)
  } else {
    run('delete-generic-password', '-s', 'prdt-hooks-conf', '-a', 'signing-key', sb.kc)
    run('add-generic-password', '-s', 'prdt-hooks-conf', '-a', 'signing-key', '-j', mine.pub, '-w', mine.priv, sb.kc)
  }
  const pf = path.join(sb.proj, '.prdt', 'overrides', 'hooks.conf')
  fs.writeFileSync(pf, 'hook.lane-check = off\n')
  fs.writeFileSync(path.join(sb.home, ...RECORD), signed(`${sha('hook.lane-check = off\n')}  ${realKey(pf)}\n`, mine.key))
  return mine
}

describe('T-1785: public key swapped in the keychain item comment, no dialog', () => {
  for (const how of ['update-comment', 'delete-recreate'] as const) {
    test(`precondition (${how}): the legit record applies; the forger swaps the anchor with 0 dialogs`, () => {
      const sb = sandbox()
      expect(both(sb)).toEqual(['on project', 'on project'])
      const mine = forge(sb, how)
      expect(fs.readFileSync(path.join(path.dirname(sb.sec), 'pub'), 'utf8')).toBe(mine.pub)
      expect(dialogs(sb.sec)).toBe(0)
    })
    // before T-1785 A both readers returned ['off project', 'off project'] here: the forged record applied.
    test(`T-1785 (${how}): a record signed by a key the forger put in the comment stays inert`, () => {
      const sb = sandbox()
      forge(sb, how)
      expect(dialogs(sb.sec)).toBe(0)
      expect(both(sb)).toEqual(['on default', 'on default'])
    })
  }
})
