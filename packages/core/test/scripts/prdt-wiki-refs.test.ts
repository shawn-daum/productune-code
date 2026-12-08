/**
 * prdt-wiki-refs.test.ts — T-448 `prdt wiki refs`, black-box over the REAL `prdt`
 * CLI (idiom: prdt-wiki-machine-store.test.ts).
 *
 * Why it exists: `[ctx].wiki_refs` was recalled from memory. In T-442 three
 * dispatches went out with an empty array while `machine:fact--qa-cua-vm` ("this
 * machine: window focus / synthetic keys / IME verification runs in the VM") sat
 * one lookup away — QA booted a GUI on the host. The regression test below feeds
 * that dispatch's own `change_meta` and demands the machine page come back.
 *
 * The other three tests pin the properties that keep it usable every dispatch:
 * precision (a word most pages carry drags nothing in), a clean empty return, and
 * the honesty line — the tool matches WORDING, so the class it cannot see has to
 * be stated rather than left for the PO to discover by being burned again.
 *
 * `PRDT_HOME` drives the machine store, so no test reads or writes the real ~/.prdt.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, afterAll } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { fileTemplate } from '../helpers/project-template'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

let sandbox: string
let machineHome: string
let proj: string

function runPrdt(args: string[]): string {
  return execFileSync('python3', [PRDT_CLI, ...args], {
    cwd: proj, env: { ...process.env, PRDT_HOME: machineHome },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
}

/** `prdt wiki refs <json>` → the candidate page names, in rank order. */
function refs(payload: unknown): string[] {
  return runPrdt(['wiki', 'refs', JSON.stringify(payload)])
    .split('\n')
    .filter((l) => l && !l.startsWith(' ') && !l.startsWith('matched on') && !l.startsWith('('))
    .map((l) => l.split(' — ')[0])
}

