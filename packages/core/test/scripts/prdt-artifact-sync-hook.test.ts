/**
 * T-1779 — prdt-artifact-sync.sh (PostToolUse Write|Edit|MultiEdit + Bash) keeps
 * docs/<product>/artifacts/manifest.json in step with the files, by `prdt artifacts hook`.
 *  - target naming (Write · Edit · MultiEdit · Bash redirect/tee/cp/mv/…; nested dirs; _shared; other docs paths)
 *    calls `_artifact_hook_targets` directly through SourceFileLoader (one python start for every row);
 *  - the hook script is spawned for argv wiring · exit code · output shape · the 7-file repro;
 *  - scope: only inside a prdt project (find_project_root parity) — a repo with docs/artifacts/ and no
 *    .prdt/po-state.json gets nothing written;
 *  - hand-set fields survive a delete in one call and a recreate in the next (the hook keeps the entry);
 *  - prefilter: only tool_input.file_path / tool_input.command decide; python never starts otherwise
 *    (a stub CLI that records each start);
 *  - concurrency: parallel hooks and `sync` lose no entry; a held lock is skipped after ≤ 1 s.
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
      ['git mv', 'Bash', { command: 'git mv docs/alpha/artifacts/v1.0/a.md docs/alpha/artifacts/v1.0/archive/a.md' }, multi, 'alpha'],
      ['git rm', 'Bash', { command: 'git rm -q docs/beta/artifacts/v1.0/a.md' }, multi, 'beta'],
      ['git -C dir mv (paths read from dir)', 'Bash', { command: 'git -C docs/alpha mv artifacts/v1.0/a.md artifacts/v1.0/b.md' }, multi, 'alpha'],
      ['git -c k=v rm', 'Bash', { command: 'git -c core.x=1 rm docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['git log names nothing', 'Bash', { command: 'git log -- docs/alpha/artifacts/v1.0/a.md' }, multi, ''],
      ['env K=V cp', 'Bash', { command: 'env LANG=C cp /tmp/a.md docs/alpha/artifacts/v1.0/' }, multi, 'alpha'],
      ['env -u NAME rm', 'Bash', { command: 'env -u FOO rm docs/beta/artifacts/v1.0/a.md' }, multi, 'beta'],
      ['env ls names nothing', 'Bash', { command: 'env LANG=C ls docs/alpha/artifacts/v1.0/' }, multi, ''],
      ['sudo cp', 'Bash', { command: 'sudo cp /tmp/a.md docs/alpha/artifacts/v1.0/' }, multi, 'alpha'],
      ['sudo -u user mv', 'Bash', { command: 'sudo -u root mv /tmp/a.md docs/beta/artifacts/v1.0/a.md' }, multi, 'beta'],
      ['sudo env K=V git rm', 'Bash', { command: 'sudo env A=1 git rm docs/alpha/artifacts/v1.0/a.md' }, multi, 'alpha'],
      ['K=V cmd', 'Bash', { command: 'A=1 B=2 cp /tmp/a.md docs/alpha/artifacts/v1.0/' }, multi, 'alpha'],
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

describe('scope — a prdt project only (find_project_root parity)', () => {
  test('no .prdt/po-state.json at the matched root → no target; a nested marker below the real root → no target', () => {
    const bare = path.join(sandbox, 'bare-names')
    fs.mkdirSync(path.join(bare, 'docs', 'artifacts', 'v1'), { recursive: true })
    const dirOnly = path.join(sandbox, 'dir-only-names')
    fs.mkdirSync(path.join(dirOnly, '.prdt'), { recursive: true })   // .prdt/ with no po-state.json
    fs.mkdirSync(path.join(dirOnly, 'docs', 'artifacts', 'v1'), { recursive: true })
    const outer = legacyProject('outer-names')
    const inner = path.join(outer, 'sub')
    fs.mkdirSync(path.join(inner, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(inner, '.prdt', 'po-state.json'), '{}\n')
    fs.mkdirSync(path.join(inner, 'docs', 'artifacts', 'v1'), { recursive: true })
    const rows: Array<[string, string, string]> = [
      ['bare repo', path.join(bare, 'docs/artifacts/v1/r.md'), bare],
      ['.prdt dir without po-state.json', path.join(dirOnly, 'docs/artifacts/v1/r.md'), dirOnly],
      ['inner marker under an outer project', path.join(inner, 'docs/artifacts/v1/r.md'), inner],
    ]
    const py = `
import importlib.machinery, json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
print(json.dumps([[str(r) for r, p in cli._artifact_hook_targets({"tool_name": "Write", "tool_input": {"file_path": f}, "cwd": c})] for (_, f, c) in json.loads(sys.argv[1])]))
`
    const out = JSON.parse(execFileSync('python3', ['-c', py, JSON.stringify(rows)], { encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') }))
    rows.forEach(([label], i) => expect(out[i], label).toEqual([]))
  })

  test('spawned in a non-prdt repo: no manifest written, a foreign manifest untouched, nothing printed', () => {
    const repo = path.join(sandbox, 'not-prdt')
    put(repo, 'docs/artifacts/v1/r.md')
    const r = runHook(payload('Write', { file_path: path.join(repo, 'docs/artifacts/v1/r.md') }, repo), repo)
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
    expect(fs.existsSync(path.join(repo, 'docs', 'artifacts', 'manifest.json'))).toBe(false)
    const foreign = path.join(sandbox, 'not-prdt-foreign')
    put(foreign, 'docs/artifacts/v1/r.md')
    put(foreign, 'docs/artifacts/manifest.json', '{"name":"someone else\'s file"}\n')
    const b = runHook(payload('Bash', { command: 'cp /tmp/x docs/artifacts/v1/r.md' }, foreign), foreign)
    expect([b.status, b.stdout, b.stderr]).toEqual([0, '', ''])
    expect(fs.readFileSync(path.join(foreign, 'docs', 'artifacts', 'manifest.json'), 'utf8')).toBe('{"name":"someone else\'s file"}\n')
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

  test('delete in one call, recreate in the next: ticket · status · note survive; a plain sync still drops', () => {
    const p = project('recreate')
    const rel = 'docs/alpha/artifacts/v0.2/ds.html'
    const f = put(p, rel, '<title>ds</title>')
    runHook(payload('Write', { file_path: f }, p), p)
    const mp = path.join(p, 'docs', 'alpha', 'artifacts', 'manifest.json')
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'))
    Object.assign(m.entries[0], { ticket: 'T-9', status: 'approved', note: 'hand-set' })
    fs.writeFileSync(mp, JSON.stringify(m, null, 2) + '\n')
    const handSet = { ticket: 'T-9', status: 'approved', note: 'hand-set' }
    const entry = () => JSON.parse(fs.readFileSync(mp, 'utf8')).entries.find((e: any) => e.path === 'ds.html')
    // call 1: mv out (rm has the same shape)
    fs.renameSync(f, path.join(p, 'out.html'))
    expect(runHook(payload('Bash', { command: `mv ${rel} out.html` }, p), p)).toMatchObject({ status: 0, stdout: '' })
    expect(entry()).toMatchObject(handSet)   // kept, file gone
    const chk = spawnSync('python3', [cli, 'artifacts', 'check'], { cwd: p, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(chk.stdout).toContain('lists v0.2/ds.html, which is not on disk')   // still visible, never silent
    // an unrelated write in between keeps it too
    const other = put(p, 'docs/alpha/artifacts/v0.2/other.md')
    runHook(payload('Write', { file_path: other }, p), p)
    expect(entry()).toMatchObject(handSet)
    // call 2: move it back
    fs.renameSync(path.join(p, 'out.html'), f)
    expect(runHook(payload('Bash', { command: `mv out.html ${rel}` }, p), p)).toMatchObject({ status: 0, stdout: '' })
    expect(entry()).toMatchObject(handSet)
    // cross-call archive: rm in one call, the file lands in archive/ in the next → carried, archived
    fs.rmSync(f)
    runHook(payload('Bash', { command: `rm ${rel}` }, p), p)
    put(p, 'docs/alpha/artifacts/v0.2/archive/ds.html', '<title>ds</title>')
    runHook(payload('Bash', { command: 'cp /tmp/ds.html docs/alpha/artifacts/v0.2/archive/ds.html' }, p), p)
    const arch = JSON.parse(fs.readFileSync(mp, 'utf8')).entries.find((e: any) => e.path === 'archive/ds.html')
    expect(arch).toMatchObject({ ticket: 'T-9', status: 'archived', note: 'hand-set' })
    expect(entry()).toBeUndefined()
    // plain manual sync: unchanged — a missing file's entry is dropped, with its line
    fs.rmSync(other)
    const s = spawnSync('python3', [cli, 'artifacts', 'sync'], { cwd: p, env: env(), encoding: 'utf8', timeout: subprocessTimeout('cli') })
    expect(s.status).toBe(0)
    expect(s.stdout).toContain('dropped v0.2/other.md — no longer on disk')
    expect(manifest(p)).toEqual(['v0.2/archive/ds.html'])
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

describe('prefilter — only tool_input.file_path / tool_input.command start python', () => {
  // A stub CLI at <dir>/bin/prdt (the hook's first candidate) appends one line per start; the hook
  // copy at <dir>/hooks/h.sh. No line = python never started.
  test('every payload class: started or not', () => {
    const dir = path.join(sandbox, 'stub')
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true })
    const mark = path.join(dir, 'starts.log')
    fs.writeFileSync(path.join(dir, 'bin', 'prdt'), `import os, sys\nsys.stdin.read()\nopen(os.environ["STUB_MARK"], "a").write("start\\n")\n`)
    const h = path.join(dir, 'hooks', 'h.sh')
    fs.copyFileSync(HOOK_SRC, h)
    const cwd = path.join(sandbox, 'stub-cwd')
    fs.mkdirSync(cwd, { recursive: true })
    const big = (n: number) => 'mentions docs/alpha/artifacts/v1.0/x.md and "quotes" \\ back\n'.repeat(Math.ceil(n / 58)).slice(0, n)
    const art = '/p/docs/alpha/artifacts/v1.0/a.md'
    const tk = '/p/docs/alpha/tickets/v1.18/T-1.md'
    const raw = (obj: Record<string, unknown>) => JSON.stringify({ hook_event_name: 'PostToolUse', cwd, ...obj })
    const rows: Array<[string, string, boolean]> = [
      ['Write artifacts', payload('Write', { file_path: art, content: 'x' }, cwd), true],
      ['Edit artifacts', payload('Edit', { file_path: art, old_string: 'a', new_string: 'b' }, cwd), true],
      ['MultiEdit artifacts', payload('MultiEdit', { file_path: art, edits: [] }, cwd), true],
      ['Edit ticket whose text names artifacts/', payload('Edit', { file_path: tk, old_string: 'see docs/alpha/artifacts/v1.0/a.md', new_string: 'artifacts/' }, cwd), false],
      ['Write 200 KB non-artifacts naming artifacts/', payload('Write', { file_path: tk, content: big(200_000) }, cwd), false],
      ['Write 2 MB non-artifacts naming artifacts/', payload('Write', { file_path: tk, content: big(2_000_000) }, cwd), false],
      ['tool_response names artifacts/', raw({ tool_name: 'Write', tool_input: { file_path: tk, content: 'x' }, tool_response: { filePath: art, content: big(5000) } }), false],
      ['content BEFORE file_path, 200 KB, artifacts (slow path)', raw({ tool_name: 'Write', tool_input: { content: big(200_000), file_path: art } }), true],
      ['content BEFORE file_path, 200 KB, ticket (slow path)', raw({ tool_name: 'Write', tool_input: { content: big(200_000), file_path: tk } }), false],
      ['escaped slash in file_path', payload('Write', { file_path: art }, cwd).replace(/\//g, '\\/'), true],
      ['Bash ls artifacts', payload('Bash', { command: 'ls docs/x/artifacts/v0.2' }, cwd), false],
      ['Bash cat | grep artifacts', payload('Bash', { command: 'cat docs/x/artifacts/v0.2/a.md | grep y 2>/dev/null' }, cwd), false],
      ['Bash ls >/dev/null 2>&1', payload('Bash', { command: 'ls docs/x/artifacts/ > /dev/null 2>&1' }, cwd), false],
      ['Bash rm', payload('Bash', { command: 'rm docs/x/artifacts/v0.2/a.md' }, cwd), true],
      ['Bash git mv', payload('Bash', { command: 'git mv docs/x/artifacts/v0.2/a.md docs/x/artifacts/v0.2/archive/a.md' }, cwd), true],
      ['Bash sudo cp', payload('Bash', { command: 'sudo cp a docs/x/artifacts/v0.2/' }, cwd), true],
      ['Bash /bin/mv', payload('Bash', { command: '/bin/mv a docs/x/artifacts/v0.2/' }, cwd), true],
      ['Bash heredoc redirect', payload('Bash', { command: "cat > docs/x/artifacts/v0.2/a.md <<'EOF'\n# t\nEOF" }, cwd), true],
      ['Bash after a newline', payload('Bash', { command: 'ls\nrm docs/x/artifacts/v0.2/a.md' }, cwd), true],
      ['Bash stdout names artifacts/, command does not', raw({ tool_name: 'Bash', tool_input: { command: 'rm -f /tmp/x' }, tool_response: { stdout: big(3000) } }), false],
      ['Bash command over 4 KiB, artifacts write at the end (slow path)', payload('Bash', { command: `echo ${'y'.repeat(5000)}; rm docs/x/artifacts/v0.2/a.md` }, cwd), true],
      ['Read tool', payload('Read', { file_path: art }, cwd), false],
      ['empty stdin', '', false],
    ]
    const got = rows.map(([, pl]) => {
      fs.rmSync(mark, { force: true })
      const r = spawnSync('bash', [h], { input: pl, cwd, env: { ...env(), STUB_MARK: mark }, encoding: 'utf8', timeout: subprocessTimeout('cli') })
      expect(r.status).toBe(0)
      return fs.existsSync(mark)
    })
    expect(Object.fromEntries(rows.map(([label], i) => [label, got[i]]))).toEqual(Object.fromEntries(rows.map(([label, , want]) => [label, want])))
  }, 60_000)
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

  test('a held artifacts lock: the hook waits ≤ 1 s, then exits quietly; the next write catches up', async () => {
    const p = project('locked')
    const f = put(p, 'docs/alpha/artifacts/v1.0/a.md')
    const dir = path.join(p, 'docs', 'alpha', 'artifacts')
    const holder = spawn('python3', ['-c', `
import fcntl, os, sys, time
fd = os.open(sys.argv[1], os.O_RDONLY); fcntl.flock(fd, fcntl.LOCK_EX)
print("held", flush=True); time.sleep(8)
`, dir], { stdio: ['ignore', 'pipe', 'inherit'] })
    let holderDone = false
    const holderExit = new Promise<void>((res) => holder.on('close', () => { holderDone = true; res() }))
    await new Promise<void>((res) => holder.stdout!.once('data', () => res()))
    // the wait itself, timed inside python (no interpreter start in the number)
    const py = `
import importlib.machinery, contextlib, io, json, sys, time
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
cli = importlib.machinery.SourceFileLoader("prdt_cli_m", ${JSON.stringify(path.join(SCRIPTS, 'prdt_cli.py'))}).load_module()
sys.stdin = io.StringIO(sys.argv[1]); buf = io.StringIO(); t0 = time.monotonic()
with contextlib.redirect_stdout(buf):
    cli.artifacts_hook()
print(json.dumps({"ms": (time.monotonic() - t0) * 1000, "out": buf.getvalue()}))
`
    const direct = JSON.parse(execFileSync('python3', ['-c', py, payload('Write', { file_path: f }, p)], { cwd: p, encoding: 'utf8', env: env(), timeout: subprocessTimeout('cli') }))
    expect(direct.out).toBe('')
    expect(direct.ms).toBeGreaterThanOrEqual(950)
    expect(direct.ms).toBeLessThan(1500)
    // the spawned hook: exit 0, silent, returned while the lock was still held
    const t0 = Date.now()
    const r = await new Promise<{ code: number; out: string }>((resolve) => {
      const c = spawn('bash', [hook], { cwd: p, env: env(), stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      c.stdout!.on('data', (d) => { out += d })
      c.on('close', (code) => resolve({ code: code ?? -1, out }))
      c.stdin.end(payload('Write', { file_path: f }, p))
    })
    expect(holderDone).toBe(false)
    expect(r).toEqual({ code: 0, out: '' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(950)
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(false)
    holder.kill()
    await holderExit
    expect(runHook(payload('Write', { file_path: f }, p), p).status).toBe(0)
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
