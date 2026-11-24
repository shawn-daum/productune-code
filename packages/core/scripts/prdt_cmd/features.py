# prdt CLI part `features` (T-1585): feature seam (T-548/T-547) · feature vocabulary (T-674) · guide surface keys (T-1049) · `prdt features`
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("features")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── feature seam — docs/features/ ↔ ticket `feature:` values (T-548/T-547) ────
#
# T-547 fixed what the field IS: `feature:` is a grouping key, not a spec
# pointer. A value with NO `docs/features/<value>.md` is legal and the normal
# state — 131 of 134 values across the 8 prdt projects measured on 2026-09-01 —
# so "no spec file" is never a warning here. Three things ARE:
#   W1  a spec file no ticket names        (orphan — renamed value or typo)
#   W2  a promotion judgment left pending  (T3 passes, unpromoted, unrecorded)
#   W3  a recorded non-promotion gone stale
#
# Only T3 — the mechanical leg of T-476's three promotion tests — is computed.
# T1 (is the value a mechanism, not a surface/round/persona?) and T2 (is there
# a contract still true today?) are human yes/no judgments; a doctor guessing
# them would make exactly the call this check exists to ROUTE to a person.
#
# Two independent routes meet here on purpose: ticket frontmatter (scan_tickets
# rows) and the spec directory listing. Neither derives from the other, so
# agreement between them is evidence rather than one value read twice.


def feature_spec_dir(root):
    return docs_path(root, "features")


def ticket_feature_values(tickets):
    """Every `feature:` value carried by ANY ticket — all statuses, backlog dir
    included. This is the existence set W1 and W3 ask about; it is deliberately
    wider than T3's done-only set."""
    out = set()
    for t in tickets:
        v = t.get("feature")
        if isinstance(v, str) and v.strip():
            out.add(v.strip())
    return out


def feature_done_version_dirs(tickets):
    """T3 input — value → set of version dirs holding a `done` ticket for it.
    `backlog` is excluded (T-476: an open ticket is not yet a fact), patch dirs
    count separately (v1.2 and v1.2.1 are two, per T-476's own measurement),
    and spellings are compared verbatim — there is no alias machine (YAGNI)."""
    dirs = {}
    for t in tickets:
        v = t.get("feature")
        if not isinstance(v, str) or not v.strip():
            continue
        if t.get("status") != "done":
            continue
        ver = t.get("version")
        if not isinstance(ver, str) or not ver or ver == "backlog":
            continue
        dirs.setdefault(v.strip(), set()).add(ver)
    return dirs


FEATURE_T3_MIN_DIRS = 2


# ── feature vocabulary — `.prdt/config.json` features.vocab (T-674) ───────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §1.3 (schema) · §1.5 (the
# seed → hand-edit → migrate sequence) · §1.6 (W4 · W5 · W6 · W3'). `feature:`
# was a free string and nothing read the value itself, so one surface grew
# five names (`gui` · `gui-core` · `gui-rework` · `gui-prd-viewer` ·
# `gui-adapter`, 2026-09-22). The vocabulary closes the way `status` did — an
# enum the tool checks — except that its members are a human's naming
# judgment, so the block is seeded by the tool with NO judgment (`kind: tag`
# for every value) and edited by the PO once. `features.non_features` (T-547
# §4) is the block's predecessor: its entries become `kind: area`.
#
#   "vocab": { "<key>": { "kind": feature|area|tag, "since": "v1.1",
#                         "aliases": ["<old spelling>"], "parent": "<key>" } }
#
# Absent block = the vocabulary is not closed yet (a project that has not
# seeded): W4–W6 stay silent and the legacy `non_features` route still runs, so
# the shared CLI keeps every other project on this machine exactly as it was.
FEATURE_KEY_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
FEATURE_KINDS = ("feature", "area", "tag")
_FEATURE_FM_LINE_RE = re.compile(r"^(feature:[ \t]*)(['\"]?)([^'\"\s][^'\"\n]*?)\2([ \t]*)$")


