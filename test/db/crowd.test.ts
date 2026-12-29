import { describe, expect, it } from 'vitest'
import { solve } from '../../src/lib/solver'
import { toProblem, toWire, type Board } from '../../src/lib/api'
import { board, k, rpc, small } from './fixture'

const times = <T>(n: number, f: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => f(i)))

describe('a crowd', () => {
  it('fifty phones join at once, and all fifty send their plan in the same moment', async () => {
    const asker = k(), keys = Array.from({ length: 50 }, k)
    const code = await rpc<string>('open_board', { p_key: asker, p_name: 'Tall House', p_floors: 26 })
    await rpc('ask_for_help', { p_code: code, p_key: asker, p_name: 'Ida', p_floor: 26, p_door: '26A', p_bags: 4, p_note: '' })
    const t0 = performance.now()
    await times(50, i => rpc('join_board', { p_code: code, p_key: keys[i], p_name: `Floor ${1 + (i % 26)}`, p_floor: 1 + (i % 26), p_max_flights: 2 + (i % 3), p_hands: 1 + (i % 2) }))
    const joined = performance.now() - t0
    const seen = await times(50, i => board(code, keys[i]))
    expect(new Set(seen.map(b => b.version)).size).toBe(1)
    const plans = seen.map(b => { const p = toProblem(b), r = solve(p.bags, p.carriers); if (!r.ok) throw new Error('no plan'); return toWire(r.plan) })
    const t1 = performance.now()
    const said = await times(50, i => rpc<string>('propose_plan', { p_code: code, p_version: seen[i].version, p_legs: plans[i] }))
    const sent = performance.now() - t1
    const count = Object.fromEntries([...new Set(said)].map(s => [s, said.filter(x => x === s).length]))
    console.log(JSON.stringify({ phones: 50, joinMs: Math.round(joined), planMs: Math.round(sent), said: count }))
    expect(count.ok).toBe(1)                                                   // one plan on the wall, not fifty
    expect(count.stale).toBe(49)                                               // the others are told the board has moved on
    const b = await board(code, asker)
    expect(b.legs.length).toBe(plans[0].length)
    expect(new Set(b.legs.map(l => l.who)).size).toBe(b.legs.length)
  })
})

describe('the same tap sent more than once', () => {
  it('opens one board, makes one sticker, and one ask', async () => {
    const who = k(), once = crypto.randomUUID()
    const codes = await times(6, () => rpc<string>('open_board', { p_key: who, p_name: 'Test House', p_floors: 6, p_once: once }))
    expect(new Set(codes).size).toBe(1)
    const houses = await times(6, () => rpc<string>('add_house', { p_name: 'Test House', p_floors: 6, p_once: once }))
    expect(new Set(houses).size).toBe(1)
    const ask = crypto.randomUUID()
    const asks = await times(6, () => rpc<string>('ask_for_help', { p_code: codes[0], p_key: who, p_name: 'Ida', p_floor: 6, p_door: '6B', p_bags: 2, p_note: '', p_once: ask }))
    expect(new Set(asks)).toEqual(new Set([ask]))
    expect((await board(codes[0], who)).bags.length).toBe(2)
  })

  it('takes twenty people who scan the sticker at once to one board', async () => {
    const house = await rpc<string>('add_house', { p_name: 'Test House', p_floors: 9, p_once: crypto.randomUUID() })
    expect((await rpc<{ board: string | null }>('get_house', { p_code: house })).board).toBeNull()
    const codes = await times(20, () => rpc<string>('open_house_board', { p_house: house, p_key: k() }))
    expect(new Set(codes).size).toBe(1)
    expect((await rpc<{ board: string }>('get_house', { p_code: house })).board).toBe(codes[0])
  })

  it('counts one trip for five pick-ups and five drop-offs', async () => {
    const s = await small()
    let b: Board = await board(s.code, s.asker)
    const p = toProblem(b), r = solve(p.bags, p.carriers)
    expect(await rpc('propose_plan', { p_code: s.code, p_version: b.version, p_legs: r.ok ? toWire(r.plan) : [] })).toBe('ok')
    b = await board(s.code, s.asker)
    const leg = b.legs[0], who = b.neighbours.find(n => n.id === leg.who)!, a = { p_code: s.code, p_key: s.keys[who.name as 'Ana'], p_leg: leg.id }
    await times(5, () => rpc('pick_up', a)); await times(5, () => rpc('drop_off', a))
    b = await board(s.code, s.asker)
    expect(b.neighbours.find(n => n.id === leg.who)).toMatchObject({ trips: 1, flights: leg.flights })
  })
})
