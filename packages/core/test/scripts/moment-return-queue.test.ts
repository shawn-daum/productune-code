/**
 * T-1554 (T-1207 M4) — the return-queue (one writer: return-check; the reader is M3's renderer).
 *
 * SubagentStop (prdt-return-check.sh) writes the returning worker's facts to
 * $PRDT_HOME/run/moments/<sid>/return-queue — only while moments/return.md is
 * installed, never printing; only the 32 bound (and a resumed worker's own re-entry) removes entries. Real hook runs, sandboxed PRDT_HOME, events
 * shaped like the measured payloads (see return-check-inbox-append and
 * post-dispatch-dispatch-marker tests).
 *
 * The guard: with no moment file, stdout AND side effects (the set of files left
 * in PRDT_HOME and the project's .prdt/) are identical to the hooks at BASE_REF.
 */

import { execFileSync, spawn, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOKS = path.join(CORE_ROOT, 'scripts', 'hooks')
const RETURN_CHECK = path.join(HOOKS, 'prdt-return-check.sh')
const POST_DISPATCH = path.join(HOOKS, 'prdt-post-dispatch.sh')
const BASE_REF = 'bcdb4229'
const PY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-0001-abcd'

let sb: string, root: string, home: string, parent: string

function mk(withMoment: boolean): void {
  sb = fs.realpathSync(tmpDir('rq-'))
  root = path.join(sb, 'proj')
  home = path.join(sb, 'home')
  fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(root, '.prdt', 'po-state.json'), '{"stage":"build"}')
  fs.mkdirSync(home, { recursive: true })
  if (withMoment) {
    fs.mkdirSync(path.join(home, 'discipline', 'moments'), { recursive: true })
    fs.writeFileSync(path.join(home, 'discipline', 'moments', 'return.md'), '---\nmoment: return\n---\n## Think\n- x\n')
  }
  parent = path.join(sb, 'sess.jsonl')
  fs.writeFileSync(parent, '')
}