def read_feature_vocab(cfg):
    """(vocab, problems) from a config dict. `vocab` is None when the block is
    absent — the pre-seed state, distinct from an empty or broken block — and
    otherwise `{key: {"kind", "since", "aliases", "parent"}}` with every field
    normalised to its expected shape. `problems` are the block's own shape
    faults, worded for doctor's `feature: config features.vocab …` channel."""
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    raw = feat.get("vocab")
    if raw is None:
        return None, []
    if not isinstance(raw, dict):
        return {}, [f"is a JSON {type(raw).__name__}, not an object"]
    vocab, problems = {}, []
    for key, ent in raw.items():
        if not isinstance(key, str) or not FEATURE_KEY_RE.match(key):
            problems.append(f"key '{key}' is not kebab-case ([a-z0-9]+(-[a-z0-9]+)*)")
        if not isinstance(ent, dict):
            problems.append(f"'{key}' is not an object")
            vocab[key] = {"kind": None, "since": None, "aliases": [], "parent": None, "label": None}
            continue
        kind = ent.get("kind")
        if kind not in FEATURE_KINDS:
            problems.append(f"'{key}' kind '{kind}' is not one of {'/'.join(FEATURE_KINDS)}")
        raw_al = ent.get("aliases")
        aliases = []
        if raw_al is not None:
            if not isinstance(raw_al, list):
                problems.append(f"'{key}' aliases is not a list")
            else:
                for a in raw_al:
                    if not isinstance(a, str) or not FEATURE_KEY_RE.match(a):
                        problems.append(f"'{key}' alias '{a}' is not kebab-case")
                    else:
                        aliases.append(a)
        parent = ent.get("parent")
        if parent is not None and not isinstance(parent, str):
            problems.append(f"'{key}' parent is not a string")
            parent = None
        since = ent.get("since")
        if since is not None and (not isinstance(since, str) or _version_id_canon(since) is None):
            problems.append(f"'{key}' since '{since}' is not a version id")
        # `label` (design §2.3 / §2.7 item 10) — the display string a viewer
        # shows instead of `key`. Optional, no shape beyond "a string": unlike
        # `key`/aliases it is prose in the project's own language, not ASCII
        # kebab-case (§2.3 "key 층은 ASCII 로 닫혔다. label 층과 … 언어 규칙은 그
        # 위에서"). `--seed` never writes it (T-674 dispatch acceptance) — it
        # stays absent until a person (PO) fills it.
        label = ent.get("label")
        if label is not None and not isinstance(label, str):
            problems.append(f"'{key}' label is not a string")
            label = None
        vocab[key] = {"kind": kind, "since": since if isinstance(since, str) else None,
                      "aliases": aliases, "parent": parent, "label": label}
    owner = {}
    for key, ent in vocab.items():
        for a in ent["aliases"]:
            if a in vocab:
                problems.append(f"alias '{a}' of '{key}' is also a key — an alias never overlaps a key")
            elif owner.setdefault(a, key) != key:
                problems.append(f"alias '{a}' is claimed by both '{owner[a]}' and '{key}'")
        if ent["parent"] is not None and ent["parent"] not in vocab:
            problems.append(f"'{key}' parent '{ent['parent']}' is not a vocab key")
    return vocab, problems


def feature_alias_map(vocab):
    """alias → key. On a collision the first key in block order wins; the
    collision itself is reported by read_feature_vocab, never resolved here."""
    out = {}
    for key, ent in vocab.items():
        for a in ent["aliases"]:
            out.setdefault(a, key)
    return out


def feature_did_you_mean(value, vocab, aliases):
    """The key a stray value most likely meant — prefix match over keys and
    aliases (an alias resolves to its key), longest shared prefix first, then
    the shorter and alphabetically earlier key. None when nothing shares a
    prefix: a suggestion is only offered when there is something to point at."""
    cands = []
    for name, key in [(k, k) for k in vocab] + list(aliases.items()):
        if name.startswith(value) or value.startswith(name):
            cands.append((-len(os.path.commonprefix([name, value])), len(key), key))
    if not cands:
        return None
    return sorted(cands)[0][2]


def _paths_phrase(paths, cap=3):
    paths = sorted(paths)
    shown = ", ".join(paths[:cap]) + (f", +{len(paths) - cap} more" if len(paths) > cap else "")
    return f"{len(paths)} tickets: {shown}" if len(paths) > 1 else shown


