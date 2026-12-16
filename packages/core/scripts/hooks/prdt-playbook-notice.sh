#!/usr/bin/env bash
# prdt — playbook-unopened notice (T-1797). Registered (hook-manifest.json) on PreToolUse, matcher
# `Edit|Write|MultiEdit|NotebookEdit|Bash`; exercised by test/scripts/playbook-notice-hook.test.ts.
#
# WHY (T-1794, docs/productune/artifacts/v1.18/playbook-read-rate.md): default playbooks are named in
# `playbooks_run` but their bodies are not opened (implement 0/12, smoke without grill 0/39), and no hook
# injects a playbook body. User decision T-1796 「c」: one notice at the first write, never a block.
#
# RULE: a `prdt-developer` / `prdt-qa` session (Agent-spawned: agent_type + agent_id; `claude --agent`:
# agent_type, no agent_id) whose transcript shows no Read / Bash read of a file under
# `discipline/<persona>/playbooks/` (an `_`-prefixed menu such as `_index.md` is not a body) gets ONE
# PreToolUse additionalContext naming that persona's default playbook by absolute path, on its first
#   developer · qa: Edit · Write · MultiEdit · NotebookEdit, or a Bash command that is not read-only
#   (a redirect or heredoc write, tee, sed -i, a test run, …). Bash counts for developer too: in case C-054
#   (QA graded 2026-12-14) 6/6 developer samples wrote src and tests only with `cat >> f <<'EOF'` + npm test
#   in one Bash call, so an Edit/Write-only trigger fired 0/3.
# Default: developer implement.md (plan-first.md when `[ctx]` risk_flags is non-empty); qa smoke.md
# (grill.md when non-empty). `[ctx]` = the first user message of the session transcript. Never a deny.
# At most once per session: a marker under $PRDT_HOME/run/playbook-notice/ (tooling-owned run/, as
# prdt-call-governor.sh's run/call-governor/), written when the notice is sent OR when a playbook is
# found opened, so the transcript is scanned at most until then.
#
# TIMING (observed in a worker transcript, 2026-11-17, PreToolUse context of prdt-call-governor.sh): the
# harness records the PreToolUse additionalContext before the tool runs, but the model reads it in the next
# request together with that call's tool_result — i.e. after this first write has already happened.
#
# LATENCY: fires on every write-tool and Bash call of every session. The cheap path is bash builtins only,
# no fork: not developer/qa → exit; marker present → exit. Only the call that may
# notify starts python3 (transcript scan).
#
# Fails OPEN everywhere (python3 missing, unparsable event, no transcript yet): silence, no marker.

set +e
LC_ALL=C
IFS= read -r -d '' EV 2>/dev/null
[ -n "$EV" ] || exit 0

# Leftmost occurrence: the real top-level keys precede tool_input in the payload. A forged key only
# misroutes to python, which re-reads every value structurally.
case "$EV" in *'"agent_type"'*) ;; *) exit 0 ;; esac
pn_at=${EV#*'"agent_type":'}; pn_at=${pn_at#' '}; pn_at=${pn_at#'"'}; pn_at=${pn_at%%'"'*}
case "$pn_at" in
  prdt-developer|prdt-qa) ;;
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
PN_DIR="${PRDT_HOME:-$HOME/.prdt}/run/playbook-notice"
[ -n "$sm_id" ] && [ -e "$PN_DIR/$sm_id" ] && exit 0
command -v python3 >/dev/null 2>&1 || exit 0

