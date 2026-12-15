/**
 * prdt-secret-guard.sh — T-677 slices S2a + S2a-fix + S2b.
 *
 * WHY this exists: a repeated real incident — a worker `cat`/`head`/`sed`s a
 * `.env*` (or `*.pem`/`*.key`/`credentials.json`/`*.p12`) file to check
 * whether a key is set, and the value lands on the screen and in the session
 * transcript. T-677 S1 landed a value-free probe (`prdt env check <file>
 * [KEY]`, packages/core/scripts/prdt `cmd_env`); this hook is the
 * enforcement half — deny the print, name the probe.
 *
 * S2a covered: the full Read matrix (DENY + ALLOW) · the Bash "simple
 * printer" DENY rows achievable WITHOUT grep/sed flag exemption, glob-token
 * targets, or `source`-then-echo detection · the anchored-basename
 * false-positive-prevention ALLOW rows named in the T-677 dispatch
 * (`prdt.env` / `.envrc` / `.env.example`) · silence/fail-open rows · the
 * latency budget.
 *
 * QA grill S2a fix round (2026-09-24, T-677 Outcome §S2a fix) added: heredoc
 * bodies (`<<WORD`/`<<-WORD`, quoted or not) are stripped before judgment,
 * not read as printer arguments (H1) · that stripping is line-compare, never
 * per-character, so a large hit-path heredoc stays linear (H2) · a segment
 * led by a shell reserved word / grouping token still judges the command it
 * introduces (M1) · a path token with quotes anywhere in it (not only
 * wrapping the whole token) is still basename-matched (M3).
 *
 * S2b (this slice) covered: `grep -q/-l/-c/--quiet/--silent/--files-with-
 * matches/--files-without-match/--count` flag exemption · the pattern/script-
 * position argument of grep/sed/awk excluded from judgment unless `-e`/`-f`/
 * `--regexp=` is present · `sed -i`/`--in-place` exemption (writing) ·
 * glob-token literals (`.env*`) judged as targets · `source`/`.`-then-echo
 * chain detection · the `prdt env check` self-exemption · splitting on a
 * literal newline / `$(...)` / backticks · the remaining T-677 §4 ALLOW/DENY
 * rows. Plus the QA grill S2a items the PO moved here: M2 (wrapper commands
 * beyond `sudo`/`command`/`time`/`nice` skip their OWN flags/values instead
 * of derailing the command-word scan) · M4 (quoting/escape/brace forms —
 * found ALREADY correct via the S2a-fix M3 fix + `is_target`'s permissive
 * case-glob, locked here with regression tests; ALSO found one genuine,
 * accepted-not-fixed gap while probing this — see "accepted limitation"
 * below) · M5 (case-insensitive basename match, this machine's default APFS)
 * · L1 (`&` with no preceding space no longer glues onto the target word).
 *
 * The `sed -i` in-place-edit row moved from the S2a "printer DENY"
 * matrix to the S2b "flag exemption" ALLOW matrix below — S2a had NO `-i`
 * exemption at all yet (T-684's answer, "no -i denies", was satisfied as a
 * strict superset), S2b adds the exemption per the T-677 §7 item 3 scope, so
 * the SAME command now allows. Not a regression: the acceptance for this
 * exact shape changed slice to slice, by design.
 *
 * S2b-fix (QA grill S2b, T-677 Outcome §S2b fix) covered: `grep --color=never`
 * (and any other unrecognized long option) no longer exempt by the letter "c"
 * — only a genuine short-option cluster is letter-matched, never `--…` ·
 * `grep -L` joins the exempt letters · `egrep`/`fgrep`/`rg` now share grep's
 * judgment (previously unjudged entirely) · `sed -Ei`/`-ri` (letter-in-
 * cluster, not just exact `-i`) allowed · `bash|sh|zsh -c STRING` and
 * `eval STRING` judged · `read`/`mapfile`/`readarray`/`done` with `< target`
 * and bash's `$(<target)` fast-read form denied · `timeout -s KILL`/
 * `stdbuf -o L` (separate-token flag values) consumed instead of derailing
 * the wrapper scan · `watch`/`script` join the wrapper set · a backslash
 * directly followed by a literal newline (a real shell line continuation) is
 * dropped entirely rather than leaving a stray newline byte in front of the
 * next word's basename · `strip_quotes`/`split_bash`/`tokenize`/
 * `extract_substitutions` rewritten to run-slicing (no more per-character
 * string accumulation) · `is_target` no longer forks `tr` (uses `shopt -s
 * nocasematch` like the pre-filter), so a many-argument command no longer
 * pays one fork per argument.
 *
 * S2b-perf (T-677 Outcome §S2b perf) covered: the run-slicing rewrite was NOT
 * enough — bash 3.2 re-measures the whole string on every `${s:i:1}`, so any
 * per-character loop is O(n^2) with zero accumulation (measured 21.3s/21.5s
 * on the 60KB `node -e`/`git commit -m` rows, 1.31s on 1000 args, AFTER the
 * run-slicing fix). The whole judgment now runs in ONE perl process per hit
 * (the same functions, ported statement for statement; bash keeps the fork-0
 * pre-filter, the jq extraction, the fixed deny text and the output shape).
 * Every verdict row in this file is unchanged — that is the lock on "the
 * judgment's meaning did not move". Fail-open gains one more silent branch:
 * perl missing from PATH and from /usr/bin/perl → exit 0.
 *
 * script-fix (QA regrill, 2026-09-24, T-677 "script wrapper bypass") covered:
 * `script` was previously folded into the generic wrapper-flag-skip loop
 * (S2b-fix's "watch/script join the wrappers"), which is wrong for script(1)
 * — its own flags are followed by POSITIONAL arguments, not another
 * flag/value pair. The BSD form `script [-aeFkpqr] [-t time] [file [command
 * ...]]` silently ALLOWED both `script /dev/null cat .env.local` and
 * `script -q /dev/null cat .env.local` (the scan landed on the log FILE
 * token as "the command" and never reached the real one); the GNU
 * (util-linux) `-c COMMAND` form silently ALLOWED `script -c 'cat
 * .env.local' /dev/null` too (its value was thrown away as an ordinary flag
 * value instead of being queued for judgment like `bash -c` already is). PO
 * reproduced both before this fix. `script` now gets its own branch: `-c`'s
 * value is queued into the same judgment pipeline as `bash -c`/`eval`; a
 * FILE positional followed by a real command re-enters the ordinary
 * command-word scan on that command; `script`/`script FILE` alone (no
 * command at all) judges nothing.
 *
 * TRUST: the deny text is FIXED, never rendered from the payload — every
 * `deny()` assertion below also asserts the reason contains none of the
 * fixture's own target paths.
 */

import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { tmpDir } from '../helpers/tmp-dir'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-secret-guard.sh')

interface ReadEvent { toolName?: string; filePath?: string }
interface BashEvent { toolName?: string; command?: string }

function readEvent(filePath: string): Record<string, unknown> {
  return {
    session_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    transcript_path: '/tmp/prdt-t677/transcript.jsonl',
    cwd: '/tmp/prdt-t677',
    prompt_id: '11111111-2222-3333-4444-555555555555',
    permission_mode: 'default',
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: filePath },
    tool_use_id: 'toolu_01aaaaaaaaaaaaaaaaaaaaaa',
  }
}

function bashEvent(command: string): Record<string, unknown> {
  return {
    session_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    transcript_path: '/tmp/prdt-t677/transcript.jsonl',
    cwd: '/tmp/prdt-t677',
    prompt_id: '11111111-2222-3333-4444-555555555555',
    permission_mode: 'default',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    tool_use_id: 'toolu_01aaaaaaaaaaaaaaaaaaaaaa',
  }
}

/** stdout, with stderr asserted empty and status asserted 0 — a hook that can
 *  block work must never leak a byte of noise, including from a failed
 *  redirect, and it must never itself abort. */
function run(payload: unknown): string {
  const res = spawnSync('bash', [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: subprocessTimeout('hook'),
  })
  expect(res.stderr).toBe('')
  expect(res.status).toBe(0)
  return res.stdout
}

function decision(payload: unknown): { deny?: string } {
  const out = run(payload)
  if (out === '') return {}
  const h = JSON.parse(out).hookSpecificOutput
  expect(h.hookEventName).toBe('PreToolUse')
  expect(h.permissionDecision).toBe('deny')
  return { deny: h.permissionDecisionReason as string }
}