def feature_vocab_warnings(root, tickets, cfg, vocab, problems, specs):
    """W4 · W5 · W6 · W3' plus the block's own shape faults — only ever called
    with a present vocab. Standard doctor warnings, never a gate."""
    warns = [f"feature: config features.vocab {p}" for p in problems]
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    legacy = feat.get("non_features")
    if isinstance(legacy, list) and legacy:
        names = ", ".join(str(x) for x in legacy)
        warns.append(f"feature: config features.non_features is retired by features.vocab "
                     f"(kind: area) — remove it (entries: {names})")
    aliases = feature_alias_map(vocab)
    # W4 / W5 — over every ticket row, folded per value so one stray spelling on
    # nine tickets is one finding with nine addresses, not nine findings.
    by_value = {}
    for t in tickets:
        v = t.get("feature")
        if isinstance(v, str) and v.strip():
            by_value.setdefault(v.strip(), []).append(t["path"])
    for value in sorted(by_value):
        if value in vocab:
            continue
        where = _paths_phrase(by_value[value])
        if value in aliases:
            n = len(by_value[value])
            warns.append(f"feature: '{value}' is an alias of '{aliases[value]}' — {n} ticket{'s' if n != 1 else ''} "
                         f"still carr{'y' if n != 1 else 'ies'} it ({', '.join(sorted(by_value[value]))}): "
                         f"run `prdt features migrate --dry-run`, then `--apply`")
            continue
        hint = feature_did_you_mean(value, vocab, aliases)
        warns.append(f"feature: '{value}' is not a .prdt/config.json features.vocab key ({where})"
                     + (f" — did you mean '{hint}'?" if hint else "")
                     + " — add a vocab line first, or fix the value")
    # W6 — a name that claims to BE a feature (spec file, `feature--` page) must
    # name a vocab key. A `term--<slug>` page is a glossary entry (T-1029 = A):
    # any stem is legal, so new terms need no vocab line. It warns only on a
    # collision — the stem IS a vocab key that carries a `label`, yet the page
    # title does not contain that label, i.e. the page uses a feature's name
    # for another meaning. Prdt constants hold no label, so they never collide.
    def w6(what, stem):
        if stem in vocab:
            return
        tail = f" — '{stem}' is an alias of '{aliases[stem]}'" if stem in aliases else ""
        warns.append(f"feature: {what} names no features.vocab key{tail}")
    for name in sorted(specs):
        w6(f"docs/features/{name}.md", name)
    for pg in scan_wiki(root) + scan_machine_wiki():
        name = pg["name"]
        bare = name[len(MACHINE):] if name.startswith(MACHINE) else name
        if "--" not in bare:
            continue
        kind, stem = bare.split("--", 1)
        if kind not in ("feature", "term"):
            continue
        label = "machine wiki page" if name.startswith(MACHINE) else "wiki page"
        if kind == "feature":
            w6(f"{label} {name}", stem)
            continue
        want = (vocab.get(stem) or {}).get("label")
        if isinstance(want, str) and want.strip() and want.strip() not in (pg.get("title") or ""):
            warns.append(f"feature: {label} {name} reuses features.vocab key '{stem}' "
                         f"but its title does not carry the key's label '{want.strip()}' "
                         f"— a different meaning needs a different stem")
    # W3' — the old W3 (a non_features entry that got promoted anyway), absorbed
    # by `kind`: an `area` has no spec by definition, so one on disk is rot.
    for key in sorted(vocab):
        if vocab[key]["kind"] == "area" and key in specs:
            warns.append(f"feature: config features.vocab '{key}' is kind: area but "
                         f"docs/features/{key}.md exists — set kind: feature or remove the spec")
    warns.extend(feature_taxonomy_warnings(cfg, vocab))
    return warns


