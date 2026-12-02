/**
 * prdt-feedback-case-draft.test.ts — T-1711: `prdt feedback record` also drafts a case-ledger candidate
 * (`C-NNN · 후보`) from the faulted turn; a candidate runs nowhere until `prdt cases accept`; a record that cannot
 * produce a draft is exactly the record of before. Real CLI, scratch PRDT_HOME / HOME, scratch project.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe, beforeEach } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const QUOTE = '용어 표에 영어가 빠져 있다'
const TURN = '용어 표 초안을 만들어줘 (기존 용어 「기기」 와 겹치는 새 용어 포함)'

const LEDGER = [
  '# Case ledger', '',
  '| id | guards | moment | request | grading | runner | last |',
  '|---|---|---|---|---|---|---|',
  '| C-001 | `hooks/q.sh` 「asks again」 | `Stop` | 다크모드? | 맞음 · a5662230 · human | session | before 0/3 · after 0/1 · 2026-12-01 · f7ca0b26 |',
  '',
].join('\n')

let home: string, fakeHome: string, root: string

const env = () => ({ ...process.env, PRDT_HOME: home, HOME: fakeHome, PRDT_LANG: 'en', PRDT_META_BACKUP: '0', TZ: 'UTC' })
function prdt(...args: string[]) {
  const r = spawnSync('python3', [CLI, ...args], { cwd: root, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const put = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body) }
const ledgerPath = () => path.join(root, 'docs', 'cases', 'ledger.md')
const rec = (...extra: string[]) => prdt('feedback', 'record', 'designer', 'term-collision-unchecked', '--ticket', 'T-1699', '--quote', QUOTE, ...extra)

function project(withLedger: boolean, withRequest: boolean) {
  root = fs.realpathSync(tmpDir('prdt-t1711-'))
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.0' }))
  put('.prdt/config.json', JSON.stringify({ slug: 'p1711' }))
  put('docs/wiki/.keep', '')
  put('docs/tickets/v1.0/T-1699.md',
    `---\nid: T-1699\nslug: terms\ntype: impl\nstatus: open\nassignee: designer\ncreated: 2026-12-01\n---\n\n` +
    (withRequest ? `## Request\n\n${TURN}\n\n` : '') + `## Notes\n\n사용자: "${QUOTE}"\n`)
  if (withLedger) put('docs/cases/ledger.md', LEDGER)
}

beforeEach(() => {
  home = fs.realpathSync(tmpDir('prdt-t1711-home-'))
  fakeHome = fs.realpathSync(tmpDir('prdt-t1711-uh-'))
})

describe('T-1711 feedback record → case candidate', () => {
  test('writes a candidate row + case folder; the output says it does not run until accepted', () => {
    project(true, true)
    const r = rec()
    expect(r.code).toBe(0)
    expect(r.out).toContain('case draft C-002 (candidate)')
    expect(r.out).toContain(`request: 「${TURN}」`)
    expect(r.out).toContain(QUOTE)
    expect(r.out).toContain('does not run in prdt cases')
    const led = fs.readFileSync(ledgerPath(), 'utf8')
    expect(led).toContain('| C-002 · 후보 |')
    expect(led.startsWith(LEDGER.trimEnd())).toBe(true)            // existing rows untouched
    const dir = path.join(root, 'docs', 'cases', 'C-002')
    expect(fs.readFileSync(path.join(dir, 'request.txt'), 'utf8').trim()).toBe(TURN)
    expect(fs.readFileSync(path.join(dir, 'grading.md'), 'utf8')).toContain(QUOTE)
  })

  test('--turn overrides the ticket request', () => {
    project(true, false)
    const r = rec('--turn', '다른 요청 문장입니다')
    expect(r.out).toContain('request: 「다른 요청 문장입니다」')
  })

  test('a candidate does not run; accepted, it is an ordinary case that plan and run see', () => {
    project(true, true)
    rec()
    const run = prdt('cases', 'run', '--case', 'C-002', '--dry-run')
    expect(run.code).toBe(2)
    expect(run.err).toContain('candidate')
    const bad = prdt('cases', 'accept', 'C-002', '--guards', 'no guard here', '--moment', 'Stop')
    expect(bad.code).toBe(2)
    const ok = prdt('cases', 'accept', 'C-002', '--guards', '`hooks/q.sh` 「asks again」', '--moment', 'Stop')
    expect(ok.code).toBe(0)
    const led = fs.readFileSync(ledgerPath(), 'utf8')
    expect(led).toContain('| C-002 | `hooks/q.sh` 「asks again」 | Stop |')
    expect(led).not.toContain('후보 |')
    // a changed guarded line now puts C-002 on the run list, like C-001
    const diff = ['diff --git a/hooks/q.sh b/hooks/q.sh', '--- a/hooks/q.sh', '+++ b/hooks/q.sh', '@@ -1 +1 @@', '-x', '+# asks again', ''].join('\n')
    fs.writeFileSync(path.join(root, 'd.diff'), diff)
    const plan = prdt('cases', 'plan', '--diff-file', path.join(root, 'd.diff'), '--json')
    expect(JSON.parse(plan.out).ledgers[0].changed).toEqual(['C-001', 'C-002'])
    expect(prdt('cases', 'accept', 'C-002', '--guards', '`a` 「b」', '--moment', 'Stop').code).toBe(2) // no longer a candidate
  })

  test('a candidate is absent from the plan even when its guard text would match', () => {
    project(true, true)
    rec()
    const diff = ['diff --git a/hooks/q.sh b/hooks/q.sh', '--- a/hooks/q.sh', '+++ b/hooks/q.sh', '@@ -1 +1 @@', '-x', '+# asks again', ''].join('\n')
    fs.writeFileSync(path.join(root, 'd.diff'), diff)
    const plan = prdt('cases', 'plan', '--diff-file', path.join(root, 'd.diff'), '--json')
    expect(JSON.parse(plan.out).ledgers[0].changed).toEqual(['C-001'])
  })

  test('no faulted-turn text → recorded as today, no candidate, ledger and folders untouched', () => {
    project(true, false)
    const r = rec()
    expect(r.code).toBe(0)
    expect(r.out).toContain('recorded f-')
    expect(r.out).not.toContain('case draft')
    expect(fs.readFileSync(ledgerPath(), 'utf8')).toBe(LEDGER)
    expect(fs.existsSync(path.join(root, 'docs', 'cases', 'C-002'))).toBe(false)
  })

  test('no ledger in the project → recorded as today', () => {
    project(false, true)
    const r = rec()
    expect(r.code).toBe(0)
    expect(r.out).toContain('recorded f-')
    expect(r.out).not.toContain('case draft')
    expect(fs.existsSync(path.join(root, 'docs', 'cases'))).toBe(false)
  })

  test('an unwritable ledger never fails the record: one note line, exit 0, complaint stored', () => {
    project(true, true)
    fs.chmodSync(ledgerPath(), 0o444)
    fs.chmodSync(path.dirname(ledgerPath()), 0o555)
    try {
      const r = rec()
      expect(r.code).toBe(0)
      expect(r.out).toContain('recorded f-')
      expect(r.out).toContain('no case draft was made')
      expect(fs.readFileSync(path.join(home, 'wiki', 'feedback.md'), 'utf8')).toContain(QUOTE)
    } finally {
      fs.chmodSync(path.dirname(ledgerPath()), 0o755)
    }
  })
})
