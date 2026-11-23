# prdt CLI part `design_tokens` (T-1585): doctor: design-token name check (T-689)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("design_tokens")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── design-token name check (T-689 slice 2, docs/design.md §0.8 / T-659
# Outcome "이름 검사") ────────────────────────────────────────────────────────
# T-659 pulled every value (hex/px/alpha) out of docs/design.md — the doc now
# holds token ROLES and NAMES only, and the token file
# (frontmatter `tokens:`) is the one place a value lives. What can still
# drift silently is the NAME: a doc line can go on citing a token the file no
# longer declares, or one it never declared. This is that check, plus the
# doc's second claim — that `ds_html:` names a file that actually exists —
# per T-659 Outcome's literal rule, reproduced here:
#   "참조 = 백틱 안에서 -- 로 시작하는 첫 낱말 또는 var(--…) · --x-* 는 접두어
#    일치 · 펜스 코드 블록 건너뜀 · (미발행)/(폐기) 가 붙은 줄, 그리고 그 표시가
#    붙은 헤딩 아래 절 전체 건너뜀. 모르는 이름마다 finding(줄 번호 + 이름).
#    ds_html: 경로에 파일이 없으면 finding 하나."
# Entirely silent (not even the ds_html check) when frontmatter has no
# `tokens:` key — without a token file to compare against there is nothing
# to check (T-689 acceptance).
_DESIGN_TOKEN_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
_DESIGN_TOKEN_BACKTICK_RE = re.compile(r"`([^`\n]+)`")
_DESIGN_TOKEN_VAR_RE = re.compile(r"var\((--[a-zA-Z0-9-]+)\)")
_DESIGN_TOKEN_MARK_RE = re.compile(r"\(미발행\)|\(폐기\)")
_DESIGN_TOKEN_WORD_SPLIT_RE = re.compile(r"[\s,/]")
# A token cited immediately after a DIFFERENT source file's name (only a
# Korean possessive particle between the two backtick spans) is a fact ABOUT
# that file, not a claim against the tokens: file — real case (T-659 Outcome
# "글꼴" F5, docs/design.md §4.1): "`md-recipes.css` 의 `--font-sans`(시스템
# 스택)는 읽는 곳이 없는 잔재다" names a token that genuinely lives in a
# sibling CSS file, on purpose; flagging it would be a false positive, not a
# caught drift. Narrow on purpose — only fires when a DIFFERENT file's name
# (not the tokens: file's own basename) sits directly before the token.
_DESIGN_TOKEN_FOREIGN_FILE_RE = re.compile(r"\.(?:css|ts|tsx|mjs|jsx|json)$")
_DESIGN_TOKEN_PARTICLE_RE = re.compile(r"^\s*의\s*$")
_DESIGN_TOKEN_DECL_RE = re.compile(r"(--[a-zA-Z0-9-]+)\s*:")


def _design_token_mark_skip_lines(lines):
    """Line numbers to drop: a line carrying `(미발행)`/`(폐기)` itself, or
    sitting under a heading that carries the mark — the whole section, up to
    (not including) the next heading at the same or a shallower level that
    does not carry it."""
    skip = set()
    current_level = None
    for ln, line in lines:
        m = _DESIGN_TOKEN_HEADING_RE.match(line)
        if m:
            level = len(m.group(1))
            if current_level is not None and level <= current_level:
                current_level = None
            if _DESIGN_TOKEN_MARK_RE.search(line) and current_level is None:
                current_level = level
        if current_level is not None or _DESIGN_TOKEN_MARK_RE.search(line):
            skip.add(ln)
    return skip


def _design_token_refs(text, tokens_basename):
    """[(line_no, name)] — every token name `docs/design.md` cites, by the
    rule above. `tokens_basename` is the tokens: file's own basename, the one
    filename a preceding backtick span is never treated as "foreign" for."""
    lines = _md_structural_lines(text)
    skip = _design_token_mark_skip_lines(lines)
    refs = []
    for ln, line in lines:
        if ln in skip:
            continue
        spans = list(_DESIGN_TOKEN_BACKTICK_RE.finditer(line))
        for idx, sp in enumerate(spans):
            content = sp.group(1)
            if not content.startswith("--"):
                continue
            if idx > 0:
                prev = spans[idx - 1]
                between = line[prev.end():sp.start()]
                if (_DESIGN_TOKEN_PARTICLE_RE.match(between)
                        and _DESIGN_TOKEN_FOREIGN_FILE_RE.search(prev.group(1))
                        and Path(prev.group(1)).name != tokens_basename):
                    continue
            refs.append((ln, _DESIGN_TOKEN_WORD_SPLIT_RE.split(content, 1)[0]))
        for m in _DESIGN_TOKEN_VAR_RE.finditer(line):
            refs.append((ln, m.group(1)))
    return refs


def _design_declared_token_names(text):
    """Every custom-property name the token file declares (`--name:` — the
    left side of a declaration), comments stripped first — same parsing
    convention as the generator (T-659 Outcome, "파싱: 주석 제거…")."""
    stripped = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return set(_DESIGN_TOKEN_DECL_RE.findall(stripped))


def _design_token_known(name, declared):
    """`--x-*` matches by prefix (T-659 Outcome rule) — `*` can sit anywhere
    in the name (`--persona-*-subtle`, not only a trailing `--persona-*`), so
    it is resolved as a wildcard segment against every declared name."""
    if "*" not in name:
        return name in declared
    pattern = re.compile("^" + re.escape(name).replace(r"\*", "[a-zA-Z0-9-]*") + "$")
    return any(pattern.match(d) for d in declared)


def design_token_name_warnings(root):
    """T-689 slice 2 — docs/design.md §0.8's name check: every token name the
    doc cites must exist in the file its own frontmatter `tokens:` names, and
    the file its `ds_html:` names must exist on disk. Silent entirely
    (both halves) when `tokens:` is absent."""
    root = Path(root)
    design_path = docs_path(root, "design.md")
    if not design_path.is_file():
        return []
    fm, _ = parse_frontmatter(design_path)
    tokens_rel = fm.get("tokens")
    if not tokens_rel:
        return []
    tokens_rel = re.split(r"\s+#", tokens_rel, maxsplit=1)[0].strip()
    try:
        text = design_path.read_text(encoding="utf-8")
    except OSError:
        return []
    warns = []
    tokens_path = root / tokens_rel
    if tokens_path.is_file():
        try:
            tokens_text = tokens_path.read_text(encoding="utf-8")
        except OSError:
            tokens_text = ""
        declared = _design_declared_token_names(tokens_text)
        for ln, name in _design_token_refs(text, Path(tokens_rel).name):
            if not _design_token_known(name, declared):
                warns.append(f"design.md:{ln}: unknown design token {name} (not in {tokens_rel})")
    else:
        warns.append(f"design.md: tokens file not found: {tokens_rel}")
    ds_html_rel = fm.get("ds_html")
    if ds_html_rel:
        ds_html_rel = re.split(r"\s+#", ds_html_rel, maxsplit=1)[0].strip()
        if not (root / ds_html_rel).is_file():
            warns.append(f"design.md: ds_html file not found: {ds_html_rel}")
    return warns
