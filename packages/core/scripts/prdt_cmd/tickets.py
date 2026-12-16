# prdt CLI part `tickets` (T-1585): ticket ids · prefixes · tickets new|options|carry|fmt · deploy decision fill
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("tickets")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── tickets / history ─────────────────────────────────────────────────────────

def next_ticket_id(root, prefix=None):
    """The next `T-NNN` (`prefix` given → the next `T-<prefix>-NNN`, that
    product's own counter, T-1298) — a global counter unique across every ticket dir
    (contracts §Tickets: "moving a file never renumbers it"), so this reads
    every dir under `docs/tickets/` (current version · backlog · older
    versions), never just the current one. Both the FILENAME and the
    frontmatter `id` are considered — a mismatch between them is a
    `scan_tickets` problem row, not this allocator's job to resolve, but
    either one already having claimed a number must still keep this call
    from reissuing it."""
    # T-1104: one number space per project — every product's dir + _shared.
    max_n = 0
    idre = re.compile(rf"^T-{prefix}-(\d+)$" if prefix else r"^T-(\d+)$")
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if not tdir.is_dir():
            continue
        for p in tdir.rglob("T-*.md"):
            m = idre.match(p.stem)
            if m:
                max_n = max(max_n, int(m.group(1)))
            fm, _ = parse_frontmatter(p)
            fid = fm.get("id")
            if isinstance(fid, str):
                m2 = idre.match(fid)
                if m2:
                    max_n = max(max_n, int(m2.group(1)))
    # Contracts §Tickets: "the `T-NNN` form … at least three digits, zero-
    # padded: a first ticket is `T-001`" — `:03d` pads to 3 and widens on its
    # own once the counter needs more (T-685 fix; PO-observed `T-1`).
    return f"T-{prefix}-{max_n + 1:03d}" if prefix else f"T-{max_n + 1:03d}"


# T-1298 (format: T-1314 = 1) — per-product ticket ids `T-<PREFIX>-<n>`. PREFIX is
# consonants only, so it never reads as a legacy id part (`T-P4-120`, `T-PATCH-281`).
TICKET_PREFIX_RE = re.compile(r"\A[BCDFGHJKLMNPQRSTVWXYZ]{1,8}\Z")


def _claude_project_roots():
    """Every directory key of `~/.claude.json projects` — Claude Code's own list of
    the folders it ran in, which `prdt init` also writes for each project it sets
    up (`set_trust_accepted`). A project never opened since is still listed here;
    run/open-roots and dispatch markers only hold the recent ones."""
    data = read_json(Path.home() / ".claude.json")
    projs = data.get("projects") if isinstance(data, dict) else None
    return {k for k in (projs if isinstance(projs, dict) else ()) if isinstance(k, str) and k.startswith("/")}


def _machine_ticket_prefixes(root):
    """Every prefix recorded in `.prdt/config.json ticket_prefixes` of the projects
    on this machine: the roots tooling has seen (`_known_project_roots`) plus every
    folder in `~/.claude.json projects`, this one included."""
    seen = set()
    for r in _known_project_roots() | _claude_project_roots() | {str(root)}:
        cfg = read_json(Path(r) / ".prdt" / "config.json")
        tp = cfg.get("ticket_prefixes") if isinstance(cfg, dict) else None
        for v in (tp.values() if isinstance(tp, dict) else ()):
            if isinstance(v, str) and TICKET_PREFIX_RE.match(v):
                seen.add(v)
    return seen


