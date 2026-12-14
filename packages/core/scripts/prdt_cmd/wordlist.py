# prdt CLI part `wordlist` (T-1585): UX-writing word list (T-977) · rule-draft slots (T-1493) · wordlist command
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("wordlist")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── T-977: UX-writing word list ───────────────────────────────────────────────
# A blacklist with a plain replacement per entry (T-978 = A), one JSON file per
# BCP-47 language under discipline/wordlist/ (mirrored to ~/.prdt with the rest
# of discipline/), extended per project by `.prdt/wordlist/<lang>.json` (same
# schema; an entry whose `word` matches a canon entry replaces it, any other is
# appended — canon is never edited). T-1262: schema 2 (`concept` · `say` ·
# `avoid[]` · `except_line` · `scope` · `cases`) is read alongside schema 1, per
# entry; `concept` is the merge key `word` was. Checked by `prdt wordlist check` and, at
# write time, by prdt-wordlist-check.sh (PostToolUse Write|Edit|MultiEdit) on the
# UX-writing surfaces below. `prdt wordlist export` is the import path for a
# product's runtime LLM prompts (patterns are kept to the Python/JS regex
# common subset; `flags` is "i" or absent).
WORDLIST_SURFACES = (
    ("artifacts", re.compile(r"^docs/artifacts/.+\.(?:html?|md)$")),
    ("prd", re.compile(r"^docs/prd/PRD\.md$")),
    ("ticket-body", re.compile(r"^docs/tickets/.+\.md$")),
)
WORDLIST_SURFACE_RES = tuple(rx for _, rx in WORDLIST_SURFACES)
# contracts §Language surface names an entry's `scope` may list; `user-chat` has
# no path (`prdt wordlist check --surface user-chat`).
WORDLIST_SCOPE_NAMES = ("user-chat", "prd", "artifacts", "ticket-body")


def wordlist_surface_of(as_is_rel):
    """Surface name of a docs path (As-Is layout), or None."""
    for name, rx in WORDLIST_SURFACES:
        if rx.match(as_is_rel):
            return name
    return None
