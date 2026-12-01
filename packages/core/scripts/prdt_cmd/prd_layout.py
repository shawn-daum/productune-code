# prdt CLI part `prd_layout` (T-1585): doctor: PRD layout (T-657) · release lines (T-960)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("prd_layout")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: PRD layout — one file per closed version (T-657) ──────────────────
#
# ONE definition of a version id, and both readers use it: this regex and the
# GUI's `VERSION_RE` in packages/gui/src/lib/historyData.ts are the same
# pattern. They were NOT, until T-657's QA pass measured the split (2026-09-22):
# the CLI required at least one dot (`^v\d+(?:\.\d+)+$`) while the GUI did not,
# so a round named `v1` — the shape ntf-pm actually has — was illegal to one
# reader and ordinary to the other. Worse, the CLI was wrong in BOTH directions
# at once: it called a correct `versions/v1.md` stub an illegal file, and the
# ticket-dir scan gated on the same pattern, so `docs/tickets/v1/` with no
# version file was reported by nobody.
#
# User decision 2026-09-22, verbatim: "a. 인정하고 v1.0.0으로 간주하면되는거아닌가?
# 1.1은 1.1.0으로 간주하고." — a dotless or one-dot id is ACCEPTED, and compare ·
# sort · identity fill the missing components with zero. Names on disk stay
# exactly as written: nothing here renames a file or a directory.
#
# Bounded at THREE components, `{0,2}` rather than `*`: major · minor · patch is
# the whole ladder contracts §Fixed paths (Tickets row) and its annex §Version id
# define, so `v1.2.3.4` names no round. The bound is the narrower of the two
# readers on purpose — code and contract text then say exactly the same thing,
# and a fourth component is reported rather than quietly accepted as a version.
# re.ASCII (T-1082 QA): `\d` alone also takes Unicode digits — `v١` passed,
# became a ticket dir and canonicalized to (1,), aliasing `v1`.


PRD_VERSION_FILE_RE = re.compile(r"^v\d+(?:\.\d+){0,2}\.md$", re.ASCII)


# ── release lines (T-960 · T-946 = B · T-951 = A) ───────────────────────────
# One project may hold several release lines. The home line (the project slug)
# keeps every path, heading and id exactly as before; an added line, declared in
# `.prdt/config.json` `lines`, prefixes `<line>/` to its version id wherever one
# stands (`ntf-archive/v1.2`), and heads its PRD section `## <line> v<N>.<m>`.
# No `lines` → a single-line project, byte-identical to before
# (docs/artifacts/v1.13/release-lines.md §1–§6).
# `\Z`, not `$` (T-1082): `$` also matches before a trailing newline, which let
# `android\n` through as a line name and split doctor lines in two.






def migrate_lines_to_products(root):
    """T-1108 ⑦: `.prdt/config.json` `lines` and `.prdt/po-state.json` `lines`
    become `products`, once. NOT called from main() or any read: the rewrite runs
    only as the config step of `prdt layout migrate --apply` (T-1103 wires it;
    that code is not on this branch). Every reader accepts both keys meanwhile. A file that already has `products` is left alone
    (readers prefer it); a file with neither is untouched. Returns the files
    rewritten. Written through `state_write` (the link-refusing writer for `.prdt/**`)."""
    done = []
    for name in ("config.json", "po-state.json"):
        path = Path(root) / ".prdt" / name
        try:
            if path.is_symlink() or not path.is_file():
                continue
            d = read_json(path)
            if not isinstance(d, dict) or "lines" not in d:
                continue
            if "products" in d:
                continue
            renamed = {("products" if k == "lines" else k): v for k, v in d.items()}
            state_write(root, path, json.dumps(renamed, indent=2, ensure_ascii=False) + "\n", create_dirs=False)
            done.append(name)
        except (OSError, StateLinkError):
            continue
    return done






