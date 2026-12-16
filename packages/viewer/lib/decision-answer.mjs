// T-1831: JS twin of prdt_lanes.decision_answer — THE decision-answer judgement
// (contracts/tickets.md §type: decision). A decision's answer lives in frontmatter keys the closing
// write sets (`prdt tickets answer`): `answer: [<id>…]` · `answered: <YYYY-MM-DD>` ·
// `answer_quote: "<reply verbatim>"`, plus `recommend: <id>` and `reversed_by: <T-NNN>`. A key that is
// absent falls back to the caller's own prose reading over the body, so a decision closed before the
// keys keeps today's verdict. Parity: packages/core/test/scripts/decision-answer-keys.test.ts.

const has = (fm, k) => !!fm && Object.prototype.hasOwnProperty.call(fm, k)

/** A frontmatter string as `prdt tickets answer` wrote it (`json.dumps`, double-quoted): escapes undone. */
function unescapeQuote(v) {
  const s = v == null ? '' : String(v)
  if (!s.includes('\\')) return s
  try {
    return JSON.parse(`"${s}"`)
  } catch {
    return s
  }
}

function answerIds(v) {
  if (v == null) return []
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  const s = String(v).trim()
  return s ? [s] : []
}

/** T-1803 prose rule: `## outcome` holds a line that is not blank and not a bare `### key` heading. */
export function outcomeProseAnswered(body) {
  let inOutcome = false
  for (const ln of String(body || '').split(/\r?\n/)) {
    if (/^##[ \t]/.test(ln)) inOutcome = /^##[ \t]+outcome[ \t]*$/i.test(ln.trimEnd())
    else if (inOutcome && ln.trim() && !/^###[ \t]/.test(ln)) return true
  }
  return false
}

/**
 * One decision ticket's answer → { keyed, answered, picks, quote, date, recommend, reversedBy }.
 * @param {Record<string, unknown>|null|undefined} fm parsed frontmatter (`parseFrontmatter(...).data`)
 * @param {string} body the markdown body
 * @param {{ proseQuote?: (b:string)=>string|null, prosePicks?: (b:string)=>string[], proseReversed?: (b:string)=>string, proseAnswered?: (b:string)=>boolean }} [prose]
 */
export function decisionAnswer(fm, body, prose = {}) {
  const picks = has(fm, 'answer') ? answerIds(fm.answer) : null
  const quote = has(fm, 'answer_quote') ? unescapeQuote(fm.answer_quote) : null
  const date = has(fm, 'answered') ? String(fm.answered ?? '').trim() : null
  const keyed = picks !== null || quote !== null || date !== null
  const answered = keyed ? Boolean(date) || Boolean(quote) || (picks?.length ?? 0) > 0 : prose.proseAnswered ? Boolean(prose.proseAnswered(body)) : outcomeProseAnswered(body)
  const rev = has(fm, 'reversed_by') ? String(fm.reversed_by ?? '').trim() : null
  return {
    keyed,
    answered,
    picks: picks ?? (prose.prosePicks ? [...(prose.prosePicks(body) ?? [])] : []),
    quote: quote ?? (prose.proseQuote ? prose.proseQuote(body) ?? '' : ''),
    date: date ?? '',
    recommend: has(fm, 'recommend') ? String(fm.recommend ?? '').trim() : '',
    reversedBy: rev ?? (prose.proseReversed ? prose.proseReversed(body) ?? '' : ''),
  }
}
