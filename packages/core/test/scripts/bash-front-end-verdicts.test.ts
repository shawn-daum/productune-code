/**
 * T-1835 — the union verdict table of the four hooks that read a Bash command (moment-overrides-gate ·
 * playbook-notice · tool-notes · worktree-guard), built at baseline 12ea76b6 before their front ends are
 * shared: every Bash command string their tests sent (recorded from the test runs) plus the wiki hole shapes
 * (quotes · attached operators · line continuation · quoted case/esac · mid-word # · heredoc tags · &> · 2>&1)
 * crossed with the write targets each hook guards. One cell per row × context × hook: verdict + stdout bytes.
 *
 * The full table (test/fixtures/bash-front-end/verdicts.json) replays with
 *   python3 test/fixtures/bash-front-end/replay.py check <repo> <table> <scratch-ctx-dir>
 * (~33k hook spawns, minutes; two baseline runs matched cell for cell). This file checks its coverage, then
 * replays rows against it: every 16th row plus the cells a caller's paths or the host's processes once moved (a
 * vitest run flipped 3 dev cells, T-1835 — replay.py now pins the context's path shape and `ps`);
 * PRDT_VERDICT_TABLE_FULL=1 replays all of them.
 */
import path from 'path'
import fs from 'fs'
import { spawnSync } from 'child_process'
import { test, expect, describe } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE = path.resolve(__dirname, '..', '..')
const DIR = path.join(CORE, 'test', 'fixtures', 'bash-front-end')
const TABLE = path.join(DIR, 'verdicts.json')
const TREE = path.resolve(CORE, '..', '..')
const FULL = process.env.PRDT_VERDICT_TABLE_FULL === '1'
/** Rows whose cells hang on the context's path (a `scratchpad` segment) or on `ps`: 1012 suite running, 1074 a
 * pgrep pattern, 2274 a pid file under the scratchpad, 2380 · 2492 the scratch-run guard. */
const PINNED = [1012, 1074, 2274, 2380, 2492]

type Cell = { v: string; bytes: number; sha: string }
type Row = { cmd: string; src: string; v: Record<string, Record<string, Cell>> }
const table = JSON.parse(fs.readFileSync(TABLE, 'utf8')) as { hooks: string[]; contexts: string[]; rows: Row[] }

describe('T-1835 bash front-end verdict table', () => {
  test('covers the four hooks, three contexts, the tests\' commands and every hole shape class', () => {
    expect(table.hooks).toEqual(['prdt-moment-overrides-gate', 'prdt-playbook-notice', 'prdt-tool-notes', 'prdt-worktree-guard'])
    expect(table.contexts).toEqual(['po', 'dev', 'main'])
    const cmds = table.rows.map((r) => r.cmd)
    for (const hook of table.hooks) expect(table.rows.some((r) => r.src === `test:${hook}`), hook).toBe(true)
    for (const shape of ['"', "'", '>{', '\\\n', 'esac', 'a#b', '<<\'EOF\'', '<<-EOF', '<<<', '&>', '2>&1'])
      expect(cmds.some((c) => c.includes(shape)), shape).toBe(true)
    for (const r of table.rows)
      for (const c of table.contexts) for (const h of table.hooks) expect(r.v[c][h.replace('prdt-', '')], `${c} ${h} ${r.cmd}`).toBeTruthy()
    // every verdict the four hooks can give is in it
    const seen = new Set(table.rows.flatMap((r) => table.contexts.flatMap((c) => Object.values(r.v[c]).map((x) => x.v))))
    expect([...seen].sort()).toEqual(expect.arrayContaining(['allow', 'deny', 'notice']))
  })

  test(`replays ${FULL ? 'every row' : 'a sample of rows'} with no changed cell`, () => {
    const rows = FULL ? null : [...new Set([...table.rows.keys()].filter((i) => i % 16 === 0).concat(PINNED))].sort((a, b) => a - b)
    const ctx = path.join(tmpDir('bash-front-end-'), 'ctx')
    const r = spawnSync('python3', ['-I', '-B', path.join(DIR, 'replay.py'), 'check', TREE, TABLE, ctx,
      ...(rows ? ['--rows', rows.join(',')] : []), '--jobs', '6'],
    { encoding: 'utf8', timeout: subprocessTimeout('doctor') * (FULL ? 20 : 4) })
    const out = r.stdout.trim().split('\n')
    expect(out.slice(0, -1), r.stderr).toEqual([])
    expect(out.at(-1)).toBe(`checked ${rows ? rows.length : table.rows.length} rows, 0 changed cells`)
    expect(r.status).toBe(0)
  }, subprocessTimeout('doctor') * (FULL ? 21 : 5))
})
