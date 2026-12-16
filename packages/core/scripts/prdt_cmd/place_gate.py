# prdt CLI part `place_gate` (T-1585): fixed-place decision gates (T-1497) — `tickets check-place` reader
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("place_gate")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1497: fixed-place decision gates ───────────────────────────────────────
# A fixed place (Build entry · deploy) needs the user's own recorded answer first
# (T-1494 = B: code, not the judge model, asks "does this need a decision ticket").
# The ticket is matched to the place by its frontmatter `place:` key — never by slug or
# title words — and to the version by the folder it sits in. Closed = `type: decision` ·
# `status: done` · the user's quote: `answer_quote` (T-1831, `decision_answer`), else a user quote line
# in `## outcome` (`_dec_user_quote`, the reader `prdt decisions find` uses). The deploy place also needs the ticket body to point at the
# version's RELEASES.md section (the release-notes confirm is enforced there, T-1495 = B).
# Callers: prdt-worktree-guard.sh (po-state stage → build, push main · tag push) through
# `prdt tickets check-place --json`. (`prdt deploy record` matches by tree instead: `place_target_check`, T-1565.)
PLACE_GATED = ("build-entry", "deploy")
# progress order of a candidate ticket's first failure (higher = nearer to passing)
_PLACE_RANK = {"no-ticket": 0, "not-closed": 1, "no-quote": 2, "no-pointer": 3, "no-section": 4}


def _place_tickets_dir(root, version_id):
    """Ticket folder of one version id: `v1.2` → the FIRST product's `tickets/v1.2`
    (never the current-task product — a gate asks about a named version);
    `<p>/v1.2` → product p; legacy layout → `docs/tickets/<id>`."""
    root = Path(root)
    pref, bare = split_line_id(version_id)
    prods = project_products(root)
    if prods:
        return root / "docs" / (pref or prods[0]) / "tickets" / bare
    return root / "docs" / "tickets" / version_id


def _releases_pointer(text, version_id):
    """True when one line of `text` names `RELEASES.md` and this exact version token
    (`RELEASES.md#v1.16.3`, or a table cell with both) — `v1.16` is not `v1.16.3`."""
    tok = re.escape(split_line_id(version_id)[1])
    pat = re.compile(r"(?<![\w.])" + tok + r"(?![\w]|\.\d)")
    return any("RELEASES.md" in ln and pat.search(ln) for ln in text.splitlines())


def place_decision_check(root, place, version_id):
    """Does `version_id` hold a closed decision ticket for the fixed `place`?
    → {ok, place, version, missing, ticket, status, dir, fact}. `missing` (when not ok) is the
    first thing absent on the best candidate: no-ticket · not-closed · no-quote · (deploy only)
    no-pointer · no-section. `fact` = that, in the confirmed T-1492 4-5 wording: none there · <id> still open · <id> `outcome` holds no user quote · <id> body cites no `RELEASES.md` `## <version>`;
    no-section (T-1528): <id> cites `RELEASES.md` `## <version>`, but <path read> has no `## <version>`."""
    root = Path(root)
    tdir = _place_tickets_dir(root, version_id)
    try:
        rel = str(tdir.relative_to(root))
    except ValueError:
        rel = str(tdir)
    # T-1528: the RELEASES.md of the version's own product (`<p>/v…` → p's code.dir), never always the first's
    rel_root = product_code_root(root, split_line_id(version_id)[0])
    # T-1529: a `code.dir` product_code_root cannot use reads the first product's repo — refuse, never fall back
    cerr = product_code_dir_error(root, split_line_id(version_id)[0]) if place == "deploy" else None
    if cerr:
        return {"ok": False, "place": place, "version": version_id, "missing": "code-dir", "ticket": None,
                "status": None, "dir": rel, "fact": cerr}
    rel_file = rel_root / "docs" / "RELEASES.md"
    try:
        rel_shown = str(rel_file.relative_to(root))
    except ValueError:
        rel_shown = str(rel_file)
    best = ("no-ticket", None, None)
    for p in sorted(tdir.glob("T-*.md")) if tdir.is_dir() else []:
        try:
            text = p.read_text(encoding="utf-8")
        except OSError:
            continue
        fm, body = parse_frontmatter_text(text)
        if fm.get("type") != "decision" or fm.get("place") != place:
            continue
        tid = fm.get("id") if isinstance(fm.get("id"), str) else p.stem
        status = fm.get("status") if isinstance(fm.get("status"), str) else None
        if status != "done":
            miss = "not-closed"
        elif not decision_answer(text, prose_quote=_dec_outcome_quote)["quote"]:
            miss = "no-quote"
        elif place == "deploy" and not _releases_pointer(body, version_id):
            miss = "no-pointer"
        elif place == "deploy" and split_line_id(version_id)[1] not in _releases_sections(rel_root):
            miss = "no-section"
        else:
            return {"ok": True, "place": place, "version": version_id, "missing": None, "ticket": tid,
                    "status": status, "dir": rel, "fact": ""}
        if _PLACE_RANK[miss] >= _PLACE_RANK[best[0]]:
            best = (miss, tid, status)
    miss, tid, status = best
    bare = split_line_id(version_id)[1]
    fact = {
        "no-ticket": "none there",
        "not-closed": f"{tid} still open",
        "no-quote": f"{tid} `outcome` holds no user quote",
        "no-pointer": f"{tid} body cites no `RELEASES.md` `## {bare}`",
        # T-1528: its own wording (≠ no-pointer), naming the file read
        "no-section": f"{tid} cites `RELEASES.md` `## {bare}`, but {rel_shown} has no `## {bare}`",
    }[miss]
    return {"ok": False, "place": place, "version": version_id, "missing": miss, "ticket": tid,
            "status": status, "dir": rel, "fact": fact}
