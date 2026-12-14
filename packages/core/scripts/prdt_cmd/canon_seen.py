# prdt CLI part `canon_seen` (T-1802): canon-last-seen record · override re-review notice
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("canon_seen")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1802: which installed canon the override layer was last reviewed against ──
# Record (tooling-owned home run/, contracts/runtime-writes.md: a new file under run/ needs no carve-out):
#   $PRDT_HOME/run/canon-seen/machine.json            machine override lines (~/.prdt/overrides/**)
#   $PRDT_HOME/run/canon-seen/projects/<key>.json     one project's lines (<root>/.prdt/overrides/*.md)
#   $PRDT_HOME/run/canon-seen/stamps/<key>            session-start gate: absent, or older than the
#                                                     installed discipline/ dir → the hook runs `check`
# <key> = the project root path with `%` → `%25` and `/` → `%2F` (bash computes the same with builtins);
# `-` = no project. A record holds the canon's line hashes (no text), so the diff needs no git.
# Matching rule ("shares key terms with"), cheap and stated: a canon line that is new or edited since the
# record, and an override bullet line, share >= CANON_MIN_SHARED key terms AND those shared terms are at
# least CANON_MIN_RATIO of the override line's key terms. Key term = a lowercased word of >= 4 chars (or a
# hangul run of >= 2), outside CANON_STOP, one plural/tense suffix stripped. A canon line only removed is
# not matched (no text left to compare).
CANON_SEEN_PARTS = ("run", "canon-seen")
CANON_SKIP = ("discipline/designer/style-library/",)   # reference material, not rules
CANON_MIN_SHARED = 4
CANON_MIN_RATIO = 0.5
CANON_NOTICE_MAX = 8          # override lines named in one notice; the rest counted
CANON_NOTICE_MAX_BYTES = 1500
CANON_OVR_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.md$")
CANON_BULLET_RE = re.compile(r"^[ \t]*[-*][ \t]+(?:@[a-z0-9][a-z0-9-]{0,63}:[ \t]*)?(.*\S)[ \t]*$")
CANON_TERM_RE = re.compile(r"[a-z0-9][a-z0-9_.\-/]*[a-z0-9]|[가-힣]{2,}")
CANON_STOP = frozenset("""
a an the and or nor but not no none never only also any all each every both either this that these those
with without from into onto over under than then there their them they its it is are was were be been being
has have had does did done do for of on in at to by as per via one two your you yours our we who whom whose
what which when where while why how so such same other others another more most less least very just own
else ever here line lines file files rule rules text step steps before after first next last until unless
once twice prdt user users persona personas override overrides
""".split())


def canon_key(root):
    """The record / stamp name of a project root (None → `-`, the machine-only check)."""
    if not root:
        return "-"
    k = str(root).replace("%", "%25").replace("/", "%2F")
    return k if len(k.encode("utf-8")) <= 200 else "sha-" + hashlib.sha256(str(root).encode("utf-8")).hexdigest()[:32]


def canon_files_from_dir(core):
    """{rel: text} of the rule canon under `core` (a prdt home, or packages/core): discipline/**/*.md minus
    CANON_SKIP, plus doctrine.md. Links are not followed."""
    core = Path(core)
    out = {}
    d = core / "discipline"
    if d.is_dir():
        for p in sorted(d.rglob("*.md")):
            rel = p.relative_to(core).as_posix()
            if p.is_symlink() or not p.is_file() or any(rel.startswith(s) for s in CANON_SKIP):
                continue
            out[rel] = p.read_bytes().decode("utf-8", "replace")
    doc = core / "doctrine.md"
    if doc.is_file() and not doc.is_symlink():
        out["doctrine.md"] = doc.read_bytes().decode("utf-8", "replace")
    return out


def canon_files_from_rev(repo, rev):
    """(files, sha) of the rule canon at `rev` of the git repo holding `repo` (its packages/core)."""
    import tarfile, io
    env = _scrubbed_git_env() if "_scrubbed_git_env" in globals() else None

    def git(*a, raw=False):
        r = subprocess.run(["git", "-C", str(repo), *a], env=env, capture_output=True, timeout=120,
                           stdin=subprocess.DEVNULL)
        if r.returncode != 0:
            raise CanonSeenError(f"prdt canon-seen: git {' '.join(a[:2])} failed in {repo}: "
                                 f"{(r.stderr.decode('utf-8', 'replace').strip().splitlines() or ['?'])[-1]}")
        return r.stdout if raw else r.stdout.decode("utf-8", "replace").strip()
    top = git("rev-parse", "--show-toplevel")
    sha = git("rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}")
    data = subprocess.run(["git", "-C", top, "archive", "--format=tar", sha, "--", "packages/core/discipline",
                           "packages/core/doctrine.md"], env=env, capture_output=True, timeout=120,
                          stdin=subprocess.DEVNULL)
    if data.returncode != 0:
        raise CanonSeenError(f"prdt canon-seen: git archive {sha[:8]} failed in {top}")
    out = {}
    with tarfile.open(fileobj=io.BytesIO(data.stdout)) as tf:
        for m in tf.getmembers():
            if not m.isfile() or not m.name.startswith("packages/core/"):
                continue
            rel = m.name[len("packages/core/"):]
            if not (rel == "doctrine.md" or (rel.startswith("discipline/") and rel.endswith(".md"))) \
                    or any(rel.startswith(s) for s in CANON_SKIP):
                continue
            out[rel] = tf.extractfile(m).read().decode("utf-8", "replace")
    return out, sha


