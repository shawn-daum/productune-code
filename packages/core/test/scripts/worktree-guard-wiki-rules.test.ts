/**
 * T-1768 — wiki rules moved into prdt-worktree-guard.sh as PreToolUse denies
 * (docs/productune/artifacts/v1.18/wiki-rule-slots.md):
 *   #18 render.mjs  — a TEMPLATE_CSS / interactionScript literal must not close on a backtick inside a content comment
 *   #47 scratch run — a worker runs scripts only from its own `<scratchpad>/<dispatch_id>/`
 *   #71 meta commit — `git add|commit` of a meta.allowlist path needs the meta git-dir
 * Each rule: the deny, then the near-misses of its input class. Sandbox project + sandbox PRDT_HOME only.
 */
import { spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-worktree-guard.sh')
const REAL_RENDER = path.resolve(CORE_ROOT, '..', 'viewer', 'lib', 'render.mjs')
const PY = spawnSync('python3', ['--version']).status === 0
const SID = 'sess-1'

let sb: string, prdtHome: string, parentTranscript: string

function sandbox(prefix: string): void {
  sb = fs.realpathSync(tmpDir(prefix))
  prdtHome = path.join(sb, 'prdt')
  fs.mkdirSync(path.join(sb, 'projects'), { recursive: true })
  fs.mkdirSync(prdtHome, { recursive: true })
  parentTranscript = path.join(sb, 'projects', `${SID}.jsonl`)
  fs.writeFileSync(parentTranscript, '')
}

interface Ev { aid?: string | null; atype?: string | null; tool: string; input: Record<string, unknown>; cwd: string; spaced?: boolean }
function run(e: Ev): string {
  const ev: Record<string, unknown> = { session_id: SID, transcript_path: parentTranscript, cwd: e.cwd }
  if (e.aid !== null && e.aid !== undefined) ev.agent_id = e.aid
  if (e.atype !== null && e.atype !== undefined) ev.agent_type = e.atype
  Object.assign(ev, { hook_event_name: 'PreToolUse', tool_name: e.tool, tool_input: e.input, tool_use_id: 'toolu_1' })
  const r = spawnSync('bash', [HOOK], {
    input: e.spaced ? JSON.stringify(ev, null, 1) : JSON.stringify(ev), encoding: 'utf8',
    env: { ...process.env, PRDT_HOME: prdtHome }, timeout: subprocessTimeout('hook'),
  })
  expect(r.status).toBe(0)
  return r.stdout
}
function denied(out: string, tag: string): string {
  expect(out, 'expected a deny').not.toBe('')
  const j = JSON.parse(out)
  expect(j.hookSpecificOutput.permissionDecision).toBe('deny')
  const why = j.hookSpecificOutput.permissionDecisionReason as string
  expect(why).toContain(tag)
  return why
}

// ── #18 ──────────────────────────────────────────────────────────────────────
const FIXTURE = [
  'const x = 1',
  'export const TEMPLATE_CSS = `',
  ':root { --a: 1px; }',
  '/* plain comment */',
  '.a::after { content: "//"; }',
  '`',
  '',
  'const interactionScript = () => `',
  '  const u = \'http://x\'',
  '  // line comment',
  '  /* block */',
  '  const v = ${JSON.stringify({ a: `n${1}` })}',
  '`',
  '',
].join('\n')

describe.skipIf(!PY)('#18 render.mjs — a template literal closing inside a content comment', () => {
  let file: string
  beforeEach(() => {
    sandbox('wiki-rules-18-')
    file = path.join(sb, 'lib', 'render.mjs')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, FIXTURE)
  })
  const main = (tool: string, input: Record<string, unknown>, o: Partial<Ev> = {}) =>
    run({ tool, input, cwd: sb, aid: null, atype: null, ...o })
  const edit = (o: string, n: string, extra: Record<string, unknown> = {}) =>
    main('Edit', { file_path: file, old_string: o, new_string: n, ...extra })

  test('deny: a backtick inside a CSS /* */ or a JS // · /* */ comment — Edit, Write, MultiEdit, relative path, worker', () => {
    expect(denied(edit('/* plain comment */', '/* see `x` here */'), '[prdt render guard]')).toMatch(/TEMPLATE_CSS.*line 4.*CSS `\/\*`/)
    expect(denied(edit('// line comment', '// calls `go()`'), '[prdt render guard]')).toMatch(/interactionScript.*JS `\/\/`/)
    denied(edit('/* block */', '/* the `x` arg */'), 'JS `/*`')
    denied(edit('/* block */', '/* opened\n  and `x` on the next line */'), 'JS `/*`')
    denied(main('Write', { file_path: file, content: FIXTURE.replace('/* plain comment */', '/* `x` */') }), 'TEMPLATE_CSS')
    denied(main('MultiEdit', { file_path: file, edits: [
      { old_string: 'const x = 1', new_string: 'const x = 2' },
      { old_string: '// line comment', new_string: '// `y`' },
    ] }), 'interactionScript')
    denied(main('Edit', { file_path: 'lib/render.mjs', old_string: '/* block */', new_string: '/* `b` */' }), 'interactionScript')
    denied(main('Edit', { file_path: file, old_string: '/* block */', new_string: '/* `b` */' }, { spaced: true }), 'interactionScript')
    denied(run({ tool: 'Edit', input: { file_path: file, old_string: '/* block */', new_string: '/* `b` */' }, cwd: sb,
      aid: 'agent-w', atype: 'prdt-developer' }), 'interactionScript')
  })

  test('near-misses: escaped backtick, ${} nesting, closed comment, quotes, other files and literals', () => {
    expect(edit('/* plain comment */', '/* see \\`x\\` here */')).toBe('')           // escaped: stays content
    expect(edit('/* block */', '/* ${`x`} */')).toBe('')                              // a nested template inside ${}
    expect(edit('// line comment', '// see `${"x"}`'.replace(/`/g, '\\`'))).toBe('')
    expect(edit('/* plain comment */', '/* done */ .b { content: "/*" }')).toBe('')   // `/*` in a string opens nothing
    expect(edit("const u = 'http://x'", "const u = 'http://x' + \"//\"")).toBe('')   // `//` in JS strings
    expect(edit('/* plain comment */', '/* a */')).toBe('')
    expect(edit('/* block */', 'const r = s.replace(/[/*]/g, "") + x.split(/\\//)')).toBe('')   // JS regex literals
    denied(edit('/* block */', 'const q = a / b /* `c` */'), 'interactionScript')                // division, then a comment                           // a plain comment edit
    expect(edit('const x = 1', '// `x` outside any literal\nconst x = 1')).toBe('') // outer-file comment
    expect(edit('not in file', '/* `x` */')).toBe('')                                 // the Edit itself fails
    const other = path.join(sb, 'lib', 'render.js')
    fs.writeFileSync(other, FIXTURE)
    expect(main('Edit', { file_path: other, old_string: '/* block */', new_string: '/* `b` */' })).toBe('')
    expect(main('Write', { file_path: path.join(sb, 'lib', 'render.mjs.bak'), content: FIXTURE.replace('/* block */', '/* `b` */') })).toBe('')
    expect(main('Write', { file_path: file, content: 'const OTHER_CSS = `\n/* `x` */\n`\n' })).toBe('')
  })

  test('positive control: the real packages/viewer/lib/render.mjs stays silent (Write of its text, a no-op Edit)', () => {
    const real = fs.readFileSync(REAL_RENDER, 'utf8')
    expect(main('Write', { file_path: file, content: real })).toBe('')
    fs.writeFileSync(file, real)
    expect(edit('export const TEMPLATE_CSS = `', 'export const TEMPLATE_CSS = `')).toBe('')
  })
})

// ── #47 ──────────────────────────────────────────────────────────────────────
describe.skipIf(!PY)('#47 scratch run — a worker runs scripts only from its own <scratchpad>/<dispatch_id>/', () => {
  let scratch: string, own: string
  function transcript(aid: string, ctx: Record<string, unknown> | null): void {
    const dir = path.join(sb, 'projects', SID, 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const content = ctx ? `[ctx] ${JSON.stringify(ctx)}\n\nWHAT: x` : 'no ctx'
    fs.writeFileSync(path.join(dir, `agent-${aid}.jsonl`), JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
  }
  function marker(aid: string, did: string, pairing: string): void {
    const dir = path.join(prdtHome, 'run', 'dispatches')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, crypto.createHash('sha256').update(aid).digest('hex') + '.json'),
      JSON.stringify({ agent_id: aid, persona: 'developer', dispatch_id: did, checkout: null, pairing }))
  }
  beforeEach(() => {
    sandbox('wiki-rules-47-')
    scratch = path.join(sb, 'scratchpad')
    own = path.join(scratch, 'd-1')
    fs.mkdirSync(own, { recursive: true })
    transcript('agent-w', { slug: 's', dispatch_id: 'd-1' })
  })
  const w = (command: string, o: Partial<Ev> = {}) =>
    run({ tool: 'Bash', input: { command }, cwd: sb, aid: 'agent-w', atype: 'prdt-developer', ...o })

  test('deny: shells, interpreters past flags, source/., a path command — outside its own dispatch folder', () => {
    for (const c of [
      `bash ${scratch}/run.sh`,
      'sh scratchpad/other/x.sh',
      `zsh -x ${scratch}/d-2/run.sh`,
      `python3 -u ${scratch}/probe.py`,
      `python3.12 -W ignore ${scratch}/probe.py arg`,
      `node --require ./r.js ${scratch}/x.mjs`,
      `tsx ${scratch}/a.ts`,
      `ts-node ${scratch}/a.ts`,
      `bun run ${scratch}/a.ts`,
      `deno run -A ${scratch}/a.ts`,
      `source ${scratch}/env.sh`,
      `. ${scratch}/env.sh`,
      `${scratch}/run.sh --flag`,
      `cd ${scratch} && ./run.sh`,
      `bash -c "bash ${scratch}/run.sh"`,
      `S=${scratch}; bash $S/run.sh`,
      `FOO=1 timeout 5 python3 ${scratch}/p.py`,
      `echo hi | bash ${scratch}/run.sh`,
      `bash ${scratch}/d-10/run.sh`,          // prefix of another id is not its own
      `bash ${own}/../run.sh`,                // resolved, not textual
      `bash < ${scratch}/x.sh`,
      `perl ${scratch}/x.pl`,
      `ruby -w ${scratch}/x.rb`,
    ]) {
      expect(denied(w(c), '[prdt scratch guard]'), c).toContain('<scratchpad>/d-1/')
    }
    // the designer is a worker too
    transcript('agent-d', { slug: 's', dispatch_id: 'd-1' })
    denied(w(`bash ${scratch}/run.sh`, { aid: 'agent-d', atype: 'prdt-designer' }), '[prdt scratch guard]')
  })

  test('T-1807: a case subject and arm pattern are not script operands; a real other-folder run still denies', () => {
    const other = path.join(scratch, 'other')
    fs.mkdirSync(other, { recursive: true })
    for (const c of [
      `S=${scratch}/other; case "$S/tn" in "$S"/*) rm -rf "$S/tn" ;; esac`,
      `S=${scratch}/other; case "$S/tn" in "$S"/*) echo ok ;; esac`,
      `case "${scratch}/x/tn" in "${scratch}"/*|b) : ;; esac`,
    ]) {
      expect(w(c), c).toBe('')
    }
    denied(w(`case a in a) bash ${other}/x.sh ;; esac`), '[prdt scratch guard]')
    denied(w(`bash ${other}/x.sh`), '[prdt scratch guard]')
  })

  test('T-1807 QA: the last command of a subshell keeps every guard; a case arm still drops only its pattern', () => {
    const other = path.join(scratch, 'other')
    fs.mkdirSync(other, { recursive: true })
    const home = path.join(sb, 'home')
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
    const g = (command: string, o: Partial<Ev> = {}) => {
      const ev: Record<string, unknown> = { session_id: SID, transcript_path: parentTranscript, cwd: sb,
        hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'toolu_1' }
      const aid = o.aid === undefined ? 'agent-w' : o.aid
      const atype = o.atype === undefined ? 'prdt-developer' : o.atype
      if (aid !== null) ev.agent_id = aid
      if (atype !== null) ev.agent_type = atype
      const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8',
        env: { ...process.env, PRDT_HOME: prdtHome, HOME: home }, timeout: subprocessTimeout('hook') })
      expect(r.status).toBe(0)
      return r.stdout
    }
    const isDeny = (out: string) => out !== '' && JSON.parse(out).hookSpecificOutput.permissionDecision === 'deny'
    const scripts = path.join(CORE_ROOT, 'scripts')
    const deny = [
      `(cd /tmp && rm -rf ${prdtHome}/hooks)`,
      `(true; cp /etc/hosts ${prdtHome}/hooks/prdt-worktree-guard.sh)`,
      `(true; ln -sf /tmp/x ~/.claude/settings.json)`,
      `(true; bash ${prdtHome}/install.sh)`,
      `(cd ${scripts} && bash install.sh)`,
      `(true; bash ${other}/x.sh)`,
      `(true && bash ${other}/x.sh)`,
      // reverse check: a case arm's command and a case inside a subshell keep the other guards
      `case x in *) bash ${other}/x.sh ;; esac`,
      `case x in *) rm -rf ${prdtHome}/hooks ;; esac`,
      `case x in a) true ;;\n b) rm -rf ${prdtHome}/hooks ;; esac`,
      `(case x in a) true ;; esac; rm -rf ${prdtHome}/hooks)`,
      `case x in a) true ;; esac; (true; bash ${other}/x.sh)`,
      `case x in a|b) true ;; *) bash ${prdtHome}/install.sh ;; esac`,
      // a leading quoted word ending in `)` is the command bash runs, never a case pattern dropped before the guards
      `'${other}/x)' --go`,
    ]
    for (const c of deny) expect(isDeny(g(c)), c).toBe(true)
    expect(isDeny(g(`(cd /tmp && rm -rf ${prdtHome}/hooks)`, { aid: null, atype: null })), 'main session').toBe(true)
    denied(g(`(true; bash ${other}/x.sh)`), '[prdt scratch guard]')
    denied(g(`case x in *) bash ${other}/x.sh ;; esac`), '[prdt scratch guard]')
    denied(g(`'${other}/x)' --go`), '[prdt scratch guard]')
    for (const c of [
      `S=${scratch}/other; case "$S/tn" in "$S"/*) rm -rf "$S/tn" ;; esac`,
      `S=${scratch}/other; case "$S/tn" in\n "$S"/a) true ;;\n "$S"/*) rm -rf "$S/tn" ;;\n esac`,
      `(S=${scratch}/other; case "$S/tn" in "$S"/*|b) echo ok ;; esac)`,
    ]) expect(g(c), c).toBe('')
  })

  test('near-misses: own folder, reads, inline programs, other dirs, unknown id, main session', () => {
    for (const c of [
      `bash ${own}/run.sh`,
      `cd ${own} && ./run.sh && python3 p.py`,
      `python3 ${own}/sub/p.py`,
      `source ${own}/env.sh`,
      `cat ${scratch}/run.sh`,
      `ls ${scratch}`,
      `cp ${scratch}/run.sh ${own}/run.sh`,
      `bash -c 'echo ${scratch}/run.sh'`,
      `python3 -c "print(1)" ${scratch}/x.py`,
      `python3 -m http.server --directory ${scratch}`,
      `node -e "1" ${scratch}/x.js`,
      `bash ${sb}/scratchpadx/run.sh`,
      `bash ${sb}/bin/run.sh`,
      'bash $TMPDIR/scratchpad/run.sh',
      './scripts/run.sh',
    ]) {
      expect(w(c), c).toBe('')
    }
    // no dispatch_id in its [ctx] / no [ctx] → unknown → allow
    transcript('agent-n', { slug: 's' })
    expect(w(`bash ${scratch}/run.sh`, { aid: 'agent-n' })).toBe('')
    transcript('agent-z', null)
    expect(w(`bash ${scratch}/run.sh`, { aid: 'agent-z' })).toBe('')
    // the main session and a non-prdt subagent are not judged
    expect(w(`bash ${scratch}/run.sh`, { aid: null, atype: null })).toBe('')
    expect(w(`bash ${scratch}/run.sh`, { aid: 'agent-g', atype: 'general-purpose' })).toBe('')
  })

  test('no transcript yet: a confirmed marker supplies the id, an unconfirmed one does not', () => {
    marker('agent-m', 'd-1', 'confirmed')
    denied(w(`bash ${scratch}/run.sh`, { aid: 'agent-m' }), '[prdt scratch guard]')
    expect(w(`bash ${own}/run.sh`, { aid: 'agent-m' })).toBe('')
    marker('agent-u', 'd-1', 'unconfirmed')
    expect(w(`bash ${scratch}/run.sh`, { aid: 'agent-u' })).toBe('')
  })
})

// ── #71 ──────────────────────────────────────────────────────────────────────
describe.skipIf(!PY)('#71 meta commit — git add|commit of a meta.allowlist path without the meta git-dir', () => {
  let root: string, code: string
  beforeAll(() => {
    sandbox('wiki-rules-71-')
    root = path.join(sb, 'proj')
    code = path.join(root, 'code')
    for (const d of [path.join(root, '.prdt', 'meta.git'), path.join(code, 'src'), path.join(root, 'docs', 'p', 'tickets')])
      fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(root, '.prdt', 'config.json'), JSON.stringify({
      slug: 'p', code: { dir: 'code' }, meta: { allowlist: ['.prdt', 'docs/p/tickets', 'docs/_shared/wiki'] },
    }))
  })
  const g = (command: string, o: Partial<Ev> = {}) => run({ tool: 'Bash', input: { command }, cwd: root, aid: null, atype: null, ...o })

  test('deny: path operands under meta.allowlist — cwd, -C, cd, absolute, commit value flags skipped, a code git-dir', () => {
    for (const [c, cwd] of [
      ['git add docs/p/tickets/T-1.md', root],
      ['git add docs/p/tickets', root],
      ['git add -f .prdt/config.json', root],
      ['git -C code add ../docs/p/tickets/T-1.md', root],
      ['cd code && git add ../docs/p/tickets/T-1.md', root],
      ['git add ../docs/p/tickets/T-1.md', code],
      [`git add ${root}/docs/_shared/wiki/a.md`, code],
      ['git commit -m "docs/x" docs/p/tickets/T-1.md', root],
      ['git commit -am "msg" -- docs/_shared/wiki/a.md', root],
      ['git commit --author "A <a@x>" -F msg.txt --date now --trailer k=v docs/p/tickets/T-1.md', root],
      ['git commit -c HEAD -t tpl.txt docs/p/tickets/T-1.md', root],
      ['git --git-dir=code/.git --work-tree=. add docs/p/tickets/x.md', root],
      ['git --git-dir code/.git add docs/p/tickets/x.md', root],
      ['GIT_DIR=code/.git git add docs/p/tickets/x.md', root],
      ['git -c core.x=y add docs/p/tickets/x.md', root],
      ['git add docs/p/tickets/*.md', root],
      ['git status && git add docs/p/tickets/T-1.md', root],
      ['git stage docs/p/tickets/T-1.md', root],
      ['git add ./docs//p/./tickets/T-1.md', root],
      ...(process.platform === 'darwin' ? [['git add Docs/P/Tickets/T-1.md', root]] : []),
    ]) {
      expect(denied(g(c, { cwd }), '[prdt meta-commit guard]'), c).toContain('.prdt/meta.git')
    }
    // a worker is judged the same
    denied(g('git add docs/p/tickets/T-1.md', { aid: 'agent-w', atype: 'prdt-developer' }), '[prdt meta-commit guard]')
  })

  test('near-misses: the meta git-dir, code paths, flag values, pathspec magic, other subcommands, roots without meta.git', () => {
    for (const [c, cwd] of [
      ['git --git-dir=.prdt/meta.git --work-tree=. add docs/p/tickets/T-1.md', root],
      ['git --git-dir .prdt/meta.git/ --work-tree . commit -m x docs/p/tickets/T-1.md', root],
      [`git --git-dir=${root}/.prdt/meta.git add docs/p/tickets/T-1.md`, root],
      ['GIT_DIR=.prdt/meta.git git add docs/p/tickets/T-1.md', root],
      ['export GIT_DIR=.prdt/meta.git; git add docs/p/tickets/T-1.md', root],
      ['git add src/a.ts', code],
      ['git -C code add src/a.ts', root],
      ['git -C code commit -m wip', root],
      ['git commit -m docs/p/tickets/T-1.md', root],
      ['git commit -F docs/p/tickets/T-1.md', root],
      ['git commit -am docs/p/tickets/T-1.md', root],
      ['git commit --message docs/p/tickets/T-1.md', root],
      ['git add docs/p/ticketsX/a.md', root],
      ['git add docs', root],
      ['git add :/docs/p/tickets/T-1.md', root],
      ['git log docs/p/tickets', root],
      ['git diff -- docs/p/tickets/T-1.md', root],
      ['git status', root],
      ['echo git add docs/p/tickets/T-1.md', root],
    ]) {
      expect(g(c, { cwd }), c).toBe('')
    }
  })

  test('fork-0 route: python starts only when the command can name a meta file', () => {
    const marker = path.join(sb, 'py-ran')
    const bin = path.join(sb, 'pybin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 })
    const ran = (command: string, cwd: string) => {
      fs.rmSync(marker, { force: true })
      const ev = { session_id: SID, transcript_path: parentTranscript, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash',
        tool_input: { command }, tool_use_id: 'toolu_1' }
      const r = spawnSync('bash', [HOOK], { input: JSON.stringify(ev), encoding: 'utf8', timeout: subprocessTimeout('hook'),
        env: { ...process.env, PRDT_HOME: prdtHome, PATH: `${bin}:${process.env.PATH}` } })
      expect(r.status).toBe(0)
      return fs.existsSync(marker)
    }
    for (const [c, cwd] of [['git commit -m wip', root], ['git add src/a.ts', code], ['git -C code commit -m wip', root],
      ['git add -A', root], ['git add .', root], ['git commit --all -m x', root]])
      expect(ran(c, cwd), c).toBe(false)
    for (const [c, cwd] of [['git add docs/p/tickets/x.md', root], ['git stage docs//p/./tickets/x.md', root], ['git add ../docs/p/tickets/x.md', code],
      ['cd .. && git add x.md', code], ['git add T-1.md', path.join(root, 'docs', 'p', 'tickets')]])
      expect(ran(c, cwd), c).toBe(true)
  })

  test('cwd inside an allowlist entry: a bare file operand is denied', () => {
    denied(g('git add T-1.md', { cwd: path.join(root, 'docs', 'p', 'tickets') }), '[prdt meta-commit guard]')
  })

  test('a root without .prdt/meta.git or without code.dir is not judged', () => {
    const r2 = path.join(sb, 'nometa')
    fs.mkdirSync(path.join(r2, '.prdt'), { recursive: true })
    fs.writeFileSync(path.join(r2, '.prdt', 'config.json'), JSON.stringify({ code: { dir: 'code' }, meta: { allowlist: ['docs'] } }))
    expect(g('git add docs/a.md', { cwd: r2 })).toBe('')
    const r3 = path.join(sb, 'nocode')
    fs.mkdirSync(path.join(r3, '.prdt', 'meta.git'), { recursive: true })
    fs.writeFileSync(path.join(r3, '.prdt', 'config.json'), JSON.stringify({ meta: { allowlist: ['docs'] } }))
    expect(g('git add docs/a.md', { cwd: r3 })).toBe('')
  })
})
