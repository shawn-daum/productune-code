# prdt CLI part `tickets_prior` (T-1585): prior tickets on the same place (T-1471) — tickets prior [--hook]
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("tickets_prior")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-1471: prior tickets that touched the same place, at ticket-write time ────
# WHY (T-1469): the PO wrote symptom-only options for a defect already patched
# four times because that history was not in its input when it wrote them. On a
# PO Write/Edit of a `type: impl|decision` ticket, prdt-prior-tickets.sh runs
# `prdt tickets prior --hook`, which lists the OTHER tickets that touched the
# same file, hook or feature the body names, as PostToolUse additionalContext.
#
# Anchors read from the written body (frontmatter `feature:` included):
#   file     a path or basename with a code extension that `git ls-files` finds
#            in the code repo (≤ _PRIOR_MAX_PATHS paths, so `index.ts` is no anchor);
#   symbol   a backticked snake_case / camelCase identifier; its defining file at
#            the code repo's HEAD (`def|function|class|const|let|var NAME`, tests
#            excluded — HEAD, so an uncommitted edit in progress never hides it) joins the files;
#   hook     a `[prdt <name>]` tag; the non-test code file at HEAD that prints it joins the files;
#   feature  the ticket's `feature:` value (weakest; ranks last).
# A ticket matches when its body names one of those anchors, cites a commit that
# changed an anchor file, or its id is in such a commit's subject (git log of the
# code repo — the record of who touched the file, ticket body or not). No new
# index: the ticket md files (scan_tickets) and git are the sources.
# Each ticket's rows print once per session (run/prior-tickets/<session>.json):
# a later edit of the same ticket prints only ids not listed yet (the overflow past
# the row cap counts as listed — its tail line names the CLI), else nothing.

# Wording: T-1472's draft, confirmed by the user (T-1473 = A). 1st %s = the
# matched file/hook/feature names, 2nd %s = the rows (`id · title · status`, `; `-joined).
PRIOR_TICKETS_HEAD = ("[prdt fix history] prior tickets on %s: %s. "
                      "If 2+ fixed this same defect → Triage: fix the assumption they share.")
