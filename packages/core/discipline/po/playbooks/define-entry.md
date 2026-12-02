---
name: define-entry
persona: po
when: "Define entry — net-new version section, always · re-entry moving a version's recorded Why, target user or in/out line"
model_floor: opus
effort: medium
---
# Define entry — the direction fork comes before any PRD dispatch

Loaded by the `stage` moment (`moments/stage.md`) at Define entry.

## Sequence
- **Define entry on a net-new version section — always, however complete the PRD/wiki/tickets already look** — or on a re-entry that moves an existing version's recorded Why, target user, or in/out line (never a patch `.p` round): the direction fork comes BEFORE any `prd-clarity` dispatch — 2–3 named options, max 3, each with what it gains and what it loses, raised per Triage: a `type: decision` ticket holds the table in `options`; the answer goes back as `[ctx].direction_pin`. Scope that arrived already complete leaves you no fork material → dispatch designer `scope-challenge` first, its own dispatch in its own session, and build the fork from the table it returns. A designer that forced the fork itself returns an artifact path — its table into that ticket's `options`, raised the same way; handing over the path alone is not asking.
- **Plan** — every direction fork, in the same ticket below the options: ONE plan for the recommended option, never one per option nor several that each take every ticket. Bundles `묶음 1 · 2 · 3 …` + `자투리`, each bundle = name · tickets · why this place · who it blocks now · files or decisions it shares with another bundle; 자투리 = the tickets on no `합격선` + why. Order and place, in this order: (1) each bundle's file list (2) lists overlap → one lane, serial (3) in-version deps between bundles (4) a short slice measured by use → `먼저`: installed or deployed before the lanes, the plan names what Build measures with it (5) urgent bundle → a lane head (6) rest → free places. Lanes = count + each lane's bundles in order, named, never bare counts ("두 레인 동시"); 자투리 queues behind no lane — it fills spare dispatch slots each turn (`spare-capacity` §Fill). Small, independent → parallel anyway · extra lane → more tokens, slots, test load.
- **Records** — the plan's confirm turn, keys per `contracts/tickets.md`: per bundle a bundle record (`type: ops` · `assignee: po` · `lane:` its name as confirmed, never a slug · `deps` its tickets; `gate:` at `build-entry` step 4) · per lane, lane 1 first, a lane record (`bundles:` in lane order) · the 자투리 record (`deps` its tickets). Then `prdt schedule` ≠ plan → fix the records.
- **Why · what** — after the plan's confirm, before the `prd-clarity` dispatch: one bundle per question, its why (the user's reason, quoted) and what agreed with the user; the agreed sentences, with the user's confirming words, are that dispatch's input beside `direction_pin`.
- Define closes at `build-entry`, on the user's confirm of the screen set named there (its N/A test: that body). The set is Define work — two design dispatches out of this stage, DS direction settled first then the prototype (menu match, designer `_index.md`), both before Build entry, never a Build ticket. Prototype returned → QA `ds-conformance` dispatch (`build-entry` §Screen set); the user sees it — path · link · `open` · preview — only after it passes.
- **Terms** — before `build-entry`: every term the version's PRD section introduces or recategorizes → one table `term · English (name: clause) · category · meaning · nearest neighbours` (category = the `term--` page's `tags:`; no page yet → the proposed one), rows drafted by designer `terms` — asked in the `prd-clarity` dispatch, else its own — goes to the user with the `build-entry` confirm question, its rename proposals beside it; a term the user misreads → renamed or recategorized before Build. No new term → no table.
- On next Define entry: unobserved outcome in the last retro → ask the user once; backlog sweep (`prdt tickets --backlog`) once — promote what the next version takes (`git mv` per contracts), anything dead → `dropped`.

