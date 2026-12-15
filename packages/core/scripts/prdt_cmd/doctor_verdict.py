# prdt CLI part `doctor_verdict` (T-1585): doctor: check roster · declared family · verdict line (T-560) · stage signals
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("doctor_verdict")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: check roster · declared family · verdict line (T-560) ─────────────
#
# v1.8's acceptance bar is a single number — `prdt doctor` judges "0
# discipline↔execution mismatches" — and until this slice the tool could not
# produce it. `cmd_doctor` printed a flat warning list and a total; the split
# into families was done by a PO reading 27 lines. So the bar itself stood in
# the failure class this round exists to close (T-500 · T-507 · T-519 · T-521 ·
# T-532 were each an instance): a 0 that cannot tell "found nothing" from
# "nobody looked".
#
# Three properties, and where each lives:
#
#  1. Membership is DECLARED, never inferred. Every check is registered in the
#     roster inside `cmd_doctor` with a family constant, and nothing here ever
#     reads the TEXT a check emits. Post-hoc regex over printed warnings was
#     ruled out by name in the ticket, with cause: T-525 and T-566/R4 each
#     measured a check that silently misfiled itself the moment a message was
#     reworded. A registration whose family is not in `DOCTOR_FAMILIES` is
#     reported — `unclassified=` on the verdict line plus a line naming the
#     check — never quietly filed under neither family. That is what makes the
#     next person to add a check without declaring one find out.
#  2. "The check ran" and "the check found nothing" are different facts. A
#     check returns `Skipped` when a precondition is absent (no install mirror,
#     no repo checkout nearby, an explicit dev env override), and a skipped
#     check is counted apart from the violations — its blindness can never be
#     spent as evidence of health. This is the entire reason the ticket exists.
#  3. `no-evidence` is the third state of the verdict, not a standing warning.
#     T-564 was right that a check which looked and established nothing must
#     not be silent (that silence was byte-identical to a correct clean read).
#     But as a ⚠ line it charged every correctly-behaving local-merge repo a
#     permanent no-action warning, and T-523 priced that: a no-action warning
#     that shows on every run stops being read even when it is right. The
#     verdict line already had to separate "ran" from "could not look", so
#     `no-evidence` is literally the third state of a distinction that had to
#     exist anyway — it moves there rather than becoming a fourth concept. The
#     `pr` case is NOT affected: real evidence that this repo promotes through
#     a PR stays a warning, because it is execution information a person must
#     read in the minutes before promoting.

FAMILY_DE = "discipline↔execution"
FAMILY_PROJECT = "project"
DOCTOR_FAMILIES = (FAMILY_DE, FAMILY_PROJECT)


class Skipped:
    """What a check returns when it could not LOOK — a precondition it does not
    own was absent. Distinct from `[]`, which asserts the check looked and found
    nothing; conflating the two is the defect this whole slice removes."""
    __slots__ = ("reason",)

    def __init__(self, reason):
        self.reason = reason


class Attested:
    """What a check returns when it could not look itself, but a PERSON did, and
    the record of that reading is pinned to the exact state now in force (T-581).
    Not `[]`: that asserts prdt looked and found nothing, which it did not. Not
    `Skipped`: the question is answered, only not by prdt. It does not hold the
    verdict at `not-established`, but the verdict line counts it apart
    (`attested=N`) and prints it as `human record ·`, so "we verified" and "a
    person told us" never collapse into one number."""
    __slots__ = ("note",)

    def __init__(self, note):
        self.note = note


class NoEvidence:
    """What a check returns when it looked with every signal available to it and
    established neither a violation nor the absence of one. Not a defect and not
    an instruction — the reader is simply told the question stayed open."""
    __slots__ = ("note",)

    def __init__(self, note):
        self.note = note