def feature_taxonomy_warnings(cfg, vocab):
    """T-882 — the feature taxonomy the viewer's feature screen draws lives in
    the vocab block itself (`features.taxonomy` {areas, kinds} + each vocab
    entry's `label` · `taxonomy` {kind, area, def, links}), so W4 above
    already checks every ticket's `feature:` value against the taxonomy's
    keys. These lines catch the entries the screen would drop or mis-draw.
    Silent when `features.taxonomy` is absent (a project that has none)."""
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    tax = feat.get("taxonomy")
    if tax is None:
        return []
    pre = "feature: config features.taxonomy"
    if not isinstance(tax, dict):
        return [f"{pre} is not an object"]
    warns, keys = [], {}
    for name in ("areas", "kinds"):
        lst = tax.get(name)
        if not isinstance(lst, list) or not lst:
            warns.append(f"{pre}.{name} is missing or empty")
            keys[name] = set()
            continue
        seen = set()
        for i, it in enumerate(lst):
            k = it.get("key") if isinstance(it, dict) else None
            if not isinstance(k, str) or not FEATURE_KEY_RE.match(k):
                warns.append(f"{pre}.{name}[{i}] has no kebab-case key")
                continue
            if k in seen:
                warns.append(f"{pre}.{name} key '{k}' appears twice")
            seen.add(k)
            if not isinstance(it.get("name"), str) or not it["name"].strip():
                warns.append(f"{pre}.{name} '{k}' has no name")
        keys[name] = seen
    raw = feat.get("vocab") if isinstance(feat.get("vocab"), dict) else {}
    for key in raw:
        ent = raw[key] if isinstance(raw[key], dict) else {}
        t = ent.get("taxonomy")
        where = f"feature: config features.vocab '{key}'"
        if not isinstance(t, dict):
            warns.append(f"{where} has no taxonomy — the viewer's feature screen leaves it out")
            continue
        area, kind = t.get("area"), t.get("kind")
        if not isinstance(area, str):
            warns.append(f"{where} taxonomy area is not a string — the viewer's feature screen leaves it out")
        elif area not in keys["areas"]:
            warns.append(f"{where} taxonomy area '{area}' is not a features.taxonomy.areas key"
                         " — the viewer's feature screen leaves it out")
        if not isinstance(kind, str):
            warns.append(f"{where} taxonomy kind is not a string")
        elif kind not in keys["kinds"]:
            warns.append(f"{where} taxonomy kind '{kind}' is not a features.taxonomy.kinds key")
        if not isinstance(ent.get("label"), str) or not ent["label"].strip():
            warns.append(f"{where} has no label — the feature screen shows the key instead")
        if not isinstance(t.get("def"), str) or not t["def"].strip():
            warns.append(f"{where} taxonomy has no def")
        warns.extend(feature_guide_warnings(where, t.get("guide")))
        links = t.get("links", [])
        if not isinstance(links, list):
            warns.append(f"{where} taxonomy links is not a list")
            continue
        for l in links:
            to = l.get("to") if isinstance(l, dict) else None
            if not isinstance(to, str):
                warns.append(f"{where} taxonomy link to is not a string")
            elif to not in vocab or to == key:
                warns.append(f"{where} taxonomy link to '{to}' names no other vocab key")
    return warns


# T-1049 (T-1055 = A): the surface keys a guide `ux[].at` may name — `<surface>.<part>` or a bare
# `<surface>`. The viewer draws the same four surfaces (`surfaces` in
# packages/viewer/lib/labels-<lang>.mjs); a test keeps the lists equal.
SURFACE_KEYS = {
    "terminal": ("chat", "hook"),
    "statusline": ("stage", "ticket"),
    "viewer": ("activity", "home", "prd", "wiki", "disc"),
    "cli": ("doctor", "wiki", "inbox"),
}
# T-1049 (T-1056 = A): `guide.flow` is mermaid source; its first real line names the diagram type.
MERMAID_DIAGRAM_TYPES = (
    "flowchart", "graph", "sequenceDiagram", "classDiagram", "stateDiagram", "erDiagram", "journey",
    "gantt", "pie", "quadrantChart", "requirementDiagram", "gitGraph", "mindmap", "timeline",
    "sankey", "xychart", "block", "packet", "architecture", "kanban", "C4Context", "C4Container",
    "C4Component", "C4Dynamic", "C4Deployment", "zenuml",
)


def _surface_key_known(at):
    surface, _, part = at.partition(".")
    return surface in SURFACE_KEYS and (part == "" and "." not in at or part in SURFACE_KEYS[surface])


def _mermaid_first_line(src):
    """The first line of mermaid source that is not blank, a `%%` comment or the `---` front matter."""
    in_front = False
    for i, raw in enumerate(src.splitlines()):
        line = raw.strip()
        if not line or line.startswith("%%"):
            continue
        if line == "---" and (in_front or not any(x.strip() for x in src.splitlines()[:i])):
            in_front = not in_front
            continue
        if in_front:
            continue
        return line
    return ""


