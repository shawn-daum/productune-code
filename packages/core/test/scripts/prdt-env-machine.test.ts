/**
 * prdt-env-machine.test.ts — T-1109. The machine-scope env store
 * (`~/.prdt/env/.env`) and `prdt env set|unset|ls|run`. Every run is the REAL
 * CLI as a subprocess under a temp HOME/PRDT_HOME with FAKE keys; the bar is
 * the ticket's own: no value, no value fragment and no value length reaches
 * stdout, stderr, or the viewer HTML — and an agent-style call (no tty) never
 * writes the store.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync, execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-secret-guard.sh')

// FAKE values only — a 4-char window of any must never appear in any output.
const V_TEAM = 'FAKEteamValue7391'
const V_SECRET = 'FAKEsecretZq84xk'
const V_CODE = 'FAKEproductCodeVal55'
const ALL_VALUES = [V_TEAM, V_SECRET, V_CODE]

let sandbox: string
let home: string
let prdtHome: string
let proj: string

const storePath = () => path.join(prdtHome, 'env', '.env')

beforeEach(() => {
  sandbox = fs.realpathSync(tmpDir('prdt-t1109-'))
  home = path.join(sandbox, 'home')
  prdtHome = path.join(home, '.prdt')
  proj = path.join(sandbox, 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.14', current_task: null }))
})
beforeEach(() => { autoDev = true })
afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

const env = () => ({ ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', LANG: 'C.UTF-8' } as NodeJS.ProcessEnv)

function run(args: string[], opts: { cwd?: string; input?: string } = {}) {
  if (args[0] === 'env' && args[1] === 'run') syncDev()
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: opts.cwd ?? (args[0] === 'env' && args[1] === 'run' ? proj : sandbox), env: env(), encoding: 'utf8', input: opts.input ?? '',
    timeout: subprocessTimeout('cli'),
  })
  return { out: (r.stdout || '') + (r.stderr || ''), stdout: r.stdout || '', code: r.status ?? -1 }
}

/** Drive the CLI under a real pty (the user's terminal). `mode`: `wait` types `typed` once the hidden
 * prompt is fully shown; `eager` types it the instant the first prompt byte arrives (ECHO must
 * already be off); `none` types nothing. `answer` (T-1121 B) is typed at the 「비밀값인가요? (Y/n)」
 * prompt; "" = Enter, "-" = Ctrl-D (input ends). */
