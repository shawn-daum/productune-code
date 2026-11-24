# prdt CLI part `discipline_caps` (T-1585): doctor: discipline line · byte caps · menus (T-577/T-701)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("discipline_caps")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def discipline_line_caps(droot):
    """Line counts are an EDITORIAL guide since T-577 (bytes gate delivery, see
    `discipline_delivery_warnings`): reported as an Advisory, never a mismatch."""
    if not droot:
        return Skipped("no discipline root — see `discipline menus`")
    lines = []
    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.exists():
            if len(cand.read_text(encoding="utf-8").splitlines()) > CAPS["doctrine.md"]:
                lines.append(f"discipline: doctrine.md exceeds {CAPS['doctrine.md']} lines")
            break
    c = droot / "contracts.md"
    if c.exists() and len(c.read_text(encoding="utf-8").splitlines()) > CAPS["contracts.md"]:
        lines.append(f"discipline: contracts.md exceeds {CAPS['contracts.md']} lines")
    for persona in DISCIPLINE_PERSONAS:
        h = droot / persona / "habit.md"
        cap = CAPS["po_habit"] if persona == "po" else CAPS["worker_habit"]
        if h.exists() and len(h.read_text(encoding="utf-8").splitlines()) > cap:
            lines.append(f"discipline: {persona}/habit.md exceeds {cap} lines")
        pdir = droot / persona / "playbooks"
        if pdir.is_dir():
            for p in pdir.glob("*.md"):
                if p.name == "_index.md":
                    if len(p.read_text(encoding="utf-8").splitlines()) > CAPS["menu"]:
                        lines.append(f"discipline: {persona} menu exceeds {CAPS['menu']} lines")
                    continue
                if body_line_count(p) > CAPS["playbook_body"]:
                    lines.append(f"discipline: {persona}/playbooks/{p.name} body exceeds {CAPS['playbook_body']} lines")
    return Advisory(lines)


def discipline_byte_caps(droot):
    """T-701: the byte-budget counterpart to `discipline_line_caps` above — a
    GATE (a plain list, counted as violations), not an Advisory. T-472/T-577
    already found the exact hole this closes: folding growth into an existing
    line adds bytes with no line-count signal, so a line-only cap can watch a
    document nearly double (contracts.md 16,391 B → 21,072 B, T-700 §evidence)
    and report nothing. Each per-document budget lives at `CAPS['<key>_bytes']`
    next to its line cap, basis written at the constant; `persona_total_bytes`
    covers the sum a persona's session-start hook actually carries, checked the
    same way, basis also at the constant."""
    if not droot:
        return Skipped("no discipline root — see `discipline menus`")
    violations = []

    def over(path, budget_key, label):
        if not path.exists():
            return
        size = path.stat().st_size
        budget = CAPS[budget_key]
        if size > budget:
            violations.append(f"discipline: {label} is {size:,} B — over its {budget:,} B budget "
                               f"(CAPS['{budget_key}']) — curate down or split (T-701)")

    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.exists():
            over(cand, "doctrine_bytes", "doctrine.md")
            break
    over(droot / "contracts.md", "contracts_bytes", "contracts.md")
    for persona in DISCIPLINE_PERSONAS:
        key = "po_habit_bytes" if persona == "po" else "worker_habit_bytes"
        over(droot / persona / "habit.md", key, f"{persona}/habit.md")
        idx = droot / persona / "playbooks" / "_index.md"
        over(idx, "menu_bytes", f"{persona} menu ({persona}/playbooks/_index.md)")

    if _session_start_hook_path() is not None:
        totals = CAPS.get("persona_total_bytes") or {}
        for persona in DISCIPLINE_PERSONAS:
            plan = discipline_delivery_plan(droot, persona)
            if not plan or plan.get("legacy"):
                continue
            total = _plan_docs_bytes(plan)
            budget = totals.get(persona)
            if total and budget and total > budget:
                violations.append(f"discipline: {persona} session-start total is {total:,} B of documents — "
                                   f"over its {budget:,} B budget (CAPS['persona_total_bytes'][\"{persona}\"]) "
                                   f"— the sum this persona's hook actually carries (T-701)")
    return violations


def discipline_caps_warnings(droot):
    """Menu freshness on the discipline tree that is actually BOUND on this
    machine. No root at all is a violation, not a skip: nothing is binding any
    persona, which is the loudest discipline↔execution mismatch available.
    (Line caps moved to `discipline_line_caps` as an advisory — T-577.)"""
    if not droot:
        return ["discipline: no discipline root found (~/.prdt/discipline or repo)"]
    warns = []
    for persona in DISCIPLINE_PERSONAS:
        pdir = droot / persona / "playbooks"
        if pdir.is_dir():
            idx = pdir / "_index.md"
            if not idx.exists():
                warns.append(f"discipline: {persona} menu missing — run `prdt menus`")
            elif idx.read_text(encoding="utf-8") != menu_content(droot / persona):
                warns.append(f"discipline: {persona} menu stale vs frontmatter — run `prdt menus`")
    return warns
