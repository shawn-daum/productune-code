#!/usr/bin/env bash
# prdt — Bash tool-time notes (T-1639, T-1730 B).
# Registered (hook-manifest.json) three times, matcher `Bash`, each with a handler
# `if` (permission-rule filter, best-effort per the official hooks docs):
#   PreToolUse          if Bash(*)      → deny with the rule line when a command
#                                         is about to hit a shell footgun
#   PostToolUse         if Bash(npx *)  → additionalContext (npx-tsc)
#   PostToolUseFailure  if Bash(*)      → additionalContext (glob-nomatch, npx-tsc)
# Exercised by test/scripts/tool-notes-hook.test.ts spawning it.
#
# Decision table: docs/productune/artifacts/v1.18/wiki-rule-moves-1.md §2 + §3.
# WORDING lives in ONE place: $PRDT_HOME/discipline/tool-notes/bash.md — the
# `> ` lines of the section named after each rule. This file holds no copy of
# any rule text; a missing file or section means that rule stays silent.
#
# Cost: `Bash(*)` spawns this hook on every Bash call, so a fork-0 bash `case`
# on the command text drops every command holding none of the trigger words
# (sed · pgrep · timeout · log · find / — and, only when the Bash tool's shell
# is zsh, a word starting with `=` · path= · GID= · `in|run|env $VAR`) before
# python3 starts. Post events pass only on the two output markers. Any failure
# fails OPEN: exit 0, no output.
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
  # The command's JSON-escaped text: from `"command":"` to the next `","` (an
  # over-long cut only adds text, so it can only send more calls to python3).
  case "$payload" in
    *'"command":"'*)  c="${payload#*\"command\":\"}" ;;
    *'"command": "'*) c="${payload#*\"command\": \"}" ;;
    *) exit 0 ;;
  esac
  c="${c%%\",\"*}"
  # An escaped newline separates commands; a tab is whitespace.
  c="${c//\\n/;}"
  c="${c//\\t/ }"
  sh_name="${CLAUDE_CODE_SHELL:-$SHELL}"; sh_name="${sh_name##*/}"
  hit=
  case "$c" in
    *pgrep*|*timeout[[:space:]]*|*'find /'*) hit=1 ;;
    sed[[:space:]]*|*[^[:alnum:]_.-]sed[[:space:]]*) hit=1 ;;
    log[[:space:]]*|*[\;\&\|\(]log[[:space:]]*|*[\;\&\|\(][[:space:]]log[[:space:]]*|*[\;\&\|\(][[:space:]][[:space:]]log[[:space:]]*) hit=1 ;;
  esac
  if [ -z "$hit" ] && [ "$sh_name" = zsh ]; then
    case "$c" in
      =*|*[[:space:]\;]=*|*path=*|*'path in'*|*GID=*) hit=1 ;;
      *'$'*)
        case "$c" in
          *[[:space:]]in[[:space:]]*|*run[[:space:]]*|*env[[:space:]]*) hit=1 ;;
        esac ;;
    esac
  fi
  [ -n "$hit" ] || exit 0
fi

command -v python3 >/dev/null 2>&1 || exit 0
notes="${PRDT_HOME:-$HOME/.prdt}/discipline/tool-notes/bash.md"
[ -f "$notes" ] || exit 0

