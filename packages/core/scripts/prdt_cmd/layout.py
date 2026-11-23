# prdt CLI part `layout` (T-1585): `prdt layout` (T-1103) and `prdt migrate` (§12.5, with the CLAUDE.md cleanup T-396).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("layout")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1103: `prdt layout migrate` / `--apply` / `check` — As-Is → product-first docs ──
# Design: docs/artifacts/v1.14/product-first-docs-layout.html (④ names · migrate fold:
# detection rule · preview · 9 apply steps · failure rollback · ③ closed PRD files
# byte-identical). Output strings: the approved screen set (define-screen-set.html,
# layout-cli: preview · confirm · applied · already · refused · rolled back · partial;
# user approved the copy 2026-10-12, T-1114) — change a string only with that screen.
# State (`layout_state`): config.json present, then
#   the in-progress marker `.prdt/layout-apply.inprogress` exists → "partial" (any
#     killed `--apply`, whatever it left on disk; filesystem only, no git) — except deep
#     (T-1125): the marker over HEAD = the layout commit or a later one means the move is
#     complete, only the marker unlink was missed; it is cleared and the tree classified.
#     Nothing here (or in `--undo`) ever resets or rewrites a meta commit.
#   `docs/_shared/` absent + (`docs/tickets/` | `docs/prd/PRD.md`) → "old"
#   `docs/_shared/` present + no migration-owned name left directly under docs/ → "new"
#   `docs/_shared/` present + one left (the design's half-moved shape) → "partial"
#   `docs/_shared/` absent + `docs/<product>/` present + the old paths deleted but
#     uncommitted in meta git (a run killed right after its FIRST rename) → "partial"
#     (deep only — it asks meta git)
#   neither → "none" (nothing to move).
LAYOUT_PRODUCT_TOPS = ("prd", "tickets", "artifacts")
# Names directly under docs/ that the fixed-path table owns — one of them beside
# `_shared/` is a half-moved layout.
LAYOUT_OWNED_TOPS = ("tickets", "prd", "artifacts", "DEPLOY.md", "wiki", "features", "design.md",
                     "po", "designer", "developer", "qa")
# `docs/` entries that never move: `.DS_Store` noise, and RELEASES.md (CODE repo, T-453).
LAYOUT_SKIP = (".DS_Store", "RELEASES.md")
LAYOUT_PERSONAS = ("po", "designer", "developer", "qa")
LAYOUT_COMMIT_MSG = "chore: product-first docs layout (prdt layout migrate)"
LAYOUT_STEPS = 9
# Written by `--apply` before its first rename, removed after the meta commit (or once a
# rollback / `--undo` has put the tree back): while it exists the layout is "partial".
# A run killed at ANY point leaves it, so a half-move is detectable with no git — the two
# shapes the disk alone cannot tell apart are an all-moved-uncommitted tree and a first
# rename of an empty untracked folder. `.prdt/` rides the meta allowlist; the marker is
# transient and never meant to be committed.
LAYOUT_MARKER_REL = (".prdt", "layout-apply.inprogress")
# The `다음:` line of every half-moved report (check · migrate refusal · PARTIAL):
# the approved sentence, plus the one way back.
LAYOUT_PARTIAL_NEXT = "PO 에게 알리세요. 이 상태에서는 다시 옮기기가 거부되고, prdt doctor 가 같은 오류를 보여요."
LAYOUT_UNDO_HINT = "prdt layout migrate --undo 로 되돌릴 수 있어요."


def _lay_color(code, s):
    if sys.stdout.isatty() and not os.environ.get("NO_COLOR"):
        return f"\033[{code}m{s}\033[0m"
    return s


def _lay_ok(s): return _lay_color("32", s)
def _lay_er(s): return _lay_color("31", s)
def _lay_wn(s): return _lay_color("33", s)
def _lay_dm(s): return _lay_color("2", s)
def _lay_b(s): return _lay_color("1", s)


def _lay_n(n):
    return f"{n:,}"


def _lay_count_files(path):
    """Files under `path` (a symlink counts as one file and is never followed;
    `.DS_Store` is not a document). A plain file counts 1."""
    p = str(path)
    if os.path.islink(p) or not os.path.isdir(p):
        return 0 if os.path.basename(p) in LAYOUT_SKIP else 1
    n = 0
    for dirpath, dirs, files in os.walk(p, followlinks=False):
        n += sum(1 for f in files if f not in LAYOUT_SKIP)
        n += sum(1 for d in dirs if os.path.islink(os.path.join(dirpath, d)))
    return n


def _lay_list_files(path):
    """Project-relative-ish file list under `path` (sorted, same rules as the count)."""
    p = str(path)
    if os.path.islink(p) or not os.path.isdir(p):
        return [p] if os.path.basename(p) not in LAYOUT_SKIP else []
    out = []
    for dirpath, dirs, files in os.walk(p, followlinks=False):
        out += [os.path.join(dirpath, f) for f in files if f not in LAYOUT_SKIP]
        out += [os.path.join(dirpath, d) for d in dirs if os.path.islink(os.path.join(dirpath, d))]
    return sorted(out)


