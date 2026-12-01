# prdt CLI part `discipline_delivery` (T-1585): doctor: discipline delivery (T-577)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("discipline_delivery")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── discipline delivery (T-577) ───────────────────────────────────────────────
# The largest member of the discipline↔execution family, and until this slice
# invisible to it: the session-start hook's payload was 44,915 B in ONE hook
# output, the harness persisted anything over 10,000 chars and injected a 2 KB
# preview, so contracts.md and po/habit.md reached no persona on this machine
# while every line cap above read green. The hook now splits the set into
# parts (one registered hook command each) and owns the budget numbers; doctor
# does not re-implement the split — it asks the hook for its plan (`--plan`) and
# reports what the plan says: delivered bytes, parts needed, slots registered.
#
# T-580 — two sizes, and the budget applies to exactly one of them. `docs_bytes`
# is the documents (what the parts CARRY); `wire_bytes` is the sum of the rendered
# parts (what the hook commands EMIT — each part's additionalContext string, part
# header + delimiters + footer included, the string the harness measures against
# its 10,000-char persistence threshold). Until T-580 the summary printed the
# documents figure while `largest` was a rendered part, so the total sat ~1.4 KB
# per part under what shipped (measured qa: 26,296 B printed, 34,021 B emitted).
# The line now leads with the wire, names the documents figure beside it, and the
# gate compares every DELIVERED part against the limit the hook packed it under
# (`parts[].limit` — the budget, less the onboarding reserve on po part 1). The
# per-persona total has no threshold of its own: parts are separate commands, so
# the only cap on the total is the slot count, reported separately.
DISCIPLINE_PERSONAS = ("po", "designer", "developer", "qa")
_DELIVERY_PLANS = {}


def _session_start_hook_path():
    """The hook that is actually BOUND (install mirror) first, the repo copy next
    to this file as fallback — same preference order as `discipline_root()`."""
    for cand in (prdt_home() / "hooks" / "prdt-session-start.sh",
                 Path(__file__).resolve().parent / "hooks" / "prdt-session-start.sh"):
        if cand.is_file():
            return cand
    return None


def discipline_delivery_plan(droot, persona):
    """The hook's own split for `persona` over `droot`, as the JSON it prints for
    `--plan`; None when the hook is absent or its plan could not be read. Cached
    per (hook, root, persona) so the roster's three consumers cost one run each."""
    hook = _session_start_hook_path()
    if hook is None:
        return None
    key = (str(hook), str(droot), persona)
    if key not in _DELIVERY_PLANS:
        env = dict(os.environ)
        env["PRDT_HOME"] = str(prdt_home())
        env["PRDT_DISCIPLINE"] = str(droot)
        plan = None
        try:
            # stdin closed on purpose: a pre-T-577 mirror hook knows no `--plan`
            # and reads its event from stdin — inheriting the terminal would hang.
            r = subprocess.run(["bash", str(hook), "--plan", persona], capture_output=True,
                               text=True, env=env, timeout=60, stdin=subprocess.DEVNULL)
            if r.returncode == 0 and r.stdout.strip():
                out = json.loads(r.stdout)
                # an old hook answers with its payload envelope, not a plan
                plan = out if isinstance(out, dict) and "parts_needed" in out else {"legacy": True}
        except (OSError, ValueError, subprocess.TimeoutExpired):
            plan = None
        _DELIVERY_PLANS[key] = plan
    return _DELIVERY_PLANS[key]


def _plan_docs_bytes(plan):
    """Documents carried; `total_bytes` is the pre-T-580 name of the same sum."""
    return plan.get("docs_bytes", plan.get("total_bytes")) or 0


def _plan_wire_bytes(plan):
    """Bytes the slot commands emit for this persona: the plan's own figure, or the
    sum of its delivered parts for a bound hook that predates the key."""
    if plan.get("wire_bytes") is not None:
        return plan["wire_bytes"]
    return sum(p["bytes"] or 0 for p in plan.get("parts") or [])