def project_declares_lines(root):
    """True when `.prdt/config.json` carries a `lines` key at all — the switch
    for every line-only check, so a single-line project's doctor output keeps
    its check count."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") if root else None
    return isinstance(cfg, dict) and ("products" in cfg or "lines" in cfg)


def line_config_warnings(root):
    slug, raw = _line_config_entries(root)
    if raw is None:
        return []
    if not isinstance(raw, list):
        return ["products: `.prdt/config.json` `products` is not a list — every added product is ignored"]
    warns, seen = [], set()
    for i, e in enumerate(raw):
        name = e.get("name") if isinstance(e, dict) else None
        if not isinstance(name, str):
            warns.append(f"products: entry {i} in .prdt/config.json has no string `name` — ignored")
            continue
        lab = safe_label(name)
        if not LINE_NAME_RE.match(name):
            warns.append(f"products: `{lab}` is not a legal product name — kebab-case, never `v<digit>…` "
                         f"or `backlog` (contracts/fixed-paths.md); ignored")
        elif name in PRODUCT_RESERVED_NAMES:
            warns.append(f"products: `{lab}` is a layout-reserved folder name ({', '.join(PRODUCT_RESERVED_NAMES)}) "
                         f"— pick another name; ignored")
        elif name == slug:
            warns.append(f"products: `{lab}` is the project slug — the first product is never listed in "
                         f"`products`; ignored")
        elif name in seen:
            warns.append(f"products: `{lab}` is declared twice — the second entry is ignored")
        seen.add(name)
    return warns










def ticket_line(root, row_version):
    """The line a ticket row belongs to — the `<line>/` dir it sits in; None = home."""
    return split_line_id(row_version)[0]




def prd_line_layout_warnings(root, st):
    """contracts/fixed-paths.md, per ADDED line (the home line is
    `prd_layout_warnings`): PRD.md carries that line's ONE open
    `## <line> v<N>.<m>` section; a closed one lives at
    `docs/prd/versions/<line>/v<N>.<m>.md` (section or one-line stub); a ticket
    dir `docs/tickets/<line>/v<N>.<m>/` below the open round has that file."""
    root = Path(root)
    lines = project_line_names(root)
    if not lines:
        return []
    if docs_layout(root) == "product":
        # T-1218: product layout — each added product keeps its own docs/<p>/prd/ and
        # docs/<p>/tickets/, the same shape as the first product's: the one check
        # `prd_layout_warnings` runs on it, against that product's po-state view.
        prods = set(project_products(root))
        warns = []
        for ln_name in lines:
            if ln_name in prods:
                warns += prd_layout_warnings(root, _line_st(st, ln_name), product=ln_name)
        return warns
    prd_md = docs_path(root, "prd", line_product(root)) / "PRD.md"
    try:
        text = prd_md.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        text = None
    heads = _prd_line_headings(text, lines) if text is not None else []
    warns = []
    for ln_name in lines:
        lab = safe_label(ln_name)
        _, vid, _ = line_state(st, ln_name)
        open_v = split_line_id(vid)[1] if vid else None
        open_key = _version_id_canon(open_v) if open_v else None
        vdir = root / "docs" / "prd" / "versions" / ln_name
        on_disk = {}
        if vdir.is_dir():
            for f in sorted(vdir.glob("*.md")):
                k = _version_id_canon(f.stem) if PRD_VERSION_FILE_RE.match(f.name) else None
                if k is None:
                    warns.append(f"prd: docs/prd/versions/{lab}/{f.name} is not a version file — "
                                 f"only v<N>.<m>.md files live there (contracts/fixed-paths.md)")
                    continue
                on_disk.setdefault(k, f)
                try:
                    body = f.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    continue
                fh = _prd_line_headings(body, lines)
                if not fh:
                    if _prd_version_file_kind(body) != "stub":
                        warns.append(f"prd: docs/prd/versions/{lab}/{f.name} is neither a "
                                     f"`## {lab} {f.stem}` section nor a one-line stub")
                    continue
                fl, fv, fln = fh[0]
                if fl != ln_name or _version_id_canon(fv) != k or fln != 1:
                    warns.append(f"prd: docs/prd/versions/{lab}/{f.name} must open with "
                                 f"`## {lab} {f.stem}` on line 1 — the file is that block and nothing else")
        mine = [(v, ln) for l, v, ln in heads if l == ln_name]
        seen_open = 0
        for v, ln in mine:
            if open_key is not None and _version_id_canon(v) == open_key:
                seen_open += 1
                if seen_open > 1:
                    warns.append(f"prd: docs/prd/PRD.md:{ln} repeats the open section `## {lab} {v}` — "
                                 f"the working file carries it once (contracts §Fixed paths)")
                continue
            if open_key is None and len(mine) == 1:
                continue
            warns.append(f"prd: closed section `## {lab} {v}` found in docs/prd/PRD.md:{ln} — the "
                         f"working file is the standing head + the ONE open section per product, which "
                         f"`.prdt/po-state.json` names as `{vid or '-'}`; its home is "
                         f"docs/prd/versions/{lab}/{v}.md, moved byte-identical")
        tdir = root / "docs" / "tickets" / ln_name
        if tdir.is_dir():
            current = {k for k in (_version_id_canon(v) for v, _ in mine) if k is not None}
            if open_key is not None:
                current.add(open_key)
            ceiling = max(current) if current else None
            for d in sorted(tdir.iterdir()):
                if not d.is_dir() or not PRD_VERSION_FILE_RE.match(d.name + ".md"):
                    continue
                k = _version_id_canon(d.name)
                if k is None or k in current or k in on_disk:
                    continue
                if ceiling is not None and k >= ceiling:
                    continue
                warns.append(f"prd: docs/tickets/{lab}/{d.name}/ has no "
                             f"docs/prd/versions/{lab}/{d.name}.md — a closed round's section, or a "
                             f"one-line `no PRD section — <decision>` stub (contracts/fixed-paths.md §PRD)")
    return warns


def _resource_line(root):
    """The product a resource marker is held for: the folder of po-state's
    current ticket, else `current_task.product` (pre-v1.14 `line`), else the
    first product (the slug). None in a single-product project — its marker
    keeps today's shape. T-1610: a current ticket id under two products exits
    with `ticket_product`'s refusal (both files named) — no marker."""
    prods = project_products(root) if root else []
    names = project_line_names(root) if root else []
    if not names and len(prods) < 2:
        return None
    slug = _resource_project_slug(root)
    known = set(names) | set(prods[1:])
    st = read_json(Path(root) / ".prdt" / "po-state.json") or {}
    ct = st.get("current_task") if isinstance(st, dict) else None
    if isinstance(ct, dict):
        tid = ct.get("ticket_id")
        if isinstance(tid, str) and re.match(r"^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+$", tid):
            if prods:
                _tp, tperr = ticket_product(root, tid)   # T-1610: an id under two products is refused, never guessed
                if tperr:
                    sys.exit(msg(load_messages(), "resource.error.ticket", error=tperr))
                for prod, tdir in product_docs_dirs(root, "tickets"):
                    if prod is not None and (any(tdir.glob(f"*/{tid}.md")) or (tdir / f"{tid}.md").exists()):
                        return slug if prod == prods[0] else prod
            else:
                for p in (Path(root) / "docs" / "tickets").glob(f"*/*/{tid}.md"):
                    if p.parent.parent.name in names:
                        return p.parent.parent.name
                if any((Path(root) / "docs" / "tickets").glob(f"*/{tid}.md")):
                    return slug
        for key in ("product", "line"):
            if ct.get(key) in known:
                return ct[key]
    return slug


