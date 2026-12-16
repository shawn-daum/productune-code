import json, os, time


def claim_marker(mdir, path, dir_mode=0o777, file_mode=0o644, nofollow=False):
    """Claim the once-per-session marker `path` (O_EXCL) under `mdir`; True only for the call that created
    it. Modes and O_NOFOLLOW are the caller's: the two hooks holding this differ there on purpose (T-1815).
    A successful claim prunes markers in `mdir` older than 14 days (one empty file each)."""
    try:
        os.makedirs(mdir, mode=dir_mode, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | (os.O_NOFOLLOW if nofollow else 0), file_mode)
        os.close(fd)
    except Exception:
        return False
    try:
        cut = time.time() - 14 * 86400
        for n in os.listdir(mdir):
            p = os.path.join(mdir, n)
            if os.path.getmtime(p) < cut:
                os.unlink(p)
    except Exception:
        pass
    return True


def message_line(hooks, key, needle):
    """The `en` text of `key` in prdt-messages.json (installed bin/ first, then beside hooks/) when it holds
    `needle`; None otherwise — the caller falls back to its own line."""
    for cand in (os.path.join(hooks, "..", "bin", "prdt-messages.json"), os.path.join(hooks, "..", "prdt-messages.json")):
        try:
            with open(cand, encoding="utf-8") as f:
                t = (json.load(f).get("en") or {}).get(key)
            if isinstance(t, str) and needle in t:
                return t
        except Exception:
            continue
    return None
