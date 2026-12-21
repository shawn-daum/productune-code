# prdt CLI part `deploy_target` (T-1585): deploy `target:` (T-1562) · deploy config · remote · tag (T-1581) · place target check · tickets check-place
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("deploy_target")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1562: deploy `target:` — the commit the user confirmed, compared by tree ─────────────
# A `place: deploy` decision records the confirmed commit in `target:` (7-40 hex, also written in its
# `options` text, the table the user saw). `check-place --place deploy --target <sha>` passes when a closed
# deploy decision's target has the SAME TREE as <sha> (a PR merge commit and the dev commit it merged
# share a tree, v1.16.3: b3ae5df9 / 20daa514 → 09f37e33), returns the decision's own folder version
# (never a version read from command text), reads that version's RELEASES.md section from the target
# tree, and refuses a decision already used (its version tag exists on the remote — rule R1, T-1502).
# Spec: docs/productune/artifacts/v1.17/deploy-target-and-version-boundary.md §1 · §2.4 · §6 I1.
TARGET_HASH_RE = re.compile(r"[0-9a-f]{7,40}", re.ASCII)
_TARGET_RANK = {"no-ticket": 0, "unknown-commit": 0, "tree-differs": 1, "ambiguous-or-ref": 1, "not-closed": 2,
                "no-quote": 3, "no-options": 3, "no-pointer": 4, "no-section": 5, "remote-unreadable": 6, "used": 7}


def ticket_target_problems(fm, options_text):
    """`target:` of one ticket → findings (none when no `target:`). Allowed only on `type: decision` +
    `place: deploy`, 7-40 hex, and the same string written in the ticket's `options` text."""
    if "target" not in fm:
        return []
    v = fm.get("target")
    if fm.get("type") != "decision" or fm.get("place") != "deploy":
        return ["target: is for `type: decision` + `place: deploy` only"]
    if not (isinstance(v, str) and TARGET_HASH_RE.fullmatch(v.strip())):
        return [f"target: {v!r} is not a commit hash (7-40 lowercase hex)"]
    if not options_have_target(options_text, v.strip()):
        return [f"target: {v.strip()} is not written in `options` (the table the user saw)"]
    return []


def options_have_target(options_text, tgt):
    """True when `tgt` is written in `options` as a whole hex token or the start of one — never a substring
    inside a longer, different hex (QA d-v117-t1562-qa2)."""
    return bool(re.search(r"(?<![0-9A-Za-z])" + re.escape(tgt), options_text or ""))


def ticket_try_problems(fm):
    """`try:` of one ticket → findings (none when absent). T-1720: the 「먼저 써 보기」 record — `type: ops` only,
    value one of install · local · staging (FIRST_TRY_PATHS)."""
    if "try" not in fm:
        return []
    v = fm.get("try")
    if fm.get("type") != "ops":
        return ["try: is for a `type: ops` 「먼저 써 보기」 record only"]
    if not (isinstance(v, str) and v.strip() in FIRST_TRY_PATHS):
        return [f"try: {v!r} is not one of {' · '.join(FIRST_TRY_PATHS)}"]
    return []


VERCEL_DEPLOYMENT_RE = re.compile(r"dpl_[A-Za-z0-9]+", re.ASCII)


def ticket_vercel_deployment_problems(fm):
    """`vercel_deployment:` of one ticket → findings (none when absent). T-1581 (deploy design §2.1): the Vercel
    deployment id `prdt deploy merge|push|promote` records on a deploy decision — `type: decision` +
    `place: deploy` only, shape `dpl_<letters/digits>`."""
    if "vercel_deployment" not in fm:
        return []
    v = fm.get("vercel_deployment")
    if fm.get("type") != "decision" or fm.get("place") != "deploy":
        return ["vercel_deployment: is for `type: decision` + `place: deploy` only"]
    if not (isinstance(v, str) and VERCEL_DEPLOYMENT_RE.fullmatch(v.strip())):
        return [f"vercel_deployment: {v!r} is not a Vercel deployment id (dpl_<letters/digits>)"]
    return []


