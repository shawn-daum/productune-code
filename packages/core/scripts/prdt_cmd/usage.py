# prdt CLI part `usage` (T-1585): `prdt usage` and `prdt estimate`.
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("usage")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── usage (T-544) ─────────────────────────────────────────────────────────────
# Machine-wide cost sum, reading only: no new collection path, no daemon. Each
# project already writes .prdt/turns.jsonl (prdt-post-dispatch.sh); this just
# adds them up across every sibling prdt project on this machine, over an
# explicit window.
#
# Reuse check (acceptance): no existing subcommand covers this (grepped — no
# "usage"/"cost" subparser before this ticket). `~/.prdt/run/call-governor/`
# was considered as a home and rejected — it holds per-dispatch API-turn
# counters (one byte per turn, cleared per session, T-491), a different
# concern from a cross-project cost archive; nothing there is keyed by
# project, model, or cost. No new infrastructure is added here beyond this
# subcommand.
def _parse_time_arg(s):
    """ISO-8601 timestamp (Z or offset) or a relative shorthand `<N><unit>`
    (m/h/d) counting back from now (UTC). Returns (datetime|None, error|None).
    Deliberately narrow (contracts ENVIRONMENT note, T-525): this never infers
    a rate-limit window boundary — only what the caller spells out."""
    if not s:
        return None, None
    if not isinstance(s, str):
        # a record's `ts` of the wrong JSON type (number/list/dict/…) — the
        # hook's write contract is best-effort, so this is reachable; unusable
        # rather than a crash that kills the whole command (T-544 F5).
        return None, None
    s = s.strip()
    m = re.fullmatch(r"(\d+)([mhd])", s)
    if m:
        n, unit = int(m.group(1)), m.group(2)
        secs = n * {"m": 60, "h": 3600, "d": 86400}[unit]
        return datetime.now(timezone.utc) - timedelta(seconds=secs), None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt, None
    except ValueError:
        return None, (f"'{s}' 를 시각으로 해석 못함 — ISO-8601(예: 2026-09-14T00:00:00Z) "
                       f"또는 상대값(예: 6h, 2d, 90m)만 지원")


# T-543 fixed the PRICE TABLE used at write time; it added no version marker
# to the record itself. So a model whose *rate* was wrong before today's
# install (not merely missing — opus-5's gap is a literal null cost_usd,
# already caught by the "no cost recorded" bucket below) cannot be told apart
# per-record from one written after the fix. Naming it here — not guessing a
# cutoff from a file mtime or any other proxy — is the "annotate" branch of
# the ticket's "exclude, annotate, report per era, your call": the sum stays
# whole and correct-as-far-as-known, and the reader is told which models'
# `estimated` share may still carry a pre-fix rate.
USAGE_ERA_CAVEATS = {
    "sonnet-5": "estimated 비용에 T-543 이전 가격표($3/$15) 값이 섞여 있으면 최대 50% 과다 "
                "계상 — 정정가는 $2/$10",
    "fable-5-1": "estimated 비용에 T-543 이전 캐시읽기 배율(0.1× 오적용) 값이 섞여 있으면 캐시읽기 "
                 "몫이 최대 4배 과다 계상 — 정정 배율은 0.025×",
}


def _usage_era_caveats(model):
    m = (model or "").lower()
    return [msg for key, msg in USAGE_ERA_CAVEATS.items() if key in m]


# T-544 F1 (round 2) — the aggregation rule this CLI must use, reused rather
# than reinvented (doctrine #2): packages/gui/electron/ipc/costArchive.ts's
# `isCumulative`. A `main` line's cost_usd is a SESSION-CUMULATIVE snapshot —
# a fresh running total appended on every Stop of the same session_id — never
# a per-turn increment, so it must be deduped to one max per session, never
# summed directly (that summing was the ≈2.8x over-count QA caught). A
# `subagent` line's cost_usd is a genuine per-dispatch total and sums
# directly. Basis-less legacy lines (pre-dating the cost_basis field) fall
# back to scope, matching the TS reference exactly.
def _is_cumulative_cost_line(rec):
    cb = rec.get("cost_basis")
    if cb == "main_session_cumulative":
        return True
    if cb == "subagent_total":
        return False
    return rec.get("scope") == "main"


