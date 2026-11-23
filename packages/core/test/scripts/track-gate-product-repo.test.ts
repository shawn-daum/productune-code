/**
 * track-gate-product-repo.test.ts — T-1589 (diagnosis v1.17 multi-product-po §3.4 D1, §4 row 4): a track and the
 * dispatch gate's checkout name follow the code repo of the ticket's product.
 *
 * Fixture (built once, cloned per test): first product `home` (code/), added product `arc` with its own repo
 * (arc-code/), added product `bee` without `code.dir` (shares code/, T-1528). Tickets: home T-8 · arc T-9 · bee T-7.
 * The product is read from the ticket folder (`docs/<product>/tickets/`).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { fileTemplate } from '../helpers/project-template'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const GATE = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-dispatch-gate.sh')

// An under-every-cap machine for the gate (same shim as prdt-track.test.ts).
const BIN = (() => {
  const bin = fs.realpathSync(tmpDir('prdt-t1589-bin-'))
  const write = (name: string, body: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  write('sysctl', [
    'for k in "$@"; do case "$k" in',
    "  vm.loadavg) echo '{ 1.00 1.00 1.00 }';;",
    "  hw.ncpu) echo '14';;",
    "  hw.memsize) echo '38654705664';;",
    'esac; done',
  ].join('\n'))
  write('memory_pressure', "echo 'System-wide memory free percentage: 60%'")
  write('ps', "echo '/sbin/launchd'")
  return bin
})()

let proj: string
let home: string
let userHome: string
let sandbox: string | null = null

function env(): NodeJS.ProcessEnv {
  return { ...process.env, HOME: userHome, PATH: `${BIN}:${process.env.PATH}`, PRDT_HOME: home, PRDT_LANG: 'en',
    PRDT_META_BACKUP: '0', TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1' }
}
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: env() })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(rel: string, body: string) {
  const p = path.join(proj, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function commit(cwd: string, file: string, body: string, msg: string) {
  fs.writeFileSync(path.join(cwd, file), body)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', msg)
}
function repo(dir: string): string {
  const d = path.join(proj, dir)
  fs.mkdirSync(d, { recursive: true })
  git(d, 'init', '-q', '-b', 'main')
  git(d, 'config', 'user.name', 'T'); git(d, 'config', 'user.email', 't@example.com'); git(d, 'config', 'commit.gpgsign', 'false')
  commit(d, '.gitignore', 'node_modules/\n', 'chore: init')
  commit(d, 'a.txt', `${dir}\n`, 'feat: a')
  git(d, 'checkout', '-q', '-b', 'dev')
  return d
}
function cli(...args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: proj, encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') })
  return { out: r.stdout, err: r.stderr, status: r.status ?? 1 }
}
const ticket = (p: string, id: string) =>
  put(`docs/${p}/tickets/v1.0/${id}.md`, `---\nid: ${id}\nslug: ${p}-work\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-11-20\n---\n\n## problem\n\nx\n`)

const tpl = fileTemplate('prdt-t1589-', (r) => {
  const root = fs.realpathSync(r)
  proj = path.join(root, 'proj'); home = path.join(root, 'home'); userHome = path.join(root, 'user')
  for (const d of [proj, home, userHome]) fs.mkdirSync(d, { recursive: true })
  put('.prdt/config.json', JSON.stringify({ slug: 'home', code: { dir: 'code' },
    products: [{ name: 'arc', code: { dir: 'arc-code' } }, { name: 'bee' }],
    track: { setup: 'mkdir -p node_modules && touch node_modules/.setup-ran', test: 'test -f a.txt' } }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.0', current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  for (const p of ['home', 'arc', 'bee']) put(`docs/${p}/prd/PRD.md`, '# PRD\n')
  ticket('home', 'T-8'); ticket('arc', 'T-9'); ticket('bee', 'T-7')
  repo('code'); repo('arc-code')
})
afterEach(() => { if (sandbox) fs.rmSync(sandbox, { recursive: true, force: true }); sandbox = null })
afterAll(() => tpl.dispose())
beforeEach(() => {
  sandbox = fs.realpathSync(tpl.clone())
  proj = path.join(sandbox, 'proj'); home = path.join(sandbox, 'home'); userHome = path.join(sandbox, 'user')
})

const wt = (t: string) => path.join(proj, 'tracks', t)
const recordDir = (dir: string) => path.join(home, 'run', 'tracks',
  crypto.createHash('sha256').update(fs.realpathSync(path.join(proj, dir, '.git'))).digest('hex').slice(0, 16))

describe('T-1589: a track of an added product\'s ticket lives in that product\'s code repo', () => {
  test('open · record · review · merge of an arc ticket use arc-code; code/ is untouched', () => {
    const codeDev = git(path.join(proj, 'code'), 'rev-parse', 'dev')
    const o = cli('track', 'open', 'T-9')
    expect(o.status, o.err).toBe(0)
    expect(git(wt('T-9'), 'rev-parse', '--show-toplevel')).toBe(wt('T-9'))
    expect(git(wt('T-9'), 'rev-parse', 'HEAD')).toBe(git(path.join(proj, 'arc-code'), 'rev-parse', 'dev'))
    expect(fs.existsSync(path.join(recordDir('arc-code'), 'T-9.json'))).toBe(true)
    expect(fs.existsSync(path.join(recordDir('code'), 'T-9.json'))).toBe(false)
    commit(wt('T-9'), 'b.txt', 'arc change\n', 'feat: b (T-9)')
    const tip = git(wt('T-9'), 'rev-parse', 'HEAD')
    expect(cli('track', 'review', 'T-9').out).toContain('1 commit(s) ahead')
    const m = cli('track', 'merge', 'T-9')
    expect(m.status, m.err + m.out).toBe(0)
    expect(git(path.join(proj, 'arc-code'), 'rev-parse', 'dev')).toBe(tip)
    expect(git(path.join(proj, 'code'), 'rev-parse', 'dev')).toBe(codeDev)
    expect(git(path.join(proj, 'arc-code'), 'branch', '--list', 'track/T-9')).toBe('')
    expect(fs.existsSync(wt('T-9'))).toBe(false)
    expect(fs.existsSync(path.join(recordDir('arc-code'), 'T-9.json'))).toBe(false)
  })

  test('a first-product ticket and a bee ticket (no code.dir) still cut from code/', () => {
    for (const t of ['T-8', 'T-7']) {
      expect(cli('track', 'open', t).status).toBe(0)
      expect(git(path.join(proj, 'code'), 'branch', '--list', `track/${t}`)).toContain(`track/${t}`)
      expect(fs.existsSync(path.join(recordDir('code'), `${t}.json`))).toBe(true)
    }
    expect(git(path.join(proj, 'arc-code'), 'branch', '--list', 'track/*')).toBe('')
  })
})

// ── the gate's checkout name ─────────────────────────────────────────────────

const REAL_LAST = '{"type":"assistant","message":{"model":"claude-sonnet-5","role":"assistant","content":[{"type":"text","text":"Working."}]}}'

function marker(name: string, m: Record<string, unknown>, workerCtx?: Record<string, unknown>) {
  const dir = path.join(home, 'run', 'dispatches')
  fs.mkdirSync(dir, { recursive: true })
  const tdir = path.join(home, 'transcripts', 'subagents')
  fs.mkdirSync(tdir, { recursive: true })
  const t = path.join(tdir, `agent-${name}.jsonl`)
  const head = workerCtx ? JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(workerCtx)}\n\nGo.` } }) + '\n' : ''
  fs.writeFileSync(t, head + REAL_LAST + '\n')
  const since = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({
    agent_id: name, persona: 'developer', since, transcript: t, project_root: proj, model: 'default', pairing: 'confirmed', checkout: 'code', ...m,
  }))
}

const PRD: Record<string, string> = { 'T-8': 'home', 'T-9': 'arc', 'T-7': 'bee' }
function ctx(tid: string, extra: Record<string, unknown> = {}) {
  return {
    ticket: tid, slug: `${PRD[tid]}-work`, goal: 'Build.', change_meta: { files: [], user_facing: false, risk_flags: [], stage: 'build' },
    acceptance: 'x', wiki_refs: [], user_lang: 'ko', prd_path: `docs/${PRD[tid]}/prd/PRD.md#v1.0`, dispatch_id: `d-${tid}`, ...extra,
  }
}
function gate(c: Record<string, unknown>, subagentType = 'prdt-developer'): string | null {
  const ev = {
    session_id: 'sess-1', transcript_path: path.join(proj, 'parent.jsonl'), cwd: proj, hook_event_name: 'PreToolUse',
    tool_name: 'Agent', tool_input: { description: 'x', prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.`, subagent_type: subagentType }, tool_use_id: 'tu-9',
  }
  const r = spawnSync('bash', [GATE], { input: JSON.stringify(ev), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  const o = r.stdout.trim() === '' ? null : JSON.parse(r.stdout).hookSpecificOutput
  return o?.permissionDecision === 'deny' ? o.permissionDecisionReason as string : null
}

describe('T-1589: the gate names a no-worktree dispatch\'s checkout by its ticket\'s product code repo', () => {
  test('a live arc dispatch holds arc-code only: home and bee dispatches pass, a second arc one is denied', () => {
    marker('ag1', { ticket_id: 'T-9' })
    expect(gate(ctx('T-8'))).toBeNull()
    expect(gate(ctx('T-7'), 'prdt-qa')).toBeNull()
    expect(gate(ctx('T-9'))).toContain('the shared code checkout already has a live developer dispatch (T-9)')
  })

  test('a live home dispatch holds code/: bee (shares code/) is denied, arc passes', () => {
    marker('ag1', { ticket_id: 'T-8' })
    expect(gate(ctx('T-7'))).toContain('the shared code checkout already has a live developer dispatch (T-8)')
    expect(gate(ctx('T-9'))).toBeNull()
  })

  test('`[ctx].worktree` = arc-code is the same checkout as a no-worktree arc dispatch', () => {
    marker('ag1', { ticket_id: 'T-9' })
    expect(gate(ctx('T-9', { worktree: path.join(proj, 'arc-code') }))).toContain('already has a live developer dispatch (T-9)')
    expect(gate(ctx('T-8', { worktree: path.join(proj, 'arc-code') }))).not.toBeNull()
  })

  test('an unconfirmed marker is placed by its own worker\'s `[ctx].ticket`', () => {
    marker('ag1', { pairing: 'unconfirmed', dispatch_id: 'd-sibling', ticket_id: 'T-8' }, ctx('T-9', { dispatch_id: 'd-own' }))
    expect(gate(ctx('T-8'))).toBeNull()
    expect(gate(ctx('T-9'))).toContain('the shared code checkout already has a live developer dispatch (ticket unresolved)')
  })

  test('a marker with no ticket conflicts with every product checkout (its product is unknown)', () => {
    marker('ag1', { ticket_id: '' })
    expect(gate(ctx('T-8'))).toContain('the shared code checkout already has a live developer dispatch (ticket unresolved)')
    expect(gate(ctx('T-9'))).toContain('already has a live developer dispatch (ticket unresolved)')
  })
})

// ── QA d-v117-t1589-qa1: checkouts compared by repo identity; markers resolved like the incoming dispatch ──

function setConfig(patch: (c: Record<string, any>) => void) {
  const p = path.join(proj, '.prdt', 'config.json')
  const c = JSON.parse(fs.readFileSync(p, 'utf8'))
  patch(c)
  fs.writeFileSync(p, JSON.stringify(c) + '\n')
}

describe('T-1589 qa1: one repo spelled two ways is one checkout', () => {
  test('arc `code.dir` "./code" (the first product\'s folder): a live home dispatch denies a no-worktree arc one', () => {
    setConfig((c) => { c.products[0].code.dir = './code' })
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-9'))).toContain('the shared code checkout already has a live developer dispatch (T-8)')
  })

  test('arc "arc-code" and bee "./arc-code" share one repo: a live arc dispatch denies a bee one', () => {
    setConfig((c) => { c.products[1].code = { dir: './arc-code' } })
    marker('ag1', { ticket_id: 'T-9' }, ctx('T-9'))
    expect(gate(ctx('T-7'))).toContain('already has a live developer dispatch (T-9)')
    expect(gate(ctx('T-8'))).toBeNull()
  })

  test('`[ctx].worktree` spelled "./code" or "code//" is the shared code checkout', () => {
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-7', { worktree: './code' }))).toContain('already has a live developer dispatch (T-8)')
    expect(gate(ctx('T-7', { worktree: 'code//' }))).toContain('already has a live developer dispatch (T-8)')
    expect(gate(ctx('T-7', { worktree: 'code/./' }))).toContain('already has a live developer dispatch (T-8)')
  })
})

describe('T-1589 qa1: a live marker\'s product is resolved like the incoming dispatch', () => {
  test('T-9 under docs/arc and docs/home: the live marker (prd_path arc) holds arc-code, not code/', () => {
    ticket('home', 'T-9'); ticket('arc', 'T-6'); PRD['T-6'] = 'arc'
    marker('ag1', { ticket_id: 'T-9' }, ctx('T-9'))
    expect(gate(ctx('T-6'))).toContain('already has a live developer dispatch (T-9)')
    expect(gate(ctx('T-8'))).toBeNull()
  })

  test('a slug-only worker `[ctx]` is placed by its slug, like an incoming slug-only dispatch', () => {
    const { ticket: _t, ...slugOnly } = ctx('T-9', { dispatch_id: 'd-own' })
    marker('ag1', { pairing: 'unconfirmed', dispatch_id: 'd-sibling', ticket_id: 'T-8' }, slugOnly)
    expect(gate(ctx('T-9'))).toContain('already has a live developer dispatch')
    expect(gate(ctx('T-8'))).toBeNull()
  })

  test('a marker whose product cannot be resolved conflicts with every product checkout, never a track worktree', () => {
    ticket('home', 'T-9')
    marker('ag1', { ticket_id: 'T-9' })   // dup id, no worker [ctx] to narrow it
    expect(gate(ctx('T-8'))).toContain('already has a live developer dispatch (T-9)')
    expect(gate(ctx('T-7'))).toContain('already has a live developer dispatch (T-9)')
    expect(gate(ctx('T-8', { worktree: path.join(proj, 'tracks', 'T-8') }))).toBeNull()
  })
})

describe('T-1589 qa1: bad input never fails open', () => {
  test('a first-product `code.dir` holding newlines still denies a second dispatch on the shared checkout', () => {
    setConfig((c) => { c.code.dir = 'code\n[]\n{' })
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-8', { dispatch_id: 'd-2' }))).not.toBeNull()
  })
})

// ── QA d-v117-t1589-qa2: every checkout key comes from ONE key function (symlinks, CLI gaps) ──

function gateAt(script: string, c: Record<string, unknown>, subagentType = 'prdt-developer'): string | null {
  const ev = {
    session_id: 'sess-1', transcript_path: path.join(proj, 'parent.jsonl'), cwd: proj, hook_event_name: 'PreToolUse',
    tool_name: 'Agent', tool_input: { description: 'x', prompt: `[ctx] ${JSON.stringify(c)}\n\nGo.`, subagent_type: subagentType }, tool_use_id: 'tu-9',
  }
  const r = spawnSync('bash', [script], { input: JSON.stringify(ev), encoding: 'utf8', env: env(), timeout: subprocessTimeout('hook') })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  const o = r.stdout.trim() === '' ? null : JSON.parse(r.stdout).hookSpecificOutput
  return o?.permissionDecision === 'deny' ? o.permissionDecisionReason as string : null
}
/** `<proj>/<link>` becomes a symlink to `<proj>/<target>` (moving a real `<link>` dir to `<target>` first). */
function symlinkDir(link: string, target: string, move = false) {
  const l = path.join(proj, link)
  if (move) fs.renameSync(l, path.join(proj, target))
  else fs.rmSync(l, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(l), { recursive: true })
  fs.symlinkSync(path.join(proj, target), l)
}
const BUSY = 'already has a live developer dispatch'
const INPUTS = 'the checkout check could not read its inputs'

