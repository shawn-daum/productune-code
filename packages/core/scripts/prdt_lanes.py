"""prdt_lanes — the ONE lane computation (T-1145 / T-1147, design R1–R3).

Everything `compute_lanes` needs and nothing else: the ticket scan, the open PRD
section's `### 합격선` read and the dispatch-marker liveness read. `prdt` imports
it (schedule · dispatch gate) and so does statusline-prdt.sh — python caches this
module's bytecode (a main script gets no .pyc), so a lane read no longer compiles
the whole CLI. Read-only: it writes nothing. Mirrored beside `prdt` by install.sh.
"""
import json, math, os, re, stat, subprocess, unicodedata
from datetime import datetime, timezone
from pathlib import Path

TICKET_TYPES = ("design", "impl", "qa", "ops", "decision")

# T-1497: the closed list of fixed places a `type: decision` ticket may name in its
# `place:` frontmatter key (`gate` is already the lane gate-ticket key). Two of them are
# enforced by command (`build-entry`, `deploy`); the other two name a place no command
# can carry (T-1495 outcome) and exist so such a decision can still be found by place.
TICKET_PLACES = ("define-direction", "build-entry", "deploy", "prod-access")


TICKET_STATUS = ("open", "done", "dropped")


LEGACY_ASSIGNEE_RE = re.compile(r"^pdtl?-")


def norm_assignee(v):
    """Strip the pre-rename prefix off a STRING assignee; every other shape is None.

    Deliberately NOT `str(v or "")` (T-556). That coercion turned `assignee:
    [developer]` into the cell "['developer']" — no crash, no warning, and
    `prdt tickets --assignee developer` silently missing the row. A stringified
    non-string in the index is the same quiet lie index_scalar exists to refuse;
    this normalizer runs AFTER that guard on the index path and must not undo it."""
    if not isinstance(v, str):
        return None
    return LEGACY_ASSIGNEE_RE.sub("", v) or None


def prdt_home():
    """Tool home — machine scope, one level above every project. Holds the
    discipline mirror plus the two stores that are NOT mirrored (`overrides/`,
    `wiki/`). `PRDT_HOME` redirects it, which is also how a test drives the
    machine scope without touching the real one."""
    env = os.environ.get("PRDT_HOME")
    return Path(env) if env else Path.home() / ".prdt"


_TICKET_TEXTS = None   # T-1526 R3: {path: text} while a `_ticket_texts()` scope is open, else None


class _ticket_texts:
    """Scope of one schedule call: every ticket file read through `read_ticket_text` is read from disk once
    and served from memory after. Re-entrant (an inner scope shares the outer dict); outside a scope every
    read goes to disk as before."""
    def __enter__(self):
        global _TICKET_TEXTS
        self._outer = _TICKET_TEXTS
        if _TICKET_TEXTS is None:
            _TICKET_TEXTS = {}
        return _TICKET_TEXTS

    def __exit__(self, *_exc):
        global _TICKET_TEXTS
        _TICKET_TEXTS = self._outer


def read_ticket_text(path):
    """`Path(path).read_text(encoding="utf-8")`, once per path inside a `_ticket_texts()` scope. Errors
    (OSError · UnicodeDecodeError) raise as the plain read does and are not cached."""
    cache = _TICKET_TEXTS
    if cache is None:
        return Path(path).read_text(encoding="utf-8")
    key = str(path)
    if key not in cache:
        cache[key] = Path(path).read_text(encoding="utf-8")
    return cache[key]


def parse_frontmatter(path):
    """Minimal YAML-subset frontmatter parser: scalars, [a, b] + block lists, quoted strings."""
    try:
        text = read_ticket_text(path)
    except OSError:
        return {}, ""
    return parse_frontmatter_text(text)


def parse_frontmatter_text(text):
    """`parse_frontmatter` over text already read (T-1079: a caller that read
    the file through a link-refusing descriptor parses the same bytes)."""
    text = text.replace("\r\n", "\n")   # a CRLF ticket reads like an LF one (keys carry no stray \r)
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---", 4)
    if end < 0:
        return {}, text
    fm, body = {}, text[end + 4:].lstrip("\n")
    lines = text[4:end].split("\n")   # not splitlines(): U+2028 · U+2029 inside a value is not a line break
    i = 0
    while i < len(lines):
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", lines[i])
        if not m:
            i += 1
            continue
        k, v = m.group(1), m.group(2).strip()
        if v.startswith("[") and v.endswith("]"):
            fm[k] = [x.strip().strip("'\"") for x in v[1:-1].split(",") if x.strip()]
        elif v == "":
            items, j = [], i + 1
            while j < len(lines) and re.match(r"^\s+-\s+", lines[j]):
                items.append(re.sub(r"^\s+-\s+", "", lines[j]).strip().strip("'\""))
                j += 1
            if items:
                fm[k] = items
                i = j - 1
            else:
                fm[k] = ""
        else:
            fm[k] = v.strip("'\"")
        i += 1
    return fm, body


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def index_scalar(value):
    """(text, shape) for ONE frontmatter value on its way into the derived index.

    md is the SoT and it is hand-written, so any field can hold whatever shape the
    frontmatter parser yields — `feature: [gui]` is a list today, and a parser that
    grows mappings/numbers/bools/dates would yield those. sqlite3 binds only
    str/bytes/int/float/None, and it raises ProgrammingError — NOT IntegrityError —
    when it refuses, which is how one ticket used to kill the whole `prdt doctor`
    run before its first check (T-550).

    The rule is by CLASS, never by enumerating shapes: a str (or an absent value)
    passes through byte-identical; EVERY other shape is unusable, so the index cell
    becomes NULL and `shape` names the type for the caller's warning. Nothing is
    quietly coerced into a plausible string: `['gui']` sitting in the feature column
    would be a lie the seam checks then group by, and a NULL that a named warning
    accounts for is the honest derived value. Special-casing `list` here is exactly
    the fix T-550 rejects — the next shape would crash the same way."""
    if value is None or isinstance(value, str):
        return value, None
    return None, type(value).__name__


def index_list(value):
    """(list, shape) for ONE frontmatter value the row exposes as a SEQUENCE.

    T-565 C5. `deps`/`links` were declared the safe channel because the json
    encoder binds any shape into the index cell — true, and about the WRITE. The
    row is also the thing every consumer iterates, and `fm.get("deps") or []`
    handed them whatever the md held: `deps: T-500` (the bracketless form a human
    writes without thinking) arrives as the str "T-500", and `for d in
    t["deps"]` walks it one character at a time — five warnings about tickets
    named `T`, `-`, `5`, `0`, `0`, on the dependency graph that decides what is
    safe to close.

    Sibling of `index_scalar`, deliberately not a branch inside it: the rule
    there is "a str passes, every other shape is unusable", and it stays that
    way. Here the field's declared shape IS a list, so the rule is the list one:
      * absent/empty  → []
      * a list        → itself
      * a str         → a one-element list; the value is one dep, and the
                        brackets are notation, not meaning
      * anything else → [] plus a named problem — ONE reported problem instead
                        of N invented dependencies, which is the same trade
                        index_scalar makes with NULL."""
    if value is None or value == []:
        return [], None
    if isinstance(value, list):
        return value, None
    if isinstance(value, str):
        return [value], None
    return [], type(value).__name__


def _index_fields(fm, keys, problems):
    """Read `keys` off frontmatter through index_scalar, appending one problem line
    per unusable value. Shared by both row builders so the two write paths into
    index.db answer a bad shape identically."""
    out = {}
    for k in keys:
        text, shape = index_scalar(fm.get(k))
        if shape:
            problems.append(f"{k}: {shape} value is not a string — dropped from the index "
                            f"(frontmatter values are plain strings; lists belong in `deps`/`links`)")
        out[k] = text
    return out


TICKET_INDEX_FIELDS = ("id", "slug", "type", "status", "assignee", "feature", "created", "closed", "lane", "gate")
# T-1543 (T-1467 I1): list-valued record keys, read through `index_list` like `deps` (never through the
# scalar `index_scalar` that TICKET_INDEX_FIELDS uses). `bundles` = a lane record's ordered bundle-record
# ids; `carried` = one `<from> <when> <date> <ground>` entry per carry-over. Row value: the list when the
# key is in the md (possibly empty), None when absent — a lane record is "has `bundles:`", so presence
# must survive the index.
TICKET_LIST_FIELDS = ("bundles", "carried")


# ── T-1104: the docs-layout seam — every docs/ path reader goes through here ──
# Design: docs/artifacts/v1.14/product-first-docs-layout.html (fixed-path table,
# layer table, ② ③ ⑤ ⑧ = A). Two layouts:
#   product (To-Be) — `docs/_shared/` exists: product rows (prd · tickets ·
#     artifacts · DEPLOY.md · wiki/retro--v*.md) live in `docs/<product>/`,
#     everything else in `docs/_shared/`. First product = config `slug`.
#   legacy (As-Is) — no `docs/_shared/`: an unmigrated single-product project,
#     read AND written exactly as before (⑤ A). Every helper below returns the
#     pre-v1.14 path in this layout, so its byte output is unchanged.
DOCS_SHARED = "_shared"


# Fixed-path table rows that live in the product folder; the rest go to _shared.
PRODUCT_DOCS_KINDS = ("prd", "tickets", "artifacts", "DEPLOY.md")


def docs_layout(root):
    """"product" when `docs/_shared/` is a real dir, else "legacy"."""
    if not root:
        return "legacy"
    d = Path(root) / "docs" / DOCS_SHARED
    return "product" if d.is_dir() and not d.is_symlink() else "legacy"


def project_products(root):
    """Products in the product layout, first product (config `slug`) first, then
    config `products[].name`, then any other `docs/<kebab>/` dir holding `prd/`
    or `tickets/`. [] in the legacy layout."""
    if docs_layout(root) != "product":
        return []
    root = Path(root)
    cfg = read_json(root / ".prdt" / "config.json") or {}
    out = []

    def add(n):
        if isinstance(n, str) and LINE_NAME_RE.match(n) and n not in out:
            out.append(n)
    slug0 = cfg.get("slug") if isinstance(cfg, dict) else None
    # The first product is the folder init scaffolded: `product_dir_name(slug)`.
    add(product_dir_name(slug0) if isinstance(slug0, str) and slug0 else None)
    prods = cfg.get("products") if isinstance(cfg, dict) else None
    for e in (prods if isinstance(prods, list) else []):
        add(e.get("name") if isinstance(e, dict) else None)
    try:
        dirs = sorted((root / "docs").iterdir())
    except OSError:
        dirs = []
    for d in dirs:
        if d.is_dir() and not d.is_symlink() and not d.name.startswith(("_", ".")) \
                and ((d / "prd").is_dir() or (d / "tickets").is_dir()):
            add(d.name)
    return out


def _product_from_docs_path(root, p, prods):
    """`docs/<product>/…` (relative or absolute under root) → product, else None."""
    if not isinstance(p, (str, Path)) or not str(p):
        return None
    s = str(p).split("#", 1)[0]
    pp = Path(s)
    if pp.is_absolute():
        try:
            pp = pp.relative_to(Path(root))
        except ValueError:
            return None
    parts = pp.parts
    if len(parts) >= 2 and parts[0] == "docs" and parts[1] in prods:
        return parts[1]
    return None


def current_product(root, hint=None):
    """The product in focus (design layer table, 현재 제품): the `docs/<p>/` of
    `hint` (a `[ctx].prd_path` or a ticket file path) → po-state
    `current_task.product` → the first product. None in the legacy layout."""
    prods = project_products(root)
    if not prods:
        return None
    p = _product_from_docs_path(root, hint, prods)
    if p:
        return p
    st = read_json(Path(root) / ".prdt" / "po-state.json") or {}
    ct = st.get("current_task") if isinstance(st, dict) else None
    if isinstance(ct, dict):
        if ct.get("product") in prods:
            return ct["product"]
        p = _product_from_docs_path(root, ct.get("path"), prods)
        if p:
            return p
    return prods[0]


def product_docs_dir(root, product=None):
    """`docs/<product>/` (product layout) or `docs/` (legacy)."""
    root = Path(root)
    if docs_layout(root) != "product":
        return root / "docs"
    return root / "docs" / (product or current_product(root) or DOCS_SHARED)


def line_product(root, line=None):
    """T-1214: the product folder a per-product READER computes for — `line`
    (an added product), else the first product. Never `current_product`: what
    po-state is focused on does not change which product a computation is about.
    None in the legacy layout (`product_docs_dir` ignores it there)."""
    prods = project_products(root)
    if not prods:
        return None
    return line or prods[0]


def shared_docs_dir(root):
    """`docs/_shared/` (product layout) or `docs/` (legacy)."""
    root = Path(root)
    return root / "docs" / DOCS_SHARED if docs_layout(root) == "product" else root / "docs"


def docs_path(root, kind, product=None):
    """Home of one fixed-path row: `kind` is the first segment under docs/ in
    the As-Is layout (`prd`, `tickets`, `wiki`, `design.md`, `po`, …)."""
    if kind in PRODUCT_DOCS_KINDS:
        return product_docs_dir(root, product) / kind
    return shared_docs_dir(root) / kind


def product_docs_dirs(root, kind):
    """[(product|None, dir)] of `kind` across every product, first product
    first; legacy → [(None, docs/<kind>)]. The product layout adds the shared
    backlog (`docs/_shared/tickets/`, ① A) for `tickets` as product None."""
    prods = project_products(root)
    if not prods:
        return [(None, Path(root) / "docs" / kind)]
    out = [(p, Path(root) / "docs" / p / kind) for p in prods]
    if kind == "tickets":
        out.append((None, shared_docs_dir(root) / "tickets"))
    return out


class DocsLayoutError(ValueError):
    """A product-layout project that names no product, asked for a product path."""


def _need_product(root, rel, product=None):
    """The product a product-row path maps into; no product in a product layout
    → DocsLayoutError (never a `docs/None/…` path)."""
    p = product or current_product(root)
    if not p:
        raise DocsLayoutError(
            f"cannot map {rel}: docs/_shared/ exists but the project names no product — "
            f"set `slug` in .prdt/config.json, or create docs/<product>/prd or docs/<product>/tickets")
    return p


def resolve_docs_ref(root, rel, product=None):
    """③ A: an As-Is `docs/…` path (as written inside a closed PRD, a ticket, a
    wiki page) → its To-Be file. Files stay byte-identical; the READER maps.
    `docs/{prd,tickets,artifacts}/X` and `docs/DEPLOY.md` → `docs/<p>/…`;
    `docs/{wiki,features}/X` → product file when it exists, else `_shared`;
    any other `docs/X` → `docs/_shared/X`. A path already in the new layout,
    a non-docs path, or the legacy layout → unchanged. A product-row path in a
    product layout with no product → DocsLayoutError."""
    if not isinstance(rel, str) or docs_layout(root) != "product":
        return rel
    parts = rel.split("/")
    if len(parts) < 2 or parts[0] != "docs":
        return rel
    head = parts[1]
    prods = project_products(root)
    if head == DOCS_SHARED or head in prods:
        return rel
    tail = "/".join(parts[1:])
    if head in PRODUCT_DOCS_KINDS or (head == "wiki" and len(parts) == 3
                                      and parts[2].startswith("retro--v")):
        return f"docs/{_need_product(root, rel, product)}/{tail}"
    if head in ("wiki", "features"):
        p = product or current_product(root)
        if p and (Path(root) / "docs" / p / tail).exists():
            return f"docs/{p}/{tail}"
    return f"docs/{DOCS_SHARED}/{tail}"


# THE TICKET-FILE ENUMERATION (T-1561) — the ONE place that decides which ticket md files exist.
# `prdt schedule`, the statusline and the viewer all take their file set from here
# (`scan_tickets` for rows, `ticket_listing` for the two display screens); none of them lists a
# ticket directory itself (T-1514 and T-1518 each patched one screen's own listing).
#   1. Homes: every product's `docs/<p>/tickets/` plus `docs/_shared/tickets/` (legacy layout:
#      `docs/tickets/`); a home that is a link to a directory is followed (it is the project's own).
#   2. Below a home, a file counts iff it is named `T-*.md`, at any depth.
#   3. SYMLINKS: a link to a file and a link to a directory are FOLLOWED (a linked directory is
#      walked, a directory visited twice is skipped, so a loop ends) iff the link's real target is
#      inside the project's `docs/` tree; a broken link or one pointing elsewhere is not a ticket
#      file, on every screen (the viewer's containment rule, now the schedule's and statusline's).
#   4. A file reached by two spellings (a link beside its target) is listed once per spelling —
#      the first spelling of an id wins (`_schedule_tickets`), as for any second file of one id.
# Without python the three screens cannot ask: see `ticket_listing` consumers (statusline and
# viewer show no tickets; never a second listing).
def _docs_bases(root):
    # T-1561: anchored at <realpath(root)>/docs, NOT realpath(docs) — the viewer's containment rule
    # (collect.mjs realInsideRepo, T-912): a `docs/` that is itself a link out of the repo must not
    # widen the allowed region, so its tickets count on no screen.
    return (os.path.join(os.path.realpath(str(root)), "docs"),)


def _under(real, bases):
    return any(real == b or real.startswith(b + os.sep) for b in bases)


def ticket_files(root, tdir):
    """Sorted Paths of the `T-*.md` files under `tdir` (enumeration rule above)."""
    bases = _docs_bases(root)
    out = []
    seen = set()
    stack = [str(tdir)]
    while stack:
        d = stack.pop()
        try:
            real_d = os.path.realpath(d)
            if not _under(real_d, bases) or real_d in seen:
                continue
            seen.add(real_d)
            entries = list(os.scandir(d))
        except OSError:
            continue
        for e in entries:
            try:
                if e.is_symlink():
                    real = os.path.realpath(e.path)
                    if not _under(real, bases) or not os.path.exists(real):
                        continue
                    is_dir, is_file = os.path.isdir(real), os.path.isfile(real)
                else:
                    is_dir, is_file = e.is_dir(follow_symlinks=False), e.is_file(follow_symlinks=False)
            except OSError:
                continue
            if is_dir:
                stack.append(e.path)
            elif is_file and e.name.startswith("T-") and e.name.endswith(".md"):
                out.append(Path(e.path))
    return sorted(out)


def scan_tickets(root):
    """Yield (dict, path, problems[]) per ticket md. Enum violations reported, row still listed.

    Scalar fields are str-or-None by the time they leave here (T-550): the index
    write, and every check reading these rows, gets one shape contract instead of
    whatever the md happened to hold."""
    # T-1104: product layout → every `docs/<p>/tickets/` plus the shared backlog;
    # a non-first product's row carries `<p>/<version>` (⑧ A: prefix only
    # outside its own folder). Legacy → `docs/tickets/` as before.
    homes = product_docs_dirs(root, "tickets")
    first = homes[0][0]
    lines = set(project_line_names(root)) if first is None else set()
    for prod, tdir in homes:
        if tdir.is_dir():
            yield from _scan_ticket_dir(root, tdir, lines,
                                        prod if prod not in (None, first) else None)


def _scan_ticket_dir(root, tdir, lines, prefix):
    # `Path.relative_to` walks the parents per file (~40% of this scan on ~1300 tickets);
    # a prefix slice is the same string, `relative_to` stays as the fallback.
    root_prefix = str(root) + os.sep
    for p in ticket_files(root, tdir):
        fm, _ = parse_frontmatter(p)
        version = p.parent.name
        # An added line's ticket sits in `docs/tickets/<line>/<version>/` — its
        # row carries the line id `<line>/<version>` (T-951 = A).
        if lines and p.parent.parent.parent == tdir and p.parent.parent.name in lines:
            version = f"{p.parent.parent.name}/{version}"
        if prefix:
            version = f"{prefix}/{version}"
        problems = []
        f = _index_fields(fm, TICKET_INDEX_FIELDS, problems)
        deps, deps_shape = index_list(fm.get("deps"))
        if deps_shape:
            problems.append(f"deps: {deps_shape} value is not a list or a ticket id — "
                            f"dropped (write `deps: [T-500, T-501]`, or `deps: T-500`)")
        # `id` keys the row, so it falls back to the filename the way it always has
        # — the dropped shape is already reported above, and a NULL primary key
        # would cost the row its identity on top of its value.
        # T-1104 (T-1102 = A): a shared ticket lives in the shipping product's
        # version dir and names the other product(s) in `also:`.
        also, also_shape = index_list(fm.get("also"))
        if also_shape:
            problems.append(f"also: {also_shape} value is not a list or a product name — "
                            f"dropped (write `also: [other-product]`)")
        also = [str(a) for a in also if isinstance(a, str) and a]
        listed = {}
        for k in TICKET_LIST_FIELDS:
            if k not in fm:
                listed[k] = None
                continue
            vals, shape = index_list(fm.get(k))
            if shape:
                problems.append(f"{k}: {shape} value is not a list — dropped (write `{k}: [a, b]`)")
            listed[k] = [str(v) for v in vals if isinstance(v, str) and v]
        row = {"id": f["id"] or p.stem, "slug": f["slug"], "type": f["type"],
               "status": f["status"], "assignee": norm_assignee(f["assignee"]),
               "feature": f["feature"], "deps": deps, "also": also,
               "created": f["created"], "closed": f["closed"],
               "lane": f["lane"], "gate": f["gate"],
               "bundles": listed["bundles"], "carried": listed["carried"],
               "version": version, "path": (sp[len(root_prefix):] if (sp := str(p)).startswith(root_prefix) else str(p.relative_to(root)))}
        if row["type"] not in TICKET_TYPES:
            problems.append(f"type '{row['type']}' not in {'/'.join(TICKET_TYPES)}")
        if row["status"] not in TICKET_STATUS:
            problems.append(f"status '{row['status']}' not in {'/'.join(TICKET_STATUS)}")
        if row["id"] != p.stem:
            problems.append(f"frontmatter id {row['id']} != filename {p.stem}")
        yield row, p, problems


# T-1215: top-level `docs/` names the layout owns — a product folder never takes one
# (`docs/qa/` beside `docs/_shared/` read as a half-moved layout). KEEP the five
# `_product_dir_name` copies (statusline · hooks) in lockstep with this tuple.
PRODUCT_RESERVED_NAMES = ("prd", "tickets", "artifacts", "wiki", "features", "archive", "po", "designer", "developer", "qa")


