# prdt CLI part `env_store` (T-1585): `prdt env set|unset|ls|run` — the machine env store (T-1109).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("env_store")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1109: machine-scope env store (`~/.prdt/env/.env`) ─────────────────────
# `prdt env set|unset|ls|run`. A credential VALUE is typed by the user at a
# hidden prompt and read back only by `env run` into a child's environment —
# never argv, never a stdin pipe, never a print (contracts §Secrets). `env set`
# refuses when stdin/stdout are not a terminal that can hide the typing, which
# is exactly what an agent's Bash tool is (no tty): an agent-initiated `set`
# fails with nothing written. `unset|ls|run` never print a value or a length.
# Precedence: a key the product code already sets (non-empty, in a real
# `.env` / `.env.*` of the code folder) wins; an EMPTY product-code value does
# not — the machine value fills it. `env run` therefore skips such keys, so a
# dotenv loader that does not override the process env keeps the product value.
_ENV_MACHINE_KEY_RE = re.compile(r"^[A-Z_][A-Z0-9_]*$")
_ENV_LS_MAX_ROWS = 10


def machine_env_file():
    return prdt_home() / "env" / ".env"


def _env_shown_path(p):
    s = str(p)
    h = str(Path.home())
    return "~" + s[len(h):] if s == h or s.startswith(h + os.sep) else s


def _env_fail(text, code=1):
    print(text, file=sys.stderr)
    sys.exit(code)


def _machine_env_values():
    """{KEY: value} of the machine store; {} when absent. A link at the store
    directory or file is refused (T-905 spirit) — never followed."""
    p = machine_env_file()
    for q in (p.parent, p):
        if q.is_symlink():
            _env_fail("기기 범위 env 저장소가 링크라서 쓰지 않았어요. 저장소 경로를 확인하세요.")
    try:
        return _env_parse_values(p)
    except FileNotFoundError:
        return {}
    except OSError as e:
        _env_fail(f"기기 범위 env 저장소를 읽을 수 없어요: {e.strerror or 'read error'}", 3)


def _env_quote(value):
    """The stored form of a value, round-tripping through `_env_parse_values`
    and `. file`; None when no quote style can hold it."""
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        return None
    if "'" not in value:
        return "'" + value + "'"
    if not any(c in value for c in ('"', "$", "`", "\\")):
        return '"' + value + '"'
    return None


def _machine_env_text():
    """Raw text of the machine store ("" when absent), decoded so that every
    byte round-trips (surrogateescape) — set/unset rewrite only the lines of
    the key they touch and write every other byte back as read (T-1110 S1:
    re-serializing every key turned a value no quote style holds into the
    literal `None`). A link at the store directory or file is refused."""
    p = machine_env_file()
    for q in (p.parent, p):
        if q.is_symlink():
            _env_fail("기기 범위 env 저장소가 링크라서 쓰지 않았어요. 저장소 경로를 확인하세요.")
    try:
        with p.open("r", encoding="utf-8", errors="surrogateescape", newline="") as f:
            return f.read()
    except FileNotFoundError:
        return ""
    except OSError as e:
        _env_fail(f"기기 범위 env 저장소를 읽을 수 없어요: {e.strerror or 'read error'}", 3)


def _env_spans(lines):
    """[(key, first_line, end_line_exclusive)] over `text.split("\\n")` — the
    same line grammar as `_env_parse_values` (open-quote continuation lines
    belong to their key), so a span covers exactly the lines one key owns."""
    spans = []
    n = len(lines)
    i = 0
    while i < n:
        i0 = i
        raw = lines[i]
        i += 1
        if i0 == 0 and raw.startswith("﻿"):
            raw = raw[1:]
        parsed = _env_parse_line(raw)
        if parsed is None:
            continue
        key, value = parsed
        if value and value[0] in ("'", '"') and value.find(value[0], 1) == -1:
            while i < n:
                cont = _env_strip_cr(lines[i])
                i += 1
                if cont.find(value[0]) != -1:
                    break
        spans.append((key, i0, i))
    return spans


_ENV_PLAIN_MARK = "# prdt:plain"


def _env_is_marker_line(lines, j):
    """True when line j is exactly the plain marker. Exact bytes: only a space,
    a tab and one CR around it are ignored — never str.strip()'s wider set
    (NBSP, \\x0b, \\x1c, U+2028 ...), the same rule the viewer reads
    (packages/viewer/lib/env-status.mjs). Anything else is not a marker, so the
    key below stays a secret."""
    raw = lines[j]
    if j == 0 and raw.startswith("\ufeff"):
        raw = raw[1:]  # at most ONE leading BOM, as the viewer does
    return _env_strip_cr(raw).strip(" \t") == _ENV_PLAIN_MARK


def _env_marker_idx(lines, spans):
    """{first_line: marker_line} — a span whose line right before it is the
    plain marker (T-1121 B). The marker is a comment line `# prdt:plain` stored
    directly above its key; a line that belongs to some key's span (an
    open-quote continuation that reads the same) is a value, never a marker.
    Anything that does not match exactly leaves the key a secret."""
    covered = set()
    for _, i0, i1 in spans:
        covered.update(range(i0, i1))
    found = {}
    for _, i0, _i1 in spans:
        j = i0 - 1
        if j < 0 or j in covered:
            continue
        if _env_is_marker_line(lines, j):
            found[i0] = j
    return found


def _machine_env_plain_keys():
    """Keys whose live (last) occurrence in the machine store carries the plain
    marker. A key without it — every key saved before T-1121 — is a secret."""
    lines = _machine_env_text().split("\n")
    spans = _env_spans(lines)
    marks = _env_marker_idx(lines, spans)
    live = {}
    for key, i0, _i1 in spans:
        live[key] = i0 in marks
    return {k for k, v in live.items() if v}


