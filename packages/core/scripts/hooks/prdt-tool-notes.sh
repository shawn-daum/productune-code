#!/usr/bin/env bash
# prdt — Bash tool-time notes (T-1639, T-1730 B).
# Registered (hook-manifest.json) three times, matcher `Bash`, each with a handler
# `if` (permission-rule filter, best-effort per the official hooks docs):
#   PreToolUse          if Bash(*)      → deny with the rule line when a command
#                                         is about to hit a shell footgun;
#                                         additionalContext where it may or may
#                                         not, by runtime data (zsh-word-split
#                                         over a `$(…)` line list); kill-scope
#                                         (T-1460) for prdt-developer / prdt-qa;
#                                         note bg-pid on a background start;
#                                         T-1768 wiki-rule denies probe-home ·
#                                         run-all-fg · derive-busy
#                                         (test/scripts/wiki-rule-denies.test.ts)
#   PostToolUse         if Bash(npx *)  → additionalContext (npx-tsc)
#   PostToolUseFailure  if Bash(*)      → additionalContext (glob-nomatch, npx-tsc)
# Exercised by test/scripts/tool-notes-hook.test.ts spawning it.
#
# kill-scope threat model (T-1753 A): a worker's ACCIDENTAL kill outside its own
# dispatch — a pattern or port kill, a PID 0 / 1 / -1, a variable name reused for
# another value, another program's pid file (`tmp/pids/server.pid`; a recorded pid
# file lies under a scratchpad dir or was written by `echo $! > F` · `echo $PID | tee F` in the
# same command, and no other writer — `lsof … > F`, `tee F` — wrote it earlier in that command;
# `xargs kill < F` · `cat F | xargs kill` read F like `while read … < F`, T-1754).
# Out of scope, allowed when spelled so: deliberately hidden forms —
# zsh precommands (`repeat`, `coproc`, `nocorrect`), zsh globs as targets (`<1-1>`,
# `(1|2)`, `1(N)`), `env -S`, `eval`, `bash -c` · `sh -c` strings, a script file.
#
# Decision table: docs/productune/artifacts/v1.18/wiki-rule-moves-1.md §8.2
# (deny / allow shapes per rule) + §8.5 (pgrep live check).
# WORDING lives in ONE place: $PRDT_HOME/discipline/tool-notes/bash.md — the
# `> ` lines of the section named after each rule. This file holds no copy of
# any rule text; a missing file or section means that rule stays silent.
#
# Cost: `Bash(*)` spawns this hook on every Bash call, so a fork-0 bash pre-filter
# (`case` + `[[ =~ ]]`) on the JSON-escaped command text drops every command that
# cannot match a deny shape before python3 starts. It may pass more than python
# denies, never less. Post events pass only on the two output markers. Any
# failure fails OPEN: exit 0, no output.
payload="$(cat 2>/dev/null)" || exit 0

case "$payload" in
  *'"hook_event_name":"PreToolUse"'*|*'"hook_event_name": "PreToolUse"'*) ev=pre ;;
  *'"hook_event_name":"PostToolUse'*|*'"hook_event_name": "PostToolUse'*)
    case "$payload" in
      *'no matches found'*|*'This is not the tsc command'*) ev=post ;;
      *) exit 0 ;;
    esac ;;
  *) exit 0 ;;
esac

