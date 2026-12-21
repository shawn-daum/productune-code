# prdt CLI part `effect_check` (T-1585): effect check (T-1440) — closing discipline · hook · override work needs its replay line
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("effect_check")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1440: effect check — closing discipline · hook · override work needs its replay line ──
# WHY: rules were closed on "the text is in and the tests pass" while the problem they targeted stayed
# (T-1072's `[prdt reply]` line, then 0/9 → 0/9 in T-1431; T-1428 passed on a stubbed judge, T-1429).
# contracts/definition-of-done.md: a ticket whose OWN commits changed discipline, an agent stub, a hook
# script, a `[prdt …]` line of this CLI or a project override closes only with an `evidence` line
# `- replay: <case> · before k/n · after k/n` (n ≥ 3) or `- effect not shown: <reason> · user 「…」`.
# One reader (`effect_check_problems`), every output: `tickets fmt --check`, `doctor` (advisory),
# the close refusal in prdt-worktree-guard.sh (through `prdt tickets effect-check --gate`, the hook's
# python runs `-I` and cannot import this file), and the PostToolUse notices E3 · E1 (`tickets prior
# --hook`). Scope = commits whose subject's TRAILING `(…)` group names the ticket (an id mentioned
# mid-subject is another ticket's reference) and whose type is feat|fix|docs|chore|perf (refactor and
# test never mix with behavior, contracts §Git). Any git failure → no scope from that repo; a check
# with no scope and a failure is "not checked" and never refuses (a wrong refusal blocks ordinary closes).
# Spec: docs/productune/artifacts/v1.16.4/effect-check-duty-draft.md §2 group 5 · §3.
EFFECT_CHECK_LANDING_DATE = "2026-11-11"   # contracts/tickets.md names the same date (test-pinned)
# T-1517 qa8: E7/E8 need the case ledger, which exists since 2026-11-30; no ticket closed before this day is bound.
EFFECT_IMPACT_LANDING_DATE = "2026-12-01"
EFFECT_TAG = "[prdt effect check]"
EFFECT_CLASSES = ("discipline", "agent stub", "hook", "hook text", "override", "machine override")
EFFECT_CLI_PATH = "packages/core/scripts/prdt_cli.py"
EFFECT_CLI_PARTS_DIR = "packages/core/scripts/prdt_cmd"   # T-1585: the CLI body's per-command parts
EFFECT_CODE_PATHS = ("packages/core/discipline", "packages/core/doctrine.md", "packages/core/agents",
                     "packages/core/scripts/hooks", EFFECT_CLI_PATH, EFFECT_CLI_PARTS_DIR)


def _effect_is_cli(p):
    """The CLI body or one of its parts: a `[prdt …]` string added in any of them is hook text."""
    return p == EFFECT_CLI_PATH or (p.startswith(EFFECT_CLI_PARTS_DIR + "/") and p.endswith(".py"))
_EFFECT_PATH_CLASS = (
    (re.compile(r"^packages/core/(?:discipline/.+|doctrine\.md)$"), "discipline"),
    (re.compile(r"^packages/core/agents/[^/]+\.md$"), "agent stub"),
    (re.compile(r"^packages/core/scripts/hooks/.+$"), "hook"),   # any depth, any extension (lib/*.sh · *.py)
)
_EFFECT_HOOK_RE = _EFFECT_PATH_CLASS[2][0]
_EFFECT_COMMIT_TYPES = ("feat", "fix", "docs", "chore", "perf")
_EFFECT_TRAIL_RE = re.compile(r"\(([^()]*)\)\s*$")
EFFECT_REPLAY_RE = re.compile(r"^- replay: (?P<case>.+?) · before (?P<kb>\d+)/(?P<nb>\d+) · after (?P<ka>\d+)/(?P<na>\d+)(?P<tail>.*)$", re.M)
EFFECT_NOSHOW_RE = re.compile(r"^- effect not shown: (?P<reason>.+)$", re.M)
EFFECT_BEHAVIOR_RE = re.compile(r"^- behavior: (?P<case>.+?) · before (?P<before>.+?) · after (?P<after>.+?) \((?P<src>[^()]+)\)\s*$", re.M)
EFFECT_QUOTE_RE = re.compile(r"「[^」]+」|\*\"[^\"]+\"\*|“[^”]+”")
# T-1517: the case-ledger impact line (contracts/definition-of-done.md), as `prdt cases record` prints it
EFFECT_IMPACT_RE = re.compile(r"^- impact: (?P<ids>.+?) · flipped (?P<n>\d+)/(?P<m>\d+)(?P<tail>.*)$", re.M)
EFFECT_CASE_ID_RE = re.compile(r"[\w.-]+")
EFFECT_USER_REPLY_RE = re.compile(r"user 「[^」]+」")   # E8's reply tail: `· user 「<reply>」`, no other quote
# `C-001 ~ C-003` (or `C-001 ~ 003`): a range of ids, not two ids
EFFECT_ID_RANGE_RE = re.compile(r"(?<![\w.-])([A-Za-z][\w.-]*?)(\d+)\s*~\s*(?:\1)?(\d+)(?![\w.-])")
EFFECT_ID_RANGE_MAX = 500
EFFECT_REFUSING = ("E2", "E4", "E5", "E6", "E7", "E8")
_EFFECT_ACTS = {
    "E2": "copy the worker's replay line into `evidence`, else dispatch the replay, else put the result "
          "to the user and write the not-shown line with their reply",
    "E2b": "copy the QA or live before/after observation into a `- behavior:` line, else dispatch QA to observe "
           "both arms on the real hook",
    "E4": "re-run to n ≥ 3, or write the not-shown line with the user's reply",
    "E5": "put the result to the user and append their reply",
    "E6": "ask the user and append their reply",
    "E7": "copy the worker's `- impact:` line into `evidence`, else dispatch the impact run (`prdt cases run`, then "
          "`prdt cases record`, which prints the line), else ask the user and write the not-shown line with their reply",
    "E8b": "copy the line `prdt cases record` printed into `evidence`, in place of the impact line there",
    "E8": "re-run each flipped case to n ≥ 3 per arm, put the result to the user and append their reply",
}
_EFFECT_GIT_TIMEOUT_S = 5
# Placeholder wording (designer `inject-edit` owns it): the gate could not run, the close goes through.
EFFECT_NOT_CHECKED = "[prdt effect check] close of {tid} not checked ({why}); it goes through. Check it after: `prdt tickets fmt {tid} --check`."


class _EffectGitError(Exception):
    pass


def _effect_git(args, cwd):
    """stdout of one git run, else _EffectGitError (spawn failure · timeout · non-zero exit). Every run pins the
    hook-git hardening (`hook_git_argv`, T-1693): hooks reach this outside any sandbox, so a `core.fsmonitor`,
    signature program or filter driver a session planted in the code repo's config must not run here."""
    try:
        r = subprocess.run(hook_git_argv(args, cwd, _EFFECT_GIT_TIMEOUT_S), cwd=str(cwd), env=_scrubbed_git_env(), capture_output=True, text=True,
                           errors="replace", timeout=_EFFECT_GIT_TIMEOUT_S, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise _EffectGitError(f"git timed out after {_EFFECT_GIT_TIMEOUT_S} s")
    except (OSError, subprocess.SubprocessError) as e:
        raise _EffectGitError(f"git did not run: {e.__class__.__name__}")
    if r.returncode != 0:
        raise _EffectGitError(f"git exit {r.returncode}")
    return r.stdout


_EFFECT_TAG_CACHE = {}   # source text → its _effect_tag_strings result (a bounded memo, see below)


def _effect_tag_strings(src):
    """{string constant: count} of the `[prdt …]` string constants a Python source holds, docstrings and
    bare string statements excluded (never printed); comments are not in the AST. None when it does not parse.
    T-1642: memoized by source text — the ~20k-line CLI body is parsed once per distinct text, not twice per
    commit (a commit's before side is the previous commit's after side), and one AST walk instead of two."""
    if src in _EFFECT_TAG_CACHE:
        return _EFFECT_TAG_CACHE[src]
    import ast
    try:
        tree = ast.parse(src)
    except (SyntaxError, ValueError):
        res = None
    else:
        skip, cand = set(), []
        for n in ast.walk(tree):
            if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant):
                skip.add(id(n.value))
            elif isinstance(n, ast.Constant) and isinstance(n.value, str) and "[prdt " in n.value:
                cand.append(n)
        res = {}
        for n in cand:
            if id(n) not in skip:
                res[n.value] = res.get(n.value, 0) + 1
    if len(_EFFECT_TAG_CACHE) >= 8:
        _EFFECT_TAG_CACHE.pop(next(iter(_EFFECT_TAG_CACHE)))
    _EFFECT_TAG_CACHE[src] = res
    return res


# T-1642: persistent result cache + one-process blob reader. `_effect_tag_strings(text)` is a pure function of the
# text (and of the Python version's grammar), so its result is also cached on disk, keyed by the git blob sha(s) the
# text was read from: exact, no heuristic. Bump _EFFECT_TAGS_RULE when the parsing rule above changes. Safe to delete.
_EFFECT_TAGS_RULE = 3   # `h:` keys (T-1670 hook verdicts) share the file; change _hook_text_units → bump this
_EFFECT_TAGS_MAX = 4096   # entries kept (least recently used dropped first)
_EFFECT_UNSET = object()


class _EffectTagDisk:
    """The on-disk {key: {string: count} | None} map, loaded once, written once (and only when it changed)."""

    def __init__(self):
        self.path = prdt_home() / "run" / f"effect-tags-v{_EFFECT_TAGS_RULE}.json"
        self.tags, self.dirty = {}, False
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            if d.get("rule") == _EFFECT_TAGS_RULE and d.get("py") == list(sys.version_info[:2]) \
                    and isinstance(d.get("tags"), dict):
                self.tags = d["tags"]
        except (OSError, ValueError, AttributeError):
            pass

    def get(self, key, text):
        if key in self.tags:
            res = self.tags.pop(key)
        else:
            res = _effect_tag_strings(text)
            self.dirty = True
        self.tags[key] = res   # last = most recently used
        return res

    def flush(self):
        """Symlink-safe atomic best-effort write (`state_write`); a failure leaves the old file (a cache is never what breaks a check)."""
        if not self.dirty:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            keep = dict(list(self.tags.items())[-_EFFECT_TAGS_MAX:])
            state_write(prdt_home(), self.path, json.dumps(   # T-1642: link-refusing atomic write (StateLinkError is an OSError)
                {"rule": _EFFECT_TAGS_RULE, "py": list(sys.version_info[:2]), "tags": keep},
                ensure_ascii=False, separators=(",", ":")))
            self.dirty = False
        except (OSError, ValueError):
            pass


