#!/usr/bin/env bash
# prdt — idle lane check (T-1272; the 자투리 lane too, T-1607; per product, T-1590).
# Registered on PostToolUse and Stop, both matcher-less. Acts for the PO only
# (`agent_type` == `prdt-po`); every other event — a worker, a plain session —
# exits silently.
#
# POSTTOOLUSE FIRST, STOP LAST (T-1389; the language check's pattern, T-1307).
# After a PO tool call the same idle-lane test below runs and its reason is
# returned as PostToolUse additionalContext, once per turn for the same lanes and
# ids (turn = `prompt_id`, else the last prompt record of the transcript; state in
# $PRDT_HOME/run/lane-check/turns/<session>.json), so the PO dispatches before it
# writes its reply. Stop stays the last resort: it blocks only when a lane is
# still idle AND the final reply does not name it after that report (the reason's
# own way out: a skipped row or a stopped lane gets one reply line naming it). A
# turn with no PostToolUse report blocks at Stop exactly as before.
#
# WHY. The lane loop (`spare-capacity` playbook) lived only in text the PO reads:
# Fill ran on a turn close or a worker return, and when every live job was long
# and the dispatch gate denied, nothing re-tried — lanes sat idle for an hour
# (T-1272 §실측). This hook catches the idle lane at the PO's Stop.
#
# WHAT IT DOES. It reads the lanes `prdt schedule` computes (`prdt_lanes.
# compute_schedule`, imported — never re-derived) for every product in stage
# `build`, and blocks the stop ONCE when a GATE lane (a 합격선 row) or the 자투리
# lane (T-1607 — never 레인 미배정 tickets) is IDLE; T-1590: in a project of two or more
# products, a product's 기본 lane too (no 합격선 row — `prdt_lanes.lane_check_name`, named
# `<product> <version> 기본`; a single-product project's 기본 lane never counts):
#   - linked, not finished, nothing in flight (`working` empty), a `ready` row
#     owned by a worker (designer · developer · qa — T-1381: a `po` row has no
#     worker to dispatch);
#   - not stopped by the user's need — its head (the lane's first open ticket in
#     `prdt schedule` row order) is an open decision or `assignee: user`
#     request (`waiting-user` row);
#   - not paused by the user's stop — a RECORDED state, never guessed from
#     transcript text: the PO runs `prdt lanes pause [<lane>…]` the turn the user
#     says stop (`resume` on go); the state is `<PRDT_HOME>/run/lanes-paused/
#     <project key>.json`, key = sha256(physical project root)[:16] (the CLI's
#     `_lane_run_key`). Named lanes → those lanes, none named → every lane;
#   - no `prdt dispatch wait` running FOR THIS PROJECT: each wait writes its own
#     marker `<PRDT_HOME>/run/lane-waits/<project key>/<pid>.json`; a live pid
#     whose command line is still `prdt dispatch wait` counts, another
#     project's wait never does; a live pid whose command line cannot be read
#     (`ps` past its budget under load) counts too (T-1373);
#   - T-1427: a `ready` row whose work already left the worker does not count —
#     a `prdt track merge` of it is running (the merge lock's pid, its args), or
#     its latest dispatch marker is a finished `qa` dispatch whose envelope
#     passed every `results[]` row (`prdt_lanes.settled_tickets`);
#   - T-1373: no lane ticket has an open track or a running merge — a
#     `tracks/<T-NNN>` worktree (`prdt_lanes.open_track_tickets`: worked, under
#     QA, waiting for its merge) or the merge lock's ticket counts as WORKING,
#     the same as a live dispatch, so the whole lane is not idle; a live merge
#     lock pid whose arguments cannot be read silences every lane.
# The reason names the idle lanes and their `ready` ids. T-1607: a `ready` row
# the PO skipped for a file overlap — an unended `prdt schedule hold` whose
# `behind` ticket still runs (`prdt_lanes.overlap_held`) — is named with that
# overlap, never as a row to dispatch; when every named row is such a row the
# hook stays silent, and the Stop reply need name only the lanes with another row.
#
# COST (T-1427). The schedule is recomputed only when its inputs changed: the
# idle lanes are kept in $PRDT_HOME/run/lane-check/schedule/<project key>.json
# under `prdt_lanes.schedule_inputs_key` (ticket and PRD file stats, po-state,
# config, the live dispatch set), so a newly idle lane still shows on the first
# call after it went idle. Pause, wait, open tracks and settled rows are read
# fresh each call.
#
# ONE BLOCK, NEVER TWO. `stop_hook_active` (true on the Stop that follows a
# block) makes this hook exit silently — the harness's own loop guard, the same
# one prdt-question-check.sh relies on.
#
# OFF SWITCH. `hook.lane-check = off` in hooks.conf (project, then machine — T-1439), read by the python body
# once the project root is known. `PRDT_LANE_CHECK=off` in the environment no longer turns it off (T-1785 A:
# the PO cannot switch its own check off); env `on` still wins over a file.
#
# FAILS OPEN. No project, no prdt_lanes module, a schedule error, a run past RUN_BUDGET_S seconds — each exits 0 with no output.
#
# THE EVENT REACHES PYTHON ON STDIN, NEVER THROUGH AN ENVIRONMENT VARIABLE
# (T-688 개정 1: ARG_MAX on a large `last_assistant_message`).

