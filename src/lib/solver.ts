/**
 * The stair relay solver.
 *
 * A building is a line of floors. A "gap" g is the flight of stairs between
 * floor g and floor g+1. Each bag has to cross every gap between where it is
 * and the door it belongs to. Each neighbour makes one trip and covers one
 * unbroken stretch of stairs, carrying at most `hands` bags at any moment.
 *
 * What a trip costs the person is not the length of the stretch they carry.
 * They leave their own door, walk to the pickup, climb, and walk home. The
 * flights they climb equal the span of stairs they touch:
 *
 *     climb = max(home, to) - min(home, from)
 *
 * We minimise the climb of the busiest neighbour first, and the total climb
 * second. The first answer is exact unless `proven` is false. Somebody who has
 * already carried these bags is asked again only if nobody else can do it.
 */
export interface Carrier { id: string; floor: number; maxFlights: number; hands: number; done?: number; again?: boolean }
export interface Bag { id: string; at: number; dest: number }
export interface LegItem { bag: string; from: number; to: number }
export interface Leg { carrier: string; from: number; to: number; flights: number; items: LegItem[] }
export interface Plan { legs: Leg[]; busiest: number; total: number; proven: boolean; again: boolean }
export type Result =
  | { ok: true; plan: Plan }
  | { ok: false; brokenAt: number; knock: number[] }

interface Span { c: Carrier; from: number; to: number }

const NODE_LIMIT = 30_000

export const climb = (home: number, from: number, to: number) => Math.max(home, to) - Math.min(home, from)

/** Highest floor `c` can reach when picking up on floor g with a limit of `cap` flights, or g if they cannot help. */
function reach(c: Carrier, g: number, cap: number): number {
  const limit = Math.min(cap, c.maxFlights)
  const top = Math.min(c.floor, g) + limit
  return c.floor - g > limit || top <= g ? g : top
}

/** How many bags cross each gap. demand[g] is the flight from g to g+1. */
export function demandOf(bags: Bag[]): number[] {
  const top = bags.reduce((m, b) => Math.max(m, b.dest), 1)
  const demand = new Array<number>(top).fill(0)
  for (const b of bags) for (let g = b.at; g < b.dest; g++) demand[g]++
  return demand
}

/** Cheapest cap that could possibly work: every gap needs enough hands near it. */
function lowerBound(demand: number[], carriers: Carrier[], ceiling: number): number {
  for (let cap = 1; cap <= ceiling; cap++) {
    const fits = demand.every((need, g) =>
      need === 0 || carriers.reduce((s, c) => s + (reach(c, g, cap) > g ? c.hands : 0), 0) >= need)
    if (fits) return cap
  }
  return ceiling + 1
}

/**
 * Cover every gap using each carrier at most once, nobody climbing more than `cap`.
 *
 * Walk up from the lowest gap that is short of hands. Someone unused has to
 * cover it. Starting lower helps nobody, stopping early helps nobody, and of
 * two people with the same hands and the same reach the one who lives lower is
 * never more useful later on. So the only real choice is which kind of person.
 */
function cover(demand: number[], carriers: Carrier[], cap: number, budget: { nodes: number }, want: number): Span[][] {
  const top = demand.length
  const found: Span[][] = []
  const dead = new Set<string>()
  const used = new Array<boolean>(carriers.length).fill(false)
  const hands = new Array<number>(top + 1).fill(0)
  const picked: Span[] = []

  const go = (start: number): boolean => {
    let g = start
    while (g < top && hands[g] >= demand[g]) g++
    if (g >= top) { found.push(picked.slice()); return true }
    if (budget.nodes-- <= 0) return false
    const key = g + '|' + hands.slice(g).join(',') + '|' + used.map(u => (u ? 1 : 0)).join('')
    if (dead.has(key)) return false

    const kinds = new Map<string, { i: number; to: number }>()
    carriers.forEach((c, i) => {
      if (used[i]) return
      const to = Math.min(top, reach(c, g, cap))
      if (to <= g) return
      const kind = `${c.hands}/${reach(c, g, cap)}/${Math.min(cap, c.maxFlights)}`
      const rival = kinds.get(kind)
      if (!rival) { kinds.set(kind, { i, to }); return }
      const r = carriers[rival.i]
      if (c.floor < r.floor || (c.floor === r.floor && (c.done ?? 0) < (r.done ?? 0))) kinds.set(kind, { i, to })
    })
    const options = [...kinds.values()].sort((a, b) =>
      b.to - a.to || carriers[b.i].hands - carriers[a.i].hands || carriers[a.i].floor - carriers[b.i].floor)

    let any = false
    for (const { i, to } of options) {
      used[i] = true
      picked.push({ c: carriers[i], from: g, to })
      for (let k = g; k < to; k++) hands[k] += carriers[i].hands
      any = go(g) || any
      for (let k = g; k < to; k++) hands[k] -= carriers[i].hands
      picked.pop()
      used[i] = false
      if (found.length >= want || budget.nodes <= 0) return any
    }
    if (!any) dead.add(key)
    return any
  }
  go(0)
  return found
}

/** Take back stairs nobody needs, dearest climbs first. */
function trim(spans: Span[], demand: number[]): Span[] {
  const hands = new Array<number>(demand.length + 1).fill(0)
  const out = spans.map(s => ({ ...s }))
  for (const s of out) for (let g = s.from; g < s.to; g++) hands[g] += s.c.hands
  const spare = (g: number, s: Span) => hands[g] - s.c.hands >= (demand[g] ?? 0)
  out.sort((a, b) => climb(b.c.floor, b.from, b.to) - climb(a.c.floor, a.from, a.to))
  for (const s of out) {
    while (s.to > s.from && spare(s.to - 1, s)) hands[--s.to] -= s.c.hands
    while (s.to > s.from && spare(s.from, s)) hands[s.from++] -= s.c.hands
  }
  return out.filter(s => s.to > s.from)
}

