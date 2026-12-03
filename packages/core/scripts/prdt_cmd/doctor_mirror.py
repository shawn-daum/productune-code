# prdt CLI part `doctor_mirror` (T-1585): doctor: discipline · script · hook mirror drift
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("doctor_mirror")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── doctor ────────────────────────────────────────────────────────────────────

def _repo_root_candidates(prefer_prdt_repo=False):
    """Repo-checkout roots worth trying as the comparand for the three
    mirror↔repo drift checks below, in priority order:

      1. self-reference — two levels up from THIS running file. Free and
         exactly right whenever the copy running IS a repo checkout (a dev
         box invoking `scripts/prdt` directly): `parent.parent` is
         `packages/core`, right where the repo keeps `discipline/`,
         `scripts/prdt` and `scripts/hooks/`.
      2. `PRDT_REPO`, via `prdt_repo_from_env()` — the one thing an
         INSTALLED copy (`~/.prdt/bin/prdt`, a file that lives nowhere near
         any checkout) still remembers about its own source. Without this,
         candidate 1 collapses to `prdt_home()` itself on every installed
         machine (`parent.parent` of `~/.prdt/bin/prdt` is `~/.prdt`), which
         has no `scripts/` directory at all — so the three checks below were
         permanently unable to find a repo to compare against, from any cwd,
         on every machine that ever ran `install.sh` (T-576).

    `prefer_prdt_repo=True` reverses that order — PRDT_REPO first,
    self-reference as fallback. Only `meta_bridge_staleness_warnings` passes
    it (T-734 review finding 1): unlike the three mirror-drift checks below,
    where self-reference and PRDT_REPO are interchangeable comparands (both
    just need to carry the same committed bytes to compare against), the
    bridge check's answer must match the ONE bridge every consumer actually
    EXECUTES — `_meta_bridge()` (the `prdt` CLI's own meta commands) and both
    `hooks/prdt-session-start.sh` / `hooks/prdt-post-dispatch.sh` resolve the
    bridge from `PRDT_REPO` alone, never from self-reference. A dev running
    doctor from a checkout that differs from the installed `PRDT_REPO`
    checkout used to get self-reference's verdict on a bridge nothing ever
    runs, while the bridge every hook and the CLI actually invoke (PRDT_REPO's)
    went unjudged.

    Each candidate is validated the same way regardless of which produced
    it: `scripts/prdt` must exist there as a file — "is this actually a
    prdt repo", not merely "is this a directory". `PRDT_REPO` missing, or
    naming a path that isn't a prdt checkout, simply drops that candidate;
    it never yields a bogus path for a caller to compare against."""
    self_ref = Path(__file__).resolve().parent.parent
    env_repo = prdt_repo_from_env()
    ordered = (env_repo, self_ref) if prefer_prdt_repo else (self_ref, env_repo)
    for base in ordered:
        if base is None:
            continue
        base = Path(base)
        if (base / "scripts" / "prdt").is_file():
            yield base


def _discipline_repo_path():
    """The repo-checkout path to compare the discipline mirror against — the
    first candidate from `_repo_root_candidates()` whose `discipline/` is a
    real directory that ALSO differs from the mirror. That second condition
    is not redundant with the caller's own mirror-equality early-out
    (`discipline_mirror_drift_warnings`): on an installed machine, `~/.prdt`
    itself carries a top-level `discipline/` — the mirror — so the
    self-reference candidate's `discipline/` COINCIDENTALLY names the mirror
    itself (unlike `scripts/prdt` or `scripts/hooks/`, which `~/.prdt` never
    has, so those two candidates are naturally excluded by the `scripts/prdt`
    validity check in `_repo_root_candidates()` instead). Filtering that
    match out here, rather than only in the caller, means a genuinely
    different `PRDT_REPO` candidate is still tried instead of stopping at
    "found a `discipline/` dir" the moment the first one happens to be the
    mirror — the discipline check must never end up comparing the mirror
    against itself, however many candidates get in its way (T-576).

    Only meaningful as a drift comparand when it names a real, DIFFERENT
    directory — see `discipline_mirror_drift_warnings`."""
    mirror = prdt_home() / "discipline"
    for base in _repo_root_candidates():
        p = base / "discipline"
        if p.is_dir() and p.resolve() != mirror.resolve():
            return p
    return None


# T-565 C4: the ONE junk filter, applied at `_tree_files` itself so the drift
# checks share it by construction rather than by anyone remembering to.
#
# T-532 QA G2 added this for the hooks tree only, inside `_hook_roster_files`,
# and the discipline tree kept comparing raw trees — the same Finder that the
# hooks docstring records creating `~/.prdt/hooks/.DS_Store` creates
# `~/.prdt/discipline/.DS_Store`, and there it surfaced as "mirror AHEAD OF /
# HAND-EDITED … promote it into the repo": doctor telling the reader to commit a
# macOS metadata blob. Both classes of junk warning share one property that makes
# them worse than noise — they cannot be cleared by doing what they say, because
# no sync path on either side has an opinion about a file that was never content.
#
# It lives HERE, not in each caller, because copying it a third time is what the
# ticket was raised on. `_hook_roster_files` keeps its own name-shape allowlist
# ON TOP of this, which is a different question (is this a hook?) from this one
# (is this a file at all, or the filesystem's own bookkeeping?).
#
# By component, so junk nested anywhere in the tree is caught. Dot-prefixed
# names go as a class: neither tree carries a legitimate dotfile — discipline is
# `*.md`, hooks are `prdt-*.sh` — and the alternative is enumerating
# `.DS_Store`, `._*`, `.habit.md.swp`, `.#habit.md`, `.localized`, `.git*` and
# whatever the next tool invents.
_JUNK_FILE_RE = re.compile(r"~$|\.sw[a-p]$|\.(bak|orig|rej|tmp)$|^#.*#$|^Thumbs\.db$|^desktop\.ini$",
                           re.IGNORECASE)


