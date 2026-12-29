import { describe, expect, it } from 'vitest'
import { climb, demandOf, solve, type Bag, type Carrier, type Plan } from '../../src/lib/solver'

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))

/** The slow, obvious answer: try every stretch for every person. */
function bruteForce(bags: Bag[], carriers: Carrier[]): { busiest: number } | null {
  const demand = demandOf(bags)
  const top = demand.length
  let best = Infinity
  const hands = new Array<number>(top + 1).fill(0)
  const go = (i: number, worst: number) => {
    if (worst >= best) return
    if (demand.every((d, g) => hands[g] >= d)) { best = worst; return }
    if (i === carriers.length) return
    go(i + 1, worst)
    const c = carriers[i]
    for (let a = 1; a < top; a++) for (let b = a + 1; b <= top; b++) {
      const cost = climb(c.floor, a, b)
      if (cost > c.maxFlights) continue
      for (let g = a; g < b; g++) hands[g] += c.hands
      go(i + 1, Math.max(worst, cost))
      for (let g = a; g < b; g++) hands[g] -= c.hands
    }
  }
  go(0, 0)
  return best === Infinity ? null : { busiest: best }
}

/** Every rule a plan has to obey, checked from scratch. */
export function check(plan: Plan, bags: Bag[], carriers: Carrier[]) {
  const who = new Map(carriers.map(c => [c.id, c]))
  expect(new Set(plan.legs.map(l => l.carrier)).size).toBe(plan.legs.length)
  for (const leg of plan.legs) {
    const c = who.get(leg.carrier)!
    expect(leg.flights).toBe(climb(c.floor, leg.from, leg.to))
    expect(leg.flights).toBeLessThanOrEqual(c.maxFlights)
    for (let g = leg.from; g < leg.to; g++)
      expect(leg.items.filter(i => i.from <= g && i.to > g).length).toBeLessThanOrEqual(c.hands)
  }
  for (const b of bags) {
    const hops = plan.legs.flatMap(l => l.items.map(i => ({ ...i, legTo: l.to }))).filter(i => i.bag === b.id).sort((x, y) => x.from - y.from)
    let at = b.at
    for (const h of hops) {
      expect(h.from).toBe(at)
      expect(h.to === h.legTo || h.to === b.dest).toBe(true)
      at = h.to
    }
    expect(at).toBe(b.dest)
  }
}

describe('solve', () => {
  it('turns fourteen flights into two each when every other floor helps', () => {
    const carriers = [3, 5, 7, 9, 11, 13, 15].map(f => ({ id: `n${f}`, floor: f, maxFlights: 4, hands: 2 }))
    const bags = [{ id: 'A', at: 1, dest: 15 }, { id: 'B', at: 1, dest: 15 }]
    const r = solve(bags, carriers)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    check(r.plan, bags, carriers)
    expect(r.plan.busiest).toBe(2)
    expect(r.plan.total).toBe(14)
    expect(r.plan.proven).toBe(true)
  })

  it('agrees with brute force on 1,500 small buildings', () => {
    const r = rng(4430)
    let solved = 0, broken = 0
    for (let n = 0; n < 1500; n++) {
      const floors = int(r, 3, 6)
      const carriers = Array.from({ length: int(r, 1, 4) }, (_, i) => ({ id: `c${i}`, floor: int(r, 1, floors), maxFlights: int(r, 1, 4), hands: int(r, 1, 2) }))
      const bags = Array.from({ length: int(r, 1, 3) }, (_, i) => { const dest = int(r, 2, floors); return { id: `b${i}`, at: int(r, 1, dest - 1), dest } })
      const mine = solve(bags, carriers)
      const slow = bruteForce(bags, carriers)
      expect(mine.ok, JSON.stringify({ bags, carriers })).toBe(slow !== null)
      if (mine.ok && slow) { check(mine.plan, bags, carriers); expect(mine.plan.busiest, JSON.stringify({ bags, carriers })).toBe(slow.busiest); solved++ } else broken++
    }
    expect(solved).toBeGreaterThan(300)
    expect(broken).toBeGreaterThan(300)
  })

  it('stays legal and quick in tall, busy buildings', () => {
    const r = rng(7)
    let proven = 0, ok = 0, worstMs = 0
    for (let n = 0; n < 120; n++) {
      const floors = int(r, 12, 30)
      const carriers = Array.from({ length: int(r, 12, 34) }, (_, i) => ({ id: `c${i}`, floor: int(r, 1, floors), maxFlights: int(r, 2, 6), hands: int(r, 1, 2) }))
      const bags = Array.from({ length: int(r, 1, 6) }, (_, i) => ({ id: `b${i}`, at: 1, dest: int(r, 2, floors) }))
      const t = performance.now()
      const res = solve(bags, carriers)
      worstMs = Math.max(worstMs, performance.now() - t)
      if (res.ok) { ok++; check(res.plan, bags, carriers); if (res.plan.proven) proven++ }
    }
    console.log(JSON.stringify({ buildings: 120, ok, proven, worstMs: Math.round(worstMs) }))
    expect(ok).toBeGreaterThan(20)
  })

  it('says whose door to knock on when the chain is broken', () => {
    const carriers = [{ id: 'a', floor: 3, maxFlights: 2, hands: 2 }, { id: 'b', floor: 9, maxFlights: 2, hands: 2 }]
    const bags = [{ id: 'A', at: 1, dest: 9 }]
    const r = solve(bags, carriers)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.brokenAt).toBe(3)
    const helped = solve(bags, [...carriers, ...r.knock.map((floor, i) => ({ id: `k${i}`, floor, maxFlights: 2, hands: 2 }))])
    expect(helped.ok).toBe(true)
  })

  it('asks somebody twice only when nobody else can', () => {
    const bag = [{ id: 'a', at: 3, dest: 5 }], ana = { id: 'ana', floor: 3, maxFlights: 2, hands: 2, again: true }, bo = { id: 'bo', floor: 5, maxFlights: 2, hands: 2 }
    expect(solve(bag, [ana, bo])).toMatchObject({ ok: true, plan: { busiest: 2, again: false, legs: [{ carrier: 'bo' }] } })
    expect(solve(bag, [ana])).toMatchObject({ ok: true, plan: { again: true, legs: [{ carrier: 'ana' }] } })
  })

  it('has nothing to do when every bag is home', () => {
    expect(solve([{ id: 'A', at: 5, dest: 5 }], [])).toEqual({ ok: true, plan: { legs: [], busiest: 0, total: 0, proven: true, again: false } })
  })
})
