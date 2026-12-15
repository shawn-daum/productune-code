#!/usr/bin/env bash
# prdt — prior tickets at ticket-write time (T-1471).
# Registered (hook-manifest.json) as PostToolUse, matcher `Write|Edit|MultiEdit` and — T-1556 —
# a second entry, matcher `Bash`, for the Bash calls that write tickets (`prdt tickets new|fmt` were 503 of
# the 551 ticket writes measured; Write/Edit are 48), so `[prdt fix history]` reaches them too; T-1771 adds
# PreToolUse and PostToolUseFailure entries, matcher `Bash` (the changed-file marker, below);
# exercised by test/scripts/prdt-prior-tickets.test.ts spawning it.
#
# WHY (T-1469): the PO offered symptom-only options for a defect already
# patched four times (T-1377 · T-1429 · T-1465 · T-1468) because that history
# was not in its input while it wrote the options. After the PO writes or edits
# a `type: impl|decision` ticket, this returns PostToolUse additionalContext
# listing the other tickets that touched the same file, hook or feature the
# ticket names (id · title · status) — in the same tool result, before the
# options are written. Advisory: it never blocks or undoes the write.
# The line opens with the literal `[prdt fix history]` (T-1472 wording, T-1473 = A;
# pinned by test/scripts/prdt-prior-tickets.test.ts).
#
# PO only (`agent_type` == `prdt-po`): a worker session prints nothing. Each
# ticket's rows print once per session; a later edit prints only new ids.
#
# Cost: a fork-0 `case` on the raw payload drops every write that is not the
# PO's and not a docs/**/tickets/**.md file before python3 starts; the judgment
# (anchors, ticket scan, git log of the named files) is `prdt tickets prior
# --hook`, the same code `prdt tickets prior <id>` runs. Any failure fails
# OPEN: exit 0, no output.
#
# T-1556 (T-1207 M6): with discipline/moments/ticket.md installed, the same entry also carries the
# ticket moment frame — its body once per session at the first ticket write (marked by `prdt moment
# mark`'s O_EXCL claim), its `## Done` section on a close write. Frontmatter comes from the session-start
# hook's `--plan` JSON (this hook's own directory, PRDT_PRIOR_HOOK_DIR). No moment file, or any failure
# in the moment code → today's output.
#
# T-1771 (QA grill of f3aaa315): the Bash entry judges the FILES, never the command text. A PreToolUse
# entry (matcher Bash) creates an empty marker $PRDT_HOME/run/prior-tickets/bash/<tool_use_id> before the call
# (`set -C`: O_EXCL, never through a planted link); the PostToolUse | PostToolUseFailure entry (a call that
# exits non-zero may still have written) runs one `find -H -cnewer <marker>` over the ticket dirs only —
# docs/tickets, docs/*/tickets and their symlinked direct children (version folders) — and hands the changed
# files to the CLI (PRDT_PRIOR_CHANGED). QA round 2 (bd3a6131): `find -L` over the whole docs tree cost +78 ms
# a PO Bash call; a symlink deeper than a version folder is no longer followed. ctime, so `mv` · `git mv` ·
# `cp -p` count; any route — sed -i, python, a heredoc, xargs, bash -c, `prdt tickets new|fmt|carry` — lands
# the same way, and a read changes no file. No ticket changed → no python. Same model as prdt-worktree-guard.sh's CLOSE WATCH (T-1634), with its own marker:
# that watch's snapshot is rewritten by its own PostToolUse running in parallel with this one, so it cannot
# tell what changed during THIS call. Accepted gaps: a ticket another session changes during the call is
# counted; a background Bash (its PostToolUse fires at launch); a write outside the session's project root.
# Markers: a finished call marks its own with one byte (bash builtin, no fork); the same `find` deletes every
# marked one and any marker over 60 min old. Claude Code 2.1.340 fires neither PostToolUse nor
# PostToolUseFailure after a PreToolUse or permission deny (~0.5% of PO calls); those markers stay empty and
# go at 60 min (a foreground Bash ends within 10). Left at any time: the calls in flight, the denials of the
# last hour, the last finished marker. A call held over 60 min at a permission prompt prints nothing.
# QA round 3 (6c255e89): `find -H` followed a symlinked marker dir and deleted its target's files. Now every
# dir from run/ down to the marker dir must be a real directory, never a link — else Pre creates nothing and
# Post sweeps nothing (fail closed, silent); `find` runs without -H (a ticket dir is followed by its trailing
# `/`, the marker dir never). A name that already exists (a FIFO would block the open) gets no marker.
#
# T-1440: the same entry carries the effect-check notices E3 · E1 after a close write of ANY ticket type
# (`_effect_notice_lines`, run before the impl|decision filter); with prior rows they share one
# additionalContext, one line each.
# the first 4096 bytes by the read builtin (no fork: a PreToolUse payload and most PostToolUse Bash ones fit;
# -9 ms a PO Bash call, measured); read returns 0 only when it stopped at 4096 before EOF → the rest by cat.
# (bash 3.2's -n counts bytes, ${#payload} characters: the exit status, never the length, decides.)
if IFS= read -r -d '' -n 4096 payload 2>/dev/null; then
  rest="$(cat 2>/dev/null)" || exit 0
  payload="$payload$rest"