def _is_junk_rel(rel):
    """True for a path the filesystem or an editor put there, not a person or a
    sync step — see the note above. `rel` is `/`-joined and relative to the tree."""
    return any(part.startswith(".") or _JUNK_FILE_RE.search(part) for part in rel.split("/"))


def _tree_files(base, include_unreadable=False):
    """Every file under `base`, junk-filtered, keyed by `/`-joined relative path.

    `include_unreadable` widens the walk past `is_file()` to the entries the
    directory listing HAS but that are neither a readable regular file nor a
    directory to descend into — a dangling symlink, a symlink loop, a device
    node. Off by default (a tree walked only to compare CONTENT has nothing to
    compare on one of those); ON where the NAME is itself the finding.
    T-578 QA N1 measured what the default costs there: a dangling `prdt-*.md`
    under the installed agents dir was invisible to all three stub checks — 0
    agent-stub lines, violations=0, total silence — including to the drift
    message that tells the reader to fix "the dangling link", which could never
    fire. `is_file()` answers False for a broken link AND for a loop (ELOOP is
    one of the errors `Path.is_file` swallows), so every try/except further
    down was dead code for both shapes: the repair for an "unreadable = silence"
    defect belongs at the DISCOVERY filter, not only at the read call."""
    def keep(p):
        # `is_dir()` is the exclusion, not `is_file()`'s inverse: a real
        # subdirectory is descended into, never yielded as a file (unchanged).
        return p.is_file() or (include_unreadable and not p.is_dir())
    return {rel: p for rel, p in
            ((str(p.relative_to(base)).replace(os.sep, "/"), p)
             for p in base.rglob("*") if keep(p))
            if not _is_junk_rel(rel)}


