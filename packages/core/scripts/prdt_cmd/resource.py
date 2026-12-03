# prdt CLI part `resource` (T-1585): `prdt resource up|down|ls|register-stop` (T-680), resident machine resources (T-592), the iPhone line (T-1620) and stop-failure warnings.
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("resource")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_resource(args):
    """`prdt resource up|down|ls|register-stop`. `up`/`down`/`ls` record and
    report ownership markers; `register-stop` writes this machine's stop
    command for a resource name into the machine-scope registry
    (`~/.prdt/resource-stop.json`, T-680 — beside `~/.prdt/register`, S3).
    `down` never touches another dispatch's marker, but when removing its OWN
    marker is what brings a resource's held count to zero, it resolves the
    stop command from the LIVE registry (never a marker's own content, S5)
    and runs it under a per-resource lock (S1) — a missing registration or a
    failed run is reported, never guessed at and never swallowed, and a
    failed run stays visible for retry until it succeeds (S4)."""
    action = args.action

    if action == "ls":
        markers = _resource_markers()
        if args.json:
            print(json.dumps(markers, ensure_ascii=False))
            return
        failed = _resource_failed_stops()
        by_name = {}
        for m in markers:
            by_name.setdefault(m["resource"], []).append(m)
        names = sorted(set(by_name) | set(failed))
        if not names:
            print("no resource markers")
            return
        for n in names:
            group = by_name.get(n, [])
            print(f"{safe_label(n)}: {len(group)} held")
            for m in group:
                proj = safe_label(m["project"]) if m["project"] else "-"
                # T-1108 ⑦: `product=` only for a product other than the first.
                prod = f" product={safe_label(m['product'])}" if m.get("product") else ""
                print(f"  dispatch={safe_label(m['dispatch'])} project={proj}{prod} since={m['since'] or '-'}")
            # S6/S7: the command `down` would actually run for this name right
            # now (resolved fresh, same function `down` itself calls — never a
            # marker's stale copy), with a visible `…` when it is cut.
            stop_cmd = _resource_registered_stop_cmd(n)
            if stop_cmd:
                print(f"  stop: {safe_label(stop_cmd, limit=100, ellipsis=True)}")
            else:
                print(f"  stop: none-registered — `prdt resource register-stop {safe_label(n)} <command>`")
            fail = failed.get(n)
            if isinstance(fail, dict):
                detail = safe_label(fail.get("detail") or "", limit=150, ellipsis=True)
                since = safe_label(fail.get("since") or "-")
                print(f"  stop FAILED (since {since}): {detail} — retry: "
                      f"`prdt resource down {safe_label(n)} --dispatch <id>`")
        return

    if action == "sweep":
        removed = _dispatch_markers_sweep()
        for name, root in removed:
            print(msg(load_messages(), "resource.sweep.marker", name=safe_label(name[:12]),
                      root=safe_label(root, limit=1024, ellipsis=True)))
        print(msg(load_messages(), "resource.sweep.total", n=len(removed)))
        return

    if action == "kill":
        return resource_kill(args.rest, args.dispatch)   # T-1460: own section below, outside the marker code

    if action == "register-stop":
        rest = list(args.rest or [])
        if len(rest) != 2:
            sys.exit("usage: prdt resource register-stop <name> <command> "
                      "(one shell-quoted argument for <command>)")
        name = rest[0].strip()
        if not RE_RESOURCE_NAME.match(name):
            sys.exit("prdt resource: <name> must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}")
        cmd = rest[1]
        if not cmd.strip():
            sys.exit("prdt resource: register-stop <command> must not be empty")
        reg = _resource_stop_registry()
        reg[name] = cmd
        p = _resource_stop_registry_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, json.dumps(reg, indent=2, sort_keys=True) + "\n")
        print(f"register-stop: {safe_label(name)} stop command registered "
              f"(this machine, {safe_label(str(p))})")
        return

    rest = list(args.rest or [])
    if len(rest) != 1:
        sys.exit(f"usage: prdt resource {action} <name>")
    name = rest[0].strip()
    if not RE_RESOURCE_NAME.match(name):
        sys.exit("prdt resource: <name> must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}")
    dispatch = (args.dispatch or "").strip()
    if not dispatch:
        sys.exit("prdt resource: --dispatch <id> is required for up/down — the PO's [ctx].dispatch_id "
                  "(contracts §Dispatch: never per session); ls/register-stop need none")
    if not RE_DISPATCH_ID.match(dispatch):
        sys.exit("prdt resource: --dispatch must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}")

    if action == "up":
        project = _resource_project_slug(find_project_root())
        since = now_iso()
        # No `stop_cmd` on the marker (T-680 S5) — this dict is bookkeeping
        # only, never a value anything later trusts as an executable source.
        marker = {"resource": name, "dispatch": dispatch, "project": project, "since": since}
        line = _resource_product(find_project_root())
        if line:
            marker["product"] = line
        d = _resource_marker_dir(name)
        d.mkdir(parents=True, exist_ok=True)
        p = d / f"{dispatch}.json"
        atomic_write_text(p, json.dumps(marker, indent=2, sort_keys=True) + "\n")
        held = len(_resource_markers(name))
        proj_out = safe_label(project) if project else "-"
        prod_out = f" product={safe_label(line)}" if line else ""
        # Purely informational — a fresh registry read at THIS moment, printed
        # and never persisted; `down` re-resolves independently at its own time.
        stop_out = "registered" if _resource_registered_stop_cmd(name) else "none"
        print(f"up: {safe_label(name)} marker={safe_label(dispatch)} project={proj_out}{prod_out} since={since} "
              f"held={held} stop={stop_out}")
        return

    if action == "down":
        with _resource_lock(name):
            p = _resource_marker_dir(name) / f"{dispatch}.json"
            removed = p.exists()
            if removed:
                try:
                    p.unlink()
                except OSError:
                    removed = False
            left = len(_resource_markers(name))
            failed_now = _resource_failed_stops()
            had_failed = name in failed_now
            stop_note = ""
            exit_code = 0
            # Fires when THIS call's own unlink brought the count to zero, or
            # (S4 retry path) the count is already zero and an earlier failed
            # stop for this name is still unresolved — either way this is the
            # dispatch on the hook for it right now. Never while another
            # marker still holds the resource.
            if left == 0 and (removed or had_failed):
                stop_cmd = _resource_registered_stop_cmd(name)  # resolved NOW, never cached (S5)
                if stop_cmd:
                    ok, detail = _run_resource_stop_cmd(stop_cmd)
                    if ok:
                        stop_note = f" stop=ok ({safe_label(stop_cmd, limit=120, ellipsis=True)})"
                        if had_failed:
                            _resource_clear_failed_stop(name)
                    else:
                        stop_note = (f" stop=FAILED ({safe_label(stop_cmd, limit=120, ellipsis=True)}): "
                                      f"{safe_label(detail, limit=200, ellipsis=True)}")
                        exit_code = 1
                        _resource_write_failed_stop(name, dispatch, stop_cmd, detail)
                else:
                    stop_note = (f" stop=none-registered — registering one takes the user's own instruction, never a guess: "
                                  f"`prdt resource register-stop {safe_label(name)} <command>`")
            print(f"down: {safe_label(name)} marker={safe_label(dispatch)} "
                  f"removed={'true' if removed else 'false'} left: {left}{stop_note}")
        if exit_code:
            sys.exit(exit_code)
        return


