# prdt CLI part `meta` (T-1585): meta (T-367) · meta split|relocate|bootstrap commands
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("meta")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── meta (T-367 · PRD §v1.2 CLI·GUI parity) ──────────────────────────────────
# History read / remote backup go through the CORE API only — the CLI owns no
# git logic here. Bridge: node <PRDT_REPO>/packages/core/dist/bin/meta-cli.cjs
# (same scanMetaHistory / addMetaRemote the GUI's electron main imports), one
# JSON object per call. `prdt meta log` and the GUI Version History meta track
# therefore render the identical timeline by construction.

def _meta_bridge():
    """(node, bridge_path) or an error string when the bridge is unusable."""
    repo = None
    env = Path.home() / ".prdt" / "prdt.env"
    if env.is_file():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith("PRDT_REPO="):
                repo = line.split("=", 1)[1].strip()
    if not repo or not Path(repo).is_dir():
        return "PRDT_REPO를 찾을 수 없어요 — ~/.prdt/prdt.env 확인 (재설치: packages/core/scripts/install.sh)"
    node = shutil.which("node")
    if not node:
        return "node가 필요해요 — meta 명령은 core API(meta-cli 브리지)를 호출해요"
    # PRDT_REPO = <repo>/packages/core (install.sh's $ROOT)
    bridge = Path(repo) / "dist" / "bin" / "meta-cli.cjs"
    if not bridge.is_file():
        return f"core 브리지가 빌드돼 있지 않아요 — cd {repo} && pnpm build"
    return (node, str(bridge))


def _meta_call(root, *bridge_args):
    pair = _meta_bridge()
    if isinstance(pair, str):
        sys.exit(f"prdt meta: {pair}")
    node, bridge = pair
    try:
        p = subprocess.run([node, bridge, bridge_args[0], str(root), *bridge_args[1:]],
                           capture_output=True, text=True, timeout=30)
        return json.loads(p.stdout)
    except Exception as e:
        sys.exit(f"prdt meta: 브리지 호출 실패 — {e}")


def git_toplevel(start=None):
    """The code repo's top-level dir (`git rev-parse --show-toplevel`), or None.
    bootstrap runs on a machine where `.prdt/` does not exist yet — it cannot use
    require_root (which keys off .prdt/po-state.json), so it keys off the git repo."""
    try:
        r = subprocess.run(["git", "rev-parse", "--show-toplevel"],
                           cwd=str(start or os.getcwd()), capture_output=True, text=True, timeout=10)
        if r.returncode == 0 and r.stdout.strip():
            return Path(r.stdout.strip())
    except Exception:
        pass
    return None


def resolve_bootstrap_root(args):
    """projectRoot (= meta root) for `prdt meta bootstrap` — RE-ANCHOR (T-378,
    PRD §v1.3 T-374 정합). A fresh machine has no `.prdt/`, so we can't use
    find_project_root; we derive projectRoot from the code clone:

      1. explicit `--project-root <dir>` always wins.
      2. run from inside the code clone: `git_toplevel()` returns the code root.
         Under the split-clone convention the code was cloned into
         `<projectRoot>/code`, so projectRoot = its PARENT — NOT the code root
         itself, else meta.git would land wrongly at `code/.prdt/meta.git`. A
         standalone clone (dir name != `code`) is legacy: projectRoot = code root.
      3. run from projectRoot itself with the clone beside it (`<cwd>/code/.git`):
         projectRoot = cwd.

    Returns a Path or None (caller emits the usage error)."""
    explicit = getattr(args, "project_root", None)
    if explicit:
        return Path(explicit).resolve()
    ct = git_toplevel()
    if ct is not None:
        return ct.parent if ct.name == CODE_DIR_DEFAULT else ct
    cwd = Path(os.getcwd()).resolve()
    if (cwd / CODE_DIR_DEFAULT / ".git").exists():
        return cwd
    return None


