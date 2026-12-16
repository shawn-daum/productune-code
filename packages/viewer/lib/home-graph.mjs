// viewer/lib/home-graph.mjs — the pure logic behind Home 「현재 버전」 (T-881,
// design T-796 / T-865). No markup and no user-visible string lives here: the
// functions return numbers, ids and class keys, and render.mjs draws them with
// the labels from labels.mjs.
//
// What this answers, from the current version's ticket frontmatter alone:
//   - which stage segment each ticket sits in (stage bar)
//   - which tickets are the 메인 패스 (the open tickets that lead to the gate
//     ticket) and which is the 크리티컬 패스 (the longest dependency chain)
//   - the decision / user-task wait lists

import { decisionAnswer } from './decision-answer.mjs'

export const HOME_STAGES = ['define', 'build', 'ship', 'retro']

// PRD v1.12 §home-progress: 설계 · 결정 티켓은 define, 배포와 배포 전 점검 ·
// 배포 뒤 확인(qa · ops)은 ship, 구현(and any other type) 은 build; retro 는
// 티켓이 없다. The type rule is the fallback of `stageOfTicket` (T-1384).
const DEFINE_TYPES = new Set(['design', 'decision'])
const SHIP_TYPES = new Set(['qa', 'ops'])

export function stageOfTicketType(type) {
  if (DEFINE_TYPES.has(type)) return 'define'
  if (SHIP_TYPES.has(type)) return 'ship'
  return 'build'
}

// T-1384 (decision T-1385 = A): a ticket counts in the stage it was created in — its own
// `stage:` (written by `prdt tickets new`), else the stage po-state held on its `created`
// day (`history` = prdt_lanes.stage_history: [[YYYY-MM-DD, stage], …] oldest-first, a
// same-day change wins), else the type rule. JS twin of prdt_lanes.ticket_stage — the
// statusline's rule (parity test: type-to-stage-parity).
const COUNTED_STAGES = new Set(['define', 'build', 'ship'])

function dayOf(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(typeof v === 'string' ? v.trim() : '')
  return m ? m[1] : ''
}

export function stageOfTicket(fm, history = []) {
  const own = fm && fm.stage
  const order = ['define', 'build', 'ship']
  const byType = stageOfTicketType(fm && fm.type)
  // T-1386 = B: an explicit key obeys the same floor — never earlier than the type's stage
  if (COUNTED_STAGES.has(own)) return order.indexOf(byType) > order.indexOf(own) ? byType : own
  const day = dayOf(fm && fm.created)
  if (day) {
    let hit = null
    for (const [d, s] of Array.isArray(history) ? history : []) {
      if (d <= day) hit = s
      else break
    }
    if (COUNTED_STAGES.has(hit)) {
      // T-1386 = B: never earlier than the type's stage (define < build < ship)
      return order.indexOf(byType) > order.indexOf(hit) ? byType : hit
    }
  }
  return stageOfTicketType(fm && fm.type)
}

export function ticketNumber(id) {
  const m = /(\d+)\s*$/.exec(String(id || ''))
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}

export function compareTicketIds(a, b) {
  const d = ticketNumber(a) - ticketNumber(b)
  return d !== 0 ? d : String(a).localeCompare(String(b))
}

/** `deps` frontmatter → ids (array, a bare string, or empty/null). */
export function ticketDeps(fm) {
  const raw = fm && fm.deps
  if (Array.isArray(raw)) return raw.map((d) => String(d).trim()).filter(Boolean)
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()]
  return []
}

/**
 * Stage bar segments: `{stage, tickets:[{id, done}]}` for the four stages, each
 * segment listing finished tickets first then open ones, by ticket number.
 * Only open + done tickets are counted (the same set as the statusline's
 * done/total — `versionProgressCounts`).
 */
