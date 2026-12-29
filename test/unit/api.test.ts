import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { knockFor, makeRpc, withTaps, type Board, type BoardLeg, type Neighbour } from '../../src/lib/api'
import { startSim } from '../../src/lib/sim'

let server: Server | undefined
afterEach(() => { server?.close(); server = undefined })
/** A backend that answers the first calls the way the documentation says a sleeping one does. */
const backend = (sleepy: number, status = 503) => new Promise<{ url: string; calls: () => number }>(ok => {
  let n = 0
  server = createServer((req, res) => {
    req.resume()
    if (++n <= sleepy) { res.writeHead(status, { 'retry-after': '1' }).end('{"message":"waking"}'); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end('"ok"')
  }).listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, calls: () => n }))
})

describe('while a sleeping database wakes', () => {
  it('waits as long as it is asked to, says so on the page, and the tap is not lost', async () => {
    const b = await backend(2), said: boolean[] = [], t = Date.now()
    expect(await makeRpc(b.url, 'k', on => said.push(on))('pick_up', {})).toBe('ok')
    expect(b.calls()).toBe(3); expect(Date.now() - t).toBeGreaterThanOrEqual(2000)
    expect(said).toEqual([true, true, false])
  }, 15_000)
  it('gives up after its patience and calls it no signal, which is what makes a tap worth keeping', async () => {
    const b = await backend(99)
    await expect(makeRpc(b.url, 'k', () => {}, 1200)('pick_up', {})).rejects.toMatchObject({ code: 'offline' })
  }, 15_000)
  it('does not ask again when the answer is no', async () => {
    const b = await backend(1, 400)
    await expect(makeRpc(b.url, 'k')('pick_up', {})).rejects.toMatchObject({ code: 'waking' })
    expect(b.calls()).toBe(1)
  })
})

describe('a phone without signal', () => {
  it('shows its own taps at once, on its own board only', () => {
    const b = { ...startSim(), code: 'ABC234' }, leg = b.legs[0].id
    const up = withTaps(b, [{ fn: 'pick_up', args: { p_code: 'ABC234', p_leg: leg } }])
    expect(up.legs[0].status).toBe('climbing')
    const down = withTaps(up, [{ fn: 'drop_off', args: { p_code: 'ABC234', p_leg: leg } }]), done = down.legs[0]
    expect(done.status).toBe('done')
    for (const i of done.items) expect(down.bags.find(g => g.id === i.bag)).toMatchObject({ at: i.to, leg: null })
    expect(down.neighbours.find(n => n.id === done.who)).toMatchObject({ trips: 1, flights: done.flights })
    expect(withTaps(b, [{ fn: 'pick_up', args: { p_code: 'OTHER2', p_leg: leg } }])).toEqual(b)
  })
})

describe('who to knock for', () => {
  const who = (id: string, over: Partial<Neighbour> = {}): Neighbour => ({ id, name: id, floor: 3, max: 2, hands: 2, resting: false, trips: 0, flights: 0, buzz: false, ...over })
  const leg = (id: string, person: string, from: number, status: BoardLeg['status']): BoardLeg => ({ id, who: person, from, to: from + 2, flights: 2, status, ready: '2026-01-01', items: [{ bag: 'A', from, to: from + 2 }] })
  const at = (next: Partial<Neighbour>, mine: string[]): Board => ({ ...startSim(), demo: false, mine, neighbours: [who('Ana'), who('Bo', next)], legs: [leg('1', 'Ana', 1, 'done'), leg('2', 'Bo', 3, 'planned')] })
  it('tells the person who just put the bags down, and nobody else', () => {
    expect(knockFor(at({}, ['Ana']))).toMatchObject({ who: { id: 'Bo' }, first: false })
    expect(knockFor(at({}, ['Cy']))).toBeNull()
  })
  it('leaves people alone whose phone will buzz', () => { expect(knockFor(at({ buzz: true }, ['Ana']))).toBeNull() })
})
