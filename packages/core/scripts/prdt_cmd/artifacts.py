# prdt CLI part `artifacts` (T-1585): artifacts — version buckets + one derived root manifest (T-512, T-661) · `prdt artifacts`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("artifacts")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── Artifacts — version buckets + ONE derived root manifest (T-512, T-661) ────
# Layout: docs/artifacts/<version>/[archive/]<slug>.<ext>; the registry is the
# ONE root docs/artifacts/manifest.json, each entry carrying its `bucket` (user
# decision 2026-09-18, verbatim "루트에하나" — T-661). The manifest is a derived
# index, so `prdt artifacts sync` rebuilds it from disk and keeps whatever a
# person set that disk cannot say (ticket, kind, status, lang — and any key the
# CLI does not derive, e.g. `note`); doctor reports what the rule cannot place.
#
# A bucket is any directory whose name is a version id — the ONE definition
# T-657 landed (`VERSION_ID_RE` / `_version_id_canon`: 1–3 components, a missing
# component reads as zero, a name on disk never rewritten). Before T-661 this
# section kept its own `ARTIFACT_BUCKET_RE = ^v\d+\.\d+(?:\.\d+)?$`, which
# reported `docs/artifacts/v1/` as "not a version bucket" (measured 2026-09-22).
#
# Pre-T-661 shape — `docs/artifacts/<version>/manifest.json`, one per bucket —
# is REPORTED by `check`/`doctor` and moved by `prdt artifacts migrate`, which a
# project runs once: every entry of every per-bucket manifest lands in the root
# file verbatim plus `bucket` = its directory name, then the per-bucket files
# are removed. `sync` refuses to run while a per-bucket manifest exists, because
# re-deriving from disk without reading it would drop hand-set values.
ARTIFACT_MANIFEST_NAME = "manifest.json"
ARTIFACT_MANIFEST_SCHEMA_V = 2
ARTIFACT_TICKET_PREFIX_RE = re.compile(r"^(T-(?:[A-Z][A-Z0-9]*-)?\d+)-")
ARTIFACT_TICKET_ANY_RE = re.compile(r"\bT-(?:[A-Z][A-Z0-9]*-)?\d+\b")
ARTIFACT_KIND_SUFFIX = (("-mockup", "mockup"), ("-showcase", "mockup"),
                        ("-wireframe", "wireframe"), ("-design-system", "design-system"),
                        ("-spec", "spec"), ("-runsheet", "doc"))
ARTIFACT_EXTS = (".md", ".mmd", ".mermaid", ".html", ".json", ".excalidraw.json")
# Keys `sync` derives itself; every OTHER key on a prior entry is carried
# forward untouched — the preservation rule (contracts/fixed-paths.md) names
# "the values a person filled", not a closed list.
ARTIFACT_DERIVED_KEYS = ("bucket", "path", "ticket", "kind", "status", "lang", "added_at")


def artifacts_root(root, product=None):
    """`docs/<product>/artifacts/` — T-1218: no product = the first product, never
    po-state's current one (`line_product`); legacy layout → `docs/artifacts/`."""
    return docs_path(root, "artifacts", line_product(root, product))


def artifact_manifest_path(root, product=None):
    return artifacts_root(root, product) / ARTIFACT_MANIFEST_NAME


def artifact_products(root):
    """Every product that owns an artifacts folder + manifest, first product first;
    [None] in the legacy layout (the one `docs/artifacts/`)."""
    return project_products(root) or [None]


def _art_msg(root, product, text):
    """T-1218: a message's As-Is `docs/artifacts/` → this product's real folder, so
    `docs_msg` (which maps to the CURRENT product) leaves it alone. Legacy → unchanged."""
    base = artifacts_root(root, product)
    try:
        real = base.relative_to(Path(root)).as_posix()
    except ValueError:
        return text
    return text if real == "docs/artifacts" else text.replace("docs/artifacts/", real + "/")


def is_artifact_bucket_name(name):
    """The version-id definition of T-657, and no other (T-661)."""
    return _version_id_canon(name) is not None


def artifact_buckets(root, product=None):
    """Home buckets `docs/artifacts/<version>/` in version order, then each
    added line's `docs/artifacts/<line>/<version>/` (T-951 = A)."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    out = sorted((d for d in base.iterdir() if d.is_dir() and is_artifact_bucket_name(d.name)),
                 key=lambda d: (_version_id_canon(d.name), d.name))
    for ln in project_line_names(root):
        ld = base / ln
        if ld.is_dir():
            out += sorted((d for d in ld.iterdir() if d.is_dir() and is_artifact_bucket_name(d.name)),
                          key=lambda d: (_version_id_canon(d.name), d.name))
    return out


def bucket_id(bucket):
    """A bucket's manifest id: `<version>`, or `<line>/<version>` for an added line."""
    # T-1082: the real artifacts root (docs/artifacts), not any dir named
    # `artifacts` — a line called `artifacts` keeps its `artifacts/` prefix.
    # T-1104: product layout — `docs/<p>/artifacts/<v>`, one manifest per product.
    home = bucket.parent.name == "artifacts" and (
        bucket.parent.parent.name == "docs"
        or (bucket.parent.parent.parent.name == "docs"
            and (bucket.parent.parent.parent / DOCS_SHARED).is_dir()))
    return bucket.name if home else f"{bucket.parent.name}/{bucket.name}"


