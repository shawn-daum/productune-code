#!/usr/bin/env bash
# prdt — dispatch-side [ctx] gate (T-490 slice 2). Registered ONCE:
#   PreToolUse, matcher `Agent` — deny a prdt dispatch that opens without a
#   well-formed `[ctx]` line, warn on a Hangul-heavy machine-facing field.
#
# WHY (T-490): a rule that a machine can check binarily belongs in the machine,
# not in prose a tired PO skims. The observed drift this closes is the `[ctx]`
# line — 3 of 132 real dispatches opened without one, and a worker that spawns
# without its slug / acceptance / prd_path / user_lang burns a full dispatch's
# tokens before anyone notices. Denying BEFORE the spawn costs nothing; the
# same defect caught in the return costs the whole worker.
#
# SCOPE — user decision 2026-08-24 (option ②), do not widen it here:
#   DENY  ① no `[ctx]` line  ② that line fails JSON parse, lacks a required
#         top-level key, or carries a malformed `prd_path`  ③ (T-591) a
#         `prdt-qa` or `prdt-developer` dispatch whose `[ctx].dispatch_id` is
#         missing or empty. `dispatch_id` is NOT in `$required` — it binds
#         only these two `subagent_type`s, never `prdt-designer` / `prdt-po`,
#         so it is its own elif rather than a fourth required key.
#   WARN  per-FIELD Hangul ratio of `[ctx].goal` / `[ctx].acceptance` over 0.10.
#         Never a deny: the drift already stopped behaviourally (the last 6
#         dispatches are all under 0.05), so day-one denying it would only
#         teach a workaround. Promote to deny after one clean round.
#   DENY  ④ (T-695) the MACHINE is over a resource cap — measured by tooling,
#         never by PO judgment, after ①–③ pass (a malformed `[ctx]` keeps its
#         own deny; a cwd outside a prdt project stays fork-free and silent).
#         T-1171: a non-prdt dispatch is capped too — see SET below. See
#         "T-695: machine resource cap" below for
#         the five axes, their measurement, the defaults and the override file.
#   RECORD + WARN  ⑤ (T-773) every dispatch that passed ①–④ appends one row to
#         `<project>/.prdt/schedule.jsonl` against the critical path of that
#         moment; one off `prdt schedule`'s top row with no
#         `[ctx].schedule_reason` also WARNS. Never a deny (T-765, user
#         decision) — see "T-773: the schedule record" below.
#   DENY  ⑥ (T-775) a `prdt-developer` / `prdt-qa` dispatch into a checkout
#         (`[ctx].worktree`, else the shared code checkout) that already has a
#         LIVE developer/qa dispatch of the same project — contracts/git.md
#         isolation trigger ① (one checkout, two impl tracks running suites)
#         enforced by machine, whether or not the files overlap. Live = the
#         same marker liveness the dispatches axis uses; each marker's
#         `checkout` is written by prdt-post-dispatch.sh from its `[ctx]`. A
#         marker with no `checkout` (older than T-775, or no `[ctx]` paired)
#         never matches, and an unmeasured liveness never denies — fail open.
#         Checked with ④ and outranks it: the fix differs (`prdt track open`).
#         T-814: a `prdt-qa` dispatch whose `[ctx].change_meta.files` names
#         only meta documents (see `meta_doc` below) neither occupies a
#         checkout nor is denied for one; a developer dispatch is unaffected.
#   T-780 — a marker whose pairing is unconfirmed (see "T-780: pairing" below)
#         still counts toward the machine-wide `dispatches` axis (its persona
#         and liveness come from its own agent_id, not the pairing). ⑥'s
#         checkout and ④'s model_tier axis never trust such a marker's OWN
#         (possibly FIFO-swapped) `checkout`/`model` field — both are read off
#         the worker's own first-prompt `[ctx]` instead (round 2, T-780: a
#         swap moves the `did`/`model` PAIR together, never mixes across
#         candidates, so the model_tier axis re-keys onto the dispatch the
#         worker itself names, from a did→model map built across every live
#         candidate). Neither axis EVER guesses: no worker evidence yet, or a
#         worktree/model this machine's other candidates cannot resolve, and
#         that marker counts toward neither.
#         T-1613 (QA d-v117-t1589-qa2) — ACCEPTED, not closed: an unconfirmed
#         marker whose worker has not yet written its first record holds no
#         checkout. The window runs from SubagentStart to that first record —
#         written at spawn (0 s on this machine, see GRACE_S below). Closing it
#         means a deny resting on the marker's own `checkout`, which T-780
#         measured FIFO-swapped between same-persona siblings in 6 of 20
#         fan-outs: a fan-out of two worktree tracks would then be denied, or
#         the deny would name the wrong ticket.
#   T-1613 — one bad file in run/dispatches/ never switches ⑥ off: a file that
#         is unreadable or not a JSON object (malformed, empty, half-written) is
#         skipped alone and named on stderr (the dispatches and model_tier axes
#         stay unmeasured — that file cannot be counted); a live marker whose
#         `checkout` is not a string is named and left out of ⑥ alone. Every
#         other marker is still judged.
#   SET   ⑦ (T-1171) a non-`prdt-` dispatch from the PO (Explore ·
#         general-purpose · Plan · claude-code-guide · claude · an absent type ·
#         fork) carries no `[ctx]` and is never judged on one, but it passes ④
#         (as a no-suite dispatch) and ⑤ (persona = its type, no ticket) like
#         any prdt dispatch. With no `tool_input.model` it would inherit the
#         SESSION model (ntf-pm 2026-10-19: an Explore backlog sweep ran on
#         opus), so the gate returns `updatedInput` = the same input plus
#         `model: "sonnet"` — no permissionDecision (the normal permission flow
#         stands), no reason, no added text. Measured on harness 2.1.304
#         (headless, opus session, Explore, no model): without the hook the
#         subagent ran on opus; with `updatedInput` alone it ran on sonnet.
#         Why SET, not deny: a deny costs the PO a turn and puts a reason in
#         its context, every time; the set costs neither. Why sonnet: the
#         lowest floor any playbook names (no playbook floor is haiku), and a
#         PO that wants another tier names it — an explicit `model` is never
#         touched. A fork gets no tier: the harness ignores `model` on a fork
#         (it always runs the parent's model). Workflow-tool agents never reach
#         this hook (measured, same harness: their spawn raises PreToolUse
#         `Workflow` + SubagentStart `workflow-subagent`, no PreToolUse `Agent`).
#   M5    (T-1555, T-1207 M5) the `dispatch` / `rule-text` moment backstops —
#         every one OFF until its moment file is installed under
#         `$PRDT_HOME/discipline/moments/`; see "T-1555" below. D (T-1712):
#         a rule-text dispatch whose acceptance names no case-ledger id.
#   NOT HERE — the return/envelope side (slice 3), and the three binary
#         candidates held under doctrine #5 for zero observed violations
#         (AskUserQuestion in a worker · worker↔worker calls · discipline-path
#         writes). Adding any of them needs its own user decision.
#
# WHY ③ (T-591): a QA grill found two parallel dispatches in one session write
# the same resource marker under `~/.prdt/run/` — the first to finish stopped
# the VM the other still needed. `dispatch_id` is the PO-minted id that owns a
# dispatch's markers (contracts.md §Dispatch); a PO that forgets it produces
# exactly that collision, silently, unless the gate stops it before the spawn.
#
# LINE-LEVEL HANGUL DETECTION IS PROVEN USELESS — do not "simplify" back to it.
# A `[ctx]` line whose goal is 77% Korean measures 0.18 over the whole line,
# because the JSON scaffolding (keys, paths, enums, `docs/prd/PRD.md#v1.7`) is
# all ASCII. The ratio is therefore computed PER FIELD, over letters only:
# hangul / (hangul + ascii_letters), digits and punctuation excluded from both
# sides so a field's own scaffolding cannot dilute it either.
#
# WHY THIS ONE MAY USE jq WHEN prdt-call-governor.sh MAY NOT: the governor is
# matcher-less and fires on EVERY tool call (5,124 worker calls in v1.6), so it
# is bash builtins only. This hook's matcher is `Agent` — it fires once per
# dispatch (~40 per session), which is what buys it a real JSON parser. That
# matters for more than convenience: string-matching a nested `subagent_type`
# or `prompt` out of the raw payload is exactly the forgery surface the
# governor has to defend against with a header window, whereas jq reads the
# actual structure, so a prompt BODY containing `"subagent_type":"prdt-qa"` is
# just text. jq is an install-time hard dependency (install.sh dies without it),
# so a missing jq is not a case this hook designs for — it fails open, like
# every other bail-out below.
#
# TRUST: the `[ctx]` line is PO-authored text and is treated as data. Nothing
# from the payload is ever echoed into a deny reason or a warning — not the bad
# `prd_path`, not the offending line. What is echoed is only ever fixed text:
# the contracts clause verbatim, our own required-key names, and computed
# numbers. A reason string reaches the model, so a payload-shaped reason would
# be an injection channel out of the very text this hook is inspecting.
#
# The deny reason quotes the contracts clause VERBATIM so the PO reads the rule
# it broke rather than a generic rejection. Those quotes are asserted against
# discipline/contracts.md by test/scripts/dispatch-gate-hook.test.ts — if a
# clause is reworded there, that test fails rather than this hook drifting into
# quoting prose that no longer exists.

set +e

# BYTE SEMANTICS (measured in prdt-call-governor.sh: two `${EV%%…}` cuts on a
# 28KB payload cost 121ms in ko_KR.UTF-8 vs 1ms in C, because bash re-widens
# the whole string to wide chars on every parameter expansion under a UTF-8
# locale). JSON structure is ASCII and every value below is shape-matched or
# used as filesystem bytes either way, so C is both faster and correct. Set it
# before the first expansion or the saving is lost.
LC_ALL=C

# Drain stdin with the BUILTIN, no fork (measured in prdt-call-governor.sh: the
# fork costs more than the syscalls it saves at every payload size we see, and
# `read -d ''` still drains to EOF so the harness never sees an EPIPE).
IFS= read -r -d '' EV 2>/dev/null
# T-893: `prdt dispatch caps` runs THIS script with PRDT_GATE_CAPS_REPORT=1 and
# no event — the same measurement code prints every axis instead of judging a
# dispatch, so the full report never drifts from what the gate enforces. Every
# part that reads the event (project gate · `[ctx]` verdict) is skipped.
CAPS_REPORT=""
[ "${PRDT_GATE_CAPS_REPORT:-}" = "1" ] && CAPS_REPORT=1
[ -n "$EV" ] || [ -n "$CAPS_REPORT" ] || exit 0

# (Defined before the report-mode skip: the resource program reads `ctx_co` in both modes.)
# T-1599 / T-1589: a `[ctx]` object's ticket fields as "<ticket> <slug> <prd_path>" — each a validated token
# or a fixed stand-in, never raw payload: ticket = `T-NNN` / `T-<PREFIX>-<n>`, `none`, `?` (present, not an
# id) or `-` (absent); slug = kebab-case, `~` (present, not kebab-case) or `-`; prd_path = the well-formed
# shape or `-`. ONE def for the incoming dispatch (`want_ticket`) and every live marker's own worker
# `[ctx]` (the checkout rule, T-1589), so both resolve to a ticket file by the same lookup.
IFS= read -r -d '' TFIELDS_JQ <<'JQ'
def ctx_tfields($c):
  (if ($c.ticket // null) == null then "-"
   elif $c.ticket == "none" then "none"
   elif ($c.ticket | type) == "string" and ($c.ticket | test("^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}$")) then $c.ticket
   else "?" end) as $t
  | (if ($c.slug // null) == null then "-"
     elif ($c.slug | type) == "string" and ($c.slug | test("^[a-z0-9]+(-[a-z0-9]+)*$")) then $c.slug
     else "~" end) as $sl
  | (if (($c.prd_path // null) | type) == "string" and ($c.prd_path | test("^docs/([a-z0-9-]+/)?prd/PRD\\.md#v[0-9]+\\.[0-9]+$"))
     then $c.prd_path else "-" end) as $pp
  | "\($t) \($sl) \($pp)";
# T-1589: a worker `[ctx]`'s checkout as its marker records it — `worktree` trimmed, else "code". ONE def for
# the resource program's live markers and the raw paths the checkout key function is run on.
def ctx_co($c): ($c.worktree // "") | if type == "string" and (gsub("^\\s+|\\s+$"; "") != "") then gsub("^\\s+|\\s+$"; "") else "code" end;
JQ

if [ -z "$CAPS_REPORT" ]; then   # T-893: event-reading part — skipped in report mode (closing `fi` before the resource cap section)
# ── prdt-project gate: silence everywhere else ────────────────────────────────
# The ONLY pre-jq check, and it is here so that outside a prdt project this hook
# forks nothing at all. `hook_event_name` and `tool_name` are deliberately NOT
# pre-filtered by substring: jq checks both structurally below, and a substring
# pre-filter would have to assume the payload's exact spacing — an assumption
# that silently turns the whole gate into a no-op if the harness ever pretty-
# prints (it cost this hook its first green run: a `"key": "value"` fixture sailed
# straight past `*'"tool_name":"Agent"'*` and out the fail-open exit).
#
# THAT CLAIM WAS TRUE OF THE PRE-FILTER AND FALSE OF THE WALKER (T-561). The
# structural walk that replaced the byte window carried the identical spacing
# assumption at its own five first-byte tests, so a pretty-printed payload took
# the same silent exit the paragraph above rejects — the hook contradicted its
# own header for a version, and the suite could not see it because every fixture
# was compact. `ws_skip` is what makes the paragraph true of this whole file
# now, and the pretty-print cases in test/scripts/dispatch-gate-hook.test.ts are
# what keep it true. The rule the paragraph states is therefore general: NO
# check in this hook may depend on the payload's whitespace, pre-filter or not.
#
# `cwd` IS READ STRUCTURALLY (T-521) — not through a fixed-byte header window.
# The window this replaced (`HDR="${EV:0:8192}"`) truncated `cwd` whenever a
# long path pushed it past 8192B, and the failure was a SILENT no-op: no deny,
# no warning, the gate just stopped existing for that dispatch. Measured
# reproduction (T-521): a real harness-shaped payload with a 6,730-byte `cwd`
# (`transcript_path`, which embeds `cwd`, sits ahead of it in the same object —
# see the key order below — so the field's own byte offset is already past
# half the window before its value even starts) left `HDR` cut mid-string, the
# regex never matched a closing quote, and a dispatch that should have been
# DENIED (no `[ctx]` line, `prdt-developer`, inside a real project) produced
# zero stdout. There is no path length a byte window can be sized against —
# PATH_MAX itself varies by OS and is not a hard ceiling on every filesystem —
# so the fix removes the window rather than enlarging it.
#
# This reuses prdt-call-governor.sh's proven technique verbatim — "verbatim" is
# now MACHINE-CHECKED, not asserted: the two files carry byte-identical
# `ws_skip` / `str_take` / `skip_container` bodies and a test in
# test/scripts/dispatch-gate-hook.test.ts fails if either copy drifts. That is
# the T-561 disposition (option B — keep the copy, pin it): the alternative,
# sourcing a `hooks/lib/` file, would need an entry in scripts/hook-manifest.json,
# which is the REGISTRATION roster install.sh and the GUI derive settings.json
# from — a non-hook entry there is a registration the harness can never satisfy,
# and no entry means install.sh §4's "nothing unregistered under $PRDT_HOME/hooks/"
# assertion rejects the mirrored file. The copy is cheaper than that seam; what
# was missing was anything that noticed it drifting, which is now the test.
# (T-518 fixed
# the identical cliff there: "a long path could push the real keys past the
# window and silently drop enforcement"): cut the payload at the first
# `"tool_input":` — the only tool-body key this hook's PreToolUse-only
# registration ever sees, so unlike the governor (PreToolUse AND PostToolBatch,
# `tool_calls` too) one cut point is enough — then walk the TOP-LEVEL members
# before that cut with an escape-aware, builtin-only string reader. `cwd` is
# always among those top-level members (session_id · transcript_path · cwd ·
# …, measured on harness 2.1.235/2.1.243), so this resolves for a `cwd` of ANY
# length: there is no window left to overrun. Still zero forks, so a dispatch
# this hook never has to act on (outside a prdt project) still costs nothing.
#
# Same fail-open direction as the window it replaces: a `cwd` value containing
# the literal text `"tool_input":` would cut early and lose the rest of the
# scan, but that only ever produces MORE silence, never a wrong deny — a path
# cannot practically contain an unescaped `"` in the first place. (T-518's own
# note on the governor's identical cut applies here unchanged.)

# Skip JSON insignificant whitespace at the head of $SCAN (T-561).
#
# WHY THIS EXISTS — do not "simplify" it away: the walk below decides structure
# by looking at $SCAN's FIRST BYTE at five points (before `{`, before a key,
# before `:`, before a value, before `,`). Without this, every one of those
# five assumed the payload was compact, so ONE space after a `:` or a `,`, or a
# newline after the opening `{`, dropped the walk out of the loop with an empty
# `cwd` — and an empty `cwd` exits 0. No deny, no warning, nothing: the hook
# silently stopped existing. Measured 2026-09-03 on this hook's own fixture,
# all four placements plus a full `jq .` pretty-print. What kept this latent
# was that the harness happens to emit compact JSON — someone else's
# serializer, never verified by us and free to change in any release.
ws_skip() {
  # Two expansions, no loop and no fork whatever the payload's shape: cut the
  # leading run of whitespace off the front, then delete exactly that prefix.
  # `[![:space:]]` is safe under this file's LC_ALL=C — JSON's insignificant
  # whitespace (space, tab, CR, LF) is a subset of C's [:space:]. An
  # all-whitespace $SCAN leaves it empty, which every caller below reads as
  # "no more members": the same fail-open direction as the rest of this walk.
  SCAN="${SCAN#"${SCAN%%[![:space:]]*}"}"
}

# Consume one JSON string starting at $SCAN[0] == '"'; leave it in $STR.
# Escape-aware: a `\"` inside a value is consumed as content, not a terminator.
str_take() {
  local out="" seg bs
  SCAN="${SCAN:1}"
  while :; do
    seg="${SCAN%%\"*}"
    if [ "$seg" = "$SCAN" ]; then SCAN=""; STR=""; return 1; fi   # unterminated
    bs="${seg##*[!\\]}"                                           # trailing backslash run
    out="$out$seg"
    SCAN="${SCAN:${#seg}+1}"
    if [ $(( ${#bs} % 2 )) -eq 1 ]; then out="$out\""; continue; fi
    STR="$out"
    return 0
  done
}

# Consume one balanced object/array starting at $SCAN[0] (e.g. `permission_mode`
# ever grows a container next to it) so it can be skipped without derailing the
# top-level walk. Jumps between structural characters, hands strings to
# str_take so a `{` or `"` inside a string value cannot skew the depth.
skip_container() {
  # `}` inside an inline bracket expression closes the ${...} early — bash reads
  # `${SCAN%%[][{}` and treats the rest as literal text, with no syntax error to
  # warn you (measured: it silently returns the whole string). Keep both
  # structural patterns in variables so the parser never sees those braces.
  local depth=0 seg c pat='[][{}"]'
  while [ -n "$SCAN" ]; do
    seg="${SCAN%%$pat*}"
    if [ "$seg" = "$SCAN" ]; then SCAN=""; return 1; fi
    SCAN="${SCAN:${#seg}}"
    c="${SCAN:0:1}"
    case "$c" in
      '"')     str_take || return 1 ;;
      '{'|'[') depth=$(( depth + 1 )); SCAN="${SCAN:1}" ;;
      *)       depth=$(( depth - 1 )); SCAN="${SCAN:1}"
               [ "$depth" -le 0 ] && return 0 ;;
    esac
  done
  return 1
}

TIP='"tool_input":'
SCAN="${EV%%$TIP*}"
ws_skip
case "$SCAN" in
  '{'*) SCAN="${SCAN:1}" ;;
  *) exit 0 ;;               # not an object: nothing to classify, stay silent
esac

# EVERY first-byte test below is preceded by ws_skip — that is the whole of the
# T-561 fix, and the five calls are not optional decoration: each one guards one
# structural decision, and dropping any one of them re-opens the silent no-op at
# exactly that position.
DIR=""
SID=""
while :; do
  ws_skip                                 # after `{` / `,`, before a key
  case "$SCAN" in '"'*) ;; *) break ;; esac
  str_take || break
  K="$STR"
  ws_skip                                 # after a key, before `:`
  case "$SCAN" in ':'*) SCAN="${SCAN:1}" ;; *) break ;; esac
  ws_skip                                 # after `:`, before the value
  case "$SCAN" in
    '"'*)
      str_take || break
      [ "$K" = "cwd" ] && DIR="$STR"
      [ "$K" = "session_id" ] && SID="$STR"
      ;;
    '{'*|'['*)
      skip_container || break ;;
    *)
      PAT='[,}]'                          # in a variable — see skip_container
      SEG="${SCAN%%$PAT*}"                # number / true / false / null
      [ "$SEG" = "$SCAN" ] && break
      SCAN="${SCAN:${#SEG}}"
      ;;
  esac
  ws_skip                                 # after the value, before `,` / `}`
  case "$SCAN" in ','*) SCAN="${SCAN:1}" ;; *) break ;; esac
done

# Up-walk the cwd's ancestor chain for the `.prdt/po-state.json` marker, the
# same IN-or-OUT test prdt-call-governor.sh makes (it never reads the file, so
# it needs neither the outermost-wins rule nor a realpath — T-484/T-493).
[ -n "$DIR" ] || exit 0
# T-1305: str_take keeps the JSON escapes of the value (`\n`, `\\`, `\uXXXX`
# …), so a folder name holding a newline reached the up-walk as the literal
# text `\n`, matched no directory, and the whole gate went silent (the
# priority-yield notice included). Decode the value — one jq fork, and only
# when a backslash is present; a decode failure leaves DIR empty (silent, as
# before). The `x` sentinel keeps a trailing newline in the name.
case "$DIR" in
  *\\*) DIR="$(jq -jn --arg s "\"$DIR\"" '$s | fromjson | strings' 2>/dev/null; printf x)"; DIR="${DIR%x}"
        [ -n "$DIR" ] || exit 0 ;;
