#!/usr/bin/env bash
# prdt — a pending user choice written into a work ticket, refused once at the write (T-1836).
# Registered (hook-manifest.json) on PreToolUse, matcher `Write|Edit|MultiEdit|Bash`, its own entry;
# exercised by test/scripts/pending-choice-gate.test.ts (judgement: test/scripts/pending-choice-matcher.test.ts).
#
# WHY: po/unticketed-question, 7th recurrence (T-985 · T-1114 · T-1182 · T-1493 · T-1560 · story-studio
# T-STR-126/128): the PO leaves the user's choice only in a work ticket's log/body (「No.5/No.6 forks pending
# 션님」), no open `type: decision` ticket carries it, `dec` stays empty. Every earlier fix relied on the PO
# reading a rule, or read chat question shapes; this one reads the write itself.
#
# RULE: a `prdt-po` call (agent_type, exact key) that writes a ticket under docs/**/tickets/** — Write · Edit ·
# MultiEdit of that path (the lines it adds), or a Bash command whose text names a ticket file and has a
# write shape (the command's lines: heredoc bodies and quoted strings included) — is denied ONCE when one of
# those lines leaves a user choice pending (prdt_lanes.pending_choice_line) and no open unanswered decision
# ticket in that ticket's version folder carries it (prdt_lanes.uncarried_pending_choices). A decision ticket,
# a non-PO session, a non-ticket file: no deny. The identical write again passes: a marker
# $PRDT_HOME/run/pending-choice/<session>.<sha256 of the flagged lines> (tooling-owned run/), claimed O_EXCL.
# Accepted gaps: a Bash target the text does not name (`f=$(ls */$t.md)`) is not read; an Edit's added lines
# are those of new_string absent from old_string.
#
# LATENCY: every PreToolUse Write/Edit/MultiEdit/Bash of every session. Bash builtins only, no fork, until a
# call is the PO's, mentions `tickets/`, and carries a pending word (or a JSON \u escape). Fails OPEN.

set +e
IFS= read -r -d '' EV 2>/dev/null
[ -n "$EV" ] || exit 0
case "$EV" in
  *'"agent_type":"prdt-po"'*|*'"agent_type": "prdt-po"'*) ;;
  *) exit 0 ;;
esac
case "$EV" in
  *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*|*'"tool_name":"Write"'*|*'"tool_name": "Write"'*|\
  *'"tool_name":"Edit"'*|*'"tool_name": "Edit"'*|*'"tool_name":"MultiEdit"'*|*'"tool_name": "MultiEdit"'*) ;;
  *) exit 0 ;;
esac
case "$EV" in *tickets*) ;; *) exit 0 ;; esac
shopt -s nocasematch
case "$EV" in
  *pending*|*await*|*waiting*|*open:*|*decide*|*'fork to'*|*'forks to'*|*'fork for'*|*'\u'*|\
  *대기*|*기다리*|*기다림*|*물음*|*여쭘*|*여쭤*|*미정*|*정함*|*'답 필요'*|*'답필요'*|*받아야*|*'확인 요청'*|*'확인 필요'*|*'확인요청'*|*'확인필요'*|*'confirm'*) ;;
  *) exit 0 ;;
