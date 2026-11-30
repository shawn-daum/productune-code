# prdt CLI part `cases` (T-1517 slice 1): the case ledger — each guarded line of discipline · hook · override ·
# prompt text linked to the cases that test it — and the run list a wording diff yields (`prdt cases plan`).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("cases")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).
#
# Spec: docs/productune/artifacts/v1.17/discipline-as-code-design.md §사례 장부 형식 (meta repo).
# Ledger = `docs/<product>/cases/ledger.md` (shared prompts: `docs/_shared/cases/ledger.md`): one markdown table,
# 7 columns; one folder per case `docs/<product>/cases/<id>/` (request.txt · grading.md · fixture/ · answers/ ·
# runs/). The ledger is the source; the run list is derived from it here. Slice 2: `prdt cases run` replays runs in
# sessions isolated per arm (scratch HOME), `prdt cases record` is the only writer of a row's `last` cell.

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


# ── run: replay cases in sessions isolated per arm ──
#
# An arm = a prdt home (hooks/ · discipline/ · bin/ …) holding one wording: as-is (default: the installed home,
# copied) · to-be · reduced (built homes given with --to-be / --reduced). Each sample runs in its own scratch HOME
# under the work dir: `<home>/.prdt` = a copy of the arm (env/ · run/ · backups left out), `<home>/.claude` = the
# hook registrations of the settings source pointed at that copy + the prdt agent stubs. The real ~/.prdt and
# ~/.claude are read (copied from), never written; claude's login reaches the scratch HOME through one symlink,
# `<home>/Library/Keychains` → the real one (macOS keychain; no credential value is read here).
# Raw stream-json stays in the work dir; the docs side gets the transcript-derived replies, usage and the grading
# input: `docs/<product>/cases/<id>/runs/<YYYY-MM-DD>-<arm>/<sample>/`.

CASES_ARMS = ("as-is", "to-be", "reduced")
CASES_TOOLS = "Bash,Read,Write,Edit,Grep,Glob,Agent"
CASES_TURN_TIMEOUT_S = 1800
_CASES_HOME_SKIP = re.compile(r"^(?:env|run|flip-backup.*|__pycache__|.*\.bak)$")
_CASES_PRDT_HOME_FORMS = ("~/.prdt", "$HOME/.prdt", "${HOME}/.prdt")
CASES_K_RE = re.compile(r"^(?:(?P<id>[^:=\s]+):)?(?P<arm>as-is|to-be|reduced)=(?P<k>\d+)(?:/(?P<n>\d+))?$")
CASES_COMMIT_RE = re.compile(r"^[0-9a-f]{7,40}$")


def cases_find(root, cid):
    """(ledger path, rows, row) of case `cid` across every ledger."""
    for led in cases_ledger_paths(root):
        rows = cases_parse_ledger(led.read_text(encoding="utf-8"))
        for r in rows:
            if r["id"] == cid:
                return led, rows, r
    raise CasesError("cases.error.unknown_id", id=cid)


def cases_grading_parts(cell):
    """(rule, sha8, judge) of a `grading` cell `rule · sha8 · human|script:<path>`."""
    parts = [p.strip().strip("`") for p in (cell or "").split(" · ")]
    if len(parts) < 3 or not re.fullmatch(r"[0-9a-f]{8}", parts[-2]) or not re.fullmatch(r"human|script:\S+", parts[-1]):
        raise CasesError("cases.error.grading_cell", cell=cell)
    return " · ".join(parts[:-2]), parts[-2], parts[-1]


def cases_check_grading(case_dir, cell, cid):
    """Grading is fixed before runs: grading.md's sha256 head must equal the cell's."""
    _rule, want, judge = cases_grading_parts(cell)
    try:
        got = hashlib.sha256((Path(case_dir) / "grading.md").read_bytes()).hexdigest()[:8]
    except OSError:
        got = "(none)"
    if got != want:
        raise CasesError("cases.error.grading_changed", id=cid, want=want, got=got)
    return judge