if [ "$ev" = pre ]; then
  # The command's JSON-escaped text: from `"command":"` to the last `","description":`
  # (an over-long cut only adds text, so it can only send more calls to python3).
  # Cost: bash 3.2 pattern operators that scan from the left (`${c%%…}`,
  # `${c//…}`, a `case` glob with a bracket class) grow superlinearly — a 78 KB
  # heredoc write took minutes. Only shortest-suffix cuts and `[[ =~ ]]` (linear)
  # touch the text; past 1 KB one `sed` does the escape rewrite.
  case "$payload" in
    *'"command":"'*)  c="${payload#*\"command\":\"}" ;;
    *'"command": "'*) c="${payload#*\"command\": \"}" ;;
    *) exit 0 ;;
  esac
  c="${c%\",\"description\":*}"
  c="${c%\", \"description\": *}"
  # An escaped newline separates commands; a tab is whitespace.
  if [ "${#c}" -le 1024 ]; then
    c="${c//\\n/;}"
    c="${c//\\t/ }"
  else
    c="$(printf '%s' "$c" | LC_ALL=C sed -e 's/\\n/;/g' -e 's/\\t/ /g' 2>/dev/null)" || exit 0
  fi
  # cj: c with every backslash-newline (now `\\;`) taken out, as bash joins the two lines (`c\<NL>p` is
  # `cp`). The kill and copy words are matched on c and cj both: a `\;` taken out too only adds matches.
  cj="$c"
  case "$c" in
    *'\\;'*)
      if [ "${#c}" -le 1024 ]; then
        cj="${c//\\\\;/}"
      else
        cj="$(printf '%s' "$c" | LC_ALL=C sed -e 's/\\\\;//g' 2>/dev/null)" || exit 0
      fi ;;
  esac
  sh_name="${CLAUDE_CODE_SHELL:-$SHELL}"; sh_name="${sh_name##*/}"
  # Regexes run on JSON-escaped text: `\\` is one backslash, `\"` one quote.
  re_sed_i='(^|[^[:alnum:]_.-])sed[[:space:]]([^&]*[[:space:]])?(-[A-Za-z]*i([[:space:]]|$)|--in-place)'
  re_sed_x='(^|[^[:alnum:]_.-])sed[[:space:]][^&]*(\\\\b|[0-9$/}{;'"'"'][[:space:]]*[aic]([[:space:]]|\\\\))'
  re_log='(^|[;&|(`]|then|do|else)[[:space:]]*log[[:space:]]'
  re_find='(^|[^[:alnum:]_.-])find[[:space:]]+(-[HLPEXdsx][[:space:]]+)*/([[:space:]]|$|[;&|)])'
  re_pgrep='pgrep[[:space:]]([^;&|]*[[:space:]])?-[A-Za-z]*f'
  hit=
  if [[ $c =~ timeout[[:space:]] ]] || [[ $c =~ $re_pgrep ]] || [[ $c =~ $re_log ]] \
    || [[ $c =~ $re_find ]] || [[ $c =~ $re_sed_i ]] || [[ $c =~ $re_sed_x ]]; then
    hit=1
  elif [ "$sh_name" = zsh ]; then
    re_ws_path='(path|GID)(=| in)|[[:space:]](path|GID)([[:space:];]|$)'
    re_ws_use='(^|[[:space:]])(in|run|env)[[:space:]]+\$'
    re_ws_set='=(\$\(|`|\\"|'"'"')'
    if [[ $c =~ $re_ws_path ]] || { [[ $c =~ $re_ws_use ]] && [[ $c =~ $re_ws_set ]]; }; then
      hit=1
    fi
  fi
  # kill-scope (T-1460): only a dev/qa worker's command holding a kill word.
  if [ -z "$hit" ]; then
    case "$payload" in
      *'"agent_type":"prdt-developer"'*|*'"agent_type": "prdt-developer"'*|*'"agent_type":"prdt-qa"'*|*'"agent_type": "prdt-qa"'*)
        # kill-scope · bg-pid: a kill or pgrep word, or a `&` not next to `&` · `>` · `|` (T-1460). The word's
        # letters may carry quotes and backslashes between them (`'pkill'`, `p"kill"`, `\kill`: the shell's same
        # word, T-1739), in any case (`PKILL` runs pkill on a case-insensitive file system), or be built by a
        # $'…' escape (`$'\x6bill'`, T-1752 A).
        q='[\\"'"'"']*'
        re_kill="(^|[^[:alnum:]_.-])$q(([pP]$q)?[kK]$q[iI]$q[lL]$q[lL]$q([aA]$q[lL]$q[lL]$q)?|[pP]$q[gG]$q[rR]$q[eE]$q[pP]$q)([^[:alnum:]_.-]|\$)"
        re_ansi='[$]'"'"'[^'"'"']*\\\\[0-7xuU]'
        if [[ $c =~ $re_kill ]] || [[ $c =~ (^|[^\&>|])\&([^\&>]|$) ]] || [[ $cj =~ $re_kill ]] \
            || [[ $c =~ $re_ansi ]]; then
          hit=1
        fi ;;
    esac
  fi
  # copy-credential (T-1461): any caller's command holding a `cp` · `rsync` word.
  if [ -z "$hit" ] && { [[ $c =~ (^|[^[:alnum:]_.-])(cp|rsync)[[:space:]] ]] \
      || [[ $cj =~ (^|[^[:alnum:]_.-])(cp|rsync)[[:space:]] ]]; }; then
    hit=1
  fi
  # T-1768: wiki rules moved to denies — probe-home (#15) · run-all-fg (#21) · derive-busy (#12).
  # Each regex passes only the shape its rule judges (measured: a pass costs python, ~250 ms):
  # probe-home a `claude` word, a `-p`/`--print` word and `--agent prdt-` anywhere in the text (a quoted
  # prompt may hold `;` `|`); derive-busy `prdt [flags] wiki reindex|artifacts sync`; both with any quotes or
  # backslashes between letters (`"claude"`, `c\laude`: the shell's same word). run-all-fg: `run-all.sh`
  # at command position (after a wrapper, a shell, `source` · `.`), never with `run_in_background: true`;
  # or an npm/pnpm script call whose directory — the one `cd <d>` · `-C` · `--dir` · `--prefix <d>`
  # names, else the event's cwd — has a nearest package.json naming `run-all.sh`. A second `cd`, both
  # forms, or a directory spelled with quotes, `$` or `-` go to python unread.
  if [ -z "$hit" ]; then
    qq='[\\"'"'"']*'
    re_ph_w="(^|[^[:alnum:]_.-])${qq}c${qq}l${qq}a${qq}u${qq}d${qq}e${qq}[[:space:]]"
    re_ph_a="-${qq}-${qq}a${qq}g${qq}e${qq}n${qq}t${qq}(=|[[:space:]]+)${qq}p${qq}r${qq}d${qq}t${qq}-"
    re_ph_p="[[:space:]]${qq}-${qq}(p|-${qq}p${qq}r${qq}i${qq}n${qq}t)${qq}([[:space:];&|]|\$)"
    re_db="(^|[^[:alnum:]_.-])${qq}p${qq}r${qq}d${qq}t${qq}[[:space:]]+(-[^[:space:]]*[[:space:]]+)*${qq}(wiki${qq}[[:space:]]+${qq}reindex|artifacts${qq}[[:space:]]+${qq}sync)"
    cs='(^|[;&|(]|then|do|else)[[:space:]]*([[:alnum:]_]+=[^[:space:]]*[[:space:]]+)*'
    re_ra="${cs}(([^[:space:];&|]*/)?(bash|sh|zsh|dash|ksh|timeout|gtimeout|caffeinate|nice|stdbuf|arch|env|sudo|nohup|exec|command|time|source|\.)[[:space:]]+([^;&|]*[[:space:]])?)?[^[:space:];&|]*run-all\.sh"
    re_pk="${cs}([^[:space:];&|]*/)?p?npm[[:space:]]+([^;&|]*[[:space:]])?(run|run-script|test|t|tst)([[:space:];&|)]|\$)"
    if { [[ $c =~ $re_ph_w ]] && [[ $c =~ $re_ph_a ]] && [[ $c =~ $re_ph_p ]]; } || [[ $c =~ $re_db ]]; then
      hit=1
    else
      case "$payload" in
        *'"run_in_background":true'*|*'"run_in_background": true'*) ;;
        *)
          if [[ $c =~ $re_ra ]]; then
            hit=1
          elif [[ $c =~ $re_pk ]]; then
            d="${payload#*\"cwd\":}"; [ "$d" = "$payload" ] && d=""
            d="${d#\"}"; d="${d#[[:space:]]\"}"; d="${d%%\"*}"
            case "$d" in /*) ;; *) d="$PWD" ;; esac
            re_cd='(^|[;&|(])[[:space:]]*cd([[:space:]]+([^[:space:];&|)]*))?([[:space:]]*[;&|)]|$)'
            re_pd='[[:space:]](-C|--dir|--prefix)(=|[[:space:]]+)([^[:space:];&|)]*)'
            mvd=; mvs=
            if [[ $c =~ $re_cd ]]; then
              mvd="${BASH_REMATCH[3]}"; mvs=1
              [[ $c =~ ${re_cd}.*${re_cd} ]] && hit=1
            fi
            if [[ $c =~ $re_pd ]]; then
              [ -n "$mvs" ] && hit=1
              mvd="${BASH_REMATCH[3]}"; mvs=1
            fi
            if [ -z "$hit" ] && [ -n "$mvs" ]; then
              case "$mvd" in
                ''|'~') d="$HOME" ;;
                '~/'*) d="$HOME/${mvd#\~/}" ;;
                -*|*[!A-Za-z0-9._/+@~-]*) hit=1 ;;
                /*) d="$mvd" ;;
                *) d="$d/$mvd" ;;
              esac
              # `..` read as python reads it (os.path.abspath, lexical): through the shell's own `cd`, no fork
              if [ -z "$hit" ]; then
                o="$PWD"
                if cd -L "$d" 2>/dev/null; then d="$PWD"; cd "$o" 2>/dev/null; else hit=1; fi
              fi
            fi
            # The nearest package.json above that directory (no fork: `read`, not `$(<…)`).
            while [ -z "$hit" ] && [ -n "$d" ]; do
              if [ -f "$d/package.json" ]; then
                pj=""; IFS= read -r -d '' pj < "$d/package.json"
                [[ $pj =~ run-all\.sh ]] && hit=1
                break
              fi
              [ "$d" = / ] && break
              d="${d%/*}"; [ -n "$d" ] || d=/
            done
          fi ;;
      esac
    fi
  fi
  [ -n "$hit" ] || exit 0
fi

command -v python3 >/dev/null 2>&1 || exit 0
notes="${PRDT_HOME:-$HOME/.prdt}/discipline/tool-notes/bash.md"
[ -f "$notes" ] || exit 0

# A plain heredoc, never $(cat <<…): bash 3.2 parses quotes and parens inside one
# held in $(…) and ends it early on this python text.
IFS= read -r -d '' PY <<'PYEOF'
# prdt-tool-notes judge
import json, os, re, shlex, shutil, signal, subprocess, sys, platform

def main():
    ev = json.loads(sys.stdin.read())
    if ev.get("tool_name") != "Bash":
        return
    src = open(sys.argv[1], encoding="utf-8").read()
    texts = {}
    for sec in re.split(r"^## ", src, flags=re.M)[1:]:
        name = sec.split("\n", 1)[0].strip()
        body = "\n".join(l[2:] for l in sec.splitlines() if l.startswith("> "))
        if body:
            texts[name] = body
    event = ev.get("hook_event_name", "")
    if event == "PreToolUse":
        cmd = (ev.get("tool_input") or {}).get("command") or ""
        # The copy check runs first, in its own try, and every other check in its own: no check's error, for any
        # caller, skips it (QA qa3: a RecursionError in kill-scope ended main() before it).
        copy_rules = {"copy-credential", "copy-unchecked"} & set(texts)
        try:
            files, unchecked = copy_credential(cmd, ev) if copy_rules else ([], [])
        except Exception:
            # A judging error never allows a copy silently: a command naming cp or rsync is denied unchecked.
            named = COPY_CMD_WORD.search(cmd) or COPY_CMD_WORD.search(cmd.replace("\\\n", ""))
            files, unchecked = [], ([("cp / rsync source", "error")] if named else [])
        try:
            denies, notes = judge_pre(cmd)
        except Exception:
            denies, notes = [], []
        try:
            denies += wiki_rule_denies(cmd, ev)
        except Exception:
            pass
        try:
            if kill_scope(cmd, ev):
                denies.append("kill-scope")
        except Exception:
            pass
        try:
            if ev.get("agent_type") in KILL_WORKERS and bg_start(cmd):
                notes.append("bg-pid")
        except Exception:
            pass
        if files:
            denies.append("copy-credential")
        if unchecked:
            denies.append("copy-unchecked")
        hits = [h for h in denies if h in texts]
        if hits:
            rows = [f"- {f}: {', '.join(p)}" for f, p in files]
            rows += [f"- {f}: not checked ({why})" for f, why in unchecked]
            lines = rows[:COPY_LIST_MAX]
            if COPY_LIST_MAX < len(rows):
                lines.append(f"- {len(rows) - COPY_LIST_MAX} more")
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": "[prdt tool-note] " + "\n".join([texts[h] for h in hits] + lines)}}))
            return
        hits = [h for h in notes if h in texts]
        if hits:
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "additionalContext": "[prdt tool-note] " + "\n".join(texts[h] for h in hits)}}))
        return
    if event not in ("PostToolUse", "PostToolUseFailure"):
        return
    out = json.dumps(ev.get("tool_response", "")) + str(ev.get("error", ""))
    hits = []
    if event == "PostToolUseFailure" and "no matches found" in out:
        hits.append("glob-nomatch")
    if "This is not the tsc command" in out:
        hits.append("npx-tsc")
    hits = [h for h in hits if h in texts]
    if hits:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": event,
            "additionalContext": "[prdt tool-note] " + "\n".join(texts[h] for h in hits)}}))

DECL = {"local", "typeset", "declare", "export", "readonly", "integer", "float"}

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

def bsd_sed():
    try:
        return subprocess.run(["sed", "--version"], capture_output=True, timeout=2).returncode != 0
    except Exception:
        return False

def has_timeout():
    try:
        return subprocess.run(["sh", "-c", "command -v timeout"], capture_output=True, timeout=2).returncode == 0
    except Exception:
        return True

# ---- sed-bsd

def _skip_delimited(s, i, delim):
    """s[i] is just past an opening delimiter; index past the closing one."""
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "\n":
            return n
        if ch == delim:
            return i + 1
        i += 1
    return n

def aic_oneline(s):
    """An a / i / c command at the script's command position (never inside
    s///, y/// or an address regex) not followed by a backslash-newline."""
    i, n = 0, len(s)
    while i < n:
        while i < n and s[i] in " \t\n;":
            i += 1
        if i >= n:
            break
        for k in range(2):
            if i < n and s[i].isdigit():
                while i < n and (s[i].isdigit() or s[i] == "~"):
                    i += 1
            elif i + 1 < n and s[i] == "$" and s[i + 1] == "{":
                e = s.find("}", i)
                i = n if e < 0 else e + 1
            elif i + 1 < n and s[i] == "$" and (s[i + 1].isalpha() or s[i + 1] == "_"):
                i += 1
                while i < n and (s[i].isalnum() or s[i] == "_"):
                    i += 1
            elif i < n and s[i] == "$":
                i += 1
            elif i < n and s[i] == "/":
                i = _skip_delimited(s, i + 1, "/")
                while i < n and s[i] in "IM":
                    i += 1
            elif i + 1 < n and s[i] == "\\":
                i = _skip_delimited(s, i + 2, s[i + 1])
            else:
                break
            while i < n and s[i] in " \t":
                i += 1
            if k == 0 and i < n and s[i] == ",":
                i += 1
                while i < n and s[i] in " \t":
                    i += 1
                continue
            break
        while i < n and s[i] in " \t!":
            i += 1
        if i >= n:
            break
        c = s[i]
        i += 1
        if c in "{}":
            continue
        if c in "aic":
            rest = s[i:].lstrip(" \t")
            if not rest.startswith("\\\n"):
                return True
            i = n - len(rest) + 2
            while i < n:
                e = s.find("\n", i)
                if e < 0:
                    i = n
                    break
                i = e + 1
                if e > 0 and s[e - 1] == "\\":
                    continue
                break
            continue
        if c in "sy":
            if i >= n:
                break
            d = s[i]
            i = _skip_delimited(s, i + 1, d)
            i = _skip_delimited(s, i, d)
            while i < n and s[i] not in ";\n}":
                if s[i] == "w":
                    e = s.find("\n", i)
                    i = n if e < 0 else e
                    break
                i += 1
            continue
        stop = "\n" if c in ":btrwRW#" else ";\n}"
        while i < n and s[i] not in stop:
            i += 1
    return False

def sed_bad(toks):
    for i in command_words(toks):
        if os.path.basename(toks[i]) != "sed":
            continue
        a = args_of(toks, i)
        scripts, explicit, j = [], False, 0
        while j < len(a):
            t = a[j]
            if t == "--in-place" or t.startswith("--in-place="):
                return True
            if re.fullmatch(r"-[A-Za-z]*i", t):
                if j + 1 >= len(a) or a[j + 1] != "":
                    return True
                j += 2
                continue
            if t in ("-e", "--expression"):
                if j + 1 < len(a):
                    scripts.append(a[j + 1])
                explicit = True
                j += 2
                continue
            if t in ("-f", "--file"):
                explicit = True
                j += 2
                continue
            if t.startswith("-") and t != "-":
                j += 1
                continue
            if not explicit and not scripts:
                scripts.append(t)
            j += 1
        for s in scripts:
            if re.search(r"(?<!\\)(?:\\\\)*\\b", s) or aic_oneline(s):
                return True
    return False

# ---- pgrep-self

def pgrep_pattern(toks):
    """pgrep -f <pat> at command position, <pat> without a [ class."""
    for i in command_words(toks):
        if os.path.basename(toks[i]) != "pgrep":
            continue
        full, pat = False, None
        for t in args_of(toks, i):
            if re.fullmatch(r"-[A-Za-z]*f[A-Za-z]*", t):
                full = True
            elif not t.startswith("-") and pat is None:
                pat = t
        if full and pat is not None and "[" not in pat:
            return pat
    return None

def sibling_pgrep(pat):
    """A live process outside this hook's own ancestry whose command line holds
    both pgrep and <pat>: another wait loop or check on the same pattern."""
    try:
        ps = subprocess.run(["ps", "-axww", "-o", "pid=,ppid=,command="],
                            capture_output=True, text=True, timeout=3).stdout
    except Exception:
        return False
    procs = {}
    for line in ps.splitlines():
        f = line.split(None, 2)
        if len(f) >= 2 and f[0].isdigit() and f[1].isdigit():
            procs[int(f[0])] = (int(f[1]), f[2] if len(f) > 2 else "")
    mine, p = set(), os.getpid()
    while p and p not in mine:
        mine.add(p)
        p = procs.get(p, (0, ""))[0]
    # A parallel run of this judge holds its own source (pgrep and most words)
    # on its command line: never a sibling.
    return any("pgrep" in cl and pat in cl and "# prdt-tool-notes judge" not in cl
               for pid, (_, cl) in procs.items() if pid not in mine)

# ---- timeout · log · find

FIND_OPTS = {"-H", "-L", "-P", "-E", "-X", "-d", "-s", "-x"}

def find_root(toks):
    for i in command_words(toks):
        if os.path.basename(toks[i]) != "find":
            continue
        a = args_of(toks, i)
        j = 0
        while j < len(a) and a[j] in FIND_OPTS:
            j += 1
        if j < len(a) and a[j] == "/" and "-maxdepth" not in a[j + 1:]:
            return True
    return False

# ---- zsh

def path_var(toks):
    for i, t in enumerate(toks):
        prev = toks[i - 1] if i else ";"
        if re.fullmatch(r"(path|GID)\+?=.*", t, re.S):
            k = i - 1
            while k >= 0 and ASSIGN.match(toks[k]) and not is_op(toks[k]):
                k -= 1
            before = toks[k] if k >= 0 else ";"
            if is_op(before) or before in KEYWORDS or before in DECL:
                return True
        if t in ("path", "GID") and prev in {"for", "select"} | DECL:
            return True
    return False

# zsh-word-split: what the assigned value holds decides deny or note. Deny only
# where the value is several words whatever the runtime data; a `$(…)` line list
# (one item, none, or a filter that still matches) gets a note.

def assigned_word(s, i):
    """The shell word that starts at s[i] (the text right after `VAR=`)."""
    j, n = i, len(s)
    while j < n and s[j] not in " \t\n;&|<>)":
        ch = s[j]
        if ch == "\\":
            j += 2
        elif ch == "'":
            e = s.find("'", j + 1)
            j = n if e < 0 else e + 1
        elif ch == '"':
            j = _close_dq(s, j + 1)
        elif s.startswith("$(", j):
            j = _close_paren(s, j + 2)
        elif ch == "\x60":
            e = s.find("\x60", j + 1)
            j = n if e < 0 else e + 1
        else:
            j += 1
    return s[i:j]

def literal_of(w):
    """(text, subs): the word with quotes and every expansion removed, and the
    bodies of its `$(…)` / backtick substitutions."""
    out, subs, i, n, dq = [], [], 0, len(w), False
    while i < n:
        ch = w[i]
        if ch == '"':
            dq = not dq
            i += 1
        elif ch == "'" and not dq:
            e = w.find("'", i + 1)
            e = n if e < 0 else e
            out.append(w[i + 1:e])
            i = e + 1
        elif ch == "\\":
            out.append(w[i + 1:i + 2])
            i += 2
        elif w.startswith("$(", i):
            e = _close_paren(w, i + 2)
            subs.append(w[i + 2:e - 1])
            i = e
        elif ch == "\x60":
            e = w.find("\x60", i + 1)
            e = n if e < 0 else e
            subs.append(w[i + 1:e])
            i = e + 1
        elif w.startswith("${", i):
            e = w.find("}", i)
            i = n if e < 0 else e + 1
        elif ch == "$" and i + 1 < n and (w[i + 1].isalpha() or w[i + 1] == "_"):
            i += 1
            while i < n and (w[i].isalnum() or w[i] == "_"):
                i += 1
        elif ch == "$" and i + 1 < n and w[i + 1] in "0123456789?#@*!$-":
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out), subs

# `tr '\n' ' '` leaves a trailing space: even one file is no file to a runner.
TR_JOIN = re.compile(r"\btr\s+(?:-\w+\s+)*(['\"]?)\\n\1\s+(['\"])\s\2")

def value_kind(word):
    """array · literal (two or more words whatever the runtime data: a quoted
    literal list, "A=$x B=$y") · joined ($(…) through tr '\\n' ' ') · lines (any
    other $(…)) · data (quoted expansions with a space) · None (one word)."""
    if word.startswith("("):
        return "array"
    text, subs = literal_of(word)
    if len(text.split()) >= 2:
        return "literal"
    if subs:
        return "joined" if any(TR_JOIN.search(x) for x in subs) else "lines"
    if any(ch.isspace() for ch in word):
        return "data"
    return None

# Per use: which value kinds always fail there.
WS_DENY = {"for": {"literal"}, "run": {"literal", "joined"}, "env": {"literal"}}

def word_split(toks, body):
    """(deny, note) for zsh-word-split."""
    deny = note = False
    stack = []  # one entry per open (, True when it opens a $(…)
    for i, t in enumerate(toks):
        if t == "(" or (is_op(t) and "(" in t):
            stack.append(i > 0 and toks[i - 1].endswith("$"))
            continue
        if t == ")" or (is_op(t) and ")" in t):
            if stack:
                stack.pop()
            continue
        var = use = None
        if t == "for" and i + 3 < len(toks) and toks[i + 2] == "in":
            m = re.fullmatch(r"\$\{?(\w+)\}?", toks[i + 3])
            nxt = toks[i + 4] if i + 4 < len(toks) else ";"
            if m and (is_op(nxt) or nxt == "do"):
                var, use = m.group(1), "for"
        elif t in ("run", "env") and i + 1 < len(toks):
            m = re.fullmatch(r"\$\{?(\w+)\}?", toks[i + 1])
            if m:
                var, use = m.group(1), t
        if not var:
            continue
        if not re.search(r"(^|[^\"'\w])\$\{?" + re.escape(var) + r"\b\}?(?![\"'])", body):
            continue
        kinds = {value_kind(assigned_word(body, m.end()))
                 for m in re.finditer(r"(^|[\s;&|(])" + re.escape(var) + r"\+?=", body)}
        kinds.discard(None)
        if not kinds or "array" in kinds:
            continue
        # A loop inside an unquoted $(…): its output is split again, so the
        # result rests on what the loop prints.
        if kinds & WS_DENY[use] and not (use == "for" and any(stack)):
            deny = True
        else:
            note = True
    return deny, note

# ---- kill-scope (T-1460, T-1718 B')

KILL_WORKERS = ("prdt-developer", "prdt-qa")
PID_SOURCES = r"(?:pgrep|pidof|lsof|ps)\b"
VAR_REF = re.compile(r"\$\{?([A-Za-z_]\w*)\}?")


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


def live_dispatch(ev):
    """The worker's own [ctx].dispatch_id: its transcript's first prompt, or None. Any first record counts
    (no `type: user` check) and only the strict `[ctx] {` line is read (T-1815: unchanged rule)."""
    cand = agent_transcript(ev.get("transcript_path"), ev.get("agent_id"), ev.get("session_id"))
    if cand is None:
        return None
    known, obj = ctx_line(first_prompt(cand, require_user=False))
    d = obj.get("dispatch_id") if known else None
    return d.strip() if isinstance(d, str) and d.strip() else None


def resolve_word(w, body):
    """w with the command's own literal `VAR=` values substituted (quotes dropped); None while a `$` is left."""
    vals = {}
    for m in re.finditer(r"(?:^|[\s;&|(])([A-Za-z_]\w*)=", body):
        raw = assigned_word(body, m.end())
        vals[m.group(1)] = None if literal_of(raw)[1] else raw
    for _ in range(6):
        if "$" not in w:
            break
        def sub(m):
            v = vals.get(m.group(1))
            return m.group(0) if v is None else v
        nw = VAR_REF.sub(sub, w)
        if nw == w:
            break
        w = nw
    w = w.replace('"', "").replace("'", "")
    return None if "$" in w or "`" in w else w


def literal_ppids_ok(v):
    """A literal `-P` value: a ','-list of PIDs, none of them 0 · 1 (`01` is 1)."""
    try:
        return all(int(x) not in (0, 1) for x in v.split(","))
    except ValueError:
        return False


# A read of a pid file the worker wrote: `cat <path>/pids` · `cat <path>.pid`, or zsh's `< <path>` (T-1753 A).
PID_FILE = r"[\"']?[^\s;&|()`<>]*(?:/pids|\.pid)[\"']?"
PIDS_CAT = r"\s*(?:cat\s+|<\s*)(" + PID_FILE + r")\s*"


def blank_quotes(s):
    """s, same length, with quoted text blanked: a '…' span whole, a "…" span but its `$…` expansions and
    backticks. Quoted text is data for the program it reaches, never a kill of the Bash tool's own shell."""
    out, i, n = list(s), 0, len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            i += 2
        elif ch == "'":
            e = s.find("'", i + 1)
            e = n if e < 0 else e
            out[i + 1:e] = " " * (e - i - 1)
            i = e + 1
        elif ch == '"':
            i += 1
            while i < n and s[i] != '"':
                if s[i] == "\\":
                    out[i:i + 2] = "  "[:len(out[i:i + 2])]
                    i += 2
                elif s.startswith("$(", i):
                    i = _close_paren(s, i + 2)
                elif s[i] == "\x60":
                    e = s.find("\x60", i + 1)
                    i = n if e < 0 else e + 1
                elif s[i] == "$":
                    m = re.match(r"\$(\{[^}]*\}|\w+|.)", s[i:])
                    i += len(m.group(0))
                else:
                    out[i] = " "
                    i += 1
            i += 1
        else:
            i += 1
    return "".join(out)


def shell_body(cmd):
    """The command as its shell reads its words: continued lines joined, comments blanked, heredoc bodies
    dropped. One reading for kill-scope, bg-pid and copy-credential."""
    return strip_heredocs(blank_comments(join_lines(cmd)))


def pkill_words(flat, i):
    """The words of the pkill call starting at flat[i], raw (quotes kept), redirections skipped."""
    words, n = [], len(flat)
    while i < n:
        while i < n and flat[i] in " \t":
            i += 1
        if i >= n or flat[i] in ";&|)":
            break
        if flat[i] in "<>":
            while i < n and flat[i] in "<>&|":
                i += 1
            while i < n and flat[i] in " \t":
                i += 1
            i += max(1, len(assigned_word(flat, i)))
            continue
        w = assigned_word(flat, i)
        if not w:
            break
        if flat[i + len(w):i + len(w) + 1] in ("<", ">") and w.isdigit():
            i += len(w)
            continue
        words.append(w)
        i += len(w)
    return words


def ppid_ok(w, loop_vars, body):
    """One `pkill -P` value: a literal PID list without 0 · 1, or a recorded PID source: `$(cat …/pids)` or its
    backtick form, `$$` (the command's own shell, C-015 l5), `$!`, or `$v` of a loop over those."""
    if len(w) > 1 and w[0] == w[-1] == '"':
        w = w[1:-1]
    if "$" not in w and "\x60" not in w:
        return literal_ppids_ok(w.replace('"', "").replace("'", ""))
    return recorded(w, loop_vars, body)


# pkill's option reading (T-1739): getopt-style, so a -P glued into a cluster (`-fP 1`, `-fP1`) is a -P. Valued
# letters: BSD pkill's getopt string `DF:G:ILP:U:ac:d:fg:ilnoqt:u:vx` (macOS /usr/bin/pkill) plus procps `-s`.
PKILL_VALUED = set("FGPUcdgtus")
PKILL_LONG_VALUED = {"--parent", "--pidfile", "--signal", "--group", "--pgroup", "--session", "--terminal", "--euid",
                     "--uid", "--ns", "--nslist", "--delimiter", "--env", "--cgroup"}
SIG_NAMES = {s.name[3:].upper() for s in signal.Signals if s.name.startswith("SIG") and not s.name.startswith("SIG_")}


def _signal_of(v):
    """The signal number a pkill signal word names, or None: digits, or a name with or without SIG (any case)."""
    if v.isdigit():
        return int(v)
    u = v.upper()
    u = u[3:] if u.startswith("SIG") else u
    return getattr(signal, "SIG" + u).value if u in SIG_NAMES else None


def pkill_parents(a, bsd):
    """(skip, values) for one pkill call's argv `a` (quotes removed): skip = signal 0; values = every -P · --parent
    value. Only argv[1] can be the signal (pkill's own read). BSD getopt stops at the first operand; GNU permutes.
    An inverting option (`-v` in any cluster, `--inverse` or its unique abbreviation down to `--in`) matches every
    process -P does not name: values = [] (unscoped), QA qa1 F1."""
    i, vals, inverted = 0, [], False
    if a and a[0].startswith("-") and len(a[0]) > 1 and _signal_of(a[0][1:]) is not None:
        if _signal_of(a[0][1:]) == 0:
            return True, []
        i = 1
    while i < len(a):
        t = a[i]
        if t == "--":
            break
        if t.startswith("--"):
            name, eq, v = t.partition("=")
            if len(name) > 3 and "--inverse".startswith(name):
                inverted = True
            if name in PKILL_LONG_VALUED:
                if not eq:
                    v = a[i + 1] if i + 1 < len(a) else ""
                    i += 1
                if name == "--parent":
                    vals.append(v)
                elif name == "--signal" and _signal_of(v) == 0:
                    return True, []
            i += 1
            continue
        if t.startswith("-") and len(t) > 1:
            for k in range(1, len(t)):
                if t[k] == "v":
                    inverted = True
                if t[k] in PKILL_VALUED:
                    if k + 1 < len(t):
                        v = t[k + 1:]
                    else:
                        v = a[i + 1] if i + 1 < len(a) else ""
                        i += 1
                    if t[k] == "P":
                        vals.append(v)
                    break
            i += 1
            continue
        if bsd:
            break
        i += 1
    return False, ([] if inverted else vals)


def pkill_bsd():
    return platform.system() == "Darwin"


def pkill_scoped(body):
    """Fallback reader (zsh missing or failing): every pkill call in `body` (outside quotes, not signal 0) has `-P`
    and EVERY `-P` · `--parent` value passes ppid_ok: BSD pkill joins repeated -P (QA qa2). Read on the raw text:
    shlex splits `$(`."""
    flat = body.replace("\n", ";")
    shown = blank_quotes(flat)
    loop_vars = {m.group(1) for m in re.finditer(
        r"\bfor\s+(\w+)\s+in\s+(?:\$\(" + PIDS_CAT + r"\)|\x60" + PIDS_CAT + r"\x60)\s*;", flat)
        if pid_file_ok((m.group(2) or m.group(3)).replace('"', "").replace("'", ""), set(), body)}
    seen = False
    for m in re.finditer(r"(?<![\w.$/-])pkill(?=[ \t])", shown):
        before = shown[:m.start()].rstrip()
        last = re.split(r"[ \t]", before)[-1] if before else ""
        if before and before[-1] not in ";&|(\x60" and last not in KEYWORDS | PREFIX | {"xargs", "env"} \
                and not ASSIGN.match(last):
            continue
        a = pkill_words(flat, m.end())
        if "-0" in a:
            continue
        seen = True
        skip, vals = pkill_parents([w.replace('"', "").replace("'", "") for w in a], pkill_bsd())
        if skip:
            continue
        if not vals or not all(ppid_ok(v, loop_vars, body) for v in vals):
            return False
    return seen


# ---- the shell's own words (T-1739): zsh's lexer, `${(Z+C+)…}` (comments dropped, a newline kept as `;`) and
# `(Q)` (quotes removed). Nothing runs: (z) only splits. A missing, failing or slow zsh → None → the fallback reader.
ZSH_LEX = r"""emulate -R zsh
setopt interactive_comments
for c in "$@"; do
  for w in "${(Z+C+)c}"; do [[ -n $w ]] && print -rn -- "$w"$'\0'"${(Q)w}"$'\0'; done
  print -rn -- $'\1\0\1\0'
done"""
ZSH_TIMEOUT = 3.0
# zsh is on PATH but did not read the command (size cap, timeout, error, a NUL byte): a kill-word command is
# denied, never judged by the fallback reader (T-1753 A, QA qa3 F4). None stays "no zsh on this machine".
UNREAD = "unread"
ZSH_ARG_MAX = 200000
ZSH_DEPTH = 8
# A kill or pgrep word, its letters possibly split by quotes or backslashes (`'pkill'`, `p"kill"`, `\kill`: one
# shell word), in any case (`PKILL` runs pkill on a case-insensitive file system, T-1752 A).
_Q = r"[\\\"']*"
KILL_WORD = re.compile(r"(?<![\w.-])" + _Q + "(?:(?:p" + _Q + ")?" + _Q.join("kill") + _Q + "(?:a" + _Q + "l" + _Q
                       + "l" + _Q + ")?|" + _Q.join("pgrep") + _Q + r")(?![\w.-])", re.I)
# A $'…' escape that can spell a letter (`$'\x6bill'`, `$'\160kill'`): only zsh's own reading shows the word.
ANSI_LETTER = re.compile(r"\$'[^']*\\[0-7xuU]")
KILL_NAMES = {"kill", "pkill", "killall", "pgrep"}
KILL_LETTERS = re.compile(r"kill|pgrep", re.I)
# Commands that run their arguments as a command (T-1752 A, QA qa2 F7): the first kill-family word among their
# arguments is a call. A word starting with `-` at command position is a PREFIX command's option (`sudo -u me`).
EXEC_PREFIXES = PREFIX | {"env", "xargs", "caffeinate", "doas", "timeout", "gtimeout", "stdbuf", "arch", "watch",
                          "script", "setsid", "nohup", "ionice", "chrt", "taskset", "unbuffer", "flock", "find"}
FIND_EXEC = {"-exec", "-execdir", "-ok", "-okdir"}
# Inside backticks a backslash before \ ` $ is removed before the body is read (POSIX; QA qa2 F1).
BQ_ESC = re.compile(r"\\([\\`$])")
REDIR = re.compile(r"(?:\{[A-Za-z_]\w*\}|\d*)(?:<<<|<<-|<<|<>|<&|<|>>\||>>!|>>|>\||>!|>&|>|&>>|&>\||&>!|&>)")


def zsh_lex(strs):
    """One token list [(raw, unquoted)] per string in `strs`; None: no zsh; UNREAD: zsh did not read them."""
    zsh = shutil.which("zsh")
    if not zsh:
        return None
    if ZSH_ARG_MAX < sum(len(x) for x in strs):
        return UNREAD
    try:
        r = subprocess.run([zsh, "-f", "-c", ZSH_LEX, "zsh"] + list(strs), capture_output=True, timeout=ZSH_TIMEOUT,
                           stdin=subprocess.DEVNULL)
    except Exception:
        return UNREAD
    if r.returncode != 0:
        return UNREAD
    parts = r.stdout.decode("utf-8", "surrogateescape").split("\0")
    out, cur = [], []
    for k in range(0, len(parts) - 1, 2):
        if parts[k] == "\1" and parts[k + 1] == "\1":
            out.append(cur)
            cur = []
        else:
            cur.append((parts[k], parts[k + 1]))
    return out if len(out) == len(strs) else UNREAD


def subst_bodies(w, here=False):
    """The bodies of every `$(…)` · backtick · `<(…)` · `>(…)` · zsh `=(…)` in one raw word, outside '…' and $'…'.
    A backtick body loses one level of `\\` before \\ ` $ (so a nested backtick is read in the next round).
    here: w is an unquoted heredoc body, where quotes are plain text and only $(…) and backticks run."""
    out, i, n, dq = [], 0, len(w), here
    while i < n:
        ch = w[i]
        if ch == "\\":
            i += 2
        elif not dq and w.startswith("$'", i):
            i += 2
            while i < n and w[i] != "'":
                i += 2 if w[i] == "\\" else 1
            i += 1
        elif ch == "'" and not dq:
            e = w.find("'", i + 1)
            i = n if e < 0 else e + 1
        elif ch == '"':
            dq = here or not dq
            i += 1
        elif w.startswith("$(", i) or (not dq and (w[i:i + 2] in ("<(", ">(") or (i == 0 and w.startswith("=(")))):
            e = _close_paren(w, i + 2)
            out.append(w[i + 2:e - 1])
            i = e
        elif ch == "\x60":
            j = i + 1
            while j < n and w[j] != "\x60":
                j += 2 if w[j] == "\\" else 1
            out.append(BQ_ESC.sub(r"\1", w[i + 1:j]))
            i = j + 1
        else:
            i += 1
    return out


def heredoc_bodies(s):
    """The body of every heredoc in s whose delimiter is unquoted: its $(…) and backticks run (QA qa2 F6)."""
    lines, out, i = s.split("\n"), [], 0
    while i < len(lines):
        line = lines[i]
        i += 1
        for m in HEREDOC_OP.finditer(line):
            if line[m.start():m.start() + 3] == "<<<":
                continue
            body = []
            while i < len(lines):
                b = lines[i]
                i += 1
                if (b.lstrip("\t") if m.group(1) else b) == m.group(3):
                    break
                body.append(b)
            if not m.group(2):
                out.append("\n".join(body))
    return out


TOO_DEEP = "too-deep"


def shell_token_lists(cmd):
    """Every command list the shell reads in `cmd` — the top level, then each substitution body — as zsh token
    lists; None (no zsh) or UNREAD. Heredoc bodies are data: dropped (blank_comments · strip_heredocs) only when
    zsh saw a `<<`; an unquoted one's substitutions are read like the top level's (QA qa2 F6).
    Bodies still unread after ZSH_DEPTH rounds → TOO_DEEP: a partial read never judges (QA qa1 F2)."""
    lists = zsh_lex([cmd])
    if not isinstance(lists, list):
        return lists
    here = []
    if any(raw in ("<<", "<<-") for raw, _ in lists[0]):
        src = blank_comments(cmd)
        here = [b for body in heredoc_bodies(src) for b in subst_bodies(body, here=True)]
        lists = zsh_lex([strip_heredocs(src)])
        if not isinstance(lists, list):
            return lists
    found, queue = list(lists), lists
    for depth in range(ZSH_DEPTH + 1):
        subs = [b for b in here if b.strip()] + [b for toks in queue for raw, _ in toks for b in subst_bodies(raw)
                                                 if b.strip()]
        here = []
        if not subs:
            break
        if depth == ZSH_DEPTH:
            return TOO_DEEP
        queue = zsh_lex(subs)
        if not isinstance(queue, list):
            return queue
        found += queue
    return found


def call_args(toks, i):
    """Indexes of command toks[i]'s arguments: up to the next operator, redirections and their targets skipped."""
    out, j = [], i + 1
    while j < len(toks) and not is_op(toks[j][0]):
        if REDIR.fullmatch(toks[j][0]):
            j += 2
            continue
        out.append(j)
        j += 1
    return out


def pid_file_ok(path, ctx, body):
    """A pid file the worker wrote (T-1753 A, QA qa4): `path` (quotes removed) holds no glob and lies under a
    scratchpad dir (a path segment `scratchpad`, after the command's own `VAR=` values), or `… $! > path` wrote it
    earlier in the command. A path led by a parameter this command never sets (`$D/pids`: the dispatch dir from an
    earlier call, C-015 l6) counts unless the parameter is a system one ($HOME, $TMPDIR, …), a `..` follows it, or
    the rest names another program's pid file (FOREIGN_PID). A file any other writer (`>` · `>>` · `tee`) wrote
    earlier in the command never counts (T-1754)."""
    key = pid_key(path, body)
    if "\0foreign:" + key in ctx:
        return False
    if "\0file:" + key in ctx:
        return True
    if re.search(r"[*?\[]|\{[^{}]*(?:,|\.\.)", path):
        return False
    r = resolve_word(path, body)
    if r is None:
        m = re.match(r"\$\{?([A-Za-z_]\w*)\}?/", path)
        rest = path[m.end():].split("/") if m else []
        return bool(m) and "$" not in path[m.end():] and "\x60" not in path and m.group(1) not in SYS_VARS \
            and not m.group(1).startswith("XDG_") and not re.search(r"(?:^|[\s;&|(])" + m.group(1) + r"\+?=", body) \
            and ".." not in rest and not FOREIGN_PID.search("/" + "/".join(rest))
    return "scratchpad" in os.path.normpath(r).split("/")


# Another program's pid file under a parameter-led dir (T-1754): Postgres `$PGDATA/postmaster.pid`, a `tmp/pids/`
# dir (Rails · Puma `tmp/pids/server.pid`); a worker's own `$D/pids/srv.pid` stays allowed (round 2).
FOREIGN_PID = re.compile(r"/postmaster\.pid$|/tmp/pids/")


def pid_key(path, body):
    """One spelling per pid file path (quotes removed): the command's own `VAR=` values filled in, `${V}` as `$V`,
    `.` · `//` segments dropped."""
    r = resolve_word(path, body)
    return os.path.normpath(r if r is not None else re.sub(r"\$\{([A-Za-z_]\w*)\}", r"$\1", path))


SYS_VARS = {"HOME", "TMPDIR", "TMP", "TEMP", "PWD", "OLDPWD", "USER", "LOGNAME", "SHELL", "PATH", "ZDOTDIR",
            "PREFIX", "HOMEBREW_PREFIX"}


def pids_cat_word(w, ctx, body):
    """w (quotes removed) is `$(cat <pid file>)` · `$(< <pid file>)` or its backtick form, the file pid_file_ok."""
    if w.startswith("$(") and not w.startswith("$((") and w.endswith(")"):
        inner = w[2:-1]
    elif len(w) > 1 and w[0] == w[-1] == "\x60":
        inner = w[1:-1]
    else:
        return False
    m = re.fullmatch(PIDS_CAT, inner)
    return bool(m) and pid_file_ok(m.group(1).replace('"', "").replace("'", ""), ctx, body)


def recorded(w, ctx, body=""):
    """w (quotes removed) is a PID source the worker recorded itself: `$$`, `$!`, a pid-file read (pids_cat_word),
    `$v` · `${v[@]}` of a name recorded at this point (ctx: recorded_names), `$(jobs -p)` after a background start."""
    if w in ("$$", "$!", "${$}", "${!}") or pids_cat_word(w, ctx, body):
        return True
    if w in ("$(jobs -p)", "\x60jobs -p\x60"):
        return "\0jobs" in ctx
    v = re.fullmatch(r"\$(?:\{([A-Za-z_]\w*)(?:\[[@*]\])?\}|([A-Za-z_]\w*))", w)
    return bool(v) and (v.group(1) or v.group(2)) in ctx


def unresolved(w):
    """w (raw, quotes kept) holds a part zsh fills in at run time: a parameter, $(…), backtick, arithmetic, a glob,
    a brace list, a leading ~, or a process substitution (T-1752 A). Text in '…' and $'…' and an escaped
    character are literal."""
    i, n, dq = 0, len(w), False
    while i < n:
        ch = w[i]
        if ch == "\\":
            i += 2
            continue
        if not dq and w.startswith("$'", i):
            i += 2
            while i < n and w[i] != "'":
                i += 2 if w[i] == "\\" else 1
            i += 1
            continue
        if not dq and ch == "'":
            e = w.find("'", i + 1)
            i = n if e < 0 else e + 1
            continue
        if ch == '"':
            dq = not dq
        elif ch == "\x60" or (ch == "$" and i + 1 < n and (w[i + 1].isalnum() or w[i + 1] in "_{([#?$!@*-")):
            return True
        elif not dq and (ch in "*?[" or (ch in "<>=" and w.startswith("(", i + 1)) or (i == 0 and ch == "~")
                         or (ch == "{" and re.match(r"\{[^{}]*(?:,|\.\.)[^{}]*\}", w[i:]))):
            return True
        i += 1
    return False


def _at_command(toks, i):
    """toks[i] stands where the shell reads a command word: first, after an operator, a keyword or an assignment."""
    return i == 0 or is_op(toks[i - 1][0]) or toks[i - 1][0] in KEYWORDS or bool(ASSIGN.match(toks[i - 1][0]))


def _matching_done(toks, d):
    """Index of the `done` closing the `do` at toks[d], or None."""
    depth = 0
    for k in range(d, len(toks)):
        if toks[k][0] in ("do", "done") and _at_command(toks, k):
            depth += 1 if toks[k][0] == "do" else -1
            if depth == 0:
                return k
    return None


def _loop_scopes(toks):
    """{index of `for` · `while`: (name, do, done, check)} of every loop that may hold recorded PIDs in its body:
    `for v in W…; do` (check: the words W, each to be recorded), `while [VAR=…] read [-opts] v; do … done < F`
    (check: the file F, to be a pid file)."""
    out = {}
    for i in range(len(toks) - 3):
        t = toks[i][0]
        if not _at_command(toks, i):
            continue
        if t == "for" and toks[i + 2][0] == "in":
            name, j, ws = toks[i + 1][1], i + 3, []
            while j < len(toks) and not is_op(toks[j][0]) and toks[j][0] != "do":
                ws.append(toks[j][1])
                j += 1
            check = ("words", ws)
        elif t == "while":
            j = i + 1
            while j < len(toks) and ASSIGN.match(toks[j][0]):
                j += 1
            if j >= len(toks) or toks[j][1] != "read":
                continue
            j += 1
            while j < len(toks) and toks[j][1].startswith("-"):
                j += 1
            name, j = (toks[j][1] if j < len(toks) else ""), j + 1
            check = ("file", None)
        else:
            continue
        while j < len(toks) and toks[j][0] in (";", "\n"):
            j += 1
        if not re.fullmatch(r"[A-Za-z_]\w*", name) or j >= len(toks) or toks[j][0] != "do":
            continue
        e = _matching_done(toks, j)
        if e is None:
            continue
        if check[0] == "file":
            if not (e + 2 < len(toks) and toks[e + 1][0] == "<" and re.fullmatch(PID_FILE, toks[e + 2][0])):
                continue
            check = ("file", toks[e + 2][1])
        out[i] = (name, j, e, check)
    return out


def _cmd_start(toks, i):
    """toks[i] opens a simple command: first, or after an operator or a keyword, assignments before it skipped."""
    k = i
    while k > 0 and ASSIGN.match(toks[k - 1][0]) and not toks[k - 1][0].endswith("=("):
        k -= 1
    return k == 0 or is_op(toks[k - 1][0]) or toks[k - 1][0] in KEYWORDS


IDENT = re.compile(r"[A-Za-z_]\w*")
ARITH_SET = re.compile(r"([A-Za-z_]\w*)\s*(?:\*\*|<<|>>|[-+*/%&|^])?=(?!=)|(?:\+\+|--)\s*([A-Za-z_]\w*)"
                       r"|([A-Za-z_]\w*)\s*(?:\+\+|--)")