fi
case "$payload" in
  *'prdt-po'*) ;;
  *) exit 0 ;;
esac
case "$payload" in
  *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
    # PO only, by the exact key (JSON escapes a quote inside a value, so a command text cannot fake it)
    case "$payload" in
      *'"agent_type":"prdt-po"'*|*'"agent_type": "prdt-po"'*) ;;
      *) exit 0 ;;
    esac
    key=${payload#*'"tool_use_id":'}
    [ "$key" != "$payload" ] || key=${payload#*'"session_id":'}
    key=${key#' '}; key=${key#'"'}; key=${key%%'"'*}; key=${key//[^A-Za-z0-9_.-]/_}; key=${key:0:120}
    [ -n "${key//[._]/}" ] || exit 0
    run="${PRDT_HOME:-$HOME/.prdt}/run"
    mdir="$run/prior-tickets/bash"
    marker="$mdir/$key"
    # true when run/, run/prior-tickets or the marker dir is a link, or exists and is not a directory
    mdir_bad() {
      local p
      for p in "$run" "$run/prior-tickets" "$mdir"; do
        [ -L "$p" ] && return 0
        [ -e "$p" ] && [ ! -d "$p" ] && return 0
      done
      return 1
    }
    mdir_bad && exit 0
    # a finished call's marker: one byte appended (builtin), so the next sweep deletes it
    mark_done() { { printf x >> "$1"; } 2>/dev/null; }
    case "$payload" in
      *'"hook_event_name":"PreToolUse"'*|*'"hook_event_name": "PreToolUse"'*)
        [ -d "$mdir" ] || { mkdir -p "$mdir" 2>/dev/null && ! mdir_bad; } || exit 0
        # an existing name (a FIFO, a link, a file) gets no marker; set -C still refuses one planted after this test
        [ -e "$marker" ] || [ -L "$marker" ] && exit 0
        set -C
        { : > "$marker"; } 2>/dev/null
        exit 0 ;;
    esac
    # a marked (one byte) or 60-min-old marker goes; the call's own empty marker stays until it is marked
    sweep=( "$mdir" '(' -path "$mdir/*" '(' -size +0c -o -mmin +60 ')' -delete ')' )
    if [ ! -f "$marker" ] || [ -L "$marker" ] || [ -s "$marker" ]; then
      [ -d "$mdir" ] && find "${sweep[@]}" 2>/dev/null
      exit 0
    fi
    # the project root: the OUTERMOST dir holding .prdt/po-state.json above CLAUDE_PROJECT_DIR (else the hook's
    # cwd) — the CLI's find_root rule, walked in bash (no fork), as the CLOSE WATCH does
    root=""
    for d in "$CLAUDE_PROJECT_DIR" "$PWD"; do
      case "$d" in /*) ;; *) continue ;; esac
      while [ -n "$d" ] && [ "$d" != / ]; do
        [ -f "$d/.prdt/po-state.json" ] && root=$d
        d=${d%/*}
      done
      [ -n "$root" ] && break
    done
    # the ticket dirs only (fixed paths), plus a symlinked version folder directly under one — bash globs, no fork;
    # each with a trailing `/`, so `find` (no -H) follows that one link and never the marker dir
    tdirs=()
    if [ -n "$root" ]; then
      for t in "$root"/docs/tickets "$root"/docs/*/tickets; do
        [ -d "$t" ] || continue
        tdirs+=("$t/")
        for v in "$t"/*; do [ -L "$v" ] && [ -d "$v" ] && tdirs+=("$v/"); done
      done
    fi
    changed=$(find "${tdirs[@]}" "${sweep[@]}" -o '(' -name '*.md' -cnewer "$marker" -print ')' 2>/dev/null)
    if [ -z "$changed" ]; then
      mark_done "$marker"
      exit 0
    fi
    export PRDT_PRIOR_CHANGED="$changed" PRDT_PRIOR_MARKER="$marker" PRDT_PRIOR_ROOT="$root" ;;
  *)
    case "$payload" in
      *'/tickets/'*'.md"'*) ;;
      *) exit 0 ;;
    esac ;;
esac
here="$(cd -P -- "$(dirname -- "$0")" 2>/dev/null && pwd -P)" || { [ -n "$PRDT_PRIOR_MARKER" ] && mark_done "$PRDT_PRIOR_MARKER"; exit 0; }
export PRDT_PRIOR_HOOK_DIR="$here"
prdt=""
for c in "$here/../bin/prdt" "$here/../prdt" "${PRDT_HOME:-$HOME/.prdt}/bin/prdt"; do
  [ -f "$c" ] && { prdt="$c"; break; }
done
if [ -n "$prdt" ] && command -v python3 >/dev/null 2>&1; then
  printf '%s' "$payload" | python3 "$prdt" tickets prior --hook 2>/dev/null
fi
[ -n "$PRDT_PRIOR_MARKER" ] && mark_done "$PRDT_PRIOR_MARKER"
exit 0
