// viewer/lib/prd-reading.mjs — the open PRD's reading screen (T-884, design T-860 / approved T-874,
// mockup docs/artifacts/v1.12/prd-reading.html): a side outline of the ## / ### / #### hierarchy,
// foldable sections, a 「결정할 것」 box (남은 질문 + decision tickets) and What item cards.
//
// Everything here is generation-time and pure: PRD markdown in, HTML string out. The helpers that
// live in render.mjs (markdown renderer, escaping, version compare, assignee pill) are passed in as
// `deps`, so this module has no import cycle with it. Copy comes from labels.mjs (PRD_READING).
// The browser side (folds, outline jump, scroll spy) is PRD_READING_SCRIPT, spliced into the one
// hash-pinned INTERACTION_SCRIPT, so the CSP does not change.

import { PRD_READING as L } from './labels.mjs'
import { decisionAnswer } from './decision-answer.mjs'

const HEADING_RE = /^(#{1,4})\s+(.*?)\s*#*\s*$/
const FENCE_RE = /^\s*(```|~~~)/
const NUMBERED_RE = /^\s{0,3}(\d+)\.\s+(.*)$/
const BOLD_LINE_RE = /^\*\*(.+?)\*\*\s*[:：]?\s*$/

// Outside code spans: `*` is always emphasis; `_` only when it opens/closes a whole word, so an
// intraword `_` (version_outcome) stays, as in the body heading.
const WORD = String.raw`[\p{L}\p{N}_]`
const UNDERSCORE_EM_RE = new RegExp(String.raw`(?<!${WORD})(_{1,2})(?=\S)(.+?)(?<=\S)\1(?!${WORD})`, 'gu')
function stripEmphasis(part) {
  return part.replace(/[`*]/g, '').replace(UNDERSCORE_EM_RE, '$2')
}

