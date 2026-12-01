# prdt CLI part `test_cloud` (T-1585): `prdt test cloud` (T-1126) and `prdt test`.
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("test_cloud")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── prdt test cloud (T-1126) ────────────────────────────────────────────────
# A track commit's core suite runs in Claude Code cloud sessions — one per shard,
# in parallel, so each runner ends well inside the cloud agent's 40-min
# background-command limit; the mac-only files run here at the same time; one
# merged verdict comes back as JSON. The
# result route is contracts §Git carve-out (2) + contracts/git.md "Cloud
# test-result push": the runner script (CLOUD_RUNNER_PATH) is the only pusher;
# this side checks before (cloud_precheck), reads the one result ref, checks
# after (cloud_postcheck), then deletes that ref by its recorded name.
import time  # noqa: E402 — only `prdt test cloud` polls

CLOUD_RUNNER_PATH = "packages/core/scripts/prdt-cloud-test.sh"
CLOUD_CONDENSE_PATH = "packages/core/scripts/prdt-cloud-condense.mjs"
CLOUD_SETUP_PATH = ".claude/cloud-setup.sh"
CLOUD_TEST_ROOT = "packages/core"
CLOUD_TEST_DIR = "packages/core/test/"
# A test file is mac-only when it drives a macOS-only binary (spike: the 64
# mac-only failures were `plutil`, 2 files). Derived from the file, never listed.
CLOUD_MAC_ONLY_RE = re.compile(rb"\bplutil\b")
CLOUD_SESSION_RE = re.compile(r"^[A-Za-z0-9._-]+$")
CLOUD_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
CLOUD_FILE_RE = re.compile(r"^[A-Za-z0-9._][A-Za-z0-9._/-]*$")
CLOUD_SESSION_URL_RE = re.compile(r"claude\.ai/code/((?:session|cse)_[A-Za-z0-9]+)")
CLOUD_CREATE_EXIT_MARK = "PRDT_CLOUD_CREATE_EXIT="
CLOUD_NOTICE_RE = re.compile(r"uncommitted|untracked|not (?:be )?included|exclud", re.I)
CLOUD_GLOB_SPECIAL = "*?+[!"


class CloudCheckError(Exception):
    """GitHub unreachable or unreadable — every check that needs it fails closed."""


def _cloud_die(text, code=1):
    print(f"prdt test cloud: {text}", file=sys.stderr)
    sys.exit(code)


def _cloud_literal_prefix(pat):
    """The literal head of a GitHub branch glob, minus a char that a following
    `?`/`+` makes optional or repeatable."""
    i = 0
    while i < len(pat) and pat[i] not in CLOUD_GLOB_SPECIAL:
        i += 1
    lit = pat[:i]
    if i < len(pat) and pat[i] in "?+" and lit:
        lit = lit[:-1]
    return lit, pat[i:]


def cloud_branch_pattern_may_match_ci(pat):
    """True unless the pattern's literal head already leaves the `ci/` namespace
    — conservative: any wildcard that could reach `ci/…` counts as a match."""
    lit, _rest = _cloud_literal_prefix(pat)
    if len(lit) >= 3:
        return lit[:3] == "ci/"
    return "ci/".startswith(lit)


def cloud_branch_pattern_covers_ci(pat):
    """True only for a pattern that matches every `ci/…` ref: a literal head that
    is a prefix of `ci/` followed by exactly `**` (`ci/**`, `c**`, `**`)."""
    lit, rest = _cloud_literal_prefix(pat)
    return rest == "**" and "ci/".startswith(lit) and len(lit) == len(pat) - 2