def recorded_names(toks, body):
    """[context at toks[i]] per token (T-1753 A, QA qa4): the names whose value there is a recorded PID source,
    plus "\0file:F" per pid file `echo|printf $! > F` wrote before i, "\0foreign:F" per file any other writer (a
    `>` · `>>` redirection, `tee F`) wrote before i (never a recorded file after that, T-1754), plus "\0jobs" after a
    background start. Read in token order; only words in command position set a name: `NAME=W` · `NAME+=(W…)` ·
    `export NAME=W` record NAME when every W is recorded; any other value, `read` · `let` · `(( ))` · `for` ·
    `unset`, `local` / `typeset` with an option, or a prefix assignment (`NAME=W cmd`) of another value taints NAME:
    never recorded again in this command. `NAME=` · `NAME=""`, a bare `unset NAME` and a bare `local|typeset NAME`
    clear NAME (not recorded there, no taint; an earlier taint stays, T-1754). A loop variable is recorded inside its
    own body only; a recording inside `( … )` or a function body ends there."""
    loops = _loop_scopes(toks)
    starts, ends, own = {}, {}, set()
    state, tainted, written, foreign, bg, stack, skip, out = {}, set(), set(), set(), False, [], set(), []
    n = len(toks)

    def ctx():
        c = {k for k, v in state.items() if v and k not in tainted}
        c |= {"\0file:" + f for f in written} | {"\0foreign:" + f for f in foreign}
        return c | {"\0jobs"} if bg else c

    def setv(name, ok, append=False):
        if not ok:
            tainted.add(name)
        elif name not in tainted and (not append or state.get(name, True)):
            state[name] = True

    for i, (raw, q) in enumerate(toks):
        out.append(ctx())
        if raw in ("&", "&|"):
            bg = True
        if i in ends:
            state[ends[i]] = False
        if i in skip:
            continue
        if i + 1 < n and ">" in raw and REDIR.fullmatch(raw):
            comp = _compound(toks, i)
            if comp is not None:
                own_write = raw in PID_REDIR and _compound_echo_pid(toks, comp, out, body)
            elif raw in PID_REDIR and _truncation(toks, i):
                own_write = None
            else:
                own_write = raw in PID_REDIR and _echo_pid(toks, i, out[-1], body)
            if own_write is not None:
                (written if own_write else foreign).add(pid_key(toks[i + 1][1], body))
        at = _cmd_start(toks, i)
        if i in loops and i not in own:
            name, d, e, (kind, x) = loops[i]
            ok = all(recorded(w, out[-1], body) for w in x) and bool(x) if kind == "words" \
                else pid_file_ok(x, out[-1], body)
            if ok and name not in tainted:
                starts[d], ends[e] = name, name
                own.add(i)
        if i in starts:
            state[starts[i]] = True
        if raw == "(" and at:
            stack.append(("(", dict(state)))
        elif raw == ")" and stack and stack[-1][0] == "(":
            state = stack.pop()[1]
        elif raw == "{" and (at or (i > 1 and toks[i - 2][0] == "function")):
            fn = i > 0 and toks[i - 1][0] == "()" or (i > 1 and toks[i - 2][0] == "function")
            stack.append(("{", dict(state) if fn else None))
        elif raw == "}" and at and stack and stack[-1][0] == "{":
            snap = stack.pop()[1]
            if snap is not None:
                state = snap
        m = re.match(r"([A-Za-z_]\w*)(\+?)=", raw) if at else None
        if m:
            name, append = m.group(1), bool(m.group(2))
            if raw.endswith("=(") and raw == m.group(0) + "(":
                k = i + 1
                while k < n and toks[k][0] != ")":
                    k += 1
                vals = [toks[x][1] for x in range(i + 1, k)]
                skip.update(range(i + 1, k + 1))
                ok = all(recorded(w, out[-1], body) for w in vals)
            else:
                v = q.split("=", 1)[1]
                ok = not append and bool(v) and recorded(v, out[-1], body)
            k = i + 1
            while k < n and (k in skip or ASSIGN.match(toks[k][0])):
                k += 1
            prefix = k < n and not is_op(toks[k][0]) and toks[k][0] not in KEYWORDS
            if prefix:
                if not ok:
                    tainted.add(name)
            elif q == name + "=":
                state[name] = False
            else:
                setv(name, ok, append)
            continue
        if not at:
            continue
        word = os.path.basename(q)
        args = [toks[x][1] for x in call_args(toks, i)]
        if word == "read" and not any(w0 < i < loops[w0][1] for w0 in own):
            tainted.update(a for a in args if IDENT.fullmatch(a))
        elif word == "unset" and args and all(IDENT.fullmatch(a) for a in args):
            state.update((a, False) for a in args)
        elif word in ("let", "unset"):
            tainted.update(x for a in args for x in IDENT.findall(a.split("=", 1)[0] if word == "let" else a))
        elif raw.startswith("((") and raw != "((":
            tainted.update(x for g in ARITH_SET.findall(raw) for x in g if x)
        elif word == "for" and i not in own:
            k = i + 1
            while k < n and IDENT.fullmatch(toks[k][0]) and toks[k][0] not in ("in", "do"):
                tainted.add(toks[k][1])
                k += 1
        elif word in DECL:
            bare = word in ("local", "typeset") and not any(a.startswith(("-", "+")) for a in args)
            for a in args:
                am = re.fullmatch(r"([A-Za-z_]\w*)=(.*)", a, re.S)
                if am and am.group(2) == "" and bare:
                    state[am.group(1)] = False
                elif am:
                    setv(am.group(1), bool(am.group(2)) and recorded(am.group(2), out[-1], body))
                elif IDENT.fullmatch(a) and bare:
                    state[a] = False
                elif IDENT.fullmatch(a) and word != "export":
                    tainted.add(a)
        elif word == "tee":
            own_pid = i > 1 and toks[i - 1][0] == "|" and _echo_pid(toks, i - 1, out[-1], body)
            (written if own_pid else foreign).update(pid_key(a, body) for a in args if not a.startswith("-"))
    return out