def product_dir_name(slug):
    """A config `slug` as the `docs/<kebab>/` folder name (first product, T-1104):
    lower-case, runs of non-[a-z0-9] → one hyphen; a result that is not a legal
    product name (empty · `v<digit>…` · `backlog`) → `product`; a layout-reserved
    name (`PRODUCT_RESERVED_NAMES`) → `<name>-product`."""
    k = re.sub(r"[^a-z0-9]+", "-", str(slug or "").lower()).strip("-")
    if not LINE_NAME_RE.match(k):
        return "product"
    return f"{k}-product" if k in PRODUCT_RESERVED_NAMES else k


VERSION_ID_RE = re.compile(r"^v\d+(?:\.\d+){0,2}$", re.ASCII)


def is_version_path_id(v):
    """T-1082 — True for a value po-state may hand to a path: a version id
    (`v<N>[.<m>[.<p>]]`, matched whole — no trailing newline) or `backlog`."""
    return isinstance(v, str) and (v == "backlog" or VERSION_ID_RE.fullmatch(v) is not None)


# `(?![\d.])` rather than `\b`: after the greedy component run, a heading like
# `## v1.x` is not a version heading at all (with `\b` it read as `v1`).
PRD_VERSION_HEADING_RE = re.compile(r"^## (v\d+(?:\.\d+){0,2})(?![\d.])", re.ASCII)


LINE_NAME_RE = re.compile(r"^(?!v[0-9])(?!backlog\Z)[a-z0-9]+(?:-[a-z0-9]+)*\Z")


def _products_key(d):
    """The key a config / po-state dict keeps its per-product entries under:
    `products`, else the pre-v1.14 `lines` (T-1108 ⑦, read once and migrated)."""
    return "products" if "products" in d or "lines" not in d else "lines"