set +e
EVENT_JSON="$(cat 2>/dev/null || true)"
[ -z "$EVENT_JSON" ] && exit 0
# Fork-0 pre-filter: every non-PO Stop leaves here before python3 starts.
case "$EVENT_JSON" in
  *'"prdt-po"'*) ;;
  *) exit 0 ;;
esac
command -v python3 >/dev/null 2>&1 || exit 0
PRDT_LANE_HOOK_DIR="$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)" \
  python3 -I -c "$(sed -n '/^# ---- python ----$/,$p' "$0" | sed '$d')" <<<"$EVENT_JSON"
exit 0
# The heredoc below is never executed (`exit 0` above): it only keeps the python
# body out of bash's parser, so `bash -n` still reads this file end to end.
: <<'PYEOF'
# ---- python ----
import hashlib, json, os, re, signal, sys, time, unicodedata

# WORDING: designer inject-edit (T-1272; shortened T-1390, T-1425 = A; T-1607: "idle lane", the 자투리 lane too).
# %s = the idle lanes with their ready ids ("레인1: T-1270, T-1271 · 자투리: T-1268 (file overlap with T-1250)").
LANE_CHECK_REASON = (
    "[prdt lane check] idle lane: %s. Dispatch its next row now, in the background (`spare-capacity` "
    "§Fill); then one reply line names what went out, a row skipped for file overlap, or a lane the user stopped."
)
# T-1607: a ready row held for a file overlap: (row id, the running ticket it is held behind).
OVERLAP_NOTE = "%s (file overlap with %s)"
LIST_CAP = 5
# T-1607: the cached idle lanes' shape — a cache written by an older hook is recomputed (T-1590: 기본 lanes too).
CACHE_VER = 3
RUN_BUDGET_S = 5
WAIT_RE = re.compile(r"(?:^|[\s/])prdt\s+dispatch(?:\s+--?[\w-]+(?:[= ]\S+)?)*\s+wait(?:\s|$)")


def read_event():
    try:
        raw = sys.stdin.read()
        ev = json.loads(raw) if raw.strip() else None
    except Exception:
        return None
    return ev if isinstance(ev, dict) else None


