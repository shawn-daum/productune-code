#!/usr/bin/env bash
# prdt — CLI auto-open for PO deliverables (T-409). Registered PostToolUse,
# matcher "Write": fires right after a Write tool call completes and decides
# whether the just-written file is worth surfacing to the operator without
# them asking — the CLI/terminal PO has no in-app artifact panel the way the
# GUI does (T-PATCH-269/275), so this hook is that surface's CLI counterpart.
#
# Scope guards (all silent no-ops, never block the turn):
#  - Not a Write tool call → nothing.
#  - Subagent Write (see T-559 below) → nothing.
#  - $PRDT_GUI_SESSION set → nothing. The GUI po-runner spawn sets this (T-409)
#    specifically so its own PO turns never ALSO pop native Finder/Preview
#    windows behind the Electron window — GUI already auto-surfaces in-app.
#  - $PRDT_HOME/auto-open = "off" → nothing (default "on" when missing/invalid).
#    Changed with `prdt settings set viewer.auto-open on|off` (T-750), which
#    reads this file by the same rule (whitespace-stripped, exactly "off" = off).
#  - macOS `open` not on PATH → nothing (this feature is macOS-only, T-409
#    decision: single-user tool, cross-platform not worth it yet).
#
# The keychain dialog, and what actually causes it (T-559 → T-571). Symptom:
# an unattributable macOS keychain prompt landing on the user's screen mid-turn.
# Cause: `open <file>` here COLD-STARTS the handling application — Chrome, on
# this machine — out of a sandboxed hook process, and a cold Chrome unlocking
# its Safe Storage keychain item from that parent is what macOS prompts about.
# The cause is the cold LAUNCH, not who asked for it and not which extension
# was written; see the T-571 block near the `open` call for the fix.
#
# Main-session-only firing (T-559, 2026-09-03) is a SEPARATE narrowing, and it
# did not address the above: this hook's own opening line says it exists for PO
# deliverables, but T-409's post-grill hardening below only narrowed subagent
# firing (path exclude, debounce) without ever asking whether it should fire for
# subagents at all. It shouldn't — a worker Write (designer/QA/developer
# artifact) is not a PO-facing result, and the PO already has its own hand-off
# convention for deliverables (`[label](file://…)` links, `open`-ing on
# request); this hook is now only that PO-side surface. T-559 removed one
# caller of the cold launch; main-session Writes kept firing by design, so the
# dialog kept appearing (user report 2026-09-04) until T-571 removed the cause.
#
# Discriminator, empirically observed, not assumed (probed both a headless
# main-session Write and a Task-dispatched subagent Write against a stdin-dump
# PostToolUse hook, Claude Code 2.1.259): a subagent's PostToolUse payload
# carries top-level `agent_id` + `agent_type` (e.g. `"agent_type":"file-writer"`)
# right after `permission_mode`; a main-session payload has neither key at all
# — confirms fact--claude-hooks' T-518 finding for PreToolUse/PostToolBatch
# also holds for PostToolUse. Read with `jq -r 'has("agent_type")'`, which
# is depth-aware: it can only ever match a real top-level member, so a Write
# whose `tool_input.content` or `file_path` happens to contain the literal
# text "agent_type" cannot forge a match the way a substring grep could
# (fact--claude-hooks T-518 "첫 매치" pitfall) — jq's top-level addressing IS
# the mitigation, no extra depth check needed. Checked via key MEMBERSHIP
# (`has("agent_type")`), not truthiness of the value, so a hypothetical
# present-but-empty value still reads as "identity present" — the shape a
# real main-session payload never produces (it omits the key outright).
#  - agent_type key present (has() = true, any value) → subagent → silent no-op.
#  - jq itself fails to parse at this step → treated the same as "present":
#    silent no-op. Fails toward NOT opening, on purpose — a wrongly-skipped
#    open costs a convenience popup the PO can still hand off manually; a
#    wrongly-fired open reproduces the exact keychain-dialog defect this
#    ticket exists to kill. Every other guard in this hook already fails the
#    same direction (missing jq/open, missing file, mode=off → all skip,
#    never open), so this keeps the one consistent failure mode throughout.
#  - agent_type key absent and jq parsed cleanly → main session → proceeds.
#
# Classification (T-409 추가 확정, 2026-07-24): a NARROW allowlist, not "any
# md/html anywhere" — most md/html writes in a session are routine ticket/wiki/
# design bookkeeping, not a deliverable to look at. Matched paths:
#  - light (`open <path>`, opens in the default app/browser): the PRD file
#    (basename PRD.md, wherever prd_path points it — NOT docs/prd/versions/v<N>.<m>.md:
#    T-602/T-657 moved closed sections there, one file per version, each only
#    ever written by a close-time move, never a deliverable to look at), *.html/*.htm (docs/
#    artifacts/* in practice, but any .html is rare enough to not need a path
#    restriction), images (png/jpg/jpeg/gif/svg), *.pdf.
#  - heavy (`open -R <path>`, Finder-reveal only): installer/archive
#    extensions (dmg/pkg/zip/tar.gz/tar.xz/tgz/exe/msi) OR any light-matched
#    file that turned out to be large (>25MB — an oversized png/pdf should be
#    revealed, not auto-launched into a viewer).
# Anything else (source code, tickets, wiki, po-state, lockfiles, …) → silent.
#
# Referenced-not-written files (PO hands off several existing results at once)
# are OUT of this hook's scope on purpose — that is PO judgment, not a
# mechanical Write-time decision, and stays a `po/habit.md` instruction instead
# (T-409 Deliverables section) using this SAME config gate + light/heavy split.
#
# Post-grill hardening (T-409 후속, 2026-07-24 — QA grill confirmed PostToolUse
# fires on SUBAGENT Write calls too, not just the main agent's):
#  - Path exclude: any file_path with a `.prdt/` path segment (scratch, session
#    state, …) → silent, no matter what extension it has. QA's scratch-harness
#    html and any `.prdt/`-nested deliverable are internal bookkeeping, not a
#    PO-facing result — this is a substring/segment match, independent of
#    $PRDT_HOME's actual location (fact--claude-hooks convention: `.prdt/` is
#    always the marker, wherever it's rooted).
#  - Same-path debounce: a delegated agent (e.g. designer) that rewrites the
#    same artifact N times in one turn should pop the window once, not N times
#    — the value of auto-open is surfacing "a result landed", not narrating
#    every intermediate save. Tracked via an epoch marker file per path under
#    $PRDT_HOME/.auto-open-debounce (content = last-fire epoch, compared
#    instead of relying on mtime so tests can seed exact ages without
#    sleeping). Window is $PRDT_AUTO_OPEN_DEBOUNCE_SECS, else `hook.auto-open-debounce-secs`
#    in hooks.conf (project, then machine — T-1439), default 30s.

