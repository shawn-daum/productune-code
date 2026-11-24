# prdt CLI part `moment` (T-1585): moment registry (T-1552) · `prdt moment mark`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("moment")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1552: moment registry (T-1207 M2) ────────────────────────────────────────
# `discipline/moments/<moment>.md` — a frame the hook its frontmatter names
# renders on the moment's first arrival in a session. The REGISTRY is parsed by
# prdt-session-start.sh alone (it decides what each session start carries) and
# reported in its `--plan` JSON as `moments`; doctor reads it from there, the
# same no-second-parser rule as the delivery plan above. Fire evidence:
# `$PRDT_HOME/run/moments/<session_id>/` is created by session start part 1 while
# any moment is installed, emptied on compact, and holds one file per moment the
# session's hooks marked (`prdt moment mark`).
MOMENT_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
MOMENT_SID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MOMENT_RECENT_SESSIONS = 20   # "recent" = the newest this many session dirs …
MOMENT_RECENT_DAYS = 14       # … touched within this many days


def moment_registry(droot):
    """The registered moments as the bound hook's plan reports them; None when
    the plan is unavailable or predates the registry (no `moments` key)."""
    plan = _moment_plan(droot)
    return plan["moments"] if plan else None


def _moment_plan(droot):
    if not droot or _session_start_hook_path() is None:
        return None
    plan = discipline_delivery_plan(droot, DISCIPLINE_PERSONAS[0])
    if not plan or plan.get("legacy") or not isinstance(plan.get("moments"), list):
        return None
    return plan


def _moment_pairs(m):
    """[(event, hook basename)] a moment names. `event` / `hook` may list several
    values joined by ` · ` with a parenthesised note (`PreToolUse (backstop)`):
    equal counts pair by position, one hook serves every event, otherwise each
    hook is paired with no event (None — registered on any event will do)."""
    def split(v):
        return [x.strip().split()[0] for x in str(v or "").split("·") if x.strip()]
    evs, hooks = split(m.get("event")), [h.rsplit("/", 1)[-1] for h in split(m.get("hook"))]
    if len(evs) == len(hooks):
        return list(zip(evs, hooks))
    if len(hooks) == 1:
        return [(e, hooks[0]) for e in evs] or [(None, hooks[0])]
    return [(None, h) for h in hooks]


def moment_hook_warnings(droot):
    """Violations: a moment file the registry could not read whole (its errors
    as the hook parsed them), or a moment whose hook is not installed — absent
    from the hooks mirror, or not registered in settings.json on the event the
    moment names. A moment whose hook never runs is a frame no session gets."""
    plan = _moment_plan(droot)
    if plan and plan.get("moments_error"):
        # the hook fell back to the no-moment set: every moment frame is off
        return [f"moments: the session-start hook could not read the moment registry "
                f"({plan['moments_error']}) — it delivers the set WITHOUT any moment section; "
                f"fix the file under {droot / 'moments'}"]
    moments = plan["moments"] if plan else None
    if moments is None:
        return Skipped("moment registry unavailable — the bound session-start hook predates it (T-1552) "
                       "or its plan could not be read (see `discipline delivery`)")
    if not moments:
        return []
    warns = []
    for m in moments:
        for e in m.get("errors") or []:
            warns.append(f"moments: {m.get('path')}: {e}")
    hooks_dir = prdt_home() / "hooks"
    if not hooks_dir.is_dir():
        return warns or Skipped(f"no install mirror at {hooks_dir} — moment hooks cannot be checked")
    settings = read_json(claude_settings_path())
    per_event = {}
    if isinstance(settings, dict) and isinstance(settings.get("hooks"), dict):
        for event, entries in settings["hooks"].items():
            for entry in entries if isinstance(entries, list) else []:
                for h in (entry.get("hooks") or []) if isinstance(entry, dict) else []:
                    cmd = h.get("command") if isinstance(h, dict) else None
                    if isinstance(cmd, str):
                        per_event.setdefault(str(event), []).append(cmd)
    for m in moments:
        for ev, hook in _moment_pairs(m):
            if not (hooks_dir / hook).is_file():
                warns.append(f"moments: `{m['moment']}` names hook {hook}, which is not installed in {hooks_dir} — "
                             f"that moment's frame reaches no session")
                continue
            cmds = per_event.get(ev, []) if ev else [c for cs in per_event.values() for c in cs]
            if not any(hook in c for c in cmds):
                warns.append(f"moments: `{m['moment']}` names hook {hook} on {ev or 'its event'}, but "
                             f"{claude_settings_path()} registers it there nowhere — that moment's frame "
                             f"reaches no session; re-run install.sh")
    return warns