PY=$(cat <<'PYEOF'
import json, os, re, shlex, subprocess, sys, platform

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
        hits = [h for h in judge_pre(cmd) if h in texts]
        if hits:
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": "[prdt tool-note] " + "\n".join(texts[h] for h in hits)}}))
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

PUNCT = ";&|()\n"

def is_op(t):
    return t != "" and all(ch in PUNCT for ch in t)

def strip_heredocs(cmd):
    """Drop heredoc bodies: their lines are data for the reading program, never
    words of the Bash tool's own shell."""
    lines = cmd.split("\n")
    out, i = [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        for m in re.finditer(r"<<(-?)\s*(['\"]?)([A-Za-z_][\w.-]*)\2", line):
            if line[m.start():m.start() + 3] == "<<<":
                continue
            dash, tag = m.group(1), m.group(3)
            while i < len(lines):
                body = lines[i]
                i += 1
                if (body.lstrip("\t") if dash else body) == tag:
                    break
    return "\n".join(out)

def strip_quotes(s):
    return re.sub(r"'[^']*'|\"(?:\\.|[^\"\\])*\"", "''", s)

def tokens(cmd):
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=PUNCT)
        lx.whitespace_split = True
        lx.whitespace = " \t\r"
        return list(lx)
    except ValueError:
        return cmd.split()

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

def sed_bad(toks):
    for i, t in enumerate(toks):
        if os.path.basename(t) != "sed":
            continue
        bad, script, j = False, None, i + 1
        while j < len(toks) and not is_op(toks[j]):
            a = toks[j]
            if a == "--in-place" or a.startswith("--in-place="):
                bad = True
            elif re.fullmatch(r"-[A-Za-z]*i", a):
                if j + 1 >= len(toks) or toks[j + 1] != "":
                    bad = True
                else:
                    j += 1
            elif a in ("-e", "-f"):
                j += 1
                if j < len(toks) and a == "-e":
                    script = toks[j]
            elif a.startswith("-") and a != "-":
                pass
            elif script is None:
                script = a
            j += 1
        if script is not None:
            if "\\b" in script or "\n" in script or any(ord(ch) > 127 for ch in script):
                bad = True
            if re.search(r"(^|[/;0-9$}])\s*[aic]\s+[^\\\s]", script):
                bad = True
        if bad:
            return True
    return False

def pgrep_self(toks):
    for i, t in enumerate(toks):
        if os.path.basename(t) != "pgrep":
            continue
        full, pat, j = False, None, i + 1
        while j < len(toks) and not is_op(toks[j]):
            a = toks[j]
            if re.fullmatch(r"-[A-Za-z]*f[A-Za-z]*", a):
                full = True
            elif not a.startswith("-") and pat is None:
                pat = a
            j += 1
        if full and pat is not None and "[" not in pat:
            return True
    return False

def judge_pre(cmd):
    out = []
    body = strip_heredocs(cmd)
    toks = tokens(body)
    bare = strip_quotes(body)
    darwin = platform.system() == "Darwin"
    if darwin and sed_bad(toks) and bsd_sed():
        out.append("sed-bsd")
    if pgrep_self(toks):
        out.append("pgrep-self")
    if re.search(r"(^|[\s;&|(])timeout\s", bare) and not has_timeout():
        out.append("timeout-missing")
    if darwin and re.search(r"(^|[;&|(\n])\s*log\s", bare):
        out.append("log-builtin")
    if re.search(r"(^|[\s;&|(])find\s+/(\s|$|[;&|)])", bare):
        out.append("find-root")
    shell = os.path.basename(os.environ.get("CLAUDE_CODE_SHELL") or os.environ.get("SHELL", ""))
    if shell == "zsh":
        z = re.sub(r"\(\([^()]*\)\)", "", bare)
        if "[[" not in z and re.search(r"(^|\s)=[^\s=]*=|(^|\s)==?\S|\[\s[^\]]*\s==\s", z):
            out.append("zsh-equals")
        if re.search(r"(^|[\s;&|(])(for\s+(path|GID)\s+in|path=|GID=)", z):
            out.append("zsh-path-var")
        for m in re.finditer(r"for\s+\w+\s+in\s+\$\{?(\w+)\}?\s*(?:[;\n]|$)|\b(?:run|env)\s+\$\{?(\w+)", z):
            v = m.group(1) or m.group(2)
            if not re.search(r"(^|[\s;&(])" + re.escape(v) + r"\+?=\(", z):
                out.append("zsh-word-split")
                break
    return out

try:
    main()
except Exception:
    pass
PYEOF
)

printf '%s' "$payload" | python3 -c "$PY" "$notes" 2>/dev/null
exit 0
