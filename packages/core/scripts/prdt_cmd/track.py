# prdt CLI part `track` (T-1585): track open|review|merge|drop (T-775) · land test selection (T-1268/T-1584)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("track")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── prdt track open | review | merge (T-775, T-681 slice S4) ─────────────────
# T-1264: the command was `land` until v1.16; the user named it `merge` (it is a
# merge with the tests in front). `land` was an alias with identical behavior
# through v1.16 and is refused from v1.17 (T-1691). The lock file keeps its
# old name so a `land` from an older install and a `merge` still exclude each other.
# Design SoT: docs/artifacts/v1.11/critical-path.html, tab 「체크아웃 격리」.
# contracts/git.md ③: a parallel track is cut from `dev` by `prdt track open`
# (branch `track/<T-NNN>`), never Agent `isolation: "worktree"` — that fails
# wherever the META root is not a git work tree (PO observation 2026-09-28).
# So every git call here runs against the CODE repo (`code_root`), never the
# meta root, and the worktree sits at `<meta root>/tracks/<T-NNN>`: inside the
# project (inside a worker's permissions), outside the meta allowlist (the
# meta repo never tracks it), and not a session scratchpad that disappears.
# Adopt = PO local review (`review`) → PO commit on the track branch → `merge`
# (tests on the merged tree, the base fast-forwards, branch + worktree gone).
# NO PUSH, NO REMOTE PR (T-748 A): nothing in this section names a remote, and
# `track` is exempt from the meta backup tick too (maybe_meta_backup), so a
# track command never pushes anything anywhere.
TRACK_ID_RE = re.compile(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z")  # T-1298: T-NNN or T-<PREFIX>-<n>
TRACK_BASES = ("dev", "main")
TRACK_LOCK = "prdt-track-land.lock"
TRACK_LOCKFILES = ("pnpm-lock.yaml", "package-lock.json", "yarn.lock")


def _tgit(args, cwd, timeout=300):
    return subprocess.run(["git", *args], cwd=str(cwd), env=_scrubbed_git_env(),
                          capture_output=True, text=True, timeout=timeout)


def _track_die(text, code=1):
    print(f"prdt track: {text}", file=sys.stderr)
    sys.exit(code)


def _track_ctx(args):
    """(root, code, tid, wt, branch) — refuses anything but a split-or-legacy
    project whose code root IS a git work tree (the meta root need not be)."""
    root = require_root()
    tid = args.ticket
    if not (isinstance(tid, str) and TRACK_ID_RE.match(tid)):
        _track_die(msg(load_messages(), "track.error.id_shape"), 2)
    code, err = ticket_code_root(root, tid)   # T-1529: the ticket's product repo
    if err:
        _track_die(msg(load_messages(), "track.error.product_repo", err=err))
    r = _tgit(["rev-parse", "--is-inside-work-tree"], code) if code.is_dir() else None
    if r is None or r.returncode != 0 or r.stdout.strip() != "true":
        _track_die(msg(load_messages(), "track.error.not_worktree", code=code))
    return root, code, tid, Path(root) / "tracks" / tid, f"track/{tid}"


def _track_cfg(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    t = cfg.get("track") if isinstance(cfg, dict) else None
    return t if isinstance(t, dict) else {}


def _track_setup_cmd(root, wt):
    """The per-worktree setup step (T-762: `pnpm install` builds core too):
    `.prdt/config.json` `track.setup` (a shell string) wins; else the
    lockfile's package manager; else none."""
    s = _track_cfg(root).get("setup")
    if isinstance(s, str) and s.strip():
        return s
    if (wt / "pnpm-lock.yaml").is_file():
        return "pnpm install --frozen-lockfile"
    if (wt / "package-lock.json").is_file():
        return "npm ci"
    if (wt / "yarn.lock").is_file():
        return "yarn install --frozen-lockfile"
    return None


def _track_test_cmd(root, wt, override):
    """The test command `land` runs on the merged tree: `--test` · config
    `track.test` · the package.json `test` script through the lockfile's
    package manager; None = refuse to land (a land without tests is not one)."""
    if isinstance(override, str) and override.strip():
        return override
    t = _track_cfg(root).get("test")
    if isinstance(t, str) and t.strip():
        return t
    pkg = read_json(wt / "package.json")
    if isinstance(pkg, dict) and isinstance(pkg.get("scripts"), dict) and pkg["scripts"].get("test"):
        pm = "pnpm" if (wt / "pnpm-lock.yaml").is_file() else "yarn" if (wt / "yarn.lock").is_file() else "npm"
        return f"{pm} test"
    return None


TRACK_GUI_PKG = "@productune/gui"
TRACK_GUI_DEFERRED_BEFORE_MAJOR = 2     # T-1813 (fact--gui-deferral): the one place; v2.0 turns the gui tests back on


def _track_gui_skip(root, changed):
    """T-1813: True while the open version (`.prdt/po-state.json` `version`, `vMAJOR.minor`) is below the major
    that revives the GUI and the merged diff touches nothing under packages/gui/. Unreadable version → False."""
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    m = re.match(r"v?(\d+)\.", str((st or {}).get("version") or "")) if isinstance(st, dict) else None
    if not m or int(m.group(1)) >= TRACK_GUI_DEFERRED_BEFORE_MAJOR:
        return False
    return not any(c.startswith("packages/gui/") for c in changed)


def _track_gui_filtered(test, skip):
    """The default turbo-based whole-suite command with the gui package filtered out; anything else unchanged."""
    if skip and isinstance(test, str) and test.strip() in ("turbo run test", "pnpm test", "yarn test"):
        return f"{test.strip()} --filter='!{TRACK_GUI_PKG}'"
    return test


def _track_run(cmd, cwd, label, env=None):
    """Runs under pipefail (T-813): `--test '<cmd> | tail'` must not take tail's
    exit code, or a failing test lands as a pass."""
    print(f"{label}: {cmd}", flush=True)
    bash = shutil.which("bash")
    argv = [bash, "-o", "pipefail", "-c", cmd] if bash else ["/bin/sh", "-c", f"set -o pipefail; {cmd}"]
    r = subprocess.run(argv, cwd=str(cwd), stdout=sys.stderr, stderr=sys.stderr, env=env)
    return r.returncode


TRACK_SLOW_TEST_S = 60      # T-1636: default threshold (seconds) for the slow-test-file warning
TRACK_SLOW_TOP = 5
_TRACK_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
# vitest's default reporter file line: `✓ test/a.test.ts (3 tests) 1234ms` (turbo prefixes `pkg:test: `)
_TRACK_FILE_LINE = re.compile(
    r"^(?:\S+:test:\s+)?\s*[✓❯↓×✗]\s+(?:\|[^|]*\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+(?:\([^)]*\)\s+)?(\d+(?:\.\d+)?)(ms|s)\s*$")


def _track_slow_files(text):
    """T-1636: [(file, seconds)] slowest first, read from vitest's default-reporter file lines in `text`.
    A file seen twice (a retry) keeps its longest time. No such line (non-vitest command) → []."""
    best = {}
    for line in _TRACK_ANSI.sub("", text or "").splitlines():
        m = _TRACK_FILE_LINE.match(line.rstrip())
        if m:
            sec = float(m.group(2)) / (1000.0 if m.group(3) == "ms" else 1.0)
            best[m.group(1)] = max(sec, best.get(m.group(1), 0.0))
    return sorted(best.items(), key=lambda kv: (-kv[1], kv[0]))


def _track_slow_limit(root):
    v = _track_cfg(root).get("slow_test_s")
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else float(TRACK_SLOW_TEST_S)


def _track_slow_traced(trace_dir):
    """T-1636: {test file: seconds} from the tracer's .dur files (see TRACK_FS_TRACER) — reporter-independent.
    Per worker the span first seen → last seen; across workers and retries the longest. Unreadable → {}."""
    best = {}
    try:
        for f in Path(trace_dir).glob("*.dur"):
            span = {}
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    t, a, b = json.loads(line)
                    lo, hi = span.get(t, (a, b))
                    span[t] = (min(lo, a), max(hi, b))
                except (ValueError, TypeError):
                    continue
            for t, (lo, hi) in span.items():
                best[t] = max((hi - lo) / 1000.0, best.get(t, 0.0))
    except Exception:
        return {}
    return best


def _track_slow_report(texts, limit, say=print, trace_dir=None):
    """Prints the top slowest test files and a warning past `limit` seconds. Information only: never raises,
    never changes the merge verdict. The tracer's per-file spans win (they exist under any vitest reporter);
    the reporter's file lines in `texts` are the fallback when the tracer left none."""
    try:
        best = _track_slow_traced(trace_dir) if trace_dir else {}
        if not best:
            for t in texts:
                for f, sec in _track_slow_files(t):
                    best[f] = max(sec, best.get(f, 0.0))
        rows = sorted(best.items(), key=lambda kv: (-kv[1], kv[0]))
        if not rows:
            return
        mt = load_messages()
        top = rows[:TRACK_SLOW_TOP]
        say(msg(mt, "track.slow.header", n=len(top)))
        for f, sec in top:
            say(msg(mt, "track.slow.row", sec=f"{sec:.1f}", file=f))
        over = [f for f, sec in rows if sec > limit]
        if over:
            say(msg(mt, "track.slow.warn", files=", ".join(over[:TRACK_SLOW_TOP]) + (" …" if len(over) > TRACK_SLOW_TOP else ""),
                    limit=f"{limit:g}"))
    except Exception:
        pass


def _track_run_tee(cmd, cwd, label, env=None, timeout=None):
    """Same run as `_track_run` (pipefail, output to stderr) but also returns the output: (rc, text).
    Only the last 5000 lines are kept — the `[timeouts]` summary and vitest's own totals are at the end.
    `timeout` (T-1601, seconds): the run's whole process group is killed when it passes, rc 124."""
    import signal, threading
    print(f"{label}: {cmd}", flush=True)
    bash = shutil.which("bash")
    argv = [bash, "-o", "pipefail", "-c", cmd] if bash else ["/bin/sh", "-c", f"set -o pipefail; {cmd}"]
    tail = collections.deque(maxlen=5000)
    p = subprocess.Popen(argv, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                         text=True, errors="replace", start_new_session=timeout is not None)
    hit = []

    def _kill():
        hit.append(1)
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            pass
    timer = threading.Timer(max(0.0, timeout), _kill) if timeout is not None else None
    if timer:
        timer.start()
    try:
        for line in p.stdout:
            sys.stderr.write(line)
            sys.stderr.flush()
            tail.append(line)
        rc = p.wait()
    finally:
        if timer:
            timer.cancel()
    return (124 if hit else rc), "".join(tail)


# T-1577 — THE RULE (printed once in the merge output, TRACK_RETRY_RULE): a merge's test run that fails ONLY
# by timeout deaths is a busy machine, not a regression (nine merges lost 40-55 min each, every file green
# alone). Eligible: the relevant-tests path's own `vitest run <files>` step (never a package's extra steps or
# the whole-package fallback's bare `vitest run`): the caller passes the files the step named (`selected`),
# and every failed file must be one of them; and (T-1601, below) the whole-suite turbo run. The positive signal is the run's LAST line,
# `[timeouts] exit 1 is timeout deaths only — …` (scripts/vitest-timeout-tally.ts), which the reporter prints
# only after every globalSetup verdict (T-450 / T-703 / T-846) has run and nothing but vitest's timeout
# failures set the exit code. With it, exit 1, exactly one tally / totals block, and vitest's
# "Test Files N failed" / "Tests M failed" equal to the tally's, the merge re-runs just those test files,
# one at a time, before deciding: all green → proceed (retried files are named); anything else → the
# merge fails as before. A real failure is never retried away; unknown shape → no retry.
TRACK_RETRY_RULE = ("timeout-only failures are re-run alone: when a relevant-tests run's exit comes from timeout "
                    "deaths and nothing else (`[timeouts] exit 1 is timeout deaths only`), only those files are "
                    "re-run alone, one at a time, within a total time bound — all green merges, any other failure fails the merge. "
                    "Two paths: the relevant-tests run's own `vitest run <files>` step; and the whole-suite run, only when the "
                    "command is the default (`pnpm test` / turbo alone — never `--test` / `track.test`) and the root and the "
                    "failing package's `scripts.test` are `vitest run [&& non-vitest steps]` (no second vitest call, no --config / "
                    "--project); any other command or script shape is not re-run and blocks")
_RE_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


_RE_TALLY = re.compile(r"\[timeouts\] timeout deaths (\d+) \([^)]*\) · assertion failures (\d+)")
_RE_TIMEOUT_EXIT = re.compile(r"^\[timeouts\] exit 1 is timeout deaths only — (\d+) in (\d+) file\(s\); "
                              r"nothing else set the exit code$")


def _track_timeout_only_files(text, rc):
    """Failed test files when the run's non-zero exit is timeout deaths and nothing else, else None.
    `text` = ONE `vitest run`'s output, `rc` = its exit code."""
    text = _RE_ANSI.sub("", text or "")
    if rc != 1:
        return None
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    # the positive signal: the reporter's exit line, once, as the very last line — nothing ran after it
    ex = _RE_TIMEOUT_EXIT.match(lines[-1]) if lines else None
    if not ex or sum(1 for ln in lines if ln.startswith("[timeouts] exit ")) != 1:
        return None
    tallies = list(_RE_TALLY.finditer(text))
    tf = re.findall(r"^\s*Test Files\s+(\d+) failed", text, re.M)
    tt = re.findall(r"^\s*Tests\s+(\d+) failed", text, re.M)
    # one vitest invocation only: several tallies or totals blocks = several runs (or a run plus more)
    if len(tallies) != 1 or len(tf) != 1 or len(tt) != 1 \
            or len(re.findall(r"^\s*Test Files\s", text, re.M)) != 1:
        return None
    m = tallies[0]
    if int(m.group(2)) != 0 or int(m.group(1)) == 0 or int(ex.group(1)) != int(m.group(1)):
        return None
    deaths = int(m.group(1))
    rows = re.findall(r"^\[timeouts\]   (\S+) > .* — (?:subprocess|test|hook)$", text[m.end():], re.M)
    files = list(dict.fromkeys(rows))
    if len(rows) != deaths or not files or int(ex.group(2)) != len(files):
        return None
    # vitest's own totals must match the tally: a file that failed to load, or a failure outside a test
    # case, is in no tally row — such a run is not timeout-only
    if int(tf[0]) != len(files) or int(tt[0]) != deaths:
        return None
    if re.search(r"^\s*(?:Errors|Suites)\s+\d+ (?:error|failed)", text, re.M) or "Unhandled" in text:
        return None
    return files


# T-1601 — the whole-suite path. A merge that closes a gate lane, `--full` or `--test` runs the package's whole
# test command, which is `pnpm test` → `turbo run test`: every line carries `<pkg>:test: `, pnpm adds an
# `ELIFECYCLE` line, turbo ends with a task summary — so the T-1577 shape check (reporter line last, unprefixed)
# never matched, and `_track_run` kept no output at all: those merges were never retried. The same rule now
# reads that shape: each package's lines are judged on their own, every package that failed must be
# timeout-only, and turbo's `Failed:` list must be exactly those packages; `Tasks: S successful, T total` with
# S + failed < T means turbo cancelled or never started a task, whose tests did not run → no retry. A
# package's own steps after `vitest run && …` (the schema guard) never ran when vitest failed: they run after
# the reruns pass.
_RE_TASK_LINE = re.compile(r"^(\S+):test: ?(.*)$")
_RE_TURBO_TASKS = re.compile(r"^\s*Tasks:\s+(\d+) successful, (\d+) total\s*$", re.M)
_RE_TURBO_FAILED = re.compile(r"^\s*Failed:\s+(\S.*?)\s*$", re.M)
_RE_TASK_FAILURE_SIGN = re.compile(r"^\s*(?:Test Files|Tests)\s+\d+ failed|^\s*ELIFECYCLE|^\[timeouts\] exit ", re.M)


def _track_whole_timeout_only(text, rc):
    """{package name: [failed files]} when a whole-suite turbo run failed by timeout deaths alone, else None."""
    text = _RE_ANSI.sub("", text or "")
    if rc != 1:
        return None
    groups = {}
    for ln in text.splitlines():
        m = _RE_TASK_LINE.match(ln)
        if m:
            groups.setdefault(m.group(1), []).append(m.group(2))
    failing = {}
    for name, lines in groups.items():
        if not _RE_TASK_FAILURE_SIGN.search("\n".join(lines)):
            continue
        # pnpm prints its ELIFECYCLE line after the reporter's exit line; nothing else may follow it
        kept = [ln for ln in lines if ln.strip()]
        while kept and kept[-1].lstrip().startswith("ELIFECYCLE"):
            kept.pop()
        files = _track_timeout_only_files("\n".join(kept), 1)
        if not files:
            return None
        failing[name] = files
    if not failing:
        return None
    tm, fm = _RE_TURBO_TASKS.findall(text), _RE_TURBO_FAILED.findall(text)
    if len(tm) != 1 or len(fm) != 1:
        return None
    failed = [x.strip() for x in fm[0].split(",") if x.strip()]
    if sorted(failed) != sorted(f"{n}#test" for n in failing):
        return None
    if int(tm[0][0]) + len(failed) != int(tm[0][1]):
        return None
    return failing


def _track_script_test(pkg_dir):
    pj = read_json(Path(pkg_dir) / "package.json")
    sc = pj.get("scripts") if isinstance(pj, dict) else None
    t = sc.get("test") if isinstance(sc, dict) else None
    return t.strip() if isinstance(t, str) else None


def _track_vitest_shape_ok(script):
    """T-1601: `vitest run [&& non-vitest steps]` — the one shape whose rerun-alone loses no step: the first
    segment is exactly `vitest run` (no --config / --project / file args), and no later segment calls vitest."""
    if not isinstance(script, str):
        return False
    segs = [x.strip() for x in script.split("&&")]
    if not segs or segs[0] != "vitest run" or any(not x for x in segs):
        return False
    return not any(re.search(r"\bvitest\b", x) for x in segs[1:])


def _track_whole_rerun_ok(cmd, wt, explicit=False):
    """T-1601: the whole-suite rerun replaces the command, so it is allowed only when the command IS the default
    (`<pm> test` or `turbo run test` alone — never `--test` / `track.test`) and the root's `scripts.test` is
    `turbo run test` alone or the vitest shape. Anything else → no rerun, the merge blocks as before."""
    if explicit or not isinstance(cmd, str):
        return False
    c = cmd.strip()
    if c != "turbo run test" and c not in ("pnpm test", "yarn test", "npm test"):
        return False
    root = _track_script_test(wt)
    return root == "turbo run test" or _track_vitest_shape_ok(root)


_TRACK_RETRY_RULE_SHOWN = []
TRACK_RETRY_BUDGET_S = 900     # T-1601: the reruns together never take longer than this


def _track_load_text():
    try:
        return f"load {os.getloadavg()[0]:.1f}/{os.cpu_count() or '?'} cpus"
    except (OSError, AttributeError):
        return "load unknown"


def _track_run_retrying(cmd, cwd, label, env=None, vitests=(), runner=_track_run_tee, say=print, selected=(),
                        whole=False, log=None, budget_s=None, clock=None, load=_track_load_text):
    """`_track_run` + the T-1577 rule above. `vitests` = [(pkg, vbin)] the failed files resolve against;
    `selected` = the test files `cmd` names, relative to its package — empty (a bare `vitest run`, the
    whole package) → never retried. `whole` (T-1601) = `cmd` is the whole-suite command: its turbo output
    is read per package instead. Every rerun line goes to `say` and `log` (the merge log). Returns the exit
    code the merge decides on."""
    import time
    clock = clock or time.monotonic
    budget_s = TRACK_RETRY_BUDGET_S if budget_s is None else budget_s
    rc, text = runner(cmd, cwd, label, env)
    if rc == 0:
        return 0
    todo, extras = [], []
    if whole:
        found = _track_whole_timeout_only(text, rc)
        if not found:
            return rc
        for name, files in found.items():
            cands = [(p, v) for p, v in vitests
                     if (read_json(Path(p) / "package.json") or {}).get("name") == name]
            if len(cands) != 1 or any(not (Path(cands[0][0]) / f).is_file() for f in files) \
                    or not _track_vitest_shape_ok(_track_script_test(cands[0][0])):
                return rc
            todo += [(f, cands[0][0], cands[0][1]) for f in files]
            extras += [(c, cands[0][0]) for c in _track_pkg_extra_steps(cands[0][0])]
    else:
        files = _track_timeout_only_files(text, rc)
        named = {Path(f).as_posix() for f in selected}
        if not files or not named or any(Path(f).as_posix() not in named for f in files):
            return rc
        for f in files:
            hit = next(((p, v) for p, v in vitests if (Path(p) / f).is_file()), None)
            if hit is None:
                return rc
            todo.append((f, hit[0], hit[1]))

    def emit(line):
        say(line)
        if log:
            log(line)
    if not _TRACK_RETRY_RULE_SHOWN:
        _TRACK_RETRY_RULE_SHOWN.append(1)
        say(f"retry rule: {TRACK_RETRY_RULE}")
    emit(f"timeout deaths only — re-running {len(todo)} file(s) alone, one at a time, within {budget_s:g} s total "
         f"({load()}): {', '.join(f for f, _p, _v in todo)}")
    t0 = clock()
    for f, pkg, vbin in todo:
        left = budget_s - (clock() - t0)
        if left <= 0:
            emit(f"retry budget of {budget_s:g} s used up before {f} — the merge fails")
            return 1
        t1 = clock()
        r, _t = runner(" ".join([shlex.quote(vbin), "run", "--maxWorkers=1", shlex.quote(f)]), pkg,
                       f"retry alone ({f})", env, timeout=left)
        verdict = "pass" if r == 0 else f"FAIL (exit {r}" + (", time bound hit)" if r == 124 else ")")
        emit(f"retry alone {f}: {verdict} in {clock() - t1:.1f} s ({load()})")
        if r != 0:
            emit(f"retry of {f} failed — the merge fails")
            return r
    for c, pkg in extras:
        left = budget_s - (clock() - t0)
        if left <= 0:
            emit(f"retry budget of {budget_s:g} s used up before `{c}` — the merge fails")
            return 1
        r, _t = runner(c, pkg, f"after the reruns ({Path(pkg).name}: {c})", env, timeout=left)
        emit(f"{c}: {'pass' if r == 0 else f'FAIL (exit {r})'}")
        if r != 0:
            return r
    emit(f"retried alone, all green: {', '.join(f for f, _p, _v in todo)}")
    return 0


def _track_base(code, branch):
    r = _tgit(["config", "--get", f"branch.{branch}.prdtbase"], code)
    b = r.stdout.strip() if r.returncode == 0 else ""
    return b if b in TRACK_BASES else "dev"


# T-833 (decision T-828 「D」): where a track was cut from is a fact the tool
# knows at `open` — recorded here so a bare `land` of a track cut from `main`
# is REFUSED instead of silently merging a hotfix into `dev`. The record lives
# under $PRDT_HOME/run/tracks/<code-repo key>/<T-NNN>.json: machine scope,
# tooling-owned (contracts §Return: `run/` is written by tooling alone), and
# outside the code repo, its shared git config and the worktree — so no git
# command a worker runs in the track rewrites it (the T-784 F1 channel). Only
# `open` writes it; `land` (after a fast-forward) and `drop` remove it. It is
# never a land TARGET: its one power is to refuse a bare land, so a forged
# `main` only refuses, a forged/deleted `dev` falls back to the pre-T-833 dev
# default — `main` still moves only on an explicit `--base main` (T-784).
# Unreadable/corrupt/mismatched/symlinked → fail closed (refuse a bare land).
# T-834: a worker's writes there are denied by prdt-worktree-guard.sh; a
# record with a key given twice (`{"base":"main",…,"base":"dev"}` — json.loads
# keeps the last) is BAD, never silently read as its last value.
TRACK_RECORD_MISSING, TRACK_RECORD_BAD = object(), object()


def _no_dup_keys(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError(f"duplicate key {k!r}")
        out[k] = v
    return out


def _track_run_dir(code):
    """$PRDT_HOME/run/tracks/<code-repo key>/ — tooling-owned, outside the repo and its worktrees."""
    r = _tgit(["rev-parse", "--git-common-dir"], code)
    gd = Path(r.stdout.strip())
    gd = (gd if gd.is_absolute() else Path(code) / gd).resolve()
    key = hashlib.sha256(str(gd).encode("utf-8")).hexdigest()[:16]
    return prdt_home() / "run" / "tracks" / key


def _track_record_path(code, tid):
    return _track_run_dir(code) / f"{tid}.json"


def _track_merge_log_writer(code, tid):
    """T-1601: appends one line per call to the merge log of `tid` — $PRDT_HOME/run/track-merge-logs/<key>/<T-NNN>.log
    (tooling-owned, outside the repo). Never raises: a log that cannot be written must not fail a merge."""
    def write(line):
        try:
            home = prdt_home()
            state_append(home, home / "run" / "track-merge-logs" / _track_run_dir(code).name / f"{tid}.log",
                         f"{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')} {line}\n", mode=0o644)
        except OSError:
            pass
    return write


def _track_record_write(code, tid, branch, base):
    p = _track_record_path(code, tid)
    home = prdt_home()
    home.mkdir(parents=True, exist_ok=True)
    state_write(home, p, json.dumps({"schema": 1, "ticket": tid, "branch": branch, "base": base,
                                     "opened_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}) + "\n")


def _track_record_read(code, tid, branch):
    """'dev' | 'main' | TRACK_RECORD_MISSING | TRACK_RECORD_BAD."""
    p = _track_record_path(code, tid)
    if not os.path.lexists(p):
        return TRACK_RECORD_MISSING
    try:
        fd = os.open(str(p), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "r", encoding="utf-8") as f:
            rec = json.loads(f.read(65536), object_pairs_hook=_no_dup_keys)
    except (OSError, ValueError):
        return TRACK_RECORD_BAD
    if not (isinstance(rec, dict) and rec.get("ticket") == tid and rec.get("branch") == branch
            and rec.get("base") in TRACK_BASES):
        return TRACK_RECORD_BAD
    return rec["base"]


def _track_record_remove(code, tid):
    try:
        _track_record_path(code, tid).unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        print(msg(load_messages(), "track.warn.record_not_removed", err=e), file=sys.stderr)
    _track_setup_failed_clear(code, tid)


# T-1092: a land whose setup step failed leaves the merge on the track branch
# and possibly a half-removed node_modules; the next land skips the merge (base
# is already an ancestor) and so would skip setup too, then run the tests on the
# broken tree. This marker, next to the open record, remembers the failure so
# that second land stops and names the recovery instead (T-1238 ⑤: refuse, never
# auto-rerun). `--setup-done` on land is the user's word that setup was rerun.
def _track_setup_failed_path(code, tid):
    return _track_record_path(code, tid).with_name(f"{tid}.setup-failed.json")


def _track_setup_recovery(tid, branch, wt, setup, base_flag):
    """T-1355: what stays after a failed setup and the exact two commands that
    make the track landable again (an install that cannot finish may empty
    node_modules, so the tests cannot run there until setup succeeds)."""
    again = f"prdt track merge {tid}" + (f" --base {base_flag}" if base_flag else "") + " --setup-done"
    return (f"{branch} keeps the merge and {Path(wt) / 'node_modules'} may be emptied, so the tests cannot run "
            f"there until setup succeeds; recover with `cd {wt} && {setup}`, then `{again}`")


def _track_setup_failed_write(code, tid, setup):
    p = _track_setup_failed_path(code, tid)
    home = prdt_home()
    home.mkdir(parents=True, exist_ok=True)
    state_write(home, p, json.dumps({"schema": 1, "ticket": tid, "setup": setup}) + "\n")


def _track_setup_failed_read(code, tid):
    """The setup command that failed on an earlier land, or None. A marker that
    cannot be read still counts (fail closed): returns '' then."""
    p = _track_setup_failed_path(code, tid)
    if not os.path.lexists(p):
        return None
    try:
        rec = json.loads(p.read_text(encoding="utf-8"))
        cmd = rec.get("setup") if isinstance(rec, dict) else ""
        return cmd if isinstance(cmd, str) else ""
    except (OSError, ValueError):
        return ""


def _track_setup_failed_clear(code, tid):
    try:
        _track_setup_failed_path(code, tid).unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        print(msg(load_messages(), "track.warn.marker_not_removed", err=e), file=sys.stderr)


def _track_require_open(code, wt, branch, tid):
    if not wt.is_dir():
        _track_die(msg(load_messages(), "track.error.no_worktree", wt=wt, tid=tid))
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], code).returncode != 0:
        _track_die(msg(load_messages(), "track.error.no_branch", branch=branch))


def _exclude_add(gd, root=None):
    """Append `/tracks/` to <gd>/info/exclude, once, best-effort (never raises).
    T-905: the chain below `root` (the project for the meta git dir; the git
    dir itself when none is given) is walked with O_NOFOLLOW and the file is
    opened O_APPEND|O_NOFOLLOW — a link anywhere skips the write."""
    ex = gd / "info" / "exclude"
    anchor = root if root is not None else gd
    try:
        cur = ""
        fd = None
        try:
            dfd = _state_dir_or_raise(anchor, _state_rel(anchor, ex), False)
        except FileNotFoundError:
            dfd = None
        if dfd is not None:
            try:
                fd = os.open("exclude", os.O_RDONLY | os.O_NOFOLLOW, dir_fd=dfd)
            except FileNotFoundError:
                fd = None
            except OSError as e:
                if e.errno in (errno.ELOOP, errno.EMLINK):
                    raise StateLinkError(errno.ELOOP, "info/exclude is a symlink — not followed") from e
                raise
            finally:
                os.close(dfd)
        if fd is not None:
            with os.fdopen(fd, "r", encoding="utf-8") as f:
                cur = f.read()
        if "/tracks/" not in cur.splitlines():
            state_append(anchor, ex, ("" if cur == "" or cur.endswith("\n") else "\n") + "/tracks/\n")
    except OSError:
        pass


def _track_exclude(code, root):
    """`tracks/` sits under the PROJECT (meta) root in every layout, split or
    legacy — its work tree is always projectRoot — so the meta repo's own
    `git status` sees it unless excluded there too (T-778: previously only
    the legacy branch below ran, so a split project's meta `git status` kept
    showing `?? tracks/`). Legacy (code root == meta root) ALSO physically
    nests `tracks/` inside the code work tree, so that repo's own
    info/exclude needs the same line."""
    gd_meta = meta_git_dir(root)
    # T-911: a symlinked / untrusted meta.git could point the write outside the
    # project (is_dir follows links) — skip it, say so in one line.
    prob = meta_git_trust_problem(root)
    if prob:
        print(msg(load_messages(), "track.warn.exclude_skipped", why=prob), file=sys.stderr)
    elif gd_meta.is_dir():
        _exclude_add(gd_meta, root)
    if Path(code).resolve() != Path(root).resolve():
        return
    r = _tgit(["rev-parse", "--git-common-dir"], code)
    if r.returncode != 0:
        return
    gd = Path(r.stdout.strip())
    gd = gd if gd.is_absolute() else Path(code) / gd
    _exclude_add(gd)


def cmd_track_open(args):
    root, code, tid, wt, branch = _track_ctx(args)
    base = args.base or "dev"
    if base not in TRACK_BASES:
        _track_die(msg(load_messages(), "track.error.base_values"), 2)
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{base}"], code).returncode != 0:
        _track_die(msg(load_messages(), "track.error.no_base_branch", base=base))
    if wt.exists():
        _track_die(msg(load_messages(), "track.error.already_open", wt=wt, tid=tid))
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], code).returncode == 0:
        _track_die(msg(load_messages(), "track.error.branch_exists", branch=branch, wt=wt))
    _track_exclude(code, root)
    wt.parent.mkdir(parents=True, exist_ok=True)
    r = _tgit(["worktree", "add", str(wt), "-b", branch, f"refs/heads/{base}"], code)
    if r.returncode != 0:
        _track_die(msg(load_messages(), "track.error.worktree_add", err=r.stderr.strip() or r.stdout.strip()))
    _tgit(["config", f"branch.{branch}.prdtbase", base], code)
    try:
        _track_record_write(code, tid, branch, base)
    except OSError as e:
        _tgit(["worktree", "remove", "--force", str(wt)], code)
        _tgit(["branch", "-D", branch], code)
        _track_die(msg(load_messages(), "track.error.record_write", err=e))
    setup = _track_setup_cmd(root, wt)
    if setup is None:
        print(msg(load_messages(), "track.open.setup_none"))
    elif _track_run(setup, wt, msg(load_messages(), "track.label.setup")) != 0:
        _track_die(msg(load_messages(), "track.error.setup_failed_open", wt=wt, setup=setup))
    print(msg(load_messages(), "track.open.done", tid=tid, wt=wt, branch=branch, base=base))
    print(msg(load_messages(), "track.open.dispatch", wt=wt))


def _track_changed(wt, mb):
    """Files the track changed since the merge-base: committed + uncommitted +
    untracked (not ignored), as {path: status}."""
    out = {}
    r = _tgit(["diff", "--name-status", "--no-renames", mb], wt)
    for line in r.stdout.splitlines():
        st, _, p = line.partition("\t")
        if p:
            out[p] = st
    r = _tgit(["ls-files", "--others", "--exclude-standard"], wt)
    for p in r.stdout.splitlines():
        if p:
            out[p] = "??"
    return out


def _track_records(root, tid):
    rows, _bad = read_schedule_log(root)
    disp = [r for r in rows if r.get("kind") == "dispatch" and r.get("ticket") == tid]
    stops = [r for r in rows if r.get("kind") == "stop"]
    out = []
    for d in disp:
        s = next((s for s in stops if schedule_stop_of(d, s)), None)
        out.append((d, s))
    return out


def cmd_track_review(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    # T-834: the comparison base comes from the PO-side open record, which a
    # worker cannot write; `branch.<b>.prdtbase` git config (worker-writable)
    # is read only for a track with no record (opened before T-833).
    rec = _track_record_read(code, tid, branch)
    if rec in TRACK_BASES:
        base = rec
    else:
        base = _track_base(code, branch)
        if rec is TRACK_RECORD_BAD:
            print(msg(load_messages(), "track.warn.record_bad", tid=tid, path=_track_record_path(code, tid), base=base),
                  file=sys.stderr)
    # T-915: every git argument names the branch by its full ref — a bare
    # `dev`/`main`/`track/T-NNN` resolves refs/tags/<name> before
    # refs/heads/<name>, so a worker-made tag would move the comparison base.
    bref, tref = f"refs/heads/{base}", f"refs/heads/{branch}"
    mb = _tgit(["merge-base", bref, tref], code).stdout.strip()
    if not mb:
        _track_die(msg(load_messages(), "track.error.no_history", branch=branch, base=base))
    changed = _track_changed(wt, mb)
    ahead = _tgit(["rev-list", "--count", f"{bref}..{tref}"], code).stdout.strip() or "0"
    behind = _tgit(["rev-list", "--count", f"{tref}..{bref}"], code).stdout.strip() or "0"
    dirty = [p for p in changed if _tgit(["diff", "--quiet", "HEAD", "--", p], wt).returncode != 0 or changed[p] == "??"]
    mt = load_messages()
    print(msg(mt, "track.review.header", tid=tid, branch=branch, base=base, mb=mb[:12], ahead=ahead, behind=behind, dirty=len(dirty)))
    # 1 scope
    recs = _track_records(root, tid)
    declared = {f for d, _s in recs for f in (d.get("files") or []) if isinstance(f, str)}
    print(msg(mt, "track.review.scope", n=len(changed)))
    for p in sorted(changed):
        print(f"   {changed[p]:<2} {p}{msg(mt, 'track.review.uncommitted') if p in dirty else ''}")
    if not recs:
        print(msg(mt, "track.review.no_dispatch", tid=tid, log=SCHEDULE_LOG))
    else:
        outside = sorted(p for p in changed if p not in declared)
        print(msg(mt, "track.review.outside", files=", ".join(outside) if outside else msg(mt, "track.none")))
    # 2 merge preview
    r = _tgit(["merge-tree", "--write-tree", "--name-only", "--no-messages", bref, tref], code)
    conflicts = r.stdout.splitlines()[1:] if r.returncode == 1 else []
    if r.returncode == 0:
        verdict = msg(mt, "track.review.verdict.clean")
    elif r.returncode == 1:
        verdict = msg(mt, "track.review.verdict.conflict", files=", ".join(c for c in conflicts if c))
    else:
        verdict = msg(mt, "track.review.verdict.unmeasured", err=r.stderr.strip() or "?")
    print(msg(mt, "track.review.merge", branch=branch, base=base, verdict=verdict))
    if dirty:
        print(msg(mt, "track.review.dirty_note", n=len(dirty), branch=branch))
    # 3 overlap
    base_changed = set(_tgit(["diff", "--name-only", "--no-renames", mb, bref], code).stdout.split("\n")) - {""}
    overlap = sorted(base_changed & set(changed))
    print(msg(mt, "track.review.overlap", base=base, files=", ".join(overlap) if overlap else msg(mt, "track.none")))
    if overlap:
        print(_tgit(["diff", mb, bref, "--", *overlap], code).stdout.rstrip("\n"))
    # 4 verification
    print(msg(mt, "track.review.verification", tid=tid))
    if not recs:
        print(msg(mt, "track.review.none_indented"))
    for d, s in recs:
        print(f"   {safe_label(str(d.get('ts') or '-'))} {safe_label(str(d.get('persona') or '-'))} "
              f"{safe_label(str(d.get('dispatch_id') or '-'))} → "
              f"{safe_label(str((s or {}).get('outcome') or msg(mt, 'track.review.no_stop')))}")
    if recs and not any(d.get("persona") == "qa" for d, _s in recs):
        print(msg(mt, "track.review.no_qa"))
    # 5 discipline files
    disc = sorted(p for p in changed if p.startswith("packages/core/discipline/") or p.startswith("discipline/"))
    print(msg(mt, "track.review.disc_files", files=", ".join(disc)) if disc else msg(mt, "track.review.disc_none"))
    # the diff itself
    print(msg(mt, "track.review.diff_header", mb=mb[:12]))
    print(_tgit(["diff", "--stat", mb], wt).stdout.rstrip("\n"))
    print(_tgit(["diff", mb], wt).stdout.rstrip("\n"))
    for p in sorted(p for p in changed if changed[p] == "??"):
        print(msg(mt, "track.review.untracked", path=p))


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _track_lock(code):
    gd = Path(_tgit(["rev-parse", "--git-common-dir"], code).stdout.strip())
    lock = (gd if gd.is_absolute() else Path(code) / gd) / TRACK_LOCK
    for _ in range(2):
        try:
            fd = os.open(str(lock), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            os.write(fd, f"{os.getpid()}\n".encode())
            os.close(fd)
            return lock
        except FileExistsError:
            try:
                pid = int(lock.read_text().strip() or "0")
            except (OSError, ValueError):
                pid = 0
            if pid and _pid_alive(pid):
                _track_die(msg(load_messages(), "track.error.merge_running", pid=pid))
            try:
                lock.unlink()           # its owner is gone: the lock is this tool's own leftover
            except OSError:
                pass
    _track_die(msg(load_messages(), "track.error.merge_lock", lock=lock))


def _lockfile_sig(wt):
    return {n: (wt / n).read_bytes() if (wt / n).is_file() else None for n in TRACK_LOCKFILES}


# ── T-1268: `land` runs the RELEVANT tests by default ────────────────────────
# contracts/definition-of-done.md: the whole suite has its own slot (ship entry);
# a land's done-claim runs the relevant set of the merged diff against its base —
# changed tests · `vitest related` importers (here `vitest list --changed <base>`,
# the same module-graph query) · tests whose text names a changed file. The whole
# suite runs only when this land closes a lane, or on `--full`; `--test <cmd>` and
# a configured `track.test` are explicit commands and run as given.
TRACK_VITEST_CONFIGS = ("vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs")


# T-1417: code/vitest.config.ts and code/packages/vitest.config.ts refuse a bare vitest run; they
# are not packages. Each carries the marker in its first line; the T-1417 original first line is
# accepted too, so a worktree cut before the marker landed is skipped as well.
TRACK_VITEST_GUARD_MARKERS = ("prdt-vitest-guard", "// T-1417:")


def _track_is_vitest_guard(cfg):
    try:
        with open(cfg, encoding="utf-8", errors="replace") as fh:
            first = fh.readline()
        return any(k in first for k in TRACK_VITEST_GUARD_MARKERS)
    except OSError:
        return False


def _track_vitest_pkgs(wt):
    """Directories under the worktree holding a real vitest config (node_modules and .git skipped;
    a directory whose only config is a T-1417 guard config is not a package)."""
    out = []
    for d, dirs, files in os.walk(str(wt)):
        dirs[:] = [x for x in dirs if x not in ("node_modules", ".git")]
        if any(f in files and not _track_is_vitest_guard(os.path.join(d, f)) for f in TRACK_VITEST_CONFIGS):
            out.append(Path(d))
    return sorted(out)


def _track_vitest_bin(pkg, wt):
    for base in (pkg, wt):
        b = Path(base) / "node_modules" / ".bin" / "vitest"
        if b.is_file():
            return str(b)
    return None


def _track_vitest_list(vbin, pkg, extra):
    """Absolute test-file paths `vitest list --filesOnly --json [extra]` prints (banner lines skipped)."""
    r = subprocess.run([vbin, "list", "--filesOnly", "--json", *extra], cwd=str(pkg),
                       capture_output=True, text=True, timeout=600)
    m = re.search(r"(?m)^\[", r.stdout)
    if r.returncode != 0 or not m:
        _track_die(msg(load_messages(), "track.error.vitest_list", pkg=pkg, rc=r.returncode, out=(r.stderr or r.stdout).strip()[-300:]))
    try:
        rows, _ = json.JSONDecoder().raw_decode(r.stdout[m.start():])
    except ValueError:
        _track_die(msg(load_messages(), "track.error.vitest_list_read", pkg=pkg))
    return [x["file"] for x in rows if isinstance(x, dict) and isinstance(x.get("file"), str)]


# A changed path may reach a test in ways its text never spells: a wrapper the test execs, or a
# directory the test reads by readdir + pattern. This declared map (repo-relative glob → extra
# naming strings / test files) sits beside the derivation. A file under a DECLARED directory that
# no entry maps and no test names falls back to the package's whole test command.
#   names  — substrings that make a test text count as naming the changed file
#   tests  — test files (path suffix) that always join the set
TRACK_RELEVANT_ALIASES = (
    # the CLI runs through the `scripts/prdt` wrapper: 100+ tests exec it, none names prdt_cli.py
    # T-1584 "cli": a test reached only through the wrapper runs when it runs a command the change reaches
    # (see _track_cli_reach); "reads": names that make a test read the body's whole text — it always runs
    {"glob": "packages/core/scripts/prdt_cli.py", "names": ("'scripts', 'prdt'", '"scripts", "prdt"', "scripts/prdt'"), "tests": (),
     "cli": True, "reads": ("prdtSource",), "wrapper": "packages/core/scripts/prdt"},
    # T-1585: the body's per-command parts run through the same wrapper, in the body's namespace — a test that
    # execs the wrapper or loads the body in-process may reach any of them (file-level: no command attribution)
    {"glob": "packages/core/scripts/prdt_cmd/*.py",
     "names": ("'scripts', 'prdt'", '"scripts", "prdt"', "scripts/prdt'", "prdt_cli", "prdtSource"), "tests": ()},
    # session-start p<N>.sh parts: read by readdir + /^prdt-session-start-p\d+\.sh$/
    {"glob": "packages/core/scripts/hooks/prdt-session-start-p*.sh", "names": (), "tests": ("test/scripts/session-start-parts.test.ts",)},
    # contract annexes: readdir over discipline/contracts
    {"glob": "packages/core/discipline/contracts/*.md", "names": (), "tests": ("test/discipline/contracts-annexes.test.ts",)},
    # agent stubs: readdir over agents/*.md
    {"glob": "packages/core/agents/*.md", "names": (), "tests": ("test/agents-stubs.test.ts",)},
    # register bodies: readdir over discipline/register
    {"glob": "packages/core/discipline/register/*.md", "names": (), "tests": ("test/scripts/audience-inject-hook.test.ts",)},
)
# Directories some test reads by readdir: a change here that nothing above (or any test's text) reaches
# is treated as unknown reach — the package's whole command runs.
TRACK_READ_DIRS = (
    "packages/core/scripts/hooks/", "packages/core/discipline/contracts/",
    "packages/core/agents/", "packages/core/discipline/register/",
)


def _track_names_of(path, aliases=True):
    """Strings a test text may use to NAME a changed file: its basename, its repo path, and the
    last two path.join pieces quoted (`'scripts', 'prdt'` — extension optional on the last); with
    `aliases`, the declared alias names of its glob too."""
    parts = path.split("/")
    base = parts[-1]
    stem = base.rsplit(".", 1)[0] if "." in base else base
    names = {base, path}
    if len(parts) >= 2:
        for last in {base, stem}:
            names.add(f"'{parts[-2]}', '{last}'")
            names.add(f'"{parts[-2]}", "{last}"')
    for al in TRACK_RELEVANT_ALIASES if aliases else ():
        if fnmatch.fnmatchcase(path, al["glob"]):
            names.update(al["names"])
    return names


def _track_stem_re(path):
    """The bare stem (basename without extension) as a whole word: `prdt_cli` in `prdt_cli.py`,
    `definition-of-done` in a test's 'definition-of-done'. None for a stem with no extension to drop,
    and for a short or one-word stem (`cli`, `return`, `config`)."""
    base = path.split("/")[-1]
    if "." not in base.lstrip("."):
        return None
    stem = base.rsplit(".", 1)[0]
    # T-1584: only a compound stem reads as a name. A one-word stem is an ordinary word in test text
    # (`return.md` matched every JS `return`, 297 tests); it still matches by basename + extension
    # and by the quoted path pieces (`'moments-m1', 'return'`).
    if len(stem) < 5 or not re.search(r"[A-Za-z0-9][_-][A-Za-z0-9]|[a-z][A-Z]", stem):
        return None
    return re.compile(r"(?<![\w-])" + re.escape(stem) + r"(?![\w-])")


# Load closure (T-1641). A script a test runs may load the changed file itself: `prdt_cli.py` and half the hooks
# import prdt_lanes.py / prdt_safe_fs.py, so a test that runs the CLI or such a hook never names the changed file.
# Within TRACK_LOAD_TREES, a script LOADS a target when it imports it (`import m` · `from m import` at a line start
# or inside a code string — after a literal `\n`, a `;` or a quote: `python3 -c "import m"`, a JS-held
# `'import sys\nimport m as x'`), imports it by name (`importlib.import_module("m")` · `__import__("m")`), loads a .py
# by path in-process (SourceFileLoader / spec_from_file_location / runpy.run_path whose call — every line of its
# argument list — names its basename or quoted module name, or passes a variable an earlier line assigned from
# a value naming it), executes a CLI part
# (`_cli_part("m")`), or RUNS the CLI wrapper (`…/prdt`, `"bin", "prdt"`). The closure follows those edges
# transitively; a mere mention (a copy list, a comment, a roster) is no edge. A test naming any script in the
# closure counts as naming the changed file. For the CLI body (command-scoped, T-1584) a script that loads the
# body in-process is a direct reader (its test always runs); one reached only through the wrapper runs commands,
# so its test is kept the way a wrapper test is (_track_cli_keeps). Comment lines never make an edge.
# A changed path absent from the tree (deleted, or the old side of a rename) still has a closure: the loaders
# that still name it are the scripts that break.
TRACK_LOAD_TREES = ("packages/core/scripts/", "packages/viewer/lib/")
TRACK_LOADER_CALLS = re.compile(r"SourceFileLoader|spec_from_file_location|runpy\.run_path")


def _track_load_files(wt):
    """{repo path: text with comment lines dropped} for every file under TRACK_LOAD_TREES."""
    out = {}
    for tree in TRACK_LOAD_TREES:
        top = Path(wt) / tree
        if not top.is_dir():
            continue
        for d, dirs, files in os.walk(str(top)):
            dirs[:] = [x for x in dirs if x not in ("node_modules", "__pycache__", ".git")]
            for f in files:
                fp = Path(d) / f
                try:
                    raw = fp.read_bytes()
                except OSError:
                    continue
                if b"\0" in raw[:4096]:
                    continue
                text = raw.decode("utf-8", errors="replace")
                keep = [ln for ln in text.splitlines() if not ln.lstrip().startswith(("#", "//"))]
                out[fp.relative_to(wt).as_posix()] = "\n".join(keep)
    return out


def _track_loads(text, target, wrapper=None):
    """How `text` (a script, comments dropped) loads `target`: "load" (in-process), "run" (runs the CLI
    wrapper), or None."""
    base = target.rsplit("/", 1)[-1]
    if target == wrapper:
        q = re.escape(base)
        hit = re.search(r"/" + q + r"(?![\w.-])", text) or re.search(r"""["']bin["']\s*,\s*["']""" + q + r"""["']""", text)
        return "run" if hit else None
    if not base.endswith(".py"):
        return None
    stem = re.escape(base[:-3])
    if re.search(r"(?m)(?:^|\\n|;|[\"'])[ \t]*(?:from\s+" + stem + r"\s+import\b|import\s+(?:[\w.]+\s*,\s*)*" + stem + r"\b)", text) \
            or re.search(r"""\b(?:_cli_part|import_module|__import__)\(\s*["']""" + stem + r"""["']""", text):
        return "load"
    own = re.compile(r"(?<![\w.-])" + re.escape(base) + r"(?![\w-])|[\"']" + stem + r"[\"']")
    return "load" if _track_loader_call_hit(text, own) else None


def _track_loader_call_hit(text, own):
    """True when a by-path loader call in `text` loads the file `own` names: the call's lines (its whole argument
    list) name it, or an argument is a variable an earlier line assigned from a value naming it."""
    calls = list(TRACK_LOADER_CALLS.finditer(text))
    if not calls:
        return False
    assigned = set()
    for ln in text.splitlines():
        m = re.match(r"\s*(?:(?:const|let|var|local)\s+)?([A-Za-z_]\w*)\s*=(?!=)(.*)", ln)
        if m and own.search(m.group(2)):
            assigned.add(m.group(1))
    for m in calls:
        start = text.rfind("\n", 0, m.start()) + 1
        j = m.end()
        while j < len(text) and text[j] in " \t":
            j += 1
        args, end = "", j
        if j < len(text) and text[j] == "(":
            depth, k = 0, j
            while k < len(text) and k < j + 4000:
                depth += {"(": 1, ")": -1}.get(text[k], 0)
                k += 1
                if depth == 0:
                    break
            args, end = text[j:k], k
        stop = text.find("\n", end)
        region = text[start:len(text) if stop < 0 else stop]
        if own.search(region) or any(re.search(r"(?<![\w.])" + re.escape(v) + r"\b", args) for v in assigned):
            return True
    return False


def _track_load_closure(files, c, wrapper=None):
    """{script: "direct" | "run"} — every script in the load closure of changed file `c` (itself excluded).
    "direct" = loads `c`'s code in-process along every edge; "run" = reached through the CLI wrapper. A script
    reached both ways is "direct"."""
    if c not in files and not c.startswith(TRACK_LOAD_TREES):
        return {}
    kind, todo = {c: "direct"}, [c]
    while todo:
        t = todo.pop(0)
        for s, text in files.items():
            if s == c or s == t:
                continue
            how = _track_loads(text, t, wrapper)
            if how is None:
                continue
            k = "run" if (how == "run" or s == wrapper or kind[t] == "run") else "direct"
            if kind.get(s) == "direct" or kind.get(s) == k:
                continue
            kind[s] = k
            todo.append(s)
    del kind[c]
    return kind


def _track_loader_names(path):
    """The naming strings of a loader script: its own names (_track_names_of without alias names — a part's
    alias names are the wrapper's, which the wrapper node carries) minus a bare extensionless basename (`prdt`
    would match every test), plus its compound stem."""
    base = path.rsplit("/", 1)[-1]
    ns = {n for n in _track_names_of(path, aliases=False) if not (n == base and "." not in base)}
    return ns, _track_stem_re(path)


# CLI run record (T-1641). A test may run a command only through a hook or a GUI IPC path that runs the CLI:
# nothing in its text names the CLI, and its reads in the vitest worker never touch the body. The test-read map
# records the commands every CLI run below the test ran (kind "c", T-1584), so a change the CLI runs selects
# the tests recorded running a reached command: every recorded command when the change is not attributable (the
# body's own shared code, a part, a module the body loads), else a reached one or "*". Only ADDS — a record
# older than the test text still adds; skipping stays with _track_cli_keeps.
def _track_cmd_hit(entry, reach):
    """`reach` = None (every command) or the reached command names; the test's record of commands ran one."""
    c = entry.get("c") if entry else None
    if not c:
        return False
    return reach is None or "*" in c or bool(set(c) & set(reach))


# Command-scoped selection (T-1584). Most tests exec the CLI through `scripts/prdt`, so naming the
# wrapper selected ~140 test files for ANY change to the CLI body. For an alias entry with "cli": the
# diff's changed lines are mapped to the top-level functions and constants that hold them, every function
# that references one of those (transitively) is reached, and so is each command whose `main()` parser
# block references a reached name. A test that runs the CLI only through the wrapper (its text names
# the wrapper, or it was seen to copy/read the body) then runs only when a command it was RECORDED running
# (test-read map "c", T-1584 QA d-v117-t1584-qa1: a text guess missed `exec python3 "$0" features …`) is
# reached; with no usable record (none, older than the test's text, nothing or "*" recorded) it runs.
# Its text only adds: a reached command it names, a reached function it calls in-process.
# Every command is reached — the old file-level selection — when the change is not attributable:
# module-level statements, an import-time call, main()'s shared dispatch code, or a body that does not
# parse. A test whose text names the body itself (`prdt_cli`, `prdtSource`) reads its text: it always runs.
def _track_diff_lines(wt, base_sha, path):
    """(old line numbers, new line numbers) the diff base..HEAD changes in `path`, or None when git
    cannot say. A pure insertion marks no old line, a pure deletion no new line."""
    r = _tgit(["diff", "-U0", "--no-color", "--no-ext-diff", base_sha, "HEAD", "--", path], wt)
    if r.returncode != 0:
        return None
    old, new = set(), set()
    for m in re.finditer(r"(?m)^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", r.stdout):
        a, b, c, d = int(m[1]), int(m[2] or 1), int(m[3]), int(m[4] or 1)
        old.update(range(a, a + b))
        new.update(range(c, c + d))
    return old, new


def _track_py_names(node):
    import ast
    return {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}


def _track_names_cli_part(tree):
    """Every reference to the part loader `_cli_part` in `tree` (a name or an attribute)."""
    import ast
    return [x for x in ast.walk(tree) if (isinstance(x, ast.Name) and x.id == "_cli_part")
            or (isinstance(x, ast.Attribute) and x.attr == "_cli_part")]


def _track_cli_reach(old_src, new_src, old_lines, new_lines, parts=None):
    """(commands, names) a change to the CLI body reaches. `commands` = the top-level command names
    whose code the change reaches, or None = every command (not attributable); `names` = the top-level
    functions and constants reached, for tests that call them in-process. `parts` (T-1585) = {name: source}
    of the per-command parts the new body executes at its `_cli_part("<name>")` calls: their top-level code
    counts as if it sat at the call, so a body change still reaches the commands defined there; a called part
    missing from `parts` or not parsing reaches every command."""
    import ast
    try:
        trees = [(ast.parse(old_src), old_lines), (ast.parse(new_src), new_lines)]
    except (SyntaxError, ValueError, TypeError):
        return None, set(), set()

    def is_main(n):
        return isinstance(n, ast.FunctionDef) and n.name == "main"

    def blocks_of(main):
        """[(command or None, stmt)] — a parser block is `p = sub.add_parser("<cmd>", …)` and the
        `p.<call>(…)` statements after it; every other statement (None) is shared dispatch code."""
        out, cur, var = [], None, None
        for s in main.body:
            v = s.value if isinstance(s, (ast.Assign, ast.Expr)) else None
            if (isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name)
                    and isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute) and v.func.attr == "add_parser"
                    and v.args and isinstance(v.args[0], ast.Constant) and isinstance(v.args[0].value, str)):
                cur, var = v.args[0].value, s.targets[0].id
            elif not (cur and isinstance(s, ast.Expr) and isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute)
                      and isinstance(v.func.value, ast.Name) and v.func.value.id == var):
                cur = None
            out.append((cur, s))
        return out

    def first(n):
        return min([n.lineno] + [d.lineno for d in getattr(n, "decorator_list", [])])

    def import_time_names(n):
        """Names a call evaluated at import time can reach: assignment values, decorators, defaults, class bodies."""
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            parts = n.decorator_list + n.args.defaults + [d for d in n.args.kw_defaults if d is not None]
        elif isinstance(n, ast.ClassDef):
            parts = n.decorator_list + n.bases + [k.value for k in n.keywords]
            parts += [p for s in n.body for p in import_time_parts_cls(s)]
        elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            parts = [n.value] if n.value is not None else []
        else:
            parts = []
        return {x for p in parts if any(isinstance(c, ast.Call) for c in ast.walk(p)) for x in _track_py_names(p)}

    def import_time_parts_cls(s):
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return s.decorator_list + s.args.defaults
        return [s]

    def targets(n):
        ts = n.targets if isinstance(n, ast.Assign) else [n.target]
        return {x.id for t in ts for x in ast.walk(t) if isinstance(x, ast.Name)}

    changed, cmds_changed, every = set(), set(), False
    for tree, lines in trees:
        if not lines:
            continue
        for i, n in enumerate(tree.body):
            lo, hi = first(n), n.end_lineno
            if not any(lo <= ln <= hi for ln in lines):
                continue
            if is_main(n):
                hit = set()
                for cmd, s in blocks_of(n):
                    if any(first(s) <= ln <= s.end_lineno for ln in lines):
                        hit.add(id(s))
                        if cmd is None:
                            every = True
                        else:
                            cmds_changed.add(cmd)
                body_lo = first(n.body[0])
                if any(lo <= ln < body_lo for ln in lines):    # the def line, decorators, docstring
                    every = True
            elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                changed.add(n.name)
            elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and targets(n):
                changed |= targets(n)
            elif isinstance(n, (ast.Import, ast.ImportFrom)):
                al = [a for a in n.names if any(a.lineno <= ln <= a.end_lineno for ln in lines)] or n.names
                changed |= {(a.asname or a.name).split(".")[0] for a in al}
            elif i == 0 and isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant):
                changed.add("__doc__")
            else:
                every = True
    tree = trees[1][0]
    nodes, inlined = [], set()
    for n in tree.body:
        c = n.value if isinstance(n, ast.Expr) else None
        if (parts is not None and isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id == "_cli_part"
                and len(c.args) == 1 and not c.keywords and isinstance(c.args[0], ast.Constant)
                and isinstance(c.args[0].value, str) and n.col_offset == 0):
            try:
                part_tree = ast.parse(parts[c.args[0].value])
            except (KeyError, SyntaxError, ValueError, TypeError):
                return None, set(), set()
            if any(_track_names_cli_part(part_tree)):
                return None, set(), set()       # a part that loads a part: not inlined, so not attributable
            nodes += part_tree.body
            inlined.add(id(c.func))
        nodes.append(n)     # the call itself runs at import: a change to the loader reaches every command
    # T-1585 QA d-v117-t1585-qa6: only a literal, top-level `_cli_part("x")` is inlined above. Any other use of
    # the loader in the body (in a loop, under `if`, inside a function, with a variable, passed by name) hides
    # that part's code from the graph, so the change reaches every command.
    if any(id(x) not in inlined for x in _track_names_cli_part(tree)):
        return None, set(), set()
    refs, import_time, main = {}, set(), None
    for n in nodes:
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            continue
        if is_main(n):
            main = n
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            refs.setdefault(n.name, set()).update(_track_py_names(n))
        elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and targets(n):
            for t in targets(n):
                refs.setdefault(t, set()).update(_track_py_names(n))
        else:
            import_time.update(_track_py_names(n))      # any other module-level statement runs at import
        import_time.update(import_time_names(n))
    users = {}
    for name, rs in refs.items():
        for r in rs:
            if r != name:
                users.setdefault(r, set()).add(name)
    reached, todo = set(changed), list(changed)
    while todo:
        for u in users.get(todo.pop(), ()):
            if u not in reached:
                reached.add(u)
                todo.append(u)
    if import_time & reached:
        every = True
    commands = set(cmds_changed)
    if main is not None:
        for cmd, s in blocks_of(main):
            hit = _track_py_names(s) & reached
            if hit and cmd is None:
                every = True
            elif hit:
                commands.add(cmd)
    elif reached or cmds_changed:
        every = True
    every_cmd = {c for c, _s in blocks_of(main) if c} if main is not None else set()
    return (None if every else commands), reached, every_cmd


