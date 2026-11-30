/**
 * T-1087 — the wordlist hook's root and the CLI's root agree in a nested layout:
 * `<proj>/.prdt/po-state.json` (meta root) with a bare `<proj>/code/.prdt/` inside.
 */
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { test, expect } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const CLI = path.resolve(__dirname, '..', '..', 'scripts', 'prdt')
const DRIVER = String.raw`
import importlib.util, importlib.machinery, sys
loader = importlib.machinery.SourceFileLoader("prdt_mod", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_mod", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
w = m._wordlist_project_root(sys.argv[2]); f = m.find_project_root(sys.argv[2])
print(str(w) + "|" + str(f))
`
function roots(root: string, start: string): [string, string] {
  const out = execFileSync('python3', ['-c', DRIVER, CLI, start], {
    env: { ...process.env, HOME: path.join(root, 'home'), PRDT_HOME: path.join(root, 'home', '.prdt') },
    cwd: root, encoding: 'utf8',
  }).trim()
  const [w, f] = out.split('|')
  return [w, f]
}

test('nested .prdt under the code dir: wordlist root == find_project_root (outer po-state)', () => {
  const root = fs.realpathSync(tmpDir('wl-root-'))
  const proj = path.join(root, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.writeFileSync(path.join(proj, '.prdt', 'po-state.json'), '{}')
  fs.mkdirSync(path.join(proj, 'code', '.prdt'), { recursive: true })
  fs.mkdirSync(path.join(proj, 'code', 'src'), { recursive: true })
  const [w, f] = roots(root, path.join(proj, 'code', 'src'))
  expect(f).toBe(proj)
  expect(w).toBe(f)
})

test('no po-state anywhere: nearest bare .prdt still wins (uninitialised project)', () => {
  const root = fs.realpathSync(tmpDir('wl-root2-'))
  const proj = path.join(root, 'proj')
  fs.mkdirSync(path.join(proj, '.prdt'), { recursive: true })
  fs.mkdirSync(path.join(proj, 'docs'), { recursive: true })
  const [w, f] = roots(root, path.join(proj, 'docs'))
  expect(w).toBe(proj)
  expect(f).toBe('None')
})
