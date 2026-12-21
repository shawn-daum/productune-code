# prdt CLI part `ticket_checks` (T-1585): doctor: ticket record checks — 자투리 · bundle · carried · lane · frame · decisions
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("ticket_checks")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def jatturi_record_warnings(trows):
    """T-1514 (T-1508 = C): a version holding two or more open+done `lane: 자투리`
    records — the 자투리 lane is the union of their `deps`, and which list the user
    chose is no longer one place. Takes the scan_tickets rows."""
    by_v = {}
    for r in trows:
        if r.get("status") in ("open", "done") and is_jatturi_record(r):
            by_v.setdefault(r.get("version") or "?", []).append(r["id"])
    return [f"lane: {safe_label(str(v))} has {len(ids)} 자투리 lane records "
            f"({', '.join(safe_label(t) for t in sorted(ids, key=_ticket_num_key))}) — keep one, "
            f"move the other's deps into it"
            for v, ids in sorted(by_v.items()) if len(ids) > 1]


_CARRIED_RE = re.compile(r"^v\d+\.\d+ (intake|gate-met|ship-entry) \d{4}-\d{2}-\d{2} (none|dependency|double-move|observation)$")


def _is_bundle_record(r):
    """A bundle record: an open|done ticket with a `lane:` value that is not the 자투리 record."""
    return (r.get("status") in ("open", "done") and isinstance(r.get("lane"), str)
            and bool(r["lane"].strip()) and not is_jatturi_record(r))


def bundle_record_warnings(trows):
    """T-1543 (T-1467 I1, design §4): the shape checks of the lane record (`bundles:`) and the
    bundle record (`lane:`). Takes the scan_tickets rows. Version-keyed: the three `bundles:` shape
    checks need a lane record (`bundles:` key) in the version; the done-without-`closed:` check runs for
    every version of the lane-record era (v1.16 and later); lane+bundles on one ticket runs everywhere.
    NOTE for I3/I5 readers: `ticket_records` rows in index.db can be stale until a reindex — read the
    scan_tickets rows (or reindex first), never the table alone."""
    warns = []
    by_id = {}
    for r in trows:
        by_id.setdefault(r["id"], r)
    by_v = {}
    for r in trows:
        by_v.setdefault(r.get("version") or "?", []).append(r)
    for r in trows:
        if r.get("bundles") is not None and isinstance(r.get("lane"), str) and r["lane"].strip():
            warns.append(f"✗ bundles: {safe_label(r['id'])} has both `lane:` and `bundles:` — a lane "
                         f"record carries `bundles:` only and a bundle record `lane:` only; drop one")
    for v, rows in sorted(by_v.items()):
        lane_recs = sorted((r for r in rows if r.get("bundles") is not None
                            and r.get("status") in ("open", "done")
                            and not (isinstance(r.get("lane"), str) and r["lane"].strip())),
                           key=lambda r: _ticket_num_key(r["id"]))
        bundles = {r["id"]: r for r in rows if _is_bundle_record(r)}
        # The closed check keys on the lane-record ERA (v1.16 and later), not on a lane record being
        # present: a v1.16 done bundle record without `closed:` is a real defect whether or not the
        # version has a lane record. Legacy v0.5 `lane:` values (`patch` · `normal`) stay silent by the bound.
        era = _version_id_canon(str(v).rsplit("/", 1)[-1])
        if era is not None and era >= (1, 16):
            for r in sorted(bundles.values(), key=lambda r: _ticket_num_key(r["id"])):
                if r.get("status") == "done" and not (r.get("closed") or "").strip():
                    warns.append(f"bundle: {safe_label(r['id'])} is a done bundle record without `closed:` — "
                                 f"the lane's finish date is read from it; add `closed: <date>`")
        if not lane_recs:
            continue
        holders = {}
        for lr in lane_recs:
            seen_b = set()
            for b in lr["bundles"]:
                if b in seen_b:
                    warns.append(f"bundles: {safe_label(lr['id'])} lists {safe_label(b)} more than once — "
                                 f"keep one")
                    continue
                seen_b.add(b)
                holders.setdefault(b, []).append(lr["id"])
                if b in bundles:
                    continue
                other = by_id.get(b)
                if other is None:
                    why = "is not a ticket"
                elif (other.get("version") or "?") != v:
                    why = f"is a ticket of another version ({safe_label(str(other.get('version')))})"
                else:
                    why = "is not a bundle record (no `lane:`, or a 자투리 record, or dropped)"
                warns.append(f"bundles: {safe_label(lr['id'])} lists {safe_label(b)}, which {why} — skipped")
        for b, ids in sorted(holders.items(), key=lambda kv: _ticket_num_key(kv[0])):
            if len(ids) > 1 and b in bundles:
                warns.append(f"bundles: {safe_label(b)} is in {len(ids)} lane records "
                             f"({', '.join(safe_label(i) for i in ids)}) — the earlier lane keeps it")
        for b in sorted(bundles, key=_ticket_num_key):
            if b not in holders:
                warns.append(f"bundles: bundle record {safe_label(b)} is in no lane record's `bundles:` — "
                             f"it is drawn as its own lane after the last one")
        # T-1580: a lane record that keeps no bundle record (`bundles: []`, only skipped ids, or only
        # bundles an earlier lane record keeps) draws no lane — named, so the gap in lane order is never silent
        for lr in lane_recs:
            if not any(b in bundles and holders[b][0] == lr["id"] for b in lr["bundles"]):
                warns.append(f"bundles: {safe_label(lr['id'])} holds no bundle record of {safe_label(str(v))} — "
                             f"it draws no lane, and the lanes after it are numbered without it; "
                             f"list its bundles or drop it")
    return warns