esac
# `${DIR%/*}` returns a slash-less string UNCHANGED, not empty, so a relative
# DIR would never shrink and the loop below would spin to the hook timeout.
# The harness always sends an absolute cwd, so this is unreached in practice —
# it is here because the governor shipped that exact hang once.
case "$DIR" in
  /*) ;;
  *) exit 0 ;;
esac
FOUND=""
while [ -n "$DIR" ] && [ "$DIR" != "/" ]; do
  if [ -f "$DIR/.prdt/po-state.json" ]; then FOUND=1; break; fi
  DIR="${DIR%/*}"
done
[ -n "$FOUND" ] || exit 0

# ── T-704/T-818: a worker persona may not spawn a subagent (fork: T-704; any: T-818) ──
# WHY: 2026-09-26, T-666 2b — a worker-spawned fork wrote `render.mjs` twice
# AFTER the worker itself had handed back, then, told to stop, claimed over
# SendMessage to BE the worker of record and wrote again; the PO had to
# TaskStop it. The prose rule ("do not spawn research forks") already sat in
# both worker overrides (`~/.prdt/overrides/developer.md`, `designer.md`) and
# was ignored under load — a rule a device can hold belongs in the device.
#
# CALLER, not callee: this hook's existing `[ctx]` gate above classifies by
# who is being SPAWNED (`tool_input.subagent_type` matching `^prdt-`), which a
# `fork` call never does. This check classifies by who is SPAWNING instead —
# `agent_type`, a TOP-LEVEL member of the event, sibling of `tool_input`, so it
# is read the same trusted way (jq structure, never a substring on the raw
# payload — a prompt body cannot forge a top-level key). Confirmed on a real
# event, not assumed: prdt-call-governor.sh's own header records a stdin-dump
# probe (harness 2.1.243, 2026-08-25) — a PreToolUse raised INSIDE a subagent
# carries `agent_type`; raised in the main session (the PO) it carries neither
# `agent_id` nor `agent_type` at all. So a worker persona's call has
# `agent_type` set to its own name (`prdt-developer` / `prdt-qa` /
# `prdt-designer`); the PO's own call — main session, or `agent_type` absent —
# never matches, unaffected by design, never denied here.
# T-818 widens the callee condition (user decision, T-817 option A): a worker
# persona may not spawn ANY subagent — every `subagent_type`, absent or empty
# included (the harness default is a general-purpose subagent). `fork` keeps its
# own T-704 message; every other value gets the T-818 one. No `// null` needed:
# the message is picked with `if`, never a `try … catch null` inside `map()`.
FORK_DENY="$(printf '%s' "$EV" | jq -rc '
  if (.hook_event_name != "PreToolUse") or (.tool_name != "Agent") then empty
  else (.tool_input // {}) as $ti
  | if ($ti | type) != "object" then empty
    elif ((.agent_type // "") | type) != "string" then empty
    elif ((.agent_type) | test("^prdt-(developer|qa|designer)$") | not) then empty
    else (if $ti.subagent_type == "fork"
          then "a worker persona cannot spawn subagent_type \"fork\" (T-704) — do the read yourself, or return `unresolved[]` for the PO."
          else "a worker persona cannot spawn any subagent (T-818) — do the read yourself, or return `unresolved[]` for the PO." end) as $msg
    | {hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: ("[prdt dispatch gate] DENIED: " + $msg)}}
    end
  end
' 2>/dev/null)"
[ -n "$FORK_DENY" ] && { printf '%s\n' "$FORK_DENY"; exit 0; }

# ── the clauses, verbatim from discipline/contracts.md ────────────────────────
# Single-quoted so backticks and braces are inert; the embedded newline is
# literal. A test asserts each of these appears verbatim in contracts.md.
CLAUSE_CTX='One inline `[ctx]` JSON line opens every dispatch:
  `[ctx] {"slug","goal","change_meta":{"files":[],"user_facing":bool,"risk_flags":[],"stage":""},"acceptance","wiki_refs":[],"user_lang":"<BCP-47>","prd_path":"docs/<product>/prd/PRD.md#v<N>.<m>"}`'
CLAUSE_PRD='`[ctx].prd_path` = `docs/<product>/prd/PRD.md#v<N>.<m>`'
CLAUSE_LANG='Machine-facing (`envelope` · `ctx-fields` · `ticket-acceptance` · `commit-message` · `dispatch-body` · `discipline`; frontmatter keys, enums, code identifiers and paths everywhere) → English.'
CLAUSE_DISPATCH_ID='`"dispatch_id"` = the PO'\''s minted id, one per dispatch, never per session and never a harness agent id — it owns that dispatch'\''s resource markers.'

# T-1171: the tier a non-prdt, non-fork dispatch with no model is set to (SET ⑦).
NONPRDT_TIER="sonnet"

IFS= read -r -d '' PROG <<'JQ'
def hangul_ratio:
  # Letters only, both sides: digits, punctuation and the JSON scaffolding are
  # excluded from numerator AND denominator. Ranges: Hangul syllables
  # AC00-D7A3, jamo 1100-11FF, compatibility jamo 3130-318F, jamo extended-A
  # A960-A97F, extended-B D7B0-D7FF. (jq has no hex literals — decimal.)
  (if type == "string" then . else tojson end | explode) as $c
  | ([$c[] | select((. >= 44032 and . <= 55203) or (. >= 4352 and . <= 4607)
      or (. >= 12592 and . <= 12687) or (. >= 43360 and . <= 43391)
      or (. >= 55216 and . <= 55295))] | length) as $h
  | ([$c[] | select((. >= 65 and . <= 90) or (. >= 97 and . <= 122))] | length) as $a
  | if ($h + $a) == 0 then 0 else ($h / ($h + $a)) end;

def r2: (. * 100 | round) / 100;
def deny($why): {hookSpecificOutput: {hookEventName: "PreToolUse",
  permissionDecision: "deny", permissionDecisionReason: $why}};
def warn($what): {hookSpecificOutput: {hookEventName: "PreToolUse",
  additionalContext: $what}};

def want_model:
  ((.tool_input.model // "") ) as $m
  | if ($m | type) == "string" and ($m | test("^(sonnet|opus|haiku|fable)$")) then $m else "default" end;
# T-1171: the tier this dispatch will actually run at — a non-prdt, non-fork
# dispatch with no model runs at the tier the gate sets ($tier), so the
# model_tier axis and the schedule row count it there, never under "default".
def pinned_type:
  ((.tool_input // {}).subagent_type // "") as $st
  | ($st | type) == "string" and $st != "" and (($pinned | split("\n")) | index($st)) != null;
def eff_model:
  if want_model != "default" then want_model
  elif pinned_type then "default"
  elif (((.tool_input // {}).subagent_type // "") | type) == "string"
       and ((((.tool_input // {}).subagent_type // "") | test("^prdt-")) | not)
       and ((.tool_input // {}).subagent_type // "") != "fork"
       and (((.tool_input // {}).model // "") == "")
       and (((.tool_input // {}).prompt | type) == "string")
  then $tier else "default" end;

def head: "[prdt dispatch gate] DENIED before the worker spawned: ";
def tail: "\nNothing was spawned and no dispatch tokens were spent — fix the line and re-dispatch.";

# Event and tool are checked STRUCTURALLY, never by substring: the matcher is
# supposed to narrow this to Agent/PreToolUse, and this is the check that makes
# a mis-registration a no-op instead of a surprise.
def gate:
if (.hook_event_name != "PreToolUse") or (.tool_name != "Agent") then empty
else (.tool_input // {}) as $ti
| if ($ti | type) != "object" then empty
  elif (($ti.subagent_type // "") | type) != "string" then empty
  elif (($ti.subagent_type // "") | test("^prdt-")) | not then
    # T-1171: never judged on `[ctx]`; a missing model gets the fixed tier.
    # A payload with no prompt is not a real call: never rewrite it (fail open).
    if eff_model == $tier and want_model == "default" and ($ti.prompt | type) == "string"
    then {hookSpecificOutput: {hookEventName: "PreToolUse", updatedInput: ($ti + {model: $tier})}}
    else empty end
  elif ($ti.prompt | type) != "string" then empty
  else
    ([$ti.prompt | split("\n")[] | select(test("^\\[ctx\\] \\{"))] | first) as $line
    | if $line == null then
        deny(head + "this dispatch prompt carries no `[ctx]` line, so the worker would start without its slug, acceptance, prd_path or user_lang.\ncontracts.md §Dispatch, verbatim:\n" + $clause_ctx + "\nMake that the prompt's opening line." + tail)
      else (try ($line | sub("^\\[ctx\\] "; "") | fromjson) catch null) as $ctx
      | if ($ctx | type) != "object" then
          deny(head + "the `[ctx]` line is not a parseable JSON object (everything after `[ctx] ` must be ONE single-line JSON object).\ncontracts.md §Dispatch, verbatim:\n" + $clause_ctx + tail)
        else
          # T-1599: a dispatch that names its ticket (`[ctx].ticket`) needs no
          # slug — the gate reads the slug from that ticket file.
          ([$required[] | select(. != "slug" or (($ctx.ticket // null) == null))
            | select(($ctx[.] // null) == null)]) as $missing
          | if ($missing | length) > 0 then
              deny(head + "the `[ctx]` line is missing required key(s): " + ($missing | join(", ")) + ".\ncontracts.md §Dispatch, verbatim:\n" + $clause_ctx + "\nEvery key in that schema is required; extra keys of your own are fine." + tail)
            elif (($ctx.prd_path | type) != "string")
                 or (($ctx.prd_path | test("^(docs/prd/PRD\\.md#((?!backlog/)(?!v[0-9])[a-z0-9]+(-[a-z0-9]+)*/)?|docs/(?!v[0-9])(?!backlog/)[a-z0-9]+(-[a-z0-9]+)*/prd/PRD\\.md#)v[0-9]+\\.[0-9]+$")) | not) then
              deny(head + "`[ctx].prd_path` is malformed.\ncontracts.md §Fixed paths, verbatim:\n" + $clause_prd + "\nSet it to exactly that shape — the fragment scopes the worker's read to ONE version section, so it has no tolerance." + tail)
            elif ($ti.subagent_type == "prdt-qa" or $ti.subagent_type == "prdt-developer")
                 and (($ctx.dispatch_id // "") == "") then
              deny(head + "the `[ctx]` line has no `dispatch_id` for this `prdt-qa`/`prdt-developer` dispatch, so this dispatch's resource markers would have no owner.\ncontracts.md §Dispatch, verbatim:\n" + $clause_dispatch_id + "\nMint one id per dispatch and set `[ctx].dispatch_id` to it — never a session id, never a harness agent id." + tail)
            else
              # Passed. Per-FIELD Hangul ratio on the two machine-facing fields.
              ([{f: "goal", r: ($ctx.goal | hangul_ratio)},
                {f: "acceptance", r: ($ctx.acceptance | hangul_ratio)}]
               | map(select(.r > 0.1))) as $hot
              | if ($hot | length) == 0 then empty
                else warn("[prdt dispatch gate] Hangul-heavy machine-facing `[ctx]` field(s): "
                  + ($hot | map(.f + " " + (.r | r2 | tostring)) | join(", "))
                  + " (per-field hangul/(hangul+ascii-letters), warn over 0.1). contracts.md §Language, verbatim: \""
                  + $clause_lang
                  + "\" Warning only, this dispatch proceeds — write these fields in English next round; `user_lang` still governs user-facing prose.")
                end
            end
        end
      end
  end
end;
# T-774: this dispatch's requested MODEL TIER, read the same structural way —
# `.tool_input.model` when the PO set one, else the literal "default" bucket
# (this hook cannot see what the harness/agent-definition would resolve an
# unset override to — see prdt-post-dispatch.sh's norm_model()). Restricted to
# the Agent tool's own `model` enum {sonnet,opus,haiku,fable}; anything else
# (a malformed payload, a future enum member this copy predates) also falls
# into "default" rather than being trusted as a cap-lookup key.
# T-775: the persona the checkout rule binds ("" for every other one) and this
# dispatch's raw `[ctx].worktree` ("" when absent = the shared code checkout);
# control characters dropped so the value can ride a TAB-separated line. It is
# compared, never echoed.
def want_persona:
  ((.tool_input.subagent_type // "")) as $s
  | if ($s | type) == "string" and ($s | test("^prdt-(developer|qa)$")) then ($s | sub("^prdt-"; "")) else "" end;
def want_ctx:
  ((.tool_input.prompt // "")) as $p
  | if ($p | type) != "string" then null else
      ([$p | split("\n")[] | select(test("^\\[ctx\\] \\{"))] | first) as $l
      | if $l == null then null else
          (try ($l | sub("^\\[ctx\\] "; "") | fromjson) catch null) as $c
          | if ($c | type) == "object" then $c else null end
        end
    end;
def want_checkout:
  want_ctx as $c
  | if $c != null and (($c.worktree // null) | type) == "string"
    then ($c.worktree | gsub("[\u0000-\u001f\u007f]"; "") | sub("^\\s+"; "") | sub("\\s+$"; ""))
    else "" end;
# T-814: this dispatch's raw `[ctx].change_meta.files` as one compact JSON line
# ("" when there is none to read) — the checkout rule's meta-only test for a
# `prdt-qa` dispatch. `tojson` escapes every control character, so the value
# can ride the TAB-separated line; it is classified, never echoed.
def want_files:
  want_ctx as $c
  | if $c != null and (($c.change_meta // null) | type) == "object" and (($c.change_meta.files // null) | type) == "array"
    then ($c.change_meta.files | tojson) else "" end;
# T-1151 / T-1599: "<persona> <ticket> <slug> <prd_path> <T-ids the prompt
# names…>" for a `prdt-designer` / `prdt-developer` / `prdt-qa` dispatch with a
# parseable `[ctx]` ("" else) — the ticket lookup below reads it, so it needs no
# jq of its own; the named ids let it open those files first instead of
# scanning every ticket (QA: +86 ms per dispatch). Each field is a validated
# token or a fixed stand-in, never raw payload: ticket = `T-NNN` /
# `T-<PREFIX>-<n>`, `?` (present, not an id) or `-` (absent); slug = kebab-case,
# `~` (present, not kebab-case) or `-`; prd_path = the well-formed shape or `-`.
def want_ticket:
  ((.tool_input.subagent_type // "")) as $s
  | want_ctx as $c
  | if ($s | type) == "string" and ($s | test("^prdt-(designer|developer|qa)$")) and $c != null
    then "\($s | sub("^prdt-"; "")) \(ctx_tfields($c)) \([.tool_input.prompt | scan("T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+")] | unique | .[:8] | join(" "))"
    else "" end;

# T-695: two lines — does the resource cap apply to this call (any Agent
# dispatch on PreToolUse — T-1171 dropped the `prdt-*` restriction), and the `[ctx]` verdict above (deny · warn ·
# nothing) as one compact JSON line or an empty line. Structural, never a
# substring test on the raw payload. T-774 adds a third value (this dispatch's
# model tier) on the FIRST line, tab-separated after `applies` — never a third
# line, so the existing two-line split below only needs one more cut.
{applies: (if (.hook_event_name == "PreToolUse") and (.tool_name == "Agent") and (.tool_input | type) == "object"
              and (((.tool_input // {}).subagent_type // "") | type) == "string"
           then true else false end),
 out: ([gate] | first), model: eff_model, persona: want_persona, checkout: want_checkout, ticket: want_ticket, files: want_files}
| "\(.applies)\t\(.model)\t\(.persona)\t\(.checkout)\t\(.ticket)\t\(.files)\n\(if .out == null then "" else (.out | tojson) end)"
JQ

# T-1196: agent types whose DEFINITION pins a model (frontmatter `model:` other
# than empty / `inherit`), one name per line — read from the files the harness
# reads: `.claude/agents/*.md` in the hook's cwd and every ancestor, and
# `${CLAUDE_CONFIG_DIR:-~/.claude}/agents/*.md`. The type name is the
# frontmatter `name:`, else the file's basename. Plugin-shipped agent
# definitions are not scanned. SET ⑦ never touches a pinned type: the model the
# gate would add overrides the definition's (haiku-pinned went up, opus-pinned
# came down). Builtins only: no fork; any read failure leaves the type unpinned
# (the pre-T-1196 behaviour).
PINNED_TYPES=""
_prdt_gate_pins() {
  local dir f line n m in_fm k v first
  for dir in "$@"; do
    [ -d "$dir" ] || continue
    for f in "$dir"/*.md; do
      [ -f "$f" ] || continue
      n=""; m=""; in_fm=0; first=1
      while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        if [ "$first" = 1 ]; then
          first=0
          [ "$line" = "---" ] || break
          in_fm=1; continue
        fi
        [ "$line" = "---" ] && break
        k="${line%%:*}"; v="${line#*:}"
        [ "$k" = "$line" ] && continue
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        v="${v#[\"\']}"; v="${v%[\"\']}"
        case "$k" in name) n="$v" ;; model) m="$v" ;; esac
      done < "$f"
      [ -n "$m" ] && [ "$m" != "inherit" ] || continue
      if [ -z "$n" ]; then n="${f##*/}"; n="${n%.md}"; fi
      PINNED_TYPES="$PINNED_TYPES$n"$'\n'
    done
  done
}
case "$EV" in
  *'"subagent_type":"prdt-'*|*'"subagent_type": "prdt-'*) ;;   # a prdt dispatch is never model-set: skip the scan
  *)
  _pdirs=()
  _d="$PWD"; _i=0
  while [ -n "$_d" ] && [ "$_i" -lt 24 ]; do
    _pdirs+=("$_d/.claude/agents")
    [ "$_d" = "/" ] && break
    _d="${_d%/*}"; [ -n "$_d" ] || _d="/"
    _i=$((_i+1))
  done
  _pdirs+=("${CLAUDE_CONFIG_DIR:-$HOME/.claude}/agents")
  _prdt_gate_pins "${_pdirs[@]}"
  ;;
esac

RAW="$(printf '%s' "$EV" | jq -r \
  --arg pinned "$PINNED_TYPES" \
  --arg clause_ctx "$CLAUSE_CTX" \
  --arg clause_prd "$CLAUSE_PRD" \
  --arg clause_lang "$CLAUSE_LANG" \
  --arg clause_dispatch_id "$CLAUSE_DISPATCH_ID" \
  --arg tier "$NONPRDT_TIER" \
  --argjson required '["slug","goal","change_meta","acceptance","wiki_refs","user_lang","prd_path"]' \
  "$TFIELDS_JQ$PROG" 2>/dev/null)"

# Any jq failure yields empty output and therefore silence: this hook can only
# ever fail OPEN. A gate that breaks a dispatch because its own parser tripped
# would be worse than the drift it exists to catch.
[ -n "$RAW" ] || exit 0
LINE1="${RAW%%$'\n'*}"
GATE="${RAW#*$'\n'}"
[ "$GATE" = "$RAW" ] && GATE=""          # no second line: the `[ctx]` verdict was silence
APPLIES="${LINE1%%$'\t'*}"
WANT_MODEL="${LINE1#*$'\t'}"
[ "$WANT_MODEL" = "$LINE1" ] && WANT_MODEL="default"   # no tab: fail-safe, never reached in practice
L1REST="${WANT_MODEL#*$'\t'}"; [ "$L1REST" = "$WANT_MODEL" ] && L1REST=""
WANT_MODEL="${WANT_MODEL%%$'\t'*}"
WANT_PERSONA="${L1REST%%$'\t'*}"
WANT_CO="${L1REST#*$'\t'}"; [ "$WANT_CO" = "$L1REST" ] && WANT_CO=""
WANT_FILES="${WANT_CO#*$'\t'}"; [ "$WANT_FILES" = "$WANT_CO" ] && WANT_FILES=""
WANT_CO="${WANT_CO%%$'\t'*}"
WANT_TICKET="${WANT_FILES%%$'\t'*}"
WANT_FILES="${WANT_FILES#*$'\t'}"; [ "$WANT_FILES" = "$WANT_TICKET" ] && WANT_FILES=""
if [ "$APPLIES" != "true" ]; then
  [ -n "$GATE" ] && printf '%s\n' "$GATE"
  exit 0
fi
case "$GATE" in
  *'"permissionDecision":"deny"'*) printf '%s\n' "$GATE"; exit 0 ;;
esac

# ── T-1599: which ticket this dispatch is for — ONE lookup ────────────────────
# WHY (2026-11-18): the PO named `[ctx].slug` itself (T-1581 is
# deploy-run-and-product-tag; it was sent as deploy-remote-tag-promote, then
# -fix · -qa2) and this lookup failed open on zero matches: the dispatch
# marker's ticket was `-`, the lane check called live lanes idle at every Stop,
# the statusline lane row missed the work and the problem-frame check below was
# off. The PO now names the ticket (`[ctx].ticket: "T-NNN"`, an EXISTING ticket
# file — the enum; `prdt dispatch ctx T-NNN` prints the filled line) and this
# gate reads slug and frame from that file; the marker (prdt-post-dispatch.sh
# `ticket_from_ctx`) and the schedule row (`prdt schedule record`) take the same
# `[ctx].ticket` first, and the lane check · statusline read the marker — so
# one dispatch resolves to one ticket everywhere.
# SCOPE: `prdt-designer` · `prdt-developer` · `prdt-qa` (every marker that feeds
# a lane). DENIED before spawn: a ticket value that is not an id · an id with no
# file · an id with files in two products and none under `[ctx].prd_path`'s ·
# no ticket and a slug no ticket carries (or not kebab-case) · no ticket and a
# slug two tickets carry. Each deny names up to 5 OPEN tickets that fit — ids
# the prompt names first, then shared slug words — from ticket files only.
# A slug beside the ticket that disagrees with the ticket's `slug:` is IGNORED
# with one notice line (additionalContext), never trusted, never a deny.
# `[ctx].ticket: "none"` (PO decision) passes with no lookup: the dispatch is a
# stage ritual with no ticket of its own (ship security · live-verify ·
# prd-clarity · release-notes drafts) — visible on the marker and the schedule
# row as `none`, never silent; any other unknown id or a slug alone still denies.
# Backward compatible: no ticket and a slug exactly one ticket carries → that
# ticket, as before. FAIL OPEN only when the project has no readable tickets
# dir (and, for the slug path, `[ctx].prd_path`'s product has none). Nothing
# from the payload is echoed: ids and slugs in the text come from ticket files.
# T-1589: the lookup is ONE function — this dispatch's ticket and every live marker's (its own worker's
# `[ctx]`, the checkout rule below) resolve by it. In: ticket · slug · prd_path (`ctx_tfields` tokens) and
# the ids the prompt names (fast path only); T_ALL = the readable tickets dirs. Out: T_HITS (the one
# ticket file, else "") · T_WHY (badid · noid · dupid · noslug · twoslug, "" = found or not judged) ·
# T_TWO (twoslug's ids) · T_DIR (prd_path's product tickets dir).
t1599_lookup() {
  local T_TID="$1" T_SLUG="$2" T_PRD="$3" T_IDS="$4" T_D T_F T_I T_S T_UNR T_ONE T_P
  local -a T_CAND
  T_HITS=""; T_WHY=""; T_TWO=""; T_DIR=""
  case "$T_PRD" in
    docs/prd/PRD.md\#*) T_DIR="$DIR/docs/tickets" ;;
    docs/*/prd/PRD.md\#*) T_P="${T_PRD#docs/}"; T_P="${T_P%%/*}"; T_DIR="$DIR/docs/$T_P/tickets" ;;
  esac
  [ "${#T_ALL[@]}" -gt 0 ] || return 0
  case "$T_TID" in
    none) ;;   # T-1599 PO decision: a ticketless stage ritual says so out loud — passes, recorded `none` on marker and schedule row
    '?') T_WHY="badid" ;;
    -)
      if [ -n "$T_DIR" ] && [ -d "$T_DIR" ] && [ -r "$T_DIR" ]; then
        case "$T_SLUG" in
          -|'~') T_WHY="noslug" ;;
          *)
            # Fast path: the ticket files the prompt names (a glob per id — no
            # content scan of the whole tree, which cost ~90 ms on 1.3k
            # tickets); the full scan only when none of them carries the slug.
            if [ -n "$T_IDS" ]; then
              T_CAND=()
              for T_I in $T_IDS; do
                for T_F in "$T_DIR/$T_I.md" "$T_DIR"/*/"$T_I.md"; do [ -f "$T_F" ] && [ ! -L "$T_F" ] && T_CAND+=("$T_F"); done
              done
              [ "${#T_CAND[@]}" -gt 0 ] && T_HITS="$(grep -lE "^slug:[[:space:]]*${T_SLUG}[[:space:]]*\$" "${T_CAND[@]}" 2>/dev/null)"
            fi
            [ -n "$T_HITS" ] || T_HITS="$(grep -rlE --include='T-*.md' "^slug:[[:space:]]*${T_SLUG}[[:space:]]*\$" "$T_DIR" 2>/dev/null)"
            case "$T_HITS" in
              '') T_WHY="noslug" ;;
              *$'\n'*) T_WHY="twoslug"
                T_TWO=""
                while IFS= read -r T_F; do
                  T_F="${T_F##*/}"; T_F="${T_F%.md}"
                  [[ "$T_F" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+$ ]] && T_TWO="${T_TWO:+$T_TWO, }$T_F"
                done <<< "$T_HITS"
                T_HITS="" ;;
            esac ;;
        esac
      fi ;;
    *)
      for T_D in "${T_ALL[@]}"; do
        for T_F in "$T_D/$T_TID.md" "$T_D"/*/"$T_TID.md" "$T_D"/*/*/"$T_TID.md"; do
          [ -f "$T_F" ] && [ ! -L "$T_F" ] && T_HITS="${T_HITS:+$T_HITS$'\n'}$T_F"
        done
      done
      case "$T_HITS" in
        '')
          # An unreadable tickets dir (top or version subdir) may hold the id:
          # unknown cannot be told from unreadable → fail open, as for a
          # fully unreadable tree (T-1599 QA F1).
          T_UNR=""
          for T_D in "${T_ALL[@]}"; do
            for T_S in "$T_D"/*/ "$T_D"/*/*/; do
              [ -d "$T_S" ] && { [ ! -r "$T_S" ] || [ ! -x "$T_S" ]; } && T_UNR=1
            done
          done
          [ -n "$T_UNR" ] || T_WHY="noid" ;;
        *$'\n'*)
          T_ONE=""
          if [ -n "$T_DIR" ]; then
            while IFS= read -r T_F; do
              case "$T_F" in "$T_DIR"/*) T_ONE="${T_ONE:+$T_ONE$'\n'}$T_F" ;; esac
            done <<< "$T_HITS"
          fi
          case "$T_ONE" in ''|*$'\n'*) T_WHY="dupid"; T_HITS="" ;; *) T_HITS="$T_ONE" ;; esac ;;
      esac ;;
  esac
}
T_HITS=""; T_DIR=""; T_PERS=""; T_WHY=""; T_NOTE=""; T_TWO=""
T_ALL=()
for T_D in "$DIR/docs/tickets" "$DIR"/docs/*/tickets; do
  [ -d "$T_D" ] && [ -r "$T_D" ] && [ -x "$T_D" ] && T_ALL+=("$T_D")
done
if [ -n "$WANT_TICKET" ]; then
  read -r T_PERS T_TID T_SLUG T_PRD T_IDS <<< "$WANT_TICKET"
  t1599_lookup "$T_TID" "$T_SLUG" "$T_PRD" "$T_IDS"
  if [ "${#T_ALL[@]}" -gt 0 ]; then
    case "$T_TID" in
      none|'?'|-) ;;
      *)
        if [ -z "$T_WHY" ] && [ "$T_SLUG" != "-" ]; then
          T_FSLUG="$(awk 'NR == 1 { if ($0 !~ /^---[ \t\r]*$/) exit; next }
            /^---[ \t\r]*$/ { exit }
            /^slug:/ { sub(/^slug:[ \t]*/, ""); sub(/[ \t\r]+$/, ""); gsub(/^["\047]|["\047]$/, ""); print; exit }' "$T_HITS" 2>/dev/null)"
          [[ "$T_FSLUG" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || T_FSLUG=""
          [ -n "$T_FSLUG" ] && [ "$T_FSLUG" != "$T_SLUG" ] && \
            T_NOTE="[prdt dispatch gate] \`[ctx].slug\` differs from $T_TID's \`slug: $T_FSLUG\` and is ignored — $T_TID decides the marker, lanes and checks; \`prdt dispatch ctx $T_TID\` prints the matching line."
        fi ;;
    esac
  fi
  if [ -n "$T_WHY" ]; then
    # Up to 5 OPEN tickets that fit: an id the prompt names (score 100), then
    # slug words (3+ chars) shared with `[ctx].slug`; ties → highest id. Read
    # from frontmatter-shaped lines of the ticket files only.
    T_FIT="$(grep -rHE --include='T-*.md' '^(slug|status):' "${T_ALL[@]}" 2>/dev/null | awk -v ids=" $T_IDS " -v slug="$T_SLUG" '
      BEGIN { n = split(slug, w, "-") }
      {
        i = index($0, ":"); p = substr($0, 1, i - 1); r = substr($0, i + 1)
        j = index(r, ":"); k = substr(r, 1, j - 1); v = substr(r, j + 1)
        sub(/^[ \t]+/, "", v); sub(/[ \t\r]+$/, "", v); gsub(/^["\047]|["\047]$/, "", v)
        if (!((p, k) in val)) { val[p, k] = v; f[p] = 1 }
      }
      END {
        for (p in f) {
          id = p; sub(/.*\//, "", id); sub(/\.md$/, "", id)
          if (id !~ /^T-([BCDFGHJKLMNPQRSTVWXYZ]+-)?[0-9]+$/ || val[p, "status"] != "open") continue
          s = val[p, "slug"]; if (s !~ /^[a-z0-9]+(-[a-z0-9]+)*$/) s = ""
          score = index(ids, " " id " ") ? 100 : 0
          if (s != "") { m = split(s, sw, "-")
            for (a = 1; a <= m; a++) for (b = 1; b <= n; b++) if (length(w[b]) >= 3 && sw[a] == w[b]) { score++; break } }
          if (score > 0) { num = id; sub(/^T-([A-Z]+-)?/, "", num); printf "%d\t%d\t%s\n", score, num, id (s != "" ? " (" s ")" : "") }
        }
      }' 2>/dev/null | sort -t "$(printf '\t')" -k1,1nr -k2,2nr | head -5 | cut -f3 | awk 'NR > 1 { printf ", " } { printf "%s", $0 }')"
    [ -n "$T_FIT" ] || T_FIT="none by id or slug words — \`prdt schedule\` lists the open ones"
    case "$T_WHY" in
      badid)   T_MISS="\`[ctx].ticket\` is not a ticket id (\`T-NNN\` or \`T-<PREFIX>-<n>\`)." ;;
      noid)    T_MISS="\`[ctx].ticket\` names no ticket file in this project." ;;
      dupid)   T_MISS="\`[ctx].ticket\` names files in two products and none under \`[ctx].prd_path\`'s." ;;
      noslug)  T_MISS="\`[ctx]\` names no \`ticket\`, and its \`slug\` is no ticket's \`slug:\` — a hand-made slug leaves the dispatch marker without a ticket (lane check calls the lane idle, statusline lane row empty, problem-frame check off)." ;;
      twoslug) T_MISS="\`[ctx]\` names no \`ticket\`, and its \`slug\` is the \`slug:\` of $T_TWO." ;;
    esac
    jq -nc --arg miss "$T_MISS" --arg fit "$T_FIT" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: " + $miss
        + "\nOpen tickets that fit: " + $fit
        + "\nNext: set `[ctx].ticket` to the one this dispatch is for — `prdt dispatch ctx <T-NNN>` prints the filled `[ctx]` line (slug, prd_path, dispatch_id from the ticket) — then re-dispatch.")}}'
    exit 0
  fi
  if [ -n "$T_NOTE" ]; then
    if [ -n "$GATE" ]; then
      T_G="$(printf '%s' "$GATE" | jq -c --arg n "$T_NOTE" '.hookSpecificOutput.additionalContext |= (if . == null then $n else . + "\n" + $n end)' 2>/dev/null)"
      [ -n "$T_G" ] && GATE="$T_G"
    else
      GATE="$(jq -nc --arg n "$T_NOTE" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $n}}' 2>/dev/null)"
    fi
  fi