# T-746 — the static viewer instead of the raw file:
#  - A PO Write of a document the viewer shows (docs/prd/PRD.md, a top-level
#    docs/wiki/*.md, docs/features/*.md, an .md under docs/artifacts/) opens
#    the project's viewer AT that document: `prdt viewer --no-open <file>`
#    regenerates it (so what opens is current) and prints a link to a small
#    forwarding page (`.prdt/scratch/viewer/at/<id>.html` → viewer.html#<id>),
#    which is what gets opened — through the SAME warm-handler + debounce path
#    as any other light open below. No viewer (no node, no generator, a
#    failed generation) → PRD.md falls back to opening the file itself, the
#    other documents stay silent, as before T-746.
#  - `prdt-auto-open.sh --open <file>` is the hand-off mode `prdt tickets
#    --link` / `prdt viewer` call to open a link they just printed: no stdin
#    event, no Write classification, no debounce (one explicit hand-off, one
#    open) — but the GUI-session, auto-open=off and never-cold-start (T-571)
#    rules below apply exactly as for a Write, so the policy lives here once.
#    The extension allowlist applies too (T-785 F2 fix — it used to open
#    ANY path handed to it, unfiltered): the same light/heavy set as a Write,
#    plus a bare `.md` (a jump page is already `.html`, and a ticket/wiki/
#    feature/artifact file that `viewer_links()` hands off directly — no
#    anchor, or no viewer at all — is a legitimate `--open` target that a
#    Write never classifies on its own).
#  - .html mockups, images, pdf and installers keep opening as the file
#    itself — the viewer only summarizes those.