PID_REDIR = {">", ">>", ">|", ">!", "1>", "1>>", "1>|", "1>!"}


def _simple_start(toks, r):
    """Index of the first token of the simple command holding toks[r]."""
    j = r
    while j > 0 and not is_op(toks[j - 1][0]) and not (toks[j - 1][0] in KEYWORDS and _at_command(toks, j - 1)):
        j -= 1
    return j


def _truncation(toks, r):
    """The simple command holding the redirection at toks[r] runs nothing but `:` (`: > F`, `> F`): it writes no PID
    into F (T-1754 round 2)."""
    j, words = _simple_start(toks, r), []
    while j < len(toks) and not is_op(toks[j][0]):
        if REDIR.fullmatch(toks[j][0]):
            j += 2
            continue
        if not ASSIGN.match(toks[j][0]):
            words.append(toks[j][1])
        j += 1
    return words in ([], [":"])


CLOSERS = {"done": ("for", "while", "until", "select", "repeat"), "fi": ("if",), "esac": ("case",)}


def _compound(toks, r):
    """(open, close) indexes of the compound command the redirection at toks[r] belongs to (`( … ) > F`,
    `{ …; } > F`, `if … fi > F`, `for|while … done > F`, `case … esac > F`), other redirections between the close and
    toks[r] allowed; None for a simple command (T-1754 round 3, QA qa2 F5)."""
    s = _simple_start(toks, r)
    j = s
    if j < r and toks[j][0] in CLOSERS and _at_command(toks, j):
        c, j = j, j + 1
    elif s > 0 and toks[s - 1][0] in (")", "}"):
        c = s - 1
    else:
        return None
    while j < r:
        if not REDIR.fullmatch(toks[j][0]):
            return None
        j += 2
    close = toks[c][0]
    depth = 0
    for k in range(c, -1, -1):
        t = toks[k][0]
        if close == ")":
            depth += t.count(")") - t.count("(") if is_op(t) else 0
        elif not _at_command(toks, k):
            continue
        elif t == close:
            depth += 1
        elif t in CLOSERS.get(close, ("{",)):
            depth -= 1
        if depth <= 0:
            return (k, c)
    return None