export function stageSegments(currentTickets, history = []) {
  const counted = currentTickets.filter((t) => t.frontmatter.status === 'open' || t.frontmatter.status === 'done')
  return HOME_STAGES.map((stage) => {
    const inStage = counted.filter((t) => stage !== 'retro' && stageOfTicket(t.frontmatter, history) === stage)
    const mk = (t) => ({ id: t.frontmatter.id, done: t.frontmatter.status === 'done' })
    const done = inStage.filter((t) => t.frontmatter.status === 'done').map(mk).sort((a, b) => compareTicketIds(a.id, b.id))
    const open = inStage.filter((t) => t.frontmatter.status === 'open').map(mk).sort((a, b) => compareTicketIds(a.id, b.id))
    return { stage, tickets: [...done, ...open] }
  })
}

/**
 * The gate (합격선) ticket. T-1359: the first live `lane:` record by ticket number when
 * the version holds one. Otherwise the live current-version ticket whose body names the
 * artifact path the PRD 합격선 row names. Null when the PRD names none or no
 * live ticket carries it — the screen then says the main path is not connected.
 *
 * Only open + done tickets count (a dropped ticket is no gate). Several tickets
 * may merely mention the path (a follow-up, a note); the gate is the one at the
 * end of the longest dependency chain of the version's work — the mention with
 * the most work behind it — so a later ticket with no work behind it never
 * displaces it. Ties fall to the higher ticket number (T-914).
 */
export function findGateTicket(currentTickets, gatePath) {
  const live = currentTickets.filter((t) => t.frontmatter.status === 'open' || t.frontmatter.status === 'done')
  // T-1359: a `lane:` frontmatter record is a gate ticket; with any record, the first by
  // ticket number is the gate and the PRD path is not searched (twin: prdt_lanes `_lane_records`).
  const records = live.filter((t) => typeof t.frontmatter.lane === 'string' && t.frontmatter.lane.trim())
  if (records.length > 0) return records.slice().sort((a, b) => compareTicketIds(a.frontmatter.id, b.frontmatter.id))[0]
  // T-1104: one path, or the As-Is + To-Be spellings of it (a ticket may name either).
  const paths = (Array.isArray(gatePath) ? gatePath : [gatePath]).filter(Boolean)
  if (paths.length === 0) return null
  const hits = live.filter((t) => typeof t.body === 'string' && paths.some((g) => t.body.includes(g)))
  if (hits.length === 0) return null
  const ids = live.map((t) => t.frontmatter.id)
  const preds = new Map(live.map((t) => [t.frontmatter.id, ticketDeps(t.frontmatter)]))
  const { memo } = longestEndingAt(ids, preds)
  return hits
    .slice()
    .sort((a, b) => (memo.get(a.frontmatter.id) || 0) - (memo.get(b.frontmatter.id) || 0) || compareTicketIds(a.frontmatter.id, b.frontmatter.id))
    .pop()
}

/** Longest chain (node count) ending at each id of `ids`, over `preds` (id → ids), cycle-safe. */
function longestEndingAt(ids, preds) {
  const memo = new Map()
  const stack = new Set()
  const best = new Map() // id → chosen predecessor on the longest chain
  const idSet = new Set(ids)
  const walk = (id) => {
    if (memo.has(id)) return memo.get(id)
    if (stack.has(id)) return 0 // a cycle: ignore the edge that closes it
    stack.add(id)
    let len = 1
    let pick = null
    for (const p of (preds.get(id) || []).filter((x) => idSet.has(x)).sort(compareTicketIds)) {
      const l = walk(p) + 1
      if (l > len) {
        len = l
        pick = p
      }
    }
    stack.delete(id)
    memo.set(id, len)
    best.set(id, pick)
    return len
  }
  for (const id of ids) walk(id)
  return { memo, best }
}

/** One longest chain (ids, source first) inside `ids`; `prefer` breaks ties toward those ids. */
function longestChain(ids, preds, prefer = new Set()) {
  if (ids.length === 0) return []
  const { memo, best } = longestEndingAt(ids, preds)
  const ends = [...ids].sort((a, b) => memo.get(b) - memo.get(a) || (prefer.has(b) ? 1 : 0) - (prefer.has(a) ? 1 : 0) || compareTicketIds(a, b))
  const chain = []
  const seen = new Set()
  for (let cur = ends[0]; cur && !seen.has(cur); cur = best.get(cur)) {
    seen.add(cur)
    chain.push(cur)
  }
  return chain.reverse()
}