class Advisory:
    """What a check returns when it RAN and established something real and
    worth a ⚠ line — a person reads it in the minutes before doing something —
    but the fact itself is not a discipline↔execution MISMATCH (T-572 ②).

    `git promotion path`'s `pr` case is the motivating example: T-506 changed
    the discipline text to say "promote by the path `prdt doctor` names for
    THIS repo", so a repo that promotes through a PR is the discipline and the
    execution AGREEING, not diverging — the family's question ("did discipline
    and execution disagree?") is answered "no" here, even though the line is
    real, current, and needs reading before a promote. Counted in `ran` (the
    check looked and found something), never in `violations` (nothing here
    contradicts the discipline text) — the printed ⚠ line is unchanged either
    way, since doctor has exactly one severity and this is still a finding
    worth surfacing, just not one that moves the family's mismatch count."""
    __slots__ = ("lines",)

    def __init__(self, lines):
        self.lines = list(lines)


def doctor_record(name, family, result):
    """One registered check's outcome in the shape the verdict reads. `family`
    is carried through verbatim — including a bad value, so the verdict can
    report it rather than this layer quietly guessing a home for it.

    `violations` is stored explicitly (T-572) rather than always being
    `len(warnings)`: an `Advisory` result prints its lines exactly like any
    other `ran` warning but contributes 0 to the family's mismatch count. A
    record built without the key (the verdict-line unit test constructs raw
    dicts by hand) defaults to the old behavior via `.get` in
    `doctor_verdict_lines`, so that contract is untouched."""
    if isinstance(result, Skipped):
        return {"name": name, "family": family, "state": "skipped",
                "reason": result.reason, "warnings": []}
    if isinstance(result, NoEvidence):
        return {"name": name, "family": family, "state": "no-evidence",
                "reason": result.note, "warnings": []}
    if isinstance(result, Attested):
        return {"name": name, "family": family, "state": "attested",
                "reason": result.note, "warnings": []}
    if isinstance(result, Advisory):
        return {"name": name, "family": family, "state": "ran", "reason": None,
                "warnings": list(result.lines), "violations": 0}
    warnings = list(result)
    return {"name": name, "family": family, "state": "ran", "reason": None,
            "warnings": warnings, "violations": len(warnings)}