fi

# ── T-1151: a user-started ticket needs the user's purpose + confirmation ──
# WHY (T-1179, 2026-10-19): the user said a symptom ("어지러워"), the PO wrote its
# own five observations as the problem and dispatched a Designer mock; the user
# rejected it ("왜 문제를 너마음대로 정의하고 개선해?"). What was missing was the
# USER confirming the problem definition (T-1189: also for plain requests).
#
# DECIDED BY PLACE, NEVER BY WORDS (T-1190 = B, user 2026-10-19). Round 2 matched
# keyword lists on prose and QA failed it 28/39: a regex cannot tell who wrote
# a sentence. So the PO files the user's verbatim lines under fixed headings
# inside `## problem`, and the gate only checks that the places are filled:
#   ### 목적 (or ### why)      >= 1 quote line under it   -> the user's purpose
#   ### 확인 (or ### confirm)  >= 1 quote line under it   -> the user's confirmation
# A quote = `*"…"*` · `“…”` · `「…」` with any content (wording is free). A
# heading counts when its text STARTS with the label (`### 목적 (션님 답)` ok,
# `### 확인된 문제 정의` is not the label). A quote line belongs to the nearest
# `###` above it, up to the next `##`/`###`.
# GO-AHEAD (user: "내가 일단 시안가져와봐하면 그대로하는거고"): the gate cannot
# tell a go-ahead from other words, so the PO marks it by place — a quote under
# `### 확인 (바로 진행)` (also `go-ahead` · `just go`) alone satisfies both.
# An unmarked `### 확인` quote with no `### 목적` is denied (verdict purpose).
# SCOPE: a `prdt-designer` / `prdt-developer` dispatch whose ticket (the T-1599
# lookup above: `[ctx].ticket`, else the one ticket whose `slug:` is `[ctx].slug`) is
# `type: design|impl` AND user-started = `## problem` holds a `*"…"*` or `“…”`
# user quote anywhere (symptom or request; a PO label in 「…」 alone is not one).
# Verdict: purpose (목적 missing) · confirm (확인 missing) · both. Fenced code and
# inline `code` are never read.
# KEYS FIRST (T-1832): frontmatter `started_by: user` marks a user-started ticket and
# `problem_confirmed: <YYYY-MM-DD>` its confirmed problem definition — T-1862: only beside a user
# quote under `### 목적` / `### 확인` and on a day not after today; a key absent or not counted →
# the headings above (prdt_lanes.dispatch_frame_verdict, one judgement with the read-back wait).
# FAIL OPEN on every unreadable case: no ticket resolved (the lookup above
# failed open), unreadable file, awk failure. No python3 / prdt_lanes.py or a crash in it is NOT
# one: that falls back to the awk prose reading (T-1832), never to an allow. The deny echoes only the
# ticket id (validated `T-<digits>` from the filename) and fixed text.
if [ "$T_PERS" = "designer" ] || [ "$T_PERS" = "developer" ]; then
  if :; then
    case "$T_HITS" in
      ''|*$'\n'*) ;;   # no ticket resolved (fail open above)
      *)
        # T-1832: the judgement is prdt_lanes.dispatch_frame_verdict — frontmatter `started_by: user` ·
        # `problem_confirmed: <date>` first, else the prose reading above (the awk below, line for line).
        # A judgement prdt_lanes did not finish — no python3, no prdt_lanes.py, an import error, a crash —
        # prints no `ok:` and falls back to that awk (the prose reading alone), never to an allow. So does a
        # finished judgement that is not exactly one known verdict ('' · purpose · confirm · both): None,
        # 'PURPOSE', 'purpose\n', a list, a number → no `ok:`, the awk decides.
        T_LANES=""
        T_HD="${BASH_SOURCE[0]%/*}"; [ "$T_HD" = "${BASH_SOURCE[0]}" ] && T_HD="."
        if [ -f "$T_HD/../bin/prdt_lanes.py" ]; then T_LANES="$T_HD/../bin"; elif [ -f "$T_HD/../prdt_lanes.py" ]; then T_LANES="$T_HD/.."; fi
        T_PY=""
        [ -n "$T_LANES" ] && T_PY="$(python3 -I -c '
import sys
sys.path.insert(0, sys.argv[1])
import prdt_lanes
v = prdt_lanes.dispatch_frame_verdict(prdt_lanes.read_ticket_text(sys.argv[2]))
if type(v) is str and v in ("", "purpose", "confirm", "both"):
    sys.stdout.write("ok:" + v)
' "$T_LANES" "$T_HITS" 2>/dev/null)"
        case "$T_PY" in
          ok:*) T_VERDICT="${T_PY#ok:}" ;;
          *)
            T_VERDICT="$(awk '
              BEGIN { fm = 0; fence = 0; inprob = 0; kind = ""; typ = ""; sym = 0; wq = 0; cq = 0; go = 0 }
              { sub(/\r$/, "") }   # T-1862: a CRLF ticket reads as LF
              NR == 1 && /^---[ \t]*$/ { fm = 1; next }
              fm == 1 { if ($0 ~ /^---[ \t]*$/) { fm = 2; next }
                        # T-1862: `type: "impl"` · `type: impl # c` read as `type: impl` (prdt_lanes._gate_type_value)
                        if ($0 ~ /^type:/) { typ = $0; sub(/^type:[ \t]*/, "", typ); sub(/(^|[ \t])#.*$/, "", typ)
                                             sub(/^[ \t]+/, "", typ); sub(/[ \t]+$/, "", typ)
                                             if (typ ~ /^".*"$/ || typ ~ /^\047.*\047$/) { typ = substr(typ, 2, length(typ) - 2); sub(/^[ \t]+/, "", typ); sub(/[ \t]+$/, "", typ) } }
                        next }
              /^[ \t]*(```|~~~)/ { fence = !fence; next }
              fence { next }
              {
                l = $0
                if (l ~ /^##[ \t]/) { inprob = (tolower(l) ~ /^##[ \t]+(problem|문제)/); kind = ""; next }
                # T-1734 (T-1460): a 목적 / 확인 slice under ANY H2 counts (ticket_body_waits_on_readback twin);
                # user-started (sym) is still read in `## problem` only.
                if (l ~ /^###[ \t]/) {
                  h = tolower(l); kind = ""
                  if (h ~ /^###[ \t]+(목적|why)([ \t(:,.\/?-]|$)/) kind = "why"
                  else if (h ~ /^###[ \t]+(확인|confirm)([ \t(:,.\/?-]|$)/) {
                    kind = "confirm"; gok = (h ~ /바로[ \t]*진행|go-?ahead|just[ \t]*go/)
                  }
                  next
                }
                if (l ~ /^#/) next
                gsub(/`[^`]*`/, " ", l)
                gsub(/\*"/, "\001", l); gsub(/"\*/, "\002", l)
                gsub(/“/, "\001", l);  gsub(/”/, "\002", l)
                gsub(/「/, "\003", l);  gsub(/」/, "\004", l)
                u = (l ~ /\001[^\001\002]*[^ \t\001\002][^\001\002]*\002/)
                w = (l ~ /\003[^\003\004]*[^ \t\003\004][^\003\004]*\004/)
                if (u && inprob) sym = 1
                if (u || w) {
                  if (kind == "why") wq = 1
                  else if (kind == "confirm") { cq = 1; if (gok) go = 1 }
                }
              }
              END { if ((typ == "design" || typ == "impl") && sym && !go && !(wq && cq)) print (wq ? "confirm" : (cq ? "purpose" : "both")) }
            ' "$T_HITS" 2>/dev/null)"
            ;;
        esac
        if [ -n "$T_VERDICT" ]; then
          T_ID="${T_HITS##*/}"; T_ID="${T_ID%.md}"
          [[ "$T_ID" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+$ ]] || T_ID="this ticket"   # T-1298: T-NNN or T-<PREFIX>-<n>
          case "$T_VERDICT" in
            purpose) T_MISS="no user quote under \`### 목적\` (the user's purpose)"
                     T_NEXT="their reason already in their own words → quote it under \`### 목적\`; else ask why it matters, end your turn, quote the answer there. Your \`### 확인\` quote is a go-ahead (\"일단 시안 가져와봐\") → retitle it \`### 확인 (바로 진행)\` instead. Then re-dispatch." ;;
            confirm) T_MISS="no user quote under \`### 확인\` (the user's confirmation of the problem definition)"
                     T_NEXT="read the root problem + fix direction back (+ patch now / root later when urgent), end your turn; quote the reply under \`### 확인\`, then re-dispatch." ;;
            *)       T_MISS="no user quote under \`### 목적\` (the user's purpose) or \`### 확인\` (their confirmation of the problem definition)"
                     T_NEXT="in one reply ask why (skip it when their words already say it) and read the root problem + fix direction back (+ patch now / root later when urgent), end your turn; quote the why under \`### 목적\`, the reply under \`### 확인\` — a go-ahead (\"일단 시안 가져와봐\") under \`### 확인 (바로 진행)\` alone covers both. Then re-dispatch." ;;
          esac
          jq -nc --arg id "$T_ID" --arg miss "$T_MISS" --arg next "$T_NEXT" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
            permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: " + $id
              + " quotes the user in `## problem` but has " + $miss + "."
              + "\nCounts: inside `## problem`, a heading starting `### 목적` / `### 확인` (or `### why` / `### confirm`) with ≥1 line under it quoting the user verbatim — *\"…\"* · “…” · 「…」, any wording, never your own words."
              + "\nNext: " + $next)}}'
          exit 0
        fi ;;
    esac
  fi
fi

# ── T-1555 (T-1207 M5): the `dispatch` and `rule-text` moment backstops ──────
# Design: docs/productune/artifacts/v1.17/discipline-situation-routing.md (the
# `dispatch` · `rule-text` rows and "rules needed before writing"). The early
# moment hook renders the `dispatch` frame right after a ticket/track/schedule
# command and marks it in $PRDT_HOME/run/moments/<sid>/dispatch (T-1552); this
# gate is the backstop for the session that never got it, plus the tier floor:
#   A  a `prdt-*` dispatch with no `dispatch` mark this session is DENIED ONCE,
#      the reason carrying the frame (sections hot for po left out: the PO's
#      session start already has them) and the dispatched persona's menu. The
#      gate marks the moment BEFORE denying (via `prdt moment mark`, the M2
#      writer); a mark it cannot confirm means no deny — never a deny loop.
#   B  (`rule-text` installed) a `prdt-designer` dispatch on a rule-text ticket
#      (frontmatter `feature: discipline`, or its body or `[ctx].change_meta.files`
#      naming `discipline/` · `overrides/` · `agents/*.md` · `scripts/hooks/*.sh`)
#      with no user quote under `### 확인` in `## problem` is DENIED. Designer
#      only, as the design row says: wording for hook-injected text is the
#      designer's `inject-edit`; a developer's hook-code ticket is not rule text.
#   C  an explicit `tool_input.model` below the dispatched persona's menu floor
#      for its `change_meta` is raised to that floor with `updatedInput` (the
#      T-1171 mechanism; no permissionDecision, no text). Floor = the menu's
#      lowest floor, and when `risk_flags` is non-empty developer `plan-first` /
#      qa `grill`, a rule-text designer dispatch `inject-edit` — read from
#      `$PRDT_HOME/discipline/<persona>/playbooks/_index.md`, never hard-coded.
#      Never raised past opus (a fable floor is plan-gated, dispatch-failure
#      playbook). Untouched: no model (the tier is not visible here) · the
#      session's last user `/model` (`<local-command-stdout>Set model to …`
#      in the transcript) naming the requested model — the user's pick wins.
#   D  (T-1712, `rule-text` installed) a `prdt-designer` / `prdt-developer` /
#      `prdt-qa` dispatch for a ticket that changes hook-injected text or moves
#      a rule into a hook is DENIED unless its acceptance names a case-ledger id
#      (`C-NNN`, existing or new — the moment's Think line: "`acceptance` names
#      each case it must flip: its case-ledger id … else a new case").
#      "Its acceptance" = the ticket's `## acceptance` OR `[ctx].acceptance`:
#      a follow-up dispatch (fix row, merge) need not repeat the ticket's ids.
#      Rule-text = any of
#        ① `[ctx].change_meta.files` names injected text: `discipline` ·
#          `overrides` · `override-defaults` (shipped override lines) — the
#          dir itself or a path under it — · `agents/<x>.md` · `doctrine.md`:
#          the files the session-start / moment / override hooks print into a
#          model's context;
#        ② the ticket's frontmatter `feature:` holds `discipline`;
#        ③ a rule moved INTO a hook: `change_meta.files` names
#          `scripts/hooks/<x>.sh` AND a rule source is named — `discipline/` ·
#          `overrides/` · `override-defaults/` or an override line address
#          (`po.md:3`) — in the TICKET's title, `## problem` (with its `###`
#          subsections) or `## acceptance`, fenced blocks skipped; never the
#          frontmatter's other keys, `## log` / `## evidence`, nor `[ctx]`
#          goal/acceptance, so every dispatch of one ticket gets ONE text
#          verdict (round 2, QA d-v118-t1712-qa1: reading `[ctx]` split T-609
#          and T-1712 dispatches, and a goal-only mention false-denied).
#      `## acceptance` = an H2 starting `acceptance` as a word, any case
#      (`## Acceptance Criteria` · `## acceptance (v2)`); CRLF tolerated.
#      Known misses, left as is: a C-id inside a negation counts; a generator
#      file (settings.py · prdt-messages.json) that writes injected text is
#      not in ①; a lowercase `c-001` is no id.
#      BASIS (measured 2026-12-03 over the 44 open v1.18 tickets and the 93
#      v1.18 prdt dispatches recovered from the session transcript): a hook
#      script alone is NOT rule text — with ③'s rule-source condition dropped,
#      T-608 qa1 (doctor/install, lists prdt-worktree-guard.sh) and T-1734 qa2
#      (lane picker, lists this gate) would be denied, and open T-1733 (a guard
#      false-deny fix) would be at its first dispatch; none touches injected
#      text. A ticket body merely naming `overrides/` is NOT ① either (open
#      T-719 byte budget, T-1527 change record, T-632 would be denied). With
#      ①–③: 0 false positives over both sets. Known miss: a hook change that
#      adds printed text without naming a rule source (T-1639 dev3 shape) —
#      a dispatch-time signal cannot see a diff.
# FAIL OPEN, all of it (T-1552 lesson): no moment file → none of this runs and
# every decision is the pre-T-1555 one; any unreadable input or failed step →
# no deny, no raise.
M5_HOME="${PRDT_HOME:-$HOME/.prdt}"
M5_DISC="$M5_HOME/discipline"
M5_ON_D=""; M5_ON_R=""
[ -f "$M5_DISC/moments/dispatch.md" ] && M5_ON_D=1
[ -f "$M5_DISC/moments/rule-text.md" ] && M5_ON_R=1
# Round 2: a file that merely exists is not enough — the moment registry (the
# session-start hook's own parser, `--plan`) must read it with no errors and no
# registry-wide fault; anything else (hook absent, plan unreadable, errors) turns
# that backstop OFF, so a broken moment file never makes a new decision.
if [ -n "$M5_ON_D$M5_ON_R" ]; then
  M5_SS="${BASH_SOURCE[0]%/*}/prdt-session-start.sh"
  M5_OK=""
  [ -f "$M5_SS" ] && M5_OK="$(env -u PRDT_DISCIPLINE PRDT_HOME="$M5_HOME" bash "$M5_SS" --plan po </dev/null 2>/dev/null | jq -r '
    if (type == "object") and (.moments_error == null) and ((.moments | type) == "array")
    then [.moments[] | select((.errors | type) == "array" and (.errors | length) == 0) | .moment | strings] | join(" ")
    else "" end' 2>/dev/null)"
  case " $M5_OK " in *" dispatch "*) ;; *) M5_ON_D="" ;; esac
  case " $M5_OK " in *" rule-text "*) ;; *) M5_ON_R="" ;; esac
