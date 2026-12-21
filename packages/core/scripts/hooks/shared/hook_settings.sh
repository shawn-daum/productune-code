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
