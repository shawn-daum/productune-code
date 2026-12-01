# prdt CLI part `update_check_run` (T-1585): update check run · `prdt _update-check` · update_notice (T-1614)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("update_check_run")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def releases_pending_between(code_root, installed_version, timeout=None):
    """(new_version, [(version, section_text), ...]) — every REMOTE RELEASES.md
    section strictly above `installed_version`, newest first; `new_version` is
    the newest of those. `(None, [])` on any fetch failure or when nothing
    qualifies. T-749: `prdt update` shows the notes of EVERY version between
    installed and new, not just the newest one, then installs without asking
    (T-1624; the run-time nudge is gone, T-1614) — same remote-read rationale T-393 set
    (an out-of-date install's LOCAL RELEASES.md carries no pending
    section, so the notes must come from the new version's copy, not the
    pre-update local one). `installed_version` unparseable/None → every
    parseable remote section qualifies (mirrors `_newer_version`'s "unreadable
    local leaves nothing to compare against" posture)."""
    return _releases_pending(code_root, installed_version, timeout) or (None, [])


def _releases_pending(code_root, installed_version, timeout=None):
    """`releases_pending_between`, but None when a step FAILED (detached HEAD,
    fetch, show, timeout) instead of folding that into "nothing newer" — the
    detached check records a failed step as `failed`, never as an `ok` that
    spends the day and drops `known_update` (T-1614 QA qa1)."""
    timeout = _remote_git_timeout(timeout)
    def g(*a, t=timeout):
        return subprocess.run(["git", "-C", str(code_root), *a],
                              capture_output=True, text=True, timeout=t)
    try:
        branch = g("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if not branch or branch == "HEAD":
            return None
        if g("fetch", "origin", branch).returncode != 0:
            return None
        s = g("show", f"origin/{branch}:docs/RELEASES.md")
        if s.returncode != 0:
            return None
    except (subprocess.TimeoutExpired, OSError):
        return None
    ik = _version_key(installed_version)
    out = []
    for v, text in _parse_all_releases(s.stdout):
        vk = _version_key(v)
        if vk is None:
            continue
        if ik is not None and vk <= ik:
            continue
        out.append((v, text))
    if not out:
        return None, []
    out.sort(key=lambda pair: _version_key(pair[0]), reverse=True)
    return out[0][0], out


def remote_ahead(code_root, timeout=None):
    """True only when `origin/<current-branch>` is STRICTLY AHEAD of local HEAD —
    i.e. local HEAD is an ancestor of the remote tip and the two differ, which is
    exactly the case `cmd_update`'s `pull --ff-only` can satisfy. False when equal,
    when local is ahead, and when the two have diverged. None on any failure
    (detached HEAD, branch absent on origin, offline, 2s timeout, no remote) →
    caller degrades to silence.

    T-456: this used to be `remote != local` with a note that direction was
    deliberately not asserted ("matching the 구 productune update contract"). That
    made every clone that is AHEAD of origin — i.e. every dev clone, all cycle
    long — get a daily prompt no choice could satisfy: `update now` either aborts
    on the dirty tree or fast-forwards to a no-op, so only `skip` ends it. The
    nudge exists to offer an update that can be taken; a non-fast-forwardable
    difference is not one."""
    timeout = _remote_git_timeout(timeout)
    def g(*a, t=timeout):
        return subprocess.run(["git", "-C", str(code_root), *a],
                              capture_output=True, text=True, timeout=t)
    try:
        branch = g("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        local = g("rev-parse", "HEAD").stdout.strip()
        if not branch or branch == "HEAD" or not local:   # detached / no commit
            return None
        r = g("ls-remote", "origin", branch)
        if r.returncode != 0 or not r.stdout.strip():     # offline / no remote / branch not on origin
            return None
        remote = r.stdout.split()[0].strip()
        if remote == local:                               # up to date — no fetch needed
            return False
        # Direction needs the remote COMMIT, not just its SHA: fetch it (objects
        # land locally, no working-tree change), then ask whether local is an
        # ancestor of it. Non-zero = not an ancestor (local ahead / diverged) or
        # the object is unreachable (shallow clone) — both mean "no offer".
        if g("fetch", "origin", branch).returncode != 0:
            return None
        rc = g("merge-base", "--is-ancestor", local, remote).returncode
        return {0: True, 1: False}.get(rc)   # 1 = not an ancestor; any other exit (128 …) = the check failed (T-1614 QA qa2)
    except (subprocess.TimeoutExpired, OSError):
        return None


def _version_key(v):
    """Sortable key for a `v<N>.<m>[.<p>]` release tag, or None when unparseable.
    Tuple compare gives the right order across lengths: v1.5 < v1.5.1 < v1.6."""
    m = re.match(r"^v?(\d+(?:\.\d+)*)", (v or "").strip(), re.ASCII)
    return tuple(int(x) for x in m.group(1).split(".")) if m else None


def releases_local(code_root):
    """(version, section_text) of the newest section in the LOCAL docs/RELEASES.md,
    or (None, None) when the file is absent/unreadable/sectionless."""
    try:
        return _parse_releases((Path(code_root) / "docs" / "RELEASES.md").read_text(encoding="utf-8"))
    except OSError:
        return None, None


def _newer_version(remote_v, local_v):
    """T-456: True only when the remote's newest release section advertises a version
    strictly above the installed one — never an equal or lower version (the v1.5 offered
    to a clone already on v1.6 was the reported defect). An unparseable REMOTE version
    is not provably an upgrade → False (silence). An unreadable LOCAL RELEASES.md leaves
    nothing to compare against → True, because the caller only reaches here once
    `remote_ahead` has already proven the clone is strictly behind; failing closed here
    would silently strand such an install."""
    rk = _version_key(remote_v)
    if rk is None:
        return False
    lk = _version_key(local_v)
    return True if lk is None else rk > lk


# T-785 F4: C0 (0x00-0x1F) + DEL (0x7F) + C1 (0x80-0x9F), minus tab (0x09) and
# newline (0x0A) — release-notes text is printed straight from a REMOTE
# docs/RELEASES.md and must never carry a raw control byte onto the terminal.
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _strip_control_chars(s):
    """`s` with every C0/C1 control character removed except tab and newline
    (T-785 F4) — used on every piece of a REMOTE RELEASES.md section (version
    token, header, body line) before it reaches a `print()`."""
    return _CONTROL_CHAR_RE.sub("", s or "")


def _render_update_notes(m, installed, new_version, sections):
    """The version+notes box `cmd_update` shows (the run-time nudge is gone, T-1614)
    (T-749). Rules-only frame (no right border) — sidesteps CJK double-width
    misalignment that a boxed layout would get wrong; each section's own body
    prints under its own `## <version> — <title>` header, verbatim, newest
    first. `sections`: `[(version, section_text), ...]` as `releases_pending_between`
    returns — every version strictly above `installed`, up to and including
    `new_version`.

    T-785 F4: `sections`/`new_version` come straight off a REMOTE
    `docs/RELEASES.md` (`git show origin/<branch>:…`) printed right before the
    install runs (T-749 showed it on a consent screen; no question since
    T-1624) — a control character in
    there (cursor move, alt-screen switch, an OSC sequence) would otherwise
    land on the terminal verbatim. Every piece taken from that remote text is
    run through `_strip_control_chars` first; the box's own drawing (the
    rule, the catalog strings) is trusted local text and untouched."""
    rule = "─" * 64
    print(rule)
    print(f"  {msg(m, 'update.version-line', installed=installed, new=_strip_control_chars(new_version))}")
    print(rule)
    if not sections:
        # T-749b: origin ahead in git but no qualifying RELEASES.md section —
        # still show the box and install (T-1624: no question), just with no notes.
        print(f"  {msg(m, 'update.no-notes')}")
    for idx, (_version, text) in enumerate(sections):
        lines = text.splitlines()
        header = _strip_control_chars(lines[0][3:].strip() if lines else _version)
        if idx:
            print()                    # one blank line between sections, none before the closing rule
        print(f"  {header}")
        for line in lines[1:]:
            line = _strip_control_chars(line)
            print(f"    {line}" if line.strip() else "")
    print(rule)


def _nudge_known_update_to_stderr():
    """T-1100: print the `update.noninteractive` line to stderr when an earlier tty
    run already recorded a pending update (state["known_update"]) that is still
    newer than the installed version. Read-only: state and local RELEASES.md only."""
    try:
        known = _read_update_state().get("known_update")
        new = known.get("new") if isinstance(known, dict) else None
        if not new or not isinstance(new, str):
            return
        repo = prdt_repo_dir()
        code_root = git_toplevel(repo) if repo else None
        if code_root is None:
            return
        installed, _ = releases_local(code_root)
        if installed and not _newer_version(new, installed):
            return
        print(msg(load_messages(), "update.noninteractive", installed=installed or "?",
                  new=_strip_control_chars(new)), file=sys.stderr)
    except Exception:
        return


def maybe_start_update_check(cmd):
    """T-1614 start step — called from main() before dispatch. Never prompts, never
    prints, never touches the network or git and never writes state: when today's
    check is due it spawns one detached `prdt _update-check` (run_update_check) and
    returns. CI and non-tty runs (hook / pipe) spawn nothing (T-1100); a run piped
    inside the user's terminal still gets the cached one-line notice on stderr."""
    if cmd in ("update", "preflight", "_update-check"):   # the updater checks itself; preflight's stdout is JSON
        return
    if os.environ.get("CI"):
        return
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        # T-1100 (PO): `prdt … | less` (stdout a pipe, stderr a tty) keeps the cached
        # signal — no network call, no state write. A hook (stderr not a tty) stays silent.
        if not sys.stdout.isatty() and sys.stderr.isatty():
            _nudge_known_update_to_stderr()
        return
    if not _update_check_due_now():
        return
    lock = _update_check_lock_try()          # a check is running → start none (single flight)
    if lock is None:
        return
    held = lock is not _UPDATE_CHECK_UNLOCKED   # unusable lock path → the check still runs, unlocked
    try:
        # T-1352: stdin=DEVNULL — a detached child holding the user's tty can reset its
        # termios under the Claude Code session `prdt` is about to start.
        subprocess.Popen([sys.executable, os.path.realpath(__file__), "_update-check"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True,
                         pass_fds=(lock.fileno(),) if held else (),
                         env={**os.environ, _UPDATE_CHECK_LOCK_ENV: str(lock.fileno())} if held else
                             {k: v for k, v in os.environ.items() if k != _UPDATE_CHECK_LOCK_ENV})
    except Exception:
        return
    finally:
        if held:
            lock.close()                     # the child's copy keeps the lock held


def _update_check_due_now():
    try:
        mtime = _update_state_path().stat().st_mtime
    except OSError:
        mtime = None
    return _update_check_due(_read_update_state(), mtime)


def run_update_check():
    """T-1614: the once-a-day check itself (`prdt _update-check`, detached). Writes
    UPDATE_STATE_SHAPE; prints nothing, installs nothing. T-1447's four skip reasons
    map as design table ④: already checked today → not started at all (the cache
    keeps saying what it knew); repo path missing → `norepo`; no newer release →
    `ok` without `known_update`; check failed (offline / timeout / any failed
    ls-remote · fetch · show) → `failed`. Runs under the check lock, and only
    while the check is still due when the lock is taken (T-1614 QA qa1)."""
    with _update_check_lock():
        if _update_check_due_now():
            _run_update_check_locked()


def _run_update_check_locked():
    repo = prdt_repo_dir()
    code_root = git_toplevel(repo) if repo else None    # <clone>/packages/core → <clone> (T-394 anchor)
    if code_root is None:
        return _record_update_check("norepo")
    ahead = remote_ahead(code_root)                     # ls-remote + ancestry gate (T-456)
    if ahead is None:
        return _record_update_check("failed")
    new = None
    if ahead:
        installed, _ = releases_local(code_root)
        pending = _releases_pending(code_root, installed)                 # REMOTE RELEASES (T-393)
        if pending is None:
            return _record_update_check("failed")
        new_version, _ = pending
        if new_version and _newer_version(new_version, installed):        # T-456: never an equal-or-lower
            new = _strip_control_chars(new_version)
    return _record_update_check("ok", new)


def _record_update_check(result, new=None):
    """Merge one check outcome into the cache, re-read at write time so a concurrent
    `prdt update` write is not undone. Only `ok` spends the day and touches
    `last_ok_at` / `known_update`. Called under the check lock."""
    state = _read_update_state()
    state["last_result"] = result
    if result == "ok":
        state["last_check"] = _local_day()
        state["last_check_basis"] = "local"
        state["last_ok_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
        if new:
            state["known_update"] = {"new": new}
        else:
            state.pop("known_update", None)
    _write_update_state(state)


def cmd_update_check(_args):
    run_update_check()


def update_notice(state, today=None, installed=None):
    """T-1614: what the statusline / session-end line show from UPDATE_STATE_SHAPE
    (design table ④), or None for nothing:
      {"kind": "norepo"}                     repo path missing (can neither check nor install)
      {"kind": "new", "new": "<version>"}    a newer release is known (and, when `installed`
                                             is given, still above it)
      {"kind": "failed", "last_ok": "YYYY-MM-DD" | None}
                                             the last check failed and the last good one is
                                             more than UPDATE_CHECK_STALE_DAYS days old (or none)
    `today`: "YYYY-MM-DD" (default: local today)."""
    if not isinstance(state, dict):
        return None
    result = state.get("last_result")
    if result == "norepo":
        return {"kind": "norepo"}
    known = state.get("known_update")
    new = known.get("new") if isinstance(known, dict) else None
    if isinstance(new, str) and new and (not installed or _newer_version(new, installed)):
        return {"kind": "new", "new": _strip_control_chars(new)}
    if result != "failed":
        return None
    ok_at = state.get("last_ok_at")
    last_ok = ok_at[:10] if isinstance(ok_at, str) and ok_at else None
    if last_ok is None and isinstance(state.get("last_check"), str):
        last_ok = state["last_check"]                   # pre-T-1614 state: last_check = last good day
    try:
        age = (datetime.strptime(today or _local_day(), "%Y-%m-%d")
               - datetime.strptime(last_ok, "%Y-%m-%d")).days if last_ok else None
    except ValueError:
        age, last_ok = None, None
    if age is not None and age <= UPDATE_CHECK_STALE_DAYS:
        return None
    return {"kind": "failed", "last_ok": last_ok}