const PTY_DRIVER = `
import os, pty, sys, select, time, json
args, typed, cwd, mode, answer = json.loads(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
os.chdir(cwd)
pid, fd = pty.fork()
if pid == 0:
    os.execvp("python3", ["python3", ${JSON.stringify(PRDT_CLI)}] + args)
buf = b""
sent = mode == "none"
answered = mode == "none"
deadline = time.time() + 20
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try:
            d = os.read(fd, 4096)
        except OSError:
            break
        if not d:
            break
        buf += d
        if not sent and mode == "eager" and args[-1].encode() in buf:
            os.write(fd, (typed + "\\n").encode())
            sent = True
        if not sent and mode == "wait" and "화면에 보이지".encode() in buf:
            time.sleep(0.2)
            os.write(fd, (typed + "\\n").encode())
            sent = True
        if sent and not answered and "비밀값인가요".encode() in buf:
            time.sleep(0.2)
            os.write(fd, b"\\x04" if answer == "-" else (answer + "\\n").encode())
            answered = True
_, status = os.waitpid(pid, 0)
sys.stdout.write(buf.decode("utf-8", "replace"))
sys.exit(os.waitstatus_to_exitcode(status))
`
const ptyArgs = (args: string[], typed: string, mode: string, answer = '') => ['-c', PTY_DRIVER, JSON.stringify(args), typed, sandbox, mode, answer]
function typeSet(key: string, typed: string, mode = 'wait', answer = '') {
  const r = spawnSync('python3', ptyArgs(['env', 'set', key], typed, mode, answer), { env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') * 2 })
  return { out: (r.stdout || '') + (r.stderr || ''), code: r.status ?? -1 }
}
function ttyUnset(key: string) {
  const r = spawnSync('python3', ptyArgs(['env', 'unset', key], '', 'none'), { env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') * 2 })
  return { out: (r.stdout || '') + (r.stderr || ''), code: r.status ?? -1 }
}
function typeSetAsync(key: string, typed: string): Promise<number> {
  return new Promise((resolve) => {
    const c = spawn('python3', ptyArgs(['env', 'set', key], typed, 'wait'), { env: env(), stdio: 'ignore' })
    c.on('exit', (code) => resolve(code ?? -1))
  })
}

function noLeak(out: string, win = 4, lengths = true) {
  for (const v of ALL_VALUES) for (let i = 0; i + win <= v.length; i++) expect(out).not.toContain(v.slice(i, i + win))
  if (lengths) for (const v of ALL_VALUES) expect(out).not.toContain(String(v.length))
}

// T-1349: `env run` injects only what the code folder's .env.dev names — seedStore also writes a
// .env.dev that references every stored key with a value (a test about .env.dev rewrites it via seedDev).
let autoDev = true // a test about .env.dev itself turns this off (seedDev / rmDev)
function syncDev() {
  if (!autoDev || !fs.existsSync(storePath())) return
  const keys = [...fs.readFileSync(storePath(), 'utf8').matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/gm)].map((m) => m[1])
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
  fs.mkdirSync(path.join(proj, 'code'), { recursive: true })
  fs.writeFileSync(path.join(proj, 'code', '.env.dev'), [...new Set(keys)].map((k) => `${k}=@machine`).join('\n') + '\n')
}
const rmDev = () => { autoDev = false; fs.rmSync(path.join(proj, 'code', '.env.dev'), { force: true }) }
function seedStore(lines: string) {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true })
  fs.writeFileSync(storePath(), lines, { mode: 0o600 })
  syncDev()
}
function seedProduct(lines: string) {
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
  fs.mkdirSync(path.join(proj, 'code'), { recursive: true })
  fs.writeFileSync(path.join(proj, 'code', '.env.local'), lines)
}

function seedDev(lines: string, where = proj) {
  autoDev = false
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
  const dir = where === proj ? path.join(proj, 'code') : where
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.env.dev'), lines)
}

describe('env set — hidden prompt, terminal only', () => {
  test('saved: value typed at the hidden prompt is stored 0600, never echoed', () => {
    const r = typeSet('APPLE_TEAM_ID', V_TEAM)
    expect(r.code).toBe(0)
    expect(r.out).toContain('APPLE_TEAM_ID 의 값을 입력하세요 (화면에 보이지 않아요)')
    expect(r.out).toContain('APPLE_TEAM_ID 를 기기 범위에 저장했어요')
    expect(r.out).toContain('이 기기의 모든 프로젝트가 쓸 수 있어요.')
    noLeak(r.out)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    expect(fs.statSync(storePath()).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(storePath())).mode & 0o777).toBe(0o700)
  })

  test('same key typed again replaces it; other keys stay', () => {
    seedStore(`OTHER_KEY='keepme'\nAPPLE_TEAM_ID='old'\n`)
    expect(typeSet('APPLE_TEAM_ID', V_TEAM).code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`OTHER_KEY='keepme'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
  })

  test('agent-initiated (stdin is a pipe, no tty): refused, nothing written, value not echoed', () => {
    const r = run(['env', 'set', 'APPLE_TEAM_ID'], { input: V_TEAM + '\n' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('저장 실패: 값을 숨겨서 받을 수 있는 터미널이 아니에요. 저장한 키가 없어요.')
    expect(r.out).toContain('다음: 터미널에서 직접 실행하세요.')
    noLeak(r.out)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('a value in argv is never accepted: extra argument → refused, nothing written, not echoed', () => {
    const r = run(['env', 'set', 'APPLE_TEAM_ID', V_TEAM])
    expect(r.code).toBe(2)
    noLeak(r.out)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('a value passed where the key belongs is refused without echoing it', () => {
    const r = run(['env', 'set', V_TEAM])
    expect(r.code).toBe(1)
    expect(r.out).toContain('저장 실패: 키 이름이 맞지 않아요. 영문 대문자 · 숫자 · _ 만 쓸 수 있어요.')
    expect(r.out).toContain('다음: 키 이름을 고쳐 다시 실행하세요.')
    noLeak(r.out)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('lowercase / dashed key name refused', () => {
    const r = run(['env', 'set', 'apple-team-id'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('키 이름이 맞지 않아요')
    expect(r.out).not.toContain('apple-team-id')
  })

  test('empty value refused, nothing stored', () => {
    const r = typeSet('APPLE_TEAM_ID', '')
    expect(r.code).toBe(1)
    expect(r.out).toContain('저장 실패: 값이 비어 있어요. 저장한 키가 없어요.')
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('a value holding both quote kinds is refused without echo', () => {
    const r = typeSet('APPLE_TEAM_ID', `ab'cd"${V_TEAM}`)
    expect(r.code).toBe(1)
    expect(r.out).toContain('저장할 수 없는 문자')
    noLeak(r.out)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('a symlinked store directory is refused, nothing written through it', () => {
    const victim = path.join(sandbox, 'victim')
    fs.mkdirSync(victim)
    fs.mkdirSync(prdtHome, { recursive: true })
    fs.symlinkSync(victim, path.join(prdtHome, 'env'))
    const r = typeSet('APPLE_TEAM_ID', V_TEAM)
    expect(r.code).not.toBe(0)
    expect(fs.readdirSync(victim)).toEqual([])
  })
})

describe('env unset · ls', () => {
  test('unset removes one key; removing the last removes the file', () => {
    seedStore(`SENTRY_DSN='${V_SECRET}'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    const r = ttyUnset('SENTRY_DSN')
    expect(r.code).toBe(0)
    expect(r.out).toContain('SENTRY_DSN 을 기기 범위에서 지웠어요')
    noLeak(r.out)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    expect(ttyUnset('APPLE_TEAM_ID').code).toBe(0)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('unset of a missing key fails without echoing the typed token', () => {
    const r = ttyUnset('NO_SUCH_KEY')
    expect(r.code).toBe(1)
    expect(r.out).toContain('지우기 실패: 그 키가 기기 범위에 없어요. 지운 키가 없어요.')
    expect(r.out).toContain('다음: prdt env ls 로 키 이름을 확인하세요.')
    expect(r.out).not.toContain('NO_SUCH_KEY')
  })

  test('a key-shaped value typed where the key goes is never echoed (tty and no-tty)', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    const shaped = 'FAKE_KEYSHAPED_TOKEN_Q7Z'
    for (const r of [ttyUnset(shaped), run(['env', 'unset', shaped]), run(['env', 'set', shaped])]) {
      expect(r.code).not.toBe(0)
      expect(r.out).not.toContain(shaped)
    }
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
  })

  test('agent-initiated unset (no tty): refused, the stored key stays', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    const r = run(['env', 'unset', 'APPLE_TEAM_ID'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('지우기 실패: 터미널에서만 지울 수 있어요. 지운 키가 없어요.')
    expect(r.out).toContain('다음: 터미널에서 직접 실행하세요.')
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
  })

  test('ls none', () => {
    const r = run(['env', 'ls'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('기기 범위에 저장된 키가 없어요.')
    expect(r.out).toContain('다음: prdt env set <KEY> 로 저장하세요.')
  })

  test('ls listed: name · set/empty · scope only — no value, no length', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\nGOOGLE_OIDC_CLIENT_SECRET='${V_SECRET}'\nPUSH_CERT_PASSWORD=\n`)
    const r = run(['env', 'ls'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('기기 범위 키 3개 · 설정됨 2 · 비어 있음 1')
    expect(r.out).toMatch(/APPLE_TEAM_ID\s+설정됨\s+기기 범위/)
    expect(r.out).toMatch(/PUSH_CERT_PASSWORD\s+비어 있음\s+기기 범위/)
    expect(r.out).toContain('PUSH_CERT_PASSWORD 는 값이 비어 있어요. 다음: prdt env set PUSH_CERT_PASSWORD 로 값을 저장하세요.')
    noLeak(r.out)
    expect(r.out).not.toMatch(/len=|길이/)
  })

  test('T-1349 ls with .env.dev: machine · .env.dev · injected-value columns; no other env file is read', () => {
    seedStore(`GOOGLE_OIDC_CLIENT_SECRET='${V_SECRET}'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    seedDev('GOOGLE_OIDC_CLIENT_SECRET=@machine\nSLACK_TOKEN="@machine"\nPLAIN_LITERAL=abc123\n')
    seedProduct(`APPLE_TEAM_ID=${V_CODE}\n`) // .env.local — must not matter
    const r = run(['env', 'ls'], { cwd: proj })
    expect(r.code).toBe(0)
    expect(r.out).toContain('기기 범위 키 2개 · proj .env.dev 가 받는 키 2개 · 기기에 없음 1개')
    expect(r.out).toMatch(/GOOGLE_OIDC_CLIENT_SECRET\s+설정됨\s+@machine\s+기기 범위 값/)
    expect(r.out).toMatch(/SLACK_TOKEN\s+—\s+@machine\s+없음 · env run 멈춤/)
    expect(r.out).toMatch(/APPLE_TEAM_ID\s+설정됨\s+—\s+넣지 않음/)
    expect(r.out).toContain('SLACK_TOKEN 이 기기 범위에 없어요. 다음: prdt env set SLACK_TOKEN 로 저장하세요.')
    expect(r.out).toContain('.env.dev 에 값이 적힌 줄: PLAIN_LITERAL. prdt 는 넣지 않아요.')
    expect(r.out).not.toContain('abc123')
    noLeak(r.out)
  })
})

describe('T-1110: set/unset keep every untouched line byte-for-byte', () => {
  // FAKE values a quote style cannot re-serialize: a PEM-like multi-line value and a tab value
  const PEM = '"-----BEGIN FAKE KEY-----\nFAKEpemLineOne\nFAKEpemLineTwo\n-----END FAKE KEY-----"'
  const head = Buffer.concat([
    Buffer.from(`# machine keys — kept as written\nexport EXPORTED_KEY=FAKEexportVal\nPEM_KEY=${PEM}\nTAB_KEY='FAKE\ttabVal'\n`, 'utf8'),
    Buffer.from([0x23, 0x20, 0xe9, 0x0a]), // a comment holding a byte that is not UTF-8
  ])
  const PROBE_PEM = ['python3', '-c', 'import os; print("PEM=" + str(os.environ.get("PEM_KEY") == "-----BEGIN FAKE KEY-----\\nFAKEpemLineOne\\nFAKEpemLineTwo\\n-----END FAKE KEY-----") + " TAB=" + str(os.environ.get("TAB_KEY") == "FAKE\\ttabVal"))']

  test('set of a new key, set of an existing key and unset touch only that key', () => {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    fs.writeFileSync(storePath(), Buffer.concat([head, Buffer.from(`APPLE_TEAM_ID='old'\nSENTRY_DSN='${V_SECRET}'\n`)]), { mode: 0o600 })
    expect(typeSet('NEW_KEY', V_CODE).code).toBe(0)
    expect(typeSet('APPLE_TEAM_ID', V_TEAM).code).toBe(0)
    expect(ttyUnset('SENTRY_DSN').code).toBe(0)
    expect(fs.readFileSync(storePath())).toEqual(Buffer.concat([head, Buffer.from(`APPLE_TEAM_ID='${V_TEAM}'\nNEW_KEY='${V_CODE}'\n`)]))
    const r = run(['env', 'run', '--', ...PROBE_PEM])
    expect(r.out).toContain('PEM=True TAB=True')
    expect(r.out).not.toContain('None')
  })

  test('set replacing a multi-line value keeps its export prefix and no stray continuation lines', () => {
    seedStore(`A_KEY=FAKEa\nexport PEM_KEY=${PEM}\nZ_KEY=FAKEz\n`)
    expect(typeSet('PEM_KEY', V_TEAM).code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY=FAKEa\nexport PEM_KEY='${V_TEAM}'\nZ_KEY=FAKEz\n`)
  })

  test('unset of a multi-line key removes all its lines; a file with no final newline gains one only for an appended key', () => {
    seedStore(`PEM_KEY=${PEM}\nKEEP_KEY=FAKEkeep`)
    expect(ttyUnset('PEM_KEY').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe('KEEP_KEY=FAKEkeep')
    expect(typeSet('NEW_KEY', V_CODE).code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`KEEP_KEY=FAKEkeep\nNEW_KEY='${V_CODE}'\n`)
  })
})

describe('T-1110: hidden prompt, permissions, lock, write failure', () => {
  test('ECHO is off before the prompt: a value typed the instant the prompt starts is never echoed', () => {
    const r = typeSet('APPLE_TEAM_ID', V_TEAM, 'eager')
    expect(r.code).toBe(0)
    noLeak(r.out)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
  })

  test('a pre-existing 0755 store directory is tightened to 0700 by set and by unset', () => {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true, mode: 0o755 })
    fs.chmodSync(path.dirname(storePath()), 0o755)
    expect(typeSet('APPLE_TEAM_ID', V_TEAM).code).toBe(0)
    expect(fs.statSync(path.dirname(storePath())).mode & 0o777).toBe(0o700)
    fs.chmodSync(path.dirname(storePath()), 0o755)
    expect(ttyUnset('APPLE_TEAM_ID').code).toBe(0)
    expect(fs.statSync(path.dirname(storePath())).mode & 0o777).toBe(0o700)
  })

  test('concurrent sets are serialized: every key lands', async () => {
    seedStore(`# keep\n`)
    const keys = ['K_ONE', 'K_TWO', 'K_THREE', 'K_FOUR', 'K_FIVE', 'K_SIX']
    const codes = await Promise.all(keys.map((k, i) => typeSetAsync(k, `FAKEconc${i}`)))
    expect(codes).toEqual(keys.map(() => 0))
    const text = fs.readFileSync(storePath(), 'utf8')
    expect(text.startsWith('# keep\n')).toBe(true)
    keys.forEach((k, i) => expect(text).toContain(`${k}='FAKEconc${i}'\n`))
  }, subprocessTimeout('cli') * 6)

  test('a store write failure prints one line, no traceback, store unchanged', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    fs.mkdirSync(storePath() + '.tmp') // the atomic temp name is taken by a directory → the write fails
    const r = typeSet('NEW_KEY', V_CODE)
    expect(r.code).toBe(3)
    expect(r.out).toMatch(/저장 실패: 기기 범위 env 저장소에 쓸 수 없어요 \([^)]+\)\. 저장한 키가 없어요\./)
    expect(r.out).not.toContain('Traceback')
    noLeak(r.out)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`APPLE_TEAM_ID='${V_TEAM}'\n`)
  })
})

describe('T-1119: secret guard keeps only the direct paths; ordinary commands pass', () => {
  function verdict(c: string) {
    const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: c } }), encoding: 'utf8', timeout: subprocessTimeout('hook') })
    return r.stdout
  }
  test.each([
    'git commit -m "fix: prdt env unset keeps untouched lines (T-1109)"',
    "git commit -m 'feat: prdt env set|unset|ls|run'",
    'grep -n "prdt env set" packages/core/scripts/prdt',
    'grep -rn "prdt env unset" docs/',
    "cat > /tmp/t.test.ts <<'EOF'\nrun(['env', 'unset', 'K'])\n// prdt env set K, prdt env run -- printenv\nEOF",
    'node -r dotenv/config server.js',
    'prdt env run -- node -r dotenv/config server.js',
    // the run child is no longer judged here: env run masks the stored values in its output
    'prdt env run -- printenv', 'prdt env run -- python3 -c "import os; print(os.environ)"', 'prdt env run -- node -e 1',
    'prdt env run -- sh ./scripts/dev.sh', 'echo $HOME env', 'prdt env ls',
  ])('not denied: %s', (c) => { expect(verdict(c)).not.toContain('"deny"') })
  test.each([
    'prdt env set X', '~/.prdt/bin/prdt env unset X', 'echo hi; prdt env set X',
  ])('a direct set/unset call is still denied with its own message: %s', (c) => {
    expect(verdict(c)).toContain('written only by the user own')
  })
})

