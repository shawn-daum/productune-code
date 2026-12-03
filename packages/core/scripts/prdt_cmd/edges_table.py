# prdt CLI part `edges_table` (T-1585): doctor: edges table · C1/C2 (T-674 slice 2c)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("edges_table")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: edges table · C1/C2 (T-674 slice 2c) ──────────────────────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §4 · §2 (C1/C2). This
# slice adds the ONE thing every prior slice deliberately deferred: a derived
# `edges` table in `.prdt/index.db` materialising E1·E2·E3·E4·E5·E6 (never
# hand-maintained — `rebuild_edges` is the only writer, called from both the
# cold `derive_all_slices` path and the explicit `rebuild_index` re-derive,
# same dual-call shape `tickets`/`wiki_pages` already have). `resolved` reuses
# each edge's own doctor-warning predicate (E1-E6 above) — never a second
# notion of "exists". `rel='cites'` (C1) is in the CHECK domain per design §4
# but this slice writes no `cites` rows — dispatch acceptance lists exactly
# six rels (feature · ticket · version · deps · artifact_ticket · prd_item).
#
# C1 widens `wiki_lint`'s `[[…]]` scan to docs/prd/** and docs/tickets/** (dead
# links + live citations of a superseded page, excluding the `### 이 버전이
# 뒤집은 것 (reversed)` section's rows from the superseded half only — a
# reversed row's target is EXPECTED to be superseded, T-663 handoff). C2 lets
# a `[[machine:<page>]]` citation resolve against the machine store anywhere
# wiki_lint runs (fixing the same gap inside docs/wiki/** itself), and adds a
# separate doctor check: shared discipline text (doctrine/contracts/habit/
# playbooks — never `overrides/`, which is inherently machine-scoped) may
# never cite a machine-store page by name (T-619: a shared `smoke` playbook
# line sent a dead machine-page pointer to another machine).


