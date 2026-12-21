#!/usr/bin/env bash
# prdt — worktree guard (T-779) + track-record guard (T-834). Registered (hook-manifest.json) on PreToolUse,
# matcher `Edit|Write|MultiEdit|NotebookEdit|Bash`, and on PostToolUse, matcher `Bash` (the CLOSE WATCH,
# T-1634); exercised directly by test/scripts/worktree-guard-hook.test.ts · effect-check.test.ts spawning it.
#
# WHY (2026-09-28, T-601): a developer dispatched with `[ctx].worktree` =
# tracks/T-601 wrote code/packages/core/scripts/prdt (+112) and install.sh (+6)
# in the SHARED code checkout while QA was grilling that same checkout. A
# worker's cwd is the session root, so a `code/…` path lands in the shared
# checkout. The dispatch gate (T-775) only checks at dispatch time; this hook
# checks every write.
#
# RULE: a `prdt-developer` / `prdt-qa` worker whose OWN dispatch prompt carried
# `[ctx].worktree` (naming a checkout other than the shared one) is denied an
# Edit / Write / MultiEdit / NotebookEdit whose target — and a Bash command
# whose recognisable write target — resolves under the shared code checkout
# and outside its worktree. Everything else is silent: its worktree, the
# scratchpad, the meta tree (docs/…, outside code/), a worker with no
# `[ctx].worktree`, the main session, every other persona.
#
# WHICH WORKTREE (T-780): the event's own `agent_id` names this worker. Its
#   worktree is read from, in order:
#   1. the worker's OWN transcript first record (its prompt, byte-identical to
#      the parent's Agent `input.prompt`) — keyed by agent_id, so no pairing
#      question arises at all;
#   2. its run/dispatches marker `checkout`, ONLY when `pairing` = "confirmed".
#   An unconfirmed marker may hold a SIBLING's [ctx] (T-780: FIFO swaps two
#   same-persona starts), and the worker transcript file is created ~2 s after
#   the worker starts — so inside that window the worktree is UNKNOWN and the
#   hook fails OPEN (silent). Decision, not an accident: a deny built on a
#   sibling's [ctx] would name the wrong worktree to a worker that may have
#   none, while the window closes on its own (every later call re-checks) and
#   the incident class (an edit minutes into the task) is never inside it.
#
# SHARED CHECKOUT: `<root>/<.prdt/config.json code.dir>` (root = the outermost
#   ancestor holding `.prdt/po-state.json`, walked from the worktree, else the
#   cwd — same rule as prdt-post-dispatch.sh). No `code.dir` (legacy layout:
#   code root == meta root) → the root itself, minus `docs/`, `.prdt/` and
#   `tracks/` — the meta files a worker legitimately writes and the tracks
#   that sit outside the checkout in the split layout.
#   T-1609: plus each added product's own code repository (`products[].code.dir`,
#   one per repo as the CLI's `product_code_repos` judges it, T-1529) — the
#   worker's own worktree excepted, so a worktree that IS one product's checkout
#   still cannot write another's.
#
# BASH (best effort — "the writes the hook can recognise"): a command is split
#   into simple commands on `;` `&&` `||` `|` `&` and newlines (heredoc bodies
#   dropped, comments stripped quote-aware — a `#` only opens one at a word
#   boundary, matching real bash) and each is judged by shape: redirect
#   targets (`>` `>>` `&>` `N>`, but not inside `[[ … ]]`, where `>`/`<` are
#   string comparisons), `tee` files, `sed -i` / `perl -i` files, `cp` `mv`
#   `install` `ln` `rsync` destinations (last operand, or `-t DIR`) — `mv`
#   also checks its SOURCE operand(s), since removing a file from the shared
#   checkout is itself a write — `rm` `rmdir` `mkdir` `touch` `truncate`
#   `unlink` `chmod` `chown` operands, `find … -delete`'s search path(s),
#   `dd of=`, `curl -o`/`--output`, a mutating `git` subcommand run in the
#   shared checkout (`-C DIR` / `--work-tree DIR` or the effective cwd),
#   `tar`'s `-C`/`--directory` destination (only in an extract/append mode —
#   `x`/`r`/`u`/`A` or `--extract`/`--get`/`--append`/`--update`/
#   `--concatenate`/`--catenate`; a plain `-c` create is a read of that
#   directory, left silent like `cat`; options are walked with their values,
#   so the old-style bundle `tar xf f.tar -C DIR` / `tar -C DIR xf f.tar` and
#   `--directory=DIR` count — T-834 fix2), `patch`'s `-d`/`--directory` and
#   `unzip`'s `-d DIR` / `-dDIR` destination, `install -d DIR…` operands
#   (created like `mkdir`), and `npm`'s `--prefix` destination (T-786:
#   F5). `eval`'s body recurses like `bash -c` (T-786: F5). `cd`, `pushd`/
#   `popd` and a `( … )` subshell (scoped: a `cd` inside one does not leak
#   out) move the effective cwd — a bare `cd` (no operand) goes to `$HOME`,
#   matching real bash (T-786: code review #3 — it used to leave the
#   effective cwd unchanged, which could land a later relative path back
#   inside the checkout and false-deny it); `bash -c`/`sh -c`/`zsh -c` recurse
#   into their script argument (capped at 4 levels); `xargs CMD …` is
#   unwrapped like a prefix so a literal target on xargs's OWN command line
#   is seen. A path spelled `$PWD/…` / `${PWD}/…` resolves against the
#   effective cwd. Paths differing only in case are folded before comparing,
#   but only where `sys.platform == "darwin"` (APFS default: case-
#   insensitive) — never on a case-sensitive filesystem, to avoid a false
#   deny there.
#   Still NOT recognised — accepted gaps: an interpreter writing a file from
#   inside its own source (python -c, node -e); a target reaching `xargs` or
#   `find -exec` only via stdin / found paths, never literal on the command
#   line; a `case … esac` pattern boundary is not specially parsed; a target
#   STARTING WITH an unresolved `$VAR` (any variable other than `$PWD`/
#   `${PWD}`) or a command substitution (`$(…)` or backtick) is left unknown
#   rather than guessed, since that leading segment is what decides which
#   directory the path resolves under — guessed as a plain relative path, it
#   could resolve to the wrong directory entirely and false-deny a legacy-
#   layout write that never touches the checkout (T-786: code review #3,
#   `$TMPDIR/x` · `$S/x`) — unless the SAME command assigned it first
#   (`T=~/.prdt/run/tracks; rm -rf "$T"` · `export T=…`; scoped to its
#   `( … )` subshell, dropped by `unset`; a prefix `T=… cmd` never sets it):
#   then the assigned value is spliced in and judged (T-910). A wrapper
#   (sudo, doas, nice, env, timeout, caffeinate, stdbuf, time, exec, nohup,
#   setsid, command, builtin) is stripped with its flags AND their values
#   (`nice -n 5 rm` · `sudo -u me rm` · `timeout 5 rm`) — T-910; this covers
#   both rules. A reference elsewhere in the path (`code/$f`)
#   still resolves literally, unchanged. Backtick substitution is one more
#   shape this gap covers, not parsed.
#
# TRACK RECORDS (T-834): a second rule in the same hook, for EVERY worker
#   persona (`prdt-developer` / `prdt-qa` / `prdt-designer`), with or without
#   `[ctx].worktree`: no write, move or delete under $PRDT_HOME/run/tracks/ —
#   the "cut from main" records `prdt track open --base main` writes (T-833),
#   whose deletion or forgery to `base=dev` turns a refused bare `land` into a
#   silent merge to dev. The same target shapes as above are judged (Edit/
#   Write/MultiEdit/NotebookEdit paths; Bash redirects, tee, cp/mv/rm/…,
#   sed -i, find -delete, bash -c / bash <<EOF bodies); a target spelled
#   `$PRDT_HOME/…` / `${PRDT_HOME}/…` / `$HOME/…` / `~/…` is expanded here
#   (unlike other variables, these are known); a REMOVAL of a directory
#   inside $PRDT_HOME that holds the records (`rm -rf ~/.prdt/run`) is denied
#   too, and so is a copy/extract DESTINATION that holds them (`cp -R x
#   ~/.prdt/run/`, rsync, ditto, `tar -C`, `unzip -d`). A `{a,b}` list is
#   expanded and each alternative judged; a glob target (`*` `?` `[…]`) is
#   denied when its literal part sits under $PRDT_HOME/run or it can match
#   run/tracks (or, for a removal/destination, an ancestor inside
#   $PRDT_HOME: `rm -rf ~/.prdt/r*`). `bash`/`sh`/`zsh`/`dash`/`ksh` with a
#   `-c` alone or combined (`-lc`, `-ec`) recurse, and a wrapper is matched
#   by basename (`/usr/bin/env bash -c`) (T-834 grill A/C/D).
#   Beyond the T-779 shapes, two more are denied for this directory only:
#   an interpreter (python/node/perl/ruby/…) whose inline program — `-c`/`-e`
#   argument, heredoc body, here-string — names it, and a worker's own
#   `prdt track open|merge|drop` (and its `land` alias through v1.16; PO
#   commands; `review` stays allowed). A
#   real reassignment of PRDT_HOME / HOME — a prefix on the SAME command
#   (`PRDT_HOME=… prdt track …`, `env PRDT_HOME=…`; it reaches that child,
#   not its own `$VAR` arguments), `export X=…`, or a bare `X=…` statement
#   (scoped to its `( … )` subshell); never text inside `echo …` or a
#   comment (T-834 grill B) — is judged against the value it assigns: the real
#   one is still denied, a sandbox one (QA reproductions) is silent, an
#   unresolvable one (`$S/prdt`) is unknown → silent. Reads (cat, ls, jq, a
#   cp FROM the directory) are never denied. Still NOT recognised: a script
#   FILE that writes it (`python3 x.py`), a path built so that no literal
#   spelling of it appears, a target reached via stdin/xargs/find -exec.
#   What a bare `land` does if a record is changed anyway: `prdt` treats a
#   record with a repeated key as untrusted (refuses); a deleted or
#   well-formed `base=dev` record still lands to dev (main never moves).
#
# RUNTIME ROOT (T-1173 rule 5): EVERY session, not only workers. A write
#   target (the same shapes as above) under $PRDT_HOME is denied — the main
#   session keeps the PO's direct carve-outs overrides/ and wiki/ (not
#   wiki/feedback.md); any subagent (prdt worker, general-purpose, Explore,
#   Plan, fork) has none. `prdt …` CLI calls name no target and pass, so the
#   CLI's own writes (settings, feedback, inbox, resource, track) are never
#   blocked. A prdt worker is also denied a project wiki write
#   (docs/*/wiki/**, docs/wiki/** legacy) — its notes travel in memory_notes[].
#   Accepted gaps: as above, plus a target spelled only through a symlink to
#   the root or a glob whose literal text never names `.prdt`.
#   A non-worker event reaches python only when its text holds `.prdt`,
#   `PRDT_HOME`, the PRDT_HOME value, or a deploy word (rule 3).
#
# DEPLOY (T-1173 rule 3 → T-1564, deploy design §2.2 · I3): EVERY session, inside a prdt project. Every
#   deploy-shaped Bash command (see deploy_shape: push to main · tag push · --all/--mirror · gh pr merge ·
#   vercel/netlify prod · a merge into a checked-out main · `prdt deploy merge|push|promote`) is denied at any
#   stage, except ONE shape: the whole input is `prdt deploy merge|push|promote <T-NNN>` alone — no env prefix,
#   no other command, no redirect, no wrapper (standalone_deploy); beside <T-NNN>, in any position and each once,
#   only the flags the CLI's DEPLOY_ACTION_FLAGS lists for that action and its parser declares store_true
#   (`--hotfix` on merge|push, T-1844 — table and parser actions read from the CLI, never copied here; a
#   parser that cannot be read admits no flag; a hotfix's ship entry is the same `_ship_entered` check the
#   command runs, hotfix or not). The guard never computes what a
#   command ships; `prdt deploy` sends the `target:` commit of that closed `place: deploy` decision and
#   checks the decision itself. For that one shape the guard checks ship entry of the DECISION FOLDER's
#   version (not po-state's): po-state stage `ship` at that version, or a `<version> readiness N/A-skip`
#   wiki log line — read with the CLI's own `_ship_decision` · `deploy_decision_product` · `_ship_entered`
#   (the product is the decision's `docs/<product>/` folder, never read from the command — T-1597 = A);
#   no CLI with `prdt deploy` → open (nothing can ship); the check failing — no single decision `<T-NNN>`, a
#   `deploy` config the CLI refuses (an added product's unusable `code.dir` included), a read error — → denied
#   naming it (T-1529: it used to open, leaving only the command's own refusal). A caller's
#   `ALLOW_MAIN_PUSH=…` prefix is never the standalone shape, so it is denied; `prdt deploy push` sets it
#   on its own main push only (T-1581), past this guard. A reading command passes: the shape's words followed by `-h`/`--help` only, or a
#   git push dry run. A git exec option's value (`--upload-pack` · `--receive-pack` · `--exec`, `-u` of
#   ls-remote/fetch/clone/pull) is read as a shell command. Also read as commands (T-1564 dev2, PO: the
#   shapes an agent writes by habit): `$( … )` and backtick bodies, quoted or not, nested quotes included;
#   `<( … )`; `find -exec`; `xargs CMD` (its input read as `main`); what a producer prints into a shell
#   (`echo … | bash`, `bash < <(…)`, `source <(…)`, `bash -c "$(…)"`, `eval "$(…)"`); `gh -R o/r pr merge`;
#   `gh api -X PUT …/pulls/N/merge`; a deploy word split by quotes, a backslash or an empty expansion
#   (`git pu''sh`, `p${U}ush`). r4 (QA qa2): `env -S`/`--split-string` read as env's own words; a git config
#   set in the input (`-c`, `--config-env`, GIT_CONFIG_KEY_n, `git config [set|--add] k v`) of an `alias.<x>`
#   that pushes or names main, `remote.<r>.push` onto main, `remote.<r>.mirror` → denied, a `!` alias body is
#   read as a command, a non-`!` alias set in the input expands; `gh api` writes to `repos/o/r/git/refs/heads/main`,
#   `repos/o/r/merges`, a `git/refs` create of main, a graphql merge/ref mutation. Accepted gaps — deliberate
#   hiding, left to the second layer (deploy design §2.2: org pre-push policy, branch protection,
#   `prdt deploy record` · doctor after the fact): a push inside a script file, a shell alias or a git alias
#   already in a config file, a config file edited as a file, a `-c` config that runs a program, a branch name reached
#   only through a value (`$B`, `$'main'`, `"$(echo main)"`, a `for` loop variable), an interpreter
#   (`python3 -c 'os.system(…)'`), an unlisted runner (`watch`, `script`, `busybox`), `pu$''sh`.
#
# BUILD ENTRY (T-1497): EVERY session. A Write/Edit/MultiEdit of
#   `.prdt/po-state.json` that moves a stage (top-level or `products.<p>`) into `build` for a
#   non-patch version is denied unless `prdt tickets check-place --place build-entry` finds the
#   version's closed `place: build-entry` decision (a patch `v<N>.<m>.<p>` is not gated; a write that
#   keeps stage and version is not an entry). A Bash write of po-state is an accepted gap. The matcher is
#   the CLI's; no CLI, or an old one, → open; a CLI that runs but gives no result (non-JSON exit, a bad
#   product key) → denied naming it (T-1529), as is a `prdt deploy` whose ship-entry check cannot pass. (The T-1497 deploy-decision half is gone: only `prdt deploy`
#   ships, and it checks its decision by `target:` tree itself — `prdt deploy record` reads the same
#   decision by origin/main's tree, T-1565; neither goes through `check-place --version`.)
#
# EFFECT CHECK (T-1440): EVERY session. A Write/Edit/MultiEdit that moves a ticket
#   (`docs/**/tickets/**/<ID>.md` of the project) from any status to `status: done` — judged on the file
#   AFTER the write, like BUILD ENTRY — is denied when the ticket's own commits changed discipline, an
#   agent stub, a hook script, a CLI `[prdt …]` line or a project override and its `evidence` lacks a
#   valid `- replay: …` / `- effect not shown: … · user 「…」` line (E2 · E4 · E5 · E6). The judge is the
#   CLI's (`prdt tickets effect-check --gate`, the reader `tickets fmt --check` and doctor share). A ticket
#   created before the frame landing (2026-09-24) is skipped; a ticket already `done` is not a close.
#   Fails OPEN with a `[prdt effect check] … not checked` additionalContext line when the CLI, git or the
#   ticket cannot be read: a wrong refusal would block the PO from closing ordinary work. No CLI at all →
#   silent. T-1634: the gate also refuses a close whose `outcome` is empty (the `fmt --check` rule, judged
#   by the same CLI call). A Bash write is judged by the CLOSE WATCH below, not here.
#   T-1527: a machine override (~/.prdt/overrides/**, no git) is in scope through a record instead of a commit:
#   a main-session Write/Edit/MultiEdit of a file there, or a Bash call whose command names `overrides`, calls
#   `prdt tickets effect-check --override-pre` (Write/Edit: one row with the bytes before; Bash: a capture under
#   run/override-watch/), and the close watch calls `--override-post` for that Bash call before judging tickets
#   (a row per file the call changed). Rows (run/override-changes.json) name the open tickets the current turn
#   names; the gate reads them as class `machine override`. Accepted gaps: the installer's `_override-defaults`
#   lines, a Bash write whose command never names `overrides`, a session with no project root.
#   Cost: a pending capture costs a bash glob + `-nt` tests per Bash call; python runs only when an override file is
#   newer than the capture (captures are not deleted by the prefilter, so a parallel call still running is not cut
#   short). Accepted fail-open / race gaps: a landed Edit whose file another writer changes before any later record
#   write or gate sees it is never confirmed (missed refusal); a read-only Bash call is charged when another writer
#   changes the very file it names during the call; a parallel call's PostToolUse may consume a capture of a call
#   still running. Kept: an add-then-remove Edit is charged (the PO can write `effect not shown`).
#   Helpers sit ABOVE `if tool != "Bash":` — that branch exits before later definitions run.
#
# CLOSE WATCH (T-1634): EVERY session, PostToolUse · matcher `Bash` (its own manifest entry). A Bash call can
#   write a ticket by any route (sed -i, python, a heredoc, mv/cp over the file, a CLI); parsing the command
#   cannot see python's or sed's intent, so the watch judges the FILES, not the command: after the call, each
#   ticket file (`docs/**/tickets/**/<ID>.md` of the project) whose ctime is newer than the last snapshot is
#   read; one whose status is now `done` and was not (snapshot by path, else by id — a move keeps its status)
#   goes through the same `prdt tickets effect-check --gate` as an Edit close. A deny → the file is re-read and
#   only its `status:` line is put back to its last-known value (a `closed:` line the same call added goes too;
#   a line another session appended meanwhile stays) and the call is answered with `decision: block` carrying
#   the Edit path's refusal text. Never judged (a git operation, not a hand close): a file the snapshot never
#   knew (neither path nor id — a merge or checkout bringing it in, recorded only) and, when the Bash command
#   runs git or `prdt meta` (a coarse word check: it only narrows the exemption), a file whose bytes equal its
#   blob in HEAD or the index of the repo holding it (meta repo, else the repo around docs/) — a hand re-close
#   back to the committed bytes runs no git and is judged (QA d-v117-t1634-qa2). Symlinked docs/ and version
#   dirs are followed (find -L; os.walk followlinks, each real dir once, so a loop ends). No CLI → the
#   snapshot is still written, a close goes unjudged with one notice per session. Last-known = the watch's own
#   snapshot ($PRDT_HOME/run/close-watch/<root with / → %>.json, {status: {path: status}, closed: [paths with a
#   `closed:` line]}; its mtime = the start of the scan that wrote it). Not git or index.db: docs/ is in no git work tree the hook can diff live (meta.git commits
#   at stage boundaries) and index.db changes only on `prdt index`, so both lag Edit closes and would re-judge
#   or miss them. Fork-0 cost per Bash call: a bash walk to the project root + one `find -cnewer` (~13 ms on
#   1.8k tickets); python only when a ticket changed. Accepted gaps: the very first Bash call of a project on
#   a machine (no snapshot yet → it becomes the baseline, nothing judged); a new ticket file written already
#   done; a hand close staged or committed in the same Bash call (it then equals the index / HEAD); a Bash write outside the session's
#   project root (CLAUDE_PROJECT_DIR / the hook's cwd); a file whose ctime was forced back.
#
# SHIPPED FOLDER (T-1566, deploy design §3.1 · I5): EVERY session. A version folder
#   `docs/[<product>/]tickets/<v>/` is shipped when that product's DEPLOY.md `deployed.version` (written only
#   by `prdt deploy record`, from the shipped deploy decision — T-1565) is `<v>` or newer. A Write that creates
#   a new ticket file there, and a `git mv` / `mv` whose destination is that folder or a file in it, are denied;
#   a rename inside the same folder, an edit of a ticket already there (a redeploy appends to its `ops` ticket)
#   and every write to an open folder pass. Accepted gaps: `cp`, a redirect, `prdt tickets new`, an
#   interpreter writing the file.
#
# CLAUDE SETTINGS (T-1439, user 「1775A」): EVERY session, the PO included. A write, move, removal, link or copy-in
#   (the shapes above, plus `ln` naming one as its SOURCE and a file or tree copied INTO a directory) whose real path
#   is a Claude Code settings file is denied: any `.claude/settings.json` · `settings.local.json`,
#   `$CLAUDE_CONFIG_DIR/settings*.json`, the managed dirs `/Library/Application Support/ClaudeCode/` ·
#   `/etc/claude-code/` and the MDM plist `com.anthropic.claudecode`. An interpreter's inline program naming one
#   with a write verb is denied too. A tmp-dir file no session root (event cwd, CLAUDE_PROJECT_DIR) reaches stays
#   writable (QA scratch). install.sh writes ~/.claude/settings.json itself and is never a target here.
#   QA grill on 72d7c3be: matched without case (pre-route too); a hard link (`link`, `ln`, `cp -l|-al|--link`,
#   `rsync --link-dest`) from a settings file or a dir holding one; a write to a file sharing a known settings
#   file's inode; a target filled in at run time (`{}` from xargs / find -exec, `$1`, a `for` / `read` variable,
#   `$( … )`) while the command names a settings path literally; osascript `do shell script`; `curl -o` bundles,
#   wget; an editor (vim/ex/ed …) opening one; `git checkout|restore` naming one; `patch` / `git apply` whose
#   diff names one; `tar -x` / `unzip` / downloads into a `.claude` dir. Accepted gaps: contracts/runtime-writes.md
#   §Hook switch — known limits.
#
# Fails OPEN everywhere: python3 missing, unparsable JSON, no project, an
# unreadable config — exit 0, no output.

set +e
LC_ALL=C
IFS= read -r -d '' EV 2>/dev/null
[ -n "$EV" ] || exit 0