def layout_product_name(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    return product_dir_name(cfg.get("slug") if isinstance(cfg, dict) else None)


def _lay_top_entries(root):
    d = Path(root) / "docs"
    try:
        prod = layout_product_name(root)
        return sorted(e for e in os.listdir(d) if e not in LAYOUT_SKIP and e not in (DOCS_SHARED, prod))
    except OSError:
        return []


def layout_plan(root):
    """What `--apply` moves, as units (`src` → `dst`, project-relative posix paths):
    one unit per top-level `docs/` entry; `wiki/` splits per child (`retro--v*.md`
    → the product, the rest → `_shared`). Preview and apply read this one result."""
    root = Path(root)
    prod = layout_product_name(root)
    units = []

    def unit(src, dst, side, top):
        units.append({"src": src, "dst": dst, "side": side, "top": top,
                      "dir": os.path.isdir(root / src) and not os.path.islink(root / src),
                      "count": _lay_count_files(root / src)})

    for name in _lay_top_entries(root):
        src = f"docs/{name}"
        if name in LAYOUT_PRODUCT_TOPS or name == "DEPLOY.md":
            unit(src, f"docs/{prod}/{name}", "product", name)
        elif name == "wiki" and os.path.isdir(root / src) and not os.path.islink(root / src):
            for child in sorted(os.listdir(root / src)):
                if child in LAYOUT_SKIP:
                    continue
                retro = bool(re.match(r"^retro--v.*\.md$", child)) and os.path.isfile(root / src / child)
                unit(f"{src}/{child}",
                     f"docs/{prod}/wiki/{child}" if retro else f"docs/{DOCS_SHARED}/wiki/{child}",
                     "product" if retro else "shared", "wiki-retro" if retro else "wiki")
        else:
            unit(src, f"docs/{DOCS_SHARED}/{name}", "shared", name)
    closed = []
    vdir = root / "docs" / "prd" / "versions"
    if vdir.is_dir() and not vdir.is_symlink():
        closed = [Path(f).relative_to(root).as_posix() for f in _lay_list_files(vdir)
                  if f.endswith(".md")]
    return {"product": prod, "units": units, "closed": closed,
            "total": sum(u["count"] for u in units),
            "product_total": sum(u["count"] for u in units if u["side"] == "product"),
            "shared_total": sum(u["count"] for u in units if u["side"] == "shared")}


def _lay_marker_path(root):
    return Path(root).joinpath(*LAYOUT_MARKER_REL)


def _lay_marker(root):
    """None when no in-progress marker stands at its path (`lexists`: a link counts, it is
    never followed); else the record `--apply` wrote ({} when unreadable)."""
    p = _lay_marker_path(root)
    if not os.path.lexists(p):
        return None
    try:
        st = os.lstat(p)
        if not stat.S_ISREG(st.st_mode) or st.st_size > 4096:
            return {}
        rec = json.loads(p.read_text(encoding="utf-8"))
        return rec if isinstance(rec, dict) else {}
    except (OSError, ValueError):
        return {}


def _lay_marker_write(root, head0, count, config=None):
    """`config` (T-1125): the sha256 of the `.prdt/config.json` bytes `--apply` is about to
    write — recorded BEFORE that write, so `--undo` restores the file only when it still
    holds exactly what `--apply` put there (a user's later edit survives)."""
    rec = {"head": head0, "count": count, "pid": os.getpid()}
    if config:
        rec["config"] = config
    state_write(root, _lay_marker_path(root), json.dumps(rec) + "\n", sync=True)


def _lay_marker_clear(root):
    """Remove the marker (the link itself if it is one). Absent is fine; any other
    failure is the caller's to judge."""
    try:
        os.unlink(_lay_marker_path(root))
    except FileNotFoundError:
        pass


def _lay_head(root):
    r = _lay_git(root, ["rev-parse", "HEAD"])
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def _lay_apply_committed(root, rec):
    """T-1125: the marker stands but the layout commit exists — a run killed between its
    meta commit and the marker's removal. True when `--apply`'s own commit (this subject,
    parent = the HEAD the marker recorded) sits at or below HEAD: the move is complete, only
    the marker unlink was missed. Nothing here ever moves a ref."""
    head0 = rec.get("head") if isinstance(rec, dict) else None
    if not isinstance(head0, str) or not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", head0):
        return False
    cur = _lay_head(root)
    if not cur or cur == head0:
        return False
    r = _lay_git(root, ["log", "--format=%H %P%x09%s", f"{head0}..{cur}"])
    if r.returncode != 0:
        return False
    for line in r.stdout.splitlines():
        left, _t, subj = line.partition("\t")
        parts = left.split()
        if len(parts) == 2 and parts[1] == head0 and subj == LAYOUT_COMMIT_MSG:
            return True
    return False


def _lay_uncommitted_old(root):
    """Old-layout paths the meta HEAD still tracks but the work tree (or the index)
    has dropped — a move that was never committed (a killed `--apply`)."""
    if not meta_repo_present(root):
        return []
    r = _lay_git(root, ["diff", "HEAD", "--no-renames", "--name-only", "-z", "--diff-filter=D", "--", "docs"])
    if r.returncode != 0:
        return []
    return [p for p in r.stdout.split("\0")
            if p.count("/") >= 1 and p.split("/")[1] in LAYOUT_OWNED_TOPS]


def layout_state(root, deep=False):
    """"old" | "new" | "partial" | "none" (see the block comment above). `deep`
    also asks meta git whether a half-done move is waiting there."""
    root = Path(root)
    docs = root / "docs"
    if not (root / ".prdt" / "config.json").is_file() or not docs.is_dir():
        return "none"
    rec = _lay_marker(root)
    if rec is not None:
        # T-1125: deep only (it asks meta git). The layout commit is already there: the move
        # is complete and only the marker unlink was missed — clear it and classify the tree.
        if not (deep and _lay_apply_committed(root, rec)):
            return "partial"
        try:
            _lay_marker_clear(root)
        except OSError:
            return "partial"
    shared = docs / DOCS_SHARED
    owned = [n for n in LAYOUT_OWNED_TOPS if os.path.lexists(docs / n)]
    if shared.is_dir() and not shared.is_symlink():
        if owned or (deep and _lay_uncommitted_old(root)):
            return "partial"
        return "new"
    pdir = docs / layout_product_name(root)
    if deep and pdir.is_dir() and not pdir.is_symlink() and _lay_uncommitted_old(root):
        return "partial"
    if (docs / "tickets").exists() or (docs / "prd" / "PRD.md").exists():
        return "old"
    return "none"


def _lay_tops(units, top):
    return sum(u["count"] for u in units if u["top"] == top)


def _lay_product_desc(units):
    parts = []
    for top in LAYOUT_PRODUCT_TOPS:
        if any(u["top"] == top for u in units):
            parts.append(f"{top}/ {_lay_n(_lay_tops(units, top))}")
    if any(u["top"] == "wiki-retro" for u in units):
        parts.append(f"wiki/retro--v*.md {_lay_n(_lay_tops(units, 'wiki-retro'))}")
    if any(u["top"] == "DEPLOY.md" for u in units):
        parts.append("DEPLOY.md")
    return " · ".join(parts) or "—"


def _lay_shared_desc(units):
    shared = [u for u in units if u["side"] == "shared"]
    tops = {}
    for u in shared:
        tops.setdefault(u["top"], []).append(u)
    first = []
    if "design.md" in tops:
        first.append("design.md")
    for t in ("features", "wiki"):
        if t in tops:
            first.append(f"{t}/ {_lay_n(_lay_tops(shared, t))}")
    pers = [p for p in LAYOUT_PERSONAS if p in tops]
    if pers:
        first.append(" ".join(f"{p}/" for p in pers) + f" {_lay_n(sum(_lay_tops(shared, p) for p in pers))}")
    taken = {"design.md", "features", "wiki", *LAYOUT_PERSONAS}
    dirs, files, grouped = [], [], []
    for t in sorted(tops, key=str.casefold):
        if t in taken:
            continue
        if t.startswith("prdt-v1-") and t.endswith(".md") and not tops[t][0]["dir"]:
            grouped.append(t)
        elif tops[t][0]["dir"]:
            dirs.append(t)
        else:
            files.append(t)
    rest = [f"{t}/ {_lay_n(_lay_tops(shared, t))}" for t in dirs] + files
    if len(grouped) >= 2:
        rest.append(f"prdt-v1-*.md {_lay_n(len(grouped))}")
    else:
        rest += grouped
    return " · ".join(first) or "—", " · ".join(rest)


def _lay_allow_count(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    meta = cfg.get("meta") if isinstance(cfg, dict) else None
    lst = meta.get("allowlist") if isinstance(meta, dict) else None
    return len(lst) if isinstance(lst, list) else 0


def layout_print_preview(root, plan):
    prod, units = plan["product"], plan["units"]
    n_alias = _lay_allow_count(root)
    print(f"{prod}: docs 폴더가 예전 구조예요. 문서 {_lay_n(plan['total'])}개를 새 구조로 옮길 목록이에요. "
          f"아직 아무것도 옮기지 않았어요.")
    print()
    print(_lay_dm("옮길 곳              파일   내용"))

    def row(dest, n, desc):
        left = dest.ljust(20) if len(dest) < 20 else dest + " "
        return f"{_lay_b(dest)}{left[len(dest):]}{_lay_n(n).rjust(5)}   {desc}"
    print(row(f"docs/{prod}/", plan["product_total"], _lay_product_desc(units)))
    d1, d2 = _lay_shared_desc(units)
    print(row(f"docs/{DOCS_SHARED}/", plan["shared_total"], d1))
    if d2:
        print(" " * 28 + d2)
    stay = [n for n in (".prdt", "code", "tracks", "briefs") if os.path.isdir(Path(root) / n)]
    print("그대로                 —    " + " · ".join(f"{n}/" for n in stay))
    print()
    print(_lay_dm("함께 바뀌는 것"))
    print(f"  .prdt/config.json         meta.allowlist {n_alias}줄을 옮긴 경로로 다시 써요")
    if any(u["top"] == "artifacts" for u in units):
        print("  artifacts/manifest.json   bucket 경로를 다시 써요")
    print(f"  닫힌 PRD {len(plan['closed'])}개              바이트 그대로 두고 shasum 으로 비교해요")
    print("  코드 저장소                건드리지 않아요")
    print()
    print("다음: 목록이 맞으면 prdt layout migrate --apply 로 옮기세요.")


def _lay_leftover(root, ask_git=True):
    """(first old name directly under docs/, files still at the old top level) —
    the numbers the half-moved lines name, always what the disk shows (T-1125: never the
    marker's recorded count). Nothing old left on disk (`first` None): the uncommitted old
    paths in meta git; `ask_git=False` (the session-start block while the marker stands:
    no git there) reads 0."""
    plan = layout_plan(root)
    docs = Path(root) / "docs"
    first = next((n for n in LAYOUT_OWNED_TOPS if os.path.lexists(docs / n)), None)
    if first is not None:
        return first, plan["total"]
    gone = _lay_uncommitted_old(root) if ask_git else []
    if gone:
        return gone[0].split("/")[1], len(gone)
    return None, 0


def layout_partial_next(root):
    """The `다음:` text of a half-moved report: the `--undo` sentence only when
    `--undo` can run (T-1123) — i.e. an uncommitted old-layout deletion exists, or the
    marker stands over the HEAD it recorded (T-1125: a moved HEAD makes `--undo` refuse)."""
    rec = _lay_marker(root)
    if rec is not None:
        mh = rec.get("head")
        can = not (isinstance(mh, str) and mh and mh != _lay_head(root))
    else:
        can = bool(_lay_uncommitted_old(root))
    if can:
        return f"{LAYOUT_PARTIAL_NEXT} {LAYOUT_UNDO_HINT}"
    return LAYOUT_PARTIAL_NEXT


def layout_partial_line(root):
    _first, left = _lay_leftover(root)
    return f"docs 폴더 일부만 새 구조예요. 문서 {_lay_n(left)}개가 아직 예전 구조예요"


def layout_session_start_block(root):
    """T-1105: the block the PO session-start hook injects — "" when there is nothing
    to say (new layout · no docs to move). SHALLOW state only (`layout_state(root)`,
    filesystem-only): the hook pays no git process. Copy: the approved screen set,
    `layout-start` (propose · none · half; user approved 2026-10-12, T-1114) — change
    a string only with that screen. Machine-facing English wraps the one ko line the
    PO says; the only interpolated values are a count and the sanitized product name.
    Two exceptions to "shallow": a live dispatch in this project silences the block
    (design ④, markers read from the filesystem), and the one rare shape a killed
    `--apply` leaves (`docs/<prod>/` present, `docs/_shared` absent) asks meta git, so
    it reads as half-moved like `prdt layout check` — ordinary old/new stay git-free.
    The in-progress marker (T-1105) makes every other killed `--apply` shape partial in
    the shallow state, and its count feeds the block: no git there either."""
    if _lay_live_dispatches(root):
        return ""
    state = layout_state(root)
    prod = layout_product_name(root)
    if state in ("old", "none"):
        pdir = Path(root) / "docs" / prod
        if pdir.is_dir() and not pdir.is_symlink() and not os.path.lexists(Path(root) / "docs" / DOCS_SHARED):
            state = layout_state(root, deep=True)
    if state == "old" and project_lines(root):
        return ""     # T-1215: `layout migrate` refuses a multi-product project — no proposal it cannot run
    if state == "old":
        n = _lay_n(layout_plan(root)["total"])
        return (
            "[prdt layout: this project is on the pre-product docs layout]\n"
            "End your first reply this session with this ko line as plain text, options \"목록 보기\" · \"이번 세션은 넘기기\".\n"
            f"「docs 폴더가 아직 예전 구조예요. 문서 {n}개가 제품 폴더 없이 `docs/` 바로 아래에 있어요. "
            f"`docs/{DOCS_SHARED}` · `docs/{prod}` 두 폴더로 옮길 수 있어요. 옮길 목록부터 보여 드릴까요?」\n"
            "On \"목록 보기\" or a yes: run `prdt layout migrate` (writes nothing), show its list minus its `다음:` line, "
            "and run `prdt layout migrate --apply` only on the user's confirm of that list. Otherwise nothing this session.")
    if state == "partial":
        first, left = _lay_leftover(root, ask_git=_lay_marker(root) is None)
        if first is None and _lay_marker(root) is None:    # no trace of a move at all
            return ""
        h1 = first is not None and os.path.lexists(Path(root) / "docs" / first) and (Path(root) / "docs" / DOCS_SHARED).is_dir() \
            and not (Path(root) / "docs" / DOCS_SHARED).is_symlink()
        head = "[prdt layout: this project's docs layout is half-moved]\n"
        undo = ("Offer `prdt layout migrate --undo` only when its `다음:` line names it; run it only on a yes.\n")
        if h1:
            slash = "/" if os.path.isdir(Path(root) / "docs" / first) else ""
            return (
                head +
                "Do NOT propose `prdt layout migrate` here. In your first reply this session say this ko line as plain text, "
                "then run `prdt layout check` and show its ✗ line. " + undo.rstrip("\n") + "\n"
                f"「docs 폴더 일부만 새 구조로 옮겨졌어요. `docs/{DOCS_SHARED}/` 는 새 구조인데 `docs/{first}{slash}` 는 예전 구조 그대로예요. "
                f"이 상태에서는 옮기기를 제안하지 않아요. `prdt doctor` 로 남은 문서 {_lay_n(left)}개를 확인하세요.」")
        return (
            head +
            "Do NOT propose `prdt layout migrate` here. In your first reply this session say this ko line as plain text, "
            "then run `prdt layout check`. " + undo.rstrip("\n") + "\n"
            "「docs 폴더 일부만 새 구조예요. 이 상태에서는 옮기기를 제안하지 않아요.」")
    return ""


def layout_doctor_warnings(root):
    """The doctor error line of a half-moved layout (design: "제안 대신 doctor 오류")."""
    if layout_state(root, deep=True) != "partial":
        return []
    return ["✗ " + layout_partial_line(root)]


def _lay_git(root, args, stdin=None):
    prob = meta_git_trust_problem(root)
    if prob:
        return subprocess.CompletedProcess(["git", *args], 128, "", meta_git_refusal(prob))
    return subprocess.run(["git", *META_GIT_HARDEN, "--git-dir", str(meta_git_dir(root)),
                           "--work-tree", str(root), *args], cwd=str(root), env=_scrubbed_git_env(),
                          input=stdin, capture_output=True, text=True, timeout=300)


def _lay_pathspec(root, verb_args, paths):
    """`git <verb_args> --pathspec-from-file=-` over `paths` (NUL-separated: no
    quoting, no ARG_MAX)."""
    if not paths:
        return subprocess.CompletedProcess(["git"], 0, "", "")
    return _lay_git(root, [*verb_args, "--pathspec-from-file=-", "--pathspec-file-nul"],
                    stdin="\0".join(paths) + "\0")


def _lay_live_dispatches(root):
    d = prdt_home() / "run" / "dispatches"
    if not d.is_dir():
        return 0
    now = datetime.now(timezone.utc)
    here = os.path.realpath(str(root))
    n = 0
    for f in sorted(d.glob("*.json")):
        try:
            with open(f, encoding="utf-8") as fh:
                data = json.load(fh)
            if not isinstance(data, dict) or not isinstance(data.get("project_root"), str):
                continue
            if os.path.realpath(data["project_root"]) != here:
                continue
            if _dispatch_state(data, now).startswith("live"):
                n += 1
        except Exception:
            continue
    return n


def _lay_dirty(root):
    """Uncommitted meta changes under docs/ and .prdt/config.json (the files this
    command moves or rewrites); `.prdt/po-state.json` and the rest of `.prdt/` move
    on every turn and are not ours."""
    allow = [e for e in read_meta_allowlist(root) if e == "docs" or e.startswith("docs/")]
    r = _lay_git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--",
                        *allow, ".prdt/config.json"])
    if r.returncode != 0:
        return None, (r.stderr or "git status failed").strip().splitlines()[0]
    toks, out, i = r.stdout.split("\0"), [], 0
    while i < len(toks):
        e = toks[i]
        i += 1
        if len(e) < 4:
            continue
        if "R" in e[:2] or "C" in e[:2]:
            i += 1
        # `docs/wiki/index.md` is generated (every `prdt doctor` / `wiki reindex` rewrites it)
        # and step 6 regenerates it: never a change worth refusing for.
        if e[3:] != "docs/wiki/index.md":
            out.append(e[3:])
    return out, None


