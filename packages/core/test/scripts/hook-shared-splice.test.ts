/**
 * T-1815 — readers several hooks carry as copies have ONE source: scripts/hooks/shared/<fragment>.
 * scripts/hooks/shared/splice.py writes each fragment, byte for byte, between its marker lines in every
 * hook (and prdt_cmd part) that holds it. The copies stay in the hooks on purpose (an installed hook is one
 * self-contained file and imports nothing to read them); this file fails on a copy edited by hand, on a
 * region that lost its fragment, and on a fragment that left a hook it belongs in.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const SHARED = path.join(SCRIPTS, 'hooks', 'shared')
const SPLICE = path.join(SHARED, 'splice.py')

/** Where each fragment is spliced: the ticket's copy lists. Moving a reader in or out of a hook edits this. */
const REGIONS: Record<string, string[]> = {
  'bash_front.py': ['hooks/prdt-moment-overrides-gate.sh', 'hooks/prdt-tool-notes.sh'],
  'ctx_reader.py': ['hooks/prdt-playbook-notice.sh', 'hooks/prdt-tool-notes.sh', 'hooks/prdt-wiki-notice.sh', 'hooks/prdt-worktree-guard.sh'],
  'hook_settings.py': ['hooks/prdt-auto-open.sh', 'hooks/prdt-lane-check.sh', 'hooks/prdt-question-check.sh', 'hooks/prdt-user-prompt.sh', 'prdt_cmd/settings.py'],
  'hook_settings.sh': ['hooks/prdt-auto-open.sh', 'hooks/prdt-call-governor.sh', 'hooks/prdt-dispatch-gate.sh', 'hooks/prdt-session-start.sh'],
  'quote_py.sh': ['hooks/prdt-overrides-inject.sh', 'hooks/prdt-project-overrides-inject.sh', 'hooks/prdt-session-start.sh'],
  'session_marker.py': ['hooks/prdt-moment-overrides-gate.sh', 'hooks/prdt-playbook-notice.sh'],
  'session_marker.sh': ['hooks/prdt-moment-overrides-gate.sh', 'hooks/prdt-playbook-notice.sh'],
  'wiki_notice.py': ['hooks/prdt-user-prompt.sh', 'hooks/prdt-wiki-notice.sh', 'prdt_cmd/wiki.py'],
}

const begin = (name: string) =>
  `# ---- shared ${name} (generated from scripts/hooks/shared/${name}: edit there, then run splice.py) ----\n`
const end = (name: string) => `# ---- end shared ${name} ----\n`

function regionOf(src: string, name: string): string | null {
  const s = src.indexOf(begin(name))
  if (s < 0) return null
  const e = src.indexOf(end(name), s)
  return e < 0 ? null : src.slice(s + begin(name).length, e)
}

function sources(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [sub, ext] of [['hooks', '.sh'], ['prdt_cmd', '.py']]) {
    for (const f of fs.readdirSync(path.join(SCRIPTS, sub))) {
      if (f.endsWith(ext)) out[`${sub}/${f}`] = fs.readFileSync(path.join(SCRIPTS, sub, f), 'utf8')
    }
  }
  return out
}

/** A scratch scripts/ tree (hooks/, hooks/shared/, prdt_cmd/) splice.py can rewrite. */
function scratchScripts(): string {
  const root = path.join(tmpDir('hook-splice-'), 'scripts')
  for (const sub of ['hooks', path.join('hooks', 'shared'), 'prdt_cmd']) {
    fs.mkdirSync(path.join(root, sub), { recursive: true })
    for (const f of fs.readdirSync(path.join(SCRIPTS, sub))) {
      const p = path.join(SCRIPTS, sub, f)
      if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(root, sub, f))
    }
  }
  return root
}

const run = (script: string, args: string[]) =>
  spawnSync('python3', ['-I', '-B', script, ...args], { encoding: 'utf8' })

describe('T-1815 shared hook fragments', () => {
  test('every copy equals its fragment (splice.py --check)', () => {
    const r = run(SPLICE, ['--check'])
    expect(r.stdout + r.stderr).toBe('')
    expect(r.status).toBe(0)
  })

  test('each fragment sits in exactly the files listed, and only there', () => {
    const src = sources()
    const frags = fs.readdirSync(SHARED).filter((f) => f !== 'splice.py' && fs.statSync(path.join(SHARED, f)).isFile()).sort()
    expect(frags).toEqual(Object.keys(REGIONS).sort())
    for (const name of frags) {
      const text = fs.readFileSync(path.join(SHARED, name), 'utf8')
      const holders = Object.keys(src).filter((f) => src[f].includes(begin(name))).sort()
      expect(holders, name).toEqual([...REGIONS[name]].sort())
      for (const f of holders) {
        expect(src[f].split(begin(name)).length - 1, `${f} ${name}`).toBe(1)
        expect(regionOf(src[f], name), `${f} ${name}`).toBe(text)
      }
    }
  })

  test('a copy edited by hand: --check names it and fails; a splice run restores the fragment', () => {
    const root = scratchScripts()
    const f = path.join(root, 'hooks', 'prdt-lane-check.sh')
    const orig = fs.readFileSync(f, 'utf8')
    const edited = orig.replace(begin('hook_settings.py'), begin('hook_settings.py') + '# drift\n')
    expect(edited).not.toBe(orig)
    fs.writeFileSync(f, edited)
    const chk = run(path.join(root, 'hooks', 'shared', 'splice.py'), ['--check'])
    expect(chk.status).toBe(1)
    expect(chk.stdout).toBe('stale: hooks/prdt-lane-check.sh\n')
    expect(fs.readFileSync(f, 'utf8')).toBe(edited)   // --check writes nothing
    const fix = run(path.join(root, 'hooks', 'shared', 'splice.py'), [])
    expect(fix.status).toBe(0)
    expect(fix.stdout).toBe('spliced: hooks/prdt-lane-check.sh\n')
    expect(fs.readFileSync(f, 'utf8')).toBe(orig)
  })

  test('a fragment edit reaches every copy', () => {
    const root = scratchScripts()
    const frag = path.join(root, 'hooks', 'shared', 'quote_py.sh')
    fs.writeFileSync(frag, fs.readFileSync(frag, 'utf8') + '# one more line\n')
    const r = run(path.join(root, 'hooks', 'shared', 'splice.py'), [])
    expect(r.status).toBe(0)
    expect(r.stdout.trim().split('\n').sort()).toEqual(REGIONS['quote_py.sh'].map((f) => `spliced: ${f}`).sort())
  })

  test('a region with no end line is refused, nothing written', () => {
    const root = scratchScripts()
    const f = path.join(root, 'hooks', 'prdt-overrides-inject.sh')
    const cut = fs.readFileSync(f, 'utf8').replace(end('quote_py.sh'), '')
    fs.writeFileSync(f, cut)
    const r = run(path.join(root, 'hooks', 'shared', 'splice.py'), [])
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('no end line: quote_py.sh')
    expect(fs.readFileSync(f, 'utf8')).toBe(cut)
  })
})