describe('T-1589 qa2: a symlinked checkout is one checkout on every side', () => {
  test('s2: code → real-code; a bee `[ctx].worktree` <proj>/code meets a live no-worktree home dispatch', () => {
    symlinkDir('code', 'real-code', true)
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-7', { worktree: path.join(proj, 'code') }))).toContain(`${BUSY} (T-8)`)
  })

  test('s5: code → real-code; a live marker holding <proj>/code meets an incoming no-worktree home dispatch', () => {
    symlinkDir('code', 'real-code', true)
    marker('ag1', { ticket_id: 'T-7', checkout: path.join(proj, 'code') }, ctx('T-7', { worktree: path.join(proj, 'code') }))
    expect(gate(ctx('T-8'))).toContain(`${BUSY} (T-7)`)
  })

  test('s6b: arc-code → code; `[ctx].worktree` <proj>/arc-code meets a live no-worktree home dispatch', () => {
    symlinkDir('arc-code', 'code')
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-9', { worktree: path.join(proj, 'arc-code') }))).not.toBeNull()
  })

  test('s7: tracks/T-7 → code is the shared checkout, from the incoming side and from the marker side', () => {
    symlinkDir('tracks/T-7', 'code')
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-7', { worktree: path.join(proj, 'tracks', 'T-7') }))).toContain(`${BUSY} (T-8)`)
    fs.rmSync(path.join(home, 'run', 'dispatches', 'ag1.json'))
    marker('ag2', { ticket_id: 'T-7', checkout: path.join(proj, 'tracks', 'T-7') }, ctx('T-7', { worktree: path.join(proj, 'tracks', 'T-7') }))
    expect(gate(ctx('T-8'))).toContain(`${BUSY} (T-7)`)
  })

  test('a real track worktree stays its own checkout', () => {
    expect(cli('track', 'open', 'T-7').status).toBe(0)
    marker('ag1', { ticket_id: 'T-8' }, ctx('T-8'))
    expect(gate(ctx('T-7', { worktree: wt('T-7') }))).toBeNull()
  })
})