def project_root(cwd):
    # OUTERMOST dir holding .prdt/po-state.json, physical path first (T-484/T-493),
    # the same walk prdt-user-prompt.sh and prdt-post-dispatch.sh make.
    d = os.path.realpath(cwd or os.getcwd())
    root = None
    while d and d != "/":
        if os.path.isfile(os.path.join(d, ".prdt", "po-state.json")):
            root = d
        # T-1112: a track worktree (tracks/T-NNN, .git is a file) is a project boundary
        if (os.path.isfile(os.path.join(d, ".git")) and os.path.basename(os.path.dirname(d)) == "tracks"
                and re.match(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z", os.path.basename(d))):  # T-1298: T-NNN or T-<PREFIX>-<n>
            root = None
            break
        up = os.path.dirname(d)
        if up == d:
            break
        d = up
    return root


def load_lanes_module():
    here = os.environ.get("PRDT_LANE_HOOK_DIR") or ""
    for c in (os.path.join(here, "..", "bin"), os.path.join(here, "..")):
        if os.path.isfile(os.path.join(c, "prdt_lanes.py")):
            sys.path.insert(0, os.path.realpath(c))
            import prdt_lanes
            return prdt_lanes
    return None


def prdt_home():
    return os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")


def run_key(root):
    return hashlib.sha256(os.path.realpath(root).encode("utf-8")).hexdigest()[:16]


def paused_lanes(root):
    """None = nothing paused; "all" = every lane; else a set of lane names (the recorded state
    `prdt lanes pause` wrote)."""
    try:
        with open(os.path.join(prdt_home(), "run", "lanes-paused", run_key(root) + ".json"), encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict):
        return None
    if d.get("all"):
        return "all"
    names = {x for x in d.get("lanes") or [] if isinstance(x, str)}
    return names or None


def wait_running(pl, root):
    """A live `prdt dispatch wait` of THIS project: its own marker, pid alive, command line still the wait
    (`prdt_lanes.process_args` — the machine's process table, or the tests' PRDT_TEST_PROC_TABLE)."""
    d = os.path.join(prdt_home(), "run", "lane-waits", run_key(root))
    try:
        files = [f for f in os.listdir(d) if f.endswith(".json")]
    except OSError:
        return False
    for f in files:
        try:
            with open(os.path.join(d, f), encoding="utf-8") as fh:
                m = json.load(fh)
            pid = m.get("pid")
            if not isinstance(m, dict) or not isinstance(pid, int) or pid <= 0:
                continue
            if os.path.realpath(m.get("project_root") or "") != os.path.realpath(root):
                continue
        except Exception:
            continue
        out = pl.process_args(pid)
        if out == pl.PROC_UNREADABLE:  # alive, command line unreadable (ps past its budget) → live (T-1373)
            return True
        if out is not None and WAIT_RE.search(out):
            return True
    return False


def schedule_cache_path(root):
    return os.path.join(prdt_home(), "run", "lane-check", "schedule", run_key(root) + ".json")


def idle_lanes(pl, root):
    """T-1427: the schedule is recomputed only when its inputs changed
    (`prdt_lanes.schedule_inputs_key` — ticket and PRD file stats, po-state,
    config, the live dispatch set); otherwise the last result for the same key
    is reused. Then, read fresh every call: a lane holding a ticket with an open
    track or a running merge is working, not idle (T-1373); rows whose work
    already left the worker (`settled_tickets`: a QA that passed) are dropped."""
    key = pl.schedule_inputs_key(root, pl._schedule_in_flight(root))
    p = schedule_cache_path(root)
    lanes = None
    try:
        with open(p, encoding="utf-8") as f:
            c = json.load(f)
        if isinstance(c, dict) and c.get("key") == key and c.get("v") == CACHE_VER and isinstance(c.get("idle"), list):
            lanes = [(n, list(ids), dict(members)) for n, ids, members in c["idle"]]
    except (OSError, ValueError, TypeError):
        lanes = None
    if lanes is None:
        lanes = compute_idle_lanes(pl, root)
        try:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            tmp = "%s.tmp%d" % (p, os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"key": key, "v": CACHE_VER, "idle": lanes}, f, ensure_ascii=False)
            os.replace(tmp, p)
        except OSError:
            pass
    if not lanes:
        return []  # T-1445 B2: no idle candidate — no track / merge / settled read can add one
    status = {t: v for _n, _ids, ms in lanes for t, v in ms.items()}
    working = pl.open_track_tickets(root, set(status), status)
    merging = pl._merging_ticket(root)
    if merging == pl.MERGING_UNKNOWN:
        return []  # a merge is running, its ticket unreadable: no lane is known idle (T-1373)
    if merging:
        working.add(merging)
    settled = pl.settled_tickets(root, {t for _n, ids, _ms in lanes for t in ids})
    out = []
    for n, ids, ms in lanes:
        if working.intersection(ms):
            continue
        ready = [t for t in ids if t not in settled]
        if ready:
            out.append((n, ready))
    return out


def compute_idle_lanes(pl, root):
    st = pl.read_json(os.path.join(root, ".prdt", "po-state.json")) or {}
    tickets = pl._schedule_tickets(root)
    out = []
    lines = pl.gate_lines(root)
    for line in lines:
        if pl.line_state(st, line)[0] != "build":
            continue
        s = pl.compute_schedule(root, tickets=tickets, line=line)
        order = [r["id"] for r in s.get("rows") or []]
        state = {r["id"]: r["state"] for r in s.get("rows") or []}
        for ln in s.get("lanes") or []:
            # T-1607: the 자투리 lane counts like a gate lane. T-1590: the 기본 lane (a product with no
            # 합격선 row) counts in a project of two or more products, as `<product> <version> 기본`.
            name = pl.lane_check_name(s, ln, len(lines) > 1)
            if not name or not ln.get("linked") or ln.get("finished"):
                continue
            if ln.get("working"):
                continue
            # T-1381: a ready row owned by the PO (or any non-worker) has no worker to
            # dispatch — only designer/developer/qa rows (SCHEDULE_DISPATCHABLE) count.
            owner = ln.get("ready_owner") or {}
            ready = [t for t in ln.get("ready") or [] if owner.get(t) in pl.SCHEDULE_DISPATCHABLE]
            if not ready:
                continue
            members = set(ln.get("tickets") or [])
            head = next((t for t in order if t in members), None)
            if head is not None and state.get(head) == "waiting-user":
                continue
            # members with their status: open_track_tickets counts only open ones (T-1373)
            out.append((name, ready, {t: tickets[t][0]["status"] for t in members if t in tickets}))
    return out


def safe_label(text, limit=60):
    # T-1294: repo-sourced names (lane · ticket id) on a Stop reason — the CLI's
    # safe_label contract: fold line breaks / invisible / format chars to a space,
    # clip to `limit`.
    s = "".join(" " if (unicodedata.category(c) in ("Cf", "Cc", "Zl", "Zp") or c == "\x85") else c
                for c in str(text))
    return s[:limit]


def cap(items):
    items = [safe_label(i) for i in items]
    shown = ", ".join(items[:LIST_CAP])
    return shown + (", +%d more" % (len(items) - LIST_CAP) if LIST_CAP < len(items) else "")


def turn_key(ev):
    """The turn this event belongs to: `prompt_id`, else a hash of the last
    main-session user prompt record in the transcript tail; None when neither."""
    pid = ev.get("prompt_id")
    if isinstance(pid, str) and pid:
        return "p:" + pid
    try:
        path = ev.get("transcript_path")
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            f.seek(max(0, size - 2 * 1024 * 1024))
            raw = f.read().decode("utf-8", "replace").split("\n")
        for jl in reversed(raw):
            jl = jl.strip()
            if not jl:
                continue
            try:
                rec = json.loads(jl)
            except Exception:
                continue
            if not (isinstance(rec, dict) and rec.get("type") == "user" and rec.get("isSidechain") is False):
                continue
            msg = rec.get("message")
            c = msg.get("content") if isinstance(msg, dict) else None
            if (isinstance(c, str) and c.strip()) or (isinstance(c, list) and any(
                    isinstance(b, dict) and b.get("type") == "text" for b in c)):
                return "t:" + hashlib.sha256(jl.encode("utf-8")).hexdigest()[:16]
    except Exception:
        return None
    return None


def turn_state_path(ev):
    sid = re.sub(r"[^A-Za-z0-9_-]", "_", str(ev.get("session_id") or "nosession"))[:80]
    return os.path.join(prdt_home(), "run", "lane-check", "turns", sid + ".json")


def reported_this_turn(ev, turn):
    """The signatures PostToolUse reported in `turn` ([] for another turn or none)."""
    try:
        with open(turn_state_path(ev), encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        return []
    sent = st.get("sent") if isinstance(st, dict) and st.get("turn") == turn else None
    return [k for k in sent if isinstance(k, str)] if isinstance(sent, list) else []


def prune_turn_files(d, keep_s=30 * 86400):
    """T-1445 B3: drop per-session turn records not touched for 30 days (the inbox-seen rule). Never raises."""
    try:
        now = time.time()
        for name in os.listdir(d):
            fp = os.path.join(d, name)
            try:
                if os.path.isfile(fp) and keep_s < now - os.stat(fp).st_mtime:
                    os.unlink(fp)
            except OSError:
                pass
    except OSError:
        pass


def mark_reported(ev, turn, sent):
    p = turn_state_path(ev)
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = "%s.tmp%d" % (p, os.getpid())
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"turn": turn, "sent": sent}, f)
        os.replace(tmp, p)
        prune_turn_files(os.path.dirname(p))
    except OSError:
        pass


