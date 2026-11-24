# prdt CLI part `schedule_report` (T-1585): `prdt schedule record|report` commands (T-773) — after deploy in the body, apart from the schedule part.
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("schedule_report")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_schedule_record(_args):
    """Internal — the dispatch gate's call (stdin = the PreToolUse event).
    Prints the off-path warning line when there is one, else nothing; never
    exits non-zero on a bad event (the gate fails open anyway)."""
    try:
        ev = json.loads(sys.stdin.read() or "null")
        _row, warning = schedule_record(ev)
    except Exception:
        return
    if warning:
        print(warning)


def cmd_schedule_report(args):
    root = require_root()
    version = args.version
    src = "--version"
    if not version:
        st = read_json(root / ".prdt" / "po-state.json") or {}
        version, src = st.get("version"), ".prdt/po-state.json `version`"
    if not isinstance(version, str) or not version.strip():
        sys.exit("prdt schedule report: no version — pass --version v<N>.<m> (po-state.json has none)")
    # T-1082 QA: the value becomes docs/artifacts/<version>/ — a version id
    # only (whitespace stripped, `backlog` and `<line>/…` refused).
    version = version.strip()
    if version == "backlog" or not is_version_path_id(version):
        sys.exit(f"prdt schedule report: {src} '{safe_label(version)}' is not a version id "
                 f"— pass --version v<N>.<m>")
    p, n, bad = schedule_report(root, version)
    print(f"schedule report: {p.relative_to(root)} — {n} dispatch row(s) for {version}")
    if bad:
        print(f"note: {bad} unparseable line(s) in .prdt/{SCHEDULE_LOG} skipped")
    print("next: fill measures 1–4 outside the generated section at close, then `prdt artifacts sync`")
