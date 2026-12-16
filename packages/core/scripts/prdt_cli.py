"""prdt — productune v1 CLI.

Subcommands: init · doctor · wiki (search|refs|reindex|lint|promote) · tickets · schedule · track (open|review|merge) · features (vocab|migrate) · artifacts (sync|check|migrate) · history · usage · meta (log|remote|push|bootstrap|split) · menus · migrate
Design SoT: docs/prdt-v1-design.md (§6 tickets, §7 wiki, §8b machine wiki + override
layers, §9 doctor, §10 CLI, §11 caps).
md + frontmatter is the SoT; .prdt/index.db is a derived, rebuildable index.
"""
# T-1170: this is the CLI body; the `prdt` launcher beside it runs it from the bytecode cache
# in the launcher's own namespace (`__file__` / `__name__` are the launcher's). Never run it directly.
import argparse, collections, contextlib, difflib, errno, fcntl, fnmatch, hashlib, io, json, math, os, re, shlex, shutil, sqlite3, stat, statistics, subprocess, sys, unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path

# T-1147: the lane computation and what it needs live in prdt_lanes.py (shared with statusline-prdt.sh)
# Resolve it beside THIS file even when prdt is loaded by importlib or run isolated (-I), where the
# script directory is not on sys.path.
_HERE = os.path.dirname(os.path.realpath(__file__))
if _HERE not in sys.path:
    sys.path.append(_HERE)
from prdt_lanes import (
    COUNTED_STAGES,
    is_calendar_date,
    meta_git_dir,
    _scrubbed_git_env,
    _git,
    META_GIT_HARDEN,
    HOOK_GIT_HARDEN,
    hook_git_argv,
    _META_CONFIG_ALLOWED,
    _meta_trust_cache,
    _META_URL_SCHEMES,
    META_LOCAL_REMOTE_RULE,
    _meta_remote_url_problem,
    _meta_gitfile_problem,
    meta_repo_present,
    meta_git_trust_problem,
    DISPATCH_GRACE_S,
    DISPATCH_IDLE_MIN,
    DISPATCH_STALE_HOURS,
    DOCS_SHARED,
    DocsLayoutError,
    LANE_BESTEFFORT_NAME,
    lane_check_name,
    LANE_GATE_PATH_RE,
    work_ticket_waits_on_options,
    options_linked_ids,
    waits_on_user_now,
    decision_path_answered,
    DECISION_ANSWER_KEYS,
    _fm_quote_value,
    decision_answer,
    decision_answer_fm,
    dep_open_in,
    LANE_HEADING_RE,
    LANE_NAME_RE,
    LEGACY_ASSIGNEE_RE,
    LINE_NAME_RE,
    PRODUCT_RESERVED_NAMES,
    lanes_for,
    real_lanes,
    is_jatturi_record,
    is_lane_record,
    jatturi_lookalike_warnings,
    line_product,
    PRD_H4_RE,
    PRD_ITEM_KEY_RE,
    PRD_ITEM_RE,
    PRD_VERSION_HEADING_RE,
    PRODUCT_DOCS_KINDS,
    SCHEDULE_DISPATCHABLE,
    TICKET_INDEX_FIELDS,
    TICKET_PLACES,
    TICKET_STATUS,
    TICKET_TYPES,
    VERSION_ID_RE,
    _dispatch_state,
    _dispatch_transcript,
    _index_fields,
    _lane_find_gate_ticket,
    _lane_gate_rows,
    _lane_longest_ending_at,
    _line_config_entries,
    _line_st,
    _md_structural_lines,
    _need_product,
    _prd_h4_items,
    _prd_line_headings,
    _prd_open_section,
    _prd_version_headings,
    _product_from_docs_path,
    _products_key,
    _resource_project_slug,
    _scan_ticket_dir,
    _schedule_in_flight,
    _schedule_tickets,
    _ticket_num_key,
    _version_id_canon,
    compute_lanes,
    lane_pick,
    compute_schedule,
    FIRST_TRY_PATHS,
    early_lane_cell,
    early_slice_lines,
    current_product,
    docs_layout,
    docs_path,
    index_list,
    index_scalar,
    is_version_path_id,
    join_line_id,
    line_state,
    norm_assignee,
    parse_frontmatter,
    parse_frontmatter_text,
    read_ticket_text,
    prdt_home,
    product_dir_name,
    product_docs_dir,
    product_docs_dirs,
    project_line_names,
    gate_lines,
    project_lines,
    project_products,
    read_json,
    resolve_docs_ref,
    scan_tickets,
    shared_docs_dir,
    split_line_id,
    merge_change_funcs,
    tidy_first,
    tidy_first_file,
    tidy_first_lines,
    hunk_funcs,
)
from prdt_safe_fs import note_home_write  # T-1134: self-report machine-home writes to the test tripwire
from importlib.machinery import SourceFileLoader as _SourceFileLoader


# T-1585: the CLI body is split into per-command parts in prdt_cmd/ beside this file. `_cli_part(name)`
# executes prdt_cmd/<name>.py into THIS module's namespace at the point the call sits — where that code
# used to be — so every name, import-time order, `__file__` and an importer's monkeypatching stay what
# they were when the code lived here. Bytecode is cached in prdt_cmd/__pycache__.
# CLI_PARTS = every part; install.sh, the GUI mirror and doctor's bin-helper check ship and check them.
CLI_PARTS = ("menus", "init_prompt", "meta_split", "trust", "meta_doctor", "meta_prepush", "init", "wiki_refs", "index", "wiki", "settings", "tickets", "place_gate", "deploy_target", "effect_check", "cases", "viewer", "tickets_cmd", "po_launch", "decisions", "tickets_prior", "po", "update", "update_check", "release_checks", "update_check_run", "meta_backup", "usage", "meta", "doctor_mirror", "agent_stubs", "test_setup", "artifacts", "features", "ticket_checks", "prd_layout", "doctor_verdict", "edge_checks", "prd_form", "close_drift", "edges_table", "discipline_delivery", "moment", "discipline_caps", "track", "resource_markers", "schedule", "deploy", "schedule_report", "resource", "design_tokens", "shipped_version", "doctor", "layout", "preflight", "env", "wordlist", "env_store", "test_cloud", "canon_seen")


def _cli_part(name):
    here = os.path.dirname(os.path.realpath(__file__))
    f = os.path.join(here, "prdt_cmd", name + ".py")
    if not os.path.isfile(f):
        raise ImportError(f"prdt: {f} is missing — the CLI body's part `{name}` ships in "
                          f"{os.path.join(here, 'prdt_cmd')}; re-run install.sh (`prdt update`) to restore it")
    exec(_SourceFileLoader(f"prdt_cmd.{name}", f).get_code(f"prdt_cmd.{name}"), globals())


# T-1584: command record for `prdt track merge`'s test selection. A land's traced test run hands every
# process a test spawns PRDT_TRACE_CMD = [[trace dir, test file], …] (one pair per traced run it sits
# under: a land inside a test inside a land has two); a CLI run appends [test, "c", <top-level command>]
# to each trace dir, and the land records which commands each test ran. "*" = this body was loaded by an
# importer (in-process use: any function may run).
def _trace_cmd(cmd):
    raw = os.environ.get("PRDT_TRACE_CMD")
    if not raw:
        return
    try:
        pairs = json.loads(raw)
        for out, test in pairs:
            # the trace dir is a private temp dir outside any .prdt/ — state_append still opens it O_NOFOLLOW (T-1584 ratchet)
            state_append(out, os.path.join(out, f"cli-{os.getpid()}.jsonl"), json.dumps([test, "c", cmd]) + "\n", mode=0o600)
    except Exception:
        pass  # a record that cannot be written is a missing record: the land keeps the test


STAGES = ("define", "build", "ship", "retro", "idle")
WIKI_TYPES = ("decision", "fact", "learning", "feature", "retro", "term")
PERSONAS = ("po", "designer", "developer", "qa")
# Ticket `assignee` vocabulary: the personas plus `user` — work only the person's
# own hands can do (contracts §Tickets). Pre-rename tickets spell personas
# `pdt-developer`; normalize on read so one filter value covers both spellings
# (same rule the GUI applies in views/versionHistory/helpers.ts).
ASSIGNEES = PERSONAS + ("user",)

# ── ticket frame (T-685) — the ONE definition `tickets new`, `tickets fmt` and
# any future doctor check share (contracts/tickets.md annex: "H2 keys, this
# order, nothing else"). `required` reads: "always" · "optional" · a
# frontmatter condition ("decision" → only `type: decision` · "done" → only
# `status: done`) — `tickets fmt --check` enforces exactly this, never a
# second copy of it.
TICKET_FRAME_KEYS = ("problem", "options", "related", "acceptance", "evidence", "outcome", "log")
TICKET_FRAME_REQUIRED = {"problem": "always", "options": "decision", "related": "optional",
                         "acceptance": "always", "evidence": "optional", "outcome": "done",
                         "log": "optional"}
# Binds tickets created ON/AFTER this date only (T-685 acceptance; landed this
# commit) — an older ticket "keeps its headings as written" (annex), so `fmt`
# never touches it and `--check` never flags it. String-compares against a
# plain `YYYY-MM-DD` `created:` value, same shape every ticket already writes.
TICKET_FRAME_LANDING_DATE = "2026-09-24"
# `created:` shape every scaffolded ticket actually writes (`tickets new`
# above uses this exact `strftime`) — the ONLY string this compares against
# TICKET_FRAME_LANDING_DATE as an ordered date; anything else (missing key,
# a non-string YAML shape, empty, garbled text) is malformed and must never
# be silently read as "old enough to skip" (T-715: coercing a malformed
# value to "" sorted before every real date and took the pre-frame skip with
# no line printed at all).
TICKET_CREATED_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# Headings `fmt` folds into a frame key without asking — the legacy English
# frame (`Request`/`Acceptance`/`Outcome`, pre-T-685) plus the user-authored
# Korean labels (docs/prd/PRD.md §ticket-frame, 2026-09-18). Lookup is
# case-insensitive on the LOWERCASED heading text; Korean entries need no
# case fold but share the one table so a third alias source is one more row,
# not a second mechanism.
TICKET_FRAME_ALIASES = {
    "request": "problem", "acceptance": "acceptance", "outcome": "outcome",
    "문제": "problem", "대안": "options", "관련사항": "related",
    "합격 기준": "acceptance", "근거": "evidence", "진행 기록": "log",
}
# `tickets new`'s `type: decision` scaffold for the `options` key: one table,
# rows the options, columns `pros` · `cons` · `trade-off` · `recommend` (T-825;
# was columns = options). Two empty option rows the PO fills and renames to the
# real fork names, so a longer fork grows downward, not sideways. The decision
# gate in `fmt_ticket_body` and doctor only look for the word `recommend`
# anywhere in `options`, so they accept this header AND an already-closed
# ticket's old `| recommend |` row label — no reader depends on orientation.
TICKET_OPTIONS_TABLE_SCAFFOLD = (
    "| 선택지 | pros | cons | trade-off | recommend |\n"
    "|---|---|---|---|---|\n"
    "| | | | | |\n"
    "| | | | | |\n"
)
# T-1258 → T-1831 (contracts/tickets.md §type: decision): a `decision` ticket's
# `outcome` = the user's reply quoted verbatim + `### why` (the reason, for people).
# `###`, so the H2 frame in `fmt_ticket_body` is untouched; `new` scaffolds `### why`,
# doctor warns (advisory) on a decision closed after TICKET_DECISION_OUTCOME_LANDING_DATE
# whose `outcome` lacks it. T-1245's `### how` · `### module` · `### what` are no longer
# written (the user reversed them, 2026-12-16) but old tickets still carry them: a
# scaffold of bare legacy headings is NOT a filled outcome either.
TICKET_DECISION_OUTCOME_KEYS = ("why",)
TICKET_DECISION_OUTCOME_LEGACY_KEYS = ("why", "how", "module", "what")
TICKET_DECISION_OUTCOME_LANDING_DATE = "2026-10-26"
TICKET_DECISION_OUTCOME_SCAFFOLD = "".join(f"### {k}\n\n" for k in TICKET_DECISION_OUTCOME_KEYS)
_DECISION_OUTCOME_HEADING_RE = re.compile(
    r"^### (%s)[ \t]*$" % "|".join(TICKET_DECISION_OUTCOME_LEGACY_KEYS), re.M)




PO_STATE_KEYS = {"schema_version", "stage", "version", "current_task"}
# Additive keys (schema_version unchanged): `checks` = the first product's
# stage-check record (T-954 = A), `products` = per added product (T-1108 ⑦; the
# pre-v1.14 name `lines` is still read and migrated once).
PO_STATE_OPTIONAL_KEYS = {"checks", "products", "lines"}
# §11 token-budget caps (physical lines; playbook cap counts body after frontmatter).
# `override` applies per persona PER LAYER (machine and project each) — a curation
# budget for text injected once per session start and after a compaction (T-586
# corrected the earlier "every turn" claim: only an unregistered shim ever did
# that); `machine_wiki_pages` is a pull-only store, so its budget guards curation,
# not per-turn tokens. `register_body_bytes` is the one BYTE cap here: a register
# body (`discipline/register/<key>-<value>.md`) is spliced raw into the PO's
# session start, several may be in force at once, and the delivery gate is
# ≤8,000 B per hook output — two bodies at 2,000 B stay under half of it.
CAPS = {"doctrine.md": 20, "contracts.md": 80, "po_habit": 64, "worker_habit": 40,
        "playbook_body": 80, "menu": 15, "override": 20, "override_line_bytes": 200,
        "machine_wiki_pages": 15,
        "register_body_bytes": 2000, "agent_stub_bytes": 2000,
        "doctrine_bytes": 1400, "contracts_bytes": 15700, "po_habit_bytes": 16800,
        "worker_habit_bytes": 5800, "menu_bytes": 1400,
        "persona_total_bytes": {"po": 38000, "designer": 21500, "developer": 20700, "qa": 23500}}
# T-719: `override_line_bytes` caps each physical line of an override file (machine ·
# project · playbook-scoped), measured as written, `- ` prefix included. Basis: the
# naro-proto rewrite carried its rule in 162 B against a ~500 B first draft; 20 lines
# (`override`) × 200 B = 4,000 B per file per layer = half the 8,000 B hook-output gate.
# A GATE like the T-701 byte caps (counted as violations), not advisory.
# T-701: a BYTE budget beside every line cap above that the session-start hook
# actually injects (doctrine.md · contracts.md · each persona's habit.md · each
# persona's playbook menu) — `discipline_byte_caps` GATES on these (a real
# violation, unlike the line counts below, which stayed advisory after T-577).
# T-770 (this pass, 2026-09-28) is the hot→cold split: clauses contracts.md and
# po/habit.md carried once, but a persona needs only on demand, moved verbatim
# into `discipline/contracts/*.md` annexes and two PO playbooks — cutting hot
# injection by about a quarter. Basis for every number here is the SAME
# measurement, one pass (`wc -c` against the bound discipline tree, T-770 split
# landed): doctrine.md 1,202 B (untouched by T-770) · contracts.md 15,313 B
# (down from 20,018 B pre-split) · po/habit.md 16,388 B (down from 17,087 B) ·
# worker_habit (shared by designer/developer/qa, same as its line cap, untouched
# by T-770) at its largest member, qa/habit.md 5,635 B (designer 3,230 B ·
# developer 2,532 B) · menu at its largest member, po's 1,395 B (up from
# 1,287 B — T-770 registered two more PO playbooks; designer 1,189 B ·
# developer 802 B · qa 752 B). Each budget is that measured size plus a small
# (≤5%) rounding margin for the ordinary edit already in flight — NOT room for
# a new paragraph: a fixture one byte over its budget must still fail (T-701
# acceptance) — and never raised above the pre-split value even where the
# margin arithmetic alone would clear it (`doctrine_bytes` · `worker_habit_bytes`
# · `menu_bytes` measure unchanged or grew slightly but stay inside their
# already-standing budget, so they hold at their T-702 values). Only
# `contracts_bytes` and `po_habit_bytes` move, and only down, locking in the
# split instead of leaving the old headroom for hot text to grow back into.
# T-1199: developer 20,400 -> 20,700 B (measured 20,623 B) — user-approved +314 B hot
# rule in developer/habit.md ("Readers, not importers", 2026-10-20).
# `persona_total_bytes`: the sum of documents this persona's session-start hook
# actually carries — `_plan_docs_bytes` on `prdt-session-start.sh --plan
# <persona>`, the same figure `discipline delivery`/`discipline delivery
# summary` already read, checked here as its own gate rather than only printed.
# Basis: measured via that same `--plan` call against the bound tree, T-770
# split landed — po 37,034 B · designer 20,930 B · developer 19,845 B ·
# qa 22,898 B (down ~12–15% from the T-702 post-diet figures: po 42,335 ·
# designer 25,638 · developer 24,551 · qa 27,554 B) — each budget that figure
# plus the same small margin. This is the DOCS total (content only); it is
# smaller than the per-persona SessionStart figures T-653 measured on this
# machine because those also carry machine-local overrides/wiki content that
# `prdt doctor` cannot see or reproduce — this gate covers the tree-content
# subset doctor can actually check the same way everywhere it runs.
# `agent_stub_bytes` (T-578): the second BYTE cap — an agent stub is the
# persona's base prompt, read whole by the harness with no part delivery, so
# lines say nothing about it. Basis: the stubs measure 1,404–1,515 B after the
# T-578 consolidation (2026-09-04), so 2,000 B leaves the largest ~485 B — room
# for one more sentence-sized rule, not for a paragraph — while the pre-T-578
# files that motivated the ticket were 3,358–3,962 B, every one ≥68 % over; the
# budget separates the two observed states with margin on both sides. It is
# also the number `test/agents-stubs.test.ts` already pinned, which now reads
# it from here rather than carrying its own.
# po_habit holds at 64 over a curated 60 lines: the post-close-patch and
# emergency-hotfix procedures moved out to the `patch-cycle` playbook, and the
# ship-wrap and retro-sequence duplicates were merged into the clauses that
# already owned them, so those 4 free lines ARE the deliverable — tightening the
# cap down onto 60 would just recreate the pressure that made folding a rule into
# an existing line the only legal move.
# T-577: these line counts are an EDITORIAL guide (reported as advisories), not
# the gate. The dimension that actually constrains delivery is bytes per hook
# output — the harness persists any single hook additionalContext over 10,000
# chars to a file and injects a 2,000-char preview (measured, Claude Code
# 2.1.260) — and for months these caps were satisfied while contracts.md
# (240 B/line) and po/habit.md (316 B/line) were not arriving at all: growth
# folded INSIDE lines passed this gate unseen and blew the one that mattered.
# The byte budget lives where it is enforced, in scripts/hooks/
# prdt-session-start.sh (PRDT_INJECT_PART_BUDGET_BYTES=8000 per part,
# PRDT_HOOK_CONTEXT_PERSIST_THRESHOLD_CHARS=10000, slots = registered part
# hooks); `discipline_delivery_warnings` below asks that hook for its plan and
# reports parts needed vs slots registered — one number, one owner.
# worker_habit (40, shared by designer/developer/qa) is a separate constant and
# stays untouched.
BLOCKED_STALE_DAYS = 14
BACKLOG_STALE_DAYS = 30
INBOX_PILE_LINES = 15


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def find_project_root(start=None):
    """Walk up from cwd to the PROJECT holding .prdt/po-state.json = projectRoot
    (= meta root). Marker = state FILE, not the bare dir — ~/.prdt(도구 홈,
    po-state 없음)이 walk-up에 오매치되던 버그의 처방 (VM dogfood 2026-07-03; 구
    hook의 ~/.productune 오매치와 동일 병리).

    v1.3 physical split (PRD §v1.3 설계 결정 4): the cwd may be the CODE root
    (`<projectRoot>/<code.dir>`) — this same up-walk then lands on the parent
    projectRoot where `.prdt/` lives (legacy layout finds it at depth 0). This is
    the CLI half of the 3-way parity with core's up-walk and the bash hooks
    (prdt-session-start.sh / prdt-post-dispatch.sh); codeRoot is derived from
    projectRoot via code_root().

    Take the OUTERMOST marker on the ancestor chain, never the nearest (T-484,
    CLI half — T-481). The only surface a PR or a clone reaches is the CODE
    repo, which sits strictly INSIDE the projectRoot, so a planted
    `code/.prdt/po-state.json` is an inner candidate by construction and can
    never outrank the real meta root — closed, not filtered. Legitimate layouts
    carry exactly one marker on the chain, so for them outermost == nearest,
    byte-identical. Keep in lockstep with the four hook resolvers (bash
    find_proj in prdt-session-start.sh / prdt-project-overrides-inject.sh,
    python twins in prdt-post-dispatch.sh / prdt-user-prompt.sh): the hooks
    blocking the planted layer while the CLI (`tickets` · `wiki` · `doctor` ·
    po-state read/write) accepted it was two answers inside one repo."""
    d = Path(start or os.getcwd()).resolve()
    hit = None
    for p in [d, *d.parents]:
        if _is_track_worktree(p):
            # T-1112: a track worktree (`<project>/tracks/T-NNN`, a linked git
            # worktree) is a project boundary: NO project from inside it — not
            # the enclosing real one (its index.db / po-state / config), and
            # not a `.prdt/` at or below the track either (a worker-planted
            # marker there must never become a project root).
            return None
        if (p / ".prdt" / "po-state.json").is_file():
            hit = p
    return hit


