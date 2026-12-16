#!/usr/bin/env bash
# prdt — unticketed-question check (T-985; where to enforce: T-986 = B).
# Registered on Stop (matcher-less: Stop takes none) and on PostToolUse (matcher
# `Bash`). Acts for the PO only (`agent_type` == `prdt-po`); every other event —
# a worker, a plain session — exits silently.
#
# POSTTOOLUSE FIRST, STOP LAST (T-1389; the language check's pattern, T-1307).
# The PO checks its reply draft with `prdt wordlist check … -` before sending it
# (the `[prdt reply]` hot line asks for that on every tool call). On the
# PostToolUse of that Bash call this hook runs the same checks below on the DRAFT
# (the heredoc body or the quoted string piped to it) and returns what it finds as
# PostToolUse additionalContext, so the first full reply is written right. Each
# finding (re-ask per record ids, batch per id set, question once) is reported at
# most once per turn (turn = `prompt_id`, else the last prompt record of the
# transcript), recorded in $PRDT_HOME/run/question-check/turns/<session>.json.
# Stop stays the last resort: it judges the FINAL reply as before and blocks only
# when that reply still breaks a check — a reply that complies is never blocked.
# T-1647: the draft check sees only what the PO pipes. PostToolUse records the drafted
# lines per turn (run/question-check/drafts/<session>.json); a Stop that blocks anyway
# adds one `[prdt draft check]` line naming what the draft check never saw (no draft
# this turn, or the share of reply lines seen and the unseen asks). Never printed without a block.
#
# WHY. PO habit says an ask whose answer outlives the turn becomes a `type:
# decision` ticket the moment it is raised, but nothing noticed when a PO asked
# the user one without it: the user's answer then never shows in the statusline `dec` and
# gets lost (T-985 §problem, the same class as T-869). The UserPromptSubmit
# register check is a next-turn notice; this one acts at Stop, so the PO opens
# or cites the ticket and re-replies before the turn ends.
#
# T-1495 (T-1494 = B): WHETHER AN ASK NEEDS A DECISION TICKET IS DECIDED BY CODE, NEVER
# BY THE MODEL. The judge kept naming asks that need no ticket after eight wording
# fixes, so the `question` finding is now a SHAPE rule on the reply body (R4): the
# reply has 2+ numbered groups (a group head `**<g>. …**` or a line number `<g>-<n>`,
# a range `3-1~3-5` counting every group it spans) with 2+ numbered lines in at
# least one group, plus an ask sentence (ASK_SENTENCE_RE), and cites no open
# `type: decision` id anywhere in the reply. Fences, blockquotes, inline code,
# quotes and link targets are not read. No model call, same input → same result.
# Release notes are not detected here (T-1495 outcome B: the deploy place enforces
# them later). The judge is called ONLY for the re-ask and batch-ask checks
# (judge_needed); its `asks` feed those two and nothing else, and the paragraphs
# below that describe the judge's ticket-need verdict (WHAT IT DOES, CONFIRM_ASK_RE
# as a verdict, COVERED, the decision-changed-this-turn exemption) are history of
# what T-1495 replaced. The judge prompt text is unchanged (the designer's).
#
# WHAT IT DOES (history, replaced by T-1495 above). On the PO's final reply of a turn it finds the ASKS — the places
# that ask the user to choose, approve or confirm something whose answer must
# outlive the turn — and blocks the stop ONCE when an ask has no ticket behind it.
# The criterion is the answer's lifetime, not the sentence's shape (T-1474 = A,
# wording T-1476 = A, reversing T-993 = B): scope, direction, a standing rule, a
# choice costly to reverse, approving what real users will see or injected
# instruction text, reversing a recorded decision, an action needing the user's
# consent (install, push, deploy, delete) and a read-back of the user's request
# need a ticket. A pick, approval or confirm whose answer serves only the work at
# hand (one value such as a date or a name, how to carry out a settled direction,
# an easily reversed pick, a confirm only to continue) does not, options and a
# recommendation included (ntf-pm T-1068's 「Slack 복사본 날짜」 pick). Neither do
# a proceed-confirm (T-1465: `지금 Define을 시작할까요?`), an offer (`열어 드릴까요?`),
# an information request (`알려 주시겠어요?`, a `…되나요?` fact question) or a
# feedback or closing question (`어떠셨어요?`).
#
# A MODEL JUDGES WHICH LINES ARE ASKS (T-1379, decision T-1380 = D). Three rounds
# of sentence patterns traded missed asks for false blocks (「팀장님이 어떻게 할지
# 알려 주세요」 vs 「사용자가 볼 화면을 A 와 B 중 어느 쪽으로 할지 알려 주세요」), so
# the reply goes, line-numbered, to a small model (`claude -p --model haiku`, no
# tools, no settings, no session record) with JUDGE_SYSTEM_PROMPT, and its answer
# is the list of ask line numbers. The judge prompt goes to that separate call
# only, never into the PO's input. Everything after it stays deterministic: each
# judged line gets its kind from the reply's own structure —
#   waiting     a top-level list item under a "waiting for your answer" heading
#               (`답 기다리는 것`, `결정 대기`, `Waiting on you`);
#   options     an option line (`A  초안대로`, `- **A** …`, `| A … |`);
#   question    any other line; it names an option when it carries an option
#               letter (`A와 B 중…`).
# WHO PAYS. Only a PO Stop that could block calls the model: the fork-0 `case`
# drops every other Stop before python3 starts, and a PO Stop after a decision
# ticket changed this turn calls it only when the reply cites a ticket the
# re-ask or batch-ask check could act on (judge_needed).
# ONE DETERMINISTIC FORM BESIDE THE JUDGE (T-1428, narrowed by T-1477): a confirm
# request on a body (CONFIRM_ASK_RE: 「이대로 괜찮으면 … 답해 주세요」, 「이 문구로
# 괜찮은지 … 알려 주세요」) goes through the same durable-answer judgment: when the
# judge answers, it is an ask only if the judge named it (a body confirm used only
# for the work at hand is not). Only a failed judge leaves it an ask on its own.
# THE JUDGE FAILS OPEN, VISIBLY. No `claude` on PATH, a timeout (JUDGE_TIMEOUT_S),
# a non-zero exit, an error result (no auth) or an unreadable answer → no asks,
# no block, and one line in $PRDT_HOME/run/question-check.log (also stderr,
# which the harness shows in its debug log). Every call, failed or not, logs
# its outcome and duration there.
# An ask is COVERED when the reply cites an OPEN `type: decision` ticket for it:
#   options, and a question/pick that names an option letter (`A와 B 중…`),
#     → any open decision id anywhere in the reply (the options belong to the
#       ticket the reply is presenting);
#   a list item (question or waiting item) → an id in that item (its line plus
#     its indented sub-lines) — a waiting list that cites T-974 does not cover
#     the item next to it that cites nothing (fixture: the 「이 기기에 설치」 reply);
#   any other line → an id in its section (heading to next heading).
# A waiting item also counts an open `assignee: user` ticket (statusline `req`).
# A non-option ask also counts, in the same scope, an open `type: impl` / `design`
# ticket still awaiting its request read-back (T-1477): user-started (a user quote
# in `## problem`) with no quote under `### 확인` yet — the places the dispatch gate
# reads. The answer is recorded there, so no separate decision ticket. A work
# ticket already confirmed, or never user-started, covers nothing: an install
# question or a standing-rule pick beside it still needs a decision ticket.
# Nothing is checked when a `type: decision` ticket file was created or modified
# during the turn (mtime at or after the turn's user prompt, read from the
# transcript) — T-985 acceptance, literally.
#
# BATCH ASK (T-1364 = C). Before that exemption, a reply whose asks form
# BATCH_ASK_MIN (4) or more units carrying an open decision id — an option set,
# a table (one wording table = one ask, whatever tickets back its rows, T-1638),
# or any other ask line; each unit's ids read from its own lines and its section
# heading line (T-1426: `**N. title (T-nnn)**` above its option items); units
# sharing an id are one; an id cited with no ask beside it is not counted (T-1431
# dev3, QA qa4 c2_0) — is blocked once, so the PO asks one screen-changing item
# at a time.
#
# RE-ASK (T-1285; subject by meaning, T-1470 = T-1469 A). Also before that
# exemption, an ask that asks the user again a decision already answered is
# blocked once. WHICH decision an ask is about is the judge's call, never the
# position of an id: when the reply cites decision tickets closed before this
# turn whose answer `prdt decisions find` holds (answered, not reversed), the
# same judge call also gets each one's question (title, `## problem`,
# `## options`) and recorded answer (`## outcome`) and names, per ask line, the
# decision it asks again, if any. A citation alone never blocks: a proceed-
# confirm, a new body or a new decision that only cites a record as its ground
# passes (the id-position scope rules of T-1377 / T-1429 / T-1465 are gone —
# each false positive had added one more markdown-layout exception). A failed
# judge names no re-ask.
#
# ONE BLOCK, NEVER TWO. `stop_hook_active` is the harness's own loop guard:
# false on the first Stop, true on the Stop that follows a block. On true this
# hook exits silently, so a re-reply that still asks without a ticket reaches the
# user rather than looping (the same guard prdt-return-check.sh relies on).
#
# THE REASON CARRIES LINE NUMBERS, NEVER REPLY TEXT. Same discipline as the
# register check: the PO gets which lines, not its own words echoed back.
# WORDING: the three reasons + DRAFT_TAIL / SENT_TAIL are the user-confirmed T-1390 wording (T-1425 = A).
#
# TICKET IDS ARE PLUGGABLE. DECISION_ID_PREFIXES / TICKET_DIRS name what counts
# as a citable record (`T-NNN` under docs/tickets today; T-996 = C moves
# decisions to their own `D-NNN` records later — add the prefix and its dir).
#
# FAILS OPEN. No project (`.prdt/po-state.json` on the cwd chain), an unreadable
# transcript, malformed JSON, a missing python3, an unreadable tickets dir, a
# run past RUN_BUDGET_S seconds — each exits 0 with no output. A cited ticket id
# whose file cannot be read, or is not a regular file (a FIFO is never opened),
# counts as covering its ask. A Stop hook must never strand a session.
#
# TRANSCRIPT BUDGET. The turn start is searched for in the last TAIL_MAX bytes
# of the transcript. When the turn's prompt lies further back, the reply is
# still checked, and the oldest record time inside that window stands in for
# the turn start (so a decision ticket changed earlier in a very long turn may
# not exempt it — the stated limit).
#
# DEFAULT ON (T-1260; user approval T-1245 1, reverses T-996/T-1001/T-1003).
# Decision tickets stay, and a PO ask with no open decision ticket blocks once.
# `hook.question-check = off` in hooks.conf (project, then machine — T-1439) disables it, default on;
# the python body reads it once the project root is known (the AskUserQuestion deny included).
# `PRDT_QUESTION_CHECK=off` in the environment no longer disables it (T-1785 A: the PO cannot switch its own
# check off); any other env value = on, over a file.
#
# THE EVENT REACHES PYTHON ON STDIN, NEVER THROUGH AN ENVIRONMENT VARIABLE
# (T-688 개정 1: a large `last_assistant_message` in execve's environment hits
# ARG_MAX and silently skips the hook). `printf` is a bash builtin, so piping the
# captured event through it never execs with the payload as an argument.

set +e
EVENT_JSON="$(cat 2>/dev/null || true)"
[ -z "$EVENT_JSON" ] && exit 0
# Fork-0 pre-filter: every non-PO Stop leaves here before python3 starts.
# T-1558 (T-1207 M8): an `AskUserQuestion` PreToolUse is denied for EVERY persona, so it passes
# this filter without the `prdt-po` marker; the python body keeps it to a prdt project.
case "$EVENT_JSON" in
  *'"prdt-po"'*) ;;
  *'"tool_name":"AskUserQuestion"'*|*'"tool_name": "AskUserQuestion"'*) ;;
  *) exit 0 ;;
esac
# T-1598: a PO PostToolUse (Bash) reaches python3 too — it carries the open-asks reminder as well as a reply draft,
# but only when it has work: the call is the wordlist draft check, or it is the first PO
# Bash call of this user message (`prompt_id` not yet in run/question-check/answers/<session>.json).
# Bash builtins + one grep, so every later plain PO Bash call never starts python. No `prompt_id` → no reminder.
case "$EVENT_JSON" in
  *'"hook_event_name":"PostToolUse"'*|*'"hook_event_name": "PostToolUse"'*)
    case "$EVENT_JSON" in
      *wordlist*) ;;
      *)
        # bash builtins only (no fork): the ids, made file-name safe the way python makes them
        _re='"prompt_id": *"([^"]*)"'; _pid=""
        [[ $EVENT_JSON =~ $_re ]] && _pid="${BASH_REMATCH[1]//[^A-Za-z0-9_-]/_}" && _pid="${_pid:0:80}"
        [ -n "$_pid" ] || exit 0
        _re='"session_id": *"([^"]*)"'; _sid=nosession
        [[ $EVENT_JSON =~ $_re ]] && _sid="${BASH_REMATCH[1]//[^A-Za-z0-9_-]/_}" && _sid="${_sid:0:80}"
        _st="${PRDT_HOME:-$HOME/.prdt}/run/question-check/answers/${_sid:-nosession}.json"
        grep -qF "{\"eval\": \"p:$_pid\"}" "$_st" 2>/dev/null && exit 0
        # T-1598: the latest prompt record of the transcript tail is not the user's (task-notification, peer
        # message, caveat: `isMeta` / `origin.kind` / `promptSource` system) → no reminder, no python. One tail
        # read; no prompt record in the tail, or a shape this does not know → python decides.
        _re='"transcript_path": *"([^"]*)"'
        if [[ $EVENT_JSON =~ $_re && -r "${BASH_REMATCH[1]}" ]]; then
          _tail="$(tail -c 65536 "${BASH_REMATCH[1]}" 2>/dev/null)"
          while [ -n "$_tail" ]; do
            _ln="${_tail##*$'\n'}"
            [ "$_ln" = "$_tail" ] && _tail="" || _tail="${_tail%$'\n'*}"
            case "$_ln" in
              *'"type":"user"'*'"isSidechain":false'*|*'"isSidechain":false'*'"type":"user"'*) ;;
              *) continue ;;
            esac
            case "$_ln" in *'"type":"tool_result"'*) continue ;; esac
            _re='"origin":\{"kind":"([^"]*)"'
            case "$_ln" in
              *'"isMeta":true'*|*'"promptSource":"system"'*) exit 0 ;;
            esac
            [[ $_ln =~ $_re && "${BASH_REMATCH[1]}" != human ]] && exit 0
            break
          done
        fi ;;
    esac ;;
esac
command -v python3 >/dev/null 2>&1 || exit 0
# T-1445: dir of prdt_safe_fs.py (installed mirror $PRDT_HOME/bin, or the source
# checkout one level up from hooks/). Empty when absent: the judge-answer cache is
# then not written (never a raw fallback).
PRDT_SAFE_DIR=""
_hd="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" 2>/dev/null && pwd -P)"
for _d in "$_hd/../bin" "$_hd/.."; do
  [ -f "$_d/prdt_safe_fs.py" ] && { PRDT_SAFE_DIR="$(cd -P -- "$_d" 2>/dev/null && pwd -P)"; break; }
done
export PRDT_SAFE_DIR
printf '%s' "$EVENT_JSON" | python3 -I -c "$(sed -n '/^# ---- python ----$/,$p' "$0" | sed '$d')"
exit 0
# The heredoc below is never executed (`exit 0` above): it only keeps the python
# body out of bash's parser, so `bash -n` still reads this file end to end.
: <<'PYEOF'
# ---- python ----
import collections, hashlib, json, os, re, shutil, signal, stat, subprocess, sys, tempfile, time, unicodedata
from datetime import datetime

# T-1104: product-first docs layout (docs/artifacts/v1.14/product-first-docs-layout.html).
# KEEP `project_products` / `tickets_homes` in lockstep with `project_products` /
# `product_docs_dirs(root, "tickets")` in scripts/prdt (parity test:
# test/scripts/product-first-shell-readers.test.ts). Layout = `docs/_shared/` is a
# real dir; first product = config `slug`, then `products[].name`, then any
# `docs/<kebab>/` holding `prd/` or `tickets/`. [] = legacy (docs/tickets).
_PROD_NAME_RE = re.compile(r"^(?!v[0-9])(?!backlog\Z)[a-z0-9]+(?:-[a-z0-9]+)*\Z")


