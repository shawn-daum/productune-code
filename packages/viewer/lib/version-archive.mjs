// viewer/lib/version-archive.mjs — T-1612: the facts behind each screen's 「지난 버전」 block
// (hi-fi docs/productune/artifacts/v1.17/viewer-past-versions-archive.html): one line per past
// version = version · one-line summary · ship date. Pure readers plus one git read per code folder.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseReleases } from './collect.mjs'

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/

/** A closed PRD round's title: its first `## [<line> ]v<id> — <title>` heading; null for a stub (「no PRD section — …」) or no heading. */
export function prdRoundTitle(body) {
  for (const line of String(body ?? '').split('\n')) {
    if (!line.trim()) continue
    const m = /^##\s+(?:\S+\s+)?v\d\S*\s+[—–-]\s+(.+?)\s*$/.exec(line)
    if (m) return m[1]
    if (/^#{1,6}\s/.test(line)) continue
    return null
  }
  return null
}

/** A line that only labels a section (`1. 요약` · `요약` · `**2) Fixed**`): an optional number, then one word. */
const SECTION_LABEL = /^(?:\d+[.)]\s*)?[^\s]{1,12}$/

/** Inline markdown → plain text: `[t](u)` → t, `**b**` · `__b__` · `*e*` unwrapped, backtick spans keep their inner text. */
function stripInlineMarkdown(s) {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])/g, '$1$2')
    .trim()
}

/** A release section's one-line summary: its first content line (headings and section-label lines skipped; quote marker, list marker and inline markdown dropped); null when none. */
export function releaseSummaryLine(body) {
  for (const raw of String(body ?? '').split('\n')) {
    const line = raw.trim()
    if (!line || /^#/.test(line)) continue
    const text = stripInlineMarkdown(line.replace(/^>\s*/, '').replace(/^[-*]\s+/, ''))
    if (!text || SECTION_LABEL.test(text)) continue
    return text
  }
  return null
}

/** A release section's date: its `(YYYY-MM-DD)` suffix, or a heading whose whole title is a bare date (`## v1.7.2 — 2026-11-19`). */
export function releaseDateOf(section) {
  if (!section) return ''
  if (section.date) return section.date
  return BARE_DATE.test(section.title || '') ? section.title : ''
}

/** `<codeDir>/docs/RELEASES.md` sections; [] when absent or unreadable. */
export function readCodeReleases(repoRoot, codeDir) {
  if (!codeDir) return []
  try {
    const abs = path.resolve(repoRoot, codeDir, 'docs/RELEASES.md')
    if (!fs.statSync(abs).isFile()) return []
    return parseReleases(fs.readFileSync(abs, 'utf8'))
  } catch {
    return []
  }
}

/** `v*` tag → the date it was made (YYYY-MM-DD), from the git repository at `<codeDir>`; {} when that folder is not one. */
export function readTagDates(repoRoot, codeDir) {
  if (!codeDir) return {}
  const abs = path.resolve(repoRoot, codeDir)
  try {
    if (!fs.statSync(abs).isDirectory() || !fs.existsSync(path.join(abs, '.git'))) return {}
    const out = execFileSync('git', ['-C', abs, 'for-each-ref', '--format=%(refname:strip=2)%09%(creatordate:short)', 'refs/tags/v*'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    const tags = {}
    for (const line of out.split('\n')) {
      const [name, date] = line.split('\t')
      if (name && BARE_DATE.test(date || '')) tags[name] = date
    }
    return tags
  } catch {
    return {}
  }
}

/** The facts one product's archive lines read: its release notes and its tag dates. */
export function collectVersionMeta(repoRoot, codeDir) {
  return { releases: readCodeReleases(repoRoot, codeDir), tags: readTagDates(repoRoot, codeDir) }
}

/** Ship date (choice A, T-1612): RELEASES.md date, else the version's git tag date; null = 「배포일 기록 없음」. */
export function shipDate(version, meta) {
  const rel = (meta?.releases || []).find((s) => s.version === version)
  const d = releaseDateOf(rel)
  if (d) return { date: d, source: 'releases' }
  const t = meta?.tags && Object.hasOwn(meta.tags, version) ? meta.tags[version] : ''
  return t ? { date: t, source: 'tag' } : null
}

/** Summary: the PRD round title → the RELEASES.md first line → null (「요약 기록 없음」). `prdSection` = the round has a titled PRD section. */
export function versionSummary(version, { closed = [], meta = null } = {}) {
  const round = closed.find((c) => c.name.replace(/\.md$/, '') === version)
  const title = round ? prdRoundTitle(round.body) : null
  if (title) return { text: title, prdSection: true }
  const rel = (meta?.releases || []).find((s) => s.version === version)
  return { text: rel ? releaseSummaryLine(rel.body) : null, prdSection: false }
}
