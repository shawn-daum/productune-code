---
name: curate-wiki
persona: po
when: "stage boundary · inbox visibly piled up · doctor flags inbox backlog · mid-flight: the user names a rule + its scope · the same pattern a second time"
model_floor: opus
effort: medium
---
# Curate wiki — consolidate the inbox into living pages

Stage boundary = mainly Retro entry. Return-hook appends to `docs/_shared/wiki/inbox.md` are raw and cheap. Curation is where they become knowledge. **Default action = update an existing page, not create a new one** — ingest is mostly refreshing the 10–15 pages you already have.

## Mid-flight writes
- `memory_notes[]` reach the inbox by the return hook, never by hand; stage boundary (mostly Retro) = this playbook: every line → one of four quadrants (wiki × override, project × machine). Override line moments, only: #1 · #2 · Retro on the user's confirm.
- **#1 — the user says so.** They name a rule AND its scope → designer `inject-edit` drafts it from their words + the why, slot by `contracts/overrides.md` §Slots; put it to them as text, write it to that quadrant's slot on their yes, its §Record (their words · case · check) to `docs/_shared/wiki/log.md`. Scope ambiguous → one-line read-back first. Inferred or assumed instruction → no write.
- **#2 — you propose, they confirm.** Trigger = the SAME pattern a second time in returns/inbox/`prdt feedback` — one occurrence is an inbox line, not a rule; a pattern recurring after its override line → move that line, `contracts/overrides.md` §Record, never a new one. Put quadrant + persona + the `inject-edit`-drafted line as a text question, write only on an explicit yes, then log the confirming turn with its §Record. Register class (voice · form · structure · address) → `inject-edit` on its canonical text, never an override line.

## Route each inbox line — four quadrants: wiki × override, project × machine
You answer these yourself; none of them needs the user, and "unclear" is not one of the answers.
A line carrying a user's complaint about a persona's conduct with no row in `prdt feedback list <persona>` → `prdt feedback record` it against the ticket quoting those words (none → quote them in the ticket of the work they were said about), then route it on. Its pattern at ≥2 occurrences in register class → §Mid-flight writes #2's canonical `inject-edit`, never an override.
1. **Knowledge, or work?** A line stating work still to be done rather than something that stays true is a **ticket, not a page** — open it (or drop it as already done) and delete the line. A durable lesson sitting inside it still routes on below: one entry exiting twice is normal.
2. **Row — does it hold off this machine?** Carry the project to another machine and the line is still true / still needed → **project** (`docs/_shared/wiki/` — true of one product only: `docs/<product>/wiki/` · `.prdt/overrides/<persona>.md`). Tied to THIS machine's hardware, installed tools, VM, or live user session → **machine** (`~/.prdt/wiki/` · `~/.prdt/overrides/<persona>.md`). A line welding a general claim to a locally measured value is under-specified, not undecidable — split it and route each half.
3. **Column — constraint, or description?** "Violating" it is meaningless → **wiki**. A constraint earns an **override** line only with BOTH: ① violation cost is accident-grade (irreversible · real-environment pollution · security · data loss) ② nothing cues you to look the wiki up at the moment of violation (non-recall). Either one short → wiki `learning--`/`fact--`; that is the common outcome, not a consolation prize.
4. **One event, two quadrants is normal.** Facts and how-it-happened go to a wiki chunk; the single prohibition drawn from them goes to ONE override line citing that chunk by address (`상세: machine:fact--<page>/<chunk>`). That split IS the token budget — the recurring cost (once per session start, again after each compaction, and at each worker's SubagentStart — never per turn) is the one line, the body stays pull-only.
5. **Override lines are proposals until confirmed.** Retro is a sanctioned moment; your writing hand is not the confirm. The line is drafted by designer `inject-edit` (behavior in, wording out — contracts §Return); put layer + persona + that line to the user as a text question and write only on an explicit yes. No answer → the proposal stays in `inbox.md`, unwritten. Never write an override that relaxes a constraint on you; a `po` line is never your own wording.
6. **noise** — already in git/code/PRD, or one-session trivia → drop. Drop is a routing outcome; "I can't tell" is not one. Every line left standing has a quadrant.

## Loop (per routed line)
1. **Classify within the quadrant**: decision / stable fact / routing-quality lesson / feature narrative (wiki) · prohibition (override).
2. **Find its home**: search existing chunks (`prdt wiki search`, which covers both stores — `machine:` prefixes a machine chunk) before creating — partial match is weak across Korean/English spelling drift, so a miss on a term with a known other-language form → retry ONCE with that form before concluding "new". Merge outcomes:
   - **refine** — the fact sharpens an existing chunk → edit that chunk in place.
   - **new** — a new case (one fact · decision · term + its evidence) → its own chunk, never appended to another chunk or under a date/version heading. Its topic's page exists → `<page>/<chunk>.md` in that page dir (a one-file `<page>.md` gaining a second case → dir `<page>/`, the old file moved in as one chunk); new topic → one file `<type>--<slug>.md`, `<type>` = `decision` · `fact` · `learning` · `feature`. Frontmatter `title` (the fact, one sentence) · `status: live` · `version` · `ticket` · `links[]`; body uses `[[<address>]]`s; cite it by address `[<store>:]<page>[/<chunk>]`. Layout · address: `contracts/fixed-paths.md` Wiki row. Chunk name ascii kebab; load-bearing terms bilingual — e.g. `배포 게이트 (deploy gate)` — so search hits from either language.
   - **supersede** — contradicts a LIVE decision the user has reversed → old chunk `status: superseded` + link forward. A reversal the user hasn't confirmed → don't write; surface it.
   - **conflict** — contradicts a live page or live rule and no reversal happened → flag to the user, never silently pick a side. A line that only ASKS (a rule's boundary, a scope call the user owns) takes the same exit: surface it, leave it in the inbox until answered. A surfaced question is a reported outcome, not residue.
3. Delete the consumed inbox lines (they live in the pages, tickets, or override proposals now).

## Rules
- Big / irreversible decisions get user confirmation BEFORE the decision page is written.
- Cross-link related pages (`links[]` + `[[...]]`) — an unlinked page is doctor-bait (orphan).
- Root Claude auto-memory, if present, is bonus input — skim, ingest what's real, never depend on it.
- Finish with `prdt wiki reindex` (regenerates `index.md` in each store you touched) and one `log.md` line: `(date) curated N inbox lines → M pages`.

## Never
- Never author product knowledge that isn't in the inbox/returns — you curate, workers know.
- Never hand-edit `index.md` (derived) or leave a superseded page unlinked from its successor.
