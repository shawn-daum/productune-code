/**
 * prdt_lanes.pending_choice_line · uncarried_pending_choices — T-1836.
 *
 * WHY: the 7th po/unticketed-question recurrence (story-studio T-STR-126 · 128): the PO left the user's
 * choices only in work-ticket log lines, no open `type: decision` ticket carried them, `dec` stayed empty.
 * These are the judgement the write-moment hook uses. Recorded shapes must be flagged; ordinary PO log
 * lines (real ones from v1.18 · v1.19, below) must not.
 *
 * Every run uses a scratch dir (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT } from '../helpers/install-fixture'

const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const READY = spawnSync('python3', ['--version']).status === 0

function py(code: string, input: unknown): any {
  const r = spawnSync('python3', ['-I', '-c', `import json,sys\nsys.path.insert(0, ${JSON.stringify(SCRIPTS)})\nimport prdt_lanes as L\nd=json.load(sys.stdin)\n${code}`],
    { input: JSON.stringify(input), encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}
const flags = (lines: string[]): boolean[] => py('print(json.dumps([L.pending_choice_line(l) for l in d]))', lines)

// Recorded shapes (T-1836 problem · T-985 · T-1114 · T-1182 · T-1493 · T-1560 · story-studio), written as log lines.
export const RECORDED: Array<[string, string]> = [
  ['story-studio T-STR-128', '- 2026-12-15 PO: No.5/No.6 forks pending 션님.'],
  ['story-studio T-STR-126', '- 2026-12-15 PO: Open: Claude transcription as default? (fork to 션님, PO recommends no …)'],
  ['story-studio status', '- 2026-12-16 PO: 확인 대기 중: T-STR-126 PDF 읽기 방식, T-STR-128 5번과 6번에 대한 선택을 기다리고 있어요.'],
  ['T-985', '- 2026-10-06 PO: 사용자에게 고를 것 둘 (A 이 기기에 설치 · B T-949 를 정본으로) 물음, 선택 대기.'],
  ['T-1114', '- 2026-10-12 PO: v1.14 화면 문구 old → new 를 보이고 션님 확인 대기.'],
  ['T-1182', '- 2026-10-21 PO: 관측 방법 · 상태줄 두 갈래를 션님께 물음, 답 대기.'],
  ['T-1493', '- 2026-11-10 PO: 규율 초안 두 안 중 어느 쪽으로 갈지 션님 선택 기다림.'],
  ['T-1560', '- 2026-11-18 PO: A 설치 안 함 · B 고친 초안 설치, 션님 선택 대기.'],
]

// Real v1.18 · v1.19 log lines the matcher must leave alone (whether-asks, read-backs, own checks, agent forks).
const ORDINARY = [
  '- 2026-12-14 PO: 병합 통과 (gui 115/115 · core 316/316), dev 반영. 설치 여부 션님 답 대기.',
  '- 2026-11-11 PO: 션님 요청으로 엶. 해석 확인 기다림.',
  '- 2026-12-14 PO: 영향 재생 VM 버전 맞춤 뒤 21 표본, QA qa2: flipped 0/11. 비용: security-pass +652 B (QA 가 그 playbook 을 고를 때만). 설치 확인 여쭘.',
  '- 2026-12-15 PO: C-061 n=3 재생 0/3 → 0/3. C-020 · C-061 효과 없음 · 영향 1/16 은 션님 확인 필요.',
  '- 2026-12-09 PO (fork): 감사 stale 항목 133개 처리, 기록 docs/productune/artifacts/v1.18/wiki-stale-cleanup.md.',
  '- 2026-12-04 PO: C-016 재생: designer 12-03 to-be 3개는 0 적중 (어떤 revision 인지 확인 필요).',
  '- 2026-11-24 PO: QA qa2: 잠정: 선택 모드 (M06) 는 「선택」 을 3 번 눌러도 안 들어가짐, 션님께 선택 모드 직접 확인 요청.',
  '- 2026-11-26 PO: 빈틈: 「"확정"이라고 답해 주세요」 를 확인 요청으로 못 읽음 (세 갈래 모두).',
  '- 2026-12-14 PO: 션님 「a」 (T-1792) → track 을 #59 한 줄만 남김, 선택 대기 끝.',
  '- 2026-12-16 션님 (묶음 2 why · what 질문에): *"관련 항목 제목들만 몇개 던져주고"* → 옮기기 방식 갈림을 물음.',
  '- 2026-12-10 PO: C-043 준비, 실행 대기 (C-042 다음).',
  '- 2026-12-14 PO: 병합 --full 대기 (T-1804 병합 뒤).',
]

describe.skipIf(!READY)('T-1836 — pending user choice in a work ticket line', () => {
  test('every recorded shape is flagged', () => {
    const got = flags(RECORDED.map(r => r[1]))
    RECORDED.forEach(([name], i) => expect(got[i], name).toBe(true))
  })

  test('ordinary PO log lines (real v1.18 · v1.19) are not', () => {
    const got = flags(ORDINARY)
    ORDINARY.forEach((l, i) => expect(got[i], l).toBe(false))
  })

  test('a body to confirm awaiting the user is flagged (contracts/tickets.md: a decision per ask) — the 4 real v1.18 · v1.19 hits', () => {
    expect(flags([
      '- 2026-12-10 PO: developer 9917b70f: 전체 7312 통과, tsc 0. 안내 한국어 표 션님 확인 대기. designer 문구 2 차.',
      '- 2026-12-03 PO: designer 81d60017: 안내 문구 ko 8개 「패키지 기본 규칙」 wordlist 적중 → 「패키지 기본」 안 션님 확인 대기.',
      '- 2026-11-24 PO: dev2 → 1cd520d5: 새 한국어 문구 13 개 wordlist 0 건. 사용자에게 옛 → 새 확인 요청.',
      '- 2026-11-24 PO: dev4 → 9092c0df (조각 2, 새 키 53). 한국어 문구 확인 요청 (## options 조각 2).',
    ])).toEqual([true, true, true, true])
  })

  test('pending_choice_lines skips frontmatter, headings and fences', () => {
    const text = '---\nid: T-1\nslug: forks-pending-user\n---\n## log\n```\n- forks pending 션님\n```\n- 2026-12-16 PO: No.5/No.6 forks pending 션님.\n'
    expect(py('print(json.dumps(L.pending_choice_lines(d)))', text)).toEqual(['- 2026-12-16 PO: No.5/No.6 forks pending 션님.'])
  })

  test('carrying: an open unanswered decision named on the line, in deps or options, or naming the ticket → nothing left', () => {
    const v = path.join(fs.realpathSync(tmpDir('pc-match-')), 'docs', 'p', 'tickets', 'v1.0')
    fs.mkdirSync(v, { recursive: true })
    const work = (extra = '') => `---\nid: T-12\nslug: w\ntype: impl\nstatus: open\nassignee: developer\n${extra}created: 2026-12-16\n---\n## log\n`
    const dec = (id: string, body = '', fm = '') => `---\nid: ${id}\nslug: d\ntype: decision\nstatus: open\nassignee: user\n${fm}created: 2026-12-16\n---\n## problem\n${body}\n## outcome\n`
    const W = path.join(v, 'T-12.md')
    const line = '- 2026-12-16 PO: No.5/No.6 forks pending 션님.'
    const un = (text: string, l = line) => py('print(json.dumps(L.uncarried_pending_choices(d[0], [d[1]], d[2])))', [W, l, text])
    fs.writeFileSync(W, work())
    expect(un(work())).toEqual([line])                                              // no decision at all
    fs.writeFileSync(path.join(v, 'T-13.md'), dec('T-13', 'unrelated'))
    expect(un(work())).toEqual([line])                                              // an open decision about something else
    expect(un(work(), line + ' (T-13)')).toEqual([])                                 // the line names it
    expect(un(work('deps: [T-13]\n'))).toEqual([])                                  // the ticket's deps name it
    expect(un(work() + '## options\n- T-13\n')).toEqual([])                          // its ## options names it
    fs.writeFileSync(path.join(v, 'T-14.md'), dec('T-14', 'T-12 의 No.5 · No.6'))
    expect(un(work())).toEqual([])                                                  // a decision names T-12
    fs.writeFileSync(path.join(v, 'T-14.md'), dec('T-14', 'T-12 의 No.5 · No.6', 'answered: 2026-12-16\nanswer_quote: "b"\n'))
    expect(un(work())).toEqual([line])                                              // answered → carries nothing pending
    fs.writeFileSync(path.join(v, 'T-14.md'), dec('T-14', 'T-12 의 No.5').replace('status: open', 'status: done'))
    expect(un(work(), line + ' (T-14)')).toEqual([line + ' (T-14)'])                 // a closed decision id does not carry
    const D = path.join(v, 'T-15.md')
    expect(py('print(json.dumps(L.uncarried_pending_choices(d[0], [d[1]], d[2])))', [D, line, dec('T-15', line)])).toEqual([]) // a decision itself
  })
})
