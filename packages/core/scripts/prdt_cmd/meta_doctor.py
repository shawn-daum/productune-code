# prdt CLI part `meta_doctor` (T-1585): meta doctor checks — backup lag · drift · allowlist/exclude parity (T-428)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("meta_doctor")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── meta doctor checks (T-428 · T-427 재발방지: 침묵 드리프트 신호화) ─────────
# Two silent-drift classes observed in T-427: ① backup remote lag with zero
# surface anywhere (100 commits unpushed, nobody told); ② a meta-shaped file
# outside the effective allowlist silently uncaptured (docs/design.md lost 56
# lines). Both get a `prdt doctor` warning — non-blocking, never a gate.

META_BACKUP_LAG_COMMITS = 50
META_BACKUP_LAG_DAYS = 14


def meta_backup_lag_warnings(root):
    """Item 1: unpushed commit count + last-push age past a sane threshold.
    Since T-504 the backup pushes itself (stage boundary + once daily, from the
    `prdt` main / PO SessionStart hook), so lag past the thresholds means that
    path has not run or keeps failing — the point is that it's never silent.
    The tick's own failure record (<meta.git>/prdt-backup-state.json, written by
    core meta-backup.ts because the detached push has no terminal) is surfaced
    here too. No remote configured is surfaced as well (one line, not silence):
    that bare state is exactly what let T-427 happen.
    Offline-only (no fetch): age is read off the local remote-tracking ref's
    tip commit date, the best available proxy for "how stale is the backup"
    without a network call in a non-blocking lint."""
    root = Path(root)
    gd = meta_git_dir(root)
    if not meta_repo_present(root):
        return []  # no meta split — nothing to back up
    prob = meta_git_trust_problem(root)  # T-848: say it, never silently skip
    if prob:
        return ["meta: " + meta_git_refusal(prob)]
    r = _meta_git(root, ["remote"])
    remotes = [x for x in r.stdout.splitlines() if x.strip()] if r.returncode == 0 else []
    if not remotes:
        return ["meta: no backup remote configured — `prdt meta remote add <name> <url>`"]
    br = _meta_git(root, ["symbolic-ref", "--short", "HEAD"])
    branch = br.stdout.strip() if br.returncode == 0 else None
    if not branch:
        return []
    warns = []
    st = _meta_backup_state(root)
    if st.get("last_ok") is False:
        err = st.get("last_error") or "?"
        remote = st.get("remote") or "backup"
        # T-699 (last piece): the doctor-side FAILED line reuses the CLI's own
        # `_meta_backup_fail_hint` instead of going silent on `remote-missing`
        # — the `prdt` stderr notice and `prdt doctor` now name the exact same
        # two fixes (repoint config / add the remote), never the push that is
        # guaranteed to fail again. Every other reason is untouched: same old
        # retry/manual-push tail as before.
        if _META_BACKUP_REMOTE_MISSING_MARKER in err:
            tail = " " + _meta_backup_fail_hint(remote, err).strip()
        else:
            tail = f" — retries at the next stage boundary / day; manual: `prdt meta push {remote}`"
        warns.append(f"meta: automatic backup push FAILED at {str(st.get('last_attempt_at') or '?')[:16]}Z "
                     f"(remote '{remote}') — {err}{tail}")
    # The automatic target itself (T-504 QA F1/F2): config may only NAME one of
    # the remotes the meta repo already has. A renamed/removed one silences the
    # tick (it has nothing to push to), a flag-/refspec-shaped one is refused by
    # the tick — either way doctor says so here, latch or no latch.
    auto = _meta_backup_remote_name(root)
    if not _legal_remote_name(auto):
        warns.append(f"meta: `meta.backup_remote` = {auto!r} is not a legal remote name — the automatic backup "
                     f"refuses it; set .prdt/config.json meta.backup_remote to one of: {', '.join(remotes)}")
    elif auto not in remotes:
        warns.append(f"meta: `meta.backup_remote` = '{auto}' names a remote the meta repo does not have "
                     f"(have: {', '.join(remotes)}) — renamed? `git --git-dir {gd} remote rename <name> {auto}` "
                     f"or point .prdt/config.json meta.backup_remote at one of them; no automatic backup until then")
    for name in remotes:
        ref = f"refs/remotes/{name}/{branch}"
        if _meta_git(root, ["rev-parse", "--verify", "--quiet", ref]).returncode != 0:
            warns.append(f"meta: backup remote '{name}' never pushed — `prdt meta push {name}`")
            continue
        cnt = _meta_git(root, ["rev-list", "--count", f"{ref}..HEAD"])
        count = int(cnt.stdout.strip()) if cnt.returncode == 0 and cnt.stdout.strip().isdigit() else 0
        dt = _meta_git(root, ["log", "-1", "--format=%cI", ref])
        age = days_since(dt.stdout.strip()) if dt.returncode == 0 and dt.stdout.strip() else None
        if count > META_BACKUP_LAG_COMMITS or (age is not None and age > META_BACKUP_LAG_DAYS):
            warns.append(f"meta: backup remote '{name}' lag — {count} unpushed commit(s), "
                         f"last push ~{age if age is not None else '?'}d ago "
                         f"(`prdt meta push {name}`)")
    return warns