def doctor_verdict_lines(records):
    """The acceptance bar, computed by the tool from what the checks declared.

    Pure on purpose: it takes records and returns lines, so the three states it
    distinguishes can be tested without staging a machine that happens to
    produce each one. The bracketed tail is the machine-readable half — counts
    and a verdict token from a fixed vocabulary — and is the part tests pin.
    The prose ahead of it is for the reader and is free to be rewritten."""
    fam = [r for r in records if r.get("family") == FAMILY_DE]
    # Not filed under FAMILY_PROJECT either: an undeclared check might belong to
    # this family, and assuming it does not is the silent misfiling the ticket
    # forbids. So it is counted nowhere and reported everywhere.
    unclassified = [r for r in records if r.get("family") not in DOCTOR_FAMILIES]
    ran = [r for r in fam if r["state"] == "ran"]
    skipped = [r for r in fam if r["state"] == "skipped"]
    unseen = [r for r in fam if r["state"] == "no-evidence"]
    # T-581: answered by a human record pinned to the live state. Counted apart
    # from `ran` so the tail never says prdt verified what a person told it.
    attested = [r for r in fam if r["state"] == "attested"]
    # `.get("violations", …)` — not every `ran` record carries the key (the
    # membership unit test below builds raw dicts by hand), so a record
    # without it falls back to the pre-T-572 rule (every warning is a
    # violation). Only `Advisory` (T-572 ②) stores an explicit 0.
    violations = sum(r.get("violations", len(r["warnings"])) for r in ran)

    if violations:
        verdict = "violations"
        # T-921: the count line names what it counted — the checks holding a mismatch,
        # in roster order, each once (the `mismatch · <name>` lines below carry the subjects).
        named = []
        for r in ran:
            if r.get("violations", len(r["warnings"])) and r["name"] not in named:
                named.append(r["name"])
        head = f"{violations} mismatch(es) across {len(ran)} check(s) that ran: {', '.join(named)}"
    elif skipped or unseen or unclassified:
        verdict = "not-established"
        head = (f"0 mismatches among the {len(ran)} check(s) that ran — not a clean bill: "
                f"{len(skipped) + len(unseen)} of {len(fam)} could not establish an answer")
    else:
        verdict = "clean"
        # T-581 QA P4: "all N check(s) ran" beside a tail reading `ran=N-1` is
        # this line contradicting itself, and its entire purpose is that its
        # numbers do not lie. An attested check was ANSWERED, not run — so the
        # head says answered, and the two ways of answering are named with the
        # same numbers the tail carries.
        if attested:
            head = (f"0 mismatches, all {len(fam)} check(s) answered — {len(ran)} by prdt's own "
                    f"inspection, {len(attested)} by a human record")
        else:
            head = f"0 mismatches, all {len(fam)} check(s) ran"

    lines = [f"doctor: {FAMILY_DE} — {head} "
             f"[verdict={verdict} violations={violations} ran={len(ran)} "
             f"attested={len(attested)} skipped={len(skipped)} no-evidence={len(unseen)} "
             f"unclassified={len(unclassified)}]"]
    # Every detail line stays on the `doctor:` channel rather than becoming a
    # ⚠ finding. doctor has exactly two line kinds and one severity — a `⚠`
    # finding and doctor's own report — and two fixtures assert that invariant
    # directly. These lines are report, not findings: nothing here is a defect
    # anyone can repair, which is the whole reason no-evidence moved off the
    # warning list in the first place.
    #
    # `one_line` on every reason (T-581 QA P1): most of these strings are ours,
    # but some quote a person's record or a field name out of a tracked config
    # file, and one embedded newline would turn a report line into two — the
    # second free to look like any line doctor prints. The refusals upstream are
    # the fix; this is the render-time floor under all of them, and the one
    # place that covers a reason path added later without one.
    # T-941: `violations=N` is only actionable when each of the N is named — the
    # check and the subject (its own warning line). An Advisory stores an explicit
    # 0 and is not listed (it prints as ⚠ and was never counted).
    for r in ran:
        if r.get("violations", len(r["warnings"])):
            for w in r["warnings"]:
                # The subject is the warning minus its own `<tag>: ` lead — the
                # ⚠ line above already carries the tag, and repeating it would
                # make one finding match two lines for anything that greps it.
                subject = re.sub(r"^[A-Za-z][\w .+/-]{0,40}: ", "", one_line(w), count=1)
                lines.append(f"doctor:    mismatch · {r['name']} — {subject[:160]}")
    for r in attested:
        lines.append(f"doctor:    human record · {r['name']}: {one_line(r['reason'])}")
    for r in skipped:
        lines.append(f"doctor:    could not look · {r['name']}: {one_line(r['reason'])}")
    for r in unseen:
        lines.append(f"doctor:    no evidence · {r['name']}: {one_line(r['reason'])}")
    for r in unclassified:
        lines.append(f"doctor:    unclassified · {r['name']}: registered with family "
                     f"{r.get('family')!r}, which is not one of {' / '.join(DOCTOR_FAMILIES)} — "
                     "its result is counted in NO family; declare one where the check is "
                     "registered in cmd_doctor")
    return lines


