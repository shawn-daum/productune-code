# prdt CLI part `meta_prepush` (T-1585): managed pre-push hook (T-481) · a human's reading of a foreign pre-push (T-581) · promotion path (T-506)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("meta_prepush")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── managed pre-push hook (T-481) ─────────────────────────────────────────────
#
# contracts §Git states `main` direct push is blocked. Until T-481 NOTHING
# installed the hook that blocks it: core's `installPrePushHook` (TS) was a dead
# export called only by its own tests, so a teammate's fresh clone had zero
# protection and this repo's compliance came from a hand-set org `core.hooksPath`
# — infrastructure outside the product. The install now lives HERE, in the one
# component every prdt machine has (the CLI is python; the node/dist bridge that
# `prdt-post-dispatch.sh` spawns is optional on a fresh machine), and the TS twin
# is deleted so there is ONE generator of the script and no drift.
#
# Two call sites, both real: `prdt init` (a new project is blocked from birth)
# and `prdt doctor` (an already-cloned project self-heals on the PO's standing
# diagnostic — habit stage checks / retro playbook / T-428 "diagnose through the
# product's own surfaces"). No new trigger system, no new subcommand.
#
# WHAT IT WILL NOT DO — the honest boundary, and the reason contracts now names
# its dependency instead of asserting a flat "blocked":
#   * `.git/hooks` is not cloned, so protection begins at the first init/doctor
#     in that clone, never at `git clone`.
#   * ANY `core.hooksPath` (global husky/dotfiles, or an org `.githooks`) makes
#     `.git/hooks` inert. We then refuse to write and say so, rather than lie:
#     writing into a global hooks dir would touch every repo on the machine
#     (privilege escalation by side effect) and writing into a TRACKED hooks dir
#     would dirty the user's working tree. Changing the user's git config is not
#     ours to do either.
#   * It does not vouch for a hook it did not write. prdt verifies OWNERSHIP (its
#     marker), never behavior — running someone else's pre-push to see what it
#     does is not a diagnostic's business. An unowned hook is reported
#     `unverified`, never as an effective block (T-493).
# That boundary is also why `isPrePushHookInstalled` reported false positives —
# it stat'd `.git/hooks/pre-push` while git read somewhere else entirely. Every
# check below resolves the EFFECTIVE dir git will actually use.
PREPUSH_MARKER = "# productune managed pre-push hook"

PREPUSH_SCRIPT = """#!/bin/sh
# productune managed pre-push hook
# Blocks direct push to main (T-381 hard rule). Auto-generated. Do not edit manually.
# Emergency hotfix escape (T-465): ALLOW_MAIN_PUSH=1 git push ...
# Per-command only — never export it, never put it in a script or config.

while read local_ref local_sha remote_ref remote_sha; do
  branch="${remote_ref#refs/heads/}"
  if [ "$branch" = "main" ]; then
    if [ "${ALLOW_MAIN_PUSH:-}" = "1" ]; then
      echo "pre-push: ALLOW_MAIN_PUSH=1 — hotfix push to main permitted." >&2
      continue
    fi
    echo ""
    echo "  이 작업 줄기는 직접 보낼 수 없어요."
    echo "  배포 준비 단계를 거쳐 보내주세요."
    echo ""
    echo "  (대상 = main)"
    echo ""
    exit 1
  fi
done

exit 0
"""
# ^ moved verbatim from core git-workflow/hooks.ts (now deleted).
# `main` is baked in: it is the ONLY protected branch (T-381 hard rule — `dev` is
# the pushable residence, `main` is reached only by promote), and T-386 C5 showed
# the old git-rules.json parse never matched a real (pretty-printed) file anyway,
# so the hard-coded fallback WAS the behavior.
# T-465 emergency escape: `ALLOW_MAIN_PUSH=1` permits the push and says so on
# stderr. The block exists to stop an ACCIDENTAL main push, and a hook cannot
# verify consent — so the escape is deliberately per-command env only (never a
# file, so no project override or config can pre-grant it) and deliberately loud,
# which is what separates "the hook stopped me" from "a human meant this". It
# grants nothing: the contracts push gate (explicit user instruction) is a
# separate, earlier gate. Same variable name as the NTF org `.githooks` pre-push
# so one signal covers both layers on a repo carrying both — and so the check
# below can recognize that foreign hook as blocking rather than warn about it.


