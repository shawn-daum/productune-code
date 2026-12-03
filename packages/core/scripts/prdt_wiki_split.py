#!/usr/bin/env python3
"""prdt_wiki_split.py — cut wiki pages into chunk directories from a split map (T-1723).

    python3 prdt_wiki_split.py --map <wiki-split-map.md> --wiki <wiki store dir>
                               [--page <page> ...] [--relink] [--dry-run]

The map (Designer, `docs/productune/artifacts/v1.18/wiki-split-map.md`) has one
`## <n>. <page>` section per page holding one table
`| chunk | title | from | to | KB | status | version | ticket | links |`.
A row is one contiguous span of the page: from the `from` line up to (not
including) the `to` line. Anchors only — never line numbers:

- `BOF` = the first line, `EOF` = the end of the file;
- an anchor starting with `#` matches a WHOLE line; ` @<k>` after it picks the
  k-th of several identical heading lines;
- any other anchor matches the one line that STARTS with it.

Each anchor must hit exactly one line, rows must run in file order with every
row's `to` equal to the next row's `from`, and the spans joined must equal the
page byte for byte. A `(drop)` row is cut out and written nowhere (its title
says why). Every other row becomes `<wiki>/<page>/<chunk>.md`: frontmatter
(`title` · `status` · `version` · `ticket` · `links`, a `—` cell writes no key;
a `ticket` cell of several ids is written as a list) plus the span verbatim.
The page's own frontmatter does not survive as a file, so the first chunk
carries what the page said about itself: `page_title:` (the page's `title:`,
else its first `# ` heading — the line `prdt wiki reindex` writes for the
page) and the page's `links:` added to its own. A page's chunks are written
into a hidden temp directory and renamed into place, then `<page>.md` is
removed (a file and a directory of one name in one store is a lint error,
T-1703); a failure on the way leaves that page as it was.

`--relink` also applies the map's §「본문 안 링크 — 청크로 바꿀 것」 table: in the
chunk named under 있는 곳, the code span under 지금 is replaced by the link under
바꿀 주소 (exactly one occurrence, the target chunk must exist in the map), and
the chunk's `links` follow.

Any problem — an anchor that misses or hits twice, a gap or overlap, a coverage
mismatch, a bad chunk name, a `links` cell that differs from the span's own
`[[…]]` links, an existing `<page>/` directory — refuses the whole run before a
single byte is written. Exit 0 = written (or would be, with --dry-run), 1 =
refused, with every problem printed.
"""
import argparse
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

COLUMNS = ["chunk", "title", "from", "to", "KB", "status", "version", "ticket", "links"]
DROP = "(drop)"
EMPTY = "—"
PAGE_HEAD = re.compile(r"^## \d+\. ([a-z]+--[A-Za-z0-9._-]+)\s*$")
CHUNK_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
LINK = re.compile(r"\[\[([^\]]+)\]\]")
RELINK_HEAD = "### 본문 안 링크 — 청크로 바꿀 것"
CODE = re.compile(r"`([^`]+)`")


class Refused(Exception):
    pass


def _cells(line):
    s = line.strip()
    if not (s.startswith("|") and s.endswith("|")):
        return None
    return [c.strip() for c in s[1:-1].split("|")]


def _is_rule(cells):
    return all(re.fullmatch(r":?-+:?", c) for c in cells)


def parse_map(text):
    """{page: [row dict, …]} in map order, plus the relink rows. Raises Refused."""
    pages, relinks, problems = {}, [], []
    page = None
    in_table = False
    in_relink = False
    for n, line in enumerate(text.splitlines(), 1):
        m = PAGE_HEAD.match(line)
        if m or line.startswith("## ") or line.startswith("### "):
            in_table = False
            in_relink = line.strip() == RELINK_HEAD
            if not line.startswith("### "):
                page = m.group(1) if m else None
            if m:
                if page in pages:
                    problems.append(f"map line {n}: page {page} has two sections")
                pages[page] = []
            continue
        cells = _cells(line)
        if cells is None:
            in_table = False
            continue
        if _is_rule(cells):
            continue
        if page is not None:
            if cells == COLUMNS:
                in_table = True
                continue
            if not in_table:
                continue
            if len(cells) != len(COLUMNS):
                problems.append(f"map line {n}: {len(cells)} cells, expected {len(COLUMNS)}")
                continue
            row = dict(zip(COLUMNS, cells))
            row["line"] = n
            pages[page].append(row)
        elif in_relink:
            if cells[0].startswith("있는 곳"):
                continue
            if len(cells) != 5:
                problems.append(f"map line {n}: relink row has {len(cells)} cells, expected 5")
                continue
            old, new = CODE.findall(cells[2]), CODE.findall(cells[3])
            if len(old) != 1 or len(new) != 1:
                problems.append(f"map line {n}: relink row needs one code span under 지금 and one under 바꿀 주소")
                continue
            relinks.append({"chunk": cells[0].strip("`"), "old": old[0], "new": new[0], "line": n})
    for p, rows in pages.items():
        if not rows:
            problems.append(f"map: page {p} has no chunk table")
    if problems:
        raise Refused("\n".join(problems))
    return pages, relinks