fi
if [ -n "$M5_ON_D$M5_ON_R" ]; then
  M5_RAW="$(printf '%s' "$EV" | jq -r '
    (.tool_input // {}) as $ti
    | if (.hook_event_name != "PreToolUse") or (.tool_name != "Agent") or (($ti | type) != "object") then empty
      elif ((($ti.subagent_type // "") | type) != "string") or ((($ti.subagent_type // "") | test("^prdt-(designer|developer|qa)$")) | not) then empty
      elif ($ti.prompt | type) != "string" then empty
      else
        ([$ti.prompt | split("\n")[] | select(test("^\\[ctx\\] \\{"))] | first) as $l
        | (if $l == null then null else (try ($l | sub("^\\[ctx\\] "; "") | fromjson) catch null) end) as $c
        | (if ($c | type) == "object" and (($c.change_meta // null) | type) == "object" then $c.change_meta else {} end) as $cm
        | [ ($ti.subagent_type | sub("^prdt-"; "")),
            (($ti.model // "") | if type == "string" and test("^(haiku|sonnet|opus|fable)$") then . else "" end),
            (if (($cm.risk_flags // null) | type) == "array" and ($cm.risk_flags | length) > 0 then "1" else "" end),
            (if (($cm.files // null) | type) == "array"
                and ([$cm.files[] | strings | select(test("(^|/)(discipline|overrides)/|(^|/)agents/[^/]+\\.md$|(^|/)scripts/hooks/[^/]+\\.sh$"))] | length) > 0
             then "1" else "" end),
            # T-1712 D: ① injected-text file · ③ hook script · case id in [ctx].acceptance
            (if (($cm.files // null) | type) == "array"
                and ([$cm.files[] | strings | select(test("(^|/)(discipline|overrides|override-defaults)(/|$)|(^|/)agents/[^/]+\\.md$|(^|/)doctrine\\.md$"))] | length) > 0
             then "1" else "" end),
            (if (($cm.files // null) | type) == "array"
                and ([$cm.files[] | strings | select(test("(^|/)scripts/hooks/[^/]+\\.sh$"))] | length) > 0
             then "1" else "" end),
            (if ($c | type) == "object"
                and (($c.acceptance // "") | tostring | test("(^|[^A-Za-z0-9_-])C-[0-9]{3,}($|[^A-Za-z0-9_])"))
             then "1" else "" end),
            ((.transcript_path // "") | if type == "string" then gsub("[\u0000-\u001f\u007f]"; "") else "" end)
          ] | join("\t")
      end' 2>/dev/null)"
  if [ -n "$M5_RAW" ]; then
    # Split by hand: `read` with IFS=TAB collapses empty fields (TAB is IFS whitespace).
    M5_P="${M5_RAW%%$'\t'*}"; M5_R="${M5_RAW#*$'\t'}"
    M5_MODEL="${M5_R%%$'\t'*}"; M5_R="${M5_R#*$'\t'}"
    M5_RISK="${M5_R%%$'\t'*}"; M5_R="${M5_R#*$'\t'}"
    M5_FRULE="${M5_R%%$'\t'*}"; M5_R="${M5_R#*$'\t'}"
    M5_FINJ="${M5_R%%$'\t'*}"; M5_R="${M5_R#*$'\t'}"
    M5_FHOOK="${M5_R%%$'\t'*}"; M5_R="${M5_R#*$'\t'}"
    M5_CCASE="${M5_R%%$'\t'*}"; M5_TP="${M5_R#*$'\t'}"
    M5_CLI=""
    M5_HD="${BASH_SOURCE[0]%/*}"; [ "$M5_HD" = "${BASH_SOURCE[0]}" ] && M5_HD="."
    if [ -f "$M5_HD/../bin/prdt" ]; then M5_CLI="$M5_HD/../bin/prdt"; elif [ -f "$M5_HD/../prdt" ]; then M5_CLI="$M5_HD/../prdt"; fi
    M5_MENU="$M5_DISC/$M5_P/playbooks/_index.md"

    # A — the `dispatch` frame, once per session.
    if [ -n "$M5_ON_D" ] && [[ "$SID" =~ ^[A-Za-z0-9_-]{1,128}$ ]] && [ -n "$M5_CLI" ]; then
      M5_MARK="$M5_HOME/run/moments/$SID/dispatch"
      if [ ! -e "$M5_MARK" ] && [ ! -L "$M5_MARK" ]; then
        M5_FRAME="$(python3 -I -c '
import re, sys
path, menu, persona = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path, encoding="utf-8").read().split("\n")
if not lines or lines[0].strip() != "---":
    sys.exit(1)
end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
hot = set()
for ln in lines[1:end]:
    k, _, v = ln.partition(":")
    if k.strip() == "hot_for":
        for m in re.finditer(r"([^{},\s][^{}:,]*?)\s*:\s*\[([^\]]*)\]", v):
            if "po" in [w.strip().strip("\"\x27") for w in m.group(2).split(",")]:
                hot.add(m.group(1).strip().strip("\"\x27").lower())
out, keep = [], True
for ln in lines[end + 1:]:
    if ln.startswith("## "):
        keep = ln[3:].strip().lower() not in hot
    if keep:
        out.append(ln.rstrip())
text = "\n".join(out).strip("\n")
try:
    rows = [ln for ln in open(menu, encoding="utf-8").read().split("\n") if ln.startswith("|")]
except OSError:
    rows = []
if not text.strip() and not rows:
    sys.exit(1)
if rows:
    text = ((text + "\n\n") if text.strip() else "") + "prdt-%s playbook menu:\n%s" % (persona, "\n".join(rows))
b = text.encode("utf-8")
if len(b) > 12000:
    text = b[:12000].decode("utf-8", "ignore") + "\n… (cut; the rest: %s)" % path
sys.stdout.write(text)
' "$M5_DISC/moments/dispatch.md" "$M5_MENU" "$M5_P" 2>/dev/null)"
        if [ -n "$M5_FRAME" ]; then
          PRDT_META_BACKUP=0 python3 "$M5_CLI" moment mark dispatch --session "$SID" >/dev/null 2>&1
          if [ -f "$M5_MARK" ] && [ ! -L "$M5_MARK" ]; then
            jq -nc --arg f "$M5_FRAME" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
              permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: the `dispatch` frame had not reached this session. Write the dispatch by it, then re-dispatch; this deny comes once per session.\n\n" + $f)}}' 2>/dev/null && exit 0
          fi
        fi
      fi
    fi

    # Rule-text ticket? (feeds B, and C's designer floor)
    M5_TICKET=""
    if [ -n "${T_HITS:-}" ]; then   # T_HITS was set by the T-1599 lookup above
      case "${T_HITS:-}" in ''|*$'\n'*) ;; *) [ -f "$T_HITS" ] && M5_TICKET="$T_HITS" ;; esac
    fi
    M5_RULE="$M5_FRULE"
    M5_TV=""
    if [ "$M5_P" = "designer" ] && [ -n "$M5_TICKET" ]; then
      # "<rule 0|1> <confirm-quote 0|1>"
      M5_TV="$(awk '
        BEGIN { fm = 0; inprob = 0; kind = ""; rule = 0; cq = 0; fence = 0 }
        { sub(/\r$/, "") }   # T-1862: a CRLF ticket reads as LF
        NR == 1 && /^---[ \t]*$/ { fm = 1; next }
        fm == 1 { if ($0 ~ /^---[ \t]*$/) { fm = 2; next }
                  if ($0 ~ /^feature:/ && $0 ~ /[:, \t\["\047]discipline([, \t\]"\047]|$)/) rule = 1
                  next }
        {
          if ($0 ~ /(^|[^A-Za-z0-9_.-])(discipline\/|overrides\/|agents\/[A-Za-z0-9_.*-]+\.md|scripts\/hooks\/[A-Za-z0-9_.*-]+\.sh)/) rule = 1
          if ($0 ~ /^[ \t]*(```|~~~)/) { fence = !fence; next }
          if (fence) next
          l = $0
          if (l ~ /^##[ \t]/) { inprob = (tolower(l) ~ /^##[ \t]+(problem|문제)/); kind = ""; next }
          # T-1734 (T-1460): a 확인 slice under any H2 counts
          if (l ~ /^###[ \t]/) { kind = (tolower(l) ~ /^###[ \t]+(확인|confirm)([ \t(:,.\/?-]|$)/) ? "c" : ""; next }
          if (kind != "c" || l ~ /^#/) next
          gsub(/`[^`]*`/, " ", l)
          gsub(/\*"/, "\001", l); gsub(/"\*/, "\002", l)
          gsub(/“/, "\001", l);  gsub(/”/, "\002", l)
          gsub(/「/, "\001", l);  gsub(/」/, "\002", l)
          if (l ~ /\001[^\001\002]*[^ \t\001\002][^\001\002]*\002/) cq = 1
        }
        END { print rule " " cq }
      ' "$M5_TICKET" 2>/dev/null)"
      case "$M5_TV" in "1 "*) M5_RULE=1 ;; esac
      # T-1832: `problem_confirmed: <date>` confirms without the 확인 quote — T-1862: only beside a user quote
      # under `### 목적` and on a day not after today (prdt_lanes.gate_keyed_confirmed).
      if [ "$M5_TV" = "1 0" ]; then
        M5_LANES=""
        if [ -f "$M5_HD/../bin/prdt_lanes.py" ]; then M5_LANES="$M5_HD/../bin"; elif [ -f "$M5_HD/../prdt_lanes.py" ]; then M5_LANES="$M5_HD/.."; fi
        [ -n "$M5_LANES" ] && [ "$(python3 -I -c '
import sys
sys.path.insert(0, sys.argv[1])
import prdt_lanes
sys.stdout.write("1" if prdt_lanes.gate_keyed_confirmed(prdt_lanes.read_ticket_text(sys.argv[2])) is True else "0")
' "$M5_LANES" "$M5_TICKET" 2>/dev/null)" = "1" ] && M5_TV="1 1"
      fi
    fi

    # B — a rule-text designer dispatch needs the user's `### 확인`.
    if [ -n "$M5_ON_R" ] && [ "$M5_TV" = "1 0" ]; then
      M5_ID="${M5_TICKET##*/}"; M5_ID="${M5_ID%.md}"
      [[ "$M5_ID" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+$ ]] || M5_ID="this ticket"
      jq -nc --arg id "$M5_ID" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
        permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: " + $id
          + " changes rule text (`feature: discipline`, or it names `discipline/` · `overrides/` · `agents/*.md` · `scripts/hooks/*.sh`) but has no user quote under `### 확인` in `## problem`."
          + "\nNext: show the user the As-Is · To-Be lines, end your turn; quote their reply under `### 확인` (*\"…\"* · “…” · 「…」), then re-dispatch.")}}' 2>/dev/null && exit 0
    fi

    # D (T-1712) — a rule-text dispatch's acceptance names a case-ledger id.
    if [ -n "$M5_ON_R" ] && [ -z "$M5_CCASE" ] && [ -n "$M5_FINJ$M5_FHOOK$M5_TICKET" ]; then
      # "<feature-discipline 0|1> <rule-source named 0|1> <case id in ## acceptance 0|1>"; no ticket → "0 0 0"
      M5_TD="0 0 0"
      if [ -n "$M5_TICKET" ]; then
        M5_TD="$(awk '
          BEGIN { fm = 0; fence = 0; inacc = 0; old = 0; inprob = 0; feat = 0; src = 0; cs = 0
                  SRC = "(discipline|overrides|override-defaults)\\/|(^|[^A-Za-z0-9_-])(po|designer|developer|qa)\\.md:[0-9]" }
          { sub(/\r$/, "") }
          NR == 1 && /^---[ \t]*$/ { fm = 1; next }
          fm == 1 { if ($0 ~ /^---[ \t]*$/) { fm = 2; next }
                    if ($0 ~ /^feature:/ && $0 ~ /[:, \t\["\047]discipline([, \t\]"\047]|$)/) feat = 1
                    if ($0 ~ /^title:/ && $0 ~ SRC) src = 1
                    next }
          /^[ \t]*(```|~~~)/ { fence = !fence; next }
          fence { next }
          /^##[ \t]/ { h = tolower($0); old = 0
                       inacc = (h ~ /^##[ \t]+acceptance([^a-z0-9_]|$)/)
                       inprob = (h ~ /^##[ \t]+(problem([^a-z0-9_]|$)|문제)/); next }
          inacc && /^###[ \t]/ { old = (tolower($0) ~ /^###[ \t]+(이전|superseded)([ \t(:,.\/?-]|$)/) }
          (inacc || inprob) && $0 ~ SRC { src = 1 }
          inacc && !old && $0 ~ /(^|[^A-Za-z0-9_-])C-[0-9][0-9][0-9]+($|[^A-Za-z0-9_])/ { cs = 1 }
          END { print feat " " src " " cs }
        ' "$M5_TICKET" 2>/dev/null)"
      fi
      case "$M5_TD" in
        [01]" "[01]" "[01]) ;;
        *) M5_TD="" ;;   # unreadable ticket → fail open
      esac
      # T-1832: the case id must sit in a current acceptance item too (prdt_lanes.acceptance_names_case:
      # `- ` lines, `### 이전` / `### superseded` skipped). A finished `ok:0` clears the awk's field (python
      # only ever narrows it: `## acceptances` · a fenced id stay unread); no python3 / prdt_lanes or a
      # crash keeps the awk's, which skips those slices too.
      if [ -n "$M5_TD" ]; then
        M5_DL=""
        if [ -f "$M5_HD/../bin/prdt_lanes.py" ]; then M5_DL="$M5_HD/../bin"; elif [ -f "$M5_HD/../prdt_lanes.py" ]; then M5_DL="$M5_HD/.."; fi
        M5_DPY=""
        [ -n "$M5_DL" ] && M5_DPY="$(python3 -I -c '
import sys
sys.path.insert(0, sys.argv[1])
import prdt_lanes
v = prdt_lanes.acceptance_names_case(prdt_lanes.read_ticket_text(sys.argv[2]))
if v is True or v is False:
    sys.stdout.write("ok:" + ("1" if v else "0"))
' "$M5_DL" "$M5_TICKET" 2>/dev/null)"
        case "$M5_DPY" in
          ok:0) M5_TD="${M5_TD% *} 0" ;;
        esac
      fi
      if [ -n "$M5_TD" ] && [ "${M5_TD##* }" = "0" ]; then
        M5_TSRC="${M5_TD#* }"; M5_TSRC="${M5_TSRC%% *}"
        if [ -n "$M5_FINJ" ] || [ "${M5_TD%% *}" = "1" ] || { [ -n "$M5_FHOOK" ] && [ "$M5_TSRC" = "1" ]; }; then
          M5_ID="this dispatch"
          if [ -n "$M5_TICKET" ]; then
            M5_ID="${M5_TICKET##*/}"; M5_ID="${M5_ID%.md}"
            [[ "$M5_ID" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+$ ]] || M5_ID="this ticket"
          fi
          jq -nc --arg id "$M5_ID" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
            permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: " + $id
              + " changes hook-injected text or moves a rule into a hook, but neither the ticket `## acceptance` nor `[ctx].acceptance` names a case id."
              + "\nNext: add an acceptance line naming each case it must flip — its `C-NNN` row in `docs/<product>/cases/ledger.md`, else a new row at the next free `C-NNN` with `C-NNN/request.txt` · `C-NNN/grading.md` fixed before any run — then re-dispatch.")}}' 2>/dev/null && exit 0
        fi
      fi
    fi

    # C — raise an explicit model below the menu floor.
    if [ -n "$M5_ON_D" ] && [ -n "$M5_MODEL" ] && [ -f "$M5_MENU" ]; then
      M5_ROWS="$(awk -F'|' 'NF >= 5 { n = $2; f = $(NF-1); gsub(/^[ \t]+|[ \t]+$/, "", n); gsub(/^[ \t]+|[ \t]+$/, "", f)
                   sub(/\/.*/, "", f); if (f ~ /^(haiku|sonnet|opus|fable)$/) print n " " f }' "$M5_MENU" 2>/dev/null)"
      m5_rank() { case "$1" in haiku) M5_RK=1 ;; sonnet) M5_RK=2 ;; opus) M5_RK=3 ;; fable) M5_RK=4 ;; *) M5_RK=0 ;; esac; }
      M5_FLOOR=0; M5_MIN=0; M5_WANTPB=""
      case "$M5_P" in
        developer) [ -n "$M5_RISK" ] && M5_WANTPB="plan-first" ;;
        qa)        [ -n "$M5_RISK" ] && M5_WANTPB="grill" ;;
        designer)  [ -n "$M5_RULE" ] && M5_WANTPB="inject-edit" ;;
      esac
      while read -r M5_N M5_F; do
        [ -n "$M5_N" ] || continue
        m5_rank "$M5_F"
        if [ "$M5_MIN" -eq 0 ] || [ "$M5_RK" -lt "$M5_MIN" ]; then M5_MIN=$M5_RK; fi
        [ "$M5_N" = "$M5_WANTPB" ] && M5_FLOOR=$M5_RK
      done <<< "$M5_ROWS"
      [ "$M5_MIN" -gt "$M5_FLOOR" ] && M5_FLOOR=$M5_MIN
      [ "$M5_FLOOR" -gt 3 ] && M5_FLOOR=3
      m5_rank "$M5_MODEL"
      if [ "$M5_RK" -gt 0 ] && [ "$M5_RK" -lt "$M5_FLOOR" ]; then
        case "$M5_FLOOR" in 1) M5_TO=haiku ;; 2) M5_TO=sonnet ;; *) M5_TO=opus ;; esac
        M5_USER=""
        case "$M5_TP" in
          # Every line holding the marker is parsed and only a `user` record whose
          # whole string content STARTS with it counts; the last such record wins.
          # A later quote of the marker (tool_result, assistant text, a hand-back)
          # is skipped, never taken as "the last line" (T-1555 round 2, QA row 3).
          /*) [ -f "$M5_TP" ] && M5_USER="$(grep -F '<local-command-stdout>Set model to' "$M5_TP" 2>/dev/null | jq -rn '
                [inputs? | select(type == "object" and .type == "user")
                 | (.message.content // null) | strings
                 | select(startswith("<local-command-stdout>Set model to"))] | last // ""
                | ascii_downcase | (capture("(?<m>haiku|sonnet|opus|fable)").m // "")' 2>/dev/null)" ;;
        esac
        if [ "$M5_USER" != "$M5_MODEL" ]; then
          M5_G="$(printf '%s' "$EV" | jq -c --arg m "$M5_TO" --arg g "$GATE" '
            (.tool_input + {model: $m}) as $u
            | (if $g == "" then {hookSpecificOutput: {hookEventName: "PreToolUse"}} else ($g | fromjson) end)
            | .hookSpecificOutput.updatedInput = $u' 2>/dev/null)"
          if [ -n "$M5_G" ]; then GATE="$M5_G"; WANT_MODEL="$M5_TO"; fi
        fi
      fi
    fi
  fi
fi
else   # T-893 report mode: no dispatch to judge
  GATE=""; WANT_MODEL="default"; WANT_PERSONA=""; WANT_CO=""; WANT_FILES=""; DIR=""; SID=""
  # T-1290: `prdt dispatch wait --persona developer|qa` hands its persona and project root, so the
  # T-1248 priority yield is computed for THAT dispatch kind (a bare report has neither and shows
  # only the machine axes). Report mode judges and writes nothing either way — except suite-start
  # mode below.
  case "${PRDT_GATE_PERSONA:-}" in developer|qa)
    case "${PRDT_GATE_PROJECT_ROOT:-}" in /*) WANT_PERSONA="$PRDT_GATE_PERSONA"; DIR="$PRDT_GATE_PROJECT_ROOT" ;; esac ;;
  esac
fi
# T-1812: suite-start mode — prdt-suite-gate.sh (PreToolUse Bash, a full vitest run about to start)
# execs this script in report mode with PRDT_GATE_SUITE_START=1. It prints a deny object when the
# full-suite count (or the T-1248 priority yield) holds the start, nothing otherwise, and keeps the
# T-1248 waiting record of a listed project (written when held, cleared when it starts).
SUITE_START=""
[ -n "$CAPS_REPORT" ] && [ "${PRDT_GATE_SUITE_START:-}" = "1" ] && SUITE_START=1

# ── T-695: machine resource cap ───────────────────────────────────────────────
# WHY: 2026-09-26 one session ran 5–7 workers + 2 full suites + the cua VM at
# once — a test flaked under load (green alone) and the 4 workers that ended
# without a handback were all long runs; 2026-09-23 two overlapping full suites
# put load at 72 on 14 CPUs (T-681). Parallelism was PO judgment; now the
# machine is measured HERE, the one point every `prdt-*` dispatch passes before
# it spawns. Reached only after the `[ctx]` verdict above passed, so a cwd
# outside a prdt project and a non-prdt dispatch still cost zero forks.
#
# SIX AXES — each with its measurement, each failing OPEN on its own:
#   load       1-minute load average ÷ cores. `sysctl -n vm.loadavg` ("{ a b c }")
#              and `hw.ncpu`; Linux fallback /proc/loadavg + getconf. The vitest
#              timeout scaler's history on this machine: passes at load 4, times
#              out at load 10 (scripts/vitest-timeouts.cjs).
#   memory     `memory_pressure`'s own "System-wide memory free percentage: N%"
#              × `sysctl -n hw.memsize` — the same source `prdt doctor` uses
#              (T-619); never `vm_stat` free pages, which undercount reclaimable
#              inactive memory.
#   dispatches in-flight markers under $PRDT_HOME/run/dispatches/ (T-682) —
#              MACHINE-WIDE, every project's: no `stopped_at`, `since` within
#              STALE_H hours (the statusline's own STALE_HOURS rule), AND a live
#              worker transcript (slice 2 — the rule and its evidence sit at
#              the "dispatches axis" block below). THIS dispatch's marker is
#              written at SubagentStart, after this hook, so the count is the
#              OTHERS. `prdt dispatch ls` lists the same markers with the same
#              verdict per marker.
#   suites     vitest ENTRY processes in `ps -axo args=`: the node script token
#              is `…/vitest/vitest.mjs` (or `…/.bin/vitest`) and no `.test.`
#              file token follows — a single-file run is brief and cheap; "full"
#              is what the process list can tell apart. Measured 2026-09-26: one
#              `pnpm exec vitest run` is FOUR processes whose args mention
#              vitest — `/bin/sh …/pnpm exec vitest run` (the pnpm shim, no
#              exec), the pnpm-exe (titled `npm exec vitest run`), the node
#              entry, and N pool workers — and the pre-slice-2 filter ("any
#              args containing vitest, minus workers/`sh -c`") counted three of
#              them, so ONE suite denied at cap 1. Only the entry counts now;
#              an editor helper or any other process whose args merely contain
#              the word counts 0.
#   vms        `com.apple.Virtualization.VirtualMachine` processes in the same
#              ps output. Not `lume ls`: its status stays `running` after a stop
#              (machine wiki fact--qa-cua-vm), while the process IS the memory.
#   model_tier (T-774) the SAME dispatches-axis liveness computation, grouped
#              by each open marker's `model` field (prdt-post-dispatch.sh
#              writes it at SubagentStart — sonnet/opus/haiku/fable, or the
#              literal "default" bucket for a call with no override) and
#              compared only against the count in THIS dispatch's OWN
#              requested tier (`tool_input.model`, same normalization, same
#              "default" fallback — see `want_model` above). WHY per-tier
#              rather than folding into the existing machine-wide `dispatches`
#              cap: T-681's user request asked for device-level resource
#              limits that do not collapse to a worker-count knob, and the
#              designer's own note on this axis (critical-path.html §2) flags
#              that whether a model's rate/quota limit is per-model or
#              account-wide was never observed — scoping the cap to "same
#              tier only" means a wrong guess there cannot spill a denial onto
#              an unrelated tier. This axis is therefore a COUNT-based proxy
#              (in-flight dispatches on the tier), not the quota-probe shape
#              the designer's own draft table sketches (`run/preflight/*.json`
#              unavailable latches, a `<synthetic>` tail on same-model
#              markers) — that measurement needs `prdt preflight` machinery
#              this ticket's acceptance does not ask for; T-774's WHY note
#              scopes this slice to the in-flight count alone.
#
# CAPS — the measured value OVER the cap denies (memory: UNDER the minimum).
# Defaults sized on this machine (14 CPU / 36 GB) from the incidents above; any
# key can be overridden by `$PRDT_HOME/dispatch-caps.json`, a machine-scope
# JSON object of numbers the USER writes — or `prdt settings set dispatch.<key>
# <number>` (T-896) on the user's instruction; `prdt dispatch caps` (T-893)
# prints every axis, its cap and the cap's source.
#   load_ratio       1.5  (21 on 14 cores) — 1.0 is crossed by one full suite
#                         alone (every dispatch would wait on any test run);
#                         2.0 is the band where tests already time out.
#   mem_free_pct_min 15   (~5.4 GB of 36) — one more worker (claude ~0.6 GB +
#                         node test children ~2 GB) still fits; a VM boot costs
#                         22 pp, and a dispatch right after one still passes.
#   inflight_max     5    — 5 in flight admits a 6th, 6 in flight denies the
#                         7th: the 5–7 band is where 2026-09-26 broke.
#   suites_max       2    — T-1812: checked when a full suite STARTS (never at
#                         dispatch): two running hold a third — the pair that
#                         broke both 09-23 and 09-26 is the most that runs.
#   inflight_max / inflight_*_max — T-1812: shown by `prdt dispatch caps`, never
#                         deny a dispatch (the user: a count limit only for full
#                         suites; dispatch waits only on Mac resources).
#   vms_max          2    — two VM processes (16 GiB, 44% of RAM) still admit;
#                         one leftover process must not stall every dispatch.
#   inflight_sonnet_max   } = the EFFECTIVE `inflight_max` each (its default 5,
#   inflight_opus_max     } or the user's raised value) — T-774 has no incident
#   inflight_haiku_max    } of its own to size these from (the designer's own
#   inflight_fable_max    } note: unobserved whether a quota limit is even
#   inflight_default_max  } per-model), so a per-tier cap never binds tighter
#                           than the machine-wide one until the user sets that
#                           tier's own key here.
#
# A measurement that fails (tool missing, output unparsed) makes that axis
# `unmeasured`: it never denies, and the failure is said ONCE per session — the
# latch is `$PRDT_HOME/run/dispatch-gate/unmeasured.<session_id>` (run/ is the
# tooling-owned directory, no new carve-out). Under every cap: no added output.
# Nothing from the payload is echoed here either — the numbers are the
# machine's, the session id is used only as a sanitized file name.

PRDT_ROOT="${PRDT_HOME:-$HOME/.prdt}"
STALE_H=4
# ---- shared hook_settings.sh (generated from scripts/hooks/shared/hook_settings.sh: edit there, then run splice.py) ----
# ---- hook settings (T-1439): KEEP byte-identical in prdt-session-start.sh · prdt-auto-open.sh · prdt-call-governor.sh · prdt-dispatch-gate.sh ----
# hook_setting <key> <env var, or - for none> <env value that turns it off, or - for seconds, or + for a whole
# number 1..9999 (T-1822)> <default> <projectRoot or "">
# sets HOOK_VAL · HOOK_LAYER — call it bare, never inside $(...) (a subshell would lose them).
# Files: $PRDT_HOME/overrides/hooks.conf (machine), <projectRoot>/.prdt/overrides/hooks.conf (project), `key = value`.
# Order: env > project > machine > default; a project line only turns hook.meta-backup off, never on.
# The PO's own checks (HS_PO_CHECKS) take no `off` from env (T-1785 A): that env value counts as unset.
# A file applies only while its bytes match the sha256 `prdt settings set|unset hook.*` recorded for its key
# in $PRDT_HOME/run/hooks-conf.sha256: `<sha256>  <key>` lines, then one last line `sig <hex>`, an ECDSA P-256 /
# SHA-256 signature (DER) over every byte before it (T-1774 A). It must verify under the public key pinned in
# HS_PIN (T-1785 A: one base64 SPKI DER line, written by install through an admin dialog). The pin counts
# only while it is a regular file (not a link) and it and every directory above it are owned by root and writable
# by no group or other; the keychain item's comment is never read here. The private key is the secret of the
# login-keychain item prdt-hooks-conf / signing-key, which macOS hands out only through an allow dialog.
# No pin, or a pin that fails those checks → every file counts as absent; no record, a signature that fails, or
# another sha256 → that file counts as absent. The pin and the record are read and verified once per process;
# no hooks.conf present → no pin read and no openssl call at all.
# Key = realpath($PRDT_HOME)/overrides/hooks.conf · realpath(<projectRoot>)/.prdt/overrides/hooks.conf; a link
# below that anchor (another project's overrides dir) → absent. A record that is a link → absent.
# Only public data passes here (the public key, the signature): `bash -x` shows no secret.
HS_PO_CHECKS=" hook.lane-check hook.question-check "   # T-1774 · T-1775: the PO cannot switch these off
HS_PIN="/Library/Application Support/prdt/hooks-conf.pub"   # root:wheel 0644 (T-1785 A)
HS_PIN_UID=0   # owner of the pin and of every directory above it (root)
HS_STAT=/usr/bin/stat   # absolute: no PATH entry stands in for the pin check or the verifier
HS_OPENSSL=/usr/bin/openssl
HS_REC_DONE=""
HS_REC=""
hs_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum
  elif [ -x /sbin/sha256sum ]; then /sbin/sha256sum
  else shasum -a 256 2>/dev/null
  fi
}
# hook_conf_record: HS_REC = the record's `<sha256>  <key>` lines when its signature verifies under the pinned
# public key, else empty. Runs once per process (HS_REC_DONE).
hook_conf_record() {
  local hs_rf hs_all hs_sig hs_body hs_out hs_pub="" hs_d hs_u hs_m hs_n=0 hs_esc="" hs_i hs_pem=() hs_ps=()
  [ -n "$HS_REC_DONE" ] && return 0
  HS_REC_DONE=1; HS_REC=""
  hs_rf="${PRDT_HOME:-$HOME/.prdt}/run/hooks-conf.sha256"
  [ -f "$hs_rf" ] && [ ! -L "$hs_rf" ] || return 0
  hs_all="$(head -c 1048576 -- "$hs_rf" 2>/dev/null; printf x)"; hs_all="${hs_all%x}"
  [ "${hs_all: -1}" = $'\n' ] || return 0
  hs_all="${hs_all%$'\n'}"
  hs_sig="${hs_all##*$'\n'}"
  hs_body="${hs_all%"$hs_sig"}"
  case "$hs_sig" in "sig "*) hs_sig="${hs_sig#sig }" ;; *) return 0 ;; esac
  case "$hs_sig" in ''|*[!0-9a-f]*) return 0 ;; esac
  [ $((${#hs_sig} % 2)) -eq 0 ] && [ "${#hs_sig}" -ge 16 ] && [ "${#hs_sig}" -le 320 ] || return 0
  [ -f "$HS_PIN" ] && [ ! -L "$HS_PIN" ] && [ -x "$HS_STAT" ] && [ -x "$HS_OPENSSL" ] || return 0
  hs_d="$(cd -P -- "${HS_PIN%/*}/" 2>/dev/null && pwd -P)" || return 0
  hs_ps=("$HS_PIN")
  while :; do hs_ps+=("${hs_d:-/}"); [ -n "$hs_d" ] && [ "$hs_d" != / ] || break; hs_d="${hs_d%/*}"; done
  hs_out="$("$HS_STAT" -f '%u %Lp' -- "${hs_ps[@]}" 2>/dev/null)" || return 0
  while IFS=' ' read -r hs_u hs_m; do
    [ "$hs_u" = 0 ] || [ "$hs_u" = "$HS_PIN_UID" ] || return 0
    case "$hs_m" in ''|*[!0-7]*) return 0 ;; esac
    [ $((8#$hs_m & 18)) -eq 0 ] || return 0
    hs_n=$((hs_n + 1))
  done <<HS_EOF
$hs_out
HS_EOF
  [ "$hs_n" -eq "${#hs_ps[@]}" ] || return 0
  IFS= read -r -d '' hs_pub <"$HS_PIN" || :
  hs_pub="${hs_pub%$'\n'}"
  case "$hs_pub" in ''|*[!A-Za-z0-9+/=]*) return 0 ;; esac
  [ "${#hs_pub}" -ge 40 ] && [ "${#hs_pub}" -le 400 ] || return 0
  hs_pem=('-----BEGIN PUBLIC KEY-----')
  for ((hs_i = 0; hs_i < ${#hs_pub}; hs_i += 64)); do hs_pem+=("${hs_pub:hs_i:64}"); done
  hs_pem+=('-----END PUBLIC KEY-----')
  for ((hs_i = 0; hs_i < ${#hs_sig}; hs_i += 2)); do hs_esc="$hs_esc\\x${hs_sig:hs_i:2}"; done
  hs_out="$(printf '%s' "$hs_body" | "$HS_OPENSSL" dgst -sha256 -verify <(printf '%s\n' "${hs_pem[@]}") \
    -signature <(printf "$hs_esc") 2>/dev/null)"
  [ "$hs_out" = "Verified OK" ] && HS_REC="$hs_body"
  return 0
}
# hook_conf_body <file>: HS_BODY = the file's first 65536 bytes when it is a regular file (not a link) at its own
# real path (<file> is built on the real anchor) whose sha256 is the one the verified record carries for it (the
# last line for it counts); else returns 1, HS_BODY empty.
hook_conf_body() {
  local hs_key hs_r hs_want="" hs_got
  HS_BODY=""
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  hs_key="$(cd -P -- "${1%/*}" 2>/dev/null && pwd -P)" || return 1
  hs_key="$hs_key/${1##*/}"
  [ "$hs_key" = "$1" ] || return 1
  hook_conf_record
  [ -n "$HS_REC" ] || return 1
  while IFS= read -r hs_r; do
    case "$hs_r" in *"  "*) ;; *) continue ;; esac
    [ "${hs_r#*  }" = "$hs_key" ] && hs_want="${hs_r%%  *}"
  done <<HS_EOF
