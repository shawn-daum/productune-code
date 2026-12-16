/**
 * state-write-ratchet.test.ts — T-908 (T-848 S5): a ratchet over raw file
 * writes. Project-local state (`.prdt/**`) is written only through the
 * link-refusing primitives — Python `state_write` / `state_open_dir` /
 * `state_append` (scripts/prdt), the hooks' `prdt_safe_fs.py`, Node
 * `stateWriteFileSync` (src/fs/state-write.ts). Every OTHER raw write call
 * (Python `.write_text` / `.write_bytes` / `open(..., 'w'|'a'|'x')` /
 * `atomic_write_text`; Node `writeFileSync` / `appendFile` / `renameSync` / … /
 * `atomicWriteFileSync`) is counted per scope below. A new raw write — or one
 * more in a scope already listed — fails this test: route it through a
 * primitive, or, when its target is provably outside `.prdt/` (home, docs
 * text, a user-chosen path), add it to ALLOW with the reason. An entry whose
 * count no longer matches also fails: lower or delete it, so the list can
 * only shrink.
 */
import fs from 'fs'
import path from 'path'
import { describe, test, expect } from 'vitest'

const PKGS = path.resolve(__dirname, '..', '..', '..')
const rel = (p: string) => path.relative(PKGS, p).split(path.sep).join('/')

// open(...) with a write mode anywhere in its args (nested parens one deep: open(str(p), "w")),
// Path.open("w"), os.open with a write/create flag, os.write
const PY_RAW = new RegExp([
  String.raw`\.write_text\(`, String.raw`\.write_bytes\(`, String.raw`\batomic_write_text\(`, String.raw`shutil\.(?:copyfile|copy2?|move)\(`,
  String.raw`\bopen\((?:[^()]|\([^()]*\))*,\s*(?:mode\s*=\s*)?['"][wax]b?\+?['"]`,
  String.raw`\.open\(\s*(?:mode\s*=\s*)?['"][wax]b?\+?['"]`,
  String.raw`\bos\.open\([^\n]*\bO_(?:WRONLY|RDWR|CREAT|APPEND|TRUNC)\b`, String.raw`\bos\.write\(`,
].join('|'))
const TS_RAW = new RegExp([
  String.raw`\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|renameSync|atomicWriteFileSync|atomicWriteFile)\(`,
  String.raw`\b(?:fs|fsp|promises)\.(?:rename|copyFile)\(`,
  String.raw`\bwriteSync\(`, String.raw`\bopenSync\([^\n]*(?:['"][wa]x?\+?['"]|O_WRONLY|O_RDWR|O_CREAT|O_APPEND)`,
].join('|'))
/** A `>` / `>>` redirect to a file or variable path in shell (not `>&`, `>=`, `->`, `2>&1`, /dev/null). */
const SH_REDIR = /(?<![<>=\-|&\\])(?<![0-9]>)>>?(?![>&=])\s*["']?(?!\/dev\/null)[$./~A-Za-z_{]/

/** Python functions that ARE the primitives (their own raw calls are the point). */
const PY_PRIMITIVES = new Set(['atomic_write_text', 'state_write', 'state_append', 'state_open_dir'])
/** Files that ARE a primitive. */
const PRIMITIVE_FILES = new Set(['core/scripts/prdt_safe_fs.py', 'core/src/fs/state-write.ts', 'core/src/fs/atomic-write.ts'])

/** T-1280: a `>` inside a quoted string literal (python or shell text) is prose, not a redirect. Each literal becomes the placeholder `Q`, so `> "$F"` still reads as a redirect. */
const stripQuoted = (line: string) => line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'Q')

