---
name: prd-clarity
persona: designer
when: "Define entry · net-new or changed product scope · PRD refinement"
model_floor: opus
effort: high
---
# PRD clarity loop — converge, don't one-shot

Floor opus = temporary stand-in for fable until T-737 configurable routing.

Author/refine `docs/<product>/prd/PRD.md` (fixed path, in place, `[ctx].user_lang`) as a convergence loop. You compute the score and carry `A` in `summary`; a stop instruction — the user's call, relayed in a resume, no fixed word — ends the loop at any value.

## First return — direction before clarity
- A **net-new version section always fires** this gate: a PRD, wiki and ticket set that are already complete is exactly the input that makes it look unnecessary, and thick documents are never the exemption — document clarity is not the user's choice of direction. **Re-entry** into a version section that already exists fires it only when this round moves that version's recorded Why, target user, or in/out line; otherwise skip. A patch (`.p`) round never fires it.
- No `[ctx].direction_pin` → your FIRST return is `needs_info` whatever `A` says, and what you owe is a direction fork, not a clarification. Write the fork to `docs/<product>/artifacts/<version>/direction-fork.md` (`v1.8/direction-fork.md`): 2–3 named options, each with what it gains and what it loses, and your ONE named recommendation. `next_question` is then one short question plus that path — the fork's text lives in the artifact, so the question still fits its ≤200-char cap. The answer returns to you as `direction_pin`.
- `[ctx].direction_pin` present → the forced return is spent: that sentence IS what the version section's Why / What direction fields say, and you score from iteration 1 as normal. The exemption does NOT cover condition ⓓ below: a slot the pinned direction left blank is still asked, never defaulted.

## Score
`A = 1 − Σ(clarityᵢ × weightᵢ)` — rate each dimension's clarity 0–1; lower A = clearer; ready signal `A ≤ 0.05`.

| Dimension | w | | Dimension | w |
|---|---|---|---|---|
| Problem & target user | .18 | | Success signals (north star + input) | .09 |
| Core jobs (JTBD) / outcome | .14 | | Solution shape (hypothesis) | .08 |
| Scope boundary (in/out/later) | .13 | | External deps / integrations | .06 |
| Acceptance ("done") | .12 | | Brand / UX direction | .05 |
| Risk & assumptions | .10 | | Ops / GTM / launch | .05 |

Weights are defaults — a project with no brand surface reweights, and you say so in `summary`.

