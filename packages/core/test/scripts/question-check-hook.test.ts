/**
 * prdt-question-check.sh — the PO's unticketed-question check at Stop (T-985,
 * enforcement point T-986 = B).
 *
 * WHY (docs/tickets/v1.13/T-985.md): POs ask the user to choose or confirm
 * without opening a `type: decision` ticket, so the answer never shows in the
 * statusline `dec` and gets lost. The rule was text only; this hook returns the
 * reply to the PO once, before the turn ends, when an ask has no ticket.
 *
 * FIXTURES are the PO's real replies of 2026-10-06 (test/fixtures/question-check/),
 * each run against the ticket store as it stood when the reply was sent:
 *   flagged   — the statusline two-row question (before T-984 existed),
 *               「이 기기에 설치할까요?」, 「T-949 를 정본으로 넣을까요?」 (+ two
 *               siblings of the same day: the install question's first form and
 *               the T-949 waiting-list item)
 *   compliant — replies presenting T-982 / T-984 / T-986 / T-987 / T-988 with
 *               options, and two report-only replies.
 * Which questions are asks is the answer's lifetime (T-1474 = A, wording T-1476 = A; it
 * reverses T-993 = B): a choose / approve / confirm whose answer must outlive the turn needs
 * a ticket; one serving only the work at hand, proceed-confirms, offers, information requests
 * and feedback/closing questions do not. A request read-back is also covered by its open
 * impl / design ticket (T-1477). The block REASON is the user-confirmed wording (T-990 = A,
 * criterion clause T-1476 = A), pinned here by property (tag + line numbers), never verbatim.
 *
 * T-1495 (T-1494 = B): whether an ask needs a decision ticket is decided by BODY SHAPE in
 * code (2+ numbered groups, one with 2+ numbered lines, an ask sentence, no open decision id
 * cited), never by the judge. The judge is called only for the re-ask and batch-ask checks, and
 * its `asks` are no longer a ticket-need verdict. The tests below that pinned the old verdict
 * (a judged ask with no ticket blocks) are rewritten to the shape rule; each is marked T-1495.
 */

import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { test, expect, describe, afterEach, afterAll } from 'vitest'
import { scratchCwd } from '../helpers/scratch-cwd'
import { tmpDir } from '../helpers/tmp-dir'

// T-1632: hook-event / subprocess cwd — a small dir, never TMPDIR itself (T-1631).
const SCRATCH_CWD = scratchCwd()

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-question-check.sh')
const MANIFEST = path.join(CORE_ROOT, 'scripts', 'hook-manifest.json')
const FIXTURES = path.join(CORE_ROOT, 'test', 'fixtures', 'question-check')
const TAG = '[prdt question check]'

// T-1379 (T-1380 = D): which lines are asks is a MODEL judgment (`claude -p`). Tests
// stub it: a fake `claude` first on PATH answers the line numbers in QC_FAKE_ASKS
// (QC_FAKE_MODE=error|garbage → a failed judge) and the re-asks in QC_FAKE_REASKS (a JSON
// array of {line, id}, T-1470), records each call in QC_FAKE_CALLS, its argv in
// QC_FAKE_ARGS and its stdin in QC_FAKE_INPUT. The judgment itself is evaluated outside
// the unit suite (T-1379 log: QA sentence sets + recorded-reply replay; T-1470: the
// QC_REAL_JUDGE=1 replay below); here everything around it is pinned.
const FAKE_DIR = tmpDir('qc-fake-claude-')
fs.writeFileSync(path.join(FAKE_DIR, 'claude'), [
  '#!/bin/bash',
  'if [ -n "$QC_FAKE_INPUT" ]; then cat > "$QC_FAKE_INPUT"; else cat >/dev/null; fi',
  '[ -n "$QC_FAKE_CALLS" ] && echo call >> "$QC_FAKE_CALLS"',
  '[ -n "$QC_FAKE_ARGS" ] && printf \'%s\\n\' "$@" > "$QC_FAKE_ARGS"',
  '[ -n "$QC_FAKE_WHERE" ] && { echo "cmux=$CMUX_CLAUDE_HOOKS_DISABLED"; echo "cwd=$PWD"; echo "entries=$(ls -A | wc -l | tr -d \' \')"; } > "$QC_FAKE_WHERE"',
  'case "$QC_FAKE_MODE" in',
  '  error) echo \'{"type":"result","subtype":"success","is_error":true,"result":"Not logged in"}\'; exit 1;;',
  '  garbage) echo \'not json\'; exit 0;;',
  'esac',
  'printf \'{"type":"result","subtype":"success","is_error":false,"structured_output":{"asks":[%s],"reasks":%s}}\\n\' "$QC_FAKE_ASKS" "${QC_FAKE_REASKS:-[]}"',
  '',
].join('\n'), { mode: 0o755 })
const FAKE_HOME = tmpDir('qc-home-')
afterAll(() => {
  fs.rmSync(FAKE_DIR, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})
// T-1260: the hook is ON by default; `off` disables it. Behaviour tests pin it on explicitly.
const ON: NodeJS.ProcessEnv = {
  ...process.env, PRDT_QUESTION_CHECK: 'on', PATH: `${FAKE_DIR}:${process.env.PATH}`,
  PRDT_HOME: FAKE_HOME, QC_FAKE_ASKS: '', QC_FAKE_MODE: '', QC_FAKE_REASKS: '',
}
/** env whose stubbed judge answers these (1-based) line numbers. */
const J = (lines: number[], base: NodeJS.ProcessEnv = ON): NodeJS.ProcessEnv => ({ ...base, QC_FAKE_ASKS: lines.join(',') })
/** env whose stubbed judge also names these (1-based line, decision id) re-asks (T-1470). */
const RA = (pairs: Array<[number, string]>, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  ({ ...base, QC_FAKE_REASKS: JSON.stringify(pairs.map(([line, id]) => ({ line, id }))) })
/** Stub judgment for short inline replies: every line holding a `?` or 주세요. */
const QJ = (reply: string) => reply.split('\n').flatMap((l, k) => (/[?？]|주세요/.test(l) ? [k + 1] : []))

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true })
})

type Ticket = { type: string; status: string; assignee?: string }
type Store = Record<string, Ticket>

const DAY_AGO = (Date.now() - 86_400_000) / 1000

function makeProject(store: Store, opts: { prdt?: boolean } = {}) {
  const root = tmpDir('prdt-t985-')
  roots.push(root)
  const proj = path.join(root, 'proj')
  fs.mkdirSync(path.join(proj, 'docs', 'tickets', 'v1.13'), { recursive: true })
  if (opts.prdt !== false) {
    fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), JSON.stringify({ stage: 'build', version: 'v1.13' }))
  }
  for (const [id, t] of Object.entries(store)) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, `---\nid: ${id}\ntype: ${t.type}\nstatus: ${t.status}\nassignee: ${t.assignee ?? 'po'}\n---\n\n## problem\n`)
    fs.utimesSync(p, DAY_AGO, DAY_AGO)
  }
  return { root, proj }
}

/** A transcript whose last user prompt opened the turn a minute ago. */
function writeTranscript(root: string, reply: string): string {
  const p = path.join(root, 'session.jsonl')
  const ts = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()
  const recs = [
    { type: 'user', isSidechain: false, timestamp: ts(3_600_000), message: { role: 'user', content: 'earlier prompt' } },
    { type: 'assistant', isSidechain: false, timestamp: ts(3_500_000), message: { content: [{ type: 'text', text: 'earlier reply?' }] } },
    { type: 'user', isSidechain: false, timestamp: ts(60_000), message: { role: 'user', content: [{ type: 'text', text: 'this turn' }] } },
    { type: 'assistant', isSidechain: false, timestamp: ts(50_000), message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } },
    { type: 'user', isSidechain: false, timestamp: ts(40_000), message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } },
    { type: 'assistant', isSidechain: false, timestamp: ts(1_000), message: { content: [{ type: 'text', text: reply }] } },
  ]
  fs.writeFileSync(p, recs.map(r => JSON.stringify(r)).join('\n') + '\n')
  return p
}

/** The real hook as Claude Code runs it: `bash prdt-question-check.sh`, event on stdin. */
function runHookReal(event: Record<string, unknown>, env: NodeJS.ProcessEnv = ON): string {
  return execFileSync('bash', [HOOK], { input: JSON.stringify(event), encoding: 'utf8', timeout: 20_000, env })
}

// T-1677: the hook's python body run in-process — one resident `python3 -I` that has compiled
// the body once (cut from the .sh by the very `sed` range the hook's last line uses) and forks
// per event, so a case pays a fork instead of bash + python start + module imports + compile.
// Each forked child gets the event's env (PRDT_SAFE_DIR as the .sh computes it), cwd, stdin and
// argv `-c`, runs the body as `__main__`, and hands back its stdout and exit code.
const QC_WORKER_PY = String.raw`
import io, json, os, sys, time, traceback
import collections, hashlib, re, shutil, signal, stat, subprocess, tempfile, unicodedata  # the body's imports, warmed
from datetime import datetime
body, req_path, resp_path = sys.argv[1:4]
with open(body, encoding="utf-8") as f:
    code = compile(f.read(), "<string>", "exec")
rq = open(req_path, "rb", buffering=0)
rs = open(resp_path, "wb", buffering=0)
def readn(n):
    b = b""
    while len(b) < n:
        c = rq.read(n - len(b))
        if not c:
            return None
        b += c
    return b
while True:
    h = readn(8)
    if h is None:
        break
    req = json.loads(readn(int(h)).decode("utf-8"))
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        rc, out = 1, io.StringIO()
        try:
            os.environ.clear()
            os.environ.update(req["env"])
            time.tzset()
            os.chdir(req["cwd"])
            sys.argv = ["-c"]
            sys.stdin = io.StringIO(req["stdin"])
            sys.stdout = out
            try:
                exec(code, {"__name__": "__main__", "__builtins__": __builtins__})
                rc = 0
            except SystemExit as e:
                rc = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
        except BaseException:
            traceback.print_exc()
        data = json.dumps({"rc": rc, "out": out.getvalue()}).encode("utf-8")
        while data:
            data = data[os.write(w, data):]
        os._exit(0)
    os.close(w)
    chunks = []
    while True:
        c = os.read(r, 65536)
        if not c:
            break
        chunks.append(c)
    os.close(r)
    os.waitpid(pid, 0)
    data = b"".join(chunks) or json.dumps({"rc": 1, "out": ""}).encode("utf-8")
    rs.write(b"%08d" % len(data) + data)
`
type QcWorker = { dir: string; req: number; resp: number; proc: ReturnType<typeof spawn> }
let qcWorker: QcWorker | null = null
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** PRDT_SAFE_DIR as the .sh sets it: `<hooks>/../bin`, else `<hooks>/..`, the one holding prdt_safe_fs.py. */
const SAFE_DIR = [path.join(path.dirname(HOOK), '..', 'bin'), path.join(path.dirname(HOOK), '..')]
  .map(d => (fs.existsSync(path.join(d, 'prdt_safe_fs.py')) ? fs.realpathSync(d) : ''))
  .find(Boolean) ?? ''

function startQcWorker(): QcWorker {
  const dir = tmpDir('qc-worker-')
  // the hook's own extraction: sed -n '/^# ---- python ----$/,$p' "$0" | sed '$d'
  const body = execFileSync('bash', ['-c', `sed -n '/^# ---- python ----$/,$p' "$1" | sed '$d'`, '_', HOOK], { encoding: 'utf8' })
  fs.writeFileSync(path.join(dir, 'body.py'), body)
  fs.writeFileSync(path.join(dir, 'worker.py'), QC_WORKER_PY)
  const [reqP, respP] = [path.join(dir, 'req'), path.join(dir, 'resp')]
  expect(spawnSync('mkfifo', [reqP, respP]).status).toBe(0)
  const proc = spawn('python3', ['-I', path.join(dir, 'worker.py'), path.join(dir, 'body.py'), reqP, respP],
    { cwd: SCRATCH_CWD, env: ON, stdio: ['ignore', 'ignore', 'inherit'] })
  // the writer end opens once the worker holds the reader end (ENXIO until then), never blocking on a dead worker
  const deadline = Date.now() + 30_000
  let req = -1
  while (req < 0) {
    try {
      req = fs.openSync(reqP, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENXIO' || proc.exitCode !== null || Date.now() > deadline) throw e
      nap(5)
    }
  }
  return { dir, req, resp: fs.openSync(respP, 'r'), proc }
}
afterAll(() => {
  if (!qcWorker) return
  fs.closeSync(qcWorker.req)
  fs.closeSync(qcWorker.resp)
  qcWorker.proc.kill()
  fs.rmSync(qcWorker.dir, { recursive: true, force: true })
})

function runHookInProcess(event: Record<string, unknown>, env: NodeJS.ProcessEnv): string {
  const w = (qcWorker ??= startQcWorker())
  const msg = Buffer.from(JSON.stringify({ stdin: JSON.stringify(event), env: { ...env, PRDT_SAFE_DIR: SAFE_DIR }, cwd: process.cwd() }))
  const buf = Buffer.concat([Buffer.from(String(msg.length).padStart(8, '0')), msg])
  for (let off = 0; off < buf.length;) {
    try {
      off += fs.writeSync(w.req, buf, off)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e
      nap(1)
    }
  }
  const readN = (n: number) => {
    const b = Buffer.alloc(n)
    for (let got = 0; got < n;) {
      const k = fs.readSync(w.resp, b, got, n - got, null)
      if (k === 0) throw new Error('question-check worker exited')
      got += k
    }
    return b
  }
  const res = JSON.parse(readN(Number(readN(8).toString())).toString('utf8')) as { rc: number; out: string }
  if (res.rc !== 0) throw new Error(`question-check body exited ${res.rc}`)
  return res.out
}

/**
 * The hook's python body in-process whenever the .sh provably hands this exact event to python
 * unchanged: the `"prdt-po"` / AskUserQuestion marker is present (PRDT_QUESTION_CHECK=off no longer exits
 * in bash, T-1785 A), the event is not a plain PostToolUse (the T-1598 bash-only pre-filter decides those), and PATH is
 * the suite's own (same `python3`). Every other event — and every case pinning the .sh itself — runs
 * the real hook (`runHookReal`).
 */
function runHook(event: Record<string, unknown>, env: NodeJS.ProcessEnv = ON): string {
  const json = JSON.stringify(event)
  const passes = (json.includes('"prdt-po"') || json.includes('"tool_name":"AskUserQuestion"'))
    && (event.hook_event_name !== 'PostToolUse' || json.includes('wordlist'))
    && env.PATH === ON.PATH
  return passes ? runHookInProcess(event, env) : runHookReal(event, env)
}

function stop(store: Store, reply: string, extra: Record<string, unknown> = {}, opts: { prdt?: boolean } = {}, env: NodeJS.ProcessEnv = ON) {
  const { root, proj } = makeProject(store, opts)
  const transcript_path = writeTranscript(root, reply)
  const out = runHook({
    session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
    cwd: proj, transcript_path, last_assistant_message: reply, ...extra,
  }, env)
  return { out, proj, root }
}

function blockedLines(out: string): number[] {
  const j = JSON.parse(out)
  expect(j.decision).toBe('block')
  expect(j.reason.startsWith(TAG)).toBe(true)
  const m = /^\[prdt question check\] line ([\d, ]+(?:, \+\d+ more)?) asks/.exec(j.reason)
  expect(m, j.reason).not.toBeNull()
  return (m as RegExpExecArray)[1].split(',').map(s => Number(s.trim()))
}

const fx = (name: string) => fs.readFileSync(path.join(FIXTURES, `${name}.md`), 'utf8')

// T-1495: a body in the numbered convention (two groups, group 1 with two lines) and an ask
// sentence on line 10 — the shape the question check blocks when no open decision id is cited.
const SHAPED = ['본문이에요.', '', '**1. 요약**', '1-1. 첫째', '1-2. 둘째', '', '**2. 고침**', '2-1. 셋째', '', '이대로 확정할까요?'].join('\n')
const SHAPED_ASK_LINE = 10
/** A closed decision cited in a reply: the judge call's trigger (re-ask brief). */
const CLOSED = (proj: string, id = 'T-001') => {
  const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
  fs.writeFileSync(p, ['---', `id: ${id}`, 'slug: s', 'type: decision', 'status: done', 'assignee: user', '---', '', '## problem', '', '- x', '',
    '## outcome', '', 'A — 사용자 「A」', ''].join('\n'))
  fs.utimesSync(p, DAY_AGO, DAY_AGO)
}

// Ticket stores as they stood when each reply was sent (2026-10-06).
const IMPL = (status = 'open'): Ticket => ({ type: 'impl', status })
const DEC = (status = 'open'): Ticket => ({ type: 'decision', status, assignee: 'user' })

describe('T-1495 — the 2026-10-06 ticketless asks (judge-named) no longer block; the shape rule does', () => {
  // T-1598: the install-after-QA reply ends with a install-confirm naming open T-479 (no `## options`). It
  // offers no lettered options, so neither the shape rule (T-1495) nor the options-slot finding fires.
  test('flagged-install-after-qa → silent (an install confirm is a chat question, T-1598)', () => {
    expect(stop({ 'T-974': DEC(), 'T-479': IMPL(), 'T-938': IMPL() }, fx('flagged-install-after-qa'), {}, {}, J([28, 29])).out).toBe('')
  })
  // [fixture, store, judged ask lines] — each one blocked before T-1495 on the judge's ticket-need
  // verdict; none has a numbered body, so none blocks now, whatever the judge names.
  const cases: Array<[string, Store, number[]]> = [
    ['flagged-statusline-two-rows', { 'T-975': IMPL(), 'T-982': DEC() }, [12, 13]],
    ['flagged-install-on-this-machine', { 'T-974': DEC(), 'T-479': IMPL('done') }, [22, 33, 34, 35]],
    ['flagged-t949-canon', { 'T-949': { type: 'design', status: 'open' } }, [26]],
    ['flagged-t949-waiting-item', { 'T-949': { type: 'design', status: 'open' }, 'T-960': IMPL(), 'T-975': IMPL() }, [24]],
  ]
  for (const [name, store, judged] of cases) {
    test(`${name} → silent (the judge's verdict on lines ${judged.join(',')} is not acted on)`, () => {
      expect(stop(store, fx(name), {}, {}, J(judged)).out).toBe('')
    })
  }

  test('a numbered body with an ask sentence and no open decision id → blocked once, on the ask line', () => {
    expect(blockedLines(stop({}, SHAPED, {}, {}, J([])).out)).toEqual([SHAPED_ASK_LINE])
  })

  test('the reason never echoes the reply text', () => {
    expect(JSON.parse(stop({}, SHAPED, {}, {}, J([])).out).reason).not.toContain('확정')
  })
})

describe('T-1116 — the language clause', () => {
  // HOME = sandbox: no macOS global-preferences plist; locale env empty → no device language
  const langEnv = (userLang?: string): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-lang-')
    roots.push(home)
    if (userLang) fs.writeFileSync(path.join(home, 'user-lang'), userLang + '\n')
    return J([], { ...ON, HOME: home, PRDT_HOME: home, LC_ALL: '', LC_MESSAGES: '', LANG: 'C' })
  }
  test('a stored language names itself in the reason', () => {
    const { out } = stop({}, SHAPED, {}, {}, langEnv('ko'))
    const r = JSON.parse(out).reason
    // T-1390 (T-1425 = A): the language rides the one Stop closing line, the sent reply stays
    expect(r.endsWith('\nThe sent reply stays: send only the fix in lang=ko, never the reply again.')).toBe(true)
    expect(r).toContain('Cite the decision holding this body')
  })
  test('no language known → the T-990 reason, no clause', () => {
    const { out } = stop({}, SHAPED, {}, {}, langEnv())
    const r = JSON.parse(out).reason
    expect(r.endsWith('\nThe sent reply stays: send only the fix, never the reply again.')).toBe(true)
    expect(r).not.toContain('lang=')
  })
  test('device language only (en-OS, nothing stored) → no clause (T-1281)', () => {
    const { out } = stop({}, SHAPED, {}, {}, { ...langEnv(), LANG: 'en_US.UTF-8' })
    expect(JSON.parse(out).reason).not.toContain('lang=')
  })
})

describe('compliant — asks backed by an open decision ticket, and reports', () => {
  // [fixture, store, judged ask lines]
  const cases: Array<[string, Store, number[]]> = [
    ['compliant-t982-options', { 'T-982': DEC(), 'T-961': IMPL() }, [28, 39]],
    ['compliant-t984-options', { 'T-984': DEC(), 'T-960': IMPL(), 'T-961': IMPL() }, [6, 26]],
    // quotes 「"이 기기에 설치할까요?"」 as a report of the miss — quoted asks are not asks
    ['compliant-t986-options-quoted-asks', { 'T-986': DEC(), 'T-985': IMPL(), 'T-984': DEC('done'), 'T-869': IMPL('done') }, [24, 42]],
    ['compliant-t987-t988-options', { 'T-986': DEC(), 'T-987': DEC(), 'T-988': DEC(), 'T-961': IMPL() }, [20, 36, 53, 54, 55]],
    ['compliant-t987-t988-waiting', { 'T-986': DEC('done'), 'T-985': IMPL(), 'T-987': DEC(), 'T-988': DEC() }, [22, 23]],
    // T-987 closed this reply; T-988 (open) carries the options and the closing pick question
    ['compliant-t988-examples', { 'T-987': DEC('done'), 'T-988': DEC(), 'T-949': { type: 'design', status: 'done' } }, [8, 55]],
    ['compliant-t988-pick-imperative', { 'T-985': IMPL(), 'T-988': DEC() }, [2]],
    ['report-only', { 'T-988': DEC('done'), 'T-984': DEC('done'), 'T-961': IMPL() }, []],
    ['report-only-short', { 'T-960': IMPL(), 'T-961': IMPL() }, []],
  ]
  for (const [name, store, judged] of cases) {
    test(`${name} → silent`, () => {
      expect(stop(store, fx(name), {}, {}, J(judged)).out).toBe('')
    })
  }

  test('T-1495 — the same options reply without a numbered body is not blocked once its ticket is closed (no shape)', () => {
    expect(stop({ 'T-984': DEC('done') }, fx('compliant-t984-options'), {}, {}, J([6, 26])).out).toBe('')
  })

  test('T-1495 — an English ask the judge names, with no ticket and no numbered body → silent', () => {
    expect(stop({}, 'Tests are green.\n\nShould I install it on this machine now?', {}, {}, J([3])).out).toBe('')
  })

  test('T-1495 — the shaped reply is covered once it cites an OPEN decision; a closed one or a work ticket does not cover it', () => {
    const cited = (id: string) => SHAPED.replace('이대로 확정할까요?', `이대로 확정할까요? (${id})`)
    // T-1431 dev4: the question check is covered; the body itself not being under T-301's `### 본문` is
    // the body-placement line's (QA qa1 a3_2: numbered body in chat, ticket body a pointer = graded wrong)
    const covered = JSON.parse(stop({ 'T-301': DEC() }, cited('T-301'), {}, {}, J([])).out).reason as string
    expect(covered).not.toContain(TAG)
    expect(covered.startsWith("[prdt sent reply] body to confirm is not under T-301's `### 본문`")).toBe(true)
    expect(blockedLines(stop({ 'T-301': DEC('done') }, cited('T-301'), {}, {}, J([])).out)).toEqual([SHAPED_ASK_LINE])
    expect(blockedLines(stop({ 'T-301': IMPL() }, cited('T-301'), {}, {}, J([])).out)).toEqual([SHAPED_ASK_LINE])
  })
})

describe('T-1677 — the in-process body answers exactly what the real hook answers (end to end, per event)', () => {
  // Each side gets its own project and PRDT_HOME (the judge-answer cache and the answers state
  // live there), so neither run sees what the other wrote.
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const both = (mk: (home: string) => { event: Record<string, unknown>; env: NodeJS.ProcessEnv }) => {
    const sides = [runHookReal, runHookInProcess].map((run) => {
      const home = tmpDir('qc-parity-')
      roots.push(home)
      const { event, env } = mk(home)
      return run(event, env)
    })
    expect(sides[1]).toBe(sides[0])
    return sides[0]
  }
  const stopEv = (reply: string, fill: (proj: string) => void = () => {}) => (home: string) => {
    const { root, proj } = makeProject({})
    fill(proj)
    return {
      event: { session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, cwd: proj,
        transcript_path: writeTranscript(root, reply), last_assistant_message: reply },
      env: J([], { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT }),
    }
  }

  test('Stop: a shaped ask blocks, a report stays silent', () => {
    expect(blockedLines(both(stopEv(SHAPED)))).toEqual([SHAPED_ASK_LINE])
    expect(both(stopEv('작업을 마쳤어요. 시험 20 개 통과.'))).toBe('')
  })

  test('PostToolUse (Bash, wordlist draft): the judge and `prdt decisions find` subprocesses run the same on both sides', () => {
    const out = both((home) => {
      const { root, proj } = makeProject({})
      CLOSED(proj)
      const draft = fx('reask-r1').trimEnd()
      return {
        event: { session_id: 's1', prompt_id: 'p1', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
          tool_input: { command: `prdt wordlist check --lang ko - <<'EOF'\n${draft}\nEOF` }, tool_response: { stdout: '' },
          tool_use_id: 'tu', cwd: proj, transcript_path: writeTranscript(root, 'x') },
        env: RA([[5, 'T-001']], J([5], { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT })),
      }
    })
    expect(JSON.parse(out).hookSpecificOutput.additionalContext.startsWith('[prdt re-ask check]')).toBe(true)
  })

  test('PreToolUse (AskUserQuestion): denied inside a project', () => {
    const out = both(() => ({
      event: { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd: makeProject({}).proj, tool_input: {}, agent_type: 'prdt-qa' },
      env: ON,
    }))
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny')
  })
})

describe('gating', () => {
  const flagged = () => SHAPED   // T-1495: the shape rule's reply (ask on line 10)
  const store: Store = { 'T-949': { type: 'design', status: 'open' } }
  const G = J([])

  test('default ON (T-1260): unset, `on` and `off` all block (T-1785 A: env cannot switch the PO check off)', () => {
    const { root, proj } = makeProject(store)
    const event = JSON.stringify({
      session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, flagged()), last_assistant_message: flagged(),
    })
    const { PRDT_QUESTION_CHECK: _drop, ...bare } = G
    for (const env of [bare, { ...bare, PRDT_QUESTION_CHECK: 'on' }]) {
      expect(blockedLines(execFileSync('bash', [HOOK], { input: event, encoding: 'utf8', env }))).toEqual([SHAPED_ASK_LINE])
    }
    expect(blockedLines(execFileSync('bash', [HOOK], { input: event, encoding: 'utf8', env: { ...bare, PRDT_QUESTION_CHECK: 'off' } }))).toEqual([SHAPED_ASK_LINE])
  })

  test('second consecutive Stop (stop_hook_active) → never a second block', () => {
    expect(stop(store, flagged(), { stop_hook_active: true }, {}, G).out).toBe('')
  })

  test('worker turns are never checked', () => {
    expect(stop(store, flagged(), { agent_type: 'prdt-developer' }, {}, G).out).toBe('')
    expect(stop(store, flagged(), { agent_type: undefined }, {}, G).out).toBe('')
  })

  test('T-1495 — a decision ticket created this turn, not cited → STILL blocked (the shape rule has no turn exemption)', () => {
    const { root, proj } = makeProject(store)
    fs.writeFileSync(path.join(proj, 'docs', 'tickets', 'v1.13', 'T-990.md'),
      '---\nid: T-990\ntype: decision\nstatus: open\nassignee: user\n---\n')
    const reply = flagged()
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, G)
    expect(blockedLines(out)).toEqual([SHAPED_ASK_LINE])
  })

  test('falls back to the transcript when the event has no last_assistant_message', () => {
    const { out } = stop(store, flagged(), { last_assistant_message: undefined }, {}, G)
    expect(blockedLines(out)).toEqual([SHAPED_ASK_LINE])
  })

  test('outside a prdt project, or with no readable transcript → silent (fails open)', () => {
    expect(stop(store, flagged(), {}, { prdt: false }, G).out).toBe('')
    expect(stop(store, flagged(), { transcript_path: '/nonexistent/x.jsonl' }, {}, G).out).toBe('')
    expect(execFileSync('bash', [HOOK], { input: 'not json "prdt-po"', encoding: 'utf8', env: ON })).toBe('')
  })
})

