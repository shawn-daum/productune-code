# prdt CLI part `schedule` (T-1585): `prdt dispatch ls|caps|wait|ctx` (T-695), `prdt lanes`, `prdt schedule` critical path + hold (T-772) and the dispatch schedule record (T-773).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("schedule")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-695 slice 2: `prdt dispatch ls` — every project's in-flight markers ────
# The dispatch gate counts `run/dispatches` markers MACHINE-WIDE and only the
# ones whose worker transcript says the worker is alive; this is the command its
# deny text points at, applying the SAME rule to the SAME files so the PO can
# see why the count is what it is. Read-only: run/ is tooling-owned and the
# post-dispatch hook alone writes or prunes markers.






def _gate_hook_path():
    """prdt-dispatch-gate.sh — the bound install mirror first, the repo copy next
    to this file as fallback (same order as `_register_hook_path`)."""
    for cand in (prdt_home() / "hooks" / "prdt-dispatch-gate.sh",
                 Path(__file__).resolve().parent / "hooks" / "prdt-dispatch-gate.sh"):
        if cand.is_file():
            return cand
    return None


def cmd_dispatch_caps(args):
    """`prdt dispatch caps` (T-893) — every dispatch-gate axis with its value, cap,
    cap source, cap key and remedy. The gate script measures; it runs here in
    report mode, so this output never drifts from what the gate enforces."""
    hook = _gate_hook_path()
    if hook is None:
        sys.exit("prdt dispatch caps: prdt-dispatch-gate.sh not found — re-run install.sh")
    sys.stdout.flush()
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)   # the gate drains stdin: no event, EOF at once
    os.execvpe("bash", ["bash", str(hook)], {**os.environ, "PRDT_GATE_CAPS_REPORT": "1", "PRDT_HOME": str(prdt_home())})


# T-1272: one axis line of the gate's caps report — `OVER  <name>: …`, `ok    <name>: …`,
# `?     <name>: unmeasured` (prdt-dispatch-gate.sh `$axes_text`).
_CAPS_AXIS_RE = re.compile(r"^(OVER|ok|\?)\s+(.+?): ")


def _dispatch_caps_over(persona=None, project_root=None):
    """{axis name: True when over its cap} from one gate report-mode run — the gate's
    own measurement, never re-derived; an unmeasured axis never blocks (gate rule),
    so it reads as not over. None when the gate could not run or printed no axis.
    T-1290: `persona` (developer/qa) + `project_root` make the gate count the T-1248
    priority yield for that dispatch kind as OVER on the suites axis."""
    hook = _gate_hook_path()
    if hook is None:
        return None
    try:
        env = {**os.environ, "PRDT_GATE_CAPS_REPORT": "1", "PRDT_HOME": str(prdt_home())}
        env.pop("PRDT_GATE_PERSONA", None)
        env.pop("PRDT_GATE_PROJECT_ROOT", None)
        if persona in ("developer", "qa") and project_root:
            env["PRDT_GATE_PERSONA"] = persona
            env["PRDT_GATE_PROJECT_ROOT"] = os.path.realpath(str(project_root))
        out = subprocess.run(["bash", str(hook)], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                             timeout=60, env=env).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    axes, last = {}, None
    _AXIS_AT.clear()
    for ln in out.splitlines():
        m = _CAPS_AXIS_RE.match(ln)
        if m:
            last = m.group(2)
            axes[last] = m.group(1) == "OVER"
        elif last is not None and ln.strip().startswith("applies to:"):
            _AXIS_AT[last] = _axis_at(ln)
    return axes or None


def _axis_at(applies_line):
    """T-1812: what an axis holds, from the gate's own `applies to:` line — `start` (a full test suite
    start, never a dispatch) · `info` (shown only) · `test` (developer/qa dispatches: CPU load) ·
    `dispatch` (every dispatch: memory · VMs)."""
    t = applies_line.split("applies to:", 1)[1]
    if "suite start" in t:
        return "start"
    if "shown only" in t:
        return "info"
    if "developer" in t:
        return "test"
    return "dispatch"


_AXIS_AT = {}   # T-1272 / T-1812: axis name → what it holds, from the last caps report
SUITES_AXIS = "running full test suites"   # the gate's suites axis name (`prdt dispatch caps`)


def suite_slot_over(project_root=None):
    """T-1812: the gate's suites line for a full-suite START of this project — (True, short) when held
    (running >= suites_max, or the T-1248 priority yield), (False, "") otherwise or when unmeasured."""
    axes = _dispatch_caps_over("developer", project_root)
    if not axes or not axes.get(SUITES_AXIS):
        return False, ""
    return True, SUITES_AXIS


# T-1272: per-project run state, tooling-owned under `<PRDT_HOME>/run/` (contracts/runtime-writes.md:
# `run/` is tooling-owned, a new file under it needs no carve-out) — keyed by the sha256 of the
# physical project root, first 16 hex (the same key shape the track records use).
# prdt-lane-check.sh computes the same key.
def _lane_run_key(root):
    return hashlib.sha256(os.path.realpath(str(root)).encode("utf-8")).hexdigest()[:16]


def _lanes_paused_path(root):
    return prdt_home() / "run" / "lanes-paused" / f"{_lane_run_key(root)}.json"


def _lane_wait_dir(root):
    return prdt_home() / "run" / "lane-waits" / _lane_run_key(root)


