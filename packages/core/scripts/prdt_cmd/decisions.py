# prdt CLI part `decisions` (T-1585): decisions find (T-1257)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("decisions")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── decisions find (T-1257, design decision-question-design §3) ──────────────
# The lookup the PO runs before asking the user anything: closed decision
# tickets · wiki `decision--*` pages · user-quoted `log.md` lines, one line each.
# Read-only; a candidate list, never a verdict (the PO judges the match).
# T-1831: a decision written now carries a quote line + `### why` only; `how` ·
# `module` · `what` are read when an older ticket has them, never expected —
# each is printed only when present (`what:` falls back to the answer ids, then the slug).
DECISION_KEYS = ("why", "how", "module", "what")
_DEC_KEY_HEAD_RE = re.compile(r"^###\s+(?:(\S+)\s+)?(why|how|module|what)\s*$", re.I)
_DEC_INLINE_RE = re.compile(r"(?<![\w#`])(why|how|module|what)\s*[:：]\s*(.+?)(?=\s+(?:why|how|module|what)\s*[:：]|$)", re.I)
_DEC_QUOTE_RE = re.compile(r"「([^」]+)」|\*[\"“]([^*]+?)[\"”]\*")
def _register_address():
    """This machine's register `address` (the name the PO calls the user), '' when unset."""
    try:
        text = (prdt_home() / "register").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    val = ""
    for ln in text.splitlines():
        k, sep, v = ln.partition("=")
        if sep and k.strip() == "address":
            val = v.strip()
    return val


def _dec_user_line_re():
    """A user-quote line opens with a marker: 사용자 · user · this machine's register address."""
    names = ["사용자", "user"] + ([re.escape(a)] if (a := _register_address()) else [])
    return re.compile(r"^\s*[-*]?\s*(?:\d{4}-\d{2}-\d{2}\s+)?(?:%s)(?![\w])" % "|".join(names), re.I)
_DEC_REVERSED_RE = re.compile(r"뒤집|overturn|supersede", re.I)
_DEC_LOG_LINE_RE = re.compile(r"^\s*-\s*(\d{4}-\d{2}-\d{2})\s*(.*)$")
_DEC_LIMIT = 10
_DEC_FIELD_MAX = 110


def _dec_quotes(text):
    return [(a or b).strip() for a, b in _DEC_QUOTE_RE.findall(text)]


def _dec_clip(s, n=_DEC_FIELD_MAX):
    s = re.sub(r"\s+", " ", s or "").strip().rstrip(".")
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _dec_section(body, name):
    """Text of one `## name` section of a ticket/page body ('' when absent)."""
    m = re.search(r"^##\s+%s\s*$" % re.escape(name), body, re.M | re.I)
    if not m:
        return ""
    rest = body[m.end():]
    n = re.search(r"^##\s", rest, re.M)
    return rest[: n.start()] if n else rest


def _dec_items(text):
    """Outcome-shaped text → list of {label, why, how, module, what, quote, text}.
    `### why` (and, on older tickets, `### how|module|what`) headings, optional
    leading item label such as `①`, are keys; any other `###` heading starts a labelled item whose
    bullets may carry inline `what: … how: …`. Text with no `###` is one item."""
    blocks, cur = [], {"label": "", "head": None, "lines": []}
    for ln in text.splitlines():
        if ln.startswith("### "):
            blocks.append(cur)
            cur = {"label": ln[4:].strip(), "head": ln.strip(), "lines": []}
        else:
            cur["lines"].append(ln)
    blocks.append(cur)
    items, byl = [], {}
    user_re = _dec_user_line_re()

    def item(label):
        if label not in byl:
            byl[label] = {"label": label, "text": "", "quote": ""}
            items.append(byl[label])
        return byl[label]

    for b in blocks:
        body = "\n".join(b["lines"]).strip()
        m = _DEC_KEY_HEAD_RE.match(b["head"] or "")
        if m:
            it = item(m.group(1) or "")
            it.setdefault(m.group(2).lower(), _dec_clip(re.sub(r"^[-*]\s*", "", body.splitlines()[0]) if body else ""))
            it["text"] += "\n" + (b["head"] or "") + "\n" + body
            continue
        it = item(b["label"])
        it["text"] += "\n" + (b["head"] or "") + "\n" + body
        for ln in b["lines"]:
            if user_re.match(ln):
                q = _dec_quotes(ln)
                if q:
                    it["quote"] = q[0]
            for k, v in _DEC_INLINE_RE.findall(ln):
                it.setdefault(k.lower(), _dec_clip(v))
    return [i for i in items if i["text"].strip()]


