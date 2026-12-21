# prdt CLI part `wiki` (T-1585): wiki (T-477 promote) · inbox (T-479) · feedback (T-534)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("wiki")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_wiki(args):
    root = require_root()
    if args.action == "promote":
        return wiki_promote(root, args)
    if args.action == "reindex":
        warn_live_dispatch("wiki reindex")
        _con, v, pages, mpages = rebuild_index(root)
        write_machine_index(mpages)
        print(f"reindexed: {len(pages)} wiki pages + {len(mpages)} machine, tickets ok" +
              (f", {len(v)} ticket violations (see `prdt doctor`)" if v else ""))
    elif args.action == "search":
        if not args.query:
            sys.exit("usage: prdt wiki search <query>")
        q = " ".join(args.query)
        con = open_db(root)
        refresh_project_wiki_if_stale(root, con)   # T-489: only when wiki md changed since indexed
        index_machine_wiki(con)
        rows = []
        if all(len(t) >= 3 for t in q.split()):
            try:
                rows = con.execute(
                    "SELECT name, title, snippet(wiki_fts, 2, '[', ']', '…', 12) FROM wiki_fts "
                    "WHERE wiki_fts MATCH ? ORDER BY rank LIMIT 10", (q,)).fetchall()
            except sqlite3.OperationalError:
                rows = []
        if not rows:  # short-token (trigram <3 chars) or no-hit fallback: LIKE scan
            like = f"%{q}%"
            rows = [(n, t, b[:80].replace("\n", " ")) for n, t, b in con.execute(
                "SELECT name, title, body FROM wiki_fts WHERE body LIKE ? OR title LIKE ? OR name LIKE ? LIMIT 10",
                (like, like, like))]
        for name, title, snip in rows:
            scope = ("  [machine wiki — this machine, any project on it]"
                     if name.startswith(MACHINE) else "")
            print(f"{name} — {title}{scope}\n    {snip}")
        if not rows:
            print("(no hits)")
    elif args.action == "refs":
        raw = " ".join(args.query).strip() or ("" if sys.stdin.isatty() else sys.stdin.read().strip())
        if not raw:
            sys.exit("usage: prdt wiki refs '<change_meta or [ctx] JSON>'   (or pipe it on stdin)")
        try:
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError("not an object")
        except (ValueError, TypeError) as e:
            sys.exit(f"prdt wiki refs: could not read that as JSON ({e}) — pass the `change_meta` "
                     "object, or the whole `[ctx]` object, verbatim")
        # the PO holds a `[ctx]` at dispatch time and a `change_meta` inside it;
        # taking either verbatim keeps this a copy, never a re-typing.
        cm = payload.get("change_meta") if isinstance(payload.get("change_meta"), dict) else payload
        why = {}
        cands = wiki_refs(scan_wiki(root) + scan_machine_wiki(), cm, payload.get("slug"), why)
        # T-1703 output: per chunk its address · title · size, the absolute path a
        # worker hands straight to Read (one chunk, never the whole page), and why.
        for _score, pg, ev in cands:
            scope = ("   [machine wiki — this machine, any project on it]"
                     if pg["name"].startswith(MACHINE) else "")
            print(f"{pg['name']} — {pg['title']} · {_refs_kb(pg.get('bytes') or 0)}{scope}\n"
                  f"    {Path(root, pg['path'])}\n    matched: "
                  + " · ".join(t for t, _ in ev[:5]))   # the reason, at a glance
        if not cands:
            reason = _refs_none_reason(why)
            if reason:
                print(f"(no candidate — no page shares two rare terms with these files/flags/slug; {reason})")
            else:
                print("(no candidate — no chunk in either wiki shares wording with these files/flags/slug)")
        print(REFS_NOTE)
    elif args.action == "lint":
        warns = wiki_lint(root) + wn_lint(str(root))   # T-1769: the wiki title notice table's rows and addresses
        for w in warns:
            print(f"⚠ {w}")
        print("wiki lint: clean" if not warns else f"wiki lint: {len(warns)} warning(s)")


REFS_WHY_SHOWN = 5


def _refs_none_reason(why):
    """What an empty `prdt wiki refs` is made of, or "" (T-1723: the PO read "no
    chunk shares wording" for the T-1723 files while `refs` matched 11 pages on
    its own and `wiki` sat in 46 of 148 pages — two different causes)."""
    common, lone = why.get("common") or [], why.get("lone") or []
    parts = []
    if common:
        parts.append(f"too common to count: {' · '.join(common[:REFS_WHY_SHOWN])}")
    if lone:
        shown = " · ".join(f"{p} ({t})" for p, t in lone[:REFS_WHY_SHOWN])
        more = f" +{len(lone) - REFS_WHY_SHOWN} more" if len(lone) > REFS_WHY_SHOWN else ""
        parts.append(f"one term only: {shown}{more}")
    return "; ".join(parts)


def _refs_kb(n):
    """Chunk size as `prdt wiki refs` prints it: KB, one decimal (`0.7 KB`)."""
    return f"{n / 1024:.1f} KB"


# ── wiki promote (T-477) ──────────────────────────────────────────────────────
# Project wiki → machine wiki is a MOVE. The only route before this was a hand
# copy, which left the original behind (measured 2026-08-18: four duplicate
# pairs, one machine copy shallower than the source). The project side keeps a
# pointer — never the text — so there is one place to maintain it.
PROMOTE_NAME_BAD = re.compile(r"[/\\\s]|^\.|\.\.")
PROMOTE_POINTER_MARK = "기기 위키로 옮겼어요"
PROMOTE_NAME_MAX = 200   # bytes; `<name>.md` and the temp name stay under NAME_MAX (255)


def _promote_name_bad(name):
    """T-1079: one name rule for <page> and --as — non-empty, no separator,
    space, leading dot or `..`, short enough to be a file name. T-1723: a
    chunk address `<page>/<chunk>` (exactly one `/`, one level deep) passes
    when both halves pass that rule; `/abs`, `a/b/c` and `a/` never do."""
    parts = name.split("/") if name else [""]
    return len(parts) > 2 or any(
        not part or PROMOTE_NAME_BAD.search(part) is not None
        or len(part.encode("utf-8")) > PROMOTE_NAME_MAX for part in parts)


def _display_path(p):
    try:
        return "~/" + str(Path(p).relative_to(Path.home()))
    except ValueError:
        return str(p)


def _promote_find_section(body, heading):
    """(start, end) line indexes of the section whose heading text is `heading`
    — from its heading line up to the next heading of the same or a shallower
    level. Fenced code is not scanned for headings. Returns a list so an
    ambiguous name is visible to the caller."""
    lines = body.split("\n")
    heads, fence = [], False
    for i, ln in enumerate(lines):
        if ln.lstrip().startswith("```"):
            fence = not fence
            continue
        m = None if fence else re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", ln)
        if m:
            heads.append((i, len(m.group(1)), m.group(2).strip()))
    out = []
    for k, (i, lvl, text) in enumerate(heads):
        if text != heading:
            continue
        end = len(lines)
        for j, l2, _t in heads[k + 1:]:
            if l2 <= lvl:
                end = j
                break
        out.append((i, end))
    return lines, out


