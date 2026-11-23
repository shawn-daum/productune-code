# prdt CLI part `update` (T-1585): `prdt update` — pull + reinstall (T-749b · T-1617)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("update")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def _resolve_prdt_repo():
    """PRDT_REPO from ~/.prdt/prdt.env, or exit — shared by `cmd_update` and the
    T-749b pull+install helper below."""
    repo = None
    env = Path.home() / ".prdt" / "prdt.env"
    if env.is_file():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith("PRDT_REPO="):
                repo = line.split("=", 1)[1].strip()
    if not repo or not Path(repo).is_dir():
        sys.exit("prdt update: PRDT_REPO를 찾을 수 없어요 — ~/.prdt/prdt.env 확인 (재설치: packages/core/scripts/install.sh)")
    return repo


def _run_pull_install(repo, *, pull=True, target_sha=None):
    """Re-run `<repo>/scripts/install.sh` — the mechanics `cmd_update` needs once
    its choice is "update" (the run-time nudge that also called this is gone,
    T-1614). T-749b: pulled out of `cmd_update`
    so the nudge never calls `cmd_update(None)` again after already asking —
    that re-entry re-ran the whole version check and rendered the box +
    question a SECOND time (QA grill finding #1). Exits the process on any
    failure (dirty tree / non-fast-forward pull / install.sh failure) — the
    same fatal-on-failure contract `cmd_update` always had.

    T-749c (QA sandbox repro, round 3): a plain `git pull --ff-only` follows
    `@{upstream}`, which can be configured to a DIFFERENT branch than the one
    `remote_ahead`/`releases_pending_between` actually read the shown
    version/notes from (e.g. a local `dev` whose upstream is `origin/main`) —
    silently installing a version whose notes were never shown, or (on the
    "up to date" verdict, where `origin/<branch>` is equal but `@{upstream}`
    is still ahead) installing something right after printing "최신".
    `pull=False` (the up-to-date branch: mirror-refresh only, per the contract
    in `packages/gui/electron/ipc/settings.ts` + both READMEs) skips the pull
    entirely — there is nothing to pull, so nothing to mismatch. `pull=True`
    requires `target_sha`, the exact commit `_remote_target_sha` captured at
    the SAME moment the shown version/notes were read (`origin/<branch>`,
    never `@{upstream}`); it fetches that branch and ff-only-merges to THAT
    sha specifically, then refuses to install if HEAD doesn't land exactly
    there — never whatever `origin/<branch>` (or `@{upstream}`) has moved to
    since."""
    repo = str(repo)
    dirty = [l for l in _git_repo(repo, "status", "--porcelain").stdout.splitlines()
             if l and not l.startswith("??")]
    if dirty:
        sys.exit(f"prdt update: repo에 커밋 안 된 변경이 있어 중단 — 정리 후 재시도: git -C {repo} status")
    if pull:
        if not target_sha:
            sys.exit("prdt update: 보여준 버전의 커밋을 다시 확인하지 못해 중단 — 재시도하세요")
        branch = _git_repo(repo, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if not branch or branch == "HEAD":
            sys.exit("prdt update: 현재 브랜치를 확인할 수 없어 중단")
        f = _git_repo(repo, "fetch", "origin", branch)
        if f.returncode:
            tail = (f.stderr or f.stdout).strip().splitlines()[-1:] or ["?"]
            sys.exit(f"prdt update: fetch 실패({tail[0]}) — repo에서 수동 해결 후 재시도")
        p = _git_repo(repo, "merge", "--ff-only", target_sha)
        if p.returncode:
            tail = (p.stderr or p.stdout).strip().splitlines()[-1:] or ["?"]
            sys.exit(f"prdt update: pull 실패({tail[0]}) — repo에서 수동 해결 후 재시도")
        head = _git_repo(repo, "rev-parse", "HEAD").stdout.strip()
        if head != target_sha:
            sys.exit("prdt update: 안내한 버전과 받아온 커밋이 달라 설치를 건너뜀 — 다시 시도하세요")
    if subprocess.run(["bash", str(Path(repo) / "scripts" / "install.sh")]).returncode:
        sys.exit("prdt update: install 실패 — 위 출력 확인")
    _viewer_after_update()


def _viewer_after_update():
    """T-983: right after install.sh, build the viewer of the project this run
    is in (other projects build on their first PO session start). Runs the
    JUST-installed CLI — this process is the old code. Never fails the update:
    a failure is one line, and the next PO session start retries."""
    root = find_project_root()
    if not root:
        return
    cli = prdt_home() / "bin" / "prdt"
    argv = [str(cli)] if cli.is_file() and os.access(cli, os.X_OK) else [sys.executable, str(Path(__file__).resolve())]
    try:
        r = subprocess.run(argv + ["viewer", "--ensure", "--refresh"], cwd=str(root),
                           env={**os.environ, "PRDT_VIEWER_NO_INSTALL": "1"},
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=900)
    except (subprocess.TimeoutExpired, OSError) as e:
        print(f"prdt update: 뷰어를 만들지 못했어요 — {e}. 다음 PO 세션 시작에 다시 시도해요")
        return
    if r.returncode:
        first = next((l for l in (r.stderr or r.stdout or "").splitlines() if l.strip()), "원인 출력 없음")
        if VIEWER_INSTALL_CMD in first:
            return  # a dependency-install failure: install.sh §1c just said it (one line) — never twice
        print(f"prdt update: 뷰어를 만들지 못했어요 — {first.replace('prdt viewer: ', '', 1)}")


def _git_repo(repo, *a):
    return subprocess.run(["git", "-C", repo, *a], capture_output=True, text=True)


def _remote_git_timeout(timeout=None):
    """T-1100: the git network-call cap of the update-nudge readers (`remote_ahead`,
    `releases_pending_between`, `_remote_target_sha`). Default 2 s; an explicit
    argument wins; `PRDT_REMOTE_AHEAD_TIMEOUT_S` overrides the default (tests under load)."""
    if timeout is not None:
        return timeout
    try:
        v = float(os.environ.get("PRDT_REMOTE_AHEAD_TIMEOUT_S") or 2)
    except ValueError:
        return 2
    return v if v > 0 else 2


def _remote_target_sha(code_root, timeout=None):
    """Full SHA of `origin/<current-branch>` — the exact ref `remote_ahead` /
    `releases_pending_between` already read to compute
    the version + notes an update prompt shows. `_run_pull_install` pulls to
    exactly this sha (never `@{upstream}`, which can point somewhere else
    entirely — e.g. a `dev` branch whose upstream is set to `origin/main`) and
    refuses to install if the pull lands anywhere else. Plain local
    `rev-parse` (no fetch): the objects are already local by the time this is
    called: both `remote_ahead` and `releases_pending_between` already
    fetched `origin/<branch>`. Its first 7 characters are also the "new
    version" label of the no-release-notes prompt (T-749b). None on any failure —
    caller degrades the same way `ahead is None` does."""
    timeout = _remote_git_timeout(timeout)
    try:
        branch = subprocess.run(["git", "-C", str(code_root), "rev-parse", "--abbrev-ref", "HEAD"],
                                 capture_output=True, text=True, timeout=timeout).stdout.strip()
        if not branch or branch == "HEAD":
            return None
        r = subprocess.run(["git", "-C", str(code_root), "rev-parse", f"origin/{branch}"],
                            capture_output=True, text=True, timeout=timeout)
        sha = r.stdout.strip()
        return sha or None
    except (subprocess.TimeoutExpired, OSError):
        return None


def cmd_update(_args):
    """구 productune update 계승: repo pull --ff-only → install.sh 재실행.

    T-749: 설치된 버전 → 새 버전과 그 사이 RELEASES.md 노트를 먼저 보여준다.
    T-1624: 보여준 뒤 묻지 않고 바로 pull+install 한다 — 명령을 직접 친 것이
    곧 동의이고, update/skip 메뉴는 T-1614 에서 사라진 시작 시점 넛지의 것이었다.

    T-749b: 원격이 하나도 안 앞서 있으면 새 섹션이 있을 수 없으므로, "prdt update 는
    늘 install.sh 를 다시 돈다(미러/메뉴판 갱신)"는 구 계약(`packages/gui/electron/
    ipc/settings.ts` · 두 README)대로 install.sh 만 돌고 "최신" 한 줄을 찍는다.
    원격은 앞서 있는데 해당 RELEASES.md 섹션이 없으면(예: 아직 태그 전) 노트 자리에
    "릴리즈 노트 없음" 한 줄, "새 버전" 자리에 커밋 해시를 보이고 설치한다."""
    m = load_messages()
    if sys.stdin.isatty() and sys.stdout.isatty():
        # T-1281: a machine installed before the chat-language question existed is
        # asked once here (no-op once a valid `user-lang` is stored).
        try:
            ask_user_lang_once()
        except EOFError:
            print()
        except KeyboardInterrupt:
            print()
            print(msg(m, "update.cancelled"))
            return
    repo = _resolve_prdt_repo()
    code_root = git_toplevel(repo)
    if code_root is None:
        sys.exit("prdt update: repo 루트를 찾지 못했어요 — git 저장소인지 확인하세요.")
    installed, _ = releases_local(code_root)
    ahead = remote_ahead(code_root)
    if ahead is None:
        sys.exit(msg(m, "update.error.offline"))

    if not ahead:
        # T-749b: nothing on origin at all → the pre-T-749 mirror-refresh
        # contract (GUI settings / both READMEs point at `prdt update` always
        # re-running install.sh) — no prompt, since there is nothing to choose.
        # T-749c: install.sh ONLY — `origin/<branch>` (what `ahead` is actually
        # about) is equal, but a plain `git pull --ff-only` follows
        # `@{upstream}`, which can be a DIFFERENT, still-ahead ref (QA sandbox
        # repro: local `dev` tracking `origin/main`) and would silently
        # install something right after this "최신" line prints.
        _run_pull_install(repo, pull=False)
        _clear_known_update_upto(installed)
        print(msg(m, "update.uptodate", version=installed or "?"))
        return

    new_version, sections = releases_pending_between(code_root, installed)
    # T-749c: captured NOW, same moment the version/notes above came from
    # (`origin/<branch>`) — `_run_pull_install` pulls to exactly this sha,
    # never `@{upstream}`.
    target_sha = _remote_target_sha(code_root)
    if not new_version or not _newer_version(new_version, installed):
        # T-749b: origin IS ahead, but no RELEASES.md section qualifies as a
        # newer version — install anyway, with a "no release notes" line and the
        # remote's short SHA standing in for the version number.
        new_version = target_sha[:7] if target_sha else "?"
        sections = []

    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        # T-785 F4 (2차 발견 — grep sweep, code review 대상은 아니었음): 이 분기는
        # `_render_update_notes`를 거치지 않고 REMOTE
        # RELEASES.md 헤더에서 뽑은 `new_version`을 직접 찍는다 — 같은 제어 문자
        # 통과 결함이 여기도 있었다.
        print(msg(m, "update.noninteractive", installed=installed or "?", new=_strip_control_chars(new_version)))
        return

    if not target_sha:
        sys.exit(msg(m, "update.error.offline"))

    # T-1624: the explicit command installs — the update/skip menu belonged to the
    # removed start-time nudge (T-1614); its skip stamp (last_check/known_update)
    # had no other writer, so the whole path goes.
    _render_update_notes(m, installed or "?", new_version, sections)
    _run_pull_install(repo, target_sha=target_sha)
    _clear_known_update_upto(releases_local(code_root)[0])
    # T-785 F4: same REMOTE-derived `new_version` printed again here, unstripped
    # in the original fix — stripped now too, same reason as the box above.
    print(msg(m, "update.done", old=installed or "?", new=_strip_control_chars(new_version)))
    # T-1617 (design table ③ T, like codex): result + restart hint, then back to
    # the shell — nothing re-runs; open Claude Code sessions keep the old rules
    # beside the new hooks until restarted.
    print(msg(m, "update.restart-hint"))


def _update_state_modify(change):
    """T-1617: one read-modify-write of the update cache from `prdt update`.
    Takes the check lock only when it is free — a running background check holds
    it across network steps, and the interactive command never waits on that; a
    busy or unusable lock writes unlocked (last write wins, as before T-1617)."""
    lock = _update_check_lock_try()
    try:
        st = _read_update_state()
        change(st)
        _write_update_state(st)
    finally:
        if lock is not None and lock is not _UPDATE_CHECK_UNLOCKED:
            lock.close()


def _clear_known_update_upto(installed):
    """T-1617: drop the cached `known_update` once the installed version is not
    below it (a version still above `installed` stays). No cache write when there
    is nothing to drop."""
    if "known_update" not in _read_update_state():
        return

    def _drop(st):
        k = st.get("known_update")
        new = k.get("new") if isinstance(k, dict) else None
        if not (isinstance(new, str) and installed and _newer_version(new, installed)):
            st.pop("known_update", None)
    _update_state_modify(_drop)
