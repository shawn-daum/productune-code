# prdt CLI part `resource_markers` (T-1585): resource ownership markers (T-591/T-680) — the store `prdt resource` reads and writes.
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("resource_markers")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── resource ownership markers (T-591/T-680) — the CLI the stop rule names ──
#
# `qa/habit.md` §Working rules and `po/habit.md` §Returns already read: "last
# dispatch out stops it" / "0 left → stop it" — this is the CLI that makes
# those lines real. `prdt resource up|down` record who booted a machine
# resource; `ls` reports what is recorded.
#
# T-680: the stop command itself is a machine fact, not shared discipline
# text — canonical `po/habit.md`/`qa/habit.md` used to point at a machine wiki
# page by name (`machine:fact--qa-cua-vm`), which does not exist on every
# machine (T-619/T-674). The side that knows the fact now holds it: this tool
# reads a machine-scope registry (`~/.prdt/resource-stop.json` — machine
# CONFIG, beside `~/.prdt/register`, never under the runtime-state `run/`
# carve-out; PO decision 2026-09-24, QA grill S3), populated by
# `prdt resource register-stop <name> <command>` — tooling-written, never
# hand-edited. `down` never touches another dispatch's marker, but when
# removing ITS OWN marker is what brings a resource's held count to zero, it
# resolves the stop command from the LIVE registry AT THAT MOMENT (never a
# copy cached earlier — QA grill S5: a marker's content is never the
# executed source, so hand-editing a marker, or registering after `up` ran,
# can change nothing about what actually runs) and reports the result —
# never a guess, never a swallowed failure. A resource with no registered
# command, or still held by another marker, is reported and left alone.
#
# S1 (QA grill, two concurrent `down`s that together reach 0 must run the
# stop exactly once): the unlink + count + resolve-and-run sequence runs
# inside `_resource_lock(name)`, an OS file lock scoped to this one resource
# name — a second `down` racing the first blocks until the first's whole
# critical section (including the stop run) has completed and released it,
# then sees the count the first one left behind and never re-runs.
#
# S4 (a failed stop must not vanish with the marker that triggered it): a
# failed run is recorded in `~/.prdt/run/resource-stop-failures.json`
# (runtime state, the existing `run/` carve-out) — `_resource_owner` treats
# a name with a live failure record as still prdt-owned even with zero
# markers, so `ls`/doctor keep surfacing it until a later `down` (any
# `--dispatch`, since there is nothing left to unlink) resolves the
# (by-then-fixed) registry and clears the record on success.
#
# Marker file: `~/.prdt/run/resources/<name>/<dispatch>.json`, tooling-owned
# under the existing `~/.prdt/run/` carve-out (contracts §Fixed paths already
# names the directory — no new carve-out needed). One file per (resource,
# dispatch) pair; `up` on the same dispatch is idempotent — it rewrites
# `since`, it never doubles the held count. It carries no `stop_cmd` (S5) —
# nothing in this section ever trusts a value read back out of one.
#
# Ownership test (user's verdict, verbatim "c. docker같은것도 똑같아",
# 2026-09-15): a resource with at least one marker was agent-started
# (prdt-owned), one with none was not (user-owned) — ONE test, never a branch
# on kind. `_resource_owner` below is the single function both this CLI's
# `ls` and the resident-machine-resources doctor check (further down) call
# for that judgment; the doctor check used to split VM-vs-Docker by a fixed
# name list, which is exactly the split the user's verdict discarded.

RE_RESOURCE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
RE_DISPATCH_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


# T-644: no session-keyed or `local` default. contracts §Dispatch names the
# marker's owner as the PO-minted `[ctx].dispatch_id` and says "never per
# session"; qa/habit.md always passes `--dispatch <id>` itself. A session
# default let two parallel dispatches in one session collide on one marker
# file — the exact incident T-591 closed, reopened through this CLI's own
# help text. `up`/`down` now refuse to run without an explicit `--dispatch`.


def _resource_stop_registry_path():
    """Machine-scope registry (T-680; PO decision 2026-09-24, QA grill S3):
    `<name> → stop command`. This is machine CONFIG, not runtime state — it
    lives directly under `PRDT_HOME`, beside `~/.prdt/register`, never under
    the `run/` carve-out (that clause covers only tooling's own bookkeeping:
    turn counters, latches, these ownership markers — never a fact a person
    put there on purpose). Written ONLY by `prdt resource register-stop`
    (this CLI, i.e. tooling), never hand-edited; a persona pointed here
    writes through the subcommand, not the file — exactly like `register`."""
    return prdt_home() / "resource-stop.json"


def _resource_stop_registry():
    data = read_json(_resource_stop_registry_path())
    return data if isinstance(data, dict) else {}


def _resource_registered_stop_cmd(name):
    """Always a FRESH read of the registry file — never a value cached
    anywhere else (T-680 S5). Every caller that needs "what would `down` run
    right now for `name`" — `up`'s informational `stop=` field, `down`
    itself, `ls`, the failed-stop retry — goes through this one function."""
    cmd = _resource_stop_registry().get(name)
    return cmd if isinstance(cmd, str) and cmd.strip() else None


def _run_resource_stop_cmd(cmd):
    """Runs a resource's recorded stop command through a shell — the registry
    stores a full shell command string (pipes/quoting included, e.g. an ssh +
    sudo pipeline). Never raises: a spawn error, a timeout, or a non-zero
    exit all come back as (False, detail) — reported by the caller, never
    swallowed here."""
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"could not run: {e}"
    if r.returncode != 0:
        detail = (r.stderr or r.stdout or "").strip() or f"exit {r.returncode}"
        return False, detail[:300]
    return True, None


