/**
 * prdt-moment-overrides-gate.sh — T-1801.
 *
 * WHY (case C-061): `- @ticket: <line>` was the §Slots answer for a rule about a ticket's content, but the
 * ticket moment fires after the write (PostToolUse), so the first ticket missed the rule. A PO session whose
 * override file binds lines to a write-shaped moment (ticket · docs-write) gets its first call doing that act
 * denied once, the reason carrying those lines as the moment render prints them; the retry proceeds.
 *
 * Every run uses a sandbox PRDT_HOME and project (never ~/.prdt).
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { CORE_ROOT, installedMachine, hasJq } from '../helpers/install-fixture'

const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-moment-overrides-gate.sh')
const MANIFEST = path.join(CORE_ROOT, 'scripts', 'hook-manifest.json')
const READY = spawnSync('python3', ['--version']).status === 0 && hasJq()
const SID = 'sess-1801'
const HEADER = (layer: string, m: string) => `[prdt overrides — ${layer} · po @${m}] Outranks the moment frame above;`

let sb: string, home: string, proj: string, n = 0

function mk(): void {
  sb = fs.realpathSync(tmpDir('mo-gate-'))
  home = path.join(sb, 'prdt')
  fs.mkdirSync(home, { recursive: true })
  fs.cpSync(path.join(CORE_ROOT, 'discipline'), path.join(home, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(home, 'doctrine.md'))
  proj = path.join(sb, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
}
function put(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
const machine = (persona = 'po') => path.join(home, 'overrides', `${persona}.md`)
const project = (persona = 'po') => path.join(proj, '.prdt', 'overrides', `${persona}.md`)

interface Ev { atype?: string | null; aid?: string; tool: string; input: Record<string, unknown> }
function run(e: Ev): { out: string; ms: number } {
  const ev: Record<string, unknown> = { session_id: SID, transcript_path: path.join(sb, 't.jsonl'), cwd: proj }
  if (e.aid) ev.agent_id = e.aid
  if (e.atype !== null) ev.agent_type = e.atype ?? 'prdt-po'
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: `toolu_${++n}` })
  const t0 = process.hrtime.bigint()
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', cwd: proj, env: { ...process.env, PRDT_HOME: home } })
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  expect(r.status).toBe(0)
  return { out: r.stdout, ms }
}
function deny(out: string): string {
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.hookEventName).toBe('PreToolUse')
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  return j.hookSpecificOutput.permissionDecisionReason as string
}
const ticketWrite = () => ({ tool: 'Write', input: { file_path: path.join(proj, 'docs', 'p', 'tickets', 'v1.0', 'T-1.md'), content: '---\nid: T-1\n---\n' } })
const docWrite = () => ({ tool: 'Write', input: { file_path: path.join(proj, 'docs', 'p', 'artifacts', 'v1.0', 'a.md'), content: 'x' } })
const bash = (command: string) => ({ tool: 'Bash', input: { command } })

const PO_MACHINE = `# PO overrides — this machine.
- plain machine rule
- @ticket: TICKET-LINE a save-feature ticket names the storage key
  continuation under the ticket line
- @docs-write: DOCS-LINE artifacts name their case
- @reply: REPLY-LINE one thing per turn
`

describe.skipIf(!READY)('T-1801 — moment override lines before the first write', () => {
  beforeEach(mk)

  test('ticket: the first ticket Write is denied once with only the @ticket lines; the retry passes', () => {
    put(machine(), PO_MACHINE)
    const r = deny(run(ticketWrite()).out)
    expect(r.split('\n')[0]).toMatch(/^\[prdt moment ticket\] /)
    expect(r).toContain(HEADER('machine', 'ticket'))
    expect(r).toContain('| - TICKET-LINE a save-feature ticket names the storage key')
    expect(r).toContain('|   continuation under the ticket line')
    for (const other of ['plain machine rule', 'DOCS-LINE', 'REPLY-LINE', '{moment}']) expect(r).not.toContain(other)
    // byte-identical to what the moment render prints for those lines
    const block = spawnSync('bash', [path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-overrides-inject.sh'), '--moment', 'ticket', '--persona', 'po'],
      { encoding: 'utf8', env: { ...process.env, PRDT_HOME: home } }).stdout.trimEnd()
    expect(r.split('\n').slice(1).join('\n')).toBe(block)
    expect(run(ticketWrite()).out).toBe('')
    expect(run(bash('prdt tickets new --type impl --slug x')).out).toBe('')
    expect(fs.existsSync(path.join(home, 'run', 'moment-overrides', `s-${SID}.ticket`))).toBe(true)
  })

  test('ticket via Bash: `prdt tickets new|fmt|options|carry` and a redirect into a ticket deny once; reads and --check do not', () => {
    put(machine(), PO_MACHINE)
    for (const c of ['prdt tickets', 'prdt tickets fmt T-1 --check', 'prdt tickets prior T-1', 'cat docs/p/tickets/v1.0/T-1.md',
      'grep -n status docs/p/tickets/v1.0/*.md 2>/dev/null', 'prdt tickets new --help', 'git log -- docs/p/tickets/v1.0/T-1.md'])
      expect(run(bash(c)).out, c).toBe('')
    for (const c of ['prdt tickets new --type impl --slug save-key', 'prdt tickets fmt T-1', 'prdt tickets options T-1',
      'prdt tickets carry T-1 --when intake', "cat >> docs/p/tickets/v1.0/T-1.md <<'EOF'\n- x\nEOF",
      "sed -i '' 's/a/b/' docs/p/tickets/v1.0/T-1.md"]) {
      mk(); put(machine(), PO_MACHINE)
      expect(deny(run(bash(c)).out), c).toContain('| - TICKET-LINE')
      expect(run(bash(c)).out, c).toBe('')
    }
  })

  test('docs-write: the first Write under docs/ (tickets excluded) carries the @docs-write lines; the two moments are independent', () => {
    put(machine(), PO_MACHINE)
    const d = deny(run(docWrite()).out)
    expect(d).toContain(HEADER('machine', 'docs-write'))
    expect(d).toContain('| - DOCS-LINE')
    expect(d).not.toContain('TICKET-LINE')
    expect(run(docWrite()).out).toBe('')
    expect(deny(run(ticketWrite()).out)).toContain('TICKET-LINE')
    expect(run(ticketWrite()).out).toBe('')
  })

  test('project layer: its @ticket lines ride the same deny under the project header, machine block first', () => {
    put(machine(), PO_MACHINE)
    put(project(), '# project\n- project plain\n- @ticket: PROJECT-TICKET-LINE\n')
    const r = deny(run(ticketWrite()).out)
    expect(r).toContain(HEADER('project', 'ticket'))
    expect(r).toContain('| - PROJECT-TICKET-LINE')
    expect(r.indexOf('TICKET-LINE a save')).toBeLessThan(r.indexOf('PROJECT-TICKET-LINE'))
    expect(r).not.toContain('project plain')
    mk()
    put(project(), '- @ticket: ONLY-PROJECT\n')
    expect(deny(run(ticketWrite()).out)).toContain('| - ONLY-PROJECT')
  })

  test('no lines for the moment: no deny anywhere, no marker (other moments\' lines, prose mentions, other personas)', () => {
    const shapes = [ticketWrite(), docWrite(), bash('prdt tickets new --type impl --slug x'), bash('npm test'),
      { tool: 'Edit', input: { file_path: path.join(proj, 'src', 'a.ts'), old_string: 'a', new_string: 'b' } }]
    for (const body of [null, '# po\n- plain only\n', '- @reply: REPLY-LINE\n- @stage: STAGE-LINE\n',
      '- a rule naming @ticket: in prose is not a mark\n']) {
      mk()
      if (body !== null) { put(machine(), body); put(project(), body) }
      for (const s of shapes) expect(run(s).out, `${body} ${JSON.stringify(s)}`).toBe('')
      expect(fs.existsSync(path.join(home, 'run', 'moment-overrides'))).toBe(false)
    }
    // a worker's own @ticket lines (its file, its session) never deny: the ticket moment is the PO's
    mk()
    for (const p of ['developer', 'designer', 'qa']) put(machine(p), '- @ticket: WORKER-LINE\n')
    put(machine(), '- @ticket: PO-LINE\n')
    for (const atype of ['prdt-developer', 'prdt-designer', 'prdt-qa', 'general-purpose', null])
      expect(run({ ...ticketWrite(), atype, aid: 'a1' }).out, String(atype)).toBe('')
  })

  test('a forged agent_type inside tool_input of a main-session write never denies', () => {
    put(machine(), PO_MACHINE)
    const out = run({ atype: null, tool: 'Write', input: { file_path: path.join(proj, 'docs', 'p', 'tickets', 'T-1.md'), content: '"agent_type":"prdt-po"' } }).out
    expect(out).toBe('')
  })

  test('a subagent PO (agent_id) is keyed by its own id: each PO session gets its own one deny', () => {
    put(machine(), PO_MACHINE)
    expect(deny(run({ ...ticketWrite(), aid: 'po-a' }).out)).toContain('TICKET-LINE')
    expect(run({ ...ticketWrite(), aid: 'po-a' }).out).toBe('')
    expect(deny(run({ ...ticketWrite(), aid: 'po-b' }).out)).toContain('TICKET-LINE')
  })

  test('cost: bytes of the deny, and latency of a call with no such lines (report, not a budget)', () => {
    const N = 20
    const mean = (f: () => number) => { let s = 0; for (let i = 0; i < N; i++) s += f(); return s / N }
    put(machine(), '# po\n- plain only\n')
    const noLinesDoc = mean(() => run(docWrite()).ms)
    const noLinesBash = mean(() => run(bash('prdt tickets new --type impl --slug x')).ms)
    const otherBash = mean(() => run(bash('npm test')).ms)
    const worker = mean(() => run({ ...ticketWrite(), atype: 'prdt-developer', aid: 'a1' }).ms)
    put(machine(), PO_MACHINE)
    const first = run(ticketWrite())
    const bytes = Buffer.byteLength(deny(first.out), 'utf8')
    const marked = mean(() => run(ticketWrite()).ms)
    // empty-hook baseline: bash startup alone, same spawn path
    const base = mean(() => { const t0 = process.hrtime.bigint(); spawnSync('bash', ['-c', 'exit 0'], { input: '{}' }); return Number(process.hrtime.bigint() - t0) / 1e6 })
    console.log(`moment-overrides-gate: deny ${bytes} B (once per moment per session, only with lines) · first-deny call ${first.ms.toFixed(0)} ms · ` +
      `no-lines PO doc write ${noLinesDoc.toFixed(1)} ms · no-lines PO tickets Bash ${noLinesBash.toFixed(1)} ms · PO other Bash ${otherBash.toFixed(1)} ms · ` +
      `worker write ${worker.toFixed(1)} ms · marked ${marked.toFixed(1)} ms · bare bash ${base.toFixed(1)} ms (spawnSync wall, mean of ${N})`)
    expect(bytes).toBeGreaterThan(0)
  })
})

describe('T-1801 — registration', () => {
  test('the manifest carries the hook once, on PreToolUse with the write matcher, its own entry', () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
    expect(m.basenames.filter((b: string) => b === 'prdt-moment-overrides-gate.sh')).toHaveLength(1)
    const regs = m.registrations.filter((r: any) => (r.hooks ?? []).includes('prdt-moment-overrides-gate.sh'))
    expect(regs).toEqual([{ event: 'PreToolUse', matcher: 'Write|Edit|MultiEdit|Bash', hooks: ['prdt-moment-overrides-gate.sh'] }])
  })

  test('the catalog carries the lead line in en and ko with {moment}', () => {
    const c = JSON.parse(fs.readFileSync(path.join(CORE_ROOT, 'scripts', 'prdt-messages.json'), 'utf8'))
    for (const l of ['en', 'ko']) expect(c[l]['hooks.moment-overrides.deny']).toContain('{moment}')
  })

  test.skipIf(!hasJq())('install.sh mirrors it executable and registers it at the mirrored path', () => {
    const { settings, prdtHome: h } = installedMachine()
    const script = path.join(h, 'hooks', 'prdt-moment-overrides-gate.sh')
    expect(fs.statSync(script).mode & 0o111).not.toBe(0)
    const entry = (settings.hooks?.PreToolUse ?? []).find((e: any) =>
      (e.hooks ?? []).some((x: any) => (x.command as string).includes('prdt-moment-overrides-gate.sh')))
    expect(entry?.matcher).toBe('Write|Edit|MultiEdit|Bash')
    expect((entry.hooks[0].command as string).replace(/"/g, '')).toBe(script)
  })
})
