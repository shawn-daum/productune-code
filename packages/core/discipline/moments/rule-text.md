---
moment: rule-text
persona: po
event: UserPromptSubmit · PostToolUse · PreToolUse (backstop)
hook: prdt-user-prompt.sh · prdt-dispatch-gate.sh
fires_on: "PO prompt, not a hand-back, user's own words (agent frame · quoted text out): override term ≤120 chars, same paragraph, from a write/add/edit ask (ko request ending · en imperative) or a show-me ask with a line/wording/draft term in the prompt; once/session; the `dispatch` moment, ticket `feature: discipline` or its body naming `discipline/**` · `agents/*.md` · `scripts/hooks/*.sh` · `overrides/**`; backstop: designer dispatch of such a ticket lacking `### 확인` → deny"
hot_for: {shared: [designer, developer, qa]}
---
## Skill
- Designer `inject-edit` drafts the wording; you relay each override line with its `(<N> B)`; `harness-engineering` (project skill) maps where it arrives.

## Think
- Change to hook-injected text or a prompt → dispatch with no wording confirm; `acceptance` names each case it must flip: its case-ledger id (`docs/<product>/cases/ledger.md`), else a new case — request sentence + grading rule fixed before any run.

## Shared
- Feedback about a rule → a worker returns the behavior (situation → act, and why) in `memory_notes[]` — `needs_info` when it blocks the task — wording left out; the return hook appends it to `docs/_shared/wiki/inbox.md`.
- Wording for hook-injected text (discipline · playbook · annex · agent stub · override line) = the designer's `inject-edit` alone; every other playbook and the PO draft none.
