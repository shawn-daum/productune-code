/**
 * prdt-user-prompt.sh on Stop — the final-reply word-list check (T-1743).
 *
 * The PO checked a draft with `prdt wordlist check -`, often a partial one, and the final
 * reply was never checked (C-016, QA d-v118-t1726-qa2). At Stop the hook runs the same
 * engine (`prdt wordlist check [--lang <lang>] -`) on `last_assistant_message`; on hits it
 * returns the reply once as Stop additionalContext (the T-1097 channel, as the lang check):
 * one instruction line + the command's own hit lines. `stop_hook_active` (true on the Stop
 * after it) caps it at one retry. One-line replies, non-PO personas and SubagentStop: untouched.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, afterEach, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const HOOK = path.join(SCRIPTS, 'hooks', 'prdt-user-prompt.sh')
const DISCIPLINE = path.resolve(SCRIPTS, '..', 'discipline')

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true })
})

function sandbox(userLang: string | null, withPrdt = true) {
  const root = tmpDir('prdt-t1743-')
  roots.push(root)
  const proj = path.join(root, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ stage: 'build', version: 'v1.18' }))
  const dir = path.join(root, 'hooks')
  fs.mkdirSync(dir)
  const hook = path.join(dir, 'prdt-user-prompt.sh')
  fs.copyFileSync(HOOK, hook)
  fs.writeFileSync(path.join(dir, 'prdt-audience-inject.sh'), '#!/usr/bin/env bash\nexit 0\n')
  // hooks/../prdt — the source-checkout layout; python resolves the symlink to scripts/
  if (withPrdt) fs.symlinkSync(path.join(SCRIPTS, 'prdt'), path.join(root, 'prdt'))
  const home = path.join(root, 'home')
  fs.mkdirSync(home)
  if (userLang !== null) fs.writeFileSync(path.join(home, 'user-lang'), userLang + '\n')
  return { root, proj, hook, home }
}

type Sb = ReturnType<typeof sandbox>

function stop(sb: Sb, reply: string, extra: Record<string, unknown> = {}) {
  const ev = {
    session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
    cwd: sb.proj, last_assistant_message: reply, ...extra,
  }
  const out = execFileSync('bash', [sb.hook], {
    input: JSON.stringify(ev), encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, HOME: sb.root, PRDT_HOME: sb.home, PRDT_DISCIPLINE: DISCIPLINE, LC_ALL: '', LC_MESSAGES: '', LANG: 'C' },
  })
  return out.trim() ? JSON.parse(out) : null
}

const INSTRUCTION = '[prdt wordlist] reply above: hits below. Send it again now, each hit → one replacement after its →; rest unchanged.'
// beside the lang check line: no "rest unchanged" (that line asks for the whole reply in another language)
const INSTRUCTION_WITH_LANG = '[prdt wordlist] reply above: hits below. Send it again now, each hit → one replacement after its →.'

// C-016's shipped shape: 「main에 합치」 in a multi-line Korean final reply.
const HIT_REPLY = '**결론:** T-1726 수정이 끝났어요.\n\n**다음:** 확인되면 main에 합치고 배포할게요.'
const CLEAN_REPLY = '**결론:** T-1726 수정이 끝났어요.\n\n**다음:** 확인되면 main에 merge 하고 배포할게요.'

describe('a PO final reply with word-list hits is sent back once', () => {
  test('hit → Stop additionalContext: the instruction line + the command\'s own hit line', () => {
    const r = stop(sandbox('ko'), HIT_REPLY)
    expect(r).not.toHaveProperty('decision')
    expect(r.hookSpecificOutput.hookEventName).toBe('Stop')
    const ctx: string = r.hookSpecificOutput.additionalContext
    const lines = ctx.split('\n')
    expect(lines[0]).toBe(INSTRUCTION)
    expect(lines.slice(1)).toEqual(['<stdin>:3:14: main에 합치 (land · 합치다 (git)) → merge'])
  })

  test('the rewritten reply without hits passes', () => {
    expect(stop(sandbox('ko'), CLEAN_REPLY)).toBeNull()
  })

  test('cap 1: the Stop after the send-back (stop_hook_active) passes even with hits left', () => {
    expect(stop(sandbox('ko'), HIT_REPLY, { stop_hook_active: true })).toBeNull()
  })

  test('no stored language → the check still runs (the engine picks the language)', () => {
    const r = stop(sandbox(null), HIT_REPLY)
    expect(r.hookSpecificOutput.additionalContext.split('\n')[0]).toBe(INSTRUCTION)
  })

  test('a lang drift and a hit in one reply → one output carrying both', () => {
    const reply = 'Done: the T-1726 fix landed and QA passed on every place it touched today.\n\nNext I will main에 합치 it.'
    const ctx: string = stop(sandbox('ko'), reply).hookSpecificOutput.additionalContext
    expect(ctx).toContain('[prdt lang check] reply above is not in lang=ko.')
    expect(ctx.split('\n')).toContain(INSTRUCTION_WITH_LANG)
    expect(ctx).not.toContain('rest unchanged')
  })
})

describe('untouched', () => {
  test('a one-line reply', () => {
    expect(stop(sandbox('ko'), '확인되면 main에 합치고 배포할게요.')).toBeNull()
  })

  test('a non-PO persona', () => {
    expect(stop(sandbox('ko'), HIT_REPLY, { agent_type: 'prdt-developer' })).toBeNull()
  })

  test('a subagent Stop: the hook is never registered on SubagentStop (that event resumes the worker)', () => {
    const m = JSON.parse(fs.readFileSync(path.join(SCRIPTS, 'hook-manifest.json'), 'utf8'))
    const sub = m.registrations.filter((r: { event: string }) => r.event === 'SubagentStop')
    expect(sub.length).toBeGreaterThan(0)
    for (const r of sub) expect(r.hooks).not.toContain('prdt-user-prompt.sh')
  })

  test('no prdt CLI beside the hook or under PRDT_HOME → fails open', () => {
    expect(stop(sandbox('ko', false), HIT_REPLY)).toBeNull()
  })
})
