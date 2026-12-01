# prdt CLI part `update_check` (T-1585): update check state + lock + RELEASES.md parse (T-393 → T-1614)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("update_check")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── update check (T-393 → T-1614: once a day, detached, cache only) ──────────
# T-1614 (T-1447 option C, user-confirmed 2026-11-20): `prdt` start no longer
# ASKS. The start-time prompt sat right before Claude Code took the screen
# (T-957), so whatever it printed was covered at once and a skipped check said
# nothing at all (T-1447 reproduced four silent skip paths). Now:
#   · start (`maybe_start_update_check`, from main()): a tty run whose daily check
#     is due starts ONE detached `prdt _update-check` and goes on — no network, no
#     git, no output, no state write in the foreground. CI / non-tty (hook, pipe)
#     runs start nothing (T-1100 boundary kept).
#   · the detached check (`run_update_check`) writes the cache below. A good
#     verdict spends the day; `norepo` / `failed` leave it unspent so the next tty
#     start retries (design table ④ "다음 시작에 다시 시도").
#   · install only through `prdt update` (design ②-a); readers of the cache are
#     the statusline (T-1615) and the session-end line (T-1616) via `update_notice`.
#
# UPDATE_STATE_SHAPE — `~/.prdt/update-state.json` (tooling-owned,
# contracts/runtime-writes), the contract T-1615 · T-1616 read:
#   last_check        "YYYY-MM-DD"  local day of the last check that reached a
#                                   verdict (= last good check; `cmd_update`'s skip
#                                   stamps it too). Throttle key.
#   last_check_basis  "local"       (absent = legacy UTC date, judged by mtime, T-927)
#   last_result       "ok" | "norepo" | "failed"   outcome of the LAST attempt
#                                   (absent = written before T-1614)
#   last_ok_at        local ISO 8601 time of the last good check, e.g.
#                                   "2026-11-20T17:05:12+09:00" (absent = none yet)
#   known_update      {"new": "<version>"}  present only while the last good check
#                                   saw a newer release; kept through norepo / failed.
#                                   Control bytes already stripped.
# What a surface shows from it: `update_notice` (table ④ mapping, tested in
# test/scripts/prdt-update-check-background.test.ts).
#   · pending version comes from REMOTE <codeRoot>/docs/RELEASES.md (T-393/T-749,
#     section = ^## , version = first token after '## ').

UPDATE_CHECK_STALE_DAYS = 3   # design ④: a failed check is shown once the last good one is older (proposed value)

def prdt_repo_dir():
    """PRDT_REPO (=<clone>/packages/core) from ~/.prdt/prdt.env, or None."""
    env = Path.home() / ".prdt" / "prdt.env"
    if env.is_file():
        try:
            for line in env.read_text(encoding="utf-8").splitlines():
                if line.startswith("PRDT_REPO="):
                    p = line.split("=", 1)[1].strip()
                    if p and Path(p).is_dir():
                        return Path(p)
        except OSError:
            pass
    return None


def _update_state_path():
    return Path.home() / ".prdt" / "update-state.json"


def _read_update_state():
    """The cache as a dict — missing, unreadable or a non-object JSON value
    (`[]`, `"x"`, `3`) all read as empty (T-1614 QA: a non-object crashed every
    tty start)."""
    st = read_json(_update_state_path())
    return st if isinstance(st, dict) else {}


# T-1614 QA qa1: single flight. One flock on ~/.prdt/run/update-check.lock
# (tooling-owned `run/`, contracts/runtime-writes) covers the whole check —
# network steps AND the state read-modify-write. A start that cannot take it
# (a check is running) spawns nothing; one that can hands its locked open file
# to the child (pass_fds + _UPDATE_CHECK_LOCK_ENV) so the lock is never free
# between spawn and check. flock dies with its holder, so a crashed or killed
# check leaves no stale lock — the file left behind is harmless.
# T-1614 QA qa2: the lock sits beside the state it guards (HOME/.prdt, never
# PRDT_HOME), so two PRDT_HOMEs under one HOME share one lock. A lock file that
# exists but is not writable is opened read-only (flock needs no write access).
# A lock path that cannot be opened at all (run/ read-only with no lock file,
# run/ a regular file) never stops the check: it runs unlocked
# (_UPDATE_CHECK_UNLOCKED) — single flight is lost on that machine, the check is not.
_UPDATE_CHECK_LOCK_ENV = "PRDT_UPDATE_CHECK_LOCK_FD"
_UPDATE_CHECK_UNLOCKED = object()


def _update_check_lock_path():
    return _update_state_path().parent / "run" / "update-check.lock"