def _lay_refuse(why, rest, nxt, tail="docs 폴더는 예전 구조 그대로예요."):
    print(f"{_lay_er('옮기지 않았어요')}: {why}." + (f" {tail}" if tail else ""))
    for line in rest:
        print(f"  {line}")
    print()
    print(f"다음: {nxt}")
    sys.exit(1)


def layout_precheck(root, plan):
    """The four checks before anything is written (a hit → refuse, nothing written).
    Order is the screen's: meta git clean · no dispatch in flight · not half-moved ·
    no `docs/<product>/` name clash. Returns nothing; exits 1 on a hit."""
    docs = Path(root) / "docs"
    if project_lines(root):
        _lay_refuse("이 프로젝트는 제품 여럿을 써서 아직 옮길 수 없어요", [],
                    "PO 에게 알리세요. 옮기기를 지원할 때까지 예전 구조로 써도 돼요.")
    if os.path.islink(docs):
        _lay_refuse("docs 가 실제 폴더가 아니라 링크예요", [], "docs 링크를 실제 폴더로 바꾼 뒤 다시 실행하세요.",
                    tail="docs 안의 문서는 예전 구조 그대로예요.")
    if not meta_repo_present(root):
        _lay_refuse("meta git 이 없어요", [], "PO 에게 meta git 만들기를 요청한 뒤 다시 실행하세요.")
    prob = meta_git_trust_problem(root)
    if prob:
        _lay_refuse(f"meta git 을 쓸 수 없어요 ({prob})", [],
                    "prdt doctor 가 알려 주는 대로 meta git 을 고친 뒤 다시 실행하세요.")
    dirty, err = _lay_dirty(root)
    if dirty is None:
        _lay_refuse(f"meta git 의 변경 목록을 읽을 수 없어요 ({err})", [], "괄호 안 git 오류를 고친 뒤 다시 실행하세요.")
    if dirty:
        shown = dirty[:10] + ([_lay_dm(f"… {_lay_n(len(dirty) - 10)}개 더")] if len(dirty) > 10 else [])
        _lay_refuse(f"커밋하지 않은 변경 {_lay_n(len(dirty))}개가 meta git 에 있어요", shown,
                    f"변경 {_lay_n(len(dirty))}개를 커밋한 뒤 다시 실행하세요.")
    live = _lay_live_dispatches(root)
    if live:
        _lay_refuse(f"이 프로젝트에서 진행 중인 dispatch {_lay_n(live)}개가 있어요", [],
                    "prdt dispatch ls 로 확인하고, 끝난 뒤 다시 실행하세요.")
    if layout_state(root, deep=True) == "partial":
        _lay_refuse_partial(root)
    prod = plan["product"]
    for clash in (prod, DOCS_SHARED):
        if os.path.lexists(docs / clash):
            _lay_refuse(f"새 구조가 쓸 docs/{clash}/ 폴더가 이미 있어요", [],
                        "그 폴더의 이름을 바꾸거나 다른 곳으로 옮긴 뒤 다시 실행하세요.")


def _lay_refuse_partial(root):
    print(f"{_lay_er('옮기지 않았어요')}: {layout_partial_line(root)}.")
    print()
    print(f"다음: {layout_partial_next(root)}")
    sys.exit(1)


def _lay_rename(src, dst):
    """The one rename every move and every rollback goes through (a test seam).
    Refuses to replace anything: both ends were checked, and `os.rename` would
    silently overwrite a file."""
    if os.path.lexists(dst):
        raise FileExistsError(errno.EEXIST, "File exists", str(dst))
    os.rename(src, dst)


def _lay_map_allow(entry, prod):
    """One `meta.allowlist` entry, As-Is → To-Be (a list: `docs/wiki` splits)."""
    if entry == "docs":
        return [f"docs/{DOCS_SHARED}", f"docs/{prod}"]
    if not entry.startswith("docs/"):
        return [entry]
    parts = entry.split("/")
    head, tail = parts[1], "/".join(parts[1:])
    if head in LAYOUT_PRODUCT_TOPS or head == "DEPLOY.md":
        return [f"docs/{prod}/{tail}"]
    if head == "wiki":
        if len(parts) == 2:
            return [f"docs/{DOCS_SHARED}/wiki", f"docs/{prod}/wiki"]
        return [f"docs/{prod}/{tail}" if re.match(r"^retro--v.*\.md$", parts[2]) and len(parts) == 3
                else f"docs/{DOCS_SHARED}/{tail}"]
    if head in (DOCS_SHARED, prod):
        return [entry]
    return [f"docs/{DOCS_SHARED}/{tail}"]