def carried_entry_warnings(trows):
    """T-1543: each `carried:` entry is `<from-version> <when> <YYYY-MM-DD> <ground>` (design §2);
    `intake` writes no ground, so `none`. Takes the scan_tickets rows."""
    warns = []
    for r in sorted(trows, key=lambda r: _ticket_num_key(r["id"])):
        for e in r.get("carried") or []:
            m = _CARRIED_RE.match(e.strip())
            ok = bool(m)
            if ok:
                try:
                    datetime.strptime(e.split()[2], "%Y-%m-%d")
                except ValueError:
                    ok = False
            if not ok or (m.group(1) == "intake" and m.group(2) != "none"):
                warns.append(f"carried: {safe_label(r['id'])} entry {safe_label(repr(e))} is not "
                             f"`<from-version> <intake|gate-met|ship-entry> <YYYY-MM-DD> "
                             f"<none|dependency|double-move|observation>` (intake takes `none`)")
    return warns


def jatturi_lookalike_doctor_warnings(trows):
    """T-1518: a `lane:` value that holds 자투리 but is not the 자투리 record under the one judge
    (prdt_lanes.is_jatturi_record) reads as a gate lane named by that text — named here, so a
    line meant as 자투리 is never a silent gate. Takes the scan_tickets rows."""
    tickets = {r["id"]: (r, None) for r in trows if r.get("status") in ("open", "done")}
    return [f"lane: {safe_label(t)} has lane value {safe_label(repr(v))}, which holds 자투리 but is "
            f"not the 자투리 record — it counts as a gate lane; write `lane: 자투리` alone"
            for t, v in sorted(jatturi_lookalike_warnings(tickets), key=lambda x: _ticket_num_key(x[0]))]


def lane_unassigned_doctor_warnings(root):
    """T-1608: an open version ticket in no lane (a gate lane exists) and not in the 자투리 record —
    named by id per product line, so a forgotten placement is never silent. Same computation as
    `prdt schedule` (`unassigned`)."""
    out = []
    try:
        lines = [None] + list(project_line_names(root))
    except Exception:
        lines = [None]
    for ln in lines:
        try:
            s = compute_schedule(root, line=ln)
        except Exception:
            continue
        for t in s.get("unassigned") or []:
            out.append(f"lane: 레인 미배정 {safe_label(t)} ({safe_label(str(s.get('version')))}) — in no lane record "
                       f"and not in the 자투리 record; put it in one")
    return out


