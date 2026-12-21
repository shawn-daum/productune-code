PRDT_QUOTE_PY='import sys
# T-1783: a body whose every non-blank line is EXACTLY the heading an override file
# opens with carries no rule: `# <Persona> overrides — this machine.`, and only when
# the caller names them, `# <Persona> · <playbook> overrides — this machine.` (that
# file’s own playbook) and `# <Persona> — project overrides (<project>)` (the
# resolved project root’s dir name). Free text in either slot is a body.
# `skip-empty <project> <playbook>` (args 3-5) prints nothing for such a body;
# `--nonempty <dir> <name>…` prints the names whose <dir>/<name>.md is not one.
# Any other line, an indent, a NUL or a non-UTF-8 byte is a body (rendered as before).
def heading_only(text, proj, pb):
    ok = set()
    for who in ("PO", "Designer", "Developer", "QA"):
        ok.add("# %s overrides \u2014 this machine." % who)
        if pb:
            ok.add("# %s \u00b7 %s overrides \u2014 this machine." % (who, pb))
        if proj:
            ok.add("# %s \u2014 project overrides (%s)" % (who, proj))
    return all(not ln or ln in ok for ln in (s.rstrip() for s in text.lstrip("\ufeff").splitlines()))
if sys.argv[1] == "--nonempty":
    for n in sys.argv[3:]:
        try:
            raw = open("%s/%s.md" % (sys.argv[2], n), "rb").read()
            empty = b"\x00" not in raw and heading_only(raw.decode("utf-8"), "", n)
        except Exception:
            empty = False
        if not empty:
            print(n)
    raise SystemExit(0)
p, noun = sys.argv[1], sys.argv[2]
# T-517: the path is interpolated INLINE in the notice below, so it gets the same
# break classes the body gets — but inline there is no line of its own to gutter,
# so an offending path is withheld whole (see the safe_path block above; this is
# the same shape match, in the language this program is written in). `shown` is a
# DISPLAY value only: `p` stays the real path, because that is what has to open.
shown = p
if any(c in p for c in "\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029"):
    shown = "<path withheld: the resolved path holds a line break, so it is not printed \u2014 its tail would stand at column 0, where this block owns its structure (T-517)>"
def withheld(why):
    sys.stdout.write("| (%s withheld: %s. The file is %s — nothing from it appears in this block.)\n" % (noun, why, shown))
    raise SystemExit(0)
try:
    raw = open(p, "rb").read()
except OSError:
    withheld("it could not be read")
if b"\x00" in raw:
    withheld("it holds NUL bytes, so it is not the UTF-8 text this gutter can carry line by line — an editor saving .md as UTF-16 does this; re-save it as UTF-8")
try:
    text = raw.decode("utf-8")
except UnicodeDecodeError:
    withheld("it is not valid UTF-8 — re-save it as UTF-8")
if sys.argv[3:4] == ["skip-empty"] and heading_only(text, *(sys.argv[4:6] + ["", ""])[:2]):
    raise SystemExit(0)
sys.stdout.write("".join("| %s\n" % ln for ln in (text.splitlines() or [""])))
'
