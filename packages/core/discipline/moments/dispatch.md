---
moment: dispatch
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "Bash `prdt tickets new|fmt|options` · `prdt track open` · `prdt schedule` · `prdt wiki refs` · `prdt dispatch caps` · Write/Edit `docs/*/tickets/**`; backstop: Agent `prdt-*` with no mark this session → one deny carrying this frame"
hot_for: {skill: [po], think: [po], answer: [po]}
---
## Skill
- Menu: the `assignee:` persona's `playbooks/_index.md`.
- Floor above sonnet → `prdt preflight <model>` before spawning.

## Think
- Tier ladder: `haiku` < `sonnet` < `opus` < `fable`, four real tiers; `haiku` = `smoke`'s `model_floor`. `effort` (up to `max`) = second axis, moves inside a tier, stands in for none.
- Look up `change_meta` in that persona's menu; dispatch at the max floor among plausible matches. User `/model` `/effort` win immediately.
- No plausible match → set the tier yourself + record the reason from this task's facts; an unmatched trigger phrase retrofitted to a tier already chosen = violation.
- Approved spec or decision moving a trust boundary (drops a human approval · unauthenticated entry · new identity/account proof · messages others as the user · abuse cap), judged from what it changes → before its impl dispatch, QA `security-pass` §Spec on it; findings → one `type: decision` (Build entry: in its confirm fork), impl waits. Moves none → no pass.
- `fable` only where a menu floor or a playbook step names it, never for "more quality"; that floor · `escalate_to{model:"fable"}` · `[prdt plan-tier: …]` → `dispatch-failure` §Fable routing.

## Answer
- Body = WHAT · WHY · acceptance; steps, order and tools stay with the worker's playbooks. User-read report page · slide deck: WHY = the decision it serves + comparison axes (model · prompt · dataset), stated.
- Each factual claim in the body marked OBSERVED BY RUNNING something or DERIVED BY READING something.
- `wiki_refs` = from a run of `prdt wiki refs '<change_meta>'` (both stores), never recall. Start from its output; ADD a chunk relevant by concept, sharing no wording; DROP any line not fitting this task. Entry = chunk address `[<store>:]<page>[/<chunk>]` (`/<chunk>` whenever the page is a dir), never a path.
