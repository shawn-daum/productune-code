// T-1085: the release notes are read from `<code.dir>/docs/RELEASES.md` (config `code.dir`, default `code`),
// not only from `code/docs/RELEASES.md`.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { collectReleases } from '@productune/viewer/lib/collect.mjs'

const MD = '# Releases\n\n## v1.2 — 제목 (2026-01-02)\n\n- 줄\n'

function project(codeDir: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-'))
  fs.mkdirSync(path.join(root, codeDir, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(root, codeDir, 'docs/RELEASES.md'), MD)
  return fs.realpathSync(root)
}

describe('collectReleases code dir', () => {
  it('default code/ still works', () => {
    expect(collectReleases(project('code')).map((r) => r.version)).toEqual(['v1.2'])
  })
  it('a configured other code dir reads its own file; the default misses it', () => {
    const root = project('app')
    expect(collectReleases(root, 'app').map((r) => r.version)).toEqual(['v1.2'])
    expect(collectReleases(root)).toEqual([])
  })
  it('non-split project (dir ".") reads <root>/docs/RELEASES.md', () => {
    expect(collectReleases(project('.'), '.').map((r) => r.version)).toEqual(['v1.2'])
  })
  it('a code dir climbing out of the root reads nothing', () => {
    const root = project('code')
    expect(collectReleases(path.join(root, 'code'), '..')).toEqual([])
  })
})