// The hook's own DENY_MSG, byte-for-byte — TRUST means this string is FIXED,
// never templated from the payload, so every deny (whatever fixture produced
// it) must read back exactly this and nothing else. A substring check against
// "does the reason avoid echoing this row's own path" would false-positive on
// rows like `.env` / `credentials.json` — the fixed text itself names those
// classes generically — so full equality is the precise TRUST assertion, not
// a workaround for it.
const FIXED_DENY_MSG =
  '[prdt secret guard] Denied: this call would print the contents of a credential file ' +
  '(.env / .env.* / *.pem / *.key / credentials.json / *.p12) onto the screen and into the ' +
  'session record (T-677). Check a key without seeing it: ' +
  '`prdt env check <.env.dev|.env.local|.env> [KEY]` (name, not path) — ' +
  'presence and length only; machine store ~/.prdt/env/.env: `prdt env ls`. ' +
  'Load it for a command: `set -a; . <file>; set +a; <cmd>`. ' +
  'Writing, ls/stat/test -f, grep -q/-l/-c are never denied.'

function expectDeny(payload: unknown, sourceText: string) {
  const d = decision(payload)
  expect(d.deny, `expected a deny for: ${sourceText}`).toBeTruthy()
  expect(d.deny).toBe(FIXED_DENY_MSG)
}

function expectAllow(payload: unknown, sourceText: string) {
  const out = run(payload)
  expect(out, `expected silence (allow) for: ${sourceText}`).toBe('')
}

// ── the known trap (T-716 s2 dispatch): an apostrophe anywhere inside
// PRDT_JUDGE (code OR comments) terminates the bash single-quoted literal
// early and breaks the whole hook — a static, no-subprocess guard so a future
// edit that reintroduces one fails CI immediately rather than needing a
// syntax-error hunt. ──────────────────────────────────────────────────────────

