/**
 * prdt-tickets-answer.test.ts — T-1831 steps 4-5.
 *
 * `prdt tickets answer T-NNN <pick…> --quote "…"` writes a decision's answer keys (`answer` · `answered` ·
 * `answer_quote` = json.dumps) and the verbatim quote line into `## outcome`; refuses a non-decision ticket
 * and a pick outside the `## options` table. Round trip: after it, the readers of the one judgement —
 * decision_answered, the place gate (`check-place`), the deploy target's quote reading, `decisions find`, the
 * viewer `decisionAnswer` and the question-check brief — report the same pick and quote. `fmt --check` value
 * checks for the new keys; edge_checks E5 knows them.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync, execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { decisionAnswer } from '../../../viewer/lib/decision-answer.mjs'
import { parseFrontmatter } from '../../../viewer/lib/frontmatter.mjs'
import { decisionChosen } from '../../../viewer/lib/render.mjs'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const PRDT_CLI = path.join(SCRIPTS, 'prdt')
const HOOK = path.join(SCRIPTS, 'hooks', 'prdt-question-check.sh')
const T = 120_000
const QUOTE = 'B로 "가자" * 둘다'

function project() {
  const root = path.join(fs.realpathSync(tmpDir('prdt-t1831-')), 'proj')
  const put = (rel: string, body: string) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
  put('.prdt/config.json', JSON.stringify({ slug: 'home', surfaces: {} }) + '\n')
  put('.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: 'v1.2', current_task: null }) + '\n')
  put('docs/_shared/.keep', '')
  put('docs/home/prd/PRD.md', '# PRD\n')
  const home = fs.realpathSync(tmpDir('prdt-t1831-home-'))
  return { root, home, put }
}
type P = ReturnType<typeof project>
function cli(p: P, args: string[]) {
  const r = spawnSync('python3', [PRDT_CLI, ...args], { cwd: p.root, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, PRDT_HOME: p.home, PRDT_LANG: 'en', PRDT_META_BACKUP: '0' } })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const DEC = (id: string, extra = '', status = 'open') => `---\nid: ${id}\nslug: empty-list\ntitle: 빈 목록 문구\ntype: decision\nstatus: ${status}\nassignee: user\nplace: build-entry\nrecommend: B\n${extra}created: 2026-12-16\n---\n\n` +
  '## problem\n\n메모 0 개일 때 목록 화면 문구.\n\n## options\n\n| 선택지 | 이름 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|---|\n' +
  '| A | 빈 화면 | x | x | x | |\n| B | 첫 메모 안내 | x | x | x | 권장 |\n| C | 개수만 | x | x | x | |\n\n## related\n\n## acceptance\n\n## evidence\n\n## outcome\n\n### why\n\n안내가 첫 사용을 돕는다.\n\n## log\n\n- 2026-12-16 PO: 질문함\n'
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/** decision_brief of the question-check hook, its python body run with stdin `{}` (main exits; functions stay). */
function brief(file: string, withLanes = true): [string, string] {
  const code = 'import io,json,os,re,sys\nsrc=open(sys.argv[1],encoding="utf-8").read()\n' +
    'body=src[src.index("\\n# ---- python ----\\n"):src.rindex("PYEOF")]\nns={"__name__":"qc"}\nsys.stdin=io.StringIO("{}")\n' +
    'try:\n  exec(compile(body,"qc","exec"),ns)\nexcept SystemExit:\n  pass\nprint(json.dumps(ns["decision_brief"](sys.argv[2])))'
  return JSON.parse(execFileSync('python3', ['-I', '-c', code, HOOK, file], { encoding: 'utf8',
    env: { ...process.env, PRDT_SAFE_DIR: withLanes ? SCRIPTS : '', PRDT_HOME: path.join(SCRIPTS, '__no_home__') } }))
}