@contextlib.contextmanager
def _machine_env_locked(fail_head):
    """Serialize set/unset (flock on the store directory) and hold the
    directory at 0700 — a directory that already existed wider is tightened."""
    d = machine_env_file().parent
    for q in (d, machine_env_file()):
        if q.is_symlink():
            _env_fail("기기 범위 env 저장소가 링크라서 쓰지 않았어요. 저장소 경로를 확인하세요.")
    try:
        d.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(d, 0o700)
        fd = os.open(d, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))
    except OSError as e:
        _env_fail(f"{fail_head}: 기기 범위 env 저장소를 열 수 없어요 ({e.strerror or 'error'}).", 3)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def _machine_env_store(text, fail_head, fail_tail):
    """The one write of the machine store: file 0600, atomic, bytes of every
    line not being changed kept as read. A store with nothing but blank lines
    left is removed. A write failure is one line, never a traceback."""
    p = machine_env_file()
    try:
        if not text.strip():
            try:
                p.unlink()
            except FileNotFoundError:
                pass
            return
        atomic_write_text(p, text, mode=0o600, errors="surrogateescape")
    except OSError as e:
        _env_fail(f"{fail_head}: 기기 범위 env 저장소에 쓸 수 없어요 ({e.strerror or 'write error'}). {fail_tail}", 3)


def _track_top(start=None):
    """T-1216: the nearest track worktree top (`<project>/tracks/T-NNN`) above
    cwd, or None. Inside a track the env "code folder" is this folder — where
    the program's own loader reads. No project is derived from it (T-1112)."""
    d = Path(start or os.getcwd()).resolve()
    for p in (d, *d.parents):
        if _is_track_worktree(p):
            return p
    return None


def _env_code_folder():
    """(product name, code folder, fallback folder) where the program's own env
    files live — each folder an `(anchor, rel parts)` pair: `anchor` is the
    known root the up-walk from cwd resolved (the project root, or a track top),
    `rel` the folder parts below it, walked without following a symlink
    (`_env_open_folder`). `(None, None, None)` outside a project and a track.
    Inside a track the folder is the track top; the fallback is the code folder
    of the project the track came from (T-1349 — a track with no `.env.dev` of
    its own reads that one)."""
    root = find_project_root()
    if root:
        root = Path(root)
        d = code_root(root)
        pn = root.name
        # T-1529: cwd inside an added product's own code repo → that repo, named by the product
        try:
            here = Path(os.getcwd()).resolve()
        except OSError:
            here = None
        for ps, c in product_code_repos(root)[1:] if here else []:
            rc = Path(c).resolve()
            if here == rc or rc in here.parents:
                d, pn = Path(c), ps[0]
                break
        return pn, (str(root), Path(d).relative_to(root).parts), None
    d = _track_top()
    if not d:
        return None, None, None
    fb = None
    proj = d.parent.parent  # <project>/tracks/T-NNN
    if (proj / ".prdt").is_dir():
        try:
            fb = (str(proj), code_root(proj).relative_to(proj).parts)
        except Exception:
            fb = None
    return d.name, (str(d), ()), fb


def _env_folder_path(folder):
    """An `(anchor, rel)` folder as a plain path (for display and messages only — never opened by it)."""
    return Path(folder[0]).joinpath(*folder[1])


def _env_is_prod_name(name):
    """T-1349: a production env file name — prdt never opens it. One rule, any
    case (a case-insensitive disk opens `.env.PROD` as `.env.prod`): `.env.`
    then either the `prod*` glob (`.env.prod*` · `.env.production*`) or a
    dot-part `prod` / `production`. Twin of prdt_open_url.is_prod_env_name and
    env-status.mjs isProdEnvFile — prod-env-guard.test.ts pins all three to
    one spec table."""
    n = name.lower()
    if not n.startswith(".env."):
        return False
    rest = n[5:]
    return rest.startswith("prod") or any(seg in ("prod", "production") for seg in rest.split("."))


# T-1349 (direction D, 2026-11-23): the ONLY env files prdt reads — by these fixed
# names, directly in a code folder (or a track top). Twin of prdt_open_url.ENV_NAMES
# and env-status.mjs ENV_NAMES.
ENV_NAMES = (".env.dev", ".env.local", ".env")
_ENV_NAMES_SHOWN = " · ".join(ENV_NAMES)


class _EnvRefused(Exception):
    """T-1349: an env file prdt will not read — `args[0]` is the reason key of
    `_ENV_REFUSE` (never a path, never content)."""


_ENV_REFUSE = {
    "prod": "거절: 운영 파일은 열지 않아요.",
    "link": "거절: 다른 이름과 같은 파일 (hard link) 이라 열지 않아요.",
    "symlink": "거절: 링크 (symlink) 라서 열지 않아요. 링크 말고 파일을 그 자리에 두세요.",
    "folder": "거절: 코드 폴더 경로에 링크 (symlink) 가 있어 열지 않아요.",
    "notreg": "거절: 보통 파일이 아니라 열지 않아요.",
    "name": f"거절: 경로는 받지 않아요. {_ENV_NAMES_SHOWN} 이름 하나만 받아요.",
}


def _env_prod_ids_fd(dfd):
    """T-1349: {(st_dev, st_ino)} of every prod-named entry in the folder held by
    `dfd` — the entry itself and, for a link, what it points at (stat only, nothing
    opened), so a prod-named link at `.env.local` marks it. Names and inode numbers only."""
    ids = set()
    try:
        names = os.listdir(dfd)
    except OSError:
        return ids
    for n in names:
        if _env_is_prod_name(n):
            for follow in (False, True):
                try:
                    st = os.stat(n, dir_fd=dfd, follow_symlinks=follow)
                    ids.add((st.st_dev, st.st_ino))
                except OSError:
                    pass
    return ids