def _track_cli_scope(wt, base_sha, path):
    """(commands or None, reached names, every command name) for a changed CLI body; (None, set(), set())
    — every command — when either side cannot be read. The new body's parts (prdt_cmd/<name>.py beside it,
    T-1585) are read from the worktree; one that cannot be read reaches every command."""
    old = _tgit(["show", f"{base_sha}:{path}"], wt)
    lines = _track_diff_lines(wt, base_sha, path)
    try:
        new = (Path(wt) / path).read_text(encoding="utf-8")
    except OSError:
        return None, set(), set()
    if old.returncode != 0 or lines is None:
        return None, set(), set()
    parts = {}
    for name in re.findall(r'(?m)^_cli_part\("([A-Za-z0-9_]+)"\)', new):
        try:
            parts[name] = (Path(wt) / path).parent.joinpath("prdt_cmd", name + ".py").read_text(encoding="utf-8")
        except OSError:
            pass
    return _track_cli_reach(old.stdout, new, *lines, parts)


def _track_cli_direct(c, al, ns, stem, text):
    """The test names the body itself (not only its wrapper), or reads its whole text."""
    own = ns - set(al["names"])
    return (any(n in text for n in own) or (stem is not None and stem.search(text) is not None)
            or any(r in text for r in al.get("reads", ())))


