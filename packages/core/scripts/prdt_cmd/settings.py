# prdt CLI part `settings` (T-1585): statusline registration (T-500) · register (T-586) · settings (T-750)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("settings")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── statusline registration (T-500) ────────────────────────────────────────────
# install.sh §6 preserves any existing `statusLine` (ours or a custom one) by
# default and only ever logs one install-time line about it — nothing re-checks
# after that, so a machine that diverged once (something else already
# registered when install.sh first ran) stays diverged forever with zero
# ongoing signal. This is the same silent-registration class as T-445 (roster
# drift) and T-498 (a misspelled hook event accepted with no warning): the only
# fix is a standing doctor check, not a better one-time install message.
#
# Four states, per the ticket's acceptance:
#   healthy   — registered, pointing at $PRDT_HOME/bin/statusline-prdt.sh, and
#               that file exists + is executable.
#   absent    — no statusLine registered anywhere reachable for this project.
#   not-prdt  — a statusLine IS registered, but it points at something else
#               (vanilla Claude's, or a real custom one) — never clobbered
#               here; the repair this prints is an explicit, hand-run command,
#               never an automatic rewrite (ticket's last acceptance line).
#   broken    — registered AT the prdt path, but the file there is missing or
#               not executable (a half-finished install, a chmod that didn't
#               stick, a $PRDT_HOME move).
#
# Project-level coverage: `.claude/settings.local.json` and `.claude/settings.json`
# in the project silently outrank the user-level registration install.sh writes
# (~/.claude/settings.json) — a reporter that only read the user level would be
# narrower than the thing it reports on, the exact defect the two prior tickets
# this round shipped (and had to fix) once each. Checked at BOTH projectRoot and
# codeRoot when the project is physically split (v1.3 #4): T-408 measured that
# Claude Code's trust dialog is keyed by exact cwd and covers both roots
# independently, so a developer session opened at either is equally real, and a
# check anchored to only one would again be narrower than what it reports on.

def statusline_prdt_path():
    """Where install.sh mirrors the prdt statusline script (§1) and the only
    path a HEALTHY registration may point at."""
    return prdt_home() / "bin" / "statusline-prdt.sh"


def prdt_repo_from_env():
    """PRDT_REPO out of $PRDT_HOME/prdt.env (written by install.sh §2) — the one
    place an installed machine still remembers where its own installer source
    lives, so a repair line can name install.sh by an ABSOLUTE path rather than
    assume the reader's cwd. None when the file/key is absent (never raises —
    same posture as the rest of doctor)."""
    try:
        text = (prdt_home() / "prdt.env").read_text(encoding="utf-8")
    except OSError:
        return None
    for line in text.splitlines():
        if line.startswith("PRDT_REPO="):
            v = line.split("=", 1)[1].strip()
            return v or None
    return None


def _statusline_install_cmd(flag=""):
    """The exact, copy-pasteable install.sh invocation, or None when
    PRDT_REPO isn't known (the common case still requires an install to
    exist at all, but prdt.env can be missing/stripped of that one line).

    B2: this used to return a fallback string in that case that mixed
    human-readable parenthetical text INSIDE what every call site then
    wrapped in backticks as if it were a runnable command — e.g. `install.sh
    --statusline  (PRDT_REPO not found in ... — locate install.sh in the
    prdt repo checkout)`. A real shell raises a syntax error on the literal
    `(` in that string the moment anyone actually runs it, and the test
    suite never caught it because its harness always seeds PRDT_REPO (see
    `seedMachine()` in prdt-doctor-statusline.test.ts) — this path was
    unreachable in tests. Returning None instead forces every caller to
    branch explicitly rather than silently embedding a broken string in a
    warning line; use `_statusline_repair_phrase` below for the common
    'repair (...): `cmd`' shape."""
    repo = prdt_repo_from_env()
    if repo:
        return f"{repo}/scripts/install.sh{(' ' + flag) if flag else ''}"
    return None


def _statusline_repair_phrase(desc, flag=""):
    """'repair (<desc>): `<install.sh invocation>`' — the shape almost every
    non-healthy statusline warning ends on — or, when `_statusline_install_cmd`
    can't determine the command (PRDT_REPO missing from prdt.env), a plain
    English statement saying so and what to do instead (B2), never a
    command-shaped string a real shell would choke on. `desc` may be "" for
    the bare "repair: `cmd`" phrasing this ticket's acceptance names."""
    cmd = _statusline_install_cmd(flag)
    prefix = f"repair ({desc})" if desc else "repair"
    if cmd is not None:
        return f"{prefix}: `{cmd}`"
    return (f"{prefix} — doctor could not determine the exact command (PRDT_REPO not "
            f"found in {prdt_home()}/prdt.env) — locate install.sh in the prdt repo "
            f"checkout and run it there"
            f"{(' with ' + flag) if flag else ''}")


def _statusline_command(settings):
    """Raw `statusLine.command` string out of a parsed settings dict, or None
    (kind "malformed" — missing/non-string `command`, e.g. D1's bare-string
    or no-`command`-key shapes).

    N1/B1 history: an empty or whitespace-only string used to be rejected
    HERE too (`not cmd.strip()`), so it never even reached kind "cmd". That
    guard is now dead: B1 moved the blank/unresolvable-value boundary into
    `statusline_classify` itself — a present, non-blank raw string that
    still tokenizes to no real executable (a blank command included: `""`
    tokenizes to one empty-string token, `"   "` tokenizes to zero tokens)
    returns "malformed" there and routes through the exact same
    `_statusline_malformed_warning` this guard used to reach by a different
    path — byte-identical message, so removing the guard changes nothing
    observable. Kept as a blank string returned here (not rejected) so kind
    "cmd" always means "the value was a string, unconditionally" and B1's
    boundary is the ONE place that decides usable vs. not."""
    if not isinstance(settings, dict):
        return None
    sl = settings.get("statusLine")
    cmd = sl.get("command") if isinstance(sl, dict) else None
    if not isinstance(cmd, str):
        return None
    return cmd


class _StatuslineUnparseable(Exception):
    """N2: raised by `_statusline_command_exe` when `shlex.split` cannot parse
    the raw command at all (unbalanced quoting). The old fallback here —
    `cmd_raw.strip().strip('"').split()` — guessed a token out of the damaged
    string, and on two natural damage shapes (a trailing unterminated quote
    after the path; a leading quote with the closing one truncated) that
    guess can accidentally recover the real prdt path as its first token,
    so a value doctor cannot actually parse gets reported healthy — the
    check goes silent on exactly the kind of damage it exists to catch. A
    value we cannot parse is not evidence of health (same rule D1 settled
    for a present-but-unusable value: where the two directions differ,
    warn), so this must propagate as its own outcome rather than being
    swallowed into a guessed token."""


def _statusline_command_exe(cmd_raw):
    """The executable token out of a statusLine command string, tokenized the
    way a shell would (D3) rather than split on whitespace. install.sh (and
    Claude Code itself, measured live: this machine's own
    ~/.claude/settings.json) stores the value with the executable wrapped in a
    literal pair of escaped quotes baked INTO the JSON string —
    `"\\"/path\\""` — so the parsed Python string starts and ends with a real
    `"` character. A plain `.split()` on that string cuts a PRDT_HOME path
    containing a space at the first whitespace token even though the quoting
    marks it as one path — a correctly-registered machine judged not-prdt
    forever, and the repair doctor prints never changes anything because the
    registration was already correct (D3, measured repro: PRDT_HOME with a
    space). `shlex.split` parses the quoting the way a POSIX shell would
    instead, so a quoted path with an internal space stays one token. A real
    custom statusLine may carry arguments after the executable; only the
    first token is taken, same convention `hook_registration_warnings` uses
    for hook commands above.

    Raises `_StatuslineUnparseable` (N2) on unbalanced quoting rather than
    guessing a token via a naive fallback split — see that class's docstring
    for why a guess here is worse than surfacing the failure."""
    if not cmd_raw:
        return None
    try:
        tok = shlex.split(cmd_raw)
    except ValueError:
        raise _StatuslineUnparseable(cmd_raw)
    return tok[0] if tok else None


def statusline_classify(cmd_raw, anchor=None):
    """(state, exe_path) for one statusLine command string already known to be
    present and well-formed (the "cmd" kind from `_statusline_layer_state`).
    state is one of "malformed" / "healthy" / "not-prdt" / "broken" /
    "unparseable" (N2: `shlex.split` could not tokenize the raw command at
    all — exe_path is None for this one, same as "malformed", but it must
    never be CONFUSED with "absent": the key is present and has a value, we
    simply cannot read it, which is not evidence of health either).

    B1 (the classification boundary): "absent" must mean exactly one thing
    everywhere in this check — the `statusLine` key is not present in a
    settings file at all (`_statusline_layer_state`'s "no-opinion" kind, the
    only path that ever reaches `_statusline_state_warning("absent", ...)`).
    This function is only ever called on a value `_statusline_layer_state`
    already classified "cmd" — the key IS present and its raw string is
    non-blank — so nothing in here may return "absent" no matter how the
    value fails to resolve to a real executable. `shlex.split` can still
    tokenize a present, non-blank string down to an empty first token (a
    bare quote pair — `'""'`, `"''"` — tokenizes to one token, the empty
    string) or no tokens at all; that is a malformed VALUE, exactly the same
    "key present, unusable" bucket `_statusline_layer_state`'s own
    "malformed" kind covers for a missing/non-string `command` (D1), not a
    missing key. Four rounds of shape-specific patches here (blank string,
    whitespace-only, unbalanced quoting) each blocked one input shape while
    this boundary kept relabeling "no executable could be extracted" as "the
    key is absent" for whatever shape they missed — the fix is this
    boundary, once, for the whole input CLASS: any value this function
    cannot resolve to an executable returns "malformed", never "absent".
    See the module-comment above for what each state means and how it is
    repaired.

    `anchor`: directory a RELATIVE registered path resolves against. Decision
    (D4): anchor at the project root the check is running for — matching
    Claude Code's own session cwd (a session's hooks run with PWD == session
    cwd per docs/wiki/fact--claude-hooks.md, and the statusLine command is the
    same kind of harness-spawned process) — rather than doctor's OWN process
    cwd, which can be an arbitrary nested subdirectory under the project and
    previously made a relative registration judge differently run to run.
    None only when no project root applies; a relative path then resolves
    against doctor's own cwd (undocumented, but no worse than before).

    `~/...` and `$VAR/...` are expanded first (D4) so a hand-written
    registration using either form is judged by the same rule as a plain
    absolute path — both used to be misjudged not-prdt even when they pointed
    exactly at the prdt statusline."""
    try:
        exe = _statusline_command_exe(cmd_raw)
    except _StatuslineUnparseable:
        return "unparseable", None
    if not exe:
        return "malformed", None
    exe = os.path.expandvars(os.path.expanduser(exe))
    target = statusline_prdt_path()
    p = Path(exe)
    if not p.is_absolute() and anchor is not None:
        p = Path(anchor) / p
    try:
        is_prdt = p.resolve() == target.resolve()
    except OSError:
        is_prdt = str(p) == str(target)
    if not is_prdt:
        return "not-prdt", exe
    # target, not p/exe: is_prdt already proves they resolve to the same
    # place, and target is always absolute — sidesteps re-deriving existence
    # from a possibly-relative exe string against whatever cwd happens to be
    # live at check time (the same class of bug D4 fixes above).
    if not (target.is_file() and os.access(target, os.X_OK)):
        return "broken", exe
    return "healthy", exe


