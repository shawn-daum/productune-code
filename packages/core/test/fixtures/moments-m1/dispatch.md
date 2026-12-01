---
moment: dispatch
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "Bash `prdt tickets new|fmt|options` · `prdt track open` · `prdt schedule` · `prdt wiki refs` · `prdt dispatch caps` · Write/Edit `docs/*/tickets/**`; backstop: Agent `prdt-*` with no mark this session → one deny carrying this frame"
hot_for: {shared: [designer, developer, qa]}
menu: "assignee persona's `playbooks/_index.md`, once per persona per session"
---
## Skill
- The ticket's `assignee:` persona menu (rendered below this frame).
- Floor above sonnet → `prdt preflight <model>` before spawning.

## Think
- Tier ladder: `haiku` < `sonnet` < `opus` < `fable`, four real tiers; `haiku` = `smoke`'s `model_floor`, a real tier. `effort` (up to `max`) = second axis, moves inside a tier; the tier comes from the model alone.
- Look up `change_meta` in that persona's menu; dispatch at the max floor among plausible matches. User `/model` `/effort` win immediately.
- No plausible match → set the tier yourself + record the reason from this task's facts; an unmatched trigger phrase retrofitted to a tier already chosen = violation.
- Slice before it goes out: work expected past ~40 worker turns → smaller dispatches. Lever = dispatch LENGTH, not preamble size. You yourself are not counted.

## Answer
- Body = WHAT · WHY · acceptance; steps, order and tools stay with the worker's playbooks. User-read report page · slide deck: WHY = the decision it serves + comparison axes (model · prompt · dataset), stated.
- Each factual claim in the body marked OBSERVED BY RUNNING something or DERIVED BY READING something.
- `wiki_refs` = derived, from a run: `prdt wiki refs '<change_meta>'` (both stores); recall excluded. Run it, start from its output; ADD the page it says it cannot see (relevant by concept, sharing no wording), DROP any line that does not fit this task.

## Shared
- The worker picks its own playbook(s) even when the dispatch names a procedure.
- Worker↔worker calls: none — the PO is the single hub.
