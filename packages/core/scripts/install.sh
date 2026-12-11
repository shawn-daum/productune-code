#!/usr/bin/env bash
# prdt v1 install — mirror discipline to ~/.prdt (1-way), register agents + the hook
# roster. The roster COUNT is never written down here: it is derived from
# scripts/hook-manifest.json (§0 `HOOK_COUNT`), because a literal in this header and a
# literal in §4's progress line both went stale the moment T-490 added the 11th hook —
# a wrong count in a user-visible line during a load-bearing operation is the defect.
# (Canonical name since T-293: was prdt-install.sh during pdt-* coexistence;
#  a thin prdt-install.sh forwarder remains for older installed `prdt update` copies.)
# Statusline (T-330): default-on when nothing is registered yet (fresh install, or
# after legacy-statusline cleanup) — a fresh install without --statusline used to
# leave the user with no statusline at all. Any EXISTING statusLine (ours or a
# custom one) is left untouched to avoid clobbering it; pass --statusline to force
# re-registration, or --no-statusline to opt out on a fresh install.
#
# Usage: install.sh [--statusline|--no-statusline] [--allow-uncommitted]
#
# T-608: the installed copy says which commit it came from. §7 records
# $PRDT_HOME/install-origin (commit · tag · ahead · dirty · changed files) and `prdt doctor`
# reads it. An install from a tree with uncommitted changes is REFUSED before anything is
# written — it would put unverified code on every project of this machine — unless
# `--allow-uncommitted` (or PRDT_INSTALL_ALLOW_UNCOMMITTED=1) says it is meant; the
# record then says `dirty=true` and doctor warns for as long as that copy stays installed.
# A worker persona never runs this script (prdt-worktree-guard.sh denies it).
#
# This script INSTALLS. It has no dry-run, plan or measure mode, and it writes
# three places OUTSIDE $PRDT_HOME: $CLAUDE_DIR/agents, $CLAUDE_DIR/settings.json and
# $HOME/.local/bin/prdt (§3/§4/§5). T-640, OBSERVED BY RUNNING: an argument this
# script did not know (`--plan po`) used to be ignored, so `PRDT_HOME=<scratch>
# install.sh --plan po` — run to MEASURE injected bytes — mirrored into the scratch
# dir and registered that scratch roster into the user's real settings.json, twice
# (112 entries; every hook fired three times; `prdt` died when the scratch dir was
# deleted). Now: an unknown argument aborts before anything is written, the
# out-of-PRDT_HOME targets are printed before the first write, and every path is
# resolved physically before it is compared or written — a Claude config only takes the
# roster of its OWN home's mirror ($PRDT_HOME = <home>/.prdt), any other pairing is
# refused whatever spelling it arrives in (§0b). The measurement path
# is the hook, read-only: `PRDT_HOME=<scratch copy> bash scripts/hooks/prdt-session-start.sh --plan <persona> </dev/null`.
set -euo pipefail

STATUSLINE_MODE="auto"
ALLOW_UNCOMMITTED=false
[ "${PRDT_INSTALL_ALLOW_UNCOMMITTED:-}" != 1 ] || ALLOW_UNCOMMITTED=true
for arg in "$@"; do
  case "$arg" in
    --statusline) STATUSLINE_MODE="on" ;;
    --no-statusline) STATUSLINE_MODE="off" ;;
    --allow-uncommitted) ALLOW_UNCOMMITTED=true ;;
    --plan|--plan=*)
      printf 'prdt-install: `--plan` is not an install.sh flag — install.sh only installs (hooks into settings.json, agents, PATH symlink). To measure injected bytes, read-only: PRDT_HOME=<scratch copy of discipline/ + doctrine.md> bash scripts/hooks/prdt-session-start.sh --plan <persona> </dev/null — nothing installed\n' >&2
      exit 1 ;;
    *)
      printf 'prdt-install: unknown argument %s — usage: install.sh [--statusline|--no-statusline] [--allow-uncommitted]; every run installs, so an argument it does not know is refused rather than ignored — nothing installed\n' "$arg" >&2
      exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"   # packages/core
PRDT_HOME="${PRDT_HOME:-$HOME/.prdt}"
CLAUDE_DIR="${CLAUDE_DIR:-$HOME/.claude}"
LOCAL_BIN="$HOME/.local/bin"
say() { printf '%s\n' "$*"; }
# T-485: every abort goes through die() — non-zero exit + the NAME of what is wrong
# on stderr. A failed run is distinguishable from a clean one by exit code alone.
die() { printf 'prdt-install: %s\n' "$*" >&2; exit 1; }

# T-1650: every file this script puts into an installed tree goes through
# install_files / sync_tree — copy to a temp file in the SAME directory, set its
# mode, rename over the target. OBSERVED (PO, 2026-11-25): a plain `cp src dst`
# truncates and rewrites the live inode, and another session's statusline went
# blank when it ran bin/statusline-prdt.sh mid-install (bash also reads a script
# incrementally, so a run already in progress could read new bytes). A rename swaps
# the directory entry in one step: a reader opens the old file or the new one,
# never a partial one, and a run in progress keeps reading the old inode.
# What the old `cp` did and this keeps (T-1650 grill, QA d-v117-t1650-qa1):
#   - install_files: a target that is a symlink to a FILE (or a dangling one) is
#     written through — the temp goes beside the resolved real file and is renamed
#     over it, so the link stays and its target gets the new bytes. A symlink to a
#     directory is replaced (unchanged). sync_tree never writes through: the old
#     `rm -rf discipline; cp -R` replaced every link inside it with a real file.
#   - mode = the source's permission bits masked by the current umask (what `cp`
#     gives a new file), never a fixed 0644/0755.
# A leftover `.<name>.prdt-new.<random>` temp from a killed run is swept from every
# directory a call writes into, before that call writes. One python3 process per
# call, not four forks per file: the per-file bash version measured 21-24 s against
# 3 s for the old `cp` install.
#   install_files <src> <dst> [<src> <dst> ...]
#   sync_tree <src dir> <dst dir> — mirror without a moment where a file present in
#     both is missing (the old `rm -rf dst; cp -R src dst` had one): dirs, then every
#     file, then remove what the source no longer has (a leftover temp included).
_atomic_install() {
  python3 -I - "$@" <<'PYEOF' || die "atomic install ($1) failed — see the line above"
import os, re, shutil, stat, sys, tempfile

UMASK = os.umask(0)
os.umask(UMASK)
LEFTOVER = re.compile(r"^\..+\.prdt-new\.[A-Za-z0-9_]+$")
swept = set()

def sweep(d):
    if d in swept:
        return
    swept.add(d)
    for name in os.listdir(d):
        p = os.path.join(d, name)
        if LEFTOVER.match(name) and (os.path.islink(p) or os.path.isfile(p)):
            os.unlink(p)

def real_target(dst, follow):
    # a link to a file, or a dangling one, is written through; a link to a dir is replaced
    if follow and os.path.islink(dst):
        real = os.path.realpath(dst)
        if not os.path.isdir(real) and os.path.isdir(os.path.dirname(real)):
            return real
    return dst

def put(src, dst, follow):
    dst = real_target(dst, follow)
    if os.path.isdir(dst) and not os.path.islink(dst):
        sys.exit(f"prdt-install: cannot install {src}: {dst} is a directory")
    d = os.path.dirname(dst) or "."
    sweep(d)
    fd, tmp = tempfile.mkstemp(prefix="." + os.path.basename(dst) + ".prdt-new.", dir=d)
    try:
        with os.fdopen(fd, "wb") as out, open(src, "rb") as inp:
            shutil.copyfileobj(inp, out)
        os.chmod(tmp, stat.S_IMODE(os.stat(src).st_mode) & 0o777 & ~UMASK)
        os.replace(tmp, dst)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise

def clear_nondir(p):
    if os.path.islink(p) or (os.path.lexists(p) and not os.path.isdir(p)):
        os.unlink(p)

mode, args = sys.argv[1], sys.argv[2:]
if mode == "files":
    for i in range(0, len(args), 2):
        put(args[i], args[i + 1], True)
elif mode == "sync":
    src, dst = args
    clear_nondir(dst)
    os.makedirs(dst, exist_ok=True)
    keep = set()
    for d, dirs, files in os.walk(src):
        rel = os.path.normpath(os.path.relpath(d, src))
        keep.add(rel)
        target = os.path.join(dst, rel)
        clear_nondir(target)
        os.makedirs(target, exist_ok=True)
        for f in files:
            r = os.path.normpath(os.path.join(rel, f))
            keep.add(r)
            t = os.path.join(dst, r)
            if os.path.isdir(t) and not os.path.islink(t):
                shutil.rmtree(t)
            put(os.path.join(src, r), t, False)
    for d, dirs, files in os.walk(dst, topdown=False):
        rel = os.path.relpath(d, dst)
        for name in files + dirs:
            r = os.path.normpath(os.path.join(rel, name))
            if r in keep:
                continue
            p = os.path.join(dst, r)
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p)
            else:
                os.unlink(p)
