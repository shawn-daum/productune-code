#!/usr/bin/env bash
# prdt — keep docs/<product>/artifacts/manifest.json in sync with the files (T-1779).
# Registered (hook-manifest.json) as PostToolUse, matchers `Write|Edit|MultiEdit` and `Bash`;
# exercised by test/scripts/prdt-artifact-sync-hook.test.ts spawning it.
#
# After a write under docs/<product>/artifacts/** (Write · Edit · MultiEdit, or a Bash command that
# redirects into, copies · moves · removes · edits there), `prdt artifacts hook` re-derives that
# product's manifest — the same code `prdt artifacts sync` runs, under the same per-product flock, so
# two writers at once lose no entry. Inside a prdt project only (the CLI checks the root). Nobody has
# to remember the command (doctrine 6). Never blocks: exit 0 always.
#
# Cost — every Write/Edit/Bash call pays this script, so the prefilter reads only the first 4 KiB of
# the payload (`read -n`, a builtin: no exec; bash 3.2 reading a 4 MB payload into a variable costs
# ~80 ms, measured 2026-12-10) and looks ONLY at tool_input.file_path (Write · Edit · MultiEdit) or
# tool_input.command (Bash) — never content / old_string / new_string / tool_response. A Bash command
# must also carry a write shape (a redirect or a writer word) before python starts, so a read-only
# `ls docs/x/artifacts/v1` costs nothing. A key not closed inside the 4 KiB (content before
# file_path, or a long command) goes to a small python json filter — slower, never wrong.
LC_ALL=C
IFS= read -r -d '' -n 4096 head 2>/dev/null
[ -n "$head" ] || exit 0
complete=1
[ "${#head}" -lt 4096 ] || complete=0

go() {   # hand the whole payload to the CLI
  local here prdt c
  here="$(cd -P -- "$(dirname -- "$0")" 2>/dev/null && pwd -P)" || exit 0
  prdt=""
  for c in "$here/../bin/prdt" "$here/../prdt" "${PRDT_HOME:-$HOME/.prdt}/bin/prdt"; do
    [ -f "$c" ] && { prdt="$c"; break; }
  done
  [ -n "$prdt" ] || exit 0
  command -v python3 >/dev/null 2>&1 || exit 0
  if [ "$1" = filter ]; then
    { printf '%s' "$head"; cat; } | python3 -I -S -c '
import json, subprocess, sys
data = sys.stdin.buffer.read()
try:
    ev = json.loads(data)
    ti = ev.get("tool_input") or {}
    v = ti.get("command") if ev.get("tool_name") == "Bash" else ti.get("file_path")
except Exception:
    sys.exit(0)
if isinstance(v, str) and "artifacts/" in v:
    subprocess.run([sys.executable, sys.argv[1], "artifacts", "hook"], input=data, stderr=subprocess.DEVNULL)
' "$prdt" 2>/dev/null
  elif [ "$complete" = 1 ]; then
    printf '%s' "$head" | python3 "$prdt" artifacts hook 2>/dev/null
  else
    { printf '%s' "$head"; cat; } | python3 "$prdt" artifacts hook 2>/dev/null
  fi
  exit 0
}
undecided() { [ "$complete" = 1 ] && exit 0; go filter; }

re='"tool_name":[[:space:]]*"([A-Za-z]+)"'
[[ $head =~ $re ]] || undecided
case "${BASH_REMATCH[1]}" in
  Bash) key="command" ;;
  Write|Edit|MultiEdit) key="file_path" ;;
  *) exit 0 ;;
esac
re='"'$key'":[[:space:]]*"(([^"\\]|\\.)*)"'
[[ $head =~ $re ]] || undecided
v="${BASH_REMATCH[1]}"
case "$v" in
  *'artifacts/'*|*'artifacts\/'*) ;;
  *'\u'*) go filter ;;   # a \uXXXX escape could spell the path: let json decide
  *) exit 0 ;;
esac
[ "$key" = file_path ] && go

# Bash: a write shape — a redirect (other than >&N or >/dev/null) or a writer word — else read-only.
v="${v//\\n/ }"; v="${v//\\t/ }"
w="${v//>&/}"; w="${w//>\/dev\/null/}"; w="${w//> \/dev\/null/}"
case "$w" in *'>'*) go ;; esac
re='(^|[[:space:];&|(`/])(tee|cp|mv|install|rsync|ln|touch|rm|truncate|dd|sed|perl)([[:space:];&|)]|$)'
[[ $v =~ $re ]] && go
exit 0