def _scan_turns_file(path):
    """(status, records, bad_line_count). status: absent|is_directory|
    unreadable|empty|malformed|ok — each names its OWN condition rather than
    folding into a neighboring one (T-544 F6 round 2: a directory sitting at
    this path used to read as "absent" and a permission error as "malformed"
    — both mislabels that hide what actually went wrong). ok-with-some-bad-
    lines reports those via bad_line_count instead of hiding them
    (acceptance: a bad file is reported, never skipped silently)."""
    if os.path.isdir(path):
        return "is_directory", [], 0
    if not os.path.isfile(path):
        return "absent", [], 0
    try:
        with open(path, encoding="utf-8") as f:
            raw_lines = [ln for ln in f if ln.strip()]
    except PermissionError:
        return "unreadable", [], 0
    except UnicodeDecodeError:
        return "malformed", [], 0
    except OSError:
        return "unreadable", [], 0
    if not raw_lines:
        return "empty", [], 0
    records, bad = [], 0
    for ln in raw_lines:
        try:
            obj = json.loads(ln)
        except Exception:
            bad += 1
            continue
        if isinstance(obj, dict):
            records.append(obj)
        else:
            bad += 1
    if not records:
        return "malformed", [], bad
    return "ok", records, bad


def cmd_usage(args):
    root = require_root()
    since_dt, err = _parse_time_arg(args.since)
    if err:
        sys.exit(f"prdt usage: --since: {err}")
    until_dt, err = _parse_time_arg(args.until)
    if err:
        sys.exit(f"prdt usage: --until: {err}")
    scan_root = Path(args.root).resolve() if args.root else root.parent
    if not scan_root.is_dir():
        sys.exit(f"prdt usage: --root 없음 — {scan_root}")

    instant_window = bool(since_dt and until_dt and since_dt == until_dt)
    window_label = (
        f"{args.since or '(시작 없음)'} ~ {args.until or '(끝 없음, 지금까지)'}"
        if (args.since or args.until) else
        "전체 기록 (윈도우 미지정 — 한도 창 경계는 기계가 읽을 수 없어 추정하지 않음, T-525)"
    )
    if instant_window:
        # T-544 F6 round 2: --since X --until X used to read as if it labeled
        # a day; it resolves to one instant, and only a record at that exact
        # timestamp would ever fall inside it.
        window_label += " — 주의: since=until, 하루 범위가 아니라 단일 시점"

    projects = []
    symlinks_skipped = []
    for d in sorted(p for p in scan_root.iterdir() if p.is_dir()):
        if d.is_symlink():
            # never followed (T-544 F6 round 2) — a symlinked project dir used
            # to be scanned silently, which can double-count a project
            # reachable two ways. Named here instead, not silently included.
            symlinks_skipped.append(d.name)
            continue
        if not (d / ".prdt" / "po-state.json").is_file():
            continue  # not a prdt project on this machine — out of scope, not a gap
        status, records, bad = _scan_turns_file(str(d / ".prdt" / "turns.jsonl"))
        projects.append({"name": d.name, "status": status, "bad_lines": bad, "records": records})

    if not projects:
        sys.exit(f"prdt usage: {scan_root} 아래 prdt 프로젝트(.prdt/po-state.json)가 하나도 없음")

    cost_by_source = {"reported": 0.0, "estimated": 0.0}
    cost_by_model = {}
    tokens_total = {"input": 0, "output": 0, "cache": 0}
    no_cost_by_model = {}
    bad_cost_type_by_model = {}
    partial_count = 0
    partial_unpriced = {}
    null_model_records = 0
    null_model_last_ts = None
    negative_cost_records = 0
    observed_first_ts = None
    observed_last_ts = None
    per_project = []

    for p in projects:
        proj_cost, in_window, skipped, bad_ts = 0.0, 0, 0, 0
        # T-544 F1 round 2 — a `main` (cost_basis == main_session_cumulative,
        # or basis-less scope == main) line's cost_usd is a running total for
        # the WHOLE session, re-snapshotted on every Stop; summing every line
        # double(-triple-…)counts it. Deferred here and folded once per
        # session_id (its max) after the record loop — the rule
        # packages/gui/electron/ipc/costArchive.ts's aggregateLines already
        # implements (Σ(subagent) + Σ_session(max of cumulative)), reused
        # rather than re-derived.
        session_max = {}
        no_session_seq = 0
        for rec in p["records"]:
            raw_ts = rec.get("ts")
            dt, _ = _parse_time_arg(raw_ts) if raw_ts else (None, None)
            if dt is None:
                bad_ts += 1  # no usable ts — excluded from every sum below, counted rather than silently dropped
                continue
            if since_dt and dt < since_dt:
                continue
            if until_dt and dt > until_dt:
                continue
            in_window += 1
            if observed_first_ts is None or dt < observed_first_ts:
                observed_first_ts = dt
            if observed_last_ts is None or dt > observed_last_ts:
                observed_last_ts = dt
            model = rec.get("model")
            if model is None:
                null_model_records += 1
                if null_model_last_ts is None or dt > null_model_last_ts:
                    null_model_last_ts = dt
            u = rec.get("usage") or {}
            for k in ("input", "output", "cache"):
                v = u.get(k)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    tokens_total[k] += v
            cost = rec.get("cost_usd")
            src = rec.get("cost_source")
            bad_type = cost is not None and (isinstance(cost, bool) or not isinstance(cost, (int, float)))
            if bad_type:
                # present but the wrong shape (a JSON string/bool where a
                # number belongs) — its own bucket. Never folded into
                # "no cost recorded" (that means a legitimate gap; this is a
                # malformed value) and never summed as a number (T-544 F6
                # round 2: `cost_usd: true` used to sum as $1.0 because
                # Python bool is an int subclass).
                skipped += 1
                mkey = model or "(null)"
                bad_cost_type_by_model[mkey] = bad_cost_type_by_model.get(mkey, 0) + 1
            elif isinstance(cost, (int, float)) and not isinstance(cost, bool) and src in ("reported", "estimated"):
                if cost < 0:
                    # summed as-is (an adjustment/refund is plausible and
                    # unverifiable from here) but never silently — T-544 F6
                    # round 2.
                    negative_cost_records += 1
                if _is_cumulative_cost_line(rec):
                    sid = rec.get("session_id")
                    if not isinstance(sid, str) or not sid:
                        sid = f"__no_session__{no_session_seq}"
                        no_session_seq += 1
                    slot = session_max.get(sid)
                    if slot is None or cost > slot["cost"]:
                        session_max[sid] = {"cost": cost, "model": model, "src": src}
                    # NOT added to proj_cost/cost_by_model here — folded once
                    # per session below, after every line has been seen.
                else:
                    cost_by_source[src] += cost
                    proj_cost += cost
                    mkey = model or "(null)"
                    slot = cost_by_model.setdefault(mkey, {"reported": 0.0, "estimated": 0.0, "count": 0})
                    slot[src] += cost
                    slot["count"] += 1
            elif src == "estimated_partial":
                # hook itself refused to total this record — a real, priced model
                # shared the transcript with one it could not price. Never folded
                # into the sum as zero (that IS the silent-understatement defect
                # T-543 removed); reported as a gap instead.
                skipped += 1
                partial_count += 1
                for um in (rec.get("cost_unpriced_models") or []):
                    partial_unpriced[um] = partial_unpriced.get(um, 0) + 1
            else:
                # cost_usd missing/null and not estimated_partial — the pre-T-543
                # gap (e.g. opus-5 before today) or any other unpriced record.
                skipped += 1
                mkey = model or "(null)"
                no_cost_by_model[mkey] = no_cost_by_model.get(mkey, 0) + 1

        # Fold each session's single cumulative maximum in exactly once.
        for info in session_max.values():
            cost_by_source[info["src"]] += info["cost"]
            proj_cost += info["cost"]
            mkey = info["model"] or "(null)"
            slot = cost_by_model.setdefault(mkey, {"reported": 0.0, "estimated": 0.0, "count": 0})
            slot[info["src"]] += info["cost"]
            slot["count"] += 1

        per_project.append({"name": p["name"], "status": p["status"], "bad_lines": p["bad_lines"],
                             "bad_ts": bad_ts, "records_in_window": in_window,
                             "cost_usd": round(proj_cost, 4), "skipped_in_window": skipped})

    cost_total = round(cost_by_source["reported"] + cost_by_source["estimated"], 4)
    caveats = []
    for model, slot in cost_by_model.items():
        for msg in _usage_era_caveats(model):
            caveats.append(f"{model}: {msg} (레코드 단위 구분 불가 — 가격표 버전 마커 없음; "
                            f"위 합계의 estimated ${round(slot['estimated'], 4)} 중 일부일 수 있음)")

    # T-544 F2 (user verdict ①, 2026-09-14): do NOT compute a lower bound for
    # the excluded records (that needs the hook's PRICES table in the CLI —
    # T-628 owns that consolidation) — instead the total must SAY it is a
    # lower bound whenever real, priced-but-unreadable cost was excluded.
    is_lower_bound = bool(no_cost_by_model) or partial_count > 0 or bool(bad_cost_type_by_model)

    # T-544 F1 consequence (dispatch, 2026-09-14): a cumulative snapshot's
    # session-max IS the whole session's total, so when the window narrows to
    # a slice of a longer-running session, the main portion of a windowed sum
    # still carries usage from before the window started. Said, not silently
    # offered as a true windowed figure (T-525: no readable window-boundary
    # signal exists to correct for this).
    main_window_caveat = None
    if args.since or args.until:
        main_window_caveat = (
            "지정한 --since/--until 윈도우 중 main(세션 누적) 몫은 참값이 아닐 수 있음 — 세션별 "
            "최댓값이 그 세션 '전체'의 누적 비용이라, 세션이 창 시작 이전에 시작했다면 창 이전 "
            "사용량까지 포함됨(T-525: 한도 창 경계를 기계가 읽을 수 없어 보정 불가)."
        )

    # T-544 F4 (grill): every cost_source on this machine has been "estimated"
    # (usage × API list price) — "reported" (a real invoice figure) has never
    # once fired here, and this is a subscription. The output must not let a
    # reader conclude "we were billed $X".
    billing_note = None
    if cost_by_source["estimated"] > 0:
        billing_note = (
            "reported(실제 청구) 비용이 이 기기에서 한 번도 관측되지 않음 — 정액제 구독이라면 위 "
            "합계는 청구액이 아니라 API 정가 환산 추정치(estimated)일 뿐"
            if cost_by_source["reported"] == 0 else
            "위 합계 중 estimated 항목은 API 정가 환산이며, 정액제 구독 하에서는 실제 청구액과 "
            "다를 수 있음"
        )

    null_model_note = None
    if null_model_records:
        last_str = null_model_last_ts.date().isoformat() if null_model_last_ts else "알 수 없음"
        null_model_note = (
            f"모델 미상(model: null) 레코드 {null_model_records}건 — 동기 응답 경로가 모델 없이 "
            f"usage만 실어보낸 것(T-543 확인); 이번 집계에서 마지막 관측 {last_str}(그 이후 계속 "
            f"미관측일 수 있으나 이 문장은 매번 다시 계산됨 — 경로 자체는 살아있음, 퇴역 아님); "
            f"귀속 불가라 위 집계에서 '(null)'로 잡힘."
        )

    negative_cost_note = None
    if negative_cost_records:
        negative_cost_note = (
            f"음수 cost_usd 레코드 {negative_cost_records}건이 합계에 그대로 더해짐 — 조정/환불로 "
            f"추정되나 여기서는 확인 불가."
        )

    symlink_note = None
    if symlinks_skipped:
        symlink_note = (
            f"심볼릭 링크 디렉터리 {len(symlinks_skipped)}개는 스캔에서 제외됨(추종 안 함): "
            + ", ".join(symlinks_skipped)
        )

    # T-544 F3 (round 2): narrow the claim rather than silently widen the scan
    # — "이 기기"였던 라벨이 실제로는 scan_root 바로 아래(깊이 1)만 본다. 관측된
    # 구간을 그대로 적어 "전체 기록"이 실은 이 구간뿐임을 드러낸다 (verdict ②).
    observed_range_note = None
    if observed_first_ts and observed_last_ts:
        observed_range_note = (
            f"관측 구간: {observed_first_ts.date().isoformat()} ~ {observed_last_ts.date().isoformat()} "
            f"— 이번 집계에서 실제로 발견된 레코드의 첫/마지막 시각일 뿐, '전체 기록'의 정의가 아님. "
            f"스캔 루트({scan_root}) 밖이나 그 아래 더 깊은 경로의 prdt 프로젝트, 그리고 스캔 대상이 "
            f"아닌 레거시 저장소에는 이보다 오래된 기록이 남아 있을 수 있고 감사 대상이 아님."
        )

    out = {
        "scan_root": str(scan_root),
        "scan_depth": 1,
        "window": {"since": args.since, "until": args.until, "label": window_label, "is_instant": instant_window},
        "observed_ts": {
            "first": observed_first_ts.isoformat() if observed_first_ts else None,
            "last": observed_last_ts.isoformat() if observed_last_ts else None,
        },
        "projects": per_project,
        "cost_usd_total": cost_total,
        "cost_usd_total_is_lower_bound": is_lower_bound,
        "cost_usd_by_source": {k: round(v, 4) for k, v in cost_by_source.items()},
        "cost_usd_by_model": {k: {"reported": round(v["reported"], 4),
                                   "estimated": round(v["estimated"], 4),
                                   "count": v["count"]} for k, v in cost_by_model.items()},
        "tokens_total": tokens_total,
        "skipped": {"no_cost_recorded": no_cost_by_model,
                    "estimated_partial": {"count": partial_count, "unpriced_models": partial_unpriced},
                    "bad_cost_type": bad_cost_type_by_model},
        "null_model_records": null_model_records,
        "negative_cost_records": negative_cost_records,
        "symlinks_skipped": symlinks_skipped,
        "era_caveats": caveats,
        "main_window_caveat": main_window_caveat,
        "billing_note": billing_note,
        "scope_boundary": (
            f"이 기기({scan_root}, 깊이 1) 아래 prdt 프로젝트 {len(projects)}개의 합계일 뿐 — 다른 "
            "기기나 같은 계정을 쓰는 다른 사람, 이 루트 밖 또는 더 깊은 경로의 prdt 프로젝트, 스캔 "
            "대상에서 제외된 레거시 저장소의 사용량은 관측 대상이 아니라 이 수치에 없음(0건이 아니라 "
            "'못 봄')."
        ),
    }

    if args.json:
        print(json.dumps(out, ensure_ascii=False))
        return

    print(f"prdt usage — {window_label}")
    print(f"scan root: {scan_root} (깊이 1)")
    print()
    status_tag = {"ok": "", "absent": " [turns.jsonl 없음]", "empty": " [turns.jsonl 비어있음]",
                  "malformed": " [turns.jsonl 파싱 불가]", "unreadable": " [turns.jsonl 읽기 불가(권한 등)]",
                  "is_directory": " [turns.jsonl 자리에 디렉터리가 있음]"}
    for pr in per_project:
        extra = status_tag[pr["status"]]
        if pr["bad_lines"]:
            extra += f", 손상 라인 {pr['bad_lines']}"
        if pr["bad_ts"]:
            extra += f", ts 해석 불가 {pr['bad_ts']}"
        print(f"  {pr['name']:<24} ${pr['cost_usd']:.4f}  레코드 {pr['records_in_window']}건"
              f"(스킵 {pr['skipped_in_window']}){extra}")
    print()
    total_label = "측정된 비용 합계(하한 — 미기록/미가격 구간 있음)" if is_lower_bound else "측정된 비용 합계"
    print(f"{total_label}: ${cost_total:.4f}  (reported ${cost_by_source['reported']:.4f} + "
          f"estimated ${cost_by_source['estimated']:.4f})")
    print(f"토큰 합계(참고용, 과금 단위 아님): input {tokens_total['input']:,} · "
          f"output {tokens_total['output']:,} · cache {tokens_total['cache']:,}")
    print()
    if no_cost_by_model:
        print(f"비용 미기록 — 합계에서 제외됨 ({sum(no_cost_by_model.values())}건), 모델별:")
        for m, n in sorted(no_cost_by_model.items(), key=lambda kv: -kv[1]):
            print(f"    {m}: {n}건")
    if bad_cost_type_by_model:
        print(f"cost_usd 타입 이상(문자열/불리언 등) — 합계에서 제외됨 "
              f"({sum(bad_cost_type_by_model.values())}건), 모델별:")
        for m, n in sorted(bad_cost_type_by_model.items(), key=lambda kv: -kv[1]):
            print(f"    {m}: {n}건")
    if partial_count:
        print(f"estimated_partial — 합계에서 제외됨 ({partial_count}건, 훅이 미가격 모델의 실토큰 "
              f"혼재를 스스로 거부한 레코드), 등장한 미가격 모델:")
        for m, n in sorted(partial_unpriced.items(), key=lambda kv: -kv[1]):
            print(f"    {m}: {n}건")
    if null_model_note:
        print(null_model_note)
    if negative_cost_note:
        print(negative_cost_note)
    if symlink_note:
        print(symlink_note)
    for c in caveats:
        print(f"주의: {c}")
    if main_window_caveat:
        print(f"주의: {main_window_caveat}")
    if billing_note:
        print(f"주의: {billing_note}")
    if observed_range_note:
        print(observed_range_note)
    print()
    print(out["scope_boundary"])


