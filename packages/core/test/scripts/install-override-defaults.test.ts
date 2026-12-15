/**
 * T-1736: package-default override lines.
 *
 * WHY (T-1462 replay, 2026-12-03): the PO's one-hand-off-per-turn rule held only while it sat in the
 * machine-override layer (violations 1-4/21) and regressed in every canonical placement (16/21, 8/21,
 * 7/21). So the package ships it AS an override line: `override-defaults/<persona>.md`, put into
 * `$PRDT_HOME/overrides/<persona>.md` by install.sh and the GUI bootstrap through one seam,
 * `prdt _override-defaults <dir>`. What install handled is recorded in `$PRDT_HOME/override-defaults.json`
 * (outside overrides/), so a line the user removed is never re-added.
 *
 * Two lanes: the merge function called directly (one python3 start per case, scratch PRDT_HOME), and
 * ONE real install.sh sandbox whose subject is the install run itself (fresh → re-install → user edit →
 * re-install, in sequence on the same home).
 */
import fs from 'fs'
import path from 'path'
import { spawnSync, execFileSync } from 'child_process'
import { createRequire } from 'module'
import { test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'
import { makeSandbox, runInstall, hasJq, CORE_ROOT, INSTALL_SH } from '../helpers/install-fixture'

// five real install.sh runs in sequence: five load-scaled test budgets (T-790/T-649 shared module)
const INSTALL_RUNS_TIMEOUT_MS = 5 * (createRequire(__filename)('../../../../scripts/vitest-timeouts.cjs') as { testTimeoutMs: () => number }).testTimeoutMs()

const PRDT_CLI = path.join(CORE_ROOT, 'scripts', 'prdt')
const DEFAULTS = path.join(CORE_ROOT, 'override-defaults')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-overrides-inject.sh')

/** The 232 B wording T-1736 shipped first — over the 200 B doctor check (T-719), superseded by PO_LINE. */
const OLD_PO_LINE = '- Handing the user something to observe, review or do by hand → one ask per turn: its entry point (link or screen) · what to look at there · what to report back; a page holding many items → name the one item this ask is about.'
/** T-719: the shipped line, redrafted to 199 B under the 200 B override-line check. */
const PO_LINE = '- Asking the user to observe, review or act by hand → one ask per turn: entry point (link or screen) · what to look at · what to report back; a many-item page → name the one item it asks about.'
const OLD_PO_MD = `# PO overrides — this machine.\n${OLD_PO_LINE}\n`
const TODAY_PO_MD = `# PO overrides — this machine.\n${PO_LINE}\n`

const LOADER = `
import importlib.util, importlib.machinery, sys, json
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
print(json.dumps(eval(sys.argv[2], dict(vars(m)))))
`

function call(prdtHome: string, expr: string): any {
  const r = spawnSync('python3', ['-c', LOADER, PRDT_CLI, expr], {
    encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: prdtHome, PRDT_LANG: 'en', PRDT_BRIDGE_CHECK: '0' },
    timeout: subprocessTimeout('cli'),
  })
  if (r.status !== 0) throw new Error(`prdt call failed (${expr}): ${r.stderr || r.stdout}`)
  return JSON.parse(r.stdout)
}

const apply = (home: string, src = DEFAULTS): string[] => call(home, `apply_override_defaults(${JSON.stringify(src)})`)
const poFile = (home: string) => path.join(home, 'overrides', 'po.md')
const record = (home: string) => JSON.parse(fs.readFileSync(path.join(home, 'override-defaults.json'), 'utf8'))

function scratchHome(seedPo?: string): string {
  const home = tmpDir('t1736-home-')
  fs.mkdirSync(path.join(home, 'overrides'), { recursive: true })
  if (seedPo !== undefined) fs.writeFileSync(poFile(home), seedPo)
  return home
}