# ── resident machine resources — report only, never act (T-592) ─────────────
#
# T-591 puts the stop duty on the persona that booted a resource (the QA
# playbooks that boot the `cua` VM). This is the second line of defense for
# what that duty misses — a resource still up after its dispatch returned, a
# round that ended mid-verification, a dead agent that never reached its own
# cleanup. It only REPORTS: no function below signals a process, stops a VM,
# touches a container, or quits an application — provable by grep on this
# section alone (no `stop`/`kill`/`shutdown`/`quit`/`rm` verb reaches a
# subprocess call here; the one shutdown STRING that exists is quoted into a
# warning LINE for a person to run, never executed).
#
# Ownership decides whether a line carries a repair command (the user's own
# constraint, 2026-09-08, quoted in T-591/T-592) — and, as of T-591's
# §재설계 (2026-09-15), ownership is read from the SAME resource markers the
# `prdt resource` CLI above writes (`_resource_owner`), not from a fixed
# VM-vs-Docker split: a marker for the name means an agent dispatch started
# it, no marker means it was already there. A repair command is only ever
# offered on TOP of that — this machine has one known stop procedure, for
# `cua` (`machine:fact--qa-cua-vm`), so `KNOWN_REPAIR_COMMANDS` below stays a
# small lookup, not a kind branch: a prdt-owned Docker stack still gets no
# command, because there genuinely isn't one this doctor check can hand out
# (which compose file, which service — T-591's forbidden-actions list never
# lets it touch one), while a hypothetical prdt-owned VM under a different
# name would get none either, for the same reason: the lookup, not the kind.
#
# `lume ls` (incl. `--format json`) carries no boot timestamp — measured on
# this machine (T-592). So "resident hours" for a VM is tracked by doctor
# itself: a first-seen marker under the tooling-owned `~/.prdt/run/` (no
# persona writes there by hand; this is the CLI persisting its own runtime
# state, the same class as the call-governor's turn counters — contracts
# §Fixed paths, no new carve-out needed, the clause already names the
# directory). A VM that stops and later restarts gets a fresh first-seen —
# correct, its resident age really did reset. Docker containers carry their
# own `CreatedAt`, so no marker is needed there.