PN_HOOK_DIR=${BASH_SOURCE[0]%/*}
[ "$PN_HOOK_DIR" = "${BASH_SOURCE[0]}" ] && PN_HOOK_DIR=.
PRDT_PN_DIR="$PN_DIR" PRDT_PN_HOOKS="$PN_HOOK_DIR" PRDT_EVENT_JSON="$EV" python3 -I - <<'PYEOF'
import json, os, re, sys, time

try:
    ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
except Exception:
    sys.exit(0)
if not isinstance(ev, dict):
    sys.exit(0)

PERSONAS = {"prdt-developer": "developer", "prdt-qa": "qa"}
DEFAULTS = {"developer": ("implement", "plan-first"), "qa": ("smoke", "grill")}
WRITES = ("Edit", "Write", "MultiEdit", "NotebookEdit")

atype, aid, sid = ev.get("agent_type"), ev.get("agent_id"), ev.get("session_id")
persona = PERSONAS.get(atype)
if not persona:
    sys.exit(0)
if "agent_id" in ev:
    if not (isinstance(aid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", aid)):
        sys.exit(0)
    key = "a-" + aid
else:
    if not (isinstance(sid, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", sid)):
        sys.exit(0)
    key = "s-" + sid
mdir = os.environ.get("PRDT_PN_DIR", "")
if not mdir or os.path.exists(os.path.join(mdir, key)):
    sys.exit(0)

tool = ev.get("tool_name")
tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
PB = re.compile(r"discipline/" + persona + r"/playbooks/(?!_)[^/\s'\"`;|&<>]+\.md")

# Read-only Bash: every simple command starts with a reading verb and nothing is redirected to a
# file. Anything else (a test run, an install, a write) counts as the first non-read Bash.
READ_VERBS = {"cat", "head", "tail", "less", "more", "grep", "egrep", "rg", "ls", "wc", "jq", "echo",
              "printf", "pwd", "stat", "file", "diff", "cmp", "awk", "sort", "uniq", "cut", "tr", "date",
              "which", "type", "command", "test", "[", "[[", "true", "false", "basename", "dirname", "realpath",
              "readlink", "tree", "du", "df", "nl", "column", "shasum", "md5", "od", "sleep",
              "xxd", "hexdump", "strings", "cd", "find", "sed", "git", "prdt", "node", "python3", "python",
              "npm", "pnpm", "yarn", "npx", "xargs", "local", "set", "export", "read", "exit", "return"}
KEYWORD_PREFIX = {"do", "then", "else", "elif", "if", "while", "until", "!", "time", "{", "(", "exec"}
KEYWORD_ALONE = {"done", "fi", "esac", "}", ")", ";;"}
KEYWORD_HEADER = {"for", "case", "select", "function"}
GIT_READ = {"status", "log", "diff", "show", "rev-parse", "branch", "ls-files", "blame", "grep",
            "cat-file", "describe", "remote", "merge-base", "shortlog", "worktree", "config", "ls-tree"}
# `prdt <noun> <verb>`: a listing / check verb anywhere in the words keeps it a read
PRDT_READ = {"ls", "list", "show", "status", "check", "get", "plan", "prior", "help", "--help", "-h",
             "--dry-run", "--version", "doctor", "--link"}
# package managers: listing / inspection only. `npm run` WITH a script name runs project code (test, build,
# a dev server) and counts; `npm run` alone only lists the scripts.
PM_READ = {"ls", "list", "view", "info", "outdated", "why", "--version", "-v", "config", "bin", "root", "prefix"}
# `node -e` / `python3 -c`: the inline script is judged by its text — a file-system write or a child
# process call counts, anything else (parse a JSON file, print a value) reads. A script FILE
# (`node x.js`) cannot be judged from the command, so it counts.
INLINE_WRITE = re.compile(r"writeFile|appendFile|createWriteStream|mkdir|rmSync|rmdir|unlink|rename|copyFile|"
                          r"child_process|execSync|spawn|open\([^)]*['\"][wax]|\.write\(|shutil|os\.remove|subprocess|os\.system")
QUOTED = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"")
HEREDOC = re.compile(r"<<-?\s*['\"]?([A-Za-z_]\w*)['\"]?")


def strip_heredocs(cmd):
    """Drop heredoc bodies (their lines are data, not commands); the `<<TAG` operator itself stays."""
    lines, out, tags = cmd.split("\n"), [], []
    for ln in lines:
        if tags:
            if ln.strip() == tags[0]:
                tags.pop(0)
            continue
        out.append(ln)
        tags.extend(HEREDOC.findall(QUOTED.sub("Q", ln)))
    return "\n".join(out)


def bash_read_only(cmd):
    if not isinstance(cmd, str) or not cmd.strip():
        return False
    body = strip_heredocs(cmd)
    masked = QUOTED.sub("Q", body)
    # a redirect to anything but /dev/null or an fd is a write (quoted text masked: `grep '>' f` reads)
    for m in re.finditer(r"(?<![<>&\d])\d*>>?\|?\s*([^\s;&|)]+)", masked):
        t = m.group(1)
        if t != "/dev/null" and not t.startswith("&"):
            return False
    masked = re.sub(r"\d*[<>]&\d*-?|&>>?", " ", masked)   # fd duplication (`2>&1`) is no command separator
    for part in re.split(r"\|\||&&|[;|\n&]", masked.replace("$(", " ").replace("`", " ")):
        words = part.strip().split()
        while words and (words[0] in KEYWORD_PREFIX or re.fullmatch(r"[A-Za-z_]\w*=\S*", words[0])):
            words = words[1:]
        if not words or words[0] in KEYWORD_ALONE or words[0].rstrip(")") == "":
            continue
        if words[0] in KEYWORD_HEADER or words[0].endswith("()"):
            continue
        verb = words[0].lstrip("(")
        if verb == "xargs":
            nxt = next((w for w in words[1:] if not w.startswith("-")), None)
            if nxt is None:
                continue
            words, verb = words[words.index(nxt):], nxt
        if verb not in READ_VERBS:
            return False
        args = words[1:]
        if verb == "sed" and any(w.startswith("-i") or w == "--in-place" for w in args):
            return False
        if verb == "find" and any(w in ("-delete", "-exec", "-execdir", "-ok", "-fprint") for w in args):
            return False
        if verb == "git":
            sub = next((w for w in args if not w.startswith("-")), None)
            if sub not in GIT_READ:
                return False
        if verb == "prdt" and not (set(args) & PRDT_READ):
            return False
        if verb in ("npm", "pnpm", "yarn", "npx"):
            sub = next((w for w in args if not w.startswith("-")), None)
            if verb == "npx" or not (sub in PM_READ or (sub == "run" and len([w for w in args if not w.startswith("-")]) == 1)):
                return False
        if verb in ("node", "python3", "python"):
            if not any(w in ("-e", "-c", "-p", "--eval", "--print", "--version", "-V") for w in args):
                return False
    if re.search(r"(?:^|\s)(?:node|python3?)\s", body) and INLINE_WRITE.search(body):
        return False
    return True


if tool in WRITES:
    pass
elif tool == "Bash":
    cmd = tin.get("command")
    if isinstance(cmd, str) and PB.search(cmd):
        sys.exit(0)  # this very command reads a playbook — no notice; the next call's scan marks it
    if bash_read_only(cmd):
        sys.exit(0)
else:
    sys.exit(0)

tp = ev.get("transcript_path")
if not (isinstance(tp, str) and tp.startswith("/")):
    sys.exit(0)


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


if key.startswith("a-"):
    tp = agent_transcript(tp, aid, sid)
    if tp is None:
        sys.exit(0)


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


def mark():   # playbook-notice's frame: makedirs default mode, 0o644, no O_NOFOLLOW (unchanged, T-1815)
    return claim_marker(mdir, os.path.join(mdir, key))


ctx, opened = None, False
try:
    with open(tp, encoding="utf-8", errors="replace") as f:
        for raw in f:
            if ctx is None and '"user"' in raw or "tool_use" in raw:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
            else:
                continue
            if not isinstance(msg, dict):
                continue
            content = (msg.get("message") or {}).get("content") if isinstance(msg.get("message"), dict) else None
            if msg.get("type") == "user" and ctx is None:
                text = record_text(msg)
                if text is not None:   # the loose `[ctx]` read; unreadable = no ctx (T-1815: unchanged rule)
                    known, obj = ctx_line(text, loose=True)
                    ctx = obj if known else {}
                continue
            if msg.get("type") != "assistant" or not isinstance(content, list):
                continue
            for b in content:
                if not (isinstance(b, dict) and b.get("type") == "tool_use"):
                    continue
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                s = inp.get("file_path") if b.get("name") == "Read" else (inp.get("command") if b.get("name") == "Bash" else None)
                if isinstance(s, str) and PB.search(s):
                    opened = True
                    break
            if opened:
                break
except Exception:
    sys.exit(0)

if opened:
    mark()
    sys.exit(0)

rf = (ctx or {}).get("risk_flags")
if rf is None:
    cm = (ctx or {}).get("change_meta")
    rf = cm.get("risk_flags") if isinstance(cm, dict) else None
name = DEFAULTS[persona][1 if (isinstance(rf, list) and rf) else 0]
home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
path = os.path.join(home, "discipline", persona, "playbooks", name + ".md")

FALLBACK = "[prdt playbook] First write, no playbook body opened. Next tool call = Read {path}; check this write against it, then go on. Not a denial."
tmpl = message_line(os.environ.get("PRDT_PN_HOOKS", "."), "hooks.playbook-unopened.notice", "{path}")

if not mark():
    sys.exit(0)  # a parallel call of the same session already notified
print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                         "additionalContext": (tmpl or FALLBACK).replace("{path}", path)}}))
PYEOF
exit 0
