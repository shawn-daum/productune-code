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