def _canon_norm(line):
    return " ".join(line.split())


def _canon_hash(line):
    return hashlib.sha256(_canon_norm(line).encode("utf-8")).hexdigest()[:12]


def canon_digest(files):
    h = hashlib.sha256()
    for rel in sorted(files):
        h.update(rel.encode("utf-8") + b"\0" + files[rel].encode("utf-8") + b"\0")
    return h.hexdigest()[:16]


def canon_lines(files):
    return {rel: sorted({_canon_hash(l) for l in text.split("\n") if l.strip()}) for rel, text in files.items()}


def canon_changed(old_lines, files):
    """[(rel, heading, line)] — each non-blank canon line of `files` whose hash the record lacks for that
    file (new or edited), with the nearest `#` heading above it (`(frontmatter)` before the first)."""
    out = []
    for rel in sorted(files):
        seen = set(old_lines.get(rel) or ())
        heading, fm = "", False
        for i, l in enumerate(files[rel].split("\n")):
            if i == 0 and l.strip() == "---":
                fm = True
                heading = "(frontmatter)"
                continue
            if fm and l.strip() == "---":
                fm = False
                heading = ""
                continue
            if not fm and re.match(r"^#{1,6}\s", l):
                heading = l.lstrip("#").strip()
            if l.strip() and _canon_hash(l) not in seen:
                out.append((rel, heading, l))
    return out


def canon_terms(s):
    out = set()
    for t in CANON_TERM_RE.findall(str(s).lower()):
        if (len(t) < 4 and not re.match(r"[가-힣]", t)) or t in CANON_STOP:
            continue
        for suf in ("ing", "ed", "es", "s"):
            if len(t) > 5 and t.endswith(suf):
                t = t[:-len(suf)]
                break
        out.add(t)
    return out


def canon_match(override_line, canon_line):
    """The shared key terms when `canon_line` shares key terms with `override_line` (rule above), else None."""
    o = canon_terms(override_line)
    shared = o & canon_terms(canon_line)
    if o and len(shared) >= CANON_MIN_SHARED and len(shared) >= CANON_MIN_RATIO * len(o):
        return shared
    return None


def canon_override_files(home, root):
    """{"machine": [(shown, path)], "project": [...]} — the override files the record covers: machine
    `overrides/*.md` + `overrides/playbooks/*.md`, project `.prdt/overrides/*.md`. Plain files whose name
    is one safe token only (the name is printed in the notice)."""
    def ls(d, shown):
        if not d.is_dir() or d.is_symlink():
            return []
        return [(f"{shown}/{p.name}", p) for p in sorted(d.iterdir())
                if CANON_OVR_NAME_RE.match(p.name) and p.is_file() and not p.is_symlink()]
    h = Path(home)
    out = {"machine": ls(h / "overrides", "~/.prdt/overrides") + ls(h / "overrides" / "playbooks", "~/.prdt/overrides/playbooks")}
    out["project"] = ls(Path(root) / ".prdt" / "overrides", ".prdt/overrides") if root else []
    return out


def canon_override_lines(path):
    try:
        text = Path(path).read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return []
    out = []
    for n, raw in enumerate(text.split("\n"), 1):
        m = CANON_BULLET_RE.match(raw)
        if m:
            out.append((n, m.group(1)))
    return out


class CanonSeenError(Exception):
    """A record that could not be read from a revision or written; `cmd_canon_seen` exits with it."""


def _canon_rec_path(home, scope, root):
    base = Path(home).joinpath(*CANON_SEEN_PARTS)
    return base / "machine.json" if scope == "machine" else base / "projects" / f"{canon_key(root)}.json"


def canon_record_read(home, scope, root):
    p = _canon_rec_path(home, scope, root)
    try:
        if p.is_symlink():
            return None
        rec = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return rec if isinstance(rec, dict) and isinstance(rec.get("lines"), dict) and rec.get("canon") else None


def canon_record_write(home, scope, root, files, commit, notified=None):
    rec = {"v": 1, "canon": canon_digest(files), "commit": commit, "seen_at": now_iso(),
           "lines": canon_lines(files), "notified": notified}
    state_write(Path(home), _canon_rec_path(home, scope, root), json.dumps(rec, sort_keys=True) + "\n", mode=0o600)
    return rec


def _canon_install_commit(home):
    try:
        for ln in (Path(home) / "install-origin").read_text(encoding="utf-8").splitlines():
            if ln.startswith("commit=") and ln[7:].strip() not in ("", "none"):
                return ln[7:].strip()
    except (OSError, UnicodeDecodeError):
        pass
    return None


def _canon_stamp(home, root, remove=False):
    p = Path(home).joinpath(*CANON_SEEN_PARTS, "stamps", canon_key(root))
    if remove:
        try:
            if p.is_file() or p.is_symlink():
                p.unlink()
        except OSError:
            pass
        return
    state_write(Path(home), p, now_iso() + "\n", mode=0o600)