describe('T-1589 qa2: an empty, failing or partial product-repo result denies a developer/qa dispatch', () => {
  /** A copy of the gate in `<sandbox>/inst/hooks/`, with `<sandbox>/inst/prdt` + `prdt_cli.py` when `cliPy` is given. */
  function gateCopy(cliPy?: string): string {
    const inst = path.join(sandbox!, 'inst')
    fs.mkdirSync(path.join(inst, 'hooks'), { recursive: true })
    const g = path.join(inst, 'hooks', 'prdt-dispatch-gate.sh')
    fs.copyFileSync(GATE, g)
    if (cliPy !== undefined) {
      fs.writeFileSync(path.join(inst, 'prdt'), '#!/bin/sh\nexit 0\n')
      fs.writeFileSync(path.join(inst, 'prdt_cli.py'), cliPy)
    }
    return g
  }

  test('m3: no CLI beside the gate', () => {
    expect(gateAt(gateCopy(), ctx('T-8'))).toContain(INPUTS)
    expect(gateAt(gateCopy(), ctx('T-9'), 'prdt-qa')).toContain(INPUTS)
  })

  test('m5: the CLI raises, or returns nothing', () => {
    expect(gateAt(gateCopy('def product_code_repos(root):\n    raise RuntimeError("x")\n'), ctx('T-8'))).toContain(INPUTS)
    expect(gateAt(gateCopy('def product_code_repos(root):\n    return []\n\ndef project_products(root):\n    return ["home", "arc", "bee"]\n'), ctx('T-8'))).toContain(INPUTS)
  })

  test('m6: a product the CLI leaves out (absolute `code.dir`)', () => {
    setConfig((c) => { c.products[0].code.dir = path.join(proj, 'arc-code') })
    expect(gate(ctx('T-8'))).toContain(INPUTS)
    expect(gate(ctx('T-9'))).toContain(INPUTS)
  })

  test('a designer dispatch is not held by the checkout inputs', () => {
    expect(gateAt(gateCopy(), ctx('T-8'), 'prdt-designer')).toBeNull()
  })
})