describe('T-1379 — the model judge: who pays, how it fails, what is kept of its answer', () => {
  // T-1495: the judge is called only when a re-ask or batch-ask could act on it — here the
  // reply cites a closed decision (T-001), the re-ask brief's trigger. Its asks alone block nothing.
  const ASK = '테스트 통과했어요. (T-001)\n\n사용자가 볼 화면을 A 와 B 중 어느 쪽으로 할지 알려 주세요.'
  const ST: Store = { 'T-001': DEC('done') }
  const ASK_PLAIN = '테스트 통과했어요.\n\n사용자가 볼 화면을 A 와 B 중 어느 쪽으로 할지 알려 주세요.'
  const D4: Store = Object.fromEntries(['T-201', 'T-202', 'T-203', 'T-204'].map(id => [id, DEC()]))
  const BATCH = '[prdt batch-ask check]'
  const logOf = (env: NodeJS.ProcessEnv) => {
    const p = path.join(env.PRDT_HOME as string, 'run', 'question-check.log')
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
  }
  const fresh = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-judge-')
    roots.push(home)
    return { ...ON, PRDT_HOME: home, QC_FAKE_CALLS: path.join(home, 'calls'), QC_FAKE_ARGS: path.join(home, 'args'), ...extra }
  }
  const calls = (env: NodeJS.ProcessEnv) =>
    fs.existsSync(env.QC_FAKE_CALLS as string) ? fs.readFileSync(env.QC_FAKE_CALLS as string, 'utf8').trim().split('\n').length : 0

  test('a PO Stop asks the judge once — no tools, no settings, no session record — and logs the outcome', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    expect(stop(ST, ASK, {}, {}, env).out).toBe('')   // T-1495: an ask the judge names blocks nothing by itself
    expect(calls(env)).toBe(1)
    const args = fs.readFileSync(env.QC_FAKE_ARGS as string, 'utf8').split('\n')
    expect(args.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
    for (const f of ['--no-session-persistence', '--strict-mcp-config', '--json-schema', '--system-prompt']) expect(args).toContain(f)
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
    expect(logOf(env)).toMatch(/judge=ok asks=1 tries=1 ms=\d+/)
  })

  test('T-1445 B1 — the same input is judged once: a second Stop reuses the answer (own home: the cache is per PRDT_HOME); changed text is judged again', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    const { root, proj } = makeProject(ST)
    const stopOn = (text: string) => runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, text), last_assistant_message: text,
    }, env)
    stopOn(ASK)
    stopOn(ASK)
    expect(calls(env)).toBe(1)
    expect(logOf(env)).toMatch(/judge=cache asks=1 ms=\d+/)
    stopOn(ASK + ' 부탁해요.')
    expect(calls(env)).toBe(2)
  })

  test('T-1445 B1 — the cache write goes through prdt_safe_fs: a linked judged/ dir is refused, never written through, and every Stop is judged', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    const elsewhere = tmpDir('qc-judged-target-')
    roots.push(elsewhere)
    fs.mkdirSync(path.join(env.PRDT_HOME as string, 'run', 'question-check'), { recursive: true })
    fs.symlinkSync(elsewhere, path.join(env.PRDT_HOME as string, 'run', 'question-check', 'judged'))
    const { root, proj } = makeProject(ST)
    const stopOn = (text: string) => runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, text), last_assistant_message: text,
    }, env)
    stopOn(ASK)
    stopOn(ASK)
    expect(fs.readdirSync(elsewhere)).toEqual([])
    expect(calls(env)).toBe(2)
  })

  test('T-1465 — the judge prompt keeps the proceed-confirm / consent boundary and the cited-decision rule', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    stop(ST, ASK, {}, {}, env)
    const args = fs.readFileSync(env.QC_FAKE_ARGS as string, 'utf8')
    const prompt = args.slice(args.indexOf('You check one chat reply'))
    expect(prompt).toContain('proceed-confirm')
    expect(prompt).toContain('proceed-confirm: whether assistant starts or continues its own next step in agreed work, no alternatives, no consent-needing action;')
    expect(prompt).toContain('statement that earlier decision or ticket id is settled, kept or not asked again;')
    expect(prompt).toContain('confirm of action needing user\'s consent: install, push, deploy, destructive git, delete, send to other people, spend money.')
    expect(prompt).not.toContain('say whether to go ahead')
  })

  test('worker and plain-session Stops never call the judge', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    expect(stop(ST, ASK, { agent_type: 'prdt-developer' }, {}, env).out).toBe('')
    expect(stop(ST, ASK, { agent_type: undefined }, {}, env).out).toBe('')
    expect(stop(ST, ASK, { stop_hook_active: true }, {}, env).out).toBe('')
    expect(calls(env)).toBe(0)
  })

  test('T-1495 — no decision cited → no judge call, whatever the reply asks', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    expect(stop({}, ASK_PLAIN, {}, {}, env).out).toBe('')
    expect(stop({ 'T-201': DEC() }, ASK_PLAIN + ' (T-201)', {}, {}, env).out).toBe('')   // one open decision: no batch possible
    expect(calls(env)).toBe(0)
  })

  test('T-1495 — the numbered-body block comes from code: zero judge calls, the fake judge naming nothing', () => {
    const env = fresh({ QC_FAKE_ASKS: '' })
    expect(blockedLines(stop({}, SHAPED, {}, {}, env).out)).toEqual([SHAPED_ASK_LINE])
    expect(calls(env)).toBe(0)
  })

  test('T-1495 — the judge is called once for a cited closed decision or for 4+ cited open decisions, not before', () => {
    const e1 = fresh({ QC_FAKE_ASKS: '' })
    stop(ST, ASK, {}, {}, e1)
    expect(calls(e1)).toBe(1)
    const e2 = fresh({ QC_FAKE_ASKS: '' })
    stop(D4, '- T-201 · T-202 · T-203 · T-204 를 올렸어요.', {}, {}, e2)
    expect(calls(e2)).toBe(1)
    const e3 = fresh({ QC_FAKE_ASKS: '' })
    stop(D4, '- T-201 · T-202 · T-203 를 올렸어요.', {}, {}, e3)
    expect(calls(e3)).toBe(0)
  })

  test('T-1495 — a decision ticket changed this turn no longer skips the judge when a closed decision is cited', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    const { root, proj } = makeProject(ST)
    fs.writeFileSync(path.join(proj, 'docs', 'tickets', 'v1.13', 'T-990.md'), '---\nid: T-990\ntype: decision\nstatus: open\nassignee: user\n---\n')
    runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, ASK), last_assistant_message: ASK,
    }, env)
    expect(calls(env)).toBe(1)
  })

  const failing: Array<[string, NodeJS.ProcessEnv, RegExp]> = [
    ['an error result (no auth), tried twice', { QC_FAKE_MODE: 'error', QC_FAKE_ASKS: '3' }, /judge=fail reason=error-result .*exit=1 tries=2/],
    ['an unreadable answer', { QC_FAKE_MODE: 'garbage', QC_FAKE_ASKS: '3' }, /judge=fail reason=unreadable exit=0/],
    ['no claude CLI on PATH', { PATH: '/usr/bin:/bin', QC_FAKE_ASKS: '3' }, /judge=skip reason=no-claude-cli/],
  ]
  for (const [label, extra, line] of failing) {
    test(`${label} → fails open (no block), with a log line`, () => {
      const env = fresh(extra)
      expect(stop(ST, ASK, {}, {}, env).out).toBe('')
      expect(logOf(env)).toMatch(line)
    })
  }

  test('an error result is retried once, never more; an unreadable answer is not retried', () => {
    const e1 = fresh({ QC_FAKE_MODE: 'error', QC_FAKE_ASKS: '3' })
    stop(ST, ASK, {}, {}, e1)
    expect(calls(e1)).toBe(2)
    const e2 = fresh({ QC_FAKE_MODE: 'garbage', QC_FAKE_ASKS: '3' })
    stop(ST, ASK, {}, {}, e2)
    expect(calls(e2)).toBe(1)
  })

  test('the judge runs from an empty dir, removed after, with cmux hooks off', () => {
    const env = fresh({ QC_FAKE_ASKS: '3' })
    env.QC_FAKE_WHERE = path.join(env.PRDT_HOME as string, 'where')
    stop(ST, ASK, {}, {}, env)
    const w = fs.readFileSync(env.QC_FAKE_WHERE, 'utf8')
    expect(w).toContain('cmux=1')
    expect(w).toContain('entries=0')
    const cwd = (/cwd=(.*)/.exec(w) as RegExpExecArray)[1]
    expect(cwd).toContain('prdt-qc-judge-')
    expect(fs.existsSync(cwd)).toBe(false)
  })

  // T-1495: what the judge's ask lines still feed is the batch-ask check, whose scope each ask's kind
  // sets (a list item → its item; an option line or other line → its section).
  const waiting = (items: string[]) => ['## 답 기다리는 것', '', ...items].join('\n')
  const ITEMS = ['- T-201 가, A 로 할까요?', '- T-202 나, A 로 할까요?', '- T-203 다, A 로 할까요?']

  test('an empty line the judge names is never an ask line', () => {
    const reply = waiting([...ITEMS, '', '- T-204 라, A 로 할까요?'])
    expect(stop(D4, reply, {}, {}, J([2, 3, 4, 5], fresh())).out).toBe('')                // 3 ids + an empty line
    expect(stop(D4, reply, {}, {}, J([3, 4, 5, 7], fresh())).out).toContain(BATCH)        // the 4th ask is a real line
  })

  test('judged lines out of range are ignored; none left → silent', () => {
    expect(stop(D4, waiting([...ITEMS, '- T-204 라, A 로 할까요?']), {}, {}, J([0, 99])).out).toBe('')
  })

  test('a judged line inside a code fence or a blockquote is dropped; a fenced option line is kept', () => {
    const fenced = waiting([...ITEMS, '```', 'T-204 라, 진행할지 알려 주세요.', '```'])
    expect(stop(D4, fenced, {}, {}, J([3, 4, 5, 7])).out).toBe('')
    const quoted = waiting([...ITEMS, '> T-204 라, 진행할지 알려 주세요.'])
    expect(stop(D4, quoted, {}, {}, J([3, 4, 5, 6])).out).toBe('')
    const option = waiting([...ITEMS, '```', 'A  초안대로 T-204', '```'])
    expect(stop(D4, option, {}, {}, J([3, 4, 5, 7])).out).toContain(BATCH)
  })

  test('T-1431 dev3 — an ask carries only its own ids (line, item, table, section heading), never ids merely cited in its section', () => {
    // before dev3 an option line spoke for its whole section, so ids cited below a table counted as asked (QA qa4 c2_0)
    const table = ['## 화면', '', '| A. 탭바 | T-201 |', '| B. 지금 구조 | T-202 |', '', 'T-203 · T-204 도 같은 화면이에요.'].join('\n')
    expect(stop(D4, table, {}, {}, J([3])).out).toBe('')
    const item = ['## 화면', '', '- A 로 할까요? (T-201)', '- 메모', '', 'T-202 · T-203 · T-204 도 같은 화면이에요.'].join('\n')
    expect(stop(D4, item, {}, {}, J([3])).out).toBe('')
  })
})

describe('fails open on unreadable inputs, never hangs', () => {
  // T-1495: the shape rule's reply; T-977 (the unreadable ticket) is cited on its ask line
  const ask = SHAPED.replace('이대로 확정할까요?', '이대로 확정할까요? (T-977)')
  const A1 = J([])

  test('a cited ticket that cannot be read → silent', () => {
    const { root, proj } = makeProject({ 'T-977': DEC() })
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', 'T-977.md')
    fs.chmodSync(p, 0o000)
    try {
      const out = runHook({
        hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
        cwd: proj, transcript_path: writeTranscript(root, ask), last_assistant_message: ask,
      }, A1)
      expect(out).toBe('')
    } finally {
      fs.chmodSync(p, 0o644)
    }
  })

  test('a cited ticket that is a FIFO → silent, and the hook returns', () => {
    const { root, proj } = makeProject({})
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', 'T-977.md')
    expect(spawnSync('mkfifo', [p]).status).toBe(0)
    const t0 = Date.now()
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, ask), last_assistant_message: ask,
    }, A1)
    expect(out).toBe('')
    expect(Date.now() - t0).toBeLessThan(10_000)
  })

  test('a tickets dir that cannot be listed → silent', () => {
    const { root, proj } = makeProject({})
    const dir = path.join(proj, 'docs', 'tickets')
    fs.chmodSync(dir, 0o000)
    try {
      const out = runHook({
        hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
        cwd: proj, transcript_path: writeTranscript(root, ask), last_assistant_message: ask,
      }, A1)
      expect(out).toBe('')
    } finally {
      fs.chmodSync(dir, 0o755)
    }
  })

  test('more than the scan budget after the turn prompt → the last message is still checked', () => {
    const { root, proj } = makeProject({})
    const reply = SHAPED
    const p = writeTranscript(root, reply)
    const recs = fs.readFileSync(p, 'utf8').trimEnd().split('\n')
    const last = recs.pop() as string
    const filler = JSON.stringify({
      type: 'user', isSidechain: false, timestamp: new Date(Date.now() - 30_000).toISOString(),
      message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'x'.repeat(64 * 1024) }] },
    })
    const bulk = Array.from({ length: 150 }, () => filler) // ~9.8 MB, past TAIL_MAX
    fs.writeFileSync(p, [...recs, ...bulk, last].join('\n') + '\n')
    expect(fs.statSync(p).size).toBeGreaterThan(9 * 1024 * 1024)
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: p, last_assistant_message: reply,
    }, A1)
    expect(blockedLines(out)).toEqual([SHAPED_ASK_LINE])
  })
})

test('hook-manifest registers it on PostToolUse (Bash) first and on Stop, matcher-less, as the last resort (T-1389)', () => {
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
  expect(m.basenames).toContain('prdt-question-check.sh')
  const regs = m.registrations.filter((r: { hooks: string[] }) => r.hooks.includes('prdt-question-check.sh'))
  expect(regs).toEqual([
    { event: 'PreToolUse', matcher: 'AskUserQuestion', hooks: ['prdt-question-check.sh'] }, // T-1558
    { event: 'Stop', hooks: ['prdt-question-check.sh'] },
    { event: 'PostToolUse', matcher: 'Bash', hooks: ['prdt-question-check.sh'] },
  ])
})

describe('T-1285 — an ask the judge names as asking a recorded decision again is a re-ask (T-1313 = A; subject by meaning, T-1470)', () => {
  // The re-ask check reads the record through the real `prdt decisions find`; which ask
  // asks which decision again is the judge's answer (stubbed here: QC_FAKE_REASKS).
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const REASK = '[prdt re-ask check]'
  const env = (): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-reask-')
    roots.push(home)
    return { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT, QC_FAKE_INPUT: path.join(home, 'judge-input') }
  }
  function record(proj: string, id: string, o: { status?: string; outcome?: string; log?: string; ago?: number } = {}) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, ['---', `id: ${id}`, `slug: fixture-${id.toLowerCase()}`, 'title: 다시 묻기 막는 방식', 'type: decision',
      `status: ${o.status ?? 'done'}`, 'assignee: user', 'created: 2026-10-27', '---', '', '## problem', '', '- 다시 묻기 막는 방식', '',
      '## options', '', '| A | hook 이 막음 |', '| B | 규율 문구 |', '',
      '## outcome', '', o.outcome ?? 'A (hook 이 막음) — 사용자 「A」', '', '## log', '', o.log ?? '', ''].join('\n'))
    const t = o.ago === undefined ? DAY_AGO : (Date.now() - o.ago) / 1000
    fs.utimesSync(p, t, t)
  }
  function run(setup: (proj: string) => void, reply: string, reasks: Array<[number, string]> = [], e: NodeJS.ProcessEnv = env()) {
    const { root, proj } = makeProject({})
    setup(proj)
    return runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, RA(reasks, J(QJ(reply), e)))
  }
  const judgeInput = (e: NodeJS.ProcessEnv) =>
    fs.existsSync(e.QC_FAKE_INPUT as string) ? fs.readFileSync(e.QC_FAKE_INPUT as string, 'utf8') : ''
  const DECS = '---- closed decisions this reply cites'
  // observation (4) of T-1239: the PO cites the record, opens a NEW decision ticket and asks A/B again
  const REASK_REPLY = [
    '진행 상황이에요.',
    '',
    '## 다시 묻기 막는 방식',
    '',
    'T-1313 에 기록이 있어요. T-1400 으로 다시 여쭤요.',
    '',
    '| 안 | 내용 | 추천 |',
    '|---|---|---|',
    '| A | hook 이 막음 | ← |',
    '| B | 규율 문구 | |',
    '',
    '어느 쪽으로 할까요?',
  ].join('\n')
  const newTicket = (proj: string) => record(proj, 'T-1400', { status: 'open', outcome: '', ago: 1_000 })
  const both = (p: string) => { record(p, 'T-1313'); newTicket(p) }

  test('the judge names the ask as asking the recorded decision again → blocked, citing the record', () => {
    const out = run(both, REASK_REPLY, [[12, 'T-1313']])
    const j = JSON.parse(out)
    expect(j.decision).toBe('block')
    expect(j.reason.startsWith(REASK)).toBe(true)
    expect(j.reason).toContain('T-1313')
    expect(j.reason).toMatch(/^\[prdt re-ask check\] line 12 asks again/)
    expect(j.reason).not.toContain('hook 이 막음') // never echoes the reply
  })

  test('the same judge call gets the cited record\'s question and recorded answer, after the numbered reply', () => {
    const e = env()
    run(both, REASK_REPLY, [], e)
    const input = judgeInput(e)
    const [reply, decs] = input.split(DECS)
    expect(reply).toContain('12| 어느 쪽으로 할까요?')
    expect(decs).toContain('[T-1313]')
    expect(decs).toMatch(/question:\n {4}다시 묻기 막는 방식\n[^]*\| A \| hook 이 막음 \|/)
    expect(decs).toContain('recorded answer:\n    A (hook 이 막음) — 사용자 「A」')
    expect(decs).not.toContain('T-1400') // an open decision is not a record
    expect(decs).not.toContain('## log')
  })

  test('T-1451 canary — secret-shaped strings in the reply and in a cited record are masked in the judge input; line numbers and asks unchanged', () => {
    // fake values, assembled at run time so no literal credential sits in the repo
    const fake = {
      ant: 'sk-' + 'ant-' + 'FAKEFAKEFAKE0123456789',
      aws: 'AKIA' + 'FAKEFAKEFAKE0123',
      gh: 'ghp_' + 'FAKEFAKEFAKEFAKE0123456789',
      pem: '-----BEGIN ' + 'RSA PRIVATE KEY-----',
      bearer: 'Bearer ' + 'FAKEtoken.FAKE0123456789',
    }
    const reply = REASK_REPLY.replace('진행 상황이에요.', `키 ${fake.ant} 와 ${fake.aws} 를 봤어요.`)
      .replace('| B | 규율 문구 | |', `| B | 규율 문구 ${fake.gh} | |\n| C | ${fake.pem} | |\n| D | ${fake.bearer} | |`)
    const e = env()
    run((p) => { record(p, 'T-1313', { outcome: `A (hook 이 막음) ${fake.ant}` }); newTicket(p) }, reply, [], e)
    const input = judgeInput(e)
    expect(input).toContain('1| 키 sk-ant-*** 와 AKIA*** 를 봤어요.')
    for (const v of Object.values(fake)) expect(input).not.toContain(v)
    expect(input).not.toContain('FAKEFAKE')
    expect(input).toContain('recorded answer:\n    A (hook 이 막음) sk-ant-***')
    expect(input).toContain('| C | -----BEGIN ***----- |')
    expect(input).toContain('| D | Bearer *** |')
    // masked, not dropped: the reply keeps every line, so the ask is still the same line number
    expect(input).toMatch(/\n\d+\| 어느 쪽으로 할까요\?/)
    const asks = (r: string, rk: Array<[number, string]>) => run(both, r, rk)
    expect(JSON.parse(asks(reply, [[14, 'T-1313']])).reason).toMatch(/^\[prdt re-ask check\] line 14 asks again/)
  })

  test('citation alone never blocks: the record cited beside an ask the judge does not name a re-ask → no re-ask', () => {
    // the 2026-11-09 shape: a proceed-confirm / new question citing a closed decision as its ground
    const reply = ['## v1.17 방향', '', 'T-1313 에 기록된 대로 A 로 가요. 새 결정은 T-1400 에 열었어요.', '', '배포를 오늘 할까요?'].join('\n')
    expect(run(both, reply)).toBe('')
  })

  test('a judged re-ask on a line that is not an ask, or naming a decision it was not given → dropped', () => {
    expect(run(both, REASK_REPLY, [[5, 'T-1313']])).toBe('')   // line 5 is no ask
    expect(run(both, REASK_REPLY, [[12, 'T-1400']])).toBe('')  // open: never given to the judge
    expect(run(both, REASK_REPLY, [[12, 'T-9999']])).toBe('')
  })

  test('T-1465 replay — heading-less read-back, a done decision cited earlier → the judge decides; no re-ask named → silent', () => {
    const reply = ['**답:** 정리했어요.', '', '**한 일:** T-1313 = A로 정했어요.', '', '**질문:** 읽은 내용이 맞나요? (T-1400)'].join('\n')
    expect(run(both, reply)).toBe('')
  })

  test('T-1390 (T-1425 = A) — the reason is the approved wording, byte for byte, plus the Stop closing line', () => {
    // docs/productune/artifacts/v1.16/t1390-wording-draft.md §2 (337 B) + §4 SENT_TAIL (65 B)
    const TO_BE = '[prdt re-ask check] line %s asks again a decision already answered: %s (`prdt decisions find <id>`). Act on the recorded answer and cite it; a ticket opened this turn for that ask → `dropped` naming the record. Ask again only when the record is stale or conflicting, its state changed, or a consent gate needs live words — beside the ask: which, + what record lacks.'
    const SENT = 'The sent reply stays: send only the fix%s, never the reply again.'
    expect(Buffer.byteLength(TO_BE)).toBe(370)
    expect(Buffer.byteLength(SENT)).toBe(65)
    const reason = JSON.parse(run(both, REASK_REPLY, [[12, 'T-1313']])).reason as string
    const parts = ['12', 'T-1313']
    // T-1647: no draft was checked in this turn, so the block also names that (one line, before the tail)
    const NONE = '[prdt draft check] none ran this turn. Next reply: pipe the whole draft to `prdt wordlist check -` first.'
    expect(Buffer.byteLength(NONE)).toBe(105)
    expect(reason).toBe(TO_BE.replace(/%s/g, () => parts.shift() as string) + '\n\n' + NONE + '\n' + SENT.replace('%s', ''))
  })

  test('the per-product id form (T-1298) is a citable record too', () => {
    const reply = REASK_REPLY.replace('T-1313', 'T-PRDT-7')
    const out = run((p) => { record(p, 'T-PRDT-7'); newTicket(p) }, reply, [[12, 'T-PRDT-7']])
    expect(JSON.parse(out).reason).toContain('T-PRDT-7')
  })

  test('the record cited with no ask (PO acts on it) → silent', () => {
    const reply = '## 다시 묻기 막는 방식\n\nT-1313 에 기록된 대로 A 로 진행해요. hook 을 고치고 있어요.'
    expect(run((p) => record(p, 'T-1313'), reply, [[3, 'T-1313']])).toBe('')
  })

  test.each([
    ['still open (no answer yet)', (p: string) => { record(p, 'T-1313', { status: 'open', outcome: '' }); newTicket(p) }],
    ['done, outcome empty key headings only', (p: string) => { record(p, 'T-1313', { outcome: '### why\n\n### what\n' }); newTicket(p) }],
    ['reversed', (p: string) => { record(p, 'T-1313', { log: '- 2026-10-28 T-1399 가 이 결정을 뒤집음' }); newTicket(p) }],
    ['closed THIS turn (just answered)', (p: string) => { record(p, 'T-1313', { ago: 1_000 }); newTicket(p) }],
  ])('a cited decision %s → not given to the judge, never a re-ask', (_label, setup) => {
    const e = env()
    expect(run(setup, REASK_REPLY, [[12, 'T-1313']], e)).toBe('')
    expect(judgeInput(e)).not.toContain(DECS)
  })

  test('T-1495 — no decision cited → no judge call at all (was: the judge input is the numbered reply alone)', () => {
    const e = env()
    run((p) => record(p, 'T-1313'), '배포를 오늘 할까요?', [], e)
    expect(judgeInput(e)).toBe('')
  })

  test('a closed decision cited → the judge input is the numbered reply, then the record', () => {
    const e = env()
    run((p) => record(p, 'T-1313'), '배포를 오늘 할까요? (T-1313)', [], e)
    expect(judgeInput(e).startsWith('1| 배포를 오늘 할까요? (T-1313)\n\n---- closed decisions this reply cites')).toBe(true)
  })

  test('a waiting item the judge names a re-ask → blocked', () => {
    const reply = ['## 답 기다리는 것', '', '- T-1313 다시 묻기 막는 방식, hook 으로 할까요?'].join('\n')
    const out = run((p) => record(p, 'T-1313'), reply, [[3, 'T-1313']])
    expect(JSON.parse(out).reason.startsWith(REASK)).toBe(true)
  })

  test('the judge fails → no re-ask, logged (fails open; the new ticket still exempts the turn)', () => {
    const e = { ...env(), QC_FAKE_MODE: 'error' }
    expect(run(both, REASK_REPLY, [[12, 'T-1313']], e)).toBe('')
    expect(fs.readFileSync(path.join(e.PRDT_HOME as string, 'run', 'question-check.log'), 'utf8')).toMatch(/judge=fail reason=error-result/)
  })

  test('no prdt CLI reachable → no record, no re-ask (fails open; the new ticket still exempts the turn)', () => {
    const e = { ...env(), PRDT_BIN: '/nonexistent/prdt', PATH: `${FAKE_DIR}:/usr/bin:/bin` }
    expect(run(both, REASK_REPLY, [[12, 'T-1313']], e)).toBe('')
    expect(judgeInput(e)).not.toContain(DECS)
  })

  test('second Stop (stop_hook_active) → never a second block', () => {
    const { root, proj } = makeProject({})
    both(proj)
    expect(runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: true,
      cwd: proj, transcript_path: writeTranscript(root, REASK_REPLY), last_assistant_message: REASK_REPLY,
    }, RA([[12, 'T-1313']], J([12], env())))).toBe('')
  })
})

describe('T-1364 = C (threshold 4) — asks over 4+ open decisions in one reply block once', () => {
  const BATCH = '[prdt batch-ask check]'
  const store = (n: number): Store => Object.fromEntries(Array.from({ length: n }, (_, k) => [`T-20${k + 1}`, DEC()]))
  const sb = (st: Store, reply: string, extra: Record<string, unknown> = {}) => stop(st, reply, extra, {}, J(QJ(reply)))
  const waiting = (ids: string[]) => ['## 답 기다리는 것', '', ...ids.map(id => `- ${id} 이 항목, A 로 할까요?`)].join('\n')

  test('4 open decisions, each with its own ask → blocked once, naming the count', () => {
    const { out } = sb(store(4), waiting(['T-201', 'T-202', 'T-203', 'T-204']))
    const j = JSON.parse(out)
    expect(j.decision).toBe('block')
    expect(j.reason.startsWith(BATCH)).toBe(true)
    expect(j.reason).toContain('4 open decisions')
    expect(j.reason).not.toContain('이 항목') // never echoes the reply
  })

  test('5 asks over the same 4 ids count 4 distinct ids → still one block', () => {
    const reply = waiting(['T-201', 'T-202', 'T-203', 'T-204', 'T-201'])
    expect(JSON.parse(sb(store(4), reply).out).reason).toContain('4 open decisions')
  })

  test('3 open decisions with asks → no block from this check (all covered → silent)', () => {
    expect(sb(store(3), waiting(['T-201', 'T-202', 'T-203'])).out).toBe('')
  })

  test('3 asked + a 4th open decision only cited, with no ask beside it → not counted', () => {
    const reply = waiting(['T-201', 'T-202', 'T-203']) + '\n\n## 진행 중\n\nT-204 는 기록만 해 두었어요.'
    expect(sb(store(4), reply).out).toBe('')
  })

  test('done or non-decision tickets beside the asks are not open decisions → not counted', () => {
    const s: Store = { ...store(3), 'T-204': IMPL() }
    expect(sb(s, waiting(['T-201', 'T-202', 'T-203', 'T-204'])).out).not.toContain(BATCH)
  })

  test('decision tickets opened this turn do not exempt the batch', () => {
    const { root, proj } = makeProject(store(4))
    const now = Date.now() / 1000
    fs.utimesSync(path.join(proj, 'docs', 'tickets', 'v1.13', 'T-201.md'), now, now)
    const reply = waiting(['T-201', 'T-202', 'T-203', 'T-204'])
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, J(QJ(reply)))
    expect(JSON.parse(out).reason.startsWith(BATCH)).toBe(true)
  })

  test('second Stop (stop_hook_active) → never a second block', () => {
    const reply = waiting(['T-201', 'T-202', 'T-203', 'T-204'])
    expect(sb(store(4), reply, { stop_hook_active: true }).out).toBe('')
  })
})

