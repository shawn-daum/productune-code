# prdt CLI part `shipped_version` (T-1585): doctor: shipped version folder (T-1566)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("shipped_version")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1566: shipped version folder (deploy design §3.1 · I5) ─────────────────────────────
# What shipped = a product's DEPLOY.md `deployed.version` (written only by `prdt deploy record`, which takes
# it from the closed `place: deploy` decision whose `target:` tree is origin/main's tree, T-1565). The write
# guard (prdt-worktree-guard.sh) refuses a new ticket file or a `git mv`/`mv` into a version folder at or
# below it; doctor reports the two drifts below. Spec: docs/productune/artifacts/v1.17/
# deploy-target-and-version-boundary.md §3.1 · §6 I5.
def deployed_record_version(path):
    """`deployed.version` of a DEPLOY.md (the one-line flow `deployed: {version: v1.2, …}` or the block form),
    or None — no file, a symlink, no frontmatter, no record, an off-shape value. Same reading as the
    statusline's `_deployed_version` and the guard's."""
    path = Path(path)
    try:
        if path.is_symlink() or not path.is_file():
            return None
        head = path.read_text(encoding="utf-8", errors="replace")[:65536].split("\n")
    except OSError:
        return None
    if not head or head[0].strip() != "---":
        return None
    block = False
    for ln in head[1:]:
        if ln.strip() == "---":
            return None
        if block:
            m = re.match(r"\A\s+version\s*:\s*(.*?)\s*\Z", ln)
            if m:
                v = m.group(1).strip("\"'")
                return v if VERSION_ID_RE.fullmatch(v) else None
            if ln.strip() and not ln[:1].isspace():
                return None
            continue
        m = re.match(r"\Adeployed\s*:\s*(.*?)\s*\Z", ln)
        if not m:
            continue
        if not m.group(1):
            block = True
            continue
        m2 = re.search(r"[{,]\s*version\s*:\s*([^,}\s]+)", m.group(1))
        v = m2.group(1).strip("\"'") if m2 else None
        return v if v and VERSION_ID_RE.fullmatch(v) else None
    return None


def _shipped_decision_untargeted(tdir, shipped):
    """True when the `shipped` version folder under `tdir` holds a closed `place: deploy` decision and none of
    them carries `target:` — a decision written before T-1565 added the key (e.g. v1.16.4 T-1532). Closed
    records are not rewritten, so the origin/main-by-tree check has nothing to compare there (PO, T-1566)."""
    want = _version_id_canon(shipped)
    closed = []
    for vdir in sorted(tdir.glob("v*")) if want and tdir.is_dir() else []:
        if not (vdir.is_dir() and VERSION_ID_RE.fullmatch(vdir.name)) or _version_id_canon(vdir.name) != want:
            continue
        for p in sorted(vdir.glob("T-*.md")):
            try:
                fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
            except OSError:
                continue
            if fm.get("type") == "decision" and fm.get("place") == "deploy" and fm.get("status") == "done":
                closed.append(fm)
    return bool(closed) and not any("target" in fm for fm in closed)


def shipped_version_warnings(root, st):
    """Doctor, per product with a DEPLOY.md (§3.1): (1) origin/main of its code repo (the local tracking ref,
    no fetch) matches no closed `place: deploy` decision by tree — silent when the shipped version's closed
    deploy decision predates `target:`; (2) its `deployed.version` is po-state's open
    version while that stage is not `ship`."""
    root = Path(root)
    prods = project_products(root)
    warns = []
    for prod in (prods or [None]):
        dep_md = product_docs_dir(root, prod) / "DEPLOY.md"
        if not dep_md.is_file():
            continue
        label = prod or "the product"
        shipped = deployed_record_version(dep_md)
        stage, vid, _ = line_state(st, None if (not prods or prod == prods[0]) else prod)
        open_v = split_line_id(vid)[1] if vid else None
        if shipped and open_v and _version_id_canon(shipped) == _version_id_canon(open_v) and stage != "ship":
            warns.append(f"deploy: {label} shipped {shipped} ({docs_rel(root, dep_md)} `deployed:`), which is po-state's "
                         f"open version, but its stage is {stage or 'unset'}, not ship")
        code = product_code_root(root, prod)
        remote, err = deploy_remote(root, prod)
        if err:
            continue   # the deploy config line (deploy_config_warnings) names it
        rc, out = _target_git(code, ["rev-parse", "--verify", "-q", f"refs/remotes/{remote}/main^{{commit}}"], 10)
        main = out.strip() if rc == 0 else ""
        if not main:
            continue   # nothing on a remote main to compare
        if shipped and _shipped_decision_untargeted(product_docs_dir(root, prod) / "tickets", shipped):
            continue   # the shipped decision predates `target:` — nothing to compare by tree
        res = place_target_check(root, main)
        # a shipped decision reads `used` (its tag is on the remote); an unreadable remote cannot say
        if res["ok"] or res.get("missing") in ("used", "remote-unreadable"):
            continue
        warns.append(f"deploy: {label} {remote}/main {main[:8]} matches no closed `place: deploy` decision by tree "
                     f"({res['fact']})")
    return warns
