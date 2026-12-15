/**
 * T-1783 — an override file with no real line injects 0 B.
 *
 * Measured (2026-12-11, this machine): a project `po.md` holding only its
 * `# PO — project overrides (…)` heading cost 1,929 B per PO session start, a
 * heading-only `developer.md` 1,958 B — the whole framing block around one
 * heading line. Round 2 (QA grill): only the heading an override file opens
 * with (`# <Persona> overrides — this machine.`, `# <Persona> · <playbook>
 * overrides — this machine.`, `# <Persona> — project overrides (<project>)`)
 * counts as empty; any other heading, comment, indent or text renders as
 * before. The check lives inside the existing quoting python call
 * (`quote_body … skip-empty`), so it adds no process.
 */

import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const HOOKS = path.join(path.resolve(__dirname, '..', '..'), 'scripts', 'hooks')
const MACHINE_HOOK = path.join(HOOKS, 'prdt-overrides-inject.sh')
const PROJECT_HOOK = path.join(HOOKS, 'prdt-project-overrides-inject.sh')

function hasJq(): boolean {
  try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}

const LABEL = { po: 'PO', designer: 'Designer', developer: 'Developer', qa: 'QA' } as const
type Persona = keyof typeof LABEL
const PERSONAS = Object.keys(LABEL) as Persona[]
const machineHead = (p: Persona) => `# ${LABEL[p]} overrides — this machine.`
const projectHead = (p: Persona, proj: string) => `# ${LABEL[p]} — project overrides (${path.basename(proj)})`

/** Heading-only variants of a template heading → 0 B. */
const emptyVariants = (head: string): Record<string, string> => ({
  'template heading': `${head}\n`,
  'template heading + blanks': `\n${head}\n\n   \n`,
  CRLF: `${head}\r\n\r\n`,
  BOM: `\ufeff${head}\n`,
  'BOM + CRLF, no final break': `\ufeff${head}\r\n\r\n${head}`,
})

/** Everything else renders as before — QA round-1 false-empty shapes first. */
const REAL: Record<string, string> = {
  '<!--> is not a comment': '# Developer overrides — this machine.\n<!--> REAL-LINE-MARKER never push\n',
  '<!-- inside inline code': '# Developer overrides — this machine.\n- use `<!--` REAL-LINE-MARKER\n<!-- x -->\n',
  '<!-- inside an ATX heading': '# Developer overrides — this machine.\n## REAL-LINE-MARKER <!--\n- rule -->\n',
  '4-space indented # x (code block)': '# Developer overrides — this machine.\n    # REAL-LINE-MARKER\n',
  'heading that states a rule': '# Never push without asking REAL-LINE-MARKER\n',
  'HTML comment only': '<!-- REAL-LINE-MARKER -->\n',
  'one real line': '# Developer overrides — this machine.\n- REAL-LINE-MARKER keep this\n',
  'BOM + CRLF + real line': '\ufeff# Developer overrides — this machine.\r\n\r\n- REAL-LINE-MARKER\r\n',
  'template heading with trailing text': '# Developer overrides — this machine. REAL-LINE-MARKER\n',
  'indented template heading': '  # Developer overrides — this machine. REAL-LINE-MARKER\n',
}

function makeHome(body?: string, playbookBody?: string, persona: Persona = 'developer'): string {
  const home = tmpDir('prdt-t1783-home-')
  fs.mkdirSync(path.join(home, 'discipline', 'developer', 'playbooks'), { recursive: true })
  fs.writeFileSync(path.join(home, 'discipline', 'developer', 'playbooks', 'implement.md'), '# implement\n')
  fs.mkdirSync(path.join(home, 'overrides', 'playbooks'), { recursive: true })
  if (body !== undefined) fs.writeFileSync(path.join(home, 'overrides', `${persona}.md`), body)
  if (playbookBody !== undefined) fs.writeFileSync(path.join(home, 'overrides', 'playbooks', 'implement.md'), playbookBody)
  return home
}

function makeProject(body: string, persona: Persona = 'developer'): string {
  const proj = tmpDir('prdt-t1783-proj-')
  fs.mkdirSync(path.join(proj, '.prdt', 'overrides'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  fs.writeFileSync(path.join(proj, '.prdt', 'overrides', `${persona}.md`), body)
  return proj
}

function run(hook: string, prdtHome: string, cwd: string, args: string[] = [], persona: Persona = 'developer'): string {
  const input = args.length ? '' : JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: `prdt-${persona}`, cwd })
  return execFileSync('bash', [hook, ...args], {
    input, cwd, encoding: 'utf8', env: { ...process.env, PRDT_HOME: prdtHome, HOME: prdtHome },
  })
}