def _lay_remap(path, units):
    for u in units:
        s = u["src"]
        if path == s or path.startswith(s + "/"):
            return u["dst"] + path[len(s):]
    return None


def _lay_hash(root, rels):
    out = {}
    for rel in rels:
        h = hashlib.sha256()
        try:
            with open(Path(root) / rel, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
        except OSError as e:
            e.filename = rel      # the failure line names the project-relative file
            raise
        out[rel] = h.hexdigest()
    return out


_LAY_CUR = [2]


def _lay_step(i, text):
    _LAY_CUR[0] = i
    print(f"{_lay_ok(f'{i}/{LAYOUT_STEPS}')} {text}")
    sys.stdout.flush()


def _lay_err_text(e):
    return getattr(e, "strerror", None) or str(e) or type(e).__name__


class _LayoutFail(Exception):
    def __init__(self, step, what, nxt):
        super().__init__(what)
        self.step, self.what, self.nxt = step, what, nxt


def layout_apply(root, plan):
    root = Path(root)
    prod, units, closed = plan["product"], plan["units"], plan["closed"]
    layout_precheck(root, plan)
    _lay_step(1, "선행 검사를 통과했어요")
    n_total = plan["total"]
    _lay_step(2, f"옮길 문서 {_lay_n(n_total)}개의 목록을 만들었어요")

    _LAY_CUR[0] = 2
    moved, created_dirs, generated, skip_removed = [], [], [], []
    h = _lay_git(root, ["rev-parse", "HEAD"])
    head0 = h.stdout.strip() if h.returncode == 0 else None
    undo = {"config": None, "wiki_index": None, "manifest": None}
    tracked_old, staged = [], []
    cfg_path = root / ".prdt" / "config.json"
    try:
        # 3 — closed PRD bytes
        try:
            before = _lay_hash(root, closed)
        except OSError as e:
            raise _LayoutFail(3, f"닫힌 PRD {e.filename} 를 읽을 수 없어요 ({_lay_err_text(e)})",
                              "괄호 안 원인을 고친 뒤 다시 실행하세요.")
        _lay_step(3, f"닫힌 PRD {len(closed)}개의 shasum 을 적었어요")

        # 4 — move (git mv semantics: rename + stage; history follows the content)
        r = _lay_git(root, ["ls-files", "-z", "--", "docs"])
        tracked = [p for p in r.stdout.split("\0") if p] if r.returncode == 0 else []
        try:
            _lay_marker_write(root, head0, n_total)     # before the first rename: a kill from here on reads as partial
            for u in units:
                dst_parent = (root / u["dst"]).parent
                chain, p = [], dst_parent
                while not p.exists() and p != root:
                    chain.append(p)
                    p = p.parent
                os.makedirs(dst_parent, exist_ok=True)
                created_dirs += list(reversed(chain))   # shallow first; rollback walks it backwards
                _lay_rename(root / u["src"], root / u["dst"])
                moved.append(u)
            # T-1215: after the renames (a kill mid-move keeps the shapes the half-move checks read) —
            # nothing may have moved into `_shared`, yet its presence is what reads as the new layout
            shared = root / "docs" / DOCS_SHARED
            if not os.path.lexists(shared):
                os.makedirs(shared)
                created_dirs.append(shared)
            for t in tracked:
                new = _lay_remap(t, units)
                if new:
                    tracked_old.append(t)
                    staged.append(new)
            # an emptied docs/wiki is not a document
            wiki = root / "docs" / "wiki"
            if wiki.is_dir() and not wiki.is_symlink():
                left = os.listdir(wiki)
                if all(n in LAYOUT_SKIP for n in left):   # `.DS_Store` only: the old folder goes with it
                    for n in left:
                        fp = wiki / n
                        if fp.is_file() and not fp.is_symlink():
                            was_tracked = f"docs/wiki/{n}" in tracked
                            skip_removed.append((fp, f"docs/wiki/{n}", was_tracked, fp.read_bytes()))
                            if was_tracked:
                                tracked_old.append(f"docs/wiki/{n}")
                        os.unlink(fp)
                    os.rmdir(wiki)
            g = _lay_pathspec(root, ["add", "-A", "-f"], tracked_old + staged)
            if g.returncode != 0:
                raise OSError(0, (g.stderr or "git add failed").strip().splitlines()[0] if g.stderr else "git add failed")
        except OSError as e:
            raise _LayoutFail(4, f"문서 {_lay_n(n_total)}개를 옮길 수 없어요 ({_lay_err_text(e)})",
                              "괄호 안 원인을 고친 뒤 다시 실행하세요.")
        _lay_step(4, f"문서 {_lay_n(n_total)}개를 옮겼어요 (git mv, 이력 유지)")

        # 5 — config
        cfg = read_json(cfg_path)
        allow = ((cfg or {}).get("meta") or {}).get("allowlist") if isinstance((cfg or {}).get("meta"), dict) else None
        n_allow = len(allow) if isinstance(allow, list) else 0
        try:
            if isinstance(allow, list) and all(isinstance(x, str) for x in allow):
                undo["config"] = cfg_path.read_bytes()
                new_allow = []
                for e in allow:
                    for m in _lay_map_allow(e, prod):
                        if m not in new_allow:
                            new_allow.append(m)
                cfg["meta"]["allowlist"] = new_allow
                cfg_text = json.dumps(cfg, indent=2, ensure_ascii=False) + "\n"
                # T-1125: the sha of what is about to be written goes into the marker FIRST
                _lay_marker_write(root, head0, n_total, hashlib.sha256(cfg_text.encode("utf-8")).hexdigest())
                state_write(root, cfg_path, cfg_text)
        except OSError as e:   # StateLinkError is an OSError
            raise _LayoutFail(5, f".prdt/config.json 을 쓸 수 없어요 ({_lay_err_text(e)})",
                              ".prdt/config.json 의 쓰기 권한을 고친 뒤 다시 실행하세요.")
        _lay_step(5, f".prdt/config.json 의 meta.allowlist {n_allow}줄을 다시 썼어요")

        # 6 — derived state: artifact manifest · index.db · wiki index.md
        try:
            widx = shared_docs_dir(root) / "wiki" / "index.md"
            undo["wiki_index"] = widx.read_bytes() if widx.is_file() else False
            man = artifact_manifest_path(root, prod)
            if (root / "docs" / prod / "artifacts").is_dir():
                undo["manifest"] = man.read_bytes() if man.is_file() else False
                if legacy_bucket_manifests(root, prod):
                    raise _LayoutFail(6, "산출물 목록 · 인덱스 · 위키 index.md 를 다시 만들 수 없어요 "
                                         "(artifacts 폴더에 버킷별 manifest 가 남아 있어요)",
                                      "prdt artifacts migrate 를 먼저 실행한 뒤 다시 실행하세요.")
                prior, merr, malformed, _ = read_artifact_manifest(root, prod)
                if merr or malformed:
                    raise OSError(0, f"artifacts manifest 를 읽을 수 없어요: {merr or malformed[0]}")
                data, _dropped = build_artifact_manifest(root, prior=prior, product=prod)
                write_artifact_manifest(root, data, prod)
                if undo["manifest"] is False:
                    generated.append(man)
            con, _v, _pages, _m = rebuild_index(root)
            con.close()
            if undo["wiki_index"] is False and widx.is_file():
                generated.append(widx)
        except (OSError, sqlite3.Error) as e:
            raise _LayoutFail(6, f"산출물 목록 · 인덱스 · 위키 index.md 를 다시 만들 수 없어요 ({_lay_err_text(e)})",
                              "괄호 안 원인을 고친 뒤 다시 실행하세요.")
        _lay_step(6, "산출물 목록 · 인덱스 · 위키 index.md 를 다시 만들었어요")

        # 7 — closed PRD bytes unchanged
        after_rel = {c: _lay_remap(c, units) for c in closed}
        try:
            after = _lay_hash(root, [v for v in after_rel.values() if v])
        except OSError as e:
            raise _LayoutFail(7, f"닫힌 PRD {e.filename} 를 읽을 수 없어요 ({_lay_err_text(e)})",
                              "괄호 안 원인을 고친 뒤 다시 실행하세요.")
        bad = [c for c, n in after_rel.items() if after.get(n) != before.get(c)]
        if bad:
            raise _LayoutFail(7, f"닫힌 PRD {len(bad)}개의 shasum 이 옮기기 전과 달라요 ({bad[0]})",
                              "PO 에게 알리세요. 닫힌 PRD 는 그대로 돌려놨고, 도구를 고친 뒤 다시 옮길 수 있어요.")
        _lay_step(7, f"닫힌 PRD {len(closed)}개의 shasum 이 모두 같아요")

        # 8 — one meta commit
        extra = [".prdt/config.json"]
        for cand in (artifact_manifest_path(root, prod), shared_docs_dir(root) / "wiki" / "index.md"):
            if cand.is_file():
                extra.append(Path(cand).relative_to(root).as_posix())
        # the old paths were staged as deleted at step 4 — only what exists now is added here
        g = _lay_pathspec(root, ["add", "-A", "-f"], list(dict.fromkeys(staged + extra)))
        c = _lay_git(root, ["commit", "-q", "-m", LAYOUT_COMMIT_MSG])
        if g.returncode != 0 or c.returncode != 0:
            why = ((c.stderr or g.stderr or "git commit failed").strip().splitlines() or ["git commit failed"])[0]
            raise _LayoutFail(8, f"meta 커밋 1개를 만들 수 없어요 ({why})", "괄호 안 git 오류를 고친 뒤 다시 실행하세요.")
        try:
            _lay_marker_clear(root)       # only now: the move is committed
        except OSError as e:
            raise _LayoutFail(8, f"meta 커밋 1개를 만들 수 없어요 ({_lay_err_text(e)})", "괄호 안 원인을 고친 뒤 다시 실행하세요.")
        print(f"{_lay_ok('8/9')} meta 커밋 1개를 만들었어요: {_lay_dm(LAYOUT_COMMIT_MSG)}")
        sys.stdout.flush()
    except (_LayoutFail, KeyboardInterrupt, Exception) as f:
        if not isinstance(f, _LayoutFail):   # SIGINT or a bug: same road back, never a half-move left standing
            what = "중단됐어요" if isinstance(f, KeyboardInterrupt) else f"예상하지 못한 오류예요 ({_lay_err_text(f)})"
            f = _LayoutFail(_LAY_CUR[0] + 1, what, "원인을 확인한 뒤 다시 실행하세요.")
        layout_rollback(root, plan, f, moved, created_dirs, generated, undo, tracked_old + staged, head0, skip_removed)
        return  # unreachable — rollback exits

    # 9 — doctor's path warnings
    warns = layout_path_warnings(root)
    print(f"{_lay_ok('9/9')} prdt doctor 경로 경고 {_lay_b(_lay_n(len(warns)) + '개')}")
    for w in warns[:5]:
        print(f"  {_lay_dm(w)}")
    print()
    print(_lay_b(f"docs 폴더가 새 구조가 됐어요. 문서 {_lay_n(n_total)}개를 docs/{DOCS_SHARED} · docs/{prod} 로 옮겼어요."))
    print()
    print("다음: 평소대로 작업하세요.")


def layout_path_warnings(root):
    """The doctor findings about paths (design step 9, PRD measure 4): artifact
    placement · PRD layout · artifact → ticket edges · meta drift."""
    root = Path(root)
    out = []
    st = read_json(root / ".prdt" / "po-state.json")
    try:
        trows = [r for r, _, _ in (scan_tickets(root) or [])]
        tickets = {r["id"]: r for r in trows}
    except Exception:
        tickets = {}
    for fn in (lambda: all_artifact_placement_warnings(root), lambda: prd_layout_warnings(root, st),
               lambda: artifact_ticket_edge_warnings(root, tickets), lambda: meta_drift_warnings(root),
               lambda: dead_discipline_path_warnings(root)):
        try:
            out += list(fn())
        except Exception:
            pass
    return out


def layout_rollback(root, plan, fail, moved, created_dirs, generated, undo, staged_paths, head0=None, skip_removed=()):
    """Undo steps 4–8 in reverse; report what could not be undone (PARTIAL).
    Same shape as `prdt meta relocate`: rollback failing is reported, never hidden."""
    root = Path(root)
    print(f"{_lay_er(f'{fail.step}/{LAYOUT_STEPS}')} {_lay_er('옮기기 실패')}: {fail.what}")
    # the derived files this run CREATED sit at their new paths: drop them before the move back
    for p in generated:
        try:
            os.unlink(p)
        except OSError:
            pass
    stuck, back_files = [], 0
    for u in reversed(moved):
        try:
            os.makedirs((root / u["src"]).parent, exist_ok=True)
            _lay_rename(root / u["dst"], root / u["src"])
            back_files += u["count"]
        except OSError as e:
            stuck.append((u, e))
    for fp, rel, was_tracked, data in skip_removed:
        if was_tracked:      # tracked: `git checkout HEAD` below puts it back, index and bytes
            continue
        try:
            state_write(root, fp, data.decode("utf-8"))
        except (OSError, UnicodeDecodeError):   # untracked Finder junk that is not text: regenerated, never a document
            pass
    try:
        if undo.get("config") is not None:
            state_write(root, root / ".prdt" / "config.json", undo["config"].decode("utf-8"))
    except (OSError, UnicodeDecodeError):
        pass
    if not stuck:
        # folders this run made — `docs/_shared/` and `docs/<product>/` did not exist (precheck)
        docs = root / "docs"
        for d in [docs / DOCS_SHARED / "wiki", *reversed(created_dirs), docs / DOCS_SHARED, docs / plan["product"]]:
            try:
                os.rmdir(d)
            except OSError:
                pass
        try:     # index.db follows the old layout again — before the old bytes go back
            con, *_ = rebuild_index(root)
            con.close()
        except Exception:
            pass
        # the derived files this run REWROTE: the old bytes, now at their old paths
        for kind, rel in (("manifest", ("docs", "artifacts", "manifest.json")),
                          ("wiki_index", ("docs", "wiki", "index.md"))):
            if isinstance(undo.get(kind), bytes):
                try:
                    state_write(root, root.joinpath(*rel), undo[kind].decode("utf-8"))
                except (OSError, UnicodeDecodeError):
                    pass
        if undo.get("wiki_index") is False:       # the old tree had none — the rebuild made it
            try:
                os.unlink(root / "docs" / "wiki" / "index.md")
            except OSError:
                pass
    # meta history and index back to where the run found them (a commit that was
    # made is dropped — the work tree is already back, so `--mixed` leaves it alone)
    try:
        # the reset runs only when HEAD is THIS run's own layout commit (subject + parent);
        # any other HEAD move is someone else's commit — refs stay, only tree/index are restored
        h = _lay_git(root, ["rev-parse", "HEAD"])
        if head0 and h.returncode == 0 and h.stdout.strip() != head0:
            lg = _lay_git(root, ["log", "-1", "--format=%P%x09%s", "HEAD"])
            parents, _t, subj = lg.stdout.rstrip("\n").partition("\t")
            if lg.returncode == 0 and parents.split() == [head0] and subj == LAYOUT_COMMIT_MSG:
                _lay_git(root, ["reset", "-q", head0])
        _lay_pathspec(root, ["reset", "-q"], staged_paths)
        _lay_pathspec(root, ["checkout", "HEAD"], [rel for _fp, rel, tr, _d in skip_removed if tr])
    except Exception:
        pass
    n_moved = sum(u["count"] for u in moved)
    if not stuck:
        try:     # the tree is back: no half-move left to mark
            _lay_marker_clear(root)
        except OSError:
            pass
        if moved:
            print()
            print(f"{_lay_wn('되돌렸어요')}: 옮긴 문서 {_lay_n(back_files)}개를 원래 자리로 돌렸어요. "
                  f"docs 폴더는 예전 구조 그대로예요.")
        else:
            print()
            print("docs 폴더는 예전 구조 그대로예요.")
        print()
        print(f"다음: {fail.nxt}")
        sys.exit(1)
    left_files = sum(u["count"] for u, _ in stuck)
    first_err = _lay_err_text(stuck[0][1])
    print()
    print(f"{_lay_er('되돌리기 실패')}: 문서 {_lay_n(n_moved)}개 중 {_lay_n(left_files)}개를 원래 자리로 "
          f"돌리지 못했어요 ({first_err})")
    listing = []
    for u, _ in stuck:
        listing += [Path(f).relative_to(root).as_posix() for f in _lay_list_files(root / u["dst"])]
    for p in listing[:3]:
        print(f"  {p}")
    if len(listing) > 3:
        print(f"  {_lay_dm(f'… {_lay_n(len(listing) - 3)}개 더')}")
    print()
    homes = sorted({Path(u["dst"]).parts[1] for u, _ in stuck})
    where = "docs/" + homes[0] + "/" if len(homes) == 1 else "docs/" + plan["product"] + "/"
    print(f"{_lay_er(_lay_b('PARTIAL'))} docs 폴더 일부만 새 구조예요. 문서 {_lay_n(left_files)}개는 새 자리({where})에 "
          f"남았고, 나머지 {_lay_n(max(n_moved - left_files, 0))}개는 예전 자리로 돌아왔어요.")
    print()
    print(f"다음: {layout_partial_next(root)}")
    sys.exit(2)


def _lay_undo_refuse(why, nxt, head="되돌리지 않았어요"):
    print(f"{_lay_er(head)}: {why}")
    print()
    print(f"다음: {nxt}")
    sys.exit(1)


def layout_undo(root, state):
    """`migrate --undo`: put an UNCOMMITTED half-move (a killed `--apply`) back to
    the old structure — the same inverse the rollback walks, driven from disk."""
    root = Path(root)
    if state == "old":
        _lay_undo_refuse("docs 폴더가 예전 구조라 되돌릴 것이 없어요.", "옮기려면 prdt layout migrate 로 옮길 목록을 확인하세요.")
    if state == "new":
        _lay_undo_refuse("docs 폴더가 이미 새 구조로 끝나서 되돌릴 수 없어요.", "예전 구조로 돌아가려면 PO 에게 알리세요.")
    gone = _lay_uncommitted_old(root) if state == "partial" else []
    marker = _lay_marker(root)
    # T-1125: a marker over a HEAD that is not the one `--apply` started from can only be a
    # moved history (a finished layout commit was already settled by `layout_state(deep)`):
    # never reset or rewrite it, never move docs back under it — refuse, nothing changes.
    # A marker that stands but cannot be read as a record naming its HEAD ({} · garbled ·
    # zero-length · not a regular file · oversize) proves nothing about the history: refuse too.
    mh = marker.get("head") if marker is not None else None
    unguarded = marker is not None and not (isinstance(mh, str) and re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", mh))
    if unguarded or (marker is not None and mh != _lay_head(root)) or (not gone and marker is None):
        _lay_undo_refuse("옮기다 멈춘 문서를 찾지 못했어요. docs 폴더는 그대로예요.",
                         "prdt layout check 로 상태를 확인하고, 일부만 새 구조라고 나오면 PO 에게 알리세요.")
    prod = layout_product_name(root)
    docs = root / "docs"
    # T-1212: the same link check `--apply` makes, plus every entry the walk below would move:
    # a symlink is named and the run stops before anything moves
    link = docs if os.path.islink(docs) else None
    if link is None and (docs / "wiki").is_symlink():     # destination parent of the wiki moves
        link = docs / "wiki"
    if link is None:
        for base in (docs / prod, docs / DOCS_SHARED):
            if base.is_symlink():
                link = base
                break
            if not base.is_dir():
                continue
            for n in sorted(os.listdir(base)):
                if (base / n).is_symlink():
                    link = base / n
                    break
                if n == "wiki" and (base / n).is_dir():
                    link = next((base / n / c for c in sorted(os.listdir(base / n)) if (base / n / c).is_symlink()), None)
                    if link is not None:
                        break
            if link is not None:
                break
    if link is not None:
        _lay_undo_refuse(f"{link.relative_to(root).as_posix()} 가 실제 폴더나 문서가 아니라 링크예요. docs 폴더는 그대로예요.",
                         "링크를 실제 폴더로 바꾸거나 지운 뒤 prdt layout migrate --undo 를 다시 실행하세요.")
    tree = _lay_git(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", "docs", ".prdt/config.json"])
    if tree.returncode != 0:     # read before anything moves: a failed read is a refusal, never a silent skip
        _lay_undo_refuse(f"meta git 의 변경 목록을 되돌릴 수 없어요 ({(tree.stderr or 'git ls-tree failed').strip().splitlines()[0]}). "
                         f"docs 폴더는 그대로예요.", "괄호 안 git 오류를 고친 뒤 다시 실행하세요.")
    head_files = set(p for p in tree.stdout.split("\0") if p)
    # `.prdt/config.json` goes back only if `--apply` rewrote it and it still holds those bytes
    cfg_p, rec_sha = root / ".prdt" / "config.json", marker.get("config") if marker else None
    restore_cfg = False
    if isinstance(rec_sha, str) and cfg_p.is_file() and not cfg_p.is_symlink():
        try:
            restore_cfg = hashlib.sha256(cfg_p.read_bytes()).hexdigest() == rec_sha
        except OSError:
            pass
    r = _lay_pathspec(root, ["reset", "-q", "HEAD"], ["docs", ".prdt/config.json"])
    if r.returncode != 0:
        _lay_undo_refuse(f"meta git 의 변경 목록을 되돌릴 수 없어요 ({(r.stderr or 'git reset failed').strip().splitlines()[0]}). "
                         f"docs 폴더는 그대로예요.", "괄호 안 git 오류를 고친 뒤 다시 실행하세요.")
    moves = []      # (new path, old path)
    pdir, sdir = docs / prod, docs / DOCS_SHARED
    if pdir.is_dir() and not pdir.is_symlink():
        for n in sorted(os.listdir(pdir)):
            if n in LAYOUT_PRODUCT_TOPS or n == "DEPLOY.md":
                moves.append((pdir / n, docs / n))
            elif n == "wiki" and (pdir / n).is_dir():
                moves += [(pdir / n / c, docs / "wiki" / c) for c in sorted(os.listdir(pdir / n))]
    if sdir.is_dir() and not sdir.is_symlink():
        for n in sorted(os.listdir(sdir)):
            if n == "wiki" and (sdir / n).is_dir() and not (sdir / n).is_symlink():
                moves += [(sdir / n / c, docs / "wiki" / c) for c in sorted(os.listdir(sdir / n))]
            else:
                moves.append((sdir / n, docs / n))
    back, stuck = 0, []
    for src, dst in moves:
        try:
            n = _lay_count_files(src)
            os.makedirs(dst.parent, exist_ok=True)
            _lay_rename(src, dst)
            back += n
        except OSError as e:
            stuck.append((src, e))
    if stuck:
        print(f"{_lay_er('되돌리기 실패')}: {Path(stuck[0][0]).relative_to(root).as_posix()} 를 원래 자리로 "
              f"돌리지 못했어요 ({_lay_err_text(stuck[0][1])}). docs 폴더는 아직 일부만 새 구조예요.")
        print()
        print("다음: 괄호 안 원인을 고친 뒤 prdt layout migrate --undo 를 다시 실행하세요. 안 되면 PO 에게 알리세요.")
        sys.exit(2)
    derived = ["docs/artifacts/manifest.json", "docs/wiki/index.md"]
    for d in derived:      # a derived file the old tree never had: the rebuild made it
        if d not in head_files and os.path.lexists(root / d):
            try:
                os.unlink(root / d)
            except OSError:
                pass
    want = [g for g in gone if not os.path.lexists(root / g)] + ([".prdt/config.json"] if restore_cfg else []) + derived
    c = _lay_pathspec(root, ["checkout", "HEAD"], [w for w in dict.fromkeys(want) if w in head_files])
    if c.returncode != 0:
        _lay_undo_refuse(f"meta git 에서 지워진 문서를 되살릴 수 없어요 ({(c.stderr or 'git checkout failed').strip().splitlines()[0]}). "
                         f"docs 폴더는 아직 일부만 새 구조예요.",
                         "괄호 안 git 오류를 고친 뒤 prdt layout migrate --undo 를 다시 실행하세요.", head="되돌리기 실패")
    for top in (sdir, pdir):     # emptied new folders, deepest first
        for dirpath, _dirs, _files in os.walk(top, topdown=False):
            try:
                os.rmdir(dirpath)
            except OSError:
                pass
    try:     # the tree is back: no half-move left to mark
        _lay_marker_clear(root)
    except OSError:
        pass
    widx = root / "docs" / "wiki" / "index.md"
    keep = None
    try:
        keep = widx.read_text(encoding="utf-8") if widx.is_file() else None
    except (OSError, UnicodeDecodeError):
        pass
    try:     # index.db follows the old layout again; the rebuild's own index.md rewrite is not ours to keep
        con, *_ = rebuild_index(root)
        con.close()
    except Exception:
        pass
    try:
        if keep is not None:
            state_write(root, widx, keep)
    except OSError:
        pass
    if back:
        print(f"{_lay_wn('되돌렸어요')}: 옮기다 만 문서 {_lay_n(back)}개를 원래 자리로 돌렸어요. docs 폴더는 예전 구조 그대로예요.")
    else:
        print("docs 폴더는 예전 구조 그대로예요.")
    print()
    print("다음: 다시 옮기려면 prdt layout migrate --apply 를 실행하세요.")


def cmd_layout(args):
    root = require_root()
    if args.action == "check" and getattr(args, "session_start", False):
        try:
            blk = layout_session_start_block(root)
        except Exception:      # the session start never fails on this
            blk = ""
        if blk:
            print(blk)
        return
    state = layout_state(root, deep=True)
    plan = layout_plan(root) if state in ("old", "partial") else None
    prod = layout_product_name(root)
    if args.action == "check":
        if getattr(args, "json", False):
            n_docs = _lay_leftover(root)[1] if state == "partial" else plan["total"] if plan else 0
            print(json.dumps({"state": state, "product": prod, "docs": n_docs}, ensure_ascii=False))
        elif state == "old":
            print(f"docs 폴더가 예전 구조예요. 문서 {_lay_n(plan['total'])}개를 새 구조로 옮길 수 있어요.")
            print()
            if project_lines(root):    # T-1215: migrate refuses a multi-product project — same as the session-start block
                print("다음: 이 프로젝트는 제품 여럿을 써서 아직 옮길 수 없어요. PO 에게 알리세요.")
            else:
                print("다음: prdt layout migrate 로 옮길 목록을 확인하세요.")
        elif state == "new":
            print(f"docs 폴더가 이미 새 구조예요 (docs/{DOCS_SHARED} · docs/{prod}).")
        elif state == "partial":
            print(_lay_er("✗ ") + layout_partial_line(root))
            print()
            print(f"다음: {layout_partial_next(root)}")
        else:
            print("docs 폴더에서 예전 구조를 찾지 못했어요.")
            print()
            print("다음: 옮길 문서가 있다면 PO 에게 알리세요.")
        sys.exit({"old": 1, "partial": 2}.get(state, 0))
    # migrate
    if getattr(args, "undo", False):
        return layout_undo(root, state)
    if state == "new":
        print(f"docs 폴더가 이미 새 구조예요 (docs/{DOCS_SHARED} · docs/{prod}). "
              f"옮길 문서가 없어서 아무것도 하지 않았어요.")
        return
    if state == "none":
        print("docs 폴더에서 예전 구조를 찾지 못해서 아무것도 옮기지 않았어요.")
        print()
        print("다음: 옮길 문서가 있다면 PO 에게 알리세요.")
        return
    if state == "partial":
        _lay_refuse_partial(root)
    if not args.apply:
        if project_lines(root):
            layout_precheck(root, plan)      # refuses: lines are not movable yet
        layout_print_preview(root, plan)
        return
    layout_apply(root, plan)


# ── migrate (§12.5 — opt-in full/lite → prdt) ─────────────────────────────────

PHASE2STAGE = {1: "define", 2: "build", 3: "build", 4: "ship", 5: "retro"}
FULL_STATUS_MAP = {"todo": "open", "in-progress": "open", "review": "open",
                   "user-verify": "open", "blocked": "open",
                   "done": "done", "abandoned": "dropped", "dropped": "dropped"}
FULL_TYPE_MAP = {"design": "design", "docs": "design", "impl": "impl", "refactor": "impl",
                 "patch": "impl", "chore": "impl", "spike": "impl",
                 "test": "qa", "qa": "qa", "deploy": "ops", "ops": "ops"}
TICKET_KEYS = ("id", "slug", "type", "status", "assignee", "feature", "deps", "created", "closed")


def fm_serialize(fm):
    out = ["---"]
    for k, v in fm.items():
        if v is None or v == "" or v == []:
            continue
        out.append(f"{k}: [{', '.join(v)}]" if isinstance(v, list) else f"{k}: {v}")
    out.append("---")
    return "\n".join(out) + "\n"


def date_only(v):
    m = re.match(r"(\d{4}-\d{2}-\d{2})", str(v or ""))
    return m.group(1) if m else None


def migrate_ticket(p, dry, root):
    fm, body = parse_frontmatter(p)
    if not fm.get("ticket_id") and not fm.get("id"):
        return None
    new = {
        "id": fm.get("ticket_id") or fm.get("id") or p.stem,
        "slug": fm.get("slug") or p.stem.lower(),
        "type": FULL_TYPE_MAP.get(str(fm.get("type", "")).lower(), "impl"),
        "status": FULL_STATUS_MAP.get(str(fm.get("status", "")).lower(), "open"),
        "assignee": norm_assignee(fm.get("assignee")),
        "feature": fm.get("area_tag") or fm.get("feature") or None,
        "deps": next((fm[k] for k in ("deps", "depends_on") if isinstance(fm.get(k), list) and fm[k]), None),
        "created": date_only(fm.get("created_at") or fm.get("created")),
        "closed": date_only(fm.get("completed_at") or fm.get("closed")),
    }
    dropped = {k: v for k, v in fm.items()
               if k not in ("ticket_id", "slug", "type", "status", "assignee", "area_tag",
                            "deps", "created_at", "completed_at", "created", "closed", "id", "feature")
               and v not in ("", [], None)}
    note = ""
    if dropped:
        pairs = " ".join(f"{k}={json.dumps(v, ensure_ascii=False)}" for k, v in dropped.items())
        note = f"<!-- migrated from full frontmatter: {pairs} -->\n\n"
    if not dry:
        state_write(root, p, fm_serialize(new) + "\n" + note + body)
        note_docs_write(p)
    return new["status"]


def write_wiki_page(root, name, type_, title, body, version, dry):
    p = docs_path(root, "wiki") / f"{name}.md"
    if os.path.lexists(p):
        return False
    fm = {"title": title, "type": type_, "status": "live", "version": version or ""}
    if not dry:
        state_write(root, p, fm_serialize(fm) + "\n" + body.strip() + "\n")
        note_docs_write(p)
    return True


def unique_dest(directory, stem, suffix=".md"):
    """directory/stem.md — 이미 있으면 stem-2.md, stem-3.md … 첫 미존재 경로를 반환.
    절대 덮어쓰지도 skip하지도 않는다 (T-396 collision-safe). directory는 아직
    없어도 됨 (Path 산술만 사용)."""
    p = directory / f"{stem}{suffix}"
    if not p.exists():
        return p
    n = 2
    while True:
        p = directory / f"{stem}-{n}{suffix}"
        if not p.exists():
            return p
        n += 1


def page_title(path, fallback):
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


# ── CLAUDE.md 오염 제거 (T-396) ────────────────────────────────────────────────
# prdt 프로젝트의 PO 세션은 Claude Code라 루트/상위 CLAUDE.md를 walk-up으로 읽어
# discipline(identity/behavior)과 섞인다("더 강한 단언"은 CLAUDE.md와 그냥
# concatenate돼 무의미 — 공식 문서 확인). 유일한 해결은 물리 이관: 루트 CLAUDE.md를
# wiki(살아있는 사실, 기본) 또는 archive(죽은 내용)로 옮기고 루트에서 제거한다.
# 이관본 title은 "claude.md"로 쓰지 않고 이관물임을 드러낸다(shawn). 전역
# ~/.claude/CLAUDE.md는 사용자 개인 파일 → 건드리지 않는다.
CLAUDE_MIGRATED_NAME = "fact--migrated-from-claude-md"
CLAUDE_MIGRATED_TITLE = "CLAUDE.md에서 이관된 프로젝트 노트"


def migrate_claude_md(root, dry, assume_yes, to_archive, version):
    """루트 CLAUDE.md를 wiki(기본) 또는 archive로 이관하고 루트에서 제거한다.
    confirm-gated: dry-run도 --yes도 아니면 tty에서 확인을 받고, 비대화형이면
    이동하지 않는다(silent 이동 금지). 반환: 결과 dict (없으면 None)."""
    root = Path(root)
    src = root / "CLAUDE.md"
    if not src.is_file():
        return None
    # 바이너리/비-UTF8 CLAUDE.md → raw traceback 대신 친절 메시지 + 비파괴 종료 (T-396).
    # 이 시점엔 아무것도 안 지웠으므로 유실 위험 없음.
    try:
        content = src.read_text(encoding="utf-8")
    except (UnicodeDecodeError, ValueError):
        print("  · [보류] CLAUDE.md가 UTF-8 텍스트가 아닙니다(바이너리?) — 안전하게 이관할 수 "
              "없어 원본을 그대로 두고 종료합니다.")
        return {"src": "CLAUDE.md", "dest": None, "moved": False, "error": "not-utf8"}

    dest_kind = "archive" if to_archive else "wiki"
    # 실제 기록될 목적지를 collision-safe하게 미리 확정 → 계획 프린트가 실제 경로와 일치하고,
    # 기존 이관 산출물을 절대 덮어쓰지 않는다 (base 있으면 -2, -3 … 유니크 접미사).
    if dest_kind == "wiki":
        dst = unique_dest(docs_path(root, "wiki"), CLAUDE_MIGRATED_NAME)
    else:
        dst = unique_dest(docs_path(root, "archive"), "migrated-from-claude-md")
    dest_rel = str(dst.relative_to(root))
    print(f"  · CLAUDE.md 이관 계획: CLAUDE.md → {dest_rel} ({dest_kind}), 원본은 루트에서 제거")
    if dry:
        return {"src": "CLAUDE.md", "dest": dest_rel, "moved": False, "dry": True}

    # confirm gate — invasive move는 무조건 확인 (Acceptance: silent 이동 금지)
    if not assume_yes:
        if not sys.stdin.isatty():
            print("  · [보류] 비대화형 세션 — CLAUDE.md 이동은 확인이 필요합니다. "
                  "`prdt migrate --yes`로 실행하세요.")
            return {"src": "CLAUDE.md", "dest": dest_rel, "moved": False, "needs_confirm": True}
        ans = input(f"    CLAUDE.md를 {dest_rel}로 옮기고 루트에서 지울까요? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("  · [취소] CLAUDE.md를 그대로 둡니다.")
            return {"src": "CLAUDE.md", "dest": dest_rel, "moved": False, "declined": True}

    header = (f"> 이 문서는 프로젝트 루트 `CLAUDE.md`에서 이관되었습니다 "
              f"(prdt migrate · {now_iso()[:10]} · T-396).\n"
              f"> 원본은 PO 세션(Claude Code)의 CLAUDE.md walk-up 오염을 없애려 "
              f"루트에서 제거되었습니다.\n\n")
    body = header + content

    # 기록 → 성공을 확인한 뒤에만 원본 unlink. 실패/미기록이면 원본 보존 + 에러 보고 (T-396).
    wrote = False
    try:
        if dest_kind == "wiki":
            # dst는 유니크 보장 → write_wiki_page는 반드시 기록(True) 해야 함
            wrote = write_wiki_page(root, dst.stem, "fact", CLAUDE_MIGRATED_TITLE,
                                    body, version, dry=False) and dst.is_file()
        else:
            fm = {"title": CLAUDE_MIGRATED_TITLE, "status": "archived",
                  "migrated_from": "CLAUDE.md"}
            state_write(root, dst, fm_serialize(fm) + "\n" + body.strip() + "\n")
            note_docs_write(dst)
            wrote = dst.is_file()
    except OSError as e:
        print(f"  · [실패] 이관본 기록 실패({e}) — 원본 CLAUDE.md를 보존합니다.")
        return {"src": "CLAUDE.md", "dest": dest_rel, "moved": False, "error": str(e)}

    if not wrote:
        print("  · [실패] 이관본이 기록되지 않았습니다 — 원본 CLAUDE.md를 보존합니다.")
        return {"src": "CLAUDE.md", "dest": dest_rel, "moved": False, "error": "write-skipped"}

    src.unlink()
    return {"src": "CLAUDE.md", "dest": dest_rel, "moved": True}


def cmd_migrate(args):
    root = Path(args.path or os.getcwd()).resolve()
    dry = args.dry_run
    assume_yes = getattr(args, "yes", False)
    to_archive = getattr(args, "archive", False)
    full_state = root / ".productune" / "po-state.json"
    lite_state = root / ".productune-lite" / "po-state.json"
    kind = "full" if full_state.is_file() else "lite" if lite_state.is_file() else None
    claude = root / "CLAUDE.md"

    # 레거시 full/lite 상태가 없으면 → CLAUDE.md-only 이관 경로 (이미 prdt인 프로젝트의
    # 오염 제거; hanta 등). 이관할 것도 없으면 종료.
    if not kind:
        if not claude.is_file():
            # no-op 재실행(이관할 게 없음)은 실패가 아님 → exit 0 (T-396).
            print("prdt migrate: 이관할 게 없습니다 — 레거시 full/lite 상태도, 루트 CLAUDE.md도 없어요. (no-op)")
            return
        # CLAUDE.md-only 이관은 **prdt 프로젝트 전제** — `.prdt/po-state.json`이 없으면
        # 여기는 非-prdt 디렉토리(포트폴리오 루트 등)이고 그 CLAUDE.md는 정당한 파일이다.
        # 가드 없이 진행하면 그 CLAUDE.md를 이관·삭제해 버린다(T-396) → 명확 메시지 + no-op(exit 0).
        if not (root / ".prdt" / "po-state.json").is_file():
            print("prdt migrate: prdt 프로젝트가 아닙니다 (.prdt/po-state.json 없음) — "
                  "루트 CLAUDE.md를 건드리지 않고 종료합니다. (no-op)")
            return
        st = read_json(root / ".prdt" / "po-state.json") or {}
        version = line_state(st)[1] or ""
        print(("[dry-run] " if dry else "") + "migrate: 루트 CLAUDE.md 이관 (PO walk-up 오염 제거)")
        res = migrate_claude_md(root, dry, assume_yes, to_archive, version)
        if res and res.get("moved"):
            rebuild_index(root)
            print(f"  · 완료 — {res['dest']} 생성 · 루트 CLAUDE.md 제거. "
                  "PO 세션이 더는 이 파일을 walk-up으로 읽지 않습니다.")
        return

    if (root / ".prdt" / "po-state.json").exists() and not args.force:
        sys.exit("prdt migrate: .prdt/ already exists — pass --force to overwrite its state")
    old = read_json(full_state if kind == "full" else lite_state) or {}
    old_cfg = read_json(root / (".productune" if kind == "full" else ".productune-lite") / "config.json") or {}
    report = [f"kind: {kind} project"]

    # 1. state mapping
    if kind == "full":
        stage = PHASE2STAGE.get(old.get("current_phase"), "build")
        cv = old.get("current_version")
        version = (cv.get("id") if isinstance(cv, dict) else cv) or "v1"
    else:
        stage = old.get("stage") if old.get("stage") in STAGES else "define"
        version = old.get("version") or "v1"
    # T-1082 QA: the legacy value becomes po-state `version` (later a path) and
    # wiki frontmatter — a version id only, else the `v1` default, reported.
    vs = version.strip() if isinstance(version, str) else version
    if not is_version_path_id(vs):
        report.append(f"version: '{safe_label(str(version))}' is not a version id → v1")
        vs = "v1"
    version = vs
    if old.get("current_task"):
        report.append("current_task: 이식 불가 스크래치 → null 리셋 (진행 중이던 작업은 다음 턴에 재개 지시)")

    # 2. tickets (full only)
    n_tickets, status_counts = 0, {}
    tdir = docs_path(root, "tickets")
    if kind == "full" and tdir.is_dir():
        for p in sorted(tdir.rglob("T-*.md")):
            s = migrate_ticket(p, dry, root)
            if s:
                n_tickets += 1
                status_counts[s] = status_counts.get(s, 0) + 1
        report.append(f"tickets: {n_tickets}개 v1 스키마 변환 {status_counts} (유실 필드는 본문 주석 보존)")

    # 3. wiki pages
    n_pages = 0
    def page(src, name, type_):
        nonlocal n_pages
        if src.is_file() and write_wiki_page(root, name, type_, page_title(src, src.stem),
                                             src.read_text(encoding="utf-8"), version, dry):
            n_pages += 1
    if kind == "full":
        page(docs_path(root, "po") / "calibration-log.md", "learning--migrated-calibration-log", "learning")
        for persona in ("designer", "developer", "qa"):
            bdir = docs_path(root, persona) / "bookshelf"
            if bdir.is_dir():
                for src in sorted(bdir.glob("*.md")):
                    t = "decision" if "decision" in src.stem else "learning"
                    page(src, f"{t}--migrated-{persona}-{src.stem}", t)
        page(docs_path(root, "designer") / "feature-history.md", "fact--migrated-feature-history", "fact")
        rdir = docs_path(root, "retrospectives")
        if rdir.is_dir():
            for src in sorted(rdir.glob("*.md")):
                page(src, f"retro--{src.stem}", "retro")
        if (docs_path(root, "backlog.md")).is_file():
            report.append("backlog.md: 자동 변환 안 함 — Define/Retro 진입 시 PO가 수동 triage (Q4 구조)")
    else:
        mem = docs_path(root, "memory.md")
        if mem.is_file():
            sections, cur = {}, None
            for line in mem.read_text(encoding="utf-8").splitlines():
                if line.startswith("## "):
                    cur = line[3:].strip().lower()
                    sections[cur] = []
                elif cur:
                    sections[cur].append(line)
            sec_map = {"decisions": ("decision--migrated-memory-decisions", "decision"),
                       "preferences": ("fact--migrated-user-preferences", "fact"),
                       "project facts": ("fact--migrated-project-facts", "fact"),
                       "learnings": ("learning--migrated-memory-learnings", "learning")}
            for sec, lines in sections.items():
                body = "\n".join(lines).strip()
                if not body:
                    continue
                name, t = sec_map.get(sec, (f"fact--migrated-memory-{re.sub(r'[^a-z0-9]+', '-', sec)}", "fact"))
                if write_wiki_page(root, name, t, f"memory.md — {sec}", body, version, dry):
                    n_pages += 1
    report.append(f"wiki: {n_pages}페이지 생성 (원본 문서는 legacy로 잔존 — 큐레이션은 다음 Retro)")

    # 3.5 루트 CLAUDE.md 오염 제거 (T-396) — full/lite 이관 시에도 같이 정리
    if claude.is_file():
        cres = migrate_claude_md(root, dry, assume_yes, to_archive, version)
        if cres and cres.get("moved"):
            report.append(f"CLAUDE.md → {cres['dest']} 이관 후 루트 제거 (PO walk-up 오염 제거)")
        elif cres and (cres.get("declined") or cres.get("needs_confirm")):
            report.append("CLAUDE.md: 이관 보류 (확인 필요/취소) — 루트에 잔존")

    # 4. old marker 제거 (구 hook 비발동) + 5. .prdt 생성
    marker = root / (".productune" if kind == "full" else ".productune-lite")
    if not dry:
        backup = root / (marker.name + ".migrated")
        if backup.exists():
            import shutil
            shutil.rmtree(str(backup))
        marker.rename(backup)
        report.append(f"{marker.name}/ → {backup.name}/ (구 마커 제거 — legacy hook 비발동)")
        prdt = root / ".prdt"
        prdt.mkdir(exist_ok=True)
        slug = old_cfg.get("slug") or old_cfg.get("project_name") or root.name
        cfg = {"slug": slug, "created_at": now_iso(), "surfaces": old_cfg.get("surfaces") or {},
               "migrated_from": kind, "migrated_at": now_iso()}
        state_write(root, prdt / "config.json", json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
        state_write(root, prdt / "po-state.json", json.dumps(
            {"schema_version": 1, "stage": stage, "version": version, "current_task": None},
            indent=2) + "\n")
        for k in ("prd", "tickets", "artifacts", "wiki"):
            docs_path(root, k).mkdir(parents=True, exist_ok=True)
        for f, head in (("inbox.md", "# Wiki inbox — 1-line memory_notes appends; curated at stage boundaries\n"),
                        ("log.md", "# Wiki log — append-only ritual/ingest/lint records\n")):
            fp = docs_path(root, "wiki") / f
            if not os.path.lexists(fp):
                state_write(root, fp, head)
        state_append(root, docs_path(root, "wiki") / "log.md",
                     f"- ({now_iso()[:10]}) migrated from {kind}: {n_tickets} tickets, {n_pages} wiki pages — curation due at next Retro\n")
        note_docs_write(docs_path(root, "wiki") / "log.md")
        _con, v, _pages, _mpages = rebuild_index(root)
        if v:
            report.append(f"⚠ reindex: 티켓 위반 {len(v)}건 잔존 — `prdt doctor` 확인")
        # 1회용 온보딩 플래그 — hook#1이 다음 PO 세션에 자기 브리핑 지시를 주입 후 소거
        state_write(root, prdt / "migration-briefing-pending", json.dumps({
            "kind": kind, "open_tickets": status_counts.get("open", 0),
            "stage": stage, "version": version, "migrated_at": now_iso()},
            ensure_ascii=False) + "\n")
    prefix = "[dry-run] " if dry else ""
    print(f"{prefix}migrate 완료 → stage={stage} · version={version}")
    for r in report:
        print(f"  · {r}")
    if not dry:
        print("  · 다음: prdt doctor 로 검증, PRD 경로(docs/prd/PRD.md) 확인")
        print("""
재개하려면:  prdt   (첫 메시지는 아무거나 — PO가 이관 사실을 인지하고 스스로 브리핑+제안합니다.
             직전에 하던 작업을 기억하면 한 줄 덧붙이면 더 빨라요.)""")