def _track_cli_ran(entry, h):
    """The commands a test was recorded running (its last green traced run), or None when there is no
    usable record: no entry, a map written before commands were recorded, a record of other test text than
    `h` (the file changed since), no command recorded at all, or the body loaded in-process ("*")."""
    if not entry or entry.get("c") is None or not h or entry.get("h") != h:
        return None
    c = entry["c"]
    return None if not c or "*" in c else c


def _track_cli_keeps(text, scope, ran):
    """Does a test that runs the CLI only through its wrapper run code the change reaches? The commands it
    ran come from the record (`ran`, _track_cli_ran); without a usable record it always runs. With one, it
    runs when every command is reached or a command it ran is reached. Its text can only ADD: a reached
    command it names, or a reached function it calls in-process — never the reason it is skipped."""
    commands, reached, every_cmd = scope
    if commands is None or ran is None:
        return True
    named = {c for c in every_cmd
             if re.search(r"""['"`]""" + re.escape(c) + r"""(?=['"`\s])""", text)
             or re.search(r"\bprdt\s+" + re.escape(c) + r"(?![\w-])", text)}
    if (set(ran) | named) & commands:
        return True
    return bool(set(re.findall(r"[A-Za-z_]\w*", text)) & (reached - {"main"}))


# Directory scanners (T-1268): a test that lists a SOURCE directory (readdir / walk / glob) is reached by no
# import and no name, so a change there lands green. A land whose diff touches a package ALWAYS runs that
# package's declared scanner tests, whatever the derivation found — the list lives in this one file, kept
# honest by test/scripts/directory-scanner-list.test.ts. Shape: {"packages": {<pkg dir, repo-relative>:
# {"scans": [paths whose change triggers the list], "tests": [<pkg>-relative test files], "exempt": {...}}}}.
TRACK_SCANNER_LIST = "packages/core/config/directory-scanners.json"


