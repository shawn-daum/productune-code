# prdt CLI part `po` (T-1585): `prdt po` — launch the PO conversation
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("po")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_po(args):
    """Launch the PO conversation (thin exec over Claude Code)."""
    root = find_project_root()
    if root is None:
        kind = legacy_kind(os.getcwd())
        if kind:
            m = load_messages()  # T-1521: every line of `prdt po` comes from prdt-messages.json
            print(msg(m, "po.migrate.detected", kind=kind))
            print(msg(m, "po.migrate.detail"))
            try:
                ans = input(msg(m, "po.migrate.prompt")).strip()
            except EOFError:
                ans = "n"
            if ans.lower().startswith("n"):
                sys.exit(msg(m, "po.migrate.aborted"))
            cmd_migrate(argparse.Namespace(path=os.getcwd(), dry_run=False, force=False))
            print()
        else:
            print(msg(load_messages(), "po.init.first"))
            init_project(os.getcwd())
    # T-408 launch self-heal (old-launcher parity): an already-init'd project on
    # a NEW machine has no ~/.claude.json trust entry — init never re-runs, so
    # heal here on every launch. Idempotent, best-effort, never blocks exec.
    trust_accept_project(root or find_project_root() or Path(os.getcwd()))
    # T-799: last thing before Claude Code owns the tty.
    reset_terminal_input_modes()
    cmd = ["claude", "--agent", "prdt-po"] + (getattr(args, "rest", None) or [])
    try:
        run_claude_then_restore(cmd)
    except FileNotFoundError:
        sys.exit(msg(load_messages(), "po.error.noclaude"))
