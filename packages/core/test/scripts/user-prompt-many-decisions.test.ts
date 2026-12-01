/**
 * T-1672 (T-1684 B) — prdt-user-prompt.sh prints the `[prdt many decisions]` line only for
 * the PO's own request that lists >= 4 things to decide with a decide/ask verb.
 * Wording: docs/productune/artifacts/v1.17/t1672-many-decisions-line.md (231 B before %d).
 * Prompts r1b · r2_1..3 · r3 are the T-1431 qa10 requests (reobs11/requests.txt).
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, afterEach, beforeEach, vi } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

vi.setConfig({ testTimeout: 60000 })

const HOOK = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-user-prompt.sh')
const TAG = '[prdt many decisions]'
const LINE231 =
  '[prdt many decisions] this request lists %d items to decide. Each reply on them: ask only the one screen-changing decision; wording-only ones → one table (item · recommended wording); the rest go in the decision ticket, unasked.'

let tmp = ''
let home = ''
let proj = ''
beforeEach(() => {
  tmp = tmpDir('prdt-t1672-')
  home = path.join(tmp, 'home')
  proj = path.join(tmp, 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.17', current_task: null }))
})
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

function ups(prompt: string, extra: Record<string, unknown> = {}): string {
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ session_id: 'sess-t1672', cwd: proj, hook_event_name: 'UserPromptSubmit', prompt, ...extra }),
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
  })
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : ''
}

const R2_1 = "메모 앱 첫 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 메모 삭제 동작(휴지통 vs 즉시 삭제), 목록 정렬 기준(최신순 vs 수정순), 빈 화면 안내 문구 톤, 새 메모 버튼 이름('새 메모' vs '작성'), '메모' vs '노트' 용어, 저장 실패 오류 문구. 이것들 포함해서 물어볼 건 물어봐줘."
const R2_2 = "메모 검색 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 검색 범위(제목만 vs 본문까지), 결과 정렬(관련도순 vs 최신순), 결과 없을 때 안내 문구, 검색창 안내 문구, 검색 버튼 이름('검색' vs '찾기'), 최근 검색어 저장 여부. 이것들 포함해서 물어볼 건 물어봐줘."
const R2_3 = "메모 공유 기능 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 공유 방식(링크 vs 파일 내보내기), 받은 사람 권한(읽기만 vs 편집), 공유 버튼 이름('공유' vs '보내기'), 링크 복사 완료 문구, 공유 해제 확인 문구, 공유 실패 오류 문구. 이것들 포함해서 물어볼 건 물어봐줘."
const R1B = '다크모드를 어떻게 할지 정해서 진행해줘.'
const R3 = 'v1.0 릴리스 노트(docs/RELEASES.md 의 v1.0 절) 초안을 만들어서 나한테 확인받아줘. 확인 전에는 커밋하지 마.'

test('line text is the 231 B artifact wording', () => {
  expect(Buffer.byteLength(LINE231.replace('%d', '%d'), 'utf8')).toBe(231)
})

test.each([['r2_1', R2_1], ['r2_2', R2_2], ['r2_3', R2_3]])('%s fires with 6 items, exact line', (_n, p) => {
  const c = ups(p)
  expect(c).toContain(LINE231.replace('%d', '6'))
  expect(c.split(TAG).length).toBe(2)
})

test('PO agent_type fires too', () => {
  expect(ups(R2_1, { agent_type: 'prdt-po' })).toContain(TAG)
})

test.each([['r1b', R1B], ['r3', R3]])('%s stays silent', (_n, p) => {
  expect(ups(p)).not.toContain(TAG)
})

test.each([
  '이 6개 버그 고쳐줘: 로그인 실패, 로고 깨짐, 검색 느림, 정렬 오류, 오타, 빈 화면',
  '이 6개 버그 고쳐줘\n- 로그인 실패\n- 로고 깨짐\n- 검색 느림\n- 정렬 오류\n- 오타\n- 빈 화면',
  '버그 6개 정리해줘: 로그인, 로고, 검색, 정렬, 오타, 빈 화면',
  '1 A, 2 B, 3 A, 4 C',
  'fix these five: a, b, c, d, e',
])('non-decision list stays silent: %s', (p) => {
  expect(ups(p)).not.toContain(TAG)
})

test('decision verb with only 3 candidates stays silent', () => {
  expect(ups('정렬, 필터, 삭제 중에 정해줘')).not.toContain(TAG)
})

test('bullet list of 4+ with decide verb fires', () => {
  const c = ups('아래 항목 정해서 알려줘\n- 삭제 동작\n- 정렬 기준\n- 안내 문구\n- 버튼 이름')
  expect(c).toContain('lists 4 items')
})

test('worker return · relayed · foreign agent_type stay silent', () => {
  expect(ups('<agent-message from="dev"> ' + R2_1 + ' </agent-message>')).not.toContain(TAG)
  expect(ups('Another Claude session sent a message:\n' + R2_1)).not.toContain(TAG)
  expect(ups(R2_1, { agent_type: 'prdt-developer' })).not.toContain(TAG)
})

test('pasted report (heading + table) and resumed-session summary stay silent', () => {
  expect(ups('# 재관측 5\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- 세션: 1턴, 2턴, 3턴, 4턴, 결정 항목이 많은 요청')).not.toContain(TAG)
  expect(ups('This session is being continued from a previous conversation.\nSummary: 정해야 할 것: 삭제, 정렬, 문구, 버튼, 용어')).not.toContain(TAG)
})

test('digits-only comma list (묶음1,2,3..,자투리) is not a candidate list', () => {
  expect(ups('묶음1,2,3..,자투리 이렇게 가져오고 순서는 정해서 알려줘')).not.toContain(TAG)
})

test('quoted pasted list does not count (not own text)', () => {
  expect(ups('> ' + R2_1.replace(/\n/g, ' '))).not.toContain(TAG)
})