def _read_paused(root):
    """{"all": bool, "lanes": [name]} or None when nothing is paused."""
    try:
        d = json.loads(_lanes_paused_path(root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict) or (not d.get("all") and not d.get("lanes")):
        return None
    return {"all": bool(d.get("all")), "lanes": [x for x in d.get("lanes") or [] if isinstance(x, str)]}


def _project_gate_lane_names(root):
    names = []
    lines = gate_lines(root)
    for line in lines:
        s = compute_schedule(root, line=line)
        for ln in s.get("lanes") or []:
            # T-1607: the 자투리 lane can be paused by name too; T-1590: a product's 기본 lane in a
            # multi-product project (`<product> <version> 기본`) — the names the lane check gives
            n = lane_check_name(s, ln, len(lines) > 1)
            if n and n not in names:
                names.append(n)
    return names


def _resolve_lane_args(root, wanted):
    """A lane is named by its whole name or its first word (`L1` → `L1 결정/질문`)."""
    known = _project_gate_lane_names(root)
    out = []
    for w in wanted:
        hit = [n for n in known if n == w or (n.split() or [n])[0] == w]
        if not hit:
            sys.exit(f"prdt lanes: no lane named {safe_label(w)} — known: "
                     + (", ".join(safe_label(n) for n in known) or "none"))
        out += [n for n in hit if n not in out]
    return out, known


def cmd_lanes(args):
    """`prdt lanes pause|resume [<lane>…]` (T-1272) — the user's stop as a recorded state, not a
    guess from transcript text. The PO runs it the turn the user says stop / go. No lane named =
    every lane. Read by prdt-lane-check.sh; `prdt schedule` lists what is paused."""
    if args.action not in ("pause", "resume"):
        sys.exit("usage: prdt lanes pause [<lane>…] | prdt lanes resume [<lane>…]")
    root = require_root()
    path = _lanes_paused_path(root)
    cur = _read_paused(root) or {"all": False, "lanes": []}
    named, known = _resolve_lane_args(root, args.lanes) if args.lanes else ([], [])
    if args.action == "pause":
        if not named:
            cur = {"all": True, "lanes": []}
        elif not cur["all"]:
            cur["lanes"] += [n for n in named if n not in cur["lanes"]]
    else:
        if not named:
            cur = {"all": False, "lanes": []}
        elif cur["all"]:
            cur = {"all": False, "lanes": [n for n in known if n not in named]}
        else:
            cur["lanes"] = [n for n in cur["lanes"] if n not in named]
    if not cur["all"] and not cur["lanes"]:
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        print("prdt lanes: nothing paused")
        return
    home = prdt_home()
    home.mkdir(parents=True, exist_ok=True)
    state_write(home, path, json.dumps({"project_root": os.path.realpath(str(root)), "all": cur["all"],
                                        "lanes": cur["lanes"], "since": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")},
                                       ensure_ascii=False))   # T-908: link-refusing under PRDT_HOME
    print("prdt lanes: paused " + ("every lane" if cur["all"] else ", ".join(safe_label(n) for n in cur["lanes"])))


def _print_paused(root):
    p = _read_paused(root)
    if p:
        print("paused lanes: " + ("every lane" if p["all"] else ", ".join(safe_label(n) for n in p["lanes"]))
              + " — `prdt lanes resume` re-enables")


def _register_wait_marker(root):
    """This wait's own marker: `<PRDT_HOME>/run/lane-waits/<project key>/<pid>.json`, removed on exit
    (a SIGTERM too); prdt-lane-check.sh counts only a live marker of ITS project."""
    import atexit, signal
    d = _lane_wait_dir(root)
    f = d / f"{os.getpid()}.json"
    try:
        home = prdt_home()
        home.mkdir(parents=True, exist_ok=True)
        state_write(home, f, json.dumps({"pid": os.getpid(), "project_root": os.path.realpath(str(root))}))   # T-908
    except (OSError, StateLinkError):
        return

    def _rm(*_):
        for x, rm in ((f, os.unlink), (d, os.rmdir)):
            try:
                rm(x)
            except OSError:
                pass
    atexit.register(_rm)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))


def cmd_dispatch_wait(args):
    """`prdt dispatch wait [--timeout S] [--interval S]` (T-1272) — blocks until every
    gate cap over at start (the caps that denied) clears, then exits 0 naming them.
    Meant for the PO's Bash `run_in_background`: its exit re-invokes the PO.
    `--persona <p>` (T-1272): only the axes that apply to that persona (developer/qa: all;
    designer/po: not CPU load); default = all. T-1812: a dispatch waits only on CPU load · memory ·
    VMs; `--suite` waits instead for a full-suite slot (the suites count at suite start).
    `--timeout` passed first → exit 2. Writes only its own marker (`run/lane-waits/`), removed on exit."""
    interval = max(1.0, float(args.interval))
    root = find_project_root()
    if root:
        _register_wait_marker(root)
    deadline = None if args.timeout is None else time.monotonic() + max(0.0, float(args.timeout))
    suite = bool(getattr(args, "suite", False))
    persona = "developer" if suite else getattr(args, "persona", None)
    measure = lambda: _dispatch_caps_over(persona, root)   # noqa: E731  T-1290: the yield needs persona + root
    axes = measure()
    if axes is None:
        sys.exit("prdt dispatch wait: the dispatch gate's caps could not be measured "
                 "(`prdt dispatch caps` shows why)")
    suite_work = persona in (None, "developer", "qa")   # CPU load applies to developer/qa only (gate T-1004)
    if suite:
        applies = lambda n: _AXIS_AT.get(n) == "start"   # noqa: E731
    else:   # T-1812: a dispatch waits on Mac resources only — never the suites count or in-flight counts
        applies = lambda n: _AXIS_AT.get(n, "dispatch") in (("dispatch", "test") if suite_work else ("dispatch",))   # noqa: E731
    now = "start the suite now" if suite else "dispatch now"
    waiting = [n for n, over in axes.items() if over and applies(n)]
    if not waiting:
        print("prdt dispatch wait: " + ("a full-suite slot is free" if suite else "no dispatch cap is over") + f" — {now}")
        return
    print("prdt dispatch wait: waiting for " + ", ".join(waiting), flush=True)
    cleared = []
    while True:
        for n in list(waiting):
            if not axes.get(n, False):
                waiting.remove(n)
                cleared.append(n)
        if not waiting:
            print("prdt dispatch wait: cleared " + ", ".join(cleared) + (" — start the suite now" if suite else " — re-dispatch now"))
            return
        if deadline is not None and time.monotonic() >= deadline:
            print("prdt dispatch wait: timeout — still over: " + ", ".join(waiting)
                  + (" · cleared: " + ", ".join(cleared) if cleared else ""))
            sys.exit(2)
        time.sleep(interval if deadline is None else max(0.0, min(interval, deadline - time.monotonic())))
        axes = measure() or axes


DISPATCH_ID_PERSONA = {"designer": "des", "developer": "dev", "qa": "qa", "po": "po"}