describe('T-1119: env run masks every stored value in the child output', () => {
  const S = 'FAKEsecretZq84xk'
  const PEM = '-----BEGIN FAKE KEY-----\nFAKEpemLineOne\n-----END FAKE KEY-----'
  beforeEach(() => { seedStore(`APPLE_TEAM_ID='${V_TEAM}'\nSENTRY_DSN='${S}'\nPEM_KEY="${PEM}"\nBLANK=\n`) })
  const leaks = (out: string) => {
    for (const v of [V_TEAM, S, 'FAKEpemLineOne']) expect(out).not.toContain(v.slice(0, 6))
    for (const v of [V_TEAM, S]) expect(out).not.toContain(v.slice(-6))
  }

  test.each([
    ['printenv', ['printenv', 'APPLE_TEAM_ID']],
    ['python3 -c', ['python3', '-c', 'import os,sys; print(os.environ["APPLE_TEAM_ID"]); print(os.environ["SENTRY_DSN"], file=sys.stderr)']],
    ['node -e', ['node', '-e', 'console.log(process.env.APPLE_TEAM_ID); console.error("e=" + process.env.SENTRY_DSN)']],
    ['multi-line value', ['python3', '-c', 'import os; print(os.environ["PEM_KEY"])']],
  ])('%s: stdout and stderr show [가림], never the value', (_n, cmd) => {
    const r = run(['env', 'run', '--', ...(cmd as string[])])
    expect(r.code).toBe(0)
    expect(r.out).toContain('[가림]')
    leaks(r.out)
  })

  test('a script file written to disk prints the values: masked on both streams', () => {
    const f = path.join(sandbox, 'dump.sh')
    fs.writeFileSync(f, 'printf "out=%s\\n" "$APPLE_TEAM_ID"\nprintf "err=%s\\n" "$SENTRY_DSN" >&2\nenv | grep -E "APPLE|SENTRY"\n')
    const r = run(['env', 'run', '--', 'sh', f])
    expect(r.code).toBe(0)
    expect(r.out).toContain('out=[가림]')
    expect(r.out).toContain('err=[가림]')
    expect(r.out).toContain('APPLE_TEAM_ID=[가림]')
    leaks(r.out)
  })

  test('a value split across writes (one byte per write, and across a 64KB read) is masked whole', () => {
    const code = [
      'import os, sys, time',
      'v = os.environ["APPLE_TEAM_ID"]',
      'for c in v:',
      '    sys.stdout.write(c); sys.stdout.flush(); sys.stderr.write(c); sys.stderr.flush(); time.sleep(0.005)',
      'print(); sys.stdout.write("x" * 65530 + v + "\\n"); sys.stdout.flush()',
      'os.write(2, os.environ["SENTRY_DSN"][:5].encode()); time.sleep(0.2); os.write(2, (os.environ["SENTRY_DSN"][5:] + "\\n").encode())',
    ].join('\n')
    const r = run(['env', 'run', '--', 'python3', '-c', code])
    expect(r.code).toBe(0)
    expect(r.stdout.replace(/x+/g, '')).toContain('[가림]\n[가림]\n')
    leaks(r.out)
  })

  test('an inherited extra fd (shell 3>&1 / os.write(3)) is not a way around the mask', () => {
    // fd 3 is a pipe we own: whatever the child writes there must not be the raw value
    for (const cmd of [['sh', '-c', 'printf "%s\\n" "$SENTRY_DSN" >&3'], ['python3', '-c', 'import os; os.write(3, os.environ["SENTRY_DSN"].encode())']]) {
      const r = spawnSync('python3', [PRDT_CLI, 'env', 'run', '--', ...cmd], {
        cwd: proj, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli'), stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      })
      const fd3 = String((r.output as unknown[])[3] ?? '')
      expect(fd3).not.toContain(S.slice(0, 4))
      expect(fd3).not.toContain(S.slice(-4))
      expect(`${r.stdout}${r.stderr}`).not.toContain(S.slice(0, 4))
    }
  })

  test('overlapping values are masked as a union: no 4+ char run of either outside [가림]', () => {
    seedStore(`A='XyOverAB12'\nB='AB12cdTailW'\n`)
    const r = run(['env', 'run', '--', 'python3', '-c', 'print("XyOverAB12cdTailW")'])
    expect(r.code).toBe(0)
    const body = r.stdout.split('\n').filter(l => !l.includes('를 실행해요'))[0]
    expect(body).toBe('[가림]')
    for (const v of ['XyOverAB12', 'AB12cdTailW']) {
      for (let i = 0; i + 4 <= v.length; i++) expect(r.out).not.toContain(v.slice(i, i + 4))
    }
  })

  test('overlapping values split across writes are still masked as a union', () => {
    seedStore(`A='XyOverAB12'\nB='AB12cdTailW'\n`)
    const code = 'import os,sys,time\nfor part in ["XyOverA","B12cd","TailW\\n"]:\n    os.write(1, part.encode()); time.sleep(0.15)'
    const r = run(['env', 'run', '--', 'python3', '-c', code])
    expect(r.stdout.trim().split('\n').pop()).toBe('[가림]')
  })

  test('the intro line masks a value given in argv', () => {
    const r = run(['env', 'run', '--', 'echo', V_TEAM])
    expect(r.out).toContain('echo [가림] 를 실행해요.')
    expect(r.stdout.trim().endsWith('[가림]')).toBe(true)
    leaks(r.out)
  })

  test('output with no value passes unchanged, and a value prefix at the end is flushed at exit', () => {
    const r = run(['env', 'run', '--', 'python3', '-c', `import sys; sys.stdout.write("plain line\\n${V_TEAM.slice(0, 5)}")`])
    expect(r.code).toBe(0)
    expect(r.stdout.endsWith(`plain line\n${V_TEAM.slice(0, 5)}`)).toBe(true)
  })

  test('exit code and a death by signal are passed on', () => {
    expect(run(['env', 'run', '--', 'python3', '-c', 'import sys; sys.exit(7)']).code).toBe(7)
    const r = spawnSync('python3', [PRDT_CLI, 'env', 'run', '--', 'sh', '-c', 'kill -TERM $$'], { cwd: proj, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(r.signal).toBe('SIGTERM')
  })

  test('a SIGTERM sent to prdt reaches the child; its exit code comes back', async () => {
    const c = spawn('python3', [PRDT_CLI, 'env', 'run', '--', 'python3', '-c',
      'import signal, sys, time\nsignal.signal(signal.SIGTERM, lambda *a: (print("got TERM", flush=True), sys.exit(3)))\nprint("ready", flush=True)\ntime.sleep(30)'],
    { cwd: proj, env: env() })
    let out = ''
    let sent = false
    const code = await new Promise<number | null>((resolve) => {
      c.stdout.on('data', (d) => { out += d; if (!sent && /^ready$/m.test(out)) { sent = true; c.kill('SIGTERM') } })
      c.on('exit', (code) => resolve(code))
    })
    expect(out).toContain('got TERM')
    expect(code).toBe(3)
  }, subprocessTimeout('cli') * 2)

  test('a SIGTERM that lands while the child is starting is still sent to it, never kills prdt alone', async () => {
    const c = spawn('python3', [PRDT_CLI, 'env', 'run', '--', 'python3', '-c',
      'import signal, sys, time\nsignal.signal(signal.SIGTERM, lambda *a: sys.exit(4))\ntime.sleep(30)'],
    { cwd: proj, env: env() })
    let out = ''
    let sent = false
    const code = await new Promise<number | null>((resolve) => {
      c.stdout.on('data', (d) => { out += d; if (!sent && out.includes('실행해요')) { sent = true; c.kill('SIGTERM') } })
      c.on('exit', (code, sig) => resolve(code ?? (sig ? -1 : null)))
    })
    // either the child got it (exit 4) or it died of it before its own handler was set (143 / signal)
    expect([4, 143, -1]).toContain(code)
  }, subprocessTimeout('cli') * 2)

  test('no stored value: the child runs directly (exec), output untouched', () => {
    seedStore('BLANK=\n')
    const r = run(['env', 'run', '--', 'python3', '-c', 'print("[가림]" not in "x", "ok")'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('True ok')
  })
})

describe('T-1121 B: a key is saved as a secret (default) or a plain value', () => {
  const MARK = '# prdt:plain'
  const PRINT_ALL = (names: string[]) => ['python3', '-c', `import os; print(" | ".join(os.environ.get(k, "-") for k in ${JSON.stringify(names)}))`]

  test('env set asks 「비밀값인가요? (Y/n)」 after the value; n stores the key plain, never the value in output', () => {
    const r = typeSet('PORT', '3000', 'wait', 'n')
    expect(r.code).toBe(0)
    expect(r.out).toContain('PORT 의 값을 입력하세요 (화면에 보이지 않아요)')
    expect(r.out).toContain('비밀값인가요? (Y/n)')
    expect(r.out).toContain('PORT 를 기기 범위에 저장했어요')
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`${MARK}\nPORT='3000'\n`)
    expect(fs.statSync(storePath()).mode & 0o777).toBe(0o600)
  })

  test.each([['Enter', ''], ['y', 'y'], ['Y', 'Y'], ['yes', 'yes'], ['not n/no (typo)', 'nope?']])('answer %s = secret: no marker, value masked by env run', (_n, ans) => {
    expect(typeSet('API_TOKEN', V_SECRET, 'wait', ans).code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`API_TOKEN='${V_SECRET}'\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['API_TOKEN'])])
    expect(r.out).toContain('[가림]')
    noLeak(r.out)
  })

  test('answer n / N / no = plain', () => {
    for (const [k, a] of [['K_A', 'n'], ['K_B', 'N'], ['K_C', 'no']]) expect(typeSet(k, 'FAKEplainV', 'wait', a).code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`${MARK}\nK_A='FAKEplainV'\n${MARK}\nK_B='FAKEplainV'\n${MARK}\nK_C='FAKEplainV'\n`)
  })

  test('input ends at the answer prompt: nothing is stored', () => {
    const r = typeSet('PORT', '3000', 'wait', '-')
    expect(r.out).toContain('비밀값인가요? (Y/n)')
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('changing a key between secret and plain = set it again; only that key and its marker move', () => {
    seedStore(`A_KEY='keepA'\nPORT='3000'\nZ_KEY='keepZ'\n`)
    expect(typeSet('PORT', '3001', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY='keepA'\n${MARK}\nPORT='3001'\nZ_KEY='keepZ'\n`)
    expect(typeSet('PORT', '3002', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY='keepA'\n${MARK}\nPORT='3002'\nZ_KEY='keepZ'\n`)
    expect(typeSet('PORT', '3003', 'wait', '').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY='keepA'\nPORT='3003'\nZ_KEY='keepZ'\n`)
  })

  test('a CRLF store keeps CRLF on the marker line; a BOM on the first line stays first', () => {
    seedStore(`PORT='1'\r\nZ='z'\r\n`)
    expect(typeSet('PORT', '3000', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`${MARK}\r\nPORT='3000'\r\nZ='z'\r\n`)
    seedStore(`﻿PORT='1'\nZ='z'\n`)
    expect(typeSet('PORT', '3000', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`﻿${MARK}\nPORT='3000'\nZ='z'\n`)
    expect(typeSet('PORT', '3000', 'wait', 'y').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`﻿PORT='3000'\nZ='z'\n`)
  })

  test('unset removes the key together with its marker', () => {
    seedStore(`${MARK}\nPORT='3000'\nKEEP_KEY='keep'\n`)
    expect(ttyUnset('PORT').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`KEEP_KEY='keep'\n`)
    seedStore(`${MARK}\nPORT='3000'\n`)
    expect(ttyUnset('PORT').code).toBe(0)
    expect(fs.existsSync(storePath())).toBe(false)
  })

  test('env run: plain passes through, secret is masked, a key with no flag (saved before) is a secret', () => {
    seedStore(`${MARK}\nPORT='3000'\n${MARK}\nLOG_LEVEL='info'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    const r = run(['env', 'run', '--', 'sh', '-c', 'echo "http://localhost:$PORT level=$LOG_LEVEL apple=$APPLE_TEAM_ID"'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('http://localhost:3000 level=info apple=[가림]')
    noLeak(r.out)
  })

  test('env run with only plain keys runs the child directly and nothing is masked', () => {
    seedStore(`${MARK}\nPORT='3000'\n`)
    const r = run(['env', 'run', '--', 'sh', '-c', 'echo "p=$PORT"'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('p=3000')
    expect(r.stdout).not.toContain('[가림]')
  })

  test('overlapping secret and plain values: the secret never leaks, whole or in part', () => {
    // plain value is the prefix of the secret, and another plain value is its tail
    seedStore(`${MARK}\nPLAIN_HEAD='FAKEsecret'\n${MARK}\nPLAIN_TAIL='Zq84xk'\nSECRET_KEY='${V_SECRET}'\n`)
    const r = run(['env', 'run', '--', 'sh', '-c', 'echo "$PLAIN_HEAD $PLAIN_TAIL $SECRET_KEY"; echo "$PLAIN_HEAD$PLAIN_TAIL"; printf "%s" "$SECRET_KEY" >&2; echo; echo "[$PLAIN_HEAD]"'])
    expect(r.code).toBe(0)
    expect(r.out).not.toContain(V_SECRET)
    expect(r.out).not.toContain('retZq')
    expect(r.stdout).toContain('FAKEsecret Zq84xk [가림]\n')
    expect(r.stdout).toContain('[FAKEsecret]')
    // the plain pieces joined back into the secret are the secret: masked
    expect(r.stdout).toContain('[가림]\n')
  })

  test('a plain value equal to a secret value is masked (the secret wins)', () => {
    seedStore(`${MARK}\nPLAIN_K='FAKEsame123'\nSECRET_K='FAKEsame123'\n`)
    const r = run(['env', 'run', '--', 'sh', '-c', 'echo "$PLAIN_K"'])
    expect(r.stdout).toContain('[가림]')
    expect(r.out).not.toContain('FAKEsame123')
  })

  test('the marker counts only directly above the key; a duplicate key is judged by its last line', () => {
    seedStore(`${MARK}\n\nBLANK_BETWEEN='FAKEv1'\n${MARK}\n# note\nCOMMENT_BETWEEN='FAKEv2'\n${MARK}\nDUP_KEY='FAKEv3'\nDUP_KEY='FAKEv4'\nMARK_ONLY=1\n${MARK}\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['BLANK_BETWEEN', 'COMMENT_BETWEEN', 'DUP_KEY', 'MARK_ONLY'])])
    // no marker directly above any of them (the last marker has no key below it): all four are secrets
    expect(r.stdout.trim().split('\n').pop()).toBe('[가림] | [가림] | [가림] | [가림]')
  })

  test.each([
    ['last line, newline-terminated', `A_KEY='x'\n${MARK}\n`],
    ['last line, no final newline', `A_KEY='x'\n${MARK}`],
    ['the only line', `${MARK}\n`],
    ['last line with trailing spaces/CR (CRLF store)', `A_KEY='x'\r\n${MARK} \r\n`],
  ])('T-1110 r4: a dangling marker (%s) never attaches to the key set after it', (_n, seed) => {
    seedStore(seed)
    expect(typeSet('NEW_KEY', V_SECRET, 'wait', '').code).toBe(0) // Y = secret
    const text = fs.readFileSync(storePath(), 'utf8')
    expect(text).toContain(`NEW_KEY='${V_SECRET}'`)
    expect(text).not.toContain(MARK) // the marker written for no key is dropped
    const r = run(['env', 'run', '--', ...PRINT_ALL(['NEW_KEY'])])
    expect(r.out).toContain('[가림]')
    noLeak(r.out)
    expect(run(['env', 'ls']).out).not.toMatch(/NEW_KEY.*보통 값/)
  })

  test.each([1, 2, 5].flatMap((n) => [[n, true], [n, false]] as const))('T-1110 r6: %i consecutive dangling markers (final LF: %s) are all dropped; a secret stays secret', (n, lf) => {
    seedStore(`A_KEY='x'\n${(MARK + '\n').repeat(n)}`.replace(/\n$/, lf ? '\n' : ''))
    expect(typeSet('NEW_KEY', V_SECRET, 'wait', '').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY='x'\nNEW_KEY='${V_SECRET}'\n`)
    expect(run(['env', 'ls']).out).not.toMatch(/NEW_KEY.*보통 값/)
  })

  test('T-1110 r6: consecutive dangling markers, answered plain, leave exactly one marker', () => {
    seedStore(`A_KEY='x'\n${MARK}\n${MARK}\n${MARK}`)
    expect(typeSet('P_KEY', '3000', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`A_KEY='x'\n${MARK}\nP_KEY='3000'\n`)
  })

  test('T-1110 r6: a double BOM before the marker is not a marker in the CLI nor in the viewer (at most one BOM is stripped)', () => {
    seedStore(`\ufeff\ufeff${MARK}\nDB_KEY='FAKEdbl1'\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['DB_KEY'])])
    expect(r.stdout.trim().split('\n').pop()).toBe('[가림]')
    expect(run(['env', 'ls']).out).not.toContain('보통 값')
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    expect(fs.readFileSync(out, 'utf8')).not.toContain('class="tagw">보통 값')
    // one BOM is still a marker in both
    seedStore(`\ufeff${MARK}\nDB_KEY='3000'\n`)
    expect(run(['env', 'ls']).out).toContain('보통 값')
  })

  test('T-1110 r4: the suite MARK_ONLY seed — a key set Y after it is a secret; set n after it is plain with exactly one marker', () => {
    seedStore(`MARK_ONLY=1\n${MARK}\n`)
    expect(typeSet('AFTER_Y', V_SECRET, 'wait', 'y').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`MARK_ONLY=1\nAFTER_Y='${V_SECRET}'\n`)
    seedStore(`MARK_ONLY=1\n${MARK}\n`)
    expect(typeSet('AFTER_N', '3000', 'wait', 'n').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`MARK_ONLY=1\n${MARK}\nAFTER_N='3000'\n`)
  })

  test('T-1110 r4: a marker that sits above a key it was written for is untouched when another key is appended', () => {
    seedStore(`${MARK}\nPORT='3000'\n`)
    expect(typeSet('SECRET_K', V_SECRET, 'wait', '').code).toBe(0)
    expect(fs.readFileSync(storePath(), 'utf8')).toBe(`${MARK}\nPORT='3000'\nSECRET_K='${V_SECRET}'\n`)
  })

  // exact bytes: only a space, a tab and one CR around the marker; every other character, whitespace-like or
  // not, makes it a plain comment and the key below a secret (the viewer reads the same rule)
  test.each([
    ['NBSP', '\u00a0'], ['U+000B', '\u000b'], ['U+001C', '\u001c'], ['U+2028', '\u2028'], ['U+3000', '\u3000'], ['U+0085', '\u0085'],
  ])('T-1110 r4: the marker followed or preceded by %s is not a marker — secret in env run, ls and the viewer', (_n, ch) => {
    seedStore(`${MARK}${ch}\nTAIL_K='FAKEtail1'\n${ch}${MARK}\nHEAD_K='FAKEhead2'\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['TAIL_K', 'HEAD_K'])])
    expect(r.stdout.trim().split('\n').pop()).toBe('[가림] | [가림]')
    expect(run(['env', 'ls']).out).not.toContain('보통 값')
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    expect(fs.readFileSync(out, 'utf8')).not.toContain('class="tagw">보통 값')
  })

  test('T-1110 r4: space, tab and one CR around the marker still count — CLI and viewer agree', () => {
    seedStore(`  \t${MARK}\t \r\nSP_KEY='3000'\r\n${MARK}\r\nCR_KEY='3001'\r\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['SP_KEY', 'CR_KEY'])])
    expect(r.stdout.trim().split('\n').pop()).toBe('3000 | 3001')
    expect(run(['env', 'ls']).out).toMatch(/SP_KEY.*보통 값/)
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    const html = fs.readFileSync(out, 'utf8')
    expect(html).toContain('<code>SP_KEY</code><span class="tagw">보통 값</span>')
    expect(html).toContain('<code>CR_KEY</code><span class="tagw">보통 값</span>')
  })

  test('a marker-looking line inside a multi-line value is value text, not a marker', () => {
    seedStore(`PEM_KEY="-----BEGIN FAKE-----\n${MARK}\nFAKEpem\n-----END FAKE-----"\nNEXT_KEY='FAKEnext'\n`)
    const r = run(['env', 'run', '--', ...PRINT_ALL(['PEM_KEY', 'NEXT_KEY'])])
    expect(r.out).not.toContain('FAKEnext')
    expect(r.out).not.toContain('FAKEpem')
  })

  test('env ls: 보통 값 for plain keys, secret rows as before, no value or length', () => {
    seedStore(`${MARK}\nPORT='3000'\nAPPLE_TEAM_ID='${V_TEAM}'\n${MARK}\nLOG_LEVEL=\n`)
    const r = run(['env', 'ls'])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/PORT\s+설정됨\s+기기 범위\s+보통 값/)
    expect(r.out).toMatch(/APPLE_TEAM_ID\s+설정됨\s+기기 범위\s*$/m)
    expect(r.out).not.toMatch(/APPLE_TEAM_ID.*보통 값/)
    expect(r.out).not.toMatch(/LOG_LEVEL.*보통 값/)
    noLeak(r.out)
    expect(r.out).not.toMatch(/3000|len=|길이/)
  })

  test('env ls with a product code folder: 보통 값 in the machine cell of a plain key only', () => {
    seedStore(`${MARK}\nPORT='3000'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    seedProduct(`GOOGLE_OIDC_CLIENT_SECRET=${V_CODE}\n`)
    const r = run(['env', 'ls'], { cwd: proj })
    expect(r.out).toMatch(/PORT\s+설정됨 · 보통 값\s+@machine\s+기기 범위 값/)
    expect(r.out).toMatch(/APPLE_TEAM_ID\s+설정됨\s+@machine\s+기기 범위 값/)
    noLeak(r.out)
  })

  test('env check still prints presence + length for every key, plain or not', () => {
    seedStore(`${MARK}\nPORT='3000'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    fs.writeFileSync(path.join(proj, 'code', '.env.local'), `${MARK}\nPORT='3000'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    const r = run(['env', 'check', '.env.local'], { cwd: proj }) // T-1349 D: a fixed name in the code folder, never the store path
    expect(r.out).toContain('PORT  set  len=4')
    expect(r.out).toContain(`APPLE_TEAM_ID  set  len=${V_TEAM.length}`)
  })

  test('the viewer card tags a plain key 보통 값 and leaves a secret key as before', () => {
    seedStore(`${MARK}\nPORT='3000'\nAPPLE_TEAM_ID='${V_TEAM}'\n`)
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    const html = fs.readFileSync(out, 'utf8')
    expect(html).toContain('<code>PORT</code><span class="tagw">보통 값</span>')
    expect(html).toContain('<code>APPLE_TEAM_ID</code><span class="est on">')
    noLeak(html, 8, false)
  })
})

describe('T-1119: env run under a terminal keeps tty behaviour and masks', () => {
  // drives `prdt env run -- <cmd>` on a real pty; `typed` is sent once `marker` shows, `ctrlc` sends ^C then
  const DRIVER = `
import os, pty, sys, select, time, json
args, cwd, marker, typed = json.loads(sys.argv[1]), sys.argv[2], sys.argv[3], json.loads(sys.argv[4])
os.chdir(cwd)
pid, fd = pty.fork()
if pid == 0:
    os.execvp("python3", ["python3", ${JSON.stringify(PRDT_CLI)}, "env", "run", "--"] + args)
buf, sent, deadline = b"", False, time.time() + 20
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try:
            d = os.read(fd, 4096)
        except OSError:
            break
        if not d:
            break
        buf += d
        if not sent and marker and marker.encode() in buf:
            time.sleep(0.1)
            os.write(fd, typed.encode())
            sent = True
_, status = os.waitpid(pid, 0)
sys.stdout.write(buf.decode("utf-8", "replace"))
sys.stdout.write("\\nSTATUS=" + str(os.waitstatus_to_exitcode(status)))
`
  function onPty(args: string[], marker = '', typed = '') {
    syncDev()
    const r = spawnSync('python3', ['-c', DRIVER, JSON.stringify(args), proj, marker, JSON.stringify(typed)], { env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') * 3 })
    return r.stdout || ''
  }
  beforeEach(() => { seedStore(`APPLE_TEAM_ID='${V_TEAM}'\nPEM_KEY="-----BEGIN FAKE KEY-----\nFAKEpemLineOne\n-----END FAKE KEY-----"\n`) })

  test('the child sees a terminal on 0/1/2 and a controlling tty; values (multi-line too) are masked', () => {
    const out = onPty(['python3', '-c', 'import os; print("TTY", os.isatty(0), os.isatty(1), os.isatty(2)); os.close(os.open("/dev/tty", os.O_RDWR)); print("CTTY ok"); print(os.environ["APPLE_TEAM_ID"]); print(os.environ["PEM_KEY"])'])
    expect(out).toContain('TTY True True True')
    expect(out).toContain('CTTY ok')
    expect(out).toContain('[가림]')
    expect(out).not.toContain(V_TEAM.slice(0, 6))
    expect(out).not.toContain('FAKEpemLineOne')
    expect(out).toContain('STATUS=0')
  })

  test('interactive: typed input reaches the child, its reply comes back', () => {
    const out = onPty(['python3', '-c', 'name = input("name? "); print("hello " + name)'], 'name? ', 'world\r')
    expect(out).toContain('hello world')
    expect(out).toContain('STATUS=0')
  })

  test('Ctrl-C typed at the terminal interrupts the child; prdt ends by the same signal', () => {
    const out = onPty(['python3', '-c', 'import time; print("waiting", flush=True); time.sleep(20)'], 'waiting', '\x03')
    expect(out).toContain('STATUS=-2')
  })
})

describe('env run', () => {
  const PROBE = ['python3', '-c', 'import os; print("ST=" + str(os.environ.get("APPLE_TEAM_ID") == "' + V_TEAM + '") + " SEC=" + str(os.environ.get("GOOGLE_OIDC_CLIENT_SECRET")))']

  test('injects only KEY=@machine keys of .env.dev; the CLI line names keys, never values', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\nGOOGLE_OIDC_CLIENT_SECRET='${V_SECRET}'\n`)
    seedDev('APPLE_TEAM_ID=@machine\n')
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(0)
    expect(r.out).toContain('.env.dev 가 받는 키 1개를 기기 범위 값으로 넣어 ')
    expect(r.out).toContain('APPLE_TEAM_ID')
    expect(r.out).toContain('ST=True SEC=None') // the other stored key is not injected
    noLeak(r.out)
  })

  test.each([['quoted', 'APPLE_TEAM_ID="@machine"'], ['single-quoted + spaces', "  APPLE_TEAM_ID = '@machine'  "], ['export', 'export APPLE_TEAM_ID=@machine']])('marker form: %s', (_n, line) => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedDev(line + '\n')
    expect(run(['env', 'run', '--', ...PROBE], { cwd: proj }).out).toContain('ST=True')
  })

  test('a .env.dev line with a literal value is not injected', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedDev('APPLE_TEAM_ID=literal\n')
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(0)
    expect(r.out).toContain('ST=False')
  })

  test('missing machine key → stops before run, names the key + next command, exit 2', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedDev('APPLE_TEAM_ID=@machine\nSLACK_TOKEN=@machine\n')
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(2)
    expect(r.out).toContain('SLACK_TOKEN')
    expect(r.out).toContain('다음: prdt env set SLACK_TOKEN 로 저장하세요.')
    expect(r.out).toContain('실행한 프로세스가 없어요')
    expect(r.out).not.toContain('ST=')
    noLeak(r.out)
  })

  test('empty machine value → same stop, exit 2', () => {
    seedStore('SLACK_TOKEN=\n')
    seedDev('SLACK_TOKEN=@machine\n')
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(2)
    expect(r.out).toContain('prdt env set SLACK_TOKEN')
  })

  test('no .env.dev → runs with no machine values + one notice naming the next command', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    rmDev()
    fs.writeFileSync(path.join(proj, 'code', '.env.prod'), 'APPLE_TEAM_ID=x\n')
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(0)
    expect(r.out).toContain('.env.dev 가 없어 기기 범위 키를 넣지 않아요. 다음: prdt env use <KEY>')
    expect(r.out).toContain('ST=False')
    noLeak(r.out)
  })

  test('a symlinked .env.dev is not opened: refused with the reason, nothing run (T-1349 D)', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedProduct('X=1\n')
    rmDev()
    fs.symlinkSync(path.join(proj, 'code', '.env.local'), path.join(proj, 'code', '.env.dev'))
    const r = run(['env', 'run', '--', ...PROBE], { cwd: proj })
    expect(r.code).toBe(2)
    expect(r.out).toContain('.env.dev — 거절: 링크 (symlink)')
    expect(r.out).not.toContain('ST=')
  })

  // T-1216: inside a track, `.env.dev` is the track's own top folder file; none → the project's code folder one.
  const mkTrack = (parent: string, id: string) => {
    const wt = path.join(parent, 'tracks', id)
    fs.mkdirSync(path.join(wt, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /nonexistent/worktrees/' + id + '\n')
    return wt
  }
  const trackRun = (cwd: string) => run(['env', 'run', '--', ...PROBE], { cwd })

  test('track with its own .env.dev, also from a subfolder', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    const wt = mkTrack(proj, 'T-1216')
    fs.writeFileSync(path.join(wt, '.env.dev'), 'APPLE_TEAM_ID=@machine\n')
    for (const cwd of [wt, path.join(wt, 'sub')]) expect(trackRun(cwd).out).toContain('ST=True')
  })

  test('track without .env.dev uses the project code folder .env.dev', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedDev('APPLE_TEAM_ID=@machine\n')
    const wt = mkTrack(proj, 'T-1216')
    expect(trackRun(wt).out).toContain('ST=True')
  })

  test('track with .env.local only and no project .env.dev: no machine values', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    rmDev()
    const wt = mkTrack(proj, 'T-1216')
    fs.writeFileSync(path.join(wt, '.env.local'), 'APPLE_TEAM_ID=x\n')
    const r = trackRun(wt)
    expect(r.out).toContain('ST=False')
    expect(r.out).toContain('.env.dev 가 없어')
  })

  test('a missing command / unknown program fails with no process started', () => {
    expect(run(['env', 'run']).code).toBe(2)
    const r = run(['env', 'run', '--', 'no-such-program-t1109'])
    expect(r.code).toBe(127)
    expect(r.out).toContain('실행 실패')
  })
})