def _track_scanner_list(wt):
    """{pkg dir: {"scans": [...], "tests": [...]}} read from the merged tree; {} when the tree declares none."""
    f = Path(wt) / TRACK_SCANNER_LIST
    if not f.is_file():
        return {}
    d = read_json(f)
    pk = d.get("packages") if isinstance(d, dict) else None
    if not isinstance(pk, dict):
        _track_die(msg(load_messages(), "track.error.scanner_unreadable", file=TRACK_SCANNER_LIST))
    out = {}
    for k, v in pk.items():
        if not (isinstance(v, dict) and isinstance(v.get("scans"), list) and isinstance(v.get("tests"), list)):
            _track_die(msg(load_messages(), "track.error.scanner_entry", file=TRACK_SCANNER_LIST, key=k))
        out[k] = {"scans": [str(x).strip("/") for x in v["scans"]], "tests": [str(x) for x in v["tests"]]}
    return out


# Test-read map (T-1286): the scanner list and the aliases above are kept by hand, and a read shape
# their regexes do not know (QA d-v115-t1268-qa3: `readdirSync(path.join(ROOT, 'config'))`) still landed
# green. So every land's test run (relevant set or whole suite) loads this tracer into the vitest
# workers through NODE_OPTIONS: it records, per test file, the repo paths that file's tests read
# (f = a file read / stat / exists · d = a directory listed · t = a tree listed or copied recursively).
# A green run merges what it saw into $PRDT_HOME/run/tracks/<repo key>/test-read-map.json, and the next
# land adds every test whose recorded reads its diff touches. The map only ADDS to the import / name /
# list selection: a missing, unreadable or stale map selects exactly what that selection does.
# Not seen: reads made by a child process a test spawns (the prdt CLI, a hook script) — those stay
# with the name / alias / list routes. Seen for children (T-1584): the prdt command each spawned CLI ran
# (kind "c", written by the CLI itself — _trace_cmd), and per entry the test file's content hash ("h"),
# so a record older than the test's current text is never used to skip it.
TRACK_TEST_MAP = "test-read-map.json"
TRACK_FS_TRACER = r"""'use strict'
// prdt test-read trace (T-1286) — written by `prdt track merge`, loaded by `--require` via NODE_OPTIONS.
// The output dir and repo root are baked in, not read from env: turbo's strict env mode passes
// NODE_OPTIONS to its tasks but drops undeclared variables.
;(() => {
  const OUT = __PRDT_TRACE_OUT__, ROOT = __PRDT_TRACE_ROOT__
  const wt = require('worker_threads')
  if (!process.send && wt.isMainThread) {
    // the runner, not a test worker (vitest runs test files in forks with IPC, or threads). Hand this file
    // to every process it forks through execArgv too: a fork wrapper may drop NODE_OPTIONS (core's own
    // isolation rules do, when a test runs vitest inside a test).
    const cp = require('child_process'), self = __filename, f = cp.fork
    if (typeof f !== 'function' || f.__prdtFsTrace) return
    const w = function (modulePath, args, options) {
      let a = args, op = options
      if (!Array.isArray(a)) { op = a == null ? op : a; a = [] }
      const opts = Object.assign({}, op || {})
      const ea = opts.execArgv || process.execArgv
      if (!ea.includes(self)) opts.execArgv = [...ea, '--require', self]
      return f.call(this, modulePath, a, opts)
    }
    w.__prdtFsTrace = true
    cp.fork = w
    try { require('module').syncBuiltinESMExports() } catch {}
    return
  }
  const fs = require('fs'), path = require('path'), url = require('url')
  if (fs.__prdtFsTrace) return
  fs.__prdtFsTrace = true
  const o = { openSync: fs.openSync, writeSync: fs.writeSync, realpathSync: fs.realpathSync }
  let real = ROOT
  try { real = o.realpathSync(ROOT) } catch {}
  const roots = [...new Set([ROOT, real])].map((r) => r.replace(/\/+$/, '') + '/')
  const rel = (abs) => { for (const r of roots) if (abs.startsWith(r)) return abs.slice(r.length); return null }
  const seen = new Set()
  let fd = -1
  const note = (kind, p) => {
    try {
      const st = globalThis.__vitest_worker__          // vitest sets .filepath to the test file it runs
      const tf = st && st.filepath
      if (!tf || p == null || typeof p === 'number') return
      const s = typeof p === 'string' ? p : p instanceof URL ? url.fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : null
      if (!s) return
      const r = rel(path.resolve(s)), t = rel(tf)
      if (!r || t == null || r === '.git' || r.startsWith('.git/') || r.includes('node_modules')) return
      const key = t + '\0' + kind + '\0' + r
      if (seen.has(key)) return
      seen.add(key)
      if (fd < 0) fd = o.openSync(path.join(OUT, process.pid + '-' + wt.threadId + '.jsonl'), 'a')
      o.writeSync(fd, JSON.stringify([t, kind, r]) + '\n')
    } catch {}
  }
  // T-1636: per-test-file wall time, whatever reporter vitest runs (vitest 4 picks a silent `agent` reporter
  // under an agent shell). A worker polls the file it runs and appends [file, first seen, last seen] to a
  // .dur file at most once a second (a worker killed at the end of its file loses under a second).
  try {
    let cur = null, wrote = 0, dfd = -1
    const flush = () => {
      if (!cur) return
      try {
        if (dfd < 0) dfd = o.openSync(path.join(OUT, process.pid + '-' + wt.threadId + '.dur'), 'a')
        o.writeSync(dfd, JSON.stringify([cur.f, cur.t0, Date.now()]) + '\n')
        wrote = Date.now()
      } catch {}
    }
    const tick = () => {
      const st = globalThis.__vitest_worker__, tf = st && st.filepath, r = tf ? rel(tf) : null
      if (cur && (r == null || r !== cur.f)) { flush(); cur = null }
      if (!cur && r != null) { cur = { f: r, t0: Date.now() }; wrote = 0 }
      if (cur && Date.now() - wrote >= 1000) flush()
    }
    const iv = setInterval(tick, 100)
    if (iv.unref) iv.unref()
    process.on('exit', () => { try { tick(); flush() } catch {} })
  } catch {}
  const recursive = (a) => !!(a && typeof a === 'object' && a.recursive)
  const wrap = (obj, name, kindOf) => {
    const f = obj && obj[name]
    if (typeof f !== 'function') return
    const w = function (p, a) { note(kindOf(a), p); return f.apply(this, arguments) }
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(f))
    obj[name] = w
  }
  const file = () => 'f', listing = (a) => (recursive(a) ? 't' : 'd'), copy = (a) => (recursive(a) ? 't' : 'f')
  for (const n of ['readFileSync', 'readFile', 'existsSync', 'exists', 'statSync', 'stat', 'lstatSync', 'lstat',
    'accessSync', 'access', 'openSync', 'open', 'createReadStream', 'copyFileSync', 'copyFile', 'realpathSync', 'realpath'])
    wrap(fs, n, file)
  for (const n of ['readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(fs, n, listing)
  for (const n of ['cpSync', 'cp']) wrap(fs, n, copy)
  const pr = fs.promises
  for (const n of ['readFile', 'stat', 'lstat', 'access', 'open', 'copyFile', 'realpath']) wrap(pr, n, file)
  for (const n of ['readdir', 'opendir']) wrap(pr, n, listing)
  wrap(pr, 'cp', copy)
  // T-1584: every process a test spawns carries PRDT_TRACE_CMD = [[trace dir, test file], …], so a prdt CLI
  // run anywhere below it (`sh -c 'exec python3 "$0" features …'`, a hook, an explicit env) records its
  // command. A test that itself runs under another traced test (a nested vitest or land) adds its pair to
  // the inherited ones: the command is credited to both.
  const cp = require('child_process')
  const cmdEnv = () => {
    let pairs = []
    try { const v = JSON.parse(process.env.PRDT_TRACE_CMD || '[]'); if (Array.isArray(v)) pairs = v } catch {}
    const st = globalThis.__vitest_worker__, tf = st && st.filepath, t = tf ? rel(tf) : null
    if (t != null && !pairs.some((p) => Array.isArray(p) && p[0] === OUT && p[1] === t)) pairs = [...pairs, [OUT, t]]
    return pairs.length ? { PRDT_TRACE_CMD: JSON.stringify(pairs) } : null
  }
  // A spawn whose argv rebuilds the child's environment (`env -i`, `env -u X`, `env -`, `exec -c`) drops
  // PRDT_TRACE_CMD below it, so the CLI there can never record itself. Fail safe: credit "*" (any command
  // may have run) to every traced test this process sits under. An explicit env OBJECT is not that case:
  // the wrapper below injects the variable into it.
  const REBUILDS_ENV = /(?:^|[^\w.-])env\s+-|\bexec\s+-[a-zA-Z]*c/
  const markAll = (a, n) => {
    try {
      const argv = TAKES_ARGS.has(n) && Array.isArray(a[1]) ? a[1] : []
      if (!REBUILDS_ENV.test([typeof a[0] === 'string' ? a[0] : '', ...argv.filter((x) => typeof x === 'string')].join(' '))) return
      const add = cmdEnv()
      if (!add) return
      const line = (test) => JSON.stringify([test, 'c', '*']) + '\n'
      for (const pr of JSON.parse(add.PRDT_TRACE_CMD)) {
        if (!Array.isArray(pr) || typeof pr[0] !== 'string') continue
        const f = o.openSync(path.join(pr[0], 'env-' + process.pid + '-' + wt.threadId + '.jsonl'), 'a')
        try { o.writeSync(f, line(pr[1])) } finally { fs.closeSync(f) }
      }
    } catch {}
  }
  const TAKES_ARGS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork'])
  for (const n of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const f = cp[n]
    if (typeof f !== 'function') continue
    const w = function (...a) {
      markAll(a, n)
      try {
        const add = cmdEnv()
        if (add) {
          const i = TAKES_ARGS.has(n) && (Array.isArray(a[1]) || (a[1] == null && a.length > 2)) ? 2 : 1
          const o = a[i], isOpts = !!o && typeof o === 'object' && !Array.isArray(o)
          const opts = Object.assign({}, isOpts ? o : {})
          opts.env = Object.assign({}, opts.env || process.env, add)
          if (isOpts || (o == null && i < a.length)) a[i] = opts
          else a.splice(i, 0, opts)                       // absent, or a callback where the options go
        }
      } catch {}
      return f.apply(this, a)
    }
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(f))
    cp[n] = w
  }
  try { require('module').syncBuiltinESMExports() } catch {}   // `import { readFileSync } from 'node:fs'` too
})()
"""


