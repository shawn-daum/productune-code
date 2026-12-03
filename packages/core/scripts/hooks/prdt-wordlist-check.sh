#!/usr/bin/env bash
# prdt — UX-writing word list check at write time (T-977).
# Registered (hook-manifest.json) as PostToolUse, matcher `Write|Edit|MultiEdit`;
# exercised by test/scripts/prdt-wordlist.test.ts spawning it.
#
# After a write to a UX-writing surface (docs/artifacts/**.html|md,
# docs/prd/PRD.md, docs/tickets/**.md — the surface list lives in
# scripts/prdt WORDLIST_SURFACE_RES), returns PostToolUse additionalContext
# naming each word-list hit and its plain replacement, so the writer fixes the
# copy in the same turn. Word-list hits are advisory: never a block, never an undo.
#
# Cost: a fork-0 `case` on the raw payload drops every write that is not a
# docs/ .md/.html file before python3 starts; the judgment (surface match,
# list merge, HTML/Markdown masking) is `prdt wordlist hook`, the same code
# `prdt wordlist check` runs. Any failure fails OPEN: exit 0, no output.
#
# T-1493: the same entry also checks a rule draft's slots (`rule_draft_block`
# in scripts/prdt): a write under discipline/ · scripts/hooks/ · doctrine.md
# (repo or installed mirror) or to a rule ticket's `## options` table whose
# ticket lacks 목적 연결 · 장치 후보 · 자리 · 사례 결과 gets ONE PostToolUse
# block naming only the missing slots. Those paths pass the fork-0 filter below.
#
# T-609: a write that adds a history line (source label · ticket id · date ·
# tally) to an injected file — `.prdt/overrides/**` (either layer) or the hot
# discipline set — gets additionalContext naming the line (`history_line_notice`
# in scripts/prdt). `/.prdt/overrides/` joins the fork-0 filter for it, judged on
# tool_input.file_path alone: the payload's tool_response carries the file's whole
# content, and a script that merely names an override path must not start python3.
# `"file_path"` with the quote right after the `h` is a JSON key, never string
# content (inside a JSON string a `"` is always escaped).
payload="$(cat 2>/dev/null)" || exit 0
fp_re='"file_path"[[:space:]]*:[[:space:]]*"([^"]*)"'
case "$payload" in
  *'/discipline/'*|*'/scripts/hooks/'*|*'/.prdt/hooks/'*|*'/doctrine.md"'*) ;;
  *)
    fp=""
    case "$payload" in
      *'/.prdt/overrides/'*) [[ $payload =~ $fp_re ]] && fp="${BASH_REMATCH[1]}" ;;
    esac
    case "$fp" in
      *'/.prdt/overrides/'*) ;;
      *)
        case "$payload" in
          *'/docs/'*)
            case "$payload" in
              *'.md"'*|*'.html"'*|*'.htm"'*) ;;
              *) exit 0 ;;
            esac ;;
          *) exit 0 ;;
        esac ;;
    esac ;;
esac
here="$(cd -P -- "$(dirname -- "$0")" 2>/dev/null && pwd -P)" || exit 0
prdt=""
for c in "$here/../bin/prdt" "$here/../prdt" "${PRDT_HOME:-$HOME/.prdt}/bin/prdt"; do
  [ -f "$c" ] && { prdt="$c"; break; }
done
[ -n "$prdt" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0
printf '%s' "$payload" | python3 "$prdt" wordlist hook 2>/dev/null
exit 0