def feature_guide_warnings(where, guide):
    """T-964 — `taxonomy.guide` = {when, ux, logic, limits, example, flow?} (the viewer's
    feature detail draws it). when · limits: string or list of strings; ux: string or
    list of strings or {text, at?} (T-1049: `at` = a SURFACE_KEYS key the viewer's surface
    map marks); logic: list of {text, ground?} or plain strings (ground = ticket id string
    or list of them); example: string; flow (T-1049): mermaid source string. Warns — never
    raises — on a malformed type, and per feature on an empty when · ux · logic · example
    cell (limits and flow may be empty). An absent guide warns once as a whole."""
    g = f"{where} taxonomy guide"
    if guide is None:
        return [f"{g} is missing — the viewer's feature detail shows the new-feature notice"]
    if not isinstance(guide, dict):
        return [f"{g} is not an object"]

    def strs(v):
        if isinstance(v, str):
            return [v]
        if isinstance(v, list) and all(isinstance(x, str) for x in v):
            return v
        return None

    warns = []
    for cell in ("when", "ux", "limits"):
        v = guide.get(cell)
        if v is None:
            if cell != "limits":
                warns.append(f"{g}.{cell} is empty")
            continue
        if cell == "ux":
            items = [v] if isinstance(v, str) else v if isinstance(v, list) else None
            if items is None:
                warns.append(f"{g}.ux is not a string or a list")
                continue
            filled = False
            for i, it in enumerate(items):
                if isinstance(it, str):
                    filled = filled or bool(it.strip())
                elif isinstance(it, dict):
                    if not isinstance(it.get("text"), str):
                        warns.append(f"{g}.ux[{i}] text is not a string")
                    else:
                        filled = filled or bool(it["text"].strip())
                    at = it.get("at")
                    if at is not None:
                        if not isinstance(at, str):
                            warns.append(f"{g}.ux[{i}] at is not a string")
                        elif not _surface_key_known(at.strip()):
                            warns.append(f"{g}.ux[{i}] at '{at}' names no surface (terminal · statusline · viewer · cli, as <surface>.<part>)")
                else:
                    warns.append(f"{g}.ux[{i}] is not a string or a {{text, at}} object")
            if not filled:
                warns.append(f"{g}.ux is empty")
            continue
        lst = strs(v)
        if lst is None:
            warns.append(f"{g}.{cell} is not a string or a list of strings")
        elif cell != "limits" and not any(x.strip() for x in lst):
            warns.append(f"{g}.{cell} is empty")
    logic = guide.get("logic")
    if logic is None:
        warns.append(f"{g}.logic is empty")
    elif not isinstance(logic, list):
        warns.append(f"{g}.logic is not a list")
    else:
        filled = False
        for i, it in enumerate(logic):
            if isinstance(it, str):
                filled = filled or bool(it.strip())
            elif isinstance(it, dict):
                if not isinstance(it.get("text"), str):
                    warns.append(f"{g}.logic[{i}] text is not a string")
                else:
                    filled = filled or bool(it["text"].strip())
                gl = strs(it["ground"]) if "ground" in it else []
                if gl is None or not all(TICKET_ID_RE.match(x.strip()) for x in gl):
                    warns.append(f"{g}.logic[{i}] ground is not a ticket id string or a list of them")
            else:
                warns.append(f"{g}.logic[{i}] is not a string or a {{text, ground}} object")
        if not filled:
            warns.append(f"{g}.logic is empty")
    ex = guide.get("example")
    if ex is None or (isinstance(ex, str) and not ex.strip()):
        warns.append(f"{g}.example is empty")
    elif not isinstance(ex, str):
        warns.append(f"{g}.example is not a string")
    flow = guide.get("flow")
    if flow is not None:
        if not isinstance(flow, str):
            warns.append(f"{g}.flow is not a string")
        elif flow.strip():
            head = _mermaid_first_line(flow)
            first = head.split()[0] if head else ""
            first = first.split("-beta")[0].split("-v2")[0].split(":")[0]
            if first not in MERMAID_DIAGRAM_TYPES:
                warns.append(f"{g}.flow does not start with a mermaid diagram type (flowchart TD · sequenceDiagram · ...)")
    return warns


def feature_histogram(tickets):
    """value → {"count", "since"} over every ticket row, all statuses and dirs.
    `since` is the earliest version dir carrying the value (backlog and any
    non-version dir do not count; None when only those do)."""
    out = {}
    for t in tickets:
        v = t.get("feature")
        if not isinstance(v, str) or not v.strip():
            continue
        v = v.strip()
        ent = out.setdefault(v, {"count": 0, "since": None})
        ent["count"] += 1
        ver = t.get("version")
        canon = _version_id_canon(ver) if isinstance(ver, str) else None
        if canon is not None and (ent["since"] is None or canon < _version_id_canon(ent["since"])):
            ent["since"] = ver.strip()
    return out


