# prdt CLI part `doctor` (T-1585): `prdt doctor`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("doctor")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_doctor(_args):
    root = require_root()
    mt = load_messages()  # T-1521: the verdict lines
    st = read_json(root / ".prdt" / "po-state.json")
    con, tviol, _pages, _mpages = rebuild_index(root)
    # ROWS first, id-keyed map second (T-549). The map is what the deps/staleness
    # checks need — they ask questions ABOUT an id. Any check that measures
    # across version dirs must read the rows: an id present in two dirs collapses
    # to one entry in the map, and a check fed the map then sees a 1-dir span where
    # the rows hold 2 — a false SILENCE, the worst class available in the instrument
    # v1.8's goal is measured with.
    trows = [r for r, _, _ in (scan_tickets(root) or [])]
    tickets = {r["id"]: r for r in trows}
    droot = discipline_root()
    extra_repos = product_code_repos(root)[1:]   # T-1529: added products' own code repos

    # The roster. Order here IS the print order. The second element of every
    # entry is the DECLARED family (T-560) — the one thing a person adding a
    # check must not leave out, and the one thing the verdict refuses to guess.
    roster = [
        ("po-state shape", FAMILY_DE, lambda: po_state_warnings(st, root)),
        # T-1103: a half-moved docs layout (docs/_shared/ beside an old docs/tickets/) —
        # the error line of the approved screen set (layout-start: half).
        ("docs layout", FAMILY_DE, lambda: layout_doctor_warnings(root)),
        ("ticket index", FAMILY_PROJECT, lambda: [f"ticket: {v}" for v in tviol]),
        # Whether a duplicated id deserves its own warning was left open by T-549
        # and answered by T-551: it does, ONCE, from a dedicated check — never as
        # a side effect of a check whose subject is something else. Over the rows,
        # for the same reason: the id-keyed map is *defined* by collapsing an id,
        # so it is the one input in which this violation cannot be seen.
        ("duplicate ticket id", FAMILY_PROJECT, lambda: duplicate_ticket_id_warnings(trows)),
        # T-1588 (diagnosis v1.17 C4): a ticket in another product's folder — id prefix · open `also:`.
        ("cross-product ticket", FAMILY_PROJECT, lambda: cross_product_ticket_warnings(root, trows)),
        # T-1514: one 자투리 lane record per version — two hide which list the user chose.
        ("jatturi lane record", FAMILY_PROJECT, lambda: jatturi_record_warnings(trows) + jatturi_lookalike_doctor_warnings(trows)),
        # T-1608: open tickets in no lane (레인 미배정) while a lane record exists.
        ("lane unassigned", FAMILY_PROJECT, lambda: lane_unassigned_doctor_warnings(root)),
        # T-1543: lane record `bundles:` / bundle record shape · `carried:` entry shape (design §4 · §2).
        ("bundle records + carried", FAMILY_PROJECT, lambda: bundle_record_warnings(trows) + carried_entry_warnings(trows)),
        # T-1126: carve-out (2) switched off by a post-read check, or a result ref left undeleted.
        ("cloud tests", FAMILY_PROJECT, lambda: cloud_test_doctor_warnings(root)),
        *[(f"cloud tests ({', '.join(ps)})", FAMILY_PROJECT, lambda c=c: cloud_test_doctor_warnings(root, c))
          for ps, c in extra_repos],
        # T-685: same `fmt_ticket_body` transform `tickets fmt --check` reads —
        # advisory, never verdict-changing (a frame slip is a `tickets fmt`
        # away, not a discipline↔execution mismatch); silent on any ticket
        # created before the frame's landing date.
        ("ticket frame", FAMILY_PROJECT, lambda: ticket_frame_warnings(root, trows)),
        # T-1258: advisory — a decision closed after landing without outcome ### why (T-1831: why only).
        ("decision outcome keys", FAMILY_PROJECT, lambda: decision_outcome_key_warnings(root, trows)),
        ("decision place (T-1497)", FAMILY_PROJECT, lambda: decision_place_warnings(root, trows)),
        # T-1424 K3: same `ticket_context_report` `tickets fmt --check` prints — advisory.
        ("ticket context", FAMILY_PROJECT, lambda: ticket_context_warnings(root, trows)),
        # T-1566: what shipped (DEPLOY.md · origin/main) against the deploy decisions and po-state (design §3.1).
        ("shipped version", FAMILY_PROJECT, lambda: shipped_version_warnings(root, st)),
        # T-1440: same `effect_report` `tickets fmt --check` prints — advisory (the close refusal is the gate).
        ("effect check", FAMILY_PROJECT, lambda: effect_check_warnings(root, trows)),
        ("ticket deps + staleness", FAMILY_PROJECT, lambda: ticket_graph_warnings(root, tickets)),
        ("stage signals", FAMILY_PROJECT, lambda: stage_signal_warnings(st, tickets, project_line_names(root), root)),
        ("ticket dependency cycle", FAMILY_PROJECT, lambda: ticket_cycle_warnings(tickets)),
        *([("products", FAMILY_DE,
            lambda: line_config_warnings(root) + prd_line_layout_warnings(root, st))]
          if project_declares_lines(root) else []),
        # artifacts — version-bucket placement + manifest registration (T-512).
        # Supersedes the referencing-ticket scan, which was never the checkable
        # condition: it missed a file naming its own ticket in its title, and it
        # cleared a file only because a LATER round's ticket happened to cite it.
        ("artifact placement", FAMILY_PROJECT, lambda: all_artifact_placement_warnings(root)),
        # PRD layout — one file per closed version · one open section in PRD.md ·
        # a stub for a tickets-only round · the gap a ticket dir with no record
        # leaves (T-657). Fires on the pre-migration shapes too (history.md lump,
        # several `## v` sections in PRD.md) — measured 2026-09-18: ntf-pm ran
        # 8 days in the second shape with no tool saying so.
        #
        # FAMILY_DE, not FAMILY_PROJECT (T-657 QA, 2026-09-22): the acceptance
        # line reads "a check FAILS when a closed version section is found
        # anywhere other than its per-version file", and only this family's
        # findings reach `violations=` — a 5-warning fixture printed five ⚠
        # lines beside a tail still reading `violations=0`. Every line this
        # check emits is disk disagreeing with a sentence in contracts §Fixed
        # paths, which is precisely this family's question.
        ("PRD layout", FAMILY_DE, lambda: prd_layout_warnings(root, st)),
        # main-push block: install where it is ours to write, report where it is not (T-481)
        ("main-push block", FAMILY_DE, lambda: prepush_warnings(root)),
        # promotion path: read the repo's own policy, report where it differs from
        # the discipline default (T-506)
        ("git promotion path", FAMILY_DE, lambda: promotion_warnings(root)),
        # README staleness at the newest cut tag (T-589, retro.md/patch-cycle.md
        # §Rules 37e98bf): discipline↔execution, not project — the rule tests
        # whether what ships agrees with what the README claims, the same
        # question every other FAMILY_DE check asks.
        ("readme vs shipped tag", FAMILY_DE, lambda: readme_stale_at_tag_warnings(root)),
        ("release notes vs cut tags", FAMILY_PROJECT, lambda: release_notes_gap_warnings(root)),
        # T-1529: the same four checks for every added product's own code repo (a product sharing a
        # repo is read once, under the repo's first product)
        *[chk for ps, c in extra_repos for chk in (
            (f"main-push block ({', '.join(ps)})", FAMILY_DE, lambda c=c: prepush_warnings(root, c)),
            (f"git promotion path ({', '.join(ps)})", FAMILY_DE, lambda c=c: promotion_warnings(root, c)),
            (f"readme vs shipped tag ({', '.join(ps)})", FAMILY_DE, lambda c=c: readme_stale_at_tag_warnings(root, c)),
            (f"release notes vs cut tags ({', '.join(ps)})", FAMILY_PROJECT,
             lambda c=c: release_notes_gap_warnings(root, c)))],
        # T-1581: a `deploy` object `prdt deploy` would refuse (deploy design §2.1)
        ("deploy config", FAMILY_PROJECT, lambda: deploy_config_warnings(root)),
        # meta backup lag + drift + fixed-path parity (T-428)
        ("meta backup lag", FAMILY_PROJECT, lambda: meta_backup_lag_warnings(root)),
        ("meta drift", FAMILY_PROJECT, lambda: meta_drift_warnings(root)),
        ("meta allowlist parity", FAMILY_PROJECT,
         lambda: [w for w in [meta_allowlist_parity_warning()] if w]),
        ("meta exclude parity", FAMILY_PROJECT,
         lambda: [w for w in [meta_exclude_parity_warning()] if w]),
        # feature seam — orphan specs · pending promotion judgments · stale
        # non-promotion records (T-548). `feature:` is a grouping key: a value with
        # no spec file is legal, so what is reported is a judgment left pending,
        # never a missing file (T-547 §6). T3 is a span ACROSS version dirs, so it
        # is computed over the rows T-547 §2 names, never over the id-keyed map.
        ("feature seam", FAMILY_PROJECT, lambda: feature_seam_warnings(root, trows)),
        # edge value checks E2 · E3 · E5(unknown-relation-key) · E6 (T-674 slice 2a) —
        # design linkage-design.md §2. project family: a stray value here is data a
        # person fixes in the md, never prdt's own discipline↔execution mismatch.
        ("wiki ticket edge (E2)", FAMILY_PROJECT, lambda: wiki_ticket_edge_warnings(root, tickets)),
        ("wiki version edge (E3)", FAMILY_PROJECT, lambda: wiki_version_edge_warnings(root, st)),
        ("ticket relation key (E5)", FAMILY_PROJECT, lambda: ticket_relation_key_warnings(root, trows, st)),
        ("artifact ticket edge (E6)", FAMILY_PROJECT, lambda: artifact_ticket_edge_warnings(root, tickets)),
        # P1 (prd form) · E4 (prd_item edge) — T-674 slice 2b, design §2.4 /
        # T-663 Outcome literals. Project family, same posture as E2-E6 above.
        ("PRD form (P1)", FAMILY_PROJECT, lambda: prd_form_warnings(root, st, tickets)),
        ("prd_item edge (E4)", FAMILY_PROJECT, lambda: prd_item_edge_warnings(root, st, trows)),
        # T-992: advisory — share of tickets without prd_item per open version.
        ("prd_item coverage", FAMILY_PROJECT, lambda: Advisory(prd_item_coverage_notes(root, st, trows))),
        # W7 (T-674 slice 2d, design §2.2 A(a) / §2.7) — report-only, same
        # FAMILY_PROJECT posture as the edge-value checks above: a commit after
        # close can be a legitimate fix, never a discipline↔execution mismatch.
        ("ticket close drift (W7)", FAMILY_PROJECT, lambda: ticket_close_drift_warnings(root, tickets)),
        # design-token name check (T-689 slice 2, design.md §0.8): a doc-cited
        # token name absent from the tokens: file, or a missing ds_html: file
        # — data a person fixes in design.md, same posture as the edge-value
        # checks above, never a discipline↔execution mismatch.
        ("design token names", FAMILY_PROJECT, lambda: design_token_name_warnings(root)),
        # accumulated per-case rebuilds of an expensive shared test setup (T-537).
        # Static count of a SHAPE, never a timing run — the habit and the code-review
        # check cover the write and the diff; this layer covers the only view neither
        # has, the accumulation across files and rounds that no single diff shows.
        ("test setup rebuild", FAMILY_PROJECT, lambda: test_setup_rebuild_warnings(root)),
        # wiki — project store, then the machine store (§8b) it now searches alongside
        ("wiki lint", FAMILY_PROJECT, lambda: wiki_lint(root)),
        # T-664: any wiki page's `single_site` frontmatter names it the one
        # citation site for a fact — this rule knows nothing about the fact
        # itself, only the shape. FAMILY_PROJECT: a restated line is data a
        # person fixes in the md, same posture as the edge-value checks above.
        ("wiki-single-site", FAMILY_PROJECT, lambda: wiki_single_site_warnings(root, trows)),
        ("machine wiki", FAMILY_PROJECT, lambda: machine_wiki_warnings()),
        # resident VM/docker state — report only, never act (T-592). FAMILY_DE,
        # not FAMILY_PROJECT: this detects the missed case of T-591's discipline
        # rule (the booting persona stops what it started) — a resource still
        # resident past the threshold IS a discipline↔execution mismatch, and
        # filing it here is also what makes an absent `lume`/`docker` print as
        # "could not look" via the existing Skipped precedent (FAMILY_PROJECT
        # checks have no such print path — none of them ever return Skipped).
        ("resident machine resources", FAMILY_DE, lambda: resident_machine_resource_warnings()),
        # T-680 S4: an unresolved failed stop, same family/reasoning as the
        # check just above (a resource this discipline's own duty never
        # finished stopping).
        ("resource stop failures", FAMILY_DE, lambda: resource_stop_failure_warnings()),
        # dead discipline-path citations in live SoT docs (T-535) — wiki lint only
        # resolves [[wikilink]] targets inside docs/wiki/, this covers plain-path
        # citations everywhere else a persona habit/bookshelf doc or design.md makes one
        ("dead discipline-path citations", FAMILY_DE, lambda: dead_discipline_path_warnings(root)),
        # C2 (design linkage §2, T-674 slice 2c) — shared discipline text
        # (doctrine/contracts/habit/playbooks) may never cite a machine-store
        # page by name; `overrides/` is exempt (inherently machine-scoped).
        # Advisory (T-674 slice 2c follow-up): design linkage §2 C2 says
        # "doctor warns" — a ⚠ line, never a FAMILY_DE violation.
        ("discipline machine-page citation", FAMILY_DE, lambda: discipline_machine_citation_warnings(droot)),
        # override caps + cross-layer duplicates (§8b)
        ("override caps", FAMILY_DE, lambda: override_warnings(root)),
        # T-1439: hooks.conf lines no hook obeys (a floor hook named, unknown key, bad value, project meta-backup on)
        ("hook settings", FAMILY_DE, lambda: hook_conf_warnings(root)),
        # T-609: beside the cap that counts lines, the check that reads them — a line that
        # only says where a rule came from (label · ticket id · date · tally)
        ("override history lines", FAMILY_DE, lambda: override_history_warnings(root)),
        # register object — file legality as the resolver sees it + body budget (T-586)
        ("register", FAMILY_DE, lambda: register_warnings(droot)),
        # hook roster parity + governor fire evidence (T-445 / T-491)
        ("hook roster + governor fire", FAMILY_DE, lambda: hook_registration_warnings()),
        # a basename registered more than once on one event (T-645) — the
        # existence check above cannot see a DOUBLED roster, only an absent one
        ("hook roster duplicates", FAMILY_DE, lambda: hook_roster_duplicate_warnings()),
        # a registered command whose absolute path is gone (T-640) — independent of
        # the mirror: the basename check above cannot see a dead PATH
        ("hook command targets", FAMILY_DE, lambda: hook_dangling_command_warnings()),
        # statusline registration — user + project-level (T-500)
        ("statusline registration", FAMILY_DE, lambda: statusline_warnings(root)),
        # viewer generator (T-868) — node · checkout · cli.mjs · packages/viewer inputs (T-871);
        # FAMILY_PROJECT: a missing local dependency is this machine's setup, not a
        # discipline↔execution mismatch, so it never moves the verdict tail.
        ("viewer generator", FAMILY_PROJECT, lambda: viewer_doctor_warnings()),
        # T-608: the installed copy's origin commit — dirty / non-git / unrecorded warn (screen v1.18 §4)
        ("install origin", FAMILY_DE, lambda: install_origin_warnings()),
        # prdt script mirror↔repo drift (T-507 follow-up) — independent of whether a
        # discipline mirror exists at all.
        ("prdt script mirror drift", FAMILY_DE, lambda: prdt_script_drift_warnings()),
        ("bin helper modules", FAMILY_DE, lambda: bin_helper_warnings()),
        # T-977: a broken project word list is skipped by the write-time hook
        ("project word list", FAMILY_PROJECT, lambda: wordlist_project_warnings(root)),
        # T-1304: a broken canon entry is skipped by the hook too — say so here
        ("canon word list", FAMILY_DE, lambda: wordlist_canon_warnings()),
        # meta-cli bridge (dist/bin/meta-cli.cjs) behind packages/core/src (T-731) —
        # a BUILD staleness, not a mirror-content diff like the three checks
        # around it, but the same family: a committed fix binds nothing until
        # something rebuilds the artifact that actually runs.
        ("meta-cli bridge staleness", FAMILY_DE, lambda: meta_bridge_staleness_warnings()),
        # hook mirror↔repo drift (T-532) — same independence from droot: the hooks
        # mirror lives at a fixed prdt_home()/hooks path, not behind
        # discipline_root()'s mirror-vs-repo-fallback preference.
        ("hook mirror drift", FAMILY_DE, lambda: hook_mirror_drift_warnings()),
        # agent stubs `agents/prdt-*.md` — the fourth discipline surface (T-578):
        # installed↔repo drift (violation, like the two mirror checks above),
        # per-stub byte budget (advisory, like `discipline line caps`), and the
        # stub↔discipline-tree duplicate sweep (violation, the override
        # cross-layer duplicate's key at sentence grain).
        ("agent stub mirror drift", FAMILY_DE, lambda: agent_stub_drift_warnings()),
        ("agent stub size budget (editorial)", FAMILY_DE, lambda: agent_stub_budget_warnings()),
        ("agent stub duplicates vs discipline", FAMILY_DE, lambda: agent_stub_duplicate_warnings(droot)),
        # mirror↔repo content drift (T-507) — before the caps check so a stale
        # mirror is reported even when it happens to still be within cap
        ("discipline mirror drift", FAMILY_DE, lambda: discipline_mirror_drift_warnings(droot)),
        ("discipline menus", FAMILY_DE, lambda: discipline_caps_warnings(droot)),
        # line caps are an editorial guide (advisory) since T-577 — bytes gate delivery
        ("discipline line caps (editorial)", FAMILY_DE, lambda: discipline_line_caps(droot)),
        # byte budgets beside those line caps — a real gate (T-701): closes the
        # exact hole T-577 named (growth folded inside a line passes the line
        # cap unseen) by checking bytes directly, per document and per persona.
        ("discipline byte caps", FAMILY_DE, lambda: discipline_byte_caps(droot)),
        # T-609: history lines in the session-start discipline set, beside its caps
        ("discipline history lines", FAMILY_DE, lambda: discipline_history_warnings(droot)),
        # what actually reaches a session: parts needed vs hook slots registered (T-577)
        ("discipline delivery", FAMILY_DE, lambda: discipline_delivery_warnings(droot)),
        ("discipline delivery headroom", FAMILY_DE, lambda: discipline_delivery_headroom(droot)),
        # T-1552: every registered moment names a hook that is installed + registered
        ("moment registry", FAMILY_DE, lambda: moment_hook_warnings(droot)),
        ("override moment marks", FAMILY_DE, lambda: override_mark_warnings(root, droot)),
    ]

    records = [doctor_record(name, family, fn()) for name, family, fn in roster]
    warns = [w for r in records for w in r["warnings"]]

    for w in warns:
        print(w if w.startswith("✗ ") else f"⚠ {w}")
    summary = discipline_delivery_summary(droot)
    if summary:
        print(summary)
    for line in moment_fire_notes(droot):   # T-1552: informational, not counted
        print(line)
    inst_line = install_origin_line()   # T-608: clean / behind; the warning states print above as ⚠ lines
    if inst_line:
        print(inst_line)
    for line in override_origin_lines():   # T-1736: which override lines came from the package default
        print(msg(mt, "doctor.line", line=line))
    iph_line = iphone_machine_line(root)   # T-1620: informational, never counted in violations
    if iph_line:
        print(msg(mt, "doctor.line", line=iph_line))   # doctor has two line kinds: `⚠ ` findings and `doctor: ` lines
    for line in doctor_verdict_lines(records):
        print(line)
    # T-608: the tail counts violations only — an Advisory prints its ⚠ line but never ends the clean verdict
    nviol = sum(r.get("violations", len(r["warnings"])) for r in records)
    print(msg(mt, "doctor.verdict.clean") if not nviol else msg(mt, "doctor.verdict.warnings", n=nviol))