def moment_fire_notes(droot):
    """Informational, never a warning: a registered moment with no mark in any
    recent session dir. Says nothing without a recent session to count."""
    moments = moment_registry(droot)
    run = prdt_home() / "run" / "moments"
    if not moments or not run.is_dir() or run.is_symlink():
        return []
    cutoff = datetime.now(timezone.utc).timestamp() - MOMENT_RECENT_DAYS * 86400
    sessions = []
    try:
        for d in run.iterdir():
            if MOMENT_SID_RE.match(d.name) and d.is_dir() and not d.is_symlink():
                mt = d.stat().st_mtime
                if mt >= cutoff:
                    sessions.append((mt, d))
    except OSError:
        return []
    sessions = [d for _, d in sorted(sessions, reverse=True)[:MOMENT_RECENT_SESSIONS]]
    if not sessions:
        return []
    out = []
    for m in moments:
        name = m.get("moment") or ""
        if not any((d / name).is_file() for d in sessions):
            out.append(f"doctor: moment `{name}` has not fired in the last {len(sessions)} session(s) "
                       f"({run}, {MOMENT_RECENT_DAYS} days) — informational; hook {m.get('hook')}, "
                       f"fires_on {m.get('fires_on')}")
    return out


# T-1559 (T-1207 M9): an override line `- @<moment>: <text>` is carried at that moment. The hooks
# (prdt-overrides-inject.sh / prdt-project-overrides-inject.sh) honor a mark only when a registered,
# error-free moment names the file's persona; any other mark renders at session start as written and is
# named here. The mark grammar below is the twin of PRDT_MARK_PY in both hooks (a test pins them).
OVERRIDE_MARK_RE = re.compile(r"^[ \t]*[-*][ \t]+@([a-z0-9][a-z0-9-]{0,63}):(?:[ \t]+.*)?$")


def _moment_personas(v):
    t = v if isinstance(v, list) else re.split(r"[^a-z*]+", str(v or "").lower())
    t = {str(x).strip().lower() for x in t if str(x).strip()}
    return set(PERSONAS) if t & {"all", "any", "*"} else t


def override_mark_warnings(root, droot):
    """Violations-as-warnings: an override line marked for a moment no registered moment of that file's
    persona answers to (a typo, a moment of another persona, a worker file's mark). The hook still renders
    the line at session start — this row names it. Skipped without a readable registry; silent with none."""
    moments = moment_registry(droot)
    if moments is None:
        return Skipped("moment registry unavailable — override marks cannot be checked")
    if not moments:
        return []
    warns = []
    for label, d in (("machine", prdt_home() / "overrides"), ("project", root / ".prdt" / "overrides")):
        for persona in PERSONAS:
            f = d / f"{persona}.md"
            if not f.is_file():
                continue
            try:
                lines = f.read_bytes().decode("utf-8").split("\n")   # LF-only (no universal newlines), as the hooks split
            except (OSError, UnicodeDecodeError):
                continue
            known = {m.get("moment") for m in moments if isinstance(m, dict) and not m.get("errors")
                     and persona in _moment_personas(m.get("persona"))}
            for n, raw in enumerate(lines, 1):
                m = OVERRIDE_MARK_RE.match(raw)
                if m and m.group(1) not in known:
                    warns.append(f"override: {label} {persona}.md L{n} is marked @{m.group(1)}, which no moment of "
                                 f"{persona} answers to — the line is rendered at session start as written "
                                 f"(typo? a moment of another persona? worker files carry no moments)")
    return warns