class _EffectBlobs:
    """Reads `<rev>:<path>` texts through two long-lived `git cat-file` processes (--batch-check for the blob sha,
    --batch for the content of a sha the disk cache lacks) instead of one `git show` spawn per file. Any trouble
    (spawn failure · timeout · odd reply) turns the reader `broken`: every later read is the plain `git show`."""

    def __init__(self, croot):
        self.croot, self.broken, self.procs = croot, False, {}
        self.disk = _EffectTagDisk()

    def _proc(self, mode):
        if mode not in self.procs:
            try:
                argv = hook_git_argv(["-C", str(self.croot), "cat-file", mode], self.croot)
            except subprocess.SubprocessError as e:
                raise OSError(f"git config: {e}")   # the readers' own failure type (`broken` · show fallback)
            self.procs[mode] = subprocess.Popen(argv, cwd=str(self.croot),
                                                env=_scrubbed_git_env(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                                stderr=subprocess.DEVNULL, bufsize=0)
        return self.procs[mode]

    @staticmethod
    def _read(pr, n=None):
        """n bytes (or one line when n is None) from the unbuffered stdout; each wait is capped at the git timeout
        (an idle watchdog, not a total one), a hung or dead git raises OSError."""
        import select
        out = b""
        while n is None or len(out) < n:
            if not select.select([pr.stdout], [], [], _EFFECT_GIT_TIMEOUT_S)[0]:
                raise OSError("cat-file timed out")
            chunk = pr.stdout.read(1 if n is None else min(n - len(out), 1 << 20))
            if not chunk:
                raise OSError("cat-file closed")
            out += chunk
            if n is None and chunk == b"\n":
                break
        return out

    def _ask(self, mode, spec):
        """(type, sha, bytes) of the object, or None when missing; raises on any protocol trouble."""
        pr = self._proc(mode)
        pr.stdin.write(spec.encode("utf-8") + b"\n")
        pr.stdin.flush()
        hdr = self._read(pr).split()
        if len(hdr) == 2 and hdr[1] in (b"missing", b"ambiguous"):
            return None
        if len(hdr) != 3:
            raise OSError("cat-file reply")
        body = b""
        if mode == "--batch":
            size = int(hdr[2])
            body = self._read(pr, size + 1)[:size]
        return hdr[1], hdr[0].decode("ascii"), body

    def sha(self, spec):
        """blob sha of the spec, "" when it does not exist; None when the reader cannot say."""
        if self.broken:
            return None
        try:
            r = self._ask("--batch-check", spec)
        except (OSError, ValueError):
            self.broken = True
            return None
        if r is None:
            return ""
        if r[0] != b"blob":
            self.broken = True
            return None
        return r[1]

    def text(self, sha):
        """text of a blob sha as `git show` printed it through text mode (utf-8 replace · universal newlines)."""
        r = self._ask("--batch", sha)
        return r[2].decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")

    def side(self, specs):
        """(joined text, tag strings) of the specs read as one source. Text is only fetched on a cache miss, so a
        warm side returns text None."""
        shas = [self.sha(sp) for sp in specs]
        if not self.broken and None not in shas:
            key = hashlib.sha1("\n".join(sh or "-" for sh in shas).encode()).hexdigest()
            try:
                if key in self.disk.tags:
                    return None, self.disk.get(key, None)
                return None, self.disk.get(key, "\n".join(self.text(sh) if sh else "" for sh in shas))
            except (OSError, ValueError):
                self.broken = True
        text = "\n".join(_effect_show_or_empty(self.croot, sp) for sp in specs)
        return text, _EFFECT_UNSET

    def plain_text(self, spec):
        """T-1670: one `<rev>:<path>` text through cat-file (empty when the path does not exist there); the plain
        `git show` once the reader is broken."""
        sh = self.sha(spec)
        if sh is not None and not self.broken:
            try:
                return self.text(sh) if sh else ""
            except (OSError, ValueError):
                self.broken = True
        return _effect_show_or_empty(self.croot, spec)

    def hook_moved(self, old_specs, new_specs, paths):
        """T-1670: `_hook_text_moved` of the two sides, its verdict cached on disk under `h:` + the blob shas of
        both sides (exact: the verdict is a pure function of those texts). A broken reader → the plain path."""
        shas = [self.sha(sp) for sp in [*old_specs, *new_specs]]
        if not self.broken and None not in shas:
            key = "h:" + hashlib.sha1("\n".join(sh or "-" for sh in shas).encode()).hexdigest()
            if key in self.disk.tags:
                v = self.disk.tags.pop(key)
                self.disk.tags[key] = v
                return v or None
            try:
                txt = [self.text(sh) if sh else "" for sh in shas]
            except (OSError, ValueError):
                self.broken = True
            else:
                n = len(old_specs)
                v = _hook_text_moved(list(zip(paths, txt[:n])), list(zip(paths, txt[n:])))
                self.disk.tags[key] = v or ""
                self.disk.dirty = True
                return v
        return _hook_text_moved([(p, self.plain_text(sp)) for p, sp in zip(paths, old_specs)],
                                [(p, self.plain_text(sp)) for p, sp in zip(paths, new_specs)])

    def net_added(self, old_specs, new_specs):
        """`_effect_tag_net_added` over the two spec lists, same verdict."""
        old_src, old = self.side(old_specs)
        new_src, new = self.side(new_specs)
        if old is _EFFECT_UNSET or new is _EFFECT_UNSET:   # reader broke part-way: the plain path for both sides
            if old_src is None:
                old_src = "\n".join(_effect_show_or_empty(self.croot, sp) for sp in old_specs)
            if new_src is None:
                new_src = "\n".join(_effect_show_or_empty(self.croot, sp) for sp in new_specs)
            return _effect_tag_net_added(old_src, new_src)
        if old is None or new is None:   # an unparsable side needs the line fallback, which needs the texts
            return _effect_tag_net_added("\n".join(_effect_show_or_empty(self.croot, sp) for sp in old_specs),
                                         "\n".join(_effect_show_or_empty(self.croot, sp) for sp in new_specs), old, new)
        return any(n > old.get(t, 0) for t, n in new.items())

    def close(self):
        self.disk.flush()
        for pr in self.procs.values():
            try:
                pr.stdin.close()
                pr.kill()
                pr.wait(timeout=5)
            except (OSError, subprocess.SubprocessError):
                pass
        self.procs = {}


def _effect_tag_net_added(old_src, new_src, old=_EFFECT_UNSET, new=_EFFECT_UNSET):
    """True when the CLI source after a change holds a printed `[prdt …]` string constant more often than before:
    a comment or docstring line, and a move of unchanged text (T-1170's file split), add nothing. A source that
    does not parse falls back to added non-comment lines naming `[prdt `."""
    if old_src == new_src:   # the same text holds every string as often as itself
        return False
    if old is _EFFECT_UNSET:   # T-1642: a caller holding the cached tag strings passes them
        old = _effect_tag_strings(old_src)
    if new is _EFFECT_UNSET:
        new = _effect_tag_strings(new_src)
    if old is None or new is None:
        def lines(src):
            d = {}
            for ln in src.splitlines():
                t = ln.strip()
                if "[prdt " in t and not t.startswith("#"):
                    d[t] = d.get(t, 0) + 1
            return d
        old, new = lines(old_src), lines(new_src)
    return any(n > old.get(t, 0) for t, n in new.items())


def _effect_show_or_empty(croot, spec):
    """`git show <spec>` text; empty when the path did not exist there (a new file · a root commit)."""
    try:
        return _effect_git(["-C", str(croot), "show", "--no-textconv", spec], croot)
    except _EffectGitError:
        return ""


# ── T-1670: a hook edit is "hook text" only when it moves text the model reads ──
# WHY: every hook diff used to ask for a live-model replay, so a logic-only fix (1fa0078e, T-1613) had no way to
# close but a user reply. A hook file's MODEL-TEXT UNITS are collected per file and summed over every hook file of
# one side (a commit's h^ vs h, or HEAD vs the work tree): units moved → "hook text" (replay form), else "hook"
# (a `- behavior:` line also closes it). Text moved between hook files of one side moves nothing.
# The rule leans to text (QA d-v117-t1670-qa1): a wrong "hook text" costs one replay, a wrong "hook" lets model
# text ship unmeasured. So EVERY non-empty string literal and heredoc body (any language, any length) is a unit;
# the one exclusion is a literal on a statement that writes only to stderr or a log file, in a source with no
# `exit 2` / `exit "$…"` path (stderr then never reaches the model) and outside hooks/lib/ (whose caller's exit
# code is unknown). Comments and Python docstrings are never units.
# T-1670 dev3 (user "B"): three non-sentence exceptions, defined above `_hook_wordless` — expansion-only literals ·
# dictionary / JSON keys · stderr-only text; a jq program counts as its string literals.
# Spec: contracts/definition-of-done.md §Discipline · hook · override changes (designer d-v117-t1670-des1).
_HOOK_SINK_RE = re.compile(r"additionalContext|permissionDecisionReason|[\"']reason[\"']|\breason:")
_HOOK_INJ_RE = re.compile(r"discipline|playbooks|moments|overrides|doctrine\.md|_index\.md")
# an exit path that can carry stderr to the model: `exit 2`, or an exit code read from a variable / expansion
_HOOK_EXIT_SH_RE = re.compile(r"\bexit\s+(?:2\b|[\"']?\$)")
_HOOK_EXIT_PY_RE = re.compile(r"\b(?:sys\.|os\._)?exit\(\s*(?![01]?\s*\))")
_HOOK_ERR_SH_RE = re.compile(r"(?<![0-9])>&2|\b1>&2")
_HOOK_LOG_SH_RE = re.compile(r">>?\s*[\"']?(?:\$\{?\w*log\w*\}?|[^\s\"';|&<>]*\.log\b)", re.I)
_HOOK_SEP_SH_RE = re.compile(r";;?|&&|\|\||(?<![<>&])&(?![&>])|[{}()]|\b(?:then|do|else|elif)\b")
_HOOK_ERR_PY_RE = re.compile(r"file\s*=\s*(?:sys\.stderr|\w*log\w*)\b|sys\.stderr\.write\(|\b\w*log\w*\.write\(", re.I)
_HOOK_HEREDOC_RE = re.compile(r"<<(-?)\s*(?:'([^']+)'|\"([^\"]+)\"|\\?([A-Za-z_][\w-]*))")
_HOOK_ECHO_RE = re.compile(r"(?:^|[\s;&|({`])(echo|printf)\b((?:\s+[^\s;&|<>()]+)*)")


# T-1670 dev3 (user 2026-11-26 "B"): the strict floor above has exactly three non-sentence exceptions — a literal is
# NOT model-read text when it is (1) only variable expansion(s) with no words (`"$1"` · `"${x}"` · f"{a}{b}"), (2) a
# dictionary / JSON key (a dict-display key, a constant subscript, the first argument of `.get` / `.pop` /
# `.setdefault`, a jq object key) — and only a key that is not a sentence (2+ words or sentence punctuation = text),
# (3) only ever written to stderr — a literal on a stderr-only statement, or a jq program's literal whose statement
# writes to stderr — and only when that stderr is never captured (`2>&1` · `exec 2>…` · `sys.stderr = sys.stdout` ·
# `set -e` with a command after the stderr line: `_hook_stderr_captured`). A word = a run of two or more letters
# (any script's single letter counts only when it is not ASCII; `\xHH` / octal / `\u` escapes are decoded first);
# a sentence with an expansion in it (`failed: $1`) stays text.
_HOOK_EXP_RE = re.compile(r"\$\{[#!]?(?:[A-Za-z_]\w*|[0-9@*#?!$-])(?:\[[^\]]*\])?[^{}]*\}|\$(?:[A-Za-z_]\w*|[0-9@*#?!$-])")
_HOOK_WORD_RE = re.compile(r"[A-Za-z]{2,}|[^\W\d_a-zA-Z]")


_HOOK_ESC_RE = re.compile(r"\\(?:x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[0-7]{1,3})")


def _hook_unescape(body):
    """`\\xHH` · `\\u…` · octal escapes decoded (a sentence spelled in escapes is still a sentence)."""
    def one(m):
        t = m.group(0)[1:]
        try:
            return chr(int(t[1:], 16) if t[0] in "xuU" else int(t, 8))
        except (ValueError, OverflowError):
            return ""
    return _HOOK_ESC_RE.sub(one, body)


def _hook_key_sentence(body):
    """A dictionary / JSON key that reads as a sentence (2+ words, or sentence punctuation) is hook text, not a key."""
    b = body.strip()
    return len(b.split()) >= 2 or bool(re.search(r"[.!?;:,]\s|[.!?;:]$", b))


def _hook_wordless(body):
    """True when `body`, its variable expansions taken out, holds no word and no `$(` / backtick command
    substitution (exception 1). `${x:-fallback}` keeps its default's letters as words."""
    if "$(" in body or "`" in body:
        return False
    body = _hook_unescape(body)
    def keep(m):   # `${…}` stays a pure expansion only when nothing past the name reads as a word
        t = m.group(0)
        return "" if not t.startswith("${") or not _HOOK_WORD_RE.search(re.sub(r"^\$\{[#!]?[A-Za-z_]\w*", "", t)) else t
    return not _HOOK_WORD_RE.search(_HOOK_EXP_RE.sub(keep, body))


def _hook_jq_strings(prog):
    """Units of a jq program text: its string literals (an interpolation's inner strings listed too), minus a
    literal that is an object key (`"k":` · `.["k"]` · `has("k")`) — exception 2. Text outside a string is
    program logic, never a unit."""
    out, n = [], len(prog)

    def string(i):   # prog[i] == '"' → (end index, body)
        j, parts = i + 1, []
        while j < n and prog[j] != '"':
            if prog[j] == "\\" and prog.startswith("\\(", j):
                d, k = 1, j + 2
                while k < n and d:
                    if prog[k] == '"':
                        k, _b = string(k)
                        continue
                    d += prog[k] == "("
                    d -= prog[k] == ")"
                    k += 1
                j = k
            else:
                j += 2 if prog[j] == "\\" else 1
        return min(j, n - 1) + 1, prog[i + 1:j]

    i = 0
    while i < n:
        c = prog[i]
        if c == "#":
            i = prog.find("\n", i)
            i = n if i < 0 else i
        elif c == '"':
            j, body = string(i)
            after = prog[j:j + 40].lstrip()
            before = prog[max(0, i - 12):i]
            # `["k"]` indexes only after `.` / a name / `]` / `)`; a bare `["sentence"]` is an array literal
            index = before.endswith("[") and after.startswith("]") and (i < 2 or bool(re.match(r"[\w.\])?]", prog[i - 2])))
            key = (after.startswith(":") or index or before.rstrip().endswith("has(")) and not _hook_key_sentence(body)
            if body.strip() and not key:
                out.append(body)
            # inner strings of an interpolation are their own units
            for m in re.finditer(r"\\\(", body):
                out.extend(_hook_jq_strings(body[m.end():]))
            i = j
        else:
            i += 1
    return out


_HOOK_PATHLIKE_RE = re.compile(r"[\w./${}:@%#*?=+-]*")
_HOOK_PY_INTRO_RE = re.compile(r"\bpython3?\b")


def _hook_sh_scan(src):
    """Shell scan → (literals, code). literals = [(first line, last line, body, (line, col) of the command
    position — a heredoc's `<<`, else the literal's own spot in `code`, heredoc?)] for
    every '…', $'…', "…" (a `$( … )` · `${ … }` inside it read as code, its own literals listed too) and heredoc
    body, at any nesting; code = one entry per source line, comments dropped, a literal standing as `''` (or as
    itself when it is one path-like word, so a redirect target stays readable)."""
    st = {"i": 0, "line": 0, "buf": [], "pend": []}
    lits, code, n = [], [], len(src)

    def flush():
        code.append("".join(st["buf"]))
        st["buf"] = []
        st["line"] += 1

    def heredocs():
        for strip, word, intro in st["pend"]:
            i, body = st["i"], []
            while i < n:
                e = src.find("\n", i)
                e = n if e < 0 else e
                ln = src[i:e]
                i = e + 1
                if (ln.lstrip("\t") if strip else ln) == word:
                    break
                body.append(ln)
            lits.append((st["line"], st["line"] + max(len(body) - 1, 0), "\n".join(body), intro, True))
            for _ in range(len(body) + 1):
                flush()
            st["i"] = i
        st["pend"] = []

    def close_lit(first, body):
        lits.append((first, st["line"], body, (st["line"], len("".join(st["buf"]))), False))
        st["buf"].append(f'"{body}"' if _HOOK_PATHLIKE_RE.fullmatch(body) else "''")

    def code_until(stop):   # stop: None (top level) · ")" (inside `$(`) · "}" (inside `${` within "…")
        lvl = 0
        while st["i"] < n:
            i, c = st["i"], src[st["i"]]
            if c == "\n":
                st["i"] += 1
                flush()
                if stop != "}":
                    heredocs()
                continue
            if c == "\\":
                if src.startswith("\\\n", i):
                    st["buf"].append("\\")
                    st["i"] += 2
                    flush()
                else:
                    st["buf"].append(src[i:i + 2])
                    st["i"] += 2
                continue
            if c == "#" and stop != "}" and (not st["buf"] or st["buf"][-1][-1:] in " \t;&|("):
                e = src.find("\n", i)
                st["i"] = n if e < 0 else e
                continue
            if src.startswith("<<<", i):   # a here-string, not a heredoc
                st["buf"].append("<<<")
                st["i"] += 3
                continue
            if src.startswith("<<", i):
                m = _HOOK_HEREDOC_RE.match(src, i)
                if m:
                    st["pend"].append((m.group(1) == "-", m.group(2) or m.group(3) or m.group(4),
                                       (st["line"], len("".join(st["buf"])))))
                    st["buf"].append(m.group(0))
                    st["i"] = m.end()
                    continue
            if c == "'" and stop != "}":
                first = st["line"]
                j = src.find("'", i + 1)
                j = n if j < 0 else j
                body = src[i + 1:j]
                for _ in range(body.count("\n")):
                    flush()
                st["i"] = j + 1
                close_lit(first, body)
                continue
            if c == "$" and src.startswith("$'", i):
                first, j = st["line"], i + 2
                while j < n and src[j] != "'":
                    j += 2 if src[j] == "\\" else 1
                body = src[i + 2:j]
                for _ in range(body.count("\n")):
                    flush()
                st["i"] = j + 1
                st["buf"].append("$")
                close_lit(first, body)
                continue
            if c == '"':
                st["i"] += 1
                dquote()
                continue
            if src.startswith("$(", i) and not src.startswith("$((", i):
                st["buf"].append("$(")
                st["i"] += 2
                code_until(")")
                st["buf"].append(")")
                continue
            if stop == ")" and c == "(":
                lvl += 1
            elif stop == ")" and c == ")":
                if lvl == 0:
                    st["i"] += 1
                    return
                lvl -= 1
            elif stop == "}" and c == "}":
                st["i"] += 1
                return
            st["buf"].append(c)
            st["i"] += 1

    def dquote():   # st["i"] just past an opening `"`
        first, start = st["line"], st["i"]
        while st["i"] < n:
            i, c = st["i"], src[st["i"]]
            if c == "\\":
                if src.startswith("\\\n", i):
                    flush()
                st["i"] += 2
            elif c == '"':
                break
            elif c == "\n":
                st["i"] += 1
                flush()
            elif src.startswith("$(", i) and not src.startswith("$((", i):
                st["i"] += 2
                st["buf"].append("$(")
                code_until(")")
                st["buf"].append(")")
            elif src.startswith("${", i):
                st["i"] += 2
                code_until("}")
            else:
                st["i"] += 1
        body = src[start:st["i"]]
        st["i"] += 1
        close_lit(first, body)

    code_until(None)
    if st["buf"] or not code:
        code.append("".join(st["buf"]))
    return lits, code


def _hook_sh_seg(cl, col):
    """The simple-command span of code line `cl` around column `col` (a pipeline stays whole)."""
    cuts = [0, *[m.end() for m in _HOOK_SEP_SH_RE.finditer(cl) if m.end() <= col], len(cl)]
    start = max(c for c in cuts if c <= col)
    m = _HOOK_SEP_SH_RE.search(cl, col)
    return cl[start:m.start() if m else len(cl)]



_HOOK_JQ_HEREDOC_RE = re.compile(r"<<-?\s*['\"\\]?\w*JQ\w*", re.I)
_HOOK_JQ_ARG_RE = re.compile(r"--(?:arg|argjson|slurpfile|rawfile|args|jsonargs)\s+\S+\s*$")


def _hook_is_jq_program(head, col, heredoc):
    """The literal at `col` of code line `head` is a jq program: a heredoc named `…JQ…`, or a quoted literal of
    a `jq` command that is not the value of an `--arg`-style option (that one is data a program prints)."""
    if heredoc:
        return bool(_HOOK_JQ_HEREDOC_RE.search(head))
    col = min(col, len(head))
    before = head[:col]
    # the pipeline command holding the literal must itself be `jq …`: `printf … | jq …` makes the printf literal
    # DATA, and so is a `<<< '…'` here-string
    start = max([0, *[m.end() for m in _HOOK_SEP_SH_RE.finditer(head) if m.end() <= col]])
    cmd = re.split(r"(?<!\|)\|(?!\|)", head[start:col])[-1]
    return bool(re.match(r"\s*(?:\w+=\S*\s+)*(?:\S*/)?jq\b", cmd) and not _HOOK_JQ_ARG_RE.search(before)
                and not re.search(r"<<<\s*$", before))


def _hook_pure_subst(body):
    """`$( … )` as the whole literal: code, its inner literals are listed on their own."""
    b = body.strip()
    if not (b.startswith("$(") and b.endswith(")")):
        return False
    d = 0
    for i, c in enumerate(b[1:], 1):
        d += c == "("
        d -= c == ")"
        if d == 0:
            return i == len(b) - 1
    return False


def _hook_exempt(u):
    return _hook_wordless(u) or _hook_pure_subst(u)


def _hook_sh_units(src, may_drop):
    lits, code = _hook_sh_scan(src)
    raw = src.split("\n")

    def to_err(seg):   # the pipeline's last command writes to stderr or a log file
        tail = re.split(r"(?<!\|)\|(?!\|)", seg)[-1]
        return bool(_HOOK_ERR_SH_RE.search(tail) or _HOOK_LOG_SH_RE.search(tail))

    def dropped(line, col):
        cl = code[line] if line < len(code) else ""
        return (may_drop and not _HOOK_SINK_RE.search(raw[line] if line < len(raw) else "")
                and to_err(_hook_sh_seg(cl, col)))

    by_line = {}
    for a, _b, body, (ln, col), heredoc in lits:
        if not body.strip() or dropped(ln, col):
            continue
        head = code[ln] if ln < len(code) else ""
        # a Python program handed to python3 (a heredoc, or `-c '…'`): its own literals are the units
        sub = (_hook_py_units(body, may_drop)
               if _HOOK_PY_INTRO_RE.search(head) and (heredoc or "-c" in head) else None)
        if sub is None:
            if _hook_is_jq_program(head, col, heredoc):   # a jq program: its string literals are the units
                sub = _hook_jq_strings(body)
            else:
                sub = [body]
            sub = [u for u in sub if not _hook_exempt(u)]
        by_line.setdefault(a, []).extend(sub)
    out = []
    for k, cl in enumerate(code):
        st = raw[k].strip() if k < len(raw) else ""
        outs = [m.start(1) for m in _HOOK_ECHO_RE.finditer(cl)]
        if ("[prdt " in cl or _HOOK_SINK_RE.search(cl) or _HOOK_INJ_RE.search(cl)) and not (
                outs and all(dropped(k, c) for c in outs)):
            out.append(st)
        for m in _HOOK_ECHO_RE.finditer(cl):   # unquoted words an echo / printf prints
            args = m.group(2).split()
            if m.group(1) == "printf" and args[:1] == ["-v"]:
                args = args[2:]   # `printf -v VAR words` assigns the words to VAR: the words stay, the name goes
            words = [w for w in args if not w.startswith(("-", "'", '"')) and not _hook_wordless(w)]
            if words and not dropped(k, m.start(1)):
                out.append(f"{m.group(1)} {' '.join(words)}")
        out += by_line.get(k, [])
    return out


def _hook_py_units(src, may_drop):
    import ast
    try:
        tree = ast.parse(src)
    except (SyntaxError, ValueError):
        return None
    docs, out, lines = set(), [], src.split("\n")
    offs = [0]
    for ln in lines:
        offs.append(offs[-1] + len(ln.encode()) + 1)
    blob = src.encode()

    def segment(n):   # ast.get_source_segment without its per-call line split (col offsets are UTF-8 bytes)
        return blob[offs[n.lineno - 1] + n.col_offset:offs[n.end_lineno - 1] + n.end_col_offset].decode("utf-8", "replace")
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                docs.add(id(first.value))
    keys = set()   # exception 2: ids of the str constants standing as a dict key / subscript / `.get(…)` key
    def key(k):   # a key that reads as a sentence is hook text, not a key
        if k is not None and not (isinstance(k, ast.Constant) and isinstance(k.value, str) and _hook_key_sentence(k.value)):
            keys.add(id(k))
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            for k in node.keys:
                key(k)
        elif isinstance(node, ast.Subscript):
            key(node.slice)
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.args
              and node.func.attr in ("get", "pop", "setdefault")):
            key(node.args[0])

    def wordless_f(node):   # f"{a}{b}": every literal part wordless, no quote inside a placeholder
        for v in node.values:
            if isinstance(v, ast.Constant):
                if _hook_wordless(v.value) is False:
                    return False
            elif '"' in segment(v) or "'" in segment(v):
                return False
        return True

    def visit(node, inside_f, s):   # s = the innermost statement holding `node`
        s = node if isinstance(node, ast.stmt) else s
        is_f = type(node).__name__ in ("JoinedStr", "TemplateStr")
        is_s = isinstance(node, ast.Constant) and isinstance(node.value, (str, bytes))
        if (is_f or (is_s and not inside_f)) and id(node) not in docs and id(node) not in keys and not (
                (is_f and wordless_f(node)) or (is_s and isinstance(node.value, str) and _hook_exempt(node.value))):
            seg = segment(node)
            a, b = (s.lineno, s.end_lineno) if s is not None and not hasattr(s, "body") else (node.lineno, node.end_lineno)
            stmt = "\n".join(lines[a - 1:b])   # a simple statement whole; a compound one → the literal's own lines
            val = node.value if is_s else seg
            if (val.strip() if isinstance(val, str) else val.strip()) and not (
                    may_drop and _HOOK_ERR_PY_RE.search(stmt) and not _HOOK_SINK_RE.search(stmt)):
                out.append((node.lineno, node.col_offset, seg))
        for ch in ast.iter_child_nodes(node):
            visit(ch, inside_f or is_f, s)
    visit(tree, False, None)
    return [seg for _l, _c, seg in sorted(out)]