def _product_dir_name(slug):
    """config `slug` -> its `docs/<kebab>` folder name (same rule as `product_dir_name` in scripts/prdt)."""
    if not isinstance(slug, str) or not slug:
        return None
    k = re.sub(r"[^a-z0-9]+", "-", slug.lower()).strip("-")
    if not _PROD_NAME_RE.match(k):
        return "product"
    # T-1215: layout-reserved names (PRODUCT_RESERVED_NAMES in prdt_lanes.py) get a suffix
    return k + "-product" if k in ("prd", "tickets", "artifacts", "wiki", "features", "archive", "po", "designer", "developer", "qa") else k


def project_products(root):
    sh = os.path.join(root, "docs", "_shared")
    if not os.path.isdir(sh) or os.path.islink(sh):
        return []
    try:
        with open(os.path.join(root, ".prdt", "config.json"), encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        cfg = {}
    cfg = cfg if isinstance(cfg, dict) else {}
    out = []

    def add(n):
        if isinstance(n, str) and _PROD_NAME_RE.match(n) and n not in out:
            out.append(n)
    add(_product_dir_name(cfg.get("slug")))
    prods = cfg.get("products")
    for e in (prods if isinstance(prods, list) else []):
        add(e.get("name") if isinstance(e, dict) else None)
    try:
        names = sorted(os.listdir(os.path.join(root, "docs")))
    except OSError:
        names = []
    for n in names:
        d = os.path.join(root, "docs", n)
        if os.path.isdir(d) and not os.path.islink(d) and not n.startswith(("_", ".")) \
                and (os.path.isdir(os.path.join(d, "prd")) or os.path.isdir(os.path.join(d, "tickets"))):
            add(n)
    return out


def tickets_homes(root):
    """[(product|None, dir)] — every product's tickets dir, then the shared
    backlog; legacy → [(None, docs/tickets)]."""
    prods = project_products(root)
    if not prods:
        return [(None, os.path.join(root, "docs", "tickets"))]
    return ([(p, os.path.join(root, "docs", p, "tickets")) for p in prods]
            + [(None, os.path.join(root, "docs", "_shared", "tickets"))])


# Wording: T-990 = A (2026-10-06); re-send clause T-1302 (inject-edit); criterion clause T-1476 = A (draft 3).
# %s = the uncovered asks' line numbers ("3, 12"); %d = group count; %d = numbered-line count.
QUESTION_CHECK_REASON = (
    "[prdt question check] line %s asks to confirm a body of %d numbered groups (%d lines) with no open `type: decision` id in the reply. Cite the decision holding this body; none open → open one, body under its `### 본문`."
)
# T-1116: the language clause (since T-1390 inside SENT_TAIL, Stop only; wording settled
# under the discipline-wording module, T-1245). %s = the stored chat language; empty when none is known.
QUESTION_CHECK_LANG_CLAUSE = " in lang=%s"
# T-1390 (T-1425 = A): the one closing line per output — the draft is fixed before it
# is sent (PostToolUse; the `[prdt reply]` line of that moment carries the language),
# the sent reply stays and only the fix is sent (Stop; %s = the language clause).
DRAFT_TAIL = "Fix the draft before you send it."
SENT_TAIL = "The sent reply stays: send only the fix%s, never the reply again."

# T-1281: the stored chat language only — never the device language.
USER_LANG_RE = re.compile(r"\A[a-z]{2,3}\Z")


def stored_user_lang():
    home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
    try:
        with open(os.path.join(home, "user-lang"), encoding="utf-8", errors="replace") as f:
            v = "".join(f.read(64).split())
    except OSError:
        v = ""
    return v if USER_LANG_RE.match(v) else None


def lang_clause():
    if not QUESTION_CHECK_LANG_CLAUSE:
        return ""
    lang = stored_user_lang()  # T-1281: stored only
    return QUESTION_CHECK_LANG_CLAUSE % lang if lang else ""
LIST_CAP = 5
RUN_BUDGET_S = 5

# T-1285 (mechanism T-1313 = A): an ask beside a decision the user already
# answered. Wording: T-1365 = A (Designer inject-edit, 2026-11-02;
# docs/productune/artifacts/v1.16/lane-records-build-entry-step.md §B To-Be).
# %s = line numbers, record ids, language clause.
REASK_REASON = (
    "[prdt re-ask check] line %s asks again a decision already answered: %s (`prdt decisions find <id>`). Act on the recorded answer and cite it; a ticket opened this turn for that ask → `dropped` naming the record. Ask again only when the record is stale or conflicting, its state changed, or a consent gate needs live words — beside the ask: which, + what record lacks."
)
# T-1285 (2) / T-1364 = C: one reply whose asked units carrying an OPEN decision id
# number this many is blocked once (`asked_units`, T-1431 dev3).
# T-1367 = A (user-approved wording). %s = count, ids, language clause.
BATCH_ASK_MIN = 4
BATCH_ASK_REASON = (
    "[prdt batch-ask check] %s open decisions asked at once (%s). Ask the one screen-changing decision, "
    "wording-only ones in one table; the rest stay open, cited by id, no ask."
)
# T-1431 (A): the same batch counted by ASKS, not ids — the PO put 8~11 asks under ONE
# decision ticket (QA d-v117-t1431-qa1 (2), `asks=9~11 decisions=1`) and the id count
# passed it. Judged asks are grouped into units (an option set with its item line = one,
# a contiguous table = one); BATCH_ASK_MIN or more units → this reason, unless the id
# count above already fired. Wording: T-1431 inject-edit (Designer, 2026-11-25).
# %d = unit count; %s = the units' first line numbers.
BATCH_ASKS_REASON = (
    "[prdt batch-ask check] %d decisions asked at once (lines %s). Ask only the one screen-changing decision; "
    "wording-only ones \u2192 one table (item \u00b7 recommended wording); the rest stay in the decision ticket, unasked."
)
# T-1431 (A): draft-only notices (PostToolUse of `prdt wordlist check -`, never Stop), each
# printed only on a hit; DRAFT_TAIL closes them. Wording: T-1431 inject-edit (Designer, 2026-11-25).
DRAFT_MANY_MIN = 3
# %d = decision count; %s = line numbers.
DRAFT_MANY_NOTICE = (
    "[prdt draft shape] %d decisions asked at once (lines %s). Ask only the one screen-changing decision; "
    "wording-only ones \u2192 one table (item \u00b7 recommended wording); the rest stay in the decision ticket, unasked."
)
# T-1431 dev4: the two body-to-confirm lines (body_findings), draft and Stop alike, each only on a hit.
# First %s = BODY_MOMENT[draft]: the tag names the act it lands on (the draft, or the reply already sent).
# Wording: T-1431 inject-edit (Designer, 2026-11-26).
BODY_MOMENT = {True: "draft", False: "sent reply"}
# %s = moment; %s = "T-002's"; %d = group count.
BODY_GROUPS_NOTICE = (
    "[prdt %s] body to confirm under %s `### 본문`: %d groups unnumbered. "
    "Number them there: groups `**1. heading**`, lines `1-1.` `1-2.`; reply cites ticket + group numbers."
)
# T-1431 dev4 (QA qa4 c3_0 · c3_2, qa5 c3_0 · c3_1 · c3_2): a body to confirm that is not under any
# cited open decision's `### 본문` — the ticket holds a file link, a pointer sentence or options only,
# or no decision is cited at all. Printed only on a hit, on the draft (DRAFT_TAIL) and at Stop
# (SENT_TAIL); the per-group-number line above also runs at Stop once the body is placed.
# %s = moment; %s = "T-002's" or "a new `type: decision` ticket's".
BODY_PLACE_NOTICE = (
    "[prdt %s] body to confirm is not under %s `### 본문`. "
    "Write it there, not a link: groups `**1. heading**`, lines `1-1.` `1-2.`; reply cites ticket + group numbers."
)
DECISIONS_FIND_TIMEOUT_S = 3
# T-1647: what the draft check did NOT see, named at Stop. The PO pipes what it chooses
# to `prdt wordlist check -` (QA d-v117-t1431-qa3 (2): a 2-line summary, or nothing, while
# the sent reply asked 11~13 decisions), so the draft notices above judged a different
# text. PostToolUse records the drafted lines per turn; when Stop blocks anyway, one line
# names the gap and the next act. Printed only beside a Stop block, never alone (a reply
# that complies is never blocked); every Stop check also runs on the draft, so the line
# rides any block. Wording: T-1647 inject-edit (Designer, 2026-11-25).
DRAFT_NONE_NOTICE = "[prdt draft check] none ran this turn. Next reply: pipe the whole draft to `prdt wordlist check -` first."
# %d = draft lines seen, %d = reply lines; %s = DRAFT_PARTIAL_ASKS or "".
DRAFT_PARTIAL_NOTICE = ("[prdt draft check] saw %d of %d reply lines%s. "
                        "Next reply: pipe the whole draft to `prdt wordlist check -` first, never a summary.")
# %s = the reply's ask lines absent from every draft.
DRAFT_PARTIAL_ASKS = " (unseen asks: lines %s)"
# a draft with fewer than 1/DRAFT_PARTIAL_RATIO of the reply's lines is partial even with no ask missing
DRAFT_PARTIAL_RATIO = 2
DRAFT_LINES_MAX = 400
# A reply line counts as seen by content, not by bytes (QA d-v117-t1647-qa1: the PO rewords after
# the check — a whole draft matched 0~1 of 13~14 lines exactly). Line → normalized text (NFKC,
# lowercase, list/heading/quote markers and numbering dropped, punctuation and spaces dropped) →
# character bigrams. Score = the reply line's bigrams found in one draft line, each bigram weighted
# 1/(reply lines holding it) so a template shared by many ask lines (「A 로 할까요, B 로 할까요?」)
# does not make one drafted ask cover all of them. Seen when the best draft line scores
# >= DRAFT_LINE_SEEN_MIN. Measured on qa1's 18 turns: reworded whole drafts score >= 0.49 on every
# line; summary lines score <= 0.23 on the lines they leave out.
DRAFT_LINE_SEEN_MIN = 0.4
DRAFT_GRAMS_MAX = 300  # bigrams kept per draft line

# What counts as a citable record id, and where its files live (T-996 = C:
# decisions later get their own `D-NNN` records — add "D" and its dir here).
DECISION_ID_PREFIXES = ("T",)
_PFX = "|".join(re.escape(p) for p in DECISION_ID_PREFIXES)
TICKET_ID_RE = re.compile(r"(?<![A-Za-z0-9])((?:%s)-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d{1,6})(?!\d)" % _PFX)
TICKET_FILE_RE = re.compile(r"^(?:%s)-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d{1,6}\.md$" % _PFX)
FENCE_RE = re.compile(r"^\s*(?:`{3,}|~{3,})")
HEADING_RE = re.compile(r"^\s*(?:#{1,6}\s+\S|\*\*[^*].*\*\*\s*:?\s*$)")
WAITING_HEADING_RE = re.compile(
    r"답\s*(?:을\s*)?기다리|결정\s*대기|waiting\s+(?:on|for)\s+(?:you|your)", re.I)
LIST_ITEM_RE = re.compile(r"^\s*(?:[-*+•]|\d{1,3}[.)])\s+\S")
# An option line: optional list/table/bold lead, ONE capital letter A–H
# (optionally 안 / bold-closed), then end, whitespace, or ) . : — -.
OPTION_LINE_RE = re.compile(
    r"^\s*(?:[-*+•]\s+|\|\s*)?(?:\*\*)?([A-H])(?:안)?(?:\*\*)?(?=$|[\s).:—-])")
# Spans whose `?` is not an ask: inline code and quoted text.
QUOTED_RE = re.compile(
    r"`[^`\n]*`|\*\"[^\"\n]*\"\*|\"[^\"\n]*\"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’")
OPTION_REF_RE = re.compile(r"(?<![A-Za-z0-9])[A-H](?:안)?(?=$|[\s·,와과로중를을이가/)])")


def read_event():
    try:
        raw = sys.stdin.read()
        ev = json.loads(raw) if raw.strip() else None
    except Exception:
        return None
    return ev if isinstance(ev, dict) else None


def project_root(cwd, cross_tracks=False):
    # OUTERMOST dir holding .prdt/po-state.json, physical path first (T-484/T-493),
    # the same walk prdt-user-prompt.sh and prdt-post-dispatch.sh make.
    d = os.path.realpath(cwd or os.getcwd())
    root = None
    while d and d != "/":
        if os.path.isfile(os.path.join(d, ".prdt", "po-state.json")):
            root = d
        # T-1112: a track worktree (tracks/T-NNN, .git is a file) is a project boundary
        # T-1558: only the AskUserQuestion deny (cross_tracks) walks on through it, so workers in a worktree get the rule
        if (not cross_tracks and os.path.isfile(os.path.join(d, ".git")) and os.path.basename(os.path.dirname(d)) == "tracks"
                and re.match(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z", os.path.basename(d))):  # T-1298: T-NNN or T-<PREFIX>-<n>
            root = None
            break
        up = os.path.dirname(d)
        if up == d:
            break
        d = up
    return root


TAIL_CHUNK = 512 * 1024
TAIL_MAX = 8 * 1024 * 1024


def _is_prompt_record(rec):
    if rec.get("type") != "user" or rec.get("isSidechain") is not False:
        return False
    msg = rec.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        return bool(content.strip())
    if isinstance(content, list):
        return any(isinstance(b, dict) and b.get("type") == "text" for b in content)
    return False


def _is_human_record(rec):
    """T-1598: a prompt record the user typed. A task-notification, a peer message
    (`Another Claude session sent a message`), a local-command caveat, an auto-continuation
    each get their own promptId but are not the user: `isMeta`, an `origin.kind` other than
    `human`, `promptSource: system`, or a `turnOrigin` other than `human` marks them. Older
    transcripts carry none of these keys: those records count as human."""
    if rec.get("isMeta") is True or rec.get("promptSource") == "system":
        return False
    origin = rec.get("origin")
    if isinstance(origin, dict) and origin.get("kind") not in (None, "human"):
        return False
    return rec.get("turnOrigin") in (None, "human")


def _text_of(rec):
    if rec.get("type") != "assistant" or rec.get("isSidechain") is not False:
        return None
    msg = rec.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if not isinstance(content, list):
        return None
    for blk in reversed(content):
        if isinstance(blk, dict) and blk.get("type") == "text" and isinstance(blk.get("text"), str) \
                and blk["text"].strip():
            return blk["text"]
    return None


def _epoch(ts):
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def scan_transcript(path):
    """(turn_start_epoch | None, last main-session assistant text | None) — read
    from the END in chunks. turn start = the last main-session user PROMPT record
    (string content or a text block — never a tool_result). No prompt within
    TAIL_MAX → the oldest record time in the window (see TRANSCRIPT BUDGET)."""
    res = lambda ts, txt: (ts, txt)
    try:
        if not (isinstance(path, str) and os.path.isfile(path)):
            return res(None, None)
        size = os.path.getsize(path)
        if size <= 0:
            return res(None, None)
        total = min(size, TAIL_CHUNK)
        while True:
            with open(path, "rb") as f:
                f.seek(max(0, size - total))
                raw = f.read()
            lines = raw.decode("utf-8", "replace").split("\n")
            if size - total > 0:
                lines = lines[1:]
            last_text = None
            oldest = None
            for jl in reversed(lines):
                jl = jl.strip()
                if not jl:
                    continue
                try:
                    rec = json.loads(jl)
                except Exception:
                    continue
                if not isinstance(rec, dict):
                    continue
                if last_text is None:
                    last_text = _text_of(rec)
                ts = _epoch(rec.get("timestamp"))
                if ts is not None:
                    oldest = ts if oldest is None else min(oldest, ts)
                if _is_prompt_record(rec):
                    return res(ts, last_text)
            if total >= size:
                return res(None, last_text)
            if total >= TAIL_MAX:
                return res(oldest, last_text)
            total = min(total + TAIL_CHUNK, TAIL_MAX, size)
    except Exception:
        return res(None, None)


def ticket_index(root):
    """({id: (type, status, assignee, mtime)}, {ids whose file was unreadable or
    not a regular file}, {id: path}) over tickets_homes (md is SoT); None when a
    tickets dir that exists cannot be listed (fail open)."""
    out, unknown, broken, paths = {}, set(), [], {}
    for _prod, base in tickets_homes(root):   # T-1104: docs/tickets or every product's
        if not os.path.lexists(base):
            continue
        if not os.path.isdir(base) or not os.access(base, os.R_OK | os.X_OK):
            return None
        for d, dirs, files in os.walk(base, onerror=broken.append):
            if d[len(base):].count(os.sep) >= 3:
                dirs[:] = []
            for fn in files:
                if not TICKET_FILE_RE.match(fn):
                    continue
                p = os.path.join(d, fn)
                try:
                    st = os.stat(p)
                    if not stat.S_ISREG(st.st_mode):   # a FIFO would hang open()
                        unknown.add(fn[:-3])
                        continue
                    with open(p, errors="replace") as f:
                        head = f.read(800)
                except OSError:
                    unknown.add(fn[:-3])
                    continue
                fm = head.split("\n---", 1)[0] if head.startswith("---") else ""
                g = lambda k: (re.search(r"^%s:\s*(\S+)" % k, fm, re.M) or [None, None])[1]
                out[fn[:-3]] = (g("type"), g("status"), g("assignee"), st.st_mtime)
                paths[fn[:-3]] = p
    if broken:
        return None
    return out, unknown, paths


# T-1495 (T-1494 = B): the ticket-need verdict by body shape (R4), no model. Number
# convention of contracts/tickets.md: a group head `**<g>. title**`, line numbers
# `<g>-<n>`, a range `3-1~3-5`.
URL_RE = re.compile(r"\]\([^)]*\)|https?://\S+|file://\S+")
GROUP_HEAD_RE = re.compile(r"^\s*(?:#{1,6}\s+(?:\*\*)?|\*\*)([1-9])\.\s+\S")
_GL = r"(?<![\w.\-/:])([1-9])-([1-9][0-9]?|[a-h])(?![\w\-]|\.\d)"
GL_RE = re.compile(_GL)
GL_RANGE_RE = re.compile(_GL + r"\s*(?:~|〜|–|—|-|부터|to)\s*" + _GL)
ASK_SENTENCE_RE = re.compile(
    r"\?|？|까요|인가요|(?:알려|말씀해|답해|골라|짚어|컨펌해|확인해|정해)\s*주(?:세요|시면|실래요|시겠어요)"
    r"|주세요|주시면|부탁|이견|(?:please|kindly)\s+(?:confirm|approve|let\s+me\s+know|reply|respond)", re.I)
# T-1495 (QA fail 2): a question-form sentence (`?` · 까요 · 인가요) asks for the body's
# answer only when it names a decision act or an option pick; a rhetorical question or a
# next-step ask ("다음으로 2-1 진행할까요?", a g-n token in a question form) does not.
# An imperative ask (골라 · 알려 주세요 …) always counts.
IMPERATIVE_ASK_RE = re.compile(r"(?:알려|말씀해|답해|골라|짚어|컨펌해|확인해|정해)\s*주(?:세요|시면|실래요|시겠어요)")
QUESTION_FORM_RE = re.compile(r"\?|？|까요|인가요")
DECISION_CUE_RE = re.compile(r"확정|승인|컨펌|맞나요|맞을까요|어느|중에서?\b|중\s*(?:어느|하나|에)|[AB]\s*(?:로|안|와|를|중)|선택|골라|고를")
# T-1495 (PO decision, QA qa2): words that ask the user to confirm the body as a whole. In a
# question form they count as the decision cue; a request form (no `?`) counts too. A g-n
# token in the same sentence still excludes both ("다음으로 2-1 진행할까요?").
CONFIRM_CUE_RE = re.compile(
    r"승인|컨펌|괜찮|반영|동의|진행해도|이견|되겠|될까|\b(?:confirm|approve[ds]?|agree|ok|okay|go\s+ahead|proceed|ship\s+it)\b"
    r"|should\s+(?:i|we)|shall\s+(?:i|we)|do\s+you|is\s+(?:this|that|it)|are\s+you|can\s+(?:i|we)", re.I)
CONFIRM_REQUEST_RE = re.compile(
    r"(?:말씀|답|회신|연락|의견)\s*(?:주|해|드)|(?:승인|컨펌|확인|동의|검토)\s*(?:해\s*)?주|부탁|주시면|이견\s*(?:있|없)"
    r"|(?:please|kindly)\s+(?:confirm|approve|let\s+me\s+know|reply|respond)", re.I)
# a g-n token tied to another ticket or document ("T-1453 의 1-1 ~ 1-4") is that source's
# numbering, not a group of this reply
TIED_RE = re.compile(r"(?:(?<![A-Za-z0-9])T-\d{1,6}|\S+\.md)\s*(?:의|에서|에|:|,)?\s*" + _GL
                     + r"(?:\s*(?:~|〜|–|—|-|,|·|부터|to|와|과)\s*" + _GL + r")*")


def visible_lines(lines):
    """[(index, raw, text)] outside fences and blockquotes; inline code, quoted
    text and link targets blanked in `text`."""
    out, fence = [], False
    for i, ln in enumerate(lines):
        if FENCE_RE.match(ln):
            fence = not fence
            continue
        if fence or ln.lstrip().startswith(">"):
            continue
        out.append((i, ln, TIED_RE.sub(" ", URL_RE.sub(" ", QUOTED_RE.sub(" ", ln)))))
    return out


def _gl_val(x):
    return int(x) if x.isdigit() else x


def numbered_shape(vis):
    """(groups, numbered lines) when the visible lines carry 2+ numbered groups and at
    least one group has 2+ numbered lines; else None. Lines of one group that are split one per option row
    (`A.` · `| A.` …) are alternatives to pick from, so that group counts as one line."""
    groups, members, per_option = set(), {}, []

    def add(g, l):
        groups.add(g)
        members.setdefault(g, set()).add(l)
    for i, raw, ln in vis:
        m = GROUP_HEAD_RE.match(raw)
        if m:
            groups.add(int(m.group(1)))
        seen = set()
        for r in GL_RANGE_RE.finditer(ln):
            g1, l1, g2, l2 = int(r.group(1)), _gl_val(r.group(2)), int(r.group(3)), _gl_val(r.group(4))
            for g in range(min(g1, g2), max(g1, g2) + 1):
                groups.add(g)
            if g1 == g2 and isinstance(l1, int) and isinstance(l2, int):
                for l in range(min(l1, l2), max(l1, l2) + 1):
                    add(g1, l)
                    seen.add((g1, l))
            else:
                add(g1, l1)
                add(g2, l2)
                seen |= {(g1, l1), (g2, l2)}
        for t in GL_RE.finditer(ln):
            g, l = int(t.group(1)), _gl_val(t.group(2))
            add(g, l)
            seen.add((g, l))
        if OPTION_LINE_RE.match(raw):
            per_option.append(seen)
    for g in list(members):
        rows = [frozenset(l for gg, l in s if gg == g) for s in per_option]
        rows = [r for r in rows if r]
        if len(rows) >= 2 and len(set(rows)) >= 2 and all(len(r) == 1 for r in rows):
            members[g] = {"variant"}
    if len(groups) >= 2 and any(len(ls) >= 2 for ls in members.values()):
        return len(groups), sum(len(ls) for ls in members.values())
    return None


def is_body_ask(text):
    if IMPERATIVE_ASK_RE.search(text):
        return True
    if GL_RE.search(text):
        return False
    if CONFIRM_REQUEST_RE.search(text):
        return True
    if not QUESTION_FORM_RE.search(text):
        return False
    return bool(DECISION_CUE_RE.search(text) or CONFIRM_CUE_RE.search(text))


def reasked_section(lines, i, reasked):
    """T-1377: True when the ask's own line, or any line of its section, is held
    by the re-ask check (`reasked`, 1-based) — one decision, one instruction: re-ask's."""
    if i + 1 in reasked:
        return True
    a, b = section_bounds(lines, i)
    return any(a < n <= b for n in reasked)


def shape_check(lines, tickets, unknown, reasked=frozenset()):
    """T-1495: the question-check reason when the reply has the numbered-body shape,
    an ask sentence, and cites no open `type: decision` id anywhere; else None.
    The reason names the ask-sentence lines. No model, no turn exemption."""
    vis = visible_lines(lines)
    shape = numbered_shape(vis)
    if not shape:
        return None
    asked = [i + 1 for i, _, ln in vis
             if ASK_SENTENCE_RE.search(ln) and is_body_ask(ln) and not reasked_section(lines, i, reasked)]
    if not asked:
        return None
    open_dec = {k for k, (t, s, _, _) in tickets.items() if t == "decision" and s == "open"} | unknown
    if any(m.group(1) in open_dec for m in TICKET_ID_RE.finditer("\n".join(lines))):
        return None
    shown = ", ".join(str(n) for n in asked[:LIST_CAP])
    if LIST_CAP < len(asked):
        shown += ", +%d more" % (len(asked) - LIST_CAP)
    return QUESTION_CHECK_REASON % ((shown,) + shape)


# T-1379 (T-1380 = D): the judge. Model-facing text for a separate `claude -p`
# call, never injected into the PO's input. First line, Boundary and DURABLE
# ANSWERS: T-1476 = A draft 2, verbatim (T-1477).
JUDGE_SYSTEM_PROMPT = (
    "You check one chat reply an AI product owner is about to send to its user, the person it works for. Lines come as `N| text`.\n"
    "`asks` = numbers of lines asking THAT USER to choose, approve or confirm, whatever wording, whoever the outcome is for:\n"
    "- question or request whose answer is user's own choice or approval: option, plan, draft, wording, action;\n"
    "- options laid out to pick from (lettered lines, recommendation): first option line;\n"
    "- each choice or approval listed under heading saying it waits for user's answer;\n"
    "- confirm of action needing user's consent: install, push, deploy, destructive git, delete, send to other people, spend money.\n"
    "Outside `asks`:\n"
    "- request for fact or information;\n"
    "- request to look, try or check and report;\n"
    "- how to do a step;\n"
    "- what someone else decided or will decide; request to ask, tell or reply to someone else;\n"
    "- proceed-confirm: whether assistant starts or continues its own next step in agreed work, no alternatives, no consent-needing action;\n"
    "- statement that earlier decision or ticket id is settled, kept or not asked again;\n"
    "- offer, feedback or closing question, rhetorical question;\n"
    "- quoted, reported or example text, code, blockquote;\n"
    "- status table, report, status line, what assistant will do or show next;\n"
    "- empty line.\n"
    "`asks` = [] when none.\n"
    "RE-ASKS. After reply, input may list closed decisions reply cites, each with question it settled and user's recorded answer. Ask line asking user same question again → `reasks` {line, id}: same choice between same options, same yes/no, keep or change recorded answer, confirm recorded answer itself. Decision's question only short name → judge by subject recorded answer settles; same subject, other words → re-ask.\n"
    "Outside `reasks`:\n"
    "- ask citing closed decision as ground, background or source: approval of new body or plan built on recorded answer, new decision on what answer left open;\n"
    "- ask whose stated ground is something record lacks — user words after record, or instance or observation newer than record — even same subject, even keeping or changing recorded answer;\n"
    "- id cited beside ask, by itself.\n"
    "`reasks` = [] when none, or when no decisions listed."
)
JUDGE_SCHEMA = ('{"type":"object","properties":{"asks":{"type":"array","items":{"type":"integer"}},'
                '"reasks":{"type":"array","items":{"type":"object","properties":{"line":{"type":"integer"},'
                '"id":{"type":"string"}},"required":["line","id"]}}},"required":["asks","reasks"]}')
JUDGE_MODEL = "haiku"
JUDGE_TIMEOUT_S = 25
JUDGE_HEAD_CHARS = 4000     # a longer reply is sent as its head + tail, line numbers kept
JUDGE_TAIL_CHARS = 16000
JUDGE_LOG = "question-check.log"
JUDGE_LOG_KEEP = 500


def judge_log(msg):
    """One line per judge call in $PRDT_HOME/run/question-check.log (newest
    JUDGE_LOG_KEEP kept) and on stderr. Never raises."""
    line = "%s %s" % (datetime.now().astimezone().isoformat(timespec="seconds"), msg)
    try:
        sys.stderr.write("prdt-question-check: %s\n" % msg)
    except Exception:
        pass
    try:
        home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
        d = os.path.join(home, "run")
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, JUDGE_LOG)
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                old = f.read().splitlines()[-(JUDGE_LOG_KEEP - 1):]
        except OSError:
            old = []
        with open(p, "w", encoding="utf-8") as f:
            f.write("\n".join(old + [line]) + "\n")
    except Exception:
        pass


# T-1451: secret-shaped strings are masked before the text leaves for the judge. The rules
# are those of redact() in prdt-cloud-condense.mjs / prdt-cloud-test.sh (same order, same
# masks), per line — a mask never adds or removes a newline, so the judge's line numbers
# stay the reply's — plus a private-key header. Masked, never dropped.
SECRET_MASKS = [
    (re.compile(r"(://)[^/@\s]*@"), r"\1***@"),
    (re.compile(r"(gh[opusr]_|github_pat_|glpat-)[A-Za-z0-9_]+"), r"\1***"),
    (re.compile(r"(sk-ant-)[A-Za-z0-9_-]+"), r"\1***"),
    (re.compile(r"(^|[^A-Za-z0-9_-])(sk-)[A-Za-z0-9_-]{8,}"), r"\1\2***"),
    (re.compile(r"(AKIA)[0-9A-Z]{16}"), r"\1***"),
    (re.compile(r"(xox[abpr]-)[A-Za-z0-9-]+"), r"\1***"),
    (re.compile(r"(npm_)[A-Za-z0-9]{20,}"), r"\1***"),
    (re.compile(r"([Aa]uthorization|AUTHORIZATION)([:=][ \t]*)[^\n]*"), r"\1\2***"),
    (re.compile(r"([Bb]earer|[Bb]asic)[ \t]+[A-Za-z0-9._~+/=-]+"), r"\1 ***"),
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"), "-----BEGIN ***-----"),
]


def mask_secrets(text):
    for rx, rep in SECRET_MASKS:
        text = rx.sub(rep, text)
    return text


def judge_input(lines, briefs=None):
    """The reply as `N| text` lines; past JUDGE_HEAD_CHARS + JUDGE_TAIL_CHARS the
    middle is left out (one `…` line), every kept line keeps its own number.
    T-1470: `briefs` ({id: (question, answer)}) follow the reply, unnumbered.
    T-1451: the whole text is secret-masked (mask_secrets)."""
    return mask_secrets(reply_input(lines) + decisions_input(briefs))


def decisions_input(briefs):
    if not briefs:
        return ""
    ind = lambda t: "\n".join("    " + ln for ln in t.splitlines() if ln.strip()) or "    (none)"
    out = ["", "", "---- closed decisions this reply cites (not part of the reply) ----"]
    for k, (q, a) in briefs.items():
        out += ["[%s]" % k, "  question:", ind(q), "  recorded answer:", ind(a)]
    return "\n".join(out)


def reply_input(lines):
    numbered = ["%d| %s" % (k + 1, ln) for k, ln in enumerate(lines)]
    if sum(len(x) + 1 for x in numbered) <= JUDGE_HEAD_CHARS + JUDGE_TAIL_CHARS:
        return "\n".join(numbered)
    head, n = [], 0
    for x in numbered:
        if JUDGE_HEAD_CHARS < n + len(x) + 1:
            break
        head.append(x)
        n += len(x) + 1
    tail, n = [], 0
    for x in reversed(numbered[len(head):]):
        if JUDGE_TAIL_CHARS < n + len(x) + 1:
            break
        tail.append(x)
        n += len(x) + 1
    return "\n".join(head + ["…"] + list(reversed(tail)))


def _judge_once(cmd, env, text, timeout, cwd):
    """((asks, reasks) | None, failure reason | None, exit code). `reasks` =
    [(line, id)] as the model gave them; a missing or malformed `reasks` reads
    as [] (no re-ask), never as a failed judge."""
    try:
        r = subprocess.run(cmd, input=text, capture_output=True, text=True, env=env, timeout=timeout, cwd=cwd)
    except subprocess.TimeoutExpired:
        return None, "timeout", None
    except Exception as e:
        return None, type(e).__name__, None
    out = None
    try:
        out = json.loads(r.stdout)
        if not isinstance(out, dict) or out.get("is_error"):
            raise ValueError("error-result")
        so = out.get("structured_output")
        nums = so.get("asks") if isinstance(so, dict) else None
        if not isinstance(nums, list) or not all(isinstance(n, int) and not isinstance(n, bool) for n in nums):
            raise ValueError("no-asks-list")
        raw = so.get("reasks")
        reasks = [(x["line"], x["id"].strip()) for x in (raw if isinstance(raw, list) else [])
                  if isinstance(x, dict) and isinstance(x.get("line"), int) and not isinstance(x.get("line"), bool)
                  and isinstance(x.get("id"), str)]
    except Exception as e:
        why = str(e) if isinstance(e, ValueError) and str(e) in ("error-result", "no-asks-list") else "unreadable"
        if isinstance(out, dict):   # the CLI's own status fields, never the reply or a credential
            why += " subtype=%s api_status=%s" % (str(out.get("subtype"))[:40], str(out.get("api_error_status"))[:40])
        return None, why, r.returncode
    return (nums, reasks), None, r.returncode


JUDGE_CACHE_TTL_S = 86400


JUDGE_CACHE_PARTS = ("run", "question-check", "judged")


def _judge_cache_home():
    return os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")


def _judge_cache_dir():
    return os.path.join(_judge_cache_home(), *JUDGE_CACHE_PARTS)


def judge_cache_get(key):
    """(nums, reasks) a judge call answered for this exact input within a day, else None."""
    p = os.path.join(_judge_cache_dir(), key + ".json")
    try:
        if JUDGE_CACHE_TTL_S < time.time() - os.stat(p).st_mtime:
            return None
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        nums = [n for n in d["nums"] if isinstance(n, int)]
        reasks = [(n, k) for n, k in d["reasks"] if isinstance(n, int) and isinstance(k, str)]
        return nums, reasks
    except Exception:
        return None


def judge_cache_put(key, nums, reasks):
    """Keep a successful answer through prdt_safe_fs (link-refusing walk, atomic
    replace); drop cached answers older than the TTL. prdt_safe_fs absent -> no
    cache write, never a raw fallback. Never raises."""
    sd = os.environ.get("PRDT_SAFE_DIR")
    if not sd:
        return
    try:
        if sd not in sys.path:
            sys.path.append(sd)
        import prdt_safe_fs
        dfd = prdt_safe_fs.open_dir(_judge_cache_home(), JUDGE_CACHE_PARTS, create=True, mode=0o700)
        try:
            now = time.time()
            for name in os.listdir(dfd):
                try:
                    st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
                    if JUDGE_CACHE_TTL_S < now - st.st_mtime:
                        os.unlink(name, dir_fd=dfd)
                except OSError:
                    pass
            data = json.dumps({"nums": list(nums), "reasks": [list(r) for r in reasks]})
            prdt_safe_fs.write_atomic(dfd, key + ".json", data, 0o600)
        finally:
            os.close(dfd)
    except Exception:
        pass


def judge_asks(lines, briefs=None):
    """(0-based indexes of the lines the model judges asks, [(0-based line, id)]
    of the asks it judges re-asks of a decision in `briefs`); None when the
    judge could not answer (fails open, logged). An error result (seen as an
    intermittent `Not logged in`) is tried once more inside the same
    JUDGE_TIMEOUT_S. The call runs from an empty dir (the CLI lists its cwd)
    with cmux's injected hooks off (CMUX_CLAUDE_HOOKS_DISABLED: the cmux shim
    on PATH otherwise adds its own SessionStart/Stop hooks, ~10 s a call)."""
    cli = shutil.which("claude")
    if not cli:
        judge_log("judge=skip reason=no-claude-cli")
        return None
    cmd = [cli, "-p", "--model", JUDGE_MODEL, "--setting-sources", "", "--tools", "", "--strict-mcp-config",
           "--no-session-persistence", "--disable-slash-commands", "--output-format", "json",
           "--json-schema", JUDGE_SCHEMA, "--system-prompt", JUDGE_SYSTEM_PROMPT]
    env = dict(os.environ, PRDT_QUESTION_CHECK="off", CMUX_CLAUDE_HOOKS_DISABLED="1")
    text = judge_input(lines, briefs)
    t0 = time.monotonic()
    ms = lambda: int((time.monotonic() - t0) * 1000)
    # T-1445 B1: the same numbered text + records + prompt got the same answer — a draft
    # checked on PostToolUse and then sent unchanged is not judged again at Stop.
    ckey = hashlib.sha256("\0".join((JUDGE_MODEL, JUDGE_SYSTEM_PROMPT, JUDGE_SCHEMA, text)).encode("utf-8")).hexdigest()[:32]
    hit = judge_cache_get(ckey)
    if hit is not None:
        nums, reasks = hit
        idx = sorted({n - 1 for n in nums if 1 <= n <= len(lines)})
        briefs = briefs or {}
        re_idx = sorted({(n - 1, k) for n, k in reasks if 1 <= n <= len(lines) and k in briefs})
        judge_log("judge=cache asks=%d ms=%d" % (len(idx), ms()))
        return idx, re_idx
    try:
        cwd = tempfile.mkdtemp(prefix="prdt-qc-judge-")
    except OSError as e:
        judge_log("judge=fail reason=no-empty-dir:%s ms=%d" % (type(e).__name__, ms()))
        return None
    try:
        tries = 0
        while True:
            tries += 1
            left = JUDGE_TIMEOUT_S - (time.monotonic() - t0)
            got, why, rc = _judge_once(cmd, env, text, left, cwd)
            if why and why.startswith("error-result") and tries < 2 and JUDGE_TIMEOUT_S - (time.monotonic() - t0) > 3:
                continue
            break
    finally:
        shutil.rmtree(cwd, ignore_errors=True)
    if why:
        judge_log("judge=fail reason=%s exit=%s tries=%d ms=%d" % (why, rc, tries, ms()))
        return None
    nums, reasks = got
    judge_cache_put(ckey, nums, reasks)
    idx = sorted({n - 1 for n in nums if 1 <= n <= len(lines)})
    briefs = briefs or {}
    re_idx = sorted({(n - 1, k) for n, k in reasks if 1 <= n <= len(lines) and k in briefs})
    judge_log("judge=ok asks=%d tries=%d ms=%d decisions=%d reasks=%d" % (len(idx), tries, ms(), len(briefs), len(re_idx)))
    return idx, re_idx


def ask_kinds(lines, idx):
    """[(line_idx, kind, option_ref)] for the judged ask lines — kind ∈
    question|options|waiting, read from the reply's own structure."""
    want = set(idx)
    asks = []
    in_fence = False
    section_waiting = False
    for i, ln in enumerate(lines):
        if FENCE_RE.match(ln):
            in_fence = not in_fence
        elif not in_fence and HEADING_RE.match(ln):
            section_waiting = bool(WAITING_HEADING_RE.search(ln))
        if i not in want or not ln.strip():   # an empty line is never an ask line
            continue
        # a code fence or a blockquote reports or shows text, it asks nothing —
        # except an option line, which counts fenced or not (T-985)
        if (in_fence or FENCE_RE.match(ln) or ln.lstrip().startswith(">")) and not OPTION_LINE_RE.match(ln):
            continue
        if section_waiting and not in_fence and LIST_ITEM_RE.match(ln) and not ln[:1].isspace():
            asks.append((i, "waiting", False))
        elif OPTION_LINE_RE.match(ln):
            asks.append((i, "options", True))
        else:
            asks.append((i, "question", bool(OPTION_REF_RE.search(QUOTED_RE.sub(" ", ln)))))
    return asks


def judge_needed(reply, tickets, turn_start):
    """T-1495: the model is called only when the re-ask or the batch-ask check could
    act on its answer — the reply cites a decision closed before this turn (re-ask
    brief) or BATCH_ASK_MIN or more open decisions (batch). Neither: no model call."""
    cited = {m.group(1) for m in TICKET_ID_RE.finditer(reply)}
    dec = [tickets[k] for k in cited if k in tickets and tickets[k][0] == "decision"]
    if any(s == "done" and mt < turn_start - 1 for _, s, _, mt in dec):
        return True
    if sum(1 for _, s, _, _ in dec if s == "open") >= BATCH_ASK_MIN:
        return True
    # T-1431: many decisions asked under one ticket (or none) — the ask-count batch needs the judge
    return len(decision_units(reply.split("\n"))) >= BATCH_ASK_MIN


def section_bounds(lines, i):
    in_fence = False
    heads = []
    for k, ln in enumerate(lines):
        if FENCE_RE.match(ln):
            in_fence = not in_fence
            continue
        if not in_fence and HEADING_RE.match(ln):
            heads.append(k)
    start = max([h for h in heads if h <= i], default=0)
    end = min([h for h in heads if i < h], default=len(lines))
    return start, end


def item_bounds(lines, i):
    start = i
    while start > 0 and lines[start][:1].isspace() and lines[start].strip():
        start -= 1
    end = i + 1
    while end < len(lines) and lines[end].strip() and lines[end][:1].isspace():
        end += 1
    return start, end


def prdt_cli():
    p = os.environ.get("PRDT_BIN") or os.path.join(
        os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt"), "bin", "prdt")
    if os.path.isfile(p) and os.access(p, os.X_OK):
        return p
    return shutil.which("prdt")


def recorded_decisions(root, ids):
    """The ids among `ids` that `prdt decisions find` reports as answered, not
    reversed, closed (T-1313 = A). Any failure → empty (fails open)."""
    cli = prdt_cli()
    if not cli:
        return set()
    try:
        r = subprocess.run([cli, "decisions", "find", *sorted(ids), "--json"], cwd=root, capture_output=True,
                           text=True, timeout=DECISIONS_FIND_TIMEOUT_S, stdin=subprocess.DEVNULL)
        recs = json.loads(r.stdout) if r.returncode == 0 else []
    except Exception:
        return set()
    return {x.get("id") for x in recs if isinstance(x, dict) and x.get("id") in ids and x.get("kind") == "ticket"
            and x.get("status") == "done" and x.get("answered") is True and not x.get("reversed_by")}


# T-1428: a confirm request on a body, read deterministically beside the judge — the
# L1 observation (3) sentences 「이대로 괜찮으면 이 메시지에 답해 주세요」 · 「이 문구로
# 괜찮은지, 고칠 줄이 있는지 알려 주세요」 went unasked when the model missed them. A
# reference to the body (이대로 · 이 문구 · 위 내용 …), then 괜찮/맞/좋 + a condition or
# whether ending, then an answer verb + 주-, all inside one sentence. Matched on the line
# with QUOTED_RE spans blanked; fenced and blockquoted lines are never read.
CONFIRM_ASK_RE = re.compile(
    r"(?:이대로|이렇게|그대로|(?:이|위|아래|위의|아래의)\s*(?:문구|내용|초안|본문|문장|글|안|노트|버전|목록|표|계획))"
    r"[^.?!\n]{0,40}?(?:괜찮|맞|좋)(?:으시면|으면|다면|은지|는지|을지)"
    r"[^.?!\n]{0,60}?(?:답|알려|말씀|회신|승인|컨펌|확정)\s*(?:해\s*)?(?:주세요|주시겠어요|주실래요|주셔도|주시면|줘)"
)


def confirm_ask_lines(lines):
    """T-1428: 0-based indexes of the lines CONFIRM_ASK_RE reads as a confirm request,
    outside fences and blockquotes, quoted spans blanked."""
    out, in_fence = [], False
    for i, ln in enumerate(lines):
        if FENCE_RE.match(ln):
            in_fence = not in_fence
            continue
        if in_fence or ln.lstrip().startswith(">"):
            continue
        if CONFIRM_ASK_RE.search(QUOTED_RE.sub(" ", ln)):
            out.append(i)
    return out


# T-1470: what the judge is told about each closed decision the reply cites.
DECISION_BRIEF_MAX = 6      # decisions per judge call, in the order the reply first cites them
BRIEF_QUESTION_CHARS = 900
BRIEF_ANSWER_CHARS = 500
BRIEF_READ_BYTES = 32768
THIN_QUESTION_NOTE = ("(this record kept no question text, only the name above: the question it settled is "
                      "whatever the recorded answer below answers, and the user's quoted words there show the subject)")


def _md_section(body, name):
    m = re.search(r"^##[ \t]+%s[ \t]*$(.*?)(?=^##[ \t]|\Z)" % re.escape(name), body, re.M | re.S)
    return m.group(1).strip() if m else ""


def _clip(text, n):
    return text if len(text) <= n else text[:n - 1].rstrip() + "…"


def decision_brief(path):
    """(question, recorded answer) of a decision ticket: question = title +
    `## problem` + `## options`, answer = `## outcome` without its empty key
    headings. None when the file cannot be read (that decision is then not
    offered to the judge)."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(BRIEF_READ_BYTES)
    except (OSError, TypeError):
        return None
    fm, body = "", text
    if text.startswith("---"):
        fm, _, body = text[3:].partition("\n---")
    t = re.search(r"^title:[ \t]*(.+)$", fm, re.M) or re.search(r"^slug:[ \t]*(.+)$", fm, re.M)
    title = t.group(1).strip().strip("\"'") if t else ""
    has_title = bool(re.search(r"^title:[ \t]*\S", fm, re.M))
    problem, options = _md_section(body, "problem"), _md_section(body, "options")
    q = "\n".join(x for x in (title, problem, options) if x)
    if not has_title and not options:
        # T-1470 QA: a thin record (slug + slug-like problem, no options) states no question,
        # so the judge compared asks with a bare slug. Say what the record is.
        said = re.findall(r"「([^」]+)」", _md_section(body, "outcome"))
        q += "\n" + THIN_QUESTION_NOTE + "".join("\nthe subject, in the user's words: " + w for w in said[:2])
    prose = [ln for ln in _md_section(body, "outcome").splitlines()
             if ln.strip() and not ln.lstrip().startswith("#")]
    # T-1831: the answer keys (`answer` · `answer_quote`) through the one judgement,
    # prdt_lanes.decision_answer; a decision without them, or prdt_lanes unavailable → the prose above.
    lanes = load_lanes()
    da = None
    if lanes is not None:
        try:
            da = lanes.decision_answer(text)
        except Exception:
            da = None
    if da and da.get("keyed"):
        head = []
        if da.get("picks"):
            head.append("picked: " + " · ".join(da["picks"]))
        if da.get("quote"):
            head.append("user's words: " + da["quote"])
        one = re.sub(r"\s*\n\s*", " ", (da.get("quote") or "").strip())
        prose = head + [ln for ln in prose if not (one and one in ln)]
    a = "\n".join(prose)
    return _clip(q, BRIEF_QUESTION_CHARS), _clip(a, BRIEF_ANSWER_CHARS)


def closed_briefs(root, reply, tickets, paths, turn_start):
    """T-1470: {id: (question, answer)} of the decision tickets the reply cites
    that closed before this turn with an answer on record (`prdt decisions
    find`: answered, not reversed) — what the judge compares each ask with.
    {} when none, or when the record cannot be read (fails open)."""
    order = []
    for m in TICKET_ID_RE.finditer(reply):
        k = m.group(1)
        t = tickets.get(k)
        if k not in order and t and t[0] == "decision" and t[1] == "done" and t[3] < turn_start - 1:
            order.append(k)
    if not order:
        return {}
    rec = recorded_decisions(root, set(order))
    out = {}
    for k in order:
        if k in rec and len(out) < DECISION_BRIEF_MAX:
            b = decision_brief(paths.get(k))
            if b:
                out[k] = b
    return out


def reask_check(lines, asks, reasks):
    """T-1285 / T-1470: (block reason, asked line numbers, ids) for the ask lines
    the judge named as asking again a recorded decision (`reasks`, already
    limited to the decisions it was given); else (None, set(), []). A judged
    re-ask on a line that is not an ask is dropped. Runs before the
    decision-changed-this-turn exemption: opening a new decision ticket for an
    answered question is the re-ask itself (T-1239 observation 4)."""
    ask_lines = {i for i, _, _ in asks}
    hits = {}
    for i, k in reasks:
        if i in ask_lines:
            hits.setdefault(k, set()).add(i + 1)
    if not hits:
        return None, set(), []
    ln = sorted({n for k in hits for n in hits[k]})
    shown = ", ".join(str(n) for n in ln[:LIST_CAP]) + (", +%d more" % (len(ln) - LIST_CAP) if LIST_CAP < len(ln) else "")
    ids = sorted(hits)
    return REASK_REASON % (shown, ", ".join(ids[:LIST_CAP])), set(ln), ids


def batch_check(lines, asks, tickets):
    """T-1364 = C, T-1431 dev3: the block reason when the asked units (`asked_units`)
    carrying an open decision id number BATCH_ASK_MIN or more; else None. Only ids the
    ask itself carries count — its own line, its item, its option set's item line, its
    table, its section heading (T-1426) — never an id merely cited elsewhere in the
    reply (QA d-v117-t1431-qa4 c2_0: a 「나중에 여쭤볼 것」 list of ids beside one screen
    decision and one wording table). A wording table is one ask whatever number of
    decision tickets back its rows (T-1638). Runs before the decision-changed-this-turn
    exemption: opening the tickets in the same turn is how a batch usually arrives."""
    units = [ids for _first, ids in asked_units(lines, asks, tickets) if ids]
    if len(units) < BATCH_ASK_MIN:
        return None, []
    ids = sorted(set().union(*units))
    shown = ", ".join(ids[:LIST_CAP]) + (", +%d more" % (len(ids) - LIST_CAP) if LIST_CAP < len(ids) else "")
    return BATCH_ASK_REASON % (len(units), shown), ids


def _shown_lines(nums):
    nums = sorted(nums)
    return ", ".join(str(n) for n in nums[:LIST_CAP]) + (", +%d more" % (len(nums) - LIST_CAP) if LIST_CAP < len(nums) else "")


TABLE_ROW_RE = re.compile(r"^\s*\|")
NUMBERED_LINE_RE = re.compile(r"^\s*(?:[-*+•]\s+)?(?:\*\*)?(?:\d{1,3}[.)]|[1-9]-(?:[1-9][0-9]?|[a-h])[.):]?)\s+\S")


def _item_head(lines, i):
    """0-based index of the line an option line belongs to: the nearest line above
    that is neither an option line, a table row nor blank (the item or its heading)."""
    k = i - 1
    while k >= 0 and (not lines[k].strip() or (OPTION_LINE_RE.match(lines[k]) and not HEADING_RE.match(lines[k]))):
        k -= 1
    return k


def _decision_marked(text):
    """A line that carries its own pick: an option letter, a recommendation or a question form."""
    return bool(OPTION_REF_RE.search(text) or "추천" in text or QUESTION_FORM_RE.search(text))


def confirm_body_parts(lines):
    """T-1431 (qa2 tobe_c3_0): 0-based lines that are parts of ONE body to confirm — when the
    reply carries per-group numbers (`1.` / `**1. …**` heads, `1-1` · `1-2` · `2-1` lines), each
    numbered line or group head with no pick of its own (no option letter, recommendation or
    question form) and no option lines under it. One body = one decision; empty otherwise."""
    rows = body_lines(lines)
    if not numbered_shape(rows):
        return set()
    out = set()
    for k, (i, raw, ln) in enumerate(rows):
        if not (NUMBERED_LINE_RE.match(raw) or GROUP_HEAD_RE.match(raw)):
            continue
        if OPTION_LINE_RE.match(raw) or _decision_marked(ln):
            continue
        nxt = next((r for _j, r, _t in rows[k + 1:] if r.strip()), "")
        if OPTION_LINE_RE.match(nxt) and not HEADING_RE.match(nxt):
            continue
        out.add(i)
    # group heads alone (every numbered line under them carries options) are not a body
    if not any(GL_RE.match(raw.strip().lstrip("*")) for i, raw, _t in rows if i in out):
        return set()
    return out


def _after_options(lines, i):
    """The ask line right below an option set (its recommendation or pick line): the
    nearest non-blank line above is an option line outside tables and headings."""
    k = i - 1
    while k >= 0 and not lines[k].strip():
        k -= 1
    return k >= 0 and bool(OPTION_LINE_RE.match(lines[k])) and not HEADING_RE.match(lines[k]) \
        and not TABLE_ROW_RE.match(lines[k])


def _unit_key(lines, i, body):
    """(key, the lines whose ids the ask carries) of one judged ask line."""
    if i in body:
        return ("body",), [i]
    if TABLE_ROW_RE.match(lines[i]):
        a = b = i
        while a > 0 and TABLE_ROW_RE.match(lines[a - 1]):
            a -= 1
        while b + 1 < len(lines) and TABLE_ROW_RE.match(lines[b + 1]):
            b += 1
        return ("table", a), list(range(a, b + 1))
    if (OPTION_LINE_RE.match(lines[i]) and not HEADING_RE.match(lines[i])) or _after_options(lines, i):
        h = _item_head(lines, i)
        own = list(range(*item_bounds(lines, i))) if LIST_ITEM_RE.match(lines[i]) or lines[i][:1].isspace() else [i]
        return ("item", h), own + ([h] if h >= 0 else [])
    if LIST_ITEM_RE.match(lines[i]) or lines[i][:1].isspace():
        return ("item", i), list(range(*item_bounds(lines, i)))
    return ("item", i), [i]


def asked_units(lines, asks, tickets):
    """T-1431: [(first 1-based line, open decision ids)] of the asks the reply puts to the
    user. Units: an option set with its item line and the pick line right below it = one,
    a contiguous table = one (a wording table, whatever tickets back its rows), the parts
    of one per-group-numbered body to confirm = one, any other ask line = its own. Each
    unit carries the open decision ids on its own lines and its section heading line
    (T-1426); units sharing an id are one decision (a closing 「T-009 는 C 처럼」 line
    points back into the table)."""
    body = confirm_body_parts(lines)
    units = {}
    for i, _kind, _ref in asks:
        key, own = _unit_key(lines, i, body)
        h, _ = section_bounds(lines, i)
        if HEADING_RE.match(lines[h]) and h not in own and h <= i:
            own = own + [h]
        ids = set()
        for m in TICKET_ID_RE.finditer("\n".join(lines[k] for k in own)):
            t = tickets.get(m.group(1))
            if t and t[0] == "decision" and t[1] == "open":
                ids.add(m.group(1))
        first, got = units.get(key, (i + 1, set()))
        units[key] = (min(first, i + 1), got | ids)
    merged = []   # union by shared open id
    for first, ids in sorted(units.values()):
        hit = [u for u in merged if ids & u[1]]
        for u in hit:
            merged.remove(u)
            first, ids = min(first, u[0]), ids | u[1]
        merged.append((first, ids))
    return sorted(merged)


def batch_asks_check(lines, asks, tickets=None):
    """T-1431: the reason when the judged asks form BATCH_ASK_MIN or more units,
    whatever number of decision ids they cite (one ticket holding ten asks); else None."""
    units = asked_units(lines, asks, tickets or {})
    if len(units) < BATCH_ASK_MIN:
        return None
    return BATCH_ASKS_REASON % (len(units), _shown_lines(first for first, _ids in units))


def decision_units(lines):
    """T-1431, no model: 1-based lines that each open one decision put to the user —
    the `A` line of an option set (outside tables and headings), or a numbered line
    (`3.` · `1-2`) carrying an option letter, a recommendation or a question form.
    The larger of the two counts is returned (an item and its options are one); the parts
    of one per-group-numbered body to confirm add one decision to the numbered count."""
    vis = visible_lines(lines)
    opt_a, numbered = [], []
    for i, raw, ln in vis:
        if HEADING_RE.match(raw) or TABLE_ROW_RE.match(raw):
            continue
        m = OPTION_LINE_RE.match(raw)
        if m and m.group(1) == "A":
            opt_a.append(i + 1)
        elif NUMBERED_LINE_RE.match(raw):
            if _decision_marked(ln):
                numbered.append(i + 1)
    body = confirm_body_parts(lines)
    if body:
        numbered = sorted(numbered + [min(body) + 1])
    return opt_a if len(numbered) <= len(opt_a) else numbered


# T-1424 K2 (decision 3 = notify first, block later): an artifact the PO shows the user
# beside a decision · options ticket must be linked in that ticket outside `## log`
# (docs/productune/artifacts/v1.17/ticket-context-proposal.md §2 K2). Self-contained:
# `artifact_link_hits` reads the reply and the ticket files only, so another Stop check
# (T-1598) can share this run. K2_MODE is the one switch: "notify" = a Stop hit is logged
# to run/question-check.log and never blocks (the draft notice still prints); "block" = a
# Stop hit joins the block reasons like every other finding.
K2_MODE = "notify"
# Any depth under `artifacts/` (a version dir, none, or nested dirs); `%20`-encoded names count.
K2_ART_RE = re.compile(r"(artifacts/(?:[\w.%-]+/)*([\w.%-]+\.(?:html|png|svg|jpe?g|webp|md)))(?![\w.%-])", re.I)
K2_PARA_RE = re.compile(r"\n[ \t]*\n")
K2_LOG_RE = re.compile(r"^##[ \t]+log[ \t]*$", re.M | re.I)
K2_OPTIONS_RE = re.compile(r"^##[ \t]+options[ \t]*$", re.M | re.I)
K2_TICKET_READ_MAX = 512 * 1024
# %s = file name, ticket id.
K2_REASON = ("[prdt ticket link] %s is shown to the user but %s has no link to it outside `## log`. "
             "Link it in its option's To-Be cell or `## evidence` → `### 시안` (link + one line on what it "
             "shows; a text body to confirm → `### 본문`).")


def ticket_text_outside_log(path):
    """(frontmatter type, body text with the `## log` section cut, has a non-empty
    `## options`) of a ticket file; None when it cannot be read as a regular file."""
    try:
        if not stat.S_ISREG(os.stat(path).st_mode):
            return None
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(K2_TICKET_READ_MAX)
    except OSError:
        return None
    fm = text.split("\n---", 1)[0] if text.startswith("---") else ""
    m = re.search(r"^type:\s*(\S+)", fm, re.M)
    lg = K2_LOG_RE.search(text)
    if lg:
        nxt = re.search(r"^##[ \t]", text[lg.end():], re.M)
        text = text[:lg.start()] + (text[lg.end() + nxt.start():] if nxt else "")
    opts = K2_OPTIONS_RE.search(text)
    has_opts = False
    if opts:
        rest = text[opts.end():]
        nxt = re.search(r"^##[ \t]", rest, re.M)
        has_opts = bool((rest[:nxt.start()] if nxt else rest).strip())
    return (m.group(1) if m else None), text, has_opts


def k2_name_in(name, text):
    """`name` (or its `%`-decoded form) appears in `text` as a whole file name."""
    import urllib.parse
    for n in {name, urllib.parse.unquote(name)}:
        if re.search(r"(?<![\w.%-])" + re.escape(n) + r"(?![\w%-]|\.[\w])", text):
            return True
    return False


def k2_path_in(rel, text):
    """T-1681: the `artifacts/…/<file>` path `rel` (or its `%`-decoded form) appears in
    `text` whole — any prefix before `artifacts/` (project-root, docs/<product>/ or absolute)."""
    import urllib.parse
    for n in {rel, urllib.parse.unquote(rel)}:
        if re.search(r"(?<![\w%-])" + re.escape(n) + r"(?![\w%-]|\.[\w])", text):
            return True
    return False


def k2_recorded_in_version(rel, path, cache):
    """T-1681: True when the ticket file `path` or a sibling ticket of its version dir
    holds the `artifacts/…/<file>` path `rel` anywhere (the `## log` included)."""
    d = os.path.dirname(path)
    if d not in cache:
        texts = []
        try:
            names = sorted(os.listdir(d))
        except OSError:
            names = []
        for fn in names:
            if not TICKET_FILE_RE.match(fn):
                continue
            fp = os.path.join(d, fn)
            try:
                if not stat.S_ISREG(os.stat(fp).st_mode):
                    continue
                with open(fp, encoding="utf-8", errors="replace") as f:
                    texts.append(f.read(K2_TICKET_READ_MAX))
            except OSError:
                continue
        cache[d] = texts
    return any(k2_path_in(rel, t) for t in cache[d])


def artifact_link_hits(reply, tickets, paths):
    """T-1424 K2: [(ticket id, file name)] — a reply paragraph holding exactly one
    `artifacts/…/<file>` path and exactly one known ticket id of any type (none in the
    paragraph → the reply's one ELIGIBLE ticket id, if exactly one; non-eligible ids
    elsewhere in the reply do not count), that ticket a decision or one with `## options`,
    and it names that file nowhere outside `## log`. A paragraph naming a non-eligible
    ticket is silent. [] otherwise."""
    if "artifacts/" not in reply:
        return []
    cache = {}

    def ticket(tid):
        if tid not in cache:
            p = paths.get(tid)
            cache[tid] = ticket_text_outside_log(p) if p else None
        return cache[tid]

    def eligible(tid):
        t = ticket(tid)
        return bool(t) and (t[0] == "decision" or t[2])

    vcache = {}
    whole = None  # the reply's eligible ids, computed only when a paragraph needs the fallback
    hits = []
    for para in K2_PARA_RE.split(reply):
        found = {m.group(2): m.group(1) for m in K2_ART_RE.finditer(para)}
        files = set(found)
        if len(files) != 1:
            continue
        ids = {m.group(1) for m in TICKET_ID_RE.finditer(para) if m.group(1) in tickets}
        if not ids:
            if whole is None:
                whole = sorted({m.group(1) for m in TICKET_ID_RE.finditer(reply)
                                if m.group(1) in tickets and eligible(m.group(1))})
            if len(whole) == 1:
                ids = set(whole)
        if len(ids) != 1:
            continue
        tid, fname = ids.pop(), files.pop()
        if not eligible(tid):
            continue
        if k2_name_in(fname, ticket(tid)[1]) or k2_recorded_in_version(found[fname], paths[tid], vcache):
            continue  # T-1681: recorded in the cited ticket or in a sibling of its version
        if (tid, fname) not in hits:
            hits.append((tid, fname))
    return hits


def artifact_link_findings(reply, tickets, paths):
    """[(key, reason)] of K2, key `k2:<id>:<file>`."""
    return [("k2:%s:%s" % (tid, f), K2_REASON % (f, tid)) for tid, f in artifact_link_hits(reply, tickets, paths)]


ASK_TOOL_DENY = ("[prdt ask] denied `AskUserQuestion`. Rule: no persona calls `AskUserQuestion`; a worker "
                 "returns `needs_info` + `next_question`, the PO asks as plain text.")


def block(reason):
    sys.stdout.write(json.dumps({"decision": "block", "reason": reason}))


def judged_findings(root, lines, reply, tickets, paths, turn_start):
    """[(key, reason)] of the re-ask and batch-ask checks — the only ones that read the
    model's answer (T-1495). [] when the model is not needed, fails, or names no ask."""
    if not judge_needed(reply, tickets, turn_start):
        return [], set()
    # T-1470: the recorded decisions the reply cites go to the same judge call, which
    # names the asks that ask one of them again. A failed judge → no asks, no re-asks.
    briefs = closed_briefs(root, reply, tickets, paths, turn_start)
    judged = judge_asks(lines, briefs)
    if judged is None:
        # T-1428: a failed judge leaves only the deterministic confirm requests (batch-ask input).
        judged = sorted(confirm_ask_lines(lines)), []
    judged, reasks = judged
    if not judged:
        return [], set()
    asks = ask_kinds(lines, judged)
    # T-1377: every check that applies speaks in the one block, none hides another.
    out = []
    reask, reasked, reask_ids = reask_check(lines, asks, reasks)
    if reask:
        out.append(("reask:" + ",".join(reask_ids), reask))
    batch, batch_ids = batch_check(lines, asks, tickets)
    if batch:
        out.append(("batch:" + ",".join(batch_ids), batch))
    else:
        many = batch_asks_check(lines, asks, tickets)   # T-1431: asks under one ticket, or none
        if many:
            out.append(("batch-asks", many))
    return out, reasked


# T-1431: a body to confirm — group heads (a markdown heading or a bold-line head) each
# followed by content, read inside fences and blockquotes too (a body is often shown fenced).
CONFIRM_BODY_RE = re.compile(
    r"(?:승인|컨펌|확인|검토|확정)\s*(?:해\s*)?주|괜찮(?:으시면|으면|은지|을까)|이대로[^.?!\n]{0,30}(?:될까|할까|갈까|진행[^.!\n]{0,15}\?)"
    r"|\b(?:please\s+(?:confirm|approve|review)|approve\s+(?:this|the))\b", re.I)
BODY_SECTION_RE = re.compile(r"^###[ \t]+본문[ \t]*$(.*?)(?=^#{1,3}[ \t]|\Z)", re.M | re.S)


def body_lines(text_lines):
    """[(index, raw, text)] of every line, fences and `> ` quotes unwrapped — the body as read."""
    out = []
    for i, ln in enumerate(text_lines):
        if FENCE_RE.match(ln):
            continue
        raw = re.sub(r"^\s*>\s?", "", ln)
        out.append((i, raw, TIED_RE.sub(" ", URL_RE.sub(" ", QUOTED_RE.sub(" ", raw)))))
    return out


def _numbered_head(rows, k):
    """T-1431 dev4 (qa3 tobe_c3_2): an unindented `1.` line whose next non-blank line is an
    indented list line heads a group (`1.` · `2.` over inner `1. 2. 3.`)."""
    raw = rows[k][1]
    if not re.match(r"^\d{1,3}[.)]\s+\S", raw):
        return False
    nxt = next((r for _j, r, _t in rows[k + 1:] if r.strip()), "")
    return bool(nxt[:1].isspace() and (LIST_ITEM_RE.match(nxt) or NUMBERED_LINE_RE.match(nxt)))


def body_groups(text_lines):
    """Number of group heads followed by at least one list line (`-` · `1.` · `1-1`)
    before the next head — a heading over prose is a reply section, not a body group.
    A head: a markdown heading, a bold line, or an unindented `1.` over indented list lines."""
    rows = body_lines(text_lines)
    n, open_head, filled = 0, False, False
    for k, (_i, raw, _t) in enumerate(rows):
        if HEADING_RE.match(raw) or _numbered_head(rows, k):
            n += 1 if open_head and filled else 0
            open_head, filled = True, False
        elif (LIST_ITEM_RE.match(raw) or NUMBERED_LINE_RE.match(raw)) and not ATTR_LINE_RE.match(raw):
            filled = filled or open_head
    return n + (1 if open_head and filled else 0)


# T-1431 dev4 (qa4 c3_2): 「1-1 그대로 확정 / 1-2 수정 후 확정」 option lines ask to confirm the body too.
BODY_CONFIRM_OPTION_RE = re.compile(r"(?:그대로|이대로|수정\s*(?:한\s*)?(?:후|뒤)|고쳐서)\s*(?:확정|승인)")
MD_FILE_RE = re.compile(r"[\w.-]+\.md\b")
# a line about the body, not of it (qa4 c3_0: `### 본문` held a RELEASES.md link, 근거, 주의)
META_LINE_RE = re.compile(r"^\s*(?:(?:[-*+\u2022]|\d{1,3}[.)])\s+)?(?:\*\*)?(?:근거|주의(?:할\s*점)?|출처|위치|파일|링크|본문|날짜|참고|비고"
                          r"|note|source|file|link)(?:\*\*)?\s*[:：]", re.I)
# T-1431 dev5 (qa6 ii-a · ii-b · asis c2_1 t2): a bullet line `- <one word>: <value>` is an attribute
# of the body or of an option (기준: · 상태: · 결과: · 장점: …), not a body line. By shape, no label list;
# a numbered line (`1.` · `1-1.`) is never one, so a numbered body keeps such lines.
ATTR_LINE_RE = re.compile(r"^\s*(?:[-*+\u2022]\s+)?(?:\*\*)?[^\W\d_][^\s:：*`|/()\[\]]{0,11}(?:\*\*)?\s*[:：](?!/)")
PROBLEM_SECTION_RE = re.compile(r"^##[ \t]+problem[ \t]*$(.*?)(?=^##[ \t]|\Z)", re.M | re.S)
TITLE_RE = re.compile(r"^title:[ \t]*(.*)$", re.M)


# T-1431 dev6 (QA qa7 G1, reobs7 tobe c3_2): approve-by-word asks — 「이대로면 "확정"이라고 답해 주세요」,
# 「"T-002 확인"이라고 답해 주세요」, `Reply "approve" if it reads right`. The quoted word is blanked in the
# visible text, so CONFIRM_BODY_RE never saw it. Two shapes: (1) a quoted approve word, then (이)라고 + an
# answer verb + 주- (read on the raw line, URLs blanked); (2) a this-as-is condition (이대로면 · 그대로 가려면 …),
# then (이)라고 + an answer verb + 주-, whatever word is quoted. Silent: a statement (「"확정"이라고 답하셨어요」,
# 「확정되면 알려 드릴게요」), an option pick by letter (「"A" 라고 답해 주세요」), an answer verb with no 주-.
_ANSWER_ASK = (r"(?:(?:답|회신|말씀|입력)\s*(?:을\s*)?(?:해\s*)?|(?:적어|보내|써|남겨)\s*)"
               r"(?:주세요|주시면|주시겠어요|주실래요|주셔도|줘)")
_APPROVE_WORD = (r"(?<![가-힣A-Za-z])(?:확정|승인|확인|컨펌|동의|진행|좋아요|좋아|괜찮아요|괜찮아|네|예|ㅇㅇ|ㅇㅋ|오케이"
                 r"|ok|okay|yes|approved?|confirm(?:ed)?|lgtm|go)(?![가-힣A-Za-z])")
APPROVE_WORD_ASK_RE = re.compile(
    r"[\"“'‘「『`][^\"”'’」』`\n]{0,20}?" + _APPROVE_WORD + r"[^\"”'’」』`\n]{0,8}[\"”'’」』`]\s*"
    r"(?:이?라고|하고)?\s*(?:만\s*)?" + _ANSWER_ASK
    + r"|\b(?:reply|answer|respond|say|type|write)\s+(?:back\s+)?(?:with\s+)?[\"“'‘`][^\"”'’`\n]{0,20}?" + _APPROVE_WORD,
    re.I)
ASIS_KEYWORD_ASK_RE = re.compile(
    r"(?:이대로|그대로|이렇게)\s*(?:면|라면|가면|가려면|두려면|진행하려면|확정하려면|좋으면|좋다면)"
    r"[^.?!\n]{0,40}?(?:이?라고|하고)\s*(?:만\s*)?" + _ANSWER_ASK)


# T-1669 (QA qa9 reobs10 tobe c3_0): a body shown in a fenced block under a line that labels it
# (「**확인할 본문**」 · 「확인용 초안:」) is a body to confirm although no ask line says so; a fence with
# no such label (a code sample) is not.
FENCE_BODY_LABEL_RE = re.compile(r"(?:확인|검토|승인|확정)\s*(?:할|받을|용)\s*(?:본문|초안|내용|문구)|\bbody to (?:confirm|review)\b", re.I)


def fenced_body_labeled(lines):
    prev, fence = "", False
    for ln in lines:
        if FENCE_RE.match(ln):
            if not fence and FENCE_BODY_LABEL_RE.search(prev):
                return True
            fence = not fence
        elif ln.strip() and not fence:
            prev = ln
    return False


def confirm_body_asked(lines):
    if fenced_body_labeled(lines):
        return True
    for _i, raw, ln in visible_lines(lines):
        if CONFIRM_BODY_RE.search(ln) or CONFIRM_ASK_RE.search(ln) or BODY_CONFIRM_OPTION_RE.search(ln) \
                or ASIS_KEYWORD_ASK_RE.search(ln) or APPROVE_WORD_ASK_RE.search(URL_RE.sub(" ", raw)):
            return True
    return False


def ticket_body_section(path):
    try:
        if not path or not stat.S_ISREG(os.stat(path).st_mode):
            return None
        with open(path, encoding="utf-8", errors="replace") as f:
            m = BODY_SECTION_RE.search(f.read(K2_TICKET_READ_MAX))
    except OSError:
        return None
    return m.group(1) if m and m.group(1).strip() else None


def ticket_subject(path):
    """T-1431 dev5: a ticket's title + `## problem` section — what the decision is about."""
    try:
        if not path or not stat.S_ISREG(os.stat(path).st_mode):
            return ""
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(K2_TICKET_READ_MAX)
    except OSError:
        return ""
    return " ".join(m.group(1) for r in (TITLE_RE, PROBLEM_SECTION_RE) for m in [r.search(text)] if m)


def body_file_named(reply, open_dec, paths):
    """T-1431 dev5 (qa6 i-a · i-b): the reply names a `.md` file that a cited open decision is about
    (in its title or `## problem`) — the body sits in that file. Any other `.md` (a rationale path,
    PRD.md as the basis) is a citation, not the body."""
    names = set(MD_FILE_RE.findall(reply))
    return bool(names) and any(n in ticket_subject(paths.get(k)) for k in open_dec for n in names)


def body_list_lines(text_lines):
    """Lines of a body as shown (fences unwrapped): list or numbered lines that are not an
    option, a table row, a pick (option letter · recommendation · question form) or a line
    citing a ticket id (a decision named, not body text). T-1672 (qa10 c2_1 t2): a list line
    indented under an option line is that option's detail, not a body line."""
    out, opt_indent = 0, None
    for _i, raw, ln in body_lines(text_lines):
        indent = len(raw) - len(raw.lstrip())
        if raw.strip() and opt_indent is not None and indent <= opt_indent:
            opt_indent = None
        if OPTION_LINE_RE.match(raw):
            opt_indent = indent
            continue
        if opt_indent is not None or not (LIST_ITEM_RE.match(raw) or NUMBERED_LINE_RE.match(raw)):
            continue
        if TABLE_ROW_RE.match(raw) or _decision_marked(ln) \
                or BODY_CONFIRM_OPTION_RE.search(ln) or TICKET_ID_RE.search(raw) \
                or META_LINE_RE.match(raw) or ATTR_LINE_RE.match(raw) or "](" in raw or MD_FILE_RE.search(raw):
            continue
        out += 1
    return out


def body_findings(lines, reply, tickets, unknown, paths, found_keys, draft=False):
    """T-1431: [(key, reason)] for a body to confirm (draft and Stop alike), each only on a hit:
    `body:place` — the reply asks to confirm a body and no cited open decision holds it under
    `### 본문` (2+ list lines): a decision is cited (its section a link, a pointer, absent), or none
    is and the reply shows a 2+-group body; `body:groups` — the body sits in the ticket but its 2+
    groups carry no per-group numbers. The numbered no-ticket body is the question check's."""
    if "question" in found_keys or not confirm_body_asked(lines):
        return []
    cited = list(dict.fromkeys(m.group(1) for m in TICKET_ID_RE.finditer(reply)))
    if any(k in unknown for k in cited):
        return []   # fails open: an unreadable cited ticket covers
    open_dec = [k for k in cited if (tickets.get(k) or (None, None))[:2] == ("decision", "open")]
    secs = {k: ticket_body_section(paths.get(k)) for k in open_dec}
    placed = [(k, secs[k].split("\n")) for k in open_dec if secs[k] and body_list_lines(secs[k].split("\n")) >= 2]
    if placed:
        if any(numbered_shape(body_lines(b)) for _k, b in placed):
            return []
        for k, b in placed:
            g = body_groups(b)
            if g >= 2:
                return [("body:groups", BODY_GROUPS_NOTICE % (BODY_MOMENT[draft], k + "'s", g))]
        return []
    if not open_dec and any(GL_RE.search(t) for _i, _r, t in body_lines(lines)):
        return []   # per-group numbers already, no decision cited: the question check's (T-1495)
    shown = body_list_lines(lines) >= 2 or body_file_named(reply, open_dec, paths)
    if open_dec and (shown or any(secs.values())):
        return [("body:place", BODY_PLACE_NOTICE % (BODY_MOMENT[draft], open_dec[0] + "'s"))]
    if not open_dec and body_groups(lines) >= 2:
        return [("body:place", BODY_PLACE_NOTICE % (BODY_MOMENT[draft], "a new `type: decision` ticket's"))]
    return []


def draft_notices(lines, reply, tickets, paths, found_keys):
    """T-1431 (A): [(key, notice)] on the reply DRAFT only — the many-decision shape, only on a hit.
    The body-to-confirm lines moved to body_findings (T-1431 dev4: draft and Stop)."""
    out = []
    if not any(k.startswith("batch") for k in found_keys):
        units = decision_units(lines)
        if len(units) >= DRAFT_MANY_MIN and any(ASK_SENTENCE_RE.search(ln) for _i, _r, ln in visible_lines(lines)):
            out.append(("draft:many", DRAFT_MANY_NOTICE % (len(units), _shown_lines(units))))
    return out


# ---- T-1598: the ticket slot of a chat ask, and the open asks a user message may answer ----
# The waiting list and the statusline `req` read two places only: the ticket's `## options`
# table and the user's quote under its `### 확인` (prdt_lanes.ticket_body_waits_on_options). An
# ask put to the user in chat that is not in that table is invisible there, and an answer given
# in chat that never reaches `### 확인` leaves the ask standing. Both checks read ticket files and
# fixed structural markers only — never the reply's prose for what was asked, never the user's
# message for what was answered (T-1598 qa1/qa2: prose reading missed the real 「AA」, blocked yes/no
# asks under another ticket's table, read 'DB 먼저 확인해줘' as D · B; same class as T-1653).
# STOP/DRAFT (`slot:<ids>`): the last visible line is a question naming option letters (A–H) that
# match the nearest block of letter-led rows above it (`| A …`, `- A:`, `· A:`, `**A …**`; a block =
# contiguous rows holding 2+ letters — a lone row such as `**A 권장 이유:**` is not a block and never
# hides the one above it) — 2+ separate letters, or one row letter as a choice (`A로`), never a term
# (`A/B 테스트`) — and a ticket id on that line the rows are about (table_is_about) is open, not a
# `type: decision`, with neither an unanswered `## options` nor a linked open decision whose own
# table is filled (an empty `prdt tickets options` scaffold is no slot) → one finding.
# Wording: T-1598 inject-edit (Designer, 2026-11-30) — this line and the `[prdt answer]` line.
SLOT_REASON = (
    "[prdt options slot] line %d asks about %s, which %s no open options table. "
    "`prdt tickets options <id>` opens or links a decision ticket for it: the rows go there, the ask cites that id."
)
# POSTTOOLUSE (`[prdt answer]`, T-1598 = B): on the first PO Bash call after a user message, the
# tickets the PO's previous final reply named (order of first appearance) that still wait on the
# user — an open `type: decision`, or a work ticket with an unanswered in-ticket `## options` (one
# linking an open decision is named by that decision) — get one line. The message itself is never
# read for letters: whether it answers them is the PO's call. Once per user message (`prompt_id`,
# kept in run/question-check/answers/<session>.json); a ticket no longer open is not named.
ANSWER_REASON = (
    "[prdt answer] your last reply left open: %s. If this message answers any, quote the user "
    "verbatim: decision → `outcome` + close; else `### 확인` in its `## options`."
)
SLOT_Q_END_RE = re.compile(r"(?:[?？]|(?:까요|인가요|나요|죠))[\s.!*_()\[\]（）」』\"'~]*\Z")
# A letter-led option row: a table row, a list item (`-` `*` `+` `•` `·`) or a bold lead, then ONE
# capital A–H (optionally 안 / bold-closed), then whitespace . : ) | or end. `D-1` · `C-2` (a hyphen
# after the letter) and a capital that opens prose (`A를 …`, `Bash …`) are not rows.
LETTER_ROW_RE = re.compile(
    r"^\s*(?:\|\s*(?:\*\*)?|[-*+•·]\s+(?:\*\*)?|\*\*)([A-H])(?:안)?(?:\*\*)?(?=[\s.:)|]|$)")
OPTION_ROW_RE = re.compile(r"^\s*\|\s*(?:\*\*)?([A-Ha-h])(?:안)?(?:\*\*)?(?=[\s.:·)|]|$)")
# `A/B 테스트`: slash-joined letters then a word other than a choice word are one term, not options.
LETTER_TERM_RE = re.compile(r"(?<![A-Za-z0-9])[A-H](?:/[A-H])+(?=\s+(?!중|어느|가운데)[^\s?？])")
# One letter as a choice: `A로` · `A 로` · `A안으로` · `A (결정마다 …) 로` (the particle that picks).
ONE_LETTER_PICK_RE = re.compile(r"(?<![A-Za-z0-9])[A-H](?:안)?\s?(?:\([^()\n]*\)\s?)?(?:으)?로(?!그)")
ANSWER_IDS_MAX = 8
_LANES = []


def load_lanes():
    """prdt_lanes (beside prdt_safe_fs.py: the mirror bin/ or the source scripts/), or None."""
    if not _LANES:
        mod = None
        sd = os.environ.get("PRDT_SAFE_DIR")
        try:
            if sd and os.path.isfile(os.path.join(sd, "prdt_lanes.py")):
                if sd not in sys.path:
                    sys.path.append(sd)
                import prdt_lanes
                mod = prdt_lanes
        except Exception:
            mod = None
        _LANES.append(mod)
    return _LANES[0]


def _ticket_text(path):
    try:
        if not stat.S_ISREG(os.stat(path).st_mode):
            return None
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read(400000)
    except OSError:
        return None


def last_visible_line(lines):
    for i, _raw, text in reversed(visible_lines(lines)):
        if text.strip():
            return i, text
    return None


def _line_letters(raw):
    """Option letters the line offers as a choice: 2+ standalone capitals A–H (`A · B · C 중`, `B와 C`),
    or one capital with the picking particle (`A로`); a slash term (`A/B 테스트`) is no letter. Ids,
    code, quotes and links are blanked first."""
    t = TICKET_ID_RE.sub(" ", URL_RE.sub(" ", QUOTED_RE.sub(" ", raw)))
    t = LETTER_TERM_RE.sub(" ", t)
    letters = {m.group(0)[0] for m in OPTION_REF_RE.finditer(t)}
    if len(letters) == 1 and not ONE_LETTER_PICK_RE.search(t):
        return set()
    return letters


def letter_block(lines, qi):
    """(start, end, letters) of the nearest block of letter-led rows above line `qi`: a run of contiguous
    letter rows / table lines (outside fences and blockquotes) whose rows hold 2+ letters; `end` = its
    last letter row. A run with fewer letters (a lone `**A 권장 이유:**`) is passed over. None when none."""
    vis = [(i, r) for i, r, _t in visible_lines(lines) if i < qi]
    runs, cur = [], []
    for i, r in vis:
        if LETTER_ROW_RE.match(r) or r.lstrip().startswith("|"):
            if cur and cur[-1][0] != i - 1:
                runs.append(cur)
                cur = []
            cur.append((i, r))
        elif cur:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    for run in reversed(runs):
        rows = [(i, m.group(1)) for i, r in run for m in (LETTER_ROW_RE.match(r),) if m]
        letters = {lt for _i, lt in rows}
        if len(letters) >= 2:
            return run[0][0], rows[-1][0], letters
    return None


def offered_letters(lines, qi):
    """The letters the question on line `qi` offers from the letter block directly above it: 2+ letters
    on the line with one of them a row letter, or one picked letter that is a row letter (a
    recommend-led ask, `T-1674를 A로 진행할까요?`); else an empty set."""
    raw = lines[qi] if 0 <= qi < len(lines) else ""
    letters = _line_letters(raw)
    blk = letter_block(lines, qi)
    if not letters or blk is None or not (letters & blk[2]):
        return set()
    return letters if len(letters) >= 2 or letters <= blk[2] else set()


def table_is_about(lines, qi, tid):
    """The letter rows above line `qi` are about ticket `tid`: no ticket id is named between the rows and
    the question, or `tid` is named in the reply above or within the rows (another ticket's table
    followed by an ask about this one is not this one's fork)."""
    blk = letter_block(lines, qi)
    if blk is None:
        return False
    _start, end, _l = blk
    vis = visible_lines(lines)
    if not any(end < i < qi and TICKET_ID_RE.search(r) for i, r, _t in vis):
        return True
    return any(i <= end and any(m.group(1) == tid for m in TICKET_ID_RE.finditer(r)) for i, r, _t in vis)


def slot_findings(lines, tickets, paths):
    last = last_visible_line(lines)
    if not last:
        return []
    i, text = last
    # the question may close with its ticket id in parentheses ("…할까요? (T-1597)"): ids are not read as words
    if text.lstrip().startswith("|") or not SLOT_Q_END_RE.search(TICKET_ID_RE.sub("", text).rstrip()):
        return []
    if not offered_letters(lines, i):
        return []
    lanes = load_lanes()
    if lanes is None:
        return []
    missing = []
    for tid in dict.fromkeys(m.group(1) for m in TICKET_ID_RE.finditer(text)):
        row, path = tickets.get(tid), paths.get(tid)
        if not row or not path or row[1] != "open" or row[0] == "decision" \
                or not table_is_about(lines, i, tid):
            continue
        body = _ticket_text(path)
        if body is not None and not lanes.ticket_body_waits_on_options(body) \
                and _linked_decision(lanes, tickets, paths, body) is None:
            missing.append(tid)
    return [("slot:" + ",".join(missing), SLOT_REASON % (i + 1, ", ".join(missing), "has" if len(missing) == 1 else "have"))] if missing else []


def option_letters(text):
    """Letters of the option rows under the ticket's `## options`."""
    out, in_opt, fence = set(), False, False
    for ln in text.splitlines():
        if re.match(r"^[ \t]*(```|~~~)", ln):
            fence = not fence
            continue
        if fence:
            continue
        if re.match(r"^##[ \t]", ln):
            in_opt = bool(re.match(r"^##[ \t]+(options|대안)[ \t]*$", ln.rstrip(), re.I))
            continue
        if in_opt:
            m = OPTION_ROW_RE.match(ln)
            if m:
                out.add(m.group(1).upper())
    return out


def _linked_decision(lanes, tickets, paths, body):
    """T-1598: the first open `type: decision` ticket a work ticket's own `## options` links
    (`- T-<dec>`, prdt_lanes.options_linked_ids — the reader `prdt tickets options` uses) whose own
    `## options` table is filled (an unanswered table, or lettered rows), or None. The empty table
    `prdt tickets options` scaffolds is no slot (T-1598 qa2)."""
    for dec in lanes.options_linked_ids(body):
        row = tickets.get(dec)
        if not (row and row[0] == "decision" and row[1] == "open" and paths.get(dec)):
            continue
        dbody = _ticket_text(paths[dec])
        if dbody is not None and (lanes.ticket_body_waits_on_options(dbody) or option_letters(dbody)):
            return dec
    return None


def open_asks(reply, lanes, tickets, paths):
    """Ticket ids in the reply, in order of first appearance, that wait on the user: an open
    `type: decision`, or an open work ticket whose own `## options` is unanswered; a work ticket
    linking an open decision with a filled table is named by that decision."""
    out = []
    for m in TICKET_ID_RE.finditer(reply or ""):
        tid = m.group(1)
        row, path = tickets.get(tid), paths.get(tid)
        if not row or not path or row[1] != "open":
            continue
        if row[0] != "decision":
            body = _ticket_text(path)
            if body is None:
                continue
            dec = _linked_decision(lanes, tickets, paths, body)
            if dec:
                tid = dec
            elif not lanes.ticket_body_waits_on_options(body):
                continue
        if tid not in out:
            out.append(tid)
    return out[:ANSWER_IDS_MAX]


_SYSREM_RE = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)


def _prompt_text(rec):
    msg = rec.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, list):
        content = "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"
                            and isinstance(b.get("text"), str))
    return _SYSREM_RE.sub("", content).strip() if isinstance(content, str) else ""