def _resource_product(root):
    """The `product=` a marker carries: `_resource_line` unless it is the first
    product (T-955 rule — the first product's marker keeps today's shape)."""
    p = _resource_line(root)
    if p is None or p == _resource_project_slug(root):
        return None
    prods = project_products(root) if root else []
    return None if prods and p == prods[0] else p








def _is_document_snapshot(text, heads):
    """True for a whole-document snapshot from the regime that predates version
    sections — the one shape under `versions/` that is legal as its own regime
    left it (contracts/fixed-paths.md §PRD).

    Two conditions, and the file must meet BOTH: it carries NO `## v` heading,
    and its title H1 stands at the head of the document — after frontmatter,
    past blank lines and a leading blockquote banner, and outside any fence.

    Narrowed here from `any(l.startswith("# ") for l in lines)` (T-657 QA,
    measured 2026-09-22), which read one `# ` ANYWHERE as "snapshot" and so
    switched off every other rule in the file. Three measured pairs, identical
    but for an added H1: junk above the heading → caught, +H1 → silent; the
    same section twice in one file → caught, +H1 → silent; a malformed stub →
    caught, +H1 → silent. A `# comment` inside a ```sh block did it with no
    intent at all.

    The leading-blockquote tolerance is not a hedge: `docs/prd/versions/v0.4.md`
    — the genuine pre-sections snapshot this project is required to keep silent
    — opens with a `> **[버전 스냅샷 — v0.4]**` banner and carries its H1 on
    line 3. A banner above the title is how that regime wrote a snapshot, so
    the rule names it; anything else above the title is content, and content
    above the title means the file is not a snapshot."""
    if heads:
        return False
    lines = text.split("\n")
    i = 0
    if lines and lines[0].strip() == "---":
        j = 1
        while j < len(lines) and lines[j].strip() != "---":
            j += 1
        if j < len(lines):
            i = j + 1
    for line in lines[i:]:
        s = line.strip()
        if not s or s.startswith(">"):
            continue
        return line.startswith("# ")
    return False


