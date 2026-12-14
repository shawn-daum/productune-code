/**
 * T-1800 (T-1799 D) — the concept → say list rides the PO's session start.
 *
 * The Stop rejection (T-1743) matched surface text, not the concept, and sent back
 * ordinary sentences (「사건 층」 + 「표」, 「10층 표지판」, 「문 틈으로」). Instead the
 * PO gets the words to use up front: `discipline/wordlist/<lang>.json`, concept + say per
 * entry, for the stored chat language (`$PRDT_HOME/user-lang`), as one document of the
 * session-start set — so it arrives at SessionStart and again after compact (the compact
 * slot renders the same set), and nowhere per turn.
 * Real hook runs, sandboxed PRDT_HOME, the repo's real discipline.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe, afterAll, vi } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { scratchCwd } from '../helpers/scratch-cwd'
import { tmpDir } from '../helpers/tmp-dir'

const SCRATCH_CWD = scratchCwd()
// each render is 13 hook runs (~0.4 s each, more under a whole-suite load)
vi.setConfig({ testTimeout: subprocessTimeout('doctor') * 2 })
const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOKS = path.join(CORE_ROOT, 'scripts', 'hooks')
const SESSION_HOOK = path.join(HOOKS, 'prdt-session-start.sh')
const COMPACT_HOOK = path.join(HOOKS, 'prdt-post-compact.sh')
const PROMPT_HOOK = path.join(HOOKS, 'prdt-user-prompt.sh')

const HEADER = "[prdt say] In user-chat (ko), where the reply means a concept below, name it with a word after its colon. The same letters as an ordinary word or a term of another project stay: 「사건 층」 (a story layer) is not the 층 row."
const KO = JSON.parse(fs.readFileSync(path.join(CORE_ROOT, 'discipline', 'wordlist', 'ko.json'), 'utf8'))

const homes: string[] = []
afterAll(() => { while (homes.length) fs.rmSync(homes.pop() as string, { recursive: true, force: true }) })

function mkHome(lang: string | null): string {
  const home = tmpDir('prdt-t1800-')
  homes.push(home)
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(home, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(home, 'doctrine.md'))
  if (lang !== null) fs.writeFileSync(path.join(home, 'user-lang'), lang + '\n')
  return home
}

const ENV = { PRDT_META_BACKUP: '0', PRDT_VIEWER_ENSURE: '0', PRDT_LAYOUT_PROPOSAL: '0' }

function slots(): number {
  return 1 + fs.readdirSync(HOOKS).filter((f) => /^prdt-session-start-p\d+\.sh$/.test(f)).length
}

/** Every part slot's additionalContext of one render, joined. Part 1 through `hook`
 *  (the compact slot is prdt-post-compact.sh), parts 2..N through the session-start hook. */
function render(home: string, agent: string, event: string, firstHook = SESSION_HOOK): string {
  const out: string[] = []
  for (let k = 1; k <= slots(); k++) {
    const raw = execFileSync('bash', k === 1 ? [firstHook] : [SESSION_HOOK, '--part', String(k)], {
      input: JSON.stringify({ hook_event_name: event, source: event === 'SessionStart' ? 'startup' : undefined,
        agent_type: agent, cwd: SCRATCH_CWD, session_id: 'sess-t1800' }),
      encoding: 'utf8', env: { ...process.env, HOME: home, PRDT_HOME: home, ...ENV }, timeout: subprocessTimeout('hook'),
    })
    if (raw.trim()) out.push(JSON.parse(raw).hookSpecificOutput.additionalContext)
  }
  return out.join('\n')
}

function plan(home: string, persona: string): any {
  return JSON.parse(execFileSync('bash', [SESSION_HOOK, '--plan', persona], {
    encoding: 'utf8', cwd: SCRATCH_CWD, env: { ...process.env, HOME: home, PRDT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    timeout: subprocessTimeout('hook'),
  }))
}

function count(hay: string, needle: string): number {
  return hay.split(needle).length - 1
}

describe('PO session start carries the concept → say list once', () => {
  test('SessionStart: the header once, every entry as `concept: say · say`', () => {
    const ctx = render(mkHome('ko'), 'prdt-po', 'SessionStart')
    expect(count(ctx, HEADER)).toBe(1)
    for (const e of KO.entries) {
      const say = Array.isArray(e.say) ? e.say : [e.say]
      expect(count(ctx, `\n${e.concept}: ${say.join(' · ')}\n`)).toBe(1)
    }
    // the avoid patterns, notes and cases never ride along
    expect(ctx).not.toContain(KO.entries[0].avoid[0].pattern)
  })

  test('after compact: the compact slot renders it once again', () => {
    const ctx = render(mkHome('ko'), 'prdt-po', 'SessionStart', COMPACT_HOOK)
    expect(count(ctx, HEADER)).toBe(1)
  })

  test('--plan reports it: a `word list ko` piece and say_list bytes ≤ 1.1 KB', () => {
    const p = plan(mkHome('ko'), 'po')
    const labels = p.parts.flatMap((x: any) => x.pieces.map((pc: any) => pc.label))
    expect(labels).toContain('word list ko')
    expect(p.say_list.lang).toBe('ko')
    expect(p.say_list.entries).toBe(KO.entries.length)
    expect(p.say_list.bytes).toBeLessThanOrEqual(1150)
  })
})

describe('absent where it does not govern', () => {
  test('a worker persona (its user-chat is the PO relay): no list', () => {
    // one full render (13 slot runs) is enough to see the hook path; --plan covers all three
    expect(render(mkHome('ko'), 'prdt-developer', 'SubagentStart')).not.toContain('[prdt say]')
    for (const persona of ['developer', 'designer', 'qa']) expect(plan(mkHome('ko'), persona).say_list).toBeNull()
  })

  test('no stored chat language → no list, the set as before', () => {
    expect(render(mkHome(null), 'prdt-po', 'SessionStart')).not.toContain('[prdt say]')
    expect(plan(mkHome(null), 'po').say_list).toBeNull()
  })

  test('a language with no list file → no list', () => {
    expect(plan(mkHome('xx'), 'po').say_list).toBeNull()
  })

  test('per-turn moments (UserPromptSubmit, PostToolUse) never carry it', () => {
    const home = mkHome('ko')
    for (const ev of [
      { hook_event_name: 'UserPromptSubmit', prompt: '진행해 주세요', session_id: 'sess-t1800', cwd: SCRATCH_CWD },
      { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_input: { command: 'ls' },
        tool_use_id: 't1', session_id: 'sess-t1800', cwd: SCRATCH_CWD },
    ]) {
      const out = execFileSync('bash', [PROMPT_HOOK], {
        input: JSON.stringify(ev), encoding: 'utf8', env: { ...process.env, HOME: home, PRDT_HOME: home, ...ENV },
        timeout: subprocessTimeout('hook'),
      })
      expect(out).not.toContain('[prdt say]')
    }
  })
})