$HS_REC
HS_EOF
  [ -n "$hs_want" ] || return 1
  HS_BODY="$(head -c 65536 -- "$1" 2>/dev/null; printf x)"; HS_BODY="${HS_BODY%x}"
  hs_got="$(printf '%s' "$HS_BODY" | hs_sha256)"
  [ "${hs_got%% *}" = "$hs_want" ] && return 0
  HS_BODY=""
  return 1
}
hook_setting() {
  local hs_lay hs_f hs_line hs_k hs_v
  HOOK_VAL="$4"; HOOK_LAYER=default
  if [ "$2" != - ] && [ -n "${!2+x}" ] && ! { [ "${!2}" = "$3" ] && case "$HS_PO_CHECKS" in *" $1 "*) true ;; *) false ;; esac; }; then
    HOOK_LAYER=env
    if [ "$3" = - ]; then HOOK_VAL="${!2:-$4}"
    elif [ "${!2}" = "$3" ]; then HOOK_VAL=off
    else HOOK_VAL=on
    fi
    return 0
  fi
  for hs_lay in machine project; do
    if [ "$hs_lay" = machine ]; then
      hs_f="$(cd -P -- "${PRDT_HOME:-$HOME/.prdt}" 2>/dev/null && pwd -P)" || continue
      hs_f="$hs_f/overrides/hooks.conf"
    else
      [ -n "$5" ] || continue
      hs_f="$(cd -P -- "$5" 2>/dev/null && pwd -P)" || continue
      hs_f="$hs_f/.prdt/overrides/hooks.conf"
    fi
    hook_conf_body "$hs_f" || continue
    while IFS= read -r hs_line || [ -n "$hs_line" ]; do
      hs_line="${hs_line%%#*}"
      case "$hs_line" in *=*) ;; *) continue ;; esac
      hs_k="${hs_line%%=*}"; hs_v="${hs_line#*=}"
      hs_k="${hs_k#"${hs_k%%[![:space:]]*}"}"; hs_k="${hs_k%"${hs_k##*[![:space:]]}"}"
      hs_v="${hs_v#"${hs_v%%[![:space:]]*}"}"; hs_v="${hs_v%"${hs_v##*[![:space:]]}"}"
      [ "$hs_k" = "$1" ] || continue
      if [ "$3" = - ]; then
        case "$hs_v" in ''|*[!0-9]*) continue ;; esac
        [ "${#hs_v}" -le 5 ] && [ "$hs_v" -le 86400 ] || continue
      elif [ "$3" = + ]; then
        case "$hs_v" in ''|*[!0-9]*) continue ;; esac
        [ "${#hs_v}" -le 4 ] && [ "$((10#$hs_v))" -ge 1 ] || continue
        hs_v="$((10#$hs_v))"
      else
        case "$hs_v" in on|off) ;; *) continue ;; esac
        [ "$hs_lay" = project ] && [ "$1" = hook.meta-backup ] && [ "$hs_v" != off ] && continue
      fi
      HOOK_VAL="$hs_v"; HOOK_LAYER="$hs_lay"
    done <<HS_EOF
$HS_BODY
HS_EOF
  done
  return 0
}
# ---- end hook settings ----
# ---- end shared hook_settings.sh ----
# T-1822: STALE_H · IDLE_MIN may come from hooks.conf (hook.dispatch-stale-hours · hook.dispatch-idle-mins:
# project > machine > default) for the COUNT axes (dispatches · model tier) only. The checkout rule is the floor:
# it keeps the fixed STALE_H_CO · IDLE_MIN_CO. Markers are read over the longer of the two windows (STALE_WIN).
STALE_H_CO=4
IDLE_MIN_CO=30
hook_setting hook.dispatch-stale-hours - + "$STALE_H" "$DIR"
STALE_H="$HOOK_VAL"
STALE_WIN=$(( STALE_H > STALE_H_CO ? STALE_H : STALE_H_CO ))

# One sysctl fork for all three keys (its output is one value per line, in
# argument order); a missing key leaves its line empty rather than shifting
# the others, and the Linux fallbacks fill only what stayed empty.
SYS="$(sysctl -n vm.loadavg hw.ncpu hw.memsize 2>/dev/null)"
LOADAVG="${SYS%%$'\n'*}"; SYS="${SYS#*$'\n'}"
NCPU="${SYS%%$'\n'*}"; SYS="${SYS#*$'\n'}"
MEMSIZE="${SYS%%$'\n'*}"
[ "$LOADAVG" = "$NCPU" ] && [ "$NCPU" = "$MEMSIZE" ] && { NCPU=""; MEMSIZE=""; }   # fewer than three lines
[ -n "$LOADAVG" ] || LOADAVG="$(cat /proc/loadavg 2>/dev/null)"
[ -n "$NCPU" ] || NCPU="$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
MEMP="$(memory_pressure 2>/dev/null)"
PSOUT="$(ps -axo args= 2>/dev/null)"
# T-1009: the process table goes to jq as an `--arg`, and a busy host's table
# (3600 processes ≈ 1.07 MB) passes the OS argument limit (ARG_MAX 1 MiB on
# macOS) — jq then never starts and the report (and the verdict) fails. Only the
# two axes that read it need a row: vitest entries and VM processes. A table
# that read fine but holds none of them becomes one inert row, never "", which
# the program reads as "ps unmeasured".
if [ -n "$PSOUT" ]; then
  PSOUT="$(printf '%s\n' "$PSOUT" | grep -E 'vitest|com\.apple\.Virtualization\.VirtualMachine$')"
  [ -n "$PSOUT" ] || PSOUT="-"
fi

