# prdt CLI part `edge_checks` (T-1585): doctor: edge value checks E2 · E3 · E5 · E6 (T-674 slice 2a)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("edge_checks")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: edge value checks — E2 · E3 · E5 · E6 (T-674 slice 2a) ────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §1.3 · §1.5 · §1.6 · §2 · §4.
# Slice 1 (T-674) closed the `feature:` vocabulary and checked its VALUE (W4-W6,
# edge E1). This slice checks the VALUE of four more of the six adopted edges —
# E2 (wiki decision → ticket) · E3 (wiki page → version) · E5 (ticket → ticket:
# `deps`' target already gets checked by `ticket_graph_warnings`; new here is
# the unknown-relation-key sweep) · E6 (artifact → ticket). E4 stays reserved
# (key name only) until T-663 lands the PRD item address format. None of this
# reads or writes an `edges` table in `.prdt/index.db` — that table, widening
# `wiki lint` to docs/prd/**/docs/tickets/**, and `[[machine:…]]` resolution
# are the next slice (T-674 dispatch, deliberately narrower than the ticket).
#
# All four register FAMILY_PROJECT (never FAMILY_DE) in cmd_doctor: a stray
# value here is project data a person fixes in the md, not prdt's own
# discipline diverging from its execution — the same posture
# `feature_seam_warnings` and `ticket_graph_warnings` already take.

TICKET_ID_RE = re.compile(r"^T-(?:[A-Z][A-Z0-9]*-)?\d+$")


def wiki_ticket_edge_warnings(root, tickets):
    """E2 — a wiki page's `ticket:` names a real, non-dropped ticket; plus the
    one wikilink-position finding this slice adds. Project store only
    (docs/wiki/**), the same scope `wiki_lint` already has — the machine
    store and docs/prd/**/docs/tickets/** are the next slice.

    `tickets` is the id-keyed map (T-549) — E2 only ever asks "does this id
    exist / what is its status", never a span question, so the map is the
    right shape here (unlike the ticket-row checks below)."""
    warns = []
    for pg in scan_wiki(root):
        raw = pg.get("ticket")
        # one id, or a list of ids (T-1723: a chunk several tickets established)
        ids = [raw] if isinstance(raw, str) else raw if isinstance(raw, list) else []
        for tid in (x.strip() for x in ids if isinstance(x, str) and x.strip()):
            if not TICKET_ID_RE.match(tid):
                warns.append(f"wiki: {pg['name']} ticket: '{tid}' is not a ticket id (T-NNN)")
            elif tid not in tickets:
                warns.append(f"wiki: {pg['name']} ticket: {tid} does not exist in the ticket index")
            elif tickets[tid]["status"] == "dropped":
                warns.append(f"wiki: {pg['name']} ticket: {tid} is dropped")
        # a ticket id used where a wikilink target belongs — design real
        # example: docs/tickets/v1.9/T-610.md links `[[T-508]]` (out of this
        # slice's scan scope; the same shape inside docs/wiki/** is in it).
        for l in pg["links"]:
            if TICKET_ID_RE.match(l):
                warns.append(f"wiki: {pg['name']} cites {l} in wikilink position ([[{l}]]) — "
                             f"a ticket edge is the frontmatter `ticket:` key (design linkage "
                             f"§2 E2), not a wikilink target")
    return warns


def version_set_from_disk(root, st):
    """Canonical version ids (`_version_id_canon` keys) → first-seen spelling,
    derived from disk the way design §2 E3 binds together: every
    docs/prd/versions/<id>.md file, the ONE open PRD section (po-state.json's
    `version`, falling back to a `## v` heading in docs/prd/PRD.md when
    po-state names none), and every docs/tickets/<id>/ directory whose name is
    a version id (`backlog` and anything else excluded — `_version_id_canon`
    already returns None for those)."""
    root = Path(root)
    ids = {}

    def add(v):
        if isinstance(v, str) and v.strip():
            k = _version_id_canon(v.strip())
            if k is not None and k not in ids:
                ids[k] = v.strip()

    home = line_product(root)   # T-1214: the first product's set (`st` top level)
    vdir = docs_path(root, "prd", home) / "versions"
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if PRD_VERSION_FILE_RE.match(f.name):
                add(f.stem)
    pv = st.get("version") if isinstance(st, dict) else None
    if isinstance(pv, str) and pv.strip():
        add(pv)
    else:
        prd_md = docs_path(root, "prd", home) / "PRD.md"
        if prd_md.is_file():
            try:
                text = prd_md.read_text(encoding="utf-8")
            except OSError:
                text = None
            if text:
                for v, _ in _prd_version_headings(text):
                    add(v)
    tdir = docs_path(root, "tickets", home)
    if tdir.is_dir():
        for d in sorted(tdir.iterdir()):
            if d.is_dir():
                add(d.name)
    return ids


