# prdt CLI part `close_drift` (T-1585): doctor: W7 drift-carry commit trailer past ticket close (T-674 slice 2d)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("close_drift")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: W7 (drift-carry commit trailer past ticket close) — T-674 slice 2d
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §2.2 A(a) / §2.7. Adopted
# over A(b) and C (rejected — see §2.2's decision table) and over B's "forbid
# prose carry-over" half (§2.2 B: a carry-over is just a split ticket +
# `deps: [T-A]`, no new relation key — E5 already closes that). Report-only,
# FAMILY_PROJECT (same posture as E2-E6/P1/E4 above): a commit after a
# ticket's own close can be entirely legitimate (design's own example — T-602's
# fix commit `d1ae148`), so this is never a violation, only a line a person
# reads before deciding "reopen it, or split the remainder into a new ticket".
#
# Two git histories, read the way the PO's own `memory_notes` ("read git log
# first", twice) asked a machine to do instead of a person:
#   - the ticket's close TIME = the meta repo's own `[status-change: …→done]`
#     commit (buildTickMessage, T-367) that names it FIRST. A ticket folded
#     into that same beat's anonymous `(+N)` tail (more than one ticket closed
#     in one beat) leaves no attributable evidence there, so it falls back to
#     its own `closed:` date at (local) midnight — design §2.2 states this
#     fallback explicitly.
#   - the code repo's commit SUBJECTS (never body — a body mention is the
#     commit-message rule's own gap, design §2.2's `7fe0564`/T-491 measurement,
#     not W7's) for a trailing `(T-NNN…)` trailer naming that ticket.
#
# Degrade-never-raise: no meta.git, no code `.git`, or either git call failing
# all fall through to `[]` / an empty map — a silence, never a claim.

META_STATUS_DONE_RE = re.compile(
    r"^(T-(?:[A-Z][A-Z0-9]*-)?\d+) \[status-change: [a-z-]+→([a-z-]+)\]")
CODE_TRAILER_GROUP_RE = re.compile(r"\(([^()]*)\)\s*$")
CODE_TRAILER_TICKET_RE = re.compile(r"T-(?:[A-Z][A-Z0-9]*-)?\d+")


def _parse_git_iso(s):
    """`git log --date=iso-strict` (`%cI`) or a bare `YYYY-MM-DD` → a tz-aware
    datetime, naive input pinned to UTC (same convention `days_since` above
    uses) so every comparison this check makes is apples-to-apples. None on
    anything unparsed — the caller treats that exactly like no evidence."""
    try:
        dt = datetime.fromisoformat(str(s).strip())
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _meta_status_done_times(root):
    """ticket id -> the LATEST meta-git commit datetime whose subject is a
    `[status-change: …→done]` beat naming that ticket FIRST. Absent for a
    ticket that was always the batch beat's anonymous extra, or that has no
    meta history at all (created already `done`, or predates the meta split)
    — the caller falls back to `closed:`."""
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return {}
    try:
        r = _meta_git(root, ["log", "--date=iso-strict", "--format=%cI%x00%s"],
                      timeout=_readme_git_timeout_s())
    except subprocess.TimeoutExpired:
        raise  # T-1667: not "no meta history" — the caller names it
    except (OSError, subprocess.SubprocessError):
        return {}
    if r.returncode != 0:
        return {}
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split("\x00", 1)
        if len(parts) != 2:
            continue
        date_iso, subject = parts
        m = META_STATUS_DONE_RE.match(subject)
        if not m or m.group(2) != "done":
            continue
        dt = _parse_git_iso(date_iso)
        if dt is None:
            continue
        tid = m.group(1)
        if tid not in out or dt > out[tid]:
            out[tid] = dt
    return out


def ticket_close_drift_warnings(root, tickets):
    """W7 — one line per DONE ticket with >=1 code-git commit whose subject
    trailer `(T-NNN…)` names it strictly after its close time."""
    budget = _readme_git_timeout_s()
    try:
        done_at = _meta_status_done_times(root)
    except subprocess.TimeoutExpired:
        # T-1667: a timeout is not "no meta history" (which falls back to `closed:`) — git never
        # answered; name it. A warning line: a FAMILY_PROJECT check has no Skipped print path.
        return [f"close-drift: meta `git log` did not answer within {budget:g} s — the machine is busy, "
                f"so commits after a ticket's close were not checked; re-run prdt doctor later"]
    cr = code_root(root)
    try:
        r = _git(["log", "--date=iso-strict", "--format=%H%x00%cI%x00%s"], cr, timeout=budget)
    except subprocess.TimeoutExpired:
        return [f"close-drift: code `git log` did not answer within {budget:g} s — the machine is busy, "
                f"so commits after a ticket's close were not checked; re-run prdt doctor later"]
    except (OSError, subprocess.SubprocessError):
        return []
    if r.returncode != 0:
        return []
    commits = []
    for line in r.stdout.splitlines():
        parts = line.split("\x00", 2)
        if len(parts) != 3:
            continue
        sha, date_iso, subject = parts
        dt = _parse_git_iso(date_iso)
        if dt is None:
            continue
        g = CODE_TRAILER_GROUP_RE.search(subject)
        if not g:
            continue
        ids = CODE_TRAILER_TICKET_RE.findall(g.group(1))
        if ids:
            commits.append((sha, dt, ids))
    if not commits:
        return []

    warns = []
    for tid, row in tickets.items():
        if row.get("status") != "done":
            continue
        closed_at = done_at.get(tid)
        if closed_at is None:
            closed = row.get("closed")
            if not (isinstance(closed, str) and closed.strip()):
                continue
            m = re.match(r"\d{4}-\d{2}-\d{2}", closed.strip())
            if not m:
                continue
            closed_at = _parse_git_iso(m.group(0))
            if closed_at is None:
                continue
        hits = sorted(
            ((sha, dt) for sha, dt, ids in commits if tid in ids and dt > closed_at),
            key=lambda x: x[1])
        if hits:
            shas = ", ".join(sha[:7] for sha, _ in hits)
            warns.append(f"{tid}: {len(hits)} commit(s) after close ({shas}) — "
                         f"reopen it or split the work into a ticket with deps: [{tid}]")
    return warns