const isComment = (line: string) => /^\s*(#|\/\/|\*|\/\*)/.test(line)

/** Count raw writes per scope: Python → `<file>::<def>`; shell/TS → `<file>`. */
export function scanPython(file: string, text: string): Record<string, number> {
  const out: Record<string, number> = {}
  let scope = '(module)'
  for (const line of text.split('\n')) {
    const d = /^(?:async )?def (\w+)/.exec(line)
    if (d) scope = d[1]
    if (isComment(line) || !PY_RAW.test(line) || /^\s*def /.test(line)) continue
    if (PY_PRIMITIVES.has(scope)) continue
    const k = `${file}::${scope}`
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}
export function scanFlat(file: string, text: string, re: RegExp): Record<string, number> {
  let n = 0
  for (const line of text.split('\n')) if (!isComment(line) && re.test(line) && !/^\s*(export )?(async )?function /.test(line)) n++
  return n ? { [file]: n } : {}
}

/** T-1283: a `#` comment tail (a `#` at line start or after whitespace, outside any quoted literal) is prose. Applied to the already quote-stripped line, so `echo "a #b" > f` keeps its redirect and `cmd > f # note` still counts the `cmd > f` before the `#`. */
const stripCommentTail = (line: string) => line.replace(/(^|\s)#.*$/, '$1')

/** Shell / embedded-Python hooks: a raw Python write, or a redirect outside any quoted literal, comment or python docstring (T-1283). */
export function scanShell(file: string, text: string): Record<string, number> {
  let n = 0
  let inDoc = false
  for (const raw of text.split('\n')) {
    // python docstring: lines between an opening and a closing triple quote are prose; a one-line docstring is blanked
    const marks = raw.match(/"""|'''/g)?.length ?? 0
    if (inDoc) { if (marks % 2 === 1) inDoc = false; continue }
    let line = raw
    if (marks % 2 === 1) { inDoc = true; line = raw.replace(/("""|''').*$/, 'Q') }
    else if (marks > 0) line = raw.replace(/("""|''').*?\1/g, 'Q')
    if (isComment(line) || /^\s*(export )?(async )?function /.test(line)) continue
    if (PY_RAW.test(line) || SH_REDIR.test(stripCommentTail(stripQuoted(line)))) n++
  }
  return n ? { [file]: n } : {}
}

function walk(dir: string, keep: (f: string) => boolean, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || e.name === '__pycache__') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, keep, out)
    else if (keep(p)) out.push(p)
  }
  return out
}

function scanRepo(): Record<string, number> {
  const all: Record<string, number> = {}
  const add = (r: Record<string, number>) => { for (const [k, v] of Object.entries(r)) all[k] = (all[k] ?? 0) + v }
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  const prdt = path.join(PKGS, 'core', 'scripts', 'prdt')
  // T-1170: the CLI body lives in prdt_cli.py; its sites stay keyed under the `prdt` name (the launcher has none)
  add(scanPython(rel(prdt), read(path.join(PKGS, 'core', 'scripts', 'prdt_cli.py'))))
  // T-1585: the body's per-command parts (prdt_cmd/*.py) run in the body's namespace — keyed under `prdt` too
  const parts = path.join(PKGS, 'core', 'scripts', 'prdt_cmd')
  for (const f of fs.readdirSync(parts).filter((n) => n.endsWith('.py')).sort()) add(scanPython(rel(prdt), read(path.join(parts, f))))
  const scripts = path.join(PKGS, 'core', 'scripts')
  // hooks and the status line carry embedded Python — counted per file
  const shell = [...walk(path.join(scripts, 'hooks'), (f) => f.endsWith('.sh')), path.join(scripts, 'statusline-prdt.sh')]
  for (const f of shell) add(scanShell(rel(f), read(f)))
  const isSrc = (f: string) => /\.(ts|tsx|mjs)$/.test(f) && !/\.(test|spec)\.|test-fixtures|\/tests?\//.test(f)
  for (const root of [path.join(PKGS, 'core', 'src'), path.join(PKGS, 'gui', 'electron'), path.join(PKGS, 'gui', 'src'), path.join(PKGS, 'gui', 'shared'), path.join(PKGS, 'viewer')]) {
    if (!fs.existsSync(root)) continue
    for (const f of walk(root, isSrc)) {
      const r = rel(f)
      if (PRIMITIVE_FILES.has(r)) continue
      add(scanFlat(r, read(f), TS_RAW))
    }
  }
  return all
}