# ── dispatches axis: markers, then liveness (T-695 slice 2) ──────────────────
# Each marker file is read on its own (bash builtin, no fork) and joined with a
# record separator, so ONE jq parses them one by one: a corrupt or half-written
# file makes THIS axis `unmeasured` and nothing else — the old `cat | jq -s`
# failed as a whole and the entire resource check vanished silently.
#
# A marker with no `stopped_at` is not a live worker. Measured 2026-09-26 on
# this machine: 13 open markers, 6 live, 7 phantom — six workers the harness
# killed on a 429 session limit (SubagentStop never fires for those) and one
# leaked test marker with no transcript at all. The 4 h `since` window alone
# held the gate shut for zero live workers until 10:31Z. So a candidate counts
# only when its WORKER TRANSCRIPT says it is alive:
#   path        marker `transcript` (written at SubagentStart since slice 2);
#               a marker without one (pre-slice-2) is looked up ONCE for all of
#               them with a single `find` under $CLAUDE_CONFIG_DIR/projects/
#               (*/<session>/subagents/agent-<id>.jsonl) — 33 ms flat vs ~8 ms
#               per bash glob per marker.
#   dead        the transcript's LAST record carries `"model":"<synthetic>"` —
#               the harness's own placeholder for a run it ended itself
#               (session limit · interrupt · API stop; every one of today's six
#               phantoms ends on exactly this line, ~1.4 KB, "You've hit your
#               session limit"). A resume appends new records, so a revived
#               worker stops matching the moment it writes.
#   dead        no transcript file and the marker is older than GRACE_S — a
#               worker writes its first record within seconds of SubagentStart
#               (this dispatch's own: 0 s), so 5 min is 60× that; younger with
#               no file yet = a worker that is starting, counted.
#   dead        the transcript's mtime is older than IDLE_MIN — the no-signature
#               crash. Evidence for 30 min: over 93 worker transcripts / 20,450
#               consecutive writes of the last 30 h, p99 of the gap is 0.7 min,
#               p99.9 is 3.5 min, the largest in-run gap is 10.0 min (Bash's own
#               600 s ceiling); every gap over that (18–224 min) is a pause
#               between coordinator resumes, whose marker was `stopped_at` then.
#               A worker parked on a background job past 30 min is not counted
#               either — it holds no CPU, which is what this axis guards.
#   alive       otherwise.
# Any failure on this path (jq · find · stat · tail missing or unparsed) leaves
# `$INFLIGHT` empty = unmeasured; every other axis still judges.
# `prdt dispatch ls` applies the same rule to the same files and names each
# marker's state — it is the command the deny text points at.
GRACE_S=300
IDLE_MIN=30
hook_setting hook.dispatch-idle-mins - + "$IDLE_MIN" "$DIR"   # T-1822 (see STALE_H above)
IDLE_MIN="$HOOK_VAL"
CLAUDE_CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
MARK_BAD=""          # non-empty = the dispatches axis is unmeasured
MARK_SKIP=""         # T-1613: non-empty = a marker FILE was skipped (count axes unmeasured, checkout rule still runs)
MARK_CANDS=""        # `<agent_id>US<transcript>US<age-seconds>` per open, fresh marker
MTIMES=""; TAILS=""  # liveness evidence for the transcripts that exist
HEADS=""             # T-780: first line of each unconfirmed marker's worker transcript
MARK_FILES=()
for f in "$PRDT_ROOT"/run/dispatches/*.json; do
  [ -e "$f" ] || continue
  # T-1613: an unreadable file is skipped ALONE and named — it used to empty the
  # whole live set, which switched the checkout rule off machine-wide.
  [ -r "$f" ] || { MARK_SKIP=1; printf '[prdt dispatch gate] dispatch marker skipped (unreadable): %s\n' "$f" >&2; continue; }
  MARK_FILES+=("$f")
done
if [ ${#MARK_FILES[@]} -gt 0 ]; then
  # ONE fork reads every marker: `tail -n +1` prints each file whole behind
  # its own `==> path <==` header (`/dev/null` forces the headers even for a
  # single file — macOS tail has no -v). `$(<f)` per file would fork once per
  # marker on bash 3.2 (42 markers = +120 ms, measured).
  MARK_RAW="$(tail -n +1 -- "${MARK_FILES[@]}" /dev/null 2>/dev/null)"
  # Fields are joined with US (0x1f): a TAB is IFS whitespace to `read`, so an
  # empty middle field (a legacy marker's transcript) would collapse away.
  # Line 1: a JSON array of `[path, reason]` for each marker skipped (T-1613: a
  # file that is not a JSON object; a candidate whose `checkout` is present but
  # not a string — named, then left out of the checkout rule alone); then one
  # candidate line per open marker whose
  # `since` is within STALE_H. Values are our own hook's writes, never payload
  # — still, an id is used below only as a file-name token and a path only
  # when absolute. T-774: a fourth field, `model` — normalized the same way as
  # `want_model` above (a legacy marker predating T-774 has no `.model` at all,
  # which `// "default"` folds into the same bucket a fresh tier-less marker
  # gets, never a parse failure).
  IFS= read -r -d '' MPROG <<'JQ'
(reduce (split("\n"))[] as $l ({cur: null, files: {}};
   if ($l | test("^==> .* <==$")) then (($l | capture("^==> (?<p>.*) <==$").p) as $p | .cur = $p | .files[$p] = "")
   elif .cur == null then . else .files[.cur] += $l + "\n" end)
 | .files | to_entries | map(select(.key != "/dev/null") | {p: .key, v: (.value | try fromjson catch "BAD")})) as $m
| (now | floor) as $now
| ($m | map(select(.v | type != "object") | [.p, "not a JSON object"])) as $bad
| ($m | map(.p as $p | .v | select(type == "object" and ((.stopped_at // null) == null))
        | ((.since // "") | try fromdate catch null) as $s
        | select($s != null and ($now - $s) < ($stale_h * 3600))
        | {p: $p, id: ((.agent_id // "") | tostring), t: ((.transcript // "") | tostring), age: ($now - $s),
           persona: ((.persona // "") | tostring), root: ((.project_root // "") | tostring),
           co: (if (.checkout | type) == "string" then .checkout else "" end),
           ticket: ((.ticket_id // "") | tostring | if test("^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}$") then . else "" end),
           model: (((.model // "default") | tostring) as $mm
                   | if ($mm | test("^(sonnet|opus|haiku|fable)$")) then $mm else "default" end),
           did: (if (.dispatch_id | type) == "string" then .dispatch_id else "" end),
           pc: (if .pairing == "confirmed" then "1" else "" end),
           cobad: ((.checkout // null) | type | IN("string", "null") | not)})) as $c
| ($bad + ($c | map(select(.cobad) | [.p, "`checkout` is not a string"])) | tojson),
  # T-1666: `root` travels JSON-encoded — the strip below would drop a newline in it.
  ($c[] | [.id, .t, (.age | tostring), .model, .persona, (.root | tojson), .co, .ticket, .did, .pc]
    | map(gsub("[\u0000-\u001f]"; "")) | join("\u001f"))
JQ
  MOUT="$(printf '%s' "$MARK_RAW" | jq -r -R -s --argjson stale_h "$STALE_WIN" "$MPROG" 2>/dev/null)"
  if [ -z "$MOUT" ]; then
    MARK_BAD=1
  else
    US=$'\x1f'
    BADN="${MOUT%%$'\n'*}"; CANDS="${MOUT#*$'\n'}"; [ "$CANDS" = "$MOUT" ] && CANDS=""
    # T-1613: each skipped marker is named on stderr and left out ALONE — a file
    # that is not a JSON object makes the count axes unmeasured (it cannot be
    # counted), never the checkout rule; a non-string `checkout` drops only
    # that marker from the checkout rule (its `co` is "" below).
    if [ "$BADN" != "[]" ]; then
      printf '%s' "$BADN" | jq -r '.[] | "[prdt dispatch gate] dispatch marker skipped (\(.[1])): \(.[0] | gsub("[\u0000-\u001f]"; ""))"' >&2 2>/dev/null
      case "$BADN" in *'"not a JSON object"'*) MARK_SKIP=1 ;; esac
    fi
    # Legacy markers (no `transcript`): one `find` for all of them. Zero forks
    # once every open marker carries its path.
    FIND_ARGS=(); FOUND=""
    while IFS=$US read -r id t age model rest; do
      [ -n "$id" ] || continue
      case "$t" in /*) continue ;; esac
      case "$id" in *[!A-Za-z0-9_-]*) continue ;; esac
      if [ ${#FIND_ARGS[@]} -eq 0 ]; then FIND_ARGS=(-name "agent-$id.jsonl")
      else FIND_ARGS+=(-o -name "agent-$id.jsonl"); fi
    done <<< "$CANDS"
    if [ ${#FIND_ARGS[@]} -gt 0 ] && [ -d "$CLAUDE_CFG/projects" ]; then
      FOUND="$(find "$CLAUDE_CFG/projects" -maxdepth 4 -name 'agent-*.jsonl' -path '*/subagents/*' \( "${FIND_ARGS[@]}" \) 2>/dev/null)"
    fi
    # Resolve every candidate to a path (or none); collect the paths that exist.
    EXIST=(); UNCONF=()
    while IFS=$US read -r id t age model rest; do
      [ -n "$id" ] || continue
      case "$t" in /*) ;; *) t="" ;; esac
      if [ -z "$t" ] && [ -n "$FOUND" ]; then
        case "$id" in *[!A-Za-z0-9_-]*) ;; *)
          while IFS= read -r fp; do
            case "$fp" in */"agent-$id.jsonl") t="$fp"; break ;; esac
          done <<< "$FOUND" ;;
        esac
      fi
      [ -n "$t" ] && [ -f "$t" ] && EXIST+=("$t")
      # T-814: a `qa` marker's worker prompt is read too, confirmed or not —
      # its `[ctx].change_meta.files` decides whether it occupies a checkout.
      case "$rest" in *"${US}1") [ "${rest%%"$US"*}" = "qa" ] && [ -n "$t" ] && [ -f "$t" ] && UNCONF+=("$t") ;;
        *) [ -n "$t" ] && [ -f "$t" ] && UNCONF+=("$t") ;; esac
      MARK_CANDS="$MARK_CANDS$id$US$t$US$age$US$model$US$rest"$'\n'
    done <<< "$CANDS"
    if [ ${#EXIST[@]} -gt 0 ]; then
      # macOS stat first, GNU second; `/dev/null` forces tail's per-file
      # headers even for a single transcript. The verdict itself is computed
      # inside the resource program below (one jq, not two).
      MTIMES="$(stat -f '%m %N' -- "${EXIST[@]}" 2>/dev/null)"
      [ -n "$MTIMES" ] || MTIMES="$(stat -c '%Y %n' -- "${EXIST[@]}" 2>/dev/null)"
      TAILS="$(tail -c 4000 -- "${EXIST[@]}" /dev/null 2>/dev/null)"
      [ -n "$MTIMES" ] && [ -n "$TAILS" ] || MARK_BAD=1
    fi
    # T-780: pairing. SubagentStart pairs a marker with its Agent call before
    # the worker's transcript exists, so a same-persona fan-out can pair a
    # marker with a SIBLING's call (QA: 6 of 20 runs; every run in reverse
    # start order) — `pairing` stays "unconfirmed" until prdt-post-dispatch.sh
    # proves it. For each such marker whose worker transcript exists, its
    # FIRST line (the worker's own prompt) is read here: its `[ctx]`
    # dispatch_id equal to the marker's confirms the pairing (dispatch_id is
    # one per dispatch, contracts §Dispatch); its `[ctx].worktree` (else
    # "code") is the checkout rule's input either way — the worker's own
    # prompt, never the pairing. Unreadable heads = unconfirmed, never a deny.
    if [ ${#UNCONF[@]} -gt 0 ]; then
      HEADS="$(head -n 1 -- "${UNCONF[@]}" /dev/null 2>/dev/null)"
    fi
  fi
fi

# T-775: the project (physical path — the post-dispatch hook stores markers'
# `project_root` realpath'd) and its code checkout, for the checkout rule.
PROJ_ROOT="$(cd -P -- "$DIR" 2>/dev/null && pwd)"
[ -n "$PROJ_ROOT" ] || PROJ_ROOT="$DIR"
CODE_ABS="$PROJ_ROOT"
CODE_REL=""          # T-814: code.dir relative to the project ("" = the code checkout IS the project root)
META_ALLOW="[]"      # T-814: config.json `meta.allowlist` — what counts as a meta document
# T-1589 (diagnosis v1.17 multi-product-po §3.4 D1): a dispatch with no `[ctx].worktree` works in the
# code checkout of its TICKET's product, not always the first product's. EVERY checkout key — the incoming
# dispatch's (its product's code repo, or its `[ctx].worktree`), each live marker's (its product's code
# repo, or the worktree it records), the config-named code dirs — is made by ONE function, `co_key` below:
# the physical path (symlinks and `.` · `..` · `//` resolved), never a side's own spelling (QA
# d-v117-t1589-qa1: `./code` vs `code`; qa2: a symlinked `code`, `arc-code` or track let two dispatches into
# one checkout). PROD_T = "<product>US<code repo path>RS" per product from the CLI's own `product_code_repos`
# (T-1529: one entry per repo — checkout · git common dir · deploy destination; products sharing a repo get
# the same path). Products: WANT_PROD = the folder of THIS dispatch's ticket file (`t1599_lookup` above);
# MARK_PROD = {marker agent id: product} for each live developer/qa marker of this project, by the SAME
# lookup on its own worker's `[ctx]` (ticket · slug · prd_path; no readable worker prompt → the marker's
# `ticket_id`). A product that cannot be resolved (dup id with no prd_path to narrow it, no ticket, `none`,
# an unknown folder) is "*" in the resource program: it may sit in ANY product checkout, so it conflicts
# with every one of them (never with a track worktree). MULTI = "1" only when the config gives an added
# product a `code` (product layout); otherwise no CLI runs and every no-worktree dispatch is the first
# product's checkout, as before T-1589. Bad input denies a developer/qa dispatch (`$inputs_bad`), never an
# empty result that allows: a value that does not parse, a path `co_key` cannot key, or a CLI result that
# is missing, failing, empty or leaves out a product of the config (`PROD_BAD`).
MULTI=""; PROD_T=""; PROD_BAD=""; MARK_PROD="{}"; WANT_PROD=""; KEYS_T=""
if [ -n "$WANT_PERSONA" ]; then
  CFG2="$(jq -r '((.code.dir // "") | if type == "string" and (test("[\u0000-\u001f\u007f]") | not) then . else "" end),
    ((.meta.allowlist // []) | if type == "array" then map(strings) else [] end | tojson),
    ((if has("products") or (has("lines") | not) then .products else .lines end) // []
     | if type == "array" and any(.[]; type == "object" and has("code")) then "1" else "-" end)' "$DIR/.prdt/config.json" 2>/dev/null)"
  CODE_DIR="${CFG2%%$'\n'*}"
  CFG2_REST="${CFG2#*$'\n'}"; [ "$CFG2_REST" = "$CFG2" ] && CFG2_REST=""
  [ -n "$CFG2_REST" ] && META_ALLOW="${CFG2_REST%%$'\n'*}"
  case "$CFG2_REST" in *$'\n'1) [ -d "$DIR/docs/_shared" ] && [ ! -L "$DIR/docs/_shared" ] && MULTI=1 ;; esac
  case "$CODE_DIR" in ""|/*|*..*) ;; *) CODE_REL="${CODE_DIR%/}"; CODE_ABS="$PROJ_ROOT/$CODE_REL" ;; esac
fi
IFS= read -r -d '' META_DOC_JQ <<'JQ'
# T-814: a `prdt-qa` dispatch whose `[ctx].change_meta.files` is non-empty and
# names only meta documents occupies no code checkout (v1.11: a meta-only QA
# made the gate refuse a Developer dispatch as "same checkout"). A path is a
# meta document when, taken from the project root (an absolute one must lie
# under it), it is not under the code checkout (`code.dir`) and falls under
# an entry of the project's `meta.allowlist` — the list meta git tracks. A
# relative path is ambiguous on its own (`packages/…` is code-relative, `docs/
# tickets/…` project-relative), so anything the allowlist does not name —
# and every path when the code checkout IS the project root, or when the
# project persists no allowlist — counts as code: the rule only ever narrows
# toward the pre-T-814 behaviour, never guesses a path away.
def meta_doc($root; $code_rel; $allow):
  (if type == "string" then gsub("^\\s+|\\s+$"; "") else "" end) as $p
  | (if $p == "" then null
     elif ($p | startswith("/")) then (if ($p | startswith($root + "/")) then $p[($root | length) + 1:] else null end)
     else $p end
     | if . == null then null else sub("^(\\./)+"; "") | sub("/+$"; "") end) as $r
  | $code_rel != "" and $r != null and $r != ""
    and (($r | split("/")) | index("..") | not)
    and ($r != $code_rel and ($r | startswith($code_rel + "/") | not))
    and any($allow[]; . as $a | ($a | sub("/+$"; "")) as $a | $a != "" and ($r == $a or ($r | startswith($a + "/"))));
def designer_code:
  (if type == "string" then gsub("^\\s+|\\s+$"; "") else "" end) as $p
  | ($p | test("(^|/)packages/core/discipline/.") or test("(^|/)packages/viewer/lib/render\\.mjs$")
     or test("(^|/)(tokens\\.css|skeleton\\.html)$"));
JQ

# ── T-1768 (wiki rule #81): a ticket whose output is code goes to the developer ──
# docs/productune/artifacts/v1.18/wiki-rule-slots.md row 81: a `type: design` ticket can
# still be code work; the designer then edits code it does not own. DENIED: a `prdt-designer`
# dispatch whose ONE ticket (the T-1599 lookup above) is `type: design` and whose
# `[ctx].change_meta.files` is non-empty with every path code — none a meta document by
# `meta_doc` (the T-814 test the checkout rule uses). Mixed doc + code, an all-docs list, a
# `type: impl` ticket, any other persona → no judgment. Designer-owned code is the designer's own output and
# allows the dispatch when ANY path names it (`designer_code`): `packages/core/discipline/**`, a `tokens.css`,
# `packages/viewer/lib/render.mjs`, a `skeleton.html`, in any path form (code-relative, project-relative,
# absolute). The ticket's `type:` compares case-insensitively, a trailing `# comment` dropped. FAIL OPEN: no `code.dir` or no
# `meta.allowlist` (every path would count as code), no files, no single ticket, a jq error.
# Nothing from the payload is echoed: the id comes from the ticket's file name.
# Cost: the ticket's `type:` (one awk) is read first; only a `type: design` ticket pays the one jq that reads the
# config's `code.dir` · `meta.allowlist` and judges the paths (measured T-1768: two jq over the 190 KB config
# cost a designer dispatch ~+130 ms under load).
if [ "$T_PERS" = designer ] && [ -n "$WANT_FILES" ] && [ "$WANT_FILES" != "[]" ] && [ -f "$DIR/.prdt/config.json" ]; then
  case "$T_HITS" in
    ''|*$'\n'*) ;;
    *)
      D81_TYPE="$(awk 'NR == 1 { if ($0 !~ /^---[ \t\r]*$/) exit; next }
        /^---[ \t\r]*$/ { exit }
        /^type:/ { sub(/^type:[ \t]*/, ""); sub(/[ \t]+#.*$/, ""); sub(/[ \t\r]+$/, ""); gsub(/^["\047]|["\047]$/, ""); print tolower($0); exit }' "$T_HITS" 2>/dev/null)"
      if [ "$D81_TYPE" = design ] && [ "$(jq -r --arg f "$WANT_FILES" --arg root "$PROJ_ROOT" \
          "$META_DOC_JQ"'((.code.dir // "") | if type == "string" and (test("[\u0000-\u001f\u007f]") | not) then . else "" end
             | if . == "" or startswith("/") or contains("..") then "" else sub("/+$"; "") end) as $code_rel
           | ((.meta.allowlist // []) | if type == "array" then map(strings) else [] end) as $allow
           | ($f | fromjson) as $f
           | if $code_rel != "" and ($allow | length) > 0 and ($f | type) == "array" and ($f | length) > 0
               and all($f[]; meta_doc($root; $code_rel; $allow) | not)
               and (any($f[]; designer_code) | not) then "code" else "" end' "$DIR/.prdt/config.json" 2>/dev/null)" = code ]; then
        D81_ID="${T_HITS##*/}"; D81_ID="${D81_ID%.md}"
        [[ "$D81_ID" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+$ ]] || D81_ID="this ticket"
        jq -nc --arg id "$D81_ID" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny",
          permissionDecisionReason: ("[prdt dispatch gate] DENIED before the worker spawned, nothing spent: " + $id
            + " is `type: design`, but every `[ctx].change_meta.files` path is code (none under `meta.allowlist`); code output goes to `prdt-developer`, whatever the type."
            + "\nNext: dispatch `prdt-developer` with the same `[ctx]`, or add the designer document path to `change_meta.files` and re-dispatch.")}}'
        exit 0
      fi ;;
  esac
fi

# A ticket file → its product folder (`docs/<product>/tickets/…`), else "*".
t_product() {
  case "$1" in
    ''|*$'\n'*) printf '*' ;;
    "$DIR/docs/"*/tickets/*) local p="${1#"$DIR/docs/"}"; printf '%s' "${p%%/*}" ;;
    *) printf '*' ;;
  esac
}
GATE_DARWIN=""; [ "$(uname -s 2>/dev/null)" = "Darwin" ] && GATE_DARWIN=1
GUS=$'\x1f'
# T-1589: THE checkout key — the one function every side's checkout path goes through (see above). In: a
# raw path (relative = from the project root). Out: a "<raw>US<key>RS" record appended to KEYS_T; the key is
# the physical path of the longest existing prefix (`cd -P`, no fork) + the rest resolved by spelling. A
# path holding US/RS, or whose prefix cannot be entered, gets no record — the resource program
# then denies a developer/qa dispatch that needs it. The resource program folds the key's case on macOS
# (APFS is case-insensitive, as the worktree guard folds, T-783) and looks every key up in KEYS_T alone.
co_key() {
  local p="$1" head rest="" seg k here="$PWD"
  case "$p" in ''|*[$'\x1e\x1f']*) return 0 ;; esac
  case "$p" in /*) ;; *) p="$PROJ_ROOT/$p" ;; esac
  head="$p"
  while [ -n "$head" ] && [ ! -d "$head" ]; do rest="${head##*/}${rest:+/$rest}"; head="${head%/*}"; done
  cd -P -- "${head:-/}" 2>/dev/null || return 0
  k="$PWD"; cd -- "$here" 2>/dev/null
  while [ -n "$rest" ]; do
    seg="${rest%%/*}"; if [ "$seg" = "$rest" ]; then rest=""; else rest="${rest#*/}"; fi
    case "$seg" in ''|.) ;; ..) k="${k%/*}"; [ -n "$k" ] || k=/ ;; *) k="${k%/}/$seg" ;; esac
  done
  KEYS_T="$KEYS_T$1$GUS$k"$'\x1e'
}
if [ -n "$MULTI" ]; then
  WANT_PROD="$(t_product "$T_HITS")"
  # The CLI body beside the resolved `prdt` (mirror `~/.prdt/bin/prdt`, repo `scripts/prdt`) — loaded
  # the way the worktree guard loads it (T-1609), run fresh on every dispatch: no cache (T-1589 qa3 — a
  # cache keyed by stat of config + CLI body kept a stale or tampered result; ~1 s per dispatch accepted).
  PROD_BAD=1
  GH="${BASH_SOURCE[0]%/*}"; [ "$GH" = "${BASH_SOURCE[0]}" ] && GH="."
  GCLI="$GH/../bin/prdt"; [ -f "$GCLI" ] || GCLI="$GH/../prdt"
  if [ -f "$GCLI" ] && [ -f "${GCLI%/*}/prdt_cli.py" ]; then
    PROD_T="$(PRDT_META_BACKUP=0 python3 -I - "$GCLI" "$PROJ_ROOT" 2>/dev/null <<'PY'