def _malformed_version_label(v):
    """T-1082 — a po-state `version` that is set but not a version id, as a safe
    one-line label; None when absent/empty (nothing to name) or well-formed."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if is_version_path_id(v.strip() if isinstance(v, str) else v):
        return None
    return safe_label(str(v))


def po_state_warnings(st, root=None):
    """`.prdt/po-state.json` is the state the harness actually runs on, against
    the shape the discipline declares — a discipline↔execution check by
    construction, which is why the ticket names `state:` in the family."""
    if st is None:
        return ["state: .prdt/po-state.json missing or invalid JSON"]
    warns = []
    extra = set(st) - PO_STATE_KEYS - PO_STATE_OPTIONAL_KEYS
    missing = PO_STATE_KEYS - set(st)
    if extra:
        warns.append(f"state: unexpected keys {sorted(extra)} (shape is 4 fields)")
    if missing:
        warns.append(f"state: missing keys {sorted(missing)}")
    if st.get("stage") not in STAGES:
        warns.append(f"state: stage '{st.get('stage')}' not in {'/'.join(STAGES)}")
    bad_v = _malformed_version_label(st.get("version"))
    if bad_v is not None:
        warns.append(f"state: version '{bad_v}' is not a version id (v<N>[.<m>[.<p>]] or backlog)")
    ct = st.get("current_task")
    multi = bool(root) and project_declares_lines(root)
    if ct is not None and (not isinstance(ct, dict) or not {"ticket_id", "slug", "assignee", "line", "product"} >= set(ct)):
        # Single-product projects keep the pre-T-960 text byte-for-byte.
        warns.append("state: current_task must be null or {ticket_id, slug, assignee, product?}" if multi
                     else "state: current_task must be null or {ticket_id, slug, assignee}")
    declared = set(project_line_names(root)) if root else None
    pk = _products_key(st)
    lines = st.get(pk)
    if pk in st and not isinstance(lines, dict):
        warns.append("state: products must be an object {<product>: {stage, version, checks?}}")
    for name, ent in (lines.items() if isinstance(lines, dict) else []):
        lab = safe_label(str(name))
        if not isinstance(ent, dict):
            warns.append(f"state: products.{lab} must be {{stage, version, checks?}}")
            continue
        if ent.get("stage") not in STAGES:
            warns.append(f"state: products.{lab}.stage '{safe_label(str(ent.get('stage')))}' not in {'/'.join(STAGES)}")
        bad_v = _malformed_version_label(ent.get("version"))
        if bad_v is not None:
            warns.append(f"state: products.{lab}.version '{bad_v}' is not a version id "
                         f"(v<N>[.<m>[.<p>]] or backlog)")
        if declared is not None and name not in declared:
            warns.append(f"state: products.{lab} is not a product declared in .prdt/config.json `products`")
        if set(ent) - {"stage", "version", "checks"}:
            warns.append(f"state: products.{lab} has unexpected keys {sorted(set(ent) - {'stage', 'version', 'checks'})}")
    return warns


def ticket_graph_warnings(root, tickets):
    """Deps that point nowhere or at dropped work, plus the two staleness
    clocks. One function because the emission order interleaves them per
    ticket, and that order is what the fixtures read."""
    ids = set(tickets)
    warns = []
    for t in tickets.values():
        for d in t["deps"]:
            if d not in ids:
                warns.append(f"ticket: {t['id']} deps on missing {d}")
            elif tickets[d]["status"] == "dropped":
                warns.append(f"ticket: {t['id']} deps on dropped {d}")
        if t["status"] == "open":
            age = days_since(t["created"]) if t["created"] else None
            body = (root / t["path"]).read_text(encoding="utf-8").lower()
            if "blocked" in body and age is not None and age > BLOCKED_STALE_DAYS:
                warns.append(f"ticket: {t['id']} open+blocked for {age}d")
            if t["version"] == "backlog" and age is not None and age > BACKLOG_STALE_DAYS:
                warns.append(f"ticket: backlog {t['id']} untouched {age}d")
    return warns


def stage_signal_warnings(st, tickets, lines=(), root=None):
    """Stage-completion signal, plus the build-entry signal (T-430). Both are
    project-progress observations, not discipline↔execution mismatches.
    `lines` = the added release lines, each judged on its own stage/version.
    `root` (T-1205): where the build-stage gate is read from (`lanes_for`)."""
    if not st:
        return []
    warns = []
    for ln in lines:
        lstage, lver, _ = line_state(st, ln)
        warns += _stage_signal_one(lstage, lver, tickets, root, ln)
    # line_state validates (T-1082 QA): a raw version could forge a doctor line.
    return _stage_signal_one(st.get("stage"), line_state(st)[1], tickets, root, None) + warns


def _build_entry_date(root, line, version):
    """T-1205: the day of the stage write to build for `version` (YYYY-MM-DD), or None.
    Source: the meta repo's history of `.prdt/po-state.json` — po-state itself keeps no
    history, and the meta auto-save snapshot is the one record of stage writes today.
    Newest-first over the commits touching po-state: the oldest commit of the newest
    unbroken run reading (build, `version`) for this line; its committer date is the
    write's day or later (a snapshot lands at or after the write). The newest snapshot
    not reading (build, `version`) → None (the write is not recorded yet).
    T-1210: the committer date is read in LOCAL time (`format-local`) — ticket `created`
    days are local, and a UTC-dated commit read as written lands a day early."""
    if root is None or not (meta_git_dir(root) / "HEAD").exists():
        return None
    budget = _readme_git_timeout_s()
    try:
        r = _meta_git(root, ["log", "--date=format-local:%Y-%m-%d", "--format=%H%x00%cd",
                             "--", ".prdt/po-state.json"], timeout=budget)
    except subprocess.TimeoutExpired:
        raise  # T-1667: not "not recorded" — `_build_gate_met` names it
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    entry = None
    for row in r.stdout.splitlines():
        sha, _, date_iso = row.partition("\x00")
        if not sha or len(date_iso) < 10:
            break
        try:
            s = _meta_git(root, ["show", f"{sha}:.prdt/po-state.json"], timeout=budget)
            hist = json.loads(s.stdout) if s.returncode == 0 else None
        except subprocess.TimeoutExpired:
            raise
        except (OSError, subprocess.SubprocessError, ValueError):
            hist = None
        stage, ver, _ = line_state(hist, line)
        if stage != "build" or ver != version:
            break
        entry = date_iso[:10]
    return entry


def _gate_day(lanes):
    """T-1544 (T-1467 I2, design §1): the gate-met day over bundle-record lanes — the latest
    `gate_closed`; `?` when any of them has none (a done bundle record without `closed:`)."""
    days = [ln.get("gate_closed") for ln in lanes]
    return "?" if not days or not all(days) else max(days)


def _build_gate_met(root, line, ver_tickets, version):
    """T-1205: (met, note, date) — the build gate as `build-entry` §Gate met reads it.
    T-1544: `date` = the version's gate-met day when met and the gate lanes are bundle records
    (`_gate_day`); None otherwise — table lanes or no gate line give no date (design §5).
    Gate line present → every 합격선 lane finished (the one lane computation, `lanes_for`).
    No gate line → the build-entry slice all done/dropped: the version's tickets created
    on or before the stage write to build (`_build_entry_date`); tickets created later
    are 자투리 and never hold the signal back. No record of that write (or no ticket
    created by then) → every ticket of the version, and `note` says so when that
    holds the signal back. A lane-read failure → not met, `note` names it (never
    read as "no gate")."""
    gate = []
    if root is not None:
        try:
            gate = [ln for ln in lanes_for(root, line) if not ln.get("besteffort")]
        except Exception as e:
            return False, (f"stage: {version} lane read failed ({type(e).__name__}: "
                           f"{safe_label(str(e))}) — build gate unknown, Ship-entry signal not judged"), None
    if gate:
        # T-1214 (C2): a 합격선 lane with no gate ticket can never finish — name it.
        # A lane record (T-1359) is its own gate ticket, so only table lanes reach this.
        unlinked = [safe_label(str(ln.get("record_name") or ln["name"])) for ln in gate if not ln.get("linked")]   # T-1608: the PRD row's own name
        note = (f"stage: {version} 합격선 lane {', '.join(unlinked)} not linked (no gate path, or no "
                f"{version} ticket names it) — Ship-entry signal not raised until it links") if unlinked else None
        met = all(ln["finished"] for ln in gate)
        date = _gate_day(gate) if met and all("gate_closed" in ln for ln in gate) else None
        return met, note, date
    try:
        entry = _build_entry_date(root, line, version)
    except subprocess.TimeoutExpired:
        # T-1667: a timeout is not "no record of the stage write" — name it.
        met = not any(t["status"] == "open" for t in ver_tickets)
        return met, (f"stage: {version} build-entry slice unreadable (meta `git log` did not answer within "
                     f"{_readme_git_timeout_s():g} s — the machine is busy) — Ship-entry signal reads every "
                     f"{version} ticket; re-run prdt doctor later"), None
    if entry:
        # T-1210: a `created` that is not YYYY-MM-DD cannot be compared as a day — it
        # counts inside the slice (errs toward a later signal) and doctor names it.
        unreadable = sorted(t["id"] for t in ver_tickets
                            if not TICKET_CREATED_DATE_RE.match(str(t.get("created") or "")))
        slice_ = [t for t in ver_tickets if t["id"] in unreadable or str(t["created"]) <= entry]
        note = (f"stage: {version} build-entry slice counts {', '.join(safe_label(i) for i in unreadable)} "
                f"inside (created not YYYY-MM-DD) — fix created to judge the slice") if unreadable else None
        if slice_:
            return not any(t["status"] == "open" for t in slice_), note, None
        why = f"no {version} ticket created by the build write ({entry})"
    else:
        why = "no meta-git record of the stage write to build"
    met = not any(t["status"] == "open" for t in ver_tickets)
    return met, (None if met else f"stage: {version} build-entry slice unreadable ({why}) — "
                 f"Ship-entry signal reads every {version} ticket"), None


def ship_ended_by(recorded, deployed):
    """T-1618: True when `deployed` (a DEPLOY.md `deployed.version`) ends the ship of `recorded` (po-state's
    bare version): the same `v<N>.<m>` — the version itself or a patch of it (the in-ship patch loop). A
    recorded patch version (x.y.z) follows its own flow → False."""
    if not (isinstance(recorded, str) and isinstance(deployed, str)
            and VERSION_ID_RE.fullmatch(recorded) and VERSION_ID_RE.fullmatch(deployed)):
        return False
    rp, dp = recorded[1:].split("."), deployed[1:].split(".")
    if len(rp) > 2:
        return False
    return [int(x) for x in (rp + ["0"])[:2]] == [int(x) for x in (dp + ["0"])[:2]]


def _ship_deployed(root, version, line):
    """T-1618: the product's DEPLOY.md `deployed.version` when it ends the ship of `version`, else None."""
    if root is None or not version:
        return None
    try:
        dep = deployed_record_version(product_docs_dir(root, line_product(root, line)) / "DEPLOY.md")
    except OSError:
        return None
    return dep if ship_ended_by(split_line_id(version)[1], dep) else None