def cloud_workflow_violations(text, label):
    """contracts/git.md carve-out (2) precondition, one workflow file: no `on:`
    names `create` or `delete`; every `push` trigger's branch filter excludes
    `ci/**`; a `push` with no branch filter fails. Unreadable → a failing item."""
    try:
        import yaml
    except ImportError:
        return [f"{label}: PyYAML is not installed — the workflow triggers cannot be read"]
    try:
        docs = list(yaml.safe_load_all(text))
    except Exception as e:  # noqa: BLE001 — any parse failure fails closed
        return [f"{label}: unreadable YAML ({type(e).__name__})"]
    if len(docs) != 1 or not isinstance(docs[0], dict):
        return [f"{label}: not one YAML mapping"]
    doc = docs[0]
    on = doc["on"] if "on" in doc else doc.get(True)  # YAML 1.1 reads a bare `on` as true
    if isinstance(on, str):
        events = {on: None}
    elif isinstance(on, list) and on and all(isinstance(e, str) for e in on):
        events = {e: None for e in on}
    elif isinstance(on, dict) and all(isinstance(k, str) for k in on):
        events = on
    else:
        return [f"{label}: `on:` is missing or has an unreadable shape"]
    bad = [f"{label}: `on:` names `{ev}`" for ev in ("create", "delete") if ev in events]
    if "push" in events:
        cfg = events["push"]
        cfg = cfg if isinstance(cfg, dict) else {}

        def pats(v):
            if isinstance(v, str):
                return [v]
            if isinstance(v, list) and all(isinstance(p, str) for p in v):
                return v
            return None
        br, ign = cfg.get("branches"), cfg.get("branches-ignore")
        if br is None and ign is None:
            bad.append(f"{label}: a `push` trigger with no branch filter")
        elif br is not None and ign is not None:
            bad.append(f"{label}: `push` has both `branches` and `branches-ignore`")
        elif br is not None:
            ps = pats(br)
            if ps is None:
                bad.append(f"{label}: `push.branches` is unreadable")
            elif any(not p.startswith("!") and cloud_branch_pattern_may_match_ci(p) for p in ps):
                bad.append(f"{label}: `push.branches` can match ci/**")
        else:
            ps = pats(ign)
            if ps is None or any(p.startswith("!") for p in ps) \
                    or not any(cloud_branch_pattern_covers_ci(p) for p in ps):
                bad.append(f"{label}: `push.branches-ignore` does not exclude ci/**")
    return bad


