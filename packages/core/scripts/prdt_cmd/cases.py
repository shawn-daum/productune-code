# prdt CLI part `cases` (T-1517 slice 1): the case ledger — each guarded line of discipline · hook · override ·
# prompt text linked to the cases that test it — and the run list a wording diff yields (`prdt cases plan`).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("cases")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).
#
# Spec: docs/productune/artifacts/v1.17/discipline-as-code-design.md §사례 장부 형식 (meta repo).
# Ledger = `docs/<product>/cases/ledger.md` (shared prompts: `docs/_shared/cases/ledger.md`): one markdown table,
# 7 columns; one folder per case `docs/<product>/cases/<id>/` (request.txt · grading.md · fixture/ · answers/ ·
# runs/). The ledger is the source; the run list is derived from it here. `last` is the runner's to write — this
# slice only reads it (no runner yet).

CASES_COLS = ("id", "guards", "moment", "request", "grading", "runner", "last")
CASES_LEDGER_NAME = "ledger.md"
CASES_GUARD_RE = re.compile(r"`(?P<path>[^`]+)`\s*「(?P<quote>[^」]{1,60})」")
CASES_LAST_RE = re.compile(r"^before (?P<kb>\d+)/(?P<nb>\d+) · after (?P<ka>\d+)/(?P<na>\d+) · (?P<date>\d{4}-\d{2}-\d{2}) · (?P<commit>\S+)$")
# Run counts per the design (option B): changed-line case 3 per arm · impact case 1 on the new text (the old text's
# verdict is its `last`; none recorded → 1 on the old text too) · reduced arm 3 per changed-line case.
CASES_N_CHANGED, CASES_N_IMPACT, CASES_N_REDUCED = 3, 1, 3
# Cost rates, design §실측 (T-1431 re-observations): one opus session with every hook $0.33 ~ $0.91; 9 sessions
# took 10 min at 3 concurrent. Sessions only — a product-script runner is not priced.
CASES_SESSION_USD = (0.33, 0.91)
CASES_MIN_PER_SESSION = 10 / 9
# Where a file's text arrives in the model input, from its place in the discipline layout. A MAPPING TABLE, not a
# computation: the harness-engineering arrival map (`.claude/skills/harness-engineering/arrival-map.py`) is a
# project-skill script with no importable entry, so it cannot be called from here. Hook scripts are not in this
# table: their moments come from the hook roster (`cases_hook_moments`). File grain: every line of a file arrives
# at all of that file's moments (over-counts impact cases for a hook that prints at several events, never fewer).
_CASES_PERSONA = r"(po|designer|developer|qa)"
_CASES_PATH_MOMENTS = (
    (re.compile(r"(?:^|/)discipline/moments/([\w-]+)\.md$"), "moment:{}"),
    (re.compile(r"(?:^|/)discipline/" + _CASES_PERSONA + r"/habit\.md$"), "session-start:{}"),
    (re.compile(r"(?:^|/)discipline/" + _CASES_PERSONA + r"/playbooks/_index\.md$"), "session-start:{}"),
    (re.compile(r"(?:^|/)discipline/(?:po|designer|developer|qa)/playbooks/([a-z][\w-]*)\.md$"), "playbook:{}"),
    (re.compile(r"(?:^|/)(?:discipline/)?(?:contracts|doctrine)\.md$"), "session-start:*"),
    (re.compile(r"(?:^|/)overrides/" + _CASES_PERSONA + r"\.md$"), "session-start:{}"),
    (re.compile(r"(?:^|/)agents/prdt-" + _CASES_PERSONA + r"\.md$"), "session-start:{}"),
)
_CASES_HOOK_RE = re.compile(r"(?:^|/)hooks/([\w.-]+\.sh)$")
# hook events → the moment vocabulary; an event absent here (MessageDisplay: on screen only) reaches no model input
_CASES_EVENT_MOMENT = {"SessionStart": "session-start:*", "SubagentStart": "session-start:*", "Stop": "Stop",
                       "UserPromptSubmit": "UserPromptSubmit", "SubagentStop": "SubagentStop"}
_CASES_TOOL_EVENTS = ("PreToolUse", "PostToolUse", "PostToolBatch")


class CasesError(Exception):
    """A refusal with a catalogue key and its fields."""

    def __init__(self, key, **kw):
        super().__init__(key)
        self.key, self.kw = key, kw


