#!/usr/bin/env bash
# prdt — a pending user choice written into a work ticket, refused once at the write (T-1836, decision T-1839 = B).
# Registered (hook-manifest.json) on PreToolUse, matcher `Write|Edit|MultiEdit|Bash`, its own entry;
# exercised by test/scripts/pending-choice-gate.test.ts (judgement pieces: test/scripts/pending-choice-matcher.test.ts).
#
# WHY: po/unticketed-question, 7th recurrence (T-985 · T-1114 · T-1182 · T-1493 · T-1560 · story-studio
# T-STR-126/128): the PO leaves the user's choice only in a work ticket's log/body (「No.5/No.6 forks pending
# 션님」), no open `type: decision` ticket carries it, `dec` stays empty. A wording-only matcher (313f8707)
# failed QA d-v119-t1836-qa1 both ways (14/35 real refusals false, 15/28 pending lines slipped), so B:
#
# RULE: a `prdt-po` call (agent_type, exact key) that writes a ticket under docs/**/tickets/** — the lines a
# Write · Edit · MultiEdit adds, or the TEXT a Bash command writes into a ticket (prdt_lanes.bash_ticket_writes:
# echo · printf · heredoc · tee · awk · sed -i replacement · python string literals · a file then mv'd onto the
# ticket, minus lines the ticket already holds; never the command line, so grep · wc · sed deletions write
# nothing) — goes through (1) a broad pre-filter per body line: pending wording, or the user named in the
# shape of a choice or a wait (prdt_lanes.pc_candidates), (2) minus lines naming an open decision id of that version folder (that line
# only), (3) a haiku judge on what is left (prdt_lanes.pc_judge, `claude -p`, chunks of 6 lines side by side,
# one 5 s cap counted from the hook's start), told the version's open decisions. A frame placeholder — one
# parenthesized line under `### 목적` · `### 확인` (「- (확인 대기)」) — never reaches the judge. A line the judge calls pending → deny ONCE; the identical write again passes (marker
# $PRDT_HOME/run/pending-choice/<session>.<sha256 of the judged lines>, tooling-owned run/, claimed O_EXCL,
# checked before the judge so the retry costs no call). A decision ticket, an `assignee: user` ticket (it
# waits on the user in its own lane), a non-PO session, a non-ticket file, a command that opens a decision
# ticket: no deny.
# FAILS OPEN, no output: prdt_lanes import or any error · ticket or version folder unreadable · no `claude` ·
# judge error, error result (no credentials), unreadable answer · marker unwritable. At the cap, chunks
# not answered pass; lines an answered chunk judged pending are still refused. A judge that could not
# answer (no claude · timeout · error · unreadable) appends one line — UTC time + that reason class, no
# ticket text — to $PRDT_HOME/run/pending-choice-judge.log (T-1862, prdt_lanes.pc_judge_fail_log).
#
# LATENCY: every PreToolUse Write/Edit/MultiEdit/Bash of every session. Bash builtins only, no fork, until a
# call is the PO's and mentions `tickets/` (Bash: with a write shape); then python3 (~50 ms); the judge
# (~3 s) only when a pre-filtered line is left.

set +e
[ "${PRDT_PENDING_CHOICE:-}" = off ] && exit 0
IFS= read -r -d '' EV 2>/dev/null
[ -n "$EV" ] || exit 0
case "$EV" in
  *'"agent_type":"prdt-po"'*|*'"agent_type": "prdt-po"'*) ;;
  *) exit 0 ;;
esac
case "$EV" in
  *'"tool_name":"Write"'*|*'"tool_name": "Write"'*|*'"tool_name":"Edit"'*|*'"tool_name": "Edit"'*|\
  *'"tool_name":"MultiEdit"'*|*'"tool_name": "MultiEdit"'*) ;;
  *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
    case "$EV" in *'>'*|*tee*|*sed*|*perl*|*python*|*node*|*ruby*|*write*) ;; *) exit 0 ;; esac ;;
  *) exit 0 ;;
