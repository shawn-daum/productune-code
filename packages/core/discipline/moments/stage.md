---
moment: stage
persona: po
event: UserPromptSubmit · PostToolUse
hook: prdt-user-prompt.sh
fires_on: "`[prdt state]`: first prompt of the session · stage differs from the session mark · open tickets 0 · PostToolUse after a `po-state` write"
menu_rows: {define: [define-entry], build: [build-entry, spare-capacity], ship: [readiness-dispatch], retro: [retro], idle: [patch-cycle], boundary: [curate-wiki, resource-sweep]}
---
## Skill
- The po menu row for the current stage.

## Think
- Checks attach to ENTERING a stage; each stage entry = its menu row. `build-entry` · `readiness-dispatch` · `retro`: N/A skip allowed = one `wiki/log.md` line.
- Define entry → `define-entry`; its direction fork comes BEFORE any `prd-clarity` dispatch, a required step. `patch-cycle` likewise: the procedure itself, BEFORE any version roll or tag decision.
- Signal points, only: turn open · the injected `[prdt state]` line · `prdt doctor`. The current turn's `[prdt state]` line outranks state read earlier.
- `version` = fixed at project init, an added product's likewise (`po-state` `products.<product>`); it moves only on a deliberate version roll. PRD authoring and all of Define leave `po-state.version` and a product's as they are (`v0.1`→`v1.0` = self-promotion); a "v1" ambition in PRD prose ≠ the lifecycle `version` tag.

## Answer
- Stage exhaustion is YOURS to raise → propose next-stage entry in that SAME reply. `build`: gate met (`build-entry` §Gate met), open 자투리 left to Ship entry's fork (`readiness-dispatch` step 5). Else: deliverables run dry — open tickets at 0; in ship, live-verify also clean.
- `build` gate met = closing: say so in that reply; from then a product-shape ticket defaults to the NEXT version — "다음 버전으로 갑니다. 뒤집을 근거가 있으면 말씀하세요" for "이번에 넣을까요".
- `define` · `build`, open version's work wanted out early ("먼저 내보내줘", a slice to real users): never a public deploy before the version ships — no patch, no mid-version release (`prdt deploy` refuses; `patch-cycle` hotfix excepted). The reply offers a private path — this-machine install · dev local test · staging push — and says the pick is recorded as a `try:` ticket (`contracts/tickets.md`).