# ── a HUMAN's reading of a foreign pre-push (T-581) ───────────────────────────
#
# T-493 fixed the boundary: an unowned hook is `unverified`, because the only
# way prdt could learn what it does is to EXECUTE it, and running someone else's
# pre-push is not a diagnostic's business. The honest cost was a standing skip on
# every repo carrying an org hook — one a person had usually already resolved by
# reading the hook. T-523 priced that cost: a no-action warning that repeats
# stops being read even when it is right, and it held this repository's own
# verdict at `not-established` (T-581).
#
# So the reading gets a home. Same home and grammar as the two heuristic checks
# that already record a human judgment (`features.non_features` T-547 §4,
# `tests.non_rebuilds` T-556): project state in `.prdt/config.json`, one entry,
# `reason` required. Two things differ from those precedents, on purpose:
#   - the pin is CONTENT, not identity. A T-556 entry names (file, setup) and
#     goes stale when the accusation stops; this record names the sha256 of the
#     exact bytes a person read, and stops applying the moment the hook in force
#     hashes differently. The failure mode designed against is a hook edited
#     AFTER the reading with the warning still quiet — that would trade a noisy
#     true warning for a quiet false one, the mirror image of this project's
#     named defect class and worse than the noise. Path is deliberately NOT part
#     of the pin: whether the hook is the one git will run is decided live by
#     prepush_status (effective hooks dir, core.hooksPath), never by the record;
#     the record only says what a person found in these bytes.
#   - it is a reading, not a mute. `blocks_main: false` is a legal record and
#     produces a VIOLATION (a person established the block is absent); a record
#     pinned to other bytes, or malformed, silences nothing and is named inside
#     the skip it failed to lift. A record can never make the check `clean` in
#     the "we verified" sense: it returns `Attested`, which the verdict line
#     counts apart (`attested=N`) and prints as `human record ·` — the
#     distinction the acceptance requires to survive in the output.
#
# Known limit, now stated IN THE OUTPUT rather than only here: the pin covers
# the one file git executes. A hook that `source`s or `exec`s another file can
# change behaviour without changing these bytes — a copy of the directory beside
# a permissive `guard.sh` plus a `core.hooksPath` flip is enough, and the record
# follows the bytes across (T-581 QA P3). `prepush_delegation_note` detects that
# shape and makes both `prdt attest` and doctor's line say the record covers the
# outer file only. Refusing to attest such a hook was the alternative and is
# worse: sourcing a shared library is the ordinary shape of an org hook.
#
# The pin covers CONTENT. Whether git will run that content at all is a separate
# question with a separate answer — `prepush_status`'s `executable` — asked
# before the record is consulted, because a record matched to bytes git skips is
# a true statement about a file and a false one about this repository.
#
# The record is written through `prdt attest prepush`, never by hand: a human
# cannot be expected to type a sha256 correctly, and the surface refuses where
# there is nothing foreign to read (managed / missing / no repo) so the record
# cannot be aimed at a hook prdt already verifies or at nothing at all. It
# reads the hook's bytes to hash them and executes nothing.
PREPUSH_READING_KEY = "git.prepush_reading"
PREPUSH_READING_FIELDS = ("sha256", "blocks_main", "hotfix_escape", "reason", "recorded_at")
PREPUSH_ATTEST_HINT = ("Once a person has read it, record the reading through `prdt attest prepush "
                       "--blocks-main yes|no --hotfix-escape yes|no --reason '<what was read and found>'`"
                       " — the record is pinned to this exact hook content and stops applying when "
                       "the hook changes")


# `.`/`source`/`exec` of another file — a hook whose behaviour lives somewhere
# these bytes do not (T-581 QA P3). `exec <redirect>` is not delegation.
PREPUSH_DELEGATES_RE = re.compile(r"^[ \t]*(?:\.|source|exec)[ \t]+(?![<>|&])\S", re.M)


def _hook_bytes(path):
    """`(sha256, text)` of a hook file in ONE read — `(None, "")` if unreadable.
    Bytes, then a lossy decode: the pin is over bytes (a hook need not be text),
    while the text is only ever used for wording."""
    try:
        raw = Path(path).read_bytes()
    except OSError:
        return None, ""
    return hashlib.sha256(raw).hexdigest(), raw.decode("utf-8", "replace")


def prepush_delegation_note(body):
    """The pin's stated limit, said WHERE the claim is made instead of only in a
    comment (T-581 QA P3).

    A hook whose body is `. "$(dirname "$0")/guard.sh"` carries none of its own
    behaviour: the same bytes beside a different `guard.sh` — a copy of the
    directory plus a `core.hooksPath` flip does it — are a different hook, and
    the content pin cannot see the difference. Refusing to attest such a hook
    was the other option and is the wrong one: sourcing a shared library is the
    normal shape of an org hook, so refusing would disable this record exactly
    where it is most needed. What prdt can do honestly is stop overclaiming —
    the record covers the file it hashed, and the line that reports it says so."""
    if not PREPUSH_DELEGATES_RE.search(body or ""):
        return ""
    return (" Note: these bytes RUN ANOTHER FILE (a `source`/`.`/`exec` line) that prdt did not "
            "hash — the record covers this file only, and what it does can change without these "
            "bytes changing.")


