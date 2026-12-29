// Virtual buildings: "why not just ask in the group chat?"
//   npm run bench            about a minute, same seed, same numbers
//   npm run bench -- 99      another seed
//
// Nobody was measured. The people, floors and reply rates below are made up, and written here so you can change them.
// All ways of getting the bags up are tried on the same building, with the same people answering in the same order.
import { writeFileSync } from 'node:fs'
import { climb, solve, type Bag, type Carrier } from '../src/lib/solver'

const RUNS = 3000, SEED = Number(process.argv[2] ?? 1)

interface Setting {
  name: string
  floors: [number, number]       // storeys in the building
  perFloor: number               // neighbours per floor who see the message or the sign
  reply: number                  // chance that one of them answers
  joins: number                  // of those who would answer a chat, the share who would also scan the sign
  noShow: boolean                // the first person whose turn comes never appears
}
const base: Setting = { name: 'Base case', floors: [6, 20], perFloor: 2, reply: 0.4, joins: 1, noShow: false }
const settings: Setting[] = [
  base,
  { ...base, name: 'First person called never comes', noShow: true },
  { ...base, name: 'Few answer (20%)', reply: 0.2 },
  { ...base, name: 'Many answer (60%)', reply: 0.6 },
  { ...base, name: 'Half of them will not scan a sign', joins: 0.5 },
  { ...base, name: 'Low buildings (4 to 6 floors)', floors: [4, 6] },
]

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** What one way of doing it came to in one building. `climbs` has one number per person who carried. */
interface Outcome { up: boolean; climbs: number[]; over: number; knocks?: number }

interface World { dest: number; bags: Bag[]; people: Carrier[]; scans: boolean[] }

function building(r: () => number, s: Setting): World {
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const floors = int(...s.floors), dest = int(Math.ceil(floors / 2) + 1, floors)      // the door is in the upper half
  const bags = Array.from({ length: int(1, 3) }, (_, i): Bag => ({ id: 'ABC'[i], at: 1, dest }))
  const people: Carrier[] = [], scans: boolean[] = []
  for (let f = 2; f <= floors; f++) for (let n = 0; n < s.perFloor; n++) {
    const p = { floor: f, maxFlights: int(1, 4), hands: int(1, 2) }
    if (r() < s.reply) people.push({ id: `${f}-${n}`, ...p })
  }
  for (let i = people.length - 1; i > 0; i--) { const j = int(0, i); [people[i], people[j]] = [people[j], people[i]] }   // the order they answer in
  for (let i = 0; i < people.length; i++) scans.push(r() < s.joins)
  return { dest, bags, people, scans }
}

/** The person who lives there does it all, two bags a trip. */
const alone = (w: World): Outcome => ({ up: true, climbs: [(w.dest - 1) * Math.ceil(w.bags.length / 2)], over: 0 })

/** The first to answer takes every bag to the door, however far that is and whatever they said they could climb. */
function firstTakesAll(w: World, noShow: boolean): Outcome {
  const p = w.people[noShow ? 1 : 0]
  if (!p) return { up: false, climbs: [], over: 0 }
  const climbs = (w.dest - 1) * Math.ceil(w.bags.length / p.hands) + Math.max(0, p.floor - w.dest)
  return { up: true, climbs: [climbs], over: climbs > p.maxFlights ? 1 : 0 }
}

/**
 * Knocking, the same for both. Two doors a floor. Whoever opens says yes as often as people answer the chat,
 * and can do two flights with two bags. Someone already in the relay is not asked twice.
 */
function doors(w: World, r: () => number, reply: number) {
  const tried = new Map<number, number>(); let n = 0
  return {
    get knocks() { return n },
    on(floors: number[]): Carrier | 'no' | null {
      const floor = floors.find(f => f >= 2 && (tried.get(f) ?? w.people.filter(p => p.floor === f).length) < 2)
      if (floor === undefined || n >= 12) return null
      tried.set(floor, (tried.get(floor) ?? w.people.filter(p => p.floor === floor).length) + 1); n++
      return r() < reply ? { id: `door-${n}`, floor, maxFlights: 2, hands: 2 } : 'no'
    },
  }
}
type Doors = ReturnType<typeof doors>

/** In the order they answered, each takes what they can hold as far as they can, puts it down and asks again. */
function handToHand(w: World, noShow: boolean, d?: Doors): Outcome {
  const at = w.bags.map(b => b.at), left = w.people.slice(), climbs: number[] = []
  let missed = !noShow
  for (;;) {
    if (at.every(f => f === w.dest)) return { up: true, climbs, over: 0, knocks: d?.knocks }
    const low = [...new Set(at.filter(f => f < w.dest))].sort((a, b) => a - b)
    let move: { i: number; from: number; to: number } | null = null
    for (let i = 0; i < left.length && !move; i++) for (const from of low) {
      let to = from
      while (to < w.dest && climb(left[i].floor, from, to + 1) <= left[i].maxFlights) to++
      if (to > from) { move = { i, from, to }; break }
    }
    if (!move) {                                                              // stuck here: try this landing, then the next two up
      const p = d?.on(low.flatMap(f => [f, f + 1, f + 2]))
      if (!p) return { up: false, climbs, over: 0, knocks: d?.knocks }
      if (p !== 'no') left.push(p)
      continue
    }
    const [p] = left.splice(move.i, 1)
    if (!missed) { missed = true; continue }
    let n = p.hands
    for (let b = 0; b < at.length && n > 0; b++) if (at[b] === move.from) { at[b] = move.to; n-- }
    climbs.push(climb(p.floor, move.from, move.to))
  }
}

