/**
 * prdt-reuse-one-pass.test.ts — T-1526 (v1.16.4 review R1–R3): same outputs, one pass.
 *   R1  run/prior-tickets/<session>.json has ONE writer (`_prior_seen_save` → `state_write`).
 *   R2  `effect_scopes` reads the code repo (and the meta repo) with ONE git log for all ids, and gives each id
 *       the scope its own per-ticket run gave.
 *   R3  `compute_schedule` reads each ticket file from disk once per call; the rows are the ones an uncached run gives.
 * Python harnesses import the sibling modules directly (the CLI's body is importable; `main()` is guarded).
 */
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { prdtSource } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE, 'scripts')
const PY = spawnSync('python3', ['--version']).status === 0

let sb: string
const env = () => ({ ...process.env, HOME: path.join(sb, 'home'), PRDT_HOME: path.join(sb, 'home', '.prdt'),
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, env: env(), encoding: 'utf-8' }).trim()
function put(base: string, rel: string, body: string) {
  const p = path.join(base, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
function py(code: string, cwd: string): any {
  const out = execFileSync('python3', ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(SCRIPTS)})\n${code}`], { cwd, env: env(), encoding: 'utf-8',
    timeout: subprocessTimeout('cli') })
  return JSON.parse(out.trim().split('\n').pop()!)
}
const ticket = (id: string, fm: Record<string, string> = {}) =>
  ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, `type: ${fm.type ?? 'impl'}`, `status: ${fm.status ?? 'open'}`,
    `assignee: ${fm.assignee ?? 'developer'}`, ...(fm.prd_item ? [`prd_item: ${fm.prd_item}`] : []),
    ...(fm.deps ? [`deps: ${fm.deps}`] : []), 'created: 2026-09-28', '---', '', '## problem', '', 'x', '',
    '## acceptance', '', '- x', ''].join('\n')

beforeAll(() => { sb = fs.realpathSync(tmpDir('reuse-1526-')); fs.mkdirSync(path.join(sb, 'home')) })
afterAll(() => fs.rmSync(sb, { recursive: true, force: true }))

test('R1: no second writer of the prior-tickets record', () => {
  const src = prdtSource(path.join(SCRIPTS, 'prdt'))
  expect(src).not.toMatch(/atomic_write_text\(seen_p/)
  const writers = src.split('\n').filter(l => /state_write\(prdt_home\(\), seen_p/.test(l))
  expect(writers).toHaveLength(1)
})

describe.skipIf(!PY)('R2 effect_scopes', () => {
  test('one code-repo log for N ids; each id gets its own scope', () => {
    const root = path.join(sb, 'r2'); const code = path.join(root, 'code')
    put(root, '.prdt/config.json', '{"slug":"p","code":{"dir":"code"}}\n')
    fs.mkdirSync(code, { recursive: true })
    git(code, ['init', '-q', '-b', 'dev'])
    const c = (subject: string, f: string) => { put(code, f, subject); git(code, ['add', '-A']); git(code, ['commit', '-q', '-m', subject]) }
    c('feat: a (T-101)', 'packages/core/scripts/hooks/a.sh')
    c('docs: b (T-102)', 'packages/core/discipline/b.md')
    c('fix: only src (T-103)', 'src/x.ts')
    c('refactor: c (T-104)', 'packages/core/scripts/hooks/c.sh')   // refactor never counts
    c('feat: both (T-101, T-102)', 'packages/core/agents/z.md')
    const r = py(`
import json, prdt_cli as c
calls = []
real = c._effect_git
def spy(args, cwd):
    calls.append(args[2:4] if args[:1] == ['-C'] else args[:2]); return real(args, cwd)
c._effect_git = spy
ids = ['T-101', 'T-102', 'T-103', 'T-104', 'T-105']
got = c.effect_scopes(${JSON.stringify(root)}, ids)
logs = [a for a in calls if a[:1] == ['log']]
single = {t: c.effect_scope(${JSON.stringify(root)}, t) for t in ids}
print(json.dumps({'got': {t: [v[0], v[2]] for t, v in got.items()}, 'logs': len(logs),
                  'same': all(got[t] == single[t] for t in ids)}))
`, root)
    expect(r.logs).toBe(1)
    expect(r.same).toBe(true)
    expect(r.got['T-101'][0]).toEqual(['agent stub', 'hook'].sort((a, b) => ['discipline', 'agent stub', 'hook', 'hook text', 'override'].indexOf(a) - ['discipline', 'agent stub', 'hook', 'hook text', 'override'].indexOf(b)))
    expect(r.got['T-102'][0]).toEqual(['discipline', 'agent stub'])
    expect(r.got['T-103'][0]).toEqual([])
    expect(r.got['T-104'][0]).toEqual([])
    expect(r.got['T-105'][0]).toEqual([])
  })
})

describe.skipIf(!PY)('T-1642 effect check parses each CLI text once', () => {
  test('_effect_tag_strings is memoized by source; equal texts add nothing; verdicts as an uncached parse', () => {
    const r = py(`
import json, ast, prdt_cli as c
calls = []
real = ast.parse
ast.parse = lambda s, *a, **k: (calls.append(1), real(s, *a, **k))[1]
a = 'x = "[prdt one]"\\ndef f():\\n    """[prdt doc]"""\\n'
b = a + 'y = "[prdt two]"\\n'
v1 = [c._effect_tag_net_added(a, b), c._effect_tag_net_added(b, a), c._effect_tag_net_added(a, a)]
n1 = len(calls)
v2 = [c._effect_tag_net_added(a, b), c._effect_tag_net_added(b, a)]
print(json.dumps({'v1': v1, 'v2': v2, 'first': n1, 'again': len(calls) - n1,
                  'strings': c._effect_tag_strings(b)}))
`, sb)
    expect(r.v1).toEqual([true, false, false])
    expect(r.v2).toEqual([true, false])
    expect(r.first).toBe(2)      // a and b parsed once each; a vs a never parsed
    expect(r.again).toBe(0)
    expect(r.strings).toEqual({ '[prdt one]': 1, '[prdt two]': 1 })   // the docstring is not printed text
  })
})

describe.skipIf(!PY)('R3 compute_schedule reads', () => {
  test('each ticket file once per call, rows as an uncached run', () => {
    const root = path.join(sb, 'r3')
    put(root, '.prdt/config.json', '{"slug":"p"}\n')
    put(root, '.prdt/po-state.json', '{"version":"v0.2","stage":"build"}\n')
    put(root, 'docs/prd/PRD.md', '# PRD\n\n## v0.2 — r\n\n#### alpha — a\n\nx\n')
    const t = (v: string, id: string, fm: Record<string, string> = {}) => put(root, `docs/tickets/${v}/${id}.md`, ticket(id, fm))
    t('v0.2', 'T-001'); t('v0.2', 'T-002', { deps: '[T-001]', prd_item: 'v0.2#alpha' }); t('v0.2', 'T-003', { type: 'decision', assignee: 'user' })
    t('v0.2', 'T-004', { deps: '[T-002]' }); t('v0.1', 'T-005', { status: 'done' })
    t('v0.1.1', 'T-006', { type: 'ops', deps: '[T-004]', prd_item: 'v0.2#alpha' })   // a 「먼저」 slice record (reads fm of the record and its deps)
    const r = py(`
import json, collections, pathlib, prdt_lanes as L
reads = collections.Counter(); real = pathlib.Path.read_text
def spy(self, *a, **k):
    if self.name.startswith('T-') and self.suffix == '.md': reads[self.name] += 1
    return real(self, *a, **k)
pathlib.Path.read_text = spy
root = ${JSON.stringify(root)}
cached = L.compute_schedule(root)
once = dict(reads); reads.clear()
plain = L._compute_schedule(root, None, None)    # no scope: the old per-use reads
print(json.dumps({'max': max(once.values()), 'n': len(once), 'plain_max': max(reads.values()),
                  'same': json.dumps(cached, sort_keys=True) == json.dumps(plain, sort_keys=True),
                  'rows': len(cached['rows'])}))
`, root)
    expect(r.n).toBeGreaterThanOrEqual(6)
    expect(r.rows).toBeGreaterThan(0)
    expect(r.max).toBe(1)
    expect(r.plain_max).toBeGreaterThan(1)   // the harness would have caught the old behavior
    expect(r.same).toBe(true)
  })
})
