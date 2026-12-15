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
CASES_CANDIDATE_RE = re.compile(r"^(?P<id>\S+) · 후보$")   # T-1711: a drafted case waits as `C-004 · 후보` until accepted
CASES_GUARD_RE = re.compile(r"`(?P<path>[^`]+)`\s*「(?P<quote>[^」]{1,60})」")
_CASES_ANY_QUOTE_RE = re.compile(r"(?:`(?P<path>[^`]+)`\s*)?「(?P<quote>[^」]*)」")   # any length: names the one to cut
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
        cand = CASES_CANDIDATE_RE.match(cid)
        cid = cand.group("id") if cand else cid
        if len(cells) != len(CASES_COLS):
            raise CasesError("cases.error.row_cells", line=i, id=cid or "(empty)", got=len(cells), want=len(CASES_COLS))
        if not cid:
            raise CasesError("cases.error.row_empty_id", line=i)
        if cid in seen:
            raise CasesError("cases.error.row_dup_id", line=i, id=cid)
        seen.add(cid)
        long_q = next((m for m in _CASES_ANY_QUOTE_RE.finditer(cells[1]) if len(m.group("quote")) > 60), None)
        if long_q is not None:
            q = long_q.group("quote")
            raise CasesError("cases.error.row_long_quote", line=i, id=cid, n=len(q), path=long_q.group("path") or "-",
                             head=q[:20])
        rows.append({**dict(zip(CASES_COLS, cells)), "id": cid, **({"candidate": True} if cand else {})})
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
    rows = [r for r in rows if not r.get("candidate")]        # T-1711: a candidate does not run until accepted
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


CASES_COST_HISTORY = 6        # T-1687: the last finished sessions of a case its next cost is priced from


def cases_cost_basis(case_dir):
    """{turns, measured[]} of one case: its request's turn count and the cost_usd of its last finished sessions
    (newest campaigns first, up to CASES_COST_HISTORY; a failed or cut-off sample is left out)."""
    case_dir = Path(case_dir)
    try:
        turns = len([ln for ln in (case_dir / "request.txt").read_text(encoding="utf-8").splitlines() if ln.strip()])
    except OSError:
        turns = 1
    measured = []
    for ad in reversed(_cases_campaign_dirs(case_dir)):
        for d in reversed(_cases_sample_dirs(ad)):
            if len(measured) >= CASES_COST_HISTORY:
                break
            if _cases_sample_failed(d):
                continue
            try:
                c = json.loads((d / "usage.json").read_text(encoding="utf-8")).get("cost_usd")
            except (OSError, ValueError, AttributeError):
                continue
            if isinstance(c, (int, float)) and not isinstance(c, bool) and c > 0:
                measured.append(float(c))
    return {"turns": max(turns, 1), "measured": measured}


def cases_cost(runs, basis=None):
    """Cost of the session runs: per case, its measured mean (range min ~ max) when it has finished sessions on
    record, else turns × CASES_SESSION_USD. {usd, usd_lo, usd_hi, minutes, measured: cases priced from runs}."""
    basis = basis or {}
    usd = lo = hi = minutes = 0.0
    measured = set()
    for r in runs:
        if r.get("runner", "session") != "session":
            continue
        b = basis.get(r["id"]) or {"turns": 1, "measured": []}
        m = b.get("measured") or []
        if m:
            measured.add(r["id"])
            rlo, rhi, mid = min(m), max(m), sum(m) / len(m)
        else:
            rlo, rhi = (b["turns"] * x for x in CASES_SESSION_USD)
            mid = (rlo + rhi) / 2
        usd, lo, hi = usd + r["n"] * mid, lo + r["n"] * rlo, hi + r["n"] * rhi
        minutes += r["n"] * b["turns"] * CASES_MIN_PER_SESSION
    return {"usd": round(usd, 2), "usd_lo": round(lo, 2), "usd_hi": round(hi, 2),
            "minutes": math.ceil(round(minutes, 6)), "measured": len(measured)}


def cases_plan_view(plan, basis=None):
    """The plan plus its counts: sessions (runner `session`) · script runs · cost (`cases_cost` over `basis`
    {id: cases_cost_basis}) · the evidence-line skeleton."""
    sessions = sum(r["n"] for r in plan["runs"] if r["runner"] == "session")
    evidence = [f"- replay: {cid} · before <k>/{CASES_N_CHANGED} · after <k>/{CASES_N_CHANGED}" for cid in plan["changed"]]
    if plan["impact"]:
        evidence.append(f"- impact: {', '.join(plan['impact'])} · flipped <n>/{len(plan['impact'])}")
    return {**plan, "sessions": sessions, "script_runs": sum(r["n"] for r in plan["runs"] if r["runner"] != "session"),
            "cost": cases_cost(plan["runs"], basis), "evidence": evidence}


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
# under the work dir: `<home>/.prdt` = a copy of the arm (env/ and dotenv files at any depth, run/ · backups left
# out; no symlink copied or followed), `<home>/.claude` = the hook registrations of the settings source pointed at
# that copy + the prdt agent stubs. The real ~/.prdt and ~/.claude are read (copied from), never written, and no link
# into the real home is made. Login (T-1517 option A, the user's pick 2026-11-30): a dedicated
# CLAUDE_CODE_OAUTH_TOKEN (`claude setup-token`, T-1675), read by key from the project's `.env.local` or the machine
# store `~/.prdt/env/.env` and handed to the child only — never printed or logged, and never written on the host (in
# the VM: one owner-only file in the guest per sample, `CasesLumeVm.put_token`). The child env is an allowlist
# (`CASES_ENV_PASS`) + on the host CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (its hooks and Bash get no credential), never
# os.environ. Docs read 2026-11-30: code.claude.com/docs/en/authentication (precedence: the token ranks above the
# keychain login; ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN rank above it, so they are kept out) and
# code.claude.com/docs/en/env-vars.
# Isolation limit: HOME redirection only. A session that writes to or reads an ABSOLUTE path in the real home (or
# walks `..` out of the work dir) is not stopped by it — the help says so; the work dir and runs/ hold no credential
# either way. The login keychain is one such path (QA d-v117-t1517-qa4: `security find-generic-password` with the
# absolute login.keychain-db path exits 0 from a scratch HOME), so the session's settings deny the keychain CLIs and
# file-tool reads of the keychain dirs and the machine env store (`cases_session_deny`). Docs read 2026-11-30:
# code.claude.com/docs/en/permissions (deny is checked first, in every mode, and on every subcommand of a compound
# command; a Bash rule matches the command text only, so `sh -c '…'` is not stopped — "isn't a security boundary").
# Permissions (QA qa4 G1): CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 makes claude force the permission mode to default
# ("Declare allowedTools explicitly"), so `--permission-mode auto` alone left every Bash call denied. The child gets
# `--allowedTools` = `--tools` = CASES_TOOLS. Docs read 2026-11-30: code.claude.com/docs/en/cli-reference
# (--allowedTools, --tools) and /headless (a bare `Bash` allow is dropped only in a run that starts in auto mode;
# denials land in the result's `permission_denials` and as `permission_denied` system messages). Each refused call is
# listed per sample in usage.json `denials` (tool · input summary · reason · by). One a permission rule or mode
# refused counts in `denied` and flags the sample (not gradable); one a prdt PreToolUse hook refused (claude lists
# those in `permission_denials` too) counts in `hook_denied` only — a real session gets the same refusal.
# Raw stream-json stays in the work dir (secret-masked); the docs side gets the transcript-derived replies (masked),
# usage and the grading input: `docs/<product>/cases/<id>/runs/<YYYY-MM-DD>-<arm>/<sample>/`.

CASES_ARMS = ("as-is", "to-be", "reduced")
# The tools a real prdt PO session may use. Source: the PO stub (`agents/prdt-po.md`) has no `tools:` line, so a real
# session inherits every built-in tool (no MCP here: --strict-mcp-config); the list is the built-in tools that the
# hook manifest's matchers guard (Agent · Bash · Edit · NotebookEdit · Read · WebFetch · WebSearch · Write) + the
# ones the PO discipline names (Glob · Grep · Skill) + the PO's agent-follow-up tools (SendMessage · TaskStop).
# Left out: AskUserQuestion (no persona calls it — contracts §Dispatch; nobody answers in -p), SubagentHandback
# (subagent-only), MultiEdit (a legacy matcher, no longer a tool — code.claude.com/docs/en/tools-reference
# 2026-11-30). The same list goes to --tools (what exists) and --allowedTools (what runs without a prompt).
CASES_TOOLS = "Bash,Read,Edit,Write,Glob,Grep,Agent,Skill,SendMessage,TaskStop,NotebookEdit,WebFetch,WebSearch"
CASES_TOOLS_LEFT_OUT = ("AskUserQuestion", "SubagentHandback", "MultiEdit")
# The keychain CLIs a session's Bash could reach the login keychain with (macOS `security`, by name and by its
# absolute path; libsecret's `secret-tool`).
CASES_KEYCHAIN_CMDS = ("security", "/usr/bin/security", "secret-tool")
CASES_TURN_TIMEOUT_S = 1800
# T-1788: the harness answers Claude Code's own Bash permission prompts as a user at the keyboard would (VM only).
# Root cause (C-044 · C-042 · T-1747 · T-1740 runs, claude 2.1.345, 2026-12-11): every `권한 모드 default` denial is
# `decision_reason_type: subcommandResults` with every prdt hook silent — the bare `Bash` allow does not cover a
# subcommand Claude Code's own command analysis sends to a prompt: a path built from a shell variable (`S=…; mkdir
# -p "$S"`, `$TMPDIR/…`, `$P/home/…`), a variable-assignment prefix (`PRDT_HOME=… claude`), a write or `cd` outside
# the working directory (`cp -R ~/.prdt "$TMPDIR/…"`, `sed -i` after `cd "$TMPDIR/…"`), an `rm -rf "$H"`, in any
# compound (`&&` · `;` · `|`). An interactive session shows the user a prompt there; `-p` has no one to answer, so
# it denies (code.claude.com/docs/en/headless §Turn off permission prompts in unattended runs, hooks §PermissionRequest,
# read 2026-12-11). A PermissionRequest hook runs exactly then — never for a prdt PreToolUse deny (that is no prompt)
# nor for a deny rule ("the hook can't approve what a deny rule refuses") — and allows. The command still runs inside
# the guest sandbox (no network, writes only to the project · home/.prdt/run · tmp). Not on the host: there no sandbox
# bounds an approved command, so the host keeps refusing those prompts and the sample fails as before.
# dev4 probe (guest, 2026-12-11): hooks from --settings and from the home settings.json both run in the guest -p
# session; the C-042 refusal was no prompt but the token-dir Read deny rule hit by `ls` (`cases_parse_stream`).
CASES_PROMPT_APPROVER = ("echo '{\"hookSpecificOutput\":{\"hookEventName\":\"PermissionRequest\","
                         "\"decision\":{\"behavior\":\"allow\"}}}'")
