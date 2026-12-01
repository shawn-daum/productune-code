# prdt CLI part `prd_form` (T-1585): doctor: P1 prd form · E4 prd_item edge (T-674 slice 2b)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("prd_form")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor: P1 (prd form) · E4 (prd_item edge) — T-674 slice 2b ───────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §2.4 · §2.7. Literals and
# grades: docs/tickets/v1.10/T-663.md Outcome "고정 리터럴" / "P1 넷째 줄이 내는
# 판정 — 등급표", byte-exact. T-663 landed the first application of all three
# forms in this project's own open `## v1.10` section (commit 2026-09-23); this
# slice adds the two checks that read it: P1 (`prd_form_warnings`) grades the
# open section's own shape, E4 (`prd_item_edge_warnings`) resolves every
# ticket's `prd_item:` against it. Both register FAMILY_PROJECT, same posture
# as E2-E6 above — a stray value here is project data a person fixes in the
# md, never prdt's own discipline diverging from its execution. Neither reads
# or writes an `edges` table in `.prdt/index.db`, and closed
# docs/prd/versions/*.md files are read ONLY to resolve `prd_item` keys (E4) —
# never graded (P1 is the open section's check alone; a closed section is an
# immutable record, no retroactive grading).

PRD_ASIS_HEADING = "### As-Is"
PRD_TOBE_HEADING = "### To-Be"
# The pair's previous strings (T-931/T-970). Closed sections keep them and are
# never graded; an OPEN section still carrying them gets a rename advisory.
PRD_ASIS_HEADING_OLD = "### 이 버전 직전 (as-is)"
PRD_TOBE_HEADING_OLD = "### 이 버전 직후 (to-be)"
PRD_REVERSED_HEADING = "### 이 버전이 뒤집은 것 (reversed)"
PRD_REVERSED_NONE_ROW = "- 없음"
# T-663 Outcome "개정 1 — 행 정규식의 slug 문자 집합" (2026-09-23), byte-exact
# (row grammar, line-start anchored). Supersedes the landing literal ("고정
# 리터럴" #2) — the separator class is `[.-]` (was `-`) so dotted decision
# slugs (e.g. `decision--v1.10-structure-round`) resolve; a leading/trailing/
# doubled dot still fails since the separator only sits between alnum runs.
PRD_REVERSED_ROW_RE = re.compile(
    r"^- (\[\[decision--[a-z0-9]+([.-][a-z0-9]+)*\]\]|T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+) — .+$")




def _prd_reversed_section_warnings(root, version, body, tickets):
    """P1's 3rd+4th outputs — the `### 이 버전이 뒤집은 것 (reversed)` heading,
    its row grammar, and every target row resolving. Grades exactly T-663
    Outcome's table (byte-exact literals above)."""
    warns = []
    heading_ln = next((ln for ln, line in body if line == PRD_REVERSED_HEADING), None)
    if heading_ln is None:
        near = next((line for _, line in body if line.startswith("### ")
                     and ("뒤집은" in line or "(reversed)" in line)), None)
        if near is None:
            warns.append(f'{version}: no "{PRD_REVERSED_HEADING}" — declare reversals or '
                         f'"{PRD_REVERSED_NONE_ROW}"')
        else:
            warns.append(f'{version}: reversed heading near-miss "{near}" — expected exact literal')
        return warns
    later_h3 = sorted(ln for ln, line in body if ln > heading_ln and line.startswith("### "))
    end_ln = later_h3[0] if later_h3 else None
    rows = [(ln, line) for ln, line in body
            if ln > heading_ln and (end_ln is None or ln < end_ln) and line.strip()]
    if not rows:
        warns.append(f'{version}: reversed section has no rows — add targets or '
                     f'"{PRD_REVERSED_NONE_ROW}"')
        return warns
    none_rows, target_rows, bad_rows = [], [], []
    for ln, line in rows:
        if line == PRD_REVERSED_NONE_ROW:
            none_rows.append(ln)
            continue
        m = PRD_REVERSED_ROW_RE.match(line)
        if m:
            target_rows.append((ln, m.group(1)))
        else:
            bad_rows.append((ln, line))
    for _ln, line in bad_rows:
        warns.append(f'{version}: reversed row without leading target key: "{line[:40]}"')
    if none_rows and (target_rows or len(none_rows) > 1):
        warns.append(f'{version}: "{PRD_REVERSED_NONE_ROW}" mixed with target rows')
    wiki_names = {pg["name"] for pg in scan_wiki(root)}
    for _ln, target in target_rows:
        resolved = (target[2:-2] in wiki_names) if target.startswith("[[") else target in tickets
        if not resolved:
            warns.append(f"{version}: reversed target {target} does not resolve")
    return warns