# ── estimate (T-545) ──────────────────────────────────────────────────────────
# An outlier SIGNAL for a dispatch about to go out — never a gate (shawn,
# 2026-09-01, quoted verbatim in the ticket): "이 발주가 한도에 맞는가" cannot be
# answered at all (no readable remaining-quota surface, T-525), so this never
# tries to. The one legitimate use: notice a dispatch that is several times the
# usual for its shape, before sending it, so it can be sliced per T-491.
#
# Reuse check (acceptance) — re-examined for THIS ticket, not copied from
# T-544's: `~/.prdt/run/call-governor/` holds exactly the unit T-491 calls the
# budget (turns), so it looked like the right input on a fresh look. Rejected
# anyway: its files are one-byte-per-turn counters (`xxd` shows literal `.`
# bytes) named `<session-id>.<dispatch-hash>[.w<N>]`, tooling-owned and cleared
# by the governor itself — no persona/model/ticket field anywhere to group by,
# and no join key back to a turns.jsonl record (its session_id is not the
# subagent's own). Turn counts are the right CONCEPT for this ticket; this
# particular store is not a usable INPUT for it. The per-dispatch usage already
# in turns.jsonl (scope=="subagent", cost_basis=="subagent_total" — one row per
# completed dispatch, the total for that whole subagent invocation) is the only
# surface on this machine that already carries persona+model per dispatch.
#
# Unit: TOKENS, not cost. T-543/T-628 found the heaviest-used tier (opus-5) is
# only priced from today (1,673/1,705 records on this machine still cost-null)
# and two other tiers carry up to 50%/4x historical overcounts with no way to
# tell a pre-fix record from a post-fix one. Cost is still right for MONEY
# (T-544) — but this ticket asks for a shape's RELATIVE size, and a sum that is
# silently wrong for the most common shape is not a sounder basis than the raw
# tokens the price was computed from.
#
# Dimensions tried (numbers in docs/tickets/v1.9/T-545.md Outcome, machine-wide,
# 1,803 named-model subagent dispatches across 10 projects):
#   - playbook: NOT RECORDED anywhere in turns.jsonl on this machine (grepped
#     every project's full history — zero occurrences of a "playbook" key).
#     Dropped for having no data to test, not for failing to predict.
#   - persona alone: weighted CV(IQR/median) 1.185 vs pooled 1.208 — barely
#     separates anything.
#   - model alone: 1.079. persona+model: 1.041 — the useful minimum split.
#   - persona+model+project: 0.99, but thins ~25% of records below usable group
#     size and the further CV drop over persona+model is marginal — not applied.
MIN_SAMPLES = 8


