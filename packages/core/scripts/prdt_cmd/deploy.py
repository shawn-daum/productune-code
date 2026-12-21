# prdt CLI part `deploy` (T-1585): `prdt deploy record` (T-1250) · deploy merge|push (T-1563) · Vercel deployment id · deploy promote (T-1581)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("deploy")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── `prdt deploy record` (T-1250): the ONE writer of a product's deployed-version record ──
# Spec: docs/<product>/artifacts/v1.15/deployed-record-spec.md §쓰는 쪽. The record is the
# `deployed:` one-line flow in `docs/<product>/DEPLOY.md` frontmatter; this command rewrites
# that line and nothing else (every other byte kept, atomic write).

DEPLOY_REF_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/+-]*", re.ASCII)
_DEPLOYED_FLOW_RE = re.compile(r"\{\s*version:\s*([^,}]*?)\s*,\s*at:\s*([^,}]*?)\s*,\s*ref:\s*([^,}]*?)\s*\}")


def _deploy_die(msg):
    sys.exit(f"prdt deploy record: {msg} — nothing written")


def _deploy_split(raw):
    """((start, end, value) of the `deployed:` line or None, offset of the closing `---`)
    over the frontmatter of `raw` (bytes); None when there is no closed frontmatter."""
    lines = raw.splitlines(keepends=True)
    if not lines or lines[0].rstrip(b"\r\n") != b"---":
        return None
    pos, hit, close = len(lines[0]), None, None
    for ln in lines[1:]:
        body = ln.rstrip(b"\r\n")
        if body == b"---":
            close = pos
            break
        if hit is None and body.startswith(b"deployed:"):
            hit = (pos, pos + len(ln), body[len(b"deployed:"):].decode("utf-8", "replace").strip())
        pos += len(ln)
    if close is None:
        return None
    return hit, close


def _deploy_shipped(root, product, prods):
    """T-1565 (deploy design §3.1 · I4): what went out = `<remote>/main` of THIS product's code repo, `<remote>`
    its deploy remote (T-1581, default origin). → (code root, <remote>/main tree, bare version, version tag,
    decision ticket) of the closed `place: deploy` decision whose `target:` has that tree; the version is that
    decision's folder, never po-state; the tag is `deploy_tag` of it."""
    code = product_code_root(root, product if prods else None)
    remote, err = deploy_remote(root, product if prods else None)
    if err:
        _deploy_die(err)
    try:
        net = float(os.environ.get("PRDT_REMOTE_AHEAD_TIMEOUT_S") or 0) or 20
    except ValueError:
        net = 20
    # a GitHub PR merge never moves the local tracking ref: fetch first, then hold it to the remote's own main
    # (QA d-v117-t1565-qa1: a stale origin/main wrote the previous version)
    rc, _ = _target_git(code, ["fetch", "-q", "--no-tags", remote, f"+refs/heads/main:refs/remotes/{remote}/main"], net)
    if rc != 0:
        _deploy_die(f"could not fetch main from {remote} in {code} to see what shipped")
    rc, out = _target_git(code, ["ls-remote", remote, "refs/heads/main"], net)
    rmain = out.split()[0] if rc == 0 and out.split() else ""
    rc, out = _target_git(code, ["rev-parse", "--verify", "-q", f"refs/remotes/{remote}/main^{{commit}}"], 10)
    main = out.strip() if rc == 0 else ""
    if not main or not rmain or rmain != main:
        _deploy_die(f"{remote}/main in {code} ({main[:8] or 'none'}) is not the remote's main ({rmain[:8] or 'unreadable'})")
    tree = _target_tree(code, main)
    res = place_target_check(root, main, only=product if prods else None, shipped=True)
    if not res["ok"]:
        sys.exit(f"prdt deploy record: {remote}/main {main[:8]} of {code} matches no closed `place: deploy` decision "
                 f"(`target:` with the same tree); {res['fact']} — nothing written. "
                 f"Next: ship through the deploy decision the user closed (`prdt deploy merge|push <T-NNN>`), re-run.")
    version = split_line_id(res["version"])[1]
    tag = deploy_tag(root, res["version"])
    if _target_git(code, ["rev-parse", "--verify", "-q", f"refs/tags/{tag}"], 10)[0] != 0:
        # the tag the deploy pushed from another clone: take that one tag (never forced over a local one)
        _target_git(code, ["fetch", "-q", "--no-tags", remote, f"refs/tags/{tag}:refs/tags/{tag}"], net)
    return code, tree, version, tag, res["ticket"], remote


def _deploy_defaults(code, tree, tag, ref, remote="origin"):
    """`ref` = the version tag of the product's code repo (T-1565; `deploy_tag`, T-1581), or the tag given as
    --ref (a tag only: `refs/tags/<name>`, never a branch or HEAD); it must carry the shipped tree."""
    name = ref if ref is not None else tag
    rc, out = _target_git(code, ["rev-parse", "--verify", "-q", f"refs/tags/{name}^{{tree}}"], 10)
    got = out.strip() if rc == 0 else ""
    if not got:
        _deploy_die(f"no tag {tag} in {code} (the deploy puts it on main)" if ref is None
                    else f"--ref {safe_label(ref)} is not a tag in {code}")
    if got != tree:
        _deploy_die(f"tag {safe_label(name)} in {code} has a different tree than {remote}/main")
    return name


def _deploy_remote_tag_tree(code, remote, name, tree):
    """T-1603 A4: the ref DEPLOY.md gets is read from the local tag, but the remote's copy is what the next deploy
    sees. When the remote has a tag `name` on a commit with another tree than the shipped one (another clone put
    it there between the main push and the tag push), refuse rather than write a ref that points elsewhere there.
    A tag absent on the remote is left as before (not this check's fact)."""
    try:
        net = float(os.environ.get("PRDT_REMOTE_AHEAD_TIMEOUT_S") or 0) or 20
    except ValueError:
        net = 20
    rc, out = _target_git(code, ["ls-remote", "--tags", remote, f"refs/tags/{name}", f"refs/tags/{name}^{{}}"], net)
    if rc != 0:
        _deploy_die(f"could not read tag {safe_label(name)} on {remote} in {code}")
    refs = dict((p[1], p[0]) for p in (ln.split() for ln in out.splitlines()) if len(p) == 2)
    oid = refs.get(f"refs/tags/{name}^{{}}") or refs.get(f"refs/tags/{name}")
    if not oid:
        return
    rc, _ = _target_git(code, ["fetch", "-q", "--no-tags", remote, f"refs/tags/{name}"], net)
    got = _target_tree(code, oid) if rc == 0 else None
    if got != tree:
        _deploy_die(f"tag {safe_label(name)} on {remote} points at {oid[:8]}, "
                    f"{'a different tree' if got else 'a commit that could not be read'} than the shipped one "
                    f"({tree[:8]}), so the recorded ref would point elsewhere on the remote")


# T-1844: the flags each shipping action takes beside <T-NNN> — store_true flags only. `cmd_deploy` refuses a flag
# on an action not listed here, and the deploy guard (prdt-worktree-guard.sh) passes the standalone
# `prdt deploy <action> [flags] <T-NNN>` with exactly these, read from this table, never a copy of its own —
# and only those of them the parser `deploy_add_arguments` builds declares store_true (a flag that takes a value
# would read the next word, <T-NNN> included, as that value).
DEPLOY_ACTION_FLAGS = {"merge": ("--hotfix",), "push": ("--hotfix",), "promote": ()}
# store_true options of `prdt deploy` deliberately kept off every shipping action (none today); the drift test
# requires each store_true option to be in DEPLOY_ACTION_FLAGS or here.
DEPLOY_FLAGS_NOT_SHIPPED = ()