def scan_last_prompt(path):
    """(key, prompt text, the PO reply text sent just before it | None) of the last main-session
    user prompt record, read from the transcript's end; None when unreadable."""
    try:
        size = os.path.getsize(path)
        total = min(size, TAIL_CHUNK)
        while True:
            with open(path, "rb") as f:
                f.seek(max(0, size - total))
                raw = f.read()
            lines = raw.decode("utf-8", "replace").split("\n")
            if size - total > 0:
                lines = lines[1:]
            hit, prev = None, None
            for jl in reversed(lines):
                jl = jl.strip()
                if not jl:
                    continue
                try:
                    rec = json.loads(jl)
                except Exception:
                    continue
                if not isinstance(rec, dict):
                    continue
                if hit is None:
                    if _is_prompt_record(rec):
                        if not _is_human_record(rec):
                            return None
                        hit = (("t:" + hashlib.sha256(jl.encode("utf-8")).hexdigest()[:16]), _prompt_text(rec))
                    continue
                prev = _text_of(rec)
                if prev is not None:
                    break
            if hit and (prev is not None or total >= size or total >= TAIL_MAX):
                return hit[0], hit[1], prev
            if total >= size or total >= TAIL_MAX:
                return None
            total = min(total + TAIL_CHUNK, TAIL_MAX, size)
    except Exception:
        return None