/** Plain text of a short inline-markdown string (outline entries, question lines). */
export function plainInline(text) {
  return String(text ?? '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part.replace(/`/g, '') : stripEmphasis(part)))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

function nonBlankCount(text) {
  return text.split('\n').filter((l) => l.trim() !== '').length
}

/**
 * Split PRD markdown into a heading tree (levels 1–4; a `#`/`##` inside a code fence is not a heading).
 * The first `#` is the document title; any later `#` is treated as a `##`. `lines` counts the
 * non-blank source lines under a heading, descendants and their heading lines included, the
 * heading's own line excluded (the approved mockup's 「N줄」).
 * @returns {{ title: object|null, pre: string, sections: object[] }}
 */
export function parsePrdTree(body) {
  const src = String(body ?? '').split('\n')
  const flat = [{ level: 0, title: '', own: [] }]
  let fence = false
  let sawH1 = false
  for (const line of src) {
    if (FENCE_RE.test(line)) fence = !fence
    const m = fence ? null : HEADING_RE.exec(line)
    if (m) {
      let level = m[1].length
      if (level === 1) {
        if (sawH1) level = 2
        sawH1 = true
      }
      flat.push({ level, title: m[2], own: [] })
    } else {
      flat[flat.length - 1].own.push(line)
    }
  }
  const mk = (n) => ({ level: n.level, title: n.title, ownText: n.own.join('\n'), children: [], lines: 0 })
  const root = mk(flat[0])
  const stack = [root]
  let title = null
  for (const n of flat.slice(1)) {
    const node = mk(n)
    if (node.level === 1) {
      title = node
      root.children.push(node)
      stack.length = 1
      stack.push(node)
      continue
    }
    while (stack.length > 1 && stack[stack.length - 1].level >= node.level) stack.pop()
    // a level jump (## → ####) hangs the node under the nearest shallower heading
    stack[stack.length - 1].children.push(node)
    stack.push(node)
  }
  const count = (n) => {
    n.lines = nonBlankCount(n.ownText) + n.children.reduce((a, c) => a + 1 + count(c), 0)
    return n.lines
  }
  count(root)
  const titleOwn = title ? title.ownText : ''
  // sections hanging off the title (the usual shape) or off the root (no `#` at all)
  const sections = title ? [...title.children, ...root.children.filter((c) => c !== title)] : root.children
  return { title, pre: title ? titleOwn : root.ownText, sections }
}

function tableRows(text) {
  const rows = []
  for (const line of text.split('\n')) {
    if (!/^\s*\|/.test(line)) continue
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue
    rows.push(cells)
  }
  return rows
}

/** What-table rows keyed by item key: `{ tickets: 'T-808 · T-858', one: '...' }` (header row skipped). */
function whatTable(text) {
  const map = new Map()
  const rows = tableRows(text)
  for (const cells of rows.slice(1)) {
    if (cells.length < 3) continue
    map.set(plainInline(cells[0]), { tickets: plainInline(cells[1]), one: plainInline(cells[2]) })
  }
  return map
}

/**
 * The numbered questions of a §Open Questions body, grouped by the bold line above each list.
 * A group whose title matches `reviewGroup` is the collapsed 「화면 승인 때 볼 것」 one.
 * Numbering follows markdown: a list starts at its first item's number, then counts up.
 * A group whose title matches `answeredGroup` (「답이 난 것」) is answered, never open: it is kept apart and counts nowhere.
 * @returns {{ main: {n:number,text:string}[], review: {n:number,text:string}[], answered: {n:number,text:string}[] }}
 */
export function parseQuestions(text) {
  const out = { main: [], review: [], answered: [] }
  let bucket = out.main
  let last = null
  let n = 0
  let inList = false
  for (const line of String(text ?? '').split('\n')) {
    const bold = BOLD_LINE_RE.exec(line.trim())
    if (bold) {
      bucket = L.answeredGroup.test(bold[1]) ? out.answered : L.reviewGroup.test(bold[1]) ? out.review : out.main
      last = null
      inList = false
      continue
    }
    const item = NUMBERED_RE.exec(line)
    if (item) {
      n = inList ? n + 1 : Number(item[1])
      inList = true
      last = { n, text: item[2] }
      bucket.push(last)
      continue
    }
    if (last && /^\s+\S/.test(line)) {
      last.text += ' ' + line.trim()
      continue
    }
    if (line.trim() === '') continue
    last = null
    inList = false
  }
  for (const q of [...out.main, ...out.review, ...out.answered]) q.text = plainInline(q.text)
  return out
}

function ticketOrder(a, b) {
  const num = (id) => Number(/(\d+)/.exec(id)?.[1] ?? Infinity)
  return num(a.id) - num(b.id)
}

/**
 * Open decision tickets (`type: decision`, `status: open`) across every bucket the viewer holds.
 * @param {{included: object[], omitted: {tickets: object[]}[]}} tickets
 */
export function openDecisionTickets(tickets) {
  const all = [...(tickets?.included ?? []), ...(tickets?.omitted ?? []).flatMap((b) => b.tickets ?? [])]
  return all
    .filter((t) => t.frontmatter?.type === 'decision' && t.frontmatter?.status === 'open' && t.frontmatter?.id)
    .map((t) => ({ id: String(t.frontmatter.id), name: String(t.frontmatter.title || t.frontmatter.slug || t.frontmatter.id), assignee: String(t.frontmatter.assignee || '') }))
    .sort(ticketOrder)
}

/**
 * This version's answered decisions (`type: decision`, `status: done`, bucket = the open version), one line each:
 * the ticket title plus the user's recorded answer: `answer_quote` (T-1831, `decisionAnswer`), else the first line of
 * `outcome` (`### what` when present). Only tickets that hold a body count.
 * @param {{included: object[]}} tickets
 * @param {string} currentVersion
 * @param {(a:string,b:string)=>boolean} sameVersion
 * @returns {{id:string,name:string,answer:string}[]}
 */
export function answeredDecisionTickets(tickets, currentVersion, sameVersion) {
  const clean = (t) => plainInline(t.replace(/^\s*[-*]\s+/, '').replace(/^what:\s*/i, '').trim())
  return (tickets?.included ?? [])
    .filter((t) => t.frontmatter?.type === 'decision' && t.frontmatter?.status === 'done' && t.frontmatter?.id && t.bucket !== 'backlog' && sameVersion(String(t.bucket ?? ''), currentVersion))
    .map((t) => {
      const sec = /^## outcome[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(t.body ?? '')
      const outcome = sec ? sec[1] : ''
      const what = /^### what[ \t]*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m.exec(outcome)
      const pick = (txt) => (txt ?? '').split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#')) ?? ''
      const keys = decisionAnswer(t.frontmatter, t.body ?? '')
      const answer = keys.quote ? plainInline(keys.quote) : clean(pick(what ? what[1] : outcome))
      return { id: String(t.frontmatter.id), name: String(t.frontmatter.title || t.frontmatter.slug || t.frontmatter.id), answer }
    })
    .sort(ticketOrder)
}

/** Ticket ids of a What-table cell: `T-841 · T-858` → shown as is; the outline shortens to `T-841 +1`. */
function outlineTickets(text) {
  const ids = String(text).match(/T-(?:[BCDFGHJKLMNPQRSTVWXYZ]{1,8}-)?\d+/g) || []
  if (ids.length === 0) return ''
  return ids.length === 1 ? ids[0] : `${ids[0]} +${ids.length - 1}`
}

/**
 * The top-level `- ` items of a declaration list (continuation lines fold into their item), or null
 * when the text holds anything but such a list — then the As-Is / To-Be pair falls back to plain folds.
 */
function declarationItems(text) {
  const items = []
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue
    const m = /^[-*]\s+(.*)$/.exec(line)
    if (m) items.push(m[1].trim())
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ' ' + line.trim()
    else return null
  }
  return items
}

/** A group body: an optional one-line summary paragraph, then the item list. null when it is neither. */
function groupBody(text) {
  const lines = String(text ?? '').split('\n')
  const first = lines.findIndex((l) => /^[-*]\s+/.test(l))
  if (first < 0) return null
  const items = declarationItems(lines.slice(first).join('\n'))
  if (!items || items.length === 0) return null
  const summary = lines.slice(0, first).map((l) => l.trim()).filter(Boolean).join(' ')
  return { summary, items }
}

/**
 * T-1048: `### As-Is` and `### To-Be` that each hold the same `####` headings in the same order become
 * meaning groups. Heading text is `name · one-line title`. Pairs whose To-Be item starts with the
 * 「(v1.14 로 옮김, T-1021)」 prefix leave their group and gather into one group at the bottom.
 * Returns null (today's view) on any mismatch.
 */
function pairGroups(a, b) {
  if (a.children.length === 0 || a.children.length !== b.children.length) return null
  if (a.ownText.trim() !== '' || b.ownText.trim() !== '') return null
  const groups = []
  for (let k = 0; k < a.children.length; k++) {
    const [x, y] = [a.children[k], b.children[k]]
    if (x.level !== 4 || y.level !== 4 || x.title !== y.title || x.children.length || y.children.length) return null
    const [ga, gb] = [groupBody(x.ownText), groupBody(y.ownText)]
    if (!ga || !gb || ga.items.length !== gb.items.length) return null
    const [name, ...rest] = x.title.split(/\s+·\s+/)
    groups.push({ name, label: rest.join(' · '), sumA: ga.summary && gb.summary ? ga.summary : '', sumB: ga.summary && gb.summary ? gb.summary : '', pairs: ga.items.map((it, i) => [it, gb.items[i]]) })
  }
  const kept = []
  const moved = { pairs: [], from: new Set(), tag: '' }
  for (const g of groups) {
    const stay = []
    for (const p of g.pairs) {
      const m = L.movedPrefix.exec(p[1])
      if (m) {
        moved.pairs.push(p)
        moved.from.add(g)
        moved.tag ||= L.movedTag(m[1], m[2])
      } else stay.push(p)
    }
    if (stay.length) kept.push({ ...g, pairs: stay })
  }
  if (moved.pairs.length) {
    const only = moved.from.size === 1 ? [...moved.from][0] : null
    kept.push({ name: only ? only.name : L.movedTitle, label: only ? only.label : '', sumA: only ? only.sumA : '', sumB: only ? only.sumB : '', pairs: moved.pairs, moved: true, tag: moved.tag })
  }
  return kept
}

/**
 * T-928: sibling `### As-Is` + `### To-Be` whose bodies are item lists of the same length become ONE
 * synthesized node (`pair`), shown as a paired table. T-1048: when both hold matching `####` groups
 * the node carries `pair.groups` instead. Anything else is left as it is.
 */
function pairAsIsToBe(children) {
  const i = children.findIndex((c) => L.asIsSection.test(c.title))
  const j = children.findIndex((c, k) => k > i && L.toBeSection.test(c.title))
  if (i < 0 || j < 0) return children
  const [a, b] = [children[i], children[j]]
  if (a.level !== b.level) return children
  const join = (pair) => {
    const node = { level: a.level, title: L.pairTitle, ownText: '', children: [], lines: a.lines + b.lines, pair }
    return children.flatMap((c, k) => (k === i ? [node] : k === j ? [] : [c]))
  }
  const groups = a.children.length || b.children.length ? pairGroups(a, b) : null
  if (groups) return join({ groups, asIs: groups.flatMap((g) => g.pairs.map((p) => p[0])), toBe: groups.flatMap((g) => g.pairs.map((p) => p[1])) })
  if (a.children.length || b.children.length) return children
  const asIs = declarationItems(a.ownText)
  const toBe = declarationItems(b.ownText)
  if (!asIs || !toBe || asIs.length === 0 || asIs.length !== toBe.length) return children
  return join({ asIs, toBe })
}

/** Wrap every markdown table: its column count as a class (2 = label | text, wide = grid) + a scroll box. */
function tagTables(html) {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (m, inner) => {
    const firstRow = /<tr>([\s\S]*?)<\/tr>/.exec(inner)?.[1] ?? ''
    const cols = (firstRow.match(/<t[hd][\s>]/g) || []).length
    return `<div class="pr-tw"><table class="pr-tbl pr-cols-${cols}">${inner}</table></div>`
  })
}