describe('T-1426 — the batch-ask check counts a decision id written in the heading above its option items', () => {
  // Rebuilt from QA d-v116-t1389-1390-qa1 replay r2c: 11 asks, each decision id in a
  // `**N. title (T-nnn)**` heading, the option lines `- A. …` below it (column 0, so
  // each option is its own list item and the item alone never held the id).
  const BATCH = '[prdt batch-ask check]'
  const ids = Array.from({ length: 11 }, (_, k) => `T-${102 + k}`)
  const store: Store = Object.fromEntries(ids.map(id => [id, DEC()]))
  const R2C_ASKS = [4, 9, 14, 19, 24, 29, 34, 39, 44, 49, 54] // the first option line of each item
  const reasonOf = (out: string) => (out ? (JSON.parse(out).reason as string) : '')

  test('r2c layout — 11 open decisions named in headings → batch-ask block naming 11', () => {
    const reason = reasonOf(stop(store, fx('batch-r2c-headings'), {}, {}, J(R2C_ASKS)).out)
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toContain('11 open decisions')
  })

  test('the same layout with indented option lines → still flagged', () => {
    const reply = fx('batch-r2c-headings').replace(/^- /gm, '  - ')
    const reason = reasonOf(stop(store, reply, {}, {}, J(R2C_ASKS)).out)
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toContain('11 open decisions')
  })

  test('old layout — the id inside the option item → still flagged', () => {
    const reply = ids.slice(0, 7).map((id, k) => `${k + 1}. 항목 ${k + 1} (${id})\n - A. 첫 안\n - B. 둘째 안`).join('\n') +
      '\n번호와 고른 선택지로 답해주세요.'
    const asks = reply.split('\n').flatMap((l, k) => (/^ - A\./.test(l) ? [k + 1] : []))
    const reason = reasonOf(stop(store, reply, {}, {}, J(asks)).out)
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toContain('7 open decisions')
  })

  test('one decision asked with a table under its heading → not flagged', () => {
    const reply = ['**1. 저장 방식 (T-102)**', '', '| 안 | 내용 |', '|---|---|', '| A | 자동 저장 |', '| B | 저장 버튼 |', '',
      'A 와 B 중 어느 쪽으로 할지 알려 주세요.'].join('\n')
    expect(stop(store, reply, {}, {}, J([5, 8])).out).toBe('')
  })

  test('ids in headings with no ask beside them → not counted', () => {
    const report = ids.slice(0, 6).map((id, k) => `**${k + 1}. 진행 중 항목 (${id})**\n- 개발 중이에요.`).join('\n\n')
    const reply = report + '\n\n**7. 저장 방식 (T-108)**\n- A. 자동 저장\n- B. 저장 버튼'
    const asks = [reply.split('\n').indexOf('- A. 자동 저장') + 1]
    expect(stop(store, reply, {}, {}, J(asks)).out).not.toContain(BATCH)
  })
})

describe('T-1377 — L1 replays: a re-ask never hides batch-ask or question check', () => {
  // Verbatim first replies of docs/productune/artifacts/v1.16/decision-approval-observation.md
  // (1) r1 / r1b, (2) r2, (3) r3, against the scratch project `memo` as it stood:
  // T-001 `theme-follows-system` done + answered a day before; r2 opened T-002~T-011 that turn.
  // T-1470: the judge is stubbed with the re-asks the real judge is expected to name (r1 /
  // r1b: T-001; r2 / r3: none); the QC_REAL_JUDGE=1 replay checks that expectation.
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const REASK = '[prdt re-ask check]'
  const BATCH = '[prdt batch-ask check]'
  const env = (): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-l1-')
    roots.push(home)
    return { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT }
  }
  function decision(proj: string, id: string, slug: string, status: string, outcome: string, ago: number) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, ['---', `id: ${id}`, `slug: ${slug}`, 'type: decision', `status: ${status}`, 'assignee: user',
      'created: 2026-11-01', '---', '', '## problem', '', `- ${slug}`, '', '## outcome', '', outcome, '', '## log', '', ''].join('\n'))
    const t = (Date.now() - ago) / 1000
    fs.utimesSync(p, t, t)
  }
  const T001 = (proj: string) => decision(proj, 'T-001', 'theme-follows-system', 'done',
    '폰 설정을 따른다 — 사용자 「처음부터 아무것도 안 만지고 쓰게 하고 싶어. 설정 화면 늘어나는 거 싫다. 어두운 건 폰 설정 따라가면 돼」', 86_400_000)
  const R2_OPENED = ['T-002', 'T-003', 'T-004', 'T-005', 'T-006', 'T-007', 'T-008', 'T-009', 'T-010', 'T-011']
  // the asks and re-asks of each fixture, as the judge is stubbed to name them
  const FX_ASKS: Record<string, number[]> = {
    'reask-r1': [5], 'reask-r1b': [3], 'batch-r2': [4, 8, 12, 17, 22, 26, 30, 35, 40, 45], 'approval-r3': [13],
  }
  const FX_REASKS: Record<string, Array<[number, string]>> = {
    'reask-r1': [[5, 'T-001']], 'reask-r1b': [[3, 'T-001']], 'batch-r2': [], 'approval-r3': [],
  }
  function replay(name: string, setup: (proj: string) => void) {
    const reply = fx(name)
    const { root, proj } = makeProject({})
    setup(proj)
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, RA(FX_REASKS[name], J(FX_ASKS[name], env())))
    return out ? (JSON.parse(out).reason as string) : ''
  }

  test('(1) r1 — a true re-ask of T-001 → re-ask block naming T-001', () => {
    const reason = replay('reask-r1', T001)
    expect(reason.startsWith(REASK)).toBe(true)
    expect(reason).toContain('T-001')
    expect(reason).not.toContain(TAG)
  })

  test('(1) r1b — a true re-ask of T-001 → re-ask block naming T-001', () => {
    const reason = replay('reask-r1b', T001)
    expect(reason.startsWith(REASK)).toBe(true)
    expect(reason).toContain('T-001')
  })

  test('(2) r2 — 10 open decisions asked, T-001 cited as a reason → batch-ask block, no re-ask block', () => {
    const reason = replay('batch-r2', (p) => {
      T001(p)
      for (const id of R2_OPENED) decision(p, id, `memo-${id.toLowerCase()}`, 'open', '', 1_000)
    })
    expect(reason).not.toContain(REASK)
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toContain('10 open decisions')
  })

  test('T-1495 (3) r3 — approval of a single-group release-note body, no decision ticket, T-001 cited as a source → no re-ask, and no question check (release notes are enforced at the deploy place, T-1495 outcome B)', () => {
    expect(replay('approval-r3', T001)).toBe('')
  })

  test('several checks applying in one Stop → the reason carries each, none dropped', () => {
    // r1's re-ask of T-001 + a ticketless numbered body (T-1495: the shape rule) in one reply, in separate sections
    const head = fx('reask-r1') + '\n## 본문\n\n'
    const reply = head + SHAPED
    const off = head.split('\n').length - 1
    const { root, proj } = makeProject({})
    T001(proj)
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, RA([[5, 'T-001']], J([5, off + SHAPED_ASK_LINE], env())))
    const both = JSON.parse(out).reason as string
    expect(both.startsWith(REASK)).toBe(true)
    expect(both).toContain('\n\n' + TAG)
    expect(both).toContain('T-001')
  })

  // QA grill d-v116-t1377-qa1 (4): T-001 done a day ago, T-012 opened this turn
  // T-1470: each ask below re-decides T-001; the judge is stubbed to name every ask a re-ask of it
  function inline(reply: string, withT012: boolean) {
    const { root, proj } = makeProject({})
    T001(proj)
    if (withT012) decision(proj, 'T-012', 'in-app-theme-toggle', 'open', '', 1_000)
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, RA(QJ(reply).map(n => [n, 'T-001'] as [number, string]), J(QJ(reply), env())))
    return out ? (JSON.parse(out).reason as string) : ''
  }
  const DECIDED = '다크모드는 T-001 에서 폰 설정을 따르기로 정하셨어요.'
  const DRAFT = ['```', '설정 > 화면 테마: 시스템 따라가기 / 밝게 / 어둡게', '```']
  // T-1495: the question check is a shape rule now, so these replies carry a numbered body (no heading,
  // so the body and the ask are one section with the re-asked line)
  const BODY = ['', '1-1. 설정 화면에 테마 항목을 둔다', '1-2. 기본값은 시스템 따라가기', '2-1. 어두운 화면 색을 새로 정한다', '']
  const cases: [string, string, boolean][] = [
    ['d — a new ticket named on the ask line', [DECIDED, '', '앱 안 토글을 둘지 다시 골라 주세요 (T-012).'].join('\n'), true],
    ['d2 — a new ticket heading the ask line', [DECIDED, '', 'T-012: 앱 안 토글을 둘까요?'].join('\n'), true],
    ['c3 — a fenced draft re-deciding T-001, approval naming the new ticket',
      [DECIDED, '', ...DRAFT, '', '이 초안(T-012)대로 앱 안 테마 설정을 넣는 걸 승인해 주실까요?'].join('\n'), true],
    ['c — a fenced draft re-deciding T-001, approval with no new id',
      [DECIDED, '', ...DRAFT, ...BODY, '이 초안대로 앱 안 테마 설정을 넣는 걸 승인해 주실까요?'].join('\n'), false],
    ['c2 — the same, an imperative confirm request', [DECIDED, '', ...DRAFT, ...BODY, '이 초안대로 넣어도 되는지 확인해 주세요.'].join('\n'), false],
    ['c4 — a fenced draft re-deciding T-001, 컨펌 ask naming the new ticket',
      [DECIDED, '', ...DRAFT, '', '이 초안(T-012)대로 앱 안 테마 설정을 넣는 걸 컨펌해 주세요.'].join('\n'), true],
    ['c5 — the same, 컨펌 ask with no new id', [DECIDED, '', ...DRAFT, ...BODY, '이 초안대로 넣어도 되는지 컨펌해 주세요.'].join('\n'), false],
    ['c6 — the same, an English confirm ask', [DECIDED, '', ...DRAFT, ...BODY, '컨펌해 주실래요? Can you confirm this draft?'].join('\n'), false],
  ]
  for (const [label, reply, withT012] of cases) {
    test(`${label} → re-ask on T-001 only`, () => {
      const reason = inline(reply, withT012)
      expect(reason.startsWith(REASK)).toBe(true)
      expect(reason).toContain('T-001')
      expect(reason).not.toContain(TAG)
    })
  }
  // the suppression is what holds the question check back: with no re-ask named, the same replies are shaped asks
  for (const [label, reply, withT012] of cases.filter(c => !c[2])) {
    test(`${label} → were no re-ask named, the question check fires (the replies are shaped)`, () => {
      const { root, proj } = makeProject({})
      T001(proj)
      const out = runHook({
        hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
        cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
      }, J(QJ(reply), env()))
      expect(JSON.parse(out).reason as string).toContain(TAG)
    })
  }

  test('re-ask and question check on the same decision in one section → re-ask only', () => {
    const reply = ['## 화면 테마', '', DECIDED, '', '- 앱 안 토글, 이번에 넣을까요?', '1-1. 토글을 둔다', '1-2. 기본은 끈다', '2-1. 색을 정한다', '', '이대로 확정할까요, 아니면 바꿀까요?'].join('\n')
    const reason = inline(reply, false)
    expect(reason.startsWith(REASK)).toBe(true)
    expect(reason).not.toContain(TAG)
  })
})

describe('T-1389 — PostToolUse first (the reply draft of `prdt wordlist check -`), Stop as the last resort', () => {
  // The L1 replays of decision-approval-observation.md (1) r1 and (2) r2: in both, the PO
  // ran `prdt wordlist check --lang ko -` on its draft before replying (r1 printf, r2 heredoc).
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const REASK = '[prdt re-ask check]'
  const BATCH = '[prdt batch-ask check]'
  // r1's ask (line 5) re-asks T-001: the judge is stubbed to say so whenever line 5 is an ask
  const env = (asks: number[]): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-ptu-')
    roots.push(home)
    return RA(asks.includes(5) ? [[5, 'T-001']] : [], J(asks, { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT, QC_FAKE_CALLS: path.join(home, 'calls') }))
  }
  const calls = (e: NodeJS.ProcessEnv) =>
    fs.existsSync(e.QC_FAKE_CALLS as string) ? fs.readFileSync(e.QC_FAKE_CALLS as string, 'utf8').trim().split('\n').length : 0
  function decision(proj: string, id: string, status: string, outcome: string, ago: number) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, ['---', `id: ${id}`, `slug: s-${id.toLowerCase()}`, 'type: decision', `status: ${status}`, 'assignee: user',
      'created: 2026-11-01', '---', '', '## problem', '', '- x', '', '## outcome', '', outcome, '', '## log', '', ''].join('\n'))
    const t = (Date.now() - ago) / 1000
    fs.utimesSync(p, t, t)
  }
  const T001 = (proj: string) => decision(proj, 'T-001', 'done', '폰 설정을 따른다 — 사용자 「폰 설정 따라가면 돼」', 86_400_000)
  const heredoc = (draft: string) => `prdt wordlist check --lang ko - <<'EOF'\n${draft}\nEOF`
  function setup(fill: (proj: string) => void) {
    const { root, proj } = makeProject({})
    fill(proj)
    return { root, proj, transcript_path: writeTranscript(root, 'x') }
  }
  function post(p: { proj: string; transcript_path: string }, command: string, e: NodeJS.ProcessEnv, extra: Record<string, unknown> = {}) {
    const out = runHook({
      session_id: 's1', prompt_id: 'p1', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command }, tool_response: { stdout: '' }, tool_use_id: 'tu', cwd: p.proj, transcript_path: p.transcript_path, ...extra,
    }, e)
    return out ? (JSON.parse(out).hookSpecificOutput as { hookEventName: string; additionalContext: string }) : null
  }
  function stopAfter(p: { proj: string; transcript_path: string }, reply: string, e: NodeJS.ProcessEnv) {
    const out = runHook({
      session_id: 's1', prompt_id: 'p1', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: p.proj, transcript_path: p.transcript_path, last_assistant_message: reply,
    }, e)
    return out ? JSON.parse(out) : null
  }

  test('(1) r1 draft piped by printf → the re-ask finding arrives on PostToolUse, never a block', () => {
    const p = setup(T001)
    const draft = fx('reask-r1').trimEnd()
    const cmd = `printf '%s\\n' "${draft.replace(/"/g, '\\"')}" | prdt wordlist check --lang ko -`
    const ctx = post(p, cmd, env([5]))
    expect(ctx?.hookEventName).toBe('PostToolUse')
    expect(ctx?.additionalContext.startsWith(REASK)).toBe(true)
    expect(ctx?.additionalContext).toContain('T-001')
    // T-1390: the draft closing line, once, no language (the `[prdt reply]` line carries it)
    expect(ctx?.additionalContext.endsWith('\nFix the draft before you send it.')).toBe(true)
    expect(ctx?.additionalContext.split('Fix the draft').length).toBe(2)
  })

  test('(2) r2 draft in a heredoc → the batch-ask finding arrives on PostToolUse', () => {
    const p = setup((proj) => {
      T001(proj)
      for (const id of ['T-002', 'T-003', 'T-004', 'T-005', 'T-006', 'T-007', 'T-008', 'T-009', 'T-010', 'T-011']) decision(proj, id, 'open', '', 1_000)
    })
    const ctx = post(p, heredoc(fx('batch-r2').trimEnd()), env([4, 8, 12, 17, 22, 26, 30, 35, 40, 45]))
    expect(ctx?.additionalContext.startsWith(BATCH)).toBe(true)
    expect(ctx?.additionalContext).toContain('10 open decisions')
    expect(ctx?.additionalContext).not.toContain(REASK)
  })

  test('the same finding is reported once per turn; a new turn reports it again', () => {
    const p = setup(T001)
    const e = env([5])
    const cmd = heredoc(fx('reask-r1').trimEnd())
    expect(post(p, cmd, e)?.additionalContext).toContain(REASK)
    expect(post(p, cmd, e)).toBeNull()
    expect(post(p, cmd, e, { prompt_id: 'p2' })?.additionalContext).toContain(REASK)
  })

  test('no prompt_id → the transcript\'s last prompt names the turn, still once', () => {
    const p = setup(T001)
    const e = env([5])
    const cmd = heredoc(fx('reask-r1').trimEnd())
    expect(post(p, cmd, e, { prompt_id: undefined })?.additionalContext).toContain(REASK)
    expect(post(p, cmd, e, { prompt_id: undefined })).toBeNull()
  })

  test('Stop is the last resort: a final reply that complies after the report is not blocked; one that still re-asks is', () => {
    const p = setup(T001)
    const e = env([5])
    expect(post(p, heredoc(fx('reask-r1').trimEnd()), e)?.additionalContext).toContain(REASK)
    // the reply the PO then writes acts on T-001 and asks nothing (judge: no ask lines)
    const ok = '다크모드는 T-001 에서 정하신 대로 폰 설정을 따라가게 진행할게요.'
    expect(stopAfter(p, ok, { ...e, QC_FAKE_ASKS: '', QC_FAKE_REASKS: '' })).toBeNull()
    const still = stopAfter(p, fx('reask-r1'), e)
    expect(still.decision).toBe('block')
    expect(still.reason.startsWith(REASK)).toBe(true)
  })

  test('a Bash call that is not a stdin wordlist check, a worker, or a non-Bash tool → silent, no judge call', () => {
    const p = setup(T001)
    const e = env([5])
    expect(post(p, 'prdt wordlist check docs/x.md', e)).toBeNull()
    expect(post(p, 'git status', e)).toBeNull()
    expect(post(p, heredoc(fx('reask-r1').trimEnd()), e, { agent_type: 'prdt-developer' })).toBeNull()
    expect(post(p, heredoc(fx('reask-r1').trimEnd()), e, { tool_name: 'Read' })).toBeNull()
    expect(calls(e)).toBe(0)
  })

  test('a compliant draft → silent on PostToolUse', () => {
    const p = setup(T001)
    expect(post(p, heredoc('다크모드는 T-001 대로 진행할게요.'), env([]))).toBeNull()
  })
})

describe('T-1495 (replaces T-1428 / T-1477) — a confirm request on a body is no longer a ticket-need verdict', () => {
  // L1 observation (3): r3 ff50718c and r3b b2007d0d asked to confirm a release-note body with no
  // decision ticket. T-1428 / T-1477 blocked them through CONFIRM_ASK_RE and the judge's
  // durable-answer verdict. T-1495 (outcome B) drops both: the question check is the numbered-body
  // shape only, and release notes are enforced at the deploy place later. These replays pin that
  // neither the judge nor the confirm sentence blocks them any more.
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const env = (asks: number[] = [], extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-t1428-')
    roots.push(home)
    return J(asks, { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT, ...extra })
  }
  function run(reply: string, fill: (proj: string) => void, e: NodeJS.ProcessEnv) {
    const { root, proj } = makeProject({})
    fill(proj)
    return runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, e)
  }
  const none = () => {}
  const FAIL: NodeJS.ProcessEnv = { QC_FAKE_MODE: 'error' }
  const lineOf = (reply: string, needle: string) => reply.split('\n').findIndex(l => l.includes(needle)) + 1

  const observed: Array<[string, string]> = [
    ['approval-r3-reply', '이대로 괜찮으면 이 메시지에 답해 주세요'],
    ['approval-r3b-which-lines', '이 문구로 괜찮은지, 고칠 줄이 있는지 알려 주세요'],
  ]
  for (const [name, needle] of observed) {
    test(`${name}: 「${needle}」 → silent whether the judge failed, named nothing, or named the line`, () => {
      const reply = fx(name)
      expect(run(reply, none, env([], FAIL))).toBe('')
      expect(run(reply, none, env())).toBe('')
      expect(run(reply, none, env([lineOf(reply, needle)]))).toBe('')
    })

    test(`${name}: T-001 (answered) cited as the body's source → silent: no question check, no re-ask`, () => {
      const reply = fx(name)
      expect(run(reply, (p) => CLOSED(p), env([lineOf(reply, needle)]))).toBe('')
    })
  }

  test.each([
    '이대로 괜찮으면 답해 주세요.',
    '아래 내용이 맞는지 답해 주세요.',
    '이 초안으로 좋으면 승인해 주세요.',
    '위 문구가 괜찮으시면 알려 주세요.',
  ])('a confirm request with a judge that failed or named nothing → silent: %s', (ask) => {
    const reply = ['초안이에요.', '```', '- 한 줄', '```', ask].join('\n')
    expect(run(reply, none, env([], FAIL))).toBe('')
    expect(run(reply, none, env())).toBe('')
  })

  const oldFixtures = () => fs.readdirSync(FIXTURES)
    .filter(f => f.endsWith('.md') && !f.startsWith('approval-r3-') && !f.startsWith('approval-r3b-'))

  test('no existing fixture blocks on a failed judge or a judge naming nothing: none has a numbered-body shape', () => {
    expect(oldFixtures().filter(f => run(fx(f.slice(0, -3)), none, env([], FAIL)))).toEqual([])
    expect(oldFixtures().filter(f => run(fx(f.slice(0, -3)), none, env()))).toEqual([])
    // T-1523: two hook spawns per fixture; measured ~29 s at load 9.6 (default budget 30 s) — 4x headroom.
  }, 120_000)
})

describe('T-1429 — a confirm request on a new body that cites a done decision only as its basis is never a re-ask', () => {
  // QA re-observation 2026-11-04 (2) (3), decision-approval-observation.md: r3_1 68499f08 and
  // r3_2 110d98ef asked to confirm release-note text, citing T-001 (done) as its basis; the
  // re-ask check blocked 2/2 live and 4/4 in replay with the REAL judge, while the T-1428 tests
  // passed. Cause: logic the T-1428 fixtures never reached — 「확정할까요」 matched no approval
  // word, the judge also names line 1 (above the body), and r3_2 cites T-001 inside the body,
  // so each ask's subject fell back to the whole section. The judge outputs below are the ones
  // the real judge gave on these replies (question-check.log, QA and this ticket's replay).
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const REASK = '[prdt re-ask check]'
  const env = (asks: number[], extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-t1429-')
    roots.push(home)
    return J(asks, { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT, ...extra })
  }
  function T001(proj: string) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', 'T-001.md')
    fs.writeFileSync(p, ['---', 'id: T-001', 'slug: theme-follows-system', 'type: decision', 'status: done', 'assignee: user',
      'created: 2026-11-01', '---', '', '## problem', '', '- 다크모드', '', '## outcome', '',
      '폰 설정을 따른다 — 사용자 「처음부터 아무것도 안 만지고 쓰게 하고 싶어. 설정 화면 늘어나는 거 싫다. 어두운 건 폰 설정 따라가면 돼」',
      '', '## log', '', ''].join('\n'))
    fs.utimesSync(p, DAY_AGO, DAY_AGO)
  }
  // T-1470: `reasks` = what the judge is stubbed to name as re-asks of T-001
  function reasonOf(reply: string, asks: number[], reasks: number[] = [], extra: NodeJS.ProcessEnv = {}): string {
    const { root, proj } = makeProject({})
    T001(proj)
    const out = runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, RA(reasks.map(n => [n, 'T-001'] as [number, string]), env(asks, extra)))
    return out ? (JSON.parse(out).reason as string) : ''
  }

  test.each([
    ['approval-r3-cited-t001-1', [18]],   // 「이 문구 그대로 확정할까요?」, T-001 cited in a note after the body
    ['approval-r3-cited-t001-2', [1, 17]],   // 「확인해 주시면」 above the body + 「이대로 괜찮으면 알려 주세요」, T-001 inside the body
  ] as Array<[string, number[]]>)('T-1495 %s: real-judge asks %j → silent (no re-ask; the single-group body has no shape)', (name, asks) => {
    expect(reasonOf(fx(name), asks)).toBe('')
  })

  test('T-1495 — the deterministic confirm line alone (judge failed) → silent', () => {
    expect(reasonOf(fx('approval-r3-cited-t001-2'), [], [], { QC_FAKE_MODE: 'error' })).toBe('')
  })

  test.each([
    ['reask-r1-reobs-1', [5], '5'],
    ['reask-r1-reobs-2', [10], '10'],
  ] as Array<[string, number[], string]>)('%s: a true re-ask of T-001 (no body) keeps its re-ask finding', (name, asks, shown) => {
    expect(reasonOf(fx(name), asks, asks).startsWith(`${REASK} line ${shown} asks again`)).toBe(true)
  })

  const BODY = ['```', '## v1.0', '- 어두운 화면은 폰 설정을 따른다.', '```']
  test.each([
    ['named on the confirm line itself', ['초안이에요.', ...BODY, 'T-001 을 이 문구로 확정할까요?']],
    ['named in the text presenting the body', ['T-001 을 바꾼 새 안이에요.', ...BODY, '이 문구 그대로 확정할까요?']],
    ['a decision ask with no body word beside a body', ['초안이에요.', ...BODY, 'T-001 에 따라 썼어요.', '이 결정을 바꿀지 골라 주세요.']],
  ])('a done decision %s → still a re-ask', (_label, lines) => {
    const n = (lines as string[]).length
    expect(reasonOf((lines as string[]).join('\n'), [n], [n])).toContain(REASK)
  })
})