def ticket_prefix(root, product, names, persist=True):
    """The fixed id prefix of `product` (one of `names`, the project's products).
    Recorded → that value, never re-derived. Else: the name minus the leading part
    every product name shares (cut at a hyphen), vowels dropped, the first 3
    letters; a prefix any project on this machine already holds → one consonant
    more. Recorded in `.prdt/config.json ticket_prefixes` unless `persist` is off."""
    cfg_path = Path(root) / ".prdt" / "config.json"
    cfg = read_json(cfg_path)
    if not isinstance(cfg, dict):
        sys.exit(msg(load_messages(), "tickets.new.error.config_unreadable"))
    tp = cfg.get("ticket_prefixes")
    if tp is not None and not isinstance(tp, dict):
        sys.exit(msg(load_messages(), "tickets.new.error.prefixes_not_object"))
    tp = tp or {}
    if product in tp:
        fixed = tp[product]
        if not (isinstance(fixed, str) and TICKET_PREFIX_RE.match(fixed)):
            sys.exit(msg(load_messages(), "tickets.new.error.prefix_shape", product=safe_label(product)))
        return fixed
    common = os.path.commonprefix(list(names)) if len(names) > 1 else ""
    common = common[:common.rfind("-") + 1]
    cons = [c.upper() for c in product[len(common):] if c.isascii() and c.isalpha() and c.lower() not in "aeiou"]
    taken = _machine_ticket_prefixes(root)
    pick = next((c for c in ("".join(cons[:n]) for n in range(min(3, len(cons)), min(len(cons), 8) + 1))
                 if c and c not in taken), None)
    if pick is None:
        sys.exit(msg(load_messages(), "tickets.new.error.no_prefix", product=safe_label(product)))
    if persist:
        cfg["ticket_prefixes"] = {**tp, product: pick}
        state_write(root, cfg_path, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    return pick


def current_version_id(root, line=None):
    """`docs/tickets/<version>/` for a freshly scaffolded ticket — the
    project's OPEN version (`po-state.json.version`), never a guess; falls
    back to `backlog` only when the state file is unreadable (a corrupt or
    pre-init project — `new` still has to land the file somewhere).

    T-1082: the value becomes a path segment, so only a version id
    (`is_version_path_id`) passes — anything else (`../../escaped`) raises
    ValueError naming the po-state field, never a file outside the project."""
    st = read_json(root / ".prdt" / "po-state.json")
    src, field = (st if isinstance(st, dict) else None), "version"
    if line is not None:
        pk = _products_key(src) if src is not None else "products"
        ls = src.get(pk) if src is not None else None
        src, field = (ls.get(line) if isinstance(ls, dict) else None), f"{pk}.{line}.version"
    raw = src.get("version") if isinstance(src, dict) else None
    v = raw.strip() if isinstance(raw, str) else raw
    if v is None or v == "":
        return join_line_id(line, "backlog")
    if not is_version_path_id(v):
        raise ValueError(f".prdt/po-state.json `{field}` '{safe_label(str(raw))}' is not a version id "
                         f"(v<N>[.<m>[.<p>]] or backlog)")
    return join_line_id(line, v)


SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

# `tickets new`'s frontmatter-key order (contracts §Tickets): id · slug · type ·
# status · assignee · feature? · prd_item? · deps? · created · closed? — a
# fresh ticket never carries `closed`.
TICKET_FRONTMATTER_ORDER = ("id", "slug", "title", "type", "stage", "status", "assignee", "place", "target",
                            "feature", "prd_item", "deps", "created")


def prd_item_hint(root, line=None):
    """T-992 — one line listing the open section's item keys as ready-to-paste
    `--prd-item` values (`[<line>/]v<N>.<m>#<key>`); None when the open
    section carries no item key (nothing to suggest)."""
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    version, body = _prd_open_section(root, st, line)
    if version is None:
        return None
    keys = [k for _, k, _ in _prd_h4_items(body) if k]
    if not keys:
        return None
    vid = join_line_id(line, version)
    return (f"hint — no --prd-item given; open section items: "
            f"{' · '.join(f'{vid}#{k}' for k in dict.fromkeys(keys))} (pass one as --prd-item)")


def _tickets_new_product_check(root, added, asked_product, line, explicit):
    """T-1587 (diagnosis v1.17 §3.3 C1+C2) — a project of two or more products only.
    C1: no product named (neither `--product` nor `--version <product>/…`) → refused,
    naming each product with its open version and the flag to pass; the first
    product is no silent default. C2: a bare `--version vX.Y` must be the named
    product's open version, a later one, or a folder that already exists — never
    a new folder for a version that belongs to another product."""
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    home = _resource_project_slug(root) or product_dir_name(None)
    prods = [(None, home)] + [(n, n) for n in added]
    opens = {}
    for key, _name in prods:
        vid = line_state(st, key)[1]
        opens[key] = split_line_id(vid)[1] if vid else None

    def flag(name, v):
        return (f"--version {name}/{v}" if LINE_NAME_RE.match(name)
                else f"--product {name} --version {v}")

    pref, bare = split_line_id(explicit) if explicit else (None, None)
    owners = [n for k, n in prods if bare and bare != "backlog" and opens[k] == bare]
    mt = load_messages()  # T-1521: human lines from prdt-messages.json
    hint = "".join(msg(mt, "tickets.new.hint.open_version", version=bare, product=safe_label(n),
                       flag=flag(safe_label(n), bare)) for n in owners)
    if asked_product is None:
        listed = " · ".join(f"{safe_label(n)} {opens[k] or msg(mt, 'tickets.new.no_open_version')}" for k, n in prods)
        sys.exit(msg(mt, "tickets.new.error.multi_product", n=len(prods), listed=listed, hint=hint))
    if not explicit or pref is not None or bare == "backlog":
        return
    cur = opens.get(line)
    if cur is None or bare == cur:
        return
    ck, kk = _version_key(bare), _version_key(cur)
    if ck is not None and kk is not None and ck > kk:
        return
    tdir = tickets_version_dir(root, join_line_id(line, bare))
    if tdir.is_dir():
        return
    name = home if line is None else line
    rel = tdir.relative_to(Path(root)) if tdir.is_relative_to(Path(root)) else tdir
    hint = "".join(msg(mt, "tickets.new.hint.open_version", version=bare, product=safe_label(n),
                       flag=flag(safe_label(n), bare)) for n in owners if n != name)
    sys.exit(msg(mt, "tickets.new.error.version_not_open", version=bare, product=safe_label(name), open=cur,
                 dir=rel, hint=hint))


_DEPLOY_COMMIT_IDS_RE = re.compile(r"\(([^()]*)\)\s*$")
_DEPLOY_TICKET_ID_RE = re.compile(r"\bT-(?:[A-Z]{1,8}-)?\d{3,}\b")


def _deploy_scope_ids(tdir):
    """Ticket ids a deploy of folder `tdir` carries: every ticket filed there, plus the `deps` of its
    `type: ops` tickets (a 「먼저」 slice whose tickets still sit in another folder, design §4.1)."""
    ids = set()
    for p in sorted(tdir.glob("T-*.md")) if tdir.is_dir() else []:
        ids.add(p.stem)
        try:
            fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
        except OSError:
            continue
        if isinstance(fm.get("id"), str):
            ids.add(fm["id"])
        deps = fm.get("deps")
        if fm.get("type") == "ops":
            for d in deps if isinstance(deps, list) else []:
                if isinstance(d, str):
                    ids.add(d.strip())
    return ids


def _deploy_decision_fill(root, line, version):
    """T-1568 (deploy design §1.1 · §3.2 D · §6 I7): what a new `place: deploy` decision is made to
    confirm, read from the product's code repo → (target oid, options table). target = the full commit
    oid of local `dev`; the A row states it with its tree, the commits since the last version tag (n,
    merges excluded), how many of them name no ticket of this version folder (k) and whether
    RELEASES.md at that commit has `## <version>`. `dev` unreadable → (None, None) and a stderr hint: the
    ticket is scaffolded as before, `target:` and row A left to fill by hand."""
    croot = product_code_root(root, line)
    rc, out = _target_git(croot, ["rev-parse", "--verify", "-q", "refs/heads/dev^{commit}"], 10)
    oid = out.strip() if rc == 0 else ""
    if not TARGET_HASH_RE.fullmatch(oid) or len(oid) != 40:
        print(msg(load_messages(), "tickets.new.hint.no_dev", root=croot), file=sys.stderr)
        return None, None
    # d-v117-t1568-qa1: a git call that fails or times out leaves its value unfilled (named on stderr),
    # never a confident 0 · 「직전 tag 없음」 · empty tree — k = 0 reads as 「patch」 to the user.
    failed = []
    tree = _target_tree(croot, oid)
    if not tree:
        failed.append(f"rev-parse {oid[:8]}^{{tree}}")
    # T-1581: this product's own tags only — `<product>/v*` for a product sharing its code repo (deploy_tag)
    bare0 = split_line_id(version)[1]
    pref = deploy_tag(root, version)[:-len(bare0)] if bare0 else ""
    rc, out = _target_git(croot, ["tag", "--merged", oid, "--list", f"{pref}v*"], 10)
    if rc != 0:
        failed.append("tag --merged")
        last, subjects = None, None
    else:
        tags = [t for t in out.split() if t.startswith(pref) and TAG_RE.match(t[len(pref):])]
        last = max(tags, key=lambda t: _version_key(t[len(pref):])) if tags else None
        rc, out = _target_git(croot, ["log", "--no-merges", "--format=%s",
                                      f"refs/tags/{last}..{oid}" if last else oid], 30)
        if rc != 0:
            failed.append("log")
        subjects = out.splitlines() if rc == 0 else None
    bare = split_line_id(version)[1]
    rc, notes = _target_git(croot, ["show", f"{oid}:docs/RELEASES.md"], 10)
    has_notes = rc == 0 and bare in _releases_tokens(notes)
    tree_cell = f"tree `{tree[:8]}`" if tree else "tree 읽지 못함"
    if subjects is None:
        head = f"{last} 뒤 " if last else ("직전 tag · " if "tag --merged" in failed else "")
        counts = f"{head}커밋 수 · 이 버전 티켓 밖 커밋 수 읽지 못함"
    else:
        scope = _deploy_scope_ids(tickets_version_dir(root, version))
        outside = 0
        for s in subjects:
            m = _DEPLOY_COMMIT_IDS_RE.search(s)
            if not (m and scope.intersection(_DEPLOY_TICKET_ID_RE.findall(m.group(1)))):
                outside += 1
        since = f"{last} 뒤 커밋 {len(subjects)}개" if last else f"직전 tag 없음 · 커밋 {len(subjects)}개"
        counts = f"{since} · 이 버전 티켓 밖 커밋 {outside}개"
    notes_cell = (f"RELEASES.md `## {bare}` 포함" if has_notes else f"RELEASES.md 에 `## {bare}` 없음")
    row_a = f"| A. 이대로 배포 | 대상: dev `{oid}` ({tree_cell}) · {counts} · {notes_cell} | | | |"
    if failed:
        git_cmds = " · git ".join(failed)
        print(msg(load_messages(), "tickets.new.hint.git_failed", cmds=git_cmds, root=croot), file=sys.stderr)
    table = ("| 선택지 | 결과 예 | pros | cons | recommend |\n"
             "|---|---|---|---|---|\n"
             f"{row_a}\n"
             "| B. 번호로 고침 | | | | |\n")
    if not has_notes:
        print(msg(load_messages(), "tickets.new.hint.no_notes", oid=oid[:8], version=bare), file=sys.stderr)
    return oid, table


def _tickets_new_lane(root, mt, args, line, version, ttype):
    """T-1734: the lane record a new ticket joins → its id, or None (nothing to write). In a version
    where `prdt schedule` would name a ticket in no lane 레인 미배정 (a gate lane exists: one `lane:`
    record that is not 자투리 is enough) a work ticket names a `lane:` record with `--lane <record id |
    lane name | 자투리>` or nothing is written, the choices listed; the suggestion is the one lane
    its `--deps` / `--decision` ids sit in (`lane_pick`). A decision ticket needs none: it follows the
    lane of the work ticket waiting on it (T-1662). No gate lane (none, or 자투리 only) and backlog:
    unchanged."""
    lane_arg = (getattr(args, "lane", None) or "").strip() or None
    if split_line_id(version)[1] == "backlog":
        if lane_arg:
            sys.exit(msg(mt, "tickets.new.error.lane_backlog"))
        return None
    if ttype == "decision" and not lane_arg:
        return None
    tickets = _schedule_tickets(root)
    st = read_json(Path(root) / ".prdt" / "po-state.json") or {}
    hints = list(getattr(args, "deps", None) or []) + [d for d in [getattr(args, "decision", None)] if d]
    choices, suggested, required = lane_pick(root, tickets, st, line, version, hints)
    listed = ", ".join(f"{t} ({safe_label(n)})" for t, n in choices) or msg(mt, "tickets.new.lane_none")
    if lane_arg:
        hit = [t for t, n in choices if lane_arg in (t, n)]
        if not hit:
            sys.exit(msg(mt, "tickets.new.error.lane_unknown", lane=safe_label(lane_arg),
                         version=safe_label(version), listed=listed))
        return hit[0]
    if not required:
        return None
    hint = msg(mt, "tickets.new.hint.lane_suggest", rec=suggested) if suggested else ""
    sys.exit(msg(mt, "tickets.new.error.lane_required", version=safe_label(version), n=len(choices),
                 listed=listed, hint=hint))


def _tickets_new_join_lane(root, mt, tid, rec):
    """T-1734: `tid` appended to lane record `rec`'s `deps` (existing ids kept, order kept)."""
    rpath = _schedule_tickets(root)[rec][1]
    text = rpath.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    deps = parse_frontmatter_text(text)[0].get("deps") or []
    deps = [deps] if isinstance(deps, str) else list(deps)
    if tid not in deps:
        state_write(root, rpath, _fm_set_list(header, "deps", deps + [tid]) + body, create_dirs=False)
    print(msg(mt, "tickets.new.lane_joined", id=tid, rec=rec), file=sys.stderr)


def cmd_tickets_new(args, root):
    """`prdt tickets new` — scaffold a frame ticket (T-685): the next global id,
    full frontmatter in frame order, and the frame's H2 keys already in place
    so a worker/PO fills content instead of retyping structure. `options` is
    the one H2 key gated on `type` — required for `decision`, so `new` seeds it
    for that type only (TICKET_FRAME_REQUIRED, the one shared frame table)."""
    mt = load_messages()  # T-1521: human lines from prdt-messages.json; the printed link stays as-is
    if not args.type:
        sys.exit(msg(mt, "tickets.new.error.type_required", types="/".join(TICKET_TYPES)))
    if not args.slug or not SLUG_RE.match(args.slug):
        sys.exit(msg(mt, "tickets.new.error.slug"))
    ttype = args.type
    # T-1497: `--place` names the fixed place a decision ticket answers (closed list).
    place = getattr(args, "place", None)
    if place is not None and ttype != "decision":
        sys.exit(msg(mt, "tickets.new.error.place_not_decision"))
    # T-1653 (QA qa1 D): a `--decision` that is not an open decision ticket is refused before
    # anything is written — the work ticket included.
    dec_arg = getattr(args, "decision", None)
    if dec_arg and not getattr(args, "options", False):
        sys.exit(msg(mt, "tickets.new.error.decision_needs_options"))
    if getattr(args, "options", False) and ttype != "decision" and dec_arg and not _open_decision(root, dec_arg):
        sys.exit(msg(mt, "tickets.options.not_decision", id=dec_arg))
    # T-1276: `title` is optional free text in the project's user_lang — any
    # language, never matched against a script or wordlist; only the
    # frontmatter's one-line shape is enforced.
    title = (getattr(args, "title", None) or "").strip() or None
    if title and any(c in title for c in "\r\n"):
        sys.exit(msg(mt, "tickets.new.error.title_one_line"))
    line = getattr(args, "line", None)
    # T-1084: an explicit placement. `--backlog` → backlog/; `--version [<product>/]vX.Y`
    # → that version's folder (created if absent). A product prefix on --version is
    # the same release-line rule as --product; both naming different products is an error.
    explicit = getattr(args, "version", None)
    if getattr(args, "backlog", False):
        if explicit:
            sys.exit(msg(mt, "tickets.new.error.backlog_and_version"))
        explicit = "backlog"
    if explicit:
        pref, bare = split_line_id(explicit)
        if pref is not None:
            if line is not None and line != pref:
                sys.exit(msg(mt, "tickets.new.error.product_mismatch", version=safe_label(explicit),
                             product=safe_label(pref), given=safe_label(line)))
            line = pref
        if not is_version_path_id(bare):
            sys.exit(msg(mt, "tickets.new.error.version_not_id", version=safe_label(str(explicit))))
    # T-1298: a product named by --product OR by --version's `<product>/` part.
    asked_product = line
    if line is not None and line not in project_line_names(root):
        if line == _resource_project_slug(root):
            line = None
        else:
            sys.exit(msg(mt, "tickets.new.error.product_unknown", product=safe_label(line)))
    added = project_line_names(root)
    if added:
        _tickets_new_product_check(root, added, asked_product, line, explicit)
    # T-1298: `--product` in a project of two or more products → that product's own
    # counter `T-<PREFIX>-<n>`; otherwise the one global `T-NNN` counter as before.
    if asked_product is not None and added:
        home = product_dir_name(_resource_project_slug(root))
        prod = line if line is not None else home
        tid = next_ticket_id(root, ticket_prefix(root, prod, [home] + added,
                                                 persist=not getattr(args, "dry_run", False)))
    else:
        tid = next_ticket_id(root)
    if explicit:
        version = join_line_id(line, split_line_id(explicit)[1])
    else:
        try:
            version = current_version_id(root, line)
        except ValueError as e:
            sys.exit(msg(mt, "tickets.new.error.version", error=e))
    # T-1734: refused before anything is written when the version needs a lane choice
    lane_rec = _tickets_new_lane(root, mt, args, line, version, ttype)
    # T-1384 (T-1385 = A): a ticket born in its product's open version records the stage
    # po-state holds now, so the stage counts (statusline · viewer, `ticket_stage`) place it
    # where it was made. Backlog, another version, or a retro · idle stage → no key.
    stage_now = None
    try:
        if version == current_version_id(root, line):
            s_ = line_state(read_json(root / ".prdt" / "po-state.json"), line)[0]
            stage_now = s_ if s_ in COUNTED_STAGES else None
    except ValueError:
        stage_now = None
    # `type: decision` forces `assignee: user` (contracts §Tickets) — never a
    # CLI choice, the same way the frame itself is never a per-ticket choice.
    assignee = "user" if ttype == "decision" else (args.assignee or "po")
    # T-1568: a deploy decision names what ships — `target:` + row A of `options` (deploy design §6 I7).
    target, deploy_options = _deploy_decision_fill(root, line, version) if place == "deploy" else (None, None)
    fm = {"id": tid, "slug": args.slug, "title": title, "type": ttype, "stage": stage_now, "status": "open", "assignee": assignee,
          "place": place, "target": target, "feature": args.feature, "prd_item": args.prd_item,
          "deps": "[" + ", ".join(args.deps) + "]" if args.deps else None,
          # The MACHINE's local date, not UTC (T-685 fix — PO-observed at
          # 2026-09-24 KST: a scaffold landed `created: 2026-09-23` because
          # this read UTC, which is still the previous day west of UTC in
          # the evening KST). `created:` is a plain local-calendar-date
          # string everywhere else it is read (`TICKET_FRAME_LANDING_DATE`
          # string-compare, `fmt --check`'s landing-date gate) — `datetime.now()`
          # with no tz reads the OS local clock, same as the operator sees it.
          "created": datetime.now().strftime("%Y-%m-%d")}
    fm_lines = ["---"] + [f"{k}: {fm[k]}" for k in TICKET_FRONTMATTER_ORDER if fm.get(k) is not None] + ["---"]
    # `options` is the one H2 key gated by `type` (TICKET_FRAME_REQUIRED —
    # required for `decision`, optional otherwise); every other key scaffolds
    # regardless of type. A `decision` ticket's `options` is seeded with the
    # annex's empty table shape (TICKET_OPTIONS_TABLE_SCAFFOLD), not a bare
    # heading — the PO fills cells, never recalls the shape from memory.
    # T-1653 (T-1638 rule): `--options` on a work ticket opens a decision ticket for the ask
    # (after this one is written, below) — a work ticket never gets the table.
    with_options = ttype == "decision"
    body_keys = [k for k in TICKET_FRAME_KEYS if k != "options" or with_options]
    def _section(k):
        if k == "options" and with_options:
            return f"## options\n\n{deploy_options or TICKET_OPTIONS_TABLE_SCAFFOLD}\n"
        if k == "outcome" and ttype == "decision":
            return f"## outcome\n\n{TICKET_DECISION_OUTCOME_SCAFFOLD}"
        return f"## {k}\n\n"
    body = "".join(_section(k) for k in body_keys)
    text = "\n".join(fm_lines) + "\n\n" + body
    tdir = tickets_version_dir(root, version)
    path = tdir / f"{tid}.md"
    if getattr(args, "dry_run", False):
        # T-1084: nothing is written, no dir created, no reindex; the id is derived
        # from disk so none is consumed.
        print(msg(mt, "tickets.new.dry_run", path=path) + "\n" + "\n".join(fm_lines))
        return
    tdir.mkdir(parents=True, exist_ok=True)
    if path.exists():
        sys.exit(msg(mt, "tickets.new.error.collision", path=path))
    atomic_write_text(path, text)
    if lane_rec:
        _tickets_new_join_lane(root, mt, tid, lane_rec)
    # T-1014: the derived index learns the new ticket before this command exits —
    # the statusline gates a ticket id's link on its index row, so a stale index
    # left a freshly created id unclickable until some other command reindexed.
    reindex_tickets(root, open_db(root))
    # T-995: the new ticket is in the viewer before anyone can mention it — the
    # viewer is regenerated here (the generator writes the ticket's at/ page
    # itself) and the paste-ready line is the viewer link, the md file link
    # only when the viewer cannot be generated.
    # A project that never generated its viewer has nothing to keep fresh (T-838):
    # it gets the file link, which opens as it is.
    # T-992: a version-folder ticket created without `--prd-item` gets a one-line
    # hint naming the open section's item keys — advisory, stderr (stdout stays
    # the paste-ready link), never blocks the create above.
    if not args.prd_item and ttype != "decision" and not explicit \
            and not version.endswith("backlog"):
        hint = prd_item_hint(root, line)
        if hint:
            print(hint, file=sys.stderr)
    if (Path(root) / VIEWER_REL / "viewer.html").is_file():
        print(viewer_links(root, [tid], labels={tid: str(path.resolve())})[0])
    else:
        print(f"[{tid}](file://{file_url_path(path.resolve())})")
    if getattr(args, "options", False) and ttype != "decision":
        _link_decision(root, mt, tid, path, version, getattr(args, "decision", None), args.feature)
    return tid


def split_ticket_header_body(text):
    """Frontmatter block (verbatim, delimiters included) + everything after it.
    `fmt` never parses or rewrites the header — only H2 lines in the body — so
    this is a byte split, not `parse_frontmatter`'s YAML-subset read."""
    if not text.startswith("---\n"):
        return "", text
    end = text.find("\n---", 4)
    if end < 0:
        return "", text
    nl = text.find("\n", end + 1)
    cut = (nl + 1) if nl >= 0 else len(text)
    return text[:cut], text[cut:]


H2_RE = re.compile(r"^## (.+?)[ \t]*$", re.M)


def resolve_frame_heading(raw):
    """A body H2's raw heading text → (canonical_key_or_None, exact_bool).
    `exact_bool` is False whenever `fmt` would rewrite the heading LINE even
    though it already resolves (wrong case, a known alias) — the same
    predicate both `fmt`'s rewrite and `fmt --check`'s violation list read."""
    t = raw.strip()
    tl = t.lower()
    if tl in TICKET_FRAME_KEYS:
        return tl, t == tl
    if tl in TICKET_FRAME_ALIASES:
        return TICKET_FRAME_ALIASES[tl], False
    if t in TICKET_FRAME_ALIASES:
        return TICKET_FRAME_ALIASES[t], False
    return None, False


def fmt_ticket_body(body, ttype, status):
    """The one transform `fmt` and `fmt --check` share: parse `body`'s H2
    sections, fold them onto the frame (order, spelling, aliases, stray H2 →
    `###` under the nearest key), and report every violation found along the
    way. Returns (new_body, violations[]) — `new_body == body` iff there is
    nothing to change (the idempotence property T-685 tests)."""
    matches = list(H2_RE.finditer(body))
    preamble = body[:matches[0].start()] if matches else body
    segments = []
    for i, m in enumerate(matches):
        start = m.end() + 1 if m.end() < len(body) and body[m.end():m.end() + 1] == "\n" else m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        content = body[start:end]
        key, exact = resolve_frame_heading(m.group(1))
        segments.append({"raw": m.group(1).strip(), "key": key, "exact": exact, "content": content})

    violations = []
    key_content = {}
    pending_leading = []       # [(demoted_text, violation_index)] — no key seen yet
    pending_slot_by_content = {}
    last_key = None
    for seg in segments:
        if seg["key"]:
            chunks = key_content.setdefault(seg["key"], [])
            if pending_leading:
                chunks[:0] = [d for d, _ in pending_leading]
                for _, vidx in pending_leading:
                    violations[vidx] = (f"stray heading `{pending_slot_by_content[vidx]}` "
                                        f"— demoted under `{seg['key']}`")
                pending_leading = []
            chunks.append(seg["content"])
            if not seg["exact"]:
                violations.append(f"heading `{seg['raw']}` → `{seg['key']}`")
            last_key = seg["key"]
        else:
            demoted = f"### {seg['raw']}\n{seg['content']}"
            if last_key is None:
                violations.append(None)  # placeholder — target unknown until a key follows
                vidx = len(violations) - 1
                pending_slot_by_content[vidx] = seg["raw"]
                pending_leading.append((demoted, vidx))
            else:
                key_content.setdefault(last_key, []).append(demoted)
                violations.append(f"stray heading `{seg['raw']}` — demoted under `{last_key}`")
    if pending_leading:
        # every stray heading ran out of a following key too — the whole
        # ticket has no recognizable H2 at all; anchor them on `problem`.
        chunks = key_content.setdefault("problem", [])
        chunks[:0] = [d for d, _ in pending_leading]
        for _, vidx in pending_leading:
            violations[vidx] = f"stray heading `{pending_slot_by_content[vidx]}` — demoted under `problem`"

    file_order = []
    for seg in segments:
        if seg["key"] and seg["key"] not in file_order:
            file_order.append(seg["key"])
    want_order = [k for k in TICKET_FRAME_KEYS if k in file_order]
    if file_order != want_order:
        violations.append(f"heading order: got {file_order} — want {want_order}")

    if "problem" not in key_content:
        violations.append("missing required key `problem`")
    if "acceptance" not in key_content:
        violations.append("missing required key `acceptance`")
    if ttype == "decision":
        opts = "".join(key_content.get("options", []))
        if not opts.strip():
            violations.append("type: decision requires `options` with a `recommend` cell")
        elif "recommend" not in opts.lower():
            violations.append("`options` is missing a `recommend` cell (required for type: decision)")
    # T-1258: a `decision` scaffold's bare `### why` (and legacy `### how|module|what`) lines are
    # structure, not content — they never satisfy "done requires outcome".
    outcome_text = _DECISION_OUTCOME_HEADING_RE.sub("", "".join(key_content.get("outcome", [])))
    if status == "done" and not outcome_text.strip():
        violations.append("status: done requires `outcome`")

    new_body = preamble + "".join(
        f"## {k}\n{''.join(key_content[k])}" for k in TICKET_FRAME_KEYS if k in key_content)
    return new_body, violations


# ── T-1424 K3: what `fmt --check` · `doctor` can see exactly (proposal §2 K3 table) ──
_K3_H3_RE = re.compile(r"^###[ \t]+(.+?)[ \t]*$", re.M)
_K3_BODY_H3 = ("본문", "body")
_K3_STEPS_H3 = ("단계", "steps")
_K3_LINK_RE = re.compile(r"\]\(([^)\s]+)\)")
_K3_STATE_RE = re.compile(r"commit|커밋", re.I)
# K3-c: a § link into an artifact, or into any docs/** design · features doc (design/x.md · design.md · features/x.md).
_K3_DOC_PATH = r"(?:artifacts/[^\s)\]`]+|docs/[^\s)\]`]*(?:design|features)[^\s)\]`]*)\.(?:md|html)"
_K3_DOC_SECTION_RE = re.compile(_K3_DOC_PATH + r"[^\n]*§|§[^\n]*" + _K3_DOC_PATH)
# K3-a · b · d bind only a ticket created or closed on/after the day K3 landed; an older one
# gets the same lines as advisories, so its `fmt --check` exit code stays as it was.
K3_LANDING_DATE = "2026-11-24"   # the day T-1424 K3 landed
_K3_PATH_RE = re.compile(r"docs/[\w./-]+|https?://\S+|~/\.prdt/\S+|artifacts/\S+")


def _k3_h3_block(body, labels):
    """Text under the first `### <label>` (label = the heading's first word), to the next `##`/`###`; None when absent."""
    for m in _K3_H3_RE.finditer(body):
        head = m.group(1).strip().lower()
        if any(head == l or head.startswith(l + " ") or head.startswith(l + "(") for l in labels):
            rest = body[m.end():]
            n = re.search(r"^#{2,3}[ \t]", rest, re.M)
            return rest[:n.start()] if n else rest
    return None


def _k3_link_exists(root, ticket_path, target):
    t = target.split("#", 1)[0].split("?", 1)[0]
    if t.startswith("file://"):
        t = t[len("file://"):]
    if t.startswith(("http://", "https://")) or not t:
        return True
    cands = [Path(t)] if t.startswith("/") else [Path(root) / t, Path(ticket_path).parent / t]
    if "docs/" in t and not t.startswith("/"):
        cands.append(Path(root) / t[t.index("docs/"):])
    return any(c.exists() for c in cands)


def ticket_context_report(root, fm, body, ticket_path):
    """(violations, advisories) of T-1424 K3 for one ticket (dropped → none).
    K3-a `### 본문` without a file link or state · K3-b an `options`/`evidence` link into
    `artifacts/` whose file is not on disk · K3-c (advisory) an open impl · design · ops
    (not `gate:` · `bundles:` · `assignee: user`) with no `### 단계` and no design-doc §
    link · K3-d an ops (run) `done` with no path · URL in `### 단계` or `outcome`."""
    viol, adv = [], []
    status, ttype = fm.get("status"), fm.get("type")
    if status == "dropped":
        return viol, adv
    sec = lambda k: _dec_section(body, k)
    b = _k3_h3_block(body, _K3_BODY_H3)
    if b is not None:
        if not _K3_LINK_RE.search(b) and not _K3_PATH_RE.search(b):
            viol.append("`### 본문` has no file link (K3-a)")
        if not _K3_STATE_RE.search(b):
            viol.append("`### 본문` has no state: commit or uncommitted (K3-a)")
    for k in ("options", "evidence"):
        for m in _K3_LINK_RE.finditer(sec(k)):
            if "artifacts/" in m.group(1) and not _k3_link_exists(root, ticket_path, m.group(1)):
                viol.append(f"`{k}` links {m.group(1)} — no such file (K3-b)")
    run_ops = ttype == "ops" and not fm.get("gate") and not fm.get("bundles")
    steps = _k3_h3_block(body, _K3_STEPS_H3)
    if status == "open" and (ttype in ("impl", "design") or run_ops) and fm.get("assignee") != "user":
        pre = "".join(sec(k) for k in ("problem", "options", "related", "acceptance"))
        if steps is None and not _K3_DOC_SECTION_RE.search(pre):
            adv.append("advisory: no `### 단계` under `problem` and no design-doc § link (K3-c)")
    if status == "done" and run_ops and fm.get("assignee") != "user" and not _K3_PATH_RE.search((steps or "") + sec("outcome")):
        viol.append("ops done with no result path or URL in `### 단계` or `outcome` (K3-d)")
    if not k3_due(fm):
        return [], ["advisory: " + v for v in viol] + adv
    return viol, adv


def k3_due(fm):
    """K3-a · b · d bind a ticket created or closed on/after K3_LANDING_DATE. A missing or
    malformed `created` is checked (never read as old, T-715)."""
    created, closed = fm.get("created"), fm.get("closed")
    for d in (created, closed):
        if isinstance(d, str) and TICKET_CREATED_DATE_RE.match(d) and d >= K3_LANDING_DATE:
            return True
    return not (isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created))


