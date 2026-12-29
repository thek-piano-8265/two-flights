import type { Bag, Carrier, Plan, Result } from './solver'
import type { Words } from './words'

/** One neighbour as the board shows them. */
export interface Neighbour {
  id: string; name: string; floor: number; max: number; hands: number
  resting: boolean; trips: number; flights: number
  /** Signed up on somebody else's phone. */
  noPhone?: boolean
  /** Has a phone that can be woken. */
  buzz?: boolean
}
export interface BoardBag {
  id: string; label: string; at: number; dest: number; leg: string | null
  delivered: boolean; received: boolean; mine: boolean; ask: string | null
  who: string | null; door: string | null; note: string | null
}
export interface BoardLeg {
  id: string; who: string; from: number; to: number; flights: number
  status: 'planned' | 'climbing' | 'done'; ready: string | null
  items: { bag: string; from: number; to: number }[]
}
export interface Board {
  version: number; now: string; code: string; name: string; floors: number; demo: boolean
  patience: number; closed: boolean; opener: boolean; me: string | null
  /** The sticker this board was opened from. */
  house?: string | null
  /** Me, then anyone I signed up who has no phone, in the order this phone keeps them. */
  mine?: (string | null)[]
  /** A call that should have gone out has not. Whoever sees this rings the bell again. */
  owed?: boolean
  neighbours: Neighbour[]; bags: BoardBag[]; legs: BoardLeg[]
}

export class ApiError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

export const say = (e: unknown, t: Words) => {
  const m = e instanceof ApiError ? t[e.code as keyof Words] : undefined
  return typeof m === 'string' ? m : t.wrong
}

export type Rpc = <T = void>(fn: string, args: Record<string, unknown>) => Promise<T>

const sleep = (ms: number) => new Promise(f => setTimeout(f, ms))

/**
 * Calls one Postgres function through the Amplify Data API. Every write is safe to send twice.
 * On the free plan the backend sleeps after five quiet minutes. While it wakes, the Data API may answer
 * 503 with Retry-After, so this waits and asks again, and tells the page so it can say what is going on.
 */
export function makeRpc(url: string, key: string, onWaking: (waking: boolean) => void = () => {}, patience = 45_000): Rpc {
  return async <T,>(fn: string, args: Record<string, unknown>) => {
    const until = Date.now() + patience
    for (let n = 0; ; n++) {
      let res: Response
      try {
        res = await fetch(`${url}/rest/rpc/${fn}`, {
          method: 'POST',
          headers: { apikey: key, 'content-type': 'application/json' },
          body: JSON.stringify(args),
          signal: AbortSignal.timeout(20_000),
        })
      } catch { throw new ApiError('offline') }
      if ((res.status === 503 || res.status === 504 || res.status === 429) && Date.now() < until) {
        if (res.status !== 429) onWaking(true)
        const asked = Number(res.headers.get('retry-after'))
        await sleep((asked > 0 ? Math.min(asked, 10) * 1000 : Math.min(500 * 2 ** n, 4000)) + Math.random() * 500)
        continue
      }
      onWaking(false)
      const text = await res.text()
      if (!res.ok) {
        let code = `http_${res.status}`
        try { code = JSON.parse(text).message ?? code } catch { /* not JSON */ }
        throw new ApiError(res.status >= 500 && res.status < 505 ? 'offline' : code)
      }
      return (text ? JSON.parse(text) : undefined) as T
    }
  }
}

/** A turn that has been called is a promise. No better plan may take it back. */
export const called = (l: BoardLeg) => l.status === 'climbing' || (l.status === 'planned' && l.ready !== null)