def find_anchor(lines, anchor):
    """Index of the line `anchor` names (len(lines) for EOF). Raises Refused."""
    if anchor == "BOF":
        return 0
    if anchor == "EOF":
        return len(lines)
    m = re.fullmatch(r"(.*) @(\d+)", anchor)
    base, k = (m.group(1), int(m.group(2))) if m and anchor.startswith("#") else (anchor, None)
    if base.startswith("#"):
        hits = [i for i, l in enumerate(lines) if l.rstrip("\r\n") == base]
    else:
        hits = [i for i, l in enumerate(lines) if l.startswith(base)]
    if k is not None:
        if not 1 <= k <= len(hits) or len(hits) < 2:
            raise Refused(f"anchor {anchor!r}: {len(hits)} line(s) match, @{k} names none")
        return hits[k - 1]
    if len(hits) != 1:
        raise Refused(f"anchor {anchor!r}: {len(hits)} lines match, expected exactly 1")
    return hits[0]


def _links_cell(cell):
    return [] if cell == EMPTY else [x.strip() for x in cell.split(",") if x.strip()]


def _body_links(body):
    out = []
    for m in LINK.finditer(body):
        if m.group(1) not in out:
            out.append(m.group(1))
    return out


def page_head(text):
    """(title or None, [links]) the page says about itself: frontmatter `title:`
    and `links:` (inline `[a, b]` or a `- a` block), else the first `# ` line."""
    title, links = None, []
    lines = text.splitlines()
    end = 0
    if lines and lines[0].strip() == "---":
        for n in range(1, len(lines)):
            if lines[n].strip() == "---":
                end = n + 1
                break
        key = None
        for line in lines[1:max(end - 1, 1)]:
            m = re.match(r"([A-Za-z_][\w-]*):\s*(.*)$", line)
            if m:
                key, val = m.group(1), m.group(2).strip()
                if key == "title" and val:
                    title = val.strip("'\"")
                elif key == "links" and val.startswith("[") and val.endswith("]"):
                    links += [x.strip().strip("'\"") for x in val[1:-1].split(",") if x.strip()]
            elif key == "links" and re.match(r"\s*-\s+\S", line):
                links.append(line.strip()[1:].strip().strip("'\""))
    if not title:
        title = next((l[2:].strip() for l in lines[end:] if l.startswith("# ") and l[2:].strip()), None)
    return title, links


def cut_page(page, raw, rows):
    """[(chunk, frontmatter dict, span text)] for one page. Raises Refused."""
    text = raw.decode("utf-8")
    lines = text.splitlines(keepends=True)
    problems, out, spans = [], [], []
    for k, r in enumerate(rows):
        where = f"{page} map line {r['line']}"
        if k == 0 and r["from"] != "BOF":
            problems.append(f"{where}: first row must start at BOF")
        if k + 1 < len(rows) and r["to"] != rows[k + 1]["from"]:
            problems.append(f"{where}: to {r['to']!r} is not the next row's from {rows[k + 1]['from']!r}")
        if k + 1 == len(rows) and r["to"] != "EOF":
            problems.append(f"{where}: last row must end at EOF")
        try:
            i, j = find_anchor(lines, r["from"]), find_anchor(lines, r["to"])
        except Refused as e:
            problems.append(f"{where}: {e}")
            continue
        if j <= i:
            problems.append(f"{where}: span {r['from']!r} → {r['to']!r} is empty or backwards")
            continue
        spans.append((i, j))
        body = "".join(lines[i:j])
        chunk = r["chunk"]
        if chunk == DROP:
            continue
        if not CHUNK_NAME.fullmatch(chunk) or len(chunk.encode()) > 200:
            problems.append(f"{where}: chunk name {chunk!r} is not kebab-case")
            continue
        if any(c == chunk for c, _, _ in out):
            problems.append(f"{where}: chunk name {chunk} used twice")
        if r["status"] not in ("live", "superseded"):
            problems.append(f"{where}: status {r['status']!r} is not live|superseded")
        links = _links_cell(r["links"])
        if links != _body_links(body):
            problems.append(f"{where}: links cell {links} differs from the span's [[…]] {_body_links(body)}")
        fm = {"title": r["title"], "status": r["status"], "order": k + 1}
        for key in ("version", "ticket"):
            if r[key] != EMPTY:
                fm[key] = r[key]
        fm["links"] = links
        out.append((chunk, fm, body))
    if out:
        title, links = page_head(text)
        if title:
            out[0][1]["page_title"] = title
        out[0][1]["page_links"] = links
    if not problems:
        joined = b"".join("".join(lines[i:j]).encode("utf-8") for i, j in spans)
        if joined != raw:
            problems.append(f"{page}: spans joined are {len(joined)} B, the page is {len(raw)} B — not byte-identical")
    if problems:
        raise Refused("\n".join(problems))
    return out