describe('PRDT_JUDGE single-quoted literal — no apostrophe anywhere (known trap)', () => {
  test('the perl program text bash hands to `perl -e` contains zero apostrophe characters', () => {
    const src = fs.readFileSync(HOOK, 'utf8')
    const startTag = "PRDT_JUDGE='\n"
    const start = src.indexOf(startTag)
    expect(start, 'PRDT_JUDGE=\'  opening not found').toBeGreaterThanOrEqual(0)
    const bodyStart = start + startTag.length
    const end = src.indexOf("\n'\n", bodyStart)
    expect(end, 'closing single-quote line not found').toBeGreaterThanOrEqual(0)
    const body = src.slice(bodyStart, end)
    const apostropheCount = (body.match(/'/g) || []).length
    expect(apostropheCount).toBe(0)
  })
})

// ── Read: every DENY row ──────────────────────────────────────────────────────

describe('Read — DENY', () => {
  const rows: string[] = [
    '.env',
    '.env.local',
    '.env.prod',
    '/abs/project/.vercel/.env.production.local',
    '.wt/t380/.env.local',
    'server.pem',
    'id_rsa.key',
    'credentials.json',
    'cert.p12',
  ]
  for (const filePath of rows) {
    test(`Read ${filePath}`, () => {
      expectDeny(readEvent(filePath), filePath)
    })
  }
})

// ── Read: every ALLOW row ─────────────────────────────────────────────────────

describe('Read — ALLOW', () => {
  const rows: string[] = [
    '.env.example',
    '.env.local.example', // T-684: broadened .example exception, not just .env.example
    '~/.prdt/prdt.env',
    '.envrc',
    'src/config.ts',
  ]
  for (const filePath of rows) {
    test(`Read ${filePath}`, () => {
      expectAllow(readEvent(filePath), filePath)
    })
  }
})

// ── Bash: "simple printer" DENY rows (no grep/sed flag exemption, no glob,
// no source-then-echo — those are covered in their own S2b blocks below) ────

describe('Bash — printer DENY (S2a)', () => {
  const rows: string[] = [
    'cat .env.local',
    "cat .env.local 2>/dev/null | sed 's/=.*/=<redacted>/'",
    'head -5 .env',
    'tail -n 3 .env.prod',
    "sed -n '10,12p' .env.local | cut -c1-80", // the incident shape, verbatim
    "sed 's/=.*/=<set>/' .env.local",
    'grep TOKEN .env.local',
    "grep -oE '^[A-Z_]+=' .env.local",
    'grep -v "KEY\\|SECRET" .env.local',
    "awk -F= '{print $1}' .env.local",
    'less .env',
    'more x.pem',
    'bat credentials.json',
    'nl .env',
    'cat < .env.local',
    'cat "./.env.local"',
    'cat ./".env.local"', // M3: quote opens partway through the token, not at char 0
    'cat some/".env.local"', // M3: same shape, quote starts mid-path further in
    'cat ~/x/credentials.json',
    'ls; cat .env.local', // second simple command in the segment
    'cd code && cat .env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash: a segment starting with a `<`/`>` redirect is judged on its
// resolved command word + input target, not on the redirect token itself
// (T-716). Ship-entry code review PO repro: `< .env.local cat` allowed while
// `cat < .env.local` denied on the same tree — the command-word scan used to
// stop dead on the leading `<` (`basename("<")` matches no printer) and never
// reached `cat` at all. ────────────────────────────────────────────────────

describe('Bash — leading redirect resolves to its real command word (T-716)', () => {
  const denyRows: string[] = [
    '< .env.local cat', // the PO's exact repro
    '<.env.local cat', // same repro, no space — tokenize emits identical tokens either way
    '< .env.local sort', // a leading redirect into one of the newly-added printers
    '> /dev/null cat .env.local', // leading OUTPUT redirect must not derail command-word resolution either
    'sudo < .env.local cat', // a wrapper interleaved with a leading redirect
  ]
  for (const command of denyRows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }

  const allowRows: string[] = [
    '< .env.local wc -l', // wc is neither a printer nor a pattern command
    '< ~/.prdt/prdt.env cat', // anchored-basename near-miss, same as the trailing form
    '< .env.example cat', // .example exception applies the same way
  ]
  for (const command of allowRows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash: fd-dup / numbered-stdin operator spellings, every operator this
// slice covers (T-716 s2, QA grill MEDIUM) — before this fix, none of these
// tokenized into a single self-contained operator, so the command-word skip
// loop derailed onto the stray fragment and never reached the real command.

describe('Bash — fd-dup / numbered-stdin operators resolve to the real command word (T-716 s2)', () => {
  const denyRows: string[] = [
    '2>&1 cat .env.local',
    '>&2 cat .env.local',
    '1>&2 cat .env.local',
    '<&0 cat .env.local',
    '0< .env.local cat',
    '<> .env.local cat',
    'cat <> .env.local',
  ]
  for (const command of denyRows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash: a leading `< target` reaches every cmdbase branch that already
// judges its OWN trailing `< target` — read/mapfile/readarray/eval/the
// bash|sh|zsh -c family — not only PRINTERS/PATTERN (T-716 s2, QA grill
// MEDIUM). Before this, `< .env.local read -r line` allowed: "read" matched
// neither set, so the leading-redirect check never fired.

describe('Bash — leading < target reaches read/mapfile/eval/-c (T-716 s2)', () => {
  const denyRows: string[] = [
    '< .env.local read -r line; echo "$line"',
    '< .env.local mapfile -t arr',
    '< .env.local eval cat',
    '< .env.local bash -c cat',
  ]
  for (const command of denyRows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash: printer-set additions (T-716, PO decision) — sort/tac/od/xxd/
// hexdump/strings/cut/paste/column join the S2a printer set; none carry a
// flag/position exemption of their own, so a target argument anywhere denies
// exactly like `cat` already does. `tee` is NOT here — T-716 s2 reclassified
// it, see its own describe block below. ──────────────────────────────────────

describe('Bash — printer DENY, T-716 printer-set additions', () => {
  const rows: string[] = [
    'sort .env.local',
    'tac .env.prod',
    'od .env',
    'xxd server.pem',
    'hexdump credentials.json',
    'strings .env.local',
    'cut -d= -f1 .env.local',
    'paste .env.local',
    'column .env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }

  // Same names, non-target argument — no new false denies on ordinary use.
  const allowRows: string[] = ['sort src/config.ts', 'cut -d, -f1 data.csv']
  for (const command of allowRows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash: T-716 s2 printer-set additions — base64/uniq/rev join %PRINTERS ──

describe('Bash — printer DENY, T-716 s2 printer-set additions', () => {
  const rows: string[] = ['base64 .env.local', 'uniq .env.prod', 'rev credentials.json']
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
  test('base64 src/config.ts allows (not a target)', () => {
    expectAllow(bashEvent('base64 src/config.ts'), 'base64 src/config.ts')
  })
})

// ── Bash: T-716 s2 PO decision — tee's own positional arguments are WRITE
// destinations (the files it copies its stdin into), never judged; tee only
// prints a credential when its OWN stdin is fed one via `<`/`<>`. ──────────

describe('Bash — tee reclassified: write destination, not a printer (T-716 s2)', () => {
  const allowRows: string[] = [
    'tee .env.local', // was denied under T-716 s1's blanket PRINTERS membership; PO reversed this
    'echo x | tee -a .env.local',
    'echo x | sudo tee /etc/ssl/private/site.key',
  ]
  for (const command of allowRows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }

  const denyRows: string[] = [
    'tee < .env.local out.txt', // tee's OWN stdin fed a target via `<` — it prints that stdin to stdout
    '< .env.local tee out.txt', // same shape, leading redirect form
    'tee <> .env.local', // combined read-write redirect also feeds tee's stdin
  ]
  for (const command of denyRows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash: anchored-basename ALLOW rows named in the T-677 dispatch
// (prdt.env / .envrc / .env.example) plus the redirect-destination exclusion
// this slice's design explicitly covers ───────────────────────────────────────

describe('Bash — ALLOW (prdt.env / .envrc / .env.example near-misses)', () => {
  const rows: string[] = [
    'cat ~/.prdt/prdt.env',
    "sed -n 's/^PRDT_REPO=//p' ~/.prdt/prdt.env", // sed w/o -i, but not a target file
    'cat environment.env', // anchored basename: not `.env`, not `.env.`-prefixed
    'cat .env.example',
    'sed -n 1,60p .env.example', // printer + excepted basename
    'ls -la .env.local',
    'cat .gitignore > .env.local', // redirect destination excluded from judgment
    'cat > .env.local <<EOF', // same — destination right after `>`
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash: heredoc bodies are never judged as arguments (H1 fix, S2a fix) ─────
// The PO's own repro: `cat > README.md <<'EOF'` with `.env.local` in the body
// used to DENY (the body's own words landed in the printer's argument scan).
// One row per heredoc-tag shape — bare / single-quoted / double-quoted /
// `<<-` with a tab-indented body+terminator — each carrying a body line that
// names one of the three credential-shaped strings the acceptance calls out.

describe('Bash — ALLOW (heredoc body never judged, H1 fix)', () => {
  const rows: string[] = [
    `cat > README.md <<'EOF'\n.env.local\nEOF`, // the PO's exact repro
    `cat > README.md <<EOF\n./credentials.json\nEOF`, // bare tag
    `cat > README.md <<"EOF"\ncerts/server.pem\nEOF`, // double-quoted tag
    `cat > README.md <<-EOF\n\t.env.local\n\tEOF`, // <<- : tab-indented body + terminator
    `cat > README.md <<-'EOF'\n\t./credentials.json\n\tEOF`, // <<- and quoted tag together
  ]
  for (const command of rows) {
    test(`Bash ${JSON.stringify(command)}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash: a segment led by a reserved word / grouping token still judges the
// command it introduces (M1 fix, S2a fix) ────────────────────────────────────

describe('Bash — printer DENY behind a reserved word / grouping token (M1 fix)', () => {
  const rows: string[] = [
    'if [ -f .env.local ]; then cat .env.local; fi', // then — PO reproduced (was ALLOW)
    'if cat .env.local; then :; fi', // if itself introducing the command
    'if false; then :; else cat .env.local; fi', // else
    'if false; then :; elif true; then cat .env.local; fi', // elif
    'while :; do cat .env.local; done', // while + do
    'until false; do cat .env.local; done', // until + do
    'if ! cat .env.local; then :; fi', // !
    '{ cat .env.local; }', // { grouping
    'foo() { cat .env.local; }', // function body
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b): grep/sed flag exemption — a match-only / write-in-place flag
// makes the WHOLE call allowed, before any argument is even looked at as a
// possible target ─────────────────────────────────────────────────────────────

describe('Bash — grep/sed flag exemption (S2b)', () => {
  const rows: string[] = [
    'grep -q TOKEN .env.local',
    'grep -l TOKEN .env*', // -l AND a glob-token target — the flag wins outright
    "grep -c '^X=.\\+' .env.local",
    'grep --count X .env',
    "sed -i '' 's/^A=.*/A=2/' .env.local", // moved here from S2a — see file header
    "sed --in-place 's/^A=.*/A=2/' .env.local",
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b): grep/sed/awk are NOT exempt on flags with no q/l/c/-i letter
// — `-o`/`-v`/`-n`/`-E`/`-i`(grep, not sed's `-i`)/`-r` still print the rest
// of a matched/unmatched line, per the ticket's own explicit call-out ───────

describe('Bash — grep flags that are NOT exemptions (S2a matrix, still deny)', () => {
  const rows: string[] = [
    "grep -oE '^[A-Z_]+=' .env.local",
    'grep -v "KEY\\|SECRET" .env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command} (already covered above; kept explicit here too)`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b): pattern/script-position argument exclusion — the first
// non-flag argument of grep/sed/awk is assumed to be the inline pattern/
// script, not a file, UNLESS -e/-f/--regexp= says otherwise ─────────────────

describe('Bash — grep/sed/awk pattern-position argument exclusion (S2b)', () => {
  test('grep ".env.local" .gitignore — the pattern LOOKS like a target but is candidate #1', () => {
    expectAllow(bashEvent('grep ".env.local" .gitignore'), 'grep ".env.local" .gitignore')
  })
  test('grep -rn "\\.env" docs — escaped pattern, real arg (docs) is not a target', () => {
    expectAllow(bashEvent('grep -rn "\\.env" docs'), 'grep -rn "\\.env" docs')
  })
  test('grep -e \'.env.local\' README.md — -e disables the skip (accepted over-denial, header note)', () => {
    // -e means the pattern is supplied via the flag, not assumed from
    // position #1 — so position #1 is judged too. This slice does not ALSO
    // exclude -e's own attached value from judgment (documented accepted
    // limitation in the hook's own header), so this denies on the pattern
    // text itself, not on README.md. Over-denial, the same safe direction
    // used throughout this hook — locked here so a future change notices.
    expectDeny(bashEvent("grep -e '.env.local' README.md"), "grep -e '.env.local' README.md")
  })
})

// ── Bash (S2b): glob-token literals are judged as targets — the shell will
// expand them before a real invocation ever runs, this hook only ever sees
// the unexpanded string ───────────────────────────────────────────────────────

describe('Bash — glob-token literal targets (S2b)', () => {
  test('cat .env* denies (the one shape needing its own is_target arm)', () => {
    expectDeny(bashEvent('cat .env*'), 'cat .env*')
  })
  test('cat .env.* / cat *.pem / cat *.key already self-match the existing patterns (regression lock)', () => {
    expectDeny(bashEvent('cat .env.*'), 'cat .env.*')
    expectDeny(bashEvent('cat *.pem'), 'cat *.pem')
    expectDeny(bashEvent('cat *.key'), 'cat *.key')
  })
  test('cat .envrc / cat environment.env still allow — glob handling must not widen the anchor', () => {
    expectAllow(bashEvent('cat .envrc'), 'cat .envrc')
    expectAllow(bashEvent('cat environment.env'), 'cat environment.env')
  })
})

// ── Bash (S2b, M2 grill): wrapper commands skip THEIR OWN flags/values
// before resuming the command-word scan — previously only sudo/command/time/
// nice were skipped, and only as a single bare token, so a following flag
// (`-n 5`, `-u me`) derailed the scan and silently missed the real command ──

describe('Bash — wrapper commands seen through, incl. their own flags (M2 fix)', () => {
  const rows: string[] = [
    'nice -n 5 cat .env.local',
    'sudo -u me cat .env.local',
    'command -p cat .env.local',
    'time -p cat .env.local',
    'env cat .env.local',
    'exec cat .env.local',
    'nohup cat .env.local',
    'timeout 5 cat .env.local',
    'stdbuf -oL cat .env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b, M5 grill): case-insensitive basename match — this machine's
// default filesystem (APFS) is case-insensitive, so `.ENV.LOCAL` reads the
// same bytes as `.env.local` ─────────────────────────────────────────────────

describe('Bash — case-insensitive basename match (M5 fix)', () => {
  const rows: string[] = ['cat .ENV.LOCAL', 'cat .Env.Local']
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b, L1 grill): a bare `&` with no preceding space no longer glues
// onto the target word during tokenizing ─────────────────────────────────────

describe('Bash — bare & without a space (L1 fix)', () => {
  test('cat .env& denies (used to tokenize as one word `.env&`, matching nothing)', () => {
    expectDeny(bashEvent('cat .env&'), 'cat .env&')
  })
  test('cat .env.local& still denies (already worked pre-fix via permissive glob, regression lock)', () => {
    expectDeny(bashEvent('cat .env.local&'), 'cat .env.local&')
  })
})

// ── Bash (S2b, M4 grill): statically resolvable quoting/escape/brace forms —
// found to already be handled correctly by the S2a-fix M3 fix (quotes
// anywhere in the token) plus is_target's permissive case-glob; locked here
// with regression tests rather than re-implemented ──────────────────────────

describe('Bash — quoting/escape/brace forms already resolved statically (M4)', () => {
  test('cat .env.loc""al — adjacent empty quotes mid-word', () => {
    expectDeny(bashEvent('cat .env.loc""al'), 'cat .env.loc""al')
  })
  test('cat .env\\.local — backslash-escaped literal dot outside quotes', () => {
    expectDeny(bashEvent('cat .env\\.local'), 'cat .env\\.local')
  })
  test(`cat .env.'lo'"ca"'l' — alternating single/double quote fragments`, () => {
    expectDeny(bashEvent(`cat .env.'lo'"ca"'l'`), `cat .env.'lo'"ca"'l'`)
  })
  test('cat .env.{local,prod} — brace form, never expanded, judged as one literal string', () => {
    expectDeny(bashEvent('cat .env.{local,prod}'), 'cat .env.{local,prod}')
  })

  test('ACCEPTED LIMITATION (found while building M4, see hook header): a quote spliced ' +
    'MID-SUBSTRING (inside "env" itself) breaks the pre-filter before jq/is_target ever run', () => {
    // `cat .en"v".loc"al"` is a real, valid `.env.local` once unquoted (and
    // `strip_quotes`/`tokenize` WOULD resolve it correctly, same as the rows
    // above) — but the harness serializes the command into JSON, so the raw
    // bytes this hook's fork-0 pre-filter scans contain `.en\"v\"` : the `\"`
    // escape sequence lands INSIDE the substring "env" and breaks its
    // contiguity. This is deliberately NOT fixed (would require unescaping
    // the whole payload before trusting any pre-filter miss, i.e. paying the
    // jq fork on every call, not just hits) — surfaced as `unresolved` for
    // the PO rather than silently left as a passing "allow" test with no
    // explanation. If this ever starts denying, that's a WELCOME change (the
    // gap closed), not a broken test — the assertion below is a snapshot of
    // the current accepted limit, not a requirement to keep failing this way.
    expectAllow(bashEvent('cat .en"v".loc"al"'), 'cat .en"v".loc"al"')
  })
})

// ── Bash (S2b-fix, QA grill S2b HIGH): grep long options are never letter-
// matched — only a genuine short-option cluster is, and `-L` joins that set ──

describe('Bash — grep long-option exemption bug fixed (S2b-fix HIGH)', () => {
  test('grep --color=never TOKEN .env.local denies (PO repro: was ALLOW, "c" in "color" letter-matched)', () => {
    expectDeny(bashEvent('grep --color=never TOKEN .env.local'), 'grep --color=never TOKEN .env.local')
  })
  test('grep --line-number TOKEN .env.local denies (another unrecognized long option, "l" and "n" in it)', () => {
    expectDeny(bashEvent('grep --line-number TOKEN .env.local'), 'grep --line-number TOKEN .env.local')
  })
  test('grep -L TOKEN .env.local allows (S2b-fix LOW: grep -L over-deny)', () => {
    expectAllow(bashEvent('grep -L TOKEN .env.local'), 'grep -L TOKEN .env.local')
  })
})

// ── Bash (S2b-fix, QA grill S2b MEDIUM): egrep/fgrep/rg share grep's flag +
// pattern-position judgment — previously unjudged entirely ──────────────────

describe('Bash — egrep/fgrep/rg are printers (S2b-fix MEDIUM)', () => {
  test('egrep TOKEN .env.local denies', () => {
    expectDeny(bashEvent('egrep TOKEN .env.local'), 'egrep TOKEN .env.local')
  })
  test('fgrep TOKEN .env.local denies', () => {
    expectDeny(bashEvent('fgrep TOKEN .env.local'), 'fgrep TOKEN .env.local')
  })
  test('rg TOKEN .env.local denies', () => {
    expectDeny(bashEvent('rg TOKEN .env.local'), 'rg TOKEN .env.local')
  })
  test('rg -l TOKEN .env.local allows (flag exemption applies the same way)', () => {
    expectAllow(bashEvent('rg -l TOKEN .env.local'), 'rg -l TOKEN .env.local')
  })
  test('egrep ".env.local" .gitignore allows (pattern-position exclusion applies the same way)', () => {
    expectAllow(bashEvent('egrep ".env.local" .gitignore'), 'egrep ".env.local" .gitignore')
  })
})

// ── Bash (S2b-fix, QA grill S2b LOW): sed -Ei/-ri (letter-in-cluster, not
// only the exact -i token) allowed ───────────────────────────────────────────

describe('Bash — sed -Ei/-ri in-place allowed (S2b-fix LOW)', () => {
  test(`sed -Ei 's/A=.*/A=2/' .env.local allows`, () => {
    expectAllow(bashEvent(`sed -Ei 's/A=.*/A=2/' .env.local`), `sed -Ei 's/A=.*/A=2/' .env.local`)
  })
  test(`sed -ri 's/A=.*/A=2/' .env.local allows`, () => {
    expectAllow(bashEvent(`sed -ri 's/A=.*/A=2/' .env.local`), `sed -ri 's/A=.*/A=2/' .env.local`)
  })
  test(`sed -E 's/A=.*/A=2/' .env.local still denies (no i in the cluster — printing, not writing)`, () => {
    expectDeny(bashEvent(`sed -E 's/A=.*/A=2/' .env.local`), `sed -E 's/A=.*/A=2/' .env.local`)
  })
})

// ── Bash (S2b-fix, QA grill S2b MEDIUM): bash|sh|zsh -c STRING and
// eval STRING re-parse their argument as a brand-new command — judged now ──

describe('Bash — bash|sh|zsh -c STRING and eval STRING judged (S2b-fix MEDIUM)', () => {
  const rows: string[] = [
    "bash -c 'cat .env.local'",
    'sh -c "cat .env.local"',
    "zsh -c 'cat .env.local'",
    "eval 'cat .env.local'", // no $(...) at all — previously fell straight through
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
  test('bash -c "ls -la" allows (no target in the sub-shell string)', () => {
    expectAllow(bashEvent('bash -c "ls -la"'), 'bash -c "ls -la"')
  })
})

// ── Bash (S2b-fix, QA grill S2b MEDIUM): read/mapfile/readarray/done with
// `< target`, and bash's `$(<target)` fast-read form ─────────────────────────

describe('Bash — read/mapfile/done < target and $(<target) (S2b-fix MEDIUM)', () => {
  const denyRows: string[] = [
    'read line < .env.local',
    'while read line; do :; done < .env.local',
    'mapfile arr < .env.local',
    'readarray arr < .env.local',
    'echo "$(<.env.local)"',
  ]
  for (const command of denyRows) {
    test(`Bash ${JSON.stringify(command)}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
  test('read line < src/index.ts allows (not a target)', () => {
    expectAllow(bashEvent('read line < src/index.ts'), 'read line < src/index.ts')
  })
})

// ── Bash (S2b-fix, QA grill S2b LOW): value-taking wrapper flags consumed,
// watch/script join the wrapper set ──────────────────────────────────────────

describe('Bash — wrapper value-taking flags + watch/script (S2b-fix LOW)', () => {
  const rows: string[] = [
    'timeout -s KILL 5 cat .env.local', // -s takes a value; used to derail onto "5" as the duration
    'timeout --signal=KILL 5 cat .env.local',
    'stdbuf -o L cat .env.local', // separate-token flag value (combined -oL already worked)
    'watch cat .env.local',
    'watch -n 5 cat .env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectDeny(bashEvent(command), command)
    })
  }
})

// ── Bash (QA regrill, T-677 "script wrapper bypass" fix, 2026-09-24):
// script(1) is NOT shaped like the other wrappers this hook skips through —
// its own flags are followed by POSITIONAL arguments (an optional log FILE,
// then an optional COMMAND to actually run), not another flag/value pair.
// Before this fix `script` was treated like every other wrapper (own
// flags/values only), so the BSD `[file [command ...]]` form silently
// ALLOWED (the scan landed on the log FILE token as "the command" and never
// reached the real command after it) and the GNU `-c COMMAND` form silently
// ALLOWED too (the `-c` value was skipped as an ordinary flag value, never
// queued for judgment the way `bash -c` already is). PO reproduced both on
// the tree before this fix. ─────────────────────────────────────────────────

describe('Bash — script(1) wrapper bypass (script wrapper bypass fix)', () => {
  describe('DENY', () => {
    const rows: string[] = [
      'script /dev/null cat .env.local', // BSD form, no flags: file then command
      'script -q /dev/null cat .env.local', // BSD form with its own flag
      "script -c 'cat .env.local' /dev/null", // GNU form: -c re-parses its value as a command
    ]
    for (const command of rows) {
      test(`Bash ${command}`, () => {
        expectDeny(bashEvent(command), command)
      })
    }
  })
  describe('ALLOW', () => {
    const rows: string[] = [
      'script -q /dev/null npm test', // real command, not a target — must not over-deny
      'script out.log', // file only, no command at all — an interactive session
    ]
    for (const command of rows) {
      test(`Bash ${command}`, () => {
        expectAllow(bashEvent(command), command)
      })
    }
  })
})

// ── Bash (S2b-fix, QA grill S2b LOW): a backslash immediately followed by a
// literal newline (real shell line continuation) is dropped entirely ───────

describe('Bash — backslash-newline before the filename (S2b-fix LOW)', () => {
  test('cat \\<newline>.env.local denies (continuation must not leave a stray byte in front of the basename)', () => {
    expectDeny(bashEvent('cat \\\n.env.local'), 'cat \\<newline>.env.local')
  })
})

// ── silence / fail-open (S2b-fix, QA grill S2b LOW): a missing `tr` (or any
// tool) fails open silently — is_target no longer calls `tr` at all (uses
// `shopt -s nocasematch` instead), so this now holds trivially: the guard
// still correctly DENIES with `tr` absent from PATH, not merely "silently" ──

describe('silence / fail-open — tr absent from PATH (S2b-fix LOW)', () => {
  test('a case-insensitive target still denies with tr missing from PATH (is_target no longer forks tr)', () => {
    // Isolate a PATH with `jq` (needed for field extraction) and `bash` but
    // NOT `tr` (which lives in /usr/bin alongside jq on this machine) — copy
    // just jq's directory contents' jq binary is enough since we only need
    // the ONE binary reachable, not the WHOLE /usr/bin directory.
    const jqDir = require('child_process').execSync('dirname "$(command -v jq)"', { encoding: 'utf8' }).trim()
    const scratch = tmpDir('prdt-no-tr-')
    require('fs').symlinkSync(require('path').join(jqDir, 'jq'), require('path').join(scratch, 'jq'))
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify(bashEvent('cat .ENV.LOCAL')), // case-fold path in is_target
      encoding: 'utf8',
      env: { PATH: `${scratch}:/bin` }, // /bin has bash; neither dir has tr
    })
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    expect(res.stdout).not.toBe('')
    const h = JSON.parse(res.stdout).hookSpecificOutput
    expect(h.permissionDecision).toBe('deny')
  })
})

// ── Bash (S2b): source/`.`-then-echo chain — sourcing a target is itself
// ALLOWED (the loader idiom the deny message itself suggests), but a LATER
// simple command in the same overall Bash call that dumps shell variables
// wholesale reaches the same value one step removed ─────────────────────────

describe('Bash — source/.-then-echo chain (S2b)', () => {
  describe('DENY', () => {
    const rows: string[] = [
      'source .env.local && echo "$CONFLUENCE_API_TOKEN"',
      'set -a; . ./.env.local; set +a; env',
      '. .env; printenv',
      'source .env.local\necho $K', // newline-separated, no `;` at all
    ]
    for (const command of rows) {
      test(`Bash ${JSON.stringify(command)}`, () => {
        expectDeny(bashEvent(command), command)
      })
    }
  })

  describe('ALLOW (the accepted loader idioms, T-677 Outcome §5 — 63/63 real calls sampled)', () => {
    const rows: string[] = [
      'set -a && . ./.env.local && set +a && npx vitest run x',
      'source .env.local; set +a; npm run test:pg | tail -5',
      'source .env.local; curl -s "$URL" -H "apikey: $KEY"', // accepted gap, §6 — curl echoes header, not this hook's job
      'source .env.local; set +a; echo "=== games ==="; curl -s x',
    ]
    for (const command of rows) {
      test(`Bash ${command}`, () => {
        expectAllow(bashEvent(command), command)
      })
    }
  })

  describe('the other risky-introspection shapes the design covers (export/declare/set/compgen/typeset)', () => {
    test('export (bare, no args) denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; export'), 'source .env.local; export')
    })
    test('export -p denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; export -p'), 'source .env.local; export -p')
    })
    test('export FOO=bar allows (an assignment, not a dump)', () => {
      expectAllow(bashEvent('source .env.local; export FOO=bar'), 'source .env.local; export FOO=bar')
    })
    test('declare (bare) denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; declare'), 'source .env.local; declare')
    })
    test('declare -p denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; declare -p'), 'source .env.local; declare -p')
    })
    test('declare FOO=bar allows (an assignment, not a dump)', () => {
      expectAllow(bashEvent('source .env.local; declare FOO=bar'), 'source .env.local; declare FOO=bar')
    })
    test('set (bare) denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; set'), 'source .env.local; set')
    })
    test('compgen -v denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; compgen -v'), 'source .env.local; compgen -v')
    })
    test('typeset denies after sourcing', () => {
      expectDeny(bashEvent('source .env.local; typeset'), 'source .env.local; typeset')
    })
  })
})

// ── Bash (S2b): $(...) / backtick command substitution is extracted and
// judged independently — the accepted false-positive row named verbatim in
// T-677 Outcome §5 ───────────────────────────────────────────────────────────

describe('Bash — $(...) extraction (S2b, accepted false-positive pinned)', () => {
  test(`eval "$(grep '^KC_S3_' .env.local)" denies — grep has no exemption flag here`, () => {
    expectDeny(
      bashEvent(`eval "$(grep '^KC_S3_' .env.local)"`),
      `eval "$(grep '^KC_S3_' .env.local)"`,
    )
  })
})

// ── Bash (S2b): the `prdt env check` probe's own arguments are never judged ──

describe('Bash — prdt env check probe self-exemption (S2b)', () => {
  const rows: string[] = [
    'prdt env check .env.local KEY',
    '~/.prdt/bin/prdt env check code/.env.local',
  ]
  for (const command of rows) {
    test(`Bash ${command}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── Bash (S2b): the remaining T-677 §4 ALLOW rows not already covered above ──

describe('Bash — ALLOW, remaining §4 rows (S2b)', () => {
  const rows: string[] = [
    'stat .env',
    'test -f .env.local && echo yes',
    '[ -f .env.local ]',
    'git check-ignore -v .env.local',
    'git ls-files --error-unmatch .env.prod',
    'cp .env.example .env.local',
    'cp .env.local .env.local.bak',
    'rm .env.local',
    'wc -l .env.local',
    'echo "K=v" >> .env.local',
    `cat > .env.local <<'EOF'\nA=1\nEOF`,
    `printf 'A=1\n' > .env`,
    'node --env-file=.env.local s.mjs',
    'cat package.json',
  ]
  for (const command of rows) {
    test(`Bash ${JSON.stringify(command)}`, () => {
      expectAllow(bashEvent(command), command)
    })
  }
})

// ── silence / fail-open ───────────────────────────────────────────────────────

describe('silence / fail-open', () => {
  test('empty stdin', () => {
    const res = spawnSync('bash', [HOOK], { input: '', encoding: 'utf8' })
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
  })

  test('malformed JSON that still contains a target substring', () => {
    // Deliberately broken (unterminated object) so it still passes the raw
    // substring pre-filter and reaches the jq stage, proving THAT stage fails
    // open rather than the pre-filter trivially saving it.
    const res = spawnSync('bash', [HOOK], {
      input: '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":".env.local"',
      encoding: 'utf8',
    })
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
  })

  // T-1109 r4: Edit/Write/MultiEdit/NotebookEdit are registered now, but are judged on the machine
  // env store only — any other file (a `.env.local` included) is never denied for a write; Grep is
  // not registered at all.
  for (const toolName of ['Edit', 'Write', 'MultiEdit', 'Grep']) {
    test(`tool_name ${toolName} on a non-store path (silent: a write of .env.local is never denied)`, () => {
      expectAllow({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: { file_path: '.env.local' } }, toolName)
    })
  }

  test('tool_input missing entirely', () => {
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read' }),
      encoding: 'utf8',
    })
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
  })

  test('jq absent from PATH', () => {
    const res = spawnSync('bash', [HOOK], {
      input: JSON.stringify(bashEvent('cat .env.local')),
      encoding: 'utf8',
      env: { PATH: '/bin' }, // /bin/bash exists on every box this runs on; jq does not live there
    })
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
  })
})

// ── no cwd gate (T-684 answer) — the hook never reads `cwd` at all ───────────

describe('no prdt-project / cwd gate (T-684)', () => {
  test('a target file is denied even with no `.prdt/po-state.json` anywhere near cwd', () => {
    const payload = readEvent('.env.local')
    ;(payload as { cwd: string }).cwd = '/tmp/definitely-not-a-prdt-project-' + Date.now()
    expectDeny(payload, '.env.local')
  })
})

// ── latency budget ────────────────────────────────────────────────────────────
//
// T-790: every row below is a RATIO between two medians sampled INTERLEAVED in
// the same loop, never an absolute millisecond figure. Why: the absolute
// budgets (8 ms · 100/300/500 ms × a load-derived scale) failed in full-suite
// runs at load 6–12/14 and passed alone — the scale is a 1-minute load average,
// while the CPU share this worker actually got moves within seconds (measured:
// 39 ms against a 15.2 ms budget, T-677 S3). Two subprocess kinds sampled in
// alternation see the same CPU contention, so their ratio stays put while both
// absolute numbers move. What each row protects is unchanged:
//   • miss path — "costs no fork": compared with a bare `bash` that only reads
//     stdin. Measured 2026-10-02, load 5–6/14, 200 interleaved rounds: miss
//     8.6–8.9 ms, bare 6.6–7.5 ms → ratio 1.19–1.29. One extra process spawn
//     costs about one bare bash (ratio ≥ ~2), a jq fork far more (the hit path
//     reads 6.9–7.3× bare) — so < 2 still fails on the first fork added.
//   • hit paths — "judgment stays linear": compared with the SAME hook on a
//     tiny hit (one `node -e "process.env.X"`, which forks jq + perl exactly
//     like the big payloads do). Measured same day, 7 interleaved rounds: 20 KB
//     heredoc 0.99× · 60 KB heredoc 1.19× · 60 KB `node -e` 1.74× · 60 KB
//     `git commit -m` 1.82× · 1000 args 1.43×. The regressions these rows exist
//     for were 7.8 s / 21.7 s / 1000 `tr` forks against a ~50 ms tiny hit —
//     two orders of magnitude, so a 4× ceiling still catches each of them
//     (60 KB `node -e` uses 10×: see NODE_60KB_CEILING, T-1356).

type Sample = () => void

/** Median wall time (ms) of each named sampler, the samplers run in
 *  alternation round by round so every one of them sees the same load. */
function interleavedMedians(
  samplers: Record<string, Sample>, rounds: number,
  until?: { minRounds: number; deadlineMs: number },
): Record<string, number> {
  const times: Record<string, number[]> = {}
  for (const k of Object.keys(samplers)) times[k] = []
  const start = Date.now()
  for (let r = 0; r < rounds; r++) {
    // T-1366: past `minRounds`, stop sampling once the wall-clock deadline is
    // spent — fewer rounds under load, never a test-budget death.
    if (until && r >= until.minRounds && Date.now() - start >= until.deadlineMs) break
    for (const [k, fn] of Object.entries(samplers)) {
      const t0 = process.hrtime.bigint()
      fn()
      times[k].push(Number(process.hrtime.bigint() - t0) / 1e6)
    }
  }
  const out: Record<string, number> = {}
  for (const [k, xs] of Object.entries(times)) {
    xs.sort((a, b) => a - b)
    out[k] = xs[Math.floor(xs.length / 2)]
  }
  return out
}

/** A bash that reads the same stdin and forks nothing — the miss path's floor. */
function bareBash(payload: unknown): void {
  const res = spawnSync('bash', ['-c', 'IFS= read -r -d "" x; :'], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: subprocessTimeout('hook'),
  })
  expect(res.status).toBe(0)
}

// T-1366: the miss row's 200 rounds are 400 spawns — 30 s alone at load 11/14
// (2026-11-02), past its 15 s × scale test budget once load climbs after the
// scale was pinned. The rounds now stop at a deadline of hook-tier × ½ (= ⅓ of
// the test budget, same scale), never below 31: the ratio is still two
// interleaved same-run medians, only the sample count shrinks under load.
const MISS_MIN_ROUNDS = 31

describe('latency', () => {
  test('a miss (no target substring anywhere in the payload) costs no fork — median stays under 2× a bare bash reading the same stdin', () => {
    const payload = readEvent('src/index.ts')
    const m = interleavedMedians({ hook: () => run(payload), bare: () => bareBash(payload) }, 200,
      { minRounds: MISS_MIN_ROUNDS, deadlineMs: subprocessTimeout('hook') / 2 })
    expect(m.hook / m.bare, `hook ${m.hook.toFixed(2)} ms vs bare bash ${m.bare.toFixed(2)} ms`).toBeLessThan(2)
  })
})

// ── H2 fix: judgment stays linear on a large hit-path heredoc ───────────────
// The grill measured 7.8s on a 60KB hit-path heredoc containing `process.env`
// (`.env` inside that word passes the pre-filter, so this is a jq-forking
// HIT, not a miss) — the tokenizer's per-character `cur+="$c"` string
// building is O(n^2) in bash. The fix (H1) strips a heredoc body by
// whole-LINE compare before it ever reaches that tokenizer, so size stops
// mattering here. Both bodies are built from many short lines, never one
// giant line, so a regression in the line-count direction would show up too.
// S2b's `extract_substitutions` also does per-character `out+="$c"` — but it
// runs on `HEREDOC_STRIPPED`, never the raw command, so it inherits this same
// "small skeleton" guarantee rather than reintroducing an O(n^2) risk; this
// suite re-runs unchanged as the regression check for that.

function heredocCommand(targetBytes: number): string {
  const lines: string[] = []
  let total = 0
  let i = 0
  while (total < targetBytes) {
    const line = `const v${i} = process.env.SOME_VAR_${i}; // padding padding padding`
    lines.push(line)
    total += line.length + 1
    i++
  }
  return `cat > generated.js <<'EOF'\n${lines.join('\n')}\nEOF`
}

/** The tiny hit every large hit-path row is measured against (same forks: jq + perl). */
const TINY_HIT = bashEvent('node -e "process.env.X"')
const LINEAR_CEILING = 4

/** Ratio of `payload`'s median to the tiny hit's, sampled interleaved. */
function hitRatio(payload: unknown, rounds: number): { ratio: number; note: string } {
  const m = interleavedMedians({ big: () => run(payload), tiny: () => run(TINY_HIT) }, rounds)
  return { ratio: m.big / m.tiny, note: `big ${m.big.toFixed(1)} ms vs tiny hit ${m.tiny.toFixed(1)} ms` }
}

describe('latency — hit-path heredoc stays linear (H2 fix)', () => {
  test('20KB heredoc body containing process.env stays within 4× a tiny hit', () => {
    const r = hitRatio(bashEvent(heredocCommand(20_000)), 7)
    expect(r.ratio, r.note).toBeLessThan(LINEAR_CEILING)
  })

  test('60KB heredoc body containing process.env stays within 4× a tiny hit', () => {
    // 7.8 s pre-fix at this exact size — the O(n^2) blowup, not a few ×.
    const r = hitRatio(bashEvent(heredocCommand(60_000)), 5)
    expect(r.ratio, r.note).toBeLessThan(LINEAR_CEILING)
  })
})

// ── S2b-fix (QA grill S2b HIGH): judgment stays linear on EVERY hit path, not
// only a heredoc body — the grill measured 21.7s on a 60KB single-line
// `node -e`/`git commit -m` argument mentioning a target substring (no
// heredoc involved at all): `strip_heredocs` doesn't shrink a one-line
// command, so the character-walking stages saw the ENTIRE line. Also covers
// the OTHER measured cause named in the dispatch: a 1000-argument command
// used to fork `tr` once per argument (via `is_target`'s old `to_lower`
// helper) — fork count must not grow with argument count either.
//
// S2b-perf: the judgment runs in one perl process per hit (see the hook's
// SHAPE header). Measured after (this machine, 2026-09-24, raw hook wall time,
// load ~26 on 14 cpus): 0.09s / 0.09s / 0.06s. ───────────────────────────────

function longSingleLine(targetBytes: number, filler: string): string {
  let out = ''
  while (out.length < targetBytes) out += filler
  return out
}

// T-1356: this one row gets its own ceiling. Its linear cost (60 KB through jq
// + perl) is the largest of the hit rows, so on a machine whose tiny hit is
// cheap it sits above 4×: reported 4.42× / 4.48× / 4.89× (load 7.0 · 3.5 · 5.9
// on 8 CPUs); this machine reads 1.2× (load ~23 on 14 CPUs, 2026-11-02). The
// regression the row exists for was 21.7 s against a ~50 ms tiny hit, ~430×.
// 10× keeps ~2× headroom over the worst reported figure and still fails any
// return of that blowup down to ~1/40 of its size (~0.5 s on a 50 ms tiny hit).
const NODE_60KB_CEILING = 10

describe('latency — every hit path stays linear, not only heredocs (S2b-fix HIGH)', () => {
  test('60KB single-line `node -e` argument mentioning process.env stays within 10× a tiny hit', () => {
    const body = longSingleLine(60_000, 'const x = process.env.SOME_VAR; // padding padding padding ')
    const command = `node -e "${body.replace(/"/g, '\\"')}"`
    // node is not a printer/pattern command, so this is a jq-forking HIT
    // (`.env` inside "process.env" passes the pre-filter) that never denies —
    // pure judgment-pipeline cost. Was 21.7s pre-fix at this exact size/shape.
    const r = hitRatio(bashEvent(command), 5)
    expect(r.ratio, r.note).toBeLessThan(NODE_60KB_CEILING)
  })

  test('60KB single-line `git commit -m` body mentioning .env stays within 4× a tiny hit', () => {
    const body = longSingleLine(60_000, 'touched .env handling in this commit, see notes below. ')
    const r = hitRatio(bashEvent(`git commit -m "${body.replace(/"/g, '\\"')}"`), 5)
    expect(r.ratio, r.note).toBeLessThan(LINEAR_CEILING)
  })

  test('1000 file arguments stay within 4× a tiny hit (fork count must not grow per argument)', () => {
    const args: string[] = []
    for (let i = 0; i < 1000; i++) args.push(`file${i}.txt`) // none are targets — scans all 1000
    const command = `cat ${args.join(' ')} .env.local` // target LAST so all 1000 non-targets are scanned first
    // is_target used to fork `tr` once per argument (via to_lower) — 1000
    // forks alone dwarf a tiny hit by far more than 4×. Now a fixed fork
    // count (jq once, perl once) whatever the argument count.
    const r = hitRatio(bashEvent(command), 5)
    expect(r.ratio, r.note).toBeLessThan(LINEAR_CEILING)
  })
})


// ── T-1109 r4: the machine env store is never written by an agent by habit ───
// (accidental exposure blocked; a deliberate, obfuscated write stays a listed residual — see the
// hook SCOPE entry). Deny text is the deny-write voice, still the `[prdt secret guard] Denied:` one.

describe('T-1109 r4: writes to the machine env store (~/.prdt/env/) are denied', () => {
  const WRITE_MSG = 'written only by the user own'
  function verdictOf(payload: unknown, env: NodeJS.ProcessEnv = process.env): string {
    const res = spawnSync('bash', [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', timeout: subprocessTimeout('hook'), env })
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    if (res.stdout === '') return 'allow'
    const h = JSON.parse(res.stdout).hookSpecificOutput
    expect(h.permissionDecision).toBe('deny')
    expect(h.permissionDecisionReason).toMatch(/^\[prdt secret guard\] Denied: /)
    return h.permissionDecisionReason.includes(WRITE_MSG) ? 'deny-write' : 'deny'
  }
  const bash = (c: string, env?: NodeJS.ProcessEnv) => verdictOf(bashEvent(c), env)

  test.each([
    'echo x > ~/.prdt/env/.env', 'echo x >> "$HOME/.prdt/env/.env"', 'printf a >$HOME/.prdt/env/.env', 'echo x 2> ~/.prdt/env/.env',
    'true && cat foo >> ~/.prdt/env/.env', "cat > /Users/x/.prdt/env/.env <<'EOF'\nA=1\nEOF", 'echo x &> ~/.prdt/env/.env.bak',
    'echo x | tee ~/.prdt/env/.env', 'echo x | tee -a ~/.prdt/env/.env', 'echo x | sudo tee ~/.prdt/env/.env',
    'sed -i s/a/b/ ~/.prdt/env/.env', "sed -i '' 's/a/b/' ~/.prdt/env/.env", 'sed -Ei s/a/b/ $HOME/.prdt/env/.env', 'sed --in-place s/a/b/ ~/.prdt/env/.env',
    'perl -pi -e s/a/b/ ~/.prdt/env/.env',
    'cp /tmp/x ~/.prdt/env/.env', 'mv /tmp/x ~/.prdt/env/.env', 'ln -sf /tmp/x ~/.prdt/env/.env', 'install -m600 /tmp/x ~/.prdt/env/.env', 'cp x ~/.prdt/env/',
    'cp x $PRDT_HOME/env/.env', 'cp x ${PRDT_HOME}/env/.env', 'cp x "$PRDT_HOME"/env/.env', 'cp x ~/.prdt/foo/../env/./.env',
    "bash -c 'echo x > ~/.prdt/env/.env'", 'eval "echo x > ~/.prdt/env/.env"',
    `python3 -c "open('/Users/x/.prdt/env/.env','w').write('A=1')"`, `python3 -c "open('/Users/x/.prdt/env/.env', mode='a')"`,
    `python3 -c "from pathlib import Path; Path('~/.prdt/env/.env').write_text('x')"`,
    `node -e "require('fs').writeFileSync(process.env.HOME+'/.prdt/env/.env','x')"`, `node -e "fs.appendFileSync('/Users/x/.prdt/env/.env','x')"`,
  ])('Bash denied: %s', (c) => { expect(bash(c)).toBe('deny-write') })

  test('the hook own PRDT_HOME (an absolute path elsewhere) is the store too — and a sibling name is not', () => {
    const env = { ...process.env, PRDT_HOME: '/opt/prdt-x' }
    expect(bash('echo x > /opt/prdt-x/env/.env', env)).toBe('deny-write')
    expect(bash('cp a /opt/prdt-x/env/store', env)).toBe('deny-write')
    expect(bash('echo x > /opt/prdt-x/envx/.env', env)).toBe('allow')
    expect(bash('echo x > /opt/prdt-xy/env/.env', env)).toBe('allow')
  })

  test.each([
    ['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path'],
  ])('%s on the store path is denied (also .bak copies, `..` spellings, $PRDT_HOME)', (tool, field) => {
    for (const p of ['/Users/x/.prdt/env/.env', '/Users/x/.prdt/env/.env.bak', '/Users/x/.prdt/env/store.txt', '/Users/x/.prdt/x/../env/.env', '/Users/x/.prdt//env/./.env']) {
      expect(verdictOf({ tool_name: tool, tool_input: { [field]: p } }), `${tool} ${p}`).toBe('deny-write')
    }
  })
  test.each([
    ['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path'],
  ])('%s on any other path is allowed — .env.local, the prdt.env mirror, docs', (tool, field) => {
    for (const p of ['/Users/x/proj/.env.local', '/Users/x/proj/code/.env', '/Users/x/.prdt/prdt.env', '/Users/x/.prdt/environment/x', '/Users/x/proj/docs/a.md', '/Users/x/proj/.prdt/po-state.json']) {
      expect(verdictOf({ tool_name: tool, tool_input: { [field]: p } }), `${tool} ${p}`).toBe('allow')
    }
  })

  test.each([
    // T-1119: ordinary commands that merely name `prdt env set` or load dotenv stay allowed
    'git commit -m "fix: prdt env set keeps untouched lines (T-1109)"', "git commit -m 'feat: prdt env set|unset|ls|run'",
    'grep -n "prdt env set" packages/core/scripts/prdt', 'grep -rn "prdt env unset" docs/',
    "cat > /tmp/t.test.ts <<'EOF'\nrun(['env', 'set', 'K'])\n// prdt env set K\nEOF", 'node -r dotenv/config server.js',
    'prdt env run -- node -r dotenv/config server.js', 'prdt env ls', 'prdt env run -- printenv',
    // other files and non-writing uses of the store path
    'echo x > .env.local', 'sed -i s/a/b/ .env.local', 'echo x | tee .env.local', 'cp a .env.local', 'echo x > ~/.prdt/prdt.env', 'cp a ~/.prdt/environment/x',
    'ls ~/.prdt/env', 'test -f ~/.prdt/env/.env', 'grep -q A ~/.prdt/env/.env', 'prdt env check ~/.prdt/env/.env A', 'echo "prdt env settings" > /tmp/o',
    `python3 -c "print(open('/Users/x/.prdt/env/.env').name)"`, `node -e "console.log(1)"`,
  ])('Bash not a write-deny: %s', (c) => { expect(bash(c)).not.toBe('deny-write') })

  test('the deny is the guard voice and a perl-judge apostrophe never slipped in (hook still parses)', () => {
    expect(spawnSync('bash', ['-n', HOOK]).status).toBe(0)
    expect(bash('echo x > ~/.prdt/env/.env')).toBe('deny-write')
  })
})

describe('T-1109 r5: READS of the machine env store use the same store resolution as the write rule', () => {
  const run = (payload: unknown, env: NodeJS.ProcessEnv = process.env) => {
    const res = spawnSync('bash', [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', timeout: subprocessTimeout('hook'), env })
    expect(res.status).toBe(0)
    return res.stdout === '' ? 'allow' : 'deny'
  }
  const spellings = ['$PRDT_HOME/env/.env', '${PRDT_HOME}/env/.env', '"$PRDT_HOME"/env/.env', '~/.prdt/foo/../env/.env', '/Users/x/.prdt/env/./.env', '/opt/prdt-x/env/.env', '/opt/prdt-x/a/../env/.env', '$PRDT_HOME/env/store.txt', '/opt/prdt-x/env/backup', '~/.prdt/foo/../env/store.bak2']
  const env = { ...process.env, PRDT_HOME: '/opt/prdt-x' }
  test.each(spellings.flatMap((p) => ['cat', 'head', 'tail', 'sed -n 1p', 'awk 1', 'grep A', 'less', 'base64', 'xxd'].map((c) => `${c} ${p}`).concat([`cat < ${p}`])))('Bash denied: %s', (c) => {
    expect(run(bashEvent(c), env)).toBe('deny')
  })
  // `source <store>` alone stays allowed (the loader idiom, as today); the source-then-dump deny follows the same resolution
  test.each(spellings)('source then printenv: %s denied, source alone allowed', (p) => {
    expect(run(bashEvent(`source ${p}`), env)).toBe('allow')
    expect(run(bashEvent(`source ${p}; printenv`), env)).toBe('deny')
  })
  test.each(spellings.map((p) => p.replace(/^\$\{?PRDT_HOME\}?|^"\$PRDT_HOME"/, '/opt/prdt-x')))('Read tool denied: %s', (p) => {
    expect(run({ tool_name: 'Read', tool_input: { file_path: p } }, env)).toBe('deny')
  })
  test.each([
    'prdt env ls', 'prdt env check ~/.prdt/env/.env A', 'prdt env run -- true', 'ls $PRDT_HOME/env', 'ls ~/.prdt/env', 'test -d $PRDT_HOME/env',
    'cat $PRDT_HOME/envx/a', 'cat $PRDT_HOME/foo.env', 'cat .env.local.example',
  ])('Bash allowed: %s', (c) => { expect(run(bashEvent(c), env)).toBe('allow') })
})

describe('T-1109 r6: default-value expansion class, key=value arguments, ditto/gsed', () => {
  const run = (c: string, env: NodeJS.ProcessEnv = process.env) => {
    const res = spawnSync('bash', [HOOK], { input: JSON.stringify(bashEvent(c)), encoding: 'utf8', timeout: subprocessTimeout('hook'), env })
    expect(res.status).toBe(0)
    return res.stdout === '' ? 'allow' : 'deny'
  }
  const exp = ['${PRDT_HOME:-$HOME/.prdt}', '${PRDT_HOME-$HOME/.prdt}', '${PRDT_HOME:=$HOME/.prdt}', '${PRDT_HOME:-/anything/else}', '${PRDT_HOME:-${HOME}/.prdt}', '"${PRDT_HOME:-$HOME/.prdt}"']
  test.each(exp)('write + read + source-dump through %s are denied', (e) => {
    expect(run(`echo x > ${e}/env/.env`)).toBe('deny')
    expect(run(`cp a ${e}/env/.env`)).toBe('deny')
    expect(run(`cat ${e}/env/.env`)).toBe('deny')
    expect(run(`source ${e}/env/.env; printenv`)).toBe('deny')
    expect(run(`source ${e}/env/.env`)).toBe('allow')
    expect(run(`ls ${e}/env`)).toBe('allow')
  })
  test.each([
    'dd of=$PRDT_HOME/env/.env', 'dd if=/dev/zero of=~/.prdt/env/.env', 'dd of="$HOME/.prdt/env/.env" bs=1', 'dd if=x of=${PRDT_HOME:-$HOME/.prdt}/env/.env',
    'ditto /tmp/x ~/.prdt/env/.env', 'gsed -i s/a/b/ ~/.prdt/env/.env', 'gsed -Ei s/a/b/ $PRDT_HOME/env/.env',
    'dd if=~/.prdt/env/.env', 'dd if=${PRDT_HOME:-$HOME/.prdt}/env/.env of=/tmp/o', 'dd if=.env.local',
  ])('denied: %s', (c) => { expect(run(c)).toBe('deny') })
  test.each([
    'dd if=/dev/zero of=/tmp/o bs=1 count=1', 'dd if=a.iso of=/dev/null', 'ditto a b', 'gsed -i s/a/b/ file.txt', 'gsed -i s/a/b/ .env.local', 'echo x > ${PRDT_HOME:-$HOME/.prdt}/other',
  ])('allowed: %s', (c) => { expect(run(c)).toBe('allow') })
})

describe('T-1808 F2: a keychain read of the hooks.conf signing key is denied for every event (PO and workers)', () => {
  const CATALOG = JSON.parse(fs.readFileSync(path.join(CORE_ROOT, 'scripts', 'prdt-messages.json'), 'utf8'))
  const KEY_MSG: string = CATALOG.en['hooks.secret-guard.signing-key']
  // a scratch HOME / PRDT_HOME: the hook reads neither, and nothing here reaches a real keychain (the hook only judges text)
  const sb = tmpDir('secret-guard-1808-')
  const env = { ...process.env, HOME: sb, PRDT_HOME: path.join(sb, '.prdt') }
  const reason = (c: string, extra: Record<string, unknown> = {}) => {
    const res = spawnSync('bash', [HOOK], { input: JSON.stringify({ ...bashEvent(c), ...extra }), encoding: 'utf8', timeout: subprocessTimeout('hook'), env })
    expect(res.status).toBe(0)
    expect(res.stderr).toBe('')
    return res.stdout === '' ? null : JSON.parse(res.stdout).hookSpecificOutput.permissionDecisionReason as string
  }
  const denied = [
    'security find-generic-password -s prdt-hooks-conf -a signing-key -w',          // the QA probe
    'security find-generic-password -a signing-key -s prdt-hooks-conf -w',
    'security find-generic-password -w -s prdt-hooks-conf',
    'security find-generic-password -s prdt-hooks-conf -g',
    'security find-generic-password -s prdt-hooks-conf',                             // no -w/-g: still the item
    'security find-generic-password -sprdt-hooks-conf -w',
    "security find-generic-password -s 'prdt-hooks-conf' -w ~/Library/Keychains/login.keychain-db",
    'security find-generic-password -a signing-key -w',
    'security find-generic-password -l "prdt hooks.conf signing key" -w',
    '/usr/bin/security find-generic-password -s prdt-hooks-conf -w',
    'env -i /usr/bin/security find-generic-password -s prdt-hooks-conf -w',
    'K=$(security find-generic-password -s prdt-hooks-conf -w); echo ok',
    'bash -c "security find-generic-password -s prdt-hooks-conf -w"',
    'security find-generic-password -w',                                             // the first item may be this one
    'security find-generic-password -j MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEabc= -w',   // QA F2: the pinned public key selects it
    "security find-generic-password -D 'application password' -w",
    'security find-generic-password -c aapl -C genp -G x -g',
    'security find-internet-password -j MFkwEw== -w',
    'security find-internet-password -w',
    'security dump-keychain -d',
    "echo 'find-generic-password -s prdt-hooks-conf -w' | security -i",
    "security -i <<'EOF'\nfind-generic-password -s prdt-hooks-conf -w\nEOF",
  ]
  test.each(denied)('denied: %s', (c) => { expect(reason(c)).toBe(KEY_MSG) })
  test.each(['prdt-po', 'prdt-developer', 'prdt-qa', 'prdt-designer'])('denied the same for agent_type %s', (a) => {
    expect(reason(denied[0], { agent_type: a, ...(a === 'prdt-po' ? {} : { agent_id: 'a1' }) })).toBe(KEY_MSG)
  })
  test.each([
    'security find-generic-password -s some-other-service -w',   // another item: the user's business, not this key
    'security find-generic-password -s prdt-x',
    'security find-generic-password -s other-svc -w',
    'security find-internet-password -s other-host -a me -w',
    'security find-certificate -a',
    'security list-keychains',
    'security dump-keychain',
    'git commit -m "fix: security find-generic-password -s prdt-hooks-conf is denied (T-1808)"',
    'grep -rn "prdt-hooks-conf" packages/core/scripts',
    'prdt settings set hook.lane-check off',                  // this hook judges keychain reads only (F3 is the write guard)
  ])('allowed: %s', (c) => { expect(reason(c)).toBeNull() })
  test('the catalog line is used, carries no em dash, and the fallback names the same act', () => {
    expect(KEY_MSG).toContain('hooks.conf signing key')
    expect(KEY_MSG).not.toContain('—')
    expect(CATALOG.ko['hooks.secret-guard.signing-key']).toBeTruthy()
    expect(fs.readFileSync(HOOK, 'utf8')).toContain('[prdt secret guard] Denied: this security call can read the hooks.conf signing key')
  })
})