def prd_form_warnings(root, st, tickets):
    """P1 — the OPEN `## v` section's form, graded exactly as T-663 Outcome's
    table (docs/tickets/v1.10/T-663.md "P1 넷째 줄이 내는 판정", design linkage
    §2.4): ⓐ As-Is/To-Be pair present, the old Korean pair → rename (advisory — an undeclared PRD is not a
    violation, T-599's own posture) ⓑ every H4 in the section is item-address
    form (warning; a duplicate key is a violation) ⓒ the reversed heading +
    its row grammar, incl. the `- 없음` empty marker (mixed grades per the
    table) ⓓ every reversed row's target resolving (violation, same class E4
    uses). `prd_item` resolution across the WHOLE ticket set is the separate
    E4 check below — this one never reads a ticket file, only the ticket id
    map already built for the wiki-edge checks (E2's `tickets`), to answer
    "does this T-NNN target exist" the same way E2/E6 already do."""
    warns = []
    for line in [None] + project_line_names(root):
        version, body = _prd_open_section(root, st, line)
        if version is not None:
            warns += _prd_open_form_warnings(root, join_line_id(line, version), body, tickets)
    return warns


# T-1057 — the As-Is / To-Be sections may carry `#### <name> · <title>` MEANING
# GROUPS (T-1048); those H4s are not What items, so the item-address check skips
# them, and a mismatch between the two sides — which makes the viewer fall back
# silently to a flat table — is warned here instead. Mirrors `pairGroups` /
# `groupBody` in packages/viewer/lib/prd-reading.mjs.
PRD_PAIR_SECTION_RE = re.compile(r"^### (As-Is|To-Be)(\s|$)")


def _prd_pair_sections(body):
    """[(side, heading_line, [(line_no, line), ...])] for each `### As-Is` /
    `### To-Be` section of an open-section body — the lines after the heading up
    to the next `### ` / `## ` heading (viewer: `^(As-Is|To-Be)(\\s|$)`; the old
    Korean pair is not a group carrier)."""
    out = []
    cur = None
    for ln, line in body:
        if line.startswith("### ") or line.startswith("## "):
            cur = None
            m = PRD_PAIR_SECTION_RE.match(line)
            if m:
                cur = (m.group(1), ln, [])
                out.append(cur)
            continue
        if cur is not None:
            cur[2].append((ln, line))
    return [(side, ln, rng) for side, ln, rng in out]


def _prd_group_split(rng):
    """(loose_lines, [(heading_text, line_no, body_lines)]) of one pair section:
    loose = non-blank text before the first `#### `; groups = each H4 + its lines."""
    loose, groups = [], []
    for ln, line in rng:
        m = PRD_H4_RE.match(line)
        if m:
            groups.append((m.group(1).strip(), ln, []))
        elif groups:
            groups[-1][2].append(line)
        elif line.strip():
            loose.append(ln)
    return loose, groups


def _prd_group_body_ok(lines):
    """Viewer `groupBody`: an optional summary, then a `- ` list whose lines are
    only items or indented continuations. Returns the item count, None if not so."""
    first = next((i for i, l in enumerate(lines) if re.match(r"^[-*]\s+", l)), None)
    if first is None:
        return None
    n = 0
    for l in lines[first:]:
        if not l.strip():
            continue
        if re.match(r"^[-*]\s+", l):
            n += 1
        elif n and re.match(r"^\s+\S", l):
            continue
        else:
            return None
    return n