CASES_PROMPT_APPROVER_MATCHER = "Bash"
_CASES_HOME_SKIP = re.compile(r"^(?:run|flip-backup.*|__pycache__|.*\.bak)$")        # top level of an arm home
_CASES_SKIP_ANY = re.compile(r"^(?:env|\.env|\.env\.(?!example$).*)$")               # any depth, any copy
# T-1517 qa12 F2: the tree under test — what an arm's install writes and the arms may differ in. Every other name of
# a non-as-is sample's prdt home (register · user-lang · overrides · wiki · plan-tier · prdt.env · …) is copied from
# the as-is home, so the arms differ in the wording under test only.
CASES_ARM_TREE = ("discipline", "hooks", "bin", "doctrine.md")
_CASES_ARM_TREE_RE = re.compile(r"^(?:%s)$" % "|".join(re.escape(x) for x in CASES_ARM_TREE))
CASES_TOKEN_KEY = "CLAUDE_CODE_OAUTH_TOKEN"
CASES_TOKEN_TICKET = "T-1675"
# The child env: these names pass from the runner's env when set (locale · terminal · proxy · CA bundle — no
# credential), plus what `cases_session_env` sets. Everything else — ANTHROPIC_API_KEY, an ambient token, SSH agent,
# CLAUDE_CONFIG_DIR — stays out.
CASES_ENV_PASS = ("PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "TZ",
                  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
                  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR")
# Secret masks: the rules of mask_secrets() in hooks/prdt-question-check.sh (= redact() of prdt-cloud-condense.mjs /
# prdt-cloud-test.sh, same order) — a heredoc there, so mirrored here, not imported.
_CASES_SECRET_MASKS = [
    (re.compile(r"(://)[^/@\s]*@"), r"\1***@"),
    (re.compile(r"(gh[opusr]_|github_pat_|glpat-)[A-Za-z0-9_]+"), r"\1***"),
    (re.compile(r"(sk-ant-)[A-Za-z0-9_-]+"), r"\1***"),
    (re.compile(r"(^|[^A-Za-z0-9_-])(sk-)[A-Za-z0-9_-]{8,}"), r"\1\2***"),
    (re.compile(r"(AKIA)[0-9A-Z]{16}"), r"\1***"),
    (re.compile(r"(xox[abpr]-)[A-Za-z0-9-]+"), r"\1***"),
    (re.compile(r"(npm_)[A-Za-z0-9]{20,}"), r"\1***"),
    (re.compile(r"([Aa]uthorization|AUTHORIZATION)([:=][ \t]*)[^\n]*"), r"\1\2***"),
    (re.compile(r"([Bb]earer|[Bb]asic)[ \t]+[A-Za-z0-9._~+/=-]+"), r"\1 ***"),
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"), "-----BEGIN ***-----"),
]
_CASES_PATH_END = r"(?=[/\s'\";&|)]|$)"    # a path prefix ends here: `/x/home` matches in `/x/home/h`, not `/x/home-b`
_CASES_PRDT_HOME_FORMS = ("~/.prdt", "$HOME/.prdt", "${HOME}/.prdt")
CASES_K_RE = re.compile(r"^(?:(?P<id>[^:=\s]+):)?(?P<arm>as-is|to-be|reduced)=(?P<k>\d+)(?:/(?P<n>\d+))?$")
CASES_COMMIT_RE = re.compile(r"^[0-9a-f]{7,40}$")


def cases_find(root, cid):
    """(ledger path, rows, row) of case `cid` across every ledger."""
    for led in cases_ledger_paths(root):
        rows = cases_parse_ledger(led.read_text(encoding="utf-8"))
        for r in rows:
            if r["id"] == cid:
                if r.get("candidate"):
                    raise CasesError("cases.error.candidate", id=cid)
                return led, rows, r
    raise CasesError("cases.error.unknown_id", id=cid)


def cases_grading_parts(cell):
    """(rule, sha8, judge) of a `grading` cell `rule · sha8 · human|script:<path>`."""
    parts = [p.strip().strip("`") for p in (cell or "").split(" · ")]
    if len(parts) < 3 or not re.fullmatch(r"[0-9a-f]{8}", parts[-2]) or not re.fullmatch(r"human|script:\S+", parts[-1]):
        raise CasesError("cases.error.grading_cell", cell=cell)
    return " · ".join(parts[:-2]), parts[-2], parts[-1]


# The pin covers grading.md minus the base-commit record (T-1790): filling a case's `B` is not a grading change.
# Excluded = the exact token `B = <40-hex>` (or the unfilled `B = ___…`), backticked or bare, replaced by
# `B = _` before hashing; every other byte of grading.md is pinned. Chosen over a separate base.txt: no reader
# changes, the PO keeps writing B where the prose already explains it, and the exclusion is this one regex.
CASES_BASE_RE = re.compile(r"\bB = (?:[0-9a-f]{40}|_{3,})(?![0-9a-f_])")


def cases_grading_sha8(data, legacy=False):
    """The 8-hex pin of grading.md bytes: sha256 over the text with the base-commit token normalised (`legacy` =
    the pre-T-1790 whole-file hash)."""
    if not legacy:
        data = CASES_BASE_RE.sub("B = _", data.decode("utf-8", "surrogateescape")).encode("utf-8", "surrogateescape")
    return hashlib.sha256(data).hexdigest()[:8]


def cases_check_grading(case_dir, cell, cid):
    """Grading is fixed before runs: grading.md's pin (base-commit token excluded) must equal the cell's."""
    _rule, want, judge = cases_grading_parts(cell)
    try:
        got = cases_grading_sha8((Path(case_dir) / "grading.md").read_bytes())
    except OSError:
        got = "(none)"
    if got != want:
        raise CasesError("cases.error.grading_changed", id=cid, want=want, got=got)
    return judge


def cases_pin(root, ids=(), migrate=False):
    """Re-pin cases on purpose: rewrite each ledger `grading` cell's sha8 to grading.md's current pin. Returns
    [(id, old, new)] for the cases it wrote. `migrate` (every case) re-pins only a case whose old pin is the
    pre-T-1790 whole-file hash, so a real grading change is never accepted by a sweep."""
    todo = {}
    for led in cases_ledger_paths(root):
        for r in cases_parse_ledger(led.read_text(encoding="utf-8")):
            if r.get("candidate") or not (migrate or r["id"] in ids):
                continue
            todo.setdefault(led, []).append(r)
    found = {r["id"] for rs in todo.values() for r in rs}
    for cid in ids:
        if cid not in found:
            cases_find(root, cid)          # unknown / candidate -> its refusal
    out = []
    for led, rs in todo.items():
        text = led.read_text(encoding="utf-8")
        lines = text.split("\n")
        for r in rs:
            _rule, old, _j = cases_grading_parts(r["grading"])
            try:
                data = (led.parent / r["id"] / "grading.md").read_bytes()
            except OSError:
                raise CasesError("cases.error.grading_changed", id=r["id"], want=old, got="(none)")
            new = cases_grading_sha8(data)
            if new == old or (migrate and old != cases_grading_sha8(data, legacy=True)):
                continue
            for i, ln in enumerate(lines):
                if ln.lstrip().startswith("|") and _cases_split_row(ln)[:1] == [r["id"]] and f" · {old} · " in ln:
                    lines[i] = ln.replace(f" · {old} · ", f" · {new} · ", 1)
                    break
            else:
                raise CasesError("cases.error.last_rewrite", path=str(led))
            out.append((r["id"], old, new))
        newtext = "\n".join(lines)
        pins = {i: (o, n) for i, o, n in out}
        want = [{**r, "grading": r["grading"].replace(f" · {pins[r['id']][0]} · ", f" · {pins[r['id']][1]} · ", 1)
                 if r["id"] in pins else r["grading"]} for r in cases_parse_ledger(text)]
        if cases_parse_ledger(newtext) != want:
            raise CasesError("cases.error.last_rewrite", path=str(led))
        if newtext != text:
            led.write_text(newtext, encoding="utf-8")
    return out


def cases_run_list(view, case=None, arm=None, n=None):
    """The runs to replay: one `--case` without a plan view (+ `--arm`, default as-is; n default 1), else the plan's
    runs — only `case`'s when one is given (T-1517 qa12 F4: a range plus `--case` runs that case's planned arms, as the
    no-case path does; a case the range does not reach runs as-is and to-be once each). Each plan run carries its
    `role` (changed · impact), which the replay keeps in usage.json for `record`."""
    if case and view is None:
        return [{"id": case, "arm": arm or "as-is", "n": n or 1, "runner": None}]
    impact = set(view.get("impact") or [])
    runs = [dict(r, role="impact" if r["id"] in impact else "changed") for r in view["runs"]
            if (not arm or r["arm"] == arm) and (not case or r["id"] == case)]
    if n:
        for r in runs:
            r["n"] = n
    return runs


def cases_arm_homes(as_is=None, to_be=None, reduced=None):
    """{arm: home dir or None}; as-is defaults to the installed home."""
    return {"as-is": Path(as_is) if as_is else Path.home() / ".prdt",
            "to-be": Path(to_be) if to_be else None, "reduced": Path(reduced) if reduced else None}


# ── arm homes built from a code revision (slice 4) ──
#
# to-be = the diff's target revision (`A..B` → B; one REV, a diff file or none → the work tree), reduced = `--reduced-rev
# REV` or `--reduced-patch FILE` (applied onto the to-be source). Each is built by running THAT revision's own
# install.sh into a scratch HOME under the work dir: HOME · PRDT_HOME · CLAUDE_DIR all point inside it, the env is the
# CASES_ENV_PASS allowlist, so the real ~/.prdt and ~/.claude are never written. The source is the install payload
# only (discipline/ · agents/ · scripts/ · doctrine.md — no src/ or package.json, so install.sh builds nothing; the
# shape install-fixture-contract.test.ts installs). The arm's settings and agent stubs are its own built ones.
CASES_BUILD_PATHS = ("packages/core/discipline", "packages/core/agents", "packages/core/scripts", "packages/core/doctrine.md")
CASES_INSTALL_TIMEOUT_S = 600


def cases_base_rev(rev, diff_file, repo=None):
    """The as-is revision of a diff (T-1788): `A..B` → A (empty → HEAD, as `cases_target_rev` reads `..B`);
    `A...B` → merge-base(A, B) (git's symmetric-diff base; without `repo`, A); a single REV, a diff file or none →
    None (the installed home stays the default there; `--as-is-rev REV` names one)."""
    if diff_file or not rev or ".." not in rev:
        return None
    a, b = re.split(r"\.\.\.?", rev, maxsplit=1)
    a = a or "HEAD"
    if "..." in rev and repo is not None:
        try:
            return _cases_git(repo, ["merge-base", a, b or "HEAD"]).strip() or a
        except CasesError:
            raise CasesError("cases.error.no_rev", rev=str(rev), repo=str(repo))
    return a


def cases_target_rev(rev, diff_file):
    """The to-be revision of a diff: `A..B` / `A...B` → B (empty → HEAD); a single REV, a diff file or none → None
    (= the work tree, the diff's new side)."""
    if diff_file or not rev or ".." not in rev:
        return None
    return re.split(r"\.\.\.?", rev, maxsplit=1)[1] or "HEAD"


def _cases_rev_spec(repo, rev):
    try:
        sha = _cases_git(repo, ["rev-parse", "--verify", "--quiet", "--short", f"{rev}^{{commit}}"]).strip()
    except CasesError:
        raise CasesError("cases.error.no_rev", rev=str(rev), repo=str(repo))
    return {"kind": "rev", "rev": rev, "sha": sha, "repo": str(repo)}


def cases_arm_sources(repo, rev=None, diff_file=None, as_is=None, to_be=None, reduced=None, reduced_rev=None,
                      reduced_patch=None, as_is_rev=None):
    """{arm: source spec}: kind `installed` (the real ~/.prdt, copied per sample) · `home` (a given prdt home) ·
    `rev` (built from a commit) · `worktree` (built from the repo's work tree) · `patch` (built from the to-be source
    with a patch applied) · None (no source: the arm cannot run).
    as-is (T-1788): --as-is HOME, else --as-is-rev REV, else a range's A (`A..B`) built like to-be — so a before value
    never depends on what ~/.prdt has installed — else the installed home."""
    if as_is:
        out = {"as-is": {"kind": "home", "path": str(as_is)}}
    else:
        ar = as_is_rev or cases_base_rev(rev, diff_file, repo)
        out = {"as-is": _cases_rev_spec(repo, ar) if ar else {"kind": "installed"}}
    if to_be:
        out["to-be"] = {"kind": "home", "path": str(to_be)}
    else:
        tr = cases_target_rev(rev, diff_file)
        out["to-be"] = _cases_rev_spec(repo, tr) if tr else {"kind": "worktree", "repo": str(repo)}
    if reduced:
        out["reduced"] = {"kind": "home", "path": str(reduced)}
    elif reduced_rev:
        out["reduced"] = _cases_rev_spec(repo, reduced_rev)
    elif reduced_patch:
        if to_be:
            raise CasesError("cases.error.patch_on_home")
        if not Path(reduced_patch).is_file():
            raise CasesError("cases.error.no_file", path=str(reduced_patch))
        out["reduced"] = {"kind": "patch", "patch": str(Path(reduced_patch).resolve()), "on": out["to-be"],
                          "repo": str(repo)}
    else:
        out["reduced"] = None
    return out


def cases_arm_desc(mt, spec, flag):
    """One line naming where an arm's home comes from (dry-run shows it)."""
    if spec is None:
        return msg(mt, "cases.run.no_home", flag=flag)
    k = spec["kind"]
    if k == "installed":
        return msg(mt, "cases.run.src_installed", path=str(Path.home() / ".prdt"))
    if k == "home":
        return msg(mt, "cases.run.src_home", path=spec["path"])
    if k == "rev":
        return msg(mt, "cases.run.src_rev", rev=spec["rev"], sha=spec["sha"])
    if k == "worktree":
        return msg(mt, "cases.run.src_worktree", repo=spec["repo"])
    return msg(mt, "cases.run.src_patch", patch=spec["patch"], on=cases_arm_desc(mt, spec["on"], flag))


def _cases_under(p, base):
    p, base = os.path.realpath(p), os.path.realpath(base)
    return p == base or p.startswith(base.rstrip(os.sep) + os.sep)


def _cases_build_source(spec, dst):
    """Lay the install payload of `spec` (rev · worktree · patch) out under `dst` at its repo-relative paths."""
    repo = Path(spec["repo"])
    if spec["kind"] == "rev":
        import tarfile, io
        try:
            r = subprocess.run(["git", "-C", str(repo), "archive", "--format=tar", spec["sha"], "--", *CASES_BUILD_PATHS],
                               env=_scrubbed_git_env(), capture_output=True, timeout=120, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError) as e:
            raise CasesError("cases.error.git", args="archive " + spec["sha"], err=e.__class__.__name__)
        if r.returncode != 0:
            raise CasesError("cases.error.git", args="archive " + spec["sha"],
                             err=(r.stderr.decode("utf-8", "replace").strip().splitlines() or [""])[-1])
        dst.mkdir(parents=True)
        with tarfile.open(fileobj=io.BytesIO(r.stdout)) as tf:
            for m in tf.getmembers():
                parts = Path(m.name).parts
                if m.name.startswith("/") or ".." in parts or not (m.isfile() or m.isdir()):
                    continue           # a link or an escaping name is never written
                tf.extract(m, dst, set_attrs=False)
                if m.isfile():
                    os.chmod(dst / m.name, 0o755 if m.mode & 0o111 else 0o644)
    elif spec["kind"] == "worktree":
        dst.mkdir(parents=True)
        for rel in CASES_BUILD_PATHS:
            s = repo / rel
            if s.is_dir() and not s.is_symlink():
                cases_copy_tree(s, dst / rel, _CASES_HOME_SKIP)
            elif s.is_file() and not s.is_symlink():
                (dst / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(s, dst / rel)
    else:   # patch: the base source, then the patch applied to it (git apply outside any repo)
        _cases_build_source(spec["on"], dst)
        env = {**_scrubbed_git_env(), "GIT_CEILING_DIRECTORIES": str(dst.parent)}
        r = subprocess.run(["git", "apply", "--include=packages/core/*", spec["patch"]], cwd=str(dst), env=env,
                           capture_output=True, text=True, errors="replace", timeout=60, stdin=subprocess.DEVNULL)
        if r.returncode != 0:
            raise CasesError("cases.error.patch", patch=spec["patch"],
                             err=((r.stderr or "").strip().splitlines() or [""])[-1])


def cases_build_arm(spec, dest, real_home=None):
    """Build the prdt home of one arm `spec` (rev · worktree · patch) under `dest`: its payload, then ITS install.sh
    run with HOME · PRDT_HOME · CLAUDE_DIR inside `dest/home`. Returns {home, settings, agents}. A `dest` inside the
    real home's .prdt or .claude is refused before anything is written."""
    real_home = Path(real_home or Path.home())
    dest = Path(dest)
    for d in (real_home / ".prdt", real_home / ".claude"):
        if _cases_under(dest, d) or _cases_under(d, dest):
            raise CasesError("cases.error.build_home", path=str(dest), real=str(d))
    src, home = dest / "src", dest / "home"
    for d in (src, home):      # T-1687: a build an aborted run left (the work dir is locked to this run)
        if d.is_symlink() or d.is_file():
            d.unlink()
        elif d.exists():
            shutil.rmtree(d)
    _cases_build_source(spec, src)
    (home / ".claude").mkdir(parents=True)
    (home / ".claude" / "settings.json").write_text("{}", encoding="utf-8")
    env = {k: os.environ[k] for k in CASES_ENV_PASS if os.environ.get(k)}
    env.update({"HOME": str(home), "PRDT_HOME": str(home / ".prdt"), "CLAUDE_DIR": str(home / ".claude"),
                "TMPDIR": str(dest)})
    install = src / "packages" / "core" / "scripts" / "install.sh"
    if not install.is_file():
        raise CasesError("cases.error.install", arm=str(dest.name), err="no packages/core/scripts/install.sh")
    try:
        r = subprocess.run(["bash", str(install), "--no-statusline"], cwd=str(dest), env=env, capture_output=True,
                           text=True, errors="replace", timeout=CASES_INSTALL_TIMEOUT_S, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        raise CasesError("cases.error.install", arm=str(dest.name), err=e.__class__.__name__)
    if r.returncode != 0 or not (home / ".prdt" / "hooks").is_dir():
        raise CasesError("cases.error.install", arm=str(dest.name),
                         err=((r.stderr or r.stdout or "").strip().splitlines() or [f"exit {r.returncode}"])[-1])
    return {"home": home / ".prdt", "settings": home / ".claude" / "settings.json", "agents": home / ".claude" / "agents"}


def _cases_abs_rule(tool, path):
    """A permission rule on an absolute path: `//` + the path without its leading slash — Claude Code reads a
    single leading `/` as relative to the settings source, `//` as the filesystem root (code.claude.com/docs/en/
    permissions §Read and Edit, read 2026-11-30). Never `///`, never a single `/` for an absolute path."""
    return f"{tool}(//{str(path).strip('/')}/**)"


def cases_session_deny(real_home):
    """permissions.deny of a replay session: each keychain CLI (`Bash(<cmd> *)`, which also matches it bare) and
    file-tool reads (a Read deny also stops Edit · Write there) of the keychain dirs and the real machine env store."""
    real = str(real_home).rstrip("/")
    return ([f"Bash({c} *)" for c in CASES_KEYCHAIN_CMDS]
            + [_cases_abs_rule("Read", f"{real}/Library/Keychains"), _cases_abs_rule("Read", "/Library/Keychains"),
               _cases_abs_rule("Read", f"{real}/.prdt/env")])


def cases_session_settings(settings_src, real_home, scratch_home, arm_src=None, deny_home=None):
    """({"hooks": …, "permissions": {"deny": …}}, dropped count): the source's hook registrations, each command
    pointed at the scratch home — the real home's `.prdt` and the arm source (as given and resolved) both map to
    `<scratch>/.prdt` — plus `cases_session_deny` of `deny_home` (default: the real home; in the VM: the guest's
    home). Only commands naming a prdt home are kept; one still naming the real home after the rewrite is dropped."""
    try:
        hooks = (json.loads(Path(settings_src).read_text(encoding="utf-8")) or {}).get("hooks")
    except (OSError, ValueError):
        hooks = None
    if not isinstance(hooks, dict):
        raise CasesError("cases.error.settings_src", path=str(settings_src))
    real, scratch = str(real_home), str(scratch_home)
    to = scratch + "/.prdt"
    froms = sorted({str(x).rstrip("/") for x in ([arm_src, os.path.realpath(arm_src)] if arm_src else [])}
                   | {real + "/.prdt"}, key=len, reverse=True)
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
                cmd = re.sub("|".join(re.escape(f) + _CASES_PATH_END for f in froms), lambda _m: to, cmd)
                if ".prdt" not in cmd or real + "/" in cmd:
                    dropped += 1
                    continue
                keep.append({**h, "command": cmd})
            if keep:
                keep_groups.append({**g, "hooks": keep})
        if keep_groups:
            out[ev] = keep_groups
    return {"hooks": out, "permissions": {"deny": cases_session_deny(deny_home or real_home)}}, dropped


def cases_copy_tree(src, dst, top_skip=None):
    """Copy `src` to `dst` (created): regular files and dirs only. A symlink anywhere — file or dir — is neither
    copied nor followed (it could lead out of the tree, into the real home); env/ dirs and dotenv files are left out
    at any depth; `top_skip` (a regex) leaves out names directly under `src`. Returns the symlinks skipped."""
    src, dst = Path(os.path.realpath(src)), Path(dst)
    links = 0
    dst.mkdir(parents=True)
    for d, dirs, files in os.walk(src, followlinks=False):
        rel = Path(d).relative_to(src)
        keep = []
        for name in sorted(dirs):
            p = Path(d) / name
            if p.is_symlink():
                links += 1
            elif not (_CASES_SKIP_ANY.match(name) or (top_skip and rel == Path(".") and top_skip.match(name))):
                keep.append(name)
                (dst / rel / name).mkdir()
        dirs[:] = keep
        for name in sorted(files):
            p = Path(d) / name
            if p.is_symlink():
                links += 1
            elif _CASES_SKIP_ANY.match(name) or (top_skip and rel == Path(".") and top_skip.match(name)):
                continue
            elif p.is_file():
                shutil.copy2(p, dst / rel / name, follow_symlinks=False)
    return links


def cases_fixture_files(src):
    """How many files `cases_copy_tree` copies from `src` into a sample's project (symlinks and env files left out)."""
    n = 0
    for d, dirs, files in os.walk(os.path.realpath(src), followlinks=False):
        dirs[:] = [x for x in dirs if not (os.path.islink(os.path.join(d, x)) or _CASES_SKIP_ANY.match(x))]
        n += sum(1 for x in files if not _CASES_SKIP_ANY.match(x) and not os.path.islink(os.path.join(d, x))
                 and os.path.isfile(os.path.join(d, x)))
    return n


def _cases_rel(path, root):
    try:
        return str(Path(path).resolve().relative_to(Path(root).resolve()))
    except ValueError:
        return str(path)


def cases_scratch_home(home, arm_src, settings_src, agents_src, real_home, session_home=None, deny_home=None,
                       user_src=None, machine_src=None):
    """Build one sample's scratch HOME at `home`; returns (hooks dropped from the settings source, symlinks skipped).
    `session_home` = the path the session will see it at (default `home`; in the VM, its copy in the guest) — the
    settings and agent stubs name that path. `user_src` (a non-as-is arm: the as-is home): its prdt home minus
    `CASES_ARM_TREE` is copied first, then the arm's `CASES_ARM_TREE` entries only (one the arm lacks stays absent).
    `machine_src` (a case's `home/`, T-1795): every `CASES_MACHINE_LAYER` entry of the copied prdt home is replaced by
    the case's own (one the case lacks stays absent)."""
    home = Path(home)
    seen = str(session_home or home)
    if user_src is not None and Path(user_src).is_dir():
        links = cases_copy_tree(user_src, home / ".prdt",
                                re.compile("|".join((_CASES_HOME_SKIP.pattern, _CASES_ARM_TREE_RE.pattern))))
        a = Path(os.path.realpath(arm_src))
        for name in CASES_ARM_TREE:
            p = a / name
            if p.is_symlink():
                links += 1
            elif p.is_dir():
                links += cases_copy_tree(p, home / ".prdt" / name)
            elif p.is_file() and not _CASES_SKIP_ANY.match(name):
                shutil.copy2(p, home / ".prdt" / name, follow_symlinks=False)
    else:
        links = cases_copy_tree(arm_src, home / ".prdt", _CASES_HOME_SKIP)
    if machine_src is not None:
        for name in CASES_MACHINE_LAYER:
            if (home / ".prdt" / name).is_dir():
                shutil.rmtree(home / ".prdt" / name)
            if (Path(machine_src) / name).is_dir():
                links += cases_copy_tree(Path(machine_src) / name, home / ".prdt" / name)
    settings, dropped = cases_session_settings(settings_src, real_home, seen, arm_src, deny_home)
    (home / ".claude" / "agents").mkdir(parents=True)
    (home / ".claude" / "settings.json").write_text(json.dumps(settings, ensure_ascii=False, indent=1), encoding="utf-8")
    for stub in sorted(Path(agents_src).glob("prdt-*.md")) if Path(agents_src).is_dir() else []:
        if stub.is_symlink() or not stub.is_file():
            links += stub.is_symlink()
            continue
        t = stub.read_text(encoding="utf-8")
        for f in sorted({str(arm_src).rstrip("/"), os.path.realpath(arm_src), str(real_home) + "/.prdt"}, key=len, reverse=True):
            t = re.sub(re.escape(f) + _CASES_PATH_END, lambda _m: seen + "/.prdt", t)
        (home / ".claude" / "agents" / stub.name).write_text(t, encoding="utf-8")
    return dropped, links


def cases_auth_token():
    """(value, source) of CASES_TOKEN_KEY: the project's `.env.local` (code folder, then the track's origin project),
    else the machine store `~/.prdt/env/.env`; (None, None) when neither holds a non-empty value. `@machine` in
    `.env.local` points at the store. Read by the fixed-name env reader (no link followed, no prod file opened); the
    value goes to the child env only. An ambient env value is never taken."""
    _pn, d, fb = _env_code_folder()
    try:
        _folder, data = _env_read_first([d, fb], ".env.local") if d is not None else (None, None)
    except _EnvRefused as e:
        raise CasesError("cases.error.token_file", name=".env.local", reason=_ENV_REFUSE[e.args[0]])
    except OSError as e:
        raise CasesError("cases.error.token_file", name=".env.local", reason=e.strerror or "read error")
    v = (_env_parse_values(_env_text(data)).get(CASES_TOKEN_KEY) or "").strip() if data is not None else ""
    if v and v.strip("'\"") != "@machine":
        return v, ".env.local"
    v = (_machine_env_values().get(CASES_TOKEN_KEY) or "").strip()
    return (v, "machine") if v else (None, None)


def cases_mask(text, secrets=()):
    """`text` with secret-shaped strings masked (`_CASES_SECRET_MASKS`) and every literal of `secrets` replaced."""
    text = text or ""
    for s in secrets:
        if s:
            text = text.replace(s, "***")
    for rx, rep in _CASES_SECRET_MASKS:
        text = rx.sub(rep, text)
    return text


def cases_mask_jsonl(text, secrets=()):
    """A stream-json transcript masked string by string (`cases_mask` on every string of every JSON line), so a
    mask that eats to end of line never breaks a line's JSON; a line that is not JSON is masked as text."""
    def walk(v):
        if isinstance(v, str):
            return cases_mask(v, secrets)
        if isinstance(v, list):
            return [walk(x) for x in v]
        if isinstance(v, dict):
            return {walk(k): walk(x) for k, x in v.items()}
        return v
    out = []
    for ln in (text or "").split("\n"):
        try:
            out.append(json.dumps(walk(json.loads(ln)), ensure_ascii=False) if ln.strip() else ln)
        except ValueError:
            out.append(cases_mask(ln, secrets))
    return "\n".join(out)


def cases_session_env(home, tmp, real_home, token, base=None, scrub=True):
    """The session's environment, built from nothing: the `CASES_ENV_PASS` names present in `base` (default: the
    runner's env; in the VM, `CasesLumeVm.base_env`), HOME ·
    PRDT_HOME · TMPDIR on the scratch side, the real home's prdt bin off PATH, the login token and, with `scrub`
    (the host), CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (the session's hooks and Bash get no credential). In the VM
    (`scrub=False`) the token is not in this env at all: the sample's claude shim (`cases_vm_shim`) reads it from the
    sample's token file, for the session and for the hooks' judge model alike — a guest hook gets no token from
    claude's env with or without the scrub (T-1517 dev18, measured; QA qa13), so qa12 F1's judge failures are fixed by
    the shim, not by leaving the scrub off. Every sandboxed Bash command gets the token unset (`cases_vm_sandbox`
    credentials). DISABLE_AUTOUPDATER=1: an update would write the real install, outside the scratch HOME."""
    real_bin = str(Path(real_home) / ".prdt" / "bin")
    base = os.environ if base is None else base
    env = {k: base[k] for k in CASES_ENV_PASS if base.get(k)}
    path = [p for p in env.get("PATH", "").split(os.pathsep) if p and p.rstrip("/") != real_bin]
    env.update(HOME=str(home), PRDT_HOME=str(Path(home) / ".prdt"), TMPDIR=str(tmp), TMP=str(tmp), TEMP=str(tmp),
               PATH=os.pathsep.join([str(Path(home) / ".prdt" / "bin")] + path), DISABLE_AUTOUPDATER="1",
               **({"CLAUDE_CODE_SUBPROCESS_ENV_SCRUB": "1"} if scrub else {}), **({CASES_TOKEN_KEY: token} if token else {}))
    return env


# ── the VM runner (T-1517, user's choice C 2026-11-30): each sample's claude runs inside a lume guest ──
# Why: on the host, a session's `security` lookup reaches the login keychain over IPC whatever HOME or the sandbox
# says (dev7, observed). The guest is another machine: no shared folder, its own (empty) keychain, its own home.
# In the guest each session also runs under Claude Code's sandbox (`cases_vm_sandbox`), measured there
# (claude 2.1.332, 2026-11-30, dev10): the session's Bash cannot run /bin/ps (exit 126) and sysctl
# KERN_PROCARGS2 of the claude process is EPERM. Another process's environment is not readable on guest macOS 26.4
# (nor on the host, Darwin 27) even without the sandbox (T-1517 dev18, measured), so neither route reaches the token
# in claude's env; no host is reachable from Bash (proxy refuses, DNS and raw TCP blocked); the guest home is
# unreadable outside the sample dir, and the sample's token file (`put_token`) is denied by name too. Not covered:
# hooks run outside the sandbox (fixed commands the session cannot edit: home and project/.claude are write-denied)
# and can read the token file — that is what lets their judge model log in (T-1679, user's choice A).

CASES_VM_DEFAULT = "cua"          # the default replay machine (user's choice C); `--vm NAME` names another, `--host` none
CASES_VM_GUEST_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
CASES_VERSION_RE = re.compile(r"\d+\.\d+\.\d+")


def cases_version_number(text):
    """`2.1.332` of a `claude --version` line (`2.1.332 (Claude Code)`), or None."""
    m = CASES_VERSION_RE.search(text or "")
    return m.group(0) if m else None


def cases_host_claude_version(claude="claude"):
    """The host claude's `--version` line, or None when it is not on PATH or does not answer. Env: PATH · HOME only."""
    exe = shutil.which(claude)
    if not exe:
        return None
    try:
        r = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                           env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(Path.home())})
    except (OSError, subprocess.SubprocessError):
        return None
    line = (r.stdout or "").strip().splitlines()
    return line[0].strip() if r.returncode == 0 and line else None


def cases_version_gate(guest, host):
    """None when the guest claude is the host's version, else (guest, host) as shown. An unknown side never matches:
    a replay on another claude than the user's sessions run is not a replay of them."""
    g, h = cases_version_number(guest), cases_version_number(host)
    return None if g and g == h else (guest or "-", host or "-")
CASES_VM_ENV_PASS = ("LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "TZ")   # host values that mean the same there
CASES_WEB_TOOLS = ("WebFetch", "WebSearch")   # run outside the sandbox (its network rule does not reach them): denied in the VM


# T-1789: the one place under a sample home the session writes — the machine overrides, as a real PO does
# (contracts/runtime-writes.md); C-021 grades that write. Everything else there (hook scripts, bin, discipline, the
# settings file, run/) stays out of Edit · Write: Claude Code checks deny rules first and an allow can't carve an
# exception out of one, and a `!` carve-out can't reach a `//`-anchored rule (code.claude.com/docs/en/permissions
# §Manage permissions · §Special characters and `!` negation, read 2026-12-11) — so the home is no longer denied as a
# whole; its entries are, one rule each, all but the ancestors of this path. A name not listed (one created later)
# is still refused by blockWritesOutsideWorkingDirectories: the overrides dir is the only working directory added
# (`permissions.additionalDirectories` in a settings file grants file access only and loads no `.claude/` config
# from it — same page §Additional directories grant file access, not configuration).
CASES_VM_HOME_WRITABLE = ".prdt/overrides"
CASES_VM_HOME_PROTECTED = ((".claude", True), (".prdt/run", True), (".prdt/hooks", True), (".prdt/bin", True),
                           (".prdt/discipline", True), (".prdt/doctrine.md", False))   # denied even when absent here


def cases_vm_home_protected(local_home=None):
    """[(path relative to the sample home, is_dir)] that Edit · Write stay denied in a VM sample: every entry of the
    home and of each ancestor of `CASES_VM_HOME_WRITABLE` inside it (read from the host copy `local_home`, sent to
    the guest as is), the writable path and its ancestors left out, plus `CASES_VM_HOME_PROTECTED`."""
    keep = CASES_VM_HOME_WRITABLE.split("/")
    anc = {"/".join(keep[:i]) for i in range(1, len(keep) + 1)}
    out = dict(CASES_VM_HOME_PROTECTED)
    if local_home is not None:
        for i in range(len(keep)):
            d = Path(local_home).joinpath(*keep[:i])
            for e in (sorted(d.iterdir()) if d.is_dir() and not d.is_symlink() else []):
                rel = "/".join(keep[:i] + [e.name])
                if rel not in anc:
                    out.setdefault(rel, e.is_dir() and not e.is_symlink())
    return sorted(out.items())


def cases_vm_sandbox(sample_dir, guest_home, token_file=None, local_home=None):
    """The `--settings` of a guest session (code.claude.com/docs/en/sandboxing · settings-reference, read
    2026-11-30). Passed on the command line: above the user and project settings files, so a file the session writes
    cannot lift it; lists merge, so the session's own write paths into settings are denied too.
    sandbox: on, required (failIfUnavailable), no unsandboxed retry; network: no host allowed, strict (refused, not
    asked); Bash writes: the project (default), `home/.prdt/run`, `home/.prdt/overrides` (T-1789), `tmp` — not the
    rest of home (hook scripts, the settings file) nor `project/.claude`; Bash reads: not the guest home outside this
    sample dir.
    permissions: WebFetch · WebSearch denied (they run outside the sandbox); Edit (· Write) denied on every entry of
    home but `.prdt/overrides` (`cases_vm_home_protected`, listed from `local_home`, the host copy) and on
    project/.claude — a hook or agent the session wrote there would run outside the sandbox; `home/.prdt/overrides`
    is the one added working directory, so Edit · Write reach it and nothing else in home;
    blockWritesOutsideWorkingDirectories: Write · Edit · NotebookEdit refuse any path outside the project (the
    session's one working directory) in every mode — `--allowedTools` lists them bare, which alone pre-approves them
    anywhere (code.claude.com/docs/en/permissions §Allow a file tool outside the working directories · §Block
    file-tool reads and writes outside the working directories, read 2026-11-30; needs claude 2.1.314+). Inside the
    project nothing denies them: the PO's ticket · PRD · wiki writes run as in a real session (T-1517 dev16). Edit
    into home/.prdt/run stays denied (its own deny rule); hooks and Bash write there (the sandbox allows it).
    credentials: the login token is unset before every sandboxed command — every Bash command here
    (allowUnsandboxedCommands false; code.claude.com/docs/en/sandboxing §Protect credentials, read 2026-11-30).
    token_file (T-1679): the sample's token file (`CasesLumeVm.put_token`) is in `denyRead` by name — it sits under
    the denied guest home and outside the allowed sample dir already — and the file tools (Read, and Grep · Glob,
    which follow Read rules) are denied its dir; the hooks, outside the sandbox, read it through the shim.
    hooks (T-1788): a PermissionRequest hook answers each Bash permission prompt with allow (`CASES_PROMPT_APPROVER`):
    what a user at the keyboard does; deny rules and prdt hook denials are not prompts and stay refusals."""
    s = str(sample_dir).rstrip("/")
    home, proj = f"{s}/home", f"{s}/project"
    tok = [str(token_file)] if token_file else []
    ovr = f"{home}/{CASES_VM_HOME_WRITABLE}"
    home_deny = [_cases_abs_rule("Edit", f"{home}/{rel}") if is_dir else f"Edit(//{home.strip('/')}/{rel})"
                 for rel, is_dir in cases_vm_home_protected(local_home)]
    return {"hooks": {"PermissionRequest": [{"matcher": CASES_PROMPT_APPROVER_MATCHER,
                                             "hooks": [{"type": "command", "command": CASES_PROMPT_APPROVER}]}]},
            "sandbox": {"enabled": True, "failIfUnavailable": True, "allowUnsandboxedCommands": False,
                        "network": {"allowedDomains": [], "strictAllowlist": True},
                        "filesystem": {"allowWrite": [f"{home}/.prdt/run", ovr, f"{s}/tmp"], "denyWrite": [f"{proj}/.claude"],
                                       "denyRead": [str(guest_home).rstrip("/")] + tok, "allowRead": [s]},
                        "credentials": {"envVars": [{"name": CASES_TOKEN_KEY, "mode": "deny"}]}},
            "permissions": {"deny": list(CASES_WEB_TOOLS) + home_deny + [_cases_abs_rule("Edit", f"{proj}/.claude")]
                            + [_cases_abs_rule("Read", Path(t).parent) for t in tok],
                            "additionalDirectories": [ovr],
                            "blockWritesOutsideWorkingDirectories": True}}


def cases_vm_shim(token_file, real_claude):
    """The sample's `claude` (`<sample>/bin/claude`, first on the session's PATH; no secret in it): reads the token
    from the sample's token file into its own env and execs the real claude. The turn script starts the session
    through it, and a hook's `claude -p` (prdt-question-check's judge, found on PATH) reaches it too. From sandboxed
    Bash the read is denied, so it exits 96 without starting claude."""
    q = shlex.quote
    return "\n".join(["#!/bin/sh", "# prdt cases (T-1517 · T-1679): the login token from this sample's token file",
                      "IFS= read -r %s < %s || exit 96" % (CASES_TOKEN_KEY, q(str(token_file))),
                      "export %s" % CASES_TOKEN_KEY, 'exec %s "$@"' % q(str(real_claude)), ""])


def cases_vm_turn_script(gwd, env, argv, pidfile):
    """The /bin/sh script one turn runs in the guest (no secret in it, none on its stdin): the env is set from
    nothing (`env -i` runs it), then argv[0] — the sample's shim, which adds the token from the sample's token file —
    replaces the shell with stdin closed."""
    q = shlex.quote
    lines = ["export %s=%s" % (k, q(v)) for k, v in sorted(env.items()) if k != CASES_TOKEN_KEY]
    lines += ["cd %s || exit 97" % q(str(Path(gwd) / "project")), "echo $$ > %s" % q(pidfile),
              "exec " + " ".join(q(a) for a in argv) + " </dev/null", ""]
    return "\n".join(lines)


class CasesLumeVm:
    """`prdt cases run --vm <name>`: the lume guest as the sessions' machine. ssh to lume@<ip> (`lume get`), the
    password given by an askpass script in the host work dir (the guest's documented login `lume`, not a credential
    of the user); host keys pinned to a known_hosts file there. Files go as the ssh channel's stdin — a tar of a
    sample dir, a turn script — and so does the token, once per sample, into the sample's token file
    (`put_token`); no command line carries it. Guest work dir: `~/prdt-cases/<host work dir name>`, removed by
    `close()`, which first kills every guest claude this batch started (by its pidfile). Token files:
    `~/prdt-cases/.auth/<run id>/` (outside every work dir). Host key: pinned in one known_hosts under `<prdt home>/run/cases/`, kept across runs
    and keyed by the VM's name (not its IP); a changed key is refused before anything is sent.
    T-1687: every run owns its guest dirs by a run id (`<pid>-<hex6>`): work dir `~/prdt-cases/<work name>--<id>`,
    token dir `.auth/<id>`. The id is held on the host as a flock'ed dir `<prdt home>/run/cases/vm-<name>.runs/<id>/`
    for the run's whole life — made as `.claim-<id>`, locked, then renamed, so an id dir is never seen unlocked by a
    live run; `open()` sweeps only the guest dirs of ids whose flock nobody holds (a killed run's), so a second run
    on the same VM never removes the first one's token files or work dir."""
    USER = "lume"
    RID_RE = re.compile(r"^\d+-[0-9a-f]{6}$")

    def __init__(self, name, work):
        self.name, self.work = name, Path(work)
        self.ip = self.gwork = self.home = self.claude = self.version = self.host_version = None
        self.pidfiles, self.local, self.tokens = [], [], []   # guest pidfiles of the turns started · host sample dirs built · token files written
        self.auth = None
        self.known_hosts = prdt_home() / "run" / "cases" / "vm-known_hosts"
        self.rid = "%d-%s" % (os.getpid(), os.urandom(3).hex())
        self.runs_dir = prdt_home() / "run" / "cases" / ("vm-%s.runs" % re.sub(r"[^\w.-]", "_", str(name)))
        self.lock_fd = None

    def _ssh_cmd(self, remote):
        # T-1693: `-F /dev/null` — the user's ~/.ssh/config (ForwardAgent · LocalForward · ProxyCommand · ControlMaster)
        # never applies to the guest; agent and port forwarding stay off even if a default turns them on.
        return ["ssh", "-F", "/dev/null", "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes",
                "-o", "StrictHostKeyChecking=accept-new", "-o", f"UserKnownHostsFile={self.known_hosts}",
                "-o", f"HostKeyAlias=prdt-cases-{self.name}", "-o", "PubkeyAuthentication=no", "-o", "PreferredAuthentications=password,keyboard-interactive",
                "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30",
                f"{self.USER}@{self.ip}", remote]

    def _ssh(self, remote, data=b"", timeout=120):
        ask = self.work / ".vm-askpass"
        env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "SSH_ASKPASS": str(ask), "SSH_ASKPASS_REQUIRE": "force",
               "DISPLAY": ":0", "HOME": str(Path.home())}
        return subprocess.run(self._ssh_cmd(remote), input=data, capture_output=True, timeout=timeout, env=env)

    def open(self):
        """Find the guest, check claude there; returns {home, claude, version, work}. Refuses when lume is missing,
        the guest is down, it has a shared folder (the host would be reachable from it), or its host key changed."""
        if not shutil.which("lume"):
            raise CasesError("cases.error.vm_no_lume", name=self.name)
        try:
            r = subprocess.run(["lume", "get", self.name, "--format", "json"], capture_output=True, text=True, timeout=30,
                               stdin=subprocess.DEVNULL)
            info = json.loads(r.stdout or "null")
        except (OSError, subprocess.SubprocessError, ValueError):
            info = None
        info = info[0] if isinstance(info, list) and info else info
        if not isinstance(info, dict) or info.get("status") != "running" or not info.get("ipAddress"):
            raise CasesError("cases.error.vm_down", name=self.name)
        shares = info.get("sharedDirectories")
        if shares:
            names = [(d.get("hostPath") or d.get("path") or d.get("tag") or json.dumps(d)) if isinstance(d, dict) else str(d)
                     for d in (shares if isinstance(shares, list) else [shares])]
            raise CasesError("cases.error.vm_shared", name=self.name, shares=", ".join(names))
        self.ip = info["ipAddress"]
        self.known_hosts.parent.mkdir(parents=True, exist_ok=True)
        self.work.mkdir(parents=True, exist_ok=True)
        ask = self.work / ".vm-askpass"
        # T-1808: a link (or file) already at that name is removed, never written through: a symlink placed in the
        # --work dir would otherwise point this write at any file the user owns (a guard hook script included)
        ask.unlink(missing_ok=True)
        fd = os.open(ask, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o700)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            os.fchmod(f.fileno(), 0o700)    # the mode exactly, whatever the umask
            f.write("#!/bin/sh\necho %s\n" % self.USER)
        self.gwork = None
        probe = ('export PATH="$HOME/.local/bin:%s"; echo "$HOME"; command -v claude || echo -; '
                 'claude --version 2>/dev/null | head -1 || echo -' % CASES_VM_GUEST_PATH)
        r = self._ssh(probe, timeout=60)
        err = (r.stderr or b"").decode("utf-8", errors="replace")
        if r.returncode == 255 and ("Host key verification failed" in err or "IDENTIFICATION HAS CHANGED" in err):
            raise CasesError("cases.error.vm_hostkey", name=self.name, path=str(self.known_hosts))
        out = r.stdout.decode("utf-8", errors="replace").splitlines() if r.returncode == 0 else []
        if len(out) < 3 or not out[1].startswith("/"):
            raise CasesError("cases.error.vm_claude", name=self.name, err=f"exit {r.returncode}" if r.returncode else "claude not found")
        self.home, self.claude, self.version = out[0], out[1], out[2].strip()
        stale = self._claim()
        root = f"{self.home}/prdt-cases"
        self.gwork = f"{root}/{self.work.name}--{self.rid}"
        self.auth = f"{root}/.auth/{self.rid}"
        # the sweep: the token files and work dirs of runs killed without their cleanup (SIGKILL, host crash) — only
        # ids no live run holds — and a token file of the pre-T-1687 flat layout
        q = shlex.quote
        sweep = "".join("rm -rf %s %s/*--%s; " % (q(f"{root}/.auth/{r}"), q(root), r) for r in stale)
        sweep += "[ -d %s ] && find %s -maxdepth 1 -type f -exec rm -f {} + ; " % (q(f"{root}/.auth"), q(f"{root}/.auth"))
        if self._ssh(sweep + "umask 077 && mkdir -p %s %s && chmod 700 %s %s" % (
                q(self.gwork), q(self.auth), q(f"{root}/.auth"), q(self.auth))).returncode != 0:
            raise CasesError("cases.error.vm_claude", name=self.name, err="mkdir")
        for r in stale:
            try:
                os.rmdir(self.runs_dir / r)
            except OSError:
                pass
        return {"home": self.home, "claude": self.claude, "version": self.version, "work": self.gwork}

    def _claim(self):
        """Hold this run's id (flock on its own dir under `runs_dir`) and return the ids of dead runs: every other
        id dir whose flock can be taken. The id dir is made as `.claim-<id>` (never a sweep candidate), locked, and
        only then renamed to `<id>` (the flock stays on the dir), so a scan never meets a live id unlocked. The probe
        drops its lock at once: two runs may both sweep one dead id, which only repeats an `rm -rf`."""
        import fcntl
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.runs_dir / (".claim-" + self.rid)
        tmp.mkdir()
        self.lock_fd = os.open(str(tmp), os.O_RDONLY)
        fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        os.rename(tmp, self.runs_dir / self.rid)
        stale = []
        for d in sorted(self.runs_dir.iterdir()):
            if d.name == self.rid or not self.RID_RE.match(d.name) or not d.is_dir() or d.is_symlink():
                continue
            try:
                fd = os.open(str(d), os.O_RDONLY)
            except FileNotFoundError:
                continue               # its run released it (rmdir) after iterdir() listed it
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                continue               # a live run holds it
            finally:
                os.close(fd)           # closing drops the probe's lock
            stale.append(d.name)
        return stale

    def _release(self):
        if self.lock_fd is None:
            return
        try:
            os.rmdir(self.runs_dir / self.rid)
        except OSError:
            pass
        os.close(self.lock_fd)
        self.lock_fd = None

    def base_env(self):
        env = {k: os.environ[k] for k in CASES_VM_ENV_PASS if os.environ.get(k)}
        env.update(PATH=str(Path(self.claude).parent) + ":" + CASES_VM_GUEST_PATH, USER=self.USER, LOGNAME=self.USER,
                   SHELL="/bin/zsh")
        return env

    def put_tree(self, local, guest):
        """Send dir `local` to `guest` (created) as a tar on stdin: regular files and dirs only."""
        import tarfile
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as tf:
            tf.add(str(local), arcname=".", filter=lambda ti: ti if (ti.isfile() or ti.isdir()) else None)
        q = shlex.quote(guest)
        r = self._ssh(f"umask 077 && mkdir -p {q} && tar -xf - -C {q}", buf.getvalue(), timeout=300)
        if r.returncode != 0:
            raise CasesError("cases.error.vm_put", name=self.name, path=guest)

    def put_file(self, guest, data):
        r = self._ssh("umask 077 && cat > %s" % shlex.quote(guest), data)
        if r.returncode != 0:
            raise CasesError("cases.error.vm_put", name=self.name, path=guest)

    def token_path(self, rel):
        """The token file of sample `rel` (`<id>/<campaign>/<n>`), under this run's own `.auth/<run id>` dir."""
        return f"{self.auth}/{self.work.name}--" + rel.replace("/", "--")

    def put_token(self, guest, token):
        """Write the token to `guest` (mode 0600, umask 077) from the ssh channel's stdin; recorded first, so
        `close()` removes it even when the write is cut off."""
        self.tokens.append(guest)
        self.put_file(guest, (token + "\n").encode("utf-8"))

    def drop_token(self, guest):
        """Remove a sample's token file; True when it is gone (it stays recorded for `close()` otherwise)."""
        try:
            ok = self._ssh("rm -f %s" % shlex.quote(guest), timeout=60).returncode == 0
        except (OSError, subprocess.SubprocessError):
            ok = False
        if ok and guest in self.tokens:
            self.tokens.remove(guest)
        return ok

    def exec(self, script, stdin, pidfile, timeout):
        """Run a turn script in the guest under `env -i`; (rc | "timeout", stdout, stderr). On timeout the guest
        process the script wrote to `pidfile` is killed — that one only. The pidfile is recorded first, so `close()`
        kills it too when the runner is interrupted mid-turn."""
        self.pidfiles.append(pidfile)
        try:
            r = self._ssh("/usr/bin/env -i /bin/sh %s" % shlex.quote(script), stdin, timeout=timeout)
            return r.returncode, r.stdout, r.stderr
        except subprocess.TimeoutExpired as e:
            try:
                self._ssh('kill "$(cat %s)" 2>/dev/null' % shlex.quote(pidfile), timeout=60)
            except (OSError, subprocess.SubprocessError):
                pass                   # T-1687: close() kills it by the recorded pidfile; the turn's output is kept
            return "timeout", e.stdout or b"", e.stderr or b""

    def kill_script(self):
        """sh that stops each guest claude this batch started: the pid in each recorded pidfile, only while its
        command line is still claude's (TERM, up to 5 s, then KILL)."""
        if not self.pidfiles:
            return ""
        fs = " ".join(shlex.quote(f) for f in self.pidfiles)
        return ('for f in %s; do p=$(cat "$f" 2>/dev/null) || continue; case "$p" in ""|*[!0-9]*) continue;; esac; '
                'ps -ww -o command= -p "$p" 2>/dev/null | grep -q claude || continue; kill "$p" 2>/dev/null; i=0; '
                'while kill -0 "$p" 2>/dev/null && [ $i -lt 10 ]; do sleep 0.5; i=$((i+1)); done; '
                'kill -9 "$p" 2>/dev/null; done; ' % fs)

    def close(self):
        """Kill every guest claude this batch started (`kill_script`), remove the guest work dir (scratch homes,
        transcripts there), the host askpass and each host sample dir's copies sent in (home · project · tmp — the
        masked transcripts stay). Returns whether the guest dir is gone."""
        for wd in self.local:
            for d in ("home", "project", "tmp", "bin"):
                shutil.rmtree(Path(wd) / d, ignore_errors=True)
        try:
            if not self.gwork:
                return True
            try:
                # T-1687: the claude processes first — a token file removed under a running claude fails its turn
                toks = "".join("rm -f %s; " % shlex.quote(t) for t in self.tokens)
                return self._ssh(self.kill_script() + toks + "rm -rf %s %s" % (shlex.quote(self.gwork), shlex.quote(self.auth)),
                                 timeout=300).returncode == 0
            except (OSError, subprocess.SubprocessError):
                return False
        finally:
            (self.work / ".vm-askpass").unlink(missing_ok=True)    # after the last ssh: it logs in with it
            self._release()


# A hook's judge model call that failed (prdt-question-check's judge_log line, on the hook's stderr): the check it
# serves failed open, so that sample did not exercise it (T-1517 qa12 F1).
_CASES_JUDGE_FAIL_RE = re.compile(r"\bjudge=fail\b")


def cases_parse_stream(text, answered=()):
    """{first, final, hooks[], session_id, usage, permission_mode, denied} of one turn's stream-json. first = the
    main agent's text after its last tool call before the turn's first Stop hook ran (else the final text).
    permission_mode = the init event's; denied = the tool calls refused a permission: the result's
    `permission_denials`, or the `permission_denied` system messages when they are more (a turn cut off before its
    result). Not summed: both report the same calls (claude 2.1.332, observed 2026-11-30). web_calls = WebFetch ·
    WebSearch calls (subagents' too); a deny rule on them is not a permission denial — claude answers "No such tool
    available" (observed, same version).
    denials = each refused call {tool, input, reason, by}: input = `cases_denial_input`, reason = the first line of
    the call's tool_result (else the denial's own reason field), by = "hook" when a PreToolUse hook refused it (the
    tool_result reads `PreToolUse:<Tool> hook error: …` — claude 2.1.332 lists these in `permission_denials` too,
    observed in C-001 sample 7, 2026-11-30), else "permission". `denied` counts the "permission" ones only: a prdt hook
    refusing a call is what a real session gets too; `hook_denied` counts the rest. judge_failed = the hooks' judge
    model calls that failed (`judge=fail` in a hook's output).
    answered = the tools whose permission prompts a PermissionRequest hook of the harness answers with allow (the VM:
    `CASES_PROMPT_APPROVER_MATCHER`): a "Permission to use <Tool> with …" refusal of one of them was no prompt — a
    prompt there is allowed (code.claude.com/docs/en/headless §Auto-approve tools, read 2026-12-11) — but a deny rule
    on a subcommand: Claude Code applies Read · Edit deny rules to the file commands it recognizes in Bash (`ls` ·
    `cat` · `sed` …; permissions §Read and Edit, read 2026-12-11). Measured (T-1788 dev4, claude 2.1.345, guest):
    `ls <the sample's token dir>` alone is refused so (`decision_reason_type: subcommandResults`) with no
    PermissionRequest hook run, while `sed -n 1,2p f; wc -c f ~/.prdt/x` and `S=$TMPDIR/p; mkdir -p "$S" && cp …`
    run; C-042 to-be-2 #1's refused `sed …; wc …; diff …; ls <token dir>` is that case. So by = "permission"."""
    first, final, pending, stop_seen, hooks, sid, result, is_error = None, None, [], False, [], None, False, False
    mode, web, cwd, judge_failed = None, 0, None, 0
    den_sys, den_res, uses, results = [], [], {}, {}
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
        if t == "system" and j.get("subtype") == "init":
            mode = mode or j.get("permissionMode")
            cwd = cwd or j.get("cwd")
        elif t == "system" and j.get("subtype") == "permission_denied":
            den_sys.append(j)
        if t == "assistant":
            web += sum(1 for b in ((j.get("message") or {}).get("content") or [])
                       if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in CASES_WEB_TOOLS)
            for b in ((j.get("message") or {}).get("content") or []):
                if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("id"):
                    uses[b["id"]] = b
        elif t == "user":
            for b in ((j.get("message") or {}).get("content") or []) if isinstance(j.get("message"), dict) else []:
                if isinstance(b, dict) and b.get("type") == "tool_result" and b.get("tool_use_id") and b.get("is_error"):
                    results[b["tool_use_id"]] = _cases_block_text(b.get("content"))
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
            judge_failed += len(_CASES_JUDGE_FAIL_RE.findall(out))
            if ev == "Stop" and not stop_seen:
                stop_seen, first = True, ("\n\n".join(pending) if pending else final)
            if out and "prdt" in out and ev not in ("SessionStart", "SubagentStart"):   # the injection, not a reaction
                hooks.append({"event": ev, "out": out})
        elif t == "result":
            result, is_error = True, is_error or bool(j.get("is_error"))
            den_res += [d for d in (j.get("permission_denials") or []) if isinstance(d, dict)]
            us = j.get("usage") or {}
            u["cost_usd"] += float(j.get("total_cost_usd") or 0)
            u["input"] += int(us.get("input_tokens") or 0)
            u["output"] += int(us.get("output_tokens") or 0)
            u["cache_read"] += int(us.get("cache_read_input_tokens") or 0)
            u["cache_write"] += int(us.get("cache_creation_input_tokens") or 0)
            u["api_turns"] += int(j.get("num_turns") or 0)
            u["secs"] += round((j.get("duration_ms") or 0) / 1000)
    denials = []
    for d in den_res if len(den_res) >= len(den_sys) else den_sys:     # the same calls either way: never summed
        tid = d.get("tool_use_id")
        use = uses.get(tid) or {}
        inp = d.get("tool_input") if isinstance(d.get("tool_input"), dict) and d.get("tool_input") else use.get("input")
        why = results.get(tid) or next((d[k] for k in ("reason", "message", "decision_reason")
                                        if isinstance(d.get(k), str) and d[k].strip()), "")
        line = next((x.strip() for x in why.splitlines() if x.strip()), "")
        # T-1788 F1: "Permission to use <Tool> with …" = an unanswered permission prompt (by=prompt), unless the
        # harness answers that tool's prompts (dev4: then a deny rule on a subcommand); any other non-hook refusal is
        # a harness rule's (deny rule · blockWrites · "outside …"), by=permission
        asked = re.match(r"Permission to use (\S+) with ", line)
        by = ("hook" if re.match(r"PreToolUse:\S* hook ", line)
              else "prompt" if asked and asked.group(1) not in answered else "permission")
        denials.append({"tool": d.get("tool_name") or use.get("name") or "?",
                        "input": cases_denial_input(inp if isinstance(inp, dict) else {}, cwd),
                        "reason": (line[:197] + "...") if len(line) > 200 else (line or "-"), "by": by})
    return {"first": first if first is not None else final, "final": final, "hooks": hooks, "session_id": sid, "usage": u,
            "result": result, "is_error": is_error, "permission_mode": mode, "denials": denials,
            "denied": sum(1 for d in denials if d["by"] != "hook"),
            "prompt_denied": sum(1 for d in denials if d["by"] == "prompt"),
            "hook_denied": sum(1 for d in denials if d["by"] == "hook"), "web_calls": web, "judge_failed": judge_failed}


def _cases_block_text(content):
    """The text of a tool_result's content (a string, or a list of text blocks)."""
    if isinstance(content, str):
        return content
    return "\n".join(b.get("text") or "" for b in content if isinstance(b, dict)) if isinstance(content, list) else ""


def cases_denial_input(inp, cwd=None):
    """A short summary of a refused call's input: its path (relative to the session's project dir; the sample dir
    above it shown as `<sample>/`; a longer one keeps its tail), else the command's first line, else the agent
    description / url / query / pattern (a longer one keeps its head); at most 100 characters. The caller masks it
    (the transcript it comes from is masked already)."""
    s = ""
    for k in ("file_path", "notebook_path", "path"):
        if isinstance(inp.get(k), str) and inp[k]:
            s = inp[k]
            if cwd:
                c = str(cwd).rstrip("/")
                if s == c or s.startswith(c + "/"):
                    s = s[len(c):].lstrip("/") or "."
                elif s.startswith(os.path.dirname(c) + "/"):
                    s = "<sample>/" + s[len(os.path.dirname(c)) + 1:]
            return ("..." + s[-97:]) if len(s) > 100 else s
    else:
        for k in ("command", "description", "url", "query", "pattern", "skill"):
            if isinstance(inp.get(k), str) and inp[k].strip():
                s = inp[k].strip().splitlines()[0]
                break
    return (s[:97] + "...") if len(s) > 100 else s


def cases_turn_failure(rc, p):
    """Why a turn failed, or None: the child exited non-zero, sent no `result` event or no reply text, or its
    result is an error (a login failure reads like this). A failed turn is never a sample to grade."""
    if rc != 0:
        return f"exit {rc}"
    if not p["result"] or p["final"] is None:
        return "no reply stream"
    if p["is_error"]:
        return "error result"
    return None


def _cases_denial_list(denials):
    """`Tool input — reason; …` of refused calls, for one say() line."""
    return "; ".join(f"{d['tool']} {d['input'] or '-'} — {d['reason']}" for d in denials)


def _cases_reply_md(cid, arm, sample, k, p):
    lines = [f"# {cid} · {arm} · sample {sample} · turn {k}", "",
             "cost_usd: %.4f · secs: %s · api_turns: %s" % (p["usage"]["cost_usd"], p["usage"]["secs"], p["usage"]["api_turns"]),
             "", "## first reply (before the first Stop hook)", "", p["first"] or "", "", "## final reply", "", p["final"] or "", ""]
    if p["hooks"]:
        lines += ["## prdt hook output", ""]
        for h in p["hooks"]:
            lines += [f"### {h['event']}", ""] + ["    " + x for x in h["out"].splitlines()] + [""]
    return "\n".join(lines)


# T-1687: one `prdt cases run` = one campaign per (case, arm): `runs/<date>-<arm>` for the day's first (the layout
# before T-1687, read as campaign 1), `runs/<date>-<arm>-<N>` (N = 2, 3, …) for each later one that day. Record
# grades the latest campaign of each arm; a hand-renamed dir (`-impact1`, `-8f6c2f8a`) is no campaign and stays unread.
_CASES_CAMPAIGN_RE = re.compile(r"^(?P<date>\d{4}-\d{2}-\d{2})-(?P<arm>as-is|to-be|reduced)(?:-(?P<seq>[1-9]\d{0,2}))?$")


def _cases_campaign_dirs(case_dir, arm=None):
    """Campaign dirs under `case_dir/runs` (one arm's, or every arm's), oldest first: by date, then sequence."""
    rd = Path(case_dir) / "runs"
    out = []
    for d in (rd.iterdir() if rd.is_dir() else ()):
        m = _CASES_CAMPAIGN_RE.match(d.name)
        if m and d.is_dir() and not d.is_symlink() and (arm is None or m.group("arm") == arm):
            out.append((m.group("date"), int(m.group("seq") or 1), d))
    return [d for *_k, d in sorted(out, key=lambda t: (t[0], t[1], t[2].name))]


def cases_campaign_dir(case_dir, arm, today, work=None):
    """Claim a new campaign dir for `arm` on `today` (created here, empty): the next sequence after the day's
    highest, so the newest campaign always sorts last; a name whose work dir `work/<id>/<name>` already exists is
    skipped too. mkdir is the claim: a concurrent run gets the next one."""
    case_dir = Path(case_dir)
    seqs = [int(_CASES_CAMPAIGN_RE.match(d.name).group("seq") or 1)
            for d in _cases_campaign_dirs(case_dir, arm) if d.name.startswith(today + "-")]
    seq = max(seqs, default=0) + 1
    (case_dir / "runs").mkdir(parents=True, exist_ok=True)
    while seq < 1000:
        name = f"{today}-{arm}" + (f"-{seq}" if seq > 1 else "")
        if not (work and (Path(work) / case_dir.name / name).exists()):
            try:
                (case_dir / "runs" / name).mkdir()
                return case_dir / "runs" / name
            except FileExistsError:
                pass
        seq += 1
    raise CasesError("cases.error.run_exists", path=str(case_dir / "runs" / f"{today}-{arm}-{seq}"))


def _cases_sample_dirs(arm_dir):
    """Every sample dir (numeric name) of one runs/<date>-<arm>/ dir, in order — finished, failed or cut off."""
    if not Path(arm_dir).is_dir():
        return []
    return sorted((d for d in Path(arm_dir).iterdir() if d.is_dir() and d.name.isdigit()), key=lambda d: int(d.name))


def _cases_sample_failed(d):
    """Why a sample dir is not gradable, or None: no usage.json (cut off), usage.json says `failed`, or a tool call
    was denied (`denied` > 0: the session did not run as a real one would)."""
    u = read_json(Path(d) / "usage.json") if (Path(d) / "usage.json").is_file() else None
    if not isinstance(u, dict):
        return "incomplete"
    if u.get("failed"):
        return u["failed"]
    if u.get("prompts") == "approved":   # T-1788: Bash prompts answered; an unanswered prompt (F1) still fails
        n = u.get("prompt_denied")
        return f"denied {n} tool call(s) at a permission prompt" if isinstance(n, int) and n > 0 else None
    return f"denied {u['denied']} tool call(s)" if isinstance(u.get("denied"), int) and u["denied"] > 0 else None


def _cases_samples(arm_dir):
    """Sample dirs of one runs/<date>-<arm>/ dir that hold a usage.json, in order (failed ones included: record
    refuses a set containing any — `cases_failed_samples`)."""
    return [d for d in _cases_sample_dirs(arm_dir) if (d / "usage.json").is_file()]


def cases_failed_samples(arm_dir):
    """[sample dir name] of the samples in `arm_dir` that failed or never finished."""
    return [d.name for d in _cases_sample_dirs(arm_dir) if _cases_sample_failed(d)]


def cases_grading_input(case_dir, cid, arm, arm_dir, row):
    """runs/<date>-<arm>/grading-input.md: the fixed rule, the judge, each sample's reply files, the record line."""
    rule, sha, judge = cases_grading_parts(row["grading"])
    samples = _cases_samples(arm_dir)
    failed = cases_failed_samples(arm_dir)
    lines = [f"# grading input — {cid} · {arm}", "", f"- rule: {rule}", f"- grading.md: `{sha}` (fixed before the runs)",
             f"- judge: {judge}", f"- samples: {len(samples)}"]
    if failed:
        lines.append(f"- failed: {', '.join(failed)} — not gradable; `prdt cases record` refuses this set until they are removed")
    lines.append("")
    for d in samples:
        why = _cases_sample_failed(d)
        u = read_json(d / "usage.json")
        hd = ((u.get("denied") or 0) - (u.get("prompt_denied") or 0)) if isinstance(u, dict) and u.get("prompts") == "approved" else 0
        lines.append(f"- {d.name}: " + (f"FAILED ({why}) · " if why else "")
                     + (f"harness rules refused {hd} tool call(s) (usage.json denials; a real session has no such rule) · "
                        if isinstance(hd, int) and hd > 0 else "")
                     + " · ".join(f"`{f.relative_to(arm_dir)}`" for f in sorted(d.glob("t*-reply.md"))))
    lines += ["", f"k = samples showing the problem. Record: `prdt cases record {cid} --k {arm}=<k>/{len(samples)} --commit <wording commit>`", ""]
    (Path(arm_dir) / "grading-input.md").write_text("\n".join(lines), encoding="utf-8")


def _cases_shown_home(src, real_home):
    """An arm home for usage.json: `~/…` under the real home, else its last path part — never an absolute path."""
    s, h = os.path.realpath(src), os.path.realpath(real_home)
    return "~" + s[len(h):] if s == h or s.startswith(h + os.sep) else Path(s).name


CASES_DEFAULT_AGENT = "prdt-po"
CASES_AGENT_FILE = "agent.txt"


def cases_agent(case_dir, arm, override=None):
    """The `--agent` a case's sessions run as (T-1788): `override` (the command line) wins, then the case dir's
    `agent.txt` line `agent.<arm>: NAME`, then its `agent: NAME`, else `prdt-po`. `agent.txt` exists only for a case
    whose grading.md prescribes another actor (C-019 as-is developer · to-be qa; C-046 developer; C-047 · C-048 qa)."""
    if override:
        return override
    f = Path(case_dir) / CASES_AGENT_FILE
    found = {}
    if f.is_file():
        for ln in f.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^\s*(agent(?:\.[a-z-]+)?)\s*:\s*(\S+)\s*$", ln)
            if m:
                found[m.group(1)] = m.group(2)
    return found.get("agent." + arm) or found.get("agent") or CASES_DEFAULT_AGENT


CASES_SETUP_FILE = "setup.txt"
CASES_SETUP_TIMEOUT_S = 600
CASES_SETUP_KEEP = 4000       # the tail of a setup's output kept in usage.json


def cases_setup(case_dir):
    """The one-line setup command of a case (`setup.txt`), or None (T-1793). It builds what a fixture cannot hold —
    C-050 · C-051 make their `.git` (the meta repo cannot carry one) — and the session sandbox would refuse."""
    f = Path(case_dir) / CASES_SETUP_FILE
    if not f.is_file():
        return None
    lines = [ln.strip() for ln in f.read_text(encoding="utf-8").splitlines() if ln.strip()]
    if len(lines) != 1:
        raise CasesError("cases.error.setup_lines", path=str(f), n=len(lines))
    return lines[0]


CASES_MACHINE_DIR = "home"
CASES_MACHINE_LAYER = ("overrides", "wiki")


def cases_machine_home(case_dir):
    """The machine layer a case declares (T-1795): its `home/` dir, holding `overrides/` and optionally `wiki/` and
    nothing else, or None. Every arm of every run of that case — as-is, to-be, reduced; with or without `--as-is` —
    gets exactly that layer in its sample home in place of the one copied from the user's prdt home, so a grading
    precondition on the machine overrides (C-023: `overrides/qa.md` = its header line) holds on an impact run too."""
    d = Path(case_dir) / CASES_MACHINE_DIR
    if not d.exists() and not d.is_symlink():
        return None
    extra = sorted(x.name for x in d.iterdir()) if d.is_dir() and not d.is_symlink() else None
    if extra is None or not (d / "overrides").is_dir() or (d / "overrides").is_symlink() or \
            any(n not in CASES_MACHINE_LAYER or (d / n).is_symlink() or not (d / n).is_dir() for n in extra):
        raise CasesError("cases.error.machine_home", path=str(d), allowed=" · ".join(n + "/" for n in CASES_MACHINE_LAYER))
    return d


def cases_machine_desc(mt, case_dir, machine, user_home, real_home):
    """One line naming the machine layer a run of the case uses: the case's `home/` (its files listed) or the one
    copied from the user's prdt home."""
    if machine is None:
        return msg(mt, "cases.run.machine_user", home=_cases_shown_home(user_home, real_home))
    files = lambda n: " ".join(sorted(str(f.relative_to(machine / n)) for f in (machine / n).rglob("*") if f.is_file())) \
        if (machine / n).is_dir() else "-"
    return msg(mt, "cases.run.machine_case", path=f"{Path(case_dir).name}/{CASES_MACHINE_DIR}",
               overrides=files("overrides") or "-", wiki=files("wiki") or "-")


def cases_run_setup(cmd, proj, env, mask):
    """Run a case's setup command once in a sample's project copy, on this machine and outside every session
    sandbox, before turn 1 (in a VM run, before the sample dir is sent in). `env` = the session's env without the
    login token. Returns {command, exit (int | "timeout" | "error"), output} — both masked; output = stdout +
    stderr, its last CASES_SETUP_KEEP chars."""
    try:
        r = subprocess.run(["/bin/sh", "-c", cmd], cwd=str(proj), env=env, stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=CASES_SETUP_TIMEOUT_S)
        rc, out = r.returncode, r.stdout or b""
    except subprocess.TimeoutExpired as e:
        rc, out = "timeout", e.stdout or b""
    except (OSError, subprocess.SubprocessError) as e:
        rc, out = "error", e.__class__.__name__.encode()
    text = mask(out.decode("utf-8", errors="replace"))
    return {"command": mask(cmd), "exit": rc, "output": text[-CASES_SETUP_KEEP:]}


def cases_replay(root, run, homes, work, settings_src=None, agents_src=None, model="opus", agent=None,
                 max_turns=30, budget_usd=3.0, today=None, say=None, claude="claude", token=None, vm=None,
                 campaign=None, sources=None, mt=None):
    """Replay one run list entry ({id, arm, n}) n times; returns the usage totals of its sessions plus `failed`
    (0/1). A failed turn ends its sample and the run (no further spend): the sample is written as failed.
    `vm` (an opened `CasesLumeVm`): each sample's dir is built here, sent to the guest, and claude runs there; the
    transcript comes back to the same place, so masking, failure flags and runs/ are the same either way.
    The samples land in a campaign dir of their own (`cases_campaign_dir`); `campaign` ({(id, arm): dir}, one per
    `prdt cases run`) keeps one dir per case and arm across the run's entries. `homes` may carry `user` (the user's
    own prdt home, the source of every built arm's user settings); `sources` ({arm: "REV (sha)"}, arms built from a
    commit) goes to usage.json `arm_rev`, so a before value names the revision it was measured on."""
    say = say or (lambda key, **kw: None)
    cid, arm, n = run["id"], run["arm"], run["n"]
    if not token:
        raise CasesError("cases.error.no_token", name=CASES_TOKEN_KEY, ticket=CASES_TOKEN_TICKET)
    led, _rows, row = cases_find(root, cid)
    case_dir = led.parent / cid
    cases_check_grading(case_dir, row["grading"], cid)
    agent = cases_agent(case_dir, arm, agent)
    src = homes.get(arm)
    if src is None or not (Path(src) / "hooks").is_dir():
        raise CasesError("cases.error.arm_home", arm=arm, path=str(src or "-"))
    real_home = Path.home()
    settings_src = settings_src or real_home / ".claude" / "settings.json"
    agents_src = agents_src or real_home / ".claude" / "agents"
    today = today or datetime.now().strftime("%Y-%m-%d")
    arm_dir = (campaign or {}).get((cid, arm)) or cases_campaign_dir(case_dir, arm, today, work)
    if campaign is not None:
        campaign[(cid, arm)] = arm_dir       # a second entry of the same case and arm in this run joins it
    turns = [ln for ln in (case_dir / "request.txt").read_text(encoding="utf-8").splitlines() if ln.strip()]
    fixture = case_dir / "fixture"
    setup = cases_setup(case_dir)
    machine = cases_machine_home(case_dir)
    tot = {"sessions": 0, "cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "failed": 0}
    start = max([int(d.name) for d in arm_dir.iterdir() if d.name.isdigit()], default=0) + 1
    mask = lambda t: cases_mask(t, [token])
    # qa12 F2: the arms share the user's settings — the user's own home (`user`: --as-is HOME or the installed one);
    # an arm whose home is not that one (to-be · reduced · an as-is built from a revision, T-1788) copies them from it
    user = homes.get("user") or homes.get("as-is")
    user_src = user if user is not None and os.path.realpath(src) != os.path.realpath(user) else None
    say("cases.run.machine", id=cid, arm=arm,
        layer=cases_machine_desc(mt if mt is not None else load_messages(), case_dir, machine, user_src if user_src is not None else src, real_home))
    for sample in range(start, start + n):
        rel = f"{cid}/{arm_dir.name}/{sample}"
        wd = Path(work) / rel
        if wd.exists():
            raise CasesError("cases.error.run_exists", path=str(wd))
        home, proj, tmp = wd / "home", wd / "project", wd / "tmp"
        home.mkdir(parents=True)
        tmp.mkdir()
        gwd = f"{vm.gwork}/{rel}" if vm else None
        tokf = vm.token_path(rel) if vm else None
        dropped, links = cases_scratch_home(home, src, settings_src, agents_src, real_home,
                                            session_home=f"{gwd}/home" if vm else None, deny_home=vm.home if vm else None,
                                            user_src=user_src, machine_src=machine)
        if fixture.is_dir():
            links += cases_copy_tree(fixture, proj)
        else:
            proj.mkdir()
        failed, ran_setup = None, None
        if setup:          # T-1793: on this machine, outside the session sandbox, before turn 1 and before a VM send
            ran_setup = cases_run_setup(setup, proj, cases_session_env(home, tmp, real_home, None), mask)
            tail = (ran_setup["output"].strip().splitlines() or ["-"])[-1]
            say("cases.run.setup", id=cid, arm=arm, i=sample, rc=ran_setup["exit"], last=tail)
            if ran_setup["exit"] != 0:
                failed = {"turn": 0, "reason": "setup exit %s" % ran_setup["exit"]}
        void = failed is not None
        if vm:
            env = cases_session_env(f"{gwd}/home", f"{gwd}/tmp", vm.home, None, base=vm.base_env(), scrub=False)
            env["PATH"] = f"{gwd}/bin:" + env["PATH"]          # the shim first: what a hook's `claude` resolves to
            (wd / "bin").mkdir()
            (wd / "bin" / "claude").write_text(cases_vm_shim(tokf, vm.claude), encoding="utf-8")
            (wd / "bin" / "claude").chmod(0o755)
            vm.local.append(wd)
            if not void:
                vm.put_tree(wd, gwd)
        else:
            env = cases_session_env(home, tmp, real_home, token)
        od = arm_dir / str(sample)
        od.mkdir(parents=True)
        sid, modes, denied, web, denials, judge_failed = None, [], 0, 0, [], 0
        sess = {"cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "api_turns": 0, "secs": 0}
        try:
            if vm and not void:   # once per sample, inside the try: a failed write is removed by the finally
                vm.put_token(tokf, token)
            for k, req in enumerate([] if void else turns, 1):
                argv = [f"{gwd}/bin/claude" if vm else claude, "-p", req] + (["--resume", sid] if sid else []) + [
                    "--model", model, "--agent", agent, "--strict-mcp-config", "--tools", CASES_TOOLS,
                    "--allowedTools", CASES_TOOLS,
                    "--max-turns", str(max_turns), "--max-budget-usd", str(budget_usd), "--permission-mode", "default",
                    "--output-format", "stream-json", "--verbose", "--include-hook-events"] + (
                    ["--settings", json.dumps(cases_vm_sandbox(gwd, vm.home, tokf, home), separators=(",", ":"))] if vm else [])
                try:
                    if vm:
                        script = cases_vm_turn_script(gwd, env, argv, f"{gwd}/t{k}.pid")
                        (wd / f"t{k}.sh").write_text(script, encoding="utf-8")
                        vm.put_file(f"{gwd}/t{k}.sh", script.encode("utf-8"))
                        rc, out, err = vm.exec(f"{gwd}/t{k}.sh", b"", f"{gwd}/t{k}.pid",
                                               CASES_TURN_TIMEOUT_S)
                    else:
                        r = subprocess.run(argv, cwd=str(proj), env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                           timeout=CASES_TURN_TIMEOUT_S)
                        rc, out, err = r.returncode, r.stdout, r.stderr
                except subprocess.TimeoutExpired as e:
                    rc, out, err = "timeout", e.stdout or b"", e.stderr or b""
                except (OSError, subprocess.SubprocessError) as e:
                    raise CasesError("cases.error.claude", err=e.__class__.__name__)
                # the child's output is masked before it touches disk: the raw transcript too, not only runs/
                text = cases_mask_jsonl(out.decode("utf-8", errors="replace"), [token])
                (wd / f"t{k}.jsonl").write_text(text, encoding="utf-8")
                (wd / f"t{k}.err").write_text(mask(err.decode("utf-8", errors="replace")), encoding="utf-8")
                p = cases_parse_stream(text, (CASES_PROMPT_APPROVER_MATCHER,) if vm else ())
                sid = sid or p["session_id"]
                modes.append(p["permission_mode"])
                denied += p["denied"]
                denials += [{"turn": k, **{x: mask(v) if isinstance(v, str) else v for x, v in d.items()}} for d in p["denials"]]
                web += p["web_calls"]
                judge_failed += p["judge_failed"]
                for key in sess:
                    sess[key] += p["usage"][key]
                (od / f"t{k}-reply.md").write_text(mask(_cases_reply_md(cid, arm, sample, k, p)), encoding="utf-8")
                why = "timeout" if rc == "timeout" else cases_turn_failure(rc, p)
                if why:
                    failed = {"turn": k, "reason": why}
                    break
        finally:
            if vm and not void:
                vm.drop_token(tokf)
        (od / "usage.json").write_text(json.dumps({
            "case": cid, "arm": arm, "sample": sample, "session_id": sid, "turns": len(turns), "model": model, "agent": agent,
            "arm_home": _cases_shown_home(src, real_home), "fixture": fixture.is_dir(), "hooks_dropped": dropped,
            "links_skipped": links, "transcripts": rel, **({"failed": failed} if failed else {}),
            **({"setup": ran_setup} if ran_setup else {}),
            **({"role": run["role"]} if run.get("role") else {}),
            **({"user_settings_from": _cases_shown_home(user_src, real_home)} if user_src is not None else {}),
            "machine_layer": (f"{CASES_MACHINE_DIR}/ (case)" if machine is not None
                              else _cases_shown_home(user_src if user_src is not None else src, real_home)),
            "judge_failed": judge_failed,
            **({"arm_rev": (sources or {}).get(arm)} if (sources or {}).get(arm) else {}),
            **({"prompts": "approved"} if vm else {}),
            **({"vm": vm.name, "claude_version": vm.version, "host_claude_version": vm.host_version,
                "sandbox": "no network for Bash; WebFetch · WebSearch denied", "web_blocked": web} if vm else {}),
            "permission_mode": modes[0] if len(set(modes)) == 1 else modes, "denied": denied,
            "hook_denied": sum(1 for d in denials if d["by"] == "hook"),
            "prompt_denied": sum(1 for d in denials if d["by"] == "prompt"), "denials": denials,
            **{k2: (round(v, 4) if isinstance(v, float) else v) for k2, v in sess.items()}}, indent=1, ensure_ascii=False),
            encoding="utf-8")
        if void:           # no session started: nothing to count
            say("cases.run.setup_failed", id=cid, arm=arm, i=sample, reason=failed["reason"], path=str(od / "usage.json"))
            tot["failed"] = 1
            break
        tot["sessions"] += 1
        for key in ("cost_usd", "input", "output", "cache_read", "cache_write"):
            tot[key] += sess[key]
        if failed:
            say("cases.run.failed", id=cid, arm=arm, i=sample, turn=failed["turn"], reason=failed["reason"],
                err=str(wd / f"t{failed['turn']}.err"))
            tot["failed"] = 1
            break
        if vm and web:
            say("cases.run.web_blocked", id=cid, arm=arm, i=sample, n=web)
        if judge_failed:
            say("cases.run.judge_failed", id=cid, arm=arm, i=sample, n=judge_failed)
        hooked = [d for d in denials if d["by"] == "hook"]
        if hooked:
            say("cases.run.hook_denied", id=cid, arm=arm, i=sample, n=len(hooked), calls=_cases_denial_list(hooked))
        if denied and vm and not any(d["by"] == "prompt" for d in denials):   # T-1788: a harness rule's refusal: noted
            say("cases.run.harness_denied", id=cid, arm=arm, i=sample, n=denied,
                calls=_cases_denial_list([d for d in denials if d["by"] != "hook"]))
        elif denied:
            say("cases.run.denied", id=cid, arm=arm, i=sample, n=denied, mode=modes[0] if modes else "-",
                err=str(wd), calls=_cases_denial_list([d for d in denials if d["by"] != "hook"]))
            tot["failed"] = 1
            break
        say("cases.run.session", id=cid, arm=arm, i=sample, turns=len(turns), cost="%.2f" % sess["cost_usd"],
            inp=sess["input"], out=sess["output"], cr=sess["cache_read"], cw=sess["cache_write"], path=str(od))
    cases_grading_input(case_dir, cid, arm, arm_dir, row)
    return tot


# ── run: a product-script case (`replay.py`, T-1804) ──
#
# A case whose runner is `replay.py` sends deterministic hook events itself (its grading.md names the unit): no claude
# session, no VM, no token. The runner calls the case's own `replay.py --arm A --hook H --prdt-home P --n N --date D`
# (the interface C-015 · C-017 share) on a copy of the case folder (runs/ left out) in the work dir, with the arm home
# copied into a scratch HOME there (`<home>/.prdt`, the same copy a session sample gets: no env/, run/ or symlink) and
# the CASES_ENV_PASS allowlist + HOME · PRDT_HOME · TMPDIR pointing inside it. The hook = the one
# `scripts/hooks/<name>.sh` the case's guards name, taken from the arm home. The samples it writes move into a
# campaign dir of their own (`cases_campaign_dir`), usage.json gets the run's role · arm_rev and loses absolute
# paths, so `prdt cases record` grades them (script judge) and prints the same `- replay:` / `- impact:` lines.
CASES_SCRIPT_RUNNER = "replay.py"


def cases_script_hook(row):
    """The hook file name a replay.py case's events go to: the one `scripts/hooks/<name>.sh` its guards name."""
    names = sorted({m.group(1) for p, _q in cases_parse_guards(row.get("guards")) for m in [_CASES_HOOK_RE.search(p)] if m})
    if len(names) != 1:
        raise CasesError("cases.error.script_hook", id=row.get("id", "-"), got=", ".join(names) or "-")
    return names[0]


def cases_script_replay(root, run, homes, work, today=None, say=None, sources=None, campaign=None):
    """Run one replay.py case entry ({id, arm, n[, role]}) once (its n samples); returns the usage totals shape of
    `cases_replay` (sessions 0) with `failed` 0/1. A non-zero exit keeps the samples written before it and writes the
    next one as failed (record then refuses the set)."""
    say = say or (lambda key, **kw: None)
    cid, arm, n = run["id"], run["arm"], run["n"]
    led, _rows, row = cases_find(root, cid)
    case_dir = led.parent / cid
    cases_check_grading(case_dir, row["grading"], cid)
    script = case_dir / CASES_SCRIPT_RUNNER
    if not script.is_file():
        raise CasesError("cases.error.no_file", path=str(script))
    hook = cases_script_hook(row)
    src = homes.get(arm)
    if src is None or not (Path(src) / "hooks" / hook).is_file():
        raise CasesError("cases.error.arm_home", arm=arm, path=str(src or "-"))
    today = today or datetime.now().strftime("%Y-%m-%d")
    arm_dir = (campaign or {}).get((cid, arm)) or cases_campaign_dir(case_dir, arm, today, work)
    if campaign is not None:
        campaign[(cid, arm)] = arm_dir
    wd = Path(work) / cid / arm_dir.name
    wd.mkdir(parents=True, exist_ok=True)
    k = 1
    while (wd / f"s{k}").exists():
        k += 1
    wd = wd / f"s{k}"                                   # this entry's own scratch (a second entry joins the campaign)
    home, copy, tmp = wd / "home", wd / "case", wd / "tmp"
    cases_copy_tree(src, home / ".prdt", top_skip=_CASES_HOME_SKIP)
    cases_copy_tree(case_dir, copy, top_skip=re.compile(r"^runs$"))
    tmp.mkdir(parents=True)
    prdt = home / ".prdt"
    env = {k2: os.environ[k2] for k2 in CASES_ENV_PASS if k2 in os.environ}
    env.update(HOME=str(home), PRDT_HOME=str(prdt), TMPDIR=str(tmp))
    argv = [sys.executable, str(copy / CASES_SCRIPT_RUNNER), "--arm", arm, "--hook", str(prdt / "hooks" / hook),
            "--prdt-home", str(prdt), "--n", str(n), "--date", today]
    try:
        r = subprocess.run(argv, cwd=str(copy), env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           errors="replace", timeout=CASES_TURN_TIMEOUT_S)
        rc, out, err = r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired as e:
        rc, out, err = "timeout", (e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or ""), ""
    (wd / "run.log").write_text(f"$ {' '.join(argv)}\nexit {rc}\n--- stdout\n{out}\n--- stderr\n{err}\n", encoding="utf-8")
    for ln in out.splitlines():
        if ln.strip():
            say("cases.run.script_out", id=cid, arm=arm, line=ln.strip())
    start = max([int(d.name) for d in arm_dir.iterdir() if d.name.isdigit()], default=0) + 1
    made = _cases_sample_dirs(copy / "runs" / f"{today}-{arm}")
    extra = {**({"role": run["role"]} if run.get("role") else {}),
             **({"arm_rev": (sources or {}).get(arm)} if (sources or {}).get(arm) else {}),
             "arm_home": _cases_shown_home(src, Path.home())}
    i = start - 1
    for i, d in enumerate(made, start):
        dest = arm_dir / str(i)
        shutil.move(str(d), str(dest))
        u = read_json(dest / "usage.json") if (dest / "usage.json").is_file() else None
        if isinstance(u, dict):
            u.update(case=cid, arm=arm, sample=i, runner=CASES_SCRIPT_RUNNER, hook=f"hooks/{hook}", **extra)
            (dest / "usage.json").write_text(json.dumps(u, indent=1, ensure_ascii=False), encoding="utf-8")
        say("cases.run.script_sample", id=cid, arm=arm, i=i, path=str(dest))
    failed = rc != 0 or len(made) < n
    if failed:
        last = next((ln.strip() for ln in reversed((err or out).splitlines()) if ln.strip()), "-")
        reason = f"{CASES_SCRIPT_RUNNER} exit {rc}: {last}" if rc != 0 else f"{CASES_SCRIPT_RUNNER} wrote {len(made)} of {n} sample(s)"
        fd = arm_dir / str(i + 1)
        fd.mkdir()
        (fd / "usage.json").write_text(json.dumps({"case": cid, "arm": arm, "sample": i + 1, "runner": CASES_SCRIPT_RUNNER,
                                                   "hook": f"hooks/{hook}", **extra, "failed": {"reason": reason}},
                                                  indent=1, ensure_ascii=False), encoding="utf-8")
        say("cases.run.script_failed", id=cid, arm=arm, reason=reason, log=str(wd / "run.log"))
    cases_grading_input(case_dir, cid, arm, arm_dir, row)
    return {"sessions": 0, "cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0,
            "failed": 1 if failed else 0}


# ── record: the only writer of `last` ──

def cases_latest_arm_dir(case_dir, arm):
    """The latest campaign dir of `arm` holding samples (`_cases_campaign_dirs` order), or None."""
    dirs = [d for d in _cases_campaign_dirs(case_dir, arm) if _cases_sample_dirs(d)]   # a cut-off sample counts: record then refuses the set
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


def _cases_arm_role(arm_dir):
    """The run role (changed · impact) the replay kept in the arm dir's usage.json files; None when none kept one."""
    for d in _cases_sample_dirs(arm_dir):
        try:
            r = json.loads((d / "usage.json").read_text(encoding="utf-8")).get("role")
        except (OSError, ValueError, AttributeError):
            continue
        if r:
            return r
    return None


def _cases_grade(arm_dir):
    """The grade.json of a campaign dir ({k, n, date, commit, …}), or None when it has none or an unreadable one."""
    try:
        g = json.loads((Path(arm_dir) / "grade.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return g if isinstance(g, dict) and isinstance(g.get("k"), int) and isinstance(g.get("n"), int) else None


def cases_record(root, ids, ks, commit, today=None, ask=None):
    """Grade each case's latest runs per arm and write its `last`. ks = {(id, arm): (k, n|None)} (human judge);
    a script judge computes k itself. `ask(id, arm, n, arm_dir)` → k fills a missing human k (None = refuse).
    Returns {"lines": [evidence lines], "notes": [(key, kw)]}."""
    if not CASES_COMMIT_RE.match(commit or ""):
        raise CasesError("cases.error.commit", value=commit)
    today = today or datetime.now().strftime("%Y-%m-%d")
    stray = next((f"{kid}:{arm}" for (kid, arm) in ks if kid not in ids), None)
    if stray:
        raise CasesError("cases.error.k_unknown_id", value=stray, ids=", ".join(ids))
    writes, grades, replay, impact, flipped, reduced, notes = {}, {}, [], [], [], [], []
    for cid in ids:
        led, _rows, row = cases_find(root, cid)
        case_dir = led.parent / cid
        judge = cases_check_grading(case_dir, row["grading"], cid)
        got, fresh = {}, False
        for arm in CASES_ARMS:
            ad = cases_latest_arm_dir(case_dir, arm)
            given = ks.get((cid, arm))
            if ad is None:
                if given is not None:
                    raise CasesError("cases.error.no_runs", id=cid, arm=arm)
                continue
            failed = cases_failed_samples(ad)
            if failed:
                raise CasesError("cases.error.failed_samples", id=cid, arm=arm, samples=", ".join(failed), dir=str(ad))
            samples = _cases_samples(ad)
            n = len(samples)
            graded = _cases_grade(ad)
            if graded is not None:
                # T-1687: a campaign already graded keeps its grade.json — date, commit and k as written then
                if given is not None and (given[0] != graded["k"] or given[1] not in (None, graded["n"])):
                    raise CasesError("cases.error.graded", id=cid, arm=arm, k=f"{graded['k']}/{graded['n']}",
                                     date=graded.get("date", "-"), commit=graded.get("commit", "-"), dir=str(ad))
                got[arm] = (graded["k"], graded["n"], ad)
                continue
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
            fresh = True
        for (kid, arm) in ks:
            if kid == cid and arm not in got:
                raise CasesError("cases.error.no_runs", id=cid, arm=arm)
        prev = cases_parse_last(row.get("last"))
        role = _cases_arm_role(got["to-be"][2]) if "to-be" in got else None
        if "to-be" not in got:
            raise CasesError("cases.error.no_runs", id=cid, arm="to-be")
        ka, na, _ = got["to-be"]
        if "as-is" in got:
            kb, nb = got["as-is"][:2]
        elif prev:
            kb, nb = int(prev["ka"]), int(prev["na"])
        else:
            raise CasesError("cases.error.no_before", id=cid)
        if not fresh:
            # every arm picked is graded already: `last` keeps the date and commit it was graded with (qa F1)
            notes.append(("cases.record.unchanged", {"id": cid, "last": row.get("last") or "-"}))
            continue
        writes[(led, cid)] = f"before {kb}/{nb} · after {ka}/{na} · {today} · {commit}"
        notes.append(("cases.record.updated", {"id": cid, "last": writes[(led, cid)]}))
        if "as-is" in got and role != "impact":
            replay.append(f"- replay: {cid} · before {kb}/{nb} · after {ka}/{na}")
        else:
            # an impact case: before = the previous `last`'s after, or — on its first record (qa12 F3) — the as-is
            # run made because there was no `last` yet
            impact.append(cid)
            old = (kb, nb) if "as-is" in got else ((int(prev["ka"]), int(prev["na"])) if prev else None)
            if old and (old[0] >= 1) != (ka >= 1):
                flipped.append(cid)
                notes.append(("cases.record.flipped", {"id": cid, "old": f"{old[0]}/{old[1]}", "new": f"{ka}/{na}"}))
        if "reduced" in got:
            reduced.append(f"- reduced: {cid} · {got['reduced'][0]}/{got['reduced'][1]}")
        # T-1687 qa2 R1: grade.json is written only after this case's `last` is — a refusal later in the call
        # (another case's no_runs · k_missing · …) then leaves both as they were, and a rerun grades it again
        grades.setdefault(led, []).extend(
            (ad, {"case": cid, "arm": arm, "k": k, "n": n, "judge": judge, "date": today, "commit": commit})
            for arm, (k, n, ad) in got.items() if _cases_grade(ad) is None)   # graded before: never rewritten
    by_led = {}
    for (led, cid), last in writes.items():
        by_led.setdefault(led, {})[cid] = last
    for led, lasts in by_led.items():
        _cases_write_last(led, lasts)
        for ad, g in grades.get(led, []):
            (ad / "grade.json").write_text(json.dumps(g, indent=1), encoding="utf-8")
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


# ── candidates (T-1711): a case drafted from a recorded complaint, inert until the PO accepts it ──

CASES_DRAFT_REQUEST_MAX = 300


def _cases_cell(text):
    return re.sub(r"\s+", " ", text or "").strip().replace("|", "\\|")


def _cases_table_span(lines):
    """(header index, last row index) of the ledger table, None when there is none."""
    start = next((i for i, ln in enumerate(lines)
                  if ln.lstrip().startswith("|") and _cases_split_row(ln)[:1] == ["id"]), None)
    if start is None:
        return None
    end = start + 1
    while end + 1 < len(lines) and lines[end + 1].lstrip().startswith("|"):
        end += 1
    return start, end


def cases_candidate_add(root, persona, pattern, quote, turn, rid, project, ticket):
    """Draft a candidate row + `C-NNN/{request.txt,grading.md}` in this project's first ledger. Returns the draft
    ({id, request, grading, guards}), or None when there is no ledger or no faulted-turn text (the caller records the
    complaint as before). The id is the ledger's next number; nothing existing is touched but the appended row."""
    request = re.sub(r"\s+", " ", turn or "").strip()[:CASES_DRAFT_REQUEST_MAX]
    ledgers = cases_ledger_paths(root)
    if not request or not ledgers:
        return None
    led = ledgers[0]
    text = led.read_text(encoding="utf-8")
    rows = cases_parse_ledger(text)
    nums = [int(m.group(1)) for m in (re.fullmatch(r"C-(\d+)", r["id"]) for r in rows) if m]
    nums += [int(m.group(1)) for m in (re.fullmatch(r"C-(\d+)", d.name) for d in led.parent.iterdir()) if m]
    cid = "C-%03d" % (max(nums or [0]) + 1)
    rule = f"「{quote}」 지적이 이 요청의 답에 다시 나오지 않으면 맞음"
    grading_md = (f"# grading — {cid} (candidate drafted from feedback {rid}, fixed before any run)\n\n"
                  f"Right: {rule}\n"
                  f"Source: {persona}/{pattern} · {project} · {ticket} — the user's words 「{quote}」\n"
                  "Judgement = human reading of raw text.\n")
    case_dir = led.parent / cid
    case_dir.mkdir(parents=True)
    state_write(root, case_dir / "request.txt", request + "\n")
    state_write(root, case_dir / "grading.md", grading_md)
    sha8 = cases_grading_sha8(grading_md.encode("utf-8"))
    guards = f"후보 · {persona}/{pattern}"
    cells = [f"{cid} · 후보", guards, "", request, f"{rule} · {sha8} · human", "session", "—"]
    row = "| " + " | ".join(_cases_cell(c) for c in cells) + " |"
    lines = text.split("\n")
    span = _cases_table_span(lines)
    if span is None:
        raise CasesError("cases.error.no_table", path=str(led))
    lines.insert(span[1] + 1, row)
    new = "\n".join(lines)
    got = [r for r in cases_parse_ledger(new) if r["id"] == cid]
    if len(got) != 1 or not got[0].get("candidate"):
        raise CasesError("cases.error.last_rewrite", path=str(led))
    state_write(root, led, new)
    return {"id": cid, "request": request, "grading": rule, "guards": guards, "ledger": led}


def cases_candidate_accept(root, cid, guards, moment):
    """The PO's acceptance: the `· 후보` mark leaves the id, `guards` and `moment` are filled in; the row is then an
    ordinary case for `prdt cases plan/run`. Needs at least one parseable guard and one moment."""
    for led in cases_ledger_paths(root):
        text = led.read_text(encoding="utf-8")
        row = next((r for r in cases_parse_ledger(text) if r["id"] == cid), None)
        if row is None:
            continue
        if not row.get("candidate"):
            raise CasesError("cases.error.not_candidate", id=cid)
        if not cases_parse_guards(guards):
            raise CasesError("cases.error.accept_guards", id=cid)
        if not cases_parse_moments(moment):
            raise CasesError("cases.error.accept_moment", id=cid)
        lines = text.split("\n")
        for i, ln in enumerate(lines):
            cells = _cases_split_row(ln) if ln.lstrip().startswith("|") else []
            if len(cells) == len(CASES_COLS) and CASES_CANDIDATE_RE.match(cells[0]) and \
                    CASES_CANDIDATE_RE.match(cells[0]).group("id") == cid:
                cells[0], cells[1], cells[2] = cid, guards, moment
                lines[i] = "| " + " | ".join(_cases_cell(c) for c in cells) + " |"
                break
        new = "\n".join(lines)
        after = next(r for r in cases_parse_ledger(new) if r["id"] == cid)
        if after.get("candidate") or after["guards"] != _cases_cell(guards):
            raise CasesError("cases.error.last_rewrite", path=str(led))
        state_write(root, led, new)
        return led
    raise CasesError("cases.error.unknown_id", id=cid)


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
        p = cases_plan(cases_parse_ledger(led.read_text(encoding="utf-8")), changes, read_new, hooks)
        v = cases_plan_view(p, {cid: cases_cost_basis(led.parent / cid) for cid in {r["id"] for r in p["runs"]}})
        views.append({"ledger": os.path.relpath(led, root), **v})
    return repo, views, warnings


def _cases_say_cost(say, sessions, cost):
    say("cases.plan.cost", sessions=sessions, usd="%.2f" % cost["usd"], lo="%.2f" % cost["usd_lo"],
        hi="%.2f" % cost["usd_hi"], minutes=cost["minutes"], measured=cost["measured"],
        rlo="%.2f" % CASES_SESSION_USD[0], rhi="%.2f" % CASES_SESSION_USD[1])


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
            _cases_say_cost(say, v["sessions"], v["cost"])
        if v["script_runs"]:
            say("cases.plan.script_runs", n=v["script_runs"])
        for ln in v["evidence"]:
            print(ln)
    return 1 if stale else 0


def _cases_cmd_run(args, root, mt, say):
    ranged = bool(args.rev or getattr(args, "diff_file", None))
    if args.case:
        cases_find(root, args.case)
    if args.case and not ranged:
        runs = cases_run_list(None, args.case, args.arm, args.n)
    else:
        runs = [r for _repo, views, _w in [_cases_views(root, args, mt)] for v in views
                for r in cases_run_list(v, args.case, args.arm, args.n)]
        if args.case and not runs:
            runs = [{"id": args.case, "arm": a, "n": args.n or 1, "runner": None}
                    for a in ("as-is", "to-be") if not args.arm or a == args.arm]
    for r in runs:
        if not r.get("runner"):
            r["runner"] = cases_find(root, r["id"])[2].get("runner") or "session"
    repo = cases_repo(root, getattr(args, "repo", None))
    specs = cases_arm_sources(repo, args.rev, getattr(args, "diff_file", None), args.as_is, args.to_be, args.reduced,
                              getattr(args, "reduced_rev", None), getattr(args, "reduced_patch", None),
                              getattr(args, "as_is_rev", None))
    homes = cases_arm_homes(args.as_is, args.to_be, args.reduced)
    homes["user"] = homes["as-is"]           # the user's own settings, whatever home the as-is arm is built into
    built_kinds = ("rev", "worktree", "patch")
    descs = {a: cases_arm_desc(mt, specs.get(a), "--reduced-rev | --reduced-patch" if a == "reduced" else "--" + a)
             for a in CASES_ARMS}
    sessions = [r for r in runs if r["runner"] == "session"]
    scripted = [r for r in runs if r["runner"] == CASES_SCRIPT_RUNNER]   # T-1804: run locally, no session
    vm_name = None if args.host else (args.vm or CASES_VM_DEFAULT)
    warn = lambda key, **kw: print(msg(mt, key, **kw), file=sys.stderr)
    if args.host and sessions:
        warn("cases.warn.host", name=CASES_VM_DEFAULT)
    if not runs:
        say("cases.plan.none")
        return 0
    for r in runs:
        say("cases.run.item", id=r["id"], arm=r["arm"], n=r["n"], runner=r["runner"], home=descs[r["arm"]],
            agent=cases_agent(cases_find(root, r["id"])[0].parent / r["id"], r["arm"], args.agent))
        fx = cases_find(root, r["id"])[0].parent / r["id"] / "fixture"
        if fx.is_dir():
            say("cases.run.fixture", id=r["id"], path=_cases_rel(fx, root), n=cases_fixture_files(fx))
        else:
            say("cases.run.no_fixture", id=r["id"])
        st_cmd = cases_setup(fx.parent)
        if st_cmd:
            say("cases.run.setup_cmd", id=r["id"], cmd=st_cmd)
        mh = cases_machine_home(fx.parent)
        if mh is not None:
            say("cases.run.machine", id=r["id"], arm=r["arm"], layer=cases_machine_desc(mt, fx.parent, mh, None, Path.home()))
    basis = {cid: cases_cost_basis(cases_find(root, cid)[0].parent / cid) for cid in {r["id"] for r in sessions}}
    _cases_say_cost(say, sum(r["n"] for r in sessions), cases_cost(sessions, basis))
    if args.dry_run:
        say("cases.run.dry")
        return 0
    missing = sorted({r["arm"] for r in sessions + scripted if specs.get(r["arm"]) is None})
    if missing:
        raise CasesError("cases.error.arm_home", arm=", ".join(missing), path="-")
    token = None
    if sessions:
        token, _src = cases_auth_token()
        if not token:
            raise CasesError("cases.error.no_token", name=CASES_TOKEN_KEY, ticket=CASES_TOKEN_TICKET)
    import tempfile
    work = Path(args.work) if args.work else Path(tempfile.mkdtemp(prefix="prdt-cases-"))
    _work_lock = cases_work_lock(work)    # held to the process's end: arms/ and the samples there are this run's
    say("cases.run.work", path=str(work))
    arm_cfg = {}               # arm → its built settings + agent stubs (a built arm never reads ~/.claude)
    for arm in sorted({r["arm"] for r in sessions + scripted}, key=CASES_ARMS.index):
        spec = specs[arm]
        if spec["kind"] in built_kinds:
            say("cases.run.building", arm=arm, src=descs[arm])
            b = cases_build_arm(spec, work / "arms" / arm)
            homes[arm] = b["home"]
            arm_cfg[arm] = (b["settings"], b["agents"])
    tot = {"sessions": 0, "cost_usd": 0.0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "failed": 0}
    vm = CasesLumeVm(vm_name, work) if vm_name and sessions else None
    campaign = {}              # (id, arm) → this run's campaign dir under runs/
    import signal

    def _term(_sig, _frame):
        raise KeyboardInterrupt
    old_term = signal.signal(signal.SIGTERM, _term)   # SIGTERM unwinds like Ctrl-C, so the finally below runs
    try:
        if vm:
            info = vm.open()
            vm.host_version = cases_host_claude_version()
            off = cases_version_gate(vm.version, vm.host_version)
            if off and not args.allow_version_mismatch:
                raise CasesError("cases.error.vm_version", name=vm_name, guest=off[0], host=off[1],
                                 want=cases_version_number(vm.host_version) or "<version>")
            if off:
                warn("cases.warn.version_mismatch", guest=off[0], host=off[1])
            say("cases.run.vm", name=vm_name, version=info["version"], path=info["work"])
        rev_sources = {a: f"{sp['rev']} ({sp['sha']})" for a, sp in specs.items() if sp and sp.get("kind") == "rev"}
        for r in runs:
            if r["runner"] == CASES_SCRIPT_RUNNER:
                t = cases_script_replay(root, r, homes, work, say=say, sources=rev_sources, campaign=campaign)
                tot["failed"] += t["failed"]
                if t["failed"]:
                    break
                continue
            if r["runner"] != "session":
                say("cases.run.skip_script", id=r["id"], arm=r["arm"], runner=r["runner"])
                continue
            st, ag = arm_cfg.get(r["arm"], (args.settings_src, args.agents_src))
            t = cases_replay(root, r, homes, work, st, ag, args.model, args.agent,
                             args.max_turns, args.max_budget_usd, say=say, token=token, vm=vm, campaign=campaign,
                             sources=rev_sources, mt=mt)
            for k in tot:
                tot[k] += t[k]
            if t["failed"]:
                break                  # a failed sample stops the run: no further spend on a likely shared cause
    except KeyboardInterrupt:
        interrupted = True
    else:
        interrupted = False
    finally:
        old_int = signal.signal(signal.SIGINT, signal.SIG_IGN)   # a second signal must not cut the cleanup short
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        try:
            if vm and not vm.close():
                say("cases.run.vm_left", name=vm_name, path=vm.gwork)
        finally:
            signal.signal(signal.SIGINT, old_int)
            signal.signal(signal.SIGTERM, old_term)
    if interrupted:
        print(msg(mt, "cases.run.interrupted", n=len(vm.pidfiles) if vm else 0), file=sys.stderr)
        return 130
    say("cases.run.total", sessions=tot["sessions"], cost="%.2f" % tot["cost_usd"], inp=tot["input"], out=tot["output"],
        cr=tot["cache_read"], cw=tot["cache_write"])
    if tot["failed"]:
        say("cases.run.stopped")
        return 1
    return 0


def cases_work_lock(work):
    """Hold `work` for this run: flock on the work dir itself (no lock file); a second run on the same work dir is
    refused (cases.error.work_busy). Returns the fd (closing it releases the hold)."""
    import fcntl
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(work), os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise CasesError("cases.error.work_busy", path=str(work))
    return fd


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
            try:
                a = input(msg(mt, "cases.record.ask", id=cid, arm=arm, n=n, dir=str(arm_dir)) + " ").strip()
            except EOFError:
                print(file=sys.stderr)
                return None            # → the k_missing refusal: nothing written
            if a.isdigit() and int(a) <= n:
                return int(a)
    out = cases_record(root, ids, ks, args.commit, ask=ask)
    for key, kw in out["notes"]:
        say(key, **kw)
    for ln in out["lines"]:
        print(ln)
    return 0


def _cases_cmd_accept(args, root, mt, say):
    cases_candidate_accept(root, args.ids[0], args.guards or "", args.moment or "")
    say("cases.accept.done", id=args.ids[0])
    return 0


def _cases_cmd_pin(args, root, mt, say):
    if not args.ids and not args.all:
        raise CasesError("cases.error.pin_args")
    out = cases_pin(root, args.ids, migrate=args.all and not args.ids)
    for cid, old, new in out:
        say("cases.pin.done", id=cid, old=old, new=new)
    if not out:
        say("cases.pin.none")
    return 0


def cmd_cases(args):
    """`prdt cases plan|run|record|accept|pin` (T-1517). plan: exit 1 on a stale guard. Refusals exit 2."""
    mt = load_messages()
    say = lambda key, **kw: print(msg(mt, key, **kw))
    root = require_root()
    targets = list(getattr(args, "targets", None) or [])
    if args.action in ("plan", "run") and len(targets) > 1:
        print(msg(mt, "cases.error.one_rev", got=" ".join(targets)), file=sys.stderr)
        sys.exit(2)
    args.rev = targets[0] if args.action in ("plan", "run") and targets else getattr(args, "rev", None)
    args.ids = targets if args.action in ("record", "accept", "pin") else []
    if args.action == "accept" and len(targets) != 1:
        print(msg(mt, "cases.error.accept_one", got=" ".join(targets) or "(none)"), file=sys.stderr)
        sys.exit(2)
    fn = {"plan": _cases_cmd_plan, "run": _cases_cmd_run, "record": _cases_cmd_record, "accept": _cases_cmd_accept, "pin": _cases_cmd_pin}[args.action]
    try:
        rc = fn(args, root, mt, say)
    except CasesError as e:
        print(msg(mt, e.key, **e.kw), file=sys.stderr)
        sys.exit(2)
    sys.exit(rc)