def wiki_version_edge_warnings(root, st):
    """E3 — a wiki page's `version:` is in the version set derived from disk.
    Project store only, same reasoning as E2 above."""
    versions = version_set_from_disk(root, st)
    warns = []
    for pg in scan_wiki(root):
        v = pg.get("version")
        if not (isinstance(v, str) and v.strip()):
            continue
        v = v.strip()
        k = _version_id_canon(v)
        if k is None:
            warns.append(f"wiki: {pg['name']} version: '{v}' is not a version id (v<N>[.<m>[.<p>]])")
        elif k not in versions:
            warns.append(f"wiki: {pg['name']} version: {v} is not in the version set derived from "
                         f"disk (docs/prd/versions/*.md ∪ the open PRD section ∪ docs/tickets/*/)")
    return warns


# E5's known deprecated spellings (design §2 measured: `depends_on` 47 ·
# `parent_ticket` 20 · `related_tickets` 2 · `blocks` 1 · `revises` 1 ·
# `related` 1) — `prd_item` is E4's reserved key name (T-663 gives it a value
# check; this slice never flags it as an unknown relation key).
_TICKET_KNOWN_KEYS = frozenset(TICKET_INDEX_FIELDS) | {"deps", "prd_item", "also", "request", "bundles", "carried", "target",
                                                        "vercel_deployment", "try",
                                                        # T-1831: answer keys (`reversed_by: T-NNN` is relation-shaped,
                                                        # not a deprecated relation key) + the T-1830 frontmatter keys
                                                        "answer", "answered", "answer_quote", "recommend", "reversed_by",
                                                        "started_by", "problem_confirmed", "stage"}


def _relation_shaped(value):
    """True when `value` is a bare ticket id, or a non-empty list of nothing
    but ticket ids — the shape every one of the seven measured relation-key
    spellings actually takes (`depends_on: [T-491]`, `parent_ticket: T-500`,
    …). Deliberately narrower than "the string CONTAINS a T-NNN": a prose
    field that happens to mention a ticket must not misfire."""
    if isinstance(value, str):
        return bool(TICKET_ID_RE.match(value.strip()))
    if isinstance(value, list) and value:
        return all(isinstance(x, str) and TICKET_ID_RE.match(x.strip()) for x in value)
    return False


def ticket_relation_key_warnings(root, trows, st):
    """E5's second half — `deps`' target already gets checked by
    `ticket_graph_warnings`; what stays uncovered is a ticket using some OTHER
    key to express the same kind of relation (the historical 7-spelling
    drift, design §2). Swept on NEW tickets only, no retroactive sweep of old
    ones (dispatch acceptance, design §2.2 B / §7-8): "new" = this round
    (po-state.json's open `version`) or any round after it, by canonical
    compare — a ticket in an OLDER round or still in backlog stays silent
    here, however it spells a relation, because the closed vocabulary (`deps`
    only) was never the rule while it was written."""
    pv = st.get("version") if isinstance(st, dict) else None
    baseline = _version_id_canon(pv) if isinstance(pv, str) else None
    if baseline is None:
        return []
    warns = []
    for t in trows:
        k = _version_id_canon(t.get("version"))
        if k is None or k < baseline:
            continue
        fm, _ = parse_frontmatter(Path(root) / t["path"])
        for key, value in fm.items():
            if key in _TICKET_KNOWN_KEYS or not _relation_shaped(value):
                continue
            warns.append(f"ticket: {t['id']} uses relation key `{key}:` — the closed relation "
                         f"vocabulary is `deps` only (design linkage §2 E5); rewrite as "
                         f"deps: [...] (new tickets only, no retroactive sweep)")
    return warns


def artifact_ticket_edge_warnings(root, tickets):
    """E6 — a manifest entry's `ticket:` names a real ticket. `check`/`sync`
    already report a manifest that cannot be READ at all (malformed shape);
    this is the one further question once it reads clean: does the value
    point at something real."""
    warns = []
    for prod, (bucket, rel), e in _all_artifact_entries(root):
        tid = e.get("ticket")
        if tid is None:
            continue
        if not (isinstance(tid, str) and TICKET_ID_RE.match(tid.strip())):
            warns.append(f"artifact: {bucket}/{rel} ticket: {tid!r} is not a ticket id (T-NNN)")
        elif tid.strip() not in tickets:
            warns.append(f"artifact: {bucket}/{rel} ticket: {tid} does not exist in the ticket index")
    return warns


def _all_artifact_entries(root):
    """T-1218: [(product, (bucket, path), entry)] over every product's readable
    manifest, first product first; an added product's bucket reads `<product>/<v>`
    (the id shape an added line's bucket already has)."""
    prods = artifact_products(root)
    out = []
    for i, prod in enumerate(prods):
        prior, err, _malformed, present = read_artifact_manifest(root, prod)
        if err or not present:
            continue
        for (bucket, rel), e in sorted(prior.items()):
            out.append((prod, (bucket if i == 0 else f"{prod}/{bucket}", rel), e))
    return out