def _prd_version_file_kind(text):
    """What a `docs/prd/versions/` file RECORDS about its round, as one word:

    `section` — it carries a `## v` heading (well-formed or not: shape findings
    are the per-file loop's business, not this one's) · `stub` — the one-line
    registered absence, no `## ` heading · `snapshot` — the whole-document
    snapshot the pre-sections regime left · `other` — none of those, an
    unreadable file (`text` None) included.

    Exists because "a file for that round is on disk" is not one fact but two
    (T-657 re-grill, 2026-09-22): a section there makes a second copy elsewhere
    a leftover copy, while a stub there makes it a contradiction — and the
    remedies are opposites, one of them destroying the only copy of a section
    when named against the wrong shape. The stub rule lives here ONLY; the
    per-file loop reads it from here so the two cannot drift."""
    if text is None:
        return "other"
    heads = _prd_version_headings(text)
    if heads:
        return "section"
    if _is_document_snapshot(text, heads):
        return "snapshot"
    body = [l for l in text.split("\n") if l.strip()]
    if len(body) == 1 and not body[0].startswith("## "):
        return "stub"
    return "other"


def prd_layout_warnings(root, st, product=None):
    """A discipline↔execution check (FAMILY_DE): what the contract says the PRD
    tree looks like, against what is on disk.

    contracts §Fixed paths (T-657): `docs/prd/PRD.md` = the standing head + the
    ONE open `## v<N>.<m>` section; every closed section is the ENTIRE body of
    `docs/prd/versions/v<N>.<m>.md` (heading on line 1, nothing above it); a
    round that wrote no section has a one-line stub at that path carrying no
    `## ` heading; a whole-document snapshot from the regime that predates
    sections stays as that regime left it.

    Registered under FAMILY_DE, not FAMILY_PROJECT (T-657 QA, 2026-09-22): the
    ticket's acceptance says "a check FAILS when a closed version section is
    found anywhere other than its per-version file", and only this family's
    findings reach `violations=` on the verdict line — a project-family finding
    prints a ⚠ and leaves the tail reading `violations=0`, which is how a
    5-warning fixture passed. Every line this check emits compares disk against
    a sentence in contracts §Fixed paths, which is this family's question.

    WHICH section is the open one comes from `.prdt/po-state.json` — not from
    counting headings. Counting was the pre-QA rule and it was silent on the
    two shapes a migration actually fails in (both reproduced with the real CLI
    on 2026-09-22): the ONE section left in PRD.md is the closed one, and a
    section COPIED to its own file but never deleted from PRD.md. Neither
    changes the count from 1, and both leave the closed record in two places at
    once. With no readable version in po-state the check falls back to the
    count — the weaker rule is still better than silence.

    Observed before this check existed: ntf-pm's PRD.md held two `## v`
    sections for 8 days with no tool saying so (measured 2026-09-18), and this
    project's history.md lump hid that three ticket dirs had no PRD section at
    all. Both PRE-migration shapes fire here — the lump and the multi-section
    PRD.md — so an unmigrated project learns it from the tool, not from a
    person reading the file.

    Reads: PRD.md's sections against the open version (and, for the open one,
    whether versions/ already holds a file for that round) · every other
    docs/prd/**/*.md for a `## v` heading outside its own file · each versions/
    file's shape · two versions/ files naming one round · ticket dirs of rounds
    up to the current one that have no version file. Silent on a ticket dir ABOVE the current version — a roadmap
    dir is legal (contracts §Fixed paths, Tickets row) — and on the current
    round itself, whose section is the open one in PRD.md (or not yet written
    between close and Define)."""
    root = Path(root)
    # T-1214: the first product (`st` top level) unless `product` names an added one,
    # whose `st` is then that product's view (`_line_st`).
    home = line_product(root, product)
    prd_dir = docs_path(root, "prd", home)
    prd_md = prd_dir / "PRD.md"
    vdir = prd_dir / "versions"
    warns = []

    def rel(p):
        return str(p.relative_to(root))

    # T-1218: messages carry the real path of THIS product's versions/ — an As-Is
    # `docs/prd/versions/` would be rewritten to the current product by `docs_msg`.
    vrel = rel(vdir)

    def read(p):
        try:
            return p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None

    # Every version file already on disk, keyed canonically — so `versions/v1.md`
    # answers for a `## v1.0` section and for `docs/tickets/v1.0/`, and the
    # round is looked up by the version it NAMES rather than by a filename
    # spelling. Names on disk are never rewritten to match. A key holds EVERY
    # file that canonicalizes onto it, because two of them is itself a finding
    # (next block); the first in sorted order answers "where does this round live".
    on_disk = {}
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if not PRD_VERSION_FILE_RE.match(f.name):
                continue
            k = _version_id_canon(f.stem)
            if k is not None:
                on_disk.setdefault(k, []).append(f)

    # One round, exactly one file (T-657 re-grill, 2026-09-22): `versions/v1.md`
    # and `versions/v1.0.md` both holding `## v1` was silent — and silent still
    # when the two bodies DIFFERED, which leaves the immutable record of a
    # closed round ambiguous with nothing saying so. `setdefault(k, f)` was the
    # cause: the second file was never compared against the first.
    for k, files in sorted(on_disk.items()):
        if len(files) < 2:
            continue
        vid = "v" + ".".join(str(n) for n in k)
        bodies = [read(f) for f in files]
        if any(b is None for b in bodies):
            verdict = "one of them cannot be read, so which is the record cannot be judged here"
        elif len(set(bodies)) == 1:
            verdict = "their bodies are byte-identical — keep one and delete the rest"
        else:
            verdict = ("their bodies DIFFER, so the round's immutable record is ambiguous — keep "
                       "the one the close wrote and delete the rest")
        warns.append(f"prd: {', '.join(rel(f) for f in files)} name the same round `{vid}` — a "
                     f"round has exactly ONE file (contracts §Fixed paths); {verdict}")

    def found_phrase(have):
        """What the file that ALREADY exists for a round records about it — the
        half of a finding that decides whether a `## v` section elsewhere is a
        copy or a contradiction. Returns (kind, phrase)."""
        kind = _prd_version_file_kind(read(have))
        if kind == "section":
            return kind, f"{rel(have)} already holds that round's section"
        if kind == "stub":
            return kind, (f"{rel(have)} is the one-line stub registering that round as having "
                          f"written NO PRD section")
        if kind == "snapshot":
            return kind, f"{rel(have)} holds a whole-document snapshot of that round"
        return kind, f"{rel(have)} is that round's file and is neither a section nor a stub"

    def home_clause(v, here):
        """Where `## v` belongs, and — when a file for that round already
        exists — WHICH of two shapes this is. A section in that file makes this
        one a leftover copy (the close copied instead of moving); anything else
        there — a stub above all — makes the two records contradict: the file
        says the round wrote no section, and here one is. The remedies differ,
        and naming the copy remedy against a stub cost the only copy of a
        section (T-657 re-grill, 2026-09-22): "delete it once the two agree
        byte for byte" can never come true against a one-line stub, and a
        literal reader deletes anyway."""
        k = _version_id_canon(v)
        files = on_disk.get(k) if k is not None else None
        have = files[0] if files else None
        if have is not None and rel(have) != here:
            kind, phrase = found_phrase(have)
            if kind == "section":
                return (f"{rel(have)} already holds that round — a close MOVES the section, so this "
                        f"one is a leftover copy: delete it from {here} once the two agree byte for byte")
            return (f"{phrase}, so the two records contradict — settle it at that path: if this IS "
                    f"the round's section, it becomes the ENTIRE body of {rel(have)}, moved there "
                    f"byte-identical over what the file holds now; if {rel(have)} is right, {here} "
                    f"is not where that round is recorded")
        return (f"its home is {vrel}/{v}.md, the ENTIRE body of that file "
                f"(contracts §Fixed paths); move it byte-identical")

    pv = st.get("version") if isinstance(st, dict) else None
    open_id = pv.strip() if isinstance(pv, str) and pv.strip() else None
    open_key = _version_id_canon(open_id) if open_id else None

    one_open = " per product" if project_line_names(root) else ""
    prd_section_ids = []
    text = read(prd_md) if prd_md.is_file() else None
    if text is not None:
        heads = _prd_version_headings(text)
        prd_section_ids = [v for v, _ in heads]
        if open_key is not None:
            seen_open = 0
            for v, ln in heads:
                if _version_id_canon(v) == open_key:
                    seen_open += 1
                    if seen_open > 1:
                        warns.append(f"prd: {rel(prd_md)}:{ln} repeats the open section `## {v}` — "
                                     f"the working file carries it once (contracts §Fixed paths)")
                    elif open_key in on_disk:
                        # The mirror of the copy-not-move shape, silent before
                        # this branch (T-657 re-grill, 2026-09-22): versions/ is
                        # the CLOSED record, written at close by MOVING the
                        # section out of the working file, so a file there for
                        # a round whose section is still open in PRD.md is one
                        # round recorded twice. Keyed on the round being in
                        # BOTH places on purpose: between close and Define,
                        # po-state still names the round just closed while
                        # PRD.md no longer carries it — legal, and silent here.
                        _, phrase = found_phrase(on_disk[open_key][0])
                        warns.append(f"prd: `## {v}` is the OPEN section in {rel(prd_md)}:{ln} and "
                                     f"{phrase} — {vrel}/ is the CLOSED record, written at "
                                     f"close by MOVING the section out of the working file; while the "
                                     f"round is open it lives in {rel(prd_md)} alone (contracts §Fixed paths)")
                    continue
                warns.append(f"prd: closed section `## {v}` found in {rel(prd_md)}:{ln} — the working "
                             f"file is the standing head + the ONE open section{one_open}, which "
                             f"`.prdt/po-state.json` names as `{safe_label(open_id)}`; {home_clause(v, rel(prd_md))}")
        elif len(heads) > 1:
            # No readable open version: the count is all that is left to judge on.
            warns.append(f"prd: {rel(prd_md)} holds {len(heads)} `## v` sections "
                         f"({', '.join(prd_section_ids)}) — the working file is the standing head "
                         f"+ ONE open version section; move each closed one byte-identical to "
                         f"its own {vrel}/v<N>.<m>.md (contracts §Fixed paths)")

    declared_lines = set(project_line_names(root))
    for p in (sorted(prd_dir.rglob("*.md")) if prd_dir.is_dir() else []):
        if p == prd_md:
            continue
        if p.parent.parent == vdir and p.parent.name in declared_lines:
            continue  # an added line's closed files: `prd_line_layout_warnings` owns them
        text = read(p)
        if text is None:
            continue
        here = rel(p)
        heads = _prd_version_headings(text)
        in_vdir = p.parent == vdir
        own = p.stem if in_vdir and PRD_VERSION_FILE_RE.match(p.name) else None
        own_key = _version_id_canon(own) if own else None
        if in_vdir and own is None:
            why = ("a resolver takes the FIRST match over docs/prd/PRD.md · docs/PRD.md · "
                   "PRD.md, so a PRD.md here can be served as the current PRD with no error"
                   if p.name == "PRD.md" else
                   "only v<N>.<m>.md version files live here (contracts/fixed-paths.md §PRD)")
            warns.append(f"prd: {here} is not a version file — {why}")
        if own is None:
            # history.md, a stray note, a misnamed file: every closed section it
            # holds is named with the one path it belongs on.
            for v, ln in heads:
                warns.append(f"prd: closed section `## {v}` found in {here}:{ln} — {home_clause(v, here)}")
            continue
        if _is_document_snapshot(text, heads):
            # whole-document snapshot (pre-section regime): legal as left.
            continue
        if heads:
            first_v, first_ln = heads[0]
            if _version_id_canon(first_v) != own_key:
                warns.append(f"prd: {here} opens with `## {first_v}` — a version file holds its "
                             f"own `## {own}` block and nothing else; `## {first_v}` belongs in "
                             f"{vrel}/{first_v}.md")
            elif first_ln != 1:
                warns.append(f"prd: {here} has {first_ln - 1} line(s) above its `## {own}` heading "
                             f"— the file is that block and nothing else (no frontmatter, no head)")
            for v, ln in heads[1:]:
                warns.append(f"prd: {here}:{ln} carries a second section `## {v}` — one version "
                             f"per file; `## {v}` belongs in {vrel}/{v}.md")
            continue
        # no `## v` heading and not a snapshot → a registered-absence stub:
        # ONE line, no `## ` (the rule itself: `_prd_version_file_kind`).
        if _prd_version_file_kind(text) != "stub":
            warns.append(f"prd: {here} is neither a `## {own}` section nor a stub — a registered "
                         f"absence is ONE line (`no PRD section — <decision>`) with no `## ` heading; "
                         f"a section starts with `## {own}` on line 1")

    # Rounds with tickets and no PRD record — the gap the lump hid.
    tdir = docs_path(root, "tickets", home)
    if tdir.is_dir():
        current = {k for k in (_version_id_canon(v) for v in prd_section_ids) if k is not None}
        if open_key is not None:
            current.add(open_key)
        ceiling = max(current) if current else None
        for d in sorted(tdir.iterdir()):
            if not d.is_dir() or not PRD_VERSION_FILE_RE.match(d.name + ".md"):
                continue
            k = _version_id_canon(d.name)
            if k is None or k in current or k in on_disk:
                continue
            if ceiling is not None and k >= ceiling:
                continue
            warns.append(f"prd: {rel(d)}/ has no {vrel}/{d.name}.md — a closed round's "
                         f"`## {d.name}` section, or a one-line `no PRD section — <decision>` stub "
                         f"when the round was tickets-only (contracts/fixed-paths.md §PRD)")
    return warns