def _dec_prose_quote(body):
    """A decision body's prose user quote (no `answer_quote` key): `## outcome` first, else `## log`."""
    return _dec_user_quote(_dec_section(body, "outcome")) or _dec_user_quote(_dec_section(body, "log"))


def _dec_outcome_quote(body):
    """The fixed-place gates' prose reading (no `answer_quote` key): a user quote line in `## outcome`."""
    return _dec_user_quote(_dec_section(body, "outcome"))


def _dec_prose_reversed(tid):
    """D4 prose reading (no `reversed_by` key): the last `## log` line naming 뒤집 · overturn ·
    supersede, its first ticket id other than `tid`."""
    def read(body):
        rev = ""
        for ln in _dec_section(body, "log").splitlines():
            if _DEC_REVERSED_RE.search(ln):
                ids = [i for i in re.findall(r"T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+", ln) if i != tid]
                if ids:
                    rev = ids[0]
        return rev
    return read


def _dec_user_quote(text):
    q = ""
    user_re = _dec_user_line_re()
    for ln in text.splitlines():
        if user_re.match(ln):
            qs = _dec_quotes(ln)
            if qs:
                q = qs[0]
    return q


def _dec_matcher(words):
    pats = []
    for w in words:
        w = w.strip()
        if not w:
            continue
        # ASCII words match whole-word (so `land` does not hit `landing`); other
        # scripts match as a substring (Korean has no word boundary to respect).
        pats.append(re.compile(r"(?<![A-Za-z0-9_])%s(?![A-Za-z0-9_])" % re.escape(w), re.I)
                    if w.isascii() else re.compile(re.escape(w), re.I))
    return pats


def _dec_hits(pats, text):
    return sum(1 for p in pats if p.search(text))


def _dec_sort_key(rec):
    m = re.search(r"(\d+)$", rec["id"])
    return (rec["date"] or "", int(m.group(1)) if m else 0)


def _dec_term_records(root, pats):
    """Term-dictionary entries (concept → say). Read only from schema-2 files —
    canon discipline/wordlist/*.json and the project's .prdt/wordlist/*.json; a
    schema-1 file (or none) contributes nothing and prints nothing (T-1262)."""
    dirs = []
    try:
        cd = wordlist_canon_dir()
        if cd:
            dirs.append(Path(cd))
    except Exception:
        pass
    dirs.append(Path(root) / ".prdt" / "wordlist")
    out, seen = [], set()
    for d in dirs:
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or data.get("schema") != 2 or not isinstance(data.get("entries"), list):
                continue
            for e in data["entries"]:
                if not isinstance(e, dict) or not isinstance(e.get("concept"), str):
                    continue
                say = e.get("say") if isinstance(e.get("say"), list) else []
                hay = " ".join([e["concept"], *[str(s) for s in say]])
                if pats and not _dec_hits(pats, hay):
                    continue
                key = (e["concept"], f.stem)
                if key in seen:
                    continue
                seen.add(key)
                out.append({"id": f"term:{f.stem}", "date": "", "status": "term", "kind": "term",
                            "line": f"term: {_dec_clip(e['concept'])} → {_dec_clip(' / '.join(str(s) for s in say))}"})
    return out


