/**
 * T-608 — the installed copy records which commit it came from; an uncommitted-tree install is
 * never an accident; `prdt doctor` states the origin; a worker cannot run the installer.
 *
 * Negative/positive pairs throughout (machine:fact--discipline-editing): each refusal has the
 * sibling run that passes, so a pass proves the gate discriminates. Everything runs against a
 * throwaway git payload and a sandboxed HOME / PRDT_HOME / CLAUDE_DIR.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync, spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { hasJq } from '../helpers/install-fixture'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

vi.setConfig({ testTimeout: subprocessTimeout('doctor'), hookTimeout: subprocessTimeout('doctor') })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const GIT = ['-c', 'user.name=t', '-c', 'user.email=t@t']

let template: string
let roots: string[] = []

beforeAll(() => {
  if (!hasJq()) return
  template = fs.realpathSync(tmpDir('install-origin-tpl-'))
  for (const entry of ['discipline', 'agents', 'scripts', 'doctrine.md'])
    execFileSync('cp', ['-R', path.join(CORE_ROOT, entry), path.join(template, entry)])
  execFileSync('git', ['init', '-q', template])
  execFileSync('git', ['-C', template, ...GIT, 'add', '-A'])
  execFileSync('git', ['-C', template, ...GIT, 'commit', '-qm', 'payload'])
})
afterAll(() => { if (template) fs.rmSync(template, { recursive: true, force: true }) })
afterEach(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); roots = [] })

interface Sb { payload: string; home: string; prdtHome: string; claudeDir: string }
function sandbox(git = true): Sb {
  const sb = fs.realpathSync(tmpDir('install-origin-'))
  roots.push(sb)
  const payload = path.join(sb, 'payload')
  fs.cpSync(template, payload, { recursive: true })
  if (!git) fs.rmSync(path.join(payload, '.git'), { recursive: true, force: true })
  const s = { payload, home: path.join(sb, 'home'), prdtHome: path.join(sb, 'prdt'), claudeDir: path.join(sb, 'claude') }
  for (const d of [s.home, s.prdtHome, s.claudeDir]) fs.mkdirSync(d, { recursive: true })
  return s
}
function install(sb: Sb, args: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync('bash', [path.join(sb.payload, 'scripts', 'install.sh'), '--no-statusline', ...args], {
    env: { ...process.env, HOME: sb.home, PRDT_HOME: sb.prdtHome, CLAUDE_DIR: sb.claudeDir, PRDT_INSTALL_ALLOW_UNCOMMITTED: '', ...env }, encoding: 'utf8',
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const origin = (sb: Sb) => Object.fromEntries(
  fs.readFileSync(path.join(sb.prdtHome, 'install-origin'), 'utf8').trim().split('\n').map((l) => l.split('=') as [string, string]))
const head = (sb: Sb) => execFileSync('git', ['-C', sb.payload, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const dirty = (sb: Sb) => fs.appendFileSync(path.join(sb.payload, 'doctrine.md'), '\nuncommitted\n')

describe.skipIf(!hasJq())('T-608 install.sh records its origin commit', () => {
  test('clean tree: installs, records commit + dirty=false', () => {
    const sb = sandbox()
    const r = install(sb)
    expect(r.status, r.stderr).toBe(0)
    expect(origin(sb)).toMatchObject({ commit: head(sb), dirty: 'false', changed_files: '0', tag: '' })
    expect(origin(sb).ahead).toBeUndefined()   // T-1731: no tag → no ahead key
  })

  // T-1731: the distance from the nearest tag is recorded beside it; no tag → no `ahead` key
  test('tagged history: records ahead = commits after the nearest tag (0 on the tag itself)', () => {
    const onTag = sandbox()
    execFileSync('git', ['-C', onTag.payload, ...GIT, 'tag', 'v9.0'])
    const r0 = install(onTag)
    expect(r0.status, r0.stderr).toBe(0)
    expect(origin(onTag)).toMatchObject({ tag: 'v9.0', ahead: '0' })
    expect(r0.stdout).toContain(`7) install-origin: ${head(onTag).slice(0, 8)} (v9.0) — clean tree`)
    const after = sandbox()   // a fresh payload: an install leaves untracked files in the one it ran from
    execFileSync('git', ['-C', after.payload, ...GIT, 'tag', 'v9.0'])
    for (const i of [1, 2]) execFileSync('git', ['-C', after.payload, ...GIT, 'commit', '-q', '--allow-empty', '-m', `c${i}`])
    const r = install(after)
    expect(r.status, r.stderr).toBe(0)
    expect(origin(after)).toMatchObject({ commit: head(after), tag: 'v9.0', ahead: '2', dirty: 'false' })
    expect(r.stdout).toContain(`7) install-origin: ${head(after).slice(0, 8)} (2 commit(s) after v9.0) — clean tree`)
  })

  test('uncommitted tree: refused before anything is written (the accident case)', () => {
    const sb = sandbox()
    dirty(sb)
    const r = install(sb)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/refused, nothing written/)
    expect(r.stderr).toMatch(/--allow-uncommitted/)
    expect(fs.existsSync(path.join(sb.prdtHome, 'install-origin'))).toBe(false)
    expect(fs.existsSync(path.join(sb.prdtHome, 'hooks'))).toBe(false)
    expect(fs.existsSync(path.join(sb.claudeDir, 'settings.json'))).toBe(false)
  })

  test('uncommitted tree on purpose (flag or env): installs and the record says dirty=true', () => {
    for (const how of [{ args: ['--allow-uncommitted'], env: {} }, { args: [], env: { PRDT_INSTALL_ALLOW_UNCOMMITTED: '1' } }]) {
      const sb = sandbox()
      dirty(sb)
      const r = install(sb, how.args, how.env)
      expect(r.status, r.stderr).toBe(0)
      expect(origin(sb)).toMatchObject({ commit: head(sb), dirty: 'true', changed_files: '1' })
      expect(r.stdout).toMatch(/uncommitted .*dirty=true/)
    }
  })

  test('a tree outside git records commit=none (and is not refused)', () => {
    const sb = sandbox(false)
    const r = install(sb)
    expect(r.status, r.stderr).toBe(0)
    expect(origin(sb).commit).toBe('none')
  })

  test('a refused re-install leaves the previous record alone', () => {
    const sb = sandbox()
    expect(install(sb).status).toBe(0)
    const before = fs.readFileSync(path.join(sb.prdtHome, 'install-origin'), 'utf8')
    dirty(sb)
    expect(install(sb).status).toBe(1)
    expect(fs.readFileSync(path.join(sb.prdtHome, 'install-origin'), 'utf8')).toBe(before)
  })
})

/** The doctor check functions, called directly against a PRDT_HOME holding a hand-written record. */
function doctorCall(prdtHome: string, repo: string | null): { warnings: string[]; line: string | null } {
  if (repo) fs.writeFileSync(path.join(prdtHome, 'prdt.env'), `PRDT_REPO=${repo}\n`)
  const code = `
import importlib.machinery, importlib.util, sys, json
l = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1]); s = importlib.util.spec_from_loader("prdt_mod", l)
m = importlib.util.module_from_spec(s); l.exec_module(m)
print(json.dumps({"warnings": (lambda w: list(getattr(w, "lines", w)))(m.install_origin_warnings()), "line": m.install_origin_line()}))`
  const r = spawnSync('python3', ['-I', '-c', code, PRDT_CLI], { env: { ...process.env, PRDT_HOME: prdtHome }, encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

describe('T-608 doctor states the installed copy\'s origin', () => {
  function home(record: string | null): string {
    const h = fs.realpathSync(tmpDir('install-origin-doc-'))
    roots.push(h)
    if (record !== null) fs.writeFileSync(path.join(h, 'install-origin'), record)
    return h
  }
  function repoAt(): { dir: string; sha: string } {
    const dir = fs.realpathSync(tmpDir('install-origin-repo-'))
    roots.push(dir)
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['-C', dir, ...GIT, 'commit', '-q', '--allow-empty', '-m', 'c'])
    return { dir, sha: execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }
  }

  test('clean + same as the repo: one info line, no warning', () => {
    const { dir, sha } = repoAt()
    const r = doctorCall(home(`commit=${sha}\ntag=v1.17\ndirty=false\nchanged_files=0\n`), dir)
    expect(r.warnings).toEqual([])
    expect(r.line).toBe(`doctor: install: 설치본은 커밋 ${sha.slice(0, 8)} 에서 왔고 저장소와 같아요`)
  })

  // T-1731: a build past its tag names the distance; ahead=0 or no key keeps the plain line
  test('clean, ahead of its tag: the line names the tag and the commit count; ahead=0 does not', () => {
    const { dir, sha } = repoAt()
    const c = sha.slice(0, 8)
    expect(doctorCall(home(`commit=${sha}\ntag=v1.17\nahead=30\ndirty=false\nchanged_files=0\n`), dir).line)
      .toBe(`doctor: install: 설치본은 커밋 ${c} (v1.17 뒤 커밋 30개) 에서 왔고 저장소와 같아요`)
    expect(doctorCall(home(`commit=${sha}\ntag=v1.17\nahead=0\ndirty=false\nchanged_files=0\n`), dir).line)
      .toBe(`doctor: install: 설치본은 커밋 ${c} 에서 왔고 저장소와 같아요`)
  })

  test('behind, ahead of its tag: the distance sits beside the installed commit', () => {
    const { dir, sha } = repoAt()
    execFileSync('git', ['-C', dir, ...GIT, 'commit', '-q', '--allow-empty', '-m', 'd'])
    const r = doctorCall(home(`commit=${sha}\ntag=v1.17\nahead=30\ndirty=false\nchanged_files=0\n`), dir)
    expect(r.warnings).toEqual([])
    expect(r.line).toMatch(new RegExp(`커밋 ${sha.slice(0, 8)} \\(v1\\.17 뒤 커밋 30개\\) 에서 왔고 저장소는 [0-9a-f]{8} 예요`))
  })

  test('clean but the repo moved on: info line naming both, still no warning', () => {
    const { dir, sha } = repoAt()
    execFileSync('git', ['-C', dir, ...GIT, 'commit', '-q', '--allow-empty', '-m', 'd'])
    const r = doctorCall(home(`commit=${sha}\ndirty=false\nchanged_files=0\n`), dir)
    expect(r.warnings).toEqual([])
    expect(r.line).toMatch(/저장소는 [0-9a-f]{8} 예요/)
  })

  test('dirty install: a warning (counted), naming the base commit and the changed-file count', () => {
    const { dir, sha } = repoAt()
    const r = doctorCall(home(`commit=${sha}\ndirty=true\nchanged_files=3\n`), dir)
    expect(r.line).toBeNull()
    expect(r.warnings).toEqual([`doctor: install: 설치본이 커밋하지 않은 작업 트리에서 왔어요 (기준 커밋 ${sha.slice(0, 8)} + 바뀐 파일 3개). 커밋한 뒤 다시 설치하세요.`])
  })

  // T-1731: dirty + past its tag names the distance; ahead=0 · no key · no tag keep the plain dirty line
  test('dirty, ahead of its tag: the warning names tag distance; ahead=0, no key, no tag stay plain', () => {
    const { dir, sha } = repoAt()
    const c = sha.slice(0, 8)
    expect(doctorCall(home(`commit=${sha}\ntag=v1.17\nahead=4\ndirty=true\nchanged_files=3\n`), dir).warnings)
      .toEqual([`doctor: install: 설치본이 커밋하지 않은 작업 트리에서 왔어요 (기준 커밋 ${c}, v1.17 뒤 커밋 4개 + 바뀐 파일 3개). 커밋한 뒤 다시 설치하세요.`])
    const plain = [`doctor: install: 설치본이 커밋하지 않은 작업 트리에서 왔어요 (기준 커밋 ${c} + 바뀐 파일 3개). 커밋한 뒤 다시 설치하세요.`]
    for (const rec of [`tag=v1.17\nahead=0\n`, `tag=v1.17\n`, `tag=\nahead=4\n`])
      expect(doctorCall(home(`commit=${sha}\n${rec}dirty=true\nchanged_files=3\n`), dir).warnings).toEqual(plain)
  })

  test('commit=none is a counted warning; a missing record is an advisory line (printed, 0 violations) — never silent', () => {
    expect(doctorCall(home('commit=none\n'), null).warnings[0]).toMatch(/git 저장소가 아닌 트리/)
    expect(doctorCall(home(null), null).warnings[0]).toMatch(/출처 기록\(install-origin\)이 없어요/)
    const rec = (m: string) => `import importlib.machinery as a, importlib.util as u, sys; l=a.SourceFileLoader('p',sys.argv[1]); s=u.spec_from_loader('p',l); m=u.module_from_spec(s); l.exec_module(m); ${m}`
    const h = home(null)
    const r = spawnSync('python3', ['-I', '-c', rec("r=m.doctor_record('install origin', m.FAMILY_DE, m.install_origin_warnings()); print(r['violations'], len(r['warnings']))"), PRDT_CLI], { env: { ...process.env, PRDT_HOME: h }, encoding: 'utf8' })
    expect(r.stdout.trim()).toBe('0 1')
  })
})

describe('T-608 a worker cannot run the installer', () => {
  const real = '/real/home'
  function guard(command: string, who: { type?: string; id?: string | null } = {}, env: Record<string, string> = {}) {
    const ev: Record<string, unknown> = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/tmp', tool_input: { command } }
    if (who.type !== '-') { ev.agent_type = who.type ?? 'prdt-developer'; ev.agent_id = who.id ?? 'agent-w' }
    const r = spawnSync('bash', [HOOK], {
      input: JSON.stringify(ev), encoding: 'utf8', env: { ...process.env, PRDT_HOME: real + '/.prdt', HOME: real, ...env },
    })
    expect(r.status).toBe(0)
    return r.stdout
  }
  const isDeny = (out: string) => out !== '' && JSON.parse(out).hookSpecificOutput.permissionDecision === 'deny'

  test.each([
    'bash code/packages/core/scripts/install.sh',
    'cd code/packages/core/scripts && ./install.sh --statusline',
    'sh /x/packages/core/scripts/prdt-install.sh',
    'prdt update',
    'env PRDT_HOME=/real/home/.prdt bash /x/packages/core/scripts/install.sh',
  ])('denied for a developer worker: %s', (cmd) => {
    const out = guard(cmd)
    expect(isDeny(out)).toBe(true)
    expect(JSON.parse(out).hookSpecificOutput.permissionDecisionReason).toMatch(/T-608/)
  })

  test('T-1807: another product\'s install.sh and a `bash -n` check pass; the prdt installer stays denied', () => {
    const scratch = fs.realpathSync(tmpDir('prdt-t1807-'))
    try {
      fs.writeFileSync(path.join(scratch, 'install.sh'), 'echo hi\n')
      const g = (cmd: string, type = 'prdt-developer') => {
        const ev = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: scratch, agent_type: type, agent_id: 'agent-w', tool_input: { command: cmd } }
        return spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', env: { ...process.env, PRDT_HOME: real + '/.prdt', HOME: real } }).stdout
      }
      for (const c of ['bash ./install.sh', 'bash -n install.sh', './install.sh', 'sh install.sh --flag']) expect(g(c), c).toBe('')
      const core = path.join(scratch, 'code', 'packages', 'core', 'scripts')
      fs.mkdirSync(core, { recursive: true })
      fs.writeFileSync(path.join(core, 'install.sh'), 'echo hi\n')
      for (const c of [`bash ${core}/install.sh`, `cd ${core} && bash ./install.sh`, `cd ${core} && ./install.sh`]) {
        expect(isDeny(g(c)), c).toBe(true)
        expect(isDeny(g(c, 'prdt-qa')), c).toBe(true)
      }
    } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
  })

  test('T-1807 QA: a copy or link of packages/core is the prdt installer; another product\'s install.sh passes', () => {
    const dir = fs.realpathSync(tmpDir('prdt-t1807-copy-'))
    try {
      const ev = (cmd: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: dir, agent_type: 'prdt-developer', agent_id: 'agent-w', tool_input: { command: cmd } })
      const g = (cmd: string) => spawnSync('bash', [HOOK], { input: JSON.stringify(ev(cmd)), encoding: 'utf8', env: { ...process.env, PRDT_HOME: real + '/.prdt', HOME: real } }).stdout
      // same command: the copy / link does not exist yet
      expect(isDeny(g(`cp -R ${CORE_ROOT} ${dir}/pc2 && bash ${dir}/pc2/scripts/install.sh`))).toBe(true)
      expect(isDeny(g(`ln -s ${CORE_ROOT} ${dir}/pc && bash ${dir}/pc/scripts/install.sh`))).toBe(true)
      // two calls: the copy (core layout) and the link exist
      for (const d of ['discipline', 'scripts/hooks']) fs.mkdirSync(path.join(dir, 'pc2', d), { recursive: true })
      fs.writeFileSync(path.join(dir, 'pc2', 'scripts', 'install.sh'), 'echo hi\n')
      fs.symlinkSync(CORE_ROOT, path.join(dir, 'pc'))
      for (const c of [`bash ${dir}/pc2/scripts/install.sh`, `cd ${dir}/pc2/scripts && ./install.sh`, `bash ${dir}/pc/scripts/install.sh`,
        `bash ${dir}/nope/install.sh`, `bash ${dir}/prdt-install.sh`]) expect(isDeny(g(c)), c).toBe(true)
      // another product: an existing install.sh outside a prdt core layout
      fs.writeFileSync(path.join(dir, 'install.sh'), 'echo hi\n')
      for (const c of ['bash ./install.sh', 'bash -n install.sh', `bash -n ${dir}/pc2/scripts/install.sh`]) expect(g(c), c).toBe('')
      // reverse check: the relaxed shape still meets the runtime-mirror guard
      expect(isDeny(g(`bash ./install.sh > ${real}/.prdt/hooks/x`))).toBe(true)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('denied for a QA worker too', () => {
    expect(isDeny(guard('bash /x/packages/core/scripts/install.sh', { type: 'prdt-qa' }))).toBe(true)
  })

  test.each([
    ['a scratch PRDT_HOME (installer tests)', 'PRDT_HOME=/scratch/.prdt HOME=/scratch bash code/packages/core/scripts/install.sh'],
    ['reading the script', 'cat code/packages/core/scripts/install.sh'],
    ['editing nothing install-shaped', 'git status'],
    ['prdt doctor', 'prdt doctor'],
  ])('silent for a worker: %s', (_n, cmd) => {
    expect(guard(cmd)).toBe('')
  })

  test('silent for the main session (the PO installs)', () => {
    expect(guard('bash code/packages/core/scripts/install.sh', { type: '-' })).toBe('')
  })
})