RESIDENT_HOURS_WARN = 24.0      # under a day resident is not yet "forgotten" territory
LOAD_AVG_WARN = 10.0            # this machine's own measured stall point (fact--cli-pty-testing.md:
                                 # "load avg 10 이상에서 vitest 기본 15s 를 깬다") reused as the
                                 # "worth a look now" line — not a vitest-specific number
CUA_STOP_CMD = 'lume ssh cua "echo lume | sudo -S shutdown -h now"'  # `lume stop` exits 130 here (measured)
KNOWN_REPAIR_COMMANDS = {"cua": CUA_STOP_CMD}  # name → the one stop command doctor can hand out on this machine


def _resident_vm_state_path():
    return prdt_home() / "run" / "resident-vm-since.json"


def _lume_running_vm_names():
    """Read-only `lume ls --format json`. Absent binary, non-zero exit, or
    unparsable output → None ("could not look"), never an empty list standing
    in for "nothing running" — those are different facts."""
    exe = shutil.which("lume")
    if not exe:
        return None
    try:
        r = subprocess.run([exe, "ls", "--format", "json"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    try:
        rows = json.loads(r.stdout or "[]")
    except ValueError:
        return None
    if not isinstance(rows, list):
        return None
    return [row.get("name") for row in rows
            if isinstance(row, dict) and row.get("status") == "running" and row.get("name")]


def _lume_resident_resources(now):
    names = _lume_running_vm_names()
    if names is None:
        return None
    state_path = _resident_vm_state_path()
    state = read_json(state_path)
    state = state if isinstance(state, dict) else {}
    new_state = {}
    resources = []
    for name in names:
        try:
            first_seen = datetime.fromisoformat(state[name]) if name in state else None
        except (ValueError, TypeError):
            first_seen = None
        if first_seen is None:
            first_seen = now
        new_state[name] = first_seen.isoformat()
        hours = (now - first_seen).total_seconds() / 3600
        owner = _resource_owner(name)
        resources.append({
            "kind": "vm", "name": safe_label(name), "owner": owner,
            "resident_hours": hours, "detail": None,
            "repair_cmd": KNOWN_REPAIR_COMMANDS.get(name) if owner == "prdt" else None,
        })
    if new_state != state:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(state_path, json.dumps(new_state, indent=2, sort_keys=True))
    return resources


_DOCKER_CREATED_RE = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) ([+-]\d{4})")


def _parse_docker_created(raw):
    """`docker ps`'s CreatedAt looks like `2026-09-14 15:18:17 +0900 KST` — the
    trailing zone NAME is not part of the offset and is left unmatched."""
    m = _DOCKER_CREATED_RE.match((raw or "").strip())
    if not m:
        return None
    try:
        return datetime.strptime(f"{m.group(1)} {m.group(2)}", "%Y-%m-%d %H:%M:%S %z")
    except ValueError:
        return None


def _docker_resident_resources(now):
    """Read-only `docker ps` — RUNNING containers only, never `-a` (which would
    also name stopped ones as if resident). Grouped by the compose project
    label so a 10+-container stack reports as ONE line; an unlabeled
    container groups under its own name. Ownership is marker-based like the
    VM check (`_resource_owner`), never a fixed "always user" default — this
    check still never STOPS a Docker resource either way (T-591's
    forbidden-actions list), it only reports who is on the hook for it."""
    exe = shutil.which("docker")
    if not exe:
        return None
    try:
        r = subprocess.run(
            [exe, "ps", "--format", '{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.CreatedAt}}'],
            capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    stacks = {}
    for line in (r.stdout or "").splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        cname, project, created_raw = parts
        project = project.strip() or cname.strip()
        created = _parse_docker_created(created_raw)
        if created is None:
            continue
        entry = stacks.setdefault(project, {"count": 0, "earliest": created})
        entry["count"] += 1
        if created < entry["earliest"]:
            entry["earliest"] = created
    resources = []
    for project, info in stacks.items():
        hours = (now - info["earliest"]).total_seconds() / 3600
        owner = _resource_owner(project)
        resources.append({
            "kind": "docker-stack", "name": safe_label(project), "owner": owner,
            "resident_hours": hours,
            "repair_cmd": KNOWN_REPAIR_COMMANDS.get(project) if owner == "prdt" else None,
            "detail": f"{info['count']} container(s)",
        })
    return resources


def _uptime_load_1m():
    exe = shutil.which("uptime")
    if not exe:
        return None
    try:
        r = subprocess.run([exe], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"load averages?:\s*([\d.]+)", r.stdout or "")
    return float(m.group(1)) if m else None


def _memory_pressure_free_pct():
    """`memory_pressure`'s own free-PERCENTAGE line — never `vm_stat` free
    PAGES, which undercounts reclaimable `inactive` memory as unavailable
    (measured wrong on this machine, T-591/T-592 §실측 기준선). Context only —
    it never gates the warning threshold (resident hours + load do)."""
    exe = shutil.which("memory_pressure")
    if not exe:
        return None
    try:
        r = subprocess.run([exe], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"free percentage:\s*(\d+)%", r.stdout or "")
    return int(m.group(1)) if m else None


def resident_resource_lines(resources, load_1m, mem_free_pct=None):
    """Pure — takes already-gathered machine state, returns warning lines. Kept
    apart from the gathering functions above so the threshold logic is
    testable against a machine-state fixture without a real `lume` / `docker`
    / `uptime` on the test machine (T-592 acceptance)."""
    if load_1m is None or load_1m < LOAD_AVG_WARN:
        return []
    mem_note = f" · available memory {mem_free_pct}% (memory_pressure)" if mem_free_pct is not None else ""
    lines = []
    for res in resources:
        if res["resident_hours"] < RESIDENT_HOURS_WARN:
            continue
        detail = f" ({res['detail']})" if res.get("detail") else ""
        base = (f"machine: {res['kind']} '{res['name']}'{detail} resident "
                f"{res['resident_hours']:.1f}h while host load is {load_1m:.1f} "
                f"(≥{LOAD_AVG_WARN:.0f}){mem_note}")
        if res["owner"] == "prdt":
            # prdt-owned (a marker exists) does not guarantee a KNOWN repair
            # command — that lookup is a separate, machine-specific fact
            # (today only `cua`), not implied by ownership.
            if res.get("repair_cmd"):
                lines.append(f"{base} — prdt-owned, stop if this dispatch's job is done: `{res['repair_cmd']}`")
            else:
                lines.append(f"{base} — prdt-owned, report only, no known repair command for this resource")
        else:
            lines.append(f"{base} — user-owned, report only, no stop command offered")
    return lines


def resident_machine_resource_warnings():
    """Report-only doctor check (T-592). Skipped (not a clean pass) when
    neither `lume` nor `docker` is on PATH — the check could not look, which
    is different from looking and finding nothing resident."""
    lume_ok = shutil.which("lume") is not None
    docker_ok = shutil.which("docker") is not None
    if not lume_ok and not docker_ok:
        return Skipped("no `lume` or `docker` on PATH — could not look at resident VM/container state")
    now = datetime.now(timezone.utc)
    resources = []
    if lume_ok:
        vm = _lume_resident_resources(now)
        if vm is not None:
            resources += vm
    if docker_ok:
        dk = _docker_resident_resources(now)
        if dk is not None:
            resources += dk
    return resident_resource_lines(resources, _uptime_load_1m(), _memory_pressure_free_pct())


# ── T-1620: iPhone line — is `iph` installed, does a connected iPhone meet iOS 27+ ──
# Read-only probe: `iph devices` (listing, ~10 ms, exit 0 even with no device) and, only when a
# device qualifies, `iph apps` (a non-input listing) to see a stale daemon. Never `iph read`
# (captures the front app), never `iph doctor` (can hang 120 s, sends a touch), never an input command.
IPH_INSTALL_CMD = "curl -fsSL https://raw.githubusercontent.com/HyunSeob/iphone-cli/main/install.sh | sh"
IPH_MIN_IOS = 27
IPH_HAND_STEPS = "plug the iPhone in over USB, tap Trust on it, turn on Developer Mode (Settings > Privacy & Security)"


def _iph_exe():
    exe = shutil.which("iph")
    if exe:
        return exe
    cand = Path.home() / ".local" / "bin" / "iph"   # the installer's default folder, maybe not on PATH
    return str(cand) if cand.is_file() and os.access(cand, os.X_OK) else None


def _iph_json(exe, args):
    """(parsed dict or None, raw text). Never raises; a hang is cut at 10 s."""
    try:
        r = subprocess.run([exe, *args], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None, ""
    text = (r.stdout or "") + (r.stderr or "")
    try:
        obj = json.loads(r.stdout or "")
    except ValueError:
        return None, text
    return (obj if isinstance(obj, dict) else None), text


def _iph_device_missing(d):
    """The one missing condition of a listed device, or None when it qualifies."""
    m = re.match(r"(\d+)", str(d.get("ios_version") or ""))
    if not m or int(m.group(1)) < IPH_MIN_IOS:
        return "iOS < 27"
    state = str(d.get("state") or "").lower()
    if d.get("paired") is False or "not_paired" in state:
        return "not paired/trusted"
    if "developer" in state:
        return "Developer Mode off"
    if "lock" in state:
        return "locked"
    if d.get("ready") is False or (state and state != "ready"):
        return f"not ready ({safe_label(state or 'unknown')})"
    return None


def iphone_probe():
    """The machine record: {iph_installed, devices:[{model, ios_version, missing}], verdict, stale}.
    `verdict`: qualifying | iph not installed | no device | <missing condition> | stale daemon | unreadable."""
    exe = _iph_exe()
    if not exe:
        return {"iph_installed": False, "devices": [], "verdict": "iph not installed", "stale": False}
    obj, _t = _iph_json(exe, ["devices"])
    if obj is None or not isinstance(obj.get("devices"), list):
        return {"iph_installed": True, "devices": [], "verdict": "unreadable", "stale": False}
    devs = [{"model": safe_label(str(d.get("model") or "?")),
             "ios_version": safe_label(str(d.get("ios_version") or "?")),
             "missing": _iph_device_missing(d)} for d in obj["devices"] if isinstance(d, dict)]
    rec = {"iph_installed": True, "devices": devs, "stale": False}
    if not devs:
        rec["verdict"] = "no device"
    elif any(d["missing"] is None for d in devs):
        aobj, atext = _iph_json(exe, ["apps"])
        if aobj is None or aobj.get("ok") is False or "ServiceNotFound" in atext:
            rec["stale"] = True
            rec["verdict"] = "stale daemon"
        else:
            rec["verdict"] = "qualifying"
    else:
        rec["verdict"] = devs[0]["missing"]
    return rec


def iphone_doctor_line(rec):
    v = rec.get("verdict")
    devs = rec.get("devices") or []
    ok = "; ".join(f"{d['model']} · iOS {d['ios_version']}" for d in devs if d.get("missing") is None)
    if v == "qualifying":
        return f"iPhone: qualifying — {ok}"
    if v == "iph not installed":
        return f"iPhone: iph not installed — install: {IPH_INSTALL_CMD} ; then by hand: {IPH_HAND_STEPS}"
    if v == "no device":
        return f"iPhone: no device — by hand: {IPH_HAND_STEPS}"
    if v == "stale daemon":
        return f"iPhone: {ok} listed but iph services fail (ServiceNotFound) — run `iph stop` once"
    if v == "unreadable":
        return "iPhone: could not read `iph devices` — iph installed, listing failed"
    d0 = devs[0] if devs else {}
    who = f"{d0.get('model', '?')} · iOS {d0.get('ios_version', '?')}"
    hand = {"iOS < 27": "iph needs iOS 27+; update the iPhone by hand",
            "not paired/trusted": "by hand: plug in over USB, unlock, tap Trust on the iPhone",
            "Developer Mode off": "by hand: Settings > Privacy & Security > Developer Mode, turn on and restart the iPhone",
            "locked": "by hand: unlock the iPhone"}.get(v, "by hand: check the iPhone's screen")
    return f"iPhone: {v} — {who} — {hand}"


def project_has_ios_target(root):
    """True when the project holds an iOS app target: an `ios/` folder (a Flutter project's included)
    or an `*.xcodeproj`, at the project root, its code root, or one folder below either."""
    try:
        bases = {Path(root)}
        try:
            bases.add(Path(code_root(root)))
        except Exception:
            pass
        skip = {"node_modules", ".git", "tracks", "Pods", "build"}
        for b in list(bases):
            if not b.is_dir():
                continue
            for d in [b] + [c for c in sorted(b.iterdir()) if c.is_dir() and c.name not in skip and not c.name.startswith(".")]:
                if (d / "ios").is_dir() or any(d.glob("*.xcodeproj")):
                    return True
    except OSError:
        return False
    return False


def iphone_machine_line(root=None):
    """Probe, write the per-machine record under tooling-owned run/, return the doctor line —
    or None when it is irrelevant: iph not installed AND the project has no iOS app target."""
    rec = iphone_probe()
    if not rec.get("iph_installed") and not (root is not None and project_has_ios_target(root)):
        return None
    rec["checked_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    try:
        home = prdt_home()
        (home / "run").mkdir(parents=True, exist_ok=True)   # state_write walks below its root, never creates it
        state_write(home, home / "run" / "iphone.json", json.dumps(rec, indent=2, ensure_ascii=False) + "\n")
    except Exception:
        pass   # the record is a convenience; the line is the answer
    return iphone_doctor_line(rec)


def resource_stop_failure_warnings():
    """T-680 S4: a stop that failed must not vanish with the marker that
    triggered it — this reads the same `resource-stop-failures.json`
    `prdt resource down` writes on a failed run and clears on a later
    success (`_resource_write_failed_stop`/`_resource_clear_failed_stop`),
    so it can never drift from what `ls` itself reports for the same name.
    FAMILY_DE, same posture as "resident machine resources" just above: a
    resource sitting here IS T-591's booting-persona-stops-it-self duty
    having been attempted and not yet completed."""
    failures = _resource_failed_stops()
    warns = []
    for name in sorted(failures):
        rec = failures[name]
        if not isinstance(rec, dict):
            continue
        detail = safe_label(rec.get("detail") or "", limit=150, ellipsis=True)
        since = safe_label(rec.get("since") or "?")
        warns.append(f"resource stop: {safe_label(name)} FAILED to stop (since {since}): {detail} — "
                     f"retry with `prdt resource down {safe_label(name)} --dispatch <id>` once fixed")
    return warns


# ── kill (T-1460, T-1718 B'): the one pattern cleanup a worker may run ──

def resource_kill_pattern(d, dispatch):
    """`<dir>/` — the pattern `prdt resource kill` matches — or None when <dir> is not absolute or, closed with
    `/`, holds no `/<dispatch>/` component (a shared path, another dispatch, an id prefix, an empty variable)."""
    if not isinstance(d, str) or not d.startswith("/") or not RE_DISPATCH_ID.match(dispatch or ""):
        return None
    pat = os.path.normpath(d).rstrip("/") + "/"
    return pat if pat.find(f"/{dispatch}/") > 0 else None   # > 0: `$S/<id>` with S empty is `/<id>`


def _resource_ps():
    """{pid: (ppid, command line)} of every process."""
    out = subprocess.run(["ps", "-axww", "-o", "pid=,ppid=,command="], capture_output=True, text=True,
                         timeout=10).stdout
    procs = {}
    for line in out.splitlines():
        f = line.split(None, 2)
        if len(f) >= 2 and f[0].isdigit() and f[1].isdigit():
            procs[int(f[0])] = (int(f[1]), f[2] if len(f) > 2 else "")
    return procs


def resource_kill_targets(pats, procs, me):
    """PIDs whose command line holds one of `pats`, minus `me`'s own ancestry (the calling shell holds the same
    path on its command line) and pid ≤ 1."""
    mine, p = set(), me
    while p and p not in mine:
        mine.add(p)
        p = procs.get(p, (0, ""))[0]
    return sorted(pid for pid, (_pp, cl) in procs.items()
                  if pid > 1 and pid not in mine and any(x in cl for x in pats))


def resource_kill_patterns(pat):
    """`pat`, its realpath, and each one's /tmp ↔ /private/tmp spelling (macOS links /tmp to /private/tmp: a
    process started through either spelling holds that one on its command line)."""
    out = set()
    for p in (pat, os.path.realpath(pat.rstrip("/")) + "/"):
        out.add(p)
        if p.startswith("/private/tmp/"):
            out.add(p[len("/private"):])
        elif p.startswith("/tmp/"):
            out.add("/private" + p)
    return sorted(out)


def resource_kill(rest, dispatch):
    """`prdt resource kill <dir> --dispatch <id>`: SIGTERM every process whose command line holds `<dir>/`."""
    import signal
    m = load_messages()
    rest = list(rest or [])
    if len(rest) != 1:
        sys.exit(msg(m, "resource.kill.usage"))
    pat = resource_kill_pattern(rest[0], (dispatch or "").strip())
    if pat is None:
        sys.exit(msg(m, "resource.kill.refused"))
    pats = resource_kill_patterns(pat)
    killed = []
    for pid in resource_kill_targets(pats, _resource_ps(), os.getpid()):
        try:
            os.kill(pid, signal.SIGTERM)
            killed.append(pid)
        except ProcessLookupError:
            pass
        except PermissionError:
            print(msg(m, "resource.kill.not_permitted", pid=pid))
    print(msg(m, "resource.kill.done", n=len(killed), pattern=safe_label(pat, limit=1024),
              pids=(": " + " ".join(map(str, killed))) if killed else ""))