def cmd_meta(args):
    if args.action == "bootstrap":
        # T-374 ② / T-378 재앵커: 타기기 부트스트랩 — .prdt가 아직 없으므로
        # require_root 대신 코드 클론에서 projectRoot(메타 루트)를 역산한다.
        # code/로 클론된 경우 projectRoot = code top-level의 부모 (meta.git이
        # code/.prdt/meta.git에 잘못 생기지 않도록).
        root = resolve_bootstrap_root(args)
        if not root:
            sys.exit("prdt meta bootstrap: 코드 repo를 찾지 못했어요 — split 코드 repo를 "
                     "clone 한 code/ 안(또는 그 부모 projectRoot)에서 실행하거나 "
                     "--project-root <dir> 로 지정하세요.")
        cmd_meta_bootstrap(root, args)
        return
    root = require_root()
    if args.action == "split":
        cmd_meta_split(root, args)
    elif args.action == "relocate":
        cmd_meta_relocate(root, args)
    elif args.action == "log":
        res = _meta_call(root, "log", str(max(1, args.limit)))
        if res.get("error"):
            sys.exit(f"prdt meta log: {res['error']}")
        if not res.get("exists"):
            print("메타 분리가 아직 적용되지 않은 프로젝트예요 (.prdt/meta.git 없음)")
            return
        entries = res.get("entries") or []
        if not entries:
            print("(no meta history)")
            return
        for e in entries:
            date = str(e.get("authorDate") or "")[:10]
            print(f"{date}  {str(e.get('sha') or '')[:7]}  {e.get('subject') or ''}")
    elif args.action == "remote":
        rest = args.rest or []
        if rest[:1] == ["add"]:
            if len(rest) != 3:
                sys.exit("usage: prdt meta remote add <name> <url>")
            _, name, url = rest
            why = _meta_remote_url_problem(url)
            if why:  # same check the trust gate applies on read — never write what it would refuse
                sys.exit(f"prdt meta: remote 설정 실패 — {url} is {why}; prdt would refuse the whole meta repo afterwards")
            res = _meta_call(root, "remote-add", name, url)
            if not res.get("ok"):
                sys.exit(f"prdt meta: remote 설정 실패 — {res.get('error') or '?'}")
            if name == "backup":
                print(f"메타 백업 원격 '{name}' 설정 완료 — stage 경계와 하루 1회 자동 push (force 없음).")
            else:
                print(f"메타 백업 원격 '{name}' 설정 완료 — 자동 push 대상은 .prdt/config.json meta.backup_remote "
                      f"(기본 'backup'); 이 이름을 자동 백업으로 쓰려면 그 값을 '{name}' 으로.")
            print(f"지금 바로 push: prdt meta push {name}")
        elif not rest:
            res = _meta_call(root, "remote-list")
            if res.get("error"):
                sys.exit(f"prdt meta remote: {res['error']}")
            if not res.get("exists"):
                print("메타 분리가 아직 적용되지 않은 프로젝트예요 (.prdt/meta.git 없음)")
                return
            remotes = res.get("remotes") or []
            if not remotes:
                print("(no meta remotes) — 추가: prdt meta remote add <name> <url>")
                return
            for r in remotes:
                print(f"{r.get('name')}\t{r.get('url')}")
            auto = _meta_backup_remote_name(root)
            st = _meta_backup_state(root)
            last = f"마지막 자동 push {str(st.get('last_push_at'))[:16]}Z" if st.get("last_push_at") else "자동 push 기록 없음"
            print(f"(자동 백업 대상: '{auto}' — stage 경계 + 하루 1회 · {last} · 지금 바로: prdt meta push [<name>])")
        else:
            sys.exit("usage: prdt meta remote [add <name> <url>]")
    elif args.action == "push":
        # T-374 ①: 명시적 사용자 호출 push — beat/hook 자동 경로에는 절대 없음.
        rest = args.rest or []
        if len(rest) > 1:
            sys.exit("usage: prdt meta push [<name>]  (기본 원격 이름: backup)")
        name = rest[0] if rest else "backup"
        res = _meta_call(root, "push", name)
        if not res.get("ok"):
            sys.exit(f"prdt meta push: 실패 — {res.get('error') or '?'}")
        print(f"메타 백업 push 완료 — '{name}' 원격에 '{res.get('branch')}' 브랜치 반영 (force 없음).")
        print("타기기에서 이어받기: prdt meta bootstrap <이 원격 url> [<name>]")


