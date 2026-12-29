import { describe, expect, it } from 'vitest'
import { beats, toProblem, toWire, type Board } from '../../src/lib/api'
import { solve, type Plan } from '../../src/lib/solver'
import { board, fails, k, key, planFor, rpc, send, small, url } from './fixture'

describe('who can see what', () => {
  it('refuses direct table access', async () => {
    for (const t of ['buildings', 'neighbours', 'asks', 'legs', 'bags', 'leg_items', 'houses', 'phones', 'notices']) {
      const r = await fetch(`${url}/rest/${t}?select=*`, { headers: { apikey: key } })
      expect(r.status, t).toBeGreaterThanOrEqual(400)
      const w = await fetch(`${url}/rest/${t}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: '{}' })
      expect(w.status, t).toBeGreaterThanOrEqual(400)
    }
  })

  it('shows the door to the asker and the last carrier only', async () => {
    const s = await small()
    let b = await board(s.code, s.asker)
    expect(b.bags.map(x => x.door)).toEqual(['6B', '6B'])
    expect(await send(b, toWire(planFor(b)))).toBe('ok')
    b = await board(s.code, s.opener)
    const last = b.legs.find(l => l.to === 6)!
    for (const n of b.neighbours) {
      const seen = await board(s.code, s.keys[n.name as 'Ana'])
      expect(seen.bags.every(x => x.door === (n.id === last.who ? '6B' : null) && x.note === (n.id === last.who ? 'Ring twice' : null)), n.name).toBe(true)
    }
    expect((await board(s.code, k())).bags.every(x => x.door === null && x.who === null && x.ask === null)).toBe(true)
  })

  it('sends almost nothing when nothing changed', async () => {
    const s = await small()
    const b = await board(s.code, s.asker)
    const again = await rpc<Board>('get_board', { p_code: s.code, p_key: s.asker, p_since: b.version })
    expect(Object.keys(again).sort()).toEqual(['now', 'version'])
  })
})

describe('the database checks every plan', () => {
  it('refuses plans that break a rule, and says which', async () => {
    const s = await small()
    const b = await board(s.code, s.asker)
    const id = (n: string) => b.neighbours.find(x => x.name === n)!.id
    const [x, y] = b.bags.map(g => g.id)
    const both = (from: number, to: number) => [{ bag: x, from, to }, { bag: y, from, to }]
    const good = [
      { carrier: id('Ana'), from: 1, to: 3, items: both(1, 3) },
      { carrier: id('Bo'), from: 3, to: 5, items: both(3, 5) },
      { carrier: id('Cy'), from: 5, to: 6, items: both(5, 6) },
    ]
    const swap = (i: number, leg: object) => good.map((l, n) => (n === i ? { ...l, ...leg } : l))
    expect(await send({ ...b, version: b.version - 1 }, good)).toBe('stale')
    expect(await send(b, [])).toBe('malformed')
    expect(await send(b, swap(0, { carrier: crypto.randomUUID() }))).toBe('carrier')
    expect(await send(b, swap(2, { from: 1 }))).toBe('carrier')                       // five flights, limit three
    expect(await send(b, swap(2, { carrier: id('Bo') }))).toBe('carrier_twice')
    expect(await send(b, swap(0, { items: [{ bag: x, from: 1, to: 2 }, { bag: y, from: 1, to: 3 }] }))).toBe('item')
    expect(await send(b, swap(1, { items: [] }))).toBe('empty_leg')
    expect(await send(b, swap(1, { items: [{ bag: x, from: 3, to: 5 }] }))).toBe('gap')
    expect(await send(b, good.slice(0, 2))).toBe('gap')
    expect(await send(b, good)).toBe('ok')
    const now = await board(s.code, s.asker)
    expect(await send(now, good)).toBe('carrier')              // floor 1 has been called, so that turn is taken
    expect(await send(now, good.slice(1))).toBe('not_better')
    expect(beats(now, { ok: true, plan: { legs: [], busiest: 9, total: 9, proven: true, again: false } })).toBe(false)
  })

  it('counts hands', async () => {
    const s = await small()
    await rpc('join_board', { p_code: s.code, p_key: s.keys.Bo, p_name: 'Bo', p_floor: 4, p_max_flights: 3, p_hands: 1 })
    const b = await board(s.code, s.asker)
    const id = (n: string) => b.neighbours.find(x => x.name === n)!.id
    const all = (from: number, to: number) => b.bags.map(g => ({ bag: g.id, from, to }))
    expect(await send(b, [
      { carrier: id('Ana'), from: 1, to: 3, items: all(1, 3) }, { carrier: id('Bo'), from: 3, to: 5, items: all(3, 5) },
      { carrier: id('Cy'), from: 5, to: 6, items: all(5, 6) }])).toBe('hands')
  })
})

describe('a turn', () => {
  it('belongs to one person, waits for the bags, and can be tapped twice', async () => {
    const s = await small()
    let b = await board(s.code, s.asker)
    await send(b, toWire(planFor(b)))
    b = await board(s.code, s.asker)
    const name = (id: string) => b.neighbours.find(n => n.id === id)!.name as 'Ana'
    const [first, second] = b.legs
    await fails(rpc('pick_up', { p_code: s.code, p_key: s.keys[name(second.who)], p_leg: second.id }), 'not_ready')
    await fails(rpc('pick_up', { p_code: s.code, p_key: k(), p_leg: first.id }), 'not_your_turn')
    const mine = { p_code: s.code, p_key: s.keys[name(first.who)], p_leg: first.id }
    await rpc('pick_up', mine); await rpc('pick_up', mine)
    await fails(rpc('cancel_ask', { p_code: s.code, p_key: s.asker, p_ask: s.ask }), 'already_moving')
    await fails(rpc('join_board', { p_code: s.code, p_key: mine.p_key, p_name: 'X', p_floor: 2, p_max_flights: 2, p_hands: 2 }), 'busy')
    await rpc('drop_off', mine); await rpc('drop_off', mine)
    b = await board(s.code, s.asker)
    expect(b.neighbours.find(n => n.id === first.who)).toMatchObject({ trips: 1, flights: first.flights })
    expect(b.bags.every(g => g.at === first.to)).toBe(true)
    expect(b.legs.find(l => l.id === second.id)!.ready).not.toBeNull()
  })

  it('cannot be passed on early', async () => {
    const s = await small()
    let b = await board(s.code, s.asker)
    await send(b, toWire(planFor(b)))
    b = await board(s.code, s.asker)
    expect(await rpc('pass_turn', { p_code: s.code, p_leg: b.legs[0].id })).toBe(false)
  })
})

describe('promises', () => {
  it('does not take back a turn that was called, or ask someone twice when others can do it', async () => {
    const code = await rpc<string>('open_board', { p_key: k(), p_name: 'Short House', p_floors: 5 }), ana = k(), bo = k(), asker = k()
    const join = (who: string, name: string, floor: number) => rpc('join_board', { p_code: code, p_key: who, p_name: name, p_floor: floor, p_max_flights: 2, p_hands: 2 })
    await join(ana, 'Ana', 3); await join(bo, 'Bo', 5)
    await rpc('ask_for_help', { p_code: code, p_key: asker, p_name: 'Ida', p_floor: 5, p_door: '5B', p_bags: 1, p_note: '' })
    let b = await board(code, ana)
    expect(await send(b, toWire(planFor(b)))).toBe('ok')
    b = await board(code, ana)
    const [first, second] = b.legs, bag = b.bags[0].id
    await rpc('pick_up', { p_code: code, p_key: ana, p_leg: first.id }); await rpc('drop_off', { p_code: code, p_key: ana, p_leg: first.id })
    b = await board(code, ana)
    expect(b.legs.find(l => l.id === second.id)!.ready).not.toBeNull()
    // Flatter on paper: one flight each. But it calls Ana back and moves the turn Bo was promised.
    expect(await send(b, [{ carrier: first.who, from: 3, to: 4, items: [{ bag, from: 3, to: 4 }] }, { carrier: second.who, from: 4, to: 5, items: [{ bag, from: 4, to: 5 }] }])).toBe('carrier')
    expect(beats(b, solve(toProblem(b).bags, toProblem(b).carriers))).toBe(false)
    await rpc('set_resting', { p_code: code, p_key: bo, p_resting: true })           // Bo can't after all: only Ana is left
    b = await board(code, ana)
    const again = solve(toProblem(b).bags, toProblem(b).carriers)
    expect(again.ok && again.plan.again).toBe(true)
    expect(await send(b, toWire((again as { plan: Plan }).plan))).toBe('ok')
  })
})

describe('a whole relay', () => {
  it('gets both bags to floor 14 even when someone does not answer', async () => {
    const me = k()
    const demo = await rpc<{ code: string; keys: { key: string; name: string }[] }>('open_demo', { p_key: me })
    const keyOf = (b: Board, id: string) => demo.keys.find(x => x.name === b.neighbours.find(n => n.id === id)!.name)!.key
    let b = await board(demo.code, me), skipped = false
    for (let i = 0; i < 80 && !b.bags.every(g => g.delivered); i++) {
      const p = toProblem(b), r = solve(p.bags, p.carriers)
      if (p.bags.length) expect(r.ok, 'the relay can always continue').toBe(true)
      if (beats(b, r)) expect(await send(b, toWire(r.plan))).toBe('ok')
      b = await board(demo.code, me)
      const go = b.legs.find(l => l.status === 'planned' && l.ready)
      if (go && !skipped && go.from > 1) {
        // Only the server's clock counts, so wait on that one. (Docker's clock can drift from the host's.)
        const due = Date.parse(go.ready!) + b.patience * 1000
        while (Date.parse((await rpc<Board>('get_board', { p_code: demo.code, p_key: me, p_since: b.version })).now) <= due)
          await new Promise(f => setTimeout(f, 250))
        expect(await rpc('pass_turn', { p_code: demo.code, p_leg: go.id })).toBe(true)
        skipped = true
      } else if (go) {
        const a = { p_code: demo.code, p_key: keyOf(b, go.who), p_leg: go.id }
        await rpc('pick_up', a); await rpc('drop_off', a)
      }
      b = await board(demo.code, me)
    }
    expect(skipped).toBe(true)
    expect(b.bags.map(g => [g.at, g.delivered])).toEqual([[14, true], [14, true]])
    // The limit is per trip. After a no-show somebody may be asked for a second, separate one.
    for (const l of b.legs) expect(l.flights).toBeLessThanOrEqual(b.neighbours.find(n => n.id === l.who)!.max)
  })

  it('has a sweep that anyone may run and that leaves open boards alone', async () => {
    const s = await small()
    expect(await rpc<number>('sweep', {})).toBeGreaterThanOrEqual(0)
    expect((await board(s.code, s.asker)).bags[0].door).toBe('6B')
  })

  it('forgets names and doors when the board closes', async () => {
    const s = await small()
    await fails(rpc('close_board', { p_code: s.code, p_key: s.asker }), 'not_the_opener')
    await rpc('close_board', { p_code: s.code, p_key: s.opener })
    const b = await board(s.code, s.asker)
    expect(b.closed).toBe(true)
    expect(b.bags.every(g => g.who === '-' && g.door === '-' && g.note === '')).toBe(true)
    expect(b.neighbours.every(n => n.name === '-')).toBe(true)
    await fails(rpc('ask_for_help', { p_code: s.code, p_key: s.asker, p_name: 'Ida', p_floor: 6, p_door: '6B', p_bags: 1, p_note: '' }), 'board_closed')
  })
})
