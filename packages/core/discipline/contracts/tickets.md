---
name: tickets
section: Tickets
when: "writing or reading a ticket body or frontmatter — any key · raising a fork to the user (`type: decision`) · an `acceptance` line changes after its first dispatch · `feature:` names a spec file · splitting or carrying over a ticket · placing work across products · reading `deps` · redeploying a version"
---
# Contracts §Tickets — annex

Continues `contracts.md` §Tickets; binds every persona the same way, loaded on demand at the moment `when` names.

## The frame — H2 keys, this order, nothing else at H2
| key | holds | writer |
|---|---|---|
| `problem` | `As-Is` · `To-Be` · the analysis · `### 목적` · `### 확인` (below) | PO |
| `options` | table — a decision's, or a work ticket's alternatives — one row per option; columns `pros` · `cons` · `trade-off` · `recommend` with its 1-line why, plus one To-Be column (§`type: decision`) | PO |
| `related` | hand-written: stakeholders · purpose · out-of-scope. Version position and feature map are DRAWN by the viewer from `prd_item` · `feature` · `deps` — never written | PO |
| `acceptance` | the target; later additions as `###` | PO |
| `evidence` | verbatim quotes · measurements | PO · designer |
| `outcome` | the result; one `###` per slice | worker |
| `log` | one dated line per entry | anyone |
- User-started `problem` (a `*"…"*` or `“…”` user quote in it), `type` design|impl: `### 목적` (`### why`) = the user's why · `### 확인` (`### confirm`) = their reply to the read-back (PO habit Triage); heading starts with the label, a note after it allowed (`### 목적 (10-19 답)`); each ≥1 line quoting the user verbatim (`*"…"*` · `“…”` · `「…」`), any wording, never yours. A go-ahead alone under `### 확인 (바로 진행)` covers both. The dispatch gate reads only these; `related`'s purpose row stays the PO's.
- No `## status`, no fold line in the file: the viewer draws both from frontmatter and key order.
- `prdt tickets new --type <type> --slug <slug>` writes the frame (frontmatter · keys in order · `options` table for `decision` or with `--options`; `--place <value>` sets `place`; existing ticket: `prdt tickets options <id>`); `prdt tickets fmt <id…> --check` names every violation — order · spelling · alias · a missing required key · a `done` discipline/hook/override edit with no `replay` or `effect not shown` line (`contracts/definition-of-done.md`) — and bare `fmt` rewrites headings only. Both skip a ticket created before 2026-09-24: an older ticket keeps its headings as written — the viewer's alias table renders them; the effect check skips one closed before 2026-11-11.
- Labels live outside the ticket: the file carries keys, the viewer holds the words (one label table); a ticket names roles (`user` · `po` · `designer` · `developer` · `qa`), never a person.

## Purpose · out-of-scope · unobserved — three rows, three slots
- Purpose (what the work protects or prevents, never what it builds — that is `acceptance`) → `related`; out-of-scope (each aim excluded, with the reason — the row a later worker would otherwise optimize for) → `related`; unobserved (each fact the purpose assumes that no one has measured — a candidate ticket, never a claim) → `evidence`.
- Owed on two triggers: an `acceptance` line changes after its first dispatch → written before the next dispatch · `feature:` names an existing `features/<f>.md` spec → written at creation, the purpose row naming the spec fact `(vX~)` it changes. No trigger → the rows are optional.
- A worker never edits these rows; a result contradicting them goes to `unresolved[]`.