def _compound_echo_pid(toks, comp, out, body):
    """Every simple command inside the compound comp = (open, close) is an own-pid write (`echo|printf W…`, every W
    recorded where it stands), and there is at least one: anything else writes other output into the file."""
    o, c = comp
    reserved = KEYWORDS | set(CLOSERS) | {"for", "select", "case", "repeat", "function", "in"}
    seen = False
    for k in range(o + 1, c):
        t = toks[k][0]
        if is_op(t) or t in reserved or _simple_start(toks, k) != k:
            continue
        if REDIR.fullmatch(t) or ASSIGN.match(t):
            e = k
            while e < c and not is_op(toks[e][0]) and (REDIR.fullmatch(toks[e][0]) or ASSIGN.match(toks[e][0])):
                e += 2 if REDIR.fullmatch(toks[e][0]) else 1
            if e >= c or is_op(toks[e][0]):
                continue
        e = k
        while e < c and not is_op(toks[e][0]) and toks[e][0] not in ("}",):
            e += 1
        if not _echo_pid(toks, e, out[k], body):
            return False
        seen = True
    return seen


def _echo_pid(toks, r, ctx, body):
    """The simple command ending at or holding toks[r] is `echo [-n…] W…` or `printf [FORMAT] W…`, every W a recorded
    PID source at that point (`$!`, `$PID` after `PID=$!`, T-1754 round 2)."""
    j = _simple_start(toks, r)
    while j < r and ASSIGN.match(toks[j][0]):
        j += 1
    if j >= r:
        return False
    word, a = toks[j][1], [toks[x][1] for x in call_args(toks, j)]
    if word == "echo":
        while a and re.fullmatch(r"-[neE]+", a[0]):
            a = a[1:]
    elif word == "printf":
        if len(a) == 2 and "$" not in a[0] and "\x60" not in a[0]:
            a = a[1:]
    else:
        return False
    return bool(a) and all(recorded(w, ctx, body) for w in a)


def _stdin_files(toks, s):
    """Targets (quotes removed) of the `<` · `0<` redirections of the simple command starting at toks[s]."""
    out, j = [], s
    while j < len(toks) and not is_op(toks[j][0]):
        if toks[j][0] in ("<", "0<") and j + 1 < len(toks):
            out.append(toks[j + 1][1])
            j += 2
            continue
        j += 2 if REDIR.fullmatch(toks[j][0]) else 1
    return out


def _past_redirs(toks, i):
    """Index of the first word of the simple command at toks[i] that is no redirection or its target (`< F xargs`)."""
    while i + 1 < len(toks) and REDIR.fullmatch(toks[i][0]):
        i += 2
    return i if i < len(toks) else len(toks) - 1


def xargs_files(toks, i):
    """The files an `xargs … kill` started by command toks[i] reads its PIDs from (quotes removed), in every
    spelling: `xargs kill < F`, `< F xargs kill`, `0< F`, `cat F … |`, `cat < F |`, `cat -- F |` (every file of the
    cat); [] for any other input (T-1754 rounds 2-3, judged like `while read … < F`)."""
    idx = [i] + call_args(toks, i)
    names = [os.path.basename(toks[k][1]).lower() for k in idx]
    if "xargs" not in names or not any(n in ("kill", "pkill") for n in names[names.index("xargs") + 1:]):
        return []
    s = _simple_start(toks, i)
    files = _stdin_files(toks, s)
    if files or s < 2 or toks[s - 1][0] != "|":
        return files
    p0 = _simple_start(toks, s - 2)
    p = _past_redirs(toks, p0)
    while p < s - 1 and ASSIGN.match(toks[p][0]):
        p = _past_redirs(toks, p + 1)
    if p >= s - 1 or os.path.basename(toks[p][1]) != "cat":
        return []
    a, dd = [], False
    for k in call_args(toks, p):
        w = toks[k][1]
        if not dd and w == "--":
            dd = True
        elif dd or not w.startswith("-") or w == "-":
            a.append(w)
    return [w for w in a if w != "-"] + _stdin_files(toks, p0)


def kill_calls(toks, i):
    """(name, words, renamed) of the kill-family call command toks[i] runs: itself, or the first one an exec prefix
    (sudo -u me · caffeinate · timeout 5 · find … -exec) starts among its arguments (QA qa2 F7). name: the word's
    basename, lowercase (`PKILL` runs pkill on a case-insensitive file system, QA qa2 F4); words: its argument
    tokens (raw, unquoted); renamed: argv[0] is not the word as typed in lowercase, or `ARGV0=` · `exec -a` set it
    (BSD pgrep runs as pkill under any argv[0] other than `pgrep`)."""
    s = i
    while s > 0 and not is_op(toks[s - 1][0]):
        s -= 1
    idx = [i] + call_args(toks, i)
    first = os.path.basename(toks[i][1])
    start, end = None, len(idx)
    if first.lower() in KILL_NAMES:
        start = 0
    elif first.startswith("-") or first.lower() in EXEC_PREFIXES:
        find = first.lower() == "find"
        for p in range(1, len(idx)):
            w = toks[idx[p]][1]
            if find and toks[idx[p - 1]][1] not in FIND_EXEC:
                continue
            if os.path.basename(w).lower() in KILL_NAMES:
                start = p
                break
        if start is not None and find:
            end = next((p for p in range(start + 1, len(idx)) if toks[idx[p]][1] in (";", "+")), len(idx))
    if start is None:
        return None
    word = os.path.basename(toks[idx[start]][1])
    before = [toks[k][1] for k in range(s, i)] + [toks[k][1] for k in idx[:start]]
    renamed = word != word.lower() or any(b.startswith("ARGV0=") for b in before) or "-a" in before
    return word.lower(), [toks[k] for k in idx[start + 1:end]], renamed