def _stage_signal_one(stage, version, tickets, root=None, line=None):
    warns = []
    next_stage = {"build": "Ship", "ship": "Retro"}.get(stage)
    # T-1618: a recorded deploy (written after live-verify passes) ends ship, open tickets or not.
    dep = _ship_deployed(root, version, line) if stage == "ship" else None
    if dep:
        warns.append(f"stage: {version} deployed ({safe_label(dep)}) at stage=ship — ship over, consider Retro entry")
        next_stage = None
    if next_stage and version:
        # T-1514: the `lane: 자투리` record stays open until close and is no work — never holds a signal back
        ver_tickets = [t for t in tickets.values() if t["version"] == version and not is_jatturi_record(t)
                       and not is_lane_record(t)]
        if stage == "build":
            if ver_tickets:
                met, note, date = _build_gate_met(root, line, ver_tickets, version)
                if met:
                    warns.append(f"stage: {version} gate met{' ' + safe_label(date) if date else ''} at stage=build — "
                                 f"consider {next_stage} entry")
                if note:
                    warns.append(note)
        elif ver_tickets and not any(t["status"] == "open" for t in ver_tickets):
            warns.append(f"stage: {version} has no open tickets at stage={stage} — "
                         f"consider {next_stage} entry")
    # build-entry signal (T-430): stage=build but the version's ticket dir has
    # 0 open+done tickets yet → scope likely wasn't sliced on Build entry.
    if stage == "build" and version:
        ver_tickets = [t for t in tickets.values() if t["version"] == version and not is_jatturi_record(t)
                       and not is_lane_record(t)]
        if not any(t["status"] in ("open", "done") for t in ver_tickets):
            warns.append(f"stage: {version} has 0 open+done tickets at stage=build — "
                         f"consider build-entry scope slicing")
    return warns


def ticket_cycle_warnings(tickets):
    seen, stack = set(), set()

    def dfs(i):
        if i in stack:
            return True
        if i in seen or i not in tickets:
            return False
        seen.add(i); stack.add(i)
        hit = any(dfs(d) for d in tickets[i]["deps"])
        stack.discard(i)
        return hit

    cyc = [i for i in tickets if dfs(i)]
    return [f"ticket: dependency cycle involving {cyc[0]}"] if cyc else []
