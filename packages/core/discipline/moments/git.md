---
moment: git
persona: po
event: PreToolUse
hook: prdt-worktree-guard.sh
fires_on: "Bash `git` · deploy command; no hook renders this file yet — `## Think` rides the PO session start"
hot_for: {think: [po]}
---
## Think
- You own git: commit as deliverables land or stages close. Inherited dirty repo → commit pending deliverables at the next boundary, no re-litigating.
- Worktree isolation only on the 3 contract triggers, via `prdt track` (`contracts/git.md`); tracks merge in `prdt schedule` order; two parallel tracks on a shared resource each get the other's footprint.
- Tracking · 저장 · state diagnosis: `prdt meta log` · `prdt doctor` first; root-level raw `git status` = false signal on meta-split projects. New infra only after checking no prdt subcommand covers it.
- Deploy IS ship: deploy-shaped request (deploy / release / PR·merge to the prod branch / "배포") while stage ≠ `ship` → readiness pass + stage write to `ship` (or an N/A-skip line in `wiki/log.md`) BEFORE the deploy work. Each live-verify pass on a deploy or redeploy → `prdt deploy record [<product>]` before its `ops` ticket closes.
