# prdt CLI part `index` (T-1585): `prdt index rebuild` (T-674) · `prdt _shared-state-guard` (T-601)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("index")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_index(args):
    """`prdt index rebuild` — the derived-index seam made visible as a command
    (T-674 slice 2c, design linkage §4): drop `.prdt/index.db` and re-derive
    every slice, `edges` included. Same primitive `wiki reindex`/`doctor`/
    `migrate` already call (`rebuild_index`) — this just names it for the one
    case none of those own: proving the table is derived, not hand-kept."""
    root = require_root()
    con, v, pages, mpages = rebuild_index(root)
    n = con.execute("SELECT COUNT(*) FROM edges").fetchone()[0]
    m = load_messages()
    print(msg(m, "index.rebuilt", pages=len(pages), machine=len(mpages), edges=n,
              violations=msg(m, "index.violations", n=len(v)) if v else ""))


def cmd_shared_state_guard(args):
    """`prdt _shared-state-guard <label>` — install.sh's own seam onto
    `live_dispatch_warning` (T-601). Not a project command (no `require_root`):
    install.sh's mirror write is machine-scoped (PRDT_HOME), not project-scoped,
    and runs from the repo checkout before any project directory is assumed.
    Single source of truth stays in `live_dispatch_warning`/
    `SHARED_DERIVED_STATE_WRITERS` — this is a thin CLI wrapper so a bash
    script (no forks allowed in the call-governor hook itself, but install.sh
    already hard-depends on python3) can reuse it instead of re-deriving the
    threshold or the counter filename shape a second time."""
    warn_live_dispatch(args.label)