PRIOR_TICKETS_MORE = "+{k} more: prdt tickets prior {tid}"
_PRIOR_HOOK_MAX_ROWS = 30
_PRIOR_MAX_PATHS = 3
_PRIOR_TYPES = ("impl", "decision")
_PRIOR_CODE_EXT = r"(?:sh|py|ts|tsx|mts|cts|mjs|cjs|js|jsx|json|md|css|html|yml|yaml|toml|sql|swift|go|rs)"
_PRIOR_FILE_RE = re.compile(r"(?<![\w.@/-])((?:[\w.-]+/)*([\w][\w.-]*\." + _PRIOR_CODE_EXT + r"))(?![\w-])")
_PRIOR_SYMBOL_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_]{3,})`")
_PRIOR_TAG_RE = re.compile(r"\[prdt ([a-z][a-z0-9 -]{1,40})\]")
_PRIOR_HEX_RE = re.compile(r"(?<![0-9A-Za-z])([0-9a-f]{7,40})(?![0-9A-Za-z])")
_PRIOR_ID_RE = re.compile(r"(?<![\w-])([A-Z][A-Z0-9]*-\d+)(?![\w-])")
_PRIOR_GIT_TIMEOUT_S = 5


def _prior_git(croot, args):
    # T-1693: reached by prdt-prior-tickets.sh outside any sandbox → the shared hook-git hardening
    try:
        r = subprocess.run(hook_git_argv(["-C", str(croot)] + args, croot, _PRIOR_GIT_TIMEOUT_S), cwd=str(croot),
                           env=_scrubbed_git_env(), capture_output=True, text=True,
                           timeout=_PRIOR_GIT_TIMEOUT_S, errors="replace", stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout if r.returncode in (0, 1) else None


def _prior_is_symbol(s):
    return "_" in s.strip("_") or re.search(r"[a-z][A-Z]", s) is not None


def prior_anchors(root, text):
    """{'files': {basename: [code paths]}, 'symbols': [...], 'tags': [...],
    'feature': str|None} named by a ticket's text."""
    fm, body = parse_frontmatter_text(text)
    feature = fm.get("feature") if isinstance(fm.get("feature"), str) and fm.get("feature") else None
    croot = code_root(root)
    listed = _prior_git(croot, ["ls-files"])
    by_base = {}
    for p in (listed or "").splitlines():
        by_base.setdefault(p.rsplit("/", 1)[-1], []).append(p)
    files = {}

    def add_file(base, paths):
        if paths and len(paths) <= _PRIOR_MAX_PATHS and not re.fullmatch(r"[A-Z]+-\d+\.md", base):
            files.setdefault(base, sorted(paths))

    for m in _PRIOR_FILE_RE.finditer(body):
        full, base = m.group(1), m.group(2)
        exact = [p for p in by_base.get(base, []) if p == full or p.endswith("/" + full)]
        add_file(base, exact or by_base.get(base))
    symbols = sorted({s for s in _PRIOR_SYMBOL_RE.findall(body) if _prior_is_symbol(s)})
    tags = sorted(set(_PRIOR_TAG_RE.findall(body)))
    if listed is not None:
        excl = [":(exclude)*test*", ":(exclude)*.md", ":(exclude)*fixtures*"]
        for s in symbols:
            out = _prior_git(croot, ["grep", "-l", "-E", r"(def|function|class|const|let|var)[[:space:]]+" + s + r"([^[:alnum:]_]|$)",
                                     "HEAD", "--"] + excl) or ""
            for p in out.splitlines():
                p = p.split(":", 1)[-1]
                add_file(p.rsplit("/", 1)[-1], [p])
        for t in tags:
            out = [p.split(":", 1)[-1] for p in
                   (_prior_git(croot, ["grep", "-l", "-F", f"[prdt {t}]", "HEAD", "--"] + excl) or "").splitlines()]
            if 0 < len(out) <= _PRIOR_MAX_PATHS:
                for p in out:
                    add_file(p.rsplit("/", 1)[-1], [p])
    return {"files": files, "symbols": symbols, "tags": tags, "feature": feature}


def prior_tickets(root, tid, text):
    """(anchors, [(id, title, status, score)]) — every OTHER ticket that touched
    what `text` names, best first (score, then newest id). [] rows when the text
    names nothing."""
    a = prior_anchors(root, text)
    if not (a["files"] or a["symbols"] or a["tags"] or a["feature"]):
        return a, []
    paths = sorted({p for ps in a["files"].values() for p in ps})
    git_ids, hashes = set(), set()
    if paths:
        log = _prior_git(code_root(root), ["log", "--format=%H%x1f%s", "--"] + paths) or ""
        for line in log.splitlines():
            h, _, subj = line.partition("\x1f")
            hashes.add(h)
            git_ids.update(_PRIOR_ID_RE.findall(subj))
    short = {h[:7]: h for h in hashes}
    pats = [re.compile(r"(?<![\w.-])" + re.escape(b) + r"(?![\w-])") for b in a["files"]]
    pats += [re.compile(r"(?<![\w])" + re.escape(s) + r"(?![\w])") for s in a["symbols"]]
    tag_strs = [f"[prdt {t}]" for t in a["tags"]]
    rows = []
    for row, p, _problems in scan_tickets(root) or []:
        oid = row["id"]
        if oid == tid:
            continue
        try:
            otext = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        ofm, obody = parse_frontmatter_text(otext)
        score = sum(2 for rx in pats if rx.search(obody)) + sum(2 for t in tag_strs if t in obody)
        if oid in git_ids:
            score += 2
        if hashes and any((h := short.get(x[:7])) and h.startswith(x) for x in _PRIOR_HEX_RE.findall(obody)):
            score += 2
        if a["feature"] and row["feature"] == a["feature"]:
            score += 1
        if score:
            title = ofm.get("title") if isinstance(ofm.get("title"), str) and ofm.get("title") else (row["slug"] or "")
            rows.append((oid, one_line(title)[:100], row["status"] or "-", score))
    rows.sort(key=lambda r: (-r[3], -_prior_num(r[0]), r[0]))
    return a, rows


def _prior_num(tid):
    m = re.search(r"(\d+)$", tid)
    return int(m.group(1)) if m else 0


def _prior_anchor_names(a):
    names = list(a["files"]) + [f"`{s}`" for s in a["symbols"] if s not in a["files"]] + [f"[prdt {t}]" for t in a["tags"]]
    if a["feature"]:
        names.append(f"feature: {a['feature']}")
    shown = ", ".join(one_line(n) for n in names[:6])
    return shown + (f" +{len(names) - 6}" if len(names) > 6 else "")


def _prior_row(r):
    return f"- {r[0]} · {r[1]} · {r[2]}"


def _prior_seen_path(session):
    s = re.sub(r"[^A-Za-z0-9_.-]", "_", str(session or ""))[:120]
    return prdt_home() / "run" / "prior-tickets" / f"{s}.json" if s.strip("._") else None


def _prior_seen_save(seen_p, seen):
    """T-1526 R1: the ONE write of run/prior-tickets/<session>.json — link-refusing `state_write`, creates
    run/prior-tickets. A write that cannot happen is skipped (the next call shows the lines again)."""
    try:
        state_write(prdt_home(), seen_p, json.dumps(seen))
    except (OSError, StateLinkError):
        pass


def _prior_one(ev, f, root, with_notes):
    """One written ticket file → (lines, tid, closing): the effect notices (Write/Edit only) then the
    `[prdt fix history]` line, exactly what the hook printed before the Bash path existed. `closing` =
    this write sets `status: done`. Any failure → whatever lines were built so far."""
    notes = []
    tid, closing = None, False
    try:
        text = f.read_text(encoding="utf-8", errors="replace")
        fm, _ = parse_frontmatter_text(text)
        tid = fm.get("id") if isinstance(fm.get("id"), str) and fm.get("id") else f.stem
        closing = _prior_is_closing(ev, fm)   # T-1771: a Bash close (`sed -i 's/…/status: done/'`) too
        if with_notes:
            notes = _effect_notice_lines(root, ev, tid, text, fm)   # T-1440: before the type filter (any type)
        if fm.get("type") not in _PRIOR_TYPES:
            return notes, tid, closing
        a, rows = prior_tickets(root, tid, text)
        if not rows:
            return notes, tid, closing
        seen_p = _prior_seen_path(ev.get("session_id"))
        seen = {}
        if seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        already = set(seen.get(tid) or [])
        rows = [r for r in rows if r[0] not in already]
        if not rows:
            return notes, tid, closing
        shown = rows[:_PRIOR_HOOK_MAX_ROWS]
        if seen_p is not None:
            seen[tid] = sorted(already | {r[0] for r in rows})   # the overflow too: `prdt tickets prior` lists it
            _prior_seen_save(seen_p, seen)
    except Exception:
        return notes, tid, closing
    items = [_prior_row(r)[2:] for r in shown]
    if len(rows) > len(shown):
        items.append(PRIOR_TICKETS_MORE.format(k=len(rows) - len(shown), tid=one_line(tid)))
    text = PRIOR_TICKETS_HEAD % (_prior_anchor_names(a), "; ".join(items))
    return [text] + notes, tid, closing


# A real call sits at a command position (line start, after `;` `&` `|` `(` `$(`), optionally behind env
# assignments and a path to the binary. Heredoc bodies and quoted strings are blanked first, so a command that
# only MENTIONS the text (echo, commit message, heredoc, a `--title '… --check …'` value) never matches.
_PRIOR_BASH_RE = re.compile(r"(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:\S*/)?prdt\s+tickets\s+(new|fmt)(?=\s|$)([^;&|\n]*)")
_PRIOR_HEREDOC_RE = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?(?:\n\s*\2(?=\s|$)|$)", re.S)
_PRIOR_QUOTED_RE = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"")
_PRIOR_TID_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+$")   # T-1588: + T-<PREFIX>-<n> (T-1298)
_PRIOR_BASH_MAX_IDS = 3


def _prior_bash_files(ev, root):
    """A completed Bash `prdt tickets new|fmt` call → the ticket files it wrote or normalized: `new` names
    its id in the `[T-N](file://…)` link it prints, `fmt` takes ids as arguments. A dry run or `--check`
    writes nothing → no file."""
    tin = ev.get("tool_input") or {}
    cmd = tin.get("command") if isinstance(tin.get("command"), str) else ""
    cmd = _PRIOR_QUOTED_RE.sub("''", _PRIOR_HEREDOC_RE.sub("", cmd))
    m = _PRIOR_BASH_RE.search(cmd)
    if not m:
        return []
    rest = m.group(2)
    # exact spellings only: the tickets parser sets allow_abbrev=False, so `--dry` / `--chec` are rejected by the CLI
    if re.search(r"(?:^|\s)--(?:dry-run|check)(?=\s|$)", rest):
        return []
    resp = ev.get("tool_response")
    out = resp.get("stdout") if isinstance(resp, dict) else resp
    out = out if isinstance(out, str) else ""
    if m.group(1) == "new":
        ids = re.findall(r"\[([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+)\]\(", out)[:1]
    else:
        ids = [t for t in rest.split() if _PRIOR_TID_RE.match(t)][:_PRIOR_BASH_MAX_IDS]
    files = []
    for tid in ids:
        for c in sorted(root.glob(f"docs/**/{tid}.md")):
            if c.is_file() and "tickets" in c.resolve().relative_to(root).parts:
                files.append(c)
                break
    return files


# ── T-1771: a Bash call that writes a ticket file by hand ─────────────────────
# QA (T-1767 replays, 2026-12-09): the PO writes or closes tickets through Bash — python, sed -i,
# cat >>, tee, printf >>, heredoc — and the ticket moment frame never arrived (only Write/Edit and
# `prdt tickets new|fmt` were read). A write is judged from the command's shape, never from its
# mere mention of a ticket path, so a read (cat · grep · sed -n · head) prints nothing:
#   redirect   `>` `>>` `>|` `&>` whose target is a ticket file (heredoc bodies dropped first)
#   tee        its file arguments
#   in-place   `sed|gsed|perl` with `-i…` / `--in-place`: its ticket-file arguments
#   cp|mv|install   the destination is a ticket file or a tickets/ directory
#   interpreter   python · node · ruby · perl … whose command text (inline code, heredoc) names a
#              ticket file and a write call; confirmed by the file's mtime (the run just wrote it).
_PRIOR_TFILE_RE = re.compile(r"(?<![\w-])((?:[^\s'\"<>|;&()=`]*/)?([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+)\.md)(?![\w.-])")
_PRIOR_SEP = {";", "&", "&&", "|", "||", "|&", "(", ")", ";;", "{", "}"}
_PRIOR_WRAP = {"env", "command", "exec", "time", "nohup", "sudo", "builtin", "then", "do", "else", "elif",
               "if", "while", "until", "!", "{", "xargs"}
_PRIOR_INTERP_RE = re.compile(r"^(?:python(?:\d+(?:\.\d+)?)?|node|nodejs|ruby|perl|bun|deno|php|osascript)$")
_PRIOR_INTERP_WRITE_RE = re.compile(
    r"\.write(?:_text|_bytes|lines)?\s*\(|\bopen\s*\([^)]*['\"][rwa]?[wa+]b?['\"]|writeFileSync|appendFileSync|"
    r"writeFile\s*\(|appendFile\s*\(|File\.write|os\.replace|os\.rename|shutil\.|\.rename\s*\(|\.replace\s*\(\s*\w*\s*\)|"
    r"print\s*\([^)]*\bfile\s*=")
# the heredoc body goes, the rest of its marker line (`cat <<EOF > file`) stays
_PRIOR_HEREDOC_KEEP_RE = re.compile(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n.*?(?:\n\s*\2(?=\s|$)|$)", re.S)
_PRIOR_DONE_BASH_RE = re.compile(r"status:[ \t]*['\"]?done(?![\w-])")
_PRIOR_INTERP_FRESH_S = 120


def _prior_written_text(ev):
    """The text a write set — the Write/Edit content, or a Bash call's whole command."""
    if ev.get("tool_name") == "Bash":
        tin = ev.get("tool_input") or {}
        return tin.get("command") if isinstance(tin.get("command"), str) else ""
    return _effect_written_text(ev)


def _prior_is_closing(ev, fm):
    if fm.get("status") != "done":
        return False
    if ev.get("tool_name") == "Bash":
        return bool(_PRIOR_DONE_BASH_RE.search(_prior_written_text(ev)))
    return bool(_EFFECT_DONE_RE.search(_effect_written_text(ev)))


def _prior_resolve(tok, cwd, root, by_id_only=False):
    """A path token (or a bare ticket id) → the ticket file it names under `root`, else None. The path
    itself when it exists; a path that does not (a `cd` earlier in the command) → the id's ticket file."""
    m = _PRIOR_TFILE_RE.fullmatch(tok) if not by_id_only else None
    tid = m.group(2) if m else (tok if by_id_only and _PRIOR_TID_RE.match(tok) else None)
    if not tid:
        return None
    if m and "$" not in tok:
        p = Path(os.path.expanduser(tok))
        p = p if p.is_absolute() else Path(cwd) / p
        if p.exists():
            try:
                rel = p.resolve().relative_to(root)
            except ValueError:
                return None
            return p if p.is_file() and "tickets" in rel.parts[:-1] else None
    for c in sorted(root.glob(f"docs/**/{tid}.md")):
        try:
            if c.is_file() and "tickets" in c.resolve().relative_to(root).parts[:-1]:
                return c
        except ValueError:
            continue
    return None


def _prior_shell_segments(cmd):
    """Simple commands of `cmd` → [(words, redirect_targets)]; heredoc bodies dropped. None when the
    command does not tokenize."""
    cmd = _PRIOR_HEREDOC_KEEP_RE.sub(r" \3", cmd).replace("\\\n", " ").replace("\n", " ; ")
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return None
    segs, words, targets, i = [], [], [], 0
    while i < len(toks):
        t = toks[i]
        if t and set(t) <= set("();<>|&"):
            if ">" in t or "<" in t:
                if i + 1 < len(toks) and not set(toks[i + 1]) <= set("();<>|&"):
                    if ">" in t:
                        targets.append(toks[i + 1])
                    i += 1
            else:
                if words or targets:
                    segs.append((words, targets))
                words, targets = [], []
        else:
            words.append(t)
        i += 1
    if words or targets:
        segs.append((words, targets))
    return segs


def _prior_bash_write_files(ev, root):
    """A completed Bash call that writes ticket files by hand → those files (≤ _PRIOR_BASH_MAX_IDS)."""
    tin = ev.get("tool_input") or {}
    cmd = tin.get("command") if isinstance(tin.get("command"), str) else ""
    if "tickets" not in cmd and not _PRIOR_TFILE_RE.search(cmd):
        return []
    cwd = ev.get("cwd") or os.getcwd()
    segs = _prior_shell_segments(cmd) or []
    toks, interp = [], False
    for words, targets in segs:
        toks += targets
        k = 0
        while k < len(words) and (re.match(r"^\w+=", words[k]) or words[k] in _PRIOR_WRAP):
            k += 1
        if k >= len(words):
            continue
        name, args = os.path.basename(words[k]), words[k + 1:]
        if name == "tee":
            toks += [a for a in args if not a.startswith("-")]
        elif name in ("sed", "gsed", "perl") and any(re.match(r"^-[A-Za-z]*i", a) or a.startswith("--in-place") for a in args):
            toks += [a for a in args if _PRIOR_TFILE_RE.fullmatch(a)]
        elif name in ("cp", "mv", "install"):
            plain = [a for a in args if not a.startswith("-")]
            if len(plain) >= 2:
                dest = plain[-1]
                if _PRIOR_TFILE_RE.fullmatch(dest):
                    toks.append(dest)
                elif "tickets" in dest:
                    toks += [os.path.join(dest, os.path.basename(a)) for a in plain[:-1] if _PRIOR_TFILE_RE.fullmatch(a)]
        if _PRIOR_INTERP_RE.match(name) or (name == "uv" and "python" in args[:3]):
            interp = True
    files = []
    for t in toks:
        f = _prior_resolve(t, cwd, root)
        if f is not None and f not in files:
            files.append(f)
    if interp and not files and _PRIOR_INTERP_WRITE_RE.search(cmd):
        names = [m.group(1) for m in _PRIOR_TFILE_RE.finditer(cmd)]
        ids = [] if names else (_PRIOR_ID_RE.findall(cmd) if "tickets" in cmd else [])
        now = datetime.now(timezone.utc).timestamp()
        for t, by_id in [(n, False) for n in names] + [(i, True) for i in ids]:
            f = _prior_resolve(t, cwd, root, by_id_only=by_id)
            try:
                fresh = f is not None and now - f.stat().st_mtime <= _PRIOR_INTERP_FRESH_S
            except OSError:
                fresh = False
            if fresh and f not in files:
                files.append(f)
    return files[:_PRIOR_BASH_MAX_IDS]


_PRIOR_MOMENT = "ticket"
_PRIOR_MOMENT_HOOK = "prdt-prior-tickets.sh"


def _prior_moment_text(ev, tid, closing):
    """T-1556 (T-1207 M6): the `ticket` moment frame, when `discipline/moments/ticket.md` is installed.
    Its body (every section the PO's session start does not already carry) rides the session's FIRST
    ticket write, once — claimed with `moment_mark` (O_EXCL, atomic) after the frame is built; its
    `## Done` section rides a close write, once per ticket per session. Frontmatter comes from the
    session-start hook's `--plan` JSON, never parsed here. Any failure → [] (today's output)."""
    try:
        droot = discipline_root()
        mfile = droot / "moments" / f"{_PRIOR_MOMENT}.md" if droot else None
        sid = ev.get("session_id")
        if mfile is None or not mfile.is_file() or not isinstance(sid, str) or not MOMENT_SID_RE.match(sid):
            return []
        mark = prdt_home() / "run" / "moments" / sid / _PRIOR_MOMENT
        try:
            os.stat(mark, follow_symlinks=False)
            first = False
        except FileNotFoundError:
            first = True
        done_key = f"moment-done:{tid}"
        seen_p = _prior_seen_path(sid)
        seen = {}
        if closing and seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        want_done = bool(closing and tid and not seen.get(done_key))
        if not first and not want_done:
            return []
        start = os.environ.get("PRDT_PRIOR_HOOK_DIR") or str(prdt_home() / "hooks")
        r = subprocess.run(["bash", os.path.join(start, "prdt-session-start.sh"), "--plan", "po"],
                           capture_output=True, text=True, timeout=15, stdin=subprocess.DEVNULL)
        plan = json.loads(r.stdout)
        if r.returncode != 0 or not isinstance(plan, dict) or plan.get("legacy") or plan.get("moments_error"):
            return []
        ent = next((m for m in plan.get("moments") or [] if isinstance(m, dict) and m.get("moment") == _PRIOR_MOMENT), None)
        hooks = [h.strip() for h in re.split(r"[·,]", ent.get("hook") or "")] if ent and isinstance(ent.get("hook"), str) else []
        who = ent.get("persona") if ent else None
        who = [who] if isinstance(who, str) else who
        if not ent or ent.get("errors") or _PRIOR_MOMENT_HOOK not in hooks or not isinstance(who, list) or "po" not in who:
            return []
        have = {str(h).strip().lower() for h in (ent.get("hot") or [])}   # already in the PO's session start
        raw = mfile.read_text(encoding="utf-8")
        lines = raw.split("\n")
        body_at = 0
        if lines and lines[0].strip() == "---":
            body_at = next((i + 1 for i in range(1, len(lines)) if lines[i].strip() == "---"), 0)
        secs, cur = [], None   # [heading-key, [lines]]; key None = text before the first `## `
        for ln in lines[body_at:]:
            if ln.startswith("## "):
                cur = [ln[3:].strip().lower(), [ln.rstrip()]]; secs.append(cur)
            else:
                if cur is None:
                    cur = [None, []]; secs.append(cur)
                cur[1].append(ln.rstrip())
        def block(sel):
            out = []
            for key, body in secs:
                if sel(key):
                    while body and not body[-1].strip():
                        body.pop()
                    t = "\n".join(body).strip("\n")
                    if t:
                        out.append(t)
            return out
        parts = block(lambda k: k != "done" and k not in have) if first else []
        done = block(lambda k: k == "done" and k not in have) if want_done else []
        if parts and not moment_mark(_PRIOR_MOMENT, sid, claim=True):
            parts = []   # a parallel call claimed the first arrival
        if done and seen_p is not None:
            seen[done_key] = 1
            _prior_seen_save(seen_p, seen)
        parts += done
        return [f"[prdt moment {_PRIOR_MOMENT}]\n" + "\n\n".join(parts)] if parts else []
    except Exception:
        return []


def _prior_hook():
    """PostToolUse payload on stdin → additionalContext listing the prior
    tickets of the ticket just written, or nothing. PO only. Fails open.
    Write|Edit|MultiEdit of a ticket file, or a completed Bash `prdt tickets new|fmt`
    (T-1556: the CLI is 503 of 551 ticket writes); with moments/ticket.md installed the
    ticket moment frame follows the history line."""
    lines, written = [], []   # written: [(tid, closing)]
    try:
        ev = json.loads(sys.stdin.read() or "{}")
        if ev.get("agent_type") != "prdt-po":
            return
        tool = ev.get("tool_name")
        if tool in ("Write", "Edit", "MultiEdit"):
            fp = (ev.get("tool_input") or {}).get("file_path") or ""
            if not re.search(r"(^|/)[A-Z][A-Z0-9]*-\d+\.md$", fp):
                return
            f = Path(fp)
            if not f.is_absolute():
                f = Path(ev.get("cwd") or os.getcwd()) / f
            root = _wordlist_project_root(f.parent)
            if not root or not f.is_file() or "tickets" not in f.resolve().relative_to(root).parts:
                return
            files, with_notes = [f], True
        elif tool == "Bash":
            root = _wordlist_project_root(Path(ev.get("cwd") or os.getcwd()))
            if not root:
                return
            files, with_notes = _prior_bash_files(ev, root), False
            if not files:   # T-1771: python · sed -i · cat >> · tee · printf >> · heredoc on a ticket file
                files = _prior_bash_write_files(ev, root)
        else:
            return
        for f in files:
            got, tid, closing = _prior_one(ev, f, root, with_notes)
            lines += got
            written.append((tid, closing))
    except Exception:
        pass
    if written:
        try:
            for tid, closing in written[:1]:
                lines += _prior_moment_text(ev, tid, closing)
        except Exception:
            pass
    _prior_emit(lines)


def _prior_emit(lines):
    """One PostToolUse additionalContext of `lines` joined by line breaks; nothing when empty."""
    if lines:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                                 "additionalContext": "\n".join(lines)}}, ensure_ascii=False))


def cmd_tickets_prior(args, root):
    """`prdt tickets prior <ID>` — every row the hook would list, uncapped."""
    mt = load_messages()  # T-1521
    if len(args.ids) != 1:
        sys.exit(msg(mt, "tickets.prior.error.one_id"))
    tid = args.ids[0]
    hit = next((p for row, p, _ in (scan_tickets(root) or []) if row["id"] == tid), None)
    if hit is None:
        sys.exit(msg(mt, "tickets.prior.error.not_found", id=tid))
    a, rows = prior_tickets(root, tid, hit.read_text(encoding="utf-8", errors="replace"))
    names = _prior_anchor_names(a) or msg(mt, "tickets.prior.nothing")
    print(msg(mt, "tickets.prior.names", id=tid, names=names))
    for r in rows:
        print(_prior_row(r))
    if not rows:
        print(msg(mt, "tickets.prior.none"))
