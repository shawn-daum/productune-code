#!/usr/bin/env python3
"""T-1815: the one source of the readers several hooks carry as copies.

Each file beside this one is a fragment. A hook (scripts/hooks/*.sh) or CLI part (scripts/prdt_cmd/*.py) holds
a fragment between two marker lines:

    # ---- shared <fragment> (generated from scripts/hooks/shared/<fragment>: edit there, then run splice.py) ----
    ...the fragment, byte for byte...
    # ---- end shared <fragment> ----

`python3 scripts/hooks/shared/splice.py` rewrites every such region from its fragment; `--check` writes nothing
and exits 1 naming each file whose region differs. The copies stay inside each hook on purpose: an installed hook
is one self-contained file (the mirror copies only the manifest roster) and starts no import to read them.
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(os.path.dirname(HERE))
BEGIN = re.compile(r"^# ---- shared ([A-Za-z0-9_.-]+) \(generated from scripts/hooks/shared/\1: "
                   r"edit there, then run splice\.py\) ----\n", re.M)


def targets():
    for sub, ext in (("hooks", ".sh"), ("prdt_cmd", ".py")):
        d = os.path.join(SCRIPTS, sub)
        for n in sorted(os.listdir(d)):
            if n.endswith(ext):
                yield os.path.join(d, n)


def fragment(name):
    with open(os.path.join(HERE, name), encoding="utf-8", newline="") as f:
        return f.read()


def splice(text):
    """(new text, fragment names used); raises ValueError on a region with no end line or no fragment."""
    out, pos, used = [], 0, []
    for m in BEGIN.finditer(text):
        if m.start() < pos:
            raise ValueError("nested region: " + m.group(1))
        name = m.group(1)
        end = "# ---- end shared %s ----\n" % name
        e = text.find(end, m.end())
        if e < 0:
            raise ValueError("no end line: " + name)
        out += [text[pos:m.end()], fragment(name)]
        pos = e
        used.append(name)
    out.append(text[pos:])
    return "".join(out), used


def main(argv):
    check = argv[1:2] == ["--check"]
    stale, writes = [], []
    for p in targets():   # every region is read before any file is written: a broken one writes nothing
        with open(p, encoding="utf-8", newline="") as f:
            old = f.read()
        try:
            new, _ = splice(old)
        except (ValueError, OSError) as e:
            sys.stderr.write("splice.py: %s: %s — nothing written\n" % (os.path.relpath(p, SCRIPTS), e))
            return 2
        if new != old:
            stale.append(os.path.relpath(p, SCRIPTS))
            writes.append((p, new))
    if not check:
        for p, new in writes:
            with open(p, "w", encoding="utf-8", newline="") as f:
                f.write(new)
    for s in stale:
        print(("stale: " if check else "spliced: ") + s)
    return 1 if (check and stale) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