def _track_trace_env(wt):
    """(env, trace dir) for a traced test run: a private temp dir holding the tracer and its output."""
    import tempfile
    d = Path(tempfile.mkdtemp(prefix="prdt-fs-trace-"))
    tracer = d / "prdt-fs-trace.cjs"
    with open(tracer, "x", encoding="utf-8") as fh:
        fh.write(TRACK_FS_TRACER.replace("__PRDT_TRACE_OUT__", json.dumps(str(d)))
                 .replace("__PRDT_TRACE_ROOT__", json.dumps(str(Path(wt).resolve()))))
    env = dict(os.environ)
    env["NODE_OPTIONS"] = (env.get("NODE_OPTIONS", "") + f' --require "{tracer}"').strip()
    return env, d


def _track_test_map_read(code):
    """({test path: {"f","d","t": set}}, note). Missing or unreadable → ({}, why) — the selection is then
    exactly the import / name / list one."""
    p = _track_run_dir(code) / TRACK_TEST_MAP
    if not p.is_file():
        return {}, msg(load_messages(), "track.map.note_none")
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        tests = d["tests"] if isinstance(d, dict) and d.get("schema") == 1 else None
        if not isinstance(tests, dict):
            raise ValueError
    except (OSError, ValueError, KeyError):
        return {}, msg(load_messages(), "track.map.note_unreadable")
    out = {}
    for t, e in tests.items():
        if isinstance(e, dict):
            vals = [e.get(k, []) for k in ("f", "d", "t")]
            if not all(isinstance(v, list) for v in vals):
                return {}, msg(load_messages(), "track.map.note_unreadable")
            out[t] = {k: {x for x in v if isinstance(x, str)} for k, v in zip(("f", "d", "t"), vals)}
            # T-1584: the commands the test ran and its text's hash — absent or malformed = no record
            c, h = e.get("c"), e.get("h")
            out[t]["c"] = {x for x in c if isinstance(x, str)} if isinstance(c, list) else None
            out[t]["h"] = h if isinstance(h, str) else None
    return out, msg(load_messages(), "track.map.note_ok", n=len(out), updated=d.get("updated", "?"))