def decisions_collect(root, words, feature=None):
    """[(record)] — every candidate, unsorted, unlimited. record = {id, date,
    status, kind, items[{why,how,module,what,quote}], reversed_by, hits}."""
    pats = _dec_matcher(words)
    recs = []
    for row, p, _ in scan_tickets(root) or []:
        if feature and row.get("feature") != feature:
            continue
        try:
            text = Path(p).read_text(encoding="utf-8")
        except OSError:
            continue
        fm, body = parse_frontmatter_text(text)
        outcome, log = _dec_section(body, "outcome"), _dec_section(body, "log")
        # D6 (T-1831, contracts/tickets.md): only `type: decision` is a decision — a quoted question
        # and reply in a work ticket's `log` or `outcome` never counts as one
        is_dec = row["type"] == "decision"
        if not is_dec or (pats and not _dec_hits(pats, text)):
            continue
        items = _dec_items(outcome)
        # T-1831: the one answer judgement — keys first, this command's prose reading when a key is absent
        ans = decision_answer(text, prose_quote=_dec_prose_quote, prose_reversed=_dec_prose_reversed(row["id"]))
        if ans["picks"] and items and not items[0].get("what"):
            items[0]["what"] = _dec_clip(" · ".join(ans["picks"]))
        recs.append({"id": row["id"], "date": row["closed"] or row["created"] or "",
                     "status": row["status"] or "-", "kind": "ticket", "items": items,
                     "quote": ans["quote"], "slug": row["slug"], "reversed_by": ans["reversed_by"], "text": text,
                     "answered": ans["answered"]})
    wdirs = [shared_docs_dir(root) / "wiki"] + [d for _, d in product_docs_dirs(root, "wiki")]
    seen = set()
    for wd in wdirs:
        if not wd.is_dir() or wd in seen:
            continue
        seen.add(wd)
        for p in sorted(wd.glob("decision--*.md")):
            try:
                text = p.read_text(encoding="utf-8")
            except OSError:
                continue
            fm, body = parse_frontmatter_text(text)
            if feature and fm.get("feature") != feature:
                continue
            if pats and not _dec_hits(pats, text):
                continue
            st = str(fm.get("status") or "-")
            qs = _dec_quotes(body)
            recs.append({"id": p.stem, "date": str(fm.get("date") or fm.get("closed") or fm.get("created") or ""),
                         "status": st, "kind": "wiki", "items": _dec_items(body),
                         "quote": qs[0] if qs else "", "slug": str(fm.get("title") or p.stem),
                         "reversed_by": "superseded" if st == "superseded" else "", "text": text,
                         "answered": st != "superseded"})
    if not feature:
        lp = shared_docs_dir(root) / "wiki" / "log.md"
        if lp.is_file():
            try:
                lines = lp.read_text(encoding="utf-8").splitlines()
            except OSError:
                lines = []
            for n, ln in enumerate(lines, 1):
                m = _DEC_LOG_LINE_RE.match(ln)
                if not m:
                    continue
                qs = _dec_quotes(m.group(2))
                if not qs or (pats and not _dec_hits(pats, ln)):
                    continue
                its = _dec_items(m.group(2))
                recs.append({"id": f"log.md:{n}", "date": m.group(1), "status": "log", "kind": "log",
                             "items": its, "quote": qs[0], "slug": m.group(2), "reversed_by": "", "text": ln,
                             "answered": True})
    for r in recs:
        r["pats"] = pats
    return recs


def _dec_pick_item(rec):
    """The item of a record that the line speaks for: most word hits, ties →
    the first one that carries keys or an answer."""
    pats = rec.get("pats") or []
    best, score = None, -1
    for it in rec["items"]:
        s = _dec_hits(pats, it["text"]) if pats else 0
        keyed = any(it.get(k) for k in DECISION_KEYS) or it.get("quote")
        s = s * 2 + (1 if keyed else 0)
        if s > score:
            best, score = it, s
    return best or {}