MOMENT_LOST_EXIT = 3   # `prdt moment mark --claim`: the mark already existed (prdt-user-prompt.sh reads it)


class MomentMarkError(Exception):
    """A mark that could not be recorded; `cmd_moment` turns it into the CLI's exit message."""


def moment_mark(name, sid, claim=False):
    """Record a moment's first arrival in $PRDT_HOME/run/moments/<sid>/<moment>
    (symlink-safe). An existing mark is kept (first arrival wins). Returns True
    when THIS call created the mark. `claim=True` creates it O_EXCL, so of N
    parallel callers exactly one gets True (T-1556: a stat-then-rename mark let
    two parallel tool calls both see "absent" and both fire the frame); the
    plain path keeps `state_write`. Raises MomentMarkError."""
    if not MOMENT_NAME_RE.match(name or ""):
        raise MomentMarkError(f"prdt moment: `{name}` is not a moment name (a-z, 0-9, -)")
    if not MOMENT_SID_RE.match(sid or ""):
        raise MomentMarkError("prdt moment: --session takes the hook payload's session_id (A-Z a-z 0-9 _ -)")
    home = prdt_home()
    if not home.is_dir():
        raise MomentMarkError(f"prdt moment: {home} does not exist — nothing installed to mark under")
    droot = discipline_root()
    if not droot or not (droot / "moments" / f"{name}.md").is_file():
        raise MomentMarkError(f"prdt moment: no moment file registers `{name}` "
                              f"({(droot / 'moments') if droot else 'no discipline root'}) — nothing marked")
    target = home / "run" / "moments" / sid / name
    # 0700 at every level, the same as session start creates them (run/ is private)
    try:
        dfd = os.open(home, os.O_RDONLY | os.O_DIRECTORY)
        try:
            for part in ("run", "moments", sid):
                try:
                    os.mkdir(part, 0o700, dir_fd=dfd)
                except FileExistsError:
                    pass
                nfd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
                os.close(dfd); dfd = nfd
        finally:
            os.close(dfd)
    except OSError:
        raise MomentMarkError(f"prdt moment: {home / 'run' / 'moments' / sid} is not a plain directory — not followed, nothing marked")
    fd, _bad = state_open_dir(home, ("run", "moments", sid), create=False)
    if fd is None:
        raise MomentMarkError(f"prdt moment: {home / 'run' / 'moments' / sid} is not a plain directory — not followed, nothing marked")
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") + "\n"
    try:
        if claim:
            try:
                nfd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            except FileExistsError:
                return False
            try:
                os.write(nfd, stamp.encode("ascii"))
            finally:
                os.close(nfd)
            return True
        try:
            os.stat(name, dir_fd=fd, follow_symlinks=False)
            return False
        except FileNotFoundError:
            pass
    finally:
        os.close(fd)
    state_write(home, target, stamp, mode=0o600)
    return True


def cmd_moment(args):
    """`prdt moment mark <moment> --session <sid>` — a hook's call when it renders
    a moment: records the first arrival in $PRDT_HOME/run/moments/<sid>/<moment>
    (symlink-safe, state_write). An existing mark is kept (first arrival wins);
    exit 0 either way, so a hook never fails on it. `--claim` (T-1553) creates the
    mark O_EXCL (moment_mark claim=True): exit 0 only for the one call that created
    it, MOMENT_LOST_EXIT when it already existed — a lost claim, told apart from a
    refusal (exit 1, the message on stderr)."""
    try:
        made = moment_mark(args.name or "", args.session or "", claim=bool(getattr(args, "claim", False)))
    except MomentMarkError as e:
        sys.exit(str(e))
    if getattr(args, "claim", False) and not made:
        sys.exit(MOMENT_LOST_EXIT)