def cmd_dispatch_ctx(args):
    """`prdt dispatch ctx <T-NNN> [--persona P]` (T-1599) — the `[ctx]` line for
    one EXISTING ticket, so the PO never types slug or prd_path: `ticket`,
    `slug` (the ticket's `slug:`), `prd_path` (the ticket's product + that
    product's open version), a fresh `dispatch_id` (`d-<ver>-t<id>-<persona><n>`,
    n = 1 + the highest already in schedule.jsonl), `user_lang` (~/.prdt/user-lang),
    `change_meta.stage` and `acceptance` (the ticket's `## acceptance` bullets).
    `goal`, `change_meta.files` / `user_facing` / `risk_flags` and `wiki_refs`
    are left for the PO. Read-only; an id with no ticket file exits 1."""
    import prdt_lanes as pl
    tid = (getattr(args, "ticket", None) or "").strip()
    if not SCHEDULE_ID_RE.match(tid):
        sys.exit("prdt dispatch ctx: give a ticket id — `prdt dispatch ctx T-NNN`")
    root = find_project_root()
    if not root:
        sys.exit("prdt dispatch ctx: no prdt project here (no .prdt/po-state.json up the tree)")
    hits = [(r, pth) for r, pth, _pr in pl.scan_tickets(root) if pth.stem == tid]
    if not hits:
        sys.exit(f"prdt dispatch ctx: no ticket file {tid}.md in this project — `prdt schedule` lists the open ones")
    if len(hits) > 1:
        sys.exit(f"prdt dispatch ctx: {tid} has {len(hits)} ticket files: " + ", ".join(r["path"] for r, _ in hits))
    row, tpath = hits[0]
    parts = Path(row["path"]).parts
    product = parts[1] if len(parts) > 2 and parts[0] == "docs" and parts[2] == "tickets" else None
    prods = pl.project_products(root)
    line = None
    if product is not None:
        line = product if prods and product != prods[0] else None
    else:
        line, _v = pl.split_line_id(row.get("version"))
    st = pl.read_json(Path(root) / ".prdt" / "po-state.json") or {}
    _stage, vid, _checks = pl.line_state(st, line)
    ver = pl.split_line_id(vid)[1] if vid else None
    if not ver:
        fv = pl.split_line_id(row.get("version"))[1] or ""
        fv = fv.split("/")[-1]
        ver = fv if re.match(r"\Av[0-9]+\.[0-9]+\Z", fv) else None
    if not ver:
        sys.exit(f"prdt dispatch ctx: no open version for {tid}'s product in .prdt/po-state.json")
    prd_path = (f"docs/{product}/prd/PRD.md#{ver}" if product
                else f"docs/prd/PRD.md#{(line + '/') if line else ''}{ver}")
    persona = getattr(args, "persona", None) or (row.get("assignee") if row.get("assignee") in ("designer", "developer", "qa") else "developer")
    stem = "d-" + ver.replace(".", "") + "-" + tid.lower().replace("-", "") + "-" + DISPATCH_ID_PERSONA.get(persona, "dev")
    used = 0
    rows, _bad = read_schedule_log(root)
    for r in rows:
        m = re.match(re.escape(stem) + r"([0-9]+)\Z", str(r.get("dispatch_id") or ""))
        if m:
            used = max(used, int(m.group(1)))
    try:
        text = tpath.read_text(encoding="utf-8")
    except OSError:
        text = ""
    acc, inside = [], False
    for ln in text.splitlines():
        if ln.startswith("## "):
            inside = ln[3:].strip().lower().startswith("acceptance")
            continue
        if inside and re.match(r"\A- \S", ln):
            acc.append(ln[2:].strip())
    fm, _body = pl.parse_frontmatter(tpath)
    stage = fm.get("stage") if isinstance(fm.get("stage"), str) and fm.get("stage") else (_stage or "")
    ctx = {"ticket": tid, "slug": row.get("slug") or "", "goal": "",
           "change_meta": {"files": [], "user_facing": False, "risk_flags": [], "stage": stage},
           "acceptance": acc, "wiki_refs": [], "user_lang": stored_user_lang() or "en",
           "prd_path": prd_path, "dispatch_id": f"{stem}{used + 1}"}
    print("[ctx] " + json.dumps(ctx, ensure_ascii=False, separators=(",", ":")))
    return 0


def cmd_dispatch(args):
    """`prdt dispatch ls [--json] [--all]` — markers under
    `<PRDT_HOME>/run/dispatches/` across every project, each with the state the
    dispatch gate assigns it. Default hides `stopped` markers; `--all` shows them."""
    if args.action == "caps":
        return cmd_dispatch_caps(args)
    if args.action == "wait":
        return cmd_dispatch_wait(args)
    if args.action == "ctx":
        return cmd_dispatch_ctx(args)
    if args.action != "ls":
        sys.exit("usage: prdt dispatch ls [--json] [--all] | prdt dispatch caps | "
                 "prdt dispatch wait [--persona P] [--timeout S] [--interval S] | "
                 "prdt dispatch ctx <T-NNN> [--persona P]")
    d = prdt_home() / "run" / "dispatches"
    now = datetime.now(timezone.utc)
    rows, unreadable = [], []
    if d.is_dir():
        for f in sorted(d.glob("*.json")):
            try:
                with open(f, encoding="utf-8") as fh:
                    data = json.load(fh)
                if not isinstance(data, dict):
                    raise ValueError("not an object")
            except Exception:
                unreadable.append(f.name)
                continue
            state = _dispatch_state(data, now)
            if state == "stopped" and not args.all:
                continue
            rows.append({"agent_id": data.get("agent_id"), "persona": data.get("persona"),
                         "ticket_id": data.get("ticket_id"), "dispatch_id": data.get("dispatch_id"),
                         "project_root": data.get("project_root"), "session_id": data.get("session_id"),
                         "since": data.get("since"), "stopped_at": data.get("stopped_at"),
                         "transcript": _dispatch_transcript(data), "state": state, "file": f.name})
    # T-699: an unreadable marker makes the GATE's whole dispatches axis
    # unmeasured — a single bad file, not just the count of good ones (any
    # `fromjson` failure sets its jq's `$bad` > 0, and the gate reads
    # `$inflight` as null whenever `$bad != 0`: prdt-dispatch-gate.sh). "the
    # SAME rule to the SAME files" (docstring above) means this count must
    # degrade the same way — never a partial count computed only over the
    # files that happened to parse, which would show a number here while the
    # gate that denies dispatches is treating itself as unmeasured.
    live = None if unreadable else sum(1 for r in rows if r["state"].startswith("live"))
    if args.json:
        print(json.dumps({"in_flight": live, "unreadable": unreadable, "markers": rows}, ensure_ascii=False))
        return
    if not rows and not unreadable:
        print("no dispatch markers")
        return
    for r in rows:
        proj = safe_label(str(r["project_root"] or "-").rstrip("/").rsplit("/", 1)[-1])
        print(f"{proj}  {safe_label(str(r['persona'] or '-'))}  {safe_label(str(r['ticket_id'] or '-'))}  "
              f"{safe_label(str(r['dispatch_id'] or '-'))}  since={safe_label(str(r['since'] or '-'))}  "
              f"agent={safe_label(str(r['agent_id'] or '-'))}  {r['state']}")
    for n in unreadable:
        print(f"unreadable marker: {safe_label(n)} — the gate's dispatches axis is unmeasured until the "
              f"post-dispatch hook prunes it (24 h) or it is rewritten")
    if live is None:
        print("in flight (what the dispatch gate counts, machine-wide): unmeasured — "
              f"{len(unreadable)} unreadable marker(s) make the whole count unmeasured, same as the gate")
    else:
        print(f"in flight (what the dispatch gate counts, machine-wide): {live} of {len(rows)} shown")


# ── T-772 (T-681 S1): `prdt schedule` — critical path from ticket `deps` ─────
# Design SoT: docs/artifacts/v1.11/critical-path.html §1. Per project (T-747),
# edges from `deps` only (T-763), every ticket weighs 1 (T-764). Nodes = the
# open tickets of po-state's version + every open ticket they (transitively)
# depend on in another dir; done/dropped are not nodes and an edge to one is
# satisfied; an edge to an id no md carries is ignored with one line (doctor
# E5 already flags it). Reads md frontmatter in memory — never index.db, whose
# ticket slice can lag the md (design §5) — and writes nothing.
# `compute_schedule` itself lives in prdt_lanes.py (T-1184) — one rank order for every reader.