def _env_open_folder(folder):
    """T-1349 (D): open a code folder once and pin it — `(dirfd, prod ids)`.
    The anchor's realpath (the known root: the project root or track top the
    up-walk from cwd already resolved) is walked from `/` one part at a time,
    each `openat(parent, part, O_DIRECTORY|O_NOFOLLOW)`, then each `rel` part
    the same way: a symlink at any part fails the walk (ELOOP / ENOTDIR →
    refused "folder"), so a folder swapped for a link is never entered, and a
    folder renamed away after the walk is still the one read (the fd follows
    the folder, not the name). A prod-named part → refused "prod". The prod ids
    are the prod-named entries of the anchor and every folder walked below it.
    Missing folder → FileNotFoundError."""
    anchor, rel = folder
    top = Path(os.path.realpath(anchor)).parts[1:]
    parts = list(top) + list(rel)
    flags = os.O_RDONLY | os.O_DIRECTORY
    fd = os.open("/", flags)
    ids = set()
    try:
        for i, part in enumerate(parts):
            if part in ("", ".", "..") or "/" in part:
                raise _EnvRefused("folder")
            if _env_is_prod_name(part):
                raise _EnvRefused("prod")
            if i == len(top):
                ids |= _env_prod_ids_fd(fd)  # the anchor folder itself
            try:
                nfd = os.open(part, flags | os.O_NOFOLLOW, dir_fd=fd)
            except OSError as e:
                if e.errno in (errno.ELOOP, errno.ENOTDIR):
                    raise _EnvRefused("folder")
                raise
            os.close(fd)
            fd = nfd
        ids |= _env_prod_ids_fd(fd)
        return fd, ids
    except BaseException:
        os.close(fd)
        raise


def _env_read_fixed(folder, name):
    """T-1349 (D): the ONE way prdt reads an env file — `name` (one of ENV_NAMES,
    else refused "name") directly in the pinned `folder` (`_env_open_folder`):
    `openat(dirfd, name, O_NOFOLLOW|O_RDONLY)` — a symlink is refused ("symlink"),
    never followed — then on the opened fd: a regular file ("notreg"), st_nlink == 1
    ("link": a hard link, another name — maybe a prod one — holds the bytes), and
    (dev, ino) no prod-named entry's (or its target's) in that folder or the
    folders above it up to the anchor ("prod"). Checked before and after the
    read; the bytes come only from that fd. Raises _EnvRefused(reason), or
    OSError (FileNotFoundError when the file or folder is absent).

    Accepted limit (stated in T-1349): a regular, neutrally named file (one of
    ENV_NAMES, one name, no prod-named link at it in the scanned folders) whose
    CONTENT is production cannot be told apart from a dev file — prdt reads it."""
    if name not in ENV_NAMES:
        raise _EnvRefused("name")
    dfd, ids = _env_open_folder(folder)
    try:
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=dfd)
        except OSError as e:
            if e.errno == errno.ELOOP:
                raise _EnvRefused("symlink")
            raise
        try:
            def verify():
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode):
                    raise _EnvRefused("notreg")
                if st.st_nlink != 1:
                    raise _EnvRefused("link")
                if (st.st_dev, st.st_ino) in ids | _env_prod_ids_fd(dfd):
                    raise _EnvRefused("prod")
            verify()
            chunks = []
            while True:
                b = os.read(fd, 65536)
                if not b:
                    break
                chunks.append(b)
            verify()
            return b"".join(chunks)
        finally:
            os.close(fd)
    finally:
        os.close(dfd)


def _env_read_first(folders, name):
    """`(folder, bytes)` from the first of `folders` (None entries skipped) holding
    `name`, or `(None, None)` when none does. A refusal is raised, never skipped
    over to the next folder."""
    for folder in folders:
        if folder is None:
            continue
        try:
            return folder, _env_read_fixed(folder, name)
        except FileNotFoundError:
            continue
    return None, None


def _env_text(data):
    """Bytes from `_env_read_fixed` -> the text stream `_env_parse_values` reads
    (utf-8, errors replaced, no newline translation — as its own open did)."""
    return io.StringIO(data.decode("utf-8", errors="replace"), newline="")


def _env_dev_refs():
    """T-1349: `(product name, shown path, machine keys, literal keys)` of the code
    folder's `.env.dev` (a track without one: the project's). `machine keys` are
    the lines written `KEY=@machine` (quotes and surrounding spaces ignored);
    `literal keys` carry some other value (names only). `machine keys` is None
    when there is no `.env.dev`. A `.env.dev` prdt refuses to read (link, hard
    link, prod, folder link) stops the command with the reason, exit 2."""
    pn, d, fb = _env_code_folder()
    if d is None:
        return None, ".env.dev", None, []
    try:
        _f, data = _env_read_first((d, fb), ".env.dev")
    except _EnvRefused as e:
        _env_fail(f".env.dev — {_ENV_REFUSE[e.args[0]]}", 2)
    except OSError as e:
        _env_fail(f".env.dev 를 읽을 수 없어요 ({e.strerror or 'read error'}).", 3)
    if data is None:
        return pn, ".env.dev", None, []
    vals = _env_parse_values(_env_text(data))
    def val(v):
        v = v.strip()
        return v[1:-1].strip() if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"" else v
    mk = [k for k, v in vals.items() if val(v) == "@machine"]
    lk = [k for k, v in vals.items() if val(v) != "@machine" and val(v)]
    return pn, ".env.dev", mk, lk


def _env_dev_write(folder, text):
    """T-1349 (D): replace `.env.dev` in the pinned `folder` with `text` — a temp
    file created O_EXCL|O_NOFOLLOW in that folder fd, then renamed onto
    `.env.dev` inside the same fd: never written through a link, never into a
    folder swapped in after the walk. Keeps an existing file's mode (else 0644)."""
    dfd, _ids = _env_open_folder(folder)
    tmp = ".env.dev.prdt-tmp"
    try:
        try:
            mode = stat.S_IMODE(os.stat(".env.dev", dir_fd=dfd, follow_symlinks=False).st_mode)
        except FileNotFoundError:
            mode = 0o644
        for attempt in (0, 1):
            try:
                fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, mode, dir_fd=dfd)
                break
            except FileExistsError:
                if attempt:
                    raise
                os.unlink(tmp, dir_fd=dfd)  # a leftover or a planted link — removed, never opened
        try:
            os.fchmod(fd, mode)
            data = text.encode("utf-8", errors="surrogateescape")
            while data:
                data = data[os.write(fd, data):]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, ".env.dev", src_dir_fd=dfd, dst_dir_fd=dfd)
    except BaseException:
        try:
            os.unlink(tmp, dir_fd=dfd)
        except OSError:
            pass
        raise
    finally:
        os.close(dfd)