def _promote_read_src(root, page):
    """T-1079: the project page's text, read without following a link —
    `docs/` and `docs/wiki/` walked with O_NOFOLLOW from a directory
    descriptor (`state_open_dir`), the page opened O_NOFOLLOW and checked
    regular by fstat. None when the page is absent; StateLinkError when any
    component is a link or not a plain file/directory (a cloned repository
    may plant `docs/wiki/x.md -> ~/elsewhere`)."""
    parts = ["docs", "wiki"] if docs_layout(root) == "legacy" else ["docs", DOCS_SHARED, "wiki"]
    chunk_dir, _sep, leaf = page.rpartition("/")   # T-1723: `<page>/<chunk>` opens `<page>/` first
    fd, problem = state_open_dir(root, parts + ([chunk_dir] if chunk_dir else []), create=False)
    if fd is None:
        where, kind = problem
        if kind == "symlink":
            raise StateLinkError(errno.ELOOP, f"{where} is a symlink — not followed")
        return None
    name = f"{leaf}.md"
    try:
        try:
            st = os.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            return None
        if stat.S_ISLNK(st.st_mode):
            raise StateLinkError(errno.ELOOP, f"docs/wiki/{name} is a symlink — not followed")
        if not stat.S_ISREG(st.st_mode):
            return None
        try:
            ffd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
        except OSError as e:
            if e.errno in (errno.ELOOP, errno.EMLINK):
                raise StateLinkError(errno.ELOOP, f"docs/wiki/{name} is a symlink — not followed") from e
            raise
        with os.fdopen(ffd, "r", encoding="utf-8") as fh:
            if not stat.S_ISREG(os.fstat(fh.fileno()).st_mode):
                return None
            return fh.read()
    finally:
        os.close(fd)


def wiki_promote(root, args):
    """`prdt wiki promote <page>[/<chunk>] [--section <heading>] [--as <machine-name>] [--yes]`.

    Moves one project page, one named section of it, or (T-1723) one chunk
    `<page>/<chunk>` of a chunk directory into the machine store under the
    same address — sibling chunks stay —
    and leaves a pointer on the project side. Never silent and never a merge:
    it always prints the plan first, refuses when the machine target exists,
    and writes only after a confirm (`--yes`, or `y` at a terminal prompt).
    One page per call — there is deliberately no batch mode."""
    if len(args.query) != 1:
        sys.exit("usage: prdt wiki promote <page>[/<chunk>] [--section <heading>] [--as <machine-name>] [--yes]")
    page = args.query[0]   # T-1723: or a chunk address `<page>/<chunk>`
    if page.startswith(MACHINE):
        sys.exit(f"prdt wiki promote: {page} is already a machine page — nothing to promote")
    # T-1079: <page> names a file inside docs/wiki/ — the same name rule as
    # --as, checked before anything is read, so `../../x` never leaves it.
    if _promote_name_bad(page):
        shown = page if len(page) <= 60 else page[:60] + "…"
        sys.exit(f"prdt wiki promote: `{shown}` is not a usable page name (empty, more than one slash, "
                 f"space, leading dot, `..`, or over {PROMOTE_NAME_MAX} bytes) — nothing was read or written")
    is_chunk = "/" in page
    if is_chunk and args.section:
        sys.exit(f"prdt wiki promote: {page} is a chunk — one case already; --section splits an "
                 "unsplit page only. Nothing was read or written.")
    src = docs_path(root, "wiki") / f"{page}.md"
    try:
        # lower(): on a case-insensitive volume (APFS) `INDEX` opens index.md
        text = (None if page.split("/")[0].lower() in ("index", "inbox", "log")
                else _promote_read_src(root, page))
    except StateLinkError as e:
        sys.exit(f"refused: {e.strerror} — promote reads and rewrites only a plain file "
                 "inside docs/wiki/. Nothing was read or written.")
    if text is None:
        sys.exit(f"prdt wiki promote: no project wiki page `{page}` (looked for docs/wiki/{page}.md)")
    target = args.as_name or page
    if (_promote_name_bad(target)
            or target.split("/")[0].lower() in ("index", "inbox", "log", *MACHINE_WIKI_RESERVED)):
        shown = target if len(target) <= 60 else target[:60] + "…"
        sys.exit(f"prdt wiki promote: `{shown}` is not a usable page name (empty, more than one slash, "
                 f"space, leading dot, `..`, over {PROMOTE_NAME_MAX} bytes; not index/inbox/log/feedback)")
    if ("/" in target) != is_chunk:   # T-1723: a chunk lands as a chunk, a page as a page
        sys.exit(f"prdt wiki promote: --as `{target}` — a chunk moves to a chunk address "
                 "(<page>/<chunk>), a page to a page name. Nothing was written.")
    mroot = machine_wiki_root()
    dest = mroot / f"{target}.md"
    fm, body = parse_frontmatter_text(text)
    if fm.get("promoted_to"):
        sys.exit(f"prdt wiki promote: docs/wiki/{page}.md is already a pointer to "
                 f"{fm['promoted_to']} — nothing to move")
    ref = MACHINE + target
    if dest.exists():
        sys.exit(f"refused: machine page {ref} already exists ({_display_path(dest)}). "
                 "Nothing was written — promote never overwrites or merges. Pick another "
                 f"name with `--as <name>`, or reconcile the two by hand and then delete "
                 f"the project copy.")
    for idx_path, label in ((docs_path(root, "wiki") / "index.md", "docs/wiki/index.md"),
                            (mroot / "index.md", f"machine wiki index ({_display_path(mroot / 'index.md')})")):
        if os.path.islink(idx_path):   # T-1079: the rebuild after the move would write through it
            sys.exit(f"refused: {label} is a symlink — promote rewrites both wiki indexes and "
                     "never follows a link. Nothing was written.")
    if "/" in target:   # T-1723: the machine chunk directory `<page>/`
        mdir = dest.parent
        if os.path.islink(mdir) or (mdir.exists() and not mdir.is_dir()):
            sys.exit(f"refused: machine chunk directory {_display_path(mdir)} is a link or not a "
                     "directory — promote never writes through it. Nothing was written.")
        flat = mroot / f"{mdir.name}.md"
        if flat.exists():
            sys.exit(f"refused: machine page {MACHINE}{mdir.name} is a single file "
                     f"({_display_path(flat)}) — a chunk beside it would give "
                     "one page two shapes. Nothing was written; split that page first or pick "
                     "another name with `--as <page>/<chunk>`.")
    pointer_line = f"→ {PROMOTE_POINTER_MARK}: [[{ref}]] ({_display_path(dest)})"
    if args.section:
        full_lines, found = _promote_find_section(text, args.section)
        if not found:
            sys.exit(f"prdt wiki promote: no section headed `{args.section}` in docs/wiki/{page}.md")
        if len(found) > 1:
            sys.exit(f"prdt wiki promote: `{args.section}` heads {len(found)} sections in "
                     f"docs/wiki/{page}.md — ambiguous, nothing was written")
        a, b = found[0]
        moved = full_lines[a:b]
        while moved and not moved[-1].strip():
            moved.pop()
        if any(PROMOTE_POINTER_MARK in l for l in moved[1:3]):
            sys.exit(f"prdt wiki promote: section `{args.section}` is already a pointer — nothing to move")
        mtext = (f"---\ntitle: {args.section}\ntype: {fm.get('type') or page.split('--')[0]}\n"
                 f"status: live\nversion: \nlinks: []\n---\n\n" + "\n".join(moved) + "\n")
        new_lines = full_lines[:a + 1] + ["", pointer_line, ""] + full_lines[b:]
        ptext = "\n".join(new_lines)
        ptext = re.sub(r"\n{3,}", "\n\n", ptext)
        what = f"section `{args.section}` of docs/wiki/{page}.md ({len(moved)} lines)"
    else:
        moved = text.rstrip("\n").split("\n")
        mtext = text
        title = fm.get("title") or page
        ptext = (f"---\ntitle: {title}\ntype: {fm.get('type') or page.split('--')[0]}\n"
                 f"status: live\nversion: {fm.get('version') or ''}\npromoted_to: {ref}\n"
                 f"links: [{ref}]\n---\n\n# {title}\n\n{pointer_line}\n")
        what = (f"chunk docs/wiki/{page}.md ({len(moved)} lines; sibling chunks stay)" if is_chunk
                else f"whole page docs/wiki/{page}.md ({len(moved)} lines)")
    print(f"promote plan — {what}")
    print(f"  from : project wiki  docs/wiki/{page}.md")
    print(f"  to   : machine wiki  {ref}  ({_display_path(dest)})  [new page]")
    print(f"  left on the project side: {pointer_line}")
    if not args.yes:
        if sys.stdin.isatty():
            ok = input("move it now? [y/N] ").strip().lower() in ("y", "yes")
        else:
            ok = False
        if not ok:
            print("not confirmed — nothing was written. Re-run with --yes once the user has "
                  "confirmed this move.", file=sys.stderr)
            sys.exit(2)
    warn_live_dispatch("wiki promote")
    new_dir = not dest.parent.exists()
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with open(dest, "x", encoding="utf-8") as fh:   # exclusive: a race never overwrites
            fh.write(mtext)
    except FileExistsError:
        sys.exit(f"refused: machine page {ref} appeared while promoting — nothing was written")
    try:
        state_write(root, src, ptext, create_dirs=False)   # T-1079: a link swapped in now is refused
    except OSError as e:
        dest.unlink()
        if new_dir and dest.parent != mroot:
            dest.parent.rmdir()
        sys.exit(f"prdt wiki promote: could not rewrite the project page ({e}) — machine "
                 "page rolled back, nothing moved")
    note_docs_write(src, text, ptext)
    _con, _v, pages, mpages = rebuild_index(root)
    write_machine_index(mpages)
    print(f"promoted: {what} → {ref}")
    print(f"--- project side: docs/wiki/{page}.md ---\n{ptext.rstrip()}")
    print(f"--- machine side: {_display_path(dest)} ---\n{mtext.rstrip()}")
    print(f"indexes rebuilt: {len(pages)} project pages + {len(mpages)} machine pages")