def _update_check_lock_open():
    """The lock file opened for flock — append (creates it), else read-only — or
    None when it cannot be opened at all."""
    p = _update_check_lock_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    for mode in ("a", "r"):
        try:
            return open(p, mode)
        except OSError:
            continue
    return None


def _update_check_lock_try():
    """The lock file, open and flock'ed (non-blocking); None when a check holds
    it; _UPDATE_CHECK_UNLOCKED when the lock path is unusable."""
    fh = _update_check_lock_open()
    if fh is None:
        return _UPDATE_CHECK_UNLOCKED
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fh
    except OSError:
        fh.close()
        return None


def _update_check_lock_inherited():
    """The fd a start handed this check, when it really is the lock file (same
    inode); None otherwise. The env var is removed so nothing below inherits it."""
    raw = os.environ.pop(_UPDATE_CHECK_LOCK_ENV, None)
    try:
        fd = int(raw)
        a, b = os.fstat(fd), os.stat(_update_check_lock_path())
        if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino):
            return None
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)   # already ours: same open file description
        return os.fdopen(fd, "rb")                       # a holder only; the start may have opened it read-only
    except (TypeError, ValueError, OSError):
        return None


@contextlib.contextmanager
def _update_check_lock():
    """Hold the check lock for the block: the inherited one, else wait for it
    (a direct `prdt _update-check` queued behind a running check — the caller
    re-reads the cache under the lock and finds the check no longer due). An
    unusable lock path runs the block unlocked; never raises."""
    fh = _update_check_lock_inherited()
    try:
        if fh is None:
            fh = _update_check_lock_open()
            if fh is not None:
                try:
                    fcntl.flock(fh, fcntl.LOCK_EX)
                except OSError:
                    pass
        yield
    finally:
        if fh is not None:
            fh.close()


def _local_day(ts=None):
    """T-927: calendar day (YYYY-MM-DD) in the device's local timezone."""
    d = datetime.now() if ts is None else datetime.fromtimestamp(ts)
    return d.strftime("%Y-%m-%d")


def _update_check_due(state, state_mtime, now_ts=None):
    """T-927: True when the once-a-day update check has not run on today's LOCAL
    day. A `last_check_basis == "local"` state stores the local date directly.
    A legacy state (UTC date, no basis key) is read through the state file's
    mtime — written at the moment of the last check — converted to a local day,
    so neither a second prompt on the same local day nor a skipped extra day."""
    today = _local_day(now_ts)
    last = state.get("last_check")
    if not last:
        return True
    if state.get("last_check_basis") == "local":
        return last != today
    if state_mtime is None:
        return last != today
    return _local_day(state_mtime) != today


def _write_update_state(state):
    try:
        p = _update_state_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, json.dumps(state, indent=2) + "\n")
    except OSError:
        pass


def _parse_releases(text):
    """(version, section_text) of the NEWEST `## ` section in a RELEASES.md body,
    or (None, None). T-394 contract: section boundary ^## , version = first token
    after '## '. Preamble above the first `## ` is ignored."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if l.startswith("## ")), None)
    if start is None:
        return None, None
    tok = lines[start][3:].split()
    if not tok:
        return None, None
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    return tok[0], "\n".join(lines[start:end]).rstrip("\n")


def _parse_all_releases(text):
    """Every `## <version>` section in a RELEASES.md body, as
    `[(version, section_text), ...]` in file order (newest first, by the format's
    own convention). Same anchor as `_parse_releases` (T-394): section boundary
    `^## `, version = first whitespace token after `## `. T-749: `prdt update`
    shows every version BETWEEN installed and new, not just the newest, before it
    installs (no question since T-1624)."""
    lines = text.splitlines()
    starts = [i for i, l in enumerate(lines) if l.startswith("## ")]
    out = []
    for idx, start in enumerate(starts):
        tok = lines[start][3:].split()
        if not tok:
            continue
        end = starts[idx + 1] if idx + 1 < len(starts) else len(lines)
        out.append((tok[0], "\n".join(lines[start:end]).rstrip("\n")))
    return out


def _releases_sections(code_root_path):
    """Every `## <version>` anchor in RELEASES.md, as a set of version tokens.
    Same anchor the updater parses (T-394): first whitespace token after `## `."""
    try:
        text = (Path(code_root_path) / "docs" / "RELEASES.md").read_text(encoding="utf-8")
    except OSError:
        return set()
    return _releases_tokens(text)


def _releases_tokens(text):
    """The `## <version>` anchor tokens of RELEASES.md text (T-1562: shared by the work-copy and the
    `git show <commit>:docs/RELEASES.md` readers)."""
    return {l[3:].split()[0] for l in text.splitlines()
            if l.startswith("## ") and l[3:].split()}