def _resource_marker_dir(name):
    return prdt_home() / "run" / "resources" / name


def _resource_lock_path(name):
    # A dot-prefixed FILE beside the per-name marker DIRECTORIES, never inside
    # one — `_resource_markers` globs `*.json` under a resource's own dir, and
    # this must never be counted as a marker or show up as a resource name.
    return prdt_home() / "run" / "resources" / f".{name}.lock"


@contextlib.contextmanager
def _resource_lock(name):
    """Exclusive per-resource OS file lock (T-680 S1). Held across the whole
    unlink-own-marker + count-what's-left + resolve-and-run-stop sequence in
    `down`, so two concurrent `down`s that together bring a resource's count
    to zero can never both observe count==0: the second one blocks on
    `fcntl.flock` until the first's full critical section — stop run
    included — has finished and released it, then counts what the first one
    actually left behind. Blocking, not polling or racing a retry; released
    (and the fd closed) even if the body raises."""
    lock_dir = prdt_home() / "run" / "resources"
    lock_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(_resource_lock_path(name)), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)


def _resource_markers(name=None):
    """Markers on disk, optionally filtered to one resource `name`. A corrupt
    or foreign JSON file under the directory is skipped, never raised — a
    read here must survive a hand-edited or half-written file."""
    base = prdt_home() / "run" / "resources"
    if not base.is_dir():
        return []
    try:
        dir_names = [name] if name is not None else sorted(p.name for p in base.iterdir() if p.is_dir())
    except OSError:
        return []
    out = []
    for n in dir_names:
        d = base / n
        if not d.is_dir():
            continue
        for f in sorted(d.glob("*.json")):
            data = read_json(f)
            if not isinstance(data, dict):
                continue
            # T-1108 ⑦: `product` (pre-v1.14 markers say `line`). A legacy `line`
            # equal to the project slug named the first product — no product label.
            prod = data["product"] if isinstance(data.get("product"), str) else None
            if prod is None and isinstance(data.get("line"), str) and data["line"] != data.get("project"):
                prod = data["line"]
            out.append({
                "resource": data.get("resource") or n,
                "dispatch": data.get("dispatch") or f.stem,
                "project": data.get("project"),
                "since": data.get("since"),
                **({"product": prod} if prod is not None else {}),
            })
    return out


def _resource_failed_stops_path():
    # Runtime state (a failed *attempt*, recorded by the tool that made it),
    # so this stays under the existing `run/` carve-out — unlike the registry
    # above, nobody sets this on purpose.
    return prdt_home() / "run" / "resource-stop-failures.json"


def _resource_failed_stops():
    data = read_json(_resource_failed_stops_path())
    return data if isinstance(data, dict) else {}


def _resource_write_failed_stop(name, dispatch, cmd, detail):
    """T-680 S4: a failed stop is recorded here so the resource stays visible
    as prdt-owned (`_resource_owner` below) — in `ls` and in doctor — even
    though the marker that triggered the attempt is already gone (`down`
    still only ever unlinks its OWN marker; a failed stop is never a reason
    to leave a stale marker behind either)."""
    failures = _resource_failed_stops()
    failures[name] = {"dispatch": dispatch, "cmd": cmd, "detail": detail, "since": now_iso()}
    p = _resource_failed_stops_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(p, json.dumps(failures, indent=2, sort_keys=True) + "\n")


def _resource_clear_failed_stop(name):
    failures = _resource_failed_stops()
    if name in failures:
        del failures[name]
        p = _resource_failed_stops_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, json.dumps(failures, indent=2, sort_keys=True) + "\n")


def _resource_owner(name):
    """T-591 판정 ⓒ — 종류가 아니라 표식이 소유를 가른다: 표식이 하나라도 있으면
    prdt-owned, 없으면 user-owned. VM 과 Docker 스택이 같은 함수를 탄다.
    T-680 S4: a name with an unresolved failed-stop record also reads as
    prdt-owned even with zero markers left — the ownership question the
    original verdict answers ("did an agent dispatch start this") stays true
    right up until the stop that dispatch owed actually succeeds."""
    return "prdt" if _resource_markers(name) or name in _resource_failed_stops() else "user"


def _dispatch_markers_sweep(dry_run=False):
    """T-1659: remove in-flight dispatch markers (`run/dispatches/*.json`, written by
    prdt-post-dispatch.sh) that are STOPPED (`stopped_at` set) and whose `project_root`
    no longer exists on disk — a scratch project deleted after its worker returned
    leaves a marker nothing else removes until the 24 h retention. Same condition as
    the hook's `marker_prune` `root_gone` (kept in step by hand: that hook is a
    standalone script): a marker without `stopped_at` may still be running and is
    never judged by its root alone. Tooling-owned `run/`; unreadable files are left
    alone. Returns the list of (file name, project_root) removed (or that would be)."""
    base = prdt_home() / "run" / "dispatches"
    out = []
    if not base.is_dir():
        return out
    for f in sorted(base.glob("*.json")):
        data = read_json(f)
        if not isinstance(data, dict) or not isinstance(data.get("stopped_at"), str):
            continue
        root = data.get("project_root")
        if not isinstance(root, str) or not root or Path(root).is_dir():
            continue
        out.append((f.name, root))
        if not dry_run:
            try:
                f.unlink()
            except OSError:
                pass
    return out
