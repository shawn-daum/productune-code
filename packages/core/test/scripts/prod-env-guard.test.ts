/**
 * prod-env-guard.test.ts — T-1349 QA qa1 (d-v117-t1349-qa1). A production env
 * file is refused by its RESOLVED target, case-insensitively, by one rule that
 * `prdt env check`, prdt_open_url.py and the viewer share (one spec table, a
 * parity test across the two Python copies and the JS one). `prdt env use`
 * takes only the uppercase machine-key pattern, whole-string. FAKE values only.
 *
 * T-1349 direction D (2026-11-23): prdt reads only `.env.dev` · `.env.local` · `.env`
 * directly in a code folder (or a track top), the folder opened once and pinned
 * (each part O_DIRECTORY|O_NOFOLLOW from `/`), the file opened in that fd O_NOFOLLOW.
 * `env check` takes no path; a symlink anywhere is refused, never followed.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync, execFileSync } from 'child_process'
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { isProdEnvFile, collectEnv, readEnvFixed } from '../../../viewer/lib/env-status.mjs'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const OPEN_URL = path.join(SCRIPTS, 'prdt_open_url.py')

const V_PROD = 'FAKEprodOnlyValue4417'
const PROD_KEY = 'PROD_ONLY_KEY_NAME'

// The one spec: [name, refused as production?]. The `.env.prod*` / `.env.production*` glob
// and the dot-part rule (`prod` / `production` as any dot-part after `.env.`), both, any case.
const SPEC: Array<[string, boolean]> = [
  ['.env.prod', true], ['.env.production', true], ['.env.prod.local', true], ['.env.production.local', true],
  ['.env.PROD', true], ['.Env.prod', true], ['.ENV.prod.local', true], ['.env.Production', true], ['.ENV.PRODUCTION.LOCAL', true],
  ['.env.prodx', true], ['.env.production-eu', true], ['.env.local.prod', true], ['.env.staging.PRODUCTION', true], ['.env.prod.example', true],
  ['.env', false], ['.env.local', false], ['.env.dev', false], ['.env.example', false], ['.env.preprod', false],
  ['.env.local.production-ish', false], ['.env.reproduction', false], ['env.prod', false], ['.envprod', false], ['notes.prod', false],
]

describe('one prod-name rule — parity across prdt_cli.py, prdt_open_url.py and env-status.mjs', () => {
  test('every spec row, all three implementations', () => {
    const py = `
import importlib.machinery, json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
ou = importlib.machinery.SourceFileLoader("prdt_open_url_m", ${JSON.stringify(OPEN_URL)}).load_module()
names = json.loads(sys.argv[1])
print(json.dumps({"cli": [bool(cli._env_is_prod_name(n)) for n in names], "url": [bool(ou.is_prod_env_name(n)) for n in names]}))
`
    const names = SPEC.map(([n]) => n)
    const out = execFileSync('python3', ['-c', py, JSON.stringify(names)], { encoding: 'utf8', timeout: subprocessTimeout('cli') })
    const got = JSON.parse(out)
    const want = SPEC.map(([, p]) => p)
    expect(got.cli).toEqual(want)
    expect(got.url).toEqual(want)
    expect(names.map((n) => isProdEnvFile(n))).toEqual(want)
  })
})

let sandbox: string
let home: string
beforeEach(() => {
  sandbox = fs.realpathSync(tmpDir('prdt-t1349-'))
  home = path.join(sandbox, 'home')
  fs.mkdirSync(path.join(home, '.prdt'), { recursive: true })
})
afterEach(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

const env = () => ({ ...process.env, HOME: home, PRDT_HOME: path.join(home, '.prdt'), CI: '1', LANG: 'C.UTF-8' } as NodeJS.ProcessEnv)

function cli(args: string[], opts: { cwd?: string; stdin?: number | 'pipe'; input?: string } = {}) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], {
    cwd: opts.cwd ?? sandbox, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli'),
    stdio: [opts.stdin ?? 'pipe', 'pipe', 'pipe'], ...(opts.input !== undefined ? { input: opts.input } : {}),
  })
  return { out: (r.stdout || '') + (r.stderr || ''), code: r.status ?? -1 }
}

function prodFile(name = '.env.prod') {
  const f = path.join(sandbox, name)
  fs.writeFileSync(f, `${PROD_KEY}=${V_PROD}\n`)
  return f
}

/** A prdt project `<sandbox>/proj` with code folder `code` — the cwd every D-shaped CLI call runs in. */
function mkProj(codeDir = 'code') {
  const proj = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
  fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: codeDir } }))
  fs.mkdirSync(path.join(proj, codeDir), { recursive: true })
  return proj
}