def _git_root(path, timeout=2):
    try:
        r = subprocess.run(["git", "-C", str(path), "rev-parse", "--show-toplevel"],
                            capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        return None
    return Path(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None


def _mirror_matches_past_commit(git_root, rel_from_root, content, timeout=2):
    """None = can't tell (no git / path untracked / git call failed) — the
    caller treats that as "not proven behind", never as "proven ahead": we
    only ever CLAIM behind on positive evidence, matching the anti-false-
    positive posture the whole doctor already holds itself to (T-523).
    Bounded to the file's most recent 25 commits (`--max-count`) — enough for
    any realistic sync lag, and local-only (no `fetch`/`ls-remote`), so this
    never becomes the unbounded history walk the docstring above warns against."""
    try:
        log = subprocess.run(
            ["git", "-C", str(git_root), "log", "--max-count=25", "--format=%H", "--", rel_from_root],
            capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        return None
    if log.returncode != 0 or not log.stdout.strip():
        return None
    for commit in log.stdout.split():
        try:
            blob = subprocess.run(["git", "-C", str(git_root), "show", f"{commit}:{rel_from_root}"],
                                   capture_output=True, timeout=timeout)
        except (subprocess.TimeoutExpired, OSError):
            return None
        if blob.returncode == 0 and blob.stdout == content:
            return True
    return False


def discipline_mirror_drift_warnings(droot):
    """T-507 (F1 from the T-476 QA grill): `discipline_root()` always prefers
    the installed mirror over a repo checkout on a real machine — `PRDT_DISCIPLINE`
    aside, `~/.prdt/discipline` wins the moment it exists, repo-fallback is a
    dev-before-first-install path only. So a discipline change that landed in the
    repo (committed, even) binds NO persona until `install.sh`'s mirror step
    (rm -rf + cp -R, install.sh:82-83) reruns — and nothing said so before this
    check. Measured live on this machine 2026-08-27: T-527/T-526 committed to the
    repo, mirror still serving the pre-T-472 text.

    Only fires when `droot` IS the mirror (the env-override and repo-fallback
    branches of `discipline_root()` are each a reason NOT to compare, not a
    drift condition — see the two early returns below) and a real, DIFFERENT
    repo checkout sits at the path `discipline_root()`'s own fallback would
    have used. On an install with no source tree nearby, that fallback path
    collapses onto the mirror itself (this same installed script's
    `parent.parent` IS `~/.prdt`) — same-path compare is a guaranteed no-op,
    so a plain end-user machine never spends more than one `Path.is_dir()`
    call here (AC 5: zero cost with no prdt project / no repo nearby).

    Content, never mtime: `cp -R` rewrites mtimes on every sync (T-507 note),
    so mtime can't distinguish "just synced" from "always identical". Behind
    vs ahead/hand-edited is resolved per differing file against the repo's OWN
    git history (bounded, local-only — see `_mirror_matches_past_commit`):
      - repo has the file, mirror doesn't               → BEHIND
      - mirror has the file, repo doesn't                → AHEAD/HAND-EDITED
      - both have it, mirror bytes == some past commit   → BEHIND (stale sync)
      - both have it, mirror bytes match no commit found → AHEAD/HAND-EDITED
        (git unavailable/inconclusive also lands here — never claimed BEHIND
        without a matching commit in evidence, per the anti-false-positive note)
    The repair differs on purpose: BEHIND is safe to blind-overwrite (nothing in
    the mirror is missing from the repo's own history upstream), so the action
    offered is the ONE existing sync path reused verbatim, not a second one
    invented here. AHEAD/HAND-EDITED is NOT safe to blind-overwrite — that would
    silently drop bytes no commit anywhere has — so the action offered instead
    promotes the mirror's content into the repo (the alternative, discarding it
    via the same sync command as the behind case, is named but never the
    default action string)."""
    env_override = os.environ.get("PRDT_DISCIPLINE")
    if env_override:
        # Explicit dev choice — not a drift condition (false-positive note) and,
        # since T-560, not folded into a clean 0 either: each of these is a
        # reason the check could not LOOK, which the verdict line now says.
        return Skipped("PRDT_DISCIPLINE is set — an explicit dev override, so no mirror is compared")
    mirror = prdt_home() / "discipline"
    if droot is None or droot.resolve() != mirror.resolve():
        return Skipped(f"the bound discipline root is not the mirror at {mirror} — "
                       "repo-fallback or an override is in use, so there is no mirror to drift from")
    repo = _discipline_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the mirror against (AC 5)")
    if repo.resolve() == mirror.resolve():
        return Skipped(f"the fallback path IS the mirror at {mirror} — installed-copy "
                       "coincidence, a same-path compare (AC 5)")

    mirror_files, repo_files = _tree_files(mirror), _tree_files(repo)
    only_repo = sorted(set(repo_files) - set(mirror_files))
    only_mirror = sorted(set(mirror_files) - set(repo_files))
    differing = []
    for rel in sorted(set(repo_files) & set(mirror_files)):
        try:
            if mirror_files[rel].read_bytes() != repo_files[rel].read_bytes():
                differing.append(rel)
        except OSError:
            continue
    if not only_repo and not only_mirror and not differing:
        return []

    git_root = _git_root(repo)
    behind, ahead = list(only_repo), list(only_mirror)
    for rel in differing:
        verdict = None
        if git_root is not None:
            try:
                rel_from_root = str((repo / rel).resolve().relative_to(git_root.resolve()))
            except ValueError:
                rel_from_root = None
            if rel_from_root:
                verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_files[rel].read_bytes())
        (behind if verdict else ahead).append(rel)
    behind.sort()
    ahead.sort()

    sync_cmd = f"rm -rf {mirror} && cp -R {repo} {mirror} && PRDT_DISCIPLINE={mirror} {prdt_home()}/bin/prdt menus"
    warns = []
    if behind:
        warns.append(
            "discipline: mirror BEHIND repo — " + ", ".join(behind[:8]) +
            (f" (+{len(behind) - 8} more)" if len(behind) > 8 else "") +
            f" — {mirror} wins over the repo per discipline_root() priority, so these "
            f"committed changes bind no persona until synced — repair (reuses install.sh's "
            f"own sync step): `{sync_cmd}`")
    if ahead:
        warns.append(
            "discipline: mirror AHEAD OF / HAND-EDITED vs repo — " + ", ".join(ahead[:8]) +
            (f" (+{len(ahead) - 8} more)" if len(ahead) > 8 else "") +
            f" — content in {mirror} that no commit in the repo's history has; a blind resync "
            f"would silently drop it, so repair is per-file: promote it into the repo "
            f"(`cp {mirror}/<file> {repo}/<file>` then commit), or discard it instead with the "
            f"same resync command the behind case uses: `{sync_cmd}`")
    return warns


def _prdt_script_repo_path():
    """The repo-checkout path for `scripts/prdt` itself — the first candidate
    from `_repo_root_candidates()` (self-reference, then `PRDT_REPO`) whose
    `scripts/prdt` exists. Running from the repo, self-reference already IS
    this very file. Running from an installed copy (`~/.prdt/bin/prdt`),
    self-reference collapses to `~/.prdt`, which has no `scripts/prdt` at
    all — `_repo_root_candidates()` drops it, and `PRDT_REPO` (parsed from
    `~/.prdt/prdt.env` by `prdt_repo_from_env()`) is what lets an installed
    copy find a real repo checkout to compare against (T-576), from any cwd.
    Only meaningful as a drift comparand when it names a real file that
    differs from the mirror — see `prdt_script_drift_warnings`."""
    for base in _repo_root_candidates():
        p = base / "scripts" / "prdt"
        if p.is_file():
            return p
    return None


def prdt_script_drift_warnings():
    """T-507 follow-up (same slice, PO-named gap): `discipline_mirror_drift_warnings`
    only ever looks inside `discipline/` — if the prdt SCRIPT FILE itself is stale
    on the installed mirror, the drift-check code above isn't running in the copy
    a user's `prdt doctor` actually invokes, so nothing warns. Same structure,
    reused rather than reinvented: `_mirror_matches_past_commit` for the
    behind-vs-ahead call, the same env-override / no-mirror / no-repo / same-path
    early-outs, and install.sh's own `cp` as the repair (no new sync path).

    Bootstrap limit, named once here rather than left implicit: this warning can
    only fire from a copy that already contains this very check — an installed
    mirror predating this slice stays silent about its own drift until something
    (a repo checkout, or a mirror already carrying this code) runs it."""
    env_override = os.environ.get("PRDT_DISCIPLINE")
    if env_override:
        # Same dev-override posture as discipline: not a drift condition — and
        # (T-560) not a clean read either. Every one of these returns used to be
        # `[]`, which the old flat total spent as evidence of health.
        return Skipped("PRDT_DISCIPLINE is set — an explicit dev override, so no mirror is compared")
    mirror = prdt_home() / "bin" / "prdt"
    if not mirror.is_file():
        return Skipped(f"no installed copy at {mirror} (AC 5 / quiet on source-only machines)")
    mirror = mirror.resolve()  # follow-any-symlink real file, per PO's slice note
    repo = _prdt_script_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the installed script against")
    if repo.resolve() == mirror:
        return Skipped(f"{mirror} IS the repo path — mirror and source collapse onto one file (AC 5)")

    try:
        mirror_bytes, repo_bytes = mirror.read_bytes(), repo.read_bytes()
    except OSError as e:
        return Skipped(f"could not read {mirror} or {repo} to compare them ({e.__class__.__name__})")
    if mirror_bytes == repo_bytes:
        return []

    git_root = _git_root(repo.parent)
    verdict = None
    if git_root is not None:
        try:
            rel_from_root = str(repo.resolve().relative_to(git_root.resolve()))
        except ValueError:
            rel_from_root = None
        if rel_from_root:
            verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_bytes)

    sync_cmd = f"cp {repo} {mirror} && chmod +x {mirror}"
    bootstrap_note = ("this check only fires once the copy running it already carries "
                       "this code — an installed copy predating this slice can't warn "
                       "about its own drift")
    if verdict:
        return [f"discipline: prdt script mirror BEHIND repo — {mirror} runs stale code vs "
                f"{repo}; committed script changes bind nothing until synced — repair "
                f"(reuses install.sh's own sync step): `{sync_cmd}` ({bootstrap_note})"]
    return [f"discipline: prdt script mirror AHEAD OF / HAND-EDITED vs repo — {mirror} "
            f"differs from {repo} with no matching commit in the repo's history; promote it "
            f"into the repo (`cp {mirror} {repo}` then commit), or discard it instead with "
            f"the same resync the behind case uses: `{sync_cmd}` ({bootstrap_note})"]


# T-906: helper modules the installed hooks / statusline import from bin/ —
# install.sh, the GUI bootstrap and electron-builder mirror each one. Without it
# the regen worker and the statusline ticket links stop silently, so doctor
# names the file. Keep this list = every `import <module>` those scripts do from
# their sibling directory, plus prdt_cli.py — the CLI body the bin/prdt launcher
# loads (T-1170).
BIN_HELPER_MODULES = ("prdt_safe_fs.py", "prdt_lanes.py", "prdt_cli.py") + tuple(f"prdt_cmd/{p}.py" for p in CLI_PARTS)  # T-1585


def bin_helper_warnings():
    """Doctor line for each bin/ helper module that is missing from the
    installed mirror, or differs from the repo's copy (when a checkout is near)."""
    bindir = prdt_home() / "bin"
    if not (bindir / "prdt").is_file():
        return Skipped(f"no installed copy at {bindir / 'prdt'} (quiet on source-only machines)")
    warns = []
    for name in BIN_HELPER_MODULES:
        mirror = bindir / name
        if not mirror.is_file():
            what = ("every `prdt` command fails without it" if name == "prdt_cli.py" or name.startswith("prdt_cmd/") else
                    "the viewer regen worker and the statusline ticket links silently stop without it")
            warns.append(f"bin helper: {mirror} is missing — {what}; "
                         f"re-run install.sh (`prdt update`) to restore {name}")
            continue
        for base in _repo_root_candidates():
            repo = base / "scripts" / name
            if repo.is_file():
                try:
                    differs = repo.read_bytes() != mirror.read_bytes()
                except OSError:
                    break
                if differs and repo.resolve() != mirror.resolve():
                    warns.append(f"bin helper: {mirror} differs from {repo} — stale or hand-edited; "
                                 f"sync with `cp {repo} {mirror}` (or re-run install.sh)")
                break
    return warns


def meta_bridge_staleness_warnings():
    """T-731 (dogfood 2026-09-27, following T-686): `dist/bin/meta-cli.cjs` is a
    BUILD ARTIFACT of `packages/core/src` (tsc + esbuild), `dist/` is gitignored,
    and until install.sh grew a build step (this same ticket), nothing in the
    install/update path ever produced it — a fix committed to core/src bound
    nothing until someone ran `npm run build` by hand. OBSERVED BY RUNNING:
    T-686's lock fix (d9404460) was committed and "installed" (`prdt update`) on
    2026-09-26, yet the bug it fixed recurred the next day — the bridge running
    was still the 2026-09-22 build, missing that commit and two more
    (`grep -c prdt-backup.lock` on it returned 0).

    Repo-root discovery: `_repo_root_candidates(prefer_prdt_repo=True)` —
    PRDT_REPO first, self-reference only as fallback (T-734 review finding
    1). The three mirror-drift checks above keep self-reference first
    (interchangeable comparands there); this check does not, because its
    verdict must be about the bridge every consumer actually EXECUTES — the
    `prdt` CLI's own meta commands and both `prdt-session-start.sh` /
    `prdt-post-dispatch.sh` hooks resolve `dist/bin/meta-cli.cjs` from
    PRDT_REPO alone. The first candidate carrying `src/bin/meta-cli.ts` is
    the source tree this bridge is meant to be built from. No such candidate
    (an installed-only machine with no nearby checkout) is silence, same
    posture as those checks' "no repo to compare against" — this check can
    only ever fire from a machine that also has the source, since a build
    artifact needs a build INPUT to be stale against.

    T-1064: `PRDT_BRIDGE_CHECK=0` turns the check into "could not look"
    (Skipped, never a silent clean). Doctor tests set it: the bridge judged
    here is a REAL checkout's (PRDT_REPO, else self-reference), so a track
    worktree whose bridge predates freshly merged sources leaked a violation
    into every sandboxed `violations=0` assertion. Same kill-switch shape as
    `PRDT_META_BACKUP=0`; unset everywhere outside tests."""
    if os.environ.get("PRDT_BRIDGE_CHECK") == "0":
        return Skipped("PRDT_BRIDGE_CHECK=0 — bridge staleness not judged (test sandbox switch)")
    for base in _repo_root_candidates(prefer_prdt_repo=True):
        src_dir = base / "src"
        if not (src_dir / "bin" / "meta-cli.ts").is_file():
            continue
        bridge = base / "dist" / "bin" / "meta-cli.cjs"
        build_cmd = f"cd {base} && npm run build"
        if not bridge.is_file():
            return [f"discipline: meta-cli bridge MISSING — {bridge} has never been built "
                    f"from {src_dir}; the standard install (`bash {base}/scripts/install.sh`) "
                    f"builds it now (T-731), or build it directly: `{build_cmd}`"]
        try:
            bridge_mtime = bridge.stat().st_mtime
        except OSError as e:
            return Skipped(f"could not stat {bridge} ({e.__class__.__name__})")
        newest_mtime, newest_path = None, None
        # T-734 (review finding 3, doctor half): package.json (esbuild flags)
        # and tsconfig.json rebind the build's OWN inputs without ever
        # touching a file under src/ — a commit touching only one of them
        # used to leave this check silent forever. Checked the same way
        # install.sh's own `bridge_stale()` does (same ticket, install half:
        # direct mtime compare, no subtree walk — there's exactly one of
        # each).
        for extra in (base / "package.json", base / "tsconfig.json"):
            if not extra.is_file():
                continue
            try:
                m = extra.stat().st_mtime
            except OSError:
                continue
            if newest_mtime is None or m > newest_mtime:
                newest_mtime, newest_path = m, extra
        for p in src_dir.rglob("*"):
            if not p.is_file():
                continue
            # T-734 (review finding 3, doctor half): the filesystem's / an
            # editor's own bookkeeping under src/ (.DS_Store, `foo.ts.swp`,
            # `foo.ts~`, …) is not a build input — same junk filter the
            # discipline/hooks drift trees use (`_is_junk_rel`), so a
            # Finder-dropped .DS_Store never reads as "newest source" and
            # never trips a false STALE.
            rel = p.relative_to(src_dir).as_posix()
            if _is_junk_rel(rel):
                continue
            try:
                m = p.stat().st_mtime
            except OSError:
                continue
            if newest_mtime is None or m > newest_mtime:
                newest_mtime, newest_path = m, p
        if newest_mtime is not None and newest_mtime > bridge_mtime:
            return [f"discipline: meta-cli bridge STALE — {bridge} predates {newest_path} "
                    f"(src changed after the last build); the standard install "
                    f"(`bash {base}/scripts/install.sh`) rebuilds it (T-731), or rebuild "
                    f"directly: `{build_cmd}`"]
        return []
    return Skipped("no source tree nearby carrying src/bin/meta-cli.ts to compare the bridge against")


def _hooks_repo_path():
    """The repo-checkout path for packages/core/scripts/hooks/ — the first
    candidate from `_repo_root_candidates()` (self-reference, then
    `PRDT_REPO`) whose `scripts/hooks/` exists, same priority
    `_prdt_script_repo_path()` uses and for the same reason: self-reference
    alone collapses to `~/.prdt` (no `scripts/` at all) on an installed
    machine, so `PRDT_REPO` is what lets that copy find a real repo checkout
    to compare its mirrored hooks against (T-576), from any cwd. Only
    meaningful as a drift comparand when it names a real directory that
    differs from the mirror — see `hook_mirror_drift_warnings`."""
    for base in _repo_root_candidates():
        p = base / "scripts" / "hooks"
        if p.is_dir():
            return p
    return None


HOOK_ROSTER_FILENAME_RE = re.compile(r"^prdt-[A-Za-z0-9_.-]+\.sh$")


def _hook_roster_files(base):
    """Restrict `_tree_files(base)` to names shaped like real hook scripts
    (T-532 QA G2, same naming convention `hook_registration_warnings` already
    filters on with `hooks_dir.glob("prdt-*.sh")`): a stray file sitting in
    either tree is neither a committed hook nor a hand-edited one, and
    reporting it as either produces a warning nothing can clear: `install.sh`
    only ever copies the manifest's own basenames (its §1 loop reads
    `scripts/hook-manifest.json`'s `basenames`, never "whatever's in the
    directory"), so "re-run install.sh" as advice is simply false for a name
    that was never a hook to begin with. Measured real: `~/.prdt/hooks` on
    this machine already carries a Finder-recreated `.DS_Store`.

    The filesystem-junk half of that (`.DS_Store`, `.foo.sh.swp`, `foo.sh~`,
    `#foo.sh#`) is NOT re-stated here — it moved into `_tree_files` in T-565 C4
    so the discipline drift check gets it too, which it did not, for exactly as
    long as this filter was a local one. What stays here is the question only
    this check asks: is this file a HOOK.

    A hook the repo has since dropped still passes this filter on the mirror
    side (it is still shaped like a hook, just an orphaned one) — it needs to
    keep surfacing as a stale leftover, not disappear from the roster the
    moment the repo stops shipping it."""
    return {rel: p for rel, p in _tree_files(base).items()
            if HOOK_ROSTER_FILENAME_RE.fullmatch(rel)}


def hook_mirror_drift_warnings():
    """T-532 (PO-measured 2026-08-31): `discipline_mirror_drift_warnings` and
    `prdt_script_drift_warnings` (T-507) cover the discipline tree and the CLI
    script itself — `~/.prdt/hooks/` was the surface neither named. It matters
    more than either: `~/.claude/settings.json` registers commands under the
    MIRROR path, never the repo path (install.sh §4), so a hook fix committed
    to the repo binds nothing until this mirror resyncs. Measured same-day:
    right after two hook fixes landed on `dev`, both mirrored hooks differed
    from the repo, `prdt doctor` produced 27 warnings and none named this, and
    in the same session the defect one of those fixes had just repaired fired
    again — the harness was still running the stale mirror copy.

    Same structure, reused rather than reinvented: a roster-as-a-SET compare
    (acceptance note ① — a hook added to the repo but never mirrored, and a
    stale hook left in the mirror after the repo dropped it, are both real
    states a file-by-file diff alone cannot see, because it only ever walks
    names both sides already share), then `_mirror_matches_past_commit` for
    the behind-vs-ahead call on names both sides DO share, exactly like the
    two T-507 checks. `install.sh` is the one existing sync path, reused
    verbatim rather than a second one invented here (acceptance: no new
    subcommand). Unlike the two T-507 checks, the roster is NOT a raw
    `_tree_files` walk of both directories — see `_hook_roster_files` (T-532
    QA G2): a stray file sitting in either tree (`.DS_Store`, an editor swap
    file) is not a hook, was never committed as one, and a warning about it
    can never be cleared by the repair it names.

    Early-outs, deliberately NOT the same set as the two T-507 checks:
    no mirror (`~/.prdt/hooks/` missing — nothing installed on this
    machine); no repo (no source tree nearby); mirror-equals-repo path
    collapse (running the repo's own hooks directly, e.g. a dev box with no
    separate install — PRDT_HOME pointed straight at the checkout, so
    `prdt_home() / "hooks"` IS `_hooks_repo_path()`, byte-for-byte, and any
    diff loop here would just be a directory compared against itself).
    Deliberately does NOT inherit the `PRDT_DISCIPLINE`-set early-out the two
    T-507 checks use (T-532 QA G4): that variable only redirects
    `discipline_root()`'s OWN fallback choice — it changes nothing about
    where `~/.claude/settings.json` points its hook commands, which
    `install.sh` §4 hardcodes to `$PRDT_HOME/hooks/<basename>` unconditionally,
    at install time, regardless of any env var set later. So a developer
    setting `PRDT_DISCIPLINE` to work against a repo checkout does not stop
    the harness from executing a stale MIRRORED hook — inheriting that
    early-out here would silence exactly the drift this check exists to
    catch. The one legitimate "I'm intentionally not using a separate
    mirror" posture for hooks is already covered correctly by the
    path-collapse early-out above: point `PRDT_HOME` at the repo checkout
    itself and the two paths resolve identically.

    Content, never mtime — same reason as both T-507 checks: `cp` rewrites
    mtime on every sync, so it cannot distinguish "just synced" from "always
    identical".

    The AHEAD/HAND-EDITED verdict is bounded, and says so (T-532 QA G3):
    `_mirror_matches_past_commit` only ever searches a file's most recent 25
    commits, locally, under its CURRENT path. A match just outside that
    window, a shallow clone that never fetched the older commits, or a body
    that predates a `git mv` of the hooks directory would all search
    inconclusive or negative here — this is NOT proof no commit in the
    repo's history anywhere has the content, so the message says exactly
    that, and does not hand out "promote it into the repo" as a confident
    default action — a wrong promote on a false verdict would inject stale
    content backwards.

    QA delta-pass fix (T-532): the AHEAD warning used to name one repair
    ("re-run `install.sh`") for both shapes it lumps together, but that
    converges for only one of them. A name still present in the repo with
    hand-edited content DOES clear on re-install — install.sh §1's copy loop
    unconditionally overwrites every manifest basename, discarding the
    hand-edit. A name with NO counterpart in the repo at all (a hook the
    repo has since dropped, or a stray hand-add — `mirror_only` below) does
    NOT: that same loop only ever WRITES the manifest's own basenames, it
    never removes a mirror file the manifest doesn't list, so re-running
    install.sh leaves an orphan standing and this warning reprints forever.
    QA proved this live in a fully sandboxed install. The repair for that
    shape now names a direct `rm` of the orphaned mirror path(s) instead,
    composed onto (not replacing) the install.sh step when both shapes
    co-occur — still one copy-pasteable line.

    Does NOT cover (named per acceptance note ③, not left to be discovered
    later):
      - a hook named in `~/.claude/settings.json` but present in NEITHER the
        repo nor the mirror. `hook_registration_warnings` already reports a
        registered name absent from the mirror as a stale entry; a name that
        reached settings.json without ever being shipped anywhere is a
        settings.json authoring error, not mirror-vs-repo drift, and this
        check has no opinion on it.
      - a mirror hook that is byte-identical to the repo but has lost its
        executable bit. `install.sh` always `chmod +x`'s what it copies, so
        this can only come from a hand-edit of the mirror's permissions
        after install — this check reads bytes, not mode, and stays silent
        on it.
      - a machine where something other than `~/.claude/settings.json`
        governs which hook commands actually run — this check (like
        `hook_registration_warnings`) only ever reads the file
        `claude_settings_path()` names (`~/.claude/settings.json`, or
        `$CLAUDE_DIR/settings.json` when that's set); it has no visibility
        into any other place a harness might source its hook roster from."""
    mirror = prdt_home() / "hooks"
    if not mirror.is_dir():
        # No install on this machine. Since T-560 these three are Skipped, not
        # `[]`: each is a reason the check could not look, and the verdict line
        # that the v1.8 bar is read off must not spend them as a clean 0.
        return Skipped(f"no install mirror at {mirror} — no mirrored hooks to compare")
    repo = _hooks_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the mirrored hooks against")
    if repo.resolve() == mirror.resolve():
        return Skipped(f"{mirror} IS the repo hooks directory — mirror and source collapse "
                       "onto one path (the repo's hooks are being run directly)")

    mirror_files = _hook_roster_files(mirror)
    repo_files = _hook_roster_files(repo)
    only_repo = sorted(set(repo_files) - set(mirror_files))
    only_mirror = sorted(set(mirror_files) - set(repo_files))
    differing = []
    for rel in sorted(set(repo_files) & set(mirror_files)):
        try:
            if mirror_files[rel].read_bytes() != repo_files[rel].read_bytes():
                differing.append(rel)
        except OSError:
            continue
    if not only_repo and not only_mirror and not differing:
        return []

    git_root = _git_root(repo)
    # `ahead` splits into two shapes that do NOT share a repair (T-532 QA delta
    # pass): `mirror_only` (== `only_mirror` above) has no counterpart in the
    # repo at all — a hook the repo has since dropped, or a stray hand-add —
    # while `hand_edited` names still exist in the repo, just with content no
    # commit in its history matches. Only the second shape converges by
    # re-running `install.sh`: its §1 copy loop unconditionally overwrites
    # every manifest basename, discarding the hand-edit. The first shape does
    # NOT — that loop only ever WRITES the manifest's own basenames, it never
    # removes a mirror file the manifest doesn't name, so a name with no
    # repo counterpart survives `install.sh` forever and this warning would
    # reprint on every subsequent `doctor` run with a repair that can never
    # clear it (see `mirror_only` in the warns block below).
    mirror_only = list(only_mirror)
    behind, hand_edited = list(only_repo), []
    for rel in differing:
        verdict = None
        if git_root is not None:
            try:
                rel_from_root = str((repo / rel).resolve().relative_to(git_root.resolve()))
            except ValueError:
                rel_from_root = None
            if rel_from_root:
                verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_files[rel].read_bytes())
        (behind if verdict else hand_edited).append(rel)
    behind.sort()
    hand_edited.sort()
    mirror_only.sort()
    ahead = sorted(mirror_only + hand_edited)

    warns = []
    if behind:
        warns.append(
            "hooks: mirror BEHIND repo — " + ", ".join(behind[:8]) +
            (f" (+{len(behind) - 8} more)" if len(behind) > 8 else "") +
            f" — {claude_settings_path()} registers commands under {mirror}, never under "
            f"{repo}, so these committed changes bind nothing until synced — repair "
            f"(reuses install.sh's own sync step): re-run `install.sh`")
    if ahead:
        # See the comment above `mirror_only` for why these two shapes need
        # different repairs: `install.sh` alone clears a hand-edit (its copy
        # loop overwrites every manifest basename) but can never clear an
        # orphan (that loop only ever writes basenames, never removes one
        # the manifest doesn't list) — so an orphan's repair names a direct
        # `rm` of the mirror path(s), composed onto the `install.sh` step
        # (not replacing it) whenever both shapes are present, still one
        # copy-pasteable line.
        if mirror_only:
            rm_targets = " ".join(str(mirror / rel) for rel in mirror_only)
            repair_cmd = f"rm {rm_targets} && install.sh" if hand_edited else f"rm {rm_targets}"
        else:
            repair_cmd = "install.sh"
        warns.append(
            "hooks: mirror AHEAD OF / HAND-EDITED vs repo (or a match outside the window "
            "searched) — " + ", ".join(ahead[:8]) +
            (f" (+{len(ahead) - 8} more)" if len(ahead) > 8 else "") +
            f" — {mirror} has content not found among the most recent 25 commits examined "
            f"for each name (bounded, local-only search — no fetch, no rename-following); "
            f"that is NOT proof no commit anywhere in the repo's history has this content — a "
            f"match just outside that window, a shallow clone, or a body from before a rename "
            f"of the hooks directory would all look identical to a genuine hand-edit. Do not "
            f"promote {mirror}'s copy into the repo on this verdict alone — confirm by hand "
            f"first (e.g. a deeper `git log` on the real repo, or checking for a shallow "
            f"clone), since a mistaken promote can reintroduce stale content backwards. " +
            (f"{len(mirror_only)} of these — {', '.join(mirror_only[:8])}"
             f"{f' (+{len(mirror_only) - 8} more)' if len(mirror_only) > 8 else ''} — have no "
             f"counterpart in the repo at all, so `install.sh` alone can never clear them (its "
             f"copy loop only ever writes the manifest's own basenames, never removing one the "
             f"manifest doesn't list) — this reprints forever if that is the only repair tried. "
             if mirror_only else "") +
            f"If unsure, the safer default is to discard the mirror copy instead: `{repair_cmd}`")
    return warns