def _target_git(croot, args, timeout):
    """(returncode, stdout) of one git run in `croot`; (None, '') when git cannot run or times out.
    A caller's ALLOW_MAIN_PUSH (the managed pre-push hook's escape) never reaches it (T-1581, QA d-v117-t1581-qa1)."""
    env = _scrubbed_git_env()
    env.pop("ALLOW_MAIN_PUSH", None)
    try:
        r = subprocess.run(["git", "-C", str(croot), *args], env=env, capture_output=True,
                           text=True, errors="replace", timeout=timeout, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None, ""
    return r.returncode, r.stdout


def _target_oid(croot, hexv):
    """(full commit oid | None, why) of a hex value read as an OBJECT ID only — never a tag or branch that
    happens to share its name (`git rev-parse <hex>` prefers refs over short object ids, QA d-v117-t1562-qa1).
    why: ok · unknown (no object) · ambiguous-or-ref (several commits share the prefix, or only a ref / a
    non-commit object answers to it). The resolved oid must start with `hexv`."""
    if len(hexv) == 40:
        rc, out = _target_git(croot, ["cat-file", "-t", hexv], 10)
        return (hexv, "ok") if rc == 0 and out.strip() == "commit" else (None, "unknown")
    rc, out = _target_git(croot, [f"rev-parse", f"--disambiguate={hexv}"], 10)
    commits = []
    for oid in out.split() if rc == 0 else []:
        r2, t = _target_git(croot, ["cat-file", "-t", oid], 10)
        if r2 == 0 and t.strip() == "commit" and oid.startswith(hexv):
            commits.append(oid)
    if len(commits) == 1:
        return commits[0], "ok"
    if len(commits) > 1:
        return None, "ambiguous-or-ref"
    # no commit object by that prefix: a ref (or a non-commit object) answering to it is refused, not followed
    rc, _ = _target_git(croot, ["rev-parse", "--verify", "-q", hexv], 10)
    return (None, "ambiguous-or-ref") if rc == 0 else (None, "unknown")


def _target_tree(croot, oid):
    """Tree id of a FULL commit oid (never a name)."""
    rc, out = _target_git(croot, ["rev-parse", "--verify", "-q", f"{oid}^{{tree}}"], 10)
    return out.strip() if rc == 0 and out.strip() else None


# ── T-1581: each product's deploy config · deploy remote · tag name (deploy design §2.1) ──
# One reader each: `deploy_config` (the product's `deploy` object: the first product's at the config top level,
# an added product's in its own `products[]` entry, never inherited), `deploy_remote` (the remote every deploy
# git/gh call uses, default `origin`, a registered remote only) and `deploy_tag` (`<product>/vX` for a product
# sharing its code repo with another product of the project, else `vX`; the first product is always `vX`).
DEPLOY_REMOTE_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*", re.ASCII)
_DEPLOY_CONFIG_KEYS = frozenset({"remote", "vercel", "run"})
_DEPLOY_VERCEL_KEYS = frozenset({"project", "scope"})


def deploy_config(root, product=None):
    """The `deploy` object of `product` (None / the first product = the config top level; an added product =
    its `products[]` entry, pre-v1.14 `lines` too) → {remote, vercel, where, error}. `remote` defaults to
    `origin`; `vercel` = {project, scope|None} or None (not a Vercel product); `where` names the config place
    for messages; `error` (a refusal line, without "nothing sent") when the value is not an object with only
    `remote` (a string) / `vercel` / `run`, or `vercel` lacks `project`. `run` is a known key with no reader
    (`prdt deploy run` is not built, design §2.1 Q4 A)."""
    prods = project_products(root)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    holder, where = cfg, ".prdt/config.json"
    if product and prods and product != prods[0]:
        key = _products_key(cfg)
        ents = cfg.get(key)
        holder = next((e for e in (ents if isinstance(ents, list) else [])
                       if isinstance(e, dict) and e.get("name") == product), {})
        where = f".prdt/config.json `{key}[{product}]`"
    out = {"remote": "origin", "explicit": False, "vercel": None, "where": where, "error": None}
    # T-1529: an added product whose `code.dir` cannot be used would deploy from the first product's repo; a
    # config entry whose name is not a product key leaves its product on that repo too
    cerr = config_product_name_error(root) if prods else None
    cerr = cerr or product_code_dir_error(root, product)
    if cerr:
        out["error"] = cerr
        return out
    if "deploy" not in holder:
        return out
    d = holder.get("deploy")
    if not isinstance(d, dict) or set(d) - _DEPLOY_CONFIG_KEYS \
            or ("remote" in d and not (isinstance(d["remote"], str) and d["remote"])):
        out["error"] = f"`deploy` in {where} is not an object with `remote` / `vercel` / `run`"
        return out
    if "remote" in d:
        out["remote"], out["explicit"] = d["remote"], True
    if "vercel" in d:
        v = d["vercel"]
        ok = (isinstance(v, dict) and not set(v) - _DEPLOY_VERCEL_KEYS
              and isinstance(v.get("project"), str) and DEPLOY_REMOTE_RE.fullmatch(v["project"].strip())
              and (v.get("scope") is None or (isinstance(v["scope"], str)
                                              and DEPLOY_REMOTE_RE.fullmatch(v["scope"].strip()))))
        if not ok:
            out["error"] = (f"`deploy.vercel` in {where} is not an object with `project` (a Vercel project name or "
                            f"id) and optionally `scope` (a team slug or id)")
            return out
        out["vercel"] = {"project": v["project"].strip(), "scope": (v.get("scope") or "").strip() or None}
    return out


def deploy_remote(root, product=None):
    """(remote name, None) | (None, refusal line without "nothing sent") — the remote of `product`'s code repo
    that every deploy git · gh call uses: `deploy.remote` or `origin`, name shape `[A-Za-z0-9][A-Za-z0-9._-]*`
    (a leading `-` would read as a git option), and registered in `git remote`. An unconfigured `origin` that
    is absent is returned as is, so the callers' own "no origin" lines stay as before. URLs are never read."""
    dc = deploy_config(root, product)
    if dc["error"]:
        return None, dc["error"]
    name = dc["remote"]
    if not DEPLOY_REMOTE_RE.fullmatch(name):
        return None, f"`deploy.remote` {safe_label(name)} in {dc['where']} is not a remote name"
    code = product_code_root(root, product)
    rc, out = _target_git(code, ["remote"], 10)
    names = sorted(set(out.split())) if rc == 0 else []
    if name not in names and dc["explicit"]:
        return None, (f"`{name}` is not a remote of {code} (registered: {', '.join(names) or 'none'}); "
                      f"set `deploy.remote` in {dc['where']} to one of them")
    return name, None


def deploy_decision_product(root, path):
    """The product of a deploy decision ticket at `path`: its `docs/<product>/` folder in a products project,
    else None (T-1581; the deploy guard reads it the same way, T-1564)."""
    if not project_products(root):
        return None
    try:
        return Path(path).relative_to(Path(root) / "docs").parts[0]
    except (ValueError, IndexError):
        return None


def deploy_tag(root, version):
    """The version tag name of a deploy decision folder `version` (`v1.2`, or `<product>/v1.2` for an added
    product): `<product>/vX` when that product's code repo (`same_code_repo` — T-1529: one checkout, git common dir
    or deploy destination) is also another product's of this project, else `vX`.
    The first product keeps `vX` (contracts/git.md; design §2.1)."""
    prod, bare = split_line_id(version)
    prods = project_products(root)
    if not prod or not prods or prod == prods[0] or prod not in prods:
        return bare
    mine = product_repo_identity(root, prod)
    if any(same_code_repo(product_repo_identity(root, p), mine) for p in prods if p != prod):
        return f"{prod}/{bare}"
    return bare


def deploy_config_warnings(root):
    """`prdt doctor`: one line per product whose `deploy` object `prdt deploy` would refuse (design §2.1) — a
    refusal every product shares (a config product name that is not a product key, T-1529) once."""
    prods = project_products(root) or [None]
    out = []
    for dc in (deploy_config(root, p) for p in prods):
        line = f"deploy: {dc['error']} — `prdt deploy` refuses it until fixed" if dc["error"] else None
        if line and line not in out:
            out.append(line)
    return out


def config_product_name_error(root):
    """T-1529: a refusal line when `.prdt/config.json` `products[]` (pre-v1.14 `lines`) names a product whose
    string `name` is not a product key (kebab-case, never `v<digit>…` or `backlog`) — e.g. `Home2` — else None.
    `project_products` skips such an entry, so its `code` / `deploy` would silently not apply to the `docs/home2/`
    product it was meant for: that product would deploy from the first product's repo (QA d-v117-t1529-qa1)."""
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    if not isinstance(cfg, dict):
        return None
    key = _products_key(cfg)
    ents = cfg.get(key)
    bad = [e["name"] for e in (ents if isinstance(ents, list) else [])
           if isinstance(e, dict) and isinstance(e.get("name"), str) and not LINE_NAME_RE.match(e["name"])]
    if not bad:
        return None
    return (f".prdt/config.json `{key}` names {', '.join(f'`{safe_label(n)}`' for n in bad)}, not a product key "
            f"(kebab-case, never `v<digit>…` or `backlog`) — its `code` / `deploy` reach no product")


def _target_tag_on_remote(root, product, croot, tag):
    """True · False · None (the remote could not be read) — is `tag` on `product`'s deploy remote? The default
    `origin` not registered → False (nothing shipped there); a malformed deploy config, or a `deploy.remote`
    the config names that is not a registered remote (or not a remote name) → None: cannot check, fails closed
    (QA d-v117-t1581-qa1)."""
    if deploy_config(root, product)["error"]:
        return None
    remote, err = deploy_remote(root, product)
    if err:
        return None
    rc, _ = _target_git(croot, ["remote", "get-url", remote], 10)
    if rc != 0:
        return False
    try:
        net = float(os.environ.get("PRDT_REMOTE_AHEAD_TIMEOUT_S") or 0) or 20
    except ValueError:
        net = 20
    rc, out = _target_git(croot, ["ls-remote", "--tags", remote, f"refs/tags/{tag}"], net)
    if rc != 0:
        return None
    # ls-remote matches a pattern against the END of a ref path, so a decoy `refs/tags/x/refs/tags/<tag>` is
    # listed too: only the exact ref (or its peeled form) counts as present (T-1603 A9)
    names = {f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}"}
    return any(len(p) == 2 and p[1] in names for p in (ln.split() for ln in out.splitlines()))


def place_target_check(root, sha, only=None, shipped=False, only_ticket=None):
    """Is there a closed `place: deploy` decision whose `target:` has the tree of `sha`?
    `only` = one product's tickets and code repo (`prdt deploy record <product>`); `shipped` = the
    deploy already went out, so the version tag on the remote is expected, not a refusal (T-1565).
    → {ok, place, target, version, missing, ticket, status, dir, fact}. `version` = the decision's folder
    version (`<product>/v…` for an added product). `missing` (when not ok): no-ticket · unknown-commit
    (`sha` not in any code repo) · ambiguous-or-ref (a hex that is not one unique commit object id: a ref
    name, a shared prefix) · tree-differs · not-closed · no-quote · no-options (`target:` hex absent from the
    ticket's `options` text) · no-pointer · no-section (RELEASES.md at the target tree) · used (the version
    tag is on the remote) · remote-unreadable. Several unused passing decisions on one tree → the highest
    version (numeric order: v1.10 after v1.9) wins. `only_ticket` (a ticket id, T-1563 `prdt deploy
    merge|push`) = read that one decision and no other."""
    root = Path(root)
    prods = project_products(root)
    spaces = ([(p, root / "docs" / p / "tickets", p != prods[0]) for p in prods] if prods
              else [(None, root / "docs" / "tickets", False)])
    resolved, any_known, passing, ambiguous = {}, False, [], False
    best = ("no-ticket", None, None, None, None, None)   # missing, tid, status, version, dir, detail

    def consider(cand):
        nonlocal best
        if _TARGET_RANK[cand[0]] >= _TARGET_RANK[best[0]]:
            best = cand
    if only is not None and prods:
        spaces = [s for s in spaces if s[0] == only]
    for prod, tbase, added in spaces:
        croot = product_code_root(root, prod)
        if prod not in resolved:
            oid, why = _target_oid(croot, sha)
            resolved[prod] = (oid, _target_tree(croot, oid) if oid else None, why)
        soid, want, swhy = resolved[prod]
        if want:
            any_known = True
        elif swhy == "ambiguous-or-ref":
            ambiguous = True
        for vdir in sorted(tbase.glob("v*")) if tbase.is_dir() else []:
            if not (vdir.is_dir() and VERSION_ID_RE.fullmatch(vdir.name)):
                continue
            bare = vdir.name
            version = f"{prod}/{bare}" if added else bare
            try:
                rel = str(vdir.relative_to(root))
            except ValueError:
                rel = str(vdir)
            for p in sorted(vdir.glob("T-*.md")):
                try:
                    text = p.read_text(encoding="utf-8")
                except OSError:
                    continue
                fm, body = parse_frontmatter_text(text)
                tgt = fm.get("target")
                if fm.get("type") != "decision" or fm.get("place") != "deploy" or not isinstance(tgt, str) \
                        or not TARGET_HASH_RE.fullmatch(tgt.strip()):
                    continue
                tid = fm.get("id") if isinstance(fm.get("id"), str) else p.stem
                if only_ticket is not None and tid != only_ticket:
                    continue
                status = fm.get("status") if isinstance(fm.get("status"), str) else None
                ctx = (tid, status, version, rel)
                toid, twhy = _target_oid(croot, tgt.strip())
                if twhy == "ambiguous-or-ref":
                    consider(("ambiguous-or-ref",) + ctx + (None,))
                    continue
                if not want or not toid or _target_tree(croot, toid) != want:
                    consider(("tree-differs",) + ctx + (None,))
                    continue
                if status != "done":
                    consider(("not-closed",) + ctx + (None,))
                elif not decision_answer(text, prose_quote=_dec_outcome_quote)["quote"]:
                    consider(("no-quote",) + ctx + (None,))
                elif not options_have_target(_dec_section(body, "options") or _dec_section(body, "대안"), tgt.strip()):
                    consider(("no-options",) + ctx + (None,))
                elif not _releases_pointer(body, version):
                    consider(("no-pointer",) + ctx + (None,))
                else:
                    rc, notes = _target_git(croot, ["show", f"{soid}:docs/RELEASES.md"], 10)
                    if rc != 0 or bare not in _releases_tokens(notes):
                        consider(("no-section",) + ctx + (None,))
                        continue
                    used = False if shipped else _target_tag_on_remote(root, prod, croot, deploy_tag(root, version))
                    if used is None:
                        consider(("remote-unreadable",) + ctx + (None,))
                    elif used:
                        consider(("used",) + ctx + (None,))
                    else:
                        passing.append((_version_id_canon(bare) or (), {
                            "ok": True, "place": "deploy", "target": sha, "version": version, "missing": None,
                            "ticket": tid, "status": status, "dir": rel, "fact": ""}))
    if passing:
        return max(passing, key=lambda c: c[0])[1]
    miss, tid, status, version, rel, _ = best
    if not any_known:   # the commit is in no code repo: that is the first fact, whatever tickets exist
        miss = "ambiguous-or-ref" if ambiguous else "unknown-commit"
    bare = split_line_id(version)[1] if version else ""
    tag = deploy_tag(root, version) if version else ""
    fact = {
        "no-ticket": "no `place: deploy` decision with a `target:` there",
        "unknown-commit": f"commit {sha} is not in the code repository",
        "ambiguous-or-ref": f"a hash is not one unique commit object id (a tag or branch named like it, or two commits share the prefix): {sha} or the target of {tid}; use the full 40-hex",
        "tree-differs": f"{tid}: its `target:` has a different tree than {sha}",
        "no-options": f"{tid} `options` does not write its `target:` hash",
        "not-closed": f"{tid} still open",
        "no-quote": f"{tid} `outcome` holds no user quote",
        "no-pointer": f"{tid} body cites no `RELEASES.md` `## {bare}`",
        "no-section": f"{tid} cites `RELEASES.md` `## {bare}`, but docs/RELEASES.md at {sha} has no `## {bare}`",
        "remote-unreadable": f"{tid}: the remote could not be read to check whether tag {tag} is already there",
        "used": f"{tid} already shipped as tag {tag} on the remote; open a new deploy decision",
    }[miss]
    return {"ok": False, "place": "deploy", "target": sha, "version": version, "missing": miss, "ticket": tid,
            "status": status, "dir": rel, "fact": fact}


def cmd_tickets_check_place(args, root):
    """`prdt tickets check-place --place P --version V [--json]` — exit 0 when `V` holds a closed
    decision for place P, else 1 with the missing fact (the caller's gate message)."""
    place, version = getattr(args, "place", None), getattr(args, "version", None)
    target = getattr(args, "target", None)
    if target is not None:   # T-1562: `--place deploy --target <sha>` — the commit the user confirmed, compared by tree
        if place != "deploy" or version:
            sys.exit("usage: prdt tickets check-place --place deploy --target <sha> [--json] (no --version)")
        if not TARGET_HASH_RE.fullmatch(target):
            sys.exit(f"prdt tickets check-place: target {safe_label(target)} is not a commit hash (7-40 hex)")
        res = place_target_check(root, target)
        if getattr(args, "json", False):
            print(json.dumps(res, ensure_ascii=False))
        elif res["ok"]:
            print(f"{res['ticket']}: deploy decision closed for {res['version']} (target {target})")
        else:
            print(res["fact"])
        if not res["ok"]:
            sys.exit(1)
        return
    if not place or not version:
        sys.exit("usage: prdt tickets check-place --place <place> --version [<product>/]v<N>.<m>[.<p>] [--json]")
    if not VERSION_ID_RE.fullmatch(split_line_id(version)[1]):
        sys.exit(f"prdt tickets check-place: version {safe_label(version)} is not a version id (v<N>[.<m>[.<p>]])")
    res = place_decision_check(root, place, version)
    if getattr(args, "json", False):
        print(json.dumps(res, ensure_ascii=False))
    elif res["ok"]:
        print(f"{res['ticket']}: {place} decision closed for {version}")
    else:
        print(res["fact"])
    if not res["ok"]:
        sys.exit(1)


def ticket_place_problems(fm):
    """A `type: decision` ticket's `place:` outside the closed list → one finding; none otherwise.
    Only decisions are read (a `place:` on any other type is not this check's concern)."""
    if fm.get("type") != "decision" or "place" not in fm:
        return []
    v = fm.get("place")
    if isinstance(v, str) and v.strip() in TICKET_PLACES:
        return []
    return [f"place: {v!r} is not one of {' · '.join(TICKET_PLACES)}"]
