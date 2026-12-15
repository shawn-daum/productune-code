---
kind: tool-notes
tool: Bash
hook: prdt-tool-notes.sh
fires_on: "per section `if` (hook handler field) + `when` check in the hook; deny = PreToolUse permissionDecision deny, note = additionalContext; silent on no match"
---
Each section: `if` = the handler's permission-rule filter · `when` = the hook's own check (the `if` is best-effort) · the `>` line = the text delivered, nothing else.
`when` words: command position = a word the shell runs as a command — first word after `;` `&&` `||` `|` `&` `(` `$(` newline `then` `do` `else` or a `case` arm's `)`, past leading `NAME=v` and `sudo` · `env` · `xargs` · `nohup` · `exec` · `command` · `time`; never inside quotes, a heredoc body, or after a closing `)`. A premise must reproduce inside the Bash tool's own shell (zsh, `NO_EQUALS` set), never bare `zsh -c`.

## sed-bsd
- if: `Bash(sed *)` · PreToolUse · deny
- when: Darwin, `sed --version` fails (BSD sed), `sed` at command position, and one of: `-i` (alone or ending a flag group) not followed by a separate `''` argument · `--in-place` · `\b` not after an escaping `\` · an `a`/`i`/`c` command at the script's command position (script start, after `;` · newline · `{`, or after an address `N` · `$` · `/re/` · `N,M`) not followed by `\` + newline. Never inside `s///` · `y///` · an address regex; non-ASCII text and multi-line `a\` text are fine.
> BSD sed: `-i` takes a separate suffix argument — `sed -i '' 's/a/b/' f` (`sed -i -E` leaves an `f-E` backup); `\b` is a literal `b` (`s/a\b/X/` turns `ab` into `X`, word-end `a` untouched) and exits 0; `a`/`i`/`c` text goes on the next line (`1a\` newline `text`). A silent failure passes an `&&` chain: check each edited file before commit.

## pgrep-self
- if: `Bash(pgrep *)` · PreToolUse · deny
- when: `pgrep -f <pat>` (`-f` alone or in a flag group) at command position, `<pat>` has no `[` class, and at hook time a live process outside the hook's own ancestry has a command line holding both `pgrep` and `<pat>` (another wait loop or check on the same pattern)
> `pgrep -f <pat>` matches every other live shell whose command line holds `<pat>` — here a running wait loop or check on the same pattern: a wait loop never ends, a check always says running. Wait on a PID (`kill -0 $PID`), a background task id (TaskStop), or `pgrep -f '[w]orker'`.

## timeout-missing
- if: `Bash(timeout *)` · PreToolUse · deny
- when: `timeout` at command position, and `command -v timeout` fails
> No `timeout` on this machine: the call fails, a backgrounded one does nothing. Bound a run with `perl -e 'alarm N; exec @ARGV' cmd`, or run_in_background + an until loop.

## log-builtin
- if: `Bash(log *)` · PreToolUse · deny
- when: Darwin and `log` at command position
> zsh builtin `log` hides `/usr/bin/log`: `log show` fails, and under `2>/dev/null` its empty output reads as "no events". Call `/usr/bin/log`; before taking empty output as the answer, run one unfiltered control.

## find-root
- if: `Bash(find *)` · PreToolUse · deny
- when: `find` at command position, its start path (after `-H` `-L` `-P` `-E` `-X` `-d` `-s` `-x`) is exactly `/`, and no `-maxdepth` follows
> `find /` with no `-maxdepth` outlasts the 120 s tool timeout and leaves a background job. Take the location from project docs, or bound it: a narrower root or `-maxdepth N`.

## zsh-path-var
- if: `Bash(*)` · PreToolUse · deny
- when: shell is zsh; `path` or `GID` assigned at assignment position — `path=` · `GID=` as a command's first word (alone or before a command), `local` · `typeset` · `declare` · `export` · `readonly` + `path`/`GID`, `for path in` · `for GID in`. An argument word (`gh api -f path=x` · `curl -d path=x` · `echo path=x`) never qualifies.
> zsh `path` is the array tied to `PATH`, `GID` a special variable: assigning either breaks the rest of the command silently (`command not found`). Rename the variable.

## zsh-word-split
- if: `Bash(*)` · PreToolUse · deny
- when: shell is zsh; unquoted `$VAR` / `${VAR}` (never `${=VAR}`) as the list of `for <v> in $VAR` (alone, then `;` · newline · `do`), or as the word right after a standalone `run` · `env` word (not `--dry-run`, not any `-…run`); and the same command assigns `VAR` (`VAR=` · `VAR+=`), never an array (`VAR=(`). Deny only where the value is several words whatever the runtime data: a value still ≥2 words once quotes and `$…` expansions drop (`F="a b"` · `E="A=$x B=$y"`) at `for` · `run` · `env`; a `$(…)` / backtick through `tr '\n' ' '` at `run` (its trailing space fails even one file). Note (additionalContext, same text) instead: any other `$(…)` / backtick line list (`F=$(git diff --name-only)` — one item, none, or a filter still matching), a quoted expansion with a space (accumulator `alive="$alive $p"`), a `tr` join at `for` · `env`, a `for` inside `$(…)`. `$VAR` assigned one word (`X=build; npm run $X`) or not assigned in the command (`docker run $IMG`) never qualifies.
> zsh never splits an unquoted `$VAR` into words: a list in `$F` arrives as one argument (`vitest run $F` → "No test files found", `for f in $F` runs once). Use an array, `${=F}`, xargs, or `bash -c`.

## glob-nomatch
- if: `Bash(*)` · PostToolUseFailure · note
- when: error output holds `no matches found`
> zsh aborts on a glob with no match (`?` in a URL · `--include=*.ts` · `rm -rf $DIR/*` on an empty dir), and the `&&` chain stops there. Quote the word, or `rm -rf "$DIR"`.

## npx-tsc
- if: `Bash(npx *)` · PostToolUse + PostToolUseFailure · note
- when: output holds `This is not the tsc command`
> No typecheck ran: `npx tsc` reached the decoy `tsc` package — no local typescript (a track worktree has no node_modules). Run `pnpm exec tsc --noEmit` or `./node_modules/.bin/tsc --noEmit -p tsconfig.json` where node_modules exists; report no typecheck result from this output.

## kill-scope
- if: `Bash(*)` · PreToolUse · deny
- when: agent is `prdt-developer` or `prdt-qa`; at command position: `killall`; `pkill`, unless signal `-0` or every `-P` · `-P<v>` · `--parent` `<v>` (≥1) is literal PIDs none 0 · 1 (`,` list: each; `01` = 1) · `$(cat …/pids)` or its backticks · `$x` of a `for x in` over it · `$$` (not `$PPID`); `kill` with target 0 · 1 · -1; `kill` (not `-0`) fed by `$(…)` / backticks running `pgrep` · `pidof` · `lsof` · `ps`, by `pgrep|pidof|lsof|ps … | xargs kill`, or by a `for v in $(pgrep…)` loop killing `$v`; `prdt resource kill <dir> --dispatch <id>` where `<id>` is not the worker's own `[ctx].dispatch_id` (its transcript's first prompt; unknown → deny), or `<dir>` (the command's literal `VAR=` assignments substituted) keeps a `$` or holds no `/<id>/` once closed with `/`. Quoted text (`'…'` whole; `"…"` but its `$…` · `$(…)` · backticks) is never read as a kill.
> Cleanup kills only what this dispatch started: by a PID it recorded (`$!` → `<scratchpad>/<dispatch_id>/pids`; `kill $(cat …/pids)`), or by `prdt resource kill <scratchpad>/<dispatch_id> --dispatch <dispatch_id>` (processes whose command line holds that path + `/`, never its own shell). Never by name, port or any other pattern (`pkill -f`, `killall`, `pgrep` · `lsof -ti` into `kill`): it reaches other sessions' runs. Neither fits → leave it running, list it in `unresolved[]`. VM · Docker: `prdt resource` only. Details: `machine:fact--shared-scratchpad-root`.

## bg-pid
- if: `Bash(*)` · PreToolUse · note
- when: agent is `prdt-developer` or `prdt-qa`; a lone `&` ends a command (never `&&` · `>&` · `&>` · `|&`, never inside quotes or a heredoc body); the command holds no `$!`. `run_in_background` alone never qualifies (that task ends by TaskStop on its own id).
> Background start: record its PID in the same call — `cmd & echo $! >> <scratchpad>/<dispatch_id>/pids`. Cleanup kills only recorded PIDs (or `prdt resource kill`); an unrecorded one is left running, listed in `unresolved[]`.

## copy-credential
- if: `Bash(cp *)` · `Bash(rsync *)` · PreToolUse · deny
- when: any caller; `cp` or `rsync` at command position whose source (quotes dropped; leading `~` · `$HOME` and the command's own literal `VAR=` values substituted; a literal `cd` before it moves the base; braces and a glob expanded; a link resolved to its target) sits in a git work tree whose toplevel is neither the event `cwd`'s nor the destination's; `grep -IlsE` over its regular files (`.git` and `*.example` skipped; a link inside a copied directory followed only under `-L` · `--copy-links`) finds a credential pattern in it: private key header · AWS access key · GitHub · GitLab · Slack · npm · Google API · Stripe live key · `sk-` API key · URL password (not on localhost · `*.test` · `example.*`, not a placeholder or the user name) · a quoted 16+ char literal on a key · secret · token · password name · a dotenv `*KEY|SECRET|TOKEN|PASSWORD*=` value of 8+ chars — those last two only when the value is not a path, URL, placeholder (`your` · `example` · `changeme` · `<…>` …) or a dotted / dashed list of short words. The deny lists file names and pattern names only. A remote `host:path` source, a source in no git work tree, quoted text, a comment and a heredoc body are never read as a copy.
> A file from another repository holds a credential literal (files and pattern names below; do not open them). Never copy that file, dead key or live: take the code in env-var form and report the file per contracts §Secrets.

## copy-unchecked
- if: `Bash(cp *)` · `Bash(rsync *)` · PreToolUse · deny
- when: the copy-credential check could not finish for a source from another repository: a FIFO, socket or device (never opened), an unreadable file, a text file over 8 MB, braces past 256 names, or the 15 s budget spent. The deny lists file names and the reason only.
> `not checked` files below may hold a credential: do not open them or copy them unchecked; take the code in env-var form.

## probe-home
- if: `Bash(*)` · PreToolUse · deny
- when: any caller; `claude` at command position (quoted or escaped any way, or after a wrapper: `timeout` · `env` · `nice` …) with `-p` · `--print` and `--agent prdt-*` · `--agent=prdt-*`, and no `PRDT_HOME=<v>` it inherits (a prefix on that command, `env` and wrappers included · an earlier `export`, a bare assignment only once exported in the same call) whose `<v>` is other than the real `~/.prdt`. Quoted text and a heredoc body are never read. Not judged: `eval`, `bash -c` strings, a `$(…)` command word, `xargs`, a `\<newline>` splitting the command, `(export PRDT_HOME=…)` in a subshell, `PRDT_HOME="$PRDT_HOME"` (counted as sandbox).
> No sandbox `PRDT_HOME`: this headless `claude --agent prdt-*` would run and write the real `~/.prdt`. Re-run prefixed `PRDT_HOME=<scratchpad>/<dispatch_id>/prdt-home PRDT_META_BACKUP=0 PRDT_VIEWER_ENSURE=0` (a copy of `~/.prdt`).

## run-all-fg
- if: `Bash(*)` · PreToolUse · deny
- when: any caller; `tool_input.run_in_background` is not `true`; `run-all.sh` at command position, after a wrapper (`timeout` · `caffeinate` · `nice` · `env` …), as the script `bash` · `sh` · `zsh` … runs (not `-n` · `-c`) or `source` · `.` reads, or through `npm` · `pnpm` `run` · `run-script` `<s>` · `test` · `t` · `tst` whose script in the nearest `package.json` (from the cwd an earlier `cd` or `-C` · `--dir` · `--prefix` sets) starts it so, ≤3 scripts deep; its pipeline does not end in a lone `&` (`2>&1` · `&>` are redirections), or a later `wait` takes it back. `cat` · `grep` · an editor naming the file never qualify. Not judged: `eval`, `bash -c` strings, a `$(…)` command word, `xargs`, a `\<newline>` splitting the command, run-all.sh spelled with escapes or a glob, `npx npm test`.
> `run-all.sh` runs 15+ min; a foreground call is cut at 10. Re-run the same command with `run_in_background: true`, then wait for its exit notice.

## derive-busy
- if: `Bash(*)` · PreToolUse · deny
- when: any caller; `prdt wiki reindex` · `prdt artifacts sync` at command position, quoted or after a wrapper as in probe-home (not `-h` · `--help`), no sandbox `PRDT_HOME=` as in probe-home, and at hook time `ps -axo args=` shows a full vitest suite (node running `vitest/vitest.mjs` · `.bin/vitest` with no `.test.` file argument — the dispatch gate's `suites` count).
> A full test suite is running: `prdt wiki reindex` · `prdt artifacts sync` now rewrite shared files under `~/.prdt` and fail the suite's real-home check. Run it after the suite exits, or under a scratch `PRDT_HOME=`.