/**
 * The home graph model.
 *   tickets      current-version tickets (any status), full frontmatter + body
 *   gatePath     the artifact path the PRD 합격선 row names (or '')
 *   riderKey     the `prd_item` key whose tickets are riders
 * Returns `{ connected, nodes, edges, spine:Set, cp:Set, cpIsSpine, empty }`
 * where `nodes` are the open tickets (plus the finished direct dependencies of
 * open tickets that are not on the route), and `edges` run dependency → ticket.
 */
export function buildHomeGraph({ tickets, gatePath = '', riderKey = 'riders' }) {
  const byId = new Map(tickets.map((t) => [t.frontmatter.id, t]))
  const open = tickets.filter((t) => t.frontmatter.status === 'open').map((t) => t.frontmatter.id).sort(compareTicketIds)
  const openSet = new Set(open)
  const preds = new Map(open.map((id) => [id, ticketDeps(byId.get(id).frontmatter).filter((d) => openSet.has(d))]))

  const gate = findGateTicket(tickets, gatePath)
  const gateId = gate ? gate.frontmatter.id : null
  const connected = !!gate && ticketDeps(gate.frontmatter).length > 0

  // 메인 패스: the open tickets the gate transitively waits on (the gate included while open).
  const spine = new Set()
  if (connected) {
    const visit = (id) => {
      if (spine.has(id) || !openSet.has(id)) return
      spine.add(id)
      for (const p of preds.get(id)) visit(p)
    }
    visit(gateId)
  }

  const spineIds = [...spine]
  const spineLen = longestChain(spineIds, preds).length
  const globalChain = longestChain(open, preds, spine)
  // A 메인 패스 at least as long as the longest chain IS the 크리티컬 패스 (the
  // longest chain by definition): the two draw as one route (T-796, 2026-10-01).
  const cpIsSpine = spine.size > 0 && spineLen >= globalChain.length
  const cpChain = cpIsSpine ? longestChain(spineIds, preds) : globalChain
  const cp = new Set(cpChain)
  const route = new Set([...spine, ...cp])

  const drawn = connected && spine.size > 0 ? new Set(open) : new Set(cpChain)
  // Finished direct dependencies of drawn open tickets off the route show as ✓ nodes.
  const doneNodes = new Set()
  if (connected && spine.size > 0) {
    for (const id of open) {
      if (route.has(id)) continue
      for (const d of ticketDeps(byId.get(id).frontmatter)) {
        const dt = byId.get(d)
        if (dt && dt.frontmatter.status === 'done') doneNodes.add(d)
      }
    }
  }
  const all = [...drawn, ...doneNodes]
  const idsDrawn = new Set(all)
  const edges = []
  for (const id of all) {
    for (const d of ticketDeps(byId.get(id).frontmatter)) {
      if (idsDrawn.has(d) && d !== id) edges.push({ from: d, to: id })
    }
  }
  const nodes = all.sort(compareTicketIds).map((id) => {
    const fm = byId.get(id).frontmatter
    const prd = typeof fm.prd_item === 'string' ? fm.prd_item : ''
    const hash = prd.indexOf('#')
    const key = hash === -1 ? '' : prd.slice(hash + 1)
    return {
      id,
      slug: fm.slug || '',
      name: fm.title || fm.slug || '',
      assignee: fm.assignee || '',
      status: fm.status,
      done: fm.status === 'done',
      gate: id === gateId && spine.has(id),
      sp: spine.has(id),
      cp: cp.has(id) && (!cpIsSpine || spine.has(id)),
      rider: key === riderKey && !spine.has(id),
      // a ticket the user must answer or do: an open decision, or `waitsOnUserNow` (assignee: user or an unanswered
      // options fork, T-1491, with every dep closed — T-1583; deps read among this graph's tickets)
      waits: fm.status === 'open' && ((fm.type === 'decision' && !decisionAnswered(byId.get(id).body, fm)) || waitsOnUserNow({ type: fm.type, assignee: fm.assignee, deps: ticketDeps(fm), depOpen: (d) => byId.get(d)?.frontmatter?.status === 'open', optionsWait: () => workTicketWaitsOnOptions(fm.type, byId.get(id).body, fm) })),
    }
  })
  return { connected, nodes, edges, spine, cp, cpIsSpine, empty: open.length === 0 }
}