# T-1299: optional frontmatter key `request: R-NNN` — the external request
# record a ticket serves (ntf-pm reports read request → work links from it).
TICKET_REQUEST_RE = re.compile(r"^R-\d+$")


def cmd_tickets_options(args, root):
    """`prdt tickets options <id…>` (T-1491) — put the `## options` table frame into
    an existing ticket, between `problem` and the next frame key. A ticket that
    already has an `options` key is left untouched."""
    con = open_db(root)
    reindex_tickets(root, con)
    mt = load_messages()  # T-1521
    if not args.ids:
        sys.exit(msg(mt, "tickets.options.usage"))
    hit = dict(con.execute(
        "SELECT id, path FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.ids)),
        args.ids).fetchall())
    failed = False
    after = TICKET_FRAME_KEYS[TICKET_FRAME_KEYS.index("options") + 1:]
    rows = {r[0]: (r[1], r[2]) for r in con.execute(
        "SELECT id, type, version FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.ids)), args.ids)}
    for tid in args.ids:
        if tid not in hit:
            print(msg(mt, "tickets.not_found", id=tid))
            failed = True
            continue
        path = root / hit[tid]
        if rows[tid][0] != "decision":
            # T-1653: a work ticket's ask lives in its own decision ticket — opened (or the
            # `--decision` one linked), named in `deps` and `## options`, never a table here.
            if not _link_decision(root, mt, tid, path, rows[tid][1], getattr(args, "decision", None),
                                  parse_frontmatter(path)[0].get("feature")):
                failed = True
            continue
        text = path.read_text(encoding="utf-8")
        header, body = split_ticket_header_body(text)
        spans = [(m.start(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
        if any(k == "options" for _, k in spans):
            print(msg(mt, "tickets.options.exists", id=tid))
            continue
        frame = f"## options\n\n{TICKET_OPTIONS_TABLE_SCAFFOLD}\n"
        at = next((pos for pos, k in spans if k in after), None)
        if at is None:
            new_body = body + ("" if body.endswith("\n\n") else "\n" if body.endswith("\n") else "\n\n") + frame
        else:
            new_body = body[:at] + frame + body[at:]
        state_write(root, path, header + new_body, create_dirs=False)
        print(msg(mt, "tickets.options.added", id=tid))
    if failed:
        sys.exit(1)


def _open_decision(root, dec_id):
    """True when `dec_id` is an open `type: decision` ticket in the index."""
    row = open_db(root).execute("SELECT type, status FROM tickets WHERE id = ?", (dec_id,)).fetchone()
    return bool(row) and tuple(row) == ("decision", "open")


def _linked_open_decision(root, path):
    """T-1653: the first open decision ticket named in the work ticket's own `## options` section
    (`- <id>` line), else None — a decision that is only in `deps` is a dependency, not this ask."""
    for dec in options_linked_ids(path.read_text(encoding="utf-8")):
        if _open_decision(root, dec):
            return dec
    return None


def _link_decision(root, mt, tid, path, version, dec_id=None, feature=None):
    """T-1653: the decision ticket for work ticket `tid`'s ask — `dec_id` when given (an open
    `type: decision` ticket), else an open decision already in `tid`'s `deps`, else a new one
    opened in the same version folder — added to `tid`'s
    `deps` (existing ids kept) and as a `- <id>` line in its `## options` (section made after
    `problem` when absent). An id already in both changes nothing. False when `dec_id` is refused."""
    if dec_id:
        if not _open_decision(root, dec_id):
            print(msg(mt, "tickets.options.not_decision", id=dec_id), file=sys.stderr)
            return False
        opened = False
    elif _linked_open_decision(root, path):
        # T-1653 (QA qa1 C): a second run reuses the open decision already linked — never a second one.
        dec_id = _linked_open_decision(root, path)
        opened = False
    else:
        fm0 = parse_frontmatter(path)[0]
        ns = argparse.Namespace(type="decision", slug=f"{fm0.get('slug') or tid.lower()}-choice", title=None,
                                line=None, version=None if version == "backlog" else version,
                                backlog=version == "backlog", assignee=None, feature=feature, prd_item=None,
                                deps=None, place=None, dry_run=False, options=False)
        dec_id = cmd_tickets_new(ns, root)
        opened = True
    text = path.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    deps = parse_frontmatter_text(text)[0].get("deps") or []
    deps = [deps] if isinstance(deps, str) else list(deps)
    if dec_id not in deps:
        header = _fm_set_list(header, "deps", deps + [dec_id])
    spans = [(m.start(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
    after = TICKET_FRAME_KEYS[TICKET_FRAME_KEYS.index("options") + 1:]
    at = next((pos for pos, k in spans if k == "options"), None)
    if at is not None:
        end = next((pos for pos, _k in spans if pos > at), len(body))
        seg = body[at:end]
        if not re.search(rf"^\s*-\s+{re.escape(dec_id)}\b", seg, re.M):
            core = seg.rstrip("\n")
            body = body[:at] + core + f"\n- {dec_id}\n\n" + body[end:]
    else:
        frame = f"## options\n\n- {dec_id}\n\n"
        at = next((pos for pos, k in spans if k in after), None)
        body = (body[:at] + frame + body[at:]) if at is not None else \
            body + ("" if body.endswith("\n\n") else "\n" if body.endswith("\n") else "\n\n") + frame
    if header + body != text:
        state_write(root, path, header + body, create_dirs=False)
        reindex_tickets(root, open_db(root))
    print(msg(mt, "tickets.options.decision_opened" if opened else "tickets.options.decision_linked",
              id=tid, dec=dec_id))
    return True


# T-1547 (T-1467 I5): `prdt tickets carry` — a carry-over to the next version is a record, not a
# PRD Non-goals row. Design: docs/productune/artifacts/v1.17/prd-hand-structures-to-records.md §2.
# One command does every write so any session leaves the same shape: the version-folder move
# (`git mv` when a git tracks the file), one `carried:` entry appended, one `## log` line, and
# the id dropped from the from-version lane record's `bundles:` (a bundle record moving on).
CARRY_WHEN = ("intake", "gate-met", "ship-entry")
CARRY_GROUNDS = ("none", "dependency", "double-move", "observation")
_CARRY_VERSION_DIR_RE = re.compile(r"^v(\d+)\.(\d+)$")


def _fm_set_list(header, key, items, before="created"):
    """`header` (split_ticket_header_body's verbatim block) with `key` written as one line
    `key: [a, b]` — a block list's `- ` lines go with the old key line. An absent key is inserted
    before the `before:` line, else before the closing `---`. Every other line stays byte-equal."""
    lines = header.split("\n")
    close = next((i for i in range(1, len(lines)) if lines[i].startswith("---")), len(lines))
    new = f"{key}: [{', '.join(items)}]"
    key_re = re.compile(rf"^{re.escape(key)}:(.*)$")
    for i in range(1, close):
        m = key_re.match(lines[i])
        if m:
            j = i + 1
            if m.group(1).strip() == "":
                while j < close and re.match(r"^\s+-\s+", lines[j]):
                    j += 1
            return "\n".join(lines[:i] + [new] + lines[j:])
    at = next((i for i in range(1, close) if re.match(rf"^{re.escape(before)}:", lines[i])), close)
    return "\n".join(lines[:at] + [new] + lines[at:])


def _body_append_log(body, line):
    """`body` with `line` as the last line of its `## log` section (one added at the end when absent)."""
    spans = [(m.start(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
    starts = [s for s, _ in spans]
    at = next((s for s, k in spans if k == "log"), None)
    if at is None:
        return body.rstrip("\n") + f"\n\n## log\n\n{line}\n"
    end = next((s for s in starts if s > at), len(body))
    seg = body[at:end]
    core = seg.rstrip("\n")
    trail = seg[len(core):]
    return body[:at] + core + "\n" + line + (trail or "\n") + body[end:]


def _carry_move(root, src, dst):
    """Move `src` → `dst` (dst's folder made first). `git mv` through whichever git tracks the
    file — the meta repo, else the repo the project root sits in — so history follows the
    content; a file no git tracks is renamed. Returns (how, error_or_None)."""
    rs, rd = str(src.relative_to(root)), str(dst.relative_to(root))
    os.makedirs(dst.parent, exist_ok=True)
    if meta_repo_present(root):
        prob = meta_git_trust_problem(root)
        if prob:
            return "git mv (meta)", meta_git_refusal(prob)
        if _meta_git(root, ["ls-files", "--error-unmatch", "--", rs]).returncode == 0:
            r = _meta_git(root, ["mv", "--", rs, rd])
            return "git mv (meta)", (None if r.returncode == 0 else (r.stderr or r.stdout).strip())
    try:
        tracked = _git(["ls-files", "--error-unmatch", "--", rs], root).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        tracked = False
    if tracked:
        r = _git(["mv", "--", rs, rd], root)
        return "git mv", (None if r.returncode == 0 else (r.stderr or r.stdout).strip())
    os.rename(src, dst)
    return "mv", None


def cmd_tickets_carry(args, root):
    """`prdt tickets carry T-NNN --when <intake|gate-met|ship-entry> [--ground <…>] [--note <text>]`
    (T-1547) — design §2. `--ground` names the §Gate met ground kind; `intake` writes none. The
    ground's own words (user quote · commit) go in `--note`, onto the `## log` line, never the key."""
    mt = load_messages()  # T-1521: human lines from prdt-messages.json; the `## log` line written stays as-is
    if len(args.ids) != 1:
        sys.exit(msg(mt, "tickets.carry.usage"))
    when = args.when
    if when not in CARRY_WHEN:
        sys.exit(msg(mt, "tickets.carry.error.when", choices=" | ".join(CARRY_WHEN)))
    ground = args.ground or ("none" if when == "intake" else None)
    if ground is None:
        sys.exit(msg(mt, "tickets.carry.error.ground_needed", when=when, grounds="|".join(CARRY_GROUNDS)))
    if when == "intake" and ground != "none":
        sys.exit(msg(mt, "tickets.carry.error.intake_ground"))
    tid = args.ids[0]
    # Over the scanned rows, not the id-keyed index: an id in two files is one index row.
    hit = [(r["path"], r["status"]) for r, _p, _x in (scan_tickets(root) or []) if r["id"] == tid]
    if not hit:
        sys.exit(msg(mt, "tickets.carry.error.not_found", id=tid))
    if len(hit) > 1:
        sys.exit(msg(mt, "tickets.carry.error.duplicate", id=tid, files=", ".join(sorted(h[0] for h in hit))))
    rel, status = hit[0]
    if status != "open":
        sys.exit(msg(mt, "tickets.carry.error.not_open", id=tid, status=status))
    src = root / rel
    m = _CARRY_VERSION_DIR_RE.match(src.parent.name)
    if not m:
        sys.exit(msg(mt, "tickets.carry.error.not_version_dir", id=tid, dir=src.parent.name))
    from_v, to_v = src.parent.name, f"v{m.group(1)}.{int(m.group(2)) + 1}"
    dst = src.parent.parent / to_v / src.name
    if os.path.lexists(dst):
        sys.exit(msg(mt, "tickets.carry.error.exists", path=docs_rel(root, dst)))
    today = datetime.now().strftime("%Y-%m-%d")
    entry = f"{from_v} {when} {today} {ground}"
    text = src.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    if not header:
        sys.exit(msg(mt, "tickets.carry.error.no_frontmatter", path=docs_rel(root, src)))
    fm = parse_frontmatter_text(text)[0]
    prior = fm.get("carried") if isinstance(fm.get("carried"), list) else []
    log_line = f"- {today} PO: carried {from_v} → {to_v} ({when}, ground: {ground})"
    if args.note:
        log_line += f" — {' '.join(args.note.split())}"
    new_text = _fm_set_list(header, "carried", prior + [entry]) + _body_append_log(body, log_line)
    # Lane records of the from-version that hold this id in `bundles:` drop it (design §2).
    holders = []
    for p in sorted(src.parent.glob("*.md")):
        if p == src or p.is_symlink() or not p.is_file():
            continue
        ptext = p.read_text(encoding="utf-8")
        pb = parse_frontmatter_text(ptext)[0].get("bundles")
        if isinstance(pb, list) and tid in pb:
            ph, pbody = split_ticket_header_body(ptext)
            holders.append((p, _fm_set_list(ph, "bundles", [b for b in pb if b != tid]) + pbody))
    if args.dry_run:
        print(msg(mt, "tickets.carry.dry_move", id=tid, src=docs_rel(root, src), dst=docs_rel(root, dst)))
        print(msg(mt, "tickets.carry.dry_carried", entry=entry))
        print(msg(mt, "tickets.carry.dry_log", line=log_line))
        for p, _ in holders:
            print(msg(mt, "tickets.carry.bundles_out", id=tid, path=docs_rel(root, p)))
        return
    how, err = _carry_move(root, src, dst)
    if err:
        sys.exit(msg(mt, "tickets.carry.error.move_failed", how=how, error=err))
    state_write(root, dst, new_text, create_dirs=False)
    for p, ptext in holders:
        state_write(root, p, ptext, create_dirs=False)
    print(msg(mt, "tickets.carry.done", id=tid, src=from_v, dst=to_v, how=how, entry=entry))
    for p, _ in holders:
        print(msg(mt, "tickets.carry.bundles_out", id=tid, path=docs_rel(root, p)))
    reindex_tickets(root, open_db(root))


# ── T-1831: `prdt tickets answer` — the write that records a decision's answer ─────────────
# contracts/tickets.md §type: decision: the closing write adds `answer: [<id>…]` · `answered: <date>` ·
# `answer_quote: "<reply verbatim>"` and quotes the reply into `## outcome`. One command does that write so
# every reader (`prdt_lanes.decision_answer`) gets the same keys. `answer_quote` is written with
# `json.dumps` (double-quoted, escapes kept): the frontmatter parser strips quote characters, so readers take
# the raw line (`prdt_lanes._fm_quote_value`). Status is left as it is — closing stays the PO's write.
_OPTION_ID_RE = re.compile(r"^([A-Z][0-9]?|[0-9]+)(?![A-Za-z0-9])")
_ANSWER_ID_RE = re.compile(r"^(?:[A-Z][0-9]?|[0-9]+)$")


def decision_option_ids(body):
    """The option ids of a decision body's `## options` table: each data row's first cell (`A`, or the older
    `A 이름` form), `*` · backtick marks dropped, in table order. [] when there is no table."""
    spans = [(m.start(), m.end(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
    at = next(((st, en) for st, en, k in spans if k == "options"), None)
    if at is None:
        return []
    end = next((st for st, _en, _k in spans if st > at[0]), len(body))
    ids, seen_sep = [], False
    for ln in body[at[1]:end].splitlines():
        s = ln.strip()
        if not s.startswith("|"):
            if seen_sep and s:
                seen_sep = False   # the table ended; a second table starts over at its separator
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c) and any(cells):
            seen_sep = True
            continue
        if not seen_sep:
            continue
        m = _OPTION_ID_RE.match(re.sub(r"[*`]", "", cells[0]).strip())
        if m and m.group(1) not in ids:
            ids.append(m.group(1))
    return ids


def _fm_set_scalar(header, key, rendered, before="created"):
    """`header` with `key: <rendered>` as one line — replacing the key's line (and a block list under it), or
    inserted before the `before:` line, else before the closing `---`. Every other line stays byte-equal."""
    lines = header.split("\n")
    close = next((i for i in range(1, len(lines)) if lines[i].startswith("---")), len(lines))
    new = f"{key}: {rendered}"
    key_re = re.compile(rf"^{re.escape(key)}:(.*)$")
    for i in range(1, close):
        m = key_re.match(lines[i])
        if m:
            j = i + 1
            if m.group(1).strip() == "":
                while j < close and re.match(r"^\s+-\s+", lines[j]):
                    j += 1
            return "\n".join(lines[:i] + [new] + lines[j:])
    at = next((i for i in range(1, close) if re.match(rf"^{re.escape(before)}:", lines[i])), close)
    return "\n".join(lines[:at] + [new] + lines[at:])


_LINE_BREAKS_RE = re.compile(r"\s*[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]\s*")


def _body_outcome_quote(body, line, own_re=None):
    """`body` with `line` as the first line of `## outcome` (before `### why`); the section is made before
    `## log` when absent. A body already holding that exact line is returned unchanged; an earlier quote
    line of this command's own shape (`own_re`, matched against a whole line inside `## outcome`) is
    replaced in place, so a re-answer leaves one quote line. Lines are split on `\\n` only."""
    spans = [(m.start(), m.end(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
    at = next(((st, en) for st, en, k in spans if k == "outcome"), None)
    if at is not None and own_re is not None:
        end = next((st for st, _en, _k in spans if st > at[0]), len(body))
        sect = body[at[1]:end].split("\n")
        hit = [i for i, ln in enumerate(sect) if own_re.fullmatch(ln.rstrip())]
        if hit:
            sect[hit[0]] = line
            for i in reversed(hit[1:]):
                del sect[i]
            return body[:at[1]] + "\n".join(sect) + body[end:]
    if any(ln.rstrip() == line for ln in body.split("\n")):
        return body
    if at is None:
        frame = f"## outcome\n\n{line}\n\n"
        lg = next((st for st, _en, k in spans if k == "log"), None)
        if lg is None:
            return body.rstrip("\n") + "\n\n" + frame.rstrip("\n") + "\n"
        return body[:lg] + frame + body[lg:]
    end = next((st for st, _en, _k in spans if st > at[0]), len(body))
    rest = body[at[1]:end].lstrip("\n")
    return body[:at[1]] + "\n\n" + line + "\n" + ("\n" + rest if rest else "\n") + body[end:]


def cmd_tickets_answer(args, root):
    """`prdt tickets answer T-NNN [<pick>…] --quote "<reply>"` (T-1831) — write a decision's answer keys
    (`answer` · `answered` = today, local time · `answer_quote` = json.dumps) and the verbatim quote line
    into `## outcome`. Refused: not a `type: decision` ticket · a pick not among its `## options` ids ·
    no quote. No pick = `answer: []` (no option fits, contracts/tickets.md)."""
    mt = load_messages()
    if not args.ids or getattr(args, "quote", None) is None:
        sys.exit(msg(mt, "tickets.answer.usage"))
    tid, picks = args.ids[0], args.ids[1:]
    quote = args.quote
    if not quote.strip():
        sys.exit(msg(mt, "tickets.answer.error.empty_quote", id=tid))
    con = open_db(root)
    reindex_tickets(root, con)
    row = con.execute("SELECT path, type FROM tickets WHERE id = ?", (tid,)).fetchone()
    if not row:
        sys.exit(msg(mt, "tickets.not_found", id=tid))
    if row[1] != "decision":
        sys.exit(msg(mt, "tickets.answer.error.not_decision", id=tid, type=row[1] or "-"))
    path = root / row[0]
    text = path.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    if not header:
        sys.exit(msg(mt, "tickets.answer.error.no_frontmatter", id=tid))
    ids = decision_option_ids(body)
    norm = []
    for p in picks:
        k = p.strip().upper() if re.fullmatch(r"[A-Za-z][0-9]?", p.strip()) else p.strip()
        if k not in ids:
            sys.exit(msg(mt, "tickets.answer.error.pick", id=tid, pick=p, ids=" · ".join(ids) or "-"))
        if k not in norm:
            norm.append(k)
    date_arg = getattr(args, "date", None)
    if date_arg is not None:
        try:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_arg):
                raise ValueError(date_arg)
            datetime.strptime(date_arg, "%Y-%m-%d")
        except ValueError:
            sys.exit(msg(mt, "tickets.answer.error.date", id=tid, date=date_arg))
    today = date_arg or datetime.now().strftime("%Y-%m-%d")
    header = _fm_set_list(header, "answer", norm)
    header = _fm_set_scalar(header, "answered", today)
    header = _fm_set_scalar(header, "answer_quote", json.dumps(quote, ensure_ascii=False))
    one_line = _LINE_BREAKS_RE.sub(" ", quote.strip())
    tmpl = msg(mt, "tickets.answer.outcome_line", date="\x00D", quote="\x00Q")
    own_re = re.compile(re.escape(tmpl).replace("\x00D", r"\d{4}-\d{2}-\d{2}").replace("\x00Q", r".*"))
    body = _body_outcome_quote(body, msg(mt, "tickets.answer.outcome_line", date=today, quote=one_line), own_re)
    if header + body != text:
        state_write(root, path, header + body, create_dirs=False)
        reindex_tickets(root, open_db(root))
    print(msg(mt, "tickets.answer.done", id=tid, picks=", ".join(norm), date=today))


def ticket_answer_key_problems(fm, text):
    """fmt --check value checks (T-1831, contracts/tickets.md §The ticket rules) → findings: `answer` an id
    list · `answered` · `problem_confirmed` a date · `answer_quote` non-empty · `recommend` an id ·
    `reversed_by` a ticket id · `started_by` user · `stage` a stage; the answer keys on `type: decision` only."""
    out = []
    if fm.get("type") != "decision":
        out += [f"{k}: is for `type: decision` only" for k in DECISION_ANSWER_KEYS if k in fm]
    if "answer" in fm:
        v = fm["answer"]
        vals = v if isinstance(v, list) else [v] if str(v).strip() else []
        bad = [x for x in vals if not _ANSWER_ID_RE.match(str(x).strip())]
        if bad:
            out.append(f"answer: {v!r} is not a list of option ids ([A, B] · [] when none fits)")
    for k in ("answered", "problem_confirmed"):
        if k in fm and not (isinstance(fm[k], str) and TICKET_CREATED_DATE_RE.match(fm[k].strip())):
            out.append(f"{k}: {fm[k]!r} is not a date (YYYY-MM-DD)")
    if "answer_quote" in fm and not (_fm_quote_value(text, "answer_quote") or "").strip():
        out.append("answer_quote: is empty (the user's reply verbatim)")
    if "recommend" in fm and not (isinstance(fm["recommend"], str) and _ANSWER_ID_RE.match(fm["recommend"].strip())):
        out.append(f"recommend: {fm['recommend']!r} is not an option id")
    if "reversed_by" in fm and not (isinstance(fm["reversed_by"], str)
                                    and re.fullmatch(r"T-(?:[A-Z][A-Z0-9]*-)?\d+", fm["reversed_by"].strip())):
        out.append(f"reversed_by: {fm['reversed_by']!r} is not a ticket id (T-NNN)")
    if "started_by" in fm and fm["started_by"] != "user":
        out.append(f"started_by: {fm['started_by']!r} is not `user`")
    if "stage" in fm and fm["stage"] not in STAGES:
        out.append(f"stage: {fm['stage']!r} is not one of {' · '.join(STAGES)}")
    return out


def cmd_tickets_fmt(args, root):
    """`prdt tickets fmt <id…>` — normalize H2 headings to the frame (plain),
    report violations without writing (`--check`, non-zero exit on any), or
    print the diff without writing (`--dry-run`). Binds only tickets created
    on/after `TICKET_FRAME_LANDING_DATE` (contracts/tickets.md annex: "an
    older ticket keeps its headings as written") — an older ticket is
    reported as skipped and never touched, in every mode."""
    con = open_db(root)
    reindex_tickets(root, con)
    mt = load_messages()  # T-1521: human lines; `<id>: ok` and the --check finding lines stay as-is
    if not args.ids:
        sys.exit(msg(mt, "tickets.fmt.usage"))
    hit = dict(con.execute(
        "SELECT id, path FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.ids)),
        args.ids).fetchall())
    any_violation = False
    effect_scope_map = {}
    if args.check and not args.dry_run:
        # T-1526 R2: one git log pass for every id the date rule binds (not one per ticket)
        due = []
        for tid in args.ids:
            if tid in hit:
                fm0, _ = parse_frontmatter(root / hit[tid])
                if effect_check_due(fm0):
                    due.append(fm0.get("id") or tid)
        effect_scope_map = effect_scopes(root, due)
    for tid in args.ids:
        if tid not in hit:
            print(msg(mt, "tickets.not_found", id=tid))
            any_violation = True
            continue
        path = root / hit[tid]
        text = path.read_text(encoding="utf-8")
        fm, _ = parse_frontmatter(path)
        created_raw = fm.get("created")
        created_valid = isinstance(created_raw, str) and bool(TICKET_CREATED_DATE_RE.match(created_raw))
        if created_valid and created_raw < TICKET_FRAME_LANDING_DATE:
            print(msg(mt, "tickets.fmt.skipped", id=tid, created=created_raw))
            continue
        # created_valid is False here for a missing/malformed `created` — that
        # ticket is NEVER silently skipped (T-715): fall through and check it
        # against the frame like any current ticket, and surface the bad
        # `created` itself as its own finding below.
        header, body = split_ticket_header_body(text)
        new_body, violations = fmt_ticket_body(body, fm.get("type"), fm.get("status"))
        new_text = header + new_body
        if args.dry_run:
            diff = difflib.unified_diff(text.splitlines(keepends=True), new_text.splitlines(keepends=True),
                                         fromfile=f"{tid} (before)", tofile=f"{tid} (after)")
            out = "".join(diff)
            print(out if out else msg(mt, "tickets.fmt.no_change", id=tid))
            continue
        if args.check:
            check_violations = list(violations)
            if not created_valid:
                check_violations.append(f"created is missing or malformed ({created_raw!r}) — "
                                         f"cannot verify pre-frame status, checked against the frame")
            # T-1299: optional `request:` names an external request record (R-NNN).
            if "request" in fm and not (isinstance(fm["request"], str)
                                        and TICKET_REQUEST_RE.match(fm["request"].strip())):
                check_violations.append(f"request: {fm['request']!r} is not a request id (R-<digits>)")
            check_violations += ticket_place_problems(fm)  # T-1497
            check_violations += ticket_target_problems(fm, _dec_section(new_body, "options"))  # T-1562
            check_violations += ticket_vercel_deployment_problems(fm)  # T-1581
            check_violations += ticket_try_problems(fm)  # T-1720
            check_violations += ticket_answer_key_problems(fm, text)  # T-1831
            effect_probs, effect_notes = effect_report(root, fm, body, fm.get("id") or tid, effect_scope_map)  # T-1440
            check_violations += effect_probs
            for v in effect_notes:
                print(f"{tid}: {v}")
            k3_viol, k3_adv = ticket_context_report(root, fm, body, path)  # T-1424 K3
            check_violations += k3_viol
            for v in k3_adv:
                print(f"{tid}: {v}")
            if check_violations:
                any_violation = True
                for v in check_violations:
                    print(f"{tid}: {v}")
            else:
                print(f"{tid}: ok")
            continue
        if new_text != text:
            atomic_write_text(path, new_text)
            print(msg(mt, "tickets.fmt.done", id=tid, n=len(violations)))
        else:
            print(msg(mt, "tickets.fmt.already", id=tid))
    if any_violation:
        sys.exit(1)