def cmd_schedule(args):
    """`prdt schedule [--json]` — next dispatch order by critical path (T-772);
    `prdt schedule report` / `record` (T-773) below."""
    if getattr(args, "action", None) == "record":
        return cmd_schedule_record(args)
    if getattr(args, "action", None) == "report":
        return cmd_schedule_report(args)
    if getattr(args, "action", None) == "hold":
        return cmd_schedule_hold(args)
    if getattr(args, "tickets", None):
        sys.exit("prdt schedule: ticket ids are taken only by `prdt schedule hold`")
    root = require_root()
    names = project_line_names(root)
    sel = getattr(args, "line", None)
    if sel is not None:
        if sel == _resource_project_slug(root):
            sel = None
        elif sel not in names:
            sys.exit(f"prdt schedule: --product {safe_label(sel)} is not a product declared in "
                     f".prdt/config.json `products`")
    if args.json or sel is not None or not names:
        s = compute_schedule(root, line=sel)
        tf = _schedule_tidy_first(root, s["version"])
        if args.json:
            s["tidy_first"] = dict(tf, lines=tidy_first_lines(tf))   # T-1596
            print(json.dumps(s, ensure_ascii=False))
            if s["cycle"] is not None:
                sys.exit(1)
            return
        bad = _render_schedule(s, _schedule_stage(root, sel))
        _print_paused(root)
        for ln in tidy_first_lines(tf):
            print(one_line(ln))
        if bad:
            sys.exit(1)
        return
    # Several lines and no --line: every line's schedule, home line first.
    bad = False
    home_version = None
    for i, ln in enumerate([None] + names):
        if i:
            print()
        s = compute_schedule(root, line=ln)
        home_version = s["version"] if i == 0 else home_version
        bad = _render_schedule(s, _schedule_stage(root, ln)) or bad
    _print_paused(root)
    for ln in tidy_first_lines(_schedule_tidy_first(root, home_version)):   # T-1596: holds are per file, once
        print(one_line(ln))
    if bad:
        sys.exit(1)


def _schedule_tidy_first(root, version, file=None):
    """T-1596: the tidy-first measure over `.prdt/schedule.jsonl` — every file with an
    unended hold, or (`file`) that one file's verdict."""
    rows, _bad = read_schedule_log(root)
    tickets = _schedule_tickets(root)
    if file is not None:
        return tidy_first_file(rows, tickets, version, file)
    return tidy_first(rows, tickets, version)


def _hold_file_path(root, raw, behind):
    """`--on` as a path relative to the code repo root (the paths `git diff` names):
    an absolute path or one through the meta root's checkout dir under the code repo
    is made relative to it; otherwise `./` is stripped and the rest kept."""
    p = raw.strip()
    try:
        code, err = ticket_code_root(root, behind)
    except Exception:
        code, err = None, "?"
    if not err and code is not None:
        cand = Path(p) if p.startswith("/") else Path(root) / p
        try:
            return cand.resolve().relative_to(Path(code).resolve()).as_posix()
        except (ValueError, OSError):
            pass
    while p.startswith("./"):
        p = p[2:]
    return p


def cmd_schedule_hold(args):
    """`prdt schedule hold <T-NNN>… --on <file> --behind <T-track>` (T-1596): one `hold`
    row per held ticket in `.prdt/schedule.jsonl`; prints the file's tidy-first line."""
    ids = list(getattr(args, "tickets", None) or [])
    on, behind = getattr(args, "on", None), getattr(args, "behind", None)
    if not ids:
        sys.exit("prdt schedule hold: name the held ticket(s) — prdt schedule hold <T-NNN>… --on <file> --behind <T-track>")
    if not (isinstance(on, str) and on.strip()) or not (isinstance(behind, str) and behind.strip()):
        sys.exit("prdt schedule hold: --on <file> and --behind <T-track> are both required")
    bad = [t for t in ids + [behind] if not SCHEDULE_ID_RE.match(t)]
    if bad:
        sys.exit(f"prdt schedule hold: not a ticket id: {', '.join(safe_label(b) for b in bad)}")
    root = require_root()
    f = _hold_file_path(root, on, behind)
    if not f or f.startswith("/") or ".." in Path(f).parts:
        sys.exit(f"prdt schedule hold: --on {safe_label(on)} — a path inside the code repo")
    ts = now_iso()
    held = []
    for t in ids:
        if t not in held:
            held.append(t)
    for t in held:
        append_schedule_row(root, {"kind": "hold", "ts": ts, "ticket": t, "file": f, "behind": behind})
    print(f"hold recorded: {' '.join(held)} on {one_line(f)} behind {behind}")
    print(one_line(_schedule_tidy_first(root, compute_schedule(root)["version"], f)["line"]))


def _schedule_stage(root, line):
    """One line's po-state stage (None when unreadable)."""
    return line_state(read_json(Path(root) / ".prdt" / "po-state.json") or {}, line)[0]


def _owner_runs(ids, owner, lab):
    """`T-1 T-2 (developer) T-3 (designer)` — a run of same-owner ids shares one tag (T-1184)."""
    out, i = [], 0
    while i < len(ids):
        j = i
        while j + 1 < len(ids) and owner.get(ids[j + 1]) == owner.get(ids[i]):
            j += 1
        out.append(" ".join(lab(t) for t in ids[i:j + 1]) + f" ({lab(owner.get(ids[i]))})")
        i = j + 1
    return " ".join(out)


def _render_lane(ln, rows, lab, indent=""):
    """One lane line: `lane A 19/25 | working … | next … | blocker …` (R3); the
    queue (`next` / `ready`) in `prdt schedule` order (R12). T-1545: a bundle of a lane record
    (`lane_no`) prints as `<indent><bundle name> d/t | …` under its `lane N` head line; a bundle
    behind the lane's current one shows `ready` (its `next` is empty until the bundle before it is done)."""
    head = indent + lab(ln['name'])   # T-1608: the lane's own name (기본 · 레인1 · 자투리), no `lane ` prefix
    if not ln["linked"]:
        return f"{head} not linked"
    head += f" {ln['done']}/{ln['total']}"
    cells = [head]
    if ln["finished"]:
        cells.append("done")
    elif ln["working"]:
        cells.append("working " + _owner_runs(ln["working"], ln["working_owner"], lab))
        if ln["ready"]:
            cells.append("ready " + _owner_runs(ln["ready"], ln["ready_owner"], lab))
    elif ln["next"]:
        cells.append("next " + _owner_runs(ln["next"], ln["next_owner"], lab))
    elif ln.get("current") is False and ln["ready"]:
        cells.append("ready " + _owner_runs(ln["ready"], ln["ready_owner"], lab))
    else:
        cells.append("working 0")
    if ln["blockers"]:
        cells.append("blocker " + " ".join(f"{lab(b['id'])} ({b['kind']})" for b in ln["blockers"]))
    if ln.get("early"):   # T-1567: the lane's slice tickets that ship first (design I6)
        cells.append(early_lane_cell(ln, lab, load_messages()))
    return " | ".join(cells)


