/**
 * prdt-user-prompt.sh on PostToolUse — the mid-turn language check (T-1307).
 *
 * The PO prose written right before a tool call (after a tool output or a worker
 * return) is judged at that tool call's PostToolUse, not only at Stop. Each text is
 * judged once: only the text that directly precedes THIS tool_use (no other tool_use
 * between them) and follows the last user record. Nothing drifted → the branch's
 * additionalContext is byte-identical to before (the reply hot line only).
 *
 * Chat language (T-1317 · T-1644 · T-1656 = A): a language the user asks for in chat
 * (UserPromptSubmit) outranks the stored `user.lang` for this check and the Stop check. A
 * one-off ask holds for the reply to that message only; a lasting ask (「앞으로」 · "from now
 * on") holds for the rest of the session. An agent's message never sets or clears either.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, afterEach, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOK = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-user-prompt.sh')

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true })
})

function sandbox(userLang: string | null) {
  const root = tmpDir('prdt-t1307-')
  roots.push(root)
  const proj = path.join(root, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ stage: 'build', version: 'v1.16' }))
  const dir = path.join(root, 'hooks')
  fs.mkdirSync(dir)
  const hook = path.join(dir, 'prdt-user-prompt.sh')
  fs.copyFileSync(HOOK, hook)
  fs.writeFileSync(path.join(dir, 'prdt-audience-inject.sh'), '#!/usr/bin/env bash\nexit 0\n')
  const home = path.join(root, 'home')
  fs.mkdirSync(home)
  if (userLang !== null) fs.writeFileSync(path.join(home, 'user-lang'), userLang + '\n')
  const transcript = path.join(root, 'transcript.jsonl')
  return { root, proj, hook, home, transcript }
}
type Sb = ReturnType<typeof sandbox>

function run(sb: Sb, ev: Record<string, unknown>) {
  const out = execFileSync('bash', [sb.hook], {
    input: JSON.stringify({ session_id: 's1', cwd: sb.proj, transcript_path: sb.transcript, ...ev }),
    encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, HOME: sb.root, PRDT_HOME: sb.home, LC_ALL: '', LC_MESSAGES: '', LANG: 'C' },
  })
  return out
}

function post(sb: Sb, toolUseId: string, extra: Record<string, unknown> = {}) {
  const out = run(sb, { hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', tool_use_id: toolUseId, ...extra })
  return out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext as string : null
}

// Transcript records, one content block per record (the shape Claude Code writes).
type Rec = Record<string, unknown>
const userPrompt = (text: string): Rec => ({ type: 'user', isSidechain: false, message: { role: 'user', content: text } })
const aText = (text: string, sidechain = false): Rec =>
  ({ type: 'assistant', isSidechain: sidechain, message: { role: 'assistant', content: [{ type: 'text', text }] } })
const aTool = (id: string): Rec =>
  ({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } })
const toolResult = (id: string, body = 'ok'): Rec =>
  ({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: body }] } })
const attachment: Rec = { type: 'attachment', isSidechain: false }
function write(sb: Sb, recs: Rec[]) {
  fs.writeFileSync(sb.transcript, recs.map(r => JSON.stringify(r)).join('\n') + '\n')
}

const HOT_KO = '[prdt reply] Final user-chat reply only, over one line → `prdt wordlist check --lang ko -` on the draft first, each hit (`—` · 합치기 · 모름) → a listed replacement.'
const HOT_EN = HOT_KO.replace('--lang ko', '--lang en')
const NOTICE = (lang: string) =>
  `[prdt lang check] your text before this tool call is not in lang=${lang}. Write this turn's remaining user-chat text in that language; code, paths, ids, quoted text unchanged.`

// The observed shape (v1.15 po-voice observation (4)): English prose right after a worker's English return.
const ENGLISH_AFTER_WORKER =
  'The developer returned a green build for T-384, so now I will dispatch QA to verify both places before we land it.'
const KOREAN = 'T-384 개발 반환이 green 이라서, land 전에 두 곳을 QA 에 확인시키려고 발주할게요.'

describe('mid-turn prose in another language is caught at the next tool call', () => {
  test('English prose after a worker return, user-lang=ko → the hot line plus the mid-turn notice', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('T-384 진행해줘'), aTool('t1'), toolResult('t1', 'worker return in English'), attachment,
      aText(ENGLISH_AFTER_WORKER), aTool('t2')])
    expect(post(sb, 't2')).toBe(HOT_KO + '\n' + NOTICE('ko'))
  })

  test('Korean prose → the branch prints exactly what it printed before (hot line only)', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aTool('t1'), toolResult('t1'), aText(KOREAN), aTool('t2')])
    expect(post(sb, 't2')).toBe(HOT_KO)
  })

  test('the tool result already written after the tool_use does not hide the prose', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aText(ENGLISH_AFTER_WORKER), aTool('t2'), toolResult('t2', 'x'.repeat(300_000))])
    expect(post(sb, 't2')).toBe(HOT_KO + '\n' + NOTICE('ko'))
  })

  test('each text is judged once: parallel tool calls flag only the first one after the text', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aText(ENGLISH_AFTER_WORKER), aTool('a'), aTool('b')])
    expect(post(sb, 'a')).toBe(HOT_KO + '\n' + NOTICE('ko'))
    expect(post(sb, 'b')).toBeNull() // T-1726: the 2nd call of the session is not due
  })

  test('text before an earlier tool call is not judged again at a later one', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aText(ENGLISH_AFTER_WORKER), aTool('t1'), toolResult('t1'), aTool('t2')])
    expect(post(sb, 't2')).toBe(HOT_KO)
  })

  // T-1428: L1 observation (5) — 「Verify and commit.」 (3 words) right after a worker return
  // went unjudged under the 8-word floor. Mid-turn text is judged from 3 words.
  test.each([
    'Verify and commit.',
    'Let me check the file.',
    'Now QA grill on the discipline diff.',
  ])('short English mid-turn text, user-lang=ko → the mid-turn notice: %s', text => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('README 한 줄 넣어줘'), aTool('t1'), toolResult('t1', 'worker return'), aText(text), aTool('t2')])
    expect(post(sb, 't2')).toBe(HOT_KO + '\n' + NOTICE('ko'))
  })

  test.each([
    ['two words', 'Checking now.'],
    ['ids, paths, code and quoted text carry the English', 'T-1428 `git commit -m fix` packages/core/x.sh "Verify and commit." 확인'],
    ['a fenced block', '```\nVerify and commit the change now.\n```'],
    ['Korean with English terms', 'QA grill 발주할게요.'],
  ])('short mid-turn text with %s → hot line only', (_label, text) => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aText(text), aTool('t1')])
    expect(post(sb, 't1')).toBe(HOT_KO)
  })

  test('user asked for English this session → short English mid-turn text passes', () => {
    const sb = sandbox('ko')
    run(sb, { hook_event_name: 'UserPromptSubmit', prompt: 'please reply in English from now on', session_id: 's1' })
    write(sb, [userPrompt('please reply in English from now on'), aText('Verify and commit.'), aTool('t1')])
    expect(post(sb, 't1')).toBeNull() // T-1726: the prompt printed the lines; the 1st call is not due
  })

  test('sidechain text, unknown tool id, missing transcript → hot line only', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('진행해줘'), aText(ENGLISH_AFTER_WORKER, true), aTool('t1')])
    expect(post(sb, 't1', { session_id: 'sa' })).toBe(HOT_KO)
    write(sb, [userPrompt('진행해줘'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 'zzz', { session_id: 'sb' })).toBe(HOT_KO)
    fs.rmSync(sb.transcript)
    expect(post(sb, 't1', { session_id: 'sc' })).toBe(HOT_KO)
  })

  test('no stored language and no chat request → never judged', () => {
    const sb = sandbox(null)
    write(sb, [userPrompt('go'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).not.toContain('[prdt lang check]')
  })

  test('a non-PO PostToolUse prints nothing', () => {
    const sb = sandbox('ko')
    write(sb, [userPrompt('go'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1', { agent_type: 'prdt-developer' })).toBeNull()
  })
})

describe('T-1317 · T-1644 · T-1656: a language asked for in chat outranks stored user.lang', () => {
  function prompt(sb: Sb, text: string, sid = 's1') {
    run(sb, { hook_event_name: 'UserPromptSubmit', prompt: text, session_id: sid })
  }
  function stop(sb: Sb, reply: string, sid = 's1') {
    const out = run(sb, { hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, last_assistant_message: reply, session_id: sid })
    return out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext as string : null
  }

  test('"영어로 답해줘" with user-lang=ko → English passes, Korean is flagged as not lang=en (mid-turn and Stop)', () => {
    const sb = sandbox('ko')
    prompt(sb, '이번 세션은 영어로 답해줘')
    write(sb, [userPrompt('이번 세션은 영어로 답해줘'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBeNull()
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    write(sb, [userPrompt('ok'), aText(KOREAN + ' 그리고 다음 단계도 이어서 바로 진행할게요.'), aTool('t2')])
    expect(post(sb, 't2')).toBe(NOTICE('en'))
  })

  test('T-1644: explicit ask → that reply passes the Stop check; no ask → bounced as before', () => {
    const sb = sandbox('ko')
    prompt(sb, 'answer in English please')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    const sb2 = sandbox('ko')
    prompt(sb2, '진행해줘')
    expect(stop(sb2, ENGLISH_AFTER_WORKER)).toContain('[prdt lang check] reply above is not in lang=ko.')
  })

  test('T-1644: the next message without an ask is judged by stored user.lang again; user.lang untouched', () => {
    const sb = sandbox('ko')
    prompt(sb, '영어로 설명해줘')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1'))).toBe(false)
    prompt(sb, '좋아, 다음 거 진행해')
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('[prdt lang check] reply above is not in lang=ko.')
    write(sb, [userPrompt('좋아, 다음 거 진행해'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(NOTICE('ko'))
    expect(fs.readFileSync(path.join(sb.home, 'user-lang'), 'utf8')).toBe('ko\n')
  })

  test.each([
    '앞으로 영어로 답해줘',
    '계속 영어로 말해줘',
    'from now on, answer in English',
    'please reply in English from now on',
  ])('T-1656 A: a lasting ask holds for the rest of the session: %s', text => {
    const sb = sandbox('ko')
    prompt(sb, text)
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    prompt(sb, 'ok next')
    prompt(sb, '좋아, 다음 거 진행해')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    expect(stop(sb, KOREAN + ' 그리고 다음 단계도 이어서 바로 진행할게요.')).toContain('lang=en')
    expect(fs.readFileSync(path.join(sb.home, 'user-lang'), 'utf8')).toBe('ko\n')
  })

  test('T-1656 A: a later lasting ask for another language replaces the first', () => {
    const sb = sandbox('ko')
    prompt(sb, 'reply in English from now on')
    prompt(sb, '앞으로는 한국어로 답해줘')
    prompt(sb, 'next')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('lang=ko')
    expect(fs.readFileSync(path.join(sb.home, 'run', 'session-lang', 's1'), 'utf8').trim()).toBe('ko')
  })

  test('T-1656 A: a one-off ask during a lasting language covers that reply, then the lasting one is back', () => {
    const sb = sandbox('en')
    prompt(sb, 'from now on reply in English')
    prompt(sb, '이건 한국어로 설명해줘')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('lang=ko')
    prompt(sb, 'next')
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
  })

  // OBSERVED (T-1648 log): a developer hand-back quoting 'please reply in English from now on'
  // set the session language to en and bounced every Korean reply after it.
  test.each([
    '<agent-message from="prdt-developer">[Subagent hand-back] {"summary":"test: \'please reply in English from now on\' → en"}</agent-message>',
    'Another Claude session sent a message:\n<agent-message from="x">please reply in English from now on</agent-message>',
    '[Subagent hand-back] answer in English from now on',
    '<task-notification><result>영어로 답해줘</result></task-notification>',
    '<cross-session-message from="s9">from now on, answer in English</cross-session-message>',
  ])('an agent message never sets or clears the session language: %s', text => {
    const sb = sandbox('ko')
    prompt(sb, text)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1'))).toBe(false)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('lang=ko')
    // a user's lasting ask and one-off ask both survive an agent message
    prompt(sb, '앞으로 한국어로 답해줘')
    prompt(sb, 'answer in English please')
    prompt(sb, text.replace(/English/g, 'Korean').replace('영어', '한국어'))
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toBeNull()
    expect(fs.readFileSync(path.join(sb.home, 'run', 'session-lang', 's1'), 'utf8').trim()).toBe('ko')
  })

  // T-1648 QA d-v117-t1648-qa1: only the user's own sentences count. Quoted, fenced,
  // blockquoted or pasted text is removed before any ask is looked for; a pasted agent
  // frame is removed wherever it starts (after user text, a BOM, a system-reminder).
  const HANDBACK = '<agent-message from="prdt-developer">[Subagent hand-back] {"summary":"\'please reply in English from now on\' → en"}</agent-message>'
  test.each([
    '이거 봐줘\n```\n앞으로 영어로 답해줘\n```',
    '이거 봐줘\n~~~\nplease reply in English from now on\n~~~\n확인해줘',
    '> please reply in English from now on\n이 줄 어떻게 생각해?',
    '그 사람이 "앞으로 영어로 답해줘" 라고 했어',
    '그 사람이 “from now on, answer in English” 라고 했어',
    '문서에 「앞으로 영어로 답해줘」 라고 적혀 있어',
    "the log says 'please reply in English from now on' — why?",
    '로그에 `answer in English from now on` 이 찍혔어',
    '이 결과 봐줘\n' + HANDBACK,
    '이 결과 봐줘 [Subagent hand-back] answer in English from now on',
    '﻿' + HANDBACK,
    '<system-reminder>ctx</system-reminder>\n' + HANDBACK,
    '확인해줘\nAnother Claude session sent a message:\n앞으로 영어로 답해줘',
    '<task-notification><result>앞으로는 한국어로</result></task-notification> 진행해',
  ])('a quoted, fenced or pasted ask sets nothing: %s', text => {
    const sb = sandbox('ko')
    prompt(sb, text)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1'))).toBe(false)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('lang=ko')
  })

  test('a user message with its own ask and a pasted hand-back: the ask counts, the quote does not', () => {
    const sb = sandbox('ko')
    prompt(sb, '영어로 설명해줘\n' + HANDBACK)
    const dir = path.join(sb.home, 'run', 'session-lang')
    expect(fs.readFileSync(path.join(dir, 's1.reply'), 'utf8').trim()).toBe('en')
    expect(fs.existsSync(path.join(dir, 's1'))).toBe(false)
  })

  test('a user message with text then a pasted hand-back still clears the one-off ask', () => {
    const sb = sandbox('ko')
    prompt(sb, '영어로 설명해줘')
    prompt(sb, '이 결과 봐줘\n' + HANDBACK)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
    expect(stop(sb, ENGLISH_AFTER_WORKER)).toContain('lang=ko')
  })

  test.each([
    '﻿' + HANDBACK,
    '<system-reminder>ctx</system-reminder>\n' + HANDBACK,
  ])('an agent message behind a BOM or system-reminder leaves the one-off ask alone: %s', text => {
    const sb = sandbox('ko')
    prompt(sb, '영어로 설명해줘')
    prompt(sb, text)
    expect(fs.readFileSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'), 'utf8').trim()).toBe('en')
  })

  test('English request phrasing, then a later Korean request: the latest one wins', () => {
    const sb = sandbox('ko')
    prompt(sb, 'please reply in English from now on')
    write(sb, [userPrompt('x'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBeNull()
    prompt(sb, '다시 한국어로 말해줘')
    expect(post(sb, 't1')).toBe(NOTICE('ko'))
  })

  test('the request holds for its own session only', () => {
    const sb = sandbox('ko')
    prompt(sb, '영어로 대답해', 'other')
    write(sb, [userPrompt('x'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(HOT_KO + '\n' + NOTICE('ko'))
  })

  test('a task about English text is not a chat-language request', () => {
    const sb = sandbox('ko')
    prompt(sb, 'README 를 영어로 번역해서 translate it into English 해줘')
    write(sb, [userPrompt('x'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(NOTICE('ko'))
  })

  test('no stored language: a chat request alone turns the check on', () => {
    const sb = sandbox(null)
    prompt(sb, 'answer in Korean please')
    write(sb, [userPrompt('x'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toContain(NOTICE('ko'))
  })

  // T-1307 QA qa1 fail rows: a task on text, a how-to, or a negated ask never switches.
  // When unsure, no switch: a missed switch costs one rewrite, a wrong one flags the
  // user's own language for that reply.
  test.each([
    'Translate your answer to English',
    'Translate my reply to English for the client',
    '이 문장 영어로 바꿔줘',
    '영어로 말하는 법 알려줘',
    'Write a reply in English to this customer email',
    '고객 메일에 영어로 답장 써줘',
    "Don't reply in English.",
    'how do I talk to Korean users about this feature?',
    'README 를 영어로 번역해줘',
    'translate it into English',
    // qa2: questions, permission asks and a task with an object stay unswitched
    '영어로 말해도 돼?',
    '커밋 메시지는 영어로 해줘',
    'Do you speak Korean?',
    '그 사람한테 영어로 말해야 하나?',
    '이 문장 영어로 설명해줘',
  ])('not a chat-language ask: %s', text => {
    const sb = sandbox('ko')
    prompt(sb, text)
    write(sb, [userPrompt(text), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(NOTICE('ko'))
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1'))).toBe(false)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
  })

  test.each([
    ['Please reply in English from now on.', 'en', true],
    ['영어로 대답해줘', 'en', false],
    ['앞으로 영어로만 답해', 'en', true],
    ['switch to English please', 'en', false],
    ['Can you answer in English?', 'en', false],
    ['한국어로 답해줘', 'ko', false],
    // qa2: clear asks the first matcher missed
    ['From now on, speak English.', 'en', true],
    ["Let's switch back to Korean.", 'ko', false],
    ['영어로 대화하자', 'en', false],
    // T-1644 / T-1656 decision examples
    ['영어로 설명해줘', 'en', false],
    ['answer in English', 'en', false],
    ['계속 영어로 답해줘', 'en', true],
    ['reply in English going forward', 'en', true],
    ['한국어로 해줘', 'ko', false],
    // T-1648 qa1: the lasting marker binds to the ask's own clause
    ['계속 진행하고 영어로 설명해줘', 'en', false],
    ['항상 테스트 돌리고 영어로 설명해줘', 'en', false],
    ['always run the tests and answer in English', 'en', false],
    ['앞으로 영어로 답해줘', 'en', true],
    ['영어로 답해주고 계속 진행해', 'en', false],
    // T-1648 qa1: verb-less asks (decision T-1656's own wording)
    ['앞으로 영어로', 'en', true],
    ['앞으로 영어로만', 'en', true],
    ['앞으로는 한국어로', 'ko', true],
    ['영어로', 'en', false],
    ['좋아. 앞으로 영어로.', 'en', true],
    // T-1648 qa2: a lasting marker counts only right before the language phrase (Korean) or
    // inside the same short ask (English); a marker on another clause leaves the ask one-off
    ['계속 진행해, 영어로 설명해줘', 'en', false],
    ['계속 진행해 영어로 설명해줘', 'en', false],
    ['계속 해줘, 영어로 답해줘', 'en', false],
    ['always run the tests, answer in English', 'en', false],
    ['앞으로는 한국어로 답해줘', 'ko', true],
    ['지금부터 영어로 답해줘', 'en', true],
    ['answer in English from now on', 'en', true],
    ['reply in English from now on', 'en', true],
  ])('a chat-language ask switches: %s', (text, lang, lasting) => {
    const sb = sandbox(lang === 'en' ? 'ko' : 'en')
    prompt(sb, text)
    const dir = path.join(sb.home, 'run', 'session-lang')
    expect(fs.readFileSync(path.join(dir, lasting ? 's1' : 's1.reply'), 'utf8').trim()).toBe(lang)
    expect(fs.existsSync(path.join(dir, lasting ? 's1.reply' : 's1'))).toBe(false)
    write(sb, [userPrompt(text), aText(lang === 'en' ? KOREAN + ' 그리고 다음 단계도 이어서 바로 진행할게요.' : ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(NOTICE(lang))
  })

  // T-1648 qa2: own text is found on the whole prompt first, the length cap applies after —
  // a long quote never pushes the user's ask out, and a cap never splits a quoted span.
  test('an ask after 160 blockquoted lines still counts', () => {
    const sb = sandbox('ko')
    const quote = Array.from({ length: 160 }, (_, i) => `> line ${i} ` + 'x'.repeat(60)).join('\n')
    prompt(sb, quote + '\n\n앞으로 영어로 답해줘')
    expect(fs.readFileSync(path.join(sb.home, 'run', 'session-lang', 's1'), 'utf8').trim()).toBe('en')
  })

  test('an ask inside a long quoted span crossing the length cap sets nothing', () => {
    const sb = sandbox('ko')
    prompt(sb, '이거 봐줘 "' + 'a '.repeat(3980) + 'please reply in English from now on ' + 'b '.repeat(100) + '"')
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1'))).toBe(false)
    expect(fs.existsSync(path.join(sb.home, 'run', 'session-lang', 's1.reply'))).toBe(false)
  })

  test('T-1693: the ask is written without following a symlink planted at its temp name', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'session-lang')
    const victim = path.join(sb.root, 'victim')
    fs.writeFileSync(victim, 'VICTIM\n')
    // a python3 shim on PATH: plants `<sid>.tmp<pid>` / `<sid>.reply.tmp<pid>` → victim, then execs python
    // under the same pid — the exact temp name the hook's python will use
    const real = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim()
    const bin = path.join(sb.root, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\nmkdir -p '${dir}'\n`
      + `ln -s '${victim}' '${dir}/s1.tmp'$$ 2>/dev/null\nln -s '${victim}' '${dir}/s1.reply.tmp'$$ 2>/dev/null\n`
      + `exec '${real}' "$@"\n`)
    fs.chmodSync(path.join(bin, 'python3'), 0o755)
    for (const [text, file, lang] of [['reply in English from now on', 's1', 'en'], ['이번만 한국어로 답해줘', 's1.reply', 'ko']]) {
      execFileSync('bash', [sb.hook], {
        input: JSON.stringify({ session_id: 's1', cwd: sb.proj, transcript_path: sb.transcript, hook_event_name: 'UserPromptSubmit', prompt: text }),
        encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: sb.root, PRDT_HOME: sb.home, LC_ALL: '', LC_MESSAGES: '', LANG: 'C' },
      })
      expect(fs.readFileSync(victim, 'utf8')).toBe('VICTIM\n')
      const p = path.join(dir, file)
      expect(fs.lstatSync(p).isFile()).toBe(true)
      expect(fs.readFileSync(p, 'utf8').trim()).toBe(lang)
    }
  })

  test('the session-lang entry is read only when it is a regular file (symlink, FIFO ignored)', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'session-lang')
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(sb.root, 'elsewhere')
    fs.writeFileSync(target, 'en\n')
    fs.symlinkSync(target, path.join(dir, 's1'))
    write(sb, [userPrompt('x'), aText(ENGLISH_AFTER_WORKER), aTool('t1')])
    expect(post(sb, 't1')).toBe(HOT_KO + '\n' + NOTICE('ko'))
    fs.rmSync(path.join(dir, 's1'))
    execFileSync('mkfifo', [path.join(dir, 's1')])
    expect(post(sb, 't1')).toBe(NOTICE('ko'))
  })
})

// T-1726: the two hot lines ride a PO PostToolUse on a schedule, not on every call.
describe('T-1726: hot-line schedule', () => {
  const FORM = '[prdt form=outline]'
  const countFile = (sb: Sb, sid = 's1') => path.join(sb.home, 'run', 'hot-lines', sid)
  const prompt = (sb: Sb, sid = 's1') =>
    run(sb, { hook_event_name: 'UserPromptSubmit', prompt: '진행해줘', session_id: sid })
  const bash = (sb: Sb, command: string, sid = 's1') =>
    post(sb, 't', { session_id: sid, tool_input: { command } })

  test('the prompt prints the reply line and resets the count to 0', () => {
    const sb = sandbox('ko')
    expect(prompt(sb)).toContain('[prdt reply]')
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('0')
  })

  test('after a prompt: calls 1 and 2 print nothing, call 3 prints the reply line and resets', () => {
    const sb = sandbox('ko')
    prompt(sb)
    expect(bash(sb, 'ls')).toBeNull()
    expect(bash(sb, 'ls')).toBeNull()
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('0')
    expect(bash(sb, 'ls')).toBeNull()
  })

  test('a missing count file counts as due, and the file is then written', () => {
    const sb = sandbox('ko')
    expect(fs.existsSync(countFile(sb))).toBe(false)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(fs.existsSync(countFile(sb))).toBe(true)
    expect(bash(sb, 'ls')).toBeNull()
  })

  // a stub resolver: `--binding` prints a form=outline binding and logs each call
  function bindForm(sb: Sb) {
    const log = path.join(sb.root, 'resolver.log')
    fs.writeFileSync(path.join(path.dirname(sb.hook), 'prdt-audience-inject.sh'),
      `#!/usr/bin/env bash\necho "$1" >> '${log}'\n`
      + `[ "$1" = "--binding" ] && echo '[prdt register] form=outline \u2014 governs user-chat. x'\nexit 0\n`)
    return log
  }

  test('a `prdt wordlist check` call prints both lines when not due and resets the count (T-1742)', () => {
    const sb = sandbox('ko')
    bindForm(sb)
    prompt(sb)
    expect(bash(sb, 'ls')).toBeNull()
    const out = bash(sb, 'prdt wordlist check --lang ko -') as string
    expect(out.startsWith(HOT_KO + '\n' + FORM)).toBe(true)
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('0')
    expect(bash(sb, 'ls')).toBeNull()
    expect(bash(sb, 'ls')).toBeNull()
  })

  test('another call that is not due prints nothing and never starts the form resolver', () => {
    const sb = sandbox('ko')
    const log = bindForm(sb)
    prompt(sb)
    fs.rmSync(log, { force: true })
    expect(bash(sb, 'ls')).toBeNull()
    expect(fs.existsSync(log)).toBe(false)
  })

  test('a due call prints both lines while form=outline is bound', () => {
    const sb = sandbox('ko')
    bindForm(sb)
    const out = bash(sb, 'ls') as string
    expect(out.startsWith(HOT_KO + '\n' + FORM)).toBe(true)
  })

  test('two sessions keep separate counts', () => {
    const sb = sandbox('ko')
    prompt(sb, 'sa')
    prompt(sb, 'sb')
    expect(bash(sb, 'ls', 'sa')).toBeNull()
    expect(bash(sb, 'ls', 'sa')).toBeNull()
    expect(bash(sb, 'ls', 'sb')).toBeNull()
    expect(bash(sb, 'ls', 'sa')).toBe(HOT_KO)
    expect(bash(sb, 'ls', 'sb')).toBeNull()
    expect(fs.readFileSync(countFile(sb, 'sb'), 'utf8')).toBe('2')
  })

  test('a FIFO, directory or symlink at the count path is due and never blocks the hook', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'hot-lines')
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('mkfifo', [countFile(sb)])
    const t0 = Date.now()
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(fs.lstatSync(countFile(sb)).isFile()).toBe(true)
    fs.rmSync(countFile(sb))
    fs.mkdirSync(countFile(sb))
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    fs.rmSync(countFile(sb), { recursive: true })
    const target = path.join(sb.root, 'outside-count')
    fs.writeFileSync(target, '1')
    fs.symlinkSync(target, countFile(sb))
    expect(bash(sb, 'ls')).toBe(HOT_KO)
  })

  test('a symlinked count file is replaced, never written through', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'hot-lines')
    fs.mkdirSync(dir, { recursive: true })
    const victim = path.join(sb.root, 'victim')
    fs.writeFileSync(victim, 'VICTIM\n')
    fs.symlinkSync(victim, countFile(sb))
    prompt(sb)
    bash(sb, 'ls')
    expect(fs.readFileSync(victim, 'utf8')).toBe('VICTIM\n')
    expect(fs.lstatSync(countFile(sb)).isFile()).toBe(true)
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('1')
  })

  test('a symlinked run/hot-lines dir is never written through; the lines print on every call', () => {
    const sb = sandbox('ko')
    const outside = path.join(sb.root, 'outside-dir')
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(sb.home, 'run'))
    fs.symlinkSync(outside, path.join(sb.home, 'run', 'hot-lines'))
    prompt(sb)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  test('a read-only count file still comes due within 3 calls', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'hot-lines')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(countFile(sb), '1')
    fs.chmodSync(countFile(sb), 0o444)
    const outs = [bash(sb, 'ls'), bash(sb, 'ls'), bash(sb, 'ls')]
    expect(outs).toContain(HOT_KO)
  })

  test('a read-only hot-lines dir prints on every call', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'hot-lines')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(countFile(sb), '1')
    fs.chmodSync(dir, 0o555)
    try {
      expect(bash(sb, 'ls')).toBe(HOT_KO)
      expect(bash(sb, 'ls')).toBe(HOT_KO)
    } finally {
      fs.chmodSync(dir, 0o755)
    }
  })

  test.each(['-5', '-9999999', '99', 'abc', ''])('a stored value %j outside 0..2 is due at once', (v) => {
    const sb = sandbox('ko')
    fs.mkdirSync(path.join(sb.home, 'run', 'hot-lines'), { recursive: true })
    fs.writeFileSync(countFile(sb), v)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('0')
  })

  test('a prompt sweeps count files older than the session-lang keep age', () => {
    const sb = sandbox('ko')
    const dir = path.join(sb.home, 'run', 'hot-lines')
    fs.mkdirSync(dir, { recursive: true })
    const old = path.join(dir, 'old-sid')
    const fresh = path.join(dir, 'fresh-sid')
    fs.writeFileSync(old, '1')
    fs.writeFileSync(fresh, '1')
    const t = Date.now() / 1000 - 31 * 86400
    fs.utimesSync(old, t, t)
    prompt(sb)
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
    expect(fs.readFileSync(countFile(sb), 'utf8')).toBe('0')
  })

  test('an unwritable run/ dir degrades to printing on every call — no silence, no hook error', () => {
    const sb = sandbox('ko')
    fs.writeFileSync(path.join(sb.home, 'run'), 'a file where the run/ dir should be')
    expect(bash(sb, 'ls')).toBe(HOT_KO)
    expect(bash(sb, 'ls')).toBe(HOT_KO)
  })
})