def cross_product_ticket_warnings(root, rows):
    """T-1588 (diagnosis v1.17 §3.3 C4) — a project of two or more products only: a ticket
    in another product's folder, named by id. (1) A per-product id `T-<PREFIX>-<n>` (T-1298)
    whose prefix `.prdt/config.json ticket_prefixes` records for a product other than the
    folder's. (2) A ticket whose `prd_item:` names another product (T-1658). (3) An OPEN ticket whose `also:` names another product — a shared ticket
    lives in the shipping product's folder (T-1104), so it is listed for the PO to judge,
    with the folder a ticket of that product alone moves to. The shared backlog
    (`docs/_shared/tickets/`) has no product and is skipped. Over the scan_tickets rows."""
    added = list(project_line_names(root))
    if not added:
        return []
    home = product_dir_name(_resource_project_slug(root))
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    tp = cfg.get("ticket_prefixes") if isinstance(cfg, dict) else None
    owner = {v: k for k, v in (tp.items() if isinstance(tp, dict) else ())
             if isinstance(v, str) and TICKET_PREFIX_RE.match(v) and k in [home] + added}
    shared = (shared_docs_dir(root) / "tickets").relative_to(root).as_posix() + "/"
    out = []
    for r in sorted(rows, key=lambda r: (r.get("path") or "", r.get("id") or "")):
        rel, tid = r.get("path") or "", r.get("id") or ""
        if docs_layout(root) == "product" and rel.startswith(shared):
            continue
        folder = split_line_id(r.get("version"))[0] or home
        where = rel.rsplit("/", 1)[0] + "/"
        m = re.match(r"\AT-([A-Z]+)-[0-9]+\Z", tid)
        named = owner.get(m.group(1)) if m else None
        if named and named != folder:
            out.append(f"ticket {safe_label(tid)} sits in {safe_label(where)} — its id names {safe_label(named)}")
            continue
        # T-1658: `prd_item: <product>/v<N>#<key>` (a bare `v<N>#<key>` = the home product) names
        # the product the ticket serves — flagged with no id prefix and no `also:`, open or closed.
        # An unknown line is E4's form error, not this check's.
        raw = parse_frontmatter(Path(root) / rel)[0].get("prd_item")
        pm = PRD_ITEM_RE.match(raw.strip()) if isinstance(raw, str) else None
        if pm:
            item_prod = split_line_id(pm.group(1))[0] or home
            if item_prod in [home] + added and item_prod != folder:
                out.append(f"ticket {safe_label(tid)} sits in {safe_label(where)} — prd_item: "
                           f"{safe_label(raw.strip())} names {safe_label(item_prod)}")
                continue
        others = [a for a in (r.get("also") or []) if a != folder]
        if r.get("status") == "open" and others:
            o = others[0]
            dest = tickets_version_dir(root, join_line_id(None if o == home else o, "backlog")).parent
            try:
                dest_s = dest.relative_to(root).as_posix() + "/"
            except ValueError:
                dest_s = str(dest)
            out.append(f"ticket {safe_label(tid)} sits in {safe_label(where)} — also: "
                       f"[{', '.join(safe_label(a) for a in others)}]; {safe_label(o)}'s work alone → "
                       f"move it to {safe_label(dest_s)}")
    return out


def duplicate_ticket_id_warnings(tickets):
    """Standard doctor warnings — non-blocking, never a gate.

    contracts §Tickets declares `id` a global counter — "`T-NNN` unique across ALL
    ticket dirs" — and until T-551 nothing verified it, so the claim held only on
    paper. Measured 2026-09-01: 0 duplicates across ~1420 tickets in the real
    projects. This does not repair a break; it makes a declared invariant checkable,
    which is why the evidence for it lives in a fixture and not in a silent pass.

    What a violation costs, silently: `prdt tickets --link` and every other id
    lookup resolve through an id-keyed map, so which of the colliding files they
    mean is undefined (last writer wins), and the row that loses is invisible to
    every check reading that map.

    Takes the scan_tickets ROW sequence, never that map. Keyed by the row `id` —
    the key resolution itself uses — so two files collide here whenever their ids
    collide, including when only the FRONTMATTER id does and the filenames differ.

    This is the only place doctor speaks about duplicate ids. The feature seam
    (T-548/T-549) reads the same rows for a different question and stays silent
    about them; prdt-doctor-feature-seam.test.ts pins that separation from the
    seam's side, prdt-doctor-duplicate-ticket-id.test.ts from this side."""
    by_id = {}
    for r in tickets:
        by_id.setdefault(r["id"], []).append(r["path"])
    warns = []
    for tid in sorted(by_id):
        paths = sorted(by_id[tid])
        if len(paths) < 2:
            continue
        # every carrier is named, never a count with an example: the repair is a
        # renumber, and you cannot renumber the files you were not told about.
        warns.append(f"ticket: duplicate id {tid} — {len(paths)} files carry it: "
                     f"{', '.join(paths)} — ids are unique across ALL ticket dirs "
                     f"(contracts §Tickets), so which file an id resolves to is "
                     f"undefined; renumber all but one to a fresh T-NNN")
    return warns