# ── inbox (T-479) — one-line recommendations between projects on this machine ─
# One machine store, `$PRDT_HOME/inbox.md`, one line per recommendation naming
# the RECEIVING project's slug. A project never writes into another project's
# files: the sender appends here, the receiver's PO sees its own lines at
# session start (prdt-inbox-inject.sh) and decides each one — `adopt` or
# `decline` marks the line, it is then no longer delivered, and the marked line
# stays as the trace that refuses the same (to, text) being sent again. Nothing
# is applied anywhere: adopting is the receiving PO's own follow-up.
# Bounded: every write drops decided lines older than INBOX_DECIDED_KEEP_DAYS
# and undecided ones older than INBOX_OPEN_KEEP_DAYS (a project nobody opened in
# half a year); a future date counts as expired. Open lines are capped per
# addressee and per sender→addressee pair. A store that is not exactly what
# `prdt inbox` writes (bad UTF-8, a malformed line, a duplicate id) is corrupt:
# no write touches it and the hook delivers nothing. Deliberately not built: broadcast / no-addressee lines, replies
# or threads, a project registry, a live SendMessage nudge, any cross-project
# wiki — see T-479 outcome.
INBOX_LINE_RE = re.compile(
    r"^- (r-[0-9a-f]{8}) · to: (\S+) · from: (\S+) · sent: (\d{4}-\d{2}-\d{2}) · "
    r"(open|adopted \d{4}-\d{2}-\d{2}|declined \d{4}-\d{2}-\d{2}) · (.*)$")
INBOX_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
INBOX_TEXT_MAX = 300
INBOX_DECIDED_KEEP_DAYS = 90
INBOX_OPEN_KEEP_DAYS = 180
# Open lines are capped so one session start stays small: at most 10 waiting
# for one project, at most 3 of them from one sender. Worst case the hook
# renders 10 × 400 chars + its fixed preamble — see prdt-inbox.test.ts.
INBOX_OPEN_PER_ADDRESSEE = 10
INBOX_OPEN_PER_PAIR = 3
INBOX_HEADER_PROSE = "Written only by `prdt inbox`; one line per recommendation, addressed by project slug."
INBOX_HEADER = ("# prdt inbox — one-line recommendations between projects on this machine\n\n"
                + INBOX_HEADER_PROSE + "\n\n")


def inbox_path():
    return prdt_home() / "inbox.md"


def project_slug(root):
    """The name another project addresses this one by: the EXPLICIT `slug` in
    `.prdt/config.json`, else None. A directory name is never an address (two
    checkouts named `shared` would both answer to it, T-975); the session-start
    hook resolves it the same way."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    s = cfg.get("slug") if isinstance(cfg, dict) else None
    return s if isinstance(s, str) and s else None


def _inbox_slug_claimants(slug, root):
    """Distinct project roots on this machine that declare `slug`. The only
    machine-wide project knowledge prdt keeps is the `project_root` of the
    dispatch markers under `$PRDT_HOME/run/dispatches/` (no registry is added),
    so this sees THIS root plus every project that dispatched on this machine
    within the markers' retention (~24 h after a dispatch stops)."""
    roots = {os.path.realpath(root)}
    d = prdt_home() / "run" / "dispatches"
    if d.is_dir():
        for f in d.glob("*.json"):
            try:
                pr = (json.loads(f.read_text(encoding="utf-8")) or {}).get("project_root")
            except Exception:
                continue
            if isinstance(pr, str) and pr:
                roots.add(os.path.realpath(pr))
    return {r for r in roots if project_slug(r) == slug}


def _inbox_row_problem(r):
    """Why a parsed row could not have been written by `prdt inbox` (None = fine)."""
    for k in ("to", "from"):
        if not INBOX_SLUG_RE.fullmatch(r[k]):
            return f"row {r['id']} has an invalid `{k}` slug"
    for d in (r["sent"], r["decided"]):
        if d:
            try:
                datetime.strptime(d, "%Y-%m-%d")
            except ValueError:
                return f"row {r['id']} has an invalid date"
    t = r["text"]
    if not t or len(t) > INBOX_TEXT_MAX or t != " ".join(one_line(t).split()):
        return f"row {r['id']} has text no `prdt inbox send` could write"
    return None


def _inbox_read():
    """(rows, problem) — rows are dicts in file order. `problem` (None = clean)
    names why the store is corrupt: it does not decode as UTF-8, a line is
    neither header prose nor a well-formed row, or an id appears twice. A
    corrupt store yields NO rows and is never rewritten (`_inbox_load`); the
    session-start hook applies the same rules and then delivers nothing."""
    try:
        text = inbox_path().read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], None
    except UnicodeDecodeError as e:
        return [], f"is not valid UTF-8 (byte offset {e.start})"
    except OSError as e:
        return [], f"cannot be read ({e.strerror or type(e).__name__})"
    rows, seen = [], set()
    for n, ln in enumerate(text.split("\n"), 1):
        m = INBOX_LINE_RE.match(ln)
        if not m:
            if ln == "" or ln.startswith("# ") or ln == INBOX_HEADER_PROSE:
                continue
            return [], f"has a malformed line {n}"
        st = m.group(5)
        r = {"id": m.group(1), "to": m.group(2), "from": m.group(3), "sent": m.group(4),
             "state": st.split(" ")[0], "decided": st.split(" ")[1] if " " in st else "",
             "text": m.group(6)}
        bad = _inbox_row_problem(r)
        if bad:
            return [], f"line {n}: {bad}"
        if r["id"] in seen:
            return [], f"line {n}: id {r['id']} appears twice"
        seen.add(r["id"])
        rows.append(r)
    return rows, None


def _inbox_load():
    """Rows for a write — exits (refusing the write) when the store is corrupt."""
    rows, problem = _inbox_read()
    if problem:
        sys.exit(f"refused: the inbox store {inbox_path()} {problem} — it is left exactly as it is; "
                 "nothing was written. Repair or remove that file by hand.")
    return rows


def _inbox_render(r):
    st = r["state"] if r["state"] == "open" else f"{r['state']} {r['decided']}"
    return f"- {r['id']} · to: {r['to']} · from: {r['from']} · sent: {r['sent']} · {st} · {r['text']}"


