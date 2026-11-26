/**
 * T-1445 B5 / B6: two copies stay on purpose because their reader must work without the
 * other module (hook with no prdt_lanes on its path, statusline fallback when the `_pl` import
 * fails). This pins them equal so a one-sided edit fails here.
 */
import path from 'path'
import fs from 'fs'
import { test, expect } from 'vitest'
import { prdtSource } from '../helpers/copy-prdt'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const read = (...p: string[]) => fs.readFileSync(path.join(SCRIPTS, ...p), 'utf8')

test('B6: RIDER_STAGE_DOMAIN is the same tuple in prdt_cli.py and prdt-user-prompt.sh', () => {
  const re = /^RIDER_STAGE_DOMAIN = (\(.*\))$/m
  const cli = prdtSource(path.join(SCRIPTS, 'prdt')).match(re)  // T-1585: the body with its prdt_cmd parts inlined
  const hook = read('hooks', 'prdt-user-prompt.sh').match(re)
  expect(cli).not.toBeNull()
  expect(hook?.[1]).toBe(cli?.[1])
})

test('B5: statusline stage_of_type fallback names the same type sets as prdt_lanes.stage_of_type', () => {
  const lanes = read('prdt_lanes.py')
  const sets = (src: string) => [...src.matchAll(/\(("[a-z]+", "[a-z]+")\)/g)].map((m) => m[1])
  const define = lanes.match(/^STAGE_DEFINE_TYPES = \((.*)\)$/m)?.[1]
  const ship = lanes.match(/^STAGE_SHIP_TYPES = \((.*)\)$/m)?.[1]
  const fn = read('statusline-prdt.sh').match(/def stage_of_type\(t\):\n([\s\S]*?)\n\n\n/)?.[1] ?? ''
  expect(define).toBeDefined()
  expect(ship).toBeDefined()
  expect(fn).toContain(`t in (${define})`)
  expect(fn).toContain(`t in (${ship})`)
  expect(sets(fn).length).toBe(2)
})

/**
 * T-1630 (T-1445 B4): `turn_key`, the track-boundary check and the prefixed ticket-id regex
 * are copies on purpose. The hooks are bash, python heredocs, jq and awk bodies that each run
 * fail-open with no shared module on their path (only some load prdt_lanes / prdt_safe_fs, and
 * only by optional import), so one definition cannot reach them all. These tests pin every copy.
 */
import { spawnSync } from 'child_process'
import { tmpDir } from '../helpers/tmp-dir'

const HOOK_DIR = path.join(SCRIPTS, 'hooks')
const hookFiles = fs.readdirSync(HOOK_DIR).filter((f) => f.endsWith('.sh')).sort()
const sources: Record<string, string> = {}
for (const f of hookFiles) sources[`hooks/${f}`] = read('hooks', f)
sources['prdt_lanes.py'] = read('prdt_lanes.py')

const PREFIX_CLASS = '[BCDFGHJKLMNPQRSTVWXYZ]'
const PREFIX_RE = /\[BCDFGHJKLMNPQRSTVWXYZ\](\{1,8\}|\+)?/g

