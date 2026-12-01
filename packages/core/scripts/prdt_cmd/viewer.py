# prdt CLI part `viewer` (T-1585): static viewer (T-746) · state dir writes (T-842/T-905) · viewer regen · jump links · deps · `prdt viewer`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("viewer")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-746: hand-offs open the static viewer at the item ──────────────────────
# The viewer generator lives in the prdt CHECKOUT (`packages/viewer/`, its own
# workspace package since T-871),
# never in the project: found the same way the drift checks find their repo
# (self-reference first, then PRDT_REPO), so a project with no code checkout
# of its own still gets a viewer. Output is a derived cache under the
# project's `.prdt/scratch/viewer/` — `scratch/` is already in both meta
# exclude lists (META_EXCLUDE_DEFAULT · core DEFAULT_META_EXCLUDE), so the
# regenerated page never reaches the meta backup. Regenerated on every
# hand-off/open (~1.2 s on this repo's corpus, 2026-09-28), so what opens is
# current without the user running anything.
VIEWER_REL = Path(".prdt") / "scratch" / "viewer"
VIEWER_JUMP_DIR = "at"


# The generator's own inputs (T-871: `packages/viewer` is its own workspace
# package): the bare imports (`marked`, `subset-font` — lib/render.mjs ·
# lib/font-subset.mjs) and the Pretendard woff2 files it embeds, all under
# `packages/viewer/node_modules`, plus the tokens file it reads from the
# sibling `packages/gui`. Ordered as reported. Read from the CHECKOUT, never
# from `.prdt/scratch`. The fix is the exact command install.sh §1c runs
# (`prdt update` re-runs it), which installs only these — never electron.
VIEWER_PACKAGES = ("marked", "subset-font", "mermaid")  # T-1063: mermaid draws the diagrams (T-1049)
VIEWER_PRETENDARD_REL = Path("node_modules") / "pretendard" / "dist" / "web" / "static" / "woff2"
VIEWER_TOKENS_REL = Path("gui") / "src" / "styles" / "tokens.css"
VIEWER_MERMAID_WARN_MARK = "PRDT_VIEWER_WARN mermaid-missing"  # printed by viewer/lib/render.mjs
VIEWER_INSTALL_CMD = "pnpm install --frozen-lockfile --filter @productune/viewer --ignore-scripts"


def _viewer_diagnose():
    """T-868: `(cli, None)` when this machine can run the viewer generator, or
    `(None, "<cause as a fact> — <the one fix>")` naming the first cause that
    stops it: node not on PATH · no prdt checkout · `cli.mjs` missing · a named
    input missing under `packages/viewer` (T-871) or the tokens file under
    `packages/gui`. Static — it never runs the generator (a run that fails is
    `viewer_generate`'s cause)."""
    if shutil.which("node") is None:
        return None, "node 가 PATH 에 없어요 — node 를 설치한 뒤 다시 실행하세요 (예: `brew install node`)"
    bases = list(_repo_root_candidates())
    if not bases:
        env = prdt_home() / "prdt.env"
        repo = prdt_repo_from_env()
        if repo:
            fact = f"prdt 체크아웃을 찾지 못했어요 — {env} 의 PRDT_REPO={repo} 에 scripts/prdt 가 없어요"
        else:
            fact = f"prdt 체크아웃을 찾지 못했어요 — {env} 에 PRDT_REPO 가 없어요"
        return None, f"{fact}. prdt 체크아웃에서 `packages/core/scripts/install.sh` 를 다시 실행하세요"
    for base in bases:
        viewer = base.parent / "viewer"
        if (viewer / "cli.mjs").is_file():
            break
    else:
        cli = bases[0].parent / "viewer" / "cli.mjs"
        return None, (f"뷰어 생성기 {cli} 가 없어요 — 이 체크아웃이 불완전해요. "
                      f"`prdt update` 로 체크아웃을 갱신하세요")
    code = base.parent.parent
    fix = f"`cd {code} && {VIEWER_INSTALL_CMD}`"
    modules = viewer / "node_modules"
    if not modules.is_dir():
        return None, f"{modules} 가 없어요 — 뷰어 의존성이 설치되지 않았어요. {fix}"
    missing = [pkg for pkg in VIEWER_PACKAGES if not (modules / pkg / "package.json").is_file()]
    if not (viewer / VIEWER_PRETENDARD_REL).is_dir():
        missing.append("pretendard")
    if missing:
        return None, (f"{modules} 에 {', '.join(missing)} 가 없어요 — 설치된 의존성이 뷰어 생성기보다 오래됐어요. {fix}")
    tokens = base.parent / VIEWER_TOKENS_REL
    if not tokens.is_file():
        return None, (f"{tokens} 가 없어요 — 이 체크아웃이 불완전해요. "
                      f"`prdt update` 로 체크아웃을 갱신하세요")
    return viewer / "cli.mjs", None