def _edge_rows(root, trows, tickets, pages, st):
    """[(src, rel, dst, resolved)] for E1·E2·E3·E4·E5·E6 — a pure function of
    already-scanned rows/pages/state, so it costs nothing extra to run from
    the cold index-derive path. Reuses the exact predicate each edge's own
    doctor warning already tests (wiki_ticket_edge_warnings / _version_edge /
    ticket_graph / artifact_ticket_edge / prd_item_edge above) rather than a
    second "does this resolve" definition."""
    root = Path(root)
    rows = []
    cfg = read_json(root / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    vocab, _probs = read_feature_vocab(cfg)
    alias_owner = set()
    if vocab:
        for ent in vocab.values():
            alias_owner.update(ent["aliases"])
    versions = version_set_from_disk(root, st)
    prd_item_cache = {}

    for t in trows:
        tid = t["id"]
        fv = t.get("feature")
        if isinstance(fv, str) and fv.strip():
            fv = fv.strip()
            resolved = 1 if (vocab is None or fv in vocab or fv in alias_owner) else 0
            rows.append((tid, "feature", fv, resolved))
        for d in t.get("deps") or []:
            if isinstance(d, str) and d.strip():
                d = d.strip()
                rows.append((tid, "deps", d, 1 if d in tickets else 0))
        fm, _ = parse_frontmatter(root / t["path"])
        raw = fm.get("prd_item")
        if isinstance(raw, str) and raw.strip():
            raw = raw.strip()
            m = PRD_ITEM_RE.match(raw)
            if not m:
                rows.append((tid, "prd_item", raw, 0))
            else:
                version_str, key = m.group(1), m.group(2)
                if version_str not in prd_item_cache:
                    prd_item_cache[version_str] = _prd_item_keys_for_version(root, st, version_str)
                rows.append((tid, "prd_item", raw, 1 if key in prd_item_cache[version_str] else 0))

    for pg in pages:
        tk = pg.get("ticket")
        # one id, or a list of ids (T-1723) — one edge per id
        for tv in ([tk] if isinstance(tk, str) else tk if isinstance(tk, list) else []):
            if not (isinstance(tv, str) and tv.strip()):
                continue
            tv = tv.strip()
            resolved = 1 if (TICKET_ID_RE.match(tv) and tv in tickets
                             and tickets[tv]["status"] != "dropped") else 0
            rows.append((pg["name"], "ticket", tv, resolved))
        vv = pg.get("version")
        if isinstance(vv, str) and vv.strip():
            vv = vv.strip()
            k = _version_id_canon(vv)
            rows.append((pg["name"], "version", vv, 1 if k is not None and k in versions else 0))

    for _prod, (bucket, relp), e in _all_artifact_entries(root):
        tv = e.get("ticket")
        if tv is None:
            continue
        tv_str = tv.strip() if isinstance(tv, str) else str(tv)
        resolved = 1 if (isinstance(tv, str) and TICKET_ID_RE.match(tv_str)
                         and tv_str in tickets) else 0
        rows.append((f"{bucket}/{relp}", "artifact_ticket", tv_str, resolved))
    return rows


def rebuild_edges(root, con, trows, tickets, pages, st):
    """The only writer of `edges` — DELETE + re-INSERT, whole table, every
    time (same "derived, never hand-maintained" posture as `reindex_tickets`)."""
    con.execute("DELETE FROM edges")
    rows = _edge_rows(root, trows, tickets, pages, st)
    con.executemany("INSERT INTO edges VALUES (?,?,?,?)", rows)
    con.commit()
    return rows


def _reversed_section_lines(text):
    """Line numbers (1-based) inside the ONE `### 이 버전이 뒤집은 것
    (reversed)` section of `text`, if it has one — same heading-to-next-H3
    span P1 grades (design linkage §2.4, `_prd_reversed_section_warnings`).
    A citation in this range is an EXPECTED superseded reference — the
    section's whole point is naming what this round overturned — so C1's
    superseded-citation warning excludes these lines; the dead-link half
    still applies everywhere (a reversed target must still exist)."""
    lines = _md_structural_lines(text)
    heading_ln = next((ln for ln, line in lines if line == PRD_REVERSED_HEADING), None)
    if heading_ln is None:
        return set()
    later_h3 = sorted(ln for ln, line in lines if ln > heading_ln and line.startswith("### "))
    end_ln = later_h3[0] if later_h3 else None
    return {ln for ln, _ in lines if ln > heading_ln and (end_ln is None or ln < end_ln)}


def _prd_and_ticket_files(root):
    root = Path(root)
    out = []
    for _prod, prd_dir in product_docs_dirs(root, "prd"):   # T-1214: every product's PRD
        if (prd_dir / "PRD.md").is_file():
            out.append(prd_dir / "PRD.md")
        if (prd_dir / "versions").is_dir():
            out += sorted((prd_dir / "versions").glob("*.md"))
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if tdir.is_dir():
            out += sorted(tdir.rglob("T-*.md"))
    return out



# Fenced ``` … ``` blocks are already dropped by `_md_structural_lines` before
# a line ever reaches here. That misses the other shape docs/tickets/** backlog
# scripts quote a bash idiom in: a single-backtick inline code span on an
# ordinary prose line (e.g. `` `[[ "${BASH_SOURCE[0]}" == "$0" ]]` `` or
# ``` `^[[:space:]]*status:` ```, measured 2026-09-23 across docs/tickets/v0.4
# and v0.5 backlog tickets) — `[[` there is bash test/glob syntax, not a
# wikilink, and must never be scanned as one. Dropping the span outright (not
# just unwrapping it) also means a *literal* `[[decision--x]]` shown as a code
# example reads as prose-quoted-as-code, never as a real citation — the same
# treatment a fenced block already gets.
_INLINE_CODE_SPAN_RE = re.compile(r"`[^`\n]+`")


def prd_ticket_link_warnings(root):
    """C1 — widen the `[[…]]` scan to docs/prd/** (PRD.md + closed
    versions/*.md) and docs/tickets/** (design linkage §2 C1): dead links
    (target resolves to neither store) and a live citation of a superseded
    page. A `machine:` prefixed target resolves against the machine store
    (§2 C2) — the same resolution the fix to `wiki_lint` below gives
    docs/wiki/** links. Real cases this catches (design §2 C1, measured
    2026-09-22): `PRD.md` citing superseded `decision--gui-round-v1.10`
    (outside the reversed section) · `versions/v1.9.md` citing superseded
    `decision--prd-single-file` and `decision--gui-round-v1.10`."""
    root = Path(root)
    prods = project_products(root)
    views = {}   # T-1218: a file in docs/<p>/ resolves bare names in p's view, never the current product's

    def proj_view(f):
        p = _product_from_docs_path(root, f, prods)
        if p not in views:
            views[p] = wiki_name_map(scan_wiki(root, p))   # T-1703: `[[<page>]]` of a chunk directory resolves
        return views[p]
    mach_pages = wiki_name_map(scan_machine_wiki())
    warns = []
    for f in _prd_and_ticket_files(root):
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        proj_pages = proj_view(f)
        reversed_lines = _reversed_section_lines(text)
        rel = f.relative_to(root)
        for ln, line in _md_structural_lines(text):
            for target in WIKILINK.findall(_INLINE_CODE_SPAN_RE.sub("", line)):
                machine = target.startswith(MACHINE)
                store = mach_pages if machine else proj_pages
                pg = store.get(target)
                if pg is None:
                    label = "machine wiki" if machine else "wiki"
                    warns.append(f"{rel}:{ln}: [[{target}]] does not exist ({label})")
                elif pg["status"] == "superseded" and ln not in reversed_lines:
                    warns.append(f"{rel}:{ln}: cites superseded [[{target}]]")
    return warns


# Real page-name shape only — `machine:fact--<page>` (a template placeholder,
# curate-wiki.md) and `machine:fact--*` (a wildcard, inject-edit.md) both stay
# unmatched on purpose, so a teaching example does not misfire. Separator class
# is `[.-]` (T-663's revision, PRD_REVERSED_ROW_RE) — this is a page-name match
# too, so a dotted slug (`decision--v1.10-structure-round`) must resolve here
# the same way it does everywhere else this slice matches page names.
MACHINE_WIKI_CITE_RE = re.compile(
    r"\bmachine:(?:decision|fact|learning|feature|retro|term)--[a-z0-9]+(?:[.-][a-z0-9]+)*\b")


def _shared_discipline_docs(droot):
    """doctrine.md (one level ABOVE the discipline mirror, `prdt_home()`-
    sibling — same layout the repo checkout uses: `packages/core/doctrine.md`
    beside `packages/core/discipline/`) + contracts.md + every contracts/*.md
    annex + each persona's habit.md + playbooks/*.md. Never `overrides/` —
    that store is inherently machine-scoped (curate-wiki.md's own prescribed
    form is an override line citing a machine page), so it is the ONE place a
    `machine:<page>` citation is legal by design."""
    if droot is None or not droot.is_dir():
        return []
    out = []
    doctrine = droot.parent / "doctrine.md"
    if doctrine.is_file():
        out.append(doctrine)
    contracts = droot / "contracts.md"
    if contracts.is_file():
        out.append(contracts)
    cdir = droot / "contracts"
    if cdir.is_dir():
        out += sorted(cdir.glob("*.md"))
    for persona in ("po", "designer", "developer", "qa"):
        pdir = droot / persona
        h = pdir / "habit.md"
        if h.is_file():
            out.append(h)
        pbdir = pdir / "playbooks"
        if pbdir.is_dir():
            out += sorted(p for p in pbdir.glob("*.md") if p.name != "_index.md")
    return out


def discipline_machine_citation_warnings(droot):
    """C2's second half — shared discipline text (doctrine/contracts/habit/
    playbooks) citing a machine-store page by name is a portability break:
    the citation reaches every machine this discipline mirrors to, but the
    page lives on one (T-619: a shared `smoke` playbook line sent this
    machine's VM name and a `fact--qa-cua-vm` pointer to another machine,
    where the page did not exist). FAMILY_DE — this is discipline text
    disagreeing with its own delivery guarantee, not project data.

    Returns `Advisory` (T-674 slice 2c follow-up), not a plain list: design
    linkage §2 C2 says "doctor warns" — a ⚠ line a person reads, not a
    discipline↔execution MISMATCH the verdict's violation count should move
    on. A bare list here would count every hit as a violation and flip a
    repo's FAMILY_DE verdict to `violations` the moment it finds one, which
    is not what the design asked for."""
    warns = []
    for doc in _shared_discipline_docs(droot):
        try:
            text = doc.read_text(encoding="utf-8")
        except OSError:
            continue
        for m in MACHINE_WIKI_CITE_RE.finditer(text):
            warns.append(f"discipline: {doc} cites {m.group(0)} — shared text "
                         f"(discipline/playbook/annex) cannot cite a machine-store "
                         f"page (design linkage §2 C2); move it to an override line")
    return Advisory(warns)