_HOOK_CAPTURE_RE = re.compile(r"2>&1|\bexec\s+2>|sys\.stderr\s*=\s*sys\.stdout|stderr\s*=\s*(?:subprocess\.)?STDOUT")
_HOOK_DEVNULL_RE = re.compile(r">\s*/dev/null\s+2>&1|&>\s*/dev/null")
_HOOK_SETE_RE = re.compile(r"^\s*set\s+(?:-[A-Za-z]*e|-o\s+errexit)", re.M)


def _hook_stderr_captured(src):
    """True when stderr text of `src` may reach a reader anyway: `2>&1` (a call or a group; `>/dev/null 2>&1`
    discards it), `exec 2>…`, `sys.stderr = sys.stdout` · `stderr=STDOUT`, or `set -e` with a command after an
    `>&2` line (that command may fail, and a failure is an exit the caller reads)."""
    if _HOOK_CAPTURE_RE.search(_HOOK_DEVNULL_RE.sub("", src)):
        return True
    if _HOOK_SETE_RE.search(src):
        code = [t for t in (ln.strip() for ln in src.split("\n")) if t and not t.startswith("#")]
        errs = [k for k, t in enumerate(code) if _HOOK_ERR_SH_RE.search(t)]
        return bool(errs) and any(t not in ("fi", "done", "}", "esac", ")") for t in code[errs[0] + 1:])
    return False


