#!/usr/bin/env bash
# prdt — override lines of a write-shaped moment, delivered BEFORE its first write (T-1801).
# Registered (hook-manifest.json) on PreToolUse, matcher `Write|Edit|MultiEdit|Bash`, its own entry;
# exercised by test/scripts/moment-overrides-gate.test.ts.
#
# WHY (case C-061, QA replay of 554d5a57, 2/3 wrong): contracts/overrides.md §Slots offers `- @ticket: <line>`
# for a rule about a ticket's content, but the ticket moment fires on PostToolUse (moments/ticket.md
# fires_on), and a PreToolUse additionalContext reaches the model only with that call's tool_result — both
# after the write. Two of three to-be POs turned the slot down for exactly that reason. Only a deny puts text
# in front of the model before the act; T-1797's playbook notice is the once-per-session shape reused here,
# as a deny instead of a notice.
#
# RULE: a `prdt-po` session (agent_type, exact key) whose machine (~/.prdt/overrides/po.md) or project
# (<project>/.prdt/overrides/po.md) override file carries `- @<moment>:` lines for a write-shaped moment gets
# its FIRST call doing that moment's act denied ONCE; the deny reason = one lead line + the moment blocks
# `prdt-overrides-inject.sh --moment <m> --persona po` and the project twin render (the same header and `| `
# gutter as the moment render, nothing else of either file). The retry proceeds. Acts — the moment's own
# fires_on, judged on the call before it runs:
#   ticket     Write · Edit · MultiEdit of a `docs/**/tickets/**.md` path; Bash `prdt tickets new|fmt|options|carry`
#              as a command (not `--check` / `--dry-run`, not inside a quoted string), or a command whose WRITE
#              TARGET is a ticket: a `>`/`>>`/`&>` file, tee's files, sed -i · perl -i files, mv's operands, cp ·
#              install · ln · rsync's destination, `git checkout|restore` paths, a `.md` literal in an interpreter's
#              heredoc or -c/-e code. A relative target resolves against the payload cwd, moved by each `cd <dir>`
#              (and `git -C`) before it; a dynamic target (`"$f"`) counts once that dir is inside a tickets dir.
#              A ticket as a SOURCE operand (cp <ticket> /tmp/x, grep <ticket> > /tmp/o) is a read (T-1801 QA).
#              The PostToolUse moment judges the changed FILES after the call; before it, only the command text
#              exists — a Bash that writes a ticket any other way, or that shlex cannot split, is not caught here.
#   docs-write Write · Edit · MultiEdit of a `docs/**` path under the session's project root (the outermost
#              .prdt/po-state.json dir, or the nearest dir above cwd holding .git · .prdt · docs/_shared),
#              tickets excluded (the docs-write moment's own split); a docs/ path elsewhere leaves the marker.
# Other moments are not write-shaped (dispatch: its act is the Agent call, after the PostToolUse trigger, with
# its own deny backstop; stage · rule-text · reply · return arrive with a prompt or before their act; git has
# no renderer).
# At most one deny per moment per session: a marker $PRDT_HOME/run/moment-overrides/<key>.<moment> (tooling-
# owned run/), claimed O_EXCL after the render, also written when the render is empty (lines in prose only,
# a broken registry: those lines already ride the session start), so python runs at most until then.
# Accepted gaps: a compaction does not re-arm the deny; two parallel first writes → one is denied, the other
# runs (the O_EXCL claim); a denied PO Bash leaves prdt-prior-tickets.sh's empty marker to its 60-min sweep.
#
# LATENCY: on every PreToolUse Write/Edit/MultiEdit/Bash of every session. Bash builtins only, no fork, until
# a call is the PO's, can be the act, is unmarked AND an override file holds an `@<moment>:` line for it.
# Fails OPEN everywhere (python3 missing, unparsable event, a render error): no deny.

set +e
LC_ALL=C
IFS= read -r -d '' EV 2>/dev/null
[ -n "$EV" ] || exit 0

# PO only, by the exact key (JSON escapes a quote inside a value, so tool_input text cannot fake it)
case "$EV" in
  *'"agent_type":"prdt-po"'*|*'"agent_type": "prdt-po"'*) ;;
  *) exit 0 ;;