def cmd_meta_split(root, args):
    """T-366 existing-project migration (PRD 경계 결정 4) — plan → CONFIRM → run.

    git 로직은 전부 core(meta-migrate.ts) — 이 CLI는 계획을 보여주고 사용자
    확인을 받은 뒤 실행만 시킨다. 확인 경계 근거는 meta-migrate.ts 모듈 헤더:
    추적 제거 커밋은 파괴가 아니지만 origin에 반영될 코드 repo 변경이므로,
    명시적 사용자 확인(y/N 또는 --yes) 뒤에만 실행. push는 어디서도 안 한다."""
    plan = _meta_call(root, "migrate-plan")
    status = plan.get("status")
    if status == "already-split":
        print("이미 분리된 프로젝트예요 — 할 일이 없습니다 (no-op).")
        print("메타 히스토리 확인: prdt meta log")
        return
    if status == "no-git":
        sys.exit("prdt meta split: git repo(.git)가 없는 프로젝트는 지원하지 않아요 (PRD v1.2 Non-goals)")
    if status == "staged-changes":
        sys.exit("prdt meta split: 코드 repo에 staged 변경이 있어요 — 마이그레이션 커밋에 "
                 "휩쓸리지 않도록 먼저 커밋하거나 unstage 한 뒤 다시 실행하세요 (git status 확인)")
    if status != "eligible":
        sys.exit(f"prdt meta split: 실행 불가 — {plan.get('error') or status}")

    n = len(plan.get("trackedMetaFiles") or [])
    resuming = plan.get("resuming")
    print("메타 분리 마이그레이션 계획" + (" (중단됐던 마이그레이션 재개)" if resuming else ""))
    print(f"  · 코드 repo 추적 제거 대상: 메타 파일 {n}개 (git rm --cached — 파일 자체는 그대로)")
    print("  · 메타 스냅샷을 .prdt/meta.git 에 최초 커밋 (코드 .gitignore 관리 블록 없음 — PRD v1.3 설계 결정 2)")
    print("  · 코드 repo에 '추적 제거' 커밋 1건 생성 — 다음 push 때 origin에 반영됩니다")
    print("  · 히스토리 rewrite·force-push 없음 (과거 커밋의 메타는 그대로 남음 — PRD 경계 결정 4(a))")
    if not args.yes:
        try:
            ans = input("진행할까요? [y/N] ").strip()
        except EOFError:
            ans = "n"
        if not ans.lower().startswith("y"):
            sys.exit("중단했어요 — 준비되면 다시 실행하세요.")
    res = _meta_call(root, "migrate-run")
    if not res.get("ok"):
        detail = res.get("error") or res.get("refusal") or "?"
        sys.exit(f"prdt meta split: 실패 — {detail}")
    print(f"완료 — 코드 repo 잔여 메타 {res.get('codeTrackedMetaCount')}건 · "
          f"메타 repo 추적 {res.get('metaTrackedCount')}건 (양쪽 git ls-files 검증 통과)")
    print("확인: prdt meta log · 타기기 백업: prdt meta remote add <name> <url> → prdt meta push <name>")


def cmd_meta_relocate(root, args):
    """T-378 2차 마이그레이션 (PRD §v1.3 §기존 분리 완료 repo 7개) — 논리 분리된
    repo를 물리 분리로 재배치. plan → CONFIRM → run.

    git 로직은 전부 core(meta-migrate.ts runPhysicalMigration) — 이 CLI는 계획을
    보여주고 확인을 받은 뒤 실행만 시킨다. 코드 `.git` + 코드 파일이 함께 `code/`로
    내려가므로 히스토리·추적 경로는 불변(rename 커밋 없음). push·history rewrite 없음."""
    plan = _meta_call(root, "relocate-plan")
    status = plan.get("status")
    code_dir = plan.get("codeDir") or "code"
    if status == "already-migrated":
        print(f"이미 물리 분리된 프로젝트예요 — 할 일이 없습니다 (코드가 {code_dir}/ 안, no-op).")
        return
    if status == "no-git":
        sys.exit("prdt meta relocate: 코드 repo(.git)가 없어요 — split 코드 repo에서 실행하세요.")
    if status == "meta-repo-missing":
        sys.exit("prdt meta relocate: 아직 논리 분리(.prdt/meta.git)가 안 된 프로젝트예요 — "
                 "먼저 prdt meta split 을 실행하세요.")
    if status == "unknown-git-shape":
        sys.exit("prdt meta relocate: 알 수 없는 .git 형태예요 (정상 디렉터리도 linked "
                 "worktree도 아님 — submodule 등) — 안전을 위해 중단했어요.")
    if status == "code-dir-occupied":
        sys.exit(f"prdt meta relocate: '{code_dir}/'가 이미 있고 비어있지 않아요 — 다른 위치로 "
                 "치우거나 --project-root 상황을 확인한 뒤 다시 실행하세요.")
    if status == "stranded-suspected":
        warn = (plan.get("warnings") or ["이전 마이그레이션 롤백이 불완전했을 수 있어요."])[0]
        sys.exit(f"prdt meta relocate: 좌초 의심 — {warn}")
    if status != "eligible":
        sys.exit(f"prdt meta relocate: 실행 불가 — {plan.get('error') or status}")

    entries = plan.get("entriesToMove") or []
    shape = plan.get("gitShape")
    print("물리 분리(2차 마이그레이션) 계획")
    print(f"  · 코드 {len(entries)}개 최상위 항목 + 코드 .git 을 '{code_dir}/' 아래로 이동")
    print(f"  · .git 형태: {shape}" + (" (linked worktree — gitdir 포인터 재연결)"
                                       if shape == "linked-worktree" else ""))
    print("  · 코드 히스토리·추적 경로 불변 (rename 커밋 없음) · push·history rewrite 없음")
    print("  · 코드 .gitignore 관리 블록 제거 · 메타 info/exclude 에 code/ 추가 · code.dir 기록")
    if not args.yes:
        try:
            ans = input("진행할까요? [y/N] ").strip()
        except EOFError:
            ans = "n"
        if not ans.lower().startswith("y"):
            sys.exit("중단했어요 — 준비되면 다시 실행하세요.")
    res = _meta_call(root, "relocate-run")
    if not res.get("ok"):
        stranded = res.get("strandedEntries") or []
        if stranded:
            # 복합 실패: 이동 실패 + 롤백 undo 실패로 반쪽 상태가 남음 — 절대 성공처럼
            # 감추지 않고, 좌초 항목(원경로→현위치)을 그대로 노출한다 (T-378 QA).
            print("prdt meta relocate: 실패 — 이동 실패 + 롤백도 불완전 (PARTIAL, 수동 복구 필요)")
            print(f"  좌초 항목 {len(stranded)}개 (원경로 → 현위치):")
            for s in stranded:
                print(f"    {s}")
            print(f"  원인: {res.get('error') or '?'}")
            print(f"  복구: 위 항목을 원경로로 되돌린 뒤 '{code_dir}/'를 정리하고 다시 실행하세요.")
            sys.exit(1)
        detail = res.get("error") or res.get("refusal") or "?"
        sys.exit(f"prdt meta relocate: 실패 — {detail}")
    print(f"완료 — 코드 {res.get('movedCount')}개 항목을 '{code_dir}/'로 이동, 양쪽 검증 통과.")
    for w in (res.get("warnings") or []):
        print(f"  주의: {w}")
    print(f"확인: cd {code_dir} && git ls-files | head · prdt meta log · git status (메타는 code/ 미노출)")