def _hook_text_units(src, path=""):
    """Ordered model-text units of one hook source: every non-empty string literal and heredoc body (a Python
    program handed to python3 → its own literals), plus a code line naming `[prdt `, a sink key or an injection
    source and the unquoted words of an echo / printf. Comments and Python docstrings are never units. Dropped:
    a literal on a statement writing only to stderr / a log file, when the source has no `exit 2` / `exit "$…"`
    path (shell or Python), is not under hooks/lib/ and whose stderr is never captured (`_hook_stderr_captured`) —
    when unsure, it counts."""
    may_drop = ("/lib/" not in path and not _HOOK_EXIT_SH_RE.search(src) and not _HOOK_EXIT_PY_RE.search(src)
                and not _hook_stderr_captured(src))
    units = _hook_py_units(src, may_drop) if path.endswith(".py") else None
    return units if units is not None else _hook_sh_units(src, may_drop)


def _hook_text_moved(old_srcs, new_srcs):
    """None when the two sides hold the same model-text units (as multisets), else `<basename>: <unit ≤60>` naming
    the first unit added (after side, file order) or else removed. Each side = [(path, text)] of its hook files."""
    def per(side):
        return [(p, _hook_text_units(t, p)) for p, t in side]
    old, new = per(old_srcs), per(new_srcs)
    from collections import Counter
    co, cn = Counter(u for _p, us in old for u in us), Counter(u for _p, us in new for u in us)
    if co == cn:
        return None
    for side, other in ((new, co), (old, cn)):
        left = Counter(other)
        for p, us in side:
            for u in us:
                if left[u] > 0:
                    left[u] -= 1
                    continue
                u = one_line(u)
                return f"{p.rsplit('/', 1)[-1]}: {u if len(u) <= 60 else u[:59] + '…'}"
    return "?"   # unreachable: unequal multisets always leave one unit unmatched