def names_every_lane(reply, idle):
    """The final reply names each idle lane, by its name or one of its ready ids."""
    if not (isinstance(reply, str) and reply.strip()):
        return False
    return all(re.search(r"(?<![A-Za-z0-9-])%s(?![A-Za-z0-9])" % re.escape(n), reply)
               or any(re.search(r"(?<![A-Za-z0-9-])%s(?!\d)" % re.escape(t), reply) for t in ids)
               for n, ids in idle)


# ---- shared hook_settings.py (generated from scripts/hooks/shared/hook_settings.py: edit there, then run splice.py) ----
# ---- hook settings (T-1439): KEEP byte-identical in prdt-lane-check.sh · prdt-question-check.sh · prdt-auto-open.sh · prdt-user-prompt.sh · prdt_cmd/settings.py ----
# key · env var (read first, as before; None = no env layer) · the env value that turns it off (None = seconds,
# "count" = a whole number 1..9999, "share" = a decimal 0..1) · default.
# T-1822: the count / share keys are thresholds a hook had as a constant (the default = that constant); a value
# that is not of the key's shape counts as absent, so the hook keeps the default.
# Files: $PRDT_HOME/overrides/hooks.conf (machine), <projectRoot>/.prdt/overrides/hooks.conf (project), `key = value`.
# Order: env > project > machine > default; a project line only turns hook.meta-backup off, never on.
# The PO's own checks (HOOK_PO_CHECKS) take no `off` from env (T-1785 A): that env value counts as unset.
# A file applies only while its bytes match the sha256 `prdt settings set|unset hook.*` recorded for its key
# in $PRDT_HOME/run/hooks-conf.sha256: `<sha256>  <key>` lines, then one last line `sig <hex>`, an ECDSA P-256 /
# SHA-256 signature (DER) over every byte before it (T-1774 A). It must verify under the public key pinned in
# HOOK_CONF_PIN (T-1785 A: one base64 SPKI DER line, written by install through an admin dialog). The pin counts
# only while it is a regular file (not a link) and it and every directory above it are owned by root and writable
# by no group or other; the keychain item's comment is never read here. The private key is the secret of the
# login-keychain item prdt-hooks-conf / signing-key, which macOS hands out only through an allow dialog.
# No pin, or a pin that fails those checks → every file counts as absent; no record, a signature that fails, or
# another sha256 → that file counts as absent. The pin and the record are read and verified once per process;
# no hooks.conf present → no pin read and no openssl call at all.
# Key = realpath($PRDT_HOME)/overrides/hooks.conf · realpath(<projectRoot>)/.prdt/overrides/hooks.conf; a link
# below that anchor (another project's overrides dir) → absent. A record that is a link → absent.
HOOK_SETTINGS = (
    ("hook.lane-check", "PRDT_LANE_CHECK", "off", "on"),
    ("hook.question-check", "PRDT_QUESTION_CHECK", "off", "on"),
    ("hook.meta-backup", "PRDT_META_BACKUP", "0", "on"),
    ("hook.viewer-ensure", "PRDT_VIEWER_ENSURE", "0", "on"),
    ("hook.layout-proposal", "PRDT_LAYOUT_PROPOSAL", "0", "on"),
    ("hook.auto-open-debounce-secs", "PRDT_AUTO_OPEN_DEBOUNCE_SECS", None, "30"),
    ("hook.viewer-regen-backoff-secs", "PRDT_VIEWER_REGEN_BACKOFF_SECS", None, "60"),
    ("hook.governor-warn-at", None, "count", "40"),        # prdt-call-governor.sh WARN_AT (the deny line stays 60)
    ("hook.batch-ask-min", None, "count", "4"),            # question-check BATCH_ASK_MIN · user-prompt MANY_DECISIONS_MIN
    ("hook.lang-min-share", None, "share", "0.2"),         # prdt-user-prompt.sh LANG_MIN_SHARE
    ("hook.hot-lines-every", None, "count", "3"),          # prdt-user-prompt.sh HOT_LINES_EVERY
    ("hook.dispatch-stale-hours", None, "count", "4"),     # prdt-dispatch-gate.sh STALE_H (count axes only)
    ("hook.dispatch-idle-mins", None, "count", "30"),      # prdt-dispatch-gate.sh IDLE_MIN (count axes only)
)
HOOK_PROJECT_OFF_ONLY = ("hook.meta-backup",)
HOOK_PO_CHECKS = ("hook.lane-check", "hook.question-check")   # T-1774 · T-1775: the PO cannot switch these off
HOOK_CONF_MAX = 65536   # bytes read from one hooks.conf; the rest counts as absent
HOOK_CONF_RECORD = ("run", "hooks-conf.sha256")
HOOK_CONF_PIN = "/Library/Application Support/prdt/hooks-conf.pub"   # root:wheel 0644 (T-1785 A)
HOOK_CONF_PIN_UID = 0   # owner of the pin and of every directory above it (root)
HOOK_CONF_OPENSSL = "/usr/bin/openssl"   # absolute: no PATH entry stands in for the verifier
HOOK_CONF_CACHE = {}   # "rec": (pin state, {real path: sha256}), once per process