import importlib.util, os, sys
from pathlib import Path
here = os.path.dirname(os.path.realpath(sys.argv[1]))
sys.path.insert(0, here)
spec = importlib.util.spec_from_file_location("prdt_cli", os.path.join(here, "prdt_cli.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
root = Path(sys.argv[2])
out, listed = [], set()
for prods, c in mod.product_code_repos(root):
    for p in prods:
        listed.add(p)
        out.append((p, str(c)))
# Every product of the config, no US/RS inside a value — else nothing (PROD_BAD in the gate).
if not out or listed != set(mod.project_products(root)) or any(ch in v for r in out for v in r for ch in "\x1e\x1f"):
    sys.exit(1)
sys.stdout.write("".join(f"{p}\x1f{c}\x1e" for p, c in out))
PY
)" && [ -n "$PROD_T" ] && PROD_BAD=""
  fi
  [ -n "$PROD_BAD" ] && PROD_T=""
fi
# T-1613: a marker's `project_root` names this project whatever its letter case on macOS — the
# resource program's `same_root` (see there) in bash; `nocasematch` is on only inside this test.
# T-1666: `$1` is JSON-encoded (marker program); so is PROJ_ROOT_J — a fork only for a root jq escapes.
case "$PROJ_ROOT" in
  *[\"\\[:cntrl:]]*) PROJ_ROOT_J="$(jq -rn --arg r "$PROJ_ROOT" '$r | tojson' 2>/dev/null)" ;;
  *) PROJ_ROOT_J="\"$PROJ_ROOT\"" ;;
esac
root_is_proj() {
  [ -n "$GATE_DARWIN" ] || { [ "$1" = "$PROJ_ROOT_J" ]; return; }
  local rc=1
  shopt -s nocasematch; [[ "$1" == "$PROJ_ROOT_J" ]] && rc=0; shopt -u nocasematch
  return $rc
}
if [ -n "$WANT_PERSONA" ]; then
  # Each live-candidate developer/qa marker of this project: its own worker's ticket fields and checkout.
  MK_T=()
  while IFS=$'\x1f' read -r id t age model persona root co ticket rest; do
    [ -n "$id" ] && root_is_proj "$root" || continue
    case "$persona" in developer|qa) ;; *) continue ;; esac
    case "$t" in /*) [ -f "$t" ] && MK_T+=("$t") ;; esac
  done <<< "$MARK_CANDS"
  MK_F=""
  if [ ${#MK_T[@]} -gt 0 ]; then
    MK_F="$(head -n 1 -- "${MK_T[@]}" /dev/null 2>/dev/null | jq -r -R -s "$TFIELDS_JQ"'
      (reduce split("\n")[] as $l ({cur: "", first: {}};
         if ($l | test("^==> .* <==$")) then .cur = ($l | capture("^==> (?<p>.*) <==$").p)
         elif $l == "" or .cur == "" then . else .first[.cur] = $l end)).first
      | to_entries[] | (try (.value | fromjson | .message.content
          | (if type == "array" then (map(select(type == "object" and .type == "text") | .text) | first) else . end)
                    | strings | split("\n") | map(select(startswith("[ctx] {"))) | first
                    | .[6:] | fromjson | select(type == "object")) catch null) as $c
      | select($c != null)
      | "\(.key | gsub("[\u0000-\u001f]"; ""))\u001f\(ctx_co($c) | if test("[\u0000-\u001f]") then "" else . end)\u001f\(ctx_tfields($c))"' 2>/dev/null)"
  fi
  co_key "$CODE_ABS"
  [ -n "$WANT_CO" ] && co_key "$WANT_CO"
  while IFS=$'\x1f' read -r -d $'\x1e' PR_P PR_RAW; do [ -n "$PR_P" ] && co_key "$PR_RAW"; done <<< "$PROD_T"
  MK_LINES=""
  T_SAVE_HITS="$T_HITS"; T_SAVE_WHY="$T_WHY"
  while IFS=$'\x1f' read -r id t age model persona root co ticket rest; do
    [ -n "$id" ] && root_is_proj "$root" || continue
    case "$persona" in developer|qa) ;; *) continue ;; esac
    MF=""; MK_CO="$co"
    [ -n "$MK_CO" ] && co_key "$MK_CO"
    if [ -n "$MK_F" ] && [ -n "$t" ]; then
      while IFS=$'\x1f' read -r mt mco mf; do [ "$mt" = "$t" ] && { MF="$mf"; MK_CO="$mco"; break; }; done <<< "$MK_F"
      [ -n "$MF" ] && [ -n "$MK_CO" ] && co_key "$MK_CO"
    fi
    if [ -n "$MULTI" ]; then
      [ -n "$MF" ] || MF="${ticket:--} - -"
      read -r MF_T MF_S MF_P <<< "$MF"
      t1599_lookup "$MF_T" "$MF_S" "$MF_P" ""
      MK_LINES="$MK_LINES$id"$'\t'"$(t_product "$T_HITS")"$'\n'
    fi
  done <<< "$MARK_CANDS"
  T_HITS="$T_SAVE_HITS"; T_WHY="$T_SAVE_WHY"
  if [ -n "$MULTI" ]; then
    MARK_PROD="$(printf '%s' "$MK_LINES" | jq -R -s -c 'split("\n") | map(select(length > 0) | split("\t") | {(.[0]): (.[1] // "*")}) | add // {}' 2>/dev/null)"
    [ -n "$MARK_PROD" ] || MARK_PROD="!"   # unreadable → `$inputs_bad`, never "no markers"
  fi
fi

# T-1589: the deny for a checkout check that could not read its inputs, or did not run at all — a
# developer/qa dispatch is held then, never let through (QA d-v117-t1589-qa1).
CO_INPUT_DENY='[prdt dispatch gate] DENIED before the worker spawned: the checkout check could not read its inputs (`.prdt/config.json` `code.dir` · `meta.allowlist` · `products[]`, or a live dispatch marker), so it cannot tell whether this dispatch'\''s checkout is free — one live developer/qa dispatch per checkout (T-775).
Correct that value in `.prdt/config.json`, then re-dispatch; `prdt dispatch ls` lists the live markers.
Nothing was spawned and no dispatch tokens were spent.'

CAPSF="$PRDT_ROOT/dispatch-caps.json"
CAPS='{}'
CAPS_BAD=""
if [ -e "$CAPSF" ]; then
  CAPS="$(jq -c 'if type == "object" then with_entries(select(.value | type == "number")) else empty end' "$CAPSF" 2>/dev/null)"
  [ -n "$CAPS" ] || { CAPS='{}'; CAPS_BAD=1; }
fi

# ── T-1248: test-slot order follows the machine's project priority list ─────
# `$PRDT_HOME/priority-projects` (T-1247, comma-separated slugs, first goes
# first). No list / empty / a non-test-running dispatch → nothing below runs a
# fork or touches a file, and the output is byte-identical to before. Projects
# are matched by their explicit `.prdt/config.json` `slug` (as the statusline's
# rank cell does). Records: `$PRDT_HOME/run/dispatch-gate/waiting/<slug>` (tooling
# owned `run/`, no carve-out) — written when a listed project's developer/qa
# dispatch is held by the suites/load axes or by the yield below, cleared when
# that project's developer/qa dispatch passes, ignored after PRIO_WAIT_MIN min.
#
# Wording settled by inject-edit d-v115-t1248-des1, unchanged (taken from the
# approved define-screen-set slot-wait state). Placeholders: {holder} {hrank}
# {me} {myrank} {order}.
PRIO_TXT_HELD='held by {holder} (priority {hrank})'
PRIO_TXT_CLAIMED='claimed by {holder} (priority {hrank}, waiting)'
PRIO_TXT_AFTER='{me} is priority {myrank} and goes after it.'
PRIO_TXT_AFTER_UNLISTED='{me} is not on the priority list and goes after it.'
PRIO_TXT_NEXT='next in line: {order}'
PRIO_WAIT_MIN=10

prio_slug_of() {   # dir → explicit config slug of the nearest project up-walk, "" if none
  local d="$1" s=""
  while [ -n "$d" ] && [ "$d" != "/" ]; do
    if [ -f "$d/.prdt/config.json" ]; then
      s="$(jq -r '.slug // "" | strings' "$d/.prdt/config.json" 2>/dev/null)"
      break
    fi
    d="${d%/*}"
  done
  # T-1294: a slug names a file under run/ — charset + length like the CLI's
  # safe_label; anything else is treated as no slug (never a path piece).
  case "$s" in *[!A-Za-z0-9._-]*|"."|"..") s="" ;; esac
  [ "${#s}" -le 60 ] || s=""
  printf '%s' "$s"
}
prio_label() {   # T-1294: repo-sourced name on a gate line — charset + 60-char clip (CLI safe_label)
  printf '%s' "$1" | LC_ALL=C tr -c 'A-Za-z0-9._-' '_' | cut -c1-60
}

PRIO_NAMES="[]"; PRIO_ME=""; PRIO_RUN="[]"; PRIO_WAIT="[]"; PRIO_ACTIVE=""
PRIO_WDIR="$PRDT_ROOT/run/dispatch-gate/waiting"
if [ -r "$PRDT_ROOT/priority-projects" ]; then
  PRIO_RAW="$(tr -d '[:space:]' < "$PRDT_ROOT/priority-projects" 2>/dev/null)"
  PRIO_NAMES="$(printf '%s' "$PRIO_RAW" | jq -Rc 'split(",") | map(select(test("^[A-Za-z0-9._-]+$"))) | reduce .[] as $n ([]; if index($n) then . else . + [$n] end)' 2>/dev/null)"
  case "$PRIO_NAMES" in '['*'"'*']') PRIO_ACTIVE=1 ;; *) PRIO_NAMES="[]" ;; esac
fi
if [ -n "$PRIO_ACTIVE" ] && { [ -n "$WANT_PERSONA" ] || [ -n "$CAPS_REPORT" ]; }; then
  PRIO_ME="$(prio_slug_of "$PROJ_ROOT")"
  # running full suites, attributed to a project by the entry process's cwd
  if [ -n "$WANT_PERSONA" ]; then
    PRIO_PIDS="$(ps -axo pid=,args= 2>/dev/null | grep -E 'vitest' | jq -Rr 'sub("^\\s*(?<p>[0-9]+)\\s+"; "\(.p)\u0001") | select(test("^[0-9]+\u0001")) | split("\u0001") as $a | select($a[1] | test("^(\\S*/)?node(js|[0-9]+)?(\\s+-\\S*)*\\s+\\S*/(vitest/vitest\\.mjs|\\.bin/vitest)(\\s|$)") and (test("\\.test\\.[cm]?[jt]sx?") | not)) | $a[0]' 2>/dev/null | paste -sd, -)"
    if [ -n "$PRIO_PIDS" ]; then
      PRIO_SLUGS=""
      while IFS= read -r PRIO_CWD; do
        [ -n "$PRIO_CWD" ] || continue
        # T-1666: `lsof -Fn` prints a newline in a name as `\n` — decoded only when the name as printed is no dir.
        [ -d "$PRIO_CWD" ] || PRIO_CWD="${PRIO_CWD//\\n/$'\n'}"
        PRIO_SLUGS="$PRIO_SLUGS$(prio_slug_of "$PRIO_CWD")"$'\n'
      done < <(lsof -a -d cwd -p "$PRIO_PIDS" -Fn 2>/dev/null | sed -n 's/^n//p')
      PRIO_RUN="$(printf '%s' "$PRIO_SLUGS" | jq -Rsc 'split("\n") | map(select(length > 0)) | unique' 2>/dev/null)"
      [ -n "$PRIO_RUN" ] || PRIO_RUN="[]"
    fi
  fi
  # waiting records — fresh only, listed slugs only
  if [ -d "$PRIO_WDIR" ]; then
    PRIO_WAIT="$(find "$PRIO_WDIR" -type f -mmin "-$PRIO_WAIT_MIN" 2>/dev/null | sed 's|.*/||' | jq -Rsc 'split("\n") | map(select(length > 0))' 2>/dev/null)"
    [ -n "$PRIO_WAIT" ] || PRIO_WAIT="[]"
  fi
fi

IFS= read -r -d '' RPROG <<'JQ'
def r2: (. * 100 | round) / 100;
def num: try (tonumber | select(. >= 0)) catch null;
def meta_only($root; $code_rel; $allow):
  type == "array" and length > 0 and all(.[]; meta_doc($root; $code_rel; $allow));
# T-1248: fill `{name}` placeholders of an injected-text template.
# T-1613: a marker's `project_root` (the post-dispatch hook's Python realpath keeps
# the letter case it was given) and this project's (`cd -P`, the case on disk)
# name one project on macOS whatever their case — APFS is case-insensitive, as
# the checkout keys fold (T-783).
# T-1666: `$r` arrives JSON-encoded from the marker program.
def same_root($r): (try ($r | fromjson | tostring) catch "") as $r
  | if $darwin == "1" then ($r | ascii_downcase) == ($proj_root | ascii_downcase) else $r == $proj_root end;
def fill($m): reduce ($m | to_entries[]) as $e (.; gsub("\\{\($e.key)\\}"; $e.value));
def deny($why): {hookSpecificOutput: {hookEventName: "PreToolUse",
  permissionDecision: "deny", permissionDecisionReason: $why}};