function worker(aid: string, handedBack = false): void {
  const dir = path.join(sb, 'sess', 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  const rows = [JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify({ slug: 'T-7', dispatch_id: 'd-1' })}\n\ndo it` } })]
  if (handedBack) {
    rows.push(JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'SubagentHandback', id: 'tu1' }] } }))
    rows.push(JSON.stringify({ toolUseResult: { success: true }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1' }] } }))
  }
  fs.writeFileSync(path.join(dir, `agent-${aid}.jsonl`), rows.join('\n') + '\n')
}

const good = JSON.stringify({ persona: 'developer', task: 't', summary: 's', confidence: 0.9 })
const stopEv = (aid: string, last: string, refire = false, sid: string | null = SID) => ({
  hook_event_name: 'SubagentStop', agent_id: aid, agent_type: 'prdt-developer', cwd: root,
  ...(sid ? { session_id: sid } : {}), transcript_path: parent, last_assistant_message: last, stop_hook_active: refire,
})
const agentEv = (aid: string, sid: string | null = SID) => ({
  hook_event_name: 'PostToolUse', tool_name: 'Agent', cwd: root, ...(sid ? { session_id: sid } : {}),
  tool_input: { subagent_type: 'prdt-developer', prompt: '[ctx] {"slug":"T-7","dispatch_id":"d-1"}\ndo', description: 'x' },
  tool_response: { status: 'completed', agentId: aid, agentType: 'prdt-developer' }, tool_use_id: `toolu_${aid}`,
})

function run(script: string, ev: Record<string, unknown>, extraEnv: Record<string, string> = {}) {
  const r = spawnSync('bash', [script], {
    input: JSON.stringify(ev), encoding: 'utf8', timeout: subprocessTimeout('hook'),
    env: { ...process.env, PRDT_HOME: home, ...extraEnv },
  })
  expect(r.status).toBe(0)
  return r
}

const queuePath = (sid = SID) => path.join(home, 'run', 'moments', sid, 'return-queue')
function queue(sid = SID): Array<Record<string, unknown>> {
  try {
    return fs.readFileSync(queuePath(sid), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}
function tree(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, rel: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n)
      const r = path.join(rel, n)
      if (fs.lstatSync(p).isDirectory()) { out.push(r + '/'); walk(p, r) } else out.push(r)
    }
  }
  walk(dir, '')
  return out
}

beforeEach(() => { sb = '' })
afterEach(() => { if (sb) fs.rmSync(sb, { recursive: true, force: true }) })

describe.skipIf(!PY)('T-1554 — SubagentStop writes the return-queue', () => {
  beforeEach(() => mk(true))

  test('a clean return appends {agent_id, persona, verdict}, prints nothing, 0700 dirs / 0600 file', () => {
    worker('a1')
    const r = run(RETURN_CHECK, stopEv('a1', good))
    expect(r.stdout).toBe('')
    const q = queue()
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ agent_id: 'a1', persona: 'developer', verdict: 'clean' })
    expect(typeof q[0].ts).toBe('string')
    expect(fs.statSync(queuePath()).mode & 0o777).toBe(0o600)
    for (const d of ['run', 'run/moments', `run/moments/${SID}`]) expect(fs.statSync(path.join(home, d)).mode & 0o777).toBe(0o700)
  })

  test('a handback already delivered is queued as `handback`', () => {
    worker('a2', true)
    expect(run(RETURN_CHECK, stopEv('a2', 'done')).stdout).toBe('')
    expect(queue()[0]).toMatchObject({ agent_id: 'a2', verdict: 'handback' })
  })

  test('first violation blocks as before and queues nothing; the re-fire that still fails queues `flagged` with codes', () => {
    worker('a3')
    const first = run(RETURN_CHECK, stopEv('a3', 'prose, not json'))
    expect(JSON.parse(first.stdout).decision).toBe('block')
    expect(queue()).toEqual([])
    const second = run(RETURN_CHECK, stopEv('a3', 'prose again', true))
    expect(second.stdout).toBe('')
    expect(queue()[0]).toMatchObject({ agent_id: 'a3', verdict: 'flagged', codes: ['not-json-object'] })
  })

  test('T-1553: a queue lock held elsewhere is retried ~1s without blocking, then the row is skipped', async () => {
    worker('a6')
    const d = path.join(home, 'run', 'moments', SID)
    fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(d, 'return-queue'), '', { mode: 0o600 })
    const holder = spawn('python3', ['-c', 'import fcntl,os,sys,time\nfd=os.open(sys.argv[1],os.O_RDONLY)\nfcntl.flock(fd,fcntl.LOCK_SH)\nprint("L",flush=True)\ntime.sleep(60)',
      queuePath()], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await new Promise<void>((res, rej) => { holder.stdout!.once('data', () => res()); holder.once('exit', () => rej(new Error('holder died'))) })
      const t0 = Date.now()
      const r = run(RETURN_CHECK, stopEv('a6', good))
      expect(Date.now() - t0).toBeLessThan(10000)   // a blocking flock would sit out the holder's 60 s
      expect(r.stdout).toBe('')
      expect(queue()).toEqual([])
    } finally { holder.kill() }
    run(RETURN_CHECK, stopEv('a6', good))
    expect(queue()[0]).toMatchObject({ agent_id: 'a6', verdict: 'clean' })
  })

  test('a resumed worker replaces its own entry; other workers keep theirs', () => {
    worker('a4'); worker('a5')
    run(RETURN_CHECK, stopEv('a4', good))
    run(RETURN_CHECK, stopEv('a5', good))
    run(RETURN_CHECK, stopEv('a4', good))
    expect(queue().map((e) => e.agent_id)).toEqual(['a5', 'a4'])
  })

  test('bounded: an unattended session keeps the newest 32 entries', () => {
    // 32 rows are seeded directly (same shape the hook writes) so only the overflow runs the hook:
    // 40 sequential spawns took ~19s and tripped the per-test budget under load.
    const seeded = Array.from({ length: 32 }, (_, i) => JSON.stringify({ ts: 't', agent_id: `w${i}`, persona: 'developer', verdict: 'clean' }))
    fs.mkdirSync(path.dirname(queuePath()), { recursive: true, mode: 0o700 })
    fs.writeFileSync(queuePath(), seeded.join('\n') + '\n', { mode: 0o600 })
    for (let i = 32; i < 40; i++) { worker(`w${i}`); run(RETURN_CHECK, stopEv(`w${i}`, good)) }
    const q = queue()
    expect(q).toHaveLength(32)
    expect(q[0].agent_id).toBe('w8')
    expect(q[31].agent_id).toBe('w39')
  })

  test('not a dispatched worker (no transcript) · no session_id · unsafe session_id → nothing queued', () => {
    expect(run(RETURN_CHECK, stopEv('ghost', good)).stdout).toBe('')
    worker('a6')
    expect(run(RETURN_CHECK, stopEv('a6', good, false, null)).stdout).toBe('')
    expect(run(RETURN_CHECK, stopEv('a6', good, false, '../x')).stdout).toBe('')
    expect(fs.existsSync(path.join(home, 'run'))).toBe(false)
  })

  test('symlink-safe: a linked session dir or queue file is never followed; the hook output is unchanged', () => {
    worker('a7')
    const outside = path.join(sb, 'outside')
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(home, 'run', 'moments'), { recursive: true })
    fs.symlinkSync(outside, path.join(home, 'run', 'moments', SID))
    expect(run(RETURN_CHECK, stopEv('a7', good)).stdout).toBe('')
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(path.join(home, 'run', 'moments', SID))
    fs.mkdirSync(path.join(home, 'run', 'moments', SID), { mode: 0o700 })
    fs.writeFileSync(path.join(outside, 'target'), 'keep\n')
    fs.symlinkSync(path.join(outside, 'target'), queuePath())
    expect(run(RETURN_CHECK, stopEv('a7', good)).stdout).toBe('')
    expect(fs.readFileSync(path.join(outside, 'target'), 'utf8')).toBe('keep\n')
  })

  test('failure fallback: an unusable queue (PRDT_HOME is a file) leaves the gate output exactly as before', () => {
    worker('a8')
    const bad = path.join(sb, 'homefile')
    fs.writeFileSync(bad, 'x')
    const withBad = (last: string, refire = false) => spawnSync('bash', [RETURN_CHECK], {
      input: JSON.stringify(stopEv('a8', last, refire)), encoding: 'utf8', env: { ...process.env, PRDT_HOME: bad, PRDT_DISCIPLINE: path.join(home, 'discipline') },
    })
    expect(withBad(good).status).toBe(0)
    const r = withBad('prose')
    expect(JSON.parse(r.stdout).decision).toBe('block')
  })
})

describe.skipIf(!PY)('T-1554 — PostToolUse:Agent leaves the queue alone (one writer, one reader)', () => {
  beforeEach(() => mk(true))

  test('post-dispatch prints nothing and neither removes nor creates queue entries', () => {
    worker('b1'); worker('b2')
    run(RETURN_CHECK, stopEv('b1', good))
    run(RETURN_CHECK, stopEv('b2', good))
    const before = fs.readFileSync(queuePath(), 'utf8')
    expect(run(POST_DISPATCH, agentEv('b1')).stdout).toBe('')
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before)
  })

  test('a queue-less session gets no run/moments from post-dispatch', () => {
    expect(run(POST_DISPATCH, agentEv('b3')).stdout).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'moments'))).toBe(false)
  })
})

describe.skipIf(!PY)('T-1554 — no moment file: byte-identical to the hooks at BASE_REF', () => {
  function baseHooks(): string | null {
    try {
      const dir = path.join(os.tmpdir(), `rq-base-${process.pid}`)
      fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true })
      for (const f of ['prdt-return-check.sh', 'prdt-post-dispatch.sh'])
        fs.writeFileSync(path.join(dir, 'hooks', f), execFileSync('git', ['show', `${BASE_REF}:packages/core/scripts/hooks/${f}`], { cwd: CORE_ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }))
      fs.copyFileSync(path.join(CORE_ROOT, 'scripts', 'prdt_safe_fs.py'), path.join(dir, 'prdt_safe_fs.py'))
      return dir
    } catch { return null }
  }
  const base = baseHooks()

  test.skipIf(!base)('SubagentStop (clean · handback · blocked · refire) and PostToolUse:Agent: same stdout, same files left behind', () => {
    const outcome = (script: 'prdt-return-check.sh' | 'prdt-post-dispatch.sh', dir: string) => {
      mk(false)
      worker('c1'); worker('c2', true); worker('c3')
      const evs = [stopEv('c1', good), stopEv('c2', 'done'), stopEv('c3', 'prose'), stopEv('c3', 'prose', true), agentEv('c1')]
      const outs = evs.map((e) => {
        const r = spawnSync('bash', [path.join(dir, script)], { input: JSON.stringify(e), encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } })
        return `${r.status}|${r.stdout}|${r.stderr}`
      })
      const files = [...tree(home), ...tree(path.join(root, '.prdt')).filter((f) => !f.startsWith('meta.git'))]
      fs.rmSync(sb, { recursive: true, force: true }); sb = ''
      return { outs, files }
    }
    for (const script of ['prdt-return-check.sh', 'prdt-post-dispatch.sh'] as const) {
      const a = outcome(script, path.join(base as string, 'hooks'))
      const b = outcome(script, HOOKS)
      expect(b.outs).toEqual(a.outs)
      expect(b.files).toEqual(a.files)
      expect(b.files.some((f) => f.includes('return-queue') || f.startsWith('run/moments'))).toBe(false)
    }
    fs.rmSync(base as string, { recursive: true, force: true })
  })
})