def canon_seen_check(home, root, latch=True):
    """The session-start notice ("" = nothing to say) for the installed canon vs each scope's record.
    No record → the installed canon becomes the record, silently. Canon unchanged, or this canon already
    notified → nothing. Changed with no matching override line → the record moves to the installed canon.
    Matches → the notice; the record stays (the lines are still unreviewed) and `notified` = this canon,
    so it prints at most once per canon change. The stamp is written last either way. `latch=False`
    (`prdt canon-seen check` in a terminal) writes nothing and lists every match, notified or not."""
    home = Path(home)
    cur = canon_files_from_dir(home)
    if not cur:
        return ""
    dig, commit = canon_digest(cur), _canon_install_commit(home)
    files = canon_override_files(home, root)
    hits, olds = [], set()
    for scope in ("machine", "project") if root else ("machine",):
        rec = canon_record_read(home, scope, root)
        if rec is None:
            if latch:
                canon_record_write(home, scope, root, cur, commit)
            continue
        if rec["canon"] == dig or (latch and rec.get("notified") == dig):
            continue
        changed = canon_changed(rec["lines"], cur)
        found = []
        for shown, path in files[scope]:
            for n, text in canon_override_lines(path):
                clauses = {}
                for rel, heading, line in changed:
                    sh = canon_match(text, line)
                    if sh and len(sh) > clauses.get((rel, heading), 0):
                        clauses[(rel, heading)] = len(sh)
                if clauses:
                    best = sorted(clauses.items(), key=lambda kv: (-kv[1], kv[0]))[:2]
                    found.append((scope, shown, n, [c for c, _ in best]))
        if not found:
            if latch:
                canon_record_write(home, scope, root, cur, commit)
            continue
        if latch:
            rec["notified"] = dig
            state_write(home, _canon_rec_path(home, scope, root), json.dumps(rec, sort_keys=True) + "\n", mode=0o600)
        hits += found
        olds.add((rec.get("commit") or rec["canon"])[:8])
    if latch:
        _canon_stamp(home, root)
    return canon_notice(hits, sorted(olds), (commit or dig)[:8]) if hits else ""


def canon_notice(hits, olds, new):
    def clause(rel, heading):
        h = heading if len(heading) <= 70 else heading[:69] + "…"
        return f"{rel}" + (f" § {h}" if h else "")
    head = (f"Canon changed since these override lines were last reviewed ({' · '.join(olds)} → {new}); "
            f"each shares key terms with a changed clause:\n")
    tail = ("First reply, beside the user's ask: per line, Read it and its clause, name both, "
            "propose keep · amend · drop as covered, ask the user; change only on their word, per "
            "`contracts/overrides.md` §Record. Then `prdt canon-seen reviewed`; until then the lines return "
            "at the next canon update.")
    rows, used = [], len(head.encode("utf-8")) + len(tail.encode("utf-8"))
    for i, (scope, shown, n, clauses) in enumerate(hits):
        row = f"- {scope} {shown} L{n} ↔ " + " · ".join(clause(r, h) for r, h in clauses) + "\n"
        if i >= CANON_NOTICE_MAX or used + len(row.encode("utf-8")) > CANON_NOTICE_MAX_BYTES:
            rows.append(f"- +{len(hits) - i} more: `prdt canon-seen check` lists all\n")
            break
        rows.append(row)
        used += len(row.encode("utf-8"))
    return head + "".join(rows) + tail


def canon_seen_reviewed(home, root, rev=None, repo=None):
    """Record a canon as reviewed for the machine scope and, inside a project, that project's scope:
    the installed one, or `rev` of `repo` (a case setup places an older canon this way). Clears the
    project's stamp so the next PO session start compares again. Returns (commit or digest, scopes)."""
    home = Path(home)
    if rev:
        files, commit = canon_files_from_rev(repo or ".", rev)
    else:
        files, commit = canon_files_from_dir(home), _canon_install_commit(home)
    if not files:
        raise CanonSeenError(f"prdt canon-seen: no canon found ({'rev ' + rev if rev else home})")
    scopes = ("machine", "project") if root else ("machine",)
    for scope in scopes:
        canon_record_write(home, scope, root, files, commit)
    _canon_stamp(home, root, remove=True)
    return (commit or canon_digest(files))[:8], scopes


def cmd_canon_seen(args):
    home, root = prdt_home(), find_project_root()
    try:
        if args.action == "check":
            if getattr(args, "session_start", False):
                try:
                    out = canon_seen_check(home, root)
                except Exception:      # the session start never fails on this
                    out = ""
            else:
                out = canon_seen_check(home, root, latch=False) or "prdt canon-seen: nothing to re-review"
            if out:
                print(out)
            return
        what, scopes = canon_seen_reviewed(home, root, rev=args.rev, repo=args.repo)
        print(msg(load_messages(), "canon_seen.reviewed", what=what, scopes=" · ".join(scopes)))
    except (CanonSeenError, OSError) as e:
        sys.exit(str(e))