def _prd_group_parity_warnings(version, pair_ranges):
    """Warn when the As-Is / To-Be groups would not pair in the viewer. Silent
    when neither side has a group (a flat list is the legal plain form)."""
    sides = {side: rng for side, _, rng in pair_ranges}
    if "As-Is" not in sides or "To-Be" not in sides:
        return []
    (la, ga), (lb, gb) = _prd_group_split(sides["As-Is"]), _prd_group_split(sides["To-Be"])
    if not ga and not gb:
        return []
    pre = f"{version}: As-Is/To-Be groups"
    tail = " — the viewer falls back to a flat table"
    if bool(ga) != bool(gb):
        which = "As-Is" if ga else "To-Be"
        return [f"{pre}: only {which} is grouped (`#### <name> · <title>`){tail}"]
    warns = []
    for side, loose in (("As-Is", la), ("To-Be", lb)):
        if loose:
            warns.append(f"{pre}: loose text under {side} outside a group (line "
                         f"{loose[0]}); keep a summary line inside a group{tail}")
    ha, hb = [t for t, _, _ in ga], [t for t, _, _ in gb]
    if ha != hb:
        warns.append(f"{pre}: headings differ in text or order (As-Is: {ha}; To-Be: {hb}){tail}")
        return warns
    for (title, _, ba), (_, _, bb) in zip(ga, gb):
        na, nb = _prd_group_body_ok(ba), _prd_group_body_ok(bb)
        if na is None or nb is None:
            side = "As-Is" if na is None else "To-Be"
            warns.append(f"{pre}: group `{title}` in {side} is not a `- ` item list "
                         f"(an optional summary line, then items){tail}")
        elif na != nb:
            warns.append(f"{pre}: group `{title}` item counts differ (As-Is {na}, To-Be {nb}){tail}")
    return warns


def _prd_open_form_warnings(root, version, body, tickets):
    warns = []
    texts = {line for _, line in body}
    has_asis = PRD_ASIS_HEADING in texts or PRD_ASIS_HEADING_OLD in texts
    has_tobe = PRD_TOBE_HEADING in texts or PRD_TOBE_HEADING_OLD in texts
    if not (has_asis and has_tobe):
        warns.append(f'{version}: missing As-Is/To-Be pair ("{PRD_ASIS_HEADING}" / '
                     f'"{PRD_TOBE_HEADING}")')
    elif PRD_ASIS_HEADING_OLD in texts or PRD_TOBE_HEADING_OLD in texts:
        warns.append(f'{version}: old as-is/to-be headings ("{PRD_ASIS_HEADING_OLD}" / '
                     f'"{PRD_TOBE_HEADING_OLD}") — rename them to "{PRD_ASIS_HEADING}" / '
                     f'"{PRD_TOBE_HEADING}"')
    seen = {}
    pair_ranges = _prd_pair_sections(body)
    in_pair = {ln for _, _, rng in pair_ranges for ln, _ in rng}
    warns += _prd_group_parity_warnings(version, pair_ranges)
    for ln, key, content in _prd_h4_items([(n, t) for n, t in body if n not in in_pair]):
        if key is None:
            warns.append(f"{version}: heading `#### {content}` at line {ln} is not item-address "
                         f"form (`#### <key> — <label>`)")
        else:
            seen.setdefault(key, []).append(ln)
    for key, lns in sorted(seen.items()):
        if len(lns) > 1:
            warns.append(f"{version}: item key '{key}' duplicated at lines "
                         f"{', '.join(str(x) for x in lns)}")
    warns += _prd_reversed_section_warnings(root, version, body, tickets)
    return warns