def kill_scope(cmd, ev):
    # Basis: the incident shapes are direct commands (2026-09-23 `pkill -f "$S/mut"`, 2026-12-02 `pkill -P 0`), so
    # only the command's own words are read; the threat is accident, not evasion (T-1753 A, header). Known misses:
    # the header's out-of-scope forms, `fuser -k`, python `os.kill`, a direct `prdt_cli.py resource kill` naming
    # another dispatch, a command name built by an expansion that does not spell a kill word in the command's own
    # text, a PID recorded by an earlier Bash call (`kill $PID` with no `PID=$!` in this command is denied).
    if ev.get("agent_type") not in KILL_WORKERS:
        return False
    if not (KILL_WORD.search(cmd) or KILL_WORD.search(cmd.replace("\\\n", "")) or ANSI_LETTER.search(cmd)):
        return False
    body = shell_body(cmd)
    lists = shell_token_lists(cmd)
    if lists is TOO_DEEP or lists is UNREAD:
        return True
    if lists is None:
        if kill_words_fallback(body, ev):
            return True
    else:
        for toks in lists:
            raw = [t[0] for t in toks]
            names = recorded_names(toks, body)
            for i in command_words(raw):
                i = _past_redirs(toks, i)  # `< F xargs kill`: the command word follows its redirections
                # a command name filled in at run time that spells a kill word (`"$(echo kill)" 1`, `K=kill; $K 1`)
                if unresolved(toks[i][0]) and (KILL_LETTERS.search(toks[i][0]) or os.path.basename(
                        resolve_word(toks[i][0], body) or "").lower() in KILL_NAMES):
                    return True
                call = kill_calls(toks, i)
                if call and kill_call(call[0], call[1], body, ev, names[i], call[2]):
                    return True
                if call and any(not pid_file_ok(f, names[i], body) for f in xargs_files(toks, i)):
                    return True
                if os.path.basename(toks[i][1]) == "prdt" \
                        and prdt_kill([toks[j][1] for j in call_args(toks, i)], body, ev):
                    return True
    # a PID list made by pattern · port: substitution into kill, pipe into xargs kill, a for loop over it
    flat = blank_quotes(body.replace("\n", ";"))
    if re.search(r"(?<![\w.-])kill\s+(?!-0\b)(?!-s\s+0\b)[^;&|]*(?:\$\(|`)\s*" + PID_SOURCES, flat):
        return True
    if re.search(r"(?<![\w.-])" + PID_SOURCES + r"[^;&]*\|\s*(?:sudo\s+)?xargs\b[^;&|]*(?<![\w.-])kill\b", flat):
        return True
    for m in re.finditer(r"\bfor\s+(\w+)\s+in\s+(?:\$\(|`)\s*" + PID_SOURCES, flat):
        if re.search(r"(?<![\w.-])kill\s+(?!-0\b)[^;&|]*\$\{?" + m.group(1) + r"\b", flat[m.end():]):
            return True
    return False


def kill_words_fallback(body, ev):
    """The pre-T-1739 reader (shlex words, pkill read on the raw text): used when zsh is missing or fails."""
    toks = tokens(body, comments=False)
    for i in command_words(toks):
        name, a = os.path.basename(toks[i]), args_of(toks, i)
        if name.lower() in ("pkill", "pgrep") and (name.lower() == "pkill" or name != "pgrep"):
            if "-0" not in a and not pkill_scoped(body):
                return True
            continue
        if name.lower() in KILL_NAMES and kill_call(name.lower(), [(w, w) for w in a], body, ev, None):
            return True
        if name == "prdt" and prdt_kill(a, body, ev):
            return True
    return False


def kill_target(t):
    """A kill operand as kill reads it, base 10 with a sign (`01` · `+1` = 1, `-01` = -1), or None."""
    t = t.strip()
    return int(t) if re.fullmatch(r"[+-]?\d+", t) else None


def kill_call(name, words, body, ev, loop_vars, renamed=False):
    """One kill-family call (name lowercase), its argument tokens [(raw, unquoted)]: True = deny. loop_vars None:
    the fallback reader (no raw words, pkill not read here). Signal 0 sends nothing: allowed whatever its operands.
    Otherwise a word zsh fills in at run time denies unless it is a recorded PID source (T-1752 A)."""
    a = [q for _, q in words]
    if name == "pgrep":
        if not renamed:
            return False
        name = "pkill"
    if name == "killall":
        return True
    j = 0
    if name == "kill":
        if a and a[0] in ("-s", "-n"):
            if len(a) > 1 and a[1] == "0":
                return False
            j = 2
        elif a and a[0] == "-0":
            return False
        elif a and a[0].startswith("-") and a[0] not in ("--",):
            j = 1
    if loop_vars is None:
        return name == "kill" and any(kill_target(t) in (0, 1, -1) for t in a[j:] if t != "--")
    skip, vals = pkill_parents(a, pkill_bsd()) if name == "pkill" else (False, [])
    if skip:
        return False
    if any(unresolved(r) and not recorded(q, loop_vars, body) for r, q in words):
        return True
    if name == "pkill":
        return not (vals and all(ppid_ok(v, loop_vars, body) for v in vals))
    return any(kill_target(t) in (0, 1, -1) for t in a[j:] if t != "--")


def prdt_kill(a, body, ev):
    """`prdt resource kill <dir> --dispatch <id>` (argv `a` after prdt, quotes removed): True = deny unless <dir>
    holds the worker's own `/<dispatch_id>/`."""
    if a[:2] == ["resource", "kill"]:
        live = live_dispatch(ev)
        disp, target, rest = None, None, a[2:]
        k = 0
        while k < len(rest):
            t = rest[k]
            if t == "--dispatch" and k + 1 < len(rest):
                disp, k = rest[k + 1], k + 2
                continue
            if t.startswith("--dispatch="):
                disp = t.split("=", 1)[1]
            elif not t.startswith("-") and target is None:
                target = t
            k += 1
        if not live or disp is None or target is None:
            return True
        d, t_ = resolve_word(disp, body), resolve_word(target, body)
        if d != live or t_ is None or not t_.startswith("/"):
            return True
        if (os.path.normpath(t_).rstrip("/") + "/").find(f"/{live}/") <= 0:
            return True
    return False


# ---- copy-credential (T-1461, T-1729 B)

# (name, ERE, case-insensitive): grep -E on BSD and GNU alike. Names reach the deny text; the values never do.
COPY_PATTERNS = [
    ("private-key", r"-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----", False),
    ("aws-access-key", r"(AKIA|ASIA)[0-9A-Z]{16}", False),
    ("github-token", r"gh[opusr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}", False),
    ("gitlab-token", r"glpat-[A-Za-z0-9_-]{20,}", False),
    ("slack-token", r"xox[abpr]-[A-Za-z0-9-]{10,}", False),
    ("npm-token", r"npm_[A-Za-z0-9]{36}", False),
    ("google-api-key", r"AIza[0-9A-Za-z_-]{35}", False),
    ("stripe-live-key", r"(sk|rk)_live_[0-9A-Za-z]{16,}", False),
    ("sk-api-key", r"(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}", False),
    ("url-password", r"[A-Za-z][A-Za-z0-9+.-]{0,31}://[^/@[:space:]:]+:[^/@[:space:]$]{3,}@", False),
    ("secret-literal", r'''(api[_-]?key|secret|token|passw(or)?d)[a-z0-9_]{0,31}["']?[[:space:]]*[:=][[:space:]]*["'][a-z0-9/+_.=-]{16,}["']''', True),
    ("dotenv-secret", r'''^[[:space:]]*(export[[:space:]]+)?[A-Za-z0-9_]{0,63}(KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Za-z0-9_]{0,63}=[^[:space:]$"'#]{8,}''', False),
]
# The three loose patterns: a grep hit is only a candidate; the value it caught must pass copy_value_secret here
# (read in this process, never printed). Groups (key, value); url-password: (user, password, host). Every repeat is
# bounded or ends at a character the next part needs, so each regex runs in linear time on any input.
COPY_REFINE = {
    "url-password": re.compile(r"[A-Za-z][A-Za-z0-9+.-]{0,31}://([^/@\s:]+):([^/@\s$]{3,})@([^/:\s?#]*)"),
    "secret-literal": re.compile(r'''((?:api[_-]?key|secret|token|passw(?:or)?d)[a-z0-9_]{0,31})["']?[ \t]*[:=]'''
                                 r'''[ \t]*["']([a-z0-9/+_.=-]{16,})["']''', re.I),
    "dotenv-secret": re.compile(r'''^[ \t]*(?:export[ \t]+)?([A-Za-z0-9_]{0,63}(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)'''
                                r'''[A-Za-z0-9_]{0,63})=([^\s$"'#]{8,})''', re.M),
}
# A key naming a password or secret — unless a word after that name marks a label, path or name (password_hint,
# DB_PASSWORD_FILE, secretName) — gives its value no word-list skip and no leading-`/` skip.
COPY_SECRET_KEY = re.compile(r"secret|passw(?:or)?d|pwd", re.I)
COPY_LABEL_WORDS = {"hint", "label", "placeholder", "prompt", "text", "title", "message", "msg", "help", "desc",
                    "description", "error", "errors", "field", "input", "policy", "rule", "rules", "regex", "pattern",
                    "format", "length", "len", "min", "max", "strength", "path", "file", "dir", "url", "uri", "route",
                    "link", "name", "ref", "id", "arn", "env", "var"}
COPY_PATH_EXT = re.compile(r"/[^/]*\.[A-Za-z][A-Za-z0-9]{0,4}$")
COPY_ROUTE = re.compile(r"(?:/[a-z][a-z0-9_-]*)+/?")
COPY_PLACEHOLDER = re.compile(r"your|example|changeme|change[_-]me|placeholder|dummy|xxxx|replace[_-]?me|[<>]", re.I)
COPY_WORDS = re.compile(r"[A-Za-z][A-Za-z0-9]{0,11}(?:[._-][A-Za-z][A-Za-z0-9]{0,11})+")
# Hosts where a weak or user==password URL is a local default: loopback, docker host, *.localhost, and a one-label
# name (a compose service such as `db`). `.local` (mDNS, also corporate AD domains) is not among them.
COPY_LOCAL_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "host.docker.internal"}
# Reserved names (RFC 2606 / 6761): never a real host, any password skipped.
COPY_RESERVED_TLDS = (".test", ".example", ".invalid")
COPY_RESERVED_HOSTS = {"example.com", "example.org", "example.net"}
COPY_BRACE_DEPTH = 32
COPY_CMD_WORD = re.compile(r"(?:^|[\s;&|(`/])(?:cp|rsync)(?=\s)")
COPY_WEAK_PW = {"password", "pass", "passwd", "secret", "changeme", "root", "admin", "postgres", "mysql", "user",
                "test", "guest"}
COPY_GREP = ["grep", "-Ils"]
COPY_LIST_MAX = 8
COPY_BUDGET = 15.0
COPY_FILE_MAX = 8 * 1024 * 1024
COPY_ARGV_MAX = 100000
COPY_BRACE_MAX = 256
CP_VALUED = {"-t", "-S"}
CP_LONG_VALUED = {"--target-directory", "--suffix"}
RSYNC_VALUED = set("efBMT")
RSYNC_LONG_VALUED = {"--rsh", "--rsync-path", "--filter", "--exclude", "--include", "--exclude-from", "--include-from",
                     "--files-from", "--chmod", "--chown", "--usermap", "--groupmap", "--temp-dir", "--partial-dir",
                     "--log-file", "--log-file-format", "--out-format", "--backup-dir", "--suffix", "--compare-dest",
                     "--copy-dest", "--link-dest", "--timeout", "--contimeout", "--port", "--bwlimit", "--max-size",
                     "--min-size", "--max-delete", "--block-size", "--password-file", "--modify-window",
                     "--skip-compress", "--compress-level", "--checksum-choice", "--sockopts", "--address",
                     "--write-batch", "--only-write-batch", "--read-batch", "--protocol", "--iconv", "--info", "--debug"}


class CopyUnchecked(Exception):
    """A check that cannot finish: the copy is denied as unchecked, never allowed."""