def _effect_path_classes(p):
    return {c for rx, c in _EFFECT_PATH_CLASS if rx.match(p)}


def _effect_order(cls):
    return [c for c in EFFECT_CLASSES if c in cls]


# ── T-1527: machine override change record (~/.prdt/overrides is no git: no commit names the ticket) ──
# The worktree guard captures each PO write of $PRDT_HOME/overrides/** (`effect-check --override-pre|--override-post`)
# into run/override-changes.json, one row per file {ts, session, root, tickets, file, before, tool}: a Write/Edit at
# PreToolUse with the bytes the write will leave (`after`; confirmed — and charged — only once the file is seen
# holding them, so a write that never landed charges no one), a Bash call by its PreToolUse capture
# (run/override-watch/<session>-<call>.json, only the override files its command names when it names any) compared at
# its PostToolUse, or — a call that exited non-zero gets none — at the session's next override call, Bash call or
# ticket close. `tickets` = the project's open tickets the writing turn names (prompt + tool calls, the call itself
# included); a turn naming none → no ticket. effect_scopes reads the rows as class `machine override`, so the Edit close, the
# Bash close watch, `fmt --check` and doctor (this machine only) judge it like a committed override. Accepted
# gaps: `prdt _override-defaults` (installer), a Bash write whose command text never names `overrides`, a call
# from a session with no project root. Any failure records nothing (a wrong refusal blocks ordinary closes).
OVR_RECORD = "override-changes.json"
OVR_WATCH_DIR = "override-watch"
OVR_ROWS_MAX = 500
OVR_TAIL_BYTES = 8 * 1024 * 1024
OVR_PRE_STALE_S = 86400
OVR_PRE_KEEP_S = 600   # another call's capture with no change yet: maybe still running — kept this long
_OVR_NAMED_RE = re.compile(r"overrides/((?:playbooks/)?[\w.-]+\.md)")


class OverrideRecordError(OSError):
    """The record cannot be read or written (run/ a link): the close is `not checked`, never refused."""
_OVR_ID_RE = re.compile(r"(?<![\w-])([A-Za-z][A-Za-z0-9]*-\d+[A-Za-z]?)(?![\w-])")


def _ovr_sha(p):
    try:
        if os.path.islink(p) or not os.path.isfile(p):
            return None
        with open(p, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def _ovr_files(home):
    """{path relative to $PRDT_HOME: sha256} of every regular file under $PRDT_HOME/overrides (links skipped)."""
    out, base = {}, Path(home) / "overrides"
    if not base.is_dir() or base.is_symlink():
        return out
    for dirpath, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if not os.path.islink(os.path.join(dirpath, d))]
        for fn in files:
            p = os.path.join(dirpath, fn)
            h = _ovr_sha(p)
            if h:
                out[os.path.relpath(p, home)] = h
    return out


def _ovr_open_tickets(root):
    """{id: status} of every ticket file of the project."""
    out = {}
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if not tdir.is_dir():
            continue
        for p in tdir.rglob("*.md"):
            if p.is_file() and not p.is_symlink():
                try:
                    fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8", errors="replace"))
                except Exception:
                    continue
                tid = fm.get("id") if isinstance(fm.get("id"), str) and fm.get("id") else p.stem
                out.setdefault(tid, fm.get("status"))
    return out


def _ovr_transcript_turns(transcript):
    """[[mention text, …] per turn] of a session transcript: a turn opens at each user prompt (not a tool result);
    its texts are the prompt and every tool call's input. Read from the tail (OVR_TAIL_BYTES)."""
    turns = [[]]
    try:
        with open(transcript, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - OVR_TAIL_BYTES))
            data = f.read().decode("utf-8", errors="replace")
    except (OSError, TypeError):
        return turns
    for line in data.splitlines():
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        msg = rec.get("message") if isinstance(rec, dict) else None
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        if rec.get("type") == "user":
            if rec.get("isMeta"):
                continue
            if isinstance(content, str):
                turns.append([content])
            elif isinstance(content, list):
                texts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") == "text"
                         and isinstance(b.get("text"), str)]
                if texts:
                    turns.append(texts)
        elif rec.get("type") == "assistant" and isinstance(content, list):
            for b in content:
                if isinstance(b, dict) and b.get("type") == "tool_use":
                    turns[-1].append(json.dumps(b.get("input"), ensure_ascii=False))
    return turns


def override_tickets(root, transcript, current=""):
    """The open tickets of `root` the session's current turn names (`current` = the call being judged, which
    the transcript may not hold yet), in order; none → the last open one the session named; none → []."""
    status = _ovr_open_tickets(root)
    is_open = lambda t: t in status and status[t] != "done"
    turns = _ovr_transcript_turns(transcript)
    turns[-1] = turns[-1] + ([current] if current else [])
    names = lambda texts: [m.group(1) for x in texts for m in _OVR_ID_RE.finditer(x)]
    return [t for t in dict.fromkeys(names(turns[-1])) if is_open(t)]


def _ovr_run_dir(home):
    run = Path(home) / "run"
    if run.is_symlink():
        raise OverrideRecordError("run/ is a link")
    return run


def _ovr_rows_load(home):
    p = _ovr_run_dir(home) / OVR_RECORD
    if not p.exists():
        return []
    if p.is_symlink():
        raise OSError("record is a link")
    rows = json.loads(p.read_text(encoding="utf-8")).get("rows")
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def _ovr_rows_add(home, new):
    if not new:
        return
    run = _ovr_run_dir(home)
    run.mkdir(parents=True, exist_ok=True)
    fd = os.open(run, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))
    try:   # one writer at a time: a flock on run/ itself (no lock file to write)
        fcntl.flock(fd, fcntl.LOCK_EX)
        rows = _ovr_confirm(home, _ovr_rows_load(home) + new)[-OVR_ROWS_MAX:]
        state_write(Path(home), run / OVR_RECORD, json.dumps({"rows": rows}, ensure_ascii=False))
    finally:
        os.close(fd)


def _ovr_safe(x):
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(x))


def _ovr_watch_path(home, session, call):
    return _ovr_run_dir(home) / OVR_WATCH_DIR / f"{_ovr_safe(session)[:120]}-{_ovr_safe(call)[:80]}.json"


def _ovr_confirm(home, rows):
    """A Write/Edit row is `confirmed` once its file is seen holding the bytes it would leave; a row never
    confirmed charges no one."""
    for r in rows:
        if not r.get("confirmed") and r.get("after") and _ovr_sha(os.path.join(home, r.get("file") or "")) == r["after"]:
            r["confirmed"] = True
    return rows


def _ovr_after(path, tool, tin):
    """sha256 of the bytes a Write/Edit/MultiEdit would leave, or None when it would fail or change nothing."""
    if tool == "Write":
        text = tin.get("content")
        return hashlib.sha256(text.encode("utf-8")).hexdigest() if isinstance(text, str) else None
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeDecodeError):
        return None
    edits = tin.get("edits") if tool == "MultiEdit" else [tin]
    if not isinstance(edits, list):
        return None
    for e in edits:
        old, new = (e or {}).get("old_string"), (e or {}).get("new_string")
        if not isinstance(old, str) or not isinstance(new, str) or not old or old == new:
            return None
        n = text.count(old)
        if n == 0 or (n > 1 and not e.get("replace_all")):
            return None
        text = text.replace(old, new) if e.get("replace_all") else text.replace(old, new, 1)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _ovr_named(home, command):
    """The override files (relative to $PRDT_HOME) a Bash command names, or None when it names none (→ all)."""
    got = sorted({"overrides/" + m.group(1) for m in _OVR_NAMED_RE.finditer(command or "")})
    return got or None


def _ovr_consume(home, session, call=None):
    """Compare this session's pending Bash captures with the files now: rows for every changed file. `call`'s own
    capture is always consumed; another call's (it exited non-zero, so no PostToolUse came, or it still runs) is
    consumed once it shows a change or is older than OVR_PRE_KEEP_S. Stale captures of any session go after a day."""
    wdir = _ovr_run_dir(home) / OVR_WATCH_DIR
    if not wdir.is_dir():
        return
    now_t = datetime.now().timestamp()
    pre_n = _ovr_safe(session)[:120] + "-"
    own = _ovr_watch_path(home, session, call).name if call else None
    rows = []
    for q in sorted(wdir.glob("*.json")):
        try:
            if q.is_symlink() or not q.is_file():
                continue
            age = now_t - q.stat().st_mtime
            if not q.name.startswith(pre_n):
                if age > OVR_PRE_STALE_S:
                    q.unlink()
                continue
            pre = json.loads(q.read_text(encoding="utf-8"))
            files = pre.get("files") if isinstance(pre, dict) else None
            if not isinstance(files, dict):
                q.unlink()
                continue
            cur = {f: _ovr_sha(os.path.join(home, f)) for f in files} if pre.get("named") else _ovr_files(home)
            changed = [f for f in sorted(set(cur) | set(files)) if cur.get(f) != files.get(f)]
            if q.name != own and not changed and age < OVR_PRE_KEEP_S:
                continue
            q.unlink()
            ts = datetime.now().isoformat(timespec="seconds")
            rows += [{"ts": ts, "session": session, "root": pre.get("root"), "tickets": pre.get("tickets") or [],
                      "file": f, "before": files.get(f), "tool": "Bash", "confirmed": True} for f in changed]
        except (OSError, ValueError):
            continue
    _ovr_rows_add(home, rows)