esac
shopt -u nocasematch
command -v python3 >/dev/null 2>&1 || exit 0
PC_HOOK_DIR=${BASH_SOURCE[0]%/*}
[ "$PC_HOOK_DIR" = "${BASH_SOURCE[0]}" ] && PC_HOOK_DIR=.
PRDT_PC_HOOKS="$PC_HOOK_DIR" PRDT_EVENT_JSON="$EV" python3 -I - <<'PYEOF'
import hashlib, json, os, re, sys, time

try:
    ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
except Exception:
    sys.exit(0)
if not isinstance(ev, dict) or ev.get("agent_type") != "prdt-po":
    sys.exit(0)
hooks = os.environ.get("PRDT_PC_HOOKS", ".")
L = None
for c in (os.path.join(hooks, "..", "bin"), os.path.join(hooks, "..")):
    if os.path.isfile(os.path.join(c, "prdt_lanes.py")):
        sys.path.insert(0, os.path.realpath(c))
        try:
            import prdt_lanes as L
        except Exception:
            L = None
        break
if L is None:
    sys.exit(0)

tool = ev.get("tool_name")
tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd", "").startswith("/") else os.getcwd()
TICKET_MD = re.compile(r"(?:\A|/)docs/(?:[^/]+/)*tickets/[^/]+/[^/]+\.md\Z")
TOKEN = re.compile(r"""[^\s'"<>|;&()=`]*T-(?:[A-Z]{1,8}-)?\d{1,6}\.md""")
CD = re.compile(r"""(?:^|[;&|(]\s*|\bthen\s+|\bdo\s+)cd\s+(['"]?)([^\s'";&|)]+)\1""", re.M)
WRITE = re.compile(r""">>|(?<![0-9&<>])>(?![&>])|\btee\b|\bsed\s+-i|\bperl\s+-\w*i|\.write(?:_text)?\(|open\([^)]*['"][wa]""")


def norm(p, base):
    return os.path.normpath(p if p.startswith("/") else os.path.join(base, p))


def lines_added(old, new):
    have = set((old or "").splitlines())
    return [ln for ln in (new or "").splitlines() if ln not in have]


def read(p):
    try:
        return L.read_ticket_text(p)
    except (OSError, UnicodeDecodeError):
        return ""


targets = []   # (ticket path, its text after the write as far as known, lines to judge)
if tool in ("Write", "Edit", "MultiEdit"):
    fp = tin.get("file_path")
    if not isinstance(fp, str) or not fp:
        sys.exit(0)
    fp = norm(fp, cwd)
    if not TICKET_MD.search(fp):
        sys.exit(0)
    cur = read(fp)
    if tool == "Write":
        new = tin.get("content") if isinstance(tin.get("content"), str) else ""
        targets.append((fp, new, lines_added(cur, new)))
    else:
        edits = tin.get("edits") if tool == "MultiEdit" else [tin]
        add = []
        for e in edits if isinstance(edits, list) else []:
            if isinstance(e, dict):
                add += lines_added(e.get("old_string") if isinstance(e.get("old_string"), str) else "",
                                   e.get("new_string") if isinstance(e.get("new_string"), str) else "")
        targets.append((fp, cur, add))
elif tool == "Bash":
    cmd = tin.get("command")
    if not isinstance(cmd, str) or not WRITE.search(cmd):
        sys.exit(0)
    bases = [cwd] + [norm(m.group(2), cwd) for m in CD.finditer(cmd) if "$" not in m.group(2) and not m.group(2).startswith("~")]
    seen, lines = set(), cmd.splitlines()
    for tok in TOKEN.findall(cmd):
        for b in bases:
            p = norm(tok, b)
            if p not in seen and TICKET_MD.search(p) and os.path.isfile(p):
                seen.add(p)
                targets.append((p, read(p), lines))
                break
else:
    sys.exit(0)

flagged = []
for p, text, add in targets:
    if add:
        for ln in L.uncarried_pending_choices(p, add, text):
            if ln not in flagged:
                flagged.append(ln)
if not flagged:
    sys.exit(0)

sid = ev.get("agent_id") or ev.get("session_id") or ""
key = re.sub(r"[^A-Za-z0-9_.-]", "_", str(sid))[:120]
if not key:
    sys.exit(0)
mdir = os.path.join(os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt"), "run", "pending-choice")
digest = hashlib.sha256("\n".join(re.sub(r"\s+", " ", l.strip()) for l in flagged).encode("utf-8")).hexdigest()[:16]
marker = os.path.join(mdir, f"{key}.{digest}")
try:
    os.makedirs(mdir, mode=0o700, exist_ok=True)
    fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
except Exception:
    sys.exit(0)   # already refused once this session (or unwritable: fail open)
try:   # prune markers older than 14 days
    cut = time.time() - 14 * 86400
    for n in os.listdir(mdir):
        q = os.path.join(mdir, n)
        if os.path.getmtime(q) < cut:
            os.unlink(q)
except Exception:
    pass

# WORDING: draft — designer inject-edit owns it (moments/rule-text). %s = the first flagged line, trimmed.
REASON = ("[prdt pending choice] Not written: «%s» waits on the user, no open decision ticket carries it. "
          "Open one with `prdt tickets new --type decision` and name its id on the line; the same write again goes through.")
line = re.sub(r"\s+", " ", flagged[0].strip())
line = line if len(line) <= 120 else line[:119] + "…"
print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                         "permissionDecisionReason": REASON % line}}, ensure_ascii=False))
PYEOF
exit 0