def _dec_kinds(module):
    return [k.strip() for k in re.split(r"\s+·\s+|[,;]", module or "") if k.strip()]


def _dec_line(rec, quote_label="원문"):
    if rec["kind"] == "term":
        return rec["line"]
    it = _dec_pick_item(rec)
    what = it.get("what") or (_dec_clip(rec["slug"]) if rec["kind"] != "log" else _dec_clip(rec["slug"]))
    parts = [rec["id"] + (f" {it['label']}" if it.get("label") and rec["kind"] == "ticket" and not _DEC_KEY_HEAD_RE.match("### " + it["label"]) else ""),
             rec["date"] or "-", rec["status"],
             f"why: {it.get('why') or 'none'}"]
    if it.get("how"):
        parts.append(f"how: {it['how']}")
    if it.get("module"):
        parts.append(f"module: {it['module']}")
    parts.append(f"what: {what}")
    q = (rec.get("quote") if rec["kind"] == "log" else it.get("quote")) or rec.get("quote")
    if q:
        parts.append(f"{quote_label} 「{_dec_clip(q, 80)}」")
    if rec.get("reversed_by"):
        parts.append(f"→ {rec['reversed_by']}")
    return " · ".join(parts)


def cmd_decisions(args):
    """`prdt decisions find <words…> [--feature F] [--module [KIND]]` (T-1257)."""
    root = require_root()
    mt = load_messages()  # T-1521: human lines; the match lines' field labels stay as-is (T-1291)
    if args.action != "find":
        sys.exit(msg(mt, "decisions.error.only_find"))
    words = args.words or []
    module = args.module
    if not words and module is None:
        sys.exit(msg(mt, "decisions.error.no_words"))
    recs = decisions_collect(root, words, args.feature)
    if getattr(args, "json", False):
        # T-1285: the machine form the question-check hook reads — every match, no limit
        recs.sort(key=_dec_sort_key, reverse=True)
        print(json.dumps([{k: r.get(k, "") for k in ("id", "kind", "status", "date", "reversed_by", "answered")}
                          for r in recs], ensure_ascii=False))
        return
    if module is not None:
        keyed = []
        for r in recs:
            for it in r["items"]:
                if it.get("module"):
                    keyed.append((r, it))
        if not module:
            counts = {}
            for _, it in keyed:
                for k in _dec_kinds(it["module"]):
                    counts[k] = counts.get(k, 0) + 1
            if not counts:
                print(msg(mt, "decisions.module.none_recorded"))
                return
            for k, n in sorted(counts.items()):
                print(msg(mt, "decisions.module.count_one" if n == 1 else "decisions.module.count_many", kind=k, n=n))
            return
        want = module.strip().lower()
        hit = sorted([(r, it) for r, it in keyed if want in [k.lower() for k in _dec_kinds(it["module"])]],
                     key=lambda ri: _dec_sort_key(ri[0]))
        if not hit:
            print(msg(mt, "decisions.module.no_decision", module=module))
            return
        r0, i0 = hit[0]
        how = i0.get("how") or msg(mt, "decisions.module.none")
        print(msg(mt, "decisions.module.principle", module=module, how=how, id=r0["id"], date=r0["date"] or "-"))
        for r, it in hit[1:] + ([hit[0]] if False else []):
            print(msg(mt, "decisions.module.followed", id=r["id"], date=r["date"] or "-", status=r["status"],
                      what=it.get("what") or _dec_clip(r["slug"])))
        if len(hit) == 1:
            print(msg(mt, "decisions.module.followed_none"))
        return
    recs.sort(key=_dec_sort_key, reverse=True)
    quote_label = msg(mt, "decisions.quote.label")
    lines = [_dec_line(r, quote_label) for r in recs[:_DEC_LIMIT]]
    lines += [r["line"] for r in _dec_term_records(root, _dec_matcher(words))]
    if not lines:
        print(msg(mt, "decisions.none"))
        return
    print("\n".join(lines))
