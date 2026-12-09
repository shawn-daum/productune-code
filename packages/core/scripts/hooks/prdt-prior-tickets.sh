#!/usr/bin/env bash
# prdt — prior tickets at ticket-write time (T-1471).
# Registered (hook-manifest.json) as PostToolUse, matcher `Write|Edit|MultiEdit` and — T-1556 —
# a second entry, matcher `Bash`, for the completed `prdt tickets new|fmt` calls (503 of the 551
# ticket writes measured; Write/Edit are 48), so `[prdt fix history]` reaches the CLI writes too;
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
# T-1771: the Bash entry also reads a ticket file written by hand — redirect (`>` `>>`, heredoc), tee,
# sed|perl -i, cp|mv into tickets/, an interpreter naming the file and a write call — so the moment frame
# (and its `## Done` on a `status: done` close) arrives as it does for Write/Edit; reads print nothing.
#
# T-1440: the same entry carries the effect-check notices E3 · E1 after a close write of ANY ticket type
# (`_effect_notice_lines`, run before the impl|decision filter); with prior rows they share one
# additionalContext, one line each.
payload="$(cat 2>/dev/null)" || exit 0
case "$payload" in
  *'prdt-po'*) ;;
  *) exit 0 ;;
esac
case "$payload" in
  *'/tickets/'*'.md"'*) ;;
  *'tickets'*'new'*|*'tickets'*'fmt'*) ;;   # a Bash `prdt tickets new|fmt` (the CLI judges the command itself)
  *'"Bash"'*)   # T-1771: a Bash write by hand — sed -i · cat >> · tee · mv · python (the CLI judges the shape)
    case "$payload" in *'tickets'*) ;; *) exit 0 ;; esac
    case "$payload" in
      *'>'*|*'tee'*|*'-i'*|*'-pi'*|*'in-place'*|*'mv '*|*'cp '*|*'install '*|*'write'*|*'rename'*|*'replace'*|*'appendFile'*|*'open('*) ;;
      *) exit 0 ;;
    esac ;;
  *) exit 0 ;;
esac
here="$(cd -P -- "$(dirname -- "$0")" 2>/dev/null && pwd -P)" || exit 0
export PRDT_PRIOR_HOOK_DIR="$here"
prdt=""
for c in "$here/../bin/prdt" "$here/../prdt" "${PRDT_HOME:-$HOME/.prdt}/bin/prdt"; do
  [ -f "$c" ] && { prdt="$c"; break; }
done
[ -n "$prdt" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0
printf '%s' "$payload" | python3 "$prdt" tickets prior --hook 2>/dev/null
exit 0
