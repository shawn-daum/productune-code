// T-1518: ONE judge — prdt_lanes.is_jatturi_record (python). The statusline and the viewer take the ids it
// returns (`jatturi_record_ids`) and judge nothing themselves. This test builds ONE project per spelling in
// jatturi-record-table.json (the QA mismatch inputs and a frontmatter over 2,000 characters included) and asserts the
// judge's answer and the totals of all three screens (schedule, statusline, viewer) agree on it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, it, expect } from 'vitest'
import { GUI_ROOT } from '@productune/viewer/generate.mjs'
import { isJatturiRecord, versionProgressCounts } from '@productune/viewer/lib/render.mjs'
import { collectJatturiRecords } from '@productune/viewer/lib/collect.mjs'
import { parseFrontmatter } from '@productune/viewer/lib/frontmatter.mjs'

const SCRIPTS_DIR = path.join(GUI_ROOT, '../core/scripts')
const STATUSLINE_PATH = path.join(SCRIPTS_DIR, 'statusline-prdt.sh')
const VERSION = 'v9.8'
const TABLE: { name: string; fm: string; record: boolean }[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'jatturi-record-table.json'), 'utf8'),
)
const ticketText = (id: string, status: string, extra = '') =>
  `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\nstatus: ${status}\nassignee: developer\ncreated: 2026-01-01\n${extra}---\n\nbody\n`

const ticketsDir = (root: string) => path.join(root, 'docs', 'tickets', VERSION)

function buildProject(fm: string): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1518-')))
  fs.mkdirSync(path.join(root, '.prdt'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.prdt', 'po-state.json'),
    JSON.stringify({ schema_version: 1, stage: 'build', version: VERSION, current_task: null }),
  )
  const dir = ticketsDir(root)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'T-1.md'), ticketText('T-1', 'done'))
  fs.writeFileSync(path.join(dir, 'T-2.md'), ticketText('T-2', 'open'))
  fs.writeFileSync(path.join(dir, 'T-9.md'), ticketText('T-9', 'open', `${fm}\ndeps: [T-2]\n`))
  return root
}

function pythonScheduleTotal(root: string): { ids: string[]; total: number } {
  const code = [
    'import sys, json',
    `sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})`,
    'import prdt_lanes as m',
    'ids = m.jatturi_record_ids(sys.argv[1])',
    'sch = m.compute_schedule(sys.argv[1])',
    'print(json.dumps({"ids": ids, "total": (sch.get("totals") or {}).get("total")}))',
  ].join('\n')
  return JSON.parse(execFileSync('python3', ['-I', '-c', code, root], { encoding: 'utf8' }))
}

function statuslineTotal(root: string, env: Record<string, string> = {}): [number, number] {
  const out = execFileSync('bash', [STATUSLINE_PATH], {
    input: JSON.stringify({ workspace: { current_dir: root } }),
    encoding: 'utf8',
    env: { ...process.env, PRDT_LANG: 'en', ...env },
  })
  const m = /total tickets (\d+)\/(\d+)/.exec(out)
  expect(m, `statusline output "${out}"`).not.toBeNull()
  return [Number((m as RegExpExecArray)[1]), Number((m as RegExpExecArray)[2])]
}

function viewerTotal(root: string): [number, number] {
  const data = { jatturiRecords: collectJatturiRecords(root) }
  const tickets = fs
    .readdirSync(ticketsDir(root))
    .map((f) => ({ frontmatter: parseFrontmatter(fs.readFileSync(path.join(ticketsDir(root), f), 'utf8')).data }))
    .filter((t) => !isJatturiRecord(data, t))
  const c = versionProgressCounts(tickets)
  return [c.done, c.total]
}

describe('자투리 record: one judge, three screens show the same total (T-1518)', () => {
  it('the table has both answers (non-vacuous)', () => {
    expect(TABLE.some((r) => r.record)).toBe(true)
    expect(TABLE.some((r) => !r.record)).toBe(true)
  })
  TABLE.forEach((r) => {
    it(`${r.name}: ${JSON.stringify(r.fm).slice(0, 80)}`, () => {
      const root = buildProject(r.fm)
      try {
        // the judge: T-9 is a record or not; every screen: T-1 done, T-2 open, + T-9 unless it is the record
        const want: [number, number] = r.record ? [1, 2] : [1, 3]
        const py = pythonScheduleTotal(root)
        expect(py.ids.includes('T-9')).toBe(r.record)
        expect(py.total).toBe(want[1])
        expect(statuslineTotal(root)).toEqual(want)
        expect(viewerTotal(root)).toEqual(want)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('statusline without python (prdt_lanes unimportable): nothing is excluded, every ticket counts (documented fallback)', () => {
    const root = buildProject('lane: 자투리')
    const stub = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1518-nopy-'))
    try {
      // a copy of the script beside no prdt_lanes.py, so `import prdt_lanes` fails
      const copy = path.join(stub, 'statusline-prdt.sh')
      fs.copyFileSync(STATUSLINE_PATH, copy)
      const out = execFileSync('bash', [copy], {
        input: JSON.stringify({ workspace: { current_dir: root } }),
        encoding: 'utf8',
        env: { ...process.env, PRDT_LANG: 'en' },
      })
      expect(/\b1\/3\b/.exec(out), out).not.toBeNull()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(stub, { recursive: true, force: true })
    }
  })

  it('prdt doctor names a lane value that holds 자투리 but is not the record (never a silent gate)', () => {
    const code = [
      'import sys, json, importlib.machinery, importlib.util',
      `sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})`,
      `l = importlib.machinery.SourceFileLoader('prdt_cli', ${JSON.stringify(path.join(SCRIPTS_DIR, 'prdt_cli.py'))})`,
      "m = importlib.util.module_from_spec(importlib.util.spec_from_loader('prdt_cli', l)); l.exec_module(m)",
      'rows = [{"id": "T-9", "status": "open", "lane": "자투리 (임시)"}, {"id": "T-8", "status": "open", "lane": "자투리"}, {"id": "T-7", "status": "open", "lane": "묶음 A"}]',
      'print(json.dumps(m.jatturi_lookalike_doctor_warnings(rows), ensure_ascii=False))',
    ].join('\n')
    const w: string[] = JSON.parse(execFileSync('python3', ['-I', '-c', code], { encoding: 'utf8' }))
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('T-9')
  })
})