def _viewer_generator():
    return _viewer_diagnose()[0]


def viewer_problem():
    """The cause text `_viewer_diagnose` names, or None when the generator can run."""
    return _viewer_diagnose()[1]


def viewer_doctor_warnings():
    """`prdt doctor`: the same finding `prdt viewer` prints; silent when it works."""
    problem = viewer_problem()
    return [f"viewer: 뷰어를 만들 수 없어요 — {problem}"] if problem else []


def _first_error_line(text):
    """The first stderr line worth quoting: the first line naming an `Error`,
    else the first non-empty one (node prints `node:internal/…:NN` and a code
    frame ahead of the message)."""
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    for l in lines:
        if re.search(r"\w*Error\b", l):
            return l[:300]
    return lines[0][:300] if lines else ""


def state_open_dir(root, parts, create=True):
    """T-842 / T-905: `(fd, None)` — a descriptor of `<root>/<parts…>` (created as
    needed), opened one component at a time with O_NOFOLLOW — or `(None,
    (rel, kind))` naming the first component that stopped the walk, `kind` one
    of "symlink", "file" (a regular file), "notdir", "noopen" (no permission to open it), "nocreate" (no
    permission to create it in its parent), "other". `.prdt/scratch/**` lives in a
    repository whose author may have committed a symlink there (`viewer ->
    ~/somewhere`); a writer that resolved the path string would create, rename
    or truncate files at the link's target, outside this project. mkdir with
    dir_fd never follows a link at its final component (EEXIST), and the
    O_NOFOLLOW open right after refuses it. `create=False` walks only what
    exists (a missing component is kind "missing"). This is the ONE directory
    walk every state writer shares (`state_write` · `state_append` · `open_db`
    · the viewer scratch folder) — T-905."""
    try:
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        return None, (".", "other")
    rel = Path()
    for part in parts:
        rel = rel / part
        try:
            if create:
                try:
                    os.mkdir(part, 0o755, dir_fd=fd)
                except FileExistsError:
                    pass
            nfd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        except OSError as e:
            # T-850: classify with lstat relative to the same parent descriptor,
            # so the message names the real cause, never a link that is not there.
            try:
                st = os.stat(part, dir_fd=fd, follow_symlinks=False)
            except OSError:
                st = None
            os.close(fd)
            if st is not None and stat.S_ISLNK(st.st_mode):
                kind = "symlink"
            elif st is not None and stat.S_ISREG(st.st_mode):
                kind = "file"
            elif st is not None and not stat.S_ISDIR(st.st_mode):
                kind = "notdir"
            elif st is None and not create and e.errno == errno.ENOENT:
                kind = "missing"
            elif e.errno in (errno.EACCES, errno.EPERM):
                kind = "noopen" if st is not None else "nocreate"
            else:
                kind = "other"
            return None, (rel.as_posix(), kind)
        os.close(fd)
        fd = nfd
    return fd, None


def _open_scratch_dir(root, parts):
    """A descriptor of `<root>/<parts…>` (see `state_open_dir`), or None."""
    return state_open_dir(root, parts)[0]


class StateLinkError(OSError):
    """A state write refused because a path component is a symlink (or is not
    what the writer needs there). An OSError, so the older best-effort
    `except OSError` sites keep degrading; a bare one reaching `__main__`
    prints one line and exits 1 (T-905)."""


def _state_rel(root, path):
    root = Path(os.path.abspath(root))
    rel = Path(os.path.abspath(path)).relative_to(root)
    if not rel.parts:
        raise ValueError(f"state path {path} is the root itself")
    return rel


def _state_dir_or_raise(root, rel, create):
    fd, problem = state_open_dir(root, rel.parts[:-1], create=create)
    if fd is None:
        where, kind = problem
        if kind == "missing":
            raise FileNotFoundError(errno.ENOENT, "no such directory", str(rel.parent))
        shown = where
        raise StateLinkError(errno.ELOOP if kind == "symlink" else errno.ENOTDIR,
                             f"{shown} is {'a symlink' if kind == 'symlink' else 'not a plain directory (' + kind + ')'}"
                             " — not followed")
    return fd


def _state_tree_link(top, depth=2):
    """First symlink inside `top` down to `depth` levels (never followed), as a
    path relative to `top`'s parent, or None."""
    top = Path(top)
    try:
        if not top.is_dir() or top.is_symlink():
            return None
        stack = [(top, 0)]
        while stack:
            d, n = stack.pop()
            for e in os.scandir(d):
                if e.is_symlink():
                    return str(Path(e.path).relative_to(top.parent))
                if n + 1 < depth and e.is_dir(follow_symlinks=False):
                    stack.append((Path(e.path), n + 1))
    except OSError:
        return None
    return None


def _new_file_mode():
    """0o666 & ~umask — what `Path.write_text` gives a new file."""
    um = os.umask(0)
    os.umask(um)
    return 0o666 & ~um