def override_record_pre(req):
    """PreToolUse: a Write/Edit/MultiEdit of $PRDT_HOME/overrides/** → its row now; a Bash call → its capture."""
    home = os.path.realpath(str(prdt_home()))
    root = os.path.realpath(req["root"])
    if not (Path(root) / ".prdt").is_dir():
        return
    _ovr_consume(home, req.get("session"))   # an earlier call of this session that exited non-zero
    tickets = override_tickets(root, req.get("transcript"), req.get("current") or "")
    tin = req.get("input") if isinstance(req.get("input"), dict) else {}
    if req.get("tool") == "Bash":
        named = _ovr_named(home, tin.get("command"))
        files = {f: _ovr_sha(os.path.join(home, f)) for f in named} if named else _ovr_files(home)
        p = _ovr_watch_path(home, req.get("session"), req.get("call"))
        p.parent.mkdir(parents=True, exist_ok=True)
        state_write(Path(home), p, json.dumps({"root": root, "tickets": tickets, "files": files, "named": bool(named)}))
        return
    f = os.path.realpath(req.get("file") or "")
    base = os.path.join(home, "overrides") + os.sep
    after = _ovr_after(f, req.get("tool"), tin) if f.startswith(base) else None
    if not after or after == _ovr_sha(f):
        return
    _ovr_rows_add(home, [{"ts": datetime.now().isoformat(timespec="seconds"), "session": req.get("session"),
                          "root": root, "tickets": tickets, "file": os.path.relpath(f, home),
                          "before": _ovr_sha(f), "after": after, "tool": req.get("tool"), "confirmed": False}])


def override_record_post(req):
    """PostToolUse of a Bash call (`call`), or a ticket close (no `call`): this session's pending captures → rows."""
    _ovr_consume(os.path.realpath(str(prdt_home())), req.get("session"), req.get("call"))


def machine_override_hits(root, tids):
    """{tid: [file, …]} of the record rows naming each ticket of `root` whose file now differs from the bytes
    before the write. Raises on an unreadable record."""
    home = os.path.realpath(str(prdt_home()))
    rows = _ovr_confirm(home, _ovr_rows_load(home))
    rr = os.path.realpath(str(root))
    out = {t: [] for t in tids}
    for r in rows:
        if r.get("root") != rr or not isinstance(r.get("tickets"), list) or not isinstance(r.get("file"), str):
            continue
        named = [t for t in tids if t in r["tickets"]]
        if not named or not r.get("confirmed"):
            continue
        for t in named:
            if r["file"] not in out[t]:
                out[t].append(r["file"])
    return out


def cmd_tickets_override_record(post):
    """`prdt tickets effect-check --override-pre|--override-post` — prdt-worktree-guard.sh's capture. stdin JSON
    {root, session, call, tool, file, transcript, current}. Prints nothing, exits 0 always."""
    try:
        req = json.loads(sys.stdin.read() or "{}")
        (override_record_post if post else override_record_pre)(req)
    except Exception:
        pass


def effect_scope(root, tid):
    """(classes, ref, errors, hook_text_detail) of ticket `tid` — `effect_scopes` for one id."""
    return effect_scopes(root, [tid])[tid]


def effect_scopes(root, tids):
    """T-1526 R2: {tid: (classes, ref, errors, detail)} for every id in `tids`, from ONE git log per repo.
    `detail` (T-1670) = `<basename>: <first moved unit>` when a hook-file commit moved model text, else None.
    Per ticket: the classes of scope text its own COMMITS changed (code repo: every ref, merges excluded;
    meta repo: `.prdt/overrides`), `ref` = the newest such commit's short hash, `errors` = one line per repo
    git could not read. An uncommitted change is never scope (whoever's it is): it is the E1 notice
    (`effect_uncommitted_classes`). A git failure is every id's error, as the per-id run reported it."""
    tids = list(dict.fromkeys(tids))
    if not tids:
        return {}
    idres = {t: re.compile(r"(?<![\w-])" + re.escape(t) + r"(?![\w-])") for t in tids}   # `(T-001a)` is not T-001
    grep = [a for t in tids for a in ("--grep", t)]   # several --grep are OR'd; -F makes each a plain string
    cls, ref, errors = {t: set() for t in tids}, {t: None for t in tids}, {t: [] for t in tids}
    detail = {t: None for t in tids}   # T-1670: `<basename>: <unit>` of the newest hook-file commit that moved model text
    croot = code_root(root)
    blobs = None   # T-1642: the one cat-file reader + disk cache of this call, opened on first need
    if (croot / ".git").exists():
        try:
            # --no-renames: a rename lists both paths, so the old one's text is in the before side (T-1585)
            out = _effect_git(["-C", str(croot), "log", "--no-merges", "--no-renames", "--all", "-F", *grep,
                               "--format=%x1e%h%x1f%s", "--name-only"], croot)
            for rec in out.split("\x1e")[1:]:
                head, _, files = rec.partition("\n")
                h, _, subj = head.partition("\x1f")
                trail = _EFFECT_TRAIL_RE.search(subj)
                if not trail:
                    continue
                if subj.split(":")[0].split("(")[0].strip() not in _EFFECT_COMMIT_TYPES:
                    continue
                named = [t for t in tids if idres[t].search(trail.group(1))]
                if not named:
                    continue
                fl = [f for f in files.splitlines() if f]
                got = set().union(*(_effect_path_classes(f) for f in fl)) if fl else set()
                # body + parts judged as one text: a string moved between them (T-1585 split) adds nothing
                clis = [f for f in fl if _effect_is_cli(f)]
                # T-1642: every named ticket already holds "hook text" → this verdict changes neither its classes nor
                # its ref (both set by an earlier commit), so the two parses are skipped
                if clis and any("hook text" not in cls[t] for t in named):
                    if blobs is None:
                        blobs = _EffectBlobs(croot)
                    if blobs.net_added([f"{h}^:{f}" for f in clis], [f"{h}:{f}" for f in clis]):
                        got.add("hook text")
                # T-1670: every hook file of the commit judged as one side; model text moved → "hook text", not "hook"
                hooks = [f for f in fl if _EFFECT_HOOK_RE.match(f)]
                moved = None
                if hooks:
                    got.discard("hook")
                    if all({"hook", "hook text"} <= cls[t] and detail[t] for t in named):
                        pass   # this verdict changes neither classes, ref nor detail of any named ticket
                    else:
                        if blobs is None:
                            blobs = _EffectBlobs(croot)
                        moved = blobs.hook_moved([f"{h}^:{f}" for f in hooks], [f"{h}:{f}" for f in hooks], hooks)
                        got.add("hook text" if moved else "hook")
                if got:
                    for t in named:
                        cls[t] |= got
                        ref[t] = ref[t] or h
                        if moved and detail[t] is None:
                            detail[t] = moved
        except _EffectGitError as e:
            for t in tids:
                errors[t].append(f"code repo: {e}")
        finally:
            if blobs is not None:
                blobs.close()
    gd = meta_git_dir(root)
    if gd.is_dir():
        try:
            prob = meta_git_trust_problem(root)
        except Exception as e:   # its own `git config --file` read can hang or fail like any git run
            prob = f"trust check failed: {e.__class__.__name__}"
        if prob:
            for t in tids:
                errors[t].append(f"meta repo: {prob}")
        else:
            try:
                out = _effect_git(["--git-dir", str(gd), "log", "-F", *grep,
                                   "--format=%x1e%h%x1f%s", "--name-only", "--", ".prdt/overrides"], root)
                for rec in out.split("\x1e")[1:]:
                    head, _, files = rec.partition("\n")
                    h, _, subj = head.partition("\x1f")
                    if any(f.startswith(".prdt/overrides/") for f in files.splitlines()):
                        for t in tids:
                            if idres[t].search(subj):
                                cls[t].add("override")
                                ref[t] = ref[t] or h
            except _EffectGitError as e:
                for t in tids:
                    errors[t].append(f"meta repo: {e}")
    try:   # T-1527: the machine override record (no git) — a write there charged to the ticket
        for t, files in machine_override_hits(root, tids).items():
            if files:
                cls[t].add("machine override")
                ref[t] = ref[t] or " · ".join(files)
    except Exception as e:
        why = str(e) if isinstance(e, OverrideRecordError) else e.__class__.__name__
        for t in tids:
            errors[t].append(f"machine override record: {why}")
    return {t: (_effect_order(cls[t]), ref[t], errors[t], detail[t]) for t in tids}


def effect_uncommitted_overrides(root):
    """True when the meta work tree holds an uncommitted `.prdt/overrides` change. A meta repo that is absent
    or untrusted → False; a git failure raises _EffectGitError."""
    gd = meta_git_dir(root)
    if not gd.is_dir():
        return False
    try:
        if meta_git_trust_problem(root):
            return False
    except Exception:
        return False
    return bool(_effect_git(["--git-dir", str(gd), "--work-tree", str(root),
                             "status", "--porcelain", "--", ".prdt/overrides"], root).strip())


def effect_uncommitted_classes(root):
    """Classes of scope paths with uncommitted changes (the E1 notice): the code repo's, and `override` when
    the meta work tree holds an uncommitted override change. A CLI change counts only when it adds a
    `[prdt …]` line. Raises _EffectGitError."""
    cls = set()
    if effect_uncommitted_overrides(root):
        cls.add("override")
    croot = code_root(root)
    if not (croot / ".git").exists():
        return _effect_order(cls)
    clis, hooks = [], []
    for line in _effect_git(["-C", str(croot), "status", "--porcelain", "-uall", "--", *EFFECT_CODE_PATHS],
                            croot).splitlines():
        old, _, new = line[3:].partition(" -> ")
        p = (new or old).strip().strip('"')
        cls |= _effect_path_classes(p)
        clis += [q.strip().strip('"') for q in (old, new) if q and _effect_is_cli(q.strip().strip('"'))]
        hooks += [q.strip().strip('"') for q in (old, new) if q and _EFFECT_HOOK_RE.match(q.strip().strip('"'))]
    if hooks:   # T-1670: HEAD vs the work tree, every changed hook file as one side

        def wt(p):
            return (croot / p).read_text(encoding="utf-8", errors="replace") if (croot / p).is_file() else ""
        cls.discard("hook")
        cls.add("hook text" if _hook_text_moved([(p, _effect_show_or_empty(croot, f"HEAD:{p}")) for p in hooks],
                                                [(p, wt(p)) for p in hooks]) else "hook")
    # body + parts judged as one text: a string moved between them (T-1585 split) adds nothing
    if clis and _effect_tag_net_added(
            "\n".join(_effect_show_or_empty(croot, f"HEAD:{p}") for p in clis),
            "\n".join((croot / p).read_text(encoding="utf-8", errors="replace") if (croot / p).is_file() else ""
                       for p in clis)):
        cls.add("hook text")
    return _effect_order(cls)