_ENV_NO_TTY = "저장 실패: 값을 숨겨서 받을 수 있는 터미널이 아니에요. 저장한 키가 없어요.\n다음: 터미널에서 직접 실행하세요."
_ENV_UNSET_NO_TTY = "지우기 실패: 터미널에서만 지울 수 있어요. 지운 키가 없어요.\n다음: 터미널에서 직접 실행하세요."


def _env_is_terminal():
    return sys.stdin.isatty() and sys.stdout.isatty()


def _env_set(args_rest):
    if len(args_rest) != 1:
        _env_fail("저장 실패: 키 이름 하나가 필요해요. 저장한 키가 없어요.\n다음: prdt env set <KEY> 로 실행하세요.", 2)
    key = args_rest[0]
    if not _ENV_MACHINE_KEY_RE.fullmatch(key):
        # never echoed: a mistaken argument may BE the value (T-677 precedent); fullmatch so `FOO\n` fails
        _env_fail("저장 실패: 키 이름이 맞지 않아요. 영문 대문자 · 숫자 · _ 만 쓸 수 있어요.\n다음: 키 이름을 고쳐 다시 실행하세요.")
    if not _env_is_terminal():
        _env_fail(_ENV_NO_TTY)
    try:
        import termios
        fd = sys.stdin.fileno()
        old = termios.tcgetattr(fd)
    except Exception:
        _env_fail(_ENV_NO_TTY)
    hidden = old[:]
    hidden[3] &= ~termios.ECHO
    try:
        # ECHO goes off BEFORE the prompt is printed (T-1110): a value typed
        # ahead of the prompt is never echoed by the terminal.
        termios.tcsetattr(fd, termios.TCSANOW, hidden)
        try:
            print(f"{key} 의 값을 입력하세요 (화면에 보이지 않아요)", flush=True)
            line = sys.stdin.readline()
        finally:
            termios.tcsetattr(fd, termios.TCSADRAIN, old)
            print()
    except (KeyboardInterrupt, EOFError):
        _env_fail("저장 실패: 입력이 끝났어요. 저장한 키가 없어요.", 130)
    value = line.rstrip("\r\n")
    if not value:
        _env_fail("저장 실패: 값이 비어 있어요. 저장한 키가 없어요.")
    quoted = _env_quote(value)
    if quoted is None:
        _env_fail("저장 실패: 값에 저장할 수 없는 문자가 있어요 (줄바꿈 · 제어 문자 · 작은따옴표와 큰따옴표를 함께 쓴 값). 저장한 키가 없어요.")
    # T-1121 B: secret or plain, asked with the echo back on (the answer is not a credential).
    # Enter, y, or anything that is not n/no is a secret — the safe side.
    try:
        print("비밀값인가요? (Y/n) ", end="", flush=True)
        answer = sys.stdin.readline()
    except (KeyboardInterrupt, EOFError):
        print()
        _env_fail("저장 실패: 입력이 끝났어요. 저장한 키가 없어요.", 130)
    if not answer:
        print()
        _env_fail("저장 실패: 입력이 끝났어요. 저장한 키가 없어요.", 130)
    plain = answer.strip().lower() in ("n", "no")
    with _machine_env_locked("저장 실패"):
        text = _machine_env_text()
        lines = text.split("\n")
        all_spans = _env_spans(lines)
        mine = [s for s in all_spans if s[0] == key]
        if mine:
            # the last occurrence is the live one (dotenv: last wins); only its lines
            # (and the marker line right above them) change
            _, i0, i1 = mine[-1]
            head = re.match(r"﻿?[ \t]*(?:export[ \t]+)?", lines[i0]).group(0)
            cr = "\r" if lines[i1 - 1].endswith("\r") else ""
            mark_at = _env_marker_idx(lines, all_spans).get(i0)
            first = i0 if mark_at is None else mark_at
            bom = "﻿" if first == 0 and lines[0].startswith("﻿") else ""
            head = head.lstrip("﻿")
            new_lines = ([f"{_ENV_PLAIN_MARK}{cr}"] if plain else []) + [f"{head}{key}={quoted}{cr}"]
            new_lines[0] = bom + new_lines[0]
            lines[first:i1] = new_lines
        else:
            # a new key goes at the end. A marker already on the line right above that
            # spot (a dangling one: the store's last line, nothing below it) was written
            # for no key — it is dropped, so it can never turn this key plain; a plain
            # answer writes its own marker (T-1110 r4).
            had_nl = lines[-1] == ""
            pos = len(lines) - 1 if had_nl else len(lines)
            covered = {x for _, a, b in all_spans for x in range(a, b)}
            # ANY number of consecutive dangling markers goes, not just one.
            bom = ""
            while pos > 0 and (pos - 1) not in covered and _env_is_marker_line(lines, pos - 1):
                if pos - 1 == 0 and lines[0].startswith("\ufeff"):
                    bom = "\ufeff"  # the file's one BOM survives on its new first line
                del lines[pos - 1]
                pos -= 1
            add = ([_ENV_PLAIN_MARK] if plain else []) + [f"{key}={quoted}"]
            add[0] = bom + add[0]
            lines[pos:pos] = add if had_nl else add + [""]
        _machine_env_store("\n".join(lines), "저장 실패", "저장한 키가 없어요.")
    print(f"{key} 를 기기 범위에 저장했어요 ({_env_shown_path(machine_env_file())}). 이 기기의 모든 프로젝트가 쓸 수 있어요.")