else:
    sys.exit(f"prdt-install: unknown atomic install mode {mode}")
PYEOF
}
install_files() { _atomic_install files "$@"; }
sync_tree() { _atomic_install sync "$1" "$2"; }
# Physical path resolution — symlinks, `..`, `//`, a trailing `/`, a relative path,
# and components that do not exist yet (a fresh $PRDT_HOME never does). Same physical
# resolution `cd -P … && pwd -P` does in find_proj, minus the must-already-exist
# restriction; python3 is a hard dependency of this script (checked below), so this is
# one line instead of a deepest-existing-ancestor walk in bash.
resolve_path() {
  python3 -I - "$1" <<'PYEOF'
import os, sys
print(os.path.realpath(sys.argv[1]))
PYEOF
}
TMP=""
BUILD_LOCK=""  # §1b's mkdir-mutex around the bridge build
BUILD_PID=""   # the npm child §1b started, while it's still running
BUILD_LOG=""   # its captured output, until printed on failure
cleanup() {
  [ -z "${TMP:-}" ] || rm -f "$TMP"
  [ -z "${BUILD_LOG:-}" ] || rm -f "$BUILD_LOG"
  if [ -n "${BUILD_LOCK:-}" ]; then
    # T-732: a `die` mid-build, or the script's own signaled exit (SIGTERM),
    # used to release the lock here unconditionally — but the npm child §1b
    # backgrounded is a SEPARATE process; killing/exiting THIS script does
    # not touch it, so it keeps building after the lock is gone, and a
    # second install racing in right after would start a CONCURRENT build
    # against the same dist/. Release the lock only once nothing is still
    # building under it: if the recorded child is still alive, leave the
    # lock (and its pid file) standing so another install reads it as
    # busy — never abandoned — until that child actually exits.
    if [ -n "${BUILD_PID:-}" ] && kill -0 "$BUILD_PID" 2>/dev/null; then
      :
    else
      rm -rf "$BUILD_LOCK" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT

command -v jq >/dev/null 2>&1 || die "jq is required"
command -v python3 >/dev/null 2>&1 || die "python3 is required"

# 0. Preflight the hook roster manifest — BEFORE anything is mirrored or written.
#    scripts/hook-manifest.json is the SoT §1 (mirror copy) and §4 (settings.json
#    registration) both derive from. It used to be read only inside §4's
#    `jq … > "$TMP" && mv "$TMP" "$SETTINGS"`: `set -e` does NOT abort on a
#    non-terminal failure in an `&&` list (bash 3.2.57 measured), so a missing or
#    corrupt manifest made jq fail, the mv never ran, and the installer still
#    printed "done" and exited 0 having registered ZERO hooks — the entire
#    discipline injection silently gone on a teammate's machine. (T-485/S5)
#    Validating up front also covers a bad $ROOT: the manifest path is under it.
MANIFEST="$ROOT/scripts/hook-manifest.json"
[ -f "$MANIFEST" ] || die "hook roster manifest not found: $MANIFEST — nothing installed"
jq -e 'type == "object"' "$MANIFEST" >/dev/null 2>&1 \
  || die "hook roster manifest is not valid JSON: $MANIFEST — nothing installed"
jq -e '(.basenames | type) == "array" and (.basenames | length) > 0' "$MANIFEST" >/dev/null 2>&1 \
  || die "hook roster manifest has no non-empty \`basenames\` array: $MANIFEST — nothing installed"
jq -e '(.registrations | type) == "array" and (.registrations | length) > 0' "$MANIFEST" >/dev/null 2>&1 \
  || die "hook roster manifest has no non-empty \`registrations\` array: $MANIFEST — nothing installed"
jq -e 'all(.registrations[];
         (.event | type) == "string" and (.hooks | type) == "array" and (.hooks | length) > 0)' \
   "$MANIFEST" >/dev/null 2>&1 \
  || die "hook roster manifest has a registration without a string \`event\` or a non-empty \`hooks\` array: $MANIFEST — nothing installed"

UNKNOWN_HOOKS="$(jq -r '((.registrations | map(.hooks[])) - .basenames) | unique | join(", ")' "$MANIFEST")"
[ -z "$UNKNOWN_HOOKS" ] \
  || die "hook roster manifest registers hooks absent from \`basenames\`: $UNKNOWN_HOOKS — nothing installed"

# The roster drives §1's copy loop too, so the hand-written cp list can no longer
# drift from the manifest (that drift is how a registration ends up pointing at a
# script the installer never copied).
HOOK_BASENAMES="$(jq -r '.basenames[]' "$MANIFEST")"
# Roster size for the §4 progress line — derived, never typed. The manifest is the one
# roster SoT both this script and the GUI reduce over, so the count the user reads comes
# from the same place the registration does.
HOOK_COUNT="$(jq -r '.basenames | length' "$MANIFEST")"
MISSING_HOOKS=""
while IFS= read -r b; do
  [ -n "$b" ] || continue
  [ -f "$ROOT/scripts/hooks/$b" ] || MISSING_HOOKS="$MISSING_HOOKS $b"
done <<EOF
$HOOK_BASENAMES
EOF
[ -z "$MISSING_HOOKS" ] \
  || die "hook scripts named by the manifest are missing from $ROOT/scripts/hooks:$MISSING_HOOKS — nothing installed"

