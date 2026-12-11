# prdt CLI part `init` (T-1585): release-notes scaffold (T-453) · init_project · `prdt init`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("init")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── release-notes scaffold (T-453) ────────────────────────────────────────────
#
# The format convention (T-394) declares itself common to every prdt-managed
# project, but it only ever EXISTED in prdt-self: a new project reached its first
# release with nothing to follow. This stub is the convention's portable home —
# the preamble IS the spec, so it travels with the project and no one consults
# another repo's wiki. Canonical discipline stays untouched on purpose: release is
# a rare event, and per-turn injection would spend tokens in every turn of every
# session to serve it (PO habit already carries the one WHEN line that fires at
# tag-cut time, which is the only part needed before the file is open).
#
# Lives at `<codeRoot>/docs/RELEASES.md` because the code consumes it — the
# updater parses it and consumers get it when they pull the code repo (contracts
# §Fixed paths meta/code split test: coupling, not subject matter). It is outside
# META_ALLOWLIST_DEFAULT, so the meta repo never claims it in either layout.
#
# Sectionless by construction: no line starts with `## `, so a fresh project keeps
# parsing to (None, None) — identical to having no file — and the update nudge
# stays silent instead of advertising a phantom version (T-393/T-456 contract).
# Kept in-script rather than as a config/ template: install.sh ships `scripts/prdt`
# as a single standalone file copy, so a sibling template would not be installed.
RELEASES_STUB = """# Releases

Version-by-version release notes for this project.

> Format
> - One `## <version>` line per shipped version, newest first. `<version>` is the exact
>   git tag (`v1.4`), the first token after `## `. The updater and the viewer split
>   sections on this line, so keep it verbatim. It is the only `#` line in a section.
> - Optional ` — <title> (YYYY-MM-DD)` after the version token.
> - Body: groups, each a plain label line + one blank line + `- ` items. No `###`, no bold,
>   no backticks. Omit an empty group.
> - Suggested groups, in this order: a summary (one line per lane, saying what that lane changed
>   for the user) · one group per lane, headed by what it changed for the user · big bug fixes ·
>   known limits (only for a security limit).
> - One sentence per item: what was fixed or changed, as the user sees it. No how it works,
>   no reasons, no ticket ids, no commands for the reader to type.
> - When: written at release time, in the same change that cuts the `v*` tag. Show the
>   section to the user and get confirmation before committing it.
> - Everything above the first `## ` line is preamble and is ignored by the parser.

<!-- No version shipped yet — the first `## <version>` section goes directly below. -->
"""


def scaffold_releases(root):
    """Drop the `<codeRoot>/docs/RELEASES.md` format stub when absent (T-453).
    Never touches an existing file — a project that brought its own release notes
    keeps them byte-for-byte. Best-effort: a scaffold write must not fail init."""
    fp = code_root(root) / "docs" / "RELEASES.md"
    try:
        if not fp.exists():
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(RELEASES_STUB, encoding="utf-8")
            note_docs_write(fp)
    except OSError:
        pass




def init_is_legacy_docs(root):
    """True when `root` already holds As-Is docs (`docs/{prd,tickets,artifacts,wiki}`)
    and no `docs/_shared/` — init then scaffolds the legacy shape instead of
    starting a second one beside it."""
    d = Path(root) / "docs"
    if (d / DOCS_SHARED).is_dir():
        return False
    return any((d / k).exists() for k in ("prd", "tickets", "artifacts", "wiki", "features", "design.md"))


