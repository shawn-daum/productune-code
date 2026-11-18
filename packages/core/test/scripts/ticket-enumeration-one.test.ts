/**
 * ticket-enumeration-one.test.ts — T-1561.
 *
 * `prdt schedule`, the statusline and the viewer take the set of ticket files from ONE python
 * enumeration (prdt_lanes.ticket_listing). The three QA rows of the ticket (a `_shared` ticket, two
 * symlinked ticket files, a symlinked `docs/<p>/tickets` folder) give one total on all three screens.
 * Symlink rule (prdt_lanes.py, "THE TICKET-FILE ENUMERATION"): a link to a file or directory is followed
 * iff its real target is inside the project's docs/ tree; broken or outside links are no ticket file.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, afterEach } from 'vitest'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPTS = path.join(CORE_ROOT, 'scripts')
const STATUSLINE_SH = path.join(SCRIPTS, 'statusline-prdt.sh')
const COLLECT = path.resolve(CORE_ROOT, '..', 'viewer', 'lib', 'collect.mjs')
const RENDER = path.resolve(CORE_ROOT, '..', 'viewer', 'lib', 'render.mjs')
const VERSION = 'v9.8'

function which(bin: string): string | null {
  try { return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null } catch { return null }
}
const PYTHON3 = which('python3')

const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })

function ticket(id: string, status = 'open'): string {
  return `---\nid: ${id}\nslug: s-${id.toLowerCase()}\ntype: impl\nstatus: ${status}\nassignee: developer\ncreated: 2026-01-01\n---\n\nbody\n`
}
function put(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
function makeProject(): string {
  const r = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1561-')))
  roots.push(r)
  put(r, '.prdt/po-state.json', JSON.stringify({ schema_version: 1, stage: 'build', version: VERSION, current_task: null }))
  put(r, '.prdt/config.json', JSON.stringify({ slug: 'pa' }))
  fs.mkdirSync(path.join(r, 'docs', '_shared'), { recursive: true })
  put(r, `docs/pa/tickets/${VERSION}/T-1.md`, ticket('T-1', 'done'))
  put(r, `docs/pa/tickets/${VERSION}/T-2.md`, ticket('T-2'))
  return r
}

/** done/total per screen, as each screen counts the current version. */
function schedule(root: string): string {
  const code = 'import sys,json\nsys.path.insert(0,sys.argv[2])\nimport prdt_lanes as m\n' +
    'rows=[r for r,_p,_x in m.scan_tickets(m.Path(sys.argv[1]))]\nw=set(m.work_ticket_paths(sys.argv[1]))\n' +
    `c=[r for r in rows if r["path"] in w and r["version"]=="${VERSION}"]\n` +
    'print(sum(r["status"]=="done" for r in c),"/",len(c),sep="")'
  return execFileSync('python3', ['-I', '-c', code, root, SCRIPTS], { encoding: 'utf8' }).trim()
}
function statusline(root: string, script = STATUSLINE_SH): string {
  const out = execFileSync('bash', [script], { input: JSON.stringify({ workspace: { current_dir: root } }), encoding: 'utf8', env: { ...process.env, PRDT_LANG: 'en' } })
  const m = /total tickets (\d+\/\d+)/.exec(out)
  return m ? m[1] : 'none'
}
function viewer(root: string): string {
  const code = `import { collectTickets, collectTicketListing } from ${JSON.stringify(COLLECT)}\nimport { isNotWork } from ${JSON.stringify(RENDER)}\n` +
    `const l = collectTicketListing(${JSON.stringify(root)})\nconst t = collectTickets(${JSON.stringify(root)}, ${JSON.stringify(VERSION)}, { listing: l })\n` +
    'const w = { workPaths: l && l.filter(x => x.work).map(x => x.path) }\n' +
    'const c = t.included.filter(x => (x.frontmatter.status === "open" || x.frontmatter.status === "done") && !isNotWork(w, x))\n' +
    'console.log(c.filter(x => x.frontmatter.status === "done").length + "/" + c.length)'
  return execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim()
}
function allThree(root: string): string[] { return [schedule(root), statusline(root), viewer(root)] }