def _estimate_scan(scan_root):
    """Subagent-scope, subagent_total dispatch records with a positive token
    count, across every sibling prdt project (same discovery rule as `prdt
    usage`: a dir counts only if it has .prdt/po-state.json). Deliberately its
    own small loop rather than a helper shared with cmd_usage — a QA pass is
    reviewing `usage` concurrently (T-545 dispatch note) and the two commands
    should stay independently editable."""
    out = []
    for d in sorted(p for p in scan_root.iterdir() if p.is_dir()):
        if not (d / ".prdt" / "po-state.json").is_file():
            continue
        status, records, _bad = _scan_turns_file(str(d / ".prdt" / "turns.jsonl"))
        if status != "ok":
            continue
        for rec in records:
            if rec.get("scope") != "subagent" or rec.get("cost_basis") != "subagent_total":
                continue
            u = rec.get("usage") or {}
            tok = sum(v for v in (u.get("input"), u.get("output"), u.get("cache")) if isinstance(v, (int, float)))
            if tok <= 0:
                continue
            out.append({"ts": rec.get("ts"), "persona": rec.get("persona"), "model": rec.get("model"), "tok": tok})
    return out


def _pct(sorted_vals, q):
    idx = min(int(len(sorted_vals) * q), len(sorted_vals) - 1)
    return sorted_vals[idx]


