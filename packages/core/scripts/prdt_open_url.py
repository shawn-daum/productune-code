#!/usr/bin/env python3
"""prdt URL handler — T-1191: the viewer env card's 「텍스트 편집기로 열기」.

Called by the `prdt-open.app` applet (prdt-url-scheme.sh) with one URL:

    prdt://open-env?root=<project root>&file=<env file name>[&line=<line>]
    prdt://open-env?scope=machine          (T-1395: only <PRDT_HOME>/env/.env)

Threat model: ANY web page can hand the browser a `prdt://` URL. So the URL
names no path. It names a project root, a release line and a file NAME, and
the path is rebuilt here from that project's own `.prdt/config.json`, the
same code-folder rule the viewer uses (packages/viewer/lib/env-status.mjs
homeEnvDir · lineEnvDir). Opened only when ALL hold:
  - scheme `prdt`, host `open-env`, no path/fragment, only the keys root ·
    file · line, each at most once;
  - root is absolute, canonical (its realpath, no symlink in it), a prdt
    project (`.prdt/po-state.json` a regular file) AND recorded by our own
    tooling (a line of $PRDT_HOME/run/open-roots, written by the viewer
    generator) — a planted dir with a po-state.json is not a project here;
  - the name is not a production env file, any case (T-1349, is_prod_env_name);
  - file is exactly one of ENV_NAMES (`.env.dev` · `.env.local` · `.env`,
    T-1349 direction D) or the SAMPLE_NAMES sample `.env.example` (T-1629, the
    viewer's sample card) — no other name, no separator;
  - the code folder is walked from `/` one part at a time with
    openat(O_DIRECTORY|O_NOFOLLOW) — a symlink at any part is refused — and the
    file is opened in that pinned folder fd with O_NOFOLLOW (`identify`): a
    regular file with one name (st_nlink 1), no path part matching the prod
    rule, its (dev, ino) no prod-named entry's (or that entry's target) in the
    folders walked from the project root down.
Remaining window: `open -t` takes a PATH, so the editor re-resolves it after
the fd is closed — a folder or file swapped in that instant is what the
editor opens (the bytes still go to the user's own screen, never to prdt).
Anything else is refused and logged; the file's bytes are never read here —
`open -t` hands it to the user's default text editor on their own screen.

`--check <url>` prints the resolved path (or refuses) without opening: the test
seam, and a way to see what a link would open.
"""
import json
import os
import re
import stat
import subprocess
import sys
import time
from urllib.parse import parse_qs, urlsplit

ENV_NAMES = (".env.dev", ".env.local", ".env")  # T-1349 (D): twin of prdt_cli.ENV_NAMES
SAMPLE_NAMES = (".env.example",)  # T-1629: the viewer's sample card link; twin of env-status.mjs SAMPLE_NAMES
OPEN_NAMES = ENV_NAMES + SAMPLE_NAMES
LINE_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\Z")
LOG_CAP = 256 * 1024


class Refused(Exception):
    pass


def is_prod_env_name(name):
    """T-1349: a production env file name — never opened. One rule, any case (a
    case-insensitive disk opens `.env.PROD` as `.env.prod`): `.env.` then either
    the `prod*` glob (`.env.prod*` · `.env.production*`) or a dot-part `prod` /
    `production`. Kept here, not imported: this handler runs `python3 -I`, which
    drops the script folder from sys.path. Twin of prdt_cli._env_is_prod_name and
    env-status.mjs isProdEnvFile — prod-env-guard.test.ts pins all three to one
    spec table."""
    n = name.lower()
    if not n.startswith(".env."):
        return False
    rest = n[5:]
    return rest.startswith("prod") or any(seg in ("prod", "production") for seg in rest.split("."))


def _prod_ids_fd(dfd):
    """{(st_dev, st_ino)} of every prod-named entry (the entry, and what a link
    points at — stat only) in the folder held by `dfd`. Twin of prdt_cli._env_prod_ids_fd."""
    ids = set()
    try:
        names = os.listdir(dfd)
    except OSError:
        return ids
    for n in names:
        if is_prod_env_name(n):
            for follow in (False, True):
                try:
                    st = os.stat(n, dir_fd=dfd, follow_symlinks=follow)
                    ids.add((st.st_dev, st.st_ino))
                except OSError:
                    pass
    return ids


def identify(root, rel, name):
    """T-1349 (D): open the code folder `root/rel` pinned — `root` (canonical,
    checked by the caller) walked from `/`, then each `rel` part, every step
    openat(O_DIRECTORY|O_NOFOLLOW) — then `name` in that fd O_NOFOLLOW, and
    decide on the opened file. Twin of prdt_cli._env_open_folder +
    _env_read_fixed. Nothing is read; the fds are closed before the editor gets
    the path (`open -t` can only take a path). Returns that path."""
    top = [p for p in root.split(os.sep) if p]
    parts = top + [p for p in re.split(r"[/\\]+", rel) if p not in ("", ".")]
    flags = os.O_RDONLY | os.O_DIRECTORY
    fd = os.open("/", flags)
    ids = set()
    shown = [""]
    try:
        for i, part in enumerate(parts):
            if is_prod_env_name(part):
                raise Refused("production env files are not opened")
            if i >= len(top):
                ids |= _prod_ids_fd(fd)
            try:
                nfd = os.open(part, flags | os.O_NOFOLLOW, dir_fd=fd)
            except OSError:
                raise Refused("code folder missing, or a symlink in its path")
            os.close(fd)
            fd = nfd
            shown.append(part)
        ids |= _prod_ids_fd(fd)
        try:
            ffd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=fd)
        except OSError:
            raise Refused("env file missing, a symlink, or not a regular file")
        try:
            st = os.fstat(ffd)
            if not stat.S_ISREG(st.st_mode):
                raise Refused("env file missing, a symlink, or not a regular file")
            if st.st_nlink != 1:
                raise Refused("env file has another name (hard link)")
            if (st.st_dev, st.st_ino) in ids:
                raise Refused("production env files are not opened")
        finally:
            os.close(ffd)
    finally:
        os.close(fd)
    return os.sep.join(shown + [name])