/** What the solver needs to know: where each open bag is or is about to be, and who is free. */
export function toProblem(b: Board): { bags: Bag[]; carriers: Carrier[] } {
  const turns = b.legs.filter(called), away = new Set(turns.map(l => l.who))
  const open = new Set(b.bags.filter(g => !g.delivered).map(g => g.id))
  const again = new Set(b.legs.filter(l => l.status === 'done' && l.items.some(i => open.has(i.bag))).map(l => l.who))
  return {
    bags: b.bags.filter(g => !g.delivered).map(g => ({
      id: g.id, dest: g.dest,
      at: turns.flatMap(l => l.items).find(i => i.bag === g.id)?.to ?? g.at,
    })).filter(g => g.at < g.dest),
    carriers: b.neighbours.filter(n => !n.resting && !away.has(n.id))
      .map(n => ({ id: n.id, floor: n.floor, maxFlights: n.max, hands: n.hands, done: n.flights, again: again.has(n.id) })),
  }
}

/** Would this plan replace the one on the wall? Same rule as the database, so we do not ask in vain. */
export function beats(b: Board, r: Result): r is { ok: true; plan: Plan } {
  if (!r.ok || r.plan.legs.length === 0) return false
  const old = b.legs.filter(l => l.status === 'planned' && !called(l))
  if (old.length === 0) return true
  const covered = (id: string, g: number) => old.some(l => l.items.some(i => i.bag === id && i.from <= g && i.to > g))
  const { bags, carriers } = toProblem(b)
  for (const bag of bags) for (let g = bag.at; g < bag.dest; g++) if (!covered(bag.id, g)) return true
  const score = [+old.some(l => carriers.find(c => c.id === l.who)?.again), Math.max(...old.map(l => l.flights)), old.reduce((s, l) => s + l.flights, 0)]
  const ours = [+r.plan.again, r.plan.busiest, r.plan.total]
  const i = ours.findIndex((x, n) => x !== score[n])
  return i >= 0 && ours[i] < score[i]
}

export const toWire = (p: Plan) => p.legs.map(l => ({ carrier: l.carrier, from: l.from, to: l.to, items: l.items }))

/** The board as it will be once this phone's unsent taps arrive, so a person without signal can carry on. */
export function withTaps(b: Board, taps: { fn: string; args: Record<string, unknown> }[]): Board {
  let out = b
  for (const { fn, args } of taps) {
    if (args.p_code !== b.code) continue
    const status = fn === 'pick_up' ? 'climbing' : fn === 'drop_off' ? 'done' : null
    const leg = out.legs.find(l => l.id === args.p_leg && l.status !== 'done')
    if (!status || !leg) continue
    out = { ...out, legs: out.legs.map(l => (l === leg ? { ...l, status } : l)) }
    if (status === 'done') out = {
      ...out,
      bags: out.bags.map(b => { const i = leg.items.find(x => x.bag === b.id); return i ? { ...b, at: i.to, leg: null, delivered: i.to === b.dest } : b }),
      neighbours: out.neighbours.map(n => (n.id === leg.who ? { ...n, trips: n.trips + 1, flights: n.flights + leg.flights } : n)),
    }
  }
  return out
}

/**
 * Who should be knocked for: the next person whose bags are waiting, if no phone will tell them.
 * The one to do it is standing right there, having just put the bags down. The first person of a relay has
 * nobody before them, so whoever asked is told. They may not manage the stairs, so they get other words.
 */
export function knockFor(b: Board): { who: Neighbour; first: boolean } | null {
  const mine: (string | null)[] = b.mine ?? []
  for (const l of b.legs) {
    if (l.status !== 'planned' || !l.ready || mine.includes(l.who)) continue
    const who = b.neighbours.find(n => n.id === l.who)
    if (!who || who.buzz) continue
    const brought = b.legs.some(d => d.status === 'done' && mine.includes(d.who) && d.items.some(i => i.to === l.from && l.items.some(x => x.bag === i.bag)))
    if (brought) return { who, first: false }
    if (l.from === 1 && b.bags.some(g => g.mine && l.items.some(x => x.bag === g.id))) return { who, first: true }
  }
  return null
}

/** People who skip the name field are stored as "Floor 7" and shown that way in the reader's language. */
export const unnamed = (n: Neighbour) => n.name === `Floor ${n.floor}`
export const nameOf = (n: Neighbour | undefined, t: Words) => (!n ? t.someone : unnamed(n) ? t.floorName(n.floor) : n.name)