def _cloud_gh(path, allow_404=False):
    """`gh api` GET → parsed JSON; None on a 404 when allowed; anything else that
    is not a 200 raises CloudCheckError (fail closed)."""
    gh = shutil.which("gh")
    if not gh:
        raise CloudCheckError("the GitHub CLI `gh` is not installed")
    try:
        r = subprocess.run([gh, "api", "-X", "GET", path], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise CloudCheckError(f"GitHub API {path}: {type(e).__name__}")
    if r.returncode != 0:
        if allow_404 and "HTTP 404" in r.stderr:
            return None
        first = (r.stderr.strip().splitlines() or ["no output"])[0][:200]
        raise CloudCheckError(f"GitHub API {path}: {first}")
    try:
        return json.loads(r.stdout or "null")
    except ValueError:
        raise CloudCheckError(f"GitHub API {path}: not JSON")


def cloud_github_repo(code):
    """owner/repo of the code repo's `origin`, or None when origin is not GitHub."""
    r = _tgit(["remote", "get-url", "origin"], code)
    m = re.search(r"github\.com[:/]([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+?)(?:\.git)?/?$", r.stdout.strip())
    return f"{m.group(1)}/{m.group(2)}" if r.returncode == 0 and m else None


def _cloud_state_dir(code):
    """Run records + the carve-out-off record live in the code repo's git dir
    (never part of a tree, never in the meta backup); `prdt doctor` reads them."""
    r = _tgit(["rev-parse", "--path-format=absolute", "--git-common-dir"], code)
    return Path(r.stdout.strip()) / "prdt-cloud"


def _cloud_off_record(code):
    rec = read_json(_cloud_state_dir(code) / "carve-out-off.json")
    return rec if isinstance(rec, dict) else None


def cloud_test_doctor_warnings(root, code=None):
    code = code if code is not None else code_root(root)   # T-1529: one product's code repo
    if not (Path(code) / ".git").exists():
        return []
    out = []
    off = _cloud_off_record(code)
    if off:
        out.append(f"cloud tests: carve-out (2) is off for this repo since {off.get('ts')} — "
                   f"{off.get('reason')}; only the user's explicit instruction clears it "
                   f"(`prdt test cloud --reenable`)")
    runs = _cloud_state_dir(code) / "runs"
    if runs.is_dir():
        for f in sorted(runs.glob("*.json")):
            rec = read_json(f)
            if isinstance(rec, dict) and rec.get("ref") and rec.get("state") not in ("deleted", "absent"):
                out.append(f"cloud tests: result ref {rec['ref']} (run {f.stem}) is not deleted yet — "
                           f"the next `prdt test cloud` deletes it by that name")
    return out


def cloud_precheck(code, sha, repo):
    """contracts/git.md carve-out (2) pre-run check, fail-closed. → failing items."""
    import base64
    bad = []
    off = _cloud_off_record(code)
    if off:
        bad.append(f"carve-out (2) is off for this repo since {off.get('ts')}: {off.get('reason')}")
    r = _tgit(["ls-tree", "--name-only", f"{sha}:.github/workflows"], code)
    if r.returncode == 0:
        for name in r.stdout.splitlines():
            if name.endswith((".yml", ".yaml")):
                t = _tgit(["show", f"{sha}:.github/workflows/{name}"], code)
                bad += cloud_workflow_violations(t.stdout, f"{sha[:8]}:.github/workflows/{name}")
    try:
        info = _cloud_gh(f"repos/{repo}")
        db = info.get("default_branch") if isinstance(info, dict) else None
        if not db:
            raise CloudCheckError(f"GitHub API repos/{repo}: no default branch")
        lst = _cloud_gh(f"repos/{repo}/contents/.github/workflows?ref={db}", allow_404=True) or []
        for ent in lst if isinstance(lst, list) else []:
            if ent.get("type") == "file" and str(ent.get("name", "")).endswith((".yml", ".yaml")):
                f = _cloud_gh(f"repos/{repo}/contents/{ent['path']}?ref={db}")
                text = base64.b64decode(f.get("content", "")).decode("utf-8", "replace")
                bad += cloud_workflow_violations(text, f"{db}:{ent['path']}")
        if not isinstance(lst, list):
            bad.append(f"{db}:.github/workflows is not a directory listing")
        hooks = _cloud_gh(f"repos/{repo}/hooks?per_page=100")
        if not isinstance(hooks, list) or hooks:
            bad.append(f"GitHub reports {len(hooks) if isinstance(hooks, list) else '?'} webhook(s)")
        envs = _cloud_gh(f"repos/{repo}/environments")
        if not isinstance(envs, dict) or envs.get("total_count") != 0:
            bad.append(f"GitHub reports {envs.get('total_count') if isinstance(envs, dict) else '?'} environment(s)")
        deps = _cloud_gh(f"repos/{repo}/deployments?per_page=100")
        if not isinstance(deps, list) or deps:
            bad.append(f"GitHub reports {len(deps) if isinstance(deps, list) else '?'} deployment(s)")
    except CloudCheckError as e:
        bad.append(f"GitHub unreachable or unreadable — {e}")
    tree = _tgit(["ls-tree", "-r", "--name-only", sha], code)
    if tree.returncode != 0:
        bad.append(f"could not list the tree of {sha[:8]}")
    for p in tree.stdout.splitlines():
        parts = p.split("/")
        if ".vercel" in parts[:-1] or parts[-1] in ("vercel.json", "netlify.toml"):
            bad.append(f"the code tree holds {p}")
    return bad


def cloud_postcheck(repo, commit):
    """contracts/git.md carve-out (2) post-read check → (counts, failing items)."""
    counts, bad = {}, []
    try:
        cr = _cloud_gh(f"repos/{repo}/commits/{commit}/check-runs")
        counts["check_runs"] = cr.get("total_count") if isinstance(cr, dict) else None
        st = _cloud_gh(f"repos/{repo}/commits/{commit}/statuses")
        counts["statuses"] = len(st) if isinstance(st, list) else None
        dp = _cloud_gh(f"repos/{repo}/deployments?sha={commit}")
        counts["deployments"] = len(dp) if isinstance(dp, list) else None
        wr = _cloud_gh(f"repos/{repo}/actions/runs?head_sha={commit}")
        counts["workflow_runs"] = wr.get("total_count") if isinstance(wr, dict) else None
    except CloudCheckError as e:
        bad.append(f"post-read check could not read GitHub — {e}")
    bad += [f"GitHub reports {v} {k.replace('_', ' ')} for the result commit"
            for k, v in counts.items() if v != 0]
    return counts, bad


def _cloud_mark_off(code, reason):
    d = _cloud_state_dir(code)
    d.mkdir(parents=True, exist_ok=True)
    state_write(d, d / "carve-out-off.json", json.dumps({"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                                         "reason": reason}) + "\n")   # T-1128: link-refusing


def _cloud_record(path, rec, **kw):
    rec.update(kw)
    path.parent.mkdir(parents=True, exist_ok=True)
    state_write(path.parent, path, json.dumps(rec, indent=1) + "\n")   # T-1128: O_EXCL temp + rename, link-refusing


def _cloud_ls_remote(code, ref):
    try:
        r = _tgit(["ls-remote", "--end-of-options", "origin", ref], code, timeout=60)
    except subprocess.TimeoutExpired:  # one slow poll is not the shard's end (round 2026-10-13)
        return None, "git ls-remote timed out after 60s"
    if r.returncode != 0:
        return None, f"git ls-remote failed: {(r.stderr.strip().splitlines() or [''])[0][:200]}"
    for line in r.stdout.splitlines():
        sha, _, name = line.partition("\t")
        if name == ref:
            return sha, None
    return "", None


CLOUD_REF_RE = re.compile(r"^refs/heads/ci/T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+/[A-Za-z0-9._-]+$")


def _cloud_delete_ref(code, ref):
    if not (isinstance(ref, str) and CLOUD_REF_RE.match(ref)):
        return False, f"not a ci/T-NNN ref: {str(ref)[:120]!r} — not deleted"
    r = _tgit(["push", "--delete", "--end-of-options", "origin", ref], code, timeout=120)
    return r.returncode == 0, (r.stderr.strip().splitlines() or [""])[-1][:200]


def _cloud_settle_and_delete(code, repo, rec_path, rec, ref, commit, seen_at):
    """Post-read check (after a short settle, so a triggered run has time to
    register), then the by-name delete. → (postcheck counts, failing items)."""
    wait = 20 - (time.time() - seen_at)
    if wait > 0:
        time.sleep(wait)
    counts, bad = cloud_postcheck(repo, commit)
    if bad:
        _cloud_mark_off(code, "; ".join(bad))
    ok, err = _cloud_delete_ref(code, ref)
    _cloud_record(rec_path, rec, postcheck=counts, postcheck_failed=bad,
                  state="deleted" if ok else "delete-failed", delete_error=None if ok else err)
    return counts, bad, ok, err


def _cloud_read_result(code, ref, commit):
    """Fetch the one result ref and read its result.json → dict (an error dict
    when the commit is not one parentless result.json commit)."""
    f = _tgit(["fetch", "--no-tags", "--no-write-fetch-head", "origin", ref], code, timeout=120)
    shape = _tgit(["cat-file", "-p", commit], code).stdout if f.returncode == 0 else ""
    entries = _tgit(["ls-tree", commit], code).stdout.splitlines() if shape else []
    if not shape or "\nparent " in shape or len(entries) != 1 or not entries[0].endswith("\tresult.json"):
        return {"status": "error", "reason": "the result ref is not one parentless result.json commit"}
    try:
        res = json.loads(_tgit(["show", f"{commit}:result.json"], code).stdout)
    except ValueError:
        return {"status": "error", "reason": "result.json is not JSON"}
    return res if isinstance(res, dict) else {"status": "error", "reason": "result.json is not an object"}


def _cloud_result_line(res):
    keys = ("status", "phase", "reason", "total", "passed", "failed", "files")
    return ", ".join(f"{k}={res[k]}" for k in keys if res.get(k) not in (None, ""))


def _cloud_clean_leftovers(code, repo):
    """A ref a killed run left behind: fetched and read, then deleted only by the
    name in its record."""
    runs = _cloud_state_dir(code) / "runs"
    notes = []
    for f in sorted(runs.glob("*.json")) if runs.is_dir() else []:
        rec = read_json(f)
        if not (isinstance(rec, dict) and rec.get("ref") and rec.get("state") not in ("deleted", "absent")):
            continue
        # T-1211: a record is data from inside .git — only a ci/T-NNN/<session> ref is ever
        # fetched or deleted; anything else is named and left alone
        if not (isinstance(rec["ref"], str) and CLOUD_REF_RE.match(rec["ref"])):
            notes.append(f"leftover {str(rec['ref'])[:120]!r} of run {f.stem}: not a ci/T-NNN ref — not deleted")
            continue
        sha, err = _cloud_ls_remote(code, rec["ref"])
        if err:
            notes.append(f"leftover {rec['ref']}: {err}")
        elif sha == "":
            _cloud_record(f, rec, state="absent")
        else:
            res = _cloud_read_result(code, rec["ref"], sha)
            _cloud_record(f, rec, state="read", commit=sha,
                          result={k: v for k, v in res.items() if k not in ("failures", "file_s")})
            _c, bad, ok, derr = _cloud_settle_and_delete(code, repo, f, rec, rec["ref"], sha, 0)
            notes.append(f"leftover {rec['ref']} of run {f.stem}: read ({_cloud_result_line(res)}); "
                         + ("deleted" if ok else f"delete failed ({derr})")
                         + (f"; post-read check: {'; '.join(bad)}" if bad else ""))
    return notes


def cloud_test_files(code, sha, only=None):
    """(cloud files, mac-only files) — paths relative to packages/core, read from
    the tested commit; `only` narrows to the given repo-relative paths."""
    r = _tgit(["ls-tree", "-r", "--name-only", sha, "--", CLOUD_TEST_DIR], code)
    allf = [p for p in r.stdout.splitlines() if p.endswith((".test.ts", ".test.tsx"))]
    if only:
        want = {p[len(CLOUD_TEST_ROOT) + 1:] if p.startswith(CLOUD_TEST_ROOT + "/") else p for p in only}
        allf = [p for p in allf if p[len(CLOUD_TEST_ROOT) + 1:] in want]
        missing = want - {p[len(CLOUD_TEST_ROOT) + 1:] for p in allf}
        if missing:
            _cloud_die(f"not a core test file at {sha[:8]}: {', '.join(sorted(missing))}", 2)
    cloud, mac = [], []
    for p in allf:
        blob = subprocess.run(["git", "show", f"{sha}:{p}"], cwd=str(code), env=_scrubbed_git_env(),
                              capture_output=True, timeout=60).stdout
        (mac if CLOUD_MAC_ONLY_RE.search(blob) else cloud).append(p[len(CLOUD_TEST_ROOT) + 1:])
    return cloud, mac


def cloud_test_sizes(code, sha):
    """{path relative to packages/core: bytes} of the tested commit's test files."""
    r = _tgit(["ls-tree", "-r", "-l", sha, "--", CLOUD_TEST_DIR], code)
    out = {}
    for line in r.stdout.splitlines():
        meta, _, path = line.partition("\t")
        parts = meta.split()
        if len(parts) == 4 and parts[3].isdigit():
            out[path[len(CLOUD_TEST_ROOT) + 1:]] = int(parts[3])
    return out


def cloud_shard_files(files, n, durations=None, sizes=None):
    """Split the cloud files into at most n shards of near-equal expected time
    (longest first onto the lightest shard). A file's weight is its last seen
    seconds; a file never timed weighs the mean of the timed ones, and with none
    timed every file weighs its byte size."""
    durations, sizes = durations or {}, sizes or {}
    timed = [durations[f] for f in files if isinstance(durations.get(f), (int, float)) and durations[f] >= 0]
    if timed:
        mean = sum(timed) / len(timed)
        w = {f: durations[f] if isinstance(durations.get(f), (int, float)) and durations[f] >= 0 else mean
             for f in files}
    else:
        w = {f: float(sizes.get(f, 1)) for f in files}
    n = max(1, min(int(n), len(files))) if files else 0
    bins = [[0.0, i, []] for i in range(n)]
    for f in sorted(files, key=lambda f: (-w[f], f)):
        b = min(bins, key=lambda b: (b[0], b[1]))
        b[0] += w[f]
        b[2].append(f)
    return [sorted(b[2]) for b in bins]


def _cloud_save_durations(state, halves):
    """Merge every half's per-file seconds into <state>/durations.json (the next
    run's shard weights)."""
    p = state / "durations.json"
    cur = read_json(p)
    cur = cur if isinstance(cur, dict) else {}
    for h in halves.values():
        for f, s in (h.get("file_s") or {}).items() if isinstance(h.get("file_s"), dict) else []:
            if isinstance(s, (int, float)) and CLOUD_FILE_RE.match(str(f)):
                cur[f] = s
    _cloud_record(p, cur)


def _cloud_condense(code, report, prefix, **meta):
    r = subprocess.run(["node", str(Path(code) / CLOUD_CONDENSE_PATH), str(report), prefix,
                        *[f"{k}={v}" for k, v in meta.items()]], capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"status": "error", "reason": "the local report could not be condensed"}


def _cloud_create_session(code, run_dir, description, timeout_s, tag="s1"):
    """`claude --cloud` creates a session only with a pty (spike): drive it in a
    tmux server on a private socket, read the session id off the screen, then
    stop that server by the pid it reports. → (session id, notices)."""
    tmux, claude = shutil.which("tmux"), shutil.which("claude")
    sock = f"prdt-cloud-{os.getpid()}-{int(time.time())}-{tag}"
    # claude 2.1.299 prints the session URL and exits at once (observed 2026-10-14):
    # the shell outlives it so the pane stays readable, and the exit marker ends the wait
    cmd = (f"CCR_FORCE_BUNDLE=1 {shlex.quote(claude)} --cloud {shlex.quote(description)}; "
           f"echo {CLOUD_CREATE_EXIT_MARK}$?; exec sleep {int(timeout_s) + 60}")
    r = subprocess.run([tmux, "-L", sock, "new-session", "-d", "-s", "prdt", "-x", "220", "-y", "50",
                        "-c", str(code), cmd], capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        return None, [f"tmux could not start: {r.stderr.strip()[:200]}"]
    pid = subprocess.run([tmux, "-L", sock, "display-message", "-p", "#{pid}"],
                         capture_output=True, text=True, timeout=30).stdout.strip()
    session, pane, seen = None, "", []
    try:
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            pane = subprocess.run([tmux, "-L", sock, "capture-pane", "-p", "-J", "-S", "-2000", "-t", "prdt"],
                                  capture_output=True, text=True, timeout=30).stdout
            for line in pane.splitlines():
                if CLOUD_NOTICE_RE.search(line) and line.strip() not in seen:
                    seen.append(line.strip())
            m = CLOUD_SESSION_URL_RE.search(pane)
            if m:
                session = m.group(1)
                break
            if CLOUD_CREATE_EXIT_MARK in pane or subprocess.run([tmux, "-L", sock, "has-session", "-t", "prdt"],
                              capture_output=True, timeout=30).returncode != 0:
                break
            time.sleep(2)
    finally:
        state_write(run_dir, run_dir / f"create-pane-{tag}.txt", pane)   # T-1128
        if pid.isdigit():
            with contextlib.suppress(OSError):
                os.kill(int(pid), 15)
    return session, seen


def _cloud_instruction(ticket, sha, session, runner_sha, files, excludes, shard=None):
    argv = ["bash", "/tmp/prdt-cloud-test.sh", "--ticket", ticket, "--sha", sha, "--session", session,
            "--runner-sha", runner_sha]
    if shard:
        argv += ["--shard", shard]
    for f in files:
        argv += ["--file", f]
    for e in excludes:
        argv += ["--exclude", e]
    command = (f"git show {runner_sha}:{CLOUD_RUNNER_PATH} > /tmp/prdt-cloud-test.sh && "
               + " ".join(shlex.quote(a) for a in argv))
    return ("prdt cloud test run. From the repository root, run the one shell command below exactly as "
            "written. Start it in the background and wait until it exits; never stop it early. It stops "
            "itself within 35 minutes (usually far sooner) and always pushes its result before it exits. "
            "While it runs, read its output every 2 to 3 minutes and repeat its new `PRDT_PHASE` lines "
            "here, so this page shows its progress. Run nothing else — no other git command, no retry, "
            "no file edit. When it exits, reply with its `PRDT_PHASE` lines you have not yet repeated (the "
            "`push-diag` and `log|` lines included), then its last output line.\n\n" + command)


def _cloud_run_shard(ctx, i, n, files):
    """One cloud shard end to end: create the session, send the run instruction,
    wait for its result ref, read it, post-read check, by-name delete.
    → {shard, session, result, timing, notices}."""
    code, tid, sha, runner_sha, args = ctx["code"], ctx["tid"], ctx["sha"], ctx["runner_sha"], ctx["args"]
    tag, shard = f"s{i}", f"{i}/{n}"
    out = {"shard": shard, "session": None, "files": files, "timing": {}, "notices": []}
    rec_path = ctx["state"] / "runs" / f"{ctx['run_id']}-{tag}.json"
    rec = {"run_id": ctx["run_id"], "ticket": tid, "sha": sha, "runner_sha": runner_sha, "shard": shard,
           "state": "creating"}
    _cloud_record(rec_path, rec)
    t0 = time.time()
    session, seen = _cloud_create_session(code, ctx["run_dir"], f"prdt cloud test {tid} {sha[:8]} {shard}",
                                          args.create_timeout, tag)
    out["notices"] += seen
    out["timing"]["create_s"] = round(time.time() - t0, 1)
    if not session or not CLOUD_SESSION_RE.match(session):
        _cloud_record(rec_path, rec, state="create-failed")
        out["result"] = {"status": "error", "reason": f"no cloud session id on the screen "
                                                      f"(see {ctx['run_dir'] / f'create-pane-{tag}.txt'})"}
        return out
    out["session"] = session
    ref = f"refs/heads/ci/{tid}/{session}"
    if _tgit(["check-ref-format", ref], code).returncode != 0:
        _cloud_record(rec_path, rec, state="create-failed", session=session)
        out["result"] = {"status": "error", "reason": f"{ref} fails git check-ref-format"}
        return out
    _cloud_record(rec_path, rec, state="instructed", session=session, ref=ref)
    instr = _cloud_instruction(tid, sha, session, runner_sha, files, [], shard)
    s = subprocess.run([shutil.which("claude"), "-p", "--cloud", session, instr], cwd=str(code),
                       capture_output=True, text=True, timeout=180)
    if s.returncode != 0:
        out["result"] = {"status": "error", "reason": f"could not send the run instruction (exit {s.returncode})"}
        return out
    t1 = time.time()
    deadline = t1 + args.timeout
    found, err = "", None
    while time.time() < deadline:
        found, err = _cloud_ls_remote(code, ref)
        if found:
            break
        time.sleep(15)
    out["timing"]["wait_s"] = round(time.time() - t1, 1)
    if not found:
        _cloud_record(rec_path, rec, state="timeout")
        out["result"] = {"status": "error", "reason": f"no result ref after {args.timeout}s" + (f" ({err})" if err else "")}
        return out
    seen_at = time.time()
    out["timing"]["result_at_s"] = round(seen_at - ctx["t_start"], 1)
    _cloud_record(rec_path, rec, state="pushed", commit=found)
    res = _cloud_read_result(code, ref, found)
    _cloud_record(rec_path, rec, state="read")
    counts, pbad, ok, derr = _cloud_settle_and_delete(code, ctx["repo"], rec_path, rec, ref, found, seen_at)
    if not ok:
        out["notices"].append(f"could not delete {ref}: {derr}")
    if pbad:
        out["notices"].append("carve-out (2) is now off for this repo: " + "; ".join(pbad))
    # the shard ran exactly its own files: a mistyped instruction surfaces here
    ran = res.get("file_s")
    if res.get("status") == "ok" and isinstance(ran, dict):
        missing = sorted(set(files) - set(ran))
        if missing:
            res = dict(res, status="error", reason=f"{len(missing)} of the shard's files did not run: "
                                                   + ", ".join(missing[:10]))
    out["result"] = dict(res, postcheck=counts, postcheck_failed=pbad, ref_deleted=ok)
    return out


def cmd_test_cloud(args):
    import threading
    t_start = time.time()
    root = require_root()
    tid = args.ticket
    code = code_root(root)
    if isinstance(tid, str) and TRACK_ID_RE.match(tid):
        code, err = ticket_code_root(root, tid)   # T-1529: the ticket's product repo
        if err:
            _cloud_die(err, 2)
    if args.reenable:
        p = _cloud_state_dir(code) / "carve-out-off.json"
        if p.exists():
            p.unlink()
            print("carve-out (2) re-enabled for this repo (the off record is removed)")
        else:
            print("carve-out (2) is not off for this repo")
        return
    if not (isinstance(tid, str) and TRACK_ID_RE.match(tid)):
        _cloud_die("the ticket id must look like T-NNN or T-<PREFIX>-<n>", 2)
    if args.shards < 1:
        _cloud_die("--shards must be 1 or more", 2)
    repo = cloud_github_repo(code)
    if not repo:
        _cloud_die("the code repo's origin is not a GitHub repository", 2)
    track = Path(root) / "tracks" / tid
    checkout = Path(args.checkout) if args.checkout else (track if track.is_dir() else Path(code))
    r = _tgit(["rev-parse", "--verify", "--quiet", f"{args.sha or 'HEAD'}^{{commit}}"], checkout)
    sha = r.stdout.strip()
    if r.returncode != 0 or not CLOUD_SHA_RE.match(sha):
        _cloud_die(f"no commit {args.sha or 'HEAD'} in {checkout}", 2)
    head = _tgit(["rev-parse", "HEAD"], checkout).stdout.strip()
    runner_sha = _tgit(["rev-parse", "HEAD"], code).stdout.strip()
    for p in (CLOUD_RUNNER_PATH, CLOUD_CONDENSE_PATH, CLOUD_SETUP_PATH):
        if _tgit(["cat-file", "-e", f"{runner_sha}:{p}"], code).returncode != 0:
            _cloud_die(f"{p} is not committed at {code} HEAD — the cloud session runs the committed runner", 2)
    notices = []
    if _tgit(["status", "--porcelain", "--untracked-files=normal"], code).stdout.strip():
        notices.append(f"{code} has uncommitted files — the cloud bundle leaves them out")
    cloud_files, mac_files = cloud_test_files(code, sha, args.files)
    if mac_files and head != sha:
        _cloud_die(f"the mac-only files run in {checkout}, which is at {head[:8]}, not {sha[:8]} — "
                   f"check out the tested commit there or pass --checkout", 2)
    if cloud_files and not (shutil.which("tmux") and shutil.which("claude")):
        _cloud_die("`tmux` and `claude` must be on PATH to create a cloud session", 4)
    state = _cloud_state_dir(code)
    run_id = f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{tid}"
    run_dir = state / "work" / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    rec_path = state / "runs" / f"{run_id}.json"
    rec = {"run_id": run_id, "ticket": tid, "sha": sha, "runner_sha": runner_sha, "state": "precheck"}
    _cloud_record(rec_path, rec)
    notices += _cloud_clean_leftovers(code, repo)
    bad = cloud_precheck(code, sha, repo)
    if bad:
        _cloud_record(rec_path, rec, state="precheck-failed", precheck_failed=bad)
        print(json.dumps({"status": "precheck-failed", "ticket": tid, "sha": sha, "failing": bad}, ensure_ascii=False))
        for b in bad:
            print(f"prdt test cloud: pre-run check failed — {b}", file=sys.stderr)
        sys.exit(3)
    durations = read_json(state / "durations.json")
    shards = cloud_shard_files(cloud_files, args.shards, durations if isinstance(durations, dict) else {},
                               cloud_test_sizes(code, sha))
    _cloud_record(rec_path, rec, state="started", shards=len(shards))
    # the mac-only half starts first and runs while the cloud sessions are created and run;
    # a waiter thread notes when it really ends (mac_s is that half's own duration)
    local, mac_end = None, {}
    if mac_files:
        mac_json = run_dir / "mac-vitest.json"
        log = open(run_dir / "mac-test.log", "w")
        proc = subprocess.Popen(["./node_modules/.bin/vitest", "run", "--reporter=default", "--reporter=json",
                                 f"--outputFile.json={mac_json}", *mac_files],
                                cwd=str(checkout / CLOUD_TEST_ROOT), stdout=log, stderr=subprocess.STDOUT)
        mac_t0 = time.time()

        def _mac_wait():
            proc.wait()
            mac_end["t"] = time.time()
        waiter = threading.Thread(target=_mac_wait, daemon=True)
        waiter.start()
        local = (proc, mac_t0, mac_json, log, waiter)
    ctx = {"code": code, "repo": repo, "tid": tid, "sha": sha, "runner_sha": runner_sha, "args": args,
           "state": state, "run_id": run_id, "run_dir": run_dir, "t_start": t_start}
    shard_out = [None] * len(shards)

    def _shard(k):
        try:
            shard_out[k] = _cloud_run_shard(ctx, k + 1, len(shards), shards[k])
        except Exception as e:  # noqa: BLE001 — one shard's crash is that shard's error result
            shard_out[k] = {"shard": f"{k + 1}/{len(shards)}", "session": None, "files": shards[k],
                            "timing": {}, "notices": [],
                            "result": {"status": "error", "reason": f"{type(e).__name__}: {e}"[:300]}}
    threads = [threading.Thread(target=_shard, args=(k,), daemon=True) for k in range(len(shards))]
    for t in threads:
        t.start()
        time.sleep(1)  # staggered: each `claude --cloud` bundles the repo
    for t in threads:
        t.join()
    timing = {}
    mac = None
    if local:
        proc, mac_t0, mac_json, log, waiter = local
        waiter.join(timeout=max(60, args.timeout))
        if waiter.is_alive():
            proc.kill()
            waiter.join(timeout=30)
        log.close()
        timing["mac_s"] = round(mac_end.get("t", time.time()) - mac_t0, 1)
        mac = _cloud_condense(code, mac_json, str(checkout / CLOUD_TEST_ROOT) + "/")
    halves = {}
    shard_rows = []
    for so in shard_out:
        tag = "cloud/s" + so["shard"].split("/")[0]
        halves[tag] = so["result"]
        notices += so["notices"]
        res = so["result"]
        shard_rows.append({"shard": so["shard"], "session": so["session"],
                           "session_url": f"https://claude.ai/code/{so['session']}" if so["session"] else None,
                           "files": len(so["files"]), "status": res.get("status"), "phase": res.get("phase"),
                           "timing": dict(so["timing"], **{k: res.get(k) for k in
                                                           ("setup_s", "install_s", "test_s", "total_s")
                                                           if res.get(k) not in (None, "")}),
                           "cpus": res.get("cpus")})
    if mac is not None:
        halves["mac"] = mac
    _cloud_save_durations(state, halves)
    failures, counts = [], {"total": 0, "passed": 0, "failed": 0, "skipped": 0}
    status = "pass"
    for where, h in halves.items():
        if h.get("status") != "ok":
            status = "error"
        for k in counts:
            with contextlib.suppress(TypeError, ValueError):
                counts[k] += int(h.get(k) or 0)
        failures += [dict(x, where=where) for x in h.get("failures") or []]
        if status == "pass" and (int(h.get("failed") or 0) or int(h.get("failed_files") or 0)):
            status = "fail"
    if not halves:
        status = "error"
    now = time.time()
    timing["run_s"] = round(now - t_start, 1)
    ct = _tgit(["show", "-s", "--format=%ct", sha], code).stdout.strip()
    if ct.isdigit():
        timing["wall_s"] = round(now - int(ct), 1)  # metric 9: tested commit → merged verdict
    sessions = [s["session"] for s in shard_rows if s["session"]]
    _cloud_record(rec_path, rec, state="done", status=status, sessions=sessions)
    verdict = {"status": status, "ticket": tid, "sha": sha, "sessions": sessions,
               "counts": counts, "failures": failures, "timing": timing, "shards": shard_rows,
               "mac_only_files": [f"{CLOUD_TEST_ROOT}/{p}" for p in mac_files],
               "notices": notices, "halves": {k: {kk: vv for kk, vv in v.items() if kk not in ("failures", "file_s")}
                                                for k, v in halves.items()},
               "run_record": str(rec_path)}
    state_write(run_dir, run_dir / "verdict.json", json.dumps(verdict, indent=1, ensure_ascii=False) + "\n")   # T-1128
    print(json.dumps(verdict, ensure_ascii=False))
    print(f"prdt test cloud: {status} — {counts['passed']}/{counts['total']} passed, {counts['failed']} failed, "
          f"{len(shards)} cloud shard(s), wall (commit → verdict) {timing.get('wall_s')}s, "
          f"run {timing['run_s']}s", file=sys.stderr)
    sys.exit({"pass": 0, "fail": 1}.get(status, 4))


def cmd_test(args):
    if args.action == "cloud":
        return cmd_test_cloud(args)
    _cloud_die(f"unknown action {args.action}", 2)