const costOf = (spans: Span[]) => {
  const flights = spans.map(s => climb(s.c.floor, s.from, s.to))
  return { busiest: Math.max(0, ...flights), total: flights.reduce((a, b) => a + b, 0) }
}

/**
 * Hand each bag to a person at every gap. A bag stays with the person holding
 * it until they stop, so it changes hands as rarely as the cover allows.
 */
function assign(spans: Span[], bags: Bag[], top: number): Leg[] {
  const items = new Map<Span, LegItem[]>(spans.map(s => [s, []]))
  const holder = new Map<string, { span: Span; item: LegItem }>()
  for (let g = 1; g < top; g++) {
    const load = new Map<Span, number>()
    const waiting: Bag[] = []
    for (const b of bags) {
      if (g < b.at || g >= b.dest) { holder.delete(b.id); continue }
      const h = holder.get(b.id)
      if (h && h.span.to > g) { h.item.to = g + 1; load.set(h.span, (load.get(h.span) ?? 0) + 1) }
      else { holder.delete(b.id); waiting.push(b) }
    }
    waiting.sort((a, b) => b.dest - a.dest)
    for (const b of waiting) {
      const span = spans
        .filter(s => s.from <= g && s.to > g && (load.get(s) ?? 0) < s.c.hands)
        .sort((a, b) => b.to - a.to || (load.get(b) ?? 0) - (load.get(a) ?? 0))[0]
      if (!span) throw new Error(`no free hands at gap ${g}`)
      const item = { bag: b.id, from: g, to: g + 1 }
      items.get(span)!.push(item)
      holder.set(b.id, { span, item })
      load.set(span, (load.get(span) ?? 0) + 1)
    }
  }
  return spans
    .map(s => ({ s, list: items.get(s)! }))
    .filter(x => x.list.length > 0)
    .map(({ s, list }) => {
      const from = Math.min(...list.map(i => i.from))
      const to = Math.max(...list.map(i => i.to))
      return { carrier: s.c.id, from, to, flights: climb(s.c.floor, from, to), items: list }
    })
    .sort((a, b) => a.to - b.to || a.from - b.from)
}

export function solve(bags: Bag[], carriers: Carrier[]): Result {
  const fresh = carriers.filter(c => !c.again)
  if (fresh.length < carriers.length) {
    const first = relay(bags, fresh)
    if (first.ok) return first
  }
  return relay(bags, carriers)
}

function relay(bags: Bag[], carriers: Carrier[]): Result {
  const moving = bags.filter(b => b.at < b.dest)
  if (moving.length === 0) return { ok: true, plan: { legs: [], busiest: 0, total: 0, proven: true, again: false } }
  const demand = demandOf(moving)
  const ceiling = carriers.reduce((m, c) => Math.max(m, c.maxFlights), 0)

  let proven = true
  for (let cap = lowerBound(demand, carriers, ceiling); cap <= ceiling; cap++) {
    const budget = { nodes: NODE_LIMIT }
    const covers = cover(demand, carriers, cap, budget, 60)
    if (covers.length === 0) { if (budget.nodes <= 0) proven = false; continue }
    const best = covers.map(c => trim(c, demand))
      .map(spans => ({ spans, ...costOf(spans) }))
      .sort((a, b) => a.busiest - b.busiest || a.total - b.total || a.spans.length - b.spans.length)[0]
    const legs = assign(best.spans, moving, demand.length)
    const flights = legs.map(l => l.flights)
    return { ok: true, plan: { legs, busiest: Math.max(...flights), total: flights.reduce((a, b) => a + b, 0), proven, again: best.spans.some(s => s.c.again) } }
  }
  return { ok: false, ...whoToAsk(demand, carriers) }
}

/** The chain is broken. Find the first missing flight, and doors that would complete it. */
function whoToAsk(demand: number[], carriers: Carrier[]): { brokenAt: number; knock: number[] } {
  const top = demand.length
  const pool = carriers.slice()
  const knock: number[] = []
  let brokenAt = 0
  for (let round = 0; round < 40; round++) {
    const ceiling = pool.reduce((m, c) => Math.max(m, c.maxFlights), 0)
    if (ceiling > 0 && cover(demand, pool, ceiling, { nodes: 4000 }, 1).length > 0) break
    const g = firstShortGap(demand, pool, ceiling)
    if (round === 0) brokenAt = g
    const floor = Math.min(top, g + 2)
    knock.push(floor)
    pool.push({ id: `ask-${round}`, floor, maxFlights: 2, hands: 2 })
  }
  return { brokenAt, knock }
}

/** Push the chain up as far as it will go, always taking the longest reach, and report where it stops. */
function firstShortGap(demand: number[], carriers: Carrier[], cap: number): number {
  const left = carriers.slice()
  const hands = new Array<number>(demand.length + 1).fill(0)
  for (let g = 1; g < demand.length; g++) {
    while (hands[g] < demand[g]) {
      let pick = -1
      for (let i = 0; i < left.length; i++) {
        if (reach(left[i], g, cap) <= g) continue
        if (pick < 0 || reach(left[i], g, cap) > reach(left[pick], g, cap) ||
          (reach(left[i], g, cap) === reach(left[pick], g, cap) && left[i].floor < left[pick].floor)) pick = i
      }
      if (pick < 0) return g
      const [c] = left.splice(pick, 1)
      for (let k = g; k < Math.min(demand.length, reach(c, g, cap)); k++) hands[k] += c.hands
    }
  }
  return demand.length - 1
}