def _track_test_hash(p):
    """sha256 of a test file's bytes, or None when it cannot be read."""
    try:
        return hashlib.sha256(Path(p).read_bytes()).hexdigest()
    except OSError:
        return None


def _track_trace_hit(entry, c):
    """A changed repo path the test was seen to reach: read it, listed its folder, or walked a tree above it."""
    if c in entry["f"]:
        return True
    if "/" in c and c.rsplit("/", 1)[0] in entry["d"]:
        return True
    return any(c == t or c.startswith(t + "/") for t in entry["t"])


def _track_test_map_update(code, wt, trace_dir, ran):
    """Merge a GREEN run's trace into the map: each traced test file's entry is replaced by what it read
    this run; a test file in `ran` with no trace line read nothing in the repo. A run that left no trace at
    all (no vitest worker ran, or the tracer could not attach) changes nothing."""
    try:
        seen = {}
        for f in sorted(Path(trace_dir).glob("*.jsonl")):
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    t, k, p = json.loads(line)
                except ValueError:
                    continue      # a worker killed mid-write leaves a torn last line
                if k in ("f", "d", "t", "c") and isinstance(t, str) and isinstance(p, str):
                    seen.setdefault(t, {"f": set(), "d": set(), "t": set(), "c": set()})[k].add(p)
        if not seen:
            print(msg(load_messages(), "track.map.no_reads"))
            return
        tests, _ = _track_test_map_read(code)
        for t in ran:
            tests[t] = {"f": set(), "d": set(), "t": set(), "c": set()}
        tests.update(seen)
        tests = {t: e for t, e in tests.items() if (Path(wt) / t).is_file()}
        for t in set(ran) | set(seen):        # T-1584: what this run saw belongs to the test text it ran
            if t in tests:
                tests[t]["h"] = _track_test_hash(Path(wt) / t)

        def row(e):
            r = {k: sorted(e[k]) for k in ("f", "d", "t")}
            if e.get("c") is not None and e.get("h"):
                r["c"], r["h"] = sorted(e["c"]), e["h"]
            return r
        home = prdt_home()
        home.mkdir(parents=True, exist_ok=True)
        state_write(home, _track_run_dir(code) / TRACK_TEST_MAP, json.dumps({
            "schema": 1, "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "tests": {t: row(e) for t, e in sorted(tests.items())},
        }, ensure_ascii=False) + "\n")
        print(msg(load_messages(), "track.map.recorded", seen=len(seen), total=len(tests)))
    except Exception as e:     # the tests are green; a map that could not be written must not stop the land
        print(msg(load_messages(), "track.map.not_updated", kind=type(e).__name__, err=e))