def cmd_estimate(args):
    root = require_root()
    scan_root = Path(args.root).resolve() if args.root else root.parent
    if not scan_root.is_dir():
        sys.exit(f"prdt estimate: --root 없음 — {scan_root}")

    shaped = [r for r in _estimate_scan(scan_root) if r["persona"] == args.persona and r["model"] == args.model]
    # T-646: `usage` already treats a record's `ts` as best-effort (the
    # hook's write contract, T-544 F5) and counts an unusable one as
    # `bad_ts` rather than crash or drop silently. `estimate` sorts on `ts`
    # too — same guard, same name, so one malformed record (missing/None/
    # non-string ts) is skipped and counted, never a TypeError.
    bad_ts = sum(1 for r in shaped if not isinstance(r["ts"], str) or not r["ts"].strip())
    group = sorted((r for r in shaped if isinstance(r["ts"], str) and r["ts"].strip()), key=lambda r: r["ts"])
    n = len(group)

    playbook_note = None
    if args.playbook:
        playbook_note = (f"--playbook {args.playbook} 는 받았지만 반영되지 않음 — 이 기기 turns.jsonl "
                          f"어디에도 playbook 필드가 없음(10개 프로젝트 전수 확인, T-545). persona × "
                          f"model 까지만 구분 가능.")

    out = {
        "scan_root": str(scan_root),
        "shape": {"persona": args.persona, "model": args.model},
        "playbook_note": playbook_note,
        "sample_count": n,
        "bad_ts": bad_ts,
        "min_samples": MIN_SAMPLES,
        "gates_nothing": True,
    }

    if n < MIN_SAMPLES:
        out["insufficient_history"] = True
        out["message"] = (f"이력 부족 — persona={args.persona} model={args.model} 조합 발주 {n}건뿐 "
                           f"(최소 {MIN_SAMPLES}건 필요). 추정치 없음 — 표본이 얇을 때 자신 있는 숫자를 "
                           f"내는 것이 이 티켓이 막으려는 실패 모드다(T-545).")
        if args.json:
            print(json.dumps(out, ensure_ascii=False))
        else:
            print(out["message"])
            if bad_ts:
                print(f"ts 해석 불가 {bad_ts}건 — 건너뜀 (T-646)")
            if playbook_note:
                print(playbook_note)
        return

    toks = [r["tok"] for r in group]
    sorted_toks = sorted(toks)
    median = statistics.median(sorted_toks)
    p10, p25, p75, p90 = (_pct(sorted_toks, .10), _pct(sorted_toks, .25),
                           _pct(sorted_toks, .75), _pct(sorted_toks, .90))

    # Self-measured error (acceptance: "say how often the actual lands outside
    # it") — walk-forward, never scored against a range fit to the same points
    # it judges: record i is judged only against the median of records strictly
    # BEFORE it (chronological order), and only once MIN_SAMPLES of those exist.
    thresholds = (2, 3, 5)
    calib = {k: {"evaluated": 0, "flagged": 0} for k in thresholds}
    for i in range(MIN_SAMPLES, n):
        prior_median = statistics.median(sorted(toks[:i]))
        for k in thresholds:
            calib[k]["evaluated"] += 1
            if toks[i] > k * prior_median:
                calib[k]["flagged"] += 1

    out.update({
        "insufficient_history": False,
        "tokens": {"median": median, "p10": p10, "p25": p25, "p75": p75, "p90": p90, "max": sorted_toks[-1]},
        "outlier_flag_calibration": {
            str(k): {**v, "flagged_rate": round(v["flagged"] / v["evaluated"], 4) if v["evaluated"] else None}
            for k, v in calib.items()
        },
    })

    if args.json:
        print(json.dumps(out, ensure_ascii=False))
        return

    print(f"prdt estimate — persona={args.persona} model={args.model}  (n={n}, scan_root={scan_root})")
    if bad_ts:
        print(f"ts 해석 불가 {bad_ts}건 — 건너뜀 (T-646)")
    if playbook_note:
        print(playbook_note)
    print(f"토큰(참고용, 과금 단위 아님 — T-543/T-628: 이 기기 opus-5 이력 대부분 무비용, sonnet-5/"
          f"fable-5-1 은 과거 단가 오염 가능): median {median:,.0f} · p10 {p10:,.0f} · p25 {p25:,.0f} · "
          f"p75 {p75:,.0f} · p90 {p90:,.0f} · max {sorted_toks[-1]:,.0f}")
    for k in thresholds:
        c = calib[k]
        if c["evaluated"]:
            print(f"  자기검정 @{k}배 median: 과거 {c['evaluated']}건 중 {c['flagged']}건 "
                  f"({c['flagged']/c['evaluated']:.1%}) 이 그 시점까지의 median 의 {k}배를 넘었음")
    print("이상치 신호일 뿐 — 게이트 아님(T-545). 이 발주가 위 median 의 몇 배로 예상되면 "
          "보내기 전에 쪼갤 근거로만 쓸 것.")
