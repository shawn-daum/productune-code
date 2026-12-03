/**
 * T-1493 — rule-draft slots, checked by the PostToolUse carrier
 * prdt-wordlist-check.sh → `prdt wordlist hook` → `rule_draft_block`.
 *  A  a write under packages/core/discipline/** · scripts/hooks/** · doctrine.md
 *     (or the installed mirror) whose ticket resolves → the ticket carries
 *     목적 연결 · 장치 후보 · 자리 · 사례 결과, else ONE block naming the missing ones.
 *  D  a write touching a rule ticket's `## options` table → that table carries
 *     the four slots as columns, else ONE block.
 * Plus the replay of rows from docs/productune/artifacts/v1.17/rule-draft-user-corrections.md
 * (the "Test 1" the user asked for): each row's draft/options state rebuilt twice —
 * as written then, and with the slots filled only by what that draft said
 * ("faithful") — and the slot the user's correction was about checked against
 * what the hook flags. Every subprocess runs with a sandbox HOME + PRDT_HOME.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { copyPrdtCli } from '../helpers/copy-prdt'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const HOOK_SRC = path.join(SCRIPTS, 'hooks', 'prdt-wordlist-check.sh')

let sandbox: string
let home: string
let prdtHome: string
let project: string
let hookPath: string
let transcripts: string

beforeAll(() => {
  sandbox = tmpDir('prdt-t1493-')
  home = path.join(sandbox, 'home')
  prdtHome = path.join(home, '.prdt')
  for (const d of ['bin', 'hooks', 'discipline']) fs.mkdirSync(path.join(prdtHome, d), { recursive: true })
  fs.cpSync(path.join(CORE_ROOT, 'discipline', 'wordlist'), path.join(prdtHome, 'discipline', 'wordlist'), { recursive: true })
  copyPrdtCli(path.join(SCRIPTS, 'prdt'), path.join(prdtHome, 'bin', 'prdt'))
  fs.copyFileSync(path.join(SCRIPTS, 'prdt-messages.json'), path.join(prdtHome, 'bin', 'prdt-messages.json'))
  hookPath = path.join(prdtHome, 'hooks', 'prdt-wordlist-check.sh')
  fs.copyFileSync(HOOK_SRC, hookPath)
  fs.chmodSync(hookPath, 0o755)
  project = path.join(sandbox, 'proj')
  fs.mkdirSync(path.join(project, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(project, '.prdt', 'config.json'), '{"slug":"proj"}\n')
  fs.writeFileSync(path.join(project, '.prdt', 'po-state.json'), '{}\n')
  fs.mkdirSync(path.join(project, 'docs', 'tickets', 'v1.0'), { recursive: true })
  transcripts = path.join(sandbox, 'transcripts')
  fs.mkdirSync(transcripts, { recursive: true })
})

afterAll(() => { fs.rmSync(sandbox, { recursive: true, force: true }) })

function env(): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home, PRDT_HOME: prdtHome, CI: '1', PRDT_DISCIPLINE: '' }
}

function hook(payload: object): { out: string; code: number } {
  const r = spawnSync('bash', [hookPath], {
    cwd: project, env: env(), input: JSON.stringify(payload), encoding: 'utf-8', timeout: subprocessTimeout('hook'),
  })
  return { out: r.stdout ?? '', code: r.status ?? -1 }
}

function write(rel: string, body: string): string {
  const p = path.join(project, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body, 'utf-8')
  return p
}

type T = { purpose?: string; body?: string; options?: string; outcome?: string; feature?: boolean; id?: string }
function ticket(o: T): string {
  return [
    '---', `id: ${o.id ?? 'T-9'}`, 'slug: x', 'type: design', 'status: open',
    ...(o.feature === false ? [] : ['feature: discipline']), 'created: 2026-11-18', '---', '',
    '## problem', '', o.body ?? '', '',
    ...(o.purpose ? ['### 목적', '', `*"${o.purpose}"*`, ''] : []),
    '## options', '', o.options ?? '', '', '## related', '', '## acceptance', '', '## evidence', '',
    '## outcome', '', o.outcome ?? '', '', '## log', '- 2026-11-18 PO: 장치 후보: 로그 줄은 칸이 아님', '',
  ].join('\n')
}

const GOOD_SLOTS = [
  '- 목적 연결: 「내가 터치해야돼」 → 빈 칸을 도구가 먼저 알림',
  '- 장치 후보: 폴더 hook 빈 칸 검사 · playbook 한 줄',
  '- 자리: 행동 순간 규율 파일 편집 · 도착 순간 PostToolUse · 받는 쪽 편집한 worker · 횟수 티켓마다 한 번 · 화면 노출 없음',
  '- 사례 결과: R39 · 전 자리 칸 없음 · 후 자리 칸 알림',
].join('\n')
const PURPOSE = '항상 내가 터치해야돼 원칙이있는데'

let seq = 0
function payload(file: string, extra: Record<string, unknown> = {}, tool = 'Edit', input: Record<string, unknown> = {}) {
  seq += 1
  return {
    hook_event_name: 'PostToolUse', tool_name: tool, cwd: project, session_id: `s${seq}`,
    tool_input: { file_path: file, ...input }, tool_response: {}, ...extra,
  }
}

function worker(ctx: Record<string, unknown>, sid: string, aid: string) {
  const tp = path.join(transcripts, `${sid}.jsonl`)
  fs.writeFileSync(tp, '{}\n')
  const sub = path.join(transcripts, sid, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  const prompt = `[ctx] ${JSON.stringify(ctx)}\n\nTicket: …`
  fs.writeFileSync(path.join(sub, `agent-${aid}.jsonl`), JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n')
  return { session_id: sid, agent_id: aid, agent_type: 'prdt-designer', transcript_path: tp }
}

describe('moment A — a rule-file write whose ticket lacks slots', () => {
  test('track path names the ticket → one block naming only the missing slots, ≤ 600 B; the same edit again → silent', () => {
    write('docs/tickets/v1.0/T-31.md', ticket({ id: 'T-31', purpose: PURPOSE, outcome: '- 장치 후보: 폴더 hook 검사 · playbook 한 줄' }))
    const f = path.join(project, 'tracks', 'T-31', 'packages', 'core', 'discipline', 'po', 'habit.md')
    const p = payload(f)
    const r = hook(p)
    expect(r.code).toBe(0)
    const j = JSON.parse(r.out)
    expect(j.decision).toBe('block')
    expect(j.reason).toMatch(/^\[prdt rule-draft\] T-31 misses slot\(s\): 목적 연결 · 자리 · 사례 결과\. Add each to /)
    expect(j.reason).toContain('docs/tickets/v1.0/T-31.md')
    expect(Buffer.byteLength(j.reason, 'utf-8')).toBeLessThanOrEqual(600)
    expect(hook(p)).toEqual({ out: '', code: 0 }) // never blocks the same edit twice
  })

  test('every slot filled → 0 B', () => {
    write('docs/tickets/v1.0/T-32.md', ticket({ id: 'T-32', purpose: PURPOSE, outcome: GOOD_SLOTS }))
    const f = path.join(project, 'tracks', 'T-32', 'packages', 'core', 'scripts', 'hooks', 'prdt-x.sh')
    expect(hook(payload(f))).toEqual({ out: '', code: 0 })
  })

  test("the worker's own [ctx].ticket names the ticket for a shared-checkout edit; \"none\" and no ctx stay silent", () => {
    write('docs/tickets/v1.0/T-33.md', ticket({ id: 'T-33', purpose: PURPOSE }))
    const f = path.join(project, 'code', 'packages', 'core', 'discipline', 'designer', 'habit.md')
    const j = JSON.parse(hook(payload(f, worker({ slug: 'x', ticket: 'T-33' }, 'sa', 'a1'))).out)
    expect(j.reason).toContain('T-33 misses slot(s): 목적 연결 · 장치 후보 · 자리 · 사례 결과')
    expect(hook(payload(f, worker({ slug: 'x', ticket: 'none' }, 'sb', 'a2')))).toEqual({ out: '', code: 0 })
    expect(hook(payload(f))).toEqual({ out: '', code: 0 }) // main session, no track path
  })

  test('the installed mirror (~/.prdt/discipline, ~/.prdt/hooks) counts; [ctx].worktree names the ticket', () => {
    write('docs/tickets/v1.0/T-34.md', ticket({ id: 'T-34' }))
    const f = path.join(prdtHome, 'hooks', 'prdt-y.sh')
    const j = JSON.parse(hook(payload(f, worker({ slug: 'q', worktree: '/x/tracks/T-34' }, 'sc', 'a3'))).out)
    expect(j.reason).toContain('T-34 misses')
  })

  test('content: one mechanism, wording only, a placement without receiver, cases without after → each part named', () => {
    const half = [
      '- 목적 연결: 「터치해야돼」',
      '- 장치 후보: doctrine 한 줄',
      '- 자리: 행동 순간 초안 쓰기 · 도착 순간 SessionStart · 횟수 매 세션 · 화면 노출 없음',
      '- 사례 결과: R10 · 전 240 B',
    ].join('\n')
    write('docs/tickets/v1.0/T-35.md', ticket({ id: 'T-35', purpose: PURPOSE, outcome: half }))
    const r = JSON.parse(hook(payload(path.join(project, 'tracks', 'T-35', 'packages', 'core', 'doctrine.md'))).out)
    expect(r.reason).toContain('misses slot(s): 장치 후보 (≥2) · 자리 (받는 쪽) · 사례 결과 (before · after).')
  })

  test('n/a with a reason passes 장치 후보 and 사례 결과 (a rename or trim)', () => {
    const na = [
      '- 목적 연결: 「터치해야돼」',
      '- 장치 후보: n/a: 이름 바꾸기만',
      '- 자리: 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출: 바뀌지 않음',
      '- 사례 결과: n/a: 동작 변화 없음',
    ].join('\n')
    write('docs/tickets/v1.0/T-36.md', ticket({ id: 'T-36', purpose: PURPOSE, outcome: na }))
    expect(hook(payload(path.join(project, 'tracks', 'T-36', 'packages', 'core', 'discipline', 'a.md')))).toEqual({ out: '', code: 0 })
  })
})

describe('moment D — a rule ticket\'s `## options` table', () => {
  const OLD = '| 선택지 | 결과 예 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|---|\n| A. 막기 | x | a | b | | 권장 |\n| B. 알림 | y | c | d | | |'
  const NEW = [
    '| 선택지 | 결과 예 | 목적 연결 | 장치 | 자리 | 사례 결과 | pros | cons | trade-off | recommend |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| A. 막기 | x | 「터치」 | 게이트 | 행동 순간 발주 · 도착 순간 PreToolUse · 받는 쪽 PO · 횟수 발주마다 · 화면 노출 없음 | R39 전 → 후 | a | b | | 권장 |',
    '| B. 알림 | y | 「터치」 | 문구 | 행동 순간 답 쓰기 · 도착 순간 매 턴 | n/a: 측정 전 | c | d | | |',
  ].join('\n')

  test('a written table without the four columns → one block naming them; the same table again → silent', () => {
    const p = write('docs/tickets/v1.0/T-41.md', ticket({ id: 'T-41', options: OLD }))
    const pl = payload(p, {}, 'Write')
    const j = JSON.parse(hook(pl).out)
    expect(j.reason).toBe('[prdt rule-draft] T-41 `## options` table (A. 막기 · B. 알림) misses: 목적 연결 · 장치 후보 · 자리 · 사례 결과. '
      + 'Fill each as a column named for the slot, a filled cell per option, then continue. '
      + '목적 연결 = `### 목적` words quoted + the option\'s effect; '
      + '장치 후보 = the option\'s mechanism, ≥1 hook/gate/check/test; '
      + '자리 = 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출, each valued; '
      + '사례 결과 = `<case> · before <result> · after <result>`, or `n/a: <reason>`.')
    expect(Buffer.byteLength(j.reason, 'utf-8')).toBeLessThanOrEqual(600)
    expect(hook(pl)).toEqual({ out: '', code: 0 })
  })

  test('four columns filled → 0 B; an empty cell is named with its option; thin content is named like moment A', () => {
    const p = write('docs/tickets/v1.0/T-42.md', ticket({ id: 'T-42', options: NEW }))
    expect(hook(payload(p, {}, 'Write'))).toEqual({ out: '', code: 0 })
    const q = write('docs/tickets/v1.0/T-43.md', ticket({ id: 'T-43', options: NEW.replace('| 행동 순간 답 쓰기 · 도착 순간 매 턴 |', '|  |') }))
    expect(JSON.parse(hook(payload(q, {}, 'Write')).out).reason).toContain('misses: 자리 (empty: B. 알림).')
    const w = write('docs/tickets/v1.0/T-47.md', ticket({ id: 'T-47', options: NEW.replace('| 게이트 |', '| 문구 둘 |') }))
    expect(JSON.parse(hook(payload(w, {}, 'Write')).out).reason).toContain('misses: 장치 후보 (one not wording).')
  })

  test('an Edit that touches no options row (a log line) is silent; one that adds a row is checked', () => {
    const p = write('docs/tickets/v1.0/T-44.md', ticket({ id: 'T-44', options: OLD }))
    expect(hook(payload(p, {}, 'Edit', { new_string: '- 2026-11-18 PO: x' }))).toEqual({ out: '', code: 0 })
    expect(JSON.parse(hook(payload(p, {}, 'Edit', { new_string: '| B. 알림 | y | c | d | | |' })).out).decision).toBe('block')
  })

  test('a ticket that is not a rule ticket (no feature: discipline, names no rule path) is never checked', () => {
    const p = write('docs/tickets/v1.0/T-45.md', ticket({ id: 'T-45', options: OLD, feature: false }))
    expect(hook(payload(p, {}, 'Write'))).toEqual({ out: '', code: 0 })
    const q = write('docs/tickets/v1.0/T-46.md', ticket({ id: 'T-46', options: OLD, feature: false, body: 'packages/core/scripts/hooks/prdt-lane-check.sh 판정' }))
    expect(JSON.parse(hook(payload(q, {}, 'Write')).out).decision).toBe('block')
  })
})

describe('clean path — not a rule draft', () => {
  test('code, tests and product docs → 0 B, exit 0', () => {
    for (const rel of ['src/a.ts', 'packages/core/test/scripts/x.test.ts', 'packages/core/scripts/prdt_cli.py', 'docs/artifacts/v1.0/a.md']) {
      const p = write(rel, 'x\n')
      expect(hook(payload(p, worker({ ticket: 'T-33' }, `c${rel.length}`, 'a9')))).toEqual({ out: '', code: 0 })
    }
  })

  test('a payload with no rule path and no docs path exits before python (fork-0 filter in the hook)', () => {
    // A python3 shim first on PATH counts starts; the hook must start none for a
    // payload that names no rule path, no docs path and no override file_path.
    const shimDir = path.join(sandbox, 'shim')
    const counter = path.join(sandbox, 'python-starts')
    fs.mkdirSync(shimDir, { recursive: true })
    const shim = path.join(shimDir, 'python3')
    fs.writeFileSync(shim, `#!/bin/sh\necho start >> '${counter}'\ncat >/dev/null\nexit 0\n`)
    fs.chmodSync(shim, 0o755)
    const starts = (pl: object): number => {
      fs.rmSync(counter, { force: true })
      const r = spawnSync('bash', [hookPath], {
        cwd: project, env: { ...env(), PATH: `${shimDir}:${process.env.PATH}` },
        input: JSON.stringify(pl), encoding: 'utf-8', timeout: subprocessTimeout('hook'),
      })
      expect(r.status).toBe(0)
      return fs.existsSync(counter) ? fs.readFileSync(counter, 'utf-8').split('\n').filter(Boolean).length : 0
    }
    // control: a rule path does start python3 (proves the shim sees starts)
    expect(starts(payload(path.join(project, 'packages', 'core', 'discipline', 'x.md')))).toBe(1)
    // no rule path, no docs path
    expect(starts(payload(path.join(project, 'src', 'a.ts')))).toBe(0)
    // an override path named only in content, not in file_path
    expect(starts(payload(path.join(project, 'src', 'a.ts'), {}, 'Write', { content: 'see /.prdt/overrides/developer.md' }))).toBe(0)
  })
})

// ── Test 1: replay of the user's corrections ────────────────────────────────
// slot = the slot the correction was about (null: the correction is about the
// text itself — length, examples, language, negation — no slot holds it; those
// are design §7 ticket a's content checks). as / faith = the expected verdict
// (true = the hook flags that slot) for the as-written and the faithful state.
type Row = { id: string; moment: 'A' | 'D'; slot: string | null; as: string; faith: string; asCaught: boolean; faithCaught: boolean }
const full = (over: Record<string, string | null>) => {
  const base: Record<string, string> = {
    '목적 연결': '- 목적 연결: 「터치해야돼」',
    '장치 후보': '- 장치 후보: hook 검사 · playbook 한 줄',
    '자리': '- 자리: 행동 순간 초안 쓰기 · 도착 순간 PostToolUse · 받는 쪽 Designer · 횟수 편집마다 · 화면 노출 없음',
    '사례 결과': '- 사례 결과: 사례 1 · 전 걸림 · 후 안 걸림',
  }
  return Object.entries({ ...base, ...over }).filter(([, v]) => v !== null).map(([, v]) => v).join('\n')
}
const A = (body: string, faithOver: Record<string, string | null>, purpose = PURPOSE) => ({
  as: ticket({ purpose, body }), faith: ticket({ purpose, body, outcome: full(faithOver) }),
})
const D = (purpose: string, asTable: string, faithTable: string) => ({
  as: ticket({ purpose, options: asTable }), faith: ticket({ purpose, options: faithTable }),
})
const H = '| 선택지 | 결과 예 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|---|\n'
const HF = '| 선택지 | 결과 예 | 목적 연결 | 장치 | 자리 | 사례 결과 | recommend |\n|---|---|---|---|---|---|---|\n'

const ROWS: Row[] = [
  { id: 'R02', moment: 'A', slot: '자리', ...A('resolver 예외 구절 (prdt-audience-inject.sh:358, 매 턴 +150 B)',
    { '자리': '- 자리: 도착 순간 UserPromptSubmit · 받는 쪽 PO · 횟수 매 턴 +150 B · 화면 노출 없음' }), asCaught: true, faithCaught: true },
  { id: 'R04', moment: 'D', slot: '자리', ...D('stop훅에 이 포시 안나오게할수있어',
    H + '| A. Stop 그대로 | x | | | | |\n| B. 다음 턴 시작 알림 (UserPromptSubmit additionalContext) | y | | | | 권장 |',
    HF + '| A. Stop 그대로 | x | 「포시 안나오게」 | Stop hook | Stop | n/a: 측정 전 | |\n| B. 다음 턴 알림 | y | 「포시 안나오게」 | UserPromptSubmit hook | 다음 턴 UserPromptSubmit | n/a: 측정 전 | 권장 |'),
    asCaught: true, faithCaught: true },
  { id: 'R06', moment: 'A', slot: '자리', ...A('inject-edit 초안이 훅 문자열 7곳에 `lang=ko`',
    { '자리': '- 자리: 행동 순간 최종 답 쓰기 · 도착 순간 훅 문자열 7곳 · 받는 쪽 PO · 횟수 매 턴 · 화면 노출 없음' }), asCaught: true, faithCaught: false },
  { id: 'R09', moment: 'A', slot: '목적 연결', ...A('초안 1: doctrine #7 「User outcome over output」 을 다듬음',
    { '목적 연결': '- 목적 연결: 사용자 성과를 더 분명히' }, 'ㅇㅇ 너 아직도 문제해결을 못하는구나 어떻게하지 이걸'), asCaught: true, faithCaught: true },
  { id: 'R10', moment: 'A', slot: null, ...A('초안 2: belief #8, 240 B', {}), asCaught: false, faithCaught: false },
  { id: 'R13', moment: 'A', slot: '장치 후보', ...A('doctrine #8 줄 (문구로만 지시)',
    { '장치 후보': '- 장치 후보: doctrine 한 줄' }), asCaught: true, faithCaught: true },
  { id: 'R14', moment: 'A', slot: '자리', ...A('문제 틀 줄을 doctrine 에 둠',
    { '자리': '- 자리: 도착 순간 SessionStart (doctrine) · 받는 쪽 모든 persona · 횟수 매 세션 · 화면 노출 없음' }), asCaught: true, faithCaught: true },
  { id: 'R17', moment: 'D', slot: '장치 후보', ...D('1~3 을 지키게',
    H + '| A. 1~3 을 막는 티켓 (PO head 문구) | x | | | | 권장 |\n| B. 그대로 | y | | | | |',
    HF + '| A. PO head 문구 | x | 「1~3 을 지키게」 | PO head 문구 | 행동 순간 발주 · 도착 SessionStart | n/a: 측정 전 | 권장 |\n| B. 그대로 | y | 「1~3 을 지키게」 | 문구 그대로 | 같음 | n/a: 변화 없음 | |'),
    asCaught: true, faithCaught: true },
  { id: 'R19', moment: 'A', slot: '사례 결과', ...A('금지어 목록에 「옛」 한 글자',
    { '사례 결과': '- 사례 결과: 「옛 → 새」 를 잡음' }), asCaught: true, faithCaught: true },
  { id: 'R22', moment: 'A', slot: null, ...A('PO habit 「Never to the user」 줄에 never 로 3곳 추가 (+340 B)', {}), asCaught: false, faithCaught: false },
  { id: 'R23', moment: 'A', slot: '사례 결과', ...A('금지어 「합치다」 활용형 전부 잡아 merge 로',
    { '사례 결과': null }), asCaught: true, faithCaught: true },
  { id: 'R32', moment: 'A', slot: null, ...A('define-entry +1,518 B · scope-challenge +613 B', {}), asCaught: false, faithCaught: false },
  { id: 'R36', moment: 'A', slot: '자리', ...A('Developer habit hot 줄 +258 B',
    { '자리': '- 자리: 도착 순간 developer habit (SubagentStart) · 받는 쪽 developer · 횟수 매 발주 +258 B · 화면 노출 없음' }), asCaught: true, faithCaught: true },
  { id: 'R38', moment: 'A', slot: '자리', ...A('선택지 B 비용 「PO 세션마다 +127 B (PO 는 모든 역할의 메뉴를 실음)」',
    { '자리': '- 자리: 도착 순간 PO SessionStart 메뉴 · 받는 쪽 PO · 횟수 PO 세션마다 +127 B · 화면 노출 없음' }), asCaught: true, faithCaught: true },
  { id: 'R39', moment: 'D', slot: '자리', ...D('지금 사용자한테 결정사항이나 요청사항이있는건가',
    H + '| A. 정규식 판정 1차 | x | | | | |\n| B. 정규식 2차 | x | | | | |\n| C. 정규식 3차 | x | | | | |\n| D. Stop 모델 판정 | y | | | | 권장 |',
    HF + '| A. 정규식 1차 | x | 「결정사항이나 요청사항」 | Stop hook | Stop | n/a | |\n| D. Stop 모델 판정 | y | 「결정사항이나 요청사항」 | Stop hook | Stop | n/a | 권장 |'),
    asCaught: true, faithCaught: true },
  { id: 'R47', moment: 'A', slot: '사례 결과', ...A('질문 검사 판정 (범위 · 방향 · 규칙 → 결정 티켓)',
    { '사례 결과': '- 사례 결과: 만든 문장 14 · 전 14/14 · 후 0/14' }), asCaught: true, faithCaught: false },
  { id: 'R49', moment: 'D', slot: '목적 연결', ...D('되도않는 스탑 훅 없애기',
    H + '| A. 재질문 판정만 제거 | x | | | | 권장 |\n| B. Stop 전체 끄기 | y | | | | |\n| C. 범위 고치기 | z | | | | |',
    HF + '| A. 재질문 판정 제거 | x | 「스탑 훅 없애기」 | Stop hook 판정 | Stop | n/a | 권장 |\n| B. Stop 끄기 | y | 「스탑 훅 없애기」 | Stop hook 제거 | Stop | n/a | |'),
    asCaught: true, faithCaught: false },
  { id: 'R53', moment: 'A', slot: '사례 결과', ...A('「push · 배포 · 삭제처럼 되돌리기 비싼 행동 ──▶ 지금과 같음」',
    { '사례 결과': null }), asCaught: true, faithCaught: true },
  { id: 'R55', moment: 'A', slot: '목적 연결', ...A('사례 표 (지금 판정 · 규칙 열)',
    { '목적 연결': null }, '내가 결정을 티켓으로 만들자고한 why는'), asCaught: true, faithCaught: true },
  { id: 'R60', moment: 'A', slot: null, ...A('판정 문안 14줄 (새 줄에 예시 문장)', {}), asCaught: false, faithCaught: false },
  { id: 'R64', moment: 'A', slot: '자리', ...A('업데이트 건너뛴 이유 문구 1-1 ~ 1-4 (`prdt` 첫 줄)',
    { '자리': '- 자리: 행동 순간 업데이트 확인 · 도착 순간 prdt 첫 줄 · 받는 쪽 사용자 · 횟수 건너뛸 때마다' }), asCaught: true, faithCaught: true },
  { id: 'R68', moment: 'A', slot: null, ...A('원칙 블록 (한국어 원문 5줄)', {}), asCaught: false, faithCaught: false },
  { id: 'R71', moment: 'A', slot: '장치 후보', ...A('장치 후보 둘 (발주 블록 · 검사)',
    { '장치 후보': '- 장치 후보: 발주 블록 · 반환 검사' }), asCaught: true, faithCaught: false },
  { id: 'R74', moment: 'A', slot: '사례 결과', ...A('D 기준 「merge 시험이 전체의 절반 넘게 골린 파일」',
    { '사례 결과': null }), asCaught: true, faithCaught: true },
  { id: 'R78', moment: 'A', slot: '장치 후보', ...A('게이트가 slug 불일치를 소리 없이 통과 → 막기',
    { '장치 후보': '- 장치 후보: 게이트에서 막기' }), asCaught: true, faithCaught: true },
  { id: 'R80', moment: 'A', slot: '목적 연결', ...A('원칙 목록 (hot/cold · prompt/hook · caveman · 예시 · 부정형), 측정은 형식만',
    { '목적 연결': '- 목적 연결: hot/cold · prompt/hook · caveman · 예시 · 부정형' }), asCaught: true, faithCaught: true },
]

describe('Test 1 — replay of the user\'s corrections (rule-draft-user-corrections.md)', () => {
  let got: { as: string[]; faith: string[] }[]

  beforeAll(() => {
    const py = [
      'import sys, json',
      `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})`,
      'import prdt_cli as p',
      'rows = json.load(sys.stdin)',
      'def flags(r, md):',
      '    if r["moment"] == "A":',
      '        return p.rule_draft_missing_a(md)',
      '    return [m for _n, ms in p.rule_draft_missing_d(md) for m in ms]',
      'print(json.dumps([{"as": flags(r, r["as"]), "faith": flags(r, r["faith"])} for r in rows], ensure_ascii=False))',
    ].join('\n')
    const r = spawnSync('python3', ['-c', py], { env: env(), input: JSON.stringify(ROWS), encoding: 'utf-8', timeout: subprocessTimeout('cli') })
    expect(r.stderr).toBe('')
    got = JSON.parse(r.stdout)
  })

  test('≥ 20 rows, the design\'s walked rows included', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(20)
    for (const id of ['R06', 'R10', 'R32', 'R36', 'R38', 'R60', 'R68', 'R19', 'R47', 'R39', 'R49']) {
      expect(ROWS.map((r) => r.id)).toContain(id)
    }
  })

  test.each(ROWS.map((r, i) => [r.id, i] as const))('%s', (_id, i) => {
    const row = ROWS[i]
    // a D row counts only what moment D flags: the user saw the options before any rule edit
    const hit = (list: string[]) => row.slot !== null && list.some((m) => m.startsWith(row.slot as string))
    expect({ as: hit(got[i].as), faith: hit(got[i].faith) }).toEqual({ as: row.asCaught, faith: row.faithCaught })
  })

  test('report table (printed for the hand-back)', () => {
    const lines = ROWS.map((r, i) => `${r.id}\t${r.moment}\t${r.slot ?? '-'}\tas=${r.asCaught ? 'caught' : 'not'}\tfaithful=${r.faithCaught ? 'caught' : 'not'}\t${got[i].faith.join(' / ') || '(none)'}`)
    if (process.env.T1493_REPORT) fs.writeFileSync(process.env.T1493_REPORT, lines.join('\n') + '\n')
    expect(lines.length).toBe(ROWS.length)
  })
})