# ── T-608: which commit the installed copy came from ─────────────────────────

def _install_origin_read():
    """`$PRDT_HOME/install-origin` (install.sh §7) as a dict, or None when absent or not
    UTF-8 text (an unreadable record is no record — T-921 QA G2)."""
    try:
        text = (prdt_home() / "install-origin").read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    rec = {}
    for line in text.splitlines():
        k, eq, v = line.partition("=")
        if eq:
            rec[k.strip()] = v.strip()
    return rec


def _install_origin_judge():
    """(state, line-args) — state in unrecorded · none · dirty · dirty_ahead · behind · clean. One reading
    shared by the roster check (warnings) and the clean line, so the two cannot disagree."""
    rec = _install_origin_read()
    if rec is None or not rec.get("commit"):  # `commit=` empty is no record (T-921 QA G3)
        cmd = _statusline_install_cmd()
        return "unrecorded", {"cmd": f": `{cmd}`" if cmd else ""}
    commit = rec["commit"]
    if commit == "none":
        return "none", {"repo": prdt_repo_from_env() or "?"}
    short, tag = commit[:8], (f" ({rec['tag']})" if rec.get("tag") else "")
    if rec.get("dirty") == "true":
        # T-1731: dirty on a build past its tag names the distance too; 0 · no key · no tag → plain dirty
        d_ahead = (rec.get("ahead") or "").strip()
        if rec.get("tag") and d_ahead.isdigit() and int(d_ahead) > 0:
            return "dirty_ahead", {"commit": short, "n": rec.get("changed_files", "?"),
                                   "tag": rec["tag"], "ahead": d_ahead}
        return "dirty", {"commit": short, "n": rec.get("changed_files", "?")}
    head = None
    repo = prdt_repo_from_env()
    if repo:
        try:
            r = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True,
                               text=True, timeout=10)
            head = r.stdout.strip() if r.returncode == 0 else None
        except (OSError, subprocess.SubprocessError):
            head = None
    # T-1731: a build past its tag names the distance (`ahead=` from install.sh §7); 0 or no key → nothing
    ahead = (rec.get("ahead") or "").strip()
    since = (msg(load_messages(), "doctor.install.since", tag=rec["tag"], ahead=ahead)
             if rec.get("tag") and ahead.isdigit() and int(ahead) > 0 else "")
    if head and head != commit:
        return "behind", {"commit": short, "tag": tag, "head": head[:8], "since": since}
    return "clean", {"commit": short, "tag": tag, "since": since}