/**
 * @param {object} args
 * @param {string} args.body PRD.md body (standing head + the open `## v<N>.<m>`)
 * @param {string} args.currentVersion
 * @param {{id:string,name:string,assignee:string}[]} args.decisionTickets
 * @param {{id:string,name:string,answer:string}[]} [args.answeredTickets]
 * @param {string} args.idPrefix unique per rendered copy (the same PRD can sit in two panes)
 * @param {{md:(t:string)=>string, inline:(t:string)=>string, esc:(s:string)=>string, sameVersion:(a:string,b:string)=>boolean, ticketPill:(assignee:string)=>string}} args.deps
 */
export function renderPrdReading({ body, currentVersion, decisionTickets, answeredTickets = [], idPrefix, deps, line = null }) {
  const { md, inline, esc, sameVersion, ticketPill } = deps
  const tree = parsePrdTree(body)
  const noHeadings = !tree.title && tree.sections.length === 0
  if (noHeadings) return `<div class="v-body">${md(body)}</div>`

  let seq = 0
  const outline = []
  let questionsSecId = ''
  let questions = { main: [], review: [] }

  const isOpenVersion = (title) => {
    // T-961: an added release line's section is headed `<line> v<N>.<m>`.
    const t = line && title.startsWith(`${line} `) ? title.slice(line.length + 1) : title
    const first = /^(\S+)/.exec(t)?.[1] ?? ''
    return /^v\d/.test(first) && sameVersion(first, currentVersion)
  }

  const addOqIds = (html) =>
    html.replace(/<ol(?: start="(\d+)")?>([\s\S]*?)<\/ol>/g, (m, start, inner) => {
      let n = start ? Number(start) : 1
      return `<ol${start ? ` start="${start}"` : ''}>${inner.replace(/<li>/g, () => `<li id="${idPrefix}-oq-${n++}">`)}</ol>`
    })

  const bodyHtml = (text) => (text.trim() === '' ? '' : `<div class="pr-body v-body">${tagTables(text)}</div>`)

  /** @returns {string} html of one foldable section; also appends its outline entry */
  const foldSeen = new Map()
  const section = (node, ctx) => {
    const id = `${idPrefix}-s${++seq}`
    // Stable fold identity: the heading path (plain titles), `~n` for the n-th repeat of the same path —
    // never the sequence number, which shifts when a `##` is inserted or removed above.
    const path = `${ctx.path ?? ''}/${plainInline(node.title)}`
    const nth = (foldSeen.get(path) ?? 0) + 1
    foldSeen.set(path, nth)
    const foldKey = nth > 1 ? `${path}~${nth}` : path
    const marks = '#'.repeat(node.level)
    const isOpenSection = node.level === 2 && isOpenVersion(node.title)
    const isQuestions = node.level === 3 && L.questionsSection.test(node.title)
    const isWhat = node.level === 3 && L.whatSection.test(node.title)
    const open0 = isOpenSection || (ctx.underOpen && node.level === 3 && L.initialOpen.test(node.title))
    const meta = `<span class="pr-meta mono">${esc(L.lineCount(node.lines))}</span>`
    const slot = { id, level: node.level, marks, text: plainInline(node.title), what: isWhat, questions: isQuestions, key: '', tk: '', badge: '' }
    outline.push(slot)
    if (node.pair) {
      const { asIs, toBe } = node.pair
      const open = ctx.underOpen && L.initialOpen.test(node.title)
      const rowsHtml = asIs.map((a, k) => `<tr><td>${inline(a)}</td><td class="pr-arr">→</td><td>${inline(toBe[k])}</td></tr>`).join('')
      const pairHtml = (a, b, moved) => `<div class="pr-pr${moved ? ' is-moved' : ''}"><span class="a">${inline(a)}</span><span class="ar">→</span><span class="b">${inline(b)}</span></div>`
      const groupsHtml = (node.pair.groups ?? [])
        .map((g) => {
          const gid = `${idPrefix}-s${++seq}`
          const gkey = `${foldKey}/${plainInline(g.name)}${g.moved ? '~moved' : ''}`
          return (
            `<details class="pr-sec pr-grp${g.moved ? ' is-moved' : ''}" id="${gid}" data-fold="${esc(gkey)}" data-open0="0"><summary>` +
            `<div class="pr-gh"><div class="pr-gt">${esc(g.name)}${g.tag ? `<span class="pr-gtag">${esc(g.tag)}</span>` : ''}</div>` +
            (g.label ? `<div class="pr-gl">${inline(g.label)}</div>` : '') +
            (g.sumA ? `<div class="pr-gsum"><span class="a">${inline(g.sumA)}</span><span class="ar">→</span><span class="b">${inline(g.sumB)}</span></div>` : '') +
            `</div><span class="pr-meta mono">${esc(L.pairCount(g.pairs.length))}</span></summary>` +
            `<div class="pr-pairs">${g.pairs.map((p) => pairHtml(p[0], p[1], g.moved)).join('')}</div></details>`
          )
        })
        .join('')
      const table = node.pair.groups
        ? groupsHtml
        : `<div class="pr-tw"><table class="pr-tbl pr-pair"><thead><tr><th>${esc(L.pairHeads[0])}</th><th></th><th>${esc(L.pairHeads[1])}</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`
      return (
        `<details class="pr-sec pr-l${node.level}" id="${id}" data-fold="${esc(foldKey)}" data-open0="${open ? 1 : 0}"${open ? ' open' : ''}>` +
        `<summary><span class="pr-mark mono">${marks}</span><span class="pr-t">${esc(L.pairTitle)}</span><span class="pr-meta mono">${esc(node.pair.groups ? L.groupCount(node.pair.groups.length, asIs.length) : L.pairCount(asIs.length))}</span></summary>` +
        `<div class="pr-body v-body">${table}</div></details>`
      )
    }

    let inner = ''
    let summary
    let cls = `pr-sec pr-l${node.level}`
    const rows = ctx.what
    const key = node.level === 4 ? plainInline(node.title).split(/\s+—\s+/)[0] : ''
    const asCard = node.level === 4 && ctx.what && / — /.test(node.title)

    if (asCard) {
      const [, ...rest] = node.title.split(/\s+—\s+/)
      const row = rows.get(key)
      slot.key = key
      slot.tk = outlineTickets(row?.tickets ?? '')
      cls = 'pr-sec pr-card'
      summary =
        `<span class="pr-mark mono">${marks}</span><span class="pr-key mono">${esc(key)}</span>` +
        `<span class="pr-t">${inline(rest.join(' — '))}</span>` +
        (row?.tickets ? `<span class="pr-tk mono">${esc(row.tickets).split(' · ').map((i) => `<span class="pr-id">${i}</span>`).join(' · ')}</span>` : '') +
        meta +
        (row?.one ? `<span class="pr-one">${esc(row.one)}</span>` : '')
      inner = bodyHtml(md(node.ownText))
    } else {
      summary = `<span class="pr-mark mono">${marks}</span><span class="pr-t">${inline(node.title)}</span>${meta}`
      let own = node.ownText.trim() === '' ? '' : md(node.ownText)
      if (isQuestions) {
        questionsSecId = id
        questions = parseQuestions(node.ownText)
        slot.badge = String(questions.main.length + questions.review.length)
        own = addOqIds(own)
      }
      let kids = ''
      if (isWhat) {
        const table = whatTable(node.ownText)
        const cards = node.children.map((c) => section(c, { ...ctx, path, what: table })).join('')
        slot.badge = String(node.children.length)
        kids = node.children.length ? `<div class="pr-cards-h">${esc(L.cardsHeading(node.children.length))}</div><div class="pr-cards">${cards}</div>` : ''
      } else {
        const nextCtx = { ...ctx, path, underOpen: ctx.underOpen || isOpenSection }
        kids = pairAsIsToBe(node.children).map((c) => section(c, nextCtx)).join('')
      }
      inner = bodyHtml(own + kids)
    }
    return `<details class="${cls}" id="${id}" data-fold="${esc(foldKey)}" data-open0="${open0 ? 1 : 0}"${open0 ? ' open' : ''}><summary>${summary}</summary>${inner}</details>`
  }

  const sectionsHtml = tree.sections.map((s) => section(s, { underOpen: false, what: new Map() })).join('')

  const titleId = `${idPrefix}-top`
  const titleText = tree.title ? plainInline(tree.title.title) : ''

  // 「결정할 것」 box
  const tickets = decisionTickets ?? []
  const decideN = questions.main.length + tickets.length
  const qButton = (q) =>
    `<button type="button" class="pr-dent" data-oq="${esc(`${idPrefix}-oq-${q.n}`)}" data-oq-sec="${esc(questionsSecId)}"><span class="n">${q.n}</span><span>${esc(q.text)}</span><span class="go">${esc(L.goToPrd)}</span></button>`
  const tButton = (t) =>
    `<button type="button" class="pr-dent" data-detail-kind="ticket" data-detail-id="${esc(t.id)}"><span class="n">${esc(t.id)}</span><span>${esc(t.name)}</span><span style="margin-left:auto">${ticketPill(t.assignee)}</span></button>`
  let box = `<div class="pr-decide-h">${esc(L.decideHeading)} <span class="ol-badge mono">${decideN}</span></div>`
  const aButton = (t) =>
    `<button type="button" class="pr-dent" data-detail-kind="ticket" data-detail-id="${esc(t.id)}"><span class="n">${esc(t.id)}</span><span>${esc(t.name)}${t.answer ? ` — ${esc(t.answer)}` : ''}</span></button>`
  if (decideN === 0 && questions.review.length === 0) {
    box += `<p class="pr-none">${esc(L.noDecide)}</p>`
  } else {
    box +=
      `<div class="pr-dg"><div class="pr-dg-h">${esc(L.questionsHeading)}</div>` +
      (questions.main.length ? `<div class="pr-dlist">${questions.main.map(qButton).join('')}</div>` : `<p class="pr-none">${esc(L.noQuestions)}</p>`) +
      '</div>' +
      `<div class="pr-dg"><div class="pr-dg-h">${esc(L.ticketsHeading)}</div>` +
      (tickets.length ? `<div class="pr-dlist">${tickets.map(tButton).join('')}</div>` : `<p class="pr-none">${esc(L.noTickets)}</p>`) +
      '</div>'
    if (questions.review.length) {
      box += `<details class="pr-dsub"><summary>${esc(L.reviewQuestions(questions.review.length))}</summary><div class="pr-dlist">${questions.review.map(qButton).join('')}</div></details>`
    }
  }

  if (answeredTickets.length) {
    box += `<details class="pr-dsub"><summary>${esc(L.answeredQuestions(answeredTickets.length))}</summary><div class="pr-dlist">${answeredTickets.map(aButton).join('')}</div></details>`
  }

  // outline
  const ol = (cls, go, inner, dot = true) => `<a href="#${esc(go)}" class="ol ${cls}" data-go="${esc(go)}">${inner}${dot ? '<i class="ol-dot"></i>' : ''}</a>`
  // T-1612: count 0 → no 「결정할 것」 box and no outline row (its 「답이 난 것」 fold goes with it).
  const entries = decideN === 0 ? [] : [
    `<a href="#${esc(titleId)}" class="ol ol-decide" data-go="${esc(`${idPrefix}-decide`)}"><span class="ol-t">${esc(L.decideHeading)}</span><span class="ol-badge mono">${decideN}</span></a>`,
  ]
  if (titleText) entries.push(ol('ol-l1', titleId, `<span class="ol-mark mono">#</span><span class="ol-t">${esc(titleText)}</span>`, false))
  for (const o of outline) {
    const what = o.what ? ' ol-what' : ''
    if (o.key) {
      entries.push(ol(`ol-l${o.level}`, o.id, `<span class="ol-mark mono">${o.marks}</span><span class="ol-key mono">${esc(o.key)}</span>${o.tk ? `<span class="ol-tk mono">${esc(o.tk)}</span>` : ''}`))
    } else {
      entries.push(
        ol(`ol-l${o.level}${what}`, o.id, `<span class="ol-mark mono">${o.marks}</span><span class="ol-t">${esc(o.text)}</span>${o.badge && (o.what || o.questions) ? `<span class="ol-badge mono">${esc(o.badge)}</span>` : ''}`),
      )
    }
  }
  const legend = `<div class="pr-legend"><i class="f"></i>${esc(L.openMark)} <i></i>${esc(L.closedMark)}</div>`

  return (
    `<div class="pr-wrap">` +
    `<div class="pr-doc" id="${esc(titleId)}">` +
    (decideN === 0 ? '' : `<div class="pr-decide" role="region" aria-label="${esc(L.decideHeading)}">${box}</div>`) +
    `<div class="pr-tools"><button type="button" class="pr-btn" data-pr-act="all">${esc(L.expandAll)}</button><button type="button" class="pr-btn" data-pr-act="none">${esc(L.collapseAll)}</button><button type="button" class="pr-btn" data-pr-act="reset">${esc(L.resetFolds)}</button></div>` +
    (titleText ? `<h1 class="pr-title">${inline(tree.title.title)}</h1>` : '') +
    (tree.pre.trim() ? `<details class="pr-pre"><summary>${esc(L.metaSummary)}</summary><div class="v-body">${tagTables(md(tree.pre))}</div></details>` : '') +
    sectionsHtml +
    `</div>` +
    `<nav class="pr-outline" aria-label="${esc(L.outlineHeading)}"><div class="pr-outline-h">${esc(L.outlineHeading)}</div>${entries.join('')}${legend}</nav>` +
    `</div>`
  )
}