def _read_config_strict(root, verb):
    """The config file as it IS, or exit — a write that starts from `{}` on a
    corrupt file replaces the whole project config with one block (T-581 QA P2)."""
    cfg_path = Path(root) / ".prdt" / "config.json"
    if not cfg_path.exists():
        return cfg_path, {}
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        sys.exit(f"prdt features {verb}: {cfg_path} cannot be read as JSON ({e.__class__.__name__}) "
                 "— refusing to write. Repair the file first, then re-run.")
    if not isinstance(cfg, dict):
        sys.exit(f"prdt features {verb}: {cfg_path} holds a JSON {type(cfg).__name__}, not an object "
                 "— refusing to write over it.")
    return cfg_path, cfg


def features_vocab_seed(root):
    cfg_path, cfg = _read_config_strict(root, "vocab --seed")
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    if feat.get("vocab") is not None:
        n = len(feat["vocab"]) if isinstance(feat["vocab"], dict) else 0
        sys.exit(f"prdt features vocab --seed: .prdt/config.json features.vocab is already present "
                 f"({n} key(s)) — seeding is one-time; edit the block by hand (kind · aliases · parent)")
    rows = [r for r, _, _ in (scan_tickets(root) or [])]
    hist = feature_histogram(rows)
    raw = feat.get("non_features")
    areas = [v.strip() for v in raw if isinstance(v, str) and v.strip()] if isinstance(raw, list) else []
    vocab = {}
    for value in sorted(set(hist) | set(areas)):
        ent = {"kind": "area" if value in areas else "tag"}
        since = hist.get(value, {}).get("since")
        if since:
            ent["since"] = since
        vocab[value] = ent
    feat = {k: v for k, v in feat.items() if k != "non_features"}
    feat["vocab"] = vocab
    cfg["features"] = feat
    state_write(root, cfg_path, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")  # T-908: link-refusing, keeps the file mode
    n_tag = sum(1 for e in vocab.values() if e["kind"] == "tag")
    n_area = len(vocab) - n_tag
    ghosts = sorted(a for a in areas if a not in hist)
    print(f"prdt features vocab --seed: {len(vocab)} key(s) written to .prdt/config.json features.vocab "
          f"— {n_tag} kind: tag from the ticket histogram, {n_area} kind: area from features.non_features "
          f"(key removed). No judgment was made: edit kind · aliases · parent by hand, then "
          f"`prdt features migrate --dry-run`.")
    for g in ghosts:
        print(f"  note: non_features entry '{g}' is carried by no ticket — kept as kind: area, your call")
    bad = sorted(k for k in vocab if not FEATURE_KEY_RE.match(k))
    for b in bad:
        print(f"  note: '{b}' is not kebab-case — doctor will say so until the value is renamed")


def features_vocab_print(vocab):
    if not vocab:
        print("prdt features vocab: .prdt/config.json features.vocab is absent — run `prdt features vocab --seed`")
        return
    w = max(len(k) for k in vocab)
    for key in sorted(vocab):
        e = vocab[key]
        extra = []
        if e["aliases"]:
            extra.append("aliases: " + ", ".join(e["aliases"]))
        if e["parent"]:
            extra.append(f"parent: {e['parent']}")
        print(f"{key.ljust(w)}  {(e['kind'] or '?').ljust(7)}  {(e['since'] or '-').ljust(8)}  {' · '.join(extra)}".rstrip())


def rewrite_feature_line(text, old, new):
    """The frontmatter `feature:` line and nothing else: same quoting, same
    trailing whitespace, body bytes untouched. None when no line moves."""
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 4)
    if end < 0:
        return None
    lines = text[:end].split("\n")
    changed = False
    for i in range(1, len(lines)):
        m = _FEATURE_FM_LINE_RE.match(lines[i])
        if m and m.group(3).strip() == old:
            lines[i] = m.group(1) + m.group(2) + new + m.group(2) + m.group(4)
            changed = True
    return "\n".join(lines) + text[end:] if changed else None