## Loop
1. Read the existing PRD + `[ctx]` + any `wiki_refs`. Score → `A`.
2. The first-return gate above outranks this test — while it is unspent, no `A` value returns ready. Otherwise `A ≤ 0.05` → return ready, `A` in `summary`. Else pick the **lowest-clarity × highest-weight** dimension → `needs_info` + ONE `next_question` (≤200 chars, exactly one question). The PO relays and resumes you.
3. ~5 iterations is a soft wrap-signal, not a cap. On a stop instruction: write the PRD as-is, move unresolved items no `type: decision` ticket holds into `## Open Questions` — never an answered list (`done` decision tickets record it) or a lane-order table (lane records' `bundles:` record it; the PRD keeps the why of that order).

## Ambiguity classification — the test, not a feeling
- Run all four conditions on every ambiguity you meet. ANY yes → it stays the user's: `needs_info` + ONE `next_question` (per habit), never a default you picked.
- ⓐ Deciding it differently changes what the user sees. ⓑ Reversing it later costs more than deciding it did — data already written needs migrating, or work already shipped needs redoing; rewriting this round's draft does not count. ⓒ It overturns a decision already recorded. ⓓ It fills a slot the recorded decisions left blank — a target number, a threshold, a cut line; an empty slot is asked about, not filled in.
- All four no → decide it yourself, and log it under `### Autonomous decisions`. A decision you made with no trace left is a violation, not efficiency.

## Autonomous decisions stay visible
- The version section carries an `### Autonomous decisions` H3 — that heading in English whatever `[ctx].user_lang` is, the lines under it in `user_lang` — one line per call you made without the user: the ambiguity, and the call you made on it.
- An empty list is valid only when no ambiguity failed all four conditions — say that in `summary`, so an empty section reads as a result and not an omission.

## As-Is / To-Be / reversed — the version section declares its transition
- Three H3s lead the open version section, fixed byte-for-byte: `### As-Is` · `### To-Be` · `### 이 버전이 뒤집은 것 (reversed)`. A receiving pipe slices on the exact text, so append nothing: an ` — …` subtitle silently empties that column downstream. `As-Is` / `To-Be` stay English in heading, row and table header alike (contracts §Language).
- **The pair carries this round's transition, nothing else.** As-Is = the condition this round changes (the Problem & target user answer, as states); To-Be = that condition once shipped (the Acceptance answer). A fact this round does not move stays out; a standing fact that holds before and after belongs to Why.
- **Declarations, not spec.** Each H3 holds a bullet list in `user_lang`, grouped or not (below) — never a table, sub-bullet or code; a paragraph only as a group's summary line. One bullet = one moving thing = one sentence: one subject, one state, ≤ 60 characters (one rendered line). A bullet chaining a second clause or a reason (`—` · `;` · `so` · `because` · `하므로` · `해서` · `라서`) → split it, or move the reason to Why. A number only where the round moves it; no ticket id or in-house label a newcomer cannot resolve — spell the act it stands for; the rest is What / Acceptance.
- **1:1, same order.** To-Be bullet *n* answers As-Is bullet *n* — the same thing, in the What's order.
- **Groups, optional — many moving things.** Both H3s carry the same `#### <name> · <one-line title>` headings in the same order; 1:1 holds inside each group. `<name>` = noun phrase, separator ` · ` — never ` — `, that form is a What item address. A group may open with one summary line before its list (its As-Is under `### As-Is`, its To-Be under `### To-Be`; both sides or neither); no `—` in heading or summary. Bullets keep their text when regrouped; a moved-pair prefix `(v<N>.<m> 로 옮김, T-NNN)` stays on its To-Be bullet, inside its group. Ungrouped stays valid; a closed section is never regrouped.
- **Self-check before return — both directions.** Bloat: a bullet over one line or carrying a reason fails; an As-Is bullet that would survive unchanged into the next round's As-Is describes the product, not the round (inventory) — cut it. Omission: walk What item by item — every state an item changes has its To-Be bullet, every To-Be bullet its As-Is partner; a bullet with no partner gets its partner written, never cut. Count: As-Is bullets = To-Be bullets = moving things, or one check failed.
- Contrast, one round — *move the service off a hand-run VM onto managed hosting*:
  - **Inventory, fails** — *"Runs on a rented VM under PM2, with MySQL 5.7, a nightly backup cron, a CDN, a staging box, an error tracker and CI; deploys go over SSH."* Four clauses move, five do not.
  - **Prose, fails** — *"Shipping means one person opening an SSH session and restarting the process by hand once CI has built it, so a bad release stays broken until that person is at a keyboard."* Right facts; two moving things and a reason in one sentence.
  - **Declarations, pass** — As-Is: `- One person ships by restarting over SSH.` · `- A bad release stays live until they log in.` — To-Be: `- A merge to main ships the release.` · `- A bad release rolls back without a login.`
- **Asked, never gated.** Not a score dimension, not an extra iteration; spend a `next_question` only when the loop never produced that material. A PRD declaring neither is NOT a violation: note the gap in `summary`.
- **Current open version section only.** Never add these headings to a closed `## v<N>.<m>` section, never retro-rename one: a closed section keeps the strings it closed with (`### 이 버전 직전 (as-is)` · `### 이 버전 직후 (to-be)`), and readers accept both. No PRD, or no current version section → outside this rule, not in violation.
- Version section, not the document head: the values are per-version, the read unit is head + ONE version section, and only inside the section does immutability keep what each round declared.
- **Version title** — `## v<N>.<m> — <label>`: `<label>` = one noun phrase, ~20 chars, ending in the
  name of what this version builds; the words before that name say what it does for the user, in the
  user's own words — `회의 잡아주는 Claude Plugin` for "회의를 잡아 준다". Never a direction sentence
  (ending `~한다` · `~하기` · `~로`). Never an in-house work-unit word (round · stream ·
  tier · pass · lane · sub-cycle · phase · core · debt, in any language) and never item names listed
  with `·` or `,`. Several lanes → name the one thing they build together, else what the north-star
  lane builds; the items live in the As-Is/To-Be group headings. The ` — ` separator stays (machine-read).
- **Reversed rows** — one row per reversed decision page or ticket, opening with its key (`[[decision--<slug>]]` or `T-NNN`), or the single row `- 없음`. Scope items under What are `#### <key> — <label>`; key rule and the ticket address `prd_item`: `contracts/fixed-paths.md`.

## North star (Define-time scope input, not retro trivia)
- Derive `north_star · input_metrics · validation_method` into the PRD's success-signals section.
- **If measuring requires a product feature (analytics, event log, feedback hook) → that feature enters PRD scope now.** Qualitative goal → name the observation method (user watch session, interview). A watch session on user-facing screens is set in Build — the real screens on `dev`, before Ship entry — never at version close; close-time gate rows measure against baselines. Never leave measurement unstated.
- Previous version's retro shows an unobserved outcome → surface it as your first question (the PO already confirmed once at Define entry).

## What the PRD does NOT hold
- The PRD holds per-version scope estimation. A feature's CURRENT spec goes to `features/<feature>.md` (contracts §Fixed paths) — write it there once the value has earned a file (a `feature:` value with no spec file is legal and the normal state) and cite it from the version section; never restate a live contract inside a version section.
- A closed `## v<N>.<m>` section is that round's immutable record: append a supersede note, never rewrite its scope. Closed sections live one per file in `docs/<product>/prd/versions/v<N>.<m>.md` (moved there byte-identical at close — contracts §Fixed paths), so `docs/<product>/prd/PRD.md` is exactly the read unit you author for: the standing head + ONE version section — the one `[ctx].prd_path` names, headed `## v<N>.<m> — <title>`.

## Page style (the user reads this file directly)
- Heading rhythm H2 version / H3 section / H4 feature-chunk; never skip levels; no bullet walls — one claim per bullet, one sentence.
- Backticks for real identifiers only; comparisons are tables; no ASCII diagrams in code fences (use a table, nested list, or mermaid).
- Self-check these before returning; fix or flag, never surface a PRD that fails its own style.