def state_write(root, path, text, mode=None, create_dirs=True, sync=False):
    """T-905: the one Python writer for project-local state (`.prdt/**`, the
    docs the CLI scaffolds, `meta.git/info/exclude`). `path` must sit under
    `root`; every component below `root` is walked with O_NOFOLLOW from a
    directory descriptor (`state_open_dir`), a link — or a non-regular file —
    at ANY component, the last included, raises `StateLinkError` with the
    victim untouched. The text lands through a temp created O_EXCL|O_NOFOLLOW
    in that same directory and is renamed over the name by descriptor, so no
    string path is re-resolved after the check. `mode=None` keeps the existing
    file's permission bits (a new file gets 0o644); an explicit `mode` is
    exact, regardless of umask. `sync=True` fsyncs the temp before the rename (and the
    directory after), so a crash never leaves the name zero-length. `root` itself is the
    caller's trust anchor."""
    rel = _state_rel(root, path)
    note_home_write(Path(root) / rel)
    dfd = _state_dir_or_raise(root, rel, create_dirs)
    try:
        name = rel.name
        try:
            st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        except FileNotFoundError:
            st = None
        if st is not None and not stat.S_ISREG(st.st_mode):
            raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is "
                                 f"{'a symlink' if stat.S_ISLNK(st.st_mode) else 'not a regular file'} — not followed")
        if mode is None:
            mode = stat.S_IMODE(st.st_mode) if st is not None else _new_file_mode()
        tmp = f".{name}.{os.getpid()}.tmp"
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
        for attempt in (0, 1):
            try:
                fd = os.open(tmp, flags, 0o600, dir_fd=dfd)
                break
            except FileExistsError:
                if attempt:
                    raise
                os.unlink(tmp, dir_fd=dfd)  # a leftover or a planted link — removed, never opened
        try:
            os.fchmod(fd, mode)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
                if sync:
                    f.flush()
                    os.fsync(f.fileno())
            os.rename(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
            if sync:
                try:
                    os.fsync(dfd)
                except OSError:
                    pass
        except BaseException:
            try:
                os.unlink(tmp, dir_fd=dfd)
            except OSError:
                pass
            raise
    finally:
        os.close(dfd)
    return Path(path)


def state_append(root, path, text, mode=0o666, create_dirs=True):
    """T-905: `state_write`'s appending twin — directory chain walked with
    O_NOFOLLOW, the file itself opened O_APPEND|O_NOFOLLOW (a link there fails
    with ELOOP, mapped to `StateLinkError`). An existing file keeps its mode."""
    rel = _state_rel(root, path)
    note_home_write(Path(root) / rel)
    dfd = _state_dir_or_raise(root, rel, create_dirs)
    try:
        try:
            fd = os.open(rel.name, os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, mode, dir_fd=dfd)
        except OSError as e:
            if e.errno in (errno.ELOOP, errno.EMLINK):
                raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is a symlink — not followed") from e
            raise
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is not a regular file")
            f.write(text)
    finally:
        os.close(dfd)
    return Path(path)


if __name__ != "__main__":
    _trace_cmd("*")  # T-1584: here, not at the top — state_append must exist


def viewer_scratch_safe(root):
    """True when `<root>/.prdt/scratch/viewer/` is a real directory chain
    (created if missing) — see `state_open_dir`."""
    fd = _open_scratch_dir(root, VIEWER_REL.parts)
    if fd is None:
        return False
    os.close(fd)
    return True


def viewer_scratch_problem(root):
    """T-850: why `prdt viewer` cannot write its folder — `(rel, kind)` as in
    `state_open_dir`, or "nowrite" for an existing viewer folder that cannot be
    written — or None when the folder chain is usable."""
    fd, problem = state_open_dir(root, VIEWER_REL.parts)
    if fd is None:
        return problem
    try:
        if not os.access(".", os.W_OK | os.X_OK, dir_fd=fd):
            return VIEWER_REL.as_posix(), "nowrite"
    except (OSError, NotImplementedError):
        pass
    finally:
        os.close(fd)
    return None


def viewer_scratch_message(rel, kind):
    """The `prdt viewer` refusal for `viewer_scratch_problem`'s answer."""
    if kind == "symlink" and rel == ".prdt":
        # T-850 (review C1): `.prdt` holds po-state, config, index.db and
        # meta.git — never tell the user to delete it.
        return ("prdt viewer: .prdt 가 심볼릭 링크라서 뷰어를 만들지 않았어요 — prdt 는 이 링크를 따라가지 않아요. "
                ".prdt 를 링크로 둔 구성에서는 뷰어를 자동으로 만들지 않아요.")
    if kind == "symlink":
        return (f"prdt viewer: {rel} 가 심볼릭 링크라서 뷰어를 만들지 않았어요 — 링크가 가리키는 폴더는 두고, "
                f"{rel} 링크 자체만 지운 뒤 다시 실행하세요.")
    if kind == "file":
        return f"prdt viewer: {rel} 가 폴더가 아니라 일반 파일이라서 뷰어를 만들지 않았어요."
    if kind == "notdir":
        return f"prdt viewer: {rel} 가 폴더가 아니라서 뷰어를 만들지 않았어요."
    if kind == "nowrite":
        return f"prdt viewer: {rel} 폴더에 쓰기 권한이 없어서 뷰어를 만들지 않았어요."
    if kind == "noopen":
        return f"prdt viewer: {rel} 폴더를 열 권한이 없어서 뷰어를 만들지 않았어요."
    if kind == "nocreate":
        parent = Path(rel).parent.as_posix()
        return (f"prdt viewer: {parent} 폴더에 쓰기 권한이 없어서 {rel} 폴더를 만들지 못했어요 — "
                f"뷰어를 만들지 않았어요.")
    return f"prdt viewer: {rel} 를 열지 못해서 뷰어를 만들지 않았어요."


_VIEWER_BUNDLE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_VIEWER_TICKET_PAGE_RE = re.compile(r"^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+\.html$")


def _viewer_bundle_name(name):
    if not isinstance(name, str) or not _VIEWER_BUNDLE_NAME_RE.match(name) or name in (".", ".."):
        raise ValueError(f"unsafe file name in the viewer bundle: {name!r}")
    return name


def _viewer_prune(root, parts, keep, match):
    """Unlink the plain files (and links, never followed) in `<root>/<parts>`
    that `match` selects and `keep` does not name — by directory descriptor,
    so a folder swapped for a link meanwhile is not walked. A missing or
    link-holding folder prunes nothing."""
    fd, problem = state_open_dir(root, parts, create=False)
    if fd is None:
        return
    try:
        with os.scandir(fd) as it:
            names = [e.name for e in it if match(e)]
        for name in names:
            if name not in keep:
                try:
                    os.unlink(name, dir_fd=fd)
                except OSError:
                    pass
    finally:
        os.close(fd)


def _viewer_refused(rel, kind):
    """One stderr line for a viewer path `state_write` refused (T-908)."""
    m = load_messages()
    what = msg(m, "viewer.refused.symlink") if kind == "symlink" else msg(m, "viewer.refused.other", kind=kind)
    print(msg(m, "viewer.refused", rel=rel, what=what), file=sys.stderr)


def viewer_apply_bundle(root, bundle):
    """T-908: land the generator's `--emit` bundle under `<root>/.prdt/scratch/
    viewer/` through `state_write` (link refused at every component, existing
    file modes kept, a new file follows umask), in the generator's own order:
    data files → page → build id → `at/` pages → prune. A link at the viewer
    folder chain or a written file raises `StateLinkError`; an `at/` that is a
    link skips only the ticket pages (the page itself is still fresh)."""
    base = Path(root) / VIEWER_REL
    for f in bundle["files"]:
        state_write(root, base / _viewer_bundle_name(f["name"]), f["content"])
    keep_at = set()
    at_rel = (*VIEWER_REL.parts, VIEWER_JUMP_DIR)
    afd, aprob = state_open_dir(root, at_rel, create=True)
    if afd is None:
        # a link (or non-folder) at at/ or above: no ticket page is written or
        # pruned, the page itself is already fresh — one line names the path
        _viewer_refused(aprob[0], aprob[1])
        at_ok = False
    else:
        os.close(afd)
        at_ok = True
    for f in bundle["at"]:
        name = _viewer_bundle_name(f["name"])
        keep_at.add(name)
        if not at_ok:
            continue
        target = base / VIEWER_JUMP_DIR / name
        try:
            cur = target.read_text(encoding="utf-8") if target.is_file() and not target.is_symlink() else None
        except OSError:
            cur = None
        if cur == f["content"]:
            continue
        try:
            state_write(root, target, f["content"])
        except StateLinkError:
            # this one page is a link: skipped, the others still refresh
            _viewer_refused((Path(*at_rel) / name).as_posix(), "symlink")
    if at_ok:
        _viewer_prune(root, at_rel, keep_at,
                      lambda e: _VIEWER_TICKET_PAGE_RE.match(e.name) and
                      (e.is_file(follow_symlinks=False) or e.is_symlink()))
    prune = bundle.get("prune") or {}
    keep = {f["name"] for f in bundle["files"]}
    pre, suf = prune.get("dataPrefix"), prune.get("dataSuffix")
    if pre and suf:
        _viewer_prune(root, VIEWER_REL.parts, keep,
                      lambda e: e.name.startswith(pre) and e.name.endswith(suf) and e.is_file(follow_symlinks=False))


def viewer_generate(root):
    """`(page, None)` after regenerating `<root>/.prdt/scratch/viewer/viewer.html`,
    or `(None, cause)` — the cause as `_viewer_diagnose` or the failed run names
    it (T-868); a viewer directory chain holding a symlink (T-842) writes
    nothing and answers with the scratch message."""
    cli, problem = _viewer_diagnose()
    if cli is None:
        return None, problem
    node = shutil.which("node")
    scratch = viewer_scratch_problem(root)
    if scratch:
        return None, viewer_scratch_message(*scratch).replace("prdt viewer: ", "", 1)
    out = Path(root) / VIEWER_REL / "viewer.html"
    # T-908: the generator only NAMES the page (`--out`) and emits the whole
    # bundle on stdout (`--emit`); every file lands below through `state_write`,
    # walked from `root` with O_NOFOLLOW per write, so a folder swapped for a
    # link after the check above is refused instead of followed (T-850 race).
    fix = f"직접 실행해 전체 오류를 보세요: `{node} {cli} --repo-root {root} --out {out} --emit >/dev/null`"
    try:
        r = subprocess.run([node, str(cli), "--repo-root", str(root), "--out", str(out), "--emit"],
                           capture_output=True, text=True, encoding="utf-8", timeout=120)
    except subprocess.TimeoutExpired:
        return None, f"뷰어 생성기가 120초 안에 끝나지 않았어요. {fix}"
    except OSError as e:
        return None, f"뷰어 생성기를 실행하지 못했어요 — {e}. {fix}"
    bundle = None
    if r.returncode == 0:
        try:
            bundle = json.loads(r.stdout)
        except ValueError:
            bundle = None
    if bundle is None:
        first = _first_error_line(r.stderr) or f"종료 코드 {r.returncode}, 오류 출력 없음"
        return None, f"뷰어 생성기가 실패했어요 — {first}. {fix}"
    try:
        viewer_apply_bundle(root, bundle)
    except (OSError, KeyError, TypeError, ValueError) as e:
        return None, f"뷰어 파일을 쓰지 못했어요 — {e}. 링크로 막힌 파일이면 그 링크 자체를 지우고 다시 실행하세요."
    if not out.is_file():
        return None, f"뷰어 생성기가 {out.name} 을 내보내지 않았어요. {fix}"
    # T-1063: a page with a diagram whose renderer (mermaid) could not load still
    # builds, the diagram as source — say so once, naming the fix.
    if VIEWER_MERMAID_WARN_MARK in (r.stderr or ""):
        print(msg(load_messages(), "viewer.mermaid", dir=cli.parent.parent.parent, cmd=VIEWER_INSTALL_CMD),
              file=sys.stderr)
    # T-850 (review C3): a success clears the regen worker's failure stamp, so
    # the next doc write regenerates at once instead of waiting out the backoff.
    # unlink never follows a link; the directory chain is re-walked with O_NOFOLLOW.
    fd = _open_scratch_dir(root, VIEWER_REL.parts)
    if fd is not None:
        try:
            os.unlink(".regen-failed", dir_fd=fd)
        except OSError:
            pass
        finally:
            os.close(fd)
    return out, None


def viewer_regenerate(root):
    """The regenerated page's path, or None (see `viewer_generate` for why)."""
    return viewer_generate(root)[0]


def _auto_open_hook():
    """prdt-auto-open.sh beside this CLI (a checkout's scripts/hooks/), else
    the installed mirror's (~/.prdt/hooks/) — the T-802 regen worker lives
    there, one copy for the Write/Edit hook and the CLI (T-838)."""
    for hook in (Path(__file__).resolve().parent / "hooks" / "prdt-auto-open.sh",
                 prdt_home() / "hooks" / "prdt-auto-open.sh"):
        if hook.is_file():
            return hook
    return None


def schedule_docs_viewer_regen():
    """T-838: after a subcommand changed a viewer-read document, hand each
    touched project to the T-802 worker (`prdt-auto-open.sh --regen <root>`)
    as a detached process, and return at once: the command never waits on a
    regen, never opens anything, and never fails because of one — every error
    here is swallowed. Only a project whose viewer.html already exists is
    refreshed: a project that never generated its viewer has nothing stale to
    read. The worker regenerates with `$PRDT_BIN`, set here to this same CLI
    when the caller did not set it."""
    if not _DOCS_WRITTEN:
        return
    try:
        roots = [r for r in sorted(_DOCS_WRITTEN)
                 if (Path(r) / VIEWER_REL / "viewer.html").is_file()]
        hook = _auto_open_hook() if roots else None
        bash = shutil.which("bash") if hook else None
        if not bash:
            return
        env = dict(os.environ)
        if not env.get("PRDT_BIN"):
            me = Path(__file__).resolve()
            if os.access(me, os.X_OK):
                env["PRDT_BIN"] = str(me)
        for r in roots:
            subprocess.Popen([bash, str(hook), "--regen", r], env=env,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception:  # noqa: BLE001 — a regen must never fail the command that asked for it
        pass
    finally:
        _DOCS_WRITTEN.clear()


# T-1303: the release notes the viewer reads — the fixed path in
# packages/viewer/lib/collect.mjs `RELEASES_REL` (T-883; a project whose code
# folder is not `code/` has no release-notes view yet — backlog T-1085).
VIEWER_RELEASES_REL = "code/docs/RELEASES.md"


def viewer_release_missing_message(ver, versions):
    """T-1435: the one error line for a release-notes version the file lacks
    (the `--release` form and the `path#version` form share it)."""
    shown = " · ".join(versions[:5]) + (" …" if len(versions) > 5 else "") if versions else "없음"
    return f"prdt viewer: {VIEWER_RELEASES_REL} 에 {ver} 절이 없어요. 있는 절: {shown}"


def viewer_release_match(ver, versions):
    """T-1444: the file's own `## <version>` token that names the same release as
    `ver`, or None. Same-version = the missing components filled with zero
    (contracts §Fixed paths: `v1.12` ≡ `v1.12.0`); `v1.12.1` stays another one."""
    def key(v):
        m = re.fullmatch(r"v?(\d+(?:\.\d+){0,2})", (v or "").strip(), re.ASCII)
        if not m:
            return None
        parts = [int(x) for x in m.group(1).split(".")]
        return tuple(parts + [0] * (3 - len(parts)))
    if ver in versions:
        return ver
    k = key(ver)
    return next((v for v in versions if k is not None and key(v) == k), None)


def viewer_release_versions(root):
    """The `## <version>` tokens of the viewer's RELEASES.md in file order, or
    None when that file is missing or unreadable."""
    try:
        text = (Path(root) / VIEWER_RELEASES_REL).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    return [v for v, _ in _parse_all_releases(text)]


def viewer_anchor(root, target):
    """The viewer `#id` for `target` (a ticket id or a file path), or None when
    the viewer only summarizes that file (an `.html` mockup, an image, …) —
    the caller then opens the file itself. Keys mirror the page's own anchor
    table (render.mjs `buildAnchors`): ticket → its id, wiki page → its slug,
    any other document → its repo-relative path."""
    if re.fullmatch(r"T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+", target):
        return target
    # T-973: a `path#section` target (the `[ctx].prd_path` form,
    # `docs/prd/PRD.md#v1.13`) names the document — the viewer opens a PRD as
    # one pane, so the section part is dropped, never read as part of a filename.
    # T-1303: RELEASES.md keeps it — `#<version>` opens that version's section.
    target, _, frag = target.partition("#")
    target = target or "#" + frag
    p = Path(target)
    p = (p if p.is_absolute() else Path.cwd() / p).resolve()
    try:
        rel = p.relative_to(Path(root).resolve()).as_posix()
    except ValueError:
        return None
    # T-1104: classify by the As-Is shape (`docs/<p>/x` / `docs/_shared/x` →
    # `docs/x`); the anchor itself stays the real repo-relative path.
    real, rel = rel, docs_as_is_rel(root, rel)
    if real == VIEWER_RELEASES_REL:
        # T-1303: the release-notes view; a section the file does not have
        # opens the view itself (the page has no anchor for it).
        if not p.is_file():
            return None
        hit = viewer_release_match(frag, viewer_release_versions(root) or []) if frag else None
        return f"{real}#{hit}" if hit else real
    # T-973: an artifact is carried by manifest membership, any extension
    # (the page's buildAnchors keys every manifest entry); everything else
    # the viewer carries is a markdown file that must exist — a path to
    # nothing gets the file fallback, never a jump link to nothing.
    if not rel.startswith("docs/artifacts/") and not (rel.endswith(".md") and p.is_file()):
        return None
    if rel.startswith("docs/tickets/"):
        fm = parse_frontmatter(p) if p.is_file() else None
        fm = fm[0] if isinstance(fm, tuple) else fm
        return str((fm if isinstance(fm, dict) else {}).get("id") or p.stem)
    if rel.startswith("docs/wiki/") and rel.count("/") == 2:
        return p.stem
    if rel == "docs/prd/PRD.md" or re.fullmatch(r"docs/prd/versions/[^/]+\.md", rel) \
            or re.fullmatch(r"docs/features/[^/]+\.md", rel):
        return real
    if rel.startswith("docs/artifacts/"):
        # T-785 code review #6: the page's own anchor table (buildAnchors)
        # keys an artifact entry off `docs/artifacts/manifest.json` alone —
        # this must read the SAME one source, not re-derive "looks like an
        # artifact path" from the string shape. A path not yet in the
        # manifest (written, not synced with `prdt artifacts sync`) has no
        # anchor on the page; returning one here would jump to a hash the
        # page never draws, landing on its "stale" notice instead of the
        # file the caller can still open directly.
        bucket, _, art_path = rel[len("docs/artifacts/"):].partition("/")
        if art_path:
            # T-1218: the manifest of the product folder the path sits in.
            prod = _product_from_docs_path(root, real, project_products(root))
            entries, _err, _malformed, _present = read_artifact_manifest(root, prod)
            if (bucket, art_path) in entries:
                return real
        return None
    return None


def viewer_jump(viewer_html, key):
    """A tiny page next to the viewer that forwards to `viewer.html#<key>`.
    Links and `open` point at THIS file, not at `viewer.html#…` directly: a
    `file://` URL handed to macOS `open` (or clicked in a terminal) goes
    through LaunchServices as a document path, and the fragment is not
    guaranteed to survive that trip."""
    import html, urllib.parse
    jdir = Path(viewer_html).parent / VIEWER_JUMP_DIR
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", key)
    if safe != key:
        safe += "-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:8]
    frag = urllib.parse.quote(key, safe="/-._~")
    page = jdir / f"{safe}.html"
    # T-1076: the viewer's own file name, never a hardcoded `viewer.html`
    # (same bytes as jump-pages.mjs's jumpPageContent for the same name).
    name = Path(viewer_html).name
    href = html.escape(urllib.parse.quote(name, safe="-._~!*'()"))
    body = ('<!doctype html><meta charset="utf-8">'
            f'<meta http-equiv="refresh" content="0;url=../{href}#{html.escape(frag)}">'
            f'<a href="../{href}#{html.escape(frag)}">{html.escape(name)}#{html.escape(key)}</a>\n')
    # T-842 / T-908: written through `state_write` — every component from the
    # project root walked with O_NOFOLLOW (a symlinked `at/`, `viewer/`,
    # `scratch/`, `.prdt/` or page → None, and the caller links the file
    # itself), temp + rename in the same directory, exact 0o644.
    root = Path(viewer_html).parent.parent.parent.parent
    try:
        state_write(root, page, body, mode=0o644)
    except OSError:
        return None
    return page


def file_url_path(p):
    """T-1219: a path as the `file://` target of a markdown link — percent-encoded
    (`/` kept), so `)` `(` `[` `]` space and Hangul in a folder name never end the
    link early or open a second one."""
    import urllib.parse
    return urllib.parse.quote(str(p), safe="/")


def viewer_links(root, targets, labels=None):
    """Resolve each target to a paste-ready `[label](file://…)` line: a viewer
    link at the item when the viewer shows it, the file itself otherwise (and
    whenever the viewer cannot be generated). `labels[target]` overrides the
    fallback file path (tickets: the md path from the index).

    T-794: this never opens anything itself — the CLI has no way to tell a
    worker's call from the PO's own (the discriminator, `agent_type` on the
    Claude Code event, exists only to a registered hook, never to a plain
    subprocess). Printing the link is the whole job here; a main-session-only
    PostToolUse(Bash) hook (prdt-auto-open.sh) reads a completed `prdt` Bash
    call's own printed stdout for this exact `[label](file://…)` shape and
    opens it — never firing for a worker's identical call, and honouring a
    literal `--no-open` on that same command line."""
    labels = labels or {}
    keys = {t: viewer_anchor(root, t) for t in targets}
    viewer, problem = viewer_generate(root) if any(keys.values()) else (None, None)
    if problem:
        # T-868: the markdown fallback below stays; one stderr line says why.
        print(msg(load_messages(), "viewer.fallback", problem=problem), file=sys.stderr)
    lines = []
    for t in targets:
        key = keys[t]
        jump = viewer_jump(viewer, key) if key and viewer else None
        if jump:
            dest, label = jump, key
        else:
            dest = Path(labels.get(t) or t)
            dest = dest if dest.is_absolute() else (Path.cwd() / dest).resolve()
            label = t
        lines.append(f"[{label}](file://{file_url_path(dest)})")
    return lines


def _viewer_code_root():
    """The prdt checkout root holding `packages/viewer/cli.mjs`, or None."""
    for base in _repo_root_candidates():
        if (base.parent / "viewer" / "cli.mjs").is_file():
            return base.parent.parent
    return None


def viewer_install_deps():
    """T-983: install the viewer generator's dependencies — the exact filtered,
    frozen-lockfile, scripts-off install `install.sh` §1c runs (never electron).
    None on success (or when another run holds the install lock — it is doing
    this very work), else one line naming the cause. Never raises."""
    code = _viewer_code_root()
    if code is None:
        return "prdt 체크아웃을 찾지 못해 뷰어 의존성을 설치하지 못했어요"
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        return (f"pnpm 이 PATH 에 없어 뷰어 의존성을 설치하지 못했어요 — "
                f"`npm install -g pnpm` 뒤 `cd {code} && {VIEWER_INSTALL_CMD}`")
    cmd = [pnpm, "install", "--frozen-lockfile", "--filter", "@productune/viewer"]
    if (code / "packages" / "gui" / "node_modules").is_dir() and (code / "packages" / "gui" / "package.json").is_file():
        cmd += ["--filter", "./packages/gui"]
    cmd += ["--ignore-scripts", "--config.fetch-retries=1"]
    lock = None
    try:
        run_dir = prdt_home() / "run"
        run_dir.mkdir(parents=True, exist_ok=True)
        lock = open(run_dir / "viewer-install.lock", "a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None
        # pass_fds: the pnpm child holds the lock's open file description, so
        # the lock outlives a killed ensure for as long as the install runs.
        r = subprocess.run(cmd, cwd=str(code), capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, timeout=600, pass_fds=(lock.fileno(),))
        if r.returncode == 0:
            return None
        lines = [l.strip() for l in ((r.stderr or "") + "\n" + (r.stdout or "")).splitlines() if l.strip()]
        err = next((l for l in reversed(lines) if "ERR_PNPM" in l), None) or (lines[-1] if lines else "출력 없음")
        return (f"뷰어 의존성 설치가 실패했어요 ({err[:200]}) — 다음 PO 세션 시작에 다시 시도해요. "
                f"직접: `cd {code} && {VIEWER_INSTALL_CMD}`")
    except subprocess.TimeoutExpired:
        return f"뷰어 의존성 설치가 600초 안에 끝나지 않았어요 — 다음 PO 세션 시작에 다시 시도해요. 직접: `cd {code} && {VIEWER_INSTALL_CMD}`"
    except OSError as e:
        return f"뷰어 의존성 설치를 실행하지 못했어요 — {e}. 직접: `cd {code} && {VIEWER_INSTALL_CMD}`"
    finally:
        if lock is not None:
            lock.close()


def viewer_ensure(root, refresh=False):
    """T-983: make this project's viewer exist — install the generator's
    dependencies when they are missing, then generate `viewer.html` when it is
    absent (or always, `refresh`: a just-updated generator). None when the
    viewer is ready, else one line naming why not. Deps present and the page
    there → no install, no run."""
    problem = viewer_problem()
    if problem is not None:
        # the two missing-dependency causes name this fix; PRDT_VIEWER_NO_INSTALL
        # (`prdt update`: install.sh §1c just tried) reports instead of retrying
        if VIEWER_INSTALL_CMD in problem and not os.environ.get("PRDT_VIEWER_NO_INSTALL"):
            failed = viewer_install_deps()
            if failed:
                return failed
    elif (Path(root) / VIEWER_REL / "viewer.html").is_file() and not refresh:
        return None
    return viewer_generate(root)[1]


def cmd_viewer(args):
    """`prdt viewer [TARGET…] [--no-open]` — regenerate this project's viewer
    and print a link per target (ticket id or document path) at that item;
    no target → the viewer home. Never opens anything itself (T-794): the
    printed link is picked up by a main-session-only hook, which opens it for
    the PO's own run and stays silent for a worker's identical one; `--no-open`
    on this same command line still suppresses that (`~/.prdt/auto-open` = off
    still wins too)."""
    root = require_root()
    if getattr(args, "ensure", False):
        # T-983: the session-start / post-update entry — silent when ready.
        failed = viewer_ensure(root, refresh=getattr(args, "refresh", False))
        if failed:
            sys.exit(f"prdt viewer: {failed}")
        return
    targets, labels = list(args.targets), {}
    release = getattr(args, "release", None)
    if release:
        # T-1303: `--release v1.16` = the target `code/docs/RELEASES.md#v1.16`,
        # read from the working tree (an uncommitted draft included).
        ver = release if release.startswith("v") else f"v{release}"
        versions = viewer_release_versions(root)
        if versions is None:
            sys.exit(msg(load_messages(), "viewer.release.nofile", path=VIEWER_RELEASES_REL))
        hit = viewer_release_match(ver, versions)
        if hit is None:
            sys.exit(viewer_release_missing_message(ver, versions))
        f = Path(root) / VIEWER_RELEASES_REL
        t = f"{f}#{hit}"
        targets.append(t)
        labels[t] = str(f)
    for t in targets:
        # T-1435: a `RELEASES.md#<version>` target naming a section the file
        # lacks fails like `--release` does (same message, exit 1).
        path, _, frag = t.partition("#")
        if frag and path:
            pp = Path(path)
            pp = (pp if pp.is_absolute() else Path.cwd() / pp).resolve()
            try:
                is_rel = pp.relative_to(Path(root).resolve()).as_posix() == VIEWER_RELEASES_REL
            except ValueError:
                is_rel = False
            versions = viewer_release_versions(root) if is_rel else None
            if versions is not None and viewer_release_match(frag, versions) is None:
                sys.exit(viewer_release_missing_message(frag, versions))
    if not targets:
        problem = viewer_scratch_problem(root)
        if problem:
            sys.exit(viewer_scratch_message(*problem))
        viewer, problem = viewer_generate(root)
        if viewer is None:
            sys.exit(msg(load_messages(), "viewer.failed", problem=problem))
        print(f"[viewer](file://{file_url_path(viewer)})")
        return
    for line in viewer_links(root, targets, labels=labels):
        print(line)