/** Today's remaining raw sites (T-908). Shrink only. */
const ALLOW: Record<string, number> = {
  // T-1736: appends package-default lines to $PRDT_HOME/overrides/<persona>.md (machine home, not .prdt/) — append-only so user bytes are never rewritten; all or none (cut back on a failed write)
  'core/scripts/prdt::_append_whole': 1,
  // docs / release text the CLI scaffolds or derives (not under .prdt/)
  'core/scripts/prdt::scaffold_releases': 1,
  'core/scripts/prdt::hook_conf_sign': 1, // T-1439 (T-1774 A): os.write of the private key into an os.pipe() fd read by openssl — a pipe, never a file
  'core/scripts/prdt::hook_conf_verify': 1, // T-1439 (T-1774 A): os.write of the public key / signature into os.pipe() fds read by openssl — pipes, never a file
  'core/scripts/prdt::write_menu': 1, // T-1650: menus _index.md swapped via atomic_write_text (temp + os.replace); target is the discipline menu under the install/repo tree, never project .prdt/
  'core/scripts/prdt::wiki_promote': 1,
  'core/scripts/prdt::cmd_tickets_new': 1,
  'core/scripts/prdt::cmd_tickets_fmt': 1,
  'core/scripts/prdt::schedule_report': 1,
  'core/scripts/prdt::write_artifact_manifest': 1,
  // T-1517 prdt cases: scratch/work dirs of a replay (mkdtemp'd scratch home, arm copy, work dir) and the case ledger / per-arm output dirs under the cases runs dir; never project .prdt/ (the scratch home's own .prdt is a copy, and cases_build_arm refuses the real home)
  'core/scripts/prdt::_cases_build_source': 1, // copies the arm source into a scratch build dir
  'core/scripts/prdt::cases_build_arm': 1, // settings.json inside the scratch home
  'core/scripts/prdt::cases_copy_tree': 1, // arm copy into the scratch home, follow_symlinks=False
  'core/scripts/prdt::cases_scratch_home': 3, // scratch home settings.json + agent stubs + the arm's doctrine.md over the as-is user settings (qa12 F2)
  'core/scripts/prdt::cases_vm_turn_script': 2, // turn script / ask helper in the replay work dir
  'core/scripts/prdt::cases_grading_input': 1, // grading-input.md in the run's arm output dir
  'core/scripts/prdt::cases_replay': 6, // per-turn script, jsonl, err, reply, usage in the work/output dirs + the VM sample's claude shim (work dir, no secret; T-1679)
  'core/scripts/prdt::cases_script_replay': 4, // T-1804: run.log in the replay work dir + usage.json and the samples moved into the run's arm output dir (scratch/work + cases runs dir, never .prdt/)
  'core/scripts/prdt::cases_record': 1, // grade.json in the run's arm output dir
  'core/scripts/prdt::_cases_write_last': 1, // the cases ledger doc (docs text), not .prdt state
  'core/scripts/prdt::cases_pin': 1, // T-1790: re-pins the `grading` cell in the cases ledger doc (docs text, not .prdt state); the `last` writer above is locked to cases_record, so a pin is its own site
  // home-directory state (~/.prdt, ~/.claude.json) and the git pre-push hook — outside any project's .prdt/
  'core/scripts/prdt::set_trust_accepted': 2,
  'core/scripts/prdt::ensure_prepush_hook': 1,
  'core/scripts/prdt::_inbox_write': 1,
  'core/scripts/prdt::_inbox_lock': 1,
  'core/scripts/prdt::_feedback_lock': 1,
  'core/scripts/prdt::cmd_feedback': 1,
  'core/scripts/prdt::register_write': 1,
  'core/scripts/prdt::_write_token': 1,
  'core/scripts/prdt::_dispatch_cap_put': 1,
  'core/scripts/prdt::viewer_install_deps': 1,
  'core/scripts/prdt::_write_update_state': 1,
  'core/scripts/prdt::_resource_write_failed_stop': 1,
  'core/scripts/prdt::_resource_clear_failed_stop': 1,
  'core/scripts/prdt::cmd_resource': 2,
  'core/scripts/prdt::_lume_resident_resources': 1,
  'core/scripts/prdt::write_canary_latch': 1,
  'core/scripts/prdt::_machine_env_store': 1, // T-1109: ~/.prdt/env/.env (machine scope, 0600) — outside any project's .prdt/
  'core/scripts/prdt::_env_dev_write': 2, // T-1349: `KEY=@machine` (a reference, no value) into the code folder's .env.dev through the pinned folder fd (temp O_EXCL|O_NOFOLLOW + rename) — outside .prdt/
  'core/scripts/prdt::_env_write_all': 1, // T-1119: os.write of masked child output to our stdout/stderr fd — no file
  'core/scripts/prdt::_env_run_masked': 1, // T-1119: os.write of relayed terminal input to the child's pty master — no file
  // a log file opened as the child's stdout fd (Popen), not a text write
  'core/scripts/prdt::cmd_test_cloud': 1,
  // lock files / exclusive creates with dir_fd + O_NOFOLLOW by design (index.db create, track and resource locks) and /dev/null opens
  'core/scripts/prdt::_index_db_prepare': 1,
  'core/scripts/prdt::_track_lock': 2,
  'core/scripts/prdt::_resource_lock': 1,
  // T-1286: the test-read tracer, created O_EXCL ('x') in a fresh mkdtemp dir of its own — outside any project / state dir
  'core/scripts/prdt::_track_trace_env': 1,
  'core/scripts/prdt::main': 1,
  'core/scripts/prdt::wn_notice': 2, // T-1769: the wiki title notice session record — one os.open(O_CREAT|O_APPEND|O_NOFOLLOW) + os.write of the shown addresses under $PRDT_HOME/run/wiki-notice/<session> (tooling-owned home run/, never .prdt/); the fragment prdt_cmd/wiki.py carries (scripts/hooks/shared/wiki_notice.py)
  'core/scripts/prdt::moment_mark': 2, // T-1556: O_CREAT|O_EXCL|O_NOFOLLOW from a dir_fd under $PRDT_HOME/run/moments/<sid>/ (tooling-owned home run/, never .prdt/) — the atomic first-arrival claim
  // hook / status-line shell: `>` `>>` redirects (temp files, stderr captures, per-session stamps) — not audited for .prdt targets; hooks write project state through prdt_safe_fs.py
  'core/scripts/hooks/prdt-audience-inject.sh': 2,
  'core/scripts/hooks/prdt-auto-open.sh': 1,
  'core/scripts/hooks/prdt-call-governor.sh': 6,
  'core/scripts/hooks/prdt-dispatch-gate.sh': 7, // T-1822: +1 = the spliced hook_settings.sh reader (the signature check's process-substitution pipe, never a file); T-1248: +1 = the waiting record `: > $PRDT_HOME/run/dispatch-gate/waiting/<slug>` (tooling-owned run/, mtime is the datum); T-1280: -6 = quoted-text `>` (prose, jq strings) no longer counted; T-1283: -1 = a `<…>` in a `#` comment tail
  'core/scripts/hooks/prdt-identity-guard.sh': 2,
  'core/scripts/hooks/prdt-inbox-inject.sh': 2, // T-1300: +1 = the per-session seen record under $PRDT_HOME/run/inbox-seen/ (home, never .prdt/), tmp + os.replace
  'core/scripts/hooks/prdt-lane-check.sh': 3, // T-1439: +1 = os.write into an os.pipe() fd for the hooks.conf signature check (a pipe, never a file); T-1389: the once-per-turn report record under $PRDT_HOME/run/lane-check/turns/<sid>.json; T-1427: the schedule cache $PRDT_HOME/run/lane-check/schedule/<key>.json (home, never .prdt/), both tmp + os.replace
  'core/scripts/hooks/prdt-message-display-autolink.sh': 2, // T-1143: embedded Python — the per-message fence stamp under $PRDT_HOME/run/message-display/ (home, never .prdt/): one `open(..., "w")` + the `os.unlink`-guarded save
  'core/scripts/hooks/prdt-overrides-inject.sh': 4, // T-1559: +3 = the mark program's two `open(..., "w")` + one redirect — all into a `mktemp -d` scratch dir (never .prdt/), removed on exit
  'core/scripts/hooks/prdt-prior-tickets.sh': 2, // T-1771: the per-call Bash marker under $PRDT_HOME/run/prior-tickets/bash/ (home run/, never .prdt/): its create `: >` under `set -C` (O_EXCL, refuses a planted link) and mark_done's one-byte `>>` append — builtins, because every PO Bash call pays this hook; a python primitive would add a python start per call
  'core/scripts/hooks/prdt-project-overrides-inject.sh': 3, // T-1559: same three, into a `mktemp -d` scratch dir (never .prdt/), removed on exit
  'core/scripts/hooks/prdt-wiki-notice.sh': 3, // T-1769: the spliced wiki_notice.py session record — os.open(O_CREAT|O_APPEND|O_NOFOLLOW) + os.write of the shown addresses under $PRDT_HOME/run/wiki-notice/<session> (tooling-owned home run/, never .prdt/), and the 14-day prune's os.unlink there
  'core/scripts/hooks/prdt-playbook-notice.sh': 1, // T-1797: the once-per-session marker, one `os.open(O_CREAT|O_EXCL)` of an empty file under $PRDT_HOME/run/playbook-notice/ (tooling-owned home run/, never .prdt/); O_EXCL refuses a planted link and is the atomic first-arrival claim (same shape as moment_mark); a primitive would add nothing the exclusive create lacks
  'core/scripts/hooks/prdt-moment-overrides-gate.sh': 1, // T-1801: the once-per-moment-per-session marker, one `os.open(O_CREAT|O_EXCL|O_NOFOLLOW)` of an empty file under $PRDT_HOME/run/moment-overrides/ (tooling-owned home run/, never .prdt/) — same shape as prdt-playbook-notice.sh's
  'core/scripts/hooks/prdt-pending-choice-gate.sh': 1, // T-1836: the once-per-session-per-write marker, one `os.open(O_CREAT|O_EXCL|O_NOFOLLOW)` of an empty file under $PRDT_HOME/run/pending-choice/ (tooling-owned home run/, never .prdt/) — same shape as prdt-moment-overrides-gate.sh's
  'core/scripts/hooks/prdt-post-dispatch.sh': 6, // T-1283: -2 = `<…>` in python docstring prose
  'core/scripts/hooks/prdt-question-check.sh': 3, // T-1439: +1 = os.write into an os.pipe() fd for the hooks.conf signature check (a pipe, never a file); T-1389: +1 = the once-per-turn report record under $PRDT_HOME/run/question-check/turns/<sid>.json (home, never .prdt/), tmp + os.replace; T-1379: the judge log's one `open(..., "w")` under $PRDT_HOME/run/ (home, never .prdt/); the 4 other hits were Python `>` comparisons, rewritten as `<`
  'core/scripts/hooks/prdt-return-check.sh': 6, // T-1283: -2 = `<…>` in docstring prose;  T-1173: +1 = append_inbox's leaf-O_NOFOLLOW os.open fallback (docs/_shared/wiki/inbox.md, never .prdt/), taken only when prdt_safe_fs.py is not installed — same shape as the existing fallback above it
  'core/scripts/hooks/prdt-secret-guard.sh': 3, // T-1109: +1 = embedded Perl `length($n) > length($b)` in is_store_path — a comparison the SH_REDIR scan reads as a redirect, no write
  'core/scripts/hooks/prdt-session-start.sh': 4,
  'core/scripts/hooks/prdt-user-prompt.sh': 10, // T-1769: +2 = the spliced wiki_notice.py session record (wn_notice: one os.open(O_APPEND|O_NOFOLLOW) + os.write of the shown addresses under $PRDT_HOME/run/wiki-notice/, tooling-owned home run/, never .prdt/); T-1822: +1 = os.write into an os.pipe() fd for the hooks.conf signature check (the spliced hook_settings.py; a pipe, never a file); T-1726: +1 = hot_lines_count's write of $PRDT_HOME/run/hot-lines/<sid> (home, never .prdt/); T-1307: +1 = note_chat_lang's write of $PRDT_HOME/run/session-lang/<sid> (home, never .prdt/); T-1283: -1 = `<…>` in docstring prose;  T-1081: +1 = cap_jsonl's trim of $PRDT_HOME/run/form-outline-counts.jsonl (home, never .prdt/)
  'core/scripts/hooks/prdt-worktree-guard.sh': 4, // T-1634: +3 = the close watch's lock file and snapshot (tmp + os.replace) under $PRDT_HOME/run/close-watch/ (home, never .prdt/), and its revert of a ticket's `status:` line (docs/**/tickets/**, never .prdt/; a symlinked ticket is skipped)
  'core/scripts/statusline-prdt.sh': 2, // T-1283: -2 = `<…>` in python docstring prose (the T-1252 comment never counted once tails are skipped)
  'core/src/git-workflow/meta-backup.ts': 2,
  // TypeScript — core src / GUI electron / the generator's direct dev mode; targets not yet audited for .prdt/ (T-848 follow-up)
  'core/src/git-workflow/autosave.ts': 1,
  'core/src/git-workflow/meta-git.ts': 1,
  'core/src/git-workflow/meta-migrate.ts': 6,
  'core/src/git-workflow/rules.ts': 2,
  'core/src/git-workflow/worktree.ts': 2,
  'core/src/github.ts': 1,
  'core/src/settings/plan-tier.ts': 1,
  'core/src/settings/register.ts': 1,
  'core/src/settings/ui-settings.ts': 1,
  'core/src/settings/user-lang.ts': 1, // T-1281: atomic write of ~/.prdt/user-lang (machine-level, like plan-tier) — never a project's .prdt/ state
  // viewer: doctrine copy into a fresh mkdtemp dir used as the throwaway PRDT_HOME for `--plan` (T-1050) — outside any project / state dir
  'viewer/lib/discipline-load.mjs': 1,
  // viewer: appends a project realpath to $PRDT_HOME/run/open-roots (T-1191) — O_NOFOLLOW append under the user-home tooling dir, never a project's .prdt/
  'viewer/lib/open-roots.mjs': 2,
  'gui/electron/chat-store.ts': 2,
  'gui/electron/claude-installer.ts': 1,
  'gui/electron/ipc/attachments.ts': 1,
  'gui/electron/ipc/doctrine.ts': 1,
  'gui/electron/ipc/html.ts': 1,
  'gui/electron/ipc/mcp.ts': 2,
  'gui/electron/ipc/onboarding.ts': 2,
  'gui/electron/ipc/project.ts': 1,
  'gui/electron/ipc/projectEnv.ts': 1,
  'gui/electron/ipc/settings.ts': 1,
  'gui/electron/mechanical-write.ts': 1,
  'gui/electron/po-session-config.ts': 1,
  'gui/electron/prdt-bootstrap.ts': 12, // +1 T-1191: prdt_open_url.py / prdt-url-scheme.sh copied into $PRDT_HOME/bin (home, not a project); +1 T-1585: prdt_cmd/*.py parts into $PRDT_HOME/bin/prdt_cmd
  'gui/electron/toolchain.ts': 4,
  'viewer/cli.mjs': 3,
}

