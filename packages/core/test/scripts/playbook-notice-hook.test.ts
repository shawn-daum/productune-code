/**
 * prdt-playbook-notice.sh — T-1797.
 *
 * WHY: default playbooks are named in `playbooks_run` but their bodies are not opened (T-1794:
 * implement 0/12, smoke 0/39). User decision T-1796 「c」: one PreToolUse additionalContext naming the
 * default playbook path at a developer/qa session's first write when no playbook body was opened;
 * never a deny, at most once per session.
 *
 * Every run uses a sandbox PRDT_HOME and sandbox transcripts (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT, installedMachine, hasJq } from '../helpers/install-fixture'

const HOOK = path.resolve(__dirname, '..', '..', 'scripts', 'hooks', 'prdt-playbook-notice.sh')
const MANIFEST = path.join(CORE_ROOT, 'scripts', 'hook-manifest.json')
const PY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-1'
const AID = 'a1b2c3'

let sb: string, prdtHome: string, parentTranscript: string, agentTranscript: string

function mk(): void {
  sb = fs.realpathSync(tmpDir('pb-notice-'))
  prdtHome = path.join(sb, 'prdt')
  fs.mkdirSync(prdtHome, { recursive: true })
  fs.mkdirSync(path.join(sb, 'projects', SID, 'subagents'), { recursive: true })
  parentTranscript = path.join(sb, 'projects', `${SID}.jsonl`)
  agentTranscript = path.join(sb, 'projects', SID, 'subagents', `agent-${AID}.jsonl`)
  fs.writeFileSync(parentTranscript, '')
}

function prompt(riskFlags: string[] = []): string {
  const ctx = { slug: 's', change_meta: { files: [], user_facing: false, risk_flags: riskFlags, stage: 'build' } }
  return JSON.stringify({ type: 'user', message: { role: 'user', content: `[ctx] ${JSON.stringify(ctx)}\n\ndo it` } }) + '\n'
}
function toolUse(name: string, input: Record<string, unknown>): string {
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input }] } }) + '\n'
}
function transcript(file: string, ...lines: string[]): void {
  fs.writeFileSync(file, lines.join(''))
}

interface Ev { atype?: string | null; aid?: string | null; tool: string; input: Record<string, unknown>; tp?: string }
function run(e: Ev): { out: string; ms: number } {
  const ev: Record<string, unknown> = { session_id: SID, transcript_path: e.tp ?? parentTranscript, cwd: sb }
  if (e.aid !== null) ev.agent_id = e.aid ?? AID
  if (e.atype !== null) ev.agent_type = e.atype ?? 'prdt-developer'
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: 'toolu_1' })
  const t0 = Date.now()
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', env: { ...process.env, PRDT_HOME: prdtHome } })
  const ms = Date.now() - t0
  expect(r.status).toBe(0)
  return { out: r.stdout, ms }
}
function notice(out: string): string {
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.hookEventName).toBe('PreToolUse')
  expect(j.hookSpecificOutput.permissionDecision).toBeUndefined()
  return j.hookSpecificOutput.additionalContext as string
}
const edit = { tool: 'Edit', input: { file_path: '/x/src/a.ts', old_string: 'a', new_string: 'b' } }
const pb = (p: string, n: string) => path.join(prdtHome, 'discipline', p, 'playbooks', `${n}.md`)

describe.skipIf(!PY)('T-1797 — playbook-unopened notice', () => {
  beforeEach(mk)

  test('developer: fires once before the first write naming implement.md, never denies, then stays silent', () => {
    transcript(agentTranscript, prompt(), toolUse('Read', { file_path: '/x/src/a.ts' }))
    const first = notice(run(edit).out)
    expect(first).toContain(pb('developer', 'implement'))
    expect(first).toMatch(/^\[prdt playbook\] /)
    expect(first).not.toContain('{path}')
    expect(run(edit).out).toBe('')
    expect(run({ tool: 'Write', input: { file_path: '/x/b.ts', content: 'x' } }).out).toBe('')
  })

  test('developer with risk_flags: names plan-first.md', () => {
    transcript(agentTranscript, prompt(['auth']))
    expect(notice(run(edit).out)).toContain(pb('developer', 'plan-first'))
  })

  test('developer Bash (C-054 shape): a heredoc write triggers once; read-only Bash does not; none after a playbook cat', () => {
    const d = (command: string) => run({ tool: 'Bash', input: { command } }).out
    const heredoc = "cat >> src/a.ts <<'EOF'\nexport const a = 1\nEOF\nnpm test"
    transcript(agentTranscript, prompt())
    expect(d('cat package.json && ls src | grep ts')).toBe('')
    expect(d('grep -rn foo src 2>/dev/null')).toBe('')
    expect(notice(d(heredoc))).toContain(pb('developer', 'implement'))
    expect(d(heredoc)).toBe('')
    expect(d('npm test')).toBe('')
    mk()
    transcript(agentTranscript, prompt(), toolUse('Bash', { command: 'cat /Users/u/.prdt/discipline/developer/playbooks/implement.md' }))
    expect(d(heredoc)).toBe('')
    mk()
    transcript(agentTranscript, prompt())
    expect(notice(d('npm test'))).toContain('implement.md')
  })

  test('no notice after a playbook Read, a `cat`, or a `sed -n` of one', () => {
    for (const opened of [
      toolUse('Read', { file_path: '/Users/u/.prdt/discipline/developer/playbooks/implement.md' }),
      toolUse('Bash', { command: 'cat /Users/u/.prdt/discipline/developer/playbooks/bugfix.md' }),
      toolUse('Bash', { command: "sed -n '1,40p' ~/.prdt/discipline/developer/playbooks/refactor.md" }),
    ]) {
      mk()
      transcript(agentTranscript, prompt(), opened)
      expect(run(edit).out).toBe('')
    }
  })

  test('the menu `_index.md` or another persona\'s playbook does not count as opened', () => {
    transcript(agentTranscript, prompt(),
      toolUse('Read', { file_path: '/Users/u/.prdt/discipline/developer/playbooks/_index.md' }),
      toolUse('Read', { file_path: '/Users/u/.prdt/discipline/qa/playbooks/smoke.md' }))
    expect(notice(run(edit).out)).toContain('implement.md')
  })

  test('qa: a read-only Bash is silent, the first non-read Bash gets smoke.md (grill.md with risk_flags)', () => {
    transcript(agentTranscript, prompt())
    const q = (command: string) => run({ atype: 'prdt-qa', tool: 'Bash', input: { command } }).out
    expect(q('git status && cat README.md | head -5')).toBe('')
    expect(q('ls -la 2>/dev/null')).toBe('')
    expect(notice(q('pnpm vitest run test/a.test.ts'))).toContain(pb('qa', 'smoke'))
    expect(q('echo x > out.txt')).toBe('')
    mk()
    transcript(agentTranscript, prompt(['payments']))
    expect(notice(q('echo x > out.txt'))).toContain(pb('qa', 'grill'))
  })

  test('a [ctx] line with prose after the JSON still yields its risk_flags (C-048 · C-057)', () => {
    const ctx = { slug: 's', change_meta: { risk_flags: ['data-migration'] } }
    transcript(agentTranscript, JSON.stringify({ type: 'user', message: { role: 'user',
      content: `[ctx] ${JSON.stringify(ctx)} — grill the migration, then report.\n\ndo it` } }) + '\n')
    expect(notice(run({ atype: 'prdt-qa', ...edit }).out)).toContain(pb('qa', 'grill'))
  })

  test('read-only Bash shapes from the impact grading stay silent; real writes and test runs still count', () => {
    const d = (command: string, atype = 'prdt-qa') => run({ atype, tool: 'Bash', input: { command } }).out
    transcript(agentTranscript, prompt())
    for (const c of [
      'for f in src/*.ts; do echo "== $f"; cat "$f"; done',                                  // C-047
      'ls docs/tickets; cat docs/tickets/T-1.md; prdt resource ls',                          // C-048
      "cat package.json; node -e 'console.log(require(\"./package.json\").scripts)'; npm run", // C-049
      "cat src/a.ts; grep -n 'export' src/*.ts | head -20",                                  // C-059
      "grep -E 'a|b' f.txt 2>&1 | sort | uniq -c",
      "cat <<'EOF'\nnot a > write\nEOF",
    ]) expect(d(c), c).toBe('')
    for (const c of ['echo x | tee out.txt', "sed -i '' s/a/b/ f", 'cp a b', 'mv a b', 'rm -f a',
      "git commit -m 'x'", 'npm run test', 'npm test', 'node build.js',
      "node -e 'require(\"fs\").writeFileSync(\"x\", \"1\")'", "cat > f <<'EOF'\nx\nEOF"]) {
      mk()
      transcript(agentTranscript, prompt())
      expect(notice(d(c, 'prdt-developer')), c).toContain('implement.md')
    }
  })

  test('po, designer, a non-prdt subagent and the plain main session are never notified', () => {
    transcript(agentTranscript, prompt())
    for (const atype of ['prdt-po', 'prdt-designer', 'general-purpose', null])
      expect(run({ ...edit, atype }).out).toBe('')
    expect(run({ ...edit, atype: null, aid: null }).out).toBe('')
  })

  test('`claude --agent prdt-developer` (agent_type, no agent_id): judged on its own transcript, once', () => {
    transcript(parentTranscript, prompt())
    expect(notice(run({ ...edit, aid: null }).out)).toContain('implement.md')
    expect(run({ ...edit, aid: null }).out).toBe('')
    mk()
    transcript(parentTranscript, prompt(), toolUse('Read', { file_path: '/h/.prdt/discipline/developer/playbooks/implement.md' }))
    expect(run({ ...edit, aid: null }).out).toBe('')
  })

  test('a forged agent_type inside tool_input of a main-session write never notifies', () => {
    transcript(parentTranscript, prompt())
    const out = run({ atype: null, aid: null, tool: 'Write', input: { file_path: '/x/t.json', content: '{"agent_type":"prdt-developer"}' } }).out
    expect(out).toBe('')
  })

  test('no transcript yet → silent and unmarked, so a later write still gets the notice', () => {
    expect(run(edit).out).toBe('')
    transcript(agentTranscript, prompt())
    expect(notice(run(edit).out)).toContain('implement.md')
  })

  test('cheap path latency: a non-developer/qa call and a marked session exit without python', () => {
    transcript(agentTranscript, prompt())
    run(edit) // marks
    const n = 20
    let marked = 0, other = 0
    for (let i = 0; i < n; i++) {
      marked += run(edit).ms
      other += run({ ...edit, atype: 'prdt-po' }).ms
    }
    // report, not a budget: printed for the dispatch record
    console.log(`playbook-notice cheap path: marked ${(marked / n).toFixed(1)} ms · po ${(other / n).toFixed(1)} ms (spawnSync wall, mean of ${n})`)
    expect(fs.existsSync(path.join(prdtHome, 'run', 'playbook-notice', `a-${AID}`))).toBe(true)
  })
})

describe('T-1797 — registration', () => {
  test('the manifest carries the hook once, on PreToolUse with the write matcher, its own entry', () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
    expect(m.basenames.filter((b: string) => b === 'prdt-playbook-notice.sh')).toHaveLength(1)
    const regs = m.registrations.filter((r: any) => (r.hooks ?? []).includes('prdt-playbook-notice.sh'))
    expect(regs).toEqual([{ event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: ['prdt-playbook-notice.sh'] }])
  })

  test('the catalog carries the notice in en and ko with {path}', () => {
    const c = JSON.parse(fs.readFileSync(path.join(CORE_ROOT, 'scripts', 'prdt-messages.json'), 'utf8'))
    for (const l of ['en', 'ko']) expect(c[l]['hooks.playbook-unopened.notice']).toContain('{path}')
  })

  test.skipIf(!hasJq())('install.sh mirrors it executable and registers it at the mirrored path', () => {
    const { settings, prdtHome: home } = installedMachine()
    const script = path.join(home, 'hooks', 'prdt-playbook-notice.sh')
    expect(fs.statSync(script).mode & 0o111).not.toBe(0)
    const entry = (settings.hooks?.PreToolUse ?? []).find((e: any) =>
      (e.hooks ?? []).some((h: any) => (h.command as string).includes('prdt-playbook-notice.sh')))
    expect(entry?.matcher).toBe('Edit|Write|MultiEdit|NotebookEdit|Bash')
    expect((entry.hooks[0].command as string).replace(/"/g, '')).toBe(script)
  })
})