def _render_lanes_schedule(s, lab, stage=None):
    """Lane mode (T-1184, R6/R10): one block per lane (the 자투리 lane, then the 기본
    레인 last — T-1514 — hold what `dispatch next` listed), `lanes done:`, the total line, blocked rows
    named by lane, then waiting-on-user / in-flight over every row."""
    rows, lanes = s["rows"], s["lanes"]
    lane_of = {}
    # F1 (T-1184 QA): the global first pick (rank 1 of the schedule order) and the
    # critical path, before the lane blocks — the lane queues alone hide the rank.
    first = next((r for r in rows if r["state"] == "ready" and r["rank"] == 1), None)
    if first:
        print(f"first pick: {lab(first['id'])}  slack {first['slack']}  {lab(first['assignee'])}  "
              f"blocks {first['blocks']}")
    if s["critical_path"]:
        print(f"critical path ({s['cp_length']}): " + " → ".join(lab(t) for t in s["critical_path"]))
    row_ids = {r["id"] for r in rows}
    shown_no = set()
    for ln in lanes:
        no = ln.get("lane_no")
        if no is not None and no not in shown_no:
            shown_no.add(no)   # T-1545: one block per lane record — `lane N`, then its bundles in order
            print(lab(ln.get("lane_name") or f"레인{no}"))
        print(_render_lane(ln, rows, lab, indent="  " if no is not None else ""))
        if ln.get("unnamed"):
            print(f"note: lane {lab(ln['name'])} has no name")
        if ln["warning"]:
            print(f"note: {lab(ln['warning'])}")
        for t in ln["tickets"]:
            lane_of.setdefault(t, ln["name"])
    unassigned = [t for t in (s.get("unassigned") or []) if t in row_ids]
    if unassigned:
        # T-1608: open tickets in no lane record and not in the 자투리 record — a warning, in no lane's count
        print(f"warning: 레인 미배정 {len(unassigned)} open ticket(s), in no lane and not in 자투리: "
              + " ".join(lab(t) for t in unassigned) + " — the PO puts each in a lane record or the 자투리 record")
    outside = [r for r in rows if r["id"] not in lane_of and r["id"] not in unassigned]
    if outside:
        print(f"outside the lanes — {len(outside)} open ticket(s): " + " ".join(lab(r["id"]) for r in outside))
    # T-1544 (T-1467 I2): a bundle-record lane carries its gate-met day (`_gate_day`); table lanes none
    done = [dict(ln, day=_gate_day([ln]) if "gate_closed" in ln else None)
            for ln in lanes if ln["finished"] and ln.get("lane_no") is None]
    # T-1545: a lane record is done when every bundle in it is (`lane N d/t` over its bundles)
    for no in sorted({ln["lane_no"] for ln in lanes if ln.get("lane_no") is not None}):
        mine = [ln for ln in lanes if ln.get("lane_no") == no]
        if all(ln["finished"] for ln in mine):
            done.append({"name": mine[0].get("lane_name") or f"레인{no}", "done": sum(ln["done"] for ln in mine),
                         "total": sum(ln["total"] for ln in mine), "day": _gate_day(mine)})
    print("lanes done: " + (" · ".join(f"{lab(ln['name'])} {ln['done']}/{ln['total']}"
                                       + (f" {lab(ln['day'])}" if ln["day"] else "") for ln in done)
                            if done else "(none)"))
    if stage == "build" and s.get("lanes_from") == "table":
        # T-1365: build-entry step 4 skipped — the lanes still come from the PRD table
        print(f"lanes: from the PRD 합격선 table, no `lane:` record in {lab(s['version'])} — "
              f"write the records (build-entry step 4)")
    tot = s.get("totals") or {}
    # T-1608: 레인 미배정 = the warning's open tickets only; the remainder (done tickets in no lane) is its own plain term
    rest = tot.get("total", 0) - sum(ln["total"] for ln in lanes)
    un_n = len(unassigned)
    rest_done = rest - un_n - len(outside)   # T-1662: an OPEN ticket outside the lanes (an orphan decision) is not done
    print(f"total {tot.get('done', 0)}/{tot.get('total', 0)} = lanes {sum(ln['done'] for ln in lanes)}/"
          f"{sum(ln['total'] for ln in lanes)}" + (f" + 레인 미배정 {un_n}" if un_n > 0 else "")
          + (f" + {rest_done} done outside the lanes" if rest_done > 0 else "")
          + f" · impl {tot.get('impl_done', 0)}/{tot.get('impl_total', 0)}")
    blocked = [r for r in rows if r["state"] == "blocked" or (r["state"] == "po" and r["waits_on"])]
    if blocked:
        print("blocked (deps open):")
        for r in blocked:
            extra = f"  [{lab(r['version'])}]" if r["version"] != s["version"] else ""
            print(f"      {lab(r['id'])}  {lab(lane_of.get(r['id']))}  waits "
                  f"{','.join(lab(x) for x in r['waits_on'])}{extra}")
    for state, title in (("waiting-user", "waiting on user"), ("in-flight", "in flight")):
        ids = [lab(r["id"]) for r in rows if r["state"] == state]
        print(f"{title}: {' '.join(ids) if ids else '(none)'}")
    return False


def _render_schedule(s, stage=None):
    """Print one line's schedule; True when it carries a dependency cycle.
    `stage` = that line's po-state stage (T-1365: the lane-record nudge)."""
    lab = lambda v: safe_label(str(v if v is not None else "-"))
    for m in s["missing_deps"]:
        print(f"note: {lab(m['ticket'])} deps on missing {lab(m['dep'])} — ignored")
    if s["cycle"] is not None:
        print("dependency cycle: " + " → ".join(lab(t) for t in s["cycle"]))
        print("no order computed — break the cycle in these tickets' `deps`")
        return True
    rows = s["rows"]
    print(f"schedule {lab(s['version'])} — {len(rows)} open ticket(s) in the graph")
    for el in early_slice_lines(s, lab, load_messages()):   # T-1567: the 「먼저」 slice line above the lanes (design I6)
        print(el)
    lanes = s.get("lanes") or []
    if real_lanes(lanes):
        return _render_lanes_schedule(s, lab, stage)
    for ln in lanes:   # T-1513: the default 기본 — one line, the rank list below stays
        if len(lanes) == 1 and ln.get("default") is True:
            print(f"lane {lab(ln['name'])} {ln['done']}/{ln['total']} — no lane record in {lab(s['version'])}")
        else:   # T-1514: a 자투리 record and no gate lane — its row (and the 기본 rest) above the same rank list
            print(f"lane {lab(ln['name'])} {ln['done']}/{ln['total']} — "
                  + ("tickets in no 자투리 record" if ln.get("default") is True else "자투리 record")
                  + f", no gate lane in {lab(s['version'])}")
            if ln["warning"]:
                print(f"note: {lab(ln['warning'])}")
    if s["critical_path"]:
        print(f"critical path ({s['cp_length']}): " + " → ".join(lab(t) for t in s["critical_path"]))
    else:
        print("critical path: (none)")
    w = max([len(lab(r["id"])) for r in rows] + [5])

    def line(r, lead):
        extra = f"  [{lab(r['version'])}]" if r["version"] != s["version"] else ""
        waits = f"  waits {','.join(lab(x) for x in r['waits_on'])}" if r["state"] == "blocked" else ""
        return (f"{lead}{lab(r['id']):<{w}}  slack {r['slack']}  {lab(r['assignee']):<9}  "
                f"blocks {r['blocks']}{waits}{extra}")
    ready = [r for r in rows if r["state"] == "ready"]
    blocked = [r for r in rows if r["state"] == "blocked"]
    ranked = {r["id"]: r["rank"] for r in ready}
    if ready:
        print("dispatch next:")
        for r in ready:
            print(line(r, f"  {ranked[r['id']]:>2}  "))
    else:
        print("dispatch next: (none)")
    if blocked:
        print("blocked (deps open):")
        for r in blocked:
            print(line(r, "      "))
    states = (("waiting-user", "waiting on user"), ("po", "PO work"), ("in-flight", "in flight"))
    for state, title in states:
        ids = [lab(r["id"]) for r in rows if r["state"] == state]
        print(f"{title}: {' '.join(ids) if ids else '(none)'}")
    return False