/** The machine-override block prdt-overrides-inject.sh renders for a PO session, the home prefix folded. */
function renderPoBlock(prdtHome: string): string {
  const out = execFileSync('bash', [HOOK], {
    input: '{"hook_event_name":"SessionStart","agent_type":"prdt-po"}',
    env: { ...process.env, PRDT_HOME: prdtHome, HOME: prdtHome },
    encoding: 'utf8',
    timeout: subprocessTimeout('cli'),
  })
  return JSON.parse(out).hookSpecificOutput.additionalContext.split(prdtHome).join('<PRDT_HOME>')
}

test('the package ships the PO one-hand-off-per-turn line first, as this machine holds it', () => {
  expect(fs.readFileSync(path.join(DEFAULTS, 'po.md'), 'utf8')).toBe(TODAY_PO_MD)
  const [, lines] = call(scratchHome(), `parse_override_defaults(Path(${JSON.stringify(path.join(DEFAULTS, 'po.md'))}))`)
  expect(lines[0]).toBe(PO_LINE)
})

test('fresh: absent file → created with header + default line (today\'s bytes); record says added', () => {
  const home = scratchHome()
  expect(apply(home)).toEqual(['override: added 1 package-default line(s) to po.md'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
  expect(record(home)).toEqual({ lines: { po: [{ line: PO_LINE, added: true }] } })
  // no other persona file is created — only personas the package ships defaults for
  expect(fs.readdirSync(path.join(home, 'overrides'))).toEqual(['po.md'])
})

test('re-apply is idempotent: nothing printed, file and record byte-identical', () => {
  const home = scratchHome()
  apply(home)
  const before = [fs.readFileSync(poFile(home), 'utf8'), fs.readFileSync(path.join(home, 'override-defaults.json'), 'utf8')]
  expect(apply(home)).toEqual([])
  expect([fs.readFileSync(poFile(home), 'utf8'), fs.readFileSync(path.join(home, 'override-defaults.json'), 'utf8')]).toEqual(before)
})

test('user-edited file kept: user bytes stay as written (no trailing newline too), default appended after them', () => {
  const user = '# my PO notes\n- Always answer in Korean when the user writes Korean.\n\n- Another rule of mine, kept in place'
  const home = scratchHome(user)
  apply(home)
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(`${user}\n${PO_LINE}\n`)
})

test('a file that already holds the rule (this machine) → not duplicated; recorded as the user\'s line', () => {
  const home = scratchHome(TODAY_PO_MD)
  expect(apply(home)).toEqual(['override: po.md already holds 1 package-default line(s); left as written, recorded only'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
  expect(record(home).lines.po).toEqual([{ line: PO_LINE, added: false }])
})

test('user-removed default is not re-added on the next install', () => {
  const home = scratchHome()
  apply(home)
  fs.writeFileSync(poFile(home), '# PO overrides — this machine.\n- My own line instead.\n')
  expect(apply(home)).toEqual([])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe('# PO overrides — this machine.\n- My own line instead.\n')
  // and with the file deleted outright, still not re-created
  fs.rmSync(poFile(home))
  expect(apply(home)).toEqual([])
  expect(fs.existsSync(poFile(home))).toBe(false)
})

// T-719 (QA d-v118-t719): an install that put the 232 B wording in must, on upgrade, end with the
// 199 B wording only — never both. A line is replaced only when the record says the package added
// it AND the file still holds those exact bytes; anything the user touched stays as written.
const OLD_RECORD = (added: boolean) => JSON.stringify({ lines: { po: [{ line: OLD_PO_LINE, added }] } }, null, 2) + '\n'
function upgradeHome(po: string, added: boolean): string {
  const home = scratchHome(po)
  fs.writeFileSync(path.join(home, 'override-defaults.json'), OLD_RECORD(added))
  return home
}
const capLines = (home: string): string[] =>
  (call(home, `override_warnings(Path(${JSON.stringify(home)}))`) as string[]).filter((w) => w.includes(' B (budget '))

test('upgrade: a package-added old wording, still byte-identical → replaced in place by the new one; no doctor byte line', () => {
  const user = '- A rule of my own, after the default.\n'
  const home = upgradeHome(OLD_PO_MD + user, true)
  expect(capLines(home)).toHaveLength(1)   // the 232 B line, before
  expect(apply(home)).toEqual(['override: replaced 1 superseded package-default line(s) in po.md with the new wording'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD + user)
  expect(record(home)).toEqual({ lines: { po: [{ line: PO_LINE, added: true }] } })
  expect(capLines(home)).toEqual([])
  expect(call(home, 'override_origin_lines()')).toEqual([
    'override: machine po.md: lines from the package default L2 · lines the user wrote L3',
  ])
  // idempotent from here on
  const before = [fs.readFileSync(poFile(home), 'utf8'), fs.readFileSync(path.join(home, 'override-defaults.json'), 'utf8')]
  expect(apply(home)).toEqual([])
  expect([fs.readFileSync(poFile(home), 'utf8'), fs.readFileSync(path.join(home, 'override-defaults.json'), 'utf8')]).toEqual(before)
})

test('upgrade from a home that already holds both wordings, both package-added → the old one dropped, the new one kept once', () => {
  const home = scratchHome(`${OLD_PO_MD}${PO_LINE}\n`)
  fs.writeFileSync(path.join(home, 'override-defaults.json'),
    JSON.stringify({ lines: { po: [{ line: OLD_PO_LINE, added: true }, { line: PO_LINE, added: true }] } }))
  expect(apply(home)).toEqual(['override: replaced 1 superseded package-default line(s) in po.md with the new wording'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
  expect(record(home)).toEqual({ lines: { po: [{ line: PO_LINE, added: true }] } })
  expect(capLines(home)).toEqual([])
})

test('upgrade keeps the file mode of po.md', () => {
  const home = upgradeHome(OLD_PO_MD, true)
  fs.chmodSync(poFile(home), 0o600)
  apply(home)
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
  expect(fs.statSync(poFile(home)).mode & 0o777).toBe(0o600)
})

test('upgrade keeps the file\'s line endings: a CRLF po.md stays CRLF, the swapped line included', () => {
  const crlf = (t: string) => t.replace(/\n/g, '\r\n')
  const user = '- A rule of my own, after the default.\n- And one more.'   // last line without a break
  const home = upgradeHome(crlf(OLD_PO_MD + user), true)
  expect(apply(home)).toEqual(['override: replaced 1 superseded package-default line(s) in po.md with the new wording'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(crlf(TODAY_PO_MD + user))
  expect(record(home)).toEqual({ lines: { po: [{ line: PO_LINE, added: true }] } })
  expect(apply(home)).toEqual([])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(crlf(TODAY_PO_MD + user))
})

test('upgrade keeps mixed line endings and a lone CR inside a user line byte-for-byte', () => {
  const tail = '- mine\r\n- also mine\rwith a CR\n- last\r\n'
  const home = upgradeHome(`# PO overrides — this machine.\n${OLD_PO_LINE}\r\n${tail}`, true)
  apply(home)
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(`# PO overrides — this machine.\n${PO_LINE}\r\n${tail}`)
})

test('upgrade: the user edited the package-added old line by hand → kept as written, the new wording not added', () => {
  const edited = OLD_PO_LINE.replace('one ask per turn', 'one ask per turn (always)')
  const po = `# PO overrides — this machine.\n${edited}\n`
  const home = upgradeHome(po, true)
  expect(apply(home)).toEqual([])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(po)
  expect(record(home)).toEqual({ lines: { po: [{ line: OLD_PO_LINE, added: true }] } })
})

test('upgrade: the old wording recorded as the user\'s own (added: false) → kept as written, the new wording not added', () => {
  const home = upgradeHome(OLD_PO_MD, false)
  expect(apply(home)).toEqual([])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(OLD_PO_MD)
  expect(record(home)).toEqual({ lines: { po: [{ line: OLD_PO_LINE, added: false }] } })
})

test('upgrade: the user removed the package-added old line → the new wording is not added either', () => {
  const po = '# PO overrides — this machine.\n- My own line instead.\n'
  const home = upgradeHome(po, true)
  expect(apply(home)).toEqual([])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(po)
})

test('a po.md that is not UTF-8 text → skip note, file byte-identical, no record line for it', () => {
  const home = scratchHome()
  const bytes = Buffer.from('# x\n- caf\xe9 rule\n', 'latin1')
  fs.writeFileSync(poFile(home), bytes)
  expect(apply(home)).toEqual(['override: po.md is not UTF-8 text, so no package-default line was added'])
  expect(fs.readFileSync(poFile(home)).equals(bytes)).toBe(true)
  expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
})

// root reads a mode-000 file anyway, so the unreadable rows need a non-root runner
const asRoot = process.getuid?.() === 0

test.skipIf(asRoot)('an unreadable po.md (mode 000, PermissionError) → skip note, exit 0, file untouched, no record line', () => {
  const home = scratchHome()
  fs.writeFileSync(poFile(home), '# x\n- my rule\n')
  fs.chmodSync(poFile(home), 0o000)
  try {
    const note = 'override: po.md could not be read, so no package-default line was added'
    expect(apply(home)).toEqual([note])
    // the CLI seam install.sh §1d calls: exit 0 with the note, so the install goes on
    const r = spawnSync(PRDT_CLI, ['_override-defaults', DEFAULTS], {
      encoding: 'utf8',
      env: { ...process.env, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_BRIDGE_CHECK: '0' },
      timeout: subprocessTimeout('cli'),
    })
    expect(r.status).toBe(0)
    expect(r.stdout.trim()).toBe(note)
    expect(fs.statSync(poFile(home)).mode & 0o777).toBe(0)
    expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
  } finally {
    fs.chmodSync(poFile(home), 0o644)
  }
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe('# x\n- my rule\n')
})

test.skipIf(asRoot)('a po.md that cannot be written (mode 444) → skip note, file byte-identical, no record line', () => {
  const home = scratchHome('# x\n- my rule\n')
  fs.chmodSync(poFile(home), 0o444)
  try {
    expect(apply(home)).toEqual(['override: po.md could not be written, so no package-default line was added'])
    expect(fs.readFileSync(poFile(home), 'utf8')).toBe('# x\n- my rule\n')
    expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
  } finally {
    fs.chmodSync(poFile(home), 0o644)
  }
})

test.skipIf(asRoot)('an overrides/ dir that cannot be searched (mode 000) → skip note, no record line', () => {
  const home = scratchHome('# x\n- my rule\n')
  const dir = path.join(home, 'overrides')
  fs.chmodSync(dir, 0o000)
  try {
    expect(apply(home)).toEqual(['override: po.md could not be read, so no package-default line was added'])
    expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
  } finally {
    fs.chmodSync(dir, 0o755)
  }
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe('# x\n- my rule\n')
})

test.skipIf(asRoot)('the record cannot be written ($PRDT_HOME mode 555) → the line goes in, a note says it was not recorded', () => {
  const home = scratchHome()
  fs.chmodSync(home, 0o555)
  try {
    expect(apply(home)).toEqual([
      'override: added 1 package-default line(s) to po.md',
      'override: override-defaults.json could not be written, so the package-default lines handled this run were not recorded; the next install records them',
    ])
    expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
  } finally {
    fs.chmodSync(home, 0o755)
  }
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
  // the next run (record path writable again) records the line as already present, adds nothing
  expect(apply(home)).toEqual(['override: po.md already holds 1 package-default line(s); left as written, recorded only'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
})

// ── the record exists but cannot be used (QA d-v118-t1736-qa3; user's call A, 2026-12-03) ───────
// The record is the only thing that knows which default the user removed: when it is there but
// unusable, no line goes into any persona file, the record keeps its bytes and mode, one note.
const RECORD_NOTE = 'override: override-defaults.json could not be read, so no package-default line was added. Fix that file, then re-install to add them'
const recordPath = (home: string) => path.join(home, 'override-defaults.json')
const USER_PO = '# PO overrides — this machine.\n- My own line instead.\n'

/** A home where install added the default and the user then removed it. */
function removedDefaultHome(): string {
  const home = scratchHome()
  apply(home)
  fs.writeFileSync(poFile(home), USER_PO)
  return home
}

const BROKEN_RECORDS: Array<[string, string | Buffer]> = [
  ['not UTF-8', Buffer.from('{"lines": {"po": [{"line": "caf\xe9"}]}}', 'latin1')],
  ['not valid JSON', '{"lines": {"po": ['],
  ['a JSON list, not {lines:{...}}', '[]'],
  ['lines is not an object', '{"lines": []}'],
  ['a persona entry is not a list', '{"lines": {"po": "x"}}'],
  ['a row without a line string', '{"lines": {"po": [{"added": true}]}}'],
  ['empty file', ''],
]

for (const [what, bytes] of BROKEN_RECORDS) {
  test(`record ${what} → no line added, record byte-identical, one note`, () => {
    const home = removedDefaultHome()
    fs.writeFileSync(recordPath(home), bytes)
    const before = fs.readFileSync(recordPath(home))
    expect(apply(home)).toEqual([RECORD_NOTE])
    expect(fs.readFileSync(poFile(home), 'utf8')).toBe(USER_PO)
    expect(fs.readFileSync(recordPath(home)).equals(before)).toBe(true)
  })
}

test('record is a directory → no line added, still a directory, one note', () => {
  const home = removedDefaultHome()
  fs.rmSync(recordPath(home))
  fs.mkdirSync(recordPath(home))
  expect(apply(home)).toEqual([RECORD_NOTE])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(USER_PO)
  expect(fs.statSync(recordPath(home)).isDirectory()).toBe(true)
})

test('record nested past the JSON parser (RecursionError) → CLI exit 0 with the note, nothing added', () => {
  const home = removedDefaultHome()
  fs.writeFileSync(recordPath(home), '['.repeat(200000) + ']'.repeat(200000))
  const before = fs.readFileSync(recordPath(home))
  const r = spawnSync(PRDT_CLI, ['_override-defaults', DEFAULTS], {
    encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: home, PRDT_LANG: 'en', PRDT_BRIDGE_CHECK: '0' },
    timeout: subprocessTimeout('cli'),
  })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  expect(r.stdout.trim()).toBe(RECORD_NOTE)
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(USER_PO)
  expect(fs.readFileSync(recordPath(home)).equals(before)).toBe(true)
  // doctor's origin lines read the same record: no crash, nothing to name
  expect(call(home, 'override_origin_lines()')).toEqual([])
})

test.skipIf(asRoot)('record unreadable (mode 000) → no line added, record bytes and mode unchanged, one note (ko too)', () => {
  const home = removedDefaultHome()
  const before = fs.readFileSync(recordPath(home))
  fs.chmodSync(recordPath(home), 0o000)
  try {
    expect(apply(home)).toEqual([RECORD_NOTE])
    const ko = spawnSync(PRDT_CLI, ['_override-defaults', DEFAULTS], {
      encoding: 'utf8',
      env: { ...process.env, PRDT_HOME: home, PRDT_LANG: 'ko', PRDT_BRIDGE_CHECK: '0' },
      timeout: subprocessTimeout('cli'),
    })
    expect(ko.status).toBe(0)
    expect(ko.stdout.trim()).toBe('override: override-defaults.json 을 읽을 수 없어서 패키지 기본 규칙을 하나도 넣지 않았어요. 이 파일을 고친 뒤 다시 설치하면 들어가요')
    expect(fs.statSync(recordPath(home)).mode & 0o777).toBe(0)
    // a fresh persona file is not created either (the file the user deleted stays deleted)
    fs.rmSync(poFile(home))
    expect(apply(home)).toEqual([RECORD_NOTE])
    expect(fs.existsSync(poFile(home))).toBe(false)
  } finally {
    fs.chmodSync(recordPath(home), 0o644)
  }
  expect(fs.readFileSync(recordPath(home)).equals(before)).toBe(true)
})

test.skipIf(asRoot)('record cannot be written and the file already holds the rule → one message, no "recorded only"', () => {
  const home = scratchHome(TODAY_PO_MD)
  fs.chmodSync(home, 0o555)
  try {
    expect(apply(home)).toEqual([
      'override: override-defaults.json could not be written, so the package-default lines handled this run were not recorded; the next install records them',
    ])
  } finally {
    fs.chmodSync(home, 0o755)
  }
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(TODAY_PO_MD)
})

test('a symlinked po.md → skip note, link and its target untouched, no record line', () => {
  const home = scratchHome()
  const target = path.join(tmpDir('t1736-target-'), 'elsewhere.md')
  fs.writeFileSync(target, '# somewhere else\n- not an override\n')
  fs.symlinkSync(target, poFile(home))
  expect(apply(home)).toEqual(['override: po.md is a symbolic link, so no package-default line was added'])
  expect(fs.readFileSync(target, 'utf8')).toBe('# somewhere else\n- not an override\n')
  expect(fs.lstatSync(poFile(home)).isSymbolicLink()).toBe(true)
  expect(fs.existsSync(recordPath(home))).toBe(false)
  // the append primitive itself refuses a leaf link (a link put there after the check): target untouched
  const tryAppend = `(lambda g: (exec("try:\\n    _append_whole(P, '- x\\\\n'); r = 'wrote'\\nexcept OSError as e:\\n    r = 'refused'", g), g['r'])[1])(dict(globals(), P=Path(${JSON.stringify(poFile(home))})))`
  expect(call(home, tryAppend)).toBe('refused')
  expect(fs.readFileSync(target, 'utf8')).toBe('# somewhere else\n- not an override\n')
})

test('a file at the 20-line cap gets no line and no record entry (offered again once there is room)', () => {
  const full = Array.from({ length: 20 }, (_, i) => `- user rule number ${i + 1} of this machine`).join('\n') + '\n'
  const home = scratchHome(full)
  expect(apply(home)).toEqual(['override: po.md is at its 20-line cap, so 1 package-default line(s) were not added. Curate it down, then re-install to add them'])
  expect(fs.readFileSync(poFile(home), 'utf8')).toBe(full)
  expect(fs.existsSync(path.join(home, 'override-defaults.json'))).toBe(false)
})

test('doctor names default vs user lines; the 20-line cap counts both', () => {
  const home = scratchHome()
  apply(home)
  fs.appendFileSync(poFile(home), '- A rule the user wrote after install.\n')
  expect(call(home, 'override_origin_lines()')).toEqual([
    'override: machine po.md: lines from the package default L2 · lines the user wrote L3',
  ])
  // pre-existing identical line → the user's, nothing from the default
  const mine = scratchHome(TODAY_PO_MD)
  apply(mine)
  expect(call(mine, 'override_origin_lines()')).toEqual([
    'override: machine po.md: lines from the package default none · lines the user wrote L2',
  ])
  // cap: header + default + 19 user lines = 21 lines → the cap warning fires (default line counted)
  fs.appendFileSync(poFile(home), Array.from({ length: 18 }, (_, i) => `- more user rule ${i + 1} here`).join('\n') + '\n')
  const capWarn = (call(home, `override_warnings(Path(${JSON.stringify(home)}))`) as string[]).filter((w) => w.includes('po.md is'))
  expect(capWarn).toEqual(['override: machine po.md is 21 lines (cap 20) — curate down'])
})

test.skipIf(!hasJq())('install.sh: fresh → today\'s block byte-identical; re-install idempotent; user edit kept; removed default not re-added; unreadable record adds nothing; non-UTF-8 po.md skipped, run continues', () => {
  const sb = makeSandbox('core-install-t1736-')
  sb.env.PRDT_INSTALL_ALLOW_UNCOMMITTED = '1'
  runInstall(sb)
  expect(fs.readFileSync(poFile(sb.prdtHome), 'utf8')).toBe(TODAY_PO_MD)
  expect(fs.existsSync(path.join(sb.prdtHome, 'override-defaults.json'))).toBe(true)

  // the rendered machine-override block equals the one today's file renders, and its body is pinned
  const today = scratchHome(TODAY_PO_MD)
  fs.cpSync(path.join(sb.prdtHome, 'discipline'), path.join(today, 'discipline'), { recursive: true })
  const block = renderPoBlock(sb.prdtHome)
  expect(block).toBe(renderPoBlock(today))
  expect(block.endsWith([
    '----- BEGIN overrides (<PRDT_HOME>/overrides/po.md) -----',
    '| # PO overrides — this machine.',
    `| ${PO_LINE}`,
    '----- END overrides -----',
  ].join('\n'))).toBe(true)

  const snap = () => [fs.readFileSync(poFile(sb.prdtHome), 'utf8'), fs.readFileSync(path.join(sb.prdtHome, 'override-defaults.json'), 'utf8')]
  const first = snap()
  // T-1774 A (install.sh §1e, same run): no hooks.conf key bytes on disk — the signing key lives in the login
  // keychain (none under this scratch HOME, so §1e skips without calling `security`); T-1773 A's key file is removed
  const keyFile = path.join(sb.prdtHome, 'env', 'hooks-conf.key')
  expect(fs.existsSync(keyFile)).toBe(false)
  fs.mkdirSync(path.dirname(keyFile), { recursive: true })
  fs.writeFileSync(keyFile, '00'.repeat(32) + '\n', { mode: 0o600 })
  runInstall(sb)
  expect(snap()).toEqual(first)
  expect(fs.existsSync(keyFile)).toBe(false)

  const edited = '# PO overrides — this machine.\n- The user replaced the default with this.\n'
  fs.writeFileSync(poFile(sb.prdtHome), edited)
  runInstall(sb)
  expect(fs.readFileSync(poFile(sb.prdtHome), 'utf8')).toBe(edited)

  // the record unreadable after the user removed the default (QA d-v118-t1736-qa3): exit 0, the
  // record note, the removed line not back, the record's bytes and mode kept, the run reaches settings.json
  if (!asRoot) {
    const rec = path.join(sb.prdtHome, 'override-defaults.json')
    const recBytes = fs.readFileSync(rec)
    fs.chmodSync(rec, 0o000)
    fs.rmSync(sb.settingsPath)
    try {
      const o = execFileSync('bash', [INSTALL_SH], { env: { ...sb.env, PRDT_LANG: 'en' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      expect(o).toContain(`1d) ${RECORD_NOTE}`)
      expect(fs.statSync(rec).mode & 0o777).toBe(0)
    } finally {
      fs.chmodSync(rec, 0o644)
    }
    expect(fs.readFileSync(rec).equals(recBytes)).toBe(true)
    expect(fs.readFileSync(poFile(sb.prdtHome), 'utf8')).toBe(edited)
    expect(Object.keys(JSON.parse(fs.readFileSync(sb.settingsPath, 'utf8')).hooks ?? {}).length).toBeGreaterThan(0)
  }

  // a machine po.md that is not UTF-8 text, met before any record (QA d-v118-t1736-qa1): exit 0, the
  // skip note in the 1d) style, file byte-identical, no record line, and the run reaches settings.json
  const bytes = Buffer.from('# x\n- caf\xe9 rule\n', 'latin1')
  fs.writeFileSync(poFile(sb.prdtHome), bytes)
  fs.rmSync(path.join(sb.prdtHome, 'override-defaults.json'))
  fs.rmSync(sb.settingsPath)
  const out = execFileSync('bash', [INSTALL_SH], { env: { ...sb.env, PRDT_LANG: 'en' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  expect(out).toContain('1d) override: po.md is not UTF-8 text, so no package-default line was added')
  expect(fs.readFileSync(poFile(sb.prdtHome)).equals(bytes)).toBe(true)
  expect(fs.existsSync(path.join(sb.prdtHome, 'override-defaults.json'))).toBe(false)
  const hooks = JSON.parse(fs.readFileSync(sb.settingsPath, 'utf8')).hooks
  expect(Object.keys(hooks ?? {}).length).toBeGreaterThan(0)
}, INSTALL_RUNS_TIMEOUT_MS)