def _inbox_expired(r, today):
    """A date in the future is expired too — a planted `sent: 2099-…` can never
    outlive the age bound. The session-start hook applies the same rule."""
    def age(d):
        return (today - datetime.strptime(d, "%Y-%m-%d").date()).days
    if age(r["sent"]) < 0 or (r["decided"] and age(r["decided"]) < 0):
        return True
    if r["state"] == "open":
        return age(r["sent"]) > INBOX_OPEN_KEEP_DAYS
    return age(r["decided"]) > INBOX_DECIDED_KEEP_DAYS


def _inbox_prune(rows, today):
    return [r for r in rows if not _inbox_expired(r, today)]


def _inbox_write(rows):
    p = inbox_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(p, INBOX_HEADER + "".join(_inbox_render(r) + "\n" for r in rows))


@contextlib.contextmanager
def _inbox_lock():
    p = prdt_home() / "inbox.md.lock"
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def cmd_inbox(args):
    """`prdt inbox [list]` · `send <project-slug> <text…>` · `adopt <id>` ·
    `decline <id>` — see the T-479 block above."""
    root = require_root()
    me = project_slug(root)
    today = datetime.now(timezone.utc).date()
    action = args.action or "list"
    if me is None:
        sys.exit("refused: this project has no `slug` in .prdt/config.json — the inbox addresses a project only by "
                 'an explicit slug (a directory name can collide); set `"slug": "<name>"` there. Nothing was read or written')
    for a in args.rest:
        try:
            a.encode("utf-8")
        except UnicodeEncodeError:
            sys.exit("refused: an argument is not valid UTF-8 text — nothing was read or written")
    if action == "list":
        rows, problem = _inbox_read()
        if problem:
            sys.exit(f"the inbox store {inbox_path()} {problem} — nothing is delivered from it "
                     "and no write will touch it. Repair or remove that file by hand.")
        mine = [r for r in rows if r["to"] == me and r["state"] == "open" and not _inbox_expired(r, today)]
        for r in mine:
            print(f"{r['id']} · from {r['from']} · {r['sent']} · {r['text']}")
        if not mine:
            print(f"(no open recommendation addressed to {me})")
        return
    if action == "send":
        if len(args.rest) < 2:
            sys.exit("usage: prdt inbox send <project-slug> <one-line recommendation>  "
                     "(a line always names ONE receiving project — there is no broadcast)")
        to, text = args.rest[0], " ".join(one_line(" ".join(args.rest[1:])).split())
        if not INBOX_SLUG_RE.fullmatch(me):
            sys.exit(f"refused: this project's slug `{safe_label(me, limit=40)}` is not a valid project slug "
                     "(letters, digits, `.`, `_`, `-`; ≤64) — fix `slug` in .prdt/config.json; nothing was sent")
        if not INBOX_SLUG_RE.fullmatch(to):
            sys.exit(f"refused: `{safe_label(to, limit=40)}` is not a project slug — name one receiving "
                     "project (its .prdt/config.json `slug`); there is no broadcast")
        for who, label in ((me, "this project's"), (to, "the addressee's")):
            if len(_inbox_slug_claimants(who, root)) > 1:
                sys.exit(f"refused: the slug `{safe_label(who, limit=40)}` ({label}) is declared by more than one project "
                         "on this machine, so the address is ambiguous — give each project its own `slug` in "
                         ".prdt/config.json; nothing was sent")
        if to == me:
            sys.exit(f"refused: {me} is this project — write it to your own docs/wiki/inbox.md instead")
        if not text:
            sys.exit("refused: empty recommendation")
        if len(text) > INBOX_TEXT_MAX:
            sys.exit(f"refused: {len(text)} chars — a recommendation is ONE line (≤{INBOX_TEXT_MAX}); "
                     "point at a file or ticket for the detail")
        rid = "r-" + hashlib.sha256(f"{to}\n{text}".encode("utf-8")).hexdigest()[:8]
        with _inbox_lock():
            rows = _inbox_prune(_inbox_load(), today)
            dup = next((r for r in rows if r["id"] == rid), None)
            if dup:
                why = ("is already waiting for it" if dup["state"] == "open"
                       else f"{dup['state']} it on {dup['decided']}")
                sys.exit(f"refused: the same line to {to} exists — {to} {why} ({rid}); not sent again")
            waiting = [r for r in rows if r["to"] == to and r["state"] == "open"]
            if len(waiting) >= INBOX_OPEN_PER_ADDRESSEE:
                # T-1716: name the blocking ids (at most 10, then a count) so the sender can point at them
                shown = " · ".join(r["id"] for r in waiting[:INBOX_OPEN_PER_ADDRESSEE])
                more = len(waiting) - INBOX_OPEN_PER_ADDRESSEE
                if more > 0:
                    shown += f" (+{more} more)"
                sys.exit(f"refused: {to} already has {len(waiting)} open recommendations "
                         f"(cap {INBOX_OPEN_PER_ADDRESSEE}): {shown} "
                         f"— not sent until {to} decides some")
            mine = [r["id"] for r in waiting if r["from"] == me]
            if len(mine) >= INBOX_OPEN_PER_PAIR:
                sys.exit(f"refused: {to} already has {INBOX_OPEN_PER_PAIR} open recommendations from {me} "
                         f"(cap {INBOX_OPEN_PER_PAIR}): {' · '.join(mine)} — not sent until {to} decides one; "
                         f"ask the user to pass this line to {to}'s PO")
            rows.append({"id": rid, "to": to, "from": me, "sent": today.isoformat(),
                         "state": "open", "decided": "", "text": text})
            _inbox_write(rows)
        print(f"sent {rid} → {to}: {text}")
        print(f"{to}'s PO sees it on its next prompt (an open session) or at its next session start; it decides adoption there.")
        return
    if action in ("adopt", "decline"):
        if len(args.rest) != 1:
            sys.exit(f"usage: prdt inbox {action} <id>")
        rid = args.rest[0]
        with _inbox_lock():
            rows = _inbox_load()
            r = next((x for x in rows if x["id"] == rid), None)
            if not r or r["to"] != me:
                sys.exit(f"refused: no recommendation {safe_label(rid, limit=20)} addressed to {me}")
            if r["state"] != "open":
                sys.exit(f"{rid} was already {r['state']} on {r['decided']} — nothing changed")
            r["state"], r["decided"] = ("adopted" if action == "adopt" else "declined"), today.isoformat()
            _inbox_write(_inbox_prune(rows, today))
        print(f"{r['state']} {rid} (from {r['from']}): {r['text']}")
        print("no longer delivered at session start." + (
            " Adopting applied nothing — record it in docs/wiki/inbox.md or a ticket."
            if action == "adopt" else " The trace refuses the same line being sent again."))
        return


# ── feedback (T-534) — persona-behaviour complaints, counted across projects ──
# One machine ledger, `$PRDT_HOME/wiki/feedback.md`: one row per occurrence of
# a user's complaint about how a persona conducts itself, as captured in a
# ticket body of the project that records it. The count per persona/pattern
# crosses every project on this machine — persona habit is canonical, so a
# first occurrence elsewhere is the same habit's first occurrence. Every
# occurrence from the second on prints the trigger to the PO recording it; proposing the rule is
# that PO's (inject-edit → the user approves). This command writes the ledger
# and nothing else.
# The ledger is a reserved NON-page name in the machine store: every wiki
# surface skips it (`MACHINE_WIKI_RESERVED`), so no project's doctor, lint,
# search, refs, index, promote or Retro ever walks another project's rows for a
# verdict — rows are dated facts owned by the project that wrote them (T-526).
# Sameness is the PO's judgment, made by reusing a pattern key: a new key for a
# persona that already has keys is refused unless `--new-pattern`, and the
# refusal shows the existing keys with their words. Strict store, as inbox: a
# file that is not exactly what `prdt feedback` writes refuses every write.
# Deliberately not built: aging (a repeat months later must still count), an
# adopted/resolved state, fuzzy matching, a session-start hook, writing a row
# in another project's name.
FEEDBACK_PERSONAS = ("po", "designer", "developer", "qa")
FEEDBACK_PATTERN_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
FEEDBACK_TICKET_RE = re.compile(r"^T-[A-Za-z0-9-]{1,40}$")
FEEDBACK_LINE_RE = re.compile(
    r"^- (f-[0-9a-f]{8}) · persona: (po|designer|developer|qa) · pattern: (\S+) · project: (\S+) · "
    r"ticket: (\S+) · recorded: (\d{4}-\d{2}-\d{2}) · (.*)$")