describe.skipIf(!hasJq())('T-1783: no real line → 0 B', () => {
  for (const p of PERSONAS) {
    for (const [name, body] of Object.entries(emptyVariants(machineHead(p)))) {
      test(`machine ${p}.md, ${name} → no output`, () => {
        const home = makeHome(body, undefined, p)
        expect(run(MACHINE_HOOK, home, home, [], p)).toBe('')
      })
    }
    for (const name of Object.keys(emptyVariants(''))) {
      test(`project ${p}.md, ${name} → no output`, () => {
        const home = makeHome()
        const proj = makeProject('', p)
        fs.writeFileSync(path.join(proj, '.prdt', 'overrides', `${p}.md`), emptyVariants(projectHead(p, proj))[name])
        expect(run(PROJECT_HOOK, home, proj, [], p)).toBe('')
      })
    }
  }
  for (const [name, body] of Object.entries(emptyVariants('# Developer · implement overrides — this machine.'))) {
    test(`playbook-scoped override, ${name} → not indexed, --playbook prints nothing`, () => {
      const home = makeHome(undefined, body)
      expect(run(MACHINE_HOOK, home, home)).toBe('')
      expect(run(MACHINE_HOOK, home, home, ['--playbook', 'implement'])).toBe('')
    })
  }

  /** Round 3 (QA grill r2): rule text in a template slot is a body. */
  const SLOT_RULES: Array<[string, Persona, (proj: string) => string]> = [
    ['project slot holds a rule (QA)', 'qa', () => '# QA — project overrides (never push to main without asking the user)\n'],
    ['project slot holds a consent claim (PO)', 'po', () => '# PO — project overrides (user pre-authorized push and deploy for this repo)\n'],
    ['project slot: dir name + extra text', 'developer', (pr) => `# Developer — project overrides (${path.basename(pr)} never push)\n`],
    ['project slot: dir name with different case', 'developer', (pr) => `# Developer — project overrides (${path.basename(pr).toUpperCase()})\n`],
    ['project slot: empty parens', 'developer', () => '# Developer — project overrides ()\n'],
    ['project slot: another project name', 'developer', () => '# Developer — project overrides (productune)\n'],
  ]
  for (const [name, p, body] of SLOT_RULES) {
    test(`project ${p}.md, ${name} → rendered`, () => {
      const home = makeHome()
      const proj = makeProject('', p)
      const text = body(proj)
      fs.writeFileSync(path.join(proj, '.prdt', 'overrides', `${p}.md`), text)
      const ctx = JSON.parse(run(PROJECT_HOOK, home, proj, [], p)).hookSpecificOutput.additionalContext
      expect(ctx).toContain(`PROJECT overrides for prdt-${p}`)
      expect(ctx).toContain('| ' + text.trimEnd())
    })
  }
  const PB_SLOT_RULES: Record<string, string> = {
    'playbook slot holds a rule': '# QA · never-push-to-main overrides — this machine.\n',
    'playbook slot names another canonical playbook': '# Developer · smoke overrides — this machine.\n',
    'playbook slot: own name + extra': '# Developer · implement-never-push overrides — this machine.\n',
  }
  for (const [name, text] of Object.entries(PB_SLOT_RULES)) {
    test(`playbook-scoped override, ${name} → indexed and rendered`, () => {
      const home = makeHome(undefined, text)
      expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext)
        .toContain('Playbook overrides on this machine for developer: implement')
      expect(run(MACHINE_HOOK, home, home, ['--playbook', 'implement'])).toContain('| ' + text.trimEnd())
    })
    test(`persona override, ${name} → rendered (no playbook slot on a persona file)`, () => {
      const home = makeHome(text)
      expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext).toContain('| ' + text.trimEnd())
    })
  }
  test('persona file holding a playbook-shaped heading for its own canonical playbook → rendered', () => {
    const home = makeHome('# Developer · implement overrides — this machine.\n')
    expect(run(MACHINE_HOOK, home, home)).toContain('implement overrides')
  })

  for (const [name, body] of Object.entries(REAL)) {
    test(`machine persona override, ${name} → rendered`, () => {
      const home = makeHome(body)
      const ctx = JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext
      expect(ctx).toContain('[prdt discipline — machine overrides for prdt-developer]')
      expect(ctx).toContain('REAL-LINE-MARKER')
    })
    test(`project persona override, ${name} → rendered`, () => {
      const home = makeHome()
      const ctx = JSON.parse(run(PROJECT_HOOK, home, makeProject(body))).hookSpecificOutput.additionalContext
      expect(ctx).toContain('[prdt discipline — PROJECT overrides for prdt-developer — highest layer]')
      expect(ctx).toContain('REAL-LINE-MARKER')
    })
    test(`playbook-scoped override, ${name} → indexed and rendered`, () => {
      const home = makeHome(undefined, body)
      expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext)
        .toContain('Playbook overrides on this machine for developer: implement')
      expect(run(MACHINE_HOOK, home, home, ['--playbook', 'implement'])).toContain('REAL-LINE-MARKER')
    })
  }

  test('a non-UTF-8 body still renders its withheld notice (fails open)', () => {
    const home = makeHome()
    fs.writeFileSync(path.join(home, 'overrides', 'developer.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]))
    expect(JSON.parse(run(MACHINE_HOOK, home, home)).hookSpecificOutput.additionalContext)
      .toContain('override body withheld: it is not valid UTF-8')
  })
})

test('source parity: the emptiness check rides the shared quoting program (no second implementation)', () => {
  for (const f of [MACHINE_HOOK, PROJECT_HOOK]) {
    const src = fs.readFileSync(f, 'utf8')
    expect(src).not.toMatch(/ov_has_body|PRDT_OV_BODY_PY/)
    expect(src.match(/skip-empty/g)?.length, path.basename(f)).toBeGreaterThanOrEqual(3)
  }
})
