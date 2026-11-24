// viewer/lib/lane-graph.mjs — T-1571 (T-1520 V1, option A): the pure shaping behind the dependency
// screen. No rendering, no I/O, NO graph computation: the critical path and each ticket's open deps
// come from the schedule (`prdt_lanes.compute_schedule`, carried by collect.mjs `schedule`), the lane
// and bundle order from `compute_lanes` (T-1545). This module only groups them: bundle nodes per lane,
// a wait = a schedule row's `waits_on` dep that sits in another lane, the schedule's path mapped to bundles.

const BESTEFFORT = 'besteffort'

/**
 * @param {{lanes?: object[], schedule?: {critical_path?: string[], rows?: {id:string, waits_on?:string[]}[]}}} input
 */
export function buildLaneGraph({ lanes = [], schedule = {} } = {}) {
  const nodes = lanes.map((l) => ({
    name: l.name,
    lane_no: Number.isInteger(l.lane_no) ? l.lane_no : null,
    lane_pos: Number.isInteger(l.lane_pos) ? l.lane_pos : null,
    lane_record: l.lane_record || null,
    lane_name: typeof l.lane_name === 'string' && l.lane_name ? l.lane_name : null,
    gate: typeof l.gate_ticket === 'string' && l.gate_ticket ? l.gate_ticket : null,
    current: l.current === true,
    finished: l.finished === true,
    besteffort: l.besteffort === true,
    done: l.done || 0,
    total: l.total || 0,
    tickets: l.tickets || [],
  }))
  const hasLanes = nodes.some((n) => n.lane_no !== null)

  const byLane = new Map()
  const besteffort = []
  for (const n of nodes) {
    if (n.lane_no === null) {
      if (n.besteffort) besteffort.push(n)
      else byLane.set(`b:${n.name}`, { no: null, record: null, bundles: [n] })
      continue
    }
    if (!byLane.has(n.lane_no)) byLane.set(n.lane_no, { no: n.lane_no, record: n.lane_record, name: n.lane_name, bundles: [] })
    byLane.get(n.lane_no).bundles.push(n)
  }
  const laneList = [...byLane.values()]
  for (const l of laneList) l.bundles.sort((a, b) => (a.lane_pos ?? 0) - (b.lane_pos ?? 0))
  laneList.sort((a, b) => (a.no ?? Infinity) - (b.no ?? Infinity))

  // ticket id → its bundle and lane key (a 자투리 is one lane of its own)
  const home = new Map()
  for (const n of nodes) {
    const laneKey = n.lane_no !== null ? n.lane_no : n.besteffort ? BESTEFFORT : `b:${n.name}`
    for (const id of n.tickets) if (!home.has(id)) home.set(id, { bundle: n.name, laneKey })
  }

  // schedule rows are already ordered; their `waits_on` are open deps (the schedule's own scope)
  const waits = []
  for (const row of schedule.rows || []) {
    const mine = home.get(row.id)
    if (!mine) continue
    for (const d of row.waits_on || []) {
      const theirs = home.get(d)
      if (theirs && theirs.laneKey !== mine.laneKey) waits.push({ ticket: row.id, bundle: mine.bundle, dep: d, depBundle: theirs.bundle })
    }
  }

  const criticalPath = (schedule.critical_path || []).map((id) => ({ id, bundle: home.get(id)?.bundle ?? null }))
  return { hasLanes, lanes: laneList, besteffort, waits, criticalPath }
}
