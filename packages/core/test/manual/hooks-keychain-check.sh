#!/bin/bash
# T-1774 A — manual check of the keychain behaviour the hooks.conf signature relies on. For the USER to run on their
# own Mac, in a terminal; never run by tests or agents. It works on a THROWAWAY item (service prdt-hooks-conf-check),
# never on the real prdt-hooks-conf item, and deletes it at the end. Answer each question with what you saw.
set -u
KC="$HOME/Library/Keychains/login.keychain-db"
SVC=prdt-hooks-conf-check
ACCT=signing-key
SEC=/usr/bin/security
[ -x "$SEC" ] && [ -f "$KC" ] || { echo "not macOS, or no login keychain at $KC"; exit 1; }
if "$SEC" find-generic-password -s "$SVC" -a "$ACCT" "$KC" >/dev/null 2>&1; then
  echo "a $SVC item already exists; delete it in Keychain Access first"; exit 1
fi
ask() { printf '\n%s\n  -> did a macOS dialog appear? [y/n] ' "$1"; read -r a; echo "   recorded: $1 = $a"; }
echo "1) creating the throwaway item with the same command shape prdt uses (security -i, -T \"\")"
printf 'add-generic-password -s %s -a %s -l "prdt check item" -j %s -T "" -w %s "%s"\n' \
  "$SVC" "$ACCT" "PUBLICKEYCOMMENTPLACEHOLDER0000000000000000" "c2VjcmV0LXRlc3QtdmFsdWU=" "$KC" | "$SEC" -i
echo "2) attribute read (what every hook does): expect NO dialog"
"$SEC" find-generic-password -s "$SVC" -a "$ACCT" "$KC" | grep '"icmt"'
ask "attribute read"
echo "3) secret read (what prdt settings set does): expect a dialog. Click DENY this time."
"$SEC" find-generic-password -s "$SVC" -a "$ACCT" -w "$KC" >/dev/null 2>&1; echo "   exit $?"
ask "secret read (denied)"
echo "4) secret read again: expect a dialog again. Click ALLOW (not Always Allow)."
"$SEC" find-generic-password -s "$SVC" -a "$ACCT" -w "$KC" >/dev/null 2>&1; echo "   exit $?"
ask "secret read (allowed)"
echo "5) modify the comment without the secret (a key replacement attempt): watch for a dialog; Deny if one shows"
printf 'add-generic-password -U -s %s -a %s -j %s -w %s "%s"\n' "$SVC" "$ACCT" "FORGEDCOMMENT000000000000000000000000000000" "Zm9yZ2Vk" "$KC" | "$SEC" -i
"$SEC" find-generic-password -s "$SVC" -a "$ACCT" "$KC" | grep '"icmt"'
ask "modify (-U) - and did the icmt line above change?"
echo "6) delete without the secret: watch for a dialog; Allow it this time so the item goes away"
"$SEC" delete-generic-password -s "$SVC" -a "$ACCT" "$KC" >/dev/null 2>&1; echo "   exit $?"
ask "delete"
"$SEC" find-generic-password -s "$SVC" -a "$ACCT" "$KC" >/dev/null 2>&1 && echo "item still present: delete $SVC in Keychain Access" || echo "item gone"
echo; echo "Report answers 2-6 back: 2 must be n, 3 and 4 must be y. 5 or 6 = n means a same-user process can replace the key without you."