def init_project(root, slug=None, version="v0.1", stage="define", interactive=True):
    """The one init module (§10) — GUI onboarding shares this via `prdt init --json`."""
    root = Path(root).resolve()
    if _inside_track_worktree(root):
        # T-1112: a track worktree is never a project of its own — `prdt init`
        # here (or bare `prdt`'s auto-init) would plant tracks/T-N/.prdt and a
        # ~/.claude.json trust entry for a temporary folder.
        sys.exit(msg(load_messages(), "init.refuse.track", root=root))
    prdt = root / ".prdt"
    if os.path.islink(prdt):
        # T-905: before any read, mkdir or write — a `.prdt` link (to a dir or dangling) is never followed.
        sys.exit(msg(load_messages(), "init.refuse.symlink", path=prdt))
    if (prdt / "po-state.json").exists():
        # Already initialized — no-op. The code `.gitignore` managed block was
        # retired (PRD §v1.3 설계 결정 2, T-377), so there is nothing to resync here.
        return {"status": "exists", "root": str(root)}
    if os.path.lexists(prdt) and not prdt.is_dir():
        sys.exit(msg(load_messages(), "init.refuse.file", path=prdt))
    slug = slug or root.name
    if interactive and sys.stdin.isatty():
        slug = input(msg(load_messages(), "init.prompt.slug", default=slug)).strip() or slug
        version = prompt_version(version)
        ask_user_lang_once()
    prdt.mkdir(exist_ok=True)
    # Field-preserving config write (T-365): a partial project may already
    # carry config.json (e.g. meta.allowlist) — merge, never rebuild from
    # scratch (same contract as meta-git.ts writeMetaAllowlist).
    cfg = read_json(prdt / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    cfg["slug"] = cfg["slug"] if isinstance(cfg.get("slug"), str) and cfg["slug"] else slug
    cfg["created_at"] = cfg.get("created_at") or now_iso()
    cfg["surfaces"] = cfg.get("surfaces") if isinstance(cfg.get("surfaces"), dict) else {}
    meta = cfg.get("meta") if isinstance(cfg.get("meta"), dict) else {}
    if not (isinstance(meta.get("allowlist"), list)
            and all(isinstance(x, str) for x in meta.get("allowlist"))):
        meta["allowlist"] = list(META_ALLOWLIST_DEFAULT)
    cfg["meta"] = meta
    # v1.3 PHYSICAL layout (PRD §신규 init 레이아웃): a fresh project puts code under
    # `<root>/<code.dir>/` (git init lands there via init_meta_split's code_root()).
    # If the user brought their OWN repo at projectRoot (`.git` present), stay LEGACY
    # — physicalizing an existing repo is the explicit `prdt meta relocate` path, never
    # a silent init side effect (Non-goal: 물리 분리 강제 소급 없음). A partial project
    # that already declares code.dir keeps it.
    code_cfg = cfg.get("code") if isinstance(cfg.get("code"), dict) else None
    if code_cfg and isinstance(code_cfg.get("dir"), str) and code_cfg["dir"].strip():
        (root / code_cfg["dir"].strip()).mkdir(parents=True, exist_ok=True)
    elif not (root / ".git").exists():
        cfg["code"] = {"dir": CODE_DIR_DEFAULT}
        (root / CODE_DIR_DEFAULT).mkdir(parents=True, exist_ok=True)
    state_write(root, prdt / "config.json", json.dumps(cfg, indent=2) + "\n", mode=0o644)
    state_write(root, prdt / "po-state.json", json.dumps(
        {"schema_version": 1, "stage": stage, "version": version, "current_task": None},
        indent=2) + "\n")
    # T-1104 (T-1021 = E): a new project gets the product-first shape — `docs/_shared/`
    # + `docs/<slug>/` — even with one product. A project that already holds As-Is
    # docs (an unmigrated one being init'd) stays legacy: adding `_shared/` beside
    # them would be the half-migrated layout (T-1103 owns migrating it).
    if init_is_legacy_docs(root):
        wiki_dir = root / "docs" / "wiki"
        scaffold = ("docs/prd", "docs/tickets", "docs/artifacts", "docs/wiki")
    else:
        prod = product_dir_name(cfg["slug"])
        wiki_dir = root / "docs" / DOCS_SHARED / "wiki"
        scaffold = (f"docs/{prod}/prd", f"docs/{prod}/tickets", f"docs/{prod}/artifacts",
                    f"docs/{DOCS_SHARED}/wiki")
    for d in scaffold:
        (root / d).mkdir(parents=True, exist_ok=True)
    for f, head in (("inbox.md", "# Wiki inbox — 1-line memory_notes appends; curated at stage boundaries\n"),
                    ("log.md", "# Wiki log — append-only ritual/ingest/lint records\n")):
        fp = wiki_dir / f
        if not os.path.lexists(fp):
            state_write(root, fp, head)
            note_docs_write(fp)
    # Code-side release-notes stub (T-453) — after the config write above, so
    # code_root() resolves the layout this init just recorded.
    scaffold_releases(root)
    rebuild_index(root)
    # T-408: pre-accept Claude Code's trust dialog for projectRoot + codeRoot so
    # hooks/discipline apply on the very first session (config.json is written
    # above, so code_root resolves the split layout). Best-effort, never blocks.
    trust_accept_project(root)
    # Meta split last — the snapshot commit captures the whole fresh scaffold.
    meta_err = init_meta_split(root)
    # main-push block (T-481) — AFTER the split, which is what created the code
    # repo's `.git`. A new project is protected from birth; contracts §Git no
    # longer claims a block that nothing installed.
    prepush = ensure_prepush_hook(root)
    return {"status": "created", "root": str(root), "slug": slug,
            "version": version, "stage": stage,
            "meta_git": "ok" if meta_err is None else f"skipped: {meta_err}",
            "prepush": prepush["action"], "prepush_detail": prepush["detail"]}


def cmd_init(args):
    res = init_project(os.getcwd(), slug=args.slug, version=args.version,
                       interactive=not (args.yes or args.json))
    if args.json:
        print(json.dumps(res))
        return
    m = load_messages()  # T-1521: every human line of `prdt init` comes from prdt-messages.json (ko + en)
    if res["status"] == "exists":
        print(msg(m, "init.result.exists", root=res["root"]))
    else:
        print(msg(m, "init.result.created", slug=res["slug"], version=res["version"],
                  stage=res["stage"], root=res["root"]))
        if str(res.get("meta_git", "ok")).startswith("skipped: "):
            print(msg(m, "init.result.meta_skipped", reason=res["meta_git"][len("skipped: "):]), file=sys.stderr)