def cases_run_list(view, case=None, arm=None, n=None):
    """The runs to replay: one `--case` (+ `--arm`, default as-is; n default 1), else the plan's runs."""
    if case:
        return [{"id": case, "arm": arm or "as-is", "n": n or 1, "runner": None}]
    runs = [dict(r) for r in view["runs"] if not arm or r["arm"] == arm]
    if n:
        for r in runs:
            r["n"] = n
    return runs


def cases_arm_homes(as_is=None, to_be=None, reduced=None):
    """{arm: home dir or None}; as-is defaults to the installed home."""
    return {"as-is": Path(as_is) if as_is else Path.home() / ".prdt",
            "to-be": Path(to_be) if to_be else None, "reduced": Path(reduced) if reduced else None}


def cases_session_settings(settings_src, real_home, scratch_home):
    """({"hooks": …}, dropped count): the source's hook registrations, each command pointed at the scratch home.
    Only commands naming a prdt home are kept; one still naming the real home after the rewrite is dropped."""
    try:
        hooks = (json.loads(Path(settings_src).read_text(encoding="utf-8")) or {}).get("hooks")
    except (OSError, ValueError):
        hooks = None
    if not isinstance(hooks, dict):
        raise CasesError("cases.error.settings_src", path=str(settings_src))
    real, scratch = str(real_home), str(scratch_home)
    out, dropped = {}, 0
    for ev, groups in hooks.items():
        keep_groups = []
        for g in groups if isinstance(groups, list) else []:
            keep = []
            for h in (g.get("hooks") or []) if isinstance(g, dict) and isinstance(g.get("hooks"), list) else []:
                cmd = h.get("command") if isinstance(h, dict) else None
                if not isinstance(cmd, str):
                    dropped += 1
                    continue
                cmd = cmd.replace(real + "/.prdt", scratch + "/.prdt")
                if ".prdt" not in cmd or real + "/" in cmd:
                    dropped += 1
                    continue
                keep.append({**h, "command": cmd})
            if keep:
                keep_groups.append({**g, "hooks": keep})
        if keep_groups:
            out[ev] = keep_groups
    return {"hooks": out}, dropped


def cases_scratch_home(home, arm_src, settings_src, agents_src, real_home):
    """Build one sample's scratch HOME; returns the hooks dropped from the settings source."""
    home = Path(home)
    shutil.copytree(arm_src, home / ".prdt", symlinks=True,
                    ignore=lambda d, names: [x for x in names if Path(d) == Path(arm_src) and _CASES_HOME_SKIP.match(x)])
    settings, dropped = cases_session_settings(settings_src, real_home, home)
    (home / ".claude" / "agents").mkdir(parents=True)
    (home / ".claude" / "settings.json").write_text(json.dumps(settings, ensure_ascii=False, indent=1), encoding="utf-8")
    for stub in sorted(Path(agents_src).glob("prdt-*.md")) if Path(agents_src).is_dir() else []:
        t = stub.read_text(encoding="utf-8").replace(str(real_home) + "/.prdt", str(home) + "/.prdt")
        (home / ".claude" / "agents" / stub.name).write_text(t, encoding="utf-8")
    kc = Path(real_home) / "Library" / "Keychains"
    if kc.is_dir():
        (home / "Library").mkdir()
        os.symlink(kc, home / "Library" / "Keychains")
    return dropped


def cases_session_env(home, tmp, real_home):
    """The session's environment: HOME · PRDT_HOME · TMPDIR on the scratch side, the real home's prdt bin off PATH."""
    real_bin = str(Path(real_home) / ".prdt" / "bin")
    path = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p and p.rstrip("/") != real_bin]
    env = dict(os.environ, HOME=str(home), PRDT_HOME=str(Path(home) / ".prdt"), TMPDIR=str(tmp), TMP=str(tmp),
               TEMP=str(tmp), PATH=os.pathsep.join([str(Path(home) / ".prdt" / "bin")] + path))
    env.pop("CLAUDE_CONFIG_DIR", None)
    return env