# ── ledger read ──

def cases_ledger_paths(root):
    """Every ledger that exists: each product's, then the shared one (legacy layout: `docs/cases/`)."""
    root = Path(root)
    prods = project_products(root)
    dirs = ([root / "docs" / p / "cases" for p in prods] + [shared_docs_dir(root) / "cases"]) if prods \
        else [root / "docs" / "cases"]
    return [d / CASES_LEDGER_NAME for d in dict.fromkeys(dirs) if (d / CASES_LEDGER_NAME).is_file()]


def _cases_split_row(line):
    """Cells of one `| a | b |` line; `\\|` stays a literal pipe."""
    s = line.strip()
    s = s[1:] if s.startswith("|") else s
    s = s[:-1] if s.endswith("|") and not s.endswith("\\|") else s
    return [c.replace("\x00", "|").strip() for c in s.replace("\\|", "\x00").split("|")]


def cases_parse_ledger(text):
    """[row dict] of the ledger table (the first table whose header starts `| id |`). A malformed row is refused
    (CasesError naming the row): a wrong cell count (an unescaped `|` shifts every later column), an empty or
    duplicate id, a guard quote over 60 chars, or a `|` row left below a blank line (it would be dropped)."""
    lines = (text or "").splitlines()
    start = next((i for i, ln in enumerate(lines)
                  if ln.lstrip().startswith("|") and _cases_split_row(ln)[:1] == ["id"]), None)
    rows, seen, end = [], set(), (start + 2 if start is not None else 0)
    for i, ln in enumerate(lines[end:], end + 1):
        if not ln.lstrip().startswith("|"):
            break
        cells = _cases_split_row(ln)
        cid = cells[0] if cells else ""
        if len(cells) != len(CASES_COLS):
            raise CasesError("cases.error.row_cells", line=i, id=cid or "(empty)", got=len(cells), want=len(CASES_COLS))
        if not cid:
            raise CasesError("cases.error.row_empty_id", line=i)
        if cid in seen:
            raise CasesError("cases.error.row_dup_id", line=i, id=cid)
        seen.add(cid)
        long_q = next((q for q in re.findall(r"「([^」]*)」", cells[1]) if len(q) > 60), None)
        if long_q is not None:
            raise CasesError("cases.error.row_long_quote", line=i, id=cid, n=len(long_q))
        rows.append(dict(zip(CASES_COLS, cells)))
        end = i
    orphan = next(((j, l) for j, l in enumerate(lines[end:], end + 1) if l.strip()), None) if start is not None else None
    if orphan and orphan[1].lstrip().startswith("|"):
        raise CasesError("cases.error.row_orphan", line=orphan[0], id=(_cases_split_row(orphan[1]) or [""])[0] or "(empty)")
    return rows


def cases_parse_guards(cell):
    """[(path, quote)] of a `guards` cell (one or more `` `path` 「quote」 `` items)."""
    return [(m.group("path"), m.group("quote")) for m in CASES_GUARD_RE.finditer(cell or "")]


def _cases_norm_moment(m):
    return re.sub(r"^session-start:prdt-", "session-start:", m.strip().strip("`").strip())


def cases_parse_moments(cell):
    return {m for m in (_cases_norm_moment(x) for x in (cell or "").split("·")) if m}


def cases_parse_last(cell):
    m = CASES_LAST_RE.match((cell or "").strip())
    return m.groupdict() if m else None


# ── arrival moments ──

def cases_hook_moments(registrations):
    """{hook basename: {moment}} from the hook roster's registrations ({event, matcher?, hooks[]} — the shape of
    `scripts/hook-manifest.json`). A tool event's matcher splits on `|`; no matcher = every tool (`<Event>:*`)."""
    out = {}
    for reg in registrations or []:
        if not isinstance(reg, dict):
            continue
        ev, matcher = reg.get("event"), reg.get("matcher")
        if ev in _CASES_TOOL_EVENTS:
            moments = {f"{ev}:{t}" for t in (matcher.split("|") if matcher else ["*"]) if t}
        elif ev in _CASES_EVENT_MOMENT:
            moments = {_CASES_EVENT_MOMENT[ev]}
        else:
            continue
        for h in reg.get("hooks") or []:
            if isinstance(h, str):
                out.setdefault(h, set()).update(moments)
    return out


