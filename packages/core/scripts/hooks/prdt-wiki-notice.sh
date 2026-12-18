#!/usr/bin/env bash
# prdt — wiki title notice (T-1769). Registered (hook-manifest.json) on SubagentStart (matcher `^prdt-`) and
# PreToolUse (matcher `Edit|Write|MultiEdit|NotebookEdit|Bash`); exercised by test/scripts/wiki-notice-hook.test.ts.
#
# WHY (user 「2-a」, 2026-12-16; design docs/productune/artifacts/v1.19/wiki-title-notice-design.md): the wiki
# stays on-demand, but some facts are hard to find unless named at the moment of work. Precision over recall:
# an irrelevant title teaches agents to ignore the line, so only the trigger table picks addresses.
#
# RULE: the trigger table `docs/_shared/wiki-notice.md` (old layout: docs/wiki-notice.md; reader =
# scripts/hooks/shared/wiki_notice.py) maps a moment's inputs to wiki chunk addresses. A `prdt-*` session gets
# one additionalContext line `[prdt wiki] May bear on this work; Read one only if it does: <addresses>` naming
# ≤3 addresses not yet shown this session:
#   SubagentStart (every persona but prdt-po): the `[ctx]` of this worker's pending Agent call in the parent
#     transcript — `change_meta.files` (path rows), the ticket's frontmatter `feature:` (`[ctx].ticket`,
#     feature rows), `slug` (slug rows). Two pending calls of one persona: only addresses both would get.
#   PreToolUse Edit|Write|MultiEdit|NotebookEdit: the written path (path rows) and written text (text rows).
#   PreToolUse Bash: the command and cwd (cmd rows).
# The PO's moments (ticket write · stage change) ride prdt-prior-tickets.sh (`prdt tickets prior --hook`) and
# prdt-user-prompt.sh's `[prdt state]` turn, with the same reader. Shown addresses are recorded per session in
# $PRDT_HOME/run/wiki-notice/<a-agent_id | s-session_id> (tooling-owned run/), never repeated; a later match
# names the next unseen ones. No match → 0 bytes. Never a deny.
#
# LATENCY: fires on every write-tool and Bash call of every prdt session. Bash builtins first, no exec: not a
# prdt-* session → exit; no table in the project → exit; a Bash call whose payload holds no cmd row's longest
# literal, or a write whose path and text no path / text row can match (the prefilter below) → exit. Only then
# python3.
#
# Fails OPEN everywhere (python3 missing, unreadable table, no transcript, unwritable record): silence, no record.

set +e
LC_ALL=C
EV=$(</dev/stdin)   # one bulk read: `read -d ''` takes a pipe one byte per call (+15 ms on a 50 KB Write)
[ -n "$EV" ] || exit 0

# Leftmost occurrence: the real top-level keys precede tool_input in the payload; python re-reads them.
case "$EV" in *'"agent_type"'*) ;; *) exit 0 ;; esac
wn_at=${EV#*'"agent_type":'}; wn_at=${wn_at#' '}; wn_at=${wn_at#'"'}; wn_at=${wn_at%%'"'*}
case "$wn_at" in prdt-*) ;; *) exit 0 ;; esac
case "$EV" in
  *'"hook_event_name":"SubagentStart"'*|*'"hook_event_name": "SubagentStart"'*)
    [ "$wn_at" = prdt-po ] && exit 0 ;;