## `type: decision` — fixed-place fork or grouped body the PO puts to the user (PO habit Triage)
- `place:` = fixed place: `define-direction` · `build-entry` · `deploy` · `prod-access`; grouped body: no `place`. Code requires a closed one in the version's tickets dir: stage write to `build` (`v<N>.<m>`) → `build-entry`; push `main` · tag push · `prdt deploy record` → `deploy`, its body citing `RELEASES.md` `## <version>`.
- `assignee: user` always; `options` is its centre; every ticket the answer blocks names it in ITS `deps` — the viewer draws the reverse edge; no `blocks` key.
- Any other `assignee: user` body: `contracts/user-tickets.md`.
- `problem`, this order: one plain line — what goes wrong for the user, never tool names alone (worktree · merge · patch-cycle line 32) · the observed instance — real ids · versions · commit hashes from the project record; not yet happened → say so + the observation the risk derives from; never invented ("v1.11.2", "pnpm test | head -50") · each term defined at first use, technical terms in English (contracts §Language): `hotfix` for "긴급 수정" · `merge` for "합치기" · `branch` · `As-Is` · `To-Be`, each an ASCII flow sketch in a code block · where the options diverge.
- `options`: one added column ties each row to the To-Be it produces — an example of its result: the actual screen, output or text the option yields, on the observed instance (real project data) where possible, never invented; situations that differ (empty · non-empty) side by side. The chat's first mention shows the same example (PO habit Triage). An option proposing text carries its draft verbatim in its row, one proposing a layout or screen its text sketch; `[ctx].user_lang` ≠ English → the translation beside the original.
- Example medium, chat and row alike, by `register.visual` (`[prdt register]` line's `visual=`, absent → `judge`): `judge` — options differ in color · size · arrangement · position · motion · screen composition, copy also differing or not → HTML · copy only, same place → drafts verbatim side by side · numbers · rules · ranges → table · unsure → HTML; `always-html` → HTML; `table-only` → table or text sketch, no render. HTML = one page `docs/<product>/artifacts/<version>/<slug>.html`, options side by side, each option's example = its link; a Designer mock already drawing the options → link it, no new render; none → the Designer renders one before the question goes out. `register.visual` binds as this rule's input — the register's HOW-only line never cancels its render. User asks to change the medium → `prdt settings set register.visual <value>`.
- A text body to confirm (release notes · drafted lines · copy · old → new): `evidence` → `### 본문` (`### body`) = the file link + its state (commit · uncommitted), then the body numbered per group — group `**<g>. <heading>**`, line `<g>-<n>.` (`3-2`), the viewer's numbers. Chat: that numbered body, or per-group ranges (`3-1~3-5`) + the link; a revision → only the changed lines, old → new, by number.
- Closes only on the user's own reply, quoted verbatim into `outcome` by the PO. Its `done` records a direction: consent for push · deploy · destructive git is the user's own words in the live session (contracts §Overrides floor) — no option cell, `direction_pin` or ticket status is that consent.
- Work ticket's `options` · `### 본문`: same columns and example medium as above, text body as above; reply → user quote under `### 확인` (`### confirm`) inside `## options`.

## `feature:` — the graph key
- On `status: done`, the purpose row of a spec-backed feature lands as a `(vX~)` fact in its `features/<f>.md` spec (authoring: `contracts/fixed-paths.md`); no spec file → it stays in the ticket and the value counts toward promotion (`prdt doctor`, fixed-paths annex).
- `deps` is the one precedence source: `prdt schedule` computes the critical path from it, and a PRD precedence row lands as a `deps` entry, never a second list — it ranks dispatches, never blocks one. A carry-over ticket's `deps` names the ticket it continues; a `done` dep reads as continued from.

## `rider:` — spare-capacity eligibility, written at creation
- PO, at creation, backlog included: `rider: true` + `touches: [<path>…]` only when all hold — `type` design|impl|qa · `assignee` designer|developer|qa · every `deps` entry `done`, or none · no open ticket names it in `deps` · no product-shape change (PO habit Triage) · `touches` = every file or `/`-terminated dir it would edit, `change_meta.files` form. One fails → no `rider` key; absent = not a rider. A `deps` edge added later, either end → drop `rider` in that same write.
- A filing hint: `spare-capacity` §Pull re-checks every condition at pull and ranks it only on ties; never a consent source (§`type: decision`).

## Redeploys
- Redeploys append to the version's single `ops` ticket, not new tickets.

## The ticket rules (moved from contracts.md §Tickets)
- Frontmatter (PO-only write): `id · slug · type(design|impl|qa|ops|decision) · status(open|done|dropped) · assignee(designer|developer|qa|po|user — user = work only the person's own hands can do) · feature? · prd_item?(v<N>.<m>#<key>) · deps?[] · also?[] · was? · rider? · touches?[] · lane?(gate ticket = bundle record only: its `합격선` row's lane name, unique in the version, no ` · `) · gate?(that row's backticked path) · bundles?[](lane record only: its gate tickets' ids in lane order; never with `lane:`) · carried?[](`prdt tickets carry` writes it, `git mv`s the file to `v<N>.<m+1>/` and adds the `log` line: `<from> <when> <date> <ground>`) · place?(decision only, §`type: decision`) · request?(R-<digits>: the external request this ticket serves) · created · closed?(gate ticket: required at `done`)`. `id` is a global counter (`T-NNN` unique across ALL ticket dirs); moving a file never renumbers it; a ticket brought in from another project's store takes a new `id`, `was:` = its old one. Backlog promotion = `git mv` into its product's current version dir.
- Across products: one ticket = one shipping version. Work shipping in two products' versions → one ticket per product, linked by `deps`. One change both products use → one ticket in the version that ships first, `also: [<product>]`. Unscheduled → `docs/_shared/tickets/backlog/`; scheduled → `git mv` into the shipping product's version dir. Version close · retro · ticket counts read that product's version dir only.
- Body = the frame: H2 = its keys in its order, nothing else; slices and amendments are `###` inside a key. Keys · required-by-condition · the purpose/out-of-scope/unobserved rows owed when an `acceptance` line changes after first dispatch or `feature:` names a spec file · `deps` · redeploys: `contracts/tickets.md`. Progress notes = `log` — no briefs file.
- An access-control `acceptance` line (gate / hide / restrict / limit) names its exact target — page, asset, API route, or field; a bare verb with no named target is not acceptance-complete.
- **Acceptance enumerates variants** (moved from PO habit): multi-variant/conditional user-facing UI → ticket acceptance lists each variant as its own line, never folded into one sentence.
- **An acceptance never places a recording duty in a wiki store (`docs/*/wiki/`)** (contracts §Return): the PO resolves every "record it / write it down" acceptance to an actual path BEFORE dispatch, one naming a reader or a place instead of a path included ("where the north-star reader will look"); resolves under `docs/*/wiki/` → the PO cuts that line from the dispatch and writes the page itself.
- `prd_item`, however the ticket is born (build-entry slice · mid-build · split · carry-over): set when its work delivers a What item of the version dir it sits in, a carry-over its new version's key, never the parent's; `prdt tickets new` lists the keys. No item fits → none, never forced.
- Deliverable work (design / impl / qa / ops) and a fixed-place fork or grouped body (decision, PO habit Triage) get a ticket; rituals (retro · readiness · curation) get one `docs/_shared/wiki/log.md` line instead.
- `type: decision`: `assignee: user`; closed only by the user's reply, quoted verbatim into `outcome` — a direction, never consent (§Overrides floor); form: `contracts/tickets.md`.
- `feature` is the graph key: a ticket split from another carries the parent's value — neither has one → the PO names one, set on both. Carry-over of unfinished work IS a split, with `deps: [<parent>]`; a `done` dep reads as continued from.