function writePage(dir: string, name: string, title: string, body: string) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.md`),
    `---\ntitle: ${title}\ntype: ${name.split('--')[0]}\nstatus: live\n---\n${body}\n`)
}
const projectPage = (n: string, t: string, b: string) => writePage(path.join(proj, 'docs', 'wiki'), n, t, b)
const machinePage = (n: string, t: string, b: string) => writePage(path.join(machineHome, 'wiki'), n, t, b)

// T-1584: `prdt init` runs once per file; each test clones the sandbox (proj + PRDT_HOME).
const template = fileTemplate('prdt-wiki-refs-', (root) => {
  const home = path.join(root, 'prdt-home')
  const p = path.join(root, 'proj')
  fs.mkdirSync(path.join(home, 'wiki'), { recursive: true })
  fs.mkdirSync(path.join(p, 'docs', 'prd'), { recursive: true }) // T-1104: legacy fixture (As-Is docs before init)
  execFileSync('python3', [PRDT_CLI, 'init', '--json', '--slug', 'proj', '--yes'], {
    cwd: p, env: { ...process.env, PRDT_HOME: home },
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: subprocessTimeout('cli'),
  })
})

beforeEach(() => {
  sandbox = template.clone()
  machineHome = path.join(sandbox, 'prdt-home')
  proj = path.join(sandbox, 'proj')
})

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true })
})

afterAll(() => template.dispose())

describe.skipIf(!PYTHON3)('prdt wiki refs (T-448)', () => {
  /** The T-442 dispatch, verbatim from the transcript — it shipped `wiki_refs: []`. */
  const T442 = {
    slug: 'electron-runaway-spawn-guard',
    change_meta: {
      files: [
        'code/packages/gui/tests/smoke.spec.ts',
        'code/packages/gui/tests/theme.spec.ts',
        'code/packages/gui/electron/toolchain.ts',
        'code/packages/gui/playwright.config.ts',
      ],
      user_facing: true,
      risk_flags: ['machine-hang', 'test-isolation-violation', 'real-home-mutation', 'uncommitted-diff'],
      stage: 'build',
    },
  }

  test('the T-442 dispatch surfaces the machine page it missed, ahead of project pages', () => {
    machinePage('fact--qa-cua-vm', 'QA CUA VM — isolation env',
      'Window focus, synthetic keys and IME switching run inside the lume VM, never on the host. ' +
      'Isolation was proven end to end with playwright driving Electron in the guest; a host run ' +
      'leaked keystrokes into the real session.')
    projectPage('decision--team-git-rules', 'team git rules',
      'Trunk based development, conventional commits, one worktree per track.')
    projectPage('term--stage', 'stage', 'define, build, ship, retro, idle.')

    const out = runPrdt(['wiki', 'refs', JSON.stringify(T442)])
    expect(out).toMatch(/^machine:fact--qa-cua-vm/)
    // scope is unmistakable — a machine page must never read as a page of this project
    expect(out).toMatch(/\[machine wiki — this machine, any project on it\]/)
    // and the reason is shown, so a wrong hit costs one glance to dismiss
    expect(out).toMatch(/matched: .*(isolation|playwright|electron)/)
    // pages sharing no wording with the change stay out
    expect(out).not.toMatch(/decision--team-git-rules|term--stage/)
  })

  test('a word carried by most pages pulls nothing in, and the list stays short', () => {
    // every page in a prdt wiki says "prdt" and "wiki" — matching on those would
    // return the whole store, which the PO then loads whole or discards whole.
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d', 'learning--e', 'decision--f'])
      projectPage(n, `page ${n}`, 'A prdt wiki page about the prdt project and its wiki.')
    projectPage('fact--hooks', 'hook behavior', 'SessionStart hooks inject additionalContext each turn.')

    const got = refs({ slug: 'prdt-wiki-change', change_meta: { files: ['scripts/prdt'], risk_flags: [] } })
    expect(got).toEqual([])

    const hookRefs = refs({
      slug: 'hook-injection-fix',
      change_meta: { files: ['scripts/hooks/session-start.sh'], risk_flags: ['inject-additionalcontext'] },
    })
    expect(hookRefs).toEqual(['fact--hooks'])
    expect(hookRefs.length).toBeLessThanOrEqual(3)
  })

  test('no matching page returns cleanly — not an error, not a dump', () => {
    projectPage('fact--unrelated', 'unrelated', 'Nothing here concerns the change being dispatched.')
    const out = runPrdt(['wiki', 'refs', JSON.stringify({ files: ['src/zzz/qqq.rs'], risk_flags: [] })])
    expect(out).toMatch(/no candidate/)
    expect(out).not.toMatch(/fact--unrelated/)
    expect(out.trim().split('\n').length).toBe(2)   // the empty line + the honesty line
  })

  test('every run states what it matched on and the class it cannot see', () => {
    machinePage('fact--qa-cua-vm', 'QA CUA VM', 'playwright drives Electron inside the VM for isolation.')
    for (const payload of [T442, { files: ['src/zzz/qqq.rs'], risk_flags: [] }]) {
      const out = runPrdt(['wiki', 'refs', JSON.stringify(payload)])
      expect(out).toMatch(/matched on wording only \(file paths · risk flags · slug\)/)
      expect(out).toMatch(/relevant by concept while sharing no wording/)
    }
  })

  test('the whole [ctx] and the bare change_meta are the same query — no re-typing', () => {
    machinePage('fact--qa-cua-vm', 'QA CUA VM', 'playwright drives Electron inside the VM for isolation.')
    const viaCtx = refs(T442)
    const viaChangeMeta = refs(T442.change_meta)
    expect(viaCtx).toContain('machine:fact--qa-cua-vm')
    expect(viaChangeMeta).toEqual(viaCtx)
  })
})

/** Calls `refs_terms` in-process (SourceFileLoader) — the term derivation is logic, not CLI wiring. */
function refsTerms(changeMeta: unknown): Record<string, number> {
  const script = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", ${JSON.stringify(PRDT_CLI)})
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
print(json.dumps(m.refs_terms(json.loads(sys.argv[1]), None)))
`
  return JSON.parse(execFileSync('python3', ['-c', script, JSON.stringify(changeMeta)], {
    cwd: proj, env: { ...process.env, PRDT_HOME: machineHome }, encoding: 'utf-8',
    timeout: subprocessTimeout('cli'),
  }))
}