def render_chunk(fm, body):
    head = ["---", f"title: {fm['title']}"]
    if "order" in fm:
        head.append(f"order: {fm['order']}")
    if fm.get("page_title"):
        head.append(f"page_title: {fm['page_title']}")
    head.append(f"status: {fm['status']}")
    if "version" in fm:
        head.append(f"version: {fm['version']}")
    if "ticket" in fm:
        ids = _links_cell(fm["ticket"])
        # several ids → a list: doctor E2 reads `T-1, T-2` as one bad id
        head.append(f"ticket: [{', '.join(ids)}]" if len(ids) > 1 else f"ticket: {fm['ticket']}")
    links = fm["links"] + [l for l in fm.get("page_links") or [] if l not in fm["links"]]
    if links:
        head.append(f"links: [{', '.join(links)}]")
    return "\n".join(head + ["---", ""]) + body


def plan(map_text, wiki, only=(), relink=False):
    """{page: [(chunk, text)]} — every file the run would write. Raises Refused."""
    pages, relinks = parse_map(map_text)
    unknown = [p for p in only if p not in pages]
    if unknown:
        raise Refused(f"--page not in the map: {', '.join(unknown)}")
    chosen = [p for p in pages if not only or p in only]
    problems, cut = [], {}
    for page in chosen:
        src, dst = wiki / f"{page}.md", wiki / page
        if dst.exists():
            problems.append(f"{page}: {dst} already exists")
            continue
        if not src.is_file():
            problems.append(f"{page}: {src} is not a file")
            continue
        try:
            cut[page] = cut_page(page, src.read_bytes(), pages[page])
        except Refused as e:
            problems.append(str(e))
    if relink and not problems:
        known = {f"{p}/{r['chunk']}" for p, rows in pages.items() for r in rows if r["chunk"] != DROP}
        for rl in relinks:
            page, _, chunk = rl["chunk"].partition("/")
            if page not in cut:
                continue
            target = LINK.findall(rl["new"])
            if len(target) != 1 or target[0] not in known:
                problems.append(f"map line {rl['line']}: relink target {rl['new']} is not a chunk in the map")
                continue
            hit = [n for n, (c, _, _) in enumerate(cut[page]) if c == chunk]
            if not hit:
                problems.append(f"map line {rl['line']}: relink chunk {rl['chunk']} is not in the map")
                continue
            c, fm, body = cut[page][hit[0]]
            if body.count(rl["old"]) != 1:
                problems.append(f"map line {rl['line']}: {rl['old']!r} occurs {body.count(rl['old'])}× in {rl['chunk']}, expected 1")
                continue
            body = body.replace(rl["old"], rl["new"])
            fm = dict(fm, links=_body_links(body))
            cut[page][hit[0]] = (c, fm, body)
    if problems:
        raise Refused("\n".join(problems))
    return {p: [(c, render_chunk(fm, body)) for c, fm, body in rows] for p, rows in cut.items()}


def _write_chunk(path, text):
    path.write_text(text, encoding="utf-8")


def write(wiki, planned):
    """Page by page: chunks into a hidden temp directory (`.`-names are not read
    as pages), renamed to `<page>/`, then `<page>.md` removed. Any failure
    removes what this page's write made and re-raises, the page file untouched."""
    for page, files in planned.items():
        tmp = Path(tempfile.mkdtemp(prefix=f".{page}.split-", dir=wiki))
        um = os.umask(0)
        os.umask(um)
        os.chmod(tmp, 0o777 & ~um)   # mkdtemp's 0700, not a plain mkdir's mode
        dst = wiki / page
        moved = False
        try:
            for chunk, text in files:
                _write_chunk(tmp / f"{chunk}.md", text)
            os.rename(tmp, dst)
            moved = True
            (wiki / f"{page}.md").unlink()
        except BaseException:
            shutil.rmtree(dst if moved else tmp, ignore_errors=True)
            raise


def main(argv=None):
    ap = argparse.ArgumentParser(description="Cut wiki pages into <page>/<chunk>.md from a split map (T-1723).")
    ap.add_argument("--map", required=True, type=Path, help="the split map (.md)")
    ap.add_argument("--wiki", required=True, type=Path, help="the wiki store directory to split in place")
    ap.add_argument("--page", action="append", default=[], help="split only this page (repeatable)")
    ap.add_argument("--relink", action="store_true", help="also apply the map's chunk re-point links")
    ap.add_argument("--dry-run", action="store_true", help="check and report, write nothing")
    a = ap.parse_args(argv)
    try:
        planned = plan(a.map.read_text(encoding="utf-8"), a.wiki, a.page, a.relink)
    except Refused as e:
        print("refused — nothing written:", file=sys.stderr)
        print(str(e), file=sys.stderr)
        return 1
    if not a.dry_run:
        write(a.wiki, planned)
    for page, files in planned.items():
        print(f"{page}: {len(files)} chunks{' (dry run)' if a.dry_run else ''}")
    print(f"{'would split' if a.dry_run else 'split'} {len(planned)} pages into "
          f"{sum(len(f) for f in planned.values())} chunks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