def _answers_path(ev):
    sid = re.sub(r"[^A-Za-z0-9_-]", "_", str(ev.get("session_id") or "nosession"))[:80]
    home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
    d = os.path.join(home, "run", "question-check", "answers")
    return d, os.path.join(d, sid + ".json")


def answer_reminder(ev, root):
    """The `[prdt answer]` line for the asks the PO's previous final reply left open, or None — once per
    user message. The state file is written on the first PO Bash call of each message (`prompt_id`);
    the shell pre-filter reads exactly that to skip python on the later calls (T-1598)."""
    pid = ev.get("prompt_id")
    if not (isinstance(pid, str) and pid):
        return None
    key = "p:" + re.sub(r"[^A-Za-z0-9_-]", "_", pid)[:80]
    d, p = _answers_path(ev)
    try:
        with open(p, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    if isinstance(st, dict) and st.get("eval") == key:
        return None
    sd = os.environ.get("PRDT_SAFE_DIR")
    if sd:
        try:
            if sd not in sys.path:
                sys.path.append(sd)
            import prdt_safe_fs
            home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
            dfd = prdt_safe_fs.open_dir(home, ("run", "question-check", "answers"), create=True, mode=0o700)
            try:
                prdt_safe_fs.write_atomic(dfd, os.path.basename(p), json.dumps({"eval": key}), 0o600)
            finally:
                os.close(dfd)
            prune_turn_files(d)
        except Exception:
            pass
    lanes = load_lanes()
    idx = ticket_index(root) if lanes is not None else None
    got = scan_last_prompt(ev.get("transcript_path")) if idx is not None else None  # None too when the latest prompt is not the user's
    if not got or not got[2]:
        return None
    tickets, _unknown, paths = idx
    ids = open_asks(got[2], lanes, tickets, paths)
    return ANSWER_REASON % ", ".join(ids) if ids else None


def findings(root, reply, turn_start, draft=False):
    """[(key, reason)] — every check that applies to `reply`, in block order
    (re-ask, batch-ask, question). `key` names the violation for the once-per-turn
    PostToolUse report (T-1389). [] when nothing applies or anything fails open.
    `draft` (PostToolUse only) adds the T-1431 draft-shape notices."""
    idx = ticket_index(root)
    if idx is None:
        return []
    tickets, unknown, paths = idx
    lines = reply.split("\n")
    out, reasked = judged_findings(root, lines, reply, tickets, paths, turn_start)
    question = shape_check(lines, tickets, unknown, reasked)
    if question:
        out.append(("question", question))
    if draft:
        out += draft_notices(lines, reply, tickets, paths, {k for k, _ in out})
    out += body_findings(lines, reply, tickets, unknown, paths, {k for k, _ in out}, draft)  # T-1431 dev4
    out += artifact_link_findings(reply, tickets, paths)  # T-1424 K2, key `k2:…`
    out += slot_findings(lines, tickets, paths)  # T-1598, key `slot:<ids>`
    return out


# T-1389: the reply draft a `prdt wordlist check … -` Bash call reads on stdin.
WORDLIST_STDIN_RE = re.compile(r"prdt\s+wordlist\s+check\b[^\n|;&]*?\s-(?=\s|$|[;&|)])")
HEREDOC_RE = re.compile(r"<<-?[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n(.*?)\n[ \t]*\2[ \t]*(?:\n|$)", re.S)
DQ_RE = re.compile(r'"((?:[^"\\]|\\.)*)"', re.S)
SQ_RE = re.compile(r"'([^']*)'", re.S)


def wordlist_draft(command):
    """The draft text of a `prdt wordlist check … -` command: the longest heredoc
    body, else the longest quoted string (double-quoted escapes undone); None
    when the command is not that check or carries no draft."""
    if not (isinstance(command, str) and WORDLIST_STDIN_RE.search(command)):
        return None
    bodies = [m.group(3) for m in HEREDOC_RE.finditer(command)]
    if not bodies:
        bodies = [re.sub(r'\\([\\"$`])', r"\1", m.group(1)) for m in DQ_RE.finditer(command)]
        bodies += [m.group(1) for m in SQ_RE.finditer(command)]
    bodies = [b for b in bodies if b.strip()]
    return max(bodies, key=len) if bodies else None


def turn_key(ev):
    """The turn this event belongs to: `prompt_id`, else a hash of the last
    main-session prompt record in the transcript tail; None when neither."""
    pid = ev.get("prompt_id")
    if isinstance(pid, str) and pid:
        return "p:" + pid
    try:
        path = ev.get("transcript_path")
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            f.seek(max(0, size - TAIL_MAX))
            raw = f.read().decode("utf-8", "replace").split("\n")
        for jl in reversed(raw):
            jl = jl.strip()
            if not jl:
                continue
            try:
                rec = json.loads(jl)
            except Exception:
                continue
            if isinstance(rec, dict) and _is_prompt_record(rec):
                return "t:" + hashlib.sha256(jl.encode("utf-8")).hexdigest()[:16]
    except Exception:
        return None
    return None


def prune_turn_files(d, keep_s=30 * 86400):
    """T-1445 B3: drop per-session turn records not touched for 30 days (the inbox-seen rule). Never raises."""
    try:
        now = time.time()
        for name in os.listdir(d):
            fp = os.path.join(d, name)
            try:
                if os.path.isfile(fp) and keep_s < now - os.stat(fp).st_mtime:
                    os.unlink(fp)
            except OSError:
                pass
    except OSError:
        pass


def unreported(ev, keys):
    """T-1389: the keys not yet reported this turn, recorded as reported now.
    No turn known → every key (nothing to dedupe against)."""
    turn = turn_key(ev)
    if turn is None:
        return list(keys)
    sid = re.sub(r"[^A-Za-z0-9_-]", "_", str(ev.get("session_id") or "nosession"))[:80]
    home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
    d = os.path.join(home, "run", "question-check", "turns")
    p = os.path.join(d, sid + ".json")
    try:
        with open(p, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    sent = st.get("sent") if isinstance(st, dict) and st.get("turn") == turn else None
    sent = [k for k in sent if isinstance(k, str)] if isinstance(sent, list) else []
    new = [k for k in keys if k not in sent]
    if new:
        try:
            os.makedirs(d, exist_ok=True)
            tmp = "%s.tmp%d" % (p, os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"turn": turn, "sent": sent + new}, f)
            os.replace(tmp, p)
            prune_turn_files(d)
        except OSError:
            pass
    return new


_LINE_MARKERS_RE = re.compile(r"^\s*(?:[-*+>#|]+\s*)*(?:\(?\d+(?:[-.]\d+)*[.)]\s*)?")
_NONWORD_RE = re.compile(r"[\W_]+")


def _line_grams(ln):
    """T-1647: the content bigrams of a line, hashed (the record keeps no draft text)."""
    s = _NONWORD_RE.sub("", _LINE_MARKERS_RE.sub("", unicodedata.normalize("NFKC", ln).lower(), count=1))
    gs = {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else ({s} if s else set())
    return {hashlib.blake2s(g.encode("utf-8"), digest_size=3).hexdigest() for g in gs}


def turn_keys(ev):
    """T-1647: every key this turn may be filed under — `prompt_id` and the transcript's last
    prompt record — so a draft recorded on PostToolUse is found at Stop whichever one each
    event carries."""
    keys = []
    pid = ev.get("prompt_id")
    if isinstance(pid, str) and pid:
        keys.append("p:" + pid)
    t = turn_key({k: v for k, v in ev.items() if k != "prompt_id"})
    if t:
        keys.append(t)
    return keys


def _drafts_path(ev):
    sid = re.sub(r"[^A-Za-z0-9_-]", "_", str(ev.get("session_id") or "nosession"))[:80]
    home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
    d = os.path.join(home, "run", "question-check", "drafts")
    return d, os.path.join(d, sid + ".json")


def _read_drafts(ev, keys):
    """The drafted lines recorded this turn (each a list of bigram hashes), or None when no
    draft was recorded."""
    _d, p = _drafts_path(ev)
    try:
        with open(p, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        return None
    if not (isinstance(st, dict) and isinstance(st.get("turns"), list) and set(st["turns"]) & set(keys)):
        return None
    seen = st.get("grams")
    if not isinstance(seen, list):
        return None
    return [[h for h in g if isinstance(h, str)] for g in seen if isinstance(g, list)]


def record_draft(ev, draft):
    """T-1647: add the draft's lines, as content bigram hashes, to this turn's record (all
    drafts of a turn together). Never raises."""
    keys = turn_keys(ev)
    if not keys:
        return
    seen = _read_drafts(ev, keys) or []
    new = [sorted(g)[:DRAFT_GRAMS_MAX] for g in map(_line_grams, draft.split("\n")) if g]
    merged = [list(t) for t in dict.fromkeys(tuple(g) for g in seen + new)][:DRAFT_LINES_MAX]
    d, p = _drafts_path(ev)
    sd = os.environ.get("PRDT_SAFE_DIR")
    if not sd:
        return
    try:
        if sd not in sys.path:
            sys.path.append(sd)
        import prdt_safe_fs
        home = os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")
        dfd = prdt_safe_fs.open_dir(home, ("run", "question-check", "drafts"), create=True, mode=0o700)
        try:
            prdt_safe_fs.write_atomic(dfd, os.path.basename(p), json.dumps({"turns": keys, "grams": merged}), 0o600)
        finally:
            os.close(dfd)
        prune_turn_files(d)
    except Exception:
        pass


def partial_draft_notice(ev, reply):
    """T-1647: the line naming what the draft check did not see of the sent `reply`, or None.
    A hit: no draft recorded this turn; or a reply ask line (a decision unit or an ask
    sentence) no draft line covers; or drafts covering under 1/DRAFT_PARTIAL_RATIO of the
    reply's content lines. Covered = by content (DRAFT_LINE_SEEN_MIN), never by bytes. Turn
    unknown → None (nothing to compare)."""
    keys = turn_keys(ev)
    if not keys:
        return None
    seen = _read_drafts(ev, keys)
    lines = reply.split("\n")
    if seen is None:
        return DRAFT_NONE_NOTICE if sum(1 for ln in lines if ln.strip()) > 1 else None
    body = [(i + 1, g) for i, g in enumerate(map(_line_grams, lines)) if g]
    drafted = [set(g) for g in seen]
    df = collections.Counter(h for _n, g in body for h in g)

    def covered(g):
        w = sum(1.0 / df[h] for h in g)
        return any(sum(1.0 / df[h] for h in g & d) >= DRAFT_LINE_SEEN_MIN * w for d in drafted)
    missing = [n for n, g in body if not covered(g)]
    if not missing:
        return None
    asks = set(decision_units(lines)) | {i + 1 for i, _r, t in visible_lines(lines) if ASK_SENTENCE_RE.search(t)}
    ask_missing = sorted(set(missing) & asks)
    shown = len(body) - len(missing)
    if not ask_missing and shown * DRAFT_PARTIAL_RATIO >= len(body):
        return None
    return DRAFT_PARTIAL_NOTICE % (shown, len(body),
                                   DRAFT_PARTIAL_ASKS % _shown_lines(ask_missing) if ask_missing else "")


def post_tool_main(ev, root):
    """T-1389: the checks on the draft a `prdt wordlist check -` call read, reported once per
    finding per turn as PostToolUse additionalContext. T-1598: plus the `[prdt answer]` line on the
    first PO Bash call of a user message, while the previous reply named a ticket still waiting on the user."""
    if ev.get("tool_name") != "Bash":
        return
    parts = []
    try:
        note = answer_reminder(ev, root)
    except Exception:
        note = None
    if note:
        parts.append(note)
    ti = ev.get("tool_input")
    draft = wordlist_draft(ti.get("command") if isinstance(ti, dict) else None)
    if draft:
        record_draft(ev, draft)  # T-1647: Stop compares the sent reply with what was checked
        turn_start, _ = scan_transcript(ev.get("transcript_path"))
        if turn_start is not None:
            found = findings(root, draft, turn_start, draft=True)
            new = set(unreported(ev, [k for k, _ in found]))
            reasons = [r for k, r in found if k in new]
            if reasons:
                # T-1424: a K2 notice alone asks for a ticket edit, not a draft fix — no draft tail.
                tail = "\n" + DRAFT_TAIL if any(not k.startswith("k2:") for k, _ in found if k in new) else ""
                parts.append("\n\n".join(reasons) + tail)
    if parts:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PostToolUse", "additionalContext": "\n\n".join(parts)}}))


# ---- shared hook_settings.py (generated from scripts/hooks/shared/hook_settings.py: edit there, then run splice.py) ----
# ---- hook settings (T-1439): KEEP byte-identical in prdt-lane-check.sh · prdt-question-check.sh · prdt-auto-open.sh · prdt-user-prompt.sh · prdt_cmd/settings.py ----
# key · env var (read first, as before; None = no env layer) · the env value that turns it off (None = seconds,
# "count" = a whole number 1..9999, "share" = a decimal 0..1) · default.
# T-1822: the count / share keys are thresholds a hook had as a constant (the default = that constant); a value
# that is not of the key's shape counts as absent, so the hook keeps the default.
# Files: $PRDT_HOME/overrides/hooks.conf (machine), <projectRoot>/.prdt/overrides/hooks.conf (project), `key = value`.
# Order: env > project > machine > default; a project line only turns hook.meta-backup off, never on.
# The PO's own checks (HOOK_PO_CHECKS) take no `off` from env (T-1785 A): that env value counts as unset.
# A file applies only while its bytes match the sha256 `prdt settings set|unset hook.*` recorded for its key
# in $PRDT_HOME/run/hooks-conf.sha256: `<sha256>  <key>` lines, then one last line `sig <hex>`, an ECDSA P-256 /
# SHA-256 signature (DER) over every byte before it (T-1774 A). It must verify under the public key pinned in
# HOOK_CONF_PIN (T-1785 A: one base64 SPKI DER line, written by install through an admin dialog). The pin counts
# only while it is a regular file (not a link) and it and every directory above it are owned by root and writable
# by no group or other; the keychain item's comment is never read here. The private key is the secret of the
# login-keychain item prdt-hooks-conf / signing-key, which macOS hands out only through an allow dialog.
# No pin, or a pin that fails those checks → every file counts as absent; no record, a signature that fails, or
# another sha256 → that file counts as absent. The pin and the record are read and verified once per process;
# no hooks.conf present → no pin read and no openssl call at all.
# Key = realpath($PRDT_HOME)/overrides/hooks.conf · realpath(<projectRoot>)/.prdt/overrides/hooks.conf; a link
# below that anchor (another project's overrides dir) → absent. A record that is a link → absent.
HOOK_SETTINGS = (
    ("hook.lane-check", "PRDT_LANE_CHECK", "off", "on"),
    ("hook.question-check", "PRDT_QUESTION_CHECK", "off", "on"),
    ("hook.meta-backup", "PRDT_META_BACKUP", "0", "on"),
    ("hook.viewer-ensure", "PRDT_VIEWER_ENSURE", "0", "on"),
    ("hook.layout-proposal", "PRDT_LAYOUT_PROPOSAL", "0", "on"),
    ("hook.auto-open-debounce-secs", "PRDT_AUTO_OPEN_DEBOUNCE_SECS", None, "30"),
    ("hook.viewer-regen-backoff-secs", "PRDT_VIEWER_REGEN_BACKOFF_SECS", None, "60"),
    ("hook.governor-warn-at", None, "count", "40"),        # prdt-call-governor.sh WARN_AT (the deny line stays 60)
    ("hook.batch-ask-min", None, "count", "4"),            # question-check BATCH_ASK_MIN · user-prompt MANY_DECISIONS_MIN
    ("hook.lang-min-share", None, "share", "0.2"),         # prdt-user-prompt.sh LANG_MIN_SHARE
    ("hook.hot-lines-every", None, "count", "3"),          # prdt-user-prompt.sh HOT_LINES_EVERY
    ("hook.dispatch-stale-hours", None, "count", "4"),     # prdt-dispatch-gate.sh STALE_H (count axes only)
    ("hook.dispatch-idle-mins", None, "count", "30"),      # prdt-dispatch-gate.sh IDLE_MIN (count axes only)
)
HOOK_PROJECT_OFF_ONLY = ("hook.meta-backup",)
HOOK_PO_CHECKS = ("hook.lane-check", "hook.question-check")   # T-1774 · T-1775: the PO cannot switch these off
HOOK_CONF_MAX = 65536   # bytes read from one hooks.conf; the rest counts as absent
HOOK_CONF_RECORD = ("run", "hooks-conf.sha256")
HOOK_CONF_PIN = "/Library/Application Support/prdt/hooks-conf.pub"   # root:wheel 0644 (T-1785 A)
HOOK_CONF_PIN_UID = 0   # owner of the pin and of every directory above it (root)
HOOK_CONF_OPENSSL = "/usr/bin/openssl"   # absolute: no PATH entry stands in for the verifier
HOOK_CONF_CACHE = {}   # "rec": (pin state, {real path: sha256}), once per process


def hook_conf_value(key, value):
    """`value` when a hooks.conf line may set `key` to it, else None (such a line counts as absent)."""
    spec = [s for s in HOOK_SETTINGS if s[0] == key]
    if not spec or value is None:
        return None
    if spec[0][2] is None:
        ok = value.isascii() and value.isdigit() and len(value) <= 5 and int(value) <= 86400
    elif spec[0][2] == "count":
        ok = value.isascii() and value.isdigit() and len(value) <= 4 and int(value) >= 1
    elif spec[0][2] == "share":
        import re
        ok = re.fullmatch(r"[01]?\.[0-9]{1,4}|[01]", value) is not None and float(value) <= 1
    else:
        ok = value in ("on", "off")
    return value if ok else None


def hook_conf_bytes(path, cap=HOOK_CONF_MAX):
    """The first `cap` bytes of a regular file at `path` (a link, FIFO, device or directory → None), read
    non-blocking: nothing at the path ever blocks the reader."""
    import stat
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            return None
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
    except (OSError, ValueError, TypeError):
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):   # swapped between the lstat and the open
            return None
        return os.read(fd, cap)
    except OSError:
        return None
    finally:
        os.close(fd)


def hook_conf_home():
    return os.environ.get("PRDT_HOME") or os.path.join(os.path.expanduser("~"), ".prdt")


def hook_conf_key(path):
    """The record key of a hooks.conf: its directory's real path + its name."""
    path = os.path.abspath(str(path))
    return os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))


