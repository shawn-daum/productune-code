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
#              (not `--check` / `--dry-run`), or a command naming a tickets `.md` path with a write
#              operator (`>`, tee, sed -i, perl -i, mv, cp, an interpreter). The PostToolUse moment judges the
#              changed FILES after the call; before it, only the command text exists — a Bash that writes a
#              ticket any other way is not caught here.
#   docs-write Write · Edit · MultiEdit under `docs/**`, tickets excluded (the docs-write moment's own split).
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

mo_id=""
case "$EV" in
  *'"agent_id"'*) mo_id=${EV#*'"agent_id":'}; mo_id=${mo_id#' '}; mo_id=${mo_id#'"'}; mo_id="a-${mo_id%%'"'*}" ;;
  *'"session_id"'*) mo_id=${EV#*'"session_id":'}; mo_id=${mo_id#' '}; mo_id=${mo_id#'"'}; mo_id="s-${mo_id%%'"'*}" ;;
esac
mo_id=${mo_id:0:120}; mo_id=${mo_id//[^A-Za-z0-9_.-]/_}
[ -n "${mo_id#?-}" ] || exit 0
MO_HOME="${PRDT_HOME:-$HOME/.prdt}"
MO_DIR="$MO_HOME/run/moment-overrides"
mo_left=""
for m in $mo_cand; do
  [ -e "$MO_DIR/$mo_id.$m" ] || mo_left="$mo_left $m"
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
  IFS= read -r -d '' body < "$1" 2>/dev/null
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
PRDT_MO_DIR="$MO_DIR" PRDT_MO_KEY="$mo_id" PRDT_MO_WANT="$mo_want" PRDT_MO_HOOKS="$MO_HOOK_DIR" PRDT_MO_CWD="$mo_cwd" \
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
# Bash: the ticket writers of the CLI, or a tickets .md path named with a write operator
TICKET_CLI = re.compile(r"\bprdt\s+tickets\s+(?:new|fmt|options|carry)\b")
TICKET_ARG = re.compile(r"docs/(?:[^/\s'\"]+/)*tickets/[^\s'\";|&<>]*\.md")
WRITE_OP = re.compile(r"(?<![<>&\d-])>(?!&)|\btee\b|\bsed\s+-i|\bperl\s+-[a-z]*i|\bmv\b|\bcp\b|\bpython3?\b|\bnode\b")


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
        return "docs-write" if "/docs/" in fp + "/" else None
    if tool == "Bash":
        cmd = tin.get("command")
        if not isinstance(cmd, str):
            return None
        for m in TICKET_CLI.finditer(cmd):
            seg = re.split(r"&&|\|\||[;|\n]", cmd[m.start():], maxsplit=1)[0]
            if not re.search(r"(?:^|\s)--(?:check|dry-run|help)\b|(?:^|\s)-h\b", seg):
                return "ticket"
        if TICKET_ARG.search(cmd) and WRITE_OP.search(re.sub(r"\d*>&\d*-?|[12]?>\s*/dev/null", " ", cmd)):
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


def mark():
    try:
        os.makedirs(mdir, mode=0o700, exist_ok=True)
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        os.close(fd)
    except Exception:
        return False
    try:   # prune markers older than 14 days (one empty file per session and moment)
        cut = time.time() - 14 * 86400
        for n in os.listdir(mdir):
            p = os.path.join(mdir, n)
            if os.path.getmtime(p) < cut:
                os.unlink(p)
    except Exception:
        pass
    return True


if not blocks:
    mark()   # the marked text bound to nothing renderable: it rides the session start; stop looking
    sys.exit(0)

FALLBACK = ("[prdt moment {moment}] Not run yet: this step's override lines arrive before its first write, "
            "once. Apply them, then make the same call again.")
lead = None
for cand in (os.path.join(hooks, "..", "bin", "prdt-messages.json"), os.path.join(hooks, "..", "prdt-messages.json")):
    try:
        with open(cand, encoding="utf-8") as f:
            t = (json.load(f).get("en") or {}).get("hooks.moment-overrides.deny")
        if isinstance(t, str) and "{moment}" in t:
            lead = t
            break
    except Exception:
        continue
if not mark():
    sys.exit(0)   # a parallel call of the same session claimed the deny
print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                         "permissionDecisionReason": "\n".join(
                                             [(lead or FALLBACK).replace("{moment}", moment)] + blocks)}},
                 ensure_ascii=False))
PYEOF
exit 0