describe('T-1349 env use', () => {
  const devPath = () => path.join(proj, 'code', '.env.dev')
  test('creates .env.dev with KEY=@machine; second call is a no-op; other lines kept', () => {
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
    const r = run(['env', 'use', 'SLACK_TOKEN'], { cwd: proj })
    expect(r.code).toBe(0)
    expect(fs.readFileSync(devPath(), 'utf8')).toBe('SLACK_TOKEN=@machine\n')
    expect(r.out).toContain('다음: prdt env set SLACK_TOKEN')
    expect(run(['env', 'use', 'SLACK_TOKEN'], { cwd: proj }).code).toBe(0)
    expect(fs.readFileSync(devPath(), 'utf8')).toBe('SLACK_TOKEN=@machine\n')
    fs.writeFileSync(devPath(), '# note\nA=1')
    run(['env', 'use', 'B_KEY'], { cwd: proj })
    expect(fs.readFileSync(devPath(), 'utf8')).toBe('# note\nA=1\nB_KEY=@machine\n')
  })
  test('a key shaped like a value is refused without echo; a key already holding a literal is untouched', () => {
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
    const r = run(['env', 'use', 'not a key=FAKEvalue99'], { cwd: proj })
    expect(r.code).toBe(2)
    expect(r.out).not.toContain('FAKEvalue99')
    seedDev('A=lit\n')
    expect(run(['env', 'use', 'A'], { cwd: proj }).code).toBe(1)
    expect(fs.readFileSync(devPath(), 'utf8')).toBe('A=lit\n')
  })
  test('inside a track the file is the track top .env.dev', () => {
    const wt = path.join(proj, 'tracks', 'T-1'); fs.mkdirSync(wt, { recursive: true })
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /x\n')
    expect(run(['env', 'use', 'K'], { cwd: wt }).code).toBe(0)
    expect(fs.readFileSync(path.join(wt, '.env.dev'), 'utf8')).toBe('K=@machine\n')
  })
})