def hook_conf_value(key, value):
    """`value` when a hooks.conf line may set `key` to it, else None (such a line counts as absent)."""
    spec = [s for s in HOOK_SETTINGS if s[0] == key]
    if not spec or value is None:
        return None
    if spec[0][2] is None:
        ok = value.isascii() and value.isdigit() and len(value) <= 5 and int(value) <= 86400
    elif spec[0][2] == "count":
        ok = value.isascii() and value.isdigit() and len(value) <= 4 and int(value) >= 1
    elif spec[0][2] == "share":
        import re
        ok = re.fullmatch(r"[01]?\.[0-9]{1,4}|[01]", value) is not None and float(value) <= 1
    else:
        ok = value in ("on", "off")
    return value if ok else None


def hook_conf_bytes(path, cap=HOOK_CONF_MAX):
    """The first `cap` bytes of a regular file at `path` (a link, FIFO, device or directory → None), read
    non-blocking: nothing at the path ever blocks the reader."""
    import stat
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            return None
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
    except (OSError, ValueError, TypeError):
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):   # swapped between the lstat and the open
            return None
        return os.read(fd, cap)
    except OSError:
        return None
    finally:
        os.close(fd)


def hook_conf_home():
    return os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")


def hook_conf_key(path):
    """The record key of a hooks.conf: its directory's real path + its name."""
    path = os.path.abspath(str(path))
    return os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))


