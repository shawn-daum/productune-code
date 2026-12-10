# prdt CLI part `meta_backup` (T-1585): meta backup tick (T-504) · history
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("meta_backup")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── meta backup tick (T-504 · stage boundary + once daily, detached) ─────────
# The ONE automatic push in prdt — contracts §Git names it as a carve-out of
# the push gate: the META repo's own branch → the remote registered as this
# project's meta backup, ff-only. The decision (stage changed since the last
# push / new UTC day / nothing ahead / backoff) and the push both live in core
# (meta-backup.ts, via the meta-cli bridge `backup`); this function only picks
# the MOMENT: every `prdt` invocation but `prdt meta` (the explicit path — never
# race it) is a non-per-turn path, and the PO runs `prdt doctor` at Ship-entry
# and Retro, so a stage write is followed by a tick within the same ritual. The
# PO SessionStart hook is the second call site (prdt-session-start.sh) — never
# the persona-turn beat (prdt-post-dispatch.sh). Detached + DEVNULL: the command
# in hand never waits on the network. Failure reports itself through
# <meta.git>/prdt-backup-state.json → the notice below on the next run + `prdt
# doctor` (meta_backup_lag_warnings). PRDT_META_BACKUP=0 mutes BOTH the tick and
# the notice (the mechanism is off, so its last failure is not news); doctor
# still warns — it reads the latch regardless.

def _meta_backup_state(root):
    return read_json(meta_git_dir(root) / "prdt-backup-state.json") or {}


def _meta_backup_remote_name(root):
    """`meta.backup_remote` from .prdt/config.json, default 'backup' — mirrors core
    metaBackupRemoteName (meta-backup.ts) for doctor / `prdt meta remote`."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    meta = cfg.get("meta") if isinstance(cfg.get("meta"), dict) else {}
    v = meta.get("backup_remote")
    return v.strip() if isinstance(v, str) and v.strip() else "backup"


# T-699: `remote-missing` (meta.backup_remote names no remote the meta repo
# actually HAS) is a config problem — the old one-size hint below it
# ("수동: prdt meta push {remote}") retries the exact push that already fails,
# and keeps failing until the config changes; the user reporting this saw the
# same line repeat across runs with no way out. Detected off the reason
# text's own shape rather than a new state field: meta-backup.ts's
# `remote-missing` branch (git-workflow/meta-backup.ts) is the only writer of
# this exact phrase, so Python mirrors it the same way `_meta_backup_remote_name`
# already mirrors core's default — no shared import between the two runtimes
# here, and this also fixes an ALREADY-WRITTEN latch from before this change
# (no re-run of the tick required for the better hint to show). Every other
# failure (network, auth, an illegal remote NAME) keeps the old hint — a retry
# there can genuinely succeed once the transient cause clears.
_META_BACKUP_REMOTE_MISSING_MARKER = "names no remote of the meta repo (have:"


def _meta_backup_fail_hint(remote, error):
    if _META_BACKUP_REMOTE_MISSING_MARKER in (error or ""):
        return ("      고치기: .prdt/config.json 의 meta.backup_remote 를 위에 나열된 원격 중 하나로 바꾸거나 · "
                 f"메타 저장소에 원격을 추가하세요: prdt meta remote add {remote} <url> — "
                 "어느 원격을 백업으로 쓸지는 사람이 정합니다(도구가 자동으로 고르지 않습니다)")
    return f"      재시도는 다음 stage 경계/일일 tick · 수동: prdt meta push {remote}"


def maybe_meta_backup(cmd):
    if cmd in ("meta", "track"):                        # `prdt meta push` is the explicit path; don't race it;
        return                                          # `track` (T-775) pushes nothing, the meta backup included
    if os.environ.get("PRDT_META_BACKUP") == "0":       # kill switch (tests · a machine that must stay offline)
        return
    try:
        root = find_project_root()
        if root is None or not (meta_git_dir(root) / "HEAD").is_file():
            return
        if hook_setting("hook.meta-backup", str(root))[0] == "off":   # T-1439: project (off only) > machine hooks.conf
            return
        st = _meta_backup_state(root)
        if st.get("last_ok") is False:
            # the detached tick has no terminal — its last failure is said here, once per run
            error = st.get("last_error") or "?"
            print(f"prdt: 메타 자동 백업 실패 ({str(st.get('last_attempt_at') or '?')[:16]}Z, "
                  f"원격 '{st.get('remote') or '?'}') — {error}\n"
                  f"{_meta_backup_fail_hint(st.get('remote') or 'backup', error)}",
                  file=sys.stderr)
        pair = _meta_bridge()
        if isinstance(pair, str):
            return                                      # no PRDT_REPO / node / built bridge → silent
        node, bridge = pair
        # T-1352: stdin=DEVNULL too. A detached node that holds the user's tty
        # as fd 0 restores, on exit, the termios it saw at start (node
        # ResetStdio: cooked + echo) — clobbering the raw mode of the Claude
        # Code `prdt` launched meanwhile, so every terminal reply and mouse
        # report then echoes as `^[…` text in its input box.
        subprocess.Popen([node, bridge, "backup", str(root)],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception:
        return


def cmd_history(_args):
    root = require_root()
    con = open_db(root)                                 # ticket slice only — see cmd_tickets (T-480)
    reindex_tickets(root, con)
    rows = con.execute(
        "SELECT version, COUNT(*), SUM(status='done'), SUM(status='open'), SUM(status='dropped') "
        "FROM tickets GROUP BY version ORDER BY version").fetchall()
    for v, total, done, opn, dropped in rows:
        _rp, _rv = split_line_id(v)
        retro = (product_docs_dir(root, line_product(root, _rp)) / "wiki" / f"retro--{_rv}.md"
                 if docs_layout(root) == "product" else root / "docs" / "wiki" / f"retro--{v}.md")
        print(f"{v:<10} {total} tickets · {done or 0} done · {opn or 0} open · {dropped or 0} dropped"
              + (f" · retro--{v}" if retro.exists() else ""))
    if not rows:
        print("(no history)")