def _statusline_layer_state(path):
    """Everything one settings file has to say about statusLine, teasing apart
    three things a single None from `read_json` used to conflate (D1/D2):

      - "no-opinion": the file doesn't exist, or parses as a JSON object with
        no `statusLine` key at all. Falls through to the next layer down.
      - "corrupt": the file EXISTS but isn't parseable JSON (or isn't a JSON
        object) — a different, worse problem than "nothing registered": the
        content is simply unknown. For the user-level file this matters
        operationally too (D2) — `install.sh --statusline`'s jq merge cannot
        even parse this file, so the "absent" repair doctor used to print
        here never converges; it must be named and repaired differently.
      - "malformed": a `statusLine` key IS present but its value can't be
        read as a usable command (bare string, object with no/non-string
        `command`). Per Claude Code's documented per-key shallow merge, a
        higher layer overrides the same-named key at a lower layer purely by
        being SET — so this key's mere PRESENCE shadows whatever is
        registered below it, even though the value itself is unusable (D1).
        DECISION: this always warns rather than silently falling through.
        The alternative — treating a malformed-but-present key as
        "no-opinion" — is exactly the false negative D1 reported: a dead
        statusline with a healthy layer sitting unreachable underneath it,
        and doctor silent. [Residue: Claude Code's own live behavior on this
        exact malformed shape is undocumented and could not be
        render-verified on this machine (headless, sandbox HOME can't log
        in) — where the two possible readings differ, this takes the one
        that WARNS, never the one that stays silent. Same note in T-500's
        `## Outcome`.]

    Returns (kind, raw_cmd) — raw_cmd is only ever non-None for kind == "cmd"."""
    p = Path(path)
    if not p.is_file():
        return "no-opinion", None
    try:
        text = p.read_text(encoding="utf-8")
    except OSError:
        return "no-opinion", None
    try:
        settings = json.loads(text)
    except ValueError:
        return "corrupt", None
    if not isinstance(settings, dict):
        return "corrupt", None
    if "statusLine" not in settings:
        return "no-opinion", None
    cmd = _statusline_command(settings)
    if cmd is None:
        return "malformed", None
    return "cmd", cmd


def _statusline_project_override(root_dir):
    """(layer_path, kind, raw_cmd) for the first of settings.local.json /
    settings.json under root_dir/.claude that has an OPINION (local wins per
    Claude Code's own documented precedence) — kind is "corrupt" / "malformed"
    / "cmd", never "no-opinion" when layer_path is not None. (None, None,
    None) means neither file has any opinion at all, and the caller falls
    through to the user-level file."""
    for name in ("settings.local.json", "settings.json"):
        p = Path(root_dir) / ".claude" / name
        kind, cmd = _statusline_layer_state(p)
        if kind != "no-opinion":
            return p, kind, cmd
    return None, None, None


def _statusline_state_warning(state, exe, source, is_project, project_root=None):
    """One warning line for a non-healthy state at one source file, or None for
    healthy. Every branch names the exact repair command per the ticket's
    acceptance; project-level "not-prdt" is the one case install.sh cannot
    repair (it never touches project files) — that line prints an explicit,
    hand-run jq command instead of inventing a second silent-clobber path."""
    target = statusline_prdt_path()
    if state == "healthy":
        return None
    if state == "absent":
        return (f"statusline: not registered anywhere for this project (no statusLine in "
                f"{source}, and no project-level override) — "
                f"{_statusline_repair_phrase('', '--statusline')}")
    if state == "unparseable":
        # N2: shlex couldn't tokenize the raw command at all (unbalanced
        # quoting) — never treat that as evidence of health. Same repair
        # split as "not-prdt": project-level files are never touched by
        # install.sh, so only an explicit hand-run jq command converges there.
        if is_project:
            return (f"statusline: {source} statusLine command could not be parsed (unbalanced "
                     f"quoting) — doctor cannot tell whether this project-level entry is the "
                     f"prdt statusline or something else, and an unparseable value is not "
                     f"evidence of health — repair (explicit, edits only this file): "
                     f"`t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" && mv \"$t\" {source}`")
        return (f"statusline: {source} statusLine command could not be parsed (unbalanced "
                f"quoting) — doctor cannot tell whether it points at the prdt statusline "
                f"({target}) or something else, and an unparseable value is not evidence of "
                f"health — {_statusline_repair_phrase('force re-registers, overwrites the current entry', '--statusline')}")
    if state == "not-prdt":
        if is_project:
            return (f"statusline: {source} statusLine points at {exe} — this project-level "
                     f"entry silently wins over any user-level prdt registration for sessions "
                     f"opened at {project_root} — repair (explicit, edits only this file): "
                     f"`t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" && mv \"$t\" {source}`")
        return (f"statusline: {source} statusLine points at {exe} — not the prdt statusline "
                f"({target}) — {_statusline_repair_phrase('explicit force, overwrites the current entry', '--statusline')}")
    # broken: registered AT the prdt path, but the file is missing/not executable
    reason = "missing" if not target.exists() else "not executable"
    return (f"statusline: {source} statusLine points at the prdt statusline path ({exe}), but "
            f"that file is {reason} — {_statusline_repair_phrase('re-mirrors + chmods it')}")


def _statusline_corrupt_warning(source, is_project):
    """D2: the file exists but isn't parseable JSON (or isn't a JSON object) —
    reported as its own state, distinct from "absent", because the repair for
    "absent" (`install.sh --statusline`) does not converge here: its jq merge
    step cannot even parse this file (rc=1), so printing that command alone
    repeats the same warning forever. Project-level files are never touched by
    install.sh at all (same posture as the not-prdt project branch), so that
    repair is hand-editing either way; only the user-level file gets a repair
    that reaches all the way to healthy in one line."""
    if is_project:
        return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a "
                f"statusLine is registered here (this is \"corrupt\", not \"absent\"); project "
                f"files are never touched automatically — hand-repair the JSON, or if it isn't "
                f"recoverable, move it aside: `mv {source} {source}.corrupt-$(date +%s)`")
    install_cmd = _statusline_install_cmd('--statusline')
    # N3: a plain `cp {source} {source}.bak` overwrites an existing .bak
    # unrecoverably (the corrupt file itself survives either way, but a prior
    # backup does not) — walk .bak, .bak.1, .bak.2, ... until an unused name
    # is found, same one-line copy-pasteable shape as the rest of this repair.
    backup = (f"b={source}.bak; n=1; while [ -e \"$b\" ]; do b={source}.bak.$n; "
              f"n=$((n+1)); done; cp {source} \"$b\"")
    reset = f"{backup} && echo '{{}}' > {source}"
    if install_cmd is None:
        # B2: install_cmd unknown (PRDT_REPO missing from prdt.env) — the old
        # code still spliced it into TWO backtick-wrapped spots below (a
        # prose reference and the tail of a compound `&&` chain) regardless,
        # so the broken fallback text corrupted both. State plainly instead:
        # doctor can still hand over the runnable reset-and-backup half, but
        # not the registration half.
        return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a statusLine "
                f"is registered here (this is \"corrupt\", not \"absent\"), and install.sh's "
                f"settings merge (jq) fails to parse this file as-is (rc=1) without fixing it, so "
                f"repair needs two steps: reset the file first (backup picks an unused name so it "
                f"never clobbers an existing .bak): `{reset}` — then register, but doctor could not "
                f"determine the exact command (PRDT_REPO not found in {prdt_home()}/prdt.env) — "
                f"locate install.sh in the prdt repo checkout and run it there with --statusline")
    return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a statusLine "
            f"is registered here (this is \"corrupt\", not \"absent\"), and `{install_cmd}`'s "
            f"settings merge (jq) fails to parse this file as-is (rc=1) without fixing it, so "
            f"that command alone never converges — reset the file first, then register (backup "
            f"picks an unused name so it never clobbers an existing .bak): "
            f"`{reset} && {install_cmd}`")


def _statusline_malformed_warning(source, is_project, project_root=None):
    """D1: a `statusLine` key IS present but its value can't be read as a
    usable command. See the DECISION note in `_statusline_layer_state` for why
    this always warns rather than falling through, and the residue note about
    Claude Code's unverified live behavior on this shape."""
    if is_project:
        return (f"statusline: {source} has a `statusLine` key present but its `command` is "
                 f"missing or not a string (malformed) — this key's mere presence shadows any "
                 f"statusLine registered at a lower-priority level for sessions opened at "
                 f"{project_root}, even though the value itself is unusable — repair (explicit, "
                 f"edits only this file): `t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" "
                 f"&& mv \"$t\" {source}`")
    return (f"statusline: {source} has a `statusLine` key present but its `command` is missing "
            f"or not a string (malformed) — nothing prdt-controlled is confirmed registered here "
            f"— {_statusline_repair_phrase('force re-registers, overwrites the malformed value', '--statusline')}")


def _statusline_layer_warning(kind, cmd, source, is_project, project_root=None, anchor=None):
    """One warning line for a non-healthy layer, or None. Dispatches on the
    `_statusline_layer_state` kind: "corrupt" and "malformed" get their own
    messages (D2/D1); "cmd" goes through classify + the existing per-state
    messages (healthy/not-prdt/broken) — plus classify's OWN "malformed"
    outcome (B1: a present, non-blank value that still tokenizes to no
    executable, e.g. a bare quote pair), routed to the exact same
    `_statusline_malformed_warning` as the "malformed" kind above so both
    "key present, value unusable" paths converge on one message that names
    the file/key that's actually the problem, never "absent"."""
    if kind == "corrupt":
        return _statusline_corrupt_warning(source, is_project)
    if kind == "malformed":
        return _statusline_malformed_warning(source, is_project, project_root)
    state, exe = statusline_classify(cmd, anchor=anchor)
    if state == "malformed":
        return _statusline_malformed_warning(source, is_project, project_root)
    return _statusline_state_warning(state, exe, source, is_project, project_root)


def statusline_warnings(root):
    # Same early-out idiom as hook_registration_warnings above: no install
    # mirror on this machine at all (never ran install.sh — e.g. running
    # straight out of a repo checkout, which most of this file's own tests
    # do) is "not yet installed", not "installation drifted" — not this
    # check's business. Gated on hooks/, mirrored in the SAME install.sh §1
    # step as bin/statusline-prdt.sh, so its presence is the one signal this
    # machine ever ran install.sh at all. (D5: an installed machine — hooks/
    # present — whose statusline was simply never registered must still fall
    # THROUGH this gate and warn; the gate only silences a machine with no
    # install mirror at all, never a real absent-registration defect on one
    # that has it.)
    if not (prdt_home() / "hooks").is_dir():
        return Skipped(f"no install mirror at {prdt_home() / 'hooks'} — this machine never ran "
                       "install.sh, so there is no registration to check")
    root = Path(root)
    roots = [root]
    cr = code_root(root)
    if cr.resolve() != root.resolve():
        roots.append(cr)  # physically split (v1.3 #4) — both are real dev cwds (T-408)

    warns = []
    falls_through = False
    for r in roots:
        layer_path, kind, cmd = _statusline_project_override(r)
        if layer_path is None:
            falls_through = True
            continue
        w = _statusline_layer_warning(kind, cmd, layer_path, is_project=True, project_root=r, anchor=r)
        if w:
            warns.append(w)

    if falls_through:
        user_path = claude_settings_path()
        kind, cmd = _statusline_layer_state(user_path)
        if kind == "no-opinion":
            w = _statusline_state_warning("absent", None, user_path, is_project=False)
        else:
            w = _statusline_layer_warning(kind, cmd, user_path, is_project=False, anchor=root)
        if w:
            warns.append(w)
    return warns


def override_line_byte_warnings(f, label):
    """T-719: every physical line of one override file over `CAPS['override_line_bytes']`,
    each named by file:line with its byte count. Measured on the raw bytes as written
    (`- ` prefix included, line break excluded) — never on decoded characters."""
    cap = CAPS["override_line_bytes"]
    return [f"override: {label}:{n} is {len(raw)} B (budget {cap} B, CAPS['override_line_bytes']) "
            f"— redraft the line shorter"
            for n, raw in enumerate(f.read_bytes().splitlines(), 1) if len(raw) > cap]