# ── T-773 (T-681 S2): the dispatch schedule record + `prdt schedule report` ──
# Design SoT: docs/artifacts/v1.11/critical-path.html, tab 「발주 기록」.
# `.prdt/schedule.jsonl` gets one `dispatch` row per prdt dispatch that passed
# every dispatch-gate check (written by `prdt schedule record`, which ONLY the
# gate calls, with the PreToolUse event on stdin) and one `stop` row per
# SubagentStop of such a dispatch (prdt-post-dispatch.sh). Append-only, never
# pruned — unlike run/dispatches (24 h) it is the round's observation record,
# and `.prdt/` is inside the meta allowlist so it rides the meta repo.
# Off-path dispatches are WARNED and recorded, never denied (T-765).
SCHEDULE_LOG = "schedule.jsonl"
SCHEDULE_CLASSES = ("followed", "deviated", "continuation", "off-graph")
SCHEDULE_MODEL_TIERS = ("sonnet", "opus", "haiku", "fable")
# Same token rule as prdt-post-dispatch.sh's TICKET_TOKEN_RE (`T-682`,
# `d-T682-…`, `T-RCH-002`; never the `T-4` of `GPT-4`, never `T-68` inside `T-6829`).
SCHEDULE_TICKET_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9])T(?:-([BCDFGHJKLMNPQRSTVWXYZ]{1,8})-|-?)([0-9]{1,5})(?![0-9])")
SCHEDULE_ID_RE = re.compile(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z")
SCHEDULE_REPORT_BEGIN = "<!-- prdt:schedule-report:begin — `prdt schedule report` 가 이 구간을 다시 쓴다. 손으로 고치지 않는다. -->"
SCHEDULE_REPORT_END = "<!-- prdt:schedule-report:end -->"
# The clause the off-path warning quotes — a test pins it as a whole line
# (after its `- ` list marker) of discipline/moments/return.md.
SCHEDULE_HABIT_CLAUSE = "Next dispatch = `prdt schedule`'s top row; another ticket → `[ctx].schedule_reason`."


def _ctx_from_prompt(prompt):
    if not isinstance(prompt, str):
        return None
    for line in prompt.split("\n"):
        if line.startswith("[ctx] {"):
            try:
                obj = json.loads(line[len("[ctx] "):])
            except ValueError:
                return None
            return obj if isinstance(obj, dict) else None
    return None


def schedule_ticket_for_ctx(ctx, tickets):
    """(ticket_id, source) for a dispatch's `[ctx]`: `[ctx].ticket` (T-1599) →
    the ticket whose md `slug`
    equals `[ctx].slug` (an open one first, then the highest id) → else a
    `T-NNN` token in dispatch_id · goal · slug (the marker's old heuristic) →
    else (None, None). Twin of prdt-post-dispatch.sh's ticket_from_ctx()."""
    if not isinstance(ctx, dict):
        return None, None
    # T-1599: `[ctx].ticket` names the ticket (the gate denied an id with no
    # ticket file before spawn) — it wins, as in ticket_from_ctx().
    tk = ctx.get("ticket")
    if isinstance(tk, str) and SCHEDULE_ID_RE.match(tk):
        return tk, "ticket"
    if tk == "none":
        return "none", "ticket"   # explicit ticketless stage ritual — recorded, not guessed
    slug = ctx.get("slug")
    if isinstance(slug, str) and slug.strip():
        hits = [(r["status"] == "open", _ticket_num_key(t), t) for t, (r, _p) in tickets.items()
                if r.get("slug") == slug.strip()]
        if hits:
            return max(hits)[2], "slug"
    for field in (ctx.get("dispatch_id"), ctx.get("goal"), slug):
        if isinstance(field, str):
            m = SCHEDULE_TICKET_TOKEN_RE.search(field)
            if m:
                return (f"T-{m.group(1)}-{m.group(2)}" if m.group(1) else f"T-{m.group(2)}"), "token"
    return None, None


def schedule_stop_of(dispatch_row, stop_row):
    """True when `stop_row` closes `dispatch_row` in schedule.jsonl: joined by
    `tool_use_id`, else — only for a dispatch row that has none — by
    `dispatch_id`. prdt-post-dispatch.sh writes the stop row by the same rule."""
    tuid = dispatch_row.get("tool_use_id")
    if tuid:
        return stop_row.get("tool_use_id") == tuid
    did = dispatch_row.get("dispatch_id")
    return bool(did) and stop_row.get("dispatch_id") == did


def _schedule_log_path(root):
    return Path(root) / ".prdt" / SCHEDULE_LOG


def read_schedule_log(root):
    """(rows, bad_line_count) — every parseable object line of schedule.jsonl."""
    rows, bad = [], 0
    try:
        text = _schedule_log_path(root).read_text(encoding="utf-8")
    except OSError:
        return rows, bad
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            bad += 1
            continue
        if isinstance(obj, dict):
            rows.append(obj)
        else:
            bad += 1
    return rows, bad


def append_schedule_row(root, row):
    """Symlink-proof append (T-647 primitive: O_NOFOLLOW) of one JSON line."""
    # T-908: state_append walks .prdt with O_NOFOLLOW too, so a linked `.prdt`
    # is refused, not only a linked schedule.jsonl.
    state_append(root, _schedule_log_path(root), json.dumps(row, ensure_ascii=False) + "\n", mode=0o644)


def schedule_top(rows):
    """The dispatchable rows at the best rank — every ready row sharing the
    first ready row's (slack, blocks, PRD H4 order); the id is only the
    printed tie-break, so tickets equal on all three are all 'the top row'."""
    ready = [r for r in rows if r["state"] == "ready"]
    if not ready:
        return []
    key = lambda r: (r["slack"], -r["blocks"], r["prd_order"] if r["prd_order"] is not None else math.inf)
    best = key(ready[0])
    return [r["id"] for r in ready if key(r) == best]


def _sched_path(f):
    f = f.strip()
    return f[len("code/"):] if f.startswith("code/") else f


def _sched_files_overlap(a, b):
    """T-812: same path, or one is a `/`-terminated directory holding the other
    (a leading `code/` is dropped first — T-800's row wrote `code/packages/...`)."""
    a, b = _sched_path(a), _sched_path(b)
    if a == b:
        return True
    return (a.endswith("/") and b.startswith(a)) or (b.endswith("/") and a.startswith(b))


def _sched_row_version_is(r, want):
    return isinstance(r.get("version"), str) and _version_id_canon(r["version"]) == want


def _sched_row_tickets(r):
    """Every ticket a dispatch row sent: its own `ticket` plus its `bundle`."""
    out = []
    if r.get("ticket"):
        out.append(r["ticket"])
    if isinstance(r.get("bundle"), list):
        out += [t for t in r["bundle"] if isinstance(t, str)]
    return out


def _sched_first_stops(rows):
    """{index of a dispatch row: index of its FIRST stop row} (a resume's later
    stop rows are ignored). Matched by tool_use_id, else dispatch_id."""
    first = {}
    for i, r in enumerate(rows):
        if r.get("kind") != "dispatch":
            continue
        for j in range(i + 1, len(rows)):
            s = rows[j]
            if s.get("kind") != "stop":
                continue
            if schedule_stop_of(r, s):
                first[i] = j
                break
    return first


def schedule_judge(ticket, state, top, files, sent, running_files, top_sent):
    """The T-812 rule, first matching line wins. Returns (class, line, detail).
    `sent` = tickets (and bundle members) of earlier dispatch rows of this
    version; `running_files` = the `files` of every earlier dispatch with no
    stop row yet; `top_sent` = a `top` ticket was sent before this dispatch (or,
    at report time, before it ended)."""
    if not ticket or state is None:
        return "off-graph", 1, None
    if ticket in sent or state == "in-flight":
        return "continuation", 2, None
    if state != "ready":
        return "deviated", 3, "ready 아님"
    if ticket in top:
        return "followed", 4, None
    if not top_sent:
        return "deviated", 6, "top 미발주"
    if not files:
        return "deviated", 6, "files 비어 있음"
    for rf in running_files:
        for f in files:
            for g in rf:
                if _sched_files_overlap(f, g):
                    return "deviated", 6, f"파일 겹침 {_sched_path(f)}"
    return "followed", 5, None


def schedule_classify(ticket, state, top, files, prior_rows, version):
    """Record-time class: the same rule over the log so far — only 5(a)'s
    'sent after this dispatch' half is unknowable at the gate."""
    want = _version_id_canon(version)
    mine = [(i, r) for i, r in enumerate(prior_rows) if r.get("kind") == "dispatch" and _sched_row_version_is(r, want)]
    first = _sched_first_stops(prior_rows)
    sent = set()
    for _i, r in mine:
        sent.update(_sched_row_tickets(r))
    running = [[f for f in (r.get("files") or []) if isinstance(f, str)] for i, r in mine if i not in first]
    return schedule_judge(ticket, state, top, files, sent, running, any(t in sent for t in top))


def _safe_ids(ids):
    return [t if isinstance(t, str) and SCHEDULE_ID_RE.match(t) else "?" for t in ids]


def _lane_gate_warning(lanes, ticket):
    """R6 / R9: the warning text, or None. Fires only for a ticket in no gate lane
    (a 자투리 ticket or one outside every lane), and only over gate lanes."""
    lanes = [ln for ln in lanes if not ln.get("besteffort")]
    if not ticket or any(ticket in ln["tickets"] for ln in lanes):
        return None
    idle = [ln for ln in lanes if ln["next"] and not ln["working"]]
    if not idle:
        return None
    parts = "; ".join(f"lane {safe_label(str(ln['name']))} next "
                      + " ".join(_safe_ids(ln["next"])) for ln in idle)
    sent = "ticket none" if ticket == "none" else f"sends {_safe_ids([ticket])[0]}"
    return (f"[prdt dispatch gate] outside the lanes: this dispatch {sent}, "
            f"which is in no lane, while a lane has work to do and nothing running ({parts}). "
            f"Warning only, this dispatch proceeds (T-765).")


def schedule_record(ev, now=None):
    """Build + append the `dispatch` row for one gate-passed PreToolUse:Agent
    event; return (row, warning-or-None). Raises nothing the caller must
    handle beyond OSError on the append (the gate fails open on any error)."""
    if not isinstance(ev, dict):
        return None, None
    ti = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
    sub = ti.get("subagent_type", "")
    if sub is None:
        sub = ""
    if not isinstance(sub, str):
        return None, None
    # T-1171: a non-prdt dispatch (Explore · general-purpose · fork · …) passed
    # the gate too and is recorded under its own type (absent = the harness
    # default, general-purpose). It has no `[ctx]` contract, so its prompt is
    # never read: no ticket (off-graph) and therefore never a warning line.
    prdt = sub.startswith("prdt-")
    persona = sub[len("prdt-"):] if prdt else (sub or "general-purpose")
    cwd = ev.get("cwd")
    root = find_project_root(Path(cwd)) if isinstance(cwd, str) and cwd.startswith("/") else None
    if root is None:
        return None, None
    ctx = (_ctx_from_prompt(ti.get("prompt")) or {}) if prdt else {}
    tickets = _schedule_tickets(root)
    sched = compute_schedule(root, tickets)
    ticket, source = schedule_ticket_for_ctx(ctx, tickets)
    prior, _bad = read_schedule_log(root)
    top = schedule_top(sched["rows"])
    by_id = {r["id"]: r for r in sched["rows"]}
    cm = ctx.get("change_meta") if isinstance(ctx.get("change_meta"), dict) else {}
    files = [f for f in (cm.get("files") or []) if isinstance(f, str)] if isinstance(cm.get("files"), list) else []
    cls, _line, _detail = schedule_classify(ticket, by_id[ticket]["state"] if ticket in by_id else None,
                                            top, files, prior, sched["version"])
    raw_bundle = ctx.get("bundle")
    bundle = []
    if isinstance(raw_bundle, list):
        for t in raw_bundle:
            if isinstance(t, str) and SCHEDULE_ID_RE.match(t) and t != ticket and t not in bundle:
                bundle.append(t)
    reason = ctx.get("schedule_reason")
    reason = reason.strip() if isinstance(reason, str) and reason.strip() else None
    wt = ctx.get("worktree")
    model = ti.get("model") if ti.get("model") in SCHEDULE_MODEL_TIERS else "default"
    str_or_none = lambda v: v if isinstance(v, str) and v else None
    row = {"kind": "dispatch", "ts": now or now_iso(),
           "dispatch_id": str_or_none(ctx.get("dispatch_id")),
           "tool_use_id": str_or_none(ev.get("tool_use_id")),
           "session_id": str_or_none(ev.get("session_id")),
           "persona": persona, "model": model, "version": sched["version"],
           "ticket": ticket, "ticket_source": source, "slug": str_or_none(ctx.get("slug")),
           "critical_path": sched["critical_path"], "cp_length": sched["cp_length"], "top": top,
           "sent_slack": by_id[ticket]["slack"] if ticket in by_id else None,
           "sent_state": by_id[ticket]["state"] if ticket in by_id else None,
           "class": cls, "reason": reason,
           "checkout": wt if isinstance(wt, str) and wt.strip() else "code", "files": files,
           "bundle": bundle}
    if sched["cycle"] is not None:
        row["cycle"] = sched["cycle"]
    append_schedule_row(root, row)
    warning = None
    lanes = sched.get("lanes")
    # T-1214: the lane warning reads the dispatched ticket's OWN product's lanes —
    # a ticket of an added product is in no lane of the first product.
    tline = split_line_id(tickets[ticket][0]["version"])[0] if ticket in tickets else None
    if tline is not None and tline in project_line_names(root):
        lanes = compute_schedule(root, tickets, line=tline).get("lanes")
    lanes = real_lanes(lanes)   # T-1513: the default 기본 is no lane mode
    if lanes:
        # T-1145 / R6: with lanes the critical-path deviation warning does not apply
        # (riders run beside the lanes by rule) — warn only when an out-of-lane ticket is
        # sent while a lane has something to do (`next`) and nothing running.
        warning = _lane_gate_warning(lanes, ticket)
    elif cls == "deviated" and reason is None:
        sent = _safe_ids([ticket])[0]
        top_s = ", ".join(_safe_ids(top)) if top else "(none dispatchable)"
        cp = " → ".join(_safe_ids(sched["critical_path"])) or "(none)"
        warning = (f"[prdt dispatch gate] off the critical path: this dispatch sends {sent}, not "
                   f"`prdt schedule`'s top row ({top_s}; critical path {cp}), and `[ctx].schedule_reason` "
                   f"is empty — recorded in .prdt/{SCHEDULE_LOG} with reason null. Warning only, this "
                   f"dispatch proceeds (T-765). discipline/moments/return.md, verbatim: \"{SCHEDULE_HABIT_CLAUSE}\"")
    return row, warning


def _md_cell(v, limit=200):
    s = " ".join(str(v).split())
    if len(s) > limit:
        s = s[:limit - 1] + "…"
    return s.replace("\\", "\\\\").replace("|", "\\|").replace("<", "&lt;")


def _fmt_duration(sec):
    sec = int(round(sec))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}시간 {m}분"
    if m:
        return f"{m}분 {s}초" if s else f"{m}분"
    return f"{s}초"