# 0b. Resolve the paths this run keys on, refuse the pairing that is the incident, and
#     say where it writes OUTSIDE $PRDT_HOME — all before the first write (T-640).
#
#     The first cut of this guard compared SPELLINGS: `[ "$PRDT_HOME" = "$HOME/.prdt" ]`
#     and `[ "$CLAUDE_DIR" = "$HOME/.claude" ]`. OBSERVED BY RUNNING (QA, fixture homes):
#     five spellings of one directory walked straight through it — a trailing slash, a
#     `/.` suffix, a symlink, a relative path with the cwd at $HOME, and $HOME moved
#     elsewhere with CLAUDE_DIR named explicitly — each appending a second full roster to
#     the fixture user's settings.json; and four spellings of the DEFAULT tree
#     ($HOME/.prdt/, $HOME//.prdt, a symlink alias, $HOME with a trailing slash) were
#     refused with "PRDT_HOME=/x/.prdt/ is not /x/.prdt", telling a user their path is not
#     itself. One defect, two faces. So:
#       1) every path is resolved physically and the RESOLVED value is what the rest of
#          this script mirrors, registers and symlinks. Two spellings of one tree are now
#          one install: a second run spelled differently UPDATES the roster instead of
#          appending a duplicate (the §4 idempotency check matches on the command prefix,
#          so `$HOME/.prdt//hooks/` would have read as a foreign roster and doubled it —
#          the exact state the PO repaired by hand);
#       2) the guard keys on the PAIRING — which home's Claude config this mirror would be
#          registered into — not on the caller's spelling of $HOME. A Claude config belongs
#          to the home it sits in, and only that home's mirror ($PRDT_HOME = <home>/.prdt)
#          may register a hook roster into it. Everything else is the incident: a session
#          loading <home>/.claude would run hooks out of a tree that is not its own, and
#          when that tree is deleted it runs files that do not exist.
#     Arm 2 catches a $HOME moved off the config being written (arm 1 cannot see it);
#     arm 1 catches a config dir whose resolved name is not `.claude` (a ~/.claude symlinked
#     into a dotfiles repo) but which is still what this $HOME's sessions load.
#     The PATH symlink is the third out-of-home write: only a mirror that IS this HOME's
#     default mirror takes over the PATH command (§5).
PRDT_HOME_GIVEN="$PRDT_HOME"
CLAUDE_DIR_GIVEN="$CLAUDE_DIR"
PRDT_HOME="$(resolve_path "$PRDT_HOME")"
CLAUDE_DIR="$(resolve_path "$CLAUDE_DIR")"
LOCAL_BIN="$(resolve_path "$LOCAL_BIN")"
HOME_PRDT="$(resolve_path "$HOME/.prdt")"       # this $HOME's own mirror
HOME_CLAUDE="$(resolve_path "$HOME/.claude")"   # the config this $HOME's sessions load
CLAUDE_OWNER="$(dirname "$CLAUDE_DIR")"         # the home CLAUDE_DIR belongs to
OWNER_PRDT="$(resolve_path "$CLAUDE_OWNER/.prdt")"

REFUSAL=""
if [ "$(basename "$CLAUDE_DIR")" = ".claude" ] && [ "$PRDT_HOME" != "$OWNER_PRDT" ]; then
  REFUSAL="$CLAUDE_DIR is the Claude config of the home $CLAUDE_OWNER, whose mirror is $OWNER_PRDT"
elif [ "$CLAUDE_DIR" = "$HOME_CLAUDE" ] && [ "$PRDT_HOME" != "$HOME_PRDT" ]; then
  REFUSAL="$CLAUDE_DIR is the config the sessions of \$HOME=$HOME load, whose mirror is $HOME_PRDT"
fi
if [ -n "$REFUSAL" ]; then
  die "refused, nothing written — this run would register the hook roster of the mirror PRDT_HOME=$PRDT_HOME_GIVEN (resolves to $PRDT_HOME) into $CLAUDE_DIR/settings.json, but $REFUSAL. A Claude config only ever takes the roster of its own home's mirror; untouched: $CLAUDE_DIR/settings.json, $CLAUDE_DIR/agents, $LOCAL_BIN/prdt. To measure injected bytes use the read-only hook: PRDT_HOME=$PRDT_HOME bash $ROOT/scripts/hooks/prdt-session-start.sh --plan <persona> </dev/null. To install this mirror for real, point CLAUDE_DIR at a config in the mirror's own home $(dirname "$PRDT_HOME"); to install into $CLAUDE_DIR, put the mirror where that config looks for it (PRDT_HOME=$OWNER_PRDT)."
fi

RELOCATED=false
[ "$PRDT_HOME" = "$HOME_PRDT" ] || RELOCATED=true
[ "$PRDT_HOME" = "$PRDT_HOME_GIVEN" ] \
  || say "0) PRDT_HOME=$PRDT_HOME_GIVEN resolves to $PRDT_HOME — the resolved path is what is mirrored and registered"
[ "$CLAUDE_DIR" = "$CLAUDE_DIR_GIVEN" ] \
  || say "0) CLAUDE_DIR=$CLAUDE_DIR_GIVEN resolves to $CLAUDE_DIR — the resolved path is what is written"
SYMLINK_NOTE="symlink"
[ "$RELOCATED" = false ] || SYMLINK_NOTE="left as is — PRDT_HOME is relocated, so this mirror does not take over the PATH command"
say "0) Writes outside PRDT_HOME=$PRDT_HOME: $CLAUDE_DIR/settings.json (hook roster) · $CLAUDE_DIR/agents (prdt-*.md) · $LOCAL_BIN/prdt ($SYMLINK_NOTE)"

# T-608: which commit is this tree? Judged BEFORE the first write. `git status` is scoped to
# packages/core (what this script copies); a tree outside git (a synthetic root, an exported
# payload) records origin=none — nothing to compare, and doctor says so.
ORIGIN_COMMIT="" ORIGIN_TAG="" ORIGIN_AHEAD="" ORIGIN_DIRTY=false ORIGIN_CHANGED=0
if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1 && ORIGIN_COMMIT="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)"; then
  ORIGIN_TAG="$(git -C "$ROOT" describe --tags --abbrev=0 2>/dev/null || true)"
  # T-1731: how far HEAD is past that tag, so `prdt --version` never reads a later build as the tagged release
  [ -z "$ORIGIN_TAG" ] || ORIGIN_AHEAD="$(git -C "$ROOT" rev-list --count "$ORIGIN_TAG..HEAD" 2>/dev/null || true)"
  ORIGIN_CHANGED="$(git -C "$ROOT" status --porcelain --untracked-files=normal -- . 2>/dev/null | wc -l | tr -d ' ')"
  [ "$ORIGIN_CHANGED" = 0 ] || ORIGIN_DIRTY=true
else
  ORIGIN_COMMIT=""
fi
if [ "$ORIGIN_DIRTY" = true ] && [ "$ALLOW_UNCOMMITTED" != true ]; then
  die "refused, nothing written — $ROOT has $ORIGIN_CHANGED uncommitted changed file(s) (base commit ${ORIGIN_COMMIT:0:8}); installing it would put code no commit holds on every project of this machine. Commit first, then re-run. To install the working tree on purpose: install.sh --allow-uncommitted (the installed copy then records dirty=true and prdt doctor warns)"
fi

# 1. mirror (1-way: repo → home). User content lives in the two NON-mirrored stores
#    — overrides/ (per-turn rules) and wiki/ (machine facts, §8b) — which this step
#    only ever creates: the rm -rf below is scoped to discipline/ alone, so a fresh
#    install and an update both leave accumulated machine content standing.
say "1) Mirroring discipline → $PRDT_HOME"
# T-601: this write rewrites shared derived state ($PRDT_HOME/discipline · hooks ·
# bin/prdt) a worker dispatch may be reading mid-run. Single source of truth for
# the check (freshness threshold, counter filename shape) is scripts/prdt itself
# (SHARED_DERIVED_STATE_WRITERS / live_dispatch_warning) — this shells out to it
# rather than re-deriving either value here. Warns only, never blocks install.
PRDT_HOME="$PRDT_HOME" python3 "$ROOT/scripts/prdt" _shared-state-guard "install.sh mirror write" || true
mkdir -p "$PRDT_HOME/overrides" "$PRDT_HOME/wiki" "$PRDT_HOME/hooks" "$PRDT_HOME/bin"
# T-586: the register object (`register`, key=value) absorbs the T-326 one-token
# `audience-mode` file. A machine that recorded its audience level there keeps it:
# migrate ONCE into `register` as `audience=<value>` when no register file exists
# yet, then remove the old file — after this nothing reads audience-mode (one
# mechanism; the resolver never falls back to it). An existing register wins.
if [ -f "$PRDT_HOME/audience-mode" ]; then
  OLD_MODE="$(tr -d '[:space:]' < "$PRDT_HOME/audience-mode")"
  if [ ! -f "$PRDT_HOME/register" ]; then
    case "$OLD_MODE" in
      planner|developer)
        REG_TMP="$(mktemp "$PRDT_HOME/register.XXXXXX")"
        printf 'audience=%s\n' "$OLD_MODE" > "$REG_TMP"
        chmod 0600 "$REG_TMP"
        mv "$REG_TMP" "$PRDT_HOME/register"
        say "   audience-mode=$OLD_MODE → register (audience=$OLD_MODE); audience-mode removed" ;;
      *)
        say "   audience-mode=$OLD_MODE is outside audience's domain (planner|developer) — dropped; audience resolves to its default (planner); audience-mode removed" ;;
    esac
  elif [ ! -s "$PRDT_HOME/register" ]; then
    say "   audience-mode=$OLD_MODE dropped — register exists but is empty (0 B); audience resolves to its default (planner); audience-mode removed"
  elif ! grep -q '^audience=' "$PRDT_HOME/register"; then
    say "   audience-mode=$OLD_MODE dropped — register exists with no audience= key; audience resolves to its default (planner); audience-mode removed"
  fi
  rm -f "$PRDT_HOME/audience-mode"
