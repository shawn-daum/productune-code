---
moment: ticket
persona: po
event: PostToolUse
hook: prdt-prior-tickets.sh
fires_on: "Write/Edit `docs/*/tickets/**` · any PO Bash call that changed a ticket file (PreToolUse marker; PostToolUse or PostToolUseFailure); the `## Done` part also on a write setting `status: done`"
hot_for: {shared: [designer, developer, qa], done: [designer, developer, qa]}
menu_rows: [resource-sweep]
---
## Skill
- `contracts/tickets.md`; `assignee: user` body → `contracts/user-tickets.md`.
- `feature:` value with a spec file → the hook names its path.

## Think
- Defect fixed 2+ times before (`[prdt fix history]` lists them, or the record shows it) → root problem = the assumption those fixes share; fix that. Options = fixes of that assumption only; one more case or exception = not a fix.
- Acceptance names the input class and lists its set (spellings · separators · encodings · paths · operators), never only the reported case.
- Generated output gains a sibling file → acceptance line: the code repo `.gitignore` covers it.
- Parity port justified by a measurement outside the repo → its reproduction harness rides the same dispatch; without it QA cannot close the behavior line.
- `type: decision` answered while the text the next version reads (PRD · discipline · `design.md` · `acceptance`) still states the old rule → it stays `open` until its apply ticket is `done`; the user's reply alone never closes it.
- `status: done` on an impl ticket only when the worker's return carries a commit hash and that commit is on the branch; no hash → it stays open.

## Shared
- `docs/<product>/features/<value>.md` or `docs/_shared/features/<value>.md` EXISTS (both → both, product wins) + a ticket carrying that `feature:` value → read it FIRST, before touching that feature.
- `status` is the whole enum. blocked / review / waiting-on-user / deferred-decision = narration inside an `open` ticket.
- Writing or reading any ticket key or frontmatter (an `acceptance` line included), raising a user fork, splitting or carrying over a ticket: `contracts/tickets.md` first; an `assignee: user` body: `contracts/user-tickets.md`.

## Done
- Done only with: build green · lint clean · typecheck clean · relevant tests green · acceptance verified against the ticket. `relevant` derives from the changed files — derivation, and the discipline/hook/override step: `contracts/definition-of-done.md`.