// ---------- CSS (var(--…) tokens only — TEMPLATE_CSS guard applies to this text) ----------
export const PRD_READING_CSS = `
/* ---------- PRD reading screen (T-884, approved mockup docs/artifacts/v1.12/prd-reading.html) ---------- */
.store-section[data-store="prd"] .main-inner { max-width: none; }
.store-section[data-store="prd"] .view-pane > .v-body { max-width: 1040px; margin: 0 auto; }
.pr-wrap { display: grid; grid-template-columns: minmax(0, 1fr) 264px; gap: var(--space-32); align-items: start; }
.pr-outline { position: sticky; top: 0; max-height: calc(100vh - 44px - var(--space-32)); overflow-y: auto; padding: 0 0 var(--space-16) var(--space-4); border-left: 1px solid var(--border-item); min-width: 0; }
.pr-outline-h { font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--text-quaternary); margin: 0 0 var(--space-8); padding-left: var(--space-8); }
.ol { display: flex; align-items: baseline; gap: var(--space-6); padding: 3px var(--space-8); border-radius: var(--radius-8); font-size: 12px; line-height: 1.4; color: var(--text-secondary); text-decoration: none; cursor: pointer; position: relative; }
.ol:hover { background: var(--bg-state-hover); }
.ol:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.ol[aria-current="true"] { background: var(--accent); color: var(--accent-contrast); }
.ol[aria-current="true"] .ol-mark, .ol[aria-current="true"] .ol-tk { color: var(--accent-contrast); opacity: .85; }
.ol-mark { font-size: 10px; color: var(--text-tertiary); flex: 0 0 auto; width: 30px; }
.ol-t { flex: 1; min-width: 0; }
.ol-l1 { font-weight: 700; color: var(--text-primary); margin-top: var(--space-4); }
.ol-l2 { font-weight: 700; color: var(--text-primary); margin-top: var(--space-8); font-size: 12.5px; }
.ol-l3 { padding-left: calc(var(--space-8) + 14px); }
.ol-l3 .ol-mark { width: 26px; }
.ol-l4 { padding-left: calc(var(--space-8) + 38px); font-size: 11.5px; }
.ol-l4 .ol-mark { width: 34px; }
.ol-key { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11px; color: var(--text-primary); }
.ol-l4[aria-current="true"] .ol-key { color: var(--accent-contrast); }
.ol-tk { font-size: 10px; color: var(--text-quaternary); flex: 0 0 auto; }
.ol-what { background: var(--accent-subtle); color: var(--text-primary); font-weight: 600; }
.ol-what[aria-current="true"] { background: var(--accent); color: var(--accent-contrast); }
.ol-badge { font-size: 10px; font-weight: 600; padding: 0 6px; border-radius: var(--radius-100); background: var(--text-primary); color: var(--bg-surface-base); flex: 0 0 auto; }
.ol[aria-current="true"] .ol-badge { background: var(--accent-contrast); color: var(--accent); }
.ol-decide { font-weight: 700; color: var(--text-primary); margin-bottom: var(--space-4); border: 1px solid var(--border-inline); }
.ol-dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; border: 1px solid var(--text-quaternary); align-self: center; }
.ol.is-unfolded .ol-dot { background: var(--text-quaternary); }
.ol[aria-current="true"] .ol-dot { border-color: var(--accent-contrast); }
.ol[aria-current="true"].is-unfolded .ol-dot { background: var(--accent-contrast); }
.pr-legend { font-size: 10.5px; color: var(--text-quaternary); margin: var(--space-12) 0 0 var(--space-8); display: flex; gap: var(--space-8); align-items: center; }
.pr-legend i { display: inline-block; width: 6px; height: 6px; border-radius: 50%; border: 1px solid var(--text-quaternary); }
.pr-legend i.f { background: var(--text-quaternary); }
.pr-doc { min-width: 0; max-width: 760px; }
.pr-decide { border: 1px solid var(--border-hover); border-radius: var(--radius-12); background: var(--accent-subtle); padding: var(--space-16) var(--space-20); margin: 0 0 var(--space-20); }
.pr-decide-h { display: flex; align-items: center; gap: var(--space-8); font-size: 15px; font-weight: 700; margin: 0 0 var(--space-12); }
.pr-decide-h .ol-badge { font-size: 11px; padding: 1px 8px; }
.pr-dg { margin: 0 0 var(--space-12); }
.pr-dg-h { font-size: 11px; color: var(--text-tertiary); font-weight: 600; margin: 0 0 var(--space-6); }
.pr-dlist { display: flex; flex-direction: column; gap: 6px; }
.pr-dent { font: inherit; font-size: 12.5px; text-align: left; display: flex; gap: var(--space-8); align-items: baseline; background: var(--bg-surface-base); color: var(--text-primary); border: 1px solid var(--border-inline); border-radius: var(--radius-8); padding: 6px 10px; cursor: pointer; width: 100%; }
.pr-dent:hover { border-color: var(--text-primary); }
.pr-dent:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pr-dent .n { font-family: var(--font-mono); font-size: 11px; color: var(--text-quaternary); flex: 0 0 auto; }
.pr-dent .go { margin-left: auto; font-size: 11px; color: var(--text-tertiary); flex: 0 0 auto; }
.pr-none { font-size: 12.5px; color: var(--text-secondary); margin: 0; }
.pr-dsub { font-size: 12px; color: var(--text-secondary); }
.pr-dsub summary { cursor: pointer; padding: var(--space-4) 0; color: var(--text-secondary); }
.pr-dsub .pr-dlist { margin-top: var(--space-6); }
.pr-tools { display: flex; gap: var(--space-8); margin: 0 0 var(--space-12); align-items: center; }
.pr-btn { font: inherit; font-size: 11.5px; background: var(--bg-surface-base); color: var(--text-secondary); border: 1px solid var(--border-inline); border-radius: var(--radius-100); padding: 3px 11px; cursor: pointer; }
.pr-btn:hover { border-color: var(--text-primary); color: var(--text-primary); }
.pr-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pr-title { font-size: 20px; font-weight: 700; margin: 0 0 var(--space-8); }
.pr-pre { font-size: 12px; color: var(--text-tertiary); margin: 0 0 var(--space-16); }
.pr-pre > summary { cursor: pointer; list-style: none; }
.pr-pre > summary::-webkit-details-marker { display: none; }
.pr-pre > summary::before { content: "› "; }
.pr-pre[open] > summary::before { content: "⌄ "; }
.pr-pre > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pr-pre .v-body { color: var(--text-secondary); margin-top: var(--space-8); }
.pr-pre .v-body > :first-child { margin-top: 0; }
/* T-928: tables scan by row — a hairline under each row, no cell grid, a quiet head, a hover row. */
.pr-tw { overflow-x: auto; margin: var(--space-8) 0; }
.pr-doc .v-body table.pr-tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; line-height: 1.55; }
.pr-doc .v-body table.pr-tbl th, .pr-doc .v-body table.pr-tbl td { border: 0; border-bottom: 1px solid var(--border-section); text-align: left; vertical-align: top; padding: var(--space-8) var(--space-12); }
.pr-doc .v-body table.pr-tbl thead th { font-size: 11px; font-weight: 600; color: var(--text-tertiary); border-bottom-color: var(--border-inline); padding-top: 0; background: none; text-transform: none; letter-spacing: 0; }
.pr-doc .v-body table.pr-tbl tbody tr:hover td { background: var(--bg-state-hover); }
.pr-doc .v-body table.pr-tbl code { font-family: var(--font-mono); font-size: 11.5px; background: var(--bg-surface-on); border-radius: 4px; padding: 1px 6px; }
/* T-1282: a table never shrinks below a readable cell (~120px a column) — .pr-tw scrolls sideways instead (5 columns at 360 left 44px cells, one glyph a line). Same floor idea as .gl table.t-gl (T-1391). */
.pr-doc .v-body table.pr-tbl td, .pr-doc .v-body table.pr-tbl th { word-break: keep-all; overflow-wrap: break-word; }
.pr-doc .v-body table.pr-cols-3 { min-width: 420px; }
.pr-doc .v-body table.pr-cols-4 { min-width: 480px; }
.pr-doc .v-body table.pr-cols-5 { min-width: 540px; }
.pr-doc .v-body table.pr-cols-6 { min-width: 640px; }
.pr-doc .v-body table.pr-cols-7, .pr-doc .v-body table.pr-cols-8, .pr-doc .v-body table.pr-cols-9 { min-width: 760px; }
.pr-doc .v-body table.pr-cols-2 td:first-child { width: 8.5em; font-weight: 600; color: var(--text-secondary); }
.pr-doc .v-body table.pr-cols-2 tbody tr:first-child td:last-child { font-size: 13px; color: var(--text-primary); }
.pr-doc .v-body table.pr-tbl:not(.pr-cols-2):not(.pr-pair) td:first-child { white-space: nowrap; }
.pr-doc .v-body table.pr-pair td { width: 47%; color: var(--text-tertiary); }
.pr-doc .v-body table.pr-pair td:last-child { color: var(--text-primary); font-weight: 600; }
.pr-doc .v-body table.pr-pair td.pr-arr { width: 6%; text-align: center; color: var(--text-quaternary); padding-left: 0; padding-right: 0; font-weight: 400; }
.pr-sec { margin: 0; }
/* T-1048: As-Is → To-Be meaning groups (approved mockup docs/artifacts/v1.13/observation-fixes.html tab T-1048) */
.pr-grp { border: 1px solid var(--border-item); border-radius: var(--radius-12); background: var(--bg-surface-base); margin: 0 0 var(--space-12); overflow: hidden; }
.pr-grp > summary { align-items: start; padding: var(--space-12) var(--space-16); border-radius: 0; }
.pr-grp > summary::before { align-self: start; margin-top: 6px; }
.pr-gh { flex: 1; min-width: 0; }
.pr-gt { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.pr-gtag { font-size: 10.5px; font-weight: 400; border: 1px dashed var(--border-inline); border-radius: var(--radius-100); padding: 0 7px; color: var(--text-tertiary); margin-left: var(--space-6); }
.pr-gl { font-size: 12.5px; color: var(--text-secondary); margin-top: 2px; }
.pr-gsum, .pr-pr { display: grid; grid-template-columns: minmax(0, 1fr) 24px minmax(0, 1fr); gap: var(--space-6); }
.pr-gsum { margin-top: var(--space-8); font-size: 12px; }
.pr-gsum .a, .pr-pr .a { color: var(--text-tertiary); }
.pr-gsum .b, .pr-pr .b { font-weight: 600; color: var(--text-primary); }
.pr-gsum .ar, .pr-pr .ar { color: var(--text-quaternary); text-align: center; }
.pr-pairs { border-top: 1px solid var(--border-item); padding: var(--space-4) var(--space-4) var(--space-6) var(--space-16); }
.pr-pr { padding: var(--space-8) var(--space-12); border-bottom: 1px solid var(--border-section); font-size: 12.5px; line-height: 1.55; }
.pr-pr:last-child { border-bottom: 0; }
.pr-grp.is-moved .pr-gt { color: var(--text-tertiary); }
.pr-grp.is-moved .pr-pr .a, .pr-grp.is-moved .pr-pr .b { color: var(--text-quaternary); font-weight: 400; }
.pr-sec > summary { list-style: none; cursor: pointer; display: flex; align-items: baseline; gap: var(--space-8); padding: var(--space-8) var(--space-8); border-radius: var(--radius-8); position: relative; }
.pr-sec > summary::-webkit-details-marker { display: none; }
.pr-sec > summary::before { content: ""; flex: 0 0 auto; width: 7px; height: 7px; border-right: 1.5px solid var(--text-tertiary); border-bottom: 1.5px solid var(--text-tertiary); transform: rotate(-45deg) translateY(-2px); transition: transform 120ms; margin-right: 2px; align-self: center; }
.pr-sec[open] > summary::before { transform: rotate(45deg) translate(-2px, -2px); }
.pr-sec > summary:hover { background: var(--bg-state-hover); }
.pr-sec > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.pr-mark { font-size: 11px; color: var(--text-tertiary); flex: 0 0 auto; }
.pr-t { flex: 1; min-width: 0; color: var(--text-primary); overflow-wrap: anywhere; word-break: keep-all; }
.pr-meta { font-size: 10.5px; color: var(--text-tertiary); flex: 0 0 auto; }
.pr-body { padding: var(--space-4) 0 var(--space-8) var(--space-20); font-size: 13.5px; }
.pr-body > :first-child { margin-top: 0; }
.pr-body table { font-size: 12.5px; }
.pr-body li { margin: 0 0 var(--space-4); }
.pr-l2 { border-top: 1px solid var(--border-section); margin-top: var(--space-12); padding-top: var(--space-4); }
.pr-l2 > summary .pr-t { font-size: 17px; font-weight: 700; }
.pr-l2 > summary .pr-mark { font-size: 12px; width: 22px; }
.pr-l2 > .pr-body { border-left: 1px solid var(--border-inline); margin-left: var(--space-12); }
.pr-l3 > summary .pr-t { font-size: 14.5px; font-weight: 700; }
.pr-l3 > summary .pr-mark { width: 26px; }
.pr-l3 > .pr-body { border-left: 1px solid var(--border-item); margin-left: var(--space-12); }
.pr-l3 { margin-top: var(--space-4); }
.pr-l4 > summary .pr-t { font-size: 13px; font-weight: 600; }
.pr-l4 > summary .pr-mark { width: 34px; }
.pr-l4 > .pr-body { border-left: 1px solid var(--border-item); margin-left: var(--space-12); }
.pr-card > summary .pr-t { font-size: 13px; font-weight: 600; flex: 1 1 14em; min-width: 10em; }
.pr-card > summary .pr-mark { width: 34px; }
.pr-what > .pr-body > .pr-cards-h { font-size: 11px; color: var(--text-tertiary); font-weight: 600; margin: var(--space-12) 0 var(--space-8); }
.pr-cards { display: flex; flex-direction: column; gap: var(--space-8); }
.pr-card { border: 1px solid var(--border-inline); border-radius: var(--radius-12); background: var(--bg-surface-base); }
.pr-card[open] { border-color: var(--border-hover); box-shadow: var(--shadow-low); }
.pr-card > summary { flex-wrap: wrap; padding: var(--space-10) var(--space-12); }
.pr-key { font-size: 11.5px; font-weight: 700; padding: 1px 8px; border-radius: var(--radius-100); background: var(--accent-subtle); color: var(--text-primary); flex: 0 1 auto; min-width: 0; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-tk { font-size: 10.5px; color: var(--text-secondary); border: 1px solid var(--border-inline); border-radius: var(--radius-12); padding: 2px 9px; line-height: 1.5; flex: 0 1 auto; min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: normal; }
.pr-tk .pr-id { white-space: nowrap; }
.pr-one { flex-basis: 100%; font-size: 12px; color: var(--text-secondary); padding-left: calc(34px + var(--space-8) + 9px); line-height: 1.5; }
.pr-card > .pr-body { padding: var(--space-8) var(--space-16) var(--space-12) var(--space-16); border-top: 1px solid var(--border-item); margin-left: 0; }
.pr-card.is-target, .pr-sec.is-target > summary { background: color-mix(in srgb, var(--accent) 12%, transparent); }
li.is-target { background: color-mix(in srgb, var(--accent) 14%, transparent); border-radius: var(--radius-4); }
.pr-doc h2, .pr-doc h3, .pr-doc h4, .pr-doc h5 { margin-top: var(--space-12); }
/* T-1282: stack follows the reading area, not the viewport. The shell sidebar (48 + 250) and the frame padding (80) take 378px before the outline's 264 + 32, so a viewport switch (700px) left the doc column 27px at 701 and 94px at 768. The container is .main-inner (its inline size = the reading area); two columns need doc 344px + 296px = 640px, below that one column with the outline above the doc as a short scroll box. At 1280 the area is 902px, unchanged. */
.store-section[data-store="prd"] .main-inner { container: prdmain / inline-size; }
@container prdmain (max-width: 639px) {
  .pr-wrap { grid-template-columns: minmax(0, 1fr); gap: var(--space-16); }
  .pr-outline { order: -1; position: static; max-height: 180px; border-left: 0; border-bottom: 1px solid var(--border-item); padding: 0 0 var(--space-8); }
  .pr-doc { max-width: none; }
  .pr-decide { padding: var(--space-12); }
}
`