def copy_operands(name, a):
    """(sources, destination, follow) of one cp · rsync call's argument words, or None. follow: links inside a
    copied directory are copied as their targets (cp -L · rsync -L / --copy-links)."""
    pos, dest, j, opts, follow = [], None, 0, True, False
    valued = RSYNC_VALUED if name == "rsync" else set(x[1] for x in CP_VALUED)
    long_valued = RSYNC_LONG_VALUED if name == "rsync" else CP_LONG_VALUED
    while j < len(a):
        t = a[j]
        if opts and t == "--":
            opts = False
        elif opts and t.startswith("--"):
            k = t.split("=", 1)[0]
            if k == "--copy-links" or (name == "cp" and k == "--dereference"):
                follow = True
            if "=" not in t and k in long_valued:
                if k == "--target-directory" and j + 1 < len(a):
                    dest = a[j + 1]
                j += 1
            elif k == "--target-directory":
                dest = t.split("=", 1)[1]
        elif opts and t.startswith("-") and len(t) > 1:
            for n, ch in enumerate(t[1:], 1):
                if ch == "L":
                    follow = True
                if ch in valued:
                    val = t[n + 1:]
                    if not val:
                        j += 1
                        val = a[j] if j < len(a) else ""
                    if name == "cp" and ch == "t":
                        dest = val
                    break
        else:
            pos.append(t)
        j += 1
    if dest is None:
        if len(pos) < 2:
            return None
        pos, dest = pos[:-1], pos[-1]
    return (pos, dest, follow) if pos else None


def brace_expand(w, level=0):
    """Bash brace expansion of w (`{a,b}` · `{1..3}` · `{a..c}`, nested): a list of words. CopyUnchecked past
    COPY_BRACE_MAX words or COPY_BRACE_DEPTH nested levels. A `{` with no top-level `,` or valid `..` stays
    literal, as in bash."""
    if COPY_BRACE_DEPTH < level:
        raise CopyUnchecked("too many names")
    i = 0
    while True:
        s = w.find("{", i)
        if s < 0:
            return [w]
        depth, commas, e = 0, [], -1
        for k in range(s, len(w)):
            c = w[k]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    e = k
                    break
            elif c == "," and depth == 1:
                commas.append(k)
        if e < 0:
            return [w]
        inner = w[s + 1:e]
        if commas:
            parts, prev = [], s + 1
            for k in commas:
                parts.append(w[prev:k])
                prev = k + 1
            parts.append(w[prev:e])
        else:
            m = re.fullmatch(r"(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?", inner)
            c = re.fullmatch(r"([A-Za-z])\.\.([A-Za-z])", inner)
            if m:
                a, b = int(m.group(1)), int(m.group(2))
                step = abs(int(m.group(3) or 1)) or 1
                if abs(b - a) // step >= COPY_BRACE_MAX:
                    raise CopyUnchecked("too many names")
                parts = [str(x) for x in range(a, b + (1 if b >= a else -1), step if b >= a else -step)]
            elif c:
                a, b = ord(c.group(1)), ord(c.group(2))
                parts = [chr(x) for x in range(a, b + (1 if b >= a else -1), 1 if b >= a else -1)]
            else:
                i = s + 1
                continue
        out = []
        for p in parts:
            out.extend(brace_expand(w[:s] + p + w[e + 1:], level + 1))
            if COPY_BRACE_MAX < len(out):
                raise CopyUnchecked("too many names")
        return out


def copy_path(word, body, base):
    """Absolute paths a cp · rsync operand names: quotes dropped, `~` · `$HOME` and the command's own literal
    `VAR=` values substituted, braces and a glob expanded. [] when it keeps a `$`, is remote (`host:path`) or has
    no base. CopyUnchecked when braces expand past COPY_BRACE_MAX."""
    import glob
    home = os.environ.get("HOME", "")
    if word == "~" or word.startswith("~/"):
        word = home + word[1:]
    word = re.sub(r"\$\{HOME\}|\$HOME\b", lambda m: home, word)
    w = resolve_word(word, body) if "$" in word else word.replace('"', "").replace("'", "")
    if not w or (re.match(r"[^/]*:", w) and not w.startswith(("/", "."))):
        return []
    out = []
    for x in brace_expand(w):
        if not x.startswith("/"):
            if not base:
                continue
            x = os.path.join(base, x)
        x = os.path.normpath(x)
        out.extend(sorted(glob.glob(x)) or [x] if any(ch in x for ch in "*?[") else [x])
    return out


