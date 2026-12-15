#!/usr/bin/env bash
# prdt-suite-gate.sh — PreToolUse (matcher Bash): the full-suite count cap, checked
# when a full test suite STARTS (T-1812).
#
# WHY: the user, 2026-12-15 — 「숫자한도는 전체테스트로만하고 나머지는 맥 자원이
# 가용한정도로남아있나만 판단기준으로」. Until T-1812 the count of running full
# suites was checked at DISPATCH (prdt-dispatch-gate.sh): a worker that would only
# read and edit code for its first half hour could not even be spawned, and since
# the count is machine-wide, one project's ship checks held every other product's
# PO. Now a dispatch waits only on Mac resources, and the count holds the one act
# it is about: starting a full suite.
#
# WHERE (why this point): every worker and PO runs tests through Bash, whatever the
# wrapper (`pnpm test`, `pnpm -C <pkg> test`, `npx vitest run`, turbo) — a hook on
# the Bash call sees all of them without the worker choosing to call anything,
# across every product on the machine. A package `test` script or `prdt test`
# would be stepped around by the first `npx vitest run`. `prdt track merge` runs
# its suite as a subprocess no hook sees, so it asks the same gate itself
# (track.py, `_track_suite_slot`).
#
# WHAT COUNTS AS A FULL SUITE START: a command that names `vitest`, or a package
# manager's `test` script (pnpm|npm|yarn|bun [run] test · turbo run test), and NO
# `.test.` file token — a run filtered to test files is never held. This is the
# same line the gate's suites axis draws in `ps` (a vitest entry with no `.test.`
# file argument counts).
#
# VERDICT: prdt-dispatch-gate.sh in report mode with PRDT_GATE_SUITE_START=1 —
# the gate's own measurement and cap (`suites_max`, default 2: two running hold a
# third) and its T-1248 priority yield, never a second copy here. It prints a
# deny object or nothing.
#
# SCOPE: a prdt project (a `.prdt/` dir up from `cwd`) or a `prdt-*` agent. Any
# failure (no jq, no gate, a parse error) fails OPEN: silent, exit 0.

IFS= read -r -d '' EV 2>/dev/null
# fork-0 pre-filter: no `vitest` and no ` test` word → not a suite start.
case "$EV" in *vitest*|*' test'*) ;; *) exit 0 ;; esac
command -v jq >/dev/null 2>&1 || exit 0

# One jq: Bash PreToolUse only → "<cwd>\x1f<agent_type>" when the command starts a full suite.
HIT="$(printf '%s' "$EV" | jq -r '
  select(.hook_event_name == "PreToolUse" and .tool_name == "Bash")
  | (.tool_input.command // "") as $c
  | select($c | type == "string")
  # the command word of a simple command: start, or after ; & | ( && || then do, past env
  # assignments and timeout/env/nice/time prefixes — so `grep vitest` or `echo pnpm test` is no start.
  | "(^|[;&|(\\n]|\\bthen\\b|\\bdo\\b)\\s*([A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*((timeout\\s+\\S+|env|nice|time)\\s+)*" as $cmd
  | select(($c | test($cmd + "((npx|pnpm|yarn|bunx|bun)\\s+([^;&|\\n]*?\\s)?|\\S*/)?vitest(\\s|$|[;&|)])"))
           or ($c | test($cmd + "(pnpm|npm|yarn|bun)(\\s+[^;&|\\n]*?)?\\s+(run\\s+)?test(\\s|$|[;&|)])"))
           or ($c | test($cmd + "(npx\\s+)?turbo(\\s+[^;&|\\n]*?)?\\s+run\\s+test(\\s|$|[;&|)])")))
  | select($c | test("\\.test\\.[cm]?[jt]sx?") | not)
  | "\(.cwd // "")\u001f\(.agent_type // "")"' 2>/dev/null)"
[ -n "$HIT" ] || exit 0
CWD="${HIT%%$'\x1f'*}"
AGENT="${HIT#*$'\x1f'}"

ROOT=""
d="$CWD"
while [ -n "$d" ] && [ "$d" != "/" ]; do
  if [ -d "$d/.prdt" ] && [ "$d" != "$HOME" ]; then ROOT="$d"; break; fi
  d="${d%/*}"
done
case "$AGENT" in prdt-*) ;; *) [ -n "$ROOT" ] || exit 0 ;; esac

GATE="${BASH_SOURCE[0]%/*}/prdt-dispatch-gate.sh"
[ -f "$GATE" ] || exit 0
if [ -n "$ROOT" ]; then
  ROOT="$(cd -P "$ROOT" 2>/dev/null && pwd)" || ROOT=""
fi
if [ -n "$ROOT" ]; then
  PRDT_GATE_CAPS_REPORT=1 PRDT_GATE_SUITE_START=1 PRDT_GATE_PERSONA=developer PRDT_GATE_PROJECT_ROOT="$ROOT" \
    bash "$GATE" </dev/null 2>/dev/null
else
  PRDT_GATE_CAPS_REPORT=1 PRDT_GATE_SUITE_START=1 bash "$GATE" </dev/null 2>/dev/null
fi
exit 0