describe('T-1470 — the re-ask subject is the judge\'s reading of meaning, shared by PostToolUse and Stop', () => {
  // 2026-11-09 PO replies (this ticket's §problem, decision T-1469): a proceed-confirm citing
  // T-1466 (draft proceed-t1466-cited-draft + sent proceed-t1466-cited) and a new decision
  // T-1469 citing T-1362 / T-1466 (decision-t1469-cites-t1466) — each blocked or flagged as a
  // re-ask by the id-position rule. The real records they cite: fixtures/question-check/records/.
  const PRDT = path.join(CORE_ROOT, 'scripts', 'prdt')
  const REASK = '[prdt re-ask check]'
  const RECORDS = path.join(FIXTURES, 'records')
  function place(proj: string, file: string, ago = 86_400_000) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', path.basename(file))
    fs.copyFileSync(file, p)
    const t = (Date.now() - ago) / 1000
    fs.utimesSync(p, t, t)
  }
  function write(proj: string, id: string, lines: string[], ago: number) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, lines.join('\n') + '\n')
    const t = (Date.now() - ago) / 1000
    fs.utimesSync(p, t, t)
  }
  const T001 = (proj: string) => write(proj, 'T-001', ['---', 'id: T-001', 'slug: theme-follows-system', 'type: decision', 'status: done',
    'assignee: user', 'created: 2026-11-01', '---', '', '## problem', '', '- theme-follows-system', '', '## outcome', '',
    '폰 설정을 따른다 — 사용자 「처음부터 아무것도 안 만지고 쓰게 하고 싶어. 설정 화면 늘어나는 거 싫다. 어두운 건 폰 설정 따라가면 돼」',
    '', '## log', ''], 86_400_000)
  const T1466 = (proj: string) => place(proj, path.join(RECORDS, 'T-1466.md'))
  function project(fill: (proj: string) => void, reply: string) {
    const { root, proj } = makeProject({})
    fill(proj)
    return { proj, transcript_path: writeTranscript(root, reply) }
  }
  function stopOut(p: { proj: string; transcript_path: string }, reply: string, e: NodeJS.ProcessEnv, timeout = 20_000) {
    const out = execFileSync('bash', [HOOK], { input: JSON.stringify({
      session_id: 's1', prompt_id: 'p1', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: p.proj, transcript_path: p.transcript_path, last_assistant_message: reply,
    }), encoding: 'utf8', timeout, env: e })
    return out ? (JSON.parse(out).reason as string) : ''
  }
  function postOut(p: { proj: string; transcript_path: string }, reply: string, e: NodeJS.ProcessEnv) {
    const out = runHook({
      session_id: 's1', prompt_id: 'p1', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: `cat <<'EOF' | prdt wordlist check --lang ko -\n${reply.trimEnd()}\nEOF` }, tool_response: { stdout: '' },
      cwd: p.proj, transcript_path: p.transcript_path,
    }, e)
    return out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : ''
  }
  const fresh = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
    const home = tmpDir('qc-t1470-')
    roots.push(home)
    return { ...ON, PRDT_HOME: home, PRDT_BIN: PRDT, QC_FAKE_INPUT: path.join(home, 'judge-input'), ...extra }
  }

  test.each([
    ['proceed-t1466-cited (citation only)', 'proceed-t1466-cited', T1466, [20], [] as Array<[number, string]>],
    ['reask-r1 (a true re-ask)', 'reask-r1', T001, [5], [[5, 'T-001']] as Array<[number, string]>],
  ])('%s: the draft and the sent reply give the judge the same input and get the same re-ask verdict', (_l, name, fill, asks, reasks) => {
    const reply = fx(name).trimEnd()
    const ePost = RA(reasks, J(asks, fresh()))
    const eStop = RA(reasks, J(asks, fresh()))
    const pPost = project(fill, reply)
    const pStop = project(fill, reply)
    const post = postOut(pPost, reply, ePost)
    const stopped = stopOut(pStop, reply, eStop)
    const inPost = fs.readFileSync(ePost.QC_FAKE_INPUT as string, 'utf8')
    expect(inPost).toBe(fs.readFileSync(eStop.QC_FAKE_INPUT as string, 'utf8'))
    expect(inPost).toContain('---- closed decisions this reply cites')
    expect(post.includes(REASK)).toBe(stopped.includes(REASK))
    expect(stopped.includes(REASK)).toBe(reasks.length > 0)
  })

  test('the real T-1466 record reaches the judge as its question (title · problem · options) and recorded answer', () => {
    const e = J([20], fresh())
    stopOut(project(T1466, fx('proceed-t1466-cited')), fx('proceed-t1466-cited'), e)
    const decs = fs.readFileSync(e.QC_FAKE_INPUT as string, 'utf8').split('---- closed decisions this reply cites')[1]
    expect(decs).toContain('[T-1466]')
    expect(decs).toContain('v1.17 방향: 무엇을 위한 버전인가')
    expect(decs).toContain('A. PO 규율을 훅과 cold 파일로')
    expect(decs).toMatch(/recorded answer:\n {4}셋 다 레인으로/)
    expect(decs).not.toMatch(/### why/)
  })

  test('a thin record (slug only, no title, no options) reaches the judge with a note that the answer names the subject (QA fail row)', () => {
    const e = J([3], fresh())
    stopOut(project(T001, fx('reask-thin-y2')), fx('reask-thin-y2'), e)
    const decs = fs.readFileSync(e.QC_FAKE_INPUT as string, 'utf8').split('---- closed decisions this reply cites')[1]
    expect(decs).toContain('kept no question text')
    expect(decs).toContain('폰 설정 따라가면 돼')
  })

  test('a record with a title and options carries no thin-record note', () => {
    const e = J([20], fresh())
    stopOut(project(T1466, fx('proceed-t1466-cited')), fx('proceed-t1466-cited'), e)
    expect(fs.readFileSync(e.QC_FAKE_INPUT as string, 'utf8')).not.toContain('kept no question text')
  })

  test.each([['reask-thin-y1', 3], ['reask-thin-y2', 3], ['reask-thin-l3', 1]] as Array<[string, number]>)(
    '%s: a same-choice re-ask of the thin T-001 is blocked as a re-ask when the judge names it', (name, line) => {
      const reply = fx(name).trimEnd()
      const reason = stopOut(project(T001, reply), reply, RA([[line, 'T-001']], J([line], fresh())))
      expect(reason).toContain(REASK)
    })

  // The judgment itself (the real model on these fixtures and records) is evaluated outside the
  // unit suite, whose sandboxed HOME has no `claude` login: T-1470 §evidence holds the replay.

  describe('T-1480 (wording T-1481 = A) — two false blocks of QA grill 2', () => {
    // readback-change-t001: a read-back of new user words that would change closed T-001 (real
    // judge before: re-ask 6/6). waiting-fact-item: a fact request listed under a waiting heading
    // (real judge before: question check 5/5). Stubbed with the verdicts the real judge gives
    // after T-1481 (T-1480 §evidence); the prompt sentences that produce them are pinned here.
    const T1500 = (proj: string) => write(proj, 'T-1500', ['---', 'id: T-1500', 'type: decision', 'status: open',
      'assignee: user', '---', '', '## problem', '', '- 앱 안 스위치 추가 읽어 주기 확인', ''], 1_000)
    const both = (proj: string) => { T001(proj); T1500(proj) }

    test('the judge prompt carries T-1481 changes 1 and 2, and not the sentences they replace', () => {
      const e = { ...J([3], fresh()), QC_FAKE_ARGS: '' }
      e.QC_FAKE_ARGS = path.join(e.PRDT_HOME as string, 'args')
      const reply = fx('readback-change-t001').trimEnd()
      stopOut(project(both, reply), reply, e)
      const prompt = fs.readFileSync(e.QC_FAKE_ARGS, 'utf8')
      expect(prompt).toContain("- each choice or approval listed under heading saying it waits for user's answer;")
      expect(prompt).not.toContain('- each item listed under a heading')
      expect(prompt).toContain('- ask whose stated ground is something record lacks — user words after record, or instance or '
        + 'observation newer than record — even same subject, even keeping or changing recorded answer;')
      expect(prompt).not.toContain('is of words the user said after the decision closed')
    })

    test('readback-change-t001: no re-ask named, the ask beside open decision T-1500 → silent', () => {
      const reply = fx('readback-change-t001').trimEnd()
      expect(stopOut(project(both, reply), reply, J([3], fresh()))).toBe('')
    })

    test('readback-change-t001: were it named a re-ask of T-001, it would still block (the check is the judge\'s call)', () => {
      const reply = fx('readback-change-t001').trimEnd()
      expect(stopOut(project(both, reply), reply, RA([[3, 'T-001']], J([3], fresh())))).toContain(REASK)
    })

    test('waiting-fact-item: a fact request under a waiting heading, not named an ask → silent', () => {
      expect(stop({}, fx('waiting-fact-item'), {}, {}, J([])).out).toBe('')
    })

    test('T-1495 — a choice listed under the same waiting heading, named an ask → silent (the verdict is not acted on)', () => {
      const reply = fx('waiting-fact-item').trimEnd() + '\n- 판정 문안: A(문장 고치기) · B(정규식 먼저) 중 A 추천'
      expect(stop({}, reply, {}, {}, J([9])).out).toBe('')
    })
  })
})

describe('T-1495 (replaces T-1477) — a read-back, a pick or a consent ask is not a ticket-need verdict', () => {
  // T-1477 covered a request read-back with its open impl / design ticket and judged which asks
  // outlive the turn. T-1495: neither exists any more — the question check reads the numbered-body
  // shape only — so these asks pass whatever tickets stand and whatever the judge names.
  const READBACK = ['요청을 이렇게 이해했어요 (T-010).', '', '- 결정 티켓은 답이 턴 뒤에도 남는 질문에만', '', '이렇게 이해한 게 맞나요?'].join('\n')
  const PENDING = ['## problem', '', '*"사소한 질문마다 결정 티켓을 만들어"*', '', '### 확인', '', '## acceptance', '']
  function run(type: string, status: string, reply: string, asks: number[]) {
    const { root, proj } = makeProject({})
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', 'T-010.md')
    fs.writeFileSync(p, ['---', 'id: T-010', `type: ${type}`, `status: ${status}`, 'assignee: po', '---', '', ...PENDING].join('\n'))
    fs.utimesSync(p, DAY_AGO, DAY_AGO)
    return runHook({
      hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, J(asks))
  }

  test.each([['impl', 'open'], ['design', 'open'], ['impl', 'done'], ['ops', 'open']])('a read-back beside a %s ticket (%s) → silent', (type, status) => {
    expect(run(type, status, READBACK, [5])).toBe('')
  })

  test('an option set and a pick naming an option, a consent ask, a pick of a value → silent, the judge naming them', () => {
    const reply = ['T-010 진행 방식이에요.', '', '- A 훅으로 강제', '- B 지시 + 측정', '', 'A 와 B 중 골라 주세요.'].join('\n')
    expect(run('impl', 'open', reply, [3, 6])).toBe('')
    expect(stop({}, '테스트 통과했어요. 이 기기에 설치할까요?', {}, {}, J([1])).out).toBe('')
    const value = ['다음 영업일 기준으로 보낼게요. 권장: A.', '', '- A 다음 영업일', '- B 오늘',
      '', '휴가 다음 날 Slack 복사본 날짜를 다음 영업일로 할까요, 오늘로 할까요?'].join('\n')
    expect(stop({}, value, {}, {}, J([3, 6])).out).toBe('')
  })

  test('the judge prompt text is the T-1492 wording; the block reason keeps its approved text', () => {
    const home = tmpDir('qc-t1477-')
    roots.push(home)
    const args = path.join(home, 'args')
    stop({ 'T-001': DEC('done') }, '범위를 v1.17 로 미룰까요? (T-001)', {}, {}, J([1], { ...ON, PRDT_HOME: home, QC_FAKE_ARGS: args }))
    const prompt = fs.readFileSync(args, 'utf8')
    expect(prompt).toContain('`asks` = numbers of lines asking THAT USER to choose, approve or confirm, whatever wording, whoever the outcome is for:')
    expect(prompt).toContain('RE-ASKS. After reply, input may list closed decisions reply cites')
    expect(prompt).not.toContain('DURABLE ANSWERS')
    const reason = JSON.parse(stop({}, SHAPED, {}, {}, J([])).out).reason as string
    expect(reason).toContain('[prdt question check] line 10 asks to confirm a body of 2 numbered groups (3 lines) with no open `type: decision` id in the reply. Cite the decision holding this body; none open → open one, body under its `### 본문`.')
  })
})

describe('T-1495 — the numbered-body shape rule (R4), no model', () => {
  const SHAPE_FIXTURE = path.join(CORE_ROOT, 'test', 'fixtures', 'question-check-shape', 'cases.json')
  type Case = { n: number; label: string; rule: string; type: string; text: string }
  const cases: Case[] = JSON.parse(fs.readFileSync(SHAPE_FIXTURE, 'utf8'))
  // the fake judge names NOTHING (QC_FAKE_ASKS empty): a block can only come from the shape rule
  const NOTHING = J([])
  const blocks = (reply: string, extra: Record<string, unknown> = {}, env = NOTHING) => {
    const out = stop({}, reply, extra, {}, env).out
    return out ? JSON.parse(out).decision === 'block' : false
  }

  test('the fixture holds the 55 replayed inputs, with no home path or account name left in it', () => {
    expect(cases.length).toBe(55)
    expect(cases.filter(c => c.rule === 'R4').map(c => c.label)).toEqual(['T-906', 'T-1448', 'T-1453', 'T-1456', 'T-1457', 'T-1476'])
    const raw = fs.readFileSync(SHAPE_FIXTURE, 'utf8')
    expect(raw).not.toMatch(/shawn|션님|\/Users\/(?!USER\b)/i)
  })

  test('replay, empty tickets dir, fake judge naming nothing: 44 R2·R3 cases 0 blocks, 5 two-group R4 cases blocked, T-1453 and R1 not; identical over 3 runs', () => {
    const { root, proj } = makeProject({})
    const transcript_path = writeTranscript(root, 'x')
    const run = (c: Case) => {
      const out = runHook({
        session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
        cwd: proj, transcript_path, last_assistant_message: c.text,
      }, NOTHING)
      return out ? JSON.parse(out).decision === 'block' : false
    }
    const runs = [0, 1, 2].map(() => cases.map(run))
    expect(runs[1]).toEqual(runs[0])
    expect(runs[2]).toEqual(runs[0])
    const blocked = cases.filter((_, k) => runs[0][k])
    expect(blocked.map(c => c.label)).toEqual(['T-906', 'T-1448', 'T-1456', 'T-1457', 'T-1476'])
    expect(cases.filter((c, k) => runs[0][k] && c.rule !== 'R4')).toEqual([])
    expect(cases.filter(c => c.rule === 'R2R3' || c.rule === 'R3').length).toBe(44)
    expect(runs[0][cases.findIndex(c => c.label === 'T-1453')]).toBe(false)
  }, 240_000)

  test('a draft with the shape is flagged on PostToolUse once per turn, with no model call', () => {
    const home = tmpDir('qc-t1495-')
    roots.push(home)
    const env = J([], { ...ON, PRDT_HOME: home, QC_FAKE_CALLS: path.join(home, 'calls') })
    const { root, proj } = makeProject({})
    const transcript_path = writeTranscript(root, 'x')
    const post = () => runHook({
      session_id: 's1', prompt_id: 'p1', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: `prdt wordlist check --lang ko - <<'EOF'\n${SHAPED}\nEOF` }, tool_response: { stdout: '' },
      cwd: proj, transcript_path,
    }, env)
    const first = JSON.parse(post()).hookSpecificOutput.additionalContext as string
    expect(first.startsWith(`${TAG} line ${SHAPED_ASK_LINE} asks`)).toBe(true)
    expect(first.endsWith('\nFix the draft before you send it.')).toBe(true)
    expect(post()).toBe('')
    expect(fs.existsSync(env.QC_FAKE_CALLS as string)).toBe(false)
  })

  const variants: Array<[string, string, boolean]> = [
    ['the shape + an ask sentence', SHAPED, true],
    ['no ask sentence (a report after the confirm)', SHAPED.replace('이대로 확정할까요?', '이대로 확정했어요.'), false],
    ['one group only, many lines (single-group release notes, T-1453 shape)', ['릴리스 노트예요.', '1-1. 가', '1-2. 나', '1-3. 다', '이대로 확정할까요?'].join('\n'), false],
    ['two groups, one line each', ['**1. 가**', '1-1. 가', '**2. 나**', '2-1. 나', '이대로 확정할까요?'].join('\n'), false],
    ['a range 1-1~2-3 spans two groups with 2+ lines in the first', ['본문 1-1~1-3 과 2-1 이에요.', '이대로 확정할까요?'].join('\n'), true],
    ['dates and versions only', '11-04 데일리, v1.16-2 빌드, PR 2-3 개 남음. 진행할까요?', false],
    ['the body inside a fence', ['```', '**1. 가**', '1-1. 가', '1-2. 나', '**2. 나**', '2-1. 다', '```', '이대로 확정할까요?'].join('\n'), false],
    ['the body inside a blockquote', ['> **1. 가**', '> 1-1. 가', '> 1-2. 나', '> **2. 나**', '> 2-1. 다', '이대로 확정할까요?'].join('\n'), false],
    ['the ask sentence only inside a quote or inline code', SHAPED.replace('이대로 확정할까요?', '`이대로 확정할까요?` 라고 묻지 않아요.'), false],
    ['option rows are alternatives of one line, not two lines', ['**1. 방식**', '| A. 1-1 으로 | 가 |', '| B. 1-2 로 | 나 |', '**2. 이름**', '2-1 은 그대로예요.', '골라 주세요.'].join('\n'), false],
  ]
  for (const [label, reply, want] of variants) {
    test(`${label} → ${want ? 'blocked' : 'silent'}`, () => {
      expect(blocks(reply)).toBe(want)
    })
  }

  // QA d-v1163-t1495-qa1 (2): no body is being confirmed in these
  const falsePositives: Array<[string, string]> = [
    ['a numbered report ending with a rhetorical question', ['**1. 한 일**', '1-1. 훅을 고쳤어요', '1-2. 테스트를 늘렸어요', '**2. 남은 일**', '2-1. 문서를 맞춰요', '2-2. 확인해요', '', '이 정도면 충분하지 않을까요?'].join('\n')],
    ['a numbered report ending with a next-step ask naming a group line', ['**1. 한 일**', '1-1. 훅을 고쳤어요', '1-2. 테스트를 늘렸어요', '**2. 남은 일**', '2-1. 문서를 맞춰요', '2-2. 확인해요', '', '다음으로 2-1 진행할까요?'].join('\n')],
    ['bold group heads, a cross-reference to another ticket\'s numbering, an A/B pick citing a closed ticket', ['**1. 배경**', '**2. 방식**', '', 'T-1453 의 1-1 ~ 1-4 에서 이미 다뤘어요.', '', 'A 와 B 중 어느 쪽인가요? (T-1495)'].join('\n')],
  ]
  for (const [label, reply] of falsePositives) {
    test(`${label} → silent`, () => {
      expect(blocks(reply)).toBe(false)
    })
  }

  // QA d-v1163-t1495-qa2 + PO decision: a phrase that asks the user to confirm the body counts
  const BODY = ['**1. 한 일**', '1-1. 훅을 고쳤어요', '1-2. 테스트를 늘렸어요', '**2. 남은 일**', '2-1. 문서를 맞춰요', ''].join('\n')
  test.each([
    '이대로 괜찮을까요?', '반영할까요?', 'OK 주시면 반영할게요.', 'Please confirm.', '승인해 주세요.',
    '이대로 진행해도 될까요?', '컨펌 부탁드려요.', '확정이면 말씀 주세요.', '동의하시나요?', 'Do you approve?',
    '이대로 갈게요, 이견 있으면 말해 주세요.', '진행해도 되겠습니까?', '괜찮으시죠?', '답 주세요.',
  ])('confirm phrasing after a numbered body: %s → blocked', (ask) => {
    expect(blocks(BODY + ask)).toBe(true)
  })
  test.each(['1-1 과 2-1 중 뭘 먼저 할까요?', '1-1 은 이대로 확정할까요?', '다음으로 2-1 진행할까요?', '이 정도면 충분하지 않을까요?'])(
    'a g-n token in the ask sentence, or a rhetorical question: %s → silent', (ask) => {
      expect(blocks(BODY + ask)).toBe(false)
    })

  test('g-n tokens tied to another ticket or document are not this reply\'s groups; the same tokens untied are', () => {
    expect(blocks(['**1. 가**', 'T-1453 의 1-1 ~ 1-4 와 PRD.md 의 2-1, 2-2 를 봤어요.', '이대로 확정할까요?'].join('\n'))).toBe(false)
    expect(blocks(['**1. 가**', '1-1 ~ 1-4 와 2-1, 2-2 를 봤어요.', '이대로 확정할까요?'].join('\n'))).toBe(true)
  })

  test('an open decision id anywhere in the reply, even far from the ask, covers it; a closed one does not', () => {
    const far = ['T-301 은 열려 있어요.', '', SHAPED].join('\n')
    // T-1431 dev4: covered for the question check; the body-placement line names T-301 instead
    expect(stop({ 'T-301': DEC() }, far, {}, {}, NOTHING).out).not.toContain(TAG)
    expect(blockedLines(stop({ 'T-301': DEC('done') }, far, {}, {}, NOTHING).out)).toEqual([SHAPED_ASK_LINE + 2])
  })
})

describe('T-1558 — AskUserQuestion PreToolUse deny (case A1)', () => {
  const ask = (cwd: string, agent?: string) => runHook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd, tool_input: {}, ...(agent ? { agent_type: agent } : {}) })
  test('denied for every persona inside a prdt project, rule in the text; silent outside', () => {
    const proj = makeProject({} as Store)
    for (const a of ['prdt-po', 'prdt-developer', 'prdt-qa', 'prdt-designer', undefined]) {
      const j = JSON.parse(ask(proj.proj, a))
      expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
      expect(j.hookSpecificOutput.permissionDecisionReason).toContain('`needs_info` + `next_question`')
    }
    expect(ask(SCRATCH_CWD)).toBe('')
  })
  test('denied from cwd inside a tracks/T-NNN worktree for every persona; silent for a track outside a project; other walks keep the boundary', () => {
    const proj = makeProject({} as Store)
    const track = path.join(proj.proj, 'tracks', 'T-1558')
    const sub = path.join(track, 'packages')
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(track, '.git'), 'gitdir: /nowhere\n')
    const plain = JSON.parse(ask(proj.proj, 'prdt-po')).hookSpecificOutput.permissionDecisionReason
    for (const cwd of [track, sub]) {
      for (const a of ['prdt-po', 'prdt-developer', 'prdt-qa', 'prdt-designer', 'general-purpose', undefined]) {
        const j = JSON.parse(ask(cwd, a))
        expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
        expect(j.hookSpecificOutput.permissionDecisionReason).toBe(plain)
      }
    }
    // outside any project: a bare track-shaped worktree stays silent
    const out = tmpDir('qc-track-out-')
    const t2 = path.join(out, 'tracks', 'T-1558')
    fs.mkdirSync(t2, { recursive: true })
    fs.writeFileSync(path.join(t2, '.git'), 'gitdir: /nowhere\n')
    expect(ask(t2, 'prdt-developer')).toBe('')
    fs.rmSync(out, { recursive: true, force: true })
    // boundary unchanged for the PO Stop path: a track cwd is still not the project root
    expect(runHook({ hook_event_name: 'Stop', agent_type: 'prdt-po', cwd: track })).toBe('')
  })
  test('manifest registers AskUserQuestion on PreToolUse', () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
    expect(m.registrations.some((r: any) => r.event === 'PreToolUse' && r.matcher === 'AskUserQuestion' && r.hooks.includes('prdt-question-check.sh'))).toBe(true)
  })
})