def _track_pkg_extra_steps(pkg):
    """Commands the package's own `test` script runs besides vitest (`vitest run && node test/x.mjs`)."""
    pj = read_json(Path(pkg) / "package.json")
    t = pj.get("scripts", {}).get("test") if isinstance(pj, dict) and isinstance(pj.get("scripts"), dict) else None
    if not isinstance(t, str):
        return []
    return [seg.strip() for seg in t.split("&&") if seg.strip() and not re.match(r"vitest(\s|$)", seg.strip())]


def _track_merge_changed(wt, base_sha):
    """Paths the merged diff base..HEAD touches, both sides of a rename and deleted paths included: a test that
    loads a deleted or renamed-away module breaks, so the old path selects too (T-1641)."""
    r = _tgit(["diff", "--name-only", "--no-renames", base_sha, "HEAD"], wt)
    return [x for x in r.stdout.splitlines() if x]


def _track_relevant_set(wt, base_sha, changed, tmap=None, skip_gui=False):
    """([(pkg, vbin, [files], extras_due)], covered, counts, has_pkgs, fallback) — the union per vitest package.
    A package the diff touches always carries its declared directory-scanner tests (TRACK_SCANNER_LIST) in
    `files`, and `extras_due` = a file under the package changed, so its extra test steps run even when
    `files` is empty. `fallback` = {pkg: [changed files whose reach into that package's tests is unknown]}:
    those packages run their whole test command. `tmap` (T-1286) = the test-read map: a test whose
    recorded reads the diff touches joins `files` too."""
    pkgs = _track_vitest_pkgs(wt)
    if skip_gui:    # T-1813: the deferred GUI package is not part of this merge's tests
        pkgs = [p for p in pkgs if (read_json(Path(p) / "package.json") or {}).get("name") != TRACK_GUI_PKG]
    scanners = _track_scanner_list(wt)
    tmap = tmap or {}
    wt_res = Path(wt).resolve()
    plan, named_any, tot, fallback = [], set(), {"changed_tests": 0, "importers": 0, "naming": 0, "scanners": 0, "traced": 0}, {}
    names = {c: _track_names_of(c) for c in changed}
    stems = {c: _track_stem_re(c) for c in changed}
    # T-1584: a CLI body's wrapper names and recorded reads select by command, not by file
    cli = {c: (al, _track_cli_scope(wt, base_sha, c)) for c in changed for al in TRACK_RELEVANT_ALIASES
           if al.get("cli") and fnmatch.fnmatchcase(c, al["glob"])}
    tot["cli_skipped"] = 0
    # T-1641: the scripts that load each changed file (load closure), and the commands a change the CLI runs reaches
    wrapper = next((al.get("wrapper") for al in TRACK_RELEVANT_ALIASES if al.get("cli")), None)
    lfiles = _track_load_files(wt) if any(c.startswith(TRACK_LOAD_TREES) for c in changed) else {}
    closure = {c: _track_load_closure(lfiles, c, wrapper) for c in changed}
    lnames = {c: [(*_track_loader_names(s), k) for s, k in sorted(cl.items())] for c, cl in closure.items()}
    cli_globs = [al["glob"] for al in TRACK_RELEVANT_ALIASES if al.get("cli")]
    reach = {}
    for c in changed:
        if c in cli:
            reach[c] = cli[c][1][0]
        elif any(fnmatch.fnmatchcase(s, g) for s in closure[c] for g in cli_globs):
            reach[c] = None
    for c, (_al, sc) in cli.items():
        print(msg(load_messages(), "track.relevant.reach", path=c, what=msg(load_messages(), "track.relevant.reach_all") if sc[0] is None else
                  msg(load_messages(), "track.relevant.reach_cmds", cmds=", ".join(sorted(sc[0])) or msg(load_messages(), "track.none"))), flush=True)
    for pkg in pkgs:
        vbin = _track_vitest_bin(pkg, wt)
        if vbin is None:
            _track_die(msg(load_messages(), "track.error.no_vitest", pkg=pkg, wt=wt))
        alltests = _track_vitest_list(vbin, pkg, [])
        changed_abs = {str((Path(wt) / c).resolve()) for c in changed}
        rel_hits = set(_track_vitest_list(vbin, pkg, ["--changed", base_sha]))
        own = {t for t in alltests if str(Path(t).resolve()) in changed_abs}
        naming, named_here, skipped = set(), set(), set()

        def entry_of(t):
            try:
                return tmap.get(Path(t).resolve().relative_to(wt_res).as_posix())
            except ValueError:
                return None

        def ran_of(t, raw):
            return _track_cli_ran(entry_of(t), hashlib.sha256(raw).hexdigest()) if cli else None
        for t in alltests:
            try:
                raw = Path(t).read_bytes()
            except OSError:
                continue
            text = raw.decode("utf-8", errors="replace")
            for c, ns in names.items():
                named = any(n in text for n in ns) or (stems[c] is not None and stems[c].search(text) is not None)
                via = {k for lns, lst, k in lnames[c] if any(n in text for n in lns) or (lst is not None and lst.search(text))}
                if not named and not via:
                    continue
                if c in cli and not (named and _track_cli_direct(c, cli[c][0], ns, stems[c], text)) and "direct" not in via \
                        and not _track_cli_keeps(text, cli[c][1], ran_of(t, raw)):
                    skipped.add(t)
                    continue
                naming.add(t)
                named_here.add(c)
        named_any |= named_here
        mapped = set()
        for c in changed:
            for al in TRACK_RELEVANT_ALIASES:
                if fnmatch.fnmatchcase(c, al["glob"]):
                    mapped.add(c)
                    for suf in al["tests"]:
                        naming.update(t for t in alltests if Path(t).as_posix().endswith("/" + suf))
        named_any |= mapped
        unknown = [c for c in changed if c not in named_here and c not in mapped
                   and any(c.startswith(d) for d in TRACK_READ_DIRS)
                   and str((Path(wt) / c).resolve()).startswith(str(Path(pkg).resolve()) + os.sep)]
        if unknown:
            fallback[pkg] = unknown
        traced = set()
        for t in alltests:
            entry = entry_of(t)
            hits = [c for c in changed if entry and _track_trace_hit(entry, c)]
            if any(c in cli for c in hits) and t not in naming:
                try:
                    raw = Path(t).read_bytes()
                except OSError:
                    raw = b""
                text = raw.decode("utf-8", errors="replace")
                kept = [c for c in hits if c not in cli or _track_cli_direct(c, cli[c][0], names[c], stems[c], text)
                        or _track_cli_keeps(text, cli[c][1], ran_of(t, raw))]
                if len(kept) < len(hits):
                    skipped.add(t)
                hits = kept
            hits += [c for c in changed if c in reach and c not in hits and _track_cmd_hit(entry, reach[c])]
            if hits:
                traced.add(t)
                named_any.update(hits)
        importers = rel_hits - own
        derived = (own | rel_hits | naming | traced) & set(alltests)
        pkg_rel = pkg.relative_to(wt).as_posix() if pkg != Path(wt) else "."
        under = lambda c, d: d == "." or c == d or c.startswith(d + "/")
        always = set()
        sc = scanners.get(pkg_rel)
        if sc and any(under(c, d) for c in changed for d in sc["scans"]):
            for t in sc["tests"]:
                hit = [a for a in alltests if Path(a).resolve() == (pkg / t).resolve()]
                if not hit:
                    _track_die(msg(load_messages(), "track.error.scanner_not_test", file=TRACK_SCANNER_LIST, pkg=pkg_rel, test=t))
                always.add(hit[0])
        extras_due = any(under(c, pkg_rel) for c in changed)
        files = sorted(derived | always)
        tot["cli_skipped"] += len(skipped - set(files))
        tot["changed_tests"] += len(own)
        tot["importers"] += len(importers - naming)
        tot["naming"] += len(naming - own - rel_hits)
        tot["traced"] += len(traced - own - rel_hits - naming)
        tot["scanners"] += len(always - derived)
        if files or unknown or extras_due:
            plan.append((pkg, vbin, files, extras_due))
    covered = {c for c in changed if c in named_any}
    return plan, covered, tot, bool(pkgs), fallback


def _track_closes_lane(root, tid):
    """(closes: bool, note) — the land makes the last open impl ticket of a gate lane done.
    Lane membership is `prdt_lanes.lanes_for` (the one computation `prdt schedule` renders)."""
    try:
        tickets = _schedule_tickets(Path(root))
        row = tickets.get(tid, (None, None))[0]
        if row is None or row["type"] != "impl" or row["status"] != "open":
            return False, ""
        for line in gate_lines(root):
            for lane in lanes_for(root, line):
                if lane.get("besteffort") or tid not in lane["tickets"]:
                    continue
                others = [t for t in lane["tickets"] if t != tid and tickets[t][0]["type"] == "impl"
                          and tickets[t][0]["status"] == "open"]
                if not others:
                    return True, f"closes lane {lane['name']}"
                return False, ""
        return False, ""
    except Exception as e:   # a broken lane read must not stop the land — say so, keep the cheap default
        return False, f"lane check unavailable ({type(e).__name__}) — relevant set only"



def _track_suite_slot(root):
    """T-1812: a whole-suite merge is a full test suite START — the subprocess it runs is no Bash call
    prdt-suite-gate.sh sees, so the merge asks the same gate (its suites count, `suites_max`, T-1248
    yield) before it locks or merges anything; held → refused with the wait instruction."""
    held, _why = suite_slot_over(root)
    if held:
        _track_die(msg(load_messages(), "track.error.suite_slot"))