// ---------- work ticket waiting on options (T-1491) ----------
// JS twin of prdt_lanes.ticket_body_waits_on_options: a body whose `## options` holds a filled option
// row and no user quote in that section's own `### 확인` / `### confirm` slice. T-1832: no longer a work
// ticket's wait — an ask waits through `deps` on its open decision ticket (`workTicketWaitsOnOptions`).
// Quote shapes are the dispatch gate's (`*"…"*`, curly quotes, 「…」), backticked spans ignored.
const OPT_H2_RE = /^##[ \t]+(options|대안)[ \t]*$/i
const CONFIRM_H3_RE = /^###[ \t]+(확인|confirm)([ \t(:,./?-]|$)/i
const SEP_CELL_RE = /^:?-+:?$/
const QUOTE_RE = /\x01[^\x01\x02]*[^ \t\x01\x02][^\x01\x02]*\x02|\x03[^\x03\x04]*[^ \t\x03\x04][^\x03\x04]*\x04/

function lineHoldsUserQuote(line) {
  const l = line
    .replace(/`[^`]*`/g, ' ')
    .replaceAll('*"', '\x01').replaceAll('"*', '\x02').replaceAll('\u201c', '\x01').replaceAll('\u201d', '\x02')
    .replaceAll('\u300c', '\x03').replaceAll('\u300d', '\x04')
  return QUOTE_RE.test(l)
}

// T-1653: the gate's user-started test — `*"…"*` or curly quotes only; 「…」 alone is a PO label.
const STARTED_QUOTE_RE = /\x01[^\x01\x02]*[^ \t\x01\x02][^\x01\x02]*\x02/
function lineHoldsUserStartedQuote(line) {
  const l = line
    .replace(/`[^`]*`/g, ' ')
    .replaceAll('*"', '\x01').replaceAll('"*', '\x02').replaceAll('\u201c', '\x01').replaceAll('\u201d', '\x02')
  return STARTED_QUOTE_RE.test(l)
}