def discipline_delivery_warnings(droot):
    """Violations: a persona's set needs more parts than there are registered
    slots (the tail never runs — part 1 says so in-session, doctor says so here),
    a single line is larger than a whole part (withheld from injection), or a
    delivered part is larger on the wire than the limit it was packed under (the
    harness would persist it and inject a 2 KB preview — the T-577 failure
    itself, so this is gated on the RENDERED size, never on the documents)."""
    if not droot:
        return Skipped("no discipline root — nothing is delivered to check")
    if _session_start_hook_path() is None:
        return Skipped("prdt-session-start.sh found in neither the install mirror nor the repo — "
                       "the delivery plan cannot be computed")
    warns = []
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if plan is None:
            # one line, not one per persona: the cause is the hook, not the persona
            # (the legacy branch below collapses the same way).
            if persona == DISCIPLINE_PERSONAS[0]:
                warns.append(f"discipline delivery: no plan could be read from the bound hook "
                             f"{_session_start_hook_path()} (`--plan` printed nothing for any persona) — a mirror "
                             f"hook that predates part delivery (T-577) answers exactly like this and still injects "
                             f"the whole set as ONE output the harness persists past 10,000 chars, so contracts and "
                             f"habit are NOT reaching sessions; re-run install.sh to resync the hooks")
            continue
        if plan.get("legacy"):
            if persona == DISCIPLINE_PERSONAS[0]:
                warns.append(f"discipline delivery: the bound hook {_session_start_hook_path()} predates part "
                             f"delivery (no `--plan`) — it still injects the whole set as ONE hook output, which "
                             f"the harness persists past 10,000 chars and replaces with a 2 KB preview: contracts "
                             f"and habit are NOT reaching sessions on this machine; re-run install.sh to resync the hooks")
            continue
        if not _plan_docs_bytes(plan):
            continue
        need, slots, budget = plan["parts_needed"], plan["slots"], plan["budget_bytes"]
        for p in plan.get("parts") or []:
            limit = p.get("limit", budget)
            if p.get("bytes") is not None and p["bytes"] > limit:
                warns.append(f"discipline delivery: prdt-{persona} part {p['n']}/{need} is {p['bytes']:,} B on the wire — "
                             f"over the {limit:,} B this slot may emit (budget {budget:,} B/part), so the harness "
                             f"persists it and the persona gets a 2 KB preview instead of that part; the hook's "
                             f"split did not converge — shorten the longest lines/sections it carries")
        if need > slots:
            lost = sorted({u["label"] for u in plan["undelivered"]})
            warns.append(f"discipline delivery: prdt-{persona} needs {need} parts of ≤{budget} B but only "
                         f"{slots} hook slot(s) exist — {', '.join(lost)} never reach the session "
                         f"(part 1 says so in-session); add slots (hook-manifest.json + a byte-identical "
                         f"prdt-session-start-p<k>.sh) and re-run install.sh")
        for o in plan.get("oversized") or []:
            warns.append(f"discipline delivery: {o['label']} line {o['line']} is {o['bytes']} B — larger than one "
                         f"{budget}-byte part, so it is withheld from injection with a notice; split that line")
    return warns


def discipline_delivery_headroom(droot):
    """Advisory: the set still fits, with at most one spare slot — the next fold
    into contracts/habit goes undelivered. Not a mismatch yet, worth reading."""
    if not droot or _session_start_hook_path() is None:
        return Skipped("delivery plan unavailable — see `discipline delivery`")
    lines = []
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if not plan or plan.get("legacy") or not _plan_docs_bytes(plan):
            continue
        need, slots = plan["parts_needed"], plan["slots"]
        if 0 <= slots - need <= 1:
            lines.append(f"discipline delivery: prdt-{persona} uses {need} of {slots} part slots — "
                         f"{'no' if slots == need else 'one'} spare part before growth in contracts.md / "
                         f"{persona}/habit.md stops being delivered")
    return Advisory(lines)


def discipline_delivery_summary(droot):
    """The one informational line doctor prints every run: delivered bytes per
    persona against the budget — what the acceptance of T-577 asks to be
    REPORTED, not only gated. Leads with the WIRE figure (T-580): the bytes the
    part commands emit, which is what `largest` is a member of and what the
    per-part budget applies to; the documents figure follows, labeled."""
    if not droot or _session_start_hook_path() is None:
        return None
    cells, budget, threshold, slots = [], None, None, None
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if not plan or plan.get("legacy") or not _plan_docs_bytes(plan):
            continue
        budget, threshold, slots = plan["budget_bytes"], plan["threshold_chars"], plan["slots"]
        biggest = max([p["bytes"] or 0 for p in plan["parts"]] + [0])
        cells.append(f"{persona} {_plan_wire_bytes(plan):,} B wire ({_plan_docs_bytes(plan):,} B docs) → "
                     f"{plan['parts_needed']} parts (largest {biggest:,} B)")
    if not cells:
        return None
    return (f"doctor: discipline delivery — {' · '.join(cells)} · budget ≤{budget:,} B/part, gated on the wire "
            f"(wire = the additionalContext each part command emits, part header + delimiters + footer included — "
            f"the string the harness persists over {threshold:,} chars; docs = the discipline files the parts carry; "
            f"measured Claude Code 2.1.260) · {slots} part slots (hook files)")