esac
case "$EV" in
  *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
    case "$EV" in *tickets*) mo_cand="ticket" ;; *) exit 0 ;; esac ;;
  *'"tool_name":"Write"'*|*'"tool_name": "Write"'*|*'"tool_name":"Edit"'*|*'"tool_name": "Edit"'*|\
  *'"tool_name":"MultiEdit"'*|*'"tool_name": "MultiEdit"'*)
    case "$EV" in
      *'docs/'*'/tickets/'*) mo_cand="ticket docs-write" ;;
      *'docs/'*) mo_cand="docs-write" ;;
      *) exit 0 ;;
    esac ;;
  *) exit 0 ;;
esac

# ---- shared session_marker.sh (generated from scripts/hooks/shared/session_marker.sh: edit there, then run splice.py) ----
# The once-per-session marker key (T-1815 group 4): `a-<agent_id>` for an Agent-spawned session, else
# `s-<session_id>`, cut to 120 and every byte outside [A-Za-z0-9_.-] folded to `_`. Leftmost occurrence: the
# real top-level keys precede tool_input in the payload; python re-reads every value structurally. An empty
# id (neither key) stays "" — each hook decides what an empty or bare-prefix id means.
sm_id=""
case "$EV" in
  *'"agent_id"'*) sm_id=${EV#*'"agent_id":'}; sm_id=${sm_id#' '}; sm_id=${sm_id#'"'}; sm_id="a-${sm_id%%'"'*}" ;;
  *'"session_id"'*) sm_id=${EV#*'"session_id":'}; sm_id=${sm_id#' '}; sm_id=${sm_id#'"'}; sm_id="s-${sm_id%%'"'*}" ;;
esac
sm_id=${sm_id:0:120}; sm_id=${sm_id//[^A-Za-z0-9_.-]/_}
# ---- end shared session_marker.sh ----
[ -n "${sm_id#?-}" ] || exit 0
MO_HOME="${PRDT_HOME:-$HOME/.prdt}"
MO_DIR="$MO_HOME/run/moment-overrides"
mo_left=""
for m in $mo_cand; do
  [ -e "$MO_DIR/$sm_id.$m" ] || mo_left="$mo_left $m"
done
[ -n "$mo_left" ] || exit 0

# the project root: the OUTERMOST dir holding .prdt/po-state.json above the event cwd (a track worktree is a
# boundary) — the find_proj rule, walked in bash; prdt-project-overrides-inject.sh resolves it again itself
mo_cwd=""
case "$EV" in
  *'"cwd":'*) mo_cwd=${EV#*'"cwd":'}; mo_cwd=${mo_cwd#' '}; mo_cwd=${mo_cwd#'"'}; mo_cwd=${mo_cwd%%'"'*} ;;
esac
case "$mo_cwd" in /*) ;; *) mo_cwd=$PWD ;; esac
mo_root=""; d=$mo_cwd
while [ -n "$d" ] && [ "$d" != / ]; do
  if [ -f "$d/.git" ]; then
    case "${d%/*}" in */tracks) [ -f "$d/.prdt/po-state.json" ] && mo_root=$d; break ;; esac
  fi
  [ -f "$d/.prdt/po-state.json" ] && mo_root=$d
  d=${d%/*}
done

# true when file $1 holds a `- @$2:` line (read builtin, no fork)
mo_has() {
  [ -f "$1" ] || return 1
  local body re
  [ -r "$1" ] || return 1
  IFS= read -r -d '' body 2>/dev/null < "$1"
  re="(^|"$'\n'")[[:blank:]]*[-*][[:blank:]]+@$2:([[:blank:]]|"$'\n'"|$)"
  [[ $body =~ $re ]]
}
mo_want=""
for m in $mo_left; do
  if mo_has "$MO_HOME/overrides/po.md" "$m" || { [ -n "$mo_root" ] && mo_has "$mo_root/.prdt/overrides/po.md" "$m"; }; then
    mo_want="$mo_want $m"
  fi
done
[ -n "$mo_want" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

MO_HOOK_DIR=${BASH_SOURCE[0]%/*}
[ "$MO_HOOK_DIR" = "${BASH_SOURCE[0]}" ] && MO_HOOK_DIR=.
PRDT_MO_DIR="$MO_DIR" PRDT_MO_KEY="$sm_id" PRDT_MO_WANT="$mo_want" PRDT_MO_HOOKS="$MO_HOOK_DIR" PRDT_MO_CWD="$mo_cwd" PRDT_MO_ROOT="$mo_root" \
  PRDT_EVENT_JSON="$EV" python3 -I - <<'PYEOF'
import json, os, re, subprocess, sys, time

try:
    ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
except Exception:
    sys.exit(0)
if not isinstance(ev, dict) or ev.get("agent_type") != "prdt-po":
    sys.exit(0)
want = os.environ.get("PRDT_MO_WANT", "").split()
mdir, key = os.environ.get("PRDT_MO_DIR", ""), os.environ.get("PRDT_MO_KEY", "")
hooks, cwd = os.environ.get("PRDT_MO_HOOKS", "."), os.environ.get("PRDT_MO_CWD", "")
if not (mdir and re.fullmatch(r"[as]-[A-Za-z0-9_.-]{1,120}", key)):
    sys.exit(0)

tool = ev.get("tool_name")
tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
TICKET_MD = re.compile(r"(?:\A|/)docs/(?:[^/]+/)*tickets/.+\.md\Z")
TICKET_DIR = re.compile(r"(?:\A|/)docs/(?:[^/]+/)*tickets(?:/|\Z)")
TICKET_SUBS = {"new", "fmt", "options", "carry"}
INTERP = re.compile(r"\A(?:python[0-9.]*|node|ruby|perl|bash|sh|zsh)\Z")
MD_LIT = re.compile(r"""(['"])([^'"\n]*\.md)\1""")


def proj_roots():
    """The session's project roots: the outermost .prdt/po-state.json dir (bash walk, passed in) and the
    nearest dir above cwd holding .git, .prdt or docs/_shared."""
    out = [r for r in os.environ.get("PRDT_MO_ROOT", "").split("\n") if r]
    d = os.path.normpath(cwd) if cwd.startswith("/") else ""
    while d and d != "/":
        if any(os.path.exists(os.path.join(d, x)) for x in (".git", ".prdt", os.path.join("docs", "_shared"))):
            out.append(d)
            break
        d = os.path.dirname(d)
    return out


# ---- shared bash_front.py (generated from scripts/hooks/shared/bash_front.py: edit there, then run splice.py) ----
# Bash front end (T-1835): tool-notes' reading of a Bash tool command (heredoc bodies, backslash-newlines, comments,
# quotes, command words), shared by the hooks that judge one. A hook whose reading differs passes the difference as
# a parameter (strip_heredocs `tag`) or keeps that reader local.
import re, shlex

PUNCT = ";&|()\n"
KEYWORDS = {"then", "do", "else", "elif", "if", "while", "until", "!", "{", "}", "time"}
PREFIX = {"sudo", "nohup", "exec", "command", "builtin", "nice", "noglob", "time"}
PREFIX_VALUE = {"sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T"}, "nice": {"-n", "--adjustment"},
                "exec": {"-a"}}
ASSIGN = re.compile(r"[A-Za-z_]\w*\+?=")

def is_op(t):
    return t != "" and all(ch in PUNCT for ch in t)

def strip_heredocs(cmd, tag=None, bodies=False):
    """Drop heredoc bodies: their lines are data for the reading program, never
    words of the Bash tool's own shell. `tag` = the heredoc word's pattern (default
    HEREDOC_OP's tag word); bodies=True → (text, [one body per `<<`])."""
    op = HEREDOC_OP if tag is None else re.compile(r"<<(-?)\s*(['\"]?)(" + tag + r")\2")
    lines = cmd.split("\n")
    out, got, i = [], [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        for m in op.finditer(line):
            if line[m.start():m.start() + 3] == "<<<":
                continue
            dash, tag_word, body = m.group(1), m.group(3), []
            while i < len(lines):
                ln = lines[i]
                i += 1
                if (ln.lstrip("\t") if dash else ln) == tag_word:
                    break
                body.append(ln)
            got.append("\n".join(body))
    text = "\n".join(out)
    return (text, got) if bodies else text

def tokens(cmd, comments=True):
    """comments=False: `cmd` has its comments blanked already (blank_comments); shlex's own `#` handling reads
    one inside a word and swallows the newline after one, so it stays off."""
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=PUNCT)
        lx.whitespace_split = True
        lx.whitespace = " \t\r"
        if not comments:
            lx.commenters = ""
        return list(lx)
    except ValueError:
        return cmd.split()

def command_words(toks):
    """Indexes of tokens the shell runs as a command name: first word after an
    operator, ( or $(, a keyword or a case arm's ), past leading NAME=v
    and prefix commands (sudo · env · xargs · nohup · exec · command · time).
    A word after a closing ) is not one."""
    out, start, depth, case_pat = [], True, 0, False
    i = 0
    while i < len(toks):
        t = toks[i]
        if t == ")" and case_pat:
            start, case_pat = True, False
        elif t in (";;", ";&"):
            start, case_pat = True, True
        elif t == "in" and i >= 2 and toks[i - 2] == "case":
            case_pat = True
        elif t == "esac":
            case_pat, start = False, False
        elif is_op(t):
            if t == ")":
                start = depth == 0
                depth = max(0, depth - 1)
            else:
                depth += t.count("(")
                start = True
        elif start:
            if t in PREFIX:
                # a prefix word's own flags and their values are no command word (`nice -n 5 x`, `sudo -u me x`,
                # `exec -a NAME x`, `time -p x`, `command -p x`; T-1768 QA r2)
                j = i + 1
                while j < len(toks) and not is_op(toks[j]) and toks[j].startswith("-") and toks[j] != "-":
                    if toks[j] == "--":
                        j += 1
                        break
                    j += 2 if toks[j] in PREFIX_VALUE.get(t, ()) else 1
                i = j
                continue
            if t in KEYWORDS or ASSIGN.match(t):
                pass
            elif t in ("env", "xargs"):
                j = i + 1
                while j < len(toks) and not is_op(toks[j]) and (
                        toks[j].startswith("-") or ASSIGN.match(toks[j]) or toks[j].isdigit()):
                    j += 1
                out.append(i)
                i = j
                continue
            else:
                out.append(i)
                start = False
        i += 1
    return out

def args_of(toks, i):
    j = i + 1
    while j < len(toks) and not is_op(toks[j]):
        j += 1
    return toks[i + 1:j]

HEREDOC_OP = re.compile(r"<<(-?)\s*(['\"]?)([A-Za-z_][\w.-]*)\2")


def _close_brace(s, i):
    """s[i] is just past `${`; index past its matching `}`."""
    depth, n = 1, len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "'":
            e = s.find("'", i + 1)
            i = n if e < 0 else e + 1
            continue
        if ch == '"':
            i = _close_dq(s, i + 1)
            continue
        if s.startswith("$(", i):
            i = _close_paren(s, i + 2)
            continue
        if s.startswith("${", i):
            depth += 1
            i += 2
            continue
        if ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def join_lines(s):
    """s with every backslash-newline bash removes taken out: everywhere but inside '…', $'…', a `#` comment and
    a quoted-delimiter heredoc body (an unquoted one is joined first, so `\\<NL>EOF` ends nothing) (QA qa3).
    Iterative, one frame per open "…" · `…` · $(…): no nesting depth reaches the recursion limit."""
    if "\\\n" not in s:
        return s
    out, i, n = [], 0, len(s)
    frames = [["sh", 0, False]]  # [kind sh|dq|bq, open ( count, a $(…) frame]
    pending = []
    while i < n:
        kind, ch = frames[-1][0], s[i]
        if ch == "\\":
            if s.startswith("\n", i + 1):
                i += 2
            else:
                out.append(s[i:i + 2])
                i += 2
            continue
        if kind == "dq":
            if ch == '"':
                frames.pop()
            elif s.startswith("$(", i):
                frames.append(["sh", 0, True])
                out.append("$(")
                i += 2
                continue
            elif ch == "\x60":
                frames.append(["bq", 0, False])
            out.append(ch)
            i += 1
            continue
        # sh · bq
        if ch == "\n":
            out.append(ch)
            i += 1
            for dash, tag, quoted in pending:
                while i < n:
                    e = s.find("\n", i)
                    e = n if e < 0 else e
                    line = s[i:e]
                    i = e + 1
                    if not quoted:
                        while i <= n and (len(line) - len(line.rstrip("\\"))) % 2 == 1:
                            e = s.find("\n", i)
                            e = n if e < 0 else e
                            line = line[:-1] + s[i:e]
                            i = e + 1
                    out.append(line + ("\n" if i <= n else ""))
                    if (line.lstrip("\t") if dash else line) == tag:
                        break
            pending = []
            continue
        if ch == "#" and (not out or out[-1][-1:] in " \t\n;&|()<>"):
            e = s.find("\n", i)
            e = n if e < 0 else e
            out.append(s[i:e])
            i = e
            continue
        if ch == "'":
            e = s.find("'", i + 1)
            e = n if e < 0 else e + 1
            out.append(s[i:e])
            i = e
            continue
        if s.startswith("$'", i):
            j = i + 2
            while j < n and s[j] != "'":
                j += 2 if s[j] == "\\" else 1
            out.append(s[i:j + 1])
            i = j + 1
            continue
        if s.startswith("<<", i) and not s.startswith("<<<", i):
            m = HEREDOC_OP.match(s, i)
            if m:
                pending.append((m.group(1), m.group(3), bool(m.group(2))))
                out.append(m.group(0))
                i = m.end()
                continue
        if ch == '"':
            frames.append(["dq", 0, False])
        elif ch == "\x60" and kind == "bq":
            frames.pop()
        elif ch == "\x60":
            frames.append(["bq", 0, False])
        elif s.startswith("$(", i):
            frames.append(["sh", 0, True])
            out.append("$(")
            i += 2
            continue
        elif ch == "(":
            frames[-1][1] += 1
        elif ch == ")":
            if frames[-1][1]:
                frames[-1][1] -= 1
            elif frames[-1][2]:
                frames.pop()
        out.append(ch)
        i += 1
    return "".join(out)


def blank_comments(s):
    """s, same length, with every bash `#` comment blanked, its newline kept (a command separator). A `#` opens
    one only at a word's start (line start, or after unquoted whitespace or one of ; & | ( ) < >), outside '…',
    "…", $'…', backticks, $(…), ${…} and heredoc bodies: a quote inside a comment opens nothing (QA qa3)."""
    out, i, n, start, pending = list(s), 0, len(s), True, []
    while i < n:
        ch = s[i]
        if ch == "\n":
            i += 1
            start = True
            for dash, tag in pending:
                while i < n:
                    e = s.find("\n", i)
                    e = n if e < 0 else e
                    line = s[i:e]
                    i = e + 1
                    if (line.lstrip("\t") if dash else line) == tag:
                        break
            pending = []
            continue
        if ch == "#" and start:
            e = s.find("\n", i)
            e = n if e < 0 else e
            out[i:e] = " " * (e - i)
            i = e
            continue
        if ch in " \t\r;&|()<>":
            m = HEREDOC_OP.match(s, i) if s.startswith("<<", i) and not s.startswith("<<<", i) else None
            if m:
                pending.append((m.group(1), m.group(3)))
                i = m.end()
                start = False
                continue
            i += 1
            start = True
            continue
        start = False
        if ch == "\\":
            i += 2
        elif ch == "'":
            e = s.find("'", i + 1)
            i = n if e < 0 else e + 1
        elif s.startswith("$'", i):
            i += 2
            while i < n and s[i] != "'":
                i += 2 if s[i] == "\\" else 1
            i += 1
        elif ch == '"':
            i = _close_dq(s, i + 1)
        elif ch == "\x60":
            i += 1
            while i < n and s[i] != "\x60":
                i += 2 if s[i] == "\\" else 1
            i += 1
        elif s.startswith("$(", i):
            i = _close_paren(s, i + 2)
        elif s.startswith("${", i):
            i = _close_brace(s, i + 2)
        else:
            i += 1
    return "".join(out)


def _close_dq(s, i):
    """s[i] is just past an opening double quote; index past the closing one."""
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i += 2
        elif ch == '"':
            return i + 1
        elif s.startswith("$(", i):
            i = _close_paren(s, i + 2)
        elif ch == "\x60":
            e = s.find("\x60", i + 1)
            i = n if e < 0 else e + 1
        else:
            i += 1
    return n

def _close_paren(s, i):
    """s[i] is just past `$(`; index past its matching `)`."""
    depth, n = 1, len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "'":
            e = s.find("'", i + 1)
            i = n if e < 0 else e + 1
            continue
        if ch == '"':
            i = _close_dq(s, i + 1)
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n
# ---- end shared bash_front.py ----

# The heredoc word this gate reads: letters, digits, `_` (tool-notes also takes `.` `-`; a known difference, T-1835).
HEREDOC_TAG = r"[A-Za-z_][A-Za-z0-9_]*"


def commands(text):
    """simple commands as token lists (shlex, punctuation split); None when it cannot be tokenized"""
    import shlex
    text = text.replace("\\\n", " ")
    try:
        lx = shlex.shlex(text, posix=True, punctuation_chars="();<>|&\n")
        lx.whitespace, lx.whitespace_split = " \t\r", True
        lx.commenters = ""
        toks = list(lx)
    except ValueError:
        return None
    cmds, cur = [], []
    for t in toks:
        if re.fullmatch(r"[;&|()\n]+", t):
            if cur:
                cmds.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        cmds.append(cur)
    return cmds


def is_ticket(target, base):
    """the write target names a ticket: resolved against base; a dynamic name ($f) counts inside a tickets dir"""
    if not target or target in ("/dev/null", "/dev/stdout", "/dev/stderr"):
        return False
    if "$" in target or "`" in target or "*" in target:
        return bool(TICKET_DIR.search(base + "/")) or bool(TICKET_MD.search(target.replace("$", "x")))
    fp = os.path.normpath(target if target.startswith("/") else os.path.join(base or "/", target))
    return bool(TICKET_MD.search(fp))


def bash_ticket(cmd):
    shell, bodies = strip_heredocs(cmd, tag=HEREDOC_TAG, bodies=True)
    cmds = commands(shell)
    if cmds is None:
        return False
    base = os.path.normpath(cwd) if cwd.startswith("/") else "/"
    for c in cmds:
        targets = []
        # redirections: `>`/`>>`/`&>`/`>|` + a file; `N>&M` is a dup, not a file
        args, j = [], 0
        while j < len(c):
            t = c[j]
            if "<" in t or ">" in t:
                if args and re.fullmatch(r"\d+", args[-1]):
                    args.pop()   # the `2` of `2>`, split off by shlex
            if t in (">", ">>", ">|", "&>", "&>>", ">>&") and j + 1 < len(c):
                targets.append(c[j + 1]); j += 2; continue
            if t == ">&" and j + 1 < len(c):
                if not re.fullmatch(r"\d+-?|-", c[j + 1]):
                    targets.append(c[j + 1])
                j += 2; continue
            if t in ("<", "<<", "<<-", "<<<", "<>") and j + 1 < len(c):
                j += 2; continue
            args.append(t); j += 1
        while args and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", args[0], re.S):
            args.pop(0)
        if args and args[0] in ("env", "command", "builtin", "nohup", "time", "sudo", "do", "then", "else"):
            args.pop(0)
        name = os.path.basename(args[0]) if args else ""
        rest = args[1:]
        ops = [a for a in rest if not a.startswith("-")]
        if name == "cd":
            d = ops[0] if ops else ""
            if d and "$" not in d and not d.startswith("~"):
                base = os.path.normpath(d if d.startswith("/") else os.path.join(base, d))
        elif name == "prdt":
            if len(rest) >= 2 and rest[0] == "tickets" and rest[1] in TICKET_SUBS and not any(
                    a in ("--check", "--dry-run", "--help", "-h") for a in rest):
                return True
        elif name == "tee":
            targets += ops
        elif name in ("sed", "gsed", "perl") and any(a.startswith("-i") or a == "--in-place" or
                                                     (name == "perl" and re.fullmatch(r"-[a-zA-Z]*i\S*", a)) for a in rest):
            targets += [a for a in ops if a.endswith(".md") or "$" in a]
        elif name in ("mv",):
            targets += ops   # the source leaves its place too
        elif name in ("cp", "install", "ln", "rsync") and ops:
            targets.append(ops[-1])
        elif name == "git":
            g, k = rest, 0
            while k < len(g) and g[k].startswith("-"):
                if g[k] == "-C" and k + 1 < len(g):
                    gd = g[k + 1]
                    base = os.path.normpath(gd if gd.startswith("/") else os.path.join(base, gd))
                    k += 1
                k += 1
            g = g[k:]
            if g and g[0] in ("checkout", "restore"):
                tail = g[g.index("--") + 1:] if "--" in g else [a for a in g[1:] if not a.startswith("-")]
                targets += tail
        elif INTERP.match(name):
            code = " ".join(bodies) if "-" in rest or not ops or "<<" in c or "<<-" in c else ""
            for flag in ("-c", "-e"):
                if flag in rest and rest.index(flag) + 1 < len(rest):
                    code += "\n" + rest[rest.index(flag) + 1]
            targets += [m.group(2) for m in MD_LIT.finditer(code)]
            if any(TICKET_MD.search(os.path.normpath(os.path.join(base, a))) for a in ops if a.endswith(".md")):
                targets += [a for a in ops if a.endswith(".md")]
        if any(is_ticket(t, base) for t in targets):
            return True
    return False


def act():
    if tool in ("Write", "Edit", "MultiEdit"):
        fp = tin.get("file_path")
        if not isinstance(fp, str) or not fp:
            return None
        if not fp.startswith("/"):
            fp = os.path.join(cwd or "/", fp)
        fp = os.path.normpath(fp)
        if TICKET_MD.search(fp):
            return "ticket"
        for r in proj_roots():
            if os.path.relpath(fp, r).startswith("docs" + os.sep):
                return "docs-write"
        return None
    if tool == "Bash":
        cmd = tin.get("command")
        if isinstance(cmd, str) and bash_ticket(cmd):
            return "ticket"
    return None


moment = act()
if moment not in want:
    sys.exit(0)
marker = os.path.join(mdir, f"{key}.{moment}")
if os.path.lexists(marker):
    sys.exit(0)


def render(script, extra):
    try:
        r = subprocess.run(["bash", os.path.join(hooks, script), "--moment", moment, "--persona", "po", *extra],
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
        return r.stdout.rstrip("\n") if r.returncode == 0 else ""
    except Exception:
        return ""


blocks = [b for b in (render("prdt-overrides-inject.sh", []),
                      render("prdt-project-overrides-inject.sh", ["--cwd", cwd] if cwd else [])) if b.strip()]


# ---- shared session_marker.py (generated from scripts/hooks/shared/session_marker.py: edit there, then run splice.py) ----
import json, os, time


def claim_marker(mdir, path, dir_mode=0o777, file_mode=0o644, nofollow=False):
    """Claim the once-per-session marker `path` (O_EXCL) under `mdir`; True only for the call that created
    it. Modes and O_NOFOLLOW are the caller's: the two hooks holding this differ there on purpose (T-1815).
    A successful claim prunes markers in `mdir` older than 14 days (one empty file each)."""
    try:
        os.makedirs(mdir, mode=dir_mode, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | (os.O_NOFOLLOW if nofollow else 0), file_mode)
        os.close(fd)
    except Exception:
        return False
    try:
        cut = time.time() - 14 * 86400
        for n in os.listdir(mdir):
            p = os.path.join(mdir, n)
            if os.path.getmtime(p) < cut:
                os.unlink(p)
    except Exception:
        pass
    return True


def message_line(hooks, key, needle):
    """The `en` text of `key` in prdt-messages.json (installed bin/ first, then beside hooks/) when it holds
    `needle`; None otherwise — the caller falls back to its own line."""
    for cand in (os.path.join(hooks, "..", "bin", "prdt-messages.json"), os.path.join(hooks, "..", "prdt-messages.json")):
        try:
            with open(cand, encoding="utf-8") as f:
                t = (json.load(f).get("en") or {}).get(key)
            if isinstance(t, str) and needle in t:
                return t
        except Exception:
            continue
    return None
# ---- end shared session_marker.py ----


def mark():   # the moment gate's frame: 0o700 dir, 0o600 file, O_NOFOLLOW (unchanged, T-1815)
    return claim_marker(mdir, marker, 0o700, 0o600, True)


if not blocks:
    mark()   # the marked text bound to nothing renderable: it rides the session start; stop looking
    sys.exit(0)

FALLBACK = ("[prdt moment {moment}] Call not run: the override lines below bind this act. "
            "Apply them, then send the same call again; it proceeds.")
lead = message_line(hooks, "hooks.moment-overrides.deny", "{moment}")
if not mark():
    sys.exit(0)   # a parallel call of the same session claimed the deny
print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                         "permissionDecisionReason": "\n".join(
                                             [(lead or FALLBACK).replace("{moment}", moment)] + blocks)}},
                 ensure_ascii=False))
PYEOF
exit 0