# T-1634 CLOSE WATCH: a PostToolUse event never takes the PreToolUse routing below. The project root is the
# OUTERMOST dir holding .prdt/po-state.json above CLAUDE_PROJECT_DIR (else the hook's cwd) — the python
# find_root rule, walked in bash (no fork). No snapshot yet → python builds the baseline; a snapshot no ticket
# file is newer than (ctime, so a rename or `cp -p` over a ticket counts) → nothing to judge. The event rides
# fd 3, not the environment: a PostToolUse payload carries the whole Bash output.
CW_SNAP=""
case "$EV" in
  *'"hook_event_name":"PostToolUse"'*|*'"hook_event_name": "PostToolUse"'*)
    cw_root=""
    for cw_d in "$CLAUDE_PROJECT_DIR" "$PWD"; do
      case "$cw_d" in /*) ;; *) continue ;; esac
      while [ -n "$cw_d" ] && [ "$cw_d" != / ]; do
        [ -f "$cw_d/.prdt/po-state.json" ] && cw_root=$cw_d
        cw_d=${cw_d%/*}
      done
      [ -n "$cw_root" ] && break
    done
    [ -n "$cw_root" ] && [ -d "$cw_root/docs" ] || exit 0
    CW_SNAP="${PRDT_HOME:-$HOME/.prdt}/run/close-watch/${cw_root//\//%}.json"
    # T-1527: a Bash call whose COMMAND names `overrides` (tool_input, never tool_response: a log that prints the
    # word starts no python), or a session holding a pending capture (a call that exited non-zero gets no
    # PostToolUse) → python consumes the capture before the close watch
    cw_hit=""
    case "$EV" in *'"tool_input"'*overrides*'"tool_response"'*) cw_hit=1 ;; esac
    if [ -z "$cw_hit" ]; then
      cw_sid=${EV#*'"session_id":'}; cw_sid=${cw_sid#' '}; cw_sid=${cw_sid#'"'}; cw_sid=${cw_sid%%'"'*}
      cw_sid=${cw_sid//[^A-Za-z0-9_.-]/_}
      cw_h="${PRDT_HOME:-$HOME/.prdt}"
      for cw_f in "$cw_h/run/override-watch/${cw_sid:0:120}"-*.json; do
        [ -f "$cw_f" ] || continue
        # captures stay on disk until python consumes them; python runs only when an override file is newer
        for cw_o in "$cw_h"/overrides/*.md "$cw_h"/overrides/playbooks/*.md; do
          [ -f "$cw_o" ] && [ "$cw_o" -nt "$cw_f" ] && { cw_hit=1; break; }
        done
        [ -n "$cw_hit" ] && break
      done
    fi
    if [ -z "$cw_hit" ] && [ -f "$CW_SNAP" ]; then
      cw_hit=$(find -L "$cw_root/docs" -path '*/tickets/*' -name '*.md' -cnewer "$CW_SNAP" -print -quit 2>/dev/null)
      [ -n "$cw_hit" ] || exit 0
    fi
    ;;
esac

# fork-0 pre-filter: a worker persona's event always goes on; any other event
# (main session, non-prdt subagent) only when its text could name the runtime
# root (T-1173 rule 5) or a deploy command (T-1173 rule 3).
# The deploy words (rule 3 judges Bash commands only) route a Bash event on; in a
# Write/Edit body they are prose and stay in the pre-filter.
route=0
[ -n "$CW_SNAP" ] && route=1
case "$EV" in
  *'"agent_type":"prdt-developer"'*|*'"agent_type": "prdt-developer"'*|*'"agent_type":"prdt-qa"'*|*'"agent_type": "prdt-qa"'*) route=1 ;;
  *'"agent_type":"prdt-designer"'*|*'"agent_type": "prdt-designer"'*) route=1 ;;
  *.prdt*|*PRDT_HOME*) route=1 ;;
esac
if [ "$route" = 0 ]; then
  case "$EV" in
    *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
      # T-1564: bash joins a word split by quotes, a backslash, a backtick or an empty expansion (`git pu''sh`,
      # `ver"c"el`, `mer\ge`, `p${U}ush`), so a split deploy word never shows as text. Any such split — one or
      # two quote chars (JSON `\"` · `\\`) between letters, or a `$` right after a letter — routes on too; the
      # parser decides. A glob, not a substitution: bash `${EV//…/}` is quadratic (6 KB input → 1.4 s), a sed
      # fork ~80 ms, routing every Bash event to python ~110 ms. Measured: a routed-off event costs the same as
      # before (median ~30-40 ms whole hook); an event these globs route on (`don't`) pays python (~145 ms).
      case "$EV" in
        *push*|*merge*|*vercel*|*netlify*|*deploy*) route=1 ;;
        *git/refs*|*[Aa][Ll][Ii][Aa][Ss].*|*GIT_CONFIG_*|*config-env*) route=1 ;;   # T-1564 r4: gh api ref write · git alias
        *[Mm][Ii][Rr][Rr][Oo][Rr]*) route=1 ;;   # T-1564 r5: `git config remote.<r>.mirror` carries no push word
        *[A-Za-z][\'\`][A-Za-z]*|*[A-Za-z][\'\`][\'\`][A-Za-z]*) route=1 ;;
        *[A-Za-z]\\[\"\\][A-Za-z]*|*[A-Za-z]\\[\"\\]\\[\"\\][A-Za-z]*) route=1 ;;
        *[A-Za-z]\$[A-Za-z_{\(\'\\]*) route=1 ;;
      esac ;;
  esac
fi
# T-1768 #71: a `git add|commit` reaches python only when it can name a meta file — the nearest `.prdt/config.json`
# (cwd upward) sits beside `.prdt/meta.git`, and the command text holds one of its `meta.allowlist` entries, or the
# cwd is inside one, or a `cd`/`pushd` moves it. Read without a fork (line reads to the list's end); a plain `git commit -m …` and
# `git add src/…` stay off python. Accepted gaps: `git -C <dir>` / an absolute path into ANOTHER project's root,
# a relative operand that reaches an entry without spelling it (`-C docs/p add tickets/x`).
if [ "$route" = 0 ]; then
  case "$EV" in
    *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
      case "$EV" in *git*\ add*|*git*\ commit*|*git*\ stage*)
        mc_c=${EV#*'"command":'}; mc_c=${mc_c%%'","'*}; mc_c=${mc_c%%'", "'*}; mc_c=${mc_c%%'"},"'*}; mc_c=${mc_c%%'"}, "'*}
        mc_cwd=${EV#*'"cwd":'}; mc_cwd=${mc_cwd:0:2048}; mc_cwd=${mc_cwd#' '}; mc_cwd=${mc_cwd#\"}; mc_cwd=${mc_cwd%%\"*}
        mc_c=${mc_c:0:4096}; mc_c=${mc_c//\/.\//\/}; mc_c=${mc_c//\/\//\/}   # `docs/./p` · `docs//p` as one path
        mc_d=$mc_cwd; mc_root=""
        while [ -n "$mc_d" ] && [ "$mc_d" != / ]; do
          [ -f "$mc_d/.prdt/config.json" ] && { mc_root=$mc_d; break; }
          mc_d=${mc_d%/*}
        done
        if [ -n "$mc_root" ] && [ -d "$mc_root/.prdt/meta.git" ]; then
          # Line reads up to the allowlist's `]` (it sits near the top of the tooling-written config): no fork, and
          # not the whole 190 KB file — `read -d ''` over it cost ~+60 ms, a `$(sed …)` fork ~+7 ms (measured T-1768).
          # Not within the first 200 lines → the sed fork.
          mc_cfg=""; mc_in=""; mc_n=0
          while IFS= read -r mc_l || [ -n "$mc_l" ]; do
            if [ -z "$mc_in" ]; then
              case "$mc_l" in *'"allowlist"'*) mc_in=1 ;; *) mc_n=$((mc_n + 1)); [ "$mc_n" -ge 200 ] && break; continue ;; esac
            fi
            mc_cfg=$mc_cfg$mc_l
            case "$mc_l" in *']'*) break ;; esac
          done < "$mc_root/.prdt/config.json"
          [ -z "$mc_in" ] && [ "$mc_n" -ge 200 ] && mc_cfg=$(sed -n '/"allowlist"/,/]/{p;/]/q;}' "$mc_root/.prdt/config.json" 2>/dev/null)
          mc_al=${mc_cfg#*'"allowlist"'}
          if [ "$mc_al" != "$mc_cfg" ]; then
            mc_al=${mc_al#*[}; mc_al=${mc_al%%]*}
            case "$mc_c" in *'cd '*|*pushd*) route=1 ;; esac
            set -f; IFS='"'; shopt -s nocasematch   # APFS: `Docs/P` names the same entry
            for mc_e in $mc_al; do
              mc_e=${mc_e%/}
              case "$mc_e" in ""|*[!A-Za-z0-9._/-]*) continue ;; esac
              case "$mc_c" in *"$mc_e"*) route=1; break ;; esac
              case "$mc_cwd/" in "$mc_root/$mc_e/"*) route=1; break ;; esac
            done
            IFS=$' \t\n'; set +f; shopt -u nocasematch
          fi
        fi ;;
      esac ;;
  esac
fi
# T-1440: a write whose target is a ticket file (`…/tickets/…/<ID>.md`) may be a close (the effect check):
# routed on the PATH, never on the payload text — a close spelled `status: "done"` · `status:done` · an Edit
# carrying only the word change holds no fixed text to match. Python re-checks the path and decides from the
# post-write frontmatter with the CLI's own parser.
if [ "$route" = 0 ]; then
  case "$EV" in
    *'"file_path":'*'/tickets/'*'.md"'*) route=1 ;;
    *'"file_path":'*'render.mjs"'*) route=1 ;;   # T-1768 #18: python reads the basename and the post-edit text
  esac
fi
# T-1566: a move that may land a ticket in a shipped version folder (`git mv` · `mv` naming a tickets path or
# a version folder) — Python decides from the operands and DEPLOY.md.
if [ "$route" = 0 ]; then
  case "$EV" in
    *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
      case "$EV" in *mv*) case "$EV" in *tickets*|*v[0-9]*) route=1 ;; esac ;; esac ;;
  esac
fi
# T-1439: a Claude Code settings file (`.claude/settings*.json`, $CLAUDE_CONFIG_DIR, the managed dirs). Matched
# without case (APFS: `.Claude/Settings.Local.json` is the same file). A Write/Edit routes on its file_path alone
# (never the content): a settings name, a symlink (or a symlinked dir) — the link's own name need not say
# `settings` — or a hard link (`-ef`: same inode as a known settings file). A Bash input routes on a settings
# word, a hard-link copy (`cp -l`, `--link-dest`), a `>` target sharing a known settings file's inode, or
# `.claude` unless it is one plain read (`cat .claude/commands/x.md`: no operator, a reader first). Python
# decides; the rest starts no python (measured: docs in the T-1439 commit).
if [ "$route" = 0 ]; then
  # a path is short: cut to 2 KB before any `%%` (bash 3.2 suffix removal over a 20 KB Write body costs ~ms)
  sg_cwd=${EV#*'"cwd":'}; sg_cwd=${sg_cwd:0:2048}; sg_cwd=${sg_cwd#' '}; sg_cwd=${sg_cwd#\"}; sg_cwd=${sg_cwd%%\"*}
  sg_known=()
  for sg_d in "$sg_cwd/.claude" "$CLAUDE_PROJECT_DIR/.claude" "$HOME/.claude" "$CLAUDE_CONFIG_DIR"; do
    case "$sg_d" in /*) sg_known+=("$sg_d/settings.json" "$sg_d/settings.local.json") ;; esac
  done
  sg_same() {   # $1 names the same file as a known settings file (hard link, symlink, case variant)
    local k
    for k in "${sg_known[@]}"; do [ "$1" -ef "$k" ] && return 0; done
    return 1
  }
  shopt -s nocasematch
  case "$EV" in
    *'"tool_name":"Bash"'*|*'"tool_name": "Bash"'*)
      # the command's JSON text only — never transcript_path (`~/.claude/projects/…`, in every event) or cwd. An
      # unescaped `","` · `", "` · `"},"` · `"}, "` cannot fall inside a JSON string (its second quote would be
      # escaped), so the cut never shortens the command; the last two end tool_input when `command` is its last
      # key (the real order then has `"tool_use_id"` next — QA 9588acfb: left on, it glued onto the last word).
      sg_c=${EV#*'"command":'}; sg_c=${sg_c%%'","'*}; sg_c=${sg_c%%'", "'*}; sg_c=${sg_c%%'"},"'*}
      sg_c=${sg_c%%'"}, "'*}; sg_c=${sg_c%$'\n'}; sg_c=${sg_c%'"}}'}
      case "$sg_c" in
        *settings*|*claudecode*|*claude-code*|*--link*) route=1 ;;
        *$'\xc5\xbf'*|*'\u017'[fF]*) route=1 ;;   # U+017F ſ: APFS folds it to s (`ſettings.json`)
        *cp\ *-[A-Za-z]*l*) route=1 ;;
        *patch*|*git\ apply*|*git\ am\ *) route=1 ;;   # the diff (a file) names the settings path
        *.claude*)
          sg_p=${sg_c#' '}; sg_p=${sg_p#\"}
          case "$sg_p" in
            *[\\\>\<\$\`\*\?\[\{\;\&\|\(]*) route=1 ;;
            cat\ *|ls|ls\ *|head\ *|tail\ *|grep\ *|wc\ *|jq\ *|stat\ *|diff\ *|du\ *|mkdir\ *|echo\ *|test\ *|realpath\ *|readlink\ *) ;;
            *) route=1 ;;
          esac ;;
      esac
      if [ "$route" = 0 ] && [ -n "$CLAUDE_CONFIG_DIR" ]; then
        case "$sg_c" in *"$CLAUDE_CONFIG_DIR"*) route=1 ;; esac
      fi
      # every word naming an existing file with a known settings file's inode (a hard link or symlink made
      # earlier: `> h.json`, `tee h.json`, `cp x h.json`, `dd of=h.json`, `f=h.json`) — one stat each, no fork.
      # A relative word is tried against the cwd and the last `cd` dir; `h\ l.json` joins its two words.
      if [ "$route" = 0 ]; then
        set -f; sg_n=0; sg_base=$sg_cwd; sg_cd=""; sg_acc=""
        sg_try() {   # $1 a word (after an operator, or before one: `f=d/h.json;`): a hard link → 0; a `cd` dir → base
          local w=${1#*=}
          case "$w" in "~/"*) w=$HOME/${w#\~/} ;; /*) ;; ""|-*) return 1 ;; *) w=$sg_base/$w ;; esac
          if [ -n "$sg_cd" ]; then sg_cd=""; [ -d "$w" ] && sg_base=$w; return 1; fi
          [ -f "$w" ] && sg_same "$w" && return 0
          [ "$sg_base" != "$sg_cwd" ] || return 1
          case "$w" in "$sg_base"/*) w=$sg_cwd/${w#"$sg_base"/}; [ -f "$w" ] && sg_same "$w" && return 0 ;; esac
          return 1
        }
        for sg_w in $sg_c; do   # per word, never `${sg_c//…}` over the whole input (quadratic, see above)
          sg_n=$((sg_n + 1)); [ "$sg_n" -gt 64 ] && break
          [ -n "$sg_acc" ] && { sg_w="$sg_acc $sg_w"; sg_acc=""; }
          case "$sg_w" in *'\\') sg_acc=${sg_w%'\\'}; continue ;; esac   # JSON `\\` + space: an escaped space
          sg_w=${sg_w//\\\"/}; sg_w=${sg_w//[\'\"\}\)]/}
          sg_h=${sg_w%%[\;\&\|]*}; sg_w=${sg_w##*[\;\&\|\<\>\(]}
          case "$sg_w" in cd|pushd) sg_cd=1; continue ;; esac
          sg_try "$sg_w" && { route=1; break; }
          [ "$sg_h" != "$sg_w" ] && sg_try "$sg_h" && { route=1; break; }
        done
        # a quoted name holding a space (`> "d/h l.json"`): the pieces between quotes, those with a space only
        case "$route$sg_c" in 0*[\'\"]*\ *)
          IFS=\'\"; sg_n=0
          for sg_w in $sg_c; do
            sg_n=$((sg_n + 1)); [ "$sg_n" -gt 64 ] && break
            sg_w=${sg_w%\\}   # JSON `\"` leaves its backslash on the piece before
            case "$sg_w" in *\ *) ;; *) continue ;; esac
            case "$sg_w" in "~/"*) sg_w=$HOME/${sg_w#\~/} ;; /*) ;; *) sg_w=$sg_base/$sg_w ;; esac
            [ -f "$sg_w" ] && sg_same "$sg_w" && { route=1; break; }
          done
          IFS=$' \t\n' ;;
        esac
        set +f
      fi ;;
    *'"file_path":'*|*'"notebook_path":'*)
      case "$EV" in *'"file_path":'*) sg_fp=${EV#*'"file_path":'} ;; *) sg_fp=${EV#*'"notebook_path":'} ;; esac
      sg_fp=${sg_fp:0:2048}; sg_fp=${sg_fp#' '}; sg_fp=${sg_fp#\"}; sg_fp=${sg_fp%%\"*}
      case "$sg_fp" in
        *settings*.json|*managed-settings*|*claudecode*|*claude-code*|*\\*|*$'\xc5\xbf'*) route=1 ;;   # ſ: see Bash
        "~/"*) sg_fp=$HOME/${sg_fp#\~/} ;;
        /*) ;;
        *) sg_fp=$sg_cwd/$sg_fp ;;
      esac
      if [ "$route" = 0 ]; then
        case "$sg_fp" in /*) { [ -L "$sg_fp" ] || [ -L "${sg_fp%/*}" ] || sg_same "$sg_fp"; } && route=1 ;; esac
      fi ;;
  esac
  shopt -u nocasematch
fi
if [ "$route" = 0 ]; then
  [ -n "$PRDT_HOME" ] || exit 0
  case "$EV" in *"$PRDT_HOME"*) ;; *) exit 0 ;; esac
fi
command -v python3 >/dev/null 2>&1 || exit 0

EVJ=$EV
if [ -n "$CW_SNAP" ]; then
  exec 3<<<"$EV"
  EVJ=""
fi
WG_HOOK_DIR=${BASH_SOURCE[0]%/*}
[ "$WG_HOOK_DIR" = "${BASH_SOURCE[0]}" ] && WG_HOOK_DIR=.
PRDT_WG_HOOKS="$WG_HOOK_DIR" PRDT_CW_ROOT="$cw_root" PRDT_CW_SNAP="$CW_SNAP" PRDT_EVENT_JSON="$EVJ" python3 -I - <<'PYEOF'
import fnmatch, glob, hashlib, json, os, re, shlex, shutil, subprocess, sys

def out_open():
    sys.exit(0)


WORKERS = ("prdt-developer", "prdt-qa", "prdt-designer")

CW_SNAP = os.environ.get("PRDT_CW_SNAP", "")   # T-1634: set only for a PostToolUse event (the close watch)
try:
    if CW_SNAP:
        with os.fdopen(3, encoding="utf-8", errors="replace") as _f:
            ev = json.loads(_f.read())
    else:
        ev = json.loads(os.environ.get("PRDT_EVENT_JSON", ""))
except Exception:
    out_open()
if not isinstance(ev, dict):
    out_open()

# Structural: only TOP-LEVEL members identify the worker (a forged key nested
# in tool_input passed the bash pre-filter, never this).
atype, aid = ev.get("agent_type"), ev.get("agent_id")
# T-1173: who is acting. A worker persona keeps every rule below; any other
# subagent (general-purpose, Explore, Plan, a fork — anything carrying an
# agent_id or an agent_type) gets rule 5 with no carve-out; the main session
# gets rule 5 with the PO's carve-outs, and rule 3. The main session carries NO
# agent_id and an agent_type that is absent or `prdt-po` (measured with a real
# `claude -p --agent` session: PreToolUse = {agent_type: <agent>, no agent_id});
# any other agent_type is a subagent.
is_worker = atype in WORKERS and isinstance(aid, str) and bool(aid) and "/" not in aid
if atype in WORKERS and not is_worker:
    out_open()
is_main = "agent_id" not in ev and atype in (None, "prdt-po")
tool = ev.get("tool_name")
tin = ev.get("tool_input") if isinstance(ev.get("tool_input"), dict) else {}
if tool not in ("Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"):
    out_open()
cwd = ev.get("cwd") if isinstance(ev.get("cwd"), str) and ev.get("cwd").startswith("/") else None

prdt_home = os.environ.get("PRDT_HOME") or os.path.expanduser("~/.prdt")
real_home = os.environ.get("HOME") or os.path.expanduser("~")
# T-834: the track records `prdt track open` writes (T-833). Every worker
# persona is guarded here, with or without [ctx].worktree.
tracks_abs = os.path.realpath(os.path.join(prdt_home, "run", "tracks"))
prdt_home_abs = os.path.realpath(prdt_home)
# Only the shared-checkout rule (T-779) needs a worktree; it covers dev/qa.
guard_co = is_worker and atype in ("prdt-developer", "prdt-qa") and not CW_SNAP   # the close watch needs no worktree


# ---- shared ctx_reader.py (generated from scripts/hooks/shared/ctx_reader.py: edit there, then run splice.py) ----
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
# ---- end shared ctx_reader.py ----


def find_root(start):
    d = os.path.realpath(start) if start else None
    root = None
    while d and d != "/":
        if os.path.isfile(os.path.join(d, ".prdt", "po-state.json")):
            root = d
        up = os.path.dirname(d)
        if up == d:
            break
        d = up
    return root


_OWN = []


def own_dispatch():
    """(marker-or-None, known, ctx-dict-or-None) for this worker — its `[ctx]` read from, in order, its own
    transcript first record (keyed by agent_id) and the run/dispatches marker's transcript. A marker is returned
    only when it names this agent_id; the caller trusts its fields only when `pairing` = "confirmed"."""
    if _OWN:
        return _OWN[0]
    marker = None
    try:
        mp = os.path.join(prdt_home, "run", "dispatches", hashlib.sha256(aid.encode("utf-8")).hexdigest() + ".json")
        with open(mp, encoding="utf-8") as f:
            m = json.load(f)
        if isinstance(m, dict) and m.get("agent_id") == aid:
            marker = m
    except Exception:
        pass
    cands = []
    own = agent_transcript(ev.get("transcript_path"), aid, ev.get("session_id"))
    if own is not None:
        cands.append(own)
    if marker and isinstance(marker.get("transcript"), str):
        cands.append(marker["transcript"])
    known, obj = False, None
    for c in cands:
        p = first_prompt(c)
        if p is not None:
            known, obj = ctx_line(p)
            if known:
                break
    _OWN.append((marker, known, obj))
    return _OWN[0]


def own_dispatch_id():
    """T-1768 #47: this worker's `[ctx].dispatch_id`, or None when unknown."""
    marker, known, obj = own_dispatch()
    if known:
        d = obj.get("dispatch_id")
    elif marker and marker.get("pairing") == "confirmed":
        d = marker.get("dispatch_id")
    else:
        return None
    return d.strip() if isinstance(d, str) and d.strip() and "/" not in d else None


def resolve_checkout():
    """(wt_abs, code_abs, root, legacy) for the T-779 rule, or None."""
    marker, known, obj = own_dispatch()
    wt = None
    if known:
        w = obj.get("worktree")
        wt = w.strip() if isinstance(w, str) and w.strip() else None
    # 2. a CONFIRMED marker only
    if not known and marker and marker.get("pairing") == "confirmed" and isinstance(marker.get("checkout"), str):
        known, wt = True, (None if marker["checkout"].strip() in ("", "code") else marker["checkout"].strip())
    if not known or wt is None or wt == "code":
        return None
    root = None
    if wt.startswith("/"):
        root = find_root(wt)
    if not root and cwd:
        root = find_root(cwd)
    if not root and marker and isinstance(marker.get("project_root"), str):
        root = find_root(marker["project_root"])
    if not root:
        return None
    wt_abs = os.path.realpath(wt if wt.startswith("/") else os.path.join(root, wt))
    code_dir = None
    try:
        with open(os.path.join(root, ".prdt", "config.json"), encoding="utf-8") as f:
            cd_ = ((json.load(f) or {}).get("code") or {}).get("dir")
        if isinstance(cd_, str) and cd_.strip() and not cd_.startswith("/") and ".." not in cd_.split("/"):
            code_dir = cd_.strip().rstrip("/")
    except Exception:
        pass
    code_abs = os.path.realpath(os.path.join(root, code_dir)) if code_dir else root
    # its "worktree" IS the first product's checkout: that one is not guarded (`checkouts()`), an added
    # product's own repository still is (T-1609)
    return wt_abs, code_abs, root, code_abs == root


wt_abs = code_abs = root = None
legacy = False
if guard_co:
    _co = resolve_checkout()
    if _co is None:
        guard_co = False
    else:
        wt_abs, code_abs, root, legacy = _co


def under(p, d):
    return p == d or p.startswith(d.rstrip("/") + "/")


# T-783: APFS (the default macOS volume format) is case-insensitive, so
# `.../Code/x` and `.../code/x` name the same on-disk file even though
# os.path.realpath (pure string resolution, no filesystem case lookup)
# leaves their case untouched — fold before comparing on this platform only,
# so a case-sensitive filesystem elsewhere in CI is never over-matched.
IS_DARWIN = sys.platform == "darwin"


def fold(p):
    # T-1439: APFS lookup is also normalization-insensitive and folds by full Unicode case folding (measured
    # 2026-12-10: `ſettings.json` opens `settings.json`, `straße` opens `strasse`) — casefold over NFD, not lower()
    if not IS_DARWIN:
        return p
    if p.isascii():
        return p.lower()
    import unicodedata
    return unicodedata.normalize("NFD", unicodedata.normalize("NFD", p).casefold())


def under_ci(p, d):
    return under(fold(p), fold(d))


def expand_pwd(path, base):
    """A literal `$PWD/…` / `${PWD}/…` prefix, as bash would expand it (T-783)."""
    for pre in ("${PWD}", "$PWD"):
        if path == pre or path.startswith(pre + "/"):
            return (base or "") + path[len(pre):]
    return path


def has_unresolved_ref(path):
    """T-786 (code review #3): a target STARTING WITH a `$VAR` other than
    `$PWD`/`${PWD}`, or a command substitution (`$(…)` / backtick) — the
    segment that decides which directory the path resolves under is itself
    unknown. Guessing there — joining it as a plain relative path against the
    effective cwd — can land it inside the shared checkout by accident (in
    the legacy layout, code_abs == root, so almost any relative-looking text
    resolves "under" it) and false-deny a write that never touches the
    checkout at all (`$TMPDIR/x`, `$S/x`). Unknown, so left silent — an
    accepted gap, not a guess. A reference elsewhere in the path (`code/$f`)
    names an interior segment only, not the directory it resolves under, so
    it stays on the existing (literal-path) handling."""
    for pre in ("${PWD}", "$PWD"):
        if path == pre or path.startswith(pre + "/"):
            return False
    return path.startswith("$") or path.startswith("`")


_COS = []


def checkouts():
    """T-1609: every guarded shared checkout, deepest first — the first product's `code_abs`, plus each added
    product's own code repository when `.prdt/config.json` gives one a `code.dir`, read by the CLI's
    `product_code_repos` (T-1529: one entry per repo — checkout · git common dir · deploy destination; a
    `code.dir` the CLI refuses is left out). The worker's own worktree is never one of them. No added
    `code.dir`, or no usable CLI → the first product's only (the CLI is not loaded then)."""
    if _COS:
        return _COS[0]
    cos = [code_abs]
    try:
        with open(os.path.join(root, ".prdt", "config.json"), encoding="utf-8") as f:
            cfg = json.load(f) or {}
        ents = cfg.get("products" if "products" in cfg or "lines" not in cfg else "lines")
        added = any(isinstance(e, dict) and isinstance(e.get("code"), dict) and e["code"].get("dir")
                    for e in (ents if isinstance(ents, list) else []))
    except Exception:
        added = False
    mod = _cli_module() if added else None
    if mod is not None and callable(getattr(mod, "product_code_repos", None)):
        try:
            from pathlib import Path
            for _p, c in mod.product_code_repos(Path(root)):
                cos.append(os.path.realpath(str(c)))
        except Exception:
            pass
    out = []
    for c in sorted(dict.fromkeys(cos), key=len, reverse=True):
        if not any(fold(c) == fold(x) for x in out) and fold(c) != fold(wt_abs):
            out.append(c)
    _COS.append(out)
    return out


def shared_co(rp):
    """The guarded shared checkout real path `rp` sits in, else None (`rp` inside the worktree, or one of the
    legacy layout's meta folders `docs/` `.prdt/` `tracks/`)."""
    if under_ci(rp, wt_abs):
        return None
    for c in checkouts():
        if under_ci(rp, c):
            if c == root and any(under_ci(rp, os.path.join(root, x)) for x in ("docs", ".prdt", "tracks")):
                return None
            return c
    return None


def shared(path, base):
    """The realpath of `path` if it is a guarded shared-checkout path, else None."""
    if not guard_co or not isinstance(path, str) or not path:
        return None
    if has_unresolved_ref(path):
        return None
    path = os.path.expanduser(expand_pwd(path, base))
    if not path.startswith("/"):
        if not base:
            return None
        path = os.path.join(base, path)
    rp = os.path.realpath(path)
    return rp if shared_co(rp) else None


# ── T-834: the track records ─────────────────────────────────────────────────
# `env` = what this command does to PRDT_HOME / HOME before using them:
#   {"PRDT_HOME": value-or-None, "HOME": value-or-None} — a key absent means
#   "not reassigned" (the hook's own environment applies); None means
#   "reassigned to something this hook cannot resolve" (unknown → silent).
ENV0 = {}


def _resolve_literal(val, env, base):
    """An assignment value / path prefix as bash would see it, or None."""
    if val is None:
        return None
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        val = val[1:-1]
    h = env.get("HOME", real_home) if "HOME" in env else real_home
    for pre in ("${HOME}", "$HOME"):
        if val == pre or val.startswith(pre + "/"):
            if h is None:
                return None
            val = h + val[len(pre):]
            break
    if val == "~" or val.startswith("~/"):
        if h is None:
            return None
        val = h + val[1:]
    if "$" in val or "`" in val or not val:
        return None
    if not val.startswith("/"):
        if not base:
            return None
        val = os.path.join(base, val)
    return val


def eff_prdt_home(env):
    """The PRDT_HOME this command's `prdt` would use, or None when unknown."""
    if "PRDT_HOME" in env:
        return env["PRDT_HOME"]
    if os.environ.get("PRDT_HOME"):
        return prdt_home
    if "HOME" in env:
        return None if env["HOME"] is None else os.path.join(env["HOME"], ".prdt")
    return prdt_home


def same_home(env):
    h = eff_prdt_home(env)
    return h is not None and fold(os.path.realpath(h)) == fold(prdt_home_abs)


run_abs = os.path.realpath(os.path.join(prdt_home, "run"))
GLOB_CH = "*?[{"
MAX_BRACE = 64


def brace_expand(s):
    """bash brace expansion of `{a,b}` lists (T-834 grill [A]); a `{x..y}`
    range or an unbalanced brace is left as-is (judged as a glob later)."""
    out, todo = [], [s]
    while todo and len(out) + len(todo) <= MAX_BRACE:
        cur = todo.pop(0)
        found = False
        for i, c in enumerate(cur):
            if c != "{":
                continue
            depth, commas, j = 0, [], i
            while j < len(cur):
                if cur[j] == "{":
                    depth += 1
                elif cur[j] == "}":
                    depth -= 1
                    if depth == 0:
                        break
                elif cur[j] == "," and depth == 1:
                    commas.append(j)
                j += 1
            if j < len(cur) and commas:
                parts, k = [], i + 1
                for cm in commas + [j]:
                    parts.append(cur[k:cm])
                    k = cm + 1
                todo.extend(cur[:i] + p + cur[j + 1:] for p in parts)
                found = True
                break
        if not found:
            out.append(cur)
    return out + todo


def glob_reaches(pat, ancestor):
    """Can the absolute glob `pat` (`*` `?` `[…]` per component, as bash
    matches them) name run/tracks or something inside it — or, when
    `ancestor`, a directory inside $PRDT_HOME that holds it?"""
    import fnmatch
    pc = [c for c in fold(pat).split("/") if c]
    tc = [c for c in fold(tracks_abs).split("/") if c]
    hc = [c for c in fold(prdt_home_abs).split("/") if c]
    n = min(len(pc), len(tc))
    if not all(fnmatch.fnmatchcase(tc[i], pc[i]) for i in range(n)):
        return False
    if len(pc) >= len(tc):
        return True
    return ancestor and tc[:len(hc)] == hc and len(pc) >= len(hc)


def tracks_target(path, base, env, removal=False):
    """realpath of `path` if it names the track records (or, for a removal /
    a copy-or-extract destination, a directory inside $PRDT_HOME that holds
    them), else None. A `{a,b}` list is expanded and each alternative judged;
    a glob is denied when it sits under $PRDT_HOME/run or can match the
    records (T-834 grill [A])."""
    if not isinstance(path, str) or not path:
        return None
    for alt in brace_expand(path):
        rp = _tracks_target1(alt, base, env, removal)
        if rp:
            return rp
    return None


def _tracks_target1(path, base, env, removal):
    r = _resolve_target(path, base, env)
    if r is None:
        return None
    if r[0] == "glob":
        _k, lit, pat = r
        if under_ci(lit, run_abs) or glob_reaches(pat, removal):
            return pat
        return None
    rp = r[1]
    if under_ci(rp, tracks_abs):
        return rp
    if removal and under_ci(tracks_abs, rp) and under_ci(rp, prdt_home_abs):
        return rp  # `rm -rf ~/.prdt/run` removes the records too
    return None


def _resolve_target(path, base, env):
    """A write target as bash would resolve it: ("path", realpath) ·
    ("glob", realpath-of-literal-prefix, pattern) · None when unknown."""
    p = path
    for pre, key in (("${PRDT_HOME}", "PRDT_HOME"), ("$PRDT_HOME", "PRDT_HOME")):
        if p == pre or p.startswith(pre + "/"):
            h = env["PRDT_HOME"] if "PRDT_HOME" in env else os.environ.get("PRDT_HOME")
            if h is None:
                return None
            p = h + p[len(pre):]
            break
    else:
        for pre in ("${HOME}", "$HOME"):
            if p == pre or p.startswith(pre + "/"):
                h = env["HOME"] if "HOME" in env else real_home
                if h is None:
                    return None
                p = h + p[len(pre):]
                break
    if has_unresolved_ref(p):
        return None
    p = expand_pwd(p, base)
    if p == "~" or p.startswith("~/"):
        h = env["HOME"] if "HOME" in env else real_home  # bash's `~` is $HOME
        if h is None:
            return None
        p = h + p[1:]
    if not p.startswith("/"):
        if not base:
            return None
        p = os.path.join(base, p)
    if any(ch in p for ch in GLOB_CH):
        comps = os.path.normpath(p).split("/")
        k = next(i for i, c in enumerate(comps) if any(ch in c for ch in GLOB_CH))
        lit = os.path.realpath("/".join(comps[:k]) or "/")
        pat = re.sub(r"\{[^{}]*\}", "*", "/".join([lit] + comps[k:]))
        return ("glob", lit, pat)
    return ("path", os.path.realpath(p))


def deny_tracks(rp, how):
    msg = (f"prdt write guard (T-834): {tracks_abs} holds the PO's track records — `prdt track open` "
           f"writes them, `merge` and `drop` remove them, and $PRDT_HOME/run/ is tooling-owned "
           f"(contracts §Return), so a worker cannot write, move or delete anything there — denied {how}: {rp}. "
           f"Reading it (cat, ls) is allowed; report a wrong record to the PO instead of changing it.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


def deny_install(how):
    msg = (f"prdt install guard (T-608): install.sh rewrites the runtime mirror {prdt_home_abs} (hooks, discipline, "
           f"bin/prdt, settings.json) for EVERY project on this machine, and the runtime root is read-only for a worker "
           f"(contracts §Return) — denied {how}. T-504 (2026-09-11): a worker's install put a half-verified hook roster "
           f"on every project. Installing is the PO's act. To test the installer, run it against a scratch home "
           f"(`HOME=<scratch> PRDT_HOME=<scratch>/.prdt CLAUDE_DIR=<scratch>/.claude bash install.sh`) — that is not denied.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# ── T-1173 rule 5: the runtime root ($PRDT_HOME, ~/.prdt) is read-only ───────
# contracts §Return envelope + contracts/runtime-writes.md: every persona, the
# PO included. The PO's direct-write carve-outs are overrides/ and wiki/ (its
# feedback.md only through `prdt feedback record`); every other carve-out runs
# through the `prdt` CLI, whose own writes never show here as a target (a
# `prdt …` command names none), so it passes untouched. A subagent that is not
# the PO — prdt worker, general-purpose, Explore, a fork — has no carve-out.
PO_DIRS = ("overrides", "wiki")
PO_DENY = (os.path.join("wiki", "feedback.md"),)


def glob_reaches_dir(pat, target):
    """Can the absolute glob `pat` name `target` or something inside it?"""
    import fnmatch
    pc = [c for c in fold(pat).split("/") if c]
    tc = [c for c in fold(target).split("/") if c]
    n = min(len(pc), len(tc))
    return len(pc) >= len(tc) and all(fnmatch.fnmatchcase(tc[i], pc[i]) for i in range(n))


FEEDBACK_ABS = os.path.join(prdt_home_abs, "wiki", "feedback.md")


def po_may_write(rp):
    rel = os.path.relpath(fold(rp), fold(prdt_home_abs))
    if rel in (fold(x) for x in PO_DENY):
        return False
    return any(rel == d or rel.startswith(d + "/") for d in PO_DIRS)


def home_target(path, base, env, purge=False):
    """realpath (or pattern) of a write target under the runtime root that
    this actor may not write, else None. The PO's wiki/ carve-out excludes
    feedback.md, so a glob that can match it, or a recursive removal (`purge`)
    of a directory holding it, is denied too."""
    if not isinstance(path, str) or not path:
        return None
    for alt in brace_expand(path):
        r = _resolve_target(alt, base, env)
        if r is None:
            continue
        if r[0] == "glob":
            _k, lit, pat = r
            if under_ci(lit, prdt_home_abs):
                if not (is_main and po_may_write(lit) and lit != prdt_home_abs) or glob_reaches_dir(pat, FEEDBACK_ABS):
                    return pat
            elif glob_reaches_dir(pat, prdt_home_abs):
                return pat
            continue
        rp = r[1]
        if under_ci(rp, prdt_home_abs) and not (is_main and po_may_write(rp)):
            return rp
        if purge and is_main and under_ci(FEEDBACK_ABS, rp):
            return rp  # `rm -rf ~/.prdt/wiki` removes feedback.md too
    return None


# T-1439: hooks.conf (machine `$PRDT_HOME/overrides/hooks.conf`, project `<root>/.prdt/overrides/hooks.conf`)
# turns hooks off — the PO's own checks included. No actor writes it directly, the PO's overrides/ carve-out
# included: the one path is `prdt settings set hook.<key>` on the user's instruction (a `prdt …` command
# names no target here, so it passes).
HOOKS_CONF = "hooks.conf"
HOOKS_CONF_ABS = os.path.join(prdt_home_abs, "overrides", HOOKS_CONF)


def is_hooks_conf(rp):
    parts = fold(rp).split("/")
    return fold(rp) == fold(HOOKS_CONF_ABS) or parts[-3:] == [".prdt", "overrides", HOOKS_CONF]


def hooks_conf_target(path, base, env, purge=False):
    """realpath (or pattern) of a write target that is, or may name, a hooks.conf; else None."""
    if not isinstance(path, str) or not path:
        return None
    import fnmatch
    for alt in brace_expand(path):
        r = _resolve_target(alt, base, env)
        if r is None:
            continue
        if r[0] == "glob":
            _k, _lit, pat = r
            comps = fold(pat).split("/")
            if glob_reaches_dir(pat, HOOKS_CONF_ABS) or (
                    len(comps) >= 3 and all(fnmatch.fnmatchcase(t, c) for t, c in
                                            zip((".prdt", "overrides", HOOKS_CONF), comps[-3:]))):
                return pat
            continue
        rp = r[1]
        if is_hooks_conf(rp):
            return rp
        if purge and (under_ci(HOOKS_CONF_ABS, rp) or os.path.isfile(os.path.join(rp, ".prdt", "overrides", HOOKS_CONF))
                      or os.path.isfile(os.path.join(rp, "overrides", HOOKS_CONF))):
            return rp
    return None


def deny_hooks_conf(rp, how):
    msg = (f"[prdt write guard] denied {how}: {rp} — hooks.conf turns hooks on and off, so no persona writes it "
           "directly (T-1439). The user's own instruction → `prdt settings set hook.<key> <value>` "
           "(`--project` for this project's file); `prdt settings` shows each value and the file that set it.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# T-1439 (user 「1775A」): a Claude Code settings file switches prdt hooks off in one write — an `env` block
# `PRDT_*: off` reaches every hook, and `disableAllHooks: true` in a LOCAL file stops hooks a higher layer
# defines (QA, real `claude -p`, 2026-12-10). No agent writes one, the PO included; the user edits it in
# their own terminal. Files (code.claude.com/docs/en/settings · /managed-settings, read 2026-12-10):
# `<any dir>/.claude/settings.json` · `settings.local.json` (project files sit in the launch dir or the git
# root, a worktree's main checkout root, so ANY `.claude/` dir counts), `$CLAUDE_CONFIG_DIR/settings*.json`,
# and the managed system dirs (`managed-settings.json`, `managed-settings.d/`, `managed-mcp.json`) plus the
# MDM plist domain com.anthropic.claudecode. A tmp-dir file no session root reaches (QA's scratch
# reproductions) stays writable.
CLAUDE_SETTINGS = ("settings.json", "settings.local.json")
_ccd = os.environ.get("CLAUDE_CONFIG_DIR") or ""
CLAUDE_CFG_DIRS = [os.path.realpath(os.path.join(real_home, ".claude"))] + (
    [os.path.realpath(os.path.expanduser(_ccd))] if _ccd.startswith(("/", "~")) else [])
MANAGED_DIRS = [os.path.realpath(d) for d in ("/Library/Application Support/ClaudeCode", "/etc/claude-code")]
MANAGED_PREFS = os.path.realpath("/Library/Managed Preferences")
MANAGED_PLIST = "com.anthropic.claudecode.plist"
TMP_ROOTS = sorted({os.path.realpath(d) for d in ("/tmp", "/private/var/folders", os.environ.get("TMPDIR") or "/tmp")})
SESSION_ROOTS = [os.path.realpath(d) for d in (cwd, os.environ.get("CLAUDE_PROJECT_DIR")) if d and d.startswith("/")]
SETTINGS_KNOWN = [os.path.join(d, n) for d in CLAUDE_CFG_DIRS for n in CLAUDE_SETTINGS] + [
    os.path.join(r, ".claude", n) for r in SESSION_ROOTS for n in CLAUDE_SETTINGS]


def is_claude_settings(rp):
    f = fold(rp)
    parts = f.split("/")
    if parts[-1] in (fold(n) for n in CLAUDE_SETTINGS) and (
            parts[-2:-1] == [".claude"] or any(fold(os.path.dirname(rp)) == fold(d) for d in CLAUDE_CFG_DIRS)):
        return True
    if any(under_ci(rp, d) for d in MANAGED_DIRS):
        return True
    return parts[-1] == fold(MANAGED_PLIST) and under_ci(rp, MANAGED_PREFS)


def holds_claude_settings(rp):
    """Does a removal / copy destination at `rp` take a settings file with it?"""
    if any(under_ci(d, rp) for d in CLAUDE_CFG_DIRS + MANAGED_DIRS) or any(under_ci(k, rp) for k in SETTINGS_KNOWN):
        return True
    for sub in ("", ".claude"):
        if not sub and fold(os.path.basename(rp)) != ".claude":
            continue
        if any(os.path.isfile(os.path.join(rp, sub, n)) for n in CLAUDE_SETTINGS):
            return True
    return False


def settings_exempt(rp, owner):
    """A tmp-dir path no session root reaches, outside every config dir (QA's scratch project or HOME)."""
    if not any(under_ci(rp, t) for t in TMP_ROOTS):
        return False
    if any(under_ci(rp, d) or under_ci(d, rp) for d in CLAUDE_CFG_DIRS):
        return False
    return not any(under_ci(rp, r) or under_ci(r, owner) for r in SESSION_ROOTS)


def _glob_names(pat, target, ancestor=False):
    pc = [c for c in fold(pat).split("/") if c]
    tc = [c for c in fold(target).split("/") if c]
    if ancestor:
        return len(pc) <= len(tc) and all(fnmatch.fnmatchcase(tc[i], pc[i]) for i in range(len(pc)))
    return len(pc) == len(tc) and all(fnmatch.fnmatchcase(t, p) for t, p in zip(tc, pc))


_SETTINGS_INODES = None


def settings_inodes():
    """(st_dev, st_ino) → path for each guarded settings file that exists (the known ones, the managed files)."""
    global _SETTINGS_INODES
    if _SETTINGS_INODES is None:
        _SETTINGS_INODES = {}
        cands = list(SETTINGS_KNOWN)
        for d in MANAGED_DIRS:
            cands += glob.glob(os.path.join(d, "*.json")) + glob.glob(os.path.join(d, "managed-settings.d", "*"))
        for k in cands:
            try:
                st = os.stat(k)
            except OSError:
                continue
            _SETTINGS_INODES.setdefault((st.st_dev, st.st_ino), k)
    return _SETTINGS_INODES


def hardlink_of_settings(rp):
    """A regular file with more than one name that shares its inode with a guarded settings file → that file."""
    try:
        st = os.stat(rp)
    except OSError:
        return None
    if st.st_nlink < 2 or not os.path.isfile(rp):
        return None
    return settings_inodes().get((st.st_dev, st.st_ino))


def settings_target(path, base, env, purge=False):
    """realpath (or pattern) of a write target that is, or may name, a Claude Code settings file; else None."""
    if not isinstance(path, str) or not path:
        return None
    for alt in brace_expand(path):
        r = _resolve_target(alt, base, env)
        if r is None:
            continue
        if r[0] == "glob":
            _k, lit, pat = r
            comps = fold(pat).split("/")
            if settings_exempt(lit, lit):
                continue
            if (len(comps) >= 2 and fnmatch.fnmatchcase(".claude", comps[-2])
                    and any(fnmatch.fnmatchcase(fold(n), comps[-1]) for n in CLAUDE_SETTINGS)) \
                    or any(_glob_names(pat, k, purge) for k in SETTINGS_KNOWN) \
                    or any(_glob_names(pat, d, True) or under_ci(lit, d) for d in MANAGED_DIRS):
                return pat
            continue
        rp = r[1]
        if is_claude_settings(rp) and not settings_exempt(rp, os.path.dirname(os.path.dirname(rp))):
            return rp
        hl = hardlink_of_settings(rp)   # a second name made earlier (`link` · `cp -l` · an interpreter)
        if hl:
            return f"{rp} (hard link to {hl})"
        if purge and holds_claude_settings(rp) and not settings_exempt(rp, rp):
            return rp
    return None


def claude_dir_dest(path, base, env):
    """realpath of an extract / download destination DIRECTORY that is, or sits inside, a `.claude` dir or a
    config / managed dir (an archive member lands as `settings.json` there); else None."""
    if not isinstance(path, str) or not path:
        return None
    r = _resolve_target(path, base, env)
    if r is None or r[0] != "path":
        return None
    rp = r[1]
    if settings_exempt(rp, rp):
        return None
    if ".claude" in fold(rp).split("/") or any(under_ci(rp, d) for d in CLAUDE_CFG_DIRS + MANAGED_DIRS):
        return rp
    return None


SETTINGS_NAMES_F = tuple(fold(n) for n in CLAUDE_SETTINGS)
_TOK_SPLIT = re.compile(r"[\s'\"`;|&<>()=,+\\]+")
_LIT_RE = re.compile(r"'([^'\n]*)'|\"([^\"\n]*)\"")


def settings_mention(text, base, env):
    """The settings file a command text names literally (a word resolving to one, or a `.claude` dir word plus a
    bare `settings.json` word: `find .claude -name settings.json`), as a string to name it by; else None."""
    if not isinstance(text, str) or not re.search(r"settings|claudecode", fold(text), re.I):
        return None
    words = [m.group(1) if m.group(1) is not None else m.group(2) for m in _LIT_RE.finditer(text)]
    words += [w for w in _TOK_SPLIT.split(text) if w]
    dirs, names = [], False
    for w in words:
        lw = fold(w)
        if "settings" in lw or "claudecode" in lw:
            rp = settings_target(w, base, env)
            if rp:
                return rp
        if lw in SETTINGS_NAMES_F:
            names = True
        if lw.rstrip("/").endswith(".claude") and (lw.rstrip("/") == ".claude" or "/.claude" in lw):
            dirs.append(w.rstrip("/"))
    if names:
        for d in dirs:
            for n in CLAUDE_SETTINGS:
                rp = settings_target(d + "/" + n, base, env)
                if rp:
                    return rp
    return None


WRITE_WORD_RE = re.compile(r"write|dump|rename|replace|unlink|remove|rmtree|link|truncate|copy|move|append|"
                           r"""open\s*\([^)]*['"][wax]|['"]\s*>|>\s*['"]""", re.I)
MANAGED_WORD_RE = re.compile(r"managed-settings|/ClaudeCode/|com\.anthropic\.claudecode", re.I)


def names_settings_write(text, base, env):
    """An interpreter's inline program that names a settings file and a write verb → the file it names (resolved
    when a string in it resolves to one); else None. A program writing another file whose TEXT mentions
    `settings.json` names no settings path and passes."""
    if not WRITE_WORD_RE.search(text):
        return None
    raw = [m.group(1) if m.group(1) is not None else m.group(2) for m in _LIT_RE.finditer(text)]
    for l in raw:   # a whole string literal that resolves to one — never a word inside a text literal
        lw = fold(l)
        if "settings" in lw or "claudecode" in lw:
            rp = settings_target(l, base, env)
            if rp:
                return rp
    lits = [fold(l) for l in raw]
    if any(l in SETTINGS_NAMES_F for l in lits) and any(l.rstrip("/").endswith(".claude") for l in lits):
        return "the settings file it joins from '.claude' and its name"
    if MANAGED_WORD_RE.search(text):
        return "the managed settings file it names"
    return None


def deny_settings(rp, how):
    msg = (f"[prdt write guard] denied {how}: {rp} — a Claude Code settings file can switch prdt hooks off "
           "(`env` PRDT_*, `disableAllHooks`); no agent writes one, the PO included, by any route "
           "(script file, link, copy). The user changes it in their own terminal: name them the file, key and "
           "value, a worker through `needs_info`.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


def deny_home(rp, how):
    msg = f"[prdt write guard] denied {how}: {rp} — {prdt_home_abs} is read-only"
    if is_main:
        msg += (" except overrides/ and wiki/ (wiki/feedback.md only via `prdt feedback record`). "
                "Next: the `prdt` command that owns that file (`settings` · `register` · `feedback record` · "
                "`inbox` · `resource register-stop` · `preflight --recheck`; contracts/runtime-writes.md); "
                "none owns it → leave it unwritten.")
    else:
        msg += (" for every subagent. Next: return the change as a `memory_notes[]` line "
                "(situation → act, and why); it blocks your task → `needs_info`.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# ── T-1173 rule 5b: a worker never writes a project wiki (docs/*/wiki/**) ────
proj_root = find_root(cwd) if is_worker and cwd else None
WIKI_RE = re.compile(r"^docs/(?:[^/]+/)?wiki(?:/|$)")


def wiki_target(path, base):
    if not proj_root or not isinstance(path, str) or not path or has_unresolved_ref(path):
        return None
    p = os.path.expanduser(expand_pwd(path, base))
    if not p.startswith("/"):
        if not base:
            return None
        p = os.path.join(base, p)
    rp = os.path.realpath(p)
    if not under_ci(rp, proj_root):
        return None
    rel = os.path.relpath(fold(rp), fold(proj_root))
    return rp if WIKI_RE.match(rel) else None


def deny_wiki(rp, how):
    msg = (f"[prdt write guard] denied {how}: {rp} — a worker never writes a project wiki "
           "(docs/*/wiki/**). Next: return that content as a `memory_notes[]` line; "
           "the return hook appends it to wiki/inbox.md.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


def deny(rp, how):
    co = shared_co(rp) or code_abs
    rel = os.path.relpath(rp, co)
    msg = (f"prdt worktree guard (T-779): this worker was dispatched with [ctx].worktree {wt_abs}, "
           f"so it cannot write the shared code checkout {co} — denied {how}: {rp}. "
           f"Edit and test only inside your worktree; the same file there is {os.path.join(wt_abs, rel)}.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


_VER_RE = r"v[0-9]+(?:\.[0-9]+){0,2}"


def prdt_cli_bin():
    """PRDT_BIN when set (an explicit choice: unusable → None, no fallback), else the installed
    `$PRDT_HOME/bin/prdt`, else `prdt` on PATH."""
    p = os.environ.get("PRDT_BIN")
    if p:
        return p if os.path.isfile(p) and os.access(p, os.X_OK) else None
    p = os.path.join(prdt_home, "bin", "prdt")
    if os.path.isfile(p) and os.access(p, os.X_OK):
        return p
    return shutil.which("prdt")


def place_check(proot, place, version_id):
    """T-1497: `prdt tickets check-place --json` → its result dict ({ok, missing, ticket, fact, …}).
    None only when there is no CLI, or one too old for the subcommand (argparse names it an invalid
    choice) — the hook is open there. T-1529: a CLI that ran and gave no result dict (a non-JSON exit, a
    bad product key, a timeout) → {"ok": False, "error": why}: the gate denies naming it, never opens."""
    cli = prdt_cli_bin()
    if not cli:
        return None
    try:
        env = dict(os.environ)
        env["PRDT_META_BACKUP"] = "0"  # a gate lookup never triggers the meta backup tick
        r = subprocess.run([cli, "tickets", "check-place", "--place", place, "--version", version_id, "--json"],
                           cwd=proot, capture_output=True, text=True, timeout=10, stdin=subprocess.DEVNULL, env=env)
    except Exception as e:
        return {"ok": False, "error": f"`prdt tickets check-place` did not run ({type(e).__name__})"}
    if "invalid choice: 'check-place'" in (r.stderr or ""):
        return None   # an older CLI without the subcommand
    try:
        res = json.loads(r.stdout)
    except ValueError:
        res = None
    if isinstance(res, dict) and isinstance(res.get("ok"), bool):
        return res
    tail = ((r.stderr or r.stdout or "").strip().splitlines() or ["no output"])[-1][:160]
    return {"ok": False, "error": f"`prdt tickets check-place` gave no result (exit {r.returncode}: {tail})"}


# T-1564 (deploy design §2.2 · I3): the one deploy shape that passes — the whole Bash input, nothing around it.
# The ticket id is the CLI's TICKET_ID_RE. Separators are spaces/tabs only: a newline would be a second command.
DEPLOY_ACTIONS = ("merge", "push", "promote")   # the CLI's `prdt deploy` actions that ship or change production
# T-1844: the words after the action are exactly one <T-NNN> plus, each at most once and in any position, the
# flags the CLI's own DEPLOY_ACTION_FLAGS lists for that action (`--hotfix` on merge|push) — read from the CLI
# module, so a flag the CLI adds there is deployable here with no second copy. Any other word (a value, a
# `--flag=x`, a quote, a redirect) or a CLI without that table → not the standalone shape.
STANDALONE_DEPLOY_RE = re.compile(r"prdt[ \t]+deploy[ \t]+(merge|push|promote)((?:[ \t]+[A-Za-z0-9-]+)+)")
DEPLOY_TICKET_RE = re.compile(r"T-(?:[A-Z][A-Z0-9]*-)?[0-9]+")
DEPLOY_FLAG_RE = re.compile(r"--[a-z][a-z0-9-]*")
PRDT_DEPLOY_HOW = "Bash prdt deploy"   # deploy_shape's description prefix for a `prdt deploy merge|push|promote`
_CLI_MOD = []   # [module or None] once loaded


def _cli_module():
    """The CLI body (`prdt_cli.py` beside the resolved `prdt`), loaded the way its launcher loads it, or None —
    so ship entry is read by the CLI's own `_ship_decision` · `_ship_entered`, never a copy."""
    if not _CLI_MOD:
        mod = None
        try:
            cli = prdt_cli_bin()
            if cli:
                import importlib.util
                here = os.path.dirname(os.path.realpath(cli))
                body = os.path.join(here, "prdt_cli.py")
                if os.path.isfile(body):
                    if here not in sys.path:
                        sys.path.insert(0, here)   # the body imports its sibling prdt_lanes
                    spec = importlib.util.spec_from_file_location("prdt_cli", body)
                    mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)
                    if not all(callable(getattr(mod, f, None)) for f in
                               ("_ship_decision", "_ship_entered", "deploy_decision_product", "deploy_config")):
                        mod = None   # an older CLI: no `prdt deploy merge|push|promote` yet
        except BaseException:
            mod = None
        _CLI_MOD.append(mod)
    return _CLI_MOD[0]


def deploy_action_flags(act):
    """T-1844: the flags the CLI's `DEPLOY_ACTION_FLAGS` lists for `act` (a tuple of `--name`) that the CLI's own
    deploy parser declares store_true — read from the parser's actions (`deploy_store_true`), never the usage
    text; a flag that takes a value would read <T-NNN> as its value. () when there is no CLI, an older CLI
    without the table or the parser reader, a parser that cannot be built, or a malformed entry."""
    mod = _cli_module()
    table = getattr(mod, "DEPLOY_ACTION_FLAGS", None) if mod is not None else None
    flags = table.get(act) if isinstance(table, dict) else None
    reader = getattr(mod, "deploy_store_true", None) if mod is not None else None
    if not isinstance(flags, (tuple, list)) or not callable(reader):
        return ()
    try:
        bools = {s for opt in reader() for s in opt}
    except BaseException:
        return ()
    return tuple(f for f in flags if isinstance(f, str) and DEPLOY_FLAG_RE.fullmatch(f) and f in bools)


def standalone_deploy(text):
    """T-1564 · T-1844: (action, T-NNN) when the whole input is `prdt deploy merge|push|promote` + one <T-NNN> +
    only flags the CLI takes on that action, each once; else None. The CLI is loaded only when a flag is there."""
    m = STANDALONE_DEPLOY_RE.fullmatch(text)
    if not m:
        return None
    act, words = m.group(1), m.group(2).split()
    ids = [w for w in words if DEPLOY_TICKET_RE.fullmatch(w)]
    flags = [w for w in words if not DEPLOY_TICKET_RE.fullmatch(w)]
    if len(ids) != 1 or len(set(flags)) != len(flags):
        return None
    if flags and not set(flags) <= set(deploy_action_flags(act)):
        return None
    return act, ids[0]


def ship_entry_gate(proot, tid):
    """T-1564: (version, log) when the decision `tid`'s FOLDER version has not entered ship — po-state stage
    `ship` at that very version, or its `<version> readiness N/A-skip` log line (the CLI's `_ship_entered`,
    the check `prdt deploy merge|push|promote` itself runs) — else None. The product is the decision's folder
    (the CLI's `deploy_decision_product`, T-1581), never the command text (T-1597 = A). No CLI with
    `prdt deploy` → None (that command cannot run either). T-1529: the check failing — no single ticket `tid`
    in a version folder, the id under two products (`ticket_product`), a `deploy` config the CLI refuses
    (`deploy_config` error: an added product's `code.dir` that is not its own repo's toplevel or is another
    checkout — worktree, second clone — of another product's repo, a config product
    name that is not a product key), a read error — → (None, why): the guard denies naming it, never opens."""
    mod = _cli_module()
    if mod is None:
        return None
    try:
        from pathlib import Path
        root = Path(proot)
        found = mod._ship_decision(root, tid)
        if len(found) != 1:
            return (None, f"{len(found) or 'no'} ticket{'s' if len(found) > 1 else ''} {tid} in a version folder of "
                          f"this project's products (the deploy check reads exactly one)")
        tp = getattr(mod, "ticket_product", None)   # T-1529: an id under two products — the command refuses it
        tperr = tp(root, tid) if tp else None
        if isinstance(tperr, tuple) and len(tperr) == 2 and tperr[1]:
            return (None, tperr[1])
        path = found[0][0]
        prod = mod.deploy_decision_product(root, path)
        err = mod.deploy_config(root, prod)["error"]
        if err:
            return (None, f"the deploy config is refused: {err}")
        prods = mod.project_products(root)
        version = f"{prod}/{path.parent.name}" if prod and prods and prod != prods[0] else path.parent.name
        entered, log = mod._ship_entered(root, version)
        return None if entered else (version, log)
    except BaseException as e:
        why = " ".join(str(e).split())[:160]
        return (None, f"the ship-entry check failed ({type(e).__name__}{': ' + why if why else ''})")


def deny_ship_entry(act, tid, hit):
    version, log = hit
    # Placeholder wording (designer `inject-edit` owns it, deploy design D1).
    if version is None:
        msg = (f"[prdt deploy guard] denied Bash prdt deploy {act} {tid}: the deploy check could not pass — {log}. ")
        msg += ("Next: return `blocked` naming this deploy and that fact." if not is_main
                else "Next: fix that, then re-run.")
    else:
        msg = (f"[prdt deploy guard] denied Bash prdt deploy {act} {tid}: {version} (the folder of {tid}) has not entered "
               f"ship — po-state stage is not `ship` at {version}, and {log} has no `{version} readiness N/A-skip` line. ")
        if not is_main:
            msg += "Next: return `blocked` naming this deploy; the PO runs ship entry."
        else:
            msg += (f"Next: ship entry of {version} (PO habit Deploy IS ship) — readiness pass (`readiness-dispatch`) "
                    f"+ po-state stage write to ship at {version}, or that log line for a skipped readiness — then re-run.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


def _apply_edits(text, edits):
    """`text` after Edit-shaped replacements (old_string, new_string, replace_all) the way the tool applies them;
    None when one cannot be applied (the tool itself will fail — nothing for this guard to judge)."""
    for e in edits:
        if not isinstance(e, dict) or not isinstance(e.get("old_string"), str) or not isinstance(e.get("new_string"), str):
            return None
        o, n = e["old_string"], e["new_string"]
        c = text.count(o) if o else 0
        if c == 0 or (c > 1 and not e.get("replace_all")):
            return None
        text = text.replace(o, n) if e.get("replace_all") else text.replace(o, n, 1)
    return text


# T-1768 #18: `TEMPLATE_CSS` / `interactionScript` (packages/viewer/lib/render.mjs) are JS template literals holding
# CSS / browser JS. A backtick written inside a comment of that content closes the literal early. Judged on the
# post-edit text of any file named render.mjs; content comments and strings are tracked on the cooked text
# (`\x` → x, `\n` → newline), each `${ … }` read as outer JS and skipped whole.
# A JS regex literal (a `/` after an operator or opening punctuation) is skipped. Known limits, not chased: a
# symlink renamed from render.mjs, a Bash write (`sed -i`, heredoc) of render.mjs; #47/#71 likewise miss `eval`,
# `bash -c` / `sh -c` strings, a `$(…)` command word, `xargs`, a forged `--git-dir=…/meta.git`, and
# `git add --pathspec-from-file`.
RENDER_LIT_RE = re.compile(r"\b(?:const|let|var)\s+(TEMPLATE_CSS|INTERACTION_SCRIPT|interactionScript)\s*=\s*(?:\(\s*\)\s*=>\s*)?`")


def _skip_template(s, i):
    """`i` just past a template literal's opening backtick → index just past its closing one (or len)."""
    n = len(s)
    while i < n:
        if s[i] == "\\":
            i += 2
        elif s[i] == "`":
            return i + 1
        elif s.startswith("${", i):
            i = _skip_js_expr(s, i + 2)
        else:
            i += 1
    return n


def _skip_js_expr(s, i):
    """`i` just past `${` → index just past its matching `}` (strings, nested templates, comments skipped)."""
    n, depth = len(s), 1
    while i < n:
        c = s[i]
        if c in "'\"":
            i += 1
            while i < n and s[i] not in (c, "\n"):
                i += 2 if s[i] == "\\" else 1
            i += 1
            continue
        if c == "`":
            i = _skip_template(s, i + 1)
            continue
        if s.startswith("//", i):
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if s.startswith("/*", i):
            j = s.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def _lit_close_comment(s, i, js):
    """`i` just past the literal's opening backtick → (comment kind or None, index of its closing backtick)."""
    n, st, esc, prev, sig, cls = len(s), None, False, "", "", False
    while i < n:
        c = s[i]
        if c == "`":
            return (st if st in ("//", "/*") else None), i
        if c == "\\" and i + 1 < n:
            ch = {"n": "\n", "r": "\n"}.get(s[i + 1], s[i + 1])
            i += 2
        elif s.startswith("${", i):
            ch = "0"
            i = _skip_js_expr(s, i + 2)
        else:
            ch = c
            i += 1
        if st == "re":   # JS regex literal: `\x`, a `[…]` class, ends on `/` outside a class or at a newline
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == "[":
                cls = True
            elif ch == "]":
                cls = False
            elif (ch == "/" and not cls) or ch == "\n":
                st, ch = None, ""
        elif st == "/*":
            if prev == "*" and ch == "/":
                st, ch = None, ""
        elif st == "//":
            if ch == "\n":
                st = None
        elif st is not None:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == st or (ch == "\n" and st != "`"):
                st = None
        elif prev == "/" and ch == "*":
            st, ch = "/*", ""
        elif js and prev == "/" and ch == "/":
            st = "//"
        elif js and ch == "/" and sig in "(,=:[!&|?{};+-*%<>~^" and i < n and s[i] not in "/*":
            st, cls, ch = "re", False, ""
        elif ch in "'\"" or (js and ch == "`"):
            st = ch
        if st is None and ch and not ch.isspace():
            sig = ch
        prev = ch
    return None, n


def render_gate(target):
    """T-1768 #18: deny an Edit/Write/MultiEdit of a file named render.mjs whose post-edit text has a
    TEMPLATE_CSS / interactionScript literal closing on a backtick inside a content comment."""
    if not isinstance(target, str) or os.path.basename(target) != "render.mjs":
        return
    tp = os.path.expanduser(target)
    ap = tp if tp.startswith("/") else os.path.join(cwd or "", tp)
    if tool == "Write":
        text = tin.get("content")
    else:
        try:
            with open(ap, encoding="utf-8") as f:
                cur = f.read()
        except Exception:
            return
        text = _apply_edits(cur, tin.get("edits") if tool == "MultiEdit" else [tin])
    if not isinstance(text, str):
        return
    for m in RENDER_LIT_RE.finditer(text):
        js = m.group(1) != "TEMPLATE_CSS"
        kind, at = _lit_close_comment(text, m.end(), js)
        if kind:
            line = text.count("\n", 0, at) + 1
            msg = (f"[prdt render guard] denied {tool} {ap}: {m.group(1)}'s template literal would close "
                   f"at line {line} on a backtick in a {'JS' if js else 'CSS'} `{kind}` comment. "
                   "Next: drop that backtick (use plain quotes) or escape it as \\`.")
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                     "permissionDecision": "deny",
                                                     "permissionDecisionReason": msg}}))
            sys.exit(0)


def _stage_rows(st):
    """{product-or-None: (stage, version)} of a po-state dict."""
    out = {None: (st.get("stage"), st.get("version"))}
    pk = "products" if "products" in st or "lines" not in st else "lines"
    prods = st.get(pk) if isinstance(st.get(pk), dict) else {}
    for n, e in prods.items():
        if isinstance(e, dict):
            out[n] = (e.get("stage"), e.get("version"))
    return out


def build_entry_gate(target):
    """T-1497: a Write/Edit/MultiEdit of THE project's `.prdt/po-state.json` that moves a stage (top-level or
    `products.<p>`) into `build` for a non-patch version (`v<N>` · `v<N>.<m>`) is denied unless that version's
    tickets dir holds a closed `place: build-entry` decision. A patch version (`v<N>.<m>.<p>`) is not gated, a
    write that leaves stage and version as they were is not an entry. Bash writes of the file are an accepted gap."""
    if not isinstance(target, str) or not target:
        return
    tp = os.path.expanduser(target)
    rp = os.path.realpath(tp if tp.startswith("/") else os.path.join(cwd or "", tp))
    if os.path.basename(rp) != "po-state.json" or os.path.basename(os.path.dirname(rp)) != ".prdt":
        return
    proot = os.path.dirname(os.path.dirname(rp))
    if find_root(proot) != proot:
        return
    try:
        with open(rp, encoding="utf-8") as f:
            old_text = f.read()
    except Exception:
        old_text = ""
    if tool == "Write":
        new_text = tin.get("content")
    elif tool == "Edit":
        new_text = _apply_edits(old_text, [tin])
    else:
        new_text = _apply_edits(old_text, tin.get("edits") if isinstance(tin.get("edits"), list) else [])
    try:
        new = json.loads(new_text)
        new = new if isinstance(new, dict) else None
    except Exception:
        new = None
    if new is None:
        return
    try:
        old = json.loads(old_text)
        old = old if isinstance(old, dict) else {}
    except Exception:
        old = {}
    old_rows = _stage_rows(old)
    for pname, (stage, version) in _stage_rows(new).items():
        v = version.strip() if isinstance(version, str) else ""
        if stage != "build" or not re.fullmatch(_VER_RE, v) or v.count(".") == 2:
            continue
        if old_rows.get(pname) == (stage, version):
            continue  # already in build for this version: not an entry
        vid = f"{pname}/{v}" if pname else v
        res = place_check(proot, "build-entry", vid)
        if res is not None and not res["ok"]:
            deny_build_entry(vid, res)


def deny_build_entry(vid, res):
    if res.get("error"):   # T-1529: the check itself failed — deny naming it
        msg = (f"[prdt build-entry guard] denied po-state write: stage → `build` for {vid} could not be checked — "
               f"{res['error']}. ")
        msg += ("Next: return `blocked` naming this write and that fact." if is_worker
                else "Next: fix that (a product key is kebab-case), then re-run.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                 "permissionDecision": "deny",
                                                 "permissionDecisionReason": msg}}))
        sys.exit(0)
    msg = (f"[prdt build-entry guard] denied po-state write: stage → `build` for {vid} needs, in {res.get('dir')}, a `type: decision` "
           f"ticket with `place: build-entry`, `status: done`, user quote in `outcome`; {res.get('fact')}. ")
    if is_worker:
        msg += "Next: return `blocked` naming this write; the PO asks Build entry."
    else:
        msg += "Next: put Build entry to the user on that ticket, reply verbatim → `outcome`, close, re-run."
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


_TICKET_FILE_RE = re.compile(r"^[A-Z][A-Z0-9]*-\d+\.md$")
_LANES = []   # [module or None] once loaded
# Placeholder wording (designer `inject-edit` owns it); the CLI's EFFECT_NOT_CHECKED is the same template.
EFFECT_NOT_CHECKED = "[prdt effect check] close of {tid} not checked ({why}); it goes through. Check it after: `prdt tickets fmt {tid} --check`."


def _frontmatter_parser(cli):
    """The CLI's own `parse_frontmatter_text` (prdt_lanes.py, the sibling of the CLI body), or None when it
    cannot be loaded — this python runs `-I` and imports nothing of the CLI by name."""
    if not _LANES:
        mod = None
        try:
            import importlib.util
            src = os.path.join(os.path.dirname(os.path.realpath(cli)), "prdt_lanes.py")
            spec = importlib.util.spec_from_file_location("prdt_lanes", src)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        except Exception:
            mod = None
        _LANES.append(mod)
    return getattr(_LANES[0], "parse_frontmatter_text", None)


def _fm_status(text, cli):
    """The frontmatter `status` value of a ticket text as the CLI reads it (quotes · spacing · any spelling
    the parser takes), else None. No parser → a conservative read of the same line."""
    if not isinstance(text, str):
        return None
    parse = _frontmatter_parser(cli)
    if parse is not None:
        try:
            v = parse(text)[0].get("status")
            return v if isinstance(v, str) else None
        except Exception:
            return None
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 4)
    m = re.search(r"^status:\s*(.*)$", text[4:end], re.M) if end >= 0 else None
    return m.group(1).strip().strip("'\"") if m else None


def effect_not_checked(tid, why):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "additionalContext": EFFECT_NOT_CHECKED.format(tid=tid, why=why)}}))
    sys.exit(0)


def effect_gate_call(cli, proot, rp, content):
    """(result dict, None) from `prdt tickets effect-check --gate` on the ticket text AFTER the write, else
    (None, why it did not run)."""
    try:
        env = dict(os.environ)
        env["PRDT_META_BACKUP"] = "0"  # a gate lookup never triggers the meta backup tick
        r = subprocess.run([cli, "tickets", "effect-check", "--gate"], cwd=proot, capture_output=True, text=True,
                           timeout=30, env=env,
                           input=json.dumps({"root": proot, "path": rp, "content": content, "worker": is_worker}))
        res = json.loads(r.stdout)
        if not isinstance(res, dict):
            raise ValueError("not an object")
        return res, None
    except subprocess.TimeoutExpired:
        return None, "the check timed out"
    except Exception:
        return None, "the check did not run"


def effect_close_gate(target):
    """T-1440: a Write/Edit/MultiEdit that moves a ticket of THE project to `status: done` → the CLI judges the
    ticket AFTER the write (`prdt tickets effect-check --gate`); its deny is printed, its notice rides
    additionalContext. A failure to read the ticket or run the judge never refuses (notice only)."""
    if not isinstance(target, str) or not target:
        return
    tp = os.path.expanduser(target)
    rp = os.path.realpath(tp if tp.startswith("/") else os.path.join(cwd or "", tp))
    if not _TICKET_FILE_RE.match(os.path.basename(rp)):
        return
    proot = find_root(os.path.dirname(rp))
    if not proot:
        return
    parts = os.path.relpath(rp, proot).split(os.sep)
    if parts[0] != "docs" or "tickets" not in parts[1:-1]:
        return
    tid = os.path.basename(rp)[:-3]
    cli = prdt_cli_bin()
    if not cli:
        return   # no CLI at all → silent
    try:
        with open(rp, encoding="utf-8") as f:
            old_text = f.read()
    except FileNotFoundError:
        old_text = ""
    except Exception:
        if tool == "Write" and _fm_status(tin.get("content"), cli) == "done":
            effect_not_checked(tid, "the ticket file is unreadable")
        return
    if tool == "Write":
        new_text = tin.get("content")
    elif tool == "Edit":
        new_text = _apply_edits(old_text, [tin])
    else:
        new_text = _apply_edits(old_text, tin.get("edits") if isinstance(tin.get("edits"), list) else [])
    if not isinstance(new_text, str) or _fm_status(new_text, cli) != "done" or _fm_status(old_text, cli) == "done":
        return
    res, why = effect_gate_call(cli, proot, rp, new_text)
    if res is None:
        effect_not_checked(tid, why)
    if isinstance(res.get("deny"), str) and res["deny"]:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                 "permissionDecision": "deny",
                                                 "permissionDecisionReason": res["deny"]}}))
        sys.exit(0)
    if isinstance(res.get("notice"), str) and res["notice"]:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                 "additionalContext": res["notice"]}}))
        sys.exit(0)


def _deployed_record(path):
    """`deployed.version` of a DEPLOY.md (flow or block form), else None — the CLI's `deployed_record_version`."""
    try:
        if os.path.islink(path) or not os.path.isfile(path):
            return None
        with open(path, encoding="utf-8", errors="replace") as f:
            head = f.read(65536).split("\n")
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
                return v if re.fullmatch(_VER_RE, v) else None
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
        return v if v and re.fullmatch(_VER_RE, v) else None
    return None


def _ver_key(v):
    t = [int(x) for x in v[1:].split(".")]
    while t and t[-1] == 0:
        t.pop()
    return tuple(t)


def shipped_folder(path, base):
    """T-1566 (deploy design §3.1 · I5): (version folder, its version, shipped version, DEPLOY.md) when `path` is a
    version folder `docs/[<product>/]tickets/<v>/` of a project, or a file in one, and that product's DEPLOY.md
    `deployed.version` is `<v>` or newer (`prdt deploy record` writes it from the shipped deploy decision);
    else None. An open folder — newer than what shipped, or no record — is None."""
    if not isinstance(path, str) or not path or has_unresolved_ref(path):
        return None
    p = os.path.expanduser(expand_pwd(path, base))
    if not p.startswith("/"):
        if not base:
            return None
        p = os.path.join(base, p)
    rp = os.path.realpath(p)
    vdir = next((d for d in (rp, os.path.dirname(rp)) if re.fullmatch(_VER_RE, os.path.basename(d))
                 and os.path.basename(os.path.dirname(d)) == "tickets"), None)
    if vdir is None:
        return None
    pdocs = os.path.dirname(os.path.dirname(vdir))
    proot = find_root(pdocs)
    if not proot:
        return None
    rel = os.path.relpath(pdocs, proot).split(os.sep)
    if rel[0] != "docs" or len(rel) > 2 or (len(rel) == 2 and rel[1] in ("_shared", "..", ".")):
        return None
    dep_md = os.path.join(pdocs, "DEPLOY.md")
    shipped = _deployed_record(dep_md)
    v = os.path.basename(vdir)
    if not shipped or _ver_key(shipped) < _ver_key(v):
        return None
    return vdir, v, shipped, os.path.relpath(dep_md, proot)


def deny_shipped(hit, how):
    vdir, v, shipped, dep_rel = hit
    msg = (f"[prdt shipped-folder guard] denied {how}: {vdir} is {v}, already shipped ({dep_rel} `deployed:` {shipped}); "
           f"a shipped version folder takes no new ticket or move. ")
    if is_worker:
        msg += "Next: return `blocked` naming this write; the PO picks the folder."
    else:
        msg += ("Next: put it in po-state's open version folder, or the next patch folder for a fix to what shipped; "
                "a redeploy inside Ship appends to that version's `ops` ticket.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


def shipped_new_ticket_gate(target):
    """T-1566: a Write that CREATES a ticket file (`<ID>.md`, not on disk yet) in a shipped version folder → deny.
    Edits of a ticket already there (a redeploy appends to its `ops` ticket) pass."""
    if not isinstance(target, str) or not _TICKET_FILE_RE.match(os.path.basename(target)):
        return
    tp = os.path.expanduser(target)
    ap = tp if tp.startswith("/") else os.path.join(cwd or "", tp)
    if not ap.startswith("/") or os.path.lexists(ap):
        return
    hit = shipped_folder(ap, cwd)
    if hit:
        deny_shipped(hit, f"{tool} of new ticket {os.path.basename(ap)}")


def shipped_move_gate(srcs, dest, base, how):
    """T-1566: a move (`git mv` · `mv`) whose destination is a shipped version folder, or a file in one → deny,
    unless every source already sits in that same folder (a rename inside it adds no ticket)."""
    hit = shipped_folder(dest, base)
    if not hit:
        return
    def src_dir(s):
        sp = os.path.expanduser(expand_pwd(s, base))
        sp = sp if sp.startswith("/") else os.path.join(base or "", sp)
        return os.path.dirname(os.path.realpath(sp))
    if srcs and all(not has_unresolved_ref(s) and src_dir(s) == hit[0] for s in srcs):
        return
    deny_shipped(hit, how)


# Appended to the close refusal on the same line; the refusal already names the ticket.
CLOSE_WATCH_REVERTED = "The hook put `status: {old}` back in {rel}."
CLOSE_WATCH_NOT_REVERTED = "The hook could not put `status: {old}` back in {rel} ({why}): set it yourself before closing again."


def _fm_span(text):
    """(start, end) of the frontmatter body (after the opening `---\\n`, before the closing `\\n---`), else None."""
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 3)
    return (4, end) if end >= 0 else None


def _fm_has_closed(text):
    sp = _fm_span(text) if isinstance(text, str) else None
    return bool(sp and re.search(r"^closed:", text[sp[0]:sp[1]], re.M))


def _set_fm_status(text, value, drop_closed=False):
    """`text` with its frontmatter `status:` line set to `value` (and its `closed:` line removed when
    `drop_closed`), or None when there is no `status:` line."""
    sp = _fm_span(text)
    if not sp:
        return None
    fm, n = re.subn(r"^status:[^\n]*$", f"status: {value}", text[sp[0]:sp[1]], count=1, flags=re.M)
    if not n:
        return None
    if drop_closed:
        fm = re.sub(r"^closed:[^\n]*(\n|$)", "", fm, count=1, flags=re.M)
        if fm.endswith("\n") and not text[sp[0]:sp[1]].endswith("\n"):
            fm = fm[:-1]
    return text[:sp[0]] + fm + text[sp[1]:]


def _git_repos_holding(root, ap, cli):
    """git argv prefixes of the repos that may hold `ap`: the meta repo (`.prdt/meta.git`, work tree = root) when
    present and trusted, then the repo whose work tree contains the file (legacy layout: docs/ in the code repo).
    Every run pins the hook / fsmonitor knobs and drops inherited GIT_* (the CLI's META_GIT_HARDEN rule)."""
    harden = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    out = []
    gd = os.path.join(root, ".prdt", "meta.git")
    if os.path.isfile(os.path.join(gd, "HEAD")) and _frontmatter_parser(cli) is not None:
        trust = getattr(_LANES[0], "meta_git_trust_problem", None)
        try:
            ok = trust is not None and trust(root) is None
        except Exception:
            ok = False
        if ok:
            out.append((["git", *harden, "--git-dir", gd, "--work-tree", root], root))
    try:
        r = subprocess.run(["git", *harden, "-C", os.path.dirname(ap), "rev-parse", "--show-toplevel"],
                           capture_output=True, text=True, timeout=5, env=env)
        top = r.stdout.strip() if r.returncode == 0 else ""
    except Exception:
        top = ""
    if top and not (out and os.path.realpath(top) == os.path.realpath(root)):
        out.append((["git", *harden, "-C", top], top))
    return out, env


def _matches_git(root, ap, data, cli):
    """True when the file's bytes equal its blob in HEAD or the index of the repo holding it — a git operation
    (merge · reset · checkout · restore) wrote it, not a hand edit. False on any doubt."""
    try:
        repos, env = _git_repos_holding(root, ap, cli)
    except Exception:
        return False
    for argv, top in repos:
        rel = os.path.relpath(ap, top)
        if rel.startswith(".."):
            continue
        try:
            r = subprocess.run([*argv, "cat-file", "--batch-check"], input=f"HEAD:{rel}\n:{rel}\n",
                               capture_output=True, text=True, timeout=5, env=env)
        except Exception:
            continue
        for line in r.stdout.splitlines():
            oid = line.split(" ", 1)[0]
            algo = {40: "sha1", 64: "sha256"}.get(len(oid))
            if not algo or " blob " not in line:
                continue
            if hashlib.new(algo, b"blob %d\0" % len(data) + data).hexdigest() == oid:
                return True
    return False


def _revert_close(ap, back, drop_closed, cli):
    """Put `status:` back on the file as it is NOW (re-read right before the write, so a line another session
    appended meanwhile survives). (True, None) written · (True, None) already not done · (False, why)."""
    try:
        with open(ap, encoding="utf-8") as f:
            cur = f.read()
    except Exception as e:
        return False, e.__class__.__name__
    if _fm_status(cur, cli) != "done":
        return True, None
    reverted = _set_fm_status(cur, back, drop_closed)
    if reverted is None:
        return False, "no frontmatter `status:` line"
    if reverted == cur:
        return True, None
    try:
        with open(ap, "w", encoding="utf-8") as f:
            f.write(reverted)
    except Exception as e:
        return False, e.__class__.__name__
    return True, None


# a Bash command that runs git (a word: `git`, `/usr/bin/git`, `"git"`) or `prdt meta` — only such a call may
# have written a ticket back to its HEAD / index bytes. Coarse on purpose: a false match only restores the
# exemption the watch had before; it never widens a block.
_GIT_CMD_RE = re.compile(r"(?:^|[\s;&|(`'\"/])(?:git|prdt\s+meta)(?=$|[\s;&|)`'\"])")


def close_watch():
    """T-1634 (header: CLOSE WATCH): after a Bash call, every ticket file changed since the last snapshot that is
    now `done` and was not goes through the Edit path's close gate; a deny puts `status:` back and blocks.
    Not judged: a file new to the snapshot (rel and id), a file whose bytes equal its git HEAD / index blob (a
    git operation wrote it), every close when no CLI resolves (one notice per session; the snapshot is still
    written so the no-change path stays fork-free)."""
    import fcntl, time
    root = os.path.realpath(os.environ.get("PRDT_CW_ROOT", ""))
    cli = prdt_cli_bin()
    if not os.path.isdir(os.path.join(root, ".prdt")):
        out_open()
    try:
        os.makedirs(os.path.dirname(CW_SNAP), exist_ok=True)
        lock = open(CW_SNAP + ".lock", "a")
        fcntl.flock(lock, fcntl.LOCK_EX)   # parallel Bash calls of one batch judge each change once
    except Exception:
        out_open()
    prev, since, snap = None, None, {}
    try:
        since = os.stat(CW_SNAP).st_mtime
        with open(CW_SNAP, encoding="utf-8") as f:
            snap = json.load(f)
        prev = snap.get("status")
        if not isinstance(prev, dict):
            prev = None
    except Exception:
        prev = None
    if not isinstance(snap, dict):
        snap = {}
    known = dict(prev or {})
    closed_l = snap.get("closed") if prev is not None else None
    closed_known = isinstance(closed_l, list)   # an older snapshot without it: a `closed:` line is never dropped
    closed = set(c for c in closed_l if isinstance(c, str)) if closed_known else set()
    noticed = [x for x in snap.get("nocli_noticed", []) if isinstance(x, str)] if isinstance(
        snap.get("nocli_noticed"), list) else []
    sid = ev.get("session_id") if isinstance(ev.get("session_id"), str) else ""
    by_id = {}
    for rel, st in known.items():
        by_id.setdefault(os.path.basename(rel)[:-3], (st, rel))
    t0 = time.time()
    denies, notices = [], []
    docs = os.path.join(root, "docs")
    cmd = tin.get("command") if isinstance(tin.get("command"), str) else ""
    git_cmd = _GIT_CMD_RE.search(cmd) is not None
    seen = set()
    for dirpath, dirs, files in os.walk(docs, followlinks=True):
        try:
            st = os.stat(dirpath)
        except Exception:
            dirs[:] = []
            continue
        if (st.st_dev, st.st_ino) in seen:   # a symlink loop or a second link to the same dir
            dirs[:] = []
            continue
        seen.add((st.st_dev, st.st_ino))
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        rdir = os.path.relpath(dirpath, root)
        if "tickets" not in rdir.split(os.sep)[1:]:
            continue
        for fn in files:
            if not _TICKET_FILE_RE.match(fn):
                continue
            ap = os.path.join(dirpath, fn)
            rel = os.path.join(rdir, fn)
            try:
                if os.path.islink(ap):
                    continue
                if prev is not None and rel in known and os.lstat(ap).st_ctime <= since:
                    continue
                with open(ap, "rb") as f:
                    data = f.read()
                text = data.decode("utf-8")
            except Exception:
                continue
            now = _fm_status(text, cli)
            has_closed = _fm_has_closed(text)
            tid = fn[:-3]
            if prev is None or (rel not in known and tid not in by_id):
                # baseline scan, or a file the snapshot never knew (a merge · checkout · new ticket): recorded only
                known[rel] = now
                (closed.add if has_closed else closed.discard)(rel)
                continue
            if rel in known:
                old, old_rel = known[rel], rel
            else:
                old, old_rel = by_id[tid]
            old_closed = old_rel in closed
            known[rel] = now
            (closed.add if has_closed else closed.discard)(rel)
            if now != "done" or old == "done":
                continue
            if not cli:
                if sid not in noticed:
                    notices.append(EFFECT_NOT_CHECKED.format(tid=tid, why="no prdt CLI was found"))
                    noticed = (noticed + [sid])[-20:]
                continue
            if git_cmd and _matches_git(root, ap, data, cli):
                continue
            res, why = effect_gate_call(cli, root, ap, text)
            if res is None:
                notices.append(EFFECT_NOT_CHECKED.format(tid=tid, why=why))
                continue
            if isinstance(res.get("notice"), str) and res["notice"]:
                notices.append(res["notice"])
            if not (isinstance(res.get("deny"), str) and res["deny"]):
                continue
            back = old if isinstance(old, str) and old else "open"
            drop = closed_known and not old_closed and has_closed
            ok, fail = _revert_close(ap, back, drop, cli)
            if ok:
                known[rel] = back
                if drop:
                    closed.discard(rel)
            tail = (CLOSE_WATCH_REVERTED if ok else CLOSE_WATCH_NOT_REVERTED).format(
                tid=tid, old=back, rel=rel, why=fail)
            denies.append(res["deny"] + " " + tail)
    try:
        tmp = f"{CW_SNAP}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"root": root, "status": known, "closed": sorted(closed), "nocli_noticed": noticed},
                      f, ensure_ascii=False)
        os.utime(tmp, (t0, t0))   # a write during this scan stays newer than the snapshot
        os.replace(tmp, CW_SNAP)
    except Exception:
        pass
    if denies:
        o = {"decision": "block", "reason": "\n".join(denies)}
        if notices:
            o["hookSpecificOutput"] = {"hookEventName": "PostToolUse", "additionalContext": "\n".join(notices)}
        print(json.dumps(o, ensure_ascii=False))
    elif notices:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                                 "additionalContext": "\n".join(notices)}}, ensure_ascii=False))
    sys.exit(0)


def override_record(post, file=None):
    """T-1527: a PO write of $PRDT_HOME/overrides/** leaves a ticket-stamped row the close check reads
    (`prdt tickets effect-check --override-pre|--override-post`; header: EFFECT CHECK). Main session only
    (no worker writes there); any failure records nothing."""
    if not is_main:
        return
    cli = prdt_cli_bin()
    if not cli:
        return
    root = os.environ.get("PRDT_CW_ROOT", "") if post is True else find_root(os.environ.get("CLAUDE_PROJECT_DIR") or cwd or "")
    if not root:
        return
    req = {"root": root, "session": ev.get("session_id"), "call": None if post == "close" else ev.get("tool_use_id"),
           "tool": tool, "file": file, "input": tin, "transcript": ev.get("transcript_path"),
           "current": json.dumps(tin, ensure_ascii=False)}
    try:
        env = dict(os.environ)
        env["PRDT_META_BACKUP"] = "0"
        subprocess.run([cli, "tickets", "effect-check", "--override-post" if post else "--override-pre"], cwd=root,
                       capture_output=True, text=True, timeout=15, env=env, input=json.dumps(req))
    except Exception:
        pass


def override_pending():
    """T-1527: this session holds a pending override capture AND an override *.md (playbooks/ included) is newer
    than the oldest capture; an unreadable path counts as pending."""
    try:
        sid = re.sub(r"[^A-Za-z0-9_.-]", "_", str(ev.get("session_id") or ""))[:120]
        caps = glob.glob(os.path.join(glob.escape(os.path.join(prdt_home_abs, "run", "override-watch")),
                                      glob.escape(sid) + "-*.json"))
        if not caps:
            return False
        oldest = min(os.stat(c).st_mtime for c in caps)
        ov = os.path.join(prdt_home_abs, "overrides")
        for f in glob.glob(os.path.join(glob.escape(ov), "*.md")) + glob.glob(os.path.join(glob.escape(ov), "playbooks", "*.md")):
            if oldest < os.stat(f).st_mtime:
                return True
        return False
    except OSError:
        return True


if CW_SNAP:
    if tool == "Bash":
        if "overrides" in (tin.get("command") if isinstance(tin.get("command"), str) else "") or override_pending():
            override_record(True)   # T-1527: before the close watch, so one call writing both is judged
        close_watch()
    out_open()

if tool != "Bash":
    target = tin.get("notebook_path") if tool == "NotebookEdit" else tin.get("file_path")
    rp = tracks_target(target, cwd, ENV0) if is_worker else None
    if rp:
        deny_tracks(rp, tool)
    rp = hooks_conf_target(target, cwd, ENV0)
    if rp:
        deny_hooks_conf(rp, tool)
    rp = settings_target(target, cwd, ENV0)
    if rp:
        deny_settings(rp, tool)
    rp = home_target(target, cwd, ENV0)
    if rp:
        deny_home(rp, tool)
    if tool in ("Write", "Edit", "MultiEdit") and isinstance(target, str) and target:
        _ot = os.path.realpath(os.path.expanduser(target) if target.startswith(("/", "~")) else os.path.join(cwd or "", target))
        if under_ci(_ot, os.path.join(prdt_home_abs, "overrides")):
            override_record(False, _ot)   # T-1527
    rp = wiki_target(target, cwd)
    if rp:
        deny_wiki(rp, tool)
    rp = shared(target, cwd)
    if rp:
        deny(rp, tool)
    if tool == "Write":
        shipped_new_ticket_gate(target)  # T-1566
    if tool in ("Write", "Edit", "MultiEdit") and is_main and isinstance(target, str) and "/tickets/" in target \
            and override_pending():
        override_record("close")   # T-1527: a pending capture of a call that exited non-zero, before the close
    if tool in ("Write", "Edit", "MultiEdit"):
        build_entry_gate(target)  # T-1497
        effect_close_gate(target)  # T-1440
        render_gate(target)  # T-1768 #18
    out_open()

# ── Bash ─────────────────────────────────────────────────────────────────────
cmd = tin.get("command")
if not isinstance(cmd, str) or not cmd.strip():
    out_open()
if "overrides" in cmd:
    override_record(False)   # T-1527: the overrides before this call, compared at its PostToolUse
STANDALONE = standalone_deploy(cmd.strip(" \t\n"))   # T-1564 · T-1844: (action, T-NNN) or None

SEPS = {";", "&&", "||", "|", "&", "|&", "\n", "{", "}"}
# T-910: a wrapper → (short flags that take a value, long flags that take a
# separate value, leading operands before the command). A value is skipped
# with its flag (`nice -n 5 rm` · `sudo -u me rm` — reading `5`/`me` as the
# command word let the real `rm` through); `timeout DURATION` likewise.
WRAPPERS = {
    "sudo": ("ugpCDrtURT", {"--user", "--group", "--prompt", "--close-from", "--chdir", "--role",
                            "--type", "--other-user", "--command-timeout", "--chroot"}, 0),
    "doas": ("uC", set(), 0),
    "nice": ("n", {"--adjustment"}, 0),
    "env": ("uCSP", {"--unset", "--chdir", "--split-string"}, 0),
    "timeout": ("sk", {"--signal", "--kill-after"}, 1),
    "gtimeout": ("sk", {"--signal", "--kill-after"}, 1),
    "caffeinate": ("tw", set(), 0),
    "stdbuf": ("ioe", {"--input", "--output", "--error"}, 0),
    "time": ("fo", {"--format", "--output"}, 0),
    "exec": ("a", set(), 0),
    "nohup": ("", set(), 0),
    "setsid": ("", set(), 0),
    "command": ("", set(), 0),
    "builtin": ("", set(), 0),
}
# bash reserved words that can front a command word (T-783: `then rm …`,
# `do rm …`, `else`/`elif`/`!` — a segment split on `;`/`&&`/… still starts
# with the keyword, not the command, unless stripped first)
KEYWORDS = {"then", "do", "else", "elif", "fi", "done", "if", "while", "until",
            "!", "in", "case", "esac", "select", "function"}
XARGS_VALUE_FLAGS = {"-I", "-n", "-P", "-L", "-l", "-s", "-a", "-d", "-E", "-J", "-i"}
# subcommands that change the checkout's index or working tree (a ref-only or
# read-only one — log, status, diff, branch, fetch, worktree — stays silent)
GIT_MUT = {"add", "commit", "checkout", "switch", "reset", "restore", "stash", "merge", "rebase",
           "apply", "am", "cherry-pick", "revert", "rm", "mv", "clean", "pull"}
MAX_SUBSHELL_DEPTH = 4  # `bash -c '…'` recursion cap (T-783)
# T-834: an interpreter whose inline program names the track records is
# denied — the generic gap (a write from inside an interpreter's own source)
# stays open for every other path, but this directory is small and named.
INTERP_RE = re.compile(r"^(python[0-9.]*|pypy[0-9.]*|node|nodejs|deno|bun|perl|ruby|php|osascript|lua|Rscript|awk|gawk)$")
JOIN_RE = re.compile(r"""['"]run['"]\s*[,/+]\s*['"]/?tracks['"]""")
ENV_KEYS = ("PRDT_HOME", "HOME")
REMOVERS = {"rm", "rmdir", "unlink", "shred"}
# T-834 grill [C]: POSIX-family shells whose `-c` (alone or combined, `-lc`)
# runs its first operand as a script.
SHELLS = {"bash", "sh", "zsh", "dash", "ksh", "mksh", "yash", "posh"}


def shell_script(args):
    """(has_c, script-or-None, operands) for a shell's own argv."""
    j, has_c = 0, False
    while j < len(args):
        a = args[j]
        if a == "--":
            j += 1
            break
        if a in ("-o", "+o", "-O", "+O", "--rcfile", "--init-file"):
            j += 2
            continue
        if a.startswith("--"):
            j += 1
            continue
        if len(a) > 1 and a[0] in "-+":
            if a[0] == "-" and "c" in a[1:]:
                has_c = True
            j += 1
            continue
        break
    rest = args[j:]
    return has_c, (rest[0] if has_c and rest else None), rest


def names_tracks(text):
    """Does an inline program mention the REAL track records directory?"""
    t = fold(text)
    for sp in (tracks_abs, os.path.join(prdt_home, "run", "tracks"), "~/.prdt/run/tracks",
               "$PRDT_HOME/run/tracks", "${PRDT_HOME}/run/tracks", ".prdt/run/tracks"):
        if fold(sp) in t:
            return True
    if "run/tracks" in t or JOIN_RE.search(text):
        tl = text.lower()
        return ("prdt_home" in tl or ".prdt" in tl or fold(prdt_home_abs) in t
                or fold(prdt_home) in t)
    return False


def scan_line(ln):
    """One line → (kept-text, heredoc-terminator-words), quote-aware (T-783):
    a `#` only opens a comment at a word boundary (real bash never treats a
    mid-word `#`, e.g. `code/a#b.txt`, as one — plain `commenters="#"` in
    shlex does, and also swallows every command after it on the line); a
    `<<`/`<<-` only opens a heredoc unquoted (real bash ignores one written
    `'a<<b'`). A `<<<` here-string is left alone (no body follows)."""
    out, words = [], []
    q = None
    i, n = 0, len(ln)
    prev_ws = True
    while i < n:
        c = ln[i]
        if q:
            out.append(c)
            if c == q:
                q = None
            i += 1
            prev_ws = False
            continue
        if c in ("'", '"'):
            q = c
            out.append(c)
            i += 1
            prev_ws = False
            continue
        if c == "\\" and i + 1 < n:
            out.append(c)
            out.append(ln[i + 1])
            i += 2
            prev_ws = False
            continue
        if c == "#" and prev_ws:
            break
        if c == "<" and i + 1 < n and ln[i + 1] == "<":
            k = i + 2
            if k < n and ln[k] == "<":  # here-string <<<
                out.append("<<<")
                i = k + 1
                prev_ws = False
                continue
            if k < n and ln[k] == "-":
                k += 1
            while k < n and ln[k] == " ":
                k += 1
            w, wq = "", None
            while k < n and (wq or ln[k] not in " \t;&|)<>"):
                if ln[k] in ("'", '"') and not wq:
                    wq = ln[k]
                elif ln[k] == wq:
                    wq = None
                else:
                    w += ln[k]
                k += 1
            w = w.strip("'\"\\")
            if w:
                words.append(w)
            out.append(ln[i:k])
            i = k
            prev_ws = False
            continue
        out.append(c)
        prev_ws = c in (" ", "\t")
        i += 1
    return "".join(out), words


def strip_heredocs(s):
    """(text-without-bodies, bodies) — bodies[k] belongs to the k-th unquoted
    `<<` operator left in the text (T-834: an interpreter reading its program
    from a heredoc, `python3 - <<EOF`, is judged on that body)."""
    lines, out, pend, bodies, cur = s.split("\n"), [], [], [], []
    for ln in lines:
        if pend:
            if ln.strip() == pend[0]:
                pend.pop(0)
                bodies.append("\n".join(cur))
                cur = []
            else:
                cur.append(ln)
            continue
        kept, words = scan_line(ln)
        out.append(kept)
        pend.extend(words)
    if pend:
        bodies.append("\n".join(cur))  # unterminated: bash reads to EOF
    return "\n".join(out), bodies


def tokens(s):
    lx = shlex.shlex(s, posix=True, punctuation_chars=";&|()<>")
    lx.whitespace = " \t\r"
    lx.whitespace_split = True
    lx.commenters = ""  # comments already stripped, quote-aware, by scan_line
    out = []
    try:
        for t in lx:
            out.append(t)
    except ValueError:
        return None
    return out


# T-1564: the commands bash runs inside `$( … )`, `` `…` `` and `<( … )` / `>( … )`. shlex reads a backtick as a
# word character and a double-quoted `"$(… "x" …)"` as one word, so those bodies never reached the parser.
def _heredoc_end(s, k):
    """`s[k:]` opens `<<[-]WORD` inside a substitution body: the index after WORD's closing line, or None when
    no such line follows (the body was stripped already, or the input is cut)."""
    m = re.match(r"<<-?[ \t]*(['\"]?)([A-Za-z0-9_.-]+)\1", s[k:])
    if not m:
        return None
    nl = s.find("\n", k)
    while nl != -1:
        e = s.find("\n", nl + 1)
        line = s[nl + 1:] if e == -1 else s[nl + 1:e]
        if line.strip() == m.group(2):
            return len(s) if e == -1 else e
        nl = e
    return None


def _close_tick(s, k):
    """Index of the backtick closing the one opened just before `s[k]` (len(s) when unclosed)."""
    while k < len(s):
        if s[k] == "\\":
            k += 2
            continue
        if s[k] == "`":
            return k
        k += 1
    return len(s)


def _close_paren(s, k):
    """Index of the `)` closing a `$(` / `<(` whose body starts at `s[k]` — quote-, nesting- and heredoc-aware
    (bash quotes afresh inside a substitution); len(s) when unclosed."""
    depth, q, n = 1, None, len(s)
    while k < n:
        c = s[k]
        if q == "'":
            if c == "'":
                q = None
        elif c == "\\":
            k += 1
        elif q == '"':
            if c == '"':
                q = None
            elif c == "$" and s[k + 1:k + 2] == "(":
                k = _close_paren(s, k + 2)
            elif c == "`":
                k = _close_tick(s, k + 1)
        elif c == "'":
            q = "'"
        elif c == '"':
            q = '"'
        elif c == "`":
            k = _close_tick(s, k + 1)
        elif c == "<" and s[k + 1:k + 2] == "<" and s[k + 2:k + 3] != "<":
            e = _heredoc_end(s, k)
            if e is not None:
                k = e
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return k
        k += 1
    return n


def subst_bodies(s):
    """[(kind, body)] for each top-level substitution bash runs in `s`: kind "cmd" = `$( … )` or `` `…` `` (also
    inside double quotes), "proc" = `<( … )` / `>( … )` (unquoted). Single-quoted, `$'…'` and backslash-escaped
    text runs nothing. Nested ones are found when the body is read in turn; `$(( … ))` is arithmetic."""
    out, q, i, n = [], None, 0, len(s)
    while i < n:
        c = s[i]
        if q == "'":
            if c == "'":
                q = None
            i += 1
            continue
        if c == "\\":
            i += 2
            continue
        if q is None and c == "'":
            q = "'"
        elif q is None and c == "$" and s[i + 1:i + 2] == "'":
            i += 2
            while i < n and s[i] != "'":
                i += 2 if s[i] == "\\" else 1
        elif c == '"':
            q = None if q == '"' else '"'
        elif c == "$" and s[i + 1:i + 2] == "(" and s[i + 2:i + 3] != "(":
            e = _close_paren(s, i + 2)
            out.append(("cmd", s[i + 2:e]))
            i = e
        elif q is None and c in "<>" and s[i + 1:i + 2] == "(":
            e = _close_paren(s, i + 2)
            out.append(("proc", s[i + 2:e]))
            i = e
        elif c == "`":
            e = _close_tick(s, i + 1)
            out.append(("cmd", re.sub(r"\\([`$\\])", r"\1", s[i + 1:e])))
            i = e
        i += 1
    return out


def printed_text(args, stdin_texts=()):
    """T-1564: what a producer command likely prints when its output is run as code (`echo … | bash`,
    `bash -c "$(…)"`, `source <(…)`): its operands after leading options, joined, `\\n` as a line break; and
    the heredoc / here-string bodies it reads. `cat file | bash` gives `file` — a script file is the second layer."""
    rest = list(args)
    while rest and rest[0].startswith("-") and rest[0] != "-":
        rest.pop(0)
    out = [" ".join(rest).replace("\\n", "\n")] if rest else []
    return out + [t for t in stdin_texts if t]


def printed_by(text):
    """`printed_text` for each simple command of a command text (a substitution body)."""
    t, bodies = strip_heredocs(text)
    toks = tokens(t.replace("\\\n", " ").replace("\n", " ; "))
    out = list(bodies)
    if toks is None:
        return out
    cur, k = [], 0
    while k <= len(toks):
        tk = toks[k] if k < len(toks) else ";"
        if tk == "<<<" and k + 1 < len(toks):
            out.append(toks[k + 1])
            k += 2
            continue
        if tk in SEPS or (tk and set(tk) <= set(";&|()<>")):
            w = strip_prefixes(cur)
            if w:
                out += printed_text(w[1:])
            cur = []
        else:
            cur.append(tk)
        k += 1
    return out


def _env_split(s, words):
    """T-1564 r4: `env -S STRING` / `--split-string=STRING` splits STRING into words (quotes honoured) that env
    reads before the rest: they go in front of `words`, in place."""
    try:
        parts = shlex.split(s)
    except ValueError:
        parts = s.split()
    words[:0] = parts


def strip_prefixes(words, assigns=None):
    """Pop leading keywords / assignments / wrapper-and-its-flags, in any
    combination (T-783: `then sudo rm …`), until the command word is first.
    Every popped assignment is appended to `assigns` as (name, value); the
    caller decides which count (T-834 grill [B]: PRDT_HOME= / HOME= as a
    reassignment; T-910: any other name as a path variable)."""
    changed = True
    while changed and words:
        changed = False
        if words[0] in KEYWORDS:
            words.pop(0)
            changed = True
            continue
        if "=" in words[0] and not words[0].startswith("=") and words[0].split("=", 1)[0].isidentifier():
            k, v = words.pop(0).split("=", 1)
            if assigns is not None:
                assigns.append((k, v))
            changed = True
            continue
        w = os.path.basename(words[0])
        if w in WRAPPERS:
            vshort, vlong, npos = WRAPPERS[w]
            words.pop(0)
            while words and words[0].startswith("-"):
                a = words.pop(0)
                if a == "--":
                    break
                if a == "-":
                    continue  # `env -` = `env -i`
                if a.startswith("--"):
                    f, eq, v = a.partition("=")
                    if w == "env" and f == "--split-string" and (eq or words):
                        _env_split(v if eq else words.pop(0), words)
                        continue
                    if a in vlong and words:
                        words.pop(0)
                    continue
                for k, c in enumerate(a[1:]):
                    if c in vshort:
                        if w == "env" and c == "S" and (k < len(a) - 2 or words):
                            # T-1564 r4: `env -S 'X=1 git push …'` runs the split string as env's own words
                            _env_split(a[k + 2:] if k < len(a) - 2 else words.pop(0), words)
                            break
                        if k == len(a) - 2 and words:
                            words.pop(0)  # `-u me`: the value is the next word
                        break             # `-n5` / `-uo`: the rest of this word is the value
            for _ in range(npos):
                if words and "=" not in words[0]:
                    words.pop(0)
            changed = True
            continue
    return words


def sub_var(path, lv):
    """T-910: a path STARTING WITH `$NAME` / `${NAME}` whose NAME this command
    assigned a value earlier (`T=~/.prdt/run/tracks; rm -rf "$T"`) → that
    value spliced in; anything else is returned unchanged."""
    if not isinstance(path, str) or not lv:
        return path
    m = re.match(r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))", path)
    if not m:
        return path
    k = m.group(1) or m.group(2)
    if k not in lv:
        return path
    return lv[k] + path[m.end():]


# ── T-1173 rule 3: a deploy command is a ship-entry event ────────────────────
# PO habit §Lifecycle "Deploy IS ship": readiness pass + stage write to `ship`
# (or an N/A-skip line in the wiki log) BEFORE the deploy work. Judged on the
# command actually run — never on prompt wording (the retired S30 tripwire
# misfired 11/11). Shapes: `git push` whose destination is `main` (a refspec
# naming it, `--all`/`--mirror`, or no refspec / `HEAD` while the repo's
# checked-out branch is main; `--tags`/`--follow-tags` or a `v<digit>…` / `refs/tags/v…` refspec,
# since a tag push ships on the deploy; `-n`/`--dry-run` ships nothing) · `git merge` while on main (promotion) ·
# `gh pr merge` · `vercel … --prod`/`promote` · `netlify deploy --prod`.
# Any session, any persona; silent outside a prdt project or in stage ship.
# Accepted gaps (documented, not guessed): a deploy run from inside an interpreter
# one-liner (python -c, node -e); a git alias or shell alias that expands to a
# push when it was set before this input; a refspec held in a variable (`git push origin $REF`); `gh api` writes
# other than those `_gh_api_ship` names.
PROD_BRANCH = "main"
PUSH_VALUE_FLAGS = {"--repo", "-o", "--push-option", "--receive-pack", "--exec"}


def git_head_branch(repo):
    """The checked-out branch of the work tree holding `repo`, read from its
    HEAD file (no git process), or None."""
    d = os.path.realpath(repo) if repo else None
    while d and d != "/":
        g = os.path.join(d, ".git")
        try:
            if os.path.isdir(g):
                hp = os.path.join(g, "HEAD")
            elif os.path.isfile(g):
                with open(g, encoding="utf-8") as f:
                    line = f.readline().strip()
                if not line.startswith("gitdir:"):
                    return None
                gd = line[len("gitdir:"):].strip()
                hp = os.path.join(gd if gd.startswith("/") else os.path.join(d, gd), "HEAD")
            else:
                d = os.path.dirname(d)
                continue
            with open(hp, encoding="utf-8") as f:
                head = f.readline().strip()
            return head[len("ref: refs/heads/"):] if head.startswith("ref: refs/heads/") else None
        except Exception:
            return None
    return None


def deny_deploy(how):
    # Placeholder wording (designer `inject-edit` owns it, deploy design D1).
    if how.startswith(PRDT_DEPLOY_HOW):
        msg = (f"[prdt deploy guard] denied {how} inside a longer input: `prdt deploy merge|push|promote <T-NNN>` runs only "
               "as the whole Bash input — no env prefix, no wrapper, no other command, no redirect. ")
    else:
        msg = (f"[prdt deploy guard] denied {how}: a deploy runs only as `prdt deploy merge|push|promote <T-NNN>`, the whole "
               "Bash input, which sends the `target:` commit of that closed `place: deploy` decision. ")
    if not is_main:
        msg += "Next: return `blocked` naming this deploy; the PO runs `prdt deploy`."
    else:
        msg += ("Next: `prdt deploy merge <T-NNN>` (dev→main PR) or `prdt deploy push <T-NNN>` (direct push) alone, "
                "after the user's deploy consent in this session.")
        if how == "Bash gh pr merge":
            msg += " A PR into a branch other than main: the user merges it themselves."
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# T-1222 C6: package runners that run a bin by name, one row per runner:
# (subcommands after which the next operand is the bin, flags that take the
# next token as their value, flags whose value is a shell command string,
# whether a bare first operand is itself the bin — `pnpm vercel`, `yarn vercel`).
# A flag in neither list may or may not take a value (pnpm `-w` does not, npm
# `-w` does): both readings are tried, so an unlisted flag never hides the bin.
_NPM_VAL = ("-p", "--package", "-w", "--workspace", "--prefix", "--registry", "--userconfig", "--cache",
            "--loglevel", "--script-shell", "--node-options")
_PNPM_VAL = ("-C", "--dir", "--filter", "-F", "--filter-prod", "--registry", "--reporter", "--loglevel",
             "--package", "--workspace-concurrency", "--changed-files-ignore-pattern", "--test-pattern")
_YARN_VAL = ("--cwd", "--registry", "-p", "--package", "--modules-folder", "--cache-folder", "--mutex",
             "--network-timeout")
_BUN_VAL = ("--cwd", "-p", "--package", "-c", "--config", "--registry")
_RUNNERS = {
    "npx": ((), _NPM_VAL, ("-c", "--call"), True),
    "npm": (("exec", "x"), _NPM_VAL, ("-c", "--call"), False),
    "pnpx": ((), _PNPM_VAL, ("-c", "--shell-mode"), True),
    "pnpm": (("dlx", "exec", "run"), _PNPM_VAL, ("-c", "--shell-mode"), True),
    "yarn": (("dlx", "exec", "run"), _YARN_VAL, (), True),
    "bunx": ((), _BUN_VAL, (), True),
    "bun": (("x", "run"), _BUN_VAL, (), True),
}
# a runner's operand subcommand that takes one more operand before the bin
_RUNNER_SUB_VALUE = {"yarn": ("workspace",)}
# package name → the bin it installs, where they differ
_PKG_BIN = {"netlify-cli": "netlify"}


def _bin_name(tok):
    """`vercel@33` · `@scope/x@1` · `./node_modules/.bin/vercel` → the bin name."""
    b = os.path.basename(tok).split("@", 1)[0]
    return _PKG_BIN.get(b, b)


def unwrap_runner(name, args, depth=0):
    """([(bin, its args)], [shell script]) for `name args`: every bin a package
    runner may run here (one reading per ambiguous flag), and every shell
    string it runs (`npm exec -c '…'`). A non-runner → ([(name, args)], [])."""
    if name not in _RUNNERS or depth > 4:
        return [(name, args)], []
    subs, vals, shells, bare = _RUNNERS[name]
    sub_vals = _RUNNER_SUB_VALUE.get(name, ())
    bins, scripts, seen = [], [], set()
    todo = [(0, False)]  # (index, a bin-running subcommand was seen)
    while todo:
        k, sub_seen = todo.pop()
        if (k, sub_seen) in seen or len(seen) > 256:
            continue
        seen.add((k, sub_seen))
        if k >= len(args):
            continue
        a = args[k]
        if a == "--":
            todo.append((k + 1, sub_seen))
            continue
        if a.startswith("-"):
            flag = a.split("=", 1)[0]
            if flag in shells:
                if "=" in a:
                    scripts.append(a.split("=", 1)[1])
                elif k + 1 < len(args):
                    scripts.append(args[k + 1])
                continue
            if "=" in a:
                todo.append((k + 1, sub_seen))
            elif flag in vals:
                todo.append((k + 2, sub_seen))
            else:  # unlisted: read as boolean AND as value-taking
                todo += [(k + 1, sub_seen), (k + 2, sub_seen)]
            continue
        if not sub_seen and a in sub_vals:
            todo.append((k + 2, sub_seen))
            continue
        if not sub_seen and a in subs:
            todo.append((k + 1, True))
            continue
        if not sub_seen and not bare and subs:
            continue
        nb, na = _bin_name(a), [x for x in args[k + 1:] if x != "--"]
        b2, s2 = unwrap_runner(nb, na, depth + 1)
        bins.extend(b2)
        scripts.extend(s2)
    return bins, scripts


_NOT_PROD = ("false", "0", "no", "off")


def _prod_flag(args, flags):
    """True when `args` holds one of `flags`, bare or `=<value>` other than false."""
    for a in args:
        f, eq, v = a.partition("=")
        if f in flags and (not eq or v.strip().lower() not in _NOT_PROD):
            return True
    return False


_HELP = ("-h", "--help")


def _help_only(rest):
    """T-1564: a deploy shape's words followed by help flags and nothing else is a read (`gh pr merge --help`).
    Anything more stays a deploy: a value-taking flag can swallow `--help` as its value (`--subject --help`)."""
    return bool(rest) and all(a in _HELP for a in rest)


_EXPANSION_RE = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|`\s*`|\$\(\s*\)")
GH_VALUE_FLAGS = ("-R", "--repo")
GH_API_VALUE_FLAGS = ("-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q",
                      "--jq", "-t", "--template", "--cache", "-p", "--preview", "--hostname")
GH_API_FIELD_FLAGS = ("-f", "--raw-field", "-F", "--field", "--input")


_GH_REPO = r"repos/[^/]+/[^/]+/"
_GH_GQL_SHIP_RE = re.compile(r"\b(?:mergePullRequest|mergeBranch|updateRefs?|enablePullRequestAutoMerge)\b")


def _gh_api_ship(args):
    """T-1564: what a `gh api` write ships, or None — `PUT …/pulls/N/merge`; r4: any write (`-X`/`--method`
    POST|PATCH|PUT|DELETE, or `-f`/`-F`/`--input` implying POST) to `repos/o/r/git/refs/heads/main`, to
    `repos/o/r/merges`, a `repos/o/r/git/refs` create naming `refs/heads/main`, a graphql merge/ref mutation.
    A GET reads."""
    method, endpoint, fields, vals, k = None, None, False, [], 0
    while k < len(args):
        a = args[k]
        f, eq, v = a.partition("=")
        if a.startswith("-X") and len(a) > 2:
            method = a[2:]
        elif f in ("-X", "--method"):
            method = v if eq else (args[k + 1] if k + 1 < len(args) else None)
        if f in GH_API_FIELD_FLAGS:
            fields = True
            vals.append(v if eq else (args[k + 1] if k + 1 < len(args) else ""))
        if a.startswith("-"):
            k += 2 if (f in GH_API_VALUE_FLAGS and not eq) else 1
            continue
        if endpoint is None:
            endpoint = a
        k += 1
    method = (method or ("POST" if fields else "GET")).upper()
    if method == "GET" or not endpoint:
        return None
    ep = re.sub(r"^[a-z]+://[^/]+", "", endpoint.split("?")[0]).lstrip("/")
    ep = re.sub(r"^api/v3/", "", ep)
    if method == "PUT" and re.search(r"(?:^|/)pulls/[^/]+/merge/?$", ep):
        return "PUT pulls/N/merge"
    if re.fullmatch(_GH_REPO + r"git/refs/heads/" + PROD_BRANCH + "/?", ep):
        return f"{method} git/refs/heads/{PROD_BRANCH}"
    if re.fullmatch(_GH_REPO + r"merges/?", ep):
        return f"{method} merges"
    if re.fullmatch(_GH_REPO + r"git/refs/?", ep) and any(
            re.search(r"(?:^|[=\s\"'])refs/heads/" + PROD_BRANCH + r"(?:$|[\s\"'])", x) for x in vals):
        return f"{method} git/refs (refs/heads/{PROD_BRANCH})"
    if ep == "graphql" and any(_GH_GQL_SHIP_RE.search(x) for x in vals):
        return "graphql merge/ref mutation"
    return None


def _ref_dst_main(r, wild=False):
    """T-1564 r4: does refspec / word `r` land on main — its destination (after `:`, `+` dropped) is `main` or
    `refs/heads/main`; with `wild`, a `*` pattern covering it (`refs/heads/*:refs/heads/*`)."""
    dst = r.rsplit(":", 1)[1] if ":" in r else r
    dst = dst.strip().lstrip("+")
    if dst in (PROD_BRANCH, "refs/heads/" + PROD_BRANCH):
        return True
    return wild and "*" in dst and (fnmatch.fnmatchcase("refs/heads/" + PROD_BRANCH, dst)
                                    or fnmatch.fnmatchcase(PROD_BRANCH, dst))


GIT_ALIASES = {}   # T-1564 r4: `git config alias.<x> <value>` seen earlier in this input → a later `git <x>` expands


def _git_cfg_ships(key, value):
    """T-1564 r4: a git config entry (from `-c`, `--config-env`, GIT_CONFIG_KEY_n or a `git config` write) that can
    push to main: an `alias.<x>` whose value is a push or names main · `remote.<r>.push` landing on main ·
    `remote.<r>.mirror` true. `value` None = not visible here (env-held) → judged on the key alone."""
    parts = key.split(".")
    sect, last = parts[0].lower(), parts[-1].lower()
    if sect == "alias" and len(parts) >= 2:
        if value is None:
            return f"Bash git alias.{parts[-1]} with a value not visible here"
        body = value[1:] if value.startswith("!") else value
        toks = tokens(body) or body.split()
        if any(t == "push" or _ref_dst_main(t) for t in toks):
            return f"Bash git alias.{parts[-1]} that pushes or names {PROD_BRANCH}"
        return None
    if sect == "remote" and len(parts) >= 3:
        if last == "push" and (value is None or _ref_dst_main(value, wild=True)):
            return f"Bash git config {key} (a push refspec onto {PROD_BRANCH})"
        if last == "mirror" and (value is None or value.strip().lower() not in _NOT_PROD):
            return f"Bash git config {key} (a mirror push includes {PROD_BRANCH})"
    return None


_GIT_CONFIG_READS = {"--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l", "--unset", "--unset-all",
                     "--rename-section", "--remove-section", "--edit", "-e", "--get-color", "--get-colorbool"}
_GIT_CONFIG_VALUE_FLAGS = {"-f", "--file", "--blob", "--type", "-t", "--default", "--comment", "--value"}


def _git_config_write(rest):
    """T-1564 r4: (key, value) that `git config <rest>` writes (`git config [opts] k v` · `--add` · `--replace-all`
    · `git config set k v`), or None for a read / unset / edit."""
    ops, k = [], 0
    while k < len(rest):
        a = rest[k]
        if a in _GIT_CONFIG_READS:
            return None
        if a == "--":
            ops += rest[k + 1:]
            break
        if a.startswith("-"):
            k += 2 if a in _GIT_CONFIG_VALUE_FLAGS else 1
            continue
        ops.append(a)
        k += 1
    if ops[:1] == ["set"]:
        ops = ops[1:]
    elif ops[:1] and ops[0] in ("get", "list", "unset", "rename-section", "remove-section", "edit"):
        return None
    return (ops[0], ops[1]) if len(ops) >= 2 else None


def git_cfg_entries(args):
    """T-1564 r4: every (key, value) a `git <args>` run sets — its global `-c k=v` / `--config-env=k=ENV`, and the
    write of a `git config …` subcommand."""
    out, j = [], 0
    while j < len(args) and args[j].startswith("-"):
        a = args[j]
        if a == "-c" and j + 1 < len(args):
            kk, eq, v = args[j + 1].partition("=")
            out.append((kk, v if eq else "true"))
            j += 2
            continue
        if a.startswith("--config-env"):
            f, eq, v = a.partition("=")
            spec = v if eq else (args[j + 1] if j + 1 < len(args) else "")
            out.append((spec.partition("=")[0], None))
            j += 1 if eq else 2
            continue
        j += 2 if a in ("-C", "--work-tree", "--git-dir", "--namespace", "--exec-path") and "=" not in a else 1
    if j < len(args) and args[j] == "config":
        w = _git_config_write(args[j + 1:])
        if w:
            out.append(w)
    return out


def deploy_shape(name, args, ecwd, heads, cfg_env=()):
    """(start-dir, description) when this simple command deploys, else None.
    `heads` = branch a `git checkout|switch` earlier in the same command left
    checked out, keyed by realpath of the repo dir. `cfg_env` = (key, value) a
    GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pair hands this command (T-1564 r4)."""
    # T-1564: an unset `$X` / `${X}` and an empty `` `` `` / `$()` inside a word expand to nothing — `git p${U}ush` is `git push`
    if any("$" in a or "`" in a for a in [name] + args):
        name, args = _EXPANSION_RE.sub("", name), [_EXPANSION_RE.sub("", a) for a in args]
    iops = [k for k, a in enumerate(args) if not a.startswith("-")] if INTERP_RE.match(name) else []
    if name == "prdt" or (iops and os.path.basename(args[iops[0]]) == "prdt"):
        # T-1564: `prdt deploy merge|push|promote …` ships or changes production; `record`, `--help` and the bare
        # group do not (nor `run`: not a CLI action, design §2.1 Q4 A)
        pa = args if name == "prdt" else args[iops[0] + 1:]
        if len(pa) >= 2 and pa[0] == "deploy" and pa[1] in DEPLOY_ACTIONS and not _help_only(pa[2:]):
            return ecwd, f"{PRDT_DEPLOY_HOW} {pa[1]}"
        return None
    if name in _RUNNERS:
        bins, _ = unwrap_runner(name, args)
        for bn, ba in bins:
            if bn not in _RUNNERS:
                r = deploy_shape(bn, ba, ecwd, heads)
                if r:
                    return r
        return None
    if name == "vercel":
        ops = [a for a in args if not a.startswith("-")]
        if (_prod_flag(args, ("--prod", "--production")) or "--target=production" in args
                or any(args[k] == "--target" and k + 1 < len(args) and args[k + 1] == "production"
                       for k in range(len(args)))
                or (ops and ops[0] == "promote")):
            if ops == ["promote"] and _help_only([a for a in args if a != "promote"]):
                return None
            return ecwd, "Bash vercel production deploy"
        return None
    if name == "netlify":
        ops = [a for a in args if not a.startswith("-")]
        if ops and ops[0] == "deploy" and _prod_flag(args, ("--prod", "--prodIfUnlocked")):
            return ecwd, "Bash netlify deploy --prod"
        return None
    if name == "gh":
        # T-1564: `-R o/r` / `--repo o/r` take a value, before or after the subcommand
        ops, k = [], 0
        while k < len(args):
            if args[k] in GH_VALUE_FLAGS:
                k += 2
                continue
            if not args[k].startswith("-"):
                ops.append(args[k])
            k += 1
        if len(ops) >= 2 and ops[0] == "pr" and ops[1] == "merge":
            if args[:2] == ["pr", "merge"] and _help_only(args[2:]):
                return None
            return ecwd, "Bash gh pr merge"
        if ops[:1] == ["api"]:
            what = _gh_api_ship(args[args.index("api") + 1:])
            if what:
                return ecwd, f"Bash gh api {what}"
        return None
    if name != "git":
        return None
    # T-1564 r4: a config this run sets (`-c alias.p='push origin dev:main'`, `git config remote.origin.push …`)
    cfg = git_cfg_entries(args)
    for kk, v in list(cfg) + list(cfg_env):
        what = _git_cfg_ships(kk, v)
        if what:
            return ecwd, what
    aliases = dict(GIT_ALIASES)
    for kk, v in list(cfg_env) + cfg:
        p = kk.split(".")
        if p[0].lower() == "alias" and len(p) >= 2 and v is not None:
            aliases[p[-1].lower()] = v
    repo, j = ecwd, 0
    while j < len(args) and args[j].startswith("-"):
        a = args[j]
        if a in _HELP:
            return None   # `git --help push` shows help
        if a in ("-C", "--work-tree") and j + 1 < len(args):
            d = os.path.expanduser(args[j + 1])
            repo = d if d.startswith("/") else (os.path.join(repo, d) if repo else None)
            j += 2
            continue
        j += 2 if a in ("-c", "--git-dir") else 1
    sub = args[j] if j < len(args) else ""
    rest = args[j + 1:]
    if sub == "config":
        w = _git_config_write(rest)
        p = w[0].split(".") if w else []
        if w and p[0].lower() == "alias" and len(p) >= 2:
            GIT_ALIASES[p[-1].lower()] = w[1]   # a later `git <x>` in this input expands it
    for _ in range(4):   # T-1564 r4: a git alias set in this input expands (a `!` one runs its body: read as a command)
        v = aliases.get(sub.lower()) if sub else None
        if v is None or v.startswith("!"):
            break
        at = tokens(v) or v.split()
        if not at:
            break
        sub, rest = at[0], at[1:] + rest
    if sub in ("push", "merge") and _help_only(rest):
        return None   # T-1564: `git push --help` is a read
    key = os.path.realpath(repo) if repo else None

    def head():
        if key in heads:
            return heads[key]
        return git_head_branch(repo)

    if sub in ("checkout", "switch") and key:
        k, br = 0, None
        while k < len(rest):
            a = rest[k]
            if a in ("-b", "-B", "-c", "-C", "--orphan") and k + 1 < len(rest):
                br = rest[k + 1]
                break
            if a == "--":
                break
            if not a.startswith("-"):
                br = a
                break
            k += 1
        if br:
            heads[key] = br
        return None
    if sub == "merge":
        if any(a in ("--abort", "--quit", "--continue") for a in rest):
            return None
        if [a for a in rest if not a.startswith("-")] and head() == PROD_BRANCH:
            return repo, "Bash git merge into main"
        return None
    if sub != "push":
        return None
    pos, k, every, tags = [], 0, False, False
    while k < len(rest):
        a = rest[k]
        if a in PUSH_VALUE_FLAGS:
            k += 2
            continue
        if a == "--dry-run" or (a.startswith("-") and not a.startswith("--") and "n" in a[1:]):
            return None  # a dry run ships nothing
        if a in ("--all", "--mirror", "--branches"):
            every = True
        elif a in ("--tags", "--follow-tags"):
            tags = True
        elif a == "--":
            pos.extend(rest[k + 1:])
            break
        elif not a.startswith("-"):
            pos.append(a)
        k += 1
    if every:
        return repo, "Bash git push --all/--mirror (includes main)"
    if tags:
        return repo, "Bash git push --tags/--follow-tags (a tag push ships on the deploy)"
    refspecs = pos[1:]
    if not refspecs:
        return (repo, "Bash git push of the checked-out main") if head() == PROD_BRANCH else None
    for r in refspecs:
        dst = r.split(":", 1)[1] if ":" in r else r
        dst = dst.lstrip("+")
        if re.match(r"(?:refs/tags/)?v[0-9]", dst):
            return repo, "Bash git push of a v* tag (a tag push ships on the deploy)"
        if dst in (PROD_BRANCH, "refs/heads/" + PROD_BRANCH):
            return repo, f"Bash git push to {PROD_BRANCH}"
        if dst == "HEAD" and ":" not in r and head() == PROD_BRANCH:
            return repo, "Bash git push of the checked-out main"
    return None


# T-1439: the settings file the whole Bash input names literally (`settings_mention`), and the variables a loop or
# `read` fills from input — a write target filled in at run time (`{}` from xargs / find -exec, `$1` in `sh -c`,
# `$f` from `for` / `read`, `$( … )`) is judged as that file. A command naming none passes such a target.
MENTION = None
LOOPVARS = set()
_DIFF_PATH_RE = re.compile(r"^(?:\+\+\+|---|diff --git|rename to|copy to|\*\*\*)\s+(.*)$", re.M)


def patch_touches(args, stdin_texts, stdin_files, base, env, lv, how, git=False):
    """T-1439: `patch` / `git apply` whose ORIGINAL file operand, or whose diff (heredoc, here-string, `< F`,
    `-i F`, a `git apply F` operand) names a Claude Code settings file → denied."""
    texts, files, j = list(stdin_texts), list(stdin_files), 0
    while j < len(args):
        a = args[j]
        if a in ("-i", "--input") and j + 1 < len(args):
            files.append(args[j + 1])
            j += 2
            continue
        if a.startswith("--input="):
            files.append(a.split("=", 1)[1])
        elif not a.startswith("-"):
            if git:
                files.append(a)
            else:
                rp = settings_target(sub_var(a, lv), base, env) or indirect_settings(sub_var(a, lv), base, env)
                if rp:
                    deny_settings(rp, how)
                files.append(a)   # `patch ORIG PATCHFILE`: the second operand is the diff
        j += 1
    for f in files:
        r = _resolve_target(sub_var(f, lv), base, env)
        if r and r[0] == "path" and os.path.isfile(r[1]):
            try:
                with open(r[1], encoding="utf-8", errors="replace") as fh:
                    texts.append(fh.read(1 << 20))
            except OSError:
                pass
    for t in texts:
        for m in _DIFF_PATH_RE.finditer(t):
            for w in m.group(1).split():
                w = w.split("\t")[0]
                for cand in (w, w[2:] if w[:2] in ("a/", "b/") else w):
                    lw = fold(cand)
                    if "settings" not in lw and "claudecode" not in lw:
                        continue
                    rp = settings_target(cand, base, env)
                    if rp:
                        deny_settings(rp, f"{how} via its diff")


def indirect_settings(path, base, env):
    if not isinstance(path, str) or not path:
        return None
    if path.startswith("$(") or path.startswith("`"):
        hit = settings_mention(path[2:] if path.startswith("$(") else path[1:], base, env)
        if hit:
            return hit
    if not MENTION:
        return None
    if path in ("$", "`") or "{}" in path or re.search(r"\$\{?[0-9@*]", path):
        return MENTION
    m = re.match(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)", path)
    if m and m.group(1) in LOOPVARS:
        return MENTION
    return None


# T-1768 #47: a worker runs a script only from its own `<scratchpad>/<dispatch_id>/` — the scratchpad root is shared
# across sessions, and a common name there (`run.sh` · `probe.py`) may be another dispatch's.
SCRIPT_INTERP_RE = re.compile(r"^(python[0-9.]*|pypy[0-9.]*|node|nodejs|tsx|ts-node|bun|deno|perl|ruby)$")
INTERP_INLINE = {"-c", "-m", "-e", "-p", "--eval", "--print"}   # program text or a module, never a file
INTERP_VALUE = {"-W", "-X", "-r", "--require", "--import", "--loader", "--experimental-loader", "-C",
                "--conditions", "--env-file", "--config", "--tsconfig"}


def script_operand(words, name, args):
    """The script file a simple command runs, or None."""
    if name in SHELLS:
        has_c, _s, rest = shell_script(args)
        return None if has_c or not rest else rest[0]
    if name in ("source", "."):
        return args[0] if args else None
    if SCRIPT_INTERP_RE.match(name):
        j = 0
        while j < len(args):
            a = args[j]
            if a in INTERP_INLINE or a.split("=", 1)[0] in ("--eval", "--print"):
                return None
            if a == "--":
                return args[j + 1] if j + 1 < len(args) else None
            if a.startswith("-"):
                j += 2 if a in INTERP_VALUE else 1
                continue
            if name in ("deno", "bun") and a == "run":
                j += 1
                continue
            return a
        return None
    return words[0] if "/" in words[0] else None


def scratch_run_gate(words, name, args, base, lv, stdin_files=()):
    if not is_worker or not words:
        return
    op = script_operand(words, name, args)
    if not op and name in SHELLS and stdin_files and not shell_script(args)[0]:
        op = stdin_files[0]   # `bash < x.sh` runs x.sh
    if not op:
        return
    op = sub_var(op, lv)
    if has_unresolved_ref(op):
        return
    p = os.path.expanduser(expand_pwd(op, base))
    if not p.startswith("/"):
        if not base:
            return
        p = os.path.join(base, p)
    parts = os.path.realpath(p).split("/")
    hits = [k for k, c in enumerate(parts) if fold(c) == "scratchpad"]
    if not hits:
        return
    did = own_dispatch_id()
    if not did:
        return
    if any(k + 1 < len(parts) and fold(parts[k + 1]) == fold(did) for k in hits):
        return
    rp = os.path.realpath(p)
    msg = (f"[prdt scratch guard] denied Bash run of {rp}: outside your dispatch's folder, it may be "
           f"another dispatch's script. Next: write it under <scratchpad>/{did}/ and run it there.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# T-1808 F3: `prdt settings set|unset hook.*` switches a prdt hook on or off. runtime-writes.md allows it only on
# the user's explicit instruction, and the one gate the CLI meets (the keychain allow dialog) does not say who
# asked. So an event that carries an agent_type (any persona, the PO included, any other subagent) is denied, and
# the user runs it in their own terminal (no hook event there). An event with no agent_type is left as it was.
def settings_hook_gate(name, args):
    if CW_SNAP or not (isinstance(atype, str) and atype):
        return
    if any("$" in a or "`" in a for a in [name] + args):
        name, args = _EXPANSION_RE.sub("", name), [_EXPANSION_RE.sub("", a) for a in args]
    ops = [a for a in args if not a.startswith("-")]
    # `prdt_cli.py` has a __main__ and runs the same settings command; an interpreter flag may take a value
    # (`python3 -X utf8 prdt_cli.py`), so the script is the first operand whose basename matches
    if name in ("prdt", "prdt_cli.py"):
        pa = ops
    elif INTERP_RE.match(name):
        k = next((i for i, o in enumerate(ops) if os.path.basename(o) in ("prdt", "prdt_cli.py")), None)
        if k is None:
            return
        pa = ops[k + 1:]
    else:
        return
    if len(pa) < 3 or pa[0] != "settings" or pa[1] not in ("set", "unset") or not pa[2].lower().startswith("hook."):
        return
    msg = None
    hd = os.environ.get("PRDT_WG_HOOKS") or "."
    for cand in (os.path.join(hd, "..", "bin", "prdt-messages.json"), os.path.join(hd, "..", "prdt-messages.json")):
        try:
            with open(cand, encoding="utf-8") as f:
                t = (json.load(f).get("en") or {}).get("hooks.worktree-guard.settings-hook")
            if isinstance(t, str) and t:
                msg = t
                break
        except Exception:
            continue
    msg = msg or ("[prdt write guard] Denied: `prdt settings set|unset hook.*` switches prdt hooks, and an agent "
                  "session (the PO included) never runs it (T-1808). If the user wants this change, they run the "
                  "same command in their own terminal. Tell the user that.")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": "deny",
                                             "permissionDecisionReason": msg}}))
    sys.exit(0)


# T-1768 #71: a meta file (`.prdt/config.json` `meta.allowlist`, under a root holding `.prdt/meta.git` and a
# `code.dir`) belongs to the meta repository; `git add|commit` naming one without a meta git-dir writes it into the
# code repository.
COMMIT_VALUE = {"-m", "-F", "-C", "-c", "-t", "--message", "--file", "--reuse-message", "--reedit-message",
                "--template", "--author", "--date", "--trailer", "--fixup", "--squash", "--cleanup",
                "--pathspec-from-file"}
COMMIT_VALUE_SHORT = "mFCct"
_META_ROOTS = {}


def meta_root_of(ap):
    """(root, allowlist) for the nearest ancestor of `ap` holding `.prdt/meta.git` + a `code.dir`, or None."""
    d = ap
    while d and d != "/":
        if d in _META_ROOTS:
            return _META_ROOTS[d]
        hit = None
        if os.path.isdir(os.path.join(d, ".prdt", "meta.git")):
            try:
                with open(os.path.join(d, ".prdt", "config.json"), encoding="utf-8") as f:
                    cfg = json.load(f) or {}
                cd_ = (cfg.get("code") or {}).get("dir")
                al = (cfg.get("meta") or {}).get("allowlist")
                if isinstance(cd_, str) and cd_.strip() and isinstance(al, list):
                    hit = (d, [x.strip().strip("/") for x in al if isinstance(x, str) and x.strip().strip("/")])
            except Exception:
                pass
        if hit:
            _META_ROOTS[d] = hit
            return hit
        d = os.path.dirname(d)
    return None


def meta_commit_gate(sub, rest, gcwd, lv):
    """`rest` = git's argv after the subcommand."""
    ops, k, dd = [], 0, False
    while k < len(rest):
        a = rest[k]
        if dd or not a.startswith("-") or a == "-":
            ops.append(a)
        elif a == "--":
            dd = True
        elif sub == "commit" and not a.startswith("--") and a[-1] in COMMIT_VALUE_SHORT and \
                all(c.isalpha() for c in a[1:]):
            k += 1   # `-m msg` · `-am msg` · `-F f`: the last letter takes the next word
        elif a in (COMMIT_VALUE if sub == "commit" else {"--pathspec-from-file"}):
            k += 1
        k += 1
    for a in ops:
        a = sub_var(a, lv)
        if a.startswith(":") or has_unresolved_ref(a) or not gcwd:
            continue
        p = os.path.expanduser(expand_pwd(a, gcwd))
        ap = os.path.realpath(p if p.startswith("/") else os.path.join(gcwd, p))
        mr = meta_root_of(ap)
        if not mr:
            continue
        mroot, allow = mr
        rel = os.path.relpath(ap, mroot)
        ent = next((e for e in allow if rel == e or rel.startswith(e + "/")), None)
        if ent is None and IS_DARWIN:
            ent = next((e for e in allow if fold(rel) == fold(e) or fold(rel).startswith(fold(e) + "/")), None)
        if ent is None:
            continue
        msg = (f"[prdt meta-commit guard] denied Bash git {sub} {rel}: a meta file (meta.allowlist `{ent}`) "
               f"would land in the code repository. "
               f"Next: `git --git-dir={mroot}/.prdt/meta.git --work-tree={mroot} {sub} …`.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                 "permissionDecision": "deny",
                                                 "permissionDecisionReason": msg}}))
        sys.exit(0)


def run_command(raw_cmd, base_cwd, depth, sh, ch, lv=None):
    """`sh` = PRDT_HOME / HOME as this shell expands `$VAR` / `~`; `ch` = as a
    child process sees them (exported). Both are mutated in place by a real
    assignment (T-834 grill [B]); a caller passes copies where bash would.
    `lv` (T-910) = every other variable this command assigned a value
    (`T=…` · `export T=…`), followed where a target starts with `$T`."""
    if lv is None:
        lv = {}
    if depth > MAX_SUBSHELL_DEPTH or not isinstance(raw_cmd, str):
        return
    text, bodies = strip_heredocs(raw_cmd)
    # T-1564: every substitution body is a command of its own (read on top of the text below, which still
    # sees an unquoted `$( … )` as a subshell — a second reading can only add a deny that is real)
    substs = subst_bodies(text)
    for _k, body in substs:
        run_command(body, base_cwd, depth + 1, dict(sh), dict(ch), dict(lv))
    text = text.replace("\\\n", " ").replace("\n", " ; ")
    hd_idx = 0
    toks = tokens(text)
    if toks is None:
        return

    # group into simple commands; "(" / ")" become their own marker segments
    # so a subshell's `cd` (T-783: `(cd code) ; touch rel.txt`) scopes to it
    # shlex merges adjacent punctuation (`);` · `&&(`): split a paren out
    toks = [x for t in toks for x in (
        re.findall(r"[()]|[^()]+", t) if t and set(t) <= set(";&|()") and set(t) & set("()") else [t])]
    segs, cur, piped, pipe_next = [], [], set(), False   # piped: indexes of segs fed by a `|` (T-1564)
    for t in toks:
        if t in ("(", ")"):
            if cur:
                segs.append(cur)
                cur = []
            segs.append([t])
            continue
        if t in SEPS or (t and set(t) <= set(";&|()") and not set(t) & set("<>")):
            if cur:
                segs.append(cur)
            cur = []
            pipe_next = t in ("|", "|&")
        else:
            if not cur and pipe_next:
                piped.add(len(segs))
            pipe_next = False
            cur.append(t)
    if cur:
        segs.append(cur)
    # T-1564: a shell or `source` reading code from a process substitution (`bash < <(echo …)`, `source <(…)`)
    # runs what that body prints
    code_reader = False
    for sg in segs:
        if "<(" in sg:
            w = strip_prefixes([x for x in sg if x not in ("<", "<(")])
            code_reader = code_reader or (bool(w) and os.path.basename(w[0]) in SHELLS | {"source", "."})
    if code_reader:
        for _k, body in substs:
            if _k == "proc":
                for pt in printed_by(body):
                    run_command(pt, base_cwd, depth + 1, dict(sh), dict(ch), dict(lv))

    ecwd = base_cwd
    heads = {}
    paren_stack, dir_stack = [], []

    def check(path, how, base=None, removal=False, purge=False):
        b = base if base is not None else ecwd
        path = sub_var(path, lv)
        hit = indirect_settings(path, b, sh)
        if hit:
            deny_settings(hit, f"{how} (run-time target; the command names it)")
        rp = tracks_target(path, b, sh, removal) if is_worker else None
        if rp:
            deny_tracks(rp, how)
        rp = hooks_conf_target(path, b, sh, purge)
        if rp:
            deny_hooks_conf(rp, how)
        rp = settings_target(path, b, sh, purge)
        if rp:
            deny_settings(rp, how)
        rp = home_target(path, b, sh, purge)
        if rp:
            deny_home(rp, how)
        rp = wiki_target(path, b)
        if rp:
            deny_wiki(rp, how)
        rp = shared(path, b)
        if rp:
            deny(rp, how)

    def set_var(k, v):
        if k == "PWD":
            return
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        lv[k] = sub_var(v, lv)

    last = None   # (args, stdin texts) of the previous simple command — a pipe's producer (T-1564)
    for si, seg in enumerate(segs):
        if seg == ["("]:
            paren_stack.append((ecwd, dict(sh), dict(ch), dict(lv)))
            continue
        if seg == [")"]:
            if paren_stack:
                ecwd, s0, c0, l0 = paren_stack.pop()
                sh.clear(); sh.update(s0)
                ch.clear(); ch.update(c0)
                lv.clear(); lv.update(l0)
            continue
        if seg and seg[0] == "[[":
            # `[[ … ]]`: `>` / `<` inside are string comparisons, not
            # redirects (T-783: `[[ "a" > "b" ]]` is not a write to "b")
            continue
        words, i, stdin_texts, stdin_files = [], 0, [], []
        while i < len(seg):
            t = seg[i]
            # redirect operators (punctuation_chars splits `2>` into "2" + ">")
            if t in (">", ">>", ">|", "&>", "&>>") or (t and set(t) <= set("<>&|") and ">" in t):
                if words and words[-1].isdigit() and t.startswith(">"):
                    words.pop()
                if i + 1 < len(seg):
                    tgt = seg[i + 1]
                    if not t.endswith("&") and not tgt.startswith("&"):  # `>&2` / `2>&1` name an fd
                        check(tgt, "Bash redirect")
                    i += 2
                    continue
                i += 1
                continue
            if t == "<<":
                if hd_idx < len(bodies):
                    stdin_texts.append(bodies[hd_idx])
                hd_idx += 1
                i += 2
                continue
            if t == "<<<":
                if i + 1 < len(seg):
                    stdin_texts.append(seg[i + 1])
                i += 2
                continue
            if t == "<":
                if i + 1 < len(seg):
                    stdin_files.append(seg[i + 1])
                i += 2
                continue
            words.append(t)
            i += 1
        assigns = []
        words = strip_prefixes(words, assigns)
        if not words:
            # a bare `X=v` changes this shell; the child sees it when X is
            # exported (HOME always is; PRDT_HOME when set or exported before)
            for k, v in assigns:
                if k not in ENV_KEYS:
                    set_var(k, v)
                    continue
                rv = _resolve_literal(v, sh, ecwd)
                sh[k] = rv
                if k == "HOME" or k in ch or os.environ.get(k):
                    ch[k] = rv
            continue
        xrep = None   # T-1564: xargs feeds its input as more operands, or in place of a -I/-J/-i string
        if words and os.path.basename(words[0]) == "xargs":
            words.pop(0)
            xrep = ""
            while words and words[0].startswith("-") and words[0] != "-":
                f = words.pop(0)
                if f == "--":
                    break
                if f in ("-I", "-J") and words:
                    xrep = words.pop(0)
                elif f[:2] in ("-I", "-J") and len(f) > 2:
                    xrep = f[2:]
                elif f == "-i" or f.startswith("--replace"):
                    xrep = f.partition("=")[2] or "{}"
                elif f.startswith("-i"):
                    xrep = f[2:]
                elif f in XARGS_VALUE_FLAGS and words:
                    words.pop(0)
            words = strip_prefixes(words, assigns)
        if not words:
            continue
        if xrep is not None and MENTION:
            # T-1439: xargs fills its input in as `{}` (or appends it): read the command with that slot as a
            # target filled from the settings path the command names
            run_command(shlex.join([w.replace(xrep, "{}") for w in words] if xrep else words + ["{}"]),
                        ecwd, depth + 1, dict(sh), dict(ch), dict(lv))
        if words[0] in ("for", "select") and len(words) >= 2:
            # T-1439: `for f in .claude/settings.json; do … > $f` — the loop variable takes the settings item
            items = words[3:] if words[2:3] == ["in"] else []
            hit = next((x for x in items if settings_target(sub_var(x, lv), ecwd, sh)), None)
            if hit is not None:
                lv[words[1]] = sub_var(hit, lv)
            else:
                LOOPVARS.add(words[1])
            continue
        name, args = os.path.basename(words[0]), words[1:]
        prev, last = last, (args, stdin_texts)
        scratch_run_gate(words, name, args, ecwd, lv, stdin_files)   # T-1768 #47
        settings_hook_gate(name, args)   # T-1808 F3
        if name in ("read", "mapfile", "readarray"):
            LOOPVARS.update(a for a in args if not a.startswith("-") and a.isidentifier())
        ops = [a for a in args if not a.startswith("-")]
        # a prefix assignment reaches this command's child only — never its
        # own arguments' expansion, never a later command
        env = dict(ch)
        for k, v in assigns:
            if k in ENV_KEYS:
                env[k] = _resolve_literal(v, sh, ecwd)
        if name == "unset":
            for a in ops:
                lv.pop(a, None)
            continue
        if name == "export":
            for a in args:
                k, eq, v = a.partition("=")
                if k not in ENV_KEYS:
                    if eq and k.isidentifier():
                        set_var(k, v)
                elif k in ENV_KEYS:
                    if eq:
                        sh[k] = ch[k] = _resolve_literal(v, sh, ecwd)
                    elif k in sh:
                        ch[k] = sh[k]
            continue
        if name == "cd":
            # T-786 (code review #3): bare `cd` (no operand) goes to $HOME,
            # same as real bash — leaving ecwd unchanged let a later relative
            # write resolve against the OLD cwd and false-deny inside it.
            nd = os.path.expanduser(sub_var(ops[0], lv)) if ops else os.path.expanduser("~")
            if nd.startswith(("$PRDT_HOME", "${PRDT_HOME}", "$HOME", "${HOME}")):
                # T-1439: `cd $PRDT_HOME/run && ln hooks-conf.sha256 …` — the home prefix as bash expands it
                r = _resolve_target(nd, ecwd, sh)
                nd = r[1] if r and r[0] == "path" else nd
            ecwd = nd if nd.startswith("/") else (os.path.join(ecwd, nd) if ecwd else None)
            continue
        if name == "pushd":
            if ops:
                nd = os.path.expanduser(sub_var(ops[0], lv))
                dir_stack.append(ecwd)
                ecwd = nd if nd.startswith("/") else (os.path.join(ecwd, nd) if ecwd else None)
            continue
        if name == "popd":
            if dir_stack:
                ecwd = dir_stack.pop()
            continue
        if name in SHELLS:
            has_c, script, rest = shell_script(args)
            if has_c:
                if script is not None:
                    run_command(script, ecwd, depth + 1, dict(env), dict(env), dict(lv))
                    # T-1564: `bash -c "$(…)"` runs what the substitution prints
                    for _k, body in subst_bodies(script):
                        for pt in printed_by(body):
                            run_command(pt, ecwd, depth + 1, dict(env), dict(env), dict(lv))
                continue
            if si in piped and prev and (not rest or rest[0] in ("-", "/dev/stdin")):
                # T-1564: `echo '…' | bash` runs what the producer prints
                for pt in printed_text(*prev):
                    run_command(pt, ecwd, depth + 1, dict(env), dict(env), dict(lv))
                continue
            if stdin_texts and not rest:
                # T-834: `bash <<EOF … EOF` runs the body as a script
                for st in stdin_texts:
                    run_command(st, ecwd, depth + 1, dict(env), dict(env), dict(lv))
                continue
        if name == "eval":
            # T-786 (F5): `eval "echo x > code/a"` hides its redirect inside a
            # single quoted token, invisible to the outer redirect scan —
            # recurse into the reassembled body like `bash -c` does.
            if args:
                run_command(" ".join(args), ecwd, depth + 1, sh, ch, lv)
                for _k, body in subst_bodies(" ".join(args)):   # T-1564: `eval "$(…)"` runs what it prints
                    for pt in printed_by(body):
                        run_command(pt, ecwd, depth + 1, dict(sh), dict(ch), dict(lv))
            continue
        if name in ("source", ".") and si in piped and prev and ops[:1] == ["/dev/stdin"]:
            for pt in printed_text(*prev):   # T-1564: `echo '…' | source /dev/stdin`
                run_command(pt, ecwd, depth + 1, sh, ch, lv)
            continue
        if INTERP_RE.match(name):
            # T-1439: an inline program (-c/-e, heredoc, here-string) naming a Claude Code settings file + a write verb
            ptext = " ".join(args + stdin_texts)
            if name == "osascript":
                for m in re.finditer(r'do\s+shell\s+script\s+"((?:[^"\\]|\\.)*)"', ptext, re.I):
                    run_command(re.sub(r'\\(.)', r'\1', m.group(1)), ecwd, depth + 1, dict(env), dict(env), dict(lv))
            hit = names_settings_write(ptext, ecwd, sh)
            if hit:
                deny_settings(hit, f"Bash {name} inline program writing")
        if is_worker and INTERP_RE.match(name) and same_home(env):
            # T-834: the inline program (-c/-e argument, heredoc, here-string)
            if names_tracks(" ".join(args + stdin_texts)):
                deny_tracks(tracks_abs, f"Bash {name} program naming the track records")
        if is_worker and (name == "prdt" or (INTERP_RE.match(name) and ops and os.path.basename(ops[0]) == "prdt")):
            # T-834: `prdt track open|merge|drop` writes or removes the record —
            # PO acts (contracts/git.md); a worker may still run `review`.
            # T-1264: `land` = the alias of `merge` through v1.16 (refused from v1.17, T-1691), still denied alike: an older install or checkout may still run it.
            pa = [a for a in (args if name == "prdt" else args[args.index(ops[0]) + 1:]) if not a.startswith("-")]
            if len(pa) >= 2 and pa[0] == "track" and pa[1] in ("open", "merge", "land", "drop") and same_home(env):
                deny_tracks(tracks_abs, f"Bash prdt track {pa[1]} (a PO command)")
        if is_worker and not CW_SNAP and same_home(env):
            # T-608: a worker never installs into the real runtime mirror — `install.sh` /
            # `prdt-install.sh` run directly, through a shell or interpreter, or via `prdt update`
            # (which re-runs install.sh). A scratch PRDT_HOME / HOME (installer tests) is silent.
            _ib = lambda w: os.path.basename(w) in ("install.sh", "prdt-install.sh")
            if _ib(words[0]) or ((name in SHELLS or INTERP_RE.match(name)) and any(_ib(o) for o in ops[:1])):
                deny_install(f"Bash {name} {' '.join(ops[:1])}".strip())
            if name == "prdt" and [a for a in args if not a.startswith("-")][:1] == ["update"]:
                deny_install("Bash prdt update (re-runs install.sh)")
        if name in _RUNNERS:
            # T-1222: `npm exec -c '…'` · `npx -c '…'` run a shell string, read like `bash -c`
            for scr in unwrap_runner(name, args)[1]:
                run_command(scr, ecwd, depth + 1, dict(env), dict(env), dict(lv))
        if name == "git":
            # T-1564 (deploy design §2.3 qa3): a git exec option runs its value as a command — read it like `bash -c`
            gsub = next((a for a in args if not a.startswith("-")), "")
            short_u = gsub in ("ls-remote", "fetch", "clone", "pull")
            for k, a in enumerate(args):
                f, eq, v = a.partition("=")
                if f in ("--upload-pack", "--receive-pack", "--exec") or (short_u and a == "-u"):
                    scr = v if eq else (args[k + 1] if k + 1 < len(args) else None)
                    if scr:
                        run_command(scr, ecwd, depth + 1, dict(env), dict(env), dict(lv))
            # T-1564 r4: a `!` alias this run sets runs its body as a shell command
            for kk, v in git_cfg_entries(args):
                if kk.lower().startswith("alias.") and v and v.startswith("!"):
                    run_command(v[1:], ecwd, depth + 1, dict(env), dict(env), dict(lv))
        if name == "find":
            # T-1564: `find … -exec|-execdir|-ok|-okdir CMD … ;|+` runs CMD (the tokenizer already split off an `\;`)
            k = 0
            while k < len(args):
                if args[k] in ("-exec", "-execdir", "-ok", "-okdir"):
                    j = k + 1
                    while j < len(args) and args[j] not in (";", "+"):
                        j += 1
                    if k + 1 < j:
                        run_command(shlex.join(args[k + 1:j]), ecwd, depth + 1, dict(env), dict(env), dict(lv))
                    k = j
                k += 1
        cfg_env = ()
        if name == "git":
            # T-1564 r4: GIT_CONFIG_COUNT/KEY_n/VALUE_n hand git a config, like `-c` (prefix or earlier assignment)
            ev = dict(lv)
            ev.update(assigns)
            cfg_env = tuple((v, ev.get("GIT_CONFIG_VALUE_" + k[len("GIT_CONFIG_KEY_"):]))
                            for k, v in ev.items() if re.fullmatch(r"GIT_CONFIG_KEY_[0-9]+", k))
        if xrep is None:
            dep = deploy_shape(name, args, ecwd, heads, cfg_env)
        else:
            # T-1564: read the input xargs supplies as `main` (or `origin main`) — the value that makes a push or
            # merge a deploy
            dep = None
            for dargs in (([a.replace(xrep, "main") for a in args],) if xrep else
                          (args + ["main"], args + ["origin", "main"])):
                dep = dep or deploy_shape(name, dargs, ecwd, heads)
        if dep:
            proot = find_root(dep[0] or cwd)
            if proot:
                # T-1564 (deploy design §2.2): only the standalone `prdt deploy …` (the WHOLE input) passes, and
                # then only once its decision folder's version has entered ship
                if dep[1].startswith(PRDT_DEPLOY_HOW) and STANDALONE and depth == 0:
                    hit = ship_entry_gate(proot, STANDALONE[1])
                    if hit:
                        deny_ship_entry(STANDALONE[0], STANDALONE[1], hit)
                else:
                    deny_deploy(dep[1])
        if name == "tee":
            for a in ops:
                check(a, "Bash tee")
        elif name in ("rm", "rmdir", "mkdir", "touch", "truncate", "unlink", "shred"):
            for j, a in enumerate(args):
                if a.startswith("-"):
                    continue
                if name == "truncate" and j > 0 and args[j - 1] in ("-s", "--size", "-r", "--reference"):
                    continue
                check(a, f"Bash {name}", removal=name in REMOVERS, purge=name in REMOVERS)
        elif name in ("chmod", "chown", "chgrp"):
            for a in ops[1:]:
                check(a, f"Bash {name}")
        elif name == "install" and any(a == "--directory" or (a.startswith("-") and not a.startswith("--")
                                                              and "d" in a[1:]) for a in args):
            # T-834 fix2: `install -d DIR…` creates every operand, like mkdir
            j = 0
            while j < len(args):
                a = args[j]
                if a in ("-m", "-o", "-g", "--mode", "--owner", "--group"):
                    j += 2
                    continue
                if not a.startswith("-"):
                    check(a, "Bash install -d")
                j += 1
        elif name in ("cp", "mv", "install", "ln", "link", "rsync", "ditto"):
            dest, uses_target_flag = None, False
            for j, a in enumerate(args):
                if a in ("-t", "--target-directory") and j + 1 < len(args):
                    dest, uses_target_flag = args[j + 1], True
                elif a.startswith("--target-directory="):
                    dest, uses_target_flag = a.split("=", 1)[1], True
            if dest is None and len(ops) >= 2:
                dest = ops[-1]
            if dest is not None:
                # T-834 grill [D]: a destination DIRECTORY holding run/tracks
                # (run/, $PRDT_HOME) receives a copied-in tracks/ tree
                check(dest, f"Bash {name}", removal=name != "ln")
            # T-1439: a link to a settings file is a second name to write it through; a file or tree copied
            # INTO a directory lands under its own basename (`cp x/settings.json ~/.claude/`)
            srcs0 = ops if uses_target_flag else ops[:-1]
            # T-1439: a hard link is a second name for the same bytes — `cp -l` · `cp -al` · `rsync --link-dest`
            # with a settings file, or a dir holding one, as its source
            lsrc = []
            if name == "cp" and any(a == "--link" or (a.startswith("-") and not a.startswith("--") and "l" in a[1:])
                                    for a in args):
                lsrc = srcs0
            if name == "rsync":
                for j, a in enumerate(args):
                    if a.startswith("--link-dest="):
                        lsrc = lsrc + [a.split("=", 1)[1]]
                    elif a == "--link-dest" and j + 1 < len(args):
                        lsrc = lsrc + [args[j + 1]]
                if lsrc:
                    lsrc = lsrc + srcs0
            for s0 in lsrc:
                rp = settings_target(sub_var(s0, lv), ecwd, sh, True)
                if rp:
                    deny_settings(rp, f"Bash {name} hard-linking")
            if name in ("ln", "link"):
                for s0 in srcs0:
                    rp = settings_target(sub_var(s0, lv), ecwd, sh)
                    if rp:
                        deny_settings(rp, f"Bash {name} (link to a settings file)")
            elif dest is not None:
                dv = sub_var(dest, lv)
                dr = _resolve_target(dv, ecwd, sh) if not has_unresolved_ref(dv) else None
                into = uses_target_flag or dv.endswith("/") or (dr is not None and dr[0] == "path" and os.path.isdir(dr[1]))
                if into:
                    for s0 in srcs0:
                        sv = sub_var(s0, lv)
                        tail = os.path.basename(sv.rstrip("/"))
                        if tail and not any(ch in tail for ch in GLOB_CH):
                            rp = settings_target(os.path.join(dv, tail), ecwd, sh, True)
                            if rp:
                                deny_settings(rp, f"Bash {name}")
                        sr = _resolve_target(sv, ecwd, sh) if not has_unresolved_ref(sv) else None
                        if (sv.endswith("/") or name in ("ditto", "rsync")) and sr and sr[0] == "path":
                            for n in CLAUDE_SETTINGS:   # rsync `src/` · ditto copy the CONTENTS
                                if os.path.isfile(os.path.join(sr[1], n)):
                                    rp = settings_target(os.path.join(dv, n), ecwd, sh)
                                    if rp:
                                        deny_settings(rp, f"Bash {name}")
                else:
                    # a tree copied or moved to a NEW name (`cp -R x proj/.claude`) brings its settings files along
                    for s0 in srcs0:
                        sv = sub_var(s0, lv)
                        sr = _resolve_target(sv, ecwd, sh) if not has_unresolved_ref(sv) else None
                        if sr and sr[0] == "path" and os.path.isdir(sr[1]):
                            for n in CLAUDE_SETTINGS:
                                if os.path.isfile(os.path.join(sr[1], n)):
                                    rp = settings_target(os.path.join(dv, n), ecwd, sh)
                                    if rp:
                                        deny_settings(rp, f"Bash {name}")
            if name == "mv":
                # T-783: mv also WRITES its source (removes it) — a worker
                # moving a file OUT of the shared checkout is still a write
                srcs = ops if uses_target_flag else ops[:-1]
                for s in srcs:
                    check(s, "Bash mv (source)", removal=True, purge=True)
                if dest is not None:
                    shipped_move_gate([sub_var(s, lv) for s in srcs], sub_var(dest, lv), ecwd, "Bash mv")  # T-1566
        elif name in ("sed", "gsed", "perl"):
            # T-783: perl's arg-taking flags (-m/-M module, -I include path, …)
            # swallow the rest of that token as their OWN argument — a plain
            # substring scan for "i" false-positives on e.g. "-mdiagnostics"
            PERL_ARG_LETTERS = set("0CDFIMmSVx")

            def has_inplace_flag(a):
                if not (a.startswith("-") and not a.startswith("--")):
                    return False
                for ch in a[1:]:
                    if ch == "i":
                        return True
                    if name == "perl" and ch in PERL_ARG_LETTERS:
                        return False
                return False

            inplace = any(a == "--in-place" or a.startswith("--in-place=") or has_inplace_flag(a) for a in args)
            if inplace:
                script_given = False
                j = 0
                files = []
                while j < len(args):
                    a = args[j]
                    if a in ("-e", "-f", "--expression", "--file"):
                        script_given = True
                        j += 2
                        continue
                    if a.startswith("-"):
                        if name == "perl" and a.endswith("e") and not a.startswith("--"):
                            script_given = True
                            j += 2
                            continue
                        j += 1
                        continue
                    files.append(a)
                    j += 1
                if not script_given and files:
                    files = files[1:]
                for a in files:
                    check(a, f"Bash {name} -i")
        elif name == "find":
            # T-783: `find DIR … -delete` removes matches under DIR in place
            paths = []
            for a in args:
                if a.startswith("-"):
                    break
                paths.append(a)
            if "-delete" in args:
                for p in paths:
                    check(p, "Bash find -delete", removal=True, purge=True)
        elif name == "dd":
            for a in args:
                if a.startswith("of="):
                    check(a[3:], "Bash dd of=")
        elif name == "curl":
            j = 0
            while j < len(args):
                a = args[j]
                if a in ("-o", "--output") and j + 1 < len(args):
                    check(args[j + 1], "Bash curl -o")
                    j += 2
                    continue
                if a.startswith("--output="):
                    check(a.split("=", 1)[1], "Bash curl -o")
                elif a.startswith("-") and not a.startswith("--") and "o" in a[1:]:
                    # T-1439: a short bundle (`-sSLo F`) or an attached value (`-oF`)
                    k = a.index("o", 1)
                    val = a[k + 1:] or (args[j + 1] if j + 1 < len(args) else "")
                    if val:
                        check(val, "Bash curl -o")
                    if not a[k + 1:]:
                        j += 1
                elif a == "--output-dir" and j + 1 < len(args):
                    rp = claude_dir_dest(sub_var(args[j + 1], lv), ecwd, sh)
                    if rp:
                        deny_settings(rp, "Bash curl --output-dir (a download into a .claude dir)")
                j += 1
        elif name == "wget":
            # T-1439: `-O F` · `-OF` · `--output-document=F` write F; `-P DIR` downloads into DIR
            j = 0
            while j < len(args):
                a = args[j]
                f, eq, v = a.partition("=")
                val, isdir = None, False
                if f in ("--output-document", "--directory-prefix") and (eq or j + 1 < len(args)):
                    val, isdir = (v if eq else args[j + 1]), f == "--directory-prefix"
                    j += 0 if eq else 1
                elif a[:2] in ("-O", "-P") and not a.startswith("--"):
                    val, isdir = (a[2:] or (args[j + 1] if j + 1 < len(args) else None)), a[:2] == "-P"
                    j += 0 if a[2:] else 1
                if val and val != "-":
                    if isdir:
                        rp = claude_dir_dest(sub_var(val, lv), ecwd, sh)
                        if rp:
                            deny_settings(rp, "Bash wget -P (a download into a .claude dir)")
                    else:
                        check(val, "Bash wget -O")
                j += 1
        elif name in ("vim", "vi", "nvim", "ex", "ed", "red", "nano", "pico", "emacs", "mg", "joe"):
            # T-1439: an editor run from Bash (`vim -es -c w F`, `ex -s +wq F`) writes the file it opens
            j = 0
            while j < len(args):
                a = args[j]
                if a in ("-c", "-S", "-u", "-U", "-i", "-T", "-s", "-w", "--cmd", "--eval", "-l", "--load", "-r"):
                    j += 2
                    continue
                if a.startswith(("-", "+")):
                    j += 1
                    continue
                rp = settings_target(sub_var(a, lv), ecwd, sh) or indirect_settings(sub_var(a, lv), ecwd, sh)
                if rp:
                    deny_settings(rp, f"Bash {name} editing")
                j += 1
        elif name == "tar":
            # T-786 (F5): -C/--directory is a write target only in an
            # extract/append mode — a plain create (-c) only READS that
            # directory, same as `cat`, and stays silent.
            # T-834 fix2: a real option walk — value-taking letters consume
            # their value (so `-C run` never reads `run` as mode letters),
            # and the old-style bundle (`tar xf f.tar`, `tar -C d xf f.tar`:
            # the first bare word while no mode is set yet) counts as flags.
            TAR_WRITE_LONG = {"--extract", "--get", "--append", "--update", "--concatenate", "--catenate"}
            TAR_MODE_LONG = TAR_WRITE_LONG | {"--create", "--list", "--diff", "--compare", "--delete"}
            TAR_VALUE_LONG = {"--file", "--directory", "--files-from", "--exclude-from", "--blocking-factor",
                              "--exclude", "--format", "--owner", "--group", "--mode", "--transform"}
            TAR_VALUE_LETTERS = set("fCbTX")
            write, mode, dests, pending = False, False, [], []
            j = 0
            while j < len(args):
                a = args[j]
                if pending:                       # old-style bundle values, in letter order
                    if pending.pop(0) == "C":
                        dests.append(a)
                    j += 1
                    continue
                if a.startswith("--"):
                    if a in TAR_MODE_LONG:
                        mode = True
                        write = write or a in TAR_WRITE_LONG
                    if a.startswith("--directory="):
                        dests.append(a.split("=", 1)[1])
                    elif a in TAR_VALUE_LONG and j + 1 < len(args):
                        if a == "--directory":
                            dests.append(args[j + 1])
                        j += 2
                        continue
                    j += 1
                    continue
                dashed = a.startswith("-") and a != "-"
                if dashed or (not mode and re.fullmatch(r"[A-Za-z]+", a)):
                    letters = a[1:] if dashed else a
                    for k, ch in enumerate(letters):
                        if ch in "ctxruAd":
                            mode = True
                            write = write or ch in "xruA"
                        if ch in TAR_VALUE_LETTERS:
                            if not dashed:
                                pending.append(ch)
                                continue
                            val = letters[k + 1:]
                            if not val and j + 1 < len(args):
                                val = args[j + 1]
                                j += 1
                            if ch == "C" and val:
                                dests.append(val)
                            break
                j += 1
            if write:
                for d in dests:
                    check(d, "Bash tar -C", removal=True)
                for d in dests or ([ecwd] if ecwd else []):
                    rp = claude_dir_dest(sub_var(d, lv), ecwd, sh)   # T-1439: an archive extracted into a .claude dir
                    if rp:
                        deny_settings(rp, "Bash tar -x into a settings dir")
        elif name == "patch":
            patch_touches(args, stdin_texts, stdin_files, ecwd, sh, lv, "Bash patch")
            j = 0
            while j < len(args):
                a = args[j]
                if a in ("-d", "--directory") and j + 1 < len(args):
                    check(args[j + 1], "Bash patch -d")
                    j += 2
                    continue
                if a.startswith("--directory="):
                    check(a.split("=", 1)[1], "Bash patch -d")
                j += 1
        elif name == "unzip":
            j, udest = 0, None
            while j < len(args):
                a = args[j]
                # T-834 fix2: `-d DIR`, `-dDIR` and a bundle ending in d
                # (`-od DIR`); `-P` takes the password, never a d
                if a.startswith("-") and not a.startswith("--") and "d" in a[1:].split("P", 1)[0]:
                    val = a[a.index("d") + 1:]
                    if not val and j + 1 < len(args):
                        val = args[j + 1]
                        j += 1
                    if val:
                        check(val, "Bash unzip -d", removal=True)
                        udest = val
                j += 1
            udest = udest or ecwd
            rp = claude_dir_dest(sub_var(udest, lv), ecwd, sh) if udest else None
            if rp:
                deny_settings(rp, "Bash unzip into a settings dir")
        elif name == "npm":
            j = 0
            while j < len(args):
                a = args[j]
                if a == "--prefix" and j + 1 < len(args):
                    check(args[j + 1], "Bash npm --prefix")
                    j += 2
                    continue
                if a.startswith("--prefix="):
                    check(a.split("=", 1)[1], "Bash npm --prefix")
                j += 1
        elif name == "git":
            repo, j = ecwd, 0
            gcwd, gdirs = ecwd, [v for k, v in assigns if k == "GIT_DIR"] + ([lv["GIT_DIR"]] if "GIT_DIR" in lv else [])
            while j < len(args) and args[j].startswith("-"):
                a = args[j]
                if a == "-C" and j + 1 < len(args):
                    d = os.path.expanduser(args[j + 1])
                    repo = d if d.startswith("/") else (os.path.join(repo, d) if repo else None)
                    gcwd = d if d.startswith("/") else (os.path.join(gcwd, d) if gcwd else None)
                    j += 2
                    continue
                if a == "--git-dir" and j + 1 < len(args):
                    gdirs.append(args[j + 1])
                elif a.startswith("--git-dir="):
                    gdirs.append(a.split("=", 1)[1])
                if a == "--work-tree" and j + 1 < len(args):
                    d = os.path.expanduser(args[j + 1])
                    repo = d if d.startswith("/") else (os.path.join(repo, d) if repo else None)
                    j += 2
                    continue
                if a.startswith("--work-tree="):
                    d = os.path.expanduser(a.split("=", 1)[1])
                    repo = d if d.startswith("/") else (os.path.join(repo, d) if repo else None)
                    j += 1
                    continue
                j += 2 if a in ("-c", "--git-dir") else 1
            sub = args[j] if j < len(args) else ""
            if sub in ("add", "stage", "commit") and not any(sub_var(g, lv).rstrip("/").endswith("meta.git") for g in gdirs):
                meta_commit_gate(sub, args[j + 1:], gcwd, lv)   # T-1768 #71
            if sub == "stash" and j + 1 < len(args) and args[j + 1] in ("list", "show"):
                sub = ""
            if sub in ("checkout", "restore", "apply", "am") and repo:
                # T-1439: `git checkout|restore [--] F` rewrites F from the index or a commit; `git apply|am` writes
                # what the patch names
                gops = [a for a in args[j + 1:] if not a.startswith("-")]
                if sub in ("apply", "am"):
                    patch_touches(args[j + 1:], stdin_texts, stdin_files, repo, sh, lv, f"Bash git {sub}", True)
                else:
                    for a in gops:
                        rp = settings_target(sub_var(a, lv), repo, sh) or indirect_settings(sub_var(a, lv), repo, sh)
                        if rp:
                            deny_settings(rp, f"Bash git {sub}")
            if sub == "mv" and repo:
                # T-1566: `git mv … <shipped version folder>` (options before `--` skipped, the last operand = destination)
                mops, k, dd = [], j + 1, False
                while k < len(args):
                    a = args[k]
                    if not dd and a == "--":
                        dd = True
                    elif dd or not a.startswith("-"):
                        mops.append(sub_var(a, lv))
                    k += 1
                if len(mops) >= 2:
                    shipped_move_gate(mops[:-1], mops[-1], repo, "Bash git mv")
            if sub in GIT_MUT and repo and guard_co:
                rp = os.path.realpath(repo)
                if shared_co(rp):
                    deny(rp, f"Bash git {sub} in the shared checkout")


MENTION = settings_mention(cmd, cwd, {})
run_command(cmd, cwd, 0, {}, {})
out_open()
PYEOF
exit 0