def _line_config_entries(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json") if root else None
    if not isinstance(cfg, dict):
        return None, None
    raw = cfg.get(_products_key(cfg))
    return cfg.get("slug"), (raw if isinstance(raw, list) else ([] if raw is None else raw))


def project_lines(root):
    """Added release lines in declaration order — config entries whose `name` is
    legal, unique and not the slug; `line_config_warnings` names the rest.
    [] = a single-line project."""
    slug, raw = _line_config_entries(root)
    out, seen = [], set()
    for e in (raw if isinstance(raw, list) else []):
        name = e.get("name") if isinstance(e, dict) else None
        if (isinstance(name, str) and LINE_NAME_RE.match(name) and name not in PRODUCT_RESERVED_NAMES
                and name not in seen and name != slug):
            seen.add(name)
            out.append(e)
    return out


def project_line_names(root):
    return [e["name"] for e in project_lines(root)]


def gate_lines(root):
    """Every line a gate runs over: the home product (None) first, then each added product."""
    return [None] + list(project_line_names(root))


def split_line_id(vid):
    """`ntf-archive/v1.2` → ("ntf-archive", "v1.2"); `v1.2` → (None, "v1.2")."""
    if isinstance(vid, str) and "/" in vid:
        line, _, rest = vid.partition("/")
        if LINE_NAME_RE.match(line):
            return line, rest
    return None, vid


def join_line_id(line, vid):
    return f"{line}/{vid}" if line else vid


def line_state(st, line=None):
    """(stage, version id, checks) of one line in po-state: the top-level fields
    for the first product (`line` None), `products.<product>` for an added one — whose
    version comes back prefixed `<line>/`."""
    if not isinstance(st, dict):
        return None, None, None
    src = st
    if line is not None:
        ls = st.get(_products_key(st))
        src = ls.get(line) if isinstance(ls, dict) else None
        if not isinstance(src, dict):
            return None, None, None
    v = src.get("version")
    v = v.strip() if isinstance(v, str) and v.strip() else None
    # T-1082: a malformed version is no version here (po_state_warnings names it).
    if v is not None and not is_version_path_id(v):
        v = None
    return src.get("stage"), (join_line_id(line, v) if v else None), src.get("checks")


def _line_st(st, line):
    """A po-state view of one line shaped like the top level (`version` bare),
    for the single-line readers that take `st`. The home line gets `st` itself."""
    if line is None:
        return st
    stage, vid, checks = line_state(st, line)
    return {"stage": stage, "version": split_line_id(vid)[1] if vid else None, "checks": checks}


def _prd_line_headings(text, lines):
    """[(line|None, version, line_no)] for every version heading: home `## v…`
    plus `## <line> v…` for each DECLARED added line, fenced blocks excluded."""
    if not lines:
        return [(None, v, ln) for v, ln in _prd_version_headings(text)]
    alt = "|".join(re.escape(x) for x in lines)
    rx = re.compile(rf"^## (?:({alt}) )?(v\d+(?:\.\d+){{0,2}})(?![\d.])", re.ASCII)
    out = []
    for i, line in _md_structural_lines(text):
        m = rx.match(line)
        if m:
            out.append((m.group(1), m.group(2), i))
    return out


def _version_id_canon(v):
    """Canonical comparable form of a version id — trailing zero components
    dropped, so `v1` ≡ `v1.0` ≡ `v1.0.0` (user decision above). None when `v`
    is not a version id.

    Tuple order over these canonical forms IS version order, so one function
    answers both questions the check asks (same round? / which round is
    newer?). Dropping trailing zeros can never invert an order: two ids compare
    equal only when one is the other padded with zeros, which is exactly the
    case this collapses; whenever one canonical tuple is a strict prefix of the
    other, the longer one ends in a non-zero component and is genuinely newer.

    Distinct from `_version_key`, which parses a release TAG (leading `v`
    optional, trailing text tolerated) and is the ordering basis for the tag
    and release-notes checks. Left untouched on purpose: padding semantics are
    a PRD-layout question, and changing a shared helper to answer it would move
    behavior in checks this ticket never measured."""
    m = VERSION_ID_RE.match((v or "").strip())
    if not m:
        return None
    parts = [int(x) for x in m.group(0)[1:].split(".")]
    while len(parts) > 1 and parts[-1] == 0:
        parts.pop()
    return tuple(parts)


def _md_structural_lines(text):
    """[(line_no, line)] 1-based, with fenced code blocks dropped.

    Markdown inside ``` … ``` is quoted text, not structure. Measured cost of
    ignoring that (2026-09-22): this project's own PRD sections quote shell, so
    a `# comment` in a ```sh block read as an H1 — and under the pre-T-657 rule
    a single H1 anywhere waived every other shape rule in the file. The same
    blindness would now invent a finding rather than hide one: a PRD section
    that quotes `## v1.2` in a fence would be reported as a closed section
    sitting in the wrong file."""
    out = []
    fence = None
    for i, line in enumerate(text.split("\n"), 1):
        m = re.match(r"^\s{0,3}(`{3,}|~{3,})", line)
        if m:
            tok = m.group(1)[0]
            if fence is None:
                fence = tok
                continue
            if tok == fence:
                fence = None
            continue
        if fence is None:
            out.append((i, line))
    return out


def _prd_version_headings(text):
    """[(version, line_no)] for every `## v<N>[.<m>…]` heading in `text`, 1-based,
    fenced blocks excluded."""
    out = []
    for i, line in _md_structural_lines(text):
        m = PRD_VERSION_HEADING_RE.match(line)
        if m:
            out.append((m.group(1), i))
    return out


def _prd_open_section(root, st, line=None):
    """(version_id_as_written, [(line_no, line), ...]) for the ONE open `## v`
    section's BODY (heading line excluded, next `## v` heading excluded),
    fenced blocks already dropped. Same "which section is open" resolution
    `prd_layout_warnings` / `version_set_from_disk` use — po-state.json's
    `version` when it names a heading actually in the file, the first `## v`
    heading as a weak fallback otherwise (matches `version_set_from_disk`'s
    posture: a missing/stale po-state should not blind every open-section
    check at once). (None, []) when PRD.md is unreadable or carries no `## v`
    heading at all — callers stay silent rather than inventing a section
    (T-657's own posture: `prd_layout_warnings` is the check that judges the
    tree shape itself)."""
    root = Path(root)
    product = line_product(root, line)
    prd_md = docs_path(root, "prd", product) / "PRD.md"
    try:
        text = prd_md.read_text(encoding="utf-8")
    except OSError:
        return None, []
    lines = _md_structural_lines(text)
    all_heads = _prd_line_headings(text, project_line_names(root))
    # T-1214: product layout = one PRD.md per product, its sections headed `## v…`;
    # legacy = one shared PRD.md, an added line's sections headed `## <line> v…`.
    own = (None, line) if product else (line,)
    heads = [(v, ln) for l, v, ln in all_heads if l in own]
    if not heads:
        return None, []
    st = _line_st(st, line)
    pv = st.get("version") if isinstance(st, dict) else None
    open_key = _version_id_canon(pv) if isinstance(pv, str) and pv.strip() else None
    chosen = next((h for h in heads if open_key is not None and _version_id_canon(h[0]) == open_key),
                  None)
    if chosen is None:
        if open_key is not None:
            return None, []  # po-state names a round PRD.md does not carry open
        chosen = heads[0]
    version, start_ln = chosen
    later = sorted(ln for _, _, ln in all_heads if ln > start_ln)
    end_ln = later[0] if later else None
    body = [(ln, line) for ln, line in lines
            if ln > start_ln and (end_ln is None or ln < end_ln)]
    return version, body


DISPATCH_STALE_HOURS = 4     # = the gate's STALE_H and the statusline's STALE_HOURS


DISPATCH_IDLE_MIN = 30       # = the gate's IDLE_MIN


DISPATCH_GRACE_S = 300       # = the gate's GRACE_S


def _dispatch_transcript(data):
    t = data.get("transcript")
    if isinstance(t, str) and t.startswith("/"):
        return t
    aid = data.get("agent_id")
    if not (isinstance(aid, str) and re.match(r"^[A-Za-z0-9_-]+$", aid)):
        return None
    cfg = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    hits = sorted(Path(cfg, "projects").glob(f"*/*/subagents/agent-{aid}.jsonl")) if Path(cfg, "projects").is_dir() else []
    return str(hits[0]) if hits else None


def _ts(v):
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def _worker_past_stop(data):
    """T-1387: True when the worker transcript has an `assistant` record at least
    one second past `stopped_at` (second-truncated, so the final turn's own
    second never counts). SubagentStop stamps `stopped_at` even when another
    SubagentStop hook (prdt-return-check.sh) BLOCKS that stop and the worker runs
    on with no new SubagentStart — measured 2026-11-03, d-v116-t1094-dev2. A
    later SubagentStop re-stamps (prdt-post-dispatch.sh marker_stop), so a worker
    that truly finished has no assistant record past its last stamp.
    Reads the transcript tail backwards, stopping at the first record older
    than the stop; an mtime before the threshold skips the read."""
    stop = _ts(data.get("stopped_at") or "")
    t = _dispatch_transcript(data)
    if stop is None or not t:
        return False
    limit = stop + 1
    try:
        if os.path.getmtime(t) < limit:
            return False
        size = os.path.getsize(t)
        with open(t, "rb") as f:
            span = 65536
            while True:
                start = max(0, size - span)
                f.seek(start)
                lines = f.read(size - start).split(b"\n")
                if start > 0:
                    lines = lines[1:]  # first piece may be a partial line
                for raw in reversed(lines):
                    if not raw.strip():
                        continue
                    try:
                        rec = json.loads(raw)
                    except Exception:
                        continue
                    ts = _ts(rec.get("timestamp")) if isinstance(rec, dict) and isinstance(rec.get("timestamp"), str) else None
                    if ts is None:
                        continue
                    if ts < stop:
                        return False
                    if rec.get("type") == "assistant" and ts >= limit:
                        return True
                if start == 0:
                    return False
                span *= 4
    except OSError:
        return False


def _dispatch_state(data, now):
    """The gate's verdict for one marker: `live` (counted) or why it is not."""
    if data.get("stopped_at") and not _worker_past_stop(data):
        return "stopped"
    try:
        since = datetime.strptime(data.get("since") or "", "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except Exception:
        return "no-since"
    age = (now - since).total_seconds()
    if age >= DISPATCH_STALE_HOURS * 3600:
        return f"stale (since > {DISPATCH_STALE_HOURS} h)"
    t = _dispatch_transcript(data)
    if not t or not os.path.isfile(t):
        return "live (starting, no transcript yet)" if age < DISPATCH_GRACE_S else "phantom (no worker transcript)"
    try:
        with open(t, "rb") as f:
            f.seek(max(0, os.path.getsize(t) - 4000))
            last = f.read().decode("utf-8", "replace").rstrip("\n").split("\n")[-1]
        idle = now.timestamp() - os.path.getmtime(t)
    except OSError:
        return "live (starting, no transcript yet)" if age < DISPATCH_GRACE_S else "phantom (transcript unreadable)"
    if '"model":"<synthetic>"' in last:
        return "phantom (harness ended the run: session limit / interrupt)"
    if idle > DISPATCH_IDLE_MIN * 60:
        return f"phantom (transcript idle {int(idle // 60)} min > {DISPATCH_IDLE_MIN})"
    return "live"


def _ticket_num_key(tid):
    m = re.search(r"(\d+)$", tid or "")
    return (int(m.group(1)) if m else math.inf, tid or "")


def _schedule_in_flight(root):
    """Ticket ids this project has a LIVE dispatch marker for — the dispatch
    gate's liveness rule (`_dispatch_state`, T-695), read-only."""
    d = prdt_home() / "run" / "dispatches"
    hits = {}  # ticket id -> persona of its live dispatch (T-1145: `working T-1 (developer)`)
    if not d.is_dir():
        return hits
    now = datetime.now(timezone.utc)
    here = Path(root).resolve()
    for f in sorted(d.glob("*.json")):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            pr = data.get("project_root")
            tid = data.get("ticket_id")
            if not (isinstance(pr, str) and isinstance(tid, str)) or Path(pr).resolve() != here:
                continue
        except Exception:
            continue
        if _dispatch_state(data, now).startswith("live"):
            hits.setdefault(tid, data.get("persona") if isinstance(data.get("persona"), str) else None)
    return hits


def schedule_inputs_key(root, in_flight):
    """T-1427: a digest of everything `compute_schedule` reads, cheap to take
    (stats, no file bodies): every ticket md and PRD md (path · mtime_ns · size),
    `.prdt/po-state.json` · `.prdt/config.json`, and the live dispatch set
    `in_flight` (it carries the time-based liveness). Same key → same schedule."""
    import hashlib
    root = Path(root)
    h = hashlib.sha256()

    def add(p):
        try:
            st = os.stat(p)
            h.update(("%s\0%d\0%d\n" % (p, st.st_mtime_ns, st.st_size)).encode("utf-8", "replace"))
        except OSError:
            h.update(("%s\0-\n" % p).encode("utf-8", "replace"))

    add(root / ".prdt" / "po-state.json")
    add(root / ".prdt" / "config.json")
    dirs = [d for _p, d in product_docs_dirs(root, "tickets")] + [d for _p, d in product_docs_dirs(root, "prd")]
    dirs.append(shared_docs_dir(root) / "prd")
    for base in dirs:
        for d, sub, files in os.walk(base):
            sub.sort()
            for fn in sorted(files):
                if fn.endswith(".md"):
                    add(os.path.join(d, fn))
    h.update(json.dumps(sorted((k, v or "") for k, v in in_flight.items())).encode("utf-8"))
    return h.hexdigest()[:32]


# T-1427 (T-1390 acceptance 3): a ready row whose work already left the worker —
# its track is merging into its base, or its latest dispatch is a QA that passed.
TRACK_LAND_LOCK = "prdt-track-land.lock"   # = prdt_cli TRACK_LOCK
TRACK_MERGE_ARGS_RE = re.compile(r"\btrack\s+(?:merge|land)\b(.*)")
TICKET_ARG_RE = re.compile(r"(?<![A-Za-z0-9-])(T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d{1,6})(?!\d)")


def _code_git_common_dir(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    d = cfg.get("code", {}).get("dir") if isinstance(cfg, dict) and isinstance(cfg.get("code"), dict) else None
    code = Path(root) / d.strip() if isinstance(d, str) and d.strip() and not os.path.isabs(d.strip()) \
        and ".." not in re.split(r"[/\\]+", d.strip()) else Path(root)
    g = code / ".git"
    if g.is_dir():
        return g
    try:   # a worktree checkout: `.git` is a file naming its gitdir, whose `commondir` names the shared one
        m = re.match(r"gitdir:\s*(.+)", g.read_text(encoding="utf-8").strip())
        gd = Path(m.group(1)) if m else None
        if gd is not None and not gd.is_absolute():
            gd = (code / gd).resolve()
        cd = (gd / "commondir").read_text(encoding="utf-8").strip() if gd is not None else ""
        return (gd / cd).resolve() if cd else gd
    except (OSError, AttributeError):
        return None


PROC_TABLE_ENV = "PRDT_TEST_PROC_TABLE"
# process_args' answer for a pid that is alive (os.kill succeeded) whose command line could not
# be read (`ps` timed out or failed). Callers count it as RUNNING: under load the real `ps`
# overruns its 2 s budget, and reading that as "not running" made the lane check block the PO
# while a merge or a dispatch wait was live (T-1373).
PROC_UNREADABLE = "\0unreadable"
# _merging_ticket's answer when the merge lock's pid is alive but its arguments are unreadable:
# a merge IS running, of an unknown ticket. Never a ticket id.
MERGING_UNKNOWN = "?"


def process_args(pid):
    """The command line of the live process `pid`; None = dead (or not ours); PROC_UNREADABLE =
    alive, command line unreadable. `PRDT_TEST_PROC_TABLE` names a file of `<pid> <args>` lines
    read INSTEAD of this machine's process table: a pid absent from it is dead, args `?` is
    unreadable. Tests set it (T-1373): a spawned `ps`, stub or real, overran its 2 s budget
    under load, so the answer moved with whatever else the machine was running."""
    if not isinstance(pid, int) or pid <= 0:
        return None
    table = os.environ.get(PROC_TABLE_ENV)
    if table:
        try:
            with open(table, encoding="utf-8") as f:
                for line in f:
                    p, _, args = line.rstrip("\n").partition(" ")
                    if p == str(pid):
                        return PROC_UNREADABLE if args == "?" else args
        except OSError:
            pass
        return None
    try:
        os.kill(pid, 0)
    except Exception:  # dead; PermissionError: another user's pid — not ours
        return None
    try:
        return subprocess.run(["ps", "-p", str(pid), "-o", "args="], capture_output=True, text=True,
                              timeout=2).stdout
    except Exception:
        return PROC_UNREADABLE


def _merging_ticket(root):
    """The ticket a live `prdt track merge` (or `land`) of this project's code repo
    is merging now — read from the merge lock's pid and that process's arguments —
    MERGING_UNKNOWN when that pid is alive but its arguments unreadable, or None."""
    gd = _code_git_common_dir(root)
    if gd is None:
        return None
    try:
        pid = int((gd / TRACK_LAND_LOCK).read_text(encoding="utf-8").split()[0])
    except Exception:
        return None
    args = process_args(pid)
    if args is None:
        return None
    if args == PROC_UNREADABLE:
        return MERGING_UNKNOWN
    m = TRACK_MERGE_ARGS_RE.search(args)
    t = TICKET_ARG_RE.search(m.group(1)) if m else None
    return t.group(1) if t else None


def _final_envelope(transcript):
    """The worker's last return envelope (dict) from its transcript tail, or None:
    the text of the last assistant record, or its SubagentHandback message."""
    try:
        size = os.path.getsize(transcript)
        with open(transcript, "rb") as f:
            f.seek(max(0, size - 262144))
            raw = f.read().decode("utf-8", "replace").split("\n")
    except OSError:
        return None
    for jl in reversed(raw):
        if '"assistant"' not in jl:
            continue
        try:
            rec = json.loads(jl)
        except Exception:
            continue
        if not (isinstance(rec, dict) and rec.get("type") == "assistant"):
            continue
        c = (rec.get("message") or {}).get("content") if isinstance(rec.get("message"), dict) else None
        if not isinstance(c, list):
            continue
        txt = "".join(b.get("text") or "" for b in c if isinstance(b, dict) and b.get("type") == "text")
        if not txt.strip():
            hb = [b for b in c if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") == "SubagentHandback"]
            txt = (hb[0].get("input") or {}).get("message") or "" if hb else ""
        if not txt.strip():
            continue
        try:
            env = json.loads(txt[txt.index("{"):txt.rindex("}") + 1])
        except Exception:
            return None
        return env if isinstance(env, dict) else None
    return None


def _qa_passed(env):
    """A QA envelope whose every `results[]` row is `pass` and that is not
    blocked, refused or waiting on information."""
    if not isinstance(env, dict) or any(env.get(k) for k in ("blocked", "refused", "needs_info")):
        return False
    rows = env.get("results")
    return isinstance(rows, list) and bool(rows) and all(
        isinstance(r, dict) and r.get("verdict") == "pass" for r in rows)


def open_track_tickets(root, ids, status=None):
    """T-1373: the ids among `ids` with an open track — a `prdt track open` worktree at
    `<project root>/tracks/<T-NNN>` (its `.git` a file, as git writes for a worktree) — whose
    ticket is `status: open`. The worktree stays from `open` until `prdt track merge` removes
    it (or `drop`), so it covers a ticket being worked, under QA, waiting for its merge, and
    merging. A worktree left behind by a done or dropped ticket is not a track (it would keep a
    lane silent with nothing running). `status` = {id: status}; None → the ticket files are read,
    only when some worktree exists."""
    base = Path(root) / "tracks"
    hits = {t for t in (ids or ()) if isinstance(t, str) and TICKET_ARG_RE.fullmatch(t)
            and (base / t / ".git").is_file()}
    if not hits:
        return hits
    if status is None:
        status = {t: row["status"] for t, (row, _p) in _schedule_tickets(root).items()}
    return {t for t in hits if status.get(t) == "open"}


def settled_tickets(root, ids):
    """T-1427: {ticket id: "merging" | "qa-passed"} among `ids` — a track merge of
    that ticket is running now, or the ticket's latest dispatch marker for this
    project is a finished `qa` dispatch whose return passed every row."""
    ids = set(ids or ())
    out = {}
    if not ids:
        return out
    m = _merging_ticket(root)
    if m in ids:
        out[m] = "merging"
    d = prdt_home() / "run" / "dispatches"
    latest = {}
    here = Path(root).resolve()
    try:
        files = sorted(d.glob("*.json"))
    except OSError:
        files = []
    for f in files:
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or data.get("ticket_id") not in ids or data.get("ticket_id") in out:
                continue
            pr = data.get("project_root")
            if not isinstance(pr, str) or Path(pr).resolve() != here:
                continue
        except Exception:
            continue
        since = _ts(data.get("since") or "") or 0
        tid = data["ticket_id"]
        if tid not in latest or since > latest[tid][0]:
            latest[tid] = (since, data)
    for tid, (_s, data) in latest.items():
        if data.get("persona") != "qa" or not data.get("stopped_at") or _worker_past_stop(data):
            continue
        t = _dispatch_transcript(data)
        if t and _qa_passed(_final_envelope(t)):
            out[tid] = "qa-passed"
    return out


def _schedule_tickets(root):
    """{id: (row, path)} over every ticket md — first file wins per id."""
    tickets = {}
    for row, p, _probs in scan_tickets(Path(root)):
        tickets.setdefault(row["id"], (row, p))
    return tickets


# ── T-1145 (v1.14 `lanes`): one lane per PRD 합격선 row ──────────────────────
# Design SoT: docs/artifacts/v1.14/lanes-design.html, rules R1–R3 + R6. The ONE
# lane computation: `prdt schedule` / `--json` render from it, the dispatch gate
# reads it, and the statusline (T-1147) and viewer home read `prdt schedule
# --json` `lanes` — nobody re-implements it. R1's gate-ticket rule is a Python
# twin of `findGateTicket` (packages/viewer/lib/home-graph.mjs); the parity
# test packages/core/test/scripts/prdt-lanes-gate-parity.test.ts pins the two.
LANE_GATE_PATH_RE = re.compile(r"`(docs/[^`\s]+)`")


# R11 (T-1184): the name is everything between `레인 ` and the first ` ·` — words included.
LANE_NAME_RE = re.compile(r"^레인\s+([^\s·].*?)\s*·")


# T-1544: a bundle record's `closed:` read as a day (YYYY-MM-DD) — else no date (`?`).
_GATE_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# R7/R11: the 자투리 lane's fixed name (statusline label `statusline.lane.besteffort`).
LANE_BESTEFFORT_NAME = "자투리"
# T-1513: the one lane of a version with no lane record and no PRD 합격선 row — every
# open+done ticket of the version (T-1608: also the bucket of a version with only a 자투리 record). `besteffort: true` (never a gate) + `default: true`.
LANE_DEFAULT_NAME = "기본"
# T-1608: with 2+ lanes a lane is named by its place — 레인1 레인2 … (no separate 기본 bucket).
LANE_NUMBER_PREFIX = "레인"


LANE_HEADING_RE = re.compile(r"^###\s+합격선(\s|$)")


def _closed_section_body(root, line, version):
    """T-1256: [(line_no, line)] of the PRD section of a CLOSED `version` (id as a
    ticket row carries it, `<line>/` prefix for an added line): the `## v…` section
    still in PRD.md, else the closed round file `prd/versions/[<line>/]<v>.md`
    (immutable, written at close). [] when neither exists."""
    root = Path(root)
    ln_, bare = split_line_id(version)
    line = line or ln_
    product = line_product(root, line)
    prd_dir = docs_path(root, "prd", product)
    key = _version_id_canon(bare)
    try:
        text = (prd_dir / "PRD.md").read_text(encoding="utf-8")
    except OSError:
        text = ""
    if text and key is not None:
        all_heads = _prd_line_headings(text, project_line_names(root))
        own = (None, line) if product else (line,)
        heads = [(v, ln) for l, v, ln in all_heads if l in own]
        chosen = next((h for h in heads if _version_id_canon(h[0]) == key), None)
        if chosen is not None:
            later = sorted(ln for _, _, ln in all_heads if ln > chosen[1])
            end_ln = later[0] if later else None
            return [(ln, t) for ln, t in _md_structural_lines(text)
                    if ln > chosen[1] and (end_ln is None or ln < end_ln)]
    vdir = prd_dir / "versions"
    if line and not product:
        vdir = vdir / line
    try:
        vtext = (vdir / f"{bare}.md").read_text(encoding="utf-8")
    except OSError:
        return []
    return _md_structural_lines(vtext)


def _lane_gate_rows(root, st, line, closed_version=None):
    """[(name, gate_path_or_None, named)] — one per 합격선 row of the open PRD
    section's `### 합격선` table, in table order (R1); `named` False = the
    A · B · C fallback (R11). `closed_version` (T-1256) reads that closed
    version's section instead of the open one."""
    if closed_version:
        body = _closed_section_body(root, line, closed_version)
    else:
        _v, body = _prd_open_section(root, st, line)
    rows, inside = [], False
    for _ln, text in body:
        if text.startswith("#"):
            inside = bool(LANE_HEADING_RE.match(text))
            continue
        if not inside or not text.lstrip().startswith("|"):
            continue
        cells = [c.strip() for c in text.strip().strip("|").split("|")]
        if len(cells) < 2 or cells[0].replace("**", "").strip() != "합격선":
            continue
        m = LANE_NAME_RE.match(cells[1].replace("**", "").strip())
        pm = LANE_GATE_PATH_RE.search(text)
        rows.append((m.group(1) if m else None, pm.group(1) if pm else None))
    return [(n or chr(65 + i), g, bool(n)) for i, (n, g) in enumerate(rows)]


def _lane_records(tickets, version):
    """[(name, gate_path_or_None, gate_ticket)] — T-1359 (design v1.16
    lane-records-design §1): this version's open+done tickets carrying a
    `lane:` frontmatter record, in ticket-number order. [] → the 합격선 table.
    `lane: 자투리` records (T-1514) are in this list too; `is_jatturi_record` tells them."""
    recs = [t for t, (r, _p) in tickets.items()
            if r["version"] == version and r["status"] in ("open", "done")
            and isinstance(r.get("lane"), str) and r["lane"].strip()]
    # T-1514: a record that is 자투리 under the rule is named 자투리, whatever its spelling
    return [(LANE_BESTEFFORT_NAME if is_jatturi_record(tickets[t][0]) else tickets[t][0]["lane"].strip(),
             (tickets[t][0].get("gate") or "").strip() or None, t)
            for t in sorted(recs, key=_ticket_num_key)]


# THE 자투리-RECORD JUDGE (T-1514, T-1518) — the ONE place a ticket is judged a 자투리 record.
# The statusline (statusline-prdt.sh) and the viewer (viewer/lib/collect.mjs) never re-implement it and
# never identify a ticket by its id: they take `work_ticket_paths` (the ticket FILES this module counts as
# work) and count a file only when its path is listed. Where python is absent the consumers cannot ask,
# so they exclude nothing (see each consumer).
#   1. The key is exactly `lane` (lowercase, column 0, `lane:`); `Lane:` is another key.
#   2. Duplicate `lane:` keys: the LAST one wins (an empty or list-valued last one = no record).
#   3. Value: NFC-normalize, drop every leading/trailing whitespace, control or format character
#      (Unicode categories Z*, Cc, Cf — NBSP, BOM, zero-width, U+001F ...), cut a trailing comment
#      (a `#` at the start or after such a character, to the end), drop again, drop every leading/
#      trailing quote char (`'` or `"`, matched or not), drop again.
#   4. The result equals 자투리 → the 자투리 record. Never a gate, never work: no schedule
#      row, no lane cell, no version total counts it, under any spelling that passes 1–4.
#   5. A value that holds 자투리 (ignoring Z*/Cc/Cf characters inside it) but is NOT the record by
#      1–4 is a gate lane named by that text; `prdt doctor` names it (`jatturi_lookalike_warnings`)
#      so a line meant as 자투리 is never silent.
def _lane_edge(c):
    return c in " \t" or unicodedata.category(c)[0] == "Z" or unicodedata.category(c) in ("Cc", "Cf")


def _lane_strip(v):
    i, j = 0, len(v)
    while i < j and _lane_edge(v[i]):
        i += 1
    while j > i and _lane_edge(v[j - 1]):
        j -= 1
    return v[i:j]


def jatturi_lane_value(v):
    """Rule step 3 of the 자투리-record judge: a `lane:` value's comparable text."""
    if not isinstance(v, str):
        return None
    v = _lane_strip(unicodedata.normalize("NFC", v))
    for k, c in enumerate(v):
        if c == "#" and (k == 0 or _lane_edge(v[k - 1])):
            v = _lane_strip(v[:k])
            break
    return _lane_strip(v.strip("'\""))


def is_jatturi_record(row):
    """T-1514 (T-1508 = C): a `lane: 자투리` ticket is the 자투리 lane record (rule above) —
    its `deps` are the tickets the user chose as 자투리."""
    lane = row.get("lane") if isinstance(row, dict) else None
    return jatturi_lane_value(lane) == LANE_BESTEFFORT_NAME


def is_lane_record(row):
    """T-1545 (T-1467 I3, design §4): a LANE record — a ticket carrying `bundles:` (the ordered ids of
    its bundle records) and no `lane:` value (a ticket with both is read as a bundle record; `prdt
    doctor` names it). It holds bundles, it is no work: never a schedule node, a lane member, the
    기본 or a total. Reads the scan row's `bundles`, never the `ticket_records` side table."""
    if not isinstance(row, dict) or not isinstance(row.get("bundles"), list):
        return False
    lane = row.get("lane")
    return not (isinstance(lane, str) and lane.strip())


def _is_work_row(r):
    return r["status"] in ("open", "done") and not is_jatturi_record(r) and not is_lane_record(r)


def work_ticket_paths(root):
    """T-1518: sorted root-relative paths (a scan_tickets row's `path`) of the ticket md files this module
    counts as work — the first file per id (`_schedule_tickets`), status open|done, not a 자투리 record,
    not a lane record (T-1545).
    The statusline and the viewer count a file iff its path is listed: they read no `id:` and no `lane:`,
    so a file whose id differs from its name, a missing or odd id, a BOM or a second file of one id are
    judged here once, as the schedule judges them."""
    return sorted(r["path"] for r, _p in _schedule_tickets(root).values() if _is_work_row(r))


def ticket_listing(root):
    """T-1561: the ONE ticket-file list the statusline and the viewer read (see THE TICKET-FILE
    ENUMERATION above) — every file `scan_tickets` found, in its order, as
    {path (root-relative), id, status, line (None = home | a line / non-first product name),
    bucket (the version dir name: `v1.17`, `backlog`), version (as a scan row carries it),
    work (bool: `work_ticket_paths` would list it)}. A second file of an id is listed too, work False."""
    out, first = [], set()
    for r, _p, _probs in scan_tickets(Path(root)):
        shadow = r["id"] in first
        first.add(r["id"])
        line, _, bucket = r["version"].rpartition("/")
        out.append({"path": r["path"], "id": r["id"], "status": r["status"], "line": line or None,
                    "bucket": bucket, "version": r["version"],
                    "work": (not shadow) and _is_work_row(r)})
    return out


def _lane_layout(tickets, version, records):
    """T-1545 (design §4): (`records` reordered, {gate id: (lane_no, lane_pos, lane_record id|None)}).
    This version's lane records in ticket-number order are lanes 1, 2 …; each lane's `bundles:` order
    is the bundle order. An id that is no bundle record of the version is skipped; a bundle in two
    lane records stays with the earlier lane; a bundle record in no lane record is a lane of its own
    after the last one (ticket-number order). No lane record → `records` unchanged, no layout."""
    lrecs = sorted((t for t, (r, _p) in tickets.items()
                    if r["version"] == version and r["status"] in ("open", "done") and is_lane_record(r)),
                   key=_ticket_num_key)
    if not lrecs or not records:
        return records, {}
    by_gate = {rec[2]: rec for rec in records}
    order, meta = [], {}
    for n, lid in enumerate(lrecs, 1):
        for b in tickets[lid][0]["bundles"]:
            if b in by_gate and b not in meta:
                meta[b] = (n, sum(1 for m in meta.values() if m[0] == n) + 1, lid)
                order.append(by_gate[b])
    n = len(lrecs)
    for rec in records:
        if rec[2] not in meta:
            n += 1
            meta[rec[2]] = (n, 1, None)
            order.append(rec)
    return order, meta


def _lane_mark_current(lanes):
    """T-1545 (design §4, C1): per lane_no, `current` = the first unfinished bundle; a bundle after it
    keeps `ready` but its `next` is emptied until the bundle before it is done."""
    seen = set()
    for ln in lanes:
        n = ln.get("lane_no")
        if n is None:
            continue
        cur = n not in seen and not ln["finished"]
        if cur:
            seen.add(n)
        ln["current"] = cur
        if n in seen and not cur and not ln["finished"]:
            ln["next"], ln["next_owner"] = [], {}


def jatturi_lookalike_warnings(tickets):
    """T-1518: `lane:` values that contain 자투리 yet are not the record under the judge (a gate lane
    named by that text) — [(ticket id, value)]. The only way such a line surfaces, since the judge
    stays exact."""
    def squash(v):
        return "".join(c for c in unicodedata.normalize("NFC", v) if not _lane_edge(c))
    return [(t, r["lane"]) for t, (r, _p) in tickets.items()
            if isinstance(r.get("lane"), str) and LANE_BESTEFFORT_NAME in squash(r["lane"]) and not is_jatturi_record(r)]


def _lane_longest_ending_at(ids, preds):
    """{id: node count of the longest dep chain ending at it}, cycle-safe —
    twin of home-graph.mjs `longestEndingAt`."""
    memo, stack, idset = {}, set(), set(ids)

    def walk(i):
        if i in memo:
            return memo[i]
        if i in stack:
            return 0
        stack.add(i)
        n = 1
        for p_ in sorted((x for x in preds.get(i, []) if x in idset), key=_ticket_num_key):
            n = max(n, walk(p_) + 1)
        stack.discard(i)
        memo[i] = n
        return n
    for i in ids:
        walk(i)
    return memo


def _lane_find_gate_ticket(tickets, version, paths, bodies):
    """Twin of `findGateTicket`: among the current version's open+done tickets
    whose body names a gate path, the longest dep chain wins, then the higher number."""
    paths = [x for x in paths if x]
    if not paths:
        return None
    live = [t for t, (r, _p) in tickets.items() if r["status"] in ("open", "done") and r["version"] == version]
    hits = [t for t in live if any(g in bodies(t) for g in paths)]
    if not hits:
        return None
    memo = _lane_longest_ending_at(live, {t: tickets[t][0]["deps"] for t in live})
    return max(hits, key=lambda t: (memo.get(t, 0), _ticket_num_key(t)))


def _lane_fill(lane, ids, tickets, in_flight, pos):
    """R3 cells of one lane over its member `ids`: counts over this version's
    tickets, working, blockers, and the queue — `ready` in `prdt schedule`
    order (`pos`: id -> row position; R12), `next` = `ready` while nothing runs."""
    version = lane.pop("_version")
    ids = sorted(ids, key=_ticket_num_key)
    here = [t for t in ids if tickets[t][0]["version"] == version]
    lane["tickets"] = ids
    lane["total"] = len(here)
    lane["done"] = sum(1 for t in here if tickets[t][0]["status"] == "done")
    lane["finished"] = lane["total"] > 0 and lane["done"] == lane["total"]
    lane["working"] = [t for t in ids if t in in_flight]
    lane["working_owner"] = {t: in_flight[t] for t in lane["working"]}
    dep_open = dep_open_in(tickets)
    for t in ids:
        r = tickets[t][0]
        if r["status"] != "open":
            continue
        if r["type"] == "decision":
            lane["blockers"].append({"id": t, "kind": "decision"})
        elif waits_on_user_now(r["type"], r["assignee"], r["deps"], dep_open,
                               lambda r=r, p=tickets[t][1]: work_ticket_waits_on_options(r["type"], p)):
            # T-1583: the `req` rule — a user ticket (or T-1491 options fork) whose deps are still open is no blocker yet
            lane["blockers"].append({"id": t, "kind": "request"})

    def satisfied(d):
        return d not in tickets or tickets[d][0]["status"] in ("done", "dropped") or is_jatturi_record(tickets[d][0])
    # T-1158 = B: `ready` = R3's 다음 criteria, shown even while the lane has work running.
    # `next` stays the dispatch-gate-facing value (T-1147): only when nothing is running.
    # T-1657: `ready` is over this version's tickets, like the counts — a ticket carried to the next version is no `next` here.
    ready = [t for t in here if tickets[t][0]["status"] == "open"
             and tickets[t][0]["type"] != "decision" and tickets[t][0]["assignee"] != "user"
             and t not in in_flight and not work_ticket_waits_on_options(tickets[t][0]["type"], tickets[t][1]) and all(satisfied(d) for d in tickets[t][0]["deps"])]
    lane["ready"] = sorted(ready, key=lambda t: (pos.get(t, math.inf), _ticket_num_key(t)))
    lane["ready_owner"] = {t: tickets[t][0]["assignee"] for t in lane["ready"]}
    if not lane["working"]:
        lane["next"], lane["next_owner"] = list(lane["ready"]), dict(lane["ready_owner"])


def _lane_new(name, gpath, named, version, besteffort=False):
    return {"name": name, "gate_path": gpath, "gate_ticket": None, "linked": besteffort, "done": 0,
            "total": 0, "finished": False, "tickets": [], "working": [], "working_owner": {},
            "next": [], "next_owner": {}, "ready": [], "ready_owner": {}, "blockers": [], "warning": None,
            "unnamed": not named, "besteffort": besteffort, "_version": version}


def compute_lanes(root, tickets, st, line, version, in_flight, order=None, closed=False):
    """[lane dict] — one per lane record (T-1359: a gate ticket's `lane:`
    frontmatter, ticket-number order), or with no record in this version one
    per 합격선 row of the PRD table; then the 자투리 lane; [] when neither
    exists (R1–R3, R7–R12). `order` = ticket ids in `prdt schedule`
    row order (the lane queue order, R12); None → ticket-number order.
    {name, gate_path, gate_ticket, linked, done, total, finished, tickets,
    working, next, ready, blockers:[{id, kind: decision|request}], warning,
    unnamed, besteffort}. A ticket belongs to ONE lane: the earliest row whose
    gate ticket's deps closure holds it (R8). T-1514 (T-1508 = C): the `lane: 자투리`
    record's deps closure not held by a gate lane is the 자투리 lane (never a gate,
    the record ticket itself never counted); this version's open+done tickets in no
    lane are, with no gate lane, the 기본 lane (`besteffort` + `default`); with one they are 레인 미배정
    (`unassigned_tickets`, T-1608). T-1608 naming: `_name_lanes`."""
    records = _lane_records(tickets, version)
    jat = [r for r in records if is_jatturi_record(tickets[r[2]][0])]
    records = [r for r in records if not is_jatturi_record(tickets[r[2]][0])]
    records, layout = _lane_layout(tickets, version, records)
    rows = [(n, g, True) for n, g, _t in records] if records else _lane_gate_rows(root, st, line, version if closed else None)
    if not rows and not jat:
        if closed:
            return []
        # T-1513: no record, no 합격선 row — one 기본 over the version's open+done tickets
        every = [t for t, (r, _p) in tickets.items() if r["version"] == version and r["status"] in ("open", "done")
                 and not is_lane_record(r) and not _decision_orphan(t, tickets, version)]
        if not every:
            return []
        lane = _lane_new(LANE_DEFAULT_NAME, None, True, version, besteffort=True)
        lane["default"] = True
        _lane_fill(lane, every, tickets, in_flight, {t: i for i, t in enumerate(order or [])})
        return [lane]
    pos = {t: i for i, t in enumerate(order or [])}
    cache = {}

    def body(t):
        if t not in cache:
            cache[t] = parse_frontmatter(tickets[t][1])[1] or ""
        return cache[t]
    lanes, taken, claimed = [], set(), set()

    def link(lane, gate):
        """Mark `gate` as `lane`'s gate ticket; its deps closure not yet held by
        an earlier lane is the lane's members (R8)."""
        taken.add(gate)
        lane["gate_ticket"], lane["linked"] = gate, True
        seen, stack = set(), [gate]
        while stack:
            t = stack.pop()
            if t in seen or t not in tickets or tickets[t][0]["status"] == "dropped":
                continue
            seen.add(t)
            stack.extend(tickets[t][0]["deps"])
        members = [t for t in seen if t not in claimed and not is_jatturi_record(tickets[t][0])
                   and not is_lane_record(tickets[t][0])]
        claimed.update(seen)
        return members

    if records:
        # T-1359: the record IS the gate ticket — no body search, always linked.
        names = set()
        for name, gpath, gate in records:
            lane = _lane_new(name, gpath, True, version)
            lanes.append(lane)
            if name in names:
                lane["warning"] = f"lane {name}: another lane record of {version} already has this name"
            names.add(name)
            _lane_fill(lane, link(lane, gate), tickets, in_flight, pos)
            if gate in layout:
                lane["lane_no"], lane["lane_pos"], lane["lane_record"] = layout[gate]
            # T-1544 (T-1467 I2, design §1): a bundle record's `closed:` is that bundle's gate-met day.
            # The key exists only on bundle-record lanes; a missing or non-day value → None (`?` on output).
            day = str(tickets[gate][0].get("closed") or "").strip()
            lane["gate_closed"] = day if _GATE_DAY_RE.match(day) else None
        _lane_mark_current(lanes)
        rows = []
    for name, gpath, named in rows:
        lane = _lane_new(name, gpath, named, version)
        lanes.append(lane)
        members = []
        if gpath:
            alt = gpath
            try:
                alt = resolve_docs_ref(root, gpath, line_product(root, line)) or gpath
            except Exception:
                pass
            gate = _lane_find_gate_ticket(tickets, version, [gpath, alt], body)
            if gate is not None and gate in taken:
                lane["warning"] = (f"lane {name}: its gate path reaches {gate}, which an earlier lane already "
                                   f"holds — not linked")
            elif gate is not None:
                members = link(lane, gate)
        _lane_fill(lane, members, tickets, in_flight, pos)
    if jat:
        # T-1514: after every gate lane (a ticket a gate lane holds stays there, R8); two
        # records in one version → one 자투리 lane over both, a warning, `prdt doctor` names them.
        lane = _lane_new(LANE_BESTEFFORT_NAME, None, True, version, besteffort=True)
        members = []
        for _n, _g, rec in jat:
            members += link(lane, rec)
        lane["gate_ticket"] = None
        if len(jat) > 1:
            lane["warning"] = (f"lane {LANE_BESTEFFORT_NAME}: {len(jat)} 자투리 records in {version} "
                               f"({', '.join(r[2] for r in jat)}) — one lane over all of them")
        _lane_fill(lane, sorted(set(members), key=_ticket_num_key), tickets, in_flight, pos)
        lanes.append(lane)
    rest = [t for t, (r, _p) in tickets.items()
            if r["version"] == version and r["status"] in ("open", "done") and t not in claimed
            and not is_jatturi_record(r) and not is_lane_record(r) and not _decision_orphan(t, tickets, version)]
    if rest and not any(not x["besteffort"] for x in lanes):
        # T-1514: a version with only a 자투리 record: what it does not hold is the one 기본 lane.
        # T-1608: with a gate lane these are NOT a lane — `unassigned_tickets` names them (레인 미배정).
        lane = _lane_new(LANE_DEFAULT_NAME, None, True, version, besteffort=True)
        lane["default"] = True
        _lane_fill(lane, rest, tickets, in_flight, pos)
        # T-1608: 자투리 is always last — 기본 goes before it
        at = next((i for i, x in enumerate(lanes) if x["name"] == LANE_BESTEFFORT_NAME and not x.get("default")), len(lanes))
        lanes.insert(at, lane)
    _name_lanes(lanes)
    return lanes


def _decision_orphan(t, tickets, version):
    """T-1662: an open `type: decision` ticket no live ticket of this version names in `deps` — it
    waits on nobody's lane, so it is no lane work (the dec field shows it). One with a dependent
    is a lane member through that dependent's deps closure."""
    r = tickets[t][0]
    if r["type"] != "decision" or r["status"] != "open":
        return False
    return not any(t in o["deps"] for u, (o, _p) in tickets.items()
                   if u != t and o["version"] == version and o["status"] in ("open", "done"))


def _name_lanes(lanes):
    """T-1608: the user's lane naming rule. Gate lanes are counted by place (a lane record's bundles are
    ONE lane, `lane_no`; a bundle record or 합격선 row with no lane record is one lane each): 0–1 → 기본,
    2+ → 레인1 레인2 … Every gate lane gets `lane_name`; a lane with no `lane_no` takes it as `name`
    too (`record_name` keeps the record's own `lane:` text). A bundle of a lane record keeps its bundle
    `name`. The 자투리 lane and the default bucket keep their own names."""
    keys = []
    for ln in lanes:
        if ln["besteffort"]:
            continue
        k = ("n", ln["lane_no"]) if ln.get("lane_no") is not None else ("i", id(ln))
        if k not in keys:
            keys.append(k)
    for ln in lanes:
        if ln["besteffort"]:
            continue
        k = ("n", ln["lane_no"]) if ln.get("lane_no") is not None else ("i", id(ln))
        nm = LANE_DEFAULT_NAME if len(keys) <= 1 else f"{LANE_NUMBER_PREFIX}{keys.index(k) + 1}"
        ln["lane_name"] = nm
        if ln.get("lane_no") is None:
            ln["record_name"], ln["name"] = ln["name"], nm
            w = ln.get("warning")   # built before naming: `lane <record name>: …` — show the place name, keep the record's
            if isinstance(w, str) and w.startswith(f"lane {ln['record_name']}:"):
                ln["warning"] = f"lane {nm} ({ln['record_name']}):" + w[len(f"lane {ln['record_name']}:"):]


def unassigned_tickets(tickets, version, lanes):
    """T-1608: ids of this version's OPEN work tickets in no lane while a gate lane exists — the
    「레인 미배정」 warning (never counted into a lane; the 자투리 record's deps are placed). [] when
    no gate lane exists (the one 기본 lane holds everything)."""
    if not any(not x.get("besteffort") for x in lanes):
        return []
    held = {t for x in lanes for t in x["tickets"]}
    return sorted((t for t, (r, _p) in tickets.items()
                   if r["version"] == version and r["status"] == "open" and t not in held
                   and not is_jatturi_record(r) and not is_lane_record(r)
                   and not (r["type"] == "decision" and r["status"] == "open")), key=_ticket_num_key)


def lane_pick(root, tickets, st, line, version, hint_ids=()):
    """T-1734: what `prdt tickets new` offers for a new ticket of `version` → (choices, suggested,
    required). required = the version has a gate lane — the same condition under which
    `unassigned_tickets` names a ticket in no lane 레인 미배정 — and a record to write into.
    choices = [(record id, name)] — this version's `lane:` records (`_lane_records`, ticket-number
    order), 자투리 records named 자투리; a new id written into one record's `deps` is that lane's member
    (the same deps closure `compute_lanes` reads, no second record). suggested = the record id of the
    one lane every `hint_ids` id held by a lane sits in (`compute_lanes` membership; the 자투리 lane →
    its first record), None when they disagree or none is held."""
    records = _lane_records(tickets, version)
    choices = [(t, n) for n, _g, t in records]
    if not choices:
        return choices, None, False
    jat = [t for _n, _g, t in records if is_jatturi_record(tickets[t][0])]
    held = {}
    lanes = compute_lanes(root, tickets, st, line, version, {})
    for ln in lanes:
        rec = ln.get("gate_ticket") or (jat[0] if ln.get("besteffort") and not ln.get("default") and jat else None)
        if rec:
            for t in ln["tickets"]:
                held.setdefault(t, rec)
    hits = {held[t] for t in hint_ids or () if t in held}
    return choices, (hits.pop() if len(hits) == 1 else None), any(not x.get("besteffort") for x in lanes)


def lane_check_name(sched, lane, multi):
    """The name the idle-lane check (`hooks/prdt-lane-check.sh`) and `prdt lanes pause` give a lane
    of `sched` (one product's `compute_schedule` result); None for a lane never checked. A gate lane
    and the 자투리 lane (T-1607) keep their own name. T-1590: the 기본 lane — a product with no
    합격선 row — is checked only in a project of two or more products (`multi`), named
    `<product> <version> 기본`, so a pause names that product's version and `prdt lanes pause
    <product>` reaches it by first word; never in a single-product project."""
    if lane.get("default"):
        product, version = sched.get("product"), split_line_id(sched.get("version"))[1]
        return f"{product} {version} {LANE_DEFAULT_NAME}" if multi and product and version else None
    if lane.get("besteffort") and lane.get("name") != LANE_BESTEFFORT_NAME:
        return None
    return lane.get("name")


def real_lanes(lanes):
    """Lane mode needs at least one gate lane (T-1514). [] when every lane is besteffort — the
    default 기본 and/or the 자투리 lane (a version with no gate record and no 합격선 row keeps
    its rank list and the critical-path warning); else `lanes` whole (the 자투리 and 기본 rows
    beside gate lanes are lane rows)."""
    lanes = [x for x in (lanes or []) if isinstance(x, dict)]
    return [] if all(x.get("besteffort") is True for x in lanes) else lanes


def _mark_unassigned(out, tickets, version):
    """T-1608: `unassigned` (ids) only when non-empty — a version without one keeps its shape."""
    ids = unassigned_tickets(tickets, version, out["lanes"])
    if ids:
        out["unassigned"] = ids


def lanes_for(root, line=None, version=None):
    """[lane dict] of one product (`line` None = the home product) — the statusline's read.
    Same inputs `compute_schedule` hands `compute_lanes`, so `prdt schedule --json`'s `lanes`
    and this are one computation (T-1184: the schedule itself, so a lane queue has its order)."""
    if version:
        # T-1256: a CLOSED version's lanes as at close (viewer idle home) — gate-ticket `lane:`
        # records first, else its `### 합격선` table from PRD.md or `prd/versions/`. Nothing in
        # flight, no queue order. `version` None = the unchanged current-version read above.
        root = Path(root)
        st = read_json(root / ".prdt" / "po-state.json") or {}
        return compute_lanes(root, _schedule_tickets(root), st, line, version, set(), closed=True)
    return compute_schedule(Path(root), line=line)["lanes"]


# ── T-1184: the schedule rank order lives here too, so a lane's queue (R12) is
# `prdt schedule`'s order for every reader (statusline · viewer · CLI). Moved
# verbatim from `prdt` (T-772 critical path).
# Item-address key, shared by the H4 form (P1 #2) and `prd_item`'s dst half
# (E4) — design §2.4 "항목 주소": same regex as the feature vocab key.
PRD_ITEM_KEY_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
PRD_H4_RE = re.compile(r"^#### (.+)$")
# A ticket's src half: `prd_item: <version>#<key>` (T-663 §「항목 주소」).
PRD_ITEM_RE = re.compile(r"^((?:[a-z0-9]+(?:-[a-z0-9]+)*/)?v\d+(?:\.\d+){0,2})#([a-z0-9]+(?:-[a-z0-9]+)*)$", re.ASCII)


def _prd_h4_items(lines):
    """[(line_no, key_or_None, heading_content)] for every `#### ` line in
    `lines` ([(line_no, line), ...]). `key_or_None` is the parsed item key
    when the heading takes item-address form `#### <key> — <label>` (T-663
    §「항목 주소」: split on the FIRST ` — `, the left side read as the key,
    `^[a-z0-9]+(-[a-z0-9]+)*$`); None for any other `#### ` shape (a numbered
    `#### 1. …` heading, or no ` — ` separator at all) — P1 grades that as an
    address-less item, E4's key harvest just skips it."""
    out = []
    for ln, line in lines:
        m = PRD_H4_RE.match(line)
        if not m:
            continue
        content = m.group(1)
        key = None
        if " — " in content:
            head, _label = content.split(" — ", 1)
            if PRD_ITEM_KEY_RE.match(head):
                key = head
        out.append((ln, key, content))
    return out


def _resource_project_slug(root):
    if not root:
        return None
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    slug = cfg.get("slug")
    return slug if isinstance(slug, str) and slug else None


SCHEDULE_DISPATCHABLE = ("designer", "developer", "qa")


# T-1491 (T-1490 rule R2): an ask laying out alternatives during work keeps its options
# table in the work ticket's `## options` and the user's answer in a `### 확인` slice
# INSIDE that section (the request read-back under `## problem` is not the answer). A work
# ticket (design|impl|qa) holding a filled option row and no user quote in that slice waits on
# the user, so the ask stays in the "waiting on user" list. Quote shapes and the
# `### 확인` / `### confirm` label are the dispatch gate's own (prdt-dispatch-gate.sh).
# T-1832: that table no longer makes a work ticket wait (`work_ticket_waits_on_options`) — the ask is a
# decision ticket in its `deps` (T-1638); `ticket_body_waits_on_options` stays for prdt-question-check.sh.
WORK_TICKET_TYPES = ("design", "impl", "qa")
_OPT_H2_RE = re.compile(r"^##[ \t]+(options|대안)[ \t]*$", re.I)
_CONFIRM_H3_RE = re.compile(r"^###[ \t]+(확인|confirm)([ \t(:,./?-]|$)", re.I)
_TABLE_SEP_CELL_RE = re.compile(r"^:?-+:?$")
_QUOTE_RE = re.compile("\x01[^\x01\x02]*[^ \t\x01\x02][^\x01\x02]*\x02"
                       "|\x03[^\x03\x04]*[^ \t\x03\x04][^\x03\x04]*\x04")
_STARTED_QUOTE_RE = re.compile("\x01[^\x01\x02]*[^ \t\x01\x02][^\x01\x02]*\x02")


def _line_holds_user_quote(line):
    l = re.sub(r"`[^`]*`", " ", line)
    l = l.replace('*"', "\x01").replace('"*', "\x02").replace("\u201c", "\x01").replace("\u201d", "\x02")
    l = l.replace("\u300c", "\x03").replace("\u300d", "\x04")
    return bool(_QUOTE_RE.search(l))


def _line_holds_user_started_quote(line):
    """T-1653: the dispatch gate's user-started test — `*"…"*` or “…” only; a PO label in 「…」 alone
    is not one (prdt-dispatch-gate.sh T-1151 SCOPE). 「…」 still counts as an answer under `### 확인`."""
    l = re.sub(r"`[^`]*`", " ", line)
    l = l.replace('*"', "\x01").replace('"*', "\x02").replace("\u201c", "\x01").replace("\u201d", "\x02")
    return bool(_STARTED_QUOTE_RE.search(l))


_OPT_LINK_RE = re.compile(r"^\s*-\s+(T-\d+)\b")


def options_linked_ids(text):
    """T-1598: the ticket ids a work ticket's own `## options` names, one `- T-<n>` line each, in order
    (frontmatter and fences skipped) — the decision ticket(s) holding its ask (contracts/tickets.md)."""
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        text = text[end + 4:] if end >= 0 else text
    out, in_fence, in_options = [], False, False
    for ln in text.splitlines():
        if re.match(r"^[ \t]*(```|~~~)", ln):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if re.match(r"^##[ \t]", ln):
            in_options = bool(_OPT_H2_RE.match(ln.rstrip()))
            continue
        m = _OPT_LINK_RE.match(ln) if in_options else None
        if m and m.group(1) not in out:
            out.append(m.group(1))
    return out


def ticket_body_waits_on_options(text):
    """True when the ticket text has a filled option row under `## options` and no
    user quote inside that section's own `### 확인` / `### confirm` slice. The
    `## problem` → `### 확인` (the request read-back) is never read here (T-1491)."""
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        text = text[end + 4:] if end >= 0 else text
    in_fence = False
    in_options = False
    in_confirm = False
    seen_sep = False
    pending = None   # last table row, not yet known to be a header (a separator right after makes it one)
    filled = False
    quoted = False

    def flush():
        nonlocal pending, filled
        if pending is not None and seen_sep and any(pending):
            filled = True
        pending = None
    for ln in text.splitlines():
        if re.match(r"^[ \t]*(```|~~~)", ln):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if re.match(r"^##[ \t]", ln):
            flush()
            in_options = bool(_OPT_H2_RE.match(ln.rstrip()))
            in_confirm = False
            seen_sep = False
            continue
        if re.match(r"^###[ \t]", ln):
            flush()
            in_confirm = bool(_CONFIRM_H3_RE.match(ln))
            continue
        if ln.startswith("#"):
            continue
        if in_options and in_confirm and _line_holds_user_quote(ln):
            quoted = True
        if in_options and ln.lstrip().startswith("|"):
            cells = [c.strip() for c in ln.strip().strip("|").split("|")]
            if all(_TABLE_SEP_CELL_RE.match(c) for c in cells if c) and any(cells):
                pending = None   # the row above was a header
                seen_sep = True
                continue
            flush()
            pending = cells
        elif in_options:
            flush()
    flush()
    return filled and not quoted


# T-1653: a request read-back waits on the user too. A user-started design|impl ticket (a user quote
# in `## problem`, outside its `### 확인` slice — contracts/tickets.md) with no user quote under that
# `## problem` → `### 확인` / `### confirm` slice yet is waiting for the reply to the PO's read-back;
# the dispatch gate denies it until then. Quote shapes are the gate's: user-started = `*"…"*` or “…”
# (「…」 alone is a PO label), an answer under `### 확인` = any of the three. Fences are not read.
READBACK_TICKET_TYPES = ("design", "impl")


def _readback_prose(text):
    """The read-back wait's prose reading (T-1653 · T-1734): (asked, answered) — asked = a `*"…"*` / “…”
    user quote in `## problem` outside its `### 확인` / `### confirm` slice; answered = a user quote
    (「…」 too) under any `### 확인` / `### confirm` slice of the body."""
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        text = text[end + 4:] if end >= 0 else text
    in_fence = in_problem = in_confirm = False
    asked = answered = False
    for ln in text.splitlines():
        if re.match(r"^[ \t]*(```|~~~)", ln):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if re.match(r"^##[ \t]", ln):
            in_problem = bool(re.match(r"^##[ \t]+(problem|문제)[ \t]*$", ln.rstrip(), re.I))
            in_confirm = False
            continue
        if re.match(r"^###[ \t]", ln):
            in_confirm = bool(_CONFIRM_H3_RE.match(ln))
            continue
        if in_confirm and _line_holds_user_quote(ln):
            answered = True   # T-1734 (T-1460): a `### 확인` slice under any H2 answers the read-back
        elif in_problem and not in_confirm and _line_holds_user_started_quote(ln):
            asked = True
    return asked, answered


def ticket_body_waits_on_readback(text):
    """True when the ticket is user-started and its problem definition is not yet confirmed
    (`problem_frame`: frontmatter `started_by: user` · `problem_confirmed` first, T-1832); a key absent →
    the prose reading — a `*"…"*` / “…” user quote in `## problem` outside its `### 확인` / `### confirm`
    slice and no user quote (「…」 too) under any `### 확인` slice of the body (T-1734: one moved under
    `## options`, as T-1460's was, still answers)."""
    text = str(text or "")
    memo = []

    def prose():
        if not memo:
            memo.append(_readback_prose(text))
        return memo[0]
    fr = problem_frame(text, lambda t: prose()[0], lambda t: prose()[1])
    return fr["started"] and not fr["confirmed"]


# ── T-1832: the user-started frame, keys first ──────────────────────────────────────────────────
# contracts/tickets.md §The frame: a user-started design|impl ticket carries `started_by: user` and, once the
# user answered the PO's read-back, `problem_confirmed: <YYYY-MM-DD>`; a ticket without them → the
# `### 목적` / `### 확인` headings. ONE judgement for every reader — the dispatch gate (T-1151 frame check,
# rule-text check B), the read-back wait the schedule, lanes, `req` (prdt-user-prompt.sh · statusline) and
# `prdt tickets` read (`ticket_body_waits_on_readback`), JS twin `problemFrame` (packages/viewer/lib/home-graph.mjs).
# Each reader passes its own prose reading as the fallback, so a keyless ticket keeps the verdict it had
# (T-1831 `decision_answer` pattern).
_FRAME_DATE_RE = re.compile(r"\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z")


def is_calendar_date(v):
    """`v` is a real calendar day written YYYY-MM-DD in ASCII digits (2026-13-45 · 2026-02-30 · fullwidth
    digits → False). The value check for `problem_confirmed` · `answered` (fmt --check, keyed_confirmed)."""
    if not (isinstance(v, str) and _FRAME_DATE_RE.match(v)):
        return False
    try:
        datetime.strptime(v, "%Y-%m-%d")
    except ValueError:
        return False
    return True


def _fm_scalar(fm, key):
    v = fm.get(key) if isinstance(fm, dict) else None
    return v.strip().strip("'\"").strip() if isinstance(v, str) else ""


def problem_frame(text, prose_started, prose_confirmed):
    """→ {started, confirmed, keyed_started, keyed_confirmed} for one ticket `text` (frontmatter first).
    started = `started_by: user`; confirmed = `problem_confirmed` holding a real YYYY-MM-DD day. A key absent
    or not of that shape → `prose_started(text)` / `prose_confirmed(text)`, called only then."""
    fm, _body = parse_frontmatter_text(str(text or ""))
    ks = _fm_scalar(fm, "started_by") == "user"
    kc = is_calendar_date(_fm_scalar(fm, "problem_confirmed"))
    return {
        "started": True if ks else bool(prose_started(text)),
        "confirmed": True if kc else bool(prose_confirmed(text)),
        "keyed_started": ks,
        "keyed_confirmed": kc,
    }


_GATE_H2_RE = re.compile(r"^##[ \t]")
_GATE_H3_RE = re.compile(r"^###[ \t]")
_GATE_PROBLEM_RE = re.compile(r"^##[ \t]+(problem|문제)")
_GATE_WHY_RE = re.compile(r"^###[ \t]+(목적|why)([ \t(:,./?-]|$)")
_GATE_CONFIRM_RE = re.compile(r"^###[ \t]+(확인|confirm)([ \t(:,./?-]|$)")
_GATE_GO_RE = re.compile(r"바로[ \t]*진행|go-?ahead|just[ \t]*go")
_GATE_FM_RE = re.compile(r"^---[ \t]*$")


def _gate_type_value(ln):
    """T-1862: the value of a frontmatter `type:` line as the gate reads it — a trailing ` # comment` and
    one pair of surrounding quotes dropped (`type: "impl"` · `type: impl # c` = `type: impl`)."""
    v = re.sub(r"^type:[ \t]*", "", ln)
    v = re.sub(r"(^|[ \t])#.*$", "", v).strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
        v = v[1:-1].strip()
    return v


def _gate_frame_prose(text):
    """The dispatch gate's own prose reading (prdt-dispatch-gate.sh T-1151, the awk it replaced, line for
    line): {typ, sym, wq, cq, go}. typ = the frontmatter `type:` value; sym = a `*"…"*` / “…” user quote
    in `## problem`; wq / cq = any user quote (「…」 too) under a `### 목적` / `### 확인` slice of any H2;
    go = that `### 확인` heading marked `바로 진행` · `go-ahead` · `just go`. Fences and inline code unread."""
    fm = fence = 0
    inprob, kind, gok = False, "", False
    typ, sym, wq, cq, go = "", False, False, False, False
    for nr, ln in enumerate(str(text or "").replace("\r\n", "\n").split("\n"), 1):   # T-1862: CRLF = LF
        if nr == 1 and _GATE_FM_RE.match(ln):
            fm = 1
            continue
        if fm == 1:
            if _GATE_FM_RE.match(ln):
                fm = 2
            elif ln.startswith("type:"):
                typ = _gate_type_value(ln)
            continue
        if re.match(r"^[ \t]*(```|~~~)", ln):
            fence = not fence
            continue
        if fence:
            continue
        if _GATE_H2_RE.match(ln):
            inprob, kind = bool(_GATE_PROBLEM_RE.match(ln.lower())), ""
            continue
        if _GATE_H3_RE.match(ln):
            h, kind = ln.lower(), ""
            if _GATE_WHY_RE.match(h):
                kind = "why"
            elif _GATE_CONFIRM_RE.match(h):
                kind, gok = "confirm", bool(_GATE_GO_RE.search(h))
            continue
        if ln.startswith("#"):
            continue
        u = _line_holds_user_started_quote(ln)
        w = _line_holds_user_quote(ln)
        if u and inprob:
            sym = True
        if u or w:
            if kind == "why":
                wq = True
            elif kind == "confirm":
                cq = True
                go = go or gok
    return {"typ": typ, "sym": sym, "wq": wq, "cq": cq, "go": go}


def gate_keyed_confirmed(text, today=None, prose=None):
    """T-1862: `problem_confirmed` counts at the dispatch gate (T-1151 frame check · rule-text check B) only
    beside the user's own words — a non-empty user quote (「…」 too) under a `### 목적` / `### 확인` slice
    (`### 확인 (바로 진행)` is one) — and on a real day not after `today` (YYYY-MM-DD, default the local
    date). A date the PO wrote alone, or one in the future, is no confirmation. The quote is read strictly
    (`_gate_keyed_quote`); `prose` is accepted for callers' compatibility and not read."""
    fm, _body = parse_frontmatter_text(str(text or ""))
    v = _fm_scalar(fm, "problem_confirmed")
    if not is_calendar_date(v) or v > (today or datetime.now().strftime("%Y-%m-%d")):
        return False
    return _gate_keyed_quote(text)


# T-1862 (QA d-v119-t1862-qa1): the quote beside `problem_confirmed` is read strictly — one line under a
# heading is the whole of the user's confirmation there, so text that only looks like a quote does not count.
_GKQ_HEAD_RE = re.compile(r"^(목적|why|확인|confirm)([ \t]*[(（][^)）]*[)）])?$")
_GKQ_LIST_RE = re.compile(r"^[ \t]*([-*+]|[0-9]+[.)])[ \t]")
_GKQ_SPAN_RE = re.compile(r"(`+)(?:(?!\1).)+?\1")
_GKQ_QUOTE_RE = re.compile("\x01([^\x01\x02]*)\x02|\x03([^\x03\x04]*)\x04")
_GKQ_FILL_RE = re.compile(r"^[\s.\u2026\u00b7\u22ef]*$")
_GKQ_PAREN_RE = re.compile(r"^[(（\[［][^)）\]］]*[)）\]］]$")


def _gkq_real(q):
    """A quote body that is the user's words: not empty, not only `…` / `...` / `·`, not one parenthesised
    status such as `(확인 대기)`."""
    q = q.strip()
    return not _GKQ_FILL_RE.match(q) and not _GKQ_PAREN_RE.match(q)


def _gate_keyed_quote(text):
    """T-1862: True when a `### 목적` / `### 확인` slice inside `## problem` holds a real user quote
    (*"…"* · “…” · 「…」). The heading is exact — the name alone or with one parenthesised note
    (`### 확인 (바로 진행)`), never `### 확인 필요 없음` · `### why-not`; a deeper heading ends the slice.
    Not read: frontmatter, HTML comments, fenced and indented code blocks, code spans of any backtick count,
    placeholder quotes (`_gkq_real`). CRLF reads as LF."""
    t = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    _fm, body = parse_frontmatter_text(t) if t.startswith("---\n") else ({}, t)
    body = re.sub(r"<!--.*?(-->|\Z)", " ", body, flags=re.S)
    fence, inprob, slice_, prev_blank, in_list = None, False, False, True, False
    for ln in body.split("\n"):
        m = re.match(r"^[ ]{0,3}(`{3,}|~{3,})", ln)
        if fence is not None:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not ln.strip()[len(m.group(1)):].strip():
                fence = None
            prev_blank = False
            continue
        if m:
            fence = m.group(1)
            prev_blank = False
            continue
        if not ln.strip():
            prev_blank = True
            continue
        indented = re.match(r"^( {4}|[ ]{0,3}\t)", ln) is not None
        if indented and prev_blank and not in_list:
            continue   # indented code block (CommonMark: after a blank line, outside a list)
        was_blank, prev_blank = prev_blank, False
        h = re.match(r"^[ ]{0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$", ln)
        if h:
            in_list = False
            lvl, name = len(h.group(1)), h.group(2).strip().lower()
            if lvl <= 2:
                inprob, slice_ = lvl == 2 and bool(re.match(r"^(problem|문제)([ \t(:]|$)", name)), False
            elif lvl == 3:
                slice_ = inprob and bool(_GKQ_HEAD_RE.match(name))
            else:
                slice_ = False
            continue
        if _GKQ_LIST_RE.match(ln):
            in_list = True
        elif not (indented or not was_blank):
            in_list = False
        if not slice_:
            continue
        l = _GKQ_SPAN_RE.sub(" ", ln)
        l = l.replace('*"', "\x01").replace('"*', "\x02").replace("\u201c", "\x01").replace("\u201d", "\x02")
        l = l.replace("\u300c", "\x03").replace("\u300d", "\x04")
        for a, b in _GKQ_QUOTE_RE.findall(l):
            if _gkq_real(a or b):
                return True
    return False


def dispatch_frame_verdict(text):
    """The dispatch gate's T-1151 verdict over one ticket `text`: '' (pass) or what is missing — `purpose`
    · `confirm` · `both`. Binds a `type: design|impl` ticket that is user-started (`problem_frame`) and
    whose problem is not confirmed: `problem_confirmed` with a user quote beside it (`gate_keyed_confirmed`,
    T-1862), or the gate's prose reading (both quotes under `### 목적` and `### 확인`, or one under
    `### 확인 (바로 진행)`)."""
    p = _gate_frame_prose(text)
    if p["typ"] not in ("design", "impl"):
        return ""
    fr = problem_frame(text, lambda t: p["sym"], lambda t: False)
    if not fr["started"] or p["go"] or (p["wq"] and p["cq"]) or gate_keyed_confirmed(text, prose=p):
        return ""
    return "confirm" if p["wq"] else ("purpose" if p["cq"] else "both")


# T-1832: the fixed acceptance slot (contracts/tickets.md: one `- ` line = one item; a superseded line sits
# under `### 이전` / `### superseded`, which readers skip). `prdt dispatch ctx` → `[ctx].acceptance`.
_ACC_SUPERSEDED_H3_RE = re.compile(r"^###[ \t]+(이전|superseded)([ \t(:,./?-]|$)", re.I)


def acceptance_items(text):
    """The ticket's `## acceptance` items: each `- <text>` line of an H2 starting `acceptance`, in order,
    the lines under a `### 이전` / `### superseded` heading (up to the next `###` / `##`) left out."""
    acc, inside, old = [], False, False
    for ln in str(text or "").splitlines():
        if ln.startswith("## "):
            inside, old = ln[3:].strip().lower().startswith("acceptance"), False
            continue
        if inside and re.match(r"^###[ \t]", ln):
            old = bool(_ACC_SUPERSEDED_H3_RE.match(ln))
            continue
        if inside and not old and re.match(r"\A- \S", ln):
            acc.append(ln[2:].strip())
    return acc


_ACC_CASE_ID_RE = re.compile(r"(^|[^A-Za-z0-9_-])C-[0-9]{3,}($|[^A-Za-z0-9_])")


def acceptance_names_case(text):
    """A current `## acceptance` item (`acceptance_items`: `### 이전` / `### superseded` lines skipped) names a
    case-ledger id `C-NNN` — the dispatch gate's rule-text check D (T-1712 · T-1832)."""
    return any(_ACC_CASE_ID_RE.search(a) for a in acceptance_items(text))


def work_ticket_waits_on_options(ttype, path):
    """The schedule's read of one work ticket file: for design|impl, a request read-back awaiting the
    user's confirmation (`ticket_body_waits_on_readback`, T-1653; keys first, T-1832). An ask with options
    waits through `deps` on its open decision ticket (T-1638 · T-1832), never through an option table in
    the work ticket's own body — so `qa` never waits here."""
    if ttype not in READBACK_TICKET_TYPES:
        return False
    try:
        return ticket_body_waits_on_readback(read_ticket_text(path))
    except (OSError, UnicodeDecodeError):
        return False


# ── T-1583: THE "waiting on the user now" rule for a non-decision ticket ──────
# One rule for the lane `request` blocker (`_lane_fill`), the statusline `req`, the PO's per-turn
# `[prdt state] … req=` (prdt-user-prompt.sh) and — JS twin `waitsOnUserNow` in
# packages/viewer/lib/home-graph.mjs — the viewer 요청사항 list (`waitLists`). User-confirmed
# 2026-11-20: open · assignee user (or a T-1491 options fork) · not a decision · every dep closed.
# Parity: packages/core/test/scripts/req-waits-on-user-rule.test.ts.
_HEAD_DEP_RE = re.compile(r"T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+")


def ticket_head_deps(head):
    """`deps` ids of a ticket file's text (frontmatter first): inline list, bare id, or `- T-n` block —
    for the readers that hold raw text (statusline, per-turn hook), not a scan row."""
    fm = re.match(r"---\n(.*?)\n---", head, re.S)
    block = fm.group(1) if fm else head
    m = re.search(r"^deps:[ \t]*(.*(?:\n[ \t]+-[^\n]*)*)", block, re.M)
    return _HEAD_DEP_RE.findall(m.group(1)) if m else []


def dep_open_in(tickets):
    """`dep_open` over `_schedule_tickets` rows: the id is an open ticket in a version folder of any
    line (a backlog ticket never blocks — the statusline's and the viewer's reading)."""
    def dep_open(d):
        e = tickets.get(d)
        return e is not None and e[0]["status"] == "open" and e[0]["version"].rpartition("/")[2] != "backlog"
    return dep_open


_OUTCOME_H2_RE = re.compile(r"^##[ \t]+outcome[ \t]*$", re.I)


def _outcome_prose_answered(body):
    """T-1803 prose rule: `## outcome` holds a line that is not blank and not a bare `### key` heading."""
    in_outcome = False
    for ln in str(body or "").splitlines():
        if re.match(r"^##[ \t]", ln):
            in_outcome = bool(_OUTCOME_H2_RE.match(ln.rstrip()))
        elif in_outcome and ln.strip() and not re.match(r"^###[ \t]", ln):
            return True
    return False


# ── T-1831: THE decision-answer judgement (contracts/tickets.md §type: decision) ──────────────
# A decision's answer lives in frontmatter keys written by the closing write (`prdt tickets answer`):
# `answer: [<id>…]` · `answered: <YYYY-MM-DD>` · `answer_quote: "<reply verbatim>"`, plus
# `recommend: <id>` (at creation) and `reversed_by: <T-NNN>`. Every reader of "was it answered · what
# was picked · what did the user say" calls `decision_answer`; a key that is absent falls back to that
# reader's own prose reading (passed in), so a decision closed before the keys keeps today's verdict.
# JS twin: `decisionAnswer` (packages/viewer/lib/decision-answer.mjs); parity:
# packages/core/test/scripts/decision-answer-keys.test.ts.
DECISION_ANSWER_KEYS = ("answer", "answered", "answer_quote", "recommend", "reversed_by")
_FM_BLOCK_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---", re.S)


def _fm_quote_value(text, key):
    """The raw `key:` value of a frontmatter block, a double-quoted one unescaped JSON-style
    (`prdt tickets answer` writes `json.dumps`); None when the key is absent."""
    m = _FM_BLOCK_RE.match(str(text or ""))
    if not m:
        return None
    k = re.search(r"^%s:[ \t]*(.*?)[ \t]*$" % re.escape(key), m.group(1).replace("\r\n", "\n"), re.M)
    if not k:
        return None
    v = k.group(1)
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        inner = v[1:-1]
        if v[0] == '"' and "\\" in inner:
            try:
                return json.loads(v)
            except ValueError:
                return inner
        return inner
    return v


def _answer_ids(value):
    """`answer:` → list of option ids (`[B]` · `[A, B]` · `B` · `[]`); None when absent."""
    if value is None:
        return None
    if isinstance(value, list):
        return [str(x).strip() for x in value if str(x).strip()]
    s = str(value).strip()
    return [s] if s else []


def decision_answer(text, prose_quote=None, prose_picks=None, prose_reversed=None, prose_answered=None):
    """One decision ticket's answer, read from `text` (the whole file, frontmatter first).
    → {keyed, answered, picks, quote, date, recommend, reversed_by}. `keyed` = any of `answer` ·
    `answered` · `answer_quote` present. Each value comes from its key; an absent key → the caller's
    prose reading over the body (`prose_quote(body)` → str, `prose_picks(body)` → [id],
    `prose_reversed(body)` → str, `prose_answered(body)` → bool; default answered = T-1803 rule)."""
    fm, body = parse_frontmatter_text(str(text or ""))
    quote = _fm_quote_value(text, "answer_quote") if "answer_quote" in fm else None
    return decision_answer_fm(fm, body, quote, prose_quote, prose_picks, prose_reversed, prose_answered)


def decision_answer_fm(fm, body, quote=None, prose_quote=None, prose_picks=None, prose_reversed=None, prose_answered=None):
    """`decision_answer` over frontmatter already parsed (`fm` dict) and its body; `quote` = the raw-read
    `answer_quote` when the caller has the text, else the parsed value is used."""
    fm = fm if isinstance(fm, dict) else {}
    if quote is None and "answer_quote" in fm:
        quote = str(fm.get("answer_quote") or "")
    picks = _answer_ids(fm.get("answer")) if "answer" in fm else None
    date = str(fm.get("answered") or "").strip() if "answered" in fm else None
    keyed = picks is not None or quote is not None or date is not None
    if keyed:
        answered = bool(date) or bool(quote) or bool(picks)
    else:
        answered = bool(prose_answered(body)) if prose_answered else _outcome_prose_answered(body)
    rev = str(fm.get("reversed_by") or "").strip() if "reversed_by" in fm else None
    return {
        "keyed": keyed,
        "answered": answered,
        "picks": picks if picks is not None else list(prose_picks(body) or []) if prose_picks else [],
        "quote": quote if quote is not None else (prose_quote(body) or "") if prose_quote else "",
        "date": date or "",
        "recommend": str(fm.get("recommend") or "").strip(),
        "reversed_by": rev if rev is not None else (prose_reversed(body) or "") if prose_reversed else "",
    }


def decision_answered(text):
    """T-1803: True when a decision ticket holds the user's answer — its answer keys (T-1831,
    `decision_answer`), else any `## outcome` line that is not blank and not a bare `### key` scaffold
    heading. The ticket stays `open` for the PO to apply it (ticket moment rule); it no longer waits on
    the user, so `dec` never counts it. JS twin: `decisionAnswered` (packages/viewer/lib/home-graph.mjs)."""
    return decision_answer(text)["answered"]


def decision_path_answered(path):
    """`decision_answered` over a ticket file (whole file: the outcome sits past any head read); unreadable → not answered."""
    try:
        return decision_answered(read_ticket_text(path))
    except (OSError, UnicodeDecodeError):
        return False


# ── T-1836: a pending user choice written into a work ticket ──────────────────────────────────
# The 7th po/unticketed-question recurrence (story-studio T-STR-126 · 128): the PO left the user's
# choices only in work-ticket log lines (「No.5/No.6 forks pending 션님」), no open decision ticket
# carried them, so `dec` stayed empty. prdt-pending-choice-gate.sh refuses that write once; these
# functions are its judgement, shaped by decision T-1839 = B (wording alone failed QA d-v119-t1836-qa1
# both ways): a broad wording pre-filter (pc_prefilter_line, recall only — it never refuses by itself)
# picks the added lines worth asking about, and a small model (pc_judge, `claude -p --model haiku`, the
# prdt-question-check judge's call shape) decides which of them leave a user choice pending that no open
# decision ticket of the version carries. Every unreadable input and every judge failure → no refusal.
_PC_TICKET_ID_RE = re.compile(r"(?<![A-Za-z0-9-])(T-(?:[A-Z]{1,8}-)?\d{1,6})(?![\d.]*\d)")
# Recall over precision: any word near waiting, choosing, deciding or asking. Korean is matched with the
# spaces squeezed out (「선 택 대 기」), every line NFKC-folded first (「Ｐｅｎｄｉｎｇ」).
_PC_PRE_EN_RE = re.compile(
    r"\bpending\b|\bawait|\bwait(?:s|ing)?\b|\bopen\s*(?:questions?|q|items?)?\s*:|\bdecid|\bdecision|\bchoice|\bchoos"
    r"|\bpick|\boptions?\b|\bforks?\b|\bcall\b|\bvs\b|\bconfirm|\bapprov|\bsign-?off|\btbd\b|\bask(?:s|ed|ing)?\b", re.I)
_PC_PRE_AB_RE = re.compile(r"(?<![A-Za-z0-9])[A-Z0-9]\s*(?:/|\bor\b|\bvs\.?)\s*[A-Z0-9](?![A-Za-z0-9])")
_PC_PRE_KO_RE = re.compile(
    "대기|기다리|기다림|물어|물음|묻는|여쭘|여쭤|여쭙|미정|결정|선택|고를|고르|갈래|갈림|어느쪽|어느안|어느것"
    "|확인필요|확인요청|답필요|답대기|답을기다|보류|승인|컨펌|정해|정할|정하")
_PC_FENCE_RE = re.compile(r"^[ \t]*(```|~~~)")
_PC_TABLE_RULE_RE = re.compile(r"^\s*\|?\s*:?-{2,}")
# quote marks a user's words open and close with (T-1836's own 「*"…\n…"*」 problem line)
_PC_QUOTE_PAIRS = {'*"': '"*', "\u201c": "\u201d", "\u300c": "\u300d"}
_PC_QUOTE_MARK_RE = re.compile('\\*"|"\\*|[\u201c\u201d\u300c\u300d]')


# T-1836 dev4 (QA d-v119-t1836-qa2: the word list above let 10/24 new pending lines by): a second door by
# SHAPE — the line names the user AND has the shape of a choice or a wait, whatever its verbs. The user =
# 사용자 · user · a word ending in 님 · this machine's register `address`. Choice shape = a question mark,
# a Korean 「-ㄹ지 / -ㄹ까」 ending (할지 · 갈지 · 나눌지 · 할까요), 둘 중 · 중 하나 · 택일, or · vs · either ·
# whether · 또는 · 아니면, A·B / 1안 · 2안. Wait shape = the user's word as the trigger (OK · sign · 판단 ·
# 의견 · 답 · 몫 · court · up to · say) or work held for it (until · once · hold · blocked · 전까지 · 오면 ·
# 주시면 · 떨어지면 · 재개 · 남음).
_PC_USER_RE = re.compile(r"사용자|(?<=[가-힣A-Za-z])님|\busers?\b(?![-_])", re.I)
_PC_SHAPE_EN_RE = re.compile(
    r"\?|\bor\b|\bvs\b|\bversus\b|\beither\b|\bwhether\b|\bwhich\b|(?<![A-Za-z0-9])[A-Z0-9]\s*[·/]\s*[A-Z0-9](?![A-Za-z0-9])"
    r"|\bok(?:ay)?\b|\bsign|\bcourt\b|\bup\s+to\b|\bblocked\b|\bhold|\bparked\b|\buntil\b|\btill\b|\bonce\b"
    r"|\bgo-?ahead\b|\bverdict\b|\bprefer|\bsay\b|\bsaid\b|\bfinal\b|\byet\b", re.I)
_PC_SHAPE_KO_RE = re.compile(
    "둘중|중하나|중에하나|택일|택1|양자택|또는|아니면|혹은|[0-9A-Z]안|오케이|판단|의견|답|몫|사인|허락|동의"
    "|전까지|오면|주시면|떨어지면|나면|되면|재개|착수|남음|남아|남겨|미결|아직")


def _pc_rl_ending(s):
    """A Korean 「-ㄹ지 / -ㄹ까」 ending: a syllable closed by ㄹ, then 지 or 까 (할지 · 갈지 · 나눌지 · 할까요)."""
    for k in range(len(s) - 1):
        o = ord(s[k]) - 0xAC00
        if 0 <= o < 11172 and o % 28 == 8 and s[k + 1] in "지까":
            return True
    return False


_PC_ADDRESS = []


def _pc_address():
    """This machine's register `address` (the name the PO calls the user), '' when unset or unreadable."""
    if not _PC_ADDRESS:
        val = ""
        try:
            for ln in (prdt_home() / "register").read_text(encoding="utf-8", errors="replace").splitlines():
                k, sep, v = ln.partition("=")
                if sep and k.strip() == "address":
                    val = unicodedata.normalize("NFKC", v.strip())
        except Exception:
            val = ""
        _PC_ADDRESS.append(val)
    return _PC_ADDRESS[0]


def pc_prefilter_line(line):
    """True when one ticket line holds any wording near a pending choice, or names the user in the shape of
    a choice or a wait — the gate's pre-filter. Never a verdict: a True line only goes to the judge."""
    s = unicodedata.normalize("NFKC", str(line or ""))
    if not s.strip():
        return False
    if _PC_PRE_EN_RE.search(s) or _PC_PRE_AB_RE.search(s):
        return True
    sq = re.sub(r"\s+", "", s)
    if _PC_PRE_KO_RE.search(sq):
        return True
    addr = _pc_address()
    if not (_PC_USER_RE.search(s) or (addr and addr.lower() in s.lower())):
        return False
    return bool(_PC_SHAPE_EN_RE.search(s) or _PC_SHAPE_KO_RE.search(sq) or _pc_rl_ending(sq))


_PC_LIST_ITEM_RE = re.compile(r"^[ \t]*(?:[-*+]|[0-9]+[.)])[ \t]")


def pc_body_lines(text):
    """(index, line, section heading) for the lines of a ticket text that can hold a status — frontmatter,
    fenced code, headings, blockquotes and table rules left out."""
    t = str(text or "")
    lines = t.split("\n")
    start = 0
    if lines and lines[0].strip() == "---":
        for k in range(1, len(lines)):
            if lines[k].strip() == "---":
                start = k + 1
                break
    out, in_fence, head, inq = [], False, "", None
    for i in range(start, len(lines)):
        ln = lines[i]
        if _PC_FENCE_RE.match(ln):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if inq is not None and (not ln.strip() or ln.lstrip().startswith("#") or _PC_LIST_ITEM_RE.match(ln)):
            inq = None   # a blank line · heading · list item ends a prose span: an unclosed quote never outlives it
        quoted = inq is not None   # the line starts inside a quote opened on a line above: quoted words
        for m in _PC_QUOTE_MARK_RE.finditer(ln):
            mk = m.group(0)
            if inq is None and mk in _PC_QUOTE_PAIRS:
                inq = _PC_QUOTE_PAIRS[mk]
            elif inq is not None and mk == inq:
                inq = None
        if quoted:
            continue
        st = ln.lstrip()
        if st.startswith("#"):
            head = st
            continue
        if not st or st.startswith(">") or _PC_TABLE_RULE_RE.match(st):
            continue
        out.append((i, ln, head))
    return out


# T-1836 dev3: the frame's `### 목적` (`### why`) · `### 확인` (`### confirm`) slots (contracts/tickets.md; the
# heading starts with the label, a note may follow — prdt-dispatch-gate.sh's match). A PO writes a slot
# not yet answered as one parenthesized placeholder (「- (확인 대기)」 · 「- (답 대기: 정리 자리)」): a slot,
# not a fork, so it never reaches the judge (PO decision). Any other line under those headings still does.
_PC_FRAME_SLOT_RE = re.compile(r"^###[ \t]+(?:목적|why|확인|confirm)(?:[ \t(:,./?-]|$)", re.I)
_PC_PAREN = {"(": ")", "\uff08": "\uff09"}


def pc_frame_placeholder(line, section):
    """True when `line` is a frame placeholder: under a `### 목적|why|확인|confirm` heading, and its whole
    content (a list bullet aside) is ONE parenthesized text — the opening parenthesis closes at the line's end."""
    if not _PC_FRAME_SLOT_RE.match(str(section or "").strip()):
        return False
    s = re.sub(r"^[-*+][ \t]+", "", unicodedata.normalize("NFC", str(line or "")).strip()).strip()
    if len(s) < 2 or s[0] not in _PC_PAREN or s[-1] != _PC_PAREN[s[0]]:
        return False
    depth = 0
    for k, ch in enumerate(s):
        if ch in "(\uff08":
            depth += 1
        elif ch in ")\uff09":
            depth -= 1
            if depth == 0 and k != len(s) - 1:
                return False   # 「(a) 또는 (b)」: closes before the end — not one placeholder
    return depth == 0


def pc_candidates(added, text_after):
    """The added lines the judge sees: [{"line", "section", "before"}] for each added line that passes
    pc_prefilter_line and sits in the ticket's body (per `text_after`, the ticket as the write leaves it,
    as far as known). `section` = its heading, `before` = the nonblank line above it — so a line inside a
    multi-line quote or under `## acceptance` reaches the judge with what it belongs to."""
    lines = str(text_after or "").split("\n")
    body = {ln: (i, head) for i, ln, head in reversed(pc_body_lines(text_after))}
    out, seen = [], set()
    for ln in added:
        ln = str(ln)
        if ln in seen or not pc_prefilter_line(ln):
            continue
        seen.add(ln)
        if ln in body:
            i, head = body[ln]
        elif not text_after:
            i, head = None, ""
            st = ln.lstrip()
            if st.startswith(("#", ">")):
                continue
        else:
            continue   # frontmatter, fence, heading, blockquote — or not found: nothing to say
        if pc_frame_placeholder(ln, head):
            continue
        before = ""
        if i is not None:
            for k in range(i - 1, -1, -1):
                if lines[k].strip():
                    before = lines[k].strip()
                    break
        out.append({"line": ln, "section": head, "before": before})
    return out


def open_decisions_in(vdir):
    """{id: (title, text)} of the open, unanswered `type: decision` tickets directly in one version folder;
    None when the folder or any ticket in it cannot be read (the gate then fails open)."""
    out = {}
    try:
        names = sorted(os.listdir(vdir))
    except OSError:
        return None
    for n in names:
        if not n.endswith(".md"):
            continue
        try:
            text = read_ticket_text(os.path.join(vdir, n))
        except (OSError, UnicodeDecodeError):
            return None
        fm, _ = parse_frontmatter_text(text)
        if fm.get("type") == "decision" and fm.get("status") == "open" and not decision_answered(text):
            out[str(fm.get("id") or n[:-3])] = (str(fm.get("title") or fm.get("slug") or ""), text)
    return out


def pc_uncarried(cands, decisions):
    """Drop each candidate whose own line names an open decision id — that line only (QA d-v119-t1836-qa1:
    an open decision naming the work ticket must not carry every other line of it)."""
    ids = set(decisions or {})
    return [c for c in cands if not set(_PC_TICKET_ID_RE.findall(c["line"])) & ids]


# ── Bash: the text a command writes into a ticket (never the command line itself) ──
_PC_TICKET_PATH_RE = re.compile(r"(?:\A|/)docs/(?:[^/]+/)*tickets/[^/]+/[^/]+\.md\Z")
_PC_TICKET_TOKEN_RE = re.compile(r"""[^\s'"<>|;&()=`]*T-(?:[A-Z]{1,8}-)?\d{1,6}\.md""")
_PC_HEREDOC_RE = re.compile(r"(?<!<)<<(-?)[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2")
_PC_SEP = {";", "&&", "||", "&", "\n", "(", ")", "|"}
_PC_SED_S_RE = re.compile(r"s(.)((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1")
_PC_SED_AIC_RE = re.compile(r"(?:^|[;\n])\s*(?:\d+|\$|/(?:\\.|[^/])*/)?\s*[aic]\\?\s*\n?(.+)")
_PC_DECISION_NEW_RE = re.compile(r"\bprdt\s+tickets\s+(?:new\b[^\n;&|]*--type[ =]decision|options\b)")


def _pc_unescape(s):
    return s.replace("\\n", "\n").replace("\\t", "\t")


def _pc_py_strings(code):
    """The string constants of a Python snippet (the text it could write); all its lines if unparsable."""
    import ast
    try:
        tree = ast.parse(code)
    except Exception:
        return code.split("\n")
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            out.extend(node.value.split("\n"))
    return out


def _pc_sed_text(script):
    out = []
    for m in _PC_SED_S_RE.finditer(script):
        out.extend(_pc_unescape(m.group(3)).split("\n"))
    if not out:
        for m in _PC_SED_AIC_RE.finditer(script):
            out.extend(_pc_unescape(m.group(1)).split("\n"))
    return out


def _pc_tokens(cmd):
    """shlex words and operators of a command, heredoc bodies cut out first: ([token], {placeholder: body}).
    None when the command does not tokenize."""
    import shlex
    lines, bodies, out = cmd.split("\n"), {}, []
    i = 0
    while i < len(lines):
        ln = lines[i]
        i += 1
        tags = list(_PC_HEREDOC_RE.finditer(ln))
        keys = []
        for m in tags:
            body = []
            while i < len(lines):
                b = lines[i]
                i += 1
                if (b.lstrip("\t") if m.group(1) else b) == m.group(3):
                    break
                body.append(b)
            keys.append("__PRDT_HD%d__" % len(bodies))
            bodies[keys[-1]] = "\n".join(body)
        for m, key in reversed(list(zip(tags, keys))):
            ln = ln[:m.start()] + " " + key + " " + ln[m.end():]
        out.append(ln)
    try:
        lx = shlex.shlex("\n".join(out), posix=True, punctuation_chars=";&|<>()\n")
        lx.whitespace = " \t\r"
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return None
    return toks, bodies


def _pc_stage_text(words, bodies):
    """The text one pipeline stage prints, as lines — None when unknown (a file copy, any other program)."""
    if not words:
        return None
    prog = os.path.basename(words[0])
    args = [w for w in words[1:] if w not in bodies]
    hd = [bodies[w] for w in words[1:] if w in bodies]
    if prog == "echo":
        e = False
        while args and re.fullmatch(r"-[neE]+", args[0]):
            e = e or "e" in args[0]
            args = args[1:]
        s = " ".join(args)
        return (_pc_unescape(s) if e else s).split("\n")
    if prog == "printf":
        args = [a for a in args if a != "--"]
        if not args:
            return None
        rest = args[1:]
        s = re.sub(r"%[sbd]", lambda m: rest.pop(0) if rest else "", args[0]) + " ".join(rest)
        return _pc_unescape(s).split("\n")
    if prog in ("cat", "tee") and hd:
        return "\n".join(hd).split("\n")
    if re.fullmatch(r"[gm]?awk", prog):   # its string literals and -v values: the text it can print
        out, k, prog_seen = [], 0, False
        while k < len(args):
            a = args[k]
            if a in ("-v", "-F") and k + 1 < len(args):
                if a == "-v":
                    out.extend(_pc_unescape(args[k + 1].partition("=")[2]).split("\n"))
                k += 2
                continue
            if a.startswith("-v") and "=" in a:
                out.extend(_pc_unescape(a[2:].partition("=")[2]).split("\n"))
            elif a == "-f":
                return None
            elif not a.startswith("-") and not prog_seen:
                prog_seen = True
                for lit in re.findall(r'"((?:\\.|[^"\\])*)"', a):
                    out.extend(_pc_unescape(lit.replace('\\"', '"')).split("\n"))
            k += 1
        return out
    if prog in ("sed", "gsed"):   # not in place: the text its script adds, printed to stdout
        script = [args[j + 1] for j, a in enumerate(args[:-1]) if re.fullmatch(r"-[a-zA-Z]*e", a)]
        script = script or [a for a in args if not a.startswith("-")][:1]
        return [x for s in script for x in _pc_sed_text(s)]
    if re.fullmatch(r"python[0-9.]*|node|ruby", prog):
        code = [args[args.index(f) + 1] for f in ("-c", "-e") if f in args[:-1]] + hd
        out = []
        for c in code:
            if prog.startswith("python"):
                out.extend(_pc_py_strings(c))
            else:
                for _q, lit in re.findall(r"""(['"`])((?:\\.|(?!\1).)*)\1""", c):
                    out.extend(_pc_unescape(lit).split("\n"))
        return out
    return None


def bash_ticket_writes(cmd, cwd):
    """[(ticket path, [written lines])] for each ticket file a Bash command writes, with the text it writes
    there: echo · printf · heredoc · awk (its string literals and -v values) · sed into `>`/`>>`/`tee`, or into a
    file the command then `mv`s / `cp`s onto the ticket; `sed -i`/`perl -i` replacement or a/i/c text; a
    python/node/ruby snippet's string literals when it names the ticket. Lines the ticket already holds are
    the gate's to drop (text written = the new file minus the old). A command reading a ticket
    (grep · wc · cat to elsewhere) writes nothing; a sed deletion writes no text. A command that also opens
    a decision ticket (`prdt tickets new --type decision` · `prdt tickets options`) → []. Unparsable → [].
    Accepted gaps: a target the command does not spell (`$d/T-1.md`, globs), a copy from another file."""
    if not isinstance(cmd, str) or _PC_DECISION_NEW_RE.search(cmd):
        return []
    got = _pc_tokens(cmd)
    if got is None:
        return []
    toks, bodies = got
    bases = [cwd]
    for k, t in enumerate(toks[:-1]):
        if t == "cd" and (k == 0 or toks[k - 1] in _PC_SEP) and "$" not in toks[k + 1] and not toks[k + 1].startswith("~"):
            bases.append(os.path.normpath(os.path.join(cwd, toks[k + 1])))

    def ticket(tok):
        if not isinstance(tok, str) or not _PC_TICKET_TOKEN_RE.fullmatch(tok):
            return None
        for b in bases:
            p = os.path.normpath(tok if tok.startswith("/") else os.path.join(b, tok))
            if _PC_TICKET_PATH_RE.search(p) and (os.path.isfile(p) or os.path.isdir(os.path.dirname(p))):
                return p
        return None

    # pipelines → stages → words (redirect targets pulled out)
    pipes, cur_pipe, cur = [], [], []
    for t in toks + [";"]:
        if t in _PC_SEP and t != "|":
            if cur:
                cur_pipe.append(cur)
            if cur_pipe:
                pipes.append(cur_pipe)
            cur_pipe, cur = [], []
        elif t == "|":
            cur_pipe.append(cur)
            cur = []
        else:
            cur.append(t)
    out = {}
    staged = {}   # a non-ticket file this command writes → the text written (`awk … > tmp && mv tmp T-1.md`)
    for pipe in pipes:
        prev_text = None
        for words in pipe:
            plain, redir = [], []
            k = 0
            while k < len(words):
                w = words[k]
                if w in (">", ">>", ">|", "&>", "&>>") and k + 1 < len(words):
                    redir.append((words[k + 1], w.endswith(">>")))
                    k += 2
                    continue
                if w == "1" and k + 2 < len(words) and words[k + 1] in (">", ">>"):
                    redir.append((words[k + 2], words[k + 1] == ">>"))   # 1>file · 1>>file: stdout, the text
                    k += 3
                    continue
                if re.fullmatch(r"\d", w) and k + 1 < len(words) and words[k + 1] in (">", ">>"):
                    k += 3   # 2>file: stderr, never the text
                    continue
                plain.append(w)
                k += 1
            text = _pc_stage_text(plain, bodies)
            prog = os.path.basename(plain[0]) if plain else ""
            targets, wtext = [], text
            for r, app in redir:
                p = ticket(r)
                if p:
                    targets.append(p)
                elif text:
                    staged[r] = (staged.get(r, []) if app else []) + list(text)
            if prog in ("mv", "cp"):
                files = [a for a in plain[1:] if not a.startswith("-")]
                p = ticket(files[-1]) if len(files) == 2 else None
                if p and files[0] in staged:
                    targets.append(p)
                    wtext = staged[files[0]]
            elif prog == "tee":
                targets += [p for p in (ticket(a) for a in plain[1:]) if p]
                wtext = text if text is not None else prev_text
            elif prog in ("sed", "perl", "gsed") and any(re.fullmatch(r"-[a-zA-Z]*i\S*|--in-place\S*", a) for a in plain[1:]):
                files = [p for p in (ticket(a) for a in plain[1:]) if p]
                script = []
                rest = plain[1:]
                for j, a in enumerate(rest):
                    if a in ("-e", "-pe", "-ne", "-ie") or re.fullmatch(r"-[a-zA-Z]*e", a):
                        if j + 1 < len(rest):
                            script.append(rest[j + 1])
                if not script:
                    script = [a for a in rest if a and not a.startswith("-") and not ticket(a)][:1]
                targets += files
                wtext = [x for s in script for x in _pc_sed_text(s)]
            elif re.fullmatch(r"python[0-9.]*|node|ruby", prog):
                code = " ".join(plain[1:]) + "\n" + "\n".join(bodies[w] for w in plain[1:] if w in bodies)
                targets += [p for p in (ticket(t) for t in _PC_TICKET_TOKEN_RE.findall(code)) if p]
            for p in targets:
                if wtext:
                    out.setdefault(p, [])
                    out[p] += [x for x in wtext if x not in out[p]]
            prev_text = text
    return list(out.items())


# ── the judge ──
PC_JUDGE_MODEL = "haiku"
PC_JUDGE_TIMEOUT_S = 5
# Lines per judge call; the calls of one write run side by side, at most PC_JUDGE_CALLS of them (a bigger write
# gets bigger chunks). Measured T-1521 whole-ticket Write, 66 lines (dev3): one call 19.5 s, 12-line chunks
# 11.7 s, 6-line chunks 6.5 s, 4-line 8.4 s — the haiku thinks longest on the few lines that look pending, so
# the cap still cuts the slowest chunk; the answered chunks count.
PC_JUDGE_CHUNK = 6
PC_JUDGE_CALLS = 12
PC_JUDGE_SCHEMA = '{"type":"object","properties":{"pending":{"type":"array","items":{"type":"integer"}}},"required":["pending"]}'
# Model-facing text for the separate `claude -p` call only, never injected into any persona's input.
PC_JUDGE_PROMPT = (
    "An AI product owner (PO) works for one person, the user (often written as a name + 님, e.g. 션님, or 'user'). "
    "The PO is about to write lines into one of its work tickets. Each line comes as `N| text`, with the ticket "
    "section it sits under and the line just above it.\n"
    "`pending` = numbers of lines that, as the ticket's CURRENT state, record that the work now waits on THE USER "
    "to choose, pick between options, decide, or approve a draft, wording, table or plan — whatever the words. "
    "A short status item such as 「확인 대기 중: <topic>」, 'pending: <topic>' or 'pending <user>: <items>' with no "
    "other party named counts: it waits on the user.\n"
    "Not pending:\n"
    "- the choice is already made, answered, ended, or none is waiting (negation, 'no forks pending', 대기 0, 없음, 끝남, 고름);\n"
    "- someone other than the user is waited on or decides: QA, a developer, designer, CI, a tool, the PO itself — "
    "also when the section heading names that party as the one who decides (「PO 판단」, 'PO decides');\n"
    "- a yes/no on whether or when to install, merge, deploy, push or run something;\n"
    "- asking the user to look at, try or check a screen and report back; a read-back of the user's words;\n"
    "- a line describing a rule, spec, acceptance criterion, test result, product feature, problem report or past event;\n"
    "- quoted words (what someone said or wrote), a line continuing a quote opened on the line above, examples;\n"
    "- a choice an open decision ticket listed below already asks: only when the line names the SAME subject as "
    "that decision's title. A line naming no subject, or another subject, is not carried by it; shared option "
    "labels (A/B, 1안/2안) alone never make it the same subject.\n"
    "`pending` = [] when none."
)


def pc_judge_input(cands, decisions, ticket_id=""):
    out = ["Work ticket: %s" % (ticket_id or "(unknown)"), "Open decision tickets in this version:"]
    if decisions:
        for k, (title, _t) in sorted(decisions.items()):
            out.append("- %s: %s" % (k, title))
    else:
        out.append("- none")
    out += ["", "Lines:"]
    for n, c in enumerate(cands, 1):
        out.append("%d| %s" % (n, c["line"].strip()))
        out.append("   (section: %s; line above: %s)" % (c.get("section") or "-", (c.get("before") or "-")[:300]))
    return "\n".join(out)


def pc_judge(cands, decisions, ticket_id="", timeout=PC_JUDGE_TIMEOUT_S, cli=None, chunk=PC_JUDGE_CHUNK, why=None):
    """(0-based indexes of `cands` the model judges pending, summed cost in USD or None); None when the judge
    cannot answer at all — no `claude` on PATH, or no chunk answered (timeout, non-zero exit, error result
    such as no credentials, unreadable answer). The lines go out in chunks of `chunk`, every chunk its own
    call, all started at once under the one `timeout` (T-1836 dev3: a 66-line whole-ticket Write in one call
    passed the 5 s cap and went unchecked); a chunk not answered by then is killed and its lines pass, the
    answered chunks still count. Runs from an empty dir with no settings, tools, MCP, session record or
    cmux hooks. `why`, a list, gets one reason class appended when the result is None (T-1862):
    no-claude · timeout · error (non-zero exit, error result, a crash) · unreadable (answer not the schema)."""
    import shutil, tempfile, threading, time
    if not cands:
        return [], None
    cli = cli or shutil.which("claude")
    if not cli:
        if isinstance(why, list):
            why.append("no-claude")
        return None
    deadline = time.monotonic() + max(0.0, float(timeout))
    cmd = [cli, "-p", "--model", PC_JUDGE_MODEL, "--setting-sources", "", "--tools", "", "--strict-mcp-config",
           "--no-session-persistence", "--disable-slash-commands", "--output-format", "json",
           "--json-schema", PC_JUDGE_SCHEMA, "--system-prompt", PC_JUDGE_PROMPT]
    env = dict(os.environ, PRDT_QUESTION_CHECK="off", PRDT_PENDING_CHOICE="off", CMUX_CLAUDE_HOOKS_DISABLED="1")
    size = max(1, int(chunk or len(cands)), -(-len(cands) // PC_JUDGE_CALLS))
    parts = [cands[k:k + size] for k in range(0, len(cands), size)]
    results = [None] * len(parts)
    fails = [None] * len(parts)

    def one(j):
        part, proc, wd = parts[j], None, None
        try:
            wd = tempfile.mkdtemp(prefix="prdt-pc-judge-")
            # own process group: a timeout kills the CLI and anything it started, so no child holding the
            # pipe stretches the wait past the cap
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    text=True, env=env, cwd=wd, start_new_session=True)
            out, _ = proc.communicate(pc_judge_input(part, decisions, ticket_id),
                                      timeout=max(0.01, deadline - time.monotonic()))
            if proc.returncode != 0:
                fails[j] = "error"
                return
            fails[j] = "unreadable"
            d = json.loads(out)
            if not isinstance(d, dict):
                return
            if d.get("is_error"):
                fails[j] = "error"
                return
            nums = (d.get("structured_output") or {}).get("pending")
            if not isinstance(nums, list) or not all(isinstance(n, int) and not isinstance(n, bool) for n in nums):
                return
            fails[j] = None
            cost = d.get("total_cost_usd")
            base = j * size
            results[j] = ({base + n - 1 for n in nums if 1 <= n <= len(part)},
                          cost if isinstance(cost, (int, float)) else None)
        except Exception as e:
            fails[j] = "timeout" if isinstance(e, subprocess.TimeoutExpired) else (fails[j] or "error")
            if proc is not None and proc.poll() is None:
                try:
                    os.killpg(proc.pid, 9)
                    proc.wait(timeout=1)
                except Exception:
                    pass
        finally:
            if wd:
                shutil.rmtree(wd, ignore_errors=True)

    threads = [threading.Thread(target=one, args=(j,), daemon=True) for j in range(len(parts))]
    for t in threads:
        t.start()
    for t in threads:
        t.join(max(0.0, deadline - time.monotonic()) + 2)
    got = [r for r in results if r is not None]
    if not got:
        if isinstance(why, list):   # a chunk still running past the join = the cap ran out
            why.append(next((f for f in fails if f), "timeout"))
        return None
    costs = [c for _, c in got if c is not None]
    return sorted(set().union(*(p for p, _ in got))), (sum(costs) if costs else None)


PC_JUDGE_FAIL_LOG = "pending-choice-judge.log"
PC_JUDGE_FAIL_LOG_MAX = 64 * 1024


def pc_judge_fail_log(reason, home=None):
    """T-1862: one line `<UTC ISO time> judge-fail <reason class>` appended to
    `$PRDT_HOME/run/pending-choice-judge.log` when the pending-choice gate let a write through because the
    judge could not answer. No ticket text, path or id goes in. Tooling-owned run/ (contracts/runtime-writes.md):
    opened O_NOFOLLOW · O_NONBLOCK · 0600, written only when a regular file with one link; past PC_JUDGE_FAIL_LOG_MAX bytes the file starts over. Never raises."""
    try:
        cls = re.sub(r"[^a-z-]", "", str(reason or "error"))[:20] or "error"
        home = home or os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
        run = os.path.join(home, "run")
        os.makedirs(run, mode=0o700, exist_ok=True)
        if os.path.islink(run) or not os.path.isdir(run):
            return False
        # T-1862 (QA): O_NONBLOCK so a FIFO planted here never blocks the hook; a hardlink (st_nlink > 1)
        # would let the truncate or the write reach another file — both refused before any byte moves.
        fd = os.open(os.path.join(run, PC_JUDGE_FAIL_LOG),
                     os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                return False
            if stat.S_IMODE(st.st_mode) != 0o600:
                os.fchmod(fd, 0o600)
            if st.st_size >= PC_JUDGE_FAIL_LOG_MAX:
                os.ftruncate(fd, 0)
            ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            os.write(fd, ("%s judge-fail %s\n" % (ts, cls)).encode("ascii"))
        finally:
            os.close(fd)
        return True
    except Exception:
        return False


def waits_on_user_now(ttype, assignee, deps, dep_open, options_wait=lambda: False):
    """True when an OPEN ticket waits on the user now: not a decision (those are `dec`), `assignee: user`
    or an unanswered `## options` fork (`options_wait()`, read only when needed), and no id in `deps`
    still open (`dep_open(id)`). A ticket whose deps are still open waits on them, not on the user."""
    if ttype == "decision" or any(dep_open(d) for d in deps or ()):
        return False
    return assignee == "user" or bool(options_wait())


# ── T-1720 (T-1700 supersedes T-1511 X1): the 「먼저 써 보기」 piece ─────────────
# Mid-version a piece is tried only privately — never as a public patch of the previous version (the X1
# shape `prdt deploy` now refuses). Its record is a `type: ops` ticket in the OPEN version's own folder
# carrying `try: install|local|staging` (the path: 이 기기 설치 · dev 로컬 테스트 · staging에 올리기);
# its `deps` are the tickets to try. Open → 「써 보기 전」; done → tried on its `closed` day, measuring starts.
# T-1731: the words of these lines live in prdt-messages.json (`schedule.early.*`, ko + en); this file
# keeps only the `try:` values.
FIRST_TRY_PATHS = ("install", "local", "staging")


def _early_table(table):
    """The catalog table the 「먼저 써 보기」 lines read: the caller's (`load_messages()`, CLI language),
    else the Korean table of the sibling prdt-messages.json (a direct module call)."""
    if table is not None:
        return table
    try:
        data = json.loads((Path(__file__).resolve().parent / "prdt-messages.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    t = data.get("ko") if isinstance(data, dict) else None
    return t if isinstance(t, dict) else {}


def _early_msg(table, key, **kw):
    text = table.get(key, key)
    try:
        return text.format(**kw)
    except (KeyError, IndexError, ValueError):
        return text


def _early_head(table, how, lab):
    path = (_early_msg(table, f"schedule.early.path.{how}") if how in FIRST_TRY_PATHS else lab(str(how)))
    return _early_msg(table, "schedule.early.head", path=path)


def _same_version(a, b):
    la, va = split_line_id(a)
    lb, vb = split_line_id(b)
    ca = _version_id_canon(va)
    return la == lb and ca is not None and ca == _version_id_canon(vb)


def early_slices(tickets, version):
    """[{ticket, path, status, deps:[{id, status, version}], done, total, tried}] — the 「먼저 써 보기」
    records of `version` in ticket-number order: `type: ops` · open or done · in `version`'s own folder ·
    `try:` one of FIRST_TRY_PATHS. `tried` = the record's `closed` day once done (None while open; "" when
    done without a day). A dropped dep is left out."""
    if not version:
        return []
    out = []
    for t in sorted(tickets, key=_ticket_num_key):
        r, p = tickets[t]
        if r["type"] != "ops" or r["status"] not in ("open", "done") or not _same_version(r["version"], version):
            continue
        how = parse_frontmatter(p)[0].get("try")
        how = how.strip() if isinstance(how, str) else None
        if how not in FIRST_TRY_PATHS:
            continue
        slice_ = []
        for d in dict.fromkeys(r["deps"]):
            if d not in tickets or d == t or tickets[d][0]["status"] == "dropped":
                continue
            dr = tickets[d][0]
            slice_.append({"id": d, "status": dr["status"], "version": dr["version"]})
        tried = (r.get("closed") or "") if r["status"] == "done" else None
        out.append({"ticket": t, "path": how, "status": r["status"], "deps": slice_,
                    "done": sum(1 for d in slice_ if d["status"] == "done"), "total": len(slice_),
                    "tried": tried})
    return out


def _mark_early_lanes(lanes, early):
    """Each lane gets `early: {ticket id: path}` for the tickets to try it holds (only when any)."""
    of = {}
    for e in early:
        for d in e["deps"]:
            of.setdefault(d["id"], e["path"])
    for ln in lanes:
        mine = {t: of[t] for t in ln.get("tickets") or [] if t in of}
        if mine:
            ln["early"] = mine


def _try_day(day):
    """`MM-DD` of a `YYYY-MM-DD` day (the screen's short form); anything else as given."""
    return day[5:] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day or "") else (day or "")


def early_slice_lines(s, lab=str, table=None):
    """The `prdt schedule` lines above the lanes, one per 「먼저 써 보기」 record of the schedule dict `s`
    (screen set T-1719 screen 2): open `먼저 써 보기 <path> · <ops> · 써 볼 티켓 n/m (T-a 완료 · T-b 열림) · 써 보기 전`,
    done `먼저 써 보기 <path> · <tried> <MM-DD> · <ops> 완료 기준 측정 시작`. `lab` = the caller's safe label;
    `table` = the catalog table (`schedule.early.*`, T-1731), default Korean."""
    t = _early_table(table)
    out = []
    for e in s.get("early") or []:
        how = e.get("path")
        head = _early_head(t, how, lab)
        if e.get("tried") is not None:
            day = _try_day(e["tried"])
            done = _early_msg(t, f"schedule.early.tried.{how}") if how in FIRST_TRY_PATHS else ""
            out.append(_early_msg(t, "schedule.early.after", head=head, tried=done,
                                  day=(" " + lab(day)) if day else "", ops=lab(e["ticket"])))
            continue
        deps = " · ".join(_early_msg(t, "schedule.early.dep.done" if d["status"] == "done" else "schedule.early.dep.open",
                                     id=lab(d["id"])) for d in e["deps"])
        out.append(_early_msg(t, "schedule.early.before", head=head, ops=lab(e["ticket"]),
                              done=e["done"], total=e["total"], deps=deps))
    return out


def early_lane_cell(ln, lab=str, table=None):
    """The lane-line cell naming the lane's tickets to try: `먼저 써 보기 <path>: T-a · T-b` per path; '' when none."""
    t = _early_table(table)
    by_p = {}
    for tid, how in sorted((ln.get("early") or {}).items(), key=lambda kv: _ticket_num_key(kv[0])):
        by_p.setdefault(how, []).append(tid)
    return " · ".join(_early_msg(t, "schedule.early.cell", head=_early_head(t, h, lab),
                                 ids=" · ".join(lab(x) for x in ids))
                      for h, ids in by_p.items())


def compute_schedule(root, tickets=None, line=None):
    """The schedule as one dict (the `--json` shape; text renders from it).
    `tickets` = a `_schedule_tickets()` result the caller already holds.
    T-1526 R3: each ticket file is read from disk once per call (`_ticket_texts`)."""
    with _ticket_texts():
        return _compute_schedule(root, tickets, line)


def _compute_schedule(root, tickets, line):
    import graphlib
    root = Path(root)
    st = read_json(root / ".prdt" / "po-state.json") or {}
    version = line_state(st, line)[1]
    if tickets is None:
        tickets = _schedule_tickets(root)
    out = {"version": version, "cycle": None, "critical_path": [], "cp_length": 0,
           "rows": [], "missing_deps": []}
    in_flight = _schedule_in_flight(root)
    # T-1184 R12: filled once the rows are ranked (a lane queue is this order); the key
    # is placed here so the --json key order is unchanged.
    out["lanes"] = []
    if project_line_names(root):
        out["product"] = line or _resource_project_slug(root)

    # node set: current version's open tickets, then open deps wherever they live
    # T-1514: a `lane: 자투리` record is no work — never a node, nor a dep anyone waits on
    nodes, stack = {}, [t for t, (r, _) in tickets.items()
                        if r["status"] == "open" and r["version"] == version
                        and not is_jatturi_record(r) and not is_lane_record(r)]
    while stack:
        tid = stack.pop()
        if tid in nodes:
            continue
        nodes[tid] = tickets[tid]
        for d in nodes[tid][0]["deps"]:
            if d not in tickets:
                out["missing_deps"].append({"ticket": tid, "dep": d})
            elif tickets[d][0]["status"] == "open" and d not in nodes and not is_jatturi_record(tickets[d][0]) \
                    and not is_lane_record(tickets[d][0]):
                stack.append(d)
    out["missing_deps"].sort(key=lambda m: (_ticket_num_key(m["ticket"]), _ticket_num_key(m["dep"])))
    # T-1567 → T-1720: 「먼저 써 보기」 records — the key only when one exists, so a version without one keeps its shape
    early = early_slices(tickets, version)
    if early:
        out["early"] = early
    early_of = {}
    for e in early:
        for d in e["deps"]:
            early_of.setdefault(d["id"], e["path"])
    # an OPEN 「먼저 써 보기」 record's tickets rank first (`first pick`, spare-capacity Fill (1))
    first = {d["id"] for e in early if e["status"] == "open" for d in e["deps"]}
    preds = {t: sorted({d for d in r["deps"] if d in nodes and d != t} | ({t} if t in r["deps"] else set()))
             for t, (r, _) in nodes.items()}

    ts = graphlib.TopologicalSorter(preds)
    try:
        order = list(ts.static_order())
    except graphlib.CycleError as e:
        out["cycle"] = list(e.args[1]) if len(e.args) > 1 else []
        out["lanes"] = compute_lanes(root, tickets, st, line, version, in_flight)
        _mark_early_lanes(out["lanes"], early)
        _mark_unassigned(out, tickets, version)
        return out

    succ = {t: [] for t in nodes}
    for t, ps in preds.items():
        for p_ in ps:
            succ[p_].append(t)
    es = {}
    for t in order:
        es[t] = max((es[p_] + 1 for p_ in preds[t]), default=0)
    length = max(es.values(), default=-1) + 1
    ls = {}
    for t in reversed(order):
        ls[t] = min((ls[s] - 1 for s in succ[t]), default=length - 1)
    below = {}
    for t in reversed(order):
        acc = set()
        for s in succ[t]:
            acc.add(s)
            acc |= below[s]
        below[t] = acc

    h4 = {}
    open_v, body = _prd_open_section(root, st, line)
    if open_v is not None:
        for i, (_ln, key, _c) in enumerate(k for k in _prd_h4_items(body) if k[1]):
            h4.setdefault(key, i)
    open_vkey = _version_id_canon(open_v) if open_v else None

    rows = []
    dep_open = dep_open_in(tickets)
    for t, (r, p) in nodes.items():
        fm, _ = parse_frontmatter(p)
        prd_item = fm.get("prd_item") if isinstance(fm.get("prd_item"), str) else None
        m = PRD_ITEM_RE.match(prd_item.strip()) if prd_item else None
        m_line, m_ver = split_line_id(m.group(1)) if m else (None, None)
        prd_order = (h4.get(m.group(2)) if m and open_vkey is not None and m_line == line
                     and _version_id_canon(m_ver) == open_vkey else None)
        waits = sorted(preds[t], key=_ticket_num_key)
        opts = lambda r=r, p=p: work_ticket_waits_on_options(r["type"], p)
        if (r["type"] == "decision" and not decision_path_answered(p)) or waits_on_user_now(r["type"], r["assignee"], r["deps"], dep_open, opts):
            state = "waiting-user"   # T-1583: the `req` rule — a user ticket with an open dep waits on that dep
        elif r["type"] == "decision":
            state = "po"   # T-1803: answered, open until applied — the PO's, not the user's
        elif r["assignee"] == "user" or opts():
            state = "blocked"
        elif r["assignee"] not in SCHEDULE_DISPATCHABLE:
            state = "po"
        elif t in in_flight:
            state = "in-flight"
        elif waits:
            state = "blocked"
        else:
            state = "ready"
        rows.append({"id": t, "slug": r["slug"], "version": r["version"], "type": r["type"],
                     "assignee": r["assignee"], "state": state, "slack": ls[t] - es[t],
                     "es": es[t], "ls": ls[t], "blocks": len(below[t]), "waits_on": waits,
                     "prd_item": prd_item, "prd_order": prd_order, "rank": None})
        if t in early_of:
            rows[-1]["early"] = early_of[t]

    def tie(row):
        return (-row["blocks"], row["prd_order"] if row["prd_order"] is not None else math.inf,
                _ticket_num_key(row["id"]))
    rows.sort(key=lambda row: (row["id"] not in first, row["slack"], tie(row)))
    rank = 0
    for row in rows:
        if row["state"] == "ready":
            rank += 1
            row["rank"] = rank
    by_id = {row["id"]: row for row in rows}
    chain, cur = [], None
    while True:
        cand = [by_id[s] for s in (succ[cur] if cur else nodes)
                if by_id[s]["slack"] == 0 and es[s] == (es[cur] + 1 if cur else 0)]
        if not cand:
            break
        cur = min(cand, key=tie)["id"]
        chain.append(cur)
    out.update(critical_path=chain, cp_length=length if length > 0 else 0, rows=rows)
    out["lanes"] = compute_lanes(root, tickets, st, line, version, in_flight, [r["id"] for r in rows])
    _mark_early_lanes(out["lanes"], early)
    _mark_unassigned(out, tickets, version)
    if out["lanes"]:
        # T-1365: where the lanes came from — `records` (gate tickets' `lane:`) or the PRD `table`
        # T-1514: a 자투리 record alone leaves a 합격선 table in charge (`table`); with no table either → `records`
        recs = _lane_records(tickets, version)
        out["lanes_from"] = ("records" if any(not is_jatturi_record(tickets[t][0]) for _n, _g, t in recs)
                             else "default" if all(x.get("default") for x in out["lanes"])
                             else "table" if any(not x.get("besteffort") for x in out["lanes"]) else "records")
        # T-1184 R10: the version total the lane sums must equal (text `total` line); never the 자투리 record
        here = [r for r, _p in tickets.values() if r["version"] == version and r["status"] in ("open", "done")
                and not is_jatturi_record(r) and not is_lane_record(r)]
        impl = [r for r in here if r["type"] == "impl"]
        out["totals"] = {"done": sum(r["status"] == "done" for r in here), "total": len(here),
                         "impl_done": sum(r["status"] == "done" for r in impl), "impl_total": len(impl)}
    return out


# ── meta git: the trust check and the one runner (moved from prdt_cli for T-1384 —
# the stage history read below runs meta git from the statusline and the viewer, which
# import this module and never the CLI) ──
def meta_git_dir(root):
    return Path(root) / ".prdt" / "meta.git"


def _scrubbed_git_env():
    """No GIT_* inheritance — inside a code-repo hook, GIT_INDEX_FILE etc. would
    redirect meta git at the CODE repo's index (meta-git.ts T-364 QA-HIGH)."""
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _git(args, cwd, timeout=10):
    return subprocess.run(["git", *args], cwd=str(cwd), env=_scrubbed_git_env(),
                          capture_output=True, text=True, timeout=timeout)


# T-848: `.prdt/meta.git` sits in the project tree, so a cloned repository can
# carry one — config, hooks and all. Observed by running (git 2.54): a carried
# `core.fsmonitor`, `core.hooksPath`, `$GIT_DIR/hooks/*`, an `include.path`, and a
# `filter.<x>.clean` named by `$GIT_DIR/info/attributes` each RUN a command on
# plain `status` / `add` / `commit`. Two layers, same on the TS side
# (meta-git.ts metaGit — keep both in step):
#  1. every meta git run pins the hook / fsmonitor / signing knobs on the
#     command line (command-line config outranks every file);
#  2. before any run, the repo's own config must hold only keys prdt or
#     `prdt meta remote add` write — a driver key (filter / diff / merge /
#     pager / editor / sshCommand / gpg / credential / alias / include / …)
#     can't be neutralised by name, so an unknown key refuses the run.
META_GIT_HARDEN = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                   "-c", "commit.gpgsign=false"]

# T-1693: the hooks that read the CODE repo (prdt-prior-tickets.sh → `tickets prior --hook`,
# prdt-worktree-guard.sh → `tickets effect-check --gate`) run git outside any sandbox, on a repo
# whose `.git/config` a sandboxed session can write. Every git run they reach goes through
# `hook_git_argv` (one helper, not per module — QA d-v117-t1693-qa1 found a second module
# still bare). Observed by running (git 2.54) on read commands: `core.fsmonitor` (status ·
# ls-files), `log.showSignature` + `gpg.program` / `gpg.ssh.program` (log), `filter.<x>.clean`
# (status hashing a stat-dirty tracked file) each RUN a command; textconv is the caller's
# `--no-textconv`. A filter driver can't be pinned by a fixed `-c` (its name is the repo's),
# so each name the repo's OWN config defines (scope local · worktree, includes followed) gets
# its clean · smudge · process emptied and required=false — an empty driver is a pass-through,
# so status still lists the changed file. Filters the user's global/system config defines
# (git-lfs) stay live: the session cannot write those, and dropping them would change status.
HOOK_GIT_HARDEN = [*META_GIT_HARDEN, "-c", "log.showSignature=false"]
_GIT_LOCATION_OPTS = ("-C", "--git-dir", "--work-tree")
_hook_git_filter_cache = {}


def _hook_git_filter_off(loc, cwd, timeout):
    """`-c` pairs emptying every filter driver the repo's own config names. Raises
    subprocess.SubprocessError when that config cannot be read or names a driver no `-c`
    can address — the caller then runs nothing (fails open as "not checked")."""
    key = (tuple(loc), str(cwd))
    if key in _hook_git_filter_cache:
        return _hook_git_filter_cache[key]
    r = subprocess.run(["git", *HOOK_GIT_HARDEN, *loc, "config", "-z", "--name-only", "--show-scope",
                        "--get-regexp", r"^filter\."], cwd=str(cwd), env=_scrubbed_git_env(),
                       capture_output=True, text=True, errors="replace", timeout=timeout,
                       stdin=subprocess.DEVNULL)
    if r.returncode not in (0, 1):
        raise subprocess.SubprocessError(f"git config exit {r.returncode}")
    names = []
    items = r.stdout.split("\0")
    for scope, name in zip(items[0::2], items[1::2]):
        m = re.fullmatch(r"filter\.(.+)\.[a-z]+", name, re.S)
        if scope in ("global", "system") or not m:
            continue
        if "=" in m.group(1) or "\n" in m.group(1):
            raise subprocess.SubprocessError("a filter driver name no -c can address")
        if m.group(1) not in names:
            names.append(m.group(1))
    off = [a for n in names for v in ("clean=", "smudge=", "process=", "required=false")
           for a in ("-c", f"filter.{n}.{v}")]
    _hook_git_filter_cache[key] = off
    return off


def hook_git_argv(args, cwd, timeout=5):
    """The argv of a git run a hook reaches: HOOK_GIT_HARDEN + the repo's own filter drivers
    emptied, then `args` (which may open with -C / --git-dir / --work-tree). Run it with
    env=_scrubbed_git_env(). Raises subprocess.SubprocessError (see _hook_git_filter_off)."""
    loc, i = [], 0
    while i + 1 < len(args) and args[i] in _GIT_LOCATION_OPTS:
        loc += args[i:i + 2]
        i += 2
    return ["git", *HOOK_GIT_HARDEN, *_hook_git_filter_off(loc, cwd, timeout), *args]


_META_CONFIG_ALLOWED = re.compile(
    r"(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase"
    r"|precomposeunicode|symlinks|worktree|hookspath)"
    r"|extensions\.(objectformat|refstorage)"
    r"|user\.(name|email)|commit\.gpgsign|push\.(followtags|default)"
    r"|remote\..+\.(url|pushurl|fetch)|branch\..+\.(remote|merge))")
_meta_trust_cache = {}
_META_URL_SCHEMES = {"https", "http", "ssh", "git", "git+ssh", "ssh+git", "ftp", "ftps"}


# T-917 (user decision T-913 = A): a meta backup remote is a NETWORK remote only.
# A push to a local repository runs THAT repository's hooks on this machine
# (`-c core.hooksPath=/dev/null` never reaches the receiving side), so every
# local path is refused — relative, absolute, `~`, `file://` — inside the
# project or not. Shared fixture list with meta-git.ts metaRemoteUrlProblem:
# test/fixtures/meta-remote-urls.json (keep both sides in step).
META_LOCAL_REMOTE_RULE = "meta backup allows only network remotes (https, ssh, git or user@host:path)"


def _meta_remote_url_problem(url):
    """None for a network remote URL git reaches over https/http/ssh/git (or
    scp-like `user@host:path`), else why not: a `<helper>::` transport or a
    non-network `<scheme>://` (runs `git-remote-<x>`; `ext::` runs its
    argument), or any local path (its hooks run on push)."""
    if "::" in url.split("/", 1)[0]:
        return "a remote-helper URL"
    m = re.match(r"^([a-zA-Z][a-zA-Z0-9+.-]*)://", url)
    if m:
        scheme = m.group(1).lower()
        if scheme in _META_URL_SCHEMES:
            return None
        if scheme != "file":
            return "a remote-helper URL"
    elif re.match(r"^[^/]+:", url):
        return None  # scp-like host:path — git's own rule: a colon before any slash
    return "a local path — " + META_LOCAL_REMOTE_RULE


def _meta_gitfile_problem(gd):
    """`.prdt/meta.git` as a FILE: git follows a `gitdir: <path>` file to a
    repository anywhere — never handed to git."""
    try:
        with open(gd, "rb") as fh:
            head = fh.read(4096).decode("utf-8", "replace")
    except OSError:
        head = ""
    if head.startswith("gitdir:"):
        tgt = head[len("gitdir:"):].strip().splitlines()[0] if head[len("gitdir:"):].strip() else "?"
        return f".prdt/meta.git is a file pointing elsewhere (gitdir: {tgt})"
    return ".prdt/meta.git is a file, not a directory"


def meta_repo_present(root):
    """Something stands at `.prdt/meta.git` that a meta command must answer for:
    a repo (HEAD) or a non-directory there (a gitfile / symlink — refused by
    meta_git_trust_problem, never silently 'not split')."""
    gd = meta_git_dir(Path(root))
    if (gd / "HEAD").exists() or (os.path.lexists(gd) and not gd.is_dir()) or gd.is_symlink():
        return True
    # refs/ or objects/ without a HEAD is still something to answer for — the
    # trust check says "has refs but no config" (T-848 fix2)
    return (gd / "refs").exists() or (gd / "objects").exists()


def meta_git_trust_problem(root):
    """None when `.prdt/meta.git` may be handed to git, else why not (one
    English line). Never raises; never runs a command the repo could name
    (`git config --file` reads one file and follows no include).
    Order (T-848 fix1): every structural check runs BEFORE the 'no config yet'
    answer — a config-less repo with a `commondir` reads ITS config instead."""
    root = Path(root)
    gd = meta_git_dir(root)
    for p in (root / ".prdt", gd):
        try:
            st_ = os.lstat(p)
        except FileNotFoundError:
            return None  # no meta repo yet — nothing to trust
        except OSError:
            return f"cannot inspect {p.relative_to(root)}"
        if stat.S_ISLNK(st_.st_mode):
            return f"{p.relative_to(root)} is a symbolic link"
    if not stat.S_ISDIR(os.lstat(gd).st_mode):
        return _meta_gitfile_problem(gd)
    for name in ("commondir", "config.worktree"):
        if os.path.lexists(gd / name):
            return f".prdt/meta.git/{name} exists"
    try:
        if stat.S_ISLNK(os.lstat(gd / "config").st_mode):
            return ".prdt/meta.git/config is a symbolic link"
    except FileNotFoundError:
        for name in ("HEAD", "objects", "refs"):
            if os.path.lexists(gd / name):
                return f".prdt/meta.git has {name} but no config"
        return None  # empty / not-yet-initialised dir — git sees no repo there
    except OSError:
        return "cannot inspect .prdt/meta.git/config"
    try:
        st = os.stat(gd / "config")
        key = (str(gd), st.st_ino, st.st_size, st.st_mtime_ns)
    except OSError:
        return "cannot read .prdt/meta.git/config"
    if key in _meta_trust_cache:
        return _meta_trust_cache[key]
    # T-1693: hooks reach this (effect check) — the shared hook-git flags; a `config --file` read runs no filter
    r = _git([*HOOK_GIT_HARDEN, "config", "--file", str(gd / "config"), "--no-includes", "--list", "-z"], root)
    if r.returncode != 0:
        prob = "cannot parse .prdt/meta.git/config"
    else:
        prob = None
        for ent in r.stdout.split("\0"):
            if not ent:
                continue
            k, _, v = ent.partition("\n")
            if not _META_CONFIG_ALLOWED.fullmatch(k):
                prob = f".prdt/meta.git/config sets {k}"
                break
            if k.endswith((".url", ".pushurl")) and k.startswith("remote."):
                why = _meta_remote_url_problem(v)
                if why:
                    prob = f".prdt/meta.git/config {k} ({v}) is {why}"
                    break
        if prob is None:
            # branch.<b>.remote may name a URL/path instead of a remote (T-848 fix1)
            ents = [e.partition("\n") for e in r.stdout.split("\0") if e]
            names = {m.group(1) for k, _, _ in ents
                     for m in [re.fullmatch(r"remote\.(.+)\.(?:url|pushurl|fetch)", k)] if m}
            for k, _, v in ents:
                if k.startswith("branch.") and k.endswith(".remote") and v not in names:
                    why = _meta_remote_url_problem(v)
                    if why:
                        prob = f".prdt/meta.git/config {k} ({v}) is {why}"
                        break
    _meta_trust_cache[key] = prob
    return prob


# ── T-1384 (decision T-1385 = A): a ticket counts in the stage it was created in ──
# Readers: statusline-prdt.sh (`stage n/m`) and the viewer stage bar (collect.mjs →
# home-graph.mjs `stageOfTicket`, the JS twin of `ticket_stage` — parity test:
# packages/gui/scripts/qa/type-to-stage-parity.test.ts).
COUNTED_STAGES = ("define", "build", "ship")
STAGE_DEFINE_TYPES = ("design", "decision")
STAGE_SHIP_TYPES = ("qa", "ops")
_DAY_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


def stage_of_type(ttype):
    """The pre-T-1384 rule, now the fallback: design · decision → define, qa · ops → ship,
    every other type → build."""
    if ttype in STAGE_DEFINE_TYPES:
        return "define"
    if ttype in STAGE_SHIP_TYPES:
        return "ship"
    return "build"


def stage_history(root, line=None, version=None, limit=400):
    """[[YYYY-MM-DD, stage], …] oldest-first: each day po-state's stage for (`line`,
    `version`) changed, while po-state named that version. `version` is the bare id
    (`v1.16`); None = the line's current one.
    Source: the meta repo's history of `.prdt/po-state.json` (the record `_build_entry_date`
    reads; po-state keeps no history of its own). A snapshot lands at or after the stage
    write, so a day here is the write's day or later. The walk runs newest-first and
    stops at the first snapshot naming another version. Committer dates are LOCAL days,
    the calendar a ticket's `created` uses (T-1210). No meta repo, an untrusted one
    (`meta_git_trust_problem`), or any git failure → []. Read-only."""
    root = Path(root)
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return []
    if version is None:
        _s, vid, _c = line_state(read_json(root / ".prdt" / "po-state.json"), line)
        version = split_line_id(vid)[1] if vid else None
    if not version:
        return []
    want = join_line_id(line, version)
    # A hit runs no git, so it is safe before the trust check (only trusted runs fill it).
    ckey = _stage_cache_key(gd, int(limit))
    cached = _stage_cache_get(gd, want, ckey)
    if cached is not None:
        return cached
    if meta_git_trust_problem(root):
        return []
    base = [*META_GIT_HARDEN, "-c", "log.showSignature=false", "--git-dir", str(gd)]
    # `log -n N -- <path>` walks back until N snapshots touch po-state: a version holds a
    # few, so read a small window and widen it only while every snapshot read still names
    # this version (measured on this repo, 8k meta commits: -n5 0.11 s, -n20 0.42 s).
    n = 4
    while True:
        seen, done = _stage_snapshots(root, base, min(n, int(limit)), line, want)
        if seen is None:
            return []
        if done or n >= int(limit):
            break
        n *= 4
    hist_out = []
    for day, stage in reversed(seen):
        if not hist_out or hist_out[-1][1] != stage:
            hist_out.append([day, stage])
    _stage_cache_put(gd, want, ckey, hist_out)
    return hist_out


# T-1384 follow-up: the git walk above costs ~0.7 s cold, and the statusline runs once per
# call. The answer changes only when the meta repo's branch moves, so it is cached per
# (meta.git, line+version) under a per-user temp dir, keyed by the stat of HEAD, the ref
# HEAD names and packed-refs (a commit rewrites the ref file → new key). A failed or
# unreadable cache is a miss, never an error; only trusted-repo results are ever stored.
def _stage_cache_key(gd, limit):
    parts = [str(limit)]
    try:
        names = ["HEAD", "packed-refs"]
        head = (gd / "HEAD").read_text(errors="replace").strip()
        if head.startswith("ref: "):
            names.append(head[5:].strip())
        parts.append(head)
        for n in names:
            try:
                st = os.stat(gd / n)
                parts.append(f"{n}:{st.st_mtime_ns}:{st.st_size}")
            except OSError:
                parts.append(f"{n}:-")
    except OSError:
        return None
    return "|".join(parts)


def _stage_cache_path(gd):
    import hashlib
    import tempfile
    h = hashlib.sha1(str(Path(gd).resolve()).encode()).hexdigest()[:16]
    d = Path(tempfile.gettempdir()) / f"prdt-stage-hist-{os.getuid()}"
    return d, d / f"{h}.json"


def _stage_cache_get(gd, want, ckey):
    if ckey is None:
        return None
    try:
        _d, f = _stage_cache_path(gd)
        st = os.stat(f)
        if st.st_uid != os.getuid():
            return None
        ent = json.loads(f.read_text()).get(want)
        if not isinstance(ent, dict) or ent.get("key") != ckey:
            return None
        hist = ent.get("hist")
        if isinstance(hist, list) and all(
                isinstance(r, list) and len(r) == 2 and all(isinstance(x, str) for x in r)
                for r in hist):
            return hist
    except (OSError, ValueError, AttributeError):
        pass
    return None


def _stage_cache_put(gd, want, ckey, hist):
    if ckey is None:
        return
    try:
        d, f = _stage_cache_path(gd)
        d.mkdir(mode=0o700, exist_ok=True)
        try:
            data = json.loads(f.read_text())
            if not isinstance(data, dict):
                data = {}
        except (OSError, ValueError):
            data = {}
        data[want] = {"key": ckey, "hist": hist}
        tmp = f.with_name(f"{f.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data))
        os.replace(tmp, f)
    except (OSError, ValueError, TypeError):
        pass


def _stage_snapshots(root, base, n, line, want):
    """([(day, stage)] newest-first while po-state names `want`, done) over the newest `n`
    po-state snapshots; done = a snapshot naming another version ended the run, or fewer
    than `n` exist. (None, True) on any git failure."""
    try:
        r = _git([*base, "log", f"-n{n}", "--date=format-local:%Y-%m-%d",
                  "--format=%H %cd", "--", ".prdt/po-state.json"], root)
        if r.returncode != 0:
            return None, True
        commits = [row.split(" ", 1) for row in r.stdout.splitlines() if " " in row]
        if not commits:
            return [], True
        b = subprocess.run(["git", *base, "cat-file", "--batch"], cwd=str(root),
                           env=_scrubbed_git_env(), capture_output=True, timeout=10,
                           input="".join(f"{sha}:.prdt/po-state.json\n" for sha, _d in commits).encode())
        if b.returncode != 0:
            return None, True
    except (OSError, subprocess.SubprocessError, ValueError):
        return None, True
    out, pos, seen = b.stdout, 0, []
    for _sha, day in commits:
        nl = out.find(b"\n", pos)
        if nl < 0:
            return seen, True
        head = out[pos:nl].split()
        pos = nl + 1
        hist = None
        if len(head) == 3 and head[1] == b"blob":
            size = int(head[2])
            try:
                hist = json.loads(out[pos:pos + size].decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                hist = None
            pos += size + 1
        stage, ver, _c = line_state(hist, line)
        if ver != want:
            return seen, True
        if isinstance(stage, str) and _DAY_RE.fullmatch(day[:10] if day else ""):
            seen.append((day[:10], stage))
    return seen, len(commits) < n


def ticket_stage(fm_stage, created, ttype, history):
    """The stage a ticket counts in (T-1385 = A): its own `stage:` when that is
    define · build · ship; else the stage po-state held on its `created` day (the last
    `history` change on or before that day — a same-day change wins); else, when neither
    decides it — and, T-1386 = B, never a stage earlier than
    `stage_of_type` (the later of the two, define < build < ship) — (no key, no history, created before the version's first recorded stage,
    or a retro · idle answer), the type rule `stage_of_type`."""
    if fm_stage in COUNTED_STAGES:
        # T-1386 = B: an explicit key obeys the same floor — never earlier than the type's stage
        return max(fm_stage, stage_of_type(ttype), key=COUNTED_STAGES.index)
    day = created[:10] if isinstance(created, str) else ""
    if _DAY_RE.fullmatch(day):
        hit = None
        for d, s in history or ():
            if d <= day:
                hit = s
            else:
                break
        if hit in COUNTED_STAGES:
            # T-1386 = B: never earlier than the type's stage (define < build < ship)
            by_type = stage_of_type(ttype)
            return max(hit, by_type, key=COUNTED_STAGES.index)
    return stage_of_type(ttype)


# ── T-1596 (design T-1595 §2): per-file holds and the measured tidy-first verdict ──
# `.prdt/schedule.jsonl` `hold` rows (`prdt schedule hold`): a ticket held on a code file
# behind an open track; a hold ends at the held ticket's first `dispatch` row after it.
# `merge` rows (`prdt track merge`) carry the merged change's function names per file
# (`git diff -U0` hunk headers — git's own function guess, an approximation). A file is
# worth a refactor ticket just before its next change when s > D:
#   s = hours held on the file where a held pair (held, behind), both merged, changed only
#       different functions of it ÷ tickets of this version whose merged change touched it
#   D = median first dispatch → merge hours of those tickets.

_HUNK_RE = re.compile(r"^@@ [^@]* @@ ?(.*)$")
_HUNK_NAME_RE = re.compile(r"\b(?:def|class|function\*?|func|fn|const|let|var)\s+([A-Za-z_$][\w$]*)")


def _hunk_name(header):
    h = header.strip()
    m = _HUNK_NAME_RE.search(h)
    return m.group(1) if m else h[:80]


def hunk_funcs(diff_text):
    """{path: sorted function names} of a `git diff -U0` text — one name per hunk
    header (the identifier after def/class/function/const…, else the header text;
    '' for a hunk git gave no header). Path = the new side, the old one for a deletion."""
    out, cur, old, head = {}, None, None, False
    for line in (diff_text or "").splitlines():
        if line.startswith("diff --git "):
            cur, old, head = None, None, True   # file header until its first hunk: a `--- x` later is content
        elif head and line.startswith("--- "):
            old = line[6:] if line.startswith("--- a/") else None
        elif head and line.startswith("+++ "):
            cur, head = (line[6:] if line.startswith("+++ b/") else old), False
        elif cur is not None:
            m = _HUNK_RE.match(line)
            if m:
                out.setdefault(cur, set()).add(_hunk_name(m.group(1)))
    return {f: sorted(v) for f, v in out.items()}


def merge_change_funcs(code, old, new):
    """hunk_funcs of `git diff -U0 old new` in the code repo `code` ({} when git fails)."""
    r = subprocess.run(["git", "-C", str(code), "diff", "-U0", "--no-color", "--no-ext-diff", old, new],
                       capture_output=True, text=True)
    return hunk_funcs(r.stdout) if r.returncode == 0 else {}


def _row_tickets(r):
    out = [r["ticket"]] if isinstance(r.get("ticket"), str) else []
    return out + [t for t in (r.get("bundle") or []) if isinstance(t, str)]


def _tf_index(rows):
    """(holds, dispatch times per ticket, first merge row per ticket)."""
    holds, disp, merges = [], {}, {}
    for r in rows:
        if not isinstance(r, dict):
            continue
        ts = _ts(r["ts"]) if isinstance(r.get("ts"), str) else None
        if ts is None:
            continue
        k = r.get("kind")
        if k == "hold" and all(isinstance(r.get(x), str) for x in ("ticket", "file", "behind")):
            holds.append((ts, r["ticket"], r["file"], r["behind"]))
        elif k == "dispatch":
            for t in _row_tickets(r):
                disp.setdefault(t, []).append(ts)
        elif k == "merge" and isinstance(r.get("ticket"), str) and isinstance(r.get("funcs"), dict):
            if r["ticket"] not in merges or ts < merges[r["ticket"]][0]:
                merges[r["ticket"]] = (ts, r["funcs"])
    for v in disp.values():
        v.sort()
    return holds, disp, merges


def _first_after(times, ts):
    return next((x for x in times or () if x >= ts), None)


def _fmt_h(v):
    return f"{v:.1f}"


def _tidy_first_eval(index, tickets, version, file):
    holds, disp, merges = index
    want = _version_id_canon(version) if isinstance(version, str) else None

    def in_version(t):
        row = (tickets.get(t) or (None,))[0]
        v = row.get("version") if isinstance(row, dict) else None
        return want is not None and isinstance(v, str) and _version_id_canon(v) == want

    def funcs(t):
        f = merges[t][1].get(file)
        return set(f) if isinstance(f, list) else None

    measured, shared, spans = False, set(), {}
    for ts, held, f, behind in holds:
        if f != file or held not in merges or behind not in merges:
            continue
        measured = True
        a, b = funcs(held), funcs(behind)
        if a is None or b is None:
            continue   # one side's merged change never touched the file: no hold to free
        if a & b:
            shared |= a & b
            continue
        end = _first_after(disp.get(held), ts) or merges[held][0]
        if end > ts:
            spans.setdefault(held, []).append((ts, end))
    held_s = 0.0
    for iv in spans.values():   # one held ticket's hours count once (union of its pairs' spans)
        iv.sort()
        cur_a, cur_b = iv[0]
        for a, b in iv[1:]:
            if a > cur_b:
                held_s += cur_b - cur_a
                cur_a, cur_b = a, b
            else:
                cur_b = max(cur_b, b)
        held_s += cur_b - cur_a
    held_h = held_s / 3600
    changed = sorted((t for t in merges if file in merges[t][1] and in_version(t)), key=_ticket_num_key)
    cycles = []
    for t in changed:
        d0 = disp.get(t)
        if d0 and merges[t][0] >= d0[0]:
            cycles.append((merges[t][0] - d0[0]) / 3600)
    cycles.sort()
    n = len(cycles)
    d = None if not n else (cycles[n // 2] if n % 2 else (cycles[n // 2 - 1] + cycles[n // 2]) / 2)
    s = held_h / len(changed) if changed else 0.0
    out = {"file": file, "held_hours": held_h, "changes": len(changed), "s": s, "d": d,
           "shared": sorted(shared)}
    if not measured:
        out["verdict"] = "unmeasured"
        out["line"] = f"tidy-first {file}: unmeasured — no held pair on this file merged yet"
        return out
    if d is None:
        out["verdict"] = "unmeasured"
        out["line"] = f"tidy-first {file}: unmeasured — no first dispatch → merge time for its changes"
        return out
    out["verdict"] = "open" if s > d else "no"
    why = (f"s = {_fmt_h(held_h)} h held on different functions ÷ {len(changed)} changes; "
           f"D = median first dispatch → merge of those {n}")
    if shared:
        why += "; shared " + " ".join(sorted(shared))
    out["line"] = (f"tidy-first {file}: {out['verdict']} — s {_fmt_h(s)} h {'>' if s > d else '≤'} "
                   f"D {_fmt_h(d)} h ({why})")
    return out


def tidy_first_file(rows, tickets, version, file):
    """The tidy-first verdict of one file: {file, verdict (open|no|unmeasured), s, d,
    held_hours, changes, shared, line}. `tickets` = `_schedule_tickets` shape
    ({id: (frontmatter row, path)}) — its `version` decides 「this version」."""
    return _tidy_first_eval(_tf_index(rows), tickets, version, file)


def tidy_first(rows, tickets, version, now=None):
    """Every file with an unended hold (no dispatch of the held ticket since the hold
    by `now`): {"held": [{file, behind, tickets}], "files": [tidy_first_file …]}."""
    index = _tf_index(rows)
    holds, disp, _m = index
    now = datetime.now(timezone.utc).timestamp() if now is None else now
    open_ = {}
    for ts, held, f, behind in holds:
        end = _first_after(disp.get(held), ts)
        if ts <= now and (end is None or end > now):
            open_.setdefault(f, {}).setdefault(behind, set()).add(held)
    held = [{"file": f, "behind": b, "tickets": sorted(ts_, key=_ticket_num_key)}
            for f in sorted(open_) for b in sorted(open_[f], key=_ticket_num_key) for ts_ in [open_[f][b]]]
    return {"held": held, "files": [_tidy_first_eval(index, tickets, version, f) for f in sorted(open_)]}


def overlap_held(root, ids, now=None):
    """T-1607: {id: behind} among `ids` — a row the PO skipped for a file overlap with a running
    ticket: an unended `hold` row of `.prdt/schedule.jsonl` (`prdt schedule hold`; ended by the
    held ticket's next `dispatch` row, as in `tidy_first`) whose `behind` still runs — a live
    dispatch marker (`_schedule_in_flight`) or an open track worktree `tracks/<behind>`. Only
    lines naming `"hold"` or a held id are parsed (the log is large). {} when none."""
    ids = {t for t in (ids or ()) if isinstance(t, str)}
    if not ids:
        return {}
    try:
        with open(Path(root) / ".prdt" / "schedule.jsonl", encoding="utf-8") as f:
            lines = f.read().splitlines()
    except (OSError, UnicodeDecodeError):
        return {}

    def rows(keep):
        for jl in lines:
            if keep(jl):
                try:
                    yield json.loads(jl)
                except ValueError:
                    continue
    holds = [h for h in _tf_index(rows(lambda jl: '"hold"' in jl))[0] if h[1] in ids]
    if not holds:
        return {}
    held_ids = {h[1] for h in holds}
    disp = _tf_index(rows(lambda jl: '"dispatch"' in jl and any(t in jl for t in held_ids)))[1]
    now = datetime.now(timezone.utc).timestamp() if now is None else now
    live, out = None, {}
    for ts, held, _f, behind in sorted(holds):
        end = _first_after(disp.get(held), ts)
        if ts > now or (end is not None and end <= now) or not TICKET_ARG_RE.fullmatch(behind):
            continue
        if live is None:
            live = set(_schedule_in_flight(root))
        if behind in live or (Path(root) / "tracks" / behind / ".git").is_file():
            out[held] = behind
    return out


def tidy_first_lines(res):
    """Text lines: per file its `held on <file> behind <T>: <T>…` lines, then its tidy-first line."""
    lines = []
    for fe in res.get("files") or []:
        for h in res.get("held") or []:
            if h["file"] == fe["file"]:
                lines.append(f"held on {h['file']} behind {h['behind']}: " + " ".join(h["tickets"]))
        lines.append(fe["line"])
    return lines
