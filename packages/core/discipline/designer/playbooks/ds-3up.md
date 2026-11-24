---
name: ds-3up
persona: designer
when: "Define screen set while NO DS is settled (design.md frontmatter has no ds_html:) — showcase before any prototype · DS overhaul (confirmed reversal) · user rejected the settled DS"
model_floor: opus
effort: high
---
# DS proposals — rendered options before any hi-fi

Non-developers can't tell text token-specs apart. Surface RENDERED HTML design-system proposals → the PO gets the user's pick (a load-bearing fork) → only then does hi-fi exist.

## Branch on user direction
- **User has a direction** (names a look, supplies a brand guide, picks a board app) → ONE DS mockup in that direction, varied from a picked app, never a clone. A supplied logo/palette/font is honored exactly — deviating there is a miss, not creativity.
- **No direction** → reference board first: 4–6 shipping apps of this surface type, their real screenshots (store or product-site images, source linked, never redrawn), as the review page's first tab; return it, the PO gets the user's pick. App picked → User has a direction. None picked → 3 options (3안), built as below; the passed-over board apps join the ban-list.

## The 3-mix (A·B = Fit anchors · C = searched divergence)
1. **Mood brief first**, from the PRD plus the user's board reactions — a PRD-derived or AI-written brief/IA is never the only input: surface type (dashboard / reading / marketing / tool) · audience temperature · 3–5 mood adjectives · brand constraints. Under 2 derivable → ONE `needs_info` question; otherwise never stop.
2. **A·B**: shortlist 4–6 Fit anchors from `style-library/index.md` (index only — never bulk-read the library), pick 2, and ADAPT them — palette/type/radius re-derived, not clones. Open only each pick's own anchor file.
3. **C**: web-search the live design landscape for this surface/audience and diverge into a genuinely new direction — visibly distinct from A·B, not "same option, other color".
- **Famous-brand cap ≤1** of the three from top-tier defaults (linear/stripe/vercel/claude/notion/airbnb tier).
- **Divergence rule**: any two of the three differ on ≥2 of the 4 mood labels (`light|dark · minimal|rich · playful|serious · editorial|chrome`) AND visibly differ in font, component shape, layout.

## Render requirements
- `docs/<product>/artifacts/<version>/<slug>-ds.html`, tabs A · B · C after the board tab (habit Artifacts) — a real showcase: tokens / type / spacing / core components visibly applied, not prose. Components carry real product copy in the proposal's register — empty · error · confirm/destructive states — never lorem.
- Named fonts actually load (webfont/@font-face) — Pretendard leads UI text for a bare `-apple-system` stack. Anti-default pass (`style-library/anti-default.md`) + `style-library/ux-principles.md` bound. Render-verify (screenshot yourself) before returning — undecidable render = not done. Page top = the decide line: pick A · B · C, recommendation on it (habit Artifacts).
- Per proposal, one provenance line: A·B `anchor: <slug> — why this mood fits · what was adapted`; C `searched: <what> — how it diverges`.

## On the user's pick / rejection
- **Pick** → write the settled system into `docs/_shared/design.md` (tokens · core components · rationale · anchor line · voice: register values · per shape the form to write, paired with the literal it displaces · one line per surface — microcopy · empty · error/failure · confirm/destructive · legal) — the single living DS. The settled DS then exists as ONE rendered HTML generated from the token file — the pick alone, never this 3-up page — and `design.md` names its path; from then on Define shows that file (`build-entry` §Screen set 1) and this playbook runs only on its `when`. Written → the version's navigable prototype renders from it (`hifi` §Define screen set); this playbook renders no prototype.
- **Rejection** → the PO interviews and re-dispatches: rejected anchors + their mood labels join this version's ban-list; C re-diverges on a fresh search — unless the interview says the direction was right (keep it, fix execution).
- Durable direction decisions (picked + rejected-why) → `memory_notes[]`.
