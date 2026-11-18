---
name: patch-cycle
persona: po
when: "stage `idle`: a fix or split-off scope arrives · emergency `main` hotfix · stage `build`: a regression `main` carries"
model_floor: opus
effort: medium
---
# Patch cycle — ship a fix outside the round

Four openings, one machine. The first two assume the version shipped and Retro has run; the in-build and planned-slice ones do NOT — it runs while the round is still open, which is exactly why it goes through a parallel worktree instead of the round's scope. A bug found while stage is still `ship` is NOT this — that is the in-ship patch loop (PO habit lifecycle), which keeps po-state's version and stage; its redeploy still takes the next patch number.

## Post-close patch (`idle` → patch)
1. **Roll the patch, never a minor** — the product's `version` (`po-state.version`, or `products.<product>.version`) `v<N>.<m>[.<p>]` → `v<N>.<m>.<p+1>`; the first patch on a `v<N>.<m>` is `.1`. A scope deliberately split off (kept out so the next minor's gated goal stays clean) opens the SAME cycle — only the opening trigger differs.
2. **Same machine as a minor** — new `docs/<product>/tickets/v<N>.<m>.<p>/` dir, fix + auto-QA, confirm-gated deploy (`prdt deploy merge|push` tags `main` `v<N>.<m>.<p>`, `contracts/git.md`), live-verify.
3. **Lightweight retro, both openings** — one `wiki/log.md` line: what shipped + outcome-if-any, and for a split-off release also WHY it was split. NO `retro--` page and NO full `retro` sequence — that page exists to harvest a whole minor's cross-ticket learning, which a handful of tickets does not have.
4. **Close** — that product's stage back to `idle`.

## Rules
- Every opening ends in a deploy that tags `main`, so the release-notes rule applies — `retro` playbook, Rules: the `## <version>` RELEASES section AND the `<codeRoot>/README.md` pass are committed before the `place: deploy` decision is asked. A patch rarely moves what the README claims — then the pass writes nothing, which is a check, not a rewrite.
- Live-verify re-fail after a patch deploy → the in-ship patch loop (PO habit): the next patch number with its own decision, same ops ticket, no po-state roll.
- Ballooning past a small scope → call it and open the next minor instead.
- A fix wanted for an OLDER closed version is absorbed into the ACTIVE line — never a patch line branched off the closed tag (the updater delivers branch tips, not tags, so such a tag reaches nobody). If it cannot wait for the active line, take the hotfix path below.

## Planned slice first (stage `build`)
A slice of the open version, short to verify, shipped as a patch of the last shipped version before the open one closes.
1. Record (Define, or when asked): `type: ops` ticket in `docs/<product>/tickets/<last shipped>.<p+1>/`; `deps` = the slice tickets, which stay in the open version's folder and lanes; `acceptance` = what is measured after install · deploy.
2. Slice tickets merge to `dev` before other lanes' work, so row A's outside count stays 0; impossible → `prdt track open <T-NNN> --base main`.
3. Ship entry = a `<patch> readiness N/A-skip` line in `wiki/log.md`; po-state stays on the open version.
4. Deploy: the patch folder's `place: deploy` decision (`contracts/tickets.md`), added to the `ops` ticket's `deps`; on its close `git mv` the slice's `done` tickets into the patch folder, before `prdt deploy record`.

## In-build regression patch (stage `build`, worktree parallel)
Only when a regression fires while `po-state.stage` is `build` — not the in-ship patch loop (title paragraph above) and not the idle-only Post-close patch. The pair clause still bars every other mid-round discovery; this opening exists because a regression is unpaid scope already billed, not new scope. Both trigger questions must be YES, or it's backlog, full stop:
1. **Invalidates a prior version's claimed AC** — a closed version's PRD/AC says pass, and this regression is documented proof that claim is false right now on `main`, what installs follow. A regression only this round's `dev` commits carry is not this opening: `build-entry` §Exception, ticketed into the round.
2. **Waiting compounds the damage** — deferring to next round's close (a 2-round delay) makes it worse, not just later. A one-time inconvenience fails this.

Delivery is its OWN sequence — it does not run the Emergency hotfix steps below, whose step 1 cherry-picks from `dev`. Here the fix is written on `main` and `dev` never carries it, so the only movement is `main` → `dev`. It ends in the same place — same patch tag, same mergeback — and runs alongside the active round, never inside it:
1. `prdt track open <T-NNN> --base main` — the base is the `main` branch TIP (what installs actually follow), never the closed tag. Dispatch the fix with `[ctx].worktree` = the printed path. The active round's PO session keeps working the current version in parallel — the round never pauses.
2. The worktree worker's mandate stops at fix + commit on that worktree. It never pushes or tags — the contracts push gate (explicit user instruction) isn't satisfied by a worker's own judgment.
3. PO takes the committed fix and gets the user's confirm, then from the PO session: commit the `## <version>` RELEASES section on the track branch, merge it with `prdt track merge <T-NNN> --base main` (the flag every time — a bare `prdt track merge` is refused, nothing merged), open the patch folder's `place: deploy` decision with `target:` + row A rewritten to that merged `main` commit (`tickets new` reads `dev`), on the user's reply and consent `prdt deploy push <decision>`, and merge `main` → `dev` immediately — merge, never rebase, per the last rule below.

## Emergency `main` hotfix
ONLY when `dev` tip is not deployable and delivery cannot wait — installs on other machines follow `main`.
1. Cherry-pick the fix from `dev` onto `main`, adding the `## <version>` RELEASES section in that same change; ship it as In-build step 3 (decision `target:` = that commit, `prdt deploy push`).
2. Merge `main` → `dev` back immediately.
- The pre-push hook blocks `main` wherever it is active (`prdt doctor` installs or repairs that hook, and names it when it is inactive — a fresh clone starts with none). The only way through is `prdt deploy push <decision>`: it sets `ALLOW_MAIN_PUSH=1` on its own `main` push and that push's dry run only, after the decision · R1 · ship-entry checks, and drops a caller's. Never type `ALLOW_MAIN_PUSH=1` — the deploy guard refuses that prefix on any command, `prdt deploy` included — never export it or write it into a script or config. It marks intent, never consent: the contracts push gate (explicit user instruction) is satisfied FIRST and separately. A push still rejected (a hook prdt did not write · branch protection) → stop, surface it to the user, never a raw `git push`.
- Mergeback is a merge, never a rebase: when `dev` already carries the same change as its own commit, keep the duplicate — resolve any conflict in favor of `dev` and let the merge commit stand so `main` stays an ancestor of `dev`; never revert or rewrite either side to "dedupe".