def hook_conf_pubkey():
    """(state, public key): ("ok", base64 SPKI DER) from the pin; ("nopin", None) when there is no file at
    HOOK_CONF_PIN; ("badpin", None) when there is one, but it is a link or not a regular file, it or a directory
    above it is not root's or is writable by group or other, or it is not one key line."""
    import re
    import stat
    try:
        st = os.lstat(HOOK_CONF_PIN)
    except (OSError, ValueError, TypeError):
        return "nopin", None
    ok = stat.S_ISREG(st.st_mode) and st.st_uid in (0, HOOK_CONF_PIN_UID) and not st.st_mode & 0o022
    d = os.path.realpath(os.path.dirname(HOOK_CONF_PIN))
    while ok:
        try:
            st = os.stat(d)
        except OSError:
            ok = False
            break
        ok = st.st_uid in (0, HOOK_CONF_PIN_UID) and not st.st_mode & 0o022
        if os.path.dirname(d) == d:
            break
        d = os.path.dirname(d)
    m = re.fullmatch(rb"([A-Za-z0-9+/=]{40,400})\n?", (hook_conf_bytes(HOOK_CONF_PIN, 1024) if ok else None) or b"")
    return ("ok", m.group(1).decode("ascii")) if m else ("badpin", None)


def hook_conf_verify(body, sig, pub):
    """True when `sig` (DER) is the ECDSA P-256 / SHA-256 signature of `body` under `pub` (base64 SPKI DER).
    The key and the signature reach openssl on pipes; `body` on stdin."""
    import subprocess
    pem = "-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n" % "\n".join(
        pub[i:i + 64] for i in range(0, len(pub), 64))
    fds = []
    try:
        for data in (pem.encode("ascii"), sig):
            r, w = os.pipe()
            fds.append(r)
            os.write(w, data)
            os.close(w)
        p = subprocess.run([HOOK_CONF_OPENSSL, "dgst", "-sha256", "-verify", "/dev/fd/%d" % fds[0],
                            "-signature", "/dev/fd/%d" % fds[1]], input=body, pass_fds=fds,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
        return p.returncode == 0 and p.stdout.strip() == b"Verified OK"
    except (OSError, subprocess.SubprocessError):
        return False
    finally:
        for fd in fds:
            os.close(fd)


def hook_conf_split(data):
    """(body, signature) of a record: every byte before its last line, and that line `sig <lowercase hex>`
    decoded; None when the record is absent or not of that shape."""
    import re
    if not data or not data.endswith(b"\n"):
        return None
    head, nl, last = data[:-1].rpartition(b"\n")
    m = re.fullmatch(rb"sig ((?:[0-9a-f]{2}){8,160})", last)
    return (head + nl, bytes.fromhex(m.group(1).decode("ascii"))) if m else None


def hook_conf_record():
    """(pin state, {real path: sha256}): the state hook_conf_pubkey gives; the map = what `prdt settings` last
    signed ({} unless the record's signature verifies under the pinned key). Once per process."""
    if "rec" not in HOOK_CONF_CACHE:
        out, (state, pub) = {}, hook_conf_pubkey()
        parts = hook_conf_split(hook_conf_bytes(os.path.join(hook_conf_home(), *HOOK_CONF_RECORD), 1 << 20))
        if pub and parts and hook_conf_verify(parts[0], parts[1], pub):
            for line in parts[0].decode("utf-8", errors="replace").splitlines():
                digest, sep, p = line.partition("  ")
                if sep and p:
                    out[p] = digest
        HOOK_CONF_CACHE["rec"] = (state, out)
    return HOOK_CONF_CACHE["rec"]


def hook_conf_state(path):
    """(state, text) of one hooks.conf: ("absent" | "nopin" | "badpin" | "norecord" | "mismatch", None) or
    ("ok", text). `path` comes from hook_conf_paths (anchored at a real path): a link below the anchor → "absent"."""
    import hashlib
    data = hook_conf_bytes(path) if path and hook_conf_key(path) == str(path) else None
    if data is None:
        return "absent", None
    pin, rec = hook_conf_record()
    if pin != "ok":
        return pin, None
    want = rec.get(hook_conf_key(path))
    if want is None:
        return "norecord", None
    if hashlib.sha256(data).hexdigest() != want:
        return "mismatch", None
    return "ok", data.decode("utf-8", errors="replace")


def hook_conf_text(path):
    """The text of one hooks.conf `prdt settings` wrote, or None (absent, no record, or changed since)."""
    return hook_conf_state(path)[1]


def hook_conf_lines(path):
    """[(line number, key, value or None when the line has no `=`)] of one hooks.conf; [] when absent."""
    out = []
    for n, line in enumerate((hook_conf_text(path) or "").splitlines(), 1):
        line = line.split("#", 1)[0].strip()
        if line:
            k, eq, v = line.partition("=")
            out.append((n, k.strip(), v.strip() if eq else None))
    return out


def hook_conf_paths(root):
    """(layer, path) of each hooks.conf, anchored at the real path of $PRDT_HOME / the project root."""
    home = os.path.realpath(hook_conf_home())
    return (("machine", os.path.join(home, "overrides", "hooks.conf")),
            ("project", os.path.join(os.path.realpath(str(root)), ".prdt", "overrides", "hooks.conf") if root else None))


def hook_setting(key, root):
    """(value, layer) of one hook.* setting for the project at `root` (None = no project)."""
    _k, var, off, default = [s for s in HOOK_SETTINGS if s[0] == key][0]
    if var and var in os.environ and not (key in HOOK_PO_CHECKS and os.environ[var] == off):
        env = os.environ[var]
        if off is None:
            return (env or default), "env"
        return ("off" if env == off else "on"), "env"
    value, layer = default, "default"
    for lay, path in hook_conf_paths(root):
        for _n, k, v in (hook_conf_lines(path) if path else ()):
            got = hook_conf_value(k, v) if k == key else None
            if got is not None and not (lay == "project" and key in HOOK_PROJECT_OFF_ONLY and got != "off"):
                value, layer = got, lay
    return value, layer
# ---- end hook settings ----
# ---- end shared hook_settings.py ----


def main():
    ev = read_event()
    if ev is None:
        return
    event = ev.get("hook_event_name")
    if event == "PreToolUse":
        # T-1558: no persona calls AskUserQuestion — deny with the rule, inside a prdt project only
        ask_root = project_root(ev.get("cwd"), cross_tracks=True) if ev.get("tool_name") == "AskUserQuestion" else None
        if ask_root and hook_setting("hook.question-check", ask_root)[0] != "off":   # T-1439
            sys.stdout.write(json.dumps({"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": ASK_TOOL_DENY}}))
        return
    if event not in ("Stop", "PostToolUse") or ev.get("agent_type") != "prdt-po":
        return
    root = project_root(ev.get("cwd"))
    if not root or hook_setting("hook.question-check", root)[0] == "off":   # T-1439
        return
    global BATCH_ASK_MIN
    BATCH_ASK_MIN = int(hook_setting("hook.batch-ask-min", root)[0])   # T-1822: project > machine > 4
    if event == "PostToolUse":
        post_tool_main(ev, root)
        return
    if ev.get("stop_hook_active") is True:
        return
    turn_start, transcript_text = scan_transcript(ev.get("transcript_path"))
    reply = ev.get("last_assistant_message")
    if not (isinstance(reply, str) and reply.strip()):
        reply = transcript_text
    if not (isinstance(reply, str) and reply.strip()):
        return
    if turn_start is None:
        return
    # Stop is the last resort (T-1389): the final reply is judged in full, and a
    # reply that complies gets no output whatever was reported on PostToolUse.
    found = findings(root, reply, turn_start)
    # T-1424 K2: every Stop hit leaves one log line; it blocks only when K2_MODE is "block".
    for k, _r in found:
        if k.startswith("k2:"):
            judge_log("k2=%s %s" % (K2_MODE, k[3:]))
    reasons = [r for k, r in found if (K2_MODE == "block" or not k.startswith("k2:"))]
    if reasons:
        partial = partial_draft_notice(ev, reply)  # T-1647: only beside a block
        if partial:
            reasons.append(partial)
        block("\n\n".join(reasons) + "\n" + SENT_TAIL % lang_clause())


def _out_of_budget(*_):
    raise TimeoutError()


try:
    signal.signal(signal.SIGALRM, _out_of_budget)
    signal.alarm(RUN_BUDGET_S + JUDGE_TIMEOUT_S)
    main()
except BaseException:
    pass
sys.exit(0)
PYEOF
