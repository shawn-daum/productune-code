/**
 * fork-shape.test.ts — T-617: a fork put to the user is judged per PART of the reply.
 *
 * Every decision ask finds its own option set, so a fork at the tail of a long report is
 * judged as a fork; the engine is `prdt wordlist check -`, the one the PO's draft check and
 * the T-1743 Stop check (prdt-user-prompt.sh) already run on a chat reply.
 *
 * Contrast fixtures = the ticket's four samples (2026-09-11). Their text was not retained
 * (this machine's transcripts start 2026-11-10), so they are reconstructions of the shapes
 * the ticket records: three forks as the message's subject, in a table with a cost column
 * (pass), and one at the tail of a T-612 review report, a prose list with no cost (hit).
 * The tail is written in the form real report-tail forks take in the retained corpus
 * (lettered items + `(권장)`, then a short ask).
 */
import path from 'path'
import fs from 'fs'
import { spawnSync, execFileSync } from 'child_process'
import { test, expect, describe, afterEach } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const HOOK = path.join(SCRIPTS, 'hooks', 'prdt-user-prompt.sh')
const DISCIPLINE = path.resolve(SCRIPTS, '..', 'discipline')

const LOADER = `
import importlib.util, importlib.machinery, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
print(json.dumps([m.fork_shape_verdicts(t) for t in json.loads(sys.stdin.read())]))
`
type Verdict = [number, number, string[]]
/** One python start for every text: the fork verdicts [line, col, missing] of each. */
function verdicts(texts: string[]): Verdict[][] {
  const r = spawnSync('python3', ['-c', LOADER, PRDT_CLI], { input: JSON.stringify(texts), encoding: 'utf8', timeout: 20_000 })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}

const S1_T504_WHEN_IN = [
  '**T-504 편입 시점:** 지금 버전에 넣을지, 다음 버전으로 둘지 정해야 해요.',
  '',
  '| 선택지 | 하는 일 | 얻는 것 | 단점 |',
  '|---|---|---|---|',
  '| A. 지금 편입 (추천) | v1.8 범위에 넣어요 | 이번 배포에 같이 나가요 | 범위가 하루 늘어요 |',
  '| B. 다음 버전 | backlog 에 둬요 | 범위가 그대로예요 | 한 버전 늦게 나가요 |',
  '',
  'A 를 권하는 이유: 고칠 파일이 이번 범위와 같아요.',
  '',
  'A · B 중 어느 쪽으로 할까요?',
].join('\n')
const S2_BASELINE_EDITOR = [
  '**baseline editor 안:**',
  '',
  '| 안 | 하는 일 | 장점 | 단점 |',
  '|---|---|---|---|',
  '| ⓐ 표로 편집 | 기준값을 표에서 고쳐요 | 한눈에 보여요 | 큰 값은 칸이 좁아요 |',
  '| ⓑ 파일로 편집 (권장) | 기준 파일을 열어 고쳐요 | 기존 도구 그대로예요 | 화면 밖으로 나가요 |',
  '| ⓒ 편집 안 함 | 측정으로만 갱신해요 | 손댈 일이 없어요 | 잘못된 값을 못 고쳐요 |',
  '',
  'ⓐ · ⓑ · ⓒ 중 어느 안으로 갈까요?',
].join('\n')
const S3_T504_WHEN = [
  '| 선택지 | 결과 | 얻는 것 | 비용 |',
  '|---|---|---|---|',
  '| A. 이번 주 (추천) | 금요일 merge | 다음 일정이 비어요 | 다른 일 하나가 밀려요 |',
  '| B. 다음 주 | 다음 주 수요일 merge | 지금 일을 끝내요 | T-504 가 일주일 늦어요 |',
  '',
  'T-504 는 언제 할까요? A 와 B 중 골라 주세요.',
].join('\n')
const REPORT = [
  '**T-612 검수 결과:** QA 가 확인 기준 5개를 모두 통과시켰어요.',
  '   · 뷰어가 지난 버전 티켓을 접어서 보여 줘요.',
  '   · 링크가 깨진 티켓은 회색으로 보여요.',
  '',
  '| 기준 | 결과 | 근거 |',
  '|---|---|---|',
  '| 1 | 통과 | 화면 3개 |',
  '| 2 | 통과 | 시험 12개 |',
  '',
  '**남은 것:** 링크 문구 정리 하나가 남았어요.',
  '   · A. 이번 버전에서 바로 고치기',
  '   · B. v1.9 로 넘기기 (권장)',
  '',
  'v1.9 에 둘까요?',
].join('\n')

