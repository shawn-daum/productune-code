/**
 * prod-env-guard.test.ts — T-1349 QA qa1 (d-v117-t1349-qa1). A production env
 * file is refused by its RESOLVED target, case-insensitively, by one rule that
 * `prdt env check`, prdt_open_url.py and the viewer share (one spec table, a
 * parity test across the two Python copies and the JS one). `prdt env use`
 * takes only the uppercase machine-key pattern, whole-string. FAKE values only.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync, execFileSync } from 'child_process'
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { isProdEnvFile, collectEnv } from '../../../viewer/lib/env-status.mjs'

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
  sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1349-')))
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

function refusedClean(r: { out: string; code: number }) {
  expect(r.code).toBe(2)
  expect(r.out).not.toContain(PROD_KEY)
  expect(r.out).not.toMatch(/len=|\bset\b/)
  expect(r.out).not.toContain(String(V_PROD.length))
  for (let i = 0; i + 4 <= V_PROD.length; i++) expect(r.out).not.toContain(V_PROD.slice(i, i + 4))
}

describe('env check — refused by the resolved target', () => {
  test.each(['.env.PROD', '.Env.prod', '.ENV.prod.local', '.env.Production', '.env.local.prod', '.env.prodx'])('a file named %s is refused', (n) => {
    refusedClean(cli(['env', 'check', prodFile(n)]))
  })

  test('.env.PROD asked for while only .env.prod is on disk is refused (case-insensitive disk opens it)', () => {
    prodFile('.env.prod')
    refusedClean(cli(['env', 'check', path.join(sandbox, '.env.PROD')]))
  })

  test.each(['link.txt', '.env.local'])('a symlink %s → .env.prod is refused', (n) => {
    const l = path.join(sandbox, n)
    fs.symlinkSync(prodFile(), l)
    refusedClean(cli(['env', 'check', l]))
  })

  test('/dev/fd/0 with stdin redirected from .env.prod is refused', () => {
    const fd = fs.openSync(prodFile(), 'r')
    try {
      refusedClean(cli(['env', 'check', '/dev/fd/0'], { stdin: fd }))
    } finally {
      fs.closeSync(fd)
    }
  })

  test('a non-regular argument (pipe on /dev/fd/0, a directory, a FIFO) is refused, exit 2, no key printed', () => {
    const r1 = cli(['env', 'check', '/dev/fd/0'], { input: `${PROD_KEY}=${V_PROD}\n` })
    refusedClean(r1)
    refusedClean(cli(['env', 'check', sandbox]))
    const fifo = path.join(sandbox, 'fifo')
    execFileSync('mkfifo', [fifo])
    refusedClean(cli(['env', 'check', fifo]))
  })

  test('an ordinary file and a symlink to one still report presence + length', () => {
    const f = path.join(sandbox, '.env.local')
    fs.writeFileSync(f, 'K=abc\n')
    fs.symlinkSync(f, path.join(sandbox, 'ok-link'))
    expect(cli(['env', 'check', f]).out).toContain('K  set  len=3')
    expect(cli(['env', 'check', path.join(sandbox, 'ok-link')]).out).toContain('K  set  len=3')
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
})

describe('viewer collectEnv — production by resolved target, any case', () => {
  test('.env.PROD.local and a .env.local symlink → .env.prod are listed by name only, no keys', () => {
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
    expect(byName['.env.local']).toMatchObject({ prod: true, keys: [] })
    expect(byName['.env.dev'].prod).toBeFalsy()
    expect(JSON.stringify(r)).not.toContain(PROD_KEY)
  })
})