# T-794 — main-session-only relay for the CLI's OWN hand-offs (`prdt viewer`,
# `prdt tickets --link`, any future `prdt` command that prints a paste-ready
# `[label](file://…)` line). Before this, `viewer_auto_open()` in the CLI shelled
# out to this same script's `--open` mode directly from whatever process ran
# `prdt` — a worker persona running the identical command got the identical
# open, because a plain subprocess has no way to see who invoked it (the
# `agent_type` discriminator above exists only on a Claude Code hook event, not
# on argv/env reaching a Bash-spawned child). The CLI no longer calls `--open`
# at all; the only remaining caller of `--open` is registered on PostToolUse
# with matcher "Bash", where a genuine hook event again carries `agent_type`
# (or not) exactly the way the Write registration above already relies on.
#  - agent_type present → a worker ran it → silent, no matter what it printed.
#  - agent_type absent (main session) → read `tool_input.command`; not a
#    `prdt …` invocation (word-bounded, so `sprdt`/`prdthing` don't match) →
#    silent (this hook only ever relays prdt's own hand-off, never generic
#    Bash output that happens to look like one). A literal `--no-open` token
#    on that SAME command line → silent (the PO's own suppression still
#    works, now read off the command instead of an argparse value the CLI
#    itself no longer acts on).
#  - Otherwise: `tool_response.stdout` is scanned line by line for the exact
#    `[label](file://path)` shape `viewer_links()`/`cmd_viewer` print, and each
#    path found is handed to THIS SAME script's `--open <path>` mode — one
#    recursive invocation per link, so every guard already proven for `--open`
#    (GUI session, auto-open=off, the extension allowlist, T-571's warm-
#    handler check) applies unchanged and only once each, per path.

# T-802 — background, coalesced viewer regeneration on ANY docs/**/*.md write
# (Write/Edit/MultiEdit), from the PO or any worker, opening nothing: the user
# refreshes the viewer by hand ("새로고침은 내손으로 자주하니까 일단 1로만 해줘
# 이번버젼엔" — 2, an always-fresh live view, stays backlog). See the call site
# near the top of the main script body for why this fires ahead of — and
# independent of — the GUI-session / agent_type / auto-open guards below: none
# of those gate "may this hook OPEN something", never "may a doc write refresh
# the file the user reads by hand".

