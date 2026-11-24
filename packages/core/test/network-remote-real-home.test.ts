/**
 * T-1582: networkAlias writes `<home>/.gitconfig`; it must never do so for the
 * developer's real home (bare vitest run → HOME unsandboxed → 8 alias lines in the
 * real ~/.gitconfig on 2026-11-04).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect } from 'vitest'
import { networkAlias } from './helpers/network-remote'
import { tmpDir } from './helpers/tmp-dir'

test('refuses the real home, writes a sandbox home', () => {
  const real = process.env.PRODUCTUNE_REAL_HOME || os.userInfo().homedir
  const gc = path.join(real, '.gitconfig')
  const before = fs.existsSync(gc) ? fs.statSync(gc).mtimeMs : null
  expect(() => networkAlias('/tmp/bare-x', real)).toThrow(/real home/)
  expect(() => networkAlias('/tmp/bare-x', os.userInfo().homedir)).toThrow(/real home/)
  expect(fs.existsSync(gc) ? fs.statSync(gc).mtimeMs : null).toBe(before)

  const home = tmpDir('prdt-netalias-')
  try {
    const url = networkAlias('/tmp/bare-x', home)
    expect(fs.readFileSync(path.join(home, '.gitconfig'), 'utf8')).toContain(url)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('default home is the sandbox HOME vitest pinned, not the real one', () => {
  expect(process.env.HOME).not.toBe(os.userInfo().homedir)
  const url = networkAlias('/tmp/bare-y')
  expect(fs.readFileSync(path.join(process.env.HOME as string, '.gitconfig'), 'utf8')).toContain(url)
})