def git_top(p, cache):
    """realpath of the git work tree toplevel holding p (its nearest existing ancestor), or None."""
    d = p
    while d and not os.path.isdir(d):
        d = os.path.dirname(d) if d != "/" else ""
    if not d:
        return None
    if d not in cache:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env["GIT_OPTIONAL_LOCKS"] = "0"
        try:
            r = subprocess.run(["git", "-C", d, "rev-parse", "--show-toplevel"], capture_output=True, text=True,
                               timeout=3, env=env)
            cache[d] = os.path.realpath(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None
        except Exception:
            cache[d] = None
    return cache[d]


def copy_files(src, follow, deadline, files, unchecked):
    """Regular files under src (realpath) a copy would read, into files; what cannot be checked into unchecked as
    (path, why). Nothing is opened but a regular file over COPY_FILE_MAX, for its first 8 KB (binary test); a FIFO,
    socket or device is never opened. `.git` and `*.example` skipped; a link inside a directory followed only
    when the copy follows it."""
    import stat, time

    def one(p, st):
        if p.endswith(".example"):
            return
        if not stat.S_ISREG(st.st_mode):
            unchecked.append((p, "not a regular file"))
        elif not os.access(p, os.R_OK):
            unchecked.append((p, "unreadable"))
        elif COPY_FILE_MAX < st.st_size:
            try:
                with open(p, "rb") as fh:
                    if b"\0" in fh.read(8192):
                        return
            except OSError:
                pass
            unchecked.append((p, "too large"))
        else:
            files.append(p)

    try:
        st = os.stat(src)
    except OSError:
        return
    if not stat.S_ISDIR(st.st_mode):
        one(src, st)
        return
    for d, dirs, names in os.walk(src, followlinks=follow,
                                  onerror=lambda e: unchecked.append((e.filename or src, "unreadable"))):
        if deadline < time.time():
            raise CopyUnchecked("timed out")
        dirs[:] = [x for x in dirs if x != ".git"]
        for n in names:
            p = os.path.join(d, n)
            try:
                if os.path.islink(p) and not follow:
                    continue
                one(p, os.stat(p))
            except OSError:
                continue


def grep_l(pats, icase, paths, deadline):
    """File names grep -l finds for any of pats among paths (regular files, no recursion); never a matching
    line. CopyUnchecked when the budget runs out."""
    import time
    out = set()
    if not pats or not paths:
        return out
    cmd = COPY_GREP + (["-i"] if icase else []) + ["-E"]
    for p in pats:
        cmd += ["-e", p]
    chunk, size = [], 0
    for i, p in enumerate(paths):
        chunk.append(p)
        size += len(p) + 1
        if size < COPY_ARGV_MAX and i + 1 < len(paths):
            continue
        left = deadline - time.time()
        if left <= 0:
            raise CopyUnchecked("timed out")
        try:
            r = subprocess.run(cmd + ["--"] + chunk, capture_output=True, text=True, timeout=left,
                               stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise CopyUnchecked("timed out")
        out |= {l for l in r.stdout.split("\n") if l}
        chunk, size = [], 0
    return out


def copy_secret_key(key):
    """key names a password or secret, and no word after that name marks it a label, path or name."""
    m = COPY_SECRET_KEY.search(key or "")
    if not m:
        return False
    words = re.findall(r"[A-Z]?[a-z0-9]+|[A-Z0-9]+(?![a-z])", key[m.end():])
    return not any(x.lower() in COPY_LABEL_WORDS for x in words)


def copy_value_secret(v, secret_key=False):
    """A caught value reads as a credential: not a template, URL, placeholder, path or URL route; under a key that
    is not a password / secret name, also not a value starting `/` `.` `~` nor a dotted / dashed word list."""
    if not v or v[0] in "<{%*[$" or "://" in v or COPY_PLACEHOLDER.search(v):
        return False
    if v.startswith(("./", "../", "~/")) or COPY_PATH_EXT.search(v) or COPY_ROUTE.fullmatch(v):
        return False
    if secret_key:
        return True
    if v[0] in "./~":
        return False
    return not (COPY_WORDS.fullmatch(v) and sum(ch.isdigit() for ch in v) <= 2)


def copy_local_host(host):
    return host in COPY_LOCAL_HOSTS or host.startswith("127.") or host.endswith(".localhost") or \
        (host and "." not in host)


def copy_refined(name, f, deadline):
    """f holds a value the loose pattern name catches that reads as a credential. CopyUnchecked past deadline."""
    import time
    if deadline < time.time():
        raise CopyUnchecked("timed out")
    try:
        with open(f, "rb") as fh:
            text = fh.read(COPY_FILE_MAX + 1).decode("utf-8", "replace")
    except OSError:
        raise CopyUnchecked("unreadable")
    for n, m in enumerate(COPY_REFINE[name].finditer(text)):
        if n % 64 == 63 and deadline < time.time():
            raise CopyUnchecked("timed out")
        if name != "url-password":
            if copy_value_secret(m.group(2), copy_secret_key(m.group(1))):
                return True
            continue
        user, pw, host = m.group(1), m.group(2), m.group(3).lower()
        if host in COPY_RESERVED_HOSTS or host.endswith(COPY_RESERVED_TLDS):
            continue
        if COPY_PLACEHOLDER.search(pw) or pw[0] in "<{%*":
            continue
        if copy_local_host(host) and (pw.lower() in COPY_WEAK_PW or pw.lower() == user.lower()):
            continue
        return True
    if deadline < time.time():
        raise CopyUnchecked("timed out")
    return False


def copy_scan(files, deadline):
    """({file: [pattern names]}, [(file, why)]) for the regular files given. Any error past the grep start leaves
    every file not yet a hit unchecked."""
    hits, stage = {}, files
    try:
        plain = [p for _, p, ic in COPY_PATTERNS if not ic]
        icase = [p for _, p, ic in COPY_PATTERNS if ic]
        cand = grep_l(plain, False, files, deadline) | grep_l(icase, True, files, deadline)
        stage = sorted(cand)
        for name, p, ic in COPY_PATTERNS:
            for f in sorted(grep_l([p], ic, stage, deadline)):
                if name not in COPY_REFINE or copy_refined(name, f, deadline):
                    hits.setdefault(f, []).append(name)
    except CopyUnchecked as e:
        return hits, [(f, str(e)) for f in stage if f not in hits]
    except Exception:
        return hits, [(f, "error") for f in stage if f not in hits]
    return hits, []


def copy_credential(cmd, ev):
    """([(file, [pattern names])], [(path, why)]) for what a cp · rsync call would copy out of another git work
    tree (toplevel neither the event cwd's nor the destination's): files holding a credential pattern, and what
    could not be checked (the copy is then denied as unchecked, never allowed). A source is judged by its realpath,
    so a link to another repository's file or directory counts as that repository's. Read like kill-scope:
    comments blanked, heredoc bodies dropped, quoted text one word (T-1460 scanner)."""
    import time
    deadline = time.time() + float(os.environ.get("PRDT_COPY_BUDGET") or COPY_BUDGET)
    body = shell_body(cmd)
    toks = tokens(body, comments=False)
    cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd") else os.getcwd()
    base, cache, srcs, unchecked = cwd, {}, [], []
    cwd_top = git_top(cwd, cache)

    def foreign(p, dest_top):
        top = git_top(p, cache)
        return top and top != cwd_top and top != dest_top

    for i in command_words(toks):
        name, a = os.path.basename(toks[i]), args_of(toks, i)
        if name == "cd":
            words = [t for t in a if not t.startswith("-")]
            if not words:
                base = os.environ.get("HOME") or base
            else:
                try:
                    p = copy_path(words[0], body, base)
                except Exception:
                    p = []
                base = p[0] if len(p) == 1 and os.path.isdir(p[0]) else None
            continue
        if name not in ("cp", "rsync"):
            continue
        ops = copy_operands(name, a)
        if not ops:
            continue
        try:
            dest = copy_path(ops[1], body, base)
        except Exception:
            dest = []
        dest_top = git_top(dest[0], cache) if len(dest) == 1 else None
        for w in ops[0]:
            try:
                paths = copy_path(w, body, base)
            except Exception as e:
                why = str(e) if isinstance(e, CopyUnchecked) else "error"
                label = w if len(w) <= 120 else w[:117] + "..."
                try:
                    pre = copy_path(w.split("{", 1)[0] or ".", body, base)
                    if pre and foreign(os.path.realpath(pre[0]), dest_top):
                        unchecked.append((label, why))
                except Exception:
                    unchecked.append((label, why))
                continue
            for p in paths:
                if not os.path.lexists(p):
                    continue
                rp = os.path.realpath(p)
                if os.path.exists(rp) and foreign(rp, dest_top):
                    srcs.append((rp, ops[2]))
    files = []
    try:
        for rp, follow in srcs:
            copy_files(rp, follow, deadline, files, unchecked)
    except Exception as e:
        unchecked += [(rp, str(e) if isinstance(e, CopyUnchecked) else "error") for rp, _ in srcs]
    files = sorted(set(files))
    hits, more = copy_scan(files, deadline) if files else ({}, [])
    seen, left = set(), []
    for f, why in unchecked + more:
        if f not in seen and f not in hits:
            seen.add(f)
            left.append((f, why))
    return [(f, hits[f]) for f in sorted(hits)], left


def blank_arith(s):
    """s with every `$((…))` · `((…))` · `$[…]` span blanked: an `&` there is bitwise and, never a background
    start."""
    out, i = [], 0
    while True:
        m = re.compile(r"\$?\(\(|\$\[").search(s, i)
        if not m:
            out.append(s[i:])
            return "".join(out)
        k = m.start()
        if m.group(0) == "$[":
            e = s.find("]", k)
            e = len(s) if e < 0 else e + 1
        else:
            e = _close_paren(s, m.end() - 1)
        out.append(s[i:k])
        out.append(" " * (e - k))
        i = e


def bg_start(cmd):
    """bg-pid (T-1460): a lone `&` token ends a command (never `&&` · `|&` · `>&` · `&>`, quotes or a heredoc
    body) and the command holds no `$!`."""
    body = shell_body(cmd)
    if "$!" in body:
        return False
    body = blank_arith(body)
    toks = tokens(body, comments=False)
    for i, t in enumerate(toks):
        # shlex groups adjacent operator chars: `&` before a newline · `)` · `;` comes as one token
        if not (t[:1] == "&" and all(ch in "\n);" for ch in t[1:])):
            continue
        prev = toks[i - 1] if i else ""
        nxt = toks[i + 1] if i + 1 < len(toks) else ""
        if prev.endswith(">") or nxt.startswith(">"):
            continue
        return True
    return False


# ---- T-1768: wiki rules #15 probe-home · #21 run-all-fg · #12 derive-busy (wiki-rule-slots.md §2)
# Words are read as the shell reads them (shlex: `"claude"` · `'claude'` · `c\laude` are `claude`), through
# wrappers (`timeout 60 claude …`, `env A=1 x`, `nice -n 5 x`) and into the script a shell or `source` runs.
# Known limits, not chased: `eval`, `bash -c` · `sh -c` strings, a `$(…)` command word, `xargs`; a `\<newline>`
# splitting the command; `(export PRDT_HOME=…)` in a subshell; `PRDT_HOME="$PRDT_HOME"` (counted as a sandbox);
# run-all.sh spelled with escapes or a glob; `npx npm test`. (worktree-guard: `git add --pathspec-from-file`.)

RUN_ALL_WRAP = {   # wrapper → its options that take a separate value
    "timeout": {"-s", "--signal", "-k", "--kill-after"}, "gtimeout": {"-s", "--signal", "-k", "--kill-after"},
    "nice": {"-n", "--adjustment"}, "caffeinate": {"-t", "-w"}, "stdbuf": {"-i", "-o", "-e"},
    "env": {"-u", "--unset", "-C", "--chdir", "-S", "--split-string", "-P"}, "arch": set(),
    "sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T"},
    "nohup": set(), "exec": {"-a"}, "command": set(), "builtin": set(), "noglob": set(), "time": set(),
}
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
SHELL_VALUE = {"-o", "+o", "-O", "+O", "--rcfile", "--init-file"}
PKG_DIR = {"-C", "--dir", "--prefix"}
PKG_VALUE = {"-F", "--filter", "-w", "--workspace", "--loglevel", "--reporter"}
VITEST_ENTRY = re.compile(r"^(\S*/)?node(js|[0-9]+)?(\s+-\S*)*\s+\S*/(vitest/vitest\.mjs|\.bin/vitest)(\s|$)")

def effective(toks, i):
    """Index of the program the command word at i finally runs: past wrappers (`timeout 60 x` · `env A=1 x` ·
    `nice -n 5 x`), and for a shell or `source` · `.` the script file it runs. None when nothing is run
    (`bash -n` syntax check) or it is a string (`bash -c`, a known limit)."""
    end = i + 1 + len(args_of(toks, i))
    for _ in range(8):
        name = os.path.basename(toks[i])
        if name in RUN_ALL_WRAP:
            j, dur = i + 1, name in ("timeout", "gtimeout")
            while j < end:
                t = toks[j]
                if t == "--":
                    j += 1
                    break
                if t.startswith("-") and len(t) > 1:
                    j += 2 if t in RUN_ALL_WRAP[name] else 1
                elif ASSIGN.match(t) and name in ("env", "sudo"):
                    j += 1
                elif dur:
                    j, dur = j + 1, False
                else:
                    break
            if j >= end:
                return None
            i = j
        elif name in SHELLS:
            j = i + 1
            while j < end:
                t = toks[j]
                if t == "--":
                    j += 1
                    break
                if t in SHELL_VALUE:
                    j += 2
                elif t[:1] in "-+" and len(t) > 1:
                    if t[0] == "-" and not t.startswith("--") and ("c" in t or "n" in t):
                        return None
                    j += 2 if not t.startswith("--") and t[-1] in "oO" else 1   # `-euo pipefail`
                else:
                    break
            return j if j < end else None
        elif name in ("source", "."):
            return i + 1 if i + 1 < end else None
        else:
            return i
    return None

def merge_redirs(toks):
    """shlex splits `2>&1` into `2>` `&` `1` and `&>log` into `&` `>log`: join each back into one word, so a
    `&` left alone is a background operator."""
    out, j = [], 0
    while j < len(toks):
        t = toks[j]
        if t == "&" and out and not is_op(out[-1]) and out[-1].endswith((">", "<")) \
                and j + 1 < len(toks) and not is_op(toks[j + 1]):
            out[-1] += "&" + toks[j + 1]
            j += 2
            continue
        if t == "&" and j + 1 < len(toks) and toks[j + 1].startswith(">"):
            out.append("&" + toks[j + 1])
            j += 2
            continue
        out.append(t)
        j += 1
    return out

def segments(toks, stop):
    """The simple commands before index `stop`, each as its word list (leading keywords dropped)."""
    seg, out = [], []
    for t in toks[:stop]:
        if is_op(t):
            if seg:
                out.append(seg)
            seg = []
        elif seg or t not in KEYWORDS:
            seg.append(t)
    if seg:
        out.append(seg)
    return out

def home_assigned(toks, i, k):
    """The command at i (program at k) inherits a `PRDT_HOME=<v>` other than the real `~/.prdt`: a prefix on
    that command (`env` · a wrapper included), or an earlier `export` (a bare assignment counts only once
    `PRDT_HOME` is exported in the same call; one prefixing another command never does)."""
    s = i
    while s > 0 and not is_op(toks[s - 1]) and toks[s - 1] not in KEYWORDS:
        s -= 1
    val, exported, shell_val = None, False, None
    for seg in segments(toks, s):
        if os.path.basename(seg[0]) in ("export", "declare", "typeset"):
            ex = seg[0] == "export" or any(a.startswith("-") and "x" in a for a in seg[1:])
            for a in seg[1:]:
                if a.startswith("PRDT_HOME="):
                    shell_val = a[len("PRDT_HOME="):]
                    exported = exported or ex
                elif a == "PRDT_HOME":
                    exported = exported or ex
        elif all(ASSIGN.match(a) for a in seg):
            for a in seg:
                if a.startswith("PRDT_HOME="):
                    shell_val = a[len("PRDT_HOME="):]
    if exported:
        val = shell_val
    for t in toks[s:k]:
        if t.startswith("PRDT_HOME="):
            val = t[len("PRDT_HOME="):]
    if not val:
        return False
    real = os.path.realpath(os.path.expanduser("~/.prdt"))
    v = re.sub(r"^(\$HOME|\$\{HOME\})", "~", val)
    return os.path.realpath(os.path.expanduser(v)) != real

def probe_home(toks):
    for i in command_words(toks):
        k = effective(toks, i)
        if k is None or os.path.basename(toks[k]) != "claude":
            continue
        a = args_of(toks, k)
        agent = next((a[n + 1] for n, x in enumerate(a[:-1]) if x == "--agent"), None) \
            or next((x[len("--agent="):] for x in a if x.startswith("--agent=")), None)
        if (agent or "").startswith("prdt-") and ("-p" in a or "--print" in a) and not home_assigned(toks, i, k):
            return True
    return False

def pkg_script(tool, a, cwd):
    """`npm|pnpm run|run-script <s>` → (s, dir); `npm|pnpm test|t|tst` → ("test", dir); else (None, dir).
    `-C` · `--dir` · `--prefix <d>` move dir."""
    if tool not in ("npm", "pnpm"):
        return None, cwd
    words, j = [], 0
    while j < len(a):
        t = a[j]
        if t == "--":
            break
        if t.startswith("-"):
            key, eq, val = t.partition("=")
            if not eq and (key in PKG_DIR or key in PKG_VALUE):
                val = a[j + 1] if j + 1 < len(a) else ""
                j += 1
            if key in PKG_DIR and val and cwd:
                cwd = os.path.join(cwd, os.path.expanduser(val))
        else:
            words.append(t)
        j += 1
    if words[:1] in (["run"], ["run-script"]):
        return (words[1] if len(words) > 1 else None), cwd
    return ("test" if words[:1] in (["test"], ["t"], ["tst"]) else None), cwd

def script_runs_all(cwd, name, depth):
    """The nearest package.json above cwd: does its script `name` start run-all.sh in the foreground?"""
    d = os.path.abspath(cwd)
    while True:
        f = os.path.join(d, "package.json")
        if os.path.isfile(f):
            with open(f, encoding="utf-8", errors="replace") as fh:
                body = (json.load(fh).get("scripts") or {}).get(name)
            return isinstance(body, str) and fg_run_all(tokens(strip_heredocs(body)), d, depth + 1)
        up = os.path.dirname(d)
        if up == d:
            return False
        d = up

def fg_run_all(toks, cwd, depth=0):
    """run-all.sh started in the foreground: by name, through a wrapper, as a shell's or `source`'s script, or
    through a package script (npm/pnpm, up to 3 script levels deep) whose body does so; a `cd` before moves
    cwd. Background = its pipeline ends in a lone `&` and no later `wait` takes it back."""
    toks = merge_redirs(toks)
    words = command_words(toks)
    for n, i in enumerate(words):
        a = args_of(toks, i)
        if os.path.basename(toks[i]) == "cd":
            if cwd and a and not a[0].startswith("-"):
                cwd = os.path.join(cwd, os.path.expanduser(a[0]))
            continue
        k = effective(toks, i)
        if k is None:
            continue
        name = os.path.basename(toks[k])
        named = name == "run-all.sh"
        if not named and cwd and depth < 3:
            s, d = pkg_script(name, args_of(toks, k), cwd)
            if s:
                try:
                    named = script_runs_all(d, s, depth)
                except Exception:
                    named = False
        if not named:
            continue
        e = i + 1 + len(a)
        while e < len(toks) and toks[e] in ("|", "|&", ")"):
            e += 1
            while e < len(toks) and not is_op(toks[e]):
                e += 1
        bg = e < len(toks) and toks[e] == "&" \
            and not any(os.path.basename(toks[w]) == "wait" for w in words[n + 1:])
        if not bg:
            return True
    return False

def run_all_fg(toks, ev):
    if (ev.get("tool_input") or {}).get("run_in_background") is True:
        return False
    cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd").startswith("/") else os.getcwd()
    return fg_run_all(toks, cwd)

def suite_running():
    try:
        ps = subprocess.run(["ps", "-axo", "args="], capture_output=True, text=True, timeout=3).stdout
    except Exception:
        return False
    return any(VITEST_ENTRY.search(l.strip()) and not re.search(r"\.test\.[cm]?[jt]sx?", l) for l in ps.splitlines())

def derive_busy(toks):
    for i in command_words(toks):
        k = effective(toks, i)
        if k is None or os.path.basename(toks[k]) != "prdt":
            continue
        a = args_of(toks, k)
        words = [x for x in a if not x.startswith("-")]
        if words[:2] in (["wiki", "reindex"], ["artifacts", "sync"]) and not {"-h", "--help"} & set(a) \
                and not home_assigned(toks, i, k):
            return suite_running()
    return False

def wiki_rule_denies(cmd, ev):
    toks = tokens(strip_heredocs(cmd))
    out = []
    if probe_home(toks):
        out.append("probe-home")
    if run_all_fg(toks, ev):
        out.append("run-all-fg")
    if derive_busy(toks):
        out.append("derive-busy")
    return out

def judge_pre(cmd):
    out = []
    body = strip_heredocs(cmd)
    toks = tokens(body)
    cmds = [toks[i] for i in command_words(toks)]
    darwin = platform.system() == "Darwin"
    if darwin and sed_bad(toks) and bsd_sed():
        out.append("sed-bsd")
    pat = pgrep_pattern(toks)
    if pat is not None and sibling_pgrep(pat):
        out.append("pgrep-self")
    if "timeout" in cmds and not has_timeout():
        out.append("timeout-missing")
    if darwin and "log" in cmds:
        out.append("log-builtin")
    if find_root(toks):
        out.append("find-root")
    notes = []
    shell = os.path.basename(os.environ.get("CLAUDE_CODE_SHELL") or os.environ.get("SHELL", ""))
    if shell == "zsh":
        if path_var(toks):
            out.append("zsh-path-var")
        deny, note = word_split(toks, body)
        if deny:
            out.append("zsh-word-split")
        elif note:
            notes.append("zsh-word-split")
    return out, notes

try:
    main()
except Exception:
    pass
PYEOF

printf '%s' "$payload" | python3 -I -c "$PY" "$notes" 2>/dev/null
exit 0