fi
sync_tree "$ROOT/discipline" "$PRDT_HOME/discipline"
install_files "$ROOT/doctrine.md" "$PRDT_HOME/doctrine.md"
# hook set = the manifest roster (T-485: was a hand-written list that could drift
# from what §4 registers). Existence in the source tree was preflighted above.
HOOK_PAIRS=()
while IFS= read -r b; do
  [ -n "$b" ] || continue
  HOOK_PAIRS+=("$ROOT/scripts/hooks/$b" "$PRDT_HOME/hooks/$b")
done <<EOF
$HOOK_BASENAMES
EOF
[ "${#HOOK_PAIRS[@]}" -eq 0 ] || install_files "${HOOK_PAIRS[@]}"
# T-1156: a hook retired from the roster leaves its old mirror copy behind; its
# settings.json registration is swept in §4 by the same manifest `retired` list.
while IFS= read -r b; do
  [ -n "$b" ] || continue
  rm -f "$PRDT_HOME/hooks/$b"
done <<EOF
$(jq -r '(.retired // [])[]' "$MANIFEST")
EOF
# T-1147: prdt_lanes.py, the lane computation `prdt` and the statusline both import; always beside bin/prdt.
# T-1170: bin/prdt is a launcher; the CLI body it loads (prdt_cli.py, bytecode-cached) always sits beside it.
# T-1585: the per-command parts the CLI body executes (prdt_cmd/*.py) sit in bin/prdt_cmd/ beside it.
mkdir -p "$PRDT_HOME/bin/prdt_cmd"
BIN_PAIRS=()
for f in prdt prdt-messages.json prdt_lanes.py prdt_cli.py statusline-prdt.sh; do
  BIN_PAIRS+=("$ROOT/scripts/$f" "$PRDT_HOME/bin/$f")
done
for f in "$ROOT/scripts/prdt_cmd/"*.py; do
  BIN_PAIRS+=("$f" "$PRDT_HOME/bin/prdt_cmd/$(basename "$f")")
done
install_files "${BIN_PAIRS[@]}"
# T-906: the shared symlink-safe walk/writers the statusline, prdt-auto-open.sh's
# regen worker and the post-dispatch / return-check appends import; always
# beside statusline-prdt.sh (hooks find it at ../bin). A source tree without it
# (a synthetic test root) just skips — every importer degrades without it.
if [ -f "$ROOT/scripts/prdt_safe_fs.py" ]; then
  install_files "$ROOT/scripts/prdt_safe_fs.py" "$PRDT_HOME/bin/prdt_safe_fs.py"
fi
chmod +x "$PRDT_HOME/hooks/"*.sh "$PRDT_HOME/bin/prdt" "$PRDT_HOME/bin/statusline-prdt.sh"

# Never let §4 register a command that is not an executable file on this machine.
UNMIRRORED=""
while IFS= read -r b; do
  [ -n "$b" ] || continue
  [ -x "$PRDT_HOME/hooks/$b" ] || UNMIRRORED="$UNMIRRORED $b"
done <<EOF
$HOOK_BASENAMES
EOF
[ -z "$UNMIRRORED" ] \
  || die "hooks failed to mirror into $PRDT_HOME/hooks:$UNMIRRORED — settings.json not touched"

# menus are derived — regenerate against the installed mirror
PRDT_DISCIPLINE="$PRDT_HOME/discipline" "$PRDT_HOME/bin/prdt" menus >/dev/null
say "   mirrored (discipline + doctrine + hooks + bin, menus regenerated)"

# 1a. prdt:// URL scheme — T-1191: the viewer env card's 「텍스트 편집기로 열기」.
#     A missing script (a synthetic test root) skips; a failure is one line and
#     the install goes on (the card still has 경로 복사). The script registers
#     with LaunchServices only when PRDT_HOME is the login user's own ~/.prdt.
if [ -f "$ROOT/scripts/prdt_open_url.py" ] && [ -f "$ROOT/scripts/prdt-url-scheme.sh" ]; then
  install_files "$ROOT/scripts/prdt_open_url.py" "$PRDT_HOME/bin/prdt_open_url.py" \
    "$ROOT/scripts/prdt-url-scheme.sh" "$PRDT_HOME/bin/prdt-url-scheme.sh"
  chmod +x "$PRDT_HOME/bin/prdt_open_url.py" "$PRDT_HOME/bin/prdt-url-scheme.sh"
  PRDT_HOME="$PRDT_HOME" bash "$PRDT_HOME/bin/prdt-url-scheme.sh" install 2>&1 | sed 's/^/1a) /' \
    || say "1a) url scheme NOT installed — 「텍스트 편집기로 열기」 will not open; 경로 복사 still works"
fi