describe.skipIf(!PYTHON3)('prdt wiki refs — chunks (T-1723 / T-1703)', () => {
  const chunk = (store: string, page: string, name: string, title: string, body: string, status = 'live') => {
    const dir = path.join(store, page)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${name}.md`)
    fs.writeFileSync(file, `---\ntitle: ${title}\nstatus: ${status}\n---\n${body}\n`)
    return file
  }

  test('a chunk directory is matched chunk by chunk; the path line opens that one chunk alone', () => {
    const wiki = path.join(proj, 'docs', 'wiki')
    const hit = chunk(wiki, 'fact--claude-hooks', 'persist-truncation',
      'additionalContext is truncated per hook command', 'overrides inject: each hook command output is cut separately.')
    chunk(wiki, 'fact--claude-hooks', 'matcher-order', 'matchers run in order', 'PreToolUse matchers fire top to bottom.')
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d']) projectPage(n, n, 'unrelated text')

    const out = runPrdt(['wiki', 'refs', JSON.stringify({
      slug: 'overrides-inject', change_meta: { files: ['scripts/hooks/prdt-overrides-inject.sh'] } })])
    const lines = out.split('\n')
    // ① address — title · size  ② absolute path  ③ matched
    expect(lines[0]).toMatch(/^fact--claude-hooks\/persist-truncation — additionalContext is truncated per hook command · \d+\.\d KB$/)
    const p = lines[1].trim()
    expect(path.isAbsolute(p)).toBe(true)
    expect(fs.realpathSync(p)).toBe(fs.realpathSync(hit))
    expect(fs.readFileSync(p, 'utf8')).not.toMatch(/matchers run in order/)   // one chunk, not the page
    expect(lines[2]).toMatch(/^ {4}matched: .*inject/)
    expect(out).not.toMatch(/matcher-order/)
  })

  test('a machine chunk carries the machine marker and its own path', () => {
    const f = chunk(path.join(machineHome, 'wiki'), 'fact--this-machine-shell-env', 'bash-version',
      'bash here is /bin/bash 3.2.57', 'hook scripts run under bash 3.2 on this machine.')
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d']) projectPage(n, n, 'unrelated text')
    const out = runPrdt(['wiki', 'refs', JSON.stringify({ slug: 'bash-hook', change_meta: { files: ['scripts/hooks/x.sh'] } })])
    expect(out).toMatch(/^machine:fact--this-machine-shell-env\/bash-version — bash here is \/bin\/bash 3\.2\.57 · \d+\.\d KB {3}\[machine wiki — this machine, any project on it\]$/m)
    expect(fs.realpathSync(out.split('\n')[1].trim())).toBe(fs.realpathSync(f))
  })

  test('a superseded chunk is never a candidate', () => {
    const wiki = path.join(proj, 'docs', 'wiki')
    chunk(wiki, 'decision--gate', 'old-rule', 'gate used to deny on stage', 'dispatch gate stage deny', 'superseded')
    chunk(wiki, 'decision--gate', 'new-rule', 'gate denies without dispatch id', 'dispatch gate denies a missing dispatch id')
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d']) projectPage(n, n, 'unrelated text')
    const got = refs({ slug: 'dispatch-gate-stage', change_meta: { files: ['scripts/hooks/prdt-dispatch-gate.sh'] } })
    expect(got).toContain('decision--gate/new-rule')
    expect(got).not.toContain('decision--gate/old-rule')
  })

  test('a superseded page still counts for rarity: it is skipped as a candidate only (T-1723 grill)', () => {
    // 10 pages, cap 3: 'widget' · 'gizmo' sit on 1 live + 3 superseded pages = 4 > 3 → common.
    // Dropping the superseded from the base (7 pages, cap 2, df 1) made them rare.
    projectPage('fact--live', 'live', 'widget gizmo here')
    for (const n of ['fact--s1', 'fact--s2', 'fact--s3']) chunk(path.join(proj, 'docs', 'wiki'), n, 'only', n, 'widget gizmo old', 'superseded')
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d', 'fact--e', 'fact--f']) projectPage(n, n, 'unrelated text')
    const got = refs({ slug: 'widget-gizmo', change_meta: { files: [] } })
    expect(got).toEqual([])
  })

  test('rarity counts pages, not chunks: a split page does not make common words rare (T-1723 slice 5)', () => {
    // slice 4 replay: rows 162 → 521 after the split, so 'the' · 'not' fell under the
    // 30% cap and dragged a 40.9 KB unsplit page into T-608's candidates.
    const wiki = path.join(proj, 'docs', 'wiki')
    for (const n of ['fact--a', 'fact--b', 'fact--c', 'fact--d']) projectPage(n, n, 'the hook does not fire here')
    const hit = chunk(wiki, 'fact--big', 'c00', 'widget gizmo', 'widget gizmo caps at nine.')
    for (let i = 1; i < 20; i++) chunk(wiki, 'fact--big', `c${String(i).padStart(2, '0')}`, `part ${i}`, `filler ${i}`)
    const got = refs({ slug: 'the-not-widget-gizmo', change_meta: { files: [] } })
    expect(got).toEqual(['fact--big/c00'])
    expect(fs.existsSync(hit)).toBe(true)
  })

  test('pages are ranked on their chunks together; a ranked split page hands over only its matching chunks (slice 5)', () => {
    // slice 4 replay, T-608: ranked chunk by chunk, the split spread a page's evidence
    // over chunks and the freed slot went to a 40.9 KB unsplit page.
    const wiki = path.join(proj, 'docs', 'wiki')
    chunk(wiki, 'fact--split', 'c1', 'one', 'alpha here')
    chunk(wiki, 'fact--split', 'c2', 'two', 'bravo here')
    chunk(wiki, 'fact--split', 'c3', 'three', 'charlie here')
    chunk(wiki, 'fact--split', 'c4', 'four', 'nothing related')
    projectPage('fact--whole', 'whole', 'alpha and bravo')
    for (let i = 0; i < 10; i++) projectPage(`fact--f${i}`, `f${i}`, 'unrelated text')
    const got = refs({ slug: 'alpha-bravo-charlie', change_meta: { files: [] } })
    expect(got.slice(0, 3).sort()).toEqual(['fact--split/c1', 'fact--split/c2', 'fact--split/c3'])
    expect(got).not.toContain('fact--split/c4')
    expect(got[3]).toBe('fact--whole')
  })

  test('a wiki store directory in files yields no match term (T-1703: docs/_shared/wiki hit a runbook)', () => {
    for (const store of ['docs/_shared/wiki', 'docs/_shared/wiki/', 'docs/productune/wiki', 'docs/wiki', '~/.prdt/wiki'])
      expect(Object.keys(refsTerms({ files: [store] }))).toEqual([])
    // a page inside a store still yields its own terms — citing that page is relevant
    const t = refsTerms({ files: ['docs/_shared/wiki/fact--claude-hooks.md', 'packages/core/scripts/prdt_cmd/wiki.py'] })
    expect(t).toHaveProperty(['fact--claude-hooks.md'])
    expect(t).toHaveProperty(['prdt_cmd/wiki.py'])
    expect(t).not.toHaveProperty(['docs/_shared/wiki'])
  })

  test('"no candidate" names why: terms too common to count, and a match on one term only (T-1723 PO run)', () => {
    // The PO ran the T-1723 files alone and read "no chunk shares wording" while
    // `refs` sat in 11 pages (one term, under the two-term floor) and `wiki`
    // in 46 of 148 (over the 30% cap). The line now says which of the two it was.
    for (let i = 0; i < 4; i++) projectPage(`fact--w${i}`, `w${i}`, 'the wiki keeps notes')
    projectPage('fact--refs', 'refs', 'the wiki refs command ranks pages')
    const out = runPrdt(['wiki', 'refs', JSON.stringify({ files: ['scripts/prdt_cmd/wiki.py', 'test/prdt-wiki-refs.test.ts'] })])
    const line = out.split('\n').find((l) => l.startsWith('(no candidate'))!
    expect(line).toMatch(/too common to count: [^;)]*\bwiki\b/)
    expect(line).toMatch(/one term only: fact--refs \(refs\)/)
    expect(out.trim().split('\n').length).toBe(2)   // still one line + the honesty line
  })
})