# T-1589: JSON inputs of the checkout rule arrive as text and are parsed HERE — one that does not parse
# is `$inputs_bad` (a developer/qa dispatch is denied), never a jq argument error that empties the result;
# so is a product-repo result the gate could not get (`$prod_bad`, multi-product only).
($allow_j | try fromjson catch null) as $allow0
| ($mark_prod_j | try fromjson catch null) as $mark_prod0
| (($allow0 | type) != "array" or ($mark_prod0 | type) != "object" or ($multi == "1" and $prod_bad == "1")) as $inputs_bad
| (if ($allow0 | type) == "array" then $allow0 | map(strings) else [] end) as $allow
| (if $inputs_bad then {} else $mark_prod0 end) as $mark_prod
# Checkout keys: every raw path → its key from the gate's ONE key function (`co_key`, `$keys_t` lines
# "<raw>US<key>RS"), case-folded on macOS here; a raw path with no key is null (→ deny below).
| ([$keys_t | split("\u001e")[] | split("\u001f") | select(length == 2)
    | {(.[0]): (if $darwin == "1" then .[1] | ascii_downcase else .[1] end)}] | add // {}) as $keymap
| def key($raw): $keymap[$raw];
# Product checkouts: the first product's (`code.dir`) and, with added products (`$multi`), each product's
# code repo as the CLI names it — products of one repo share one key. A no-worktree dispatch (`code`)
# sits in its product's; an unknown product is "*", which may be any of them.
  key($code_abs) as $code_key
| (if $multi == "1" and ($inputs_bad | not)
   then ([$prod_t | split("\u001e")[] | split("\u001f") | select(length == 2) | {(.[0]): key(.[1])}] | add // {}) else {} end) as $prepo
| ($code_key == null or any($prepo[]; . == null)) as $keys_bad
| ([$code_key] + [$prepo[]] | unique) as $prod_keys
| def co_of($co; $p): if $co == "code" then (if $multi == "1" then ($prepo[$p] // "*") else $code_key end) else key($co) end;
  def clash($a; $b): $a == $b or (($a == "*" or $b == "*") and all([$a, $b][] | select(. != "*"); . as $k | any($prod_keys[]; . == $k)));
({load_ratio: 1.5, mem_free_pct_min: 15, inflight_max: 5, suites_max: 2, vms_max: 2} + $caps) as $cap0
# A tier key absent from dispatch-caps.json defaults to the EFFECTIVE
# inflight_max (QA grill of T-774): a literal 5 re-capped a machine that had
# raised inflight_max, denying a dispatch the pre-T-774 hook admitted.
| ({inflight_sonnet_max: $cap0.inflight_max, inflight_opus_max: $cap0.inflight_max,
    inflight_haiku_max: $cap0.inflight_max, inflight_fable_max: $cap0.inflight_max,
    inflight_default_max: $cap0.inflight_max} + $cap0) as $cap
| ([$loadavg | scan("[0-9]+\\.[0-9]+")] | first | if . == null then null else num end) as $load1
| ($ncpu | num | if . == 0 then null else . end) as $ncpu
| ($memsize | num | if . == 0 then null else . end) as $memsize
| ([$memp | capture("free percentage: *(?<p>[0-9]+)%")] | first | if . == null then null else (.p | num) end) as $memfree
| (if $ps == "" then null else ($ps | split("\n")) end) as $procs
| (if $procs == null then null else
     ($procs | map(select(test("vitest") and test("^(\\S*/)?node(js|[0-9]+)?(\\s+-\\S*)*\\s+\\S*/(vitest/vitest\\.mjs|\\.bin/vitest)(\\s|$)")
                          and (test("\\.test\\.[cm]?[jt]sx?") | not))) | length) end) as $suites
| (if $procs == null then null else
     ($procs | map(select(test("com\\.apple\\.Virtualization\\.VirtualMachine$"))) | length) end) as $vms
| (if $mark_bad != "" then null else
     try (
       ($mtimes | split("\n") | map(capture("^(?<m>[0-9]+) (?<p>.+)$")) | map({(.p): (.m | tonumber)}) | add // {}) as $mt
       | (reduce ($tails | split("\n"))[] as $l ({cur: "", last: {}};
            if ($l | test("^==> .* <==$")) then .cur = ($l | capture("^==> (?<p>.*) <==$").p)
            elif $l == "" or .cur == "" then . else .last[.cur] = $l end)).last as $last
       | (reduce ($heads | split("\n"))[] as $l ({cur: "", first: {}};
            if ($l | test("^==> .* <==$")) then .cur = ($l | capture("^==> (?<p>.*) <==$").p)
            elif $l == "" or .cur == "" then . else .first[.cur] = $l end)).first as $first
       | ([$cands | split("\n")[] | select(length > 0) | split("\u001f") | {id: .[0], t: .[1], age: (.[2] | tonumber), model: (.[3] // "default"),
           persona: (.[4] // ""), root: (.[5] // ""), co: (.[6] // ""), ticket: (.[7] // ""), did: (.[8] // ""), pc: ((.[9] // "") == "1")}]) as $base
       # T-780 round 2 (QA grill): an unconfirmed marker's own `.did`/`.model`
       # were written TOGETHER at SubagentStart from the same FIFO-guessed
       # pending call — a swap moves the whole pair to the wrong agent_id, it
       # never mixes did from one candidate with model from another. So every
       # live candidate's own (did, model) pair is still a GLOBALLY valid fact
       # about that dispatch_id's tier, however it got attached — this map lets
       # an unconfirmed marker be re-keyed onto the model of the dispatch its
       # OWN worker (never its stale marker) claims, below.
       | ($base | map(select(.did != "")) | map({(.did): .model}) | add // {}) as $did_model
       | ($base | map(if .pc then . + {tier_model: .model} else
             ((try ($first[.t] // "" | fromjson | .message.content
                    | (if type == "array" then (map(select(type == "object" and .type == "text") | .text) | first) else . end)
                    | strings | split("\n") | map(select(startswith("[ctx] {"))) | first
                    | .[6:] | fromjson | select(type == "object")) catch null) // null) as $wc
             | if $wc == null then . + {co: "", ticket: "", tier_model: null}
               else (($wc.dispatch_id // "") | tostring) as $wd
                 | ($wd != "" and $wd == .did) as $ok
                 | . + {pc: $ok,
                        co: ctx_co($wc),
                        ticket: (if $ok then .ticket else "" end),
                        tier_model: (if $ok then .model elif $wd != "" then ($did_model[$wd] // null) else null end)} end end))
       # T-814: a live `qa` marker whose OWN worker prompt names only meta
       # documents holds no checkout; no readable prompt yet = counted as before.
       | map(if .persona == "qa" and ((try ($first[.t] // "" | fromjson | .message.content
                    | (if type == "array" then (map(select(type == "object" and .type == "text") | .text) | first) else . end)
                    | strings | split("\n") | map(select(startswith("[ctx] {"))) | first
                    | .[6:] | fromjson | .change_meta.files) catch null) // null | meta_only($proj_root; $code_rel; $allow))
             then . + {co: ""} else . end)
       # T-1822: `live` (the count axes) under the hooks.conf STALE_H · IDLE_MIN; `live_co` (the checkout
       # rule, floor) under the fixed ones. Unset keys → both equal today's `live`.
       | def alive($idle): if .t == "" or ($mt[.t] // null) == null then (.age < $grace)
             elif (($last[.t] // "") | contains("\"model\":\"<synthetic>\"")) then false
             elif (now - $mt[.t]) > ($idle * 60) then false
             else true end;
         map(. + {live: (.age < ($stale_h * 3600) and alive($idle_min)),
                  live_co: (.age < ($stale_co * 3600) and alive($idle_co))})
     ) catch null end) as $live_cands
# T-1613: a skipped marker FILE (`$mark_skip`) cannot be counted, so the count
# axes (dispatches · model_tier) stay unmeasured as before; the checkout rule
# still judges every marker that did parse.
| (if $live_cands == null or $mark_skip != "" then null else ($live_cands | map(select(.live)) | length) end) as $inflight
# T-780 round 2: `.tier_model` (never `.model` directly) — a confirmed marker's
# tier_model IS its own model; an unconfirmed one's is the model its OWN
# worker's dispatch maps to (or null, never guessed, when there is no worker
# evidence yet or its true dispatch_id matches no known candidate) — so a
# swapped foreground pair is counted on the tier it is ACTUALLY running at,
# without ever trusting the (possibly wrong) pairing. The tier axis below
# counts it per requested tier (every tier in report mode).
| (if $load1 != null and $ncpu != null then ($load1 / $ncpu) else null end) as $ratio
| (if $memsize != null then ($memsize / 1073741824 | r2) else null end) as $gb
| ($caps | keys) as $capkeys
| def src($key): if ($capkeys | index($key)) != null then "dispatch-caps.json" else "default" end;
  def tier_axis($tm):
    $cap["inflight_\($tm)_max"] as $tc
    | (if $live_cands == null or $mark_skip != "" then null else ($live_cands | map(select(.live and .tier_model == $tm)) | length) end) as $ti
    | {k: "model_tier", at: "info", name: "in-flight dispatches on tier \"\($tm)\"", ok: ($ti != null), over: ($ti != null and $ti > $tc),
       short: "in-flight on tier \"\($tm)\" \($ti) / cap \($tc)",
       val: ($ti | tostring), cap: "cap \($tc)", key: "inflight_\($tm)_max", src: src("inflight_\($tm)_max"),
       how: "same run/dispatches liveness rule as the dispatches axis, grouped by the requested model tier; a marker not yet paired with its own Agent call is grouped by the model of the dispatch its own worker's first prompt names, never its own possibly-swapped `model` field, and dropped from every tier when that cannot be read yet",
       free: "wait for a worker on the same model tier to return, or dispatch on a different tier"};
  ([
  {k: "load", at: "dispatch", suite: true, name: "CPU load ratio", ok: ($ratio != null), over: ($ratio != null and $ratio > $cap.load_ratio),
   short: "CPU load ratio \(($ratio // 0) | r2) / cap \($cap.load_ratio)",
   val: (if $ratio != null then "\($ratio | r2) (1m \($load1 | r2) on \($ncpu) cores)" else "" end),
   cap: "cap \($cap.load_ratio)", key: "load_ratio", src: src("load_ratio"),
   how: "sysctl vm.loadavg / hw.ncpu",
   free: "wait for load to fall (a running suite or worker finishing)"},
  {k: "memory", at: "dispatch", name: "free memory", ok: ($memfree != null), over: ($memfree != null and $memfree < $cap.mem_free_pct_min),
   short: "free memory \($memfree)% / min \($cap.mem_free_pct_min)%",
   val: (if $memfree != null then "\($memfree)%\(if $gb != null then " of \($gb) GB" else "" end)" else "" end),
   cap: "min \($cap.mem_free_pct_min)%", key: "mem_free_pct_min", src: src("mem_free_pct_min"),
   how: "memory_pressure free percentage × hw.memsize",
   free: "free memory: stop a VM whose job is done (`prdt resource ls` names its owner) or wait for a suite to finish"},
  {k: "dispatches", at: "info", name: "in-flight dispatches", ok: ($inflight != null), over: ($inflight != null and $inflight > $cap.inflight_max),
   short: "in-flight dispatches \($inflight) / cap \($cap.inflight_max)",
   val: ($inflight | tostring), cap: "cap \($cap.inflight_max)", key: "inflight_max", src: src("inflight_max"),
   how: "machine-wide, every project: run/dispatches markers with no stopped_at, since < \($stale_h) h, and a live worker transcript (not ended by the harness, written within \($idle_min) min); unmeasured when a marker is unreadable or a liveness probe failed — `prdt dispatch ls` names it",
   free: "wait for a worker to return (`prdt dispatch ls` lists every project's in-flight dispatches and each marker's state)"},
  {k: "suites", at: "start", name: "running full test suites", ok: ($suites != null), over: ($suites != null and $suites >= $cap.suites_max),
   short: "full test suites \($suites) / cap \($cap.suites_max)",
   val: ($suites | tostring), cap: "cap \($cap.suites_max)", key: "suites_max", src: src("suites_max"),
   how: "vitest entry processes (node …/vitest/vitest.mjs) with no .test. file filter, from ps; pnpm wrappers and pool workers are not counted",
   free: "wait for a full test suite to finish — `prdt dispatch wait --suite` exits when a slot frees"},
  {k: "vms", at: "dispatch", name: "resident VMs", ok: ($vms != null), over: ($vms != null and $vms > $cap.vms_max),
   short: "resident VMs \($vms) / cap \($cap.vms_max)",
   val: ($vms | tostring), cap: "cap \($cap.vms_max)", key: "vms_max", src: src("vms_max"),
   how: "com.apple.Virtualization.VirtualMachine processes, from ps",
   free: "stop a VM whose job is done (`prdt resource ls` names its owner; a VM no marker owns is the user's)"}
  ] + ((if $report == "1" then ["sonnet", "opus", "haiku", "fable", "default"] else [$want_model] end) | map(tier_axis(.)))) as $axes
# T-1812: only the axes that can hold THIS act are said unmeasured (dispatch: load · memory · VMs;
# suite start: the suites count).
| ($axes | map(select((.ok | not) and (if $suite_start == "1" then .at == "start" else .at == "dispatch" end)) | .k)) as $unm_axes
| (if $caps_bad == "1" then $unm_axes + ["caps-file"] else $unm_axes end) as $unm
| (if ($unm | length) == 0 then "" else
     "[prdt dispatch gate] resource check: unmeasured " + ($unm | join(", "))
     + " — a measurement failed (tool missing or output unparsed), so that axis never blocks a dispatch; said once per session."
     + (if $caps_bad == "1" then " `dispatch-caps.json` is not a JSON object of numbers — defaults in force." else "" end) end) as $note
# T-1004 (user decision T-1002 = C): the CPU-load and running-suites caps guard
# TEST-RUNNING work — a `prdt-developer` / `prdt-qa` dispatch (`$want_persona`
# is non-empty only for those two). Any other prdt dispatch (designer, po) is
# judged on free memory, in-flight count and VMs alone. The kind is named in
# the WAITING line.
| ($want_persona != "") as $runs_suites
| (if $runs_suites then "\($want_persona) dispatch" else "no-suite dispatch" end) as $kind
| ($axes | map(select(.over and (($runs_suites or (.suite // false | not)))))) as $over0
# T-1248: test-slot order. Listed + my rank finite or unlisted; a higher project
# Q (rank < mine) is a holder with a running suite (its cwd) or only a fresh
# waiting record. occupied = running suites + holders that only wait.
| ($prio_names | length) as $pn
# T-1812: the yield holds a full suite START (suite-start / report mode), never a dispatch.
| (if $pn > 0 and $runs_suites and $live_cands != null and $report == "1" then
     ($prio_names | index($prio_me)) as $mi
     | (if $mi == null then $pn else $mi end) as $mr
     | ($prio_names | to_entries | map(select(.key < $mr))) as $higher
     | ($higher | map(select(.value as $v | $prio_run | index($v) != null))) as $hrun
     | ($higher | map(select(.value as $v | ($prio_run | index($v) == null) and ($prio_wait | index($v) != null)))) as $hwait
     | (($suites // 0) + ($hwait | length)) as $occ
     | (($hrun + $hwait) | sort_by(.key) | first) as $h
     | if $h != null and $occ >= $cap.suites_max then
         {holder: $h.value, hrank: ($h.key + 1), run: (($hrun | length) > 0 and ($hrun | map(.key) | index($h.key) != null)),
          listed: ($mi != null), myrank: (($mi // 0) + 1)}
       else null end
   else null end) as $yield
# T-1812: a dispatch waits only on Mac resources (load for developer/qa · memory · VMs).
| ($axes | map(select(.over and .at == "dispatch" and ($runs_suites or (.suite // false | not))))) as $over
| ([$prio_wait[] as $w | ($prio_names | index($w)) as $i | select($i != null) | {k: $i, t: "\($w) (priority \($i + 1))"}] | sort_by(.k) | map(.t)) as $prio_next
| ($want_persona == "qa" and (($want_files | try fromjson catch null) | meta_only($proj_root; $code_rel; $allow))) as $self_meta
# T-1589: a checkout that has no key (`$keys_bad`, `$mine`, a live marker's) is bad input: null → deny.
| (if $want_persona == "" or $self_meta or $live_cands == null or $inputs_bad then [] else
     co_of(if $want_co == "" then "code" else $want_co end; $want_prod) as $mine
     | ($live_cands | map(select(.live_co and (.persona == "developer" or .persona == "qa")
         and same_root(.root) and .co != "") | . + {k: co_of(.co; $mark_prod[.id] // "*")})) as $lc
     | if $keys_bad or $mine == null or any($lc[]; .k == null) then null
       else $lc | map(select(clash(.k; $mine))) end
   end) as $co_hits
| (if $want_persona != "" and ($inputs_bad or $co_hits == null) then deny($co_input_deny) | tojson
   elif ($co_hits | length) == 0 then "" else
     ($co_hits | first) as $h
     | deny("[prdt dispatch gate] DENIED before the worker spawned: "
          + (if ($want_co == "" or $want_co == "code" or key($want_co) == $code_key) then "the shared code checkout" else "this dispatch's `[ctx].worktree` checkout" end)
          + " already has a live \($h.persona) dispatch (" + (if $h.ticket == "" then "ticket unresolved" else $h.ticket end)
          + ") — one live developer/qa dispatch per checkout (T-775): two tracks in one checkout share its working tree and its test runs, whether or not their files overlap."
          + "\nOpen a track for this dispatch's ticket — `prdt track open <T-NNN>` — and set `[ctx].worktree` to the path it prints, or wait for that dispatch to return (`prdt dispatch ls`)."
          + "\nNothing was spawned and no dispatch tokens were spent.") | tojson end) as $co_deny
# T-893: one line, user-approved wording — over-cap axes only; the full
# measurement, sources and remedies are `prdt dispatch caps` (report mode below).
| (if ($over | length) == 0 then "" else
     deny("[prdt dispatch gate] WAITING — not spawned (\($kind)): "
          + ($over | map(.short + (if $yield != null and .k == "suites" then ", " + ((if $yield.run then $txt_held else $txt_claimed end) | fill({holder: $yield.holder, hrank: ($yield.hrank | tostring)})) else "" end)) | join(", "))
          + "."
          + (if $yield == null then "" else " " + ((if $yield.listed then $txt_after else $txt_after_unlisted end) | fill({me: $prio_me_name, myrank: ($yield.myrank | tostring)})) end)
          + " Re-dispatch the same prompt once freed — `prdt dispatch wait` (Bash, `run_in_background`) exits when it is; detail: `prdt dispatch caps`."
          + (if $note == "" then "" else "\n" + $note end)) | tojson end) as $deny
| ($axes | map(
     "\(if .over or ($yield != null and .k == "suites") then "OVER " elif .ok then "ok   " else "?    " end) \(.name): \(if .ok then "\(.val) / \(.cap)" else "unmeasured" end)"
     + "\n       applies to: \(if .at == "start" then "full test suite start (a vitest run with no .test. file filter, by any worker or `prdt track merge`) — never a dispatch" elif .at == "info" then "shown only — never holds a dispatch" elif .suite // false then "developer, qa dispatches (test-running work)" else "every dispatch" end)"
     + "\n       cap key: \(.key) (\(.src)) · source: \(.how)"
     + "\n       to free: \(.free)"
     + (if .k == "suites" and ($prio_next | length) > 0 then "\n       " + ($txt_next | fill({order: ($prio_next | join(", then "))})) else "" end)) | join("\n")) as $axes_text
| ("[prdt dispatch gate] caps — measured now, machine-wide; over a cap = what the axis applies to waits until it clears (T-1812: a dispatch waits only on Mac resources — CPU load for developer/qa, free memory, resident VMs; the full-suite count holds a full test suite when it starts; in-flight counts are shown only).\n"
   + $axes_text
   + "\nCap keys (numbers only; default in prdt-dispatch-gate.sh, override `$PRDT_HOME/dispatch-caps.json`): load_ratio · mem_free_pct_min · inflight_max · suites_max · vms_max · inflight_sonnet_max · inflight_opus_max · inflight_haiku_max · inflight_fable_max · inflight_default_max. Change with `prdt settings set dispatch.<key> <number>`, remove with `prdt settings unset dispatch.<key>`."
   + (if $caps_bad == "1" then "\n`dispatch-caps.json` is not a JSON object of numbers — defaults in force." else "" end)) as $report_text
# T-1812: suite-start verdict — the suites axis over (running >= cap) or the T-1248 yield holds it.
| ($axes | map(select(.k == "suites")) | first) as $sa
| (if ($sa.over // false) or $yield != null then
     deny("[prdt suite gate] WAITING — full test suite not started: " + $sa.short
          + (if $yield != null then ", " + ((if $yield.run then $txt_held else $txt_claimed end) | fill({holder: $yield.holder, hrank: ($yield.hrank | tostring)})) else "" end)
          + "."
          + (if $yield == null then "" else " " + ((if $yield.listed then $txt_after else $txt_after_unlisted end) | fill({me: $prio_me_name, myrank: ($yield.myrank | tostring)})) end)
          + " A run filtered to .test. files is never held. `prdt dispatch wait --suite` (Bash, `run_in_background`) exits when a slot frees — then run the same command again; detail: `prdt dispatch caps`.") | tojson
   else "" end) as $suite_out
| if $report == "1" then (if $suite_start == "1" then $suite_out else $report_text end) else "\($unm | join(","))\n\(if $co_deny != "" then $co_deny else $deny end)\n\($note)\n\nend" end
JQ

RES="$(jq -rn \
  --arg loadavg "$LOADAVG" --arg ncpu "$NCPU" --arg memsize "$MEMSIZE" --arg memp "$MEMP" \
  --arg ps "$PSOUT" --argjson caps "$CAPS" --arg caps_bad "$CAPS_BAD" \
  --arg mark_bad "$MARK_BAD" --arg mark_skip "$MARK_SKIP" --arg cands "$MARK_CANDS" --arg mtimes "$MTIMES" --arg tails "$TAILS" --arg heads "$HEADS" \
  --argjson stale_h "$STALE_H" --argjson idle_min "$IDLE_MIN" --argjson grace "$GRACE_S" \
  --argjson stale_co "$STALE_H_CO" --argjson idle_co "$IDLE_MIN_CO" \
  --arg want_model "$WANT_MODEL" --arg report "$CAPS_REPORT" --arg suite_start "$SUITE_START" \
  --arg want_persona "$WANT_PERSONA" --arg want_co "$WANT_CO" --arg proj_root "$PROJ_ROOT" --arg code_abs "$CODE_ABS" \
  --arg want_files "$WANT_FILES" --arg code_rel "$CODE_REL" --arg allow_j "$META_ALLOW" \
  --arg multi "$MULTI" --arg prod_t "$PROD_T" --arg prod_bad "$PROD_BAD" --arg keys_t "$KEYS_T" --arg mark_prod_j "$MARK_PROD" --arg want_prod "$WANT_PROD" \
  --arg darwin "$GATE_DARWIN" --arg co_input_deny "$CO_INPUT_DENY" \
  --argjson prio_names "$PRIO_NAMES" --argjson prio_run "$PRIO_RUN" --argjson prio_wait "$PRIO_WAIT" \
  --arg prio_me "$PRIO_ME" --arg prio_me_name "${PRIO_ME:-$(prio_label "${PROJ_ROOT##*/}")}" \
  --arg txt_held "$PRIO_TXT_HELD" --arg txt_claimed "$PRIO_TXT_CLAIMED" --arg txt_after "$PRIO_TXT_AFTER" \
  --arg txt_after_unlisted "$PRIO_TXT_AFTER_UNLISTED" --arg txt_next "$PRIO_TXT_NEXT" \
  "$TFIELDS_JQ$META_DOC_JQ$RPROG" 2>/dev/null)"

# T-1248: a listed project's held full-suite START (T-1812; before: a held developer/qa dispatch) leaves a
# waiting record (mtime = last held); a start that passes clears it. No list or an unlisted project: no
# file is touched.
prio_listed() { [ -n "$PRIO_ACTIVE" ] && [ -n "$WANT_PERSONA" ] && [ -n "$PRIO_ME" ] \
  && case "$PRIO_NAMES" in *"\"$PRIO_ME\""*) true ;; *) false ;; esac; }
if [ -n "$SUITE_START" ]; then
  if [ -n "$RES" ]; then
    if prio_listed; then
      # T-1294: never follow a symlink (same `[ -L ]` pattern as prdt-call-governor.sh).
      if [ ! -L "${PRIO_WDIR%/*}" ] && [ ! -L "$PRIO_WDIR" ] && [ ! -L "$PRIO_WDIR/$PRIO_ME" ]; then
        { mkdir -p "$PRIO_WDIR" && : > "$PRIO_WDIR/$PRIO_ME"; } 2>/dev/null
      fi
    fi
    printf '%s\n' "$RES"
  else
    prio_listed && rm -f "$PRIO_WDIR/$PRIO_ME" 2>/dev/null
  fi
  exit 0
fi
if [ -n "$CAPS_REPORT" ]; then
  [ -n "$RES" ] || { echo "prdt dispatch caps: the resource program failed (jq missing or output unparsed)" >&2; exit 1; }
  printf '%s\n' "$RES"
  exit 0
fi

# ── T-773: the schedule record — one `dispatch` row per dispatch that passed ──
# Reached only once every check above passed (a deny above never records: that
# dispatch never left). `prdt schedule record` reads THIS event on stdin,
# computes `prdt schedule` for the project at this moment, appends one row to
# `<project>/.prdt/schedule.jsonl` (ticket · critical path · top row · class
# followed/deviated/continuation/off-graph · `[ctx].schedule_reason` ·
# `[ctx].worktree`) and prints ONE warning line when the dispatch is off the
# top row with no `schedule_reason` — a WARNING, never a deny (T-765, user
# decision). The CLI is the sibling mirror copy (`~/.prdt/bin/prdt` beside
# `~/.prdt/hooks/`), or `scripts/prdt` beside `scripts/hooks/` in the repo.
# PRDT_META_BACKUP=0: contracts §Git never lets a per-turn hook trigger the
# meta backup push (the CLI also skips it for `record` on its own). Any
# failure — no CLI, no python3, a crash — is silence: the record fails open
# exactly like every other part of this hook, and the dispatch still goes.
schedule_record() {
  local hd="${BASH_SOURCE[0]%/*}" cli
  [ "$hd" = "${BASH_SOURCE[0]}" ] && hd="."
  cli="$hd/../bin/prdt"
  [ -f "$cli" ] || cli="$hd/../prdt"
  [ -f "$cli" ] || return 0
  # T-1171: a tier the gate set rides the recorded event, so the row names the
  # model the subagent actually runs at.
  local ev="$EV"
  case "$GATE" in
    *'"updatedInput":'*) ev="$(printf '%s' "$EV" | jq -c --argjson g "$GATE" '.tool_input = $g.hookSpecificOutput.updatedInput' 2>/dev/null)"
                        [ -n "$ev" ] || ev="$EV" ;;
  esac
  printf '%s' "$ev" | PRDT_META_BACKUP=0 python3 "$cli" schedule record 2>/dev/null
}

# Merge extra advisory lines into the `[ctx]` verdict (a warn object or empty)
# as one PreToolUse additionalContext, then exit.
emit() {
  local extra="$1" out=""
  if [ -z "$extra" ]; then
    [ -n "$GATE" ] && printf '%s\n' "$GATE"
    exit 0
  fi
  if [ -n "$GATE" ]; then
    out="$(printf '%s' "$GATE" | jq -c --arg n "$extra" '.hookSpecificOutput.additionalContext |= (if . == null then $n else . + "\n" + $n end)' 2>/dev/null)"
  else
    out="$(jq -nc --arg n "$extra" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $n}}' 2>/dev/null)"
  fi
  [ -n "$out" ] || out="$GATE"
  [ -n "$out" ] && printf '%s\n' "$out"
  exit 0
}

if [ -z "$RES" ]; then
  # The resource program itself failed. T-1589: a developer/qa dispatch is denied — the checkout rule
  # did not run, so a second dispatch in a busy checkout cannot be told apart (QA d-v117-t1589-qa1:
  # an input that broke jq let it through). Any other dispatch fails OPEN, keeping the `[ctx]` verdict:
  # for those the program only measures resource axes, and an unmeasured axis never blocks (T-893).
  if [ -n "$WANT_PERSONA" ]; then
    jq -nc --arg why "$CO_INPUT_DENY" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $why}}'
    exit 0
  fi
  emit "$(schedule_record)"
fi
UNM="${RES%%$'\n'*}"; REST="${RES#*$'\n'}"
DENY="${REST%%$'\n'*}"; REST="${REST#*$'\n'}"
NOTE="${REST%%$'\n'*}"; REST="${REST#*$'\n'}"

if [ -n "$DENY" ]; then
  printf '%s\n' "$DENY"
  exit 0
fi
SCHED_WARN="$(schedule_record)"

# Unmeasured: say it once per session. The session id is a file-name token
# only — anything outside [A-Za-z0-9._-] collapses to `nosession`.
if [ -n "$UNM" ]; then
  case "$SID" in *[!A-Za-z0-9._-]*|"") SID="nosession" ;; esac
  LATCH_DIR="$PRDT_ROOT/run/dispatch-gate"
  LATCH="$LATCH_DIR/unmeasured.$SID"
  PREV=""
  [ -r "$LATCH" ] && IFS= read -r PREV < "$LATCH"
  if [ "$PREV" = "$UNM" ]; then
    NOTE=""
  else
    mkdir -p "$LATCH_DIR" 2>/dev/null
    printf '%s\n' "$UNM" > "$LATCH" 2>/dev/null
    find "$LATCH_DIR" -type f -mtime +1 -delete 2>/dev/null
  fi
fi

EXTRA="$NOTE"
if [ -n "$SCHED_WARN" ]; then
  if [ -n "$EXTRA" ]; then EXTRA="$EXTRA"$'\n'"$SCHED_WARN"; else EXTRA="$SCHED_WARN"; fi
fi
emit "$EXTRA"