def legacy_bucket_manifests(root, product=None):
    """Every `<dir>/manifest.json` directly under docs/artifacts/ — the pre-T-661
    per-bucket shape, in a version bucket or not. Sorted by directory name."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    return sorted((d / ARTIFACT_MANIFEST_NAME for d in base.iterdir()
                   if d.is_dir() and (d / ARTIFACT_MANIFEST_NAME).is_file()),
                  key=lambda p: p.parent.name)


def artifact_files(bucket):
    """Manifest-relative paths of the files one bucket holds: files directly in the
    bucket root, then every file anywhere under archive/ — recursive, since an
    archived doc may itself be organized into subdirectories (F1: a file at
    archive/<subdir>/… was previously invisible to every check class). A
    manifest.json at ANY depth is never an artifact (contracts §Fixed paths:
    "any manifest.json inside a bucket") — the top-level loop already excluded
    it; the archive/ walk did not, so `archive/manifest.json` was silently
    registered as an artifact instead of being reported (T-672 ⓒ)."""
    out = []
    for p in sorted(bucket.iterdir(), key=lambda x: x.name):
        if p.is_file() and not p.name.startswith(".") and p.name != ARTIFACT_MANIFEST_NAME:
            out.append(p.name)
    arch = bucket / "archive"
    if arch.is_dir():
        for p in sorted(arch.rglob("*"), key=lambda x: x.as_posix()):
            if not p.is_file():
                continue
            if p.name == ARTIFACT_MANIFEST_NAME:
                continue
            rel = p.relative_to(arch)
            if any(part.startswith(".") for part in rel.parts):
                continue
            out.append(f"archive/{rel.as_posix()}")
    return out


def stray_manifest_jsons_in_buckets(root, product=None):
    """Every manifest.json under a bucket at a depth OTHER than the bucket's own
    root — the root one (`<bucket>/manifest.json`) is the pre-T-661 per-bucket
    shape, already reported by `legacy_bucket_manifests` with its own remedy;
    any deeper one (typically `archive/manifest.json`, since archive/ is the
    only other legal bucket subdirectory) is a stray file the annex still
    requires check/doctor to report (T-672 ⓒ) — `artifact_files` above already
    keeps `sync` from registering it."""
    out = []
    for bucket in artifact_buckets(root, product):
        for p in sorted(bucket.rglob(ARTIFACT_MANIFEST_NAME), key=lambda x: x.as_posix()):
            if p.parent != bucket:
                out.append(p)
    return out


def _read_manifest_file(mp, need_bucket):
    """(entries keyed by (bucket, path), error string or None, malformed notes[],
    present: bool). An entry that is not {path: str, ...} (and, at the root,
    {bucket: str, ...}) cannot be keyed, so it is dropped from the dict — never
    silently: it is named in the notes instead (F4). `need_bucket` False reads a
    pre-T-661 per-bucket file, whose entries take their bucket from the directory."""
    if not mp.is_file():
        return {}, None, [], False
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return {}, f"is unreadable ({e.__class__.__name__})", [], True
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        return {}, "has no `entries` list", [], True
    out, malformed = {}, []
    for i, e in enumerate(entries):
        if not (isinstance(e, dict) and isinstance(e.get("path"), str)):
            malformed.append(f"entry {i} is not {{path: str, ...}} — dropped")
            continue
        if need_bucket and not isinstance(e.get("bucket"), str):
            malformed.append(f"entry {i} ({e['path']}) has no `bucket` — dropped")
            continue
        bucket = e["bucket"] if need_bucket else mp.parent.name
        out[(bucket, e["path"])] = e
    return out, None, malformed, True


def read_artifact_manifest(root, product=None):
    """The root manifest: (entries keyed by (bucket, path), error or None,
    malformed notes[], present). Absent = empty, no error."""
    return _read_manifest_file(artifact_manifest_path(root, product), need_bucket=True)


def derive_artifact_kind(rel):
    stem = Path(rel).name.rsplit(".", 1)[0].lower()
    for suffix, kind in ARTIFACT_KIND_SUFFIX:
        if stem.endswith(suffix):
            return kind
    return "doc"


def derive_artifact_ticket(root, bucket, rel):
    """Ticket id from the filename prefix, else the one the document names in its own
    title (`# …` / `<title>`), and only if that ticket exists. Body prose is not read:
    a document cites many tickets and the first mention is not its owner — that is how
    a fork artifact briefly claimed the ticket it merely discussed."""
    m = ARTIFACT_TICKET_PREFIX_RE.match(Path(rel).name)
    if m:
        return m.group(1)
    try:
        head = (bucket / rel).read_text(encoding="utf-8", errors="ignore")[:8000]
    except OSError:
        return None
    title = None
    tm = re.search(r"<title>(.*?)</title>", head, re.S | re.I)
    if tm:
        title = tm.group(1)
    else:
        for line in head.splitlines():
            if line.startswith("# "):
                title = line
                break
    if not title:
        return None
    known = {q.stem for _p, td in product_docs_dirs(root, "tickets") if td.is_dir()
             for q in td.rglob("T-*.md")}
    for cand in ARTIFACT_TICKET_ANY_RE.findall(title):
        if cand in known:
            return cand
    return None


def _artifact_entry_sort_key(e):
    line, ver = split_line_id(e["bucket"])
    return (line or "", _version_id_canon(ver) or (), e["bucket"], e["path"])


def _artifact_entry_canon(bucket, e):
    """One key order for every writer — the derived seven first, then every
    other key in its own order, values untouched — so a `sync` right after a
    `migrate` rewrites nothing."""
    out = {"bucket": bucket}
    for k in ARTIFACT_DERIVED_KEYS[1:]:
        if k in e:
            out[k] = e[k]
    for k, v in e.items():
        if k not in ARTIFACT_DERIVED_KEYS:
            out[k] = v
    return out


def build_artifact_manifest(root, prior=None, product=None, keep_missing=False):
    """Derive the root manifest from disk, carrying forward every hand-set field
    of a prior entry with the same (bucket, path). Entries in bucket order
    (version order), then path — a shape a static generator reads without the CLI.

    Returns (data, drop_lines). The entry key is (bucket, path); the contract's
    own prescribed move — a superseded draft to that bucket's archive/ — changes
    path, so an exact-key lookup alone re-derives the moved entry from scratch and
    drops every hand-filled value (T-672 ⓐ). When the current file sits under
    archive/ and no entry already exists at ITS path, but a prior entry exists at
    the same relative name with the archive/ prefix stripped, and that pre-move
    path is no longer on disk (it moved, it was not merely copied), the old
    entry's values are carried to the new (bucket, archive/<name>) key; `status`
    still becomes "archived" like any archived entry.

    Every prior (bucket, path) key that survives into neither an exact match nor
    an archive-move match is genuinely dropped — sync never re-derives it, so a
    line is returned per drop instead of the manifest changing silently.

    `keep_missing` (the PostToolUse hook, T-1779): such an entry is kept verbatim
    instead, so a file moved out in one tool call and back in the next keeps its
    hand-set values; `check` still names it ("…which is not on disk") and a plain
    `prdt artifacts sync` drops it with its line."""
    if prior is None:
        prior, _, _, _ = read_artifact_manifest(root, product)
    entries = []
    consumed = set()
    for bucket in artifact_buckets(root, product):
        files = artifact_files(bucket)
        files_set = set(files)
        for rel in files:
            archived = rel.startswith("archive/")
            key = (bucket_id(bucket), rel)
            if key in prior:
                old = prior[key]
                consumed.add(key)
            elif archived:
                moved_from = (bucket_id(bucket), rel[len("archive/"):])
                if moved_from in prior and moved_from[1] not in files_set:
                    old = prior[moved_from]
                    consumed.add(moved_from)
                else:
                    old = {}
            else:
                old = {}
            e = {
                "bucket": bucket_id(bucket),
                "path": rel,
                "ticket": old.get("ticket") if "ticket" in old else derive_artifact_ticket(root, bucket, rel),
                "kind": old.get("kind") or derive_artifact_kind(rel),
                "status": "archived" if archived else (old.get("status") or "pending"),
                "lang": old.get("lang") or "ko",
                "added_at": old.get("added_at") or datetime.fromtimestamp(
                    (bucket / rel).stat().st_mtime, timezone.utc).isoformat().replace("+00:00", "Z"),
            }
            for k, v in old.items():
                if k not in ARTIFACT_DERIVED_KEYS:
                    e[k] = v
            entries.append(_artifact_entry_canon(bucket_id(bucket), e))
    if keep_missing:
        for key in prior.keys() - consumed:
            entries.append(_artifact_entry_canon(key[0], prior[key]))
        consumed = set(prior.keys())
    entries.sort(key=_artifact_entry_sort_key)
    dropped = sorted(prior.keys() - consumed, key=lambda k: (_version_id_canon(k[0]) or (), k[0], k[1]))
    drop_lines = [_art_msg(root, product, f"artifact: docs/artifacts/manifest.json dropped {b}/{p} — no longer on disk")
                  for (b, p) in dropped]
    return {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V, "entries": entries}, drop_lines


def write_artifact_manifest(root, data, product=None):
    """True when the file changed. Atomic (temp + replace)."""
    mp = artifact_manifest_path(root, product)
    want = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    if mp.is_file() and mp.read_text(encoding="utf-8") == want:
        return False
    mp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(mp, want)
    return True


def all_artifact_placement_warnings(root):
    """T-1218: `artifact_placement_warnings` over every product's own folder."""
    return [w for p in artifact_products(root) for w in artifact_placement_warnings(root, p)]


