import json, os


def agent_transcript(tp, aid, sid):
    """This subagent's own transcript: `tp` when it is already `agent-<aid>.jsonl`, else
    `<dir of tp>/<sid>/subagents/agent-<aid>.jsonl`; None on a missing or `/`-bearing id."""
    if not (isinstance(aid, str) and aid and "/" not in aid and isinstance(tp, str) and tp):
        return None
    if os.path.basename(tp) == f"agent-{aid}.jsonl":
        return tp
    if isinstance(sid, str) and sid and "/" not in sid:
        return os.path.join(os.path.dirname(tp), sid, "subagents", f"agent-{aid}.jsonl")
    return None


def record_text(rec, require_user=True):
    """A transcript record's prompt text (a string content, or the first text block of a list), or None.
    require_user: only a `type: user` record counts (tool-notes passes False: it reads any first record)."""
    if not isinstance(rec, dict) or (require_user and rec.get("type") != "user"):
        return None
    content = (rec.get("message") or {}).get("content") if isinstance(rec.get("message"), dict) else None
    if isinstance(content, list):
        texts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        content = texts[0] if texts else None
    return content if isinstance(content, str) else None


def first_prompt(path, require_user=True):
    """The first record of the transcript at `path`, as record_text reads it; None when unreadable."""
    try:
        with open(path, encoding="utf-8") as f:
            rec = json.loads(f.readline())
    except Exception:
        return None
    return record_text(rec, require_user)


def ctx_line(prompt, loose=False):
    """(found_ctx, ctx-dict) from a dispatch prompt's `[ctx]` line: (False, None) unreadable, (True, {}) no line.
    Strict (default, T-789 parity): the first line starting `[ctx] {`, the rest of it one JSON object.
    loose (playbook-notice): the first line starting `[ctx]` holding a `{`, raw_decode from that `{` — a request
    may carry prose after the JSON on the same line (C-048 · C-057)."""
    if not isinstance(prompt, str):
        return False, None
    for line in prompt.split("\n"):
        if (line.startswith("[ctx]") and "{" in line) if loose else line.startswith("[ctx] {"):
            try:
                if loose:
                    obj, _ = json.JSONDecoder().raw_decode(line, line.index("{"))
                else:
                    obj = json.loads(line[len("[ctx] "):])
            except Exception:
                return False, None
            return (True, obj) if isinstance(obj, dict) else (False, None)
    return True, {}  # a prompt with no [ctx]: known, and no worktree
