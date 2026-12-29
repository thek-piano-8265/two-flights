import { called, toProblem, type Board, type BoardLeg } from './api'
import { solve } from './solver'

const people: [string, number, number, number][] = [
  ['Dev', 2, 3, 2], ['Rosa', 3, 2, 2], ['Tomasz', 5, 3, 2], ['Lin', 6, 2, 1], ['Amara', 7, 3, 2],
  ['Jonah', 9, 3, 2], ['Mei', 11, 2, 2], ['Oskar', 12, 4, 1], ['Priya', 13, 3, 2]]

const ready = (b: Board): Board => ({
  ...b, version: b.version + 1,
  legs: b.legs.map(l => l.status === 'planned' && !l.ready && l.items.every(i => { const g = b.bags.find(x => x.id === i.bag)!; return !g.leg && g.at === i.from })
    ? { ...l, ready: b.now } : l),
})

/** Works out the relay from where the bags are now, and keeps every turn that was already called. */
const plan = (b: Board): Board => {
  const p = toProblem(b), r = solve(p.bags, p.carriers), kept = b.legs.filter(l => l.status === 'done' || called(l))
  if (!r.ok) return { ...b, legs: kept }
  return { ...b, legs: [...kept, ...r.plan.legs.map((l, i): BoardLeg => ({ id: `${b.version}-${i}`, who: l.carrier, from: l.from, to: l.to, flights: l.flights, status: 'planned', ready: null, items: l.items }))].sort((x, y) => x.to - y.to || x.from - y.from) }
}

/** The front page replay. Same building as the live demo, same solver, no network. */
export function startSim(): Board {
  const now = new Date(0).toISOString()
  const b: Board = {
    version: 1, now, code: '', name: '40 Harbor Street', floors: 14, demo: true, patience: 6, closed: false, opener: false, me: null,
    neighbours: people.map(([name, floor, max, hands]) => ({ id: name, name, floor, max, hands, resting: false, trips: 0, flights: 0 })),
    bags: ['A', 'B'].map(label => ({ id: label, label, at: 1, dest: 14, leg: null, delivered: false, received: false, mine: false, ask: null, who: null, door: null, note: null })),
    legs: [],
  }
  return ready(plan(b))
}
export const simPick = (b: Board, leg: string): Board => ready({
  ...b, legs: b.legs.map(l => (l.id === leg ? { ...l, status: 'climbing' } : l)),
  bags: b.bags.map(g => (b.legs.find(l => l.id === leg)!.items.some(i => i.bag === g.id) ? { ...g, leg } : g)),
})
export const simDrop = (b: Board, leg: string): Board => ready({
  ...b, legs: b.legs.map(l => (l.id === leg ? { ...l, status: 'done' } : l)),
  bags: b.bags.map(g => { const i = b.legs.find(l => l.id === leg)!.items.find(x => x.bag === g.id); return i ? { ...g, leg: null, at: i.to, delivered: i.to === g.dest } : g }),
})
/** Nobody came. The turn goes, that person rests, and the relay is worked out again from the landing where the bags stand. */
export const simPass = (b: Board, leg: string): Board => {
  const who = b.legs.find(l => l.id === leg)!.who
  return ready(plan({ ...b, version: b.version + 1, neighbours: b.neighbours.map(n => (n.id === who ? { ...n, resting: true } : n)), legs: b.legs.filter(l => l.id !== leg) }))
}
