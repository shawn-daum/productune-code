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
            print(f"구 productune({kind}) 프로젝트네요 — prdt로 마이그레이션이 필요해요.")
            print("(상태·티켓·위키를 이식하고, 구 마커는 *.migrated로 백업 개명합니다)")
            try:
                ans = input("지금 마이그레이션할까요? [Y/n] ").strip()
            except EOFError:
                ans = "n"
            if ans.lower().startswith("n"):
                sys.exit("중단했어요 — 준비되면 `prdt migrate --dry-run`으로 미리 본 뒤 `prdt`를 다시 실행하세요.")
            cmd_migrate(argparse.Namespace(path=os.getcwd(), dry_run=False, force=False))
            print()
        else:
            print("아직 prdt 프로젝트가 아니에요 — 먼저 init을 진행합니다.\n")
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
        sys.exit("prdt po: `claude` CLI를 찾을 수 없어요 — Claude Code 설치/PATH 확인")