describe.skipIf(!PYTHON3)('one ticket-file enumeration for schedule, statusline and viewer (T-1561)', () => {
  test('a `_shared` ticket counts on all three screens', () => {
    const r = makeProject()
    put(r, `docs/_shared/tickets/${VERSION}/T-5.md`, ticket('T-5'))
    expect(allThree(r)).toEqual(['1/3', '1/3', '1/3'])
  })

  test('two symlinked ticket files (target inside docs/) count on all three screens', () => {
    const r = makeProject()
    put(r, 'docs/_shared/pool/T-7.md', ticket('T-7'))
    put(r, 'docs/_shared/pool/T-8.md', ticket('T-8'))
    for (const n of ['T-7', 'T-8']) fs.symlinkSync(path.join(r, 'docs/_shared/pool', `${n}.md`), path.join(r, `docs/pa/tickets/${VERSION}/${n}.md`))
    expect(allThree(r)).toEqual(['1/4', '1/4', '1/4'])
  })

  test('a symlinked `docs/<p>/tickets` folder counts on all three screens', () => {
    const r = makeProject()
    fs.renameSync(path.join(r, 'docs/pa/tickets'), path.join(r, 'docs/pa-real'))
    fs.symlinkSync(path.join(r, 'docs/pa-real'), path.join(r, 'docs/pa/tickets'))
    expect(allThree(r)).toEqual(['1/2', '1/2', '1/2'])
  })

  test('a symlinked version folder is followed, a loop ends, a link out of docs/ is no ticket file', () => {
    const r = makeProject()
    put(r, 'docs/_shared/pool/v9.9/T-9.md', ticket('T-9'))
    fs.symlinkSync(path.join(r, 'docs/_shared/pool/v9.9'), path.join(r, 'docs/pa/tickets/v9.9'))
    fs.symlinkSync(path.join(r, 'docs/pa/tickets'), path.join(r, `docs/pa/tickets/${VERSION}/loop`))
    fs.mkdirSync(path.join(r, 'outside'))
    put(r, 'outside/T-10.md', ticket('T-10'))
    fs.symlinkSync(path.join(r, 'outside/T-10.md'), path.join(r, `docs/pa/tickets/${VERSION}/T-10.md`))
    fs.symlinkSync(path.join(r, 'nowhere.md'), path.join(r, `docs/pa/tickets/${VERSION}/T-11.md`))
    const code = 'import sys,json\nsys.path.insert(0,sys.argv[2])\nimport prdt_lanes as m\nprint(json.dumps(sorted(x["path"] for x in m.ticket_listing(sys.argv[1]))))'
    const paths = JSON.parse(execFileSync('python3', ['-I', '-c', code, r, SCRIPTS], { encoding: 'utf8' }))
    expect(paths).toContain('docs/pa/tickets/v9.9/T-9.md')
    expect(paths.filter((p: string) => p.includes('T-10') || p.includes('T-11'))).toEqual([])
    expect(allThree(r)).toEqual(['1/2', '1/2', '1/2'])
  })

  test('docs/ itself a symlink to a target outside the repo: all three screens show 0/0', () => {
    const r = makeProject()
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1561-out-')))
    roots.push(out)
    fs.renameSync(path.join(r, 'docs'), path.join(out, 'docs'))
    fs.symlinkSync(path.join(out, 'docs'), path.join(r, 'docs'))
    expect(allThree(r)).toEqual(['0/0', 'none', '0/0'])
  })

  test('screens walk no ticket directory themselves', () => {
    const sl = fs.readFileSync(STATUSLINE_SH, 'utf8')
    expect(sl).not.toMatch(/os\.listdir\(dpath\)|def tickets_base|rglob\(/)
    const cm = fs.readFileSync(COLLECT, 'utf8')
    const body = cm.slice(cm.indexOf('export function collectTickets('), cm.indexOf('export function collectTicketListing') > -1 ? cm.indexOf('T-1104 ② both layers read') : undefined)
    expect(body).not.toMatch(/readdirSync|listContainedFiles/)
  })

  test('FALLBACK: without prdt_lanes the statusline shows no ticket total and the viewer no tickets (never a second listing)', () => {
    const r = makeProject()
    expect(statusline(r)).toBe('1/2')
    const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'prdt-t1561-sl-'))
    roots.push(lone)
    fs.copyFileSync(STATUSLINE_SH, path.join(lone, 'statusline-prdt.sh'))
    expect(statusline(r, path.join(lone, 'statusline-prdt.sh'))).toBe('none')
    const code = `import { collectTickets, collectTicketListing } from ${JSON.stringify(COLLECT)}\n` +
      `const l = collectTicketListing(${JSON.stringify(r)}, { scriptsDir: ${JSON.stringify(lone)} })\n` +
      `const t = collectTickets(${JSON.stringify(r)}, ${JSON.stringify(VERSION)}, { listing: l })\n` +
      'console.log(JSON.stringify([l, t.included.length, t.omitted.length]))'
    const out = execFileSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    expect(JSON.parse(out)).toEqual([null, 0, 0])
  })
})
