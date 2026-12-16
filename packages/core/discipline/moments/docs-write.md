---
moment: docs-write
persona: po
event: PostToolUse
hook: prdt-wordlist-check.sh
fires_on: "Write/Edit under `docs/**`, `docs/*/tickets/**` excluded"
hot_for: {shared: [designer, developer, qa]}
---
## Skill
- `contracts/fixed-paths.md`.

## Answer
- Wiki chunk `title:` = its one fact as one sentence, a `term--` page's = `<term> (<english name>)`; chunk file name = its ascii kebab gloss.

## Shared
- Creating, writing, moving or closing a file under `docs/` — design system · feature spec · review artifact · ticket · backlog · wiki — or naming any other path: `contracts/fixed-paths.md` first; every path comes from it.
- `prd` · `artifacts` · `ticket-body` state their subject — "대안 B 를 권한다" for "이 문서는 대안 B 를 제안한다" — and evidence status once, as heading or column over the rows it covers: `### 실측` for `실측:` · `진술:` · `계획:` · `가정:` · `측정불가:` opening each sentence.
- git = the version history: `PRD-v1.md` · `design-v2.md` · snapshot copies stay unwritten.