FEEDBACK_QUOTE_MAX = 300
# A quote proves the capture only if it could not sit in the ticket body by
# chance: at least 2 words and 6 non-space characters. One word ("말", "말투")
# or a 1–5 character fragment matches almost any Korean ticket body; the
# shortest real complaint on record, "막 감성 챙기려는 말투 같다" (T-086), is
# 5 words / 11 characters, and a minimal one ("말투가 이상해") still passes.
FEEDBACK_QUOTE_MIN_WORDS = 2
FEEDBACK_QUOTE_MIN_CHARS = 6
FEEDBACK_TRIGGER_AT = 2
FEEDBACK_HEADER_PROSE = ("Written only by `prdt feedback record`; one row per occurrence of a user's complaint "
                         "about a persona's behaviour, quoted from the recording project's ticket.")
FEEDBACK_HEADER = ("# prdt feedback ledger — persona-behaviour complaints, counted across projects on this machine\n\n"
                   + FEEDBACK_HEADER_PROSE + "\n\n")


def feedback_path():
    return machine_wiki_root() / "feedback.md"


def _feedback_norm(text):
    return " ".join(one_line(text).split())


def _feedback_read():
    """(rows, problem) — same corruption rules as `_inbox_read`."""
    try:
        text = feedback_path().read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], None
    except UnicodeDecodeError as e:
        return [], f"is not valid UTF-8 (byte offset {e.start})"
    except OSError as e:
        return [], f"cannot be read ({e.strerror or type(e).__name__})"
    rows, seen = [], set()
    for n, ln in enumerate(text.split("\n"), 1):
        m = FEEDBACK_LINE_RE.match(ln)
        if not m:
            if ln == "" or ln.startswith("# ") or ln == FEEDBACK_HEADER_PROSE:
                continue
            return [], f"has a malformed line {n}"
        r = dict(zip(("id", "persona", "pattern", "project", "ticket", "recorded", "quote"), m.groups()))
        if not (FEEDBACK_PATTERN_RE.fullmatch(r["pattern"]) and INBOX_SLUG_RE.fullmatch(r["project"])
                and FEEDBACK_TICKET_RE.fullmatch(r["ticket"]) and r["quote"]
                and len(r["quote"]) <= FEEDBACK_QUOTE_MAX and r["quote"] == _feedback_norm(r["quote"])):
            return [], f"has a malformed line {n}"
        try:
            datetime.strptime(r["recorded"], "%Y-%m-%d")
        except ValueError:
            return [], f"has a malformed line {n} (date)"
        if r["id"] in seen:
            return [], f"line {n}: id {r['id']} appears twice"
        seen.add(r["id"])
        rows.append(r)
    return rows, None


def _feedback_load():
    rows, problem = _feedback_read()
    if problem:
        sys.exit(f"refused: the feedback ledger {feedback_path()} {problem} — it is left exactly as it is; "
                 "nothing was written. Repair or remove that file by hand.")
    return rows


def _feedback_render(r):
    return (f"- {r['id']} · persona: {r['persona']} · pattern: {r['pattern']} · project: {r['project']} · "
            f"ticket: {r['ticket']} · recorded: {r['recorded']} · {r['quote']}")