# Resolve the projectRoot the same way `prdt` itself does (find_project_root):
# outermost `.prdt/po-state.json` on the ancestor chain (T-484) — kept in
# lockstep with prdt-session-start.sh's own find_proj / the python twins
# (prdt-post-dispatch.sh, prdt-user-prompt.sh), so the regen lock below and the
# `prdt viewer` call it shells out to agree on the SAME project, never two
# different nested markers each running their own lock.
find_proj() {
  local d hit="" up="" phys=""
  phys="$(cd -P -- "$1" 2>/dev/null && pwd -P)"
  d="${phys:-$1}"
  while [ -n "$d" ] && [ "$d" != "/" ]; do
    [ -f "$d/.prdt/po-state.json" ] && hit="$d"
    # T-1112: a track worktree (tracks/T-NNN, .git is a file) is a project boundary — never walk out of it
    if [ -f "$d/.git" ] && [ "$(basename "$(dirname "$d")")" = "tracks" ]; then
      [[ "${d##*/}" =~ ^T-([BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}$ ]] && { hit=""; break; }   # T-1298: T-NNN or T-<PREFIX>-<n>
    fi
    up="$(dirname "$d")"
    [ "$up" = "$d" ] && break
    d="$up"
  done
  printf '%s' "$hit"
  return 0
}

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

# Schedule a background `prdt viewer --no-open` for the project root holding
# $1 (a just-written docs/**/*.md file). Never blocks the caller: this
# function only launches a detached python3 and returns — a bare `&` would
# leave the job in THIS hook's own process group, which the harness may reap
# along with the hook itself (prdt-session-start.sh's meta-backup tick already
# documents the same finding), so detaching needs `start_new_session=True`,
# which only `subprocess.Popen` gives us, not bash job control. All the
# coalescing (single-flight per root via a non-blocking flock + a dirty flag
# any write landing mid-regen sets, so the in-flight run loops once more
# instead of a second run racing it) happens inside that detached process,
# never here — a burst of writes regenerates once or a few times, never once
# per write.
#
# T-838 — the SAME worker also serves the `prdt` CLI: a CLI subcommand that
# changed a docs/**/*.md file calls this script as `--regen <projectRoot>`
# (see the entry below and `schedule_docs_viewer_regen` in scripts/prdt), so
# there is one single-flight worker, one lock and one dirty flag per project,
# whichever of the two paths asked. Failure stamp (T-831 QA finding: a failing
# regen was retried by every call): the worker touches `.regen-failed` when the
# generator exits non-zero and removes it on success; while that stamp is
# younger than $PRDT_VIEWER_REGEN_BACKOFF_SECS (else hook.viewer-regen-backoff-secs in hooks.conf,
# T-1439; default 60) a worker that wins
# the lock runs nothing, so a burst of writes against a broken generator costs
# one attempt per window, not one per write. The check sits AFTER the lock, so
# a worker spawned before the previous run failed still sees its stamp.
schedule_viewer_regen() {
  local fpath="$1" root
  root="$(find_proj "$(dirname -- "$fpath")" 2>/dev/null)"
  [ -n "$root" ] || return 0
  schedule_viewer_regen_root "$root"
}

schedule_viewer_regen_root() {
  local root="$1" prdt_cli
  [ -n "$root" ] || return 0
  prdt_cli="${PRDT_BIN:-${PRDT_HOME:-$HOME/.prdt}/bin/prdt}"
  [ -x "$prdt_cli" ] || prdt_cli="$(command -v prdt 2>/dev/null)"
  [ -n "$prdt_cli" ] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  # T-906: the symlink-safe directory walk + writers live in ONE module,
  # prdt_safe_fs.py — beside statusline-prdt.sh in an installed mirror
  # ($PRDT_HOME/bin, one level up from hooks/) and one level up from hooks/
  # in a source checkout. Absent → the worker skips its regen, silently, the
  # same as a refused link (never an unsafe fallback walk).
  local hook_dir safe_dir="" d
  hook_dir="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" 2>/dev/null && pwd -P)"
  for d in "$hook_dir/../bin" "$hook_dir/.."; do
    [ -f "$d/prdt_safe_fs.py" ] && { safe_dir="$(cd -P -- "$d" 2>/dev/null && pwd -P)"; break; }
  done
  python3 -I - "$root" "$prdt_cli" "$safe_dir" >/dev/null 2>&1 <<'PY'
import subprocess, sys

root, cli, safe_dir = sys.argv[1], sys.argv[2], sys.argv[3]

# The actual single-flight worker: spawned as its OWN detached process (below)
# so this outer script — the one the hook waits on — never itself blocks on a
# regen, however long one takes.
WORKER = r'''
import fcntl, os, stat, subprocess, sys, time
root, cli, safe_dir = sys.argv[1], sys.argv[2], sys.argv[3]
# T-842: `.prdt/scratch/viewer/` is inside a repository someone else may have
# committed, symlinks included. T-906: every step below goes through a
# descriptor of the viewer directory opened by the shared prdt_safe_fs module
# component by component with O_NOFOLLOW (a symlinked `.prdt`, `scratch` or
# `viewer` is refused, never followed, never replaced), and every state file is
# stat'ed, opened and unlinked relative to it, link-refusing. Any link among
# them (or the module itself missing) → this regen is skipped, silently: the
# caller never waits on this process anyway.
try:
    sys.path.append(safe_dir)
    import prdt_safe_fs as sfs
    vfd = sfs.open_dir(root, (".prdt", "scratch", "viewer"), create=True)
except (ImportError, OSError):
    sys.exit(0)
DIRTY, LOCK, FAILED = ".regen-dirty", ".regen-lock", ".regen-failed"

def lst(name):
    return sfs.lstat(vfd, name)

for name in (DIRTY, LOCK, FAILED):
    st = lst(name)
    # st_nlink > 1: a hard link planted at a state file is a regular file whose
    # inode is shared with a file elsewhere — a write would go through it.
    if not sfs.is_plain_file(st):
        sys.exit(0)

def write_flag(name, text):
    try:
        sfs.write_inplace(vfd, name, text)
    except OSError:
        return

def unlink(name):
    try:
        os.unlink(name, dir_fd=vfd)
    except OSError:
        pass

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

try:
    backoff = float(hook_setting("hook.viewer-regen-backoff-secs", root)[0])   # T-1439
except ValueError:
    backoff = 60.0
write_flag(DIRTY, "1")
try:
    fd = sfs.open_lock(vfd, LOCK)
except OSError:
    sys.exit(0)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    os.close(fd)
    sys.exit(0)  # a regen is already in flight for this root; the dirty write
                 # above is what makes IT loop again, not a second run of ours
try:
    st = lst(FAILED)
    recent_failure = st is not None and time.time() - st.st_mtime < backoff
    while not recent_failure:
        unlink(DIRTY)
        try:
            rc = subprocess.run([cli, "viewer", "--no-open"], cwd=root,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL).returncode
        except OSError:
            rc = 127
        if rc != 0:
            # Stamp and stop: the dirty flag stays for the next attempt after
            # the backoff window, never a tight retry loop here.
            write_flag(FAILED, str(int(time.time())))
            break
        unlink(FAILED)
        if lst(DIRTY) is None:
            break
finally:
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass
    os.close(fd)
    os.close(vfd)
'''

subprocess.Popen([sys.executable, "-I", "-c", WORKER, root, cli, safe_dir],
                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                  start_new_session=True)
PY
}