describe('the ticket\'s four samples: three tables pass, the report tail is a hit', () => {
  test('per sample', () => {
    const [s1, s2, s3, s4] = verdicts([S1_T504_WHEN_IN, S2_BASELINE_EDITOR, S3_T504_WHEN, REPORT])
    expect(s1).toEqual([[10, 1, []]])
    expect(s2).toEqual([[9, 1, []]])
    expect(s3).toEqual([[6, 1, []], [6, 17, []]])  // two asks on one line: one verdict each
    expect(s4).toEqual([[14, 1, ['cost']]])
  })

  test('judged per part: a shaped fork and a tail fork in one message get one verdict each', () => {
    const msg = S1_T504_WHEN_IN + '\n\n' + REPORT
    const [v] = verdicts([msg])
    expect(v).toEqual([[10, 1, []], [25, 1, ['cost']]])
  })

  test('the report around a fork changes nothing: the tail fork alone gets the same verdict', () => {
    const tail = REPORT.split('\n').slice(9).join('\n')
    const [alone] = verdicts([tail])
    expect(alone).toEqual([[5, 1, ['cost']]])
  })

  test('the fork once shaped passes', () => {
    const fixed = REPORT.replace('바로 고치기', '바로 고치기: 대신 배포가 하루 늦어요')
      .replace('v1.9 로 넘기기 (권장)', 'v1.9 로 넘기기 (권장): 비용은 링크 문구가 한 버전 더 남는 것')
    expect(verdicts([fixed])[0]).toEqual([[14, 1, []]])
  })
})

describe('false-positive bar: a question with no paths is not a fork', () => {
  const notForks = [
    '**T-1612:** merge 했어요.\n   · 뷰어에 지난 버전이 접혀서 보여요.\n   · 설치하면 바로 보여요.\n\n지금 설치할까요?',
    '이 목적과 방향으로 이해했는데 맞나요?',
    '「a」 는 1 · 2 중 어느 뜻인가요?',
    'statusline 줄이 아예 없나요, 아니면 줄은 있는데 내용이 비어 있나요?',
    '어느 프로젝트의 어떤 질문이 사소했는지 알려 주세요.',
    '1단계(D + A)부터 시작할까요?',
    '```\nA · B 중 어느 쪽으로 할까요?\n```',
    '> A · B 중 어느 쪽으로 할까요?',
  ]
  test.each(notForks.map((t, i) => [i, t]))('case %i', (_i, t) => {
    expect(verdicts([t as string])[0]).toEqual([])
  })
})