def deploy_add_arguments(p):
    """The arguments of `prdt deploy` on parser `p` — the CLI's parser and the deploy guard's reading of it
    (`deploy_store_true`) are built from this one definition."""
    p.add_argument("action", choices=("record", "merge", "push", "promote"))
    p.add_argument("product", nargs="?", metavar="product|T-NNN",
                   help="record: product name (default: the first product) · merge/push/promote: the deploy decision ticket")
    p.add_argument("--ref", help="record: tag to record (default: tag <version>); a tag only, carrying origin/main's tree")
    p.add_argument("--version", help="record, check only: refused unless it is the version origin/main's deploy decision sits in")
    p.add_argument("--at", help="deploy date YYYY-MM-DD (default: today, Asia/Seoul)")
    p.add_argument("--hotfix", action="store_true",
                   help="merge/push: emergency hotfix while a version is at define · build: a target copying "
                        "dev work (cherry-pick · squash · rebase) passes only with this flag; wiki/log.md records it")


def deploy_store_true(add_arguments=None):
    """T-1844: the option strings of each store_true option the parser built by `add_arguments` (default
    `deploy_add_arguments`) declares, read from the parser's actions — mutually exclusive groups included —
    as a list of tuples (`("-n", "--dry-run")`). `-h/--help` is not one."""
    p = argparse.ArgumentParser(add_help=False)
    (add_arguments or deploy_add_arguments)(p)
    return [tuple(a.option_strings) for a in p._actions if isinstance(a, argparse._StoreTrueAction)]


def deploy_flag_drift(add_arguments=None, table=None, excluded=None):
    """T-1844: drift between the deploy parser and its flag table, both ways — `unlisted <opt>`: a store_true
    option none of whose strings is in the table or `excluded`; `not store_true <flag>`: a table flag the parser
    does not declare store_true. [] when they agree. Defaults: the CLI's own parser, table and exclusions."""
    table = DEPLOY_ACTION_FLAGS if table is None else table
    excluded = DEPLOY_FLAGS_NOT_SHIPPED if excluded is None else excluded
    opts = deploy_store_true(add_arguments)
    listed = {f for flags in table.values() for f in flags} | set(excluded)
    bool_strings = {s for o in opts for s in o}
    out = [f"unlisted {', '.join(o)}" for o in opts if not listed & set(o)]
    out += [f"not store_true {f}" for f in sorted({f for flags in table.values() for f in flags}) if f not in bool_strings]
    return out


def cmd_deploy(args):
    """`prdt deploy record [<product>] [--ref R] [--version V] [--at YYYY-MM-DD]`;
    `merge|push <T-NNN>` → `cmd_deploy_ship` (T-1563); `promote <T-NNN>` → `cmd_deploy_promote` (T-1581)."""
    # A caller's ALLOW_MAIN_PUSH (the managed pre-push hook's escape) reaches no child of any deploy action:
    # `_ship_git(main_push=True)` sets it on this command's own main push and its dry run only (T-1581,
    # QA d-v117-t1581-qa1). Removed, never read.
    os.environ.pop("ALLOW_MAIN_PUSH", None)
    if args.action in ("merge", "push"):
        return cmd_deploy_ship(args)
    if getattr(args, "hotfix", False) and "--hotfix" not in DEPLOY_ACTION_FLAGS.get(args.action, ()):
        sys.exit(msg(load_messages(), "deploy.hotfix.misplaced", action=args.action))
    if args.action == "promote":
        return cmd_deploy_promote(args)
    root = Path(require_root())
    prods = project_products(root)
    slug = _resource_project_slug(root)
    product = args.product
    if prods:
        if product is None:
            product = prods[0]
        elif product not in prods:
            _deploy_die(f"{safe_label(product)} is not a product of this project ({', '.join(prods)})")
    elif product is not None and product != slug:
        _deploy_die(f"{safe_label(product)} is not a product of this project ({slug})")
    path = product_docs_dir(root, product if prods else None) / "DEPLOY.md"
    shown = docs_rel(root, path)
    if not path.is_file():
        _deploy_die(f"{shown} does not exist")
    if args.version is not None and not VERSION_ID_RE.fullmatch(args.version):
        _deploy_die(f"version {safe_label(str(args.version))} is not a version id (v<N>[.<m>[.<p>]])")
    at = args.at
    if at is None:
        at = datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d")
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", at):
            raise ValueError(at)
        datetime.strptime(at, "%Y-%m-%d")
    except ValueError:
        _deploy_die(f"at {safe_label(str(at))} is not a date (YYYY-MM-DD)")
    if args.ref is not None and not DEPLOY_REF_RE.fullmatch(args.ref):
        _deploy_die(f"ref {safe_label(args.ref)} is not a tag or commit name")
    # T-1497 → T-1565: a deploy is recorded only against the user's own closed `place: deploy` decision,
    # now found by what shipped (origin/main tree = its `target:` tree); the version is its folder.
    code, tree, version, tag, tid, remote = _deploy_shipped(root, product, prods)
    if args.version is not None and args.version != version:
        _deploy_die(f"--version {args.version}, but {remote}/main matches deploy decision {tid} of {version}")
    raw = path.read_bytes()
    spl = _deploy_split(raw)
    if spl is None:
        _deploy_die(f"{shown} has no frontmatter (a leading `---` block)")
    hit, close = spl
    if hit is not None and hit[2] == "":
        _deploy_die(f"{shown} writes `deployed:` as a block, not the one-line flow")
    ref = _deploy_defaults(code, tree, tag, args.ref, remote)
    _deploy_remote_tag_tree(code, remote, ref, tree)
    line = f"deployed: {{version: {version}, at: {at}, ref: {ref}}}"
    if hit is not None:
        s0, s1, _val = hit
        eol = raw[s0:s1][len(raw[s0:s1].rstrip(b"\r\n")):] or b"\n"
        new = raw[:s0] + line.encode() + eol + raw[s1:]
    else:
        eol = b"\r\n" if raw[:close].endswith(b"\r\n") else b"\n"
        new = raw[:close] + line.encode() + eol + raw[close:]
    m = _DEPLOYED_FLOW_RE.fullmatch(hit[2]) if hit else None
    before = " · ".join(m.groups()) if m else ("(없음)" if hit is None else safe_label(hit[2]))
    if new != raw:
        try:
            state_write(root, path, new.decode("utf-8"), create_dirs=False)
        except (OSError, UnicodeError, StateLinkError) as e:
            _deploy_die(f"could not write {shown} ({e})")
    print(f"deployed: {before} → {version} · {at} · {ref} ({shown})")
    # T-1618: the record of the version po-state holds at build/ship ends ship — said here, at that moment.
    line_name = product if prods and product in project_line_names(root) else None
    stage, rec, _ = line_state(read_json(root / ".prdt" / "po-state.json"), line_name)
    rec = split_line_id(rec)[1] if rec else None
    if stage in ("build", "ship") and ship_ended_by(rec, version):
        label = f"{product} {rec}" if len(prods) > 1 else rec
        print(msg(load_messages(), "deploy.ship_done", label=label, stage=stage))


# ── `prdt deploy merge|push <T-NNN>` (T-1563): ship exactly the commit the deploy decision recorded ──
# Spec: docs/productune/artifacts/v1.17/deploy-target-and-version-boundary.md §2.1 · §6 I2. <T-NNN> only picks
# the decision; what goes out is its `target:` read as ONE commit object id (never a ref name), passed by
# `place_target_check` (closed · user quote · in `options` · RELEASES.md section at the target tree · version tag
# not yet on the remote = R1). The version is the decision's FOLDER, and ship entry is read for that version
# (po-state stage ship at it, or an `N/A-skip <version>` log line), never po-state's open version. Remote values
# are read with `ls-remote` after a fetch, never from local ref files. The refs sent: `main` (push:
# `<oid>:refs/heads/main`; merge: `gh pr merge --match-head-commit <oid>`) and `refs/tags/<version>` on main's
# commit — no force, `--no-follow-tags`, the repo's own pre-push policy left in force. This command is the tool
# the PO runs AFTER the user's deploy consent in the session; it is never that consent.
def _ship_net_s():
    """Network step timeout (s): PRDT_DEPLOY_NET_TIMEOUT_S, default 120."""
    try:
        return float(os.environ.get("PRDT_DEPLOY_NET_TIMEOUT_S") or 0) or 120
    except ValueError:
        return 120