@contextlib.contextmanager
def _feedback_lock():
    p = machine_wiki_root() / "feedback.md.lock"
    note_home_write(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def _feedback_tally(rows):
    n = len(rows)
    k = len({r["project"] for r in rows})
    return (f"{n} occurrence{'s' if n != 1 else ''} across {k} project{'s' if k != 1 else ''}")


def _feedback_patterns(rows):
    """{(persona, pattern): [rows]} in first-seen order."""
    out = {}
    for r in rows:
        out.setdefault((r["persona"], r["pattern"]), []).append(r)
    return out


def _feedback_row_line(r):
    return f"  {r['project']} · {r['ticket']} · {r['recorded']} · \"{r['quote']}\""


def _feedback_turn_text(turn, tbody):
    """The faulted turn's request (T-1711): `--turn` when given, else the first line under the ticket's
    `## Request` heading. Empty = no draft."""
    if turn and turn.strip():
        return turn
    m = re.search(r"^#{1,6}[ \t]*request[ \t]*$\n+(?P<line>(?!#)\S[^\n]*)", tbody or "", re.IGNORECASE | re.MULTILINE)
    return m.group("line") if m else ""


def _feedback_case_draft(root, args, tbody, persona, pattern, quote, rid, project, ticket):
    """Lines to print after a recorded occurrence: the case draft written as a ledger candidate. Never raises and
    never blocks the record — no faulted-turn text or no ledger → no lines; any failure → one note line."""
    try:
        turn = _feedback_turn_text(getattr(args, "turn", None), tbody)
        d = cases_candidate_add(root, persona, pattern, quote, turn, rid, project, ticket)
        if d is None:
            return []
        mt = load_messages()
        return [msg(mt, "feedback.draft.head", id=d["id"]), msg(mt, "feedback.draft.request", text=d["request"]),
                msg(mt, "feedback.draft.grading", text=d["grading"]), msg(mt, "feedback.draft.guards", text=d["guards"]),
                msg(mt, "feedback.draft.note")]
    except Exception as e:                       # the complaint is already written; a draft must not undo or fail it
        return [msg(load_messages(), "feedback.draft.failed", why=getattr(e, "key", e.__class__.__name__))]


def cmd_feedback(args):
    """`prdt feedback record <persona> <pattern> --ticket T-NNN --quote '<verbatim>' [--new-pattern]`
    · `prdt feedback list [<persona>]` — see the T-534 block above."""
    root = require_root()
    for a in [*args.rest, args.ticket or "", args.quote or ""]:
        try:
            a.encode("utf-8")
        except UnicodeEncodeError:
            sys.exit("refused: an argument is not valid UTF-8 text — nothing was read or written")
    action = args.action or "list"
    if action == "list":
        if len(args.rest) > 1 or (args.rest and args.rest[0] not in FEEDBACK_PERSONAS):
            sys.exit(f"usage: prdt feedback list [{'|'.join(FEEDBACK_PERSONAS)}]")
        rows, problem = _feedback_read()
        if problem:
            sys.exit(f"the feedback ledger {feedback_path()} {problem} — no write will touch it. "
                     "Repair or remove that file by hand.")
        pats = {k: v for k, v in _feedback_patterns(rows).items() if not args.rest or k[0] == args.rest[0]}
        for (persona, pattern), rs in pats.items():
            print(f"{persona}/{pattern} · {_feedback_tally(rs)}")
            for r in rs:
                print(_feedback_row_line(r))
        if not pats:
            print("(no recorded persona feedback)")
        return
    # record
    if len(args.rest) != 2 or not args.ticket or not args.quote:
        sys.exit("usage: prdt feedback record <persona> <pattern> --ticket T-NNN --quote '<the user's words, "
                 "verbatim from that ticket>' [--new-pattern]")
    persona, pattern = args.rest
    if persona not in FEEDBACK_PERSONAS:
        sys.exit(f"refused: `{safe_label(persona, limit=20)}` is not a persona ({' · '.join(FEEDBACK_PERSONAS)})")
    if not FEEDBACK_PATTERN_RE.fullmatch(pattern):
        sys.exit(f"refused: `{safe_label(pattern, limit=50)}` is not a pattern key "
                 "(lowercase letters, digits, `-`; 2–48 chars)")
    me = project_slug(root)
    if me is None or not INBOX_SLUG_RE.fullmatch(me):
        sys.exit("refused: this project has no valid `slug` in .prdt/config.json — a row names its project by "
                 "that slug; set `\"slug\": \"<name>\"` there. Nothing was written")
    if len(_inbox_slug_claimants(me, root)) > 1:
        sys.exit(f"refused: the slug `{me}` is declared by more than one project on this machine — give each "
                 "project its own `slug` in .prdt/config.json; nothing was written")
    tid = args.ticket
    tpath = None
    if FEEDBACK_TICKET_RE.fullmatch(tid):
        tpath = next((p for row, p, _ in (scan_tickets(root) or []) if row["id"] == tid and p.stem == tid), None)
    if tpath is None:
        sys.exit(f"refused: no ticket `{safe_label(tid, limit=40)}` in this project — the occurrence is recorded "
                 "against the ticket whose body holds the user's words")
    quote = _feedback_norm(args.quote)
    if not quote or len(quote) > FEEDBACK_QUOTE_MAX:
        sys.exit(f"refused: the quote is empty or over {FEEDBACK_QUOTE_MAX} chars — quote the complaint itself")
    if (len(quote.split()) < FEEDBACK_QUOTE_MIN_WORDS
            or len(quote.replace(" ", "")) < FEEDBACK_QUOTE_MIN_CHARS):
        sys.exit(f"refused: the quote is too short to prove the capture — quote the complaint as a phrase "
                 f"(at least {FEEDBACK_QUOTE_MIN_WORDS} words and {FEEDBACK_QUOTE_MIN_CHARS} non-space characters)")
    _fm, tbody = parse_frontmatter(tpath)
    if quote not in _feedback_norm(tbody):
        sys.exit(f"refused: that quote is not in the body of {tpath.relative_to(root)} verbatim — record the user's "
                 "own words as the ticket body holds them (write them into the ticket first if they are not there); "
                 "frontmatter does not count")
    rid = "f-" + hashlib.sha256(f"{persona}/{pattern}/{me}/{tid}".encode("utf-8")).hexdigest()[:8]
    with _feedback_lock():
        rows = _feedback_load()
        pats = _feedback_patterns(rows)
        if any(r["id"] == rid for r in rows):
            rs = pats[(persona, pattern)]
            print(f"already recorded: {persona}/{pattern} · {me} · {tid} ({rid}) — count unchanged, {_feedback_tally(rs)}")
            return
        others = [(k, v) for k, v in pats.items() if k[0] == persona and k[1] != pattern]
        if (persona, pattern) not in pats and others and not args.new_pattern:
            lines = [f"refused: `{pattern}` is a new pattern for {persona}, which already has these — if this "
                     "complaint is the same behaviour, record it under that key; if it is genuinely another, "
                     "pass --new-pattern. Nothing was written."]
            for (_p, k), rs in others:
                lines.append(f"  {persona}/{k} · {_feedback_tally(rs)} · first: {rs[0]['project']} · {rs[0]['ticket']} · "
                             f"\"{rs[0]['quote']}\"")
            sys.exit("\n".join(lines))
        row = {"id": rid, "persona": persona, "pattern": pattern, "project": me, "ticket": tid,
               "recorded": datetime.now(timezone.utc).date().isoformat(), "quote": quote}
        rows.append(row)
        p = feedback_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, FEEDBACK_HEADER + "".join(_feedback_render(r) + "\n" for r in rows))
    rs = pats.get((persona, pattern), []) + [row]
    draft = _feedback_case_draft(root, args, tbody, persona, pattern, quote, rid, me, tid)
    if len(rs) < FEEDBACK_TRIGGER_AT:
        print(f"recorded {rid}: {persona}/{pattern} · {me} · {tid} — 1 occurrence; the trigger fires "
              f"at {FEEDBACK_TRIGGER_AT}, no proposal (one occurrence is an inbox line, not a rule)")
        print("\n".join(draft)) if draft else None
        return
    print(f"recorded {rid}: {persona}/{pattern} · {me} · {tid}")
    print("\n".join(draft)) if draft else None
    print(f"recurrence trigger — {persona}/{pattern}: {_feedback_tally(rs)}")
    for r in rs:
        print(_feedback_row_line(r))
    print("Proposing a rule for this is the PO's next step: quadrant + persona + a line drafted by designer "
          "inject-edit, put to the user — written only after the user confirms. This command wrote only the ledger.")


# T-1769: the wiki title notice reader — `prdt wiki lint` (wn_lint) and the PO's ticket-write moment
# (tickets_prior.py `_prior_hook`) call it; the hooks carry the same fragment.
# ---- shared wiki_notice.py (generated from scripts/hooks/shared/wiki_notice.py: edit there, then run splice.py) ----
import fnmatch, json, os, re

# T-1769: the wiki title notice. The trigger table `docs/_shared/wiki-notice.md` (old layout: docs/wiki-notice.md)
# names, per row, a kind · trigger(s) · where (cmd rows) · wiki chunk addresses · record. A moment's inputs (file
# paths, ticket feature, stage, slug, written text, a Bash command) select rows; the line names ≤3 of their
# addresses not yet shown this session. Every reader here fails open: an unreadable table is no rows.
WN_KINDS = ("path", "feature", "stage", "slug", "text", "cmd")
WN_MAX = 3
WN_HEAD = "[prdt wiki] May bear on this work; Read one only if it does: "
WN_MACHINE = "machine:"
WN_ADDR_RE = re.compile(r"^(?:machine:)?[a-z]+--[^\s/{},`|]+(?:/[^\s/{},`|]+)?$")
WN_STOP = {"packages", "package", "src", "lib", "docs", "md", "ts", "tsx", "js", "mjs", "py", "sh", "json", "the"}


def wn_root(*starts):
    """The project root: the OUTERMOST dir holding .prdt/po-state.json above the first start that has one."""
    for d in starts:
        if not (isinstance(d, str) and d.startswith("/")):
            continue
        root, d = None, os.path.normpath(d)
        while d and d != "/":
            if os.path.isfile(os.path.join(d, ".prdt", "po-state.json")):
                root = d
            d = os.path.dirname(d)
        if root:
            return root
    return None


def wn_table_path(root):
    shared = os.path.join(root, "docs", "_shared")
    return os.path.join(shared, "wiki-notice.md") if os.path.isdir(shared) else os.path.join(root, "docs", "wiki-notice.md")


def wn_wiki_label(root):
    return "docs/_shared/wiki/" if os.path.isdir(os.path.join(root, "docs", "_shared")) else "docs/wiki/"


def _wn_cells(line):
    cells, cur, i, s = [], [], 0, line.strip()
    if s.startswith("|"):
        s = s[1:]
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s) and s[i + 1] == "|":
            cur.append("|"); i += 2; continue
        if s[i] == "|":
            cells.append("".join(cur).strip()); cur = []; i += 1; continue
        cur.append(s[i]); i += 1
    if "".join(cur).strip():
        cells.append("".join(cur).strip())
    return cells


def _wn_unquote(t):
    t = t.strip()
    return t[1:-1] if len(t) >= 2 and t[0] == "`" and t[-1] == "`" else t


def _wn_triggers(cell):
    """A trigger cell → triggers: split on `|` (written `\\|`), each piece's backtick taken off either side, so
    one span `a\\|b` and two spans `a` \\| `b` read alike."""
    out = []
    for t in cell.split("|"):
        t = t.strip()
        t = t[1:] if t.startswith("`") else t
        t = (t[:-1] if t.endswith("`") else t).strip()
        if t:
            out.append(t)
    return out