_WORDLIST_HTML_SKIP = {"script", "style", "code", "pre", "del", "s", "template", "noscript"}
_WORDLIST_HTML_ATTRS_RE = re.compile(r"""(?<![\w-])(?:title|alt|placeholder|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.I)
_WORDLIST_HOOK_MAX_LINES = 15
_WORDLIST_URL_RE = r"\bhttps?://[^\s<>\"')\]]+"
# Per-entry, per-file match budget (seconds): a catastrophic pattern (a project
# list's `(가+)+나`) is skipped with a warning instead of stalling the write.
_WORDLIST_TIMEOUT_S = 0.5


class WordlistError(Exception):
    pass


def wordlist_canon_dir():
    d = discipline_root()
    return d / "wordlist" if d and (d / "wordlist").is_dir() else None


def _wordlist_read(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise WordlistError(f"prdt wordlist: cannot read {path}: {e}")
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        raise WordlistError(f"prdt wordlist: {path}: expected an object with an `entries` list")
    return data["entries"]


# T-1080 — a language tag reaches a path (`<lang>.json`) and hook output, and
# `.prdt/config.json` arrives with a clone: only a BCP-47-shaped tag
# (language subtag + alphanumeric subtags) is ever used, so `../..`, `/`, a
# line break or any other byte never gets there.
WORDLIST_LANG_RE = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*")


def wordlist_lang_ok(lang):
    return isinstance(lang, str) and WORDLIST_LANG_RE.fullmatch(lang) is not None


def _wordlist_project_file(root, lang):
    return Path(root) / ".prdt" / "wordlist" / f"{lang}.json" if root else None


def _wordlist_str_list(v):
    if isinstance(v, str):
        return [v]
    if isinstance(v, list) and v and all(isinstance(x, str) and x for x in v):
        return list(v)
    return None


# T-1263 — three shapes that load fine but break later: a numbered backreference
# (`\1`, `(?(1)…)`) changes meaning once `avoid` items are joined as
# `(?:p1)|(?:p2)` for `export`; an inline global flag (`(?i)`) is not at the start
# of the joined pattern, so `export` cannot compile it; a malformed `cases` makes
# the case runner raise. Each is refused at load (project list: warning + entry
# skipped, same as every other bad entry).
_WORDLIST_BACKREF_RE = re.compile(r"(?<!\\)(?:\\\\)*(?:\\[1-9]|\(\?\([0-9]+\))")
_WORDLIST_INLINE_FLAG_RE = re.compile(r"(?<!\\)(?:\\\\)*\(\?[aiLmsux]+(?:-[imsx]+)?\)")


def _wordlist_check_joined(pairs):
    """ValueError when several `avoid` items cannot be joined into one export pattern."""
    if len(pairs) < 2:
        return
    for i, (pt, _) in enumerate(pairs, 1):
        if _WORDLIST_BACKREF_RE.search(pt):
            raise ValueError(f"`avoid` item {i} uses a numbered backreference; across joined `avoid` items its number changes (use one item, or a named group)")
        if _WORDLIST_INLINE_FLAG_RE.search(pt):
            raise ValueError(f"`avoid` item {i} has an inline global flag such as (?i); use `flags` (the joined export pattern cannot carry it)")
    try:
        for pt, _ in pairs:
            re.compile(pt)
    except re.error:
        return   # reported per item as a bad pattern
    try:
        re.compile("|".join(f"(?:{pt})" for pt, _ in pairs))
    except re.error as ex:
        raise ValueError(f"`avoid` items cannot be joined into one export pattern: {ex}")


def _wordlist_check_cases(cases):
    """ValueError unless `cases` is absent or {hit?: [case…], miss?: [case…]}, a
    case being {text: str, kind?: md|html, n?: int ≥ 1 (hit only)}."""
    if cases is None:
        return
    if not isinstance(cases, dict) or not set(cases) <= {"hit", "miss"}:
        raise ValueError("`cases` is an object with only `hit` and `miss` lists")
    for group, items in cases.items():
        if not isinstance(items, list):
            raise ValueError(f"`cases.{group}` is a list")
        for c in items:
            if not isinstance(c, dict) or not set(c) <= {"text", "kind", "n"} or not isinstance(c.get("text"), str) or not c["text"]:
                raise ValueError(f"every `cases.{group}` item is an object with a `text` string (and optional `kind`, `n`)")
            if "kind" in c and c["kind"] not in ("md", "html"):
                raise ValueError(f"`cases.{group}` `kind` is md or html")
            if "n" in c and (group != "hit" or isinstance(c["n"], bool) or not isinstance(c["n"], int) or c["n"] < 1):
                raise ValueError("`n` is an integer ≥ 1 and only on a `hit` case")


def _wordlist_normalize(e):
    """One raw entry (schema 1 or 2, told apart per entry) → the internal entry,
    or raises ValueError(reason). The internal entry keeps the schema-1 keys
    (`word` `pattern` `flags` `replace` `except_line` `note`) in the order a
    schema-1 file has them, so `export` is schema 1 whichever schema it read;
    `_avoid` = [(pattern, flags)], `_scope`, `_cases` are internal."""
    if not isinstance(e, dict):
        raise ValueError("entry is not an object")
    if "concept" in e:
        word = e["concept"]
        replace = _wordlist_str_list(e.get("say"))
        avoid = e.get("avoid")
        if not isinstance(word, str) or not word or replace is None or not isinstance(avoid, list) or not avoid:
            raise ValueError("a schema 2 entry needs `concept`, `say` and a non-empty `avoid[]`")
        pairs = []
        for a in avoid:
            if not isinstance(a, dict) or not isinstance(a.get("pattern"), str) or not a["pattern"] \
                    or not isinstance(a.get("flags") or "", str):
                raise ValueError("every `avoid` item needs a `pattern` string")
            pairs.append((a["pattern"], a.get("flags") or ""))
        scope = e.get("scope")
        if scope is not None and not (isinstance(scope, list) and scope and all(x in WORDLIST_SCOPE_NAMES for x in scope)):
            raise ValueError(f"`scope` lists only {' · '.join(WORDLIST_SCOPE_NAMES)}")
        _wordlist_check_joined(pairs)
        _wordlist_check_cases(e.get("cases"))
        out = {"word": word}
        flagset = {f for _, f in pairs}
        if len(pairs) == 1:
            out["pattern"] = pairs[0][0]
        else:
            out["pattern"] = "|".join(f"(?:{pt})" for pt, _ in pairs)
        if len(flagset) == 1 and "" not in flagset:
            out["flags"] = next(iter(flagset))
        elif len(flagset) > 1:
            out["_mixed_flags"] = True
        out["replace"] = replace
        for k in ("except_line", "note"):
            if k in e:
                out[k] = e[k]
        out["_avoid"] = pairs
        out["_scope"] = scope
        out["_cases"] = e.get("cases")
        return out
    if not isinstance(e.get("word"), str) or not e.get("replace"):
        raise ValueError("every entry needs `word` and `replace` (schema 1) or `concept`, `say` and `avoid[]` (schema 2)")
    out = dict(e)
    out["_avoid"] = [(e.get("pattern") or re.escape(e["word"]), e.get("flags") or "")]
    out["_scope"] = None
    out["_cases"] = None
    return out


def wordlist_entries(lang, root=None, warnings=None, surface=None, lenient_canon=False):
    """Canon list for `lang` merged with the project's local one (by `word`,
    which is `concept` in schema 2). Each returned entry carries its compiled
    `_res` and `_except` regexes. With a `surface`, an entry whose `scope` does
    not list it is left out (no `scope` = every surface).
    With a `warnings` list, a broken PROJECT file or entry is reported there and
    skipped (canon still applies); without one it raises WordlistError.
    `lenient_canon` (with a `warnings` list) treats a broken CANON file or entry
    the same way — the write-time hook and doctor (T-1304: one bad canon entry
    must not silence every check); `check` / `export` keep raising.
    A `lang` that is not BCP-47-shaped always raises (T-1080: no path use)."""
    if not wordlist_lang_ok(lang):
        raise WordlistError(f"prdt wordlist: {one_line(repr(lang))} is not a BCP-47 language tag (e.g. ko, en, zh-Hant)")
    if surface is not None and surface not in WORDLIST_SCOPE_NAMES:
        raise WordlistError(f"prdt wordlist: {one_line(repr(surface))} is not a surface ({' · '.join(WORDLIST_SCOPE_NAMES)})")
    merged, order = {}, []
    sources = []
    canon = wordlist_canon_dir()
    if canon and (canon / f"{lang}.json").is_file():
        sources.append(canon / f"{lang}.json")
    proj = _wordlist_project_file(root, lang)
    if proj and proj.is_file():
        sources.append(proj)
    def lenient(src):
        return warnings is not None and (str(src) == str(proj) or lenient_canon)
    for src in sources:
        try:
            raw = _wordlist_read(src)
        except WordlistError as ex:
            if not lenient(src):
                raise
            warnings.append(f"{ex} (project list skipped, canon list still applied)" if src == proj
                            else f"{ex} (canon list skipped)")
            continue
        for e in raw:
            try:
                n = _wordlist_normalize(e)
            except ValueError as ex:
                msg = f"prdt wordlist: {src}: {ex} ({e!r})"
                if not lenient(src):
                    raise WordlistError(msg)
                warnings.append(msg + " (entry skipped)")
                continue
            w = n["word"]
            if w not in merged:
                order.append(w)
            merged[w] = dict(n, _src=str(src))
    out = []
    for w in order:
        e = merged[w]
        if isinstance(e["replace"], str):
            e["replace"] = [e["replace"]]
        try:
            e["_res"] = [re.compile(pt, re.I if "i" in fl else 0) for pt, fl in e["_avoid"]]
            e["_except"] = [re.compile(x) for x in (e.get("except_line") or [])]
        except re.error as ex:
            msg = f"prdt wordlist: {e['_src']}: entry {w!r}: bad pattern: {ex}"
            if not lenient(e["_src"]):
                raise WordlistError(msg)
            warnings.append(msg + " (entry skipped)")
            continue
        if surface is not None and e["_scope"] is not None and surface not in e["_scope"]:
            continue
        out.append(e)
    return out


def wordlist_run_cases(entry):
    """Run one schema-2 entry's `cases` against that entry alone; [] = all pass,
    else one line per failed case. `hit` cases must give `n` (default 1) hits,
    `miss` cases none; a case without `kind` runs as md and as html."""
    failures = []
    cases = entry.get("_cases") or {}
    for group in ("hit", "miss"):
        for c in cases.get(group) or []:
            kinds = [c["kind"]] if c.get("kind") in ("md", "html") else ["md", "html"]
            want = int(c.get("n", 1)) if group == "hit" else 0
            for kind in kinds:
                got = len(wordlist_scan(c["text"], [entry], kind))
                if got != want:
                    failures.append(f"{entry['word']}: {group} case {c['text']!r} ({kind}): expected {want} hit(s), got {got}")
    return failures


def wordlist_langs(root=None):
    names = set()
    canon = wordlist_canon_dir()
    for d in (canon, Path(root) / ".prdt" / "wordlist" if root else None):
        if d and d.is_dir():
            names |= {p.stem for p in d.glob("*.json")}
    return sorted(names)


def wordlist_detect_lang(text, root=None):
    """Project setting `.prdt/config.json` → `wordlist.lang` first; else the
    text's own script: Hangul → ko, kana → ja, otherwise en. A setting that
    is not BCP-47-shaped is ignored (T-1080: it arrives with a clone)."""
    if root:
        try:
            cfg = json.loads((Path(root) / ".prdt" / "config.json").read_text(encoding="utf-8"))
            lang = (cfg.get("wordlist") or {}).get("lang")
            if wordlist_lang_ok(lang):
                return lang
        except (OSError, ValueError, AttributeError):
            pass
    if re.search(r"[가-힣]", text):
        return "ko"
    if re.search(r"[぀-ヿ]", text):
        return "ja"
    return "en"


def _wordlist_mask(text, keep):
    """`text` with every char outside the `keep` [start, end) ranges blanked
    (newlines kept), so line/column positions survive the masking."""
    out, pos = [], 0
    for s, e in sorted(keep):
        if s < pos:
            s = pos
        if e <= s:
            continue
        out.append(re.sub(r"[^\n]", " ", text[pos:s]))
        out.append(text[s:e])
        pos = e
    out.append(re.sub(r"[^\n]", " ", text[pos:]))
    return "".join(out)


def _wordlist_md_visible(text):
    """Markdown: blank frontmatter, fenced code, inline code spans, HTML
    comments and verbatim `*"…"*` quotes (a quoted user line is evidence,
    not copy)."""
    spans = []
    m = re.match(r"---\n.*?\n---[ \t]*(?:\n|$)", text, re.S)
    if m:
        spans.append((m.start(), m.end()))
    for rx in (r"^(```|~~~).*?^\1[ \t]*$", r"<!--.*?-->", r"`[^`\n]+`", r"\*\"[^\"\n]*\"\*",
               r"<code\b[^>]*>.*?</code>", r"<pre\b[^>]*>.*?</pre>", _WORDLIST_URL_RE):
        for m in re.finditer(rx, text, re.S | re.M):
            spans.append((m.start(), m.end()))
    # indented code block: a run of 4-space / tab lines opened after a blank line
    for m in re.finditer(r"(?:^|\n)[ \t]*\n((?:(?: {4}|\t)[^\n]*(?:\n|$))+)", text):
        spans.append((m.start(1), m.end(1)))
    spans.sort()
    keep, pos = [], 0
    for s, e in spans:
        if s > pos:
            keep.append((pos, s))
        pos = max(pos, e)
    keep.append((pos, len(text)))
    return _wordlist_mask(text, keep)


def _wordlist_html_visible(text):
    """HTML: rendered text plus user-visible attributes (title · alt ·
    placeholder · aria-label) and data label tables (`<script
    type="application/json">` / `<script id="labels">` — the screen-set
    skeleton renders copy from it). Comments, style, code, pre, del/s (old copy
    shown for comparison) and other scripts are skipped."""
    from html.parser import HTMLParser

    starts = [0]
    for m in re.finditer(r"\n", text):
        starts.append(m.end())

    def absolute(line, col):
        return starts[line - 1] + col

    keep = []

    class P(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=False)
            self.depth = {}

        def skipping(self):
            return any(v > 0 for v in self.depth.values())

        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            raw = self.get_starttag_text() or ""
            at = absolute(*self.getpos())
            if not self.skipping():
                for m in _WORDLIST_HTML_ATTRS_RE.finditer(raw):
                    g = 1 if m.group(1) is not None else 2
                    keep.append((at + m.start(g), at + m.end(g)))
            if tag == "script" and ("json" in (a.get("type") or "") or a.get("id") == "labels"):
                return  # a label table: its strings are rendered copy
            if tag in _WORDLIST_HTML_SKIP:
                self.depth[tag] = self.depth.get(tag, 0) + 1

        def handle_endtag(self, tag):
            if self.depth.get(tag):
                self.depth[tag] -= 1

        def handle_data(self, data):
            if not self.skipping():
                at = absolute(*self.getpos())
                pos = 0
                for m in re.finditer(_WORDLIST_URL_RE, data):
                    keep.append((at + pos, at + m.start()))
                    pos = m.end()
                keep.append((at + pos, at + len(data)))

        def _ref(self, width):
            if not self.skipping():
                at = absolute(*self.getpos())
                keep.append((at, at + width))

        def handle_entityref(self, name):
            self._ref(len(name) + 2)

        def handle_charref(self, name):
            self._ref(len(name) + 3)

    p = P()
    try:
        p.feed(text)
        p.close()
    except Exception:  # a parser failure degrades to checking the raw text
        return text
    return _wordlist_mask(text, keep)


class _WordlistTimeout(Exception):
    pass


def _wordlist_alarm(*_):
    raise _WordlistTimeout()


def wordlist_scan(text, entries, kind="md", warnings=None):
    """[{line, col, match, word, replace}] for every entry hit in the checked
    part of `text` (kind = md | html). One span is reported once: overlapping
    hits keep the longer match. Each entry gets `_WORDLIST_TIMEOUT_S` per file
    (SIGALRM, main thread only); past it the entry is skipped with a warning."""
    import signal
    visible = _wordlist_html_visible(text) if kind == "html" else _wordlist_md_visible(text)
    raw_lines = text.split("\n")
    vis_lines = visible.split("\n")
    can_alarm = hasattr(signal, "setitimer") and __import__("threading").current_thread() is __import__("threading").main_thread()
    found = []
    for e in entries:
        part = []
        old = signal.signal(signal.SIGALRM, _wordlist_alarm) if can_alarm else None
        try:
            if can_alarm:
                signal.setitimer(signal.ITIMER_REAL, _WORDLIST_TIMEOUT_S)
            for i, line in enumerate(vis_lines):
                if not line.strip():
                    continue
                raw = raw_lines[i] if i < len(raw_lines) else line
                if any(x.search(raw) for x in e["_except"]):
                    continue
                for rx in e["_res"]:
                    for m in rx.finditer(line):
                        if m.group(0).strip():
                            part.append((i + 1, m.start(), m.end(), m.group(0), e))
        except _WordlistTimeout:
            part = []
            if warnings is not None:
                warnings.append(f"prdt wordlist: entry {e['word']!r} ({e.get('_src', '?')}) exceeded "
                                f"{_WORDLIST_TIMEOUT_S}s on this file and was skipped (catastrophic pattern?)")
        finally:
            if can_alarm:
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGALRM, old)
        found.extend(part)
    taken, hits = {}, []
    for ln, s, en, txt, e in sorted(found, key=lambda h: -(h[2] - h[1])):
        spans = taken.setdefault(ln, [])
        if any(s < b and a < en for a, b in spans):
            continue
        spans.append((s, en))
        hits.append({"line": ln, "col": s + 1, "match": txt, "word": e["word"], "replace": list(e["replace"])})
    hits.sort(key=lambda h: (h["line"], h["col"]))
    return hits


def _wordlist_kind(name):
    return "html" if str(name).lower().endswith((".html", ".htm")) else "md"


def _wordlist_project_root(start):
    """The meta root in a split project. T-1087: the same answer as `find_project_root`
    where a project has one — the OUTERMOST ancestor holding `.prdt/po-state.json` — so
    the hook and the CLI never pick different roots in a nested layout (an inner
    `.prdt/` under the code dir used to win here). No po-state marker on the chain →
    the nearest ancestor holding a bare `.prdt/` (a project not yet initialised)."""
    p = Path(start).resolve()
    outer = nearest = None
    for d in (p, *p.parents):
        if _is_track_worktree(d):
            return None   # T-1112: track worktree boundary
        if (d / ".prdt" / "po-state.json").is_file():
            outer = d
        if nearest is None and (d / ".prdt").is_dir():
            nearest = d
    return outer or nearest


def _wordlist_label(h):
    m, w = one_line(h["match"]), one_line(h["word"])
    return m if m == w else f"{m} ({w})"


def _wordlist_repl(replace):
    """T-1080 — word, match and replace strings come from a project word list
    that arrives with a clone; every one is folded to a single line before it
    reaches hook context or CLI output, so a line break can never open a
    forged `[prdt …]` header line."""
    return " · ".join(one_line(r) for r in replace)


def wordlist_check_text(text, name, lang_arg, root, warnings=None, surface=None, lenient_canon=False):
    lang = lang_arg or wordlist_detect_lang(text, root)
    entries = wordlist_entries(lang, root, warnings, surface, lenient_canon)
    return lang, wordlist_scan(text, entries, _wordlist_kind(name), warnings)


def wordlist_project_warnings(root):
    """Doctor: every `.prdt/wordlist/<lang>.json` that is unreadable, malformed
    or carries a bad entry — the write-time hook skips it, so say so here."""
    d = Path(root) / ".prdt" / "wordlist"
    if not d.is_dir():
        return Skipped("no project word list (.prdt/wordlist/)")
    warns = []
    for f in sorted(d.glob("*.json")):
        w = []
        try:
            wordlist_entries(f.stem, root, w)
        except WordlistError as ex:
            w.append(str(ex))
        warns.extend(f"wordlist: {x}" for x in w)
    return warns


def wordlist_canon_warnings():
    """Doctor (T-1304): every canon `discipline/wordlist/<lang>.json` that is
    unreadable, malformed or carries a bad entry — the hook skips it with a
    warning, `check` fails on it."""
    d = wordlist_canon_dir()
    if not d:
        return Skipped("no canon word list (discipline/wordlist/)")
    warns = []
    for f in sorted(d.glob("*.json")):
        w = []
        try:
            wordlist_entries(f.stem, None, w, lenient_canon=True)
        except WordlistError as ex:
            w.append(str(ex))
        warns.extend(f"wordlist: {x}" for x in w)
    return warns


def _wordlist_hook(root_hint):
    """PostToolUse payload on stdin → additionalContext naming each hit and, on
    a session's first docs write, the `docs-write` moment frame (T-1557); plus a
    one-time block naming a rule draft's empty slots (T-1493); or nothing. Fails
    open (silent) on anything unexpected."""
    try:
        ev = json.loads(sys.stdin.read() or "{}")
    except Exception:
        return
    text = _wordlist_hook_text(ev, root_hint)
    try:
        frame = _docs_write_moment(ev, root_hint)
    except Exception:
        frame = None   # any moment failure leaves today's output
    if frame:
        text = frame if text is None else text + "\n\n" + frame
    try:
        hist = history_line_notice(ev)   # T-609
    except Exception:
        hist = None   # fail open: today's output
    if hist:
        text = hist if text is None else text + "\n\n" + hist
    try:
        block = rule_draft_block(ev, root_hint)   # T-1493
    except Exception:
        block = None   # fail open: today's output
    out = {"decision": "block", "reason": block} if block else {}
    if text is not None:
        out["hookSpecificOutput"] = {"hookEventName": "PostToolUse", "additionalContext": text}
    if out:
        print(json.dumps(out, ensure_ascii=False))


_DOCS_WRITE_MOMENT = "docs-write"


def _docs_write_moment(ev, root_hint):
    """T-1557 (T-1207 M7): the `docs-write` moment file's frame, once per session
    on the first Write/Edit under docs/** (tickets excluded — the ticket moment),
    claimed with `moment_mark(claim=True)` (O_EXCL: parallel first writes render it
    once). The file is read by the session-start `--plan` registry only. None when no moment file is installed, the
    payload is not a first docs write, the writer's persona is not the moment's
    (the moment's `hot_for` sections already ride the other personas' session
    start), or the mark could not be written."""
    if ev.get("tool_name") not in ("Write", "Edit", "MultiEdit"):
        return None
    droot = discipline_root()
    mfile = droot / "moments" / f"{_DOCS_WRITE_MOMENT}.md" if droot else None
    if not mfile or not mfile.is_file():
        return None
    sid = str(ev.get("session_id") or "")
    if not MOMENT_SID_RE.match(sid):
        return None
    fp = (ev.get("tool_input") or {}).get("file_path") or ""
    if not fp:
        return None
    f = Path(fp)
    if not f.is_absolute():
        f = Path(ev.get("cwd") or root_hint) / f
    root = _wordlist_project_root(f.parent)
    if not root:
        return None
    parts = f.resolve().relative_to(root).as_posix().split("/")
    if parts[0] != "docs" or "tickets" in parts[:-1]:
        return None
    agent = str(ev.get("agent_type") or "")
    who = agent[len("prdt-"):] if agent.startswith("prdt-") else ""
    if who not in DISCIPLINE_PERSONAS:
        return None
    mark = prdt_home() / "run" / "moments" / sid / _DOCS_WRITE_MOMENT
    try:
        os.lstat(mark)
        return None   # first arrival already rendered this session
    except FileNotFoundError:
        pass
    # The ONE reader of the moment file is the session-start hook's `--plan` registry
    # entry (moment · persona · hot · errors · sections); nothing here parses the file.
    plan = discipline_delivery_plan(droot, who)
    ent = next((m for m in (plan or {}).get("moments") or [] if m.get("moment") == _DOCS_WRITE_MOMENT), None)
    if not ent or ent.get("errors") or ent.get("persona") != who or not isinstance(ent.get("sections"), list):
        return None
    hot = {str(h).lower() for h in ent.get("hot") or []}   # sections already hot for this persona
    body = "\n\n".join("\n".join(sec).rstrip() for sec in ent["sections"]
                        if sec and sec[0][3:].strip().lower() not in hot)
    if not body.strip():
        return None
    try:
        if not moment_mark(_DOCS_WRITE_MOMENT, sid, claim=True):
            return None   # a parallel first write claimed the arrival (O_EXCL): it renders, this one stays silent
    except MomentMarkError:
        return None   # unmarked would refire on every write: fall back to today's output
    return f"[prdt moment {_DOCS_WRITE_MOMENT}]\n{body}"


def _wordlist_hook_text(ev, root_hint):
    """The word-list half of the hook: additionalContext text naming each hit,
    or None. Fails open on anything unexpected."""
    try:
        if ev.get("tool_name") not in ("Write", "Edit", "MultiEdit"):
            return None
        fp = (ev.get("tool_input") or {}).get("file_path") or ""
        if not fp:
            return None
        f = Path(fp)
        if not f.is_absolute():
            f = Path(ev.get("cwd") or root_hint) / f
        root = _wordlist_project_root(f.parent)
        if not root or not f.is_file():
            return None
        rel = f.resolve().relative_to(root).as_posix()
        as_is = docs_as_is_rel(root, rel)   # T-1104: To-Be docs/<p>/X · docs/_shared/X match the As-Is surfaces
        surface = wordlist_surface_of(as_is)
        if not surface:
            return None
        warns = []
        lang, hits = wordlist_check_text(f.read_text(encoding="utf-8"), rel, None, root, warns, surface, lenient_canon=True)
    except Exception:
        return None
    if not hits and not warns:
        return None
    rel = one_line(rel)
    lines = [f"[prdt wordlist] {rel}: {len(hits)} hit(s) from the {lang} word list (contracts §Language). "
             f"Edit {rel} this turn: replace each word below with one of the replacements after its →."]
    lines += [f"- warning: {one_line(w)}" for w in warns]
    for h in hits[:_WORDLIST_HOOK_MAX_LINES]:
        lines.append(f"- line {h['line']} \"{_wordlist_label(h)}\" → {_wordlist_repl(h['replace'])}")
    if len(hits) > _WORDLIST_HOOK_MAX_LINES:
        lines.append(f"- {len(hits) - _WORDLIST_HOOK_MAX_LINES} more: prdt wordlist check {rel}")
    return "\n".join(lines)


# ── T-1493: rule-draft slots ──────────────────────────────────────────────────
# Design: docs/productune/artifacts/v1.17/rule-draft-catch-design.md §2–§3 (the
# B · D slot rows); the user picked "a folder hook that checks for empty slots"
# (T-1493 8차 B). Two moments, one carrier — prdt-wordlist-check.sh → `prdt
# wordlist hook` (PostToolUse Write|Edit|MultiEdit) — and one slot home: the TICKET.
#   A  a Write/Edit of a rule file — packages/core/discipline/** ·
#      packages/core/scripts/hooks/** · packages/core/doctrine.md, or the
#      installed mirror's discipline/** · hooks/** — whose ticket resolves (the
#      path's tracks/T-NNN/, else the worker's OWN `[ctx]`: ticket → worktree →
#      dispatch_id token → slug; `"ticket":"none"` and the main session with no
#      track path stay silent): the ticket carries all four slots, with content
#      (목적 연결 shares words with `### 목적`; ≥2 mechanisms, ≥1 not wording;
#      the five placement fields; cases with before and after).
#   D  a Write/Edit touching an options table under `## options` of a rule
#      ticket (the dispatch gate's M5 B test: `feature: discipline`, or the body
#      names discipline/ · overrides/ · agents/*.md · scripts/hooks/*.sh): that
#      table carries the four slots as columns (or rows), each option's cell filled.
# Slot home = the ticket, not a return field: moment A fires while the draft is
# written, before any return exists, and the PO's moment-D columns are what A
# reads. A worker fills a slot as a `- <slot>: …` line in a key it writes.
# Missing → PostToolUse {decision: block, reason} naming only the missing slots,
# once per (session, agent, ticket, moment[, option set]); a mark that cannot be
# written → no block (never a block loop). All present → nothing (0 B). Any
# error → nothing (fail open).
RULE_DRAFT_SLOTS = ("목적 연결", "장치 후보", "자리", "사례 결과")
_RD_ALIAS = {
    "목적 연결": r"목적\s*연결|purpose[ _-]?link",
    "장치 후보": r"장치(?:\s*후보)?|mechanisms?",
    "자리": r"자리(?:\s*표)?|placement",
    "사례 결과": r"(?:사례|재생)(?:\s*결과)?|replay|cases?",
}
_RD_LABEL_RE = {k: re.compile(rf"^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(?:{v})(?:\*\*)?[ \t]*[:：][ \t]*(?P<v>.*)$", re.I)
                for k, v in _RD_ALIAS.items()}
_RD_CELL_RE = {k: re.compile(rf"^(?:\*\*)?(?:{v})(?:\*\*)?(?:\s*\(.*\))?$", re.I) for k, v in _RD_ALIAS.items()}
_RD_H3_RE = {k: re.compile(rf"^###[ \t]+(?:{v})(?:[ \t(:,.].*)?$", re.I) for k, v in _RD_ALIAS.items()}
_RD_PURPOSE_H3_RE = re.compile(r"^###[ \t]+(?:목적|why)(?!\s*연결)(?:[ \t(:,.].*)?$", re.I)
_RD_PLACE_FIELDS = (
    ("행동 순간", re.compile(r"행동\s*(?:순간|시점)|behaviou?r[ _-]?moment", re.I)),
    ("도착 순간", re.compile(r"도착|arrival|arrives?", re.I)),
    ("받는 쪽", re.compile(r"받는\s*(?:쪽|사람|이)|receiver|수신", re.I)),
    ("횟수", re.compile(r"횟수|빈도|frequency|fires?\b|매\s*(?:턴|세션|발주|쓰기|편집|호출)|per\s+(?:turn|session|dispatch|write|edit|call)", re.I)),
    ("화면 노출", re.compile(r"화면|노출|visible", re.I)),
)
_RD_NONTEXT_RE = re.compile(r"hook|훅|gate|게이트|도구|tool|script|스크립트|\bcli\b|\bprdt\b|검사|check|enum|고르|"
                            r"PreToolUse|PostToolUse|\bStop\b|SessionStart|SubagentStart|UserPromptSubmit|test|시험|lint|"
                            r"코드|code|판정기|validator", re.I)
_RD_NA_RE = re.compile(r"^\s*(?:n/?a|effect not shown)\s*[:：]\s*\S", re.I)
_RD_BEFORE = {"전", "before", "as-is", "지금", "현재", "old", "기존"}
_RD_AFTER = {"후", "after", "to-be", "기대", "뒤", "new", "바뀐뒤"}
_RD_RULE_BODY_RE = re.compile(r"(?:^|[^A-Za-z0-9_.-])(?:discipline/|overrides/|agents/[A-Za-z0-9_.*-]+\.md|scripts/hooks/[A-Za-z0-9_.*-]+\.sh)")
_RD_RULE_PATH_RE = re.compile(r"(?:^|/)packages/core/(?:discipline/.+|scripts/hooks/.+|doctrine\.md)$")
_RD_TRACK_RE = re.compile(r"/tracks/(T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5})/")
_RD_EMPTY_CELLS = {"", "-", "—", "–", "?", "tbd", "todo"}
# Wording: Designer `inject-edit` (T-1493). ≤ 600 B with all four slot names and the
# ticket path substituted. Each slot's fill rule is the content check above, in words:
# 목적 연결 ↔ `### 목적` words · 장치 후보 ↔ ≥2, ≥1 _RD_NONTEXT_RE · 자리 ↔ _RD_PLACE_FIELDS ·
# 사례 결과 ↔ _RD_BEFORE/_RD_AFTER tokens · `n/a:` ↔ _RD_NA_RE (장치 후보 · 사례 결과 only).
RULE_DRAFT_TEXT_A = ("[prdt rule-draft] {tid} misses slot(s): {missing}. "
                     "Add each to {rel} `## outcome` as `- <slot>: …` or `### <slot>`, then continue. "
                     "목적 연결 = `### 목적` words quoted + this edit's effect; "
                     "장치 후보 = ≥2 mechanisms joined by ` · `, ≥1 hook/gate/check/test; "
                     "자리 = 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출, each valued; "
                     "사례 결과 = `<case> · before <result> · after <result>`. "
                     "Rename/trim/refactor: 장치 후보 · 사례 결과 = `n/a: <reason>`.")
RULE_DRAFT_TEXT_D = ("[prdt rule-draft] {tid} `## options` table ({opts}) misses: {missing}. "
                     "Fill each as a column named for the slot, a filled cell per option, then continue. "
                     "목적 연결 = `### 목적` words quoted + the option's effect; "
                     "장치 후보 = the option's mechanism, ≥1 hook/gate/check/test; "
                     "자리 = 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출, each valued; "
                     "사례 결과 = `<case> · before <result> · after <result>`, or `n/a: <reason>`.")


def _rd_cells(line):
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def _rd_tables(lines):
    """[(start_idx, [row lines])] of the pipe tables in `lines` (separator row dropped)."""
    out, cur, start = [], [], None
    for i, ln in enumerate(lines + [""]):
        if ln.lstrip().startswith("|"):
            if start is None:
                start = i
            if not re.match(r"^\s*\|?[\s:|-]+\|?\s*$", ln) or "-" not in ln:
                cur.append(ln)
        else:
            if cur:
                out.append((start, cur))
            cur, start = [], None
    return out


def _rd_is_options_table(rows):
    head = [c.lower() for c in _rd_cells(rows[0])] if rows else []
    return bool(head) and (any(c in ("recommend", "권장", "pros") for c in head)
                           or head[0] in ("선택지", "option", "options", "안", "대안"))


def _rd_ticket_parts(text):
    """(frontmatter dict, body lines without fences and `## log`)."""
    fm, _ = parse_frontmatter_text(text)
    _hdr, body = split_ticket_header_body(text)
    lines, fence, keep = [], False, True
    for ln in body.split("\n"):
        if re.match(r"^\s*(```|~~~)", ln):
            fence = not fence
            lines.append("")
            continue
        if fence:
            lines.append("")
            continue
        m = H2_RE.match(ln)
        if m:
            key, _e = resolve_frame_heading(m.group(1))
            keep = key != "log"
        lines.append(ln if keep else "")
    return fm, lines


def rule_ticket(text):
    """True for a rule-text ticket — the dispatch gate's M5 B test."""
    fm, _ = parse_frontmatter_text(text)
    feat = fm.get("feature")
    feats = feat if isinstance(feat, list) else [feat]
    if any(isinstance(f, str) and re.search(r"(?:^|[\s,\[\"'])discipline(?:[\s,\]\"']|$)", f) for f in feats):
        return True
    _hdr, body = split_ticket_header_body(text)
    return any(_RD_RULE_BODY_RE.search(ln) for ln in body.split("\n"))


def _rd_slot_values(lines):
    """{slot: [(kind, text)]} across labeled lines, `### <slot>` sections and table
    columns/rows; kind is "cell" (one table cell = one option) or "text"."""
    vals = {s: [] for s in RULE_DRAFT_SLOTS}
    cur = None
    for ln in lines:
        if re.match(r"^#{1,3}[ \t]", ln):
            cur = next((s for s, rx in _RD_H3_RE.items() if rx.match(ln)), None)
            continue
        if cur and ln.strip():
            vals[cur].append(("text", ln))
            continue
        for s, rx in _RD_LABEL_RE.items():
            m = rx.match(ln)
            if m and m.group("v").strip():
                vals[s].append(("text", m.group("v")))
                break
    for _start, rows in _rd_tables(lines):
        head = _rd_cells(rows[0])
        for s, rx in _RD_CELL_RE.items():
            for j, h in enumerate(head):
                if j and rx.match(h):
                    for r in rows[1:]:
                        c = _rd_cells(r)
                        if j < len(c) and c[j].strip().lower() not in _RD_EMPTY_CELLS:
                            vals[s].append(("cell", c[j]))
                    if s == "사례 결과":
                        vals[s].append(("text", " | ".join(rows)))
                    break
            for r in rows:
                c = _rd_cells(r)
                if c and rx.match(c[0]) and any(x.strip().lower() not in _RD_EMPTY_CELLS for x in c[1:]):
                    vals[s].append(("text", " | ".join(c[1:])))
    return vals


def _rd_norm(s):
    return re.sub(r"[\W_]+", "", s.lower())


def _rd_tokens(s):
    return {t for t in re.split(r"[\s|·,:：()\[\]/*`\"'「」“”→=<>.;]+", s.lower()) if t}


def rule_draft_missing_a(text):
    """Moment A: the missing slot labels (with the missing part in parentheses), [] when complete."""
    _fm, lines = _rd_ticket_parts(text)
    vals = _rd_slot_values(lines)
    missing = []
    # 목적 연결 — shares a 3-character run with the ticket's `### 목적` text (when it has one)
    purpose, inp = [], False
    for ln in lines:
        if ln.startswith("#"):
            inp = bool(_RD_PURPOSE_H3_RE.match(ln))
            continue
        if inp:
            purpose.append(ln)
    pn = _rd_norm("\n".join(purpose))
    link = [t for _k, t in vals["목적 연결"]]
    if not link:
        missing.append("목적 연결")
    elif pn and not any(_rd_norm(t)[i:i + 3] in pn for t in link for i in range(max(0, len(_rd_norm(t)) - 2))):
        missing.append("목적 연결 (no words from `### 목적`)")
    # 장치 후보 — ≥2 candidates, ≥1 not a wording line; or n/a with a reason
    mech = vals["장치 후보"]
    if not any(_RD_NA_RE.match(t) for _k, t in mech):
        cands = []
        for k, t in mech:
            cands += [t] if k == "cell" else [p for p in re.split(r"\s+·\s+|[,;|]|\s+/\s+|\s+vs\.?\s+", t) if p.strip()]
        if len(cands) < 2:
            missing.append("장치 후보 (≥2)" if cands else "장치 후보")
        elif not any(_RD_NONTEXT_RE.search(c) for c in cands):
            missing.append("장치 후보 (one not wording)")
    # 자리 — the five placement fields
    place = "\n".join(t for _k, t in vals["자리"])
    if not place.strip():
        missing.append("자리")
    else:
        gone = [n for n, rx in _RD_PLACE_FIELDS if not rx.search(place)]
        if gone:
            missing.append(f"자리 ({', '.join(gone)})")
    # 사례 결과 — cases with before and after (a DoD `- replay:` line counts); or n/a
    cases = [t for _k, t in vals["사례 결과"]]
    if not any(_RD_NA_RE.match(t) for t in cases):
        toks = _rd_tokens("\n".join(cases))
        joined = "\n".join(cases).lower()
        if not cases:
            missing.append("사례 결과")
        elif not ((toks & _RD_BEFORE or "바뀐 뒤" in joined) and (toks & _RD_AFTER or "바뀐 뒤" in joined)):
            missing.append("사례 결과 (before · after)")
    return missing


def rule_draft_missing_d(text, touched=None):
    """Moment D: [(option names, [missing])] per options table under `## options`
    that `touched` (stripped table lines the write added; None = the last table) hits:
    a slot with no column (or row), or a column with an empty cell; with all four
    filled, moment A's content rules over that table alone."""
    _fm, lines = _rd_ticket_parts(text)
    sec, inopt = [], False
    for ln in lines:
        m = H2_RE.match(ln)
        if m:
            inopt = resolve_frame_heading(m.group(1))[0] == "options"
            sec.append("")
            continue
        sec.append(ln if inopt else "")
    tables = [rows for _s, rows in _rd_tables(sec) if _rd_is_options_table(rows)]
    purpose, inp = [], False
    for ln in lines:
        if ln.startswith("#"):
            inp = bool(_RD_PURPOSE_H3_RE.match(ln))
        elif inp:
            purpose.append(ln)
    if touched is None:
        tables = tables[-1:]
    else:
        tables = [rows for rows in tables if any(r.strip() in touched for r in rows)]
    out = []
    for rows in tables:
        head = _rd_cells(rows[0])
        names = [(_rd_cells(r) or [""])[0] for r in rows[1:]]
        miss = []
        for s, rx in _RD_CELL_RE.items():
            col = next((j for j, h in enumerate(head) if j and rx.match(h)), None)
            if col is not None:
                empty = [names[i] or f"row {i + 1}" for i, r in enumerate(rows[1:])
                         if col >= len(_rd_cells(r)) or _rd_cells(r)[col].strip().lower() in _RD_EMPTY_CELLS]
                if empty:
                    miss.append(f"{s} (empty: {', '.join(empty)})")
            elif not any(_rd_cells(r) and rx.match(_rd_cells(r)[0]) for r in rows[1:]):
                miss.append(s)
        if not miss:   # every column filled: the same content rules as moment A, over this table alone
            pseudo = "## problem\n### 목적\n" + "\n".join(purpose) + "\n## options\n" + "\n".join(rows)
            miss = rule_draft_missing_a(pseudo)
        if miss:
            out.append((names, miss))
    return out


def _rd_find_root(start):
    """Outermost ancestor holding `.prdt/po-state.json` (the worktree guard's rule), else the
    nearest holding `.prdt/`."""
    root = near = None
    try:
        p = Path(start).resolve()
    except Exception:
        return None
    for d in (p, *p.parents):
        if (d / ".prdt" / "po-state.json").is_file():
            root = d
        elif near is None and (d / ".prdt").is_dir():
            near = d
    return root or near


def _rd_ticket_file(root, tid):
    """(ticket file, None) | (None, None) when not found | (None, refusal) when `tid` sits under two
    products (T-1610: `ticket_product`'s refusal naming every file — never the first product's copy)."""
    _tp, err = ticket_product(root, tid)
    if err:
        return None, err
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if tdir.is_dir():
            for p in tdir.rglob(f"{tid}.md"):
                if p.is_file() and not p.is_symlink():
                    return p, None
    return None, None


def _rd_worker_ctx(ev):
    aid, tp, sid = ev.get("agent_id"), ev.get("transcript_path"), ev.get("session_id")
    if not isinstance(aid, str) or not aid or not isinstance(tp, str) or not tp:
        return None
    if os.path.basename(tp) == f"agent-{aid}.jsonl":
        cand = tp
    elif isinstance(sid, str) and MOMENT_SID_RE.match(sid):
        cand = os.path.join(os.path.dirname(tp), sid, "subagents", f"agent-{aid}.jsonl")
    else:
        return None
    try:
        with open(cand, encoding="utf-8") as f:
            rec = json.loads(f.readline())
    except Exception:
        return None
    content = (rec.get("message") or {}).get("content") if isinstance(rec, dict) and isinstance(rec.get("message"), dict) else None
    if isinstance(content, list):
        texts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        content = texts[0] if texts else None
    return _ctx_from_prompt(content)


def _rd_ticket_id(ev, fpath, root):
    """The rule edit's ticket id, or None (silent)."""
    m = _RD_TRACK_RE.search(fpath)
    if m:
        return m.group(1)
    ctx = _rd_worker_ctx(ev)
    if not ctx:
        return None
    t = ctx.get("ticket")
    if isinstance(t, str) and t.strip():
        return t.strip() if SCHEDULE_ID_RE.match(t.strip()) else None   # "none" → silent
    wt = ctx.get("worktree")
    if isinstance(wt, str) and SCHEDULE_ID_RE.match(os.path.basename(wt.rstrip("/"))):
        return os.path.basename(wt.rstrip("/"))
    did = ctx.get("dispatch_id")
    if isinstance(did, str):
        mm = SCHEDULE_TICKET_TOKEN_RE.search(did)
        if mm:
            return f"T-{mm.group(1)}-{mm.group(2)}" if mm.group(1) else f"T-{mm.group(2)}"
    slug = ctx.get("slug")
    if isinstance(slug, str) and slug.strip() and root:
        hits = []
        for _prod, tdir in product_docs_dirs(root, "tickets"):
            if tdir.is_dir():
                for p in tdir.rglob("T-*.md"):
                    try:
                        with open(p, encoding="utf-8") as f:
                            head = f.read(2048)
                    except OSError:
                        continue
                    if re.search(rf"^slug:\s*{re.escape(slug.strip())}\s*$", head, re.M):
                        hits.append(p.stem)
        if len(hits) == 1:
            return hits[0]
    return None


def _rd_claim(ev, key):
    """True when THIS call created the once-mark for `key` (O_EXCL); False when it exists or
    cannot be written (then no block — never a loop)."""
    sid = str(ev.get("session_id") or "")
    if not MOMENT_SID_RE.match(sid):
        return False
    home = prdt_home()
    if not home.is_dir():
        return False
    name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]
    # T-1493: the once-mark goes through state_append (link-refusing, O_APPEND). Each caller appends its own
    # nonce line; the file's first line names the one winner, so of N parallel callers exactly one is True.
    nonce = os.urandom(12).hex()
    try:
        state_append(home, home / "run" / "rule-draft" / sid / name, nonce + "\n", mode=0o600)
        fd, _bad = state_open_dir(home, ("run", "rule-draft", sid), create=False)
        if fd is None:
            return False
        try:
            rfd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
        finally:
            os.close(fd)
        with os.fdopen(rfd, "r", encoding="utf-8") as f:
            return f.readline().strip() == nonce
    except (OSError, StateLinkError):
        return False


def _rd_touched(ti, tool):
    if tool == "Write":
        return None
    news = [ti.get("new_string")] if tool == "Edit" else [e.get("new_string") for e in (ti.get("edits") or []) if isinstance(e, dict)]
    return {ln.strip() for n in news if isinstance(n, str) for ln in n.split("\n") if ln.strip().startswith("|")}


def rule_draft_block(ev, root_hint):
    """The PostToolUse block reason for a rule-draft write with empty slots, or None."""
    tool = ev.get("tool_name")
    if tool not in ("Write", "Edit", "MultiEdit"):
        return None
    ti = ev.get("tool_input") or {}
    fp = ti.get("file_path") or ""
    if not isinstance(fp, str) or not fp:
        return None
    f = Path(fp) if Path(fp).is_absolute() else Path(ev.get("cwd") or root_hint) / fp
    fpath = f.resolve().as_posix()
    who = f"{ev.get('session_id')}|{ev.get('agent_id') or ''}"
    home = prdt_home().resolve().as_posix()
    mirror = fpath.startswith((home + "/discipline/", home + "/hooks/"))
    if mirror or _RD_RULE_PATH_RE.search(fpath):
        root = (None if mirror else _rd_find_root(f.parent)) or _rd_find_root(ev.get("cwd") or root_hint)
        tid = _rd_ticket_id(ev, fpath, root)
        tfile, tferr = _rd_ticket_file(root, tid) if (tid and root) else (None, None)
        if tferr:
            return f"[prdt rule-draft] {one_line(tferr)}" if _rd_claim(ev, f"{who}|{tid}|A") else None
        if not tfile:
            return None
        missing = rule_draft_missing_a(tfile.read_text(encoding="utf-8"))
        if not missing or not _rd_claim(ev, f"{who}|{tid}|A"):
            return None
        rel = tfile.relative_to(root).as_posix() if root in tfile.parents else tfile.as_posix()
        return RULE_DRAFT_TEXT_A.format(tid=tid, missing=" · ".join(missing), rel=one_line(rel))
    if re.match(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\.md\Z", f.name) and "tickets" in f.parts and f.is_file():
        text = f.read_text(encoding="utf-8")
        if not rule_ticket(text):
            return None
        hits = rule_draft_missing_d(text, _rd_touched(ti, tool))
        if not hits:
            return None
        tid = f.stem
        names, miss = hits[0]
        if not _rd_claim(ev, f"{who}|{tid}|D|{'|'.join(names)}"):
            return None
        return RULE_DRAFT_TEXT_D.format(tid=tid, opts=one_line(" · ".join(n for n in names if n))[:80], missing=" · ".join(miss))
    return None


# ── T-617: fork shape in a chat reply ─────────────────────────────────────────
# A fork put to the user (2+ paths to pick from) is owed a shape: every option with its
# cost, plus a recommendation (PO moments/reply.md §Answer · register structure=planner-tables);
# a later mention is the question + its ticket id. The register's kind judgment ran once
# per MESSAGE, so a fork at the tail of a long report took the report's shape (T-617
# §PO 자기 원인 규명). This judges per PART: every decision ask in the text finds its own
# option set — the table or list beside it, or, when the ask names labels (`A · B 중`) or a
# choice (`어느 쪽`), the nearest earlier set carrying them, never past an earlier ask.
# Runs on `prdt wordlist check -` (a chat reply: the PO's draft check, and the T-1743 Stop
# check of the final reply in prdt-user-prompt.sh, which since T-1800 returns only these lines), never on a file path: one engine, both
# moments, the same turn, no new hook.
# WHAT IS A FORK. A decision ask (`…할까요` · `골라/정해 주세요` · `어느 쪽` · `…할지, 아니면`)
#   that names 2+ labels with a choice word, carries a choice in itself (`A 와 B 중 어느` ·
#   `…할까요, 아니면 …` · `…할까요, …할까요`), or sits right beside a labeled option set
#   (`A.` · `**A**` · `ⓐ` · `1안` items, or a table whose first column is 선택지 · 안 · option).
# NOT A FORK (false-positive bar): a yes/no or proceed-confirm (`지금 설치할까요?` ·
#   `이대로 merge 할까요?`), even after a bullet or lettered summary; a read-back (`맞나요`); a clarifying question (`1 · 2 중 어느 뜻인가요?`);
#   a fact question (`…없나요, 아니면 비어 있나요?` · `알려 주세요`); anything in a fence,
#   blockquote, inline code or a 「」/"" quote.
# SHAPE. Table: a cost column (비용 · 단점 · 잃는 것 · cost …). List: a cost word in every
#   option item. Both: a recommendation word in the set or between it and the ask (+2 lines).
#   No option set (choice only inside the sentence): passes when it is a LATER MENTION, else a
#   hit naming `options or ticket id`. Later mention = a ticket id on the ask's line AND no
#   choice spelled out in the ask (no `…할까요, 아니면` · `…할까요, …할까요` · `or` · 2+ glossed
#   labels `A(…) · B(…)`): `T-1770: 어느 쪽으로 갈까요?` passes, `T-1740 은 v1.18 에 넣을까요,
#   다음 버전으로 미룰까요?` is judged. A later mention never takes an unlabeled list beside it
#   (a status report) as its options.
# MEASURED (2026-12-10, 731 PO final replies in this machine's productune transcripts,
#   2026-11-10 ~): 77 forks judged — 56 pass, 21 hit. Read by hand: 20 hits are forks with no
#   cost per option, no recommendation, or no table and no ticket; 1 is a lexicon miss (a cost
#   said as 「일이 커지고」). Stated miss: an UNLABELED prose list followed by a yes/no
#   `…할까요?` is not judged — 47 such asks in the same corpus are proceed-confirms after a
#   summary, so catching that form would put ~47 false hits on 731 replies.
# RE-MEASURED (2026-12-10, QA round 1 → fix, 999 PO replies, same extraction): before 113
#   judged / 30 hit — 8 false (later mention after status bullets ×6, numbered options, `✓`);
#   after 110 judged / 25 hit — false: a cost said in prose with no cost word (1), a
#   proceed-or-edit ask (`그대로 넣을까요, 아니면 빼고 싶은 번호가 있을까요?`, borderline 1);
#   misses now caught: first-time forks naming their ticket (T-1740 · T-1493 · T-1702).
# Wording: T-617 inject-edit. The hit names the missing parts this check reads (cost ·
# recommendation · options or ticket id); the whole shape (what it does · example result ·
# gain · cost · recommendation + why · ticket id) stays in moments/reply.md §Answer, hot in
# the PO's set — the hit points there, never restates it. Same line at the draft check and at
# Stop (WORDLIST_STOP_NOTICE's "replacement after its →" = this pointer).
FORK_SHAPE_LABEL = "fork lacks %s"
FORK_SHAPE_REPL = "reshape it per moments/reply.md §Answer"
_FS_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_FS_MASK_RE = re.compile(r"`[^`\n]*`|「[^」\n]*」|\"[^\"\n]*\"|“[^”\n]*”|\]\([^)\n]*\)")
_FS_TABLE_RE = re.compile(r"^\s*\|.*\|\s*$")
_FS_SEP_RE = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$")
_FS_ITEM_RE = re.compile(r"^(?P<ind>\s*)(?:[-*+·•]|(?P<num>\d{1,2})[.)])\s+(?P<body>.*)$")
# an option label opening an item body or a table's first cell: `A.` `A)` `**A**` `A:` `ⓐ` `(a)` `A안` `1안` `옵션 A`
#   `1.` · `1)` (a numbered item or a first cell `1. …`) — a NUMBER label counts only when the ask names it
#   (`1 · 2 · 3 중`): a numbered status list beside a plain ask stays a list, not an option set
_FS_LEAD_LABEL_RE = re.compile(
    r"^(?:\*\*)?(?:옵션\s*|option\s*)?(?P<lab>[A-H]|[ⓐ-ⓗ]|[①-⑧]|\([a-hA-H1-8]\)|[A-H1-8]안|[1-8](?=[.)]))"
    r"(?:\*\*)?(?=[.):：\s*]|$)", re.I)
# a label named inside an ask sentence: `A 와 B 중` · `A · B · C` · `B 로` · `A(그대로 둠)` · `ⓐ` · `1안`
_FS_ASK_LABEL_RE = re.compile(r"(?<![A-Za-z0-9_./-])([A-H]|[ⓐ-ⓗ]|[①-⑧]|[A-H1-8]안)(?![A-Za-z0-9_/-])")
_FS_ASK_NUM_RE = re.compile(r"(?<![\d.~-])([1-9])(?:\s*안)?\s*(?=[·,/]|과|와|중|및)")
_FS_SENT_RE = re.compile(r"(?<=[?？])\s+|(?<=[.!。])\s+(?=\S)")
# a DECISION ask: the user picks what happens next (`…할까요` · `골라 주세요` · `어느 쪽`)
_FS_DECIDE_RE = re.compile(
    r"[가-힣]까요|골라|고르|고를|정해\s*주|정할지|선택해|어느\s*(?:쪽|안|것|길|방향|방식|자리)|"
    r"[갈걸글길껄낼놀늘달될둘들릴를말몰볼불쓸울을일잘줄질칠탈털펼할]지\s*[,，]?\s*아니면|"
    r"중\s*(?:어느|무엇|뭘|어떻게|어떤)|\bshould\s+(?:we|i)\b|\bwhich\s+(?:option|one|way|path)\b|\b(?:pick|choose)\b", re.I)
# a choice built into the sentence itself: `…할까요, 아니면 …` · `A or B`
# a choice SPELLED OUT in the sentence (alternatives in words, or 2+ labels each with its own gloss
# `A(그대로 둠) · B(…)`), as against one that only points at a set (`어느 쪽` · `A · B 중`)
_FS_INLINE_ALT_RE = re.compile(r"까요\s*[,，]?\s*아니면|까요\s*[,，]\s*\S.*까요|지\s*[,，]?\s*아니면|\bor\b", re.I)
_FS_GLOSSED_LABEL_RE = re.compile(r"(?<![A-Za-z0-9_./-])(?:[A-H]|[ⓐ-ⓗ]|[①-⑧]|[A-H1-8]안)\s*\(")
_FS_ALT_RE = re.compile(r"까요\s*[,，]?\s*아니면|까요\s*[,，]\s*\S.*까요|지\s*[,，]?\s*아니면|\bor\b.*\?|중\s*(?:어느|무엇|뭘|어떻게|어떤)|어느\s*(?:쪽|안|것|길|방향|방식|자리)", re.I)
# a read-back or a fact question is not a fork (T-617 false-positive bar)
_FS_CLARIFY_RE = re.compile(r"맞나요|맞을까요|맞습니까|맞죠|맞는지|말씀이|뜻인가요|뜻이에요|"
                            r"\bdid you mean\b|\bdo you mean\b|\bis that right\b", re.I)
_FS_COST_RE = re.compile(r"단점|비용|잃는|드는\s*것|치르는|대가|약점|손해|감수|대신|다만|"
                         r"일이\s*(?:커[지져집]|늘)|시간이\s*(?:더\s*)?(?:들|걸[리려립])|더\s*걸[리려립]|늦어[지져집]|늦게|밀려|느려[지져집]|"
                         r"다시\s*\S+야\s*해|"
                         r"\bcosts?\b|\bcons\b|downside|trade-?off|drawback", re.I)
_FS_RECO_RE = re.compile(r"추천|권장|권해|권함|권고|권하|[✓✔☑]|\brecommend", re.I)
_FS_RECO_LINE_RE = re.compile(r"^\s*(?:[-*+·•]\s*)?(?:\*\*)?(?:추천|권장|recommend)", re.I)
_FS_OPT_HEAD_RE = re.compile(r"^(?:\*\*)?(?:선택지|선택|안|대안|옵션|결정|후보|options?|choices?|alternatives?)?(?:\*\*)?$", re.I)
# the sentence asks: it ends in a question mark, `…까요` or a request (`…주세요`), a trailing `(T-123)` allowed
_FS_ASK_END_RE = re.compile(r"(?:[?？]|까요|주세요|주십시오|please)[\s.!*)\]]*(?:\([^)]*\))?[\s.*]*$", re.I)
_FS_TICKET_RE = re.compile(r"(?<![A-Za-z0-9])[A-Z]{1,3}-\d{1,5}(?!\d)")
# a proceed-confirm on what was just shown (`이대로 merge 할까요?`) — never a fork, even after a lettered summary
_FS_PROCEED_RE = re.compile(r"이대로|이렇게|이\s*상태로|위\s*(?:내용|대로)|\bas[- ]is\b|\bproceed\b", re.I)


def _fs_mask(lines):
    out, fence = [], False
    for ln in lines:
        if _FS_FENCE_RE.match(ln):
            fence = not fence
            out.append("")
        elif fence or ln.lstrip().startswith(">"):
            out.append("")
        else:
            out.append(_FS_MASK_RE.sub(" ", ln))
    return out


def _fs_blocks(lines):
    """[(kind, start, end)], kind table | list | para, end exclusive."""
    blocks, i, n = [], 0, len(lines)
    while i < n:
        if not lines[i].strip():
            i += 1
            continue
        j = i + 1
        if _FS_TABLE_RE.match(lines[i]):
            while j < n and _FS_TABLE_RE.match(lines[j]):
                j += 1
            blocks.append(("table", i, j))
        elif _FS_ITEM_RE.match(lines[i]):
            while j < n and (_FS_ITEM_RE.match(lines[j]) or (lines[j].strip() and lines[j][:1].isspace())):
                j += 1
            blocks.append(("list", i, j))
        else:
            while j < n and lines[j].strip() and not _FS_TABLE_RE.match(lines[j]) and not _FS_ITEM_RE.match(lines[j]):
                j += 1
            blocks.append(("para", i, j))
        i = j
    return blocks


def _fs_label(text):
    m = _FS_LEAD_LABEL_RE.match(text.strip())
    return m.group("lab").strip("()").replace("안", "").upper() if m else None


def _fs_item_label(m):
    return m.group("num") if m.group("num") and int(m.group("num")) <= 8 else _fs_label(m.group("body"))


def _fs_cells(ln):
    return [c.strip() for c in ln.strip().strip("|").split("|")]


def _fs_asks(ln):
    """Decision-ask sentences of one masked line."""
    out = []
    for s in _FS_SENT_RE.split(ln.strip()):
        if s and _FS_DECIDE_RE.search(s) and _FS_ASK_END_RE.search(s) and not _FS_CLARIFY_RE.search(s):
            out.append(s)
    return out


def _fs_ask_labels(ask):
    labs = {m.replace("안", "").upper() for m in _FS_ASK_LABEL_RE.findall(ask)}
    if re.search(r"중|각각", ask):
        nums = set(_FS_ASK_NUM_RE.findall(ask))
        m = re.search(r"([1-9])\s*(?:안)?\s*(?:중|각각)", ask)
        if m:
            nums.add(m.group(1))
        if len(nums) >= 2:
            labs |= nums
    return labs


def _fs_option_set(lines, blk):
    """{kind, spans, labels, head} for a table or list of 2+ rows, else None."""
    kind, s, e = blk
    if kind == "table":
        rows = [i for i in range(s, e) if not _FS_SEP_RE.match(lines[i])]
        if len(rows) < 3:
            return None
        body = rows[1:]
        head = _fs_cells(lines[rows[0]])
        return {"kind": kind, "spans": [(i, i + 1) for i in body], "head": lines[rows[0]],
                "labels": [_fs_label(_fs_cells(lines[i])[0]) for i in body],
                "opt_head": bool(head) and bool(_FS_OPT_HEAD_RE.match(head[0]))}
    if kind == "list":
        spans, base = [], None
        for i in range(s, e):
            m = _FS_ITEM_RE.match(lines[i])
            if m and (base is None or len(m.group("ind")) <= base):
                base = len(m.group("ind")) if base is None else base
                spans.append([i, i + 1])
            elif spans:
                spans[-1][1] = i + 1
        spans = [tuple(x) for x in spans if not _FS_RECO_LINE_RE.match(lines[x[0]])]
        if len(spans) < 2:
            return None
        return {"kind": kind, "spans": spans, "head": "", "opt_head": False,
                "labels": [_fs_item_label(_FS_ITEM_RE.match(lines[a])) for a, _ in spans]}
    return None


def _fs_labeled(opt):
    """2+ LETTER labels (`A.` · `ⓐ` · `1안`): a bare number labels an option only when the ask names it."""
    return sum(1 for x in opt["labels"] if x and not x.isdigit()) >= 2


def _fs_shape_missing(lines, opt, li):
    missing = []
    if opt["kind"] == "table":
        if not _FS_COST_RE.search(opt["head"]):
            missing.append("cost")
    elif not all(_FS_COST_RE.search(" ".join(lines[a:b])) for a, b in opt["spans"]):
        missing.append("cost")
    first = min(a for a, _ in opt["spans"])
    if opt["kind"] == "list" and first > 0 and lines[first - 1].strip():
        first -= 1  # the lead-in line over a list (`**추천:** 7번만 …`) is the set's own head
    lo, hi = min(first, li), max(opt["spans"][-1][1], li + 3)
    if not _FS_RECO_RE.search(" ".join(lines[lo:hi])):
        missing.append("recommendation")
    return missing


_FS_PICK_RE = re.compile(r"중|골라|고르|고를|정해|정할|선택|각각|\bor\b|\bwhich\b|\bpick\b|\bchoose\b", re.I)


def fork_shape_verdicts(text):
    """T-617: [(line, col, missing)] for every fork ask in `text`; missing [] = shaped.
    Judged per part: each decision ask finds its own option set, so a fork at the tail
    of a long report is judged as a fork whatever the rest of the message is."""
    raw = text.split("\n")
    lines = _fs_mask(raw)
    blocks = _fs_blocks(lines)
    out = []
    for bi, (kind, s, e) in enumerate(blocks):
        if kind == "table":
            continue  # a table cell is an option's text, never the ask
        for li, ask in ((li, a) for li in range(s, e) for a in _fs_asks(lines[li])):
            labels = _fs_ask_labels(ask)
            alt = bool(_FS_ALT_RE.search(ask))
            if not labels and not alt and _FS_PROCEED_RE.search(ask):
                continue  # proceed-confirm on what was shown (`이대로 merge 할까요?`)
            # the line minus its other asks: `(T-123)` after the ask, or the ticket the line opens with
            rest = lines[li]
            for other in _fs_asks(lines[li]):
                if other != ask:
                    rest = rest.replace(other, " ")
            # LATER MENTION, measurable: a ticket id on the ask's line (outside its other asks) and
            # no choice spelled out in the ask (`…할까요, 아니면 …` · `…할까요, …할까요` · `or` ·
            # 2+ glossed labels `A(…) · B(…)`) — the bare question pointing back at a fork already put
            # (`T-1770: 어느 쪽으로 갈까요?` · `T-1469는 A · B 중 어느 쪽으로 할까요?`). A first-time
            # fork naming its ticket spells its choice out, so it is judged.
            later = bool(_FS_TICKET_RE.search(rest)) and not _FS_INLINE_ALT_RE.search(ask) \
                and len(_FS_GLOSSED_LABEL_RE.findall(ask)) < 2
            # an ask on an earlier line of its own paragraph is a stopper: each ask line is judged on
            # its own, so a fork right under a shaped one does not borrow that one's table
            prior = max((k for k in range(s, li) if _fs_asks(lines[k])), default=None)
            near = ([blocks[bi - 1]] if bi > 0 and prior is None else []) + \
                   ([blocks[bi + 1]] if li == e - 1 and bi + 1 < len(blocks) else [])
            scan = near[:]
            if (labels or alt) and prior is None:
                # an ask naming labels or a choice looks further back, never past an earlier ask
                # the ask paragraph right before is a stopper too: an inline fork after a shaped one
                # does not borrow that one's table
                for bj in range(bi - 1, -1, -1):
                    b = blocks[bj]
                    if b[0] == "para" and any(_fs_asks(lines[k]) for k in range(b[1], b[2])):
                        break
                    if b not in scan:
                        scan.append(b)
            opts = []
            for b in scan:
                o = _fs_option_set(lines, b)
                if not o:
                    continue
                have = {x for x in o["labels"] if x}
                if labels and len(labels & have) >= min(2, len(labels)):
                    ok = True
                elif labels:
                    ok = "각각" in ask and _fs_labeled(o)
                elif alt:
                    # a later mention's unlabeled list beside it is a status list, not its options
                    ok = _fs_labeled(o) or o["opt_head"] or (b in near and o["kind"] == "list" and not later)
                else:  # a plain `…할까요?`: a fork only when a labeled set sits right beside it
                    ok = b in near and (_fs_labeled(o) or (o["kind"] == "table" and o["opt_head"]))
                if ok:
                    opts.append(o)
                    if "각각" not in ask:
                        break
            if not opts:
                inline = alt or (len(labels) >= 2 and _FS_PICK_RE.search(ask))
                if not inline or later:
                    continue  # yes/no · proceed-confirm · later mention (bare question + ticket id)
                # its own paragraph and the two blocks before it (its lead-in: `**추천:** …` · reasons),
                # never past an earlier ask
                lo = s if prior is None else prior + 1
                for bj in (range(bi - 1, max(bi - 3, -1), -1) if prior is None else ()):
                    b = blocks[bj]
                    if b[0] == "para" and any(_fs_asks(lines[k]) for k in range(b[1], b[2])):
                        break
                    lo = b[1]
                own = " ".join(lines[lo:e])
                missing = ["options or ticket id"] + [m for m, rx in (("cost", _FS_COST_RE), ("recommendation", _FS_RECO_RE))
                                              if not rx.search(own)]
            else:
                missing = []
                for o in opts:
                    missing += [m for m in _fs_shape_missing(lines, o, li) if m not in missing]
            col = raw[li].find(ask[:12]) + 1 if ask[:12] in raw[li] else 1
            out.append((li + 1, max(col, 1), missing))
    return out


def fork_shape_hits(text):
    """The verdicts that miss a part, as the hit lines `prdt wordlist check -` prints."""
    return [f"<stdin>:{ln}:{col}: {FORK_SHAPE_LABEL % ' · '.join(miss)} → {FORK_SHAPE_REPL}"
            for ln, col, miss in fork_shape_verdicts(text) if miss]


def cmd_wordlist(args):
    """`prdt wordlist check|export|hook` (T-977) — read-only."""
    root = _wordlist_project_root(os.getcwd())
    if args.action == "hook":
        _wordlist_hook(os.getcwd())
        return
    mt = load_messages()  # T-1521: human lines; the match lines (`path:line:col: label → replace`) stay as-is
    try:
        if args.action == "export":
            lang = args.lang or "ko"
            entries = wordlist_entries(lang, root, None, args.surface)
            for e in entries:
                if e.get("_mixed_flags"):
                    raise WordlistError(f"prdt wordlist: entry {one_line(e['word'])!r} ({e['_src']}) has `avoid` items with different `flags`; "
                                        "export carries one `flags` per entry")
            if not entries:
                have = one_line(", ".join(wordlist_langs(root))) or msg(mt, "wordlist.langs.none")
                print(msg(mt, "wordlist.error.no_list", lang=repr(lang), have=have), file=sys.stderr)
                sys.exit(3)
            if args.format == "lines":
                for e in entries:
                    print(f"- {one_line(e['word'])} → {_wordlist_repl(e['replace'])}")
            else:
                clean = [{k: v for k, v in e.items() if not k.startswith("_")} for e in entries]
                print(json.dumps({"lang": lang, "schema": 1, "entries": clean}, ensure_ascii=False, indent=2))
            return
        if not args.paths:
            print(msg(mt, "wordlist.error.no_paths"), file=sys.stderr)
            sys.exit(3)
        report = []
        for name in args.paths:
            if name == "-":
                text, shown = sys.stdin.read(), "<stdin>"
            else:
                try:
                    text, shown = Path(name).read_text(encoding="utf-8"), name
                except (OSError, UnicodeDecodeError) as e:
                    print(msg(mt, "wordlist.error.cannot_read", name=name, err=e), file=sys.stderr)
                    sys.exit(3)
            warns = []
            # T-1800: a chat draft (stdin) gets the fork-shape check only; the word scan
            # (a send-back to rewrite domain terms) runs on files, or on stdin with --words.
            if name == "-" and not args.words:
                lang, hits = args.lang or wordlist_detect_lang(text, root), []
                if not wordlist_lang_ok(lang):
                    raise WordlistError(f"prdt wordlist: {one_line(repr(lang))} is not a BCP-47 language tag (e.g. ko, en, zh-Hant)")
            else:
                lang, hits = wordlist_check_text(text, shown, args.lang, root, warns, args.surface)
            for w in warns:
                print(one_line(w), file=sys.stderr)
            # T-617: a chat reply (stdin) also gets the fork-shape check
            forks = fork_shape_hits(text) if name == "-" else []
            report.append({"path": shown, "lang": lang, "hits": hits, "forks": forks})
    except WordlistError as e:
        print(str(e), file=sys.stderr)
        sys.exit(3)
    total = sum(len(r["hits"]) + len(r["forks"]) for r in report)
    if args.json:
        print(json.dumps({"total": total, "files": report}, ensure_ascii=False, indent=2))
    else:
        for r in report:
            for h in r["hits"]:
                print(f"{one_line(r['path'])}:{h['line']}:{h['col']}: {_wordlist_label(h)} → {_wordlist_repl(h['replace'])}")
            for f in r["forks"]:
                print(f)
        langs = ", ".join(sorted({r["lang"] for r in report}))
        # T-1080 C3: hits and files checked are two counts — a clean run of one
        # file reads '0 hits · 1 file checked', never '0 hits in 0 files'.
        files = len(report)
        print(msg(mt, "wordlist.summary.one" if files == 1 else "wordlist.summary.many", total=total, files=files, langs=langs))
    sys.exit(1 if total else 0)
