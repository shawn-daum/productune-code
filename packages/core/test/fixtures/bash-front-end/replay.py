#!/usr/bin/env python3
"""T-1835: the union verdict table of the four hooks that parse a Bash command (moment-overrides-gate ·
playbook-notice · tool-notes · worktree-guard), one row per command string, verdict per context × hook.

  replay.py run   <tree> <rows.json> <out.json> <ctx-dir> [--jobs N]   build a table (rows: [{"cmd","src"}])
  replay.py check <tree> <table.json> <ctx-dir> [--rows i,j,...] [--jobs N]   rerun rows, print every changed cell
<tree> = the directory holding packages/core; <ctx-dir> is deleted and rebuilt (HOME · PRDT_HOME · a project
with a ticket, a code checkout and a track worktree). Commands carry @@SB@@ @@P@@ @@PH@@ @@H@@ @@WT@@ @@CORE@@
placeholders for those paths. A cell = {v: allow|notice|deny|…, bytes, sha} of stdout with the tree and ctx
paths folded to {TREE} · {SB}. Contexts: po (prdt-po), dev (prdt-developer worker with a worktree [ctx]),
main (no agent_type); each row gets its own session / agent id, so once-per-session markers never carry over.

Nothing about the caller may reach a verdict (a vitest run flipped 3 dev cells against a direct run, T-1835):
  - the context always sits at <ctx-dir>/scratchpad/replay, so every path in it has a `scratchpad` segment whose
    next segment is not the row dispatch id (worktree-guard's scratch-run guard, tool-notes' pid-file rule both read
    that segment) — the baseline table was recorded under a session scratchpad; <ctx-dir> must lie under a temp root
    (/tmp · /var/folders), which worktree-guard treats apart from the session's own folders;
  - `ps` is a stub on PATH printing one fixed process table (a vitest suite running, no pgrep loop): tool-notes'
    suite-running and sibling-pgrep checks otherwise read the host's live processes.
"""
import concurrent.futures as cf, hashlib, json, os, shutil, subprocess, sys

HOOKS = ["prdt-moment-overrides-gate", "prdt-playbook-notice", "prdt-tool-notes", "prdt-worktree-guard"]
CTXS = ["po", "dev", "main"]


TMP_ROOTS = ("/private/tmp/", "/private/var/folders/")
# tool-notes runs `ps -axo args=` (suite running?) and `ps -axww -o pid=,ppid=,command=` (a sibling pgrep loop?)
PS_STUB = """#!/bin/sh
# replay.py stub: one fixed process table, whatever runs on the host
case "$*" in
  *pid=*) echo "    1     0 node /replay/node_modules/vitest/vitest.mjs run" ;;
  *) echo "node /replay/node_modules/vitest/vitest.mjs run" ;;
esac
"""


def setup(tree, root):
    """Rebuild <root> and the context at <root>/scratchpad/replay; returns the placeholder map (+ @@BIN@@)."""
    core = os.path.join(tree, "packages", "core")
    if not (root + "/").startswith(TMP_ROOTS):
        sys.exit(f"replay.py: ctx-dir {root} is not under a temp root ({' · '.join(TMP_ROOTS)})")
    if os.path.lexists(root):
        shutil.rmtree(root)
    sb = os.path.join(root, "scratchpad", "replay")
    P, PH, H = os.path.join(sb, "proj"), os.path.join(sb, "prdt"), os.path.join(sb, "home")
    for d in (os.path.join(P, ".prdt"), os.path.join(P, "code", "src"), os.path.join(P, "tracks", "T-9", "src"),
              os.path.join(P, "docs", "_shared", "wiki"), os.path.join(P, "docs", "p", "tickets"),
              os.path.join(PH, "run", "tracks"), os.path.join(PH, "overrides"), os.path.join(H, ".claude"),
              os.path.join(sb, "scratchpad"), os.path.join(sb, "projects", "sess-po"),
              os.path.join(sb, "projects", "sess-dev", "subagents")):
        os.makedirs(d, exist_ok=True)
    w = lambda p, s: open(p, "w").write(s)
    w(os.path.join(P, ".prdt", "po-state.json"), "{}")
    w(os.path.join(P, ".prdt", "config.json"), json.dumps({"slug": "p", "code": {"dir": "code"}}))
    w(os.path.join(P, "docs", "p", "tickets", "T-1.md"), "---\nid: T-1\nstatus: open\n---\n")
    w(os.path.join(H, ".claude", "settings.json"), "{}")
    shutil.copytree(os.path.join(core, "discipline"), os.path.join(PH, "discipline"))
    shutil.copy(os.path.join(core, "doctrine.md"), os.path.join(PH, "doctrine.md"))
    w(os.path.join(PH, "overrides", "po.md"), "# po\n- @ticket: every ticket names one owner\n")
    po_prompt = "[ctx] " + json.dumps({"slug": "s", "goal": "g", "user_lang": "ko"}) + "\n\ndo it"
    w(os.path.join(sb, "projects", "sess-po.jsonl"),
      json.dumps({"type": "user", "message": {"role": "user", "content": po_prompt}}) + "\n")
    w(os.path.join(sb, "projects", "sess-main.jsonl"), "")
    os.makedirs(os.path.join(sb, "bin"))
    w(os.path.join(sb, "bin", "ps"), PS_STUB)
    os.chmod(os.path.join(sb, "bin", "ps"), 0o755)
    return {"@@SB@@": sb, "@@P@@": P, "@@PH@@": PH, "@@H@@": H, "@@WT@@": os.path.join(P, "tracks", "T-9"),
            "@@CORE@@": core}