esac
case "$EV" in *tickets*) ;; *) exit 0 ;; esac
command -v python3 >/dev/null 2>&1 || exit 0
PC_HOOK_DIR=${BASH_SOURCE[0]%/*}
[ "$PC_HOOK_DIR" = "${BASH_SOURCE[0]}" ] && PC_HOOK_DIR=.
PRDT_PC_HOOKS="$PC_HOOK_DIR" PRDT_EVENT_JSON="$EV" python3 -I - 2>/dev/null <<'PYEOF'
import hashlib, json, os, re, sys, time


def main():
    t0 = time.monotonic()
    ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
    if not isinstance(ev, dict) or ev.get("agent_type") != "prdt-po":
        return
    hooks = os.environ.get("PRDT_PC_HOOKS", ".")
    L = None
    for c in (os.path.join(hooks, "..", "bin"), os.path.join(hooks, "..")):
        if os.path.isfile(os.path.join(c, "prdt_lanes.py")):
            sys.path.insert(0, os.path.realpath(c))
            import prdt_lanes as L
            break
    if L is None:
        return
    tool = ev.get("tool_name")
    tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
    cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd", "").startswith("/") else os.getcwd()

    def current(p):   # the ticket's text now; "" for a new file; None = unreadable (fail open)
        if not os.path.lexists(p):
            return ""
        try:
            return L.read_ticket_text(p)
        except Exception:
            return None

    targets = []   # (ticket path, text now, text after the write as far as known, added lines)
    if tool in ("Write", "Edit", "MultiEdit"):
        fp = tin.get("file_path")
        if not isinstance(fp, str) or not fp:
            return
        fp = os.path.normpath(fp if fp.startswith("/") else os.path.join(cwd, fp))
        if not L._PC_TICKET_PATH_RE.search(fp):
            return
        cur = current(fp)
        if cur is None:
            return
        if tool == "Write":
            after = tin.get("content") if isinstance(tin.get("content"), str) else ""
            have = set(cur.split("\n"))
            targets.append((fp, cur, after, [ln for ln in after.split("\n") if ln not in have]))
        else:
            edits = tin.get("edits") if tool == "MultiEdit" else [tin]
            after, add = cur, []
            for e in edits if isinstance(edits, list) else []:
                if not isinstance(e, dict):
                    continue
                old = e.get("old_string") if isinstance(e.get("old_string"), str) else ""
                new = e.get("new_string") if isinstance(e.get("new_string"), str) else ""
                have = set(old.split("\n"))
                add += [ln for ln in new.split("\n") if ln not in have]
                after = after.replace(old, new, 1) if old and old in after else after + "\n" + new
            targets.append((fp, cur, after, add))
    elif tool == "Bash":
        for p, lines in L.bash_ticket_writes(tin.get("command"), cwd):
            cur = current(p)
            if cur is None:
                return
            have = set(cur.split("\n"))   # text written = the new file minus the old (awk … > tmp && mv tmp T-1.md)
            lines = [ln for ln in lines if ln not in have]
            targets.append((p, cur, cur.rstrip("\n") + "\n" + "\n".join(lines), lines))
    if not targets:
        return

    judged = []
    for p, cur, after, add in targets:
        fm, _ = L.parse_frontmatter_text(after if tool == "Write" else cur)
        if fm.get("type") == "decision" or fm.get("assignee") == "user":
            continue   # a user ticket already waits on the user in its own lane (waits_on_user_now)
        cands = L.pc_candidates(add, after)
        if not cands:
            continue
        decs = L.open_decisions_in(os.path.dirname(p))
        if decs is None:
            return
        cands = L.pc_uncarried(cands, decs)
        if cands:
            judged.append((p, fm, cands, decs))
    if not judged:
        return

    sid = ev.get("agent_id") or ev.get("session_id") or ""
    key = re.sub(r"[^A-Za-z0-9_.-]", "_", str(sid))[:120]
    if not key:
        return
    flat = [re.sub(r"\s+", " ", c["line"].strip()) for _, _, cands, _ in judged for c in cands]
    mdir = os.path.join(os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt"), "run", "pending-choice")
    marker = os.path.join(mdir, "%s.%s" % (key, hashlib.sha256("\n".join(flat).encode("utf-8")).hexdigest()[:16]))
    if os.path.lexists(marker):
        return   # this write was refused once already: it goes through
    pending, why = [], []
    for p, fm, cands, decs in judged:   # one cap for the whole call, counted from the hook's start
        left = t0 + L.PC_JUDGE_TIMEOUT_S - time.monotonic()
        if left <= 0:
            why.append("timeout")
            break
        base = os.path.basename(p)
        got = L.pc_judge(cands, decs, str(fm.get("id") or base[:-3]), timeout=left, why=why)
        if got is not None:   # None: this ticket's lines pass (fail open)
            pending += [cands[i]["line"] for i in got[0]]
    if why:   # T-1862: the fail-open leaves one line (time + reason class, no ticket text)
        L.pc_judge_fail_log(why[0])
    if not pending:
        return
    os.makedirs(mdir, mode=0o700, exist_ok=True)
    os.close(os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
    try:   # prune markers older than 14 days
        cut = time.time() - 14 * 86400
        for n in os.listdir(mdir):
            q = os.path.join(mdir, n)
            if os.path.getmtime(q) < cut:
                os.unlink(q)
    except Exception:
        pass
    line = re.sub(r"\s+", " ", pending[0].strip())
    line = line if len(line) <= 120 else line[:119] + "…"
    # WORDING: draft — designer inject-edit owns it (moments/rule-text).
    reason = ("[prdt pending choice] Not written: «%s» waits on the user with no open decision ticket. "
              "Run `prdt tickets options <id of this ticket>`, then write the line again naming the decision id it prints.") % line
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                             "permissionDecisionReason": reason}}, ensure_ascii=False))


try:
    main()
except BaseException:
    pass
PYEOF
exit 0