export function ticketBodyWaitsOnOptions(body) {
  let inFence = false, inOptions = false, inConfirm = false, seenSep = false, pending = null, filled = false, quoted = false
  // `pending` = the last table row, not yet known to be a header (a separator right after makes it one)
  const flush = () => { if (pending && seenSep && pending.some(Boolean)) filled = true; pending = null }
  for (const ln of String(body || '').split(/\r?\n/)) {
    if (/^[ \t]*(```|~~~)/.test(ln)) { inFence = !inFence; continue }
    if (inFence) continue
    if (/^##[ \t]/.test(ln)) { flush(); inOptions = OPT_H2_RE.test(ln.trimEnd()); inConfirm = false; seenSep = false; continue }
    if (/^###[ \t]/.test(ln)) { flush(); inConfirm = CONFIRM_H3_RE.test(ln); continue }
    if (ln.startsWith('#')) continue
    if (inOptions && inConfirm && lineHoldsUserQuote(ln)) quoted = true
    if (inOptions && ln.trimStart().startsWith('|')) {
      const cells = ln.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      if (cells.filter(Boolean).every((c) => SEP_CELL_RE.test(c)) && cells.some(Boolean)) { pending = null; seenSep = true; continue }
      flush()
      pending = cells
    } else if (inOptions) flush()
  }
  flush()
  return filled && !quoted
}

// JS twin of prdt_lanes.ticket_body_waits_on_readback (T-1653): a user-started design|impl ticket (a `*"…"*`
// or curly user quote in `## problem` outside its `### 확인` slice — 「…」 alone is a PO label) with no user
// quote (「…」 too) under any `### 확인` slice of the body (T-1734: under `## options` too) yet waits on the
// user's reply to the request read-back.
const READBACK_TICKET_TYPES = new Set(['design', 'impl'])
const PROBLEM_H2_RE = /^##[ \t]+(problem|문제)[ \t]*$/i

function readbackProse(body) {
  let inFence = false, inProblem = false, inConfirm = false, asked = false, answered = false
  for (const ln of String(body || '').split(/\r?\n/)) {
    if (/^[ \t]*(```|~~~)/.test(ln)) { inFence = !inFence; continue }
    if (inFence) continue
    if (/^##[ \t]/.test(ln)) { inProblem = PROBLEM_H2_RE.test(ln.trimEnd()); inConfirm = false; continue }
    if (/^###[ \t]/.test(ln)) { inConfirm = CONFIRM_H3_RE.test(ln); continue }
    if (inConfirm && lineHoldsUserQuote(ln)) answered = true   // T-1734 (T-1460): a 확인 slice under any H2 answers
    else if (inProblem && !inConfirm && lineHoldsUserStartedQuote(ln)) asked = true
  }
  return { asked, answered }
}

// T-1832: JS twin of prdt_lanes.problem_frame — frontmatter `started_by: user` · `problem_confirmed: <YYYY-MM-DD>`
// first (contracts/tickets.md §The frame), a key absent → the caller's prose reading. Parity:
// packages/core/test/scripts/frame-keys.test.ts.
const FRAME_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
/** A real calendar day, YYYY-MM-DD in ASCII digits (prdt_lanes.is_calendar_date): 2026-02-30 · 2026-13-45 → false. */
function isCalendarDate(v) {
  if (!FRAME_DATE_RE.test(v)) return false
  const [y, m, d] = v.split('-').map(Number)
  if (y < 1) return false
  const t = new Date(0)
  t.setUTCFullYear(y, m - 1, d)
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}
function fmScalar(fm, k) {
  const v = fm && Object.prototype.hasOwnProperty.call(fm, k) ? fm[k] : null
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  return typeof v === 'string' ? v.trim().replace(/^['"]|['"]$/g, '').trim() : ''
}
export function problemFrame(fm, proseStarted, proseConfirmed) {
  const keyedStarted = fmScalar(fm, 'started_by') === 'user'
  const keyedConfirmed = isCalendarDate(fmScalar(fm, 'problem_confirmed'))
  return {
    started: keyedStarted || Boolean(proseStarted()),
    confirmed: keyedConfirmed || Boolean(proseConfirmed()),
    keyedStarted,
    keyedConfirmed,
  }
}

/** User-started and its problem definition not yet confirmed: keys first (`fm`), else the body's prose. */
export function ticketBodyWaitsOnReadback(body, fm = null) {
  let memo = null
  const prose = () => (memo ??= readbackProse(body))
  const fr = problemFrame(fm, () => prose().asked, () => prose().answered)
  return fr.started && !fr.confirmed
}

/** An open design|impl ticket whose request read-back awaits the user's confirmation (T-1653; keys first,
 *  T-1832); `body` = the ticket's markdown body, `fm` its frontmatter. An ask with options waits through
 *  `deps` on its open decision ticket (T-1638 · T-1832), never through an option table in this body. */
export function workTicketWaitsOnOptions(type, body, fm = null) {
  return READBACK_TICKET_TYPES.has(type) && typeof body === 'string' && ticketBodyWaitsOnReadback(body, fm)
}

// ---------- waiting on the user now (T-1583) ----------
/**
 * JS twin of prdt_lanes.waits_on_user_now — the ONE rule for the viewer 요청사항 list, the lane
 * `request` blocker, the statusline `req` and the PO's per-turn `[prdt state] req=` (user-confirmed
 * 2026-11-20): an OPEN ticket waits on the user now when it is not a decision, is `assignee: user` or
 * an unanswered options fork (`optionsWait()`, read only when needed, T-1491), and no id in `deps`
 * is still open (`depOpen(id)`). Parity: packages/core/test/scripts/req-waits-on-user-rule.test.ts.
 */
/** JS twin of prdt_lanes.decision_answered (T-1803 · T-1831): the decision's answer keys (`decisionAnswer`), else
 *  `## outcome` holds a line that is not blank and not a bare `### key` scaffold heading. No body → not answered. */
export function decisionAnswered(body, fm = null) {
  return decisionAnswer(fm, body).answered
}

export function waitsOnUserNow({ type, assignee, deps = [], depOpen, optionsWait = () => false }) {
  if (type === 'decision' || deps.some((d) => depOpen(d))) return false
  return assignee === 'user' || Boolean(optionsWait())
}

// ---------- wait lists ----------
/**
 * The decision and user-task wait lists, by the T-849 rule the statusline
 * `dec` / `req` uses: `dec` = every open `type: decision` ticket whose `## outcome` is still empty (T-1803: an answered one stays open for the PO but is not waiting; `row.body` read for decisions), `req` = every
 * open `assignee: user` ticket that is not a decision and whose `deps` name no
 * open ticket (blocked ones are hidden) — across every version
 * directory, not only the current one (backlog is not a version directory).
 * T-1491: `req` also holds an open design|impl|qa ticket whose `## options` waits on the user
 * (`row.body` = its markdown body, read only for those types; a row with no body never waits).
 * `rows` is `[{ bucket, fm, body? }]` for every ticket of every bucket. `allRows`
 * (default `rows`) is the same shape over EVERY release line: a dep that is an
 * open ticket in another line's folder blocks too (T-961, as the statusline's
 * `tid_status` spans all lines).
 */
export function waitLists(rows, allRows = rows) {
  const open = rows.filter((r) => r.bucket !== 'backlog' && r.fm.status === 'open')
  // req = what the user can do NOW: a ticket whose deps still name an open ticket is blocked and hidden.
  const openIds = new Set(allRows.filter((r) => r.bucket !== 'backlog' && r.fm.status === 'open').map((r) => r.fm.id))
  return {
    dec: open.filter((r) => r.fm.type === 'decision' && !decisionAnswered(r.body, r.fm)).map((r) => r.fm).sort((a, b) => compareTicketIds(a.id, b.id)),
    req: open
      .filter((r) => waitsOnUserNow({ type: r.fm.type, assignee: r.fm.assignee, deps: ticketDeps(r.fm), depOpen: (d) => openIds.has(d), optionsWait: () => workTicketWaitsOnOptions(r.fm.type, r.body, r.fm) }))
      .map((r) => r.fm).sort((a, b) => compareTicketIds(a.id, b.id)),
  }
}

/**
 * T-1567 → T-1720 (T-1700 supersedes T-1511 X1): the 「먼저 써 보기」 records of the schedule JSON (`early`, computed
 * once by prdt_lanes.early_slices — never re-derived here) → what the home line draws: the path (install · local ·
 * staging), the ops ticket, each ticket to try with done or not, n/m, and the tried day (`null` while open, '' done
 * without a day). [] when absent. Runs ONCE, in collect.mjs (`scheduleForView`); render.mjs reads its output as is.
 */
const TRY_PATHS = new Set(['install', 'local', 'staging'])
export function earlySlices(schedule) {
  const raw = schedule && Array.isArray(schedule.early) ? schedule.early : []
  return raw
    .filter((e) => e && typeof e.ticket === 'string' && TRY_PATHS.has(e.path))
    .map((e) => {
      const deps = Array.isArray(e.deps) ? e.deps.filter((d) => d && typeof d.id === 'string').map((d) => ({ id: d.id, done: d.status === 'done' })) : []
      return {
        ticket: e.ticket,
        path: e.path,
        deps,
        done: deps.filter((d) => d.done).length,
        total: deps.length,
        tried: typeof e.tried === 'string' ? e.tried : null,
      }
    })
}
