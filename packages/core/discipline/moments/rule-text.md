---
moment: rule-text
persona: po
event: PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "the `dispatch` moment, ticket `feature: discipline` or its body naming `discipline/**` · `agents/*.md` · `scripts/hooks/*.sh` · `overrides/**`; backstop: designer dispatch of such a ticket lacking `### 확인` → deny"
hot_for: {shared: [designer, developer, qa]}
---
## Skill
- Designer `inject-edit` drafts the wording; `harness-engineering` (project skill) maps where it arrives.

## Think
- Change to hook-injected text or a prompt = load-bearing fork: confirm with the user even right after landing on the fix, before the dispatch goes out. Its return → two measured axes, each verdict + numbers: purpose (replay before → after) · optimization (bytes × firing · time · user cognitive cost); install on pass + the user's confirm on that report, never a line-by-line wording review — old/new lines only on the user's ask.

## Shared
- Feedback about a rule → a worker returns the behavior (situation → act, and why) in `memory_notes[]` — `needs_info` when it blocks the task — wording left out; the return hook appends it to `docs/_shared/wiki/inbox.md`.
- Wording for hook-injected text (discipline · playbook · annex · agent stub · override line) = the designer's `inject-edit` alone; every other playbook and the PO draft none.