def _ship_die(action, msg):
    sys.exit(f"prdt deploy {action}: {msg}")


def _ship_git(croot, args, timeout=30, main_push=False):
    """One git run for `prdt deploy`. ALLOW_MAIN_PUSH (the managed pre-push hook's escape) is dropped from every
    run, and set to 1 only on this command's own main push (`main_push`: its dry run and the push itself, after the
    decision · R1 · ship-entry checks) — T-1581, user answer 2026-11-18 "a"."""
    env = _scrubbed_git_env()
    env.pop("ALLOW_MAIN_PUSH", None)
    if main_push:
        env["ALLOW_MAIN_PUSH"] = "1"
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        return subprocess.run(["git", "-C", str(croot), *args], env=env, capture_output=True, text=True,
                              errors="replace", timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:   # returncode None = timed out: a send's outcome is unknown
        return subprocess.CompletedProcess(args, None, "", f"timed out after {timeout:g}s")
    except (OSError, subprocess.SubprocessError) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def _ship_unknown(act, tid, what, r, remote="origin"):
    """A send that timed out: the remote may or may not have taken it. Re-running resumes from what landed."""
    _ship_die(act, f"{what} {_ship_tail(r)} — outcome unknown, {remote} may have moved; re-run "
                   f"`prdt deploy {act} {tid}` (it resumes from what landed)")


def _ship_after(act, tid, sent, msg, resumes=True, remote="origin"):
    """A failure after a remote write (`sent`, e.g. the PR merged): never "nothing sent" — it names what is on
    origin already and whether a re-run resumes (main holds the target tree: the re-run sends the tag only)."""
    nxt = (f"re-run `prdt deploy {act} {tid}`: it resumes and sends only the tag" if resumes else
           f"a re-run does not finish this deploy")
    _ship_die(act, f"{sent} (already on {remote}); {msg} — {nxt}")


def _ship_url_repo(url):
    """`<host>/<owner>/<name>` of a remote URL (any `scheme://` · scp form), host lower-cased, or None."""
    m = (re.fullmatch(r"[A-Za-z][A-Za-z0-9+.-]*://(?:[^@/]+@)?([A-Za-z0-9][A-Za-z0-9.-]*)(?::\d+)?/([\w.-]+)/([\w.-]+?)(?:\.git)?/?", url)
         or re.fullmatch(r"(?:[^@/:]+@)?([A-Za-z0-9][A-Za-z0-9.-]*):([\w.-]+)/([\w.-]+?)(?:\.git)?/?", url))
    return "/".join([m.group(1).lower(), m.group(2), m.group(3)]) if m else None


def _ship_origin(croot, act, need_gh, remote="origin"):
    """Before anything is sent: git must read and send through ONE origin URL, and (merge, `need_gh`) gh's
    `--repo` is that URL as git resolves it (`ls-remote --get-url`), refused when the configured URL names
    another repository (url.*.insteadOf). Returns gh's `<host>/<owner>/<name>` (need_gh) or ''. URLs are never
    printed (they may carry credentials)."""
    raw = _ship_git(croot, ["config", "--get-all", f"remote.{remote}.url"])
    urls = [u.strip() for u in raw.stdout.splitlines() if u.strip()] if raw.returncode == 0 else []
    if not urls:
        _ship_die(act, f"{croot} has no `{remote}` remote — nothing sent")
    if len(urls) > 1:
        _ship_die(act, f"{remote} has {len(urls)} `url` values (git pushes to every one, reads from the first) — "
                       f"nothing sent")
    pu = _ship_git(croot, ["config", "--get-all", f"remote.{remote}.pushurl"])
    if pu.returncode == 0 and pu.stdout.strip():
        _ship_die(act, f"remote.{remote}.pushurl is set, so git would push somewhere other than the {remote} it reads "
                       "— nothing sent")
    mir = _ship_git(croot, ["config", "--type=bool", "--get", f"remote.{remote}.mirror"])
    if mir.returncode == 0 and mir.stdout.strip() == "true":
        _ship_die(act, f"remote.{remote}.mirror is true, so a push would mirror every local ref to {remote} — nothing sent")
    got = _ship_git(croot, ["ls-remote", "--get-url", remote])
    res = got.stdout.strip() if got.returncode == 0 else ""
    push = _ship_git(croot, ["remote", "get-url", "--push", remote])
    if not res or push.returncode != 0 or push.stdout.strip() != res:
        _ship_die(act, f"{remote}'s push URL differs from the URL it is read from (url.*.pushInsteadOf) — nothing sent")
    if not need_gh:
        return ""
    want = _ship_url_repo(res)
    if not want:
        _ship_die(act, f"{remote}'s URL names no <host>/<owner>/<repo> for gh — nothing sent")
    conf = _ship_url_repo(urls[0])
    if conf != want:
        _ship_die(act, f"{remote} is configured as {conf or 'a non-<host>/<owner>/<repo> URL'} but git resolves it to "
                       f"{want} (url.*.insteadOf), so gh and git would act on different repositories — nothing sent")
    return want


def _ship_dry_run(croot, act, specs, remote="origin"):
    """`git push --dry-run --no-follow-tags <remote> <spec>` for each (label, refspec): push config or a pre-push
    policy that would block the real push (push.pushOption the server lacks, a hook) refuses before any send.
    The main refspec runs as the main push itself does (`main_push`)."""
    for what, spec in specs:
        d = _ship_git(croot, ["push", "--dry-run", "--no-follow-tags", remote, spec], _ship_net_s(),
                      main_push=spec.endswith(":refs/heads/main"))
        if d.returncode != 0:
            _ship_die(act, f"{what} push refused in a dry run ({_ship_tail(d)}) — nothing sent")


def _ship_remote_tag(croot, act, tag, remote="origin"):
    """Commit oid `refs/tags/<tag>` points at on `remote` (peeled), or None when absent."""
    r = _ship_git(croot, ["ls-remote", "--tags", remote], _ship_net_s())
    if r.returncode != 0:
        _ship_die(act, f"{remote} could not be read ({_ship_tail(r)}) — nothing sent")
    refs = dict((p[1], p[0]) for p in (ln.split() for ln in r.stdout.splitlines()) if len(p) == 2)
    return refs.get(f"refs/tags/{tag}^{{}}") or refs.get(f"refs/tags/{tag}")


def _ship_tail(r):
    """Last non-empty output line of a failed run, as a safe label."""
    lines = [ln for ln in ((r.stderr or "") + "\n" + (r.stdout or "")).splitlines() if ln.strip()]
    return safe_label(lines[-1].strip(), limit=160, ellipsis=True) if lines else f"exit {r.returncode}"


def _ship_decision(root, tid):
    """[(path, frontmatter)] of every ticket in a version folder whose id is `tid`."""
    prods = project_products(root)
    bases = [root / "docs" / p / "tickets" for p in prods] if prods else [root / "docs" / "tickets"]
    hits = []
    for base in bases:
        for vdir in sorted(base.glob("v*")) if base.is_dir() else []:
            if not (vdir.is_dir() and VERSION_ID_RE.fullmatch(vdir.name)):
                continue
            for p in sorted(vdir.glob("T-*.md")):
                try:
                    fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
                except OSError:
                    continue
                if (fm.get("id") if isinstance(fm.get("id"), str) else p.stem) == tid:
                    hits.append((p, fm))
    return hits


def _ship_entered(root, version_id):
    """(True, '') when `version_id` (the decision's folder version) has entered ship: po-state's stage is
    `ship` at that very version, or a wiki log line records that version's readiness skip itself —
    `<version> readiness N/A-skip` (log.md 2026-11-10 `v1.16.2 readiness N/A-skip`), `<version>` being the full
    version as ONE token (`home2/v1.2` for an added product, bare `v1.2` for the first). A line that only holds
    the version and some `N/A-skip` (a `security N/A-skip` inside `readiness v1.2:`, `define N/A-skip` of
    v1.2.1, `(v1.2 처럼)`), or another product's `x/v1.2`, does not count; else (False, log path)."""
    prods = project_products(root)
    pref, _bare = split_line_id(version_id)
    line = pref if (pref and prods and pref != prods[0]) else None
    stage, vid, _ = line_state(read_json(root / ".prdt" / "po-state.json"), line)
    if stage == "ship" and vid == version_id:
        return True, ""
    log = shared_docs_dir(root) / "wiki" / "log.md"
    vre = re.compile(r"(?<![\w.(/-])" + re.escape(version_id) + r"\s+readiness\s+N/A-skip(?![\w-])")
    try:
        text = log.read_text(encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    if any(vre.search(ln) for ln in text.splitlines()):
        return True, ""
    return False, docs_rel(root, log)


# ── T-1720 (T-1700 supersedes T-1511 X1): no public release in the middle of a version ──
# Mid-version = the decision's line has an open version at stage define or build. Then a release passes only
# as a patch-cycle hotfix — a fix built on main (in-build regression · emergency cherry-pick) that carries no
# work of the open round. Refused, with the three private alternatives (screen set T-1719 screen 3, option A):
# the open version itself before ship entry; a patch folder holding a record that ships open-version work early
# (the X1 `type: ops` slice record); a target carrying dev commits main lacks (dev is the round's residence —
# the v1.17 → v1.16.4 release of T-1440 · T-1508 was this shape). Version end (stage ship · its N/A-skip line)
# and post-close patches (stage idle · retro) are untouched.
MIDVERSION_ALTERNATIVES = ("install", "local", "staging")   # option A's order; a numbered pick (B) reuses it


def midversion_refusal(table, open_label, fact):
    """Option A: refusal · reason · the three alternatives, numbered · whom to tell · the fact behind it."""
    lines = [msg(table, "deploy.midversion.refused", version=open_label), msg(table, "deploy.midversion.why"),
             msg(table, "deploy.midversion.pick")]
    lines += [f"  {i}. {msg(table, 'deploy.midversion.alt.' + k)}" for i, k in enumerate(MIDVERSION_ALTERNATIVES, 1)]
    lines += [msg(table, "deploy.midversion.next"), fact]
    return "\n".join(lines)


def _ship_open_round(root, version_id):
    """(stage, open version id or None) of the line `version_id` belongs to; the id only while that line is
    mid-version (stage define or build)."""
    prods = project_products(root)
    pref, _bare = split_line_id(version_id)
    line = pref if (pref and prods and pref != prods[0]) else None
    stage, vid, _ = line_state(read_json(root / ".prdt" / "po-state.json"), line)
    return stage, (vid if stage in ("define", "build") and vid else None)


def _ship_same_version(a, b):
    (la, va), (lb, vb) = split_line_id(a), split_line_id(b)
    ca = _version_id_canon(va)
    return la == lb and ca is not None and ca == _version_id_canon(vb)


def _ship_early_record(path, open_vid):
    """Id of a `type: ops` ticket in the decision's own folder that ships open-version work early — a dep whose
    file sits in the open version's folder, or `prd_item: <open version>#…` (the T-1511 X1 record) — or None."""
    folder = path.parent
    open_dir = folder.parent / split_line_id(open_vid)[1]
    for p in sorted(folder.glob("T-*.md")):
        try:
            fm, _ = parse_frontmatter_text(p.read_text(encoding="utf-8"))
        except (OSError, UnicodeError):
            continue
        if fm.get("type") != "ops":
            continue
        rid = fm.get("id") if isinstance(fm.get("id"), str) else p.stem
        deps, _shape = index_list(fm.get("deps"))
        if any(isinstance(d, str) and TICKET_ID_RE.fullmatch(d) and (open_dir / f"{d}.md").is_file() for d in deps):
            return rid
        pi = fm.get("prd_item")
        m = PRD_ITEM_RE.match(pi.strip()) if isinstance(pi, str) else None
        if m and _ship_same_version(m.group(1), open_vid):
            return rid
    return None


def _ship_dev_commits(croot, oid, main_oid, dev_oids):
    """How many commits `oid` carries from dev that main lacks: per dev tip, the commits reachable from
    merge-base(oid, dev) and not from main. 0 when the target shares nothing with dev beyond main."""
    most = 0
    for d in dev_oids:
        mb = _ship_git(croot, ["merge-base", oid, d])
        base = mb.stdout.strip() if mb.returncode == 0 else ""
        if not base:
            continue
        r = _ship_git(croot, ["rev-list", "--count", base, *([f"^{main_oid}"] if main_oid else [])])
        n = r.stdout.strip() if r.returncode == 0 else ""
        if n.isdigit():
            most = max(most, int(n))
    return most


def _ship_first_parent_hotfix(croot, oid, main_oid, dev_oids):
    """True when `oid` is a commit built off main that dev took in through a merge before the release (patch-cycle
    orders the release first, then main → dev): none of its own commits (`oid ^main`) sits on a dev tip's
    first-parent line. A dev promotion's target lies on that line."""
    own = _ship_git(croot, ["rev-list", oid, *([f"^{main_oid}"] if main_oid else [])])
    mine = set(own.stdout.split()) if own.returncode == 0 else set()
    if not mine:
        return False
    for d in dev_oids:
        fp = _ship_git(croot, ["rev-list", "--first-parent", d, *([f"^{main_oid}"] if main_oid else [])])
        if fp.returncode != 0 or mine & set(fp.stdout.split()):
            return False
    return True


def _ship_file_patch_ids(croot, diff_text):
    """{sha: {patch-id per file}} over `diff_text` — `commit <sha>` header lines, each followed by its
    `diff --git` sections. One file's change keeps one id wherever it was copied (cherry-pick · rebase · squash ·
    a file checked out from dev): `git patch-id --stable` ignores line numbers and the commit around it."""
    chunks, cur, buf = [], None, []

    def flush():
        if cur and buf:
            chunks.append((cur, "".join(buf)))
    for ln in diff_text.splitlines(keepends=True):
        if ln.startswith("commit ") and len(ln.split()) == 2:
            flush(); cur, buf = ln.split()[1], []
        elif ln.startswith("diff --git "):
            flush(); buf = [ln]
        elif buf:
            buf.append(ln)
    flush()
    if not chunks:
        return {}
    feed = "".join(f"commit {i:040x}\n{body}" for i, (_sha, body) in enumerate(chunks))
    env = _scrubbed_git_env()
    env.pop("ALLOW_MAIN_PUSH", None)
    try:
        r = subprocess.run(["git", "-C", str(croot), "patch-id", "--stable"], env=env, input=feed,
                           capture_output=True, text=True, errors="replace", timeout=60)
    except (OSError, subprocess.SubprocessError):
        return {}
    out = {}
    for ln in r.stdout.splitlines() if r.returncode == 0 else []:
        parts = ln.split()
        if len(parts) == 2:
            out.setdefault(chunks[int(parts[1], 16)][0], set()).add(parts[0])
    return out


def _ship_dev_copies(croot, oid, main_oid, dev_oids):
    """Short shas of the target's own commits (`oid ^main`, merges left out) whose change copies dev work main
    lacks — a file's change equal to one dev commit's (cherry-pick -x · rebase --onto main) or to dev's whole
    change of that file since main (merge --squash · a file taken from dev). Reachability cannot see a copy;
    the patch id can. Empty when the target shares no change with dev's round."""
    excl = [f"^{main_oid}"] if main_oid else []
    fmt = ["--no-merges", "--no-renames", "--format=commit %H", "-p", "--no-color", "--no-ext-diff"]
    mine = _ship_git(croot, ["log", *fmt, oid, *excl], 60)
    if mine.returncode != 0:
        return []
    ours = _ship_file_patch_ids(croot, mine.stdout)
    theirs = set()
    for d in dev_oids:
        r = _ship_git(croot, ["log", *fmt, d, *excl, f"^{oid}"], 60)
        for ids in _ship_file_patch_ids(croot, r.stdout if r.returncode == 0 else "").values():
            theirs |= ids
        mb = _ship_git(croot, ["merge-base", main_oid or oid, d])
        base = mb.stdout.strip() if mb.returncode == 0 else ""
        if base and base != d:
            c = _ship_git(croot, ["diff", "--no-renames", "--no-color", "--no-ext-diff", base, d], 60)
            for ids in _ship_file_patch_ids(croot, f"commit {d}\n" + (c.stdout if c.returncode == 0 else "")).values():
                theirs |= ids
    seen = [ln for ln in (mine.stdout.splitlines()) if ln.startswith("commit ") and len(ln.split()) == 2]
    return [ln.split()[1][:8] for ln in seen if ours.get(ln.split()[1], set()) & theirs]


def _ship_log_hotfix(root, line):
    """Append the --hotfix record to the wiki log (patch-cycle's one-line record of a release outside the round)."""
    lp = shared_docs_dir(root) / "wiki" / "log.md"
    state_append(root, lp, line + "\n")
    note_docs_write(lp)
    return docs_rel(root, lp)


def _ship_remote_heads(croot, act, names, after=None, remote="origin"):
    """{name: oid} of `refs/heads/<name>` on origin (absent ones left out), read by `ls-remote` and fetched so
    each oid is a local commit object. Dies when origin cannot be read or moved while being read — "nothing
    sent", or, with `after` = (tid, what was sent), the post-send line of `_ship_after`."""
    def die(msg):
        if after:
            _ship_after(act, after[0], after[1], msg, remote=remote)
        _ship_die(act, f"{msg} — nothing sent")
    r = _ship_git(croot, ["ls-remote", "--heads", remote, *[f"refs/heads/{n}" for n in names]], _ship_net_s())
    if r.returncode != 0:
        die(f"{remote} could not be read ({_ship_tail(r)})")
    heads = {}
    for ln in r.stdout.splitlines():
        parts = ln.split()
        if len(parts) == 2 and parts[1] in {f"refs/heads/{n}" for n in names}:
            heads[parts[1][len("refs/heads/"):]] = parts[0]
    if heads:
        f = _ship_git(croot, ["fetch", "--no-tags", "--quiet", remote, *[f"refs/heads/{n}" for n in heads]],
                      _ship_net_s())
        if f.returncode != 0:
            die(f"fetch from {remote} failed ({_ship_tail(f)})")
    for n, oid in heads.items():
        if _ship_git(croot, ["cat-file", "-e", f"{oid}^{{commit}}"]).returncode != 0:
            die(f"{remote}/{n} moved while it was read ({oid[:8]} not fetched)")
    return heads


def _ship_tag(croot, act, tid, tag, commit, sent, remote="origin"):
    """Create the lightweight tag `tag` on `commit` (an existing local one must already point there) and push
    `<commit>:refs/tags/<tag>` to origin. `sent` names what already went out, for the failure line."""
    have = _ship_git(croot, ["rev-parse", "-q", "--verify", f"refs/tags/{tag}^{{commit}}"])
    if have.returncode == 0 and have.stdout.strip() != commit:
        _ship_after(act, tid, sent, f"local tag {tag} points at {have.stdout.strip()[:8]}, not main {commit[:8]}, "
                                    f"so no tag was sent (the tag is left as it is)", remote=remote)
    if have.returncode != 0:
        t = _ship_git(croot, ["tag", tag, commit])
        if t.returncode != 0:
            _ship_after(act, tid, sent, f"tag {tag} could not be created ({_ship_tail(t)}), so no tag was sent", remote=remote)
    p = _ship_git(croot, ["push", "--no-follow-tags", remote, f"{commit}:refs/tags/{tag}"], _ship_net_s())
    if p.returncode is None:
        _ship_unknown(act, tid, f"{sent}; tag {tag} push", p, remote)
    if p.returncode != 0:
        _ship_after(act, tid, sent, f"tag {tag} push refused ({_ship_tail(p)})", remote=remote)


# ── T-1581 slice 2: a Vercel product's deployment id (deploy design §2.1 「Vercel 배포 id 기록」 · 「`promote`」 ·
# 「Vercel 인증 확인」). The Vercel CLI reads its own login or VERCEL_TOKEN from the environment it inherits; prdt
# never passes --token and never reads that variable. Of vercel's output prdt keeps only exit codes and the ids of
# `vercel list --json` (shape read from Vercel CLI 56.4.1 dist/commands/list/index.js: {contextName, deployments:
# [{id, url, name, state, target, createdAt, buildingAt, ready, creator, meta}], pagination}); every other byte
# (user name, mail, team, URLs, errors) is discarded, never printed.
def _vercel_run(argv, cwd, timeout, want_out=False):
    """(exit code | None on timeout, stdout when `want_out`) of `vercel <argv>`; stderr always discarded."""
    exe = shutil.which("vercel")
    if not exe:
        return 127, ""
    try:
        r = subprocess.run([exe, *argv], cwd=str(cwd), stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           stdout=subprocess.PIPE if want_out else subprocess.DEVNULL, text=True, errors="replace",
                           timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, ""
    except (OSError, subprocess.SubprocessError):
        return 126, ""
    return r.returncode, (r.stdout or "") if want_out else ""


def _vercel_scope(vc):
    return ["--scope", vc["scope"]] if vc["scope"] else []


def _vercel_auth(act, vc, cwd):
    """Before anything is sent: the Vercel CLI is on PATH and logged in — `vercel whoami` exit code only
    (its output names the user, contracts §User identity). Refused with what the user sets, never a value."""
    who = f"team {vc['scope']} / project {vc['project']}" if vc["scope"] else f"project {vc['project']}"
    tail = ("Set one of: `vercel login` (once per machine) or the VERCEL_TOKEN environment variable in your own "
            f"shell,\nfor an account with access to {who} — nothing sent")
    if not shutil.which("vercel"):
        _ship_die(act, f"vercel (Vercel CLI) not found on PATH.\n{tail}")
    rc, _ = _vercel_run(["whoami", "--non-interactive", *_vercel_scope(vc)], cwd, _ship_net_s())
    if rc != 0:
        why = f"did not answer in {_ship_net_s():g}s" if rc is None else f"exited {rc}"
        _ship_die(act, f"Vercel CLI is not logged in on this machine (vercel whoami {why}).\n{tail}")


def _vercel_lookup(vc, sha, cwd):
    """(0, ids newest first) of the production deployments of `vc`'s project built from commit `sha`, or
    (status, None): an exit code, None (timed out) or "unreadable" (stdout is not the `--json` shape)."""
    rc, out = _vercel_run(["list", vc["project"], "--environment", "production", "--meta", f"githubCommitSha={sha}",
                           "--json", "--non-interactive", *_vercel_scope(vc)], cwd, _ship_net_s(), want_out=True)
    if rc != 0:
        return rc, None
    try:
        rows = json.loads(out).get("deployments")
    except (ValueError, AttributeError):
        rows = None
    if not isinstance(rows, list):
        return "unreadable", None
    hits = []
    for d in rows:
        if not isinstance(d, dict):
            continue
        i, meta, at = d.get("id"), d.get("meta"), d.get("createdAt")
        if isinstance(i, str) and VERCEL_DEPLOYMENT_RE.fullmatch(i) and d.get("target") == "production" \
                and isinstance(meta, dict) and meta.get("githubCommitSha") == sha:
            hits.append((at if isinstance(at, (int, float)) and not isinstance(at, bool) else 0, i))
    return 0, [i for _, i in sorted(hits, reverse=True)]


def _vercel_list_fail(vc, st):
    scope = f" (scope {vc['scope']})" if vc["scope"] else ""
    what = ("did not answer in time" if st is None else "printed output that is not `--json`"
            if st == "unreadable" else f"exited {st}")
    return f"vercel list for project {vc['project']}{scope} {what}"


def _vercel_wait_s():
    """How long a deploy waits for Vercel to show the production deployment: PRDT_DEPLOY_VERCEL_WAIT_S (s),
    default 300 (a Git-integration deployment takes a while to appear)."""
    try:
        v = float(os.environ.get("PRDT_DEPLOY_VERCEL_WAIT_S") or 300)
    except ValueError:
        return 300.0
    return v if 0 <= v < float("inf") else 300.0


def _vercel_find(vc, sha, cwd):
    """(0, newest production deployment id | None after the wait) or (failure status, None); looks every 10 s."""
    end = time.monotonic() + _vercel_wait_s()
    while True:
        st, ids = _vercel_lookup(vc, sha, cwd)
        if st != 0:
            return st, None
        if ids:
            return 0, ids[0]
        left = end - time.monotonic()
        if left <= 0:
            return 0, None
        time.sleep(min(10.0, left))


def _vercel_write_id(root, path, dep):
    """Write `vercel_deployment: <dep>` into the decision's frontmatter (after `target:`; an existing line is
    replaced) → the previous value or None. Every other byte stays."""
    text = path.read_text(encoding="utf-8")
    header, body = split_ticket_header_body(text)
    lines = header.split("\n")
    close = next((i for i in range(1, len(lines)) if lines[i].startswith("---")), len(lines))
    line, old = f"vercel_deployment: {dep}", None
    for i in range(1, close):
        if lines[i].startswith("vercel_deployment:"):
            old = lines[i][len("vercel_deployment:"):].strip()
            if old == dep:
                return old
            lines[i] = line
            break
    else:
        at = next((i + 1 for i in range(1, close) if lines[i].startswith("target:")), close)
        lines.insert(at, line)
    state_write(root, path, "\n".join(lines) + body, create_dirs=False)
    return old


def _vercel_record(root, tid, path, vc, cwd, commit):
    """After the tag (merge|push ⑥): record the production deployment Vercel made for main's `commit`. The deploy
    is done whatever happens here, so nothing exits non-zero; `promote` looks the id up again when it is missing."""
    again = f"`prdt deploy promote {tid}` looks it up again"
    st, dep = _vercel_find(vc, commit, cwd)
    if st != 0:
        print(f"{_vercel_list_fail(vc, st)} — `vercel_deployment` not written; {again}")
        return
    if not dep:
        print(f"Vercel production deployment for {commit[:8]} not found in {_vercel_wait_s():g}s — "
              f"`vercel_deployment` not written; {again}")
        return
    try:
        old = _vercel_write_id(root, path, dep)
    except (OSError, UnicodeError, StateLinkError) as e:
        print(f"vercel_deployment {dep} (main {commit[:8]}) could not be written to {docs_rel(root, path)} ({e}); {again}")
        return
    print(f"vercel_deployment: {dep} (main {commit[:8]})" + (f", was {old}" if old and old != dep else ""))


def cmd_deploy_promote(args):
    """`prdt deploy promote <T-NNN>` (T-1581, deploy design §2.1 「`promote`」 ①–⑦): promote, on a Vercel product,
    the production deployment that decision shipped — only while `<remote>/main` still holds its target tree.
    Run only after the user's consent in the session (it changes production); it is never that consent."""
    act = "promote"
    root = Path(require_root())
    if args.ref is not None or args.version is not None or args.at is not None:
        _ship_die(act, "takes only <T-NNN>, the deploy decision (--ref/--version/--at belong to `record`) — nothing sent")
    tid = args.product
    if not (isinstance(tid, str) and TICKET_ID_RE.fullmatch(tid)):
        _ship_die(act, f"usage: prdt deploy {act} <T-NNN> (the shipped `place: deploy` decision) — nothing sent")
    found = _ship_decision(root, tid)
    if not found:
        _ship_die(act, f"no ticket {tid} in a version folder — nothing sent")
    if len(found) > 1:
        _ship_die(act, f"{tid} is carried by {len(found)} files ({', '.join(docs_rel(root, p) for p, _ in found)}) — nothing sent")
    _tp, tperr = ticket_product(root, tid)   # T-1529: an id under two products is refused, never guessed
    if tperr:
        _ship_die(act, f"{tperr} — nothing sent")
    path, fm = found[0]
    dprod = deploy_decision_product(root, path)
    remote, rerr = deploy_remote(root, dprod)
    if rerr:
        _ship_die(act, f"{rerr} — nothing sent")
    dc = deploy_config(root, dprod)
    # ① a deploy decision with a target, of a Vercel product
    if fm.get("type") != "decision" or fm.get("place") != "deploy":
        _ship_die(act, f"{tid} is not a `type: decision` + `place: deploy` ticket — nothing sent")
    tgt = fm.get("target")
    if not (isinstance(tgt, str) and TARGET_HASH_RE.fullmatch(tgt.strip())):
        _ship_die(act, f"{tid} records no `target:` commit (7-40 hex) — nothing sent")
    tgt = tgt.strip()
    vc = dc["vercel"]
    if not vc:
        _ship_die(act, f"promote is for a Vercel product: no `deploy.vercel` in {dc['where']} — nothing sent")
    # ② already shipped: R1 reads its version tag on the deploy remote
    chk = place_target_check(root, tgt, only_ticket=tid)
    if chk["ok"]:
        _ship_die(act, f"{tid} has not shipped (tag {deploy_tag(root, chk['version'])} is not on {remote}); ship it "
                       f"with `prdt deploy merge|push {tid}` — nothing sent")
    if chk["missing"] != "used" or chk["ticket"] != tid:
        _ship_die(act, f"{chk['fact']} — nothing sent")
    version = chk["version"]
    prod, bare = split_line_id(version)
    croot = product_code_root(root, prod)
    oid, _why = _target_oid(croot, tgt)
    tree = _target_tree(croot, oid) if oid else None
    if not tree:
        _ship_die(act, f"{tid} target {tgt} is not one commit in {croot} — nothing sent")
    # ③ production content now: <remote>/main holds the target tree, so promoting its deployment changes nothing
    # the user confirmed
    mo = _ship_remote_heads(croot, act, ["main"], remote=remote).get("main")
    mtree = _target_tree(croot, mo) if mo else None
    if mtree != tree:
        _ship_die(act, f"{tid} targets {tree[:8]}, but {remote}/main holds {mtree[:8] if mtree else 'nothing'}; "
                       f"promoting it would put other content in production — open a new deploy decision (R1) — "
                       f"nothing sent")
    # ④ auth, presence only
    _vercel_auth(act, vc, croot)
    # ⑤ the id: recorded (checked again against Vercel) or looked up now and recorded
    rec = fm.get("vercel_deployment")
    if rec is not None:
        dep = rec.strip() if isinstance(rec, str) else ""
        if not VERCEL_DEPLOYMENT_RE.fullmatch(dep):
            _ship_die(act, f"{tid} `vercel_deployment:` {safe_label(str(rec))} is not a Vercel deployment id — nothing sent")
        st, ids = _vercel_lookup(vc, mo, croot)
        if st != 0:
            _ship_die(act, f"{_vercel_list_fail(vc, st)} — nothing sent")
        if dep not in ids:
            _ship_die(act, f"{tid} records vercel_deployment {dep}, which is not a production deployment of project "
                           f"{vc['project']} for main {mo[:8]} — nothing sent")
    else:
        st, dep = _vercel_find(vc, mo, croot)
        if st != 0:
            _ship_die(act, f"{_vercel_list_fail(vc, st)} — nothing sent")
        if not dep:
            _ship_die(act, f"no Vercel production deployment of project {vc['project']} for main {mo[:8]} found in "
                           f"{_vercel_wait_s():g}s — nothing sent")
        try:
            _vercel_write_id(root, path, dep)
        except (OSError, UnicodeError, StateLinkError) as e:
            _ship_die(act, f"could not write vercel_deployment {dep} to {docs_rel(root, path)} ({e}) — nothing sent")
        print(f"vercel_deployment: {dep} (main {mo[:8]})")
    # ⑥ promote that deployment (no --yes: a preview is never promoted; ⑤ found production ones only)
    t = max(_ship_net_s(), 240)
    rc, _ = _vercel_run(["promote", dep, "--non-interactive", *_vercel_scope(vc)], croot, t)
    if rc != 0:
        why = f"did not finish in {t:g}s" if rc is None else f"exited {rc}"
        _ship_die(act, f"vercel promote {why} — re-run `prdt deploy promote {tid}` (it checks again from the start)")
    # ⑦
    print(f"promoted {dep} ({tid}, main {mo[:8]})")
    print(f"Next: live-verify, then `prdt deploy record{'' if not prod else ' ' + prod} --version {bare}`")


def cmd_deploy_ship(args):
    """`prdt deploy merge|push <T-NNN>` — send the commit recorded on that closed `place: deploy` decision."""
    act = args.action
    root = Path(require_root())
    if args.ref is not None or args.version is not None or args.at is not None:
        _ship_die(act, "takes only <T-NNN>, the deploy decision (--ref/--version/--at belong to `record`) — nothing sent")
    tid = args.product
    if not (isinstance(tid, str) and TICKET_ID_RE.fullmatch(tid)):
        _ship_die(act, f"usage: prdt deploy {act} <T-NNN> (the closed `place: deploy` decision) — nothing sent")
    found = _ship_decision(root, tid)
    if not found:
        _ship_die(act, f"no ticket {tid} in a version folder — nothing sent")
    if len(found) > 1:
        _ship_die(act, f"{tid} is carried by {len(found)} files ({', '.join(docs_rel(root, p) for p, _ in found)}) — nothing sent")
    _tp, tperr = ticket_product(root, tid)   # T-1529: an id under two products is refused, never guessed
    if tperr:
        _ship_die(act, f"{tperr} — nothing sent")
    _path, fm = found[0]
    # T-1581: the decision's product → its deploy remote, resolved before anything else reads a remote
    dprod = deploy_decision_product(root, _path)
    remote, rerr = deploy_remote(root, dprod)
    if rerr:
        _ship_die(act, f"{rerr} — nothing sent")
    vc = deploy_config(root, dprod)["vercel"]   # T-1581: a Vercel product records its deployment id
    if fm.get("type") != "decision" or fm.get("place") != "deploy":
        _ship_die(act, f"{tid} is not a `type: decision` + `place: deploy` ticket — nothing sent")
    tgt = fm.get("target")
    if not (isinstance(tgt, str) and TARGET_HASH_RE.fullmatch(tgt.strip())):
        _ship_die(act, f"{tid} records no `target:` commit (7-40 hex) — nothing sent")
    tgt = tgt.strip()
    chk = place_target_check(root, tgt, only_ticket=tid)
    done = not chk["ok"] and chk["missing"] == "used" and chk["ticket"] == tid
    if not chk["ok"] and not done:
        _ship_die(act, f"{chk['fact']} — nothing sent")
    version = chk["version"]
    prod, bare = split_line_id(version)
    tag = deploy_tag(root, version)
    croot = product_code_root(root, prod)
    oid, _why = _target_oid(croot, tgt)
    tree = _target_tree(croot, oid) if oid else None
    rec = f"prdt deploy record{'' if not prod else ' ' + prod} --version {bare}"
    if done:
        # The version tag is on origin (R1: a used decision is refused). When the remote tag is on origin/main's
        # commit and that commit has the target tree, an earlier run's deploy completed (e.g. its tag push timed
        # out after landing): the refusal then says so and names the deploy-record step. Any other tag keeps
        # "open a new deploy decision".
        _ship_origin(croot, act, False, remote)
        mo = _ship_remote_heads(croot, act, ["main"], remote=remote).get("main")
        rt = _ship_remote_tag(croot, act, tag, remote)
        if not (tree and mo and rt == mo and _target_tree(croot, mo) == tree):
            _ship_die(act, f"{chk['fact']} — nothing sent")
        _ship_die(act, f"{tid} already shipped as tag {tag} on the remote — this deploy is complete (tag on "
                       f"{remote}/main {mo[:8]}, tree {tree[:8]}) — nothing sent\n"
                       f"Next: live-verify, then `{rec}`")
    hotfix, hotfix_line = bool(getattr(args, "hotfix", False)), None
    entered, log = _ship_entered(root, version)
    _stage, open_vid = _ship_open_round(root, version)
    patch_mid = bool(open_vid) and not _ship_same_version(version, open_vid)
    if open_vid:
        table = load_messages()

        def refuse(key, **kw):
            sys.exit(midversion_refusal(table, open_vid, msg(table, f"deploy.midversion.fact.{key}", tid=tid, **kw)))
        if not patch_mid:
            # the open version itself never ships mid-version — its own `readiness N/A-skip` line included
            # (QA grill of b0c0665f: that line let v1.17 · v1.17.0 out at build/define); its ship entry is stage ship
            refuse("open", version=version, stage=_stage)
        early = _ship_early_record(_path, open_vid) if patch_mid else None
        if early:
            refuse("record", version=version, open=open_vid, ops=early)
    if not entered:
        _ship_die(act, f"{version} has not entered ship: po-state stage is not `ship` at {version}, and {log} has "
                       f"no `{version} readiness N/A-skip` line — nothing sent")
    if not tree:
        _ship_die(act, f"{tid} target {tgt} is not one commit in {croot} — nothing sent")
    repo = _ship_origin(croot, act, act == "merge", remote)
    heads = _ship_remote_heads(croot, act, ["main"] if act == "push" and not patch_mid else ["main", "dev"],
                               remote=remote)
    mo = heads.get("main")
    if patch_mid:
        # T-1720: a patch built on main (hotfix) shares no commit with dev beyond main; a dev promotion does
        devs = [heads["dev"]] if heads.get("dev") else []
        ld = _ship_git(croot, ["rev-parse", "-q", "--verify", "refs/heads/dev^{commit}"])
        if ld.returncode == 0 and ld.stdout.strip() and ld.stdout.strip() not in devs:
            devs.append(ld.stdout.strip())
        n = _ship_dev_commits(croot, oid, mo, devs)
        if n and _ship_first_parent_hotfix(croot, oid, mo, devs):
            refuse("merged", target=oid[:8])
        if n:
            refuse("dev", target=oid[:8], remote=remote, n=n)
        # a copy of dev work (cherry-pick · squash · rebase) passes only as the declared emergency hotfix:
        # patch-cycle names that path (cherry-pick the fix from dev onto main) but no ticket key marks it
        copies = _ship_dev_copies(croot, oid, mo, devs)
        if copies and not hotfix:
            refuse("copy", target=oid[:8], remote=remote, n=len(copies), shas=", ".join(copies))
        if hotfix:
            hotfix_line = msg(table, "deploy.hotfix.log", date=datetime.now(timezone(timedelta(hours=9))).strftime(
                "%Y-%m-%d"), tid=tid, version=version, target=oid[:8], n=len(copies), shas=", ".join(copies) or "-",
                open=open_vid)
            print(msg(table, "deploy.hotfix.out", target=oid[:8], n=len(copies), shas=", ".join(copies) or "-"))
    resume = bool(mo) and _target_tree(croot, mo) == tree
    # The tag step puts <tag> on the commit main ends at, and accepts an existing local <tag> only there. Check
    # that same key here, before anything is sent, so a stray local tag never stops a run after main moved
    # (QA: a local tag on the dev commit has the target tree but is not the merge commit). A user's tag is
    # never moved or deleted by this command.
    final = mo if resume else (oid if act == "push" else None)
    have = _ship_git(croot, ["rev-parse", "-q", "--verify", f"refs/tags/{tag}^{{commit}}"])
    if have.returncode == 0 and have.stdout.strip() != final:
        why = (f"this run tags {final[:8]}" if final else
               "a PR merge makes a new commit, so an existing tag cannot be the one main ends at")
        _ship_die(act, f"local tag {tag} points at {have.stdout.strip()[:8]}; {why} — nothing sent "
                       f"(the tag is left as it is)")
    # Every refspec this run will send, dry-run first (before any gh call or real push). A merge's tag commit is
    # not made yet; the target stands in for it — the dry run tests config and policy, not the object.
    if act == "push" and not resume and mo and mo != oid \
            and _ship_git(croot, ["merge-base", "--is-ancestor", mo, oid]).returncode != 0:
        _ship_die(act, f"{remote}/main {mo[:8]} is not an ancestor of {tid}'s target {oid[:8]}; the push would not "
                       f"fast-forward — nothing sent")
    specs = [("tag " + tag, f"{final or oid}:refs/tags/{tag}")]
    if act == "push" and not resume:
        specs.insert(0, ("main", f"{oid}:refs/heads/main"))
    if vc:
        # T-1581: without Vercel auth and access no id can be recorded, so nothing is sent (design §2.1)
        _vercel_auth(act, vc, croot)
        st, _ids = _vercel_lookup(vc, oid, croot)
        if st != 0:
            _ship_die(act, f"{_vercel_list_fail(vc, st)} — check this machine's Vercel account has access to that "
                           f"team and project — nothing sent")
    _ship_dry_run(croot, act, specs, remote)
    if resume:
        # T-1563 resume: an earlier run landed main (merge or push) and stopped before its tag reached origin
        # (place_target_check above already refused once the tag is there, R1). main holds the target content,
        # so the one step left is the tag on main's commit — no main push, no gh call.
        main_now, how = mo, f"main {mo[:8]} already holds the target tree (resumed: tag only)"
    elif act == "push":
        p = _ship_git(croot, ["push", "--no-follow-tags", remote, f"{oid}:refs/heads/main"], _ship_net_s(),
                      main_push=True)
        if p.returncode is None:
            _ship_unknown(act, tid, "main push", p, remote)
        if p.returncode != 0:
            _ship_die(act, f"main push refused ({_ship_tail(p)}) — nothing sent")
        main_now, how = oid, f"pushed {oid[:8]} to main"
    else:
        do = heads.get("dev")
        if do != oid:
            _ship_die(act, f"{remote}/dev is {do[:8] if do else 'absent'}, not {tid}'s target {oid[:8]} — nothing sent")
        if not mo:
            _ship_die(act, f"{remote} has no main to merge into — nothing sent")
        if _ship_git(croot, ["merge-base", "--is-ancestor", mo, oid]).returncode != 0:
            _ship_die(act, f"{remote}/main {mo[:8]} is not an ancestor of {tid}'s target {oid[:8]}; the merge tree would "
                           f"differ from the target tree — nothing sent")
        gh = shutil.which("gh")
        if not gh:
            _ship_die(act, "gh (GitHub CLI) not found — nothing sent")
        # gh acts on `repo`, the repository git resolves origin to (_ship_origin above), never one named by
        # GH_REPO or a GIT_* variable
        gh_env = {k: v for k, v in os.environ.items()
                  if not k.startswith("GIT_") and k not in ("GH_REPO", "ALLOW_MAIN_PUSH")}

        def run_gh(a):
            t = _ship_net_s()
            try:
                return subprocess.run([gh, *a], cwd=str(croot), env=gh_env, capture_output=True, text=True,
                                      errors="replace", timeout=t, stdin=subprocess.DEVNULL)
            except subprocess.TimeoutExpired:
                return subprocess.CompletedProcess(a, None, "", f"timed out after {t:g}s")
            except (OSError, subprocess.SubprocessError) as e:
                return subprocess.CompletedProcess(a, 1, "", str(e))
        # dev is the residence branch and the PR's head. `gh pr merge` is run without --delete-branch, so gh
        # itself deletes nothing; but a repo with "automatically delete head branches" on would have GitHub
        # delete dev at merge. Refuse (fail closed when the setting cannot be read) rather than warn: a
        # deleted dev is noticed only after the deploy, and no warning can undo it.
        d = run_gh(["repo", "view", repo, "--json", "deleteBranchOnMerge"])
        try:
            autodel = json.loads(d.stdout).get("deleteBranchOnMerge") if d.returncode == 0 else None
        except (ValueError, AttributeError):
            autodel = None
        if autodel is not False:
            why = ("the repository deletes head branches on merge, so merging the dev→main PR would delete dev; "
                   "turn off \"Automatically delete head branches\" in the repository settings"
                   if autodel is True else f"the repository's delete-head-branch setting could not be read "
                                           f"({_ship_tail(d)})")
            _ship_die(act, f"{why} — nothing sent")
        r = run_gh(["pr", "list", "--base", "main", "--head", "dev", "--state", "open",
                    "--json", "number,headRefOid", "--limit", "100", f"--repo={repo}"])
        try:
            rows = json.loads(r.stdout) if r.returncode == 0 else None
        except ValueError:
            rows = None
        if not isinstance(rows, list):
            _ship_die(act, f"gh pr list failed ({_ship_tail(r)}) — nothing sent")
        nums = [x.get("number") for x in rows if isinstance(x, dict) and x.get("headRefOid") == oid
                and isinstance(x.get("number"), int) and not isinstance(x.get("number"), bool)]
        if len(nums) != 1:
            _ship_die(act, f"{len(nums)} open dev→main pull requests have head {oid[:8]} (one needed) — nothing sent")
        n = nums[0]
        m = run_gh(["pr", "merge", str(n), "--merge", "--match-head-commit", oid, f"--repo={repo}"])
        if m.returncode is None:
            _ship_unknown(act, tid, f"gh pr merge #{n}", m, remote)
        if m.returncode != 0:
            _ship_die(act, f"gh pr merge #{n} refused ({_ship_tail(m)}) — nothing sent")
        # the PR may have been retargeted between the list and the merge: the base is what gh says it merged into
        v = run_gh(["pr", "view", str(n), "--json", "baseRefName", f"--repo={repo}"])
        try:
            base = json.loads(v.stdout).get("baseRefName") if v.returncode == 0 else None
        except (ValueError, AttributeError):
            base = None
        sent = (f"PR #{n} merged into {safe_label(base)}" if isinstance(base, str) and base.strip()
                else f"PR #{n} merged (base branch not read: {_ship_tail(v)})")
        main_now = _ship_remote_heads(croot, act, ["main"], after=(tid, sent), remote=remote).get("main")
        if not main_now or _target_tree(croot, main_now) != tree:
            got = _target_tree(croot, main_now) if main_now else None
            _ship_after(act, tid, sent, f"{remote}/main {main_now[:8] if main_now else 'absent'} has tree "
                                        f"{got[:8] if got else '?'}, not {tid}'s target tree {tree[:8]}, so no tag "
                                        f"was sent", resumes=False, remote=remote)
        how = f"merged PR #{n} (main {main_now[:8]})"
    _ship_tag(croot, act, tid, tag, main_now, f"{how}", remote)
    print(f"{tid}: {version} shipped — {how}, tree {tree[:8]}; tag {tag} on {main_now[:8]} pushed")
    if vc:
        _vercel_record(root, tid, _path, vc, croot, main_now)
    if hotfix_line:
        try:
            print(f"{_ship_log_hotfix(root, hotfix_line)}: {hotfix_line}")
        except OSError as e:
            sys.exit(msg(load_messages(), "deploy.hotfix.logfail", act=act, tid=tid,
                         err=safe_label(str(e), limit=120, ellipsis=True), line=hotfix_line))
    print(f"Next: live-verify, then `{rec}`")