def wn_addresses(cell):
    """An address cell → addresses: backticked or bare items split on `,` and spaces outside braces;
    `prefix/{a,b}` expands to `prefix/a`, `prefix/b`."""
    out, items, depth, cur = [], [], 0, []
    for ch in cell.replace("`", " "):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        if depth <= 0 and (ch == "," or ch.isspace()):
            if cur:
                items.append("".join(cur)); cur = []
            continue
        cur.append(ch)
    if cur:
        items.append("".join(cur))
    for it in items:
        m = re.fullmatch(r"(.*)\{([^{}]*)\}(.*)", it)
        out += [m.group(1) + x.strip() + m.group(3) for x in m.group(2).split(",") if x.strip()] if m else [it]
    return out


def wn_rows(root, problems=None):
    """The table's rows [{kind, triggers[], where, addrs[], record, line}]; [] when the file is missing or
    unreadable. `problems` (a list) collects a line per malformed row (prdt wiki lint)."""
    try:
        with open(wn_table_path(root), encoding="utf-8") as f:
            lines = f.read().split("\n")
    except Exception:
        return []
    rows = []
    for n, ln in enumerate(lines, 1):
        if not ln.lstrip().startswith("|"):
            continue
        c = _wn_cells(ln)
        if not c or c[0].lower() == "kind" or set("".join(c)) <= set("-: "):
            continue
        if len(c) < 5:
            if problems is not None:
                problems.append("line %d: %d cells, want kind | trigger | where | addresses | record" % (n, len(c)))
            continue
        kind = c[0].lower()
        trig = _wn_triggers(c[1])
        addrs = wn_addresses(c[3])
        bad = [a for a in addrs if not WN_ADDR_RE.match(a)]
        if problems is not None:
            if kind not in WN_KINDS:
                problems.append("line %d: kind %r is not one of %s" % (n, kind, " · ".join(WN_KINDS)))
            if not trig or not addrs:
                problems.append("line %d: a row needs a trigger and an address" % n)
            problems += ["line %d: trigger %r keeps a backtick" % (n, t) for t in trig if "`" in t]
            if not c[4].strip(" -"):
                problems.append("line %d: no record (the rule # or case id this row comes from)" % n)
            problems += ["line %d: %r is not a wiki chunk address" % (n, a) for a in bad]
        if kind in WN_KINDS and trig and addrs and not bad:
            rows.append({"kind": kind, "triggers": trig, "where": _wn_unquote(c[2]).strip(" -"),
                         "addrs": addrs, "record": c[4], "line": n})
    return rows


class _WnGlob:
    """A compiled path glob. fullmatch runs the tokens as a set of states over the string, one pass, no
    backtracking: time is len(tokens) × len(string) whatever the `**/` count."""

    def __init__(self, toks):
        self.toks = toks

    def _close(self, states):
        out, stack = set(), list(states)
        while stack:
            i = stack.pop()
            if i in out:
                continue
            out.add(i)
            if i < len(self.toks) and self.toks[i][0] in ("star", "any", "dirs"):
                stack.append(i + 1)   # each may match nothing
        return out

    def fullmatch(self, s):
        n, cur = len(self.toks), self._close({0})
        for ch in s.lower():
            nxt = set()
            for i in cur:
                if i == n:
                    continue
                k, v = self.toks[i]
                if k == "lit":
                    if ch == v:
                        nxt.add(i + 1)
                elif k == "one":
                    if ch != "/":
                        nxt.add(i + 1)
                elif k == "star":
                    if ch != "/":
                        nxt.add(i)
                elif k == "any":
                    nxt.add(i)
                else:   # dirs = (?:.*/)? : stay inside, or leave right after a `/`
                    nxt.add(i)
                    if ch == "/":
                        nxt.add(i + 1)
            if not nxt:
                return False
            cur = self._close(nxt)
        return n in cur


_WN_GLOBS = {}


def wn_glob_re(g):
    """Case-insensitive path glob (an object with .fullmatch(s) → bool): `**/` = any leading dirs (or none),
    `**` = anything, `*` = within a segment, `?` = one char but `/`."""
    if g in _WN_GLOBS:
        return _WN_GLOBS[g]
    toks, i = [], 0
    while i < len(g):
        if g.startswith("**/", i):
            if not (toks and toks[-1][0] == "dirs"):   # `**/**/` = `**/`
                toks.append(("dirs", None))
            i += 3
        elif g.startswith("**", i):
            toks.append(("any", None)); i += 2
        elif g[i] == "*":
            toks.append(("star", None)); i += 1
        elif g[i] == "?":
            toks.append(("one", None)); i += 1
        else:
            toks.append(("lit", g[i].lower())); i += 1
    _WN_GLOBS[g] = _WnGlob(toks)
    return _WN_GLOBS[g]


WN_RUNNERS = ("npx", "bunx", "pnpx")
WN_SHELL_KW = ("do", "then", "else", "elif", "if", "while", "until", "!", "{", "time")   # a compound's keywords: a simple command follows


def wn_cmd_forms(cmd):
    """The spellings a cmd trigger is matched against, one set per simple command (the command line split on
    `;` `&` `|` `(` `)` newline and backtick outside quotes): the command as written (a leading shell keyword —
    `do` · `then` · `else` · `if` · `while` · `!` · `{` · `time` — dropped, so a loop body counts), without its leading
    VAR=value words, and without a runner (npx · bunx · pnpx and its flags · pnpm / yarn [exec · dlx · run] ·
    npm run · exec · x), so `playwright*` matches `cd gui && npx playwright test`, never `git log --grep playwright`."""
    parts, cur, q, i = [], [], None, 0
    while i < len(cmd):
        ch = cmd[i]
        if q:
            if ch == "\\" and q == '"' and i + 1 < len(cmd):
                cur.append(cmd[i:i + 2]); i += 2; continue
            if ch == q:
                q = None
        elif ch in "'\"":
            q = ch
        elif ch == "\\" and i + 1 < len(cmd):
            cur.append(cmd[i:i + 2]); i += 2; continue
        elif ch in ";&|()\n`":
            parts.append("".join(cur)); cur = []; i += 1; continue
        cur.append(ch); i += 1
    parts.append("".join(cur))
    out = []
    for p in parts:
        w = p.split()
        while w and w[0] in WN_SHELL_KW:   # `do claude -p …` of a loop · `then …` · `! cmd` · `{ cmd`: the command after the keyword
            w = w[1:]
        if not w:
            continue
        forms = [" ".join(w)]
        while w and re.match(r"[A-Za-z_][A-Za-z0-9_]*=", w[0]):
            w = w[1:]
        forms.append(" ".join(w))
        if w and w[0] in WN_RUNNERS:
            w = w[1:]
            while w and w[0].startswith("-"):
                w = w[1:]
        elif w and w[0] in ("pnpm", "yarn"):
            w = w[2:] if len(w) > 1 and w[1] in ("exec", "dlx", "run") else w[1:]
        elif len(w) > 1 and w[0] == "npm" and w[1] in ("run", "run-script", "exec", "x"):
            w = w[2:]
        while w and w[0] == "--":
            w = w[1:]
        forms.append(" ".join(w))
        out.append([f.lower() for f in dict.fromkeys(forms) if f])
    return out


def wn_rel_paths(root, p, cwd=None):
    """The repo-relative spellings of path `p`: relative to the project root, and to every git checkout
    (a dir holding `.git`) between the root and the file — `code/x` · `tracks/T-1/x` also read as `x`."""
    if not isinstance(p, str) or not p:
        return []
    if not p.startswith("/"):
        p = os.path.join(cwd, p) if isinstance(cwd, str) and cwd.startswith("/") and not os.path.exists(os.path.join(root, p)) else os.path.join(root, p)
    trail = "/" if p.endswith("/") else ""
    p = os.path.normpath(p)
    out, d = [], p
    while True:
        d = os.path.dirname(d)
        if os.path.exists(os.path.join(d, ".git")) or d == root:
            out.append(os.path.relpath(p, d) + trail)
        if d == root or d in ("/", ""):
            break
    if not p.startswith(root + "/") and not out:
        out.append(p.lstrip("/") + trail)
    return list(dict.fromkeys(x for x in out if not x.startswith("..")))