def _fmt_local(ts):
    try:
        t = datetime.strptime(ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).astimezone()
    except (TypeError, ValueError):
        return _md_cell(ts or "-")
    return t.strftime("%Y-%m-%d %H:%M %Z").strip()


def schedule_recompute(rows, version):
    """[(row, class, detail)] for `version`'s dispatch rows, in log order — the
    class is RECOMPUTED by the T-812 rule, never read from the row's `class`.
    5(a) looks ahead: a `top` ticket sent after this dispatch but before its
    first stop row counts. A legacy row with no `sent_state` key (written
    before T-812's inputs existed) keeps its stored class."""
    want = _version_id_canon(version)
    first = _sched_first_stops(rows)
    mine = [i for i, r in enumerate(rows) if r.get("kind") == "dispatch" and _sched_row_version_is(r, want)]
    out, sent = [], set()
    for i in mine:
        r = rows[i]
        top = [t for t in (r.get("top") or []) if isinstance(t, str)]
        files = [f for f in (r.get("files") or []) if isinstance(f, str)]
        end = first.get(i, math.inf)
        running = [[f for f in (rows[j].get("files") or []) if isinstance(f, str)]
                   for j in mine if j < i and first.get(j, math.inf) > i]
        top_sent = any(t in _sched_row_tickets(rows[j]) for j in mine if j != i and (j < i or j < end) for t in top)
        if "sent_state" in r:
            cls, line, detail = schedule_judge(r.get("ticket"), r.get("sent_state"), top, files, sent, running, top_sent)
        else:
            cls, line, detail = (r.get("class") if r.get("class") in SCHEDULE_CLASSES else None), None, None
        out.append((r, cls, line, detail))
        sent.update(_sched_row_tickets(r))
    return out