def install_origin_warnings():
    """Doctor roster check (FAMILY_DE): an installed copy with no commit behind it — a dirty
    tree, a non-git tree, no record — is a discipline↔execution mismatch: the tool that judges
    what the discipline enforces has no baseline for what is installed. `behind` is not (the
    mirror-drift checks own content); it is only the info line."""
    state, a = _install_origin_judge()
    if state in ("clean", "behind"):
        return []
    lines = ["doctor: " + msg(load_messages(), f"doctor.install.{state}", **a)]
    # a pre-T-608 install has no record: unknown, not a mismatch — printed, counted 0 (PO, T-608)
    return Advisory(lines) if state == "unrecorded" else lines


def install_origin_line():
    """The `doctor: install — …` line printed when the installed copy is clean or behind the repo
    (the other states print as ⚠ lines from the roster)."""
    state, a = _install_origin_judge()
    if state not in ("clean", "behind"):
        return None
    a.setdefault("tag", "")
    return msg(load_messages(), "doctor.line", line=msg(load_messages(), f"doctor.install.{state}", **a))


def install_build_version(version):
    """T-921: the version `prdt --version` may print — the RELEASES.md one, else the release
    tag install-origin recorded beside a commit. None = version unknown: no RELEASES.md and
    no recorded tag (unrecorded record, commit without tag) — T-941's fail-loud exit."""
    if version:
        return version
    state, _ = _install_origin_judge()
    if state == "unrecorded":
        return None
    return (_install_origin_read() or {}).get("tag") or None


def install_build_line(version):
    """T-921: the `prdt --version` line — the release version plus the build recorded in
    `$PRDT_HOME/install-origin` (tag · commit · dirty · none), read by the same judge doctor uses.
    `version` may be None (no RELEASES.md reachable): the recorded tag stands in, else `?`
    (main() exits version-unknown before that — see install_build_version)."""
    rec = _install_origin_read() or {}
    state, a = _install_origin_judge()
    if state == "behind":
        state = "clean"
    tag = (rec.get("tag") or "") if state != "unrecorded" else ""
    if state == "clean" and not tag:
        state = "untagged"
    # T-1731: `ahead` = commits from `tag` to the installed commit (install.sh §7). Above 0 the line says
    # so, so a build after a release tag is never read as that release; 0 or no key → the plain line.
    ahead = (rec.get("ahead") or "").strip()
    if state == "clean" and ahead.isdigit() and int(ahead) > 0:
        state = "ahead"
    if state == "dirty_ahead":  # the judge's args carry the raw tag
        tag = a["tag"]
    v = install_build_version(version) or "?"
    return msg(load_messages(), f"cli.version.{state}", version=v, tag=tag, commit=a.get("commit", ""),
               n=a.get("n", ""), ahead=ahead)