esac
wn_cwd=""
case "$EV" in *'"cwd"'*) wn_cwd=${EV#*'"cwd":'}; wn_cwd=${wn_cwd#' '}; wn_cwd=${wn_cwd#'"'}; wn_cwd=${wn_cwd%%'"'*} ;; esac
# the project root: the OUTERMOST dir holding .prdt/po-state.json above the event cwd (else CLAUDE_PROJECT_DIR)
wn_root=""
for d in "$wn_cwd" "$CLAUDE_PROJECT_DIR"; do
  case "$d" in /*) ;; *) continue ;; esac
  while [ -n "$d" ] && [ "$d" != / ]; do
    [ -f "$d/.prdt/po-state.json" ] && wn_root=$d
    d=${d%/*}
  done
  [ -n "$wn_root" ] && break
done
[ -n "$wn_root" ] || exit 0
if [ -d "$wn_root/docs/_shared" ]; then wn_tbl="$wn_root/docs/_shared/wiki-notice.md"; else wn_tbl="$wn_root/docs/wiki-notice.md"; fi
[ -f "$wn_tbl" ] && [ -r "$wn_tbl" ] || exit 0

# Prefilter: python starts only when some table row could match. Each test below is looser than the reader's
# (never misses a match it would make); a doubt — a trigger or path with a character it cannot judge — starts python.
#   Bash: a cmd trigger's longest literal (split on `*`) is in the payload (case-insensitive).
#   Write tools: the written absolute path fits a path trigger read with `**/` · `**` → `*` under a leading `*`
#   (bash `*` crosses `/`, case-insensitive), or a text trigger is in the payload as written.
wn_mode=""
case "$EV" in
  *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*) wn_mode=cmd ;;
  *'"tool_name":"Edit"'*|*'"tool_name": "Edit"'*|*'"tool_name":"Write"'*|*'"tool_name": "Write"'*|\
  *'"tool_name":"MultiEdit"'*|*'"tool_name": "MultiEdit"'*|*'"tool_name":"NotebookEdit"'*|*'"tool_name": "NotebookEdit"'*)
    wn_mode=write
    wn_p=""
    for k in file_path notebook_path; do
      case "$EV" in
        *"\"$k\":\""*) wn_p=${EV#*"\"$k\":\""} ;;
        *"\"$k\": \""*) wn_p=${EV#*"\"$k\": \""} ;;
        *) continue ;;
      esac
      wn_p=${wn_p%%'"'*}; break
    done
    # relative, escaped or dotted paths: the reader resolves those
    case "$wn_p" in /*) ;; *) wn_mode="" ;; esac
    case "$wn_p" in *'\'*|*'/./'*|*'/../'*|*'//'*|*/.|*/..) wn_mode="" ;; esac ;;
esac
if [ -n "$wn_mode" ]; then
  wn_hit="" wn_ds='**/' wn_dd='**' wn_st='*'   # bash 3.2 misreads a quoted literal in ${x//pat/rep}; variables it reads right
  while IFS= read -r ln; do
    case "$ln" in '|'*) ;; *) continue ;; esac
    ln=${ln//'\|'/$'\x01'}; ln=${ln#'|'}
    kind=${ln%%'|'*}; kind=${kind//' '/}
    t=${ln#*'|'}; t=${t%%'|'*}
    shopt -s nocasematch
    case "$wn_mode:$kind" in
      cmd:cmd|write:path|write:text) ;;
      *) shopt -u nocasematch; continue ;;
    esac
    shopt -u nocasematch
    while :; do   # each `\|`-joined trigger (no here-string: bash 3.2 writes a temp file for one)
      a=${t%%$'\x01'*}
      a=${a#"${a%%[!\` ]*}"}; a=${a%"${a##*[!\` ]}"}
      if [ -n "$a" ]; then
        case "$kind" in
          [Cc][Mm][Dd])
            best="" r=$a
            while :; do
              l=${r%%'*'*}; l=${l# }; l=${l% }
              [ ${#l} -gt ${#best} ] && best=$l
              [ "$r" = "${r#*'*'}" ] && break
              r=${r#*'*'}
            done
            shopt -s nocasematch
            [ -n "$best" ] && [[ $EV == *"$best"* ]] && wn_hit=1
            shopt -u nocasematch ;;
          [Pp][Aa][Tt][Hh])
            case "$a" in *[\[\]\\\(\)\|\!\+\@]*) wn_hit=1 ;; esac
            pat=${a//"$wn_ds"/$wn_st}; pat=${pat//"$wn_dd"/$wn_st}
            shopt -s nocasematch
            [[ $wn_p == *$pat ]] && wn_hit=1
            shopt -u nocasematch ;;
          *)
            case "$a" in *[!\ a-zA-Z0-9_.,:=/@#%+-]*) wn_hit=1 ;; esac
            [[ $EV == *"$a"* ]] && wn_hit=1 ;;
        esac
        [ -n "$wn_hit" ] && break 2
      fi
      [ "$t" = "${t#*$'\x01'}" ] && break
      t=${t#*$'\x01'}
    done
  done < "$wn_tbl"
  [ -n "$wn_hit" ] || exit 0
fi
command -v python3 >/dev/null 2>&1 || exit 0

PRDT_WN_ROOT="$wn_root" PRDT_EVENT_JSON="$EV" python3 -I - <<'PYEOF'
import glob, json, os, re, sys

try:
    ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
except Exception:
    sys.exit(0)
if not isinstance(ev, dict) or not str(ev.get("agent_type") or "").startswith("prdt-"):
    sys.exit(0)


# ---- shared wiki_notice.py (generated from scripts/hooks/shared/wiki_notice.py: edit there, then run splice.py) ----
import fnmatch, json, os, re

# T-1769: the wiki title notice. The trigger table `docs/_shared/wiki-notice.md` (old layout: docs/wiki-notice.md)
# names, per row, a kind · trigger(s) · where (cmd rows) · wiki chunk addresses · record. A moment's inputs (file
# paths, ticket feature, stage, slug, written text, a Bash command) select rows; the line names ≤3 of their
# addresses not yet shown this session. Every reader here fails open: an unreadable table is no rows.
WN_KINDS = ("path", "feature", "stage", "slug", "text", "cmd")
WN_MAX = 3
WN_HEAD = "[prdt wiki] May bear on this work; Read one only if it does: "
WN_MACHINE = "machine:"
WN_ADDR_RE = re.compile(r"^(?:machine:)?[a-z]+--[^\s/{},`|]+(?:/[^\s/{},`|]+)?$")
WN_STOP = {"packages", "package", "src", "lib", "docs", "md", "ts", "tsx", "js", "mjs", "py", "sh", "json", "the"}


def wn_root(*starts):
    """The project root: the OUTERMOST dir holding .prdt/po-state.json above the first start that has one."""
    for d in starts:
        if not (isinstance(d, str) and d.startswith("/")):
            continue
        root, d = None, os.path.normpath(d)
        while d and d != "/":
            if os.path.isfile(os.path.join(d, ".prdt", "po-state.json")):
                root = d
            d = os.path.dirname(d)
        if root:
            return root
    return None


def wn_table_path(root):
    shared = os.path.join(root, "docs", "_shared")
    return os.path.join(shared, "wiki-notice.md") if os.path.isdir(shared) else os.path.join(root, "docs", "wiki-notice.md")


def wn_wiki_label(root):
    return "docs/_shared/wiki/" if os.path.isdir(os.path.join(root, "docs", "_shared")) else "docs/wiki/"


def _wn_cells(line):
    cells, cur, i, s = [], [], 0, line.strip()
    if s.startswith("|"):
        s = s[1:]
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s) and s[i + 1] == "|":
            cur.append("|"); i += 2; continue
        if s[i] == "|":
            cells.append("".join(cur).strip()); cur = []; i += 1; continue
        cur.append(s[i]); i += 1
    if "".join(cur).strip():
        cells.append("".join(cur).strip())
    return cells


def _wn_unquote(t):
    t = t.strip()
    return t[1:-1] if len(t) >= 2 and t[0] == "`" and t[-1] == "`" else t


def _wn_triggers(cell):
    """A trigger cell → triggers: split on `|` (written `\\|`), each piece's backtick taken off either side, so
    one span `a\\|b` and two spans `a` \\| `b` read alike."""
    out = []
    for t in cell.split("|"):
        t = t.strip()
        t = t[1:] if t.startswith("`") else t
        t = (t[:-1] if t.endswith("`") else t).strip()
        if t:
            out.append(t)
    return out


def wn_addresses(cell):
    """An address cell → addresses: backticked or bare items split on `,` and spaces outside braces;
    `prefix/{a,b}` expands to `prefix/a`, `prefix/b`."""
    out, items, depth, cur = [], [], 0, []
    for ch in cell.replace("`", " "):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        if depth <= 0 and (ch == "," or ch.isspace()):
            if cur:
                items.append("".join(cur)); cur = []
            continue
        cur.append(ch)
    if cur:
        items.append("".join(cur))
    for it in items:
        m = re.fullmatch(r"(.*)\{([^{}]*)\}(.*)", it)
        out += [m.group(1) + x.strip() + m.group(3) for x in m.group(2).split(",") if x.strip()] if m else [it]
    return out


def wn_rows(root, problems=None):
    """The table's rows [{kind, triggers[], where, addrs[], record, line}]; [] when the file is missing or
    unreadable. `problems` (a list) collects a line per malformed row (prdt wiki lint)."""
    try:
        with open(wn_table_path(root), encoding="utf-8") as f:
            lines = f.read().split("\n")
    except Exception:
        return []
    rows = []
    for n, ln in enumerate(lines, 1):
        if not ln.lstrip().startswith("|"):
            continue
        c = _wn_cells(ln)
        if not c or c[0].lower() == "kind" or set("".join(c)) <= set("-: "):
            continue
        if len(c) < 5:
            if problems is not None:
                problems.append("line %d: %d cells, want kind | trigger | where | addresses | record" % (n, len(c)))
            continue
        kind = c[0].lower()
        trig = _wn_triggers(c[1])
        addrs = wn_addresses(c[3])
        bad = [a for a in addrs if not WN_ADDR_RE.match(a)]
        if problems is not None:
            if kind not in WN_KINDS:
                problems.append("line %d: kind %r is not one of %s" % (n, kind, " · ".join(WN_KINDS)))
            if not trig or not addrs:
                problems.append("line %d: a row needs a trigger and an address" % n)
            problems += ["line %d: trigger %r keeps a backtick" % (n, t) for t in trig if "`" in t]
            if not c[4].strip(" -"):
                problems.append("line %d: no record (the rule # or case id this row comes from)" % n)
            problems += ["line %d: %r is not a wiki chunk address" % (n, a) for a in bad]
        if kind in WN_KINDS and trig and addrs and not bad:
            rows.append({"kind": kind, "triggers": trig, "where": _wn_unquote(c[2]).strip(" -"),
                         "addrs": addrs, "record": c[4], "line": n})
    return rows


class _WnGlob:
    """A compiled path glob. fullmatch runs the tokens as a set of states over the string, one pass, no
    backtracking: time is len(tokens) × len(string) whatever the `**/` count."""

    def __init__(self, toks):
        self.toks = toks

    def _close(self, states):
        out, stack = set(), list(states)
        while stack:
            i = stack.pop()
            if i in out:
                continue
            out.add(i)
            if i < len(self.toks) and self.toks[i][0] in ("star", "any", "dirs"):
                stack.append(i + 1)   # each may match nothing
        return out

    def fullmatch(self, s):
        n, cur = len(self.toks), self._close({0})
        for ch in s.lower():
            nxt = set()
            for i in cur:
                if i == n:
                    continue
                k, v = self.toks[i]
                if k == "lit":
                    if ch == v:
                        nxt.add(i + 1)
                elif k == "one":
                    if ch != "/":
                        nxt.add(i + 1)
                elif k == "star":
                    if ch != "/":
                        nxt.add(i)
                elif k == "any":
                    nxt.add(i)
                else:   # dirs = (?:.*/)? : stay inside, or leave right after a `/`
                    nxt.add(i)
                    if ch == "/":
                        nxt.add(i + 1)
            if not nxt:
                return False
            cur = self._close(nxt)
        return n in cur


_WN_GLOBS = {}


def wn_glob_re(g):
    """Case-insensitive path glob (an object with .fullmatch(s) → bool): `**/` = any leading dirs (or none),
    `**` = anything, `*` = within a segment, `?` = one char but `/`."""
    if g in _WN_GLOBS:
        return _WN_GLOBS[g]
    toks, i = [], 0
    while i < len(g):
        if g.startswith("**/", i):
            if not (toks and toks[-1][0] == "dirs"):   # `**/**/` = `**/`
                toks.append(("dirs", None))
            i += 3
        elif g.startswith("**", i):
            toks.append(("any", None)); i += 2
        elif g[i] == "*":
            toks.append(("star", None)); i += 1
        elif g[i] == "?":
            toks.append(("one", None)); i += 1
        else:
            toks.append(("lit", g[i].lower())); i += 1
    _WN_GLOBS[g] = _WnGlob(toks)
    return _WN_GLOBS[g]


WN_RUNNERS = ("npx", "bunx", "pnpx")
WN_SHELL_KW = ("do", "then", "else", "elif", "if", "while", "until", "!", "{", "time")   # a compound's keywords: a simple command follows


def wn_cmd_forms(cmd):
    """The spellings a cmd trigger is matched against, one set per simple command (the command line split on
    `;` `&` `|` `(` `)` newline and backtick outside quotes): the command as written (a leading shell keyword —
    `do` · `then` · `else` · `if` · `while` · `!` · `{` · `time` — dropped, so a loop body counts), without its leading
    VAR=value words, and without a runner (npx · bunx · pnpx and its flags · pnpm / yarn [exec · dlx · run] ·
    npm run · exec · x), so `playwright*` matches `cd gui && npx playwright test`, never `git log --grep playwright`."""
    parts, cur, q, i = [], [], None, 0
    while i < len(cmd):
        ch = cmd[i]
        if q:
            if ch == "\\" and q == '"' and i + 1 < len(cmd):
                cur.append(cmd[i:i + 2]); i += 2; continue
            if ch == q:
                q = None
        elif ch in "'\"":
            q = ch
        elif ch == "\\" and i + 1 < len(cmd):
            cur.append(cmd[i:i + 2]); i += 2; continue
        elif ch in ";&|()\n`":
            parts.append("".join(cur)); cur = []; i += 1; continue
        cur.append(ch); i += 1
    parts.append("".join(cur))
    out = []
    for p in parts:
        w = p.split()
        while w and w[0] in WN_SHELL_KW:   # `do claude -p …` of a loop · `then …` · `! cmd` · `{ cmd`: the command after the keyword
            w = w[1:]
        if not w:
            continue
        forms = [" ".join(w)]
        while w and re.match(r"[A-Za-z_][A-Za-z0-9_]*=", w[0]):
            w = w[1:]
        forms.append(" ".join(w))
        if w and w[0] in WN_RUNNERS:
            w = w[1:]
            while w and w[0].startswith("-"):
                w = w[1:]
        elif w and w[0] in ("pnpm", "yarn"):
            w = w[2:] if len(w) > 1 and w[1] in ("exec", "dlx", "run") else w[1:]
        elif len(w) > 1 and w[0] == "npm" and w[1] in ("run", "run-script", "exec", "x"):
            w = w[2:]
        while w and w[0] == "--":
            w = w[1:]
        forms.append(" ".join(w))
        out.append([f.lower() for f in dict.fromkeys(forms) if f])
    return out


def wn_rel_paths(root, p, cwd=None):
    """The repo-relative spellings of path `p`: relative to the project root, and to every git checkout
    (a dir holding `.git`) between the root and the file — `code/x` · `tracks/T-1/x` also read as `x`."""
    if not isinstance(p, str) or not p:
        return []
    if not p.startswith("/"):
        p = os.path.join(cwd, p) if isinstance(cwd, str) and cwd.startswith("/") and not os.path.exists(os.path.join(root, p)) else os.path.join(root, p)
    trail = "/" if p.endswith("/") else ""
    p = os.path.normpath(p)
    out, d = [], p
    while True:
        d = os.path.dirname(d)
        if os.path.exists(os.path.join(d, ".git")) or d == root:
            out.append(os.path.relpath(p, d) + trail)
        if d == root or d in ("/", ""):
            break
    if not p.startswith(root + "/") and not out:
        out.append(p.lstrip("/") + trail)
    return list(dict.fromkeys(x for x in out if not x.startswith("..")))


def _wn_tokens(s):
    toks = set()
    for t in re.findall(r"[a-z0-9]+", (s or "").lower()):
        if len(t) < 3 or t in WN_STOP or re.fullmatch(r"v?\d+", t):
            continue
        toks.add(t[:-1] if len(t) > 3 and t.endswith("s") else t)
    return toks


def wn_title(root, addr):
    """A chunk's frontmatter `title`, '' when unreadable."""
    p = wn_addr_file(root, addr)
    try:
        with open(p, encoding="utf-8") as f:
            head = f.read(2048)
    except Exception:
        return ""
    m = re.search(r"^title:\s*(.+)$", head, re.M)
    return m.group(1).strip() if m else ""


def wn_addr_file(root, addr):
    if addr.startswith(WN_MACHINE):
        home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
        return os.path.join(home, "wiki", addr[len(WN_MACHINE):] + ".md")
    return os.path.join(root, wn_wiki_label(root), addr + ".md")


def wn_select(root, rows, paths=(), features=(), stages=(), slug=None, text=None, cmd=None, cwd=None):
    """Ranked addresses (no cap, no session filter): rows the inputs match, a slug row (the ticket's own name)
    before any other row, longer trigger first, then the title-word score of each address against the inputs, then table order. Never an address outside `rows`."""
    rels = [r for p in paths for r in wn_rel_paths(root, p, cwd)]
    feats = [f.lower() for f in features if isinstance(f, str) and f]
    stg = [s.lower() for s in stages if isinstance(s, str) and s]
    words = _wn_tokens(" ".join(rels) + " " + (cmd or "") + " " + (slug or ""))
    testy = any(re.search(r"(^|[/._-])(test|tests|spec|e2e)([/._-]|$)", r, re.I) for r in rels)
    cwd_rels = wn_rel_paths(root, cwd + "/") if isinstance(cwd, str) and cwd.startswith("/") else []
    cforms = [f for fs in wn_cmd_forms(cmd) for f in fs] if isinstance(cmd, str) else []
    # a text row reads what is written INTO the project: words in a scratch script outside it (a list of the words
    # themselves) are not a violation (T-1850); no path given = unknown, read as inside
    in_project = not paths or any(isinstance(p, str) and (not p.startswith("/") or p == root or p.startswith(root + "/")) for p in paths)
    cands = []
    for order, row in enumerate(rows):
        k, best = row["kind"], -1
        for t in row["triggers"]:
            hit = False
            if k == "path":
                hit = any(wn_glob_re(t).fullmatch(r) for r in rels)
            elif k == "feature":
                hit = any(fnmatch.fnmatchcase(f, t.lower()) for f in feats)
            elif k == "stage":
                hit = any(fnmatch.fnmatchcase(s, t.lower()) for s in stg)
            elif k == "slug" and isinstance(slug, str):
                hit = fnmatch.fnmatchcase(slug.lower(), t.lower()) if any(c in t for c in "*?[") else t.lower() in slug.lower()
            elif k == "text" and isinstance(text, str):
                hit = in_project and t in text
            elif k == "cmd" and isinstance(cmd, str):
                hit = any(fnmatch.fnmatchcase(f, t.lower()) for f in cforms)
                w = row["where"].strip("*/").lower()
                if hit and w:
                    hit = any(fnmatch.fnmatchcase(c.rstrip("/").lower(), row["where"].lower()) or c.lower().startswith(w + "/")
                              for c in cwd_rels) or w in cmd.lower()
            if hit:
                best = max(best, len(t))
        if best < 0:
            continue
        for a in row["addrs"]:
            toks = _wn_tokens(a.split(":")[-1].replace("/", " ") + " " + wn_title(root, a))
            score = sum(1 for w in words if w in toks or (len(w) >= 4 and any(w in t for t in toks)))
            score += 1 if testy and toks & {"test", "vitest", "spec"} else 0
            cands.append((0 if k == "slug" else 1, -best, -score, order, a))
    return list(dict.fromkeys(a for *_, a in sorted(cands)))


def wn_line(root, addrs):
    """`[prdt wiki] …: <root>/docs/_shared/wiki/{a,b}.md <machine home>/wiki/m.md` — absolute paths (Read takes no
    relative or `~` path, and a worker's cwd may be a track worktree): project chunks under one brace (chunks of
    one page: `<root>/docs/_shared/wiki/<page>/{a,b}.md`), machine ones each as its own path; '' for no address."""
    proj = [a for a in addrs if not a.startswith(WN_MACHINE)]
    mach = [a for a in addrs if a.startswith(WN_MACHINE)]
    parts = []
    if proj:
        lab = os.path.join(root, wn_wiki_label(root))
        page = proj[0].split("/")[0] + "/" if "/" in proj[0] else ""
        if len(proj) > 1 and page and all(a.startswith(page) for a in proj):   # one page: its dir joins the prefix
            lab, proj = lab + page, [a[len(page):] for a in proj]
        parts.append(lab + (proj[0] if len(proj) == 1 else "{" + ",".join(proj) + "}") + ".md")
    parts += [wn_addr_file(root, m) for m in mach]
    return WN_HEAD + " ".join(parts) if parts else ""


def wn_session_key(ev):
    """`a-<agent_id>` for an Agent-spawned session, else `s-<session_id>`; None when neither is a safe id."""
    aid, sid = ev.get("agent_id"), ev.get("session_id")
    if "agent_id" in ev:
        return "a-" + aid if isinstance(aid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", aid) else None
    return "s-" + sid if isinstance(sid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", sid) else None


def wn_record_path(key):
    home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
    return os.path.join(home, "run", "wiki-notice", key)


def wn_shown(key):
    try:
        with open(wn_record_path(key), encoding="utf-8") as f:
            return set(x for x in f.read().split("\n") if x)
    except Exception:
        return set()


def wn_notice(root, key, ranked):
    """The line for ≤3 ranked addresses not yet in the session record, appending them to it first; '' when
    none is new or the record cannot be written (never shown without being recorded)."""
    if not key:
        return ""
    new = [a for a in ranked if a not in wn_shown(key)][:WN_MAX]
    if not new:
        return ""
    rec = wn_record_path(key)
    mdir = os.path.dirname(rec)
    try:
        if os.path.islink(mdir) or os.path.islink(os.path.dirname(mdir)):
            return ""
        os.makedirs(mdir, exist_ok=True)
        fresh = not os.path.exists(rec)
        fd = os.open(rec, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, ("\n".join(new) + "\n").encode("utf-8"))
        finally:
            os.close(fd)
        if fresh:   # prune records older than 14 days (one small file per session)
            import time
            cut = time.time() - 14 * 86400
            for n in os.listdir(mdir):
                q = os.path.join(mdir, n)
                if os.path.getmtime(q) < cut:
                    os.unlink(q)
    except Exception:
        return ""
    return wn_line(root, new)


def wn_lint(root):
    """`prdt wiki lint` lines for the table: malformed rows, and addresses that resolve to no chunk."""
    if not os.path.isfile(wn_table_path(root)):
        return []
    probs = []
    rows = wn_rows(root, probs)
    rel = os.path.relpath(wn_table_path(root), root)
    out = ["wiki-notice: %s %s" % (rel, p) for p in probs]
    for row in rows:
        out += ["wiki-notice: %s line %d: address %s does not resolve (%s)" % (rel, row["line"], a,
                wn_addr_file(root, a) if a.startswith(WN_MACHINE) else os.path.relpath(wn_addr_file(root, a), root))
                for a in row["addrs"] if not os.path.isfile(wn_addr_file(root, a))]
    return out
# ---- end shared wiki_notice.py ----


# ---- shared ctx_reader.py (generated from scripts/hooks/shared/ctx_reader.py: edit there, then run splice.py) ----
import json, os


def agent_transcript(tp, aid, sid):
    """This subagent's own transcript: `tp` when it is already `agent-<aid>.jsonl`, else
    `<dir of tp>/<sid>/subagents/agent-<aid>.jsonl`; None on a missing or `/`-bearing id."""
    if not (isinstance(aid, str) and aid and "/" not in aid and isinstance(tp, str) and tp):
        return None
    if os.path.basename(tp) == f"agent-{aid}.jsonl":
        return tp
    if isinstance(sid, str) and sid and "/" not in sid:
        return os.path.join(os.path.dirname(tp), sid, "subagents", f"agent-{aid}.jsonl")
    return None


def record_text(rec, require_user=True):
    """A transcript record's prompt text (a string content, or the first text block of a list), or None.
    require_user: only a `type: user` record counts (tool-notes passes False: it reads any first record)."""
    if not isinstance(rec, dict) or (require_user and rec.get("type") != "user"):
        return None
    content = (rec.get("message") or {}).get("content") if isinstance(rec.get("message"), dict) else None
    if isinstance(content, list):
        texts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        content = texts[0] if texts else None
    return content if isinstance(content, str) else None


def first_prompt(path, require_user=True):
    """The first record of the transcript at `path`, as record_text reads it; None when unreadable."""
    try:
        with open(path, encoding="utf-8") as f:
            rec = json.loads(f.readline())
    except Exception:
        return None
    return record_text(rec, require_user)


def ctx_line(prompt, loose=False):
    """(found_ctx, ctx-dict) from a dispatch prompt's `[ctx]` line: (False, None) unreadable, (True, {}) no line.
    Strict (default, T-789 parity): the first line starting `[ctx] {`, the rest of it one JSON object.
    loose (playbook-notice): the first line starting `[ctx]` holding a `{`, raw_decode from that `{` — a request
    may carry prose after the JSON on the same line (C-048 · C-057)."""
    if not isinstance(prompt, str):
        return False, None
    for line in prompt.split("\n"):
        if (line.startswith("[ctx]") and "{" in line) if loose else line.startswith("[ctx] {"):
            try:
                if loose:
                    obj, _ = json.JSONDecoder().raw_decode(line, line.index("{"))
                else:
                    obj = json.loads(line[len("[ctx] "):])
            except Exception:
                return False, None
            return (True, obj) if isinstance(obj, dict) else (False, None)
    return True, {}  # a prompt with no [ctx]: known, and no worktree
# ---- end shared ctx_reader.py ----


WRITES = ("Edit", "Write", "MultiEdit", "NotebookEdit")
TAIL = 8 * 1024 * 1024


def pending_prompts(tp, atype):
    """Prompts of the Agent calls of `atype` in the parent transcript `tp` that have no tool_result yet
    (the call this SubagentStart belongs to is one of them; T-682 slice 3 measured it is on disk by now)."""
    calls, done = {}, set()
    try:
        with open(tp, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - TAIL))
            data = f.read().decode("utf-8", "replace").split("\n")
    except Exception:
        return []
    if size > TAIL:
        data = data[1:]
    for raw in data:
        if '"tool_use"' not in raw and '"tool_result"' not in raw:
            continue
        try:
            rec = json.loads(raw)
        except Exception:
            continue
        content = (rec.get("message") or {}).get("content") if isinstance(rec, dict) and isinstance(rec.get("message"), dict) else None
        if not isinstance(content, list):
            continue
        for b in content:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use" and b.get("name") in ("Agent", "Task"):
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                if inp.get("subagent_type") == atype and isinstance(inp.get("prompt"), str):
                    calls[b.get("id")] = inp["prompt"]
            elif b.get("type") == "tool_result":
                done.add(b.get("tool_use_id"))
    return [p for i, p in calls.items() if i not in done]


def ticket_features(root, ctx):
    """The `feature:` values of the ticket `[ctx].ticket` names (else the first T-id in `dispatch_id`)."""
    tid = ctx.get("ticket")
    if not (isinstance(tid, str) and re.fullmatch(r"[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+", tid)):
        m = re.search(r"(?<![A-Za-z0-9])T-?(\d{1,5})(?![0-9])", str(ctx.get("dispatch_id") or ""), re.I)
        tid = "T-" + m.group(1) if m else None
    if not tid:
        return []
    for pat in ("docs/*/tickets/**/%s.md", "docs/tickets/**/%s.md"):
        for p in glob.glob(os.path.join(root, pat % tid), recursive=True):
            try:
                with open(p, encoding="utf-8") as f:
                    head = f.read(4096)
            except Exception:
                continue
            m = re.search(r"\A---\n(.*?)\n---", head, re.S)
            fm = re.search(r"^feature:\s*(.*)$", m.group(1), re.M) if m else None
            if fm:
                return [x.strip().strip("'\"") for x in fm.group(1).strip().strip("[]").split(",") if x.strip().strip("'\"")]
            return []
    return []


root = os.environ.get("PRDT_WN_ROOT") or wn_root(ev.get("cwd"), os.environ.get("CLAUDE_PROJECT_DIR"))
key = wn_session_key(ev)
rows = wn_rows(root) if root and key else []
if not rows:
    sys.exit(0)
event = ev.get("hook_event_name")
ranked = []
if event == "SubagentStart":
    if ev.get("agent_type") == "prdt-po":
        sys.exit(0)
    tp = ev.get("transcript_path")
    if not (isinstance(tp, str) and tp.startswith("/")):
        sys.exit(0)
    lists = []
    for prompt in pending_prompts(tp, ev.get("agent_type")):
        known, ctx = ctx_line(prompt, loose=True)
        if not known or not ctx:
            lists.append([])
            continue
        cm = ctx.get("change_meta") if isinstance(ctx.get("change_meta"), dict) else {}
        files = [x for x in (cm.get("files") or []) if isinstance(x, str)]
        wt = ctx.get("worktree") if isinstance(ctx.get("worktree"), str) else None
        lists.append(wn_select(root, rows, paths=files, features=ticket_features(root, ctx),
                               slug=ctx.get("slug") if isinstance(ctx.get("slug"), str) else None, cwd=wt or ev.get("cwd")))
    if not lists:
        sys.exit(0)
    ranked = [a for a in lists[0] if all(a in other for other in lists[1:])]
    out_event = "SubagentStart"
elif event == "PreToolUse":
    tool = ev.get("tool_name")
    tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
    if tool in WRITES:
        p = tin.get("file_path") or tin.get("notebook_path")
        texts = [tin.get(k) for k in ("new_string", "content", "new_source")]
        texts += [e.get("new_string") for e in tin.get("edits") or [] if isinstance(e, dict)]
        ranked = wn_select(root, rows, paths=[p] if isinstance(p, str) else [],
                           text="\n".join(t for t in texts if isinstance(t, str)), cwd=ev.get("cwd"))
    elif tool == "Bash" and isinstance(tin.get("command"), str):
        ranked = wn_select(root, rows, cmd=tin["command"], cwd=ev.get("cwd"))
    out_event = "PreToolUse"
else:
    sys.exit(0)
line = wn_notice(root, key, ranked)
if line:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": out_event, "additionalContext": line}}, ensure_ascii=False))
PYEOF
exit 0