def schedule_report_text(rows, version):
    """The generated section (markers included) for `version`'s dispatch rows."""
    judged = schedule_recompute(rows, version)
    disp = [j[0] for j in judged]
    stops = [r for r in rows if r.get("kind") == "stop"]
    label = {"followed": "따름", "deviated": "벗어남", "continuation": "이어서 (같은 티켓)",
             "off-graph": "그래프 밖"}
    out = [SCHEDULE_REPORT_BEGIN, "",
           f"`.prdt/{SCHEDULE_LOG}` 의 {version} 발주 {len(disp)}건. "
           "critical path 는 그 발주 순간 `prdt schedule` 이 티켓 `deps` 로 계산한 값이다.", "",
           "| 시각 | 발주 | 그 시점의 critical path | 실제로 보낸 작업 | 따랐는가 | 벗어났다면 이유 | 소요 시간 |",
           "|---|---|---|---|---|---|---|"]
    counts = {c: 0 for c in SCHEDULE_CLASSES}
    ties = 0
    for r, cls, line, detail in judged:
        if cls:
            counts[cls] += 1
        if cls == "followed" and line == 4 and len(r.get("top") or []) > 1:
            ties += 1
        mine = [s for s in stops if schedule_stop_of(r, s)]
        durs = [s["duration_s"] for s in mine if isinstance(s.get("duration_s"), (int, float))]
        dur = _fmt_duration(sum(durs)) if durs else "기록 없음"
        who = _md_cell(r.get("persona") or "-")
        if r.get("dispatch_id"):
            who += f" · `{_md_cell(r['dispatch_id'], 60)}`"
        cp = " → ".join(_md_cell(t, 20) for t in (r.get("critical_path") or [])) or "(없음)"
        top = [_md_cell(t, 20) for t in (r.get("top") or [])]
        cp += f" (최상위 {', '.join(top)})" if top else " (발주 가능 없음)"
        sent = _md_cell(r["ticket"], 20) if r.get("ticket") else "티켓 없음"
        if r.get("slug"):
            sent += f" `{_md_cell(r['slug'], 80)}`"
        reason = r.get("reason")
        if cls == "deviated":
            why = _md_cell(reason) if reason else "이유 없음" + (f" — {_md_cell(detail)}" if detail else "")
        else:
            why = _md_cell(reason) if reason else "—"
        out.append(f"| {_fmt_local(r.get('ts'))} | {who} | {cp} | {sent} | "
                   f"{label.get(cls, _md_cell(r.get('class') or '-'))} | {why} | {dur} |")
    f, d = counts["followed"], counts["deviated"]
    ratio = f"{f / (f + d) * 100:.0f}%" if (f + d) else "측정 불가 (분모 0)"
    out += ["", f"측정 5 — critical path 를 따른 발주 비율: 따름 {f} (동점 top 에서 {ties}) ÷ (따름 {f} + 벗어남 {d}) = {ratio}. "
                f"이어서 {counts['continuation']}건 · 그래프 밖 {counts['off-graph']}건은 분모에 넣지 않는다.",
            "", SCHEDULE_REPORT_END]
    return "\n".join(out) + "\n", len(disp)


def schedule_report(root, version):
    """Rewrite the generated section of docs/artifacts/<version>/schedule-
    observation.md (create the file when absent; append the section when the
    file has none). Text outside the markers — measures 1–4, which the PO
    writes at close — is never touched. Returns (path, row_count, bad_lines)."""
    rows, bad = read_schedule_log(root)
    block, n = schedule_report_text(rows, version)
    pref, bare = split_line_id(version)
    if docs_layout(root) == "product":   # T-1214: `<p>/vX` → that product's artifacts folder
        p = artifacts_root(Path(root), line_product(root, pref)) / bare / "schedule-observation.md"
    else:
        p = artifacts_root(Path(root)) / version / "schedule-observation.md"
    try:
        cur = p.read_text(encoding="utf-8")
    except OSError:
        cur = None
    if cur is None:
        text = f"# 발주 관측 기록 — {version}\n\n" + block
    else:
        b, e = cur.find(SCHEDULE_REPORT_BEGIN), cur.find(SCHEDULE_REPORT_END)
        if b != -1 and e != -1 and e > b:
            tail = cur[e + len(SCHEDULE_REPORT_END):]
            text = cur[:b] + block.rstrip("\n") + tail
        else:
            text = cur.rstrip("\n") + "\n\n" + block
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(p, text)
    return p, n, bad