test('T-1630 track-boundary: python copies are the same condition (question-check adds only its cross_tracks guard)', () => {
  const re = /if \((not cross_tracks and )?os\.path\.isfile\(os\.path\.join\(d, "\.git"\)\) and os\.path\.basename\(os\.path\.dirname\(d\)\) == "tracks"\n\s+and re\.match\((r"[^"\n]+"), os\.path\.basename\(d\)\)\):/g
  const found: Record<string, string[]> = {}
  for (const [f, src] of Object.entries(sources)) {
    const ms = [...src.matchAll(re)]
    if (ms.length) found[f] = ms.map((m) => `${m[1] ? 'cross_tracks ' : ''}${m[2]}`)
  }
  const canon = 'r"\\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\\Z"'
  expect(Object.keys(found)).toEqual([
    'hooks/prdt-inbox-inject.sh', 'hooks/prdt-lane-check.sh', 'hooks/prdt-message-display-autolink.sh',
    'hooks/prdt-post-dispatch.sh', 'hooks/prdt-question-check.sh', 'hooks/prdt-return-check.sh',
    'hooks/prdt-user-prompt.sh',
  ])
  for (const [f, vals] of Object.entries(found)) {
    expect(vals, f).toEqual([f.endsWith('prdt-question-check.sh') ? `cross_tracks ${canon}` : canon])
  }
})

test('T-1630 track-boundary: bash copies are the same test', () => {
  const canon = '[[ "${d##*/}" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}$ ]] && { hit=""; break; }'
  const files = Object.entries(sources).filter(([, s]) => s.includes('[ "$(basename "$(dirname "$d")")" = "tracks" ]'))
  expect(files.map(([f]) => f)).toEqual([
    'hooks/prdt-auto-open.sh', 'hooks/prdt-project-overrides-inject.sh', 'hooks/prdt-session-start.sh',
  ])
  for (const [f, s] of files) expect(s, f).toContain(canon)
})

/** Every spelling of the T-<PREFIX>-<n> id shape in hooks + prdt_lanes.py, pinned per file. */
const ID_SHAPE_RE = /T-\(\?:(?:PATCH-\|)?\[BCDFGHJKLMNPQRSTVWXYZ\]\{1,8\}-\)\?(?:\[0-9\]|\\d)(?:\{1,\d\}|\+)|T-\(\[BCDFGHJKLMNPQRSTVWXYZ\]\{1,8\}-\)\?\[0-9\]\+?(?:\{1,\d\})?/g

test('T-1630 prefix class: every prefix class is the same letters; only the pinned shapes use another quantifier', () => {
  const bad: string[] = []
  for (const [f, s] of Object.entries(sources)) {
    for (const m of s.matchAll(PREFIX_RE)) {
      if (m[0] !== `${PREFIX_CLASS}{1,8}` && !(f === 'hooks/prdt-dispatch-gate.sh' && m[0] === `${PREFIX_CLASS}+`)) bad.push(`${f}: ${m[0]}`)
    }
  }
  // dispatch-gate's awk copy (`[...]+`, a ticket-list scorer) is the one pinned looser quantifier.
  expect(bad).toEqual([])
  expect(sources['hooks/prdt-dispatch-gate.sh'].match(/\[BCDFGHJKLMNPQRSTVWXYZ\]\+/g)?.length).toBe(1)
})

test('T-1630 prefix class: id-shape copies per file are pinned (a new or edited shape fails here)', () => {
  const got: Record<string, string[]> = {}
  for (const [f, s] of Object.entries(sources)) {
    const shapes = [...s.matchAll(ID_SHAPE_RE)].map((m) => m[0])
    if (shapes.length) got[f] = [...new Set(shapes)].sort()
  }
  const anchored5 = 'T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}'
  const free6 = 'T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\\d{1,6}'
  const bash5 = 'T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}'
  const bashAny = 'T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+'
  const dAny = 'T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\\d+'
  const want: Record<string, string[]> = {
    'hooks/prdt-auto-open.sh': [bash5],
    'hooks/prdt-dispatch-gate.sh': [anchored5, bashAny, 'T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+'],
    'hooks/prdt-inbox-inject.sh': [anchored5],
    'hooks/prdt-lane-check.sh': [anchored5],
    'hooks/prdt-message-display-autolink.sh': [anchored5, dAny, 'T-(?:PATCH-|[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\\d{1,6}'],
    'hooks/prdt-post-dispatch.sh': [anchored5],
    'hooks/prdt-project-overrides-inject.sh': [bash5],
    'hooks/prdt-question-check.sh': [anchored5],
    'hooks/prdt-return-check.sh': [anchored5, free6].sort(),
    'hooks/prdt-session-start.sh': [bash5],
    'hooks/prdt-user-prompt.sh': [anchored5],
    'prdt_lanes.py': [dAny, free6],
  }
  for (const k of Object.keys(want)) want[k] = [...want[k]].sort()
  expect(got).toEqual(want)
})

const TURN_KEY_PY = `
import hashlib, json, os, sys
src = open(sys.argv[1]).read().split("# ---- python ----\\n", 1)[1]
src = src[src.index("def turn_key"):]
body = src[:src.index("\\n\\n\\ndef ")]
ns = {"os": os, "json": json, "hashlib": hashlib, "TAIL_MAX": 2 * 1024 * 1024}
if "_is_prompt_record(" in body:
    p = open(sys.argv[1]).read().split("# ---- python ----\\n", 1)[1]
    p = p[p.index("def _is_prompt_record"):]
    exec(p[:p.index("\\n\\n\\ndef ")], ns)
exec(body, ns)
print(json.dumps(ns["turn_key"](json.loads(sys.argv[2]))))
`

test('T-1630 turn_key: lane-check and question-check copies return the same key for the same event', () => {
  const d = tmpDir('prdt-t1630-')
  try {
    const user = JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: 'hello' } })
    const toolResult = JSON.stringify({ type: 'user', isSidechain: false, message: { content: [{ type: 'tool_result' }] } })
    const side = JSON.stringify({ type: 'user', isSidechain: true, message: { content: 'sub' } })
    const tp = path.join(d, 't.jsonl')
    fs.writeFileSync(tp, [user, toolResult, side].join('\n') + '\n')
    const empty = path.join(d, 'e.jsonl')
    fs.writeFileSync(empty, toolResult + '\n')
    const events = [
      { prompt_id: 'abc' },
      { transcript_path: tp },
      { transcript_path: empty },
      { transcript_path: path.join(d, 'missing.jsonl') },
      {},
    ]
    for (const ev of events) {
      const outs = ['prdt-lane-check.sh', 'prdt-question-check.sh'].map((h) => {
        const r = spawnSync('python3', ['-I', '-c', TURN_KEY_PY, path.join(HOOK_DIR, h), JSON.stringify(ev)], { encoding: 'utf8' })
        expect(r.status, r.stderr).toBe(0)
        return r.stdout.trim()
      })
      expect(outs[0], JSON.stringify(ev)).toBe(outs[1])
    }
    const keyed = spawnSync('python3', ['-I', '-c', TURN_KEY_PY, path.join(HOOK_DIR, 'prdt-lane-check.sh'), JSON.stringify(events[1])], { encoding: 'utf8' })
    expect(keyed.stdout.trim()).toMatch(/^"t:[0-9a-f]{16}"$/)
  } finally {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

test('T-1630 turn_key: the copies differ only in the transcript tail window (lane-check 2 MB, question-check TAIL_MAX)', () => {
  const norm = (src: string, tail: string) => {
    const body = src.slice(src.indexOf('def turn_key')).split('\n\n\ndef ')[0]
    return body.replace(tail, 'TAIL').replace(/\n\s+"""[\s\S]*?"""/, '')
      .replace(/if isinstance\(rec, dict\) and _is_prompt_record\(rec\):/, 'PROMPT')
      .replace(/if not \(isinstance\(rec, dict\) and rec\.get\("type"\) == "user" and rec\.get\("isSidechain"\) is False\):\n\s+continue\n\s+msg = [\s\S]*?if \(isinstance\(c, str\)[\s\S]*?"text" for b in c\)\):/, 'PROMPT')
  }
  const lane = norm(sources['hooks/prdt-lane-check.sh'], '2 * 1024 * 1024')
  const q = norm(sources['hooks/prdt-question-check.sh'], 'TAIL_MAX')
  expect(lane).toBe(q)
})