set +e

# T-838: `--regen <projectRoot>` — the `prdt` CLI's own entry after one of
# its subcommands changed a docs/**/*.md file. Schedules the same detached,
# coalesced regen as a Write/Edit below and nothing else: no stdin, no event,
# never an open. The root is re-resolved with find_proj (outermost marker), so
# the lock is the one a Write/Edit of that project takes.
if [ "${1:-}" = "--regen" ]; then
  [ -n "${2:-}" ] && [ -d "$2" ] && schedule_viewer_regen_root "$(find_proj "$2" 2>/dev/null)"
  exit 0
fi

# T-1219: the printed `[label](file://<target>)` carries a percent-encoded path
# (space · Hangul · `)` never raw); readers decode it back before any `-f` test
# or `open`. Backslashes are escaped first so `%b` only ever expands our `\xHH`.
url_decode() {
  local s="${1//\\/\\\\}"
  s="${s//%/\\x}"
  printf '%b' "$s"
}

OPEN_MODE=""
if [ "${1:-}" = "--open" ]; then
  OPEN_MODE="yes"
  [ -n "${2:-}" ] && [ -f "$2" ] || exit 0
fi

if [ -n "$OPEN_MODE" ]; then
  EVENT_JSON='{"tool_name":"Write"}'
else
  EVENT_JSON="$(cat 2>/dev/null || true)"
fi
[ -z "$EVENT_JSON" ] && { printf '{}'; exit 0; }

command -v jq >/dev/null 2>&1 || { printf '{}'; exit 0; }

TOOL_NAME="$(printf '%s' "$EVENT_JSON" | jq -r '.tool_name // ""' 2>/dev/null)"