def artifact_placement_warnings(root, product=None):
    return [_art_msg(root, product, w) for w in _artifact_placement_warnings(root, product)]


def _artifact_placement_warnings(root, product=None):
    """Every file under docs/artifacts/ is attributable to a version by its bucket,
    and registered in the ONE root manifest. Anything the rule cannot place says
    so — including the pre-T-661 shape, a manifest.json inside a bucket, so a
    project that has not migrated learns it from the tool (ntf-pm lesson, T-657)."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    warns = []
    line_names = set(project_line_names(root))
    for p in sorted(base.iterdir(), key=lambda x: x.name):
        if p.name.startswith(".") or p.name == ARTIFACT_MANIFEST_NAME:
            continue
        if p.is_file():
            warns.append(f"artifact: {p.name} sits outside a version bucket — "
                         f"move it under docs/artifacts/<version>/ (contracts §Fixed paths)")
        elif p.name in line_names:
            for q in sorted(p.iterdir(), key=lambda x: x.name):
                if q.name.startswith("."):
                    continue
                if q.is_file() or not is_artifact_bucket_name(q.name):
                    warns.append(f"artifact: docs/artifacts/{p.name}/{q.name} is not a version bucket of "
                                 f"line {p.name} (expected docs/artifacts/{p.name}/<version>/)")
        elif not is_artifact_bucket_name(p.name):
            warns.append(f"artifact: docs/artifacts/{p.name}/ is not a version bucket "
                         f"(expected a version id: v<N>, v<N>.<m> or v<N>.<m>.<p>)")
    legacy = legacy_bucket_manifests(root, product)
    for mp in legacy:
        warns.append(f"artifact: {mp.parent.name}/manifest.json is a per-bucket manifest — the "
                     f"one manifest is docs/artifacts/manifest.json; run `prdt artifacts migrate`")
    for mp in stray_manifest_jsons_in_buckets(root, product):
        rel = mp.relative_to(base).as_posix()
        warns.append(f"artifact: {rel} is a manifest.json inside a bucket — it is never registered "
                     f"as an artifact and never a home for entries (contracts §Fixed paths); remove or "
                     f"relocate it")
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err:
        warns.append(f"artifact: docs/artifacts/manifest.json {err} — run `prdt artifacts sync`")
        return warns
    for m in malformed:
        warns.append(f"artifact: docs/artifacts/manifest.json {m} — run `prdt artifacts sync`")
    next_step = "`prdt artifacts migrate`" if legacy else "`prdt artifacts sync`"
    buckets = artifact_buckets(root, product)
    for bucket in buckets:
        for d in sorted(bucket.iterdir(), key=lambda x: x.name):
            if d.is_dir() and d.name != "archive":
                warns.append(f"artifact: {bucket_id(bucket)}/{d.name}/ — a bucket holds files "
                             f"plus archive/, no other subdirectory")
        on_disk = set(artifact_files(bucket))
        registered = {p for (b, p) in prior if b == bucket_id(bucket)}
        if not present and on_disk:
            warns.append(f"artifact: {bucket_id(bucket)}/ has {len(on_disk)} file(s) and there is no "
                         f"docs/artifacts/manifest.json — run {next_step}")
            continue
        for rel in sorted(on_disk - registered):
            warns.append(f"artifact: {bucket_id(bucket)}/{rel} is not registered in "
                         f"docs/artifacts/manifest.json — run {next_step}")
    bucket_names = {bucket_id(b) for b in buckets}
    for (b, rel) in sorted(prior, key=lambda k: (_version_id_canon(k[0]) or (), k[0], k[1])):
        if b not in bucket_names:
            warns.append(f"artifact: docs/artifacts/manifest.json lists {b}/{rel}, and {b}/ "
                         f"is not a version bucket on disk")
        elif rel not in set(artifact_files(base / b)):
            warns.append(f"artifact: docs/artifacts/manifest.json lists {b}/{rel}, which is not on disk")
    return warns


def _print_stray_artifact_warnings(root):
    for w in all_artifact_placement_warnings(root):
        if "sits outside" in w or "not a version bucket" in w:
            print(w)


def artifacts_migrate(root, dry_run=False, product=None):
    """Move every per-bucket manifest into the root one, losslessly: each entry
    lands verbatim plus `bucket` = its directory name; nothing is re-derived
    from disk here (that is `sync`, run next). All-or-nothing: a manifest the
    move cannot place (a directory that is not a version id, an unreadable
    file) stops the run before anything is written. Returns (report lines,
    exit code)."""
    legacy = legacy_bucket_manifests(root, product)
    lines = []
    if not legacy:
        lines.append("artifacts: nothing to migrate — no per-bucket manifest.json under docs/artifacts/")
        return [_art_msg(root, product, l) for l in lines], 0
    blockers = []
    staged = []  # (dir name, entries keyed by path)
    for mp in legacy:
        name = mp.parent.name
        if not is_artifact_bucket_name(name):
            blockers.append(f"artifact: {name}/manifest.json sits in a directory that is not a version "
                            f"bucket — rename {name}/ to a version id first (v<N>, v<N>.<m> or v<N>.<m>.<p>)")
            continue
        entries, err, malformed, _ = _read_manifest_file(mp, need_bucket=False)
        if err:
            blockers.append(f"artifact: {name}/manifest.json {err} — fix or remove it first")
            continue
        for m in malformed:
            blockers.append(f"artifact: {name}/manifest.json {m} — fix or remove the entry first")
        staged.append((name, entries))
    if blockers:
        lines.extend(blockers)
        lines.append(f"artifacts: migrate stopped — {len(blockers)} blocker(s), nothing written")
        return [_art_msg(root, product, l) for l in lines], 1
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err or malformed:
        for m in ([err] if err else []) + malformed:
            lines.append(f"artifact: docs/artifacts/manifest.json {m} — fix it first")
        lines.append("artifacts: migrate stopped — the root manifest is not readable as-is, nothing written")
        return [_art_msg(root, product, l) for l in lines], 1
    merged = dict(prior)
    kept = []
    total = 0
    for name, entries in staged:
        n = 0
        for (b, rel), e in entries.items():
            if (b, rel) in merged:
                kept.append(f"artifact: {b}/{rel} is already in docs/artifacts/manifest.json — "
                            f"the root entry is kept, the per-bucket one dropped")
                continue
            merged[(b, rel)] = _artifact_entry_canon(b, e)
            n += 1
        total += n
        lines.append(f"  {name}/manifest.json: {len(entries)} entrie(s) → root")
    lines.extend(kept)
    data = {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V,
            "entries": sorted(merged.values(), key=_artifact_entry_sort_key)}
    prefix = "[dry-run] " if dry_run else ""
    lines.append(f"{prefix}artifacts: {len(staged)} per-bucket manifest(s), {total} entrie(s) → "
                 f"docs/artifacts/manifest.json ({len(data['entries'])} entrie(s)"
                 f"{f', {len(prior)} already there' if present else ''})")
    if dry_run:
        return [_art_msg(root, product, l) for l in lines], 0
    write_artifact_manifest(root, data, product)
    for name, _ in staged:
        os.remove(artifacts_root(root, product) / name / ARTIFACT_MANIFEST_NAME)
    lines.append("artifacts: per-bucket manifest.json files removed — next: `prdt artifacts check`, "
                 "then `prdt artifacts sync` for files the old manifests never registered")
    return [_art_msg(root, product, l) for l in lines], 0


def _artifact_path_product(root, path_arg):
    """T-1218: the product a `prdt artifacts set` path names — `docs/<p>/artifacts/…`
    (relative or absolute) → p; any other spelling → the first product (None in
    the legacy layout)."""
    prods = project_products(root)
    if not prods:
        return None
    p = Path(path_arg)
    if p.is_absolute():
        try:
            p = p.relative_to(Path(root))
        except ValueError:
            return prods[0]
    parts = p.as_posix().replace("\\", "/").lstrip("./").split("/")
    if len(parts) >= 3 and parts[0] == "docs" and parts[1] in prods and parts[2] == "artifacts":
        return parts[1]
    return prods[0]


def _artifact_bucket_path_split(root, path_arg, product=None):
    """`<bucket>, <rel>` from a `prdt artifacts set` path argument, which may
    be spelled relative to the project root (`docs/artifacts/v1.10/x.md`),
    relative to docs/artifacts/ (`v1.10/x.md`), or as an absolute path under
    either. Exits with a clear message on anything else — never a guess."""
    base = artifacts_root(root, product)
    p = Path(path_arg)
    if p.is_absolute():
        try:
            s = str(p.relative_to(base)).replace("\\", "/")
        except ValueError:
            sys.exit(f"prdt artifacts set: {path_arg} is not under {base}")
    else:
        s = path_arg.replace("\\", "/").lstrip("./")
        for prefix in dict.fromkeys(("docs/artifacts/", base.relative_to(Path(root)).as_posix() + "/")):
            if s.startswith(prefix):
                s = s[len(prefix):]
                break
    parts = s.split("/", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        sys.exit(f"prdt artifacts set: {path_arg!r} is not `<bucket>/<path>` under docs/artifacts/ "
                 f"(e.g. v1.10/linkage-design.md)")
    return parts[0], parts[1]


def artifacts_set(root, path_arg, ticket):
    """`prdt artifacts set <path> --ticket T-NNN` (T-674, design §2 E6) — the
    one manifest field `sync` can never derive: which ticket owns an artifact
    when the filename carries no T-NNN prefix and the document names no
    ticket in its own title either (or names the wrong one). Refuses a ticket
    id that is not real, so this command cannot itself hand `prdt doctor` E6
    a fresh violation; refuses a path `sync` has not already registered — the
    entry's other fields (kind/status/lang/added_at) are `sync`'s, never
    this command's to invent. `sync` afterwards preserves the value it
    writes: `build_artifact_manifest` already carries forward any prior
    entry's `ticket` key untouched (T-512 §7) whenever the key is PRESENT,
    which this command makes true by writing it."""
    product = _artifact_path_product(root, path_arg)

    def say(text):
        return _art_msg(root, product, text)
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err:
        sys.exit(say(f"prdt artifacts set: docs/artifacts/manifest.json {err} — fix or remove it first"))
    if not present:
        sys.exit(say("prdt artifacts set: docs/artifacts/manifest.json does not exist yet — "
                     "run `prdt artifacts sync` first"))
    if malformed:
        sys.exit(say(f"prdt artifacts set: docs/artifacts/manifest.json has {len(malformed)} malformed "
                     f"entrie(s) — fix them first (see `prdt artifacts check`)"))
    bucket, rel = _artifact_bucket_path_split(root, path_arg, product)
    key = (bucket, rel)
    if key not in prior:
        sys.exit(say(f"prdt artifacts set: {bucket}/{rel} is not a registered entry in "
                     f"docs/artifacts/manifest.json — run `prdt artifacts sync` first"))
    tid = (ticket or "").strip()
    if not TICKET_ID_RE.match(tid):
        sys.exit(f"prdt artifacts set: --ticket {ticket!r} is not a ticket id (T-NNN)")
    known = {r["id"] for r, _, _ in (scan_tickets(root) or [])}
    if tid not in known:
        sys.exit(f"prdt artifacts set: --ticket {tid} does not exist in docs/tickets/ — E6 needs a "
                 f"real ticket (add the ticket first, or fix the id)")
    merged = dict(prior)
    e = dict(merged[key])
    e["ticket"] = tid
    merged[key] = _artifact_entry_canon(bucket, e)
    data = {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V,
            "entries": sorted(merged.values(), key=_artifact_entry_sort_key)}
    write_artifact_manifest(root, data, product)
    print(f"prdt artifacts set: {bucket}/{rel} ticket → {tid}")


def cmd_artifacts(args):
    if args.action == "hook":   # T-1779: the PostToolUse entry; finds its own root, fails open, never exits non-zero
        artifacts_hook()
        return
    root = require_root()
    if args.action == "set":
        if not args.path:
            sys.exit("prdt artifacts set: a path is required (e.g. `prdt artifacts set "
                     "v1.10/linkage-design.md --ticket T-600`)")
        if not args.ticket:
            sys.exit("prdt artifacts set: --ticket T-NNN is required")
        artifacts_set(root, args.path, args.ticket)
        return
    if args.action == "check":
        warns = all_artifact_placement_warnings(root)
        for w in warns:
            print(w)
        print(f"artifacts: {len(warns)} finding(s)")
        sys.exit(1 if warns else 0)
    # T-1218: every product's own folder + manifest, first product first — never
    # only po-state's current one. An added product with no artifacts folder is skipped.
    prods = [p for i, p in enumerate(artifact_products(root))
             if i == 0 or artifacts_root(root, p).is_dir()]
    if args.action == "migrate":
        dry = getattr(args, "dry_run", False)
        if len(prods) > 1:
            # All-or-nothing across products too: every product is judged (a dry
            # run) before any is written; one blocker anywhere writes nothing.
            judged = [(prod, *artifacts_migrate(root, dry_run=True, product=prod)) for prod in prods]
            stopped = [prod for prod, _, c in judged if c]
            if stopped:
                for prod, lines, c in judged:
                    if c:
                        for l in lines:
                            print(l)
                where = ", ".join(_art_msg(root, p, "docs/artifacts/") for p in stopped)
                print(f"artifacts: migrate stopped — blocker(s) in {where}; nothing written in any product")
                sys.exit(1)
        code = 0
        for prod in prods:
            lines, c = artifacts_migrate(root, dry_run=dry, product=prod)
            for l in lines:
                print(l)
            code = max(code, c)
        sys.exit(code)
    # sync — write the ONE root manifest from disk; report what sits outside a bucket.
    warn_live_dispatch("artifacts sync")
    with _artifacts_lock(root, prods):
        _artifacts_sync(root, prods)


@contextlib.contextmanager
def _artifacts_lock(root, prods, timeout=None):
    """T-1779: one exclusive flock per product's artifacts dir (the dir itself, no lock file — the
    cases.py shape), taken in product order, for a whole sync (read prior → derive from disk → write).
    Two syncs at once never interleave, so a file the second one saw cannot be lost to the first one's
    older scan. `timeout` None = wait; seconds = give up with TimeoutError. A dir that is absent or
    cannot be opened is skipped (nothing to protect)."""
    import time
    fds = []
    deadline = None if timeout is None else time.monotonic() + timeout
    try:
        for prod in prods:
            d = artifacts_root(root, prod)
            try:
                d.mkdir(parents=True, exist_ok=True)   # sync creates it anyway; a first sync must lock too
                fd = os.open(str(d), os.O_RDONLY)
            except OSError:
                continue
            fds.append(fd)
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except OSError as e:
                    if e.errno not in (errno.EWOULDBLOCK, errno.EAGAIN, errno.EACCES):
                        break   # flock unsupported here: run unlocked rather than block the writer
                    if deadline is not None and time.monotonic() >= deadline:
                        raise TimeoutError("another sync holds the artifacts lock")
                    time.sleep(0.02)
        yield
    finally:
        for fd in fds:
            try:
                os.close(fd)   # closing drops the flock
            except OSError:
                pass


def _artifacts_sync(root, prods, keep_missing=False):
    """The sync body: judge every product's input, then write each manifest. Prints its report;
    exits (SystemExit with the refusal text) before writing anything when an input is broken."""
    # Every product's input is judged before any manifest is written: a refusal
    # never leaves one product synced and the next not.
    priors = []
    for prod in prods:
        say = (lambda t, prod=prod: _art_msg(root, prod, t))
        legacy = legacy_bucket_manifests(root, prod)
        if legacy:
            for mp in legacy:
                print(f"artifact: {mp.parent.name}/manifest.json is a per-bucket manifest")
            sys.exit("artifacts: sync refused — re-deriving from disk would drop the values those "
                     "files hold; run `prdt artifacts migrate` first")
        prior, err, malformed, _ = read_artifact_manifest(root, prod)
        if err:
            sys.exit(say(f"artifacts: sync refused — docs/artifacts/manifest.json {err}; fix or remove it first"))
        if malformed:
            # A broken root entry (T-672 ⓑ) — e.g. one with no `bucket` — cannot be
            # re-derived from disk (nothing on disk says which bucket it belongs to),
            # so re-deriving anyway would drop it and its values with no report. Same
            # posture as the two refusals above: broken input stops sync before it
            # writes, the same way it stops on a broken file.
            for m in malformed:
                print(say(f"artifact: docs/artifacts/manifest.json {m}"))
            sys.exit(say(f"artifacts: sync refused — {len(malformed)} malformed entrie(s) in "
                         f"docs/artifacts/manifest.json would be silently dropped by re-deriving; fix them "
                         f"first (e.g. fill in the missing `bucket`)"))
        priors.append((prod, prior))
    for prod, prior in priors:
        data, dropped = build_artifact_manifest(root, prior=prior, product=prod, keep_missing=keep_missing)
        for d in dropped:
            print(d)
        if write_artifact_manifest(root, data, prod):
            print(_art_msg(root, prod, f"artifacts: docs/artifacts/manifest.json written ({len(data['entries'])} entrie(s))"))
        elif len(prods) > 1:
            print(_art_msg(root, prod, "artifacts: docs/artifacts/manifest.json already current"))
        else:
            print("artifacts: manifest already current")
    _print_stray_artifact_warnings(root)


# ── T-1779: the PostToolUse sync — prdt-artifact-sync.sh → `prdt artifacts hook` ──
# A write under docs/<product>/artifacts/** (Write · Edit · MultiEdit, or a Bash command the
# hook can name: a redirect, tee, cp · mv · install · rsync · ln · touch · rm · truncate · dd of= ·
# sed -i, git mv · git rm, each also behind `env K=V` / `sudo`) re-derives THAT product's manifest, so
# no agent or person has to remember `prdt artifacts sync` (doctrine 6). Never blocks: every failure
# is one additionalContext line or silence, exit 0.
# Scope: only a root that IS the prdt project `find_project_root` answers from there (its own
# `.prdt/po-state.json`, outermost on the chain, not inside a track worktree) — a repo that merely has
# docs/artifacts/ gets nothing written (QA 2026-12-10). `docs/_shared/artifacts/**` is no product's
# folder (no manifest) → nothing. Legacy layout (`docs/artifacts/**`) → the one manifest.
# The hook sync keeps a manifest entry whose file is gone (keep_missing): a file moved out in one tool
# call and back in the next keeps its ticket · status · note; dropping stays with a plain `sync`.
ARTIFACT_HOOK_PATH_RE = re.compile(r"(?:^|/)docs/(?:([A-Za-z0-9][A-Za-z0-9._-]*)/)?artifacts/(?=[^/])")
ARTIFACT_HOOK_LOCK_S = 1.0   # a held lock: skip quietly after this; the next write or a manual sync catches up
_ARTIFACT_WRITERS = frozenset(("tee", "cp", "mv", "install", "rsync", "ln", "touch", "rm", "truncate", "dd", "sed", "perl"))
_ARTIFACT_GIT_WRITERS = frozenset(("mv", "rm"))
_ARTIFACT_SEPARATORS = frozenset((";", "&&", "||", "|", "&", "|&"))
_ARTIFACT_ASSIGN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")
# option words that take the next word as their value, per wrapper; the value of a `chdir` one is
# the dir the wrapped command's relative paths are read from
_ARTIFACT_WRAPPER_ARGOPTS = {
    "env": frozenset(("-u", "--unset", "-C", "--chdir", "-S", "--split-string", "-P")),
    "sudo": frozenset(("-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C",
                       "--close-from", "-U", "--other-user", "-r", "--role", "-t", "--type", "-T",
                       "--command-timeout", "-D", "--chdir", "-R", "--chroot")),
    "git": frozenset(("-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env")),
}
_ARTIFACT_CHDIR_OPTS = {"env": frozenset(("-C", "--chdir")), "sudo": frozenset(("-D", "--chdir")),
                        "git": frozenset(("-C",))}


def _artifact_hook_unwrap(seg):
    """(writer head, its words, chdir or None) of one simple command, through leading VAR=value
    words, `env [opts] [K=V…]`, `sudo [opts]` and `git [opts] mv|rm`; (None, [], None) when the
    command is no writer the hook names."""
    i, n, cdir = 0, len(seg), None
    while True:
        while i < n and _ARTIFACT_ASSIGN_RE.match(seg[i]):
            i += 1
        if i >= n:
            return None, [], None
        head = os.path.basename(seg[i])
        if head not in _ARTIFACT_WRAPPER_ARGOPTS:
            return (head, seg[i + 1:], cdir) if head in _ARTIFACT_WRITERS else (None, [], None)
        argopts = _ARTIFACT_WRAPPER_ARGOPTS[head]
        i += 1
        while i < n and seg[i].startswith("-"):
            w = seg[i]
            if w == "--":
                i += 1
                break
            opt, eq, val = w.partition("=")
            if opt in argopts and not eq:
                val = seg[i + 1] if i + 1 < n else ""
                i += 1
            if opt in _ARTIFACT_CHDIR_OPTS[head]:
                cdir = val if cdir is None or os.path.isabs(val) else os.path.join(cdir, val)
            i += 1
        if head == "git":
            if i < n and seg[i] in _ARTIFACT_GIT_WRITERS:
                return "git " + seg[i], seg[i + 1:], cdir
            return None, [], None


def _artifact_hook_bash_paths(cmd):
    """Path-shaped tokens a Bash command may write or remove: every redirect target, and every
    word of a writer command (a source word that is not under artifacts/ is dropped by the caller).
    A command shlex cannot read falls back to every whitespace word — over-naming is harmless,
    a sync is idempotent."""
    text = cmd.replace("\n", " ; ")
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        toks = list(lex)
    except ValueError:
        return [w.strip("'\"") for w in text.split()]
    out = []
    seg = []

    def flush():
        head, words, cdir = _artifact_hook_unwrap(seg)
        if head:
            for w in words:
                if w.startswith("-") and "/" not in w:
                    continue
                w = w[3:] if w.startswith("of=") else w
                out.append(os.path.join(cdir, w) if cdir and not os.path.isabs(w) else w)
        seg.clear()
    prev = ""
    for t in toks:
        if t in _ARTIFACT_SEPARATORS:
            flush()
        elif prev and re.fullmatch(r"\d*(>|>>|>\||&>|&>>)", prev):
            out.append(t)
        elif re.fullmatch(r"\d*(>|>>|>\||&>|&>>)", t):
            pass
        else:
            seg.append(t)
        prev = t
    flush()
    return out


def _artifact_hook_targets(ev):
    """[(project root, product|None)] this tool call may have changed, deduped, in order."""
    ti = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
    tool = ev.get("tool_name")
    if tool == "Bash":
        cands = _artifact_hook_bash_paths(ti.get("command") or "")
    else:
        cands = [ti.get("file_path") or ti.get("notebook_path") or ""]
    cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd") else os.getcwd()
    seen, out = set(), []
    for c in cands:
        if not isinstance(c, str) or "artifacts/" not in c:
            continue
        c = os.path.expanduser(c)
        full = os.path.normpath(c if os.path.isabs(c) else os.path.join(cwd, c))
        for m in reversed(list(ARTIFACT_HOOK_PATH_RE.finditer(full))):
            base = full[:m.start()] or "/"
            product = m.group(1)
            if product == DOCS_SHARED:
                break   # docs/_shared/artifacts is no product's folder: no manifest to keep
            root = Path(base)
            if not (root / "docs").is_dir() or not _artifact_hook_is_project(root):
                continue   # not a docs root of a prdt project: try a shorter match
            prods = project_products(root)
            if prods:
                if product not in prods:
                    break   # `docs/artifacts/` in a product layout, or a folder that is no product
            elif product is not None:
                continue    # legacy layout: only docs/artifacts/ — `docs/<x>/artifacts/` is no product
            if (root, product) not in seen:
                seen.add((root, product))
                out.append((root, product))
            break
    return out


def _artifact_hook_is_project(root):
    """`find_project_root` parity: this root is the project the CLI would act on from here."""
    try:
        found = find_project_root(root)
        return found is not None and Path(found).resolve() == Path(root).resolve()
    except (OSError, RuntimeError):
        return False


def artifacts_hook():
    """PostToolUse payload on stdin → sync the manifest of every product the call touched. Silent when
    it syncs (or when nothing under artifacts/ was touched); one additionalContext line when it cannot."""
    try:
        ev = json.loads(sys.stdin.read() or "{}")
        targets = _artifact_hook_targets(ev) if isinstance(ev, dict) else []
    except Exception:
        return
    problems = []
    for root, product in targets:
        try:
            with _artifacts_lock(root, [product], timeout=ARTIFACT_HOOK_LOCK_S):
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    _artifacts_sync(root, [product], keep_missing=True)
        except SystemExit as e:
            why = str(e.code) if isinstance(e.code, str) else "refused"
            problems.append(why.splitlines()[0])
        except TimeoutError:
            pass   # another sync holds the lock past ARTIFACT_HOOK_LOCK_S: skip quietly, never stall the call
        except Exception as e:
            problems.append(f"artifacts: manifest not synced ({type(e).__name__}); run `prdt artifacts sync`")
    if problems:
        text = problems[0] if len(problems) == 1 else "; ".join(problems)
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": text}},
                         ensure_ascii=False))
