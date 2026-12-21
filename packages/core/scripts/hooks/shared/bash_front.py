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