# T-802: background regen fires for a real Write/Edit/MultiEdit of a
# docs/**/*.md file only — never for the synthetic `--open` hand-off event
# (OPEN_MODE), which opens an already-generated link and writes nothing.
if [ -z "$OPEN_MODE" ]; then
  case "$TOOL_NAME" in
    Write|Edit|MultiEdit)
      REGEN_FILE="$(printf '%s' "$EVENT_JSON" | jq -r '.tool_input.file_path // ""' 2>/dev/null)"
      case "$REGEN_FILE" in
        */docs/*.md|docs/*.md) schedule_viewer_regen "$REGEN_FILE" ;;
      esac
      ;;
  esac
fi

# T-995: a ticket (or any docs/**/*.md) written from a shell — python/sed/tee/
# mv inside a Bash call — never passes through Write/Edit, so the case above
# never saw it and the viewer kept serving the old corpus. Trigger: a completed
# Bash call (PO or worker) whose command names `docs/` schedules the same
# coalesced regen when the project's viewer.html exists and some docs/**/*.md
# is newer than it — a read-only `cat docs/...` finds nothing newer and costs
# one `find`. Coalescing, lock and failure backoff are the worker's, unchanged.
if [ -z "$OPEN_MODE" ] && [ "$TOOL_NAME" = "Bash" ]; then
  case "$EVENT_JSON" in
    *docs/*)
      BASH_CWD="$(printf '%s' "$EVENT_JSON" | jq -r '.cwd // ""' 2>/dev/null)"
      if [ -n "$BASH_CWD" ] && [ -d "$BASH_CWD" ]; then
        BASH_ROOT="$(find_proj "$BASH_CWD" 2>/dev/null)"
        BASH_VIEWER="$BASH_ROOT/.prdt/scratch/viewer/viewer.html"
        if [ -n "$BASH_ROOT" ] && [ -f "$BASH_VIEWER" ] && [ -d "$BASH_ROOT/docs" ] \
          && [ -n "$(find "$BASH_ROOT/docs" -name '*.md' -newer "$BASH_VIEWER" -print -quit 2>/dev/null)" ]; then
          schedule_viewer_regen_root "$BASH_ROOT"
        fi
      fi
      ;;
  esac
fi

# GUI po-runner spawns set this (T-409) — CLI-only feature, GUI already surfaces
# artifacts in-app; skips only the OPENING pipeline below — T-802's regen just
# above already ran regardless of this flag (regenerating is not opening a
# window, and the GUI needs the static viewer current too).
[ -n "${PRDT_GUI_SESSION:-}" ] && { printf '{}'; exit 0; }

# T-794 relay (see header): a real Bash PostToolUse event, never the synthetic
# one `--open` builds above (OPEN_MODE is unset here on purpose — an `--open`
# call is never itself re-relayed).
if [ -z "$OPEN_MODE" ] && [ "$TOOL_NAME" = "Bash" ]; then
  HAS_AGENT_TYPE="$(printf '%s' "$EVENT_JSON" | jq -r 'has("agent_type")' 2>/dev/null)"
  JQ_AGENT_STATUS=$?
  if [ "$JQ_AGENT_STATUS" -eq 0 ] && [ "$HAS_AGENT_TYPE" = "false" ]; then
    COMMAND="$(printf '%s' "$EVENT_JSON" | jq -r '.tool_input.command // ""' 2>/dev/null)"
    if printf '%s' "$COMMAND" | grep -Eq '(^|[/[:space:];&|(])prdt([[:space:]]|$)' \
      && ! printf '%s' "$COMMAND" | grep -Eq '(^|[[:space:]])--no-open([[:space:]]|$)'; then
      STDOUT="$(printf '%s' "$EVENT_JSON" | jq -r '.tool_response.stdout // ""' 2>/dev/null)"
      printf '%s\n' "$STDOUT" | while IFS= read -r LINE; do
        FP="$(printf '%s' "$LINE" | sed -n 's/^\[[^]]*\](file:\/\/\(.*\))$/\1/p')"
        [ -n "$FP" ] && bash "$0" --open "$(url_decode "$FP")"
      done
    fi
  fi
  printf '{}'
  exit 0
fi

[ "$TOOL_NAME" = "Write" ] || { printf '{}'; exit 0; }

if [ -n "$OPEN_MODE" ]; then
  FILE_PATH="$2"
else
  FILE_PATH="$(printf '%s' "$EVENT_JSON" | jq -r '.tool_input.file_path // ""' 2>/dev/null)"
fi
[ -n "$FILE_PATH" ] && [ -f "$FILE_PATH" ] || { printf '{}'; exit 0; }

if [ -z "$OPEN_MODE" ]; then

# T-559: subagent Write → silent no-op. `agent_type` is a top-level payload
# member on subagent Writes only (see header) — jq's addressing is itself the
# anti-spoofing guard, and a jq failure here is folded into the same "present"
# branch (fails toward skip, not open; see header for why that direction).
HAS_AGENT_TYPE="$(printf '%s' "$EVENT_JSON" | jq -r 'has("agent_type")' 2>/dev/null)"
JQ_AGENT_STATUS=$?
[ "$JQ_AGENT_STATUS" -eq 0 ] && [ "$HAS_AGENT_TYPE" = "false" ] || { printf '{}'; exit 0; }

# .prdt/ 하위(scratch, session state, …) is internal bookkeeping, never a
# PO-facing deliverable, regardless of extension — exclude before anything else.
case "$FILE_PATH" in
  */.prdt/*|.prdt/*) printf '{}'; exit 0 ;;
esac
fi

PRDT_HOME="${PRDT_HOME:-$HOME/.prdt}"
MODE="$(cat "$PRDT_HOME/auto-open" 2>/dev/null | tr -d '[:space:]')"
[ "$MODE" = "off" ] && { printf '{}'; exit 0; }

command -v open >/dev/null 2>&1 || { printf '{}'; exit 0; }

# Same-path debounce: a rewritten-in-place deliverable (designer iterating on
# an artifact, a subagent re-saving) should surface once, not on every Write.
# Keyed on the raw file_path string (not a resolved realpath — cheap, and two
# different paths that merely resolve to the same inode is a rare enough edge
# to not be worth a stat/readlink chain here). T-789: checked HERE, before the
# viewer-routed `prdt viewer --no-open` call (~1.2s per Write) and the handler
# lookup — a debounced Write exits before paying for either. The marker is
# still stamped only once an open is actually decided, below.
DEBOUNCE_DIR="$PRDT_HOME/.auto-open-debounce"
KEY="$(printf '%s' "$FILE_PATH" | cksum 2>/dev/null | tr -s ' ' '-')"
[ -n "$OPEN_MODE" ] && KEY=""
NOW="$(date +%s 2>/dev/null)"
if [ -n "$KEY" ] && [ -f "$DEBOUNCE_DIR/$KEY" ] && [ -n "$NOW" ]; then
  LAST="$(cat "$DEBOUNCE_DIR/$KEY" 2>/dev/null | tr -d '[:space:]')"
  if [ -n "$LAST" ] && [ "$LAST" -eq "$LAST" ] 2>/dev/null; then
    AGE=$((NOW - LAST))
    # T-1439: the window (env > project hooks.conf > machine > 30 s), read only when a record exists;
    # the project = the one holding the written file
    hook_setting hook.auto-open-debounce-secs PRDT_AUTO_OPEN_DEBOUNCE_SECS - 30 "$(find_proj "${FILE_PATH%/*}" 2>/dev/null)"
    if [ "$AGE" -lt "$HOOK_VAL" ] 2>/dev/null; then
      printf '{}'
      exit 0
    fi
  fi
fi

BASENAME="$(basename -- "$FILE_PATH")"
LOWER="$(printf '%s' "$BASENAME" | tr '[:upper:]' '[:lower:]')"

# The file actually handed to `open` — the written file itself, except for a
# viewer-routed document (T-746), where it is the forwarding page. Debounce
# stays keyed on the WRITTEN path either way.
OPEN_PATH="$FILE_PATH"

ACTION=""
VIEWER_DOC=""
if [ -z "$OPEN_MODE" ]; then
  case "$FILE_PATH" in
    */docs/prd/PRD.md|*/docs/features/*.md|*/docs/artifacts/*.md) VIEWER_DOC="yes" ;;
    */docs/wiki/*/*) ;;
    */docs/wiki/*.md) VIEWER_DOC="yes" ;;
    # T-1104: product-first layout — `docs/<product>/{prd,artifacts,features,wiki}`
    # and the shared `docs/_shared/{prd,features,wiki}` (same document set).
    */docs/*/wiki/*/*) ;;
    */docs/*/prd/PRD.md|*/docs/*/features/*.md|*/docs/*/artifacts/*.md|*/docs/*/wiki/*.md) VIEWER_DOC="yes" ;;
  esac
fi
if [ -n "$VIEWER_DOC" ]; then
  PRDT_CLI="${PRDT_BIN:-$PRDT_HOME/bin/prdt}"
  [ -x "$PRDT_CLI" ] || PRDT_CLI="$(command -v prdt 2>/dev/null)"
  if [ -n "$PRDT_CLI" ]; then
    LINK="$(cd "$(dirname -- "$FILE_PATH")" 2>/dev/null && "$PRDT_CLI" viewer --no-open "$FILE_PATH" 2>/dev/null | head -1)"
    JUMP="$(url_decode "$(printf '%s' "$LINK" | sed -n 's/^\[[^]]*\](file:\/\/\(.*\))$/\1/p')")"
    case "$JUMP" in
      */.prdt/scratch/viewer/at/*.html) [ -f "$JUMP" ] && { OPEN_PATH="$JUMP"; ACTION="open"; } ;;
    esac
  fi
fi

if [ -z "$ACTION" ]; then
# T-785 F2: `--open` (the hand-off mode `prdt viewer` / `prdt tickets --link`
# call to open a link they just printed, see header) used to skip this
# allowlist entirely and open ANY path handed to it. It must clear the SAME
# gate as a Write-classified open — the allowlist below plus a bare `.md`
# (the ticket/wiki/feature/artifact file `viewer_links()` hands off directly
# when the viewer has no anchor for it, or when no viewer exists at all;
# `prd.md` and a viewer jump page under .prdt/scratch/viewer/at/*.html are
# already `.md`/`.html` respectively, so they need no separate case here).
case "$LOWER" in
  prd.md) ACTION="open" ;;
  *.md) [ -n "$OPEN_MODE" ] && ACTION="open" ;;
  *.html|*.htm|*.png|*.jpg|*.jpeg|*.gif|*.svg|*.pdf) ACTION="open" ;;
  *.dmg|*.pkg|*.zip|*.tar.gz|*.tar.xz|*.tgz|*.exe|*.msi) ACTION="reveal" ;;
  *) ACTION="" ;;
esac
fi

[ -n "$ACTION" ] || { printf '{}'; exit 0; }

# Oversized light file → reveal instead of launching a viewer app on it.
if [ "$ACTION" = "open" ]; then
  SIZE="$(wc -c < "$OPEN_PATH" 2>/dev/null | tr -d '[:space:]')"
  if [ -n "$SIZE" ] && [ "$SIZE" -gt 26214400 ] 2>/dev/null; then
    ACTION="reveal"
  fi
fi

# T-571 (2026-09-04): never COLD-START an application from this hook — that is
# the keychain dialog's actual cause (see header). A light `open` is allowed
# only when the app that would handle the file is ALREADY running, so the open
# lands in a live process instead of spawning one. Otherwise it degrades to the
# reveal we already have: Finder is a permanently-running system app, so
# `open -R` starts nothing, and the PO still sees the deliverable land — the
# surface is kept, only the launch is dropped.
#
# Handler resolution, deliberately conservative:
#  - UTI from `mdls -raw -name kMDItemContentType` (works on any real file,
#    Spotlight-indexed or not — probed on /tmp and /var/folders alike).
#  - Bundle id from the user's LaunchServices overrides
#    (~/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.
#    secure.plist), read through plutil → jq.
#  - A UTI with NO override falls back to the SYSTEM default, which cannot be
#    read without launching something. That is left UNRESOLVED on purpose and
#    treated as "possibly cold" → reveal. Same direction as every other guard
#    in this hook (T-559): uncertainty fails toward not opening.
# Bundle ids are compared case-INSENSITIVELY: observed on this machine, the
# handler plist stores `com.google.chrome` while the running process registers
# as `com.google.Chrome`, and a literal compare would call a live Chrome cold.
if [ "$ACTION" = "open" ]; then
  UTI=""
  command -v mdls >/dev/null 2>&1 && \
    UTI="$(mdls -raw -name kMDItemContentType "$OPEN_PATH" 2>/dev/null)"

  HANDLER_BUNDLE=""
  LS_PLIST="$HOME/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist"
  case "$UTI" in
    ''|'(null)') ;;
    *)
      if command -v plutil >/dev/null 2>&1 && [ -f "$LS_PLIST" ]; then
        HANDLER_BUNDLE="$(plutil -convert json -o - "$LS_PLIST" 2>/dev/null \
          | jq -r --arg uti "$UTI" '
              [ .LSHandlers[]?
                | select((.LSHandlerContentType // "") == $uti)
                | (.LSHandlerRoleAll // .LSHandlerRoleViewer // empty) ]
              | first // ""' 2>/dev/null)"
      fi
      ;;
  esac

  HANDLER_WARM="no"
  if [ -n "$HANDLER_BUNDLE" ] && command -v lsappinfo >/dev/null 2>&1; then
    WANT_BUNDLE="$(printf '%s' "$HANDLER_BUNDLE" | tr '[:upper:]' '[:lower:]')"
    if lsappinfo list 2>/dev/null \
      | grep -o 'bundleID="[^"]*"' \
      | sed -e 's/^bundleID="//' -e 's/"$//' \
      | tr '[:upper:]' '[:lower:]' \
      | grep -qxF "$WANT_BUNDLE"; then
      HANDLER_WARM="yes"
    fi
  fi

  [ "$HANDLER_WARM" = "yes" ] || ACTION="reveal"
fi

# Stamp the debounce marker (checked above) now that an open is decided.
if [ -n "$KEY" ] && [ -n "$NOW" ]; then
  mkdir -p "$DEBOUNCE_DIR" 2>/dev/null
  printf '%s' "$NOW" > "$DEBOUNCE_DIR/$KEY" 2>/dev/null
fi

if [ "$ACTION" = "reveal" ]; then
  open -R "$OPEN_PATH" >/dev/null 2>&1
else
  open "$OPEN_PATH" >/dev/null 2>&1
fi

printf '{}'
exit 0