def ticket_frame_warnings(root, tickets):
    """T-685 acceptance: `prdt doctor` reports frame violations for tickets
    created on/after `TICKET_FRAME_LANDING_DATE` by calling `fmt_ticket_body`
    — the SAME transform `tickets fmt`/`fmt --check` read, so this can never
    drift from what `fmt --check` would itself say about the same file.
    Advisory (T-572 ②), never a mismatch the verdict counts: a frame violation
    is a body a person can `prdt tickets fmt` in place, not prdt's own
    discipline↔execution disagreeing with itself, and the annex is explicit
    that binding is only prospective — "an older ticket keeps its headings as
    written" — so a pre-landing ticket is skipped here exactly as `fmt` skips
    it, in total silence (no line at all, not even a skipped-note): older
    tickets were never promised to conform. A ticket whose `created` is
    missing or not a plain `YYYY-MM-DD` string is a DIFFERENT case, never
    silently folded into "pre-landing" (T-715: coercing it to "" sorted
    before every real date and took the skip above with no warning at all) —
    it is checked against the frame like a current ticket, plus its own
    warning line for the bad `created`."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        created_raw = r.get("created")
        created_valid = isinstance(created_raw, str) and bool(TICKET_CREATED_DATE_RE.match(created_raw))
        if created_valid and created_raw < TICKET_FRAME_LANDING_DATE:
            continue
        path = root / r["path"]
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        _header, body = split_ticket_header_body(text)
        _new_body, violations = fmt_ticket_body(body, r.get("type"), r.get("status"))
        if not created_valid:
            violations = list(violations) + [f"created is missing or malformed ({created_raw!r})"]
        for v in violations:
            warns.append(f"ticket frame: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def effect_check_warnings(root, tickets):
    """T-1440: advisory — a closed discipline/hook/override ticket with no valid replay line
    (`effect_report`, the lines `tickets fmt --check` prints)."""
    warns, due = [], []
    for r in sorted(tickets, key=lambda r: r["id"]):
        path = root / r["path"]
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        fm, _ = parse_frontmatter_text(text)
        if fm.get("status") != "done":
            continue
        due.append((r, fm, text))
    # T-1526 R2: one git log pass for every ticket the date rule binds
    scopes = effect_scopes(root, [r["id"] for r, fm, _t in due if effect_check_due(fm)])
    for r, fm, text in due:
        _header, body = split_ticket_header_body(text)
        probs, notes = effect_report(root, fm, body, r["id"], scopes)
        for v in probs + notes:
            warns.append(f"effect check: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def ticket_context_warnings(root, tickets):
    """T-1424 K3: advisory — the `ticket_context_report` lines `tickets fmt --check` prints,
    for tickets the frame binds (created on/after `TICKET_FRAME_LANDING_DATE`)."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        created = r.get("created")
        if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
            continue
        path = root / r["path"]
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        fm, _ = parse_frontmatter_text(text)
        _header, body = split_ticket_header_body(text)
        viol, adv = ticket_context_report(root, fm, body, path)
        for v in viol + adv:
            warns.append(f"ticket context: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def decision_place_warnings(root, tickets):
    """T-1497: advisory — a `type: decision` ticket whose `place:` is outside the closed list
    (`TICKET_PLACES`). A misspelt place would let the Build-entry or deploy gate miss the ticket."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        if r.get("type") != "decision":
            continue
        fm, _ = parse_frontmatter(root / r["path"])
        for v in ticket_place_problems(fm):
            warns.append(f"decision place: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def decision_outcome_key_warnings(root, tickets):
    """T-1258 (L1 I2): advisory — a `type: decision` ticket closed (`status: done`)
    and created on/after TICKET_DECISION_OUTCOME_LANDING_DATE whose `outcome`
    lacks `### why` (T-1831: the only scaffolded key; legacy how · module ·
    what headings are neither expected nor warned). Older
    decisions and open ones are silent; never verdict-changing (a decision is
    a record a person completes, not a discipline↔execution mismatch)."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        if r.get("type") != "decision" or r.get("status") != "done":
            continue
        created_raw = r.get("created")
        if not (isinstance(created_raw, str) and TICKET_CREATED_DATE_RE.match(created_raw)) \
                or created_raw < TICKET_DECISION_OUTCOME_LANDING_DATE:
            continue
        try:
            text = (root / r["path"]).read_text(encoding="utf-8")
        except OSError:
            continue
        _header, body = split_ticket_header_body(text)
        outcome = "".join(fmt_ticket_body(body, "decision", "done")[0]
                          .split("## outcome\n", 1)[1:2]).split("\n## ", 1)[0]
        have = set(_DECISION_OUTCOME_HEADING_RE.findall(outcome))
        missing = [k for k in TICKET_DECISION_OUTCOME_KEYS if k not in have]
        if missing:
            warns.append(f"decision outcome: {r['id']} ({r['path']}): `outcome` lacks "
                         + " · ".join(f"### {k}" for k in missing))
    return Advisory(warns)