describe('state-write ratchet (T-908)', () => {
  test('the scanner flags raw writes and ignores the primitives', () => {
    expect(scanPython('f', 'def a():\n    p.write_text("x")\n    open(q, "w")\n    atomic_write_text(p, t)\n')).toEqual({ 'f::a': 3 })
    expect(scanPython('f', 'def a():\n    p.open("w")\n    open(str(p), "a")\n    open(p, mode="w")\n    os.open(p, os.O_WRONLY)\n    os.write(fd, b)\n    os.open(p, os.O_RDONLY)\n    open(p)\n')).toEqual({ 'f::a': 5 })
    expect(scanShell('s.sh', 'echo x > "$F"\necho y >> out.txt\nx 2>&1\nx >/dev/null\nx >&2\njq \'. >= 4\'\nx | jq -r .a\n')).toEqual({ 's.sh': 2 })
    // T-1280: `>` inside quoted text is not a write; a real redirect on the same line still is
    expect(scanShell('q.sh', '+ "Playbook `<persona>/playbooks/<name>.md` · Read it\\n" % x\necho \'a > b\'\necho "a > b" > "$F"\nprintf "%s" "x" >>log.txt\n')).toEqual({ 'q.sh': 2 })
    // T-1283: comment lines/tails and python docstrings are prose; a real redirect before a `#` tail still counts
    expect(scanShell('c.sh', '# T-1: `<label> x` > y\nfoo # note <label> > z\nfoo > f # note\necho "a #b" > "$F"\nn=${#a} > out\n')).toEqual({ 'c.sh': 3 })
    expect(scanShell('d.sh', 'def f():\n    """Reads `docs/<product>/DEPLOY.md` only\n    and `<a> b`\n    """\n    x = 1\n    """one `<a> b` line"""\n    p.write_text(t)\n')).toEqual({ 'd.sh': 1 })
    expect(scanFlat('g.ts', 'const fd = fs.openSync(p, "w")\nfs.writeSync(fd, d)\nfs.openSync(p, "r")\n', TS_RAW)).toEqual({ 'g.ts': 2 })
    expect(scanPython('f', 'def state_write(r):\n    p.write_text("x")\n')).toEqual({})
    expect(scanPython('f', 'def a():\n    # p.write_text("x")\n    state_write(root, p, t)\n    open(q)\n')).toEqual({})
    expect(scanFlat('g.ts', 'fs.writeFileSync(p, d)\nstateWriteFileSync(root, p, d)\n', TS_RAW)).toEqual({ 'g.ts': 1 })
    expect(scanFlat('g.ts', '// fs.writeFileSync(p, d)\nfs.rename(a, b)\n', TS_RAW)).toEqual({ 'g.ts': 1 })
  })

  test('no raw write outside the allowlist, and no allowlist entry looser than the code', () => {
    const found = scanRepo()
    if (process.env.RATCHET_PRINT) console.log(JSON.stringify(found, null, 2))
    const grew = Object.entries(found).filter(([k, n]) => n > (ALLOW[k] ?? 0)).map(([k, n]) => `${k}: ${n} raw write(s), allowed ${ALLOW[k] ?? 0}`)
    const loose = Object.entries(ALLOW).filter(([k, n]) => (found[k] ?? 0) < n).map(([k, n]) => `${k}: allowed ${n}, found ${found[k] ?? 0} — lower the entry`)
    expect({ grew, loose }).toEqual({ grew: [], loose: [] })
  })
})