def prepush_reading(root):
    """The project's recorded human reading of its foreign pre-push —
    `.prdt/config.json git.prepush_reading`. Returns `(record, complaint)`:
    the validated record or None, and a string naming why a present record
    cannot be honoured. A bad record is REPORTED rather than ignored (same rule
    as `tests.non_rebuilds`): a silently skipped typo would look applied while
    suppressing nothing — or, worse here, look like it had been checked."""
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    sec = cfg.get("git") if isinstance(cfg.get("git"), dict) else {}
    raw = sec.get("prepush_reading")
    if raw is None:
        return None, None
    shape = "{" + ", ".join(PREPUSH_READING_FIELDS) + "}"
    if not isinstance(raw, dict):
        return None, f"must be an object {shape} (found {type(raw).__name__})"
    missing = [k for k in PREPUSH_READING_FIELDS if k not in raw]
    if missing:
        return None, f"is missing {', '.join(missing)} (an entry is {shape})"
    # T-581 QA P6: unknown keys are REFUSED, not ignored. A hand-written record
    # carrying `path` or `expires` alongside the real fields was accepted whole,
    # so it read as scoped or expiring while nothing on this side looked at
    # either key — a record that lies about its own reach, which is the same
    # false-silence class the content pin exists to close. Refusing keeps the
    # rule the schema already implies: what prdt reads is all there is.
    extra = sorted(safe_label(k) for k in raw if k not in PREPUSH_READING_FIELDS)
    if extra:
        return None, (f"carries field(s) {', '.join(extra)} that prdt does not read — a record "
                      "cannot be scoped to a path or given an expiry by adding keys, and one "
                      f"that looks like it is would be a false reassurance (an entry is {shape})")
    if not (isinstance(raw["sha256"], str) and re.fullmatch(r"[0-9a-f]{64}", raw["sha256"])):
        return None, "has a sha256 that is not a 64-hex digest — it cannot be matched to any hook"
    if not isinstance(raw["blocks_main"], bool) or not isinstance(raw["hotfix_escape"], bool):
        return None, "needs boolean blocks_main and hotfix_escape"
    if not (isinstance(raw["recorded_at"], str)
            and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw["recorded_at"])):
        return None, "has a recorded_at that is not a YYYY-MM-DD date — testimony with no date on it"
    if not (isinstance(raw["reason"], str) and raw["reason"].strip()):
        return None, "has an empty reason — a reading without one buys no silence"
    # T-581 QA P1. `reason` is a person's prose printed on doctor's own report
    # channel, and `.prdt/config.json` is tracked — so a forged reason travels
    # to every clone. One carrying a newline plus `[verdict=clean …]` printed a
    # second, fake verdict line two lines under the real one, on the same
    # channel, in this version's literal pass-bar wording. Refused here rather
    # than escaped at render: the record is then inert and named, which is what
    # every other unusable record already gets.
    if forged_tokens(raw["reason"], DOCTOR_RESERVED):
        # Deliberately does NOT quote what it found: this complaint is itself
        # printed on doctor's channel, and echoing the offending token there
        # would put the forgery on the line that refuses it. `prdt attest
        # prepush` names the exact tokens — that is the surface the author is
        # standing at, and it is not the report channel.
        return None, ("has a reason that imitates doctor's own report lines (a line break, or one "
                      "of the tokens the verdict line is made of) — a reading is prose, and a "
                      "record does not get to print a verdict. Re-record it with `prdt attest "
                      "prepush`, which refuses the same text at the surface")
    return raw, None


