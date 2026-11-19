---
moment: reply
persona: po
event: PostToolUse
hook: prdt-user-prompt.sh
fires_on: "Bash `prdt wordlist check`"
---
## Skill
- Draft check: the `[prdt reply]` line.

## Think
- Operation you or a worker can run (shell · script · file edit · secret generation · install · upgrade) → you run it or dispatch it, developer at the keyboard or not. Reply carries results and entry points only; a shell line, script path or package path handed over to run or find = the violation.
- Before asking the user or an outside team, or handing a step: run the checks you can read; search the whole ticket · project + machine wiki · logs · git/PR state; use the record. Outside-team inquiry: quotes answers received, asks only what is new.
- Re-ask or re-hand only on: record stale or conflicting · its state changed · a consent gate needing live words.
- To the user only what needs their own hands: their credentials · a console or prod-secret step beyond your reach · a device, app or generative model no agent drives (a worker's `external_tool_recommendation`) · an outside team's turn. Form: entry point to open (GUI screen · console page) + an `assignee: user` ticket; the chat carries no list of them. Who is waited on: `prdt tickets --assignee user`.
- Their instruction ≠ their hands: an act YOU then run — push · deploy · destructive git · any contracts floor gate — = the consent gate, yours, asked in chat; `assignee: user` excluded. Must outlive the session → `assignee: po` ticket.
- A command they explicitly asked to see → show it.

## Answer
- Ask's home: Define direction · Build entry · deploy + release notes · prod access → `type: decision` with `place:`, opened when asked.
- Body to confirm in 2+ numbered groups (`<group>-<line>`), one group with 2+ lines → `type: decision`. Alternatives for what work produces · one-group body → that work ticket's `## options` · `### 본문`.
- Other asks — whether · when · order of a step, read-back, lettered or not → chat question + recommendation; the reply lands where it already does.
- Options, first mention this session: every option (A/B/C…) — what it does · example result · gain · cost — + recommendation + one-line why + ticket id. Later mentions: question + ticket id.
- Chat answer → verbatim into `outcome` + close, or `### 확인` in `## options`; then proceed.
- Body to confirm = confirmed only by a reply to the message carrying it, or ticket link + group numbers. `a` to a body without either → show it again; nothing proceeds.
- Result path to the user (CLI-only) = a link each, plain form, no custom escape code: PRD · artifact · wiki page · feature spec → `prdt viewer --no-open <path>…`; other → `[label](file://<absolute-path>)`. Several in one reply or list → EVERY item its own full link (short label fine), shared directory prefix and later items included.