def cases_hook_registrations(repo):
    """The hook roster to read arrival moments from: the diffed repo's own `packages/core/scripts/hook-manifest.json`,
    else the one beside this script, else the registrations installed in `~/.claude/settings.json`. [] when none."""
    for p in (Path(repo) / "packages" / "core" / "scripts" / "hook-manifest.json",
              Path(__file__).resolve().parent / "hook-manifest.json"):
        regs = (read_json(p) or {}).get("registrations") if p.is_file() else None
        if isinstance(regs, list):
            return regs
    hooks = (read_json(Path.home() / ".claude" / "settings.json") or {}).get("hooks")
    regs = []
    for ev, groups in (hooks.items() if isinstance(hooks, dict) else []):
        for g in groups if isinstance(groups, list) else []:
            if not isinstance(g, dict) or not isinstance(g.get("hooks"), list):
                continue
            names = [m.group(1) for h in g["hooks"] if isinstance(h, dict)
                     for m in [re.search(r"([\w.-]+\.sh)\b", str(h.get("command", "")))] if m]
            regs.append({"event": ev, "matcher": g.get("matcher"), "hooks": names})
    return regs


def cases_hook_sources(repo):
    """The places `cases_hook_registrations` looks, for a warning when they yield nothing."""
    return [str(Path(repo) / "packages" / "core" / "scripts" / "hook-manifest.json"),
            str(Path(__file__).resolve().parent / "hook-manifest.json"), str(Path.home() / ".claude" / "settings.json")]


def cases_roster_warning(regs, changes, repo, mt):
    """A warning line when the roster is empty yet a hook file is in the diff (else None)."""
    if regs or not any(_CASES_HOOK_RE.search(p) for p in changes):
        return None
    return msg(mt, "cases.warn.no_hook_roster", sources=", ".join(cases_hook_sources(repo)))


def cases_path_moments(path, hook_moments):
    """Moments a file's text arrives at: the layout table, or the hook roster for a hook script ({} = neither)."""
    out = set()
    for rx, fmt in _CASES_PATH_MOMENTS:
        m = rx.search(path)
        if m:
            out.add(fmt.format(*m.groups()))
    m = _CASES_HOOK_RE.search(path)
    if m:
        out |= set(hook_moments.get(m.group(1), ()))
    return out


def _cases_moments_meet(a, b):
    for x in a:
        for y in b:
            xk, _, xv = x.partition(":")
            yk, _, yv = y.partition(":")
            if x == y or (xk == yk and "*" in (xv, yv)):
                return True
    return False


# ── run list: changed text → cases ──

def cases_guard_names(guard_path, changed_path):
    """A guard path names the changed file: equal, or its trailing path components (`scripts/hooks/x.sh`
    names `packages/core/scripts/hooks/x.sh`)."""
    g, c = guard_path.strip("/"), changed_path.strip("/")
    return c == g or c.endswith("/" + g)


_CASES_HUNK_RE = re.compile(r"^@@ -\d+(?:,(?P<o>\d+))? \+\d+(?:,(?P<n>\d+))? @@")


def cases_diff_changes(diff_text):
    """{path: [added and removed line texts]} of a unified diff; a deleted file keys on its old path. Hunk bodies
    are consumed by their header counts, so a removed line that reads `--- …` is never taken for a file header."""
    out, old, cur, left_o, left_n = {}, None, None, 0, 0
    for ln in (diff_text or "").splitlines():
        if left_o > 0 or left_n > 0:
            tag = ln[:1]
            if tag == "-":
                left_o -= 1
            elif tag == "+":
                left_n -= 1
            elif tag == "\\":
                continue
            else:
                left_o, left_n = left_o - 1, left_n - 1
            if tag in ("+", "-") and cur is not None:
                out[cur].append(ln[1:])
            continue
        if ln.startswith("--- "):
            old = ln[4:].split("\t")[0].strip()
        elif ln.startswith("+++ "):
            new = ln[4:].split("\t")[0].strip()
            p = new if new != "/dev/null" else old
            cur = re.sub(r"^[ab]/", "", p) if p and p != "/dev/null" else None
            if cur is not None:
                out.setdefault(cur, [])
        else:
            m = _CASES_HUNK_RE.match(ln)
            if m:
                left_o, left_n = int(m.group("o") or 1), int(m.group("n") or 1)
    return out