def _wn_tokens(s):
    toks = set()
    for t in re.findall(r"[a-z0-9]+", (s or "").lower()):
        if len(t) < 3 or t in WN_STOP or re.fullmatch(r"v?\d+", t):
            continue
        toks.add(t[:-1] if len(t) > 3 and t.endswith("s") else t)
    return toks


def wn_title(root, addr):
    """A chunk's frontmatter `title`, '' when unreadable."""
    p = wn_addr_file(root, addr)
    try:
        with open(p, encoding="utf-8") as f:
            head = f.read(2048)
    except Exception:
        return ""
    m = re.search(r"^title:\s*(.+)$", head, re.M)
    return m.group(1).strip() if m else ""


def wn_addr_file(root, addr):
    if addr.startswith(WN_MACHINE):
        home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
        return os.path.join(home, "wiki", addr[len(WN_MACHINE):] + ".md")
    return os.path.join(root, wn_wiki_label(root), addr + ".md")


def wn_select(root, rows, paths=(), features=(), stages=(), slug=None, text=None, cmd=None, cwd=None):
    """Ranked addresses (no cap, no session filter): rows the inputs match, a slug row (the ticket's own name)
    before any other row, longer trigger first, then the title-word score of each address against the inputs, then table order. Never an address outside `rows`."""
    rels = [r for p in paths for r in wn_rel_paths(root, p, cwd)]
    feats = [f.lower() for f in features if isinstance(f, str) and f]
    stg = [s.lower() for s in stages if isinstance(s, str) and s]
    words = _wn_tokens(" ".join(rels) + " " + (cmd or "") + " " + (slug or ""))
    testy = any(re.search(r"(^|[/._-])(test|tests|spec|e2e)([/._-]|$)", r, re.I) for r in rels)
    cwd_rels = wn_rel_paths(root, cwd + "/") if isinstance(cwd, str) and cwd.startswith("/") else []
    cforms = [f for fs in wn_cmd_forms(cmd) for f in fs] if isinstance(cmd, str) else []
    # a text row reads what is written INTO the project: words in a scratch script outside it (a list of the words
    # themselves) are not a violation (T-1850); no path given = unknown, read as inside
    in_project = not paths or any(isinstance(p, str) and (not p.startswith("/") or p == root or p.startswith(root + "/")) for p in paths)
    cands = []
    for order, row in enumerate(rows):
        k, best = row["kind"], -1
        for t in row["triggers"]:
            hit = False
            if k == "path":
                hit = any(wn_glob_re(t).fullmatch(r) for r in rels)
            elif k == "feature":
                hit = any(fnmatch.fnmatchcase(f, t.lower()) for f in feats)
            elif k == "stage":
                hit = any(fnmatch.fnmatchcase(s, t.lower()) for s in stg)
            elif k == "slug" and isinstance(slug, str):
                hit = fnmatch.fnmatchcase(slug.lower(), t.lower()) if any(c in t for c in "*?[") else t.lower() in slug.lower()
            elif k == "text" and isinstance(text, str):
                hit = in_project and t in text
            elif k == "cmd" and isinstance(cmd, str):
                hit = any(fnmatch.fnmatchcase(f, t.lower()) for f in cforms)
                w = row["where"].strip("*/").lower()
                if hit and w:
                    hit = any(fnmatch.fnmatchcase(c.rstrip("/").lower(), row["where"].lower()) or c.lower().startswith(w + "/")
                              for c in cwd_rels) or w in cmd.lower()
            if hit:
                best = max(best, len(t))
        if best < 0:
            continue
        for a in row["addrs"]:
            toks = _wn_tokens(a.split(":")[-1].replace("/", " ") + " " + wn_title(root, a))
            score = sum(1 for w in words if w in toks or (len(w) >= 4 and any(w in t for t in toks)))
            score += 1 if testy and toks & {"test", "vitest", "spec"} else 0
            cands.append((0 if k == "slug" else 1, -best, -score, order, a))
    return list(dict.fromkeys(a for *_, a in sorted(cands)))


def wn_line(root, addrs):
    """`[prdt wiki] …: <root>/docs/_shared/wiki/{a,b}.md <machine home>/wiki/m.md` — absolute paths (Read takes no
    relative or `~` path, and a worker's cwd may be a track worktree): project chunks under one brace (chunks of
    one page: `<root>/docs/_shared/wiki/<page>/{a,b}.md`), machine ones each as its own path; '' for no address."""
    proj = [a for a in addrs if not a.startswith(WN_MACHINE)]
    mach = [a for a in addrs if a.startswith(WN_MACHINE)]
    parts = []
    if proj:
        lab = os.path.join(root, wn_wiki_label(root))
        page = proj[0].split("/")[0] + "/" if "/" in proj[0] else ""
        if len(proj) > 1 and page and all(a.startswith(page) for a in proj):   # one page: its dir joins the prefix
            lab, proj = lab + page, [a[len(page):] for a in proj]
        parts.append(lab + (proj[0] if len(proj) == 1 else "{" + ",".join(proj) + "}") + ".md")
    parts += [wn_addr_file(root, m) for m in mach]
    return WN_HEAD + " ".join(parts) if parts else ""


def wn_session_key(ev):
    """`a-<agent_id>` for an Agent-spawned session, else `s-<session_id>`; None when neither is a safe id."""
    aid, sid = ev.get("agent_id"), ev.get("session_id")
    if "agent_id" in ev:
        return "a-" + aid if isinstance(aid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", aid) else None
    return "s-" + sid if isinstance(sid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", sid) else None


def wn_record_path(key):
    home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
    return os.path.join(home, "run", "wiki-notice", key)


def wn_shown(key):
    try:
        with open(wn_record_path(key), encoding="utf-8") as f:
            return set(x for x in f.read().split("\n") if x)
    except Exception:
        return set()


def wn_notice(root, key, ranked):
    """The line for ≤3 ranked addresses not yet in the session record, appending them to it first; '' when
    none is new or the record cannot be written (never shown without being recorded)."""
    if not key:
        return ""
    new = [a for a in ranked if a not in wn_shown(key)][:WN_MAX]
    if not new:
        return ""
    rec = wn_record_path(key)
    mdir = os.path.dirname(rec)
    try:
        if os.path.islink(mdir) or os.path.islink(os.path.dirname(mdir)):
            return ""
        os.makedirs(mdir, exist_ok=True)
        fresh = not os.path.exists(rec)
        fd = os.open(rec, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, ("\n".join(new) + "\n").encode("utf-8"))
        finally:
            os.close(fd)
        if fresh:   # prune records older than 14 days (one small file per session)
            import time
            cut = time.time() - 14 * 86400
            for n in os.listdir(mdir):
                q = os.path.join(mdir, n)
                if os.path.getmtime(q) < cut:
                    os.unlink(q)
    except Exception:
        return ""
    return wn_line(root, new)


def wn_lint(root):
    """`prdt wiki lint` lines for the table: malformed rows, and addresses that resolve to no chunk."""
    if not os.path.isfile(wn_table_path(root)):
        return []
    probs = []
    rows = wn_rows(root, probs)
    rel = os.path.relpath(wn_table_path(root), root)
    out = ["wiki-notice: %s %s" % (rel, p) for p in probs]
    for row in rows:
        out += ["wiki-notice: %s line %d: address %s does not resolve (%s)" % (rel, row["line"], a,
                wn_addr_file(root, a) if a.startswith(WN_MACHINE) else os.path.relpath(wn_addr_file(root, a), root))
                for a in row["addrs"] if not os.path.isfile(wn_addr_file(root, a))]
    return out
# ---- end shared wiki_notice.py ----