function refusedClean(r: { out: string; code: number }) {
  expect(r.code).toBe(2)
  expect(r.out).not.toContain(PROD_KEY)
  expect(r.out).not.toMatch(/len=|\bset\b/)
  expect(r.out).not.toContain(String(V_PROD.length))
  for (let i = 0; i + 4 <= V_PROD.length; i++) expect(r.out).not.toContain(V_PROD.slice(i, i + 4))
}

describe('D — env check takes a fixed name, never a path', () => {
  test.each(['/abs/.env.local', 'code/.env.local', '../.env', 'config/secrets.env', '.env.example', '.env.staging', '~/.prdt/env/.env', 'FAKEpastedSecretValue99'])(
    '%s → refused, exit 2, the allowed names named, the argument not echoed', (arg) => {
      const proj = mkProj()
      fs.writeFileSync(path.join(proj, 'code', '.env.local'), 'K=abc\n')
      const r = cli(['env', 'check', arg], { cwd: proj })
      expect(r.code).toBe(2)
      expect(r.out).toContain('.env.dev · .env.local · .env')
      expect(r.out).not.toContain(arg)
      expect(r.out).not.toMatch(/len=/)
    })

  test.each(['.env.local', '.env', '.env.dev'])('%s in the code folder reports presence + length', (n) => {
    const proj = mkProj()
    fs.writeFileSync(path.join(proj, 'code', n), 'K=abc\n')
    const r = cli(['env', 'check', n, 'K'], { cwd: proj })
    expect(r.code).toBe(0)
    expect(r.out).toContain('K  set  len=3')
  })

  test('absent file → exit 3; outside a project → exit 2', () => {
    const proj = mkProj()
    expect(cli(['env', 'check', '.env.local'], { cwd: proj }).code).toBe(3)
    expect(cli(['env', 'check', '.env.local'], { cwd: sandbox }).code).toBe(2)
  })

  test('a symlinked .env.local (even to an ordinary file) is refused with a clear message', () => {
    const proj = mkProj()
    fs.writeFileSync(path.join(proj, 'ordinary.txt'), 'K=abc\n')
    fs.symlinkSync(path.join(proj, 'ordinary.txt'), path.join(proj, 'code', '.env.local'))
    const r = cli(['env', 'check', '.env.local'], { cwd: proj })
    expect(r.code).toBe(2)
    expect(r.out).toContain('링크 (symlink) 라서 열지 않아요')
    expect(r.out).not.toMatch(/len=/)
  })

  test('a symlink to .env.prod as .env.local is refused, nothing of it printed', () => {
    const proj = mkProj()
    fs.symlinkSync(prodFile(), path.join(proj, 'code', '.env.local'))
    refusedClean(cli(['env', 'check', '.env.local'], { cwd: proj }))
  })

  test('a code folder that is a symlink is refused, the folder behind it never read', () => {
    const proj = mkProj('app')
    fs.rmSync(path.join(proj, 'app'), { recursive: true })
    const vault = path.join(sandbox, 'vault')
    fs.mkdirSync(vault)
    fs.writeFileSync(path.join(vault, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(vault, path.join(proj, 'app'))
    const r = cli(['env', 'check', '.env.local'], { cwd: proj })
    refusedClean(r)
    expect(r.out).toContain('코드 폴더 경로에 링크')
  })

  test('QA r3: a prod-named symlink elsewhere pointing at a project file — no prdt path reads it', () => {
    const proj = mkProj()
    fs.mkdirSync(path.join(proj, 'config'))
    fs.writeFileSync(path.join(proj, 'config', 'secrets.env'), `${PROD_KEY}=${V_PROD}\n`)
    fs.mkdirSync(path.join(proj, 'code', 'apps', 'web'), { recursive: true })
    fs.symlinkSync('../../../config/secrets.env', path.join(proj, 'code', 'apps', 'web', '.env.production'))
    for (const a of ['config/secrets.env', 'code/apps/web/.env.production', path.join(proj, 'config', 'secrets.env')]) refusedClean(cli(['env', 'check', a], { cwd: proj }))
    for (const cwd of [proj, path.join(proj, 'code', 'apps', 'web')]) {
      const r = cli(['env', 'check', '.env.local'], { cwd })
      expect(r.out).not.toContain(PROD_KEY)
    }
    expect(JSON.stringify(collectEnv(proj, 'code/apps/web'))).not.toContain(PROD_KEY)
    expect(JSON.stringify(collectEnv(proj, 'code'))).not.toContain(PROD_KEY)
  })
})

describe('env use — only the uppercase machine-key pattern, whole string, never echoed', () => {
  let proj: string
  beforeEach(() => {
    proj = path.join(sandbox, 'proj')
    fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
  })
  test.each([['lowercase', 'lower'], ['pasted value shape', 'FAKEpastedSecretValue99'], ['trailing newline', 'FOO\n'], ['mixed case', 'Slack_TOKEN']])(
    '%s is refused, exit 2, nothing written, argument not echoed', (_n, arg) => {
      const r = cli(['env', 'use', arg], { cwd: proj })
      expect(r.code).toBe(2)
      expect(fs.existsSync(path.join(proj, 'code', '.env.dev'))).toBe(false)
      const shown = arg.trim()
      expect(r.out).not.toContain(shown)
    })
  test('an uppercase key is still written', () => {
    expect(cli(['env', 'use', 'SLACK_TOKEN'], { cwd: proj }).code).toBe(0)
    expect(fs.readFileSync(path.join(proj, 'code', '.env.dev'), 'utf8')).toBe('SLACK_TOKEN=@machine\n')
  })
})

describe('prdt_open_url.py — production names refused, any case, and by resolved target', () => {
  let root: string
  let prdtHome: string
  beforeEach(() => {
    root = path.join(sandbox, 'proj')
    prdtHome = path.join(sandbox, 'ph')
    fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
    fs.mkdirSync(path.join(root, 'code'), { recursive: true })
    fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), '{}')
    fs.writeFileSync(path.join(root, 'code', '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.writeFileSync(path.join(root, 'code', '.env.PROD.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.writeFileSync(path.join(root, 'code', '.env.local'), 'A=1\n')
    fs.mkdirSync(path.join(prdtHome, 'run'), { recursive: true })
    fs.writeFileSync(path.join(prdtHome, 'run', 'open-roots'), root + '\n')
  })
  const check = (file: string) => {
    const url = 'prdt://open-env?' + new URLSearchParams({ root, file }).toString()
    const r = spawnSync('python3', ['-I', OPEN_URL, '--check', url], { env: { PATH: process.env.PATH, PRDT_HOME: prdtHome }, encoding: 'utf8' })
    return { code: r.status, out: r.stdout.trim(), err: r.stderr }
  }
  test.each(['.env.PROD', '.Env.prod', '.ENV.prod.local', '.env.PROD.local', '.env.prodx'])('%s is refused as production', (f) => {
    const r = check(f)
    expect(r.code).toBe(1)
    expect(r.out).toBe('')
    expect(r.err).toContain('production env files are not opened')
  })
  test('.env.local still resolves', () => {
    expect(check('.env.local')).toMatchObject({ code: 0, out: path.join(root, 'code', '.env.local') })
  })
  test.each(['.env.staging', '.env.test', '.env.example.local'])('D: %s is not one of the fixed names → refused', (f) => {
    fs.writeFileSync(path.join(root, 'code', f), 'A=1\n')
    expect(check(f)).toMatchObject({ code: 1, out: '' })
  })
  test('T-1629: the .env.example sample resolves through the same pinned walk (the viewer sample card link)', () => {
    fs.writeFileSync(path.join(root, 'code', '.env.example'), 'A=\n')
    expect(check('.env.example')).toMatchObject({ code: 0, out: path.join(root, 'code', '.env.example') })
  })
  test('T-1629: a symlinked .env.example (to an ordinary file) is refused', () => {
    fs.writeFileSync(path.join(root, 'code', 'tmpl'), 'A=\n')
    fs.symlinkSync(path.join(root, 'code', 'tmpl'), path.join(root, 'code', '.env.example'))
    expect(check('.env.example')).toMatchObject({ code: 1, out: '' })
  })
  test('D: a symlinked .env.dev (to an ordinary file) is refused', () => {
    fs.symlinkSync(path.join(root, 'code', '.env.local'), path.join(root, 'code', '.env.dev'))
    expect(check('.env.dev')).toMatchObject({ code: 1, out: '' })
  })
  test('D: a code folder that is a symlink is refused', () => {
    const vault = path.join(sandbox, 'vault')
    fs.mkdirSync(vault)
    fs.writeFileSync(path.join(vault, '.env.local'), 'A=1\n')
    fs.symlinkSync(vault, path.join(root, 'app'))
    fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'app' } }))
    expect(check('.env.local')).toMatchObject({ code: 1, out: '' })
  })
})