def cases_plan(rows, changes, read_new, hook_moments):
    """The run list for `changes` = {changed path: [changed line texts]}.
    changed: a guard names a changed file and its quote sits in a changed line → each arm 3 times, plus the reduced
    arm 3 times. impact: any other case whose `moment` meets a moment a changed file arrives at (the layout table /
    hook roster, plus the moments of every case guarding that file) → once on the new text, the old text's verdict
    taken from `last` (none → once on the old text too). stale: a guard on a changed file whose quote is not in the
    new text (`read_new(path)` → text, None = file gone)."""
    changed, arrive, stale, ambiguous = [], set(), [], []
    for path, lines in changes.items():
        arrive |= cases_path_moments(path, hook_moments)
        new_text = None
        for r in rows:
            gs = [g for g in cases_parse_guards(r.get("guards")) if cases_guard_names(g[0], path)]
            if not gs:
                continue
            arrive |= cases_parse_moments(r.get("moment"))
            if any(q in ln for _, q in gs for ln in lines) and r["id"] not in changed:
                changed.append(r["id"])
            if new_text is None:
                new_text = read_new(path)
            stale += [{"id": r["id"], "path": g, "quote": q, "file": path}
                      for g, q in gs if new_text is None or q not in new_text]
            if new_text is None:
                new_text = ""          # read once per file; gone stays gone
            for g, q in gs:
                n = sum(1 for ln in new_text.splitlines() if q in ln)
                if n > 1:              # the quote cannot tell which line a case guards: deleting one stays unnoticed
                    ambiguous.append({"id": r["id"], "path": g, "quote": q, "file": path, "lines": n})
    impact = [r["id"] for r in rows
              if r["id"] not in changed and _cases_moments_meet(cases_parse_moments(r.get("moment")), arrive)]
    by = {r["id"]: r for r in rows}
    runner = lambda cid: by[cid].get("runner") or "session"
    runs = []
    for cid in changed:
        runs += [{"id": cid, "arm": "as-is", "n": CASES_N_CHANGED, "runner": runner(cid)},
                 {"id": cid, "arm": "to-be", "n": CASES_N_CHANGED, "runner": runner(cid)}]
    for cid in impact:
        runs.append({"id": cid, "arm": "to-be", "n": CASES_N_IMPACT, "runner": runner(cid)})
        if not cases_parse_last(by[cid].get("last")):
            runs.append({"id": cid, "arm": "as-is", "n": CASES_N_IMPACT, "runner": runner(cid)})
    runs += [{"id": cid, "arm": "reduced", "n": CASES_N_REDUCED, "runner": runner(cid)} for cid in changed]
    no_last = [cid for cid in impact if not cases_parse_last(by[cid].get("last"))]
    return {"changed": changed, "impact": impact, "impact_no_last": no_last, "reduced": list(changed), "runs": runs,
            "stale": stale, "ambiguous": ambiguous}


def cases_plan_view(plan):
    """The plan plus its counts: sessions (runner `session`) · script runs · cost · the evidence-line skeleton."""
    sessions = sum(r["n"] for r in plan["runs"] if r["runner"] == "session")
    lo, hi = CASES_SESSION_USD
    evidence = [f"- replay: {cid} · before <k>/{CASES_N_CHANGED} · after <k>/{CASES_N_CHANGED}" for cid in plan["changed"]]
    if plan["impact"]:
        evidence.append(f"- impact: {', '.join(plan['impact'])} · flipped <n>/{len(plan['impact'])}")
    return {**plan, "sessions": sessions, "script_runs": sum(r["n"] for r in plan["runs"] if r["runner"] != "session"),
            "cost": {"usd_lo": round(sessions * lo, 2), "usd_hi": round(sessions * hi, 2),
                     "minutes": math.ceil(round(sessions * CASES_MIN_PER_SESSION, 6))},
            "evidence": evidence}


# ── git ──