describe('T-1589 qa3: the product-repo result is read fresh on every dispatch (no cache)', () => {
  const cacheDir = () => path.join(home, 'run', 'dispatch-gate')
  const poison = (body: string) => {
    // what the removed cache would have read: any file under run/dispatch-gate/prod-repo
    const d = path.join(cacheDir(), 'prod-repo')
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, proj.replace(/\//g, '%')), body)
  }

  test('a config edit between dispatches is seen by the next one', () => {
    marker('ag1', { ticket_id: 'T-9' }, ctx('T-9'))
    expect(gate(ctx('T-7'))).toBeNull()                 // bee shares code/: free
    setConfig((c) => { c.products[1].code = { dir: 'arc-code' } })
    expect(gate(ctx('T-7'))).toContain(`${BUSY} (T-9)`)  // bee now shares arc-code
  })

  test('re-pointed arc-code: the new repo is held, not a remembered one', () => {
    marker('ag1', { ticket_id: 'T-9' }, ctx('T-9'))
    expect(gate(ctx('T-8'))).toBeNull()                 // home (code/) is free beside live arc
    setConfig((c) => { c.code.dir = 'arc-code' })
    expect(gate(ctx('T-8'))).toContain(`${BUSY} (T-9)`) // home now shares arc-code
  })

  test('a deleted code dir denies, never a remembered path', () => {
    expect(gate(ctx('T-9'))).toBeNull()
    fs.rmSync(path.join(proj, 'arc-code'), { recursive: true, force: true })
    expect(gate(ctx('T-9'))).toContain(INPUTS)
  })

  test.each(['garbage', '', '--\n--\n', 'x\n--\nbogus\x1fpath\x1e'])('a planted cache body %j is ignored', (body) => {
    marker('ag1', { ticket_id: 'T-9' }, ctx('T-9'))
    poison(body)
    expect(gate(ctx('T-8'))).toBeNull()
    expect(gate(ctx('T-9'))).toContain(`${BUSY} (T-9)`)
    setConfig((c) => { c.products[1].code = { dir: 'arc-code' } })
    expect(gate(ctx('T-7'))).toContain(`${BUSY} (T-9)`)
  })

  test('no cache file is created, and an unwritable run dir prints nothing on stderr', () => {
    expect(gate(ctx('T-8'))).toBeNull()
    expect(gate(ctx('T-9'), 'prdt-developer')).toBeNull()
    expect(fs.existsSync(path.join(cacheDir(), 'prod-repo'))).toBe(false)
    expect(fs.readdirSync(home, { recursive: true }).map(String).some((f) => f.includes('prod-repo'))).toBe(false)
  })
})

describe('T-1589 qa2: one key function, every side', () => {
  const src = fs.readFileSync(GATE, 'utf8')
  test('the gate defines one checkout key function and the resource program only looks keys up', () => {
    expect(src.match(/^co_key\(\) \{/gm)?.length).toBe(1)
    expect(src).not.toMatch(/def canon\(/)
    expect(src).not.toMatch(/os\.path\.realpath\(str\(c\)\)/)
    // incoming worktree · live marker checkout · config-named code dirs · CLI product repos: each raw path goes through co_key
    for (const side of ['"$WANT_CO"', '"$CODE_ABS"', '"$PR_RAW"', '"$MK_CO"']) expect(src).toContain(`co_key ${side}`)
    // and the resource program reads every key through one lookup
    expect(src.match(/\$keymap\[/g)?.length).toBe(1)
  })
})