describe('T-1349 production-named files are never opened', () => {
  test.each(['.env.prod', '.env.production', '.env.prod.local', '.env.production.local', 'sub/.env.prod'])('env check %s → refused (D: fixed names only), exit 2, content unread', (n) => {
    const f = path.join(proj, 'code', n)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, `K=${V_CODE}\n`)
    for (const a of [n, f]) {
      const r = run(['env', 'check', a], { cwd: proj })
      expect(r.code).toBe(2)
      expect(r.out).toContain('.env.dev · .env.local · .env')
      noLeak(r.out)
      expect(r.out).not.toMatch(/len=|\bset\b/)
    }
  })
  test('.env.local still checks', () => {
    fs.mkdirSync(path.join(proj, 'code'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
    fs.writeFileSync(path.join(proj, 'code', '.env.local'), 'K=abc\n')
    expect(run(['env', 'check', '.env.local'], { cwd: proj }).out).toContain('len=3')
  })
})

describe('env check keeps presence + length', () => {
  test('check on the code folder .env.local prints set len=N / empty', () => {
    fs.mkdirSync(path.join(proj, 'code'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
    fs.writeFileSync(path.join(proj, 'code', '.env.local'), `APPLE_TEAM_ID='${V_TEAM}'\nBLANK=\n`)
    const r = run(['env', 'check', '.env.local'], { cwd: proj })
    expect(r.out).toContain(`APPLE_TEAM_ID  set  len=${V_TEAM.length}`)
    expect(r.out).toContain('BLANK  empty')
    for (const v of ALL_VALUES) expect(r.out).not.toContain(v.slice(0, 4))
  })
})

describe('secret guard covers the machine store', () => {
  function guard(tool: string, field: 'command' | 'file_path', v: string) {
    const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ tool_name: tool, tool_input: { [field]: v } }), encoding: 'utf8', timeout: subprocessTimeout('hook') })
    return r.stdout.includes('"deny"') ? 'deny' : 'allow'
  }
  test.each([
    'cat ~/.prdt/env/.env', 'head -3 $HOME/.prdt/env/.env', 'cat ~/.prdt/env/*', 'sed -n 1,5p ~/.prdt/env/.env.bak',
    'cat < ~/.prdt/env/.env', 'while read l; do echo $l; done < ~/.prdt/env/.env',
  ])('Bash printer denied: %s', (c) => { expect(guard('Bash', 'command', c)).toBe('deny') })
  test.each(['/Users/x/.prdt/env/.env', '/Users/x/.prdt/env/store.txt'])('Read denied: %s', (p) => { expect(guard('Read', 'file_path', p)).toBe('deny') })
  test.each([
    'prdt env set APPLE_TEAM_ID', 'prdt env unset APPLE_TEAM_ID', '~/.prdt/bin/prdt env set X', 'echo hi && prdt env set X',
  ])('agent-initiated write denied with its own message: %s', (c) => {
    const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: c } }), encoding: 'utf8', timeout: subprocessTimeout('hook') })
    expect(r.stdout).toContain('written only by the user own')
  })
  test.each([
    'prdt env ls', 'prdt env run -- pnpm dev', 'prdt env check ~/.prdt/env/.env APPLE_TEAM_ID', 'ls ~/.prdt/env', 'test -f ~/.prdt/env/.env',
    'grep -q APPLE_TEAM_ID ~/.prdt/env/.env', 'cat ~/.prdt/prdt.env', 'echo "prdt env settings"',
  ])('allowed: %s', (c) => { expect(guard('Bash', 'command', c)).toBe('allow') })
})