def override_warnings(root):
    """Override files are injected once per session start (and after a compaction)
    as their own hook output — NOT on every turn (T-586: the "every turn" this
    docstring used to claim was one machine's unregistered shim). Both layers get
    the same cap as a curation budget for that block, and a project line that has
    become a verbatim restatement of a machine line is pure waste in it — flag it
    for the Retro align step. Register rules (voice, form, structure, address) do
    not belong here at all; they are the register object (`register_warnings`)."""
    warns = []
    layers = (("machine", prdt_home() / "overrides"),
              ("project", root / ".prdt" / "overrides"))
    for persona in PERSONAS:
        seen = {}
        for label, d in layers:
            f = d / f"{persona}.md"
            if not f.is_file():
                continue
            lines = f.read_text(encoding="utf-8").splitlines()
            if len(lines) > CAPS["override"]:
                warns.append(f"override: {label} {persona}.md is {len(lines)} lines "
                             f"(cap {CAPS['override']}) — curate down")
            warns += override_line_byte_warnings(f, f"{label} {persona}.md")
            for n, raw in enumerate(lines, 1):
                key = normalize_rule_line(raw)
                if not is_rule_line(raw, key):
                    continue
                prev = seen.get(key)
                if prev and prev[0] != label:
                    warns.append(f"override: {persona} — {prev[0]} L{prev[1]} and {label} L{n} "
                                 f"are the same rule after normalization; drop the project line "
                                 f"or give it a reason for diverging")
                elif not prev:
                    seen[key] = (label, n)
    # T-586: the playbook-scoped machine store, `overrides/playbooks/<name>.md`.
    # Same line cap (it is one more block a worker reads). A name that is no
    # persona's playbook is the silent failure the inject hook's index cannot
    # show: the index walks canonical playbook names, so such a file is never
    # listed and binds nobody — name it here.
    store = prdt_home() / "overrides" / "playbooks"
    if store.is_dir():
        droot = discipline_root()
        for f in sorted(store.glob("*.md")):
            name = f.stem
            lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
            if len(lines) > CAPS["override"]:
                warns.append(f"override: machine playbooks/{name}.md is {len(lines)} lines "
                             f"(cap {CAPS['override']}) — curate down")
            warns += override_line_byte_warnings(f, f"machine playbooks/{name}.md")
            owners = [p for p in PERSONAS
                      if droot is not None and (droot / p / "playbooks" / f"{name}.md").is_file()]
            if not owners:
                warns.append(f"override: playbooks/{name}.md names no playbook of any persona — "
                             f"the session index never lists it, so it binds nobody (typo? "
                             f"the legal names are the persona `playbooks/_index.md` menus)")
    return warns


# ── package-default override lines (T-1736) ───────────────────────────────────
# T-1462 replay (2026-12-03): a rule held only while it sat in the machine-override layer and
# regressed in every canonical placement — so the package ships it AS an override line.
# Source: `packages/core/override-defaults/<persona>.md` (beside discipline/, never inside it):
# its first `# ` line is the header a NEW file opens with, every `- ` line is one default line.
# Writer: install.sh and the GUI bootstrap, both through `prdt _override-defaults <dir>` — one
# implementation, so the two produce the same bytes. A line goes into
# `$PRDT_HOME/overrides/<persona>.md` once: appended after the user's lines (no user line is
# rewritten, reordered or deleted), or created with the header when the file is absent. What
# install handled lives OUTSIDE overrides/, in `$PRDT_HOME/override-defaults.json`
# (`{"lines": {persona: [{"line", "added"}]}}`); a line in that record is never offered again,
# so one the user deleted stays deleted. `added: false` = the file already held that rule
# (normalized) when install met it — the user wrote it; doctor names it so.
# A reworded shipped line (T-719): `override-defaults/superseded.json` maps {persona: {old: new}}.
# A recorded old line makes its new wording known (never appended beside it); the old line is
# rewritten to the new one in place only when the record says the package added it AND the file
# still holds those exact bytes — a line the user wrote, edited or removed stays as it is.
OVERRIDE_DEFAULTS_RECORD = "override-defaults.json"
OVERRIDE_DEFAULTS_SUPERSEDED = "superseded.json"