/** The app's own solver, called again from wherever the bags stand each time a turn is missed. */
function app(w: World, noShow: boolean, d?: Doors): Outcome {
  let people = w.people.filter((_, i) => w.scans[i]), missed = !noShow
  for (;;) {
    const r = solve(w.bags, people)
    if (r.ok && !missed) { missed = true; const gone = r.plan.legs[0].carrier; people = people.filter(p => p.id !== gone); continue }
    if (r.ok) { if (!r.plan.proven) unproven++; return { up: true, climbs: r.plan.legs.map(l => l.flights), over: 0, knocks: d?.knocks } }
    const p = d?.on(r.knock.flatMap(f => [f, f - 1]))                            // the doors the app names, then the floor below each
    if (!p) return { up: false, climbs: [], over: 0, knocks: d?.knocks }
    if (p !== 'no') people = [...people, p]
  }
}
let unproven = 0

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length
const top = (o: Outcome) => Math.max(...o.climbs), sum = (o: Outcome) => o.climbs.reduce((a, b) => a + b, 0)
const pct = (x: number) => Math.round(x * 1000) / 10, one = (x: number) => Math.round(x * 100) / 100

const results = settings.map((s, k) => {
  const r = rng(SEED * 1000 + k), rows: Record<string, Outcome>[] = [], knocked: Record<'hand' | 'app', Outcome>[] = []
  for (let i = 0; i < RUNS; i++) {
    const w = building(r, s)
    rows.push({ alone: alone(w), first: firstTakesAll(w, s.noShow), hand: handToHand(w, s.noShow), app: app(w, s.noShow) })
    knocked.push({ hand: handToHand(w, s.noShow, doors(w, r, s.reply)), app: app(w, s.noShow, doors(w, r, s.reply)) })
  }
  const ways = ['alone', 'first', 'hand', 'app'] as const
  const both = rows.filter(x => ways.every(m => x[m].up))                      // climbs are compared only where every way got the bags up
  const cut = both.map(x => top(x.hand) - top(x.app))
  return {
    setting: s.name, buildings: RUNS, compared: both.length,
    ways: Object.fromEntries(ways.map(m => [m, {
      stuckPct: pct(rows.filter(x => !x[m].up).length / RUNS),
      busiest: one(mean(both.map(x => top(x[m])))), everyone: one(mean(both.map(x => sum(x[m])))), people: one(mean(both.map(x => x[m].climbs.length))),
    }])),
    knocking: Object.fromEntries((['hand', 'app'] as const).map(m => [m, { stuckPct: pct(knocked.filter(x => !x[m].up).length / RUNS), knocks: one(mean(knocked.filter(x => x[m].up).map(x => x[m].knocks!))) }])),
    firstOverLimitPct: pct(rows.filter(x => x.first.over).length / Math.max(1, rows.filter(x => x.first.up).length)),
    appLighterPct: pct(cut.filter(c => c > 0).length / both.length), samePct: pct(cut.filter(c => c === 0).length / both.length), appHeavierPct: pct(cut.filter(c => c < 0).length / both.length),
    handUpAppStuckPct: pct(rows.filter(x => x.hand.up && !x.app.up).length / RUNS), appUpHandStuckPct: pct(rows.filter(x => !x.hand.up && x.app.up).length / RUNS),
  }
})

const label = { alone: 'Carry it all yourself', first: 'Group chat, first to answer takes it all', hand: 'Group chat, passed on in the order people answer', app: 'Two Flights' }
const lines = [`Seed ${SEED}, ${RUNS} virtual buildings per setting. Plans not proven the lightest possible: ${unproven}.`, '']
for (const r of results) {
  lines.push(`### ${r.setting}`, '', `Climbs are averages over the ${r.compared} buildings where every way got the bags up.`, '',
    '| | Bags never got up | Busiest person, flights | All climbing, flights | People |', '|---|---:|---:|---:|---:|')
  for (const [m, v] of Object.entries(r.ways)) lines.push(`| ${label[m as keyof typeof label]} | ${v.stuckPct}% | ${v.busiest} | ${v.everyone} | ${v.people} |`)
  lines.push('', `Against passing by hand, the busiest person climbed less with the app in ${r.appLighterPct}% of buildings, the same in ${r.samePct}%, more in ${r.appHeavierPct}%. `
    + `By hand got up and the app did not: ${r.handUpAppStuckPct}%. The other way round: ${r.appUpHandStuckPct}%. `
    + `Whoever answered first and took it all went past their own limit in ${r.firstOverLimitPct}%.`, '',
    `With knocking when stuck, bags that never got up: ${r.knocking.hand.stuckPct}% by hand (${r.knocking.hand.knocks} knocks on average), ${r.knocking.app.stuckPct}% with the app (${r.knocking.app.knocks} knocks).`, '')
}
console.log(lines.join('\n'))
if (SEED === 1) {
  writeFileSync('bench/results.json', JSON.stringify({ seed: SEED, runs: RUNS, unproven, results }, null, 1) + '\n')
  writeFileSync('bench/RESULTS.md', `# Virtual buildings\n\n${lines.join('\n')}`)
}
