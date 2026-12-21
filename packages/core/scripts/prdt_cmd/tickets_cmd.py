# prdt CLI part `tickets_cmd` (T-1585): the `prdt tickets` dispatcher
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("tickets_cmd")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def cmd_tickets(args):
    if getattr(args, "action", None) == "prior" and getattr(args, "hook", False):
        _prior_hook()   # T-1471: the PostToolUse entry; finds its own root from the payload
        return
    if getattr(args, "action", None) == "effect-check":
        if getattr(args, "override_pre", False) or getattr(args, "override_post", False):
            cmd_tickets_override_record(post=bool(getattr(args, "override_post", False)))   # T-1527
            return
        if not getattr(args, "gate", False):
            sys.exit(msg(load_messages(), "tickets.effect_check.usage"))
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
    if getattr(args, "action", None) == "answer":
        cmd_tickets_answer(args, root)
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
            print(links[tid] if tid in hit else msg(load_messages(), "tickets.not_found", id=tid))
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
            (r[2] == "decision" and not (r[8] and decision_path_answered(root / r[8]))) or waits_on_user_now(r[2], r[4], json.loads(r[6] or "[]"), _dep_open,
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
        print(msg(load_messages(), "tickets.list.none"))