def hook_conf_pubkey():
    """(state, public key): ("ok", base64 SPKI DER) from the pin; ("nopin", None) when there is no file at
    HOOK_CONF_PIN; ("badpin", None) when there is one, but it is a link or not a regular file, it or a directory
    above it is not root's or is writable by group or other, or it is not one key line."""
    import re
    import stat
    try:
        st = os.lstat(HOOK_CONF_PIN)
    except (OSError, ValueError, TypeError):
        return "nopin", None
    ok = stat.S_ISREG(st.st_mode) and st.st_uid in (0, HOOK_CONF_PIN_UID) and not st.st_mode & 0o022
    d = os.path.realpath(os.path.dirname(HOOK_CONF_PIN))
    while ok:
        try:
            st = os.stat(d)
        except OSError:
            ok = False
            break
        ok = st.st_uid in (0, HOOK_CONF_PIN_UID) and not st.st_mode & 0o022
        if os.path.dirname(d) == d:
            break
        d = os.path.dirname(d)
    m = re.fullmatch(rb"([A-Za-z0-9+/=]{40,400})\n?", (hook_conf_bytes(HOOK_CONF_PIN, 1024) if ok else None) or b"")
    return ("ok", m.group(1).decode("ascii")) if m else ("badpin", None)


def hook_conf_verify(body, sig, pub):
    """True when `sig` (DER) is the ECDSA P-256 / SHA-256 signature of `body` under `pub` (base64 SPKI DER).
    The key and the signature reach openssl on pipes; `body` on stdin."""
    import subprocess
    pem = "-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n" % "\n".join(
        pub[i:i + 64] for i in range(0, len(pub), 64))
    fds = []
    try:
        for data in (pem.encode("ascii"), sig):
            r, w = os.pipe()
            fds.append(r)
            os.write(w, data)
            os.close(w)
        p = subprocess.run([HOOK_CONF_OPENSSL, "dgst", "-sha256", "-verify", "/dev/fd/%d" % fds[0],
                            "-signature", "/dev/fd/%d" % fds[1]], input=body, pass_fds=fds,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
        return p.returncode == 0 and p.stdout.strip() == b"Verified OK"
    except (OSError, subprocess.SubprocessError):
        return False
    finally:
        for fd in fds:
            os.close(fd)


def hook_conf_split(data):
    """(body, signature) of a record: every byte before its last line, and that line `sig <lowercase hex>`
    decoded; None when the record is absent or not of that shape."""
    import re
    if not data or not data.endswith(b"\n"):
        return None
    head, nl, last = data[:-1].rpartition(b"\n")
    m = re.fullmatch(rb"sig ((?:[0-9a-f]{2}){8,160})", last)
    return (head + nl, bytes.fromhex(m.group(1).decode("ascii"))) if m else None


def hook_conf_record():
    """(pin state, {real path: sha256}): the state hook_conf_pubkey gives; the map = what `prdt settings` last
    signed ({} unless the record's signature verifies under the pinned key). Once per process."""
    if "rec" not in HOOK_CONF_CACHE:
        out, (state, pub) = {}, hook_conf_pubkey()
        parts = hook_conf_split(hook_conf_bytes(os.path.join(hook_conf_home(), *HOOK_CONF_RECORD), 1 << 20))
        if pub and parts and hook_conf_verify(parts[0], parts[1], pub):
            for line in parts[0].decode("utf-8", errors="replace").splitlines():
                digest, sep, p = line.partition("  ")
                if sep and p:
                    out[p] = digest
        HOOK_CONF_CACHE["rec"] = (state, out)
    return HOOK_CONF_CACHE["rec"]


def hook_conf_state(path):
    """(state, text) of one hooks.conf: ("absent" | "nopin" | "badpin" | "norecord" | "mismatch", None) or
    ("ok", text). `path` comes from hook_conf_paths (anchored at a real path): a link below the anchor → "absent"."""
    import hashlib
    data = hook_conf_bytes(path) if path and hook_conf_key(path) == str(path) else None
    if data is None:
        return "absent", None
    pin, rec = hook_conf_record()
    if pin != "ok":
        return pin, None
    want = rec.get(hook_conf_key(path))
    if want is None:
        return "norecord", None
    if hashlib.sha256(data).hexdigest() != want:
        return "mismatch", None
    return "ok", data.decode("utf-8", errors="replace")


def hook_conf_text(path):
    """The text of one hooks.conf `prdt settings` wrote, or None (absent, no record, or changed since)."""
    return hook_conf_state(path)[1]


def hook_conf_lines(path):
    """[(line number, key, value or None when the line has no `=`)] of one hooks.conf; [] when absent."""
    out = []
    for n, line in enumerate((hook_conf_text(path) or "").splitlines(), 1):
        line = line.split("#", 1)[0].strip()
        if line:
            k, eq, v = line.partition("=")
            out.append((n, k.strip(), v.strip() if eq else None))
    return out


def hook_conf_paths(root):
    """(layer, path) of each hooks.conf, anchored at the real path of $PRDT_HOME / the project root."""
    home = os.path.realpath(hook_conf_home())
    return (("machine", os.path.join(home, "overrides", "hooks.conf")),
            ("project", os.path.join(os.path.realpath(str(root)), ".prdt", "overrides", "hooks.conf") if root else None))


def hook_setting(key, root):
    """(value, layer) of one hook.* setting for the project at `root` (None = no project)."""
    _k, var, off, default = [s for s in HOOK_SETTINGS if s[0] == key][0]
    if var and var in os.environ and not (key in HOOK_PO_CHECKS and os.environ[var] == off):
        env = os.environ[var]
        if off is None:
            return (env or default), "env"
        return ("off" if env == off else "on"), "env"
    value, layer = default, "default"
    for lay, path in hook_conf_paths(root):
        for _n, k, v in (hook_conf_lines(path) if path else ()):
            got = hook_conf_value(k, v) if k == key else None
            if got is not None and not (lay == "project" and key in HOOK_PROJECT_OFF_ONLY and got != "off"):
                value, layer = got, lay
    return value, layer
# ---- end hook settings ----
# ---- end shared hook_settings.py ----


def main():
    ev = read_event()
    if ev is None:
        return
    event = ev.get("hook_event_name")
    if event not in ("Stop", "PostToolUse") or ev.get("agent_type") != "prdt-po":
        return
    if event == "Stop" and ev.get("stop_hook_active") is True:
        return
    root = project_root(ev.get("cwd"))
    if not root or hook_setting("hook.lane-check", root)[0] == "off":   # T-1439
        return
    pl = load_lanes_module()
    if pl is None:
        return
    idle = idle_lanes(pl, root)
    if not idle:
        return
    stop = paused_lanes(root)
    if stop == "all":
        return
    if stop:
        idle = [(n, ids) for n, ids in idle if n not in stop]
    if not idle or wait_running(pl, root):
        return
    # T-1607: rows held for a file overlap are named as such; they alone never make the hook speak
    held = pl.overlap_held(root, {t for _n, ids in idle for t in ids})
    act = [(n, [t for t in ids if t not in held]) for n, ids in idle]
    act = [(n, ids) for n, ids in act if ids]
    if not act:
        return
    parts = ["%s: %s" % (safe_label(n), cap([OVERLAP_NOTE % (t, held[t]) if t in held else t for t in ids]))
             for n, ids in idle]
    lanes = " · ".join(parts[:LIST_CAP]) + (" · +%d more" % (len(parts) - LIST_CAP) if LIST_CAP < len(parts) else "")
    reason = LANE_CHECK_REASON % lanes
    turn = turn_key(ev)
    if event == "PostToolUse":
        # T-1389: reported once per turn for the same idle lanes and ids.
        sig = hashlib.sha256(lanes.encode("utf-8")).hexdigest()[:16]
        if turn is not None:
            sent = reported_this_turn(ev, turn)
            if sig in sent:
                return
            mark_reported(ev, turn, sent + [sig])
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PostToolUse", "additionalContext": reason}}, ensure_ascii=False))
        return
    # Stop, the last resort: after a PostToolUse report this turn, a reply that
    # names every idle lane (the reason's one-reply-line way out) is not blocked.
    if turn is not None and reported_this_turn(ev, turn) and names_every_lane(ev.get("last_assistant_message"), act):
        return
    sys.stdout.write(json.dumps({"decision": "block", "reason": reason}, ensure_ascii=False))


def _out_of_budget(*_):
    raise TimeoutError()


try:
    signal.signal(signal.SIGALRM, _out_of_budget)
    signal.alarm(RUN_BUDGET_S)
    main()
except BaseException:
    pass
sys.exit(0)
PYEOF