def _ticket_frame_sections(body):
    """{frame key: section text} of a ticket body (aliases resolved, e.g. `근거` → evidence)."""
    out = {}
    ms = list(H2_RE.finditer(body))
    for i, m in enumerate(ms):
        key, _exact = resolve_frame_heading(m.group(1))
        if key:
            end = ms[i + 1].start() if i + 1 < len(ms) else len(body)
            out[key] = out.get(key, "") + body[m.end():end]
    return out


def effect_behavior_only(classes):
    """T-1670: the scope is hook behavior alone — a `- behavior:` line can close it."""
    return bool(classes) and set(classes) <= {"hook"}


def effect_line_findings(body, classes=None):
    """The closed finding list over the `evidence` lines (scope judged only for which lines count):
    E2 no line · E3 case not in `problem` · E4 n < 3 · E5 no effect, no user quote · E6 not shown, no quote.
    T-1670: when `classes` is hook behavior only, a `- behavior:` line counts too (no user quote; E3 applies)."""
    sec = _ticket_frame_sections(body)
    ev, prob = sec.get("evidence", ""), sec.get("problem", "")
    reps, nos = list(EFFECT_REPLAY_RE.finditer(ev)), list(EFFECT_NOSHOW_RE.finditer(ev))
    behs = list(EFFECT_BEHAVIOR_RE.finditer(ev))
    beh_only = effect_behavior_only(classes)
    if not reps and not nos and not (beh_only and behs):
        return [{"code": "E2", "behavior_only": beh_only, "behavior_lines": bool(behs)}]
    out = []
    if beh_only:
        out += [{"code": "E3", "case": m.group("case")} for m in behs if m.group("case") not in prob]
    for m in reps:
        case = m.group("case")
        kb, nb, ka, na = (int(m.group(k)) for k in ("kb", "nb", "ka", "na"))
        if case not in prob:
            out.append({"code": "E3", "case": case})
        if nb < 3 or na < 3:
            out.append({"code": "E4", "case": case})
        if kb > nb or ka > na:   # k > n is not a count of n runs
            out.append({"code": "E4", "case": case, "k_over_n": f"before {kb}/{nb} · after {ka}/{na}"})
        if not (kb >= 1 and ka < kb) and not EFFECT_QUOTE_RE.search(m.group("tail")):
            out.append({"code": "E5", "case": case, "kb": kb, "ka": ka})
    for m in nos:
        if not EFFECT_QUOTE_RE.search(m.group("reason")):
            out.append({"code": "E6"})
    return out


def effect_named_ids(text):
    """The case ids an `- impact:` line names; `C-001 ~ C-003` expands to C-001 C-002 C-003 (a range that runs
    backwards or past EFFECT_ID_RANGE_MAX names nothing)."""
    def expand(m):
        pre, a, b = m.group(1), m.group(2), m.group(3)
        lo, hi = int(a), int(b)
        if hi < lo or hi - lo >= EFFECT_ID_RANGE_MAX:
            return " "
        return " ".join(pre + str(i).zfill(len(a)) for i in range(lo, hi + 1))
    return EFFECT_CASE_ID_RE.findall(EFFECT_ID_RANGE_RE.sub(expand, text))


def effect_impact_findings(body, impact):
    """T-1517: findings over the `- impact:` lines, given the ledger's impact case ids for the ticket's commits
    (`effect_impact_cases`). None → none required. A `- effect not shown: … · user 「…」` line stands in for it.
    E7 the impact lines leave an impact case out · E8 a line with n > m, or m = 0 while impact cases exist, or
    flipped n ≥ 1 without `· user 「<reply>」` (contracts/definition-of-done.md: each flipped case re-runs, the user decides)."""
    if not impact:
        return []
    ev = _ticket_frame_sections(body).get("evidence", "")
    ms = list(EFFECT_IMPACT_RE.finditer(ev))
    out = []
    for m in ms:
        n, mm = int(m.group("n")), int(m.group("m"))
        if n > mm or mm == 0:
            out.append({"code": "E8", "n": n, "m": mm, "recount": True, "cases": len(impact)})
        elif n >= 1 and not EFFECT_USER_REPLY_RE.search(m.group("tail")):
            out.append({"code": "E8", "n": n, "m": mm})
    if any(EFFECT_QUOTE_RE.search(m.group("reason")) for m in EFFECT_NOSHOW_RE.finditer(ev)):
        return out
    named = {c for m in ms for c in effect_named_ids(m.group("ids"))}
    missing = [c for c in impact if c not in named]
    return ([{"code": "E7", "missing": missing}] if missing else []) + out


def _effect_ticket_commits(croot, tid):
    """Short hashes of ticket `tid`'s own scope commits in the code repo, newest first — the same subject rule as
    `effect_scopes` (a commit type, the id in the trailing parenthesis, merges excluded)."""
    idre = re.compile(r"(?<![\w-])" + re.escape(tid) + r"(?![\w-])")
    out = _effect_git(["-C", str(croot), "log", "--no-merges", "--all", "-F", "--grep", tid, "--format=%h%x1f%s"], croot)
    hs = []
    for ln in out.splitlines():
        h, _, subj = ln.partition("\x1f")
        trail = _EFFECT_TRAIL_RE.search(subj)
        if trail and idre.search(trail.group(1)) and subj.split(":")[0].split("(")[0].strip() in _EFFECT_COMMIT_TYPES:
            hs.append(h)
    return hs


def effect_cases_at(root, led, when):
    """T-1804: the case ids (candidates left out) of ledger `led` as the meta repo held it at `when` (an ISO date):
    the ledger in the meta repo's newest commit touching it at or before `when`. No such commit → set() (no case
    existed then). None → no meta repo to read (a project without the meta split): the caller keeps every case.
    _EffectGitError / CasesError pass through."""
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return None
    rel = Path(led).resolve().relative_to(Path(root).resolve()).as_posix()
    loc = ["--git-dir", str(gd), "--work-tree", str(root)]
    h = _effect_git([*loc, "log", "-1", f"--until={when}", "--format=%H", "--", rel], root).strip()
    if not h:
        return set()
    text = _effect_git([*loc, "show", "--no-textconv", f"{h}:{rel}"], root)
    return {r["id"] for r in cases_parse_ledger(text) if not r.get("candidate")}


def _effect_last_commit_date(croot, hs):
    """T-1804: the newest committer date (strict ISO) among commits `hs`, or None."""
    out = _effect_git(["-C", str(croot), "show", "-s", "--format=%cI", *hs], croot)
    dates = []
    for x in out.split():
        try:
            dates.append(datetime.fromisoformat(x))
        except ValueError:
            continue
    return max(dates).isoformat() if dates else None


