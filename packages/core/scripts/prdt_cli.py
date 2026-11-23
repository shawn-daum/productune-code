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
    meta_git_dir,
    _scrubbed_git_env,
    _git,
    META_GIT_HARDEN,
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
    waits_on_user_now,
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
    compute_schedule,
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
CLI_PARTS = ("trust", "meta_prepush", "deploy_target", "meta_backup", "usage", "meta", "resource_markers", "schedule", "deploy", "schedule_report", "resource", "layout", "preflight", "env", "env_store", "test_cloud")


def _cli_part(name):
    here = os.path.dirname(os.path.realpath(__file__))
    f = os.path.join(here, "prdt_cmd", name + ".py")
    if not os.path.isfile(f):
        raise ImportError(f"prdt: {f} is missing — the CLI body's part `{name}` ships in "
                          f"{os.path.join(here, 'prdt_cmd')}; re-run install.sh (`prdt update`) to restore it")
    exec(_SourceFileLoader(f"prdt_cmd.{name}", f).get_code(f"prdt_cmd.{name}"), globals())


# T-1584: command record for `prdt track land`'s test selection. A land's traced test run hands every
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
# T-1258 (L1 I2, user approval T-1245): a `decision` ticket's `outcome` carries
# four `###` keys — why (the fork's cause) · how (the principle the chosen answer
# follows) · module (the shared principle/term group) · what (the act it ends in).
# `###`, so the H2 frame in `fmt_ticket_body` is untouched; `new` scaffolds them,
# doctor warns (advisory) on a decision closed after TICKET_DECISION_OUTCOME_LANDING_DATE
# whose `outcome` lacks any. A scaffold of bare headings is NOT a filled outcome.
TICKET_DECISION_OUTCOME_KEYS = ("why", "how", "module", "what")
TICKET_DECISION_OUTCOME_LANDING_DATE = "2026-10-26"
TICKET_DECISION_OUTCOME_SCAFFOLD = "".join(f"### {k}\n\n" for k in TICKET_DECISION_OUTCOME_KEYS)
_DECISION_OUTCOME_HEADING_RE = re.compile(
    r"^### (%s)[ \t]*$" % "|".join(TICKET_DECISION_OUTCOME_KEYS), re.M)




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
        "playbook_body": 80, "menu": 15, "override": 20, "machine_wiki_pages": 15,
        "register_body_bytes": 2000, "agent_stub_bytes": 2000,
        "doctrine_bytes": 1400, "contracts_bytes": 15700, "po_habit_bytes": 16800,
        "worker_habit_bytes": 5800, "menu_bytes": 1400,
        "persona_total_bytes": {"po": 38000, "designer": 21500, "developer": 20700, "qa": 23500}}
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


def wiki_store_pages(wdir, relative_to=None, prefix="", reserved=(), no_links_below=None):
    """Page rows for ONE wiki store. Both stores share the page convention
    (`<type>--<slug>.md` + frontmatter); only the directory, the name prefix and
    how a path is reported differ. `no_links_below` (T-1079, the project store —
    a cloned repository may plant links): every directory from that anchor down
    to `wdir` must be a plain directory, and a page that is a link is skipped,
    never read."""
    if no_links_below is not None:
        fd, _problem = state_open_dir(no_links_below, wdir.relative_to(no_links_below).parts, create=False)
        if fd is None:
            return []
        os.close(fd)
    if not wdir.is_dir():
        return []
    pages = []
    for p in sorted(wdir.glob("*.md")):
        if p.name in ("index.md", "inbox.md", "log.md") or p.stem.lower() in reserved:
            continue
        if no_links_below is not None:
            text = _read_text_nofollow(p)
            if text is None:
                continue
            fm, body = parse_frontmatter_text(text)
        else:
            fm, body = parse_frontmatter(p)
        links = set(fm.get("links") or []) | set(WIKILINK.findall(body))
        # Same index-write contract as scan_tickets (T-550): this store feeds the
        # OTHER write into index.db, on the same rebuild_index the doctor run opens
        # with, and `title: [a, b]` used to kill the run identically.
        problems = []
        f = _index_fields(fm, WIKI_INDEX_FIELDS, problems)
        pages.append({"name": prefix + p.stem, "title": f["title"] or p.stem,
                      "type": f["type"] or p.stem.split("--")[0],
                      "status": f["status"] or "live",
                      "version": f["version"], "ticket": f["ticket"], "links": sorted(links),
                      "path": str(p.relative_to(relative_to)) if relative_to else str(p),
                      "body": body, "problems": problems})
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
        names = {pg["name"] for pg in mine}
        pages = [pg for pg in pages if pg["name"] not in names] + mine
    return pages


def machine_wiki_root():
    return prdt_home() / "wiki"


def scan_machine_wiki():
    """Facts and rules true of THIS MACHINE (its hardware, installed tooling, real
    user sessions), readable from every prdt project on it. Outside the mirror, so
    install/update never touches the contents."""
    return wiki_store_pages(machine_wiki_root(), prefix=MACHINE, reserved=MACHINE_WIKI_RESERVED)


def render_wiki_index(pages, header):
    """Derived index — 1 line per page (§11), identical rule for both stores."""
    lines = [header, ""]
    for pg in pages:
        mark = " ⚠superseded" if pg["status"] == "superseded" else ""
        ver = f" · {pg['version']}" if pg["version"] else ""
        lines.append(f"- [[{pg['name']}]] {pg['type']}{ver}{mark} — {pg['title']}")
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


def index_project_wiki(root, con):
    """Refresh the project slice of the index from docs/wiki md. Index only — the
    generated `docs/wiki/index.md` page is deliberately NOT written here, so this
    is safe to run from a read-only command (T-488); `reindex_wiki` adds it."""
    pages = scan_wiki(root)
    index_wiki_rows(con, pages, machine=False)
    return pages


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
        print(f"warning: {e.strerror} — docs/wiki/index.md not regenerated", file=sys.stderr)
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


# ── menus (playbook 메뉴판) ────────────────────────────────────────────────────

def menu_content(persona_dir):
    rows = []
    for p in sorted((persona_dir / "playbooks").glob("*.md")):
        if p.name == "_index.md":
            continue
        fm, _ = parse_frontmatter(p)
        rows.append((fm.get("name") or p.stem, fm.get("when", ""),
                     fm.get("model_floor", ""), fm.get("effort", "")))
    lines = [f"<!-- generated by `prdt menus` from playbook frontmatter — do not hand-edit -->",
             "| playbook | when | floor |", "|---|---|---|"]
    lines += [f"| {n} | {w} | {m}/{e} |" for n, w, m, e in rows]
    return "\n".join(lines) + "\n"


def cmd_menus(_args):
    droot = discipline_root()
    if not droot:
        sys.exit("prdt menus: no discipline root found")
    for persona in ("po", "designer", "developer", "qa"):
        pdir = droot / persona
        if (pdir / "playbooks").is_dir():
            (pdir / "playbooks" / "_index.md").write_text(menu_content(pdir), encoding="utf-8")
            print(f"wrote {persona}/playbooks/_index.md")


# ── init ──────────────────────────────────────────────────────────────────────

def select_choice(options, header):
    """Arrow-key select via gum/fzf when installed (T-332). options: [(label, value), ...].
    Returns the matching value, or None if neither tool is present/usable — caller must
    fall back to its own text input() in that case so both paths collect the same value.
    Capture stdout ONLY: both tools print the selection on stdout but DRAW the menu on
    stderr (gum) / the tty — piping stderr too renders an invisible "blind menu" that
    still eats keystrokes (real-terminal bug found post-ship)."""
    labels = [label for label, _ in options]

    def resolve(raw):
        sel = (raw or "").strip()
        return next((v for l, v in options if l == sel), None)

    if shutil.which("gum"):
        try:
            proc = subprocess.run(["gum", "choose", "--header", header, *labels],
                                  stdout=subprocess.PIPE, text=True)
        except OSError:
            return None
        return resolve(proc.stdout) if proc.returncode == 0 else None
    if shutil.which("fzf"):
        try:
            proc = subprocess.run(["fzf", "--prompt", f"{header}> ", "--reverse"],
                                  input="\n".join(labels), stdout=subprocess.PIPE, text=True)
        except OSError:
            return None
        return resolve(proc.stdout) if proc.returncode == 0 else None
    return None


def prompt_version(default):
    """Interactive first-version prompt (v0.1/v1/custom) — arrow-key select via gum/fzf
    when available, text input() fallback otherwise (T-332)."""
    print("first version — v0.1: validating an idea, build first, ship date TBD (default)")
    print("                v1:   shipping a solid idea with a launch plan")
    options = [
        ("v0.1 — validate an idea (default)", "v0.1"),
        ("v1 — ship a solid idea with a launch plan", "v1"),
        ("other — type a version manually", "__other__"),
    ]
    chosen = select_choice(options, "first version")
    if chosen is None or chosen == "__other__":
        return input(f"first version (v0.1 / v1, or type your own) [{default}]: ").strip() or default
    return chosen


# ── meta split (T-365 · PRD §v1.2 경계 결정 1·3 · v1.3 설계 결정 2·3·4) ──────────
# Two git repos, one project tree. The CODE repo (`.git`, at codeRoot) tracks
# everything under codeRoot; the META repo (`.prdt/meta.git`, work-tree =
# projectRoot) tracks ONLY the meta allowlist. v1.3 physically splits the two:
# code work-tree = `<projectRoot>/<code.dir>`, meta work-tree = projectRoot
# (unchanged). PRD §v1.3 설계 결정 2 retired the code `.gitignore` managed block —
# meta is physically absent from codeRoot when split (§3: meta `info/exclude`
# lists `<code.dir>/`), and legacy staging is ignore-immune, so prdt no longer
# manages the code `.gitignore` at all (doctrine #2 — one less owned surface).
# Parity SoT: packages/core/src/git-workflow/meta-git.ts (allowlist / exclude /
# stageAllowlist) + state/project-kind.ts (codeRoot / codeDirName /
# isPhysicallySplit "THE CONTRACT"). The three implementations (core TS · this
# CLI · GUI project-paths.ts) MUST resolve projectRoot/codeRoot identically (T-377).

# Byte-parity with core's DEFAULT_META_ALLOWLIST (meta-git.ts) — see its
# T-427 audit comment for the include/exclude rationale per contracts.md's
# Fixed paths table: docs/design.md + docs/features IN (T-476 — one row);
# docs/DEPLOY.md, docs/testing.md etc. project-local, NOT contracts-fixed,
# so left out of the shared default.
META_ALLOWLIST_DEFAULT = [".prdt", ".productune", "briefs", "docs/design.md",
                          "docs/features", "docs/prd", "docs/tickets", "docs/wiki",
                          "docs/designer", "docs/developer", "docs/po", "docs/qa",
                          "docs/artifacts", "docs/retrospectives", "docs/archive"]
# Byte-parity with core's DEFAULT_META_EXCLUDE (meta-git.ts) — this is the list
# `prdt init` writes verbatim into the meta repo's `info/exclude`, so a machine
# with no node bridge (dist/bin/meta-cli.cjs) relies on THIS copy alone; the TS
# self-heal (ensureMetaExclude) never runs there to paper over a stale entry.
# `.return-flags.json` (T-513, was T-490 slice 3 TS-only): the return-flags
# queue is a sibling ephemeral runtime file to index.db/turns.jsonl/etc. and
# must never land in meta history on EITHER side.
# `.return-gate-pending.json` (T-655, mirrors meta-git.ts's own T-655 audit
# comment): same class as `.return-flags.json` above — a cross-invocation
# bridge (remember_block/recall_block) keyed by agent_id, capped, and POPPED
# on read, so no history is lost by excluding it. Its siblings
# `.return-gate-schema.json` and `.return-gate.jsonl` are deliberately NOT
# excluded here either (per-file verdict, not one answer for all three): the
# schema file is a one-time boundary marker the jsonl log needs to interpret
# its own rows, and the jsonl itself is append-only re-ask/repair-rate HISTORY
# (T-553/T-622/T-634) — the one entry in this list that must survive to be
# reconstructable, the opposite failure mode this list otherwise guards
# against.
# `scratch/` (T-648): qa/habit.md puts verification screenshots and ad-hoc
# harness files at `.prdt/scratch/`. `.prdt` is allowlisted wholesale, so
# without this entry every screenshot became a permanent meta commit, pushed
# off the machine by the one push that needs no per-push consent (the meta
# backup carve-out). The round-end scratch cleanup does not cover this: a
# `blocked` verdict leaves scratch standing by design, and the autosave tick
# runs every turn, so the deletion structurally loses the race.
# `po.lock` / `gui-bootstrap.json` / `update-state.json` (T-648 sibling
# judgment): all three are ephemeral machine/legacy markers with no history
# value — `po.lock` is a dead legacy-detection marker (only ever read, never
# written, by current code: see gui/electron/ipc/project.ts), and the other
# two are per-machine bootstrap/update-check state that always resolves under
# the HOME `.prdt` (never a project's), so excluding them here is pure
# defense-in-depth for the degenerate case where a project root coincides
# with home.
# `layout-apply.inprogress` (T-1105): the half-move marker `prdt layout migrate
# --apply` plants for its own run. A meta autosave tick after a kill must not
# commit the half-move together with the marker — that would move HEAD off the
# layout commit and break --undo's guard. Ephemeral by design (cleared on
# success / --undo), so no history is lost by excluding it.
# meta_exclude_parity_warning() below lints this against meta-git.ts's copy —
# see META_EXCLUDE_KNOWN_DIVERGENCE for the two reviewed, intentional gaps
# (`worktrees/` / `meta.git/`) that check must name rather than flag as drift.
META_EXCLUDE_DEFAULT = ["meta.git/", "index.db", "turns.jsonl", "sessions.json",
                        ".cost-*.json", ".subagent-gate.json", "worktrees/",
                        ".return-flags.json", ".return-gate-pending.json",
                        "scratch/", "po.lock",
                        "gui-bootstrap.json", "update-state.json",
                        "layout-apply.inprogress"]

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


# ── meta doctor checks (T-428 · T-427 재발방지: 침묵 드리프트 신호화) ─────────
# Two silent-drift classes observed in T-427: ① backup remote lag with zero
# surface anywhere (100 commits unpushed, nobody told); ② a meta-shaped file
# outside the effective allowlist silently uncaptured (docs/design.md lost 56
# lines). Both get a `prdt doctor` warning — non-blocking, never a gate.

META_BACKUP_LAG_COMMITS = 50
META_BACKUP_LAG_DAYS = 14


def meta_backup_lag_warnings(root):
    """Item 1: unpushed commit count + last-push age past a sane threshold.
    Since T-504 the backup pushes itself (stage boundary + once daily, from the
    `prdt` main / PO SessionStart hook), so lag past the thresholds means that
    path has not run or keeps failing — the point is that it's never silent.
    The tick's own failure record (<meta.git>/prdt-backup-state.json, written by
    core meta-backup.ts because the detached push has no terminal) is surfaced
    here too. No remote configured is surfaced as well (one line, not silence):
    that bare state is exactly what let T-427 happen.
    Offline-only (no fetch): age is read off the local remote-tracking ref's
    tip commit date, the best available proxy for "how stale is the backup"
    without a network call in a non-blocking lint."""
    root = Path(root)
    gd = meta_git_dir(root)
    if not meta_repo_present(root):
        return []  # no meta split — nothing to back up
    prob = meta_git_trust_problem(root)  # T-848: say it, never silently skip
    if prob:
        return ["meta: " + meta_git_refusal(prob)]
    r = _meta_git(root, ["remote"])
    remotes = [x for x in r.stdout.splitlines() if x.strip()] if r.returncode == 0 else []
    if not remotes:
        return ["meta: no backup remote configured — `prdt meta remote add <name> <url>`"]
    br = _meta_git(root, ["symbolic-ref", "--short", "HEAD"])
    branch = br.stdout.strip() if br.returncode == 0 else None
    if not branch:
        return []
    warns = []
    st = _meta_backup_state(root)
    if st.get("last_ok") is False:
        err = st.get("last_error") or "?"
        remote = st.get("remote") or "backup"
        # T-699 (last piece): the doctor-side FAILED line reuses the CLI's own
        # `_meta_backup_fail_hint` instead of going silent on `remote-missing`
        # — the `prdt` stderr notice and `prdt doctor` now name the exact same
        # two fixes (repoint config / add the remote), never the push that is
        # guaranteed to fail again. Every other reason is untouched: same old
        # retry/manual-push tail as before.
        if _META_BACKUP_REMOTE_MISSING_MARKER in err:
            tail = " " + _meta_backup_fail_hint(remote, err).strip()
        else:
            tail = f" — retries at the next stage boundary / day; manual: `prdt meta push {remote}`"
        warns.append(f"meta: automatic backup push FAILED at {str(st.get('last_attempt_at') or '?')[:16]}Z "
                     f"(remote '{remote}') — {err}{tail}")
    # The automatic target itself (T-504 QA F1/F2): config may only NAME one of
    # the remotes the meta repo already has. A renamed/removed one silences the
    # tick (it has nothing to push to), a flag-/refspec-shaped one is refused by
    # the tick — either way doctor says so here, latch or no latch.
    auto = _meta_backup_remote_name(root)
    if not _legal_remote_name(auto):
        warns.append(f"meta: `meta.backup_remote` = {auto!r} is not a legal remote name — the automatic backup "
                     f"refuses it; set .prdt/config.json meta.backup_remote to one of: {', '.join(remotes)}")
    elif auto not in remotes:
        warns.append(f"meta: `meta.backup_remote` = '{auto}' names a remote the meta repo does not have "
                     f"(have: {', '.join(remotes)}) — renamed? `git --git-dir {gd} remote rename <name> {auto}` "
                     f"or point .prdt/config.json meta.backup_remote at one of them; no automatic backup until then")
    for name in remotes:
        ref = f"refs/remotes/{name}/{branch}"
        if _meta_git(root, ["rev-parse", "--verify", "--quiet", ref]).returncode != 0:
            warns.append(f"meta: backup remote '{name}' never pushed — `prdt meta push {name}`")
            continue
        cnt = _meta_git(root, ["rev-list", "--count", f"{ref}..HEAD"])
        count = int(cnt.stdout.strip()) if cnt.returncode == 0 and cnt.stdout.strip().isdigit() else 0
        dt = _meta_git(root, ["log", "-1", "--format=%cI", ref])
        age = days_since(dt.stdout.strip()) if dt.returncode == 0 and dt.stdout.strip() else None
        if count > META_BACKUP_LAG_COMMITS or (age is not None and age > META_BACKUP_LAG_DAYS):
            warns.append(f"meta: backup remote '{name}' lag — {count} unpushed commit(s), "
                         f"last push ~{age if age is not None else '?'}d ago "
                         f"(`prdt meta push {name}`)")
    return warns


def meta_drift_warnings(root):
    """Item 2: a meta-shaped file/dir directly under an allowlist HOME
    (`.prdt`, `.productune`, `briefs`, `docs`) that has an uncommitted change
    but is NOT covered by the effective allowlist — the generalized
    docs/design.md failure class (T-427: silently uncaptured, 56 lines lost
    before it entered the fixed default). Reads meta git's OWN raw status
    (unscoped by the allowlist, unlike `_meta_stage_and_commit`'s staging
    pathspec) — its `info/exclude` already keeps derived artifacts and the
    code dir out, so what's left is real working-tree signal."""
    root = Path(root)
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return []
    homes = [h for h in (".prdt", ".productune", "briefs", "docs") if (root / h).exists()]
    if not homes:
        return []
    # -z: NUL-separated, paths NEVER C-quoted — unlike the default porcelain
    # format, which double-quotes any path containing a space or non-ASCII
    # byte (T-428 QA fail: that quoting broke covered()'s prefix match against
    # the allowlist's plain unquoted entries — both false-warning an
    # allowlisted 회고노트.md-style file, and making the advertised
    # config.json fix path unreachable for a genuinely-outside file with such
    # a name, since quoted never equals unquoted). Rename/copy records carry
    # an extra NUL-terminated ORIG_PATH token with no "XY " prefix — skip it,
    # only the current PATH (the first token) matters here.
    r = _meta_git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--", *homes])
    if r.returncode != 0:
        return []
    allow = read_meta_allowlist(root)

    def covered(p):
        return any(p == e or p.startswith(e.rstrip("/") + "/") for e in allow)

    warns, seen = [], set()
    tokens = r.stdout.split("\0")
    i = 0
    while i < len(tokens):
        entry = tokens[i]
        i += 1
        if not entry or len(entry) < 4:
            continue
        xy, path = entry[:2], entry[3:]
        if "R" in xy or "C" in xy:
            i += 1  # consume the trailing ORIG_PATH token, unused here
        if path in seen or covered(path):
            continue
        seen.add(path)
        warns.append(f"meta: {path} has uncommitted changes but sits outside the "
                     f"effective meta allowlist — decide fixed vs excluded "
                     f"(config.json meta.allowlist), it won't auto-back-up as-is")
    return warns


def _ts_default_allowlist():
    """core's DEFAULT_META_ALLOWLIST (meta-git.ts) — dev-repo-only (an installed
    ~/.prdt mirror carries no TS source; this quietly returns None there, same
    degrade-never-raise posture as the rest of the doctor)."""
    ts = Path(__file__).resolve().parent.parent / "src" / "git-workflow" / "meta-git.ts"
    if not ts.is_file():
        return None
    try:
        text = ts.read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r"DEFAULT_META_ALLOWLIST\s*:\s*string\[\]\s*=\s*\[(.*?)\]", text, re.S)
    if not m:
        return None
    return [x.strip().strip("'\",") for x in m.group(1).splitlines() if x.strip().strip("'\",")]


def meta_allowlist_parity_warning():
    """Item 3: lints the CLI's default allowlist against core's DEFAULT_META_ALLOWLIST
    — the two hand-authored copies of the SAME T-427-audited fixed-path set
    (docs/design.md IN; docs/DEPLOY.md/testing.md/MIGRATION.md/backlog.md OUT,
    per contracts.md's Fixed paths table — not re-decided here, only parity-checked).
    A silent edit to one side without the other is exactly how a future T-427
    class bug would reappear."""
    ts_allow = _ts_default_allowlist()
    if ts_allow is None or set(ts_allow) == set(META_ALLOWLIST_DEFAULT):
        return None
    only_py = sorted(set(META_ALLOWLIST_DEFAULT) - set(ts_allow))
    only_ts = sorted(set(ts_allow) - set(META_ALLOWLIST_DEFAULT))
    return (f"meta: allowlist default drift vs core meta-git.ts — "
            f"python-only {only_py}, ts-only {only_ts}")


def _ts_default_exclude():
    """core's DEFAULT_META_EXCLUDE (meta-git.ts) — same dev-repo-only,
    degrade-never-raise posture as _ts_default_allowlist (an installed ~/.prdt
    mirror carries no TS source, so this quietly returns None there)."""
    ts = Path(__file__).resolve().parent.parent / "src" / "git-workflow" / "meta-git.ts"
    if not ts.is_file():
        return None
    try:
        text = ts.read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r"DEFAULT_META_EXCLUDE\s*:\s*string\[\]\s*=\s*\[(.*?)\]", text, re.S)
    if not m:
        return None
    return [x.strip().strip("'\",") for x in m.group(1).splitlines() if x.strip().strip("'\",")]


# T-513: two REVIEWED, permanent divergences between the exclude defaults —
# not drift, and named here so the parity check below never has to silently
# swallow them (the failure this whole ticket is about: a check that quietly
# stopped checking).
#  - "worktrees/" (python-only): python's meta git-dir is hardcoded at
#    `.prdt/meta.git` (no `.productune` dual-state-dir support — see
#    meta_git_dir), so a bare, unanchored `worktrees/` literal written into
#    `info/exclude` is sufficient. Core TS supports both project kinds and
#    anchors this entry per-project instead (meta-git.ts desiredMetaExclude:
#    `${STATE_DIR_NAME[kind]}/worktrees/`, T-387 item 3), so it is deliberately
#    absent from DEFAULT_META_EXCLUDE itself — porting that per-kind anchoring
#    into python is out of scope here (YAGNI) unless a `.productune` project
#    actually needs it.
#  - "meta.git/" (present, identically, on both sides today): kept as an
#    explicit belt-and-suspenders line even though the meta git-dir already
#    ignores itself structurally. Named here so neither side dropping it later
#    reads as the drift class this check exists to catch.
META_EXCLUDE_KNOWN_DIVERGENCE = {"worktrees/", "meta.git/"}


def meta_exclude_parity_warning():
    """T-513 (F2 sibling of Item 3 above, meta_allowlist_parity_warning): lints
    the CLI's default EXCLUDE list against core's DEFAULT_META_EXCLUDE — the
    two hand-authored copies of the derived/gate-artifact set `prdt init`
    writes verbatim into the meta repo's `info/exclude`. Until this function
    existed, NOTHING compared these two lists (only the allowlist twin was
    checked), which is exactly how `.return-flags.json` landed in meta-git.ts
    but not here without a single warning."""
    ts_excl = _ts_default_exclude()
    if ts_excl is None:
        return None
    only_py = sorted(set(META_EXCLUDE_DEFAULT) - set(ts_excl) - META_EXCLUDE_KNOWN_DIVERGENCE)
    only_ts = sorted(set(ts_excl) - set(META_EXCLUDE_DEFAULT) - META_EXCLUDE_KNOWN_DIVERGENCE)
    if not only_py and not only_ts:
        return None
    return (f"meta: exclude default drift vs core meta-git.ts — "
            f"python-only {only_py}, ts-only {only_ts}")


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


# ── release-notes scaffold (T-453) ────────────────────────────────────────────
#
# The format convention (T-394) declares itself common to every prdt-managed
# project, but it only ever EXISTED in prdt-self: a new project reached its first
# release with nothing to follow. This stub is the convention's portable home —
# the preamble IS the spec, so it travels with the project and no one consults
# another repo's wiki. Canonical discipline stays untouched on purpose: release is
# a rare event, and per-turn injection would spend tokens in every turn of every
# session to serve it (PO habit already carries the one WHEN line that fires at
# tag-cut time, which is the only part needed before the file is open).
#
# Lives at `<codeRoot>/docs/RELEASES.md` because the code consumes it — the
# updater parses it and consumers get it when they pull the code repo (contracts
# §Fixed paths meta/code split test: coupling, not subject matter). It is outside
# META_ALLOWLIST_DEFAULT, so the meta repo never claims it in either layout.
#
# Sectionless by construction: no line starts with `## `, so a fresh project keeps
# parsing to (None, None) — identical to having no file — and the update nudge
# stays silent instead of advertising a phantom version (T-393/T-456 contract).
# Kept in-script rather than as a config/ template: install.sh ships `scripts/prdt`
# as a single standalone file copy, so a sibling template would not be installed.
RELEASES_STUB = """# Releases

Version-by-version release notes for this project.

> **Format** — [Keep a Changelog](https://keepachangelog.com) style, adapted for prdt.
> - One `## <version>` section per shipped version, **newest first**. `<version>` is the
>   exact git tag string (`v1.4`) as the first token after `## ` — this is the anchor the
>   prdt updater parses, so keep it verbatim.
> - Optional ` — <title>` and date after the version token: `## v1.4 — release-notes (2026-07-22)`.
> - Group changes under `### Added` / `### Changed` / `### Fixed` / `### Removed` (omit empty groups).
> - **When**: written at release time. When you close a version, add its `## <version>` section
>   here in the same change that cuts the `v*` tag — never after the fact, never by a nightly job.
> - Everything above the first `## ` heading is preamble and is ignored by the parser.

<!-- No version shipped yet — the first `## <version>` section goes directly below. -->
"""


def scaffold_releases(root):
    """Drop the `<codeRoot>/docs/RELEASES.md` format stub when absent (T-453).
    Never touches an existing file — a project that brought its own release notes
    keeps them byte-for-byte. Best-effort: a scaffold write must not fail init."""
    fp = code_root(root) / "docs" / "RELEASES.md"
    try:
        if not fp.exists():
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(RELEASES_STUB, encoding="utf-8")
            note_docs_write(fp)
    except OSError:
        pass




def init_is_legacy_docs(root):
    """True when `root` already holds As-Is docs (`docs/{prd,tickets,artifacts,wiki}`)
    and no `docs/_shared/` — init then scaffolds the legacy shape instead of
    starting a second one beside it."""
    d = Path(root) / "docs"
    if (d / DOCS_SHARED).is_dir():
        return False
    return any((d / k).exists() for k in ("prd", "tickets", "artifacts", "wiki", "features", "design.md"))


def init_project(root, slug=None, version="v0.1", stage="define", interactive=True):
    """The one init module (§10) — GUI onboarding shares this via `prdt init --json`."""
    root = Path(root).resolve()
    if _inside_track_worktree(root):
        # T-1112: a track worktree is never a project of its own — `prdt init`
        # here (or bare `prdt`'s auto-init) would plant tracks/T-N/.prdt and a
        # ~/.claude.json trust entry for a temporary folder.
        sys.exit(f"prdt init: {root} is inside a track worktree (tracks/T-NNN) — a track is not a project. "
                 "Run prdt from the project root instead.")
    prdt = root / ".prdt"
    if os.path.islink(prdt):
        # T-905: before any read, mkdir or write — a `.prdt` link (to a dir or dangling) is never followed.
        sys.exit(f"prdt init: {prdt} is a symlink — not followed. Remove the link, then run `prdt init` again.")
    if (prdt / "po-state.json").exists():
        # Already initialized — no-op. The code `.gitignore` managed block was
        # retired (PRD §v1.3 설계 결정 2, T-377), so there is nothing to resync here.
        return {"status": "exists", "root": str(root)}
    if os.path.lexists(prdt) and not prdt.is_dir():
        sys.exit(f"prdt init: {prdt} is a file, not a directory — move or remove it, then run `prdt init` again.")
    slug = slug or root.name
    if interactive and sys.stdin.isatty():
        slug = input(f"project slug [{slug}]: ").strip() or slug
        version = prompt_version(version)
        ask_user_lang_once()
    prdt.mkdir(exist_ok=True)
    # Field-preserving config write (T-365): a partial project may already
    # carry config.json (e.g. meta.allowlist) — merge, never rebuild from
    # scratch (same contract as meta-git.ts writeMetaAllowlist).
    cfg = read_json(prdt / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    cfg["slug"] = cfg["slug"] if isinstance(cfg.get("slug"), str) and cfg["slug"] else slug
    cfg["created_at"] = cfg.get("created_at") or now_iso()
    cfg["surfaces"] = cfg.get("surfaces") if isinstance(cfg.get("surfaces"), dict) else {}
    meta = cfg.get("meta") if isinstance(cfg.get("meta"), dict) else {}
    if not (isinstance(meta.get("allowlist"), list)
            and all(isinstance(x, str) for x in meta.get("allowlist"))):
        meta["allowlist"] = list(META_ALLOWLIST_DEFAULT)
    cfg["meta"] = meta
    # v1.3 PHYSICAL layout (PRD §신규 init 레이아웃): a fresh project puts code under
    # `<root>/<code.dir>/` (git init lands there via init_meta_split's code_root()).
    # If the user brought their OWN repo at projectRoot (`.git` present), stay LEGACY
    # — physicalizing an existing repo is the explicit `prdt meta relocate` path, never
    # a silent init side effect (Non-goal: 물리 분리 강제 소급 없음). A partial project
    # that already declares code.dir keeps it.
    code_cfg = cfg.get("code") if isinstance(cfg.get("code"), dict) else None
    if code_cfg and isinstance(code_cfg.get("dir"), str) and code_cfg["dir"].strip():
        (root / code_cfg["dir"].strip()).mkdir(parents=True, exist_ok=True)
    elif not (root / ".git").exists():
        cfg["code"] = {"dir": CODE_DIR_DEFAULT}
        (root / CODE_DIR_DEFAULT).mkdir(parents=True, exist_ok=True)
    state_write(root, prdt / "config.json", json.dumps(cfg, indent=2) + "\n", mode=0o644)
    state_write(root, prdt / "po-state.json", json.dumps(
        {"schema_version": 1, "stage": stage, "version": version, "current_task": None},
        indent=2) + "\n")
    # T-1104 (T-1021 = E): a new project gets the product-first shape — `docs/_shared/`
    # + `docs/<slug>/` — even with one product. A project that already holds As-Is
    # docs (an unmigrated one being init'd) stays legacy: adding `_shared/` beside
    # them would be the half-migrated layout (T-1103 owns migrating it).
    if init_is_legacy_docs(root):
        wiki_dir = root / "docs" / "wiki"
        scaffold = ("docs/prd", "docs/tickets", "docs/artifacts", "docs/wiki")
    else:
        prod = product_dir_name(cfg["slug"])
        wiki_dir = root / "docs" / DOCS_SHARED / "wiki"
        scaffold = (f"docs/{prod}/prd", f"docs/{prod}/tickets", f"docs/{prod}/artifacts",
                    f"docs/{DOCS_SHARED}/wiki")
    for d in scaffold:
        (root / d).mkdir(parents=True, exist_ok=True)
    for f, head in (("inbox.md", "# Wiki inbox — 1-line memory_notes appends; curated at stage boundaries\n"),
                    ("log.md", "# Wiki log — append-only ritual/ingest/lint records\n")):
        fp = wiki_dir / f
        if not os.path.lexists(fp):
            state_write(root, fp, head)
            note_docs_write(fp)
    # Code-side release-notes stub (T-453) — after the config write above, so
    # code_root() resolves the layout this init just recorded.
    scaffold_releases(root)
    rebuild_index(root)
    # T-408: pre-accept Claude Code's trust dialog for projectRoot + codeRoot so
    # hooks/discipline apply on the very first session (config.json is written
    # above, so code_root resolves the split layout). Best-effort, never blocks.
    trust_accept_project(root)
    # Meta split last — the snapshot commit captures the whole fresh scaffold.
    meta_err = init_meta_split(root)
    # main-push block (T-481) — AFTER the split, which is what created the code
    # repo's `.git`. A new project is protected from birth; contracts §Git no
    # longer claims a block that nothing installed.
    prepush = ensure_prepush_hook(root)
    return {"status": "created", "root": str(root), "slug": slug,
            "version": version, "stage": stage,
            "meta_git": "ok" if meta_err is None else f"skipped: {meta_err}",
            "prepush": prepush["action"], "prepush_detail": prepush["detail"]}


def cmd_init(args):
    res = init_project(os.getcwd(), slug=args.slug, version=args.version,
                       interactive=not (args.yes or args.json))
    if args.json:
        print(json.dumps(res))
    elif res["status"] == "exists":
        print(f"already initialized: {res['root']}/.prdt")
    else:
        print(f"initialized {res['slug']} · {res['version']} · {res['stage']} at {res['root']}/.prdt")
        if str(res.get("meta_git", "ok")).startswith("skipped: "):
            print(f"prdt init: 메타 저장소(.prdt/meta.git)는 설정하지 않았어요 — {res['meta_git'][len('skipped: '):]}",
                  file=sys.stderr)


# ── wiki refs (T-448) ─────────────────────────────────────────────────────────
# `[ctx].wiki_refs` was recalled from memory, so in T-442 three dispatches went out
# with an empty array while the one page that would have stopped the incident
# (`machine:fact--qa-cua-vm`, "VM required") sat one lookup away — the PO never
# forgot a rule, it just never got a prompt to look. The `change_meta` the PO is
# already holding IS the query; this derives candidates from it.
#
# Matching is LEXICAL and nothing more: terms taken out of the file paths, the risk
# flags and the slug, kept only when they are rare across the wiki. Rarity is the
# whole precision mechanism — a term carried by most pages describes the project,
# not this change. What that cannot see (a page relevant by concept while sharing
# no wording) is a defined class, printed under every run, and is exactly the job
# left to the PO's judgment.
REFS_DF_CAP = 0.30        # term in >30% of pages → about the project, not the change
REFS_PHRASE_W = 1.0       # a whole path/flag ("po/habit.md", "test isolation") …
REFS_WORD_W = 0.6         # … outranks a fragment of one ("habit", "test")
REFS_TOP, REFS_RATIO, REFS_MIN_TERMS = 3, 0.5, 2
REFS_WORD = re.compile(r"[a-z0-9]+")
REFS_NOTE = ("matched on wording only (file paths · risk flags · slug). A page relevant by "
             "concept while sharing no wording — process/decision pages above all — cannot "
             "appear here; adding that one is your judgment, as is dropping any line above.")


def refs_terms(change_meta, slug):
    """{term: weight} — every mechanical term a `change_meta` yields.

    Paths give each suffix (`discipline/po/habit.md` → `po/habit.md` → `habit.md`)
    because a page cites the part it cares about, plus the basename's words. Flags
    give the whole flag both ways it is ever written (`test-isolation`, `test
    isolation`) plus its words. The slug gives its words."""
    terms = {}

    def add(t, phrase):
        t = t.strip().lower()
        if len(t) >= 3:
            terms[t] = max(terms.get(t, 0.0), REFS_PHRASE_W if phrase else REFS_WORD_W)

    for f in (change_meta.get("files") or []):
        segs = [s for s in re.split(r"[/\\]", str(f).strip()) if s and s not in (".", "..")]
        for i in range(len(segs)):
            add("/".join(segs[i:]), phrase=i < len(segs) - 1)
        if segs:
            for w in REFS_WORD.findall(re.sub(r"\.[a-z0-9]+$", "", segs[-1]).lower()):
                add(w, phrase=False)
    for fl in (change_meta.get("risk_flags") or []):
        fl = str(fl)
        add(fl, phrase="-" in fl)
        add(fl.replace("-", " "), phrase="-" in fl)
        for w in REFS_WORD.findall(fl.lower()):
            add(w, phrase=False)
    for w in REFS_WORD.findall(str(slug or "").lower()):
        add(w, phrase=False)
    return terms


def wiki_refs(pages, change_meta, slug):
    """Ranked candidates: [(score, page, [(term, weight), …])]. Both stores at once —
    the T-442 page lives in the machine store, so a project-only derivation would
    reproduce the very miss this exists to stop."""
    texts = [(pg, f"{pg['name'].split(':', 1)[-1]} {pg['title']} {pg['body']}".lower())
             for pg in pages]
    hits = {}
    # `max(1, …)`: on a young wiki 30% rounds below one page, which would filter
    # every term and report "no candidate" forever — silent, and worse than noise.
    df_cap = max(1, int(len(texts) * REFS_DF_CAP))
    for term, mult in refs_terms(change_meta, slug).items():
        matched = [pg["name"] for pg, text in texts if term in text]
        if not matched or len(matched) > df_cap:
            continue
        weight = math.log(len(texts) / len(matched)) * mult
        for name in matched:
            hits.setdefault(name, []).append((term, weight))
    scored = []
    for pg, _text in texts:
        ev = hits.get(pg["name"], [])
        if len(ev) >= REFS_MIN_TERMS:      # a lone weak term is a coincidence
            scored.append((sum(w for _, w in ev), pg, sorted(ev, key=lambda x: -x[1])))
    scored.sort(key=lambda r: (-r[0], r[1]["name"]))
    # a tail below half the leader is the "10 candidates" failure — the PO then
    # loads the whole list or discards the whole list, and both lose the signal.
    return [r for r in scored[:REFS_TOP] if r[0] >= scored[0][0] * REFS_RATIO] if scored else []


# ── wiki ──────────────────────────────────────────────────────────────────────

def require_root():
    root = find_project_root()
    if not root:
        sys.exit("no .prdt/ found — run `prdt init` at the project root first")
    return root


def cmd_index(args):
    """`prdt index rebuild` — the derived-index seam made visible as a command
    (T-674 slice 2c, design linkage §4): drop `.prdt/index.db` and re-derive
    every slice, `edges` included. Same primitive `wiki reindex`/`doctor`/
    `migrate` already call (`rebuild_index`) — this just names it for the one
    case none of those own: proving the table is derived, not hand-kept."""
    root = require_root()
    con, v, pages, mpages = rebuild_index(root)
    n = con.execute("SELECT COUNT(*) FROM edges").fetchone()[0]
    print(f"index rebuilt: {len(pages)} wiki pages + {len(mpages)} machine + {n} edges" +
          (f", {len(v)} ticket violations (see `prdt doctor`)" if v else ""))


def cmd_shared_state_guard(args):
    """`prdt _shared-state-guard <label>` — install.sh's own seam onto
    `live_dispatch_warning` (T-601). Not a project command (no `require_root`):
    install.sh's mirror write is machine-scoped (PRDT_HOME), not project-scoped,
    and runs from the repo checkout before any project directory is assumed.
    Single source of truth stays in `live_dispatch_warning`/
    `SHARED_DERIVED_STATE_WRITERS` — this is a thin CLI wrapper so a bash
    script (no forks allowed in the call-governor hook itself, but install.sh
    already hard-depends on python3) can reuse it instead of re-deriving the
    threshold or the counter filename shape a second time."""
    warn_live_dispatch(args.label)


def write_machine_index(mpages):
    """Regenerate the machine store's own index.md (skipped when the store does
    not exist yet — a reader of an absent store must not create it)."""
    mdir = machine_wiki_root()
    if mdir.is_dir():
        try:   # T-1079: a link planted at the machine index.md is refused, never written through
            state_write(mdir, mdir / "index.md", render_wiki_index(mpages, MACHINE_INDEX_HEADER),
                        create_dirs=False)
        except StateLinkError as e:
            print(f"warning: machine wiki {e.strerror} — machine index.md not regenerated",
                  file=sys.stderr)


def cmd_wiki(args):
    root = require_root()
    if args.action == "promote":
        return wiki_promote(root, args)
    if args.action == "reindex":
        warn_live_dispatch("wiki reindex")
        _con, v, pages, mpages = rebuild_index(root)
        write_machine_index(mpages)
        print(f"reindexed: {len(pages)} wiki pages + {len(mpages)} machine, tickets ok" +
              (f", {len(v)} ticket violations (see `prdt doctor`)" if v else ""))
    elif args.action == "search":
        if not args.query:
            sys.exit("usage: prdt wiki search <query>")
        q = " ".join(args.query)
        con = open_db(root)
        index_machine_wiki(con)
        rows = []
        if all(len(t) >= 3 for t in q.split()):
            try:
                rows = con.execute(
                    "SELECT name, title, snippet(wiki_fts, 2, '[', ']', '…', 12) FROM wiki_fts "
                    "WHERE wiki_fts MATCH ? ORDER BY rank LIMIT 10", (q,)).fetchall()
            except sqlite3.OperationalError:
                rows = []
        if not rows:  # short-token (trigram <3 chars) or no-hit fallback: LIKE scan
            like = f"%{q}%"
            rows = [(n, t, b[:80].replace("\n", " ")) for n, t, b in con.execute(
                "SELECT name, title, body FROM wiki_fts WHERE body LIKE ? OR title LIKE ? OR name LIKE ? LIMIT 10",
                (like, like, like))]
        for name, title, snip in rows:
            scope = ("  [machine wiki — this machine, any project on it]"
                     if name.startswith(MACHINE) else "")
            print(f"{name} — {title}{scope}\n    {snip}")
        if not rows:
            print("(no hits)")
    elif args.action == "refs":
        raw = " ".join(args.query).strip() or ("" if sys.stdin.isatty() else sys.stdin.read().strip())
        if not raw:
            sys.exit("usage: prdt wiki refs '<change_meta or [ctx] JSON>'   (or pipe it on stdin)")
        try:
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError("not an object")
        except (ValueError, TypeError) as e:
            sys.exit(f"prdt wiki refs: could not read that as JSON ({e}) — pass the `change_meta` "
                     "object, or the whole `[ctx]` object, verbatim")
        # the PO holds a `[ctx]` at dispatch time and a `change_meta` inside it;
        # taking either verbatim keeps this a copy, never a re-typing.
        cm = payload.get("change_meta") if isinstance(payload.get("change_meta"), dict) else payload
        cands = wiki_refs(scan_wiki(root) + scan_machine_wiki(), cm, payload.get("slug"))
        for _score, pg, ev in cands:
            scope = ("  [machine wiki — this machine, any project on it]"
                     if pg["name"].startswith(MACHINE) else "")
            print(f"{pg['name']} — {pg['title']}{scope}\n    matched: "
                  + " · ".join(t for t, _ in ev[:5]))   # the reason, at a glance
        if not cands:
            print("(no candidate — no page in either wiki shares wording with these files/flags/slug)")
        print(REFS_NOTE)
    elif args.action == "lint":
        warns = wiki_lint(root)
        for w in warns:
            print(f"⚠ {w}")
        print("wiki lint: clean" if not warns else f"wiki lint: {len(warns)} warning(s)")


# ── wiki promote (T-477) ──────────────────────────────────────────────────────
# Project wiki → machine wiki is a MOVE. The only route before this was a hand
# copy, which left the original behind (measured 2026-08-18: four duplicate
# pairs, one machine copy shallower than the source). The project side keeps a
# pointer — never the text — so there is one place to maintain it.
PROMOTE_NAME_BAD = re.compile(r"[/\\\s]|^\.|\.\.")
PROMOTE_POINTER_MARK = "기기 위키로 옮겼어요"
PROMOTE_NAME_MAX = 200   # bytes; `<name>.md` and the temp name stay under NAME_MAX (255)


def _promote_name_bad(name):
    """T-1079: one name rule for <page> and --as — non-empty, no separator,
    space, leading dot or `..`, short enough to be a file name."""
    return (not name or PROMOTE_NAME_BAD.search(name) is not None
            or len(name.encode("utf-8")) > PROMOTE_NAME_MAX)


def _display_path(p):
    try:
        return "~/" + str(Path(p).relative_to(Path.home()))
    except ValueError:
        return str(p)


def _promote_find_section(body, heading):
    """(start, end) line indexes of the section whose heading text is `heading`
    — from its heading line up to the next heading of the same or a shallower
    level. Fenced code is not scanned for headings. Returns a list so an
    ambiguous name is visible to the caller."""
    lines = body.split("\n")
    heads, fence = [], False
    for i, ln in enumerate(lines):
        if ln.lstrip().startswith("```"):
            fence = not fence
            continue
        m = None if fence else re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", ln)
        if m:
            heads.append((i, len(m.group(1)), m.group(2).strip()))
    out = []
    for k, (i, lvl, text) in enumerate(heads):
        if text != heading:
            continue
        end = len(lines)
        for j, l2, _t in heads[k + 1:]:
            if l2 <= lvl:
                end = j
                break
        out.append((i, end))
    return lines, out


def _promote_read_src(root, page):
    """T-1079: the project page's text, read without following a link —
    `docs/` and `docs/wiki/` walked with O_NOFOLLOW from a directory
    descriptor (`state_open_dir`), the page opened O_NOFOLLOW and checked
    regular by fstat. None when the page is absent; StateLinkError when any
    component is a link or not a plain file/directory (a cloned repository
    may plant `docs/wiki/x.md -> ~/elsewhere`)."""
    parts = ["docs", "wiki"] if docs_layout(root) == "legacy" else ["docs", DOCS_SHARED, "wiki"]
    fd, problem = state_open_dir(root, parts, create=False)
    if fd is None:
        where, kind = problem
        if kind == "symlink":
            raise StateLinkError(errno.ELOOP, f"{where} is a symlink — not followed")
        return None
    name = f"{page}.md"
    try:
        try:
            st = os.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            return None
        if stat.S_ISLNK(st.st_mode):
            raise StateLinkError(errno.ELOOP, f"docs/wiki/{name} is a symlink — not followed")
        if not stat.S_ISREG(st.st_mode):
            return None
        try:
            ffd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
        except OSError as e:
            if e.errno in (errno.ELOOP, errno.EMLINK):
                raise StateLinkError(errno.ELOOP, f"docs/wiki/{name} is a symlink — not followed") from e
            raise
        with os.fdopen(ffd, "r", encoding="utf-8") as fh:
            if not stat.S_ISREG(os.fstat(fh.fileno()).st_mode):
                return None
            return fh.read()
    finally:
        os.close(fd)


def wiki_promote(root, args):
    """`prdt wiki promote <page> [--section <heading>] [--as <machine-name>] [--yes]`.

    Moves one project page, or one named section of it, into the machine store
    and leaves a pointer on the project side. Never silent and never a merge:
    it always prints the plan first, refuses when the machine target exists,
    and writes only after a confirm (`--yes`, or `y` at a terminal prompt).
    One page per call — there is deliberately no batch mode."""
    if len(args.query) != 1:
        sys.exit("usage: prdt wiki promote <page> [--section <heading>] [--as <machine-name>] [--yes]")
    page = args.query[0]
    if page.startswith(MACHINE):
        sys.exit(f"prdt wiki promote: {page} is already a machine page — nothing to promote")
    # T-1079: <page> names a file inside docs/wiki/ — the same name rule as
    # --as, checked before anything is read, so `../../x` never leaves it.
    if _promote_name_bad(page):
        shown = page if len(page) <= 60 else page[:60] + "…"
        sys.exit(f"prdt wiki promote: `{shown}` is not a usable page name (empty, slash, space, "
                 f"leading dot, `..`, or over {PROMOTE_NAME_MAX} bytes) — nothing was read or written")
    src = docs_path(root, "wiki") / f"{page}.md"
    try:
        # lower(): on a case-insensitive volume (APFS) `INDEX` opens index.md
        text = None if page.lower() in ("index", "inbox", "log") else _promote_read_src(root, page)
    except StateLinkError as e:
        sys.exit(f"refused: {e.strerror} — promote reads and rewrites only a plain file "
                 "inside docs/wiki/. Nothing was read or written.")
    if text is None:
        sys.exit(f"prdt wiki promote: no project wiki page `{page}` (looked for docs/wiki/{page}.md)")
    target = args.as_name or page
    if _promote_name_bad(target) or target.lower() in ("index", "inbox", "log", *MACHINE_WIKI_RESERVED):
        shown = target if len(target) <= 60 else target[:60] + "…"
        sys.exit(f"prdt wiki promote: `{shown}` is not a usable page name (empty, slash, space, "
                 f"leading dot, `..`, over {PROMOTE_NAME_MAX} bytes; not index/inbox/log/feedback)")
    dest = machine_wiki_root() / f"{target}.md"
    fm, body = parse_frontmatter_text(text)
    if fm.get("promoted_to"):
        sys.exit(f"prdt wiki promote: docs/wiki/{page}.md is already a pointer to "
                 f"{fm['promoted_to']} — nothing to move")
    ref = MACHINE + target
    if dest.exists():
        sys.exit(f"refused: machine page {ref} already exists ({_display_path(dest)}). "
                 "Nothing was written — promote never overwrites or merges. Pick another "
                 f"name with `--as <name>`, or reconcile the two by hand and then delete "
                 f"the project copy.")
    for idx_path, label in ((src.parent / "index.md", "docs/wiki/index.md"),
                            (dest.parent / "index.md", f"machine wiki index ({_display_path(dest.parent / 'index.md')})")):
        if os.path.islink(idx_path):   # T-1079: the rebuild after the move would write through it
            sys.exit(f"refused: {label} is a symlink — promote rewrites both wiki indexes and "
                     "never follows a link. Nothing was written.")
    pointer_line = f"→ {PROMOTE_POINTER_MARK}: [[{ref}]] ({_display_path(dest)})"
    if args.section:
        full_lines, found = _promote_find_section(text, args.section)
        if not found:
            sys.exit(f"prdt wiki promote: no section headed `{args.section}` in docs/wiki/{page}.md")
        if len(found) > 1:
            sys.exit(f"prdt wiki promote: `{args.section}` heads {len(found)} sections in "
                     f"docs/wiki/{page}.md — ambiguous, nothing was written")
        a, b = found[0]
        moved = full_lines[a:b]
        while moved and not moved[-1].strip():
            moved.pop()
        if any(PROMOTE_POINTER_MARK in l for l in moved[1:3]):
            sys.exit(f"prdt wiki promote: section `{args.section}` is already a pointer — nothing to move")
        mtext = (f"---\ntitle: {args.section}\ntype: {fm.get('type') or page.split('--')[0]}\n"
                 f"status: live\nversion: \nlinks: []\n---\n\n" + "\n".join(moved) + "\n")
        new_lines = full_lines[:a + 1] + ["", pointer_line, ""] + full_lines[b:]
        ptext = "\n".join(new_lines)
        ptext = re.sub(r"\n{3,}", "\n\n", ptext)
        what = f"section `{args.section}` of docs/wiki/{page}.md ({len(moved)} lines)"
    else:
        moved = text.rstrip("\n").split("\n")
        mtext = text
        title = fm.get("title") or page
        ptext = (f"---\ntitle: {title}\ntype: {fm.get('type') or page.split('--')[0]}\n"
                 f"status: live\nversion: {fm.get('version') or ''}\npromoted_to: {ref}\n"
                 f"links: [{ref}]\n---\n\n# {title}\n\n{pointer_line}\n")
        what = f"whole page docs/wiki/{page}.md ({len(moved)} lines)"
    print(f"promote plan — {what}")
    print(f"  from : project wiki  docs/wiki/{page}.md")
    print(f"  to   : machine wiki  {ref}  ({_display_path(dest)})  [new page]")
    print(f"  left on the project side: {pointer_line}")
    if not args.yes:
        if sys.stdin.isatty():
            ok = input("move it now? [y/N] ").strip().lower() in ("y", "yes")
        else:
            ok = False
        if not ok:
            print("not confirmed — nothing was written. Re-run with --yes once the user has "
                  "confirmed this move.", file=sys.stderr)
            sys.exit(2)
    warn_live_dispatch("wiki promote")
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with open(dest, "x", encoding="utf-8") as fh:   # exclusive: a race never overwrites
            fh.write(mtext)
    except FileExistsError:
        sys.exit(f"refused: machine page {ref} appeared while promoting — nothing was written")
    try:
        state_write(root, src, ptext, create_dirs=False)   # T-1079: a link swapped in now is refused
    except OSError as e:
        dest.unlink()
        sys.exit(f"prdt wiki promote: could not rewrite the project page ({e}) — machine "
                 "page rolled back, nothing moved")
    note_docs_write(src, text, ptext)
    _con, _v, pages, mpages = rebuild_index(root)
    write_machine_index(mpages)
    print(f"promoted: {what} → {ref}")
    print(f"--- project side: docs/wiki/{page}.md ---\n{ptext.rstrip()}")
    print(f"--- machine side: {_display_path(dest)} ---\n{mtext.rstrip()}")
    print(f"indexes rebuilt: {len(pages)} project pages + {len(mpages)} machine pages")


# ── inbox (T-479) — one-line recommendations between projects on this machine ─
# One machine store, `$PRDT_HOME/inbox.md`, one line per recommendation naming
# the RECEIVING project's slug. A project never writes into another project's
# files: the sender appends here, the receiver's PO sees its own lines at
# session start (prdt-inbox-inject.sh) and decides each one — `adopt` or
# `decline` marks the line, it is then no longer delivered, and the marked line
# stays as the trace that refuses the same (to, text) being sent again. Nothing
# is applied anywhere: adopting is the receiving PO's own follow-up.
# Bounded: every write drops decided lines older than INBOX_DECIDED_KEEP_DAYS
# and undecided ones older than INBOX_OPEN_KEEP_DAYS (a project nobody opened in
# half a year); a future date counts as expired. Open lines are capped per
# addressee and per sender→addressee pair. A store that is not exactly what
# `prdt inbox` writes (bad UTF-8, a malformed line, a duplicate id) is corrupt:
# no write touches it and the hook delivers nothing. Deliberately not built: broadcast / no-addressee lines, replies
# or threads, a project registry, a live SendMessage nudge, any cross-project
# wiki — see T-479 outcome.
INBOX_LINE_RE = re.compile(
    r"^- (r-[0-9a-f]{8}) · to: (\S+) · from: (\S+) · sent: (\d{4}-\d{2}-\d{2}) · "
    r"(open|adopted \d{4}-\d{2}-\d{2}|declined \d{4}-\d{2}-\d{2}) · (.*)$")
INBOX_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
INBOX_TEXT_MAX = 300
INBOX_DECIDED_KEEP_DAYS = 90
INBOX_OPEN_KEEP_DAYS = 180
# Open lines are capped so one session start stays small: at most 10 waiting
# for one project, at most 3 of them from one sender. Worst case the hook
# renders 10 × 400 chars + its fixed preamble — see prdt-inbox.test.ts.
INBOX_OPEN_PER_ADDRESSEE = 10
INBOX_OPEN_PER_PAIR = 3
INBOX_HEADER_PROSE = "Written only by `prdt inbox`; one line per recommendation, addressed by project slug."
INBOX_HEADER = ("# prdt inbox — one-line recommendations between projects on this machine\n\n"
                + INBOX_HEADER_PROSE + "\n\n")


def inbox_path():
    return prdt_home() / "inbox.md"


def project_slug(root):
    """The name another project addresses this one by: the EXPLICIT `slug` in
    `.prdt/config.json`, else None. A directory name is never an address (two
    checkouts named `shared` would both answer to it, T-975); the session-start
    hook resolves it the same way."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    s = cfg.get("slug") if isinstance(cfg, dict) else None
    return s if isinstance(s, str) and s else None


def _inbox_slug_claimants(slug, root):
    """Distinct project roots on this machine that declare `slug`. The only
    machine-wide project knowledge prdt keeps is the `project_root` of the
    dispatch markers under `$PRDT_HOME/run/dispatches/` (no registry is added),
    so this sees THIS root plus every project that dispatched on this machine
    within the markers' retention (~24 h after a dispatch stops)."""
    roots = {os.path.realpath(root)}
    d = prdt_home() / "run" / "dispatches"
    if d.is_dir():
        for f in d.glob("*.json"):
            try:
                pr = (json.loads(f.read_text(encoding="utf-8")) or {}).get("project_root")
            except Exception:
                continue
            if isinstance(pr, str) and pr:
                roots.add(os.path.realpath(pr))
    return {r for r in roots if project_slug(r) == slug}


def _inbox_row_problem(r):
    """Why a parsed row could not have been written by `prdt inbox` (None = fine)."""
    for k in ("to", "from"):
        if not INBOX_SLUG_RE.fullmatch(r[k]):
            return f"row {r['id']} has an invalid `{k}` slug"
    for d in (r["sent"], r["decided"]):
        if d:
            try:
                datetime.strptime(d, "%Y-%m-%d")
            except ValueError:
                return f"row {r['id']} has an invalid date"
    t = r["text"]
    if not t or len(t) > INBOX_TEXT_MAX or t != " ".join(one_line(t).split()):
        return f"row {r['id']} has text no `prdt inbox send` could write"
    return None


def _inbox_read():
    """(rows, problem) — rows are dicts in file order. `problem` (None = clean)
    names why the store is corrupt: it does not decode as UTF-8, a line is
    neither header prose nor a well-formed row, or an id appears twice. A
    corrupt store yields NO rows and is never rewritten (`_inbox_load`); the
    session-start hook applies the same rules and then delivers nothing."""
    try:
        text = inbox_path().read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], None
    except UnicodeDecodeError as e:
        return [], f"is not valid UTF-8 (byte offset {e.start})"
    except OSError as e:
        return [], f"cannot be read ({e.strerror or type(e).__name__})"
    rows, seen = [], set()
    for n, ln in enumerate(text.split("\n"), 1):
        m = INBOX_LINE_RE.match(ln)
        if not m:
            if ln == "" or ln.startswith("# ") or ln == INBOX_HEADER_PROSE:
                continue
            return [], f"has a malformed line {n}"
        st = m.group(5)
        r = {"id": m.group(1), "to": m.group(2), "from": m.group(3), "sent": m.group(4),
             "state": st.split(" ")[0], "decided": st.split(" ")[1] if " " in st else "",
             "text": m.group(6)}
        bad = _inbox_row_problem(r)
        if bad:
            return [], f"line {n}: {bad}"
        if r["id"] in seen:
            return [], f"line {n}: id {r['id']} appears twice"
        seen.add(r["id"])
        rows.append(r)
    return rows, None


def _inbox_load():
    """Rows for a write — exits (refusing the write) when the store is corrupt."""
    rows, problem = _inbox_read()
    if problem:
        sys.exit(f"refused: the inbox store {inbox_path()} {problem} — it is left exactly as it is; "
                 "nothing was written. Repair or remove that file by hand.")
    return rows


def _inbox_render(r):
    st = r["state"] if r["state"] == "open" else f"{r['state']} {r['decided']}"
    return f"- {r['id']} · to: {r['to']} · from: {r['from']} · sent: {r['sent']} · {st} · {r['text']}"


def _inbox_expired(r, today):
    """A date in the future is expired too — a planted `sent: 2099-…` can never
    outlive the age bound. The session-start hook applies the same rule."""
    def age(d):
        return (today - datetime.strptime(d, "%Y-%m-%d").date()).days
    if age(r["sent"]) < 0 or (r["decided"] and age(r["decided"]) < 0):
        return True
    if r["state"] == "open":
        return age(r["sent"]) > INBOX_OPEN_KEEP_DAYS
    return age(r["decided"]) > INBOX_DECIDED_KEEP_DAYS


def _inbox_prune(rows, today):
    return [r for r in rows if not _inbox_expired(r, today)]


def _inbox_write(rows):
    p = inbox_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(p, INBOX_HEADER + "".join(_inbox_render(r) + "\n" for r in rows))


@contextlib.contextmanager
def _inbox_lock():
    p = prdt_home() / "inbox.md.lock"
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def cmd_inbox(args):
    """`prdt inbox [list]` · `send <project-slug> <text…>` · `adopt <id>` ·
    `decline <id>` — see the T-479 block above."""
    root = require_root()
    me = project_slug(root)
    today = datetime.now(timezone.utc).date()
    action = args.action or "list"
    if me is None:
        sys.exit("refused: this project has no `slug` in .prdt/config.json — the inbox addresses a project only by "
                 'an explicit slug (a directory name can collide); set `"slug": "<name>"` there. Nothing was read or written')
    for a in args.rest:
        try:
            a.encode("utf-8")
        except UnicodeEncodeError:
            sys.exit("refused: an argument is not valid UTF-8 text — nothing was read or written")
    if action == "list":
        rows, problem = _inbox_read()
        if problem:
            sys.exit(f"the inbox store {inbox_path()} {problem} — nothing is delivered from it "
                     "and no write will touch it. Repair or remove that file by hand.")
        mine = [r for r in rows if r["to"] == me and r["state"] == "open" and not _inbox_expired(r, today)]
        for r in mine:
            print(f"{r['id']} · from {r['from']} · {r['sent']} · {r['text']}")
        if not mine:
            print(f"(no open recommendation addressed to {me})")
        return
    if action == "send":
        if len(args.rest) < 2:
            sys.exit("usage: prdt inbox send <project-slug> <one-line recommendation>  "
                     "(a line always names ONE receiving project — there is no broadcast)")
        to, text = args.rest[0], " ".join(one_line(" ".join(args.rest[1:])).split())
        if not INBOX_SLUG_RE.fullmatch(me):
            sys.exit(f"refused: this project's slug `{safe_label(me, limit=40)}` is not a valid project slug "
                     "(letters, digits, `.`, `_`, `-`; ≤64) — fix `slug` in .prdt/config.json; nothing was sent")
        if not INBOX_SLUG_RE.fullmatch(to):
            sys.exit(f"refused: `{safe_label(to, limit=40)}` is not a project slug — name one receiving "
                     "project (its .prdt/config.json `slug`); there is no broadcast")
        for who, label in ((me, "this project's"), (to, "the addressee's")):
            if len(_inbox_slug_claimants(who, root)) > 1:
                sys.exit(f"refused: the slug `{safe_label(who, limit=40)}` ({label}) is declared by more than one project "
                         "on this machine, so the address is ambiguous — give each project its own `slug` in "
                         ".prdt/config.json; nothing was sent")
        if to == me:
            sys.exit(f"refused: {me} is this project — write it to your own docs/wiki/inbox.md instead")
        if not text:
            sys.exit("refused: empty recommendation")
        if len(text) > INBOX_TEXT_MAX:
            sys.exit(f"refused: {len(text)} chars — a recommendation is ONE line (≤{INBOX_TEXT_MAX}); "
                     "point at a file or ticket for the detail")
        rid = "r-" + hashlib.sha256(f"{to}\n{text}".encode("utf-8")).hexdigest()[:8]
        with _inbox_lock():
            rows = _inbox_prune(_inbox_load(), today)
            dup = next((r for r in rows if r["id"] == rid), None)
            if dup:
                why = ("is already waiting for it" if dup["state"] == "open"
                       else f"{dup['state']} it on {dup['decided']}")
                sys.exit(f"refused: the same line to {to} exists — {to} {why} ({rid}); not sent again")
            waiting = [r for r in rows if r["to"] == to and r["state"] == "open"]
            if len(waiting) >= INBOX_OPEN_PER_ADDRESSEE:
                sys.exit(f"refused: {to} already has {len(waiting)} open recommendations "
                         f"(cap {INBOX_OPEN_PER_ADDRESSEE}) — not sent until {to} decides some")
            if sum(1 for r in waiting if r["from"] == me) >= INBOX_OPEN_PER_PAIR:
                sys.exit(f"refused: {to} already has {INBOX_OPEN_PER_PAIR} open recommendations from {me} "
                         f"(cap {INBOX_OPEN_PER_PAIR}) — not sent until {to} decides one")
            rows.append({"id": rid, "to": to, "from": me, "sent": today.isoformat(),
                         "state": "open", "decided": "", "text": text})
            _inbox_write(rows)
        print(f"sent {rid} → {to}: {text}")
        print(f"{to}'s PO sees it on its next prompt (an open session) or at its next session start; it decides adoption there.")
        return
    if action in ("adopt", "decline"):
        if len(args.rest) != 1:
            sys.exit(f"usage: prdt inbox {action} <id>")
        rid = args.rest[0]
        with _inbox_lock():
            rows = _inbox_load()
            r = next((x for x in rows if x["id"] == rid), None)
            if not r or r["to"] != me:
                sys.exit(f"refused: no recommendation {safe_label(rid, limit=20)} addressed to {me}")
            if r["state"] != "open":
                sys.exit(f"{rid} was already {r['state']} on {r['decided']} — nothing changed")
            r["state"], r["decided"] = ("adopted" if action == "adopt" else "declined"), today.isoformat()
            _inbox_write(_inbox_prune(rows, today))
        print(f"{r['state']} {rid} (from {r['from']}): {r['text']}")
        print("no longer delivered at session start." + (
            " Adopting applied nothing — record it in docs/wiki/inbox.md or a ticket."
            if action == "adopt" else " The trace refuses the same line being sent again."))
        return


# ── feedback (T-534) — persona-behaviour complaints, counted across projects ──
# One machine ledger, `$PRDT_HOME/wiki/feedback.md`: one row per occurrence of
# a user's complaint about how a persona conducts itself, as captured in a
# ticket body of the project that records it. The count per persona/pattern
# crosses every project on this machine — persona habit is canonical, so a
# first occurrence elsewhere is the same habit's first occurrence. Every
# occurrence from the second on prints the trigger to the PO recording it; proposing the rule is
# that PO's (inject-edit → the user approves). This command writes the ledger
# and nothing else.
# The ledger is a reserved NON-page name in the machine store: every wiki
# surface skips it (`MACHINE_WIKI_RESERVED`), so no project's doctor, lint,
# search, refs, index, promote or Retro ever walks another project's rows for a
# verdict — rows are dated facts owned by the project that wrote them (T-526).
# Sameness is the PO's judgment, made by reusing a pattern key: a new key for a
# persona that already has keys is refused unless `--new-pattern`, and the
# refusal shows the existing keys with their words. Strict store, as inbox: a
# file that is not exactly what `prdt feedback` writes refuses every write.
# Deliberately not built: aging (a repeat months later must still count), an
# adopted/resolved state, fuzzy matching, a session-start hook, writing a row
# in another project's name.
FEEDBACK_PERSONAS = ("po", "designer", "developer", "qa")
FEEDBACK_PATTERN_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
FEEDBACK_TICKET_RE = re.compile(r"^T-[A-Za-z0-9-]{1,40}$")
FEEDBACK_LINE_RE = re.compile(
    r"^- (f-[0-9a-f]{8}) · persona: (po|designer|developer|qa) · pattern: (\S+) · project: (\S+) · "
    r"ticket: (\S+) · recorded: (\d{4}-\d{2}-\d{2}) · (.*)$")
FEEDBACK_QUOTE_MAX = 300
# A quote proves the capture only if it could not sit in the ticket body by
# chance: at least 2 words and 6 non-space characters. One word ("말", "말투")
# or a 1–5 character fragment matches almost any Korean ticket body; the
# shortest real complaint on record, "막 감성 챙기려는 말투 같다" (T-086), is
# 5 words / 11 characters, and a minimal one ("말투가 이상해") still passes.
FEEDBACK_QUOTE_MIN_WORDS = 2
FEEDBACK_QUOTE_MIN_CHARS = 6
FEEDBACK_TRIGGER_AT = 2
FEEDBACK_HEADER_PROSE = ("Written only by `prdt feedback record`; one row per occurrence of a user's complaint "
                         "about a persona's behaviour, quoted from the recording project's ticket.")
FEEDBACK_HEADER = ("# prdt feedback ledger — persona-behaviour complaints, counted across projects on this machine\n\n"
                   + FEEDBACK_HEADER_PROSE + "\n\n")


def feedback_path():
    return machine_wiki_root() / "feedback.md"


def _feedback_norm(text):
    return " ".join(one_line(text).split())


def _feedback_read():
    """(rows, problem) — same corruption rules as `_inbox_read`."""
    try:
        text = feedback_path().read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], None
    except UnicodeDecodeError as e:
        return [], f"is not valid UTF-8 (byte offset {e.start})"
    except OSError as e:
        return [], f"cannot be read ({e.strerror or type(e).__name__})"
    rows, seen = [], set()
    for n, ln in enumerate(text.split("\n"), 1):
        m = FEEDBACK_LINE_RE.match(ln)
        if not m:
            if ln == "" or ln.startswith("# ") or ln == FEEDBACK_HEADER_PROSE:
                continue
            return [], f"has a malformed line {n}"
        r = dict(zip(("id", "persona", "pattern", "project", "ticket", "recorded", "quote"), m.groups()))
        if not (FEEDBACK_PATTERN_RE.fullmatch(r["pattern"]) and INBOX_SLUG_RE.fullmatch(r["project"])
                and FEEDBACK_TICKET_RE.fullmatch(r["ticket"]) and r["quote"]
                and len(r["quote"]) <= FEEDBACK_QUOTE_MAX and r["quote"] == _feedback_norm(r["quote"])):
            return [], f"has a malformed line {n}"
        try:
            datetime.strptime(r["recorded"], "%Y-%m-%d")
        except ValueError:
            return [], f"has a malformed line {n} (date)"
        if r["id"] in seen:
            return [], f"line {n}: id {r['id']} appears twice"
        seen.add(r["id"])
        rows.append(r)
    return rows, None


def _feedback_load():
    rows, problem = _feedback_read()
    if problem:
        sys.exit(f"refused: the feedback ledger {feedback_path()} {problem} — it is left exactly as it is; "
                 "nothing was written. Repair or remove that file by hand.")
    return rows


def _feedback_render(r):
    return (f"- {r['id']} · persona: {r['persona']} · pattern: {r['pattern']} · project: {r['project']} · "
            f"ticket: {r['ticket']} · recorded: {r['recorded']} · {r['quote']}")


@contextlib.contextmanager
def _feedback_lock():
    p = machine_wiki_root() / "feedback.md.lock"
    note_home_write(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def _feedback_tally(rows):
    n = len(rows)
    k = len({r["project"] for r in rows})
    return (f"{n} occurrence{'s' if n != 1 else ''} across {k} project{'s' if k != 1 else ''}")


def _feedback_patterns(rows):
    """{(persona, pattern): [rows]} in first-seen order."""
    out = {}
    for r in rows:
        out.setdefault((r["persona"], r["pattern"]), []).append(r)
    return out


def _feedback_row_line(r):
    return f"  {r['project']} · {r['ticket']} · {r['recorded']} · \"{r['quote']}\""


def cmd_feedback(args):
    """`prdt feedback record <persona> <pattern> --ticket T-NNN --quote '<verbatim>' [--new-pattern]`
    · `prdt feedback list [<persona>]` — see the T-534 block above."""
    root = require_root()
    for a in [*args.rest, args.ticket or "", args.quote or ""]:
        try:
            a.encode("utf-8")
        except UnicodeEncodeError:
            sys.exit("refused: an argument is not valid UTF-8 text — nothing was read or written")
    action = args.action or "list"
    if action == "list":
        if len(args.rest) > 1 or (args.rest and args.rest[0] not in FEEDBACK_PERSONAS):
            sys.exit(f"usage: prdt feedback list [{'|'.join(FEEDBACK_PERSONAS)}]")
        rows, problem = _feedback_read()
        if problem:
            sys.exit(f"the feedback ledger {feedback_path()} {problem} — no write will touch it. "
                     "Repair or remove that file by hand.")
        pats = {k: v for k, v in _feedback_patterns(rows).items() if not args.rest or k[0] == args.rest[0]}
        for (persona, pattern), rs in pats.items():
            print(f"{persona}/{pattern} · {_feedback_tally(rs)}")
            for r in rs:
                print(_feedback_row_line(r))
        if not pats:
            print("(no recorded persona feedback)")
        return
    # record
    if len(args.rest) != 2 or not args.ticket or not args.quote:
        sys.exit("usage: prdt feedback record <persona> <pattern> --ticket T-NNN --quote '<the user's words, "
                 "verbatim from that ticket>' [--new-pattern]")
    persona, pattern = args.rest
    if persona not in FEEDBACK_PERSONAS:
        sys.exit(f"refused: `{safe_label(persona, limit=20)}` is not a persona ({' · '.join(FEEDBACK_PERSONAS)})")
    if not FEEDBACK_PATTERN_RE.fullmatch(pattern):
        sys.exit(f"refused: `{safe_label(pattern, limit=50)}` is not a pattern key "
                 "(lowercase letters, digits, `-`; 2–48 chars)")
    me = project_slug(root)
    if me is None or not INBOX_SLUG_RE.fullmatch(me):
        sys.exit("refused: this project has no valid `slug` in .prdt/config.json — a row names its project by "
                 "that slug; set `\"slug\": \"<name>\"` there. Nothing was written")
    if len(_inbox_slug_claimants(me, root)) > 1:
        sys.exit(f"refused: the slug `{me}` is declared by more than one project on this machine — give each "
                 "project its own `slug` in .prdt/config.json; nothing was written")
    tid = args.ticket
    tpath = None
    if FEEDBACK_TICKET_RE.fullmatch(tid):
        tpath = next((p for row, p, _ in (scan_tickets(root) or []) if row["id"] == tid and p.stem == tid), None)
    if tpath is None:
        sys.exit(f"refused: no ticket `{safe_label(tid, limit=40)}` in this project — the occurrence is recorded "
                 "against the ticket whose body holds the user's words")
    quote = _feedback_norm(args.quote)
    if not quote or len(quote) > FEEDBACK_QUOTE_MAX:
        sys.exit(f"refused: the quote is empty or over {FEEDBACK_QUOTE_MAX} chars — quote the complaint itself")
    if (len(quote.split()) < FEEDBACK_QUOTE_MIN_WORDS
            or len(quote.replace(" ", "")) < FEEDBACK_QUOTE_MIN_CHARS):
        sys.exit(f"refused: the quote is too short to prove the capture — quote the complaint as a phrase "
                 f"(at least {FEEDBACK_QUOTE_MIN_WORDS} words and {FEEDBACK_QUOTE_MIN_CHARS} non-space characters)")
    _fm, tbody = parse_frontmatter(tpath)
    if quote not in _feedback_norm(tbody):
        sys.exit(f"refused: that quote is not in the body of {tpath.relative_to(root)} verbatim — record the user's "
                 "own words as the ticket body holds them (write them into the ticket first if they are not there); "
                 "frontmatter does not count")
    rid = "f-" + hashlib.sha256(f"{persona}/{pattern}/{me}/{tid}".encode("utf-8")).hexdigest()[:8]
    with _feedback_lock():
        rows = _feedback_load()
        pats = _feedback_patterns(rows)
        if any(r["id"] == rid for r in rows):
            rs = pats[(persona, pattern)]
            print(f"already recorded: {persona}/{pattern} · {me} · {tid} ({rid}) — count unchanged, {_feedback_tally(rs)}")
            return
        others = [(k, v) for k, v in pats.items() if k[0] == persona and k[1] != pattern]
        if (persona, pattern) not in pats and others and not args.new_pattern:
            lines = [f"refused: `{pattern}` is a new pattern for {persona}, which already has these — if this "
                     "complaint is the same behaviour, record it under that key; if it is genuinely another, "
                     "pass --new-pattern. Nothing was written."]
            for (_p, k), rs in others:
                lines.append(f"  {persona}/{k} · {_feedback_tally(rs)} · first: {rs[0]['project']} · {rs[0]['ticket']} · "
                             f"\"{rs[0]['quote']}\"")
            sys.exit("\n".join(lines))
        row = {"id": rid, "persona": persona, "pattern": pattern, "project": me, "ticket": tid,
               "recorded": datetime.now(timezone.utc).date().isoformat(), "quote": quote}
        rows.append(row)
        p = feedback_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, FEEDBACK_HEADER + "".join(_feedback_render(r) + "\n" for r in rows))
    rs = pats.get((persona, pattern), []) + [row]
    if len(rs) < FEEDBACK_TRIGGER_AT:
        print(f"recorded {rid}: {persona}/{pattern} · {me} · {tid} — 1 occurrence; the trigger fires "
              f"at {FEEDBACK_TRIGGER_AT}, no proposal (one occurrence is an inbox line, not a rule)")
        return
    print(f"recorded {rid}: {persona}/{pattern} · {me} · {tid}")
    print(f"recurrence trigger — {persona}/{pattern}: {_feedback_tally(rs)}")
    for r in rs:
        print(_feedback_row_line(r))
    print("Proposing a rule for this is the PO's next step: quadrant + persona + a line drafted by designer "
          "inject-edit, put to the user — written only after the user confirms. This command wrote only the ledger.")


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
        by_name = {p["name"]: p for p in pages}
        return pages, lambda pg, l: (l in by_name, by_name.get(l))
    by_path = {p["path"]: p for p in pages}
    views = {}

    def view(p):
        if p not in views:
            views[p] = {x["name"]: x for x in scan_wiki(root, p)}
        return views[p]

    def resolve(pg, l):
        pfx, sep, rest = l.partition(":")
        if sep and pfx in prods:
            hit = view(pfx).get(rest)
        else:
            hit = view(_product_from_docs_path(root, pg["path"], prods) or prods[0]).get(l)
        return (hit is not None, by_path.get(hit["path"]) if hit else None)
    return pages, resolve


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
    mach_by_name = {p["name"]: p for p in scan_machine_wiki()}
    inbound = set()
    for pg in pages:
        for l in pg["links"]:
            if l.startswith(MACHINE):
                if l not in mach_by_name:
                    warns.append(f"wiki: [[{l}]] referenced from {pg['name']} does not "
                                 f"exist (machine wiki)")
                continue
            found, tgt = resolve(pg, l)
            if tgt is not None:
                inbound.add(tgt["path"])
            if not found:
                warns.append(f"wiki: [[{l}]] referenced from {pg['name']} does not exist")
    for pg in pages:
        if pg["status"] == "live" and pg["path"] not in inbound and not pg["links"]:
            warns.append(f"wiki: orphan page {pg['name']} (no links in or out)")
        for l in pg["links"]:
            tgt = mach_by_name.get(l) if l.startswith(MACHINE) else resolve(pg, l)[1]
            if tgt and tgt["status"] == "superseded" and pg["status"] == "live":
                warns.append(f"wiki: live page {pg['name']} references superseded [[{l}]]")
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
        for p in sorted(wiki_dir.glob("*.md")):
            subj, claim = _wiki_single_site_tokens(p)
            if subj and claim:
                sites.append((p.stem, p, subj, claim))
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
    if len(pages) > CAPS["machine_wiki_pages"]:
        warns.append(f"machine wiki: {len(pages)} pages (budget ~{CAPS['machine_wiki_pages']}) — "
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


# ── statusline registration (T-500) ────────────────────────────────────────────
# install.sh §6 preserves any existing `statusLine` (ours or a custom one) by
# default and only ever logs one install-time line about it — nothing re-checks
# after that, so a machine that diverged once (something else already
# registered when install.sh first ran) stays diverged forever with zero
# ongoing signal. This is the same silent-registration class as T-445 (roster
# drift) and T-498 (a misspelled hook event accepted with no warning): the only
# fix is a standing doctor check, not a better one-time install message.
#
# Four states, per the ticket's acceptance:
#   healthy   — registered, pointing at $PRDT_HOME/bin/statusline-prdt.sh, and
#               that file exists + is executable.
#   absent    — no statusLine registered anywhere reachable for this project.
#   not-prdt  — a statusLine IS registered, but it points at something else
#               (vanilla Claude's, or a real custom one) — never clobbered
#               here; the repair this prints is an explicit, hand-run command,
#               never an automatic rewrite (ticket's last acceptance line).
#   broken    — registered AT the prdt path, but the file there is missing or
#               not executable (a half-finished install, a chmod that didn't
#               stick, a $PRDT_HOME move).
#
# Project-level coverage: `.claude/settings.local.json` and `.claude/settings.json`
# in the project silently outrank the user-level registration install.sh writes
# (~/.claude/settings.json) — a reporter that only read the user level would be
# narrower than the thing it reports on, the exact defect the two prior tickets
# this round shipped (and had to fix) once each. Checked at BOTH projectRoot and
# codeRoot when the project is physically split (v1.3 #4): T-408 measured that
# Claude Code's trust dialog is keyed by exact cwd and covers both roots
# independently, so a developer session opened at either is equally real, and a
# check anchored to only one would again be narrower than what it reports on.

def statusline_prdt_path():
    """Where install.sh mirrors the prdt statusline script (§1) and the only
    path a HEALTHY registration may point at."""
    return prdt_home() / "bin" / "statusline-prdt.sh"


def prdt_repo_from_env():
    """PRDT_REPO out of $PRDT_HOME/prdt.env (written by install.sh §2) — the one
    place an installed machine still remembers where its own installer source
    lives, so a repair line can name install.sh by an ABSOLUTE path rather than
    assume the reader's cwd. None when the file/key is absent (never raises —
    same posture as the rest of doctor)."""
    try:
        text = (prdt_home() / "prdt.env").read_text(encoding="utf-8")
    except OSError:
        return None
    for line in text.splitlines():
        if line.startswith("PRDT_REPO="):
            v = line.split("=", 1)[1].strip()
            return v or None
    return None


def _statusline_install_cmd(flag=""):
    """The exact, copy-pasteable install.sh invocation, or None when
    PRDT_REPO isn't known (the common case still requires an install to
    exist at all, but prdt.env can be missing/stripped of that one line).

    B2: this used to return a fallback string in that case that mixed
    human-readable parenthetical text INSIDE what every call site then
    wrapped in backticks as if it were a runnable command — e.g. `install.sh
    --statusline  (PRDT_REPO not found in ... — locate install.sh in the
    prdt repo checkout)`. A real shell raises a syntax error on the literal
    `(` in that string the moment anyone actually runs it, and the test
    suite never caught it because its harness always seeds PRDT_REPO (see
    `seedMachine()` in prdt-doctor-statusline.test.ts) — this path was
    unreachable in tests. Returning None instead forces every caller to
    branch explicitly rather than silently embedding a broken string in a
    warning line; use `_statusline_repair_phrase` below for the common
    'repair (...): `cmd`' shape."""
    repo = prdt_repo_from_env()
    if repo:
        return f"{repo}/scripts/install.sh{(' ' + flag) if flag else ''}"
    return None


def _statusline_repair_phrase(desc, flag=""):
    """'repair (<desc>): `<install.sh invocation>`' — the shape almost every
    non-healthy statusline warning ends on — or, when `_statusline_install_cmd`
    can't determine the command (PRDT_REPO missing from prdt.env), a plain
    English statement saying so and what to do instead (B2), never a
    command-shaped string a real shell would choke on. `desc` may be "" for
    the bare "repair: `cmd`" phrasing this ticket's acceptance names."""
    cmd = _statusline_install_cmd(flag)
    prefix = f"repair ({desc})" if desc else "repair"
    if cmd is not None:
        return f"{prefix}: `{cmd}`"
    return (f"{prefix} — doctor could not determine the exact command (PRDT_REPO not "
            f"found in {prdt_home()}/prdt.env) — locate install.sh in the prdt repo "
            f"checkout and run it there"
            f"{(' with ' + flag) if flag else ''}")


def _statusline_command(settings):
    """Raw `statusLine.command` string out of a parsed settings dict, or None
    (kind "malformed" — missing/non-string `command`, e.g. D1's bare-string
    or no-`command`-key shapes).

    N1/B1 history: an empty or whitespace-only string used to be rejected
    HERE too (`not cmd.strip()`), so it never even reached kind "cmd". That
    guard is now dead: B1 moved the blank/unresolvable-value boundary into
    `statusline_classify` itself — a present, non-blank raw string that
    still tokenizes to no real executable (a blank command included: `""`
    tokenizes to one empty-string token, `"   "` tokenizes to zero tokens)
    returns "malformed" there and routes through the exact same
    `_statusline_malformed_warning` this guard used to reach by a different
    path — byte-identical message, so removing the guard changes nothing
    observable. Kept as a blank string returned here (not rejected) so kind
    "cmd" always means "the value was a string, unconditionally" and B1's
    boundary is the ONE place that decides usable vs. not."""
    if not isinstance(settings, dict):
        return None
    sl = settings.get("statusLine")
    cmd = sl.get("command") if isinstance(sl, dict) else None
    if not isinstance(cmd, str):
        return None
    return cmd


class _StatuslineUnparseable(Exception):
    """N2: raised by `_statusline_command_exe` when `shlex.split` cannot parse
    the raw command at all (unbalanced quoting). The old fallback here —
    `cmd_raw.strip().strip('"').split()` — guessed a token out of the damaged
    string, and on two natural damage shapes (a trailing unterminated quote
    after the path; a leading quote with the closing one truncated) that
    guess can accidentally recover the real prdt path as its first token,
    so a value doctor cannot actually parse gets reported healthy — the
    check goes silent on exactly the kind of damage it exists to catch. A
    value we cannot parse is not evidence of health (same rule D1 settled
    for a present-but-unusable value: where the two directions differ,
    warn), so this must propagate as its own outcome rather than being
    swallowed into a guessed token."""


def _statusline_command_exe(cmd_raw):
    """The executable token out of a statusLine command string, tokenized the
    way a shell would (D3) rather than split on whitespace. install.sh (and
    Claude Code itself, measured live: this machine's own
    ~/.claude/settings.json) stores the value with the executable wrapped in a
    literal pair of escaped quotes baked INTO the JSON string —
    `"\\"/path\\""` — so the parsed Python string starts and ends with a real
    `"` character. A plain `.split()` on that string cuts a PRDT_HOME path
    containing a space at the first whitespace token even though the quoting
    marks it as one path — a correctly-registered machine judged not-prdt
    forever, and the repair doctor prints never changes anything because the
    registration was already correct (D3, measured repro: PRDT_HOME with a
    space). `shlex.split` parses the quoting the way a POSIX shell would
    instead, so a quoted path with an internal space stays one token. A real
    custom statusLine may carry arguments after the executable; only the
    first token is taken, same convention `hook_registration_warnings` uses
    for hook commands above.

    Raises `_StatuslineUnparseable` (N2) on unbalanced quoting rather than
    guessing a token via a naive fallback split — see that class's docstring
    for why a guess here is worse than surfacing the failure."""
    if not cmd_raw:
        return None
    try:
        tok = shlex.split(cmd_raw)
    except ValueError:
        raise _StatuslineUnparseable(cmd_raw)
    return tok[0] if tok else None


def statusline_classify(cmd_raw, anchor=None):
    """(state, exe_path) for one statusLine command string already known to be
    present and well-formed (the "cmd" kind from `_statusline_layer_state`).
    state is one of "malformed" / "healthy" / "not-prdt" / "broken" /
    "unparseable" (N2: `shlex.split` could not tokenize the raw command at
    all — exe_path is None for this one, same as "malformed", but it must
    never be CONFUSED with "absent": the key is present and has a value, we
    simply cannot read it, which is not evidence of health either).

    B1 (the classification boundary): "absent" must mean exactly one thing
    everywhere in this check — the `statusLine` key is not present in a
    settings file at all (`_statusline_layer_state`'s "no-opinion" kind, the
    only path that ever reaches `_statusline_state_warning("absent", ...)`).
    This function is only ever called on a value `_statusline_layer_state`
    already classified "cmd" — the key IS present and its raw string is
    non-blank — so nothing in here may return "absent" no matter how the
    value fails to resolve to a real executable. `shlex.split` can still
    tokenize a present, non-blank string down to an empty first token (a
    bare quote pair — `'""'`, `"''"` — tokenizes to one token, the empty
    string) or no tokens at all; that is a malformed VALUE, exactly the same
    "key present, unusable" bucket `_statusline_layer_state`'s own
    "malformed" kind covers for a missing/non-string `command` (D1), not a
    missing key. Four rounds of shape-specific patches here (blank string,
    whitespace-only, unbalanced quoting) each blocked one input shape while
    this boundary kept relabeling "no executable could be extracted" as "the
    key is absent" for whatever shape they missed — the fix is this
    boundary, once, for the whole input CLASS: any value this function
    cannot resolve to an executable returns "malformed", never "absent".
    See the module-comment above for what each state means and how it is
    repaired.

    `anchor`: directory a RELATIVE registered path resolves against. Decision
    (D4): anchor at the project root the check is running for — matching
    Claude Code's own session cwd (a session's hooks run with PWD == session
    cwd per docs/wiki/fact--claude-hooks.md, and the statusLine command is the
    same kind of harness-spawned process) — rather than doctor's OWN process
    cwd, which can be an arbitrary nested subdirectory under the project and
    previously made a relative registration judge differently run to run.
    None only when no project root applies; a relative path then resolves
    against doctor's own cwd (undocumented, but no worse than before).

    `~/...` and `$VAR/...` are expanded first (D4) so a hand-written
    registration using either form is judged by the same rule as a plain
    absolute path — both used to be misjudged not-prdt even when they pointed
    exactly at the prdt statusline."""
    try:
        exe = _statusline_command_exe(cmd_raw)
    except _StatuslineUnparseable:
        return "unparseable", None
    if not exe:
        return "malformed", None
    exe = os.path.expandvars(os.path.expanduser(exe))
    target = statusline_prdt_path()
    p = Path(exe)
    if not p.is_absolute() and anchor is not None:
        p = Path(anchor) / p
    try:
        is_prdt = p.resolve() == target.resolve()
    except OSError:
        is_prdt = str(p) == str(target)
    if not is_prdt:
        return "not-prdt", exe
    # target, not p/exe: is_prdt already proves they resolve to the same
    # place, and target is always absolute — sidesteps re-deriving existence
    # from a possibly-relative exe string against whatever cwd happens to be
    # live at check time (the same class of bug D4 fixes above).
    if not (target.is_file() and os.access(target, os.X_OK)):
        return "broken", exe
    return "healthy", exe


def _statusline_layer_state(path):
    """Everything one settings file has to say about statusLine, teasing apart
    three things a single None from `read_json` used to conflate (D1/D2):

      - "no-opinion": the file doesn't exist, or parses as a JSON object with
        no `statusLine` key at all. Falls through to the next layer down.
      - "corrupt": the file EXISTS but isn't parseable JSON (or isn't a JSON
        object) — a different, worse problem than "nothing registered": the
        content is simply unknown. For the user-level file this matters
        operationally too (D2) — `install.sh --statusline`'s jq merge cannot
        even parse this file, so the "absent" repair doctor used to print
        here never converges; it must be named and repaired differently.
      - "malformed": a `statusLine` key IS present but its value can't be
        read as a usable command (bare string, object with no/non-string
        `command`). Per Claude Code's documented per-key shallow merge, a
        higher layer overrides the same-named key at a lower layer purely by
        being SET — so this key's mere PRESENCE shadows whatever is
        registered below it, even though the value itself is unusable (D1).
        DECISION: this always warns rather than silently falling through.
        The alternative — treating a malformed-but-present key as
        "no-opinion" — is exactly the false negative D1 reported: a dead
        statusline with a healthy layer sitting unreachable underneath it,
        and doctor silent. [Residue: Claude Code's own live behavior on this
        exact malformed shape is undocumented and could not be
        render-verified on this machine (headless, sandbox HOME can't log
        in) — where the two possible readings differ, this takes the one
        that WARNS, never the one that stays silent. Same note in T-500's
        `## Outcome`.]

    Returns (kind, raw_cmd) — raw_cmd is only ever non-None for kind == "cmd"."""
    p = Path(path)
    if not p.is_file():
        return "no-opinion", None
    try:
        text = p.read_text(encoding="utf-8")
    except OSError:
        return "no-opinion", None
    try:
        settings = json.loads(text)
    except ValueError:
        return "corrupt", None
    if not isinstance(settings, dict):
        return "corrupt", None
    if "statusLine" not in settings:
        return "no-opinion", None
    cmd = _statusline_command(settings)
    if cmd is None:
        return "malformed", None
    return "cmd", cmd


def _statusline_project_override(root_dir):
    """(layer_path, kind, raw_cmd) for the first of settings.local.json /
    settings.json under root_dir/.claude that has an OPINION (local wins per
    Claude Code's own documented precedence) — kind is "corrupt" / "malformed"
    / "cmd", never "no-opinion" when layer_path is not None. (None, None,
    None) means neither file has any opinion at all, and the caller falls
    through to the user-level file."""
    for name in ("settings.local.json", "settings.json"):
        p = Path(root_dir) / ".claude" / name
        kind, cmd = _statusline_layer_state(p)
        if kind != "no-opinion":
            return p, kind, cmd
    return None, None, None


def _statusline_state_warning(state, exe, source, is_project, project_root=None):
    """One warning line for a non-healthy state at one source file, or None for
    healthy. Every branch names the exact repair command per the ticket's
    acceptance; project-level "not-prdt" is the one case install.sh cannot
    repair (it never touches project files) — that line prints an explicit,
    hand-run jq command instead of inventing a second silent-clobber path."""
    target = statusline_prdt_path()
    if state == "healthy":
        return None
    if state == "absent":
        return (f"statusline: not registered anywhere for this project (no statusLine in "
                f"{source}, and no project-level override) — "
                f"{_statusline_repair_phrase('', '--statusline')}")
    if state == "unparseable":
        # N2: shlex couldn't tokenize the raw command at all (unbalanced
        # quoting) — never treat that as evidence of health. Same repair
        # split as "not-prdt": project-level files are never touched by
        # install.sh, so only an explicit hand-run jq command converges there.
        if is_project:
            return (f"statusline: {source} statusLine command could not be parsed (unbalanced "
                     f"quoting) — doctor cannot tell whether this project-level entry is the "
                     f"prdt statusline or something else, and an unparseable value is not "
                     f"evidence of health — repair (explicit, edits only this file): "
                     f"`t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" && mv \"$t\" {source}`")
        return (f"statusline: {source} statusLine command could not be parsed (unbalanced "
                f"quoting) — doctor cannot tell whether it points at the prdt statusline "
                f"({target}) or something else, and an unparseable value is not evidence of "
                f"health — {_statusline_repair_phrase('force re-registers, overwrites the current entry', '--statusline')}")
    if state == "not-prdt":
        if is_project:
            return (f"statusline: {source} statusLine points at {exe} — this project-level "
                     f"entry silently wins over any user-level prdt registration for sessions "
                     f"opened at {project_root} — repair (explicit, edits only this file): "
                     f"`t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" && mv \"$t\" {source}`")
        return (f"statusline: {source} statusLine points at {exe} — not the prdt statusline "
                f"({target}) — {_statusline_repair_phrase('explicit force, overwrites the current entry', '--statusline')}")
    # broken: registered AT the prdt path, but the file is missing/not executable
    reason = "missing" if not target.exists() else "not executable"
    return (f"statusline: {source} statusLine points at the prdt statusline path ({exe}), but "
            f"that file is {reason} — {_statusline_repair_phrase('re-mirrors + chmods it')}")


def _statusline_corrupt_warning(source, is_project):
    """D2: the file exists but isn't parseable JSON (or isn't a JSON object) —
    reported as its own state, distinct from "absent", because the repair for
    "absent" (`install.sh --statusline`) does not converge here: its jq merge
    step cannot even parse this file (rc=1), so printing that command alone
    repeats the same warning forever. Project-level files are never touched by
    install.sh at all (same posture as the not-prdt project branch), so that
    repair is hand-editing either way; only the user-level file gets a repair
    that reaches all the way to healthy in one line."""
    if is_project:
        return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a "
                f"statusLine is registered here (this is \"corrupt\", not \"absent\"); project "
                f"files are never touched automatically — hand-repair the JSON, or if it isn't "
                f"recoverable, move it aside: `mv {source} {source}.corrupt-$(date +%s)`")
    install_cmd = _statusline_install_cmd('--statusline')
    # N3: a plain `cp {source} {source}.bak` overwrites an existing .bak
    # unrecoverably (the corrupt file itself survives either way, but a prior
    # backup does not) — walk .bak, .bak.1, .bak.2, ... until an unused name
    # is found, same one-line copy-pasteable shape as the rest of this repair.
    backup = (f"b={source}.bak; n=1; while [ -e \"$b\" ]; do b={source}.bak.$n; "
              f"n=$((n+1)); done; cp {source} \"$b\"")
    reset = f"{backup} && echo '{{}}' > {source}"
    if install_cmd is None:
        # B2: install_cmd unknown (PRDT_REPO missing from prdt.env) — the old
        # code still spliced it into TWO backtick-wrapped spots below (a
        # prose reference and the tail of a compound `&&` chain) regardless,
        # so the broken fallback text corrupted both. State plainly instead:
        # doctor can still hand over the runnable reset-and-backup half, but
        # not the registration half.
        return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a statusLine "
                f"is registered here (this is \"corrupt\", not \"absent\"), and install.sh's "
                f"settings merge (jq) fails to parse this file as-is (rc=1) without fixing it, so "
                f"repair needs two steps: reset the file first (backup picks an unused name so it "
                f"never clobbers an existing .bak): `{reset}` — then register, but doctor could not "
                f"determine the exact command (PRDT_REPO not found in {prdt_home()}/prdt.env) — "
                f"locate install.sh in the prdt repo checkout and run it there with --statusline")
    return (f"statusline: {source} is not valid JSON — doctor cannot tell whether a statusLine "
            f"is registered here (this is \"corrupt\", not \"absent\"), and `{install_cmd}`'s "
            f"settings merge (jq) fails to parse this file as-is (rc=1) without fixing it, so "
            f"that command alone never converges — reset the file first, then register (backup "
            f"picks an unused name so it never clobbers an existing .bak): "
            f"`{reset} && {install_cmd}`")


def _statusline_malformed_warning(source, is_project, project_root=None):
    """D1: a `statusLine` key IS present but its value can't be read as a
    usable command. See the DECISION note in `_statusline_layer_state` for why
    this always warns rather than falling through, and the residue note about
    Claude Code's unverified live behavior on this shape."""
    if is_project:
        return (f"statusline: {source} has a `statusLine` key present but its `command` is "
                 f"missing or not a string (malformed) — this key's mere presence shadows any "
                 f"statusLine registered at a lower-priority level for sessions opened at "
                 f"{project_root}, even though the value itself is unusable — repair (explicit, "
                 f"edits only this file): `t=$(mktemp) && jq 'del(.statusLine)' {source} > \"$t\" "
                 f"&& mv \"$t\" {source}`")
    return (f"statusline: {source} has a `statusLine` key present but its `command` is missing "
            f"or not a string (malformed) — nothing prdt-controlled is confirmed registered here "
            f"— {_statusline_repair_phrase('force re-registers, overwrites the malformed value', '--statusline')}")


def _statusline_layer_warning(kind, cmd, source, is_project, project_root=None, anchor=None):
    """One warning line for a non-healthy layer, or None. Dispatches on the
    `_statusline_layer_state` kind: "corrupt" and "malformed" get their own
    messages (D2/D1); "cmd" goes through classify + the existing per-state
    messages (healthy/not-prdt/broken) — plus classify's OWN "malformed"
    outcome (B1: a present, non-blank value that still tokenizes to no
    executable, e.g. a bare quote pair), routed to the exact same
    `_statusline_malformed_warning` as the "malformed" kind above so both
    "key present, value unusable" paths converge on one message that names
    the file/key that's actually the problem, never "absent"."""
    if kind == "corrupt":
        return _statusline_corrupt_warning(source, is_project)
    if kind == "malformed":
        return _statusline_malformed_warning(source, is_project, project_root)
    state, exe = statusline_classify(cmd, anchor=anchor)
    if state == "malformed":
        return _statusline_malformed_warning(source, is_project, project_root)
    return _statusline_state_warning(state, exe, source, is_project, project_root)


def statusline_warnings(root):
    # Same early-out idiom as hook_registration_warnings above: no install
    # mirror on this machine at all (never ran install.sh — e.g. running
    # straight out of a repo checkout, which most of this file's own tests
    # do) is "not yet installed", not "installation drifted" — not this
    # check's business. Gated on hooks/, mirrored in the SAME install.sh §1
    # step as bin/statusline-prdt.sh, so its presence is the one signal this
    # machine ever ran install.sh at all. (D5: an installed machine — hooks/
    # present — whose statusline was simply never registered must still fall
    # THROUGH this gate and warn; the gate only silences a machine with no
    # install mirror at all, never a real absent-registration defect on one
    # that has it.)
    if not (prdt_home() / "hooks").is_dir():
        return Skipped(f"no install mirror at {prdt_home() / 'hooks'} — this machine never ran "
                       "install.sh, so there is no registration to check")
    root = Path(root)
    roots = [root]
    cr = code_root(root)
    if cr.resolve() != root.resolve():
        roots.append(cr)  # physically split (v1.3 #4) — both are real dev cwds (T-408)

    warns = []
    falls_through = False
    for r in roots:
        layer_path, kind, cmd = _statusline_project_override(r)
        if layer_path is None:
            falls_through = True
            continue
        w = _statusline_layer_warning(kind, cmd, layer_path, is_project=True, project_root=r, anchor=r)
        if w:
            warns.append(w)

    if falls_through:
        user_path = claude_settings_path()
        kind, cmd = _statusline_layer_state(user_path)
        if kind == "no-opinion":
            w = _statusline_state_warning("absent", None, user_path, is_project=False)
        else:
            w = _statusline_layer_warning(kind, cmd, user_path, is_project=False, anchor=root)
        if w:
            warns.append(w)
    return warns


def override_warnings(root):
    """Override files are injected once per session start (and after a compaction)
    as their own hook output — NOT on every turn (T-586: the "every turn" this
    docstring used to claim was one machine's unregistered shim). Both layers get
    the same cap as a curation budget for that block, and a project line that has
    become a verbatim restatement of a machine line is pure waste in it — flag it
    for the Retro align step. Register rules (voice, form, structure, address) do
    not belong here at all; they are the register object (`register_warnings`)."""
    warns = []
    layers = (("machine", prdt_home() / "overrides"),
              ("project", root / ".prdt" / "overrides"))
    for persona in PERSONAS:
        seen = {}
        for label, d in layers:
            f = d / f"{persona}.md"
            if not f.is_file():
                continue
            lines = f.read_text(encoding="utf-8").splitlines()
            if len(lines) > CAPS["override"]:
                warns.append(f"override: {label} {persona}.md is {len(lines)} lines "
                             f"(cap {CAPS['override']}) — curate down")
            for n, raw in enumerate(lines, 1):
                key = normalize_rule_line(raw)
                if not is_rule_line(raw, key):
                    continue
                prev = seen.get(key)
                if prev and prev[0] != label:
                    warns.append(f"override: {persona} — {prev[0]} L{prev[1]} and {label} L{n} "
                                 f"are the same rule after normalization; drop the project line "
                                 f"or give it a reason for diverging")
                elif not prev:
                    seen[key] = (label, n)
    # T-586: the playbook-scoped machine store, `overrides/playbooks/<name>.md`.
    # Same line cap (it is one more block a worker reads). A name that is no
    # persona's playbook is the silent failure the inject hook's index cannot
    # show: the index walks canonical playbook names, so such a file is never
    # listed and binds nobody — name it here.
    store = prdt_home() / "overrides" / "playbooks"
    if store.is_dir():
        droot = discipline_root()
        for f in sorted(store.glob("*.md")):
            name = f.stem
            lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
            if len(lines) > CAPS["override"]:
                warns.append(f"override: machine playbooks/{name}.md is {len(lines)} lines "
                             f"(cap {CAPS['override']}) — curate down")
            owners = [p for p in PERSONAS
                      if droot is not None and (droot / p / "playbooks" / f"{name}.md").is_file()]
            if not owners:
                warns.append(f"override: playbooks/{name}.md names no playbook of any persona — "
                             f"the session index never lists it, so it binds nobody (typo? "
                             f"the legal names are the persona `playbooks/_index.md` menus)")
    return warns


# ── register (T-586) — the PO's conversational register as an object ─────────

def _register_hook_path():
    """prdt-audience-inject.sh — named for the key it started with (T-326), now the
    resolver for the whole register object. The hook that is actually BOUND
    (install mirror) first, the repo copy next to this file as fallback — same
    preference order as `_session_start_hook_path()`."""
    for cand in (prdt_home() / "hooks" / "prdt-audience-inject.sh",
                 Path(__file__).resolve().parent / "hooks" / "prdt-audience-inject.sh"):
        if cand.is_file():
            return cand
    return None


def _resolver_timeout_s():
    """The resolver call's budget: 10 s, or `PRDT_RESOLVER_TIMEOUT_S` when set (T-1274 —
    one resolver run is ~1 s of jq spawns idle and passes 10 s on a loaded machine, and a
    timeout reads as `None`, i.e. "resolver not found"; the test harness scales it)."""
    try:
        v = float(os.environ.get("PRDT_RESOLVER_TIMEOUT_S", ""))
        return v if v > 0 else 10
    except ValueError:
        return 10


# Why the last `register_query` returned None: "missing" (no hook file, or an answer
# that could not be read — a pre-T-586 mirror) or "timeout" (the hook is there but did
# not finish inside `_resolver_timeout_s()`). T-1274: a timeout used to be reported as
# "not found — re-run install.sh", sending the person to reinstall on a busy machine.
_REGISTER_FAILURE = {"reason": None}


def register_failure_reason():
    return _REGISTER_FAILURE["reason"] or "missing"


def _register_not_found_exit():
    if register_failure_reason() == "timeout":
        sys.exit(f"prdt register: resolver (prdt-audience-inject.sh) did not answer within "
                 f"{_resolver_timeout_s():g} s — the file is there; retry when the machine is less busy")
    sys.exit("prdt register: resolver not found (prdt-audience-inject.sh) — re-run install.sh")


def register_query(mode, droot=None):
    """Ask the resolver — `--list` (the domain) or `--resolve` (values + warnings).
    The hook is the single source of truth for what is legal; this CLI never
    re-implements the domain. None when the hook is absent, its answer could
    not be read (a pre-T-586 mirror prints nothing for either flag), or it timed
    out — `register_failure_reason()` tells which."""
    _REGISTER_FAILURE["reason"] = None
    hook = _register_hook_path()
    if hook is None:
        _REGISTER_FAILURE["reason"] = "missing"
        return None
    env = dict(os.environ)
    env["PRDT_HOME"] = str(prdt_home())
    if droot is not None:
        env["PRDT_DISCIPLINE"] = str(droot)
    try:
        r = subprocess.run(["bash", str(hook), mode], capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, env=env, timeout=_resolver_timeout_s())
        out = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else None
    except subprocess.TimeoutExpired:
        _REGISTER_FAILURE["reason"] = "timeout"
        return None
    except (OSError, ValueError):
        out = None
    if not isinstance(out, dict):
        _REGISTER_FAILURE["reason"] = "missing"
        return None
    return out


REGISTER_BODY_FM_KEYS = ("key", "value", "governs")


def register_warnings(droot):
    """The register file as the resolver reads it (unknown key · out-of-domain value
    · off-shape address · malformed line — each names its LINE so the person can
    fix it; the resolver already kept every one of them away from the PO), plus
    the bodies' byte budget and their `governs:` frontmatter (a body that does not
    state its surfaces has lost the property the object exists for)."""
    warns = []
    res = register_query("--resolve", droot)
    if res is None:
        if register_failure_reason() == "timeout":
            return Skipped(f"register resolver (prdt-audience-inject.sh) did not answer within "
                           f"{_resolver_timeout_s():g} s — the machine is busy; re-run prdt doctor later")
        return Skipped("register resolver (prdt-audience-inject.sh) not found or pre-T-586 — "
                       "re-run install.sh")
    for w in res.get("warnings") or []:
        warns.append(f"register: {res.get('file', '~/.prdt/register')} {w}")
    for w in res.get("body_warnings") or []:
        warns.append(f"register: {w}")
    rdir = (droot / "register") if droot else None
    if rdir is not None and rdir.is_dir():
        for p in sorted(rdir.glob("*.md")):
            size = p.stat().st_size
            if size > CAPS["register_body_bytes"]:
                warns.append(f"register: body {p.name} is {size:,} B (budget {CAPS['register_body_bytes']:,} B) — "
                             f"it is spliced raw into the PO's session start; curate down")
            text = p.read_text(encoding="utf-8")
            fm = text.split("---\n", 2)[1] if text.startswith("---\n") and text.count("---\n") >= 2 else ""
            missing = [k for k in REGISTER_BODY_FM_KEYS if not re.search(rf"^{k}:", fm, re.M)]
            if missing:
                warns.append(f"register: body {p.name} lacks frontmatter {', '.join(missing)} — "
                             f"a register body states its own scope (`governs:`) or it is prose, not an object")
    return warns


def _ascii_strip(s):
    """ASCII-only strip, matching prdt-audience-inject.sh's `trim()` (which runs
    under `LC_ALL=C`, so its POSIX `[:space:]` class is exactly these six bytes)
    byte for byte. Python's bare `str.strip()` treats far more as whitespace
    (NBSP U+00A0, the Unicode space separators, …) — that gap used to let
    `prdt register set address` silently drop a leading/trailing NBSP the
    resolver would have counted toward the byte cap and rejected (T-586 QA
    delta-grill defect). The resolver is canonical (contracts.md); this is what
    keeps the CLI's own trim from re-widening past it."""
    return s.strip(" \t\n\r\x0b\x0c")


def register_value_error(spec, value):
    """Why `value` is illegal for register key `spec` (a resolver `--list` key
    entry): "domain" · "shape" · None when legal. The one judgment both
    `prdt register set` and `prdt settings set register.*` apply (T-750)."""
    if spec["kind"] == "enum" and value not in spec["domain"]:
        return "domain"
    if spec["kind"] == "text":
        # Same three literals prdt-audience-inject.sh's address_ok bans
        # (T-586 QA defect 1): they would forge the binding/session
        # line's own key=value grammar. Both gates refuse identically --
        # a hand-edited register line is judged the same way.
        bad = (len(value.encode("utf-8")) > spec["max_bytes"]
               or re.search(r"[\x00-\x1f\x7f\x85\u2028\u2029]", value)
               or '"' in value or '\u00b7' in value or '[prdt' in value)
        if bad:
            return "shape"
    return None


def register_write(dom, key, value):
    """Set (`value` non-empty) or remove (`value` "") one key in the register
    file, keeping every other line as written. Returns the file path."""
    path = Path(dom["file"])
    existing = path.read_text(encoding="utf-8") if path.is_file() else ""
    out, placed = [], False
    for raw in (existing.rstrip("\n").split("\n") if existing else []):
        line = raw.rstrip("\r")
        t = _ascii_strip(line)
        k = _ascii_strip(t.split("=", 1)[0]) if ("=" in t and not t.startswith("#")) else None
        if k == key:
            if not placed and value:
                out.append(f"{key}={value}")
                placed = True
            continue
        out.append(line)
    if not placed and value:
        out.append(f"{key}={value}")
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, ("\n".join(out) + "\n") if out else "", mode=0o600)
    return path


def cmd_register(args):
    """`prdt register` — show · set <key> <value> · unset <key> · --list. Legality is
    the resolver's judgment (`--list`), never this function's: `set` refuses what
    the domain does not contain, so the one way an illegal value gets into
    ~/.prdt/register stays a hand edit, and `prdt doctor` names that line."""
    droot = discipline_root()
    if args.list:
        dom = register_query("--list", droot)
        if dom is None:
            _register_not_found_exit()
        if args.json:
            print(json.dumps(dom, ensure_ascii=False))
            return
        print(f"register file: {dom['file']}   bodies: {dom['bodies_dir']}")
        print("key        domain                       default    bodies")
        for k in dom["keys"]:
            if k["kind"] == "enum":
                bodies = " ".join(f"{v}{'✓' if k['bodies'].get(v) else '·'}" for v in k["domain"])
                print(f"{k['key']:<10} {' | '.join(k['domain']):<28} {k['default']:<10} {bodies}")
            else:
                print(f"{k['key']:<10} {k['shape']:<28} (none)")
        return
    action = args.action or "show"
    if action == "show":
        res = register_query("--resolve", droot)
        if res is None:
            _register_not_found_exit()
        if args.json:
            print(json.dumps(res, ensure_ascii=False))
            return
        print(f"register file: {res['file']} ({'present' if res['present'] else 'absent — every default'})")
        for k, v in res["values"].items():
            d = res["defaults"][k]
            tag = "" if v == d else "   (set)"
            print(f"  {k:<10} {v if v is not None else 'none'}{tag}")
        print(f"  governs    {res['governs']}")
        print(f"  binding    {res['binding'] or '(silent — every key at its default)'}")
        for w in res.get("warnings") or []:
            print(f"  warning    {w}")
        return
    if action in ("set", "unset"):
        rest = list(args.rest or [])
        if action == "set" and len(rest) != 2:
            sys.exit("usage: prdt register set <key> <value>")
        if action == "unset" and len(rest) != 1:
            sys.exit("usage: prdt register unset <key>")
        key = rest[0]
        value = _ascii_strip(rest[1]) if action == "set" else ""
        # T-586 item 4 (pinned decision): an empty or whitespace-only `set` value
        # is refused, not treated as a delete -- a setter that silently removes a
        # key on an empty/unset variable is a footgun for any caller. Removal has
        # its own explicit verb.
        if action == "set" and not value:
            sys.exit(f"prdt register: set refuses an empty value for `{key}` — use `prdt register unset {key}` to remove it")
        dom = register_query("--list", droot)
        if dom is None:
            _register_not_found_exit()
        spec = next((k for k in dom["keys"] if k["key"] == key), None)
        if spec is None:
            sys.exit(f"prdt register: unknown key `{key}` — keys: "
                     + ", ".join(k["key"] for k in dom["keys"]))
        if value:
            bad = register_value_error(spec, value)
            if bad == "domain":
                sys.exit(f"prdt register: {key}={value} is outside its domain ({' | '.join(spec['domain'])})")
            if bad == "shape":
                sys.exit(f"prdt register: address fails its shape ({spec['shape']})")
        path = register_write(dom, key, value)
        # confirm through the resolver — the write is only as good as what it reads back
        res = register_query("--resolve", droot) or {}
        shown = (res.get("values") or {}).get(key)
        print(f"register: {key}={shown if shown is not None else 'none'} → {path}")
        return
    sys.exit(f"prdt register: unknown action `{action}`")


# ── settings (T-750) — every machine setting behind one command ─────────────
#
# `prdt settings` lists and changes the machine settings that used to live
# behind separate paths (register → `prdt register`, auto-open / plan-tier →
# hand edits). Keys are dot-scoped `<area>.<key>` (T-759). A new setting is ONE
# more entry in `settings_entries()` plus its catalog lines — never a new
# subcommand. Every line this command prints comes from `prdt-messages.json`
# (T-757); the language is `PRDT_LANG` when set (ko | en), else the persisted
# `cli.lang` setting (default ko, T-767) — OS `LANG` is never read.

MESSAGES_FILE = "prdt-messages.json"
AUTO_OPEN_DOMAIN = ("on", "off")
# the legal set prdt-plan-tier-inject.sh's `case` and settings/plan-tier.ts accept
PLAN_TIER_DOMAIN = ("max-x20", "team-premium", "other")
CLI_LANG_DOMAIN = ("ko", "en")
# T-1094: the stages the PO's spare-capacity rider fill runs in. Ship stays out
# (its patch loop has its own rules). Stored canonical (stage order) in
# `$PRDT_HOME/rider-stages`; no file or an off-shape one = the default, build only.
# KEEP in lockstep with `rider_stages` in hooks/prdt-user-prompt.sh.
RIDER_STAGE_DOMAIN = ("define", "build")
RIDER_STAGES_DEFAULT = "build"


def _rider_stages_canon(value):
    """'build, define' → 'define,build'; None when empty or any name is outside the domain."""
    names = {n.strip() for n in value.split(",")} - {""}
    if not names or not names <= set(RIDER_STAGE_DOMAIN):
        return None
    return ",".join(s for s in RIDER_STAGE_DOMAIN if s in names)


def cli_lang():
    env = (os.environ.get("PRDT_LANG") or "").strip().lower()
    if env.startswith("en"):
        return "en"
    if env.startswith("ko"):
        return "ko"
    # T-767: no PRDT_LANG override — the device-persisted choice, default ko.
    # OS `LANG` is deliberately never consulted here.
    return "en" if _read_token("cli-lang") == "en" else "ko"


def load_messages(lang=None):
    """The catalog for `lang` — the script's sibling file, which install.sh
    mirrors next to `bin/prdt`. A missing file or key prints the key itself,
    so a gap is visible rather than silently hardcoded."""
    data = read_json(Path(__file__).resolve().parent / MESSAGES_FILE) or {}
    table = data.get(lang or cli_lang())
    return table if isinstance(table, dict) else {}


def msg(table, mkey, /, **kw):
    text = table.get(mkey, mkey)
    try:
        return text.format(**kw)
    except (KeyError, IndexError, ValueError):
        return text


def _display_width(s):
    return sum(2 if unicodedata.east_asian_width(c) in ("W", "F") else 1 for c in s)


def _pad(s, width):
    return s + " " * max(1, width - _display_width(s))


def _token_file(name):
    return prdt_home() / name


def _read_token(name):
    """Whitespace-stripped content, the way the bash hooks read it
    (`cat | tr -d '[:space:]'`); "" when the file is missing/unreadable."""
    try:
        return "".join(_token_file(name).read_text(encoding="utf-8", errors="replace").split())
    except OSError:
        return ""


USER_LANG_RE = re.compile(r"\A[a-z]{2,3}\Z")
# T-1281: the codes a user may CHOOSE (onboarding answer · `settings set user.lang`);
# reading a stored value stays shape-only (USER_LANG_RE). Pinned list: the languages
# the catalogs/wordlists cover plus common ISO 639-1 codes.
USER_LANG_CODES = frozenset("ko en ja zh es fr de pt ru it ar hi vi th id tr nl pl sv uk he fa".split())


def _lang_primary(tag):
    """'ko-KR' · 'ko_KR.UTF-8' · 'ko' → 'ko'; None when `tag` opens with no 2-3 letter subtag."""
    m = re.match(r"\s*([A-Za-z]{2,3})(?:[-_.@]|\s*\Z)", tag) if isinstance(tag, str) else None
    return m.group(1).lower() if m else None


def device_lang():
    """The OS language: macOS AppleLanguages[0] (global preferences plist), else
    LC_ALL · LC_MESSAGES · LANG. None when none of them names a language.
    KEEP in lockstep with `device_lang` in hooks/prdt-user-prompt.sh (T-1116)."""
    try:
        import plistlib
        p = Path.home() / "Library" / "Preferences" / ".GlobalPreferences.plist"
        with open(p, "rb") as f:
            langs = plistlib.load(f).get("AppleLanguages")
        if isinstance(langs, list) and langs and _lang_primary(langs[0]):
            return _lang_primary(langs[0])
    except Exception:
        pass
    for k in ("LC_ALL", "LC_MESSAGES", "LANG"):
        v = _lang_primary(os.environ.get(k) or "")
        if v:
            return v
    return None


def stored_user_lang():
    """The chat language the hooks read (`~/.prdt/user-lang`); None when nothing valid is stored.
    The device language is only the onboarding default — no hook falls back to it (T-1281)."""
    v = _read_token("user-lang")
    return v if USER_LANG_RE.match(v) else None


# Language names a user may type (non-ASCII as escapes: the settings code holds no literal).
LANG_NAMES = {
    "ko": "ko", "korean": "ko", "\ud55c\uad6d\uc5b4": "ko", "\ud55c\uae00": "ko", "\ud55c\uad6d\ub9d0": "ko",
    "en": "en", "english": "en", "\uc601\uc5b4": "en", "\uc601\ubb38": "en",
    "ja": "ja", "japanese": "ja", "\u65e5\u672c\u8a9e": "ja", "\uc77c\ubcf8\uc5b4": "ja", "\u306b\u307b\u3093\u3054": "ja",
    "zh": "zh", "chinese": "zh", "\u4e2d\u6587": "zh", "\uc911\uad6d\uc5b4": "zh",
}


def lang_answer_code(ans):
    """An answer → a language code (a code itself, or a common language name); None when neither."""
    a = _ascii_strip(ans).lower()
    if a in LANG_NAMES:
        return LANG_NAMES[a]
    return a if a in USER_LANG_CODES else None


def ask_user_lang_once():
    """T-1116 onboarding: ask the chat language once per machine — only while
    `~/.prdt/user-lang` holds no valid value. A bare Enter accepts the device
    language shown as the default; a language name maps to its code; any other
    answer is re-asked once with a one-line reason, then nothing is stored
    (T-1281: never a value the user did not choose). KeyboardInterrupt propagates."""
    if USER_LANG_RE.match(_read_token("user-lang")):
        return
    m = load_messages()
    default = device_lang()
    default = default if default in USER_LANG_CODES else "en"
    for attempt in range(2):
        if attempt:
            print(msg(m, "lang.ask.retry"))
        raw = input(msg(m, "lang.ask.prompt", default=default))
        code = default if not _ascii_strip(raw) else lang_answer_code(raw)
        if code:
            _write_token("user-lang", code)
            return


def _write_token(name, value):
    path = _token_file(name)
    if value is None:
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, value + "\n", mode=0o644)


# T-896: the dispatch gate's cap keys (prdt-dispatch-gate.sh · `dispatch-caps.json`),
# settable as `dispatch.<key>`. Numbers only: non-negative and finite; the memory
# floor is a percentage.
DISPATCH_CAP_KEYS = ("load_ratio", "mem_free_pct_min", "inflight_max", "suites_max", "vms_max",
                     "inflight_sonnet_max", "inflight_opus_max", "inflight_haiku_max",
                     "inflight_fable_max", "inflight_default_max")


def _dispatch_caps_file():
    return prdt_home() / "dispatch-caps.json"


def _dispatch_caps_read():
    """The caps file's object ({} when absent); None when present but not a JSON
    object — the caller refuses to overwrite what it cannot read."""
    path = _dispatch_caps_file()
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _dispatch_cap_number(text):
    try:
        n = float(text)
    except ValueError:
        return None
    return n if math.isfinite(n) and n >= 0 else None


def _dispatch_cap_check(key, text):
    n = _dispatch_cap_number(text)
    if n is None or (key == "mem_free_pct_min" and n > 100):
        return "shape"
    return None


def _dispatch_cap_get(key):
    data = _dispatch_caps_read()
    v = (data or {}).get(key)
    return None if isinstance(v, bool) or not isinstance(v, (int, float)) else str(v)


def _dispatch_cap_put(key, text):
    data = _dispatch_caps_read()
    if data is None:
        sys.exit(msg(load_messages(), "settings.error.capsfile", path=str(_dispatch_caps_file())))
    if text is None:
        data.pop(key, None)
    else:
        n = _dispatch_cap_number(text)
        data[key] = int(n) if n == int(n) else n
    path = _dispatch_caps_file()
    if not data:
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n", mode=0o644)


# T-1247: `priority.projects` — project slugs, first listed goes first. Known
# projects = slugs of the roots tooling already saw on this machine (no registry):
# run/open-roots lines + run/dispatches/*.json `project_root` + the cwd project.
def _known_project_roots():
    roots = set()
    try:
        for ln in (prdt_home() / "run" / "open-roots").read_text(encoding="utf-8", errors="replace").split("\n"):
            if ln.strip():
                roots.add(ln.strip())
    except OSError:
        pass
    d = prdt_home() / "run" / "dispatches"
    if d.is_dir():
        for f in d.glob("*.json"):
            try:
                pr = (json.loads(f.read_text(encoding="utf-8")) or {}).get("project_root")
            except Exception:
                continue
            if isinstance(pr, str) and pr:
                roots.add(pr)
    cwd_root = find_project_root()
    if cwd_root:
        roots.add(str(cwd_root))
    return roots


def _known_project_slugs():
    slugs = {project_slug(r) for r in _known_project_roots()}
    return sorted(x for x in slugs if x)


def _priority_names(value):
    return [n for n in (x.strip() for x in value.split(",")) if n]


def _priority_refuse(value):
    """(catalog key, fields) for the first failing set check, else None."""
    names = _priority_names(value)
    if not names:
        return "settings.error.empty", {"key": "priority.projects"}
    known = _known_project_slugs()
    unknown = [n for n in names if n not in known]
    if unknown:
        return "settings.error.priority.unknown", {"names": ", ".join(unknown), "known": " · ".join(known)}
    for i, n in enumerate(names):
        if n in names[:i]:
            return "settings.error.priority.duplicate", {"name": n}
    return None


def _priority_report(m, key, before, now):
    order = " · ".join(f"{i} {n}" for i, n in enumerate(now.split(","), 1))
    return [msg(m, "settings.priority.after", key=key, before=before, now=now),
            msg(m, "settings.priority.order", order=order)]


def settings_entries(droot):
    """Every machine setting: key · kind (enum|text) · domain/shape · get() ·
    put(value or None to reset). None when the register resolver is absent."""
    dom = register_query("--list", droot)
    if dom is None:
        return None
    entries = []
    # T-1274: one `--resolve` answers every register.* get() until a register put
    # changes the file — a listing used to run the resolver once per register key
    # (5 runs of ~0.3–1 s idle, ×10 on a loaded machine), each with the same answer.
    resolved = {}

    def reg_values():
        if "values" not in resolved:
            resolved["values"] = (register_query("--resolve", droot) or {}).get("values") or {}
        return resolved["values"]

    def reg_get(k):
        return lambda: reg_values().get(k)

    def reg_put(k, v):
        resolved.clear()
        return register_write(dom, k, v or "")

    for spec in dom["keys"]:
        k = spec["key"]
        entries.append({
            "key": f"register.{k}", "kind": spec["kind"], "domain": spec.get("domain"),
            "shape": spec.get("shape"), "check": (lambda v, spec=spec: register_value_error(spec, v)),
            "get": reg_get(k), "put": (lambda v, k=k: reg_put(k, v)),
        })
    # prdt-auto-open.sh: exactly "off" (whitespace-stripped) disables; anything
    # else — missing file included — is on.
    entries.append({
        "key": "viewer.auto-open", "kind": "enum", "domain": list(AUTO_OPEN_DOMAIN),
        "check": lambda v: None if v in AUTO_OPEN_DOMAIN else "domain",
        "get": lambda: "off" if _read_token("auto-open") == "off" else "on",
        "put": lambda v: _write_token("auto-open", v),
    })
    # prdt-plan-tier-inject.sh: a value outside the domain reads as unset.
    entries.append({
        "key": "plan.tier", "kind": "enum", "domain": list(PLAN_TIER_DOMAIN),
        "check": lambda v: None if v in PLAN_TIER_DOMAIN else "domain",
        "get": lambda: (lambda t: t if t in PLAN_TIER_DOMAIN else None)(_read_token("plan-tier")),
        "put": lambda v: _write_token("plan-tier", v),
    })
    # T-767: the catalog language this CLI prints in, when PRDT_LANG is unset —
    # `cli_lang()` reads this same token; default ko, never unset in the UI.
    entries.append({
        "key": "cli.lang", "kind": "enum", "domain": list(CLI_LANG_DOMAIN),
        "check": lambda v: None if v in CLI_LANG_DOMAIN else "domain",
        "get": lambda: "en" if _read_token("cli-lang") == "en" else "ko",
        "put": lambda v: _write_token("cli-lang", v),
    })
    # T-1116: the user's chat language — machine-level, asked once (`prdt init`),
    # read by the PO hooks; never collected → the device language.
    entries.append({
        "key": "user.lang", "kind": "text", "domain": None,
        "shape": "a language code: " + ", ".join(sorted(USER_LANG_CODES)),
        "check": lambda v: None if lang_answer_code(v) else "shape",
        "get": stored_user_lang,
        "none_key": "settings.value.none.user.lang",
        "put": lambda v: _write_token("user-lang", v if v is None else lang_answer_code(v)),
    })
    entries.append({
        "key": "priority.projects", "kind": "text", "domain": None,
        "shape": "comma-separated project slugs",
        "check": lambda v: None, "refuse": _priority_refuse, "report": _priority_report,
        "get": lambda: _read_token("priority-projects") or None,
        "put": lambda v: _write_token("priority-projects", v if v is None else ",".join(_priority_names(v))),
    })
    # T-1094: which stages rider fill runs in; read by prdt-user-prompt.sh's state line.
    entries.append({
        "key": "rider.stages", "kind": "text", "domain": None,
        "shape": "comma-separated stages from: " + ", ".join(RIDER_STAGE_DOMAIN),
        "check": lambda v: None if _rider_stages_canon(v) else "shape",
        "get": lambda: _rider_stages_canon(_read_token("rider-stages")) or RIDER_STAGES_DEFAULT,
        "put": lambda v: _write_token("rider-stages", v if v is None else _rider_stages_canon(v)),
    })
    for ck in DISPATCH_CAP_KEYS:
        entries.append({
            "key": f"dispatch.{ck}", "kind": "number", "domain": None,
            "shape": "a non-negative number" + (" up to 100" if ck == "mem_free_pct_min" else ""),
            "check": (lambda v, ck=ck: _dispatch_cap_check(ck, v)),
            "get": (lambda ck=ck: _dispatch_cap_get(ck)),
            "put": (lambda v, ck=ck: _dispatch_cap_put(ck, v)),
        })
    return entries


def _join_or(items, word):
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return f"{', '.join(items[:-1])} {word} {items[-1]}"


def cmd_settings(args):
    """`prdt settings` — list · set <key> <value> · unset <key> (T-750)."""
    m = load_messages()
    entries = settings_entries(discipline_root())
    if entries is None:
        if register_failure_reason() == "timeout":
            sys.exit(msg(m, "settings.error.resolver_timeout", seconds=f"{_resolver_timeout_s():g}"))
        sys.exit(msg(m, "settings.error.resolver"))
    none = msg(m, "settings.value.none")
    shown = lambda v, e=None: (msg(m, e["none_key"]) if e and e.get("none_key") else none) if v is None else v
    action = args.action or "list"
    rest = list(args.rest or [])
    if action not in ("list", "set", "unset"):
        # argparse `choices` used to reject this itself, in English, before
        # cmd_settings ever ran (T-750 QA grill) — the parser now accepts any
        # token here and this is the catalog-driven refusal instead.
        sys.exit(msg(m, "settings.error.usage"))
    if action == "list":
        if rest:
            sys.exit(msg(m, "settings.error.usage"))
        rows = [(e["key"], shown(e["get"](), e), msg(m, f"settings.list.desc.{e['key']}")) for e in entries]
        if args.json:
            print(json.dumps([{"key": e["key"], "value": e["get"](), "domain": e.get("domain"),
                               "shape": e.get("shape")} for e in entries], ensure_ascii=False))
            return
        head = (msg(m, "settings.list.header.key"), msg(m, "settings.list.header.value"),
                msg(m, "settings.list.header.desc"))
        kw = max(_display_width(r[0]) for r in [head, *rows]) + 5
        vw = max(17, max(_display_width(r[1]) for r in [head, *rows]) + 3)
        for r in [head, *rows]:
            print(f"{_pad(r[0], kw)}{_pad(r[1], vw)}{r[2]}")
        print()
        print(msg(m, "settings.list.hint"))
        return
    if (action == "set" and len(rest) != 2) or (action == "unset" and len(rest) != 1):
        sys.exit(msg(m, "settings.error.usage"))
    key = rest[0]
    entry = next((e for e in entries if e["key"] == key), None)
    if entry is None:
        sys.exit(msg(m, "settings.error.badkey", key=key, keys=", ".join(e["key"] for e in entries)))
    current = shown(entry["get"](), entry)
    if action == "unset":
        entry["put"](None)
        print(msg(m, "settings.change.unset", key=key, value=shown(entry["get"](), entry)))
        return
    value = _ascii_strip(rest[1])
    if not value:
        sys.exit(msg(m, "settings.error.empty", key=key))
    bad = entry["check"](value)
    if bad == "domain":
        sys.exit(msg(m, "settings.error.badvalue", key=key, value=value, current=current,
                     allowed=_join_or(entry["domain"], msg(m, "settings.or"))))
    if bad:
        sys.exit(msg(m, "settings.error.badshape", key=key, value=value, current=current,
                     shape=entry.get("shape") or ""))
    refuse = entry.get("refuse") and entry["refuse"](value)
    if refuse:
        sys.exit(msg(m, refuse[0], **refuse[1]))
    entry["put"](value)
    now = shown(entry["get"](), entry)
    if entry.get("report"):
        for line in entry["report"](m, key, current, now):
            print(line)
        return
    polished = f"settings.{key}.{now}"
    print(msg(m, polished) if polished in m else msg(m, "settings.change.done", key=key, value=now))


# ── tickets / history ─────────────────────────────────────────────────────────

def next_ticket_id(root, prefix=None):
    """The next `T-NNN` (`prefix` given → the next `T-<prefix>-NNN`, that
    product's own counter, T-1298) — a global counter unique across every ticket dir
    (contracts §Tickets: "moving a file never renumbers it"), so this reads
    every dir under `docs/tickets/` (current version · backlog · older
    versions), never just the current one. Both the FILENAME and the
    frontmatter `id` are considered — a mismatch between them is a
    `scan_tickets` problem row, not this allocator's job to resolve, but
    either one already having claimed a number must still keep this call
    from reissuing it."""
    # T-1104: one number space per project — every product's dir + _shared.
    max_n = 0
    idre = re.compile(rf"^T-{prefix}-(\d+)$" if prefix else r"^T-(\d+)$")
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if not tdir.is_dir():
            continue
        for p in tdir.rglob("T-*.md"):
            m = idre.match(p.stem)
            if m:
                max_n = max(max_n, int(m.group(1)))
            fm, _ = parse_frontmatter(p)
            fid = fm.get("id")
            if isinstance(fid, str):
                m2 = idre.match(fid)
                if m2:
                    max_n = max(max_n, int(m2.group(1)))
    # Contracts §Tickets: "the `T-NNN` form … at least three digits, zero-
    # padded: a first ticket is `T-001`" — `:03d` pads to 3 and widens on its
    # own once the counter needs more (T-685 fix; PO-observed `T-1`).
    return f"T-{prefix}-{max_n + 1:03d}" if prefix else f"T-{max_n + 1:03d}"


# T-1298 (format: T-1314 = 1) — per-product ticket ids `T-<PREFIX>-<n>`. PREFIX is
# consonants only, so it never reads as a legacy id part (`T-P4-120`, `T-PATCH-281`).
TICKET_PREFIX_RE = re.compile(r"\A[BCDFGHJKLMNPQRSTVWXYZ]{1,8}\Z")


def _claude_project_roots():
    """Every directory key of `~/.claude.json projects` — Claude Code's own list of
    the folders it ran in, which `prdt init` also writes for each project it sets
    up (`set_trust_accepted`). A project never opened since is still listed here;
    run/open-roots and dispatch markers only hold the recent ones."""
    data = read_json(Path.home() / ".claude.json")
    projs = data.get("projects") if isinstance(data, dict) else None
    return {k for k in (projs if isinstance(projs, dict) else ()) if isinstance(k, str) and k.startswith("/")}


def _machine_ticket_prefixes(root):
    """Every prefix recorded in `.prdt/config.json ticket_prefixes` of the projects
    on this machine: the roots tooling has seen (`_known_project_roots`) plus every
    folder in `~/.claude.json projects`, this one included."""
    seen = set()
    for r in _known_project_roots() | _claude_project_roots() | {str(root)}:
        cfg = read_json(Path(r) / ".prdt" / "config.json")
        tp = cfg.get("ticket_prefixes") if isinstance(cfg, dict) else None
        for v in (tp.values() if isinstance(tp, dict) else ()):
            if isinstance(v, str) and TICKET_PREFIX_RE.match(v):
                seen.add(v)
    return seen


def ticket_prefix(root, product, names, persist=True):
    """The fixed id prefix of `product` (one of `names`, the project's products).
    Recorded → that value, never re-derived. Else: the name minus the leading part
    every product name shares (cut at a hyphen), vowels dropped, the first 3
    letters; a prefix any project on this machine already holds → one consonant
    more. Recorded in `.prdt/config.json ticket_prefixes` unless `persist` is off."""
    cfg_path = Path(root) / ".prdt" / "config.json"
    cfg = read_json(cfg_path)
    if not isinstance(cfg, dict):
        sys.exit("prdt tickets new: .prdt/config.json is unreadable — no ticket written")
    tp = cfg.get("ticket_prefixes")
    if tp is not None and not isinstance(tp, dict):
        sys.exit("prdt tickets new: .prdt/config.json `ticket_prefixes` is not an object — no ticket written")
    tp = tp or {}
    if product in tp:
        fixed = tp[product]
        if not (isinstance(fixed, str) and TICKET_PREFIX_RE.match(fixed)):
            sys.exit(f"prdt tickets new: .prdt/config.json `ticket_prefixes.{safe_label(product)}` "
                     f"is not 1–8 upper-case consonants — no ticket written")
        return fixed
    common = os.path.commonprefix(list(names)) if len(names) > 1 else ""
    common = common[:common.rfind("-") + 1]
    cons = [c.upper() for c in product[len(common):] if c.isascii() and c.isalpha() and c.lower() not in "aeiou"]
    taken = _machine_ticket_prefixes(root)
    pick = next((c for c in ("".join(cons[:n]) for n in range(min(3, len(cons)), min(len(cons), 8) + 1))
                 if c and c not in taken), None)
    if pick is None:
        sys.exit(f"prdt tickets new: no free id prefix for product {safe_label(product)} — every consonant "
                 f"prefix of its name is held by a project on this machine. Record one by hand in "
                 f".prdt/config.json, e.g. \"ticket_prefixes\": {{\"{safe_label(product)}\": \"<1–8 upper-case "
                 f"consonants no other project uses>\"}}, then re-run — no ticket written")
    if persist:
        cfg["ticket_prefixes"] = {**tp, product: pick}
        state_write(root, cfg_path, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    return pick


def current_version_id(root, line=None):
    """`docs/tickets/<version>/` for a freshly scaffolded ticket — the
    project's OPEN version (`po-state.json.version`), never a guess; falls
    back to `backlog` only when the state file is unreadable (a corrupt or
    pre-init project — `new` still has to land the file somewhere).

    T-1082: the value becomes a path segment, so only a version id
    (`is_version_path_id`) passes — anything else (`../../escaped`) raises
    ValueError naming the po-state field, never a file outside the project."""
    st = read_json(root / ".prdt" / "po-state.json")
    src, field = (st if isinstance(st, dict) else None), "version"
    if line is not None:
        pk = _products_key(src) if src is not None else "products"
        ls = src.get(pk) if src is not None else None
        src, field = (ls.get(line) if isinstance(ls, dict) else None), f"{pk}.{line}.version"
    raw = src.get("version") if isinstance(src, dict) else None
    v = raw.strip() if isinstance(raw, str) else raw
    if v is None or v == "":
        return join_line_id(line, "backlog")
    if not is_version_path_id(v):
        raise ValueError(f".prdt/po-state.json `{field}` '{safe_label(str(raw))}' is not a version id "
                         f"(v<N>[.<m>[.<p>]] or backlog)")
    return join_line_id(line, v)


SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

# `tickets new`'s frontmatter-key order (contracts §Tickets): id · slug · type ·
# status · assignee · feature? · prd_item? · deps? · created · closed? — a
# fresh ticket never carries `closed`.
TICKET_FRONTMATTER_ORDER = ("id", "slug", "title", "type", "stage", "status", "assignee", "place", "target",
                            "feature", "prd_item", "deps", "created")


def prd_item_hint(root, line=None):
    """T-992 — one line listing the open section's item keys as ready-to-paste
    `--prd-item` values (`[<line>/]v<N>.<m>#<key>`); None when the open
    section carries no item key (nothing to suggest)."""
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    version, body = _prd_open_section(root, st, line)
    if version is None:
        return None
    keys = [k for _, k, _ in _prd_h4_items(body) if k]
    if not keys:
        return None
    vid = join_line_id(line, version)
    return (f"hint — no --prd-item given; open section items: "
            f"{' · '.join(f'{vid}#{k}' for k in dict.fromkeys(keys))} (pass one as --prd-item)")


def _tickets_new_product_check(root, added, asked_product, line, explicit):
    """T-1587 (diagnosis v1.17 §3.3 C1+C2) — a project of two or more products only.
    C1: no product named (neither `--product` nor `--version <product>/…`) → refused,
    naming each product with its open version and the flag to pass; the first
    product is no silent default. C2: a bare `--version vX.Y` must be the named
    product's open version, a later one, or a folder that already exists — never
    a new folder for a version that belongs to another product."""
    st = read_json(Path(root) / ".prdt" / "po-state.json")
    home = _resource_project_slug(root) or product_dir_name(None)
    prods = [(None, home)] + [(n, n) for n in added]
    opens = {}
    for key, _name in prods:
        vid = line_state(st, key)[1]
        opens[key] = split_line_id(vid)[1] if vid else None

    def flag(name, v):
        return (f"--version {name}/{v}" if LINE_NAME_RE.match(name)
                else f"--product {name} --version {v}")

    pref, bare = split_line_id(explicit) if explicit else (None, None)
    owners = [n for k, n in prods if bare and bare != "backlog" and opens[k] == bare]
    hint = "".join(f"; {bare} is {safe_label(n)}'s open version — use {flag(safe_label(n), bare)}" for n in owners)
    if asked_product is None:
        listed = " · ".join(f"{safe_label(n)} {opens[k] or '(no open version)'}" for k, n in prods)
        sys.exit(f"prdt tickets new: {len(prods)} products here ({listed}) — pass --product <name> "
                 f"or --version <product>/vX.Y{hint}; no ticket written")
    if not explicit or pref is not None or bare == "backlog":
        return
    cur = opens.get(line)
    if cur is None or bare == cur:
        return
    ck, kk = _version_key(bare), _version_key(cur)
    if ck is not None and kk is not None and ck > kk:
        return
    tdir = tickets_version_dir(root, join_line_id(line, bare))
    if tdir.is_dir():
        return
    name = home if line is None else line
    rel = tdir.relative_to(Path(root)) if tdir.is_relative_to(Path(root)) else tdir
    hint = "".join(f"; {bare} is {safe_label(n)}'s open version — use {flag(safe_label(n), bare)}"
                   for n in owners if n != name)
    sys.exit(f"prdt tickets new: --version {bare} is not {safe_label(name)}'s open version ({cur}) "
             f"nor a later one, and no {rel}/ exists{hint}; no ticket written")


_DEPLOY_COMMIT_IDS_RE = re.compile(r"\(([^()]*)\)\s*$")
_DEPLOY_TICKET_ID_RE = re.compile(r"\bT-(?:[A-Z]{1,8}-)?\d{3,}\b")


def _deploy_scope_ids(tdir):
    """Ticket ids a deploy of folder `tdir` carries: every ticket filed there, plus the `deps` of its
    `type: ops` tickets (a 「먼저」 slice whose tickets still sit in another folder, design §4.1)."""
    ids = set()
    for p in sorted(tdir.glob("T-*.md")) if tdir.is_dir() else []:
        ids.add(p.stem)
        try:
            fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
        except OSError:
            continue
        if isinstance(fm.get("id"), str):
            ids.add(fm["id"])
        deps = fm.get("deps")
        if fm.get("type") == "ops":
            for d in deps if isinstance(deps, list) else []:
                if isinstance(d, str):
                    ids.add(d.strip())
    return ids


def _deploy_decision_fill(root, line, version):
    """T-1568 (deploy design §1.1 · §3.2 D · §6 I7): what a new `place: deploy` decision is made to
    confirm, read from the product's code repo → (target oid, options table). target = the full commit
    oid of local `dev`; the A row states it with its tree, the commits since the last version tag (n,
    merges excluded), how many of them name no ticket of this version folder (k) and whether
    RELEASES.md at that commit has `## <version>`. `dev` unreadable → (None, None) and a stderr hint: the
    ticket is scaffolded as before, `target:` and row A left to fill by hand."""
    croot = product_code_root(root, line)
    rc, out = _target_git(croot, ["rev-parse", "--verify", "-q", "refs/heads/dev^{commit}"], 10)
    oid = out.strip() if rc == 0 else ""
    if not TARGET_HASH_RE.fullmatch(oid) or len(oid) != 40:
        print(f"hint — no `dev` branch to read in {croot}: `target:` and row A of `options` are not filled "
              f"(deploy checks read `target:`)", file=sys.stderr)
        return None, None
    # d-v117-t1568-qa1: a git call that fails or times out leaves its value unfilled (named on stderr),
    # never a confident 0 · 「직전 tag 없음」 · empty tree — k = 0 reads as 「patch」 to the user.
    failed = []
    tree = _target_tree(croot, oid)
    if not tree:
        failed.append(f"rev-parse {oid[:8]}^{{tree}}")
    # T-1581: this product's own tags only — `<product>/v*` for a product sharing its code repo (deploy_tag)
    bare0 = split_line_id(version)[1]
    pref = deploy_tag(root, version)[:-len(bare0)] if bare0 else ""
    rc, out = _target_git(croot, ["tag", "--merged", oid, "--list", f"{pref}v*"], 10)
    if rc != 0:
        failed.append("tag --merged")
        last, subjects = None, None
    else:
        tags = [t for t in out.split() if t.startswith(pref) and TAG_RE.match(t[len(pref):])]
        last = max(tags, key=lambda t: _version_key(t[len(pref):])) if tags else None
        rc, out = _target_git(croot, ["log", "--no-merges", "--format=%s",
                                      f"refs/tags/{last}..{oid}" if last else oid], 30)
        if rc != 0:
            failed.append("log")
        subjects = out.splitlines() if rc == 0 else None
    bare = split_line_id(version)[1]
    rc, notes = _target_git(croot, ["show", f"{oid}:docs/RELEASES.md"], 10)
    has_notes = rc == 0 and bare in _releases_tokens(notes)
    tree_cell = f"tree `{tree[:8]}`" if tree else "tree 읽지 못함"
    if subjects is None:
        head = f"{last} 뒤 " if last else ("직전 tag · " if "tag --merged" in failed else "")
        counts = f"{head}커밋 수 · 이 버전 티켓 밖 커밋 수 읽지 못함"
    else:
        scope = _deploy_scope_ids(tickets_version_dir(root, version))
        outside = 0
        for s in subjects:
            m = _DEPLOY_COMMIT_IDS_RE.search(s)
            if not (m and scope.intersection(_DEPLOY_TICKET_ID_RE.findall(m.group(1)))):
                outside += 1
        since = f"{last} 뒤 커밋 {len(subjects)}개" if last else f"직전 tag 없음 · 커밋 {len(subjects)}개"
        counts = f"{since} · 이 버전 티켓 밖 커밋 {outside}개"
    notes_cell = (f"RELEASES.md `## {bare}` 포함" if has_notes else f"RELEASES.md 에 `## {bare}` 없음")
    row_a = f"| A. 이대로 배포 | 대상: dev `{oid}` ({tree_cell}) · {counts} · {notes_cell} | | | |"
    if failed:
        print(f"hint — git {' · git '.join(failed)} failed or timed out in {croot}: row A leaves that value "
              f"unfilled; re-run, then fill it before asking", file=sys.stderr)
    table = ("| 선택지 | 결과 예 | pros | cons | recommend |\n"
             "|---|---|---|---|---|\n"
             f"{row_a}\n"
             "| B. 번호로 고침 | | | | |\n")
    if not has_notes:
        print(f"hint — docs/RELEASES.md at dev {oid[:8]} has no `## {bare}`: commit the notes on dev first, "
              f"then rewrite row A and `target:` with that commit (deploy checks read the notes there)",
              file=sys.stderr)
    return oid, table


def cmd_tickets_new(args, root):
    """`prdt tickets new` — scaffold a frame ticket (T-685): the next global id,
    full frontmatter in frame order, and the frame's H2 keys already in place
    so a worker/PO fills content instead of retyping structure. `options` is
    the one H2 key gated on `type` — required for `decision`, so `new` seeds it
    for that type only (TICKET_FRAME_REQUIRED, the one shared frame table)."""
    if not args.type:
        sys.exit(f"prdt tickets new: --type is required ({'/'.join(TICKET_TYPES)})")
    if not args.slug or not SLUG_RE.match(args.slug):
        sys.exit("prdt tickets new: --slug is required and must be kebab-case (a-z0-9, hyphen-separated)")
    ttype = args.type
    # T-1497: `--place` names the fixed place a decision ticket answers (closed list).
    place = getattr(args, "place", None)
    if place is not None and ttype != "decision":
        sys.exit("prdt tickets new: --place is for `--type decision` only — no ticket written")
    # T-1276: `title` is optional free text in the project's user_lang — any
    # language, never matched against a script or wordlist; only the
    # frontmatter's one-line shape is enforced.
    title = (getattr(args, "title", None) or "").strip() or None
    if title and any(c in title for c in "\r\n"):
        sys.exit("prdt tickets new: --title must be a single line")
    line = getattr(args, "line", None)
    # T-1084: an explicit placement. `--backlog` → backlog/; `--version [<product>/]vX.Y`
    # → that version's folder (created if absent). A product prefix on --version is
    # the same release-line rule as --product; both naming different products is an error.
    explicit = getattr(args, "version", None)
    if getattr(args, "backlog", False):
        if explicit:
            sys.exit("prdt tickets new: --backlog and --version are mutually exclusive")
        explicit = "backlog"
    if explicit:
        pref, bare = split_line_id(explicit)
        if pref is not None:
            if line is not None and line != pref:
                sys.exit(f"prdt tickets new: --version {safe_label(explicit)} names product "
                         f"{safe_label(pref)} but --product is {safe_label(line)}")
            line = pref
        if not is_version_path_id(bare):
            sys.exit(f"prdt tickets new: --version '{safe_label(str(explicit))}' is not a version id "
                     f"(v<N>[.<m>[.<p>]] or backlog) — no ticket written")
    # T-1298: a product named by --product OR by --version's `<product>/` part.
    asked_product = line
    if line is not None and line not in project_line_names(root):
        if line == _resource_project_slug(root):
            line = None
        else:
            sys.exit(f"prdt tickets new: --product {safe_label(line)} is not a product declared in "
                     f".prdt/config.json `products`")
    added = project_line_names(root)
    if added:
        _tickets_new_product_check(root, added, asked_product, line, explicit)
    # T-1298: `--product` in a project of two or more products → that product's own
    # counter `T-<PREFIX>-<n>`; otherwise the one global `T-NNN` counter as before.
    if asked_product is not None and added:
        home = product_dir_name(_resource_project_slug(root))
        prod = line if line is not None else home
        tid = next_ticket_id(root, ticket_prefix(root, prod, [home] + added,
                                                 persist=not getattr(args, "dry_run", False)))
    else:
        tid = next_ticket_id(root)
    if explicit:
        version = join_line_id(line, split_line_id(explicit)[1])
    else:
        try:
            version = current_version_id(root, line)
        except ValueError as e:
            sys.exit(f"prdt tickets new: {e} — no ticket written")
    # T-1384 (T-1385 = A): a ticket born in its product's open version records the stage
    # po-state holds now, so the stage counts (statusline · viewer, `ticket_stage`) place it
    # where it was made. Backlog, another version, or a retro · idle stage → no key.
    stage_now = None
    try:
        if version == current_version_id(root, line):
            s_ = line_state(read_json(root / ".prdt" / "po-state.json"), line)[0]
            stage_now = s_ if s_ in COUNTED_STAGES else None
    except ValueError:
        stage_now = None
    # `type: decision` forces `assignee: user` (contracts §Tickets) — never a
    # CLI choice, the same way the frame itself is never a per-ticket choice.
    assignee = "user" if ttype == "decision" else (args.assignee or "po")
    # T-1568: a deploy decision names what ships — `target:` + row A of `options` (deploy design §6 I7).
    target, deploy_options = _deploy_decision_fill(root, line, version) if place == "deploy" else (None, None)
    fm = {"id": tid, "slug": args.slug, "title": title, "type": ttype, "stage": stage_now, "status": "open", "assignee": assignee,
          "place": place, "target": target, "feature": args.feature, "prd_item": args.prd_item,
          "deps": "[" + ", ".join(args.deps) + "]" if args.deps else None,
          # The MACHINE's local date, not UTC (T-685 fix — PO-observed at
          # 2026-09-24 KST: a scaffold landed `created: 2026-09-23` because
          # this read UTC, which is still the previous day west of UTC in
          # the evening KST). `created:` is a plain local-calendar-date
          # string everywhere else it is read (`TICKET_FRAME_LANDING_DATE`
          # string-compare, `fmt --check`'s landing-date gate) — `datetime.now()`
          # with no tz reads the OS local clock, same as the operator sees it.
          "created": datetime.now().strftime("%Y-%m-%d")}
    fm_lines = ["---"] + [f"{k}: {fm[k]}" for k in TICKET_FRONTMATTER_ORDER if fm.get(k) is not None] + ["---"]
    # `options` is the one H2 key gated by `type` (TICKET_FRAME_REQUIRED —
    # required for `decision`, optional otherwise); every other key scaffolds
    # regardless of type. A `decision` ticket's `options` is seeded with the
    # annex's empty table shape (TICKET_OPTIONS_TABLE_SCAFFOLD), not a bare
    # heading — the PO fills cells, never recalls the shape from memory.
    # T-1491: `--options` seeds the same table on a work ticket (R2 of T-1490).
    with_options = ttype == "decision" or bool(getattr(args, "options", False))
    body_keys = [k for k in TICKET_FRAME_KEYS if k != "options" or with_options]
    def _section(k):
        if k == "options" and with_options:
            return f"## options\n\n{deploy_options or TICKET_OPTIONS_TABLE_SCAFFOLD}\n"
        if k == "outcome" and ttype == "decision":
            return f"## outcome\n\n{TICKET_DECISION_OUTCOME_SCAFFOLD}"
        return f"## {k}\n\n"
    body = "".join(_section(k) for k in body_keys)
    text = "\n".join(fm_lines) + "\n\n" + body
    tdir = tickets_version_dir(root, version)
    path = tdir / f"{tid}.md"
    if getattr(args, "dry_run", False):
        # T-1084: nothing is written, no dir created, no reindex; the id is derived
        # from disk so none is consumed.
        print(f"dry-run: would write {path}\n" + "\n".join(fm_lines))
        return
    tdir.mkdir(parents=True, exist_ok=True)
    if path.exists():
        sys.exit(f"prdt tickets new: {path} already exists — id collision, re-run (next_ticket_id is derived, never cached)")
    atomic_write_text(path, text)
    # T-1014: the derived index learns the new ticket before this command exits —
    # the statusline gates a ticket id's link on its index row, so a stale index
    # left a freshly created id unclickable until some other command reindexed.
    reindex_tickets(root, open_db(root))
    # T-995: the new ticket is in the viewer before anyone can mention it — the
    # viewer is regenerated here (the generator writes the ticket's at/ page
    # itself) and the paste-ready line is the viewer link, the md file link
    # only when the viewer cannot be generated.
    # A project that never generated its viewer has nothing to keep fresh (T-838):
    # it gets the file link, which opens as it is.
    # T-992: a version-folder ticket created without `--prd-item` gets a one-line
    # hint naming the open section's item keys — advisory, stderr (stdout stays
    # the paste-ready link), never blocks the create above.
    if not args.prd_item and ttype != "decision" and not explicit \
            and not version.endswith("backlog"):
        hint = prd_item_hint(root, line)
        if hint:
            print(hint, file=sys.stderr)
    if (Path(root) / VIEWER_REL / "viewer.html").is_file():
        print(viewer_links(root, [tid], labels={tid: str(path.resolve())})[0])
    else:
        print(f"[{tid}](file://{file_url_path(path.resolve())})")


def split_ticket_header_body(text):
    """Frontmatter block (verbatim, delimiters included) + everything after it.
    `fmt` never parses or rewrites the header — only H2 lines in the body — so
    this is a byte split, not `parse_frontmatter`'s YAML-subset read."""
    if not text.startswith("---\n"):
        return "", text
    end = text.find("\n---", 4)
    if end < 0:
        return "", text
    nl = text.find("\n", end + 1)
    cut = (nl + 1) if nl >= 0 else len(text)
    return text[:cut], text[cut:]


H2_RE = re.compile(r"^## (.+?)[ \t]*$", re.M)


def resolve_frame_heading(raw):
    """A body H2's raw heading text → (canonical_key_or_None, exact_bool).
    `exact_bool` is False whenever `fmt` would rewrite the heading LINE even
    though it already resolves (wrong case, a known alias) — the same
    predicate both `fmt`'s rewrite and `fmt --check`'s violation list read."""
    t = raw.strip()
    tl = t.lower()
    if tl in TICKET_FRAME_KEYS:
        return tl, t == tl
    if tl in TICKET_FRAME_ALIASES:
        return TICKET_FRAME_ALIASES[tl], False
    if t in TICKET_FRAME_ALIASES:
        return TICKET_FRAME_ALIASES[t], False
    return None, False


def fmt_ticket_body(body, ttype, status):
    """The one transform `fmt` and `fmt --check` share: parse `body`'s H2
    sections, fold them onto the frame (order, spelling, aliases, stray H2 →
    `###` under the nearest key), and report every violation found along the
    way. Returns (new_body, violations[]) — `new_body == body` iff there is
    nothing to change (the idempotence property T-685 tests)."""
    matches = list(H2_RE.finditer(body))
    preamble = body[:matches[0].start()] if matches else body
    segments = []
    for i, m in enumerate(matches):
        start = m.end() + 1 if m.end() < len(body) and body[m.end():m.end() + 1] == "\n" else m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        content = body[start:end]
        key, exact = resolve_frame_heading(m.group(1))
        segments.append({"raw": m.group(1).strip(), "key": key, "exact": exact, "content": content})

    violations = []
    key_content = {}
    pending_leading = []       # [(demoted_text, violation_index)] — no key seen yet
    pending_slot_by_content = {}
    last_key = None
    for seg in segments:
        if seg["key"]:
            chunks = key_content.setdefault(seg["key"], [])
            if pending_leading:
                chunks[:0] = [d for d, _ in pending_leading]
                for _, vidx in pending_leading:
                    violations[vidx] = (f"stray heading `{pending_slot_by_content[vidx]}` "
                                        f"— demoted under `{seg['key']}`")
                pending_leading = []
            chunks.append(seg["content"])
            if not seg["exact"]:
                violations.append(f"heading `{seg['raw']}` → `{seg['key']}`")
            last_key = seg["key"]
        else:
            demoted = f"### {seg['raw']}\n{seg['content']}"
            if last_key is None:
                violations.append(None)  # placeholder — target unknown until a key follows
                vidx = len(violations) - 1
                pending_slot_by_content[vidx] = seg["raw"]
                pending_leading.append((demoted, vidx))
            else:
                key_content.setdefault(last_key, []).append(demoted)
                violations.append(f"stray heading `{seg['raw']}` — demoted under `{last_key}`")
    if pending_leading:
        # every stray heading ran out of a following key too — the whole
        # ticket has no recognizable H2 at all; anchor them on `problem`.
        chunks = key_content.setdefault("problem", [])
        chunks[:0] = [d for d, _ in pending_leading]
        for _, vidx in pending_leading:
            violations[vidx] = f"stray heading `{pending_slot_by_content[vidx]}` — demoted under `problem`"

    file_order = []
    for seg in segments:
        if seg["key"] and seg["key"] not in file_order:
            file_order.append(seg["key"])
    want_order = [k for k in TICKET_FRAME_KEYS if k in file_order]
    if file_order != want_order:
        violations.append(f"heading order: got {file_order} — want {want_order}")

    if "problem" not in key_content:
        violations.append("missing required key `problem`")
    if "acceptance" not in key_content:
        violations.append("missing required key `acceptance`")
    if ttype == "decision":
        opts = "".join(key_content.get("options", []))
        if not opts.strip():
            violations.append("type: decision requires `options` with a `recommend` cell")
        elif "recommend" not in opts.lower():
            violations.append("`options` is missing a `recommend` cell (required for type: decision)")
    # T-1258: a `decision` scaffold's bare `### why|how|module|what` lines are
    # structure, not content — they never satisfy "done requires outcome".
    outcome_text = _DECISION_OUTCOME_HEADING_RE.sub("", "".join(key_content.get("outcome", [])))
    if status == "done" and not outcome_text.strip():
        violations.append("status: done requires `outcome`")

    new_body = preamble + "".join(
        f"## {k}\n{''.join(key_content[k])}" for k in TICKET_FRAME_KEYS if k in key_content)
    return new_body, violations


# T-1299: optional frontmatter key `request: R-NNN` — the external request
# record a ticket serves (ntf-pm reports read request → work links from it).
TICKET_REQUEST_RE = re.compile(r"^R-\d+$")


def cmd_tickets_options(args, root):
    """`prdt tickets options <id…>` (T-1491) — put the `## options` table frame into
    an existing ticket, between `problem` and the next frame key. A ticket that
    already has an `options` key is left untouched."""
    con = open_db(root)
    reindex_tickets(root, con)
    if not args.ids:
        sys.exit("usage: prdt tickets options <id…>")
    hit = dict(con.execute(
        "SELECT id, path FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.ids)),
        args.ids).fetchall())
    failed = False
    after = TICKET_FRAME_KEYS[TICKET_FRAME_KEYS.index("options") + 1:]
    for tid in args.ids:
        if tid not in hit:
            print(f"{tid} (not found)")
            failed = True
            continue
        path = root / hit[tid]
        text = path.read_text(encoding="utf-8")
        header, body = split_ticket_header_body(text)
        spans = [(m.start(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
        if any(k == "options" for _, k in spans):
            print(f"{tid}: already has options")
            continue
        frame = f"## options\n\n{TICKET_OPTIONS_TABLE_SCAFFOLD}\n"
        at = next((pos for pos, k in spans if k in after), None)
        if at is None:
            new_body = body + ("" if body.endswith("\n\n") else "\n" if body.endswith("\n") else "\n\n") + frame
        else:
            new_body = body[:at] + frame + body[at:]
        state_write(root, path, header + new_body, create_dirs=False)
        print(f"{tid}: options frame added")
    if failed:
        sys.exit(1)


# T-1547 (T-1467 I5): `prdt tickets carry` — a carry-over to the next version is a record, not a
# PRD Non-goals row. Design: docs/productune/artifacts/v1.17/prd-hand-structures-to-records.md §2.
# One command does every write so any session leaves the same shape: the version-folder move
# (`git mv` when a git tracks the file), one `carried:` entry appended, one `## log` line, and
# the id dropped from the from-version lane record's `bundles:` (a bundle record moving on).
CARRY_WHEN = ("intake", "gate-met", "ship-entry")
CARRY_GROUNDS = ("none", "dependency", "double-move", "observation")
_CARRY_VERSION_DIR_RE = re.compile(r"^v(\d+)\.(\d+)$")


def _fm_set_list(header, key, items, before="created"):
    """`header` (split_ticket_header_body's verbatim block) with `key` written as one line
    `key: [a, b]` — a block list's `- ` lines go with the old key line. An absent key is inserted
    before the `before:` line, else before the closing `---`. Every other line stays byte-equal."""
    lines = header.split("\n")
    close = next((i for i in range(1, len(lines)) if lines[i].startswith("---")), len(lines))
    new = f"{key}: [{', '.join(items)}]"
    key_re = re.compile(rf"^{re.escape(key)}:(.*)$")
    for i in range(1, close):
        m = key_re.match(lines[i])
        if m:
            j = i + 1
            if m.group(1).strip() == "":
                while j < close and re.match(r"^\s+-\s+", lines[j]):
                    j += 1
            return "\n".join(lines[:i] + [new] + lines[j:])
    at = next((i for i in range(1, close) if re.match(rf"^{re.escape(before)}:", lines[i])), close)
    return "\n".join(lines[:at] + [new] + lines[at:])


def _body_append_log(body, line):
    """`body` with `line` as the last line of its `## log` section (one added at the end when absent)."""
    spans = [(m.start(), resolve_frame_heading(m.group(1))[0]) for m in H2_RE.finditer(body)]
    starts = [s for s, _ in spans]
    at = next((s for s, k in spans if k == "log"), None)
    if at is None:
        return body.rstrip("\n") + f"\n\n## log\n\n{line}\n"
    end = next((s for s in starts if s > at), len(body))
    seg = body[at:end]
    core = seg.rstrip("\n")
    trail = seg[len(core):]
    return body[:at] + core + "\n" + line + (trail or "\n") + body[end:]


def _carry_move(root, src, dst):
    """Move `src` → `dst` (dst's folder made first). `git mv` through whichever git tracks the
    file — the meta repo, else the repo the project root sits in — so history follows the
    content; a file no git tracks is renamed. Returns (how, error_or_None)."""
    rs, rd = str(src.relative_to(root)), str(dst.relative_to(root))
    os.makedirs(dst.parent, exist_ok=True)
    if meta_repo_present(root):
        prob = meta_git_trust_problem(root)
        if prob:
            return "git mv (meta)", meta_git_refusal(prob)
        if _meta_git(root, ["ls-files", "--error-unmatch", "--", rs]).returncode == 0:
            r = _meta_git(root, ["mv", "--", rs, rd])
            return "git mv (meta)", (None if r.returncode == 0 else (r.stderr or r.stdout).strip())
    try:
        tracked = _git(["ls-files", "--error-unmatch", "--", rs], root).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        tracked = False
    if tracked:
        r = _git(["mv", "--", rs, rd], root)
        return "git mv", (None if r.returncode == 0 else (r.stderr or r.stdout).strip())
    os.rename(src, dst)
    return "mv", None


def cmd_tickets_carry(args, root):
    """`prdt tickets carry T-NNN --when <intake|gate-met|ship-entry> [--ground <…>] [--note <text>]`
    (T-1547) — design §2. `--ground` names the §Gate met ground kind; `intake` writes none. The
    ground's own words (user quote · commit) go in `--note`, onto the `## log` line, never the key."""
    if len(args.ids) != 1:
        sys.exit("usage: prdt tickets carry T-NNN --when <intake|gate-met|ship-entry> "
                 "[--ground <none|dependency|double-move|observation>] [--note <text>] [--dry-run]")
    when = args.when
    if when not in CARRY_WHEN:
        sys.exit(f"tickets carry: --when is one of {' | '.join(CARRY_WHEN)}")
    ground = args.ground or ("none" if when == "intake" else None)
    if ground is None:
        sys.exit(f"tickets carry: --when {when} takes --ground <{'|'.join(CARRY_GROUNDS)}>")
    if when == "intake" and ground != "none":
        sys.exit("tickets carry: --when intake writes no ground (`none`) — drop --ground")
    tid = args.ids[0]
    # Over the scanned rows, not the id-keyed index: an id in two files is one index row.
    hit = [(r["path"], r["status"]) for r, _p, _x in (scan_tickets(root) or []) if r["id"] == tid]
    if not hit:
        sys.exit(f"tickets carry: {tid} (not found)")
    if len(hit) > 1:
        sys.exit(f"tickets carry: {tid} is in more than one file ({', '.join(sorted(h[0] for h in hit))})")
    rel, status = hit[0]
    if status != "open":
        sys.exit(f"tickets carry: {tid} is {status} — only an open ticket moves to the next version")
    src = root / rel
    m = _CARRY_VERSION_DIR_RE.match(src.parent.name)
    if not m:
        sys.exit(f"tickets carry: {tid} is in {src.parent.name}/, not a version folder — "
                 f"carry moves a version's ticket to the next version")
    from_v, to_v = src.parent.name, f"v{m.group(1)}.{int(m.group(2)) + 1}"
    dst = src.parent.parent / to_v / src.name
    if os.path.lexists(dst):
        sys.exit(f"tickets carry: {docs_rel(root, dst)} already exists")
    today = datetime.now().strftime("%Y-%m-%d")
    entry = f"{from_v} {when} {today} {ground}"
    text = src.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    if not header:
        sys.exit(f"tickets carry: {docs_rel(root, src)} has no frontmatter")
    fm = parse_frontmatter_text(text)[0]
    prior = fm.get("carried") if isinstance(fm.get("carried"), list) else []
    log_line = f"- {today} PO: carried {from_v} → {to_v} ({when}, ground: {ground})"
    if args.note:
        log_line += f" — {' '.join(args.note.split())}"
    new_text = _fm_set_list(header, "carried", prior + [entry]) + _body_append_log(body, log_line)
    # Lane records of the from-version that hold this id in `bundles:` drop it (design §2).
    holders = []
    for p in sorted(src.parent.glob("*.md")):
        if p == src or p.is_symlink() or not p.is_file():
            continue
        ptext = p.read_text(encoding="utf-8")
        pb = parse_frontmatter_text(ptext)[0].get("bundles")
        if isinstance(pb, list) and tid in pb:
            ph, pbody = split_ticket_header_body(ptext)
            holders.append((p, _fm_set_list(ph, "bundles", [b for b in pb if b != tid]) + pbody))
    if args.dry_run:
        print(f"{tid}: would move {docs_rel(root, src)} → {docs_rel(root, dst)}")
        print(f"  carried: + {entry}")
        print(f"  log: {log_line}")
        for p, _ in holders:
            print(f"  bundles: {tid} out of {docs_rel(root, p)}")
        return
    how, err = _carry_move(root, src, dst)
    if err:
        sys.exit(f"tickets carry: {how} failed — {err}")
    state_write(root, dst, new_text, create_dirs=False)
    for p, ptext in holders:
        state_write(root, p, ptext, create_dirs=False)
    print(f"{tid}: carried {from_v} → {to_v} ({how}; carried: {entry})")
    for p, _ in holders:
        print(f"  bundles: {tid} out of {docs_rel(root, p)}")
    reindex_tickets(root, open_db(root))


def cmd_tickets_fmt(args, root):
    """`prdt tickets fmt <id…>` — normalize H2 headings to the frame (plain),
    report violations without writing (`--check`, non-zero exit on any), or
    print the diff without writing (`--dry-run`). Binds only tickets created
    on/after `TICKET_FRAME_LANDING_DATE` (contracts/tickets.md annex: "an
    older ticket keeps its headings as written") — an older ticket is
    reported as skipped and never touched, in every mode."""
    con = open_db(root)
    reindex_tickets(root, con)
    if not args.ids:
        sys.exit("usage: prdt tickets fmt <id…> [--check] [--dry-run]")
    hit = dict(con.execute(
        "SELECT id, path FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.ids)),
        args.ids).fetchall())
    any_violation = False
    effect_scope_map = {}
    if args.check and not args.dry_run:
        # T-1526 R2: one git log pass for every id the date rule binds (not one per ticket)
        due = []
        for tid in args.ids:
            if tid in hit:
                fm0, _ = parse_frontmatter(root / hit[tid])
                if effect_check_due(fm0):
                    due.append(fm0.get("id") or tid)
        effect_scope_map = effect_scopes(root, due)
    for tid in args.ids:
        if tid not in hit:
            print(f"{tid} (not found)")
            any_violation = True
            continue
        path = root / hit[tid]
        text = path.read_text(encoding="utf-8")
        fm, _ = parse_frontmatter(path)
        created_raw = fm.get("created")
        created_valid = isinstance(created_raw, str) and bool(TICKET_CREATED_DATE_RE.match(created_raw))
        if created_valid and created_raw < TICKET_FRAME_LANDING_DATE:
            print(f"{tid}: skipped (pre-frame ticket, created {created_raw})")
            continue
        # created_valid is False here for a missing/malformed `created` — that
        # ticket is NEVER silently skipped (T-715): fall through and check it
        # against the frame like any current ticket, and surface the bad
        # `created` itself as its own finding below.
        header, body = split_ticket_header_body(text)
        new_body, violations = fmt_ticket_body(body, fm.get("type"), fm.get("status"))
        new_text = header + new_body
        if args.dry_run:
            diff = difflib.unified_diff(text.splitlines(keepends=True), new_text.splitlines(keepends=True),
                                         fromfile=f"{tid} (before)", tofile=f"{tid} (after)")
            out = "".join(diff)
            print(out if out else f"{tid}: no change")
            continue
        if args.check:
            check_violations = list(violations)
            if not created_valid:
                check_violations.append(f"created is missing or malformed ({created_raw!r}) — "
                                         f"cannot verify pre-frame status, checked against the frame")
            # T-1299: optional `request:` names an external request record (R-NNN).
            if "request" in fm and not (isinstance(fm["request"], str)
                                        and TICKET_REQUEST_RE.match(fm["request"].strip())):
                check_violations.append(f"request: {fm['request']!r} is not a request id (R-<digits>)")
            check_violations += ticket_place_problems(fm)  # T-1497
            check_violations += ticket_target_problems(fm, _dec_section(new_body, "options"))  # T-1562
            check_violations += ticket_vercel_deployment_problems(fm)  # T-1581
            effect_probs, effect_notes = effect_report(root, fm, body, fm.get("id") or tid, effect_scope_map)  # T-1440
            check_violations += effect_probs
            for v in effect_notes:
                print(f"{tid}: {v}")
            if check_violations:
                any_violation = True
                for v in check_violations:
                    print(f"{tid}: {v}")
            else:
                print(f"{tid}: ok")
            continue
        if new_text != text:
            atomic_write_text(path, new_text)
            print(f"{tid}: fmt'd ({len(violations)} change(s))")
        else:
            print(f"{tid}: already formatted")
    if any_violation:
        sys.exit(1)


# ── T-1497: fixed-place decision gates ───────────────────────────────────────
# A fixed place (Build entry · deploy) needs the user's own recorded answer first
# (T-1494 = B: code, not the judge model, asks "does this need a decision ticket").
# The ticket is matched to the place by its frontmatter `place:` key — never by slug or
# title words — and to the version by the folder it sits in. Closed = `type: decision` ·
# `status: done` · a user quote line in `## outcome` (`_dec_user_quote`, the reader
# `prdt decisions find` uses). The deploy place also needs the ticket body to point at the
# version's RELEASES.md section (the release-notes confirm is enforced there, T-1495 = B).
# Callers: prdt-worktree-guard.sh (po-state stage → build, push main · tag push) through
# `prdt tickets check-place --json`. (`prdt deploy record` matches by tree instead: `place_target_check`, T-1565.)
PLACE_GATED = ("build-entry", "deploy")
# progress order of a candidate ticket's first failure (higher = nearer to passing)
_PLACE_RANK = {"no-ticket": 0, "not-closed": 1, "no-quote": 2, "no-pointer": 3, "no-section": 4}


def _place_tickets_dir(root, version_id):
    """Ticket folder of one version id: `v1.2` → the FIRST product's `tickets/v1.2`
    (never the current-task product — a gate asks about a named version);
    `<p>/v1.2` → product p; legacy layout → `docs/tickets/<id>`."""
    root = Path(root)
    pref, bare = split_line_id(version_id)
    prods = project_products(root)
    if prods:
        return root / "docs" / (pref or prods[0]) / "tickets" / bare
    return root / "docs" / "tickets" / version_id


def _releases_pointer(text, version_id):
    """True when one line of `text` names `RELEASES.md` and this exact version token
    (`RELEASES.md#v1.16.3`, or a table cell with both) — `v1.16` is not `v1.16.3`."""
    tok = re.escape(split_line_id(version_id)[1])
    pat = re.compile(r"(?<![\w.])" + tok + r"(?![\w]|\.\d)")
    return any("RELEASES.md" in ln and pat.search(ln) for ln in text.splitlines())


def place_decision_check(root, place, version_id):
    """Does `version_id` hold a closed decision ticket for the fixed `place`?
    → {ok, place, version, missing, ticket, status, dir, fact}. `missing` (when not ok) is the
    first thing absent on the best candidate: no-ticket · not-closed · no-quote · (deploy only)
    no-pointer · no-section. `fact` = that, in the confirmed T-1492 4-5 wording: none there · <id> still open · <id> `outcome` holds no user quote · <id> body cites no `RELEASES.md` `## <version>`;
    no-section (T-1528): <id> cites `RELEASES.md` `## <version>`, but <path read> has no `## <version>`."""
    root = Path(root)
    tdir = _place_tickets_dir(root, version_id)
    try:
        rel = str(tdir.relative_to(root))
    except ValueError:
        rel = str(tdir)
    # T-1528: the RELEASES.md of the version's own product (`<p>/v…` → p's code.dir), never always the first's
    rel_root = product_code_root(root, split_line_id(version_id)[0])
    # T-1529: a `code.dir` product_code_root cannot use reads the first product's repo — refuse, never fall back
    cerr = product_code_dir_error(root, split_line_id(version_id)[0]) if place == "deploy" else None
    if cerr:
        return {"ok": False, "place": place, "version": version_id, "missing": "code-dir", "ticket": None,
                "status": None, "dir": rel, "fact": cerr}
    rel_file = rel_root / "docs" / "RELEASES.md"
    try:
        rel_shown = str(rel_file.relative_to(root))
    except ValueError:
        rel_shown = str(rel_file)
    best = ("no-ticket", None, None)
    for p in sorted(tdir.glob("T-*.md")) if tdir.is_dir() else []:
        try:
            text = p.read_text(encoding="utf-8")
        except OSError:
            continue
        fm, body = parse_frontmatter_text(text)
        if fm.get("type") != "decision" or fm.get("place") != place:
            continue
        tid = fm.get("id") if isinstance(fm.get("id"), str) else p.stem
        status = fm.get("status") if isinstance(fm.get("status"), str) else None
        if status != "done":
            miss = "not-closed"
        elif not _dec_user_quote(_dec_section(body, "outcome")):
            miss = "no-quote"
        elif place == "deploy" and not _releases_pointer(body, version_id):
            miss = "no-pointer"
        elif place == "deploy" and split_line_id(version_id)[1] not in _releases_sections(rel_root):
            miss = "no-section"
        else:
            return {"ok": True, "place": place, "version": version_id, "missing": None, "ticket": tid,
                    "status": status, "dir": rel, "fact": ""}
        if _PLACE_RANK[miss] >= _PLACE_RANK[best[0]]:
            best = (miss, tid, status)
    miss, tid, status = best
    bare = split_line_id(version_id)[1]
    fact = {
        "no-ticket": "none there",
        "not-closed": f"{tid} still open",
        "no-quote": f"{tid} `outcome` holds no user quote",
        "no-pointer": f"{tid} body cites no `RELEASES.md` `## {bare}`",
        # T-1528: its own wording (≠ no-pointer), naming the file read
        "no-section": f"{tid} cites `RELEASES.md` `## {bare}`, but {rel_shown} has no `## {bare}`",
    }[miss]
    return {"ok": False, "place": place, "version": version_id, "missing": miss, "ticket": tid,
            "status": status, "dir": rel, "fact": fact}


_cli_part("deploy_target")  # T-1585: deploy target (T-1562) · deploy config (T-1581) · tickets check-place → prdt_cmd/deploy_target.py


# ── T-1440: effect check — closing discipline · hook · override work needs its replay line ──
# WHY: rules were closed on "the text is in and the tests pass" while the problem they targeted stayed
# (T-1072's `[prdt reply]` line, then 0/9 → 0/9 in T-1431; T-1428 passed on a stubbed judge, T-1429).
# contracts/definition-of-done.md: a ticket whose OWN commits changed discipline, an agent stub, a hook
# script, a `[prdt …]` line of this CLI or a project override closes only with an `evidence` line
# `- replay: <case> · before k/n · after k/n` (n ≥ 3) or `- effect not shown: <reason> · user 「…」`.
# One reader (`effect_check_problems`), every output: `tickets fmt --check`, `doctor` (advisory),
# the close refusal in prdt-worktree-guard.sh (through `prdt tickets effect-check --gate`, the hook's
# python runs `-I` and cannot import this file), and the PostToolUse notices E3 · E1 (`tickets prior
# --hook`). Scope = commits whose subject's TRAILING `(…)` group names the ticket (an id mentioned
# mid-subject is another ticket's reference) and whose type is feat|fix|docs|chore|perf (refactor and
# test never mix with behavior, contracts §Git). Any git failure → no scope from that repo; a check
# with no scope and a failure is "not checked" and never refuses (a wrong refusal blocks ordinary closes).
# Spec: docs/productune/artifacts/v1.16.4/effect-check-duty-draft.md §2 group 5 · §3.
EFFECT_CHECK_LANDING_DATE = "2026-11-11"   # contracts/tickets.md names the same date (test-pinned)
EFFECT_TAG = "[prdt effect check]"
EFFECT_CLASSES = ("discipline", "agent stub", "hook", "hook text", "override")
EFFECT_CLI_PATH = "packages/core/scripts/prdt_cli.py"
EFFECT_CLI_PARTS_DIR = "packages/core/scripts/prdt_cmd"   # T-1585: the CLI body's per-command parts
EFFECT_CODE_PATHS = ("packages/core/discipline", "packages/core/doctrine.md", "packages/core/agents",
                     "packages/core/scripts/hooks", EFFECT_CLI_PATH, EFFECT_CLI_PARTS_DIR)


def _effect_is_cli(p):
    """The CLI body or one of its parts: a `[prdt …]` string added in any of them is hook text."""
    return p == EFFECT_CLI_PATH or (p.startswith(EFFECT_CLI_PARTS_DIR + "/") and p.endswith(".py"))
_EFFECT_PATH_CLASS = (
    (re.compile(r"^packages/core/(?:discipline/.+|doctrine\.md)$"), "discipline"),
    (re.compile(r"^packages/core/agents/[^/]+\.md$"), "agent stub"),
    (re.compile(r"^packages/core/scripts/hooks/.+$"), "hook"),   # any depth, any extension (lib/*.sh · *.py)
)
_EFFECT_COMMIT_TYPES = ("feat", "fix", "docs", "chore", "perf")
_EFFECT_TRAIL_RE = re.compile(r"\(([^()]*)\)\s*$")
EFFECT_REPLAY_RE = re.compile(r"^- replay: (?P<case>.+?) · before (?P<kb>\d+)/(?P<nb>\d+) · after (?P<ka>\d+)/(?P<na>\d+)(?P<tail>.*)$", re.M)
EFFECT_NOSHOW_RE = re.compile(r"^- effect not shown: (?P<reason>.+)$", re.M)
EFFECT_QUOTE_RE = re.compile(r"「[^」]+」|\*\"[^\"]+\"\*|“[^”]+”")
EFFECT_REFUSING = ("E2", "E4", "E5", "E6")
_EFFECT_ACTS = {
    "E2": "copy the worker's replay line into `evidence`, else dispatch the replay, else put the result "
          "to the user and write the not-shown line with their reply",
    "E4": "re-run to n ≥ 3, or write the not-shown line with the user's reply",
    "E5": "put the result to the user and append their reply",
    "E6": "ask the user and append their reply",
}
_EFFECT_GIT_TIMEOUT_S = 5
# Placeholder wording (designer `inject-edit` owns it): the gate could not run, the close goes through.
EFFECT_NOT_CHECKED = "[prdt effect check] close of {tid} not checked ({why}); it goes through. Check it after: `prdt tickets fmt {tid} --check`."


class _EffectGitError(Exception):
    pass


def _effect_git(args, cwd):
    """stdout of one git run, else _EffectGitError (spawn failure · timeout · non-zero exit)."""
    try:
        r = subprocess.run(["git", *args], cwd=str(cwd), env=_scrubbed_git_env(), capture_output=True, text=True,
                           errors="replace", timeout=_EFFECT_GIT_TIMEOUT_S, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise _EffectGitError(f"git timed out after {_EFFECT_GIT_TIMEOUT_S} s")
    except (OSError, subprocess.SubprocessError) as e:
        raise _EffectGitError(f"git did not run: {e.__class__.__name__}")
    if r.returncode != 0:
        raise _EffectGitError(f"git exit {r.returncode}")
    return r.stdout


def _effect_tag_strings(src):
    """{string constant: count} of the `[prdt …]` string constants a Python source holds, docstrings and
    bare string statements excluded (never printed); comments are not in the AST. None when it does not parse."""
    import ast
    try:
        tree = ast.parse(src)
    except (SyntaxError, ValueError):
        return None
    skip = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
    out = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in skip and "[prdt " in n.value:
            out[n.value] = out.get(n.value, 0) + 1
    return out


def _effect_tag_net_added(old_src, new_src):
    """True when the CLI source after a change holds a printed `[prdt …]` string constant more often than before:
    a comment or docstring line, and a move of unchanged text (T-1170's file split), add nothing. A source that
    does not parse falls back to added non-comment lines naming `[prdt `."""
    old, new = _effect_tag_strings(old_src), _effect_tag_strings(new_src)
    if old is None or new is None:
        def lines(src):
            d = {}
            for ln in src.splitlines():
                t = ln.strip()
                if "[prdt " in t and not t.startswith("#"):
                    d[t] = d.get(t, 0) + 1
            return d
        old, new = lines(old_src), lines(new_src)
    return any(n > old.get(t, 0) for t, n in new.items())


def _effect_show_or_empty(croot, spec):
    """`git show <spec>` text; empty when the path did not exist there (a new file · a root commit)."""
    try:
        return _effect_git(["-C", str(croot), "show", spec], croot)
    except _EffectGitError:
        return ""


def _effect_path_classes(p):
    return {c for rx, c in _EFFECT_PATH_CLASS if rx.match(p)}


def _effect_order(cls):
    return [c for c in EFFECT_CLASSES if c in cls]


def effect_scope(root, tid):
    """(classes, ref, errors) of ticket `tid` — `effect_scopes` for one id."""
    return effect_scopes(root, [tid])[tid]


def effect_scopes(root, tids):
    """T-1526 R2: {tid: (classes, ref, errors)} for every id in `tids`, from ONE git log per repo.
    Per ticket: the classes of scope text its own COMMITS changed (code repo: every ref, merges excluded;
    meta repo: `.prdt/overrides`), `ref` = the newest such commit's short hash, `errors` = one line per repo
    git could not read. An uncommitted change is never scope (whoever's it is): it is the E1 notice
    (`effect_uncommitted_classes`). A git failure is every id's error, as the per-id run reported it."""
    tids = list(dict.fromkeys(tids))
    if not tids:
        return {}
    idres = {t: re.compile(r"(?<![\w-])" + re.escape(t) + r"(?![\w-])") for t in tids}   # `(T-001a)` is not T-001
    grep = [a for t in tids for a in ("--grep", t)]   # several --grep are OR'd; -F makes each a plain string
    cls, ref, errors = {t: set() for t in tids}, {t: None for t in tids}, {t: [] for t in tids}
    croot = code_root(root)
    if (croot / ".git").exists():
        try:
            # --no-renames: a rename lists both paths, so the old one's text is in the before side (T-1585)
            out = _effect_git(["-C", str(croot), "log", "--no-merges", "--no-renames", "--all", "-F", *grep,
                               "--format=%x1e%h%x1f%s", "--name-only"], croot)
            for rec in out.split("\x1e")[1:]:
                head, _, files = rec.partition("\n")
                h, _, subj = head.partition("\x1f")
                trail = _EFFECT_TRAIL_RE.search(subj)
                if not trail:
                    continue
                if subj.split(":")[0].split("(")[0].strip() not in _EFFECT_COMMIT_TYPES:
                    continue
                named = [t for t in tids if idres[t].search(trail.group(1))]
                if not named:
                    continue
                fl = [f for f in files.splitlines() if f]
                got = set().union(*(_effect_path_classes(f) for f in fl)) if fl else set()
                # body + parts judged as one text: a string moved between them (T-1585 split) adds nothing
                clis = [f for f in fl if _effect_is_cli(f)]
                if clis and _effect_tag_net_added(
                        "\n".join(_effect_show_or_empty(croot, f"{h}^:{f}") for f in clis),
                        "\n".join(_effect_show_or_empty(croot, f"{h}:{f}") for f in clis)):
                    got.add("hook text")
                if got:
                    for t in named:
                        cls[t] |= got
                        ref[t] = ref[t] or h
        except _EffectGitError as e:
            for t in tids:
                errors[t].append(f"code repo: {e}")
    gd = meta_git_dir(root)
    if gd.is_dir():
        try:
            prob = meta_git_trust_problem(root)
        except Exception as e:   # its own `git config --file` read can hang or fail like any git run
            prob = f"trust check failed: {e.__class__.__name__}"
        if prob:
            for t in tids:
                errors[t].append(f"meta repo: {prob}")
        else:
            try:
                out = _effect_git([*META_GIT_HARDEN, "--git-dir", str(gd), "log", "-F", *grep,
                                   "--format=%x1e%h%x1f%s", "--name-only", "--", ".prdt/overrides"], root)
                for rec in out.split("\x1e")[1:]:
                    head, _, files = rec.partition("\n")
                    h, _, subj = head.partition("\x1f")
                    if any(f.startswith(".prdt/overrides/") for f in files.splitlines()):
                        for t in tids:
                            if idres[t].search(subj):
                                cls[t].add("override")
                                ref[t] = ref[t] or h
            except _EffectGitError as e:
                for t in tids:
                    errors[t].append(f"meta repo: {e}")
    return {t: (_effect_order(cls[t]), ref[t], errors[t]) for t in tids}


def effect_uncommitted_overrides(root):
    """True when the meta work tree holds an uncommitted `.prdt/overrides` change. A meta repo that is absent
    or untrusted → False; a git failure raises _EffectGitError."""
    gd = meta_git_dir(root)
    if not gd.is_dir():
        return False
    try:
        if meta_git_trust_problem(root):
            return False
    except Exception:
        return False
    return bool(_effect_git([*META_GIT_HARDEN, "--git-dir", str(gd), "--work-tree", str(root),
                             "status", "--porcelain", "--", ".prdt/overrides"], root).strip())


def effect_uncommitted_classes(root):
    """Classes of scope paths with uncommitted changes (the E1 notice): the code repo's, and `override` when
    the meta work tree holds an uncommitted override change. A CLI change counts only when it adds a
    `[prdt …]` line. Raises _EffectGitError."""
    cls = set()
    if effect_uncommitted_overrides(root):
        cls.add("override")
    croot = code_root(root)
    if not (croot / ".git").exists():
        return _effect_order(cls)
    clis = []
    for line in _effect_git(["-C", str(croot), "status", "--porcelain", "-uall", "--", *EFFECT_CODE_PATHS],
                            croot).splitlines():
        old, _, new = line[3:].partition(" -> ")
        p = (new or old).strip().strip('"')
        cls |= _effect_path_classes(p)
        clis += [q.strip().strip('"') for q in (old, new) if q and _effect_is_cli(q.strip().strip('"'))]
    # body + parts judged as one text: a string moved between them (T-1585 split) adds nothing
    if clis and _effect_tag_net_added(
            "\n".join(_effect_show_or_empty(croot, f"HEAD:{p}") for p in clis),
            "\n".join((croot / p).read_text(encoding="utf-8", errors="replace") if (croot / p).is_file() else ""
                       for p in clis)):
        cls.add("hook text")
    return _effect_order(cls)


def _ticket_frame_sections(body):
    """{frame key: section text} of a ticket body (aliases resolved, e.g. `근거` → evidence)."""
    out = {}
    ms = list(H2_RE.finditer(body))
    for i, m in enumerate(ms):
        key, _exact = resolve_frame_heading(m.group(1))
        if key:
            end = ms[i + 1].start() if i + 1 < len(ms) else len(body)
            out[key] = out.get(key, "") + body[m.end():end]
    return out


def effect_line_findings(body):
    """The closed finding list over the `evidence` lines (scope not judged here):
    E2 no line · E3 case not in `problem` · E4 n < 3 · E5 no effect, no user quote · E6 not shown, no quote."""
    sec = _ticket_frame_sections(body)
    ev, prob = sec.get("evidence", ""), sec.get("problem", "")
    reps, nos = list(EFFECT_REPLAY_RE.finditer(ev)), list(EFFECT_NOSHOW_RE.finditer(ev))
    if not reps and not nos:
        return [{"code": "E2"}]
    out = []
    for m in reps:
        case = m.group("case")
        kb, nb, ka, na = (int(m.group(k)) for k in ("kb", "nb", "ka", "na"))
        if case not in prob:
            out.append({"code": "E3", "case": case})
        if nb < 3 or na < 3:
            out.append({"code": "E4", "case": case})
        if kb > nb or ka > na:   # k > n is not a count of n runs
            out.append({"code": "E4", "case": case, "k_over_n": f"before {kb}/{nb} · after {ka}/{na}"})
        if not (kb >= 1 and ka < kb) and not EFFECT_QUOTE_RE.search(m.group("tail")):
            out.append({"code": "E5", "case": case, "kb": kb, "ka": ka})
    for m in nos:
        if not EFFECT_QUOTE_RE.search(m.group("reason")):
            out.append({"code": "E6"})
    return out


def effect_check_problems(root, fm, body, tid, scope=None):
    """T-1440: the one effect check → {classes, ref, findings, errors}. `findings` is empty for a ticket
    out of scope. `scope` = this ticket's `effect_scopes()` entry a caller already holds (T-1526 R2)."""
    cls, ref, errors = scope if scope is not None else effect_scope(root, tid)
    return {"classes": cls, "ref": ref, "findings": effect_line_findings(body) if cls else [], "errors": errors}


def effect_finding_text(f, res):
    c = f["code"]
    case = one_line(f.get("case", ""))
    if c == "E2":
        return (f"it edits {' · '.join(res['classes'])} ({res['ref']}) and `evidence` has no "
                "`- replay: <case from problem> · before k/n · after k/n` (n≥3, live, no stub) or "
                "`- effect not shown: <reason> · user 「<reply>」` line")
    if c == "E3":
        return f"replay case `{case}` is not a string from problem"
    if c == "E4":
        if f.get("k_over_n"):
            return f"replay `{case}` has k > n ({f['k_over_n']})"
        return f"replay `{case}` has n < 3 per arm"
    if c == "E5":
        return f"replay `{case}` shows no effect (before {f['kb']}, after {f['ka']}) and has no `· user 「<reply>」`"
    return "`effect not shown` has no `· user 「<reply>」`"


def effect_deny_text(tid, res, worker=False):
    """The close refusal (E2 · E4 · E5 · E6), or None."""
    refs = [f for f in res["findings"] if f["code"] in EFFECT_REFUSING]
    if not refs:
        return None
    finding = "; ".join(effect_finding_text(f, res) for f in refs)
    if worker:
        nxt = "return `blocked` naming this close."
    else:
        acts = list(dict.fromkeys(_EFFECT_ACTS[f["code"]] for f in refs))
        nxt = "; ".join(acts) + "; then close again."
    return f"{EFFECT_TAG} close of {one_line(tid)} refused: {finding}. Next: {nxt}"


def effect_check_due(fm):
    """The ONE date rule — `fmt --check` · doctor · the close gate all call it. Binds a `done` ticket closed on/after EFFECT_CHECK_LANDING_DATE. No `closed:` →
    judged by `created` (a ticket is closed after it is created); a malformed `closed:` is checked, never read
    as old (T-715). Pre-frame tickets (created before TICKET_FRAME_LANDING_DATE) are skipped like `fmt`."""
    if fm.get("status") != "done":
        return False
    created = fm.get("created")
    cv = isinstance(created, str) and bool(TICKET_CREATED_DATE_RE.match(created))
    if cv and created < TICKET_FRAME_LANDING_DATE:
        return False
    closed = fm.get("closed")
    if isinstance(closed, str) and TICKET_CREATED_DATE_RE.match(closed):
        return closed >= EFFECT_CHECK_LANDING_DATE
    if closed in (None, ""):
        return not cv or created >= EFFECT_CHECK_LANDING_DATE
    return True


def effect_today():
    """The day a close write happens: PRDT_EFFECT_TODAY (YYYY-MM-DD, a test's injected clock) else the local date."""
    v = os.environ.get("PRDT_EFFECT_TODAY", "")
    return v if TICKET_CREATED_DATE_RE.match(v) else datetime.now().strftime("%Y-%m-%d")


def effect_gate_due(fm):
    """The close gate sees the MOMENT: a write moving a ticket to done on/after EFFECT_CHECK_LANDING_DATE is
    the close, whatever `closed:` it carries or lacks (the write dates it). Frame-cutoff tickets stay skipped.
    Before the landing date the stored-date rule (`effect_check_due`) applies, as for fmt · doctor."""
    if fm.get("status") != "done":
        return False
    created = fm.get("created")
    if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
        return False
    return effect_today() >= EFFECT_CHECK_LANDING_DATE or effect_check_due(fm)


def effect_report(root, fm, body, tid, scopes=None):
    """(problems, notes) for `fmt --check` · doctor: one `effect check — …` line per finding, and a
    `not run` note when no scope could be read (never counted as a violation). `scopes` = an
    `effect_scopes()` result covering the due tickets (T-1526 R2: one git pass for all of them)."""
    if not effect_check_due(fm):
        return [], []
    res = effect_check_problems(root, fm, body, tid, (scopes or {}).get(tid))
    probs = [f"effect check — {effect_finding_text(f, res)}" for f in res["findings"]]
    notes = [f"effect check not run — {e}" for e in res["errors"]] if not res["classes"] else []
    return probs, notes


def cmd_tickets_effect_gate():
    """`prdt tickets effect-check --gate` — prdt-worktree-guard.sh's close refusal. stdin JSON
    {root, path, content (the ticket AFTER the write), worker} → stdout JSON {deny, notice}. Exits 0 always;
    any failure is a `notice` (not checked), never a deny."""
    out, tid = {"deny": None, "notice": None}, "?"
    try:
        req = json.loads(sys.stdin.read() or "{}")
        root, path, content = Path(req["root"]), Path(req["path"]), req["content"]
        tid = path.stem
        if not isinstance(content, str) or not (root / ".prdt").is_dir():
            raise ValueError("bad request")
        fm, _ = parse_frontmatter_text(content)
        tid = fm["id"] if isinstance(fm.get("id"), str) and fm.get("id") else tid
        if effect_gate_due(fm):
            _hdr, body = split_ticket_header_body(content)
            res = effect_check_problems(root, fm, body, tid)
            out["deny"] = effect_deny_text(tid, res, worker=bool(req.get("worker")))
            if not res["classes"] and res["errors"]:
                out["notice"] = EFFECT_NOT_CHECKED.format(tid=one_line(tid), why=one_line("; ".join(res["errors"])))
    except Exception as e:
        out = {"deny": None, "notice": EFFECT_NOT_CHECKED.format(tid=one_line(tid), why=f"check failed: {e.__class__.__name__}")}
    print(json.dumps(out, ensure_ascii=False))


# a write that says done in any spelling: `status: "done"` · `status:done` · a bare `done` line of an Edit
_EFFECT_DONE_RE = re.compile(r"^[ \t]*(?:status:[ \t]*)?['\"]?done['\"]?[ \t]*$", re.M)


def _effect_written_text(ev):
    tin = ev.get("tool_input") or {}
    if ev.get("tool_name") == "Write":
        return tin.get("content") or ""
    if ev.get("tool_name") == "Edit":
        return tin.get("new_string") or ""
    return "\n".join(e.get("new_string") or "" for e in (tin.get("edits") or []) if isinstance(e, dict))


def _effect_notice_lines(root, ev, tid, text, fm):
    """T-1440 PostToolUse notices after a close write (the write's own text sets `status: done`):
    E3 (replay case not copied from `problem`) and E1 (no commit names the ticket while the code repo holds
    uncommitted scope changes). Each line once per ticket per session (run/prior-tickets/<session>.json,
    key `effect:<tid>`). Any failure → no line."""
    try:
        created = fm.get("created")
        if fm.get("status") != "done" or not _EFFECT_DONE_RE.search(_effect_written_text(ev)):
            return []
        if isinstance(created, str) and TICKET_CREATED_DATE_RE.match(created) and created < TICKET_FRAME_LANDING_DATE:
            return []
        _hdr, body = split_ticket_header_body(text)
        res = effect_check_problems(root, fm, body, tid)
        t = one_line(tid)
        lines = [f"{EFFECT_TAG} {t}: replay case `{one_line(f['case'])}` is not a string from problem; copy it from there."
                 for f in res["findings"] if f["code"] == "E3"]
        if not res["classes"] and not res["errors"]:
            u = effect_uncommitted_classes(root)
            if u:
                code_u = [c for c in u if c != "override"]
                where = []
                if code_u:
                    where.append(f"the code repo has uncommitted {' · '.join(code_u)} changes")
                if "override" in u:
                    where.append("the meta repo has uncommitted override changes")
                lines.append(f"{EFFECT_TAG} {t} closed while {' and '.join(where)} and no "
                             f"commit names {t}: if they are its work, reopen, commit with ({t}), close again.")
        if not lines:
            return []
        seen_p = _prior_seen_path(ev.get("session_id"))
        seen = {}
        if seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        key = f"effect:{tid}"
        already = set(seen.get(key) or [])
        new = [ln for ln in lines if ln not in already]
        if new and seen_p is not None:
            seen[key] = sorted(already | set(new))
            _prior_seen_save(seen_p, seen)
        return new
    except Exception:
        return []


# ── T-746: hand-offs open the static viewer at the item ──────────────────────
# The viewer generator lives in the prdt CHECKOUT (`packages/viewer/`, its own
# workspace package since T-871),
# never in the project: found the same way the drift checks find their repo
# (self-reference first, then PRDT_REPO), so a project with no code checkout
# of its own still gets a viewer. Output is a derived cache under the
# project's `.prdt/scratch/viewer/` — `scratch/` is already in both meta
# exclude lists (META_EXCLUDE_DEFAULT · core DEFAULT_META_EXCLUDE), so the
# regenerated page never reaches the meta backup. Regenerated on every
# hand-off/open (~1.2 s on this repo's corpus, 2026-09-28), so what opens is
# current without the user running anything.
VIEWER_REL = Path(".prdt") / "scratch" / "viewer"
VIEWER_JUMP_DIR = "at"


# The generator's own inputs (T-871: `packages/viewer` is its own workspace
# package): the bare imports (`marked`, `subset-font` — lib/render.mjs ·
# lib/font-subset.mjs) and the Pretendard woff2 files it embeds, all under
# `packages/viewer/node_modules`, plus the tokens file it reads from the
# sibling `packages/gui`. Ordered as reported. Read from the CHECKOUT, never
# from `.prdt/scratch`. The fix is the exact command install.sh §1c runs
# (`prdt update` re-runs it), which installs only these — never electron.
VIEWER_PACKAGES = ("marked", "subset-font", "mermaid")  # T-1063: mermaid draws the diagrams (T-1049)
VIEWER_PRETENDARD_REL = Path("node_modules") / "pretendard" / "dist" / "web" / "static" / "woff2"
VIEWER_TOKENS_REL = Path("gui") / "src" / "styles" / "tokens.css"
VIEWER_MERMAID_WARN_MARK = "PRDT_VIEWER_WARN mermaid-missing"  # printed by viewer/lib/render.mjs
VIEWER_INSTALL_CMD = "pnpm install --frozen-lockfile --filter @productune/viewer --ignore-scripts"


def _viewer_diagnose():
    """T-868: `(cli, None)` when this machine can run the viewer generator, or
    `(None, "<cause as a fact> — <the one fix>")` naming the first cause that
    stops it: node not on PATH · no prdt checkout · `cli.mjs` missing · a named
    input missing under `packages/viewer` (T-871) or the tokens file under
    `packages/gui`. Static — it never runs the generator (a run that fails is
    `viewer_generate`'s cause)."""
    if shutil.which("node") is None:
        return None, "node 가 PATH 에 없어요 — node 를 설치한 뒤 다시 실행하세요 (예: `brew install node`)"
    bases = list(_repo_root_candidates())
    if not bases:
        env = prdt_home() / "prdt.env"
        repo = prdt_repo_from_env()
        if repo:
            fact = f"prdt 체크아웃을 찾지 못했어요 — {env} 의 PRDT_REPO={repo} 에 scripts/prdt 가 없어요"
        else:
            fact = f"prdt 체크아웃을 찾지 못했어요 — {env} 에 PRDT_REPO 가 없어요"
        return None, f"{fact}. prdt 체크아웃에서 `packages/core/scripts/install.sh` 를 다시 실행하세요"
    for base in bases:
        viewer = base.parent / "viewer"
        if (viewer / "cli.mjs").is_file():
            break
    else:
        cli = bases[0].parent / "viewer" / "cli.mjs"
        return None, (f"뷰어 생성기 {cli} 가 없어요 — 이 체크아웃이 불완전해요. "
                      f"`prdt update` 로 체크아웃을 갱신하세요")
    code = base.parent.parent
    fix = f"`cd {code} && {VIEWER_INSTALL_CMD}`"
    modules = viewer / "node_modules"
    if not modules.is_dir():
        return None, f"{modules} 가 없어요 — 뷰어 의존성이 설치되지 않았어요. {fix}"
    missing = [pkg for pkg in VIEWER_PACKAGES if not (modules / pkg / "package.json").is_file()]
    if not (viewer / VIEWER_PRETENDARD_REL).is_dir():
        missing.append("pretendard")
    if missing:
        return None, (f"{modules} 에 {', '.join(missing)} 가 없어요 — 설치된 의존성이 뷰어 생성기보다 오래됐어요. {fix}")
    tokens = base.parent / VIEWER_TOKENS_REL
    if not tokens.is_file():
        return None, (f"{tokens} 가 없어요 — 이 체크아웃이 불완전해요. "
                      f"`prdt update` 로 체크아웃을 갱신하세요")
    return viewer / "cli.mjs", None


def _viewer_generator():
    return _viewer_diagnose()[0]


def viewer_problem():
    """The cause text `_viewer_diagnose` names, or None when the generator can run."""
    return _viewer_diagnose()[1]


def viewer_doctor_warnings():
    """`prdt doctor`: the same finding `prdt viewer` prints; silent when it works."""
    problem = viewer_problem()
    return [f"viewer: 뷰어를 만들 수 없어요 — {problem}"] if problem else []


def _first_error_line(text):
    """The first stderr line worth quoting: the first line naming an `Error`,
    else the first non-empty one (node prints `node:internal/…:NN` and a code
    frame ahead of the message)."""
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    for l in lines:
        if re.search(r"\w*Error\b", l):
            return l[:300]
    return lines[0][:300] if lines else ""


def state_open_dir(root, parts, create=True):
    """T-842 / T-905: `(fd, None)` — a descriptor of `<root>/<parts…>` (created as
    needed), opened one component at a time with O_NOFOLLOW — or `(None,
    (rel, kind))` naming the first component that stopped the walk, `kind` one
    of "symlink", "file" (a regular file), "notdir", "noopen" (no permission to open it), "nocreate" (no
    permission to create it in its parent), "other". `.prdt/scratch/**` lives in a
    repository whose author may have committed a symlink there (`viewer ->
    ~/somewhere`); a writer that resolved the path string would create, rename
    or truncate files at the link's target, outside this project. mkdir with
    dir_fd never follows a link at its final component (EEXIST), and the
    O_NOFOLLOW open right after refuses it. `create=False` walks only what
    exists (a missing component is kind "missing"). This is the ONE directory
    walk every state writer shares (`state_write` · `state_append` · `open_db`
    · the viewer scratch folder) — T-905."""
    try:
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        return None, (".", "other")
    rel = Path()
    for part in parts:
        rel = rel / part
        try:
            if create:
                try:
                    os.mkdir(part, 0o755, dir_fd=fd)
                except FileExistsError:
                    pass
            nfd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        except OSError as e:
            # T-850: classify with lstat relative to the same parent descriptor,
            # so the message names the real cause, never a link that is not there.
            try:
                st = os.stat(part, dir_fd=fd, follow_symlinks=False)
            except OSError:
                st = None
            os.close(fd)
            if st is not None and stat.S_ISLNK(st.st_mode):
                kind = "symlink"
            elif st is not None and stat.S_ISREG(st.st_mode):
                kind = "file"
            elif st is not None and not stat.S_ISDIR(st.st_mode):
                kind = "notdir"
            elif st is None and not create and e.errno == errno.ENOENT:
                kind = "missing"
            elif e.errno in (errno.EACCES, errno.EPERM):
                kind = "noopen" if st is not None else "nocreate"
            else:
                kind = "other"
            return None, (rel.as_posix(), kind)
        os.close(fd)
        fd = nfd
    return fd, None


def _open_scratch_dir(root, parts):
    """A descriptor of `<root>/<parts…>` (see `state_open_dir`), or None."""
    return state_open_dir(root, parts)[0]


class StateLinkError(OSError):
    """A state write refused because a path component is a symlink (or is not
    what the writer needs there). An OSError, so the older best-effort
    `except OSError` sites keep degrading; a bare one reaching `__main__`
    prints one line and exits 1 (T-905)."""


def _state_rel(root, path):
    root = Path(os.path.abspath(root))
    rel = Path(os.path.abspath(path)).relative_to(root)
    if not rel.parts:
        raise ValueError(f"state path {path} is the root itself")
    return rel


def _state_dir_or_raise(root, rel, create):
    fd, problem = state_open_dir(root, rel.parts[:-1], create=create)
    if fd is None:
        where, kind = problem
        if kind == "missing":
            raise FileNotFoundError(errno.ENOENT, "no such directory", str(rel.parent))
        shown = where
        raise StateLinkError(errno.ELOOP if kind == "symlink" else errno.ENOTDIR,
                             f"{shown} is {'a symlink' if kind == 'symlink' else 'not a plain directory (' + kind + ')'}"
                             " — not followed")
    return fd


def _state_tree_link(top, depth=2):
    """First symlink inside `top` down to `depth` levels (never followed), as a
    path relative to `top`'s parent, or None."""
    top = Path(top)
    try:
        if not top.is_dir() or top.is_symlink():
            return None
        stack = [(top, 0)]
        while stack:
            d, n = stack.pop()
            for e in os.scandir(d):
                if e.is_symlink():
                    return str(Path(e.path).relative_to(top.parent))
                if n + 1 < depth and e.is_dir(follow_symlinks=False):
                    stack.append((Path(e.path), n + 1))
    except OSError:
        return None
    return None


def _new_file_mode():
    """0o666 & ~umask — what `Path.write_text` gives a new file."""
    um = os.umask(0)
    os.umask(um)
    return 0o666 & ~um


def state_write(root, path, text, mode=None, create_dirs=True, sync=False):
    """T-905: the one Python writer for project-local state (`.prdt/**`, the
    docs the CLI scaffolds, `meta.git/info/exclude`). `path` must sit under
    `root`; every component below `root` is walked with O_NOFOLLOW from a
    directory descriptor (`state_open_dir`), a link — or a non-regular file —
    at ANY component, the last included, raises `StateLinkError` with the
    victim untouched. The text lands through a temp created O_EXCL|O_NOFOLLOW
    in that same directory and is renamed over the name by descriptor, so no
    string path is re-resolved after the check. `mode=None` keeps the existing
    file's permission bits (a new file gets 0o644); an explicit `mode` is
    exact, regardless of umask. `sync=True` fsyncs the temp before the rename (and the
    directory after), so a crash never leaves the name zero-length. `root` itself is the
    caller's trust anchor."""
    rel = _state_rel(root, path)
    note_home_write(Path(root) / rel)
    dfd = _state_dir_or_raise(root, rel, create_dirs)
    try:
        name = rel.name
        try:
            st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        except FileNotFoundError:
            st = None
        if st is not None and not stat.S_ISREG(st.st_mode):
            raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is "
                                 f"{'a symlink' if stat.S_ISLNK(st.st_mode) else 'not a regular file'} — not followed")
        if mode is None:
            mode = stat.S_IMODE(st.st_mode) if st is not None else _new_file_mode()
        tmp = f".{name}.{os.getpid()}.tmp"
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
        for attempt in (0, 1):
            try:
                fd = os.open(tmp, flags, 0o600, dir_fd=dfd)
                break
            except FileExistsError:
                if attempt:
                    raise
                os.unlink(tmp, dir_fd=dfd)  # a leftover or a planted link — removed, never opened
        try:
            os.fchmod(fd, mode)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
                if sync:
                    f.flush()
                    os.fsync(f.fileno())
            os.rename(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
            if sync:
                try:
                    os.fsync(dfd)
                except OSError:
                    pass
        except BaseException:
            try:
                os.unlink(tmp, dir_fd=dfd)
            except OSError:
                pass
            raise
    finally:
        os.close(dfd)
    return Path(path)


def state_append(root, path, text, mode=0o666, create_dirs=True):
    """T-905: `state_write`'s appending twin — directory chain walked with
    O_NOFOLLOW, the file itself opened O_APPEND|O_NOFOLLOW (a link there fails
    with ELOOP, mapped to `StateLinkError`). An existing file keeps its mode."""
    rel = _state_rel(root, path)
    note_home_write(Path(root) / rel)
    dfd = _state_dir_or_raise(root, rel, create_dirs)
    try:
        try:
            fd = os.open(rel.name, os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, mode, dir_fd=dfd)
        except OSError as e:
            if e.errno in (errno.ELOOP, errno.EMLINK):
                raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is a symlink — not followed") from e
            raise
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise StateLinkError(errno.ELOOP, f"{rel.as_posix()} is not a regular file")
            f.write(text)
    finally:
        os.close(dfd)
    return Path(path)


if __name__ != "__main__":
    _trace_cmd("*")  # T-1584: here, not at the top — state_append must exist


def viewer_scratch_safe(root):
    """True when `<root>/.prdt/scratch/viewer/` is a real directory chain
    (created if missing) — see `state_open_dir`."""
    fd = _open_scratch_dir(root, VIEWER_REL.parts)
    if fd is None:
        return False
    os.close(fd)
    return True


def viewer_scratch_problem(root):
    """T-850: why `prdt viewer` cannot write its folder — `(rel, kind)` as in
    `state_open_dir`, or "nowrite" for an existing viewer folder that cannot be
    written — or None when the folder chain is usable."""
    fd, problem = state_open_dir(root, VIEWER_REL.parts)
    if fd is None:
        return problem
    try:
        if not os.access(".", os.W_OK | os.X_OK, dir_fd=fd):
            return VIEWER_REL.as_posix(), "nowrite"
    except (OSError, NotImplementedError):
        pass
    finally:
        os.close(fd)
    return None


def viewer_scratch_message(rel, kind):
    """The `prdt viewer` refusal for `viewer_scratch_problem`'s answer."""
    if kind == "symlink" and rel == ".prdt":
        # T-850 (review C1): `.prdt` holds po-state, config, index.db and
        # meta.git — never tell the user to delete it.
        return ("prdt viewer: .prdt 가 심볼릭 링크라서 뷰어를 만들지 않았어요 — prdt 는 이 링크를 따라가지 않아요. "
                ".prdt 를 링크로 둔 구성에서는 뷰어를 자동으로 만들지 않아요.")
    if kind == "symlink":
        return (f"prdt viewer: {rel} 가 심볼릭 링크라서 뷰어를 만들지 않았어요 — 링크가 가리키는 폴더는 두고, "
                f"{rel} 링크 자체만 지운 뒤 다시 실행하세요.")
    if kind == "file":
        return f"prdt viewer: {rel} 가 폴더가 아니라 일반 파일이라서 뷰어를 만들지 않았어요."
    if kind == "notdir":
        return f"prdt viewer: {rel} 가 폴더가 아니라서 뷰어를 만들지 않았어요."
    if kind == "nowrite":
        return f"prdt viewer: {rel} 폴더에 쓰기 권한이 없어서 뷰어를 만들지 않았어요."
    if kind == "noopen":
        return f"prdt viewer: {rel} 폴더를 열 권한이 없어서 뷰어를 만들지 않았어요."
    if kind == "nocreate":
        parent = Path(rel).parent.as_posix()
        return (f"prdt viewer: {parent} 폴더에 쓰기 권한이 없어서 {rel} 폴더를 만들지 못했어요 — "
                f"뷰어를 만들지 않았어요.")
    return f"prdt viewer: {rel} 를 열지 못해서 뷰어를 만들지 않았어요."


_VIEWER_BUNDLE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_VIEWER_TICKET_PAGE_RE = re.compile(r"^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+\.html$")


def _viewer_bundle_name(name):
    if not isinstance(name, str) or not _VIEWER_BUNDLE_NAME_RE.match(name) or name in (".", ".."):
        raise ValueError(f"unsafe file name in the viewer bundle: {name!r}")
    return name


def _viewer_prune(root, parts, keep, match):
    """Unlink the plain files (and links, never followed) in `<root>/<parts>`
    that `match` selects and `keep` does not name — by directory descriptor,
    so a folder swapped for a link meanwhile is not walked. A missing or
    link-holding folder prunes nothing."""
    fd, problem = state_open_dir(root, parts, create=False)
    if fd is None:
        return
    try:
        with os.scandir(fd) as it:
            names = [e.name for e in it if match(e)]
        for name in names:
            if name not in keep:
                try:
                    os.unlink(name, dir_fd=fd)
                except OSError:
                    pass
    finally:
        os.close(fd)


def _viewer_refused(rel, kind):
    """One stderr line for a viewer path `state_write` refused (T-908)."""
    what = "심볼릭 링크" if kind == "symlink" else f"폴더/일반 파일이 아닌 항목({kind})"
    print(f"prdt viewer: {rel} 가 {what}라서 쓰지 않고 건너뛰었어요 — 링크 자체를 지우면 다시 만들어요.", file=sys.stderr)


def viewer_apply_bundle(root, bundle):
    """T-908: land the generator's `--emit` bundle under `<root>/.prdt/scratch/
    viewer/` through `state_write` (link refused at every component, existing
    file modes kept, a new file follows umask), in the generator's own order:
    data files → page → build id → `at/` pages → prune. A link at the viewer
    folder chain or a written file raises `StateLinkError`; an `at/` that is a
    link skips only the ticket pages (the page itself is still fresh)."""
    base = Path(root) / VIEWER_REL
    for f in bundle["files"]:
        state_write(root, base / _viewer_bundle_name(f["name"]), f["content"])
    keep_at = set()
    at_rel = (*VIEWER_REL.parts, VIEWER_JUMP_DIR)
    afd, aprob = state_open_dir(root, at_rel, create=True)
    if afd is None:
        # a link (or non-folder) at at/ or above: no ticket page is written or
        # pruned, the page itself is already fresh — one line names the path
        _viewer_refused(aprob[0], aprob[1])
        at_ok = False
    else:
        os.close(afd)
        at_ok = True
    for f in bundle["at"]:
        name = _viewer_bundle_name(f["name"])
        keep_at.add(name)
        if not at_ok:
            continue
        target = base / VIEWER_JUMP_DIR / name
        try:
            cur = target.read_text(encoding="utf-8") if target.is_file() and not target.is_symlink() else None
        except OSError:
            cur = None
        if cur == f["content"]:
            continue
        try:
            state_write(root, target, f["content"])
        except StateLinkError:
            # this one page is a link: skipped, the others still refresh
            _viewer_refused((Path(*at_rel) / name).as_posix(), "symlink")
    if at_ok:
        _viewer_prune(root, at_rel, keep_at,
                      lambda e: _VIEWER_TICKET_PAGE_RE.match(e.name) and
                      (e.is_file(follow_symlinks=False) or e.is_symlink()))
    prune = bundle.get("prune") or {}
    keep = {f["name"] for f in bundle["files"]}
    pre, suf = prune.get("dataPrefix"), prune.get("dataSuffix")
    if pre and suf:
        _viewer_prune(root, VIEWER_REL.parts, keep,
                      lambda e: e.name.startswith(pre) and e.name.endswith(suf) and e.is_file(follow_symlinks=False))


def viewer_generate(root):
    """`(page, None)` after regenerating `<root>/.prdt/scratch/viewer/viewer.html`,
    or `(None, cause)` — the cause as `_viewer_diagnose` or the failed run names
    it (T-868); a viewer directory chain holding a symlink (T-842) writes
    nothing and answers with the scratch message."""
    cli, problem = _viewer_diagnose()
    if cli is None:
        return None, problem
    node = shutil.which("node")
    scratch = viewer_scratch_problem(root)
    if scratch:
        return None, viewer_scratch_message(*scratch).replace("prdt viewer: ", "", 1)
    out = Path(root) / VIEWER_REL / "viewer.html"
    # T-908: the generator only NAMES the page (`--out`) and emits the whole
    # bundle on stdout (`--emit`); every file lands below through `state_write`,
    # walked from `root` with O_NOFOLLOW per write, so a folder swapped for a
    # link after the check above is refused instead of followed (T-850 race).
    fix = f"직접 실행해 전체 오류를 보세요: `{node} {cli} --repo-root {root} --out {out} --emit >/dev/null`"
    try:
        r = subprocess.run([node, str(cli), "--repo-root", str(root), "--out", str(out), "--emit"],
                           capture_output=True, text=True, encoding="utf-8", timeout=120)
    except subprocess.TimeoutExpired:
        return None, f"뷰어 생성기가 120초 안에 끝나지 않았어요. {fix}"
    except OSError as e:
        return None, f"뷰어 생성기를 실행하지 못했어요 — {e}. {fix}"
    bundle = None
    if r.returncode == 0:
        try:
            bundle = json.loads(r.stdout)
        except ValueError:
            bundle = None
    if bundle is None:
        first = _first_error_line(r.stderr) or f"종료 코드 {r.returncode}, 오류 출력 없음"
        return None, f"뷰어 생성기가 실패했어요 — {first}. {fix}"
    try:
        viewer_apply_bundle(root, bundle)
    except (OSError, KeyError, TypeError, ValueError) as e:
        return None, f"뷰어 파일을 쓰지 못했어요 — {e}. 링크로 막힌 파일이면 그 링크 자체를 지우고 다시 실행하세요."
    if not out.is_file():
        return None, f"뷰어 생성기가 {out.name} 을 내보내지 않았어요. {fix}"
    # T-1063: a page with a diagram whose renderer (mermaid) could not load still
    # builds, the diagram as source — say so once, naming the fix.
    if VIEWER_MERMAID_WARN_MARK in (r.stderr or ""):
        print(f"prdt viewer: 다이어그램이 있는 페이지인데 mermaid 의존성을 불러오지 못해 그림 대신 원문으로 보여요 — "
              f"`cd {cli.parent.parent.parent} && {VIEWER_INSTALL_CMD}`", file=sys.stderr)
    # T-850 (review C3): a success clears the regen worker's failure stamp, so
    # the next doc write regenerates at once instead of waiting out the backoff.
    # unlink never follows a link; the directory chain is re-walked with O_NOFOLLOW.
    fd = _open_scratch_dir(root, VIEWER_REL.parts)
    if fd is not None:
        try:
            os.unlink(".regen-failed", dir_fd=fd)
        except OSError:
            pass
        finally:
            os.close(fd)
    return out, None


def viewer_regenerate(root):
    """The regenerated page's path, or None (see `viewer_generate` for why)."""
    return viewer_generate(root)[0]


def _auto_open_hook():
    """prdt-auto-open.sh beside this CLI (a checkout's scripts/hooks/), else
    the installed mirror's (~/.prdt/hooks/) — the T-802 regen worker lives
    there, one copy for the Write/Edit hook and the CLI (T-838)."""
    for hook in (Path(__file__).resolve().parent / "hooks" / "prdt-auto-open.sh",
                 prdt_home() / "hooks" / "prdt-auto-open.sh"):
        if hook.is_file():
            return hook
    return None


def schedule_docs_viewer_regen():
    """T-838: after a subcommand changed a viewer-read document, hand each
    touched project to the T-802 worker (`prdt-auto-open.sh --regen <root>`)
    as a detached process, and return at once: the command never waits on a
    regen, never opens anything, and never fails because of one — every error
    here is swallowed. Only a project whose viewer.html already exists is
    refreshed: a project that never generated its viewer has nothing stale to
    read. The worker regenerates with `$PRDT_BIN`, set here to this same CLI
    when the caller did not set it."""
    if not _DOCS_WRITTEN:
        return
    try:
        roots = [r for r in sorted(_DOCS_WRITTEN)
                 if (Path(r) / VIEWER_REL / "viewer.html").is_file()]
        hook = _auto_open_hook() if roots else None
        bash = shutil.which("bash") if hook else None
        if not bash:
            return
        env = dict(os.environ)
        if not env.get("PRDT_BIN"):
            me = Path(__file__).resolve()
            if os.access(me, os.X_OK):
                env["PRDT_BIN"] = str(me)
        for r in roots:
            subprocess.Popen([bash, str(hook), "--regen", r], env=env,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception:  # noqa: BLE001 — a regen must never fail the command that asked for it
        pass
    finally:
        _DOCS_WRITTEN.clear()


# T-1303: the release notes the viewer reads — the fixed path in
# packages/viewer/lib/collect.mjs `RELEASES_REL` (T-883; a project whose code
# folder is not `code/` has no release-notes view yet — backlog T-1085).
VIEWER_RELEASES_REL = "code/docs/RELEASES.md"


def viewer_release_missing_message(ver, versions):
    """T-1435: the one error line for a release-notes version the file lacks
    (the `--release` form and the `path#version` form share it)."""
    shown = " · ".join(versions[:5]) + (" …" if len(versions) > 5 else "") if versions else "없음"
    return f"prdt viewer: {VIEWER_RELEASES_REL} 에 {ver} 절이 없어요. 있는 절: {shown}"


def viewer_release_match(ver, versions):
    """T-1444: the file's own `## <version>` token that names the same release as
    `ver`, or None. Same-version = the missing components filled with zero
    (contracts §Fixed paths: `v1.12` ≡ `v1.12.0`); `v1.12.1` stays another one."""
    def key(v):
        m = re.fullmatch(r"v?(\d+(?:\.\d+){0,2})", (v or "").strip(), re.ASCII)
        if not m:
            return None
        parts = [int(x) for x in m.group(1).split(".")]
        return tuple(parts + [0] * (3 - len(parts)))
    if ver in versions:
        return ver
    k = key(ver)
    return next((v for v in versions if k is not None and key(v) == k), None)


def viewer_release_versions(root):
    """The `## <version>` tokens of the viewer's RELEASES.md in file order, or
    None when that file is missing or unreadable."""
    try:
        text = (Path(root) / VIEWER_RELEASES_REL).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    return [v for v, _ in _parse_all_releases(text)]


def viewer_anchor(root, target):
    """The viewer `#id` for `target` (a ticket id or a file path), or None when
    the viewer only summarizes that file (an `.html` mockup, an image, …) —
    the caller then opens the file itself. Keys mirror the page's own anchor
    table (render.mjs `buildAnchors`): ticket → its id, wiki page → its slug,
    any other document → its repo-relative path."""
    if re.fullmatch(r"T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+", target):
        return target
    # T-973: a `path#section` target (the `[ctx].prd_path` form,
    # `docs/prd/PRD.md#v1.13`) names the document — the viewer opens a PRD as
    # one pane, so the section part is dropped, never read as part of a filename.
    # T-1303: RELEASES.md keeps it — `#<version>` opens that version's section.
    target, _, frag = target.partition("#")
    target = target or "#" + frag
    p = Path(target)
    p = (p if p.is_absolute() else Path.cwd() / p).resolve()
    try:
        rel = p.relative_to(Path(root).resolve()).as_posix()
    except ValueError:
        return None
    # T-1104: classify by the As-Is shape (`docs/<p>/x` / `docs/_shared/x` →
    # `docs/x`); the anchor itself stays the real repo-relative path.
    real, rel = rel, docs_as_is_rel(root, rel)
    if real == VIEWER_RELEASES_REL:
        # T-1303: the release-notes view; a section the file does not have
        # opens the view itself (the page has no anchor for it).
        if not p.is_file():
            return None
        hit = viewer_release_match(frag, viewer_release_versions(root) or []) if frag else None
        return f"{real}#{hit}" if hit else real
    # T-973: an artifact is carried by manifest membership, any extension
    # (the page's buildAnchors keys every manifest entry); everything else
    # the viewer carries is a markdown file that must exist — a path to
    # nothing gets the file fallback, never a jump link to nothing.
    if not rel.startswith("docs/artifacts/") and not (rel.endswith(".md") and p.is_file()):
        return None
    if rel.startswith("docs/tickets/"):
        fm = parse_frontmatter(p) if p.is_file() else None
        fm = fm[0] if isinstance(fm, tuple) else fm
        return str((fm if isinstance(fm, dict) else {}).get("id") or p.stem)
    if rel.startswith("docs/wiki/") and rel.count("/") == 2:
        return p.stem
    if rel == "docs/prd/PRD.md" or re.fullmatch(r"docs/prd/versions/[^/]+\.md", rel) \
            or re.fullmatch(r"docs/features/[^/]+\.md", rel):
        return real
    if rel.startswith("docs/artifacts/"):
        # T-785 code review #6: the page's own anchor table (buildAnchors)
        # keys an artifact entry off `docs/artifacts/manifest.json` alone —
        # this must read the SAME one source, not re-derive "looks like an
        # artifact path" from the string shape. A path not yet in the
        # manifest (written, not synced with `prdt artifacts sync`) has no
        # anchor on the page; returning one here would jump to a hash the
        # page never draws, landing on its "stale" notice instead of the
        # file the caller can still open directly.
        bucket, _, art_path = rel[len("docs/artifacts/"):].partition("/")
        if art_path:
            # T-1218: the manifest of the product folder the path sits in.
            prod = _product_from_docs_path(root, real, project_products(root))
            entries, _err, _malformed, _present = read_artifact_manifest(root, prod)
            if (bucket, art_path) in entries:
                return real
        return None
    return None


def viewer_jump(viewer_html, key):
    """A tiny page next to the viewer that forwards to `viewer.html#<key>`.
    Links and `open` point at THIS file, not at `viewer.html#…` directly: a
    `file://` URL handed to macOS `open` (or clicked in a terminal) goes
    through LaunchServices as a document path, and the fragment is not
    guaranteed to survive that trip."""
    import html, urllib.parse
    jdir = Path(viewer_html).parent / VIEWER_JUMP_DIR
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", key)
    if safe != key:
        safe += "-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:8]
    frag = urllib.parse.quote(key, safe="/-._~")
    page = jdir / f"{safe}.html"
    # T-1076: the viewer's own file name, never a hardcoded `viewer.html`
    # (same bytes as jump-pages.mjs's jumpPageContent for the same name).
    name = Path(viewer_html).name
    href = html.escape(urllib.parse.quote(name, safe="-._~!*'()"))
    body = ('<!doctype html><meta charset="utf-8">'
            f'<meta http-equiv="refresh" content="0;url=../{href}#{html.escape(frag)}">'
            f'<a href="../{href}#{html.escape(frag)}">{html.escape(name)}#{html.escape(key)}</a>\n')
    # T-842 / T-908: written through `state_write` — every component from the
    # project root walked with O_NOFOLLOW (a symlinked `at/`, `viewer/`,
    # `scratch/`, `.prdt/` or page → None, and the caller links the file
    # itself), temp + rename in the same directory, exact 0o644.
    root = Path(viewer_html).parent.parent.parent.parent
    try:
        state_write(root, page, body, mode=0o644)
    except OSError:
        return None
    return page


def file_url_path(p):
    """T-1219: a path as the `file://` target of a markdown link — percent-encoded
    (`/` kept), so `)` `(` `[` `]` space and Hangul in a folder name never end the
    link early or open a second one."""
    import urllib.parse
    return urllib.parse.quote(str(p), safe="/")


def viewer_links(root, targets, labels=None):
    """Resolve each target to a paste-ready `[label](file://…)` line: a viewer
    link at the item when the viewer shows it, the file itself otherwise (and
    whenever the viewer cannot be generated). `labels[target]` overrides the
    fallback file path (tickets: the md path from the index).

    T-794: this never opens anything itself — the CLI has no way to tell a
    worker's call from the PO's own (the discriminator, `agent_type` on the
    Claude Code event, exists only to a registered hook, never to a plain
    subprocess). Printing the link is the whole job here; a main-session-only
    PostToolUse(Bash) hook (prdt-auto-open.sh) reads a completed `prdt` Bash
    call's own printed stdout for this exact `[label](file://…)` shape and
    opens it — never firing for a worker's identical call, and honouring a
    literal `--no-open` on that same command line."""
    labels = labels or {}
    keys = {t: viewer_anchor(root, t) for t in targets}
    viewer, problem = viewer_generate(root) if any(keys.values()) else (None, None)
    if problem:
        # T-868: the markdown fallback below stays; one stderr line says why.
        print(f"prdt: 뷰어 링크 대신 파일 링크를 냈어요 — {problem}", file=sys.stderr)
    lines = []
    for t in targets:
        key = keys[t]
        jump = viewer_jump(viewer, key) if key and viewer else None
        if jump:
            dest, label = jump, key
        else:
            dest = Path(labels.get(t) or t)
            dest = dest if dest.is_absolute() else (Path.cwd() / dest).resolve()
            label = t
        lines.append(f"[{label}](file://{file_url_path(dest)})")
    return lines


def _viewer_code_root():
    """The prdt checkout root holding `packages/viewer/cli.mjs`, or None."""
    for base in _repo_root_candidates():
        if (base.parent / "viewer" / "cli.mjs").is_file():
            return base.parent.parent
    return None


def viewer_install_deps():
    """T-983: install the viewer generator's dependencies — the exact filtered,
    frozen-lockfile, scripts-off install `install.sh` §1c runs (never electron).
    None on success (or when another run holds the install lock — it is doing
    this very work), else one line naming the cause. Never raises."""
    code = _viewer_code_root()
    if code is None:
        return "prdt 체크아웃을 찾지 못해 뷰어 의존성을 설치하지 못했어요"
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        return (f"pnpm 이 PATH 에 없어 뷰어 의존성을 설치하지 못했어요 — "
                f"`npm install -g pnpm` 뒤 `cd {code} && {VIEWER_INSTALL_CMD}`")
    cmd = [pnpm, "install", "--frozen-lockfile", "--filter", "@productune/viewer"]
    if (code / "packages" / "gui" / "node_modules").is_dir() and (code / "packages" / "gui" / "package.json").is_file():
        cmd += ["--filter", "./packages/gui"]
    cmd += ["--ignore-scripts", "--config.fetch-retries=1"]
    lock = None
    try:
        run_dir = prdt_home() / "run"
        run_dir.mkdir(parents=True, exist_ok=True)
        lock = open(run_dir / "viewer-install.lock", "a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None
        # pass_fds: the pnpm child holds the lock's open file description, so
        # the lock outlives a killed ensure for as long as the install runs.
        r = subprocess.run(cmd, cwd=str(code), capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, timeout=600, pass_fds=(lock.fileno(),))
        if r.returncode == 0:
            return None
        lines = [l.strip() for l in ((r.stderr or "") + "\n" + (r.stdout or "")).splitlines() if l.strip()]
        err = next((l for l in reversed(lines) if "ERR_PNPM" in l), None) or (lines[-1] if lines else "출력 없음")
        return (f"뷰어 의존성 설치가 실패했어요 ({err[:200]}) — 다음 PO 세션 시작에 다시 시도해요. "
                f"직접: `cd {code} && {VIEWER_INSTALL_CMD}`")
    except subprocess.TimeoutExpired:
        return f"뷰어 의존성 설치가 600초 안에 끝나지 않았어요 — 다음 PO 세션 시작에 다시 시도해요. 직접: `cd {code} && {VIEWER_INSTALL_CMD}`"
    except OSError as e:
        return f"뷰어 의존성 설치를 실행하지 못했어요 — {e}. 직접: `cd {code} && {VIEWER_INSTALL_CMD}`"
    finally:
        if lock is not None:
            lock.close()


def viewer_ensure(root, refresh=False):
    """T-983: make this project's viewer exist — install the generator's
    dependencies when they are missing, then generate `viewer.html` when it is
    absent (or always, `refresh`: a just-updated generator). None when the
    viewer is ready, else one line naming why not. Deps present and the page
    there → no install, no run."""
    problem = viewer_problem()
    if problem is not None:
        # the two missing-dependency causes name this fix; PRDT_VIEWER_NO_INSTALL
        # (`prdt update`: install.sh §1c just tried) reports instead of retrying
        if VIEWER_INSTALL_CMD in problem and not os.environ.get("PRDT_VIEWER_NO_INSTALL"):
            failed = viewer_install_deps()
            if failed:
                return failed
    elif (Path(root) / VIEWER_REL / "viewer.html").is_file() and not refresh:
        return None
    return viewer_generate(root)[1]


def cmd_viewer(args):
    """`prdt viewer [TARGET…] [--no-open]` — regenerate this project's viewer
    and print a link per target (ticket id or document path) at that item;
    no target → the viewer home. Never opens anything itself (T-794): the
    printed link is picked up by a main-session-only hook, which opens it for
    the PO's own run and stays silent for a worker's identical one; `--no-open`
    on this same command line still suppresses that (`~/.prdt/auto-open` = off
    still wins too)."""
    root = require_root()
    if getattr(args, "ensure", False):
        # T-983: the session-start / post-update entry — silent when ready.
        failed = viewer_ensure(root, refresh=getattr(args, "refresh", False))
        if failed:
            sys.exit(f"prdt viewer: {failed}")
        return
    targets, labels = list(args.targets), {}
    release = getattr(args, "release", None)
    if release:
        # T-1303: `--release v1.16` = the target `code/docs/RELEASES.md#v1.16`,
        # read from the working tree (an uncommitted draft included).
        ver = release if release.startswith("v") else f"v{release}"
        versions = viewer_release_versions(root)
        if versions is None:
            sys.exit(f"prdt viewer: {VIEWER_RELEASES_REL} 파일이 없어서 릴리스 노트 링크를 만들지 않았어요.")
        hit = viewer_release_match(ver, versions)
        if hit is None:
            sys.exit(viewer_release_missing_message(ver, versions))
        f = Path(root) / VIEWER_RELEASES_REL
        t = f"{f}#{hit}"
        targets.append(t)
        labels[t] = str(f)
    for t in targets:
        # T-1435: a `RELEASES.md#<version>` target naming a section the file
        # lacks fails like `--release` does (same message, exit 1).
        path, _, frag = t.partition("#")
        if frag and path:
            pp = Path(path)
            pp = (pp if pp.is_absolute() else Path.cwd() / pp).resolve()
            try:
                is_rel = pp.relative_to(Path(root).resolve()).as_posix() == VIEWER_RELEASES_REL
            except ValueError:
                is_rel = False
            versions = viewer_release_versions(root) if is_rel else None
            if versions is not None and viewer_release_match(frag, versions) is None:
                sys.exit(viewer_release_missing_message(frag, versions))
    if not targets:
        problem = viewer_scratch_problem(root)
        if problem:
            sys.exit(viewer_scratch_message(*problem))
        viewer, problem = viewer_generate(root)
        if viewer is None:
            sys.exit(f"prdt viewer: 뷰어를 만들지 못했어요 — {problem}")
        print(f"[viewer](file://{file_url_path(viewer)})")
        return
    for line in viewer_links(root, targets, labels=labels):
        print(line)


def cmd_tickets(args):
    if getattr(args, "action", None) == "prior" and getattr(args, "hook", False):
        _prior_hook()   # T-1471: the PostToolUse entry; finds its own root from the payload
        return
    if getattr(args, "action", None) == "effect-check":
        if not getattr(args, "gate", False):
            sys.exit("usage: prdt tickets effect-check --gate  (stdin JSON; prdt-worktree-guard.sh's close refusal — "
                     "a ticket's own report: `prdt tickets fmt <id> --check`)")
        cmd_tickets_effect_gate()   # T-1440: root comes in the request
        return
    root = require_root()
    if getattr(args, "action", None) == "new":
        cmd_tickets_new(args, root)
        return
    if getattr(args, "action", None) == "fmt":
        cmd_tickets_fmt(args, root)
        return
    if getattr(args, "action", None) == "options":
        cmd_tickets_options(args, root)
        return
    if getattr(args, "action", None) == "prior":
        cmd_tickets_prior(args, root)
        return
    if getattr(args, "action", None) == "check-place":
        cmd_tickets_check_place(args, root)
        return
    if getattr(args, "action", None) == "carry":
        cmd_tickets_carry(args, root)
        return
    # Refresh THIS command's slice, in place. Not a rebuild: the wiki slice shares
    # the file and nothing here re-fills it (T-480).
    con = open_db(root)
    reindex_tickets(root, con)
    if args.link:
        # Paste-ready `[T-NNN](file://<abs>)` per requested id, in the order asked.
        # The ticket slice was just re-derived from md, so one promoted between dirs
        # (backlog → version) resolves to where it is NOW — never a composed guess.
        hit = dict(con.execute(
            "SELECT id, path FROM tickets WHERE id IN (%s)" % ",".join("?" * len(args.link)),
            args.link).fetchall())
        # T-746: a found ticket's link opens the viewer with it selected (the
        # md path only when the viewer cannot be generated). T-794: printing
        # is all this does now — the main-session-only hook opens it, unless
        # `--no-open` is on this same command line or `~/.prdt/auto-open` = off.
        found = [tid for tid in args.link if tid in hit]
        links = dict(zip(found, viewer_links(root, found,
                                             labels={t: str(root / hit[t]) for t in found})))
        for tid in args.link:
            print(links[tid] if tid in hit else f"{tid} (not found)")
        return
    q, params = ("SELECT id, slug, type, status, assignee, version, deps, "
                 "(SELECT also FROM ticket_also WHERE ticket_also.id = tickets.id) AS also, path FROM tickets"), []
    conds = []
    if args.backlog:
        conds.append("(version = 'backlog' OR version LIKE '%/backlog')")
    if args.version:
        # T-1104 (T-1102 = A): `<p>/v1.x` also lists the shared tickets that
        # live in another product's v1.x dir and name <p> in `also:`.
        pref, bare = split_line_id(args.version)
        if pref:
            # The first product's own rows carry the bare version (⑧ A: prefix only
            # outside its own folder), so `<first>/vX` also matches `vX`.
            prods = project_products(root)
            own = bare if prods and pref == prods[0] else args.version
            conds.append("(version = ? OR version = ? OR (id IN (SELECT id FROM ticket_also WHERE also LIKE ?) AND (version = ? OR version LIKE ?)))")
            params += [args.version, own, f'%"{pref}"%', bare, f"%/{bare}"]
        else:
            conds.append("version = ?"); params.append(args.version)
    if args.feature:
        conds.append("feature = ?"); params.append(args.feature)
    if args.status:
        conds.append("status = ?"); params.append(args.status)
    if getattr(args, "carried", False):
        # T-1547: the tickets that came over from an earlier version (a `carried:` entry, design §2).
        conds.append("id IN (SELECT id FROM ticket_records WHERE carried IS NOT NULL)")
    if args.assignee:
        # `--assignee user` = the person's own-hands queue (T-464): who is being
        # waited on, answerable from the index instead of from a chat scrollback.
        conds.append("assignee = ?"); params.append(args.assignee)
    if conds:
        q += " WHERE " + " AND ".join(conds)
    rows = con.execute(q + " ORDER BY id", params).fetchall()
    if args.ready:  # open + all deps done/absent
        done = {r[0] for r in con.execute("SELECT id FROM tickets WHERE status='done'")}
        all_ids = {r[0] for r in con.execute("SELECT id FROM tickets")}
        rows = [r for r in rows if r[3] == "open" and
                all(d in done or d not in all_ids for d in json.loads(r[6] or "[]"))]
    if getattr(args, "waiting", False):  # T-1491: one list of what waits on the user
        # T-1583: a non-decision row is listed by `waits_on_user_now` (every dep closed), the req rule
        _dep_open = dep_open_in(_schedule_tickets(root))
        rows = [r for r in rows if r[3] == "open" and (
            r[2] == "decision" or waits_on_user_now(r[2], r[4], json.loads(r[6] or "[]"), _dep_open,
                                                    lambda r=r: bool(r[8]) and work_ticket_waits_on_options(r[2], root / r[8])))]
    for r in rows:
        deps = json.loads(r[6] or "[]")
        dep_s = f" deps={','.join(deps)}" if deps else ""
        also = json.loads(r[7] or "[]")
        if also:
            dep_s += f" also={','.join(also)}"
        # T-1276: a ticket's name is its `title` when it has one, else its slug.
        fm = parse_frontmatter(root / r[8])[0] if r[8] else {}
        name = fm.get("title") or r[1] or ""
        if getattr(args, "carried", False) and isinstance(fm.get("carried"), list):
            dep_s += f" carried={'; '.join(fm['carried'])}"
        print(f"{r[0]} [{r[3]:>7}] {r[2]:<6} {r[5]:<8} {name} → {r[4] or '-'}{dep_s}")
    if not rows:
        print("(no tickets)")


def legacy_kind(d):
    d = Path(d)
    if (d / ".productune" / "po-state.json").is_file():
        return "full"
    if (d / ".productune-lite" / "po-state.json").is_file():
        return "lite"
    return None


def reset_terminal_input_modes(after_session=False):
    """T-799: some program run before us (a killed/interrupted arrow-key
    picker is the reproduced case — see below) can leave mouse tracking or
    focus reporting turned ON and never send the matching disable sequence.
    Left on, every mouse move or focus change lands as raw escape bytes
    (`^[[O^[[I…`, `^[[<35;8;1M…`) in Claude Code's own input once we hand it
    the tty. Write the disable sequences ourselves right before that handoff,
    rather than trust every past or future subprocess to have cleaned up
    after itself.

    Reproduced (2026-09-29): `select_choice`'s `fzf` branch (arrow-key first-
    version prompt, `prompt_version` above) enables mouse tracking as
    `\\x1b[?1000h\\x1b[?1002h\\x1b[?1006h` on start; killed abruptly (SIGKILL,
    standing in for an interrupted/crashed run) it exits without ever writing
    the matching `l` disable — confirmed via a pty capture. `gum choose` did
    NOT reproduce the same way (no mouse modes in its own byte stream in that
    capture). Focus reporting (1004) was not reproduced from either tool here;
    it is reset anyway since a stray enable from anywhere upstream is exactly
    what this guards against.

    Mouse tracking: 1000 (X10) / 1002 (button-event) / 1003 (any-motion) /
    1006 (SGR encoding) / 1015 (urxvt encoding). Focus reporting: 1004.
    Only on a real tty — writing these to a pipe/file would corrupt it.

    T-843: turning a mode off only stops FUTURE events. Event bytes the
    terminal already sent — while the previous Claude Code was exiting and
    while this process started — sit in the tty input queue and the new
    Claude Code reads them as typed input (pty experiment 2026-09-30: with
    the reset alone, focus/mouse bytes injected before and 5 ms after it all
    reached the exec'd program; with the flush below, none did). So after
    the disable, discard pending input, wait briefly for events still in
    flight from before the terminal processed the disable, and discard
    again. Cost: ~80 ms per launch; anything typed ahead during prdt's own
    startup is dropped with it.

    T-957: `after_session=True` is the same reset run AFTER Claude Code exits
    (`run_claude_then_restore`), additionally turning off bracketed paste
    (2004), popping the kitty keyboard-protocol stack (`CSI < 99 u` — the
    leftover that makes ctrl+c arrive as `^[[99;5u`) and resetting
    modifyOtherKeys (`CSI > 4 ; 0 m`)."""
    if not sys.stdout.isatty():
        return
    # T-957: with `stty -tostop` a background `prdt &` may still write to the
    # tty and would spray these bytes into the foreground job's screen.
    try:
        if os.tcgetpgrp(sys.stdout.fileno()) != os.getpgrp():
            return
    except (OSError, ValueError):
        return
    reset = "".join(f"\x1b[?{mode}l" for mode in (1000, 1002, 1003, 1006, 1015, 1004))
    if after_session:
        reset += "\x1b[?2004l\x1b[<99u\x1b[>4;0m"
    try:
        sys.stdout.write(reset)
        sys.stdout.flush()
    except OSError:
        pass
    discard_pending_tty_input()


def discard_pending_tty_input(settle=0.08):
    """T-843: drop bytes queued in stdin's tty input (see
    `reset_terminal_input_modes`). No-op unless stdin is a real tty."""
    try:
        fd = sys.stdin.fileno()
        if not os.isatty(fd):
            return
        # A background process group may not touch the tty's queues: tcflush
        # would stop us with SIGTTOU (`prdt &` under job control) before we
        # reach exec. Skip flush + drain unless we are the foreground group;
        # any error asking counts as "not foreground".
        try:
            if os.tcgetpgrp(fd) != os.getpgrp():
                return
        except OSError:
            return
        import termios, time
        termios.tcflush(fd, termios.TCIFLUSH)
        time.sleep(settle)
        termios.tcflush(fd, termios.TCIFLUSH)
    except (OSError, ValueError, AttributeError):
        pass


def run_claude_then_restore(cmd, env=None):
    """T-957: run Claude Code as a child (not `execvp`) so prdt outlives it and
    can put the terminal back. Claude Code turns on SGR any-motion mouse
    (1003/1006), focus reporting (1004) and the kitty keyboard protocol for
    its own UI; when it exits through /exit or ctrl+c some of those are still
    on, and the shell prompt that follows prints every mouse move / focus
    change / ctrl+c as `^[[<35;4;4M` `^[[O` `^[[I` `^[[99;5u`. After the
    child ends: disable the modes, flush queued event bytes
    (`reset_terminal_input_modes(after_session=True)`).

    Handoff parity with exec: the child shares our process group, so tty
    signals (ctrl+c, ctrl+z, SIGWINCH) reach it directly — SIGINT is ignored
    here so ctrl+c only ends the child, and SIGTERM/SIGHUP/SIGQUIT sent to
    prdt alone are forwarded. Exit status: the child's code; if it died by a
    signal, restore, then die by that same signal. Raises FileNotFoundError
    when `claude` is missing."""
    import signal
    # close_fds=False: exec parity — fds above 2 inherited from the caller
    # (`prdt 3>file`) reach claude.
    proc = subprocess.Popen(cmd, close_fds=False, env=env)
    old = {signal.SIGINT: signal.signal(signal.SIGINT, signal.SIG_IGN)}
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT):
        old[sig] = signal.signal(sig, lambda n, _f: proc.send_signal(n))
    resumed = []

    def on_cont(_n, _f):
        # Shell job control SIGCONTs the whole process group, child included.
        # Do NOT forward it: this handler runs late and a forwarded CONT would
        # undo the child's NEXT self-stop.
        resumed.append(1)
    old[signal.SIGCONT] = signal.signal(signal.SIGCONT, on_cont)
    try:
        while True:
            _pid, st = os.waitpid(proc.pid, os.WUNTRACED)
            if os.WIFSTOPPED(st):
                # Group stop (ctrl+z): we were stopped too and a SIGCONT already
                # ran `on_cont`. Child stopped ALONE (kill(getpid(), SIGTSTP)):
                # stop with it so the shell gets its prompt back; the shell's
                # SIGCONT (sent to the whole group) resumes us and the child.
                if resumed:
                    del resumed[:]
                else:
                    os.kill(os.getpid(), signal.SIGSTOP)
                    # Woke: wait for on_cont (Python-level handlers run late) and
                    # clear its flag, or the NEXT self-stop would be mistaken
                    # for a group stop.
                    import time
                    deadline = time.time() + 1
                    while not resumed and time.time() < deadline:
                        time.sleep(0.005)
                    del resumed[:]
                continue
            rc = -os.WTERMSIG(st) if os.WIFSIGNALED(st) else os.WEXITSTATUS(st)
            proc.returncode = rc
            break
    finally:
        for sig, handler in old.items():
            signal.signal(sig, handler)
        try:
            reset_terminal_input_modes(after_session=True)
        except Exception:
            pass
    print_session_end_update_line()        # T-1616: never changes rc
    if rc < 0:
        try:
            signal.signal(-rc, signal.SIG_DFL)  # SIGKILL/SIGSTOP are uncatchable
        except (OSError, ValueError):
            pass
        os.kill(os.getpid(), -rc)
        sys.exit(128 - rc)
    sys.exit(rc)


def session_end_update_line():
    """T-1616 (design P3, update-nudge-c.html): the one line the terminal shows after
    the Claude Code session started by bare `prdt` ends, from the T-1614 cache via
    `update_notice` — or None (up to date, nothing to say)."""
    repo = prdt_repo_dir()
    code_root = git_toplevel(repo) if repo else None
    installed = releases_local(code_root)[0] if code_root else None
    notice = update_notice(_read_update_state(), installed=installed)
    if not notice:
        return None
    m = load_messages()
    if notice["kind"] == "new":
        return msg(m, "update.session-end.new", new=notice["new"], installed=installed or "?")
    if notice["kind"] == "norepo":
        return msg(m, "update.session-end.norepo")
    if notice.get("last_ok"):
        return msg(m, "update.session-end.failed", day=notice["last_ok"][5:])   # MM-DD
    return msg(m, "update.session-end.failed-never")


def print_session_end_update_line():
    """Print `session_end_update_line` on a tty stdout only; any failure prints nothing."""
    try:
        if not sys.stdout.isatty():
            return
        line = session_end_update_line()
        if line:
            print(line, flush=True)
    except Exception:
        pass


# ── decisions find (T-1257, design decision-question-design §3) ──────────────
# The lookup the PO runs before asking the user anything: closed decision
# tickets · wiki `decision--*` pages · user-quoted `log.md` lines, one line each.
# Read-only; a candidate list, never a verdict (the PO judges the match).
DECISION_KEYS = ("why", "how", "module", "what")
_DEC_KEY_HEAD_RE = re.compile(r"^###\s+(?:(\S+)\s+)?(why|how|module|what)\s*$", re.I)
_DEC_INLINE_RE = re.compile(r"(?<![\w#`])(why|how|module|what)\s*[:：]\s*(.+?)(?=\s+(?:why|how|module|what)\s*[:：]|$)", re.I)
_DEC_QUOTE_RE = re.compile(r"「([^」]+)」|\*[\"“]([^*]+?)[\"”]\*")
def _register_address():
    """This machine's register `address` (the name the PO calls the user), '' when unset."""
    try:
        text = (prdt_home() / "register").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    val = ""
    for ln in text.splitlines():
        k, sep, v = ln.partition("=")
        if sep and k.strip() == "address":
            val = v.strip()
    return val


def _dec_user_line_re():
    """A user-quote line opens with a marker: 사용자 · user · this machine's register address."""
    names = ["사용자", "user"] + ([re.escape(a)] if (a := _register_address()) else [])
    return re.compile(r"^\s*[-*]?\s*(?:\d{4}-\d{2}-\d{2}\s+)?(?:%s)(?![\w])" % "|".join(names), re.I)
_DEC_REVERSED_RE = re.compile(r"뒤집|overturn|supersede", re.I)
_DEC_LOG_LINE_RE = re.compile(r"^\s*-\s*(\d{4}-\d{2}-\d{2})\s*(.*)$")
_DEC_LIMIT = 10
_DEC_FIELD_MAX = 110


def _dec_quotes(text):
    return [(a or b).strip() for a, b in _DEC_QUOTE_RE.findall(text)]


def _dec_clip(s, n=_DEC_FIELD_MAX):
    s = re.sub(r"\s+", " ", s or "").strip().rstrip(".")
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _dec_section(body, name):
    """Text of one `## name` section of a ticket/page body ('' when absent)."""
    m = re.search(r"^##\s+%s\s*$" % re.escape(name), body, re.M | re.I)
    if not m:
        return ""
    rest = body[m.end():]
    n = re.search(r"^##\s", rest, re.M)
    return rest[: n.start()] if n else rest


def _dec_items(text):
    """Outcome-shaped text → list of {label, why, how, module, what, quote, text}.
    `### why|how|module|what` headings (optional leading item label such as `①`)
    are the design-D6 keys; any other `###` heading starts a labelled item whose
    bullets may carry inline `what: … how: …`. Text with no `###` is one item."""
    blocks, cur = [], {"label": "", "head": None, "lines": []}
    for ln in text.splitlines():
        if ln.startswith("### "):
            blocks.append(cur)
            cur = {"label": ln[4:].strip(), "head": ln.strip(), "lines": []}
        else:
            cur["lines"].append(ln)
    blocks.append(cur)
    items, byl = [], {}
    user_re = _dec_user_line_re()

    def item(label):
        if label not in byl:
            byl[label] = {"label": label, "text": "", "quote": ""}
            items.append(byl[label])
        return byl[label]

    for b in blocks:
        body = "\n".join(b["lines"]).strip()
        m = _DEC_KEY_HEAD_RE.match(b["head"] or "")
        if m:
            it = item(m.group(1) or "")
            it.setdefault(m.group(2).lower(), _dec_clip(re.sub(r"^[-*]\s*", "", body.splitlines()[0]) if body else ""))
            it["text"] += "\n" + (b["head"] or "") + "\n" + body
            continue
        it = item(b["label"])
        it["text"] += "\n" + (b["head"] or "") + "\n" + body
        for ln in b["lines"]:
            if user_re.match(ln):
                q = _dec_quotes(ln)
                if q:
                    it["quote"] = q[0]
            for k, v in _DEC_INLINE_RE.findall(ln):
                it.setdefault(k.lower(), _dec_clip(v))
    return [i for i in items if i["text"].strip()]


def _dec_user_quote(text):
    q = ""
    user_re = _dec_user_line_re()
    for ln in text.splitlines():
        if user_re.match(ln):
            qs = _dec_quotes(ln)
            if qs:
                q = qs[0]
    return q


def _dec_matcher(words):
    pats = []
    for w in words:
        w = w.strip()
        if not w:
            continue
        # ASCII words match whole-word (so `land` does not hit `landing`); other
        # scripts match as a substring (Korean has no word boundary to respect).
        pats.append(re.compile(r"(?<![A-Za-z0-9_])%s(?![A-Za-z0-9_])" % re.escape(w), re.I)
                    if w.isascii() else re.compile(re.escape(w), re.I))
    return pats


def _dec_hits(pats, text):
    return sum(1 for p in pats if p.search(text))


def _dec_sort_key(rec):
    m = re.search(r"(\d+)$", rec["id"])
    return (rec["date"] or "", int(m.group(1)) if m else 0)


def _dec_term_records(root, pats):
    """Term-dictionary entries (concept → say). Read only from schema-2 files —
    canon discipline/wordlist/*.json and the project's .prdt/wordlist/*.json; a
    schema-1 file (or none) contributes nothing and prints nothing (T-1262)."""
    dirs = []
    try:
        cd = wordlist_canon_dir()
        if cd:
            dirs.append(Path(cd))
    except Exception:
        pass
    dirs.append(Path(root) / ".prdt" / "wordlist")
    out, seen = [], set()
    for d in dirs:
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or data.get("schema") != 2 or not isinstance(data.get("entries"), list):
                continue
            for e in data["entries"]:
                if not isinstance(e, dict) or not isinstance(e.get("concept"), str):
                    continue
                say = e.get("say") if isinstance(e.get("say"), list) else []
                hay = " ".join([e["concept"], *[str(s) for s in say]])
                if pats and not _dec_hits(pats, hay):
                    continue
                key = (e["concept"], f.stem)
                if key in seen:
                    continue
                seen.add(key)
                out.append({"id": f"term:{f.stem}", "date": "", "status": "term", "kind": "term",
                            "line": f"term: {_dec_clip(e['concept'])} → {_dec_clip(' / '.join(str(s) for s in say))}"})
    return out


def decisions_collect(root, words, feature=None):
    """[(record)] — every candidate, unsorted, unlimited. record = {id, date,
    status, kind, items[{why,how,module,what,quote}], reversed_by, hits}."""
    pats = _dec_matcher(words)
    recs = []
    for row, p, _ in scan_tickets(root) or []:
        if feature and row.get("feature") != feature:
            continue
        try:
            text = Path(p).read_text(encoding="utf-8")
        except OSError:
            continue
        fm, body = parse_frontmatter_text(text)
        outcome, log = _dec_section(body, "outcome"), _dec_section(body, "log")
        is_dec = row["type"] == "decision" or bool(_dec_user_quote(outcome + "\n" + log))
        if not is_dec or (pats and not _dec_hits(pats, text)):
            continue
        items = _dec_items(outcome)
        quote = _dec_user_quote(outcome) or _dec_user_quote(log)
        rev = ""
        for ln in log.splitlines():
            if _DEC_REVERSED_RE.search(ln):
                ids = [i for i in re.findall(r"T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+", ln) if i != row["id"]]
                if ids:
                    rev = ids[0]
        recs.append({"id": row["id"], "date": row["closed"] or row["created"] or "",
                     "status": row["status"] or "-", "kind": "ticket", "items": items,
                     "quote": quote, "slug": row["slug"], "reversed_by": rev, "text": text,
                     # an answer = outcome text beyond empty key headings (T-1285)
                     "answered": any(ln.strip() and not ln.lstrip().startswith("#") for ln in outcome.splitlines())})
    wdirs = [shared_docs_dir(root) / "wiki"] + [d for _, d in product_docs_dirs(root, "wiki")]
    seen = set()
    for wd in wdirs:
        if not wd.is_dir() or wd in seen:
            continue
        seen.add(wd)
        for p in sorted(wd.glob("decision--*.md")):
            try:
                text = p.read_text(encoding="utf-8")
            except OSError:
                continue
            fm, body = parse_frontmatter_text(text)
            if feature and fm.get("feature") != feature:
                continue
            if pats and not _dec_hits(pats, text):
                continue
            st = str(fm.get("status") or "-")
            qs = _dec_quotes(body)
            recs.append({"id": p.stem, "date": str(fm.get("date") or fm.get("closed") or fm.get("created") or ""),
                         "status": st, "kind": "wiki", "items": _dec_items(body),
                         "quote": qs[0] if qs else "", "slug": str(fm.get("title") or p.stem),
                         "reversed_by": "superseded" if st == "superseded" else "", "text": text,
                         "answered": st != "superseded"})
    if not feature:
        lp = shared_docs_dir(root) / "wiki" / "log.md"
        if lp.is_file():
            try:
                lines = lp.read_text(encoding="utf-8").splitlines()
            except OSError:
                lines = []
            for n, ln in enumerate(lines, 1):
                m = _DEC_LOG_LINE_RE.match(ln)
                if not m:
                    continue
                qs = _dec_quotes(m.group(2))
                if not qs or (pats and not _dec_hits(pats, ln)):
                    continue
                its = _dec_items(m.group(2))
                recs.append({"id": f"log.md:{n}", "date": m.group(1), "status": "log", "kind": "log",
                             "items": its, "quote": qs[0], "slug": m.group(2), "reversed_by": "", "text": ln,
                             "answered": True})
    for r in recs:
        r["pats"] = pats
    return recs


def _dec_pick_item(rec):
    """The item of a record that the line speaks for: most word hits, ties →
    the first one that carries keys or an answer."""
    pats = rec.get("pats") or []
    best, score = None, -1
    for it in rec["items"]:
        s = _dec_hits(pats, it["text"]) if pats else 0
        keyed = any(it.get(k) for k in DECISION_KEYS) or it.get("quote")
        s = s * 2 + (1 if keyed else 0)
        if s > score:
            best, score = it, s
    return best or {}


def _dec_kinds(module):
    return [k.strip() for k in re.split(r"\s+·\s+|[,;]", module or "") if k.strip()]


def _dec_line(rec, quote_label="원문"):
    if rec["kind"] == "term":
        return rec["line"]
    it = _dec_pick_item(rec)
    what = it.get("what") or (_dec_clip(rec["slug"]) if rec["kind"] != "log" else _dec_clip(rec["slug"]))
    parts = [rec["id"] + (f" {it['label']}" if it.get("label") and rec["kind"] == "ticket" and not _DEC_KEY_HEAD_RE.match("### " + it["label"]) else ""),
             rec["date"] or "-", rec["status"],
             f"why: {it.get('why') or 'none'}"]
    if it.get("how"):
        parts.append(f"how: {it['how']}")
    if it.get("module"):
        parts.append(f"module: {it['module']}")
    parts.append(f"what: {what}")
    q = (rec.get("quote") if rec["kind"] == "log" else it.get("quote")) or rec.get("quote")
    if q:
        parts.append(f"{quote_label} 「{_dec_clip(q, 80)}」")
    if rec.get("reversed_by"):
        parts.append(f"→ {rec['reversed_by']}")
    return " · ".join(parts)


def cmd_decisions(args):
    """`prdt decisions find <words…> [--feature F] [--module [KIND]]` (T-1257)."""
    root = require_root()
    if args.action != "find":
        sys.exit("prdt decisions: only `find` exists")
    words = args.words or []
    module = args.module
    if not words and module is None:
        sys.exit("prdt decisions find: give at least one word (or --module [KIND])")
    recs = decisions_collect(root, words, args.feature)
    if getattr(args, "json", False):
        # T-1285: the machine form the question-check hook reads — every match, no limit
        recs.sort(key=_dec_sort_key, reverse=True)
        print(json.dumps([{k: r.get(k, "") for k in ("id", "kind", "status", "date", "reversed_by", "answered")}
                          for r in recs], ensure_ascii=False))
        return
    if module is not None:
        keyed = []
        for r in recs:
            for it in r["items"]:
                if it.get("module"):
                    keyed.append((r, it))
        if not module:
            counts = {}
            for _, it in keyed:
                for k in _dec_kinds(it["module"]):
                    counts[k] = counts.get(k, 0) + 1
            if not counts:
                print("no module kinds recorded")
                return
            for k, n in sorted(counts.items()):
                print(f"module: {k} · {n} item{'s' if n != 1 else ''}")
            return
        want = module.strip().lower()
        hit = sorted([(r, it) for r, it in keyed if want in [k.lower() for k in _dec_kinds(it["module"])]],
                     key=lambda ri: _dec_sort_key(ri[0]))
        if not hit:
            print(f"no recorded decision for module: {module}")
            return
        r0, i0 = hit[0]
        print(f"module: {module} · principle: {i0.get('how') or 'none'} · set by {r0['id']} · {r0['date'] or '-'}")
        for r, it in hit[1:] + ([hit[0]] if False else []):
            print(f"  followed: {r['id']} · {r['date'] or '-'} · {r['status']} · what: {it.get('what') or _dec_clip(r['slug'])}")
        if len(hit) == 1:
            print("  followed: none")
        return
    recs.sort(key=_dec_sort_key, reverse=True)
    quote_label = msg(load_messages(), "decisions.quote.label")
    lines = [_dec_line(r, quote_label) for r in recs[:_DEC_LIMIT]]
    lines += [r["line"] for r in _dec_term_records(root, _dec_matcher(words))]
    if not lines:
        print("no recorded decision")
        return
    print("\n".join(lines))



# ── T-1471: prior tickets that touched the same place, at ticket-write time ────
# WHY (T-1469): the PO wrote symptom-only options for a defect already patched
# four times because that history was not in its input when it wrote them. On a
# PO Write/Edit of a `type: impl|decision` ticket, prdt-prior-tickets.sh runs
# `prdt tickets prior --hook`, which lists the OTHER tickets that touched the
# same file, hook or feature the body names, as PostToolUse additionalContext.
#
# Anchors read from the written body (frontmatter `feature:` included):
#   file     a path or basename with a code extension that `git ls-files` finds
#            in the code repo (≤ _PRIOR_MAX_PATHS paths, so `index.ts` is no anchor);
#   symbol   a backticked snake_case / camelCase identifier; its defining file at
#            the code repo's HEAD (`def|function|class|const|let|var NAME`, tests
#            excluded — HEAD, so an uncommitted edit in progress never hides it) joins the files;
#   hook     a `[prdt <name>]` tag; the non-test code file at HEAD that prints it joins the files;
#   feature  the ticket's `feature:` value (weakest; ranks last).
# A ticket matches when its body names one of those anchors, cites a commit that
# changed an anchor file, or its id is in such a commit's subject (git log of the
# code repo — the record of who touched the file, ticket body or not). No new
# index: the ticket md files (scan_tickets) and git are the sources.
# Each ticket's rows print once per session (run/prior-tickets/<session>.json):
# a later edit of the same ticket prints only ids not listed yet (the overflow past
# the row cap counts as listed — its tail line names the CLI), else nothing.

# Wording: T-1472's draft, confirmed by the user (T-1473 = A). 1st %s = the
# matched file/hook/feature names, 2nd %s = the rows (`id · title · status`, `; `-joined).
PRIOR_TICKETS_HEAD = ("[prdt fix history] prior tickets on %s: %s. "
                      "If 2+ fixed this same defect → Triage: fix the assumption they share.")
PRIOR_TICKETS_MORE = "+{k} more: prdt tickets prior {tid}"
_PRIOR_HOOK_MAX_ROWS = 30
_PRIOR_MAX_PATHS = 3
_PRIOR_TYPES = ("impl", "decision")
_PRIOR_CODE_EXT = r"(?:sh|py|ts|tsx|mts|cts|mjs|cjs|js|jsx|json|md|css|html|yml|yaml|toml|sql|swift|go|rs)"
_PRIOR_FILE_RE = re.compile(r"(?<![\w.@/-])((?:[\w.-]+/)*([\w][\w.-]*\." + _PRIOR_CODE_EXT + r"))(?![\w-])")
_PRIOR_SYMBOL_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_]{3,})`")
_PRIOR_TAG_RE = re.compile(r"\[prdt ([a-z][a-z0-9 -]{1,40})\]")
_PRIOR_HEX_RE = re.compile(r"(?<![0-9A-Za-z])([0-9a-f]{7,40})(?![0-9A-Za-z])")
_PRIOR_ID_RE = re.compile(r"(?<![\w-])([A-Z][A-Z0-9]*-\d+)(?![\w-])")
_PRIOR_GIT_TIMEOUT_S = 5


def _prior_git(croot, args):
    try:
        r = subprocess.run(["git", "-C", str(croot)] + args, capture_output=True, text=True,
                           timeout=_PRIOR_GIT_TIMEOUT_S, errors="replace")
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout if r.returncode in (0, 1) else None


def _prior_is_symbol(s):
    return "_" in s.strip("_") or re.search(r"[a-z][A-Z]", s) is not None


def prior_anchors(root, text):
    """{'files': {basename: [code paths]}, 'symbols': [...], 'tags': [...],
    'feature': str|None} named by a ticket's text."""
    fm, body = parse_frontmatter_text(text)
    feature = fm.get("feature") if isinstance(fm.get("feature"), str) and fm.get("feature") else None
    croot = code_root(root)
    listed = _prior_git(croot, ["ls-files"])
    by_base = {}
    for p in (listed or "").splitlines():
        by_base.setdefault(p.rsplit("/", 1)[-1], []).append(p)
    files = {}

    def add_file(base, paths):
        if paths and len(paths) <= _PRIOR_MAX_PATHS and not re.fullmatch(r"[A-Z]+-\d+\.md", base):
            files.setdefault(base, sorted(paths))

    for m in _PRIOR_FILE_RE.finditer(body):
        full, base = m.group(1), m.group(2)
        exact = [p for p in by_base.get(base, []) if p == full or p.endswith("/" + full)]
        add_file(base, exact or by_base.get(base))
    symbols = sorted({s for s in _PRIOR_SYMBOL_RE.findall(body) if _prior_is_symbol(s)})
    tags = sorted(set(_PRIOR_TAG_RE.findall(body)))
    if listed is not None:
        excl = [":(exclude)*test*", ":(exclude)*.md", ":(exclude)*fixtures*"]
        for s in symbols:
            out = _prior_git(croot, ["grep", "-l", "-E", r"(def|function|class|const|let|var)[[:space:]]+" + s + r"([^[:alnum:]_]|$)",
                                     "HEAD", "--"] + excl) or ""
            for p in out.splitlines():
                p = p.split(":", 1)[-1]
                add_file(p.rsplit("/", 1)[-1], [p])
        for t in tags:
            out = [p.split(":", 1)[-1] for p in
                   (_prior_git(croot, ["grep", "-l", "-F", f"[prdt {t}]", "HEAD", "--"] + excl) or "").splitlines()]
            if 0 < len(out) <= _PRIOR_MAX_PATHS:
                for p in out:
                    add_file(p.rsplit("/", 1)[-1], [p])
    return {"files": files, "symbols": symbols, "tags": tags, "feature": feature}


def prior_tickets(root, tid, text):
    """(anchors, [(id, title, status, score)]) — every OTHER ticket that touched
    what `text` names, best first (score, then newest id). [] rows when the text
    names nothing."""
    a = prior_anchors(root, text)
    if not (a["files"] or a["symbols"] or a["tags"] or a["feature"]):
        return a, []
    paths = sorted({p for ps in a["files"].values() for p in ps})
    git_ids, hashes = set(), set()
    if paths:
        log = _prior_git(code_root(root), ["log", "--format=%H%x1f%s", "--"] + paths) or ""
        for line in log.splitlines():
            h, _, subj = line.partition("\x1f")
            hashes.add(h)
            git_ids.update(_PRIOR_ID_RE.findall(subj))
    short = {h[:7]: h for h in hashes}
    pats = [re.compile(r"(?<![\w.-])" + re.escape(b) + r"(?![\w-])") for b in a["files"]]
    pats += [re.compile(r"(?<![\w])" + re.escape(s) + r"(?![\w])") for s in a["symbols"]]
    tag_strs = [f"[prdt {t}]" for t in a["tags"]]
    rows = []
    for row, p, _problems in scan_tickets(root) or []:
        oid = row["id"]
        if oid == tid:
            continue
        try:
            otext = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        ofm, obody = parse_frontmatter_text(otext)
        score = sum(2 for rx in pats if rx.search(obody)) + sum(2 for t in tag_strs if t in obody)
        if oid in git_ids:
            score += 2
        if hashes and any((h := short.get(x[:7])) and h.startswith(x) for x in _PRIOR_HEX_RE.findall(obody)):
            score += 2
        if a["feature"] and row["feature"] == a["feature"]:
            score += 1
        if score:
            title = ofm.get("title") if isinstance(ofm.get("title"), str) and ofm.get("title") else (row["slug"] or "")
            rows.append((oid, one_line(title)[:100], row["status"] or "-", score))
    rows.sort(key=lambda r: (-r[3], -_prior_num(r[0]), r[0]))
    return a, rows


def _prior_num(tid):
    m = re.search(r"(\d+)$", tid)
    return int(m.group(1)) if m else 0


def _prior_anchor_names(a):
    names = list(a["files"]) + [f"`{s}`" for s in a["symbols"] if s not in a["files"]] + [f"[prdt {t}]" for t in a["tags"]]
    if a["feature"]:
        names.append(f"feature: {a['feature']}")
    shown = ", ".join(one_line(n) for n in names[:6])
    return shown + (f" +{len(names) - 6}" if len(names) > 6 else "")


def _prior_row(r):
    return f"- {r[0]} · {r[1]} · {r[2]}"


def _prior_seen_path(session):
    s = re.sub(r"[^A-Za-z0-9_.-]", "_", str(session or ""))[:120]
    return prdt_home() / "run" / "prior-tickets" / f"{s}.json" if s.strip("._") else None


def _prior_seen_save(seen_p, seen):
    """T-1526 R1: the ONE write of run/prior-tickets/<session>.json — link-refusing `state_write`, creates
    run/prior-tickets. A write that cannot happen is skipped (the next call shows the lines again)."""
    try:
        state_write(prdt_home(), seen_p, json.dumps(seen))
    except (OSError, StateLinkError):
        pass


def _prior_one(ev, f, root, with_notes):
    """One written ticket file → (lines, tid, closing): the effect notices (Write/Edit only) then the
    `[prdt fix history]` line, exactly what the hook printed before the Bash path existed. `closing` =
    this write sets `status: done`. Any failure → whatever lines were built so far."""
    notes = []
    tid, closing = None, False
    try:
        text = f.read_text(encoding="utf-8", errors="replace")
        fm, _ = parse_frontmatter_text(text)
        tid = fm.get("id") if isinstance(fm.get("id"), str) and fm.get("id") else f.stem
        closing = bool(fm.get("status") == "done" and _EFFECT_DONE_RE.search(_effect_written_text(ev)))
        if with_notes:
            notes = _effect_notice_lines(root, ev, tid, text, fm)   # T-1440: before the type filter (any type)
        if fm.get("type") not in _PRIOR_TYPES:
            return notes, tid, closing
        a, rows = prior_tickets(root, tid, text)
        if not rows:
            return notes, tid, closing
        seen_p = _prior_seen_path(ev.get("session_id"))
        seen = {}
        if seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        already = set(seen.get(tid) or [])
        rows = [r for r in rows if r[0] not in already]
        if not rows:
            return notes, tid, closing
        shown = rows[:_PRIOR_HOOK_MAX_ROWS]
        if seen_p is not None:
            seen[tid] = sorted(already | {r[0] for r in rows})   # the overflow too: `prdt tickets prior` lists it
            _prior_seen_save(seen_p, seen)
    except Exception:
        return notes, tid, closing
    items = [_prior_row(r)[2:] for r in shown]
    if len(rows) > len(shown):
        items.append(PRIOR_TICKETS_MORE.format(k=len(rows) - len(shown), tid=one_line(tid)))
    text = PRIOR_TICKETS_HEAD % (_prior_anchor_names(a), "; ".join(items))
    return [text] + notes, tid, closing


# A real call sits at a command position (line start, after `;` `&` `|` `(` `$(`), optionally behind env
# assignments and a path to the binary. Heredoc bodies and quoted strings are blanked first, so a command that
# only MENTIONS the text (echo, commit message, heredoc, a `--title '… --check …'` value) never matches.
_PRIOR_BASH_RE = re.compile(r"(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:\S*/)?prdt\s+tickets\s+(new|fmt)(?=\s|$)([^;&|\n]*)")
_PRIOR_HEREDOC_RE = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?(?:\n\s*\2(?=\s|$)|$)", re.S)
_PRIOR_QUOTED_RE = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"")
_PRIOR_TID_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+$")   # T-1588: + T-<PREFIX>-<n> (T-1298)
_PRIOR_BASH_MAX_IDS = 3


def _prior_bash_files(ev, root):
    """A completed Bash `prdt tickets new|fmt` call → the ticket files it wrote or normalized: `new` names
    its id in the `[T-N](file://…)` link it prints, `fmt` takes ids as arguments. A dry run or `--check`
    writes nothing → no file."""
    tin = ev.get("tool_input") or {}
    cmd = tin.get("command") if isinstance(tin.get("command"), str) else ""
    cmd = _PRIOR_QUOTED_RE.sub("''", _PRIOR_HEREDOC_RE.sub("", cmd))
    m = _PRIOR_BASH_RE.search(cmd)
    if not m:
        return []
    rest = m.group(2)
    # exact spellings only: the tickets parser sets allow_abbrev=False, so `--dry` / `--chec` are rejected by the CLI
    if re.search(r"(?:^|\s)--(?:dry-run|check)(?=\s|$)", rest):
        return []
    resp = ev.get("tool_response")
    out = resp.get("stdout") if isinstance(resp, dict) else resp
    out = out if isinstance(out, str) else ""
    if m.group(1) == "new":
        ids = re.findall(r"\[([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+)\]\(", out)[:1]
    else:
        ids = [t for t in rest.split() if _PRIOR_TID_RE.match(t)][:_PRIOR_BASH_MAX_IDS]
    files = []
    for tid in ids:
        for c in sorted(root.glob(f"docs/**/{tid}.md")):
            if c.is_file() and "tickets" in c.resolve().relative_to(root).parts:
                files.append(c)
                break
    return files


_PRIOR_MOMENT = "ticket"
_PRIOR_MOMENT_HOOK = "prdt-prior-tickets.sh"


def _prior_moment_text(ev, tid, closing):
    """T-1556 (T-1207 M6): the `ticket` moment frame, when `discipline/moments/ticket.md` is installed.
    Its body (every section the PO's session start does not already carry) rides the session's FIRST
    ticket write, once — claimed with `moment_mark` (O_EXCL, atomic) after the frame is built; its
    `## Done` section rides a close write, once per ticket per session. Frontmatter comes from the
    session-start hook's `--plan` JSON, never parsed here. Any failure → [] (today's output)."""
    try:
        droot = discipline_root()
        mfile = droot / "moments" / f"{_PRIOR_MOMENT}.md" if droot else None
        sid = ev.get("session_id")
        if mfile is None or not mfile.is_file() or not isinstance(sid, str) or not MOMENT_SID_RE.match(sid):
            return []
        mark = prdt_home() / "run" / "moments" / sid / _PRIOR_MOMENT
        try:
            os.stat(mark, follow_symlinks=False)
            first = False
        except FileNotFoundError:
            first = True
        done_key = f"moment-done:{tid}"
        seen_p = _prior_seen_path(sid)
        seen = {}
        if closing and seen_p is not None:
            try:
                seen = json.loads(seen_p.read_text(encoding="utf-8"))
                seen = seen if isinstance(seen, dict) else {}
            except (OSError, ValueError):
                seen = {}
        want_done = bool(closing and tid and not seen.get(done_key))
        if not first and not want_done:
            return []
        start = os.environ.get("PRDT_PRIOR_HOOK_DIR") or str(prdt_home() / "hooks")
        r = subprocess.run(["bash", os.path.join(start, "prdt-session-start.sh"), "--plan", "po"],
                           capture_output=True, text=True, timeout=15, stdin=subprocess.DEVNULL)
        plan = json.loads(r.stdout)
        if r.returncode != 0 or not isinstance(plan, dict) or plan.get("legacy") or plan.get("moments_error"):
            return []
        ent = next((m for m in plan.get("moments") or [] if isinstance(m, dict) and m.get("moment") == _PRIOR_MOMENT), None)
        hooks = [h.strip() for h in re.split(r"[·,]", ent.get("hook") or "")] if ent and isinstance(ent.get("hook"), str) else []
        who = ent.get("persona") if ent else None
        who = [who] if isinstance(who, str) else who
        if not ent or ent.get("errors") or _PRIOR_MOMENT_HOOK not in hooks or not isinstance(who, list) or "po" not in who:
            return []
        have = {str(h).strip().lower() for h in (ent.get("hot") or [])}   # already in the PO's session start
        raw = mfile.read_text(encoding="utf-8")
        lines = raw.split("\n")
        body_at = 0
        if lines and lines[0].strip() == "---":
            body_at = next((i + 1 for i in range(1, len(lines)) if lines[i].strip() == "---"), 0)
        secs, cur = [], None   # [heading-key, [lines]]; key None = text before the first `## `
        for ln in lines[body_at:]:
            if ln.startswith("## "):
                cur = [ln[3:].strip().lower(), [ln.rstrip()]]; secs.append(cur)
            else:
                if cur is None:
                    cur = [None, []]; secs.append(cur)
                cur[1].append(ln.rstrip())
        def block(sel):
            out = []
            for key, body in secs:
                if sel(key):
                    while body and not body[-1].strip():
                        body.pop()
                    t = "\n".join(body).strip("\n")
                    if t:
                        out.append(t)
            return out
        parts = block(lambda k: k != "done" and k not in have) if first else []
        done = block(lambda k: k == "done" and k not in have) if want_done else []
        if parts and not moment_mark(_PRIOR_MOMENT, sid, claim=True):
            parts = []   # a parallel call claimed the first arrival
        if done and seen_p is not None:
            seen[done_key] = 1
            _prior_seen_save(seen_p, seen)
        parts += done
        return [f"[prdt moment {_PRIOR_MOMENT}]\n" + "\n\n".join(parts)] if parts else []
    except Exception:
        return []


def _prior_hook():
    """PostToolUse payload on stdin → additionalContext listing the prior
    tickets of the ticket just written, or nothing. PO only. Fails open.
    Write|Edit|MultiEdit of a ticket file, or a completed Bash `prdt tickets new|fmt`
    (T-1556: the CLI is 503 of 551 ticket writes); with moments/ticket.md installed the
    ticket moment frame follows the history line."""
    lines, written = [], []   # written: [(tid, closing)]
    try:
        ev = json.loads(sys.stdin.read() or "{}")
        if ev.get("agent_type") != "prdt-po":
            return
        tool = ev.get("tool_name")
        if tool in ("Write", "Edit", "MultiEdit"):
            fp = (ev.get("tool_input") or {}).get("file_path") or ""
            if not re.search(r"(^|/)[A-Z][A-Z0-9]*-\d+\.md$", fp):
                return
            f = Path(fp)
            if not f.is_absolute():
                f = Path(ev.get("cwd") or os.getcwd()) / f
            root = _wordlist_project_root(f.parent)
            if not root or not f.is_file() or "tickets" not in f.resolve().relative_to(root).parts:
                return
            files, with_notes = [f], True
        elif tool == "Bash":
            root = _wordlist_project_root(Path(ev.get("cwd") or os.getcwd()))
            if not root:
                return
            files, with_notes = _prior_bash_files(ev, root), False
        else:
            return
        for f in files:
            got, tid, closing = _prior_one(ev, f, root, with_notes)
            lines += got
            written.append((tid, closing))
    except Exception:
        pass
    if written:
        try:
            for tid, closing in written[:1]:
                lines += _prior_moment_text(ev, tid, closing)
        except Exception:
            pass
    _prior_emit(lines)


def _prior_emit(lines):
    """One PostToolUse additionalContext of `lines` joined by line breaks; nothing when empty."""
    if lines:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                                 "additionalContext": "\n".join(lines)}}, ensure_ascii=False))


def cmd_tickets_prior(args, root):
    """`prdt tickets prior <ID>` — every row the hook would list, uncapped."""
    if len(args.ids) != 1:
        sys.exit("prdt tickets prior: give one ticket id")
    tid = args.ids[0]
    hit = next((p for row, p, _ in (scan_tickets(root) or []) if row["id"] == tid), None)
    if hit is None:
        sys.exit(f"prdt tickets prior: {tid} not found")
    a, rows = prior_tickets(root, tid, hit.read_text(encoding="utf-8", errors="replace"))
    print(f"{tid} names: {_prior_anchor_names(a) or 'nothing'}")
    for r in rows:
        print(_prior_row(r))
    if not rows:
        print("(no prior tickets)")



def cmd_po(args):
    """Launch the PO conversation (thin exec over Claude Code)."""
    root = find_project_root()
    if root is None:
        kind = legacy_kind(os.getcwd())
        if kind:
            print(f"구 productune({kind}) 프로젝트네요 — prdt로 마이그레이션이 필요해요.")
            print("(상태·티켓·위키를 이식하고, 구 마커는 *.migrated로 백업 개명합니다)")
            try:
                ans = input("지금 마이그레이션할까요? [Y/n] ").strip()
            except EOFError:
                ans = "n"
            if ans.lower().startswith("n"):
                sys.exit("중단했어요 — 준비되면 `prdt migrate --dry-run`으로 미리 본 뒤 `prdt`를 다시 실행하세요.")
            cmd_migrate(argparse.Namespace(path=os.getcwd(), dry_run=False, force=False))
            print()
        else:
            print("아직 prdt 프로젝트가 아니에요 — 먼저 init을 진행합니다.\n")
            init_project(os.getcwd())
    # T-408 launch self-heal (old-launcher parity): an already-init'd project on
    # a NEW machine has no ~/.claude.json trust entry — init never re-runs, so
    # heal here on every launch. Idempotent, best-effort, never blocks exec.
    trust_accept_project(root or find_project_root() or Path(os.getcwd()))
    # T-799: last thing before Claude Code owns the tty.
    reset_terminal_input_modes()
    cmd = ["claude", "--agent", "prdt-po"] + (getattr(args, "rest", None) or [])
    try:
        run_claude_then_restore(cmd)
    except FileNotFoundError:
        sys.exit("prdt po: `claude` CLI를 찾을 수 없어요 — Claude Code 설치/PATH 확인")


def _resolve_prdt_repo():
    """PRDT_REPO from ~/.prdt/prdt.env, or exit — shared by `cmd_update` and the
    T-749b pull+install helper below."""
    repo = None
    env = Path.home() / ".prdt" / "prdt.env"
    if env.is_file():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith("PRDT_REPO="):
                repo = line.split("=", 1)[1].strip()
    if not repo or not Path(repo).is_dir():
        sys.exit("prdt update: PRDT_REPO를 찾을 수 없어요 — ~/.prdt/prdt.env 확인 (재설치: packages/core/scripts/install.sh)")
    return repo


def _run_pull_install(repo, *, pull=True, target_sha=None):
    """Re-run `<repo>/scripts/install.sh` — the mechanics `cmd_update` needs once
    its choice is "update" (the run-time nudge that also called this is gone,
    T-1614). T-749b: pulled out of `cmd_update`
    so the nudge never calls `cmd_update(None)` again after already asking —
    that re-entry re-ran the whole version check and rendered the box +
    question a SECOND time (QA grill finding #1). Exits the process on any
    failure (dirty tree / non-fast-forward pull / install.sh failure) — the
    same fatal-on-failure contract `cmd_update` always had.

    T-749c (QA sandbox repro, round 3): a plain `git pull --ff-only` follows
    `@{upstream}`, which can be configured to a DIFFERENT branch than the one
    `remote_ahead`/`releases_pending_between` actually read the shown
    version/notes from (e.g. a local `dev` whose upstream is `origin/main`) —
    silently installing a version whose notes were never shown, or (on the
    "up to date" verdict, where `origin/<branch>` is equal but `@{upstream}`
    is still ahead) installing something right after printing "최신".
    `pull=False` (the up-to-date branch: mirror-refresh only, per the contract
    in `packages/gui/electron/ipc/settings.ts` + both READMEs) skips the pull
    entirely — there is nothing to pull, so nothing to mismatch. `pull=True`
    requires `target_sha`, the exact commit `_remote_target_sha` captured at
    the SAME moment the shown version/notes were read (`origin/<branch>`,
    never `@{upstream}`); it fetches that branch and ff-only-merges to THAT
    sha specifically, then refuses to install if HEAD doesn't land exactly
    there — never whatever `origin/<branch>` (or `@{upstream}`) has moved to
    since."""
    repo = str(repo)
    dirty = [l for l in _git_repo(repo, "status", "--porcelain").stdout.splitlines()
             if l and not l.startswith("??")]
    if dirty:
        sys.exit(f"prdt update: repo에 커밋 안 된 변경이 있어 중단 — 정리 후 재시도: git -C {repo} status")
    if pull:
        if not target_sha:
            sys.exit("prdt update: 보여준 버전의 커밋을 다시 확인하지 못해 중단 — 재시도하세요")
        branch = _git_repo(repo, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if not branch or branch == "HEAD":
            sys.exit("prdt update: 현재 브랜치를 확인할 수 없어 중단")
        f = _git_repo(repo, "fetch", "origin", branch)
        if f.returncode:
            tail = (f.stderr or f.stdout).strip().splitlines()[-1:] or ["?"]
            sys.exit(f"prdt update: fetch 실패({tail[0]}) — repo에서 수동 해결 후 재시도")
        p = _git_repo(repo, "merge", "--ff-only", target_sha)
        if p.returncode:
            tail = (p.stderr or p.stdout).strip().splitlines()[-1:] or ["?"]
            sys.exit(f"prdt update: pull 실패({tail[0]}) — repo에서 수동 해결 후 재시도")
        head = _git_repo(repo, "rev-parse", "HEAD").stdout.strip()
        if head != target_sha:
            sys.exit("prdt update: 안내한 버전과 받아온 커밋이 달라 설치를 건너뜀 — 다시 시도하세요")
    if subprocess.run(["bash", str(Path(repo) / "scripts" / "install.sh")]).returncode:
        sys.exit("prdt update: install 실패 — 위 출력 확인")
    _viewer_after_update()


def _viewer_after_update():
    """T-983: right after install.sh, build the viewer of the project this run
    is in (other projects build on their first PO session start). Runs the
    JUST-installed CLI — this process is the old code. Never fails the update:
    a failure is one line, and the next PO session start retries."""
    root = find_project_root()
    if not root:
        return
    cli = prdt_home() / "bin" / "prdt"
    argv = [str(cli)] if cli.is_file() and os.access(cli, os.X_OK) else [sys.executable, str(Path(__file__).resolve())]
    try:
        r = subprocess.run(argv + ["viewer", "--ensure", "--refresh"], cwd=str(root),
                           env={**os.environ, "PRDT_VIEWER_NO_INSTALL": "1"},
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=900)
    except (subprocess.TimeoutExpired, OSError) as e:
        print(f"prdt update: 뷰어를 만들지 못했어요 — {e}. 다음 PO 세션 시작에 다시 시도해요")
        return
    if r.returncode:
        first = next((l for l in (r.stderr or r.stdout or "").splitlines() if l.strip()), "원인 출력 없음")
        if VIEWER_INSTALL_CMD in first:
            return  # a dependency-install failure: install.sh §1c just said it (one line) — never twice
        print(f"prdt update: 뷰어를 만들지 못했어요 — {first.replace('prdt viewer: ', '', 1)}")


def _git_repo(repo, *a):
    return subprocess.run(["git", "-C", repo, *a], capture_output=True, text=True)


def _remote_git_timeout(timeout=None):
    """T-1100: the git network-call cap of the update-nudge readers (`remote_ahead`,
    `releases_pending_between`, `_remote_target_sha`). Default 2 s; an explicit
    argument wins; `PRDT_REMOTE_AHEAD_TIMEOUT_S` overrides the default (tests under load)."""
    if timeout is not None:
        return timeout
    try:
        v = float(os.environ.get("PRDT_REMOTE_AHEAD_TIMEOUT_S") or 2)
    except ValueError:
        return 2
    return v if v > 0 else 2


def _remote_target_sha(code_root, timeout=None):
    """Full SHA of `origin/<current-branch>` — the exact ref `remote_ahead` /
    `releases_pending_between` already read to compute
    the version + notes an update prompt shows. `_run_pull_install` pulls to
    exactly this sha (never `@{upstream}`, which can point somewhere else
    entirely — e.g. a `dev` branch whose upstream is set to `origin/main`) and
    refuses to install if the pull lands anywhere else. Plain local
    `rev-parse` (no fetch): the objects are already local by the time this is
    called: both `remote_ahead` and `releases_pending_between` already
    fetched `origin/<branch>`. Its first 7 characters are also the "new
    version" label of the no-release-notes prompt (T-749b). None on any failure —
    caller degrades the same way `ahead is None` does."""
    timeout = _remote_git_timeout(timeout)
    try:
        branch = subprocess.run(["git", "-C", str(code_root), "rev-parse", "--abbrev-ref", "HEAD"],
                                 capture_output=True, text=True, timeout=timeout).stdout.strip()
        if not branch or branch == "HEAD":
            return None
        r = subprocess.run(["git", "-C", str(code_root), "rev-parse", f"origin/{branch}"],
                            capture_output=True, text=True, timeout=timeout)
        sha = r.stdout.strip()
        return sha or None
    except (subprocess.TimeoutExpired, OSError):
        return None


def cmd_update(_args):
    """구 productune update 계승: repo pull --ff-only → install.sh 재실행.

    T-749: 설치된 버전 → 새 버전과 그 사이 RELEASES.md 노트를 먼저 보여준다.
    T-1624: 보여준 뒤 묻지 않고 바로 pull+install 한다 — 명령을 직접 친 것이
    곧 동의이고, update/skip 메뉴는 T-1614 에서 사라진 시작 시점 넛지의 것이었다.

    T-749b: 원격이 하나도 안 앞서 있으면 새 섹션이 있을 수 없으므로, "prdt update 는
    늘 install.sh 를 다시 돈다(미러/메뉴판 갱신)"는 구 계약(`packages/gui/electron/
    ipc/settings.ts` · 두 README)대로 install.sh 만 돌고 "최신" 한 줄을 찍는다.
    원격은 앞서 있는데 해당 RELEASES.md 섹션이 없으면(예: 아직 태그 전) 노트 자리에
    "릴리즈 노트 없음" 한 줄, "새 버전" 자리에 커밋 해시를 보이고 설치한다."""
    m = load_messages()
    if sys.stdin.isatty() and sys.stdout.isatty():
        # T-1281: a machine installed before the chat-language question existed is
        # asked once here (no-op once a valid `user-lang` is stored).
        try:
            ask_user_lang_once()
        except EOFError:
            print()
        except KeyboardInterrupt:
            print()
            print(msg(m, "update.cancelled"))
            return
    repo = _resolve_prdt_repo()
    code_root = git_toplevel(repo)
    if code_root is None:
        sys.exit("prdt update: repo 루트를 찾지 못했어요 — git 저장소인지 확인하세요.")
    installed, _ = releases_local(code_root)
    ahead = remote_ahead(code_root)
    if ahead is None:
        sys.exit(msg(m, "update.error.offline"))

    if not ahead:
        # T-749b: nothing on origin at all → the pre-T-749 mirror-refresh
        # contract (GUI settings / both READMEs point at `prdt update` always
        # re-running install.sh) — no prompt, since there is nothing to choose.
        # T-749c: install.sh ONLY — `origin/<branch>` (what `ahead` is actually
        # about) is equal, but a plain `git pull --ff-only` follows
        # `@{upstream}`, which can be a DIFFERENT, still-ahead ref (QA sandbox
        # repro: local `dev` tracking `origin/main`) and would silently
        # install something right after this "최신" line prints.
        _run_pull_install(repo, pull=False)
        _clear_known_update_upto(installed)
        print(msg(m, "update.uptodate", version=installed or "?"))
        return

    new_version, sections = releases_pending_between(code_root, installed)
    # T-749c: captured NOW, same moment the version/notes above came from
    # (`origin/<branch>`) — `_run_pull_install` pulls to exactly this sha,
    # never `@{upstream}`.
    target_sha = _remote_target_sha(code_root)
    if not new_version or not _newer_version(new_version, installed):
        # T-749b: origin IS ahead, but no RELEASES.md section qualifies as a
        # newer version — install anyway, with a "no release notes" line and the
        # remote's short SHA standing in for the version number.
        new_version = target_sha[:7] if target_sha else "?"
        sections = []

    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        # T-785 F4 (2차 발견 — grep sweep, code review 대상은 아니었음): 이 분기는
        # `_render_update_notes`를 거치지 않고 REMOTE
        # RELEASES.md 헤더에서 뽑은 `new_version`을 직접 찍는다 — 같은 제어 문자
        # 통과 결함이 여기도 있었다.
        print(msg(m, "update.noninteractive", installed=installed or "?", new=_strip_control_chars(new_version)))
        return

    if not target_sha:
        sys.exit(msg(m, "update.error.offline"))

    # T-1624: the explicit command installs — the update/skip menu belonged to the
    # removed start-time nudge (T-1614); its skip stamp (last_check/known_update)
    # had no other writer, so the whole path goes.
    _render_update_notes(m, installed or "?", new_version, sections)
    _run_pull_install(repo, target_sha=target_sha)
    _clear_known_update_upto(releases_local(code_root)[0])
    # T-785 F4: same REMOTE-derived `new_version` printed again here, unstripped
    # in the original fix — stripped now too, same reason as the box above.
    print(msg(m, "update.done", old=installed or "?", new=_strip_control_chars(new_version)))
    # T-1617 (design table ③ T, like codex): result + restart hint, then back to
    # the shell — nothing re-runs; open Claude Code sessions keep the old rules
    # beside the new hooks until restarted.
    print(msg(m, "update.restart-hint"))


def _update_state_modify(change):
    """T-1617: one read-modify-write of the update cache from `prdt update`.
    Takes the check lock only when it is free — a running background check holds
    it across network steps, and the interactive command never waits on that; a
    busy or unusable lock writes unlocked (last write wins, as before T-1617)."""
    lock = _update_check_lock_try()
    try:
        st = _read_update_state()
        change(st)
        _write_update_state(st)
    finally:
        if lock is not None and lock is not _UPDATE_CHECK_UNLOCKED:
            lock.close()


def _clear_known_update_upto(installed):
    """T-1617: drop the cached `known_update` once the installed version is not
    below it (a version still above `installed` stays). No cache write when there
    is nothing to drop."""
    if "known_update" not in _read_update_state():
        return

    def _drop(st):
        k = st.get("known_update")
        new = k.get("new") if isinstance(k, dict) else None
        if not (isinstance(new, str) and installed and _newer_version(new, installed)):
            st.pop("known_update", None)
    _update_state_modify(_drop)


# ── update check (T-393 → T-1614: once a day, detached, cache only) ──────────
# T-1614 (T-1447 option C, user-confirmed 2026-11-20): `prdt` start no longer
# ASKS. The start-time prompt sat right before Claude Code took the screen
# (T-957), so whatever it printed was covered at once and a skipped check said
# nothing at all (T-1447 reproduced four silent skip paths). Now:
#   · start (`maybe_start_update_check`, from main()): a tty run whose daily check
#     is due starts ONE detached `prdt _update-check` and goes on — no network, no
#     git, no output, no state write in the foreground. CI / non-tty (hook, pipe)
#     runs start nothing (T-1100 boundary kept).
#   · the detached check (`run_update_check`) writes the cache below. A good
#     verdict spends the day; `norepo` / `failed` leave it unspent so the next tty
#     start retries (design table ④ "다음 시작에 다시 시도").
#   · install only through `prdt update` (design ②-a); readers of the cache are
#     the statusline (T-1615) and the session-end line (T-1616) via `update_notice`.
#
# UPDATE_STATE_SHAPE — `~/.prdt/update-state.json` (tooling-owned,
# contracts/runtime-writes), the contract T-1615 · T-1616 read:
#   last_check        "YYYY-MM-DD"  local day of the last check that reached a
#                                   verdict (= last good check; `cmd_update`'s skip
#                                   stamps it too). Throttle key.
#   last_check_basis  "local"       (absent = legacy UTC date, judged by mtime, T-927)
#   last_result       "ok" | "norepo" | "failed"   outcome of the LAST attempt
#                                   (absent = written before T-1614)
#   last_ok_at        local ISO 8601 time of the last good check, e.g.
#                                   "2026-11-20T17:05:12+09:00" (absent = none yet)
#   known_update      {"new": "<version>"}  present only while the last good check
#                                   saw a newer release; kept through norepo / failed.
#                                   Control bytes already stripped.
# What a surface shows from it: `update_notice` (table ④ mapping, tested in
# test/scripts/prdt-update-check-background.test.ts).
#   · pending version comes from REMOTE <codeRoot>/docs/RELEASES.md (T-393/T-749,
#     section = ^## , version = first token after '## ').

UPDATE_CHECK_STALE_DAYS = 3   # design ④: a failed check is shown once the last good one is older (proposed value)

def prdt_repo_dir():
    """PRDT_REPO (=<clone>/packages/core) from ~/.prdt/prdt.env, or None."""
    env = Path.home() / ".prdt" / "prdt.env"
    if env.is_file():
        try:
            for line in env.read_text(encoding="utf-8").splitlines():
                if line.startswith("PRDT_REPO="):
                    p = line.split("=", 1)[1].strip()
                    if p and Path(p).is_dir():
                        return Path(p)
        except OSError:
            pass
    return None


def _update_state_path():
    return Path.home() / ".prdt" / "update-state.json"


def _read_update_state():
    """The cache as a dict — missing, unreadable or a non-object JSON value
    (`[]`, `"x"`, `3`) all read as empty (T-1614 QA: a non-object crashed every
    tty start)."""
    st = read_json(_update_state_path())
    return st if isinstance(st, dict) else {}


# T-1614 QA qa1: single flight. One flock on ~/.prdt/run/update-check.lock
# (tooling-owned `run/`, contracts/runtime-writes) covers the whole check —
# network steps AND the state read-modify-write. A start that cannot take it
# (a check is running) spawns nothing; one that can hands its locked open file
# to the child (pass_fds + _UPDATE_CHECK_LOCK_ENV) so the lock is never free
# between spawn and check. flock dies with its holder, so a crashed or killed
# check leaves no stale lock — the file left behind is harmless.
# T-1614 QA qa2: the lock sits beside the state it guards (HOME/.prdt, never
# PRDT_HOME), so two PRDT_HOMEs under one HOME share one lock. A lock file that
# exists but is not writable is opened read-only (flock needs no write access).
# A lock path that cannot be opened at all (run/ read-only with no lock file,
# run/ a regular file) never stops the check: it runs unlocked
# (_UPDATE_CHECK_UNLOCKED) — single flight is lost on that machine, the check is not.
_UPDATE_CHECK_LOCK_ENV = "PRDT_UPDATE_CHECK_LOCK_FD"
_UPDATE_CHECK_UNLOCKED = object()


def _update_check_lock_path():
    return _update_state_path().parent / "run" / "update-check.lock"


def _update_check_lock_open():
    """The lock file opened for flock — append (creates it), else read-only — or
    None when it cannot be opened at all."""
    p = _update_check_lock_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    for mode in ("a", "r"):
        try:
            return open(p, mode)
        except OSError:
            continue
    return None


def _update_check_lock_try():
    """The lock file, open and flock'ed (non-blocking); None when a check holds
    it; _UPDATE_CHECK_UNLOCKED when the lock path is unusable."""
    fh = _update_check_lock_open()
    if fh is None:
        return _UPDATE_CHECK_UNLOCKED
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fh
    except OSError:
        fh.close()
        return None


def _update_check_lock_inherited():
    """The fd a start handed this check, when it really is the lock file (same
    inode); None otherwise. The env var is removed so nothing below inherits it."""
    raw = os.environ.pop(_UPDATE_CHECK_LOCK_ENV, None)
    try:
        fd = int(raw)
        a, b = os.fstat(fd), os.stat(_update_check_lock_path())
        if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino):
            return None
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)   # already ours: same open file description
        return os.fdopen(fd, "rb")                       # a holder only; the start may have opened it read-only
    except (TypeError, ValueError, OSError):
        return None


@contextlib.contextmanager
def _update_check_lock():
    """Hold the check lock for the block: the inherited one, else wait for it
    (a direct `prdt _update-check` queued behind a running check — the caller
    re-reads the cache under the lock and finds the check no longer due). An
    unusable lock path runs the block unlocked; never raises."""
    fh = _update_check_lock_inherited()
    try:
        if fh is None:
            fh = _update_check_lock_open()
            if fh is not None:
                try:
                    fcntl.flock(fh, fcntl.LOCK_EX)
                except OSError:
                    pass
        yield
    finally:
        if fh is not None:
            fh.close()


def _local_day(ts=None):
    """T-927: calendar day (YYYY-MM-DD) in the device's local timezone."""
    d = datetime.now() if ts is None else datetime.fromtimestamp(ts)
    return d.strftime("%Y-%m-%d")


def _update_check_due(state, state_mtime, now_ts=None):
    """T-927: True when the once-a-day update check has not run on today's LOCAL
    day. A `last_check_basis == "local"` state stores the local date directly.
    A legacy state (UTC date, no basis key) is read through the state file's
    mtime — written at the moment of the last check — converted to a local day,
    so neither a second prompt on the same local day nor a skipped extra day."""
    today = _local_day(now_ts)
    last = state.get("last_check")
    if not last:
        return True
    if state.get("last_check_basis") == "local":
        return last != today
    if state_mtime is None:
        return last != today
    return _local_day(state_mtime) != today


def _write_update_state(state):
    try:
        p = _update_state_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p, json.dumps(state, indent=2) + "\n")
    except OSError:
        pass


def _parse_releases(text):
    """(version, section_text) of the NEWEST `## ` section in a RELEASES.md body,
    or (None, None). T-394 contract: section boundary ^## , version = first token
    after '## '. Preamble above the first `## ` is ignored."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if l.startswith("## ")), None)
    if start is None:
        return None, None
    tok = lines[start][3:].split()
    if not tok:
        return None, None
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    return tok[0], "\n".join(lines[start:end]).rstrip("\n")


def _parse_all_releases(text):
    """Every `## <version>` section in a RELEASES.md body, as
    `[(version, section_text), ...]` in file order (newest first, by the format's
    own convention). Same anchor as `_parse_releases` (T-394): section boundary
    `^## `, version = first whitespace token after `## `. T-749: the update
    prompt shows every version BETWEEN installed and new, not just the newest."""
    lines = text.splitlines()
    starts = [i for i, l in enumerate(lines) if l.startswith("## ")]
    out = []
    for idx, start in enumerate(starts):
        tok = lines[start][3:].split()
        if not tok:
            continue
        end = starts[idx + 1] if idx + 1 < len(starts) else len(lines)
        out.append((tok[0], "\n".join(lines[start:end]).rstrip("\n")))
    return out


def _releases_sections(code_root_path):
    """Every `## <version>` anchor in RELEASES.md, as a set of version tokens.
    Same anchor the updater parses (T-394): first whitespace token after `## `."""
    try:
        text = (Path(code_root_path) / "docs" / "RELEASES.md").read_text(encoding="utf-8")
    except OSError:
        return set()
    return _releases_tokens(text)


def _releases_tokens(text):
    """The `## <version>` anchor tokens of RELEASES.md text (T-1562: shared by the work-copy and the
    `git show <commit>:docs/RELEASES.md` readers)."""
    return {l[3:].split()[0] for l in text.splitlines()
            if l.startswith("## ") and l[3:].split()}


# Version-shaped tags only (`v1.5`, `v1.5.1`) — a `v`-prefixed non-release tag
# (`vendor-sync`) is not a release cut and must not raise a release-notes miss.
TAG_RE = re.compile(r"^v\d+(?:\.\d+)*$", re.ASCII)


def release_notes_gap_warnings(root, code=None):
    """A `v*` tag exists with no matching `## <version>` section in RELEASES.md.

    contracts §Git and the PO lifecycle both already require the section in the
    SAME change that cuts the tag; nothing checked it, and T-465 observed the
    miss for real (v1.5.1 tagged locally — zero release-note, log, or push trace,
    and the user believed it had shipped). Tags come from the CODE repo, which is
    where both the tag and `<codeRoot>/docs/RELEASES.md` live. Matching is exact
    string against the tag — no normalization guessing, since that token IS the
    updater's anchor. Degrade-never-raise: no git, not a repo, or no version-shaped
    tag → silence, same posture as the rest of the doctor. T-1529: `code` = one
    product's code repo; None = the first product's."""
    cr = code if code is not None else code_root(root)
    try:
        r = _git(["tag", "--list", "v*"], cr)
    except (OSError, subprocess.SubprocessError):
        return []
    if r.returncode != 0:
        return []
    tags = sorted(t for t in (x.strip() for x in r.stdout.splitlines()) if TAG_RE.match(t))
    if not tags:
        return []
    have = _releases_sections(cr)
    missing = [t for t in tags if t not in have]
    if not missing:
        return []
    if code is None:
        rel = f"{code_dir_name(root)}/docs/RELEASES.md" if code_dir_name(root) else "docs/RELEASES.md"
    else:
        rel_dir = Path(os.path.relpath(cr, root)).as_posix()
        rel = "docs/RELEASES.md" if rel_dir == "." else f"{rel_dir}/docs/RELEASES.md"
    return [f"release-notes: tag(s) {' '.join(missing)} cut with no matching "
            f"`## <version>` section in {rel} — contracts requires the section in "
            f"the SAME change that cuts the tag"]


# ── README staleness at a cut tag (T-589) ─────────────────────────────────────
#
# `po/playbooks/retro.md` and `patch-cycle.md` §Rules (37e98bf) landed the duty
# next to the release-notes rule they already carried: `<codeRoot>/README.md`,
# and only that file, is tested against the TAGGED TREE — never the diff — on
# three predicates. This mirrors `release_notes_gap_warnings` on purpose: same
# code-root anchor, same degrade-rather-than-raise posture (no tag, no git, or
# an unreadable README/CLI source at the tag → silence, exactly like a missing
# RELEASES section never raises when there is no tag to measure against), same
# bar of reporting only an OBSERVED violation.
#
# Ground truth is read from the NEWEST version-shaped tag's own tree, never the
# working tree: the tag's file list (`git ls-tree`), and the tag's own CLI
# source (`packages/core/scripts/prdt` as it stood at that tag) for the
# subcommand set and the PERSONAS/STAGES vocabulary — a project on an older
# shape of this script is judged by what IT shipped, not by what this checkout
# happens to run.
#
# Only a fenced block a reader is meant to RUN is scanned for a path or a
# `prdt <subcommand>` claim — an explicit shell-family info string (bash · sh ·
# shell · zsh · console). This README carries three illustration blocks (a
# one-line summary diagram, a generated-project tree, this repo's own package
# tree) with NO info string, each drawing a directory shape rather than a
# command a reader runs; scanning those too is the measured false positive
# (T-589 §spec) — a placeholder path like `tickets/<version>/T-NNN.md` reads as
# a dead path to a naive scanner, when it was never runnable to begin with.
README_RUNNABLE_FENCE_LANGS = {"bash", "sh", "shell", "zsh", "console"}
_README_FENCE_RE = re.compile(r"^```([^\n]*)\n(.*?)\n^```[ \t]*$", re.MULTILINE | re.DOTALL)
_README_PATH_RE = re.compile(r"[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-]+)+")
_README_SUBCOMMAND_RE = re.compile(r"\bprdt\s+([a-z][a-z0-9_-]*)")
_README_PERSONA_RE = re.compile(r"prdt-([a-z]+)", re.IGNORECASE)
# A stage chain needs ≥2 arrows (≥3 tokens) before it counts as one — a single
# `→` shows up in ordinary prose (e.g. "append → Retro에서 큐레이션") without
# presenting the stage vocabulary at all; requiring two keeps that out.
_README_STAGE_CHAIN_RE = re.compile(r"(?:[A-Za-z]+\s*→\s*){2,}[A-Za-z]+")
_CLI_SUBCOMMAND_RE = re.compile(r"""add_parser\(\s*['"]([a-zA-Z0-9_-]+)['"]""")


def _strip_shell_comment(line):
    """A line without its shell `#` comment (T-810): `#` opens a comment only at
    line start or after whitespace, and never inside a quoted string — so
    `tracks/T-NNN` in `cmd  # ... tracks/T-NNN` is prose, not a path, while
    `"a #b"` or `foo#bar` keep their text."""
    quote = None
    for i, ch in enumerate(line):
        if quote:
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "#" and (i == 0 or line[i - 1].isspace()):
            return line[:i]
    return line


def _readme_runnable_blocks(text):
    """Fenced-block CONTENT for every block whose info string names a shell
    family — never a block with no info string or a non-shell one (the
    project-structure / package-tree illustrations in this very README).
    Shell `#` comments are stripped: their words are prose, not commands/paths."""
    out = []
    for m in _README_FENCE_RE.finditer(text):
        if m.group(1).strip().lower() in README_RUNNABLE_FENCE_LANGS:
            out.append("\n".join(_strip_shell_comment(l) for l in m.group(2).split("\n")))
    return out


def _readme_path_tokens(block_text):
    """repo-path-shaped tokens in a runnable block's text: ≥1 slash, and not a
    URL (`scheme://…`) or an npm-scope package id (`@scope/name` is a package,
    not a filesystem path) — both would otherwise read as a slash-bearing path
    a naive scan then reports as dead."""
    out = []
    for m in _README_PATH_RE.finditer(block_text):
        s = m.start()
        if block_text[max(0, s - 3):s] == "://" or (s > 0 and block_text[s - 1] == "@"):
            continue
        tok = m.group(0).rstrip(".,;:)")
        if tok:
            out.append(tok)
    return out


def _cli_subcommands(cli_source):
    """Registered subcommand names, parsed out of the tagged CLI source text
    itself (`sub.add_parser("name", …)`) — never imported/executed, since this
    is another tag's bytes, not necessarily this process's own module."""
    return {m.group(1) for m in _CLI_SUBCOMMAND_RE.finditer(cli_source)}


def _cli_tuple(cli_source, name):
    """The quoted-string members of a module-level `NAME = (...)` tuple literal
    in the tagged CLI source (`PERSONAS`, `STAGES`) — same text-parse posture
    as `_cli_subcommands`."""
    m = re.search(rf"^{name}\s*=\s*\(([^)]*)\)", cli_source, re.MULTILINE)
    if not m:
        return set()
    return {t.strip().strip("\"'") for t in m.group(1).split(",") if t.strip().strip("\"'")}


def _readme_shown_stages(text):
    """Stage tokens the README actually PRESENTS as one arrow-connected chain
    (the lifecycle line's own convention: `Define → Build → Ship → Retro →
    idle`) — never a stray single arrow elsewhere in prose."""
    tokens = set()
    for line in text.splitlines():
        if line.count("→") < 2:
            continue
        m = _README_STAGE_CHAIN_RE.search(line)
        if m:
            tokens |= {w.lower() for w in re.findall(r"[A-Za-z]+", m.group(0))}
    return tokens


def _readme_git_timeout_s():
    """Per-git-call budget of the README-at-tag check: 10 s (`_git`'s default),
    or `PRDT_README_GIT_TIMEOUT_S` when set (T-1274 — the test that proves a
    timeout is named sets it near zero)."""
    try:
        v = float(os.environ.get("PRDT_README_GIT_TIMEOUT_S", ""))
        return v if v > 0 else 10
    except ValueError:
        return 10


def readme_stale_at_tag_warnings(root, code=None):
    """`<codeRoot>/README.md`, evaluated against the newest `v*` tag's own
    tree — never the working tree or the diff (retro.md / patch-cycle.md
    §Rules, 37e98bf). Four predicates, three of them real violations and one
    that never is:

      A. a repo path a runnable block names does not resolve at the tag;
      B. a `prdt <subcommand>` a runnable block shows is not one the tagged
         CLI accepts;
      D. the persona (`prdt-<name>`) or stage (the arrow-chain) vocabulary the
         README presents disagrees with the tagged CLI's own PERSONAS/STAGES,
         in EITHER direction — named-but-not-shipped, or shipped-but-never-
         presented, both count.

    C — a registered subcommand the README never shows (a runnable-block
    invocation) or names (anywhere in its text) — is deliberately NEVER a
    violation: a machine cannot tell a newcomer-facing surface from a
    tooling-internal one, and inventing that boundary where no violation was
    observed is exactly what doctrine forbids. It rides along as one
    `Advisory` line precisely when it is the ONLY thing this check found —
    the moment A, B, or D produced a real violation, that already-broken
    result is what a reader needs to act on, so the advisory line is left out
    rather than padding a violations list it was never meant to join.

    Degrade-never-raise, same posture as `release_notes_gap_warnings`: no git,
    no version-shaped tag, or the README/CLI source unreadable at that tag
    (either file plain absent there, or an old shape this parse can't read)
    all fall through to `[]` — a silence, not a claim that nothing is stale.

    T-1274: a git call that TIMES OUT is not one of those silences — git was
    there and the answer is unknown, so the check returns `Skipped` naming the
    timed-out call. Before, it fell into the `[]` above and a loaded machine
    printed no stale lines for a README that had them. The budget is
    `_readme_git_timeout_s()`. T-1529: `code` = one product's code repo; None =
    the first product's."""
    cr = code if code is not None else code_root(root)
    budget = _readme_git_timeout_s()

    def timed_out(what):
        return Skipped(f"readme vs shipped tag: `git {what}` did not answer within {budget:g} s — "
                       f"the machine is busy; re-run prdt doctor later")

    try:
        r = _git(["tag", "--list", "v*"], cr, timeout=budget)
    except subprocess.TimeoutExpired:
        return timed_out("tag --list")
    except (OSError, subprocess.SubprocessError):
        return []
    if r.returncode != 0:
        return []
    tags = [t.strip() for t in r.stdout.splitlines() if TAG_RE.match(t.strip())]
    keyed = sorted((k, t) for t in tags for k in (_version_key(t),) if k is not None)
    if not keyed:
        return []
    tag = keyed[-1][1]

    class _ShowTimeout(Exception):
        pass

    def show(path):
        try:
            sr = _git(["show", f"{tag}:{path}"], cr, timeout=budget)
        except subprocess.TimeoutExpired:
            raise _ShowTimeout(path)
        except (OSError, subprocess.SubprocessError):
            return None
        return sr.stdout if sr.returncode == 0 else None

    try:
        readme = show("README.md")
        if readme is None:
            return []
        # T-1170: the CLI body lives in prdt_cli.py behind the `prdt` launcher at
        # tags cut after the split; older tags still hold the whole CLI in `prdt`.
        cli_source = show("packages/core/scripts/prdt_cli.py")
        if cli_source is None:
            cli_source = show("packages/core/scripts/prdt")
    except _ShowTimeout as e:
        return timed_out(f"show {tag}:{e.args[0]}")
    if cli_source is None:
        return []
    try:
        lr = _git(["ls-tree", "-r", "--name-only", tag], cr, timeout=budget)
    except subprocess.TimeoutExpired:
        return timed_out(f"ls-tree {tag}")
    except (OSError, subprocess.SubprocessError):
        return []
    if lr.returncode != 0:
        return []
    files = {l.strip() for l in lr.stdout.splitlines() if l.strip()}
    dirs = set()
    for f in files:
        parts = f.split("/")
        for i in range(1, len(parts)):
            dirs.add("/".join(parts[:i]))

    if code is None:
        rel = f"{code_dir_name(root)}/README.md" if code_dir_name(root) else "README.md"
    else:
        rel_dir = Path(os.path.relpath(cr, root)).as_posix()
        rel = "README.md" if rel_dir == "." else f"{rel_dir}/README.md"
    blocks = _readme_runnable_blocks(readme)

    # A — repo paths named in a runnable block that don't resolve at the tag.
    dead_paths = sorted({tok for b in blocks for tok in _readme_path_tokens(b)
                          if tok not in files and tok not in dirs})

    # B — `prdt <subcommand>` shown in a runnable block the tagged CLI refuses.
    shipped_cmds = _cli_subcommands(cli_source)
    shown_cmds = {m.group(1) for b in blocks for m in _README_SUBCOMMAND_RE.finditer(b)}
    dead_cmds = sorted(shown_cmds - shipped_cmds)

    # D — persona/stage vocabulary, either direction.
    shipped_personas = _cli_tuple(cli_source, "PERSONAS")
    shipped_stages = _cli_tuple(cli_source, "STAGES")
    shown_personas = {m.group(1).lower() for m in _README_PERSONA_RE.finditer(readme)}
    shown_stages = _readme_shown_stages(readme)
    extra_personas = sorted(shown_personas - shipped_personas)
    missing_personas = sorted(shipped_personas - shown_personas)
    extra_stages = sorted(shown_stages - shipped_stages)
    missing_stages = sorted(shipped_stages - shown_stages)

    violations = []
    for tok in dead_paths:
        violations.append(f"readme: {rel} names path `{tok}` in a runnable block "
                           f"that does not resolve at {tag} — stale against the shipped tag")
    for cmd in dead_cmds:
        violations.append(f"readme: {rel} shows `prdt {cmd}` in a runnable block, "
                           f"which {tag}'s CLI does not accept — stale against the shipped tag")
    if extra_personas or missing_personas:
        bits = []
        if extra_personas:
            bits.append(f"names `prdt-<x>` for {', '.join(extra_personas)}, which {tag} does not ship")
        if missing_personas:
            bits.append(f"never presents shipped persona(s) {' '.join(missing_personas)}")
        violations.append(f"readme: {rel} persona vocabulary disagrees with {tag} — " + "; ".join(bits))
    if extra_stages or missing_stages:
        bits = []
        if extra_stages:
            bits.append(f"names stage(s) {' '.join(extra_stages)}, which {tag} does not ship")
        if missing_stages:
            bits.append(f"never presents shipped stage(s) {' '.join(missing_stages)}")
        violations.append(f"readme: {rel} stage vocabulary disagrees with {tag} — " + "; ".join(bits))

    if violations:
        return violations

    # C — advisory only, and only when nothing above already fired.
    mentioned = {c for c in shipped_cmds if re.search(rf"\b{re.escape(c)}\b", readme)}
    unmentioned = sorted(shipped_cmds - mentioned)
    if unmentioned:
        return Advisory(
            [f"readme: {tag} ships subcommand(s) {' '.join(unmentioned)} that {rel} "
             f"never shows or names — not a violation on its own; a tooling-internal "
             f"surface can legitimately stay unlisted"])
    return []


def releases_pending_between(code_root, installed_version, timeout=None):
    """(new_version, [(version, section_text), ...]) — every REMOTE RELEASES.md
    section strictly above `installed_version`, newest first; `new_version` is
    the newest of those. `(None, [])` on any fetch failure or when nothing
    qualifies. T-749: the update prompt (explicit `prdt update` and the run-time
    nudge) must show the notes of EVERY version between installed and new, not
    just the newest one — same remote-read rationale T-393 set
    (an out-of-date install's LOCAL RELEASES.md carries no pending
    section, so the notes must come from the new version's copy, not the
    pre-update local one). `installed_version` unparseable/None → every
    parseable remote section qualifies (mirrors `_newer_version`'s "unreadable
    local leaves nothing to compare against" posture)."""
    return _releases_pending(code_root, installed_version, timeout) or (None, [])


def _releases_pending(code_root, installed_version, timeout=None):
    """`releases_pending_between`, but None when a step FAILED (detached HEAD,
    fetch, show, timeout) instead of folding that into "nothing newer" — the
    detached check records a failed step as `failed`, never as an `ok` that
    spends the day and drops `known_update` (T-1614 QA qa1)."""
    timeout = _remote_git_timeout(timeout)
    def g(*a, t=timeout):
        return subprocess.run(["git", "-C", str(code_root), *a],
                              capture_output=True, text=True, timeout=t)
    try:
        branch = g("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if not branch or branch == "HEAD":
            return None
        if g("fetch", "origin", branch).returncode != 0:
            return None
        s = g("show", f"origin/{branch}:docs/RELEASES.md")
        if s.returncode != 0:
            return None
    except (subprocess.TimeoutExpired, OSError):
        return None
    ik = _version_key(installed_version)
    out = []
    for v, text in _parse_all_releases(s.stdout):
        vk = _version_key(v)
        if vk is None:
            continue
        if ik is not None and vk <= ik:
            continue
        out.append((v, text))
    if not out:
        return None, []
    out.sort(key=lambda pair: _version_key(pair[0]), reverse=True)
    return out[0][0], out


def remote_ahead(code_root, timeout=None):
    """True only when `origin/<current-branch>` is STRICTLY AHEAD of local HEAD —
    i.e. local HEAD is an ancestor of the remote tip and the two differ, which is
    exactly the case `cmd_update`'s `pull --ff-only` can satisfy. False when equal,
    when local is ahead, and when the two have diverged. None on any failure
    (detached HEAD, branch absent on origin, offline, 2s timeout, no remote) →
    caller degrades to silence.

    T-456: this used to be `remote != local` with a note that direction was
    deliberately not asserted ("matching the 구 productune update contract"). That
    made every clone that is AHEAD of origin — i.e. every dev clone, all cycle
    long — get a daily prompt no choice could satisfy: `update now` either aborts
    on the dirty tree or fast-forwards to a no-op, so only `skip` ends it. The
    nudge exists to offer an update that can be taken; a non-fast-forwardable
    difference is not one."""
    timeout = _remote_git_timeout(timeout)
    def g(*a, t=timeout):
        return subprocess.run(["git", "-C", str(code_root), *a],
                              capture_output=True, text=True, timeout=t)
    try:
        branch = g("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        local = g("rev-parse", "HEAD").stdout.strip()
        if not branch or branch == "HEAD" or not local:   # detached / no commit
            return None
        r = g("ls-remote", "origin", branch)
        if r.returncode != 0 or not r.stdout.strip():     # offline / no remote / branch not on origin
            return None
        remote = r.stdout.split()[0].strip()
        if remote == local:                               # up to date — no fetch needed
            return False
        # Direction needs the remote COMMIT, not just its SHA: fetch it (objects
        # land locally, no working-tree change), then ask whether local is an
        # ancestor of it. Non-zero = not an ancestor (local ahead / diverged) or
        # the object is unreachable (shallow clone) — both mean "no offer".
        if g("fetch", "origin", branch).returncode != 0:
            return None
        rc = g("merge-base", "--is-ancestor", local, remote).returncode
        return {0: True, 1: False}.get(rc)   # 1 = not an ancestor; any other exit (128 …) = the check failed (T-1614 QA qa2)
    except (subprocess.TimeoutExpired, OSError):
        return None


def _version_key(v):
    """Sortable key for a `v<N>.<m>[.<p>]` release tag, or None when unparseable.
    Tuple compare gives the right order across lengths: v1.5 < v1.5.1 < v1.6."""
    m = re.match(r"^v?(\d+(?:\.\d+)*)", (v or "").strip(), re.ASCII)
    return tuple(int(x) for x in m.group(1).split(".")) if m else None


def releases_local(code_root):
    """(version, section_text) of the newest section in the LOCAL docs/RELEASES.md,
    or (None, None) when the file is absent/unreadable/sectionless."""
    try:
        return _parse_releases((Path(code_root) / "docs" / "RELEASES.md").read_text(encoding="utf-8"))
    except OSError:
        return None, None


def _newer_version(remote_v, local_v):
    """T-456: True only when the remote's newest release section advertises a version
    strictly above the installed one — never an equal or lower version (the v1.5 offered
    to a clone already on v1.6 was the reported defect). An unparseable REMOTE version
    is not provably an upgrade → False (silence). An unreadable LOCAL RELEASES.md leaves
    nothing to compare against → True, because the caller only reaches here once
    `remote_ahead` has already proven the clone is strictly behind; failing closed here
    would silently strand such an install."""
    rk = _version_key(remote_v)
    if rk is None:
        return False
    lk = _version_key(local_v)
    return True if lk is None else rk > lk


# T-785 F4: C0 (0x00-0x1F) + DEL (0x7F) + C1 (0x80-0x9F), minus tab (0x09) and
# newline (0x0A) — release-notes text is printed straight from a REMOTE
# docs/RELEASES.md and must never carry a raw control byte onto the terminal.
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _strip_control_chars(s):
    """`s` with every C0/C1 control character removed except tab and newline
    (T-785 F4) — used on every piece of a REMOTE RELEASES.md section (version
    token, header, body line) before it reaches a `print()`."""
    return _CONTROL_CHAR_RE.sub("", s or "")


def _render_update_notes(m, installed, new_version, sections):
    """The version+notes box `cmd_update` shows (the run-time nudge is gone, T-1614)
    (T-749). Rules-only frame (no right border) — sidesteps CJK double-width
    misalignment that a boxed layout would get wrong; each section's own body
    prints under its own `## <version> — <title>` header, verbatim, newest
    first. `sections`: `[(version, section_text), ...]` as `releases_pending_between`
    returns — every version strictly above `installed`, up to and including
    `new_version`.

    T-785 F4: `sections`/`new_version` come straight off a REMOTE
    `docs/RELEASES.md` (`git show origin/<branch>:…`) shown on a consent
    screen before the user has approved anything — a control character in
    there (cursor move, alt-screen switch, an OSC sequence) would otherwise
    land on the terminal verbatim. Every piece taken from that remote text is
    run through `_strip_control_chars` first; the box's own drawing (the
    rule, the catalog strings) is trusted local text and untouched."""
    rule = "─" * 64
    print(rule)
    print(f"  {msg(m, 'update.version-line', installed=installed, new=_strip_control_chars(new_version))}")
    print(rule)
    if not sections:
        # T-749b: origin ahead in git but no qualifying RELEASES.md section —
        # still show the box and still ask, just with no notes to print.
        print(f"  {msg(m, 'update.no-notes')}")
    for idx, (_version, text) in enumerate(sections):
        lines = text.splitlines()
        header = _strip_control_chars(lines[0][3:].strip() if lines else _version)
        if idx:
            print()                    # one blank line between sections, none before the closing rule
        print(f"  {header}")
        for line in lines[1:]:
            line = _strip_control_chars(line)
            print(f"    {line}" if line.strip() else "")
    print(rule)


def _nudge_known_update_to_stderr():
    """T-1100: print the `update.noninteractive` line to stderr when an earlier tty
    run already recorded a pending update (state["known_update"]) that is still
    newer than the installed version. Read-only: state and local RELEASES.md only."""
    try:
        known = _read_update_state().get("known_update")
        new = known.get("new") if isinstance(known, dict) else None
        if not new or not isinstance(new, str):
            return
        repo = prdt_repo_dir()
        code_root = git_toplevel(repo) if repo else None
        if code_root is None:
            return
        installed, _ = releases_local(code_root)
        if installed and not _newer_version(new, installed):
            return
        print(msg(load_messages(), "update.noninteractive", installed=installed or "?",
                  new=_strip_control_chars(new)), file=sys.stderr)
    except Exception:
        return


def maybe_start_update_check(cmd):
    """T-1614 start step — called from main() before dispatch. Never prompts, never
    prints, never touches the network or git and never writes state: when today's
    check is due it spawns one detached `prdt _update-check` (run_update_check) and
    returns. CI and non-tty runs (hook / pipe) spawn nothing (T-1100); a run piped
    inside the user's terminal still gets the cached one-line notice on stderr."""
    if cmd in ("update", "preflight", "_update-check"):   # the updater checks itself; preflight's stdout is JSON
        return
    if os.environ.get("CI"):
        return
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        # T-1100 (PO): `prdt … | less` (stdout a pipe, stderr a tty) keeps the cached
        # signal — no network call, no state write. A hook (stderr not a tty) stays silent.
        if not sys.stdout.isatty() and sys.stderr.isatty():
            _nudge_known_update_to_stderr()
        return
    if not _update_check_due_now():
        return
    lock = _update_check_lock_try()          # a check is running → start none (single flight)
    if lock is None:
        return
    held = lock is not _UPDATE_CHECK_UNLOCKED   # unusable lock path → the check still runs, unlocked
    try:
        # T-1352: stdin=DEVNULL — a detached child holding the user's tty can reset its
        # termios under the Claude Code session `prdt` is about to start.
        subprocess.Popen([sys.executable, os.path.realpath(__file__), "_update-check"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True,
                         pass_fds=(lock.fileno(),) if held else (),
                         env={**os.environ, _UPDATE_CHECK_LOCK_ENV: str(lock.fileno())} if held else
                             {k: v for k, v in os.environ.items() if k != _UPDATE_CHECK_LOCK_ENV})
    except Exception:
        return
    finally:
        if held:
            lock.close()                     # the child's copy keeps the lock held


def _update_check_due_now():
    try:
        mtime = _update_state_path().stat().st_mtime
    except OSError:
        mtime = None
    return _update_check_due(_read_update_state(), mtime)


def run_update_check():
    """T-1614: the once-a-day check itself (`prdt _update-check`, detached). Writes
    UPDATE_STATE_SHAPE; prints nothing, installs nothing. T-1447's four skip reasons
    map as design table ④: already checked today → not started at all (the cache
    keeps saying what it knew); repo path missing → `norepo`; no newer release →
    `ok` without `known_update`; check failed (offline / timeout / any failed
    ls-remote · fetch · show) → `failed`. Runs under the check lock, and only
    while the check is still due when the lock is taken (T-1614 QA qa1)."""
    with _update_check_lock():
        if _update_check_due_now():
            _run_update_check_locked()


def _run_update_check_locked():
    repo = prdt_repo_dir()
    code_root = git_toplevel(repo) if repo else None    # <clone>/packages/core → <clone> (T-394 anchor)
    if code_root is None:
        return _record_update_check("norepo")
    ahead = remote_ahead(code_root)                     # ls-remote + ancestry gate (T-456)
    if ahead is None:
        return _record_update_check("failed")
    new = None
    if ahead:
        installed, _ = releases_local(code_root)
        pending = _releases_pending(code_root, installed)                 # REMOTE RELEASES (T-393)
        if pending is None:
            return _record_update_check("failed")
        new_version, _ = pending
        if new_version and _newer_version(new_version, installed):        # T-456: never an equal-or-lower
            new = _strip_control_chars(new_version)
    return _record_update_check("ok", new)


def _record_update_check(result, new=None):
    """Merge one check outcome into the cache, re-read at write time so a concurrent
    `prdt update` write is not undone. Only `ok` spends the day and touches
    `last_ok_at` / `known_update`. Called under the check lock."""
    state = _read_update_state()
    state["last_result"] = result
    if result == "ok":
        state["last_check"] = _local_day()
        state["last_check_basis"] = "local"
        state["last_ok_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
        if new:
            state["known_update"] = {"new": new}
        else:
            state.pop("known_update", None)
    _write_update_state(state)


def cmd_update_check(_args):
    run_update_check()


def update_notice(state, today=None, installed=None):
    """T-1614: what the statusline / session-end line show from UPDATE_STATE_SHAPE
    (design table ④), or None for nothing:
      {"kind": "norepo"}                     repo path missing (can neither check nor install)
      {"kind": "new", "new": "<version>"}    a newer release is known (and, when `installed`
                                             is given, still above it)
      {"kind": "failed", "last_ok": "YYYY-MM-DD" | None}
                                             the last check failed and the last good one is
                                             more than UPDATE_CHECK_STALE_DAYS days old (or none)
    `today`: "YYYY-MM-DD" (default: local today)."""
    if not isinstance(state, dict):
        return None
    result = state.get("last_result")
    if result == "norepo":
        return {"kind": "norepo"}
    known = state.get("known_update")
    new = known.get("new") if isinstance(known, dict) else None
    if isinstance(new, str) and new and (not installed or _newer_version(new, installed)):
        return {"kind": "new", "new": _strip_control_chars(new)}
    if result != "failed":
        return None
    ok_at = state.get("last_ok_at")
    last_ok = ok_at[:10] if isinstance(ok_at, str) and ok_at else None
    if last_ok is None and isinstance(state.get("last_check"), str):
        last_ok = state["last_check"]                   # pre-T-1614 state: last_check = last good day
    try:
        age = (datetime.strptime(today or _local_day(), "%Y-%m-%d")
               - datetime.strptime(last_ok, "%Y-%m-%d")).days if last_ok else None
    except ValueError:
        age, last_ok = None, None
    if age is not None and age <= UPDATE_CHECK_STALE_DAYS:
        return None
    return {"kind": "failed", "last_ok": last_ok}


_cli_part("meta_backup")  # T-1585: meta backup tick (T-504) · history → prdt_cmd/meta_backup.py


_cli_part("usage")  # T-1585: usage (T-544) · estimate (T-545) → prdt_cmd/usage.py


_cli_part("meta")  # T-1585: meta (T-367) · split|relocate|bootstrap → prdt_cmd/meta.py


# ── doctor ────────────────────────────────────────────────────────────────────

def _repo_root_candidates(prefer_prdt_repo=False):
    """Repo-checkout roots worth trying as the comparand for the three
    mirror↔repo drift checks below, in priority order:

      1. self-reference — two levels up from THIS running file. Free and
         exactly right whenever the copy running IS a repo checkout (a dev
         box invoking `scripts/prdt` directly): `parent.parent` is
         `packages/core`, right where the repo keeps `discipline/`,
         `scripts/prdt` and `scripts/hooks/`.
      2. `PRDT_REPO`, via `prdt_repo_from_env()` — the one thing an
         INSTALLED copy (`~/.prdt/bin/prdt`, a file that lives nowhere near
         any checkout) still remembers about its own source. Without this,
         candidate 1 collapses to `prdt_home()` itself on every installed
         machine (`parent.parent` of `~/.prdt/bin/prdt` is `~/.prdt`), which
         has no `scripts/` directory at all — so the three checks below were
         permanently unable to find a repo to compare against, from any cwd,
         on every machine that ever ran `install.sh` (T-576).

    `prefer_prdt_repo=True` reverses that order — PRDT_REPO first,
    self-reference as fallback. Only `meta_bridge_staleness_warnings` passes
    it (T-734 review finding 1): unlike the three mirror-drift checks below,
    where self-reference and PRDT_REPO are interchangeable comparands (both
    just need to carry the same committed bytes to compare against), the
    bridge check's answer must match the ONE bridge every consumer actually
    EXECUTES — `_meta_bridge()` (the `prdt` CLI's own meta commands) and both
    `hooks/prdt-session-start.sh` / `hooks/prdt-post-dispatch.sh` resolve the
    bridge from `PRDT_REPO` alone, never from self-reference. A dev running
    doctor from a checkout that differs from the installed `PRDT_REPO`
    checkout used to get self-reference's verdict on a bridge nothing ever
    runs, while the bridge every hook and the CLI actually invoke (PRDT_REPO's)
    went unjudged.

    Each candidate is validated the same way regardless of which produced
    it: `scripts/prdt` must exist there as a file — "is this actually a
    prdt repo", not merely "is this a directory". `PRDT_REPO` missing, or
    naming a path that isn't a prdt checkout, simply drops that candidate;
    it never yields a bogus path for a caller to compare against."""
    self_ref = Path(__file__).resolve().parent.parent
    env_repo = prdt_repo_from_env()
    ordered = (env_repo, self_ref) if prefer_prdt_repo else (self_ref, env_repo)
    for base in ordered:
        if base is None:
            continue
        base = Path(base)
        if (base / "scripts" / "prdt").is_file():
            yield base


def _discipline_repo_path():
    """The repo-checkout path to compare the discipline mirror against — the
    first candidate from `_repo_root_candidates()` whose `discipline/` is a
    real directory that ALSO differs from the mirror. That second condition
    is not redundant with the caller's own mirror-equality early-out
    (`discipline_mirror_drift_warnings`): on an installed machine, `~/.prdt`
    itself carries a top-level `discipline/` — the mirror — so the
    self-reference candidate's `discipline/` COINCIDENTALLY names the mirror
    itself (unlike `scripts/prdt` or `scripts/hooks/`, which `~/.prdt` never
    has, so those two candidates are naturally excluded by the `scripts/prdt`
    validity check in `_repo_root_candidates()` instead). Filtering that
    match out here, rather than only in the caller, means a genuinely
    different `PRDT_REPO` candidate is still tried instead of stopping at
    "found a `discipline/` dir" the moment the first one happens to be the
    mirror — the discipline check must never end up comparing the mirror
    against itself, however many candidates get in its way (T-576).

    Only meaningful as a drift comparand when it names a real, DIFFERENT
    directory — see `discipline_mirror_drift_warnings`."""
    mirror = prdt_home() / "discipline"
    for base in _repo_root_candidates():
        p = base / "discipline"
        if p.is_dir() and p.resolve() != mirror.resolve():
            return p
    return None


# T-565 C4: the ONE junk filter, applied at `_tree_files` itself so the drift
# checks share it by construction rather than by anyone remembering to.
#
# T-532 QA G2 added this for the hooks tree only, inside `_hook_roster_files`,
# and the discipline tree kept comparing raw trees — the same Finder that the
# hooks docstring records creating `~/.prdt/hooks/.DS_Store` creates
# `~/.prdt/discipline/.DS_Store`, and there it surfaced as "mirror AHEAD OF /
# HAND-EDITED … promote it into the repo": doctor telling the reader to commit a
# macOS metadata blob. Both classes of junk warning share one property that makes
# them worse than noise — they cannot be cleared by doing what they say, because
# no sync path on either side has an opinion about a file that was never content.
#
# It lives HERE, not in each caller, because copying it a third time is what the
# ticket was raised on. `_hook_roster_files` keeps its own name-shape allowlist
# ON TOP of this, which is a different question (is this a hook?) from this one
# (is this a file at all, or the filesystem's own bookkeeping?).
#
# By component, so junk nested anywhere in the tree is caught. Dot-prefixed
# names go as a class: neither tree carries a legitimate dotfile — discipline is
# `*.md`, hooks are `prdt-*.sh` — and the alternative is enumerating
# `.DS_Store`, `._*`, `.habit.md.swp`, `.#habit.md`, `.localized`, `.git*` and
# whatever the next tool invents.
_JUNK_FILE_RE = re.compile(r"~$|\.sw[a-p]$|\.(bak|orig|rej|tmp)$|^#.*#$|^Thumbs\.db$|^desktop\.ini$",
                           re.IGNORECASE)


def _is_junk_rel(rel):
    """True for a path the filesystem or an editor put there, not a person or a
    sync step — see the note above. `rel` is `/`-joined and relative to the tree."""
    return any(part.startswith(".") or _JUNK_FILE_RE.search(part) for part in rel.split("/"))


def _tree_files(base, include_unreadable=False):
    """Every file under `base`, junk-filtered, keyed by `/`-joined relative path.

    `include_unreadable` widens the walk past `is_file()` to the entries the
    directory listing HAS but that are neither a readable regular file nor a
    directory to descend into — a dangling symlink, a symlink loop, a device
    node. Off by default (a tree walked only to compare CONTENT has nothing to
    compare on one of those); ON where the NAME is itself the finding.
    T-578 QA N1 measured what the default costs there: a dangling `prdt-*.md`
    under the installed agents dir was invisible to all three stub checks — 0
    agent-stub lines, violations=0, total silence — including to the drift
    message that tells the reader to fix "the dangling link", which could never
    fire. `is_file()` answers False for a broken link AND for a loop (ELOOP is
    one of the errors `Path.is_file` swallows), so every try/except further
    down was dead code for both shapes: the repair for an "unreadable = silence"
    defect belongs at the DISCOVERY filter, not only at the read call."""
    def keep(p):
        # `is_dir()` is the exclusion, not `is_file()`'s inverse: a real
        # subdirectory is descended into, never yielded as a file (unchanged).
        return p.is_file() or (include_unreadable and not p.is_dir())
    return {rel: p for rel, p in
            ((str(p.relative_to(base)).replace(os.sep, "/"), p)
             for p in base.rglob("*") if keep(p))
            if not _is_junk_rel(rel)}


def _git_root(path, timeout=2):
    try:
        r = subprocess.run(["git", "-C", str(path), "rev-parse", "--show-toplevel"],
                            capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        return None
    return Path(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None


def _mirror_matches_past_commit(git_root, rel_from_root, content, timeout=2):
    """None = can't tell (no git / path untracked / git call failed) — the
    caller treats that as "not proven behind", never as "proven ahead": we
    only ever CLAIM behind on positive evidence, matching the anti-false-
    positive posture the whole doctor already holds itself to (T-523).
    Bounded to the file's most recent 25 commits (`--max-count`) — enough for
    any realistic sync lag, and local-only (no `fetch`/`ls-remote`), so this
    never becomes the unbounded history walk the docstring above warns against."""
    try:
        log = subprocess.run(
            ["git", "-C", str(git_root), "log", "--max-count=25", "--format=%H", "--", rel_from_root],
            capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        return None
    if log.returncode != 0 or not log.stdout.strip():
        return None
    for commit in log.stdout.split():
        try:
            blob = subprocess.run(["git", "-C", str(git_root), "show", f"{commit}:{rel_from_root}"],
                                   capture_output=True, timeout=timeout)
        except (subprocess.TimeoutExpired, OSError):
            return None
        if blob.returncode == 0 and blob.stdout == content:
            return True
    return False


def discipline_mirror_drift_warnings(droot):
    """T-507 (F1 from the T-476 QA grill): `discipline_root()` always prefers
    the installed mirror over a repo checkout on a real machine — `PRDT_DISCIPLINE`
    aside, `~/.prdt/discipline` wins the moment it exists, repo-fallback is a
    dev-before-first-install path only. So a discipline change that landed in the
    repo (committed, even) binds NO persona until `install.sh`'s mirror step
    (rm -rf + cp -R, install.sh:82-83) reruns — and nothing said so before this
    check. Measured live on this machine 2026-08-27: T-527/T-526 committed to the
    repo, mirror still serving the pre-T-472 text.

    Only fires when `droot` IS the mirror (the env-override and repo-fallback
    branches of `discipline_root()` are each a reason NOT to compare, not a
    drift condition — see the two early returns below) and a real, DIFFERENT
    repo checkout sits at the path `discipline_root()`'s own fallback would
    have used. On an install with no source tree nearby, that fallback path
    collapses onto the mirror itself (this same installed script's
    `parent.parent` IS `~/.prdt`) — same-path compare is a guaranteed no-op,
    so a plain end-user machine never spends more than one `Path.is_dir()`
    call here (AC 5: zero cost with no prdt project / no repo nearby).

    Content, never mtime: `cp -R` rewrites mtimes on every sync (T-507 note),
    so mtime can't distinguish "just synced" from "always identical". Behind
    vs ahead/hand-edited is resolved per differing file against the repo's OWN
    git history (bounded, local-only — see `_mirror_matches_past_commit`):
      - repo has the file, mirror doesn't               → BEHIND
      - mirror has the file, repo doesn't                → AHEAD/HAND-EDITED
      - both have it, mirror bytes == some past commit   → BEHIND (stale sync)
      - both have it, mirror bytes match no commit found → AHEAD/HAND-EDITED
        (git unavailable/inconclusive also lands here — never claimed BEHIND
        without a matching commit in evidence, per the anti-false-positive note)
    The repair differs on purpose: BEHIND is safe to blind-overwrite (nothing in
    the mirror is missing from the repo's own history upstream), so the action
    offered is the ONE existing sync path reused verbatim, not a second one
    invented here. AHEAD/HAND-EDITED is NOT safe to blind-overwrite — that would
    silently drop bytes no commit anywhere has — so the action offered instead
    promotes the mirror's content into the repo (the alternative, discarding it
    via the same sync command as the behind case, is named but never the
    default action string)."""
    env_override = os.environ.get("PRDT_DISCIPLINE")
    if env_override:
        # Explicit dev choice — not a drift condition (false-positive note) and,
        # since T-560, not folded into a clean 0 either: each of these is a
        # reason the check could not LOOK, which the verdict line now says.
        return Skipped("PRDT_DISCIPLINE is set — an explicit dev override, so no mirror is compared")
    mirror = prdt_home() / "discipline"
    if droot is None or droot.resolve() != mirror.resolve():
        return Skipped(f"the bound discipline root is not the mirror at {mirror} — "
                       "repo-fallback or an override is in use, so there is no mirror to drift from")
    repo = _discipline_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the mirror against (AC 5)")
    if repo.resolve() == mirror.resolve():
        return Skipped(f"the fallback path IS the mirror at {mirror} — installed-copy "
                       "coincidence, a same-path compare (AC 5)")

    mirror_files, repo_files = _tree_files(mirror), _tree_files(repo)
    only_repo = sorted(set(repo_files) - set(mirror_files))
    only_mirror = sorted(set(mirror_files) - set(repo_files))
    differing = []
    for rel in sorted(set(repo_files) & set(mirror_files)):
        try:
            if mirror_files[rel].read_bytes() != repo_files[rel].read_bytes():
                differing.append(rel)
        except OSError:
            continue
    if not only_repo and not only_mirror and not differing:
        return []

    git_root = _git_root(repo)
    behind, ahead = list(only_repo), list(only_mirror)
    for rel in differing:
        verdict = None
        if git_root is not None:
            try:
                rel_from_root = str((repo / rel).resolve().relative_to(git_root.resolve()))
            except ValueError:
                rel_from_root = None
            if rel_from_root:
                verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_files[rel].read_bytes())
        (behind if verdict else ahead).append(rel)
    behind.sort()
    ahead.sort()

    sync_cmd = f"rm -rf {mirror} && cp -R {repo} {mirror} && PRDT_DISCIPLINE={mirror} {prdt_home()}/bin/prdt menus"
    warns = []
    if behind:
        warns.append(
            "discipline: mirror BEHIND repo — " + ", ".join(behind[:8]) +
            (f" (+{len(behind) - 8} more)" if len(behind) > 8 else "") +
            f" — {mirror} wins over the repo per discipline_root() priority, so these "
            f"committed changes bind no persona until synced — repair (reuses install.sh's "
            f"own sync step): `{sync_cmd}`")
    if ahead:
        warns.append(
            "discipline: mirror AHEAD OF / HAND-EDITED vs repo — " + ", ".join(ahead[:8]) +
            (f" (+{len(ahead) - 8} more)" if len(ahead) > 8 else "") +
            f" — content in {mirror} that no commit in the repo's history has; a blind resync "
            f"would silently drop it, so repair is per-file: promote it into the repo "
            f"(`cp {mirror}/<file> {repo}/<file>` then commit), or discard it instead with the "
            f"same resync command the behind case uses: `{sync_cmd}`")
    return warns


def _prdt_script_repo_path():
    """The repo-checkout path for `scripts/prdt` itself — the first candidate
    from `_repo_root_candidates()` (self-reference, then `PRDT_REPO`) whose
    `scripts/prdt` exists. Running from the repo, self-reference already IS
    this very file. Running from an installed copy (`~/.prdt/bin/prdt`),
    self-reference collapses to `~/.prdt`, which has no `scripts/prdt` at
    all — `_repo_root_candidates()` drops it, and `PRDT_REPO` (parsed from
    `~/.prdt/prdt.env` by `prdt_repo_from_env()`) is what lets an installed
    copy find a real repo checkout to compare against (T-576), from any cwd.
    Only meaningful as a drift comparand when it names a real file that
    differs from the mirror — see `prdt_script_drift_warnings`."""
    for base in _repo_root_candidates():
        p = base / "scripts" / "prdt"
        if p.is_file():
            return p
    return None


def prdt_script_drift_warnings():
    """T-507 follow-up (same slice, PO-named gap): `discipline_mirror_drift_warnings`
    only ever looks inside `discipline/` — if the prdt SCRIPT FILE itself is stale
    on the installed mirror, the drift-check code above isn't running in the copy
    a user's `prdt doctor` actually invokes, so nothing warns. Same structure,
    reused rather than reinvented: `_mirror_matches_past_commit` for the
    behind-vs-ahead call, the same env-override / no-mirror / no-repo / same-path
    early-outs, and install.sh's own `cp` as the repair (no new sync path).

    Bootstrap limit, named once here rather than left implicit: this warning can
    only fire from a copy that already contains this very check — an installed
    mirror predating this slice stays silent about its own drift until something
    (a repo checkout, or a mirror already carrying this code) runs it."""
    env_override = os.environ.get("PRDT_DISCIPLINE")
    if env_override:
        # Same dev-override posture as discipline: not a drift condition — and
        # (T-560) not a clean read either. Every one of these returns used to be
        # `[]`, which the old flat total spent as evidence of health.
        return Skipped("PRDT_DISCIPLINE is set — an explicit dev override, so no mirror is compared")
    mirror = prdt_home() / "bin" / "prdt"
    if not mirror.is_file():
        return Skipped(f"no installed copy at {mirror} (AC 5 / quiet on source-only machines)")
    mirror = mirror.resolve()  # follow-any-symlink real file, per PO's slice note
    repo = _prdt_script_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the installed script against")
    if repo.resolve() == mirror:
        return Skipped(f"{mirror} IS the repo path — mirror and source collapse onto one file (AC 5)")

    try:
        mirror_bytes, repo_bytes = mirror.read_bytes(), repo.read_bytes()
    except OSError as e:
        return Skipped(f"could not read {mirror} or {repo} to compare them ({e.__class__.__name__})")
    if mirror_bytes == repo_bytes:
        return []

    git_root = _git_root(repo.parent)
    verdict = None
    if git_root is not None:
        try:
            rel_from_root = str(repo.resolve().relative_to(git_root.resolve()))
        except ValueError:
            rel_from_root = None
        if rel_from_root:
            verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_bytes)

    sync_cmd = f"cp {repo} {mirror} && chmod +x {mirror}"
    bootstrap_note = ("this check only fires once the copy running it already carries "
                       "this code — an installed copy predating this slice can't warn "
                       "about its own drift")
    if verdict:
        return [f"discipline: prdt script mirror BEHIND repo — {mirror} runs stale code vs "
                f"{repo}; committed script changes bind nothing until synced — repair "
                f"(reuses install.sh's own sync step): `{sync_cmd}` ({bootstrap_note})"]
    return [f"discipline: prdt script mirror AHEAD OF / HAND-EDITED vs repo — {mirror} "
            f"differs from {repo} with no matching commit in the repo's history; promote it "
            f"into the repo (`cp {mirror} {repo}` then commit), or discard it instead with "
            f"the same resync the behind case uses: `{sync_cmd}` ({bootstrap_note})"]


# T-906: helper modules the installed hooks / statusline import from bin/ —
# install.sh, the GUI bootstrap and electron-builder mirror each one. Without it
# the regen worker and the statusline ticket links stop silently, so doctor
# names the file. Keep this list = every `import <module>` those scripts do from
# their sibling directory, plus prdt_cli.py — the CLI body the bin/prdt launcher
# loads (T-1170).
BIN_HELPER_MODULES = ("prdt_safe_fs.py", "prdt_lanes.py", "prdt_cli.py") + tuple(f"prdt_cmd/{p}.py" for p in CLI_PARTS)  # T-1585


def bin_helper_warnings():
    """Doctor line for each bin/ helper module that is missing from the
    installed mirror, or differs from the repo's copy (when a checkout is near)."""
    bindir = prdt_home() / "bin"
    if not (bindir / "prdt").is_file():
        return Skipped(f"no installed copy at {bindir / 'prdt'} (quiet on source-only machines)")
    warns = []
    for name in BIN_HELPER_MODULES:
        mirror = bindir / name
        if not mirror.is_file():
            what = ("every `prdt` command fails without it" if name == "prdt_cli.py" or name.startswith("prdt_cmd/") else
                    "the viewer regen worker and the statusline ticket links silently stop without it")
            warns.append(f"bin helper: {mirror} is missing — {what}; "
                         f"re-run install.sh (`prdt update`) to restore {name}")
            continue
        for base in _repo_root_candidates():
            repo = base / "scripts" / name
            if repo.is_file():
                try:
                    differs = repo.read_bytes() != mirror.read_bytes()
                except OSError:
                    break
                if differs and repo.resolve() != mirror.resolve():
                    warns.append(f"bin helper: {mirror} differs from {repo} — stale or hand-edited; "
                                 f"sync with `cp {repo} {mirror}` (or re-run install.sh)")
                break
    return warns


def meta_bridge_staleness_warnings():
    """T-731 (dogfood 2026-09-27, following T-686): `dist/bin/meta-cli.cjs` is a
    BUILD ARTIFACT of `packages/core/src` (tsc + esbuild), `dist/` is gitignored,
    and until install.sh grew a build step (this same ticket), nothing in the
    install/update path ever produced it — a fix committed to core/src bound
    nothing until someone ran `npm run build` by hand. OBSERVED BY RUNNING:
    T-686's lock fix (d9404460) was committed and "installed" (`prdt update`) on
    2026-09-26, yet the bug it fixed recurred the next day — the bridge running
    was still the 2026-09-22 build, missing that commit and two more
    (`grep -c prdt-backup.lock` on it returned 0).

    Repo-root discovery: `_repo_root_candidates(prefer_prdt_repo=True)` —
    PRDT_REPO first, self-reference only as fallback (T-734 review finding
    1). The three mirror-drift checks above keep self-reference first
    (interchangeable comparands there); this check does not, because its
    verdict must be about the bridge every consumer actually EXECUTES — the
    `prdt` CLI's own meta commands and both `prdt-session-start.sh` /
    `prdt-post-dispatch.sh` hooks resolve `dist/bin/meta-cli.cjs` from
    PRDT_REPO alone. The first candidate carrying `src/bin/meta-cli.ts` is
    the source tree this bridge is meant to be built from. No such candidate
    (an installed-only machine with no nearby checkout) is silence, same
    posture as those checks' "no repo to compare against" — this check can
    only ever fire from a machine that also has the source, since a build
    artifact needs a build INPUT to be stale against.

    T-1064: `PRDT_BRIDGE_CHECK=0` turns the check into "could not look"
    (Skipped, never a silent clean). Doctor tests set it: the bridge judged
    here is a REAL checkout's (PRDT_REPO, else self-reference), so a track
    worktree whose bridge predates freshly merged sources leaked a violation
    into every sandboxed `violations=0` assertion. Same kill-switch shape as
    `PRDT_META_BACKUP=0`; unset everywhere outside tests."""
    if os.environ.get("PRDT_BRIDGE_CHECK") == "0":
        return Skipped("PRDT_BRIDGE_CHECK=0 — bridge staleness not judged (test sandbox switch)")
    for base in _repo_root_candidates(prefer_prdt_repo=True):
        src_dir = base / "src"
        if not (src_dir / "bin" / "meta-cli.ts").is_file():
            continue
        bridge = base / "dist" / "bin" / "meta-cli.cjs"
        build_cmd = f"cd {base} && npm run build"
        if not bridge.is_file():
            return [f"discipline: meta-cli bridge MISSING — {bridge} has never been built "
                    f"from {src_dir}; the standard install (`bash {base}/scripts/install.sh`) "
                    f"builds it now (T-731), or build it directly: `{build_cmd}`"]
        try:
            bridge_mtime = bridge.stat().st_mtime
        except OSError as e:
            return Skipped(f"could not stat {bridge} ({e.__class__.__name__})")
        newest_mtime, newest_path = None, None
        # T-734 (review finding 3, doctor half): package.json (esbuild flags)
        # and tsconfig.json rebind the build's OWN inputs without ever
        # touching a file under src/ — a commit touching only one of them
        # used to leave this check silent forever. Checked the same way
        # install.sh's own `bridge_stale()` does (same ticket, install half:
        # direct mtime compare, no subtree walk — there's exactly one of
        # each).
        for extra in (base / "package.json", base / "tsconfig.json"):
            if not extra.is_file():
                continue
            try:
                m = extra.stat().st_mtime
            except OSError:
                continue
            if newest_mtime is None or m > newest_mtime:
                newest_mtime, newest_path = m, extra
        for p in src_dir.rglob("*"):
            if not p.is_file():
                continue
            # T-734 (review finding 3, doctor half): the filesystem's / an
            # editor's own bookkeeping under src/ (.DS_Store, `foo.ts.swp`,
            # `foo.ts~`, …) is not a build input — same junk filter the
            # discipline/hooks drift trees use (`_is_junk_rel`), so a
            # Finder-dropped .DS_Store never reads as "newest source" and
            # never trips a false STALE.
            rel = p.relative_to(src_dir).as_posix()
            if _is_junk_rel(rel):
                continue
            try:
                m = p.stat().st_mtime
            except OSError:
                continue
            if newest_mtime is None or m > newest_mtime:
                newest_mtime, newest_path = m, p
        if newest_mtime is not None and newest_mtime > bridge_mtime:
            return [f"discipline: meta-cli bridge STALE — {bridge} predates {newest_path} "
                    f"(src changed after the last build); the standard install "
                    f"(`bash {base}/scripts/install.sh`) rebuilds it (T-731), or rebuild "
                    f"directly: `{build_cmd}`"]
        return []
    return Skipped("no source tree nearby carrying src/bin/meta-cli.ts to compare the bridge against")


def _hooks_repo_path():
    """The repo-checkout path for packages/core/scripts/hooks/ — the first
    candidate from `_repo_root_candidates()` (self-reference, then
    `PRDT_REPO`) whose `scripts/hooks/` exists, same priority
    `_prdt_script_repo_path()` uses and for the same reason: self-reference
    alone collapses to `~/.prdt` (no `scripts/` at all) on an installed
    machine, so `PRDT_REPO` is what lets that copy find a real repo checkout
    to compare its mirrored hooks against (T-576), from any cwd. Only
    meaningful as a drift comparand when it names a real directory that
    differs from the mirror — see `hook_mirror_drift_warnings`."""
    for base in _repo_root_candidates():
        p = base / "scripts" / "hooks"
        if p.is_dir():
            return p
    return None


HOOK_ROSTER_FILENAME_RE = re.compile(r"^prdt-[A-Za-z0-9_.-]+\.sh$")


def _hook_roster_files(base):
    """Restrict `_tree_files(base)` to names shaped like real hook scripts
    (T-532 QA G2, same naming convention `hook_registration_warnings` already
    filters on with `hooks_dir.glob("prdt-*.sh")`): a stray file sitting in
    either tree is neither a committed hook nor a hand-edited one, and
    reporting it as either produces a warning nothing can clear: `install.sh`
    only ever copies the manifest's own basenames (its §1 loop reads
    `scripts/hook-manifest.json`'s `basenames`, never "whatever's in the
    directory"), so "re-run install.sh" as advice is simply false for a name
    that was never a hook to begin with. Measured real: `~/.prdt/hooks` on
    this machine already carries a Finder-recreated `.DS_Store`.

    The filesystem-junk half of that (`.DS_Store`, `.foo.sh.swp`, `foo.sh~`,
    `#foo.sh#`) is NOT re-stated here — it moved into `_tree_files` in T-565 C4
    so the discipline drift check gets it too, which it did not, for exactly as
    long as this filter was a local one. What stays here is the question only
    this check asks: is this file a HOOK.

    A hook the repo has since dropped still passes this filter on the mirror
    side (it is still shaped like a hook, just an orphaned one) — it needs to
    keep surfacing as a stale leftover, not disappear from the roster the
    moment the repo stops shipping it."""
    return {rel: p for rel, p in _tree_files(base).items()
            if HOOK_ROSTER_FILENAME_RE.fullmatch(rel)}


def hook_mirror_drift_warnings():
    """T-532 (PO-measured 2026-08-31): `discipline_mirror_drift_warnings` and
    `prdt_script_drift_warnings` (T-507) cover the discipline tree and the CLI
    script itself — `~/.prdt/hooks/` was the surface neither named. It matters
    more than either: `~/.claude/settings.json` registers commands under the
    MIRROR path, never the repo path (install.sh §4), so a hook fix committed
    to the repo binds nothing until this mirror resyncs. Measured same-day:
    right after two hook fixes landed on `dev`, both mirrored hooks differed
    from the repo, `prdt doctor` produced 27 warnings and none named this, and
    in the same session the defect one of those fixes had just repaired fired
    again — the harness was still running the stale mirror copy.

    Same structure, reused rather than reinvented: a roster-as-a-SET compare
    (acceptance note ① — a hook added to the repo but never mirrored, and a
    stale hook left in the mirror after the repo dropped it, are both real
    states a file-by-file diff alone cannot see, because it only ever walks
    names both sides already share), then `_mirror_matches_past_commit` for
    the behind-vs-ahead call on names both sides DO share, exactly like the
    two T-507 checks. `install.sh` is the one existing sync path, reused
    verbatim rather than a second one invented here (acceptance: no new
    subcommand). Unlike the two T-507 checks, the roster is NOT a raw
    `_tree_files` walk of both directories — see `_hook_roster_files` (T-532
    QA G2): a stray file sitting in either tree (`.DS_Store`, an editor swap
    file) is not a hook, was never committed as one, and a warning about it
    can never be cleared by the repair it names.

    Early-outs, deliberately NOT the same set as the two T-507 checks:
    no mirror (`~/.prdt/hooks/` missing — nothing installed on this
    machine); no repo (no source tree nearby); mirror-equals-repo path
    collapse (running the repo's own hooks directly, e.g. a dev box with no
    separate install — PRDT_HOME pointed straight at the checkout, so
    `prdt_home() / "hooks"` IS `_hooks_repo_path()`, byte-for-byte, and any
    diff loop here would just be a directory compared against itself).
    Deliberately does NOT inherit the `PRDT_DISCIPLINE`-set early-out the two
    T-507 checks use (T-532 QA G4): that variable only redirects
    `discipline_root()`'s OWN fallback choice — it changes nothing about
    where `~/.claude/settings.json` points its hook commands, which
    `install.sh` §4 hardcodes to `$PRDT_HOME/hooks/<basename>` unconditionally,
    at install time, regardless of any env var set later. So a developer
    setting `PRDT_DISCIPLINE` to work against a repo checkout does not stop
    the harness from executing a stale MIRRORED hook — inheriting that
    early-out here would silence exactly the drift this check exists to
    catch. The one legitimate "I'm intentionally not using a separate
    mirror" posture for hooks is already covered correctly by the
    path-collapse early-out above: point `PRDT_HOME` at the repo checkout
    itself and the two paths resolve identically.

    Content, never mtime — same reason as both T-507 checks: `cp` rewrites
    mtime on every sync, so it cannot distinguish "just synced" from "always
    identical".

    The AHEAD/HAND-EDITED verdict is bounded, and says so (T-532 QA G3):
    `_mirror_matches_past_commit` only ever searches a file's most recent 25
    commits, locally, under its CURRENT path. A match just outside that
    window, a shallow clone that never fetched the older commits, or a body
    that predates a `git mv` of the hooks directory would all search
    inconclusive or negative here — this is NOT proof no commit in the
    repo's history anywhere has the content, so the message says exactly
    that, and does not hand out "promote it into the repo" as a confident
    default action — a wrong promote on a false verdict would inject stale
    content backwards.

    QA delta-pass fix (T-532): the AHEAD warning used to name one repair
    ("re-run `install.sh`") for both shapes it lumps together, but that
    converges for only one of them. A name still present in the repo with
    hand-edited content DOES clear on re-install — install.sh §1's copy loop
    unconditionally overwrites every manifest basename, discarding the
    hand-edit. A name with NO counterpart in the repo at all (a hook the
    repo has since dropped, or a stray hand-add — `mirror_only` below) does
    NOT: that same loop only ever WRITES the manifest's own basenames, it
    never removes a mirror file the manifest doesn't list, so re-running
    install.sh leaves an orphan standing and this warning reprints forever.
    QA proved this live in a fully sandboxed install. The repair for that
    shape now names a direct `rm` of the orphaned mirror path(s) instead,
    composed onto (not replacing) the install.sh step when both shapes
    co-occur — still one copy-pasteable line.

    Does NOT cover (named per acceptance note ③, not left to be discovered
    later):
      - a hook named in `~/.claude/settings.json` but present in NEITHER the
        repo nor the mirror. `hook_registration_warnings` already reports a
        registered name absent from the mirror as a stale entry; a name that
        reached settings.json without ever being shipped anywhere is a
        settings.json authoring error, not mirror-vs-repo drift, and this
        check has no opinion on it.
      - a mirror hook that is byte-identical to the repo but has lost its
        executable bit. `install.sh` always `chmod +x`'s what it copies, so
        this can only come from a hand-edit of the mirror's permissions
        after install — this check reads bytes, not mode, and stays silent
        on it.
      - a machine where something other than `~/.claude/settings.json`
        governs which hook commands actually run — this check (like
        `hook_registration_warnings`) only ever reads the file
        `claude_settings_path()` names (`~/.claude/settings.json`, or
        `$CLAUDE_DIR/settings.json` when that's set); it has no visibility
        into any other place a harness might source its hook roster from."""
    mirror = prdt_home() / "hooks"
    if not mirror.is_dir():
        # No install on this machine. Since T-560 these three are Skipped, not
        # `[]`: each is a reason the check could not look, and the verdict line
        # that the v1.8 bar is read off must not spend them as a clean 0.
        return Skipped(f"no install mirror at {mirror} — no mirrored hooks to compare")
    repo = _hooks_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the mirrored hooks against")
    if repo.resolve() == mirror.resolve():
        return Skipped(f"{mirror} IS the repo hooks directory — mirror and source collapse "
                       "onto one path (the repo's hooks are being run directly)")

    mirror_files = _hook_roster_files(mirror)
    repo_files = _hook_roster_files(repo)
    only_repo = sorted(set(repo_files) - set(mirror_files))
    only_mirror = sorted(set(mirror_files) - set(repo_files))
    differing = []
    for rel in sorted(set(repo_files) & set(mirror_files)):
        try:
            if mirror_files[rel].read_bytes() != repo_files[rel].read_bytes():
                differing.append(rel)
        except OSError:
            continue
    if not only_repo and not only_mirror and not differing:
        return []

    git_root = _git_root(repo)
    # `ahead` splits into two shapes that do NOT share a repair (T-532 QA delta
    # pass): `mirror_only` (== `only_mirror` above) has no counterpart in the
    # repo at all — a hook the repo has since dropped, or a stray hand-add —
    # while `hand_edited` names still exist in the repo, just with content no
    # commit in its history matches. Only the second shape converges by
    # re-running `install.sh`: its §1 copy loop unconditionally overwrites
    # every manifest basename, discarding the hand-edit. The first shape does
    # NOT — that loop only ever WRITES the manifest's own basenames, it never
    # removes a mirror file the manifest doesn't name, so a name with no
    # repo counterpart survives `install.sh` forever and this warning would
    # reprint on every subsequent `doctor` run with a repair that can never
    # clear it (see `mirror_only` in the warns block below).
    mirror_only = list(only_mirror)
    behind, hand_edited = list(only_repo), []
    for rel in differing:
        verdict = None
        if git_root is not None:
            try:
                rel_from_root = str((repo / rel).resolve().relative_to(git_root.resolve()))
            except ValueError:
                rel_from_root = None
            if rel_from_root:
                verdict = _mirror_matches_past_commit(git_root, rel_from_root, mirror_files[rel].read_bytes())
        (behind if verdict else hand_edited).append(rel)
    behind.sort()
    hand_edited.sort()
    mirror_only.sort()
    ahead = sorted(mirror_only + hand_edited)

    warns = []
    if behind:
        warns.append(
            "hooks: mirror BEHIND repo — " + ", ".join(behind[:8]) +
            (f" (+{len(behind) - 8} more)" if len(behind) > 8 else "") +
            f" — {claude_settings_path()} registers commands under {mirror}, never under "
            f"{repo}, so these committed changes bind nothing until synced — repair "
            f"(reuses install.sh's own sync step): re-run `install.sh`")
    if ahead:
        # See the comment above `mirror_only` for why these two shapes need
        # different repairs: `install.sh` alone clears a hand-edit (its copy
        # loop overwrites every manifest basename) but can never clear an
        # orphan (that loop only ever writes basenames, never removes one
        # the manifest doesn't list) — so an orphan's repair names a direct
        # `rm` of the mirror path(s), composed onto the `install.sh` step
        # (not replacing it) whenever both shapes are present, still one
        # copy-pasteable line.
        if mirror_only:
            rm_targets = " ".join(str(mirror / rel) for rel in mirror_only)
            repair_cmd = f"rm {rm_targets} && install.sh" if hand_edited else f"rm {rm_targets}"
        else:
            repair_cmd = "install.sh"
        warns.append(
            "hooks: mirror AHEAD OF / HAND-EDITED vs repo (or a match outside the window "
            "searched) — " + ", ".join(ahead[:8]) +
            (f" (+{len(ahead) - 8} more)" if len(ahead) > 8 else "") +
            f" — {mirror} has content not found among the most recent 25 commits examined "
            f"for each name (bounded, local-only search — no fetch, no rename-following); "
            f"that is NOT proof no commit anywhere in the repo's history has this content — a "
            f"match just outside that window, a shallow clone, or a body from before a rename "
            f"of the hooks directory would all look identical to a genuine hand-edit. Do not "
            f"promote {mirror}'s copy into the repo on this verdict alone — confirm by hand "
            f"first (e.g. a deeper `git log` on the real repo, or checking for a shallow "
            f"clone), since a mistaken promote can reintroduce stale content backwards. " +
            (f"{len(mirror_only)} of these — {', '.join(mirror_only[:8])}"
             f"{f' (+{len(mirror_only) - 8} more)' if len(mirror_only) > 8 else ''} — have no "
             f"counterpart in the repo at all, so `install.sh` alone can never clear them (its "
             f"copy loop only ever writes the manifest's own basenames, never removing one the "
             f"manifest doesn't list) — this reprints forever if that is the only repair tried. "
             if mirror_only else "") +
            f"If unsure, the safer default is to discard the mirror copy instead: `{repair_cmd}`")
    return warns


# ── agent stubs — the fourth surface (T-578) ─────────────────────────────────
# `agents/prdt-*.md` is a fourth discipline surface: Claude Code reads the
# INSTALLED copy at `~/.claude/agents/` as each persona's base prompt, and
# `install.sh` §3 (`cp "$ROOT"/agents/prdt-*.md "$CLAUDE_DIR/agents/"`) is its
# one sync path — with no content verification. T-578 measured what an
# unchecked surface accumulates: 14,346 B across four files, ~9.6 KB of it the
# same bootstrap paragraph four times, and one load-bearing rule (T-491) that
# lived ONLY there. The consolidation cut the four to stubs (1,404–1,515 B);
# these three checks are what keeps them stubs. Same three questions the rest
# of the discipline tree already gets — a budget, mirror↔repo drift, and a
# duplicate sweep — and where possible the same machinery, not a fourth copy of
# it: `_tree_files` (junk filter), `_mirror_matches_past_commit` (behind vs
# ahead), `normalize_rule_line` / `is_rule_line` (the override duplicate key).
#
# Two copy sets, named once here so the three checks agree on them:
#   - BOUND: `claude_agents_dir()` — what the harness reads. The budget and
#     the duplicate sweep run over this set (the same choice
#     `discipline_line_caps(droot)` makes for the discipline tree: measure what
#     binds), falling back to the repo copies on a source-only machine that
#     has never run install.sh.
#   - REPO: `<checkout>/packages/core/agents/` via `_repo_root_candidates()` —
#     the drift comparand, exactly as the hooks and discipline checks find theirs.
# T-578 QA F3: this IS install.sh §3's glob (`cp "$ROOT"/agents/prdt-*.md`),
# transcribed rather than narrowed — the earlier `prdt-[a-z][a-z0-9-]*\.md`
# silently dropped every name install.sh copies but this file did not like
# (`prdt-my_agent.md`, `prdt-QA2.md`), which is the check walking a different
# file set from the one that binds. `[^/\\]*` and not `.*` because a shell glob
# does not descend: `_tree_files` is recursive, so `prdt-a/b.md` must not count.
AGENT_STUB_RE = re.compile(r"prdt-[^/\\]*\.md")


def claude_agents_dir():
    """Where the harness reads user-level agent definitions — sibling of the
    settings.json `claude_settings_path()` already resolves, so `CLAUDE_DIR`
    redirects both together (install.sh §3 writes under the same variable)."""
    return claude_settings_path().parent / "agents"


def _agent_stub_files(base):
    """`_tree_files(base)` restricted to the names install.sh §3 copies —
    `AGENT_STUB_RE` is that glob, see the note there. `~/.claude/agents/` is a
    shared directory: other tools' agents (`pdt-*`, `pdtl-*`, a user's own)
    live there legitimately and are none of this check's business.

    `include_unreadable=True` (T-578 QA N1): here the NAME is the finding —
    install.sh §3's `cp` copies whatever matches the glob and the harness tries
    to load whatever is installed under it, so an entry that cannot be read is
    a broken base prompt, not an absent one. It reaches the three checks and
    each reports it; dropping it here is the silence N1 measured."""
    if base is None or not base.is_dir():
        return {}
    return {rel: p for rel, p in _tree_files(base, include_unreadable=True).items()
            if AGENT_STUB_RE.fullmatch(rel)}


def _agents_repo_path():
    """Repo-checkout `agents/` dir, first `_repo_root_candidates()` hit that has
    one — mirrors `_hooks_repo_path()`; None on a machine with no source tree."""
    for base in _repo_root_candidates():
        p = base / "agents"
        if p.is_dir():
            return p
    return None


def _bound_agent_stubs():
    """(label, {rel: path}) for the copy set the budget and duplicate sweep
    read: the installed dir when it holds any stub, else the repo copies."""
    installed = _agent_stub_files(claude_agents_dir())
    if installed:
        return "installed", installed
    return "repo", _agent_stub_files(_agents_repo_path())


def agent_stub_budget_warnings():
    """Byte budget per stub — an EDITORIAL guide (Advisory, violations=0),
    the same severity class as `discipline line caps`: unlike the hook parts
    there is no delivery gate on an agent file, so growth past the budget is
    the stub starting to re-accumulate procedure, not a broken delivery.
    `CAPS["agent_stub_bytes"]` — basis at the constant."""
    label, stubs = _bound_agent_stubs()
    if not stubs:
        return Skipped("no agent stubs found — neither an installed copy under "
                       f"{claude_agents_dir()} nor a repo checkout with agents/")
    lines = []
    for rel in sorted(stubs):
        try:
            size = stubs[rel].stat().st_size
        except OSError as e:
            # T-578 QA F2: an unreadable stub is never spent as a silent pass.
            # QA N2 found this branch unreachable as first written — `stat()`
            # follows the path, and a chmod-000 file stats fine (only the READ
            # fails, which is why drift and the sweep fired on that fixture and
            # this one did not). Its trigger is a stub whose path does not
            # RESOLVE: a dangling symlink or a symlink loop, which N1's
            # discovery fix is what lets reach this loop at all.
            lines.append(f"agent stub: {label} {rel} could not be measured — {e.__class__.__name__} on "
                         f"{stubs[rel]}; the budget did not look at this file, so its silence here is "
                         f"not a clean 0")
            continue
        if size > CAPS["agent_stub_bytes"]:
            lines.append(f"agent stub: {label} {rel} is {size:,} B (budget {CAPS['agent_stub_bytes']:,} B) — "
                         f"a stub carries no procedure of its own (the self-load lives in "
                         f"prdt-session-start.sh, the rules in the discipline tree); move what grew "
                         f"back to the surface that owns it")
    return Advisory(lines)


def agent_stub_drift_warnings():
    """Installed (`~/.claude/agents/`) vs repo `agents/` — a discipline↔execution
    mismatch (VIOLATION) exactly like `hook mirror drift`: the harness reads
    the installed copy, so a committed stub change binds nothing until
    install.sh §3 reruns, and a hand-edit of the installed copy binds a text no
    commit has. Roster-as-a-set (a stub added to the repo but never installed,
    an orphan left installed after the repo dropped it) plus per-name bytes;
    behind vs ahead via `_mirror_matches_past_commit`, bounded and local, so
    AHEAD is never a confident promote instruction."""
    installed_dir = claude_agents_dir()
    if not installed_dir.is_dir():
        return Skipped(f"no installed agents dir at {installed_dir} — nothing bound to compare")
    repo = _agents_repo_path()
    if repo is None:
        return Skipped("no source tree nearby to compare the installed agent stubs against")
    if repo.resolve() == installed_dir.resolve():
        return Skipped(f"{installed_dir} IS the repo agents directory — one path, nothing to drift")
    installed, repo_files = _agent_stub_files(installed_dir), _agent_stub_files(repo)
    if not installed and not repo_files:
        return Skipped(f"no prdt-*.md stubs in either {installed_dir} or {repo}")
    only_repo = sorted(set(repo_files) - set(installed))
    only_installed = sorted(set(installed) - set(repo_files))
    differing, unreadable, unreadable_repo, inst_bytes = [], [], [], {}
    for rel in sorted(set(repo_files) & set(installed)):
        # T-578 QA F2: an unreadable side used to `continue`, which reads as
        # "identical" — the one verdict the check has NO evidence for. A stub it
        # cannot read is a stub the harness cannot read either. The two reads are
        # separate so the warning names the side that actually failed: once N1's
        # discovery fix lets a broken entry through, either copy can be the
        # broken one, and sending the reader to the wrong file is its own defect.
        try:
            inst_bytes[rel] = installed[rel].read_bytes()
        except OSError as e:
            unreadable.append(f"{rel} ({e.__class__.__name__})")
            continue
        try:
            same = inst_bytes[rel] == repo_files[rel].read_bytes()
        except OSError as e:
            unreadable_repo.append(f"{rel} ({e.__class__.__name__})")
            continue
        if not same:
            differing.append(rel)
    if not only_repo and not only_installed and not differing and not unreadable and not unreadable_repo:
        return []
    git_root = _git_root(repo)
    behind, hand_edited = list(only_repo), []
    for rel in differing:
        verdict = None
        if git_root is not None:
            try:
                rel_from_root = str((repo / rel).resolve().relative_to(git_root.resolve()))
            except ValueError:
                rel_from_root = None
            if rel_from_root:
                verdict = _mirror_matches_past_commit(git_root, rel_from_root, inst_bytes[rel])
        (behind if verdict else hand_edited).append(rel)
    behind.sort()
    ahead = sorted(only_installed + hand_edited)
    sync_cmd = f"cp {repo}/prdt-*.md {installed_dir}/"
    warns = []
    if unreadable:
        warns.append(
            "agent stub: could not read the installed copy of " + ", ".join(unreadable[:8]) +
            (f" (+{len(unreadable) - 8} more)" if len(unreadable) > 8 else "") +
            f" under {installed_dir} — the drift comparison did not run for "
            f"{'these' if len(unreadable) > 1 else 'this one'}, so this check is NOT a clean 0 "
            f"over the whole roster; the harness reads these same files as persona base prompts, "
            f"so what doctor cannot read binds nothing either — fix the permissions (or the "
            f"dangling link) and rerun")
    if unreadable_repo:
        warns.append(
            "agent stub: could not read the repo copy of " + ", ".join(unreadable_repo[:8]) +
            (f" (+{len(unreadable_repo) - 8} more)" if len(unreadable_repo) > 8 else "") +
            f" under {repo} — the drift comparison did not run for "
            f"{'these' if len(unreadable_repo) > 1 else 'this one'}, so this check is NOT a clean 0 "
            f"over the whole roster; the repo copy is the one install.sh §3 would copy OVER the "
            f"installed base prompt, so a broken one is a broken sync — fix it (a dangling link, or "
            f"the permissions) and rerun")
    if behind:
        warns.append(
            "agent stub: installed BEHIND repo — " + ", ".join(behind[:8]) +
            (f" (+{len(behind) - 8} more)" if len(behind) > 8 else "") +
            f" — the harness reads {installed_dir}, never {repo}, so these committed changes bind "
            f"no persona until synced — repair (install.sh §3's own copy step): `{sync_cmd}`")
    if ahead:
        if only_installed:
            rm_targets = " ".join(str(installed_dir / rel) for rel in only_installed)
            repair_cmd = f"rm {rm_targets} && {sync_cmd}" if hand_edited else f"rm {rm_targets}"
        else:
            repair_cmd = sync_cmd
        warns.append(
            "agent stub: installed AHEAD OF / HAND-EDITED vs repo (or a match outside the window "
            "searched) — " + ", ".join(ahead[:8]) +
            (f" (+{len(ahead) - 8} more)" if len(ahead) > 8 else "") +
            f" — {installed_dir} has content not found among the most recent 25 commits examined per "
            f"name (bounded, local-only) — not proof no commit has it; confirm by hand before "
            f"promoting anything into the repo. " +
            (f"{len(only_installed)} of these — {', '.join(only_installed[:8])} — have no counterpart "
             f"in the repo at all, and install.sh only ever copies, never removes, so they reprint "
             f"until removed by hand. " if only_installed else "") +
            f"If unsure, the safer default is to discard the installed copy: `{repair_cmd}`")
    return warns


_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")

# ── what counts as a RULE at sentence grain (T-578 QA F1) ────────────────────
# `is_rule_line`'s 8-char floor was tuned for whole override LINES, where a
# collision between two 8-char lines really is two layers writing one rule. At
# sentence grain over the bound discipline tree it is far too low. Measured on
# this tree (2026-09-11, `_tree_files(droot)` + doctrine.md): 20,533 distinct
# sentence keys, 3,712 of them under 30 characters — and that band is not rules.
# Sampling it returns design-reference token cells (`on-dark-soft: "#a8a29e"`,
# `body-muted: "#cccccc"`, `fontfamily: ui-sans-serif`), table fragments
# (`| level | treatment | use |`), and sentence fragments (`beliefs, not
# rules`). Every one of those is a standing VIOLATION the moment a
# stub happens to contain the same few characters — which is exactly what QA
# reproduced: a stub gaining doctrine.md's own preamble sentence, `Beliefs, not
# rules. Rules live in \`discipline/contracts.md\`.`, scored TWO violations.
#
# The gate is two mechanical tests against ONE floor:
#   1. the normalized key reaches AGENT_STUB_RULE_MIN_CHARS; and
#   2. so does the key with its cited PATHS removed. A sentence that is mostly
#      a citation — `Rules live in \`discipline/contracts.md\`.`, residue
#      `rules live in`, 13 — says where a rule lives instead of stating one,
#      and pointing there is a stub's whole job. PATHS only, never every code
#      span: `Long-term memory is \`memory_notes[]\` ONLY.` names an identifier
#      and is still a rule (residue 39, comfortably over).
# CJK counts double: a Hangul syllable block or CJK ideograph carries roughly
# what two Latin characters do, so a raw count would put a ~2x stricter floor
# on a Korean sentence than on its English twin.
#
# FALSE-POSITIVE / FALSE-NEGATIVE TOLERANCE, chosen deliberately: a genuine
# rule terse enough to normalize under the floor is NOT reported. That miss is
# POPULATED, not hypothetical (T-578 QA N-round, measured): across the
# rule-bearing docs 107 distinct keys fall under the floor and about 30 of them
# read as genuine rules. Five, pasted into a stub verbatim, ran silent —
# `Never push / PR / merge.` (developer habit), `You never edit code.` and
# `Never fake output.` (designer habit), `- You own git.` (po habit), all four
# short of test 1; and contracts §Language's "`wiki` (`docs/wiki/**` ·
# `~/.prdt/wiki/**`) stays mixed.", which clears test 1 at weight 45 and is
# stopped by test 2 at residue 18 — test 2 working as designed on a sentence
# that is mostly citation, and the duplicate it lets through is that rule's
# priced cost, not a bug in the floor.
#
# It is still the side the error belongs on, but NOT for the reason first
# written here: "this check blocks the pre-push gate" is FALSE on this repo
# (measured — `cmd_doctor` prints "(non-blocking)" and exits 0 on a tree with
# violations=1, and neither `.githooks/pre-push` nor the managed
# `PREPUSH_SCRIPT` above consumes doctor; both only block a direct push to
# `main`). What consumes `violations=` is human and agent discipline — the
# Retro's doctor step (`po/playbooks/retro.md`) and the Definition of Done. So
# a false positive costs no push; it costs a line NOBODY CAN CLEAR by doing
# what it says — the sentence was never a rule, so there is nothing to move
# back — reprinting in every run until the reader learns to discount the
# verdict line, and that discount falls on this instrument's other findings
# too. A miss costs one round of undetected drift on a surface two other
# checks still watch. Both numbers below are measured, not tuned; move either
# one only against a fresh distribution.
AGENT_STUB_RULE_MIN_CHARS = 30
# A cited path: anything carrying a separator, or a bare filename with a
# tree-ish extension. Run against the NORMALIZED key, where the backticks are
# already gone.
_CITED_PATH_RE = re.compile(r"\S*[/\\]\S*|\S+\.(?:md|sh|json|jsonl|ts|js|py|toml|ya?ml|txt)\b")
_CJK_RE = re.compile(r"[぀-ヿ㐀-䶿一-鿿가-힯]")


def _rule_weight(key):
    """Length of a normalized key, CJK/Hangul counted double — see above."""
    return len(key) + len(_CJK_RE.findall(key))


def _is_stub_rule_sentence(raw, key):
    """The stub duplicate sweep's grain gate — `is_rule_line` plus the two
    floors documented at `AGENT_STUB_RULE_MIN_CHARS`."""
    if not is_rule_line(raw, key):
        return False
    if _rule_weight(key) < AGENT_STUB_RULE_MIN_CHARS:
        return False
    residue = normalize_rule_line(_CITED_PATH_RE.sub(" ", key))
    return _rule_weight(residue) >= AGENT_STUB_RULE_MIN_CHARS


def _rule_sentences(text):
    """{normalized sentence: original} over rule-bearing text, one sentence at a
    time — the override sweep's line key, applied a grain finer because a stub
    paragraph is one physical line and would never equal a contracts bullet
    whole. Same normalizer; the GATE is `_is_stub_rule_sentence`, not
    `is_rule_line`, because the grain change is what broke that floor."""
    out = {}
    for line in text.splitlines():
        if not is_rule_line(line, normalize_rule_line(line)):
            continue
        for sent in _SENTENCE_SPLIT_RE.split(line):
            key = normalize_rule_line(sent)
            if _is_stub_rule_sentence(sent, key):
                out.setdefault(key, sent.strip())
    return out


def agent_stub_duplicate_warnings(droot):
    """A sentence that lives in a stub AND in the discipline tree is the T-578
    defect itself — a rule with two homes, free to drift (VIOLATION, the same
    class as the override cross-layer duplicate this reuses the key of). Swept
    against every `*.md` under the bound discipline root plus doctrine.md.
    What counts as a rule at this grain — and what that criterion deliberately
    misses — is `AGENT_STUB_RULE_MIN_CHARS`, not `is_rule_line` alone.
    Not swept: stub against stub — the four share one bootstrap text by
    design (agent name substituted), and `test/agents-stubs.test.ts` pins that
    identity; nor the session-start hook's own header prose, which is a shell
    script, not the discipline tree."""
    if not droot:
        return Skipped("no discipline root — nothing to sweep the stubs against")
    label, stubs = _bound_agent_stubs()
    if not stubs:
        return Skipped("no agent stubs found — see `agent stub size budget`")
    tree, warns = {}, []
    docs = [p for rel, p in _tree_files(droot).items() if rel.endswith(".md")]
    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.is_file():
            docs.append(cand)
            break
    for p in docs:
        rel = str(p.relative_to(droot.parent)).replace(os.sep, "/") if droot.parent in p.parents else p.name
        try:
            text = p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as e:
            # T-578 QA F2: a comparand this sweep never read is a hole in the
            # comparand, not a document with no rules in it.
            warns.append(f"agent stub: could not read discipline document {rel} ({p}) — "
                         f"{e.__class__.__name__}; the duplicate sweep ran WITHOUT it, so a stub "
                         f"sentence that lives only there goes unreported — this check is not a "
                         f"clean 0 over the tree")
            continue
        for key in _rule_sentences(text):
            tree.setdefault(key, rel)
    for rel in sorted(stubs):
        try:
            # Probe before `parse_frontmatter`, which answers `({}, "")` for an
            # unreadable path — indistinguishable from an empty stub, which is
            # how a chmod-000 base prompt swept clean (T-578 QA F2).
            stubs[rel].read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as e:
            warns.append(f"agent stub: could not read {label} {rel} ({stubs[rel]}) — "
                         f"{e.__class__.__name__}; the duplicate sweep did not look at this stub, so "
                         f"its silence here is not a clean 0 — the harness reads this same file as a "
                         f"persona's base prompt, so fix it and rerun")
            continue
        _fm, body = parse_frontmatter(stubs[rel])
        for key, sent in _rule_sentences(body).items():
            if key in tree:
                warns.append(f"agent stub: {label} {rel} and {tree[key]} carry the same sentence after "
                             f"normalization — \"{one_line(sent)[:80]}\" — a rule with two homes drifts "
                             f"(T-578); keep it in the discipline tree and drop it from the stub")
    return warns


# ── test setup rebuild shape (T-537) ──────────────────────────────────────────
# T-536 measured the defect this reports: dozens of full-installer runs spread
# across 13 test files with no shared setup anywhere — 558s of real work packed
# into a 45s parallel wall clock, nondeterministic timeouts. Every individual
# diff had looked fine; the cost only ever existed as accumulation, and
# accumulation is invisible in any single diff. That is why this lives in
# doctor (a standing instrument) and not only in the habit/review layers.
#
# Time-based checking was REJECTED, not deferred (T-537 PO 실측): doctor is a
# ~0.6s static reader, measuring a suite means running it (minutes), so there
# is no cheap home for a runtime signal here. What is countable statically is
# a SHAPE: many test bodies in one file each OPENING with a call to the same
# in-file helper whose body spawns a process — the classic "every case
# rebuilds the setup from scratch" silhouette. The opening-statement position
# is the discriminator that keeps subject-runners out (a test that spawns the
# CLI under test mid-body, after arranging state, is asserting on that run,
# not rebuilding setup).
#
# SAME setup is half the rule and needs its own discriminator (T-537 round 2):
# openers whose call VARIES across the file — `runInstall(undefined)` beside
# `runInstall({}, ['--no-statusline'])` — are not one shared fixture rebuilt N
# times, they are the subject arranged in the argument list, and no hoist can
# merge them. So a helper is counted only when every opener calls it with the
# same argument text. Argument PRESENCE was the other candidate and is wrong:
# the commonest genuine offender is `install(tmpdir())` per case, which
# presence would blind the check to entirely.
#
# Honest limits, stated in the warning itself because a warning that
# overstates itself is its own defect class:
#   - it counts a shape, it does not measure cost — a trip is "worth a look",
#     never proof of slowness, and a genuinely slow suite can pass unflagged
#     (a per-case rebuild routed through an imported helper, a mid-body
#     rebuild, or a multi-line test signature all slip past this silhouette);
#   - a file whose SUBJECT is the setup act — idempotency on re-run,
#     first-run vs update parity, cleanup — legitimately keeps per-case
#     setup, and this count cannot see that distinction. Deleting or
#     weakening an assertion to clear the line is the defect a speed signal
#     invites, so the warning forbids it in as many words;
#   - the EMIT-CLASS: a test that GENERATES test code carries `execFileSync`
#     as string data and reads identically to one that calls it. Single-line
#     literals are blanked before the reader looks (`_strip_literals`), so the
#     common generator is safe; a template that opens on one line and closes
#     on another still reads as code, and that residue is left standing rather
#     than met with a brace-counting parser inside a 0.6s static reader;
#   - a helper that mints a FRESH per-case resource the body then mutates
#     (`const sb = makeSandbox(SEED)`, `const remote = makeBareRemote()`) is
#     counted like a rebuild, because its call text is identical every time.
#     Nothing statically separates "same fixture, hoistable" from "a new one
#     per case by necessity" — the difference is MUTATION, and a static reader
#     cannot see it. Measured on this repo, this is the whole residue the
#     round-2 discriminators leave behind.
#
# THE JUDGMENT RECORD (T-556) is where that last residue goes. Three ways to
# hold a heuristic's known gap, and only the third survives: (a) keep adding
# predicates — the check then converges on THIS repo's shape until the check IS
# the standard and can no longer be shown wrong (T-537 refused a third
# predicate on exactly this ground); (b) leave the warning standing — one
# accepted-noise line teaches that every line might be noise, which is the
# state v1.8 exists to end; (c) let a person judge it ONCE and record the
# verdict, so the accusation is spent rather than permanent.
#
# (c) is not invented here: the feature seam already does it (T-547 §4/§6) —
# the machine computes the mechanical leg, a person calls the rest, and the
# call is recorded in `.prdt/config.json` so doctor stops asking. This check
# uses the same place and the same grammar, `tests.non_rebuilds` beside
# `features.non_features`, because "where do I write down what the machine
# cannot see" must have ONE answer across every heuristic doctor check.
#
# Two properties the record must keep, or it becomes worse than the warning:
#   - it is not a mute. An entry that no longer answers a live accusation is
#     reported STALE, exactly as a `features.non_features` entry is (W3). A
#     judgment that rots quietly is the defect this mechanism would introduce.
#   - it is not a path list. `reason` is required and an entry without one buys
#     no silence: the next reader has to see WHY a file was cleared without
#     re-running the adjudication. `setup` is required for the same reason at a
#     finer grain — the verdict is on one named helper, so a DIFFERENT rebuild
#     appearing in the same file later is still accused.

TEST_SETUP_SPAWN_RE = re.compile(
    r"execSync|execFileSync|spawnSync|child_process|"
    r"subprocess\.(?:run|Popen|call|check_\w+)|os\.system|exec\.Command")
TEST_SETUP_DEF_RE = re.compile(
    r"^\s*(?:(?:export\s+)?(?:async\s+)?function\s+(\w+)"
    r"|(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\("
    r"|def\s+(\w+)\s*\()", re.M)
TEST_SETUP_OPENER_RE = re.compile(
    r"^\s*(?:it|test)(?:\.\w+(?:\([^)]*\))?)*\s*\(|^\s*def test_\w+")
TEST_SETUP_LITERAL_RE = re.compile(r"'[^'\n]*'|\"[^\"\n]*\"|`[^`\n]*`")
TEST_SETUP_COMMENT_RE = re.compile(r"^\s*(?:#|//|/\*|\*)")
TEST_SETUP_SKIP_DIRS = {"node_modules", "dist", "build", "out", "vendor",
                        "venv", "target", "coverage"}
TEST_SETUP_BODY_MAX = 40    # lines of helper body the reader will look through
TEST_SETUP_REBUILD_MIN = 5  # bodies opening with the same spawn-backed helper;
                            # calibrated on this repo's own history: the T-536
                            # offenders sat at 3-5 per file. NOT a false-
                            # positive shield — measured 2026-09-02, this
                            # repo's legitimate subject-runner shapes sit at
                            # 5, 5, 5 and 9, so no threshold separates them
                            # from a real offender; the discriminators do
                            # (opener position, then same-argument). 5 is the
                            # recurrence floor only: below it, "many bodies"
                            # is not yet a shape worth a line.


def _is_test_filename(fn):
    if re.search(r"\.(?:test|spec)\.[^.]+$", fn):
        return True
    return (fn.startswith("test_") and fn.endswith(".py")) or \
        fn.endswith(("_test.py", "_test.go"))


def _strip_literals(s):
    """Single-line string literals blanked out, so emitted text is not read as
    a call (the emit-class). A literal that opens and closes on the same line
    is covered; a multi-line template is not — declared above."""
    return TEST_SETUP_LITERAL_RE.sub("", s)


def _call_args(line, name):
    """Argument text of `name(...)` as written on one line, whitespace
    collapsed. A call whose signature continues onto the next line yields the
    fragment this line holds — still enough to tell two openers apart."""
    m = re.search(r"\b" + re.escape(name) + r"\s*\(", line)
    if not m:
        return ""
    depth, out = 1, []
    for ch in line[m.end():]:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                break
        out.append(ch)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def test_setup_opener_counts(text):
    """{helper: how many test bodies OPEN with a call to it} for one test
    file's source — the whole shape reader, kept apart from the walk so it can
    be measured on a single file. A helper is in the map only if its body
    spawns a process AND every opener calls it with the same argument text."""
    lines = text.splitlines()
    defs = [(next(g for g in m.groups() if g), text[:m.start()].count("\n"))
            for m in TEST_SETUP_DEF_RE.finditer(text)]
    openers = [i for i, ln in enumerate(lines) if TEST_SETUP_OPENER_RE.match(ln)]
    spawn_helpers = set()
    for k, (name, start) in enumerate(defs):
        # Body window: next def, next test opener, or TEST_SETUP_BODY_MAX lines
        # — whichever comes first. The opener cut is the round-2 fix: with only
        # the next-def cut, a helper's window ran through every test body that
        # followed it (the commonest layout), and one spawn anywhere in that
        # stretch marked an fs-only helper spawn-backed — observed on
        # packages/gui/electron/prdt-bootstrap.test.ts, where a mkdir/write
        # helper wore an execFileSync from a test 190 lines below it.
        ends = [start + TEST_SETUP_BODY_MAX, len(lines)]
        if k + 1 < len(defs):
            ends.append(defs[k + 1][1])
        nxt = next((o for o in openers if o > start), None)
        if nxt is not None:
            ends.append(nxt)
        if TEST_SETUP_SPAWN_RE.search(_strip_literals("\n".join(lines[start:min(ends)]))):
            spawn_helpers.add(name)
    counts, argsets = {}, {}
    for i in openers:
        first = next((lines[j] for j in range(i + 1, min(i + 4, len(lines)))
                      if lines[j].strip() and not TEST_SETUP_COMMENT_RE.match(lines[j])), "")
        code = _strip_literals(first)
        for h in sorted(spawn_helpers):          # sorted: one call site, one verdict
            if re.search(r"\b" + re.escape(h) + r"\(", code):
                key, args = h, _call_args(first, h)
                break
        else:
            m = TEST_SETUP_SPAWN_RE.search(code)
            if not m:
                continue
            key, args = "<direct spawn>", _call_args(first, m.group(0))
        counts[key] = counts.get(key, 0) + 1
        argsets.setdefault(key, set()).add(args)
    # SAME setup, per the rule: a call that varies across the openers is the
    # subject arranged per case, not one fixture rebuilt — drop it entirely.
    return {h: n for h, n in counts.items() if len(argsets[h]) == 1}


TEST_SETUP_RECORD_KEY = "tests.non_rebuilds"


def _rel_test_path(s):
    """A config `file` value in the same posix, root-relative form the walk
    reports, so a hand-written `./a/b.test.ts` matches `a/b.test.ts`."""
    p = str(s).strip().replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p.strip("/")


def test_setup_judgments(root):
    """The project's recorded verdicts on this check — `.prdt/config.json`
    `tests.non_rebuilds`, the same home and the same grammar as the feature
    seam's `features.non_features` (T-547 §4): project state, one entry per
    human judgment, durable rather than a migration list.

    Returns `(judged, malformed)` — `judged` maps `(file, setup)` to its
    reason, `malformed` holds one complaint per entry that cannot be honoured.
    An entry needs all three of `file`, `setup` and `reason`, and a bad entry
    is REPORTED rather than skipped: silently ignoring a typo'd record would
    make the record look applied when nothing is suppressed."""
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    sec = cfg.get("tests") if isinstance(cfg.get("tests"), dict) else {}
    raw = sec.get("non_rebuilds")
    if raw is None:
        return {}, []
    if not isinstance(raw, list):
        return {}, [f"must be a list of {{file, setup, reason}} entries "
                    f"(found {type(raw).__name__}) — no judgment is being applied"]
    judged, malformed = {}, []
    for i, ent in enumerate(raw, 1):
        if not isinstance(ent, dict):
            malformed.append(f"entry #{i} is not an object — an entry is "
                             f"{{file, setup, reason}}")
            continue
        fields = {}
        for k in ("file", "setup", "reason"):
            v = ent.get(k)
            fields[k] = v.strip() if isinstance(v, str) else ""
        missing = [k for k in ("file", "setup", "reason") if not fields[k]]
        if missing:
            who = fields["file"] or f"#{i}"
            malformed.append(
                f"entry '{who}' is missing {' and '.join(missing)} — it "
                f"suppresses nothing. The reason is the record: a reader has to "
                f"see WHY this setup was judged legitimate without adjudicating "
                f"it again")
            continue
        judged[(_rel_test_path(fields["file"]), fields["setup"])] = fields["reason"]
    return judged, malformed


def test_setup_rebuild_warnings(root):
    """One warning line when any test file has TEST_SETUP_REBUILD_MIN or more
    test bodies opening with the SAME call — same in-file process-spawning
    helper (or direct spawn), same argument text — minus the files a person has
    already judged in `tests.non_rebuilds`, plus one line per recorded judgment
    that has gone stale. Static file reads only, ~40ms over a repo of this size
    — never runs a suite, never times anything; skip-list pruning keeps the
    walk off node_modules and friends so the doctor budget holds. See the block
    comment above for what this can and cannot see, and why the residue it
    cannot see is routed to a person instead of to another predicate."""
    per_file = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames
                       if d not in TEST_SETUP_SKIP_DIRS and not d.startswith(".")]
        for fn in filenames:
            if not _is_test_filename(fn):
                continue
            p = Path(dirpath) / fn
            try:
                text = p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            counts = test_setup_opener_counts(text)
            if counts:
                per_file[str(p.relative_to(root)).replace(os.sep, "/")] = counts

    judged, malformed = test_setup_judgments(root)
    # The verdict is per (file, setup), so a judged helper is dropped BEFORE the
    # file's worst is chosen — otherwise clearing the loudest setup in a file
    # would mute a second, unjudged rebuild hiding behind it.
    offenders = []
    for rel, counts in per_file.items():
        left = {h: n for h, n in counts.items() if (rel, h) not in judged}
        if not left:
            continue
        worst = max(left, key=lambda h: left[h])
        if left[worst] >= TEST_SETUP_REBUILD_MIN:
            offenders.append((left[worst], rel, worst))
    offenders.sort(reverse=True)
    named_setup = {rel: name for _, rel, name in offenders}

    warns = []
    if offenders:
        shown = ", ".join(f"{rel} ({name} opens {n} test bodies)"
                          for n, rel, name in offenders[:5])
        more = (f" (+{len(offenders) - 5} more files)"
                if len(offenders) > 5 else "")
        warns.append(
            "tests: test bodies rebuilding the same process-spawning setup per case — "
            + shown + more +
            " — expensive shared setup is built once per file and reused. Heuristic: "
            "this counts a shape, it does not measure cost — a listed file may be "
            "cheap, and a genuinely slow suite can pass unflagged. A file whose "
            "subject IS the setup act (idempotency, first-run vs update parity, "
            "cleanup) legitimately keeps per-case setup; deleting or weakening an "
            "assertion to clear this line is the defect, not the repair. If the "
            "per-case build is necessary rather than wasteful — a fresh resource "
            "each case then MUTATES, which no static reader can see — judge it once "
            f"and record the verdict in .prdt/config.json {TEST_SETUP_RECORD_KEY} "
            "as {file, setup, reason}; this line then goes silent for that setup, "
            "and doctor reports the entry if it later stops matching anything")

    # A judgment answers ONE accusation. When it stops answering one, say so —
    # an entry that quietly suppresses nothing is the rot `features.non_features`
    # W3 exists to catch, and it lands here for the same reason.
    for rel, name in sorted(judged):
        counts = per_file.get(rel, {})
        if counts.get(name, 0) >= TEST_SETUP_REBUILD_MIN:
            continue                       # still answering a live accusation
        if not (Path(root) / rel).is_file():
            why = "no file there any more"
        elif name in counts:
            why = (f"'{name}' opens {counts[name]} test bodies there, under the "
                   f"{TEST_SETUP_REBUILD_MIN} this check reports")
        else:
            why = f"the check no longer counts a setup called '{name}' there"
            if rel in named_setup:
                why += f" — it names '{named_setup[rel]}' instead, still unjudged"
        warns.append(f"tests: config {TEST_SETUP_RECORD_KEY} entry '{rel}' "
                     f"({name}) is stale — {why}; the recorded verdict answers "
                     f"nothing, drop it")
    for why in malformed:
        warns.append(f"tests: config {TEST_SETUP_RECORD_KEY} {why}")
    return warns


# ── Artifacts — version buckets + ONE derived root manifest (T-512, T-661) ────
# Layout: docs/artifacts/<version>/[archive/]<slug>.<ext>; the registry is the
# ONE root docs/artifacts/manifest.json, each entry carrying its `bucket` (user
# decision 2026-09-18, verbatim "루트에하나" — T-661). The manifest is a derived
# index, so `prdt artifacts sync` rebuilds it from disk and keeps whatever a
# person set that disk cannot say (ticket, kind, status, lang — and any key the
# CLI does not derive, e.g. `note`); doctor reports what the rule cannot place.
#
# A bucket is any directory whose name is a version id — the ONE definition
# T-657 landed (`VERSION_ID_RE` / `_version_id_canon`: 1–3 components, a missing
# component reads as zero, a name on disk never rewritten). Before T-661 this
# section kept its own `ARTIFACT_BUCKET_RE = ^v\d+\.\d+(?:\.\d+)?$`, which
# reported `docs/artifacts/v1/` as "not a version bucket" (measured 2026-09-22).
#
# Pre-T-661 shape — `docs/artifacts/<version>/manifest.json`, one per bucket —
# is REPORTED by `check`/`doctor` and moved by `prdt artifacts migrate`, which a
# project runs once: every entry of every per-bucket manifest lands in the root
# file verbatim plus `bucket` = its directory name, then the per-bucket files
# are removed. `sync` refuses to run while a per-bucket manifest exists, because
# re-deriving from disk without reading it would drop hand-set values.
ARTIFACT_MANIFEST_NAME = "manifest.json"
ARTIFACT_MANIFEST_SCHEMA_V = 2
ARTIFACT_TICKET_PREFIX_RE = re.compile(r"^(T-(?:[A-Z][A-Z0-9]*-)?\d+)-")
ARTIFACT_TICKET_ANY_RE = re.compile(r"\bT-(?:[A-Z][A-Z0-9]*-)?\d+\b")
ARTIFACT_KIND_SUFFIX = (("-mockup", "mockup"), ("-showcase", "mockup"),
                        ("-wireframe", "wireframe"), ("-design-system", "design-system"),
                        ("-spec", "spec"), ("-runsheet", "doc"))
ARTIFACT_EXTS = (".md", ".mmd", ".mermaid", ".html", ".json", ".excalidraw.json")
# Keys `sync` derives itself; every OTHER key on a prior entry is carried
# forward untouched — the preservation rule (contracts/fixed-paths.md) names
# "the values a person filled", not a closed list.
ARTIFACT_DERIVED_KEYS = ("bucket", "path", "ticket", "kind", "status", "lang", "added_at")


def artifacts_root(root, product=None):
    """`docs/<product>/artifacts/` — T-1218: no product = the first product, never
    po-state's current one (`line_product`); legacy layout → `docs/artifacts/`."""
    return docs_path(root, "artifacts", line_product(root, product))


def artifact_manifest_path(root, product=None):
    return artifacts_root(root, product) / ARTIFACT_MANIFEST_NAME


def artifact_products(root):
    """Every product that owns an artifacts folder + manifest, first product first;
    [None] in the legacy layout (the one `docs/artifacts/`)."""
    return project_products(root) or [None]


def _art_msg(root, product, text):
    """T-1218: a message's As-Is `docs/artifacts/` → this product's real folder, so
    `docs_msg` (which maps to the CURRENT product) leaves it alone. Legacy → unchanged."""
    base = artifacts_root(root, product)
    try:
        real = base.relative_to(Path(root)).as_posix()
    except ValueError:
        return text
    return text if real == "docs/artifacts" else text.replace("docs/artifacts/", real + "/")


def is_artifact_bucket_name(name):
    """The version-id definition of T-657, and no other (T-661)."""
    return _version_id_canon(name) is not None


def artifact_buckets(root, product=None):
    """Home buckets `docs/artifacts/<version>/` in version order, then each
    added line's `docs/artifacts/<line>/<version>/` (T-951 = A)."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    out = sorted((d for d in base.iterdir() if d.is_dir() and is_artifact_bucket_name(d.name)),
                 key=lambda d: (_version_id_canon(d.name), d.name))
    for ln in project_line_names(root):
        ld = base / ln
        if ld.is_dir():
            out += sorted((d for d in ld.iterdir() if d.is_dir() and is_artifact_bucket_name(d.name)),
                          key=lambda d: (_version_id_canon(d.name), d.name))
    return out


def bucket_id(bucket):
    """A bucket's manifest id: `<version>`, or `<line>/<version>` for an added line."""
    # T-1082: the real artifacts root (docs/artifacts), not any dir named
    # `artifacts` — a line called `artifacts` keeps its `artifacts/` prefix.
    # T-1104: product layout — `docs/<p>/artifacts/<v>`, one manifest per product.
    home = bucket.parent.name == "artifacts" and (
        bucket.parent.parent.name == "docs"
        or (bucket.parent.parent.parent.name == "docs"
            and (bucket.parent.parent.parent / DOCS_SHARED).is_dir()))
    return bucket.name if home else f"{bucket.parent.name}/{bucket.name}"


def legacy_bucket_manifests(root, product=None):
    """Every `<dir>/manifest.json` directly under docs/artifacts/ — the pre-T-661
    per-bucket shape, in a version bucket or not. Sorted by directory name."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    return sorted((d / ARTIFACT_MANIFEST_NAME for d in base.iterdir()
                   if d.is_dir() and (d / ARTIFACT_MANIFEST_NAME).is_file()),
                  key=lambda p: p.parent.name)


def artifact_files(bucket):
    """Manifest-relative paths of the files one bucket holds: files directly in the
    bucket root, then every file anywhere under archive/ — recursive, since an
    archived doc may itself be organized into subdirectories (F1: a file at
    archive/<subdir>/… was previously invisible to every check class). A
    manifest.json at ANY depth is never an artifact (contracts §Fixed paths:
    "any manifest.json inside a bucket") — the top-level loop already excluded
    it; the archive/ walk did not, so `archive/manifest.json` was silently
    registered as an artifact instead of being reported (T-672 ⓒ)."""
    out = []
    for p in sorted(bucket.iterdir(), key=lambda x: x.name):
        if p.is_file() and not p.name.startswith(".") and p.name != ARTIFACT_MANIFEST_NAME:
            out.append(p.name)
    arch = bucket / "archive"
    if arch.is_dir():
        for p in sorted(arch.rglob("*"), key=lambda x: x.as_posix()):
            if not p.is_file():
                continue
            if p.name == ARTIFACT_MANIFEST_NAME:
                continue
            rel = p.relative_to(arch)
            if any(part.startswith(".") for part in rel.parts):
                continue
            out.append(f"archive/{rel.as_posix()}")
    return out


def stray_manifest_jsons_in_buckets(root, product=None):
    """Every manifest.json under a bucket at a depth OTHER than the bucket's own
    root — the root one (`<bucket>/manifest.json`) is the pre-T-661 per-bucket
    shape, already reported by `legacy_bucket_manifests` with its own remedy;
    any deeper one (typically `archive/manifest.json`, since archive/ is the
    only other legal bucket subdirectory) is a stray file the annex still
    requires check/doctor to report (T-672 ⓒ) — `artifact_files` above already
    keeps `sync` from registering it."""
    out = []
    for bucket in artifact_buckets(root, product):
        for p in sorted(bucket.rglob(ARTIFACT_MANIFEST_NAME), key=lambda x: x.as_posix()):
            if p.parent != bucket:
                out.append(p)
    return out


def _read_manifest_file(mp, need_bucket):
    """(entries keyed by (bucket, path), error string or None, malformed notes[],
    present: bool). An entry that is not {path: str, ...} (and, at the root,
    {bucket: str, ...}) cannot be keyed, so it is dropped from the dict — never
    silently: it is named in the notes instead (F4). `need_bucket` False reads a
    pre-T-661 per-bucket file, whose entries take their bucket from the directory."""
    if not mp.is_file():
        return {}, None, [], False
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return {}, f"is unreadable ({e.__class__.__name__})", [], True
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        return {}, "has no `entries` list", [], True
    out, malformed = {}, []
    for i, e in enumerate(entries):
        if not (isinstance(e, dict) and isinstance(e.get("path"), str)):
            malformed.append(f"entry {i} is not {{path: str, ...}} — dropped")
            continue
        if need_bucket and not isinstance(e.get("bucket"), str):
            malformed.append(f"entry {i} ({e['path']}) has no `bucket` — dropped")
            continue
        bucket = e["bucket"] if need_bucket else mp.parent.name
        out[(bucket, e["path"])] = e
    return out, None, malformed, True


def read_artifact_manifest(root, product=None):
    """The root manifest: (entries keyed by (bucket, path), error or None,
    malformed notes[], present). Absent = empty, no error."""
    return _read_manifest_file(artifact_manifest_path(root, product), need_bucket=True)


def derive_artifact_kind(rel):
    stem = Path(rel).name.rsplit(".", 1)[0].lower()
    for suffix, kind in ARTIFACT_KIND_SUFFIX:
        if stem.endswith(suffix):
            return kind
    return "doc"


def derive_artifact_ticket(root, bucket, rel):
    """Ticket id from the filename prefix, else the one the document names in its own
    title (`# …` / `<title>`), and only if that ticket exists. Body prose is not read:
    a document cites many tickets and the first mention is not its owner — that is how
    a fork artifact briefly claimed the ticket it merely discussed."""
    m = ARTIFACT_TICKET_PREFIX_RE.match(Path(rel).name)
    if m:
        return m.group(1)
    try:
        head = (bucket / rel).read_text(encoding="utf-8", errors="ignore")[:8000]
    except OSError:
        return None
    title = None
    tm = re.search(r"<title>(.*?)</title>", head, re.S | re.I)
    if tm:
        title = tm.group(1)
    else:
        for line in head.splitlines():
            if line.startswith("# "):
                title = line
                break
    if not title:
        return None
    known = {q.stem for _p, td in product_docs_dirs(root, "tickets") if td.is_dir()
             for q in td.rglob("T-*.md")}
    for cand in ARTIFACT_TICKET_ANY_RE.findall(title):
        if cand in known:
            return cand
    return None


def _artifact_entry_sort_key(e):
    line, ver = split_line_id(e["bucket"])
    return (line or "", _version_id_canon(ver) or (), e["bucket"], e["path"])


def _artifact_entry_canon(bucket, e):
    """One key order for every writer — the derived seven first, then every
    other key in its own order, values untouched — so a `sync` right after a
    `migrate` rewrites nothing."""
    out = {"bucket": bucket}
    for k in ARTIFACT_DERIVED_KEYS[1:]:
        if k in e:
            out[k] = e[k]
    for k, v in e.items():
        if k not in ARTIFACT_DERIVED_KEYS:
            out[k] = v
    return out


def build_artifact_manifest(root, prior=None, product=None):
    """Derive the root manifest from disk, carrying forward every hand-set field
    of a prior entry with the same (bucket, path). Entries in bucket order
    (version order), then path — a shape a static generator reads without the CLI.

    Returns (data, drop_lines). The entry key is (bucket, path); the contract's
    own prescribed move — a superseded draft to that bucket's archive/ — changes
    path, so an exact-key lookup alone re-derives the moved entry from scratch and
    drops every hand-filled value (T-672 ⓐ). When the current file sits under
    archive/ and no entry already exists at ITS path, but a prior entry exists at
    the same relative name with the archive/ prefix stripped, and that pre-move
    path is no longer on disk (it moved, it was not merely copied), the old
    entry's values are carried to the new (bucket, archive/<name>) key; `status`
    still becomes "archived" like any archived entry.

    Every prior (bucket, path) key that survives into neither an exact match nor
    an archive-move match is genuinely dropped — sync never re-derives it, so a
    line is returned per drop instead of the manifest changing silently."""
    if prior is None:
        prior, _, _, _ = read_artifact_manifest(root, product)
    entries = []
    consumed = set()
    for bucket in artifact_buckets(root, product):
        files = artifact_files(bucket)
        files_set = set(files)
        for rel in files:
            archived = rel.startswith("archive/")
            key = (bucket_id(bucket), rel)
            if key in prior:
                old = prior[key]
                consumed.add(key)
            elif archived:
                moved_from = (bucket_id(bucket), rel[len("archive/"):])
                if moved_from in prior and moved_from[1] not in files_set:
                    old = prior[moved_from]
                    consumed.add(moved_from)
                else:
                    old = {}
            else:
                old = {}
            e = {
                "bucket": bucket_id(bucket),
                "path": rel,
                "ticket": old.get("ticket") if "ticket" in old else derive_artifact_ticket(root, bucket, rel),
                "kind": old.get("kind") or derive_artifact_kind(rel),
                "status": "archived" if archived else (old.get("status") or "pending"),
                "lang": old.get("lang") or "ko",
                "added_at": old.get("added_at") or datetime.fromtimestamp(
                    (bucket / rel).stat().st_mtime, timezone.utc).isoformat().replace("+00:00", "Z"),
            }
            for k, v in old.items():
                if k not in ARTIFACT_DERIVED_KEYS:
                    e[k] = v
            entries.append(_artifact_entry_canon(bucket_id(bucket), e))
    entries.sort(key=_artifact_entry_sort_key)
    dropped = sorted(prior.keys() - consumed, key=lambda k: (_version_id_canon(k[0]) or (), k[0], k[1]))
    drop_lines = [_art_msg(root, product, f"artifact: docs/artifacts/manifest.json dropped {b}/{p} — no longer on disk")
                  for (b, p) in dropped]
    return {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V, "entries": entries}, drop_lines


def write_artifact_manifest(root, data, product=None):
    """True when the file changed. Atomic (temp + replace)."""
    mp = artifact_manifest_path(root, product)
    want = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    if mp.is_file() and mp.read_text(encoding="utf-8") == want:
        return False
    mp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(mp, want)
    return True


def all_artifact_placement_warnings(root):
    """T-1218: `artifact_placement_warnings` over every product's own folder."""
    return [w for p in artifact_products(root) for w in artifact_placement_warnings(root, p)]


def artifact_placement_warnings(root, product=None):
    return [_art_msg(root, product, w) for w in _artifact_placement_warnings(root, product)]


def _artifact_placement_warnings(root, product=None):
    """Every file under docs/artifacts/ is attributable to a version by its bucket,
    and registered in the ONE root manifest. Anything the rule cannot place says
    so — including the pre-T-661 shape, a manifest.json inside a bucket, so a
    project that has not migrated learns it from the tool (ntf-pm lesson, T-657)."""
    base = artifacts_root(root, product)
    if not base.is_dir():
        return []
    warns = []
    line_names = set(project_line_names(root))
    for p in sorted(base.iterdir(), key=lambda x: x.name):
        if p.name.startswith(".") or p.name == ARTIFACT_MANIFEST_NAME:
            continue
        if p.is_file():
            warns.append(f"artifact: {p.name} sits outside a version bucket — "
                         f"move it under docs/artifacts/<version>/ (contracts §Fixed paths)")
        elif p.name in line_names:
            for q in sorted(p.iterdir(), key=lambda x: x.name):
                if q.name.startswith("."):
                    continue
                if q.is_file() or not is_artifact_bucket_name(q.name):
                    warns.append(f"artifact: docs/artifacts/{p.name}/{q.name} is not a version bucket of "
                                 f"line {p.name} (expected docs/artifacts/{p.name}/<version>/)")
        elif not is_artifact_bucket_name(p.name):
            warns.append(f"artifact: docs/artifacts/{p.name}/ is not a version bucket "
                         f"(expected a version id: v<N>, v<N>.<m> or v<N>.<m>.<p>)")
    legacy = legacy_bucket_manifests(root, product)
    for mp in legacy:
        warns.append(f"artifact: {mp.parent.name}/manifest.json is a per-bucket manifest — the "
                     f"one manifest is docs/artifacts/manifest.json; run `prdt artifacts migrate`")
    for mp in stray_manifest_jsons_in_buckets(root, product):
        rel = mp.relative_to(base).as_posix()
        warns.append(f"artifact: {rel} is a manifest.json inside a bucket — it is never registered "
                     f"as an artifact and never a home for entries (contracts §Fixed paths); remove or "
                     f"relocate it")
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err:
        warns.append(f"artifact: docs/artifacts/manifest.json {err} — run `prdt artifacts sync`")
        return warns
    for m in malformed:
        warns.append(f"artifact: docs/artifacts/manifest.json {m} — run `prdt artifacts sync`")
    next_step = "`prdt artifacts migrate`" if legacy else "`prdt artifacts sync`"
    buckets = artifact_buckets(root, product)
    for bucket in buckets:
        for d in sorted(bucket.iterdir(), key=lambda x: x.name):
            if d.is_dir() and d.name != "archive":
                warns.append(f"artifact: {bucket_id(bucket)}/{d.name}/ — a bucket holds files "
                             f"plus archive/, no other subdirectory")
        on_disk = set(artifact_files(bucket))
        registered = {p for (b, p) in prior if b == bucket_id(bucket)}
        if not present and on_disk:
            warns.append(f"artifact: {bucket_id(bucket)}/ has {len(on_disk)} file(s) and there is no "
                         f"docs/artifacts/manifest.json — run {next_step}")
            continue
        for rel in sorted(on_disk - registered):
            warns.append(f"artifact: {bucket_id(bucket)}/{rel} is not registered in "
                         f"docs/artifacts/manifest.json — run {next_step}")
    bucket_names = {bucket_id(b) for b in buckets}
    for (b, rel) in sorted(prior, key=lambda k: (_version_id_canon(k[0]) or (), k[0], k[1])):
        if b not in bucket_names:
            warns.append(f"artifact: docs/artifacts/manifest.json lists {b}/{rel}, and {b}/ "
                         f"is not a version bucket on disk")
        elif rel not in set(artifact_files(base / b)):
            warns.append(f"artifact: docs/artifacts/manifest.json lists {b}/{rel}, which is not on disk")
    return warns


def _print_stray_artifact_warnings(root):
    for w in all_artifact_placement_warnings(root):
        if "sits outside" in w or "not a version bucket" in w:
            print(w)


def artifacts_migrate(root, dry_run=False, product=None):
    """Move every per-bucket manifest into the root one, losslessly: each entry
    lands verbatim plus `bucket` = its directory name; nothing is re-derived
    from disk here (that is `sync`, run next). All-or-nothing: a manifest the
    move cannot place (a directory that is not a version id, an unreadable
    file) stops the run before anything is written. Returns (report lines,
    exit code)."""
    legacy = legacy_bucket_manifests(root, product)
    lines = []
    if not legacy:
        lines.append("artifacts: nothing to migrate — no per-bucket manifest.json under docs/artifacts/")
        return [_art_msg(root, product, l) for l in lines], 0
    blockers = []
    staged = []  # (dir name, entries keyed by path)
    for mp in legacy:
        name = mp.parent.name
        if not is_artifact_bucket_name(name):
            blockers.append(f"artifact: {name}/manifest.json sits in a directory that is not a version "
                            f"bucket — rename {name}/ to a version id first (v<N>, v<N>.<m> or v<N>.<m>.<p>)")
            continue
        entries, err, malformed, _ = _read_manifest_file(mp, need_bucket=False)
        if err:
            blockers.append(f"artifact: {name}/manifest.json {err} — fix or remove it first")
            continue
        for m in malformed:
            blockers.append(f"artifact: {name}/manifest.json {m} — fix or remove the entry first")
        staged.append((name, entries))
    if blockers:
        lines.extend(blockers)
        lines.append(f"artifacts: migrate stopped — {len(blockers)} blocker(s), nothing written")
        return [_art_msg(root, product, l) for l in lines], 1
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err or malformed:
        for m in ([err] if err else []) + malformed:
            lines.append(f"artifact: docs/artifacts/manifest.json {m} — fix it first")
        lines.append("artifacts: migrate stopped — the root manifest is not readable as-is, nothing written")
        return [_art_msg(root, product, l) for l in lines], 1
    merged = dict(prior)
    kept = []
    total = 0
    for name, entries in staged:
        n = 0
        for (b, rel), e in entries.items():
            if (b, rel) in merged:
                kept.append(f"artifact: {b}/{rel} is already in docs/artifacts/manifest.json — "
                            f"the root entry is kept, the per-bucket one dropped")
                continue
            merged[(b, rel)] = _artifact_entry_canon(b, e)
            n += 1
        total += n
        lines.append(f"  {name}/manifest.json: {len(entries)} entrie(s) → root")
    lines.extend(kept)
    data = {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V,
            "entries": sorted(merged.values(), key=_artifact_entry_sort_key)}
    prefix = "[dry-run] " if dry_run else ""
    lines.append(f"{prefix}artifacts: {len(staged)} per-bucket manifest(s), {total} entrie(s) → "
                 f"docs/artifacts/manifest.json ({len(data['entries'])} entrie(s)"
                 f"{f', {len(prior)} already there' if present else ''})")
    if dry_run:
        return [_art_msg(root, product, l) for l in lines], 0
    write_artifact_manifest(root, data, product)
    for name, _ in staged:
        os.remove(artifacts_root(root, product) / name / ARTIFACT_MANIFEST_NAME)
    lines.append("artifacts: per-bucket manifest.json files removed — next: `prdt artifacts check`, "
                 "then `prdt artifacts sync` for files the old manifests never registered")
    return [_art_msg(root, product, l) for l in lines], 0


def _artifact_path_product(root, path_arg):
    """T-1218: the product a `prdt artifacts set` path names — `docs/<p>/artifacts/…`
    (relative or absolute) → p; any other spelling → the first product (None in
    the legacy layout)."""
    prods = project_products(root)
    if not prods:
        return None
    p = Path(path_arg)
    if p.is_absolute():
        try:
            p = p.relative_to(Path(root))
        except ValueError:
            return prods[0]
    parts = p.as_posix().replace("\\", "/").lstrip("./").split("/")
    if len(parts) >= 3 and parts[0] == "docs" and parts[1] in prods and parts[2] == "artifacts":
        return parts[1]
    return prods[0]


def _artifact_bucket_path_split(root, path_arg, product=None):
    """`<bucket>, <rel>` from a `prdt artifacts set` path argument, which may
    be spelled relative to the project root (`docs/artifacts/v1.10/x.md`),
    relative to docs/artifacts/ (`v1.10/x.md`), or as an absolute path under
    either. Exits with a clear message on anything else — never a guess."""
    base = artifacts_root(root, product)
    p = Path(path_arg)
    if p.is_absolute():
        try:
            s = str(p.relative_to(base)).replace("\\", "/")
        except ValueError:
            sys.exit(f"prdt artifacts set: {path_arg} is not under {base}")
    else:
        s = path_arg.replace("\\", "/").lstrip("./")
        for prefix in dict.fromkeys(("docs/artifacts/", base.relative_to(Path(root)).as_posix() + "/")):
            if s.startswith(prefix):
                s = s[len(prefix):]
                break
    parts = s.split("/", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        sys.exit(f"prdt artifacts set: {path_arg!r} is not `<bucket>/<path>` under docs/artifacts/ "
                 f"(e.g. v1.10/linkage-design.md)")
    return parts[0], parts[1]


def artifacts_set(root, path_arg, ticket):
    """`prdt artifacts set <path> --ticket T-NNN` (T-674, design §2 E6) — the
    one manifest field `sync` can never derive: which ticket owns an artifact
    when the filename carries no T-NNN prefix and the document names no
    ticket in its own title either (or names the wrong one). Refuses a ticket
    id that is not real, so this command cannot itself hand `prdt doctor` E6
    a fresh violation; refuses a path `sync` has not already registered — the
    entry's other fields (kind/status/lang/added_at) are `sync`'s, never
    this command's to invent. `sync` afterwards preserves the value it
    writes: `build_artifact_manifest` already carries forward any prior
    entry's `ticket` key untouched (T-512 §7) whenever the key is PRESENT,
    which this command makes true by writing it."""
    product = _artifact_path_product(root, path_arg)

    def say(text):
        return _art_msg(root, product, text)
    prior, err, malformed, present = read_artifact_manifest(root, product)
    if err:
        sys.exit(say(f"prdt artifacts set: docs/artifacts/manifest.json {err} — fix or remove it first"))
    if not present:
        sys.exit(say("prdt artifacts set: docs/artifacts/manifest.json does not exist yet — "
                     "run `prdt artifacts sync` first"))
    if malformed:
        sys.exit(say(f"prdt artifacts set: docs/artifacts/manifest.json has {len(malformed)} malformed "
                     f"entrie(s) — fix them first (see `prdt artifacts check`)"))
    bucket, rel = _artifact_bucket_path_split(root, path_arg, product)
    key = (bucket, rel)
    if key not in prior:
        sys.exit(say(f"prdt artifacts set: {bucket}/{rel} is not a registered entry in "
                     f"docs/artifacts/manifest.json — run `prdt artifacts sync` first"))
    tid = (ticket or "").strip()
    if not TICKET_ID_RE.match(tid):
        sys.exit(f"prdt artifacts set: --ticket {ticket!r} is not a ticket id (T-NNN)")
    known = {r["id"] for r, _, _ in (scan_tickets(root) or [])}
    if tid not in known:
        sys.exit(f"prdt artifacts set: --ticket {tid} does not exist in docs/tickets/ — E6 needs a "
                 f"real ticket (add the ticket first, or fix the id)")
    merged = dict(prior)
    e = dict(merged[key])
    e["ticket"] = tid
    merged[key] = _artifact_entry_canon(bucket, e)
    data = {"schema_v": ARTIFACT_MANIFEST_SCHEMA_V,
            "entries": sorted(merged.values(), key=_artifact_entry_sort_key)}
    write_artifact_manifest(root, data, product)
    print(f"prdt artifacts set: {bucket}/{rel} ticket → {tid}")


def cmd_artifacts(args):
    root = require_root()
    if args.action == "set":
        if not args.path:
            sys.exit("prdt artifacts set: a path is required (e.g. `prdt artifacts set "
                     "v1.10/linkage-design.md --ticket T-600`)")
        if not args.ticket:
            sys.exit("prdt artifacts set: --ticket T-NNN is required")
        artifacts_set(root, args.path, args.ticket)
        return
    if args.action == "check":
        warns = all_artifact_placement_warnings(root)
        for w in warns:
            print(w)
        print(f"artifacts: {len(warns)} finding(s)")
        sys.exit(1 if warns else 0)
    # T-1218: every product's own folder + manifest, first product first — never
    # only po-state's current one. An added product with no artifacts folder is skipped.
    prods = [p for i, p in enumerate(artifact_products(root))
             if i == 0 or artifacts_root(root, p).is_dir()]
    if args.action == "migrate":
        dry = getattr(args, "dry_run", False)
        if len(prods) > 1:
            # All-or-nothing across products too: every product is judged (a dry
            # run) before any is written; one blocker anywhere writes nothing.
            judged = [(prod, *artifacts_migrate(root, dry_run=True, product=prod)) for prod in prods]
            stopped = [prod for prod, _, c in judged if c]
            if stopped:
                for prod, lines, c in judged:
                    if c:
                        for l in lines:
                            print(l)
                where = ", ".join(_art_msg(root, p, "docs/artifacts/") for p in stopped)
                print(f"artifacts: migrate stopped — blocker(s) in {where}; nothing written in any product")
                sys.exit(1)
        code = 0
        for prod in prods:
            lines, c = artifacts_migrate(root, dry_run=dry, product=prod)
            for l in lines:
                print(l)
            code = max(code, c)
        sys.exit(code)
    # sync — write the ONE root manifest from disk; report what sits outside a bucket.
    warn_live_dispatch("artifacts sync")
    # Every product's input is judged before any manifest is written: a refusal
    # never leaves one product synced and the next not.
    priors = []
    for prod in prods:
        say = (lambda t, prod=prod: _art_msg(root, prod, t))
        legacy = legacy_bucket_manifests(root, prod)
        if legacy:
            for mp in legacy:
                print(f"artifact: {mp.parent.name}/manifest.json is a per-bucket manifest")
            sys.exit("artifacts: sync refused — re-deriving from disk would drop the values those "
                     "files hold; run `prdt artifacts migrate` first")
        prior, err, malformed, _ = read_artifact_manifest(root, prod)
        if err:
            sys.exit(say(f"artifacts: sync refused — docs/artifacts/manifest.json {err}; fix or remove it first"))
        if malformed:
            # A broken root entry (T-672 ⓑ) — e.g. one with no `bucket` — cannot be
            # re-derived from disk (nothing on disk says which bucket it belongs to),
            # so re-deriving anyway would drop it and its values with no report. Same
            # posture as the two refusals above: broken input stops sync before it
            # writes, the same way it stops on a broken file.
            for m in malformed:
                print(say(f"artifact: docs/artifacts/manifest.json {m}"))
            sys.exit(say(f"artifacts: sync refused — {len(malformed)} malformed entrie(s) in "
                         f"docs/artifacts/manifest.json would be silently dropped by re-deriving; fix them "
                         f"first (e.g. fill in the missing `bucket`)"))
        priors.append((prod, prior))
    for prod, prior in priors:
        data, dropped = build_artifact_manifest(root, prior=prior, product=prod)
        for d in dropped:
            print(d)
        if write_artifact_manifest(root, data, prod):
            print(_art_msg(root, prod, f"artifacts: docs/artifacts/manifest.json written ({len(data['entries'])} entrie(s))"))
        elif len(prods) > 1:
            print(_art_msg(root, prod, "artifacts: docs/artifacts/manifest.json already current"))
        else:
            print("artifacts: manifest already current")
    _print_stray_artifact_warnings(root)


# ── feature seam — docs/features/ ↔ ticket `feature:` values (T-548/T-547) ────
#
# T-547 fixed what the field IS: `feature:` is a grouping key, not a spec
# pointer. A value with NO `docs/features/<value>.md` is legal and the normal
# state — 131 of 134 values across the 8 prdt projects measured on 2026-09-01 —
# so "no spec file" is never a warning here. Three things ARE:
#   W1  a spec file no ticket names        (orphan — renamed value or typo)
#   W2  a promotion judgment left pending  (T3 passes, unpromoted, unrecorded)
#   W3  a recorded non-promotion gone stale
#
# Only T3 — the mechanical leg of T-476's three promotion tests — is computed.
# T1 (is the value a mechanism, not a surface/round/persona?) and T2 (is there
# a contract still true today?) are human yes/no judgments; a doctor guessing
# them would make exactly the call this check exists to ROUTE to a person.
#
# Two independent routes meet here on purpose: ticket frontmatter (scan_tickets
# rows) and the spec directory listing. Neither derives from the other, so
# agreement between them is evidence rather than one value read twice.


def feature_spec_dir(root):
    return docs_path(root, "features")


def ticket_feature_values(tickets):
    """Every `feature:` value carried by ANY ticket — all statuses, backlog dir
    included. This is the existence set W1 and W3 ask about; it is deliberately
    wider than T3's done-only set."""
    out = set()
    for t in tickets:
        v = t.get("feature")
        if isinstance(v, str) and v.strip():
            out.add(v.strip())
    return out


def feature_done_version_dirs(tickets):
    """T3 input — value → set of version dirs holding a `done` ticket for it.
    `backlog` is excluded (T-476: an open ticket is not yet a fact), patch dirs
    count separately (v1.2 and v1.2.1 are two, per T-476's own measurement),
    and spellings are compared verbatim — there is no alias machine (YAGNI)."""
    dirs = {}
    for t in tickets:
        v = t.get("feature")
        if not isinstance(v, str) or not v.strip():
            continue
        if t.get("status") != "done":
            continue
        ver = t.get("version")
        if not isinstance(ver, str) or not ver or ver == "backlog":
            continue
        dirs.setdefault(v.strip(), set()).add(ver)
    return dirs


FEATURE_T3_MIN_DIRS = 2


# ── feature vocabulary — `.prdt/config.json` features.vocab (T-674) ───────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §1.3 (schema) · §1.5 (the
# seed → hand-edit → migrate sequence) · §1.6 (W4 · W5 · W6 · W3'). `feature:`
# was a free string and nothing read the value itself, so one surface grew
# five names (`gui` · `gui-core` · `gui-rework` · `gui-prd-viewer` ·
# `gui-adapter`, 2026-09-22). The vocabulary closes the way `status` did — an
# enum the tool checks — except that its members are a human's naming
# judgment, so the block is seeded by the tool with NO judgment (`kind: tag`
# for every value) and edited by the PO once. `features.non_features` (T-547
# §4) is the block's predecessor: its entries become `kind: area`.
#
#   "vocab": { "<key>": { "kind": feature|area|tag, "since": "v1.1",
#                         "aliases": ["<old spelling>"], "parent": "<key>" } }
#
# Absent block = the vocabulary is not closed yet (a project that has not
# seeded): W4–W6 stay silent and the legacy `non_features` route still runs, so
# the shared CLI keeps every other project on this machine exactly as it was.
FEATURE_KEY_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
FEATURE_KINDS = ("feature", "area", "tag")
_FEATURE_FM_LINE_RE = re.compile(r"^(feature:[ \t]*)(['\"]?)([^'\"\s][^'\"\n]*?)\2([ \t]*)$")


def read_feature_vocab(cfg):
    """(vocab, problems) from a config dict. `vocab` is None when the block is
    absent — the pre-seed state, distinct from an empty or broken block — and
    otherwise `{key: {"kind", "since", "aliases", "parent"}}` with every field
    normalised to its expected shape. `problems` are the block's own shape
    faults, worded for doctor's `feature: config features.vocab …` channel."""
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    raw = feat.get("vocab")
    if raw is None:
        return None, []
    if not isinstance(raw, dict):
        return {}, [f"is a JSON {type(raw).__name__}, not an object"]
    vocab, problems = {}, []
    for key, ent in raw.items():
        if not isinstance(key, str) or not FEATURE_KEY_RE.match(key):
            problems.append(f"key '{key}' is not kebab-case ([a-z0-9]+(-[a-z0-9]+)*)")
        if not isinstance(ent, dict):
            problems.append(f"'{key}' is not an object")
            vocab[key] = {"kind": None, "since": None, "aliases": [], "parent": None, "label": None}
            continue
        kind = ent.get("kind")
        if kind not in FEATURE_KINDS:
            problems.append(f"'{key}' kind '{kind}' is not one of {'/'.join(FEATURE_KINDS)}")
        raw_al = ent.get("aliases")
        aliases = []
        if raw_al is not None:
            if not isinstance(raw_al, list):
                problems.append(f"'{key}' aliases is not a list")
            else:
                for a in raw_al:
                    if not isinstance(a, str) or not FEATURE_KEY_RE.match(a):
                        problems.append(f"'{key}' alias '{a}' is not kebab-case")
                    else:
                        aliases.append(a)
        parent = ent.get("parent")
        if parent is not None and not isinstance(parent, str):
            problems.append(f"'{key}' parent is not a string")
            parent = None
        since = ent.get("since")
        if since is not None and (not isinstance(since, str) or _version_id_canon(since) is None):
            problems.append(f"'{key}' since '{since}' is not a version id")
        # `label` (design §2.3 / §2.7 item 10) — the display string a viewer
        # shows instead of `key`. Optional, no shape beyond "a string": unlike
        # `key`/aliases it is prose in the project's own language, not ASCII
        # kebab-case (§2.3 "key 층은 ASCII 로 닫혔다. label 층과 … 언어 규칙은 그
        # 위에서"). `--seed` never writes it (T-674 dispatch acceptance) — it
        # stays absent until a person (PO) fills it.
        label = ent.get("label")
        if label is not None and not isinstance(label, str):
            problems.append(f"'{key}' label is not a string")
            label = None
        vocab[key] = {"kind": kind, "since": since if isinstance(since, str) else None,
                      "aliases": aliases, "parent": parent, "label": label}
    owner = {}
    for key, ent in vocab.items():
        for a in ent["aliases"]:
            if a in vocab:
                problems.append(f"alias '{a}' of '{key}' is also a key — an alias never overlaps a key")
            elif owner.setdefault(a, key) != key:
                problems.append(f"alias '{a}' is claimed by both '{owner[a]}' and '{key}'")
        if ent["parent"] is not None and ent["parent"] not in vocab:
            problems.append(f"'{key}' parent '{ent['parent']}' is not a vocab key")
    return vocab, problems


def feature_alias_map(vocab):
    """alias → key. On a collision the first key in block order wins; the
    collision itself is reported by read_feature_vocab, never resolved here."""
    out = {}
    for key, ent in vocab.items():
        for a in ent["aliases"]:
            out.setdefault(a, key)
    return out


def feature_did_you_mean(value, vocab, aliases):
    """The key a stray value most likely meant — prefix match over keys and
    aliases (an alias resolves to its key), longest shared prefix first, then
    the shorter and alphabetically earlier key. None when nothing shares a
    prefix: a suggestion is only offered when there is something to point at."""
    cands = []
    for name, key in [(k, k) for k in vocab] + list(aliases.items()):
        if name.startswith(value) or value.startswith(name):
            cands.append((-len(os.path.commonprefix([name, value])), len(key), key))
    if not cands:
        return None
    return sorted(cands)[0][2]


def _paths_phrase(paths, cap=3):
    paths = sorted(paths)
    shown = ", ".join(paths[:cap]) + (f", +{len(paths) - cap} more" if len(paths) > cap else "")
    return f"{len(paths)} tickets: {shown}" if len(paths) > 1 else shown


def feature_vocab_warnings(root, tickets, cfg, vocab, problems, specs):
    """W4 · W5 · W6 · W3' plus the block's own shape faults — only ever called
    with a present vocab. Standard doctor warnings, never a gate."""
    warns = [f"feature: config features.vocab {p}" for p in problems]
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    legacy = feat.get("non_features")
    if isinstance(legacy, list) and legacy:
        names = ", ".join(str(x) for x in legacy)
        warns.append(f"feature: config features.non_features is retired by features.vocab "
                     f"(kind: area) — remove it (entries: {names})")
    aliases = feature_alias_map(vocab)
    # W4 / W5 — over every ticket row, folded per value so one stray spelling on
    # nine tickets is one finding with nine addresses, not nine findings.
    by_value = {}
    for t in tickets:
        v = t.get("feature")
        if isinstance(v, str) and v.strip():
            by_value.setdefault(v.strip(), []).append(t["path"])
    for value in sorted(by_value):
        if value in vocab:
            continue
        where = _paths_phrase(by_value[value])
        if value in aliases:
            n = len(by_value[value])
            warns.append(f"feature: '{value}' is an alias of '{aliases[value]}' — {n} ticket{'s' if n != 1 else ''} "
                         f"still carr{'y' if n != 1 else 'ies'} it ({', '.join(sorted(by_value[value]))}): "
                         f"run `prdt features migrate --dry-run`, then `--apply`")
            continue
        hint = feature_did_you_mean(value, vocab, aliases)
        warns.append(f"feature: '{value}' is not a .prdt/config.json features.vocab key ({where})"
                     + (f" — did you mean '{hint}'?" if hint else "")
                     + " — add a vocab line first, or fix the value")
    # W6 — a name that claims to BE a feature (spec file, `feature--` page) must
    # name a vocab key. A `term--<slug>` page is a glossary entry (T-1029 = A):
    # any stem is legal, so new terms need no vocab line. It warns only on a
    # collision — the stem IS a vocab key that carries a `label`, yet the page
    # title does not contain that label, i.e. the page uses a feature's name
    # for another meaning. Prdt constants hold no label, so they never collide.
    def w6(what, stem):
        if stem in vocab:
            return
        tail = f" — '{stem}' is an alias of '{aliases[stem]}'" if stem in aliases else ""
        warns.append(f"feature: {what} names no features.vocab key{tail}")
    for name in sorted(specs):
        w6(f"docs/features/{name}.md", name)
    for pg in scan_wiki(root) + scan_machine_wiki():
        name = pg["name"]
        bare = name[len(MACHINE):] if name.startswith(MACHINE) else name
        if "--" not in bare:
            continue
        kind, stem = bare.split("--", 1)
        if kind not in ("feature", "term"):
            continue
        label = "machine wiki page" if name.startswith(MACHINE) else "wiki page"
        if kind == "feature":
            w6(f"{label} {name}", stem)
            continue
        want = (vocab.get(stem) or {}).get("label")
        if isinstance(want, str) and want.strip() and want.strip() not in (pg.get("title") or ""):
            warns.append(f"feature: {label} {name} reuses features.vocab key '{stem}' "
                         f"but its title does not carry the key's label '{want.strip()}' "
                         f"— a different meaning needs a different stem")
    # W3' — the old W3 (a non_features entry that got promoted anyway), absorbed
    # by `kind`: an `area` has no spec by definition, so one on disk is rot.
    for key in sorted(vocab):
        if vocab[key]["kind"] == "area" and key in specs:
            warns.append(f"feature: config features.vocab '{key}' is kind: area but "
                         f"docs/features/{key}.md exists — set kind: feature or remove the spec")
    warns.extend(feature_taxonomy_warnings(cfg, vocab))
    return warns


def feature_taxonomy_warnings(cfg, vocab):
    """T-882 — the feature taxonomy the viewer's feature screen draws lives in
    the vocab block itself (`features.taxonomy` {areas, kinds} + each vocab
    entry's `label` · `taxonomy` {kind, area, def, links}), so W4 above
    already checks every ticket's `feature:` value against the taxonomy's
    keys. These lines catch the entries the screen would drop or mis-draw.
    Silent when `features.taxonomy` is absent (a project that has none)."""
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    tax = feat.get("taxonomy")
    if tax is None:
        return []
    pre = "feature: config features.taxonomy"
    if not isinstance(tax, dict):
        return [f"{pre} is not an object"]
    warns, keys = [], {}
    for name in ("areas", "kinds"):
        lst = tax.get(name)
        if not isinstance(lst, list) or not lst:
            warns.append(f"{pre}.{name} is missing or empty")
            keys[name] = set()
            continue
        seen = set()
        for i, it in enumerate(lst):
            k = it.get("key") if isinstance(it, dict) else None
            if not isinstance(k, str) or not FEATURE_KEY_RE.match(k):
                warns.append(f"{pre}.{name}[{i}] has no kebab-case key")
                continue
            if k in seen:
                warns.append(f"{pre}.{name} key '{k}' appears twice")
            seen.add(k)
            if not isinstance(it.get("name"), str) or not it["name"].strip():
                warns.append(f"{pre}.{name} '{k}' has no name")
        keys[name] = seen
    raw = feat.get("vocab") if isinstance(feat.get("vocab"), dict) else {}
    for key in raw:
        ent = raw[key] if isinstance(raw[key], dict) else {}
        t = ent.get("taxonomy")
        where = f"feature: config features.vocab '{key}'"
        if not isinstance(t, dict):
            warns.append(f"{where} has no taxonomy — the viewer's feature screen leaves it out")
            continue
        area, kind = t.get("area"), t.get("kind")
        if not isinstance(area, str):
            warns.append(f"{where} taxonomy area is not a string — the viewer's feature screen leaves it out")
        elif area not in keys["areas"]:
            warns.append(f"{where} taxonomy area '{area}' is not a features.taxonomy.areas key"
                         " — the viewer's feature screen leaves it out")
        if not isinstance(kind, str):
            warns.append(f"{where} taxonomy kind is not a string")
        elif kind not in keys["kinds"]:
            warns.append(f"{where} taxonomy kind '{kind}' is not a features.taxonomy.kinds key")
        if not isinstance(ent.get("label"), str) or not ent["label"].strip():
            warns.append(f"{where} has no label — the feature screen shows the key instead")
        if not isinstance(t.get("def"), str) or not t["def"].strip():
            warns.append(f"{where} taxonomy has no def")
        warns.extend(feature_guide_warnings(where, t.get("guide")))
        links = t.get("links", [])
        if not isinstance(links, list):
            warns.append(f"{where} taxonomy links is not a list")
            continue
        for l in links:
            to = l.get("to") if isinstance(l, dict) else None
            if not isinstance(to, str):
                warns.append(f"{where} taxonomy link to is not a string")
            elif to not in vocab or to == key:
                warns.append(f"{where} taxonomy link to '{to}' names no other vocab key")
    return warns


# T-1049 (T-1055 = A): the surface keys a guide `ux[].at` may name — `<surface>.<part>` or a bare
# `<surface>`. The viewer draws the same four surfaces (`surfaces` in
# packages/viewer/lib/labels-<lang>.mjs); a test keeps the lists equal.
SURFACE_KEYS = {
    "terminal": ("chat", "hook"),
    "statusline": ("stage", "ticket"),
    "viewer": ("activity", "home", "prd", "wiki", "disc"),
    "cli": ("doctor", "wiki", "inbox"),
}
# T-1049 (T-1056 = A): `guide.flow` is mermaid source; its first real line names the diagram type.
MERMAID_DIAGRAM_TYPES = (
    "flowchart", "graph", "sequenceDiagram", "classDiagram", "stateDiagram", "erDiagram", "journey",
    "gantt", "pie", "quadrantChart", "requirementDiagram", "gitGraph", "mindmap", "timeline",
    "sankey", "xychart", "block", "packet", "architecture", "kanban", "C4Context", "C4Container",
    "C4Component", "C4Dynamic", "C4Deployment", "zenuml",
)


def _surface_key_known(at):
    surface, _, part = at.partition(".")
    return surface in SURFACE_KEYS and (part == "" and "." not in at or part in SURFACE_KEYS[surface])


def _mermaid_first_line(src):
    """The first line of mermaid source that is not blank, a `%%` comment or the `---` front matter."""
    in_front = False
    for i, raw in enumerate(src.splitlines()):
        line = raw.strip()
        if not line or line.startswith("%%"):
            continue
        if line == "---" and (in_front or not any(x.strip() for x in src.splitlines()[:i])):
            in_front = not in_front
            continue
        if in_front:
            continue
        return line
    return ""


def feature_guide_warnings(where, guide):
    """T-964 — `taxonomy.guide` = {when, ux, logic, limits, example, flow?} (the viewer's
    feature detail draws it). when · limits: string or list of strings; ux: string or
    list of strings or {text, at?} (T-1049: `at` = a SURFACE_KEYS key the viewer's surface
    map marks); logic: list of {text, ground?} or plain strings (ground = ticket id string
    or list of them); example: string; flow (T-1049): mermaid source string. Warns — never
    raises — on a malformed type, and per feature on an empty when · ux · logic · example
    cell (limits and flow may be empty). An absent guide warns once as a whole."""
    g = f"{where} taxonomy guide"
    if guide is None:
        return [f"{g} is missing — the viewer's feature detail shows the new-feature notice"]
    if not isinstance(guide, dict):
        return [f"{g} is not an object"]

    def strs(v):
        if isinstance(v, str):
            return [v]
        if isinstance(v, list) and all(isinstance(x, str) for x in v):
            return v
        return None

    warns = []
    for cell in ("when", "ux", "limits"):
        v = guide.get(cell)
        if v is None:
            if cell != "limits":
                warns.append(f"{g}.{cell} is empty")
            continue
        if cell == "ux":
            items = [v] if isinstance(v, str) else v if isinstance(v, list) else None
            if items is None:
                warns.append(f"{g}.ux is not a string or a list")
                continue
            filled = False
            for i, it in enumerate(items):
                if isinstance(it, str):
                    filled = filled or bool(it.strip())
                elif isinstance(it, dict):
                    if not isinstance(it.get("text"), str):
                        warns.append(f"{g}.ux[{i}] text is not a string")
                    else:
                        filled = filled or bool(it["text"].strip())
                    at = it.get("at")
                    if at is not None:
                        if not isinstance(at, str):
                            warns.append(f"{g}.ux[{i}] at is not a string")
                        elif not _surface_key_known(at.strip()):
                            warns.append(f"{g}.ux[{i}] at '{at}' names no surface (terminal · statusline · viewer · cli, as <surface>.<part>)")
                else:
                    warns.append(f"{g}.ux[{i}] is not a string or a {{text, at}} object")
            if not filled:
                warns.append(f"{g}.ux is empty")
            continue
        lst = strs(v)
        if lst is None:
            warns.append(f"{g}.{cell} is not a string or a list of strings")
        elif cell != "limits" and not any(x.strip() for x in lst):
            warns.append(f"{g}.{cell} is empty")
    logic = guide.get("logic")
    if logic is None:
        warns.append(f"{g}.logic is empty")
    elif not isinstance(logic, list):
        warns.append(f"{g}.logic is not a list")
    else:
        filled = False
        for i, it in enumerate(logic):
            if isinstance(it, str):
                filled = filled or bool(it.strip())
            elif isinstance(it, dict):
                if not isinstance(it.get("text"), str):
                    warns.append(f"{g}.logic[{i}] text is not a string")
                else:
                    filled = filled or bool(it["text"].strip())
                gl = strs(it["ground"]) if "ground" in it else []
                if gl is None or not all(TICKET_ID_RE.match(x.strip()) for x in gl):
                    warns.append(f"{g}.logic[{i}] ground is not a ticket id string or a list of them")
            else:
                warns.append(f"{g}.logic[{i}] is not a string or a {{text, ground}} object")
        if not filled:
            warns.append(f"{g}.logic is empty")
    ex = guide.get("example")
    if ex is None or (isinstance(ex, str) and not ex.strip()):
        warns.append(f"{g}.example is empty")
    elif not isinstance(ex, str):
        warns.append(f"{g}.example is not a string")
    flow = guide.get("flow")
    if flow is not None:
        if not isinstance(flow, str):
            warns.append(f"{g}.flow is not a string")
        elif flow.strip():
            head = _mermaid_first_line(flow)
            first = head.split()[0] if head else ""
            first = first.split("-beta")[0].split("-v2")[0].split(":")[0]
            if first not in MERMAID_DIAGRAM_TYPES:
                warns.append(f"{g}.flow does not start with a mermaid diagram type (flowchart TD · sequenceDiagram · ...)")
    return warns


def feature_histogram(tickets):
    """value → {"count", "since"} over every ticket row, all statuses and dirs.
    `since` is the earliest version dir carrying the value (backlog and any
    non-version dir do not count; None when only those do)."""
    out = {}
    for t in tickets:
        v = t.get("feature")
        if not isinstance(v, str) or not v.strip():
            continue
        v = v.strip()
        ent = out.setdefault(v, {"count": 0, "since": None})
        ent["count"] += 1
        ver = t.get("version")
        canon = _version_id_canon(ver) if isinstance(ver, str) else None
        if canon is not None and (ent["since"] is None or canon < _version_id_canon(ent["since"])):
            ent["since"] = ver.strip()
    return out


def _read_config_strict(root, verb):
    """The config file as it IS, or exit — a write that starts from `{}` on a
    corrupt file replaces the whole project config with one block (T-581 QA P2)."""
    cfg_path = Path(root) / ".prdt" / "config.json"
    if not cfg_path.exists():
        return cfg_path, {}
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        sys.exit(f"prdt features {verb}: {cfg_path} cannot be read as JSON ({e.__class__.__name__}) "
                 "— refusing to write. Repair the file first, then re-run.")
    if not isinstance(cfg, dict):
        sys.exit(f"prdt features {verb}: {cfg_path} holds a JSON {type(cfg).__name__}, not an object "
                 "— refusing to write over it.")
    return cfg_path, cfg


def features_vocab_seed(root):
    cfg_path, cfg = _read_config_strict(root, "vocab --seed")
    feat = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    if feat.get("vocab") is not None:
        n = len(feat["vocab"]) if isinstance(feat["vocab"], dict) else 0
        sys.exit(f"prdt features vocab --seed: .prdt/config.json features.vocab is already present "
                 f"({n} key(s)) — seeding is one-time; edit the block by hand (kind · aliases · parent)")
    rows = [r for r, _, _ in (scan_tickets(root) or [])]
    hist = feature_histogram(rows)
    raw = feat.get("non_features")
    areas = [v.strip() for v in raw if isinstance(v, str) and v.strip()] if isinstance(raw, list) else []
    vocab = {}
    for value in sorted(set(hist) | set(areas)):
        ent = {"kind": "area" if value in areas else "tag"}
        since = hist.get(value, {}).get("since")
        if since:
            ent["since"] = since
        vocab[value] = ent
    feat = {k: v for k, v in feat.items() if k != "non_features"}
    feat["vocab"] = vocab
    cfg["features"] = feat
    state_write(root, cfg_path, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")  # T-908: link-refusing, keeps the file mode
    n_tag = sum(1 for e in vocab.values() if e["kind"] == "tag")
    n_area = len(vocab) - n_tag
    ghosts = sorted(a for a in areas if a not in hist)
    print(f"prdt features vocab --seed: {len(vocab)} key(s) written to .prdt/config.json features.vocab "
          f"— {n_tag} kind: tag from the ticket histogram, {n_area} kind: area from features.non_features "
          f"(key removed). No judgment was made: edit kind · aliases · parent by hand, then "
          f"`prdt features migrate --dry-run`.")
    for g in ghosts:
        print(f"  note: non_features entry '{g}' is carried by no ticket — kept as kind: area, your call")
    bad = sorted(k for k in vocab if not FEATURE_KEY_RE.match(k))
    for b in bad:
        print(f"  note: '{b}' is not kebab-case — doctor will say so until the value is renamed")


def features_vocab_print(vocab):
    if not vocab:
        print("prdt features vocab: .prdt/config.json features.vocab is absent — run `prdt features vocab --seed`")
        return
    w = max(len(k) for k in vocab)
    for key in sorted(vocab):
        e = vocab[key]
        extra = []
        if e["aliases"]:
            extra.append("aliases: " + ", ".join(e["aliases"]))
        if e["parent"]:
            extra.append(f"parent: {e['parent']}")
        print(f"{key.ljust(w)}  {(e['kind'] or '?').ljust(7)}  {(e['since'] or '-').ljust(8)}  {' · '.join(extra)}".rstrip())


def rewrite_feature_line(text, old, new):
    """The frontmatter `feature:` line and nothing else: same quoting, same
    trailing whitespace, body bytes untouched. None when no line moves."""
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 4)
    if end < 0:
        return None
    lines = text[:end].split("\n")
    changed = False
    for i in range(1, len(lines)):
        m = _FEATURE_FM_LINE_RE.match(lines[i])
        if m and m.group(3).strip() == old:
            lines[i] = m.group(1) + m.group(2) + new + m.group(2) + m.group(4)
            changed = True
    return "\n".join(lines) + text[end:] if changed else None


def features_migrate(root, apply):
    _, cfg = _read_config_strict(root, "migrate")
    vocab, problems = read_feature_vocab(cfg)
    if vocab is None:
        sys.exit("prdt features migrate: .prdt/config.json has no features.vocab — run "
                 "`prdt features vocab --seed` first, then edit the block")
    if problems:
        for p in problems:
            print(f"features.vocab {p}", file=sys.stderr)
        sys.exit(f"prdt features migrate: refusing — {len(problems)} problem(s) in features.vocab (above); "
                 "fix the block first")
    aliases = feature_alias_map(vocab)
    plan = []
    for row, p, _ in scan_tickets(root) or []:
        v = row.get("feature")
        if isinstance(v, str) and v.strip() in aliases:
            plan.append((p, v.strip(), aliases[v.strip()]))
    for p, old, new in plan:
        print(f"{p.relative_to(root)} · {old} → {new}")
    if not apply:
        print(f"prdt features migrate: {len(plan)} file(s) would change (dry-run, nothing written)")
        return
    done = 0
    for p, old, new in plan:
        text = p.read_text(encoding="utf-8")
        out = rewrite_feature_line(text, old, new)
        if out is None:
            print(f"  skipped {p.relative_to(root)}: no frontmatter `feature: {old}` line found")
            continue
        state_write(root, p, out)
        note_docs_write(p)
        done += 1
    rebuild_index(root)
    print(f"prdt features migrate: {done} file(s) rewritten (the frontmatter `feature:` line only) · reindexed")


def cmd_features(args):
    root = require_root()
    if args.action == "vocab":
        if args.seed:
            features_vocab_seed(root)
        else:
            cfg = read_json(root / ".prdt" / "config.json")
            vocab, problems = read_feature_vocab(cfg if isinstance(cfg, dict) else {})
            for p in problems:
                print(f"features.vocab {p}")
            features_vocab_print(vocab)
        return
    if args.action == "migrate":
        if args.dry_run == args.apply:
            sys.exit("usage: prdt features migrate --dry-run | --apply")
        features_migrate(root, apply=args.apply)


def feature_seam_warnings(root, tickets):
    """Standard doctor warnings — non-blocking, never a gate.

    `tickets` is the scan_tickets ROW sequence (T-547 §2), not an id-keyed
    mapping's values: T3 measures a span across version dirs, and an id-keyed
    map holds one entry per id, so a duplicated id would hide a real span."""
    tickets = list(tickets)
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    feat_cfg = cfg.get("features") if isinstance(cfg.get("features"), dict) else {}
    raw = feat_cfg.get("non_features")
    non_features = [v.strip() for v in raw if isinstance(v, str) and v.strip()] if isinstance(raw, list) else []
    slug = cfg.get("slug") if isinstance(cfg.get("slug"), str) else None
    # T-674: with a vocab present the recorded non-promotion judgment IS
    # `kind: area`, and the legacy list is retired (reported below).
    vocab, vocab_problems = read_feature_vocab(cfg)
    if vocab is not None:
        non_features = [k for k, e in vocab.items() if e["kind"] == "area"]
        judgment_hint = "record `kind: area` in .prdt/config.json features.vocab"
    else:
        judgment_hint = "record in .prdt/config.json features.non_features"

    sdir = feature_spec_dir(root)
    specs = {p.stem for p in sorted(sdir.glob("*.md"))} if sdir.is_dir() else set()
    carried = ticket_feature_values(tickets)
    spanned = feature_done_version_dirs(tickets)

    warns = []
    # W1 — orphan spec: a file exists that no ticket's value names.
    for name in sorted(specs - carried):
        warns.append(f"feature: docs/features/{name}.md is named by no ticket's "
                     f"feature: value (orphan — renamed value or typo)")
    # W2 — promotion candidate: T3 passes, no spec file, no recorded judgment,
    # and not the project's own slug (a project is never its own feature).
    for value in sorted(spanned):
        n = len(spanned[value])
        if n < FEATURE_T3_MIN_DIRS or value in specs or value in non_features or value == slug:
            continue
        warns.append(f"feature: '{value}' — done tickets span {n} version dirs but "
                     f"docs/features/{value}.md does not exist — promotion candidate: "
                     f"apply the three tests (designer habit), then promote or {judgment_hint}")
    if vocab is not None:
        return warns + feature_vocab_warnings(root, tickets, cfg, vocab, vocab_problems, specs)
    # W3 — the recorded judgment has rotted: it was promoted after all, or the
    # value it names no longer exists on any ticket.
    seen = set()
    for value in non_features:
        if value in seen:
            continue
        seen.add(value)
        why = []
        if value in specs:
            why.append("a spec file exists")
        if value not in carried:
            why.append("no ticket carries it")
        if why:
            warns.append(f"feature: config features.non_features entry '{value}' "
                         f"is stale — {' and '.join(why)}")
    return warns


def jatturi_record_warnings(trows):
    """T-1514 (T-1508 = C): a version holding two or more open+done `lane: 자투리`
    records — the 자투리 lane is the union of their `deps`, and which list the user
    chose is no longer one place. Takes the scan_tickets rows."""
    by_v = {}
    for r in trows:
        if r.get("status") in ("open", "done") and is_jatturi_record(r):
            by_v.setdefault(r.get("version") or "?", []).append(r["id"])
    return [f"lane: {safe_label(str(v))} has {len(ids)} 자투리 lane records "
            f"({', '.join(safe_label(t) for t in sorted(ids, key=_ticket_num_key))}) — keep one, "
            f"move the other's deps into it"
            for v, ids in sorted(by_v.items()) if len(ids) > 1]


_CARRIED_RE = re.compile(r"^v\d+\.\d+ (intake|gate-met|ship-entry) \d{4}-\d{2}-\d{2} (none|dependency|double-move|observation)$")


def _is_bundle_record(r):
    """A bundle record: an open|done ticket with a `lane:` value that is not the 자투리 record."""
    return (r.get("status") in ("open", "done") and isinstance(r.get("lane"), str)
            and bool(r["lane"].strip()) and not is_jatturi_record(r))


def bundle_record_warnings(trows):
    """T-1543 (T-1467 I1, design §4): the shape checks of the lane record (`bundles:`) and the
    bundle record (`lane:`). Takes the scan_tickets rows. Version-keyed: the three `bundles:` shape
    checks need a lane record (`bundles:` key) in the version; the done-without-`closed:` check runs for
    every version of the lane-record era (v1.16 and later); lane+bundles on one ticket runs everywhere.
    NOTE for I3/I5 readers: `ticket_records` rows in index.db can be stale until a reindex — read the
    scan_tickets rows (or reindex first), never the table alone."""
    warns = []
    by_id = {}
    for r in trows:
        by_id.setdefault(r["id"], r)
    by_v = {}
    for r in trows:
        by_v.setdefault(r.get("version") or "?", []).append(r)
    for r in trows:
        if r.get("bundles") is not None and isinstance(r.get("lane"), str) and r["lane"].strip():
            warns.append(f"✗ bundles: {safe_label(r['id'])} has both `lane:` and `bundles:` — a lane "
                         f"record carries `bundles:` only and a bundle record `lane:` only; drop one")
    for v, rows in sorted(by_v.items()):
        lane_recs = sorted((r for r in rows if r.get("bundles") is not None
                            and r.get("status") in ("open", "done")
                            and not (isinstance(r.get("lane"), str) and r["lane"].strip())),
                           key=lambda r: _ticket_num_key(r["id"]))
        bundles = {r["id"]: r for r in rows if _is_bundle_record(r)}
        # The closed check keys on the lane-record ERA (v1.16 and later), not on a lane record being
        # present: a v1.16 done bundle record without `closed:` is a real defect whether or not the
        # version has a lane record. Legacy v0.5 `lane:` values (`patch` · `normal`) stay silent by the bound.
        era = _version_id_canon(str(v).rsplit("/", 1)[-1])
        if era is not None and era >= (1, 16):
            for r in sorted(bundles.values(), key=lambda r: _ticket_num_key(r["id"])):
                if r.get("status") == "done" and not (r.get("closed") or "").strip():
                    warns.append(f"bundle: {safe_label(r['id'])} is a done bundle record without `closed:` — "
                                 f"the lane's finish date is read from it; add `closed: <date>`")
        if not lane_recs:
            continue
        holders = {}
        for lr in lane_recs:
            seen_b = set()
            for b in lr["bundles"]:
                if b in seen_b:
                    warns.append(f"bundles: {safe_label(lr['id'])} lists {safe_label(b)} more than once — "
                                 f"keep one")
                    continue
                seen_b.add(b)
                holders.setdefault(b, []).append(lr["id"])
                if b in bundles:
                    continue
                other = by_id.get(b)
                if other is None:
                    why = "is not a ticket"
                elif (other.get("version") or "?") != v:
                    why = f"is a ticket of another version ({safe_label(str(other.get('version')))})"
                else:
                    why = "is not a bundle record (no `lane:`, or a 자투리 record, or dropped)"
                warns.append(f"bundles: {safe_label(lr['id'])} lists {safe_label(b)}, which {why} — skipped")
        for b, ids in sorted(holders.items(), key=lambda kv: _ticket_num_key(kv[0])):
            if len(ids) > 1 and b in bundles:
                warns.append(f"bundles: {safe_label(b)} is in {len(ids)} lane records "
                             f"({', '.join(safe_label(i) for i in ids)}) — the earlier lane keeps it")
        for b in sorted(bundles, key=_ticket_num_key):
            if b not in holders:
                warns.append(f"bundles: bundle record {safe_label(b)} is in no lane record's `bundles:` — "
                             f"it is drawn as its own lane after the last one")
        # T-1580: a lane record that keeps no bundle record (`bundles: []`, only skipped ids, or only
        # bundles an earlier lane record keeps) draws no lane — named, so the gap in lane order is never silent
        for lr in lane_recs:
            if not any(b in bundles and holders[b][0] == lr["id"] for b in lr["bundles"]):
                warns.append(f"bundles: {safe_label(lr['id'])} holds no bundle record of {safe_label(str(v))} — "
                             f"it draws no lane, and the lanes after it are numbered without it; "
                             f"list its bundles or drop it")
    return warns


def carried_entry_warnings(trows):
    """T-1543: each `carried:` entry is `<from-version> <when> <YYYY-MM-DD> <ground>` (design §2);
    `intake` writes no ground, so `none`. Takes the scan_tickets rows."""
    warns = []
    for r in sorted(trows, key=lambda r: _ticket_num_key(r["id"])):
        for e in r.get("carried") or []:
            m = _CARRIED_RE.match(e.strip())
            ok = bool(m)
            if ok:
                try:
                    datetime.strptime(e.split()[2], "%Y-%m-%d")
                except ValueError:
                    ok = False
            if not ok or (m.group(1) == "intake" and m.group(2) != "none"):
                warns.append(f"carried: {safe_label(r['id'])} entry {safe_label(repr(e))} is not "
                             f"`<from-version> <intake|gate-met|ship-entry> <YYYY-MM-DD> "
                             f"<none|dependency|double-move|observation>` (intake takes `none`)")
    return warns


def jatturi_lookalike_doctor_warnings(trows):
    """T-1518: a `lane:` value that holds 자투리 but is not the 자투리 record under the one judge
    (prdt_lanes.is_jatturi_record) reads as a gate lane named by that text — named here, so a
    line meant as 자투리 is never a silent gate. Takes the scan_tickets rows."""
    tickets = {r["id"]: (r, None) for r in trows if r.get("status") in ("open", "done")}
    return [f"lane: {safe_label(t)} has lane value {safe_label(repr(v))}, which holds 자투리 but is "
            f"not the 자투리 record — it counts as a gate lane; write `lane: 자투리` alone"
            for t, v in sorted(jatturi_lookalike_warnings(tickets), key=lambda x: _ticket_num_key(x[0]))]


def lane_unassigned_doctor_warnings(root):
    """T-1608: an open version ticket in no lane (a gate lane exists) and not in the 자투리 record —
    named by id per product line, so a forgotten placement is never silent. Same computation as
    `prdt schedule` (`unassigned`)."""
    out = []
    try:
        lines = [None] + list(project_line_names(root))
    except Exception:
        lines = [None]
    for ln in lines:
        try:
            s = compute_schedule(root, line=ln)
        except Exception:
            continue
        for t in s.get("unassigned") or []:
            out.append(f"lane: 레인 미배정 {safe_label(t)} ({safe_label(str(s.get('version')))}) — in no lane record "
                       f"and not in the 자투리 record; put it in one")
    return out


def cross_product_ticket_warnings(root, rows):
    """T-1588 (diagnosis v1.17 §3.3 C4) — a project of two or more products only: a ticket
    in another product's folder, named by id. (1) A per-product id `T-<PREFIX>-<n>` (T-1298)
    whose prefix `.prdt/config.json ticket_prefixes` records for a product other than the
    folder's. (2) An OPEN ticket whose `also:` names another product — a shared ticket
    lives in the shipping product's folder (T-1104), so it is listed for the PO to judge,
    with the folder a ticket of that product alone moves to. The shared backlog
    (`docs/_shared/tickets/`) has no product and is skipped. Over the scan_tickets rows."""
    added = list(project_line_names(root))
    if not added:
        return []
    home = product_dir_name(_resource_project_slug(root))
    cfg = read_json(Path(root) / ".prdt" / "config.json")
    tp = cfg.get("ticket_prefixes") if isinstance(cfg, dict) else None
    owner = {v: k for k, v in (tp.items() if isinstance(tp, dict) else ())
             if isinstance(v, str) and TICKET_PREFIX_RE.match(v) and k in [home] + added}
    shared = (shared_docs_dir(root) / "tickets").relative_to(root).as_posix() + "/"
    out = []
    for r in sorted(rows, key=lambda r: (r.get("path") or "", r.get("id") or "")):
        rel, tid = r.get("path") or "", r.get("id") or ""
        if docs_layout(root) == "product" and rel.startswith(shared):
            continue
        folder = split_line_id(r.get("version"))[0] or home
        where = rel.rsplit("/", 1)[0] + "/"
        m = re.match(r"\AT-([A-Z]+)-[0-9]+\Z", tid)
        named = owner.get(m.group(1)) if m else None
        if named and named != folder:
            out.append(f"ticket {safe_label(tid)} sits in {safe_label(where)} — its id names {safe_label(named)}")
            continue
        others = [a for a in (r.get("also") or []) if a != folder]
        if r.get("status") == "open" and others:
            o = others[0]
            dest = tickets_version_dir(root, join_line_id(None if o == home else o, "backlog")).parent
            try:
                dest_s = dest.relative_to(root).as_posix() + "/"
            except ValueError:
                dest_s = str(dest)
            out.append(f"ticket {safe_label(tid)} sits in {safe_label(where)} — also: "
                       f"[{', '.join(safe_label(a) for a in others)}]; {safe_label(o)}'s work alone → "
                       f"move it to {safe_label(dest_s)}")
    return out


def duplicate_ticket_id_warnings(tickets):
    """Standard doctor warnings — non-blocking, never a gate.

    contracts §Tickets declares `id` a global counter — "`T-NNN` unique across ALL
    ticket dirs" — and until T-551 nothing verified it, so the claim held only on
    paper. Measured 2026-09-01: 0 duplicates across ~1420 tickets in the real
    projects. This does not repair a break; it makes a declared invariant checkable,
    which is why the evidence for it lives in a fixture and not in a silent pass.

    What a violation costs, silently: `prdt tickets --link` and every other id
    lookup resolve through an id-keyed map, so which of the colliding files they
    mean is undefined (last writer wins), and the row that loses is invisible to
    every check reading that map.

    Takes the scan_tickets ROW sequence, never that map. Keyed by the row `id` —
    the key resolution itself uses — so two files collide here whenever their ids
    collide, including when only the FRONTMATTER id does and the filenames differ.

    This is the only place doctor speaks about duplicate ids. The feature seam
    (T-548/T-549) reads the same rows for a different question and stays silent
    about them; prdt-doctor-feature-seam.test.ts pins that separation from the
    seam's side, prdt-doctor-duplicate-ticket-id.test.ts from this side."""
    by_id = {}
    for r in tickets:
        by_id.setdefault(r["id"], []).append(r["path"])
    warns = []
    for tid in sorted(by_id):
        paths = sorted(by_id[tid])
        if len(paths) < 2:
            continue
        # every carrier is named, never a count with an example: the repair is a
        # renumber, and you cannot renumber the files you were not told about.
        warns.append(f"ticket: duplicate id {tid} — {len(paths)} files carry it: "
                     f"{', '.join(paths)} — ids are unique across ALL ticket dirs "
                     f"(contracts §Tickets), so which file an id resolves to is "
                     f"undefined; renumber all but one to a fresh T-NNN")
    return warns


def ticket_frame_warnings(root, tickets):
    """T-685 acceptance: `prdt doctor` reports frame violations for tickets
    created on/after `TICKET_FRAME_LANDING_DATE` by calling `fmt_ticket_body`
    — the SAME transform `tickets fmt`/`fmt --check` read, so this can never
    drift from what `fmt --check` would itself say about the same file.
    Advisory (T-572 ②), never a mismatch the verdict counts: a frame violation
    is a body a person can `prdt tickets fmt` in place, not prdt's own
    discipline↔execution disagreeing with itself, and the annex is explicit
    that binding is only prospective — "an older ticket keeps its headings as
    written" — so a pre-landing ticket is skipped here exactly as `fmt` skips
    it, in total silence (no line at all, not even a skipped-note): older
    tickets were never promised to conform. A ticket whose `created` is
    missing or not a plain `YYYY-MM-DD` string is a DIFFERENT case, never
    silently folded into "pre-landing" (T-715: coercing it to "" sorted
    before every real date and took the skip above with no warning at all) —
    it is checked against the frame like a current ticket, plus its own
    warning line for the bad `created`."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        created_raw = r.get("created")
        created_valid = isinstance(created_raw, str) and bool(TICKET_CREATED_DATE_RE.match(created_raw))
        if created_valid and created_raw < TICKET_FRAME_LANDING_DATE:
            continue
        path = root / r["path"]
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        _header, body = split_ticket_header_body(text)
        _new_body, violations = fmt_ticket_body(body, r.get("type"), r.get("status"))
        if not created_valid:
            violations = list(violations) + [f"created is missing or malformed ({created_raw!r})"]
        for v in violations:
            warns.append(f"ticket frame: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def effect_check_warnings(root, tickets):
    """T-1440: advisory — a closed discipline/hook/override ticket with no valid replay line
    (`effect_report`, the lines `tickets fmt --check` prints)."""
    warns, due = [], []
    for r in sorted(tickets, key=lambda r: r["id"]):
        path = root / r["path"]
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        fm, _ = parse_frontmatter_text(text)
        if fm.get("status") != "done":
            continue
        due.append((r, fm, text))
    # T-1526 R2: one git log pass for every ticket the date rule binds
    scopes = effect_scopes(root, [r["id"] for r, fm, _t in due if effect_check_due(fm)])
    for r, fm, text in due:
        _header, body = split_ticket_header_body(text)
        probs, notes = effect_report(root, fm, body, r["id"], scopes)
        for v in probs + notes:
            warns.append(f"effect check: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def decision_place_warnings(root, tickets):
    """T-1497: advisory — a `type: decision` ticket whose `place:` is outside the closed list
    (`TICKET_PLACES`). A misspelt place would let the Build-entry or deploy gate miss the ticket."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        if r.get("type") != "decision":
            continue
        fm, _ = parse_frontmatter(root / r["path"])
        for v in ticket_place_problems(fm):
            warns.append(f"decision place: {r['id']} ({r['path']}): {v}")
    return Advisory(warns)


def decision_outcome_key_warnings(root, tickets):
    """T-1258 (L1 I2): advisory — a `type: decision` ticket closed (`status: done`)
    and created on/after TICKET_DECISION_OUTCOME_LANDING_DATE whose `outcome`
    lacks any of `### why` · `### how` · `### module` · `### what`. Older
    decisions and open ones are silent; never verdict-changing (a decision is
    a record a person completes, not a discipline↔execution mismatch)."""
    warns = []
    for r in sorted(tickets, key=lambda r: r["id"]):
        if r.get("type") != "decision" or r.get("status") != "done":
            continue
        created_raw = r.get("created")
        if not (isinstance(created_raw, str) and TICKET_CREATED_DATE_RE.match(created_raw)) \
                or created_raw < TICKET_DECISION_OUTCOME_LANDING_DATE:
            continue
        try:
            text = (root / r["path"]).read_text(encoding="utf-8")
        except OSError:
            continue
        _header, body = split_ticket_header_body(text)
        outcome = "".join(fmt_ticket_body(body, "decision", "done")[0]
                          .split("## outcome\n", 1)[1:2]).split("\n## ", 1)[0]
        have = set(_DECISION_OUTCOME_HEADING_RE.findall(outcome))
        missing = [k for k in TICKET_DECISION_OUTCOME_KEYS if k not in have]
        if missing:
            warns.append(f"decision outcome: {r['id']} ({r['path']}): `outcome` lacks "
                         + " · ".join(f"### {k}" for k in missing))
    return Advisory(warns)


# ── doctor: PRD layout — one file per closed version (T-657) ──────────────────
#
# ONE definition of a version id, and both readers use it: this regex and the
# GUI's `VERSION_RE` in packages/gui/src/lib/historyData.ts are the same
# pattern. They were NOT, until T-657's QA pass measured the split (2026-09-22):
# the CLI required at least one dot (`^v\d+(?:\.\d+)+$`) while the GUI did not,
# so a round named `v1` — the shape ntf-pm actually has — was illegal to one
# reader and ordinary to the other. Worse, the CLI was wrong in BOTH directions
# at once: it called a correct `versions/v1.md` stub an illegal file, and the
# ticket-dir scan gated on the same pattern, so `docs/tickets/v1/` with no
# version file was reported by nobody.
#
# User decision 2026-09-22, verbatim: "a. 인정하고 v1.0.0으로 간주하면되는거아닌가?
# 1.1은 1.1.0으로 간주하고." — a dotless or one-dot id is ACCEPTED, and compare ·
# sort · identity fill the missing components with zero. Names on disk stay
# exactly as written: nothing here renames a file or a directory.
#
# Bounded at THREE components, `{0,2}` rather than `*`: major · minor · patch is
# the whole ladder contracts §Fixed paths (Tickets row) and its annex §Version id
# define, so `v1.2.3.4` names no round. The bound is the narrower of the two
# readers on purpose — code and contract text then say exactly the same thing,
# and a fourth component is reported rather than quietly accepted as a version.
# re.ASCII (T-1082 QA): `\d` alone also takes Unicode digits — `v١` passed,
# became a ticket dir and canonicalized to (1,), aliasing `v1`.


PRD_VERSION_FILE_RE = re.compile(r"^v\d+(?:\.\d+){0,2}\.md$", re.ASCII)


# ── release lines (T-960 · T-946 = B · T-951 = A) ───────────────────────────
# One project may hold several release lines. The home line (the project slug)
# keeps every path, heading and id exactly as before; an added line, declared in
# `.prdt/config.json` `lines`, prefixes `<line>/` to its version id wherever one
# stands (`ntf-archive/v1.2`), and heads its PRD section `## <line> v<N>.<m>`.
# No `lines` → a single-line project, byte-identical to before
# (docs/artifacts/v1.13/release-lines.md §1–§6).
# `\Z`, not `$` (T-1082): `$` also matches before a trailing newline, which let
# `android\n` through as a line name and split doctor lines in two.






def migrate_lines_to_products(root):
    """T-1108 ⑦: `.prdt/config.json` `lines` and `.prdt/po-state.json` `lines`
    become `products`, once. NOT called from main() or any read: the rewrite runs
    only as the config step of `prdt layout migrate --apply` (T-1103 wires it;
    that code is not on this branch). Every reader accepts both keys meanwhile. A file that already has `products` is left alone
    (readers prefer it); a file with neither is untouched. Returns the files
    rewritten. Written through `state_write` (the link-refusing writer for `.prdt/**`)."""
    done = []
    for name in ("config.json", "po-state.json"):
        path = Path(root) / ".prdt" / name
        try:
            if path.is_symlink() or not path.is_file():
                continue
            d = read_json(path)
            if not isinstance(d, dict) or "lines" not in d:
                continue
            if "products" in d:
                continue
            renamed = {("products" if k == "lines" else k): v for k, v in d.items()}
            state_write(root, path, json.dumps(renamed, indent=2, ensure_ascii=False) + "\n", create_dirs=False)
            done.append(name)
        except (OSError, StateLinkError):
            continue
    return done






def project_declares_lines(root):
    """True when `.prdt/config.json` carries a `lines` key at all — the switch
    for every line-only check, so a single-line project's doctor output keeps
    its check count."""
    cfg = read_json(Path(root) / ".prdt" / "config.json") if root else None
    return isinstance(cfg, dict) and ("products" in cfg or "lines" in cfg)


def line_config_warnings(root):
    slug, raw = _line_config_entries(root)
    if raw is None:
        return []
    if not isinstance(raw, list):
        return ["products: `.prdt/config.json` `products` is not a list — every added product is ignored"]
    warns, seen = [], set()
    for i, e in enumerate(raw):
        name = e.get("name") if isinstance(e, dict) else None
        if not isinstance(name, str):
            warns.append(f"products: entry {i} in .prdt/config.json has no string `name` — ignored")
            continue
        lab = safe_label(name)
        if not LINE_NAME_RE.match(name):
            warns.append(f"products: `{lab}` is not a legal product name — kebab-case, never `v<digit>…` "
                         f"or `backlog` (contracts/fixed-paths.md); ignored")
        elif name in PRODUCT_RESERVED_NAMES:
            warns.append(f"products: `{lab}` is a layout-reserved folder name ({', '.join(PRODUCT_RESERVED_NAMES)}) "
                         f"— pick another name; ignored")
        elif name == slug:
            warns.append(f"products: `{lab}` is the project slug — the first product is never listed in "
                         f"`products`; ignored")
        elif name in seen:
            warns.append(f"products: `{lab}` is declared twice — the second entry is ignored")
        seen.add(name)
    return warns










def ticket_line(root, row_version):
    """The line a ticket row belongs to — the `<line>/` dir it sits in; None = home."""
    return split_line_id(row_version)[0]




def prd_line_layout_warnings(root, st):
    """contracts/fixed-paths.md, per ADDED line (the home line is
    `prd_layout_warnings`): PRD.md carries that line's ONE open
    `## <line> v<N>.<m>` section; a closed one lives at
    `docs/prd/versions/<line>/v<N>.<m>.md` (section or one-line stub); a ticket
    dir `docs/tickets/<line>/v<N>.<m>/` below the open round has that file."""
    root = Path(root)
    lines = project_line_names(root)
    if not lines:
        return []
    if docs_layout(root) == "product":
        # T-1218: product layout — each added product keeps its own docs/<p>/prd/ and
        # docs/<p>/tickets/, the same shape as the first product's: the one check
        # `prd_layout_warnings` runs on it, against that product's po-state view.
        prods = set(project_products(root))
        warns = []
        for ln_name in lines:
            if ln_name in prods:
                warns += prd_layout_warnings(root, _line_st(st, ln_name), product=ln_name)
        return warns
    prd_md = docs_path(root, "prd", line_product(root)) / "PRD.md"
    try:
        text = prd_md.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        text = None
    heads = _prd_line_headings(text, lines) if text is not None else []
    warns = []
    for ln_name in lines:
        lab = safe_label(ln_name)
        _, vid, _ = line_state(st, ln_name)
        open_v = split_line_id(vid)[1] if vid else None
        open_key = _version_id_canon(open_v) if open_v else None
        vdir = root / "docs" / "prd" / "versions" / ln_name
        on_disk = {}
        if vdir.is_dir():
            for f in sorted(vdir.glob("*.md")):
                k = _version_id_canon(f.stem) if PRD_VERSION_FILE_RE.match(f.name) else None
                if k is None:
                    warns.append(f"prd: docs/prd/versions/{lab}/{f.name} is not a version file — "
                                 f"only v<N>.<m>.md files live there (contracts/fixed-paths.md)")
                    continue
                on_disk.setdefault(k, f)
                try:
                    body = f.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    continue
                fh = _prd_line_headings(body, lines)
                if not fh:
                    if _prd_version_file_kind(body) != "stub":
                        warns.append(f"prd: docs/prd/versions/{lab}/{f.name} is neither a "
                                     f"`## {lab} {f.stem}` section nor a one-line stub")
                    continue
                fl, fv, fln = fh[0]
                if fl != ln_name or _version_id_canon(fv) != k or fln != 1:
                    warns.append(f"prd: docs/prd/versions/{lab}/{f.name} must open with "
                                 f"`## {lab} {f.stem}` on line 1 — the file is that block and nothing else")
        mine = [(v, ln) for l, v, ln in heads if l == ln_name]
        seen_open = 0
        for v, ln in mine:
            if open_key is not None and _version_id_canon(v) == open_key:
                seen_open += 1
                if seen_open > 1:
                    warns.append(f"prd: docs/prd/PRD.md:{ln} repeats the open section `## {lab} {v}` — "
                                 f"the working file carries it once (contracts §Fixed paths)")
                continue
            if open_key is None and len(mine) == 1:
                continue
            warns.append(f"prd: closed section `## {lab} {v}` found in docs/prd/PRD.md:{ln} — the "
                         f"working file is the standing head + the ONE open section per product, which "
                         f"`.prdt/po-state.json` names as `{vid or '-'}`; its home is "
                         f"docs/prd/versions/{lab}/{v}.md, moved byte-identical")
        tdir = root / "docs" / "tickets" / ln_name
        if tdir.is_dir():
            current = {k for k in (_version_id_canon(v) for v, _ in mine) if k is not None}
            if open_key is not None:
                current.add(open_key)
            ceiling = max(current) if current else None
            for d in sorted(tdir.iterdir()):
                if not d.is_dir() or not PRD_VERSION_FILE_RE.match(d.name + ".md"):
                    continue
                k = _version_id_canon(d.name)
                if k is None or k in current or k in on_disk:
                    continue
                if ceiling is not None and k >= ceiling:
                    continue
                warns.append(f"prd: docs/tickets/{lab}/{d.name}/ has no "
                             f"docs/prd/versions/{lab}/{d.name}.md — a closed round's section, or a "
                             f"one-line `no PRD section — <decision>` stub (contracts/fixed-paths.md §PRD)")
    return warns


def _resource_line(root):
    """The product a resource marker is held for: the folder of po-state's
    current ticket, else `current_task.product` (pre-v1.14 `line`), else the
    first product (the slug). None in a single-product project — its marker
    keeps today's shape. T-1610: a current ticket id under two products exits
    with `ticket_product`'s refusal (both files named) — no marker."""
    prods = project_products(root) if root else []
    names = project_line_names(root) if root else []
    if not names and len(prods) < 2:
        return None
    slug = _resource_project_slug(root)
    known = set(names) | set(prods[1:])
    st = read_json(Path(root) / ".prdt" / "po-state.json") or {}
    ct = st.get("current_task") if isinstance(st, dict) else None
    if isinstance(ct, dict):
        tid = ct.get("ticket_id")
        if isinstance(tid, str) and re.match(r"^T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+$", tid):
            if prods:
                _tp, tperr = ticket_product(root, tid)   # T-1610: an id under two products is refused, never guessed
                if tperr:
                    sys.exit(f"prdt resource: {tperr} — no marker written")
                for prod, tdir in product_docs_dirs(root, "tickets"):
                    if prod is not None and (any(tdir.glob(f"*/{tid}.md")) or (tdir / f"{tid}.md").exists()):
                        return slug if prod == prods[0] else prod
            else:
                for p in (Path(root) / "docs" / "tickets").glob(f"*/*/{tid}.md"):
                    if p.parent.parent.name in names:
                        return p.parent.parent.name
                if any((Path(root) / "docs" / "tickets").glob(f"*/{tid}.md")):
                    return slug
        for key in ("product", "line"):
            if ct.get(key) in known:
                return ct[key]
    return slug


def _resource_product(root):
    """The `product=` a marker carries: `_resource_line` unless it is the first
    product (T-955 rule — the first product's marker keeps today's shape)."""
    p = _resource_line(root)
    if p is None or p == _resource_project_slug(root):
        return None
    prods = project_products(root) if root else []
    return None if prods and p == prods[0] else p








def _is_document_snapshot(text, heads):
    """True for a whole-document snapshot from the regime that predates version
    sections — the one shape under `versions/` that is legal as its own regime
    left it (contracts/fixed-paths.md §PRD).

    Two conditions, and the file must meet BOTH: it carries NO `## v` heading,
    and its title H1 stands at the head of the document — after frontmatter,
    past blank lines and a leading blockquote banner, and outside any fence.

    Narrowed here from `any(l.startswith("# ") for l in lines)` (T-657 QA,
    measured 2026-09-22), which read one `# ` ANYWHERE as "snapshot" and so
    switched off every other rule in the file. Three measured pairs, identical
    but for an added H1: junk above the heading → caught, +H1 → silent; the
    same section twice in one file → caught, +H1 → silent; a malformed stub →
    caught, +H1 → silent. A `# comment` inside a ```sh block did it with no
    intent at all.

    The leading-blockquote tolerance is not a hedge: `docs/prd/versions/v0.4.md`
    — the genuine pre-sections snapshot this project is required to keep silent
    — opens with a `> **[버전 스냅샷 — v0.4]**` banner and carries its H1 on
    line 3. A banner above the title is how that regime wrote a snapshot, so
    the rule names it; anything else above the title is content, and content
    above the title means the file is not a snapshot."""
    if heads:
        return False
    lines = text.split("\n")
    i = 0
    if lines and lines[0].strip() == "---":
        j = 1
        while j < len(lines) and lines[j].strip() != "---":
            j += 1
        if j < len(lines):
            i = j + 1
    for line in lines[i:]:
        s = line.strip()
        if not s or s.startswith(">"):
            continue
        return line.startswith("# ")
    return False


def _prd_version_file_kind(text):
    """What a `docs/prd/versions/` file RECORDS about its round, as one word:

    `section` — it carries a `## v` heading (well-formed or not: shape findings
    are the per-file loop's business, not this one's) · `stub` — the one-line
    registered absence, no `## ` heading · `snapshot` — the whole-document
    snapshot the pre-sections regime left · `other` — none of those, an
    unreadable file (`text` None) included.

    Exists because "a file for that round is on disk" is not one fact but two
    (T-657 re-grill, 2026-09-22): a section there makes a second copy elsewhere
    a leftover copy, while a stub there makes it a contradiction — and the
    remedies are opposites, one of them destroying the only copy of a section
    when named against the wrong shape. The stub rule lives here ONLY; the
    per-file loop reads it from here so the two cannot drift."""
    if text is None:
        return "other"
    heads = _prd_version_headings(text)
    if heads:
        return "section"
    if _is_document_snapshot(text, heads):
        return "snapshot"
    body = [l for l in text.split("\n") if l.strip()]
    if len(body) == 1 and not body[0].startswith("## "):
        return "stub"
    return "other"


def prd_layout_warnings(root, st, product=None):
    """A discipline↔execution check (FAMILY_DE): what the contract says the PRD
    tree looks like, against what is on disk.

    contracts §Fixed paths (T-657): `docs/prd/PRD.md` = the standing head + the
    ONE open `## v<N>.<m>` section; every closed section is the ENTIRE body of
    `docs/prd/versions/v<N>.<m>.md` (heading on line 1, nothing above it); a
    round that wrote no section has a one-line stub at that path carrying no
    `## ` heading; a whole-document snapshot from the regime that predates
    sections stays as that regime left it.

    Registered under FAMILY_DE, not FAMILY_PROJECT (T-657 QA, 2026-09-22): the
    ticket's acceptance says "a check FAILS when a closed version section is
    found anywhere other than its per-version file", and only this family's
    findings reach `violations=` on the verdict line — a project-family finding
    prints a ⚠ and leaves the tail reading `violations=0`, which is how a
    5-warning fixture passed. Every line this check emits compares disk against
    a sentence in contracts §Fixed paths, which is this family's question.

    WHICH section is the open one comes from `.prdt/po-state.json` — not from
    counting headings. Counting was the pre-QA rule and it was silent on the
    two shapes a migration actually fails in (both reproduced with the real CLI
    on 2026-09-22): the ONE section left in PRD.md is the closed one, and a
    section COPIED to its own file but never deleted from PRD.md. Neither
    changes the count from 1, and both leave the closed record in two places at
    once. With no readable version in po-state the check falls back to the
    count — the weaker rule is still better than silence.

    Observed before this check existed: ntf-pm's PRD.md held two `## v`
    sections for 8 days with no tool saying so (measured 2026-09-18), and this
    project's history.md lump hid that three ticket dirs had no PRD section at
    all. Both PRE-migration shapes fire here — the lump and the multi-section
    PRD.md — so an unmigrated project learns it from the tool, not from a
    person reading the file.

    Reads: PRD.md's sections against the open version (and, for the open one,
    whether versions/ already holds a file for that round) · every other
    docs/prd/**/*.md for a `## v` heading outside its own file · each versions/
    file's shape · two versions/ files naming one round · ticket dirs of rounds
    up to the current one that have no version file. Silent on a ticket dir ABOVE the current version — a roadmap
    dir is legal (contracts §Fixed paths, Tickets row) — and on the current
    round itself, whose section is the open one in PRD.md (or not yet written
    between close and Define)."""
    root = Path(root)
    # T-1214: the first product (`st` top level) unless `product` names an added one,
    # whose `st` is then that product's view (`_line_st`).
    home = line_product(root, product)
    prd_dir = docs_path(root, "prd", home)
    prd_md = prd_dir / "PRD.md"
    vdir = prd_dir / "versions"
    warns = []

    def rel(p):
        return str(p.relative_to(root))

    # T-1218: messages carry the real path of THIS product's versions/ — an As-Is
    # `docs/prd/versions/` would be rewritten to the current product by `docs_msg`.
    vrel = rel(vdir)

    def read(p):
        try:
            return p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None

    # Every version file already on disk, keyed canonically — so `versions/v1.md`
    # answers for a `## v1.0` section and for `docs/tickets/v1.0/`, and the
    # round is looked up by the version it NAMES rather than by a filename
    # spelling. Names on disk are never rewritten to match. A key holds EVERY
    # file that canonicalizes onto it, because two of them is itself a finding
    # (next block); the first in sorted order answers "where does this round live".
    on_disk = {}
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if not PRD_VERSION_FILE_RE.match(f.name):
                continue
            k = _version_id_canon(f.stem)
            if k is not None:
                on_disk.setdefault(k, []).append(f)

    # One round, exactly one file (T-657 re-grill, 2026-09-22): `versions/v1.md`
    # and `versions/v1.0.md` both holding `## v1` was silent — and silent still
    # when the two bodies DIFFERED, which leaves the immutable record of a
    # closed round ambiguous with nothing saying so. `setdefault(k, f)` was the
    # cause: the second file was never compared against the first.
    for k, files in sorted(on_disk.items()):
        if len(files) < 2:
            continue
        vid = "v" + ".".join(str(n) for n in k)
        bodies = [read(f) for f in files]
        if any(b is None for b in bodies):
            verdict = "one of them cannot be read, so which is the record cannot be judged here"
        elif len(set(bodies)) == 1:
            verdict = "their bodies are byte-identical — keep one and delete the rest"
        else:
            verdict = ("their bodies DIFFER, so the round's immutable record is ambiguous — keep "
                       "the one the close wrote and delete the rest")
        warns.append(f"prd: {', '.join(rel(f) for f in files)} name the same round `{vid}` — a "
                     f"round has exactly ONE file (contracts §Fixed paths); {verdict}")

    def found_phrase(have):
        """What the file that ALREADY exists for a round records about it — the
        half of a finding that decides whether a `## v` section elsewhere is a
        copy or a contradiction. Returns (kind, phrase)."""
        kind = _prd_version_file_kind(read(have))
        if kind == "section":
            return kind, f"{rel(have)} already holds that round's section"
        if kind == "stub":
            return kind, (f"{rel(have)} is the one-line stub registering that round as having "
                          f"written NO PRD section")
        if kind == "snapshot":
            return kind, f"{rel(have)} holds a whole-document snapshot of that round"
        return kind, f"{rel(have)} is that round's file and is neither a section nor a stub"

    def home_clause(v, here):
        """Where `## v` belongs, and — when a file for that round already
        exists — WHICH of two shapes this is. A section in that file makes this
        one a leftover copy (the close copied instead of moving); anything else
        there — a stub above all — makes the two records contradict: the file
        says the round wrote no section, and here one is. The remedies differ,
        and naming the copy remedy against a stub cost the only copy of a
        section (T-657 re-grill, 2026-09-22): "delete it once the two agree
        byte for byte" can never come true against a one-line stub, and a
        literal reader deletes anyway."""
        k = _version_id_canon(v)
        files = on_disk.get(k) if k is not None else None
        have = files[0] if files else None
        if have is not None and rel(have) != here:
            kind, phrase = found_phrase(have)
            if kind == "section":
                return (f"{rel(have)} already holds that round — a close MOVES the section, so this "
                        f"one is a leftover copy: delete it from {here} once the two agree byte for byte")
            return (f"{phrase}, so the two records contradict — settle it at that path: if this IS "
                    f"the round's section, it becomes the ENTIRE body of {rel(have)}, moved there "
                    f"byte-identical over what the file holds now; if {rel(have)} is right, {here} "
                    f"is not where that round is recorded")
        return (f"its home is {vrel}/{v}.md, the ENTIRE body of that file "
                f"(contracts §Fixed paths); move it byte-identical")

    pv = st.get("version") if isinstance(st, dict) else None
    open_id = pv.strip() if isinstance(pv, str) and pv.strip() else None
    open_key = _version_id_canon(open_id) if open_id else None

    one_open = " per product" if project_line_names(root) else ""
    prd_section_ids = []
    text = read(prd_md) if prd_md.is_file() else None
    if text is not None:
        heads = _prd_version_headings(text)
        prd_section_ids = [v for v, _ in heads]
        if open_key is not None:
            seen_open = 0
            for v, ln in heads:
                if _version_id_canon(v) == open_key:
                    seen_open += 1
                    if seen_open > 1:
                        warns.append(f"prd: {rel(prd_md)}:{ln} repeats the open section `## {v}` — "
                                     f"the working file carries it once (contracts §Fixed paths)")
                    elif open_key in on_disk:
                        # The mirror of the copy-not-move shape, silent before
                        # this branch (T-657 re-grill, 2026-09-22): versions/ is
                        # the CLOSED record, written at close by MOVING the
                        # section out of the working file, so a file there for
                        # a round whose section is still open in PRD.md is one
                        # round recorded twice. Keyed on the round being in
                        # BOTH places on purpose: between close and Define,
                        # po-state still names the round just closed while
                        # PRD.md no longer carries it — legal, and silent here.
                        _, phrase = found_phrase(on_disk[open_key][0])
                        warns.append(f"prd: `## {v}` is the OPEN section in {rel(prd_md)}:{ln} and "
                                     f"{phrase} — {vrel}/ is the CLOSED record, written at "
                                     f"close by MOVING the section out of the working file; while the "
                                     f"round is open it lives in {rel(prd_md)} alone (contracts §Fixed paths)")
                    continue
                warns.append(f"prd: closed section `## {v}` found in {rel(prd_md)}:{ln} — the working "
                             f"file is the standing head + the ONE open section{one_open}, which "
                             f"`.prdt/po-state.json` names as `{safe_label(open_id)}`; {home_clause(v, rel(prd_md))}")
        elif len(heads) > 1:
            # No readable open version: the count is all that is left to judge on.
            warns.append(f"prd: {rel(prd_md)} holds {len(heads)} `## v` sections "
                         f"({', '.join(prd_section_ids)}) — the working file is the standing head "
                         f"+ ONE open version section; move each closed one byte-identical to "
                         f"its own {vrel}/v<N>.<m>.md (contracts §Fixed paths)")

    declared_lines = set(project_line_names(root))
    for p in (sorted(prd_dir.rglob("*.md")) if prd_dir.is_dir() else []):
        if p == prd_md:
            continue
        if p.parent.parent == vdir and p.parent.name in declared_lines:
            continue  # an added line's closed files: `prd_line_layout_warnings` owns them
        text = read(p)
        if text is None:
            continue
        here = rel(p)
        heads = _prd_version_headings(text)
        in_vdir = p.parent == vdir
        own = p.stem if in_vdir and PRD_VERSION_FILE_RE.match(p.name) else None
        own_key = _version_id_canon(own) if own else None
        if in_vdir and own is None:
            why = ("a resolver takes the FIRST match over docs/prd/PRD.md · docs/PRD.md · "
                   "PRD.md, so a PRD.md here can be served as the current PRD with no error"
                   if p.name == "PRD.md" else
                   "only v<N>.<m>.md version files live here (contracts/fixed-paths.md §PRD)")
            warns.append(f"prd: {here} is not a version file — {why}")
        if own is None:
            # history.md, a stray note, a misnamed file: every closed section it
            # holds is named with the one path it belongs on.
            for v, ln in heads:
                warns.append(f"prd: closed section `## {v}` found in {here}:{ln} — {home_clause(v, here)}")
            continue
        if _is_document_snapshot(text, heads):
            # whole-document snapshot (pre-section regime): legal as left.
            continue
        if heads:
            first_v, first_ln = heads[0]
            if _version_id_canon(first_v) != own_key:
                warns.append(f"prd: {here} opens with `## {first_v}` — a version file holds its "
                             f"own `## {own}` block and nothing else; `## {first_v}` belongs in "
                             f"{vrel}/{first_v}.md")
            elif first_ln != 1:
                warns.append(f"prd: {here} has {first_ln - 1} line(s) above its `## {own}` heading "
                             f"— the file is that block and nothing else (no frontmatter, no head)")
            for v, ln in heads[1:]:
                warns.append(f"prd: {here}:{ln} carries a second section `## {v}` — one version "
                             f"per file; `## {v}` belongs in {vrel}/{v}.md")
            continue
        # no `## v` heading and not a snapshot → a registered-absence stub:
        # ONE line, no `## ` (the rule itself: `_prd_version_file_kind`).
        if _prd_version_file_kind(text) != "stub":
            warns.append(f"prd: {here} is neither a `## {own}` section nor a stub — a registered "
                         f"absence is ONE line (`no PRD section — <decision>`) with no `## ` heading; "
                         f"a section starts with `## {own}` on line 1")

    # Rounds with tickets and no PRD record — the gap the lump hid.
    tdir = docs_path(root, "tickets", home)
    if tdir.is_dir():
        current = {k for k in (_version_id_canon(v) for v in prd_section_ids) if k is not None}
        if open_key is not None:
            current.add(open_key)
        ceiling = max(current) if current else None
        for d in sorted(tdir.iterdir()):
            if not d.is_dir() or not PRD_VERSION_FILE_RE.match(d.name + ".md"):
                continue
            k = _version_id_canon(d.name)
            if k is None or k in current or k in on_disk:
                continue
            if ceiling is not None and k >= ceiling:
                continue
            warns.append(f"prd: {rel(d)}/ has no {vrel}/{d.name}.md — a closed round's "
                         f"`## {d.name}` section, or a one-line `no PRD section — <decision>` stub "
                         f"when the round was tickets-only (contracts/fixed-paths.md §PRD)")
    return warns


# ── doctor: check roster · declared family · verdict line (T-560) ─────────────
#
# v1.8's acceptance bar is a single number — `prdt doctor` judges "0
# discipline↔execution mismatches" — and until this slice the tool could not
# produce it. `cmd_doctor` printed a flat warning list and a total; the split
# into families was done by a PO reading 27 lines. So the bar itself stood in
# the failure class this round exists to close (T-500 · T-507 · T-519 · T-521 ·
# T-532 were each an instance): a 0 that cannot tell "found nothing" from
# "nobody looked".
#
# Three properties, and where each lives:
#
#  1. Membership is DECLARED, never inferred. Every check is registered in the
#     roster inside `cmd_doctor` with a family constant, and nothing here ever
#     reads the TEXT a check emits. Post-hoc regex over printed warnings was
#     ruled out by name in the ticket, with cause: T-525 and T-566/R4 each
#     measured a check that silently misfiled itself the moment a message was
#     reworded. A registration whose family is not in `DOCTOR_FAMILIES` is
#     reported — `unclassified=` on the verdict line plus a line naming the
#     check — never quietly filed under neither family. That is what makes the
#     next person to add a check without declaring one find out.
#  2. "The check ran" and "the check found nothing" are different facts. A
#     check returns `Skipped` when a precondition is absent (no install mirror,
#     no repo checkout nearby, an explicit dev env override), and a skipped
#     check is counted apart from the violations — its blindness can never be
#     spent as evidence of health. This is the entire reason the ticket exists.
#  3. `no-evidence` is the third state of the verdict, not a standing warning.
#     T-564 was right that a check which looked and established nothing must
#     not be silent (that silence was byte-identical to a correct clean read).
#     But as a ⚠ line it charged every correctly-behaving local-merge repo a
#     permanent no-action warning, and T-523 priced that: a no-action warning
#     that shows on every run stops being read even when it is right. The
#     verdict line already had to separate "ran" from "could not look", so
#     `no-evidence` is literally the third state of a distinction that had to
#     exist anyway — it moves there rather than becoming a fourth concept. The
#     `pr` case is NOT affected: real evidence that this repo promotes through
#     a PR stays a warning, because it is execution information a person must
#     read in the minutes before promoting.

FAMILY_DE = "discipline↔execution"
FAMILY_PROJECT = "project"
DOCTOR_FAMILIES = (FAMILY_DE, FAMILY_PROJECT)


class Skipped:
    """What a check returns when it could not LOOK — a precondition it does not
    own was absent. Distinct from `[]`, which asserts the check looked and found
    nothing; conflating the two is the defect this whole slice removes."""
    __slots__ = ("reason",)

    def __init__(self, reason):
        self.reason = reason


class Attested:
    """What a check returns when it could not look itself, but a PERSON did, and
    the record of that reading is pinned to the exact state now in force (T-581).
    Not `[]`: that asserts prdt looked and found nothing, which it did not. Not
    `Skipped`: the question is answered, only not by prdt. It does not hold the
    verdict at `not-established`, but the verdict line counts it apart
    (`attested=N`) and prints it as `human record ·`, so "we verified" and "a
    person told us" never collapse into one number."""
    __slots__ = ("note",)

    def __init__(self, note):
        self.note = note


class NoEvidence:
    """What a check returns when it looked with every signal available to it and
    established neither a violation nor the absence of one. Not a defect and not
    an instruction — the reader is simply told the question stayed open."""
    __slots__ = ("note",)

    def __init__(self, note):
        self.note = note


class Advisory:
    """What a check returns when it RAN and established something real and
    worth a ⚠ line — a person reads it in the minutes before doing something —
    but the fact itself is not a discipline↔execution MISMATCH (T-572 ②).

    `git promotion path`'s `pr` case is the motivating example: T-506 changed
    the discipline text to say "promote by the path `prdt doctor` names for
    THIS repo", so a repo that promotes through a PR is the discipline and the
    execution AGREEING, not diverging — the family's question ("did discipline
    and execution disagree?") is answered "no" here, even though the line is
    real, current, and needs reading before a promote. Counted in `ran` (the
    check looked and found something), never in `violations` (nothing here
    contradicts the discipline text) — the printed ⚠ line is unchanged either
    way, since doctor has exactly one severity and this is still a finding
    worth surfacing, just not one that moves the family's mismatch count."""
    __slots__ = ("lines",)

    def __init__(self, lines):
        self.lines = list(lines)


def doctor_record(name, family, result):
    """One registered check's outcome in the shape the verdict reads. `family`
    is carried through verbatim — including a bad value, so the verdict can
    report it rather than this layer quietly guessing a home for it.

    `violations` is stored explicitly (T-572) rather than always being
    `len(warnings)`: an `Advisory` result prints its lines exactly like any
    other `ran` warning but contributes 0 to the family's mismatch count. A
    record built without the key (the verdict-line unit test constructs raw
    dicts by hand) defaults to the old behavior via `.get` in
    `doctor_verdict_lines`, so that contract is untouched."""
    if isinstance(result, Skipped):
        return {"name": name, "family": family, "state": "skipped",
                "reason": result.reason, "warnings": []}
    if isinstance(result, NoEvidence):
        return {"name": name, "family": family, "state": "no-evidence",
                "reason": result.note, "warnings": []}
    if isinstance(result, Attested):
        return {"name": name, "family": family, "state": "attested",
                "reason": result.note, "warnings": []}
    if isinstance(result, Advisory):
        return {"name": name, "family": family, "state": "ran", "reason": None,
                "warnings": list(result.lines), "violations": 0}
    warnings = list(result)
    return {"name": name, "family": family, "state": "ran", "reason": None,
            "warnings": warnings, "violations": len(warnings)}


def doctor_verdict_lines(records):
    """The acceptance bar, computed by the tool from what the checks declared.

    Pure on purpose: it takes records and returns lines, so the three states it
    distinguishes can be tested without staging a machine that happens to
    produce each one. The bracketed tail is the machine-readable half — counts
    and a verdict token from a fixed vocabulary — and is the part tests pin.
    The prose ahead of it is for the reader and is free to be rewritten."""
    fam = [r for r in records if r.get("family") == FAMILY_DE]
    # Not filed under FAMILY_PROJECT either: an undeclared check might belong to
    # this family, and assuming it does not is the silent misfiling the ticket
    # forbids. So it is counted nowhere and reported everywhere.
    unclassified = [r for r in records if r.get("family") not in DOCTOR_FAMILIES]
    ran = [r for r in fam if r["state"] == "ran"]
    skipped = [r for r in fam if r["state"] == "skipped"]
    unseen = [r for r in fam if r["state"] == "no-evidence"]
    # T-581: answered by a human record pinned to the live state. Counted apart
    # from `ran` so the tail never says prdt verified what a person told it.
    attested = [r for r in fam if r["state"] == "attested"]
    # `.get("violations", …)` — not every `ran` record carries the key (the
    # membership unit test below builds raw dicts by hand), so a record
    # without it falls back to the pre-T-572 rule (every warning is a
    # violation). Only `Advisory` (T-572 ②) stores an explicit 0.
    violations = sum(r.get("violations", len(r["warnings"])) for r in ran)

    if violations:
        verdict = "violations"
        head = f"{violations} mismatch(es) across {len(ran)} check(s) that ran"
    elif skipped or unseen or unclassified:
        verdict = "not-established"
        head = (f"0 mismatches among the {len(ran)} check(s) that ran — not a clean bill: "
                f"{len(skipped) + len(unseen)} of {len(fam)} could not establish an answer")
    else:
        verdict = "clean"
        # T-581 QA P4: "all N check(s) ran" beside a tail reading `ran=N-1` is
        # this line contradicting itself, and its entire purpose is that its
        # numbers do not lie. An attested check was ANSWERED, not run — so the
        # head says answered, and the two ways of answering are named with the
        # same numbers the tail carries.
        if attested:
            head = (f"0 mismatches, all {len(fam)} check(s) answered — {len(ran)} by prdt's own "
                    f"inspection, {len(attested)} by a human record")
        else:
            head = f"0 mismatches, all {len(fam)} check(s) ran"

    lines = [f"doctor: {FAMILY_DE} — {head} "
             f"[verdict={verdict} violations={violations} ran={len(ran)} "
             f"attested={len(attested)} skipped={len(skipped)} no-evidence={len(unseen)} "
             f"unclassified={len(unclassified)}]"]
    # Every detail line stays on the `doctor:` channel rather than becoming a
    # ⚠ finding. doctor has exactly two line kinds and one severity — a `⚠`
    # finding and doctor's own report — and two fixtures assert that invariant
    # directly. These lines are report, not findings: nothing here is a defect
    # anyone can repair, which is the whole reason no-evidence moved off the
    # warning list in the first place.
    #
    # `one_line` on every reason (T-581 QA P1): most of these strings are ours,
    # but some quote a person's record or a field name out of a tracked config
    # file, and one embedded newline would turn a report line into two — the
    # second free to look like any line doctor prints. The refusals upstream are
    # the fix; this is the render-time floor under all of them, and the one
    # place that covers a reason path added later without one.
    # T-941: `violations=N` is only actionable when each of the N is named — the
    # check and the subject (its own warning line). An Advisory stores an explicit
    # 0 and is not listed (it prints as ⚠ and was never counted).
    for r in ran:
        if r.get("violations", len(r["warnings"])):
            for w in r["warnings"]:
                # The subject is the warning minus its own `<tag>: ` lead — the
                # ⚠ line above already carries the tag, and repeating it would
                # make one finding match two lines for anything that greps it.
                subject = re.sub(r"^[A-Za-z][\w .+/-]{0,40}: ", "", one_line(w), count=1)
                lines.append(f"doctor:    mismatch · {r['name']} — {subject[:160]}")
    for r in attested:
        lines.append(f"doctor:    human record · {r['name']}: {one_line(r['reason'])}")
    for r in skipped:
        lines.append(f"doctor:    could not look · {r['name']}: {one_line(r['reason'])}")
    for r in unseen:
        lines.append(f"doctor:    no evidence · {r['name']}: {one_line(r['reason'])}")
    for r in unclassified:
        lines.append(f"doctor:    unclassified · {r['name']}: registered with family "
                     f"{r.get('family')!r}, which is not one of {' / '.join(DOCTOR_FAMILIES)} — "
                     "its result is counted in NO family; declare one where the check is "
                     "registered in cmd_doctor")
    return lines


def _malformed_version_label(v):
    """T-1082 — a po-state `version` that is set but not a version id, as a safe
    one-line label; None when absent/empty (nothing to name) or well-formed."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if is_version_path_id(v.strip() if isinstance(v, str) else v):
        return None
    return safe_label(str(v))


def po_state_warnings(st, root=None):
    """`.prdt/po-state.json` is the state the harness actually runs on, against
    the shape the discipline declares — a discipline↔execution check by
    construction, which is why the ticket names `state:` in the family."""
    if st is None:
        return ["state: .prdt/po-state.json missing or invalid JSON"]
    warns = []
    extra = set(st) - PO_STATE_KEYS - PO_STATE_OPTIONAL_KEYS
    missing = PO_STATE_KEYS - set(st)
    if extra:
        warns.append(f"state: unexpected keys {sorted(extra)} (shape is 4 fields)")
    if missing:
        warns.append(f"state: missing keys {sorted(missing)}")
    if st.get("stage") not in STAGES:
        warns.append(f"state: stage '{st.get('stage')}' not in {'/'.join(STAGES)}")
    bad_v = _malformed_version_label(st.get("version"))
    if bad_v is not None:
        warns.append(f"state: version '{bad_v}' is not a version id (v<N>[.<m>[.<p>]] or backlog)")
    ct = st.get("current_task")
    multi = bool(root) and project_declares_lines(root)
    if ct is not None and (not isinstance(ct, dict) or not {"ticket_id", "slug", "assignee", "line", "product"} >= set(ct)):
        # Single-product projects keep the pre-T-960 text byte-for-byte.
        warns.append("state: current_task must be null or {ticket_id, slug, assignee, product?}" if multi
                     else "state: current_task must be null or {ticket_id, slug, assignee}")
    declared = set(project_line_names(root)) if root else None
    pk = _products_key(st)
    lines = st.get(pk)
    if pk in st and not isinstance(lines, dict):
        warns.append("state: products must be an object {<product>: {stage, version, checks?}}")
    for name, ent in (lines.items() if isinstance(lines, dict) else []):
        lab = safe_label(str(name))
        if not isinstance(ent, dict):
            warns.append(f"state: products.{lab} must be {{stage, version, checks?}}")
            continue
        if ent.get("stage") not in STAGES:
            warns.append(f"state: products.{lab}.stage '{safe_label(str(ent.get('stage')))}' not in {'/'.join(STAGES)}")
        bad_v = _malformed_version_label(ent.get("version"))
        if bad_v is not None:
            warns.append(f"state: products.{lab}.version '{bad_v}' is not a version id "
                         f"(v<N>[.<m>[.<p>]] or backlog)")
        if declared is not None and name not in declared:
            warns.append(f"state: products.{lab} is not a product declared in .prdt/config.json `products`")
        if set(ent) - {"stage", "version", "checks"}:
            warns.append(f"state: products.{lab} has unexpected keys {sorted(set(ent) - {'stage', 'version', 'checks'})}")
    return warns


def ticket_graph_warnings(root, tickets):
    """Deps that point nowhere or at dropped work, plus the two staleness
    clocks. One function because the emission order interleaves them per
    ticket, and that order is what the fixtures read."""
    ids = set(tickets)
    warns = []
    for t in tickets.values():
        for d in t["deps"]:
            if d not in ids:
                warns.append(f"ticket: {t['id']} deps on missing {d}")
            elif tickets[d]["status"] == "dropped":
                warns.append(f"ticket: {t['id']} deps on dropped {d}")
        if t["status"] == "open":
            age = days_since(t["created"]) if t["created"] else None
            body = (root / t["path"]).read_text(encoding="utf-8").lower()
            if "blocked" in body and age is not None and age > BLOCKED_STALE_DAYS:
                warns.append(f"ticket: {t['id']} open+blocked for {age}d")
            if t["version"] == "backlog" and age is not None and age > BACKLOG_STALE_DAYS:
                warns.append(f"ticket: backlog {t['id']} untouched {age}d")
    return warns


def stage_signal_warnings(st, tickets, lines=(), root=None):
    """Stage-completion signal, plus the build-entry signal (T-430). Both are
    project-progress observations, not discipline↔execution mismatches.
    `lines` = the added release lines, each judged on its own stage/version.
    `root` (T-1205): where the build-stage gate is read from (`lanes_for`)."""
    if not st:
        return []
    warns = []
    for ln in lines:
        lstage, lver, _ = line_state(st, ln)
        warns += _stage_signal_one(lstage, lver, tickets, root, ln)
    # line_state validates (T-1082 QA): a raw version could forge a doctor line.
    return _stage_signal_one(st.get("stage"), line_state(st)[1], tickets, root, None) + warns


def _build_entry_date(root, line, version):
    """T-1205: the day of the stage write to build for `version` (YYYY-MM-DD), or None.
    Source: the meta repo's history of `.prdt/po-state.json` — po-state itself keeps no
    history, and the meta auto-save snapshot is the one record of stage writes today.
    Newest-first over the commits touching po-state: the oldest commit of the newest
    unbroken run reading (build, `version`) for this line; its committer date is the
    write's day or later (a snapshot lands at or after the write). The newest snapshot
    not reading (build, `version`) → None (the write is not recorded yet).
    T-1210: the committer date is read in LOCAL time (`format-local`) — ticket `created`
    days are local, and a UTC-dated commit read as written lands a day early."""
    if root is None or not (meta_git_dir(root) / "HEAD").exists():
        return None
    try:
        r = _meta_git(root, ["log", "--date=format-local:%Y-%m-%d", "--format=%H%x00%cd",
                             "--", ".prdt/po-state.json"])
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    entry = None
    for row in r.stdout.splitlines():
        sha, _, date_iso = row.partition("\x00")
        if not sha or len(date_iso) < 10:
            break
        try:
            s = _meta_git(root, ["show", f"{sha}:.prdt/po-state.json"])
            hist = json.loads(s.stdout) if s.returncode == 0 else None
        except (OSError, subprocess.SubprocessError, ValueError):
            hist = None
        stage, ver, _ = line_state(hist, line)
        if stage != "build" or ver != version:
            break
        entry = date_iso[:10]
    return entry


def _gate_day(lanes):
    """T-1544 (T-1467 I2, design §1): the gate-met day over bundle-record lanes — the latest
    `gate_closed`; `?` when any of them has none (a done bundle record without `closed:`)."""
    days = [ln.get("gate_closed") for ln in lanes]
    return "?" if not days or not all(days) else max(days)


def _build_gate_met(root, line, ver_tickets, version):
    """T-1205: (met, note, date) — the build gate as `build-entry` §Gate met reads it.
    T-1544: `date` = the version's gate-met day when met and the gate lanes are bundle records
    (`_gate_day`); None otherwise — table lanes or no gate line give no date (design §5).
    Gate line present → every 합격선 lane finished (the one lane computation, `lanes_for`).
    No gate line → the build-entry slice all done/dropped: the version's tickets created
    on or before the stage write to build (`_build_entry_date`); tickets created later
    are 자투리 and never hold the signal back. No record of that write (or no ticket
    created by then) → every ticket of the version, and `note` says so when that
    holds the signal back. A lane-read failure → not met, `note` names it (never
    read as "no gate")."""
    gate = []
    if root is not None:
        try:
            gate = [ln for ln in lanes_for(root, line) if not ln.get("besteffort")]
        except Exception as e:
            return False, (f"stage: {version} lane read failed ({type(e).__name__}: "
                           f"{safe_label(str(e))}) — build gate unknown, Ship-entry signal not judged"), None
    if gate:
        # T-1214 (C2): a 합격선 lane with no gate ticket can never finish — name it.
        # A lane record (T-1359) is its own gate ticket, so only table lanes reach this.
        unlinked = [safe_label(str(ln.get("record_name") or ln["name"])) for ln in gate if not ln.get("linked")]   # T-1608: the PRD row's own name
        note = (f"stage: {version} 합격선 lane {', '.join(unlinked)} not linked (no gate path, or no "
                f"{version} ticket names it) — Ship-entry signal not raised until it links") if unlinked else None
        met = all(ln["finished"] for ln in gate)
        date = _gate_day(gate) if met and all("gate_closed" in ln for ln in gate) else None
        return met, note, date
    entry = _build_entry_date(root, line, version)
    if entry:
        # T-1210: a `created` that is not YYYY-MM-DD cannot be compared as a day — it
        # counts inside the slice (errs toward a later signal) and doctor names it.
        unreadable = sorted(t["id"] for t in ver_tickets
                            if not TICKET_CREATED_DATE_RE.match(str(t.get("created") or "")))
        slice_ = [t for t in ver_tickets if t["id"] in unreadable or str(t["created"]) <= entry]
        note = (f"stage: {version} build-entry slice counts {', '.join(safe_label(i) for i in unreadable)} "
                f"inside (created not YYYY-MM-DD) — fix created to judge the slice") if unreadable else None
        if slice_:
            return not any(t["status"] == "open" for t in slice_), note, None
        why = f"no {version} ticket created by the build write ({entry})"
    else:
        why = "no meta-git record of the stage write to build"
    met = not any(t["status"] == "open" for t in ver_tickets)
    return met, (None if met else f"stage: {version} build-entry slice unreadable ({why}) — "
                 f"Ship-entry signal reads every {version} ticket"), None


def ship_ended_by(recorded, deployed):
    """T-1618: True when `deployed` (a DEPLOY.md `deployed.version`) ends the ship of `recorded` (po-state's
    bare version): the same `v<N>.<m>` — the version itself or a patch of it (the in-ship patch loop). A
    recorded patch version (x.y.z) follows its own flow → False."""
    if not (isinstance(recorded, str) and isinstance(deployed, str)
            and VERSION_ID_RE.fullmatch(recorded) and VERSION_ID_RE.fullmatch(deployed)):
        return False
    rp, dp = recorded[1:].split("."), deployed[1:].split(".")
    if len(rp) > 2:
        return False
    return [int(x) for x in (rp + ["0"])[:2]] == [int(x) for x in (dp + ["0"])[:2]]


def _ship_deployed(root, version, line):
    """T-1618: the product's DEPLOY.md `deployed.version` when it ends the ship of `version`, else None."""
    if root is None or not version:
        return None
    try:
        dep = deployed_record_version(product_docs_dir(root, line_product(root, line)) / "DEPLOY.md")
    except OSError:
        return None
    return dep if ship_ended_by(split_line_id(version)[1], dep) else None


def _stage_signal_one(stage, version, tickets, root=None, line=None):
    warns = []
    next_stage = {"build": "Ship", "ship": "Retro"}.get(stage)
    # T-1618: a recorded deploy (written after live-verify passes) ends ship, open tickets or not.
    dep = _ship_deployed(root, version, line) if stage == "ship" else None
    if dep:
        warns.append(f"stage: {version} deployed ({safe_label(dep)}) at stage=ship — ship over, consider Retro entry")
        next_stage = None
    if next_stage and version:
        # T-1514: the `lane: 자투리` record stays open until close and is no work — never holds a signal back
        ver_tickets = [t for t in tickets.values() if t["version"] == version and not is_jatturi_record(t)
                       and not is_lane_record(t)]
        if stage == "build":
            if ver_tickets:
                met, note, date = _build_gate_met(root, line, ver_tickets, version)
                if met:
                    warns.append(f"stage: {version} gate met{' ' + safe_label(date) if date else ''} at stage=build — "
                                 f"consider {next_stage} entry")
                if note:
                    warns.append(note)
        elif ver_tickets and not any(t["status"] == "open" for t in ver_tickets):
            warns.append(f"stage: {version} has no open tickets at stage={stage} — "
                         f"consider {next_stage} entry")
    # build-entry signal (T-430): stage=build but the version's ticket dir has
    # 0 open+done tickets yet → scope likely wasn't sliced on Build entry.
    if stage == "build" and version:
        ver_tickets = [t for t in tickets.values() if t["version"] == version and not is_jatturi_record(t)
                       and not is_lane_record(t)]
        if not any(t["status"] in ("open", "done") for t in ver_tickets):
            warns.append(f"stage: {version} has 0 open+done tickets at stage=build — "
                         f"consider build-entry scope slicing")
    return warns


def ticket_cycle_warnings(tickets):
    seen, stack = set(), set()

    def dfs(i):
        if i in stack:
            return True
        if i in seen or i not in tickets:
            return False
        seen.add(i); stack.add(i)
        hit = any(dfs(d) for d in tickets[i]["deps"])
        stack.discard(i)
        return hit

    cyc = [i for i in tickets if dfs(i)]
    return [f"ticket: dependency cycle involving {cyc[0]}"] if cyc else []


# ── doctor: edge value checks — E2 · E3 · E5 · E6 (T-674 slice 2a) ────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §1.3 · §1.5 · §1.6 · §2 · §4.
# Slice 1 (T-674) closed the `feature:` vocabulary and checked its VALUE (W4-W6,
# edge E1). This slice checks the VALUE of four more of the six adopted edges —
# E2 (wiki decision → ticket) · E3 (wiki page → version) · E5 (ticket → ticket:
# `deps`' target already gets checked by `ticket_graph_warnings`; new here is
# the unknown-relation-key sweep) · E6 (artifact → ticket). E4 stays reserved
# (key name only) until T-663 lands the PRD item address format. None of this
# reads or writes an `edges` table in `.prdt/index.db` — that table, widening
# `wiki lint` to docs/prd/**/docs/tickets/**, and `[[machine:…]]` resolution
# are the next slice (T-674 dispatch, deliberately narrower than the ticket).
#
# All four register FAMILY_PROJECT (never FAMILY_DE) in cmd_doctor: a stray
# value here is project data a person fixes in the md, not prdt's own
# discipline diverging from its execution — the same posture
# `feature_seam_warnings` and `ticket_graph_warnings` already take.

TICKET_ID_RE = re.compile(r"^T-(?:[A-Z][A-Z0-9]*-)?\d+$")


def wiki_ticket_edge_warnings(root, tickets):
    """E2 — a wiki page's `ticket:` names a real, non-dropped ticket; plus the
    one wikilink-position finding this slice adds. Project store only
    (docs/wiki/**), the same scope `wiki_lint` already has — the machine
    store and docs/prd/**/docs/tickets/** are the next slice.

    `tickets` is the id-keyed map (T-549) — E2 only ever asks "does this id
    exist / what is its status", never a span question, so the map is the
    right shape here (unlike the ticket-row checks below)."""
    warns = []
    for pg in scan_wiki(root):
        raw = pg.get("ticket")
        if isinstance(raw, str) and raw.strip():
            tid = raw.strip()
            if not TICKET_ID_RE.match(tid):
                warns.append(f"wiki: {pg['name']} ticket: '{tid}' is not a ticket id (T-NNN)")
            elif tid not in tickets:
                warns.append(f"wiki: {pg['name']} ticket: {tid} does not exist in the ticket index")
            elif tickets[tid]["status"] == "dropped":
                warns.append(f"wiki: {pg['name']} ticket: {tid} is dropped")
        # a ticket id used where a wikilink target belongs — design real
        # example: docs/tickets/v1.9/T-610.md links `[[T-508]]` (out of this
        # slice's scan scope; the same shape inside docs/wiki/** is in it).
        for l in pg["links"]:
            if TICKET_ID_RE.match(l):
                warns.append(f"wiki: {pg['name']} cites {l} in wikilink position ([[{l}]]) — "
                             f"a ticket edge is the frontmatter `ticket:` key (design linkage "
                             f"§2 E2), not a wikilink target")
    return warns


def version_set_from_disk(root, st):
    """Canonical version ids (`_version_id_canon` keys) → first-seen spelling,
    derived from disk the way design §2 E3 binds together: every
    docs/prd/versions/<id>.md file, the ONE open PRD section (po-state.json's
    `version`, falling back to a `## v` heading in docs/prd/PRD.md when
    po-state names none), and every docs/tickets/<id>/ directory whose name is
    a version id (`backlog` and anything else excluded — `_version_id_canon`
    already returns None for those)."""
    root = Path(root)
    ids = {}

    def add(v):
        if isinstance(v, str) and v.strip():
            k = _version_id_canon(v.strip())
            if k is not None and k not in ids:
                ids[k] = v.strip()

    home = line_product(root)   # T-1214: the first product's set (`st` top level)
    vdir = docs_path(root, "prd", home) / "versions"
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if PRD_VERSION_FILE_RE.match(f.name):
                add(f.stem)
    pv = st.get("version") if isinstance(st, dict) else None
    if isinstance(pv, str) and pv.strip():
        add(pv)
    else:
        prd_md = docs_path(root, "prd", home) / "PRD.md"
        if prd_md.is_file():
            try:
                text = prd_md.read_text(encoding="utf-8")
            except OSError:
                text = None
            if text:
                for v, _ in _prd_version_headings(text):
                    add(v)
    tdir = docs_path(root, "tickets", home)
    if tdir.is_dir():
        for d in sorted(tdir.iterdir()):
            if d.is_dir():
                add(d.name)
    return ids


def wiki_version_edge_warnings(root, st):
    """E3 — a wiki page's `version:` is in the version set derived from disk.
    Project store only, same reasoning as E2 above."""
    versions = version_set_from_disk(root, st)
    warns = []
    for pg in scan_wiki(root):
        v = pg.get("version")
        if not (isinstance(v, str) and v.strip()):
            continue
        v = v.strip()
        k = _version_id_canon(v)
        if k is None:
            warns.append(f"wiki: {pg['name']} version: '{v}' is not a version id (v<N>[.<m>[.<p>]])")
        elif k not in versions:
            warns.append(f"wiki: {pg['name']} version: {v} is not in the version set derived from "
                         f"disk (docs/prd/versions/*.md ∪ the open PRD section ∪ docs/tickets/*/)")
    return warns


# E5's known deprecated spellings (design §2 measured: `depends_on` 47 ·
# `parent_ticket` 20 · `related_tickets` 2 · `blocks` 1 · `revises` 1 ·
# `related` 1) — `prd_item` is E4's reserved key name (T-663 gives it a value
# check; this slice never flags it as an unknown relation key).
_TICKET_KNOWN_KEYS = frozenset(TICKET_INDEX_FIELDS) | {"deps", "prd_item", "also", "request", "bundles", "carried", "target",
                                                        "vercel_deployment"}


def _relation_shaped(value):
    """True when `value` is a bare ticket id, or a non-empty list of nothing
    but ticket ids — the shape every one of the seven measured relation-key
    spellings actually takes (`depends_on: [T-491]`, `parent_ticket: T-500`,
    …). Deliberately narrower than "the string CONTAINS a T-NNN": a prose
    field that happens to mention a ticket must not misfire."""
    if isinstance(value, str):
        return bool(TICKET_ID_RE.match(value.strip()))
    if isinstance(value, list) and value:
        return all(isinstance(x, str) and TICKET_ID_RE.match(x.strip()) for x in value)
    return False


def ticket_relation_key_warnings(root, trows, st):
    """E5's second half — `deps`' target already gets checked by
    `ticket_graph_warnings`; what stays uncovered is a ticket using some OTHER
    key to express the same kind of relation (the historical 7-spelling
    drift, design §2). Swept on NEW tickets only, no retroactive sweep of old
    ones (dispatch acceptance, design §2.2 B / §7-8): "new" = this round
    (po-state.json's open `version`) or any round after it, by canonical
    compare — a ticket in an OLDER round or still in backlog stays silent
    here, however it spells a relation, because the closed vocabulary (`deps`
    only) was never the rule while it was written."""
    pv = st.get("version") if isinstance(st, dict) else None
    baseline = _version_id_canon(pv) if isinstance(pv, str) else None
    if baseline is None:
        return []
    warns = []
    for t in trows:
        k = _version_id_canon(t.get("version"))
        if k is None or k < baseline:
            continue
        fm, _ = parse_frontmatter(Path(root) / t["path"])
        for key, value in fm.items():
            if key in _TICKET_KNOWN_KEYS or not _relation_shaped(value):
                continue
            warns.append(f"ticket: {t['id']} uses relation key `{key}:` — the closed relation "
                         f"vocabulary is `deps` only (design linkage §2 E5); rewrite as "
                         f"deps: [...] (new tickets only, no retroactive sweep)")
    return warns


def artifact_ticket_edge_warnings(root, tickets):
    """E6 — a manifest entry's `ticket:` names a real ticket. `check`/`sync`
    already report a manifest that cannot be READ at all (malformed shape);
    this is the one further question once it reads clean: does the value
    point at something real."""
    warns = []
    for prod, (bucket, rel), e in _all_artifact_entries(root):
        tid = e.get("ticket")
        if tid is None:
            continue
        if not (isinstance(tid, str) and TICKET_ID_RE.match(tid.strip())):
            warns.append(f"artifact: {bucket}/{rel} ticket: {tid!r} is not a ticket id (T-NNN)")
        elif tid.strip() not in tickets:
            warns.append(f"artifact: {bucket}/{rel} ticket: {tid} does not exist in the ticket index")
    return warns


def _all_artifact_entries(root):
    """T-1218: [(product, (bucket, path), entry)] over every product's readable
    manifest, first product first; an added product's bucket reads `<product>/<v>`
    (the id shape an added line's bucket already has)."""
    prods = artifact_products(root)
    out = []
    for i, prod in enumerate(prods):
        prior, err, _malformed, present = read_artifact_manifest(root, prod)
        if err or not present:
            continue
        for (bucket, rel), e in sorted(prior.items()):
            out.append((prod, (bucket if i == 0 else f"{prod}/{bucket}", rel), e))
    return out


# ── doctor: P1 (prd form) · E4 (prd_item edge) — T-674 slice 2b ───────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §2.4 · §2.7. Literals and
# grades: docs/tickets/v1.10/T-663.md Outcome "고정 리터럴" / "P1 넷째 줄이 내는
# 판정 — 등급표", byte-exact. T-663 landed the first application of all three
# forms in this project's own open `## v1.10` section (commit 2026-09-23); this
# slice adds the two checks that read it: P1 (`prd_form_warnings`) grades the
# open section's own shape, E4 (`prd_item_edge_warnings`) resolves every
# ticket's `prd_item:` against it. Both register FAMILY_PROJECT, same posture
# as E2-E6 above — a stray value here is project data a person fixes in the
# md, never prdt's own discipline diverging from its execution. Neither reads
# or writes an `edges` table in `.prdt/index.db`, and closed
# docs/prd/versions/*.md files are read ONLY to resolve `prd_item` keys (E4) —
# never graded (P1 is the open section's check alone; a closed section is an
# immutable record, no retroactive grading).

PRD_ASIS_HEADING = "### As-Is"
PRD_TOBE_HEADING = "### To-Be"
# The pair's previous strings (T-931/T-970). Closed sections keep them and are
# never graded; an OPEN section still carrying them gets a rename advisory.
PRD_ASIS_HEADING_OLD = "### 이 버전 직전 (as-is)"
PRD_TOBE_HEADING_OLD = "### 이 버전 직후 (to-be)"
PRD_REVERSED_HEADING = "### 이 버전이 뒤집은 것 (reversed)"
PRD_REVERSED_NONE_ROW = "- 없음"
# T-663 Outcome "개정 1 — 행 정규식의 slug 문자 집합" (2026-09-23), byte-exact
# (row grammar, line-start anchored). Supersedes the landing literal ("고정
# 리터럴" #2) — the separator class is `[.-]` (was `-`) so dotted decision
# slugs (e.g. `decision--v1.10-structure-round`) resolve; a leading/trailing/
# doubled dot still fails since the separator only sits between alnum runs.
PRD_REVERSED_ROW_RE = re.compile(
    r"^- (\[\[decision--[a-z0-9]+([.-][a-z0-9]+)*\]\]|T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]+) — .+$")




def _prd_reversed_section_warnings(root, version, body, tickets):
    """P1's 3rd+4th outputs — the `### 이 버전이 뒤집은 것 (reversed)` heading,
    its row grammar, and every target row resolving. Grades exactly T-663
    Outcome's table (byte-exact literals above)."""
    warns = []
    heading_ln = next((ln for ln, line in body if line == PRD_REVERSED_HEADING), None)
    if heading_ln is None:
        near = next((line for _, line in body if line.startswith("### ")
                     and ("뒤집은" in line or "(reversed)" in line)), None)
        if near is None:
            warns.append(f'{version}: no "{PRD_REVERSED_HEADING}" — declare reversals or '
                         f'"{PRD_REVERSED_NONE_ROW}"')
        else:
            warns.append(f'{version}: reversed heading near-miss "{near}" — expected exact literal')
        return warns
    later_h3 = sorted(ln for ln, line in body if ln > heading_ln and line.startswith("### "))
    end_ln = later_h3[0] if later_h3 else None
    rows = [(ln, line) for ln, line in body
            if ln > heading_ln and (end_ln is None or ln < end_ln) and line.strip()]
    if not rows:
        warns.append(f'{version}: reversed section has no rows — add targets or '
                     f'"{PRD_REVERSED_NONE_ROW}"')
        return warns
    none_rows, target_rows, bad_rows = [], [], []
    for ln, line in rows:
        if line == PRD_REVERSED_NONE_ROW:
            none_rows.append(ln)
            continue
        m = PRD_REVERSED_ROW_RE.match(line)
        if m:
            target_rows.append((ln, m.group(1)))
        else:
            bad_rows.append((ln, line))
    for _ln, line in bad_rows:
        warns.append(f'{version}: reversed row without leading target key: "{line[:40]}"')
    if none_rows and (target_rows or len(none_rows) > 1):
        warns.append(f'{version}: "{PRD_REVERSED_NONE_ROW}" mixed with target rows')
    wiki_names = {pg["name"] for pg in scan_wiki(root)}
    for _ln, target in target_rows:
        resolved = (target[2:-2] in wiki_names) if target.startswith("[[") else target in tickets
        if not resolved:
            warns.append(f"{version}: reversed target {target} does not resolve")
    return warns


def prd_form_warnings(root, st, tickets):
    """P1 — the OPEN `## v` section's form, graded exactly as T-663 Outcome's
    table (docs/tickets/v1.10/T-663.md "P1 넷째 줄이 내는 판정", design linkage
    §2.4): ⓐ As-Is/To-Be pair present, the old Korean pair → rename (advisory — an undeclared PRD is not a
    violation, T-599's own posture) ⓑ every H4 in the section is item-address
    form (warning; a duplicate key is a violation) ⓒ the reversed heading +
    its row grammar, incl. the `- 없음` empty marker (mixed grades per the
    table) ⓓ every reversed row's target resolving (violation, same class E4
    uses). `prd_item` resolution across the WHOLE ticket set is the separate
    E4 check below — this one never reads a ticket file, only the ticket id
    map already built for the wiki-edge checks (E2's `tickets`), to answer
    "does this T-NNN target exist" the same way E2/E6 already do."""
    warns = []
    for line in [None] + project_line_names(root):
        version, body = _prd_open_section(root, st, line)
        if version is not None:
            warns += _prd_open_form_warnings(root, join_line_id(line, version), body, tickets)
    return warns


# T-1057 — the As-Is / To-Be sections may carry `#### <name> · <title>` MEANING
# GROUPS (T-1048); those H4s are not What items, so the item-address check skips
# them, and a mismatch between the two sides — which makes the viewer fall back
# silently to a flat table — is warned here instead. Mirrors `pairGroups` /
# `groupBody` in packages/viewer/lib/prd-reading.mjs.
PRD_PAIR_SECTION_RE = re.compile(r"^### (As-Is|To-Be)(\s|$)")


def _prd_pair_sections(body):
    """[(side, heading_line, [(line_no, line), ...])] for each `### As-Is` /
    `### To-Be` section of an open-section body — the lines after the heading up
    to the next `### ` / `## ` heading (viewer: `^(As-Is|To-Be)(\\s|$)`; the old
    Korean pair is not a group carrier)."""
    out = []
    cur = None
    for ln, line in body:
        if line.startswith("### ") or line.startswith("## "):
            cur = None
            m = PRD_PAIR_SECTION_RE.match(line)
            if m:
                cur = (m.group(1), ln, [])
                out.append(cur)
            continue
        if cur is not None:
            cur[2].append((ln, line))
    return [(side, ln, rng) for side, ln, rng in out]


def _prd_group_split(rng):
    """(loose_lines, [(heading_text, line_no, body_lines)]) of one pair section:
    loose = non-blank text before the first `#### `; groups = each H4 + its lines."""
    loose, groups = [], []
    for ln, line in rng:
        m = PRD_H4_RE.match(line)
        if m:
            groups.append((m.group(1).strip(), ln, []))
        elif groups:
            groups[-1][2].append(line)
        elif line.strip():
            loose.append(ln)
    return loose, groups


def _prd_group_body_ok(lines):
    """Viewer `groupBody`: an optional summary, then a `- ` list whose lines are
    only items or indented continuations. Returns the item count, None if not so."""
    first = next((i for i, l in enumerate(lines) if re.match(r"^[-*]\s+", l)), None)
    if first is None:
        return None
    n = 0
    for l in lines[first:]:
        if not l.strip():
            continue
        if re.match(r"^[-*]\s+", l):
            n += 1
        elif n and re.match(r"^\s+\S", l):
            continue
        else:
            return None
    return n


def _prd_group_parity_warnings(version, pair_ranges):
    """Warn when the As-Is / To-Be groups would not pair in the viewer. Silent
    when neither side has a group (a flat list is the legal plain form)."""
    sides = {side: rng for side, _, rng in pair_ranges}
    if "As-Is" not in sides or "To-Be" not in sides:
        return []
    (la, ga), (lb, gb) = _prd_group_split(sides["As-Is"]), _prd_group_split(sides["To-Be"])
    if not ga and not gb:
        return []
    pre = f"{version}: As-Is/To-Be groups"
    tail = " — the viewer falls back to a flat table"
    if bool(ga) != bool(gb):
        which = "As-Is" if ga else "To-Be"
        return [f"{pre}: only {which} is grouped (`#### <name> · <title>`){tail}"]
    warns = []
    for side, loose in (("As-Is", la), ("To-Be", lb)):
        if loose:
            warns.append(f"{pre}: loose text under {side} outside a group (line "
                         f"{loose[0]}); keep a summary line inside a group{tail}")
    ha, hb = [t for t, _, _ in ga], [t for t, _, _ in gb]
    if ha != hb:
        warns.append(f"{pre}: headings differ in text or order (As-Is: {ha}; To-Be: {hb}){tail}")
        return warns
    for (title, _, ba), (_, _, bb) in zip(ga, gb):
        na, nb = _prd_group_body_ok(ba), _prd_group_body_ok(bb)
        if na is None or nb is None:
            side = "As-Is" if na is None else "To-Be"
            warns.append(f"{pre}: group `{title}` in {side} is not a `- ` item list "
                         f"(an optional summary line, then items){tail}")
        elif na != nb:
            warns.append(f"{pre}: group `{title}` item counts differ (As-Is {na}, To-Be {nb}){tail}")
    return warns


def _prd_open_form_warnings(root, version, body, tickets):
    warns = []
    texts = {line for _, line in body}
    has_asis = PRD_ASIS_HEADING in texts or PRD_ASIS_HEADING_OLD in texts
    has_tobe = PRD_TOBE_HEADING in texts or PRD_TOBE_HEADING_OLD in texts
    if not (has_asis and has_tobe):
        warns.append(f'{version}: missing As-Is/To-Be pair ("{PRD_ASIS_HEADING}" / '
                     f'"{PRD_TOBE_HEADING}")')
    elif PRD_ASIS_HEADING_OLD in texts or PRD_TOBE_HEADING_OLD in texts:
        warns.append(f'{version}: old as-is/to-be headings ("{PRD_ASIS_HEADING_OLD}" / '
                     f'"{PRD_TOBE_HEADING_OLD}") — rename them to "{PRD_ASIS_HEADING}" / '
                     f'"{PRD_TOBE_HEADING}"')
    seen = {}
    pair_ranges = _prd_pair_sections(body)
    in_pair = {ln for _, _, rng in pair_ranges for ln, _ in rng}
    warns += _prd_group_parity_warnings(version, pair_ranges)
    for ln, key, content in _prd_h4_items([(n, t) for n, t in body if n not in in_pair]):
        if key is None:
            warns.append(f"{version}: heading `#### {content}` at line {ln} is not item-address "
                         f"form (`#### <key> — <label>`)")
        else:
            seen.setdefault(key, []).append(ln)
    for key, lns in sorted(seen.items()):
        if len(lns) > 1:
            warns.append(f"{version}: item key '{key}' duplicated at lines "
                         f"{', '.join(str(x) for x in lns)}")
    warns += _prd_reversed_section_warnings(root, version, body, tickets)
    return warns


def _prd_item_keys_for_version(root, st, version_str):
    """Item keys resolvable for one version id AS WRITTEN in a `prd_item:`
    value — the open section when it names the SAME round (po-state.json),
    else the closed `docs/prd/versions/<id>.md` record once that round has
    moved there (T-657). Resolve-only: a closed file's H4s are harvested
    (`_prd_h4_items` already skips any that are not item-address form) but
    never graded — P1 above is the open section's check alone. Empty set
    when neither is on disk yet (the version does not exist, or the round
    that owns it has not written its items yet)."""
    line, version_str = split_line_id(version_str)
    if line is not None and line not in project_line_names(root):
        return set()
    vkey = _version_id_canon(version_str)
    if vkey is None:
        return set()
    open_v, open_body = _prd_open_section(root, st, line)
    if open_v is not None and _version_id_canon(open_v) == vkey:
        return {k for _, k, _ in _prd_h4_items(open_body) if k}
    vdir = docs_path(root, "prd", line_product(root, line)) / "versions"
    if line is not None and docs_layout(root) != "product":
        vdir = vdir / line
    if vdir.is_dir():
        for f in sorted(vdir.glob("*.md")):
            if not PRD_VERSION_FILE_RE.match(f.name) or _version_id_canon(f.stem) != vkey:
                continue
            try:
                text = f.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                return set()
            return {k for _, k, _ in _prd_h4_items(_md_structural_lines(text)) if k}
    return set()


def prd_item_edge_warnings(root, st, trows):
    """E4 — a ticket's `prd_item: <version>#<key>` resolves to an item key of
    that version (design linkage §2.4, T-663 §「항목 주소」). Malformed shape
    (no `#`, an unparseable version, or a key not `^[a-z0-9]+(-[a-z0-9]+)*$`)
    is a WARNING; a well-formed value that does not resolve is a VIOLATION —
    both severities are message-text only here (this check is FAMILY_PROJECT,
    same posture as every other edge-value check in this file: a stray value
    is project data, not a discipline↔execution mismatch). Reads frontmatter
    directly (`trows`' index-derived rows do not carry `prd_item` — same
    reason `ticket_relation_key_warnings` above re-parses per ticket)."""
    warns = []
    cache = {}
    for t in trows:
        fm, _ = parse_frontmatter(Path(root) / t["path"])
        raw = fm.get("prd_item")
        if not (isinstance(raw, str) and raw.strip()):
            continue
        raw = raw.strip()
        m = PRD_ITEM_RE.match(raw)
        m_line = split_line_id(m.group(1))[0] if m else None
        if not m or (m_line is not None and m_line not in project_line_names(root)):
            # T-1082: `foo/v1.2#k` with no declared line `foo` is a form error,
            # not an unresolved item of a version that cannot exist.
            warns.append(f"ticket: {t['id']} prd_item: '{raw}' is not `<version>#<key>` form")
            continue
        version_str, key = m.group(1), m.group(2)
        if version_str not in cache:
            cache[version_str] = _prd_item_keys_for_version(root, st, version_str)
        if key not in cache[version_str]:
            warns.append(f"ticket: {t['id']} prd_item: {raw} does not resolve to an item "
                         f"of {version_str}")
    return warns


def prd_item_coverage_notes(root, st, trows):
    """T-992 — one advisory line per open version: the share of its tickets
    without `prd_item` (`type: decision` tickets legitimately carry none and
    are left out of the count), and any single `feature` key holding more than
    half of those tickets. Silent when nothing to say. The lead is
    `prd_item coverage <version>:` — never a `<tag>: ` an existing warning
    channel already uses."""
    notes = []
    for line in [None] + project_line_names(root):
        vid = line_state(st, line)[1]
        if not (isinstance(vid, str) and vid.strip()):
            continue
        rows = [t for t in trows if t["version"] == vid and t["type"] != "decision"]
        if not rows:
            continue
        missing = 0
        for t in rows:
            fm, _ = parse_frontmatter(Path(root) / t["path"])
            raw = fm.get("prd_item")
            if not (isinstance(raw, str) and raw.strip()):
                missing += 1
        counts = {}
        for t in rows:
            if t.get("feature"):
                counts[t["feature"]] = counts.get(t["feature"], 0) + 1
        heavy = sorted((f, c) for f, c in counts.items() if c * 2 > len(rows))
        if not missing and not heavy:
            continue
        msg = (f"prd_item coverage {vid}: {missing}/{len(rows)} tickets without prd_item "
               f"({round(100 * missing / len(rows))}%)")
        for f, c in heavy:
            msg += f"; feature '{f}' holds {c}/{len(rows)} (more than half)"
        notes.append(msg)
    return notes


# ── doctor: W7 (drift-carry commit trailer past ticket close) — T-674 slice 2d
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §2.2 A(a) / §2.7. Adopted
# over A(b) and C (rejected — see §2.2's decision table) and over B's "forbid
# prose carry-over" half (§2.2 B: a carry-over is just a split ticket +
# `deps: [T-A]`, no new relation key — E5 already closes that). Report-only,
# FAMILY_PROJECT (same posture as E2-E6/P1/E4 above): a commit after a
# ticket's own close can be entirely legitimate (design's own example — T-602's
# fix commit `d1ae148`), so this is never a violation, only a line a person
# reads before deciding "reopen it, or split the remainder into a new ticket".
#
# Two git histories, read the way the PO's own `memory_notes` ("read git log
# first", twice) asked a machine to do instead of a person:
#   - the ticket's close TIME = the meta repo's own `[status-change: …→done]`
#     commit (buildTickMessage, T-367) that names it FIRST. A ticket folded
#     into that same beat's anonymous `(+N)` tail (more than one ticket closed
#     in one beat) leaves no attributable evidence there, so it falls back to
#     its own `closed:` date at (local) midnight — design §2.2 states this
#     fallback explicitly.
#   - the code repo's commit SUBJECTS (never body — a body mention is the
#     commit-message rule's own gap, design §2.2's `7fe0564`/T-491 measurement,
#     not W7's) for a trailing `(T-NNN…)` trailer naming that ticket.
#
# Degrade-never-raise: no meta.git, no code `.git`, or either git call failing
# all fall through to `[]` / an empty map — a silence, never a claim.

META_STATUS_DONE_RE = re.compile(
    r"^(T-(?:[A-Z][A-Z0-9]*-)?\d+) \[status-change: [a-z-]+→([a-z-]+)\]")
CODE_TRAILER_GROUP_RE = re.compile(r"\(([^()]*)\)\s*$")
CODE_TRAILER_TICKET_RE = re.compile(r"T-(?:[A-Z][A-Z0-9]*-)?\d+")


def _parse_git_iso(s):
    """`git log --date=iso-strict` (`%cI`) or a bare `YYYY-MM-DD` → a tz-aware
    datetime, naive input pinned to UTC (same convention `days_since` above
    uses) so every comparison this check makes is apples-to-apples. None on
    anything unparsed — the caller treats that exactly like no evidence."""
    try:
        dt = datetime.fromisoformat(str(s).strip())
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _meta_status_done_times(root):
    """ticket id -> the LATEST meta-git commit datetime whose subject is a
    `[status-change: …→done]` beat naming that ticket FIRST. Absent for a
    ticket that was always the batch beat's anonymous extra, or that has no
    meta history at all (created already `done`, or predates the meta split)
    — the caller falls back to `closed:`."""
    gd = meta_git_dir(root)
    if not (gd / "HEAD").exists():
        return {}
    try:
        r = _meta_git(root, ["log", "--date=iso-strict", "--format=%cI%x00%s"])
    except (OSError, subprocess.SubprocessError):
        return {}
    if r.returncode != 0:
        return {}
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split("\x00", 1)
        if len(parts) != 2:
            continue
        date_iso, subject = parts
        m = META_STATUS_DONE_RE.match(subject)
        if not m or m.group(2) != "done":
            continue
        dt = _parse_git_iso(date_iso)
        if dt is None:
            continue
        tid = m.group(1)
        if tid not in out or dt > out[tid]:
            out[tid] = dt
    return out


def ticket_close_drift_warnings(root, tickets):
    """W7 — one line per DONE ticket with >=1 code-git commit whose subject
    trailer `(T-NNN…)` names it strictly after its close time."""
    done_at = _meta_status_done_times(root)
    cr = code_root(root)
    try:
        r = _git(["log", "--date=iso-strict", "--format=%H%x00%cI%x00%s"], cr)
    except (OSError, subprocess.SubprocessError):
        return []
    if r.returncode != 0:
        return []
    commits = []
    for line in r.stdout.splitlines():
        parts = line.split("\x00", 2)
        if len(parts) != 3:
            continue
        sha, date_iso, subject = parts
        dt = _parse_git_iso(date_iso)
        if dt is None:
            continue
        g = CODE_TRAILER_GROUP_RE.search(subject)
        if not g:
            continue
        ids = CODE_TRAILER_TICKET_RE.findall(g.group(1))
        if ids:
            commits.append((sha, dt, ids))
    if not commits:
        return []

    warns = []
    for tid, row in tickets.items():
        if row.get("status") != "done":
            continue
        closed_at = done_at.get(tid)
        if closed_at is None:
            closed = row.get("closed")
            if not (isinstance(closed, str) and closed.strip()):
                continue
            m = re.match(r"\d{4}-\d{2}-\d{2}", closed.strip())
            if not m:
                continue
            closed_at = _parse_git_iso(m.group(0))
            if closed_at is None:
                continue
        hits = sorted(
            ((sha, dt) for sha, dt, ids in commits if tid in ids and dt > closed_at),
            key=lambda x: x[1])
        if hits:
            shas = ", ".join(sha[:7] for sha, _ in hits)
            warns.append(f"{tid}: {len(hits)} commit(s) after close ({shas}) — "
                         f"reopen it or split the work into a ticket with deps: [{tid}]")
    return warns


# ── doctor: edges table · C1/C2 (T-674 slice 2c) ──────────────────────────────
#
# Design SoT: docs/artifacts/v1.10/linkage-design.md §4 · §2 (C1/C2). This
# slice adds the ONE thing every prior slice deliberately deferred: a derived
# `edges` table in `.prdt/index.db` materialising E1·E2·E3·E4·E5·E6 (never
# hand-maintained — `rebuild_edges` is the only writer, called from both the
# cold `derive_all_slices` path and the explicit `rebuild_index` re-derive,
# same dual-call shape `tickets`/`wiki_pages` already have). `resolved` reuses
# each edge's own doctor-warning predicate (E1-E6 above) — never a second
# notion of "exists". `rel='cites'` (C1) is in the CHECK domain per design §4
# but this slice writes no `cites` rows — dispatch acceptance lists exactly
# six rels (feature · ticket · version · deps · artifact_ticket · prd_item).
#
# C1 widens `wiki_lint`'s `[[…]]` scan to docs/prd/** and docs/tickets/** (dead
# links + live citations of a superseded page, excluding the `### 이 버전이
# 뒤집은 것 (reversed)` section's rows from the superseded half only — a
# reversed row's target is EXPECTED to be superseded, T-663 handoff). C2 lets
# a `[[machine:<page>]]` citation resolve against the machine store anywhere
# wiki_lint runs (fixing the same gap inside docs/wiki/** itself), and adds a
# separate doctor check: shared discipline text (doctrine/contracts/habit/
# playbooks — never `overrides/`, which is inherently machine-scoped) may
# never cite a machine-store page by name (T-619: a shared `smoke` playbook
# line sent a dead machine-page pointer to another machine).


def _edge_rows(root, trows, tickets, pages, st):
    """[(src, rel, dst, resolved)] for E1·E2·E3·E4·E5·E6 — a pure function of
    already-scanned rows/pages/state, so it costs nothing extra to run from
    the cold index-derive path. Reuses the exact predicate each edge's own
    doctor warning already tests (wiki_ticket_edge_warnings / _version_edge /
    ticket_graph / artifact_ticket_edge / prd_item_edge above) rather than a
    second "does this resolve" definition."""
    root = Path(root)
    rows = []
    cfg = read_json(root / ".prdt" / "config.json")
    cfg = cfg if isinstance(cfg, dict) else {}
    vocab, _probs = read_feature_vocab(cfg)
    alias_owner = set()
    if vocab:
        for ent in vocab.values():
            alias_owner.update(ent["aliases"])
    versions = version_set_from_disk(root, st)
    prd_item_cache = {}

    for t in trows:
        tid = t["id"]
        fv = t.get("feature")
        if isinstance(fv, str) and fv.strip():
            fv = fv.strip()
            resolved = 1 if (vocab is None or fv in vocab or fv in alias_owner) else 0
            rows.append((tid, "feature", fv, resolved))
        for d in t.get("deps") or []:
            if isinstance(d, str) and d.strip():
                d = d.strip()
                rows.append((tid, "deps", d, 1 if d in tickets else 0))
        fm, _ = parse_frontmatter(root / t["path"])
        raw = fm.get("prd_item")
        if isinstance(raw, str) and raw.strip():
            raw = raw.strip()
            m = PRD_ITEM_RE.match(raw)
            if not m:
                rows.append((tid, "prd_item", raw, 0))
            else:
                version_str, key = m.group(1), m.group(2)
                if version_str not in prd_item_cache:
                    prd_item_cache[version_str] = _prd_item_keys_for_version(root, st, version_str)
                rows.append((tid, "prd_item", raw, 1 if key in prd_item_cache[version_str] else 0))

    for pg in pages:
        tv = pg.get("ticket")
        if isinstance(tv, str) and tv.strip():
            tv = tv.strip()
            resolved = 1 if (TICKET_ID_RE.match(tv) and tv in tickets
                             and tickets[tv]["status"] != "dropped") else 0
            rows.append((pg["name"], "ticket", tv, resolved))
        vv = pg.get("version")
        if isinstance(vv, str) and vv.strip():
            vv = vv.strip()
            k = _version_id_canon(vv)
            rows.append((pg["name"], "version", vv, 1 if k is not None and k in versions else 0))

    for _prod, (bucket, relp), e in _all_artifact_entries(root):
        tv = e.get("ticket")
        if tv is None:
            continue
        tv_str = tv.strip() if isinstance(tv, str) else str(tv)
        resolved = 1 if (isinstance(tv, str) and TICKET_ID_RE.match(tv_str)
                         and tv_str in tickets) else 0
        rows.append((f"{bucket}/{relp}", "artifact_ticket", tv_str, resolved))
    return rows


def rebuild_edges(root, con, trows, tickets, pages, st):
    """The only writer of `edges` — DELETE + re-INSERT, whole table, every
    time (same "derived, never hand-maintained" posture as `reindex_tickets`)."""
    con.execute("DELETE FROM edges")
    rows = _edge_rows(root, trows, tickets, pages, st)
    con.executemany("INSERT INTO edges VALUES (?,?,?,?)", rows)
    con.commit()
    return rows


def _reversed_section_lines(text):
    """Line numbers (1-based) inside the ONE `### 이 버전이 뒤집은 것
    (reversed)` section of `text`, if it has one — same heading-to-next-H3
    span P1 grades (design linkage §2.4, `_prd_reversed_section_warnings`).
    A citation in this range is an EXPECTED superseded reference — the
    section's whole point is naming what this round overturned — so C1's
    superseded-citation warning excludes these lines; the dead-link half
    still applies everywhere (a reversed target must still exist)."""
    lines = _md_structural_lines(text)
    heading_ln = next((ln for ln, line in lines if line == PRD_REVERSED_HEADING), None)
    if heading_ln is None:
        return set()
    later_h3 = sorted(ln for ln, line in lines if ln > heading_ln and line.startswith("### "))
    end_ln = later_h3[0] if later_h3 else None
    return {ln for ln, _ in lines if ln > heading_ln and (end_ln is None or ln < end_ln)}


def _prd_and_ticket_files(root):
    root = Path(root)
    out = []
    for _prod, prd_dir in product_docs_dirs(root, "prd"):   # T-1214: every product's PRD
        if (prd_dir / "PRD.md").is_file():
            out.append(prd_dir / "PRD.md")
        if (prd_dir / "versions").is_dir():
            out += sorted((prd_dir / "versions").glob("*.md"))
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if tdir.is_dir():
            out += sorted(tdir.rglob("T-*.md"))
    return out



# Fenced ``` … ``` blocks are already dropped by `_md_structural_lines` before
# a line ever reaches here. That misses the other shape docs/tickets/** backlog
# scripts quote a bash idiom in: a single-backtick inline code span on an
# ordinary prose line (e.g. `` `[[ "${BASH_SOURCE[0]}" == "$0" ]]` `` or
# ``` `^[[:space:]]*status:` ```, measured 2026-09-23 across docs/tickets/v0.4
# and v0.5 backlog tickets) — `[[` there is bash test/glob syntax, not a
# wikilink, and must never be scanned as one. Dropping the span outright (not
# just unwrapping it) also means a *literal* `[[decision--x]]` shown as a code
# example reads as prose-quoted-as-code, never as a real citation — the same
# treatment a fenced block already gets.
_INLINE_CODE_SPAN_RE = re.compile(r"`[^`\n]+`")


def prd_ticket_link_warnings(root):
    """C1 — widen the `[[…]]` scan to docs/prd/** (PRD.md + closed
    versions/*.md) and docs/tickets/** (design linkage §2 C1): dead links
    (target resolves to neither store) and a live citation of a superseded
    page. A `machine:` prefixed target resolves against the machine store
    (§2 C2) — the same resolution the fix to `wiki_lint` below gives
    docs/wiki/** links. Real cases this catches (design §2 C1, measured
    2026-09-22): `PRD.md` citing superseded `decision--gui-round-v1.10`
    (outside the reversed section) · `versions/v1.9.md` citing superseded
    `decision--prd-single-file` and `decision--gui-round-v1.10`."""
    root = Path(root)
    prods = project_products(root)
    views = {}   # T-1218: a file in docs/<p>/ resolves bare names in p's view, never the current product's

    def proj_view(f):
        p = _product_from_docs_path(root, f, prods)
        if p not in views:
            views[p] = {pg["name"]: pg for pg in scan_wiki(root, p)}
        return views[p]
    mach_pages = {p["name"]: p for p in scan_machine_wiki()}
    warns = []
    for f in _prd_and_ticket_files(root):
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        proj_pages = proj_view(f)
        reversed_lines = _reversed_section_lines(text)
        rel = f.relative_to(root)
        for ln, line in _md_structural_lines(text):
            for target in WIKILINK.findall(_INLINE_CODE_SPAN_RE.sub("", line)):
                machine = target.startswith(MACHINE)
                store = mach_pages if machine else proj_pages
                pg = store.get(target)
                if pg is None:
                    label = "machine wiki" if machine else "wiki"
                    warns.append(f"{rel}:{ln}: [[{target}]] does not exist ({label})")
                elif pg["status"] == "superseded" and ln not in reversed_lines:
                    warns.append(f"{rel}:{ln}: cites superseded [[{target}]]")
    return warns


# Real page-name shape only — `machine:fact--<page>` (a template placeholder,
# curate-wiki.md) and `machine:fact--*` (a wildcard, inject-edit.md) both stay
# unmatched on purpose, so a teaching example does not misfire. Separator class
# is `[.-]` (T-663's revision, PRD_REVERSED_ROW_RE) — this is a page-name match
# too, so a dotted slug (`decision--v1.10-structure-round`) must resolve here
# the same way it does everywhere else this slice matches page names.
MACHINE_WIKI_CITE_RE = re.compile(
    r"\bmachine:(?:decision|fact|learning|feature|retro|term)--[a-z0-9]+(?:[.-][a-z0-9]+)*\b")


def _shared_discipline_docs(droot):
    """doctrine.md (one level ABOVE the discipline mirror, `prdt_home()`-
    sibling — same layout the repo checkout uses: `packages/core/doctrine.md`
    beside `packages/core/discipline/`) + contracts.md + every contracts/*.md
    annex + each persona's habit.md + playbooks/*.md. Never `overrides/` —
    that store is inherently machine-scoped (curate-wiki.md's own prescribed
    form is an override line citing a machine page), so it is the ONE place a
    `machine:<page>` citation is legal by design."""
    if droot is None or not droot.is_dir():
        return []
    out = []
    doctrine = droot.parent / "doctrine.md"
    if doctrine.is_file():
        out.append(doctrine)
    contracts = droot / "contracts.md"
    if contracts.is_file():
        out.append(contracts)
    cdir = droot / "contracts"
    if cdir.is_dir():
        out += sorted(cdir.glob("*.md"))
    for persona in ("po", "designer", "developer", "qa"):
        pdir = droot / persona
        h = pdir / "habit.md"
        if h.is_file():
            out.append(h)
        pbdir = pdir / "playbooks"
        if pbdir.is_dir():
            out += sorted(p for p in pbdir.glob("*.md") if p.name != "_index.md")
    return out


def discipline_machine_citation_warnings(droot):
    """C2's second half — shared discipline text (doctrine/contracts/habit/
    playbooks) citing a machine-store page by name is a portability break:
    the citation reaches every machine this discipline mirrors to, but the
    page lives on one (T-619: a shared `smoke` playbook line sent this
    machine's VM name and a `fact--qa-cua-vm` pointer to another machine,
    where the page did not exist). FAMILY_DE — this is discipline text
    disagreeing with its own delivery guarantee, not project data.

    Returns `Advisory` (T-674 slice 2c follow-up), not a plain list: design
    linkage §2 C2 says "doctor warns" — a ⚠ line a person reads, not a
    discipline↔execution MISMATCH the verdict's violation count should move
    on. A bare list here would count every hit as a violation and flip a
    repo's FAMILY_DE verdict to `violations` the moment it finds one, which
    is not what the design asked for."""
    warns = []
    for doc in _shared_discipline_docs(droot):
        try:
            text = doc.read_text(encoding="utf-8")
        except OSError:
            continue
        for m in MACHINE_WIKI_CITE_RE.finditer(text):
            warns.append(f"discipline: {doc} cites {m.group(0)} — shared text "
                         f"(discipline/playbook/annex) cannot cite a machine-store "
                         f"page (design linkage §2 C2); move it to an override line")
    return Advisory(warns)


# ── discipline delivery (T-577) ───────────────────────────────────────────────
# The largest member of the discipline↔execution family, and until this slice
# invisible to it: the session-start hook's payload was 44,915 B in ONE hook
# output, the harness persisted anything over 10,000 chars and injected a 2 KB
# preview, so contracts.md and po/habit.md reached no persona on this machine
# while every line cap above read green. The hook now splits the set into
# parts (one registered hook command each) and owns the budget numbers; doctor
# does not re-implement the split — it asks the hook for its plan (`--plan`) and
# reports what the plan says: delivered bytes, parts needed, slots registered.
#
# T-580 — two sizes, and the budget applies to exactly one of them. `docs_bytes`
# is the documents (what the parts CARRY); `wire_bytes` is the sum of the rendered
# parts (what the hook commands EMIT — each part's additionalContext string, part
# header + delimiters + footer included, the string the harness measures against
# its 10,000-char persistence threshold). Until T-580 the summary printed the
# documents figure while `largest` was a rendered part, so the total sat ~1.4 KB
# per part under what shipped (measured qa: 26,296 B printed, 34,021 B emitted).
# The line now leads with the wire, names the documents figure beside it, and the
# gate compares every DELIVERED part against the limit the hook packed it under
# (`parts[].limit` — the budget, less the onboarding reserve on po part 1). The
# per-persona total has no threshold of its own: parts are separate commands, so
# the only cap on the total is the slot count, reported separately.
DISCIPLINE_PERSONAS = ("po", "designer", "developer", "qa")
_DELIVERY_PLANS = {}


def _session_start_hook_path():
    """The hook that is actually BOUND (install mirror) first, the repo copy next
    to this file as fallback — same preference order as `discipline_root()`."""
    for cand in (prdt_home() / "hooks" / "prdt-session-start.sh",
                 Path(__file__).resolve().parent / "hooks" / "prdt-session-start.sh"):
        if cand.is_file():
            return cand
    return None


def discipline_delivery_plan(droot, persona):
    """The hook's own split for `persona` over `droot`, as the JSON it prints for
    `--plan`; None when the hook is absent or its plan could not be read. Cached
    per (hook, root, persona) so the roster's three consumers cost one run each."""
    hook = _session_start_hook_path()
    if hook is None:
        return None
    key = (str(hook), str(droot), persona)
    if key not in _DELIVERY_PLANS:
        env = dict(os.environ)
        env["PRDT_HOME"] = str(prdt_home())
        env["PRDT_DISCIPLINE"] = str(droot)
        plan = None
        try:
            # stdin closed on purpose: a pre-T-577 mirror hook knows no `--plan`
            # and reads its event from stdin — inheriting the terminal would hang.
            r = subprocess.run(["bash", str(hook), "--plan", persona], capture_output=True,
                               text=True, env=env, timeout=60, stdin=subprocess.DEVNULL)
            if r.returncode == 0 and r.stdout.strip():
                out = json.loads(r.stdout)
                # an old hook answers with its payload envelope, not a plan
                plan = out if isinstance(out, dict) and "parts_needed" in out else {"legacy": True}
        except (OSError, ValueError, subprocess.TimeoutExpired):
            plan = None
        _DELIVERY_PLANS[key] = plan
    return _DELIVERY_PLANS[key]


def _plan_docs_bytes(plan):
    """Documents carried; `total_bytes` is the pre-T-580 name of the same sum."""
    return plan.get("docs_bytes", plan.get("total_bytes")) or 0


def _plan_wire_bytes(plan):
    """Bytes the slot commands emit for this persona: the plan's own figure, or the
    sum of its delivered parts for a bound hook that predates the key."""
    if plan.get("wire_bytes") is not None:
        return plan["wire_bytes"]
    return sum(p["bytes"] or 0 for p in plan.get("parts") or [])


def discipline_delivery_warnings(droot):
    """Violations: a persona's set needs more parts than there are registered
    slots (the tail never runs — part 1 says so in-session, doctor says so here),
    a single line is larger than a whole part (withheld from injection), or a
    delivered part is larger on the wire than the limit it was packed under (the
    harness would persist it and inject a 2 KB preview — the T-577 failure
    itself, so this is gated on the RENDERED size, never on the documents)."""
    if not droot:
        return Skipped("no discipline root — nothing is delivered to check")
    if _session_start_hook_path() is None:
        return Skipped("prdt-session-start.sh found in neither the install mirror nor the repo — "
                       "the delivery plan cannot be computed")
    warns = []
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if plan is None:
            # one line, not one per persona: the cause is the hook, not the persona
            # (the legacy branch below collapses the same way).
            if persona == DISCIPLINE_PERSONAS[0]:
                warns.append(f"discipline delivery: no plan could be read from the bound hook "
                             f"{_session_start_hook_path()} (`--plan` printed nothing for any persona) — a mirror "
                             f"hook that predates part delivery (T-577) answers exactly like this and still injects "
                             f"the whole set as ONE output the harness persists past 10,000 chars, so contracts and "
                             f"habit are NOT reaching sessions; re-run install.sh to resync the hooks")
            continue
        if plan.get("legacy"):
            if persona == DISCIPLINE_PERSONAS[0]:
                warns.append(f"discipline delivery: the bound hook {_session_start_hook_path()} predates part "
                             f"delivery (no `--plan`) — it still injects the whole set as ONE hook output, which "
                             f"the harness persists past 10,000 chars and replaces with a 2 KB preview: contracts "
                             f"and habit are NOT reaching sessions on this machine; re-run install.sh to resync the hooks")
            continue
        if not _plan_docs_bytes(plan):
            continue
        need, slots, budget = plan["parts_needed"], plan["slots"], plan["budget_bytes"]
        for p in plan.get("parts") or []:
            limit = p.get("limit", budget)
            if p.get("bytes") is not None and p["bytes"] > limit:
                warns.append(f"discipline delivery: prdt-{persona} part {p['n']}/{need} is {p['bytes']:,} B on the wire — "
                             f"over the {limit:,} B this slot may emit (budget {budget:,} B/part), so the harness "
                             f"persists it and the persona gets a 2 KB preview instead of that part; the hook's "
                             f"split did not converge — shorten the longest lines/sections it carries")
        if need > slots:
            lost = sorted({u["label"] for u in plan["undelivered"]})
            warns.append(f"discipline delivery: prdt-{persona} needs {need} parts of ≤{budget} B but only "
                         f"{slots} hook slot(s) exist — {', '.join(lost)} never reach the session "
                         f"(part 1 says so in-session); add slots (hook-manifest.json + a byte-identical "
                         f"prdt-session-start-p<k>.sh) and re-run install.sh")
        for o in plan.get("oversized") or []:
            warns.append(f"discipline delivery: {o['label']} line {o['line']} is {o['bytes']} B — larger than one "
                         f"{budget}-byte part, so it is withheld from injection with a notice; split that line")
    return warns


def discipline_delivery_headroom(droot):
    """Advisory: the set still fits, with at most one spare slot — the next fold
    into contracts/habit goes undelivered. Not a mismatch yet, worth reading."""
    if not droot or _session_start_hook_path() is None:
        return Skipped("delivery plan unavailable — see `discipline delivery`")
    lines = []
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if not plan or plan.get("legacy") or not _plan_docs_bytes(plan):
            continue
        need, slots = plan["parts_needed"], plan["slots"]
        if 0 <= slots - need <= 1:
            lines.append(f"discipline delivery: prdt-{persona} uses {need} of {slots} part slots — "
                         f"{'no' if slots == need else 'one'} spare part before growth in contracts.md / "
                         f"{persona}/habit.md stops being delivered")
    return Advisory(lines)


def discipline_delivery_summary(droot):
    """The one informational line doctor prints every run: delivered bytes per
    persona against the budget — what the acceptance of T-577 asks to be
    REPORTED, not only gated. Leads with the WIRE figure (T-580): the bytes the
    part commands emit, which is what `largest` is a member of and what the
    per-part budget applies to; the documents figure follows, labeled."""
    if not droot or _session_start_hook_path() is None:
        return None
    cells, budget, threshold, slots = [], None, None, None
    for persona in DISCIPLINE_PERSONAS:
        plan = discipline_delivery_plan(droot, persona)
        if not plan or plan.get("legacy") or not _plan_docs_bytes(plan):
            continue
        budget, threshold, slots = plan["budget_bytes"], plan["threshold_chars"], plan["slots"]
        biggest = max([p["bytes"] or 0 for p in plan["parts"]] + [0])
        cells.append(f"{persona} {_plan_wire_bytes(plan):,} B wire ({_plan_docs_bytes(plan):,} B docs) → "
                     f"{plan['parts_needed']} parts (largest {biggest:,} B)")
    if not cells:
        return None
    return (f"doctor: discipline delivery — {' · '.join(cells)} · budget ≤{budget:,} B/part, gated on the wire "
            f"(wire = the additionalContext each part command emits, part header + delimiters + footer included — "
            f"the string the harness persists over {threshold:,} chars; docs = the discipline files the parts carry; "
            f"measured Claude Code 2.1.260) · {slots} part slots (hook files)")


# ── T-1552: moment registry (T-1207 M2) ────────────────────────────────────────
# `discipline/moments/<moment>.md` — a frame the hook its frontmatter names
# renders on the moment's first arrival in a session. The REGISTRY is parsed by
# prdt-session-start.sh alone (it decides what each session start carries) and
# reported in its `--plan` JSON as `moments`; doctor reads it from there, the
# same no-second-parser rule as the delivery plan above. Fire evidence:
# `$PRDT_HOME/run/moments/<session_id>/` is created by session start part 1 while
# any moment is installed, emptied on compact, and holds one file per moment the
# session's hooks marked (`prdt moment mark`).
MOMENT_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
MOMENT_SID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MOMENT_RECENT_SESSIONS = 20   # "recent" = the newest this many session dirs …
MOMENT_RECENT_DAYS = 14       # … touched within this many days


def moment_registry(droot):
    """The registered moments as the bound hook's plan reports them; None when
    the plan is unavailable or predates the registry (no `moments` key)."""
    plan = _moment_plan(droot)
    return plan["moments"] if plan else None


def _moment_plan(droot):
    if not droot or _session_start_hook_path() is None:
        return None
    plan = discipline_delivery_plan(droot, DISCIPLINE_PERSONAS[0])
    if not plan or plan.get("legacy") or not isinstance(plan.get("moments"), list):
        return None
    return plan


def _moment_pairs(m):
    """[(event, hook basename)] a moment names. `event` / `hook` may list several
    values joined by ` · ` with a parenthesised note (`PreToolUse (backstop)`):
    equal counts pair by position, one hook serves every event, otherwise each
    hook is paired with no event (None — registered on any event will do)."""
    def split(v):
        return [x.strip().split()[0] for x in str(v or "").split("·") if x.strip()]
    evs, hooks = split(m.get("event")), [h.rsplit("/", 1)[-1] for h in split(m.get("hook"))]
    if len(evs) == len(hooks):
        return list(zip(evs, hooks))
    if len(hooks) == 1:
        return [(e, hooks[0]) for e in evs] or [(None, hooks[0])]
    return [(None, h) for h in hooks]


def moment_hook_warnings(droot):
    """Violations: a moment file the registry could not read whole (its errors
    as the hook parsed them), or a moment whose hook is not installed — absent
    from the hooks mirror, or not registered in settings.json on the event the
    moment names. A moment whose hook never runs is a frame no session gets."""
    plan = _moment_plan(droot)
    if plan and plan.get("moments_error"):
        # the hook fell back to the no-moment set: every moment frame is off
        return [f"moments: the session-start hook could not read the moment registry "
                f"({plan['moments_error']}) — it delivers the set WITHOUT any moment section; "
                f"fix the file under {droot / 'moments'}"]
    moments = plan["moments"] if plan else None
    if moments is None:
        return Skipped("moment registry unavailable — the bound session-start hook predates it (T-1552) "
                       "or its plan could not be read (see `discipline delivery`)")
    if not moments:
        return []
    warns = []
    for m in moments:
        for e in m.get("errors") or []:
            warns.append(f"moments: {m.get('path')}: {e}")
    hooks_dir = prdt_home() / "hooks"
    if not hooks_dir.is_dir():
        return warns or Skipped(f"no install mirror at {hooks_dir} — moment hooks cannot be checked")
    settings = read_json(claude_settings_path())
    per_event = {}
    if isinstance(settings, dict) and isinstance(settings.get("hooks"), dict):
        for event, entries in settings["hooks"].items():
            for entry in entries if isinstance(entries, list) else []:
                for h in (entry.get("hooks") or []) if isinstance(entry, dict) else []:
                    cmd = h.get("command") if isinstance(h, dict) else None
                    if isinstance(cmd, str):
                        per_event.setdefault(str(event), []).append(cmd)
    for m in moments:
        for ev, hook in _moment_pairs(m):
            if not (hooks_dir / hook).is_file():
                warns.append(f"moments: `{m['moment']}` names hook {hook}, which is not installed in {hooks_dir} — "
                             f"that moment's frame reaches no session")
                continue
            cmds = per_event.get(ev, []) if ev else [c for cs in per_event.values() for c in cs]
            if not any(hook in c for c in cmds):
                warns.append(f"moments: `{m['moment']}` names hook {hook} on {ev or 'its event'}, but "
                             f"{claude_settings_path()} registers it there nowhere — that moment's frame "
                             f"reaches no session; re-run install.sh")
    return warns


def moment_fire_notes(droot):
    """Informational, never a warning: a registered moment with no mark in any
    recent session dir. Says nothing without a recent session to count."""
    moments = moment_registry(droot)
    run = prdt_home() / "run" / "moments"
    if not moments or not run.is_dir() or run.is_symlink():
        return []
    cutoff = datetime.now(timezone.utc).timestamp() - MOMENT_RECENT_DAYS * 86400
    sessions = []
    try:
        for d in run.iterdir():
            if MOMENT_SID_RE.match(d.name) and d.is_dir() and not d.is_symlink():
                mt = d.stat().st_mtime
                if mt >= cutoff:
                    sessions.append((mt, d))
    except OSError:
        return []
    sessions = [d for _, d in sorted(sessions, reverse=True)[:MOMENT_RECENT_SESSIONS]]
    if not sessions:
        return []
    out = []
    for m in moments:
        name = m.get("moment") or ""
        if not any((d / name).is_file() for d in sessions):
            out.append(f"doctor: moment `{name}` has not fired in the last {len(sessions)} session(s) "
                       f"({run}, {MOMENT_RECENT_DAYS} days) — informational; hook {m.get('hook')}, "
                       f"fires_on {m.get('fires_on')}")
    return out


# T-1559 (T-1207 M9): an override line `- @<moment>: <text>` is carried at that moment. The hooks
# (prdt-overrides-inject.sh / prdt-project-overrides-inject.sh) honor a mark only when a registered,
# error-free moment names the file's persona; any other mark renders at session start as written and is
# named here. The mark grammar below is the twin of PRDT_MARK_PY in both hooks (a test pins them).
OVERRIDE_MARK_RE = re.compile(r"^[ \t]*[-*][ \t]+@([a-z0-9][a-z0-9-]{0,63}):(?:[ \t]+.*)?$")


def _moment_personas(v):
    t = v if isinstance(v, list) else re.split(r"[^a-z*]+", str(v or "").lower())
    t = {str(x).strip().lower() for x in t if str(x).strip()}
    return set(PERSONAS) if t & {"all", "any", "*"} else t


def override_mark_warnings(root, droot):
    """Violations-as-warnings: an override line marked for a moment no registered moment of that file's
    persona answers to (a typo, a moment of another persona, a worker file's mark). The hook still renders
    the line at session start — this row names it. Skipped without a readable registry; silent with none."""
    moments = moment_registry(droot)
    if moments is None:
        return Skipped("moment registry unavailable — override marks cannot be checked")
    if not moments:
        return []
    warns = []
    for label, d in (("machine", prdt_home() / "overrides"), ("project", root / ".prdt" / "overrides")):
        for persona in PERSONAS:
            f = d / f"{persona}.md"
            if not f.is_file():
                continue
            try:
                lines = f.read_bytes().decode("utf-8").split("\n")   # LF-only (no universal newlines), as the hooks split
            except (OSError, UnicodeDecodeError):
                continue
            known = {m.get("moment") for m in moments if isinstance(m, dict) and not m.get("errors")
                     and persona in _moment_personas(m.get("persona"))}
            for n, raw in enumerate(lines, 1):
                m = OVERRIDE_MARK_RE.match(raw)
                if m and m.group(1) not in known:
                    warns.append(f"override: {label} {persona}.md L{n} is marked @{m.group(1)}, which no moment of "
                                 f"{persona} answers to — the line is rendered at session start as written "
                                 f"(typo? a moment of another persona? worker files carry no moments)")
    return warns


MOMENT_LOST_EXIT = 3   # `prdt moment mark --claim`: the mark already existed (prdt-user-prompt.sh reads it)


class MomentMarkError(Exception):
    """A mark that could not be recorded; `cmd_moment` turns it into the CLI's exit message."""


def moment_mark(name, sid, claim=False):
    """Record a moment's first arrival in $PRDT_HOME/run/moments/<sid>/<moment>
    (symlink-safe). An existing mark is kept (first arrival wins). Returns True
    when THIS call created the mark. `claim=True` creates it O_EXCL, so of N
    parallel callers exactly one gets True (T-1556: a stat-then-rename mark let
    two parallel tool calls both see "absent" and both fire the frame); the
    plain path keeps `state_write`. Raises MomentMarkError."""
    if not MOMENT_NAME_RE.match(name or ""):
        raise MomentMarkError(f"prdt moment: `{name}` is not a moment name (a-z, 0-9, -)")
    if not MOMENT_SID_RE.match(sid or ""):
        raise MomentMarkError("prdt moment: --session takes the hook payload's session_id (A-Z a-z 0-9 _ -)")
    home = prdt_home()
    if not home.is_dir():
        raise MomentMarkError(f"prdt moment: {home} does not exist — nothing installed to mark under")
    droot = discipline_root()
    if not droot or not (droot / "moments" / f"{name}.md").is_file():
        raise MomentMarkError(f"prdt moment: no moment file registers `{name}` "
                              f"({(droot / 'moments') if droot else 'no discipline root'}) — nothing marked")
    target = home / "run" / "moments" / sid / name
    # 0700 at every level, the same as session start creates them (run/ is private)
    try:
        dfd = os.open(home, os.O_RDONLY | os.O_DIRECTORY)
        try:
            for part in ("run", "moments", sid):
                try:
                    os.mkdir(part, 0o700, dir_fd=dfd)
                except FileExistsError:
                    pass
                nfd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
                os.close(dfd); dfd = nfd
        finally:
            os.close(dfd)
    except OSError:
        raise MomentMarkError(f"prdt moment: {home / 'run' / 'moments' / sid} is not a plain directory — not followed, nothing marked")
    fd, _bad = state_open_dir(home, ("run", "moments", sid), create=False)
    if fd is None:
        raise MomentMarkError(f"prdt moment: {home / 'run' / 'moments' / sid} is not a plain directory — not followed, nothing marked")
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") + "\n"
    try:
        if claim:
            try:
                nfd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            except FileExistsError:
                return False
            try:
                os.write(nfd, stamp.encode("ascii"))
            finally:
                os.close(nfd)
            return True
        try:
            os.stat(name, dir_fd=fd, follow_symlinks=False)
            return False
        except FileNotFoundError:
            pass
    finally:
        os.close(fd)
    state_write(home, target, stamp, mode=0o600)
    return True


def cmd_moment(args):
    """`prdt moment mark <moment> --session <sid>` — a hook's call when it renders
    a moment: records the first arrival in $PRDT_HOME/run/moments/<sid>/<moment>
    (symlink-safe, state_write). An existing mark is kept (first arrival wins);
    exit 0 either way, so a hook never fails on it. `--claim` (T-1553) creates the
    mark O_EXCL (moment_mark claim=True): exit 0 only for the one call that created
    it, MOMENT_LOST_EXIT when it already existed — a lost claim, told apart from a
    refusal (exit 1, the message on stderr)."""
    try:
        made = moment_mark(args.name or "", args.session or "", claim=bool(getattr(args, "claim", False)))
    except MomentMarkError as e:
        sys.exit(str(e))
    if getattr(args, "claim", False) and not made:
        sys.exit(MOMENT_LOST_EXIT)


def discipline_line_caps(droot):
    """Line counts are an EDITORIAL guide since T-577 (bytes gate delivery, see
    `discipline_delivery_warnings`): reported as an Advisory, never a mismatch."""
    if not droot:
        return Skipped("no discipline root — see `discipline menus`")
    lines = []
    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.exists():
            if len(cand.read_text(encoding="utf-8").splitlines()) > CAPS["doctrine.md"]:
                lines.append(f"discipline: doctrine.md exceeds {CAPS['doctrine.md']} lines")
            break
    c = droot / "contracts.md"
    if c.exists() and len(c.read_text(encoding="utf-8").splitlines()) > CAPS["contracts.md"]:
        lines.append(f"discipline: contracts.md exceeds {CAPS['contracts.md']} lines")
    for persona in DISCIPLINE_PERSONAS:
        h = droot / persona / "habit.md"
        cap = CAPS["po_habit"] if persona == "po" else CAPS["worker_habit"]
        if h.exists() and len(h.read_text(encoding="utf-8").splitlines()) > cap:
            lines.append(f"discipline: {persona}/habit.md exceeds {cap} lines")
        pdir = droot / persona / "playbooks"
        if pdir.is_dir():
            for p in pdir.glob("*.md"):
                if p.name == "_index.md":
                    if len(p.read_text(encoding="utf-8").splitlines()) > CAPS["menu"]:
                        lines.append(f"discipline: {persona} menu exceeds {CAPS['menu']} lines")
                    continue
                if body_line_count(p) > CAPS["playbook_body"]:
                    lines.append(f"discipline: {persona}/playbooks/{p.name} body exceeds {CAPS['playbook_body']} lines")
    return Advisory(lines)


def discipline_byte_caps(droot):
    """T-701: the byte-budget counterpart to `discipline_line_caps` above — a
    GATE (a plain list, counted as violations), not an Advisory. T-472/T-577
    already found the exact hole this closes: folding growth into an existing
    line adds bytes with no line-count signal, so a line-only cap can watch a
    document nearly double (contracts.md 16,391 B → 21,072 B, T-700 §evidence)
    and report nothing. Each per-document budget lives at `CAPS['<key>_bytes']`
    next to its line cap, basis written at the constant; `persona_total_bytes`
    covers the sum a persona's session-start hook actually carries, checked the
    same way, basis also at the constant."""
    if not droot:
        return Skipped("no discipline root — see `discipline menus`")
    violations = []

    def over(path, budget_key, label):
        if not path.exists():
            return
        size = path.stat().st_size
        budget = CAPS[budget_key]
        if size > budget:
            violations.append(f"discipline: {label} is {size:,} B — over its {budget:,} B budget "
                               f"(CAPS['{budget_key}']) — curate down or split (T-701)")

    for cand in (droot.parent / "doctrine.md", droot / "doctrine.md"):
        if cand.exists():
            over(cand, "doctrine_bytes", "doctrine.md")
            break
    over(droot / "contracts.md", "contracts_bytes", "contracts.md")
    for persona in DISCIPLINE_PERSONAS:
        key = "po_habit_bytes" if persona == "po" else "worker_habit_bytes"
        over(droot / persona / "habit.md", key, f"{persona}/habit.md")
        idx = droot / persona / "playbooks" / "_index.md"
        over(idx, "menu_bytes", f"{persona} menu ({persona}/playbooks/_index.md)")

    if _session_start_hook_path() is not None:
        totals = CAPS.get("persona_total_bytes") or {}
        for persona in DISCIPLINE_PERSONAS:
            plan = discipline_delivery_plan(droot, persona)
            if not plan or plan.get("legacy"):
                continue
            total = _plan_docs_bytes(plan)
            budget = totals.get(persona)
            if total and budget and total > budget:
                violations.append(f"discipline: {persona} session-start total is {total:,} B of documents — "
                                   f"over its {budget:,} B budget (CAPS['persona_total_bytes'][\"{persona}\"]) "
                                   f"— the sum this persona's hook actually carries (T-701)")
    return violations


def discipline_caps_warnings(droot):
    """Menu freshness on the discipline tree that is actually BOUND on this
    machine. No root at all is a violation, not a skip: nothing is binding any
    persona, which is the loudest discipline↔execution mismatch available.
    (Line caps moved to `discipline_line_caps` as an advisory — T-577.)"""
    if not droot:
        return ["discipline: no discipline root found (~/.prdt/discipline or repo)"]
    warns = []
    for persona in DISCIPLINE_PERSONAS:
        pdir = droot / persona / "playbooks"
        if pdir.is_dir():
            idx = pdir / "_index.md"
            if not idx.exists():
                warns.append(f"discipline: {persona} menu missing — run `prdt menus`")
            elif idx.read_text(encoding="utf-8") != menu_content(droot / persona):
                warns.append(f"discipline: {persona} menu stale vs frontmatter — run `prdt menus`")
    return warns


# ── prdt track open | review | merge (T-775, T-681 slice S4) ─────────────────
# T-1264: the command was `land` until v1.16; the user named it `merge` (it is a
# merge with the tests in front). `land` stays an alias with identical behavior
# through v1.16 and is removed in v1.17 (PRD v1.16). The lock file keeps its
# old name so a `land` from an older install and a `merge` still exclude each other.
# Design SoT: docs/artifacts/v1.11/critical-path.html, tab 「체크아웃 격리」.
# contracts/git.md ③: a parallel track is cut from `dev` by `prdt track open`
# (branch `track/<T-NNN>`), never Agent `isolation: "worktree"` — that fails
# wherever the META root is not a git work tree (PO observation 2026-09-28).
# So every git call here runs against the CODE repo (`code_root`), never the
# meta root, and the worktree sits at `<meta root>/tracks/<T-NNN>`: inside the
# project (inside a worker's permissions), outside the meta allowlist (the
# meta repo never tracks it), and not a session scratchpad that disappears.
# Adopt = PO local review (`review`) → PO commit on the track branch → `land`
# (tests on the merged tree, the base fast-forwards, branch + worktree gone).
# NO PUSH, NO REMOTE PR (T-748 A): nothing in this section names a remote, and
# `track` is exempt from the meta backup tick too (maybe_meta_backup), so a
# track command never pushes anything anywhere.
TRACK_ID_RE = re.compile(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\Z")  # T-1298: T-NNN or T-<PREFIX>-<n>
TRACK_BASES = ("dev", "main")
TRACK_LOCK = "prdt-track-land.lock"
TRACK_LOCKFILES = ("pnpm-lock.yaml", "package-lock.json", "yarn.lock")


def _tgit(args, cwd, timeout=300):
    return subprocess.run(["git", *args], cwd=str(cwd), env=_scrubbed_git_env(),
                          capture_output=True, text=True, timeout=timeout)


def _track_die(text, code=1):
    print(f"prdt track: {text}", file=sys.stderr)
    sys.exit(code)


def _track_ctx(args):
    """(root, code, tid, wt, branch) — refuses anything but a split-or-legacy
    project whose code root IS a git work tree (the meta root need not be)."""
    root = require_root()
    tid = args.ticket
    if not (isinstance(tid, str) and TRACK_ID_RE.match(tid)):
        _track_die("the ticket id must look like T-NNN", 2)
    code, err = ticket_code_root(root, tid)   # T-1529: the ticket's product repo
    if err:
        _track_die(f"{err} — a track is cut from that product's code repo")
    r = _tgit(["rev-parse", "--is-inside-work-tree"], code) if code.is_dir() else None
    if r is None or r.returncode != 0 or r.stdout.strip() != "true":
        _track_die(f"the code checkout {code} is not a git work tree — a track is cut from the code repo")
    return root, code, tid, Path(root) / "tracks" / tid, f"track/{tid}"


def _track_cfg(root):
    cfg = read_json(Path(root) / ".prdt" / "config.json") or {}
    t = cfg.get("track") if isinstance(cfg, dict) else None
    return t if isinstance(t, dict) else {}


def _track_setup_cmd(root, wt):
    """The per-worktree setup step (T-762: `pnpm install` builds core too):
    `.prdt/config.json` `track.setup` (a shell string) wins; else the
    lockfile's package manager; else none."""
    s = _track_cfg(root).get("setup")
    if isinstance(s, str) and s.strip():
        return s
    if (wt / "pnpm-lock.yaml").is_file():
        return "pnpm install --frozen-lockfile"
    if (wt / "package-lock.json").is_file():
        return "npm ci"
    if (wt / "yarn.lock").is_file():
        return "yarn install --frozen-lockfile"
    return None


def _track_test_cmd(root, wt, override):
    """The test command `land` runs on the merged tree: `--test` · config
    `track.test` · the package.json `test` script through the lockfile's
    package manager; None = refuse to land (a land without tests is not one)."""
    if isinstance(override, str) and override.strip():
        return override
    t = _track_cfg(root).get("test")
    if isinstance(t, str) and t.strip():
        return t
    pkg = read_json(wt / "package.json")
    if isinstance(pkg, dict) and isinstance(pkg.get("scripts"), dict) and pkg["scripts"].get("test"):
        pm = "pnpm" if (wt / "pnpm-lock.yaml").is_file() else "yarn" if (wt / "yarn.lock").is_file() else "npm"
        return f"{pm} test"
    return None


def _track_run(cmd, cwd, label, env=None):
    """Runs under pipefail (T-813): `--test '<cmd> | tail'` must not take tail's
    exit code, or a failing test lands as a pass."""
    print(f"{label}: {cmd}", flush=True)
    bash = shutil.which("bash")
    argv = [bash, "-o", "pipefail", "-c", cmd] if bash else ["/bin/sh", "-c", f"set -o pipefail; {cmd}"]
    r = subprocess.run(argv, cwd=str(cwd), stdout=sys.stderr, stderr=sys.stderr, env=env)
    return r.returncode


def _track_run_tee(cmd, cwd, label, env=None, timeout=None):
    """Same run as `_track_run` (pipefail, output to stderr) but also returns the output: (rc, text).
    Only the last 5000 lines are kept — the `[timeouts]` summary and vitest's own totals are at the end.
    `timeout` (T-1601, seconds): the run's whole process group is killed when it passes, rc 124."""
    import signal, threading
    print(f"{label}: {cmd}", flush=True)
    bash = shutil.which("bash")
    argv = [bash, "-o", "pipefail", "-c", cmd] if bash else ["/bin/sh", "-c", f"set -o pipefail; {cmd}"]
    tail = collections.deque(maxlen=5000)
    p = subprocess.Popen(argv, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                         text=True, errors="replace", start_new_session=timeout is not None)
    hit = []

    def _kill():
        hit.append(1)
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            pass
    timer = threading.Timer(max(0.0, timeout), _kill) if timeout is not None else None
    if timer:
        timer.start()
    try:
        for line in p.stdout:
            sys.stderr.write(line)
            sys.stderr.flush()
            tail.append(line)
        rc = p.wait()
    finally:
        if timer:
            timer.cancel()
    return (124 if hit else rc), "".join(tail)


# T-1577 — THE RULE (printed once in the merge output, TRACK_RETRY_RULE): a merge's test run that fails ONLY
# by timeout deaths is a busy machine, not a regression (nine merges lost 40-55 min each, every file green
# alone). Eligible: the relevant-tests path's own `vitest run <files>` step (never a package's extra steps or
# the whole-package fallback's bare `vitest run`): the caller passes the files the step named (`selected`),
# and every failed file must be one of them; and (T-1601, below) the whole-suite turbo run. The positive signal is the run's LAST line,
# `[timeouts] exit 1 is timeout deaths only — …` (scripts/vitest-timeout-tally.ts), which the reporter prints
# only after every globalSetup verdict (T-450 / T-703 / T-846) has run and nothing but vitest's timeout
# failures set the exit code. With it, exit 1, exactly one tally / totals block, and vitest's
# "Test Files N failed" / "Tests M failed" equal to the tally's, the merge re-runs just those test files,
# one at a time, before deciding: all green → proceed (retried files are named); anything else → the
# merge fails as before. A real failure is never retried away; unknown shape → no retry.
TRACK_RETRY_RULE = ("timeout-only failures are re-run alone: when a relevant-tests run's exit comes from timeout "
                    "deaths and nothing else (`[timeouts] exit 1 is timeout deaths only`), only those files are "
                    "re-run alone, one at a time, within a total time bound — all green merges, any other failure fails the merge. "
                    "Two paths: the relevant-tests run's own `vitest run <files>` step; and the whole-suite run, only when the "
                    "command is the default (`pnpm test` / turbo alone — never `--test` / `track.test`) and the root and the "
                    "failing package's `scripts.test` are `vitest run [&& non-vitest steps]` (no second vitest call, no --config / "
                    "--project); any other command or script shape is not re-run and blocks")
_RE_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


_RE_TALLY = re.compile(r"\[timeouts\] timeout deaths (\d+) \([^)]*\) · assertion failures (\d+)")
_RE_TIMEOUT_EXIT = re.compile(r"^\[timeouts\] exit 1 is timeout deaths only — (\d+) in (\d+) file\(s\); "
                              r"nothing else set the exit code$")


def _track_timeout_only_files(text, rc):
    """Failed test files when the run's non-zero exit is timeout deaths and nothing else, else None.
    `text` = ONE `vitest run`'s output, `rc` = its exit code."""
    text = _RE_ANSI.sub("", text or "")
    if rc != 1:
        return None
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    # the positive signal: the reporter's exit line, once, as the very last line — nothing ran after it
    ex = _RE_TIMEOUT_EXIT.match(lines[-1]) if lines else None
    if not ex or sum(1 for ln in lines if ln.startswith("[timeouts] exit ")) != 1:
        return None
    tallies = list(_RE_TALLY.finditer(text))
    tf = re.findall(r"^\s*Test Files\s+(\d+) failed", text, re.M)
    tt = re.findall(r"^\s*Tests\s+(\d+) failed", text, re.M)
    # one vitest invocation only: several tallies or totals blocks = several runs (or a run plus more)
    if len(tallies) != 1 or len(tf) != 1 or len(tt) != 1 \
            or len(re.findall(r"^\s*Test Files\s", text, re.M)) != 1:
        return None
    m = tallies[0]
    if int(m.group(2)) != 0 or int(m.group(1)) == 0 or int(ex.group(1)) != int(m.group(1)):
        return None
    deaths = int(m.group(1))
    rows = re.findall(r"^\[timeouts\]   (\S+) > .* — (?:subprocess|test|hook)$", text[m.end():], re.M)
    files = list(dict.fromkeys(rows))
    if len(rows) != deaths or not files or int(ex.group(2)) != len(files):
        return None
    # vitest's own totals must match the tally: a file that failed to load, or a failure outside a test
    # case, is in no tally row — such a run is not timeout-only
    if int(tf[0]) != len(files) or int(tt[0]) != deaths:
        return None
    if re.search(r"^\s*(?:Errors|Suites)\s+\d+ (?:error|failed)", text, re.M) or "Unhandled" in text:
        return None
    return files


# T-1601 — the whole-suite path. A merge that closes a gate lane, `--full` or `--test` runs the package's whole
# test command, which is `pnpm test` → `turbo run test`: every line carries `<pkg>:test: `, pnpm adds an
# `ELIFECYCLE` line, turbo ends with a task summary — so the T-1577 shape check (reporter line last, unprefixed)
# never matched, and `_track_run` kept no output at all: those merges were never retried. The same rule now
# reads that shape: each package's lines are judged on their own, every package that failed must be
# timeout-only, and turbo's `Failed:` list must be exactly those packages; `Tasks: S successful, T total` with
# S + failed < T means turbo cancelled or never started a task, whose tests did not run → no retry. A
# package's own steps after `vitest run && …` (the schema guard) never ran when vitest failed: they run after
# the reruns pass.
_RE_TASK_LINE = re.compile(r"^(\S+):test: ?(.*)$")
_RE_TURBO_TASKS = re.compile(r"^\s*Tasks:\s+(\d+) successful, (\d+) total\s*$", re.M)
_RE_TURBO_FAILED = re.compile(r"^\s*Failed:\s+(\S.*?)\s*$", re.M)
_RE_TASK_FAILURE_SIGN = re.compile(r"^\s*(?:Test Files|Tests)\s+\d+ failed|^\s*ELIFECYCLE|^\[timeouts\] exit ", re.M)


def _track_whole_timeout_only(text, rc):
    """{package name: [failed files]} when a whole-suite turbo run failed by timeout deaths alone, else None."""
    text = _RE_ANSI.sub("", text or "")
    if rc != 1:
        return None
    groups = {}
    for ln in text.splitlines():
        m = _RE_TASK_LINE.match(ln)
        if m:
            groups.setdefault(m.group(1), []).append(m.group(2))
    failing = {}
    for name, lines in groups.items():
        if not _RE_TASK_FAILURE_SIGN.search("\n".join(lines)):
            continue
        # pnpm prints its ELIFECYCLE line after the reporter's exit line; nothing else may follow it
        kept = [ln for ln in lines if ln.strip()]
        while kept and kept[-1].lstrip().startswith("ELIFECYCLE"):
            kept.pop()
        files = _track_timeout_only_files("\n".join(kept), 1)
        if not files:
            return None
        failing[name] = files
    if not failing:
        return None
    tm, fm = _RE_TURBO_TASKS.findall(text), _RE_TURBO_FAILED.findall(text)
    if len(tm) != 1 or len(fm) != 1:
        return None
    failed = [x.strip() for x in fm[0].split(",") if x.strip()]
    if sorted(failed) != sorted(f"{n}#test" for n in failing):
        return None
    if int(tm[0][0]) + len(failed) != int(tm[0][1]):
        return None
    return failing


def _track_script_test(pkg_dir):
    pj = read_json(Path(pkg_dir) / "package.json")
    sc = pj.get("scripts") if isinstance(pj, dict) else None
    t = sc.get("test") if isinstance(sc, dict) else None
    return t.strip() if isinstance(t, str) else None


def _track_vitest_shape_ok(script):
    """T-1601: `vitest run [&& non-vitest steps]` — the one shape whose rerun-alone loses no step: the first
    segment is exactly `vitest run` (no --config / --project / file args), and no later segment calls vitest."""
    if not isinstance(script, str):
        return False
    segs = [x.strip() for x in script.split("&&")]
    if not segs or segs[0] != "vitest run" or any(not x for x in segs):
        return False
    return not any(re.search(r"\bvitest\b", x) for x in segs[1:])


def _track_whole_rerun_ok(cmd, wt, explicit=False):
    """T-1601: the whole-suite rerun replaces the command, so it is allowed only when the command IS the default
    (`<pm> test` or `turbo run test` alone — never `--test` / `track.test`) and the root's `scripts.test` is
    `turbo run test` alone or the vitest shape. Anything else → no rerun, the merge blocks as before."""
    if explicit or not isinstance(cmd, str):
        return False
    c = cmd.strip()
    if c != "turbo run test" and c not in ("pnpm test", "yarn test", "npm test"):
        return False
    root = _track_script_test(wt)
    return root == "turbo run test" or _track_vitest_shape_ok(root)


_TRACK_RETRY_RULE_SHOWN = []
TRACK_RETRY_BUDGET_S = 900     # T-1601: the reruns together never take longer than this


def _track_load_text():
    try:
        return f"load {os.getloadavg()[0]:.1f}/{os.cpu_count() or '?'} cpus"
    except (OSError, AttributeError):
        return "load unknown"


def _track_run_retrying(cmd, cwd, label, env=None, vitests=(), runner=_track_run_tee, say=print, selected=(),
                        whole=False, log=None, budget_s=None, clock=None, load=_track_load_text):
    """`_track_run` + the T-1577 rule above. `vitests` = [(pkg, vbin)] the failed files resolve against;
    `selected` = the test files `cmd` names, relative to its package — empty (a bare `vitest run`, the
    whole package) → never retried. `whole` (T-1601) = `cmd` is the whole-suite command: its turbo output
    is read per package instead. Every rerun line goes to `say` and `log` (the merge log). Returns the exit
    code the merge decides on."""
    import time
    clock = clock or time.monotonic
    budget_s = TRACK_RETRY_BUDGET_S if budget_s is None else budget_s
    rc, text = runner(cmd, cwd, label, env)
    if rc == 0:
        return 0
    todo, extras = [], []
    if whole:
        found = _track_whole_timeout_only(text, rc)
        if not found:
            return rc
        for name, files in found.items():
            cands = [(p, v) for p, v in vitests
                     if (read_json(Path(p) / "package.json") or {}).get("name") == name]
            if len(cands) != 1 or any(not (Path(cands[0][0]) / f).is_file() for f in files) \
                    or not _track_vitest_shape_ok(_track_script_test(cands[0][0])):
                return rc
            todo += [(f, cands[0][0], cands[0][1]) for f in files]
            extras += [(c, cands[0][0]) for c in _track_pkg_extra_steps(cands[0][0])]
    else:
        files = _track_timeout_only_files(text, rc)
        named = {Path(f).as_posix() for f in selected}
        if not files or not named or any(Path(f).as_posix() not in named for f in files):
            return rc
        for f in files:
            hit = next(((p, v) for p, v in vitests if (Path(p) / f).is_file()), None)
            if hit is None:
                return rc
            todo.append((f, hit[0], hit[1]))

    def emit(line):
        say(line)
        if log:
            log(line)
    if not _TRACK_RETRY_RULE_SHOWN:
        _TRACK_RETRY_RULE_SHOWN.append(1)
        say(f"retry rule: {TRACK_RETRY_RULE}")
    emit(f"timeout deaths only — re-running {len(todo)} file(s) alone, one at a time, within {budget_s:g} s total "
         f"({load()}): {', '.join(f for f, _p, _v in todo)}")
    t0 = clock()
    for f, pkg, vbin in todo:
        left = budget_s - (clock() - t0)
        if left <= 0:
            emit(f"retry budget of {budget_s:g} s used up before {f} — the merge fails")
            return 1
        t1 = clock()
        r, _t = runner(" ".join([shlex.quote(vbin), "run", "--maxWorkers=1", shlex.quote(f)]), pkg,
                       f"retry alone ({f})", env, timeout=left)
        verdict = "pass" if r == 0 else f"FAIL (exit {r}" + (", time bound hit)" if r == 124 else ")")
        emit(f"retry alone {f}: {verdict} in {clock() - t1:.1f} s ({load()})")
        if r != 0:
            emit(f"retry of {f} failed — the merge fails")
            return r
    for c, pkg in extras:
        left = budget_s - (clock() - t0)
        if left <= 0:
            emit(f"retry budget of {budget_s:g} s used up before `{c}` — the merge fails")
            return 1
        r, _t = runner(c, pkg, f"after the reruns ({Path(pkg).name}: {c})", env, timeout=left)
        emit(f"{c}: {'pass' if r == 0 else f'FAIL (exit {r})'}")
        if r != 0:
            return r
    emit(f"retried alone, all green: {', '.join(f for f, _p, _v in todo)}")
    return 0


def _track_base(code, branch):
    r = _tgit(["config", "--get", f"branch.{branch}.prdtbase"], code)
    b = r.stdout.strip() if r.returncode == 0 else ""
    return b if b in TRACK_BASES else "dev"


# T-833 (decision T-828 「D」): where a track was cut from is a fact the tool
# knows at `open` — recorded here so a bare `land` of a track cut from `main`
# is REFUSED instead of silently merging a hotfix into `dev`. The record lives
# under $PRDT_HOME/run/tracks/<code-repo key>/<T-NNN>.json: machine scope,
# tooling-owned (contracts §Return: `run/` is written by tooling alone), and
# outside the code repo, its shared git config and the worktree — so no git
# command a worker runs in the track rewrites it (the T-784 F1 channel). Only
# `open` writes it; `land` (after a fast-forward) and `drop` remove it. It is
# never a land TARGET: its one power is to refuse a bare land, so a forged
# `main` only refuses, a forged/deleted `dev` falls back to the pre-T-833 dev
# default — `main` still moves only on an explicit `--base main` (T-784).
# Unreadable/corrupt/mismatched/symlinked → fail closed (refuse a bare land).
# T-834: a worker's writes there are denied by prdt-worktree-guard.sh; a
# record with a key given twice (`{"base":"main",…,"base":"dev"}` — json.loads
# keeps the last) is BAD, never silently read as its last value.
TRACK_RECORD_MISSING, TRACK_RECORD_BAD = object(), object()


def _no_dup_keys(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError(f"duplicate key {k!r}")
        out[k] = v
    return out


def _track_run_dir(code):
    """$PRDT_HOME/run/tracks/<code-repo key>/ — tooling-owned, outside the repo and its worktrees."""
    r = _tgit(["rev-parse", "--git-common-dir"], code)
    gd = Path(r.stdout.strip())
    gd = (gd if gd.is_absolute() else Path(code) / gd).resolve()
    key = hashlib.sha256(str(gd).encode("utf-8")).hexdigest()[:16]
    return prdt_home() / "run" / "tracks" / key


def _track_record_path(code, tid):
    return _track_run_dir(code) / f"{tid}.json"


def _track_merge_log_writer(code, tid):
    """T-1601: appends one line per call to the merge log of `tid` — $PRDT_HOME/run/track-merge-logs/<key>/<T-NNN>.log
    (tooling-owned, outside the repo). Never raises: a log that cannot be written must not fail a merge."""
    def write(line):
        try:
            home = prdt_home()
            state_append(home, home / "run" / "track-merge-logs" / _track_run_dir(code).name / f"{tid}.log",
                         f"{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')} {line}\n", mode=0o644)
        except OSError:
            pass
    return write


def _track_record_write(code, tid, branch, base):
    p = _track_record_path(code, tid)
    home = prdt_home()
    home.mkdir(parents=True, exist_ok=True)
    state_write(home, p, json.dumps({"schema": 1, "ticket": tid, "branch": branch, "base": base,
                                     "opened_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}) + "\n")


def _track_record_read(code, tid, branch):
    """'dev' | 'main' | TRACK_RECORD_MISSING | TRACK_RECORD_BAD."""
    p = _track_record_path(code, tid)
    if not os.path.lexists(p):
        return TRACK_RECORD_MISSING
    try:
        fd = os.open(str(p), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "r", encoding="utf-8") as f:
            rec = json.loads(f.read(65536), object_pairs_hook=_no_dup_keys)
    except (OSError, ValueError):
        return TRACK_RECORD_BAD
    if not (isinstance(rec, dict) and rec.get("ticket") == tid and rec.get("branch") == branch
            and rec.get("base") in TRACK_BASES):
        return TRACK_RECORD_BAD
    return rec["base"]


def _track_record_remove(code, tid):
    try:
        _track_record_path(code, tid).unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        print(f"track record not removed: {e}", file=sys.stderr)
    _track_setup_failed_clear(code, tid)


# T-1092: a land whose setup step failed leaves the merge on the track branch
# and possibly a half-removed node_modules; the next land skips the merge (base
# is already an ancestor) and so would skip setup too, then run the tests on the
# broken tree. This marker, next to the open record, remembers the failure so
# that second land stops and names the recovery instead (T-1238 ⑤: refuse, never
# auto-rerun). `--setup-done` on land is the user's word that setup was rerun.
def _track_setup_failed_path(code, tid):
    return _track_record_path(code, tid).with_name(f"{tid}.setup-failed.json")


def _track_setup_recovery(tid, branch, wt, setup, base_flag):
    """T-1355: what stays after a failed setup and the exact two commands that
    make the track landable again (an install that cannot finish may empty
    node_modules, so the tests cannot run there until setup succeeds)."""
    again = f"prdt track merge {tid}" + (f" --base {base_flag}" if base_flag else "") + " --setup-done"
    return (f"{branch} keeps the merge and {Path(wt) / 'node_modules'} may be emptied, so the tests cannot run "
            f"there until setup succeeds; recover with `cd {wt} && {setup}`, then `{again}`")


def _track_setup_failed_write(code, tid, setup):
    p = _track_setup_failed_path(code, tid)
    home = prdt_home()
    home.mkdir(parents=True, exist_ok=True)
    state_write(home, p, json.dumps({"schema": 1, "ticket": tid, "setup": setup}) + "\n")


def _track_setup_failed_read(code, tid):
    """The setup command that failed on an earlier land, or None. A marker that
    cannot be read still counts (fail closed): returns '' then."""
    p = _track_setup_failed_path(code, tid)
    if not os.path.lexists(p):
        return None
    try:
        rec = json.loads(p.read_text(encoding="utf-8"))
        cmd = rec.get("setup") if isinstance(rec, dict) else ""
        return cmd if isinstance(cmd, str) else ""
    except (OSError, ValueError):
        return ""


def _track_setup_failed_clear(code, tid):
    try:
        _track_setup_failed_path(code, tid).unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        print(f"setup-failed marker not removed: {e}", file=sys.stderr)


def _track_require_open(code, wt, branch, tid):
    if not wt.is_dir():
        _track_die(f"no track worktree at {wt} — `prdt track open {tid}` first")
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], code).returncode != 0:
        _track_die(f"branch {branch} does not exist in the code repo")


def _exclude_add(gd, root=None):
    """Append `/tracks/` to <gd>/info/exclude, once, best-effort (never raises).
    T-905: the chain below `root` (the project for the meta git dir; the git
    dir itself when none is given) is walked with O_NOFOLLOW and the file is
    opened O_APPEND|O_NOFOLLOW — a link anywhere skips the write."""
    ex = gd / "info" / "exclude"
    anchor = root if root is not None else gd
    try:
        cur = ""
        fd = None
        try:
            dfd = _state_dir_or_raise(anchor, _state_rel(anchor, ex), False)
        except FileNotFoundError:
            dfd = None
        if dfd is not None:
            try:
                fd = os.open("exclude", os.O_RDONLY | os.O_NOFOLLOW, dir_fd=dfd)
            except FileNotFoundError:
                fd = None
            except OSError as e:
                if e.errno in (errno.ELOOP, errno.EMLINK):
                    raise StateLinkError(errno.ELOOP, "info/exclude is a symlink — not followed") from e
                raise
            finally:
                os.close(dfd)
        if fd is not None:
            with os.fdopen(fd, "r", encoding="utf-8") as f:
                cur = f.read()
        if "/tracks/" not in cur.splitlines():
            state_append(anchor, ex, ("" if cur == "" or cur.endswith("\n") else "\n") + "/tracks/\n")
    except OSError:
        pass


def _track_exclude(code, root):
    """`tracks/` sits under the PROJECT (meta) root in every layout, split or
    legacy — its work tree is always projectRoot — so the meta repo's own
    `git status` sees it unless excluded there too (T-778: previously only
    the legacy branch below ran, so a split project's meta `git status` kept
    showing `?? tracks/`). Legacy (code root == meta root) ALSO physically
    nests `tracks/` inside the code work tree, so that repo's own
    info/exclude needs the same line."""
    gd_meta = meta_git_dir(root)
    # T-911: a symlinked / untrusted meta.git could point the write outside the
    # project (is_dir follows links) — skip it, say so in one line.
    prob = meta_git_trust_problem(root)
    if prob:
        print(f"meta exclude skipped: {prob}", file=sys.stderr)
    elif gd_meta.is_dir():
        _exclude_add(gd_meta, root)
    if Path(code).resolve() != Path(root).resolve():
        return
    r = _tgit(["rev-parse", "--git-common-dir"], code)
    if r.returncode != 0:
        return
    gd = Path(r.stdout.strip())
    gd = gd if gd.is_absolute() else Path(code) / gd
    _exclude_add(gd)


def cmd_track_open(args):
    root, code, tid, wt, branch = _track_ctx(args)
    base = args.base or "dev"
    if base not in TRACK_BASES:
        _track_die("--base takes dev or main", 2)
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{base}"], code).returncode != 0:
        _track_die(f"base branch {base} does not exist in the code repo")
    if wt.exists():
        _track_die(f"{wt} already exists — this track is open (`prdt track review {tid}`)")
    if _tgit(["rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], code).returncode == 0:
        _track_die(f"branch {branch} already exists with no worktree at {wt} — merge or drop it first")
    _track_exclude(code, root)
    wt.parent.mkdir(parents=True, exist_ok=True)
    r = _tgit(["worktree", "add", str(wt), "-b", branch, f"refs/heads/{base}"], code)
    if r.returncode != 0:
        _track_die("git worktree add failed: " + (r.stderr.strip() or r.stdout.strip()))
    _tgit(["config", f"branch.{branch}.prdtbase", base], code)
    try:
        _track_record_write(code, tid, branch, base)
    except OSError as e:
        _tgit(["worktree", "remove", "--force", str(wt)], code)
        _tgit(["branch", "-D", branch], code)
        _track_die(f"could not write the track record ({e}) — the track was not opened")
    setup = _track_setup_cmd(root, wt)
    if setup is None:
        print("setup: none (no track.setup in .prdt/config.json, no lockfile)")
    elif _track_run(setup, wt, "setup") != 0:
        _track_die(f"the setup step failed in {wt} — the worktree stays; rerun `{setup}` there")
    print(f"track {tid} open: {wt}  (branch {branch} from {base})")
    print(f"dispatch into it with `[ctx].worktree` = {wt}")


def _track_changed(wt, mb):
    """Files the track changed since the merge-base: committed + uncommitted +
    untracked (not ignored), as {path: status}."""
    out = {}
    r = _tgit(["diff", "--name-status", "--no-renames", mb], wt)
    for line in r.stdout.splitlines():
        st, _, p = line.partition("\t")
        if p:
            out[p] = st
    r = _tgit(["ls-files", "--others", "--exclude-standard"], wt)
    for p in r.stdout.splitlines():
        if p:
            out[p] = "??"
    return out


def _track_records(root, tid):
    rows, _bad = read_schedule_log(root)
    disp = [r for r in rows if r.get("kind") == "dispatch" and r.get("ticket") == tid]
    stops = [r for r in rows if r.get("kind") == "stop"]
    out = []
    for d in disp:
        s = next((s for s in stops if schedule_stop_of(d, s)), None)
        out.append((d, s))
    return out


def cmd_track_review(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    # T-834: the comparison base comes from the PO-side open record, which a
    # worker cannot write; `branch.<b>.prdtbase` git config (worker-writable)
    # is read only for a track with no record (opened before T-833).
    rec = _track_record_read(code, tid, branch)
    if rec in TRACK_BASES:
        base = rec
    else:
        base = _track_base(code, branch)
        if rec is TRACK_RECORD_BAD:
            print(f"warning: the open record for {tid} ({_track_record_path(code, tid)}) is unreadable or does "
                  f"not match this track — comparing against {base} from git config; a bare merge will refuse",
                  file=sys.stderr)
    # T-915: every git argument names the branch by its full ref — a bare
    # `dev`/`main`/`track/T-NNN` resolves refs/tags/<name> before
    # refs/heads/<name>, so a worker-made tag would move the comparison base.
    bref, tref = f"refs/heads/{base}", f"refs/heads/{branch}"
    mb = _tgit(["merge-base", bref, tref], code).stdout.strip()
    if not mb:
        _track_die(f"{branch} shares no history with {base}")
    changed = _track_changed(wt, mb)
    ahead = _tgit(["rev-list", "--count", f"{bref}..{tref}"], code).stdout.strip() or "0"
    behind = _tgit(["rev-list", "--count", f"{tref}..{bref}"], code).stdout.strip() or "0"
    dirty = [p for p in changed if _tgit(["diff", "--quiet", "HEAD", "--", p], wt).returncode != 0 or changed[p] == "??"]
    print(f"track {tid} review — {branch} vs {base} (merge-base {mb[:12]}): "
          f"{ahead} commit(s) ahead, {base} {behind} commit(s) ahead, {len(dirty)} uncommitted file(s)")
    # 1 scope
    recs = _track_records(root, tid)
    declared = {f for d, _s in recs for f in (d.get("files") or []) if isinstance(f, str)}
    print(f"\n1. scope — {len(changed)} changed file(s)")
    for p in sorted(changed):
        print(f"   {changed[p]:<2} {p}{'  (uncommitted)' if p in dirty else ''}")
    if not recs:
        print(f"   no dispatch record for {tid} in .prdt/{SCHEDULE_LOG} — scope not checked against change_meta.files")
    else:
        outside = sorted(p for p in changed if p not in declared)
        print("   outside the dispatch record's change_meta.files: " + (", ".join(outside) if outside else "(none)"))
    # 2 merge preview
    r = _tgit(["merge-tree", "--write-tree", "--name-only", "--no-messages", bref, tref], code)
    conflicts = r.stdout.splitlines()[1:] if r.returncode == 1 else []
    if r.returncode == 0:
        verdict = "clean"
    elif r.returncode == 1:
        verdict = "CONFLICT in " + ", ".join(c for c in conflicts if c)
    else:
        verdict = "unmeasured (git merge-tree failed: " + (r.stderr.strip() or "?") + ")"
    print(f"\n2. merge {branch} into {base} (git merge-tree, committed work only): {verdict}")
    if dirty:
        print(f"   {len(dirty)} uncommitted file(s) are not in this preview — commit on {branch} first")
    # 3 overlap
    base_changed = set(_tgit(["diff", "--name-only", "--no-renames", mb, bref], code).stdout.split("\n")) - {""}
    overlap = sorted(base_changed & set(changed))
    print(f"\n3. overlap — files {base} changed since the merge-base that this track also changed: "
          + (", ".join(overlap) if overlap else "(none)"))
    if overlap:
        print(_tgit(["diff", mb, bref, "--", *overlap], code).stdout.rstrip("\n"))
    # 4 verification
    print(f"\n4. verification — dispatch records for {tid}:")
    if not recs:
        print("   (none)")
    for d, s in recs:
        print(f"   {safe_label(str(d.get('ts') or '-'))} {safe_label(str(d.get('persona') or '-'))} "
              f"{safe_label(str(d.get('dispatch_id') or '-'))} → "
              f"{safe_label(str((s or {}).get('outcome') or 'no stop row'))}")
    if recs and not any(d.get("persona") == "qa" for d, _s in recs):
        print("   no qa dispatch recorded — a user_facing or risk_flags change needs a QA verdict before merge")
    # 5 discipline files
    disc = sorted(p for p in changed if p.startswith("packages/core/discipline/") or p.startswith("discipline/"))
    print("\n5. discipline files: " + (", ".join(disc) + " — the DoD annex's discipline extra step applies"
                                      if disc else "(none)"))
    # the diff itself
    print(f"\n── diff {mb[:12]}..worktree ──")
    print(_tgit(["diff", "--stat", mb], wt).stdout.rstrip("\n"))
    print(_tgit(["diff", mb], wt).stdout.rstrip("\n"))
    for p in sorted(p for p in changed if changed[p] == "??"):
        print(f"untracked: {p}")


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _track_lock(code):
    gd = Path(_tgit(["rev-parse", "--git-common-dir"], code).stdout.strip())
    lock = (gd if gd.is_absolute() else Path(code) / gd) / TRACK_LOCK
    for _ in range(2):
        try:
            fd = os.open(str(lock), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            os.write(fd, f"{os.getpid()}\n".encode())
            os.close(fd)
            return lock
        except FileExistsError:
            try:
                pid = int(lock.read_text().strip() or "0")
            except (OSError, ValueError):
                pid = 0
            if pid and _pid_alive(pid):
                _track_die(f"another `prdt track merge` is running (pid {pid}) — merge one track at a time")
            try:
                lock.unlink()           # its owner is gone: the lock is this tool's own leftover
            except OSError:
                pass
    _track_die(f"could not take the merge lock {lock}")


def _lockfile_sig(wt):
    return {n: (wt / n).read_bytes() if (wt / n).is_file() else None for n in TRACK_LOCKFILES}


# ── T-1268: `land` runs the RELEVANT tests by default ────────────────────────
# contracts/definition-of-done.md: the whole suite has its own slot (ship entry);
# a land's done-claim runs the relevant set of the merged diff against its base —
# changed tests · `vitest related` importers (here `vitest list --changed <base>`,
# the same module-graph query) · tests whose text names a changed file. The whole
# suite runs only when this land closes a lane, or on `--full`; `--test <cmd>` and
# a configured `track.test` are explicit commands and run as given.
TRACK_VITEST_CONFIGS = ("vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs")


# T-1417: code/vitest.config.ts and code/packages/vitest.config.ts refuse a bare vitest run; they
# are not packages. Each carries the marker in its first line; the T-1417 original first line is
# accepted too, so a worktree cut before the marker landed is skipped as well.
TRACK_VITEST_GUARD_MARKERS = ("prdt-vitest-guard", "// T-1417:")


def _track_is_vitest_guard(cfg):
    try:
        with open(cfg, encoding="utf-8", errors="replace") as fh:
            first = fh.readline()
        return any(k in first for k in TRACK_VITEST_GUARD_MARKERS)
    except OSError:
        return False


def _track_vitest_pkgs(wt):
    """Directories under the worktree holding a real vitest config (node_modules and .git skipped;
    a directory whose only config is a T-1417 guard config is not a package)."""
    out = []
    for d, dirs, files in os.walk(str(wt)):
        dirs[:] = [x for x in dirs if x not in ("node_modules", ".git")]
        if any(f in files and not _track_is_vitest_guard(os.path.join(d, f)) for f in TRACK_VITEST_CONFIGS):
            out.append(Path(d))
    return sorted(out)


def _track_vitest_bin(pkg, wt):
    for base in (pkg, wt):
        b = Path(base) / "node_modules" / ".bin" / "vitest"
        if b.is_file():
            return str(b)
    return None


def _track_vitest_list(vbin, pkg, extra):
    """Absolute test-file paths `vitest list --filesOnly --json [extra]` prints (banner lines skipped)."""
    r = subprocess.run([vbin, "list", "--filesOnly", "--json", *extra], cwd=str(pkg),
                       capture_output=True, text=True, timeout=600)
    m = re.search(r"(?m)^\[", r.stdout)
    if r.returncode != 0 or not m:
        _track_die(f"could not list tests in {pkg} (`vitest list` exit {r.returncode}) — "
                   f"nothing was merged; {(r.stderr or r.stdout).strip()[-300:]}")
    try:
        rows, _ = json.JSONDecoder().raw_decode(r.stdout[m.start():])
    except ValueError:
        _track_die(f"could not read the test list of {pkg} — nothing was merged")
    return [x["file"] for x in rows if isinstance(x, dict) and isinstance(x.get("file"), str)]


# A changed path may reach a test in ways its text never spells: a wrapper the test execs, or a
# directory the test reads by readdir + pattern. This declared map (repo-relative glob → extra
# naming strings / test files) sits beside the derivation. A file under a DECLARED directory that
# no entry maps and no test names falls back to the package's whole test command.
#   names  — substrings that make a test text count as naming the changed file
#   tests  — test files (path suffix) that always join the set
TRACK_RELEVANT_ALIASES = (
    # the CLI runs through the `scripts/prdt` wrapper: 100+ tests exec it, none names prdt_cli.py
    # T-1584 "cli": a test reached only through the wrapper runs when it runs a command the change reaches
    # (see _track_cli_reach); "reads": names that make a test read the body's whole text — it always runs
    {"glob": "packages/core/scripts/prdt_cli.py", "names": ("'scripts', 'prdt'", '"scripts", "prdt"', "scripts/prdt'"), "tests": (),
     "cli": True, "reads": ("prdtSource",)},
    # T-1585: the body's per-command parts run through the same wrapper, in the body's namespace — a test that
    # execs the wrapper or loads the body in-process may reach any of them (file-level: no command attribution)
    {"glob": "packages/core/scripts/prdt_cmd/*.py",
     "names": ("'scripts', 'prdt'", '"scripts", "prdt"', "scripts/prdt'", "prdt_cli", "prdtSource"), "tests": ()},
    # session-start p<N>.sh parts: read by readdir + /^prdt-session-start-p\d+\.sh$/
    {"glob": "packages/core/scripts/hooks/prdt-session-start-p*.sh", "names": (), "tests": ("test/scripts/session-start-parts.test.ts",)},
    # contract annexes: readdir over discipline/contracts
    {"glob": "packages/core/discipline/contracts/*.md", "names": (), "tests": ("test/discipline/contracts-annexes.test.ts",)},
    # agent stubs: readdir over agents/*.md
    {"glob": "packages/core/agents/*.md", "names": (), "tests": ("test/agents-stubs.test.ts",)},
    # register bodies: readdir over discipline/register
    {"glob": "packages/core/discipline/register/*.md", "names": (), "tests": ("test/scripts/audience-inject-hook.test.ts",)},
)
# Directories some test reads by readdir: a change here that nothing above (or any test's text) reaches
# is treated as unknown reach — the package's whole command runs.
TRACK_READ_DIRS = (
    "packages/core/scripts/hooks/", "packages/core/discipline/contracts/",
    "packages/core/agents/", "packages/core/discipline/register/",
)


def _track_names_of(path):
    """Strings a test text may use to NAME a changed file: its basename, its repo path, and the
    last two path.join pieces quoted (`'scripts', 'prdt'` — extension optional on the last)."""
    parts = path.split("/")
    base = parts[-1]
    stem = base.rsplit(".", 1)[0] if "." in base else base
    names = {base, path}
    if len(parts) >= 2:
        for last in {base, stem}:
            names.add(f"'{parts[-2]}', '{last}'")
            names.add(f'"{parts[-2]}", "{last}"')
    for al in TRACK_RELEVANT_ALIASES:
        if fnmatch.fnmatchcase(path, al["glob"]):
            names.update(al["names"])
    return names


def _track_stem_re(path):
    """The bare stem (basename without extension) as a whole word: `prdt_cli` in `prdt_cli.py`,
    `definition-of-done` in a test's 'definition-of-done'. None for a stem with no extension to drop,
    and for a short or one-word stem (`cli`, `return`, `config`)."""
    base = path.split("/")[-1]
    if "." not in base.lstrip("."):
        return None
    stem = base.rsplit(".", 1)[0]
    # T-1584: only a compound stem reads as a name. A one-word stem is an ordinary word in test text
    # (`return.md` matched every JS `return`, 297 tests); it still matches by basename + extension
    # and by the quoted path pieces (`'moments-m1', 'return'`).
    if len(stem) < 5 or not re.search(r"[A-Za-z0-9][_-][A-Za-z0-9]|[a-z][A-Z]", stem):
        return None
    return re.compile(r"(?<![\w-])" + re.escape(stem) + r"(?![\w-])")


# Command-scoped selection (T-1584). Most tests exec the CLI through `scripts/prdt`, so naming the
# wrapper selected ~140 test files for ANY change to the CLI body. For an alias entry with "cli": the
# diff's changed lines are mapped to the top-level functions and constants that hold them, every function
# that references one of those (transitively) is reached, and so is each command whose `main()` parser
# block references a reached name. A test that runs the CLI only through the wrapper (its text names
# the wrapper, or it was seen to copy/read the body) then runs only when a command it was RECORDED running
# (test-read map "c", T-1584 QA d-v117-t1584-qa1: a text guess missed `exec python3 "$0" features …`) is
# reached; with no usable record (none, older than the test's text, nothing or "*" recorded) it runs.
# Its text only adds: a reached command it names, a reached function it calls in-process.
# Every command is reached — the old file-level selection — when the change is not attributable:
# module-level statements, an import-time call, main()'s shared dispatch code, or a body that does not
# parse. A test whose text names the body itself (`prdt_cli`, `prdtSource`) reads its text: it always runs.
def _track_diff_lines(wt, base_sha, path):
    """(old line numbers, new line numbers) the diff base..HEAD changes in `path`, or None when git
    cannot say. A pure insertion marks no old line, a pure deletion no new line."""
    r = _tgit(["diff", "-U0", "--no-color", "--no-ext-diff", base_sha, "HEAD", "--", path], wt)
    if r.returncode != 0:
        return None
    old, new = set(), set()
    for m in re.finditer(r"(?m)^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", r.stdout):
        a, b, c, d = int(m[1]), int(m[2] or 1), int(m[3]), int(m[4] or 1)
        old.update(range(a, a + b))
        new.update(range(c, c + d))
    return old, new


def _track_py_names(node):
    import ast
    return {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}


def _track_cli_reach(old_src, new_src, old_lines, new_lines, parts=None):
    """(commands, names) a change to the CLI body reaches. `commands` = the top-level command names
    whose code the change reaches, or None = every command (not attributable); `names` = the top-level
    functions and constants reached, for tests that call them in-process. `parts` (T-1585) = {name: source}
    of the per-command parts the new body executes at its `_cli_part("<name>")` calls: their top-level code
    counts as if it sat at the call, so a body change still reaches the commands defined there; a called part
    missing from `parts` or not parsing reaches every command."""
    import ast
    try:
        trees = [(ast.parse(old_src), old_lines), (ast.parse(new_src), new_lines)]
    except (SyntaxError, ValueError, TypeError):
        return None, set(), set()

    def is_main(n):
        return isinstance(n, ast.FunctionDef) and n.name == "main"

    def blocks_of(main):
        """[(command or None, stmt)] — a parser block is `p = sub.add_parser("<cmd>", …)` and the
        `p.<call>(…)` statements after it; every other statement (None) is shared dispatch code."""
        out, cur, var = [], None, None
        for s in main.body:
            v = s.value if isinstance(s, (ast.Assign, ast.Expr)) else None
            if (isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name)
                    and isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute) and v.func.attr == "add_parser"
                    and v.args and isinstance(v.args[0], ast.Constant) and isinstance(v.args[0].value, str)):
                cur, var = v.args[0].value, s.targets[0].id
            elif not (cur and isinstance(s, ast.Expr) and isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute)
                      and isinstance(v.func.value, ast.Name) and v.func.value.id == var):
                cur = None
            out.append((cur, s))
        return out

    def first(n):
        return min([n.lineno] + [d.lineno for d in getattr(n, "decorator_list", [])])

    def import_time_names(n):
        """Names a call evaluated at import time can reach: assignment values, decorators, defaults, class bodies."""
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            parts = n.decorator_list + n.args.defaults + [d for d in n.args.kw_defaults if d is not None]
        elif isinstance(n, ast.ClassDef):
            parts = n.decorator_list + n.bases + [k.value for k in n.keywords]
            parts += [p for s in n.body for p in import_time_parts_cls(s)]
        elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            parts = [n.value] if n.value is not None else []
        else:
            parts = []
        return {x for p in parts if any(isinstance(c, ast.Call) for c in ast.walk(p)) for x in _track_py_names(p)}

    def import_time_parts_cls(s):
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return s.decorator_list + s.args.defaults
        return [s]

    def targets(n):
        ts = n.targets if isinstance(n, ast.Assign) else [n.target]
        return {x.id for t in ts for x in ast.walk(t) if isinstance(x, ast.Name)}

    changed, cmds_changed, every = set(), set(), False
    for tree, lines in trees:
        if not lines:
            continue
        for i, n in enumerate(tree.body):
            lo, hi = first(n), n.end_lineno
            if not any(lo <= ln <= hi for ln in lines):
                continue
            if is_main(n):
                hit = set()
                for cmd, s in blocks_of(n):
                    if any(first(s) <= ln <= s.end_lineno for ln in lines):
                        hit.add(id(s))
                        if cmd is None:
                            every = True
                        else:
                            cmds_changed.add(cmd)
                body_lo = first(n.body[0])
                if any(lo <= ln < body_lo for ln in lines):    # the def line, decorators, docstring
                    every = True
            elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                changed.add(n.name)
            elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and targets(n):
                changed |= targets(n)
            elif isinstance(n, (ast.Import, ast.ImportFrom)):
                al = [a for a in n.names if any(a.lineno <= ln <= a.end_lineno for ln in lines)] or n.names
                changed |= {(a.asname or a.name).split(".")[0] for a in al}
            elif i == 0 and isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant):
                changed.add("__doc__")
            else:
                every = True
    tree = trees[1][0]
    nodes = []
    for n in tree.body:
        c = n.value if isinstance(n, ast.Expr) else None
        if (parts is not None and isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id == "_cli_part"
                and c.args and isinstance(c.args[0], ast.Constant) and isinstance(c.args[0].value, str)):
            try:
                nodes += ast.parse(parts[c.args[0].value]).body
            except (KeyError, SyntaxError, ValueError, TypeError):
                return None, set(), set()
        nodes.append(n)     # the call itself runs at import: a change to the loader reaches every command
    refs, import_time, main = {}, set(), None
    for n in nodes:
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            continue
        if is_main(n):
            main = n
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            refs.setdefault(n.name, set()).update(_track_py_names(n))
        elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and targets(n):
            for t in targets(n):
                refs.setdefault(t, set()).update(_track_py_names(n))
        else:
            import_time.update(_track_py_names(n))      # any other module-level statement runs at import
        import_time.update(import_time_names(n))
    users = {}
    for name, rs in refs.items():
        for r in rs:
            if r != name:
                users.setdefault(r, set()).add(name)
    reached, todo = set(changed), list(changed)
    while todo:
        for u in users.get(todo.pop(), ()):
            if u not in reached:
                reached.add(u)
                todo.append(u)
    if import_time & reached:
        every = True
    commands = set(cmds_changed)
    if main is not None:
        for cmd, s in blocks_of(main):
            hit = _track_py_names(s) & reached
            if hit and cmd is None:
                every = True
            elif hit:
                commands.add(cmd)
    elif reached or cmds_changed:
        every = True
    every_cmd = {c for c, _s in blocks_of(main) if c} if main is not None else set()
    return (None if every else commands), reached, every_cmd


def _track_cli_scope(wt, base_sha, path):
    """(commands or None, reached names, every command name) for a changed CLI body; (None, set(), set())
    — every command — when either side cannot be read. The new body's parts (prdt_cmd/<name>.py beside it,
    T-1585) are read from the worktree; one that cannot be read reaches every command."""
    old = _tgit(["show", f"{base_sha}:{path}"], wt)
    lines = _track_diff_lines(wt, base_sha, path)
    try:
        new = (Path(wt) / path).read_text(encoding="utf-8")
    except OSError:
        return None, set(), set()
    if old.returncode != 0 or lines is None:
        return None, set(), set()
    parts = {}
    for name in re.findall(r'(?m)^_cli_part\("([A-Za-z0-9_]+)"\)', new):
        try:
            parts[name] = (Path(wt) / path).parent.joinpath("prdt_cmd", name + ".py").read_text(encoding="utf-8")
        except OSError:
            pass
    return _track_cli_reach(old.stdout, new, *lines, parts)


def _track_cli_direct(c, al, ns, stem, text):
    """The test names the body itself (not only its wrapper), or reads its whole text."""
    own = ns - set(al["names"])
    return (any(n in text for n in own) or (stem is not None and stem.search(text) is not None)
            or any(r in text for r in al.get("reads", ())))


def _track_cli_ran(entry, h):
    """The commands a test was recorded running (its last green traced run), or None when there is no
    usable record: no entry, a map written before commands were recorded, a record of other test text than
    `h` (the file changed since), no command recorded at all, or the body loaded in-process ("*")."""
    if not entry or entry.get("c") is None or not h or entry.get("h") != h:
        return None
    c = entry["c"]
    return None if not c or "*" in c else c


def _track_cli_keeps(text, scope, ran):
    """Does a test that runs the CLI only through its wrapper run code the change reaches? The commands it
    ran come from the record (`ran`, _track_cli_ran); without a usable record it always runs. With one, it
    runs when every command is reached or a command it ran is reached. Its text can only ADD: a reached
    command it names, or a reached function it calls in-process — never the reason it is skipped."""
    commands, reached, every_cmd = scope
    if commands is None or ran is None:
        return True
    named = {c for c in every_cmd
             if re.search(r"""['"`]""" + re.escape(c) + r"""(?=['"`\s])""", text)
             or re.search(r"\bprdt\s+" + re.escape(c) + r"(?![\w-])", text)}
    if (set(ran) | named) & commands:
        return True
    return bool(set(re.findall(r"[A-Za-z_]\w*", text)) & (reached - {"main"}))


# Directory scanners (T-1268): a test that lists a SOURCE directory (readdir / walk / glob) is reached by no
# import and no name, so a change there lands green. A land whose diff touches a package ALWAYS runs that
# package's declared scanner tests, whatever the derivation found — the list lives in this one file, kept
# honest by test/scripts/directory-scanner-list.test.ts. Shape: {"packages": {<pkg dir, repo-relative>:
# {"scans": [paths whose change triggers the list], "tests": [<pkg>-relative test files], "exempt": {...}}}}.
TRACK_SCANNER_LIST = "packages/core/config/directory-scanners.json"


def _track_scanner_list(wt):
    """{pkg dir: {"scans": [...], "tests": [...]}} read from the merged tree; {} when the tree declares none."""
    f = Path(wt) / TRACK_SCANNER_LIST
    if not f.is_file():
        return {}
    d = read_json(f)
    pk = d.get("packages") if isinstance(d, dict) else None
    if not isinstance(pk, dict):
        _track_die(f"{TRACK_SCANNER_LIST} is unreadable (no `packages` object) — nothing was merged")
    out = {}
    for k, v in pk.items():
        if not (isinstance(v, dict) and isinstance(v.get("scans"), list) and isinstance(v.get("tests"), list)):
            _track_die(f"{TRACK_SCANNER_LIST}: entry {k} needs `scans` and `tests` lists — nothing was merged")
        out[k] = {"scans": [str(x).strip("/") for x in v["scans"]], "tests": [str(x) for x in v["tests"]]}
    return out


# Test-read map (T-1286): the scanner list and the aliases above are kept by hand, and a read shape
# their regexes do not know (QA d-v115-t1268-qa3: `readdirSync(path.join(ROOT, 'config'))`) still landed
# green. So every land's test run (relevant set or whole suite) loads this tracer into the vitest
# workers through NODE_OPTIONS: it records, per test file, the repo paths that file's tests read
# (f = a file read / stat / exists · d = a directory listed · t = a tree listed or copied recursively).
# A green run merges what it saw into $PRDT_HOME/run/tracks/<repo key>/test-read-map.json, and the next
# land adds every test whose recorded reads its diff touches. The map only ADDS to the import / name /
# list selection: a missing, unreadable or stale map selects exactly what that selection does.
# Not seen: reads made by a child process a test spawns (the prdt CLI, a hook script) — those stay
# with the name / alias / list routes. Seen for children (T-1584): the prdt command each spawned CLI ran
# (kind "c", written by the CLI itself — _trace_cmd), and per entry the test file's content hash ("h"),
# so a record older than the test's current text is never used to skip it.
TRACK_TEST_MAP = "test-read-map.json"
TRACK_FS_TRACER = r"""'use strict'
// prdt test-read trace (T-1286) — written by `prdt track land`, loaded by `--require` via NODE_OPTIONS.
// The output dir and repo root are baked in, not read from env: turbo's strict env mode passes
// NODE_OPTIONS to its tasks but drops undeclared variables.
;(() => {
  const OUT = __PRDT_TRACE_OUT__, ROOT = __PRDT_TRACE_ROOT__
  const wt = require('worker_threads')
  if (!process.send && wt.isMainThread) {
    // the runner, not a test worker (vitest runs test files in forks with IPC, or threads). Hand this file
    // to every process it forks through execArgv too: a fork wrapper may drop NODE_OPTIONS (core's own
    // isolation rules do, when a test runs vitest inside a test).
    const cp = require('child_process'), self = __filename, f = cp.fork
    if (typeof f !== 'function' || f.__prdtFsTrace) return
    const w = function (modulePath, args, options) {
      let a = args, op = options
      if (!Array.isArray(a)) { op = a == null ? op : a; a = [] }
      const opts = Object.assign({}, op || {})
      const ea = opts.execArgv || process.execArgv
      if (!ea.includes(self)) opts.execArgv = [...ea, '--require', self]
      return f.call(this, modulePath, a, opts)
    }
    w.__prdtFsTrace = true
    cp.fork = w
    try { require('module').syncBuiltinESMExports() } catch {}
    return
  }
  const fs = require('fs'), path = require('path'), url = require('url')
  if (fs.__prdtFsTrace) return
  fs.__prdtFsTrace = true
  const o = { openSync: fs.openSync, writeSync: fs.writeSync, realpathSync: fs.realpathSync }
  let real = ROOT
  try { real = o.realpathSync(ROOT) } catch {}
  const roots = [...new Set([ROOT, real])].map((r) => r.replace(/\/+$/, '') + '/')
  const rel = (abs) => { for (const r of roots) if (abs.startsWith(r)) return abs.slice(r.length); return null }
  const seen = new Set()
  let fd = -1
  const note = (kind, p) => {
    try {
      const st = globalThis.__vitest_worker__          // vitest sets .filepath to the test file it runs
      const tf = st && st.filepath
      if (!tf || p == null || typeof p === 'number') return
      const s = typeof p === 'string' ? p : p instanceof URL ? url.fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : null
      if (!s) return
      const r = rel(path.resolve(s)), t = rel(tf)
      if (!r || t == null || r === '.git' || r.startsWith('.git/') || r.includes('node_modules')) return
      const key = t + '\0' + kind + '\0' + r
      if (seen.has(key)) return
      seen.add(key)
      if (fd < 0) fd = o.openSync(path.join(OUT, process.pid + '-' + wt.threadId + '.jsonl'), 'a')
      o.writeSync(fd, JSON.stringify([t, kind, r]) + '\n')
    } catch {}
  }
  const recursive = (a) => !!(a && typeof a === 'object' && a.recursive)
  const wrap = (obj, name, kindOf) => {
    const f = obj && obj[name]
    if (typeof f !== 'function') return
    const w = function (p, a) { note(kindOf(a), p); return f.apply(this, arguments) }
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(f))
    obj[name] = w
  }
  const file = () => 'f', listing = (a) => (recursive(a) ? 't' : 'd'), copy = (a) => (recursive(a) ? 't' : 'f')
  for (const n of ['readFileSync', 'readFile', 'existsSync', 'exists', 'statSync', 'stat', 'lstatSync', 'lstat',
    'accessSync', 'access', 'openSync', 'open', 'createReadStream', 'copyFileSync', 'copyFile', 'realpathSync', 'realpath'])
    wrap(fs, n, file)
  for (const n of ['readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(fs, n, listing)
  for (const n of ['cpSync', 'cp']) wrap(fs, n, copy)
  const pr = fs.promises
  for (const n of ['readFile', 'stat', 'lstat', 'access', 'open', 'copyFile', 'realpath']) wrap(pr, n, file)
  for (const n of ['readdir', 'opendir']) wrap(pr, n, listing)
  wrap(pr, 'cp', copy)
  // T-1584: every process a test spawns carries PRDT_TRACE_CMD = [[trace dir, test file], …], so a prdt CLI
  // run anywhere below it (`sh -c 'exec python3 "$0" features …'`, a hook, an explicit env) records its
  // command. A test that itself runs under another traced test (a nested vitest or land) adds its pair to
  // the inherited ones: the command is credited to both.
  const cp = require('child_process')
  const cmdEnv = () => {
    let pairs = []
    try { const v = JSON.parse(process.env.PRDT_TRACE_CMD || '[]'); if (Array.isArray(v)) pairs = v } catch {}
    const st = globalThis.__vitest_worker__, tf = st && st.filepath, t = tf ? rel(tf) : null
    if (t != null && !pairs.some((p) => Array.isArray(p) && p[0] === OUT && p[1] === t)) pairs = [...pairs, [OUT, t]]
    return pairs.length ? { PRDT_TRACE_CMD: JSON.stringify(pairs) } : null
  }
  // A spawn whose argv rebuilds the child's environment (`env -i`, `env -u X`, `env -`, `exec -c`) drops
  // PRDT_TRACE_CMD below it, so the CLI there can never record itself. Fail safe: credit "*" (any command
  // may have run) to every traced test this process sits under. An explicit env OBJECT is not that case:
  // the wrapper below injects the variable into it.
  const REBUILDS_ENV = /(?:^|[^\w.-])env\s+-|\bexec\s+-[a-zA-Z]*c/
  const markAll = (a, n) => {
    try {
      const argv = TAKES_ARGS.has(n) && Array.isArray(a[1]) ? a[1] : []
      if (!REBUILDS_ENV.test([typeof a[0] === 'string' ? a[0] : '', ...argv.filter((x) => typeof x === 'string')].join(' '))) return
      const add = cmdEnv()
      if (!add) return
      const line = (test) => JSON.stringify([test, 'c', '*']) + '\n'
      for (const pr of JSON.parse(add.PRDT_TRACE_CMD)) {
        if (!Array.isArray(pr) || typeof pr[0] !== 'string') continue
        const f = o.openSync(path.join(pr[0], 'env-' + process.pid + '-' + wt.threadId + '.jsonl'), 'a')
        try { o.writeSync(f, line(pr[1])) } finally { fs.closeSync(f) }
      }
    } catch {}
  }
  const TAKES_ARGS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork'])
  for (const n of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const f = cp[n]
    if (typeof f !== 'function') continue
    const w = function (...a) {
      markAll(a, n)
      try {
        const add = cmdEnv()
        if (add) {
          const i = TAKES_ARGS.has(n) && (Array.isArray(a[1]) || (a[1] == null && a.length > 2)) ? 2 : 1
          const o = a[i], isOpts = !!o && typeof o === 'object' && !Array.isArray(o)
          const opts = Object.assign({}, isOpts ? o : {})
          opts.env = Object.assign({}, opts.env || process.env, add)
          if (isOpts || (o == null && i < a.length)) a[i] = opts
          else a.splice(i, 0, opts)                       // absent, or a callback where the options go
        }
      } catch {}
      return f.apply(this, a)
    }
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(f))
    cp[n] = w
  }
  try { require('module').syncBuiltinESMExports() } catch {}   // `import { readFileSync } from 'node:fs'` too
})()
"""


def _track_trace_env(wt):
    """(env, trace dir) for a traced test run: a private temp dir holding the tracer and its output."""
    import tempfile
    d = Path(tempfile.mkdtemp(prefix="prdt-fs-trace-"))
    tracer = d / "prdt-fs-trace.cjs"
    with open(tracer, "x", encoding="utf-8") as fh:
        fh.write(TRACK_FS_TRACER.replace("__PRDT_TRACE_OUT__", json.dumps(str(d)))
                 .replace("__PRDT_TRACE_ROOT__", json.dumps(str(Path(wt).resolve()))))
    env = dict(os.environ)
    env["NODE_OPTIONS"] = (env.get("NODE_OPTIONS", "") + f' --require "{tracer}"').strip()
    return env, d


def _track_test_map_read(code):
    """({test path: {"f","d","t": set}}, note). Missing or unreadable → ({}, why) — the selection is then
    exactly the import / name / list one."""
    p = _track_run_dir(code) / TRACK_TEST_MAP
    if not p.is_file():
        return {}, "none yet — tests are chosen by import, name and the declared lists"
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        tests = d["tests"] if isinstance(d, dict) and d.get("schema") == 1 else None
        if not isinstance(tests, dict):
            raise ValueError
    except (OSError, ValueError, KeyError):
        return {}, "unreadable — tests are chosen by import, name and the declared lists"
    out = {}
    for t, e in tests.items():
        if isinstance(e, dict):
            vals = [e.get(k, []) for k in ("f", "d", "t")]
            if not all(isinstance(v, list) for v in vals):
                return {}, "unreadable — tests are chosen by import, name and the declared lists"
            out[t] = {k: {x for x in v if isinstance(x, str)} for k, v in zip(("f", "d", "t"), vals)}
            # T-1584: the commands the test ran and its text's hash — absent or malformed = no record
            c, h = e.get("c"), e.get("h")
            out[t]["c"] = {x for x in c if isinstance(x, str)} if isinstance(c, list) else None
            out[t]["h"] = h if isinstance(h, str) else None
    return out, f"{len(out)} test file(s), updated {d.get('updated', '?')}"


def _track_test_hash(p):
    """sha256 of a test file's bytes, or None when it cannot be read."""
    try:
        return hashlib.sha256(Path(p).read_bytes()).hexdigest()
    except OSError:
        return None


def _track_trace_hit(entry, c):
    """A changed repo path the test was seen to reach: read it, listed its folder, or walked a tree above it."""
    if c in entry["f"]:
        return True
    if "/" in c and c.rsplit("/", 1)[0] in entry["d"]:
        return True
    return any(c == t or c.startswith(t + "/") for t in entry["t"])


def _track_test_map_update(code, wt, trace_dir, ran):
    """Merge a GREEN run's trace into the map: each traced test file's entry is replaced by what it read
    this run; a test file in `ran` with no trace line read nothing in the repo. A run that left no trace at
    all (no vitest worker ran, or the tracer could not attach) changes nothing."""
    try:
        seen = {}
        for f in sorted(Path(trace_dir).glob("*.jsonl")):
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    t, k, p = json.loads(line)
                except ValueError:
                    continue      # a worker killed mid-write leaves a torn last line
                if k in ("f", "d", "t", "c") and isinstance(t, str) and isinstance(p, str):
                    seen.setdefault(t, {"f": set(), "d": set(), "t": set(), "c": set()})[k].add(p)
        if not seen:
            print("test-read map: no file reads recorded on this run — map unchanged")
            return
        tests, _ = _track_test_map_read(code)
        for t in ran:
            tests[t] = {"f": set(), "d": set(), "t": set(), "c": set()}
        tests.update(seen)
        tests = {t: e for t, e in tests.items() if (Path(wt) / t).is_file()}
        for t in set(ran) | set(seen):        # T-1584: what this run saw belongs to the test text it ran
            if t in tests:
                tests[t]["h"] = _track_test_hash(Path(wt) / t)

        def row(e):
            r = {k: sorted(e[k]) for k in ("f", "d", "t")}
            if e.get("c") is not None and e.get("h"):
                r["c"], r["h"] = sorted(e["c"]), e["h"]
            return r
        home = prdt_home()
        home.mkdir(parents=True, exist_ok=True)
        state_write(home, _track_run_dir(code) / TRACK_TEST_MAP, json.dumps({
            "schema": 1, "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "tests": {t: row(e) for t, e in sorted(tests.items())},
        }, ensure_ascii=False) + "\n")
        print(f"test-read map: {len(seen)} test file(s) recorded this run, {len(tests)} in the map")
    except Exception as e:     # the tests are green; a map that could not be written must not stop the land
        print(f"test-read map: not updated ({type(e).__name__}: {e})")


def _track_pkg_extra_steps(pkg):
    """Commands the package's own `test` script runs besides vitest (`vitest run && node test/x.mjs`)."""
    pj = read_json(Path(pkg) / "package.json")
    t = pj.get("scripts", {}).get("test") if isinstance(pj, dict) and isinstance(pj.get("scripts"), dict) else None
    if not isinstance(t, str):
        return []
    return [seg.strip() for seg in t.split("&&") if seg.strip() and not re.match(r"vitest(\s|$)", seg.strip())]


def _track_relevant_set(wt, base_sha, changed, tmap=None):
    """([(pkg, vbin, [files], extras_due)], covered, counts, has_pkgs, fallback) — the union per vitest package.
    A package the diff touches always carries its declared directory-scanner tests (TRACK_SCANNER_LIST) in
    `files`, and `extras_due` = a file under the package changed, so its extra test steps run even when
    `files` is empty. `fallback` = {pkg: [changed files whose reach into that package's tests is unknown]}:
    those packages run their whole test command. `tmap` (T-1286) = the test-read map: a test whose
    recorded reads the diff touches joins `files` too."""
    pkgs = _track_vitest_pkgs(wt)
    scanners = _track_scanner_list(wt)
    tmap = tmap or {}
    wt_res = Path(wt).resolve()
    plan, named_any, tot, fallback = [], set(), {"changed_tests": 0, "importers": 0, "naming": 0, "scanners": 0, "traced": 0}, {}
    names = {c: _track_names_of(c) for c in changed}
    stems = {c: _track_stem_re(c) for c in changed}
    # T-1584: a CLI body's wrapper names and recorded reads select by command, not by file
    cli = {c: (al, _track_cli_scope(wt, base_sha, c)) for c in changed for al in TRACK_RELEVANT_ALIASES
           if al.get("cli") and fnmatch.fnmatchcase(c, al["glob"])}
    tot["cli_skipped"] = 0
    for c, (_al, sc) in cli.items():
        print(f"{c}: the change reaches " + ("every command (not attributable to one)" if sc[0] is None else
              f"command(s) {', '.join(sorted(sc[0])) or '(none)'}"), flush=True)
    for pkg in pkgs:
        vbin = _track_vitest_bin(pkg, wt)
        if vbin is None:
            _track_die(f"no vitest binary for {pkg} (node_modules missing) — run the setup step in {wt}")
        alltests = _track_vitest_list(vbin, pkg, [])
        changed_abs = {str((Path(wt) / c).resolve()) for c in changed}
        rel_hits = set(_track_vitest_list(vbin, pkg, ["--changed", base_sha]))
        own = {t for t in alltests if str(Path(t).resolve()) in changed_abs}
        naming, named_here, skipped = set(), set(), set()

        def entry_of(t):
            try:
                return tmap.get(Path(t).resolve().relative_to(wt_res).as_posix())
            except ValueError:
                return None

        def ran_of(t, raw):
            return _track_cli_ran(entry_of(t), hashlib.sha256(raw).hexdigest()) if cli else None
        for t in alltests:
            try:
                raw = Path(t).read_bytes()
            except OSError:
                continue
            text = raw.decode("utf-8", errors="replace")
            for c, ns in names.items():
                if not (any(n in text for n in ns) or (stems[c] is not None and stems[c].search(text))):
                    continue
                if c in cli and not _track_cli_direct(c, cli[c][0], ns, stems[c], text) \
                        and not _track_cli_keeps(text, cli[c][1], ran_of(t, raw)):
                    skipped.add(t)
                    continue
                naming.add(t)
                named_here.add(c)
        named_any |= named_here
        mapped = set()
        for c in changed:
            for al in TRACK_RELEVANT_ALIASES:
                if fnmatch.fnmatchcase(c, al["glob"]):
                    mapped.add(c)
                    for suf in al["tests"]:
                        naming.update(t for t in alltests if Path(t).as_posix().endswith("/" + suf))
        named_any |= mapped
        unknown = [c for c in changed if c not in named_here and c not in mapped
                   and any(c.startswith(d) for d in TRACK_READ_DIRS)
                   and str((Path(wt) / c).resolve()).startswith(str(Path(pkg).resolve()) + os.sep)]
        if unknown:
            fallback[pkg] = unknown
        traced = set()
        for t in alltests:
            entry = entry_of(t)
            hits = [c for c in changed if entry and _track_trace_hit(entry, c)]
            if any(c in cli for c in hits) and t not in naming:
                try:
                    raw = Path(t).read_bytes()
                except OSError:
                    raw = b""
                text = raw.decode("utf-8", errors="replace")
                kept = [c for c in hits if c not in cli or _track_cli_direct(c, cli[c][0], names[c], stems[c], text)
                        or _track_cli_keeps(text, cli[c][1], ran_of(t, raw))]
                if len(kept) < len(hits):
                    skipped.add(t)
                hits = kept
            if hits:
                traced.add(t)
                named_any.update(hits)
        importers = rel_hits - own
        derived = (own | rel_hits | naming | traced) & set(alltests)
        pkg_rel = pkg.relative_to(wt).as_posix() if pkg != Path(wt) else "."
        under = lambda c, d: d == "." or c == d or c.startswith(d + "/")
        always = set()
        sc = scanners.get(pkg_rel)
        if sc and any(under(c, d) for c in changed for d in sc["scans"]):
            for t in sc["tests"]:
                hit = [a for a in alltests if Path(a).resolve() == (pkg / t).resolve()]
                if not hit:
                    _track_die(f"{TRACK_SCANNER_LIST} lists {pkg_rel}/{t}, which is not a test of that package — "
                               f"nothing was merged; fix the list on the track")
                always.add(hit[0])
        extras_due = any(under(c, pkg_rel) for c in changed)
        files = sorted(derived | always)
        tot["cli_skipped"] += len(skipped - set(files))
        tot["changed_tests"] += len(own)
        tot["importers"] += len(importers - naming)
        tot["naming"] += len(naming - own - rel_hits)
        tot["traced"] += len(traced - own - rel_hits - naming)
        tot["scanners"] += len(always - derived)
        if files or unknown or extras_due:
            plan.append((pkg, vbin, files, extras_due))
    covered = {c for c in changed if c in named_any}
    return plan, covered, tot, bool(pkgs), fallback


def _track_closes_lane(root, tid):
    """(closes: bool, note) — the land makes the last open impl ticket of a gate lane done.
    Lane membership is `prdt_lanes.lanes_for` (the one computation `prdt schedule` renders)."""
    try:
        tickets = _schedule_tickets(Path(root))
        row = tickets.get(tid, (None, None))[0]
        if row is None or row["type"] != "impl" or row["status"] != "open":
            return False, ""
        for line in gate_lines(root):
            for lane in lanes_for(root, line):
                if lane.get("besteffort") or tid not in lane["tickets"]:
                    continue
                others = [t for t in lane["tickets"] if t != tid and tickets[t][0]["type"] == "impl"
                          and tickets[t][0]["status"] == "open"]
                if not others:
                    return True, f"closes lane {lane['name']}"
                return False, ""
        return False, ""
    except Exception as e:   # a broken lane read must not stop the land — say so, keep the cheap default
        return False, f"lane check unavailable ({type(e).__name__}) — relevant set only"



def cmd_track_merge(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    # T-784 (F1, security pass): the land target is an explicit PO flag on
    # THIS invocation, never `branch.<branch>.prdtbase` — that git config
    # lives in the code repo's shared config, which a worker's own git calls
    # inside the worktree can rewrite (`git config branch.track/T-NNN.prdtbase
    # main`); land trusted it, so a worker could redirect a plain `land` to
    # fast-forward `main` with no PO consent. Default with no `--base` is
    # always `dev`; landing to `main` (the patch-cycle hotfix path, `prdt
    # track open --base main`) now takes `--base main` again at land time,
    # a deliberate PO act — `_track_base`/config stays read-only advisory
    # info for `review`, never a land decision input.
    # T-833: with no `--base`, the PO-side open record (never git config) may
    # REFUSE — a track cut from main, or a record that cannot be trusted — but
    # never picks main itself.
    if not args.base:
        rec = _track_record_read(code, tid, branch)
        if rec == "main":
            _track_die(f"this track was cut from main — pass --base main to merge it to main, "
                       f"or --base dev to merge it to dev; nothing was merged")
        if rec is TRACK_RECORD_BAD:
            _track_die(f"the open record for {tid} ({_track_record_path(code, tid)}) is unreadable or does "
                       f"not match this track — pass --base main to merge it to main, or --base dev to "
                       f"merge it to dev; nothing was merged")
    base = args.base or "dev"
    bref, tref = f"refs/heads/{base}", f"refs/heads/{branch}"   # T-915: never a bare name a tag can shadow
    st = _tgit(["status", "--porcelain"], wt)
    if st.returncode != 0 or st.stdout.strip():
        _track_die(f"{wt} has uncommitted changes — commit them on {branch} (PO) or drop them, then merge")
    explicit = bool((isinstance(args.test, str) and args.test.strip())
                    or isinstance(_track_cfg(root).get("test"), str) and _track_cfg(root).get("test").strip())
    test = _track_test_cmd(root, wt, args.test)
    full = bool(getattr(args, "full", False))
    closes, lane_note = (False, "") if explicit or full else _track_closes_lane(root, tid)
    # No vitest package = no relevant set to derive: the whole command is all there is.
    no_vitest = not (explicit or full or closes) and not _track_vitest_pkgs(wt)
    whole = explicit or full or closes or no_vitest
    if whole and test is None:
        _track_die("no test command — pass --test <cmd>, set `track.test` in .prdt/config.json, "
                   "or give package.json a test script")
    if no_vitest:
        lane_note = "no vitest package to derive the relevant tests from"
    failed_setup = _track_setup_failed_read(code, tid)
    if failed_setup is not None:
        if getattr(args, "setup_done", False):
            _track_setup_failed_clear(code, tid)
        else:
            cmd = failed_setup or _track_setup_cmd(root, wt) or "the setup command"
            _track_die(f"the setup step failed on an earlier merge of {tid} — the tests were not run on this tree; "
                       + _track_setup_recovery(tid, branch, wt, cmd, args.base))
    lock = _track_lock(code)
    trace_dir = None
    try:
        old = _tgit(["rev-parse", "--verify", "--quiet", bref], code).stdout.strip()
        if not old:
            _track_die(f"base branch {base} does not exist in the code repo")
        before = _lockfile_sig(wt)
        if _tgit(["merge-base", "--is-ancestor", old, tref], wt).returncode != 0:
            r = _tgit(["merge", "--no-edit", "--no-ff", bref], wt)
            if r.returncode != 0:
                un = _tgit(["diff", "--name-only", "--diff-filter=U"], wt).stdout.split()
                _tgit(["merge", "--abort"], wt)
                _track_die(f"merging {base} into {branch} conflicts in: {', '.join(un) or '(see git output)'} — "
                           f"{base} is unchanged; resolve on {branch} (re-dispatch its worker), then merge again")
            print(f"merged {base} ({old[:12]}) into {branch}")
            if _lockfile_sig(wt) != before:
                setup = _track_setup_cmd(root, wt)
                if setup and _track_run(setup, wt, "setup (lockfile changed)") != 0:
                    _track_setup_failed_write(code, tid, setup)
                    _track_die(f"the setup step failed on the merged tree — {base} is unchanged; "
                               + _track_setup_recovery(tid, branch, wt, setup, args.base))
        tenv, trace_dir = _track_trace_env(wt)
        merge_log = _track_merge_log_writer(code, tid)
        ran_rel = []    # test files the relevant run ran (a whole run's set is whatever the trace shows)
        if whole:
            why_whole = ("--test" if isinstance(args.test, str) and args.test.strip() else
                         "track.test" if explicit else "--full" if full else lane_note)
            # T-1601: the whole suite is retried too (timeout deaths alone → those files alone), on the turbo output
            rc = _track_run_retrying(test, wt, f"tests on the merged tree (whole suite: {why_whole})", env=tenv,
                                     vitests=[(p, v) for p, v in ((p, _track_vitest_bin(p, wt)) for p in _track_vitest_pkgs(wt)) if v],
                                     whole=_track_whole_rerun_ok(test, wt, explicit), log=merge_log)
            ran = f"tests `{test}`"
        else:
            if lane_note:
                print(lane_note)
            chg = [x for x in _tgit(["diff", "--name-only", old, "HEAD"], wt).stdout.splitlines() if x]
            tmap, tnote = _track_test_map_read(code)
            print(f"test-read map: {tnote}")
            plan, covered, tot, _, fallback = _track_relevant_set(wt, old, chg, tmap)
            n = sum(len(f) for _p, _v, f, _e in plan)
            if not plan:
                print(f"relevant tests: none — {len(chg)} changed file(s) against {base}, no test imports "
                      f"or names them and no package changed; merging without a test run")
                rc, ran = 0, "no relevant tests"
            else:
                if n:
                    print(f"relevant tests: {n} file(s) in {len(plan)} package(s) — {tot['changed_tests']} changed, "
                          f"{tot['importers']} importing, {tot['naming']} naming a changed file"
                          f"{', ' + str(tot['traced']) + ' by recorded file reads' if tot['traced'] else ''}"
                          f"{', ' + str(tot['scanners']) + ' always-run directory scanner(s)' if tot['scanners'] else ''}; "
                          f"{len(chg)} changed file(s) against {base}", flush=True)
                else:
                    print(f"relevant tests: none by import or name — {len(chg)} changed file(s) against {base}; "
                          f"the package's extra test steps still run", flush=True)
                if tot.get("cli_skipped"):
                    print(f"{tot['cli_skipped']} test file(s) that run the CLI through its wrapper skipped: "
                          f"they run none of those commands", flush=True)
                for pkg, _v, files, _e in plan:
                    for f in files:
                        print(f"  {pkg.relative_to(wt) if pkg != wt else '.'}: {Path(f).relative_to(pkg)}")
                rc = 0
                for pkg, vbin, files, extras_due in plan:
                    label = pkg.relative_to(wt) if pkg != wt else "."
                    if pkg in fallback:
                        print(f"whole package {label}: {', '.join(fallback[pkg][:3])}"
                              f"{' …' if len(fallback[pkg]) > 3 else ''} sits in a directory a test reads "
                              f"by listing, with no declared mapping — running the package's whole test command", flush=True)
                        steps = [" ".join([shlex.quote(vbin), "run"])]
                    elif files:
                        steps = [" ".join([shlex.quote(vbin), "run", *(shlex.quote(str(Path(f).relative_to(pkg))) for f in files)])]
                    else:
                        steps = []      # no file selected: a bare `vitest run` would be the whole suite
                    # a gitignored build output (dist/) goes stale when src/ changed: build before the tests
                    pj = read_json(Path(pkg) / "package.json")
                    has_build = isinstance(pj, dict) and isinstance(pj.get("scripts"), dict) and "build" in pj["scripts"]
                    prel = pkg.relative_to(wt).as_posix() if pkg != Path(wt) else ""
                    src_pre = (prel + "/" if prel else "") + "src/"
                    if has_build and any(c.startswith(src_pre) for c in chg):
                        if _track_run("pnpm run build", pkg, f"build ({label}: src/ changed)") != 0:
                            _track_die(f"the build of {label} failed on the merged tree — {base} is unchanged; "
                                       f"{branch} keeps the merge, fix it there and merge again")
                    ran_rel += [Path(f).resolve().relative_to(Path(wt).resolve()).as_posix() for f in files]
                    # the whole-package fallback names no file: never a retry (whole-suite command)
                    named = [] if pkg in fallback else [Path(f).relative_to(pkg).as_posix() for f in files]
                    for i, cmd in enumerate(steps + (_track_pkg_extra_steps(pkg) if (extras_due or files or pkg in fallback) else [])):
                        # T-1577: only prdt's own `vitest run` step may retry; extra steps run as before
                        rc = (_track_run_retrying(cmd, pkg, f"relevant tests ({label})", env=tenv, vitests=[(pkg, vbin)],
                                                  selected=named, log=merge_log)
                              if i < len(steps) else _track_run(cmd, pkg, f"relevant tests ({label})", env=tenv))
                        if rc != 0:
                            break
                    if rc != 0:
                        break
                ran = f"relevant tests ({n} file(s))"
        if rc != 0:
            # T-835 (decision T-822 「C」): 141 = SIGPIPE — a later pipeline stage closed the pipe early.
            why = ("\nexit 141: a later pipeline stage (such as `| head`) closed the pipe, so the run was cut short "
                   "and its result is unknown — remove the `| head` or write the output to a file"
                   if rc == 141 else "")
            _track_die(f"tests failed on the merged tree — {base} is unchanged; {branch} keeps the merge, "
                       f"fix it there and merge again{why}")
        _track_test_map_update(code, wt, trace_dir, ran_rel)
        dirty = _tgit(["status", "--porcelain"], wt)
        if dirty.returncode != 0 or dirty.stdout.strip():
            left = [ln[3:] if len(ln) > 3 else ln for ln in dirty.stdout.splitlines() if ln]
            _track_die(f"tests left the merged tree dirty ({', '.join(left) or '?'}) — {base} is unchanged; "
                       f"{branch} keeps the merge, clean it up there and merge again")
        new = _tgit(["rev-parse", "--verify", "--quiet", tref], code).stdout.strip()
        if not new or _tgit(["merge-base", "--is-ancestor", bref, new], code).returncode != 0:
            _track_die(f"{base} moved during the merge — merge again")
        holder = None
        cur = None
        for line in _tgit(["worktree", "list", "--porcelain"], code).stdout.splitlines() + [""]:
            if line.startswith("worktree "):
                cur = line[len("worktree "):]
            elif line == f"branch refs/heads/{base}":
                holder = cur
        if holder:
            r = _tgit(["merge", "--ff-only", new], holder)
        else:
            r = _tgit(["update-ref", bref, new, old], code)
        if r.returncode != 0:
            _track_die(f"fast-forwarding {base} failed: " + (r.stderr.strip() or r.stdout.strip())
                       + f" — {base} is unchanged")
        print(f"{base} fast-forwarded {old[:12]} → {new[:12]}")
        try:   # T-1596: the merged change's function names per file — `prdt schedule`'s tidy-first measure
            append_schedule_row(root, {"kind": "merge", "ts": now_iso(), "ticket": tid, "base": base,
                                       "old": old, "new": new, "funcs": merge_change_funcs(code, old, new)})
        except Exception as e:
            print(f"note: the merge row was not written to .prdt/schedule.jsonl ({type(e).__name__})")
    finally:
        try:
            lock.unlink()
        except OSError:
            pass
        if trace_dir is not None:
            shutil.rmtree(trace_dir, ignore_errors=True)
    r = _tgit(["worktree", "remove", str(wt)], code)
    if r.returncode == 0:
        print(f"worktree {wt} removed")
        # T-850: the record goes only once the worktree is gone — a worktree
        # left behind keeps its branch, and a later bare land must still read
        # "cut from main" instead of falling through to dev.
        _track_record_remove(code, tid)
    else:
        print(f"worktree remove failed: {r.stderr.strip()} — the open record is kept")
    # `git branch -d` checks mergedness against the CODE checkout's own HEAD,
    # not the land target — with `--base main` and `dev` checked out in `code`
    # (the common case) that refuses forever and leaves the branch behind
    # (T-775 grill). We just fast-forwarded `base` to `branch`'s own tip, so
    # `branch` is provably contained in `base`: check that directly and delete
    # accordingly, never against whatever `code` happens to have checked out.
    if _tgit(["merge-base", "--is-ancestor", tref, bref], code).returncode == 0:
        r = _tgit(["branch", "-D", branch], code)
        print(f"branch {branch} deleted" if r.returncode == 0 else f"branch -D failed: {r.stderr.strip()}")
    else:
        print(f"branch {branch} kept — not merged into {base} (unexpected after merge)")
    print(f"merged {tid} — {ran}{'' if ran.startswith('no ') else ' green'}; nothing pushed")


def cmd_track_drop(args):
    root, code, tid, wt, branch = _track_ctx(args)
    _track_require_open(code, wt, branch, tid)
    if not args.force:
        # code review #2 (2026-09-29): worker output is uncommitted until the
        # PO commits it (review → PO commit → land) — a plain drop must not
        # silently discard it.
        st = _tgit(["status", "--porcelain"], wt)
        if st.returncode != 0 or st.stdout.strip():
            _track_die(f"{wt} has uncommitted changes — commit them on {branch} (PO) or "
                       f"`prdt track drop {tid} --force` to discard them")
        tref = f"refs/heads/{branch}"   # T-915: a tag named like the branch never stands in for it
        on_dev = _tgit(["merge-base", "--is-ancestor", tref, "refs/heads/dev"], code).returncode == 0
        on_main = _tgit(["merge-base", "--is-ancestor", tref, "refs/heads/main"], code).returncode == 0
        if not (on_dev or on_main):
            _track_die(f"branch {branch} holds commits not on dev or main — `prdt track drop {tid} --force` "
                       f"to drop it anyway, or `prdt track merge {tid}` to keep them")
    r = _tgit(["worktree", "remove", "--force", str(wt)], code)
    if r.returncode != 0:
        _track_die("git worktree remove failed: " + (r.stderr.strip() or r.stdout.strip()))
    print(f"worktree {wt} removed")
    r = _tgit(["branch", "-D", branch], code)
    print(f"branch {branch} deleted" if r.returncode == 0 else f"branch -D failed: {r.stderr.strip()}")
    _track_record_remove(code, tid)
    print(f"dropped {tid} — nothing merged, nothing pushed")


def cmd_track(args):
    # T-833: `--base` is the main consent flag — given twice (`--base dev
    # --base main`), argparse would silently keep the last; refuse instead.
    if isinstance(args.base, list):
        if len(args.base) > 1:
            _track_die("--base given more than once — pass it once (dev or main)", 2)
        args.base = args.base[0]
    # T-1264: `land` = alias of `merge` through v1.16, removed in v1.17.
    {"open": cmd_track_open, "review": cmd_track_review, "merge": cmd_track_merge,
     "land": cmd_track_merge, "drop": cmd_track_drop}[args.action](args)



_cli_part("resource_markers")  # T-1585: resource ownership markers (T-591/T-680) → prdt_cmd/resource_markers.py


_cli_part("schedule")  # T-1585: dispatch ls|caps|wait|ctx (T-695) · lanes · schedule (T-772) · schedule record (T-773) → prdt_cmd/schedule.py


_cli_part("deploy")  # T-1585: deploy record (T-1250) · deploy merge|push (T-1563) · deploy promote (T-1581) → prdt_cmd/deploy.py


_cli_part("schedule_report")  # T-1585: schedule record|report commands (T-773) → prdt_cmd/schedule_report.py


_cli_part("resource")  # T-1585: resource (T-591/T-680) · resident resources (T-592) · iPhone line (T-1620) → prdt_cmd/resource.py


# ── design-token name check (T-689 slice 2, docs/design.md §0.8 / T-659
# Outcome "이름 검사") ────────────────────────────────────────────────────────
# T-659 pulled every value (hex/px/alpha) out of docs/design.md — the doc now
# holds token ROLES and NAMES only, and the token file
# (frontmatter `tokens:`) is the one place a value lives. What can still
# drift silently is the NAME: a doc line can go on citing a token the file no
# longer declares, or one it never declared. This is that check, plus the
# doc's second claim — that `ds_html:` names a file that actually exists —
# per T-659 Outcome's literal rule, reproduced here:
#   "참조 = 백틱 안에서 -- 로 시작하는 첫 낱말 또는 var(--…) · --x-* 는 접두어
#    일치 · 펜스 코드 블록 건너뜀 · (미발행)/(폐기) 가 붙은 줄, 그리고 그 표시가
#    붙은 헤딩 아래 절 전체 건너뜀. 모르는 이름마다 finding(줄 번호 + 이름).
#    ds_html: 경로에 파일이 없으면 finding 하나."
# Entirely silent (not even the ds_html check) when frontmatter has no
# `tokens:` key — without a token file to compare against there is nothing
# to check (T-689 acceptance).
_DESIGN_TOKEN_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
_DESIGN_TOKEN_BACKTICK_RE = re.compile(r"`([^`\n]+)`")
_DESIGN_TOKEN_VAR_RE = re.compile(r"var\((--[a-zA-Z0-9-]+)\)")
_DESIGN_TOKEN_MARK_RE = re.compile(r"\(미발행\)|\(폐기\)")
_DESIGN_TOKEN_WORD_SPLIT_RE = re.compile(r"[\s,/]")
# A token cited immediately after a DIFFERENT source file's name (only a
# Korean possessive particle between the two backtick spans) is a fact ABOUT
# that file, not a claim against the tokens: file — real case (T-659 Outcome
# "글꼴" F5, docs/design.md §4.1): "`md-recipes.css` 의 `--font-sans`(시스템
# 스택)는 읽는 곳이 없는 잔재다" names a token that genuinely lives in a
# sibling CSS file, on purpose; flagging it would be a false positive, not a
# caught drift. Narrow on purpose — only fires when a DIFFERENT file's name
# (not the tokens: file's own basename) sits directly before the token.
_DESIGN_TOKEN_FOREIGN_FILE_RE = re.compile(r"\.(?:css|ts|tsx|mjs|jsx|json)$")
_DESIGN_TOKEN_PARTICLE_RE = re.compile(r"^\s*의\s*$")
_DESIGN_TOKEN_DECL_RE = re.compile(r"(--[a-zA-Z0-9-]+)\s*:")


def _design_token_mark_skip_lines(lines):
    """Line numbers to drop: a line carrying `(미발행)`/`(폐기)` itself, or
    sitting under a heading that carries the mark — the whole section, up to
    (not including) the next heading at the same or a shallower level that
    does not carry it."""
    skip = set()
    current_level = None
    for ln, line in lines:
        m = _DESIGN_TOKEN_HEADING_RE.match(line)
        if m:
            level = len(m.group(1))
            if current_level is not None and level <= current_level:
                current_level = None
            if _DESIGN_TOKEN_MARK_RE.search(line) and current_level is None:
                current_level = level
        if current_level is not None or _DESIGN_TOKEN_MARK_RE.search(line):
            skip.add(ln)
    return skip


def _design_token_refs(text, tokens_basename):
    """[(line_no, name)] — every token name `docs/design.md` cites, by the
    rule above. `tokens_basename` is the tokens: file's own basename, the one
    filename a preceding backtick span is never treated as "foreign" for."""
    lines = _md_structural_lines(text)
    skip = _design_token_mark_skip_lines(lines)
    refs = []
    for ln, line in lines:
        if ln in skip:
            continue
        spans = list(_DESIGN_TOKEN_BACKTICK_RE.finditer(line))
        for idx, sp in enumerate(spans):
            content = sp.group(1)
            if not content.startswith("--"):
                continue
            if idx > 0:
                prev = spans[idx - 1]
                between = line[prev.end():sp.start()]
                if (_DESIGN_TOKEN_PARTICLE_RE.match(between)
                        and _DESIGN_TOKEN_FOREIGN_FILE_RE.search(prev.group(1))
                        and Path(prev.group(1)).name != tokens_basename):
                    continue
            refs.append((ln, _DESIGN_TOKEN_WORD_SPLIT_RE.split(content, 1)[0]))
        for m in _DESIGN_TOKEN_VAR_RE.finditer(line):
            refs.append((ln, m.group(1)))
    return refs


def _design_declared_token_names(text):
    """Every custom-property name the token file declares (`--name:` — the
    left side of a declaration), comments stripped first — same parsing
    convention as the generator (T-659 Outcome, "파싱: 주석 제거…")."""
    stripped = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return set(_DESIGN_TOKEN_DECL_RE.findall(stripped))


def _design_token_known(name, declared):
    """`--x-*` matches by prefix (T-659 Outcome rule) — `*` can sit anywhere
    in the name (`--persona-*-subtle`, not only a trailing `--persona-*`), so
    it is resolved as a wildcard segment against every declared name."""
    if "*" not in name:
        return name in declared
    pattern = re.compile("^" + re.escape(name).replace(r"\*", "[a-zA-Z0-9-]*") + "$")
    return any(pattern.match(d) for d in declared)


def design_token_name_warnings(root):
    """T-689 slice 2 — docs/design.md §0.8's name check: every token name the
    doc cites must exist in the file its own frontmatter `tokens:` names, and
    the file its `ds_html:` names must exist on disk. Silent entirely
    (both halves) when `tokens:` is absent."""
    root = Path(root)
    design_path = docs_path(root, "design.md")
    if not design_path.is_file():
        return []
    fm, _ = parse_frontmatter(design_path)
    tokens_rel = fm.get("tokens")
    if not tokens_rel:
        return []
    tokens_rel = re.split(r"\s+#", tokens_rel, maxsplit=1)[0].strip()
    try:
        text = design_path.read_text(encoding="utf-8")
    except OSError:
        return []
    warns = []
    tokens_path = root / tokens_rel
    if tokens_path.is_file():
        try:
            tokens_text = tokens_path.read_text(encoding="utf-8")
        except OSError:
            tokens_text = ""
        declared = _design_declared_token_names(tokens_text)
        for ln, name in _design_token_refs(text, Path(tokens_rel).name):
            if not _design_token_known(name, declared):
                warns.append(f"design.md:{ln}: unknown design token {name} (not in {tokens_rel})")
    else:
        warns.append(f"design.md: tokens file not found: {tokens_rel}")
    ds_html_rel = fm.get("ds_html")
    if ds_html_rel:
        ds_html_rel = re.split(r"\s+#", ds_html_rel, maxsplit=1)[0].strip()
        if not (root / ds_html_rel).is_file():
            warns.append(f"design.md: ds_html file not found: {ds_html_rel}")
    return warns


# ── T-1566: shipped version folder (deploy design §3.1 · I5) ─────────────────────────────
# What shipped = a product's DEPLOY.md `deployed.version` (written only by `prdt deploy record`, which takes
# it from the closed `place: deploy` decision whose `target:` tree is origin/main's tree, T-1565). The write
# guard (prdt-worktree-guard.sh) refuses a new ticket file or a `git mv`/`mv` into a version folder at or
# below it; doctor reports the two drifts below. Spec: docs/productune/artifacts/v1.17/
# deploy-target-and-version-boundary.md §3.1 · §6 I5.
def deployed_record_version(path):
    """`deployed.version` of a DEPLOY.md (the one-line flow `deployed: {version: v1.2, …}` or the block form),
    or None — no file, a symlink, no frontmatter, no record, an off-shape value. Same reading as the
    statusline's `_deployed_version` and the guard's."""
    path = Path(path)
    try:
        if path.is_symlink() or not path.is_file():
            return None
        head = path.read_text(encoding="utf-8", errors="replace")[:65536].split("\n")
    except OSError:
        return None
    if not head or head[0].strip() != "---":
        return None
    block = False
    for ln in head[1:]:
        if ln.strip() == "---":
            return None
        if block:
            m = re.match(r"\A\s+version\s*:\s*(.*?)\s*\Z", ln)
            if m:
                v = m.group(1).strip("\"'")
                return v if VERSION_ID_RE.fullmatch(v) else None
            if ln.strip() and not ln[:1].isspace():
                return None
            continue
        m = re.match(r"\Adeployed\s*:\s*(.*?)\s*\Z", ln)
        if not m:
            continue
        if not m.group(1):
            block = True
            continue
        m2 = re.search(r"[{,]\s*version\s*:\s*([^,}\s]+)", m.group(1))
        v = m2.group(1).strip("\"'") if m2 else None
        return v if v and VERSION_ID_RE.fullmatch(v) else None
    return None


def _shipped_decision_untargeted(tdir, shipped):
    """True when the `shipped` version folder under `tdir` holds a closed `place: deploy` decision and none of
    them carries `target:` — a decision written before T-1565 added the key (e.g. v1.16.4 T-1532). Closed
    records are not rewritten, so the origin/main-by-tree check has nothing to compare there (PO, T-1566)."""
    want = _version_id_canon(shipped)
    closed = []
    for vdir in sorted(tdir.glob("v*")) if want and tdir.is_dir() else []:
        if not (vdir.is_dir() and VERSION_ID_RE.fullmatch(vdir.name)) or _version_id_canon(vdir.name) != want:
            continue
        for p in sorted(vdir.glob("T-*.md")):
            try:
                fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
            except OSError:
                continue
            if fm.get("type") == "decision" and fm.get("place") == "deploy" and fm.get("status") == "done":
                closed.append(fm)
    return bool(closed) and not any("target" in fm for fm in closed)


def shipped_version_warnings(root, st):
    """Doctor, per product with a DEPLOY.md (§3.1): (1) origin/main of its code repo (the local tracking ref,
    no fetch) matches no closed `place: deploy` decision by tree — silent when the shipped version's closed
    deploy decision predates `target:`; (2) its `deployed.version` is po-state's open
    version while that stage is not `ship`."""
    root = Path(root)
    prods = project_products(root)
    warns = []
    for prod in (prods or [None]):
        dep_md = product_docs_dir(root, prod) / "DEPLOY.md"
        if not dep_md.is_file():
            continue
        label = prod or "the product"
        shipped = deployed_record_version(dep_md)
        stage, vid, _ = line_state(st, None if (not prods or prod == prods[0]) else prod)
        open_v = split_line_id(vid)[1] if vid else None
        if shipped and open_v and _version_id_canon(shipped) == _version_id_canon(open_v) and stage != "ship":
            warns.append(f"deploy: {label} shipped {shipped} ({docs_rel(root, dep_md)} `deployed:`), which is po-state's "
                         f"open version, but its stage is {stage or 'unset'}, not ship")
        code = product_code_root(root, prod)
        remote, err = deploy_remote(root, prod)
        if err:
            continue   # the deploy config line (deploy_config_warnings) names it
        rc, out = _target_git(code, ["rev-parse", "--verify", "-q", f"refs/remotes/{remote}/main^{{commit}}"], 10)
        main = out.strip() if rc == 0 else ""
        if not main:
            continue   # nothing on a remote main to compare
        if shipped and _shipped_decision_untargeted(product_docs_dir(root, prod) / "tickets", shipped):
            continue   # the shipped decision predates `target:` — nothing to compare by tree
        res = place_target_check(root, main)
        # a shipped decision reads `used` (its tag is on the remote); an unreadable remote cannot say
        if res["ok"] or res.get("missing") in ("used", "remote-unreadable"):
            continue
        warns.append(f"deploy: {label} {remote}/main {main[:8]} matches no closed `place: deploy` decision by tree "
                     f"({res['fact']})")
    return warns


def cmd_doctor(_args):
    root = require_root()
    st = read_json(root / ".prdt" / "po-state.json")
    con, tviol, _pages, _mpages = rebuild_index(root)
    # ROWS first, id-keyed map second (T-549). The map is what the deps/staleness
    # checks need — they ask questions ABOUT an id. Any check that measures
    # across version dirs must read the rows: an id present in two dirs collapses
    # to one entry in the map, and a check fed the map then sees a 1-dir span where
    # the rows hold 2 — a false SILENCE, the worst class available in the instrument
    # v1.8's goal is measured with.
    trows = [r for r, _, _ in (scan_tickets(root) or [])]
    tickets = {r["id"]: r for r in trows}
    droot = discipline_root()
    extra_repos = product_code_repos(root)[1:]   # T-1529: added products' own code repos

    # The roster. Order here IS the print order. The second element of every
    # entry is the DECLARED family (T-560) — the one thing a person adding a
    # check must not leave out, and the one thing the verdict refuses to guess.
    roster = [
        ("po-state shape", FAMILY_DE, lambda: po_state_warnings(st, root)),
        # T-1103: a half-moved docs layout (docs/_shared/ beside an old docs/tickets/) —
        # the error line of the approved screen set (layout-start: half).
        ("docs layout", FAMILY_DE, lambda: layout_doctor_warnings(root)),
        ("ticket index", FAMILY_PROJECT, lambda: [f"ticket: {v}" for v in tviol]),
        # Whether a duplicated id deserves its own warning was left open by T-549
        # and answered by T-551: it does, ONCE, from a dedicated check — never as
        # a side effect of a check whose subject is something else. Over the rows,
        # for the same reason: the id-keyed map is *defined* by collapsing an id,
        # so it is the one input in which this violation cannot be seen.
        ("duplicate ticket id", FAMILY_PROJECT, lambda: duplicate_ticket_id_warnings(trows)),
        # T-1588 (diagnosis v1.17 C4): a ticket in another product's folder — id prefix · open `also:`.
        ("cross-product ticket", FAMILY_PROJECT, lambda: cross_product_ticket_warnings(root, trows)),
        # T-1514: one 자투리 lane record per version — two hide which list the user chose.
        ("jatturi lane record", FAMILY_PROJECT, lambda: jatturi_record_warnings(trows) + jatturi_lookalike_doctor_warnings(trows)),
        # T-1608: open tickets in no lane (레인 미배정) while a lane record exists.
        ("lane unassigned", FAMILY_PROJECT, lambda: lane_unassigned_doctor_warnings(root)),
        # T-1543: lane record `bundles:` / bundle record shape · `carried:` entry shape (design §4 · §2).
        ("bundle records + carried", FAMILY_PROJECT, lambda: bundle_record_warnings(trows) + carried_entry_warnings(trows)),
        # T-1126: carve-out (2) switched off by a post-read check, or a result ref left undeleted.
        ("cloud tests", FAMILY_PROJECT, lambda: cloud_test_doctor_warnings(root)),
        *[(f"cloud tests ({', '.join(ps)})", FAMILY_PROJECT, lambda c=c: cloud_test_doctor_warnings(root, c))
          for ps, c in extra_repos],
        # T-685: same `fmt_ticket_body` transform `tickets fmt --check` reads —
        # advisory, never verdict-changing (a frame slip is a `tickets fmt`
        # away, not a discipline↔execution mismatch); silent on any ticket
        # created before the frame's landing date.
        ("ticket frame", FAMILY_PROJECT, lambda: ticket_frame_warnings(root, trows)),
        # T-1258: advisory — a decision closed after landing without outcome ### why/how/module/what.
        ("decision outcome keys", FAMILY_PROJECT, lambda: decision_outcome_key_warnings(root, trows)),
        ("decision place (T-1497)", FAMILY_PROJECT, lambda: decision_place_warnings(root, trows)),
        # T-1566: what shipped (DEPLOY.md · origin/main) against the deploy decisions and po-state (design §3.1).
        ("shipped version", FAMILY_PROJECT, lambda: shipped_version_warnings(root, st)),
        # T-1440: same `effect_report` `tickets fmt --check` prints — advisory (the close refusal is the gate).
        ("effect check", FAMILY_PROJECT, lambda: effect_check_warnings(root, trows)),
        ("ticket deps + staleness", FAMILY_PROJECT, lambda: ticket_graph_warnings(root, tickets)),
        ("stage signals", FAMILY_PROJECT, lambda: stage_signal_warnings(st, tickets, project_line_names(root), root)),
        ("ticket dependency cycle", FAMILY_PROJECT, lambda: ticket_cycle_warnings(tickets)),
        *([("products", FAMILY_DE,
            lambda: line_config_warnings(root) + prd_line_layout_warnings(root, st))]
          if project_declares_lines(root) else []),
        # artifacts — version-bucket placement + manifest registration (T-512).
        # Supersedes the referencing-ticket scan, which was never the checkable
        # condition: it missed a file naming its own ticket in its title, and it
        # cleared a file only because a LATER round's ticket happened to cite it.
        ("artifact placement", FAMILY_PROJECT, lambda: all_artifact_placement_warnings(root)),
        # PRD layout — one file per closed version · one open section in PRD.md ·
        # a stub for a tickets-only round · the gap a ticket dir with no record
        # leaves (T-657). Fires on the pre-migration shapes too (history.md lump,
        # several `## v` sections in PRD.md) — measured 2026-09-18: ntf-pm ran
        # 8 days in the second shape with no tool saying so.
        #
        # FAMILY_DE, not FAMILY_PROJECT (T-657 QA, 2026-09-22): the acceptance
        # line reads "a check FAILS when a closed version section is found
        # anywhere other than its per-version file", and only this family's
        # findings reach `violations=` — a 5-warning fixture printed five ⚠
        # lines beside a tail still reading `violations=0`. Every line this
        # check emits is disk disagreeing with a sentence in contracts §Fixed
        # paths, which is precisely this family's question.
        ("PRD layout", FAMILY_DE, lambda: prd_layout_warnings(root, st)),
        # main-push block: install where it is ours to write, report where it is not (T-481)
        ("main-push block", FAMILY_DE, lambda: prepush_warnings(root)),
        # promotion path: read the repo's own policy, report where it differs from
        # the discipline default (T-506)
        ("git promotion path", FAMILY_DE, lambda: promotion_warnings(root)),
        # README staleness at the newest cut tag (T-589, retro.md/patch-cycle.md
        # §Rules 37e98bf): discipline↔execution, not project — the rule tests
        # whether what ships agrees with what the README claims, the same
        # question every other FAMILY_DE check asks.
        ("readme vs shipped tag", FAMILY_DE, lambda: readme_stale_at_tag_warnings(root)),
        ("release notes vs cut tags", FAMILY_PROJECT, lambda: release_notes_gap_warnings(root)),
        # T-1529: the same four checks for every added product's own code repo (a product sharing a
        # repo is read once, under the repo's first product)
        *[chk for ps, c in extra_repos for chk in (
            (f"main-push block ({', '.join(ps)})", FAMILY_DE, lambda c=c: prepush_warnings(root, c)),
            (f"git promotion path ({', '.join(ps)})", FAMILY_DE, lambda c=c: promotion_warnings(root, c)),
            (f"readme vs shipped tag ({', '.join(ps)})", FAMILY_DE, lambda c=c: readme_stale_at_tag_warnings(root, c)),
            (f"release notes vs cut tags ({', '.join(ps)})", FAMILY_PROJECT,
             lambda c=c: release_notes_gap_warnings(root, c)))],
        # T-1581: a `deploy` object `prdt deploy` would refuse (deploy design §2.1)
        ("deploy config", FAMILY_PROJECT, lambda: deploy_config_warnings(root)),
        # meta backup lag + drift + fixed-path parity (T-428)
        ("meta backup lag", FAMILY_PROJECT, lambda: meta_backup_lag_warnings(root)),
        ("meta drift", FAMILY_PROJECT, lambda: meta_drift_warnings(root)),
        ("meta allowlist parity", FAMILY_PROJECT,
         lambda: [w for w in [meta_allowlist_parity_warning()] if w]),
        ("meta exclude parity", FAMILY_PROJECT,
         lambda: [w for w in [meta_exclude_parity_warning()] if w]),
        # feature seam — orphan specs · pending promotion judgments · stale
        # non-promotion records (T-548). `feature:` is a grouping key: a value with
        # no spec file is legal, so what is reported is a judgment left pending,
        # never a missing file (T-547 §6). T3 is a span ACROSS version dirs, so it
        # is computed over the rows T-547 §2 names, never over the id-keyed map.
        ("feature seam", FAMILY_PROJECT, lambda: feature_seam_warnings(root, trows)),
        # edge value checks E2 · E3 · E5(unknown-relation-key) · E6 (T-674 slice 2a) —
        # design linkage-design.md §2. project family: a stray value here is data a
        # person fixes in the md, never prdt's own discipline↔execution mismatch.
        ("wiki ticket edge (E2)", FAMILY_PROJECT, lambda: wiki_ticket_edge_warnings(root, tickets)),
        ("wiki version edge (E3)", FAMILY_PROJECT, lambda: wiki_version_edge_warnings(root, st)),
        ("ticket relation key (E5)", FAMILY_PROJECT, lambda: ticket_relation_key_warnings(root, trows, st)),
        ("artifact ticket edge (E6)", FAMILY_PROJECT, lambda: artifact_ticket_edge_warnings(root, tickets)),
        # P1 (prd form) · E4 (prd_item edge) — T-674 slice 2b, design §2.4 /
        # T-663 Outcome literals. Project family, same posture as E2-E6 above.
        ("PRD form (P1)", FAMILY_PROJECT, lambda: prd_form_warnings(root, st, tickets)),
        ("prd_item edge (E4)", FAMILY_PROJECT, lambda: prd_item_edge_warnings(root, st, trows)),
        # T-992: advisory — share of tickets without prd_item per open version.
        ("prd_item coverage", FAMILY_PROJECT, lambda: Advisory(prd_item_coverage_notes(root, st, trows))),
        # W7 (T-674 slice 2d, design §2.2 A(a) / §2.7) — report-only, same
        # FAMILY_PROJECT posture as the edge-value checks above: a commit after
        # close can be a legitimate fix, never a discipline↔execution mismatch.
        ("ticket close drift (W7)", FAMILY_PROJECT, lambda: ticket_close_drift_warnings(root, tickets)),
        # design-token name check (T-689 slice 2, design.md §0.8): a doc-cited
        # token name absent from the tokens: file, or a missing ds_html: file
        # — data a person fixes in design.md, same posture as the edge-value
        # checks above, never a discipline↔execution mismatch.
        ("design token names", FAMILY_PROJECT, lambda: design_token_name_warnings(root)),
        # accumulated per-case rebuilds of an expensive shared test setup (T-537).
        # Static count of a SHAPE, never a timing run — the habit and the code-review
        # check cover the write and the diff; this layer covers the only view neither
        # has, the accumulation across files and rounds that no single diff shows.
        ("test setup rebuild", FAMILY_PROJECT, lambda: test_setup_rebuild_warnings(root)),
        # wiki — project store, then the machine store (§8b) it now searches alongside
        ("wiki lint", FAMILY_PROJECT, lambda: wiki_lint(root)),
        # T-664: any wiki page's `single_site` frontmatter names it the one
        # citation site for a fact — this rule knows nothing about the fact
        # itself, only the shape. FAMILY_PROJECT: a restated line is data a
        # person fixes in the md, same posture as the edge-value checks above.
        ("wiki-single-site", FAMILY_PROJECT, lambda: wiki_single_site_warnings(root, trows)),
        ("machine wiki", FAMILY_PROJECT, lambda: machine_wiki_warnings()),
        # resident VM/docker state — report only, never act (T-592). FAMILY_DE,
        # not FAMILY_PROJECT: this detects the missed case of T-591's discipline
        # rule (the booting persona stops what it started) — a resource still
        # resident past the threshold IS a discipline↔execution mismatch, and
        # filing it here is also what makes an absent `lume`/`docker` print as
        # "could not look" via the existing Skipped precedent (FAMILY_PROJECT
        # checks have no such print path — none of them ever return Skipped).
        ("resident machine resources", FAMILY_DE, lambda: resident_machine_resource_warnings()),
        # T-680 S4: an unresolved failed stop, same family/reasoning as the
        # check just above (a resource this discipline's own duty never
        # finished stopping).
        ("resource stop failures", FAMILY_DE, lambda: resource_stop_failure_warnings()),
        # dead discipline-path citations in live SoT docs (T-535) — wiki lint only
        # resolves [[wikilink]] targets inside docs/wiki/, this covers plain-path
        # citations everywhere else a persona habit/bookshelf doc or design.md makes one
        ("dead discipline-path citations", FAMILY_DE, lambda: dead_discipline_path_warnings(root)),
        # C2 (design linkage §2, T-674 slice 2c) — shared discipline text
        # (doctrine/contracts/habit/playbooks) may never cite a machine-store
        # page by name; `overrides/` is exempt (inherently machine-scoped).
        # Advisory (T-674 slice 2c follow-up): design linkage §2 C2 says
        # "doctor warns" — a ⚠ line, never a FAMILY_DE violation.
        ("discipline machine-page citation", FAMILY_DE, lambda: discipline_machine_citation_warnings(droot)),
        # override caps + cross-layer duplicates (§8b)
        ("override caps", FAMILY_DE, lambda: override_warnings(root)),
        # register object — file legality as the resolver sees it + body budget (T-586)
        ("register", FAMILY_DE, lambda: register_warnings(droot)),
        # hook roster parity + governor fire evidence (T-445 / T-491)
        ("hook roster + governor fire", FAMILY_DE, lambda: hook_registration_warnings()),
        # a basename registered more than once on one event (T-645) — the
        # existence check above cannot see a DOUBLED roster, only an absent one
        ("hook roster duplicates", FAMILY_DE, lambda: hook_roster_duplicate_warnings()),
        # a registered command whose absolute path is gone (T-640) — independent of
        # the mirror: the basename check above cannot see a dead PATH
        ("hook command targets", FAMILY_DE, lambda: hook_dangling_command_warnings()),
        # statusline registration — user + project-level (T-500)
        ("statusline registration", FAMILY_DE, lambda: statusline_warnings(root)),
        # viewer generator (T-868) — node · checkout · cli.mjs · packages/viewer inputs (T-871);
        # FAMILY_PROJECT: a missing local dependency is this machine's setup, not a
        # discipline↔execution mismatch, so it never moves the verdict tail.
        ("viewer generator", FAMILY_PROJECT, lambda: viewer_doctor_warnings()),
        # prdt script mirror↔repo drift (T-507 follow-up) — independent of whether a
        # discipline mirror exists at all.
        ("prdt script mirror drift", FAMILY_DE, lambda: prdt_script_drift_warnings()),
        ("bin helper modules", FAMILY_DE, lambda: bin_helper_warnings()),
        # T-977: a broken project word list is skipped by the write-time hook
        ("project word list", FAMILY_PROJECT, lambda: wordlist_project_warnings(root)),
        # T-1304: a broken canon entry is skipped by the hook too — say so here
        ("canon word list", FAMILY_DE, lambda: wordlist_canon_warnings()),
        # meta-cli bridge (dist/bin/meta-cli.cjs) behind packages/core/src (T-731) —
        # a BUILD staleness, not a mirror-content diff like the three checks
        # around it, but the same family: a committed fix binds nothing until
        # something rebuilds the artifact that actually runs.
        ("meta-cli bridge staleness", FAMILY_DE, lambda: meta_bridge_staleness_warnings()),
        # hook mirror↔repo drift (T-532) — same independence from droot: the hooks
        # mirror lives at a fixed prdt_home()/hooks path, not behind
        # discipline_root()'s mirror-vs-repo-fallback preference.
        ("hook mirror drift", FAMILY_DE, lambda: hook_mirror_drift_warnings()),
        # agent stubs `agents/prdt-*.md` — the fourth discipline surface (T-578):
        # installed↔repo drift (violation, like the two mirror checks above),
        # per-stub byte budget (advisory, like `discipline line caps`), and the
        # stub↔discipline-tree duplicate sweep (violation, the override
        # cross-layer duplicate's key at sentence grain).
        ("agent stub mirror drift", FAMILY_DE, lambda: agent_stub_drift_warnings()),
        ("agent stub size budget (editorial)", FAMILY_DE, lambda: agent_stub_budget_warnings()),
        ("agent stub duplicates vs discipline", FAMILY_DE, lambda: agent_stub_duplicate_warnings(droot)),
        # mirror↔repo content drift (T-507) — before the caps check so a stale
        # mirror is reported even when it happens to still be within cap
        ("discipline mirror drift", FAMILY_DE, lambda: discipline_mirror_drift_warnings(droot)),
        ("discipline menus", FAMILY_DE, lambda: discipline_caps_warnings(droot)),
        # line caps are an editorial guide (advisory) since T-577 — bytes gate delivery
        ("discipline line caps (editorial)", FAMILY_DE, lambda: discipline_line_caps(droot)),
        # byte budgets beside those line caps — a real gate (T-701): closes the
        # exact hole T-577 named (growth folded inside a line passes the line
        # cap unseen) by checking bytes directly, per document and per persona.
        ("discipline byte caps", FAMILY_DE, lambda: discipline_byte_caps(droot)),
        # what actually reaches a session: parts needed vs hook slots registered (T-577)
        ("discipline delivery", FAMILY_DE, lambda: discipline_delivery_warnings(droot)),
        ("discipline delivery headroom", FAMILY_DE, lambda: discipline_delivery_headroom(droot)),
        # T-1552: every registered moment names a hook that is installed + registered
        ("moment registry", FAMILY_DE, lambda: moment_hook_warnings(droot)),
        ("override moment marks", FAMILY_DE, lambda: override_mark_warnings(root, droot)),
    ]

    records = [doctor_record(name, family, fn()) for name, family, fn in roster]
    warns = [w for r in records for w in r["warnings"]]

    for w in warns:
        print(w if w.startswith("✗ ") else f"⚠ {w}")
    summary = discipline_delivery_summary(droot)
    if summary:
        print(summary)
    for line in moment_fire_notes(droot):   # T-1552: informational, not counted
        print(line)
    iph_line = iphone_machine_line(root)   # T-1620: informational, never counted in violations
    if iph_line:
        print("doctor: " + iph_line)   # doctor has two line kinds: `⚠ ` findings and `doctor: ` lines
    for line in doctor_verdict_lines(records):
        print(line)
    print(("doctor: clean" if not warns else f"doctor: {len(warns)} warning(s)") + " (non-blocking)")


_cli_part("layout")  # T-1585: layout migrate|check (T-1103) · migrate (§12.5) · CLAUDE.md cleanup (T-396) → prdt_cmd/layout.py


_cli_part("preflight")  # T-1585: preflight (T-525) → prdt_cmd/preflight.py


_cli_part("env")  # T-1585: env check (T-677 S1) → prdt_cmd/env.py


# ── T-977: UX-writing word list ───────────────────────────────────────────────
# A blacklist with a plain replacement per entry (T-978 = A), one JSON file per
# BCP-47 language under discipline/wordlist/ (mirrored to ~/.prdt with the rest
# of discipline/), extended per project by `.prdt/wordlist/<lang>.json` (same
# schema; an entry whose `word` matches a canon entry replaces it, any other is
# appended — canon is never edited). T-1262: schema 2 (`concept` · `say` ·
# `avoid[]` · `except_line` · `scope` · `cases`) is read alongside schema 1, per
# entry; `concept` is the merge key `word` was. Checked by `prdt wordlist check` and, at
# write time, by prdt-wordlist-check.sh (PostToolUse Write|Edit|MultiEdit) on the
# UX-writing surfaces below. `prdt wordlist export` is the import path for a
# product's runtime LLM prompts (patterns are kept to the Python/JS regex
# common subset; `flags` is "i" or absent).
WORDLIST_SURFACES = (
    ("artifacts", re.compile(r"^docs/artifacts/.+\.(?:html?|md)$")),
    ("prd", re.compile(r"^docs/prd/PRD\.md$")),
    ("ticket-body", re.compile(r"^docs/tickets/.+\.md$")),
)
WORDLIST_SURFACE_RES = tuple(rx for _, rx in WORDLIST_SURFACES)
# contracts §Language surface names an entry's `scope` may list; `user-chat` has
# no path (`prdt wordlist check --surface user-chat`).
WORDLIST_SCOPE_NAMES = ("user-chat", "prd", "artifacts", "ticket-body")


def wordlist_surface_of(as_is_rel):
    """Surface name of a docs path (As-Is layout), or None."""
    for name, rx in WORDLIST_SURFACES:
        if rx.match(as_is_rel):
            return name
    return None
_WORDLIST_HTML_SKIP = {"script", "style", "code", "pre", "del", "s", "template", "noscript"}
_WORDLIST_HTML_ATTRS_RE = re.compile(r"""(?<![\w-])(?:title|alt|placeholder|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.I)
_WORDLIST_HOOK_MAX_LINES = 15
_WORDLIST_URL_RE = r"\bhttps?://[^\s<>\"')\]]+"
# Per-entry, per-file match budget (seconds): a catastrophic pattern (a project
# list's `(가+)+나`) is skipped with a warning instead of stalling the write.
_WORDLIST_TIMEOUT_S = 0.5


class WordlistError(Exception):
    pass


def wordlist_canon_dir():
    d = discipline_root()
    return d / "wordlist" if d and (d / "wordlist").is_dir() else None


def _wordlist_read(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise WordlistError(f"prdt wordlist: cannot read {path}: {e}")
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        raise WordlistError(f"prdt wordlist: {path}: expected an object with an `entries` list")
    return data["entries"]


# T-1080 — a language tag reaches a path (`<lang>.json`) and hook output, and
# `.prdt/config.json` arrives with a clone: only a BCP-47-shaped tag
# (language subtag + alphanumeric subtags) is ever used, so `../..`, `/`, a
# line break or any other byte never gets there.
WORDLIST_LANG_RE = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*")


def wordlist_lang_ok(lang):
    return isinstance(lang, str) and WORDLIST_LANG_RE.fullmatch(lang) is not None


def _wordlist_project_file(root, lang):
    return Path(root) / ".prdt" / "wordlist" / f"{lang}.json" if root else None


def _wordlist_str_list(v):
    if isinstance(v, str):
        return [v]
    if isinstance(v, list) and v and all(isinstance(x, str) and x for x in v):
        return list(v)
    return None


# T-1263 — three shapes that load fine but break later: a numbered backreference
# (`\1`, `(?(1)…)`) changes meaning once `avoid` items are joined as
# `(?:p1)|(?:p2)` for `export`; an inline global flag (`(?i)`) is not at the start
# of the joined pattern, so `export` cannot compile it; a malformed `cases` makes
# the case runner raise. Each is refused at load (project list: warning + entry
# skipped, same as every other bad entry).
_WORDLIST_BACKREF_RE = re.compile(r"(?<!\\)(?:\\\\)*(?:\\[1-9]|\(\?\([0-9]+\))")
_WORDLIST_INLINE_FLAG_RE = re.compile(r"(?<!\\)(?:\\\\)*\(\?[aiLmsux]+(?:-[imsx]+)?\)")


def _wordlist_check_joined(pairs):
    """ValueError when several `avoid` items cannot be joined into one export pattern."""
    if len(pairs) < 2:
        return
    for i, (pt, _) in enumerate(pairs, 1):
        if _WORDLIST_BACKREF_RE.search(pt):
            raise ValueError(f"`avoid` item {i} uses a numbered backreference; across joined `avoid` items its number changes (use one item, or a named group)")
        if _WORDLIST_INLINE_FLAG_RE.search(pt):
            raise ValueError(f"`avoid` item {i} has an inline global flag such as (?i); use `flags` (the joined export pattern cannot carry it)")
    try:
        for pt, _ in pairs:
            re.compile(pt)
    except re.error:
        return   # reported per item as a bad pattern
    try:
        re.compile("|".join(f"(?:{pt})" for pt, _ in pairs))
    except re.error as ex:
        raise ValueError(f"`avoid` items cannot be joined into one export pattern: {ex}")


def _wordlist_check_cases(cases):
    """ValueError unless `cases` is absent or {hit?: [case…], miss?: [case…]}, a
    case being {text: str, kind?: md|html, n?: int ≥ 1 (hit only)}."""
    if cases is None:
        return
    if not isinstance(cases, dict) or not set(cases) <= {"hit", "miss"}:
        raise ValueError("`cases` is an object with only `hit` and `miss` lists")
    for group, items in cases.items():
        if not isinstance(items, list):
            raise ValueError(f"`cases.{group}` is a list")
        for c in items:
            if not isinstance(c, dict) or not set(c) <= {"text", "kind", "n"} or not isinstance(c.get("text"), str) or not c["text"]:
                raise ValueError(f"every `cases.{group}` item is an object with a `text` string (and optional `kind`, `n`)")
            if "kind" in c and c["kind"] not in ("md", "html"):
                raise ValueError(f"`cases.{group}` `kind` is md or html")
            if "n" in c and (group != "hit" or isinstance(c["n"], bool) or not isinstance(c["n"], int) or c["n"] < 1):
                raise ValueError("`n` is an integer ≥ 1 and only on a `hit` case")


def _wordlist_normalize(e):
    """One raw entry (schema 1 or 2, told apart per entry) → the internal entry,
    or raises ValueError(reason). The internal entry keeps the schema-1 keys
    (`word` `pattern` `flags` `replace` `except_line` `note`) in the order a
    schema-1 file has them, so `export` is schema 1 whichever schema it read;
    `_avoid` = [(pattern, flags)], `_scope`, `_cases` are internal."""
    if not isinstance(e, dict):
        raise ValueError("entry is not an object")
    if "concept" in e:
        word = e["concept"]
        replace = _wordlist_str_list(e.get("say"))
        avoid = e.get("avoid")
        if not isinstance(word, str) or not word or replace is None or not isinstance(avoid, list) or not avoid:
            raise ValueError("a schema 2 entry needs `concept`, `say` and a non-empty `avoid[]`")
        pairs = []
        for a in avoid:
            if not isinstance(a, dict) or not isinstance(a.get("pattern"), str) or not a["pattern"] \
                    or not isinstance(a.get("flags") or "", str):
                raise ValueError("every `avoid` item needs a `pattern` string")
            pairs.append((a["pattern"], a.get("flags") or ""))
        scope = e.get("scope")
        if scope is not None and not (isinstance(scope, list) and scope and all(x in WORDLIST_SCOPE_NAMES for x in scope)):
            raise ValueError(f"`scope` lists only {' · '.join(WORDLIST_SCOPE_NAMES)}")
        _wordlist_check_joined(pairs)
        _wordlist_check_cases(e.get("cases"))
        out = {"word": word}
        flagset = {f for _, f in pairs}
        if len(pairs) == 1:
            out["pattern"] = pairs[0][0]
        else:
            out["pattern"] = "|".join(f"(?:{pt})" for pt, _ in pairs)
        if len(flagset) == 1 and "" not in flagset:
            out["flags"] = next(iter(flagset))
        elif len(flagset) > 1:
            out["_mixed_flags"] = True
        out["replace"] = replace
        for k in ("except_line", "note"):
            if k in e:
                out[k] = e[k]
        out["_avoid"] = pairs
        out["_scope"] = scope
        out["_cases"] = e.get("cases")
        return out
    if not isinstance(e.get("word"), str) or not e.get("replace"):
        raise ValueError("every entry needs `word` and `replace` (schema 1) or `concept`, `say` and `avoid[]` (schema 2)")
    out = dict(e)
    out["_avoid"] = [(e.get("pattern") or re.escape(e["word"]), e.get("flags") or "")]
    out["_scope"] = None
    out["_cases"] = None
    return out


def wordlist_entries(lang, root=None, warnings=None, surface=None, lenient_canon=False):
    """Canon list for `lang` merged with the project's local one (by `word`,
    which is `concept` in schema 2). Each returned entry carries its compiled
    `_res` and `_except` regexes. With a `surface`, an entry whose `scope` does
    not list it is left out (no `scope` = every surface).
    With a `warnings` list, a broken PROJECT file or entry is reported there and
    skipped (canon still applies); without one it raises WordlistError.
    `lenient_canon` (with a `warnings` list) treats a broken CANON file or entry
    the same way — the write-time hook and doctor (T-1304: one bad canon entry
    must not silence every check); `check` / `export` keep raising.
    A `lang` that is not BCP-47-shaped always raises (T-1080: no path use)."""
    if not wordlist_lang_ok(lang):
        raise WordlistError(f"prdt wordlist: {one_line(repr(lang))} is not a BCP-47 language tag (e.g. ko, en, zh-Hant)")
    if surface is not None and surface not in WORDLIST_SCOPE_NAMES:
        raise WordlistError(f"prdt wordlist: {one_line(repr(surface))} is not a surface ({' · '.join(WORDLIST_SCOPE_NAMES)})")
    merged, order = {}, []
    sources = []
    canon = wordlist_canon_dir()
    if canon and (canon / f"{lang}.json").is_file():
        sources.append(canon / f"{lang}.json")
    proj = _wordlist_project_file(root, lang)
    if proj and proj.is_file():
        sources.append(proj)
    def lenient(src):
        return warnings is not None and (str(src) == str(proj) or lenient_canon)
    for src in sources:
        try:
            raw = _wordlist_read(src)
        except WordlistError as ex:
            if not lenient(src):
                raise
            warnings.append(f"{ex} (project list skipped, canon list still applied)" if src == proj
                            else f"{ex} (canon list skipped)")
            continue
        for e in raw:
            try:
                n = _wordlist_normalize(e)
            except ValueError as ex:
                msg = f"prdt wordlist: {src}: {ex} ({e!r})"
                if not lenient(src):
                    raise WordlistError(msg)
                warnings.append(msg + " (entry skipped)")
                continue
            w = n["word"]
            if w not in merged:
                order.append(w)
            merged[w] = dict(n, _src=str(src))
    out = []
    for w in order:
        e = merged[w]
        if isinstance(e["replace"], str):
            e["replace"] = [e["replace"]]
        try:
            e["_res"] = [re.compile(pt, re.I if "i" in fl else 0) for pt, fl in e["_avoid"]]
            e["_except"] = [re.compile(x) for x in (e.get("except_line") or [])]
        except re.error as ex:
            msg = f"prdt wordlist: {e['_src']}: entry {w!r}: bad pattern: {ex}"
            if not lenient(e["_src"]):
                raise WordlistError(msg)
            warnings.append(msg + " (entry skipped)")
            continue
        if surface is not None and e["_scope"] is not None and surface not in e["_scope"]:
            continue
        out.append(e)
    return out


def wordlist_run_cases(entry):
    """Run one schema-2 entry's `cases` against that entry alone; [] = all pass,
    else one line per failed case. `hit` cases must give `n` (default 1) hits,
    `miss` cases none; a case without `kind` runs as md and as html."""
    failures = []
    cases = entry.get("_cases") or {}
    for group in ("hit", "miss"):
        for c in cases.get(group) or []:
            kinds = [c["kind"]] if c.get("kind") in ("md", "html") else ["md", "html"]
            want = int(c.get("n", 1)) if group == "hit" else 0
            for kind in kinds:
                got = len(wordlist_scan(c["text"], [entry], kind))
                if got != want:
                    failures.append(f"{entry['word']}: {group} case {c['text']!r} ({kind}): expected {want} hit(s), got {got}")
    return failures


def wordlist_langs(root=None):
    names = set()
    canon = wordlist_canon_dir()
    for d in (canon, Path(root) / ".prdt" / "wordlist" if root else None):
        if d and d.is_dir():
            names |= {p.stem for p in d.glob("*.json")}
    return sorted(names)


def wordlist_detect_lang(text, root=None):
    """Project setting `.prdt/config.json` → `wordlist.lang` first; else the
    text's own script: Hangul → ko, kana → ja, otherwise en. A setting that
    is not BCP-47-shaped is ignored (T-1080: it arrives with a clone)."""
    if root:
        try:
            cfg = json.loads((Path(root) / ".prdt" / "config.json").read_text(encoding="utf-8"))
            lang = (cfg.get("wordlist") or {}).get("lang")
            if wordlist_lang_ok(lang):
                return lang
        except (OSError, ValueError, AttributeError):
            pass
    if re.search(r"[가-힣]", text):
        return "ko"
    if re.search(r"[぀-ヿ]", text):
        return "ja"
    return "en"


def _wordlist_mask(text, keep):
    """`text` with every char outside the `keep` [start, end) ranges blanked
    (newlines kept), so line/column positions survive the masking."""
    out, pos = [], 0
    for s, e in sorted(keep):
        if s < pos:
            s = pos
        if e <= s:
            continue
        out.append(re.sub(r"[^\n]", " ", text[pos:s]))
        out.append(text[s:e])
        pos = e
    out.append(re.sub(r"[^\n]", " ", text[pos:]))
    return "".join(out)


def _wordlist_md_visible(text):
    """Markdown: blank frontmatter, fenced code, inline code spans, HTML
    comments and verbatim `*"…"*` quotes (a quoted user line is evidence,
    not copy)."""
    spans = []
    m = re.match(r"---\n.*?\n---[ \t]*(?:\n|$)", text, re.S)
    if m:
        spans.append((m.start(), m.end()))
    for rx in (r"^(```|~~~).*?^\1[ \t]*$", r"<!--.*?-->", r"`[^`\n]+`", r"\*\"[^\"\n]*\"\*",
               r"<code\b[^>]*>.*?</code>", r"<pre\b[^>]*>.*?</pre>", _WORDLIST_URL_RE):
        for m in re.finditer(rx, text, re.S | re.M):
            spans.append((m.start(), m.end()))
    # indented code block: a run of 4-space / tab lines opened after a blank line
    for m in re.finditer(r"(?:^|\n)[ \t]*\n((?:(?: {4}|\t)[^\n]*(?:\n|$))+)", text):
        spans.append((m.start(1), m.end(1)))
    spans.sort()
    keep, pos = [], 0
    for s, e in spans:
        if s > pos:
            keep.append((pos, s))
        pos = max(pos, e)
    keep.append((pos, len(text)))
    return _wordlist_mask(text, keep)


def _wordlist_html_visible(text):
    """HTML: rendered text plus user-visible attributes (title · alt ·
    placeholder · aria-label) and data label tables (`<script
    type="application/json">` / `<script id="labels">` — the screen-set
    skeleton renders copy from it). Comments, style, code, pre, del/s (old copy
    shown for comparison) and other scripts are skipped."""
    from html.parser import HTMLParser

    starts = [0]
    for m in re.finditer(r"\n", text):
        starts.append(m.end())

    def absolute(line, col):
        return starts[line - 1] + col

    keep = []

    class P(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=False)
            self.depth = {}

        def skipping(self):
            return any(v > 0 for v in self.depth.values())

        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            raw = self.get_starttag_text() or ""
            at = absolute(*self.getpos())
            if not self.skipping():
                for m in _WORDLIST_HTML_ATTRS_RE.finditer(raw):
                    g = 1 if m.group(1) is not None else 2
                    keep.append((at + m.start(g), at + m.end(g)))
            if tag == "script" and ("json" in (a.get("type") or "") or a.get("id") == "labels"):
                return  # a label table: its strings are rendered copy
            if tag in _WORDLIST_HTML_SKIP:
                self.depth[tag] = self.depth.get(tag, 0) + 1

        def handle_endtag(self, tag):
            if self.depth.get(tag):
                self.depth[tag] -= 1

        def handle_data(self, data):
            if not self.skipping():
                at = absolute(*self.getpos())
                pos = 0
                for m in re.finditer(_WORDLIST_URL_RE, data):
                    keep.append((at + pos, at + m.start()))
                    pos = m.end()
                keep.append((at + pos, at + len(data)))

        def _ref(self, width):
            if not self.skipping():
                at = absolute(*self.getpos())
                keep.append((at, at + width))

        def handle_entityref(self, name):
            self._ref(len(name) + 2)

        def handle_charref(self, name):
            self._ref(len(name) + 3)

    p = P()
    try:
        p.feed(text)
        p.close()
    except Exception:  # a parser failure degrades to checking the raw text
        return text
    return _wordlist_mask(text, keep)


class _WordlistTimeout(Exception):
    pass


def _wordlist_alarm(*_):
    raise _WordlistTimeout()


def wordlist_scan(text, entries, kind="md", warnings=None):
    """[{line, col, match, word, replace}] for every entry hit in the checked
    part of `text` (kind = md | html). One span is reported once: overlapping
    hits keep the longer match. Each entry gets `_WORDLIST_TIMEOUT_S` per file
    (SIGALRM, main thread only); past it the entry is skipped with a warning."""
    import signal
    visible = _wordlist_html_visible(text) if kind == "html" else _wordlist_md_visible(text)
    raw_lines = text.split("\n")
    vis_lines = visible.split("\n")
    can_alarm = hasattr(signal, "setitimer") and __import__("threading").current_thread() is __import__("threading").main_thread()
    found = []
    for e in entries:
        part = []
        old = signal.signal(signal.SIGALRM, _wordlist_alarm) if can_alarm else None
        try:
            if can_alarm:
                signal.setitimer(signal.ITIMER_REAL, _WORDLIST_TIMEOUT_S)
            for i, line in enumerate(vis_lines):
                if not line.strip():
                    continue
                raw = raw_lines[i] if i < len(raw_lines) else line
                if any(x.search(raw) for x in e["_except"]):
                    continue
                for rx in e["_res"]:
                    for m in rx.finditer(line):
                        if m.group(0).strip():
                            part.append((i + 1, m.start(), m.end(), m.group(0), e))
        except _WordlistTimeout:
            part = []
            if warnings is not None:
                warnings.append(f"prdt wordlist: entry {e['word']!r} ({e.get('_src', '?')}) exceeded "
                                f"{_WORDLIST_TIMEOUT_S}s on this file and was skipped (catastrophic pattern?)")
        finally:
            if can_alarm:
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGALRM, old)
        found.extend(part)
    taken, hits = {}, []
    for ln, s, en, txt, e in sorted(found, key=lambda h: -(h[2] - h[1])):
        spans = taken.setdefault(ln, [])
        if any(s < b and a < en for a, b in spans):
            continue
        spans.append((s, en))
        hits.append({"line": ln, "col": s + 1, "match": txt, "word": e["word"], "replace": list(e["replace"])})
    hits.sort(key=lambda h: (h["line"], h["col"]))
    return hits


def _wordlist_kind(name):
    return "html" if str(name).lower().endswith((".html", ".htm")) else "md"


def _wordlist_project_root(start):
    """Nearest ancestor holding `.prdt/` (the meta root in a split project)."""
    p = Path(start).resolve()
    for d in (p, *p.parents):
        if _is_track_worktree(d):
            return None   # T-1112: track worktree boundary
        if (d / ".prdt").is_dir():
            return d
    return None


def _wordlist_label(h):
    m, w = one_line(h["match"]), one_line(h["word"])
    return m if m == w else f"{m} ({w})"


def _wordlist_repl(replace):
    """T-1080 — word, match and replace strings come from a project word list
    that arrives with a clone; every one is folded to a single line before it
    reaches hook context or CLI output, so a line break can never open a
    forged `[prdt …]` header line."""
    return " · ".join(one_line(r) for r in replace)


def wordlist_check_text(text, name, lang_arg, root, warnings=None, surface=None, lenient_canon=False):
    lang = lang_arg or wordlist_detect_lang(text, root)
    entries = wordlist_entries(lang, root, warnings, surface, lenient_canon)
    return lang, wordlist_scan(text, entries, _wordlist_kind(name), warnings)


def wordlist_project_warnings(root):
    """Doctor: every `.prdt/wordlist/<lang>.json` that is unreadable, malformed
    or carries a bad entry — the write-time hook skips it, so say so here."""
    d = Path(root) / ".prdt" / "wordlist"
    if not d.is_dir():
        return Skipped("no project word list (.prdt/wordlist/)")
    warns = []
    for f in sorted(d.glob("*.json")):
        w = []
        try:
            wordlist_entries(f.stem, root, w)
        except WordlistError as ex:
            w.append(str(ex))
        warns.extend(f"wordlist: {x}" for x in w)
    return warns


def wordlist_canon_warnings():
    """Doctor (T-1304): every canon `discipline/wordlist/<lang>.json` that is
    unreadable, malformed or carries a bad entry — the hook skips it with a
    warning, `check` fails on it."""
    d = wordlist_canon_dir()
    if not d:
        return Skipped("no canon word list (discipline/wordlist/)")
    warns = []
    for f in sorted(d.glob("*.json")):
        w = []
        try:
            wordlist_entries(f.stem, None, w, lenient_canon=True)
        except WordlistError as ex:
            w.append(str(ex))
        warns.extend(f"wordlist: {x}" for x in w)
    return warns


def _wordlist_hook(root_hint):
    """PostToolUse payload on stdin → additionalContext naming each hit and, on
    a session's first docs write, the `docs-write` moment frame (T-1557); plus a
    one-time block naming a rule draft's empty slots (T-1493); or nothing. Fails
    open (silent) on anything unexpected."""
    try:
        ev = json.loads(sys.stdin.read() or "{}")
    except Exception:
        return
    text = _wordlist_hook_text(ev, root_hint)
    try:
        frame = _docs_write_moment(ev, root_hint)
    except Exception:
        frame = None   # any moment failure leaves today's output
    if frame:
        text = frame if text is None else text + "\n\n" + frame
    try:
        block = rule_draft_block(ev, root_hint)   # T-1493
    except Exception:
        block = None   # fail open: today's output
    out = {"decision": "block", "reason": block} if block else {}
    if text is not None:
        out["hookSpecificOutput"] = {"hookEventName": "PostToolUse", "additionalContext": text}
    if out:
        print(json.dumps(out, ensure_ascii=False))


_DOCS_WRITE_MOMENT = "docs-write"


def _docs_write_moment(ev, root_hint):
    """T-1557 (T-1207 M7): the `docs-write` moment file's frame, once per session
    on the first Write/Edit under docs/** (tickets excluded — the ticket moment),
    claimed with `moment_mark(claim=True)` (O_EXCL: parallel first writes render it
    once). The file is read by the session-start `--plan` registry only. None when no moment file is installed, the
    payload is not a first docs write, the writer's persona is not the moment's
    (the moment's `hot_for` sections already ride the other personas' session
    start), or the mark could not be written."""
    if ev.get("tool_name") not in ("Write", "Edit", "MultiEdit"):
        return None
    droot = discipline_root()
    mfile = droot / "moments" / f"{_DOCS_WRITE_MOMENT}.md" if droot else None
    if not mfile or not mfile.is_file():
        return None
    sid = str(ev.get("session_id") or "")
    if not MOMENT_SID_RE.match(sid):
        return None
    fp = (ev.get("tool_input") or {}).get("file_path") or ""
    if not fp:
        return None
    f = Path(fp)
    if not f.is_absolute():
        f = Path(ev.get("cwd") or root_hint) / f
    root = _wordlist_project_root(f.parent)
    if not root:
        return None
    parts = f.resolve().relative_to(root).as_posix().split("/")
    if parts[0] != "docs" or "tickets" in parts[:-1]:
        return None
    agent = str(ev.get("agent_type") or "")
    who = agent[len("prdt-"):] if agent.startswith("prdt-") else ""
    if who not in DISCIPLINE_PERSONAS:
        return None
    mark = prdt_home() / "run" / "moments" / sid / _DOCS_WRITE_MOMENT
    try:
        os.lstat(mark)
        return None   # first arrival already rendered this session
    except FileNotFoundError:
        pass
    # The ONE reader of the moment file is the session-start hook's `--plan` registry
    # entry (moment · persona · hot · errors · sections); nothing here parses the file.
    plan = discipline_delivery_plan(droot, who)
    ent = next((m for m in (plan or {}).get("moments") or [] if m.get("moment") == _DOCS_WRITE_MOMENT), None)
    if not ent or ent.get("errors") or ent.get("persona") != who or not isinstance(ent.get("sections"), list):
        return None
    hot = {str(h).lower() for h in ent.get("hot") or []}   # sections already hot for this persona
    body = "\n\n".join("\n".join(sec).rstrip() for sec in ent["sections"]
                        if sec and sec[0][3:].strip().lower() not in hot)
    if not body.strip():
        return None
    try:
        if not moment_mark(_DOCS_WRITE_MOMENT, sid, claim=True):
            return None   # a parallel first write claimed the arrival (O_EXCL): it renders, this one stays silent
    except MomentMarkError:
        return None   # unmarked would refire on every write: fall back to today's output
    return f"[prdt moment {_DOCS_WRITE_MOMENT}]\n{body}"


def _wordlist_hook_text(ev, root_hint):
    """The word-list half of the hook: additionalContext text naming each hit,
    or None. Fails open on anything unexpected."""
    try:
        if ev.get("tool_name") not in ("Write", "Edit", "MultiEdit"):
            return None
        fp = (ev.get("tool_input") or {}).get("file_path") or ""
        if not fp:
            return None
        f = Path(fp)
        if not f.is_absolute():
            f = Path(ev.get("cwd") or root_hint) / f
        root = _wordlist_project_root(f.parent)
        if not root or not f.is_file():
            return None
        rel = f.resolve().relative_to(root).as_posix()
        as_is = docs_as_is_rel(root, rel)   # T-1104: To-Be docs/<p>/X · docs/_shared/X match the As-Is surfaces
        surface = wordlist_surface_of(as_is)
        if not surface:
            return None
        warns = []
        lang, hits = wordlist_check_text(f.read_text(encoding="utf-8"), rel, None, root, warns, surface, lenient_canon=True)
    except Exception:
        return None
    if not hits and not warns:
        return None
    rel = one_line(rel)
    lines = [f"[prdt wordlist] {rel}: {len(hits)} hit(s) from the {lang} word list (contracts §Language). "
             f"Edit {rel} this turn: replace each word below with one of the replacements after its →."]
    lines += [f"- warning: {one_line(w)}" for w in warns]
    for h in hits[:_WORDLIST_HOOK_MAX_LINES]:
        lines.append(f"- line {h['line']} \"{_wordlist_label(h)}\" → {_wordlist_repl(h['replace'])}")
    if len(hits) > _WORDLIST_HOOK_MAX_LINES:
        lines.append(f"- {len(hits) - _WORDLIST_HOOK_MAX_LINES} more: prdt wordlist check {rel}")
    return "\n".join(lines)


# ── T-1493: rule-draft slots ──────────────────────────────────────────────────
# Design: docs/productune/artifacts/v1.17/rule-draft-catch-design.md §2–§3 (the
# B · D slot rows); the user picked "a folder hook that checks for empty slots"
# (T-1493 8차 B). Two moments, one carrier — prdt-wordlist-check.sh → `prdt
# wordlist hook` (PostToolUse Write|Edit|MultiEdit) — and one slot home: the TICKET.
#   A  a Write/Edit of a rule file — packages/core/discipline/** ·
#      packages/core/scripts/hooks/** · packages/core/doctrine.md, or the
#      installed mirror's discipline/** · hooks/** — whose ticket resolves (the
#      path's tracks/T-NNN/, else the worker's OWN `[ctx]`: ticket → worktree →
#      dispatch_id token → slug; `"ticket":"none"` and the main session with no
#      track path stay silent): the ticket carries all four slots, with content
#      (목적 연결 shares words with `### 목적`; ≥2 mechanisms, ≥1 not wording;
#      the five placement fields; cases with before and after).
#   D  a Write/Edit touching an options table under `## options` of a rule
#      ticket (the dispatch gate's M5 B test: `feature: discipline`, or the body
#      names discipline/ · overrides/ · agents/*.md · scripts/hooks/*.sh): that
#      table carries the four slots as columns (or rows), each option's cell filled.
# Slot home = the ticket, not a return field: moment A fires while the draft is
# written, before any return exists, and the PO's moment-D columns are what A
# reads. A worker fills a slot as a `- <slot>: …` line in a key it writes.
# Missing → PostToolUse {decision: block, reason} naming only the missing slots,
# once per (session, agent, ticket, moment[, option set]); a mark that cannot be
# written → no block (never a block loop). All present → nothing (0 B). Any
# error → nothing (fail open).
RULE_DRAFT_SLOTS = ("목적 연결", "장치 후보", "자리", "사례 결과")
_RD_ALIAS = {
    "목적 연결": r"목적\s*연결|purpose[ _-]?link",
    "장치 후보": r"장치(?:\s*후보)?|mechanisms?",
    "자리": r"자리(?:\s*표)?|placement",
    "사례 결과": r"(?:사례|재생)(?:\s*결과)?|replay|cases?",
}
_RD_LABEL_RE = {k: re.compile(rf"^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(?:{v})(?:\*\*)?[ \t]*[:：][ \t]*(?P<v>.*)$", re.I)
                for k, v in _RD_ALIAS.items()}
_RD_CELL_RE = {k: re.compile(rf"^(?:\*\*)?(?:{v})(?:\*\*)?(?:\s*\(.*\))?$", re.I) for k, v in _RD_ALIAS.items()}
_RD_H3_RE = {k: re.compile(rf"^###[ \t]+(?:{v})(?:[ \t(:,.].*)?$", re.I) for k, v in _RD_ALIAS.items()}
_RD_PURPOSE_H3_RE = re.compile(r"^###[ \t]+(?:목적|why)(?!\s*연결)(?:[ \t(:,.].*)?$", re.I)
_RD_PLACE_FIELDS = (
    ("행동 순간", re.compile(r"행동\s*(?:순간|시점)|behaviou?r[ _-]?moment", re.I)),
    ("도착 순간", re.compile(r"도착|arrival|arrives?", re.I)),
    ("받는 쪽", re.compile(r"받는\s*(?:쪽|사람|이)|receiver|수신", re.I)),
    ("횟수", re.compile(r"횟수|빈도|frequency|fires?\b|매\s*(?:턴|세션|발주|쓰기|편집|호출)|per\s+(?:turn|session|dispatch|write|edit|call)", re.I)),
    ("화면 노출", re.compile(r"화면|노출|visible", re.I)),
)
_RD_NONTEXT_RE = re.compile(r"hook|훅|gate|게이트|도구|tool|script|스크립트|\bcli\b|\bprdt\b|검사|check|enum|고르|"
                            r"PreToolUse|PostToolUse|\bStop\b|SessionStart|SubagentStart|UserPromptSubmit|test|시험|lint|"
                            r"코드|code|판정기|validator", re.I)
_RD_NA_RE = re.compile(r"^\s*(?:n/?a|effect not shown)\s*[:：]\s*\S", re.I)
_RD_BEFORE = {"전", "before", "as-is", "지금", "현재", "old", "기존"}
_RD_AFTER = {"후", "after", "to-be", "기대", "뒤", "new", "바뀐뒤"}
_RD_RULE_BODY_RE = re.compile(r"(?:^|[^A-Za-z0-9_.-])(?:discipline/|overrides/|agents/[A-Za-z0-9_.*-]+\.md|scripts/hooks/[A-Za-z0-9_.*-]+\.sh)")
_RD_RULE_PATH_RE = re.compile(r"(?:^|/)packages/core/(?:discipline/.+|scripts/hooks/.+|doctrine\.md)$")
_RD_TRACK_RE = re.compile(r"/tracks/(T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5})/")
_RD_EMPTY_CELLS = {"", "-", "—", "–", "?", "tbd", "todo"}
# Wording: Designer `inject-edit` (T-1493). ≤ 600 B with all four slot names and the
# ticket path substituted. Each slot's fill rule is the content check above, in words:
# 목적 연결 ↔ `### 목적` words · 장치 후보 ↔ ≥2, ≥1 _RD_NONTEXT_RE · 자리 ↔ _RD_PLACE_FIELDS ·
# 사례 결과 ↔ _RD_BEFORE/_RD_AFTER tokens · `n/a:` ↔ _RD_NA_RE (장치 후보 · 사례 결과 only).
RULE_DRAFT_TEXT_A = ("[prdt rule-draft] {tid} misses slot(s): {missing}. "
                     "Add each to {rel} `## outcome` as `- <slot>: …` or `### <slot>`, then continue. "
                     "목적 연결 = `### 목적` words quoted + this edit's effect; "
                     "장치 후보 = ≥2 mechanisms joined by ` · `, ≥1 hook/gate/check/test; "
                     "자리 = 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출, each valued; "
                     "사례 결과 = `<case> · before <result> · after <result>`. "
                     "Rename/trim/refactor: 장치 후보 · 사례 결과 = `n/a: <reason>`.")
RULE_DRAFT_TEXT_D = ("[prdt rule-draft] {tid} `## options` table ({opts}) misses: {missing}. "
                     "Fill each as a column named for the slot, a filled cell per option, then continue. "
                     "목적 연결 = `### 목적` words quoted + the option's effect; "
                     "장치 후보 = the option's mechanism, ≥1 hook/gate/check/test; "
                     "자리 = 행동 순간 · 도착 순간 · 받는 쪽 · 횟수 · 화면 노출, each valued; "
                     "사례 결과 = `<case> · before <result> · after <result>`, or `n/a: <reason>`.")


def _rd_cells(line):
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def _rd_tables(lines):
    """[(start_idx, [row lines])] of the pipe tables in `lines` (separator row dropped)."""
    out, cur, start = [], [], None
    for i, ln in enumerate(lines + [""]):
        if ln.lstrip().startswith("|"):
            if start is None:
                start = i
            if not re.match(r"^\s*\|?[\s:|-]+\|?\s*$", ln) or "-" not in ln:
                cur.append(ln)
        else:
            if cur:
                out.append((start, cur))
            cur, start = [], None
    return out


def _rd_is_options_table(rows):
    head = [c.lower() for c in _rd_cells(rows[0])] if rows else []
    return bool(head) and (any(c in ("recommend", "권장", "pros") for c in head)
                           or head[0] in ("선택지", "option", "options", "안", "대안"))


def _rd_ticket_parts(text):
    """(frontmatter dict, body lines without fences and `## log`)."""
    fm, _ = parse_frontmatter_text(text)
    _hdr, body = split_ticket_header_body(text)
    lines, fence, keep = [], False, True
    for ln in body.split("\n"):
        if re.match(r"^\s*(```|~~~)", ln):
            fence = not fence
            lines.append("")
            continue
        if fence:
            lines.append("")
            continue
        m = H2_RE.match(ln)
        if m:
            key, _e = resolve_frame_heading(m.group(1))
            keep = key != "log"
        lines.append(ln if keep else "")
    return fm, lines


def rule_ticket(text):
    """True for a rule-text ticket — the dispatch gate's M5 B test."""
    fm, _ = parse_frontmatter_text(text)
    feat = fm.get("feature")
    feats = feat if isinstance(feat, list) else [feat]
    if any(isinstance(f, str) and re.search(r"(?:^|[\s,\[\"'])discipline(?:[\s,\]\"']|$)", f) for f in feats):
        return True
    _hdr, body = split_ticket_header_body(text)
    return any(_RD_RULE_BODY_RE.search(ln) for ln in body.split("\n"))


def _rd_slot_values(lines):
    """{slot: [(kind, text)]} across labeled lines, `### <slot>` sections and table
    columns/rows; kind is "cell" (one table cell = one option) or "text"."""
    vals = {s: [] for s in RULE_DRAFT_SLOTS}
    cur = None
    for ln in lines:
        if re.match(r"^#{1,3}[ \t]", ln):
            cur = next((s for s, rx in _RD_H3_RE.items() if rx.match(ln)), None)
            continue
        if cur and ln.strip():
            vals[cur].append(("text", ln))
            continue
        for s, rx in _RD_LABEL_RE.items():
            m = rx.match(ln)
            if m and m.group("v").strip():
                vals[s].append(("text", m.group("v")))
                break
    for _start, rows in _rd_tables(lines):
        head = _rd_cells(rows[0])
        for s, rx in _RD_CELL_RE.items():
            for j, h in enumerate(head):
                if j and rx.match(h):
                    for r in rows[1:]:
                        c = _rd_cells(r)
                        if j < len(c) and c[j].strip().lower() not in _RD_EMPTY_CELLS:
                            vals[s].append(("cell", c[j]))
                    if s == "사례 결과":
                        vals[s].append(("text", " | ".join(rows)))
                    break
            for r in rows:
                c = _rd_cells(r)
                if c and rx.match(c[0]) and any(x.strip().lower() not in _RD_EMPTY_CELLS for x in c[1:]):
                    vals[s].append(("text", " | ".join(c[1:])))
    return vals


def _rd_norm(s):
    return re.sub(r"[\W_]+", "", s.lower())


def _rd_tokens(s):
    return {t for t in re.split(r"[\s|·,:：()\[\]/*`\"'「」“”→=<>.;]+", s.lower()) if t}


def rule_draft_missing_a(text):
    """Moment A: the missing slot labels (with the missing part in parentheses), [] when complete."""
    _fm, lines = _rd_ticket_parts(text)
    vals = _rd_slot_values(lines)
    missing = []
    # 목적 연결 — shares a 3-character run with the ticket's `### 목적` text (when it has one)
    purpose, inp = [], False
    for ln in lines:
        if ln.startswith("#"):
            inp = bool(_RD_PURPOSE_H3_RE.match(ln))
            continue
        if inp:
            purpose.append(ln)
    pn = _rd_norm("\n".join(purpose))
    link = [t for _k, t in vals["목적 연결"]]
    if not link:
        missing.append("목적 연결")
    elif pn and not any(_rd_norm(t)[i:i + 3] in pn for t in link for i in range(max(0, len(_rd_norm(t)) - 2))):
        missing.append("목적 연결 (no words from `### 목적`)")
    # 장치 후보 — ≥2 candidates, ≥1 not a wording line; or n/a with a reason
    mech = vals["장치 후보"]
    if not any(_RD_NA_RE.match(t) for _k, t in mech):
        cands = []
        for k, t in mech:
            cands += [t] if k == "cell" else [p for p in re.split(r"\s+·\s+|[,;|]|\s+/\s+|\s+vs\.?\s+", t) if p.strip()]
        if len(cands) < 2:
            missing.append("장치 후보 (≥2)" if cands else "장치 후보")
        elif not any(_RD_NONTEXT_RE.search(c) for c in cands):
            missing.append("장치 후보 (one not wording)")
    # 자리 — the five placement fields
    place = "\n".join(t for _k, t in vals["자리"])
    if not place.strip():
        missing.append("자리")
    else:
        gone = [n for n, rx in _RD_PLACE_FIELDS if not rx.search(place)]
        if gone:
            missing.append(f"자리 ({', '.join(gone)})")
    # 사례 결과 — cases with before and after (a DoD `- replay:` line counts); or n/a
    cases = [t for _k, t in vals["사례 결과"]]
    if not any(_RD_NA_RE.match(t) for t in cases):
        toks = _rd_tokens("\n".join(cases))
        joined = "\n".join(cases).lower()
        if not cases:
            missing.append("사례 결과")
        elif not ((toks & _RD_BEFORE or "바뀐 뒤" in joined) and (toks & _RD_AFTER or "바뀐 뒤" in joined)):
            missing.append("사례 결과 (before · after)")
    return missing


def rule_draft_missing_d(text, touched=None):
    """Moment D: [(option names, [missing])] per options table under `## options`
    that `touched` (stripped table lines the write added; None = the last table) hits:
    a slot with no column (or row), or a column with an empty cell; with all four
    filled, moment A's content rules over that table alone."""
    _fm, lines = _rd_ticket_parts(text)
    sec, inopt = [], False
    for ln in lines:
        m = H2_RE.match(ln)
        if m:
            inopt = resolve_frame_heading(m.group(1))[0] == "options"
            sec.append("")
            continue
        sec.append(ln if inopt else "")
    tables = [rows for _s, rows in _rd_tables(sec) if _rd_is_options_table(rows)]
    purpose, inp = [], False
    for ln in lines:
        if ln.startswith("#"):
            inp = bool(_RD_PURPOSE_H3_RE.match(ln))
        elif inp:
            purpose.append(ln)
    if touched is None:
        tables = tables[-1:]
    else:
        tables = [rows for rows in tables if any(r.strip() in touched for r in rows)]
    out = []
    for rows in tables:
        head = _rd_cells(rows[0])
        names = [(_rd_cells(r) or [""])[0] for r in rows[1:]]
        miss = []
        for s, rx in _RD_CELL_RE.items():
            col = next((j for j, h in enumerate(head) if j and rx.match(h)), None)
            if col is not None:
                empty = [names[i] or f"row {i + 1}" for i, r in enumerate(rows[1:])
                         if col >= len(_rd_cells(r)) or _rd_cells(r)[col].strip().lower() in _RD_EMPTY_CELLS]
                if empty:
                    miss.append(f"{s} (empty: {', '.join(empty)})")
            elif not any(_rd_cells(r) and rx.match(_rd_cells(r)[0]) for r in rows[1:]):
                miss.append(s)
        if not miss:   # every column filled: the same content rules as moment A, over this table alone
            pseudo = "## problem\n### 목적\n" + "\n".join(purpose) + "\n## options\n" + "\n".join(rows)
            miss = rule_draft_missing_a(pseudo)
        if miss:
            out.append((names, miss))
    return out


def _rd_find_root(start):
    """Outermost ancestor holding `.prdt/po-state.json` (the worktree guard's rule), else the
    nearest holding `.prdt/`."""
    root = near = None
    try:
        p = Path(start).resolve()
    except Exception:
        return None
    for d in (p, *p.parents):
        if (d / ".prdt" / "po-state.json").is_file():
            root = d
        elif near is None and (d / ".prdt").is_dir():
            near = d
    return root or near


def _rd_ticket_file(root, tid):
    """(ticket file, None) | (None, None) when not found | (None, refusal) when `tid` sits under two
    products (T-1610: `ticket_product`'s refusal naming every file — never the first product's copy)."""
    _tp, err = ticket_product(root, tid)
    if err:
        return None, err
    for _prod, tdir in product_docs_dirs(root, "tickets"):
        if tdir.is_dir():
            for p in tdir.rglob(f"{tid}.md"):
                if p.is_file() and not p.is_symlink():
                    return p, None
    return None, None


def _rd_worker_ctx(ev):
    aid, tp, sid = ev.get("agent_id"), ev.get("transcript_path"), ev.get("session_id")
    if not isinstance(aid, str) or not aid or not isinstance(tp, str) or not tp:
        return None
    if os.path.basename(tp) == f"agent-{aid}.jsonl":
        cand = tp
    elif isinstance(sid, str) and MOMENT_SID_RE.match(sid):
        cand = os.path.join(os.path.dirname(tp), sid, "subagents", f"agent-{aid}.jsonl")
    else:
        return None
    try:
        with open(cand, encoding="utf-8") as f:
            rec = json.loads(f.readline())
    except Exception:
        return None
    content = (rec.get("message") or {}).get("content") if isinstance(rec, dict) and isinstance(rec.get("message"), dict) else None
    if isinstance(content, list):
        texts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        content = texts[0] if texts else None
    return _ctx_from_prompt(content)


def _rd_ticket_id(ev, fpath, root):
    """The rule edit's ticket id, or None (silent)."""
    m = _RD_TRACK_RE.search(fpath)
    if m:
        return m.group(1)
    ctx = _rd_worker_ctx(ev)
    if not ctx:
        return None
    t = ctx.get("ticket")
    if isinstance(t, str) and t.strip():
        return t.strip() if SCHEDULE_ID_RE.match(t.strip()) else None   # "none" → silent
    wt = ctx.get("worktree")
    if isinstance(wt, str) and SCHEDULE_ID_RE.match(os.path.basename(wt.rstrip("/"))):
        return os.path.basename(wt.rstrip("/"))
    did = ctx.get("dispatch_id")
    if isinstance(did, str):
        mm = SCHEDULE_TICKET_TOKEN_RE.search(did)
        if mm:
            return f"T-{mm.group(1)}-{mm.group(2)}" if mm.group(1) else f"T-{mm.group(2)}"
    slug = ctx.get("slug")
    if isinstance(slug, str) and slug.strip() and root:
        hits = []
        for _prod, tdir in product_docs_dirs(root, "tickets"):
            if tdir.is_dir():
                for p in tdir.rglob("T-*.md"):
                    try:
                        with open(p, encoding="utf-8") as f:
                            head = f.read(2048)
                    except OSError:
                        continue
                    if re.search(rf"^slug:\s*{re.escape(slug.strip())}\s*$", head, re.M):
                        hits.append(p.stem)
        if len(hits) == 1:
            return hits[0]
    return None


def _rd_claim(ev, key):
    """True when THIS call created the once-mark for `key` (O_EXCL); False when it exists or
    cannot be written (then no block — never a loop)."""
    sid = str(ev.get("session_id") or "")
    if not MOMENT_SID_RE.match(sid):
        return False
    home = prdt_home()
    if not home.is_dir():
        return False
    name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]
    # T-1493: the once-mark goes through state_append (link-refusing, O_APPEND). Each caller appends its own
    # nonce line; the file's first line names the one winner, so of N parallel callers exactly one is True.
    nonce = os.urandom(12).hex()
    try:
        state_append(home, home / "run" / "rule-draft" / sid / name, nonce + "\n", mode=0o600)
        fd, _bad = state_open_dir(home, ("run", "rule-draft", sid), create=False)
        if fd is None:
            return False
        try:
            rfd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
        finally:
            os.close(fd)
        with os.fdopen(rfd, "r", encoding="utf-8") as f:
            return f.readline().strip() == nonce
    except (OSError, StateLinkError):
        return False


def _rd_touched(ti, tool):
    if tool == "Write":
        return None
    news = [ti.get("new_string")] if tool == "Edit" else [e.get("new_string") for e in (ti.get("edits") or []) if isinstance(e, dict)]
    return {ln.strip() for n in news if isinstance(n, str) for ln in n.split("\n") if ln.strip().startswith("|")}


def rule_draft_block(ev, root_hint):
    """The PostToolUse block reason for a rule-draft write with empty slots, or None."""
    tool = ev.get("tool_name")
    if tool not in ("Write", "Edit", "MultiEdit"):
        return None
    ti = ev.get("tool_input") or {}
    fp = ti.get("file_path") or ""
    if not isinstance(fp, str) or not fp:
        return None
    f = Path(fp) if Path(fp).is_absolute() else Path(ev.get("cwd") or root_hint) / fp
    fpath = f.resolve().as_posix()
    who = f"{ev.get('session_id')}|{ev.get('agent_id') or ''}"
    home = prdt_home().resolve().as_posix()
    mirror = fpath.startswith((home + "/discipline/", home + "/hooks/"))
    if mirror or _RD_RULE_PATH_RE.search(fpath):
        root = (None if mirror else _rd_find_root(f.parent)) or _rd_find_root(ev.get("cwd") or root_hint)
        tid = _rd_ticket_id(ev, fpath, root)
        tfile, tferr = _rd_ticket_file(root, tid) if (tid and root) else (None, None)
        if tferr:
            return f"[prdt rule-draft] {one_line(tferr)}" if _rd_claim(ev, f"{who}|{tid}|A") else None
        if not tfile:
            return None
        missing = rule_draft_missing_a(tfile.read_text(encoding="utf-8"))
        if not missing or not _rd_claim(ev, f"{who}|{tid}|A"):
            return None
        rel = tfile.relative_to(root).as_posix() if root in tfile.parents else tfile.as_posix()
        return RULE_DRAFT_TEXT_A.format(tid=tid, missing=" · ".join(missing), rel=one_line(rel))
    if re.match(r"\AT-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?[0-9]{1,5}\.md\Z", f.name) and "tickets" in f.parts and f.is_file():
        text = f.read_text(encoding="utf-8")
        if not rule_ticket(text):
            return None
        hits = rule_draft_missing_d(text, _rd_touched(ti, tool))
        if not hits:
            return None
        tid = f.stem
        names, miss = hits[0]
        if not _rd_claim(ev, f"{who}|{tid}|D|{'|'.join(names)}"):
            return None
        return RULE_DRAFT_TEXT_D.format(tid=tid, opts=one_line(" · ".join(n for n in names if n))[:80], missing=" · ".join(miss))
    return None


def cmd_wordlist(args):
    """`prdt wordlist check|export|hook` (T-977) — read-only."""
    root = _wordlist_project_root(os.getcwd())
    if args.action == "hook":
        _wordlist_hook(os.getcwd())
        return
    try:
        if args.action == "export":
            lang = args.lang or "ko"
            entries = wordlist_entries(lang, root, None, args.surface)
            for e in entries:
                if e.get("_mixed_flags"):
                    raise WordlistError(f"prdt wordlist: entry {one_line(e['word'])!r} ({e['_src']}) has `avoid` items with different `flags`; "
                                        "export carries one `flags` per entry")
            if not entries:
                print(f"prdt wordlist: no list for {lang!r} (have: {one_line(', '.join(wordlist_langs(root))) or 'none'})", file=sys.stderr)
                sys.exit(3)
            if args.format == "lines":
                for e in entries:
                    print(f"- {one_line(e['word'])} → {_wordlist_repl(e['replace'])}")
            else:
                clean = [{k: v for k, v in e.items() if not k.startswith("_")} for e in entries]
                print(json.dumps({"lang": lang, "schema": 1, "entries": clean}, ensure_ascii=False, indent=2))
            return
        if not args.paths:
            print("prdt wordlist check: give one or more files, or `-` for stdin", file=sys.stderr)
            sys.exit(3)
        report = []
        for name in args.paths:
            if name == "-":
                text, shown = sys.stdin.read(), "<stdin>"
            else:
                try:
                    text, shown = Path(name).read_text(encoding="utf-8"), name
                except (OSError, UnicodeDecodeError) as e:
                    print(f"prdt wordlist check: cannot read {name}: {e}", file=sys.stderr)
                    sys.exit(3)
            warns = []
            lang, hits = wordlist_check_text(text, shown, args.lang, root, warns, args.surface)
            for w in warns:
                print(one_line(w), file=sys.stderr)
            report.append({"path": shown, "lang": lang, "hits": hits})
    except WordlistError as e:
        print(str(e), file=sys.stderr)
        sys.exit(3)
    total = sum(len(r["hits"]) for r in report)
    if args.json:
        print(json.dumps({"total": total, "files": report}, ensure_ascii=False, indent=2))
    else:
        for r in report:
            for h in r["hits"]:
                print(f"{one_line(r['path'])}:{h['line']}:{h['col']}: {_wordlist_label(h)} → {_wordlist_repl(h['replace'])}")
        langs = ", ".join(sorted({r["lang"] for r in report}))
        # T-1080 C3: hits and files checked are two counts — a clean run of one
        # file reads '0 hits · 1 file checked', never '0 hits in 0 files'.
        files = len(report)
        print(f"wordlist: {total} hits · {files} file{'s' if files != 1 else ''} checked ({langs})")
    sys.exit(1 if total else 0)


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
                                    "promote <page> [--section H] [--as NAME] --yes (project → machine move)")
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
    p = sub.add_parser("index", help="rebuild — drop + re-derive `.prdt/index.db` in full "
                                     "(tickets · wiki · edges, T-674); `edges` is derived, "
                                     "never hand-maintained")
    p.add_argument("action", choices=["rebuild"])
    p.set_defaults(fn=cmd_index)
    p = sub.add_parser("_shared-state-guard",
                        help=argparse.SUPPRESS)  # install.sh's own seam (T-601), not a user command
    p.add_argument("label", choices=sorted(SHARED_DERIVED_STATE_WRITERS))
    p.set_defaults(fn=cmd_shared_state_guard)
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
                                       "· options <id…> adds the `## options` table frame to an existing ticket (T-1491) "
                                       "· prior <id> lists the other tickets that touched the same file, hook or "
                                       "feature that ticket names (T-1471) "
                                       "· check-place --place <place> --version <v> [--json]: does that version hold a closed "
                                       "`type: decision` ticket for the fixed place (T-1497; the build-entry and deploy gates read it) "
                                       "· effect-check --gate: the close refusal's judge (T-1440; hook entry) "
                                       "· carry T-NNN --when <intake|gate-met|ship-entry> [--ground <kind>] [--note <text>]: "
                                       "move an open ticket to the next version folder + `carried:` entry + `## log` line, "
                                       "out of its lane record's `bundles:` (T-1547) · --carried lists the carried-over ones")
    p.add_argument("action", nargs="?", choices=("new", "fmt", "prior", "options", "check-place", "effect-check", "carry"),
                   help="omit for the plain listing")
    p.add_argument("ids", nargs="*", metavar="ID", help="fmt: one or more ticket ids · prior · carry: one ticket id")
    p.add_argument("--hook", action="store_true",
                   help="prior: read a PostToolUse payload on stdin — the entry prdt-prior-tickets.sh calls")
    p.add_argument("--gate", action="store_true",
                   help="effect-check: judge one close write (stdin JSON {root, path, content, worker}) → JSON "
                        "{deny, notice}; the entry prdt-worktree-guard.sh calls (T-1440)")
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
                   help="new: seed the `## options` table frame on a work ticket too (decision always has it) (T-1491)")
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
    p.add_argument("--check", action="store_true",
                   help="fmt: report violations and exit non-zero instead of writing")
    p.add_argument("--target", help="check-place --place deploy: the commit to send; passes when a closed deploy decision's `target:` has the same tree (T-1562)")
    p.add_argument("--json", action="store_true", help="check-place: the result as one JSON object (T-1497)")
    p.add_argument("--when", choices=CARRY_WHEN,
                   help="carry: the moment — intake (Build fork A) · gate-met · ship-entry (T-1547)")
    p.add_argument("--ground", choices=CARRY_GROUNDS,
                   help="carry: the ground kind (gate-met · ship-entry take it; intake is `none`)")
    p.add_argument("--note", help="carry: the ground's own words (user quote · commit), onto the `## log` line")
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
                                         "exist; T-674)")
    p.add_argument("action", choices=("sync", "check", "migrate", "set"))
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
    p.set_defaults(fn=cmd_settings)
    p = sub.add_parser("dispatch", help="in-flight dispatch markers, every project (T-695): "
                                        "ls [--json] [--all] — each marker with the state the dispatch gate "
                                        "gives it (live · phantom · stale · stopped); caps — every gate axis "
                                        "with value · cap · source · remedy (T-893); wait — block until "
                                        "every cap over now clears, exit 0 naming them (T-1272); ctx <T-NNN> — the "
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
                                     "the worktree and branch instead; neither pushes · land: alias of merge "
                                     "(same behavior), removed in v1.17")
    p.add_argument("action", choices=("open", "review", "merge", "land", "drop"),
                   help="open · review · merge · drop (land: alias of merge, removed in v1.17)")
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
                                        "ls [--json] · register-stop <name> <command> — up/down record/report; "
                                        "the dispatch whose `down` empties a resource's marker count runs that "
                                        "resource's registered stop command itself and reports the result")
    p.add_argument("action", choices=("up", "down", "ls", "register-stop"))
    p.add_argument("rest", nargs="*", help="up/down: <name> · register-stop: <name> <command>")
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
    p = sub.add_parser("wordlist", help="UX-writing word list (T-977, read-only): check <file|-> ... "
                                        "[--lang L] [--json] — each hit as path:line:col: word → plain replacement, "
                                        "exit 1 on any hit · export [--lang L] [--format json|lines] — the merged "
                                        "canon + project (.prdt/wordlist/<lang>.json) list, for a product's runtime prompts · "
                                        "hook — the PostToolUse entry prdt-wordlist-check.sh calls")
    p.add_argument("action", choices=("check", "export", "hook"))
    p.add_argument("paths", nargs="*", metavar="FILE")
    p.add_argument("--lang", default=None, help="BCP-47 list key (default: project wordlist.lang, else the text's script)")
    p.add_argument("--json", action="store_true")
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
    args = ap.parse_args()
    if args.show_version and not args.cmd:
        v = installed_prdt_version()
        if not v:
            sys.exit("prdt: version unknown — no docs/RELEASES.md beside this script or at PRDT_REPO (~/.prdt/prdt.env)")
        print(f"prdt {v}")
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
