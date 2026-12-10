/**
 * T-1779 — prdt-artifact-sync.sh (PostToolUse Write|Edit|MultiEdit + Bash) keeps
 * docs/<product>/artifacts/manifest.json in step with the files, by `prdt artifacts hook`.
 *  - target naming (Write · Edit · MultiEdit · Bash redirect/tee/cp/mv/…; nested dirs; _shared; other docs paths)
 *    calls `_artifact_hook_targets` directly through SourceFileLoader (one python start for every row);
 *  - the hook script is spawned for argv wiring · exit code · output shape · the 7-file repro;
 *  - concurrency: parallel hooks and `sync` lose no entry.
 * Every subprocess runs with a sandbox HOME + PRDT_HOME and an explicit cwd.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { test, expect, describe, beforeAll } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const HOOK_SRC = path.join(SCRIPTS, 'hooks', 'prdt-artifact-sync.sh')

let sandbox: string
let home: string
let prdtHome: string
let hook: string
let cli: string

function env(): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', PRDT_LANG: 'en' }
}

/** A scratch project in the product layout: docs/_shared + docs/<product>/{prd,tickets}. */
function project(name: string, products = ['alpha']): string {
  const p = path.join(sandbox, name)
  fs.mkdirSync(path.join(p, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(p, '.prdt', 'po-state.json'), '{}\n')
  fs.writeFileSync(path.join(p, '.prdt', 'config.json'), JSON.stringify({ slug: products[0], products: products.slice(1).map((n) => ({ name: n })) }))
  fs.mkdirSync(path.join(p, 'docs', '_shared', 'artifacts', 'v1.0'), { recursive: true })
  for (const pr of products) {
    fs.mkdirSync(path.join(p, 'docs', pr, 'prd'), { recursive: true })
    fs.mkdirSync(path.join(p, 'docs', pr, 'tickets'), { recursive: true })
  }
  return p
}

function legacyProject(name: string): string {
  const p = path.join(sandbox, name)
  fs.mkdirSync(path.join(p, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(p, '.prdt', 'po-state.json'), '{}\n')
  fs.mkdirSync(path.join(p, 'docs', 'artifacts', 'v1.0'), { recursive: true })
  return p
}

function put(p: string, rel: string, body = '# x\n'): string {
  const f = path.join(p, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, body)
  return f
}

function manifest(p: string, product = 'alpha'): string[] {
  const mp = path.join(p, 'docs', product, 'artifacts', 'manifest.json')
  if (!fs.existsSync(mp)) return []
  return JSON.parse(fs.readFileSync(mp, 'utf8')).entries.map((e: any) => `${e.bucket}/${e.path}`)
}

const payload = (tool: string, input: Record<string, unknown>, cwd: string) =>
  JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input, cwd })