// ---------- browser side (spliced into INTERACTION_SCRIPT; ES5, no labels, no inline handlers) ----------
// Functions it defines: prdClick(ev) → bool, prdFoldState() → {foldKey: open}, prdRestoreFolds(ids), prdInit().
export const PRD_READING_SCRIPT = `
  // T-884: PRD reading screen — folds, outline jump, scroll spy. Every id is compared, never spliced into a selector.
  function prdWrap(el) { return el && el.closest ? el.closest('.pr-wrap') : null; }
  function prdSecs(wrap) { return Array.prototype.slice.call(wrap.querySelectorAll('details.pr-sec')); }
  function prdLinks(wrap) { return Array.prototype.slice.call(wrap.querySelectorAll('.ol[data-go]')); }
  function prdById(wrap, id) { return findByAttr('[id]', 'id', id, wrap); }
  function prdSyncDots(wrap) {
    prdLinks(wrap).forEach(function (a) {
      var s = prdById(wrap, a.getAttribute('data-go'));
      a.classList.toggle('is-unfolded', !!(s && s.tagName === 'DETAILS' && s.open));
    });
  }
  function prdUnfold(el) { for (var p = el; p; p = p.parentElement) { if (p.tagName === 'DETAILS') p.open = true; } }
  // T-1282: the scrolling ancestor depends on width — .frame-body on desktop, .app-shell (overflow: auto) at phone width where .frame-body is overflow: visible.
  function prdScroller(wrap) {
    for (var p = wrap.parentElement; p; p = p.parentElement) {
      var oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
    }
    return document.scrollingElement || document.documentElement;
  }
  function prdTop(sc) { return sc === document.scrollingElement || sc === document.documentElement ? 0 : sc.getBoundingClientRect().top; }
  function prdScrollTo(wrap, el) {
    var sc = prdScroller(wrap);
    var top = prdTop(sc);
    sc.scrollTop = el.getBoundingClientRect().top - top + sc.scrollTop - 12;
  }
  var prdFlashTimer = null;
  function prdFlash(el) {
    document.querySelectorAll('.is-target').forEach(function (x) { x.classList.remove('is-target'); });
    el.classList.add('is-target');
    clearTimeout(prdFlashTimer);
    prdFlashTimer = setTimeout(function () { el.classList.remove('is-target'); }, 1800);
  }
  function prdSetCurrent(wrap, id) {
    var cur = null;
    prdLinks(wrap).forEach(function (a) {
      if (a.getAttribute('data-go') === id) { a.setAttribute('aria-current', 'true'); cur = a; } else a.removeAttribute('aria-current');
    });
    var o = wrap.querySelector('.pr-outline');
    if (cur && o) {
      var r = cur.getBoundingClientRect(), q = o.getBoundingClientRect();
      if (r.top < q.top || r.bottom > q.bottom) o.scrollTop += r.top - q.top - 60;
    }
  }
  function prdSpy(wrap) {
    var sc = prdScroller(wrap);
    if (!sc || wrap.offsetParent === null) return;
    var decide = wrap.querySelector('.ol-decide');
    var decideId = decide ? decide.getAttribute('data-go') : '';
    if (sc.scrollTop < 40) { prdSetCurrent(wrap, decideId); return; }
    var base = prdTop(sc) + 16;
    var cur = decideId;
    prdSecs(wrap).forEach(function (s) { if (s.offsetParent !== null && s.getBoundingClientRect().top <= base) cur = s.id; });
    prdSetCurrent(wrap, cur);
  }
  function prdGo(wrap, id) {
    var el = prdById(wrap, id);
    if (!el) return;
    if (el.tagName !== 'DETAILS') { var sc = prdScroller(wrap); if (sc) sc.scrollTop = 0; prdSetCurrent(wrap, id); return; }
    prdUnfold(el); prdSyncDots(wrap); prdScrollTo(wrap, el); prdFlash(el); prdSetCurrent(wrap, id);
  }
  function prdClick(ev) {
    var t = ev.target;
    var wrap = prdWrap(t);
    if (!wrap) return false;
    var a = t.closest('.ol[data-go]');
    if (a) {
      ev.preventDefault();
      var go = a.getAttribute('data-go');
      // the decide entry has no section of its own: it is the document top
      if (a.classList.contains('ol-decide')) { var sc = prdScroller(wrap); if (sc) sc.scrollTop = 0; prdSetCurrent(wrap, go); }
      else prdGo(wrap, go);
      return true;
    }
    var q = t.closest('[data-oq]');
    if (q) {
      var target = prdById(wrap, q.getAttribute('data-oq')) || prdById(wrap, q.getAttribute('data-oq-sec'));
      if (target) { prdUnfold(target); prdSyncDots(wrap); prdScrollTo(wrap, target); prdFlash(target); }
      return true;
    }
    var b = t.closest('[data-pr-act]');
    if (b) {
      var act = b.getAttribute('data-pr-act');
      prdSecs(wrap).forEach(function (s) { s.open = act === 'all' ? true : act === 'none' ? false : s.getAttribute('data-open0') === '1'; });
      prdSyncDots(wrap);
      return true;
    }
    return false;
  }
  // Fold state is keyed by data-fold (the heading path), so a regenerated PRD with a section added or
  // removed above restores the same sections; a section the saved state never saw keeps its default.
  function prdFoldState() {
    var state = {};
    document.querySelectorAll('.pr-wrap details.pr-sec').forEach(function (s) { state[s.getAttribute('data-fold') || s.id] = s.open; });
    return state;
  }
  function prdRestoreFolds(state) {
    if (!state || typeof state !== 'object' || typeof state.length === 'number') return;
    document.querySelectorAll('.pr-wrap').forEach(function (wrap) {
      prdSecs(wrap).forEach(function (s) {
        var k = s.getAttribute('data-fold') || s.id;
        if (Object.prototype.hasOwnProperty.call(state, k)) s.open = state[k] === true;
      });
      prdSyncDots(wrap);
    });
  }
  function prdInit() {
    document.querySelectorAll('.pr-wrap').forEach(function (wrap) {
      var timer = null;
      // T-1282: the scroller changes with width (frame-body ↔ app-shell), so listen in the capture phase for whichever one scrolls.
      document.addEventListener('scroll', function () { clearTimeout(timer); timer = setTimeout(function () { prdSpy(wrap); }, 40); }, true);
      prdSyncDots(wrap);
      var decide = wrap.querySelector('.ol-decide');
      if (decide) prdSetCurrent(wrap, decide.getAttribute('data-go'));
    });
    document.addEventListener('toggle', function (ev) {
      var w = prdWrap(ev.target);
      if (w) prdSyncDots(w);
    }, true);
  }
`