describe('a later mention and an inline fork', () => {
  test('question + ticket id, no options repeated → passes', () => {
    expect(verdicts(['T-1469는 A · B · C 중 어느 쪽으로 할까요?'])[0]).toEqual([])
    expect(verdicts(['A 와 B 중 어느 쪽으로 갈까요? (T-1564)'])[0]).toEqual([])
  })

  test('the same choice with no ticket and no option set → hit naming options or ticket id', () => {
    expect(verdicts(['과거 이력은 A(그대로 둠) · B(이력을 다시 써서 지움) 중 어느 쪽으로 할까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
    expect(verdicts(['레인이 1개일 때는 이름을 보여 줄까요, 숨길까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
  })

  test('a ticket cited by ANOTHER ask on the same line does not cover this one', () => {
    const v = verdicts(['뷰어에 다시 보여 줄까요, 아니면 빠진 채로 둘까요? 그리고 T-1628 을 다음에 설치할까요?'])[0]
    expect(v).toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
  })

  test('a list of options without a cost → hit; a table without a cost column → hit', () => {
    const list = '**대기:** 답을 받고 merge 해요.\n   · A: 가드는 평소 명령만 막아요.\n   · B: A 에 더해 main 보호 규칙을 걸어요.\n   · 권장은 A 예요.\n\nA 와 B 중 어느 쪽으로 갈까요?'
    const table = '| 선택지 | 결과 | 추천 |\n|---|---|---|\n| A. 이대로 | 넣어요 | 권장 |\n| B. 고침 | 다시 보여 드려요 | |\n\nA · B 중 어느 쪽으로 할까요?'
    expect(verdicts([list, table])).toEqual([[[6, 1, ['cost']]], [[6, 1, ['cost']]]])
  })
})

describe('QA round 1 (2026-12-10, 990 PO replies): false hits and misses', () => {
  test('a later mention after a status bullet list passes: the status list is not its option set', () => {
    // corpus shape (#933): a progress report in bullets, then the bare question naming the ticket
    const t = [
      '**T-1767 사례 시험:** 모두 끝났어요. VM도 껐어요.',
      '   · 시험 범위: C-027 ~ C-034를 바꾸기 전과 후로 3번씩 돌렸어요. 비용은 약 $28 들었어요.',
      '   · 영향 사례 C-021은 시험 환경의 권한 설정에 막혀 이번 결과에서 뺐어요.',
      '   · 지금 QA가 각 사례의 채점 기준대로 채점하고 있어요.',
      '',
      'T-1770: 어느 쪽으로 갈까요?',
    ].join('\n')
    expect(verdicts([t])[0]).toEqual([])
  })

  test('numbered options are labels: a shaped numbered table and list pass', () => {
    const table = [
      '| 계획 | 자리 배치 | 얻는 것 | 비용 |',
      '|---|---|---|---|',
      '| 1. 자리 2 (권장) | L1 → L2 · L4 → L3 | 막힌 쪽이 첫날 시작 | merge 때 전체 시험 |',
      '| 2. 자리 3 | L1 → L2 · L4 · L3 | L3 도 첫날 시작 | 동시 발주 3 |',
      '| 3. 자리 1 | L4 → L1 → L2 | 파일 겹침 없음 | 기간이 가장 김 |',
      '',
      '**질문:** 레인 계획 1 · 2 · 3 중 어느 것으로 갈까요?',
    ].join('\n')
    const list = [
      '1. 지금 넣기 (권장): 이번 배포에 같이 나가요. 비용은 범위가 하루 늘어요.',
      '2. 다음 버전: 범위가 그대로예요. 대신 한 버전 늦게 나가요.',
      '',
      '1 · 2 중 어느 쪽으로 할까요?',
    ].join('\n')
    expect(verdicts([table, list])).toEqual([[[7, 1, []]], [[4, 1, []]]])
  })

  test('a numbered status list beside a plain ask stays a list: not judged', () => {
    expect(verdicts(['1. 뷰어를 고쳤어요.\n2. 시험을 돌렸어요.\n\n지금 설치할까요?'])[0]).toEqual([])
  })

  test('a proceed-confirm after a lettered summary list passes', () => {
    const t = '**바뀐 것:**\n- A. 뷰어가 지난 버전을 접어서 보여 줘요.\n- B. 링크가 깨진 티켓은 회색이에요.\n\n이대로 merge 할까요?'
    expect(verdicts([t])[0]).toEqual([])
  })

  test('a first-time fork naming its ticket is judged: the ticket id alone is no later mention', () => {
    // later mention = a ticket id on the line AND no choice spelled out in the ask
    expect(verdicts(['T-1740 은 v1.18 에 넣을까요, 다음 버전으로 미룰까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
    expect(verdicts(['T-1493은 A(한국어 원문 설치) · B(영어로 다시 시험) 중 어느 쪽으로 할까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
  })

  test('an unshaped inline fork right after a shaped fork does not borrow its table', () => {
    const t = S1_T504_WHEN_IN + '\n\n레인 이름은 보여 줄까요, 아니면 숨길까요?'
    expect(verdicts([t])[0]).toEqual([[10, 1, []], [12, 1, ['options or ticket id', 'cost', 'recommendation']]])
  })

  test('a recommendation marked ✓ / (추천) / (권장) is read; cost said as 일이 커지 / 시간이 들 is read', () => {
    const mk = (a: string, b: string) => `| 선택지 | 하는 일 | 비용 |\n|---|---|---|\n| A. 파일 하나 ${a} | 나눠요 | 파일이 늘어요 |\n| B. 절 주소 ${b} | 붙여요 | 명령이 새로 필요해요 |\n\nA · B 중 어느 쪽으로 할까요?`
    const list = '- A. 기존 장치로 보기 (권장): 일이 작아요. 문장을 고쳐야 해요.\n- B. 새 장치로 보기: 일이 커지고, 훅이 둘이 돼요.\n- C. 미루기: 시간이 들어요.\n\nA · B · C 중 어느 쪽으로 할까요?'
    const v = verdicts([mk('✓', ''), mk('', '(추천)'), mk('(권장)', ''), list])
    expect(v[0]).toEqual([[6, 1, []]])
    expect(v[1]).toEqual([[6, 1, []]])
    expect(v[2]).toEqual([[6, 1, []]])
    expect(v[3]).toEqual([[5, 1, ['cost']]])  // A's 「고쳐야 해요」 is no cost word: the list still owes one
  })
})

describe('QA round 2 (2026-12-10): polite cost forms, `A안(` glosses, one ask line at a time', () => {
  // each cost word in its -고 · -어요 · -ㅂ니다 form, as the one cost of a two-option list
  const COSTS: [string, string, string][] = [
    ['일이 커지고 훅이 둘이 돼요', '일이 커져요', '일이 커집니다'],
    ['시간이 걸리고 사람이 필요해요', '시간이 걸려요', '시간이 걸립니다'],
    ['배포가 늦어지고 문서가 밀려요', '배포가 늦어져요', '배포가 늦어집니다'],
    ['화면이 느려지고 메모리가 늘어요', '화면이 느려져요', '화면이 느려집니다'],
  ]
  const forms = COSTS.flat()
  const listWith = (cost: string) =>
    `- A. 지금 넣기 (권장): 이번 배포에 같이 나가요. ${cost}.\n- B. 미루기: 범위가 그대로예요. 대신 한 버전 늦게 나가요.\n\nA · B 중 어느 쪽으로 할까요?`
  test.each(forms.map((f) => [f]))('cost read: %s', (f) => {
    expect(verdicts([listWith(f as string)])[0]).toEqual([[4, 1, []]])
  })
  test('the same list with no cost word in A still misses cost', () => {
    expect(verdicts([listWith('문장을 고쳐야 해요')])[0]).toEqual([[4, 1, ['cost']]])
  })

  test('`A안(…)과 B안(…)` spells the choice out: a first-time fork naming its ticket is judged (corpus #380)', () => {
    expect(verdicts(['T-1579는 A안(넣음)과 B안(안 넣음) 중 어느 쪽으로 할까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
    expect(verdicts(['T-1579는 1안(넣음) · 2안(안 넣음) 중 어느 쪽으로 할까요?'])[0])
      .toEqual([[1, 1, ['options or ticket id', 'cost', 'recommendation']]])
    // one glossed label is still a later mention
    expect(verdicts(['T-1579는 A안(넣음) · B안 중 어느 쪽으로 할까요?'])[0]).toEqual([])
  })

  test('an inline fork on the line right under a shaped ask, same paragraph, does not borrow its table', () => {
    const t = S1_T504_WHEN_IN + '\n레인 이름은 보여 줄까요, 아니면 숨길까요?'
    expect(verdicts([t])[0]).toEqual([[10, 1, []], [11, 1, ['options or ticket id', 'cost', 'recommendation']]])
  })
})

describe('`prdt wordlist check -` carries it; a file path does not', () => {
  const roots: string[] = []
  afterEach(() => { while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true }) })

  test('stdin: exit 1 and one `<stdin>:` hit line', () => {
    const r = spawnSync('python3', [PRDT_CLI, 'wordlist', 'check', '--lang', 'ko', '-'], { input: REPORT, encoding: 'utf8', timeout: 20_000 })
    expect(r.status).toBe(1)
    const hits = r.stdout.split('\n').filter((l) => l.startsWith('<stdin>:'))
    expect(hits).toEqual(['<stdin>:14:1: fork lacks cost → reshape it per moments/reply.md §Answer'])
  })

  test('a file argument is not a chat reply: no fork verdict, exit 0', () => {
    const root = tmpDir('prdt-t617-')
    roots.push(root)
    const f = path.join(root, 'note.md')
    fs.writeFileSync(f, REPORT)
    const r = spawnSync('python3', [PRDT_CLI, 'wordlist', 'check', '--lang', 'ko', f], { encoding: 'utf8', timeout: 20_000 })
    expect(r.status).toBe(0)
  })

  test('the final reply at Stop (T-1743 channel) returns the fork hit in the same turn', () => {
    const root = tmpDir('prdt-t617-stop-')
    roots.push(root)
    const proj = path.join(root, 'proj')
    fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ stage: 'build', version: 'v1.18' }))
    const dir = path.join(root, 'hooks')
    fs.mkdirSync(dir)
    const hook = path.join(dir, 'prdt-user-prompt.sh')
    fs.copyFileSync(HOOK, hook)
    fs.writeFileSync(path.join(dir, 'prdt-audience-inject.sh'), '#!/usr/bin/env bash\nexit 0\n')
    fs.symlinkSync(PRDT_CLI, path.join(root, 'prdt'))
    const home = path.join(root, 'home')
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(home, 'user-lang'), 'ko\n')
    const ev = { session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, cwd: proj, last_assistant_message: REPORT }
    const out = execFileSync('bash', [hook], {
      input: JSON.stringify(ev), encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, HOME: root, PRDT_HOME: home, PRDT_DISCIPLINE: DISCIPLINE, LC_ALL: '', LC_MESSAGES: '', LANG: 'C' },
    })
    const ctx: string = JSON.parse(out).hookSpecificOutput.additionalContext
    expect(ctx.split('\n')).toContain('<stdin>:14:1: fork lacks cost → reshape it per moments/reply.md §Answer')
  })
})