def _env_unset(args_rest):
    if len(args_rest) != 1:
        _env_fail("지우기 실패: 키 이름 하나가 필요해요. 지운 키가 없어요.\n다음: prdt env unset <KEY> 로 실행하세요.", 2)
    # same floor as set (T-1110): an agent with no terminal never deletes a user's credential
    if not _env_is_terminal():
        _env_fail(_ENV_UNSET_NO_TTY)
    key = args_rest[0]
    with _machine_env_locked("지우기 실패"):
        text = _machine_env_text()
        lines = text.split("\n")
        mine = [s for s in _env_spans(lines) if s[0] == key] if _ENV_MACHINE_KEY_RE.match(key) else []
        if not mine:
            # never echoed: the token is not a stored key name, and may be a value (T-1110)
            _env_fail("지우기 실패: 그 키가 기기 범위에 없어요. 지운 키가 없어요.\n다음: prdt env ls 로 키 이름을 확인하세요.")
        marks = _env_marker_idx(lines, _env_spans(lines))
        for _, i0, i1 in reversed(mine):
            del lines[(marks.get(i0, i0)):i1]
        _machine_env_store("\n".join(lines), "지우기 실패", "지운 키가 없어요.")
    print(f"{key} 을 기기 범위에서 지웠어요")


def _env_ls():
    values = _machine_env_values()
    pname, shown, mkeys, lkeys = _env_dev_refs()
    if not values and not mkeys:
        print("기기 범위에 저장된 키가 없어요.\n\n다음: prdt env set <KEY> 로 저장하세요.")
        return
    plain = {k for k in _machine_env_plain_keys() if values.get(k)}
    if mkeys is None:
        nset = sum(1 for v in values.values() if v)
        empties = [k for k, v in values.items() if not v]
        print(f"기기 범위 키 {len(values)}개 · 설정됨 {nset} · 비어 있음 {len(empties)} · {_env_shown_path(machine_env_file())}")
        print()
        w = max(_display_width(k) for k in list(values) + ["키"]) + 2
        w3 = len("적용 범위") + 2 if plain else 0
        print(_pad("키", w) + _pad("상태", 10) + (_pad("적용 범위", w3) if plain else "적용 범위"))
        for k, v in values.items():
            line = _pad(k, w) + _pad("설정됨" if v else "비어 있음", 10)
            print(line + (_pad("기기 범위", w3) + "보통 값" if k in plain else "기기 범위"))
        if empties:
            print()
            print(f"{', '.join(empties)} 는 값이 비어 있어요. 다음: prdt env set {empties[0]} 로 값을 저장하세요.")
        print()
        print(f"{shown} 가 없어 env run 은 기기 범위 키를 넣지 않아요. 다음: prdt env use <KEY>")
        return
    missing = [k for k in mkeys if not values.get(k)]
    label = f"{pname} {shown}" if pname else shown
    print(f"기기 범위 키 {len(values)}개 · {label} 가 받는 키 {len(mkeys)}개 · 기기에 없음 {len(missing)}개")
    print()
    union = list(values) + [k for k in mkeys if k not in values]
    order = {k: (0 if k in mkeys and values.get(k) else 1 if k in mkeys else 2) for k in union}
    union.sort(key=lambda k: (order[k], k))

    def cell(k):
        if k not in values:
            return "—"
        if not values[k]:
            return "비어 있음"
        return "설정됨 · 보통 값" if k in plain else "설정됨"

    def used(k):
        if k not in mkeys:
            return "넣지 않음"
        return "기기 범위 값" if values.get(k) else "없음 · env run 멈춤"
    head = ["키", "기기 범위", shown, "넣는 값"]
    rows = [[k, cell(k), "@machine" if k in mkeys else "—", used(k)] for k in union[:_ENV_LS_MAX_ROWS]]
    widths = [max(_display_width(r[i]) for r in rows + [head]) + 2 for i in range(3)]
    print("".join(_pad(h, widths[i]) for i, h in enumerate(head[:3])) + head[3])
    for r in rows:
        print("".join(_pad(r[i], widths[i]) for i in range(3)) + r[3])
    if len(union) > _ENV_LS_MAX_ROWS:
        print(f"… 키 {len(union) - _ENV_LS_MAX_ROWS}개 더")
    for k in missing:
        print()
        print(f"{k} 이 기기 범위에 없어요. 다음: prdt env set {k} 로 저장하세요.")
    if lkeys:
        print()
        print(f"{shown} 에 값이 적힌 줄: {', '.join(lkeys)}. prdt 는 넣지 않아요.")


_ENV_MASK = "[가림]".encode("utf-8")