def features_migrate(root, apply):
    _, cfg = _read_config_strict(root, "migrate")
    vocab, problems = read_feature_vocab(cfg)
    if vocab is None:
        sys.exit("prdt features migrate: .prdt/config.json has no features.vocab — run "
                 "`prdt features vocab --seed` first, then edit the block")
    if problems:
        for p in problems:
            print(f"features.vocab {p}", file=sys.stderr)
        sys.exit(f"prdt features migrate: refusing — {len(problems)} problem(s) in features.vocab (above); "
                 "fix the block first")
    aliases = feature_alias_map(vocab)
    plan = []
    for row, p, _ in scan_tickets(root) or []:
        v = row.get("feature")
        if isinstance(v, str) and v.strip() in aliases:
            plan.append((p, v.strip(), aliases[v.strip()]))
    for p, old, new in plan:
        print(f"{p.relative_to(root)} · {old} → {new}")
    if not apply:
        print(f"prdt features migrate: {len(plan)} file(s) would change (dry-run, nothing written)")
        return
    done = 0
    for p, old, new in plan:
        text = p.read_text(encoding="utf-8")
        out = rewrite_feature_line(text, old, new)
        if out is None:
            print(f"  skipped {p.relative_to(root)}: no frontmatter `feature: {old}` line found")
            continue
        state_write(root, p, out)
        note_docs_write(p)
        done += 1
    rebuild_index(root)
    print(f"prdt features migrate: {done} file(s) rewritten (the frontmatter `feature:` line only) · reindexed")


def cmd_features(args):
    root = require_root()
    if args.action == "vocab":
        if args.seed:
            features_vocab_seed(root)
        else:
            cfg = read_json(root / ".prdt" / "config.json")
            vocab, problems = read_feature_vocab(cfg if isinstance(cfg, dict) else {})
            for p in problems:
                print(f"features.vocab {p}")
            features_vocab_print(vocab)
        return
    if args.action == "migrate":
        if args.dry_run == args.apply:
            sys.exit("usage: prdt features migrate --dry-run | --apply")
        features_migrate(root, apply=args.apply)


def feature_seam_warnings(root, tickets):
    """Standard doctor warnings — non-blocking, never a gate.

    `tickets` is the scan_tickets ROW sequence (T-547 §2), not an id-keyed
    mapping's values: T3 measures a span across version dirs, and an id-keyed
    map holds one entry per id, so a duplicated id would hide a real span."""
    tickets = list(tickets)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    feat_cfg = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    raw = feat_cfg.get("non_features")
    non_features = [v.strip() for v in raw if isinstance(v, str) and v.strip()] if isinstance(raw, list) else []
    slug = cfg.get("slug") if isinstance(cfg.get("slug"), str) else None
    # T-674: with a vocab present the recorded non-promotion judgment IS
    # `kind: area`, and the legacy list is retired (reported below).
    vocab, vocab_problems = read_feature_vocab(cfg)
    if vocab is not None:
        non_features = [k for k, e in vocab.items() if e["kind"] == "area"]
        judgment_hint = "record `kind: area` in .prdt/config.json features.vocab"
    else:
        judgment_hint = "record in .prdt/config.json features.non_features"

    sdir = feature_spec_dir(root)
    specs = {p.stem for p in sorted(sdir.glob("*.md"))} if sdir.is_dir() else set()
    carried = ticket_feature_values(tickets)
    spanned = feature_done_version_dirs(tickets)

    warns = []
    # W1 — orphan spec: a file exists that no ticket's value names.
    for name in sorted(specs - carried):
        warns.append(f"feature: docs/features/{name}.md is named by no ticket's "
                     f"feature: value (orphan — renamed value or typo)")
    # W2 — promotion candidate: T3 passes, no spec file, no recorded judgment,
    # and not the project's own slug (a project is never its own feature).
    for value in sorted(spanned):
        n = len(spanned[value])
        if n < FEATURE_T3_MIN_DIRS or value in specs or value in non_features or value == slug:
            continue
        warns.append(f"feature: '{value}' — done tickets span {n} version dirs but "
                     f"docs/features/{value}.md does not exist — promotion candidate: "
                     f"apply the three tests (designer habit), then promote or {judgment_hint}")
    if vocab is not None:
        return warns + feature_vocab_warnings(root, tickets, cfg, vocab, vocab_problems, specs)
    # W3 — the recorded judgment has rotted: it was promoted after all, or the
    # value it names no longer exists on any ticket.
    seen = set()
    for value in non_features:
        if value in seen:
            continue
        seen.add(value)
        why = []
        if value in specs:
            why.append("a spec file exists")
        if value not in carried:
            why.append("no ticket carries it")
        if why:
            warns.append(f"feature: config features.non_features entry '{value}' "
                         f"is stale — {' and '.join(why)}")
    return warns
