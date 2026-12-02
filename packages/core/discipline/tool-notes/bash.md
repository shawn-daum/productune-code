---
kind: tool-notes
tool: Bash
hook: prdt-tool-notes.sh
fires_on: "per section `if` (hook handler field) + `when` check in the hook; deny = PreToolUse permissionDecision deny, note = additionalContext; silent on no match"
---
Each section: `if` = the handler's permission-rule filter · `when` = the hook's own check (the `if` is best-effort) · the `>` line = the text delivered, nothing else.

## sed-bsd
- if: `Bash(sed *)` · PreToolUse · deny
- when: Darwin and `sed --version` fails (BSD sed); a `-i` flag with no `''` argument after it · `--in-place` · `\b` · one-line `a`/`i`/`c` text · non-ASCII or newline in the script
> BSD sed: `-i` takes a suffix argument — `sed -i '' 's/a/b/' f`; no `\b`, no one-line `a`/`i`/`c` text. Multi-line or non-ASCII edits → Edit tool or python3. A failed sed in an `&&` chain still lets later steps run: check each edited file before commit.

## pgrep-self
- if: `Bash(pgrep *)` · PreToolUse · deny
- when: `pgrep -f <pat>` and `<pat>` has no `[` class
> `pgrep -f <pat>` in the Bash tool matches the tool's own shell, whose command line holds `<pat>`: a wait loop never ends, a check always says running. Wait on a PID (`kill -0 $PID`), a background task id (TaskStop), or `pgrep -f '[w]orker'`.

## timeout-missing
- if: `Bash(timeout *)` · PreToolUse · deny
- when: `command -v timeout` fails
> No `timeout` on this machine: the call fails, a backgrounded one does nothing. Bound a run with `perl -e 'alarm N; exec @ARGV' cmd`, or run_in_background + an until loop.

## log-builtin
- if: `Bash(log *)` · PreToolUse · deny
- when: Darwin and a bare `log` word starts a command
> zsh builtin `log` hides `/usr/bin/log`: `log show` fails, and under `2>/dev/null` its empty output reads as "no events". Call `/usr/bin/log`; before taking empty output as the answer, run one unfiltered control.

## find-root
- if: `Bash(find *)` · PreToolUse · deny
- when: `find /` or `find / …` (filesystem root)
> `find /` outlasts the 120 s tool timeout and leaves a background job. Take the location from project docs; search a bounded root.

## zsh-equals
- if: `Bash(*)` · PreToolUse · deny
- when: shell is zsh; an unquoted word starting with `=` (`echo ===` · `[ a == b ]`)
> zsh expands an unquoted word starting with `=` as `=cmd` (`echo ===` → `== not found`). Quote it, or use `[[ … ]]` / `=` inside `[ ]`.

## zsh-path-var
- if: `Bash(*)` · PreToolUse · deny
- when: shell is zsh; `path` or `GID` assigned (`for path in` · `local path=` · `path=` · `GID=`)
> zsh `path` is the array tied to `PATH`, `GID` a special variable: assigning either breaks the rest of the command silently (`command not found`). Rename the variable.

## zsh-word-split
- if: `Bash(*)` · PreToolUse · deny
- when: shell is zsh; `for <v> in $VAR` · `run $VAR` · `env $VAR` with `$VAR` unquoted, not `${=VAR}`, and not assigned an array (`VAR=(`) in the same command
> zsh never splits an unquoted `$VAR` into words: a list in `$F` arrives as one argument (`vitest run $F` → "No test files found", `for f in $F` runs once). Use an array, `${=F}`, xargs, or `bash -c`.

## glob-nomatch
- if: `Bash(*)` · PostToolUseFailure · note
- when: error output holds `no matches found`
> zsh aborts on a glob with no match (`?` in a URL · `--include=*.ts` · `rm -rf $DIR/*` on an empty dir), and the `&&` chain stops there. Quote the word, or `rm -rf "$DIR"`.

## npx-tsc
- if: `Bash(npx *)` · PostToolUse + PostToolUseFailure · note
- when: output holds `This is not the tsc command`
> No typecheck ran: `npx tsc` reached the decoy `tsc` package — no local typescript (a track worktree has no node_modules). Run `pnpm exec tsc --noEmit` or `./node_modules/.bin/tsc --noEmit -p tsconfig.json` where node_modules exists; report no typecheck result from this output.