def _home():
    env = os.environ.get("PRDT_HOME")
    if env:
        return env
    # installed at $PRDT_HOME/bin/ — LaunchServices starts the applet without PRDT_HOME
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _recorded_roots():
    """Roots our tooling recorded: $PRDT_HOME/run/open-roots, a regular file (a symlink there is refused)."""
    path = os.path.join(_home(), "run", "open-roots")
    if not _regular(path):
        return set()
    try:
        with open(path, encoding="utf-8") as f:
            return {ln for ln in f.read().split("\n") if ln}
    except (OSError, ValueError):
        return set()


def _log(verdict, reason, url):
    try:
        run = os.path.join(_home(), "run")
        os.makedirs(run, exist_ok=True)
        path = os.path.join(run, "open-url.log")
        try:
            if os.path.getsize(path) > LOG_CAP:
                os.replace(path, path + ".1")
        except OSError:
            pass
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "verdict": verdict, "reason": reason, "url": url[:300]}
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=True) + "\n")
    except OSError:
        pass


def _regular(p):
    try:
        return stat.S_ISREG(os.lstat(p).st_mode)
    except OSError:
        return False


def _code_dir(root, cfg, line):
    """Relative code folder — mirrors env-status.mjs homeEnvDir (no line) / lineEnvDir (line)."""
    if not line:
        code = cfg.get("code") if isinstance(cfg, dict) else None
        d = code.get("dir") if isinstance(code, dict) else None
        rel = "code"
        if isinstance(d, str) and d.strip() and not os.path.isabs(d.strip()) \
                and ".." not in re.split(r"[/\\]+", d.strip()):
            rel = d.strip()
        return rel if os.path.isdir(os.path.join(root, rel)) else "."
    entries = cfg.get("products", cfg.get("lines")) if isinstance(cfg, dict) else None
    if not isinstance(entries, list):
        return None
    for e in entries:
        if isinstance(e, dict) and e.get("name") == line:
            code = e.get("code")
            d = code.get("dir") if isinstance(code, dict) else None
            if isinstance(d, str) and d.strip() and not os.path.isabs(d.strip()):
                return d.strip()
            return None
    return None


def _machine_env():
    """T-1395: the machine-scope store `<PRDT_HOME>/env/.env` — the one path a link may name without a project root."""
    d = os.path.join(_home(), "env")
    try:
        if stat.S_ISLNK(os.lstat(d).st_mode):
            raise Refused("machine env folder is a symlink")
    except OSError:
        raise Refused("machine env file missing")
    target = os.path.join(os.path.realpath(d), ".env")
    if not _regular(target):
        raise Refused("machine env file missing, or not a regular file")
    return target


def resolve(url):
    if not isinstance(url, str) or len(url) > 4096 or "\x00" in url:
        raise Refused("not a prdt link")
    parts = urlsplit(url)
    if parts.scheme != "prdt" or parts.netloc != "open-env" or parts.path not in ("", "/") or parts.fragment:
        raise Refused("not a prdt://open-env link")
    try:
        q = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        raise Refused("malformed query")
    if q == {"scope": ["machine"]}:
        return _machine_env()
    if set(q) - {"root", "file", "line"} or "root" not in q or "file" not in q or any(len(v) != 1 for v in q.values()):
        raise Refused("query keys must be root · file · line, once each")
    root, name, line = q["root"][0], q["file"][0], q.get("line", [""])[0]
    if "\x00" in root + name + line:
        raise Refused("NUL in a field")
    if not os.path.isabs(root) or os.path.realpath(root) != root:
        raise Refused("root is not a canonical absolute path")
    if root not in _recorded_roots():
        raise Refused("root was not recorded by prdt tooling")
    if not _regular(os.path.join(root, ".prdt", "po-state.json")):
        raise Refused("root is not a prdt project")
    if line and not LINE_RE.match(line):
        raise Refused("bad line name")
    if is_prod_env_name(name):
        raise Refused("production env files are not opened")  # T-1349: any case, before the name check
    if name not in OPEN_NAMES:
        raise Refused("file is not one of " + " · ".join(OPEN_NAMES))
    cfg = {}
    cfg_path = os.path.join(root, ".prdt", "config.json")
    if _regular(cfg_path):
        try:
            with open(cfg_path, encoding="utf-8") as f:
                cfg = json.load(f)
        except (OSError, ValueError):
            cfg = {}
    rel = _code_dir(root, cfg, line)
    if rel is None:
        raise Refused("no code folder for that line")
    if ".." in re.split(r"[/\\]+", rel):
        rel = os.path.relpath(os.path.normpath(os.path.join(root, rel)), "/")
        return identify("/", rel, name)  # a line folder climbing out: walked from / all the same
    return identify(root, rel, name)  # T-1349 (D): pinned folder fd, nothing followed


def main(argv):
    check = bool(argv) and argv[0] == "--check"
    args = argv[1:] if check else argv
    if len(args) != 1:
        print("usage: prdt_open_url.py [--check] <prdt://open-env?...>", file=sys.stderr)
        return 2
    url = args[0]
    try:
        target = resolve(url)
    except Refused as e:
        _log("refused", str(e), url)
        print(f"prdt-open: refused — {e}", file=sys.stderr)
        return 1
    if check:
        print(target)
        return 0
    _log("opened", "", url)
    return subprocess.call(["/usr/bin/open", "-t", target])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
