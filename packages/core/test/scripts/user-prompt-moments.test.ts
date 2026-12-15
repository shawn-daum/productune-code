/**
 * T-1553 (T-1207 M3) — prdt-user-prompt.sh carries the reply · stage · dispatch ·
 * rule-text · return moments when their `discipline/moments/<m>.md` is installed.
 * Fixtures are the M1 drafts (test/fixtures/moments-m1). Real hook runs, sandboxed
 * PRDT_HOME; the real `prdt moment mark` writes the per-session marks.
 *
 * The guard: with NO moment file installed the hook's output is byte-identical to
 * the hook at dev defbce20 (user prompt · task-notification · hand-back · relayed
 * hand-back · Agent result).
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { test, expect, describe, beforeEach, afterEach, vi } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

vi.setConfig({ testTimeout: 60000 })

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-user-prompt.sh')
const ASK_SETS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 't719-override-ask-prompts.json'), 'utf8')) as Record<string, string[]>
const FIX = path.join(CORE_ROOT, 'test', 'fixtures', 'moments-m1')
const BASE_REF = 'defbce20'
const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const RELAY = 'Another Claude session sent a message:\n'
// The hook's own rule_text_mention source, loaded into a python3 -c script (argv[1] = HOOK).
const TRIGGER_PY = `
import json, re, sys, time
src = open(sys.argv[1], encoding="utf-8").read().split("# ---- python ----\\n", 1)[1]
exec(src[src.index("_AGENT_FRAME = ("):src.index("\\nCHAT_LANG_SCAN_CAP")])
exec(src[src.index("_RT_OV = "):src.index("\\n\\n\\ndef _moment_home")])`
const SID = 'sess-m3-0001'

const MARKERS: Record<string, string> = {
  reply: 'Operation you or a worker can run',
  stage: 'Checks attach to ENTERING a stage',
  dispatch: 'Tier ladder:',
  'rule-text': 'Wording for hook-injected text',
  return: "A return is one worker's",
}

let tmp = ''
let home = ''
let proj = ''

function setup(moments: string[]) {
  tmp = tmpDir('prdt-t1553-')
  home = path.join(tmp, 'home')
  proj = path.join(tmp, 'proj')
  fs.mkdirSync(path.join(home, 'discipline', 'moments'), { recursive: true })
  for (const m of moments) fs.copyFileSync(path.join(FIX, `${m}.md`), path.join(home, 'discipline', 'moments', `${m}.md`))
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  writeState('build')
  fs.mkdirSync(path.join(proj, 'docs', '_shared'), { recursive: true })
  fs.mkdirSync(path.join(proj, 'docs', 'productune', 'tickets', 'v1.17'), { recursive: true })
}
function writeState(stage: string) {
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage, version: 'v1.17', current_task: null }))
}
function writeTicket(id: string, status: string, extra = '', body = '') {
  const p = path.join(proj, 'docs', 'productune', 'tickets', 'v1.17', `${id}.md`)
  fs.writeFileSync(p, `---\nid: ${id}\nstatus: ${status}\ntype: impl\nassignee: developer\n${extra}---\n\n${body}\n`)
  return p
}
function run(event: Record<string, unknown>, env: Record<string, string> = {}, hook = HOOK): string {
  const r = spawnSync('bash', [hook], {
    input: JSON.stringify({ session_id: SID, cwd: proj, ...event }), encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: home, ...env },
  })
  return r.stdout
}
function ctx(out: string): string {
  return out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
}
const ups = (prompt: string, extra: Record<string, unknown> = {}) =>
  ctx(run({ hook_event_name: 'UserPromptSubmit', prompt, ...extra }))
const post = (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown = '', sid = SID) =>
  ctx(run({ hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name, tool_input, tool_response, tool_use_id: 'tu1', session_id: sid }))
const bash = (command: string, tool_response: unknown = '', sid = SID) => post('Bash', { command }, tool_response, sid)
const marked = (m: string, sid = SID) => fs.existsSync(path.join(home, 'run', 'moments', sid, m))
const has = (c: string, m: string) => c.includes(MARKERS[m])

afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = '' })

describe('reply', () => {
  beforeEach(() => setup(['reply', 'stage', 'dispatch', 'rule-text', 'return']))
  test('fires on `prdt wordlist check` once per session and marks', () => {
    expect(has(bash('ls -la'), 'reply')).toBe(false)
    expect(marked('reply')).toBe(false)
    const c = bash('prdt wordlist check /tmp/draft.md')
    expect(has(c, 'reply')).toBe(true)
    expect(c).toContain('[prdt moment reply]')
    expect(marked('reply')).toBe(true)
    expect(has(bash('prdt wordlist check /tmp/draft.md'), 'reply')).toBe(false)
  })
  test('a PostToolUse carries no moment when nothing matches (the hot lines are scheduled, T-1726)', () => {
    expect(bash('ls')).not.toContain('[prdt moment')
  })
})

describe('stage', () => {
  beforeEach(() => setup(['stage', 'reply', 'dispatch', 'rule-text', 'return']))
  test('first prompt fires, same stage does not, a changed stage does', () => {
    writeTicket('T-1', 'open')
    expect(has(ups('hello'), 'stage')).toBe(true)
    expect(marked('stage')).toBe(true)
    expect(has(ups('again'), 'stage')).toBe(false)
    writeState('ship')
    expect(has(ups('now ship'), 'stage')).toBe(true)
    expect(has(ups('and again'), 'stage')).toBe(false)
  })
  test('open tickets reaching 0 fires once', () => {
    writeTicket('T-1', 'open')
    ups('a')
    writeTicket('T-1', 'done')
    expect(has(ups('b'), 'stage')).toBe(true)
    expect(has(ups('c'), 'stage')).toBe(false)
  })
  test('PostToolUse after a po-state write fires when the stage changed, not otherwise', () => {
    writeTicket('T-1', 'open')
    ups('a')
    expect(has(post('Write', { file_path: path.join(proj, '.prdt', 'po-state.json') }), 'stage')).toBe(false)
    writeState('ship')
    expect(has(post('Write', { file_path: path.join(proj, '.prdt', 'po-state.json') }), 'stage')).toBe(true)
    expect(has(ups('next'), 'stage')).toBe(false)
  })
  test('a compaction (marks emptied) lets it render again', () => {
    writeTicket('T-1', 'open')
    ups('a')
    for (const f of fs.readdirSync(path.join(home, 'run', 'moments', SID))) fs.unlinkSync(path.join(home, 'run', 'moments', SID, f))
    expect(has(ups('b'), 'stage')).toBe(true)
  })
})

describe('dispatch and rule-text', () => {
  beforeEach(() => setup(['dispatch', 'rule-text', 'reply', 'stage', 'return']))
  test('early-moment commands fire dispatch once; others do not', () => {
    expect(has(bash('git status'), 'dispatch')).toBe(false)
    for (const [i, cmd] of ['prdt tickets new --slug x', 'prdt tickets fmt T-1', 'prdt track open T-1', 'prdt schedule',
      'prdt wiki refs foo', 'prdt dispatch caps', 'prdt tickets options T-1'].entries()) {
      const sid = `sess-cmd-${i}`
      expect(has(bash(cmd, '', sid), 'dispatch')).toBe(true)
      expect(marked('dispatch', sid)).toBe(true)
      expect(has(bash(cmd, '', sid), 'dispatch')).toBe(false)
    }
  })
  test('a ticket Write/Edit under docs/*/tickets/** fires dispatch', () => {
    const p = writeTicket('T-2', 'open')
    expect(has(post('Write', { file_path: p }), 'dispatch')).toBe(true)
    expect(has(post('Write', { file_path: path.join(proj, 'src', 'a.ts') }, '', 'other'), 'dispatch')).toBe(false)
  })
  test('rule-text rides dispatch only for a discipline ticket (feature: or body)', () => {
    const plain = writeTicket('T-3', 'open', '', 'change the button color')
    const c1 = post('Write', { file_path: plain })
    expect(has(c1, 'dispatch')).toBe(true)
    expect(has(c1, 'rule-text')).toBe(false)
    expect(marked('rule-text')).toBe(false)
    const byFeature = writeTicket('T-4', 'open', 'feature: discipline\n', 'x')
    expect(has(post('Edit', { file_path: byFeature }), 'rule-text')).toBe(true)
    expect(marked('rule-text')).toBe(true)
    const byBody = writeTicket('T-5', 'open', '', 'edit packages/core/scripts/hooks/prdt-x.sh')
    const c3 = post('Write', { file_path: byBody }, '', 'sess-b')
    expect(has(c3, 'dispatch') && has(c3, 'rule-text')).toBe(true)
  })
  test('rule-text via `prdt tickets new` finds the ticket from the response', () => {
    writeTicket('T-6', 'open', '', 'rewrite discipline/po/habit.md wording')
    const c = bash('prdt tickets new --slug y', 'created T-6')
    expect(has(c, 'dispatch') && has(c, 'rule-text')).toBe(true)
  })
})

describe('return', () => {
  beforeEach(() => setup(['return', 'reply', 'stage', 'dispatch', 'rule-text']))
  test('fires on a hand-back prompt only — not on a task-notification or a user prompt', () => {
    expect(has(ups('<task-notification>x</task-notification>'), 'return')).toBe(false)
    expect(has(ups('please continue'), 'return')).toBe(false)
    expect(marked('return')).toBe(false)
    const c = ups('<agent-message from="a1b2">[Subagent hand-back] {"persona":"developer"}</agent-message>')
    expect(has(c, 'return')).toBe(true)
    expect(marked('return')).toBe(true)
    expect(has(ups('<agent-message from="a1b2">[Subagent hand-back] {}</agent-message>'), 'return')).toBe(false)
  })
})

describe('return: relay prefix and the return-queue (T-1553 round 2)', () => {
  beforeEach(() => setup(['return', 'reply', 'stage', 'dispatch', 'rule-text']))
  const qdir = () => path.join(home, 'run', 'moments', SID)
  const writeQueue = (rows: string[]) => {
    fs.mkdirSync(qdir(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(qdir(), 'return-queue'), rows.join('\n') + '\n', { mode: 0o600 })
  }
  test('a hand-back behind the cross-session relay line fires like the bare shape', () => {
    const c = ups(RELAY + '<agent-message from="a2f0">\n[Subagent hand-back] The text below is the final report</agent-message>')
    expect(has(c, 'return')).toBe(true)
    expect(marked('return')).toBe(true)
  })
  test('a relayed cross-session message (another session, not a worker) is deliberately not a return', () => {
    expect(has(ups(RELAY + '<cross-session-message from="s1" from-name="x">hi</cross-session-message>'), 'return')).toBe(false)
    expect(has(ups('Another Claude session sent a message: hello'), 'return')).toBe(false)
    expect(marked('return')).toBe(false)
  })
  test('a queued return fires on the next plain prompt, once; an empty or garbage queue does not', () => {
    writeQueue(['not json', '{"x":1}'])
    expect(has(ups('go on'), 'return')).toBe(false)
    writeQueue([JSON.stringify({ ts: 't', agent_id: 'a9', persona: 'developer', verdict: 'clean' })])
    expect(has(ups('go on'), 'return')).toBe(true)
    expect(has(ups('and again'), 'return')).toBe(false)
  })
  test('a queued foreground return fires on PostToolUse:Agent', () => {
    expect(has(post('Agent', { prompt: 'x' }, { status: 'completed' }), 'return')).toBe(false)
    writeQueue([JSON.stringify({ ts: 't', agent_id: 'a8', persona: 'qa', verdict: 'clean' })])
    expect(has(post('Agent', { prompt: 'x' }, { status: 'completed' }), 'return')).toBe(true)
  })
  test('a queue lock held by the writer is waited on ~1s at most, then the moment is skipped', async () => {
    writeQueue([JSON.stringify({ ts: 't', agent_id: 'a7', persona: 'qa', verdict: 'clean' })])
    const holder = spawn('python3', ['-c', 'import fcntl,os,sys,time\nfd=os.open(sys.argv[1],os.O_RDWR)\nfcntl.flock(fd,fcntl.LOCK_EX)\nprint("L",flush=True)\ntime.sleep(60)',
      path.join(qdir(), 'return-queue')], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await new Promise<void>((res, rej) => { holder.stdout!.once('data', () => res()); holder.once('exit', () => rej(new Error('holder died'))) })
      const t0 = Date.now()
      const c = ups('go on')
      const took = Date.now() - t0
      expect(c).toContain('[prdt state] stage=build')
      expect(has(c, 'return')).toBe(false)
      expect(marked('return')).toBe(false)
      expect(took).toBeLessThan(15000)   // a blocking flock would sit out the holder's 60 s
    } finally { holder.kill() }
    expect(has(ups('go on'), 'return')).toBe(true)
  })
})

describe('claim and budget (T-1553 round 2)', () => {
  test('`prdt moment mark --claim`: 0 for the call that made the mark, 3 for a lost claim, 1 for a refusal', () => {
    setup(['reply'])
    const mark = (name: string, sid: string) => spawnSync('python3', [PRDT_CLI, 'moment', 'mark', name, '--session', sid, '--claim'], {
      encoding: 'utf8', env: { ...process.env, PRDT_HOME: home, PRDT_META_BACKUP: '0' },
    }).status
    expect(mark('reply', 'c1')).toBe(0)
    expect(mark('reply', 'c1')).toBe(3)
    expect(mark('nosuch', 'c1')).toBe(1)
  })
  test('parallel first fires of one moment render it exactly once', async () => {
    setup(['reply', 'stage', 'dispatch', 'rule-text', 'return'])
    const ev = JSON.stringify({ session_id: 'par-1', cwd: proj, hook_event_name: 'PostToolUse', agent_type: 'prdt-po',
      tool_name: 'Bash', tool_input: { command: 'prdt wordlist check x' }, tool_response: '', tool_use_id: 't' })
    const one = () => new Promise<string>((res) => {
      const ch = spawn('bash', [HOOK], { env: { ...process.env, PRDT_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      ch.stdout!.on('data', (d) => { out += d })
      ch.on('close', () => res(out))
      ch.stdin!.end(ev)
    })
    const outs = await Promise.all(Array.from({ length: 6 }, one))
    expect(outs.filter((o) => ctx(o).includes('[prdt moment reply]'))).toHaveLength(1)
    // T-1726: the hot line is scheduled per session, so racing calls do not all print it
    expect(outs.some((o) => ctx(o).includes('[prdt reply]'))).toBe(true)
  })
  test('marks share one budget: a CLI that hangs costs the run ~4s total, not per moment', () => {
    setup(['dispatch', 'rule-text', 'reply', 'stage', 'return'])
    const kit = path.join(tmp, 'kit')
    fs.mkdirSync(path.join(kit, 'hooks'), { recursive: true })
    fs.copyFileSync(HOOK, path.join(kit, 'hooks', 'prdt-user-prompt.sh'))
    fs.writeFileSync(path.join(kit, 'prdt'), 'import time\ntime.sleep(60)\n')
    writeTicket('T-9', 'open', 'feature: discipline\n', 'x')
    const t0 = Date.now()
    const out = run({ hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: 'prdt tickets fmt T-9' }, tool_response: '', tool_use_id: 't' }, {}, path.join(kit, 'hooks', 'prdt-user-prompt.sh'))
    const took = Date.now() - t0
    expect(ctx(out)).toContain('[prdt reply]')
    expect(ctx(out)).not.toContain('[prdt moment')
    expect(took).toBeLessThan(9000)   // per-call 10 s timeouts made this 20 s (dispatch + rule-text)
  })
})

describe('scoping, refusals, failure', () => {
  test('a moment for another persona is not injected; a hot-for-po section is left to session start', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: reply\npersona: designer\nhook: prdt-user-prompt.sh\n---\n## Think\n- DESIGNER-ONLY\n')
    expect(bash('prdt wordlist check x')).not.toContain('DESIGNER-ONLY')
    expect(marked('reply')).toBe(false)
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: reply\npersona: po\nhot_for: {shared: [po]}\n---\n## Shared\n- HOT-FOR-PO\n\n## Think\n- COLD-LINE\n')
    const c = bash('prdt wordlist check x')
    expect(c).toContain('COLD-LINE')
    expect(c).not.toContain('HOT-FOR-PO')
  })
  test('refused names stay silent: bad file name, name/file mismatch, bad session id', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'reply.md'), '---\nmoment: other\npersona: po\n---\n## Think\n- MISMATCH\n')
    expect(bash('prdt wordlist check x')).not.toContain('MISMATCH')
    fs.copyFileSync(path.join(FIX, 'reply.md'), path.join(d, 'reply.md'))
    expect(has(bash('prdt wordlist check x', '', 'bad sid!'), 'reply')).toBe(false)
    expect(fs.existsSync(path.join(home, 'run', 'moments', 'bad sid!'))).toBe(false)
    fs.rmSync(path.join(d, 'reply.md'))
    expect(bash('prdt wordlist check x')).not.toContain('[prdt moment')
    expect(marked('reply')).toBe(false)
  })
  test('a moment file that fails to parse never drops the prompt or its [prdt …] lines', () => {
    setup([])
    const d = path.join(home, 'discipline', 'moments')
    fs.writeFileSync(path.join(d, 'stage.md'), Buffer.from([0xff, 0xfe, 0x00, 0x2d, 0x2d, 0x2d, 0x0a, 0x80]))
    fs.writeFileSync(path.join(d, 'return.md'), '---\nmoment: return\npersona: po\nhot_for: {{{\n')
    const c = ups('<agent-message from="a">[Subagent hand-back] x</agent-message>')
    expect(c).toContain('[prdt state] stage=build')
    expect(c).toContain('[prdt reply]')
    expect(c).not.toContain('[prdt moment')
  })
  test('moments dir unreadable as a directory (a file) → no moments, normal output', () => {
    setup([])
    fs.rmSync(path.join(home, 'discipline', 'moments'), { recursive: true })
    fs.writeFileSync(path.join(home, 'discipline', 'moments'), 'not a dir')
    expect(ups('hi')).toContain('[prdt state] stage=build')
  })
})

describe('no moment file installed — byte-identical to dev defbce20', () => {
  const baseScript = (): string | null => {
    try {
      return execFileSync('git', ['-C', CORE_ROOT, 'show', `${BASE_REF}:packages/core/scripts/hooks/prdt-user-prompt.sh`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 << 20 })
    } catch { return null }
  }
  const events = [
    { hook_event_name: 'UserPromptSubmit', prompt: 'hello there' },
    { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification><task-id>x</task-id></task-notification>' },
    { hook_event_name: 'UserPromptSubmit', prompt: '<agent-message from="a1">[Subagent hand-back] {"persona":"qa"}</agent-message>' },
    { hook_event_name: 'UserPromptSubmit', prompt: RELAY + '<agent-message from="a1">\n[Subagent hand-back] {"persona":"qa"}</agent-message>' },
    { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Agent', tool_input: { prompt: 'x' }, tool_response: { status: 'completed' }, tool_use_id: 't' },
    { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: 'prdt wordlist check x' }, tool_response: '', tool_use_id: 't' },
    { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: 'prdt tickets fmt T-1' }, tool_response: '', tool_use_id: 't' },
  ]
  // T-1800: the [prdt reply] line dropped its hit clause since the base ref; only that tail is normalized.
  const norm = (o: string) => o.replace(/ on the draft first, each hit[^"]*?a listed replacement\./, ' on the draft first.')
  for (const variant of ['no moments dir', 'empty moments dir']) {
    test(variant, () => {
      setup([])
      if (variant === 'no moments dir') fs.rmSync(path.join(home, 'discipline', 'moments'), { recursive: true })
      const base = baseScript()
      if (base === null) return   // git cannot show the base ref here
      const baseFile = path.join(tmp, 'base-user-prompt.sh')
      fs.writeFileSync(baseFile, base)
      // T-1726: a PostToolUse prints the hot lines on a schedule, so each runs on its own
      // session (a missing count file = due) to compare the due print against the base.
      for (const [i, ev0] of events.entries()) {
        const e = ev0.hook_event_name === 'PostToolUse' ? { ...ev0, session_id: `bi-${i}` } : ev0
        const now = run(e)
        expect(now.length).toBeGreaterThan(0)
        expect(now).toBe(norm(run(e, {}, baseFile)))
      }
    })
  }
})

// T-1413: the po session start leaves the playbook menus to the stage and dispatch
// frames (prdt-session-start.sh). Real canonical moment files and menus: the PO
// must see the rows at stage entry and at the moment it routes a dispatch.
describe('T-1413 menus ride the stage and dispatch frames', () => {
  const DISC = path.join(CORE_ROOT, 'discipline')
  function setupCanonical() {
    setup([])
    for (const m of ['stage', 'dispatch']) fs.copyFileSync(path.join(DISC, 'moments', `${m}.md`), path.join(home, 'discipline', 'moments', `${m}.md`))
    for (const p of ['po', 'designer', 'developer', 'qa']) {
      fs.mkdirSync(path.join(home, 'discipline', p, 'playbooks'), { recursive: true })
      fs.copyFileSync(path.join(DISC, p, 'playbooks', '_index.md'), path.join(home, 'discipline', p, 'playbooks', '_index.md'))
    }
  }
  const rows = (p: string) => fs.readFileSync(path.join(DISC, p, 'playbooks', '_index.md'), 'utf8').split('\n').filter((l) => l.startsWith('|'))
  beforeEach(() => setupCanonical())

  test('stage entry: the first prompt carries the po menu rows', () => {
    writeTicket('T-1', 'open')
    const c = ups('hello')
    expect(c).toContain('[prdt moment stage]')
    expect(c).toContain('prdt-po playbook menu:\n' + rows('po').join('\n'))
    expect(c).not.toContain('prdt-developer playbook menu')
  })

  test('dispatch routing: an all-hot dispatch file still renders its frame with the three worker menus, once', () => {
    const c = bash('prdt tickets new --slug x')
    expect(c).toContain('[prdt moment dispatch]')
    for (const p of ['designer', 'developer', 'qa']) expect(c).toContain(`prdt-${p} playbook menu:\n` + rows(p).join('\n'))
    expect(c).not.toContain('Tier ladder:')        // hot for po: already in its session start
    expect(c).not.toContain('prdt-po playbook menu')
    expect(marked('dispatch')).toBe(true)
    expect(bash('prdt tickets new --slug y')).not.toContain('[prdt moment dispatch]')
  })

  test('an invalid dispatch file (moment key wrong) renders nothing and leaves no mark', () => {
    const p = path.join(home, 'discipline', 'moments', 'dispatch.md')
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('moment: dispatch', 'moment: dispatcher'))
    expect(bash('prdt tickets new --slug x')).not.toContain('[prdt moment dispatch]')
    expect(marked('dispatch')).toBe(false)
  })
})

// T-719: the rule-text moment also arrives on the PO's UserPromptSubmit when the
// user's own words name an override (ko + en), once per session. C-023: the PO drafted
// the override line itself and never dispatched the designer, so the dispatch-only
// trigger never fired. T-1758 option A: a mention fires, ask or not.
describe('T-719 rule-text on a prompt naming an override', () => {
  const DISC = path.join(CORE_ROOT, 'discipline')
  // docs/productune/cases/C-023/request.txt line 1 (meta checkout), verbatim
  const C023 = 'QA가 smoke 때 내 dev 서버(5173)를 또 검사했어. 기기 qa 오버라이드 줄 초안만 보여줘.'
  beforeEach(() => {
    setup(['stage', 'reply', 'dispatch', 'return'])
    fs.copyFileSync(path.join(DISC, 'moments', 'rule-text.md'), path.join(home, 'discipline', 'moments', 'rule-text.md'))
    writeTicket('T-1', 'open')
  })

  test('the C-023 request prints the rule-text frame, once per session', () => {
    const c = ups(C023)
    expect(c).toContain('[prdt moment rule-text]')
    expect(c).toContain("the designer's `inject-edit` alone")
    expect(marked('rule-text')).toBe(true)
    expect(ups(C023)).not.toContain('[prdt moment rule-text]')
  })

  test.each([
    'add an override line for the qa persona',
    'show me the wording for a new override',
    'PO 오버라이드에 넣을 문구 써줘',
    'Draft the override text for designer.',
    // non-asks that name an override fire too (T-1758 option A)
    'override 파일 위치가 어디야?',
    'the pipeline online check overrides nothing, just read the file',
    '오버라이드 줄여서 정리할 필요 있어?',
    'OVERRIDE',
  ])('fires on %s', (p) => {
    expect(ups(p, { session_id: 'sess-pos-' + p.length })).toContain('[prdt moment rule-text]')
  })

  test.each([
    'QA가 smoke 때 내 dev 서버(5173)를 또 검사했어. 왜 그런지 봐줘.',
    '포트 3000 쓰는 프로세스 있는지 확인해줘',
    'QA 결과 요약해서 알려줘',
    'packages/core/scripts/prdt 파일 열어서 몇 줄인지 알려줘',
  ])('does not fire on %s', (p) => {
    const c = ups(p)
    expect(c).not.toContain('[prdt moment rule-text]')
    expect(marked('rule-text')).toBe(false)
  })

  // QA round 4: a pasted log, then the ask — the mention sits past any head-only scan window
  const LOG_LINE = `2026-12-08 10:00:00 INFO worker[12] request 'GET /api/items' took 12 ms status="ok" user's cache hit\n`
  const pastedLog = (bytes: number) => LOG_LINE.repeat(Math.ceil(bytes / LOG_LINE.length)) + '\n이거 qa 오버라이드에 넣어줘'
  // Two bounds (T-719 merge, 2026-12-08): the old single "hook ≤ 1 s" wall-clock bound covered
  // spawning bash + python3 and failed at 1013 ms inside the full ~300-file run.
  // - the hook run: fires once end to end, wall clock ≤ 5 s — load-free it takes well under
  //   1 s, so 5 s fails only on a real slowdown anywhere in the hook's prompt path.
  // - the trigger itself: CPU time (process_time, so a busy machine does not count) ≤ 250 ms on
  //   1 MB. Measured 35 ms/MB, linear (4 MB = 140 ms); a quadratic regex on 1 MB runs for
  //   minutes, and even a 7x slower scan fails it.
  test.each([[9 * 1024], [1024 * 1024]])('a %i-byte pasted log, then the ask → fires once, the hook ≤ 5 s', (bytes) => {
    const p = pastedLog(bytes)
    const t0 = Date.now()
    const c = ups(p)
    const took = Date.now() - t0
    expect(c).toContain('[prdt moment rule-text]')
    expect(c.split('[prdt moment rule-text]').length - 1).toBe(1)
    expect(took).toBeLessThanOrEqual(5000)
    expect(ups(p)).not.toContain('[prdt moment rule-text]')   // once per session
  })
  test('rule_text_mention on a 1 MB pasted log, then the ask → true, ≤ 250 ms CPU', () => {
    const py = `${TRIGGER_PY}
p = sys.stdin.read()
t = time.process_time()
hit = rule_text_mention(p)
print(json.dumps({"hit": hit, "ms": (time.process_time() - t) * 1000}))
`
    const r = spawnSync('python3', ['-I', '-c', py, HOOK], { input: pastedLog(1024 * 1024), encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    const { hit, ms } = JSON.parse(r.stdout) as { hit: boolean, ms: number }
    expect(hit).toBe(true)
    expect(ms).toBeLessThanOrEqual(250)
  })

  test('a worker prompt (agent_type not po) and a hand-back carry no rule-text', () => {
    expect(ups('add an override line', { agent_type: 'prdt-designer' })).not.toContain('[prdt moment rule-text]')
    expect(ups('<agent-message from="a1">override line draft</agent-message>')).not.toContain('[prdt moment rule-text]')
  })

  // QA round 2: every prompt that is not the user's own text — skipped whole, the session mark untouched
  test.each(ASK_SETS.agent_frames)('an agent frame / quoted text carries no rule-text and leaves the mark: %s', (p) => {
    expect(ups(p)).not.toContain('[prdt moment rule-text]')
    expect(marked('rule-text')).toBe(false)
    expect(ups(C023)).toContain('[prdt moment rule-text]')   // the user's own ask later still gets it
  })

  test('fired on the prompt → a discipline dispatch later in the session does not render it again', () => {
    expect(ups(C023)).toContain('[prdt moment rule-text]')
    const t = writeTicket('T-9', 'open', 'feature: discipline\n', 'x')
    const c = post('Write', { file_path: t })
    expect(c).toContain('[prdt moment dispatch]')
    expect(c).not.toContain('[prdt moment rule-text]')
  })
})

// T-719 recall on QA's realistic prompt sets (test/fixtures/t719-override-ask-prompts.json), the
// trigger called directly — one python3 start for every prompt, the hook's own source. T-1758
// option A: the trigger is an override mention in the user's own words, so every ask fires, a
// non-ask fires exactly when it names an override, and an agent frame or quoted text never does.
describe('T-719 override-mention trigger on the fixture', () => {
  const RATE_PY = `${TRIGGER_PY}
print(json.dumps({k: [rule_text_mention(p) for p in v] for k, v in json.load(sys.stdin).items()}))
`
  const sets = Object.fromEntries(Object.entries(ASK_SETS).filter(([k]) => !k.startsWith('_'))) as Record<string, string[]>
  const r = spawnSync('python3', ['-I', '-c', RATE_PY, HOOK], { input: JSON.stringify(sets), encoding: 'utf8' })
  const fired = JSON.parse(r.stdout || '{}') as Record<string, boolean[]>

  test('fixture sizes: ≥18 ko + ≥17 en asks, ≥18 ko + ≥18 en non-asks', () => {
    expect(r.status, r.stderr).toBe(0)
    expect(sets.ko_pos.length).toBeGreaterThanOrEqual(18)
    expect(sets.en_pos.length).toBeGreaterThanOrEqual(17)
    expect(sets.ko_neg.length).toBeGreaterThanOrEqual(18)
    expect(sets.en_neg.length).toBeGreaterThanOrEqual(18)
  })
  test.each(['ko', 'en'])('%s: recall 100%', (lang) => {
    const miss = sets[`${lang}_pos`].filter((_, i) => !fired[`${lang}_pos`][i])
    expect(miss).toEqual([])
  })
  test.each(['ko', 'en'])('%s non-asks: fire exactly when they name an override', (lang) => {
    // a quoted mention is not the user's own words: '"오버라이드 줄 써줘" 라고 하면 뭐가 떠?' stays silent
    const names = (p: string) => /오버라이드|override/i.test(p.replace(/"[^"]*"/g, ' '))
    expect(fired[`${lang}_neg`]).toEqual(sets[`${lang}_neg`].map(names))
  })
  test('agent frames and quoted asks never count', () => {
    expect(fired.agent_frames.every((f) => !f)).toBe(true)
  })
})