describe('prdt tickets answer (T-1831)', () => {
  test('writes answer · answered (today) · answer_quote (json) + the outcome quote line; idempotent', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5'))
    const r = cli(p, ['tickets', 'answer', 'T-5', 'b', '--quote', QUOTE])
    expect(r.code, r.err).toBe(0)
    const f = path.join(p.root, 'docs/home/tickets/v1.2/T-5.md')
    const text = fs.readFileSync(f, 'utf8')
    expect(text).toContain(`\nanswer: [B]\nanswered: ${today()}\nanswer_quote: ${JSON.stringify(QUOTE)}\ncreated: 2026-12-16\n`)
    expect(text).toContain(`## outcome\n\n- user answer (${today()}): *"${QUOTE}"*\n\n### why\n`)
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B', '--quote', QUOTE]).code).toBe(0)
    expect(fs.readFileSync(f, 'utf8')).toBe(text)
    expect(cli(p, ['tickets', 'fmt', 'T-5', '--check']).out).toContain('T-5: ok')
  }, T)

  test('re-answer replaces its own outcome quote line; no pick prints `answer []`; --date backfills `answered`', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5'))
    const f = path.join(p.root, 'docs/home/tickets/v1.2/T-5.md')
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B', '--quote', 'first']).code).toBe(0)
    const r = cli(p, ['tickets', 'answer', 'T-5', '--quote', 'second', '--date', '2026-01-02'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('answer [] ')
    expect(r.out).not.toContain('[[]]')
    const text = fs.readFileSync(f, 'utf8')
    expect(text.match(/- user answer \(/g)).toHaveLength(1)
    expect(text).toContain('- user answer (2026-01-02): *"second"*\n\n### why')
    expect(text).toContain('\nanswered: 2026-01-02\n')
    expect(cli(p, ['tickets', 'answer', 'T-5', '--quote', 'x', '--date', '2026-1-2']).code).not.toBe(0)
  }, T)

  test('a quote with U+2028 / NEL stays one outcome line, and the viewer reads the same value', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5'))
    const q = 'a\u2028b\u2029c\u0085d'
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B', '--quote', q]).code).toBe(0)
    const text = fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-5.md'), 'utf8')
    expect(text).toContain('- user answer (' + today() + '): *"a b c d"*\n')
    const { data, body } = parseFrontmatter(text)
    expect(decisionAnswer(data, body).quote).toBe(q)
  }, T)

  test('refuses a non-decision ticket, a pick not in the options table, and an empty quote — nothing written', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5'))
    p.put('docs/home/tickets/v1.2/T-6.md', '---\nid: T-6\nslug: w\ntype: impl\nstatus: open\nassignee: developer\ncreated: 2026-12-16\n---\n\n## problem\n\nx\n\n## outcome\n\n## log\n')
    const before = [fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-5.md'), 'utf8'), fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-6.md'), 'utf8')]
    const a = cli(p, ['tickets', 'answer', 'T-6', 'B', '--quote', 'B'])
    expect(a.code).not.toBe(0)
    expect(a.err).toContain('only a `type: decision` ticket takes an answer')
    const b = cli(p, ['tickets', 'answer', 'T-5', 'D', '--quote', 'D로'])
    expect(b.code).not.toBe(0)
    expect(b.err).toContain('D is not an option in its options table (ids: A · B · C)')
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B', '--quote', '  ']).code).not.toBe(0)
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B']).code).not.toBe(0)
    expect([fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-5.md'), 'utf8'), fs.readFileSync(path.join(p.root, 'docs/home/tickets/v1.2/T-6.md'), 'utf8')]).toEqual(before)
  }, T)

  test('round trip: decision_answered, place gate, deploy-target quote, decisions find, viewer, question-check brief agree', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5', '', 'done').replace('### why', '### why'))
    expect(cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--version', 'v1.2', '--json']).code).toBe(1)
    expect(cli(p, ['tickets', 'answer', 'T-5', 'B', '--quote', QUOTE]).code).toBe(0)
    const f = path.join(p.root, 'docs/home/tickets/v1.2/T-5.md')
    const text = fs.readFileSync(f, 'utf8')
    const py = JSON.parse(execFileSync('python3', ['-I', '-c',
      'import sys,json\nfrom importlib.machinery import SourceFileLoader\nsys.path.insert(0,sys.argv[1])\n' +
      'cli=SourceFileLoader("prdt_cli_t1831a",sys.argv[1]+"/prdt_cli.py").load_module()\nimport prdt_lanes as m\nt=open(sys.argv[2],encoding="utf-8").read()\n' +
      'print(json.dumps({"answered":m.decision_answered(t),"gate":m.decision_answer(t,prose_quote=cli._dec_outcome_quote),"find":m.decision_answer(t,prose_quote=cli._dec_prose_quote)}))',
      SCRIPTS, f], { encoding: 'utf8', env: { ...process.env, PRDT_HOME: p.home } }))
    expect(py.answered).toBe(true)
    expect(py.gate).toMatchObject({ keyed: true, picks: ['B'], quote: QUOTE, date: today() })
    expect(py.find).toMatchObject({ picks: ['B'], quote: QUOTE })
    const gate = cli(p, ['tickets', 'check-place', '--place', 'build-entry', '--version', 'v1.2', '--json'])
    expect(gate.code, gate.out + gate.err).toBe(0)
    expect(JSON.parse(gate.out)).toMatchObject({ ok: true, ticket: 'T-5' })
    const found = cli(p, ['decisions', 'find', '빈', '--json'])
    expect(found.code, found.err).toBe(0)
    const rec = (JSON.parse(found.out) as Array<Record<string, unknown>>).find((x) => x.id === 'T-5')
    expect(rec).toMatchObject({ answered: true })
    const line = cli(p, ['decisions', 'find', '빈'])
    expect(line.out).toContain('T-5')
    expect(line.out).toContain(QUOTE)
    const { data, body } = parseFrontmatter(text)
    expect(decisionAnswer(data, body)).toMatchObject({ keyed: true, answered: true, picks: ['B'], quote: QUOTE, date: today() })
    expect(decisionChosen(body, data)).toBe('B')
    const [, ans] = brief(f)
    expect(ans).toContain('picked: B')
    expect(ans).toContain(`user's words: ${QUOTE}`)
    expect(ans.split(QUOTE).length - 1).toBe(1)
  }, T)

  test('question-check brief: keyless decision → prose answer, same with or without prdt_lanes', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-7.md', DEC('T-7', '', 'done').replace('## outcome\n\n', '## outcome\n\n- 사용자 답: *"A로"*\n\n'))
    const f = path.join(p.root, 'docs/home/tickets/v1.2/T-7.md')
    const a = brief(f), b = brief(f, false)
    expect(a).toEqual(b)
    expect(a[1]).toBe('- 사용자 답: *"A로"*\n안내가 첫 사용을 돕는다.')
  }, T)

  test('fmt --check value checks for the new keys; answer keys only on type: decision', () => {
    const p = project()
    p.put('docs/home/tickets/v1.2/T-5.md', DEC('T-5', 'answer: [B, x y]\nanswered: 16-12-2026\nanswer_quote: ""\nreversed_by: 12\nstage: shipping\n').replace('recommend: B', 'recommend: best'))
    p.put('docs/home/tickets/v1.2/T-6.md', '---\nid: T-6\nslug: w\ntype: impl\nstage: build\nstatus: open\nassignee: developer\nstarted_by: po\nproblem_confirmed: yesterday\nanswer: [B]\ncreated: 2026-12-16\n---\n\n## problem\n\nx\n\n## outcome\n\n## log\n')
    const r = cli(p, ['tickets', 'fmt', 'T-5', 'T-6', '--check'])
    expect(r.code).not.toBe(0)
    for (const s of ["T-5: answer: ['B', 'x y'] is not a list of option ids", "T-5: answered: '16-12-2026' is not a date (YYYY-MM-DD)",
      'T-5: answer_quote: is empty', "T-5: recommend: 'best' is not an option id", "T-5: reversed_by: '12' is not a ticket id (T-NNN)",
      "T-5: stage: 'shipping' is not one of define · build · ship · retro · idle", 'T-6: answer: is for `type: decision` only',
      "T-6: started_by: 'po' is not `user`", "T-6: problem_confirmed: 'yesterday' is not a date"]) expect(r.out).toContain(s)
    expect(r.out).not.toContain('T-6: stage:')
  }, T)

  test('fmt --check: `answered` · `problem_confirmed` take a real calendar day in ASCII digits only (T-1832)', () => {
    const out = execFileSync('python3', ['-I', '-c',
      'import sys,json\nfrom importlib.machinery import SourceFileLoader\nsys.path.insert(0,sys.argv[1])\n' +
      'cli=SourceFileLoader("prdt_cli_t1832d",sys.argv[1]+"/prdt_cli.py").load_module()\n' +
      'print(json.dumps([cli.ticket_answer_key_problems({"type":"decision",k:v},"") for k in ("answered","problem_confirmed") for v in json.loads(sys.argv[2])]))',
      SCRIPTS, JSON.stringify(['2026-12-16', '2024-02-29', '2026-13-45', '2026-02-30', '２０２６-１２-１６', '2026-12-16\n'])],
    { encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(SCRIPTS, '__no_home__') } })
    const rows = JSON.parse(out) as string[][]
    const bad = (k: string, v: string) => [`${k}: '${v}' is not a date (YYYY-MM-DD)`]
    expect(rows).toEqual(['answered', 'problem_confirmed'].flatMap((k) =>
      [[], [], bad(k, '2026-13-45'), bad(k, '2026-02-30'), bad(k, '２０２６-１２-１６'), []]))
  }, T)

  test('edge_checks E5 does not read reversed_by: T-NNN as a deprecated relation key', () => {
    const out = execFileSync('python3', ['-I', '-c',
      'import sys\nfrom importlib.machinery import SourceFileLoader\nsys.path.insert(0,sys.argv[1])\n' +
      'cli=SourceFileLoader("prdt_cli_t1831e",sys.argv[1]+"/prdt_cli.py").load_module()\n' +
      'print(all(k in cli._TICKET_KNOWN_KEYS for k in ("answer","answered","answer_quote","recommend","reversed_by","started_by","problem_confirmed","stage")))',
      SCRIPTS], { encoding: 'utf8', env: { ...process.env, PRDT_HOME: path.join(SCRIPTS, '__no_home__') } })
    expect(out.trim()).toBe('True')
  }, T)
})