def _prd_item_keys_for_version(root, st, version_str):
    """Item keys resolvable for one version id AS WRITTEN in a `prd_item:`
    value — the open section when it names the SAME round (po-state.json),
    else the closed `docs/prd/versions/<id>.md` record once that round has
    moved there (T-657). Resolve-only: a closed file's H4s are harvested
    (`_prd_h4_items` already skips any that are not item-address form) but
    never graded — P1 above is the open section's check alone. Empty set
    when neither is on disk yet (the version does not exist, or the round
    that owns it has not written its items yet)."""
    line, version_str = split_line_id(version_str)
    if line is not None and line not in project_line_names(root):
        return set()
    vkey = _version_id_canon(version_str)
    if vkey is None:
        return set()
    open_v, open_body = _prd_open_section(root, st, line)
    if open_v is not None and _version_id_canon(open_v) == vkey:
        return {k for _, k, _ in _prd_h4_items(open_body) if k}
    vdir = docs_path(root, "prd", line_product(root, line)) / "versions"
    if line is not None and docs_layout(root) != "product":
        vdir = vdir / line
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if not PRD_VERSION_FILE_RE.match(f.name) or _version_id_canon(f.stem) != vkey:
                continue
            try:
                text = f.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                return set()
            return {k for _, k, _ in _prd_h4_items(_md_structural_lines(text)) if k}
    return set()


def prd_item_edge_warnings(root, st, trows):
    """E4 — a ticket's `prd_item: <version>#<key>` resolves to an item key of
    that version (design linkage §2.4, T-663 §「항목 주소」). Malformed shape
    (no `#`, an unparseable version, or a key not `^[a-z0-9]+(-[a-z0-9]+)*$`)
    is a WARNING; a well-formed value that does not resolve is a VIOLATION —
    both severities are message-text only here (this check is FAMILY_PROJECT,
    same posture as every other edge-value check in this file: a stray value
    is project data, not a discipline↔execution mismatch). Reads frontmatter
    directly (`trows`' index-derived rows do not carry `prd_item` — same
    reason `ticket_relation_key_warnings` above re-parses per ticket)."""
    warns = []
    cache = {}
    for t in trows:
        fm, _ = parse_frontmatter(Path(root) / t["path"])
        raw = fm.get("prd_item")
        if not (isinstance(raw, str) and raw.strip()):
            continue
        raw = raw.strip()
        m = PRD_ITEM_RE.match(raw)
        m_line = split_line_id(m.group(1))[0] if m else None
        if not m or (m_line is not None and m_line not in project_line_names(root)):
            # T-1082: `foo/v1.2#k` with no declared line `foo` is a form error,
            # not an unresolved item of a version that cannot exist.
            warns.append(f"ticket: {t['id']} prd_item: '{raw}' is not `<version>#<key>` form")
            continue
        version_str, key = m.group(1), m.group(2)
        if version_str not in cache:
            cache[version_str] = _prd_item_keys_for_version(root, st, version_str)
        if key not in cache[version_str]:
            warns.append(f"ticket: {t['id']} prd_item: {raw} does not resolve to an item "
                         f"of {version_str}")
    return warns


def prd_item_coverage_notes(root, st, trows):
    """T-992 — one advisory line per open version: the share of its tickets
    without `prd_item` (`type: decision` tickets legitimately carry none and
    are left out of the count), and any single `feature` key holding more than
    half of those tickets. Silent when nothing to say. The lead is
    `prd_item coverage <version>:` — never a `<tag>: ` an existing warning
    channel already uses."""
    notes = []
    for line in [None] + project_line_names(root):
        vid = line_state(st, line)[1]
        if not (isinstance(vid, str) and vid.strip()):
            continue
        rows = [t for t in trows if t["version"] == vid and t["type"] != "decision"]
        if not rows:
            continue
        missing = 0
        for t in rows:
            fm, _ = parse_frontmatter(Path(root) / t["path"])
            raw = fm.get("prd_item")
            if not (isinstance(raw, str) and raw.strip()):
                missing += 1
        counts = {}
        for t in rows:
            if t.get("feature"):
                counts[t["feature"]] = counts.get(t["feature"], 0) + 1
        heavy = sorted((f, c) for f, c in counts.items() if c * 2 > len(rows))
        if not missing and not heavy:
            continue
        msg = (f"prd_item coverage {vid}: {missing}/{len(rows)} tickets without prd_item "
               f"({round(100 * missing / len(rows))}%)")
        for f, c in heavy:
            msg += f"; feature '{f}' holds {c}/{len(rows)} (more than half)"
        notes.append(msg)
    return notes
