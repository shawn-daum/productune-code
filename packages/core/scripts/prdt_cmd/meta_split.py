# prdt CLI part `meta_split` (T-1585): meta split allowlist · exclude defaults (T-365)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("meta_split")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── meta split (T-365 · PRD §v1.2 경계 결정 1·3 · v1.3 설계 결정 2·3·4) ──────────
# Two git repos, one project tree. The CODE repo (`.git`, at codeRoot) tracks
# everything under codeRoot; the META repo (`.prdt/meta.git`, work-tree =
# projectRoot) tracks ONLY the meta allowlist. v1.3 physically splits the two:
# code work-tree = `<projectRoot>/<code.dir>`, meta work-tree = projectRoot
# (unchanged). PRD §v1.3 설계 결정 2 retired the code `.gitignore` managed block —
# meta is physically absent from codeRoot when split (§3: meta `info/exclude`
# lists `<code.dir>/`), and legacy staging is ignore-immune, so prdt no longer
# manages the code `.gitignore` at all (doctrine #2 — one less owned surface).
# Parity SoT: packages/core/src/git-workflow/meta-git.ts (allowlist / exclude /
# stageAllowlist) + state/project-kind.ts (codeRoot / codeDirName /
# isPhysicallySplit "THE CONTRACT"). The three implementations (core TS · this
# CLI · GUI project-paths.ts) MUST resolve projectRoot/codeRoot identically (T-377).

# Byte-parity with core's DEFAULT_META_ALLOWLIST (meta-git.ts) — see its
# T-427 audit comment for the include/exclude rationale per contracts.md's
# Fixed paths table: docs/design.md + docs/features IN (T-476 — one row);
# docs/DEPLOY.md, docs/testing.md etc. project-local, NOT contracts-fixed,
# so left out of the shared default.
META_ALLOWLIST_DEFAULT = [".prdt", ".productune", "briefs", "docs/design.md",
                          "docs/features", "docs/prd", "docs/tickets", "docs/wiki",
                          "docs/designer", "docs/developer", "docs/po", "docs/qa",
                          "docs/artifacts", "docs/retrospectives", "docs/archive"]
# Byte-parity with core's DEFAULT_META_EXCLUDE (meta-git.ts) — this is the list
# `prdt init` writes verbatim into the meta repo's `info/exclude`, so a machine
# with no node bridge (dist/bin/meta-cli.cjs) relies on THIS copy alone; the TS
# self-heal (ensureMetaExclude) never runs there to paper over a stale entry.
# `.return-flags.json` (T-513, was T-490 slice 3 TS-only): the return-flags
# queue is a sibling ephemeral runtime file to index.db/turns.jsonl/etc. and
# must never land in meta history on EITHER side.
# `.return-gate-pending.json` (T-655, mirrors meta-git.ts's own T-655 audit
# comment): same class as `.return-flags.json` above — a cross-invocation
# bridge (remember_block/recall_block) keyed by agent_id, capped, and POPPED
# on read, so no history is lost by excluding it. Its siblings
# `.return-gate-schema.json` and `.return-gate.jsonl` are deliberately NOT
# excluded here either (per-file verdict, not one answer for all three): the
# schema file is a one-time boundary marker the jsonl log needs to interpret
# its own rows, and the jsonl itself is append-only re-ask/repair-rate HISTORY
# (T-553/T-622/T-634) — the one entry in this list that must survive to be
# reconstructable, the opposite failure mode this list otherwise guards
# against.
# `scratch/` (T-648): qa/habit.md puts verification screenshots and ad-hoc
# harness files at `.prdt/scratch/`. `.prdt` is allowlisted wholesale, so
# without this entry every screenshot became a permanent meta commit, pushed
# off the machine by the one push that needs no per-push consent (the meta
# backup carve-out). The round-end scratch cleanup does not cover this: a
# `blocked` verdict leaves scratch standing by design, and the autosave tick
# runs every turn, so the deletion structurally loses the race.
# `po.lock` / `gui-bootstrap.json` / `update-state.json` (T-648 sibling
# judgment): all three are ephemeral machine/legacy markers with no history
# value — `po.lock` is a dead legacy-detection marker (only ever read, never
# written, by current code: see gui/electron/ipc/project.ts), and the other
# two are per-machine bootstrap/update-check state that always resolves under
# the HOME `.prdt` (never a project's), so excluding them here is pure
# defense-in-depth for the degenerate case where a project root coincides
# with home.
# `layout-apply.inprogress` (T-1105): the half-move marker `prdt layout migrate
# --apply` plants for its own run. A meta autosave tick after a kill must not
# commit the half-move together with the marker — that would move HEAD off the
# layout commit and break --undo's guard. Ephemeral by design (cleared on
# success / --undo), so no history is lost by excluding it.
# meta_exclude_parity_warning() below lints this against meta-git.ts's copy —
# see META_EXCLUDE_KNOWN_DIVERGENCE for the two reviewed, intentional gaps
# (`worktrees/` / `meta.git/`) that check must name rather than flag as drift.
META_EXCLUDE_DEFAULT = ["meta.git/", "index.db", "turns.jsonl", "sessions.json",
                        ".cost-*.json", ".subagent-gate.json", "worktrees/",
                        ".return-flags.json", ".return-gate-pending.json",
                        "scratch/", "po.lock",
                        "gui-bootstrap.json", "update-state.json",
                        "layout-apply.inprogress"]
