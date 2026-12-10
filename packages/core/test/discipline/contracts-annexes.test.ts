/**
 * Hot→cold split of the discipline (T-586 slice 1).
 *
 * contracts.md sat at 80/80 lines and po/habit.md at 64/64 with three
 * amendments queued against them. Instead of folding more text into at-cap
 * lines (the failure T-578 measured: a rule living where nothing checks it,
 * drifting into four texts), clauses a persona needs only once it is already
 * doing one specific thing moved VERBATIM into load-on-demand documents:
 *
 *   - `discipline/contracts/<name>.md` annexes — shared contracts text, the way
 *     playbook bodies already load (Bash cat, pointer in the hot text, never
 *     injected);
 *   - two PO playbooks (`define-entry`, `dispatch-failure`) — PO-only procedure,
 *     reached the way every PO playbook is reached: the habit names it.
 *
 * What this pins:
 *   1. every `contracts/<name>.md` pointer written into hot text resolves, and
 *      every annex is pointed at from contracts.md itself (an unreachable cold
 *      clause has lost its binding force — acceptance 3);
 *   2. each moved clause is verbatim in its cold home and GONE from the hot text
 *      (no dual text — acceptance 6);
 *   3. what a persona needs before it can act stayed hot;
 *   4. the delivery plan of THIS tree (the hook's own `--plan`, never a
 *      re-implementation of the split) fits the registered slots.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { pin, pinAbsent } from '../helpers/pin'
import { scratchCwd } from '../helpers/scratch-cwd'
import { tmpDir } from '../helpers/tmp-dir'

// T-1632: hook-event / subprocess cwd — a small dir, never TMPDIR itself (T-1631).
const SCRATCH_CWD = scratchCwd()

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const DISC = path.join(CORE_ROOT, 'discipline')
const SESSION_HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-session-start.sh')
const read = (p: string) => fs.readFileSync(p, 'utf8')

const CONTRACTS = read(path.join(DISC, 'contracts.md'))
const HABITS = Object.fromEntries(
  (['po', 'developer', 'qa', 'designer'] as const).map((p) => [p, read(path.join(DISC, p, 'habit.md'))]),
) as Record<'po' | 'developer' | 'qa' | 'designer', string>
const ANNEX_DIR = path.join(DISC, 'contracts')
// T-613: this list used to be five hardcoded names and read "exactly the five
// annexes" while the tree carried seven — a pin that fails on a LEGAL addition
// says nothing about what to fix. The list is read from disk instead, and the
// property that hardcoding was protecting (no annex the hot text never names,
// no name the hot text points at without a file) is asserted as a set equality
// below. Adding an annex without registering it in contracts.md still fails.
const ANNEXES: readonly string[] = fs
  .readdirSync(ANNEX_DIR)
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.replace(/\.md$/, ''))
  .sort()
const annex = (n: string) => read(path.join(ANNEX_DIR, `${n}.md`))
const POINTER_RE = /`contracts\/([a-z-]+)\.md`/g
// T-1413 (3f411fa0): clauses moved from contracts.md and po/habit.md into
// `discipline/moments/<m>.md` — the frame a hook renders at the moment the act
// happens (its `hot_for` sections ride the session start instead). A pin
// follows its rule there; an annex pointed at only from a moment is reachable.
const MOMENT_DIR = path.join(DISC, 'moments')
const MOMENTS = Object.fromEntries(
  fs.readdirSync(MOMENT_DIR).filter((f) => f.endsWith('.md')).map((f) => [f.replace(/\.md$/, ''), read(path.join(MOMENT_DIR, f))]),
) as Record<string, string>
const moment = (m: string) => MOMENTS[m] ?? ''
const POINTING_TEXT = [CONTRACTS, ...Object.values(MOMENTS)].join('\n')

describe('contracts annexes — every pointer resolves, every annex is pointed at', () => {
  test('the annex dir and contracts.md + the moment files name the same set — no orphan file, no unregistered annex', () => {
    expect(ANNEXES.length).toBeGreaterThan(0)
    const registered = [...new Set([...POINTING_TEXT.matchAll(POINTER_RE)].map((m) => m[1]))].sort()
    expect(registered, 'annex files on disk vs `contracts/<name>.md` pointers in contracts.md + moments/').toEqual([...ANNEXES])
  })

  test('every `contracts/<name>.md` pointer in contracts.md and the four habits resolves to a file', () => {
    const texts = [CONTRACTS, ...Object.values(HABITS)]
    const seen = new Set<string>()
    for (const t of texts) for (const m of t.matchAll(POINTER_RE)) seen.add(m[1])
    expect(seen.size).toBeGreaterThan(0)
    for (const n of seen) expect(fs.existsSync(path.join(ANNEX_DIR, `${n}.md`)), `dead pointer contracts/${n}.md`).toBe(true)
  })

  test('every annex is reachable from contracts.md or a moment file — no orphan cold document', () => {
    for (const n of ANNEXES) expect(POINTING_TEXT, `neither contracts.md nor a moment file points at contracts/${n}.md`).toContain(`\`contracts/${n}.md\``)
  })

  test('every annex declares name / section / when frontmatter, name matching the file', () => {
    for (const n of ANNEXES) {
      const a = annex(n)
      expect(a.startsWith('---\n')).toBe(true)
      expect(a).toMatch(new RegExp(`^name: ${n}$`, 'm'))
      expect(a).toMatch(/^section: .+$/m)
      expect(a).toMatch(/^when: ".+"$/m)
    }
  })
})

// Each row: [cold home, a load-bearing substring of the moved clause]. The
// substring must be in the cold document verbatim and absent from contracts.md —
// a copy left behind is the dual text this split exists to prevent.
const MOVED: ReadonlyArray<readonly [(typeof ANNEXES)[number], string]> = [
  ['return-envelope', '`variant_matrix[]{variant,verdict}` — the last returned whenever the verified change renders conditional variants'],
  ['fixed-paths', 'Never `[[…]]` here — `prdt wiki lint` covers the wiki stores alone, so a wikilink out of that store is an unchecked dead link.'],
  ['fixed-paths', '`prdt doctor` watches the seam: orphan spec files · promotion candidates (done tickets in ≥2 version dirs, unjudged)'],
  ['fixed-paths', 'A design/token contract or build pipeline the code imports or builds from (e.g. `tokens.json` → a token build script) is code no matter the subject matter'],
  ['tickets', "Redeploys append to the version's single `ops` ticket, not new tickets."],
  ['tickets', '`deps` is the one precedence source: `prdt schedule` computes the critical path from it, and a PRD precedence row lands as a `deps` entry, never a second list — it ranks dispatches, never blocks one.'],
  ['definition-of-done', '`discipline_root()` prefers `~/.prdt/discipline` over the repo, so it binds no persona until that mirror is resynced'],
  ['git', "whether that merge lands locally or through a pull request is the REPOSITORY's policy"],
  ['git', 'The mechanical block is a per-clone pre-push hook that `prdt init` / `prdt doctor` writes into the code repo\'s own `.git/hooks`'],
  ['git', '**Remote default branch = `main`, always** (GitHub repo setting).'],
  ['git', 'Isolation (branch + worktree) only on three triggers'],
  // T-770 hot→cold split: the whole Fixed-paths table + the ticket
  // frontmatter/body rules moved off contracts.md into their annexes
  // (contracts.md now only points at them) — these five were HOT-list pins
  // before the split and are MOVED-list pins after it, the clause itself
  // never weakened.
  ['fixed-paths', 'Meta/code split test = coupling, never "is it a doc"'],
  ['tickets', '- Body = the frame: H2 = its keys in its order, nothing else'],
  ['tickets', 'an `acceptance` line changes after first dispatch'],
  ['tickets', '`feature:` names a spec file'],
  ['tickets', '- An access-control `acceptance` line (gate / hide / restrict / limit) names its exact target'],
]

describe('moved clauses are verbatim in the cold document and gone from the hot text', () => {
  for (const [home, literal] of MOVED) {
    test(`${home}: ${literal.slice(0, 48)}…`, () => {
      pin(annex(home), literal, {
        file: `discipline/contracts/${home}.md`,
        protects: 'a clause moved out of contracts.md by the hot→cold split must survive verbatim in its cold home',
      })
      pinAbsent(CONTRACTS, literal, {
        file: 'discipline/contracts.md',
        protects: 'no dual text — the hot copy was deleted when the clause moved',
      })
    })
  }
})

describe('what a persona needs before it can act stayed hot in contracts.md', () => {
  const HOT = [
    // §Return: the QA pointer that replaces the extras line (the required keys
    // get their own line-scoped test below — T-613)
    'QA live/smoke extras: `contracts/return-envelope.md`',
    // §Git: residence + hard rule + every-commit rules + the consent gate (floor)
    // (T-1413 3f411fa0 reworded the first two; the rule is the same)
    '`main` = deploy branch, reached ONLY by promoting `dev → main`',
    '- `main` direct push: never',
    '- Stage explicitly — never `git add .` / `git add -A`.',
    '- No push / promote-to-main / PR / force-push / tag push / destructive git without explicit user instruction.',
  ]
  for (const h of HOT)
    test(h.slice(0, 60), () =>
      pin(CONTRACTS, h, {
        file: 'discipline/contracts.md',
        protects: 'a persona needs this clause BEFORE it can act, so it stays in the injected hot text — moving it to an annex is the regression',
      }),
    )

  // T-1413 (3f411fa0): the read-FIRST duty, the status enum and the DoD check
  // moved from contracts.md into the `ticket` moment, whose `shared` · `done`
  // sections ride every worker session start (hot_for) and whose frame reaches
  // the PO when a ticket is written.
  test('the ticket moment carries read-FIRST, the status enum and the DoD check, hot for every worker', () => {
    const t = moment('ticket')
    for (const h of [
      'read it FIRST, before touching that feature',
      '`status` is the whole enum.',
      '- Done only with: build green · lint clean · typecheck clean · relevant tests green · acceptance verified against the ticket.',
    ])
      pin(t, h, {
        file: 'discipline/moments/ticket.md',
        protects: 'a worker needs this clause BEFORE it can act; it moved to the ticket moment whose sections ride the worker session start',
      })
    expect(t).toMatch(/^hot_for: \{shared: \[designer, developer, qa\], done: \[designer, developer, qa\]\}$/m)
  })

  // T-613: pinned as four key literals scoped to the `- Required:` LINE, not as
  // one long sentence. The property is "all four keys with their caps are still
  // required, in the hot text"; the old whole-sentence pin broke the moment
  // `persona`'s enum and `confidence`'s "a JSON number — never a word" were
  // added INSIDE it — a wording addition that strengthened the very rule the
  // pin existed to protect.
  test('§Return envelope: the Required line still names all four keys with their caps', () => {
    const line = CONTRACTS.split('\n').find((l) => l.startsWith('- Required:'))
    expect(line, 'contracts.md §Return envelope no longer opens with a `- Required:` line').toBeDefined()
    for (const key of ['`persona`', '`task`(≤80)', '`summary`(≤200, machine outcome)', '`confidence`(0..1'])
      pin(line!, key, {
        file: 'discipline/contracts.md (the `- Required:` line)',
        protects: 'the four envelope keys and their caps are machine-enforced at SubagentStop — dropping one from the hot text unbinds it',
      })
  })

  test('the floor did not move: Secrets, carve-outs, Overrides are whole sections in contracts.md', () => {
    // T-679: pinned as the heading SHAPE, not the old literal — the old pin
    // ('## Secrets — production credentials never enter agent context (EVERY
    // persona, PO included)') broke the moment §Secrets widened from
    // production-only to every credential value. The property this protects
    // is "a §Secrets heading exists, still scoped to EVERY persona, PO
    // included" — the clause after the em dash is free to reword without
    // re-breaking this test.
    expect(CONTRACTS).toMatch(/^## Secrets — .+\(EVERY persona, PO included\)$/m)
    expect(CONTRACTS).toContain('## Overrides — precedence and the non-overridable floor')
    expect(annex('runtime-writes')).toContain('- Carve-out: `~/.prdt/register` · `auto-open` · `plan-tier` · `priority-projects` · `dispatch-caps.json` · `user-lang` · `rider-stages` (keys `register.*` · `viewer.auto-open` · `plan.tier` · `priority.projects` · `dispatch.*` · `user.lang` · `rider.stages`) are PO-writable only via `prdt settings set|unset <key>`')
    // T-613: re-pinned to the current wording. T-586 added the playbook-scoped
    // override path to this carve-out; the carve-out clause is floor text, so
    // the test follows contracts.md, never the reverse. Every path the line
    // names is pinned separately — a path silently DROPPED from a carve-out is
    // the regression this guards, and a single long literal hides which one.
    for (const p of [
      '- Carve-out: `~/.prdt/overrides/<persona>.md`',
      '`~/.prdt/overrides/playbooks/<name>.md`',
      '`~/.prdt/wiki/`',
      '`~/.prdt/resource-stop.json`',
      '`~/.prdt/register` · `auto-open` · `plan-tier` · `priority-projects` · `dispatch-caps.json` · `user-lang` · `rider-stages` (keys `register.*` · `viewer.auto-open` · `plan.tier` · `priority.projects` · `dispatch.*` · `user.lang` · `rider.stages`)',
    ])
      pin(annex('runtime-writes'), p, {
        file: 'discipline/contracts/runtime-writes.md',
        protects: 'the PO-writable carve-out enumerates every writable path under the read-only runtime root; a path added or dropped changes the floor',
      })
    // T-1174/T-1173: the carve-out clauses moved to the floor annex runtime-writes,
    // which contracts §Overrides names as floor — the one annex allowed to hold them.
    for (const n of ANNEXES.filter((x) => x !== 'runtime-writes')) expect(annex(n)).not.toMatch(/Secrets|Carve-out|non-overridable/)
    expect(CONTRACTS).toContain('the read-only + carve-out clauses themselves (§Return envelope + `contracts/runtime-writes.md`)')
    // T-1439: the hook-switch limits stay visible and never read as permission
    expect(annex('runtime-writes')).toContain('Each stays tampering for every persona — a route passing is no permission')
    for (const p of ['`claude --settings \'{"disableAllHooks":true}\'`', '`~/.claude.json`', '"Always Allow"', 'the user alone answers it, no agent clicks it'])
      expect(annex('runtime-writes')).toContain(p)
  })

  // This test's job is the compression gain from T-586/T-611, not the hard cap
  // — the caps themselves are guarded elsewhere and do not depend on this test
  // (contracts ≤80: prdt-doctor-promotion-path.test.ts, prdt-doctor-feature-seam.test.ts;
  // po habit ≤64: prdt-doctor-po-habit-cap.test.ts, where doctor itself warns).
  // A `toBe(76)`/`toBe(58)` exact pin fired on every legal line-count-preserving
  // edit and had already been re-bumped three rounds running (T-586, T-611,
  // T-631) — QA named that class each time. Ceilings at what the tree now holds
  // instead: 77, not 76, because T-630 moved a voice kernel out of po/habit.md
  // into contracts §Language today, costing po habit 2 lines (58→56) and
  // contracts 1 (76→77). T-1185's approved lanes wording then added 1 line
  // to po habit (56→57); hard cap stays 64.
  test('line room stays within what T-586/T-611/T-630 compressed it to (contracts ≤77, po habit ≤57) — hard caps enforced elsewhere', () => {
    const lines = (s: string) => s.replace(/\n$/, '').split('\n').length
    expect(lines(CONTRACTS)).toBeLessThanOrEqual(77)
    expect(lines(HABITS.po)).toBeLessThanOrEqual(57)
    expect(lines(HABITS.developer)).toBeLessThanOrEqual(40)
    expect(lines(HABITS.qa)).toBeLessThanOrEqual(40)
    expect(lines(HABITS.designer)).toBeLessThanOrEqual(40)
  })
})

describe('po habit — Define entry and dispatch failure live in playbooks the habit names', () => {
  const pb = (n: string) => read(path.join(DISC, 'po', 'playbooks', `${n}.md`))
  const menu = read(path.join(DISC, 'po', 'playbooks', '_index.md'))

  // T-1413 (3f411fa0): the habit no longer names them; the moment that fires at
  // the act does — stage entry names `define-entry`, a failed return names
  // `dispatch-failure`.
  test('the moments name both playbooks (PO playbooks load only when something calls them by name)', () => {
    expect(moment('stage')).toContain('Define entry → `define-entry`; its direction fork comes BEFORE any `prd-clarity` dispatch')
    expect(moment('return')).toContain('→ `dispatch-failure`')
    expect(menu).toMatch(/^\| define-entry \| /m)
    expect(menu).toMatch(/^\| dispatch-failure \| /m)
  })

  test('define-entry carries the fork and the backlog sweep verbatim; the habit no longer does', () => {
    const p = pb('define-entry')
    for (const s of [
      '- **Define entry on a net-new version section — always, however complete the PRD/wiki/tickets already look**',
      'the direction fork comes BEFORE any `prd-clarity` dispatch — 2–3 named options, max 3',
      '- On next Define entry: unobserved outcome in the last retro → ask the user once; backlog sweep (`prdt tickets --backlog`) once',
    ]) {
      expect(p).toContain(s)
      expect(HABITS.po).not.toContain(s)
    }
  })

  test('dispatch-failure carries the re-route + quota-kill procedure; the before-dispatch probe stayed hot', () => {
    const p = pb('dispatch-failure')
    for (const s of [
      're-dispatch the SAME `[ctx]` one tier down at **max**',
      '**the walk stops at `sonnet`**',
      '**A quota kill is none of that and never lowers a tier by itself**',
      'A kill can land mid-work, so read the tree before re-dispatching',
    ]) {
      expect(p).toContain(s)
      expect(HABITS.po).not.toContain(s)
    }
    // T-1413: the probe moved to the dispatch moment (its Skill section is hot for po)
    expect(moment('dispatch')).toContain('- Floor above sonnet → `prdt preflight <model>` before spawning.')
    expect(moment('dispatch')).toMatch(/^hot_for: \{skill: \[po\]/m)
    // recognition: the return moment says what a failed dispatch looks like
    expect(moment('return')).toContain('- No valid envelope (empty stdout · first char other than `{` · tool-invocation error) or a safety refusal in place of the work → `dispatch-failure` (second opening: quota kill); you detect and start it.')
  })

  test('the release-notes rule moved to the retro playbook; patch-cycle points there, not at the habit', () => {
    const rule = 'Release notes on every version deploy (`v*` or `<product>/v*`; minor OR patch): a `## <version>` section, the tag string verbatim, in the product\'s `<codeRoot>/docs/RELEASES.md`, committed on `dev` BEFORE the `place: deploy` decision is asked'
    expect(pb('retro')).toContain(rule)
    expect(HABITS.po).not.toContain(rule)
    expect(pb('patch-cycle')).toContain('the release-notes rule applies — `retro` playbook, Rules:')
    expect(pb('patch-cycle')).not.toContain("PO habit's release-notes rule")
  })

  test('recognition-teaching rules stayed in the resident layer (fact--discipline-editing)', () => {
    // T-1413 (3f411fa0) reworded; Deploy IS ship moved to the git moment (Think
    // hot for po), the fixed starting version to the stage moment
    expect(HABITS.po).toContain('- Stage regression = decision-reversal event, not a lifecycle path.')
    expect(moment('git')).toContain('- Deploy IS ship: deploy-shaped request')
    expect(moment('git')).toMatch(/^hot_for: \{think: \[po\]\}$/m)
    expect(moment('stage')).toContain('`version` = fixed at project init')
    expect(HABITS.po).toContain('- Ship patch loop (in ship, pre-close)')
  })
})

describe('worker habits point at the annex where their own act needs it', () => {
  test('qa habit: live-verification extras pointer', () => {
    expect(HABITS.qa).toContain('Full list incl. `variant_matrix[]`: `contracts/return-envelope.md`.')
  })
  test('designer habit: spec-authoring pointer', () => {
    expect(HABITS.designer).toContain('Frontmatter edges, wikilinks and the doctor seam: `contracts/fixed-paths.md`.')
  })

  // T-613: `(vX~vY, replaced-by …)` was pinned as hot contracts text. It is not
  // hot any more and should not be: tagging a fact is something only the AUTHOR
  // of a spec file does, so the vocabulary sits where that act happens — the
  // designer habit (author) and the fixed-paths annex (the spec-authoring
  // rules). The pin moved with the rule rather than being deleted, and the
  // no-dual-text half is asserted on the contracts row it left.
  test('designer habit + fixed-paths annex carry the validity-tag vocabulary (it left the contracts row)', () => {
    for (const [where, text] of [
      ['discipline/designer/habit.md', HABITS.designer],
      ['discipline/contracts/fixed-paths.md', annex('fixed-paths')],
    ] as const)
      for (const tag of ['`(vX~)`', '`(vX~vY, replaced-by …)`'])
        pin(text, tag, {
          file: where,
          protects: 'the validity-window tag vocabulary — without it a spec file states a contract with no idea when it was true, and an invalidated fact gets deleted instead of annotated',
        })
    // T-770 hot→cold split: the whole Fixed-paths table, this row included,
    // moved off contracts.md into the fixed-paths annex.
    const row = annex('fixed-paths').split('\n').find((l) => l.startsWith('|') && l.includes('`docs/_shared/features/<feature>.md`'))!
    pinAbsent(row, '`(vX~', { file: 'discipline/contracts/fixed-paths.md (the Fixed paths feature-spec row)', protects: 'no dual text — authoring vocabulary lives at the authoring site only' })
  })
  // T-1413 (3f411fa0): moved to the git moment, whose Think section is hot for po
  test('po: isolation triggers pointer (git moment)', () => {
    expect(moment('git')).toContain('- Worktree isolation only on the 3 contract triggers, via `prdt track` (`contracts/git.md`)')
  })
})

function hasBin(bin: string, args: string[]): boolean {
  try { execFileSync(bin, args, { stdio: 'ignore' }); return true } catch { return false }
}
const READY = hasBin('jq', ['--version']) && hasBin('python3', ['--version'])

describe.skipIf(!READY)('delivery — the hook plan of THIS tree', () => {
  // Same shape as session-start-parts.test.ts: a temp home carrying this repo's
  // discipline tree, so the plan describes the split being shipped, not the mirror.
  const home = tmpDir('prdt-t586-home-')
  fs.cpSync(DISC, path.join(home, 'discipline'), { recursive: true })
  fs.copyFileSync(path.join(CORE_ROOT, 'doctrine.md'), path.join(home, 'doctrine.md'))
  const plan = (persona: string) => JSON.parse(execFileSync('bash', [SESSION_HOOK, '--plan', persona], {
    encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
  }))

  test('part 1 names the annexes as load-on-demand next to playbook bodies', () => {
    const out = execFileSync('bash', [SESSION_HOOK, '--part', '1'], {
      input: JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'prdt-developer', cwd: SCRATCH_CWD }),
      encoding: 'utf8', env: { ...process.env, PRDT_HOME: home },
    })
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain('Playbook `<persona>/playbooks/<name>.md` · `contracts/*.md` annex: Read the absolute path under')
  })

  for (const persona of ['po', 'developer', 'qa', 'designer']) {
    test(`${persona}: every part under budget, set fits the registered slots, annexes are not in the injected set`, () => {
      const p = plan(persona)
      expect(p.parts_needed).toBeLessThanOrEqual(p.slots)
      for (const part of p.parts) expect(part.bytes).toBeLessThanOrEqual(p.budget_bytes)
      expect(JSON.stringify(p)).not.toContain('discipline/contracts/')
    })
  }
})