def cases_parse_stream(text):
    """{first, final, hooks[], session_id, usage} of one turn's stream-json. first = the main agent's text after
    its last tool call before the turn's first Stop hook ran (else the final text)."""
    first, final, pending, stop_seen, hooks, sid = None, None, [], False, [], None
    u = {"cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "api_turns": 0, "secs": 0}
    for ln in (text or "").splitlines():
        try:
            j = json.loads(ln)
        except ValueError:
            continue
        if not isinstance(j, dict):
            continue
        sid = sid or j.get("session_id")
        t = j.get("type")
        if t == "assistant" and not j.get("parent_tool_use_id"):
            for b in ((j.get("message") or {}).get("content") or []):
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use":
                    pending = []
                elif b.get("type") == "text" and (b.get("text") or "").strip():
                    pending.append(b["text"])
                    final = b["text"]
        elif t == "system" and j.get("subtype") == "hook_response":
            ev, out = j.get("hook_event"), ((j.get("stdout") or "") + (j.get("stderr") or "")).strip()
            if ev == "Stop" and not stop_seen:
                stop_seen, first = True, ("\n\n".join(pending) if pending else final)
            if out and "prdt" in out and ev not in ("SessionStart", "SubagentStart"):   # the injection, not a reaction
                hooks.append({"event": ev, "out": out})
        elif t == "result":
            us = j.get("usage") or {}
            u["cost_usd"] += float(j.get("total_cost_usd") or 0)
            u["input"] += int(us.get("input_tokens") or 0)
            u["output"] += int(us.get("output_tokens") or 0)
            u["cache_read"] += int(us.get("cache_read_input_tokens") or 0)
            u["cache_write"] += int(us.get("cache_creation_input_tokens") or 0)
            u["api_turns"] += int(j.get("num_turns") or 0)
            u["secs"] += round((j.get("duration_ms") or 0) / 1000)
    return {"first": first if first is not None else final, "final": final, "hooks": hooks, "session_id": sid, "usage": u}


def _cases_reply_md(cid, arm, sample, k, p):
    lines = [f"# {cid} · {arm} · sample {sample} · turn {k}", "",
             "cost_usd: %.4f · secs: %s · api_turns: %s" % (p["usage"]["cost_usd"], p["usage"]["secs"], p["usage"]["api_turns"]),
             "", "## first reply (before the first Stop hook)", "", p["first"] or "", "", "## final reply", "", p["final"] or "", ""]
    if p["hooks"]:
        lines += ["## prdt hook output", ""]
        for h in p["hooks"]:
            lines += [f"### {h['event']}", ""] + ["    " + x for x in h["out"].splitlines()] + [""]
    return "\n".join(lines)


def _cases_samples(arm_dir):
    """Sample dirs (numeric names, with usage.json) of one runs/<date>-<arm>/ dir, in order."""
    if not Path(arm_dir).is_dir():
        return []
    return sorted((d for d in Path(arm_dir).iterdir() if d.is_dir() and d.name.isdigit() and (d / "usage.json").is_file()),
                  key=lambda d: int(d.name))


def cases_grading_input(case_dir, cid, arm, arm_dir, row):
    """runs/<date>-<arm>/grading-input.md: the fixed rule, the judge, each sample's reply files, the record line."""
    rule, sha, judge = cases_grading_parts(row["grading"])
    samples = _cases_samples(arm_dir)
    lines = [f"# grading input — {cid} · {arm}", "", f"- rule: {rule}", f"- grading.md: `{sha}` (fixed before the runs)",
             f"- judge: {judge}", f"- samples: {len(samples)}", ""]
    for d in samples:
        lines.append(f"- {d.name}: " + " · ".join(f"`{f.relative_to(arm_dir)}`" for f in sorted(d.glob("t*-reply.md"))))
    lines += ["", f"k = samples showing the problem. Record: `prdt cases record {cid} --k {arm}=<k>/{len(samples)} --commit <wording commit>`", ""]
    (Path(arm_dir) / "grading-input.md").write_text("\n".join(lines), encoding="utf-8")


def cases_replay(root, run, homes, work, settings_src=None, agents_src=None, model="opus", agent="prdt-po",
                 max_turns=30, budget_usd=3.0, today=None, say=None, claude="claude"):
    """Replay one run list entry ({id, arm, n}) n times; returns the usage totals of its sessions."""
    say = say or (lambda key, **kw: None)
    cid, arm, n = run["id"], run["arm"], run["n"]
    led, _rows, row = cases_find(root, cid)
    case_dir = led.parent / cid
    cases_check_grading(case_dir, row["grading"], cid)
    src = homes.get(arm)
    if src is None or not (Path(src) / "hooks").is_dir():
        raise CasesError("cases.error.arm_home", arm=arm, path=str(src or "-"))
    real_home = Path.home()
    settings_src = settings_src or real_home / ".claude" / "settings.json"
    agents_src = agents_src or real_home / ".claude" / "agents"
    today = today or datetime.now().strftime("%Y-%m-%d")
    arm_dir = case_dir / "runs" / f"{today}-{arm}"
    turns = [ln for ln in (case_dir / "request.txt").read_text(encoding="utf-8").splitlines() if ln.strip()]
    fixture = case_dir / "fixture"
    tot = {"sessions": 0, "cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
    start = max([int(d.name) for d in arm_dir.iterdir() if d.name.isdigit()], default=0) + 1 if arm_dir.is_dir() else 1
    for sample in range(start, start + n):
        wd = Path(work) / cid / f"{today}-{arm}" / str(sample)
        if wd.exists():
            raise CasesError("cases.error.run_exists", path=str(wd))
        home, proj, tmp = wd / "home", wd / "project", wd / "tmp"
        home.mkdir(parents=True)
        tmp.mkdir()
        dropped = cases_scratch_home(home, src, settings_src, agents_src, real_home)
        if fixture.is_dir():
            shutil.copytree(fixture, proj, symlinks=True)
        else:
            proj.mkdir()
        env = cases_session_env(home, tmp, real_home)
        od = arm_dir / str(sample)
        od.mkdir(parents=True)
        sid, sess = None, {"cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "api_turns": 0, "secs": 0}
        for k, req in enumerate(turns, 1):
            argv = [claude, "-p", req] + (["--resume", sid] if sid else []) + [
                "--model", model, "--agent", agent, "--strict-mcp-config", "--tools", CASES_TOOLS,
                "--max-turns", str(max_turns), "--max-budget-usd", str(budget_usd), "--permission-mode", "auto",
                "--output-format", "stream-json", "--verbose", "--include-hook-events"]
            raw = wd / f"t{k}.jsonl"
            try:
                with open(raw, "wb") as out, open(wd / f"t{k}.err", "wb") as err:
                    subprocess.run(argv, cwd=str(proj), env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                   timeout=CASES_TURN_TIMEOUT_S)
            except (OSError, subprocess.SubprocessError) as e:
                raise CasesError("cases.error.claude", err=e.__class__.__name__)
            p = cases_parse_stream(raw.read_text(encoding="utf-8", errors="replace"))
            sid = sid or p["session_id"]
            for key in sess:
                sess[key] += p["usage"][key]
            (od / f"t{k}-reply.md").write_text(_cases_reply_md(cid, arm, sample, k, p), encoding="utf-8")
        (od / "usage.json").write_text(json.dumps({
            "case": cid, "arm": arm, "sample": sample, "session_id": sid, "turns": len(turns), "model": model,
            "arm_home": str(src), "fixture": fixture.is_dir(), "hooks_dropped": dropped, "transcripts": str(wd),
            **{k2: (round(v, 4) if isinstance(v, float) else v) for k2, v in sess.items()}}, indent=1), encoding="utf-8")
        say("cases.run.session", id=cid, arm=arm, i=sample, turns=len(turns), cost="%.2f" % sess["cost_usd"],
            inp=sess["input"], out=sess["output"], cr=sess["cache_read"], cw=sess["cache_write"], path=str(od))
        tot["sessions"] += 1
        for key in ("cost_usd", "input", "output", "cache_read", "cache_write"):
            tot[key] += sess[key]
    cases_grading_input(case_dir, cid, arm, arm_dir, row)
    return tot


# ── record: the only writer of `last` ──

def cases_latest_arm_dir(case_dir, arm):
    """The latest runs/<YYYY-MM-DD>-<arm>/ dir holding samples, or None."""
    rd = Path(case_dir) / "runs"
    dirs = sorted(d for d in rd.iterdir() if d.is_dir() and re.fullmatch(r"\d{4}-\d{2}-\d{2}-" + re.escape(arm), d.name)) \
        if rd.is_dir() else []
    dirs = [d for d in dirs if _cases_samples(d)]
    return dirs[-1] if dirs else None


def _cases_script_k(script, samples, case_dir, root):
    """k by a grading script: `<script> <sample dir>` per sample; exit 1 = problem shown, 0 = not, else refused."""
    path = next((p for p in (Path(case_dir) / script, Path(root) / script) if p.is_file()), None)
    if path is None:
        raise CasesError("cases.error.grading_script", path=script, code="missing")
    argv = [sys.executable, str(path)] if path.suffix == ".py" else (["bash", str(path)] if path.suffix == ".sh" else [str(path)])
    k = 0
    for d in samples:
        r = subprocess.run(argv + [str(d)], cwd=str(case_dir), stdin=subprocess.DEVNULL, capture_output=True, timeout=600)
        if r.returncode not in (0, 1):
            raise CasesError("cases.error.grading_script", path=script, code=r.returncode)
        k += r.returncode
    return k


def cases_record(root, ids, ks, commit, today=None, ask=None):
    """Grade each case's latest runs per arm and write its `last`. ks = {(id, arm): (k, n|None)} (human judge);
    a script judge computes k itself. `ask(id, arm, n, arm_dir)` → k fills a missing human k (None = refuse).
    Returns {"lines": [evidence lines], "notes": [(key, kw)]}."""
    if not CASES_COMMIT_RE.match(commit or ""):
        raise CasesError("cases.error.commit", value=commit)
    today = today or datetime.now().strftime("%Y-%m-%d")
    writes, replay, impact, flipped, reduced, notes = {}, [], [], [], [], []
    for cid in ids:
        led, _rows, row = cases_find(root, cid)
        case_dir = led.parent / cid
        judge = cases_check_grading(case_dir, row["grading"], cid)
        got = {}
        for arm in CASES_ARMS:
            ad = cases_latest_arm_dir(case_dir, arm)
            given = ks.get((cid, arm))
            if ad is None:
                if given is not None:
                    raise CasesError("cases.error.no_runs", id=cid, arm=arm)
                continue
            samples = _cases_samples(ad)
            n = len(samples)
            if judge.startswith("script:"):
                if given is not None:
                    raise CasesError("cases.error.k_scripted", id=cid, judge=judge)
                k = _cases_script_k(judge[len("script:"):], samples, case_dir, root)
            else:
                if given is None:
                    k = ask(cid, arm, n, ad) if ask else None
                    if k is None:
                        raise CasesError("cases.error.k_missing", id=cid, arm=arm, n=n, dir=str(ad))
                    given = (k, None)
                k, gn = given
                if gn is not None and gn != n:
                    raise CasesError("cases.error.k_n", id=cid, arm=arm, n=gn, have=n, dir=str(ad))
                if k > n:
                    raise CasesError("cases.error.k_n", id=cid, arm=arm, n=k, have=n, dir=str(ad))
            got[arm] = (k, n, ad)
        for (kid, arm) in ks:
            if kid == cid and arm not in got:
                raise CasesError("cases.error.no_runs", id=cid, arm=arm)
        prev = cases_parse_last(row.get("last"))
        if "to-be" not in got:
            raise CasesError("cases.error.no_runs", id=cid, arm="to-be")
        ka, na, _ = got["to-be"]
        if "as-is" in got:
            kb, nb = got["as-is"][:2]
        elif prev:
            kb, nb = int(prev["ka"]), int(prev["na"])
        else:
            raise CasesError("cases.error.no_before", id=cid)
        writes[(led, cid)] = f"before {kb}/{nb} · after {ka}/{na} · {today} · {commit}"
        notes.append(("cases.record.updated", {"id": cid, "last": writes[(led, cid)]}))
        if "as-is" in got:
            replay.append(f"- replay: {cid} · before {kb}/{nb} · after {ka}/{na}")
        else:
            impact.append(cid)
            if prev and (int(prev["ka"]) >= 1) != (ka >= 1):
                flipped.append(cid)
                notes.append(("cases.record.flipped", {"id": cid, "old": f"{prev['ka']}/{prev['na']}", "new": f"{ka}/{na}"}))
        if "reduced" in got:
            reduced.append(f"- reduced: {cid} · {got['reduced'][0]}/{got['reduced'][1]}")
        for arm, (k, n, ad) in got.items():
            (ad / "grade.json").write_text(json.dumps({"case": cid, "arm": arm, "k": k, "n": n, "judge": judge,
                                                       "date": today, "commit": commit}, indent=1), encoding="utf-8")
    by_led = {}
    for (led, cid), last in writes.items():
        by_led.setdefault(led, {})[cid] = last
    for led, lasts in by_led.items():
        _cases_write_last(led, lasts)
    lines = replay + ([f"- impact: {', '.join(impact)} · flipped {len(flipped)}/{len(impact)}"] if impact else []) + reduced
    return {"lines": lines, "notes": notes}


def _cases_write_last(ledger, lasts):
    """Rewrite the `last` cell of the rows in `lasts` ({id: last}); every other byte of the ledger stays. The one
    ledger writer, callable from `cases_record` only — any other caller is refused."""
    caller = sys._getframe(1).f_code
    if caller.co_name != "cases_record" or caller.co_filename != _cases_write_last.__code__.co_filename:
        raise CasesError("cases.error.last_writer", caller=caller.co_name)
    for cid, last in lasts.items():
        if not CASES_LAST_RE.match(last):
            raise CasesError("cases.error.last_format", id=cid, value=last)
    text = Path(ledger).read_text(encoding="utf-8")
    rows = cases_parse_ledger(text)
    lines = text.split("\n")
    seen = set()
    for i, ln in enumerate(lines):
        if not ln.lstrip().startswith("|"):
            continue
        cells = _cases_split_row(ln)
        if len(cells) != len(CASES_COLS) or cells[0] not in lasts or cells[0] in seen:
            continue
        seen.add(cells[0])
        body = ln.rstrip()
        cut = body[:-1].rstrip() if body.endswith("|") else body
        j = cut.rfind("|")
        while j > 0 and cut[j - 1] == "\\":
            j = cut.rfind("|", 0, j - 1)
        lines[i] = cut[:j + 1] + " " + lasts[cells[0]] + " |"
    new = "\n".join(lines)
    after = cases_parse_ledger(new)
    want = [{**r, "last": lasts.get(r["id"], r["last"])} for r in rows]
    if after != want:
        raise CasesError("cases.error.last_rewrite", path=str(ledger))
    Path(ledger).write_text(new, encoding="utf-8")


# ── command ──

def _cases_views(root, args, mt):
    """(repo, [plan view per ledger], warnings) for the diff named by `args.rev` / `args.diff_file`."""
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
    return repo, views, warnings


def _cases_cmd_plan(args, root, mt, say):
    repo, views, warnings = _cases_views(root, args, mt)
    stale = any(v["stale"] for v in views)
    if args.json:
        print(json.dumps({"repo": str(repo), "rev": args.rev, "warnings": warnings, "ledgers": views}, ensure_ascii=False, indent=1))
        return 1 if stale else 0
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
    return 1 if stale else 0


def _cases_cmd_run(args, root, mt, say):
    if args.case:
        cases_find(root, args.case)
        runs = cases_run_list(None, args.case, args.arm, args.n)
    else:
        runs = [r for _repo, views, _w in [_cases_views(root, args, mt)] for v in views
                for r in cases_run_list(v, None, args.arm, args.n)]
    for r in runs:
        if not r.get("runner"):
            r["runner"] = cases_find(root, r["id"])[2].get("runner") or "session"
    homes = cases_arm_homes(args.as_is, args.to_be, args.reduced)
    sessions = [r for r in runs if r["runner"] == "session"]
    if not runs:
        say("cases.plan.none")
        return 0
    for r in runs:
        h = homes.get(r["arm"])
        say("cases.run.item", id=r["id"], arm=r["arm"], n=r["n"], runner=r["runner"],
            home=str(h) if h else msg(mt, "cases.run.no_home", flag="--" + r["arm"]))
    n_sess = sum(r["n"] for r in sessions)
    lo, hi = CASES_SESSION_USD
    say("cases.plan.cost", sessions=n_sess, lo="%.2f" % (n_sess * lo), hi="%.2f" % (n_sess * hi),
        minutes=math.ceil(round(n_sess * CASES_MIN_PER_SESSION, 6)), rlo="%.2f" % lo, rhi="%.2f" % hi)
    if args.dry_run:
        say("cases.run.dry")
        return 0
    missing = sorted({r["arm"] for r in sessions if homes.get(r["arm"]) is None})
    if missing:
        raise CasesError("cases.error.arm_home", arm=", ".join(missing), path="-")
    import tempfile
    work = Path(args.work) if args.work else Path(tempfile.mkdtemp(prefix="prdt-cases-"))
    say("cases.run.work", path=str(work))
    tot = {"sessions": 0, "cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
    for r in runs:
        if r["runner"] != "session":
            say("cases.run.skip_script", id=r["id"], arm=r["arm"], runner=r["runner"])
            continue
        t = cases_replay(root, r, homes, work, args.settings_src, args.agents_src, args.model, args.agent,
                         args.max_turns, args.max_budget_usd, say=say)
        for k in tot:
            tot[k] += t[k]
    say("cases.run.total", sessions=tot["sessions"], cost="%.2f" % tot["cost_usd"], inp=tot["input"], out=tot["output"],
        cr=tot["cache_read"], cw=tot["cache_write"])
    return 0


def _cases_cmd_record(args, root, mt, say):
    ids = list(dict.fromkeys(args.ids or ([args.case] if args.case else [])))
    if not ids:
        raise CasesError("cases.error.record_args")
    ks = {}
    for item in args.k or []:
        m = CASES_K_RE.match(item)
        if not m or (m.group("id") is None and len(ids) != 1):
            raise CasesError("cases.error.bad_k", value=item)
        ks[(m.group("id") or ids[0], m.group("arm"))] = (int(m.group("k")), int(m.group("n")) if m.group("n") else None)

    def ask(cid, arm, n, arm_dir):
        if not sys.stdin.isatty():
            return None
        while True:
            a = input(msg(mt, "cases.record.ask", id=cid, arm=arm, n=n, dir=str(arm_dir)) + " ").strip()
            if a.isdigit() and int(a) <= n:
                return int(a)
    out = cases_record(root, ids, ks, args.commit, ask=ask)
    for key, kw in out["notes"]:
        say(key, **kw)
    for ln in out["lines"]:
        print(ln)
    return 0


def cmd_cases(args):
    """`prdt cases plan|run|record` (T-1517). plan: exit 1 on a stale guard. Refusals exit 2."""
    mt = load_messages()
    say = lambda key, **kw: print(msg(mt, key, **kw))
    root = require_root()
    targets = list(getattr(args, "targets", None) or [])
    if args.action in ("plan", "run") and len(targets) > 1:
        print(msg(mt, "cases.error.one_rev", got=" ".join(targets)), file=sys.stderr)
        sys.exit(2)
    args.rev = targets[0] if args.action != "record" and targets else getattr(args, "rev", None)
    args.ids = targets if args.action == "record" else []
    fn = {"plan": _cases_cmd_plan, "run": _cases_cmd_run, "record": _cases_cmd_record}[args.action]
    try:
        rc = fn(args, root, mt, say)
    except CasesError as e:
        print(msg(mt, e.key, **e.kw), file=sys.stderr)
        sys.exit(2)
    sys.exit(rc)