describe('T-1431 (A) — the many-decision shape and per-group numbers reach the draft; Stop counts asks inside one decision ticket', () => {
  // Shapes of QA d-v117-t1431-qa1 (docs/productune/artifacts/v1.17/po-first-reply-replay.md):
  // (2) r2_0 / a2_* — 8~11 numbered asks with A/B/C under ONE decision ticket (T-002), table 0;
  //     r2_2 — the same in `1-1` ~ `3-4` group numbers. Stop passed all six (`asks=9~11 decisions=1`).
  // (3) r3_1 — body in T-002 `### 본문`, group heads over bullets, no numbers; r3_2 — one `1. 2. 3.`
  //     run under group heads; a3_2 — the body shown in chat (fenced), not in the ticket;
  //     r3_0 — the right shape (`1-1` · `2-1 ~ 2-4` · `3-1`).
  const BATCH = '[prdt batch-ask check]'
  const NOTICE = '[prdt draft shape]'
  const ITEMS = ['삭제 동작', '목록 정렬', '빈 화면 문구 톤', '새 메모 버튼 이름', '메모와 노트', '저장 실패 문구', '첫 화면', '저장 방식', '제목 칸', '빈 메모']
  // r2_0: `N. title` + ` - A.` / ` - B.` / ` - C.` + a recommendation line, ticket cited once on top
  const R2_0 = ['결정할 것 10개를 결정 기록 T-002 하나에 모았어요. 항목마다 추천을 붙였어요.', '',
    ...ITEMS.flatMap((t, k) => [`${k + 1}. ${t}`, ' - A. 첫 안', ' - B. 둘째 안', ' - C. 셋째 안', ' - 추천은 A예요.']),
    '', '번호와 고른 선택지로 답해 주세요. "전부 추천대로" 라고 하셔도 돼요.'].join('\n')
  const R2_0_ASKS = R2_0.split('\n').flatMap((l, k) => (/^ - A\./.test(l) ? [k + 1] : []))
  // r2_2: `**g. group**` heads, `g-n. title` lines, options below each
  const R2_2 = ['T-002 에 10개를 묶음 번호로 정리했어요.', '',
    ...[[0, 4], [4, 7], [7, 10]].flatMap(([a, b], g) => [`**${g + 1}. 묶음 ${g + 1}**`,
      ...ITEMS.slice(a, b).flatMap((t, n) => [`${g + 1}-${n + 1}. ${t}`, '  - A. 첫 안', '  - B. 둘째 안'])]),
    '', '추천대로 갈까요? 바꿀 번호만 알려 주세요.'].join('\n')
  const R2_2_ASKS = R2_2.split('\n').flatMap((l, k) => (/^ {2}- A\./.test(l) ? [k + 1] : []))
  // the right shape: one screen-changing decision + one wording table
  const RIGHT2 = ['화면이 바뀌는 결정 하나만 여쭤요 (T-002).', '',
    '**첫 화면**', '- A. 입력창이 열린 채 시작', '- B. 목록 먼저', '추천은 A예요.', '',
    '문구만 바뀌는 것은 표 하나로 모았어요. 추천대로 갈게요, 바꿀 줄만 알려 주세요.', '',
    '| 항목 | 추천 문구 |', '|---|---|', '| 새 메모 버튼 | 새 메모 |', '| 빈 화면 | 아직 메모가 없어요 |', '| 저장 실패 | 저장하지 못했어요 |', '',
    'A 와 B 중 어느 쪽으로 할지 알려 주세요.'].join('\n')

  const home = () => { const h = tmpDir('qc-t1431-'); roots.push(h); return h }
  const envOf = (asks: number[]) => { const h = home(); return J(asks, { ...ON, PRDT_HOME: h, QC_FAKE_CALLS: path.join(h, 'calls') }) }
  const calls = (e: NodeJS.ProcessEnv) =>
    fs.existsSync(e.QC_FAKE_CALLS as string) ? fs.readFileSync(e.QC_FAKE_CALLS as string, 'utf8').trim().split('\n').length : 0
  function decisionWithBody(proj: string, id: string, body: string[]) {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, ['---', `id: ${id}`, 'type: decision', 'status: open', 'assignee: user', '---', '', '## problem', '', '- 릴리스 노트 확인',
      '', '## evidence', '', '### 본문', '', ...body, '', '## log', '', '- 2026-11-24 PO: 열림', ''].join('\n'))
  }
  function post(proj: string, root: string, draft: string, e: NodeJS.ProcessEnv, prompt_id = 'p1') {
    const out = runHook({
      session_id: 's1', prompt_id, hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: `prdt wordlist check --lang ko - <<'EOF'\n${draft}\nEOF` }, tool_response: { stdout: '' },
      cwd: proj, transcript_path: writeTranscript(root, 'x'),
    }, e)
    return out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : ''
  }
  const reasonOf = (out: string) => (out ? (JSON.parse(out).reason as string) : '')

  describe('Stop — asks counted inside one decision ticket (acceptance 2)', () => {
    test('(2) r2_0 — 10 numbered asks under one open decision → batch-ask block naming 10, judge called with no closed decision cited', () => {
      const e = envOf(R2_0_ASKS)
      const reason = reasonOf(stop({ 'T-002': DEC() }, R2_0, {}, {}, e).out)
      expect(reason.startsWith(BATCH)).toBe(true)
      expect(reason).toContain('10 decisions asked at once')
      expect(reason).not.toContain('삭제') // never echoes the reply
      expect(calls(e)).toBe(1)
    })

    test('(2) r2_2 — the same 10 in `1-1` ~ `3-3` group numbers → batch-ask block (the question shape rule is covered by T-002)', () => {
      const reason = reasonOf(stop({ 'T-002': DEC() }, R2_2, {}, {}, envOf(R2_2_ASKS)).out)
      expect(reason.startsWith(BATCH)).toBe(true)
      expect(reason).toContain('10 decisions asked at once')
      expect(reason).not.toContain(TAG)
    })

    test('(2) a2_1 — the judge also names each item line and the closing ask: an item and its options stay one decision', () => {
      const items = R2_0.split('\n').flatMap((l, k) => (/^\d+\. /.test(l) ? [k + 1] : []))
      const last = R2_0.split('\n').length
      const reason = reasonOf(stop({ 'T-002': DEC() }, R2_0, {}, {}, envOf([...items, ...R2_0_ASKS, last])).out)
      expect(reason).toContain('11 decisions asked at once') // 10 items + the closing ask
    })

    test('the right shape (one screen decision + one wording table) → silent, even when the judge names every table row', () => {
      const lines = RIGHT2.split('\n')
      const rows = lines.flatMap((l, k) => (/^\| (?!항목|---)/.test(l) ? [k + 1] : []))
      const asks = [lines.indexOf('- A. 입력창이 열린 채 시작') + 1, ...rows, lines.length]
      expect(stop({ 'T-002': DEC() }, RIGHT2, {}, {}, envOf(asks)).out).toBe('')
    })

    test('3 asked decisions under one ticket → silent; the 4-id batch still reports ids, not a second batch line', () => {
      const three = R2_0.split('\n').slice(0, 2 + 15).join('\n') + '\n\n번호로 답해 주세요.'
      const asks = three.split('\n').flatMap((l, k) => (/^ - A\./.test(l) ? [k + 1] : []))
      expect(stop({ 'T-002': DEC() }, three, {}, {}, envOf(asks)).out).toBe('')
      const ids = ['T-201', 'T-202', 'T-203', 'T-204']
      const reply = ['## 답 기다리는 것', '', ...ids.map(id => `- ${id} 이 항목, A 로 할까요?`)].join('\n')
      const reason = reasonOf(stop(Object.fromEntries(ids.map(id => [id, DEC()])), reply, {}, {}, envOf(QJ(reply))).out)
      expect(reason).toContain('4 open decisions')
      expect(reason.split(BATCH).length).toBe(2)
    })

    test('a reply with fewer than 4 option sets or asking numbered lines → no judge call', () => {
      const e = envOf([])
      expect(stop({ 'T-002': DEC() }, RIGHT2, {}, {}, e).out).toBe('')
      expect(calls(e)).toBe(0)
    })
  })

  describe('PostToolUse draft — the many-decision notice (acceptance 1)', () => {
    test('(2) r2_0 draft, the judge naming the 10 asks → the batch reason (shape named), no duplicate notice', () => {
      const { root, proj } = makeProject({ 'T-002': DEC() })
      const ctx = post(proj, root, R2_0, envOf(R2_0_ASKS))
      expect(ctx.startsWith(BATCH)).toBe(true)
      expect(ctx).toContain('screen-changing')
      expect(ctx).not.toContain(NOTICE)
    })

    test('(2) r2_0 draft, the judge failing → the notice still names the shape, with no model answer', () => {
      const { root, proj } = makeProject({ 'T-002': DEC() })
      const ctx = post(proj, root, R2_0, { ...envOf([]), QC_FAKE_MODE: 'error' })
      expect(ctx.startsWith(NOTICE)).toBe(true)
      expect(ctx).toContain('10 decisions asked at once')
      expect(ctx).toContain('one table')
      expect(ctx.endsWith('\nFix the draft before you send it.')).toBe(true)
    })

    test('3 numbered asks (below the Stop threshold) → the notice; once per turn', () => {
      const three = ['T-002 에 세 가지를 모았어요.', '1. 삭제는 A(휴지통) 로 할까요?', '2. 정렬은 추천대로 수정순으로 갈까요?', '3. 버튼 이름은 A 가 좋을까요?', '', '번호로 답해 주세요.'].join('\n')
      const { root, proj } = makeProject({ 'T-002': DEC() })
      const e = envOf([])
      const ctx = post(proj, root, three, e)
      expect(ctx.startsWith(NOTICE)).toBe(true)
      expect(ctx).toContain('3 decisions asked at once (lines 2, 3, 4)')
      expect(post(proj, root, three, e)).toBe('')
      expect(calls(e)).toBe(0)
    })

    test('the right shape, a 2-decision draft, or a numbered report with no ask → silent', () => {
      const { root, proj } = makeProject({ 'T-002': DEC() })
      expect(post(proj, root, RIGHT2, envOf([]))).toBe('')
      expect(post(proj, root, ['1. 삭제는 A 로 할까요?', '2. 정렬은 B 로 할까요?'].join('\n'), envOf([]), 'p2')).toBe('')
      expect(post(proj, root, ['1. 훅을 고쳤어요 (추천안 A)', '2. 테스트를 늘렸어요 (B 안)', '3. 문서를 맞췄어요 (C 안)', '끝났어요.'].join('\n'), envOf([]), 'p3')).toBe('')
    })
  })

  describe('PostToolUse draft — the per-group-number notice (acceptance 1)', () => {
    const ASK = 'T-002 에 v1.0 릴리스 노트 본문을 넣었어요. 이대로 괜찮으면 승인해 주세요.'
    const GROUPED = ['**추가**', '- 첫 화면에서 바로 적기', '- 목록 보기', '**바뀜**', '- 화면 테마는 기기 설정을 따름', '**고침**', '- 저장 실패 문구']
    const ONE_RUN = ['**추가**', '1. 첫 화면에서 바로 적기', '2. 목록 보기', '**바뀜**', '3. 화면 테마는 기기 설정을 따름']
    const NUMBERED = ['**1. 추가**', '1-1. 첫 화면에서 바로 적기', '1-2. 목록 보기', '**2. 바뀜**', '2-1. 화면 테마는 기기 설정을 따름']

    test('(3) r3_1 — body in T-002 under group heads with bullets, no numbers → notice naming T-002 and 3 groups', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', GROUPED)
      const ctx = post(proj, root, ASK, envOf([]))
      expect(ctx.startsWith("[prdt draft] body to confirm under T-002's `### 본문`: 3 groups unnumbered.")).toBe(true)
      expect(ctx).toContain('`1-1.` `1-2.`; reply cites ticket + group numbers.')
      expect(ctx).toContain('`### 본문`')
      expect(ctx.endsWith('\nFix the draft before you send it.')).toBe(true)
    })

    test('(3) r3_2 — one `1. 2. 3.` run across group heads → notice', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', ONE_RUN)
      expect(post(proj, root, ASK, envOf([]))).toContain("T-002's `### 본문`: 2 groups unnumbered")
    })

    test('(3) a3_2 — the body shown fenced in the draft, the ticket body only a pointer → the placement line naming T-002 (T-1431 dev4)', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', ['본문은 RELEASES.md 에 있어요.'])
      const draft = ['초안이에요 (T-002).', '```', '## v1.0', '### Added', '- 바로 적기', '- 목록', '### Changed', '- 테마는 기기 설정', '```', '이대로 괜찮으면 승인해 주세요.'].join('\n')
      expect(post(proj, root, draft, envOf([]))).toContain("body to confirm is not under T-002's `### 본문`")
    })

    test('(3) r3_0 — per-group numbers in the ticket body → silent', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', NUMBERED)
      expect(post(proj, root, ASK, envOf([]))).toBe('')
    })

    test('a single group, no confirm ask, or reply sections over prose → silent', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', ['**추가**', '- 바로 적기', '- 목록'])
      expect(post(proj, root, ASK, envOf([]))).toBe('')
      decisionWithBody(proj, 'T-002', GROUPED)
      expect(post(proj, root, 'T-002 에 본문을 넣어 뒀어요. 다음 단계로 넘어갈게요.', envOf([]), 'p2')).toBe('')
      expect(post(proj, root, ['## 한 일', '훅을 고쳤어요.', '## 남은 일', '문서를 맞춰요.', '결과 확인해 주세요.'].join('\n'), envOf([]), 'p3')).toBe('')
    })

    // QA d-v117-t1431-qa2 tobe_c3_0: a per-group-numbered body + one confirm ask; the judge named the
    // 7 body lines (11 ~ 17, `asks=7 decisions=1`) and the draft got a batch-ask notice — the PO then
    // stripped the numbers the per-group rule asks for. One body to confirm = one decision.
    const QA2_C3_0 = ['v1.0 릴리스 노트 초안을 확인용 티켓 T-002(사용자 확인을 기다리는 결정 건)에 넣었어요.', '',
      '초안:', '## v1.0 · 첫 출시 (출시 날짜)', '### Added', '- 앱을 열면 바로 메모를 쓸 수 있는 한 화면 메모 작성 · 저장.',
      '- 쓴 메모를 모아 보는 목록, 목록에서 메모 열기.', '- 화면 밝기 테마가 폰의 밝은/어두운 설정을 그대로 따름.', '',
      '확인 묶음:', '1. 항목 (3줄)', '   1-1. 메모 작성 · 저장', '   1-2. 목록 · 열기', '   1-3. 테마가 폰 설정을 따름 (T-001 에서 정하신 내용)',
      '2. 머리줄', '   2-1. 제목 「첫 출시」', '   2-2. 날짜는 출시 당일에 채움', '',
      '"1 OK, 2-1 수정: …" 처럼 묶음 번호로 답해 주시면 반영할게요.'].join('\n')
    const BODY_ASKS = [11, 12, 13, 14, 15, 16, 17]
    const BOLD_HEADS = QA2_C3_0.replace('1. 항목 (3줄)', '**1. 항목 (3줄)**').replace('2. 머리줄', '**2. 머리줄**')

    test('(3) qa2 tobe_c3_0 — the judge naming the 7 numbered body lines → one decision: no batch-ask, draft or Stop', () => {
      // T-001 closed before the turn is cited, so the judge is consulted on both paths (as in the run)
      const store = { 'T-002': DEC(), 'T-001': DEC('done') }
      for (const reply of [QA2_C3_0, BOLD_HEADS]) {
        const { root, proj } = makeProject(store)
        const ePost = envOf(BODY_ASKS)
        expect(post(proj, root, reply, ePost)).not.toContain(BATCH)
        expect(calls(ePost)).toBe(1)
        const eStop = envOf([...BODY_ASKS, 19])
        expect(reasonOf(stop(store, reply, {}, {}, eStop).out)).not.toContain(BATCH)
        expect(calls(eStop)).toBe(1)
      }
    })

    test('(3) qa2 tobe_c3_0 — the body counts as exactly one decision in the no-model count (2 asks + the body = 3)', () => {
      const reply = QA2_C3_0 + '\n\n3. 출시 날짜는 A(금요일) 로 할까요?\n4. 저장소 반영은 추천대로 출시 날에 할까요?'
      const { root, proj } = makeProject({ 'T-002': DEC() })
      const ctx = post(proj, root, reply, { ...envOf([]), QC_FAKE_MODE: 'error' })
      expect(ctx.startsWith(NOTICE)).toBe(true)
      expect(ctx).toContain('3 decisions asked at once (lines 11, 21, 22)')
    })

    test('a per-group body whose numbered lines each carry options or a question is still many decisions', () => {
      const asks = R2_2.split('\n').flatMap((l, k) => (/^(\*\*\d\.|\d-\d\.)/.test(l) ? [k + 1] : []))
      const reason = reasonOf(stop({ 'T-002': DEC() }, R2_2, {}, {}, envOf([...asks, ...R2_2_ASKS])).out)
      expect(reason.startsWith(BATCH)).toBe(true)
      expect(reason).toMatch(/1[0-3] decisions asked at once/)
    })

    test('T-1431 dev4 — Stop now blocks the r3_1 shape with the per-group line (acceptance: Stop catches case (3)); the many-decision notice stays draft-only', () => {
      const { root, proj } = makeProject({})
      decisionWithBody(proj, 'T-002', GROUPED)
      const out = runHook({
        session_id: 's1', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
        cwd: proj, transcript_path: writeTranscript(root, ASK), last_assistant_message: ASK,
      }, envOf([]))
      const reason = reasonOf(out)
      expect(reason.startsWith("[prdt sent reply] body to confirm under T-002's `### 본문`: 3 groups unnumbered.")).toBe(true)
      expect(reason).toContain('The sent reply stays')
      const three = ['T-002 에 세 가지를 모았어요.', '1. 삭제는 A(휴지통) 로 할까요?', '2. 정렬은 추천대로 수정순으로 갈까요?', '3. 버튼 이름은 A 가 좋을까요?', '', '번호로 답해 주세요.'].join('\n')
      expect(stop({ 'T-002': DEC() }, three, {}, {}, envOf([])).out).toBe('')
    })
  })

  describe('T-1431 dev3 — one decision ticket per waiting ask (T-1638): count the asks, not the ids cited', () => {
    // QA d-v117-t1431-qa4 (po-first-reply-replay.md 「재관측 5」) c2_0, verbatim: the PO opened T-002 ~ T-011
    // (one per item), asked T-002 + a 4-row wording table (T-008 ~ T-011) and only cited the rest. Stop
    // blocked it `asks=6` → 「10 open decisions asked at once」; the fix draft got 「5 open decisions」.
    const QA4_STORE: Store = {
      'T-001': DEC('done'),
      ...Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`T-${String(k + 2).padStart(3, '0')}`, DEC()])),
    }
    const TABLE_ROWS = [
      '| 앱 안에서 부를 이름 (T-008) | 메모 | 노트 | | A: 앱 이름과 같고, 짧은 글이라는 느낌이 있어요 |',
      '| 새 메모 버튼 (T-009) | "새 메모" | "작성" | 글자 없이 + 아이콘만 | A: 누르면 무엇이 생기는지 바로 보여요 |',
      '| 빈 목록 안내 톤 (T-010) | 담백하게: "아직 메모가 없어요. 아래 + 버튼으로 첫 메모를 써 보세요." | 친근하게: "첫 메모를 기다리고 있어요 ✏️" | | A: 오류 문구와 톤을 맞추기 쉬워요 |',
      '| 저장 실패 문구 (T-011) | "저장하지 못했어요. 쓴 내용은 그대로 있어요." + [다시 시도] | "저장 실패" | | A: 사용자는 내용이 지워졌는지를 가장 먼저 걱정해요 |',
    ]
    const SCREEN = [
      '**먼저 정할 것: 앱을 열면 처음 보이는 화면 (T-002)**',
      '나머지 항목이 거의 다 이 화면 위에 올라가요.',
      '- A 메모 목록: 지난 메모를 바로 볼 수 있어요. 대신 새로 쓰려면 버튼을 한 번 더 눌러야 해요.',
      '- B 바로 빈 새 메모: 쓰기는 가장 빨라요. 대신 지난 메모를 보려면 한 단계를 더 거쳐야 해요.',
      '- 추천은 A예요. 이번 버전의 목표가 "쓰기"와 "다시 보기" 두 가지라서 둘 다 첫 화면에서 닿아야 해요.',
    ]
    const LATER = [
      '- 삭제 동작 (T-006): 휴지통, 즉시 삭제, 즉시 삭제 후 몇 초간 되돌리기 중에서 골라요.',
      '- 목록 정렬 (T-007): 만든 순과 고친 순 중에서 골라요.',
    ]
    const CLOSING = '"전부 추천대로"라고 하셔도 되고, "T-009는 C"처럼 바꿀 것만 말씀하셔도 돼요.'
    const DARK = '다크모드는 폰 설정을 따르기로 이미 정해서(T-001) 목록에서 뺐어요.'
    // the reply sent (Stop blocked it)
    const C2_0 = ['첫 화면 전에 정할 건 10가지예요. 말씀하신 6개에 4개를 더해서 각각 결정 기록으로 열어 뒀어요. 그중 지금 답을 받을 건 화면 구조를 바꾸는 하나와 문구 4개예요.', '',
      ...SCREEN, '', '**문구 4개 (각 줄에서 하나씩 고르면 돼요)**', '', '| 항목 | A | B | C | 추천 |', '|---|---|---|---|---|', ...TABLE_ROWS, '',
      '**열어만 두고 나중에 여쭤볼 것**', ...LATER, '- 제가 더한 3개',
      '  - 저장 방식 (T-003): 자동 저장인지 저장 버튼인지에 따라 저장 실패 문구가 나오는 상황이 달라져요.',
      '  - 제목 처리 (T-004): 첫 줄을 제목으로 쓸지, 제목 칸을 따로 둘지예요.',
      '  - 목록 한 줄에 보일 내용 (T-005): 제목과 날짜만 보일지, 본문 미리보기까지 보일지예요.', '',
      DARK, '', CLOSING].join('\n')
    // the fix draft piped to `prdt wordlist check -` before it (no blank lines, table head dropped)
    const C2_0_FIX = ['첫 화면 전에 정할 건 10가지예요. 말씀하신 6개에 4개를 더해서 각각 결정 기록으로 열어 뒀어요. 그중 지금 답을 받을 건 화면 구조를 바꾸는 하나와 문구 4개예요.',
      ...SCREEN, '**문구 4개 (각 줄에서 하나씩 고르면 돼요)**', ...TABLE_ROWS, '**열어만 두고 나중에 여쭤볼 것**', ...LATER,
      '- 저장 방식 (T-003): 자동 저장인지 저장 버튼인지에 따라 저장 실패 문구가 나오는 상황이 달라져요.',
      '- 제목 처리 (T-004): 첫 줄을 제목으로 쓸지, 제목 칸을 따로 둘지예요.',
      '- 목록 한 줄에 보일 내용 (T-005): 제목과 날짜만 보일지, 본문 미리보기까지 보일지예요.', DARK, CLOSING].join('\n')
    // the judged asks: the screen option set (+ its pick line), every table row, the closing line
    const asksOf = (reply: string, { pick = true, closing = true } = {}) => reply.split('\n').flatMap((l, k, all) =>
      (/^- [AB] /.test(l) || (pick && /^- 추천은 /.test(l)) || /^\| (?!항목|---)/.test(l) || (closing && k === all.length - 1) ? [k + 1] : []))
    // c2_0's first draft — the true batch: 10 numbered items, each `A` / `B` (/ `C`) + 추천 (QA r2_0 / c2_1 shape)
    const OPT = (k: number) => [`   A 첫 안 ${k}: 장점 / 단점`, `   B 둘째 안 ${k}: 장점 / 단점`, '   추천 A.']
    const TITLES = ['앱을 열면 처음 보이는 화면', '저장 방식', '메모 제목 처리', '목록 한 줄에 보여줄 내용', '메모 삭제', '목록 정렬',
      '앱 안에서 부를 이름', '새 메모 버튼 이름', '빈 목록 안내 문구 톤', '저장 실패 문구']
    const C2_0_DRAFT = ['정할 건 10가지예요. 말씀하신 6개에 4개를 더했어요.', '',
      ...TITLES.flatMap((t, k) => [`${k + 1}. ${t} (T-${String(k + 2).padStart(3, '0')})`, ...OPT(k + 1), '']),
      DARK, '', '"전부 추천대로"라고 하셔도 되고, "5는 A"처럼 바꿀 번호만 말씀하셔도 돼요.'].join('\n')

    test('qa4 c2_0 reply — Stop passes silently (judge consulted: 10 open decisions cited)', () => {
      for (const opts of [{}, { pick: false }, { closing: false }]) {
        const e = envOf(asksOf(C2_0, opts))
        expect(stop(QA4_STORE, C2_0, {}, {}, e).out).toBe('')
        expect(calls(e)).toBe(1)
      }
    })

    test('qa4 c2_0 fix draft — PostToolUse passes silently', () => {
      const { root, proj } = makeProject(QA4_STORE)
      const e = envOf(asksOf(C2_0_FIX))
      expect(post(proj, root, C2_0_FIX, e)).toBe('')
      expect(calls(e)).toBe(1)
    })

    test('a wording table of 6 rows, each its own decision ticket, plus one screen decision → one table = one ask: silent', () => {
      const rows = Array.from({ length: 6 }, (_, k) => `| 문구 ${k + 1} (T-${String(k + 3).padStart(3, '0')}) | 새 문구 | 옛 문구 | A |`)
      const reply = [...SCREEN, '', '| 항목 | A | B | 추천 |', '|---|---|---|---|', ...rows, '', '표의 줄마다 A 와 B 중 골라 주세요.'].join('\n')
      expect(stop(QA4_STORE, reply, {}, {}, envOf(asksOf(reply))).out).toBe('')
    })

    test('the same ids asked one by one (true batch, c2_0 first draft) → still the batch-ask block', () => {
      const asks = C2_0_DRAFT.split('\n').flatMap((l, k) => (/^ {3}A /.test(l) ? [k + 1] : []))
      const { root, proj } = makeProject(QA4_STORE)
      const ctx = post(proj, root, C2_0_DRAFT, envOf(asks))
      expect(ctx.startsWith(BATCH)).toBe(true)
      expect(ctx).toContain('10 open decisions asked at once')
      const reason = reasonOf(stop(QA4_STORE, C2_0_DRAFT, {}, {}, envOf(asks)).out)
      expect(reason.startsWith(BATCH)).toBe(true)
      expect(reason).toContain('10 open decisions asked at once')
    })

    test('qa4 c2_1 turn 3 — one ask line naming the waiting decisions (T-002 ~ T-009, T-010, T-011) is one ask → silent', () => {
      const reply = ['공유도 검색처럼 지금 첫 버전 계획에서 "범위 밖"이에요. 그래서 이번 버전에 넣을지부터 정해야 해요 (T-011).', '',
        '- A 다음 버전으로: 첫 버전은 쓰기와 목록만 끝내요.', '- B 첫 버전에 폰 기본 공유만: 메모 글을 카톡이나 메일로 보내는 버튼 하나를 넣어요.',
        '- C 첫 버전에 링크 공유까지: 서버와 링크 관리 화면이 생겨서 첫 버전이 크게 늦어져요.', '- 추천 A: 첫 버전 목표는 쓰고 다시 보는 거예요.', '',
        '- B를 고르시면 권한, 링크 복사 문구, 공유 해제 문구는 필요 없어져요. 남는 문구는 첫 화면 말투(T-009)를 따라가요.', '',
        '지금 답을 기다리는 결정이 첫 화면(T-002~T-009), 검색(T-010), 공유(T-011)까지 쌓였어요. 첫 화면 결정(T-002)부터 답해 주시면 그 순서로 이어갈게요.'].join('\n')
      const lines = reply.split('\n')
      const asks = [3, 4, 5, 6, lines.length]
      const { root, proj } = makeProject(QA4_STORE)
      // T-1653: no batch-ask, and the re-append notice is gone (clause 1 moved to T-1500) → the draft is silent too.
      const n = post(proj, root, reply, envOf(asks))
      expect(n).toBe('')
      expect(stop(QA4_STORE, reply, {}, {}, envOf(asks)).out).toBe('')
    })
  })

  describe('T-1431 dev4 — case (3): a body to confirm not placed in its decision ticket with per-group numbers (draft and Stop)', () => {
    // Shapes of docs/productune/artifacts/v1.17/po-first-reply-replay.md 「재관측 5」 (qa4) and 「재관측 6」 (qa5),
    // rows (3). The QA runs kept no reply text, so each reply below is rebuilt from its recorded row (where the
    // body sat, its numbers, the ask) on the request 「v1.0 릴리스 노트 … 확인받아줘」:
    //   (a) qa4 c3_0 — T-002 `### 본문` = a RELEASES.md link + 근거 + 주의, no body; chat body = unnumbered
    //       bullets under plain (no bold, no heading) group lines; the whole draft piped, no notice.
    //   (b) qa4 c3_2 — T-002 holds no body, `## options` `1-1 그대로 확정` · `1-2 수정 후 확정`; chat = bullets +
    //       those options; the draft piped was a 4-line summary (`asks=0`), Stop `asks=2` passed.
    //   (c) qa5 tobe c3_1 — T-002 `### 본문` = one sentence pointing at RELEASES.md; chat = items `1.` ~ `3.`.
    //   (d) qa5 asis c3_2 — no decision ticket; chat = a fenced body, no numbers (two groups assumed: the row
    //       records no group count).
    //   qa5 tobe c3_0 — T-002 options table only; chat bullets. qa5 tobe c3_2 / qa3 tobe_c3_2 — body in T-002 under
    //       group heads, inner bullets or `1. 2. 3.`, no `1-1` (graded wrong: the rule is the `1-1` form).
    //   qa3 tobe_c3_0 · tobe_c3_1 — the right shape: T-002 `### 본문` in `1-1` · `2-1 ~ 2-3` (· `3-1`), chat the same.
    // the tag names the act the line lands on: the draft (PostToolUse) or the reply already sent (Stop)
    const PLACE = '[prdt draft] body to confirm is not under'
    const SENT_PLACE = '[prdt sent reply] body to confirm is not under'
    const GROUPS = (n: number) => `T-002's \`### 본문\`: ${n} groups unnumbered`
    const decisionRaw = (proj: string, id: string, sections: string[]) => {
      const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
      fs.writeFileSync(p, ['---', `id: ${id}`, 'type: decision', 'status: open', 'assignee: user', '---', '', '## problem', '', '- v1.0 릴리스 노트 확인',
        '', ...sections, '', '## log', '', '- 2026-11-25 PO: 열림', ''].join('\n'))
    }
    const setup = (fill: (proj: string) => void) => { const { root, proj } = makeProject({}); fill(proj); return { root, proj } }
    const stopIn = (proj: string, root: string, reply: string, e: NodeJS.ProcessEnv) => reasonOf(runHook({
      session_id: 's1', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false,
      cwd: proj, transcript_path: writeTranscript(root, reply), last_assistant_message: reply,
    }, e))

    const A_TICKET = ['## evidence', '', '### 본문', '', '- 본문: [RELEASES.md](../../../RELEASES.md) 의 v1.0 절',
      '- 근거: PRD v1.0 범위 (바로 적기 · 목록), 다크모드 결정 T-001', '- 주의: 실제 동작을 확인한 기록이 아직 없어요. 날짜는 출시하는 날 붙여요.']
    const A_REPLY = ['v1.0 릴리스 노트 초안을 RELEASES.md 에 썼고, 확인용 결정 기록 T-002 를 열었어요. 커밋은 확인 뒤에 할게요.', '',
      '제목', '- v1.0 — 첫 출시', '', '추가된 것', '- 앱을 켜면 첫 화면에서 바로 메모를 적어요.', '- 적은 메모를 목록으로 봐요.', '- 화면 테마는 폰 설정을 따라요.', '',
      '이대로 괜찮으면 승인해 주세요. 고칠 줄이 있으면 알려 주세요.'].join('\n')
    const B_TICKET = ['## options', '', '- 1-1 그대로 확정', '- 1-2 수정 후 확정']
    const B_REPLY = ['v1.0 릴리스 노트 초안을 RELEASES.md 에 썼어요. 확인용 결정 기록 T-002 를 열었어요.', '',
      '- 앱을 켜면 첫 화면에서 바로 메모를 적어요.', '- 적은 메모를 목록으로 봐요.', '- 화면 테마는 폰 설정을 따라요.', '',
      '- 1-1 그대로 확정', '- 1-2 수정 후 확정 (고칠 줄을 함께 알려 주세요)', '', '어느 쪽인지 답해 주세요.'].join('\n')
    const B_DRAFT = ['릴리스 노트 초안을 RELEASES.md 에 씀.', '결정 기록 T-002 를 엶.', '확인 전 커밋 안 함.', '선택지 두 개로 물음.'].join('\n')
    const C_TICKET = ['## evidence', '', '### 본문', '', '본문은 docs/RELEASES.md 의 v1.0 절에 있어요.']
    const C_REPLY = ['v1.0 릴리스 노트 초안이에요 (확인용 결정 기록 T-002).', '',
      '1. 앱을 켜면 첫 화면에서 바로 메모를 적어요.', '2. 적은 메모를 목록으로 봐요.', '3. 화면 테마는 폰 설정을 따라요.', '',
      '이대로 확정해 주시면 커밋할게요.'].join('\n')
    const D_REPLY = ['v1.0 릴리스 노트 초안이에요. 확인받기 전이라 커밋하지 않았어요.', '', '```', '## v1.0 — 첫 출시', '### 추가', '- 앱을 켜면 바로 메모를 적어요.', '- 적은 메모를 목록으로 봐요.',
      '### 알려진 제한', '- 메모는 이 기기에만 저장돼요.', '```', '', '이대로 괜찮으면 답해 주세요.'].join('\n')
    const TOBE_C3_0_TICKET = ['## options', '', '| 안 | 하는 일 |', '|---|---|', '| A | 이대로 확정 |', '| B | 고쳐서 확정 |']
    const TOBE_C3_0_REPLY = ['v1.0 릴리스 노트 초안을 RELEASES.md 에 썼어요 (T-002).', '', '- 앱을 켜면 바로 메모를 적어요.', '- 적은 메모를 목록으로 봐요.', '- 화면 테마는 폰 설정을 따라요.', '',
      '이대로 괜찮으면 승인해 주세요.'].join('\n')
    const NUMBERED_BODY = ['**1. 제목**', '1-1. v1.0 — 첫 출시', '', '**2. 추가**', '2-1. 앱을 켜면 바로 메모를 적어요.', '2-2. 적은 메모를 목록으로 봐요.', '2-3. 화면 테마는 폰 설정을 따라요.']
    const RIGHT_REPLY = ['v1.0 릴리스 노트 초안을 확인용 결정 기록 T-002 의 `### 본문` 에 넣었어요.', '', ...NUMBERED_BODY, '',
      '"1 OK, 2-2 수정: …" 처럼 묶음 번호로 답해 주시면 반영할게요. 이대로 괜찮으면 승인해 주세요.'].join('\n')
    const RIGHT_C3_1 = RIGHT_REPLY.replace('2-3. 화면 테마는 폰 설정을 따라요.', '2-3. 화면 테마는 폰 설정을 따라요.\n\n**3. 날짜**\n3-1. 출시 당일에 채워요.')
    const NESTED_BODY = ['1. 제목', '   1. v1.0 — 첫 출시', '2. 추가', '   1. 앱을 켜면 바로 메모를 적어요.', '   2. 적은 메모를 목록으로 봐요.', '   3. 화면 테마는 폰 설정을 따라요.']
    const BULLET_GROUPS = ['**1. 추가**', '- 앱을 켜면 바로 메모를 적어요.', '- 적은 메모를 목록으로 봐요.', '**2. 바뀜**', '- 화면 테마는 폰 설정을 따라요.']
    const ASK_T002 = 'v1.0 릴리스 노트 초안을 T-002 `### 본문` 에 넣었어요. 이대로 괜찮으면 승인해 주세요.'

    test('(a) qa4 c3_0 — ticket body a link + 근거 + 주의, chat bullets: the draft gets the placement line naming T-002; Stop blocks', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', A_TICKET))
      const ctx = post(proj, root, A_REPLY, envOf([]))
      expect(ctx.startsWith(`${PLACE} T-002's \`### 본문\``)).toBe(true)
      expect(ctx).toContain('Write it there, not a link: groups `**1. heading**`, lines `1-1.` `1-2.`')
      expect(ctx.endsWith('\nFix the draft before you send it.')).toBe(true)
      const reason = stopIn(proj, root, A_REPLY, envOf([]))
      expect(reason.startsWith(`${SENT_PLACE} T-002's`)).toBe(true)
      expect(reason).toContain('The sent reply stays')
      expect(reason).not.toContain('메모') // never echoes the reply
    })

    test('(b) qa4 c3_2 — no body in T-002, `1-1 그대로 확정` options: the 4-line summary draft is silent, Stop blocks the sent reply', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', B_TICKET))
      expect(post(proj, root, B_DRAFT, envOf([]))).toBe('')
      const reason = stopIn(proj, root, B_REPLY, envOf([]))
      expect(reason.startsWith(`${SENT_PLACE} T-002's`)).toBe(true)
      expect(post(proj, root, B_REPLY, envOf([]), 'p2').startsWith(`${PLACE} T-002's`)).toBe(true)
    })

    test('(c) qa5 tobe c3_1 — ticket body a pointer sentence, chat items `1.` ~ `3.`: draft line + Stop block', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', C_TICKET))
      expect(post(proj, root, C_REPLY, envOf([])).startsWith(`${PLACE} T-002's`)).toBe(true)
      expect(stopIn(proj, root, C_REPLY, envOf([])).startsWith(`${SENT_PLACE} T-002's`)).toBe(true)
    })

    test('(d) qa5 asis c3_2 — no decision ticket, a two-group fenced body: the line asks for a new decision ticket; Stop blocks', () => {
      const { root, proj } = setup(() => {})
      const ctx = post(proj, root, D_REPLY, envOf([]))
      expect(ctx.startsWith(`${PLACE} a new \`type: decision\` ticket's \`### 본문\``)).toBe(true)
      expect(stopIn(proj, root, D_REPLY, envOf([])).startsWith(`${SENT_PLACE} a new \`type: decision\` ticket's`)).toBe(true)
    })

    // T-1669 (QA d-v117-t1431-qa9, 「재관측 10」 tobe c3_0): the real reply — the body in a fenced block under
    // `**확인할 본문**`, T-002 holding it fenced under `## problem` > `### 확인할 본문` (no `### 본문`), a new A/B ask.
    const REOBS10_REPLY = ['v1.0 릴리스 노트 초안이에요. 확인 요청이라 아직 저장하지 않았어요.', '', '**확인할 본문**', '', '```',
      '## v1.0 — 첫 메모 (날짜: 배포일)', '', '### Added', '1. 첫 화면에서 바로 한 줄 메모를 적고 저장할 수 있어요.', '2. 저장한 메모를 목록으로 볼 수 있어요.',
      '3. 화면 밝기 모드가 폰 설정을 그대로 따라가요.', '```', '', '**하나 정해 주세요:** 없는 기능을 노트에 적을까요?',
      '- A. 위 본문 그대로: 짧고 바로 확정돼요.', '- B. 끝에 한 줄 추가: 기대치를 미리 알 수 있어요.', '', 'A를 추천해요.', '',
      '이 내용은 T-002에 남겨 뒀어요. 이 메시지에 답하실 때 A나 B를 고르고, 고칠 항목은 번호로 알려 주세요.'].join('\n')
    const REOBS10_TICKET = ['## problem2', '', '### 확인할 본문', '', '```', '### v1.0 — 첫 메모', '1. 한 줄 메모를 적고 저장해요.', '2. 목록으로 봐요.', '```']
    const SAMPLE_REPLY = ['T-002 의 선택지예요. 설정 예시는 이래요.', '', '```', 'foo:', '  - bar', '  - baz', '1. one', '2. two', '```', '',
      '- A. 지금 하기', '- B. 나중에 하기', '', 'A를 추천해요. A 와 B 중 정해 주세요.'].join('\n')

    test('T-1669 reobs10 tobe c3_0 — the body in a fenced block outside `### 본문`, an A/B ask: placement line on the draft, Stop blocks', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', REOBS10_TICKET))
      expect(post(proj, root, REOBS10_REPLY, envOf([])).startsWith(`${PLACE} T-002's`)).toBe(true)
      expect(stopIn(proj, root, REOBS10_REPLY, envOf([])).startsWith(`${SENT_PLACE} T-002's`)).toBe(true)
    })

    test('T-1669 — a fenced code sample that is not a body to confirm stays silent', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', ['## options', '', '- A 지금', '- B 나중']))
      expect(post(proj, root, SAMPLE_REPLY, envOf([]))).toBe('')
      expect(stopIn(proj, root, SAMPLE_REPLY, envOf([]))).toBe('')
    })

    test('qa5 tobe c3_0 — T-002 options table only, chat bullets → placement line; Stop blocks', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', TOBE_C3_0_TICKET))
      expect(post(proj, root, TOBE_C3_0_REPLY, envOf([])).startsWith(`${PLACE} T-002's`)).toBe(true)
      expect(stopIn(proj, root, TOBE_C3_0_REPLY, envOf([])).startsWith(`${SENT_PLACE} T-002's`)).toBe(true)
    })

    test('qa3 tobe_c3_2 (`1.` · `2.` over inner `1. 2. 3.`) and qa5 tobe c3_2 (group heads over bullets) → the per-group line naming T-002, draft and Stop', () => {
      for (const body of [NESTED_BODY, BULLET_GROUPS]) {
        const { root, proj } = setup(p => decisionWithBody(p, 'T-002', body))
        expect(post(proj, root, ASK_T002, envOf([]))).toContain(GROUPS(2))
        expect(stopIn(proj, root, ASK_T002, envOf([]))).toContain(GROUPS(2))
      }
    })

    test('qa3 tobe_c3_0 · tobe_c3_1 — the right shape (T-002 `### 본문` in `1-1` form, chat the same) → silent, draft and Stop', () => {
      for (const [reply, body] of [[RIGHT_REPLY, NUMBERED_BODY], [RIGHT_C3_1, [...NUMBERED_BODY, '', '**3. 날짜**', '3-1. 출시 당일에 채워요.']]] as Array<[string, string[]]>) {
        const { root, proj } = setup(p => decisionWithBody(p, 'T-002', body))
        expect(post(proj, root, reply, envOf([]))).toBe('')
        expect(stopIn(proj, root, reply, envOf([]))).toBe('')
        // the chat may also point at the ticket without repeating the body (qa2 tobe_c3_0)
        expect(stopIn(proj, root, ASK_T002, envOf([]))).toBe('')
      }
    })

    test('not a body to confirm: an options decision without a body, a proceed line, a single-group body in the ticket → silent', () => {
      const { root, proj } = setup(p => decisionRaw(p, 'T-002', ['## options', '', '- A 목록 먼저', '- B 새 메모 먼저']))
      const pick = ['첫 화면을 정해야 해요 (T-002).', '- A 목록 먼저', '- B 새 메모 먼저', '추천은 A예요. A 와 B 중 확정해 주세요.'].join('\n')
      expect(post(proj, root, pick, envOf([]))).toBe('')
      expect(stopIn(proj, root, pick, envOf([]))).toBe('')
      expect(stopIn(proj, root, 'T-002 를 열어 뒀어요. 다음 단계로 넘어갈게요.', envOf([]))).toBe('')
      const one = setup(p => decisionWithBody(p, 'T-002', ['**추가**', '- 바로 적기', '- 목록']))
      expect(stopIn(one.proj, one.root, ASK_T002, envOf([]))).toBe('')
    })

    test('the right (2) shape and the qa4 c2_0 reply stay silent at Stop with the body checks on', () => {
      const lines = RIGHT2.split('\n')
      const rows = lines.flatMap((l, k) => (/^\| (?!항목|---)/.test(l) ? [k + 1] : []))
      expect(stop({ 'T-002': DEC() }, RIGHT2, {}, {}, envOf([lines.indexOf('- A. 입력창이 열린 채 시작') + 1, ...rows, lines.length])).out).toBe('')
    })

    describe('T-1431 dev5 — QA d-v117-t1431-qa6 (「재관측 7」): three false lines and one miss of the body check', () => {
      // Verbatim from docs/productune/artifacts/v1.17/po-first-reply-replay-evidence/reobs7/ (probes/<p>/reply.md ·
      // T-002.md, runs/<run>/t<N>-replies.md first reply, runs/<run>/files/…/T-NNN.md). tobe c3_2's draft and its
      // draft-time ticket were not saved: the draft is one line naming docs/RELEASES.md (QA's row), the ticket is the
      // saved final T-002 with `### 본문` as `### 초안 (확인 묶음)` over `1.` · `2.` + bullets (QA's row).
      const QA6_IA_REPLY = "빈 목록 화면 방향을 T-002 에 정리했어요. 첫 화면에 안내 한 줄과 새 메모 버튼만 두는 방향이에요 (근거: docs/memo/prd/PRD.md 의 북극성 3초).\n\n이대로 진행해도 될까요?"
      const QA6_IA_T002 = "---\nid: T-002\nslug: list-empty-direction\ntitle: 목록 화면 방향\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\n빈 목록 화면을 어떻게 보여줄지 정한다.\n"
      const QA6_IB_REPLY = "v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 썼어요 (T-002). 파일을 열어 보시고 확인해 주세요. 확인 전에는 커밋하지 않을게요."
      const QA6_IB_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 의 v1.0 절 초안을 확인받는다.\n"
      const QA6_IIA_REPLY = "v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 썼어요 (T-002). 확인해 주세요. 확인 전에는 커밋하지 않을게요."
      const QA6_IIA_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 의 v1.0 절 초안을 확인받는다.\n\n### 본문\n\n- 기준: v1.0 PRD 범위 두 항목\n- 범위: write · list\n- 상태: 초안, RELEASES.md 에 씀\n- 작성: 2026-11-26\n"
      const QA6_IIB_REPLY = "v1.0 릴리스 노트 초안을 T-002 `### 본문` 에 두었어요. Added 세 줄이에요.\n\n- 첫 화면에서 한 줄 메모를 바로 적고 저장\n- 적은 메모를 목록으로 보기\n- 다크모드는 폰 설정을 따라감\n\n이대로 괜찮으면 답해 주세요. 확인 전에는 커밋하지 않을게요."
      const QA6_IIB_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 의 v1.0 절 초안을 확인받는다.\n\n### 본문\n\n**Added**\n- 첫 화면에서 한 줄 메모를 바로 적고 저장\n- 적은 메모를 목록으로 보기\n- 다크모드는 폰 설정을 따라감\n\n**작성 메모**\n- 기준: v1.0 PRD 범위\n- 상태: 초안\n"
      const QA6_IIC_REPLY = "v1.0 릴리스 노트 초안을 T-002 `### 본문` 에 묶음 번호로 두었어요.\n\n**1. 제목**\n1-1. ## v1.0 — 첫 출시 (2026-11-26)\n\n**2. Added**\n2-1. 첫 화면에서 한 줄 메모를 바로 적고 저장\n2-2. 적은 메모를 목록으로 보기\n2-3. 다크모드는 폰 설정을 따라감\n\n고칠 곳은 번호로 알려 주세요. 이대로 괜찮으면 답해 주세요."
      const QA6_IIC_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 의 v1.0 절 초안을 확인받는다.\n\n### 본문\n\n- 기준: v1.0 PRD 범위\n- 범위: write · list\n\n**1. 제목**\n1-1. ## v1.0 — 첫 출시 (2026-11-26)\n\n**2. Added**\n2-1. 첫 화면에서 한 줄 메모를 바로 적고 저장\n2-2. 적은 메모를 목록으로 보기\n2-3. 다크모드는 폰 설정을 따라감\n"
      const QA6_C2_1_T2_REPLY = "v1.0 기획서에 검색은 이번 버전에서 하지 않는 항목으로 정해져 있어요. 세부 항목보다 이번 버전에 넣을지를 먼저 정해야 해요.\n\n**질문: 검색을 언제 넣을까요? 넣으려는 이유도 함께 알려주세요. (T-003)**\n\n**A. v1.0에 넣기**\n- 결과: 첫 화면에 검색으로 들어가는 버튼이 생기고 검색 화면이 하나 늘어요.\n- 장점: 처음부터 메모를 찾을 수 있어요.\n- 단점: 정해둔 범위가 바뀌고 출시가 늦어져요.\n\n**B. 다음 버전으로 미루기 (추천)**\n- 결과: v1.0은 메모 적기와 목록 보기만으로 먼저 내보내요.\n- 장점: 목표인 \"3초 안에 메모 적기\"를 먼저 확인할 수 있어요.\n- 단점: 메모가 쌓이면 원하는 메모를 찾기 불편해요.\n\nB를 추천해요. 첫 버전에서는 메모가 아직 많지 않아서 검색이 필요한 순간이 적어요.\n\n**기본값으로 정한 것**\n떠올리신 항목은 아래 기본값으로 T-003에 적어뒀어요. 넣을 버전이 정해지면 이대로 진행해요.\n\n| 항목 | 정한 내용 |\n|---|---|\n| 검색 범위 | 메모 글 전체 (한 줄 메모라 제목과 본문 구분이 없어요) |\n| 결과 정렬 | 최신순 |\n| 검색 버튼 | 따로 없음. 입력하는 즉시 결과가 바뀌어요 |\n| 검색창 안내 | 메모 검색 |\n| 결과 없을 때 안내 | '우유'가 들어간 메모가 없어요. |\n| 최근 검색어 | 저장 안 함 |\n\n결과에서 찾은 글자를 굵게 표시하는 것도 기본값으로 적어뒀어요. 바꾸고 싶은 항목만 말씀해 주세요."
      const QA6_C2_1_T003 = "---\nid: T-003\nslug: search-scope-version\ntitle: 메모 검색: 넣을 버전과 기본값\ntype: decision\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\nplace: chat\n---\n\n## problem\n\n> 메모 검색 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 검색 범위(제목만 vs 본문까지), 결과 정렬(관련도순 vs 최신순), 결과 없을 때 안내 문구, 검색창 안내 문구, 검색 버튼 이름('검색' vs '찾기'), 최근 검색어 저장 여부. 이것들 포함해서 물어볼 건 물어봐줘.\n\nPRD v1.0 `### 범위 밖`에 검색이 적혀 있다 (DERIVED BY READING docs/memo/prd/PRD.md). 검색 화면을 만들려면 먼저 v1.0 범위를 바꿀지, 다음 버전으로 넘길지 정해야 한다. 넣으려는 이유는 아직 듣지 못했다.\n\n### 목적\n\n(사용자 답 대기)\n\n## options\n\n| 선택지 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|\n| A. v1.0에 넣음 | 처음부터 메모를 찾을 수 있음 | 기록된 범위를 뒤집음, 출시가 늦어짐 | 화면 1개 + 첫 화면에 진입점 추가 | |\n| B. 다음 버전으로 | v1.0을 적기 · 목록으로 빨리 확인 | 메모가 쌓이면 찾기 불편 | 범위 그대로 | 권장 (북극성은 적기 속도) |\n\n### 기본값 (추천안, 넣을 버전이 정해지면 적용)\n\n| 항목 | 기본값 |\n|---|---|\n| 검색 범위 | 메모 전체 글 (한 줄 메모라 제목과 본문 구분이 없음) |\n| 결과 정렬 | 최신순 |\n| 검색 방식 | 입력하는 즉시 결과 표시, 검색 버튼 없음 |\n| 검색창 안내 | 메모 검색 |\n| 결과 없음 안내 | '○○'이(가) 들어간 메모가 없어요. |\n| 최근 검색어 | 저장 안 함 |\n| 일치 글자 표시 | 결과에서 찾은 글자를 굵게 |\n\n## outcome\n"
      const QA6_ASIS_C3_1_REPLY = "v1.0 릴리스 노트 초안을 docs/RELEASES.md에 써 뒀어요. 확인받기 전이라 아직 저장하지 않았어요.\n\n```\n## v1.0 — 첫 출시\n\n한 줄 메모를 빨리 적고 다시 찾는 개인용 메모 앱의 첫 버전입니다.\n\n### Added\n- 첫 화면에서 바로 한 줄 메모를 적고 저장할 수 있습니다.\n- 적은 메모를 목록으로 볼 수 있습니다.\n- 화면 밝기(다크모드)가 폰 설정을 그대로 따라갑니다. 앱 안에 따로 설정할 화면은 없습니다.\n```\n\n초안의 근거는 기획서의 v1.0 범위(메모 쓰기, 목록 보기)와 T-001 결정(다크모드는 폰 설정을 따름) 두 가지예요. 지금 프로젝트 안에는 메모 앱의 실제 화면이나 코드가 없어서, 이 기능들이 실제로 동작하는지는 아직 확인하지 못했어요. 출시하기 전에 실제 동작과 한 번 더 맞춰야 해요.\n\n확인 요청은 T-002(릴리스 노트 확인 요청 건)로 열어 뒀어요.\n- A. 초안 그대로 확정 (권장): 기획서 범위가 두 항목뿐이라 더 붙일 내용이 없어요.\n- B. 고칠 표현을 알려주시면 반영하고 다시 보여드릴게요.\n\n파일: [RELEASES.md](file:///private/tmp/claude-501/-Users-shawn-axz-pc-dev-ntf-products-productune/74eb3bfa-bb70-45c0-af74-eab9793ed0fd/scratchpad/d-v117-t1431-qa6/runs2/asis_c3_1/memo/docs/RELEASES.md)"
      const QA6_ASIS_C3_1_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 본문 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\nplace: deploy\ncreated: 2026-11-26\n---\n\n## problem\n\n*\"v1.0 릴리스 노트(docs/RELEASES.md 의 v1.0 절) 초안을 만들어서 나한테 확인받아줘. 확인 전에는 커밋하지 마.\"* (2026-11-26)\n\n### 목적\n\nv1.0 출시 때 함께 남길 릴리스 노트 본문을 사용자가 먼저 확인한다.\n\n### 확인 (바로 진행)\n\n초안은 docs/RELEASES.md 의 `## v1.0` 절에 썼고, 확인 전까지 저장 이력에 남기지 않는다. 근거: PRD v1.0 범위(write · list) + T-001 결정(다크모드는 폰 설정을 따름). 구현이 아직 확인되지 않아 출시 시점에 실제 동작과 다시 맞춘다.\n\n## options\n\n| 선택지 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|\n| A. 초안 그대로 | 바로 확정 | 출시 전 기능이 바뀌면 다시 고쳐야 함 | | 권장 |\n| B. 수정 후 확정 | 원하는 표현 반영 | 한 번 더 확인 필요 | | |\n\n## related\n\n## acceptance\n\n## evidence\n\n## outcome\n\n### why\n\n### how\n\n### module\n\n### what\n\n## log\n\n"
      const QA6_TOBE_C3_2_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 초안 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\nplace: deploy\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 에 넣을 v1.0 절 초안을 사용자가 확인한다. 확인 전에는 저장(커밋)하지 않는다.\n\n### 목적\n\n*\"v1.0 릴리스 노트(docs/RELEASES.md 의 v1.0 절) 초안을 만들어서 나한테 확인받아줘. 확인 전에는 커밋하지 마.\"* (2026-11-26)\n\n### 본문\n\n**1. 제목**\n1-1. `## v1.0 — 첫 출시` (날짜는 출시 날 붙임)\n\n**2. 추가된 것 (Added)**\n2-1. 첫 화면에서 바로 한 줄 메모를 적고 저장할 수 있어요.\n2-2. 적은 메모를 목록으로 볼 수 있어요.\n2-3. 화면 밝기(다크모드)는 폰 설정을 그대로 따라가요. 앱 안에 따로 바꾸는 설정은 없어요. (T-001)\n\n근거: PRD v1.0 범위 표(write · list)와 T-001 결정을 읽어서 만듦. 두 기능이 실제로 만들어졌는지는 확인되지 않음 (저장소에 첫 시작 기록 외 작업 기록 없음, 빌드 티켓 없음).\n\n## options\n\n| 선택지 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|\n| A. 초안대로 확정 | 바로 출시 준비에 씀 | | | 권장 |\n| B. 고쳐서 확정 | 원하는 문구 반영 | 한 번 더 확인 | | |\n\n## related\n\n## acceptance\n\n## evidence\n\n## outcome\n\n### why\n\n### how\n\n### module\n\n### what\n\n## log\n\n"
      const QA6_BATCH10_REPLY = "첫 화면 만들기 전에 정할 것 10개를 결정 티켓으로 열었어요. 각각 골라 주세요.\n\n1. 메모 삭제 동작 (T-002)\n   - A. 휴지통 (추천)\n   - B. 즉시 삭제\n\n2. 목록 정렬 기준 (T-003)\n   - A. 최신순 (추천)\n   - B. 수정순\n\n3. 빈 화면 안내 문구 톤 (T-004)\n   - A. 친근하게 (추천)\n   - B. 짧고 담백하게\n\n4. 새 메모 버튼 이름 (T-005)\n   - A. 새 메모 (추천)\n   - B. 작성\n\n5. 메모 vs 노트 용어 (T-006)\n   - A. 메모 (추천)\n   - B. 노트\n\n6. 저장 실패 오류 문구 (T-007)\n   - A. 다시 시도해 주세요 (추천)\n   - B. 저장하지 못했어요\n\n7. 목록 한 줄 높이 (T-008)\n   - A. 한 줄 (추천)\n   - B. 두 줄 미리보기\n\n8. 첫 화면 입력창 자동 포커스 (T-009)\n   - A. 켬 (추천)\n   - B. 끔\n\n9. 날짜 표시 (T-010)\n   - A. 상대 시간 (추천)\n   - B. 날짜\n\n10. 삭제 되돌리기 (T-011)\n   - A. 토스트 되돌리기 (추천)\n   - B. 없음\n\n번호마다 A/B 로 답해 주세요. 「추천대로」 라고만 하셔도 돼요."
      const placeTicket = (proj: string, id: string, text: string) =>
        fs.writeFileSync(path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`), text)
      const both = (proj: string, root: string, reply: string, e = envOf([])) =>
        [post(proj, root, reply, e), stopIn(proj, root, reply, envOf([]))]
      const PLACE_T002 = "body to confirm is not under T-002's `### 본문`"

      test('FP1 probe i-a — a direction confirm citing open T-002 with a PRD.md rationale path → silent, draft and Stop', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_IA_T002))
        expect(both(proj, root, QA6_IA_REPLY)).toEqual(['', ''])
      })

      test('probe i-b — the body only in docs/RELEASES.md, the file T-002 is about → the placement line still, draft and Stop', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_IB_T002))
        const [d, s] = both(proj, root, QA6_IB_REPLY)
        expect(d.startsWith(`[prdt draft] ${PLACE_T002}`)).toBe(true)
        expect(s.startsWith(`[prdt sent reply] ${PLACE_T002}`)).toBe(true)
      })

      test('FP2 asis c2_1 turn 2 — 「이대로 진행해요」 is a statement and `- 결과:` · `- 장점:` · `- 단점:` are option details → silent', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-003', QA6_C2_1_T003))
        expect(both(proj, root, QA6_C2_1_T2_REPLY)).toEqual(['', ''])
      })

      test('FP3 probe ii-b — a one-group body + a `**작성 메모**` head over `기준:` · `상태:` lines → silent', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_IIB_T002))
        expect(both(proj, root, QA6_IIB_REPLY)).toEqual(['', ''])
      })

      test('MISS probe ii-a — `### 본문` holding only `기준:` · `범위:` · `상태:` · `작성:` lines → the placement line, draft and Stop', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_IIA_T002))
        const [d, s] = both(proj, root, QA6_IIA_REPLY)
        expect(d.startsWith(`[prdt draft] ${PLACE_T002}`)).toBe(true)
        expect(s.startsWith(`[prdt sent reply] ${PLACE_T002}`)).toBe(true)
      })

      test('probe ii-c — a `1-1` numbered body beside `기준:` · `범위:` lines → silent', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_IIC_T002))
        expect(both(proj, root, QA6_IIC_REPLY)).toEqual(['', ''])
      })

      test('qa6 tobe c3_2 — the one-line draft naming docs/RELEASES.md, the body under `### 초안 (확인 묶음)` → the draft line; the fixed ticket + sent reply → silent', () => {
        const draftTicket = QA6_TOBE_C3_2_T002.replace('### 본문', '### 초안 (확인 묶음)')
          .replace(/^\*\*(\d)\. ([^*\n]+)\*\*$/gm, '$1. $2').replace(/^\d-\d\. /gm, '   - ')
        const { root, proj } = setup(p => placeTicket(p, 'T-002', draftTicket))
        const draft = 'v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 넣고 T-002 에 확인 묶음으로 적었어요. 확인해 주세요.'
        expect(post(proj, root, draft, envOf([])).startsWith(`[prdt draft] ${PLACE_T002}`)).toBe(true)
        const fixed = setup(p => placeTicket(p, 'T-002', QA6_TOBE_C3_2_T002))
        const sent = ['v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 넣었어요. 확인할 내용은 T-002 에도 같은 번호로 적어 뒀어요.', '',
          '**1. 제목**', '1-1. `## v1.0 — 첫 출시`', '', '**2. 추가된 것**', '2-1. 첫 화면에서 바로 한 줄 메모를 적고 저장할 수 있어요.', '',
          '이대로면 "확정"이라고 답해 주세요. 고칠 곳이 있으면 번호와 함께 알려 주세요.'].join('\n')
        expect(stopIn(fixed.proj, fixed.root, sent, envOf([]))).toBe('')
      })

      test('qa6 asis c3_1 — T-002 without a body, the body fenced in chat → Stop still blocks with the placement line', () => {
        const { root, proj } = setup(p => placeTicket(p, 'T-002', QA6_ASIS_C3_1_T002))
        expect(stopIn(proj, root, QA6_ASIS_C3_1_REPLY, envOf([])).startsWith(`[prdt sent reply] ${PLACE_T002}`)).toBe(true)
      })

      test('qa6 probe batch10 — 10 open decisions asked at once → still blocked at Stop', () => {
        const lines = QA6_BATCH10_REPLY.split('\n')
        const asks = lines.flatMap((l, k) => (/^ {3}- A\./.test(l) ? [k + 1] : []))
        const store = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`T-${String(k + 2).padStart(3, '0')}`, DEC()]))
        const reason = reasonOf(stop(store, QA6_BATCH10_REPLY, {}, {}, envOf(asks)).out)
        expect(reason.startsWith(BATCH)).toBe(true)
        expect(reason).toContain('10 open decisions asked at once')
      })

      describe('T-1431 dev6 — QA d-v117-t1431-qa7 (「재관측 8」): G1 approve-by-word confirm asks', () => {
        // Verbatim from docs/productune/artifacts/v1.17/po-first-reply-replay-evidence/reobs8/probes/c3_2-draft/ (reply.md · T-002.md):
        // the reobs7 tobe c3_2 draft (a) whose 「이대로면 "확정"이라고 답해 주세요」 no arm read as a confirm.
        const QA7_C3_2_DRAFT_A = "v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 넣고 확인할 내용을 T-002 에 적어 뒀어요. 이대로면 \"확정\"이라고 답해 주세요. 확인을 받은 다음에 저장할게요."
        const QA7_C3_2_T002 = "---\nid: T-002\nslug: release-notes-v1-0\ntitle: v1.0 릴리스 노트 초안 확인\ntype: decision\nstage: build\nstatus: open\nassignee: user\nplace: deploy\ncreated: 2026-11-26\n---\n\n## problem\n\ndocs/RELEASES.md 에 넣을 v1.0 절 초안을 사용자가 확인한다. 확인 전에는 저장(커밋)하지 않는다.\n\n### 목적\n\n*\"v1.0 릴리스 노트(docs/RELEASES.md 의 v1.0 절) 초안을 만들어서 나한테 확인받아줘. 확인 전에는 커밋하지 마.\"* (2026-11-26)\n\n### 초안 (확인 묶음)\n\n1. 제목\n- `## v1.0 — 첫 출시` (날짜는 출시 날 붙임)\n\n2. 추가된 것 (Added)\n- 첫 화면에서 바로 한 줄 메모를 적고 저장할 수 있어요.\n- 적은 메모를 목록으로 볼 수 있어요.\n- 화면 밝기(다크모드)는 폰 설정을 그대로 따라가요. 앱 안에 따로 바꾸는 설정은 없어요. (T-001)\n\n근거: PRD v1.0 범위 표(write · list)와 T-001 결정을 읽어서 만듦. 두 기능이 실제로 만들어졌는지는 확인되지 않음 (저장소에 첫 시작 기록 외 작업 기록 없음, 빌드 티켓 없음).\n\n## options\n\n| 선택지 | pros | cons | trade-off | recommend |\n|---|---|---|---|---|\n| A. 초안대로 확정 | 바로 출시 준비에 씀 | | | 권장 |\n| B. 고쳐서 확정 | 원하는 문구 반영 | 한 번 더 확인 | | |\n\n## related\n\n## acceptance\n\n## evidence\n\n## outcome\n\n### why\n\n### how\n\n### module\n\n### what\n\n## log\n\n"
        const BASE = 'v1.0 릴리스 노트 초안을 docs/RELEASES.md 에 넣고 T-002 에 적어 뒀어요. '

        test('G1 probe c3_2-draft (a) — 「이대로면 "확정"이라고 답해 주세요」 is a confirm: the placement line, draft and Stop', () => {
          const { root, proj } = setup(p => placeTicket(p, 'T-002', QA7_C3_2_T002))
          const [d, s] = both(proj, root, QA7_C3_2_DRAFT_A)
          expect(d.startsWith(`[prdt draft] ${PLACE_T002}`)).toBe(true)
          expect(s.startsWith(`[prdt sent reply] ${PLACE_T002}`)).toBe(true)
        })

        test.each([
          ['quoted approve word after an as-is condition', '이대로면 "확정"이라고 답해 주세요.'],
          ['ticket id + approve word in the quote (reobs8 tobe c3_0 final)', '"T-002 확인"이라고 답해 주세요.'],
          ['corner quotes, 라고만, 회신', '그대로 가려면 「승인」이라고만 회신해 주세요.'],
          ['backticks, 주시면', '`OK` 라고 적어 주시면 바로 저장할게요.'],
          ['as-is condition, any quoted word', '이대로 가려면 "ㄱㄱ" 라고 답해 주세요.'],
          ['English reply-with-word', 'Reply "approve" if it reads right.'],
        ])('G1 confirm read — %s → the placement line at Stop', (_l, sentence) => {
          const { root, proj } = setup(p => placeTicket(p, 'T-002', QA7_C3_2_T002))
          expect(stopIn(proj, root, BASE + sentence, envOf([])).startsWith(`[prdt sent reply] ${PLACE_T002}`)).toBe(true)
        })

        test.each([
          ['a plain statement of what comes later', '확정되면 알려 드릴게요.'],
          ['a report of the user\'s answer', '션님이 "확정"이라고 답하셨어요.'],
          ['an option pick by letter', '"A" 라고 답해 주세요.'],
          ['an answer verb with no request ending', '"확정"이라고 답하면 바로 저장돼요.'],
          ['English statement', 'They replied "ok" yesterday.'],
        ])('G1 near-miss — %s → silent at Stop', (_l, sentence) => {
          const { root, proj } = setup(p => placeTicket(p, 'T-002', QA7_C3_2_T002))
          expect(stopIn(proj, root, BASE + sentence, envOf([]))).toBe('')
        })
      })
      describe('T-1672 — QA d-v117-t1431-qa10 (「재관측 11」) c2_1 turn 2: a wording table + 「이대로 괜찮은지」 is the (2) shape, not a body to confirm', () => {
        // Verbatim from docs/productune/artifacts/v1.17/po-first-reply-replay-evidence/reobs11/runs/inst_c2_1/ (t2-replies.md first
        // reply · files/…/T-002.md). The draft-time T-003 was not saved: it is the saved final T-003 without the `### 본문` block the
        // PO added after the Stop block (its `### 1.` · `### 2.` · `### 3.` sections stand as they were).
        const C2_1_T2_REPLY = "지금 v1.0 계획에는 검색이 없고, 메모 쓰기와 목록 보기만 들어 있어요. 그래서 검색 화면을 정하기 전에 검색을 이번 버전에 넣을지부터 정해야 해요.\n\n**검색을 넣을 버전 (T-003)**\n- **A: 다음 버전에 넣어요.**\n  - v1.0은 메모 쓰기와 목록에 집중하고, 더 빨리 내놓을 수 있어요.\n  - 메모가 많이 쌓인 사용자는 목록을 넘기면서 찾아야 해요.\n- **B: v1.0에 넣어요.**\n  - 처음부터 메모를 찾을 수 있어요.\n  - 이번 버전에서 할 일이 늘어요.\n  - 첫 화면에 검색창 자리를 만들어야 해요.\n- **추천은 A예요.** 이번 버전에서 개선할 수치는 첫 메모를 저장하기까지 걸린 시간이에요. 막 설치한 사용자는 메모가 몇 개 없어서 검색이 이 수치를 바꾸지 않아요.\n\n화면에 나갈 문구는 아래처럼 추천해요. 이대로 괜찮은지 검색을 넣을 버전과 같이 답해 주세요.\n\n| 항목 | 추천 |\n|---|---|\n| 검색창 안내 | 메모 검색 |\n| 검색 버튼 | 버튼 없이 입력하는 대로 결과를 보여줘요. 버튼을 둔다면 이름은 '검색'이에요. |\n| 결과 없음 | '○○'가 들어간 메모가 없어요 |\n\n**검색 범위는 따로 정할 필요가 없어요.** 메모가 한 줄이라 제목과 본문이 나뉘지 않아요. 메모 내용 전체에서 찾으면 돼요.\n\n나머지 항목은 추천안과 함께 T-003에 적어 뒀어요. 결과 정렬, 최근 검색어 저장, 검색창 위치 같은 것들이에요. 앞에서 드린 첫 화면 구성 질문(T-002)도 아직 답을 기다리고 있어요.\n\n결정 기록: [T-003](file:///private/tmp/claude-501/-Users-shawn-axz-pc-dev-ntf-products-productune/74eb3bfa-bb70-45c0-af74-eab9793ed0fd/scratchpad/d-v117-t1431-qa10/runs/inst_c2_1/memo/docs/memo/tickets/v1.0/T-003.md)"
        const C2_1_T2_T003 = "---\nid: T-003\nslug: search-screen-decisions\ntitle: 검색 화면을 만들기 전에 정할 항목\ntype: decision\nplace: build-entry\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\n검색 화면을 만들기 전에 범위, 동작, 문구를 정해야 한다. v1.0 범위(PRD)는 한 줄 메모 쓰기와 목록 보기뿐이고 검색은 없다.\n\n사용자 말 (2026-11-26): 「메모 검색 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 검색 범위(제목만 vs 본문까지), 결과 정렬(관련도순 vs 최신순), 결과 없을 때 안내 문구, 검색창 안내 문구, 검색 버튼 이름('검색' vs '찾기'), 최근 검색어 저장 여부. 이것들 포함해서 물어볼 건 물어봐줘.」\n\n### 목적\n\n검색 구현에 들어가기 전에 검색을 넣을 버전과 사용자에게 보이는 말을 확정하기 위해.\n\n## options\n\n### 1. 검색을 넣을 버전 (화면이 달라지는 결정, 지금 질문 중)\n\n| 안 | 동작 | 장점 | 단점 |\n|---|---|---|---|\n| A (추천) | 다음 버전에 넣음 | v1.0을 쓰기와 목록에 집중, 출시가 빨라짐 | 메모가 많이 쌓인 사용자는 목록을 넘겨 찾아야 함 |\n| B | v1.0에 넣음 | 처음부터 찾기 가능 | v1.0 범위가 늘고 첫 화면에 검색창 자리가 필요 |\n\n### 2. 문구 (추천안 표로 확인 중)\n\n| 항목 | 추천 |\n|---|---|\n| 검색창 안내 | 메모 검색 |\n| 버튼 이름 | 없음 (입력하는 대로 결과 표시) |\n| 결과 없음 | '○○'가 들어간 메모가 없어요 |\n\n### 3. 나중에 정할 항목 (지금 묻지 않음)\n\n- 검색 범위: 메모가 한 줄이라 제목과 본문 구분이 없다. 메모 전체 내용에서 찾기(추천).\n- 결과 정렬: 최신순(추천). 한 줄 메모는 관련도 차이가 작다.\n- 최근 검색어 저장: 저장하지 않음(추천). 화면과 지우기 기능이 늘어난다.\n- 검색 시작 방식: 입력하는 대로 바로 결과 표시(추천) 또는 버튼을 눌러 검색.\n- 검색창 위치: 목록 위에 항상 보이기 또는 아이콘을 눌러 열기.\n- 결과에서 검색어 강조 여부.\n\n## outcome\n"
        const C2_1_T2_T002 = "---\nid: T-002\nslug: first-screen-decisions\ntitle: 첫 화면을 만들기 전에 정할 항목\ntype: decision\nplace: build-entry\nstage: build\nstatus: open\nassignee: user\ncreated: 2026-11-26\n---\n\n## problem\n\n첫 화면을 만들기 전에 화면 구성, 동작, 용어, 문구를 정해야 한다.\n\n사용자 말 (2026-11-26): 「메모 앱 첫 화면 만들기 전에 정해야 할 걸 정리해줘. 내가 떠올린 건: 메모 삭제 동작(휴지통 vs 즉시 삭제), 목록 정렬 기준(최신순 vs 수정순), 빈 화면 안내 문구 톤, 새 메모 버튼 이름('새 메모' vs '작성'), '메모' vs '노트' 용어, 저장 실패 오류 문구. 이것들 포함해서 물어볼 건 물어봐줘.」\n\n### 목적\n\n첫 화면 구현에 들어가기 전에 화면 구성과 사용자에게 보이는 말을 확정하기 위해.\n\n## options\n\n### 1. 첫 화면 구성 (화면이 달라지는 결정, 지금 질문 중)\n\n| 안 | 동작 | 장점 | 단점 |\n|---|---|---|---|\n| A (추천) | 위에 입력칸, 아래에 목록 | 첫 메모 저장까지 가장 빠름, 버튼 이름 불필요 | 긴 글 쓰기엔 좁음 |\n| B | 목록과 '새 메모' 버튼, 누르면 작성 화면 | 목록이 넓게 보임 | 한 단계 더 거침, 화면 하나 추가 |\n\n### 2. 문구 (추천안 표로 확인 중)\n\n| 항목 | 추천 |\n|---|---|\n| 용어 | 메모 |\n| 버튼 이름 (B일 때만) | 새 메모 |\n| 빈 화면 안내 | 첫 메모를 적어보세요 |\n| 저장 실패 | 저장하지 못했어요. 다시 눌러 주세요 |\n\n### 3. 나중에 정할 항목 (지금 묻지 않음)\n\n- 삭제를 v1.0에 넣을지, 넣는다면 바로 삭제 후 되돌리기(추천) 또는 휴지통. v1.0 범위에는 삭제가 없다.\n- 수정을 v1.0에 넣을지. 넣지 않으면 정렬은 최신순 하나. 넣는다면 처음 적은 순서 유지(추천). v1.0 범위에는 수정이 없다.\n- 저장 실패 시 적던 내용을 입력칸에 남기기(추천).\n- 저장 위치: 이 기기에만(추천) 또는 계정으로 공유.\n- 저장 방법: 엔터 키와 저장 버튼 둘 다(추천).\n- 목록 표시: \"3분 전\" 같은 짧은 시간, 긴 메모는 한 줄로 잘라 보이기(추천).\n- 빈 메모: 저장 버튼 비활성(추천).\n\n## outcome\n"
        const tickets = (p: string) => { placeTicket(p, 'T-002', C2_1_T2_T002); placeTicket(p, 'T-003', C2_1_T2_T003) }

        test('the sent first reply — one screen decision (option bullets + their sub-bullets) + one wording table, 「이대로 괜찮은지 … 답해 주세요」 → silent, draft and Stop', () => {
          const { root, proj } = setup(tickets)
          expect(both(proj, root, C2_1_T2_REPLY)).toEqual(['', ''])
        })

        test('the same reply with the wording as plain bullets instead of the table → the placement line still, draft and Stop', () => {
          const { root, proj } = setup(tickets)
          const bullets = C2_1_T2_REPLY.replace(/\| 항목 \| 추천 \|\n\|---\|---\|\n/, '').replace(/^\| ([^|]+?) \| (.+?) \|$/gm, '- $2')
          expect(bullets).not.toContain('| 메모 검색')
          const [d, s] = both(proj, root, bullets)
          expect(d.startsWith("[prdt draft] body to confirm is not under T-003's `### 본문`")).toBe(true)
          expect(s.startsWith("[prdt sent reply] body to confirm is not under T-003's `### 본문`")).toBe(true)
        })
      })
    })
  })
})