# 1b. build the node bridge (dist/bin/meta-cli.cjs) — T-731.
#     WHY: the bridge is a BUILD ARTIFACT of $ROOT/src (tsc + esbuild, per
#     $ROOT/package.json's `build` script), `dist/` is gitignored, and until now
#     nothing in the install/update path ever ran that build — a fix committed to
#     packages/core/src bound nothing until someone rebuilt the bridge BY HAND.
#     OBSERVED (T-731): T-686's lock fix (d9404460) was committed and "installed"
#     (install.sh re-run via `prdt update`) on 2026-09-26, yet the bug it fixed
#     recurred the next day — the bridge running was still the 2026-09-22 build,
#     missing that commit and two more.
#
#     Only when $ROOT is a real source checkout: install-fail-loud.test.ts /
#     install-fixture-contract.test.ts run this exact script against a payload
#     that copies discipline/ + agents/ + scripts/ + doctrine.md ONLY — no
#     src/, no package.json, no node_modules — and must still exit 0 with
#     nothing built. Same posture as PRDT_REPO-less machines elsewhere in this
#     script: "no source tree here" is silence, never a failure.
BRIDGE="$ROOT/dist/bin/meta-cli.cjs"
SRC_ENTRY="$ROOT/src/bin/meta-cli.ts"
if [ -f "$ROOT/package.json" ] && [ -f "$SRC_ENTRY" ]; then
  # T-734 (review finding 3, install half): `src/` alone used to be the whole
  # staleness input — a commit touching ONLY package.json (an esbuild flag) or
  # tsconfig.json rebinds the build's OWN inputs without ever touching a file
  # under src/, so the old check called that bridge fresh forever. package.json
  # and tsconfig.json are each checked by direct mtime compare (`-nt`, a bash
  # builtin) rather than folded into the `find`, since there's exactly one of
  # each and no subtree to walk.
  bridge_stale() {
    [ -f "$BRIDGE" ] || return 0
    [ -n "$(find "$ROOT/src" -type f -newer "$BRIDGE" -print -quit 2>/dev/null)" ] && return 0
    [ -f "$ROOT/package.json" ] && [ "$ROOT/package.json" -nt "$BRIDGE" ] && return 0
    [ -f "$ROOT/tsconfig.json" ] && [ "$ROOT/tsconfig.json" -nt "$BRIDGE" ] && return 0
    return 1
  }
  if bridge_stale; then
    if ! command -v npm >/dev/null 2>&1; then
      say "1b) node bridge NOT rebuilt — npm not on PATH; $BRIDGE may be stale (\`prdt doctor\` will say so)"
    else
      # mkdir is atomic (POSIX) — a portable mutex without depending on
      # `flock` (not on macOS by default). Several installs racing on the
      # SAME repo (e.g. this suite's shared install-fixture, run from several
      # parallel test files) must never invoke the compiler concurrently on
      # the same $ROOT/dist — this fix exists BECAUSE a concurrency bug in
      # the thing the bridge builds went unnoticed; it does not get to
      # introduce one of its own in building it.
      #
      # T-732: the holder writes the npm child's OWN pid into "$LOCK/pid"
      # right after starting it (below) — the one fact that tells a waiter
      # apart an ABANDONED lock (holder's install died — SIGKILL never runs
      # its cleanup trap — but nothing is building any more) from a BUSY one
      # (the recorded pid is still alive, still writing to dist/). Without
      # this, a lock a killed install left behind blocked every later
      # install's rebuild forever — the exact "bridge stays stale" symptom
      # T-731 exists to remove, reproduced by a lock instead of by a missing
      # build step.
      LOCK="$ROOT/dist/.build.lock"
      mkdir -p "$ROOT/dist"
      lock_abandoned() {
        [ -d "$LOCK" ] || return 1
        HOLDER_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
        [ -n "$HOLDER_PID" ] && ! kill -0 "$HOLDER_PID" 2>/dev/null
      }
      # T-734 (review finding 2): `lock_abandoned && rm -rf "$LOCK"` was
      # check-THEN-act — two waiters can both see the SAME abandoned lock as
      # abandoned, and a slower waiter's `rm -rf` then runs AFTER a faster
      # waiter already recreated the lock for itself (mkdir'd it fresh,
      # about to become the real holder). The slow waiter deletes that live,
      # just-created directory out from under its owner: either both waiters
      # now see a missing lock and both `mkdir` it (two builds at once), or
      # the fast waiter's own `printf … > "$LOCK/pid"` a moment later hits a
      # directory that no longer exists (ENOENT) and, unguarded by an `&&`/
      # `||`, aborts the WHOLE install under `set -e`.
      #   Fix: never `rm -rf "$LOCK"` on say-so alone. Rename it out of the
      # way first (`mv`, a single atomic rename) — of several racers doing
      # this at once, exactly one `mv` can ever see the source and succeed;
      # every other racer's `mv` fails (ENOENT, source already gone) and
      # touches nothing. Only the winner's OWN uniquely-named copy
      # ($LOCK.stale.$$) is ever `rm -rf`'d, so a live lock some OTHER
      # process just created can never be deleted by a late decision made
      # against stale information.
      # T-734 (ship-entry review finding 2, follow-up): the atomic-rename fix
      # above stops several waiters from all deleting the SAME abandoned
      # lock, but QA found a second shape of the same defect — a THIRD
      # install's stale verdict. `lock_abandoned` is a snapshot read; by the
      # time a waiter's `steal_abandoned_lock` actually runs, a DIFFERENT
      # install can already have stolen that very lock, `mkdir`'d a fresh
      # one for itself, and be genuinely building under it (its own pid
      # written — or not yet; a real holder writes it within its first
      # instant, but not the same instant it calls `mkdir`). `mv` only
      # guarantees a single racer renames whatever CURRENTLY sits at $LOCK —
      # it has no idea whether that content is still the dead lock a waiter
      # judged abandoned a moment (or several loop iterations) ago. So:
      # re-examine what actually got renamed away, after the rename, before
      # ever discarding it. A live pid, or no pid file at all (the fresh
      # holder hasn't reached its own `printf > "$LOCK/pid"` yet), means
      # this steal grabbed a live/about-to-be-live lock on stale
      # information — hand it straight back (a plain rename; this process
      # holds the only copy, so no one else can be racing THIS one) and
      # report the steal as lost, never discarded.
      #   `mode=grace` is for the one call site with independent
      # corroboration strong enough to treat "no pid file" itself as proof
      # of abandonment: the ~30s-ceiling block below, reached only once the
      # SAME lock has sat the whole wait with no pid ever appearing — a real
      # holder never takes anywhere near that long to write one, so absence
      # there is decisive, not a one-instant snapshot.
      steal_abandoned_lock() {
        local mode="${1:-strict}"
        local steal="$LOCK.stale.$$"
        mv "$LOCK" "$steal" 2>/dev/null || return 1
        local pid
        pid="$(cat "$steal/pid" 2>/dev/null || true)"
        if { [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; } \
           || { [ -z "$pid" ] && [ "$mode" != "grace" ]; }; then
          if [ -e "$LOCK" ]; then
            # Something else already occupies $LOCK again (an extremely
            # rare compound race) — our renamed-away copy has nowhere safe
            # to go back to; discard our OWN copy only, never what is now
            # standing at $LOCK.
            rm -rf "$steal" 2>/dev/null || true
          else
            mv "$steal" "$LOCK" 2>/dev/null || rm -rf "$steal" 2>/dev/null || true
          fi
          return 1
        fi
        rm -rf "$steal" 2>/dev/null || true
      }
      LOCKED=false
      WAITED=0
      while [ "$WAITED" -lt 150 ]; do   # ~30s ceiling — never hang the install
        if mkdir "$LOCK" 2>/dev/null; then LOCKED=true; break; fi
        if lock_abandoned; then
          # Test-only seam (T-734): lets a test pause here, between judging
          # this lock abandoned and actually stealing it, to force a
          # deterministic interleaving with a different install recreating
          # the lock in between. No-op unless a test sets it. Called twice:
          # `judged` before the steal, `attempted` once it has returned
          # (T-1781: the test's event for "A's steal has run", in place of a
          # fixed pause that load stretched past).
          [ -z "${PRDT_TEST_STEAL_HOOK:-}" ] || "$PRDT_TEST_STEAL_HOOK" judged || true
          steal_abandoned_lock || true   # lost the steal race — fine, retry mkdir below: either it's gone (someone else won) or it's live/being-set-up now, handed back untouched (we'll wait normally next pass)
          [ -z "${PRDT_TEST_STEAL_HOOK:-}" ] || "$PRDT_TEST_STEAL_HOOK" attempted || true
          continue  # retry mkdir now — no reason to sit out the ceiling too
        fi
        WAITED=$((WAITED + 1))
        sleep 0.2
      done
      if [ "$LOCKED" = false ]; then
        # Ran out the full ~30s without ever seeing a live holder's pid — the
        # lock existed the whole time but nothing wrote (or renewed) a pid
        # into it, which a genuine builder does within its first instant.
        # Treat that as abandoned too rather than reporting "busy" forever.
        if lock_abandoned || [ ! -e "$LOCK/pid" ]; then
          steal_abandoned_lock grace || true
          mkdir "$LOCK" 2>/dev/null && LOCKED=true
        fi
      fi
      if [ "$LOCKED" = false ]; then
        say "1b) node bridge build lock ($LOCK) busy 30s+ — skipping this run's rebuild (another install is building it); \`prdt doctor\` will report if it's still stale"
      else
        BUILD_LOCK="$LOCK"
        if bridge_stale; then  # re-check: another run may have just finished while we waited
          say "1b) Building node bridge (source changed since last build) — npm run build"
          BUILD_LOG="$(mktemp)"
          # Backgrounded so its pid is known (and recorded) WHILE it runs, not
          # only after it finishes — a command-substitution `$(...)` hides
          # that pid until the command returns, which is too late for a
          # concurrent waiter to tell "still building" from "abandoned".
          (cd "$ROOT" && npm run build) >"$BUILD_LOG" 2>&1 &
          BUILD_PID=$!
          printf '%s\n' "$BUILD_PID" > "$LOCK/pid"
          if wait "$BUILD_PID"; then BUILD_OK=true; else BUILD_OK=false; fi
          BUILD_PID=""
          BUILD_OUT="$(cat "$BUILD_LOG" 2>/dev/null || true)"
          rm -f "$BUILD_LOG"; BUILD_LOG=""
          if [ "$BUILD_OK" = true ]; then
            say "   built $BRIDGE"
          else
            # T-732: node_modules absent (fresh clone) fails `npm run build`
            # for a reason `npm run build` itself can never fix — pointing
            # the remedy at the same command that just failed sends whoever
            # reads this in a circle. Name the fix that actually works.
            if [ -d "$ROOT/node_modules" ]; then
              REMEDY="npm run build"
            else
              # T-734 (review finding 4): this repo is a pnpm workspace
              # (packageManager: pnpm@…, pnpm-lock.yaml, no package-lock.json)
              # — pointing the dependency-install remedy at `npm install`
              # names the wrong package manager for this repo.
              REMEDY="pnpm install (dependencies are not installed — \`npm run build\` alone fails the same way) && npm run build"
            fi
            say "   node bridge build FAILED — $BRIDGE left as is; \`prdt doctor\` will warn until it's fixed (\`cd $ROOT && $REMEDY\`). Build output:"
            printf '%s\n' "$BUILD_OUT" | tail -20 >&2
          fi
        else
          say "1b) node bridge already up to date (built by another install while this one waited)"
        fi
        rm -rf "$LOCK" 2>/dev/null || true
        BUILD_LOCK=""
      fi
    fi
  fi
fi

# 1c. install the viewer generator's dependencies — T-871.
#     WHY: `prdt viewer` / `prdt tickets --link` / the auto-open hook run the
#     generator in packages/viewer, which needs marked · subset-font ·
#     pretendard. It is its own workspace package so this step installs ONLY
#     those (~130MB), never the GUI's (electron alone is ~750MB): a filtered,
#     frozen-lockfile install with scripts off (the root postinstall would
#     build core, which this step does not need).
#     Up to date (the three packages present AND the stamp matches the
#     current package.json + lockfile) → nothing runs, no network. A machine
#     with the full workspace installed keeps it: the filtered install only
#     adds the viewer package's links (measured, T-871: electron stays).
#     Never a failure of the install: pnpm absent, offline or a failed install
#     → one line, and `prdt viewer` / `prdt doctor` name the missing piece
#     (T-868). Silence when this checkout has no packages/viewer (the
#     scripts-only payload install-fail-loud.test.ts runs).
VIEWER_PKG="$ROOT/../viewer"
if [ -f "$VIEWER_PKG/package.json" ] && [ -f "$ROOT/../../pnpm-lock.yaml" ]; then
  CODE_ROOT="$(cd "$ROOT/../.." && pwd)"
  VIEWER_PKG="$CODE_ROOT/packages/viewer"
  VIEWER_STAMP="$VIEWER_PKG/node_modules/.prdt-deps-stamp"
  VIEWER_INSTALL_CMD="pnpm install --frozen-lockfile --filter @productune/viewer --ignore-scripts"
  # A checkout whose GUI is already installed (packages/gui/node_modules): the
  # GUI's ds/ scripts import @productune/viewer, and a viewer-only filter does
  # not link it into gui/node_modules. Add the GUI to the filter so pnpm links
  # it (its own deps are already there — nothing new is fetched, no scripts).
  # No gui/node_modules → viewer-only, and none is created.
  VIEWER_GUI_LINK=""
  if [ -d "$CODE_ROOT/packages/gui/node_modules" ] && [ -f "$CODE_ROOT/packages/gui/package.json" ]; then
    VIEWER_GUI_LINK="$CODE_ROOT/packages/gui/node_modules/@productune/viewer"
    VIEWER_INSTALL_CMD="pnpm install --frozen-lockfile --filter @productune/viewer --filter ./packages/gui --ignore-scripts"
  fi
  viewer_deps_key() {
    cat "$VIEWER_PKG/package.json" "$CODE_ROOT/pnpm-lock.yaml" | shasum -a 256 | cut -d' ' -f1
  }
  viewer_deps_present() {
    [ -f "$VIEWER_PKG/node_modules/marked/package.json" ] \
      && [ -f "$VIEWER_PKG/node_modules/subset-font/package.json" ] \
      && [ -d "$VIEWER_PKG/node_modules/pretendard/dist/web/static/woff2" ] \
      && { [ -z "$VIEWER_GUI_LINK" ] || [ -f "$VIEWER_GUI_LINK/package.json" ]; }
  }
  VIEWER_KEY="$(viewer_deps_key)"
  if viewer_deps_present && [ "$(cat "$VIEWER_STAMP" 2>/dev/null || true)" = "$VIEWER_KEY" ]; then
    say "1c) viewer dependencies already up to date"
  elif ! command -v pnpm >/dev/null 2>&1; then
    say "1c) viewer dependencies NOT installed — pnpm not on PATH (\`npm install -g pnpm\`, then \`cd $CODE_ROOT && $VIEWER_INSTALL_CMD\`); \`prdt viewer\` / \`prdt doctor\` name what is missing"
  else
    say "1c) Installing viewer dependencies (marked · subset-font · pretendard only — no GUI/electron)"
    VIEWER_LOG="$(mktemp "${TMPDIR:-/tmp}/prdt-viewer-deps.XXXXXX")"
    if (cd "$CODE_ROOT" && $VIEWER_INSTALL_CMD --config.fetch-retries=1 </dev/null) >"$VIEWER_LOG" 2>&1 \
        && viewer_deps_present; then
      printf '%s\n' "$VIEWER_KEY" > "$VIEWER_STAMP" 2>/dev/null || true
      say "   installed into $VIEWER_PKG/node_modules"
    else
      VIEWER_ERR="$({ grep -E 'ERR_PNPM' "$VIEWER_LOG" | tail -1; } 2>/dev/null | grep . || grep -m1 -E 'Error|error' "$VIEWER_LOG" 2>/dev/null || tail -1 "$VIEWER_LOG" 2>/dev/null || true)"
      say "   viewer dependencies install FAILED (${VIEWER_ERR:-no output}) — the rest of the install continues; \`prdt viewer\` / \`prdt doctor\` name what is missing (retry: \`cd $CODE_ROOT && $VIEWER_INSTALL_CMD\`)"
    fi
    rm -f "$VIEWER_LOG"
  fi
fi

# 1d. T-1736: package-default override lines → $PRDT_HOME/overrides/<persona>.md. Each line goes in
#     once (appended after the user's lines, or a new file with its header); what was handled is
#     recorded in $PRDT_HOME/override-defaults.json, so a line the user removed is never re-added.
#     One implementation, shared with the GUI bootstrap: the installed `prdt _override-defaults`.
if [ -d "$ROOT/override-defaults" ]; then
  OVR_NOTES="$(PRDT_HOME="$PRDT_HOME" "$PRDT_HOME/bin/prdt" _override-defaults "$ROOT/override-defaults")" \
    || die "package-default override lines failed — $PRDT_HOME/overrides left as it was; settings.json not touched"
  if [ -n "$OVR_NOTES" ]; then
    printf '%s\n' "$OVR_NOTES" | sed 's/^/1d) /'
  else
    say "1d) override defaults: nothing new"
  fi
fi

# 1e. T-1774 A · T-1785 A: the hooks.conf signing key → the login-keychain item prdt-hooks-conf (private key as its
#     secret under an access list that trusts no app), made once when absent; its public key → the root-owned pin
#     /Library/Application Support/prdt/hooks-conf.pub (root:wheel 0644), written through ONE macOS admin dialog
#     only when the pin is absent or holds another key (a key rotation = one more dialog). Hooks verify with the pin
#     alone. T-1773 A's HMAC key file $PRDT_HOME/env/hooks-conf.key is removed. No key value is ever printed. No macOS
#     keychain (or no login keychain under $HOME), or the dialog refused → every hooks.conf stays ignored there;
#     `prdt _hooks-conf-key` retries and `prdt doctor` names it. Every line printed is the CLI's catalogued one.
HCK_NOTE="$(PRDT_HOME="$PRDT_HOME" "$PRDT_HOME/bin/prdt" _hooks-conf-key 2>&1)" || true   # set -e: a refusal is reported, never fatal
printf '%s\n' "${HCK_NOTE:-hooks.conf: prdt _hooks-conf-key printed nothing}" | sed 's/^/1e) /'

# 2. prdt.env (잠정 확정 — 열린 항목 ①: 미니멀 계승)
ENV_FILE="$PRDT_HOME/prdt.env"
if [ ! -f "$ENV_FILE" ]; then
  say "2) Writing $ENV_FILE"
  {
    printf 'PRDT_REPO=%s\n' "$ROOT"
    printf 'created_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'PRDT_HOOKS_INSTALLED=true\n'
    printf 'PRDT_STATUSLINE_INSTALLED=false\n'
    printf 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1\n'
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
else
  say "2) $ENV_FILE exists — updating PRDT_REPO only"
  python3 -I - "$ENV_FILE" "$ROOT" <<'PYEOF'
import sys
path, repo = sys.argv[1], sys.argv[2]
lines = [l for l in open(path).read().splitlines() if not l.startswith("PRDT_REPO=")]
lines.insert(0, f"PRDT_REPO={repo}")
open(path, "w").write("\n".join(lines) + "\n")
PYEOF
fi

# 3. agents (copy — additive; pdt-*/pdtl-* untouched)
say "3) Installing agents → $CLAUDE_DIR/agents"
mkdir -p "$CLAUDE_DIR/agents"
AGENT_PAIRS=()
for f in "$ROOT"/agents/prdt-*.md; do
  AGENT_PAIRS+=("$f" "$CLAUDE_DIR/agents/$(basename "$f")")
done
install_files "${AGENT_PAIRS[@]}"

# 4. hooks merge into ~/.claude/settings.json (idempotent: prdt entries replaced, others preserved)
#    Also sweeps out the deleted legacy pdt-* hook set (T-316 C3a): a machine that
#    previously ran the pre-T-293 installer still carries settings.json entries whose
#    commands point at packages/core/scripts/hooks/<basename>.sh scripts that no longer
#    exist — every session then fails those with command-not-found. We strip them by the
#    repo-distributed path SUFFIX only, so other apps' and users' own hooks are untouched.
#    T-414: the roster/event/matcher/order this step registers is no longer hand-written
#    here — it's derived from scripts/hook-manifest.json (the SoT onboarding.ts's
#    installPrdtHooks reduces over too), via jq --slurpfile. Edit the manifest, not this
#    reduce, to change the roster.
#    T-645: "is this registration ours" used to be a PATH-PREFIX match against
#    THIS run's resolved $PRDT_HOME/hooks/ — so on a machine whose spelled
#    $PRDT_HOME (or $HOME) differs from its resolved one (a dotfiles-symlinked
#    ~/.prdt, a HOME with a symlinked component), an existing registration
#    written under the OTHER spelling was invisible to strip() and never
#    replaced, only added to: the roster doubles every such run, T-640's
#    112-entry incident reproduced by symlink instead of by a stray flag. The
#    predicate is now BASENAME membership in the manifest's own roster — the
#    same test onboarding.ts's `isPrdtHook` already used (T-414's SoT), and
#    what doctor's stale-registration check already keys on — so a spelled and
#    a resolved registration of the SAME hook are recognized as the same
#    registration regardless of which path text carries it. uninstall.sh
#    strips by this identical predicate (see its own header).
say "4) Registering hook ${HOOK_COUNT}종 in $CLAUDE_DIR/settings.json (+ legacy pdt-* cleanup)"
SETTINGS="$CLAUDE_DIR/settings.json"   # MANIFEST preflighted in §0
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
# temp lives NEXT TO settings.json so the mv below is an atomic same-filesystem
# rename: settings.json is either the fully verified new content or byte-identical
# to what it was — never a half-written middle state. (T-485)
TMP="$(mktemp "$SETTINGS.XXXXXX")"
jq --arg h "$PRDT_HOME/hooks/" --slurpfile manifest "$MANIFEST" '
  # C3a: legacy pdt-* hook basenames this repo distributed (deleted in T-293/T-311).
  (["post-edit-format.sh","post-compact-doctrine.sh","stop-verify.sh",
    "post-delegate-state-write.sh","pre-delegate-task-check.sh","pre-delegate-ctx-lang.sh",
    "pre-chunking-warn.sh","post-bash-strip-cost.sh","pre-frontmatter-lint.sh",
    "post-ticket-status-verify.sh","pre-git-posture.sh","session-start-doctrine.sh",
    "pre-doctrine-guard.sh","pre-phase-gate-guard.sh","prompt-gate-inject.sh",
    "session-start-po-state-migrate.sh","pre-po-state-shape-guard.sh",
    "post-po-state-shape-guard.sh"]) as $legacy |
  def isLegacy(cmd): (cmd) as $c | any($legacy[]; . as $b | $c | endswith("/scripts/hooks/" + $b));
  def stripLegacy(arr): (arr // []) | map(
    .hooks = ((.hooks // []) | map(select(isLegacy(.command // "") | not)))
  ) | map(select((.hooks | length) > 0));
  # T-645: identity is BASENAME membership in the manifest roster, never a path
  # prefix — a command may be quoted (the shape this script and onboarding.ts
  # both write) or bare, so the wrapping quote is stripped before taking the
  # final path segment. This is the ONE predicate install.sh/uninstall.sh/
  # onboarding.ts now all use for "is this registration ours".
  # T-1156: retired basenames count as ours for the strip (never re-registered).
  ($manifest[0].basenames + ($manifest[0].retired // [])) as $ours |
  def cmdBasename($cmd): ($cmd // "")
    | (if startswith("\"") then .[1:] else . end)
    | (if endswith("\"") then .[:-1] else . end)
    | split("/") | last;
  def isOurs($cmd): ($ours | index(cmdBasename($cmd))) != null;
  def strip(ev): (.hooks[ev] // []) | map(
    .hooks = ((.hooks // []) | map(select(isOurs(.command // "") | not)))
  ) | map(select((.hooks | length) > 0));
  .hooks = (.hooks // {}) |
  # sweep legacy pdt-* out of EVERY event array (incl. PostCompact/Stop, and the
  # legacy pdt-* PreToolUse entries — T-491 re-adds PreToolUse under a DIFFERENT
  # basename, and this sweep matches legacy basenames, not the event key), then
  # drop any now-empty event key.
  .hooks = (.hooks | with_entries(.value = stripLegacy(.value)) | with_entries(select((.value | length) > 0))) |
  # T-358/T-326/T-423/T-445: the four small inject hooks (audience, plan-tier,
  # machine overrides, project overrides) ride the SAME matcher as the
  # discipline hook on SessionStart(startup|resume|clear), SessionStart(compact)
  # and SubagentStart, each as its OWN hook command entry (never merged into
  # another additionalContext string), in precedence order -- machine overrides
  # second-to-last, project overrides LAST for `canonical < machine < project`.
  # T-445 measured that co-registered hooks render in COMPLETION order, not
  # registration order, so the payload text carries the precedence; the array
  # order is intent, not enforcement. That order lives in the manifest per-event
  # hooks array -- this reduce just replays it.
  ($manifest[0].registrations) as $regs |
  ($regs | map(.event) | unique) as $events |
  reduce $events[] as $ev (.;
    .hooks[$ev] = (strip($ev) + ($regs | map(select(.event == $ev)) | map(
      # T-1639: the optional `if` of a registration (handler permission-rule filter)
      # goes onto every handler of the entry; none → the handler shape is unchanged.
      (if .matcher == null then {} else {matcher: .matcher} end)
      + (.["if"] as $if | {hooks: (.hooks | map({type: "command", command: ("\"" + $h + . + "\"")}
                                                 + (if $if == null then {} else {"if": $if} end)))})
    )))
  ) |
  # C3a: drop the legacy statusline (deleted statusline-productune.sh). The prdt
  # statusline (§6, default-on) is a different basename and is never matched here;
  # a user custom statusLine is preserved (only the repo-distributed suffix matches).
  (if ((.statusLine.command // "")
        | (endswith("/scripts/statusline-productune.sh")
           or endswith("/scripts/statusline-productune.sh\"")))
   then del(.statusLine) else . end)
' "$SETTINGS" > "$TMP" || die "settings merge failed (jq) — $SETTINGS left unchanged, no hooks registered"

# Verify the CANDIDATE before it replaces settings.json, so the file can never end
# up claiming a registration that is not really there: every manifest registration
# must be present, and no OTHER registration bearing one of OUR basenames may
# remain (stale/dangling/doubled entries) — checked by basename (T-645), not by
# path prefix, so a doubled roster from a spelled≠resolved mismatch is caught
# even though the stale half's path text never matched this run's $PRDT_HOME.
jq -e --arg h "$PRDT_HOME/hooks/" --slurpfile manifest "$MANIFEST" '
  ($manifest[0].registrations) as $regs |
  ($manifest[0].basenames + ($manifest[0].retired // [])) as $ours |
  def cmdBasename(cmd): (cmd // "")
    | (if startswith("\"") then .[1:] else . end)
    | (if endswith("\"") then .[:-1] else . end)
    | split("/") | last;
  ([$regs[] | .event as $ev | .["if"] as $if | .hooks[] | {ev: $ev, cmd: ("\"" + $h + . + "\""), "if": $if}]) as $want |
  ([(.hooks // {}) | to_entries[] | .key as $ev | (.value // [])[]
    | (.hooks // [])[] | {ev: $ev, cmd: (.command // ""), "if": .["if"]}]) as $got |
  all($want[]; . as $w | any($got[]; . == $w))
  and all($got[]; . as $g
    | (($ours | index(cmdBasename($g.cmd))) == null)
      or any($want[]; . == $g))
' "$TMP" >/dev/null \
  || die "hook registration did not match the manifest roster — $SETTINGS left unchanged"
mv "$TMP" "$SETTINGS"
TMP=""

# 5. PATH symlink — only a mirror living in this HOME takes over the PATH command
#    (T-640: a relocated PRDT_HOME used to repoint the real ~/.local/bin/prdt at a
#    scratch tree, and the command died when that tree was deleted).
if [ "$RELOCATED" = true ]; then
  say "5) $LOCAL_BIN/prdt left as is (PRDT_HOME=$PRDT_HOME is not $HOME/.prdt)"
elif [ -d "$LOCAL_BIN" ] || mkdir -p "$LOCAL_BIN" 2>/dev/null; then
  ln -sf "$PRDT_HOME/bin/prdt" "$LOCAL_BIN/prdt"
  say "5) Symlinked ~/.local/bin/prdt (ensure ~/.local/bin is on PATH)"
fi

# 6. statusline — default-on, but never clobber an existing statusLine (ours or a
#    custom one); --statusline forces re-registration, --no-statusline opts out.
CURRENT_STATUSLINE="$(jq -r '.statusLine.command // empty' "$SETTINGS")"
REGISTER_STATUSLINE=false
case "$STATUSLINE_MODE" in
  off) say "6) Statusline NOT registered (--no-statusline)" ;;
  on) REGISTER_STATUSLINE=true ;;
  *)
    if [ -z "$CURRENT_STATUSLINE" ]; then
      REGISTER_STATUSLINE=true
    else
      say "6) Statusline NOT registered (existing statusLine preserved) — force with: install.sh --statusline"
    fi
    ;;
esac

if [ "$REGISTER_STATUSLINE" = true ]; then
  say "6) Registering statusline"
  TMP="$(mktemp "$SETTINGS.XXXXXX")"
  jq --arg cmd "$PRDT_HOME/bin/statusline-prdt.sh" \
     '.statusLine = {type: "command", command: ("\"" + $cmd + "\"")}' "$SETTINGS" > "$TMP" \
    || die "statusline registration failed (jq) — $SETTINGS left unchanged"
  mv "$TMP" "$SETTINGS"
  TMP=""
  python3 -I - "$ENV_FILE" <<'PYEOF'
import sys
path = sys.argv[1]
s = open(path).read().replace("PRDT_STATUSLINE_INSTALLED=false", "PRDT_STATUSLINE_INSTALLED=true")
open(path, "w").write(s)
PYEOF
fi

# 7. T-608: install-origin — which commit this installed copy came from. Written LAST (every die above
#     leaves the previous record alone — a failed run never claims a commit it did not install); atomic (temp in the same dir + rename).
ORIGIN_FILE="$PRDT_HOME/install-origin"
ORIGIN_TMP="$(mktemp "$ORIGIN_FILE.XXXXXX")"
{
  if [ -n "$ORIGIN_COMMIT" ]; then
    printf 'commit=%s\n' "$ORIGIN_COMMIT"
    printf 'tag=%s\n' "$ORIGIN_TAG"
    [ -z "$ORIGIN_AHEAD" ] || printf 'ahead=%s\n' "$ORIGIN_AHEAD"
    printf 'dirty=%s\n' "$ORIGIN_DIRTY"
    printf 'changed_files=%s\n' "$ORIGIN_CHANGED"
  else
    printf 'commit=none\n'
  fi
  printf 'installed_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$ORIGIN_TMP"
chmod 644 "$ORIGIN_TMP"
mv "$ORIGIN_TMP" "$ORIGIN_FILE"
if [ "$ORIGIN_DIRTY" = true ]; then
  say "7) install-origin: ${ORIGIN_COMMIT:0:8} + $ORIGIN_CHANGED uncommitted file(s) (--allow-uncommitted) — recorded dirty=true"
elif [ -n "$ORIGIN_COMMIT" ]; then
  ORIGIN_WHERE="${ORIGIN_TAG:+ ($ORIGIN_TAG)}"
  case "$ORIGIN_AHEAD" in ''|0|*[!0-9]*) ;; *) ORIGIN_WHERE=" ($ORIGIN_AHEAD commit(s) after $ORIGIN_TAG)" ;; esac
  say "7) install-origin: ${ORIGIN_COMMIT:0:8}$ORIGIN_WHERE — clean tree"
else
  say "7) install-origin: none — $ROOT is not a git checkout"
fi

say "prdt install done."