def _cases_git(repo, args):
    try:
        r = subprocess.run(["git", "-C", str(repo), *args], env=_scrubbed_git_env(), capture_output=True, text=True,
                           errors="replace", timeout=30, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        raise CasesError("cases.error.git", args=" ".join(args), err=e.__class__.__name__)
    if r.returncode != 0:
        raise CasesError("cases.error.git", args=" ".join(args), err=((r.stderr or "").strip().splitlines() or [""])[-1])
    return r.stdout


def cases_repo(root, explicit):
    """The repo a diff is read from: `--repo`, else the git work tree holding cwd, else the code root."""
    if explicit:
        return Path(explicit).resolve()
    try:
        return Path(_cases_git(Path.cwd(), ["rev-parse", "--show-toplevel"]).strip())
    except CasesError:
        return code_root(root)


def cases_changes_from(repo, rev, diff_file):
    """(changes, read_new) for a commit range `A..B` (new side = B), a single rev (rev vs the work tree), a diff
    file (`-` = stdin; new side = the work tree), or nothing (HEAD vs the work tree)."""
    if diff_file:
        try:
            text = sys.stdin.read() if diff_file == "-" else Path(diff_file).read_text(encoding="utf-8")
        except OSError:
            raise CasesError("cases.error.no_file", path=diff_file)
    else:
        text = _cases_git(repo, ["diff", "--no-renames", "--no-color", "--no-ext-diff", rev or "HEAD"])
    new_rev = re.split(r"\.\.\.?", rev, maxsplit=1)[1] if rev and ".." in rev and not diff_file else None

    def read_new(path):
        if new_rev is not None:
            try:
                return _cases_git(repo, ["show", f"{new_rev or 'HEAD'}:{path}"])
            except CasesError:
                return None
        try:
            return (Path(repo) / path).read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
    return cases_diff_changes(text), read_new


# ── command ──

def cmd_cases(args):
    """`prdt cases plan [REV | A..B] [--diff-file F|-] [--repo DIR] [--json]` (T-1517). Exit 1 on a stale guard."""
    mt = load_messages()
    say = lambda key, **kw: print(msg(mt, key, **kw))
    root = require_root()
    try:
        ledgers = cases_ledger_paths(root)
        if not ledgers:
            raise CasesError("cases.error.no_ledger", path=str(product_docs_dir(root, line_product(root)) / "cases" / CASES_LEDGER_NAME))
        repo = cases_repo(root, args.repo)
        changes, read_new = cases_changes_from(repo, args.rev, args.diff_file)
        regs = cases_hook_registrations(repo)
        hooks = cases_hook_moments(regs)
        warnings = [w for w in [cases_roster_warning(regs, changes, repo, mt)] if w]
        views = []
        for led in ledgers:
            v = cases_plan_view(cases_plan(cases_parse_ledger(led.read_text(encoding="utf-8")), changes, read_new, hooks))
            views.append({"ledger": os.path.relpath(led, root), **v})
    except CasesError as e:
        print(msg(mt, e.key, **e.kw), file=sys.stderr)
        sys.exit(2)
    stale = any(v["stale"] for v in views)
    if args.json:
        print(json.dumps({"repo": str(repo), "rev": args.rev, "warnings": warnings, "ledgers": views}, ensure_ascii=False, indent=1))
        sys.exit(1 if stale else 0)
    hit = [v for v in views if v["runs"] or v["stale"] or v["ambiguous"]]
    for w in warnings:
        print(w)
    if not hit and not warnings:
        say("cases.plan.none")
    for v in hit:
        if len(views) > 1:
            say("cases.plan.ledger", ledger=v["ledger"])
        for key, ids in (("cases.plan.changed", v["changed"]), ("cases.plan.impact", v["impact"]),
                         ("cases.plan.impact_no_last", v["impact_no_last"]), ("cases.plan.reduced", v["reduced"])):
            if ids:
                say(key, ids=", ".join(ids))
        for s in v["stale"]:
            say("cases.plan.stale", id=s["id"], path=s["path"], quote=s["quote"], file=s["file"])
        for a in v["ambiguous"]:
            say("cases.plan.ambiguous", id=a["id"], path=a["path"], quote=a["quote"], file=a["file"], n=a["lines"])
        if v["sessions"]:
            say("cases.plan.cost", sessions=v["sessions"], lo="%.2f" % v["cost"]["usd_lo"], hi="%.2f" % v["cost"]["usd_hi"],
                minutes=v["cost"]["minutes"], rlo="%.2f" % CASES_SESSION_USD[0], rhi="%.2f" % CASES_SESSION_USD[1])
        if v["script_runs"]:
            say("cases.plan.script_runs", n=v["script_runs"])
        for ln in v["evidence"]:
            print(ln)
    sys.exit(1 if stale else 0)