describe('viewer machine-scope section', () => {
  test('names + set/empty + codewins only; no value or length in the HTML', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\nGOOGLE_OIDC_CLIENT_SECRET='${V_SECRET}'\nPUSH_CERT_PASSWORD=\n`)
    seedProduct(`GOOGLE_OIDC_CLIENT_SECRET=${V_CODE}\n`)
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    const html = fs.readFileSync(out, 'utf8')
    expect(html).toContain('기기 범위')
    expect(html).toContain('APPLE_TEAM_ID')
    expect(html).toContain('제품 코드 값이 우선')
    expect(html).toContain('PUSH_CERT_PASSWORD')
    // a page is large prose + script: 8-char windows (4-char ones collide with page words) and no bare-number check
    noLeak(html, 8, false)
    expect(html).not.toMatch(/len=/)
  })

  test('T-1349: a production-named file is listed by name only — body 「운영 파일 · 열지 않음」, no keys, no open link', () => {
    seedStore(`APPLE_TEAM_ID='${V_TEAM}'\n`)
    seedProduct(`LOCAL_KEY_NAME=${V_CODE}\n`)
    fs.writeFileSync(path.join(proj, 'code', '.env.prod'), `PROD_ONLY_KEY_NAME=${V_SECRET}\n`)
    const viewer = path.resolve(CORE_ROOT, '..', 'viewer')
    const out = path.join(sandbox, 'out2.html')
    execFileSync('node', [path.join(viewer, 'cli.mjs'), '--repo-root', proj, '--out', out], { env: env(), cwd: sandbox, timeout: subprocessTimeout('cli') * 3, stdio: 'pipe' })
    const html = fs.readFileSync(out, 'utf8')
    expect(html).toContain('.env.prod')
    expect(html).toContain('운영 파일 · 열지 않음')
    expect(html).not.toContain('PROD_ONLY_KEY_NAME')
    expect(html).not.toMatch(/open-env\?[^"]*file=\.env\.prod/)
    expect(html).toContain('LOCAL_KEY_NAME')
    noLeak(html, 8, false)
  })
})
