// T-1147: `prdt` imports its sibling `prdt_lanes.py` (the one lane computation, shared with
// the statusline); T-1170: `prdt` is a launcher whose CLI body is the sibling `prdt_cli.py`.
// A copy of the CLI into a fixture needs both beside it — the same set install.sh makes in
// ~/.prdt/bin.
import fs from 'fs'
import path from 'path'

export const PRDT_SIBLINGS = ['prdt_cli.py', 'prdt_lanes.py', 'prdt_safe_fs.py', 'prdt-messages.json'] // T-1134: prdt_cli imports prdt_safe_fs; T-1521: the line catalog

export function copyPrdtCli(src: string, dst: string): void {
  fs.copyFileSync(src, dst)
  for (const m of PRDT_SIBLINGS) {
    const from = path.join(path.dirname(src), m)
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(path.dirname(dst), m))
  }
  copyPrdtParts(path.dirname(src), path.dirname(dst))
}

/** T-1585: the per-command parts the CLI body executes, `prdt_cmd/*.py`, from one bin dir to another. */
export function copyPrdtParts(fromDir: string, toDir: string): void {
  const from = path.join(fromDir, 'prdt_cmd')
  if (!fs.existsSync(from)) return
  fs.mkdirSync(path.join(toDir, 'prdt_cmd'), { recursive: true })
  for (const f of fs.readdirSync(from).filter((n) => n.endsWith('.py'))) {
    fs.copyFileSync(path.join(from, f), path.join(toDir, 'prdt_cmd', f))
  }
}

/** T-1170: the CLI's source text (the body beside the `prdt` launcher), for tests that
 *  assert on what the code says rather than what it does. */
export function prdtSource(cli: string): string {
  // T-1585: the body with each `_cli_part("<name>")` line replaced by prdt_cmd/<name>.py minus its
  // part header — the code the CLI runs, in the order it runs, so a test slicing between two section
  // markers reads what sat between them before the split. Parts no call names are appended.
  const parts = path.join(path.dirname(cli), 'prdt_cmd')
  const names = fs.existsSync(parts) ? fs.readdirSync(parts).filter((n) => n.endsWith('.py')).sort() : []
  const used = new Set<string>()
  const body = fs.readFileSync(path.join(path.dirname(cli), 'prdt_cli.py'), 'utf8')
    .replace(/^_cli_part\("([A-Za-z0-9_]+)"\)[^\n]*\n/gm, (line, name: string) => {
      const f = path.join(parts, `${name}.py`)
      if (!fs.existsSync(f)) return line
      used.add(`${name}.py`)
      const text = fs.readFileSync(f, 'utf8')
      const cut = text.indexOf('\n\n\n')
      return cut >= 0 && text.startsWith('# prdt CLI part ') ? text.slice(cut + 3) : text
    })
  return [body, ...names.filter((n) => !used.has(n)).map((n) => fs.readFileSync(path.join(parts, n), 'utf8'))].join('\n')
}