function runHook(pl: string, cwd: string) {
  return spawnSync('bash', [hook], { input: pl, cwd, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
}

beforeAll(() => {
  sandbox = tmpDir('prdt-t1779-')
  home = path.join(sandbox, 'home')
  prdtHome = path.join(home, '.prdt')
  fs.mkdirSync(path.join(prdtHome, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(prdtHome, 'hooks'), { recursive: true })
  cli = path.join(prdtHome, 'bin', 'prdt')
  copyPrdtCli(path.join(SCRIPTS, 'prdt'), cli)
  fs.copyFileSync(path.join(SCRIPTS, 'prdt-messages.json'), path.join(prdtHome, 'bin', 'prdt-messages.json'))
  fs.chmodSync(cli, 0o755)
  hook = path.join(prdtHome, 'hooks', 'prdt-artifact-sync.sh')
  fs.copyFileSync(HOOK_SRC, hook)
  fs.chmodSync(hook, 0o755)
})

describe('target naming — _artifact_hook_targets, every input class', () => {
  test('Write · Edit · MultiEdit · Bash shapes → (root, product); anything else → nothing', () => {
    const multi = project('names', ['alpha', 'beta'])
    const legacy = legacyProject('names-legacy')
    const d = (rel: string) => path.join(multi, rel)
    const rows: Array<[string, string, Record<string, unknown>, string, string | null]> = [
      // [label, tool, input, cwd, want product ('' = none expected, 'LEGACY' = legacy None)]
      ['Write', 'Write', { file_path: d('docs/alpha/artifacts/v1.0/a.md') }, multi, 'alpha'],
      ['Edit', 'Edit', { file_path: d('docs/beta/artifacts/v1.0/a.md') }, multi, 'beta'],
      ['MultiEdit', 'MultiEdit', { file_path: d('docs/alpha/artifacts/v1.0/archive/x/a.md') }, multi, 'alpha'],
      ['nested version dir', 'Write', { file_path: d('docs/alpha/artifacts/line/v1.2/a.html') }, multi, 'alpha'],
      ['non-artifacts docs path', 'Write', { file_path: d('docs/alpha/tickets/v1.0/T-1.md') }, multi, ''],
      ['_shared artifacts: no product folder', 'Write', { file_path: d('docs/_shared/artifacts/v1.0/a.md') }, multi, ''],
      ['unknown product folder', 'Write', { file_path: d('docs/gamma/artifacts/v1.0/a.md') }, multi, ''],
      ['legacy path in a product layout', 'Write', { file_path: d('docs/artifacts/v1.0/a.md') }, multi, ''],
      ['legacy layout', 'Write', { file_path: path.join(legacy, 'docs/artifacts/v1.0/a.md') }, legacy, 'LEGACY'],
      ['redirect >', 'Bash', { command: 'echo hi > docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['redirect >> absolute', 'Bash', { command: `cat x >> ${d('docs/beta/artifacts/v1.0/a.md')}` }, multi, 'beta'],
      ['heredoc', 'Bash', { command: "cat > docs/alpha/artifacts/v1.0/a.md <<'EOF'\n# t\nEOF" }, multi, 'alpha'],
      ['tee', 'Bash', { command: 'echo hi | tee docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['cp', 'Bash', { command: 'cp /tmp/a.md docs/alpha/artifacts/v1.0/' }, multi, 'alpha'],
      ['mv into', 'Bash', { command: 'mv /tmp/a.md docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['mv archive', 'Bash', { command: 'mv docs/alpha/artifacts/v1.0/a.md docs/alpha/artifacts/v1.0/archive/a.md' }, multi, 'alpha'],
      ['chained after cd-less &&', 'Bash', { command: 'ls && cp a.md docs/beta/artifacts/v1.0/' }, multi, 'beta'],
      ['dd of=', 'Bash', { command: 'dd if=/tmp/a of=docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['sed -i', 'Bash', { command: "sed -i '' 's/a/b/' docs/alpha/artifacts/v1.0/a.md" }, multi, 'alpha'],
      ['rm', 'Bash', { command: 'rm docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['quoted path', 'Bash', { command: 'cp a.md "docs/alpha/artifacts/v1.0/a b.md"' }, multi, 'alpha'],
      ['read-only cat', 'Bash', { command: 'cat docs/alpha/artifacts/v1.0/a.md' }, multi, ''],
      ['read-only grep | head', 'Bash', { command: 'grep x docs/alpha/artifacts/v1.0/a.md | head' }, multi, ''],
      ['write elsewhere', 'Bash', { command: 'echo hi > docs/alpha/prd/PRD.md' }, multi, ''],
      ['2>&1 to /dev/null names nothing', 'Bash', { command: 'ls docs/alpha/artifacts/ > /dev/null 2>&1' }, multi, ''],
      ['unbalanced quote falls back, still names', 'Bash', { command: 'cp a "docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
    ]
    const py = `
import importlib.machinery, json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
rows = json.loads(sys.argv[1])
print(json.dumps([[ (str(r), p) for r, p in cli._artifact_hook_targets({"tool_name": t, "tool_input": i, "cwd": c}) ] for (_, t, i, c, _w) in rows]))
`
    const out = JSON.parse(execFileSync('python3', ['-c', py, JSON.stringify(rows)], { encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') })) as Array<Array<[string, string | null]>>
    rows.forEach(([label, , , , want], i) => {
      const root = want === 'LEGACY' ? legacy : multi
      const expected = want === '' ? [] : [[fs.realpathSync(root), want === 'LEGACY' ? null : want]]
      expect(out[i].map(([r, p]) => [fs.realpathSync(r), p]), label).toEqual(expected)
    })
  })
})

describe('prdt-artifact-sync.sh — spawned', () => {
  test('repro: 7 files written with no sync → all 7 in manifest.json and in the viewer data', () => {
    const p = project('repro')
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `docs/alpha/artifacts/v0.2/${n}.html`)
    put(p, 'docs/alpha/artifacts/v0.2/ds.html')
    expect(runHook(payload('Write', { file_path: path.join(p, 'docs/alpha/artifacts/v0.2/ds.html') }, p), p).status).toBe(0)
    expect(manifest(p)).toEqual(['v0.2/ds.html'])
    for (const n of names) put(p, n)
    // ONE hook call after the last write (the manifest is derived from disk, never from the call's own file)
    const r = runHook(payload('Write', { file_path: path.join(p, names[6]) }, p), p)
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
    expect(manifest(p)).toEqual(['v0.2/a.html', 'v0.2/b.html', 'v0.2/c.html', 'v0.2/d.html', 'v0.2/e.html', 'v0.2/f.html', 'v0.2/g.html', 'v0.2/ds.html'].sort())
    // the viewer's own anchor lookup (what `prdt viewer <path>` links through) finds every one: manifest membership
    const py = `
import importlib.machinery, json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
print(json.dumps([cli.viewer_anchor(sys.argv[1], t) for t in json.loads(sys.argv[2])]))
`
    const anchors = JSON.parse(execFileSync('python3', ['-c', py, p, JSON.stringify(names.map((n) => path.join(p, n)))], { encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') }))
    expect(anchors.every((a: unknown) => typeof a === 'string' && a.length > 0)).toBe(true)
    const chk = spawnSync('python3', [cli, 'artifacts', 'check'], { cwd: p, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(chk.stdout).toContain('0 finding(s)')
    expect(chk.status).toBe(0)
  })

  test('a Bash cp into the dir syncs; a non-artifacts Write does nothing, silently', () => {
    const p = project('bash')
    put(p, 'docs/alpha/artifacts/v1.0/a.md')
    const r = runHook(payload('Bash', { command: 'cp /tmp/a.md docs/alpha/artifacts/v1.0/' }, p), p)
    expect([r.status, r.stdout]).toEqual([0, ''])
    expect(manifest(p)).toEqual(['v1.0/a.md'])
    const before = fs.readdirSync(path.join(p, 'docs', 'alpha'))
    put(p, 'docs/alpha/prd/PRD.md')
    const n = runHook(payload('Write', { file_path: path.join(p, 'docs/alpha/prd/PRD.md') }, p), p)
    expect([n.status, n.stdout, n.stderr]).toEqual([0, '', ''])
    expect(fs.readdirSync(path.join(p, 'docs', 'alpha'))).toEqual(before.concat([]).sort())
  })

  test('idempotent: a second call rewrites nothing; hand-set fields survive', () => {
    const p = project('idem')
    const f = put(p, 'docs/alpha/artifacts/v1.0/a.md')
    runHook(payload('Write', { file_path: f }, p), p)
    const mp = path.join(p, 'docs', 'alpha', 'artifacts', 'manifest.json')
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'))
    m.entries[0].note = 'kept'
    fs.writeFileSync(mp, JSON.stringify(m, null, 2) + '\n')
    put(p, 'docs/alpha/artifacts/v1.0/b.md')
    runHook(payload('Write', { file_path: path.join(p, 'docs/alpha/artifacts/v1.0/b.md') }, p), p)
    const once = fs.readFileSync(mp, 'utf8')
    const t1 = fs.statSync(mp).mtimeMs
    runHook(payload('Write', { file_path: path.join(p, 'docs/alpha/artifacts/v1.0/b.md') }, p), p)
    const after = JSON.parse(once).entries
    expect(after.map((e: any) => e.path)).toEqual(['a.md', 'b.md'])
    expect(after[0].note).toBe('kept')
    expect(fs.readFileSync(mp, 'utf8')).toBe(once)
    expect(fs.statSync(mp).mtimeMs).toBe(t1)   // already current: no rewrite
  })

  test('_shared artifacts and an unregistered product: exit 0, no manifest created, silent', () => {
    const p = project('shared')
    const f = put(p, 'docs/_shared/artifacts/v1.0/a.md')
    const r = runHook(payload('Write', { file_path: f }, p), p)
    expect([r.status, r.stdout]).toEqual([0, ''])
    expect(fs.existsSync(path.join(p, 'docs', '_shared', 'artifacts', 'manifest.json'))).toBe(false)
    expect(fs.existsSync(path.join(p, 'docs', 'alpha', 'artifacts', 'manifest.json'))).toBe(false)
  })

  test('legacy layout: docs/artifacts/** syncs the one manifest', () => {
    const p = legacyProject('legacy-hook')
    const f = put(p, 'docs/artifacts/v1.0/a.md')
    expect(runHook(payload('Write', { file_path: f }, p), p).status).toBe(0)
    const m = JSON.parse(fs.readFileSync(path.join(p, 'docs', 'artifacts', 'manifest.json'), 'utf8'))
    expect(m.entries.map((e: any) => e.path)).toEqual(['a.md'])
  })

  test('a refused sync never blocks: exit 0, ONE short additionalContext line, manifest untouched', () => {
    const p = project('refuse')
    const f = put(p, 'docs/alpha/artifacts/v1.0/a.md')
    put(p, 'docs/alpha/artifacts/manifest.json', '{not json')
    const r = runHook(payload('Write', { file_path: f }, p), p)
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse')
    expect(out.hookSpecificOutput.additionalContext.split('\n').length).toBe(1)
    expect(out.hookSpecificOutput.additionalContext).toContain('sync refused')
    expect(fs.readFileSync(path.join(p, 'docs', 'alpha', 'artifacts', 'manifest.json'), 'utf8')).toBe('{not json')
  })

  test('garbage stdin and a missing CLI fail open', () => {
    const p = project('open')
    expect(runHook('not json artifacts/', p)).toMatchObject({ status: 0, stdout: '' })
    expect(runHook('', p)).toMatchObject({ status: 0, stdout: '' })
    const lone = path.join(sandbox, 'lone', 'hooks')
    fs.mkdirSync(lone, { recursive: true })
    fs.copyFileSync(HOOK_SRC, path.join(lone, 'h.sh'))
    const r = spawnSync('bash', [path.join(lone, 'h.sh')], {
      input: payload('Write', { file_path: path.join(p, 'docs/alpha/artifacts/v1.0/a.md') }, p), cwd: p,
      env: { ...env(), PRDT_HOME: path.join(sandbox, 'no-such-home') }, encoding: 'utf8',
    })
    expect(r.status).toBe(0)
  })
})

describe('concurrency — no lost entry', () => {
  test('N hooks at once, each after its own write, then the manifest lists every file', async () => {
    const p = project('race')
    const N = 12
    const runs: Promise<number>[] = []
    for (let i = 0; i < N; i++) {
      const f = put(p, `docs/alpha/artifacts/v1.0/f${String(i).padStart(2, '0')}.md`)
      runs.push(new Promise((resolve) => {
        const c = spawn('bash', [hook], { cwd: p, env: env(), stdio: ['pipe', 'ignore', 'ignore'] })
        c.on('close', (code) => resolve(code ?? -1))
        c.stdin.end(payload('Write', { file_path: f }, p))
      }))
    }
    expect(await Promise.all(runs)).toEqual(Array(N).fill(0))
    expect(manifest(p)).toEqual(Array.from({ length: N }, (_, i) => `v1.0/f${String(i).padStart(2, '0')}.md`))
  }, 60_000)

  test('the sync waits for a held artifacts lock and then runs (the lock is the dir flock, shared with `sync`)', async () => {
    const p = project('locked')
    const f = put(p, 'docs/alpha/artifacts/v1.0/a.md')
    const dir = path.join(p, 'docs', 'alpha', 'artifacts')
    const holder = spawn('python3', ['-c', `
import fcntl, os, sys, time
fd = os.open(sys.argv[1], os.O_RDONLY); fcntl.flock(fd, fcntl.LOCK_EX)
print("held", flush=True); time.sleep(1.2)
`, dir], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise<void>((res) => holder.stdout!.once('data', () => res()))
    const t0 = Date.now()
    const done = new Promise<number>((resolve) => {
      const c = spawn('bash', [hook], { cwd: p, env: env(), stdio: ['pipe', 'ignore', 'ignore'] })
      c.on('close', (code) => resolve(code ?? -1))
      c.stdin.end(payload('Write', { file_path: f }, p))
    })
    await new Promise((r) => setTimeout(r, 500))
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(false)   // still waiting on the holder
    expect(await done).toBe(0)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900)
    expect(manifest(p)).toEqual(['v1.0/a.md'])
  }, 30_000)

  test('writer + hook interleaved: a file landing while a sync scans is picked up by that file\'s own hook', async () => {
    const p = project('race2')
    const total = 8
    const runs: Promise<number>[] = []
    for (let i = 0; i < total; i++) {
      runs.push(new Promise((resolve) => {
        const f = path.join(p, `docs/alpha/artifacts/v1.0/w${i}.md`)
        setTimeout(() => {
          put(p, `docs/alpha/artifacts/v1.0/w${i}.md`)
          const c = spawn('bash', [hook], { cwd: p, env: env(), stdio: ['pipe', 'ignore', 'ignore'] })
          c.on('close', (code) => resolve(code ?? -1))
          c.stdin.end(payload('Write', { file_path: f }, p))
        }, i * 15)
      }))
    }
    const plain = spawnSync('python3', [cli, 'artifacts', 'sync'], { cwd: p, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(plain.status).toBe(0)
    await Promise.all(runs)
    expect(manifest(p)).toEqual(Array.from({ length: total }, (_, i) => `v1.0/w${i}.md`))
  }, 60_000)
})