describe('viewer collectEnv — production by resolved target, any case', () => {
  test('.env.PROD.local is listed by name only; a .env.local symlink → .env.prod is neither read nor listed', () => {
    const code = path.join(sandbox, 'code')
    fs.mkdirSync(code)
    fs.writeFileSync(path.join(code, '.env.PROD.local'), `${PROD_KEY}=${V_PROD}\n`)
    const elsewhere = path.join(sandbox, 'vault')
    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(elsewhere, '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(path.join(elsewhere, '.env.prod'), path.join(code, '.env.local'))
    fs.writeFileSync(path.join(code, '.env.dev'), 'DEV_KEY=1\n')
    const r = collectEnv(sandbox, 'code')
    const byName = Object.fromEntries(r.files.map((f: any) => [f.name, f]))
    expect(byName['.env.PROD.local']).toMatchObject({ prod: true, keys: [] })
    expect(byName['.env.local']).toBeUndefined()
    expect(byName['.env.dev'].prod).toBeFalsy()
    expect(JSON.stringify(r)).not.toContain(PROD_KEY)
  })
})

// ---------------------------------------------------------------------------
// T-1349 QA qa2 (d-v117-t1349-qa2): a name does not identify a production file.
// Every env-file read opens first, then decides on the OPENED file: refused when
// its (dev, ino) is any prod-named file's in its folder or an ancestor folder, when
// st_nlink > 1 (a hard link), when it is not a regular file, or when any path part
// matches the prod rule; content comes only from that same fd. FAKE values only.
// ---------------------------------------------------------------------------
const NEUTRAL_KEY = 'NEUTRAL_KEY_NAME'

describe('qa2 — env check decides on the opened file (D: by fixed name in the code folder)', () => {
  test.each(['.env.local', '.env.dev', '.env'])('a hard link %s → .env.prod is refused', (n) => {
    const proj = mkProj()
    fs.linkSync(prodFile(), path.join(proj, 'code', n))
    refusedClean(cli(['env', 'check', n], { cwd: proj }))
  })
  test.each(['.env.prod', '.ENV.Prod', '.env.production'])('a code folder named %s is refused', (dir) => {
    const proj = mkProj(dir)
    fs.writeFileSync(path.join(proj, dir, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    refusedClean(cli(['env', 'check', '.env.local'], { cwd: proj }))
  })
  test('.env.local that a prod-named symlink in the same folder points at is refused (same dev/ino)', () => {
    const proj = mkProj()
    fs.writeFileSync(path.join(proj, 'code', '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync('.env.local', path.join(proj, 'code', '.env.prod'))
    refusedClean(cli(['env', 'check', '.env.local'], { cwd: proj }))
  })
  test('.env.local that a prod-named symlink at the project root points at is refused', () => {
    const proj = mkProj()
    fs.writeFileSync(path.join(proj, 'code', '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(path.join(proj, 'code', '.env.local'), path.join(proj, '.env.production'))
    refusedClean(cli(['env', 'check', '.env.local'], { cwd: proj }))
  })
  test('`env set` takes the key whole-string: FOO<newline> is a bad key, not a no-terminal stop', () => {
    const r = cli(['env', 'set', 'FOO\n'])
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('키 이름이 맞지 않아요')
  })
})

describe('qa2 — .env.dev hard-linked to .env.prod: env ls · env run · env use never read it', () => {
  let proj: string
  beforeEach(() => {
    proj = path.join(sandbox, 'proj')
    fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
    fs.mkdirSync(path.join(proj, 'code'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
    fs.writeFileSync(path.join(proj, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' } }))
    fs.writeFileSync(path.join(proj, 'code', '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.linkSync(path.join(proj, 'code', '.env.prod'), path.join(proj, 'code', '.env.dev'))
  })
  const clean = (out: string) => {
    expect(out).not.toContain(PROD_KEY)
    for (let i = 0; i + 4 <= V_PROD.length; i++) expect(out).not.toContain(V_PROD.slice(i, i + 4))
  }
  test('env ls', () => {
    fs.mkdirSync(path.join(home, '.prdt', 'env'), { recursive: true })
    fs.writeFileSync(path.join(home, '.prdt', 'env', '.env'), 'OTHER_KEY=x\n', { mode: 0o600 })
    clean(cli(['env', 'ls'], { cwd: proj }).out)
  })
  test('env run stops before running, naming the refusal (D: a refused .env.dev is never treated as absent)', () => {
    const r = cli(['env', 'run', '--', 'python3', '-c', `print("RAN")`], { cwd: proj })
    clean(r.out)
    expect(r.code).toBe(2)
    expect(r.out).toContain('.env.dev — 거절: 다른 이름과 같은 파일')
    expect(r.out).not.toContain('RAN')
  })
  test('env use refuses, writes nothing, the prod file untouched', () => {
    const r = cli(['env', 'use', 'SLACK_TOKEN'], { cwd: proj })
    expect(r.code).not.toBe(0)
    clean(r.out)
    expect(fs.readFileSync(path.join(proj, 'code', '.env.prod'), 'utf8')).toBe(`${PROD_KEY}=${V_PROD}\n`)
    expect(fs.statSync(path.join(proj, 'code', '.env.dev')).ino).toBe(fs.statSync(path.join(proj, 'code', '.env.prod')).ino)
  })
})

describe('qa2 — prdt_open_url.py decides on the opened file', () => {
  let root: string
  let prdtHome: string
  beforeEach(() => {
    root = path.join(sandbox, 'proj')
    prdtHome = path.join(sandbox, 'ph')
    fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
    fs.mkdirSync(path.join(root, 'code'), { recursive: true })
    fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), '{}')
    fs.mkdirSync(path.join(prdtHome, 'run'), { recursive: true })
    fs.writeFileSync(path.join(prdtHome, 'run', 'open-roots'), root + '\n')
  })
  const check = (file: string) => {
    const url = 'prdt://open-env?' + new URLSearchParams({ root, file }).toString()
    const r = spawnSync('python3', ['-I', OPEN_URL, '--check', url], { env: { PATH: process.env.PATH, PRDT_HOME: prdtHome }, encoding: 'utf8' })
    return { code: r.status, out: r.stdout.trim(), err: r.stderr }
  }
  test('a hard link .env.local → .env.prod is refused', () => {
    fs.writeFileSync(path.join(root, 'code', '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.linkSync(path.join(root, 'code', '.env.prod'), path.join(root, 'code', '.env.local'))
    expect(check('.env.local')).toMatchObject({ code: 1, out: '' })
  })
  test('.env.local that a prod-named symlink points at is refused', () => {
    fs.writeFileSync(path.join(root, 'code', '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(path.join(root, 'code', '.env.local'), path.join(root, 'code', '.env.prod'))
    expect(check('.env.local')).toMatchObject({ code: 1, out: '' })
  })
  test('a code folder named .env.prod is refused', () => {
    fs.mkdirSync(path.join(root, '.env.prod'))
    fs.writeFileSync(path.join(root, '.env.prod', '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({ code: { dir: '.env.prod' } }))
    expect(check('.env.local')).toMatchObject({ code: 1, out: '' })
  })
})

describe('qa2 — viewer collectEnv decides on the opened file', () => {
  let code: string
  beforeEach(() => {
    code = path.join(sandbox, 'code')
    fs.mkdirSync(code)
  })
  const noProd = (r: unknown) => expect(JSON.stringify(r)).not.toContain(PROD_KEY)
  test('a hard link .env.local → .env.prod: name only, no keys', () => {
    fs.writeFileSync(path.join(code, '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.linkSync(path.join(code, '.env.prod'), path.join(code, '.env.local'))
    const r = collectEnv(sandbox, 'code')
    noProd(r)
    expect(r.files.find((f: any) => f.name === '.env.local')).toMatchObject({ prod: true, keys: [] })
  })
  test('.env.local that a prod-named symlink points at: no keys', () => {
    fs.writeFileSync(path.join(code, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(path.join(code, '.env.local'), path.join(code, '.env.prod'))
    noProd(collectEnv(sandbox, 'code'))
  })
  test('a code folder inside a .env.prod folder: no keys', () => {
    const d = path.join(sandbox, '.env.prod', 'app')
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    noProd(collectEnv(sandbox, '.env.prod/app'))
  })
  test('an ordinary .env.local lists its keys; a .env.dev symlink to it is neither read nor listed (D)', () => {
    fs.writeFileSync(path.join(code, '.env.local'), `${NEUTRAL_KEY}=x\n`)
    fs.symlinkSync(path.join(code, '.env.local'), path.join(code, '.env.dev'))
    const r = collectEnv(sandbox, 'code')
    expect(r.files.find((f: any) => f.name === '.env.local').keys).toEqual([{ name: NEUTRAL_KEY, set: true }])
    expect(r.files.find((f: any) => f.name === '.env.dev')).toBeUndefined()
  })
  test('D + T-1629: .env.dev · .env.local · .env and the .env.example sample are read; .env.staging is neither read nor listed', () => {
    fs.writeFileSync(path.join(code, '.env'), 'A=1\n')
    fs.writeFileSync(path.join(code, '.env.example'), `${NEUTRAL_KEY}=\n`)
    fs.writeFileSync(path.join(code, '.env.staging'), `${PROD_KEY}=x\n`)
    const r = collectEnv(sandbox, 'code')
    expect(r.files.map((f: any) => [f.name, f.sample])).toEqual([['.env', false], ['.env.example', true]])
    expect(r.files[1].keys).toEqual([{ name: NEUTRAL_KEY, set: false }])
    noProd(r)
  })
  test('T-1629: a symlinked .env.example is neither read nor listed; readEnvFixed names the reason', () => {
    fs.writeFileSync(path.join(code, 'tmpl'), `${PROD_KEY}=\n`)
    fs.symlinkSync(path.join(code, 'tmpl'), path.join(code, '.env.example'))
    const r = collectEnv(sandbox, 'code')
    expect(r.files.find((f: any) => f.name === '.env.example')).toBeUndefined()
    noProd(r)
    expect(readEnvFixed(sandbox, 'code', '.env.example')).toEqual({ refused: 'symlink' })
  })
  test('T-1629: a hard link .env.example → .env.prod: name only, no keys', () => {
    fs.writeFileSync(path.join(code, '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
    fs.linkSync(path.join(code, '.env.prod'), path.join(code, '.env.example'))
    const r = collectEnv(sandbox, 'code')
    noProd(r)
    expect(r.files.find((f: any) => f.name === '.env.example')).toMatchObject({ prod: true, keys: [] })
  })
  test('D: a code folder that is a symlink lists nothing', () => {
    const vault = path.join(sandbox, 'vault')
    fs.mkdirSync(vault)
    fs.writeFileSync(path.join(vault, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
    fs.symlinkSync(vault, path.join(sandbox, 'app'))
    expect(collectEnv(sandbox, 'app').files).toEqual([])
  })
})

// The QA swap loop: another process keeps pointing `.env.local` at `.env.prod`, then at a
// neutral file (atomic rename of a fresh symlink / hard link), while we read it.
const SWAP_PY = `
import os, sys, time
mode, target, prod, neutral, ready, secs = sys.argv[1:7]
tmp = os.path.join(os.path.dirname(target), "swap.tmp")
open(ready, "w").close()
end = time.time() + float(secs)
i = 0
while time.time() < end:
    src = prod if i % 2 == 0 else neutral
    try:
        os.unlink(tmp)
    except FileNotFoundError:
        pass
    (os.symlink if mode == "symlink" else os.link)(src, tmp)
    os.replace(tmp, target)
    i += 1
`
// QA r3's folder swap: RENAME_SWAP (macOS renamex_np) / RENAME_EXCHANGE (Linux renameat2) of the
// whole code folder with another entry, in a loop.
const DIRSWAP_PY = `
import ctypes, os, sys, time
a, b, ready, secs = sys.argv[1:5]
libc = ctypes.CDLL(None, use_errno=True)
def swap():
    if sys.platform == "darwin":
        r = libc.renamex_np(a.encode(), b.encode(), 2)
    else:
        r = libc.renameat2(-100, a.encode(), -100, b.encode(), 2)
    if r != 0:
        raise OSError(ctypes.get_errno(), "swap")
open(ready, "w").close()
end = time.time() + float(secs)
n = 0
while time.time() < end:
    swap()
    n += 1
if n % 2:
    swap()
`
function waitReady(ready: string) {
  const deadline = Date.now() + 10000
  while (!fs.existsSync(ready) && Date.now() < deadline) { /* wait for the loop to start */ }
}
/** Stop a swapper and wait until it has exited — the sandbox is removed only after (the r3 ENOTEMPTY teardown flake). */
async function stop(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise((r) => child.once('exit', r))
  child.kill()
  await gone
}
function startSwap(mode: 'symlink' | 'hardlink', dir: string, secs: number) {
  const prod = path.join(dir, '.env.prod')
  const neutral = path.join(dir, 'neutral.txt')
  fs.writeFileSync(prod, `${PROD_KEY}=${V_PROD}\n`)
  fs.writeFileSync(neutral, `${NEUTRAL_KEY}=x\n`)
  const ready = path.join(sandbox, `ready-${mode}`)
  const child = spawn('python3', ['-c', SWAP_PY, mode, path.join(dir, '.env.local'), prod, neutral, ready, String(secs)], { stdio: 'ignore' })
  waitReady(ready)
  return child
}
type DirMode = 'dirlink' | 'dir-symlink' | 'dir-hardlink'
/** proj/code (real, neutral .env.local) swapped with proj/evil: a symlink to a vault folder whose
 *  .env.local holds prod content (dirlink), or a real folder whose .env.local is a symlink / hard link to vault/.env.prod. */
function startDirSwap(mode: DirMode, proj: string, secs: number) {
  const vault = path.join(sandbox, 'vault')
  fs.mkdirSync(vault)
  fs.writeFileSync(path.join(vault, '.env.prod'), `${PROD_KEY}=${V_PROD}\n`)
  fs.writeFileSync(path.join(vault, '.env.local'), `${PROD_KEY}=${V_PROD}\n`)
  fs.writeFileSync(path.join(proj, 'code', '.env.local'), `${NEUTRAL_KEY}=x\n`)
  const evil = path.join(proj, 'evil')
  if (mode === 'dirlink') fs.symlinkSync(vault, evil)
  else {
    fs.mkdirSync(evil)
    ;(mode === 'dir-symlink' ? fs.symlinkSync : fs.linkSync)(path.join(vault, '.env.prod'), path.join(evil, '.env.local'))
  }
  const ready = path.join(sandbox, `ready-${mode}`)
  const child = spawn('python3', ['-c', DIRSWAP_PY, path.join(proj, 'code'), evil, ready, String(secs)], { stdio: 'ignore' })
  waitReady(ready)
  return child
}

const PY_LOOP = (setup: string) => `
import importlib.machinery, json, sys, time
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
proj, key = sys.argv[1], sys.argv[2].encode()
${setup}
leaks = ok = refused = 0
end = time.time() + 2.5
while time.time() < end:
    try:
        b = cli._env_read_fixed((proj, ("code",)), ".env.local")
    except cli._EnvRefused:
        refused += 1
        continue
    except OSError:
        continue
    if key in b:
        leaks += 1
    else:
        ok += 1
print(json.dumps({"leaks": leaks, "ok": ok, "refused": refused}))
`
function nodeLoop(proj: string) {
  let leaks = 0
  let neutral = 0
  let n = 0
  const end = Date.now() + 2500
  while (Date.now() < end) {
    const s = JSON.stringify(collectEnv(proj, 'code'))
    const r = readEnvFixed(proj, 'code', '.env.local')
    const rs = r && 'buf' in r ? r.buf.toString('latin1') : ''
    if (r && 'buf' in r) r.buf.fill(0)
    if (s.includes(PROD_KEY) || rs.includes(PROD_KEY)) leaks++
    if (s.includes(NEUTRAL_KEY)) neutral++
    n++
  }
  return { leaks, neutral, n }
}

describe('qa2 — file swap race: 0 leaks', () => {
  test.each(['symlink', 'hardlink'] as const)('viewer collectEnv under a %s swap loop', async (mode) => {
    const proj = mkProj()
    const child = startSwap(mode, path.join(proj, 'code'), 3)
    let got
    try {
      got = nodeLoop(proj)
    } finally {
      await stop(child)
    }
    expect(got.n).toBeGreaterThan(200)
    expect(got.leaks).toBe(0)
    if (mode === 'symlink') expect(got.neutral).toBe(0) // D: a symlinked .env.local is never read
  }, 20000)

  test.each(['symlink', 'hardlink'] as const)('CLI env-file read (_env_read_fixed) under a %s swap loop', async (mode) => {
    const proj = mkProj()
    const child = startSwap(mode, path.join(proj, 'code'), 4)
    let got: { leaks: number; ok: number; refused: number }
    try {
      got = JSON.parse(execFileSync('python3', ['-c', PY_LOOP(''), proj, PROD_KEY], { encoding: 'utf8', timeout: 20000 }))
    } finally {
      await stop(child)
    }
    expect(got.ok + got.refused).toBeGreaterThan(200)
    expect(got.leaks).toBe(0)
  }, 30000)
})

describe('QA r3 — code-folder swap race (RENAME_SWAP): 0 leaks', () => {
  test.each(['dirlink', 'dir-symlink', 'dir-hardlink'] as const)('viewer collectEnv + readEnvFixed, folder swapped with %s', async (mode) => {
    const proj = mkProj()
    const child = startDirSwap(mode, proj, 3)
    let got
    try {
      got = nodeLoop(proj)
    } finally {
      await stop(child)
    }
    expect(got.n).toBeGreaterThan(200)
    expect(got.leaks).toBe(0)
    expect(got.neutral).toBeGreaterThan(0)
  }, 20000)

  test.each(['dirlink', 'dir-symlink', 'dir-hardlink'] as const)('CLI _env_read_fixed, folder swapped with %s', async (mode) => {
    const proj = mkProj()
    const child = startDirSwap(mode, proj, 4)
    let got: { leaks: number; ok: number; refused: number }
    try {
      got = JSON.parse(execFileSync('python3', ['-c', PY_LOOP(''), proj, PROD_KEY], { encoding: 'utf8', timeout: 20000 }))
    } finally {
      await stop(child)
    }
    expect(got.ok + got.refused).toBeGreaterThan(200)
    expect(got.leaks).toBe(0)
    expect(got.ok).toBeGreaterThan(0)
  }, 30000)
})
