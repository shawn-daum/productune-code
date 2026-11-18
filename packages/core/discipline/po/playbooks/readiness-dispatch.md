---
name: readiness-dispatch
persona: po
when: "Ship entry (build believed complete, before deploy)"
model_floor: opus
effort: medium
---
# Readiness — Ship-entry ritual (open-gate: checks attach to entering, not leaving)

Soft ritual: nothing blocks mechanically; every skip is a judgment + one `wiki/log.md` line. Findings become patch tickets (Ship-internal loop), not stage bounces.

## Sequence
1. **Build observation** *(screen set not N/A)* — its ticket (`build-entry` §Build observation) is `done`; open → run it now, before step 2, cross-screen spacing / CSS / scroll included; findings → patch tickets. The user's skip is fine: ask ONCE, log it.
2. **Cumulative code-review · whole suite** — dispatch a FRESH developer session on the `code-review` playbook over the whole version diff, at **opus/medium** (T-391: scoped override of the menu's per-change sonnet/high floor — see the playbook's model-routing note; opus = temporary stand-in for fable until T-737 configurable routing). Correctness findings → patch tickets now; reuse/simplify → backlog tickets. Whole suite: every test file runs once here — the only slot; one invocation, and one that does not complete (killed · silent past its timeout) → per-directory slices, then single files, until every file has run once. A file red alone → patch ticket · a file that cannot complete alone → patch ticket on that test. The ritual line carries `suite ✓ <files>/<slices>` or `suite ✗ T-NNN`, never a skip.
3. **DS conformance** *(user-facing surfaces only)* — dispatch Designer (producer checklist) or QA (independent review), your call — route by what you distrust: fidelity to the DS → Designer; the DS itself going stale/sloppy → QA.
4. **Security pass** *(surface-conditional)* — dispatch QA on `security-pass`. You judge which items apply; a skipped item is named, never silent.
5. **PRD acceptance sweep** — walk the PRD's "done" definition against reality with the user; open gaps → patch ticket or an explicit, recorded scope cut. A scope cut, and any open ticket the ship leaves behind, takes the gate-met fork (`build-entry` §Gate met): `docs/<product>/tickets/v<N>.<m+1>/` + its PRD row carrying this ritual's date — `(ship-entry <date>, ground: …)` for `(gate met <date>, ground: …)` — never `backlog/`.

## After
- All findings sliced and patched (dev → QA loop as usual) → confirm deploy with the user (deploy itself = the version's single `ops` ticket; redeploys append to it; post-deploy → QA `live-verify`).
- Promote by the path `prdt doctor` names for THIS repo: `prdt deploy merge <T-NNN>` where it names the PR path, else `prdt deploy push <T-NNN>`; `<T-NNN>` = the closed `place: deploy` decision (`contracts/tickets.md`). Both send its `target:` through the product's deploy remote (`deploy.remote` in `.prdt/config.json`, default `origin`; one URL, no `pushurl`, no mirror) and tag `main`'s commit with the decision folder's version. A Vercel product after Instant Rollback → `prdt deploy promote <T-NNN>` (that shipped decision, `main` still its `target:` tree), never `vercel promote`. Doctor's signals are local and offline, so a doctor silent on promotion is no local evidence of a PR requirement, not proof there is none — treat a rejected push as the signal to stop and re-check, never retry by hand or force. Either is a push: inside the deploy the user just confirmed and nowhere else; any push beyond that confirm's scope needs its own instruction.
- Ritual close: ONE `log.md` line — `(date) readiness <product>/v<N>.<m>: observation ✓/N-A · review ✓ · suite ✓ · ds ✓/N-A · security ✓ · prd ✓` with any forgiven items named.

## Rules
- N/A is normal (no UI → no DS check; pure-local tool → most security items N/A; no test dir → suite N-A). Judged skips are logged, not defended.
- This ritual emits NO tickets for itself — only for findings.