def cmd_attest(args):
    """`prdt attest prepush --blocks-main yes|no --hotfix-escape yes|no --reason …`
    — the one surface that writes `git.prepush_reading`. Reads the hook's bytes
    to pin the record; executes nothing. T-1529: `--product P` reads P's own code
    repo (`product_code_root`); without it, the first product's."""
    root = require_root()
    prod = getattr(args, "product", None)
    if prod:
        prods = project_products(root)
        if prod not in prods:
            sys.exit(f"prdt attest prepush: {safe_label(prod)} is not a product of this project "
                     f"({', '.join(prods) or 'no products'})")
        err = product_code_dir_error(root, prod)
        if err:
            sys.exit(f"prdt attest prepush: {err} — nothing recorded")
    st = prepush_status(root, product_code_root(root, prod) if prod else None)
    p, state = st["path"], st["state"]
    if state != "unverified":
        why = {
            "no-repo": "the code root is not a git repository, so no pre-push can be in force",
            "managed": f"the pre-push at {p} is prdt's own managed hook — prdt verifies it itself",
            "missing": f"no pre-push exists at {p} — there is nothing to read, and doctor already "
                       "reports the block as missing or inactive",
        }.get(state, f"pre-push state is {state!r}")
        sys.exit(f"prdt attest prepush: nothing to attest — {why}. A reading is recorded only for a "
                 "hook prdt does not own and cannot verify.")
    # T-581 QA P0: a hook without the exec bit is a hook git does not run. There
    # is no block there to read, so there is nothing to attest — and accepting
    # one at exit 0 was how a record came to exist for a hook that stops nothing.
    if not st.get("executable"):
        sys.exit(f"prdt attest prepush: {p} is NOT EXECUTABLE — git skips a hook without the "
                 "exec bit (it prints a `hint:` line and pushes anyway), so whatever that file "
                 f"says, it stops nothing. Restore it (`chmod +x {p}`), confirm the block by "
                 "reading it, then record the reading.")
    reason = (args.reason or "").strip()
    if not reason:
        sys.exit("prdt attest prepush: --reason is required and must say what was read and found — "
                 "a record without one buys no silence.")
    bad = forged_tokens(reason, DOCTOR_RESERVED)
    if bad:
        sys.exit("prdt attest prepush: --reason cannot contain " + ", ".join(bad) + " — doctor "
                 "prints this text on its own report channel, so a reason able to imitate "
                 "doctor's grammar could print a verdict of its own. Say what was read in prose.")
    digest, body = _hook_bytes(p)
    if digest is None:
        sys.exit(f"prdt attest prepush: could not read {p} to pin the record")
    rec = {"sha256": digest, "blocks_main": args.blocks_main == "yes",
           "hotfix_escape": args.hotfix_escape == "yes", "reason": reason,
           "recorded_at": datetime.now(timezone.utc).strftime("%Y-%m-%d")}
    # T-581 QA P2: this write REPLACES the file, so it must start from the file
    # that is there. `read_json` answers None for "absent" and for "corrupt"
    # alike, and falling back to `{}` on the second turned one bad byte in
    # config.json into the silent loss of slug, surfaces, meta.allowlist and
    # features.non_features. Absent is the only case that may start empty.
    cfg_path = root / ".prdt" / "config.json"
    if cfg_path.exists():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            sys.exit(f"prdt attest prepush: {cfg_path} cannot be read as JSON "
                     f"({e.__class__.__name__}) — refusing to write. Recording the reading means "
                     "rewriting this whole file, and everything else in it would be lost. Repair "
                     "the file first, then re-run.")
        if not isinstance(cfg, dict):
            sys.exit(f"prdt attest prepush: {cfg_path} holds a JSON {type(cfg).__name__}, not an "
                     "object — refusing to write over it.")
    else:
        cfg = {}
    git_sec = cfg.get("git") if isinstance(cfg.get("git"), dict) else {}
    git_sec["prepush_reading"] = rec
    cfg["git"] = git_sec
    state_write(root, cfg_path, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")  # T-908: link-refusing, keeps the file mode
    print(f"prdt attest prepush: recorded a human reading of {p} (sha256 {digest[:12]}…) in "
          f".prdt/config.json {PREPUSH_READING_KEY} — blocks_main={'yes' if rec['blocks_main'] else 'no'} "
          f"hotfix_escape={'yes' if rec['hotfix_escape'] else 'no'}. doctor honours it only while the "
          "hook's bytes still match and git can still run it; it executed nothing, and the next "
          "`prdt doctor` shows the result." + prepush_delegation_note(body))


def prepush_status(root, code=None):
    """Where git will REALLY look for the code repo's pre-push hook, and what
    sits there. `git rev-parse --git-path hooks` is git's own resolver, so it
    honors core.hooksPath and linked worktrees (a split project's `code/.git` is
    often a file, not a dir).

    state:
      no-repo    — codeRoot is not a git work tree (nothing to install into)
      managed    — OUR generated hook: ownership verified by the marker
                   (`current` = byte-identical to today's script)
      unverified — a pre-push that is not ours. We do not claim it blocks `main`
      missing    — no pre-push at the effective path → NOT blocked
    `hooks_path` is core.hooksPath when set — that config, not the file, is what
    makes `.git/hooks` inert.

    `executable` is the OTHER way a hook that exists runs nothing (T-581 QA P0).
    git will not execute a hook without the bit and says so in a `hint:` line
    nobody reads, so `chmod -x` turns the block off while every byte of the file
    still says it is on — the same false silence as a missing hook, only harder
    to see. It is reported here, once, because every caller that cares whether
    the block is IN FORCE has to ask: doctor's line, the human-record match, and
    `prdt attest` all read this key rather than each re-deriving it.

    T-493 removed a fourth state, `blocking`, which was decided by
    `"ALLOW_MAIN_PUSH" in body and "main" in body`. A hook whose only occurrence
    of either word sat in a COMMENT passed as effective, so `prdt doctor` printed
    clean while `git push origin main` went straight through — the exact false
    reassurance T-481 set out to end, for the population most likely to hit it
    (anyone with a global core.hooksPath: husky, dotfiles, an org `.githooks`).
    Ownership is the only thing verifiable without EXECUTING a hook we do not
    own, and executing one is not a lint's business: a pre-push routinely runs a
    test suite, and doctor is a standing diagnostic. So unowned == unverified,
    and it always produces a doctor line. `mentions` below is wording for that
    line only — never an input to the verdict.

    T-1529: `code` = the code repo to read (`product_code_repos`); None = the first product's."""
    cr = code if code is not None else code_root(root)
    r = _git(["rev-parse", "--git-path", "hooks"], cr)
    if r.returncode != 0:
        return {"state": "no-repo", "path": None, "hooks_path": None,
                "current": False, "mentions": False, "executable": False}
    d = Path(r.stdout.strip() or "hooks")
    if not d.is_absolute():
        d = Path(cr) / d
    hp = _git(["config", "--get", "core.hooksPath"], cr)
    hooks_path = hp.stdout.strip() if hp.returncode == 0 and hp.stdout.strip() else None
    hook = d / "pre-push"
    try:
        raw = hook.read_bytes()
    except OSError:
        return {"state": "missing", "path": hook, "hooks_path": hooks_path,
                "current": False, "mentions": False, "executable": False}
    try:
        # A hook git runs need not be text at all (a compiled binary is a legal
        # pre-push). Decoding it used to raise UnicodeDecodeError straight out
        # of here, which took `prdt doctor` down with exit 1 — a diagnostic that
        # dies on the repository it is diagnosing (T-581 QA P7). A hook we
        # cannot read as text is simply a hook we did not write: the marker is
        # text, so it cannot be in there, and `unverified` is the honest state.
        body = raw.decode("utf-8")
    except UnicodeDecodeError:
        body = ""
    try:
        executable = bool(hook.stat().st_mode & 0o111)
    except OSError:
        executable = False
    if PREPUSH_MARKER in body:
        return {"state": "managed", "path": hook, "hooks_path": hooks_path,
                "current": body == PREPUSH_SCRIPT, "mentions": False,
                "executable": executable}
    return {"state": "unverified", "path": hook, "hooks_path": hooks_path,
            "current": False, "executable": executable,
            "mentions": "ALLOW_MAIN_PUSH" in body and "main" in body}


def ensure_prepush_hook(root, code=None):
    """Install/upgrade the managed hook where it is ours to write. Returns
    {action, state, path, detail}; action ∈ installed | upgraded | ok | skipped.
    Never throws — a git-less machine must not break init or doctor.

    WRITE ONLY when core.hooksPath is unset, i.e. into the repo's own
    `.git/hooks`: not cloned, not tracked, not shared with any other repo.
    `upgraded` closes T-481's second half — a machine carrying a pre-T-465
    managed hook (no ALLOW_MAIN_PUSH escape, so the emergency path is STUCK
    there) is repaired by the next init/doctor, because the marker is what we
    match on: a stale body is replaced, not respected. Foreign hooks are never
    touched and never backed up — silently replacing someone else's hook is how
    a tool breaks a repo it does not own."""
    try:
        st = prepush_status(root, code)
        if st["state"] == "no-repo":
            return {"action": "skipped", "detail": "code repo has no git", **st}
        if st["hooks_path"]:
            return {"action": "skipped",
                    "detail": f"core.hooksPath={st['hooks_path']} — not ours to write", **st}
        if st["state"] == "managed" and st["current"] and st["executable"]:
            return {"action": "ok", "detail": "managed hook current", **st}
        if st["state"] == "unverified":
            return {"action": "skipped", "detail": "an unmanaged pre-push is in place", **st}
        # T-581 QA P0: byte-current is not the same as in force. `chmod -x` on
        # our own hook left doctor with NOTHING to say while `git push origin
        # main` went through — worse than the foreign-hook case, because there
        # the warning at least stayed. The write path below restores mode 0755
        # along with the content, so the one repair covers both ways the
        # managed hook can stop running.
        demoted = st["state"] == "managed" and st["current"] and not st["executable"]
        upgrade = st["state"] == "managed"
        st["path"].parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(st["path"], PREPUSH_SCRIPT, mode=0o755)
        st.update(state="managed", current=True, executable=True)
        if demoted:
            return {"action": "repaired",
                    "detail": "managed hook was not executable — git was ignoring it", **st}
        return {"action": "upgraded" if upgrade else "installed",
                "detail": "stale managed hook replaced" if upgrade else "no pre-push was present",
                **st}
    except Exception as e:  # perms / exotic layout — degrade, never block
        return {"action": "skipped", "state": "unknown", "path": None,
                "hooks_path": None, "current": False, "detail": str(e)}


def prepush_warnings(root, code=None):
    """doctor lines. The repair IS the finding (it says the block was absent
    until this run), then the states we must not repair. T-1529: `code` = one
    product's code repo (doctor runs this once per `product_code_repos` entry)."""
    res = ensure_prepush_hook(root, code)
    p, act, st = res.get("path"), res["action"], res.get("state")
    if act == "installed":
        return [f"git: no pre-push hook was present — main-push block installed at {p} "
                "(a clone carries no hooks; this repo was unprotected until now)"]
    if act == "upgraded":
        return [f"git: stale managed pre-push replaced at {p} — "
                "ALLOW_MAIN_PUSH hotfix escape restored"]
    if act == "repaired":
        return [f"git: the managed pre-push at {p} had lost its exec bit — git skips a hook it "
                "cannot execute (a `hint:` line, then the push goes through), so the main-push "
                "block was OFF while every byte of the hook still said it was on. Mode restored "
                "to 0755 and the block is live again"]
    if st == "no-repo":
        # Not "no block needed" — there is no .git/hooks here to hold one, so
        # this check looked at nothing. T-560: that is a skip, never a clean 0.
        return Skipped("no git repository at the code root — nothing to hold a pre-push hook")
    # A managed hook we could NOT repair — it sits behind a core.hooksPath, so
    # it is not in `.git/hooks` and not ours to write (or the repair itself
    # failed). The bit is missing all the same, and this branch exists because
    # the `return []` below used to swallow the case whole: zero lines about the
    # block while `git push origin main` succeeded (T-581 QA P0).
    if st == "managed" and not res.get("executable", True):
        hpm = res.get("hooks_path")
        return [f"git: main-push block INACTIVE — the managed pre-push at {p} is not executable, "
                "and git skips a hook it cannot execute (a `hint:` line, then the push goes "
                "through). prdt did not repair it"
                + (f" because core.hooksPath={hpm} puts it outside .git/hooks, which is the only "
                   "place prdt writes" if hpm else f" ({res.get('detail')})")
                + f"; restore it with `chmod +x {p}`"]
    if act != "skipped" or st == "managed":
        return []
    hp = res.get("hooks_path")
    if hp and st == "missing":
        return [f"git: main-push block INACTIVE — core.hooksPath={hp} makes .git/hooks inert "
                f"and {p} does not exist; add the block there (prdt writes no hooks outside "
                ".git/hooks and never edits your git config)"]
    if st == "unverified":
        # `mentions` NEVER decides the verdict — it only picks which sentence is
        # useful to the reader (T-493).
        #
        # T-572 ①: this used to be a `ran` warning, i.e. a counted family
        # VIOLATION — but the warning text itself says the opposite of "we
        # found a mismatch": "prdt verifies ownership only (it never runs
        # someone else's hook to find out what it does)" and "assume nothing
        # BUT YOU stops a push to main". That is "we could not establish
        # whether discipline and execution agree", not "they disagree" — the
        # exact could-not-look state T-560 built `Skipped` for, which this
        # check never used on itself. Moving it to `Skipped` takes it out of
        # `violations` while the verdict line still names it under
        # `skipped`/"could not look" — it is never silent, and the overall
        # token becomes `not-established`, never a `clean` it did not earn.
        note = (" It does contain `main` and ALLOW_MAIN_PUSH, but words in a file are not a "
                "block — a hook mentioning both only in comments used to pass this check."
                if res.get("mentions") else
                " Nothing in it mentions `main` or ALLOW_MAIN_PUSH at all.")
        #
        # T-581: a PERSON may have read it. The record lifts the skip only when
        # it is pinned to the exact bytes now in force; anything else — other
        # bytes, a malformed entry — leaves the skip standing and is named
        # inside it, so a record never buys silence it did not earn.
        rec, complaint = prepush_reading(root)
        # BEFORE the record is even consulted: a hook without the exec bit is
        # not the hook in force, it is a file git walks past. Matching a record
        # to its bytes would then answer a question nobody asked — "what would
        # this do if it ran" — and print `it stops a push to main` about a push
        # that succeeds. OBSERVED (T-581 QA P0): attest an executable org hook,
        # `chmod 644` it, doctor's output did not change by one character while
        # `git push origin main` returned 0. A ⚠ line, not a skip: main is
        # unprotected right now and one chmod fixes it.
        if not res.get("executable", True):
            return [f"git: main-push block INACTIVE — the pre-push at {p} is not executable, and "
                    "git skips a hook it cannot execute (a `hint:` line, then the push goes "
                    "through). Nothing there stops a push to main, whatever the file says"
                    + (". The human record at .prdt/config.json " + PREPUSH_READING_KEY
                       + " describes bytes git never runs, so it silences nothing"
                       if (rec or complaint) else "")
                    + f". Ask the hook's owner to restore it (`chmod +x {p}`) — prdt never "
                      "changes the mode of a hook it does not own"]
        digest, body = _hook_bytes(p)
        if rec and digest and digest == rec["sha256"]:
            short = digest[:12]
            said = one_line(rec["reason"])
            when = rec["recorded_at"]
            if not rec["blocks_main"]:
                return [f"git: main-push block ABSENT per human record — on {when} a person read "
                        f"the pre-push at {p} (sha256 {short}…) and recorded that it does not stop "
                        f"a push to main: {said}. Nothing but you stops a push to main here; ask "
                        "the hook's owner for the block (prdt writes no hooks outside .git/hooks)"]
            if not rec["hotfix_escape"]:
                return [f"git: main-push block per human record, but the ALLOW_MAIN_PUSH hotfix "
                        f"escape does NOT work there — on {when} a person read the pre-push at {p} "
                        f"(sha256 {short}…) and recorded that it stops a push to main with no "
                        f"escape: {said}. The emergency hotfix path (PO habit) is stuck on this "
                        "repo until the hook's owner honours ALLOW_MAIN_PUSH=1"]
            return Attested(
                f"main-push block per HUMAN RECORD, not prdt's own inspection — on {when} a person "
                f"read the pre-push at {p} (sha256 {short}…) and recorded that it stops a push to "
                f"main and honours ALLOW_MAIN_PUSH: {said}. prdt matched the record to these exact "
                "bytes, checked that git can still execute them, and executed nothing itself; the "
                "record stops applying the moment the hook changes"
                + prepush_delegation_note(body))
        if complaint:
            record_note = (f" A record at .prdt/config.json {PREPUSH_READING_KEY} exists but "
                           f"{complaint} — it silences nothing.")
        elif rec:
            record_note = (f" A human record at .prdt/config.json {PREPUSH_READING_KEY} exists but "
                           f"is pinned to different bytes (sha256 {rec['sha256'][:12]}… recorded, "
                           f"{digest[:12] if digest else 'unreadable'}… now) — the hook changed "
                           "after it was read, so the record silences nothing; re-read the hook "
                           "and re-record.")
        else:
            record_note = ""
        return Skipped(
            f"main-push block UNVERIFIED — the pre-push at {p} is not ours, and prdt "
            "verifies ownership only (it never runs someone else's hook to find out what "
            f"it does).{note} Until you have read it, assume nothing but you stops a push "
            "to main, and that the ALLOW_MAIN_PUSH hotfix path may not work"
            + (f"; core.hooksPath={hp} also makes .git/hooks inert, so prdt will not write "
               "its own hook here" if hp else "")
            + f".{record_note} {PREPUSH_ATTEST_HINT}")
    return [f"git: pre-push not installed at {p} — {res.get('detail')}"]


# ── promotion path (T-506) ────────────────────────────────────────────────────
#
# contracts §Git states the product DEFAULT: promotion to `main` is merge-shaped
# and a PR is optional, never a gate prdt imposes. That default is ours to state,
# never to impose — a repository or organisation can REQUIRE the promotion to go
# through a pull request (branch protection, an org `.githooks` pre-push naming
# the PR path), and where it does, the repo's policy IS this project's path.
# prdt runs in other people's repositories, so the two must never be collapsed:
# reporting a PR requirement that does not exist would be as wrong as following a
# plain merge into a hook that blocks it (that mistake cost a wrong `main` push).
#
# So the path is READ OFF the repository instead of asserted, and only ever
# reported — prdt sets no PR policy, edits no git config, opens no PR.
#
# Two local, offline signals; either one means "PR path here":
#   * the effective pre-push hook's own text names a pull-request promotion path
#     (a policy hook documents the path it leaves open — the NTF org hook says
#     "Promote via dev -> main PR (self-merge) on GitHub")
#   * `main`'s first-parent history carries commits in a PR-merge SHAPE (the
#     merge-commit subject, or GitHub's squash form — see `_pr_merge_subject`
#     for what that covers and, just as load-bearing, what it does not)
# Neither signal can see branch protection or a rebase-merged PR history, so
# neither one going off means "no PR required" — it means "not found here", and
# `promotion_warnings` reports those as the two different things they are.
# Reading hook TEXT here decides only which path to REPORT. It never decides
# whether a push is blocked — that verdict stays ownership-based (T-493: words in
# a file are not a block), and it is never consent either: whichever path this
# reports, the contracts push gate is a separate, earlier gate that only the
# user's explicit instruction at the time satisfies.
#
# T-506 round 2 / F1: bare word presence false-positives on a negation — a hook
# reading "We do NOT use pull requests here; promote with a local merge, no PR
# needed" contains the words and would have doctor claim it "names a
# pull-request promotion path", which is false of that hook. A word match is
# evidence only when nothing in its own clause negates it — split on sentence-
# ish boundaries (line / `.` / `;`) and weigh the negation inside that clause.
#
# T-564 C1: "any negation word in the clause kills the match" was the wrong
# weighing, and it failed on the two most natural ways to state a PR
# requirement, because both are DOUBLE negatives — the negation governs the
# ABSENCE of a PR, so the clause asserts the requirement:
#   "Never push to main without a PR."                        never + without
#   "Pushes to main that are not PR merges are rejected."     not   + rejected
# Both read False, i.e. the more precisely a hook stated the policy, the less
# this could read it — and a squash-merge repo (C2) then had no second signal
# to fall back on, so doctor reported the local-merge default into a hook that
# blocks it. That is the v1.7 mistake the whole check exists to prevent.
#
# So: count polarity flips in the clause and take the PARITY. A flip is either a
# negation word or a REFUSAL verb (what is refused is the negated thing), and an
# even count — zero flips included — leaves the PR word asserted:
#   "no PR needed"                    1 flip   odd  → not a PR path  (F1 holds)
#   "We do NOT use pull requests"     1 flip   odd  → not a PR path  (F1 holds)
#   "Promote via dev -> main PR"      0 flips  even → PR path
#   "Never push ... without a PR"     2 flips  even → PR path
#   "... not PR merges are rejected"  2 flips  even → PR path
#   "Pull requests are blocked"       1 flip   odd  → not a PR path
# Parity is a heuristic over prose, not a parser, and it is deliberately shallow:
# it reads one clause at a time, and a clause piling three flips onto one PR word
# ("PRs are not never disallowed") is beyond what it claims. It is chosen because
# both error directions are visible — an odd count keeps F1's silence, an even one
# keeps a stated requirement readable — where the old rule could only ever fail
# one way, silently, in the direction that costs a wrong push.
_PROMOTE_PR_WORDS = (re.compile(r"pull\s+request", re.IGNORECASE), re.compile(r"\bPRs?\b"))
_PROMOTE_NEGATION = re.compile(r"\bnot\b|\bnever\b|\bno\b|\bwithout\b|n't\b", re.IGNORECASE)
_PROMOTE_REFUSAL = re.compile(
    r"\breject(s|ed|ing)?\b|\bblock(s|ed|ing)?\b|\brefus(e|es|ed|ing)\b|\bden(y|ies|ied)\b"
    r"|\bforbid(s|den)?\b|\bdisallow(s|ed|ing)?\b|\bprohibit(s|ed|ing)?\b", re.IGNORECASE)

# T-564 C2. What is COVERED, stated as what it is — the docstring used to claim
# "main's first-parent history is PR merge commits" while matching GitHub's
# non-squash merge subject and nothing else:
#   * GitHub / GitLab merge-commit subject  `Merge pull request #7 from acme/dev`
#   * GitHub squash merge subject           `fix: tighten the check (#123)`
# NOT covered, on purpose, because no local subject line distinguishes them from
# an ordinary commit or an ordinary local merge:
#   * rebase merges — the PR's own commit subjects land verbatim
#   * GitLab merge commits (`Merge branch 'dev' into 'main'`), whose PR marker
#     (`See merge request !N`) lives in the BODY and is shaped identically to a
#     plain local `dev → main` merge, which is the default this check contrasts
#     with; matching it would report every default-path repo as a PR repo
# Those two are why silence from this signal is reported as "no evidence found",
# never as "no PR required" — see `promotion_warnings`.
_PROMOTE_PR_MERGE = re.compile(r"^Merge pull request\b")
_PROMOTE_SQUASH_MERGE = re.compile(r"\(#\d+\)\s*$")
PROMOTION_LOG_DEPTH = 20


def _hook_names_pr_path(body):
    """True only when some clause of the hook text matches a PR word under an
    EVEN number of polarity flips — see T-506 F1 / T-564 C1 above."""
    for clause in re.split(r"[.\n;]", body):
        if not any(w.search(clause) for w in _PROMOTE_PR_WORDS):
            continue
        flips = len(_PROMOTE_NEGATION.findall(clause)) + len(_PROMOTE_REFUSAL.findall(clause))
        if flips % 2 == 0:
            return True
    return False


def _pr_merge_subject(subject):
    """True when this first-parent subject line is one of the PR-merge shapes
    `_PROMOTE_*_MERGE` covers — merge-commit or GitHub squash. See the coverage
    note above for the shapes deliberately left out."""
    return bool(_PROMOTE_PR_MERGE.match(subject) or _PROMOTE_SQUASH_MERGE.search(subject))


def promotion_policy(root, code=None):
    """What THIS repository does to reach `main`, measured rather than assumed.

    Returns {"path": "pr"|"no-evidence"|"unknown", "evidence": [str]}.
    `unknown` only when there is no code git repo to read (nothing to mismatch
    with). `no-evidence` is NOT `default` (T-564): both local signals are blind
    to branch protection and to a rebase-merged PR history, so their silence
    establishes that nothing was found, never that nothing is there. Naming it
    `default` is what let the two false negatives (C1/C2) leave no trace.
    T-1529: `code` = the code repo to read; None = the first product's."""
    cr = code if code is not None else code_root(root)
    st = prepush_status(root, cr)
    if st["state"] == "no-repo":
        return {"path": "unknown", "evidence": []}
    evidence = []
    if st["state"] in ("managed", "unverified") and st["path"]:
        try:
            body = Path(st["path"]).read_text(encoding="utf-8", errors="replace")
        except OSError:
            body = ""
        if _hook_names_pr_path(body):
            evidence.append(f"the pre-push hook at {st['path']} names a pull-request "
                            "promotion path")
    # BOTH refs, not the first that resolves: the published history and the local
    # one diverge routinely (a clone's `origin/main` predates a promotion that is
    # still local, and vice versa), so picking one ref would report `default` on a
    # PR repo whose evidence sits on the other.
    for ref, label in (("refs/remotes/origin/main", "origin/main"), ("refs/heads/main", "main")):
        if _git(["rev-parse", "--verify", "--quiet", ref], cr).returncode != 0:
            continue
        r = _git(["log", "--first-parent", "-n", str(PROMOTION_LOG_DEPTH), "--format=%s", ref], cr)
        if r.returncode != 0:
            continue
        hits = [s for s in r.stdout.splitlines() if _pr_merge_subject(s)]
        if hits:
            verb = "is a PR merge" if len(hits) == 1 else "are PR merges"
            evidence.append(f"{len(hits)} of the last {PROMOTION_LOG_DEPTH} commits on "
                            f"{label} {verb} (e.g. \"{hits[0]}\")")
            break
    return {"path": "pr" if evidence else "no-evidence", "evidence": evidence}


def promotion_warnings(root, code=None):
    """One doctor line for what was MEASURED, in the two shapes the measurement
    can actually take.

    T-564 acceptance 4: this used to return [] for everything that was not `pr`,
    which collapsed "no PR requirement here" into "we found no PR evidence here"
    — and the second is what silence actually meant, since both signals are
    local and offline. That collapse is what made C1/C2 invisible: the check
    could go fully blind and the report was byte-identical to a correct read of
    a default-path repo. So no-evidence gets its own line, stating what was
    checked and what that does not establish. Not a defect to fix and not an
    instruction — a repo really promoting by local merge is behaving correctly
    and has nothing to change; the line exists so the reader can tell a verdict
    apart from an absence, which is the whole failure class v1.8 is measured on.
    `unknown` (no code git repo) stays silent — there was nothing to measure.

    T-560 moves WHERE the no-evidence state is said, not whether. T-564's
    reasoning above is untouched and still binding; what changed is that the
    doctor now has a place built for exactly this distinction. As a ⚠ line, a
    correct local-merge repo paid a permanent no-action warning on every run,
    and T-523 measured what that costs: a no-action line that always shows
    stops being read even when it is right. The verdict line already had to
    separate "ran" from "could not look", so no-evidence became its literal
    third state — the same fact, reported where a reader looks for a judgment
    rather than for a defect. `pr` stays a ⚠ line on purpose: that one is real
    evidence about how this repository promotes, and it is read in the minutes
    before someone promotes."""
    pol = promotion_policy(root, code)
    if pol["path"] == "unknown":
        return Skipped("no git repository at the code root — no promotion path to read")
    if pol["path"] != "pr":
        return NoEvidence("no local evidence of a PR requirement here (checked the effective "
                          "pre-push hook's text and the first-parent subjects of origin/main / "
                          f"main, last {PROMOTION_LOG_DEPTH}) — NOT FOUND, not proof there is "
                          "none: branch protection is server-side and invisible to these offline "
                          "signals, and a rebase-merged history leaves no subject to match, so "
                          "the default's local `dev → main` merge is unconfirmed here rather "
                          "than established")
    # T-572 ②: this line used to be a plain `ran` warning, i.e. a counted
    # family VIOLATION. But the family's question is "did discipline and
    # execution disagree?", and T-506 already rewrote the discipline text to
    # say "promote by the path `prdt doctor` names for THIS repo" — so a repo
    # measured to promote via PR is discipline and execution AGREEING, the
    # opposite of a mismatch. It stays a ⚠ line on purpose (real, current,
    # pre-promote information a person must read), just not one that moves
    # the mismatch count — see `Advisory`'s docstring for the general rule.
    return Advisory(
        ["git: promotion to main here goes through a PR, not the local `dev → main` merge "
         "the default describes — " + "; ".join(pol["evidence"]) + ". Promote the way this "
         "repository requires. This reports the path only: it grants nothing, and opening "
         "or merging that PR is a push, so the contracts gate (the user's explicit "
         "instruction at the time) is satisfied first and separately."])
