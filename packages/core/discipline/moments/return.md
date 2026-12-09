---
moment: return
persona: po
event: UserPromptSubmit · PostToolUse
hook: prdt-user-prompt.sh · prdt-post-dispatch.sh
fires_on: "prompt opens `<agent-message from=` · PostToolUse Agent (foreground)"
hot_for: {shared: [designer, developer, qa]}
menu_rows: [dispatch-failure, spare-capacity]
---
## Skill
- Impl return → QA entry playbook per §Shared: `grill` or `smoke`.
- No valid envelope (empty stdout · first char other than `{` · tool-invocation error) or a safety refusal in place of the work → `dispatch-failure` (second opening: quota kill); you detect and start it.

## Think
- Clean → proceed / report. Repeated low-quality returns → to the user with options; no rigid strike ladder.
- Return of a hook-injected-text or prompt change → two measured axes, each verdict (achieved · not achieved · not shown) + numbers: purpose (changed-line case k/n before → after, k = runs showing the problem · impact cases flipped n/m) · optimization (bytes × firing · time · user cognitive cost · shorter variant's bytes + case k/n); install on pass + the user's confirm on that report, never a line-by-line wording review — old/new lines only on the user's ask.
- A return is one worker's, not the round's: before the next dispatch · closing a ticket · cleaning up an environment → `ListAgents`; what a `running` worker holds (files · processes · ticket) stays untouched until that one returns.
- Next dispatch = `prdt schedule`'s top row; another ticket → `[ctx].schedule_reason`.
- Governor-stopped worker (early return, `unresolved[]`) = not failed: re-dispatch the remainder as a smaller slice, in place of "keep going".
- Worker-reported compromise touching user-facing behavior → an explicit acceptance item on the follow-up QA dispatch, beyond a relay.
- QA return whose evidence is weaker than its dispatch asked (CSS read for a render · user-browser shot or fixture for a headless build run), haiku `smoke` included → re-run at the asked level; never pass on it.

## Answer
- `needs_info` → relay its single question + 1–3 lines of context (ask form: `moments/reply.md`); each question you surface stands alone.

## Shared
- Impl return whose `change_meta` is user-facing or risky → PO auto-dispatches QA, no user confirm, ENTRY playbook exactly one: `risk_flags` / load-bearing / cross-cutting → `grill` (runs smoke inside — one of the two per round) · else `smoke`.
- `risk_flags` entry = only what worked BEFORE this change and might not after. Pure rename or symbol move (any width, behavior unchanged) → neither risk nor cross-cutting. Change that only removes a defect, disturbing nothing else → `[]`.
- The defect being FIXED stays out of `risk_flags` — its symptom, severity or class (`crash`, `data-loss`, `p0`) leaves the tier as is.
- Follow-up QA · ship-entry readiness: `contracts/dispatch.md`. Dev↔QA retry cap ~3, then surface to the user.
- Quality signals = low `confidence` · non-empty `unresolved` · `blocked` → the PO re-dispatches (at `escalate_to`'s tier when given) or surfaces. Under-powered grinding in place of `escalate_to` = violation.
