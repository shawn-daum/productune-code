"""T-1769: replay the offline selection fixture (fixture.json) through the shared reader
scripts/hooks/shared/wiki_notice.py. argv: <fragment> <scratch dir>. Builds a project in the scratch dir
(.prdt/po-state.json, docs/_shared/wiki-notice.md + wiki chunk stubs, a code/ checkout, PRDT_HOME/wiki), then
prints one JSON object: per moment the ≤3 addresses a fresh session is shown, and the relevant / irrelevant
counts for the moment rules and the command rules."""
import json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
frag, sb = sys.argv[1], sys.argv[2]
root = os.path.join(sb, "proj")
home = os.path.join(sb, "prdt-home")
os.makedirs(os.path.join(root, ".prdt"), exist_ok=True)
open(os.path.join(root, ".prdt", "po-state.json"), "w").write("{}")
os.makedirs(os.path.join(root, "code", ".git"), exist_ok=True)
os.makedirs(os.path.join(root, "docs", "_shared"), exist_ok=True)
shutil.copy(os.path.join(HERE, "wiki-notice.md"), os.path.join(root, "docs", "_shared", "wiki-notice.md"))
shutil.copytree(os.path.join(HERE, "wiki"), os.path.join(root, "docs", "_shared", "wiki"), dirs_exist_ok=True)
shutil.copytree(os.path.join(HERE, "machine-wiki"), os.path.join(home, "wiki"), dirs_exist_ok=True)
os.environ["PRDT_HOME"] = home
ns = {}
exec(open(frag, encoding="utf-8").read(), ns)
fx = json.load(open(os.path.join(HERE, "fixture.json"), encoding="utf-8"))
rows = ns["wn_rows"](root)
cap = ns["WN_MAX"]

shown = {}
for mid, m in fx["moments"].items():
    paths = [os.path.join(root, "code", m["path"])] if "path" in m else ([os.path.join(root, m["meta_path"])] if "meta_path" in m else [])
    shown[mid] = ns["wn_select"](root, rows, paths=paths, features=[m.get("feature")], stages=[m.get("stage")],
                                 slug=m.get("slug"))[:cap]
for cid, c in fx["commands"].items():
    shown[cid] = ns["wn_select"](root, rows, cmd=c["cmd"], cwd=os.path.normpath(os.path.join(root, c["cwd"])))[:cap]
every = {a for r in rows for a in r["addrs"]}


def tally(rules):
    rel = [0, 0]; irr = [0, 0]; misses = []; false = []
    for r in rules:
        for mid in r["relevant"]:
            rel[1] += 1
            if set(r["targets"]) & set(shown[mid]):
                rel[0] += 1
            else:
                misses.append(r["rule"] + "@" + mid)
        if r["targets"]:
            for mid in r["irrelevant"]:
                irr[1] += 1
                if set(r["targets"]) & set(shown[mid]):
                    irr[0] += 1; false.append(r["rule"] + "@" + mid)
    return {"relevant": rel, "irrelevant": irr, "misses": misses, "false": false}


print(json.dumps({"shown": shown, "lines": {k: ns["wn_line"](root, v) for k, v in shown.items() if v}, "moments": tally(fx["rules"]), "commands": tally(fx["cmd_rules"]),
                  "outside_table": sorted({a for v in shown.values() for a in v} - every),
                  "max_per_line": max(len(v) for v in shown.values())}, ensure_ascii=False, indent=1))