def meta_drift_warnings(root):
    """Item 2: a meta-shaped file/dir directly under an allowlist HOME
    (`.prdt`, `.productune`, `briefs`, `docs`) that has an uncommitted change
    but is NOT covered by the effective allowlist — the generalized
    docs/design.md failure class (T-427: silently uncaptured, 56 lines lost
    before it entered the fixed default). Reads meta git's OWN raw status
    (unscoped by the allowlist, unlike `_meta_stage_and_commit`'s staging
    pathspec) — its `info/exclude` already keeps derived artifacts and the
    code dir out, so what's left is real working-tree signal."""
    root = Path(root)
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return []
    homes = [h for h in (".prdt", ".productune", "briefs", "docs") if (root / h).exists()]
    if not homes:
        return []
    # -z: NUL-separated, paths NEVER C-quoted — unlike the default porcelain
    # format, which double-quotes any path containing a space or non-ASCII
    # byte (T-428 QA fail: that quoting broke covered()'s prefix match against
    # the allowlist's plain unquoted entries — both false-warning an
    # allowlisted 회고노트.md-style file, and making the advertised
    # config.json fix path unreachable for a genuinely-outside file with such
    # a name, since quoted never equals unquoted). Rename/copy records carry
    # an extra NUL-terminated ORIG_PATH token with no "XY " prefix — skip it,
    # only the current PATH (the first token) matters here.
    r = _meta_git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--", *homes])
    if r.returncode != 0:
        return []
    allow = read_meta_allowlist(root)

    def covered(p):
        return any(p == e or p.startswith(e.rstrip("/") + "/") for e in allow)

    warns, seen = [], set()
    tokens = r.stdout.split("\0")
    i = 0
    while i < len(tokens):
        entry = tokens[i]
        i += 1
        if not entry or len(entry) < 4:
            continue
        xy, path = entry[:2], entry[3:]
        if "R" in xy or "C" in xy:
            i += 1  # consume the trailing ORIG_PATH token, unused here
        if path in seen or covered(path):
            continue
        seen.add(path)
        warns.append(f"meta: {path} has uncommitted changes but sits outside the "
                     f"effective meta allowlist — decide fixed vs excluded "
                     f"(config.json meta.allowlist), it won't auto-back-up as-is")
    return warns


def _ts_default_allowlist():
    """core's DEFAULT_META_ALLOWLIST (meta-git.ts) — dev-repo-only (an installed
    ~/.prdt mirror carries no TS source; this quietly returns None there, same
    degrade-never-raise posture as the rest of the doctor)."""
    ts = Path(__file__).resolve().parent.parent / "src" / "git-workflow" / "meta-git.ts"
    if not ts.is_file():
        return None
    try:
        text = ts.read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r"DEFAULT_META_ALLOWLIST\s*:\s*string\[\]\s*=\s*\[(.*?)\]", text, re.S)
    if not m:
        return None
    return [x.strip().strip("'\",") for x in m.group(1).splitlines() if x.strip().strip("'\",")]