def effect_impact_cases(root, tid):
    """T-1517: (impact case ids, errors) — the ids `prdt cases plan` lists as impact cases for the changes of
    ticket `tid`'s own commits, over every case ledger. No ledger, or no commit → ([], []).
    T-1804: only cases the ledger held in the meta repo at the ticket's last commit count — date source: the newest
    committer date of the ticket's own commits (code repo), against the meta repo's commit dates of the ledger
    (`effect_cases_at`). A case added to the meta ledger later is not asked for."""
    ledgers = cases_ledger_paths(root)
    croot = code_root(root)
    if not ledgers or not (croot / ".git").exists():
        return [], []
    try:
        hs = _effect_ticket_commits(croot, tid)
        if not hs:
            return [], []
        changes = {}
        for h in reversed(hs):
            diff = _effect_git(["-C", str(croot), "show", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--format=", h], croot)
            for path, lines in cases_diff_changes(diff).items():
                changes.setdefault(path, []).extend(lines)
    except _EffectGitError as e:
        return [], [f"case ledger: {e}"]

    def read_new(path):
        try:
            return _effect_git(["-C", str(croot), "show", "--no-textconv", f"{hs[0]}:{path}"], croot)
        except _EffectGitError:
            return None
    hooks = cases_hook_moments(cases_hook_registrations(croot))
    ids, errors = [], []
    try:
        when = _effect_last_commit_date(croot, hs)
    except _EffectGitError as e:
        when = None
        errors.append(f"case ledger: the ticket's last commit date unread ({e}); every case counted")
    for led in ledgers:
        try:
            rows = cases_parse_ledger(led.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, CasesError) as e:
            errors.append(f"case ledger {led.name}: unreadable ({getattr(e, 'key', e.__class__.__name__)})")
            continue
        then = None
        if when:
            try:
                then = effect_cases_at(root, led, when)
            except (_EffectGitError, CasesError, ValueError) as e:
                errors.append(f"case ledger {led.name}: meta history unread ({getattr(e, 'key', e)}); every case counted")
        ids += [c for c in cases_plan(rows, changes, read_new, hooks)["impact"]
                if c not in ids and (then is None or c in then)]
    return ids, errors


def effect_check_problems(root, fm, body, tid, scope=None):
    """T-1440: the one effect check → {classes, ref, findings, errors}. `findings` is empty for a ticket
    out of scope. `scope` = this ticket's `effect_scopes()` entry a caller already holds (T-1526 R2).
    T-1517: in scope, the ledger's impact cases for the ticket's commits need the `- impact:` line too."""
    cls, ref, errors, detail = scope if scope is not None else effect_scope(root, tid)
    findings, impact, ierr = [], [], []
    if cls:
        findings = effect_line_findings(body, cls)
        if effect_impact_due(fm):
            impact, ierr = effect_impact_cases(root, tid)
            errors = list(errors) + ierr
            findings += effect_impact_findings(body, impact)
    return {"classes": cls, "ref": ref, "findings": findings, "errors": errors, "detail": detail, "impact": impact,
            "impact_errors": ierr}


def effect_finding_text(f, res):
    c = f["code"]
    case = one_line(f.get("case", ""))
    if c == "E2":
        if f.get("behavior_only"):
            return (f"it edits {' · '.join(res['classes'])} ({res['ref']}), behavior only, and `evidence` has no "
                    "`- behavior: <case from problem> · before <observed> · after <observed> "
                    "(<QA dispatch id | live measure>)` line (or a replay / not-shown line)")
        names = [f"hook text ({res['detail']})" if k == "hook text" and res.get("detail") else k for k in res["classes"]]
        return (f"it edits {' · '.join(names)} ({res['ref']}) and `evidence` has no "
                "`- replay: <case from problem> · before k/n · after k/n` (n≥3, live, no stub) or "
                "`- effect not shown: <reason> · user 「<reply>」` line"
                + (" (a `behavior` line covers a behavior-only hook edit, not this)" if f.get("behavior_lines") else ""))
    if c == "E3":
        return f"replay case `{case}` is not a string from problem"
    if c == "E4":
        if f.get("k_over_n"):
            return f"replay `{case}` has k > n ({f['k_over_n']})"
        return f"replay `{case}` has n < 3 per arm"
    if c == "E5":
        return f"replay `{case}` shows no effect (before {f['kb']}, after {f['ka']}) and has no `· user 「<reply>」`"
    if c == "E7":
        return (f"its commits reach case-ledger impact case(s) {', '.join(f['missing'])} and `evidence` has no "
                "`- impact: <case ids> · flipped n/m` line naming them (or `- effect not shown: <reason> · user 「<reply>」`)")
    if c == "E8":
        if f.get("recount"):
            return (f"impact line counts {f['n']} flipped of {f['m']} run while {f['cases']} impact case(s) exist")
        return f"impact line flipped {f['n']}/{f['m']} and has no `· user 「<reply>」`"
    return "`effect not shown` has no `· user 「<reply>」`"


def effect_deny_text(tid, res, worker=False):
    """The close refusal (E2 · E4 · E5 · E6 · E7 · E8), or None."""
    refs = [f for f in res["findings"] if f["code"] in EFFECT_REFUSING]
    if not refs:
        return None
    finding = "; ".join(effect_finding_text(f, res) for f in refs)
    if worker:
        nxt = "return `blocked` naming this close."
    else:
        acts = list(dict.fromkeys(_EFFECT_ACTS["E2b" if f.get("behavior_only") else "E8b" if f.get("recount") else f["code"]] for f in refs))
        nxt = "; ".join(acts) + "; then close again."
    return f"{EFFECT_TAG} close of {one_line(tid)} refused: {finding}. Next: {nxt}"


def effect_check_due(fm):
    """The ONE date rule — `fmt --check` · doctor · the close gate all call it. Binds a `done` ticket closed on/after EFFECT_CHECK_LANDING_DATE. No `closed:` →
    judged by `created` (a ticket is closed after it is created); a malformed `closed:` is checked, never read
    as old (T-715). Pre-frame tickets (created before TICKET_FRAME_LANDING_DATE) are skipped like `fmt`."""
    if fm.get("status") != "done":
        return False
    created = fm.get("created")
    cv = isinstance(created, str) and bool(TICKET_CREATED_DATE_RE.match(created))
    if cv and created < TICKET_FRAME_LANDING_DATE:
        return False
    closed = fm.get("closed")
    if isinstance(closed, str) and TICKET_CREATED_DATE_RE.match(closed):
        return closed >= EFFECT_CHECK_LANDING_DATE
    if closed in (None, ""):
        return not cv or created >= EFFECT_CHECK_LANDING_DATE
    return True


def effect_impact_due(fm):
    """E7/E8 bind a ticket closed on/after EFFECT_IMPACT_LANDING_DATE; no valid `closed:` → the day of the write."""
    closed = fm.get("closed")
    if isinstance(closed, str) and TICKET_CREATED_DATE_RE.match(closed):
        return closed >= EFFECT_IMPACT_LANDING_DATE
    return effect_today() >= EFFECT_IMPACT_LANDING_DATE


def effect_today():
    """The day a close write happens: PRDT_EFFECT_TODAY (YYYY-MM-DD, a test's injected clock) else the local date."""
    v = os.environ.get("PRDT_EFFECT_TODAY", "")
    return v if TICKET_CREATED_DATE_RE.match(v) else datetime.now().strftime("%Y-%m-%d")


def effect_gate_due(fm):
    """The close gate sees the MOMENT: a write moving a ticket to done on/after EFFECT_CHECK_LANDING_DATE is
    the close, whatever `closed:` it carries or lacks (the write dates it). Frame-cutoff tickets stay skipped.
    Before the landing date the stored-date rule (`effect_check_due`) applies, as for fmt · doctor."""
    if fm.get("status") != "done":
        return False
    created = fm.get("created")
    if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
        return False
    return effect_today() >= EFFECT_CHECK_LANDING_DATE or effect_check_due(fm)


def effect_report(root, fm, body, tid, scopes=None):
    """(problems, notes) for `fmt --check` · doctor: one `effect check — …` line per finding, and a
    `not run` note when no scope could be read (never counted as a violation). `scopes` = an
    `effect_scopes()` result covering the due tickets (T-1526 R2: one git pass for all of them)."""
    if not effect_check_due(fm):
        return [], []
    res = effect_check_problems(root, fm, body, tid, (scopes or {}).get(tid))
    probs = [f"effect check — {effect_finding_text(f, res)}" for f in res["findings"]]
    notes = [f"effect check not run — {e}" for e in (res["errors"] if not res["classes"] else res["impact_errors"])]
    return probs, notes


# T-1634: `outcome present` is a close check too — the same rule `tickets fmt --check` holds (`status: done
# requires outcome`; a decision's bare `### why|how|module|what` scaffold is not a filled outcome), judged at
# the close write so a ticket cannot reach `done` with an empty outcome by Write, Edit or Bash (the
# worktree guard's PostToolUse close watch calls this same gate). Pre-frame tickets are skipped like fmt.
CLOSE_TAG = "[prdt close check]"


def close_outcome_missing(fm, body):
    """True when a `done` ticket's `outcome` is empty (a decision scaffold of bare headings counts as empty)."""
    if fm.get("status") != "done":
        return False
    created = fm.get("created")
    if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
        return False
    if fm.get("type") == "decision" and decision_answer_fm(fm, body, prose_answered=lambda _b: False)["answered"]:
        return False  # T-1831: the answer keys hold the user's answer
    return not _DECISION_OUTCOME_HEADING_RE.sub("", _ticket_frame_sections(body).get("outcome", "")).strip()


def close_outcome_deny_text(tid, worker=False):
    nxt = "return `blocked` naming this close." if worker else "write what the work changed into `outcome`; then close again."
    return f"{CLOSE_TAG} close of {one_line(tid)} refused: `outcome` is empty. Next: {nxt}"


def cmd_tickets_effect_gate():
    """`prdt tickets effect-check --gate` — prdt-worktree-guard.sh's close refusal. stdin JSON
    {root, path, content (the ticket AFTER the write), worker} → stdout JSON {deny, notice}. Exits 0 always;
    any failure is a `notice` (not checked), never a deny."""
    out, tid = {"deny": None, "notice": None}, "?"
    try:
        req = json.loads(sys.stdin.read() or "{}")
        root, path, content = Path(req["root"]), Path(req["path"]), req["content"]
        tid = path.stem
        if not isinstance(content, str) or not (root / ".prdt").is_dir():
            raise ValueError("bad request")
        fm, _ = parse_frontmatter_text(content)
        tid = fm["id"] if isinstance(fm.get("id"), str) and fm.get("id") else tid
        _hdr, body = split_ticket_header_body(content)
        denies = []
        if close_outcome_missing(fm, body):
            denies.append(close_outcome_deny_text(tid, worker=bool(req.get("worker"))))
        if effect_gate_due(fm):
            res = effect_check_problems(root, fm, body, tid)
            d = effect_deny_text(tid, res, worker=bool(req.get("worker")))
            if d:
                denies.append(d)
            shown = res["errors"] if not res["classes"] else res["impact_errors"]
            if shown:
                out["notice"] = EFFECT_NOT_CHECKED.format(tid=one_line(tid), why=one_line("; ".join(shown)))
        out["deny"] = " ".join(denies) or None
    except Exception as e:
        out = {"deny": None, "notice": EFFECT_NOT_CHECKED.format(tid=one_line(tid), why=f"check failed: {e.__class__.__name__}")}
    print(json.dumps(out, ensure_ascii=False))


# a write that says done in any spelling: `status: "done"` · `status:done` · a bare `done` line of an Edit
_EFFECT_DONE_RE = re.compile(r"^[ \t]*(?:status:[ \t]*)?['\"]?done['\"]?[ \t]*$", re.M)


def _effect_written_text(ev):
    tin = ev.get("tool_input") or {}
    if ev.get("tool_name") == "Write":
        return tin.get("content") or ""
    if ev.get("tool_name") == "Edit":
        return tin.get("new_string") or ""
    return "\n".join(e.get("new_string") or "" for e in (tin.get("edits") or []) if isinstance(e, dict))


def _effect_notice_lines(root, ev, tid, text, fm):
    """T-1440 PostToolUse notices after a close write (the write's own text sets `status: done`):
    E3 (replay case not copied from `problem`) and E1 (no commit names the ticket while the code repo holds
    uncommitted scope changes). Each line once per ticket per session (run/prior-tickets/<session>.json,
    key `effect:<tid>`). Any failure → no line."""
    try:
        created = fm.get("created")
        if fm.get("status") != "done" or not _EFFECT_DONE_RE.search(_effect_written_text(ev)):
            return []
        if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
            return []
        _hdr, body = split_ticket_header_body(text)
        res = effect_check_problems(root, fm, body, tid)
        t = one_line(tid)
        lines = [f"{EFFECT_TAG} {t}: replay case `{one_line(f['case'])}` is not a string from problem; copy it from there."
                 for f in res["findings"] if f["code"] == "E3"]
        if not res["classes"] and not res["errors"]:
            u = effect_uncommitted_classes(root)
            if u:
                code_u = [c for c in u if c != "override"]
                where = []
                if code_u:
                    where.append(f"the code repo has uncommitted {' · '.join(code_u)} changes")
                if "override" in u:
                    where.append("the meta repo has uncommitted override changes")
                lines.append(f"{EFFECT_TAG} {t} closed while {' and '.join(where)} and no "
                             f"commit names {t}: if they are its work, reopen, commit with ({t}), close again.")
        if not lines:
            return []
        seen_p = _prior_seen_path(ev.get("session_id"))
        seen = {}
        if seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        key = f"effect:{tid}"
        already = set(seen.get(key) or [])
        new = [ln for ln in lines if ln not in already]
        if new and seen_p is not None:
            seen[key] = sorted(already | set(new))
            _prior_seen_save(seen_p, seen)
        return new
    except Exception:
        return []