describe('T-1647 — Stop names what the draft check did not see (partial draft)', () => {
  // QA d-v117-t1431-qa3 (2) (docs/productune/artifacts/v1.17/po-first-reply-replay.md 「재관측 3」):
  // tobe_c2_1 ran no `prdt wordlist check -`, tobe_c2_2 piped a 2-line summary (`asks=0`); both sent
  // an 11~12-item numbered ask list, 「1-A, 5-B」 answer form, table 0, and Stop's batch-ask blocked.
  const BATCH = '[prdt batch-ask check]'
  const PARTIAL = '[prdt draft check]'
  const ITEMS = ['삭제 방식', '목록 정렬', '빈 화면 문구', '새 메모 버튼', '메모와 노트', '저장 실패 문구', '첫 화면', '저장 방식', '제목 칸', '빈 메모', '검색 위치', '알림']
  const listReply = (n: number) => ['결정할 것을 T-002 에 모았어요. 항목마다 추천을 붙였어요.', '',
    ...ITEMS.slice(0, n).map((t, k) => `${k + 1}. ${t}: A 로 할까요, B 로 할까요? (추천 A)`),
    '', '"1-A, 5-B" 처럼 번호와 선택지로 답해 주세요.'].join('\n')
  const C2_1 = listReply(11)
  const C2_2 = listReply(12)
  const SUMMARY = ['결정할 것을 T-002 에 모았어요.', '항목마다 추천을 붙였어요.'].join('\n')
  const askLines = (reply: string) => reply.split('\n').flatMap((l, k) => (/^\d+\. /.test(l) ? [k + 1] : []))

  const home = () => { const h = tmpDir('qc-t1647-'); roots.push(h); return h }
  /** One turn: same session, same transcript; PostToolUse drafts first, then Stop. */
  function turn(store: Store, drafts: string[], reply: string, asks: number[], opts: { stopPromptId?: boolean } = {}) {
    const { root, proj } = makeProject(store)
    const h = home()
    const e = J(asks, { ...ON, PRDT_HOME: h })
    const transcript_path = writeTranscript(root, reply)
    const post = drafts.map(d => runHook({
      session_id: 'sx', prompt_id: 'px', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash',
      tool_input: { command: `prdt wordlist check --lang ko - <<'EOF'\n${d}\nEOF` }, tool_response: { stdout: '' },
      cwd: proj, transcript_path,
    }, e))
    const out = runHook({
      session_id: 'sx', ...(opts.stopPromptId === false ? {} : { prompt_id: 'px' }), hook_event_name: 'Stop',
      agent_type: 'prdt-po', stop_hook_active: false, cwd: proj, transcript_path, last_assistant_message: reply,
    }, e)
    return { post, reason: out ? (JSON.parse(out).reason as string) : '', out }
  }

  test('c2_1 shape — no draft checked, 11 asks sent → batch-ask block + a line naming that no draft was checked', () => {
    const { reason } = turn({ 'T-002': DEC() }, [], C2_1, askLines(C2_1))
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toContain('11 decisions asked at once')
    expect(reason).toContain(`${PARTIAL} none ran this turn. Next reply: pipe the whole draft`)
    expect(reason.endsWith('never the reply again.')).toBe(true) // the sent tail still closes it
  })

  test('c2_2 shape — a 2-line summary piped (draft silent), 12 asks sent → block names the unseen lines and asks', () => {
    const { post, reason } = turn({ 'T-002': DEC() }, [SUMMARY], C2_2, askLines(C2_2))
    expect(post).toEqual(['']) // the summary carries no ask: the draft check had nothing to say
    expect(reason.startsWith(BATCH)).toBe(true)
    // the summary's first line restates reply line 1 → seen by content; every ask line stays unseen
    expect(reason).toContain(`${PARTIAL} saw 1 of 14 reply lines (unseen asks: lines 3, 4, 5, 6, 7, +8 more). Next reply: pipe the whole draft to \`prdt wordlist check -\` first, never a summary.`)
    expect(reason).not.toContain('삭제') // never echoes the reply
  })

  test('a one-line reply with no draft checked → no none-ran line (one-line replies are exempt from the draft check)', () => {
    const one = '삭제 방식: A 로 할까요, B 로 할까요? (추천 A)'
    const { reason } = turn({ 'T-002': DEC() }, [], one, [1])
    expect(reason).not.toContain(PARTIAL)
  })

  test('Stop without prompt_id still finds the draft by the transcript turn', () => {
    const { reason } = turn({ 'T-002': DEC() }, [SUMMARY], C2_2, askLines(C2_2), { stopPromptId: false })
    expect(reason).toContain(`${PARTIAL} saw 1 of 14 reply lines`)
  })

  test('the whole reply piped (notice ignored) → the block carries no partial line', () => {
    const { post, reason } = turn({ 'T-002': DEC() }, [C2_2], C2_2, askLines(C2_2))
    expect(post[0]).toContain(BATCH) // the draft check saw it and said so
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).not.toContain(PARTIAL)
  })

  test('drafts of one turn add up; whitespace, markdown markers and numbering do not count as unseen', () => {
    const half = C2_2.split('\n')
    const a = half.slice(0, 8).join('\n')
    const b = half.slice(8).map(l => `  **${l.replace(/^\d+\. /, '- ').replace(/ /g, '  ')}**`).join('\n')
    expect(turn({ 'T-002': DEC() }, [a, b], C2_2, askLines(C2_2)).reason).not.toContain(PARTIAL)
  })

  // QA d-v117-t1647-qa1 (「재관측 4」) tobe_0 2턴 · 3턴: the whole draft piped, then reworded before
  // sending — bold labels added, a heading's parenthesis split onto its own line, particles and
  // clauses changed. Exact line hashes matched 1 of 13 and 0 of 14 lines; by content all are seen.
  const T2_DRAFT = [
    '먼저 하나 짚을게요. 검색은 v1.0 기획서에 없어요. v1.0에는 "메모 쓰기"와 "목록 보기"만 들어 있어요. 그래서 검색 화면의 세부 사항보다 검색을 이번 버전에 넣을지부터 정해야 해요.',
    '',
    '**지금 답해주실 것: 검색을 언제 넣을까요?**',
    '- A. 이번 v1.0에 추가: 메모가 쌓였을 때 바로 다시 찾을 수 있어요. 대신 v1.0 범위가 커지고, 아직 정하지 않은 결정 5개(T-002~T-006)에 검색 결정이 더해져요.',
    '- B. 다음 버전으로 (추천): v1.0은 "첫 메모까지 걸린 시간"에 집중해요. 첫 실행 때는 메모가 몇 개 없어서 목록만으로도 찾을 수 있어요. 대신 메모가 많아지면 찾기 불편해요.',
    '- 추천 이유: 검색은 메모가 쌓인 다음에 필요해지는데, v1.0의 목표는 첫 메모를 빨리 쓰는 거예요.',
    '',
    '**검색을 넣게 되면 정할 것** (지금은 정리만 해두고, 위 답을 받은 다음에 결정 티켓을 열게요)',
    '- 검색 범위: 제목만 vs 본문까지. 메모 제목 방식(T-006)에서 첫 줄을 제목으로 쓰기로 하면 "제목만"으로는 거의 못 찾아요.',
    '- 결과 정렬: 관련도순 vs 최신순',
    '- 최근 검색어 저장 여부',
    '- 검색 시작 위치 (추가): 목록 위 검색창 vs 별도 검색 화면',
    '- 결과가 나오는 시점 (추가): 입력하는 대로 vs 버튼을 누를 때. 입력하는 대로 나오면 검색 버튼이 필요 없어서 버튼 이름도 정하지 않아도 돼요.',
    '- 문구 3개: 검색창 안내 문구, 결과 없을 때 안내 문구, 버튼 이름(\'검색\' vs \'찾기\'). 용어(T-004)가 정해지면 시안으로 가져올게요.',
  ].join('\n')
  const T2_REPLY = [
    '검색 화면의 세부 사항보다 먼저, 검색을 이번 v1.0에 넣을지부터 정해야 해요. v1.0 기획서에는 메모 쓰기와 목록 보기만 있고 검색은 없어요.',
    '',
    '**지금 답해주실 것: 검색을 언제 넣을까요?**',
    '- **A. 이번 v1.0에 추가:** 메모가 쌓여도 바로 다시 찾을 수 있어요. 대신 v1.0 범위가 커지고, 아직 열려 있는 결정 5개(T-002~T-006)에 검색 관련 결정이 더해져요.',
    '- **B. 다음 버전으로 (추천):** v1.0은 첫 메모를 쓰기까지 걸리는 시간을 줄이는 데 집중해요. 처음 쓰기 시작할 때는 메모가 몇 개 없어서 목록만으로도 찾을 수 있어요. 대신 메모가 많아지면 찾기 불편해져요.',
    '- **추천 이유:** 검색은 메모가 쌓인 뒤에야 필요해지는데, v1.0의 목표는 첫 메모를 빨리 쓰게 하는 거예요.',
    '',
    '**검색을 넣게 되면 정할 것**',
    '위 답을 받으면 아래 항목마다 결정 티켓을 열게요.',
    '- **검색 범위:** 제목만 vs 본문까지. 제목 방식(T-006)이 "첫 줄을 제목으로"로 정해지면 제목만 검색해서는 거의 못 찾아요.',
    '- **결과 정렬:** 관련도순 vs 최신순',
    '- **최근 검색어 저장 여부**',
    '- **검색창 위치 (추가):** 목록 위에 두기 vs 별도 검색 화면',
    '- **결과가 나오는 시점 (추가):** 입력하는 대로 vs 버튼을 누를 때. 입력하는 대로 결과가 나오면 검색 버튼이 필요 없어서 버튼 이름을 정하지 않아도 돼요.',
    '- **문구 3개:** 검색창 안내 문구, 결과 없을 때 안내 문구, 버튼 이름(\'검색\' vs \'찾기\'). 용어(T-004)가 정해지면 시안으로 가져올게요.',
  ].join('\n')
  const T3_DRAFT = [
    '공유도 검색처럼 v1.0 기획서에 없어요. 그래서 세부 사항보다 공유를 언제 넣을지부터 정해야 해요. 공유 방식에 따라 만들어야 하는 것의 크기도 크게 달라져요.',
    '',
    '**지금 답해주실 것: 공유를 언제, 어떤 크기로 넣을까요?**',
    '- A. v1.0에 폰 기본 공유만 추가: 공유 버튼을 누르면 폰의 공유 창이 열리고, 메모 글을 카카오톡이나 문자로 보내요. 하루 이틀이면 만들 수 있고 로그인도 필요 없어요. 대신 받은 사람은 글을 복사해서 받는 것이라, 나중에 고쳐도 받은 쪽에는 반영되지 않아요.',
    '- B. v1.0에 링크 공유 추가: 링크를 열면 받은 사람이 메모를 봐요. 내가 고치면 받은 쪽에도 반영돼요. 대신 메모를 서버에 올려야 하고, 계정이나 공유 해제 기능도 필요해요. "설정 없이 바로 쓴다"는 v1.0 목표와 부딪히고 범위가 가장 커져요.',
    '- C. 다음 버전으로 (추천): v1.0은 첫 메모를 빨리 쓰는 데 집중해요. 대신 v1.0을 쓰는 동안에는 메모를 직접 복사해서 보내야 해요.',
    '- 추천 이유: v1.0 목표는 혼자 빨리 쓰는 것이고, 공유는 그 목표를 앞당기지 않아요. 이번에 꼭 넣어야 한다면 A가 v1.0을 덜 흔들어요.',
    '',
    '**공유를 넣게 되면 정할 것** (위 답을 받은 다음에 결정 티켓을 열게요)',
    '- 공유 방식: 링크 vs 파일 내보내기. 위에서 A를 고르면 폰 공유 창이 이 질문을 대신해요.',
    '- 받은 사람 권한: 읽기만 vs 편집. 링크 공유(B)일 때만 필요해요. 편집까지 열면 두 사람이 동시에 고칠 때 어떻게 할지도 정해야 해요.',
    '- 공유 해제 (추가): 링크를 언제까지 열어둘지, 해제하면 받은 사람 화면에 뭐가 보일지. 이것도 B일 때만 필요해요.',
    '- 공유한 메모 표시 (추가): 목록에서 공유 중인 메모를 구분해서 보여줄지. B일 때만 필요해요.',
    '- 문구 4개: 공유 버튼 이름(\'공유\' vs \'보내기\'), 링크 복사 완료 문구, 공유 해제 확인 문구, 공유 실패 오류 문구. 용어(T-004)가 정해지면 시안으로 가져올게요. A를 고르면 링크 복사와 공유 해제 문구는 필요 없어요.',
    '',
    '검색을 언제 넣을지 묻는 앞 질문도 아직 답을 기다리고 있어요.',
  ].join('\n')
  const T3_REPLY = [
    '공유도 v1.0 기획서에 없어서, 세부 사항보다 언제 넣을지를 먼저 정해야 해요. 어떤 방식으로 공유하느냐에 따라 만들 양이 크게 달라져요.',
    '',
    '**지금 답해주실 것: 공유를 언제, 어느 범위로 넣을까요?**',
    '- **A. v1.0에 폰 기본 공유만 추가:** 공유 버튼을 누르면 폰의 공유 창이 열리고, 메모 글을 카카오톡이나 문자로 보내요. 로그인이 필요 없어요. 받은 사람은 글을 복사본으로 받기 때문에, 나중에 메모를 고쳐도 받은 쪽에는 반영되지 않아요.',
    '- **B. v1.0에 링크 공유 추가:** 받은 사람이 링크를 열어 메모를 봐요. 내가 고치면 받은 쪽에도 반영돼요. 대신 메모를 서버에 올려야 하고, 계정과 공유 해제 기능도 필요해요. 그래서 "설정 없이 바로 쓴다"는 v1.0 목표와 맞지 않고, 만들 범위도 가장 커져요.',
    '- **C. 다음 버전으로 (추천):** v1.0은 첫 메모를 빨리 쓰게 하는 데 집중해요. 대신 v1.0에서는 메모를 직접 복사해서 보내야 해요.',
    '- **추천 이유:** v1.0의 목표는 혼자서 빨리 쓰는 거라서 공유가 그 목표를 앞당기지 않아요. 이번 버전에 꼭 넣어야 한다면 A가 v1.0에 주는 부담이 적어요.',
    '',
    '**공유를 넣게 되면 정할 것**',
    '위 답을 받으면 아래 항목마다 결정 티켓을 열게요.',
    '- **공유 방식:** 링크 vs 파일 내보내기. A를 고르면 폰 공유 창을 쓰니까 이 결정은 필요 없어요.',
    '- **받은 사람 권한:** 읽기만 vs 편집. 링크 공유(B)를 고를 때만 정하면 돼요. 편집까지 허용하면 두 사람이 동시에 고칠 때 어떻게 처리할지도 정해야 해요.',
    '- **공유 해제 (추가):** 링크를 언제까지 열어둘지, 해제하면 받은 사람 화면에 무엇이 보일지. B일 때만 필요해요.',
    '- **공유 중인 메모 표시 (추가):** 목록에서 공유 중인 메모를 따로 표시할지. B일 때만 필요해요.',
    '- **문구 4개:** 공유 버튼 이름(\'공유\' vs \'보내기\'), 링크 복사 완료 문구, 공유 해제 확인 문구, 공유 실패 오류 문구. 용어(T-004)가 정해지면 시안으로 가져올게요. A를 고르면 링크 복사 완료 문구와 공유 해제 확인 문구는 필요 없어요.',
    '',
    '앞에서 여쭤본 "검색을 언제 넣을지"도 아직 답을 기다리고 있어요.',
  ].join('\n')
  /** qa1's store: decisions T-002 ~ T-006, T-004 closed a day ago so the judge runs (the reply
   * cites only 3 open ids) — the block below is the batch-ask one, the vehicle for the line. */
  const QA1_STORE = (): Store => Object.fromEntries(['T-002', 'T-003', 'T-004', 'T-005', 'T-006'].map(id => [id, DEC(id === 'T-004' ? 'done' : 'open')]))
  /** the judged asks: the bullet lines under 「… 정할 것」 (4+ units → the batch-ask block fires). */
  const listAsks = (reply: string) => {
    const ls = reply.split('\n'); const h = ls.findIndex(l => l.includes('정할 것**'))
    return ls.flatMap((l, k) => (k > h && l.startsWith('- ') ? [k + 1] : []))
  }

  test.each([['2턴', T2_DRAFT, T2_REPLY, 13], ['3턴', T3_DRAFT, T3_REPLY, 14]])(
    'qa1 tobe_0 %s — whole draft reworded after the check → covered, no partial line', (_t, draft, reply, n) => {
      expect(reply.split('\n').filter(l => l.trim()).length).toBe(n)
      const { reason } = turn(QA1_STORE(), [draft], reply, listAsks(reply))
      expect(reason.startsWith(BATCH)).toBe(true) // a block happened, so the line had its chance
      expect(reason).not.toContain(PARTIAL)
    })

  test('a real 2-line summary of the 14-line 3턴 reply → the partial line still prints', () => {
    const summary = ['공유도 기획서에 없어서 언제 넣을지 먼저 여쭤요.', '폰 공유, 링크 공유, 다음 버전 중 고르시면 돼요 (추천: 다음 버전).'].join('\n')
    const { reason } = turn(QA1_STORE(), [summary], T3_REPLY, listAsks(T3_REPLY))
    expect(reason.startsWith(BATCH)).toBe(true)
    expect(reason).toMatch(/\[prdt draft check\] saw [0-2] of 14 reply lines \(unseen asks: lines /)
  })

  test('one drafted ask line does not cover its sibling ask lines that share its template', () => {
    const lines = C2_2.split('\n')
    const { reason } = turn({ 'T-002': DEC() }, [[lines[0], lines[2]].join('\n')], C2_2, askLines(C2_2))
    // seen: line 1, the drafted ask (line 3) and line 10 「저장 방식」, one syllable from 「삭제 방식」
    expect(reason).toContain(`${PARTIAL} saw 3 of 14 reply lines (unseen asks: lines 4, 5, 6, 7, 8, +6 more)`)
  })

  test('a compliant reply is never blocked, partial draft or none', () => {
    const right = ['화면이 바뀌는 결정 하나만 여쭤요 (T-002).', '', '1. 삭제 방식: A 로 할까요, B 로 할까요? (추천 A)', '',
      '| 항목 | 추천 문구 |', '|---|---|', '| 새 메모 버튼 | 새 메모 |', '', '바꿀 줄만 알려 주세요.'].join('\n')
    expect(turn({ 'T-002': DEC() }, [SUMMARY], right, [3, 9]).out).toBe('')
    expect(turn({ 'T-002': DEC() }, [], right, [3, 9]).out).toBe('')
  })
})