class _EnvMasker:
    """Stream filter: every occurrence of a stored machine value becomes
    `[가림]` (T-1119 B). A tail that could still grow into a value is held
    until more bytes arrive or the stream ends — a value split across two
    writes is masked whole, never shown in halves. Overlapping or touching
    matches of different values are masked as one union span; a short value
    that is also the start of a longer one is held until the longer one is
    ruled out."""

    def __init__(self, values):
        vals = set()
        for v in values:
            b = v.encode("utf-8", "surrogateescape")
            if b:
                vals.add(b)
                if b"\n" in b:  # a terminal (ONLCR) prints `\n` as `\r\n`
                    vals.add(b.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
        self.vals = sorted(vals, key=len, reverse=True)
        self.held = b""

    def _hold_from(self, buf, pos):
        n = len(buf)
        best = n
        for v in self.vals:
            lo = max(pos, n - len(v) + 1)
            first = v[:1]
            p = buf.find(first, lo, best)
            while p != -1:
                if v.startswith(buf[p:]):
                    best = p
                    break
                p = buf.find(first, p + 1, best)
        return best

    def _spans(self, buf):
        """Merged [start, end) spans of every occurrence of every value, overlapping
        or touching ones united — no value is left half-shown at an overlap."""
        raw = []
        for v in self.vals:
            p = buf.find(v)
            while p != -1:
                raw.append((p, p + len(v)))
                p = buf.find(v, p + 1)
        raw.sort()
        merged = []
        for s, e in raw:
            if merged and s <= merged[-1][1]:
                if e > merged[-1][1]:
                    merged[-1] = (merged[-1][0], e)
            else:
                merged.append((s, e))
        return merged

    def feed(self, data, final=False):
        buf = self.held + data
        self.held = b""
        if not self.vals:
            return buf
        spans = self._spans(buf)
        h = len(buf) if final else self._hold_from(buf, 0)
        for s, e in spans:  # a hold point inside a span moves to its start: the span is judged whole next time
            if s < h < e:
                h = s
        out = []
        pos = 0
        for s, e in spans:
            if s >= h:
                break
            out.append(buf[pos:s])
            out.append(_ENV_MASK)
            pos = e
        out.append(buf[pos:h])
        self.held = buf[h:]
        return b"".join(out)


_ENV_FWD_SIGNALS = ("SIGINT", "SIGQUIT", "SIGTERM", "SIGHUP", "SIGUSR1", "SIGUSR2")


def _env_write_all(fd, data):
    import select
    while data:
        try:
            n = os.write(fd, data)
        except BlockingIOError:
            select.select([], [fd], [])
            continue
        data = data[n:]


def _env_run_masked(argv, child_env, secrets, intro):
    """`env run` with every stored value masked in the child's output
    (T-1119 B). Each of the child's stdout/stderr is a pty when ours is a
    terminal (one pty for both, the child's controlling terminal, our stdin
    relayed to it in raw mode when stdin is a terminal too), otherwise a
    pipe; stdin that is not a terminal is inherited as is. Exit status and a
    death by signal are passed on as ours; INT/QUIT/TERM/HUP/USR1/USR2 sent to
    us reach the child, and a window resize reaches its pty."""
    import select, signal, termios, tty
    in_tty, out_tty, err_tty = (os.isatty(fd) for fd in (0, 1, 2))
    use_pty = out_tty or err_tty
    relay_in = use_pty and in_tty
    ref_fd = 1 if out_tty else 2
    master = slave = None
    to_close = []
    streams = {}  # read fd -> (write fd, masker)
    if use_pty:
        master, slave = os.openpty()
        try:
            termios.tcsetattr(slave, termios.TCSANOW, termios.tcgetattr(0 if in_tty else ref_fd))
        except (termios.error, OSError):
            pass
        try:
            fcntl.ioctl(master, termios.TIOCSWINSZ, fcntl.ioctl(ref_fd, termios.TIOCGWINSZ, b"\0" * 8))
        except OSError:
            pass
        to_close.append(slave)
        # one pty carries both terminal streams; it is echoed to our stdout when that is the terminal
        streams[master] = (1 if out_tty else 2, _EnvMasker(secrets))
    fds = []
    for i, is_tty in ((1, out_tty), (2, err_tty)):
        if is_tty:
            fds.append(slave)
        else:
            r, w = os.pipe()
            to_close.append(w)
            streams[r] = (i, _EnvMasker(secrets))
            fds.append(w)
    stdin_fd = slave if relay_in else None
    ctty = 0 if relay_in else (1 if out_tty else 2)

    # signals, set before the spawn so none lands on prdt alone: a pty child is in its own
    # session, so every forwarded signal goes to its group; a pipe child shares our group —
    # a terminal Ctrl-C / Ctrl-\ already reached it, so INT/QUIT are forwarded only when we
    # are not a terminal's foreground group
    tty_fd = None
    if not use_pty:
        try:
            tty_fd = os.open("/dev/tty", os.O_RDONLY | os.O_NOCTTY)
        except OSError:
            tty_fd = None

    child = []  # the Popen once spawned; a signal that lands before that is held, then sent
    early = []

    def _forward(signum, _frame):
        if not child:
            early.append(signum)
            return
        if not use_pty and signum in (signal.SIGINT, signal.SIGQUIT) and tty_fd is not None:
            try:
                if os.tcgetpgrp(tty_fd) == os.getpgrp():
                    return
            except OSError:
                pass
        try:
            if use_pty:
                os.killpg(child[0].pid, signum)
            else:
                os.kill(child[0].pid, signum)
        except OSError:
            pass

    old_handlers = {}
    for name in _ENV_FWD_SIGNALS:
        s = getattr(signal, name)
        old_handlers[s] = signal.signal(s, _forward)
    if use_pty:
        def _winch(_signum, _frame):
            try:
                fcntl.ioctl(master, termios.TIOCSWINSZ, fcntl.ioctl(ref_fd, termios.TIOCGWINSZ, b"\0" * 8))
            except OSError:
                pass
        old_handlers[signal.SIGWINCH] = signal.signal(signal.SIGWINCH, _winch)

    def _restore_signals():
        for s, h in old_handlers.items():
            signal.signal(s, h)
        if tty_fd is not None:
            os.close(tty_fd)

    _env_write_all(1, _EnvMasker(secrets).feed(intro.encode("utf-8", "surrogateescape"), final=True))

    def _child_setup():
        if use_pty:
            try:
                fcntl.ioctl(ctty, termios.TIOCSCTTY, 0)
            except OSError:
                pass

    try:
        proc = subprocess.Popen(argv, env=child_env, stdin=stdin_fd, stdout=fds[0], stderr=fds[1],
                                close_fds=True, start_new_session=use_pty,
                                preexec_fn=_child_setup if use_pty else None)
    except OSError:
        _restore_signals()
        for fd in to_close + list(streams):
            os.close(fd)
        _env_fail(f"실행 실패: {shlex.quote(argv[0])} 를 실행할 수 없어요. 키를 넣은 프로세스가 없어요.", 127)
    for fd in to_close:
        os.close(fd)
    child.append(proc)
    for signum in early:
        _forward(signum, None)

    saved_tc = None
    if relay_in:
        try:
            saved_tc = termios.tcgetattr(0)
            tty.setraw(0, termios.TCSANOW)
        except termios.error:
            saved_tc = None
    if master is not None:
        fl = fcntl.fcntl(master, fcntl.F_GETFL)
        fcntl.fcntl(master, fcntl.F_SETFL, fl | os.O_NONBLOCK)

    pending_in = b""
    stdin_open = relay_in
    # read until every output stream ends — a grandchild still holding one keeps it masked
    # (as `cmd | cat` waits for it); the exit status is the child's own
    try:
        while streams:
            rlist = list(streams)
            if stdin_open and not pending_in:
                rlist.append(0)
            wlist = [master] if pending_in and master in streams else []
            try:
                r, w, _ = select.select(rlist, wlist, [])
            except InterruptedError:
                continue
            if 0 in r:
                d = os.read(0, 65536)
                if d:
                    pending_in += d
                else:
                    stdin_open = False
            if w:
                try:
                    n = os.write(master, pending_in)
                    pending_in = pending_in[n:]
                except BlockingIOError:
                    pass
                except OSError:
                    pending_in = b""
                    stdin_open = False
            for fd in [f for f in r if f in streams]:
                out_fd, masker = streams[fd]
                try:
                    d = os.read(fd, 65536)
                except BlockingIOError:
                    continue
                except OSError:  # EIO: the pty's last slave closed
                    d = b""
                try:
                    _env_write_all(out_fd, masker.feed(d, final=not d))
                except BrokenPipeError:
                    d = b""  # nobody reads our side: close the child's, as a pipe would
                if not d:
                    del streams[fd]
                    os.close(fd)
        status = proc.wait()
    finally:
        if saved_tc is not None:
            termios.tcsetattr(0, termios.TCSADRAIN, saved_tc)
        _restore_signals()
    if status < 0:
        signal.signal(-status, signal.SIG_DFL)
        os.kill(os.getpid(), -status)
        sys.exit(128 - status)
    sys.exit(status)


def _env_run(args_rest):
    argv = list(args_rest)
    if argv and argv[0] == "--":
        argv = argv[1:]
    if not argv:
        _env_fail("실행 실패: 실행할 명령이 없어요. 키를 넣은 프로세스가 없어요.\n다음: prdt env run -- <명령> 으로 실행하세요.", 2)
    values = _machine_env_values()
    plain = _machine_env_plain_keys()
    _, shown, mkeys, _lk = _env_dev_refs()
    cmdline = " ".join(shlex.quote(a) for a in argv)
    if mkeys is None:
        inject = {}
        intro = f"{shown} 가 없어 기기 범위 키를 넣지 않아요. 다음: prdt env use <KEY>\n{cmdline} 를 실행해요.\n"
    else:
        missing = [k for k in mkeys if not values.get(k)]
        if missing:
            _env_fail(f"실행 안 함: {shown} 가 받는 {', '.join(missing)} 가 기기 범위에 없거나 비어 있어요. 실행한 프로세스가 없어요.\n"
                      f"다음: prdt env set {missing[0]} 로 저장하세요.", 2)
        inject = {k: values[k] for k in mkeys}
        names = f" 키: {', '.join(mkeys)}" if mkeys else ""
        intro = f"{shown} 가 받는 키 {len(mkeys)}개를 기기 범위 값으로 넣어 {cmdline} 를 실행해요.{names}\n"
    child_env = dict(os.environ)
    child_env.update(inject)
    # every secret key's value is masked, the skipped ones too: a secret machine value is never
    # shown. A key saved as plain (T-1121 B) passes through; a key with no flag is a secret.
    secrets = [v for k, v in values.items() if v and k not in plain]
    if secrets:
        sys.stdout.flush()
        return _env_run_masked(argv, child_env, secrets, intro)
    print(intro, end="", flush=True)
    try:
        os.execvpe(argv[0], argv, child_env)
    except OSError:
        _env_fail(f"실행 실패: {shlex.quote(argv[0])} 를 실행할 수 없어요. 키를 넣은 프로세스가 없어요.", 127)


def _env_use(args_rest):
    """T-1349: `prdt env use <KEY>` — append `KEY=@machine` to the code folder's
    `.env.dev` (created when absent). Writes a reference, never a value. A bad
    KEY argument is never echoed (it may be a pasted value)."""
    if len(args_rest) != 1:
        _env_fail("추가 실패: 키 이름 하나가 필요해요. 쓴 줄이 없어요.\n다음: prdt env use <KEY> 로 실행하세요.", 2)
    if not _ENV_MACHINE_KEY_RE.fullmatch(args_rest[0]):
        # never echoed: a mistaken argument may BE the value (T-677 precedent); fullmatch so `FOO\n` fails
        _env_fail("추가 실패: 키 이름이 맞지 않아요. 영문 대문자 · 숫자 · _ 만 쓸 수 있어요. 쓴 줄이 없어요.\n다음: 키 이름을 고쳐 다시 실행하세요.", 2)
    key = args_rest[0]
    pn, d, _fb = _env_code_folder()
    if d is None:
        _env_fail("추가 실패: 프로젝트나 track 안이 아니에요. 쓴 줄이 없어요.\n다음: 프로젝트 폴더 안에서 실행하세요.", 2)
    text = ""
    try:
        data = _env_read_fixed(d, ".env.dev")  # T-1349 (D): pinned folder fd, never through a link
    except FileNotFoundError:
        data = None
    except _EnvRefused as e:
        _env_fail(f"추가 실패: .env.dev — {_ENV_REFUSE[e.args[0]]} 쓴 줄이 없어요.", 2)
    except OSError as e:
        _env_fail(f"추가 실패: .env.dev 를 읽을 수 없어요 ({e.strerror or 'read error'}). 쓴 줄이 없어요.", 3)
    if data is not None:
        vals = _env_parse_values(_env_text(data))
        text = data.decode("utf-8", errors="surrogateescape")
        if key in vals:
            if vals[key].strip().strip("'\"").strip() == "@machine":
                print(f"{key} 는 이미 .env.dev 에 기기 범위 키로 적혀 있어요.")
                return
            _env_fail(f"추가 실패: {key} 가 .env.dev 에 다른 값으로 적혀 있어요. 쓴 줄이 없어요.\n다음: 그 줄을 직접 {key}=@machine 으로 고치세요.", 1)
    if text and not text.endswith("\n"):
        text += "\n"
    try:
        _env_folder_path(d).mkdir(parents=True, exist_ok=True)  # the walk below still refuses a link on the way
        _env_dev_write(d, text + f"{key}=@machine\n")
    except _EnvRefused as e:
        _env_fail(f"추가 실패: .env.dev — {_ENV_REFUSE[e.args[0]]} 쓴 줄이 없어요.", 2)
    except OSError as e:
        _env_fail(f"추가 실패: .env.dev 에 쓸 수 없어요 ({e.strerror or 'write error'}). 쓴 줄이 없어요.", 3)
    have = bool(_machine_env_values().get(key))
    nxt = "prdt env run -- <명령> 으로 실행하세요." if have else f"prdt env set {key} 로 값을 저장하세요."
    print(f"{key}=@machine 을 .env.dev 에 적었어요.\n다음: {nxt}")


def cmd_env(args):
    action = args.action
    rest = list(args.rest or [])
    if action == "set":
        return _env_set(rest)
    if action == "unset":
        return _env_unset(rest)
    if action == "ls":
        return _env_ls()
    if action == "run":
        return _env_run(rest)
    if action == "use":
        return _env_use(rest)
    if not rest:
        _env_fail(f"prdt env check: a file name is required — one of {_ENV_NAMES_SHOWN}", 2)
    return _env_check(argparse.Namespace(file=rest[0], keys=rest[1:]))


def _env_check(args):
    """`prdt env check <name> [KEY ...]` — see module header above. T-1349 (D):
    `<name>` is one of ENV_NAMES, read from the code folder (a track: its top;
    `.env.dev` falls back to the project's, as `env run` reads it) — never a
    path; anything else is refused naming the allowed names, the argument not
    echoed. Every branch below prints only: a key name FROM THE FILE (never
    the caller's raw argument text — a KEY argument absent from the file is
    reported by its 1-based position instead, since it may itself be a pasted
    value: T-677 QA re-grill, `prdt env check .env "$TOKEN"` must never put the
    expanded value on stdout even when the session record kept `$TOKEN`
    unexpanded), the literal words `set` / `empty` / `absent`, and an integer
    length. No branch formats a value."""
    name = args.file
    if name not in ENV_NAMES:
        # the argument is never echoed: a mistaken paste can put a value where a name belongs (T-677 QA S2)
        _env_fail(f"prdt env check: {_ENV_REFUSE['name']}\n다음: 코드 폴더의 파일을 prdt env check .env.local [KEY] 처럼 이름으로 확인하세요.", 2)
    _pn, d, fb = _env_code_folder()
    if d is None:
        _env_fail("prdt env check: 프로젝트나 track 안이 아니에요.\n다음: 프로젝트 폴더 안에서 실행하세요.", 2)
    try:
        _f, data = _env_read_first((d, fb) if name == ".env.dev" else (d,), name)
    except _EnvRefused as e:
        _env_fail(f"prdt env check: {name} — {_ENV_REFUSE[e.args[0]]}", 2)
    except OSError as e:
        print(f"prdt env check: cannot read the given file: {e.strerror or 'read error'}", file=sys.stderr)
        sys.exit(3)
    if data is None:
        print(f"prdt env check: cannot read the given file: {name} is not in the code folder", file=sys.stderr)
        sys.exit(3)
    lengths = _env_parse_file(_env_text(data))

    keys = list(args.keys or [])
    if not keys:
        for key in sorted(lengths):
            length = lengths[key]
            print(f"{key}  empty" if length == 0 else f"{key}  set  len={length}")
        sys.exit(0)

    worst = 0
    for idx, key in enumerate(keys, start=1):
        if not _ENV_KEY_RE.match(key):
            # T-677 QA S2 (PO decision): a KEY argument that does not match
            # the key pattern is never echoed — it may BE a value the caller
            # pasted by mistake (e.g. `prdt env check f "$TOKEN"`), and
            # echoing it back would defeat the whole probe. Reported by
            # position only.
            print(f"KEY#{idx}  invalid-key-argument")
            worst = max(worst, 3)
            continue
        if key not in lengths:
            # T-677 QA re-grill S1 fix2 (PO decision): a KEY argument absent
            # from the file is never echoed by text, matching-key-pattern or
            # not — it may BE a value the caller pasted by mistake (e.g.
            # `prdt env check f "$TOKEN"`), and the file record keeps the
            # unexpanded `$TOKEN` while stdout would otherwise carry the
            # expanded value. Reported by position only, same shape as the
            # invalid-key-argument branch below.
            print(f"#{idx}  absent")
            worst = max(worst, 1)
            continue
        length = lengths[key]
        if length == 0:
            print(f"{key}  empty")
            worst = max(worst, 2)
        else:
            print(f"{key}  set  len={length}")
    sys.exit(worst)


def installed_prdt_version():
    """The installed prdt's release version (T-941) — the newest `## <version>`
    section of the code repo's docs/RELEASES.md, the same source `prdt update`
    compares against. The repo is the script's own checkout when run from it,
    else the `PRDT_REPO` the installer recorded in `prdt.env` (the installed
    `~/.prdt/bin` copy has no repo beside it). None when neither is readable."""
    parents = Path(__file__).resolve().parents
    # T-1082: the checkout root only when this file really sits in
    # <repo>/packages/core/scripts — never parents[3] of an arbitrary copy.
    in_checkout = len(parents) > 3 and [parents[i].name for i in range(3)] == ["scripts", "core", "packages"]
    roots = [parents[3]] if in_checkout else []
    try:
        for line in (prdt_home() / "prdt.env").read_text(encoding="utf-8").splitlines():
            if line.startswith("PRDT_REPO="):
                # install.sh writes `<clone>/packages/core` — resolve to the clone
                # root (as run_update_check does); a clone-root value passes through.
                repo = line.split("=", 1)[1].strip()
                roots.append(Path(git_toplevel(repo) or repo))
    except OSError:
        pass
    for r in roots:
        v, _ = releases_local(r)
        if v:
            return v
    return None