def cmd_track_merge(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    # T-784 (F1, security pass): the land target is an explicit PO flag on
    # THIS invocation, never `branch.<branch>.prdtbase` — that git config
    # lives in the code repo's shared config, which a worker's own git calls
    # inside the worktree can rewrite (`git config branch.track/T-NNN.prdtbase
    # main`); land trusted it, so a worker could redirect a plain `land` to
    # fast-forward `main` with no PO consent. Default with no `--base` is
    # always `dev`; landing to `main` (the patch-cycle hotfix path, `prdt
    # track open --base main`) now takes `--base main` again at land time,
    # a deliberate PO act — `_track_base`/config stays read-only advisory
    # info for `review`, never a land decision input.
    # T-833: with no `--base`, the PO-side open record (never git config) may
    # REFUSE — a track cut from main, or a record that cannot be trusted — but
    # never picks main itself.
    if not args.base:
        rec = _track_record_read(code, tid, branch)
        if rec == "main":
            _track_die(msg(load_messages(), "track.error.cut_from_main"))
        if rec is TRACK_RECORD_BAD:
            _track_die(msg(load_messages(), "track.error.record_bad", tid=tid, path=_track_record_path(code, tid)))
    base = args.base or "dev"
    bref, tref = f"refs/heads/{base}", f"refs/heads/{branch}"   # T-915: never a bare name a tag can shadow
    st = _tgit(["status", "--porcelain"], wt)
    if st.returncode != 0 or st.stdout.strip():
        _track_die(msg(load_messages(), "track.error.uncommitted_merge", wt=wt, branch=branch))
    explicit = bool((isinstance(args.test, str) and args.test.strip())
                    or isinstance(_track_cfg(root).get("test"), str) and _track_cfg(root).get("test").strip())
    test = _track_test_cmd(root, wt, args.test)
    full = bool(getattr(args, "full", False))
    closes, lane_note = (False, "") if explicit or full else _track_closes_lane(root, tid)
    # No vitest package = no relevant set to derive: the whole command is all there is.
    no_vitest = not (explicit or full or closes) and not _track_vitest_pkgs(wt)
    whole = explicit or full or closes or no_vitest
    if whole and test is None:
        _track_die(msg(load_messages(), "track.error.no_test_cmd"))
    if no_vitest:
        lane_note = msg(load_messages(), "track.lane.no_vitest")
    failed_setup = _track_setup_failed_read(code, tid)
    if failed_setup is not None:
        if getattr(args, "setup_done", False):
            _track_setup_failed_clear(code, tid)
        else:
            cmd = failed_setup or _track_setup_cmd(root, wt) or msg(load_messages(), "track.setup_cmd_fallback")
            _track_die(msg(load_messages(), "track.error.setup_earlier", tid=tid)
                       + _track_setup_recovery(tid, branch, wt, cmd, args.base))
    if whole:
        _track_suite_slot(root)
    lock = _track_lock(code)
    trace_dir = None
    try:
        old = _tgit(["rev-parse", "--verify", "--quiet", bref], code).stdout.strip()
        if not old:
            _track_die(msg(load_messages(), "track.error.no_base_branch", base=base))
        before = _lockfile_sig(wt)
        if _tgit(["merge-base", "--is-ancestor", old, tref], wt).returncode != 0:
            r = _tgit(["merge", "--no-edit", "--no-ff", bref], wt)
            if r.returncode != 0:
                un = _tgit(["diff", "--name-only", "--diff-filter=U"], wt).stdout.split()
                _tgit(["merge", "--abort"], wt)
                _track_die(msg(load_messages(), "track.error.merge_conflict", base=base, branch=branch,
                               files=", ".join(un) or msg(load_messages(), "track.see_git")))
            print(msg(load_messages(), "track.merge.base_in", base=base, old=old[:12], branch=branch))
            if _lockfile_sig(wt) != before:
                setup = _track_setup_cmd(root, wt)
                if setup and _track_run(setup, wt, msg(load_messages(), "track.label.setup_lock")) != 0:
                    _track_setup_failed_write(code, tid, setup)
                    _track_die(msg(load_messages(), "track.error.setup_merged", base=base)
                               + _track_setup_recovery(tid, branch, wt, setup, args.base))
        tenv, trace_dir = _track_trace_env(wt)
        merge_log = _track_merge_log_writer(code, tid)
        slow_texts = []     # T-1636: each vitest run's output, read for the slowest-files notice

        def teed(c, cwd, label, env=None, timeout=None):
            r_, t_ = _track_run_tee(c, cwd, label, env, timeout=timeout)
            slow_texts.append(t_)
            return r_, t_
        gui_skip = _track_gui_skip(root, _track_merge_changed(wt, old))
        ran_rel = []    # test files the relevant run ran (a whole run's set is whatever the trace shows)
        if whole:
            why_whole = ("--test" if isinstance(args.test, str) and args.test.strip() else
                         "track.test" if explicit else "--full" if full else lane_note)
            # T-1601: the whole suite is retried too (timeout deaths alone → those files alone), on the turbo output
            run_cmd = _track_gui_filtered(test, gui_skip and not explicit and _track_script_test(wt) == "turbo run test")
            rc = _track_run_retrying(run_cmd, wt, msg(load_messages(), "track.label.whole", why=why_whole), env=tenv,
                                     vitests=[(p, v) for p, v in ((p, _track_vitest_bin(p, wt)) for p in _track_vitest_pkgs(wt)) if v],
                                     whole=_track_whole_rerun_ok(test, wt, explicit), log=merge_log, runner=teed)
            ran = msg(load_messages(), "track.ran.tests", test=test)
            ran_plain = False
        else:
            if lane_note:
                print(lane_note)
            chg = _track_merge_changed(wt, old)
            tmap, tnote = _track_test_map_read(code)
            print(msg(load_messages(), "track.map.note", note=tnote))
            plan, covered, tot, _, fallback = _track_relevant_set(wt, old, chg, tmap, skip_gui=gui_skip)
            n = sum(len(f) for _p, _v, f, _e in plan)
            if not plan:
                print(msg(load_messages(), "track.relevant.none", n=len(chg), base=base))
                rc, ran = 0, msg(load_messages(), "track.ran.none")
                ran_plain = True
            else:
                if n:
                    mt = load_messages()
                    print(msg(mt, "track.relevant.some", n=n, pkgs=len(plan), changed=tot["changed_tests"],
                              importers=tot["importers"], naming=tot["naming"],
                              traced=msg(mt, "track.relevant.traced", n=tot["traced"]) if tot["traced"] else "",
                              scanners=msg(mt, "track.relevant.scanners", n=tot["scanners"]) if tot["scanners"] else "",
                              chg=len(chg), base=base), flush=True)
                else:
                    print(msg(load_messages(), "track.relevant.none_by_name", n=len(chg), base=base), flush=True)
                if tot.get("cli_skipped"):
                    print(msg(load_messages(), "track.relevant.cli_skipped", n=tot["cli_skipped"]), flush=True)
                for pkg, _v, files, _e in plan:
                    for f in files:
                        print(f"  {pkg.relative_to(wt) if pkg != wt else '.'}: {Path(f).relative_to(pkg)}")
                rc = 0
                for pkg, vbin, files, extras_due in plan:
                    label = pkg.relative_to(wt) if pkg != wt else "."
                    if pkg in fallback:
                        print(msg(load_messages(), "track.relevant.whole_pkg", label=label, files=", ".join(fallback[pkg][:3]),
                                  more=" …" if len(fallback[pkg]) > 3 else ""), flush=True)
                        steps = [" ".join([shlex.quote(vbin), "run"])]
                    elif files:
                        steps = [" ".join([shlex.quote(vbin), "run", *(shlex.quote(str(Path(f).relative_to(pkg))) for f in files)])]
                    else:
                        steps = []      # no file selected: a bare `vitest run` would be the whole suite
                    # a gitignored build output (dist/) goes stale when src/ changed: build before the tests
                    pj = read_json(Path(pkg) / "package.json")
                    has_build = isinstance(pj, dict) and isinstance(pj.get("scripts"), dict) and "build" in pj["scripts"]
                    prel = pkg.relative_to(wt).as_posix() if pkg != Path(wt) else ""
                    src_pre = (prel + "/" if prel else "") + "src/"
                    if has_build and any(c.startswith(src_pre) for c in chg):
                        if _track_run("pnpm run build", pkg, msg(load_messages(), "track.label.build", label=label)) != 0:
                            _track_die(msg(load_messages(), "track.error.build_failed", label=label, base=base, branch=branch))
                    ran_rel += [Path(f).resolve().relative_to(Path(wt).resolve()).as_posix() for f in files]
                    # the whole-package fallback names no file: never a retry (whole-suite command)
                    named = [] if pkg in fallback else [Path(f).relative_to(pkg).as_posix() for f in files]
                    for i, cmd in enumerate(steps + (_track_pkg_extra_steps(pkg) if (extras_due or files or pkg in fallback) else [])):
                        # T-1577: only prdt's own `vitest run` step may retry; extra steps run as before
                        rc = (_track_run_retrying(cmd, pkg, msg(load_messages(), "track.label.relevant", label=label), env=tenv, vitests=[(pkg, vbin)],
                                                  selected=named, log=merge_log, runner=teed)
                              if i < len(steps) else _track_run(cmd, pkg, msg(load_messages(), "track.label.relevant", label=label), env=tenv))
                        if rc != 0:
                            break
                    if rc != 0:
                        break
                ran = msg(load_messages(), "track.ran.relevant", n=n)
                ran_plain = False
        _track_slow_report(slow_texts, _track_slow_limit(root), trace_dir=trace_dir)
        if rc != 0:
            # T-835 (decision T-822 「C」): 141 = SIGPIPE — a later pipeline stage closed the pipe early.
            why = msg(load_messages(), "track.error.sigpipe") if rc == 141 else ""
            _track_die(msg(load_messages(), "track.error.tests_failed", base=base, branch=branch, why=why))
        _track_test_map_update(code, wt, trace_dir, ran_rel)
        dirty = _tgit(["status", "--porcelain"], wt)
        if dirty.returncode != 0 or dirty.stdout.strip():
            left = [ln[3:] if len(ln) > 3 else ln for ln in dirty.stdout.splitlines() if ln]
            _track_die(msg(load_messages(), "track.error.tests_dirty", files=", ".join(left) or "?", base=base, branch=branch))
        new = _tgit(["rev-parse", "--verify", "--quiet", tref], code).stdout.strip()
        if not new or _tgit(["merge-base", "--is-ancestor", bref, new], code).returncode != 0:
            _track_die(msg(load_messages(), "track.error.base_moved", base=base))
        holder = None
        cur = None
        for line in _tgit(["worktree", "list", "--porcelain"], code).stdout.splitlines() + [""]:
            if line.startswith("worktree "):
                cur = line[len("worktree "):]
            elif line == f"branch refs/heads/{base}":
                holder = cur
        if holder:
            r = _tgit(["merge", "--ff-only", new], holder)
        else:
            r = _tgit(["update-ref", bref, new, old], code)
        if r.returncode != 0:
            _track_die(msg(load_messages(), "track.error.ff_failed", base=base, err=r.stderr.strip() or r.stdout.strip()))
        print(msg(load_messages(), "track.merge.ff", base=base, old=old[:12], new=new[:12]))
        try:   # T-1596: the merged change's function names per file — `prdt schedule`'s tidy-first measure
            append_schedule_row(root, {"kind": "merge", "ts": now_iso(), "ticket": tid, "base": base,
                                       "old": old, "new": new, "funcs": merge_change_funcs(code, old, new)})
        except Exception as e:
            print(msg(load_messages(), "track.warn.merge_row", kind=type(e).__name__))
    finally:
        try:
            lock.unlink()
        except OSError:
            pass
        if trace_dir is not None:
            shutil.rmtree(trace_dir, ignore_errors=True)
    r = _tgit(["worktree", "remove", str(wt)], code)
    if r.returncode == 0:
        print(msg(load_messages(), "track.worktree.removed", wt=wt))
        # T-850: the record goes only once the worktree is gone — a worktree
        # left behind keeps its branch, and a later bare land must still read
        # "cut from main" instead of falling through to dev.
        _track_record_remove(code, tid)
    else:
        print(msg(load_messages(), "track.worktree.remove_failed", err=r.stderr.strip()))
    # `git branch -d` checks mergedness against the CODE checkout's own HEAD,
    # not the land target — with `--base main` and `dev` checked out in `code`
    # (the common case) that refuses forever and leaves the branch behind
    # (T-775 grill). We just fast-forwarded `base` to `branch`'s own tip, so
    # `branch` is provably contained in `base`: check that directly and delete
    # accordingly, never against whatever `code` happens to have checked out.
    if _tgit(["merge-base", "--is-ancestor", tref, bref], code).returncode == 0:
        r = _tgit(["branch", "-D", branch], code)
        print(msg(load_messages(), "track.branch.deleted", branch=branch) if r.returncode == 0 else msg(load_messages(), "track.branch.delete_failed", err=r.stderr.strip()))
    else:
        print(msg(load_messages(), "track.branch.kept", branch=branch, base=base))
    print(msg(load_messages(), "track.merge.done_plain" if ran_plain else "track.merge.done_green", tid=tid, ran=ran))


def cmd_track_drop(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    if not args.force:
        # code review #2 (2026-09-29): worker output is uncommitted until the
        # PO commits it (review → PO commit → land) — a plain drop must not
        # silently discard it.
        st = _tgit(["status", "--porcelain"], wt)
        if st.returncode != 0 or st.stdout.strip():
            _track_die(msg(load_messages(), "track.error.uncommitted_drop", wt=wt, branch=branch, tid=tid))
        tref = f"refs/heads/{branch}"   # T-915: a tag named like the branch never stands in for it
        on_dev = _tgit(["merge-base", "--is-ancestor", tref, "refs/heads/dev"], code).returncode == 0
        on_main = _tgit(["merge-base", "--is-ancestor", tref, "refs/heads/main"], code).returncode == 0
        if not (on_dev or on_main):
            _track_die(msg(load_messages(), "track.error.unmerged_commits", branch=branch, tid=tid))
    r = _tgit(["worktree", "remove", "--force", str(wt)], code)
    if r.returncode != 0:
        _track_die(msg(load_messages(), "track.error.worktree_remove", err=r.stderr.strip() or r.stdout.strip()))
    print(msg(load_messages(), "track.worktree.removed", wt=wt))
    r = _tgit(["branch", "-D", branch], code)
    print(msg(load_messages(), "track.branch.deleted", branch=branch) if r.returncode == 0 else msg(load_messages(), "track.branch.delete_failed", err=r.stderr.strip()))
    _track_record_remove(code, tid)
    print(msg(load_messages(), "track.drop.done", tid=tid))


def cmd_track(args):
    # T-833: `--base` is the main consent flag — given twice (`--base dev
    # --base main`), argparse would silently keep the last; refuse instead.
    if isinstance(args.base, list):
        if len(args.base) > 1:
            _track_die(msg(load_messages(), "track.error.base_twice"), 2)
        args.base = args.base[0]
    # T-1264 / T-1691: `land` (alias of `merge` through v1.16) is refused before argparse.
    {"open": cmd_track_open, "review": cmd_track_review, "merge": cmd_track_merge,
     "drop": cmd_track_drop}[args.action](args)