def cmd_meta_bootstrap(root, args):
    """T-374 ② 타기기 부트스트랩 — 주 기기가 push한 backup 원격 히스토리로 meta.git을
    복원하고, split pull로 삭제된 메타 파일을 워킹트리에 체크아웃한다.

    git 로직은 전부 core(meta-git.ts bootstrapMetaRepo) — 이 CLI는 인자를 넘기고
    결과를 안내만 한다. pull을 아직 안 한 기기(로컬 메타 파일 존재)에서도 안전:
    원격 히스토리와 다른 로컬 파일은 덮어쓰지 않고 충돌로 보고한다. force 없음."""
    rest = args.rest or []
    if not (1 <= len(rest) <= 2):
        sys.exit("usage: prdt meta bootstrap <backup-url> [<name>]  (기본 원격 이름: backup)")
    url = rest[0]
    name = rest[1] if len(rest) == 2 else "backup"
    res = _meta_call(root, "bootstrap", url, name)
    refusal = res.get("refusal")
    if refusal == "meta-repo-exists":
        sys.exit("prdt meta bootstrap: 이 기기엔 이미 meta.git이 있어요 — 부트스트랩은 로컬 메타 "
                 "히스토리를 덮어쓰지 않습니다. 원격을 이어붙이려면 prdt meta remote add "
                 "<name> <url> 후 수동 pull 하세요.")
    if refusal == "no-git":
        sys.exit("prdt meta bootstrap: git repo(.git)가 없는 위치예요 — split 코드 repo에서 실행하세요.")
    if refusal in ("fetch-failed", "no-remote-history"):
        sys.exit(f"prdt meta bootstrap: 백업 원격에서 히스토리를 가져오지 못했어요 "
                 f"({refusal}) — url 확인 후 다시 시도하세요. {res.get('error') or ''}".rstrip())
    if not res.get("ok"):
        # meta.git은 복원됐지만 로컬 파일이 원격 히스토리와 충돌 — 덮어쓰지 않고 안내.
        conflicts = res.get("conflicts") or []
        sd = res.get("stateDir") or ".prdt"
        print(f"주의 — meta.git은 backup 원격 히스토리로 복원했지만, 워킹트리의 메타 파일 "
              f"{len(conflicts)}개가 원격과 달라서 그대로 뒀어요 (덮어쓰지 않음):")
        for f in conflicts[:20]:
            print(f"    {f}")
        if len(conflicts) > 20:
            print(f"    … 외 {len(conflicts) - 20}개")
        print("  해소 방법:")
        print(f"   · 원격 버전을 취하려면: git --git-dir {sd}/meta.git checkout -- <path>")
        print("   · 로컬 버전을 유지하려면: 그대로 두고 다음 beat에서 메타로 커밋됩니다")
        print(f"   상태 확인: git --git-dir {sd}/meta.git status")
        sys.exit(1)
    print(f"메타 부트스트랩 완료 — backup 원격 '{name}'의 '{res.get('branch')}' 히스토리로 "
          f"meta.git 복원 (추적 {res.get('metaTrackedCount')}건 · "
          f"워킹트리 복원 {res.get('restoredCount')}건).")
    print("확인: prdt meta log")
