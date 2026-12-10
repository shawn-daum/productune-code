#!/usr/bin/env bash
# prdt — keep docs/<product>/artifacts/manifest.json in sync with the files (T-1779).
# Registered (hook-manifest.json) as PostToolUse, matchers `Write|Edit|MultiEdit` and `Bash`;
# exercised by test/scripts/prdt-artifact-sync-hook.test.ts spawning it.
#
# After a write under docs/<product>/artifacts/** (Write · Edit · MultiEdit, or a Bash command that
# redirects into, copies · moves · removes · edits there), `prdt artifacts hook` re-derives that
# product's manifest — the same code `prdt artifacts sync` runs, under the same per-product flock, so
# two writers at once lose no entry. Nobody has to remember the command (doctrine 6).
#
# Never blocks: exit 0 always; a sync that cannot run is one additionalContext line from the CLI.
# Cost: the payload is read by `$(</dev/stdin)` (bash reads the pipe in blocks, no exec; `read` and
# `cat` were measured slower — `read` is one syscall per byte, `cat` an exec) and a fork-0 `case` drops
# every call that never names `artifacts/` before python3 starts.
payload="$(</dev/stdin)" 2>/dev/null || exit 0
case "$payload" in
  *'artifacts/'*) ;;
  *) exit 0 ;;
esac
here="$(cd -P -- "$(dirname -- "$0")" 2>/dev/null && pwd -P)" || exit 0
prdt=""
for c in "$here/../bin/prdt" "$here/../prdt" "${PRDT_HOME:-$HOME/.prdt}/bin/prdt"; do
  [ -f "$c" ] && { prdt="$c"; break; }
done
[ -n "$prdt" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0
printf '%s' "$payload" | python3 "$prdt" artifacts hook 2>/dev/null
exit 0