def meta_allowlist_parity_warning():
    """Item 3: lints the CLI's default allowlist against core's DEFAULT_META_ALLOWLIST
    — the two hand-authored copies of the SAME T-427-audited fixed-path set
    (docs/design.md IN; docs/DEPLOY.md/testing.md/MIGRATION.md/backlog.md OUT,
    per contracts.md's Fixed paths table — not re-decided here, only parity-checked).
    A silent edit to one side without the other is exactly how a future T-427
    class bug would reappear."""
    ts_allow = _ts_default_allowlist()
    if ts_allow is None or set(ts_allow) == set(META_ALLOWLIST_DEFAULT):
        return None
    only_py = sorted(set(META_ALLOWLIST_DEFAULT) - set(ts_allow))
    only_ts = sorted(set(ts_allow) - set(META_ALLOWLIST_DEFAULT))
    return (f"meta: allowlist default drift vs core meta-git.ts — "
            f"python-only {only_py}, ts-only {only_ts}")


def _ts_default_exclude():
    """core's DEFAULT_META_EXCLUDE (meta-git.ts) — same dev-repo-only,
    degrade-never-raise posture as _ts_default_allowlist (an installed ~/.prdt
    mirror carries no TS source, so this quietly returns None there)."""
    ts = Path(__file__).resolve().parent.parent / "src" / "git-workflow" / "meta-git.ts"
    if not ts.is_file():
        return None
    try:
        text = ts.read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r"DEFAULT_META_EXCLUDE\s*:\s*string\[\]\s*=\s*\[(.*?)\]", text, re.S)
    if not m:
        return None
    return [x.strip().strip("'\",") for x in m.group(1).splitlines() if x.strip().strip("'\",")]


# T-513: two REVIEWED, permanent divergences between the exclude defaults —
# not drift, and named here so the parity check below never has to silently
# swallow them (the failure this whole ticket is about: a check that quietly
# stopped checking).
#  - "worktrees/" (python-only): python's meta git-dir is hardcoded at
#    `.prdt/meta.git` (no `.productune` dual-state-dir support — see
#    meta_git_dir), so a bare, unanchored `worktrees/` literal written into
#    `info/exclude` is sufficient. Core TS supports both project kinds and
#    anchors this entry per-project instead (meta-git.ts desiredMetaExclude:
#    `${STATE_DIR_NAME[kind]}/worktrees/`, T-387 item 3), so it is deliberately
#    absent from DEFAULT_META_EXCLUDE itself — porting that per-kind anchoring
#    into python is out of scope here (YAGNI) unless a `.productune` project
#    actually needs it.
#  - "meta.git/" (present, identically, on both sides today): kept as an
#    explicit belt-and-suspenders line even though the meta git-dir already
#    ignores itself structurally. Named here so neither side dropping it later
#    reads as the drift class this check exists to catch.
META_EXCLUDE_KNOWN_DIVERGENCE = {"worktrees/", "meta.git/"}


def meta_exclude_parity_warning():
    """T-513 (F2 sibling of Item 3 above, meta_allowlist_parity_warning): lints
    the CLI's default EXCLUDE list against core's DEFAULT_META_EXCLUDE — the
    two hand-authored copies of the derived/gate-artifact set `prdt init`
    writes verbatim into the meta repo's `info/exclude`. Until this function
    existed, NOTHING compared these two lists (only the allowlist twin was
    checked), which is exactly how `.return-flags.json` landed in meta-git.ts
    but not here without a single warning."""
    ts_excl = _ts_default_exclude()
    if ts_excl is None:
        return None
    only_py = sorted(set(META_EXCLUDE_DEFAULT) - set(ts_excl) - META_EXCLUDE_KNOWN_DIVERGENCE)
    only_ts = sorted(set(ts_excl) - set(META_EXCLUDE_DEFAULT) - META_EXCLUDE_KNOWN_DIVERGENCE)
    if not only_py and not only_ts:
        return None
    return (f"meta: exclude default drift vs core meta-git.ts — "
            f"python-only {only_py}, ts-only {only_ts}")