def read_superseded_defaults(src_dir):
    """{persona: {old line: new line}} from the package's superseded map; {} when absent or not
    that shape (an unusable map only means no in-place rewrite, never a lost user line)."""
    try:
        data = json.loads((Path(src_dir) / OVERRIDE_DEFAULTS_SUPERSEDED).read_bytes().decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {p: {o: n for o, n in m.items() if isinstance(o, str) and isinstance(n, str)}
            for p, m in data.items() if p in PERSONAS and isinstance(m, dict)}


def _replace_superseded(text, swaps):
    """(new text, the old lines it replaced): every line byte-identical to a key of `swaps` becomes
    its new wording, or is dropped when that wording is already in the file (or already written).
    Split on LF only and each line's own break kept (CRLF stays CRLF, a lone CR stays inside its
    line), so every byte but the swapped line's wording comes back as it was (T-719)."""
    parts = re.split(r"(?<=\n)(?=.)", text, flags=re.S)
    present = {normalize_rule_line(p.rstrip("\r\n")) for p in parts}
    out, hit = [], []
    for p in parts:
        eol = "\r\n" if p.endswith("\r\n") else "\n" if p.endswith("\n") else ""
        new = swaps.get(p[:len(p) - len(eol)])
        if new is None:
            out.append(p)
            continue
        hit.append(p[:len(p) - len(eol)])
        if normalize_rule_line(new) not in present:
            out.append(new + eol)
            present.add(normalize_rule_line(new))
    return "".join(out), hit


def read_override_defaults_record():
    """{persona: [{"line", "added"}]} from the record; {} when the record is absent; None when it is
    there but cannot be used (unreadable, a directory, not UTF-8, not JSON, nested past the parser,
    not the {"lines": {persona: [{"line": str}]}} shape). None means "what the user removed is not
    known": the caller adds no line, so a removed default never comes back (T-1736, user's call A)."""
    path = prdt_home() / OVERRIDE_DEFAULTS_RECORD
    try:
        data = json.loads(path.read_bytes().decode("utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError):   # UnicodeDecodeError is a ValueError
        return None
    lines = data.get("lines") if isinstance(data, dict) else None
    if not isinstance(lines, dict):
        return None
    out = {}
    for persona, rows in lines.items():
        if not isinstance(rows, list) or not all(isinstance(r, dict) and isinstance(r.get("line"), str)
                                                 for r in rows):
            return None
        if persona in PERSONAS:
            out[persona] = [{"line": r["line"], "added": r.get("added") is True} for r in rows]
    return out


def parse_override_defaults(path):
    """(header, lines) of one package defaults file: the first `# ` line before any default
    line is the header; every `- ` line is a default line; anything else is ignored."""
    header, lines = None, []
    for raw in path.read_text(encoding="utf-8").splitlines():
        if raw.startswith("# ") and header is None and not lines:
            header = raw
        elif raw.startswith("- "):
            lines.append(raw.rstrip())
    return header, lines


def _write_new_file(path, text, mode=0o644):
    import tempfile
    note_home_write(path)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:   # bytes as given, no newline mapping
            fh.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def _append_whole(path, text):
    """Append `text` to the user's file, all of it or none: user bytes stay as written (append only),
    and a write that fails part-way is cut back to the file's size before it (T-1736)."""
    note_home_write(path)
    data = text.encode("utf-8")
    # O_NOFOLLOW: a link put at the leaf after the caller's lstat fails here (ELOOP), its target untouched
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW)
    with os.fdopen(fd, "ab", buffering=0) as fh:   # unbuffered: a failed write is seen here, not at close
        size = os.fstat(fh.fileno()).st_size
        try:
            done = 0
            while done < len(data):
                done += fh.write(data[done:])
        except OSError:
            with contextlib.suppress(OSError):
                os.ftruncate(fh.fileno(), size)
            raise


def apply_override_defaults(src_dir):
    """Put each package default line not yet handled into this machine's override file.
    Returns the human notes (catalog lines) of what it did."""
    mt = load_messages()
    cap = CAPS["override"]
    odir = prdt_home() / "overrides"
    with contextlib.suppress(OSError):   # cannot create it → each file write below fails → its note
        odir.mkdir(parents=True, exist_ok=True)
    record = read_override_defaults_record()
    if record is None:
        # the record is the only thing that knows which defaults the user removed: add nothing,
        # leave it byte-identical, one note (T-1736)
        return [msg(mt, "override_defaults.record_not_readable")]
    superseded = read_superseded_defaults(src_dir)
    notes, present_notes, changed = [], [], False
    for f in sorted(Path(src_dir).glob("*.md")):
        persona = f.stem
        if persona not in PERSONAS:
            continue
        header, defaults = parse_override_defaults(f)
        rows = record.setdefault(persona, [])
        known = {normalize_rule_line(r["line"]) for r in rows}
        sup = superseded.get(persona, {})
        known |= {normalize_rule_line(new) for old, new in sup.items() if normalize_rule_line(old) in known}
        swaps = {old: new for old, new in sup.items() if any(r["added"] and r["line"] == old for r in rows)}
        todo = [ln for ln in defaults if normalize_rule_line(ln) not in known]
        if not todo and not swaps:
            continue
        target = odir / f"{persona}.md"
        # Every way this machine file can fail (not a regular file, not UTF-8, unreadable, unwritable)
        # is a note and a skip, never an abort: install.sh and the GUI bootstrap go on (T-1736).
        try:
            try:
                os.lstat(target)
                present_on_disk = True
            except FileNotFoundError:
                present_on_disk = False
            is_file = present_on_disk and target.is_file()
        except OSError:   # overrides/ itself not searchable, …
            notes.append(msg(mt, "override_defaults.not_readable", persona=persona))
            continue
        if present_on_disk and target.is_symlink():
            # a link: never written through to whatever it points at
            notes.append(msg(mt, "override_defaults.symlink", persona=persona))
            continue
        if present_on_disk and not is_file:
            notes.append(msg(mt, "override_defaults.not_file", persona=persona))
            continue
        if is_file:
            try:
                # bytes, not read_text: universal newlines would turn CRLF into LF on rewrite (T-719)
                text = target.read_bytes().decode("utf-8")
            except UnicodeDecodeError:
                # not UTF-8 text: the inject hook withholds such a body with a notice; install leaves
                # it byte-identical, records nothing for it and goes on — a note, never an abort
                notes.append(msg(mt, "override_defaults.not_text", persona=persona))
                continue
            except OSError:
                # unreadable (no read permission, I/O error, …): same skip — untouched, unrecorded, a note
                notes.append(msg(mt, "override_defaults.not_readable", persona=persona))
                continue
            if swaps:
                new_text, hit = _replace_superseded(text, swaps)
                if hit:
                    try:
                        if not os.access(target, os.W_OK):
                            raise PermissionError(str(target))
                        _write_new_file(target, new_text, mode=os.stat(target).st_mode & 0o7777)
                    except OSError:
                        notes.append(msg(mt, "override_defaults.not_writable", persona=persona))
                        continue
                    text = new_text
                    for old in set(hit):
                        new = swaps[old]
                        i = next(i for i, r in enumerate(rows) if r["added"] and r["line"] == old)
                        if any(r["line"] == new for r in rows):
                            del rows[i]
                        else:
                            rows[i] = {"line": new, "added": True}
                    notes.append(msg(mt, "override_defaults.replaced", persona=persona, n=len(set(hit))))
                    changed = True
            existing = text.splitlines()
        else:
            text, existing = None, ([header] if header else [])
        have = {normalize_rule_line(ln) for ln in existing if is_rule_line(ln, normalize_rule_line(ln))}
        present = [ln for ln in todo if normalize_rule_line(ln) in have]
        missing = [ln for ln in todo if normalize_rule_line(ln) not in have]
        room = max(cap - len(existing), 0)
        fits, over = missing[:room], missing[room:]
        if fits:
            body = "".join(ln + "\n" for ln in fits)
            try:
                if text is None:
                    _write_new_file(target, "".join(ln + "\n" for ln in existing) + body)
                else:
                    _append_whole(target, ("\n" if text and not text.endswith("\n") else "") + body)
            except OSError:
                # not writable: nothing of this run stays in the file, nothing recorded for this persona
                notes.append(msg(mt, "override_defaults.not_writable", persona=persona))
                continue
            notes.append(msg(mt, "override_defaults.added", persona=persona, n=len(fits)))
        if present:   # printed only once the record holds them (below): "recorded only" must be true
            present_notes.append(msg(mt, "override_defaults.present", persona=persona, n=len(present)))
        if over:
            notes.append(msg(mt, "override_defaults.cap", persona=persona, n=len(over), cap=cap))
        rows.extend({"line": ln, "added": False} for ln in present)
        rows.extend({"line": ln, "added": True} for ln in fits)
        changed = changed or bool(present or fits)
    if changed:
        try:
            _write_new_file(prdt_home() / OVERRIDE_DEFAULTS_RECORD,
                            json.dumps({"lines": {p: record[p] for p in PERSONAS if record.get(p)}},
                                       ensure_ascii=False, indent=2) + "\n")
        except OSError:
            notes.append(msg(mt, "override_defaults.record_not_writable"))
            return notes
    return notes + present_notes


def cmd_override_defaults(args):
    """`prdt _override-defaults <dir>` — install.sh's and the GUI bootstrap's one seam (T-1736)."""
    for line in apply_override_defaults(args.src):
        print(line)


def override_origin_lines():
    """T-1736: per machine override file that holds a line install handled — which rule lines came
    from the package default and which the user wrote (L-numbers). Informational, never counted."""
    mt = load_messages()
    out = []
    for persona, rows in (read_override_defaults_record() or {}).items():
        f = prdt_home() / "overrides" / f"{persona}.md"
        if not rows or not f.is_file():
            continue
        added = {normalize_rule_line(r["line"]) for r in rows if r["added"]}
        dflt, user = [], []
        for n, raw in enumerate(f.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            key = normalize_rule_line(raw)
            if is_rule_line(raw, key):
                (dflt if key in added else user).append(f"L{n}")
        none = msg(mt, "doctor.override_origin.none")
        out.append(msg(mt, "doctor.override_origin", persona=persona,
                       defaults=", ".join(dflt) or none, user=", ".join(user) or none))
    return out


# ── T-609: history lines in injected text ─────────────────────────────────────
# The override cap counts lines; this judges what a line IS. A line injected into
# every session (override files, the session-start discipline set) has to change
# what the reader does. A line that only says where a rule came from — a source
# label, a ticket id, a date, a count of past occurrences — changes nothing and
# costs its bytes on every session (2026-09-11: an override written at 778 B held
# 471 B of `Source:` · `Precedent:` · `Symptom:`). Judgment basis, per class:
#   provenance label  the line opens with Source/Origin/Precedent/History/Symptom/
#                     Incident/Background/Provenance or 출처/선례/증상/유래/경위/배경
#                     and a colon: the label itself declares the line as history.
#   ticket id         `T-<digits>` or a prefixed `T-PATCH-003` · `T-ARC-001` (the
#                     ticket id grammar of TICKET_ID_RE): an id names the case a rule
#                     was learned from; the act it asks for is the same with it removed.
#   date              `YYYY-MM-DD`: when a rule was learned, not what to do.
#   precedent count   "seen/observed/happened/recurred N times", "N건째 · N회 관측":
#                     a tally of past cases.
# Not history (masked before matching): a wiki citation `machine:fact--…` /
# `fact--…` slug — the overrides contract lets a line point at the page that
# holds its details, and the page is read only when needed — and a URL.
# False-positive allowance: a ticket id or date used as a live target ("until
# T-123 lands, …", "after 2027-01-01, …") is flagged too. Accepted: such a line
# expires, and its expiry is the history the reader cannot act on; the notice is
# advisory at write time and one doctor line, never a block or an undo. Measured
# 2026-12-03 over every installed override and the hot discipline set of all
# four personas: 0 hits, so 0 false positives; the bar for widening a class is
# that it stays at ≤ 1 false positive per 50 injected lines on that same set.
_HISTORY_MASK_RE = re.compile(r"\b(?:machine:|project:)?[\w.]+(?:-[\w.]+)*--[\w.-]+|\bhttps?://\S+")
HISTORY_LINE_RULES = (
    ("provenance label", re.compile(
        r"^(?:[-*+]|\d+[.)])?\s*[*_]*\s*(?:source|origin|precedents?|history|symptoms?|incidents?|"
        r"background|provenance|출처|선례|증상|유래|경위|배경)\s*[*_]*\s*[:：]", re.I)),
    ("ticket id", re.compile(r"(?<![\w-])T-(?:[A-Z][A-Z0-9]*-)?\d{1,5}(?![\w-])")),
    ("date", re.compile(r"(?<!\d)20\d\d-[01]\d-[0-3]\d(?!\d)")),
    ("precedent count", re.compile(
        r"\b(?:seen|observed|happened|occurred|recurred|recorded)\s+(?:\d+|once|twice|thrice|"
        r"three|four|five|several|many)\b(?:\s+times)?|\d+\s*(?:건|회|번)\s*(?:째|관측|발생|재발)", re.I)),
)


def history_line_reasons(line):
    """Classes of HISTORY_LINE_RULES the line matches (empty = a behavior line)."""
    s = _HISTORY_MASK_RE.sub(" ", unicodedata.normalize("NFKC", line)).strip()
    if not s:
        return []
    return [name for name, rx in HISTORY_LINE_RULES if rx.search(s)]


def history_line_hits(text):
    """[(line_no, reasons, line)] for every history line in `text`."""
    out = []
    for n, raw in enumerate(text.splitlines(), 1):
        r = history_line_reasons(raw)
        if r:
            out.append((n, r, raw.strip()))
    return out


def _history_doctor_line(label, n, reasons, raw):
    return (f"{label} L{n} history line ({' · '.join(reasons)}): \"{one_line(raw)[:80]}\" "
            f"— keep the rule, move the provenance to the ticket or the wiki log")


def override_history_warnings(root):
    """T-609: history lines in either override layer and the playbook-scoped store —
    beside the line cap (`override_warnings`): that one counts, this one reads."""
    files = []
    for persona in PERSONAS:
        files.append((f"override: machine {persona}.md", prdt_home() / "overrides" / f"{persona}.md"))
        files.append((f"override: project {persona}.md", Path(root) / ".prdt" / "overrides" / f"{persona}.md"))
    store = prdt_home() / "overrides" / "playbooks"
    if store.is_dir():
        files += [(f"override: machine playbooks/{f.name}", f) for f in sorted(store.glob("*.md"))]
    warns = []
    for label, f in files:
        if f.is_file():
            for n, reasons, raw in history_line_hits(f.read_text(encoding="utf-8", errors="replace")):
                warns.append(_history_doctor_line(label, n, reasons, raw))
    return warns


def hot_discipline_files(droot):
    """The session-start discipline set as files: doctrine · contracts · each persona's
    habit · every moment file (a moment's sections ride session start or the moment
    itself — injected either way). Menus are generated from playbook frontmatter."""
    if not droot:
        return []
    out = []
    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.is_file():
            out.append(("doctrine.md", cand))
            break
    out.append(("contracts.md", droot / "contracts.md"))
    out += [(f"{p}/habit.md", droot / p / "habit.md") for p in PERSONAS]
    mdir = droot / "moments"
    if mdir.is_dir():
        out += [(f"moments/{f.name}", f) for f in sorted(mdir.glob("*.md"))]
    return [(label, f) for label, f in out if f.is_file()]


def discipline_history_warnings(droot):
    """T-609: history lines in the hot discipline set — beside the line and byte caps."""
    if not droot:
        return Skipped("no discipline root — see `discipline menus`")
    warns = []
    for label, f in hot_discipline_files(droot):
        for n, reasons, raw in history_line_hits(f.read_text(encoding="utf-8", errors="replace")):
            warns.append(_history_doctor_line(f"discipline: {label}", n, reasons, raw))
    return warns


_HOT_OVERRIDE_RE = re.compile(r"/\.prdt/overrides/(?:playbooks/)?[^/]+\.md$")
_HOT_DISCIPLINE_RE = re.compile(
    r"/discipline/(?:contracts\.md|(?:po|designer|developer|qa)/habit\.md|moments/[^/]+\.md)$|/doctrine\.md$")
_HISTORY_HOOK_MAX = 5


def _history_patch_plus(patch):
    """[(new_line_no, text)] for the `+` lines of a structuredPatch, numbered from each
    hunk's newStart (context lines advance the count, `-` lines do not)."""
    out = []
    for h in patch:
        if not isinstance(h, dict):
            continue
        n = h.get("newStart") if isinstance(h.get("newStart"), int) else None
        for l in h.get("lines") or []:
            if not isinstance(l, str) or l.startswith(("-", "\\")):
                continue
            if l.startswith("+"):
                out.append((n, l[1:]))
            if n is not None:
                n += 1
    return out


def _history_added_lines(ev, text):
    """[(line_no | None, judged, shown)] for the history lines this Write/Edit/MultiEdit
    put into the file. `text` = the file after the write (line-number fallback).
    Write: the `+` lines of its patch; an empty patch on an update is a no-op rewrite
    (nothing added); no patch, or a create, judges the whole content.
    Edit · MultiEdit: an edit's new lines minus the lines it replaced (a fragment when
    the edit is mid-line), placed on the patch `+` line holding it, else on the file
    line where its new_string sits — never on the first line that merely equals it."""
    ti = ev.get("tool_input") or {}
    tool = ev.get("tool_name")
    tr = ev.get("tool_response") if isinstance(ev.get("tool_response"), dict) else {}
    patch = tr.get("structuredPatch")
    plus = _history_patch_plus(patch) if isinstance(patch, list) else None
    if tool == "Write":
        if plus:
            return [(n, l, l) for n, l in plus if history_line_reasons(l)]
        if plus is not None and tr.get("type") != "create":
            return []
        return [(n, l, l) for n, l in enumerate((ti.get("content") or "").splitlines(), 1)
                if history_line_reasons(l)]
    if tool == "Edit":
        pairs = [(ti.get("old_string") or "", ti.get("new_string") or "")]
    elif tool == "MultiEdit":
        pairs = [(e.get("old_string") or "", e.get("new_string") or "") for e in ti.get("edits") or []
                 if isinstance(e, dict)]
    else:
        return []
    file_lines = text.splitlines()
    used = set()
    out = []
    for old, new in pairs:
        old, new = str(old), str(new)
        before = set(old.splitlines())
        for k, frag in enumerate(new.splitlines()):
            if frag in before or not history_line_reasons(frag):
                continue
            n = None
            for i, (pn, pl) in enumerate(plus or []):
                if i not in used and frag in pl:
                    used.add(i)
                    n = pn
                    break
            if n is None and new and new in text:
                n = text.count("\n", 0, text.index(new)) + 1 + k
            shown = file_lines[n - 1] if isinstance(n, int) and 0 < n <= len(file_lines) else frag
            out.append((n, frag, shown))
    return out


def history_line_notice(ev):
    """PostToolUse additionalContext for a write that adds a history line to an
    injected file (override · hot discipline), or None. Rides prdt-wordlist-check.sh."""
    if ev.get("tool_name") not in ("Write", "Edit", "MultiEdit"):
        return None
    fp = (ev.get("tool_input") or {}).get("file_path") or ""
    if not isinstance(fp, str) or not fp:
        return None
    f = Path(fp) if Path(fp).is_absolute() else Path(ev.get("cwd") or ".") / fp
    posix = f.as_posix()
    if not (_HOT_OVERRIDE_RE.search(posix) or _HOT_DISCIPLINE_RE.search(posix)):
        return None
    try:
        text = f.read_text(encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    added = _history_added_lines(ev, text)
    if not added:
        return None
    shown = posix
    for base in (str(ev.get("cwd") or ""), str(Path.home())):
        if base and posix.startswith(base.rstrip("/") + "/"):
            shown = ("~" if base == str(Path.home()) else "") + posix[len(base.rstrip("/")) + (0 if base == str(Path.home()) else 1):]
            break
    out = [f"[prdt history-line] {one_line(shown)} is injected; {len(added)} added line(s) are history. "
           f"This turn: keep the rule, move the provenance to the ticket or the wiki log."]
    for n, judged, line in added[:_HISTORY_HOOK_MAX]:
        out.append(f"- L{n if n is not None else '?'} ({' · '.join(history_line_reasons(judged))}): "
                   f"\"{one_line(line.strip())[:80]}\"")
    if len(added) > _HISTORY_HOOK_MAX:
        out.append(f"- {len(added) - _HISTORY_HOOK_MAX} more: prdt doctor")
    return "\n".join(out)


# ── register (T-586) — the PO's conversational register as an object ─────────

def _register_hook_path():
    """prdt-audience-inject.sh — named for the key it started with (T-326), now the
    resolver for the whole register object. The hook that is actually BOUND
    (install mirror) first, the repo copy next to this file as fallback — same
    preference order as `_session_start_hook_path()`."""
    for cand in (prdt_home() / "hooks" / "prdt-audience-inject.sh",
                 Path(__file__).resolve().parent / "hooks" / "prdt-audience-inject.sh"):
        if cand.is_file():
            return cand
    return None


def _resolver_timeout_s():
    """The resolver call's budget: 10 s, or `PRDT_RESOLVER_TIMEOUT_S` when set (T-1274 —
    one resolver run is ~1 s of jq spawns idle and passes 10 s on a loaded machine, and a
    timeout reads as `None`, i.e. "resolver not found"; the test harness scales it)."""
    try:
        v = float(os.environ.get("PRDT_RESOLVER_TIMEOUT_S", ""))
        return v if v > 0 else 10
    except ValueError:
        return 10


# Why the last `register_query` returned None: "missing" (no hook file, or an answer
# that could not be read — a pre-T-586 mirror) or "timeout" (the hook is there but did
# not finish inside `_resolver_timeout_s()`). T-1274: a timeout used to be reported as
# "not found — re-run install.sh", sending the person to reinstall on a busy machine.
_REGISTER_FAILURE = {"reason": None}


def register_failure_reason():
    return _REGISTER_FAILURE["reason"] or "missing"


def _register_not_found_exit():
    if register_failure_reason() == "timeout":
        sys.exit(msg(load_messages(), "register.error.resolver_timeout", seconds=f"{_resolver_timeout_s():g}"))
    sys.exit(msg(load_messages(), "register.error.resolver"))


def register_query(mode, droot=None):
    """Ask the resolver — `--list` (the domain) or `--resolve` (values + warnings).
    The hook is the single source of truth for what is legal; this CLI never
    re-implements the domain. None when the hook is absent, its answer could
    not be read (a pre-T-586 mirror prints nothing for either flag), or it timed
    out — `register_failure_reason()` tells which."""
    _REGISTER_FAILURE["reason"] = None
    hook = _register_hook_path()
    if hook is None:
        _REGISTER_FAILURE["reason"] = "missing"
        return None
    env = dict(os.environ)
    env["PRDT_HOME"] = str(prdt_home())
    if droot is not None:
        env["PRDT_DISCIPLINE"] = str(droot)
    try:
        r = subprocess.run(["bash", str(hook), mode], capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, env=env, timeout=_resolver_timeout_s())
        out = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else None
    except subprocess.TimeoutExpired:
        _REGISTER_FAILURE["reason"] = "timeout"
        return None
    except (OSError, ValueError):
        out = None
    if not isinstance(out, dict):
        _REGISTER_FAILURE["reason"] = "missing"
        return None
    return out


REGISTER_BODY_FM_KEYS = ("key", "value", "governs")


def register_warnings(droot):
    """The register file as the resolver reads it (unknown key · out-of-domain value
    · off-shape address · malformed line — each names its LINE so the person can
    fix it; the resolver already kept every one of them away from the PO), plus
    the bodies' byte budget and their `governs:` frontmatter (a body that does not
    state its surfaces has lost the property the object exists for)."""
    warns = []
    res = register_query("--resolve", droot)
    if res is None:
        if register_failure_reason() == "timeout":
            return Skipped(f"register resolver (prdt-audience-inject.sh) did not answer within "
                           f"{_resolver_timeout_s():g} s — the machine is busy; re-run prdt doctor later")
        return Skipped("register resolver (prdt-audience-inject.sh) not found or pre-T-586 — "
                       "re-run install.sh")
    for w in res.get("warnings") or []:
        warns.append(f"register: {res.get('file', '~/.prdt/register')} {w}")
    for w in res.get("body_warnings") or []:
        warns.append(f"register: {w}")
    rdir = (droot / "register") if droot else None
    if rdir is not None and rdir.is_dir():
        for p in sorted(rdir.glob("*.md")):
            size = p.stat().st_size
            if size > CAPS["register_body_bytes"]:
                warns.append(f"register: body {p.name} is {size:,} B (budget {CAPS['register_body_bytes']:,} B) — "
                             f"it is spliced raw into the PO's session start; curate down")
            text = p.read_text(encoding="utf-8")
            fm = text.split("---\n", 2)[1] if text.startswith("---\n") and text.count("---\n") >= 2 else ""
            missing = [k for k in REGISTER_BODY_FM_KEYS if not re.search(rf"^{k}:", fm, re.M)]
            if missing:
                warns.append(f"register: body {p.name} lacks frontmatter {', '.join(missing)} — "
                             f"a register body states its own scope (`governs:`) or it is prose, not an object")
    return warns


def _ascii_strip(s):
    """ASCII-only strip, matching prdt-audience-inject.sh's `trim()` (which runs
    under `LC_ALL=C`, so its POSIX `[:space:]` class is exactly these six bytes)
    byte for byte. Python's bare `str.strip()` treats far more as whitespace
    (NBSP U+00A0, the Unicode space separators, …) — that gap used to let
    `prdt register set address` silently drop a leading/trailing NBSP the
    resolver would have counted toward the byte cap and rejected (T-586 QA
    delta-grill defect). The resolver is canonical (contracts.md); this is what
    keeps the CLI's own trim from re-widening past it."""
    return s.strip(" \t\n\r\x0b\x0c")


def register_value_error(spec, value):
    """Why `value` is illegal for register key `spec` (a resolver `--list` key
    entry): "domain" · "shape" · None when legal. The one judgment both
    `prdt register set` and `prdt settings set register.*` apply (T-750)."""
    if spec["kind"] == "enum" and value not in spec["domain"]:
        return "domain"
    if spec["kind"] == "text":
        # Same three literals prdt-audience-inject.sh's address_ok bans
        # (T-586 QA defect 1): they would forge the binding/session
        # line's own key=value grammar. Both gates refuse identically --
        # a hand-edited register line is judged the same way.
        bad = (len(value.encode("utf-8")) > spec["max_bytes"]
               or re.search(r"[\x00-\x1f\x7f\x85\u2028\u2029]", value)
               or '"' in value or '\u00b7' in value or '[prdt' in value)
        if bad:
            return "shape"
    return None


def register_write(dom, key, value):
    """Set (`value` non-empty) or remove (`value` "") one key in the register
    file, keeping every other line as written. Returns the file path."""
    path = Path(dom["file"])
    existing = path.read_text(encoding="utf-8") if path.is_file() else ""
    out, placed = [], False
    for raw in (existing.rstrip("\n").split("\n") if existing else []):
        line = raw.rstrip("\r")
        t = _ascii_strip(line)
        k = _ascii_strip(t.split("=", 1)[0]) if ("=" in t and not t.startswith("#")) else None
        if k == key:
            if not placed and value:
                out.append(f"{key}={value}")
                placed = True
            continue
        out.append(line)
    if not placed and value:
        out.append(f"{key}={value}")
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, ("\n".join(out) + "\n") if out else "", mode=0o600)
    return path


def cmd_register(args):
    """`prdt register` — show · set <key> <value> · unset <key> · --list. Legality is
    the resolver's judgment (`--list`), never this function's: `set` refuses what
    the domain does not contain, so the one way an illegal value gets into
    ~/.prdt/register stays a hand edit, and `prdt doctor` names that line."""
    droot = discipline_root()
    if args.list:
        dom = register_query("--list", droot)
        if dom is None:
            _register_not_found_exit()
        if args.json:
            print(json.dumps(dom, ensure_ascii=False))
            return
        m = load_messages()  # T-1521: human lines from prdt-messages.json; key names and values stay as-is
        print(msg(m, "register.list.file", file=dom["file"], bodies=dom["bodies_dir"]))
        print(msg(m, "register.list.header"))
        for k in dom["keys"]:
            if k["kind"] == "enum":
                bodies = " ".join(f"{v}{'✓' if k['bodies'].get(v) else '·'}" for v in k["domain"])
                print(f"{k['key']:<10} {' | '.join(k['domain']):<28} {k['default']:<10} {bodies}")
            else:
                print(msg(m, "register.list.shape_row", key=k["key"], shape=k["shape"]))
        return
    action = args.action or "show"
    if action == "show":
        res = register_query("--resolve", droot)
        if res is None:
            _register_not_found_exit()
        if args.json:
            print(json.dumps(res, ensure_ascii=False))
            return
        m = load_messages()
        print(msg(m, "register.show.file", file=res["file"],
                  state=msg(m, "register.show.present" if res["present"] else "register.show.absent")))
        for k, v in res["values"].items():
            d = res["defaults"][k]
            tag = "" if v == d else "   (set)"
            print(f"  {k:<10} {v if v is not None else 'none'}{tag}")
        print(f"  governs    {res['governs']}")
        print(f"  binding    {res['binding'] or msg(m, 'register.show.silent')}")
        for w in res.get("warnings") or []:
            print(f"  warning    {w}")
        return
    if action in ("set", "unset"):
        rest = list(args.rest or [])
        if action == "set" and len(rest) != 2:
            sys.exit(msg(load_messages(), "register.usage.set"))
        if action == "unset" and len(rest) != 1:
            sys.exit(msg(load_messages(), "register.usage.unset"))
        key = rest[0]
        value = _ascii_strip(rest[1]) if action == "set" else ""
        # T-586 item 4 (pinned decision): an empty or whitespace-only `set` value
        # is refused, not treated as a delete -- a setter that silently removes a
        # key on an empty/unset variable is a footgun for any caller. Removal has
        # its own explicit verb.
        if action == "set" and not value:
            sys.exit(msg(load_messages(), "register.error.empty", key=key))
        dom = register_query("--list", droot)
        if dom is None:
            _register_not_found_exit()
        spec = next((k for k in dom["keys"] if k["key"] == key), None)
        if spec is None:
            sys.exit(msg(load_messages(), "register.error.badkey", key=key,
                         keys=", ".join(k["key"] for k in dom["keys"])))
        if value:
            bad = register_value_error(spec, value)
            if bad == "domain":
                sys.exit(msg(load_messages(), "register.error.baddomain", key=key, value=value,
                             domain=" | ".join(spec["domain"])))
            if bad == "shape":
                sys.exit(msg(load_messages(), "register.error.badshape", shape=spec["shape"]))
        path = register_write(dom, key, value)
        # confirm through the resolver — the write is only as good as what it reads back
        res = register_query("--resolve", droot) or {}
        shown = (res.get("values") or {}).get(key)
        print(msg(load_messages(), "register.set.done", key=key,
                  value=shown if shown is not None else "none", path=path))
        return
    sys.exit(msg(load_messages(), "register.error.action", action=action))


# ── settings (T-750) — every machine setting behind one command ─────────────
#
# `prdt settings` lists and changes the machine settings that used to live
# behind separate paths (register → `prdt register`, auto-open / plan-tier →
# hand edits). Keys are dot-scoped `<area>.<key>` (T-759). A new setting is ONE
# more entry in `settings_entries()` plus its catalog lines — never a new
# subcommand. Every line this command prints comes from `prdt-messages.json`
# (T-757); the language is `PRDT_LANG` when set (ko | en), else the persisted
# `cli.lang` setting (default ko, T-767) — OS `LANG` is never read.

MESSAGES_FILE = "prdt-messages.json"
AUTO_OPEN_DOMAIN = ("on", "off")
# the legal set prdt-plan-tier-inject.sh's `case` and settings/plan-tier.ts accept
PLAN_TIER_DOMAIN = ("max-x20", "team-premium", "other")
CLI_LANG_DOMAIN = ("ko", "en")
# T-1094: the stages the PO's spare-capacity rider fill runs in. Ship stays out
# (its patch loop has its own rules). Stored canonical (stage order) in
# `$PRDT_HOME/rider-stages`; no file or an off-shape one = the default, build only.
# KEEP in lockstep with `rider_stages` in hooks/prdt-user-prompt.sh.
RIDER_STAGE_DOMAIN = ("define", "build")
RIDER_STAGES_DEFAULT = "build"


def _rider_stages_canon(value):
    """'build, define' → 'define,build'; None when empty or any name is outside the domain."""
    names = {n.strip() for n in value.split(",")} - {""}
    if not names or not names <= set(RIDER_STAGE_DOMAIN):
        return None
    return ",".join(s for s in RIDER_STAGE_DOMAIN if s in names)


def cli_lang():
    env = (os.environ.get("PRDT_LANG") or "").strip().lower()
    if env.startswith("en"):
        return "en"
    if env.startswith("ko"):
        return "ko"
    # T-767: no PRDT_LANG override — the device-persisted choice, default ko.
    # OS `LANG` is deliberately never consulted here.
    return "en" if _read_token("cli-lang") == "en" else "ko"


def load_messages(lang=None):
    """The catalog for `lang` — the script's sibling file, which install.sh
    mirrors next to `bin/prdt`. A missing file or key prints the key itself,
    so a gap is visible rather than silently hardcoded."""
    data = read_json(Path(__file__).resolve().parent / MESSAGES_FILE) or {}
    table = data.get(lang or cli_lang())
    return table if isinstance(table, dict) else {}


def msg(table, mkey, /, **kw):
    text = table.get(mkey, mkey)
    try:
        return text.format(**kw)
    except (KeyError, IndexError, ValueError):
        return text


def _display_width(s):
    return sum(2 if unicodedata.east_asian_width(c) in ("W", "F") else 1 for c in s)


def _pad(s, width):
    return s + " " * max(1, width - _display_width(s))


def _token_file(name):
    return prdt_home() / name


def _read_token(name):
    """Whitespace-stripped content, the way the bash hooks read it
    (`cat | tr -d '[:space:]'`); "" when the file is missing/unreadable."""
    try:
        return "".join(_token_file(name).read_text(encoding="utf-8", errors="replace").split())
    except OSError:
        return ""


USER_LANG_RE = re.compile(r"\A[a-z]{2,3}\Z")
# T-1281: the codes a user may CHOOSE (onboarding answer · `settings set user.lang`);
# reading a stored value stays shape-only (USER_LANG_RE). Pinned list: the languages
# the catalogs/wordlists cover plus common ISO 639-1 codes.
USER_LANG_CODES = frozenset("ko en ja zh es fr de pt ru it ar hi vi th id tr nl pl sv uk he fa".split())


def _lang_primary(tag):
    """'ko-KR' · 'ko_KR.UTF-8' · 'ko' → 'ko'; None when `tag` opens with no 2-3 letter subtag."""
    m = re.match(r"\s*([A-Za-z]{2,3})(?:[-_.@]|\s*\Z)", tag) if isinstance(tag, str) else None
    return m.group(1).lower() if m else None


def device_lang():
    """The OS language: macOS AppleLanguages[0] (global preferences plist), else
    LC_ALL · LC_MESSAGES · LANG. None when none of them names a language.
    KEEP in lockstep with `device_lang` in hooks/prdt-user-prompt.sh (T-1116)."""
    try:
        import plistlib
        p = Path.home() / "Library" / "Preferences" / ".GlobalPreferences.plist"
        with open(p, "rb") as f:
            langs = plistlib.load(f).get("AppleLanguages")
        if isinstance(langs, list) and langs and _lang_primary(langs[0]):
            return _lang_primary(langs[0])
    except Exception:
        pass
    for k in ("LC_ALL", "LC_MESSAGES", "LANG"):
        v = _lang_primary(os.environ.get(k) or "")
        if v:
            return v
    return None


def stored_user_lang():
    """The chat language the hooks read (`~/.prdt/user-lang`); None when nothing valid is stored.
    The device language is only the onboarding default — no hook falls back to it (T-1281)."""
    v = _read_token("user-lang")
    return v if USER_LANG_RE.match(v) else None


# Language names a user may type (non-ASCII as escapes: the settings code holds no literal).
LANG_NAMES = {
    "ko": "ko", "korean": "ko", "\ud55c\uad6d\uc5b4": "ko", "\ud55c\uae00": "ko", "\ud55c\uad6d\ub9d0": "ko",
    "en": "en", "english": "en", "\uc601\uc5b4": "en", "\uc601\ubb38": "en",
    "ja": "ja", "japanese": "ja", "\u65e5\u672c\u8a9e": "ja", "\uc77c\ubcf8\uc5b4": "ja", "\u306b\u307b\u3093\u3054": "ja",
    "zh": "zh", "chinese": "zh", "\u4e2d\u6587": "zh", "\uc911\uad6d\uc5b4": "zh",
}


def lang_answer_code(ans):
    """An answer → a language code (a code itself, or a common language name); None when neither."""
    a = _ascii_strip(ans).lower()
    if a in LANG_NAMES:
        return LANG_NAMES[a]
    return a if a in USER_LANG_CODES else None


def ask_user_lang_once():
    """T-1116 onboarding: ask the chat language once per machine — only while
    `~/.prdt/user-lang` holds no valid value. A bare Enter accepts the device
    language shown as the default; a language name maps to its code; any other
    answer is re-asked once with a one-line reason, then nothing is stored
    (T-1281: never a value the user did not choose). KeyboardInterrupt propagates."""
    if USER_LANG_RE.match(_read_token("user-lang")):
        return
    m = load_messages()
    default = device_lang()
    default = default if default in USER_LANG_CODES else "en"
    for attempt in range(2):
        if attempt:
            print(msg(m, "lang.ask.retry"))
        raw = input(msg(m, "lang.ask.prompt", default=default))
        code = default if not _ascii_strip(raw) else lang_answer_code(raw)
        if code:
            _write_token("user-lang", code)
            return


def _write_token(name, value):
    path = _token_file(name)
    if value is None:
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, value + "\n", mode=0o644)


# T-896: the dispatch gate's cap keys (prdt-dispatch-gate.sh · `dispatch-caps.json`),
# settable as `dispatch.<key>`. Numbers only: non-negative and finite; the memory
# floor is a percentage.
DISPATCH_CAP_KEYS = ("load_ratio", "mem_free_pct_min", "inflight_max", "suites_max", "vms_max",
                     "inflight_sonnet_max", "inflight_opus_max", "inflight_haiku_max",
                     "inflight_fable_max", "inflight_default_max")


def _dispatch_caps_file():
    return prdt_home() / "dispatch-caps.json"


def _dispatch_caps_read():
    """The caps file's object ({} when absent); None when present but not a JSON
    object — the caller refuses to overwrite what it cannot read."""
    path = _dispatch_caps_file()
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _dispatch_cap_number(text):
    try:
        n = float(text)
    except ValueError:
        return None
    return n if math.isfinite(n) and n >= 0 else None


def _dispatch_cap_check(key, text):
    n = _dispatch_cap_number(text)
    if n is None or (key == "mem_free_pct_min" and n > 100):
        return "shape"
    return None


def _dispatch_cap_get(key):
    data = _dispatch_caps_read()
    v = (data or {}).get(key)
    return None if isinstance(v, bool) or not isinstance(v, (int, float)) else str(v)


def _dispatch_cap_put(key, text):
    data = _dispatch_caps_read()
    if data is None:
        sys.exit(msg(load_messages(), "settings.error.capsfile", path=str(_dispatch_caps_file())))
    if text is None:
        data.pop(key, None)
    else:
        n = _dispatch_cap_number(text)
        data[key] = int(n) if n == int(n) else n
    path = _dispatch_caps_file()
    if not data:
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n", mode=0o644)


# T-1247: `priority.projects` — project slugs, first listed goes first. Known
# projects = slugs of the roots tooling already saw on this machine (no registry):
# run/open-roots lines + run/dispatches/*.json `project_root` + the cwd project.
def _known_project_roots():
    roots = set()
    try:
        for ln in (prdt_home() / "run" / "open-roots").read_text(encoding="utf-8", errors="replace").split("\n"):
            if ln.strip():
                roots.add(ln.strip())
    except OSError:
        pass
    d = prdt_home() / "run" / "dispatches"
    if d.is_dir():
        for f in d.glob("*.json"):
            try:
                pr = (json.loads(f.read_text(encoding="utf-8")) or {}).get("project_root")
            except Exception:
                continue
            if isinstance(pr, str) and pr:
                roots.add(pr)
    cwd_root = find_project_root()
    if cwd_root:
        roots.add(str(cwd_root))
    return roots


def _known_project_slugs():
    slugs = {project_slug(r) for r in _known_project_roots()}
    return sorted(x for x in slugs if x)


def _priority_names(value):
    return [n for n in (x.strip() for x in value.split(",")) if n]


def _priority_refuse(value):
    """(catalog key, fields) for the first failing set check, else None."""
    names = _priority_names(value)
    if not names:
        return "settings.error.empty", {"key": "priority.projects"}
    known = _known_project_slugs()
    unknown = [n for n in names if n not in known]
    if unknown:
        return "settings.error.priority.unknown", {"names": ", ".join(unknown), "known": " · ".join(known)}
    for i, n in enumerate(names):
        if n in names[:i]:
            return "settings.error.priority.duplicate", {"name": n}
    return None


def _priority_report(m, key, before, now):
    order = " · ".join(f"{i} {n}" for i, n in enumerate(now.split(","), 1))
    return [msg(m, "settings.priority.after", key=key, before=before, now=now),
            msg(m, "settings.priority.order", order=order)]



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


# T-1439: the hooks that may never be switched by a file (contracts §Overrides floor). They read no hooks.conf;
# a line naming one is reported by `prdt settings` and `prdt doctor`, never obeyed.
HOOK_FLOOR_NAMES = ("secret-guard", "identity-guard", "worktree-guard", "tool-notes", "return-check",
                    "call-governor", "dispatch-gate", "session-start")


def hook_conf_ignored(root):
    """[(layer, line no, key, value, reason)] — every hooks.conf line no hook obeys:
    floor · unknown · value · project-on."""
    out, keys = [], {s[0] for s in HOOK_SETTINGS}
    for lay, path in hook_conf_paths(root):
        for n, k, v in (hook_conf_lines(path) if path else ()):
            name = k[5:].split(".", 1)[0] if k.startswith("hook.") else ""
            name = name[5:] if name.startswith("prdt-") else name
            if name in HOOK_FLOOR_NAMES:
                reason = "floor"
            elif k not in keys:
                reason = "unknown"
            elif hook_conf_value(k, v) is None:
                reason = "value"
            elif lay == "project" and k in HOOK_PROJECT_OFF_ONLY and v != "off":
                reason = "project-on"
            else:
                continue
            out.append((lay, n, k, v, reason))
    return out


HOOK_IGNORED_DOCTOR = {
    "floor": "names floor hook {name} — ignored (contracts §Overrides)",
    "unknown": "key {key} is not a hook setting — ignored",
    "value": "{key} = {value} is not a legal value — ignored",
    "project-on": "{key} = {value}: a project file only turns it off — ignored",
}


def hook_conf_unapplied(root):
    """[(layer, state)] — every hooks.conf present but not applied: "nopin" (no pinned public key: install has
    not pinned it, or not macOS), "badpin" (a pin is there but fails the owner / mode / shape check, T-1785 A),
    "norecord" (no `prdt settings` write recorded, under a signature that verifies, for its path) or "mismatch"
    (its bytes changed since that write)."""
    return [(lay, st) for lay, path in hook_conf_paths(root) if path
            for st in [hook_conf_state(path)[0]] if st in ("nopin", "badpin", "norecord", "mismatch")]


def hook_conf_unapplied_lines(root, m):
    """The catalogued line per unapplied hooks.conf, naming the fix (`prdt settings set`)."""
    return [msg(m, f"settings.hooks-conf.{st}", layer=lay, flag=" --project" if lay == "project" else "",
                pin=HOOK_CONF_PIN) for lay, st in hook_conf_unapplied(root)]


def hook_conf_warnings(root):
    """doctor: one line per unapplied hooks.conf and per ignored hooks.conf line (T-1439)."""
    root = str(root) if root else None
    warns = ["hooks: " + line for line in hook_conf_unapplied_lines(root, load_messages())]
    for lay, n, k, v, reason in hook_conf_ignored(root):
        name = k[5:].split(".", 1)[0] if k.startswith("hook.") else k
        name = name[5:] if name.startswith("prdt-") else name
        warns.append(f"hooks: {lay} hooks.conf L{n} "
                     + HOOK_IGNORED_DOCTOR[reason].format(name=name, key=k, value=v if v is not None else ""))
    return warns


HOOK_CONF_ITEM = ("prdt-hooks-conf", "signing-key")   # login-keychain item: service · account
HOOK_CONF_SECURITY = "/usr/bin/security"   # absolute: no PATH entry stands in for the keychain
HOOK_CONF_OSASCRIPT = "/usr/bin/osascript"   # the admin dialog that writes the pin (T-1785 A)


def hook_conf_keychain():
    """The login keychain file. The item is looked up in it alone, never through the keychain search list."""
    return os.path.join(os.path.expanduser("~"), "Library", "Keychains", "login.keychain-db")


def hook_conf_item_pub():
    """The public key written as the keychain item's comment (base64 SPKI DER), read without its secret (no
    dialog); None when there is no keychain file, no item, or no `security`. A same-user process can rewrite that
    comment with no dialog (T-1782), so no reader verifies with it: it only tells the signer the item exists and
    tells install which key to pin."""
    import re
    import subprocess
    kc = hook_conf_keychain()
    if not os.path.isfile(kc) or not os.path.isfile(HOOK_CONF_SECURITY):
        return None
    try:
        r = subprocess.run([HOOK_CONF_SECURITY, "find-generic-password", "-s", HOOK_CONF_ITEM[0], "-a", HOOK_CONF_ITEM[1],
                            kc], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.search(rb'^[ \t]*"icmt"<blob>="([A-Za-z0-9+/=]{40,400})"$', r.stdout, re.M) if r.returncode == 0 else None
    return m.group(1).decode("ascii") if m else None


class HookKeyRefused(Exception):
    """No signature was made: .reason = "unsupported" (no macOS `security`) · "missing" (no keychain item, or no
    login keychain) · "nopin" / "badpin" (no trusted pinned public key, T-1785 A) · "denied" (the allow dialog was
    refused, timed out or could not show) · "mismatch" (the item's secret does not sign for the pinned key)."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def hook_conf_put(key, value, layer, root):
    """Write (value) or remove (None) `key` in the machine or project hooks.conf; other applied lines stay
    (a file no record vouches for is not carried over). The new record (the sha256 of every applied file by its
    real path) is signed FIRST, with the private key read from the login keychain behind its allow dialog
    (T-1774 A): a refusal (HookKeyRefused) leaves the hooks.conf and the record as they were."""
    path = Path(dict(hook_conf_paths(root))[layer])
    lines = (hook_conf_text(path) or "").splitlines(keepends=True)
    keep = [ln for ln in lines if ln.split("#", 1)[0].partition("=")[0].strip() != key
            or not ln.split("#", 1)[0].strip()]
    if keep and not keep[-1].endswith("\n"):
        keep[-1] += "\n"
    if value is not None:
        keep.append(f"{key} = {value}\n")
    text = "".join(keep)
    record = hook_conf_record_text(path, hashlib.sha256(text.encode("utf-8")).hexdigest() if keep else None)
    if not keep:
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
    else:
        # the link-refusing state writer, anchored at the real project root or machine home (`<home>/overrides/hooks.conf`):
        # a link below it (`.prdt/overrides` → another project's) is refused, so a write never lands in another key
        state_write(path.parents[2] if layer == "project" else path.parents[1], path, text, mode=0o644)
    home = Path(hook_conf_home())
    state_write(home, home.joinpath(*HOOK_CONF_RECORD), record, mode=0o600)
    HOOK_CONF_CACHE.clear()


def hook_conf_record_text(path, digest):
    """The signed record with the line of one hooks.conf set (digest) or dropped (None); every other line kept
    is one the current record's signature vouches for. Raises HookKeyRefused when it cannot be signed."""
    key = hook_conf_key(path)
    rec = dict(hook_conf_record()[1])
    rec.pop(key, None)
    if digest is not None and "\n" not in key and "\r" not in key:
        rec[key] = digest   # a path a line cannot hold stays unrecorded: the file counts as absent
    body = "".join(f"{d}  {p}\n" for p, d in sorted(rec.items()))
    return body + hook_conf_sign(body.encode("utf-8"))


def hook_conf_sign(body):
    """The `sig <hex>` line for `body`. The private key is the keychain item's secret: `security -w` reads it,
    and since the item's access list trusts no app, macOS asks the user in an allow dialog on every read. The
    key reaches openssl on a pipe; it is never written to disk, an argv or the screen. The signature must verify
    under the pinned key (T-1785 A), so a key the readers would reject signs nothing. Raises HookKeyRefused."""
    import base64
    import subprocess
    if not os.path.isfile(HOOK_CONF_SECURITY):
        raise HookKeyRefused("unsupported")
    if hook_conf_item_pub() is None:
        raise HookKeyRefused("missing")
    state, pub = hook_conf_pubkey()
    if pub is None:
        raise HookKeyRefused(state)
    sys.stderr.write(msg(load_messages(), "settings.hooks-key.prompt") + "\n")
    sys.stderr.flush()
    try:
        r = subprocess.run([HOOK_CONF_SECURITY, "find-generic-password", "-s", HOOK_CONF_ITEM[0], "-a", HOOK_CONF_ITEM[1],
                            "-w", hook_conf_keychain()], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, timeout=300)
    except (OSError, subprocess.SubprocessError):
        raise HookKeyRefused("denied") from None
    if r.returncode != 0 or not r.stdout.strip():
        raise HookKeyRefused("denied")
    try:
        der = base64.b64decode(r.stdout.strip(), validate=True)
    except ValueError:
        raise HookKeyRefused("mismatch") from None
    r = None
    rfd, wfd = os.pipe()
    try:
        os.write(wfd, der)
        os.close(wfd)
        wfd = None
        p = subprocess.run([HOOK_CONF_OPENSSL, "dgst", "-sha256", "-keyform", "DER", "-sign", "/dev/fd/%d" % rfd],
                           input=body, pass_fds=(rfd,), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    except (OSError, subprocess.SubprocessError):
        raise HookKeyRefused("mismatch") from None
    finally:
        os.close(rfd)
        if wfd is not None:
            os.close(wfd)
        der = None
    if p.returncode != 0 or not hook_conf_verify(body, p.stdout, pub):
        raise HookKeyRefused("mismatch")
    return "sig %s\n" % p.stdout.hex()


def hook_conf_key_create():
    """Make the signing key pair and store it as the login-keychain item prdt-hooks-conf / signing-key: the
    private key (base64 PKCS#8 DER) as its secret under an access list that trusts no app (`-T ""`), the public
    key (base64 SPKI DER) as its comment. Both pass through pipes only: the `add-generic-password` line goes to
    `security -i` on stdin, never an argv. Returns the public key when the item reads back with it, else None."""
    import base64
    import subprocess
    run = lambda args, data=None: subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                                timeout=30)
    gen = run([HOOK_CONF_OPENSSL, "ecparam", "-name", "prime256v1", "-genkey", "-noout"])
    der = run([HOOK_CONF_OPENSSL, "pkcs8", "-topk8", "-nocrypt", "-outform", "DER"], gen.stdout)
    pub = run([HOOK_CONF_OPENSSL, "pkey", "-inform", "DER", "-pubout", "-outform", "DER"], der.stdout)
    if gen.returncode or der.returncode or pub.returncode or not der.stdout or not pub.stdout:
        return False
    kc = hook_conf_keychain().replace("\\", "\\\\").replace('"', '\\"')
    line = ('add-generic-password -s %s -a %s -l "prdt hooks.conf signing key" -j %s -T "" -w %s "%s"\n'
            % (HOOK_CONF_ITEM[0], HOOK_CONF_ITEM[1], base64.b64encode(pub.stdout).decode("ascii"),
               base64.b64encode(der.stdout).decode("ascii"), kc))
    run([HOOK_CONF_SECURITY, "-i"], line.encode("utf-8"))
    line = gen = der = None
    HOOK_CONF_CACHE.clear()
    made = base64.b64encode(pub.stdout).decode("ascii")
    return made if hook_conf_item_pub() == made else None


HOOK_CONF_OLD_MAC_KEY = ("env", "hooks-conf.key")   # T-1773 A's HMAC key file: removed on sight (T-1774 A)


def hook_conf_pin_write(pub, replace):
    """Write `pub` (base64 SPKI DER, checked) to HOOK_CONF_PIN as root:wheel 0644 under a root:wheel 0755 dir,
    through one macOS admin dialog (`osascript … with administrator privileges`; `replace` → the prompt says an
    existing key is replaced). The key is public; the script names only fixed paths and that key. Returns True
    when the pin then passes the readers' check with that key."""
    import re
    import subprocess
    if not re.fullmatch(r"[A-Za-z0-9+/=]{40,400}", pub or "") or not os.path.isfile(HOOK_CONF_OSASCRIPT):
        return False
    q = lambda t: "'" + t.replace("'", "'\\''") + "'"
    d, tmp = os.path.dirname(HOOK_CONF_PIN), HOOK_CONF_PIN + ".new"
    sh = ("/bin/mkdir -p %s && /usr/sbin/chown root:wheel %s && /bin/chmod 755 %s && /bin/rm -f %s && "
          "/usr/bin/printf '%%s\\n' %s > %s && /usr/sbin/chown root:wheel %s && /bin/chmod 644 %s && /bin/mv -f %s %s"
          % (q(d), q(d), q(d), q(tmp), q(pub), q(tmp), q(tmp), q(tmp), q(tmp), q(HOOK_CONF_PIN)))
    a = lambda t: '"' + t.replace("\\", "\\\\").replace('"', '\\"') + '"'
    prompt = msg(load_messages(), "settings.hooks-key.pin_prompt_replace" if replace else "settings.hooks-key.pin_prompt")
    try:
        subprocess.run([HOOK_CONF_OSASCRIPT, "-e", "do shell script %s with prompt %s with administrator privileges"
                        % (a(sh), a(prompt))], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=600)
    except (OSError, subprocess.SubprocessError):
        return False
    HOOK_CONF_CACHE.clear()
    return hook_conf_pubkey() == ("ok", pub)


def cmd_hooks_conf_key(args):
    """`prdt _hooks-conf-key` — install.sh's seam (T-1774 A · T-1785 A): make the keychain signing item when
    absent, pin its public key in HOOK_CONF_PIN through one admin dialog when the pin is absent or holds another
    key, and remove T-1773 A's HMAC key file. Prints presence only, never a key."""
    m = load_messages()
    old = Path(hook_conf_home()).joinpath(*HOOK_CONF_OLD_MAC_KEY)
    if old.is_file() and not old.is_symlink():
        with contextlib.suppress(OSError):
            old.unlink()
            print(msg(m, "settings.hooks-key.removed_old", path=old))
    if not os.path.isfile(HOOK_CONF_SECURITY):
        print(msg(m, "settings.hooks-key.skip_nomac"))
        return
    if not os.path.isfile(hook_conf_keychain()):
        print(msg(m, "settings.hooks-key.skip_nologin", path=hook_conf_keychain()))
        return
    pub = hook_conf_item_pub()
    if pub is not None:
        print(msg(m, "settings.hooks-key.present", item=HOOK_CONF_ITEM[0]))
    else:
        pub = hook_conf_key_create()
        print(msg(m, "settings.hooks-key.created" if pub else "settings.hooks-key.not_created", item=HOOK_CONF_ITEM[0]))
        if not pub:
            sys.exit(1)
    state, pinned = hook_conf_pubkey()
    if pinned == pub:
        print(msg(m, "settings.hooks-key.pin_present", path=HOOK_CONF_PIN))
        return
    if not hook_conf_pin_write(pub, state != "nopin"):
        # a trusted pin refused a replace: it stays, and what it verifies still applies; else nothing is pinned
        print(msg(m, "settings.hooks-key.pin_kept" if state == "ok" else "settings.hooks-key.pin_not_written",
                  path=HOOK_CONF_PIN))
        sys.exit(1)
    print(msg(m, "settings.hooks-key.pin_written" if state == "nopin" else "settings.hooks-key.pin_replaced",
              path=HOOK_CONF_PIN))


def settings_entries(droot):
    """Every machine setting: key · kind (enum|text) · domain/shape · get() ·
    put(value or None to reset). None when the register resolver is absent."""
    dom = register_query("--list", droot)
    if dom is None:
        return None
    entries = []
    # T-1274: one `--resolve` answers every register.* get() until a register put
    # changes the file — a listing used to run the resolver once per register key
    # (5 runs of ~0.3–1 s idle, ×10 on a loaded machine), each with the same answer.
    resolved = {}

    def reg_values():
        if "values" not in resolved:
            resolved["values"] = (register_query("--resolve", droot) or {}).get("values") or {}
        return resolved["values"]

    def reg_get(k):
        return lambda: reg_values().get(k)

    def reg_put(k, v):
        resolved.clear()
        return register_write(dom, k, v or "")

    for spec in dom["keys"]:
        k = spec["key"]
        entries.append({
            "key": f"register.{k}", "kind": spec["kind"], "domain": spec.get("domain"),
            "shape": spec.get("shape"), "check": (lambda v, spec=spec: register_value_error(spec, v)),
            "get": reg_get(k), "put": (lambda v, k=k: reg_put(k, v)),
        })
    # prdt-auto-open.sh: exactly "off" (whitespace-stripped) disables; anything
    # else — missing file included — is on.
    entries.append({
        "key": "viewer.auto-open", "kind": "enum", "domain": list(AUTO_OPEN_DOMAIN),
        "check": lambda v: None if v in AUTO_OPEN_DOMAIN else "domain",
        "get": lambda: "off" if _read_token("auto-open") == "off" else "on",
        "put": lambda v: _write_token("auto-open", v),
    })
    # prdt-plan-tier-inject.sh: a value outside the domain reads as unset.
    entries.append({
        "key": "plan.tier", "kind": "enum", "domain": list(PLAN_TIER_DOMAIN),
        "check": lambda v: None if v in PLAN_TIER_DOMAIN else "domain",
        "get": lambda: (lambda t: t if t in PLAN_TIER_DOMAIN else None)(_read_token("plan-tier")),
        "put": lambda v: _write_token("plan-tier", v),
    })
    # T-767: the catalog language this CLI prints in, when PRDT_LANG is unset —
    # `cli_lang()` reads this same token; default ko, never unset in the UI.
    entries.append({
        "key": "cli.lang", "kind": "enum", "domain": list(CLI_LANG_DOMAIN),
        "check": lambda v: None if v in CLI_LANG_DOMAIN else "domain",
        "get": lambda: "en" if _read_token("cli-lang") == "en" else "ko",
        "put": lambda v: _write_token("cli-lang", v),
    })
    # T-1116: the user's chat language — machine-level, asked once (`prdt init`),
    # read by the PO hooks; never collected → the device language.
    entries.append({
        "key": "user.lang", "kind": "text", "domain": None,
        "shape": "a language code: " + ", ".join(sorted(USER_LANG_CODES)),
        "check": lambda v: None if lang_answer_code(v) else "shape",
        "get": stored_user_lang,
        "none_key": "settings.value.none.user.lang",
        "put": lambda v: _write_token("user-lang", v if v is None else lang_answer_code(v)),
    })
    entries.append({
        "key": "priority.projects", "kind": "text", "domain": None,
        "shape": "comma-separated project slugs",
        "check": lambda v: None, "refuse": _priority_refuse, "report": _priority_report,
        "get": lambda: _read_token("priority-projects") or None,
        "put": lambda v: _write_token("priority-projects", v if v is None else ",".join(_priority_names(v))),
    })
    # T-1094: which stages rider fill runs in; read by prdt-user-prompt.sh's state line.
    entries.append({
        "key": "rider.stages", "kind": "text", "domain": None,
        "shape": "comma-separated stages from: " + ", ".join(RIDER_STAGE_DOMAIN),
        "check": lambda v: None if _rider_stages_canon(v) else "shape",
        "get": lambda: _rider_stages_canon(_read_token("rider-stages")) or RIDER_STAGES_DEFAULT,
        "put": lambda v: _write_token("rider-stages", v if v is None else _rider_stages_canon(v)),
    })
    # T-1439: hook settings — env > project hooks.conf > machine hooks.conf > default, for the cwd's project
    proot = find_project_root()
    proot = str(proot) if proot else None
    shapes = {None: "a whole number of seconds, 0 to 86400", "count": "a whole number, 1 to 9999",
              "share": "a decimal number, 0 to 1"}   # T-1822: count · share
    for hk, _var, off, _default in HOOK_SETTINGS:
        sw = off not in shapes   # an on/off switch
        entries.append({
            "key": hk, "kind": "enum" if sw else "number", "domain": ["on", "off"] if sw else None,
            "shape": None if sw else shapes[off], "hook": True, "root": proot,
            "check": (lambda v, hk=hk, sw=sw: None if hook_conf_value(hk, v) is not None else ("domain" if sw else "shape")),
            "get": (lambda hk=hk: hook_setting(hk, proot)[0]),
            "layer": (lambda hk=hk: hook_setting(hk, proot)[1]),
            "put": (lambda v, hk=hk: hook_conf_put(hk, v, "machine", proot)),
            "put_project": (lambda v, hk=hk: hook_conf_put(hk, v, "project", proot)),
        })
    for ck in DISPATCH_CAP_KEYS:
        entries.append({
            "key": f"dispatch.{ck}", "kind": "number", "domain": None,
            "shape": "a non-negative number" + (" up to 100" if ck == "mem_free_pct_min" else ""),
            "check": (lambda v, ck=ck: _dispatch_cap_check(ck, v)),
            "get": (lambda ck=ck: _dispatch_cap_get(ck)),
            "put": (lambda v, ck=ck: _dispatch_cap_put(ck, v)),
        })
    return entries


def _join_or(items, word):
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return f"{', '.join(items[:-1])} {word} {items[-1]}"


def hook_conf_put_or_exit(m, entry, value):
    """entry["put"](value); a hook.* write that could not be signed (T-1774 A) exits with its catalogued reason."""
    try:
        entry["put"](value)
    except HookKeyRefused as e:
        sys.exit(msg(m, f"settings.error.hooks-key.{e.reason}", pin=HOOK_CONF_PIN))


def cmd_settings(args):
    """`prdt settings` — list · set <key> <value> · unset <key> (T-750)."""
    m = load_messages()
    entries = settings_entries(discipline_root())
    if entries is None:
        if register_failure_reason() == "timeout":
            sys.exit(msg(m, "settings.error.resolver_timeout", seconds=f"{_resolver_timeout_s():g}"))
        sys.exit(msg(m, "settings.error.resolver"))
    none = msg(m, "settings.value.none")
    shown = lambda v, e=None: (msg(m, e["none_key"]) if e and e.get("none_key") else none) if v is None else v
    action = args.action or "list"
    rest = list(args.rest or [])
    if action not in ("list", "set", "unset"):
        # argparse `choices` used to reject this itself, in English, before
        # cmd_settings ever ran (T-750 QA grill) — the parser now accepts any
        # token here and this is the catalog-driven refusal instead.
        sys.exit(msg(m, "settings.error.usage"))
    if action == "list":
        if rest:
            sys.exit(msg(m, "settings.error.usage"))
        layer = lambda e: e["layer"]() if e.get("layer") else None
        rows = [(e["key"], shown(e["get"](), e), layer(e) or "", msg(m, f"settings.list.desc.{e['key']}"))
                for e in entries]
        if args.json:
            print(json.dumps([{"key": e["key"], "value": e["get"](), "domain": e.get("domain"),
                               "shape": e.get("shape"), "layer": layer(e)} for e in entries], ensure_ascii=False))
            return
        head = (msg(m, "settings.list.header.key"), msg(m, "settings.list.header.value"),
                msg(m, "settings.list.header.layer"), msg(m, "settings.list.header.desc"))
        kw = max(_display_width(r[0]) for r in [head, *rows]) + 5
        vw = max(17, max(_display_width(r[1]) for r in [head, *rows]) + 3)
        lw = max(_display_width(r[2]) for r in [head, *rows]) + 3
        for r in [head, *rows]:
            print(f"{_pad(r[0], kw)}{_pad(r[1], vw)}{_pad(r[2], lw)}{r[3]}")
        hroot = next((e["root"] for e in entries if e.get("hook")), None)
        unapplied = hook_conf_unapplied_lines(hroot, m)
        if unapplied:   # T-1439: a hooks.conf no `prdt settings` write vouches for
            print()
            for line in unapplied:
                print(line)
        ignored = hook_conf_ignored(hroot)
        if ignored:   # T-1439: hooks.conf lines no hook obeys
            print()
            print(msg(m, "settings.list.ignored"))
            for lay, n, k, v, reason in ignored:
                print(msg(m, "settings.list.ignored.row", layer=lay, n=n, key=k, value=v if v is not None else "",
                          reason=msg(m, f"settings.ignored.{reason}")))
        print()
        print(msg(m, "settings.list.hint"))
        return
    if (action == "set" and len(rest) != 2) or (action == "unset" and len(rest) != 1):
        sys.exit(msg(m, "settings.error.usage"))
    key = rest[0]
    entry = next((e for e in entries if e["key"] == key), None)
    if entry is None:
        sys.exit(msg(m, "settings.error.badkey", key=key, keys=", ".join(e["key"] for e in entries)))
    project = bool(getattr(args, "project", False))
    if project and not entry.get("hook"):
        sys.exit(msg(m, "settings.error.project_only", key=key))
    if project and not entry.get("root"):
        sys.exit(msg(m, "settings.error.no_project", key=key))
    if project:   # T-1439: `--project` writes this project's hooks.conf
        entry = dict(entry, put=entry["put_project"])
    current = shown(entry["get"](), entry)
    if action == "unset":
        hook_conf_put_or_exit(m, entry, None)
        if entry.get("hook"):
            print(msg(m, "settings.change.hook_unset", key=key, value=entry["get"](), layer=entry["layer"]()))
            return
        print(msg(m, "settings.change.unset", key=key, value=shown(entry["get"](), entry)))
        return
    value = _ascii_strip(rest[1])
    if not value:
        sys.exit(msg(m, "settings.error.empty", key=key))
    bad = entry["check"](value)
    if bad == "domain":
        sys.exit(msg(m, "settings.error.badvalue", key=key, value=value, current=current,
                     allowed=_join_or(entry["domain"], msg(m, "settings.or"))))
    if bad:
        sys.exit(msg(m, "settings.error.badshape", key=key, value=value, current=current,
                     shape=entry.get("shape") or ""))
    refuse = entry.get("refuse") and entry["refuse"](value)
    if refuse:
        sys.exit(msg(m, refuse[0], **refuse[1]))
    if project and key in HOOK_PROJECT_OFF_ONLY and value != "off":
        sys.exit(msg(m, "settings.error.project_on", key=key, value=value))
    hook_conf_put_or_exit(m, entry, value)
    if entry.get("hook"):
        print(msg(m, "settings.change.hook", key=key, value=value, scope="project" if project else "machine",
                  now=entry["get"](), layer=entry["layer"]()))
        return
    now = shown(entry["get"](), entry)
    if entry.get("report"):
        for line in entry["report"](m, key, current, now):
            print(line)
        return
    polished = f"settings.{key}.{now}"
    print(msg(m, polished) if polished in m else msg(m, "settings.change.done", key=key, value=now))
