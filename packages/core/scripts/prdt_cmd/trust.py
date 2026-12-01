# prdt CLI part `trust` (T-1585): Trust auto-accept (~/.claude.json) · meta git helpers · meta allowlist
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("trust")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── Trust auto-accept (~/.claude.json) ────────────────────────────────────────
#
# T-408 (v0.6 #19a parity — lost in the prdt flip): Claude Code gates a
# session's hooks/permissions on a per-dir
# `projects[<realpath cwd>].hasTrustDialogAccepted` flag in ~/.claude.json.
# Empirical re-test (2026-07-23, Claude Code 2.1.218): plain headless `-p`
# fires global SessionStart hooks even untrusted, BUT
# `--permission-mode bypassPermissions` — the GUI po-runner's exact spawn mode
# — silently SUPPRESSES the injection in an untrusted cwd (PO loses doctrine →
# roleplay), and interactive `claude` (bare `prdt`) shows the raw trust dialog.
# Trust is keyed by the EXACT realpath'd cwd: a trusted projectRoot does NOT
# cover `<root>/code` (measured), so BOTH projectRoot and codeRoot get entries.
# Python parity port of init-project.mjs setTrustAccepted (the legacy
# .productune SoT) — same key derivation, one-time backup, read-merge +
# atomic 0600 write, never raises.

def set_trust_accepted(d):
    """Idempotently set projects[realpath(d)].hasTrustDialogAccepted=true in
    ~/.claude.json. Best-effort — must never raise or block init/launch."""
    try:
        key = str(Path(d).resolve())  # realpath-normalized like mcp.ts / init-project.mjs
        cj = Path.home() / ".claude.json"
        # T-418: NEVER clobber a corrupt ~/.claude.json. read_json() returns None on a
        # parse failure and we'd fall back to {} then overwrite Claude Code's entire
        # state (oauth account, project history). Abort on a present-but-unparseable
        # file; absent (create fresh) and valid (merge) are unaffected. Runs BEFORE the
        # backup so a corrupt file produces ZERO side effects.
        if cj.exists():
            try:
                json.loads(cj.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                return
        if cj.exists():
            try:
                has_bak = any(n.name.startswith(".claude.json.bak.")
                              for n in cj.parent.iterdir())
            except OSError:
                has_bak = False
            if not has_bak:
                ts = datetime.now(timezone.utc).isoformat().replace(":", "-").replace(".", "-")
                try:
                    shutil.copyfile(cj, f"{cj}.bak.{ts}")
                except OSError:
                    pass  # backup best-effort
        data = read_json(cj)
        data = data if isinstance(data, dict) else {}
        projs = data.get("projects")
        if not isinstance(projs, dict):
            projs = {}
            data["projects"] = projs
        entry = projs.get(key) if isinstance(projs.get(key), dict) else {}
        if entry.get("hasTrustDialogAccepted") is True:
            return  # idempotent no-op
        projs[key] = {**entry, "hasTrustDialogAccepted": True}
        atomic_write_text(cj, json.dumps(data, indent=2), mode=0o600)
    except Exception:
        pass  # never block init/launch on trust bookkeeping


def trust_accept_project(root):
    """Trust projectRoot AND codeRoot (deduped) — the GUI po-runner spawns the
    PO at codeRoot and exact-cwd keying means parent trust does not inherit."""
    if _inside_track_worktree(Path(root).resolve()):
        return   # T-1112: never a trust entry for a track worktree folder
    # T-1529: each added product's own code repo too (a session spawned there gets the same trust)
    extra = {str(product_code_root(root, p)) for p in project_products(root)[1:]
             if not product_code_dir_error(root, p)}
    for p in {str(Path(root)), str(code_root(root))} | extra:
        set_trust_accepted(p)


def meta_git_refusal(prob):
    if META_LOCAL_REMOTE_RULE in prob:
        # T-917: an older prdt accepted a local backup remote, so this one may be
        # the user's own — say how to repoint it, not "came with a clone".
        return ("prdt does not run git on this project's .prdt/meta.git: " + prob
                + ". Point the remote at a network URL (`git --git-dir=.prdt/meta.git "
                  "remote set-url <name> <url>`) or remove it, then run `prdt doctor`.")
    return ("prdt does not run git on this project's .prdt/meta.git: " + prob
            + " — prdt never writes this, so it may have come with a cloned "
              "repository. Check it, remove it, then run `prdt doctor`.")


def _legal_remote_name(name):
    """In-process mirror of git `check-ref-format --allow-onelevel` (and of core's
    isLegalRemoteName, meta-backup.ts) — no subprocess, so load or a trust refusal
    can never report a legal name as illegal (T-1278). At least as strict as git.
    Whitespace = ASCII only (ord <= 0x20), git's own rule, same as the TS side."""
    if not name or name.startswith("-") or name == "@" or ".." in name or "@{" in name:
        return False
    if name.endswith(".") or name.startswith("/") or name.endswith("/"):
        return False
    if any(ord(c) <= 0x20 or ord(c) == 0x7f or c in "~^:?*[\\" for c in name):
        return False
    return all(c and not c.startswith(".") and not c.endswith(".lock") for c in name.split("/"))


def _meta_git(root, args, timeout=10):
    prob = meta_git_trust_problem(root)
    if prob:
        return subprocess.CompletedProcess(["git", *args], 128, "", meta_git_refusal(prob))
    return _git([*META_GIT_HARDEN, "--git-dir", str(meta_git_dir(root)),
                 "--work-tree", str(root), *args], root, timeout=timeout)


def read_meta_allowlist(root):
    """Mirrors core's readMetaAllowlist (meta-git.ts), incl. its T-427 self-heal:
    a persisted allowlist (copied into config.json at init time) is unioned
    with the CURRENT defaults on every read — add-only, so a project's own
    custom entries are never dropped, but a default added later (e.g.
    docs/design.md) reaches projects initialized before it existed too."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    lst = (cfg.get("meta") or {}).get("allowlist") if isinstance(cfg.get("meta"), dict) else None
    # T-1104: product layout → `docs/_shared` + `docs/<p>` per product join the
    # defaults (fixed-path table, meta allowlist row); legacy adds nothing.
    merged = list(META_ALLOWLIST_DEFAULT)
    if docs_layout(root) == "product":
        merged += [f"docs/{DOCS_SHARED}"] + [f"docs/{p}" for p in project_products(root)]
    if isinstance(lst, list) and all(isinstance(x, str) for x in lst):
        for e in lst:
            if e not in merged:
                merged.append(e)
    return merged