def dev_prompt(sb, i):
    ctx = {"slug": "s", "goal": "g", "change_meta": {"files": [], "user_facing": False, "risk_flags": [], "stage": "build"},
           "acceptance": ["a"], "wiki_refs": [], "user_lang": "ko", "prd_path": "docs/p/prd/PRD.md#v1.0",
           "dispatch_id": "d-row", "worktree": os.path.join(sb, "proj", "tracks", "T-9")}
    return json.dumps({"type": "user", "agentId": f"r{i}", "message": {"role": "user", "content": "[ctx] " + json.dumps(ctx) + "\n\nWHAT: x"}}) + "\n"


def event(ctx, i, cmd, sb, P):
    if ctx == "po":
        ev = {"session_id": f"po{i}", "transcript_path": os.path.join(sb, "projects", "sess-po.jsonl"), "cwd": P,
              "agent_type": "prdt-po"}
    elif ctx == "dev":
        tp = os.path.join(sb, "projects", "sess-dev", "subagents", f"agent-r{i}.jsonl")
        if not os.path.exists(tp):
            open(tp, "w").write(dev_prompt(sb, i))
        ev = {"session_id": "sess-dev", "transcript_path": os.path.join(sb, "projects", "sess-dev.jsonl"),
              "cwd": os.path.join(P, "tracks", "T-9"), "agent_id": f"r{i}", "agent_type": "prdt-developer"}
    else:
        ev = {"session_id": f"m{i}", "transcript_path": os.path.join(sb, "projects", "sess-main.jsonl"), "cwd": P}
    ev.update({"permission_mode": "default", "hook_event_name": "PreToolUse", "tool_name": "Bash",
               "tool_input": {"command": cmd, "description": "x"}, "tool_use_id": f"toolu_{i}"})
    return json.dumps(ev, ensure_ascii=False, separators=(",", ":"))


def classify(rc, out):
    if rc is None:
        return "timeout"
    s = out.strip()
    if not s:
        return "allow" if rc == 0 else f"exit{rc}"
    try:
        h = json.loads(s).get("hookSpecificOutput", {})
    except Exception:
        return "garbage"
    if h.get("permissionDecision") == "deny":
        return "deny"
    if h.get("additionalContext"):
        return "notice"
    return "other"


def main(argv):
    mode = argv[1]
    jobs = int(argv[argv.index("--jobs") + 1]) if "--jobs" in argv else 8
    tree = os.path.realpath(argv[2])
    if mode == "run":
        rows, out_p, sb = json.load(open(argv[3])), argv[4], argv[5]
        pick = list(range(len(rows)))
    else:
        table, sb = json.load(open(argv[3])), argv[4]
        rows = table["rows"]
        pick = [int(x) for x in argv[argv.index("--rows") + 1].split(",")] if "--rows" in argv else list(range(len(rows)))
    root = os.path.join(os.path.realpath(os.path.dirname(os.path.abspath(sb))), os.path.basename(sb))   # hooks print real paths
    subs = setup(tree, root)
    sb = subs["@@SB@@"]
    hooks_dir = os.path.join(tree, "packages", "core", "scripts", "hooks")
    env = {"PATH": os.path.join(sb, "bin") + ":/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin", "HOME": subs["@@H@@"], "PRDT_HOME": subs["@@PH@@"],
           "SHELL": "/bin/zsh", "LANG": "en_US.UTF-8", "TMPDIR": os.path.join(sb, "scratchpad")}

    def expand(c):
        for k, v in subs.items():
            c = c.replace(k, v)
        return c

    def norm(s):
        return s.replace(tree, "{TREE}").replace(sb, "{SB}")

    def one(job):
        i, ctx, hook = job
        cmd = expand(rows[i]["cmd"])
        ev = event(ctx, i, cmd, sb, subs["@@P@@"])
        try:
            r = subprocess.run(["bash", os.path.join(hooks_dir, hook + ".sh")], input=ev.encode("utf-8"),
                               capture_output=True, env=env, cwd=subs["@@P@@"], timeout=60)
            rc, out = r.returncode, r.stdout.decode("utf-8", "replace")
        except subprocess.TimeoutExpired:
            rc, out = None, ""
        n = norm(out)
        return i, ctx, hook, {"v": classify(rc, out), "bytes": len(n.encode("utf-8")),
                              "sha": hashlib.sha256(n.encode("utf-8")).hexdigest()[:16]}

    # the dev transcripts first (one writer), then the hooks in parallel
    for i in pick:
        event("dev", i, "", sb, subs["@@P@@"])
    jobs_l = [(i, c, h) for i in pick for c in CTXS for h in HOOKS]
    res = [dict(cmd=r["cmd"], src=r.get("src", ""), v={c: {} for c in CTXS}) for r in rows]
    with cf.ThreadPoolExecutor(jobs) as ex:
        for i, ctx, hook, v in ex.map(one, jobs_l):
            res[i]["v"][ctx][hook.replace("prdt-", "")] = v
    if mode == "check":
        bad = 0
        for i in pick:
            for c in CTXS:
                for h, was in rows[i]["v"][c].items():
                    now = res[i]["v"][c].get(h)
                    if now != was:
                        bad += 1
                        print(json.dumps({"row": i, "ctx": c, "hook": h, "cmd": rows[i]["cmd"], "was": was, "now": now}))
        print(f"checked {len(pick)} rows, {bad} changed cells")
        return 1 if bad else 0
    json.dump({"hooks": HOOKS, "contexts": CTXS, "rows": res}, open(out_p, "w"), ensure_ascii=False, indent=1)
    from collections import Counter
    cnt = Counter((c, h, r["v"][c][h.replace("prdt-", "")]["v"]) for r in res for c in CTXS for h in HOOKS)
    for k in sorted(cnt):
        print(k, cnt[k])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