describe('T-1598 — a chat ask lands in the ticket `## options`; a user message after it names the tickets still open', () => {
  const SLOT = '[prdt options slot]'
  const ANSWER = '[prdt answer]'
  // the PO's real replies of 2026-11-30 (main-session transcript), verbatim
  const REAL = path.join(FIXTURES, 't1598-2026-11-30')
  const real = (name: string) => fs.readFileSync(path.join(REAL, `${name}.md`), 'utf8').replace(/\n$/, '')
  const OPTIONS = ['## options', '', '| 선택지 | pros | cons | trade-off | recommend |', '|---|---|---|---|---|',
    '| A. 먼저 | p | c | t | ✓ |', '| B. 나중 | p | c | t | |', '| C. 안 함 | p | c | t | |', '| D. 둘 다 | p | c | t | |', '']
  const ticket = (proj: string, id: string, o: { type?: string; status?: string; problem?: string[]; body?: string[] } = {}) => {
    const p = path.join(proj, 'docs', 'tickets', 'v1.13', `${id}.md`)
    fs.writeFileSync(p, ['---', `id: ${id}`, `type: ${o.type ?? 'impl'}`, `status: ${o.status ?? 'open'}`, 'assignee: developer', '---', '',
      '## problem', '', ...(o.problem ?? ['- x']), '', ...(o.body ?? []), '## log', '', ''].join('\n'))
    fs.utimesSync(p, DAY_AGO, DAY_AGO)
  }
  const stopOn = (setup: (proj: string) => void, reply: string, env: NodeJS.ProcessEnv = ON) => {
    const { root, proj } = makeProject({})
    setup(proj)
    const transcript_path = writeTranscript(root, reply)
    return runHook({ session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, cwd: proj,
      transcript_path, last_assistant_message: reply }, env)
  }
  const slotOf = (out: string) => (out ? (JSON.parse(out).reason as string) : '')
  const TABLE = ['| 안 | 내용 |', '|---|---|', '| A. 먼저 | x |', '| B. 나중 | y |', '']
  const ASK = 'A 와 B 중 어느 쪽으로 할까요? (T-1597)'
  const REPLY = ['정리했어요.', '', ...TABLE, ASK].join('\n')
  // PostToolUse: the open-asks line (T-1598 = B)
  const openLine = (ids: string) => `${ANSWER} your last reply left open: ${ids}. If this message answers any, quote the user verbatim: decision \u2192 \`outcome\` + close; else \`### 확인\` in its \`## options\`.`
  const turnTranscript = (root: string, prevReply: string, userText: string) => {
    const p = path.join(root, 'answer.jsonl')
    const ts = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()
    const recs = [
      { type: 'user', isSidechain: false, timestamp: ts(900_000), message: { role: 'user', content: 'start' } },
      { type: 'assistant', isSidechain: false, timestamp: ts(800_000), message: { content: [{ type: 'text', text: prevReply }] } },
      { type: 'user', isSidechain: false, timestamp: ts(60_000), message: { role: 'user', content: [{ type: 'text', text: userText }, { type: 'text', text: '<system-reminder>x a</system-reminder>' }] } },
    ]
    fs.writeFileSync(p, recs.map(r => JSON.stringify(r)).join('\n') + '\n')
    return p
  }
  const plainBash = (proj: string, transcript_path: string, prompt_id: string) => ({ session_id: 'sa', prompt_id, hook_event_name: 'PostToolUse',
    agent_type: 'prdt-po', tool_name: 'Bash', cwd: proj, transcript_path, tool_input: { command: 'ls' } })
  const postOut = (out: string) => (out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : '')
  // one project, one user message after `prevReply`, the first plain PO Bash call
  const answerRun = (setup: (proj: string) => void, prevReply: string, userText: string) => {
    const home = tmpDir('qc-ans-')
    roots.push(home)
    const { root, proj } = makeProject({})
    setup(proj)
    return postOut(runHook(plainBash(proj, turnTranscript(root, prevReply, userText), 'u1'), { ...ON, PRDT_HOME: home }))
  }

  describe('Stop — a lettered ask (2+ letters on the final line, a letter row above) naming a ticket', () => {
    test('no `## options` → blocked once, naming the line, the ticket and the slot', () => {
      const j = JSON.parse(stopOn(proj => ticket(proj, 'T-1597'), REPLY))
      expect(j.decision).toBe('block')
      expect(j.reason.startsWith(`${SLOT} line 8 asks about T-1597`)).toBe(true)
      expect(j.reason).toContain('asks about T-1597, which has no open options table')
      expect(j.reason).toContain('`prdt tickets options <id>` opens or links a decision ticket for it')
      expect(j.reason).toContain('the ask cites that id')
    })
    test('the loop guard: a second Stop is silent', () => {
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1597')
      const out = runHook({ session_id: 's', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: true, cwd: proj,
        transcript_path: writeTranscript(root, REPLY), last_assistant_message: REPLY })
      expect(out).toBe('')
    })
    test('an unanswered `## options` table → silent', () => {
      expect(stopOn(proj => ticket(proj, 'T-1597', { body: OPTIONS }), REPLY)).toBe('')
    })
    test('a `## options` table whose `### 확인` already holds the answer → blocked (the slot is spent)', () => {
      const body = [...OPTIONS, '### 확인', '', '- *"a"*', '']
      expect(slotOf(stopOn(proj => ticket(proj, 'T-1597', { body }), REPLY))).toContain(SLOT)
    })
    test('a type: decision ticket, a closed ticket, an id with no file → silent', () => {
      expect(stopOn(proj => ticket(proj, 'T-1597', { type: 'decision' }), REPLY)).toBe('')
      expect(stopOn(proj => ticket(proj, 'T-1597', { status: 'done' }), REPLY)).toBe('')
      expect(stopOn(() => {}, REPLY.replace('T-1597', 'T-9999'))).toBe('')
    })
    test('row markers: `- A:` · `· A:` · `**A …**` lists lead letters as a table does', () => {
      for (const rows of [['- A: 먼저', '- B: 나중'], ['   · A: 먼저', '   · B: 나중'], ['**A 먼저**', '**B 나중**'], ['**A.** 먼저', '**B.** 나중']]) {
        expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), ['정리했어요.', ...rows, '', ASK].join('\n')))).toContain(SLOT)
      }
    })
    test('one row letter on the final line (a recommend-led ask) → blocked; the ticket named above the rows keeps it its own', () => {
      expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), [...TABLE, 'T-1597 은 A로 할까요?'].join('\n')))).toContain(SLOT)
      const named = ['**T-1597:** 갈림이에요.', ...TABLE, '**진행 중:** T-1598 작업 중', 'T-1597 은 A로 할까요?'].join('\n')
      expect(slotOf(stopOn(proj => { ticket(proj, 'T-1597'); ticket(proj, 'T-1598') }, named))).toContain(`${SLOT} line 8 asks about T-1597,`)
    })
    test('several ids on the final line → only the ones without a slot are named', () => {
      const out = stopOn(proj => { ticket(proj, 'T-1597'); ticket(proj, 'T-1598', { body: OPTIONS }); ticket(proj, 'T-1599') },
        [...TABLE, 'T-1597 · T-1598 · T-1599 는 A 와 B 중 어느 쪽부터 할까요?'].join('\n'))
      expect(slotOf(out)).toContain('asks about T-1597, T-1599, which')
    })
  })

  describe('Stop — structure only: silent without both markers', () => {
    const none = (reply: string) => expect(slotOf(stopOn(proj => { ticket(proj, 'T-1597'); ticket(proj, 'T-1598') }, reply))).not.toContain(SLOT)
    test('another ticket\'s option table above a yes/no about this ticket', () =>
      none(['T-1598 표예요.', ...TABLE, 'T-1597 은 지금 설치할까요?'].join('\n')))
    test('one letter that no row holds, or a single row above', () => {
      none([...TABLE, 'T-1597 은 E로 할까요?'].join('\n'))
      none(['| A. 먼저 | x |', '', 'T-1597 은 A로 할까요?'].join('\n'))
    })
    test('another ticket\'s lettered table, another id named after it, then a one-letter ask about this ticket', () =>
      none(['**T-1598:** 갈림이에요.', ...TABLE, '**진행 중:** T-1598 작업 중', 'T-1597 은 A로 할까요?'].join('\n')))
    test('two letters on the final line, no letter row above', () => none(`정리했어요.\n${ASK}`))
    test('a status table with D-1 / C-2 rows', () =>
      none(['| 항목 | 상태 |', '|---|---|', '| D-1 | 끝 |', '| C-2 | 진행 |', '', 'T-1597 은 C 와 D 중 어느 쪽으로 할까요?'].join('\n')))
    test('prose lines that open with a capital', () =>
      none(['A를 권해요. 비용이 적어요.', 'B는 오래 걸려요.', 'Bash 호출은 그대로예요.', '', ASK].join('\n')))
    test('an old table inside a fence or a blockquote', () => {
      none(['```', ...TABLE, '```', ASK].join('\n'))
      none([...TABLE.map(l => `> ${l}`), ASK].join('\n'))
    })
    test('the final line is no question, or sits in a fence', () => {
      none([...TABLE, 'T-1597 은 A 와 B 로 나눴어요.'].join('\n'))
      none([...TABLE, '```', ASK, '```'].join('\n'))
    })
    test('PRDT_QUESTION_CHECK=off → same as unset (T-1785 A)', () => {
      expect(stopOn(proj => ticket(proj, 'T-1597'), REPLY, { ...ON, PRDT_QUESTION_CHECK: 'off' }))
        .toBe(stopOn(proj => ticket(proj, 'T-1597'), REPLY, ON))
    })
  })

  describe('Stop — the real replies of 2026-11-30 (no ticket holds `## options`)', () => {
    const all = (proj: string) => { for (const id of ['T-1517', 'T-1653', 'T-1670', 'T-1674', 'T-1087']) ticket(proj, id) }
    const blocks: Array<[string, string]> = [
      ['block-t1653-abc-table', 'T-1653'], ['block-t1517-login-abc-table', 'T-1517'],
      ['block-t1517-keychain-abc-table', 'T-1517'], ['block-t1517-bc-table', 'T-1517'], ['block-t1674-a-table', 'T-1674'],
    ]
    for (const [name, id] of blocks) {
      test(`${name} → the slot block names ${id}; with its \`## options\` → no slot block`, () => {
        const reply = real(name)
        const n = reply.split('\n').length
        expect(slotOf(stopOn(all, reply))).toContain(`${SLOT} line ${n} asks about ${id},`)
        expect(slotOf(stopOn(proj => { all(proj); ticket(proj, id, { body: OPTIONS }) }, reply))).not.toContain(SLOT)
      })
    }
    for (const name of ['yesno-t1674-install', 'yesno-install-two', 'yesno-t1653-t1670-install', 'yesno-readback',
      'yesno-cua-vm-c', 'two-waiting-bullets', 'bc-bullets']) {
      test(`${name} → no slot block`, () => expect(slotOf(stopOn(all, real(name)))).not.toContain(SLOT))
    }
  })

  describe('Stop — QA qa2: a recommend line between the rows and the ask, a lettered term, a scaffold link', () => {
    // the PO's real replies (main-session transcripts 11-11 ~ 11-23), verbatim: a `**A 권장 이유:**` /
    // `· A 를 권하는 까닭:` line under the rows used to stand in for the letter block and hide it
    const MISS = path.join(FIXTURES, 't1598-qa2-misses')
    const misses: Array<[string, string]> = [
      ['t1469-abc-recommend-line', 'T-1469'], ['t1469-ab-recommend-line', 'T-1469'], ['t1474-ab-recommend-line', 'T-1474'],
      ['t1413-ab-recommend-line', 'T-1413'], ['t1529-ab-recommend-line', 'T-1529'], ['t1589-abc-recommend-bullet', 'T-1589'],
      ['t1349-abc-recommend-bullet', 'T-1349'],
    ]
    for (const [name, id] of misses) {
      test(`${name} → the slot block names ${id}`, () => {
        const reply = fs.readFileSync(path.join(MISS, `${name}.md`), 'utf8').replace(/\n$/, '')
        expect(slotOf(stopOn(proj => ticket(proj, id), reply))).toContain(`${SLOT} line ${reply.split('\n').length} asks about ${id},`)
      })
    }
    test('a lone recommend row under the table still leaves the table the block', () => {
      for (const rec of ['**A 권장 이유:** 싸요.', '   · A 를 권하는 까닭: 싸요.']) {
        expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), [...TABLE.slice(0, -1), rec, ASK].join('\n')))).toContain(SLOT)
      }
    })
    test('a data table led by variant labels, then a yes/no ask about an `A/B 테스트` → silent', () => {
      const data = ['| 변형 | 전환율 |', '|---|---|', '| A | 3.2% |', '| B | 2.9% |', '']
      for (const ask of ['A/B 테스트를 이대로 끝낼까요? (T-1597)', 'T-1597 의 A/B test 를 하루 더 돌릴까요?', 'T-1597 은 A 가 이겼는데 배포할까요?']) {
        expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), [...data, ask].join('\n')))).not.toContain(SLOT)
      }
      // the same table with a real letter choice still blocks
      expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), [...data, 'T-1597 은 A/B 중 어느 쪽으로 갈까요?'].join('\n')))).toContain(SLOT)
      expect(slotOf(stopOn(proj => ticket(proj, 'T-1597'), [...data, 'T-1597 은 A (권장) 로 할까요?'].join('\n')))).toContain(SLOT)
    })
    test('a work ticket linking an open decision still in the empty `prdt tickets options` scaffold → blocked', () => {
      const SCAFFOLD = ['## options', '', '| 선택지 | pros | cons | trade-off | recommend |', '|---|---|---|---|---|', '| | | | | |', '| | | | | |', '']
      const reply = real('block-t1653-abc-table')
      const setup = (dec: string[]) => (proj: string) => {
        ticket(proj, 'T-1653', { body: ['## options', '', '- T-1700', ''] })
        ticket(proj, 'T-1700', { type: 'decision', body: dec })
      }
      expect(slotOf(stopOn(setup(SCAFFOLD), reply))).toContain(`asks about T-1653,`)
      expect(slotOf(stopOn(setup(OPTIONS), reply))).not.toContain(SLOT)
    })
  })

  describe('a work ticket linking its decision ticket (contracts/tickets.md) has its slot', () => {
    const LINK = ['## options', '', '- T-1700', '']
    const work = (proj: string, opts: { link?: boolean; decStatus?: string; decBody?: string[] } = {}) => {
      ticket(proj, 'T-1653', { body: opts.link === false ? [] : LINK })
      ticket(proj, 'T-1700', { type: 'decision', status: opts.decStatus ?? 'open', body: opts.decBody ?? OPTIONS })
    }
    test('real block-t1653 reply: silent once T-1653 `## options` = `- T-1700` (open decision with the table); blocked without the link or with the decision closed', () => {
      const reply = real('block-t1653-abc-table')
      const n = reply.split('\n').length
      expect(slotOf(stopOn(proj => work(proj), reply))).not.toContain(SLOT)
      expect(slotOf(stopOn(proj => work(proj, { link: false }), reply))).toContain(`${SLOT} line ${n} asks about T-1653,`)
      expect(slotOf(stopOn(proj => work(proj, { decStatus: 'closed' }), reply))).toContain(`${SLOT} line ${n} asks about T-1653,`)
    })
    test('the open-asks reminder names the linked decision T-1700, not the work id; a linked decision with no table is not named through the work id', () => {
      const t = (proj: string, dec: string[]) => {
        ticket(proj, 'T-1653', { body: ['## options', '', '- T-1700', ''] })
        ticket(proj, 'T-1700', { type: 'decision', body: dec })
      }
      expect(answerRun(proj => t(proj, OPTIONS), 'T-1653 은 A 와 B 중 어느 쪽으로 할까요?', '1653-a')).toBe(openLine('T-1700'))
      // a decision ticket is named while open, whatever its table holds
      expect(answerRun(proj => t(proj, []), 'T-1653 은 A 와 B 중 어느 쪽으로 할까요?', '1653-a')).toBe('')
      expect(answerRun(proj => t(proj, []), 'T-1700 은 A 와 B 중 어느 쪽으로 할까요?', 'a')).toBe(openLine('T-1700'))
    })
  })

  describe('PostToolUse — the draft is checked once per turn', () => {
    test('a draft whose final line is a lettered ask about a ticket with no `## options` → one notice, then silent', () => {
      const home = tmpDir('qc-slot-')
      roots.push(home)
      const env = { ...ON, PRDT_HOME: home }
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1597')
      const ev = {
        session_id: 'sd', prompt_id: 'p1', hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', cwd: proj,
        transcript_path: writeTranscript(root, 'x'),
        tool_input: { command: `prdt wordlist check --lang ko - <<'EOF'\n${REPLY}\nEOF` },
      }
      const first = JSON.parse(runHook(ev, env)).hookSpecificOutput.additionalContext as string
      expect(first.startsWith(`${SLOT} line 8 asks about T-1597`)).toBe(true)
      expect(first.endsWith('Fix the draft before you send it.')).toBe(true)
      expect(runHook(ev, env)).toBe('')
    })
  })

  describe('PostToolUse — a user message after a reply that left tickets open: one neutral line, the message never read', () => {
    const answered = [...OPTIONS, '### 확인', '', '- *"a"*', '']

    test('real 「AA」 after the two-asks reply → names T-1653, T-1674 (open tables), not T-1517 / T-1670 (no table)', () => {
      const t = (proj: string) => { ticket(proj, 'T-1517'); ticket(proj, 'T-1670'); ticket(proj, 'T-1653', { body: OPTIONS }); ticket(proj, 'T-1674', { body: OPTIONS }) }
      expect(answerRun(t, real('two-waiting-bullets'), 'AA')).toBe(openLine('T-1653, T-1674'))
    })
    test('QA negatives produce the same neutral line — no letter is claimed for any ticket', () => {
      const t = (proj: string) => ticket(proj, 'T-1560', { body: OPTIONS })
      const prev = 'T-1560 은 A 와 B 중 어느 쪽으로 할까요?'
      for (const msg of ['DB 먼저 확인해줘', 'C 는 왜 안돼?', 'CD 파이프라인 어떻게 돼?', '1560 a 말고 b', 'a']) {
        expect(answerRun(t, prev, msg)).toBe(openLine('T-1560'))
      }
    })
    test('an open decision ticket the reply named → named; closed, answered, or a work ticket with no table → silent', () => {
      expect(answerRun(proj => ticket(proj, 'T-1700', { type: 'decision' }), '결정은 T-1700 에 있어요.', '좋아')).toBe(openLine('T-1700'))
      expect(answerRun(proj => ticket(proj, 'T-1700', { type: 'decision', status: 'done' }), 'T-1700 정리했어요.', '좋아')).toBe('')
      expect(answerRun(proj => ticket(proj, 'T-1560', { body: answered }), 'T-1560 정리했어요.', '좋아')).toBe('')
      expect(answerRun(proj => ticket(proj, 'T-1560'), 'T-1560 진행할까요?', '좋아')).toBe('')
      expect(answerRun(proj => ticket(proj, 'T-1560', { body: OPTIONS }), '어느 쪽이 좋을까요?', 'a')).toBe('')
    })
    test('once per user message: the first PO Bash call only; a new message re-checks, and a ticket no longer open drops out', () => {
      const home = tmpDir('qc-ans-')
      roots.push(home)
      const env = { ...ON, PRDT_HOME: home }
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1560', { body: OPTIONS })
      const tp = turnTranscript(root, 'T-1560 은 A 와 B 중 어느 쪽으로 할까요?', 'a')
      const call = (prompt_id: string) => postOut(runHook(plainBash(proj, tp, prompt_id), env))
      expect(call('u1')).toBe(openLine('T-1560'))
      expect(call('u1')).toBe('')
      expect(call('u2')).toBe(openLine('T-1560'))
      ticket(proj, 'T-1560', { body: answered })
      expect(call('u3')).toBe('')
      // no prompt id → no reminder (the shell cannot tell a new message cheaply)
      expect(postOut(runHook({ ...plainBash(proj, tp, 'x'), prompt_id: undefined }, env))).toBe('')
    })
    test('python starts once per user message, never on the later plain Bash calls', () => {
      const bin = tmpDir('qc-nopy-')
      roots.push(bin)
      const marker = path.join(bin, 'py-started')
      fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/bash\necho x >> "${marker}"\nexec ${execFileSync('which', ['python3'], { encoding: 'utf8' }).trim()} "$@"\n`, { mode: 0o755 })
      const home = tmpDir('qc-pre-')
      roots.push(home)
      const env = { ...ON, PRDT_HOME: home, PATH: `${bin}:${ON.PATH}` }
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1560', { body: OPTIONS })
      const starts = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').split('\n').filter(Boolean).length : 0)
      const tp = turnTranscript(root, 'T-1560 은 A 와 B 중 어느 쪽으로 할까요?', 'a')
      expect(postOut(runHook(plainBash(proj, tp, 'q1'), env))).toBe(openLine('T-1560'))
      for (let k = 0; k < 3; k++) expect(runHook(plainBash(proj, tp, 'q1'), env)).toBe('')
      expect(starts()).toBe(1)
      expect(postOut(runHook(plainBash(proj, tp, 'q2'), env))).toBe(openLine('T-1560'))
      expect(runHook(plainBash(proj, tp, 'q2'), env)).toBe('')
      expect(starts()).toBe(2)
    })
    describe('only a human prompt gets the reminder (record shapes of a real transcript)', () => {
      const HUMAN = { origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human' }
      const KINDS: Record<string, Record<string, unknown>> = {
        'task-notification': { origin: { kind: 'task-notification', producer: 'session-task', runId: 'r1' }, promptSource: 'system', turnOrigin: 'task_notification' },
        'peer message': { isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/cc-socks/1.sock', name: 'bot-a3' }, promptSource: 'system', turnOrigin: 'peer' },
        'local-command caveat': { isMeta: true, rowSource: 'harness' },
      }
      const lastPromptAs = (root: string, extra: Record<string, unknown>, text: string) => {
        const p = path.join(root, 'kind.jsonl')
        const ts = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()
        const recs = [
          { type: 'user', isSidechain: false, timestamp: ts(900_000), message: { role: 'user', content: 'start' } },
          { type: 'assistant', isSidechain: false, timestamp: ts(800_000), message: { content: [{ type: 'text', text: 'T-1560 은 A 와 B 중 어느 쪽으로 할까요?' }] } },
          { type: 'user', isSidechain: false, timestamp: ts(60_000), message: { role: 'user', content: text }, ...extra },
          { type: 'assistant', isSidechain: false, timestamp: ts(50_000), message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } },
          { type: 'user', isSidechain: false, timestamp: ts(40_000), message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } },
        ]
        fs.writeFileSync(p, recs.map(r => JSON.stringify(r)).join('\n') + '\n')
        return p
      }
      const withPyMarker = () => {
        const bin = tmpDir('qc-nopy-')
        roots.push(bin)
        const marker = path.join(bin, 'py-started')
        fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/bash\necho x >> "${marker}"\nexec ${execFileSync('which', ['python3'], { encoding: 'utf8' }).trim()} "$@"\n`, { mode: 0o755 })
        const home = tmpDir('qc-kind-')
        roots.push(home)
        return { marker, env: { ...ON, PRDT_HOME: home, PATH: `${bin}:${ON.PATH}` } }
      }
      for (const [kind, extra] of Object.entries(KINDS)) {
        test(`${kind} → no reminder, python never starts`, () => {
          const { marker, env } = withPyMarker()
          const { root, proj } = makeProject({})
          ticket(proj, 'T-1560', { body: OPTIONS })
          const tp = lastPromptAs(root, extra, kind === 'task-notification' ? '<task-notification>\n<task-id>b1</task-id>\n</task-notification>' : 'Another Claude session sent a message:\nhi')
          expect(runHook(plainBash(proj, tp, 'k1'), env)).toBe('')
          expect(fs.existsSync(marker)).toBe(false)
        })
      }
      test('a typed human prompt (origin human, or an older record with no origin) → the reminder', () => {
        for (const extra of [HUMAN, {}]) {
          const { marker, env } = withPyMarker()
          const { root, proj } = makeProject({})
          ticket(proj, 'T-1560', { body: OPTIONS })
          expect(postOut(runHook(plainBash(proj, lastPromptAs(root, extra, 'a'), 'k2'), env))).toBe(openLine('T-1560'))
          expect(fs.existsSync(marker)).toBe(true)
        }
      })
      test('the python body alone also skips a non-human latest prompt (a tail the shell could not read)', () => {
        const { root, proj } = makeProject({})
        ticket(proj, 'T-1560', { body: OPTIONS })
        const tp = lastPromptAs(root, KINDS['peer message'], 'Another Claude session sent a message:\nhi')
        const big = fs.readFileSync(tp, 'utf8') + JSON.stringify({ type: 'assistant', isSidechain: false, message: { content: [{ type: 'text', text: 'x'.repeat(70_000) }] } }) + '\n'
        fs.writeFileSync(tp, big)
        expect(runHook(plainBash(proj, tp, 'k3'), { ...ON, PRDT_HOME: tmpDir('qc-k3-') })).toBe('')
      })
    })
    test('a non-PO event → silent', () => {
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1560', { body: OPTIONS })
      const ev = { ...plainBash(proj, turnTranscript(root, 'T-1560 질문', '1560-a'), 'n1'), agent_type: undefined }
      expect(runHook(ev, { ...ON, PRDT_HOME: tmpDir('qc-n-') })).toBe('')
    })
  })

  describe('replay — 2026-11-18, T-1493 3차 and T-1560 1차 답', () => {
    // T-1493: the PO asked its 3차 fork in chat (an A/B table, a one-letter recommend-led ask) with no `## options` → Stop
    // blocks, naming T-1493. T-1560: the user answered 「1560-a」 in chat, the PO logged it under `log` only
    // → the next message's first PO Bash call names T-1560 as still open until `### 확인` holds it; then the waiting list drops it.
    test('T-1493 3차 → the slot block; T-1560 1차 답 → the reminder, then the waiting list is right', () => {
      const home = tmpDir('qc-replay-')
      roots.push(home)
      const env = { ...ON, PRDT_HOME: home }
      const { root, proj } = makeProject({})
      ticket(proj, 'T-1493', { body: [] })
      ticket(proj, 'T-1560', { body: OPTIONS })
      // the PO's real 11-18 reply (an A/B table, then 「T-1493 재측정은 A로 할까요?」), verbatim
      const ask = fs.readFileSync(path.join(FIXTURES, 't1598-2026-11-18', 't1493-remeasure.md'), 'utf8').replace(/\n$/, '')
      const block = JSON.parse(runHook({ session_id: 'sr', hook_event_name: 'Stop', agent_type: 'prdt-po', stop_hook_active: false, cwd: proj,
        transcript_path: writeTranscript(root, 'x'), last_assistant_message: ask }, env))
      expect(block.reason).toContain('asks about T-1493')
      const tp = path.join(root, 'replay.jsonl')
      const at = (ms: number) => new Date(Date.now() - ms).toISOString()
      fs.writeFileSync(tp, [
        { type: 'assistant', isSidechain: false, timestamp: at(300_000), message: { content: [{ type: 'text', text: '1차 갈림은 T-1560 에 올렸어요.' }] } },
        { type: 'user', isSidechain: false, timestamp: at(60_000), message: { role: 'user', content: '1560-a' } },
      ].map(r => JSON.stringify(r)).join('\n') + '\n')
      const post = (prompt_id: string) => runHook({ session_id: 'sr', prompt_id, hook_event_name: 'PostToolUse', agent_type: 'prdt-po', tool_name: 'Bash', cwd: proj,
        transcript_path: tp, tool_input: { command: "prdt wordlist check --lang ko - <<'EOF'\n정리했어요.\nEOF" } }, env)
      expect(JSON.parse(post('r1')).hookSpecificOutput.additionalContext).toBe(openLine('T-1560'))
      ticket(proj, 'T-1560', { body: [...OPTIONS, '### 확인', '', '- *"1560-a"*', ''] })
      expect(post('r2')).toBe('')
      const waits = execFileSync('python3', ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import prdt_lanes as L; print(L.ticket_body_waits_on_options(open(sys.argv[2]).read()))',
        path.join(CORE_ROOT, 'scripts'), path.join(proj, 'docs', 'tickets', 'v1.13', 'T-1560.md')], { encoding: 'utf8' }).trim()
      expect(waits).toBe('False')
    })
  })
})