_TRACK_DIR_RE = re.compile(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z")  # T-1298: T-NNN or T-<PREFIX>-<n>


def _inside_track_worktree(p):
    """True when `p` or any ancestor is a track worktree (T-1112)."""
    p = Path(p).resolve()
    return any(_is_track_worktree(d) for d in (p, *p.parents))


def _is_track_worktree(p):
    """Shape of a `prdt track open` worktree: `…/tracks/T-NNN` whose `.git` is
    a FILE (linked worktree pointer). Shape, not a registry, so tracks opened
    before T-1112 are covered with no migration."""
    try:
        return (_TRACK_DIR_RE.match(p.name) is not None and p.parent.name == "tracks"
                and (p / ".git").is_file())
    except OSError:
        return False




def discipline_root():
    """Installed mirror first, repo checkout (script sibling) as dev fallback."""
    env = os.environ.get("PRDT_DISCIPLINE")
    if env and Path(env).is_dir():
        return Path(env)
    home = prdt_home() / "discipline"
    if home.is_dir():
        return home
    repo = Path(__file__).resolve().parent.parent / "discipline"
    return repo if repo.is_dir() else None






def body_line_count(path):
    _, body = parse_frontmatter(path)
    return len(body.rstrip("\n").splitlines()) if body.strip() else 0




def atomic_write_text(path, text, mode=0o644, errors="strict"):
    """Symlink-proof atomic write (T-656) — the CLI-side counterpart of
    `atomic_write` in prdt-post-dispatch.sh (T-647 precedent, same primitive).
    A fixed `<path>.tmp` name is project-local and clone-carried, so a cloned
    repo could plant `<path>.tmp` as a symlink to any file this uid can write;
    the old `Path.write_text()` / `open(tmp, "w")` at each of these call sites
    followed it, truncating the target with this call's payload, and
    `os.replace` then consumed the symlink with no trace left. O_EXCL creates
    the temp or nothing — a symlink (or stale leftover) already at that name
    loses the race and is unlinked (removed, never followed) rather than
    opened — and os.replace renames ONTO the destination without following a
    link on either side. `mode` is the EXACT permission bits the file ends up
    with, regardless of the calling process's umask (T-715): os.open()'s own
    `mode` argument is masked by umask like `Path.write_text()`'s, so an
    `fchmod` right after open re-asserts the requested bits — a caller that
    passes `mode=0o755` for an executable hook, or `mode=0o600` for a
    secret-bearing file, gets that exact pattern even under a restrictive
    umask (e.g. 0o077 would otherwise strip a hook down to 0o700). One
    helper, not eleven copies of the same three lines — this is exactly the
    recurring shape T-656 ratchets against."""
    path = Path(path)
    note_home_write(path)
    before = _prior_text(path) if _docs_relevant(path) else None
    tmp = path.with_name(path.name + ".tmp")
    for attempt in (0, 1):
        try:
            fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
            break
        except FileExistsError:
            if attempt:
                raise
            os.unlink(tmp)  # our own leftover from a killed run, or a planted link — gone unopened either way
    os.fchmod(fd, mode)  # os.open()'s mode is masked by umask — force the exact bits requested
    with os.fdopen(fd, "w", encoding="utf-8", errors=errors) as f:
        f.write(text)
    os.replace(tmp, path)
    note_docs_write(path, before, text)
    return path


# ── T-838: a CLI subcommand that changes a document the viewer reads schedules
# the T-802 viewer regen itself (no Bash hook — decision T-837). Every writer
# of docs/**/*.md (and docs/artifacts/manifest.json, which the viewer also
# reads) reports the write here — atomic_write_text does so on its own, the
# remaining plain `write_text` sites call note_docs_write right after — and
# main() hands the collected project roots to schedule_docs_viewer_regen()
# once the subcommand returns. A write whose bytes equal what was already on
# disk (`wiki reindex` / `doctor` rewriting an unchanged index.md) is no change
# and schedules nothing.
_DOCS_WRITTEN = set()


def _docs_relevant(path):
    p = Path(path)
    return "docs" in p.parts[:-1] and (p.suffix == ".md" or p.name == "manifest.json")


def _prior_text(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def note_docs_write(path, before=None, after=None):
    """Record that this run changed `path` when it is a viewer-read document
    of a prdt project; `before == after` (both given) is no change."""
    if before is not None and before == after:
        return
    if not _docs_relevant(path):
        return
    try:
        p = Path(path).resolve()
        root = find_project_root(p.parent)
        if root is None:
            return
        rel = p.relative_to(root)
    except (OSError, ValueError):
        return
    if rel.suffix == ".md" and "docs" in rel.parts[:-1] \
            or rel.as_posix() == "docs/artifacts/manifest.json":
        _DOCS_WRITTEN.add(str(root))


# ── untrusted text on a structured line (T-586 ①, T-581 QA) ──────────────────
#
# Twice now a value a PERSON writes has been rendered onto a line whose grammar
# a MACHINE reads: T-586 ① a register value forging the binding line's own
# `key=value`, and T-581 a `reason` printing `[verdict=clean …]` onto doctor's
# own channel — the exact string this version's pass bar greps for. It is one
# class, not two bugs: our structured lines have a vocabulary, and untrusted
# text rendered on them must not be able to speak it. So the test is named once
# here and each site brings its own reserved words; a third site adds a list,
# not a third ad-hoc regex.
#
# The answer is REFUSAL, not escaping. Mangling a person's prose into something
# printable hides the attempt and leaves a record that looks honoured; refusing
# names it and leaves the record inert, which is the only safe direction for a
# record whose whole effect is to silence a warning.
LINE_BREAK_RE = re.compile(r"[\x00-\x1f\x7f\x85\u2028\u2029]")
# doctor's own vocabulary: every key in the verdict tail, plus its two line
# kinds (`doctor:` report, `⚠` finding — an invariant two fixtures assert).
DOCTOR_RESERVED = ("verdict=", "violations=", "ran=", "attested=", "skipped=",
                   "no-evidence=", "unclassified=", "doctor:", "⚠")


def forged_tokens(text, reserved=()):
    """Which pieces of OUR OWN output grammar `text` would forge if rendered.
    Empty list == safe to print on a structured line."""
    hits = []
    if LINE_BREAK_RE.search(str(text)):
        hits.append("a control character or line break (one value printing as several lines)")
    hits += [f"`{t}`" for t in reserved if t in str(text)]
    return hits


# Characters that render as nothing or reorder what follows them (T-479 fix):
# C1 controls, bidi embeddings/overrides/isolates, zero-width space/joiners and
# BOM. Not line breaks, so `forged_tokens` keeps its own narrower meaning; the
# render guard below folds them as well, so a line can never look shorter or
# read in another order than the bytes it carries.
INVISIBLE_RE = re.compile(r"[\u0080-\u009f\u200b-\u200d\u202a-\u202e\u2066-\u2069\ufeff]")


def one_line(text):
    """Last-resort render guard: fold every break class — and every invisible or
    reordering character (INVISIBLE_RE) — into a space so a string that reached
    output unvalidated can still never become a second line. NOT a substitute
    for `forged_tokens` — it cannot stop a forgery that fits on one line, which
    is why the validators refuse rather than lean on this."""
    s = INVISIBLE_RE.sub(" ", LINE_BREAK_RE.sub(" ", str(text)))
    # Every format / control / separator character (Cf, Cc, Zl, Zp: LRM/RLM,
    # ALM, word joiner, Mongolian vowel separator, soft hyphen, tag characters…)
    # — the hook folds the identical set.
    return "".join(" " if unicodedata.category(c) in ("Cf", "Cc", "Zl", "Zp") else c for c in s)


def safe_label(text, reserved=DOCTOR_RESERVED, limit=60, ellipsis=False):
    """Name a piece of untrusted input on one of our lines without letting it BE
    one of our lines. Used where refusing is not available because the whole
    point of the line is to say what the bad input was — a JSON field named
    `verdict=clean` gets described rather than quoted.

    `ellipsis=True` (T-680 S6) marks a cut with a trailing `…` instead of
    silently dropping the tail — for a value whose length is someone else's
    call (a stop command, a subprocess failure detail), never our own short
    identifiers, where a truncated-but-unmarked line reads as complete when
    it is not. Default stays plain slicing so every existing caller (short,
    bounded identifiers) is untouched."""
    full = one_line(text)
    t = full[:limit]
    if forged_tokens(t, reserved):
        return "<a name imitating doctor's own output>"
    if ellipsis and limit > 0 and len(full) > limit:
        t = full[:limit - 1] + "…"
    return t


def days_since(iso):
    try:
        dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - dt).days
    except ValueError:
        return None


# ── index.db ──────────────────────────────────────────────────────────────────

SCHEMA = """
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY, slug TEXT, type TEXT CHECK(type IN ('design','impl','qa','ops','decision')),
  status TEXT CHECK(status IN ('open','done','dropped')), assignee TEXT, feature TEXT,
  deps TEXT, created TEXT, closed TEXT, version TEXT, path TEXT);
-- T-1104: `also:` lives in its own table, never a `tickets` column — an older prdt
-- binds 11 positional values into `tickets`, and a 12th column made every row of a
-- shared index.db fail to insert (a newer run poisoned the older one's index).
CREATE TABLE IF NOT EXISTS ticket_also (id TEXT PRIMARY KEY, also TEXT);
-- T-1543: `bundles:` / `carried:` — same reason as `ticket_also`: a side table, never new `tickets`
-- columns (an older prdt binds 11 positional values into `tickets`). A row only when a key is present.
CREATE TABLE IF NOT EXISTS ticket_records (id TEXT PRIMARY KEY, bundles TEXT, carried TEXT);
CREATE TABLE IF NOT EXISTS wiki_pages (
  name TEXT PRIMARY KEY, title TEXT, type TEXT, status TEXT, version TEXT,
  links TEXT, path TEXT);
-- T-489: what the project wiki md looked like when its slice was last indexed. A side
-- table, never a `wiki_pages` column (older prdt binds 7 positional values there).
CREATE TABLE IF NOT EXISTS index_stamp (slice TEXT PRIMARY KEY, fp TEXT);
CREATE TABLE IF NOT EXISTS edges (
  src TEXT, rel TEXT CHECK(rel IN ('feature','ticket','version','prd_item','deps',
                                   'artifact_ticket','cites')),
  dst TEXT, resolved INTEGER);
"""


def _tickets_check_stale(con):
    """True when an EXISTING `tickets` table's `type` CHECK predates the current
    TICKET_TYPES tuple — the structural half of open_db's migration guard (see
    its docstring). No table yet (a cold file) reads as not-stale; `open_db`
    only calls this on the non-cold path, where CREATE TABLE IF NOT EXISTS
    would otherwise leave an old CHECK standing forever."""
    row = con.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='tickets'").fetchone()
    if row is None or row[0] is None:
        return False
    sql = row[0]
    return not all(f"'{t}'" in sql for t in TICKET_TYPES)


def _index_db_prepare(root, dbp):
    """T-905: refuse a link at `.prdt`, at `index.db`, or at a sqlite sidecar
    (`-journal` · `-wal` · `-shm`) before sqlite sees the path — `sqlite3.connect`
    follows a link and CREATES the target when it dangles. The `.prdt` chain is
    walked with O_NOFOLLOW (`state_open_dir`), a missing index is pre-created
    O_EXCL|O_NOFOLLOW (an empty file is a valid empty database), the others are
    lstat'd. Returns `(existed, (st_dev, st_ino))` of the checked file. A race
    between this check and the connect needs a concurrent local process that
    swaps a link in; `_index_db_connect` compares the identity again after
    connecting and refuses a changed file (a swap that is swapped back before
    that compare, and the write sqlite already did to the swapped-in target
    in between, stay undetected — sqlite has no nofollow open)."""
    dfd = _state_dir_or_raise(root, Path(".prdt") / "index.db", False)
    try:
        for suffix in ("", "-journal", "-wal", "-shm"):
            try:
                st = os.stat(dbp.name + suffix, dir_fd=dfd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            if not stat.S_ISREG(st.st_mode):
                raise StateLinkError(errno.ELOOP, f".prdt/index.db{suffix} is "
                                     f"{'a symlink' if stat.S_ISLNK(st.st_mode) else 'not a regular file'} — not followed")
        try:
            os.close(os.open(dbp.name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o644, dir_fd=dfd))
            existed = False
        except FileExistsError:
            existed = True
        st = os.stat(dbp.name, dir_fd=dfd, follow_symlinks=False)
        return existed, (st.st_dev, st.st_ino)
    finally:
        os.close(dfd)


def _index_db_connect(dbp, ident):
    con = sqlite3.connect(dbp)
    try:
        st = os.lstat(dbp)
        main_ok = stat.S_ISREG(st.st_mode) and (st.st_dev, st.st_ino) == ident
    except OSError:
        main_ok = False
    if not main_ok:
        con.close()
        raise StateLinkError(errno.ELOOP, ".prdt/index.db changed while opening (a link, another file or a non-regular file) — not followed")
    return con


def open_db(root):
    """Attach to the derived index, creating whatever table is missing. Never
    destructive on purpose (T-480): `tickets`, `wiki_pages` and `wiki_fts` live in
    ONE file, so a caller that drops the file and then re-fills only the slice it
    came for leaves the others empty — and a query over an emptied slice reads as
    a real answer, not as an error. Dropping is `rebuild_index` and nothing else.

    A file this call CREATES is derived whole before it is handed out (T-488).
    `.prdt/index.db` is in the meta repo's info/exclude, so a freshly cloned
    project has no index at all; letting the first command create it empty and
    fill only its own slice reproduced T-480 through the front door — the machine
    slice is refreshed on every search, so a clone answered `wiki search` with
    machine hits alone while its entire project wiki was missing.

    Only a MISSING file is derived. An existing one is handed over as it is, even
    when a slice in it is empty: healing on every open would repair a wiped slice
    between two commands and turn T-480's regression tests green over the very
    defect they exist to catch. `wiki reindex` stays the way to refresh.

    One exception, narrower than content healing: the `tickets` table's own
    CREATE-TABLE `type` CHECK. `CREATE TABLE IF NOT EXISTS` never widens a CHECK
    on a table that already exists, so a file built before TICKET_TYPES grew the
    `decision` member keeps rejecting every row of that type forever — not stale
    content, a stale STRUCTURE no `reindex_tickets` call can fix by itself.
    Detected structurally (the CHECK clause text on the existing
    table), never by content, so an ordinary md edit never trips it — only a
    schema that predates the current TICKET_TYPES tuple does. Same remedy as a
    cold open: drop the whole file and re-derive every slice (T-480/T-488's
    "whole index or none"), so this never turns into a second, half-applied
    migration path alongside `rebuild_index`."""
    dbp = root / ".prdt" / "index.db"
    existed, ident = _index_db_prepare(root, dbp)
    cold = not existed
    con = _index_db_connect(dbp, ident)
    if not cold and _tickets_check_stale(con):
        con.close()
        dbp.unlink()
        cold = True
        _existed, ident = _index_db_prepare(root, dbp)
        con = _index_db_connect(dbp, ident)
    con.executescript(SCHEMA)
    try:
        con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(name, title, body, tokenize='trigram')")
    except sqlite3.OperationalError:
        con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(name, title, body, tokenize='unicode61')")
    if cold:
        derive_all_slices(root, con)
    return con


def derive_all_slices(root, con):
    """Fill EVERY slice from md — tickets, project wiki, machine wiki. Whole index
    or none of it: half a derived index answers queries over the missing half as
    if that half were empty, which is the one failure mode T-480/T-488 are about.

    Writes nothing outside index.db. Generating `docs/wiki/index.md` here would
    make read-only commands dirty the meta repo on every clone — the measured
    reason T-480 rejected "just reindex on each query"; that page belongs to
    `reindex_wiki`, which only `prdt wiki reindex` reaches.

    `edges` is a slice too (design linkage §4, T-674 slice 2c): derived here so
    a cold open (any command hitting a missing index.db, not only `wiki
    reindex`/`index rebuild`) reproduces it, the same "whole index or none"
    guarantee T-480/T-488 hold for tickets/wiki."""
    violations = reindex_tickets(root, con)
    pages = index_project_wiki(root, con)
    mpages = index_machine_wiki(con)
    trows = [r for r, _, _ in (scan_tickets(root) or [])]
    tickets = {r["id"]: r for r in trows}
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    rebuild_edges(root, con, trows, tickets, pages, st)
    return violations, pages, mpages








# The invariant, not a field list (T-556): NO cell bound into an index write may
# hold the stringification of a non-string. A frontmatter value earns a cell only
# by passing index_scalar; the sole other channels are the `deps`/`links` json
# encoder and filesystem-derived values (`version`, `path`, `name`, and the `id`
# filename fallback). Anything else — a `str()`-backed normalizer, an f-string, a
# `or ""` default — reintroduces the failure this round exists to remove, because
# it survives every "doctor didn't crash" test while the index quietly lies.
#
# These tuples are the frontmatter keys each write path routes through that guard.
# `assignee` was the miss: T-550 argued it was safe because norm_assignee's `str()`
# prevents the CRASH, which was true and was not the property — it produced
# "['developer']". It now goes through index_scalar like the rest, and
# norm_assignee only trims the legacy prefix off what comes out.
WIKI_INDEX_FIELDS = ("title", "type", "status", "version", "ticket")


















def docs_rel(root, p):
    """A docs path as the project-relative posix string messages print."""
    try:
        return Path(p).relative_to(Path(root)).as_posix()
    except ValueError:
        return str(p)




def docs_layer_chain(root, rel, product=None):
    """Read order for a layered doc (② A: both read, product wins where they
    overlap): [product file, _shared file] — the ones that exist. `rel` is the
    As-Is path under docs/ (`design.md`, `features/x.md`, `wiki/x.md`).
    Legacy → [docs/<rel>] when it exists."""
    root = Path(root)
    if docs_layout(root) != "product":
        p = root / "docs" / rel
        return [p] if p.exists() else []
    cands = [product_docs_dir(root, product) / rel, shared_docs_dir(root) / rel]
    return [p for p in cands if p.exists()]








def resolve_docs_link(root, base_dir, href, product=None):
    """A relative link written in a docs file (closed PRD sections were written
    against `docs/prd/`) → the project-relative posix path it opens. Joined
    against `base_dir`; a target under `docs/<p>/X` that does not exist falls
    back to `docs/_shared/X` (product → _shared, ③ A); an As-Is `docs/…`
    result goes through `resolve_docs_ref`. None when it leaves the project."""
    if not isinstance(href, str) or not href or "://" in href or href.startswith(("#", "/")):
        return None
    root = Path(root)
    target = href.split("#", 1)[0]
    try:
        base_rel = Path(base_dir).relative_to(root) if Path(base_dir).is_absolute() else Path(base_dir)
    except ValueError:
        return None
    joined = os.path.normpath((base_rel / target).as_posix())
    if joined.startswith("..") or os.path.isabs(joined):
        return None
    joined = Path(joined).as_posix()
    if docs_layout(root) != "product":
        return joined
    prods = project_products(root)
    parts = joined.split("/")
    if len(parts) >= 3 and parts[0] == "docs" and parts[1] in prods:
        if not (root / joined).exists():
            alt = "docs/" + DOCS_SHARED + "/" + "/".join(parts[2:])
            if (root / alt).exists():
                return alt
        return joined
    return resolve_docs_ref(root, joined, product)


# `docs/` entries that live in the CODE repository (T-453), outside the layout.
DOCS_MSG_CODE_SIDE = ("RELEASES.md",)
_DOCS_MSG_RE = re.compile(r"(?<![\w/.~<>-])docs/([A-Za-z0-9_.][A-Za-z0-9_.-]*)")


def docs_msg(root, text):
    """A message's As-Is `docs/…` paths → the real paths of the product layout
    (T-1104: `docs/artifacts/manifest.json` → `docs/<p>/artifacts/manifest.json`,
    `docs/wiki/` → `docs/_shared/wiki/`). Legacy layout, or a product layout that
    names no product → the text unchanged. Messages only — never a file's own
    text or a path used as data (those go through `resolve_docs_ref`)."""
    if not isinstance(text, str) or "docs/" not in text or docs_layout(root) != "product":
        return text
    p = current_product(root)
    if not p:
        return text
    prods = project_products(root)

    def one(m):
        head = m.group(1)
        if head == DOCS_SHARED or head in prods or head in DOCS_MSG_CODE_SIDE:
            return m.group(0)
        # `docs/<name>/tickets/…` is a product folder whatever its name (an added product whose
        # docs/<name>/ is not created yet): an As-Is path never has a segment before `tickets`.
        if text.startswith("/tickets/", m.end()) and head not in PRODUCT_DOCS_KINDS:
            return m.group(0)
        if head in PRODUCT_DOCS_KINDS or (head == "wiki" and text.startswith("/retro--v", m.end())):
            return f"docs/{p}/{head}"
        return f"docs/{DOCS_SHARED}/{head}"
    return _DOCS_MSG_RE.sub(one, text)


class _DocsMsgStream:
    """stdout/stderr wrapper that maps message paths through `docs_msg` (installed
    by `main` only for the commands whose output is messages, in a product layout)."""

    def __init__(self, inner, root):
        self._inner, self._root = inner, root

    def write(self, s):
        return self._inner.write(docs_msg(self._root, s))

    def __getattr__(self, name):
        return getattr(self._inner, name)


# Commands whose stdout is messages about the docs tree, not file content.
DOCS_MSG_CMDS = ("doctor", "artifacts", "tickets")


def docs_as_is_rel(root, rel):
    """The inverse view of `resolve_docs_ref`: a To-Be `docs/<p>/X` or
    `docs/_shared/X` → `docs/X`, so shape checks written against the As-Is
    tree keep one pattern. Legacy / other paths → unchanged."""
    if not isinstance(rel, str) or docs_layout(root) != "product":
        return rel
    parts = rel.split("/")
    if len(parts) >= 3 and parts[0] == "docs" and (
            parts[1] == DOCS_SHARED or parts[1] in project_products(root)):
        return "docs/" + "/".join(parts[2:])
    return rel


def tickets_version_dir(root, version_id):
    """Ticket dir of one version id: `v1.2` → the first (or current) product's
    `tickets/v1.2`; `<p>/v1.2` → product p (product layout) or the T-951 line
    dir `docs/tickets/<line>/v1.2` (legacy)."""
    root = Path(root)
    pref, bare = split_line_id(version_id)
    if docs_layout(root) == "product":
        return product_docs_dir(root, pref) / "tickets" / bare
    return root / "docs" / "tickets" / version_id






def reindex_tickets(root, con):
    con.execute("DELETE FROM tickets")
    con.execute("DELETE FROM ticket_also")
    con.execute("DELETE FROM ticket_records")
    violations = []
    for row, p, problems in scan_tickets(root) or []:
        violations += [f"{row['path']}: {x}" for x in problems]
        try:
            con.execute("INSERT OR REPLACE INTO tickets VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        (row["id"], row["slug"], row["type"], row["status"], row["assignee"],
                         row["feature"], json.dumps(row["deps"]), row["created"], row["closed"],
                         row["version"], row["path"]))
            if row["also"]:
                con.execute("INSERT OR REPLACE INTO ticket_also VALUES (?,?)",
                            (row["id"], json.dumps(row["also"])))
            if row["bundles"] is not None or row["carried"] is not None:
                con.execute("INSERT OR REPLACE INTO ticket_records VALUES (?,?,?)",
                            (row["id"], None if row["bundles"] is None else json.dumps(row["bundles"]),
                             None if row["carried"] is None else json.dumps(row["carried"])))
        except sqlite3.IntegrityError as e:
            violations.append(f"{row['path']}: CHECK reject ({e})")
        except sqlite3.Error as e:
            # Backstop, added with the source normalization above (T-550). A CHECK
            # reject was the only case caught here, so a ProgrammingError from an
            # unbindable value escaped and took every doctor check with it — this
            # write runs BEFORE all of them. Widened to the whole sqlite3.Error
            # family and keyed to the file, because a named warning is always a
            # better outcome for a non-blocking instrument than a traceback that
            # switches the instrument off.
            violations.append(f"{row['path']}: index write rejected ({type(e).__name__}: {e})")
    con.commit()
    return violations


WIKILINK = re.compile(r"\[\[([^\]|#]+)")
# Machine-store page names carry this prefix everywhere they surface — index row,
# search hit, override citation (`상세: machine:fact--qa-cua-vm`) — so a page from
# the machine store can never read as a page of the project you are standing in.
MACHINE = "machine:"
PROJECT_INDEX_HEADER = "# Wiki index (generated by `prdt wiki reindex` — do not hand-edit)"
MACHINE_INDEX_HEADER = ("# Machine wiki index — this machine, every prdt project on it "
                        "(generated by `prdt wiki reindex` — do not hand-edit)")


# Names in the machine store that are not pages: `feedback.md` is the T-534
# ledger — data counted by `prdt feedback`, never a page any wiki surface lists,
# searches, lints, budgets or promotes onto.
MACHINE_WIKI_RESERVED = ("feedback",)


def _read_text_nofollow(p):
    """T-1079: a page's text opened O_NOFOLLOW and checked regular by fstat —
    None for a link, a non-regular file or an unreadable one."""
    try:
        fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError:
        return None
    with os.fdopen(fd, "r", encoding="utf-8", errors="replace") as fh:
        if not stat.S_ISREG(os.fstat(fh.fileno()).st_mode):
            return None
        return fh.read()


def is_wiki_chunk_dir_name(name):
    """T-1809: only `<type>--<slug>` (type in WIKI_TYPES) names a chunk directory;
    any other subdirectory of a wiki store (e.g. `ref/`) is not a page."""
    head, sep, slug = name.partition("--")
    return bool(sep and slug) and head in WIKI_TYPES


def _wiki_store_files(wdir, no_links):
    """(name, path, type-from-name or None) for every page file of ONE store, in
    name order. T-1703: a page with one case is `<page>.md`; a page with several
    is a directory `<page>/` holding one `<chunk>.md` per case, named
    `<page>/<chunk>` and typed by the directory's `<type>--` head. One level
    only — a directory inside a chunk directory is not read (`prdt wiki lint`
    reports it). `no_links`: a directory that is a link is skipped like a page
    file that is one (T-1079)."""
    out = [(p.stem, p, None) for p in wdir.glob("*.md")]
    for d in wdir.iterdir():
        if d.name.startswith(".") or d.name.endswith(".md") or not is_wiki_chunk_dir_name(d.name):
            continue
        try:
            st = os.lstat(d)
        except OSError:
            continue
        if not stat.S_ISDIR(st.st_mode) and (no_links or not d.is_dir()):
            continue
        out += [(f"{d.name}/{p.stem}", p, d.name.split("--")[0]) for p in d.glob("*.md")]
    # by path, as the flat-only reader sorted (`sorted(wdir.glob("*.md"))`): by
    # name, `term--lane` sorts before `term--lane-check`, by path after it, and
    # index.md of an unsplit wiki moved (T-1723 grill)
    return sorted(out, key=lambda x: x[1])


def wiki_store_pages(wdir, relative_to=None, prefix="", reserved=(), no_links_below=None):
    """Page rows for ONE wiki store — one row per chunk (T-1703): a one-case
    page file is its own chunk, a chunk directory gives one row per file. Both
    stores share the page convention (`<type>--<slug>.md` + frontmatter); only
    the directory, the name prefix and how a path is reported differ.
    `no_links_below` (T-1079, the project store — a cloned repository may plant
    links): every directory from that anchor down to `wdir` must be a plain
    directory, and a page or chunk directory that is a link is skipped, never
    read."""
    if no_links_below is not None:
        fd, _problem = state_open_dir(no_links_below, wdir.relative_to(no_links_below).parts, create=False)
        if fd is None:
            return []
        os.close(fd)
    if not wdir.is_dir():
        return []
    pages = []
    for name, p, dir_type in _wiki_store_files(wdir, no_links_below is not None):
        if dir_type is None and (p.name in ("index.md", "inbox.md", "log.md") or p.stem.lower() in reserved):
            continue
        if dir_type is not None and name.split("/")[0].lower() in reserved:
            continue
        if no_links_below is not None:
            text = _read_text_nofollow(p)
            if text is None:
                continue
        else:
            try:   # parse_frontmatter's read, kept: an unreadable page still lists (empty)
                text = read_ticket_text(p)
            except OSError:
                text = ""
        fm, body = parse_frontmatter_text(text)
        links = set(fm.get("links") or []) | set(WIKILINK.findall(body))
        # Same index-write contract as scan_tickets (T-550): this store feeds the
        # OTHER write into index.db, on the same rebuild_index the doctor run opens
        # with, and `title: [a, b]` used to kill the run identically.
        problems = []
        # T-1723: `ticket:` takes one id or a list of ids (a case several tickets
        # established — `ticket: [T-640, T-645]`); a list of strings is the row's
        # value as a list, never through the scalar guard. Any other shape still is.
        tk = fm.get("ticket")
        tk_list = (isinstance(tk, list) and tk and all(isinstance(x, str) for x in tk))
        f = _index_fields(fm, tuple(k for k in WIKI_INDEX_FIELDS if not (k == "ticket" and tk_list)),
                          problems)
        # T-1723: a chunk directory has no page file, so the page's own title rides
        # on one chunk as `page_title:` (prdt_wiki_split.py writes it on the first)
        pt = fm.get("page_title") if dir_type is not None else None
        pages.append({"name": prefix + name, "title": f["title"] or p.stem,
                      "type": dir_type or f["type"] or p.stem.split("--")[0],
                      "status": f["status"] or "live",
                      "version": f["version"],
                      "ticket": [x.strip() for x in tk] if tk_list else f["ticket"],
                      "links": sorted(links),
                      "path": str(p.relative_to(relative_to)) if relative_to else str(p),
                      "bytes": len(text.encode("utf-8")),
                      "body": body, "problems": problems,
                      "page_title": pt.strip() if isinstance(pt, str) and pt.strip() else None})
    return pages


def scan_wiki(root, product=None):
    # T-1104 (layer table: wiki — every layer read; same page name → product ›
    # _shared). The current product's pages keep their bare names (a
    # `[[retro--v1.10]]` from a _shared page still resolves); another
    # product's carry `<product>:`. Legacy → docs/wiki alone, unchanged.
    # T-1218: `product` = the product a reader resolves names for (a file in
    # docs/<p>/ reads p's view), in place of the current product.
    pages = list(wiki_store_pages(shared_docs_dir(root) / "wiki", relative_to=root,
                                  no_links_below=Path(root)))
    cur = product or current_product(root)
    for prod in project_products(root):
        wdir = Path(root) / "docs" / prod / "wiki"
        if not wdir.is_dir():
            continue
        mine = list(wiki_store_pages(wdir, relative_to=root,
                                     prefix="" if prod == cur else f"{prod}:",
                                     no_links_below=Path(root)))
        # same name → product › _shared, page by page (T-1703): a product's
        # `<page>.md` or `<page>/` hides every row of the `_shared` page of
        # that name, its chunks included — never chunk by chunk
        keys = {wiki_page_key(pg["name"]) for pg in mine}
        pages = [pg for pg in pages if wiki_page_key(pg["name"]) not in keys] + mine
    return pages


def wiki_page_key(name):
    """The page a row belongs to: `<page>` of a chunk row `<page>/<chunk>`
    (store prefix kept), a one-case page's own name (T-1703)."""
    return name.split("/", 1)[0]


def wiki_name_map(pages):
    """name → row for link resolution (T-1703): every row under its own name,
    plus, for a chunk directory, one page entry under `<page>` — `[[<page>]]`
    names the whole directory. The entry carries `chunks` (its rows) and is
    superseded only when every chunk is. A file and a directory of one name
    (a lint error) leave the file's row under that name."""
    by = {p["name"]: p for p in pages}
    groups = {}
    for p in pages:
        if "/" in p["name"]:
            groups.setdefault(wiki_page_key(p["name"]), []).append(p)
    for k, chunks in groups.items():
        by.setdefault(k, {"name": k, "chunks": chunks, "links": [],
                          "path": str(Path(chunks[0]["path"]).parent),
                          "status": ("superseded" if all(c["status"] == "superseded" for c in chunks)
                                     else "live")})
    return by


def machine_wiki_root():
    return prdt_home() / "wiki"


def scan_machine_wiki():
    """Facts and rules true of THIS MACHINE (its hardware, installed tooling, real
    user sessions), readable from every prdt project on it. Outside the mirror, so
    install/update never touches the contents."""
    return wiki_store_pages(machine_wiki_root(), prefix=MACHINE, reserved=MACHINE_WIKI_RESERVED)


def render_wiki_index(pages, header):
    """Derived index — 1 line per page (§11), identical rule for both stores.
    T-1723 slice 5: a chunk directory is ONE line, `[[<page>]] <type> · <page
    title> · N chunks` (version when every chunk shares it, ⚠superseded when
    every chunk is; the title from a chunk's `page_title:`) — no
    chunk lines. The PO reads index.md every turn; listing chunks grew it 5.4×
    (12,937 → 69,752 B), and a chunk is reached through `prdt wiki refs`."""
    lines = [header, ""]
    groups = {}
    for pg in pages:
        groups.setdefault(wiki_page_key(pg["name"]), []).append(pg)
    for key, rows in groups.items():
        for pg in rows:
            if "/" in pg["name"]:
                continue
            mark = " ⚠superseded" if pg["status"] == "superseded" else ""
            ver = f" · {pg['version']}" if pg["version"] else ""
            lines.append(f"- [[{pg['name']}]] {pg['type']}{ver}{mark} — {pg['title']}")
        chunks = [r for r in rows if "/" in r["name"]]
        if chunks:
            vers = {c["version"] for c in chunks}
            ver = f" · {chunks[0]['version']}" if len(vers) == 1 and chunks[0]["version"] else ""
            mark = " ⚠superseded" if all(c["status"] == "superseded" for c in chunks) else ""
            # the page title keeps the line saying what the page covers (T-1723 grill)
            title = next((f" · {c['page_title']}" for c in chunks if c.get("page_title")), "")
            lines.append(f"- [[{key}]] {chunks[0]['type']}{ver}{mark}{title} · {len(chunks)} chunk{'s' if len(chunks) > 1 else ''}")
    return "\n".join(lines) + "\n"


def index_wiki_rows(con, pages, machine):
    """Replace one store's slice of the derived index. Slices are keyed by the
    `machine:` prefix so either store can be refreshed alone, in any order."""
    op = "LIKE" if machine else "NOT LIKE"
    con.execute(f"DELETE FROM wiki_pages WHERE name {op} ?", (MACHINE + "%",))
    con.execute(f"DELETE FROM wiki_fts WHERE name {op} ?", (MACHINE + "%",))
    for pg in pages:
        con.execute("INSERT OR REPLACE INTO wiki_pages VALUES (?,?,?,?,?,?,?)",
                    (pg["name"], pg["title"], pg["type"], pg["status"], pg["version"],
                     json.dumps(pg["links"]), pg["path"]))
        con.execute("INSERT INTO wiki_fts VALUES (?,?,?)", (pg["name"], pg["title"], pg["body"]))
    con.commit()


def wiki_fingerprint(root):
    """Digest of (path, mtime_ns, size) over every project wiki md — the same dirs
    scan_wiki reads, walked by stat alone (T-489). A `git pull` rewrites exactly the
    files it changes, so the digest moves when new or changed wiki md arrives and
    only then."""
    root = Path(root)
    dirs = [shared_docs_dir(root) / "wiki"] + [root / "docs" / p / "wiki" for p in project_products(root)]
    rows = []
    for d in dirs:
        for base, _ds, fs in os.walk(d):
            for f in fs:
                if f.endswith(".md"):
                    fp = os.path.join(base, f)
                    try:
                        st = os.stat(fp)
                    except OSError:
                        continue
                    rows.append(f"{fp}\0{st.st_mtime_ns}\0{st.st_size}")
    return hashlib.sha1("\n".join(sorted(rows)).encode("utf-8", "surrogateescape")).hexdigest()


def index_project_wiki(root, con):
    """Refresh the project slice of the index from docs/wiki md. Index only — the
    generated `docs/wiki/index.md` page is deliberately NOT written here, so this
    is safe to run from a read-only command (T-488); `reindex_wiki` adds it.
    The md fingerprint is taken BEFORE the scan and stamped with the rows (T-489):
    a file changing mid-scan leaves the stamp behind, so the next check re-indexes."""
    fp = wiki_fingerprint(root)
    pages = scan_wiki(root)
    index_wiki_rows(con, pages, machine=False)
    con.execute("INSERT OR REPLACE INTO index_stamp VALUES ('project_wiki', ?)", (fp,))
    con.commit()
    return pages


def refresh_project_wiki_if_stale(root, con):
    """Re-index the project wiki slice ONLY when its md changed since the slice was
    last indexed (T-489: a pull brought new or changed pages). True when it did.

    The trigger is "md differs from the stamp", never "rows look missing": a slice
    that was wiped while its md stayed put has an unchanged fingerprint and stays
    wiped — healing it here would turn T-480's regression tests green over the very
    defect they catch (see open_db). No stamp (an index built before T-489, or one a
    wipe re-created) is unknown, not stale: nothing happens until the next
    `wiki reindex` / cold derive stamps it. Writes index.db only, never docs/."""
    row = con.execute("SELECT fp FROM index_stamp WHERE slice='project_wiki'").fetchone()
    if row is None or row[0] == wiki_fingerprint(root):
        return False
    index_project_wiki(root, con)
    return True


def reindex_wiki(root, con):
    pages = index_project_wiki(root, con)
    idx = shared_docs_dir(root) / "wiki" / "index.md"
    text = render_wiki_index(pages, PROJECT_INDEX_HEADER)
    try:
        if os.path.islink(idx):
            raise StateLinkError(errno.ELOOP, "docs/wiki/index.md is a symlink — not followed")
        before = _prior_text(idx)
        state_write(root, idx, text)   # T-1079: a link at docs/, docs/wiki/ or index.md is refused
    except StateLinkError as e:
        print(msg(load_messages(), "cli.warn.wiki-index", error=e.strerror), file=sys.stderr)
        return pages
    note_docs_write(idx, before, text)
    return pages


def index_machine_wiki(con):
    """Refresh the machine slice of THIS project's index without writing anything
    to the store. Runs on every search, not just reindex: the store is shared, so
    it changes while this project's index sits still, and a search that missed a
    page the user just wrote from another project is the whole failure mode the
    machine store exists to remove."""
    pages = scan_machine_wiki()
    index_wiki_rows(con, pages, machine=True)
    return pages


def rebuild_index(root):
    """Drop index.db and re-derive EVERY slice from md — the only destructive path,
    and it takes no argument for doing half the job. That is the point (T-480):
    `tickets`/`history` used to rebuild the file and re-fill tickets alone, which
    left `prdt wiki search` reporting the machine store as if it were the whole
    wiki. Returns (con, ticket violations, project pages, machine pages)."""
    dbp = root / ".prdt" / "index.db"
    if dbp.exists():
        dbp.unlink()
    # The unlink makes the open below a cold start, so open_db derives every slice
    # and these three re-derive it (~55 ms on a 634-ticket project, measured). Left
    # explicit rather than optimised away: `reindex_wiki` — not the cold path's
    # `index_project_wiki` — is what also regenerates docs/wiki/index.md, and this
    # runs only on init / doctor / migrate / `wiki reindex`, never in a query path.
    con = open_db(root)
    violations = reindex_tickets(root, con)
    pages = reindex_wiki(root, con)
    mpages = index_machine_wiki(con)
    trows = [r for r, _, _ in (scan_tickets(root) or [])]
    tickets = {r["id"]: r for r in trows}
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    rebuild_edges(root, con, trows, tickets, pages, st)
    return con, violations, pages, mpages


_cli_part("menus")  # T-1585: menus → prdt_cmd/menus.py


_cli_part("init_prompt")  # T-1585: init prompts (T-332) → prdt_cmd/init_prompt.py


_cli_part("meta_split")  # T-1585: meta split defaults (T-365) → prdt_cmd/meta_split.py

# ── code root resolution (PRD §v1.3 설계 결정 4 — mirrors core project-kind.ts) ──
# code.dir absent → codeRoot IS projectRoot (legacy fallback). Best-effort: a
# missing / corrupt config, or a non-string / empty code.dir, all resolve to
# legacy (never raises). Kept byte-compatible with core's codeDirName/codeRoot/
# isPhysicallySplit and GUI project-paths.ts.
CODE_DIR_DEFAULT = "code"


def code_dir_name(root):
    """config.code.dir (a non-empty str) or None — None == legacy layout."""
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    if isinstance(cfg, dict) and isinstance(cfg.get("code"), dict):
        d = cfg["code"].get("dir")
        if isinstance(d, str) and d.strip():
            t = d.strip()
            # Guard against a polluted config anchoring code ops OUTSIDE projectRoot
            # (T-387 parity with core project-kind.ts codeDirName): an absolute path
            # or a `..` segment would let config.json escape the project root — e.g.
            # a corrupt code.dir restored via `prdt meta bootstrap`. Treat either as
            # legacy (None) so code_root safely falls back to projectRoot.
            if os.path.isabs(t) or ".." in re.split(r"[/\\]+", t):
                return None
            return t
    return None


def code_root(root):
    """Absolute code repo root: `<projectRoot>/<code.dir>` when split, else the
    project root itself (legacy). Anchor for ALL code git ops."""
    d = code_dir_name(root)
    return Path(root) / d if d else Path(root)


def _safe_code_dir(d):
    """A config `code.dir` value as a relative folder name, or None (absent, empty, absolute, `..`)."""
    if not (isinstance(d, str) and d.strip()):
        return None
    t = d.strip()
    return None if os.path.isabs(t) or ".." in re.split(r"[/\\]+", t) else t


def product_code_root(root, product=None):
    """T-1528: the code repo of `product` — the one product → code-repo resolver.
    No product / the first product / legacy layout → `code_root(root)`; an added product
    (`.prdt/config.json` `products[]`, pre-v1.14 `lines`) with its own `code.dir` →
    `<projectRoot>/<that dir>`; an added product without one shares the project code repo."""
    prods = project_products(root)
    if not product or not prods or product == prods[0]:
        return code_root(root)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    ents = cfg.get(_products_key(cfg)) if isinstance(cfg, dict) else None
    for e in ents if isinstance(ents, list) else []:
        if isinstance(e, dict) and e.get("name") == product:
            d = _safe_code_dir(e["code"].get("dir")) if isinstance(e.get("code"), dict) else None
            return Path(root) / d if d else code_root(root)
    return code_root(root)


def _norm_remote_url(u, base):
    """T-1529: a remote URL as one comparable key — scheme, `user@`, port, a trailing `/` and a `.git` / `.GIT`
    suffix dropped, host and path lower-cased (GitHub · GitLab paths are case-insensitive), scp form `host:path`
    and `host:/path` read as `host/path` (git's rule: a `:` before any `/` is ssh, whatever is on disk); a local
    path (or `file://`) as `file:` + that path joined to `base` (the repo it is configured in), a trailing `/`
    stripped and nothing else: NOT realpath'd — git appends `.git` etc. to the literal path, so a symlinked last
    segment must reach `_local_git_common_dir` as written. None for an empty URL."""
    u = (u or "").strip()
    if not u:
        return None
    m = re.match(r"^([A-Za-z][A-Za-z0-9+.-]*)://(.*)$", u)
    scp = None if m else re.match(r"^(?:[^@/]+@)?([^/:]+):(.*)$", u)   # git: a `:` before any `/` = ssh
    if m and m.group(1).lower() != "file":
        hostpart, _, path = m.group(2).partition("/")
        host = hostpart.rsplit("@", 1)[-1].rsplit(":", 1)[0].lower() if not hostpart.endswith("]") \
            else hostpart.rsplit("@", 1)[-1].lower()
    elif scp:
        host, path = scp.group(1).lower(), scp.group(2)
    else:
        local = m.group(2) if m else u
        p = os.path.join(str(base), os.path.expanduser(local)).rstrip("/") or "/"
        return "file:" + p
    path = path.strip("/").lower()
    path = path[:-4] if path.endswith(".git") else path
    return f"{host}/{path.strip('/')}"


def _dir_key(p):
    """A folder as one comparable key: the folder on disk (`st_dev`, `st_ino`) — a symlink or another letter case
    of one folder is one key — else its real path when it is not there."""
    try:
        st = os.stat(p)
        return ("dir", st.st_dev, st.st_ino)
    except OSError:
        return ("path", os.path.realpath(p))


def _deploy_remote_name(root, product=None):
    """T-1529: the remote name `prdt deploy push` / tag would use for `product` — `deploy.remote` (a non-empty
    string) of its config entry (the top level for the first product), else `origin`. Read raw, without
    `deploy_config`'s refusals (which call `product_code_dir_error`, the reader of this)."""
    prods = project_products(root)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    holder = cfg
    if product and prods and product != prods[0]:
        ents = cfg.get(_products_key(cfg))
        holder = next((e for e in (ents if isinstance(ents, list) else [])
                       if isinstance(e, dict) and e.get("name") == product), {})
    d = holder.get("deploy")
    r = d.get("remote") if isinstance(d, dict) else None
    return r if isinstance(r, str) and r.strip() else "origin"


def _local_git_common_dir(p):
    """T-1529 (QA d-v117-t1529-qa4): the git common dir of the repository git's local transport opens for path
    `p` (`receive-pack` → `enter_repo`, non-strict): the first of `<p>/.git`, `<p>`, `<p>.git/.git`, `<p>.git`
    that is a regular file (a gitfile) or a git directory, a gitfile followed — git itself (`--git-dir`) judges
    each candidate and names the common dir (a worktree's gitdir → its main repo's). None when git would open
    nothing there (the push would fail)."""
    p = p.rstrip("/") or "/"
    for suf in ("/.git", "", ".git/.git", ".git"):
        c = p + suf
        if not (os.path.isfile(c) or os.path.isdir(c)):
            continue
        rc, out = _target_git("/", [f"--git-dir={c}", "rev-parse", "--path-format=absolute", "--git-common-dir"], 10)
        if rc == 0 and out.strip():
            return out.strip()
        if os.path.isfile(c):
            return None   # git stops at a regular file; one that is no gitfile opens nothing
    return None


def _push_dest_key(url, base):
    """T-1529: where a push to `url` (configured in the repo at `base`) lands, as one key: a network URL →
    ("url", `_norm_remote_url`); a local path → the git common dir of the repository git would open there
    (`_local_git_common_dir`: `.git`-less paths, `<p>.git`, gitfiles as git resolves them; a bare repo is its own
    common dir, a working checkout's is its `.git`, so a push into another product's checkout matches that
    product's own repo key); ("unresolved", path) when git would open none — never keyed by its string."""
    n = _norm_remote_url(url, base)
    if not n:
        return None
    if not n.startswith("file:"):
        return ("url", n)
    p = n[len("file:"):]
    c = _local_git_common_dir(p)
    return _dir_key(c) if c else ("unresolved", p)


def code_repo_identity(d, remote="origin"):
    """T-1529: the repo folder `d` sits in, as {own, dest, remote, labels}: `own` = its checkout
    (`git rev-parse --show-toplevel`; git climbs, so two folders of one checkout are one) and its git common dir
    (every `git worktree` of one repo shares it); `dest` = where a deploy push to `remote` (the product's deploy
    remote, `_deploy_remote_name`) lands — each push URL resolved by `_push_dest_key`; `unresolved` = its local
    push URLs git would open no repository at (`product_code_dir_error` refuses them). Other remotes (a template,
    a fork's upstream) are not read. Not a repo / git unable to run → `d`'s own folder only. Compare with
    `same_code_repo`, never by path."""
    rc, out = _target_git(d, ["rev-parse", "--show-toplevel", "--git-common-dir"], 10) if Path(d).is_dir() \
        else (None, "")
    lines = out.splitlines() if rc == 0 else []
    top = (lines[0].strip() if lines else "") or str(d)
    own, common, dest, labels, unresolved = {_dir_key(top)}, None, set(), {}, []
    labels[_dir_key(top)] = top
    if len(lines) > 1 and lines[1].strip():
        common = _dir_key(os.path.join(str(d), lines[1].strip()))   # relative to `d` when not absolute
        own.add(common)
        labels.setdefault(common, top)
        rc, out = _target_git(d, ["remote", "get-url", "--push", "--all", "--end-of-options", remote], 10)
        for u in (out.splitlines() if rc == 0 else []):
            k = _push_dest_key(u, top)
            if k and k[0] == "unresolved":
                unresolved.append(u.strip())
            elif k:
                dest.add(k)
                labels.setdefault(k, k[1] if k[0] in ("url", "path") else u.strip())
    return {"own": frozenset(own), "common": common, "dest": frozenset(dest), "remote": remote, "labels": labels,
            "unresolved": unresolved}


def product_repo_identity(root, product=None):
    """T-1529: `code_repo_identity` of `product`'s code repo with its deploy remote."""
    return code_repo_identity(product_code_root(root, product), _deploy_remote_name(root, product))


def same_code_repo(a, b):
    """T-1529: why two `code_repo_identity` values are one deploy destination — a list of reasons, empty when
    they are not: one checkout or git common dir (a `git worktree`), or one's deploy push landing in the other's
    repo or deploy destination (a second clone of one origin, a local clone of the other's checkout)."""
    why = []
    if a["common"] is not None and a["common"] == b["common"]:
        why.append(("common", None, None))
    elif a["own"] & b["own"]:
        why.append(("checkout", None, None))
    for x, y, side in ((a, b, "a"), (b, a, "b")):
        for k in sorted(x["dest"] & y["own"], key=repr):
            why.append(("into", side, x["labels"].get(k, "")))
    for k in sorted(a["dest"] & b["dest"], key=repr):
        why.append(("dest", None, a["labels"].get(k, "")))
    return why


def _path_label(p, limit=60):
    """A path for a refusal line, cut at a `/` (never mid-segment) when longer than `limit`: `…/<tail>`."""
    t = one_line(str(p))
    if len(t) > limit:
        parts, tail = t.split("/"), ""
        for seg in reversed(parts):
            nxt = seg + ("/" + tail if tail else "")
            if len(nxt) + 2 > limit:
                break
            tail = nxt
        t = "…/" + (tail or parts[-1])
    return safe_label(t, limit=len(t) + 1)


def _same_repo_why(why, a, b, a_name, b_name, b_dir):
    """The reader's words for `same_code_repo`'s reasons (`a` = product `a_name`'s identity, `b_dir` = product
    `b_name`'s code repo folder)."""
    out = []
    for kind, side, lab in why:
        if kind in ("common", "checkout"):
            out.append(f"it shares a git common dir with product {b_name}'s code repository ({_path_label(b_dir)}) "
                       f"— a `git worktree` of it")
        elif kind == "into":
            x, n, o = (a, a_name, b_name) if side == "a" else (b, b_name, a_name)
            out.append(f"product {n}'s deploy remote `{x['remote']}` pushes to {_path_label(lab)}, which is "
                       f"product {o}'s code repository")
        else:
            out.append(f"product {a_name}'s deploy remote `{a['remote']}` and product {b_name}'s deploy remote "
                       f"`{b['remote']}` both push to {_path_label(lab)}")
    return "; ".join(dict.fromkeys(out)) or "it is the same repository"


def _is_repo_toplevel(d):
    """True when folder `d` is the top folder of its own git repo (`git -C d rev-parse --show-toplevel` is `d`,
    compared as the same folder on disk — symlinks and a case-insensitive volume included)."""
    rc, out = _target_git(d, ["rev-parse", "--show-toplevel"], 10)
    top = out.strip() if rc == 0 else ""
    try:
        return bool(top) and os.path.samefile(top, d)
    except OSError:
        return False


def product_code_dir_error(root, product=None):
    """T-1529: `_product_code_dir_own_error`, else a refusal line when the product's deploy push would land in
    another product's repository without being declared shared (T-1528: no `code.dir`, or the very same folder)
    — `same_code_repo`: one git common dir (a `git worktree`), or one product's deploy remote resolving to the
    other's repo or deploy destination (a second clone, a local clone of its checkout — QA d-v117-t1529-qa2/qa3).
    Other remotes (a template, a fork's upstream) are not compared. Names both products."""
    err = _product_code_dir_own_error(root, product)
    if err or not product:
        return err
    prods = project_products(root)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    ents = cfg.get(_products_key(cfg)) if isinstance(cfg, dict) else None
    e = next((x for x in (ents if isinstance(ents, list) else []) if isinstance(x, dict) and x.get("name") == product), {})
    if not (isinstance(e.get("code"), dict) and _safe_code_dir(e["code"].get("dir"))):
        return None   # no code.dir: declared shared with the project code repo (T-1528)
    mine_dir = product_code_root(root, product)
    mine = product_repo_identity(root, product)
    where = f".prdt/config.json `{_products_key(cfg)}[{product}]`"
    if mine.get("unresolved"):   # fail closed: no destination to compare (QA d-v117-t1529-qa4)
        return (f"`code.dir` `{safe_label(str(e['code'].get('dir')).strip())}` in {where} has no deploy destination "
                f"to judge: product {product}'s deploy remote `{mine['remote']}` pushes to the local path "
                f"{_path_label(mine['unresolved'][0])}, which git would not open as a repository — point that remote "
                f"at a repository (or a network URL)")
    for q in prods:
        if q == product or _product_code_dir_own_error(root, q):
            continue
        qdir = product_code_root(root, q)
        theirs = product_repo_identity(root, q)
        if _dir_key(mine_dir) == _dir_key(qdir):
            continue   # the very same folder: declared shared (T-1528)
        why = same_code_repo(mine, theirs)
        if why:
            return (f"`code.dir` `{safe_label(str(e['code'].get('dir')).strip())}` in {where} is not a deploy "
                    f"destination of its own: {_same_repo_why(why, mine, theirs, product, q, qdir)} — point product {product} at its own "
                    f"repository and deploy remote, or drop its `code.dir` to share product {q}'s declared repo")
    return None


def _product_code_dir_own_error(root, product=None):
    """T-1529: a refusal line when an added product's config entry SETS `code` but it is not a code repo of its
    own — `code` not an object, a `code.dir` `_safe_code_dir` rejects (empty, absolute, `..`), the project folder
    itself (`.`), a folder that is not there, one whose real path leaves the project (a symlink out), or one that
    is not the toplevel of its own git repo (git would climb to the enclosing repo: `docs`, `.prdt`, a subfolder
    of another product's repo — QA d-v117-t1529-qa1) — else None. `product_code_root` would read the wrong repo
    for those, so every per-product check refuses instead (QA d-v1164-t1528-qa1). No `code` / no `code.dir` = the
    product shares the project code repo (T-1528), not an error; the first product is never judged here."""
    prods = project_products(root)
    if not product or not prods or product == prods[0]:
        return None
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    if not isinstance(cfg, dict):
        return None
    key = _products_key(cfg)
    ents = cfg.get(key)
    e = next((x for x in (ents if isinstance(ents, list) else [])
              if isinstance(x, dict) and x.get("name") == product), None)
    if e is None or "code" not in e:
        return None
    where = f".prdt/config.json `{key}[{product}]`"
    c = e["code"]
    if not isinstance(c, dict):
        return f"`code` in {where} is not an object with `dir`"
    if "dir" not in c:
        return None
    d = _safe_code_dir(c.get("dir"))
    if d is None:
        return (f"`code.dir` {safe_label(str(c.get('dir')))} in {where} is not a folder name inside the project "
                f"(empty, absolute or `..`)")
    lab = safe_label(d)
    if os.path.normpath(d) == ".":
        return f"`code.dir` `{lab}` in {where} is the project folder itself, not a code repo of its own"
    full = Path(root) / d
    if not full.is_dir():
        return f"`code.dir` `{lab}` in {where} is not a folder of the project"
    real, proot = os.path.realpath(full), os.path.realpath(root)
    if not real.startswith(proot.rstrip(os.sep) + os.sep):
        return f"`code.dir` `{lab}` in {where} resolves outside the project ({safe_label(real)})"
    if not _is_repo_toplevel(full):
        rc, out = _target_git(full, ["rev-parse", "--show-toplevel"], 10)
        top = out.strip() if rc == 0 else ""
        enc = f"git climbs to the repo at {safe_label(top)}" if top else "it is in no git repository"
        return f"`code.dir` `{lab}` in {where} is not the top folder of its own git repository ({enc})"
    return None


def product_code_repos(root):
    """T-1529: every product's code repo once — [(products, code root)] in product order, the first product's
    repo (`code_root`) first. Products sharing a repo (an added product without `code.dir`, or one pointing at
    the same repo or deploy destination, `same_code_repo`) are listed together under it; an added product whose `code` `product_code_dir_error`
    refuses is left out (doctor's `deploy config` line names it). Legacy layout → [([], code_root)]."""
    prods = project_products(root)
    out, ids = [([], code_root(root))], [product_repo_identity(root, prods[0] if prods else None)]
    if prods:
        out[0][0].append(prods[0])
    for p in prods[1:]:
        if product_code_dir_error(root, p):
            continue
        c = product_code_root(root, p)
        k = product_repo_identity(root, p)   # T-1529: one repo = one checkout · common dir · deploy destination
        i = next((n for n, x in enumerate(ids) if same_code_repo(k, x)), None)
        if i is not None:
            out[i][0].append(p)
        else:
            ids.append(k)
            out.append(([p], c))
    return out


def ticket_product(root, tid):
    """T-1529: (product, None) — the product whose `docs/<product>/tickets/` holds ticket `tid` (`<tid>.md` or
    `<tid>-*.md`, any folder) — (None, None) when none does (legacy layout, or not found), (None, refusal line
    naming every file) when more than one product does (a stray copy would pick a repo by product order —
    QA d-v117-t1529-qa1)."""
    hits = {}
    for p in project_products(root):
        d = Path(root) / "docs" / p / "tickets"
        if d.is_dir():
            fs_ = sorted(set(d.rglob(f"{tid}.md")) | set(d.rglob(f"{tid}-*.md")))
            if fs_:
                hits[p] = fs_
    if len(hits) > 1:
        files = ", ".join(docs_rel(root, f) for fl in hits.values() for f in fl)
        return None, (f"ticket {tid} is found under {len(hits)} products ({', '.join(hits)}): {files} — "
                      f"one id names one ticket; rename or remove the stray file")
    return (next(iter(hits)) if hits else None), None


def ticket_code_root(root, tid):
    """T-1529: (code root of ticket `tid`'s product, None) | (None, refusal line) — the repo a track or a cloud
    test of that ticket runs in. A ticket of the first product, or one not found, → `code_root`; an id under two
    products, or a product whose `code.dir` is refused, → the refusal."""
    p, err = ticket_product(root, tid)
    if err:
        return None, err
    err = product_code_dir_error(root, p) if p else None
    if err:
        return None, f"{tid} belongs to product {p}, whose {err}"
    return product_code_root(root, p), None


def is_physically_split(root):
    """True when config carries a code.dir (physical split); drives meta staging."""
    return code_dir_name(root) is not None


_cli_part("trust")  # T-1585: Trust auto-accept · meta git helpers → prdt_cmd/trust.py


_cli_part("meta_doctor")  # T-1585: meta doctor checks (T-428) → prdt_cmd/meta_doctor.py


def _meta_stage_and_commit(root, message):
    """Allowlist-scoped stage + one commit. Layout-conditional, mirroring core's
    stageAllowlist (meta-git.ts, PRD §v1.3 설계 결정 4):
     - PHYSICALLY SPLIT: the code `.gitignore` no longer sits at projectRoot, so a
       plain `add -A -- <allowlist>` stages adds/edits/deletes while honoring only
       the meta repo's own info/exclude (derived artifacts + `<code.dir>/`).
     - LEGACY (shared work-tree): ignore-immune staging so a code-side `.gitignore`
       cannot refuse the allowlist — tracked changes via `ls-files --modified
       --deleted`, new files via `ls-files --others --exclude-from=<meta exclude>`,
       then `add -f`."""
    root = Path(root)
    allow = [e for e in read_meta_allowlist(root) if (root / e).exists()]
    if not allow:
        return

    if is_physically_split(root):
        if _meta_git(root, ["add", "-A", "--", *allow]).returncode != 0:
            return
    else:
        def ls_z(flags):
            r = _meta_git(root, ["ls-files", "-z", *flags, "--", *allow])
            return [p for p in r.stdout.split("\0") if p] if r.returncode == 0 else []

        excl = meta_git_dir(root) / "info" / "exclude"
        others = ["--others"] + (["--exclude-from", str(excl)] if excl.exists() else [])
        files = list(dict.fromkeys(ls_z(["--modified", "--deleted"]) + ls_z(others)))
        if not files:
            return
        if _meta_git(root, ["add", "-f", "--", *files]).returncode != 0:
            return
    if _meta_git(root, ["diff", "--cached", "--quiet"]).returncode == 0:
        return  # diff-empty
    _meta_git(root, ["commit", "-m", message, "--allow-empty-message"])


def init_meta_split(root):
    """Fresh-init meta split: code `.git` (at codeRoot) + `.prdt/meta.git`
    (work-tree = projectRoot) + initial snapshot — zero user git interaction
    (§10). No code `.gitignore` managed block (PRD §v1.3 설계 결정 2). Returns
    None on success, an error string on failure (init never hard-fails on git
    trouble; the scaffold must still land).

    NB (T-377 scope): the fresh-init PHYSICAL layout — actually creating
    `<code.dir>/` and moving code into it — is T-378. Here codeRoot resolves via
    config; with no code.dir yet (fresh legacy default) codeRoot == projectRoot,
    so `git init` lands at the root exactly as before. The codeRoot/split-aware
    anchoring is in place for when T-378 records code.dir at init time."""
    root = Path(root)
    try:
        cr = code_root(root)  # projectRoot in legacy (fresh) init; codeRoot once split
        if not (cr / ".git").exists():
            r = _git(["init", "-q"], cr)
            if r.returncode != 0:
                return (r.stderr or "git init failed").strip()
        gd = meta_git_dir(root)
        prob = meta_git_trust_problem(root)  # T-848: before `git init` follows a gitfile
        if prob:
            return meta_git_refusal(prob)
        if not (gd / "HEAD").exists():
            # T-905: `git init --bare` copies its template (info/exclude, hooks/*,
            # description) into a half-carried directory, through any link in it.
            linked = _state_tree_link(gd)
            if linked:
                return f"{linked} is a symlink in a carried .prdt/meta.git — not followed (remove it, then run `prdt init` again)"
            gd.parent.mkdir(parents=True, exist_ok=True)
            r = _git(["init", "--bare", "-q", str(gd)], root)
            if r.returncode != 0:
                return (r.stderr or "meta git init failed").strip()
        prob = meta_git_trust_problem(root)  # T-848: a clone-carried meta.git
        if prob:
            return meta_git_refusal(prob)
        # Idempotent repo-local config — mirrors meta-git.ts initMetaRepo (identity;
        # gpgsign/hooksPath neutralize the user's global gitconfig). core.worktree
        # is projectRoot (meta work-tree — unchanged by the split, §1).
        for k, v in (("core.bare", "false"), ("core.worktree", str(root)),
                     ("user.name", "prdt"), ("user.email", "prdt@localhost"),
                     ("commit.gpgsign", "false"), ("core.hooksPath", str(gd / "hooks"))):
            _git(["--git-dir", str(gd), "config", k, v], root)
        # Derived/gate excludes + the physical code dir (`<code.dir>/`) when split,
        # so the code tree never shows in meta `git status` (PRD §v1.3 설계 결정 3).
        cd = code_dir_name(root)
        excl = list(META_EXCLUDE_DEFAULT) + ([cd.rstrip("/") + "/"] if cd else [])
        state_write(root, gd / "info" / "exclude", "\n".join(excl) + "\n")  # T-905 (C5): link-refusing, mode kept
        _meta_stage_and_commit(root, "initial meta snapshot (prdt init)")
        return None
    except Exception as e:  # git absent / perms — degrade, never block init
        return str(e)


_cli_part("meta_prepush")  # T-1585: pre-push hook (T-481) · foreign pre-push (T-581) · promotion path (T-506) → prdt_cmd/meta_prepush.py


_cli_part("init")  # T-1585: release-notes scaffold (T-453) · init → prdt_cmd/init.py


_cli_part("wiki_refs")  # T-1585: wiki refs (T-448) → prdt_cmd/wiki_refs.py


# ── wiki ──────────────────────────────────────────────────────────────────────

def require_root():
    root = find_project_root()
    if not root:
        sys.exit(msg(load_messages(), "cli.error.noproject"))
    return root


_cli_part("index")  # T-1585: index (T-674) · _shared-state-guard (T-601) → prdt_cmd/index.py


def write_machine_index(mpages):
    """Regenerate the machine store's own index.md (skipped when the store does
    not exist yet — a reader of an absent store must not create it)."""
    mdir = machine_wiki_root()
    if mdir.is_dir():
        try:   # T-1079: a link planted at the machine index.md is refused, never written through
            state_write(mdir, mdir / "index.md", render_wiki_index(mpages, MACHINE_INDEX_HEADER),
                        create_dirs=False)
        except StateLinkError as e:
            print(msg(load_messages(), "cli.warn.machine-index", error=e.strerror), file=sys.stderr)


_cli_part("wiki")  # T-1585: wiki · wiki promote (T-477) · inbox (T-479) · feedback (T-534) → prdt_cmd/wiki.py


def _wiki_lint_view(root):
    """T-1218: (pages, resolve) for `wiki_lint`. Every page once, named the way
    the first product's view names it — never the current product's, so a
    finding reads the same whatever po-state focuses on. `resolve(page, link)`
    → (exists, target page or None): a bare name resolves in the view of the
    product whose folder holds the page (a `_shared` page: the first product's),
    a `[[<product>:name]]` link in that product's view. A target that exists
    but is shadowed in the first product's view has no page row (None).
    Legacy / one product: the single view, unchanged."""
    prods = project_products(root)
    pages = scan_wiki(root, prods[0] if prods else None)
    if len(prods) < 2:
        by_name = wiki_name_map(pages)
        return pages, lambda pg, l: (l in by_name, by_name.get(l))
    by_path = {p["path"]: p for p in pages}
    views = {}

    def view(p):
        if p not in views:
            views[p] = wiki_name_map(scan_wiki(root, p))
        return views[p]

    def resolve(pg, l):
        pfx, sep, rest = l.partition(":")
        if sep and pfx in prods:
            hit = view(pfx).get(rest)
        else:
            hit = view(_product_from_docs_path(root, pg["path"], prods) or prods[0]).get(l)
        if hit is not None and "chunks" in hit:   # T-1703: `[[<page>]]` = a chunk directory
            return True, dict(hit, chunks=[by_path[c["path"]] for c in hit["chunks"] if c["path"] in by_path])
        return (hit is not None, by_path.get(hit["path"]) if hit else None)
    return pages, resolve


WIKI_CHUNK_WARN_BYTES = 4096   # T-1703: a chunk is one case — past 4 KB lint warns, never blocks


def wiki_store_shape_warnings(wdir, label, pages):
    """T-1703 chunk-directory shape of ONE store: a file `<page>.md` beside a
    directory `<page>/` is an error (one page, two shapes); a directory inside
    a chunk directory is reported (one level only, never read); a chunk over
    4 KB warns. `pages` = that store's rows; `label` = the path prefix each
    line names the store by (`docs/_shared/wiki/` · `machine:`). Links are
    not followed (T-1079) — a linked directory is skipped."""
    out = []
    try:
        entries = sorted(wdir.iterdir()) if wdir.is_dir() else []
    except OSError:
        entries = []
    for d in entries:
        if (d.name.startswith(".") or d.name.endswith(".md") or not is_wiki_chunk_dir_name(d.name)
                or d.is_symlink() or not d.is_dir()):
            continue
        if (wdir / f"{d.name}.md").exists():
            out.append(f"wiki: error: {label}{d.name}.md and {label}{d.name}/ both exist — "
                       f"one page, two shapes; keep the file or the chunk directory")
        try:
            subs = sorted(x for x in d.iterdir() if not x.name.startswith(".") and x.is_dir())
        except OSError:
            subs = []
        out += [f"wiki: {label}{d.name}/{x.name}/ is a directory inside a chunk directory — "
                f"not read (one level only)" for x in subs]
    out += [f"wiki: chunk {pg['name']} is {pg['bytes'] / 1024:.1f} KB (> 4 KB) — one case per chunk"
            for pg in pages if "/" in pg["name"] and (pg.get("bytes") or 0) > WIKI_CHUNK_WARN_BYTES]
    return out


def wiki_lint(root):
    pages, resolve = _wiki_lint_view(root)
    warns = []
    # unusable frontmatter shapes, named per file (T-550) — reported, never fatal
    for pg in pages:
        warns += [f"wiki: {pg['path']}: {x}" for x in pg.get("problems") or []]
    # `machine:` prefixed links resolve against the machine store (design
    # linkage §2 C2, T-674 slice 2c) — a project-wiki page citing one is legal
    # (curate-wiki.md's own prescribed form), so it is checked, not just
    # skipped: dead against the RIGHT store instead of the wrong one.
    mach_by_name = wiki_name_map(scan_machine_wiki())
    inbound = set()
    for pg in pages:
        for l in pg["links"]:
            if l.startswith(MACHINE):
                if l not in mach_by_name:
                    warns.append(f"wiki: [[{l}]] referenced from {pg['name']} does not "
                                 f"exist (machine wiki)")
                continue
            found, tgt = resolve(pg, l)
            if tgt is not None:   # `[[<page>]]` of a chunk directory reaches every chunk
                inbound.update(c["path"] for c in tgt.get("chunks") or [tgt])
            if not found:
                warns.append(f"wiki: [[{l}]] referenced from {pg['name']} does not exist")
    # orphan = a page no link reaches and that links nowhere. A chunk directory
    # is one page (T-1703): reached when any chunk is, linking when any chunk does.
    groups = {}
    for pg in pages:
        groups.setdefault(wiki_page_key(pg["name"]), []).append(pg)
    for key, rows in groups.items():
        if (any(r["status"] == "live" for r in rows) and not any(r["path"] in inbound for r in rows)
                and not any(r["links"] for r in rows)):
            warns.append(f"wiki: orphan page {key} (no links in or out)")
    for pg in pages:
        for l in pg["links"]:
            tgt = mach_by_name.get(l) if l.startswith(MACHINE) else resolve(pg, l)[1]
            if tgt and tgt["status"] == "superseded" and pg["status"] == "live":
                warns.append(f"wiki: live page {pg['name']} references superseded [[{l}]]")
    stores = [(shared_docs_dir(root) / "wiki", docs_rel(root, shared_docs_dir(root) / "wiki") + "/")]
    stores += [(Path(root) / "docs" / p / "wiki", f"docs/{p}/wiki/") for p in project_products(root)]
    for wdir, label in dict.fromkeys(stores):
        if wdir.is_dir():
            warns += wiki_store_shape_warnings(
                wdir, label, wiki_store_pages(wdir, relative_to=root, no_links_below=Path(root)))
    warns += wiki_store_shape_warnings(machine_wiki_root(), MACHINE, scan_machine_wiki())
    inbox = docs_path(root, "wiki") / "inbox.md"
    if inbox.exists():
        n = sum(1 for l in inbox.read_text(encoding="utf-8").splitlines()
                if l.strip().startswith("-"))
        if n >= INBOX_PILE_LINES:
            warns.append(f"wiki: inbox has {n} uncurated lines (≥{INBOX_PILE_LINES}) — run curate-wiki")
    idx = docs_path(root, "wiki") / "index.md"
    if pages and not idx.exists():
        warns.append("wiki: index.md missing — run `prdt wiki reindex`")
    # C1 (design linkage §2) — the same `[[…]]` scan, widened to docs/prd/**
    # and docs/tickets/**.
    warns += prd_ticket_link_warnings(root)
    return warns


def _wiki_single_site_tokens(path):
    """(subject[], claim[]) read out of a wiki page's `single_site:` frontmatter
    block — a narrow, purpose-built nested-map read kept separate from
    `parse_frontmatter`'s flat-key minimal-YAML subset (T-664). `single_site`
    (`subject: [...]` / `claim: [...]` nested one level under it) is the only
    nested-map shape anywhere in the wiki store today, so widening the shared
    parser's contract for every other caller was not worth it for one field.
    Empty lists when the page carries no such block, or either half is absent."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return [], []
    if not text.startswith("---\n"):
        return [], []
    end = text.find("\n---", 4)
    if end < 0:
        return [], []
    fm_text = text[4:end]
    m = re.search(r"^single_site:[ \t]*$\n((?:^[ \t]+\S.*$\n?)*)", fm_text, re.M)
    if not m:
        return [], []
    block = m.group(1)

    def _tokens(key):
        km = re.search(rf"^[ \t]*{key}:[ \t]*\[(.*)\][ \t]*$", block, re.M)
        if not km:
            return []
        return [x.strip().strip("'\"") for x in km.group(1).split(",") if x.strip()]

    return _tokens("subject"), _tokens("claim")


def _ticket_log_excluded_lines(path):
    """Absolute (1-based) line numbers of `path` that fall under its `log`
    frame key (viewer alias table: "진행 기록" etc.) — the one frame key the
    wiki-single-site scan surface excludes from an open ticket (dated progress
    notes, not a restatement of a fact). Reuses the same H2 segmentation
    `fmt_ticket_body` reads so a heading the frame already recognizes is never
    re-decided here. Best-effort — an unreadable file excludes nothing rather
    than raising."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return set()
    header, body = split_ticket_header_body(text)
    header_lines = header.count("\n")
    excluded = set()
    matches = list(H2_RE.finditer(body))
    for i, m in enumerate(matches):
        key, _ = resolve_frame_heading(m.group(1))
        if key != "log":
            continue
        start = m.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        first = header_lines + body.count("\n", 0, start) + 1
        last = header_lines + body.count("\n", 0, end) + 1
        excluded.update(range(first, last + 1))
    return excluded


def wiki_single_site_warnings(root, trows):
    """T-664: a wiki page's `single_site: {subject: [...], claim: [...]}`
    frontmatter names it the ONE citation site for a fact. A line elsewhere
    that carries a subject token AND a claim token together (case exactly as
    the page's own frontmatter spells them), without citing that page
    (`[[<slug>]]` or `docs/wiki/<slug>.md` on the SAME line), restates the fact
    instead of pointing at it. Generic over any page carrying the frontmatter —
    this rule knows nothing about GUI or any other project vocabulary, only the
    shape (T-664 Outcome, `wiki-single-site` spec). `Skipped` when no project
    wiki page carries the block.

    Scan surface (T-664 spec — "living documents only"): docs/prd/PRD.md ·
    docs/design.md · docs/features/*.md · docs/wiki/*.md (excluding a
    single_site page's own file, `type: decision|retro|learning`, and
    index.md/inbox.md/log.md — `scan_wiki` already drops the latter three) ·
    every OPEN ticket's body outside its own `log` frame key. Excluded and why:
    a decision/retro/learning page and a ticket's `log` key are dated record,
    not a live restatement; a `done` ticket is closed record the same way;
    docs/prd/versions/*.md and docs/artifacts/** are never globbed here at
    all, for the same reason; `.html` never matches an `*.md` glob."""
    wiki_dir = docs_path(root, "wiki")
    sites = []  # (slug, path, subject_tokens, claim_tokens)
    if wiki_dir.is_dir():
        # T-1703: a chunk `<page>/<chunk>.md` is a site too, slug `<page>/<chunk>`
        for slug, p, _t in _wiki_store_files(wiki_dir, True):
            subj, claim = _wiki_single_site_tokens(p)
            if subj and claim:
                sites.append((slug, p, subj, claim))
    if not sites:
        return Skipped("no single_site page")

    warns = []

    def _read_lines(p):
        try:
            return p.read_text(encoding="utf-8").splitlines()
        except OSError:
            return []

    def _scan(rel_path, lines, excluded_lines=frozenset()):
        abs_path = root / rel_path
        for lineno, text in enumerate(lines, start=1):
            if lineno in excluded_lines:
                continue
            for slug, site_path, subj_tokens, claim_tokens in sites:
                if abs_path == site_path:
                    continue  # a page never needs to cite itself
                if f"[[{slug}]]" in text or f"docs/wiki/{slug}.md" in text:
                    continue
                if "/" in slug and f"[[{wiki_page_key(slug)}]]" in text:
                    continue  # citing the whole page cites its chunk
                if any(t in text for t in subj_tokens) and any(t in text for t in claim_tokens):
                    warns.append(f"wiki-single-site: {rel_path}:{lineno} restates {slug} without citing it")

    for _prod, prd_dir in product_docs_dirs(root, "prd"):   # T-1214: every product's PRD
        prd_path = prd_dir / "PRD.md"
        if prd_path.is_file():
            _scan(docs_rel(root, prd_path), _read_lines(prd_path))

    for design_path in docs_layer_chain(root, "design.md"):
        if design_path.is_file():
            _scan(docs_rel(root, design_path), _read_lines(design_path))

    for features_dir in dict.fromkeys([docs_path(root, "features")]
                                      + [d.parent / "features" for _p, d in product_docs_dirs(root, "prd")]):
        if features_dir.is_dir():
            for p in sorted(features_dir.glob("*.md")):
                _scan(str(p.relative_to(root)), _read_lines(p))

    for pg in scan_wiki(root):
        if pg["type"] in ("decision", "retro", "learning"):
            continue
        _scan(pg["path"], _read_lines(root / pg["path"]))

    for row in trows:
        if row["status"] != "open":
            continue
        p = root / row["path"]
        _scan(row["path"], _read_lines(p), _ticket_log_excluded_lines(p))

    return warns


def machine_wiki_warnings():
    """The machine store is pull-only, so its budget is about curation, not tokens:
    past ~15 pages it stops being a shelf you can hold in your head. Read-only —
    doctor runs from inside a project and never writes the tool home."""
    wdir = machine_wiki_root()
    if not wdir.is_dir():
        return []
    pages = scan_machine_wiki()
    warns = []
    for pg in pages:
        warns += [f"machine wiki: {pg['path']}: {x}" for x in pg.get("problems") or []]
    n_pages = len({wiki_page_key(pg["name"]) for pg in pages})   # T-1703: a chunk directory is one page
    if n_pages > CAPS["machine_wiki_pages"]:
        warns.append(f"machine wiki: {n_pages} pages (budget ~{CAPS['machine_wiki_pages']}) — "
                     f"merge, split, or move project-scope knowledge back to docs/wiki/")
    if pages:
        idx = wdir / "index.md"
        want = render_wiki_index(pages, MACHINE_INDEX_HEADER)
        if not idx.is_file():
            warns.append("machine wiki: index.md missing — run `prdt wiki reindex`")
        elif idx.read_text(encoding="utf-8") != want:
            warns.append("machine wiki: index.md stale vs pages — run `prdt wiki reindex`")
    return warns


# T-535: a live SoT doc citing a discipline-tree path that no longer exists is
# worse than a stale claim sitting inert — it hands the reader a pointer that
# resolves to nothing (or the reader's own reconstruction of "what it probably
# meant", which is exactly how a ≤100 cap got inherited from a page that no
# longer governs anything, T-509). `prdt wiki lint` only resolves `[[wikilink]]`
# targets, and only inside docs/wiki/ — a plain-path citation in docs/design.md
# or a persona Tier1 doc was invisible to every existing check (the T-535
# surface-4 case: `designer/bookshelf/ux-principles.md`, superseded by
# `designer/style-library/ux-principles.md`).
#
# Deliberately narrow, to keep the false-positive rate at zero rather than
# merely low: only a small, curated set of docs is scanned (habit.md +
# bookshelf/*.md pages, never a dated log like decisions.md/calibration-log.md/
# version-summaries/* — those are episodic record, frozen once written, same
# as a closed PRD version section), and only a backtick-quoted `.md` path
# carrying one of DISCIPLINE_PATH_MARKERS counts as a candidate — a bare
# sibling-relative filename used as a generic example (`routing.md`,
# `po-loop.md`) never matches, so this never fires on doc-internal prose.
DISCIPLINE_PATH_MARKERS = ("discipline/", "doctrine/", "bookshelf/", "style-library/",
                            "playbooks/", "/habit.md", "/contracts.md")
_BACKTICK_MD_PATH_RE = re.compile(r"`([^`\s]+\.md)`")


def _live_sot_discipline_docs(root):
    """Curated, not globbed: docs/design.md + each persona's habit.md and
    bookshelf/*.md — excluding the dated-log pages (decisions.md,
    calibration-log.md, version-summaries/*) that the same personas keep in the
    same directories. Everything under docs/archive/, docs/tickets/,
    docs/retrospectives/, docs/artifacts/ is out of scope on the same
    closed-record logic."""
    out = []
    for design in docs_layer_chain(root, "design.md"):
        if design.is_file():
            out.append(design)
    for persona in ("po", "designer", "developer", "qa"):
        pdir = docs_path(root, persona)
        h = pdir / "habit.md"
        if h.is_file():
            out.append(h)
        bdir = pdir / "bookshelf"
        if bdir.is_dir():
            for p in sorted(bdir.glob("*.md")):
                if p.name in ("decisions.md", "calibration-log.md"):
                    continue
                out.append(p)
    return out


def dead_discipline_path_warnings(root, mirror=None):
    """T-565 C3: the bases have to include the tree that actually BINDS.

    `<codeRoot>/packages/core/discipline` is the discipline tree as THIS
    repository lays it out — it exists only when the project under inspection is
    prdt itself, so the "false-positive rate zero" this check was measured at was
    zero in one repository. Everywhere else the personas are bound by the
    installed mirror `discipline_root()` returns, and a live citation resolving
    there (`developer/playbooks/code-review.md`) was reported as a dead path.
    `mirror` is a parameter so a test can drive it; None means ask."""
    cr = code_root(root)
    droot = cr / "packages" / "core" / "discipline"
    if mirror is None:
        mirror = discipline_root()
    warns = []
    for doc in _live_sot_discipline_docs(root):
        try:
            text = doc.read_text(encoding="utf-8")
        except OSError:
            continue
        rel_doc = doc.relative_to(root)
        # doc.parent is a base too: a bare `bookshelf/<file>.md` citation with no
        # persona prefix (docs/qa/habit.md → `bookshelf/fail-patterns.md`) is a
        # sibling-relative reference within that persona's own docs/ dir, not a
        # repo-rooted one.
        bases = [root, cr, droot, doc.parent]
        if mirror is not None:
            bases.append(mirror)
        for m in _BACKTICK_MD_PATH_RE.finditer(text):
            cand = m.group(1)
            if cand.startswith("~"):
                continue  # machine-home path — not repo-relative, not this check's job
            if not any(marker in cand for marker in DISCIPLINE_PATH_MARKERS):
                continue
            if any((base / cand).exists() for base in bases):
                continue
            try:   # T-1103: an As-Is `docs/…` citation → its To-Be file (T-1104 seam)
                if (root / resolve_docs_ref(root, cand)).exists():
                    continue
            except DocsLayoutError:
                pass
            checked = "meta root, code root, code discipline tree, doc's own dir"
            if mirror is not None:
                checked += f", and the installed discipline mirror ({mirror})"
            warns.append(f"discipline-path: {rel_doc} cites `{cand}` — no such path "
                         f"(checked {checked})")
    return warns


PUNCT_FOLD = str.maketrans({"—": "-", "–": "-", "‑": "-", "―": "-",
                            "“": '"', "”": '"', "‘": "'", "’": "'"})


def normalize_rule_line(s):
    """Canonical form of one override line. Deliberately shallow — case, list
    marker, emphasis/code ticks, dash and quote variants, whitespace, trailing
    punctuation. Two copies of the SAME rule collapse to one string; two lines
    about the same topic in different words stay different, which is what keeps
    duplicate detection mechanical instead of a judgment call."""
    s = unicodedata.normalize("NFKC", s).strip()
    s = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", s)
    s = s.translate(PUNCT_FOLD)
    s = re.sub(r"[*_`]", "", s)
    s = re.sub(r"\s+", " ", s)
    # `!?` joined the set in T-578 QA F5: the docstring said "trailing
    # punctuation" but the set held only the quiet marks, so `… ONLY!` and
    # `… ONLY.` normalized apart and a duplicated rule shouted its way past the
    # sweep. Widening a strip can only make two keys MORE equal, and only ever
    # for keys that already differ by nothing but a final mark.
    return s.strip(" .·:;!?").casefold()


def is_rule_line(raw, key):
    """Rule-bearing lines only: headings, frontmatter fences, blanks and HTML
    comments are structure that legitimately repeats across layers."""
    st = raw.strip()
    if not st or st.startswith(("#", "<!--", "---", "===")):
        return False
    return len(key) >= 8 and re.search(r"\w", key) is not None


# ── hook roster + fire evidence (T-445 / T-491) ───────────────────────────────
# Derivation chain: scripts/hook-manifest.json is the SoT; install.sh mirrors
# EXACTLY the manifest basenames into $PRDT_HOME/hooks and registers exactly the
# manifest registrations. The manifest itself is not shipped into the mirror, so
# on an installed machine the mirror IS the roster, and that is what doctor
# reads — never a list hand-copied into this file (the T-445 drift class).
GOVERNOR_HOOK = "prdt-call-governor.sh"
# Counting (PostToolBatch) and enforcing (PreToolUse) are a pair: register the
# enforcer alone and it reads a counter nothing increments — silent
# non-enforcement that looks exactly like a governor with nothing to say.
GOVERNOR_EVENTS = ("PostToolBatch", "PreToolUse")
# The hook's witness file for a counter `<sid>.<aid>` is `.hw-<sid>.<aid>` in the
# same directory — one byte per counted turn, appended after the counter's own
# byte, which is what lets doctor tell a deleted or truncated counter (T-567)
# from a fresh one. The hook owns this name; the parity between the two is
# pinned by a test rather than by trust (the T-445 "same fact in two files" class).
GOVERNOR_WITNESS_PREFIX = ".hw-"
# T-491 R2-2: the `.fired-<event>` marker is create-once — the hook only ever
# `>`-truncates it, so once it exists it exists forever, and doctor's
# is_file() check goes green on day 1 and STAYS green even if a later harness
# upgrade changes the payload shape enough to make the hook silently fail open
# (T-445's lesson: an accepted-but-dead registration leaves no other trace).
# A calendar-age check on the marker's own mtime is the only thing that can
# still tell "fired" apart from "fired once, a long time ago". 7 days is the
# threshold: the governor is matcher-less and fires on EVERY tool call in
# EVERY prdt project on the machine, so a week with no fire at all already
# means no prdt-developer/-qa/-designer dispatch ran anywhere on this machine
# in that window — rare for an active install — while staying wider than one
# quiet weekend (Fri→Mon is 3 days) so a normal gap in usage doesn't page
# a false alarm.
GOVERNOR_STALE_DAYS = 7


# ── shared-derived-state CLI guard (T-601) ────────────────────────────────────
# Single source of truth for "which prdt-side write rewrites state shared across
# every session/worktree on this machine, not one dispatch's own scratch" — the
# acceptance's own requirement, so a future writer of shared state has one place
# to add itself rather than a prose rule to remember. PO-observed 2026-09-10,
# same cause 3x same day: the PO ran `prdt wiki reindex` from their own session
# while a worker's own test suite (packages/core, unrelated PRDT_HOME — workers
# run sandboxed, T-450) was mid-run; ~/.prdt/wiki/index.md's mtime moved under
# it and the suite's own real-home tripwire read that as contamination and
# failed a run that was otherwise fine.
SHARED_DERIVED_STATE_WRITERS = {
    "wiki reindex": (".prdt/index.db", "docs/wiki/index.md", "$PRDT_HOME/wiki/index.md"),
    "artifacts sync": ("docs/artifacts/manifest.json",),
    "install.sh mirror write": ("$PRDT_HOME/discipline/", "$PRDT_HOME/hooks/",
                                 "$PRDT_HOME/bin/prdt", "$PRDT_HOME/doctrine.md"),
}

# Freshness threshold (seconds) for "does a dispatch look live right now".
# Measured (docs/wiki/fact--test-suite.md, T-649/656/668/703/718): the core
# suite alone runs ~456s single-worker and up to ~10 min (600s) in a detached
# worktree under load 6-8. The signal below (a call-governor counter's mtime)
# advances once per ASSISTANT TURN, not per wall-clock second, so a live
# dispatch mid-way through one long verification Bash call — the exact shape
# all 3 T-601 observations were — can leave that mtime up to a whole tool
# timeout old while still very much running. Set above the slowest measured
# gap rather than at it: this guard only WARNS (acceptance line 3; same
# direction as T-765's precedent — warn+record over refuse when refusing can
# stop legitimate work and there is no observation yet that refusing would
# have done better), so a false POSITIVE costs one printed line the PO can
# read and ignore, while a false NEGATIVE silently reproduces the exact
# incident this ticket exists to catch. That asymmetry is why this leans
# generous rather than tight.
LIVE_DISPATCH_FRESH_S = 900  # 15 min — 1.5x the slowest measured single-tool gap

# Counter filename shape, byte-identical in spirit to RE_SID/RE_AID in
# prdt-call-governor.sh (that hook is bash-only, no forks allowed on its hot
# path, so it cannot import this — the T-561 "deliberate copy" class; a test
# pins the two shapes against each other). Exactly one `.`, no leading dot:
# matches `<sid>.<aid>` only and excludes `.fired-<event>` (fires on EVERY
# session's every tool call in EVERY prdt project on the machine — far too
# broad a signal, see GOVERNOR_STALE_DAYS above), `.hw-<sid>.<aid>` (witness,
# leading dot) and `<sid>.<aid>.w<band>` (band marker, two dots). The counter
# itself only ever advances for prdt-developer/-qa/-designer dispatches
# (call-governor's own persona scope) — exactly "a worker is running", never
# the PO's or main session's own tool calls.
_RUN_COUNTER_RE = re.compile(r'^[A-Za-z0-9_-]{8,64}\.[A-Za-z0-9_-]{4,64}$')


def warn_live_dispatch(label):
    """Print `live_dispatch_warning(label)` to stderr when there is one — the
    one shape every shared-derived-state writer uses."""
    w = live_dispatch_warning(label)
    if w:
        print(w, file=sys.stderr)


def live_dispatch_warning(label):
    """Read-only (contracts §Return: run/ is never written or cleared here,
    T-514 owns cleanup) — `label` names the calling command for the printed
    line. Returns a warning string, or None when nothing under
    run/call-governor looks live within LIVE_DISPATCH_FRESH_S."""
    run_dir = prdt_home() / "run" / "call-governor"
    if not run_dir.is_dir():
        return None
    newest = None
    try:
        entries = list(run_dir.iterdir())
    except OSError:
        return None
    for p in entries:
        if not _RUN_COUNTER_RE.match(p.name):
            continue
        try:
            if not p.is_file():
                continue
            mt = p.stat().st_mtime
        except OSError:
            continue
        if newest is None or mt > newest:
            newest = mt
    if newest is None:
        return None
    age_s = (datetime.now(timezone.utc)
              - datetime.fromtimestamp(newest, tz=timezone.utc)).total_seconds()
    if age_s > LIVE_DISPATCH_FRESH_S:
        return None
    return (f"⚠ prdt {label}: a dispatch looks live on this machine (worker activity "
            f"~{int(age_s)}s ago, {run_dir}) — this command rewrites shared derived "
            f"state ({', '.join(SHARED_DERIVED_STATE_WRITERS.get(label, ()))}) a "
            f"running worker may read mid-write (T-601, PO-observed 2026-09-10: this "
            f"exact shape killed a running worker's test 3x same day). Proceeding "
            f"anyway — this is a warning, not a block; check `ListAgents` first if "
            f"you are not sure what is running.")


def claude_settings_path():
    """Where the harness reads hook registrations. `CLAUDE_DIR` redirects it —
    the same override install.sh takes, and how a test drives this without
    touching the developer's own ~/.claude."""
    env = os.environ.get("CLAUDE_DIR")
    return (Path(env) if env else Path.home() / ".claude") / "settings.json"


def hook_registration_warnings():
    """Mirror ↔ settings.json parity, plus proof that the governor's events FIRE.

    The firing half exists because registration is NOT evidence: a misspelled
    event name in settings.json is accepted with no error, no warning and no log
    line (measured on harness 2.1.235, T-498 §8 r6), so a dead registration is
    indistinguishable from a live one by reading files. The governor stamps a
    marker per event when it runs, and that marker is the only thing here that
    can tell the difference. It is checked only for the governor because it is
    the only hook that leaves evidence — and the only one whose failure is
    otherwise invisible."""
    hooks_dir = prdt_home() / "hooks"
    if not hooks_dir.is_dir():
        # No install on this machine — not this check's business, and (T-560)
        # not a clean bill either: it is the shape of "could not look".
        return Skipped(f"no install mirror at {hooks_dir} — nothing to compare settings.json against")
    mirrored = sorted(p.name for p in hooks_dir.glob("prdt-*.sh"))
    if not mirrored:
        return Skipped(f"{hooks_dir} holds no prdt-*.sh — no hook roster to check registration for")

    settings_path = claude_settings_path()
    settings = read_json(settings_path)
    if not isinstance(settings, dict):
        return [f"hooks: {settings_path} missing or invalid JSON — no prdt hook is registered on this machine"]

    per_event = {}
    hooks = settings.get("hooks")
    if isinstance(hooks, dict):
        for event, entries in hooks.items():
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                for h in entry.get("hooks") or []:
                    cmd = h.get("command") if isinstance(h, dict) else None
                    if isinstance(cmd, str):
                        per_event.setdefault(str(event), []).append(cmd)
    commands = [c for cmds in per_event.values() for c in cmds]

    warns = []
    for b in mirrored:
        if not any(b in c for c in commands):
            warns.append(f"hooks: {b} is mirrored in {hooks_dir} but registered nowhere in "
                         f"{settings_path} — re-run install.sh")
    stale = []
    for c in commands:
        name = c.strip('"').split()[0].strip('"').rsplit("/", 1)[-1]
        if name.startswith("prdt-") and name.endswith(".sh") and name not in mirrored and name not in stale:
            stale.append(name)
    for name in stale:
        warns.append(f"hooks: {name} is registered in {settings_path} but absent from {hooks_dir} — "
                     f"stale entry, re-run install.sh")

    if any(GOVERNOR_HOOK in c for c in commands):
        run_dir = prdt_home() / "run" / "call-governor"
        for ev in GOVERNOR_EVENTS:
            if not any(GOVERNOR_HOOK in c for c in per_event.get(ev, [])):
                warns.append(f"hooks: call governor is not registered on {ev} — counting "
                             f"(PostToolBatch) and enforcement (PreToolUse) are a pair, and half of it "
                             f"silently does nothing (T-491)")
                continue
            marker = run_dir / f".fired-{ev}"
            if not marker.is_file():
                warns.append(f"hooks: call governor is registered on {ev} but has never fired "
                             f"(no {marker}) — a misspelled event name is accepted by the "
                             f"harness with no error at all, so check the event name; if no tool call has "
                             f"run in a prdt project since install, this clears itself")
                continue
            # The marker is create-once (T-491 R2-2): it never proves the hook is
            # STILL alive, only that it fired at some point in the past. Age it
            # off the marker's own mtime rather than its content.
            try:
                mtime = marker.stat().st_mtime
                age_days = (datetime.now(timezone.utc) - datetime.fromtimestamp(mtime, tz=timezone.utc)).days
            except OSError:
                age_days = None
            if age_days is not None and age_days > GOVERNOR_STALE_DAYS:
                warns.append(f"hooks: call governor is registered on {ev} and has fired before, but not "
                             f"in the last {GOVERNOR_STALE_DAYS}d ({marker} last updated ~{age_days}d ago) "
                             f"— if prdt-developer/-qa/-designer dispatches HAVE run in that window, the "
                             f"harness likely changed its payload shape under this hook and it is now "
                             f"failing open silently; re-run one short dispatch and confirm {marker} updates. "
                             f"If nothing has dispatched anywhere on this machine in that window, this is "
                             f"expected and clears itself on the next tool call")

        # Counter tamper — FOUR states, not one (T-519 v2, widened by T-567).
        #
        # Round 1 asked `exists() and not is_file()`, chosen to mirror the hook's
        # guard exactly. That was the right instinct and the wrong question,
        # because the guard itself was too narrow: two of the three evasions QA
        # then reproduced leave a state this predicate calls HEALTHY.
        #
        #   non-regular   directory / FIFO / socket planted at a counter path:
        #                 append and read fail forever, the count pins at 0, and
        #                 the `.fired-*` markers above stay green. Round 1's case.
        #   symlink       ANY symlink at ANY path in here, whatever it points at.
        #                 `-f` follows the link, so a link to a regular file
        #                 passed the old guard and the hook appended a byte per
        #                 turn to whatever it named; a DANGLING link is the same
        #                 primitive in create form (`>>` through one creates the
        #                 target — measured, and the reason round 1's "dangling is
        #                 not tamper" note is now reversed); and the `.fired-*`
        #                 markers are written with `>`, making a link there an
        #                 arbitrary-file TRUNCATE. None of that is about the
        #                 target's shape, so neither is the test.
        #   missing       the counter is gone but its witness stands: `rm -f`.
        #   truncated     the counter is SHORTER than its witness: `: >`.
        #
        # The witness (`.hw-<key>`, written by the hook one byte per counted turn
        # AFTER the counter's own byte) is what makes the last two visible at all:
        # nothing about an absent or 0-byte file is suspicious on its own, and
        # both were a one-command reset of a saturated 60-turn budget with doctor
        # reporting a healthy governor throughout. The witness can only LAG the
        # counter, never lead it, so `counter < witness` is a state the hook
        # cannot produce — while `counter > witness` is an ordinary crashed turn
        # and stays silent.
        # Reported, never repaired here: this is the only signal that a governor
        # which LOOKS healthy is silently non-enforcing for that worker.
        # degrade-never-raise: an unreadable run dir is someone else's finding,
        # not a crash here.
        if run_dir.is_dir():
            try:
                entries = sorted(run_dir.iterdir())
            except OSError:
                entries = []
            for entry in entries:
                if entry.is_symlink():
                    try:
                        target = os.readlink(entry)
                    except OSError:
                        target = "?"
                    warns.append(f"hooks: call governor state {entry} is a SYMLINK (→ {target}) — every "
                                 f"write this hook makes is supposed to land on a real file inside "
                                 f"{run_dir}, and a link aims it out of there instead: the counter is "
                                 f"appended to with `>>` and the fire markers are written with `>`, so "
                                 f"this is an append or a truncate pointed at that target (T-567). The "
                                 f"hook refuses to write through it and denies the worker; remove the "
                                 f"link and check the target's contents")
                    continue
                if entry.exists() and not entry.is_file():
                    warns.append(f"hooks: call governor state {entry} is not a regular file — the "
                                 f"turn counter at this path can never be read or appended, so "
                                 f"enforcement silently skips this worker while the fire markers stay green "
                                 f"(T-491/T-519). Remove it; the governor recreates the counter on the next "
                                 f"tool call")
            for entry in entries:
                if not entry.name.startswith(GOVERNOR_WITNESS_PREFIX) or entry.is_symlink():
                    continue
                key = run_dir / entry.name[len(GOVERNOR_WITNESS_PREFIX):]
                try:
                    accrued = entry.stat().st_size
                except OSError:
                    continue
                if accrued == 0:
                    continue
                if key.is_symlink():
                    continue          # already reported above, as the louder finding
                if not key.exists():
                    warns.append(f"hooks: call governor counter {key} is MISSING while this session's "
                                 f"witness records {accrued} accrued turns — the counter was deleted, "
                                 f"which is a worker's cheapest way to restore its own budget (T-567). "
                                 f"The hook denies that worker from here on; nothing else is needed")
                    continue
                if not key.is_file():
                    continue          # non-regular: already reported above
                try:
                    held = key.stat().st_size
                except OSError:
                    continue
                if held < accrued:
                    warns.append(f"hooks: call governor counter {key} holds {held} turns but this "
                                 f"session's witness records {accrued} accrued — it was truncated "
                                 f"(T-567). The counter only ever grows, so a shorter one is not a "
                                 f"state the hook can produce. The hook denies that worker from here on")
    return warns


def hook_roster_duplicate_warnings():
    """A basename registered more than once on the SAME event AND matcher — T-645, T-652.

    `hook_registration_warnings` above checks basename EXISTENCE only
    (`any(b in c for c in commands)`), which reads a DOUBLED roster as clean:
    two commands for the same basename on one event, one under each of two
    path spellings, both satisfy "exists somewhere". That is exactly the shape
    an upgrade produces on a machine whose spelled $PRDT_HOME (or $HOME)
    differs from its resolved one (a dotfiles-symlinked ~/.prdt, a HOME with a
    symlinked path component): install.sh's §4 `strip` used to match only the
    CURRENT run's path-prefix spelling, so an existing differently-spelled
    registration of the same hook was never replaced — only added to. T-640's
    112-entry, every-hook-fires-three-times incident, reproduced by a symlink
    instead of by a stray `--plan` flag, and the exact state that check read
    as healthy.

    T-652: the judgment unit is event PLUS matcher, not event alone. The
    manifest deliberately binds one hook to two different matchers on the
    same event (e.g. prdt-session-start-p2.sh on SessionStart's
    `startup|resume|clear` AND `compact` entries — 16 hooks x 2 matchers =
    32 SessionStart entries by design), and that shape is correct, not a
    T-640 doubled roster. So entries are grouped by (event, matcher) before
    counting; two entries sharing an event but carrying DIFFERENT matcher
    strings never collide, while two entries on the same event that both
    omit a matcher (or both carry the identical one) still do — that second
    shape is what T-640 actually produced.

    Report only, like every other check in this file — doctor never edits
    settings.json. Fixed by keying "is this ours" on basename everywhere
    (install.sh strip + verify, uninstall.sh strip + verify, this check), so a
    future run of either script collapses the duplicate on its own; this
    check exists for the machine that has NOT been re-run yet."""
    hooks_dir = prdt_home() / "hooks"
    if not hooks_dir.is_dir():
        return Skipped(f"no install mirror at {hooks_dir} — nothing to compare settings.json against")
    mirrored = sorted(p.name for p in hooks_dir.glob("prdt-*.sh"))
    if not mirrored:
        return Skipped(f"{hooks_dir} holds no prdt-*.sh — no hook roster to check registration for")

    settings_path = claude_settings_path()
    settings = read_json(settings_path)
    if not isinstance(settings, dict):
        return []  # hook_registration_warnings already reports the missing/invalid file
    hooks = settings.get("hooks")
    if not isinstance(hooks, dict):
        return []

    warns = []
    for event, entries in hooks.items():
        if not isinstance(entries, list):
            continue
        # Grouped by matcher first — an entry with no "matcher" key groups
        # with other matcher-less entries on this event (that pairing IS a
        # collision, per PreToolUse's matcher-less governor vs T-640), while
        # two entries carrying DIFFERENT matcher strings never share a group.
        per_matcher: dict = {}
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            matcher = entry.get("matcher")
            if not isinstance(matcher, str):
                matcher = None
            per_basename = per_matcher.setdefault(matcher, {})
            for h in entry.get("hooks") or []:
                cmd = h.get("command") if isinstance(h, dict) else None
                if not isinstance(cmd, str):
                    continue
                bare = cmd.strip('"')
                name = bare.rsplit("/", 1)[-1]
                if name not in mirrored:
                    continue  # not ours — someone else's hook, or a basename
                                # stale from a version this roster no longer carries
                                # (hook_registration_warnings' business, not this one)
                per_basename.setdefault(name, []).append(bare)
        for matcher in sorted(per_matcher, key=lambda m: (m is None, m or "")):
            per_basename = per_matcher[matcher]
            where = event if matcher is None else f"{event} (matcher {matcher!r})"
            for name in sorted(per_basename):
                cmds = per_basename[name]
                if len(cmds) <= 1:
                    continue
                uniq = sorted(set(cmds))
                warns.append(f"hooks: {name} is registered {len(cmds)} times on {where} in {settings_path} "
                             f"({'; '.join(uniq)}) — the roster is doubled (T-640's incident shape); "
                             f"re-run install.sh (or uninstall.sh) to collapse it — both now strip by "
                             f"basename, not by path spelling")
    return warns


def hook_dangling_command_warnings():
    """Hook registrations whose command names an absolute path that does not
    exist — reported, never repaired (T-640).

    OBSERVED BY RUNNING (PO, 2026-09-16): a scratch-home installer run registered
    the whole prdt roster under /private/tmp/… into the real settings.json; when
    the scratch dirs were deleted, every one of those entries ran a file that
    was not there, once per event, on every session. `hook_registration_warnings`
    compares BASENAMES against the mirror, so it saw nothing: the basename was
    mirrored, only the path was dead. This check is independent of the mirror
    (no install on this machine still leaves settings.json worth reading) and
    judges only what it can know without running anything: the first token of
    the command, when it is an absolute path. A PATH lookup (`jq …`), an inline
    shell, or a command shlex cannot tokenize is not judged here — the
    statusline check owns the parse-error vocabulary, and a guess would be a
    false accusation."""
    settings_path = claude_settings_path()
    settings = read_json(settings_path)
    if not isinstance(settings, dict):
        return Skipped(f"{settings_path} missing or invalid JSON — no hook registrations to read")
    hooks = settings.get("hooks")
    if not isinstance(hooks, dict):
        return []
    warns = []
    for event, entries in hooks.items():
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            for h in entry.get("hooks") or []:
                cmd = h.get("command") if isinstance(h, dict) else None
                if not isinstance(cmd, str) or not cmd.strip():
                    continue
                try:
                    tok = shlex.split(cmd)
                except ValueError:
                    continue
                exe = tok[0] if tok else ""
                if not exe.startswith("/") or os.path.exists(exe):
                    continue
                warns.append(f"hooks: {settings_path} registers {exe} on {event} but that file does not exist — "
                             f"the harness runs it anyway (command-not-found, once per {event}); if it is a prdt hook "
                             f"under a deleted scratch PRDT_HOME, remove that entry by hand — doctor reports, it does "
                             f"not edit settings.json")
    return warns


_cli_part("settings")  # T-1585: statusline registration (T-500) · register (T-586) · settings (T-750) → prdt_cmd/settings.py


_cli_part("tickets")  # T-1585: tickets new|options|carry|fmt · ticket ids → prdt_cmd/tickets.py


_cli_part("place_gate")  # T-1585: fixed-place decision gates (T-1497) → prdt_cmd/place_gate.py


_cli_part("deploy_target")  # T-1585: deploy target (T-1562) · deploy config (T-1581) · tickets check-place → prdt_cmd/deploy_target.py


_cli_part("effect_check")  # T-1585: effect check (T-1440) → prdt_cmd/effect_check.py
_cli_part("cases")  # T-1517: case ledger · run list · runner · record → prdt_cmd/cases.py


_cli_part("viewer")  # T-1585: viewer (T-746) · state writes (T-842) → prdt_cmd/viewer.py


_cli_part("tickets_cmd")  # T-1585: tickets dispatcher → prdt_cmd/tickets_cmd.py


_cli_part("po_launch")  # T-1585: po launch helpers (T-1616) → prdt_cmd/po_launch.py


_cli_part("decisions")  # T-1585: decisions find (T-1257) → prdt_cmd/decisions.py



_cli_part("tickets_prior")  # T-1585: tickets prior (T-1471) → prdt_cmd/tickets_prior.py



_cli_part("po")  # T-1585: po → prdt_cmd/po.py


_cli_part("update")  # T-1585: update (T-749b/T-1617) → prdt_cmd/update.py


_cli_part("update_check")  # T-1585: update check state (T-1614) → prdt_cmd/update_check.py


_cli_part("release_checks")  # T-1585: release-notes gap · README staleness (T-589) → prdt_cmd/release_checks.py


_cli_part("update_check_run")  # T-1585: _update-check · update_notice (T-1614) → prdt_cmd/update_check_run.py


_cli_part("meta_backup")  # T-1585: meta backup tick (T-504) · history → prdt_cmd/meta_backup.py


_cli_part("usage")  # T-1585: usage (T-544) · estimate (T-545) → prdt_cmd/usage.py


_cli_part("meta")  # T-1585: meta (T-367) · split|relocate|bootstrap → prdt_cmd/meta.py


_cli_part("doctor_mirror")  # T-1585: doctor mirror drift checks → prdt_cmd/doctor_mirror.py


_cli_part("agent_stubs")  # T-1585: agent stub checks (T-578) → prdt_cmd/agent_stubs.py


_cli_part("test_setup")  # T-1585: test setup rebuild shape (T-537) → prdt_cmd/test_setup.py


_cli_part("artifacts")  # T-1585: artifacts (T-512/T-661) → prdt_cmd/artifacts.py


_cli_part("features")  # T-1585: feature seam (T-548) · vocabulary (T-674) → prdt_cmd/features.py


_cli_part("ticket_checks")  # T-1585: ticket record checks → prdt_cmd/ticket_checks.py


_cli_part("prd_layout")  # T-1585: PRD layout (T-657) · release lines (T-960) → prdt_cmd/prd_layout.py


_cli_part("doctor_verdict")  # T-1585: check roster · verdict line (T-560) → prdt_cmd/doctor_verdict.py


_cli_part("edge_checks")  # T-1585: edge value checks (T-674 2a) → prdt_cmd/edge_checks.py


_cli_part("prd_form")  # T-1585: prd form · prd_item edge (T-674 2b) → prdt_cmd/prd_form.py


_cli_part("close_drift")  # T-1585: W7 close drift (T-674 2d) → prdt_cmd/close_drift.py


_cli_part("edges_table")  # T-1585: edges table · C1/C2 (T-674 2c) → prdt_cmd/edges_table.py


_cli_part("discipline_delivery")  # T-1585: discipline delivery (T-577) → prdt_cmd/discipline_delivery.py


_cli_part("moment")  # T-1585: moment (T-1552) → prdt_cmd/moment.py


_cli_part("canon_seen")  # T-1802: canon-last-seen record · override re-review notice → prdt_cmd/canon_seen.py


_cli_part("discipline_caps")  # T-1585: discipline caps (T-577/T-701) → prdt_cmd/discipline_caps.py


_cli_part("track")  # T-1585: track open|review|merge (T-775) · test selection (T-1268/T-1584) → prdt_cmd/track.py



_cli_part("resource_markers")  # T-1585: resource ownership markers (T-591/T-680) → prdt_cmd/resource_markers.py


_cli_part("schedule")  # T-1585: dispatch ls|caps|wait|ctx (T-695) · lanes · schedule (T-772) · schedule record (T-773) → prdt_cmd/schedule.py


_cli_part("deploy")  # T-1585: deploy record (T-1250) · deploy merge|push (T-1563) · deploy promote (T-1581) → prdt_cmd/deploy.py


_cli_part("schedule_report")  # T-1585: schedule record|report commands (T-773) → prdt_cmd/schedule_report.py


_cli_part("resource")  # T-1585: resource (T-591/T-680) · resident resources (T-592) · iPhone line (T-1620) → prdt_cmd/resource.py


_cli_part("design_tokens")  # T-1585: design-token name check (T-689) → prdt_cmd/design_tokens.py


_cli_part("shipped_version")  # T-1585: shipped version folder (T-1566) → prdt_cmd/shipped_version.py


_cli_part("doctor")  # T-1585: doctor → prdt_cmd/doctor.py


_cli_part("layout")  # T-1585: layout migrate|check (T-1103) · migrate (§12.5) · CLAUDE.md cleanup (T-396) → prdt_cmd/layout.py


_cli_part("preflight")  # T-1585: preflight (T-525) → prdt_cmd/preflight.py


_cli_part("env")  # T-1585: env check (T-677 S1) → prdt_cmd/env.py


_cli_part("wordlist")  # T-1585: wordlist (T-977) · rule-draft slots (T-1493) → prdt_cmd/wordlist.py


_cli_part("env_store")  # T-1585: machine env store (T-1109) · env set|unset|ls|run → prdt_cmd/env_store.py


_cli_part("test_cloud")  # T-1585: test cloud (T-1126) · test → prdt_cmd/test_cloud.py


def main():
    # T-1584: before parsing — a usage error or `-h` still ran this command's parser block
    _trace_cmd(next((a for a in sys.argv[1:] if not a.startswith("-")), ""))
    ap = argparse.ArgumentParser(prog="prdt", description=__doc__)
    ap.add_argument("--version", dest="show_version", action="store_true",
                    help="print the installed prdt version and exit")
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("init", help="interactive 2-item project init (slug · version); stage defaults to define")
    p.add_argument("--slug")
    p.add_argument("--version", default="v0.1",
                    help="v0.1 (validate an idea, default) or v1 (ship-ready); any vN[.N] id accepted")
    p.add_argument("--yes", action="store_true", help="accept defaults, no prompts")
    p.add_argument("--json", action="store_true", help="machine mode (GUI shares this module)")
    p.set_defaults(fn=cmd_init)
    p = sub.add_parser("doctor", help="non-blocking lint: state · tickets · wiki (both stores) · overrides · discipline caps")
    p.set_defaults(fn=cmd_doctor)
    p = sub.add_parser("attest", help="record a HUMAN's reading of something prdt refuses to inspect itself: "
                                      "`attest prepush` pins what a person found in a foreign pre-push hook to "
                                      "that hook's sha256 (.prdt/config.json git.prepush_reading); doctor honours "
                                      "it only while the hook's bytes match (T-581)")
    p.add_argument("subject", choices=("prepush",))
    p.add_argument("--blocks-main", required=True, choices=("yes", "no"),
                   help="does the hook stop `git push` to refs/heads/main?")
    p.add_argument("--hotfix-escape", required=True, choices=("yes", "no"),
                   help="does ALLOW_MAIN_PUSH=1 let a hotfix push through it?")
    p.add_argument("--reason", required=True,
                   help="what was read and found — required; a record without one buys no silence")
    p.add_argument("--product", help="the product whose code repo holds the hook (default: the first product)")
    p.set_defaults(fn=cmd_attest)
    p = sub.add_parser("wiki", help="search (both stores; machine hits prefixed `machine:`) | "
                                    "refs <change_meta JSON> (wiki_refs candidates) | reindex | lint | "
                                    "promote <page>[/<chunk>] [--section H] [--as NAME] --yes (project → machine move)")
    p.add_argument("action", choices=["search", "refs", "reindex", "lint", "promote"])
    p.add_argument("query", nargs="*")
    p.add_argument("--section", help="promote: move only the section with this heading text")
    p.add_argument("--as", dest="as_name", help="promote: machine page name (default: same as the project page)")
    p.add_argument("--yes", action="store_true",
                   help="promote: the user's confirm for this one move (without it nothing is written)")
    p.set_defaults(fn=cmd_wiki)
    p = sub.add_parser("inbox", help="one-line recommendations between projects on this machine (T-479): "
                                     "list (default: open lines addressed to THIS project) · "
                                     "send <project-slug> <text> · adopt <id> · decline <id>")
    p.add_argument("action", nargs="?", choices=["list", "send", "adopt", "decline"])
    p.add_argument("rest", nargs="*")
    p.set_defaults(fn=cmd_inbox)
    p = sub.add_parser("feedback", help="persona-behaviour complaints counted across projects on this machine "
                                        "(T-534): record <persona> <pattern> --ticket T-NNN --quote '<verbatim>' "
                                        "[--new-pattern] · list [<persona>]")
    p.add_argument("action", nargs="?", choices=["list", "record"])
    p.add_argument("rest", nargs="*")
    p.add_argument("--ticket", help="record: the ticket in THIS project whose body holds the user's words")
    p.add_argument("--quote", help="record: the user's words, verbatim as that ticket holds them")
    p.add_argument("--turn", default=None,
                   help="record: the faulted turn's request sentence, for the case draft (default: the first line "
                        "under the ticket's ## Request; none → no draft)")
    p.add_argument("--new-pattern", action="store_true",
                   help="record: this persona's complaint is a different behaviour from its existing patterns")
    p.set_defaults(fn=cmd_feedback)
    p = sub.add_parser("moment", help="mark <moment> --session <sid>: a hook records a moment's first arrival "
                                      "in this session ($PRDT_HOME/run/moments/<sid>/<moment>, T-1552); "
                                      "an existing mark is kept")
    p.add_argument("action", choices=["mark"])
    p.add_argument("name")
    p.add_argument("--session", required=True)
    p.add_argument("--claim", action="store_true",
                   help="create the mark O_EXCL: exit 0 only when THIS call made it, "
                        "3 when it already existed (a lost claim, not an error)")
    p.set_defaults(fn=cmd_moment)
    p = sub.add_parser("canon-seen", help="which installed canon the override lines were last reviewed against "
                                          "($PRDT_HOME/run/canon-seen/, T-1802): check: override lines that "
                                          "share key terms with a clause changed since then · reviewed: record the "
                                          "installed canon (or --rev) as reviewed — the notice stops")
    p.add_argument("action", choices=["check", "reviewed"])
    p.add_argument("--session-start", action="store_true", dest="session_start",
                   help="check: for the PO session-start hook — at most once per canon change, never fails")
    p.add_argument("--rev", help="reviewed: record this git revision's canon instead of the installed one")
    p.add_argument("--repo", help="reviewed --rev: a path inside the git repo holding packages/core (default: cwd)")
    p.set_defaults(fn=cmd_canon_seen)
    p = sub.add_parser("index", help="rebuild — drop + re-derive `.prdt/index.db` in full "
                                     "(tickets · wiki · edges, T-674); `edges` is derived, "
                                     "never hand-maintained")
    p.add_argument("action", choices=["rebuild"])
    p.set_defaults(fn=cmd_index)
    p = sub.add_parser("_shared-state-guard",
                        help=argparse.SUPPRESS)  # install.sh's own seam (T-601), not a user command
    p.add_argument("label", choices=sorted(SHARED_DERIVED_STATE_WRITERS))
    p.set_defaults(fn=cmd_shared_state_guard)
    p = sub.add_parser("_override-defaults",
                        help=argparse.SUPPRESS)  # T-1736: install.sh's and the GUI bootstrap's seam, not a user command
    p.add_argument("src")
    p.set_defaults(fn=cmd_override_defaults)
    p = sub.add_parser("_hooks-conf-key",
                        help=argparse.SUPPRESS)  # T-1774 A: install.sh's seam, makes the keychain hooks.conf signing key when absent
    p.set_defaults(fn=cmd_hooks_conf_key)
    p = sub.add_parser("_update-check",
                        help=argparse.SUPPRESS)  # T-1614: the detached once-a-day update check, not a user command
    p.set_defaults(fn=cmd_update_check)
    p = sub.add_parser("viewer", help="regenerate this project's static viewer and print a link per TARGET "
                                      "(ticket id or document path) that opens it at that item — an .html/image "
                                      "the viewer only summarizes links to the file itself; never opens anything "
                                      "itself (T-794) — a main-session-only hook opens it for the PO's own run, "
                                      "never for a worker's, unless --no-open (`~/.prdt/auto-open` = off still "
                                      "wins too) (T-746)")
    p.add_argument("targets", nargs="*", metavar="TARGET")
    p.add_argument("--no-open", action="store_true",
                   help="the PO's own run: suppress the main-session hook's open too (T-794); a worker's run "
                        "never opens regardless")
    p.add_argument("--ensure", action="store_true",
                   help="T-983: install the generator's dependencies if missing and build viewer.html if absent; "
                        "silent when ready, one failure line otherwise (the PO session-start hook and `prdt update` run it)")
    p.add_argument("--refresh", action="store_true", help="with --ensure: regenerate viewer.html even when it exists")
    p.add_argument("--release", metavar="VERSION",
                   help="T-1303: also link the release-notes view at VERSION's section of code/docs/RELEASES.md "
                        "(working tree, an uncommitted draft included); same as the target code/docs/RELEASES.md#VERSION")
    p.set_defaults(fn=cmd_viewer)
    p = sub.add_parser("tickets", allow_abbrev=False, help="list tickets (--version --feature --status --assignee --ready --backlog) "
                                       "· --link T-NNN … prints paste-ready file:// links "
                                       "· new --type <design|impl|qa|ops|decision> --slug <slug> "
                                       "[--assignee --feature --prd-item --deps] scaffolds a frame ticket (T-685) "
                                       "· fmt <id…> [--check|--dry-run] normalizes/checks H2 headings against "
                                       "the frame (contracts/tickets.md annex) — binds tickets created on/after "
                                       f"{TICKET_FRAME_LANDING_DATE} only, an older ticket is skipped untouched "
                                       "· options <id…> [--decision T-NNN]: a decision ticket gets the `## options` table frame; "
                                       "a work ticket gets a decision ticket opened (or the --decision one) in its deps + `## options` (T-1653) "
                                       "· prior <id> lists the other tickets that touched the same file, hook or "
                                       "feature that ticket names (T-1471) "
                                       "· check-place --place <place> --version <v> [--json]: does that version hold a closed "
                                       "`type: decision` ticket for the fixed place (T-1497; the build-entry and deploy gates read it) "
                                       "· effect-check --gate: the close refusal's judge (T-1440; hook entry) "
                                       "· carry T-NNN --when <intake|gate-met|ship-entry> [--ground <kind>] [--note <text>]: "
                                       "move an open ticket to the next version folder + `carried:` entry + `## log` line, "
                                       "out of its lane record's `bundles:` (T-1547) · --carried lists the carried-over ones "
                                       "· answer T-NNN [<pick>…] --quote \"<reply verbatim>\": a `type: decision` ticket gets "
                                       "`answer` · `answered` (today) · `answer_quote` and the quote line in `## outcome` (T-1831)")
    p.add_argument("action", nargs="?", choices=("new", "fmt", "prior", "options", "check-place", "effect-check", "carry",
                                                 "answer"),
                   help="omit for the plain listing")
    p.add_argument("ids", nargs="*", metavar="ID", help="fmt: one or more ticket ids · prior · carry: one ticket id "
                                                        "· answer: the decision id, then the picked option ids")
    p.add_argument("--hook", action="store_true",
                   help="prior: read a PostToolUse payload on stdin — the entry prdt-prior-tickets.sh calls")
    p.add_argument("--gate", action="store_true",
                   help="effect-check: judge one close write (stdin JSON {root, path, content, worker}) → JSON "
                        "{deny, notice}; the entry prdt-worktree-guard.sh calls (T-1440)")
    p.add_argument("--override-pre", action="store_true",
                   help="effect-check: record a machine override write before it runs (stdin JSON; T-1527 hook entry)")
    p.add_argument("--override-post", action="store_true",
                   help="effect-check: confirm a Bash call's machine override change after it ran (T-1527 hook entry)")
    p.add_argument("--version", help="list: filter · new: place the ticket in this version's folder "
                                     "([<product>/]vX.Y, created if absent; T-1084)")
    p.add_argument("--feature", help="list: filter · new: this ticket's `feature`")
    p.add_argument("--status", choices=TICKET_STATUS)
    p.add_argument("--assignee", choices=ASSIGNEES,
                   help="list: filter by assignee (legacy `pdt-` frontmatter normalizes on index, so one value "
                        "matches both spellings) · new: this ticket's `assignee` (default `po`; `decision` "
                        "always forces `user`)")
    p.add_argument("--waiting", action="store_true",
                   help="list: open tickets that wait on the user — decision, `assignee: user`, and a design|impl|qa "
                        "ticket whose `## options` holds a filled row with no user quote under `### 확인` (T-1491)")
    p.add_argument("--options", action="store_true",
                   help="new: a work ticket also opens a decision ticket for its ask, named in its deps + `## options` "
                        "(decision always has the table) (T-1653)")
    p.add_argument("--decision", metavar="ID",
                   help="options · new --options: link this open `type: decision` ticket instead of opening one (T-1653)")
    p.add_argument("--ready", action="store_true"); p.add_argument("--backlog", action="store_true",
                   help="list: backlog only · new: place the ticket in backlog/ (T-1084)")
    p.add_argument("--link", nargs="+", metavar="ID",
                   help="resolve ticket ids to `[T-NNN](file://…)` links that open the viewer with that ticket "
                        "selected (T-746); never opens itself (T-794) — a main-session-only hook opens it for "
                        "the PO's own run, never for a worker's, unless --no-open")
    p.add_argument("--no-open", action="store_true",
                   help="--link: the PO's own run: suppress the main-session hook's open too (T-794); a "
                        "worker's run never opens regardless")
    p.add_argument("--type", choices=TICKET_TYPES, help="new: the ticket's `type` (required)")
    p.add_argument("--slug", help="new: the ticket's `slug`, kebab-case (required)")
    p.add_argument("--title", help="new: optional human title (`title:`), free text in the project's user_lang (T-1276)")
    p.add_argument("--prd-item", dest="prd_item", help="new: `prd_item` value ([<product>/]v<N>.<m>#<key>)")
    p.add_argument("--place", choices=TICKET_PLACES,
                   help="new (`--type decision`): the fixed place the decision answers — `place:` frontmatter (T-1497) "
                        "· check-place: the place to look for")
    p.add_argument("--product", "--line", dest="line", metavar="PRODUCT",
                   help="new: an added product (.prdt/config.json `products`) — the ticket "
                        "lands in that product's tickets/<its version>/; default the first product")
    p.add_argument("--deps", nargs="+", metavar="ID", help="new: `deps` ticket ids")
    p.add_argument("--lane", metavar="LANE",
                   help="new: the lane record (id, `lane:` name, or 자투리) whose `deps` the new ticket joins; "
                        "required for a work ticket in a version with a gate lane (T-1734)")
    p.add_argument("--check", action="store_true",
                   help="fmt: report violations and exit non-zero instead of writing")
    p.add_argument("--target", help="check-place --place deploy: the commit to send; passes when a closed deploy decision's `target:` has the same tree (T-1562)")
    p.add_argument("--json", action="store_true", help="check-place: the result as one JSON object (T-1497)")
    p.add_argument("--when", choices=CARRY_WHEN,
                   help="carry: the moment — intake (Build fork A) · gate-met · ship-entry (T-1547)")
    p.add_argument("--ground", choices=CARRY_GROUNDS,
                   help="carry: the ground kind (gate-met · ship-entry take it; intake is `none`)")
    p.add_argument("--note", help="carry: the ground's own words (user quote · commit), onto the `## log` line")
    p.add_argument("--quote", help="answer: the user's reply verbatim → `answer_quote` + the `## outcome` quote line (T-1831)")
    p.add_argument("--date", help="answer: YYYY-MM-DD the user replied (backfill); default today")
    p.add_argument("--carried", action="store_true",
                   help="list: tickets with a `carried:` entry (carried over from an earlier version; T-1547)")
    p.add_argument("--dry-run", action="store_true", help="fmt: print the diff, write nothing · new: print the would-be path and "
                                                       "frontmatter, write nothing (T-1084) · carry: print the planned writes, write nothing")
    p.set_defaults(fn=cmd_tickets)
    p = sub.add_parser("decisions", help="find <words…> [--feature F] [--module [KIND]] (T-1257): the recorded decisions "
                                         "(decision tickets · wiki decision pages · user-quoted log.md lines) that match, "
                                         "one line each — run before asking the user anything")
    p.add_argument("action", choices=("find",))
    p.add_argument("words", nargs="*", metavar="WORD")
    p.add_argument("--feature", default=None, help="find: only tickets of this `feature`")
    p.add_argument("--module", nargs="?", const="", default=None, metavar="KIND",
                   help="find: KIND's principle and the items that followed it; bare = the kinds recorded")
    p.add_argument("--json", action="store_true", help="find: every matching record as JSON "
                                                      "(id · kind · status · date · reversed_by · answered) (T-1285)")
    p.set_defaults(fn=cmd_decisions)
    p = sub.add_parser("artifacts", help="sync (write the ONE docs/artifacts/manifest.json from disk) "
                                         "| check (report artifacts the bucket rule cannot place, and a "
                                         "manifest.json inside a bucket; exit 1 on findings) "
                                         "| migrate (move every per-bucket manifest.json into the root one, "
                                         "losslessly — run once per project; --dry-run prints the plan; T-661) "
                                         "| set <path> --ticket T-NNN (hand-fill the E6 edge `sync` cannot "
                                         "derive; refuses an unregistered path or a ticket id that does not "
                                         "exist; T-674) "
                                         "| hook (PostToolUse entry prdt-artifact-sync.sh: syncs the product whose "
                                         "artifacts/ a Write · Edit · Bash call touched; T-1779)")
    p.add_argument("action", choices=("sync", "check", "migrate", "set", "hook"))
    p.add_argument("path", nargs="?", help="set: manifest-relative path, e.g. v1.10/linkage-design.md "
                                           "or docs/artifacts/v1.10/linkage-design.md")
    p.add_argument("--dry-run", action="store_true", help="migrate: print what would move, write nothing")
    p.add_argument("--ticket", help="set: the T-NNN this artifact belongs to")
    p.set_defaults(fn=cmd_artifacts)
    p = sub.add_parser("features", help="the closed `feature:` vocabulary (.prdt/config.json features.vocab, T-674): "
                                        "vocab (list) · vocab --seed (one-time: every ticket value → kind: tag, "
                                        "features.non_features → kind: area, no judgment) · migrate --dry-run | "
                                        "--apply (alias → key rewrite of the frontmatter `feature:` line only, then reindex)")
    p.add_argument("action", choices=("vocab", "migrate"))
    p.add_argument("--seed", action="store_true", help="vocab: write the block from the ticket histogram (refused when present)")
    p.add_argument("--dry-run", action="store_true", help="migrate: print file · old → new, write nothing")
    p.add_argument("--apply", action="store_true", help="migrate: rewrite the `feature:` line of each affected ticket and reindex")
    p.set_defaults(fn=cmd_features)
    p = sub.add_parser("history", help="per-version ticket aggregates + retro pointer")
    p.set_defaults(fn=cmd_history)
    p = sub.add_parser("usage", help="machine-wide cost sum across this machine's prdt projects' "
                                     "turns.jsonl (T-544): --since/--until (ISO-8601 or Nm/Nh/Nd, "
                                     "default: all recorded history) --root <dir> (default: parent "
                                     "of the current project) --json")
    p.add_argument("--since")
    p.add_argument("--until")
    p.add_argument("--root")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_usage)
    p = sub.add_parser("estimate", help="dispatch-size outlier SIGNAL for a (persona, model) shape, from this "
                                        "machine's turns.jsonl (T-545) — never a gate: --persona <po|developer|"
                                        "designer|qa> --model <model-id> [--playbook <name>, accepted but not "
                                        "usable — not recorded] [--root <dir>] [--json]")
    p.add_argument("--persona", required=True, choices=("po", "developer", "designer", "qa"))
    p.add_argument("--model", required=True)
    p.add_argument("--playbook")
    p.add_argument("--root")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_estimate)
    p = sub.add_parser("meta", help="meta git: log · remote [add <name> <url>] · push · bootstrap · split · relocate — core API 브리지 호출")
    p.add_argument("action", choices=("log", "remote", "push", "bootstrap", "split", "relocate"))
    p.add_argument("rest", nargs="*", help="remote: [add <name> <url>] · push: [name] · bootstrap: <url> [name]")
    p.add_argument("--project-root", help="bootstrap: projectRoot(메타 루트) 명시 (T-378 재앵커 override)")
    p.add_argument("--limit", type=int, default=20, help="log: max commits (default 20)")
    p.add_argument("--yes", action="store_true", help="split: 확인 프롬프트 생략 (T-366)")
    p.set_defaults(fn=cmd_meta)
    p = sub.add_parser("layout", help="docs 폴더 구조: migrate: 예전 구조에서 새 구조로 옮길 목록을 보여요 (아무것도 쓰지 않아요) · "
                                      "migrate --apply: 옮겨요 (git mv, meta 커밋 1개, 실패하면 되돌려요) · "
                                      "check: 예전 / 새 / 일부만 새 구조 중 어느 쪽인지 알려요")
    p.add_argument("action", choices=("migrate", "check"))
    p.add_argument("--apply", action="store_true", help="migrate: 목록을 확인한 뒤 실제로 옮겨요 (이 옵션이 없으면 아무것도 쓰지 않아요)")
    p.add_argument("--json", action="store_true", help="check: machine mode")
    p.add_argument("--session-start", action="store_true", dest="session_start",
                   help="check: PO 세션 시작 hook 용 — 파일 시스템만 보고(git 없음) 제안 블록을 출력해요 (할 말이 없으면 빈 출력)")
    p.add_argument("--undo", action="store_true", help="migrate: 옮기다 멈춘 문서(커밋하지 않은 이동)를 예전 구조로 되돌려요")
    p.set_defaults(fn=cmd_layout)
    # T-319: `po` 서브커맨드 제거 — bare `prdt`가 유일한 PO 진입(init-if-needed→PO).
    p = sub.add_parser("update", help="prdt 업데이트: repo pull --ff-only + 재설치 (구 productune update 계승)")
    p.set_defaults(fn=cmd_update)
    p = sub.add_parser("menus", help="regenerate playbook _index.md menus from frontmatter")
    p.set_defaults(fn=cmd_menus)
    p = sub.add_parser("migrate", help="opt-in migration from full/lite (§12.5): state·tickets·wiki · 루트 CLAUDE.md 이관(T-396)")
    p.add_argument("path", nargs="?", help="project root (default: cwd)")
    p.add_argument("--dry-run", action="store_true", help="report the plan, write nothing")
    p.add_argument("--force", action="store_true", help="overwrite existing .prdt state")
    p.add_argument("--yes", action="store_true", help="확인 프롬프트 없이 CLAUDE.md 이동 실행 (비대화형)")
    p.add_argument("--archive", action="store_true", help="CLAUDE.md를 wiki 대신 docs/archive로 이관 (죽은 내용)")
    p.set_defaults(fn=cmd_migrate)
    p = sub.add_parser("register", help="the PO's conversational register (~/.prdt/register: audience · form · "
                                        "structure · visual · address): show | set <key> <value> | unset <key> | --list (the domain, "
                                        "from the resolver hook — the one authority on legal values); set refuses an "
                                        "empty/whitespace value — use unset <key> to remove a key")
    p.add_argument("action", nargs="?", choices=("show", "set", "unset"))
    p.add_argument("rest", nargs="*", help="set: <key> <value> · unset: <key>")
    p.add_argument("--list", action="store_true", help="print keys · domain · default · body presence")
    p.add_argument("--json", action="store_true", help="machine mode (show / --list)")
    p.set_defaults(fn=cmd_register)
    p = sub.add_parser("settings", help="every machine setting in one place (T-750): list (no action) · "
                                        "set <key> <value> · unset <key> — keys register.audience · register.form · "
                                        "register.structure · register.visual · register.address · viewer.auto-open · plan.tier · "
                                        "dispatch.<cap key> (T-896); "
                                        "lines from prdt-messages.json, language PRDT_LANG=ko|en (default ko)")
    # No `choices=` here (unlike the subparsers around it): an out-of-domain
    # action must fall through to cmd_settings's own catalog-driven refusal
    # (settings.error.usage, selected language) rather than argparse's own
    # English "invalid choice" — same reason `-h`/`--help` on this subcommand
    # is intercepted before parse_args() below (T-750 QA grill).
    p.add_argument("action", nargs="?")
    p.add_argument("rest", nargs="*", help="set: <key> <value> · unset: <key>")
    p.add_argument("--json", action="store_true", help="machine mode (list)")
    p.add_argument("--project", action="store_true", help="set/unset hook.<key> in this project's "
                                                          ".prdt/overrides/hooks.conf (T-1439)")
    p.set_defaults(fn=cmd_settings)
    p = sub.add_parser("dispatch", help="in-flight dispatch markers, every project (T-695): "
                                        "ls [--json] [--all] — each marker with the state the dispatch gate "
                                        "gives it (live · phantom · stale · stopped); caps — every gate axis "
                                        "with value · cap · source · remedy (T-893); wait [--suite] — block until "
                                        "every cap over now clears (--suite: a full-suite slot, T-1812), exit 0 naming them (T-1272); ctx <T-NNN> — the "
                                        "filled `[ctx]` line for that ticket (T-1599); read-only")
    p.add_argument("action", choices=("ls", "caps", "wait", "ctx"))
    p.add_argument("ticket", nargs="?", help="ctx (T-1599): the ticket id whose filled `[ctx]` line to print")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    p.add_argument("--all", action="store_true", help="include stopped markers")
    p.add_argument("--timeout", type=float, default=None,
                   help="wait: give up after this many seconds, exit 2 (default: no limit)")
    p.add_argument("--interval", type=float, default=30.0, help="wait: seconds between measurements (default 30)")
    p.add_argument("--persona", choices=("po", "designer", "developer", "qa"), default=None,
                   help="wait: only the axes that apply to this persona's dispatch (default: all)")
    p.add_argument("--suite", action="store_true",
                   help="wait (T-1812): wait for a full-test-suite slot instead of the dispatch axes")
    p.set_defaults(fn=cmd_dispatch)
    p = sub.add_parser("lanes", help="the user's stop as a recorded state (T-1272): pause [<lane>…] · resume "
                                     "[<lane>…] — no lane named = every lane; prdt-lane-check.sh reads it, "
                                     "`prdt schedule` lists what is paused")
    p.add_argument("action", choices=("pause", "resume"))
    p.add_argument("lanes", nargs="*", help="lane names (`L1` or the whole name); none = every lane")
    p.set_defaults(fn=cmd_lanes)
    p = sub.add_parser("schedule", help="next dispatch order by critical path (T-772): open tickets of the "
                                        "current version ranked by slack (critical path first), then "
                                        "blocked-count, PRD H4 order, id — edges from `deps` only, every "
                                        "ticket weighs 1; reads md, writes nothing; a dependency cycle is "
                                        "named and exits 1")
    p.add_argument("action", nargs="?", choices=("report", "record", "hold"),
                   help="report (T-773): rewrite docs/artifacts/<version>/schedule-observation.md's generated "
                        "section from .prdt/schedule.jsonl · record: internal, the dispatch gate's call "
                        "(PreToolUse event on stdin) · hold (T-1596): <T-NNN>… --on <file> --behind <T-track> "
                        "records tickets held on a code file behind an open track; prints its tidy-first line")
    p.add_argument("tickets", nargs="*", metavar="T-NNN", help="hold: the held ticket(s)")
    p.add_argument("--on", metavar="FILE", help="hold: the code file (path in the code repo) the tickets wait on")
    p.add_argument("--behind", metavar="T-NNN", help="hold: the open track's ticket the hold waits for")
    p.add_argument("--version", help="report: the version bucket (default: po-state.json version)")
    p.add_argument("--json", action="store_true", help="the same rows, machine-readable")
    p.add_argument("--product", "--line", dest="line", metavar="PRODUCT",
                   help="one product (.prdt/config.json `products`, or the project slug for "
                        "the first product); default every product, first one first — `--json` the first product")
    p.set_defaults(fn=cmd_schedule)
    p = sub.add_parser("track", help="parallel track worktree (T-775): open <T-NNN> [--base dev|main] · "
                                     "review <T-NNN> · merge <T-NNN> [--base dev|main] [--test CMD] · "
                                     "drop <T-NNN> [--force] — the worktree is <project>/tracks/<T-NNN> on "
                                     "branch track/<T-NNN> of the code repo; merge merges the base in, runs "
                                     "the tests on the merged tree and fast-forwards the base; drop discards "
                                     "the worktree and branch instead; neither pushes")
    p.add_argument("action", choices=("open", "review", "merge", "drop"), help="open · review · merge · drop")
    p.add_argument("ticket", help="T-NNN")
    p.add_argument("--base", choices=TRACK_BASES, action="append",
                   help="open: the branch to cut from (default dev) · "
                        "merge: the branch to merge to (default dev; merging "
                        "to main takes this explicit PO flag every time — "
                        "never read from git config, worker-writable; a track "
                        "opened with --base main refuses a merge without --base)")
    p.add_argument("--test", help="merge: the test command (default: .prdt/config.json track.test, "
                                  "else the package.json test script)")
    p.add_argument("--full", action="store_true",
                   help="merge: run the whole suite instead of the relevant tests (the default whole run is a merge "
                        "that closes a lane)")
    p.add_argument("--setup-done", action="store_true",
                   help="merge: after a merge whose setup step failed, say the setup command was rerun in the "
                        "worktree (without it the next merge refuses and names the command)")
    p.add_argument("--force", action="store_true",
                   help="drop: also discard a branch with uncommitted changes or commits not on dev or main")
    p.set_defaults(fn=cmd_track)
    p = sub.add_parser("test", help="test cloud <T-NNN> [--sha SHA] [--checkout DIR] [--files F …] (T-1126): "
                                    "run the core suite of a track commit in Claude Code cloud sessions (--shards, "
                                    "in parallel), the mac-only files here at the same time, and print one merged "
                                    "JSON verdict; each shard's result comes back on ci/<T-NNN>/<session> "
                                    "(contracts §Git carve-out (2)) "
                                    "and is deleted once read · cloud --reenable clears a carve-out-off record "
                                    "(the user's explicit instruction only)")
    p.add_argument("action", choices=("cloud",))
    p.add_argument("ticket", nargs="?", help="T-NNN")
    p.add_argument("--sha", help="the tested commit (default: HEAD of --checkout)")
    p.add_argument("--checkout", help="where the mac-only files run (default <project>/tracks/<T-NNN>, else the code checkout)")
    p.add_argument("--files", nargs="+", help="only these core test files (paths under packages/core)")
    p.add_argument("--shards", type=int, default=4,
                   help="cloud sessions run in parallel, each on its share of the files (default 4); "
                        "each session's runner stays under the cloud agent's 40-min background limit")
    p.add_argument("--timeout", type=int, default=2400, help="seconds to wait for each shard's result ref (default 2400)")
    p.add_argument("--create-timeout", type=int, default=180, help="seconds to wait for the session id (default 180)")
    p.add_argument("--reenable", action="store_true",
                   help="remove the carve-out-off record — only on the user's explicit instruction")
    p.set_defaults(fn=cmd_test)
    p = sub.add_parser("resource", help="agent-started machine resource ownership markers (T-591/T-680): "
                                        "up <name> --dispatch <id> · down <name> --dispatch <id> · "
                                        "ls [--json] · register-stop <name> <command> · sweep (T-1659: drop dispatch markers whose project root is gone) · "
                                        "kill <scratchpad>/<dispatch_id> --dispatch <id> (T-1460: SIGTERM every process whose command line "
                                        "holds that path + `/`, never its own shell; the path must hold /<id>/) — up/down record/report; "
                                        "the dispatch whose `down` empties a resource's marker count runs that "
                                        "resource's registered stop command itself and reports the result")
    p.add_argument("action", choices=("up", "down", "ls", "register-stop", "sweep", "kill"))
    p.add_argument("rest", nargs="*", help="up/down: <name> · register-stop: <name> <command> · kill: <dir>")
    p.add_argument("--dispatch", help="marker id for up/down — required, the PO's [ctx].dispatch_id "
                                      "(contracts §Dispatch: never per session, never this session's own identity); "
                                      "ls/register-stop take none")
    p.add_argument("--json", action="store_true", help="ls: machine-readable output")
    p.set_defaults(fn=cmd_resource)
    p = sub.add_parser("deploy", help="deploy record [<product>] [--ref R] [--version V] [--at YYYY-MM-DD] (T-1250): "
                                      "the only writer of a product's deployed-version record — rewrites the "
                                      "`deployed:` line of docs/<product>/DEPLOY.md frontmatter, nothing else; "
                                      "version = the folder of the closed `place: deploy` decision whose `target:` "
                                      "tree is origin/main's tree in the product's code repo (T-1565), at = today "
                                      "(Asia/Seoul), ref = that version's tag in the same repo. "
                                      "deploy merge|push <T-NNN> (T-1563): send the `target:` commit of that closed "
                                      "`place: deploy` decision to main (merge = its dev→main PR via "
                                      "`gh pr merge --match-head-commit`; push = `<commit>:refs/heads/main`) and tag "
                                      "main's commit with the decision folder's version; a Vercel product (`deploy.vercel`) "
                                      "records the production deployment id as `vercel_deployment:` on the decision. "
                                      "deploy promote <T-NNN> (T-1581): promote that shipped decision's recorded Vercel "
                                      "deployment, only while <remote>/main holds its target tree — run only after the "
                                      "user's deploy consent in the session")
    p.add_argument("action", choices=("record", "merge", "push", "promote"))
    p.add_argument("product", nargs="?", metavar="product|T-NNN",
                   help="record: product name (default: the first product) · merge/push/promote: the deploy decision ticket")
    p.add_argument("--ref", help="record: tag to record (default: tag <version>); a tag only, carrying origin/main's tree")
    p.add_argument("--version", help="record, check only: refused unless it is the version origin/main's deploy decision sits in")
    p.add_argument("--at", help="deploy date YYYY-MM-DD (default: today, Asia/Seoul)")
    p.add_argument("--hotfix", action="store_true",
                   help="merge/push: emergency hotfix while a version is at define · build: a target copying "
                        "dev work (cherry-pick · squash · rebase) passes only with this flag; wiki/log.md records it")
    p.set_defaults(fn=cmd_deploy)
    p = sub.add_parser("preflight", help="model availability canary before a dispatch: "
                                         "prdt preflight <model> [--fallback M] [--recheck] [--clear] "
                                         "— JSON verdict on stdout (available | unavailable | inconclusive)")
    p.add_argument("model", help="model to probe (fable · opus · sonnet · haiku · a full model id)")
    p.add_argument("--fallback", help="tier to route to when the window is closed "
                                      "(default: PO habit's ladder — fable→opus, opus→sonnet, sonnet→haiku)")
    p.add_argument("--recheck", action="store_true",
                   help="ignore a live latch and probe fresh — the answer to a dispatch that was "
                        "itself quota-killed; an available result clears the latch and routes back")
    p.add_argument("--clear", action="store_true", help="drop this model's session latch, probe nothing")
    p.add_argument("--timeout", type=int, default=CANARY_TIMEOUT_S, metavar="S",
                   help=f"probe timeout in seconds (default {CANARY_TIMEOUT_S}); a timeout is inconclusive, never a limit")
    p.add_argument("--latch-ttl", type=int, default=LATCH_TTL_MIN, metavar="MIN",
                   help=f"minutes a limit latch stays live (default {LATCH_TTL_MIN})")
    p.set_defaults(fn=cmd_preflight)
    p = sub.add_parser("env", help="credential env (T-677, T-1109), values never shown: "
                                   "check <.env.dev|.env.local|.env> [KEY ...] — that file of the code folder, presence + length only; "
                                   "exit 0 all set, 1 a KEY is absent, 2 a KEY is present but empty, "
                                   "3 the file could not be read; several KEYs print one line each and "
                                   "exit with the worst of their codes; no KEY lists every key in <file> · "
                                   "set <KEY> (hidden prompt, terminal only) · unset <KEY> · ls · use <KEY> (add KEY=@machine to .env.dev) · "
                                   "run -- <cmd> — the machine-scope store ~/.prdt/env/.env")
    p.add_argument("action", choices=("check", "set", "unset", "ls", "run", "use"))
    p.add_argument("rest", nargs=argparse.REMAINDER, metavar="ARG")
    p.set_defaults(fn=cmd_env)
    p = sub.add_parser("cases", help="case ledger (T-1517): plan [REV | A..B] [--diff-file F|-] [--repo DIR] [--json] — "
                                     "the cases a wording diff runs: changed-line (3 per arm) · impact (1 on the new text) · "
                                     "reduced arm (3), the cost line, the evidence skeleton; exit 1 on a stale guard · "
                                     "run [REV | A..B | --case ID] [--arm as-is|to-be|reduced] [--n N] [--as-is HOME] "
                                     "[--to-be HOME] [--reduced HOME | --reduced-rev REV | --reduced-patch FILE] [--dry-run] [--work DIR] — "
                                     "to-be is built from the diff's target revision (A..B → B; else the work tree) and "
                                     "reduced from --reduced-rev / --reduced-patch, each by that revision's install.sh into a "
                                     "scratch HOME under the work dir (never ~/.prdt or ~/.claude); --to-be / --reduced HOME "
                                     "use a given home instead; as-is = built from A of an A..B range (or --as-is-rev REV), else the installed "
                                     "~/.prdt (--as-is HOME names one), each built arm taking the user's settings from that home; "
                                     "--dry-run shows each arm's "
                                     "source; replay each run in a "
                                     "session isolated per arm (scratch HOME), replies + grading input under "
                                     "cases/<id>/runs/<date>-<arm>/ — one dir per run (campaign): the day's next run of a case and arm lands in "
                                     "<date>-<arm>-2, -3, …, and record grades the latest; one run per --work dir at a time (a second is "
                                     "refused), runs on separate work dirs may share the VM; login = CLAUDE_CODE_OAUTH_TOKEN by key from the "
                                     "project .env.local or the machine store (prdt env set; T-1675), child env = an "
                                     "allowlist (+ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 on the host), tools = --allowedTools of the PO tool list; "
                                     "a non-as-is arm's prdt home = the as-is home's user settings (register, overrides, …) + "
                                     "the arm's discipline · hooks · bin · doctrine.md; a range with --case runs that case's planned arms; "
                                     "by default each session's claude runs inside the lume guest cua (--vm NAME for another; "
                                     "hold it with prdt resource up and boot it with lume run NAME --no-display first; down → "
                                     "exit 2, nothing spent): the host keychain and host home are out of its reach (no shared folder, the guest "
                                     "keychain is its own), the token is written once per sample to an owner-only file in the guest "
                                     "over the ssh channel's stdin (never a command line, never a host file) and removed when the sample ends "
                                     "(on an interrupt too; a file a killed run left is swept at the next run's start); "
                                     "the session and its hooks reach it through a claude shim on PATH, so the hooks' judge model "
                                     "logs in (usage.json judge_failed counts its failures); there each session runs under Claude "
                                     "Code's sandbox (--settings): its Bash reaches no host, sandboxed Bash can read neither that file "
                                     "nor the token in its env (sandbox read deny on the file; sandbox.credentials deny unsets it), "
                                     "WebFetch · WebSearch are denied (usage.json web_blocked counts the calls), the session "
                                     "cannot edit its home or project/.claude; the guest host key is pinned in "
                                     "<prdt home>/run/cases/vm-known_hosts (changed → exit 2, nothing sent); a VM with shared "
                                     "folders is refused; on an interrupt (Ctrl-C, SIGTERM) every guest claude the batch "
                                     "started is killed by its recorded PID; still not covered: hooks run outside the "
                                     "sandbox (fixed commands the session cannot edit); the guest claude must be "
                                     "the host claude's version (else exit 2 naming both; --allow-version-mismatch runs anyway), "
                                     "usage.json keeps both · --host runs the sessions on this machine instead and warns that "
                                     "they can reach the host keychain service: on the host, isolation is HOME redirection only: "
                                     "a session writing or reading an absolute path "
                                     "into the real home (the login keychain included) is not stopped by it; the session's "
                                     "settings deny the keychain CLIs (security, secret-tool) and file-tool reads of the "
                                     "keychain dirs, which stops the plain call form only (not sh -c); in the VM a "
                                     "PermissionRequest hook answers Claude Code's Bash permission prompts with allow (a -p run "
                                     "has no one to answer them; T-1788), and a call a harness rule still refuses is noted in "
                                     "usage.json and grading-input, never a stop; a failed sample, or on the host "
                                     "one with a denied tool call, exits 1 · record ID... [--k [ID:]ARM=K[/N]] --commit SHA — "
                                     "the only writer of `last`; prints the `- replay:` / `- impact:` evidence lines; a campaign dir graded before "
                                     "keeps its grade.json (k, date, commit) — a different --k for it is refused · "
                                     "accept ID --guards TEXT --moment TEXT (T-1711) — a case drafted by `prdt feedback record` "
                                     "waits as `ID · 후보` and runs nowhere until accepted; this clears the mark")
    p.description = p.description or getattr(sub._choices_actions[-1], "help", None)   # `prdt cases --help` too
    p.add_argument("action", choices=("plan", "run", "record", "accept", "pin"))
    p.add_argument("targets", nargs="*", metavar="REV|ID")
    p.add_argument("--diff-file", dest="diff_file", default=None, metavar="FILE")
    p.add_argument("--repo", default=None, metavar="DIR")
    p.add_argument("--json", action="store_true")
    p.add_argument("--case", default=None, metavar="ID")
    p.add_argument("--arm", default=None, choices=("as-is", "to-be", "reduced"))
    p.add_argument("--n", type=int, default=None)
    p.add_argument("--as-is", dest="as_is", default=None, metavar="HOME",
                   help="as-is prdt home (default: built from A of an A..B range, else ~/.prdt copied)")
    p.add_argument("--as-is-rev", dest="as_is_rev", default=None, metavar="REV",
                   help="build the as-is arm's home from this commit (its install.sh into a scratch HOME; T-1788)")
    p.add_argument("--to-be", dest="to_be", default=None, metavar="HOME")
    p.add_argument("--reduced", default=None, metavar="HOME")
    red = p.add_mutually_exclusive_group()
    red.add_argument("--reduced-rev", dest="reduced_rev", default=None, metavar="REV",
                     help="build the reduced arm's home from this commit (its install.sh into a scratch HOME)")
    red.add_argument("--reduced-patch", dest="reduced_patch", default=None, metavar="FILE",
                     help="build the reduced arm's home from the to-be source with this patch applied")
    p.add_argument("--dry-run", dest="dry_run", action="store_true")
    p.add_argument("--work", default=None, metavar="DIR", help="scratch dir for HOMEs, projects, raw transcripts")
    where = p.add_mutually_exclusive_group()
    where.add_argument("--vm", default=None, metavar="NAME", help="the lume guest the sessions run in (default cua; T-1517 option C)")
    where.add_argument("--host", action="store_true", help="run the sessions on this machine (warned: the host keychain service is reachable)")
    p.add_argument("--allow-version-mismatch", dest="allow_version_mismatch", action="store_true",
                   help="run even when the guest claude is not the host claude's version")
    p.add_argument("--settings-src", dest="settings_src", default=None, metavar="FILE")
    p.add_argument("--agents-src", dest="agents_src", default=None, metavar="DIR")
    p.add_argument("--model", default="opus")
    p.add_argument("--agent", default=None, help="the session agent; default: the case's agent.txt, else prdt-po")
    p.add_argument("--max-turns", dest="max_turns", type=int, default=30)
    p.add_argument("--max-budget-usd", dest="max_budget_usd", type=float, default=3.0)
    p.add_argument("--k", action="append", default=[], metavar="[ID:]ARM=K[/N]")
    p.add_argument("--commit", default=None, metavar="SHA")
    p.add_argument("--guards", default=None, metavar="TEXT", help="accept: the guards cell (`path` 「quote」 …)")
    p.add_argument("--moment", default=None, metavar="TEXT", help="accept: the moment cell (a · b)")
    p.add_argument("--all", action="store_true", help="pin: no id = re-pin every case whose pin is the pre-T-1790 whole-file hash")
    p.set_defaults(fn=cmd_cases)
    p = sub.add_parser("wordlist", help="UX-writing word list (T-977, read-only): check <file|-> ... "
                                        "[--lang L] [--json] — each hit as path:line:col: word → plain replacement, "
                                        "exit 1 on any hit · export [--lang L] [--format json|lines] — the merged "
                                        "canon + project (.prdt/wordlist/<lang>.json) list, for a product's runtime prompts · "
                                        "hook — the PostToolUse entry prdt-wordlist-check.sh calls")
    p.add_argument("action", choices=("check", "export", "hook"))
    p.add_argument("paths", nargs="*", metavar="FILE")
    p.add_argument("--lang", default=None, help="BCP-47 list key (default: project wordlist.lang, else the text's script)")
    p.add_argument("--json", action="store_true")
    p.add_argument("--words", action="store_true", help="stdin (`-`) also reports word-list hits (default: fork-shape lines only)")
    p.add_argument("--format", choices=("json", "lines"), default="json")
    p.add_argument("--surface", default=None, help="contracts §Language surface (user-chat|prd|artifacts|ticket-body): "
                                                   "only the entries whose `scope` lists it (default: every entry)")
    p.set_defaults(fn=cmd_wordlist)
    # `prdt settings -h`/`--help`: argparse's own subparser help is English
    # and bypasses the message catalog (T-750 QA grill) — answer from the
    # catalog, in the selected language, before parse_args() ever sees it.
    if len(sys.argv) >= 2 and sys.argv[1] == "settings" and any(a in ("-h", "--help") for a in sys.argv[2:]):
        print(msg(load_messages(), "settings.error.usage"))
        sys.exit(0)
    # T-1691: `prdt track land` (the T-1264 alias of `merge` through v1.16) is gone in
    # v1.17 — one catalog line naming `prdt track merge`, not argparse's usage block.
    if len(sys.argv) >= 3 and sys.argv[1] == "track":
        pos, skip = [], False
        for a in sys.argv[2:]:
            if skip:
                skip = False
            elif a in ("--base", "--test"):
                skip = True
            elif not a.startswith("-"):
                pos.append(a)
        if pos[:1] == ["land"]:
            print(msg(load_messages(), "track.error.land_removed"), file=sys.stderr)
            sys.exit(2)
    args = ap.parse_args()
    if args.show_version and not args.cmd:
        v = installed_prdt_version()
        # T-921: the build line comes from install-origin; a recorded release tag may stand in
        # for a missing RELEASES.md version — nothing else does (T-941 fail-loud)
        if not install_build_version(v):
            sys.exit(msg(load_messages(), "cli.error.version-unknown"))
        print(install_build_line(v))
        return
    # T-773: `schedule record` is the dispatch gate's (a per-turn hook's) call —
    # contracts §Git names no per-turn hook as a meta-backup trigger, and a hook
    # has no terminal to prompt on.
    hook_call = args.cmd == "schedule" and getattr(args, "action", None) == "record"
    # T-977: `wordlist` is read-only and its `hook` action runs on every docs
    # write — same no-side-effect boundary as a hook's own call.
    hook_call = hook_call or args.cmd == "wordlist"
    # T-1552: `moment mark` is a hook's own call on a moment's first arrival.
    hook_call = hook_call or args.cmd == "moment"
    # T-1614: the detached update check is tooling's own background call.
    hook_call = hook_call or args.cmd == "_update-check"
    # T-1736: the installer's package-default override seam — machine-scoped, no project, no nudge.
    hook_call = hook_call or args.cmd == "_override-defaults"
    hook_call = hook_call or args.cmd == "_hooks-conf-key"
    # T-785 F3 / code review #1: the update nudge must be a full no-op — no
    # daily-slot write, no network check, same as `hook_call` above — from any
    # call a hook shells out to (the auto-open hook's own `prdt viewer
    # --no-open <file>`, install.sh's `_shared-state-guard` seam) or any
    # `--json`-flagged command another tool parses (the statusline's `prdt
    # schedule --json`): all of these read stdout as data, none has a
    # terminal to prompt on, and a git-fetch mid-hook (the PostToolUse
    # auto-open hook calling into this) is exactly the defect this exists to
    # kill. Scoped to the nudge alone — meta-backup's own gate is unchanged.
    skip_update_nudge = (
        hook_call
        or getattr(args, "json", False)
        or (args.cmd == "viewer" and getattr(args, "no_open", False))
        or args.cmd == "_shared-state-guard"
        # T-983: the hook-spawned ensure is a background call of this same
        # kind — it must never eat the user's daily nudge (update-state.json).
        or (args.cmd == "viewer" and getattr(args, "ensure", False))
        # T-1109: nothing may print or read ahead of the hidden value prompt.
        or (args.cmd == "env" and getattr(args, "action", None) in ("set", "run"))
    )
    if not skip_update_nudge:
        maybe_start_update_check(args.cmd)  # T-1614: due → one detached check; never prompts, never waits
    # T-983: `viewer --ensure` also skips the backup tick — the PO SessionStart
    # hook that spawns it already ran that tick in the same start.
    if not hook_call and not (args.cmd == "viewer" and getattr(args, "ensure", False)):
        maybe_meta_backup(args.cmd)    # T-504: detached meta backup tick (stage boundary / once daily; never blocks)
    if not args.cmd:
        # bare `prdt` = 구 productune UX 계승: init(필요 시 §10 3항목) → PO 대화 진입
        cmd_po(argparse.Namespace(rest=[]))
        return
    msg_root = None
    if not hook_call:
        r = find_project_root()
        # Shallow state only: a leftover old name beside `_shared/` is the one partial
        # whose paths this rewrite would get wrong. The deep (meta git) probe costs a
        # git process (~20 ms) on every command; its extra case — everything already
        # moved, nothing committed — has every doc at its new path, so the rewrite is
        # right there, and the partial lines carry no `docs/` path to rewrite.
        if r and docs_layout(r) == "product" and layout_state(r) != "partial":
            msg_root = r
            if (args.cmd in DOCS_MSG_CMDS and getattr(args, "action", None) != "fmt") \
                    or (args.cmd == "wiki" and getattr(args, "action", None) == "lint"):
                sys.stdout = _DocsMsgStream(sys.stdout, r)
                sys.stderr = _DocsMsgStream(sys.stderr, r)
    try:
        args.fn(args)
    except SystemExit as e:
        # An exit message names real paths too (T-1104).
        if msg_root is not None and isinstance(e.code, str):
            e.code = docs_msg(msg_root, e.code)
        raise
    finally:
        # T-838: a hook's own call (`schedule record`) regenerates nothing —
        # same boundary as the meta-backup tick above; a subcommand that wrote
        # no document (--check, --dry-run, no change) has nothing recorded.
        if not hook_call:
            schedule_docs_viewer_regen()


if __name__ == "__main__":
    try:
        main()
    except StateLinkError as e:
        # T-905: a state write refused at a link — one line, nothing written.
        print(f"prdt: {e}", file=sys.stderr)
        sys.exit(1)
    except BrokenPipeError:
        # T-677 QA S3: a downstream reader that closes early (e.g.
        # `prdt env check big.env | head -c 1`) turns our next write — or
        # Python's own flush of stdout at interpreter shutdown — into
        # BrokenPipeError. No value byte is at risk (this fires on ANY
        # command's output, not just env check's), but left uncaught it
        # prints a traceback and a non-standard exit code. Standard fix
        # (Python docs, "Note on SIGPIPE"): redirect stdout's fd to devnull
        # so the interpreter's own shutdown flush has nothing left to fail
        # on, then exit quietly through the documented set (3: the request
        # could not be completed).
        devnull = os.open(os.devnull, os.O_WRONLY)
        os.dup2(devnull, sys.stdout.fileno())
        sys.exit(3)
