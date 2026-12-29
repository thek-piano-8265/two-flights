import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { done, sql } from './admin'
import { board, fails, k, key, planFor, rpc, send, small, url } from './fixture'
import { toWire } from '../../src/lib/api'
import type { Outside } from '../../functions/wake/relay'

// The worker's own code and its own database client. Only the push service and the queue are stand-ins,
// so a test can read what a phone would have been sent.
process.env.AMPLIFY_BACKEND_URL ??= url
process.env.AWS_REGION ??= 'us-east-1'; process.env.AWS_ACCESS_KEY_ID ??= 'local'; process.env.AWS_SECRET_ACCESS_KEY ??= 'local'
const { outside } = await import('../../functions/wake/index')
const { look } = await import('../../functions/wake/relay')

beforeAll(() => sql('select 1')); afterAll(done)
/** Three real minutes would make a slow test, so the building's clock is moved on instead. */
const later = (code: string, seconds: number) => {
  const here = `building_id = (select id from public.buildings where code = '${code}')`, ago = `interval '${seconds} seconds'`
  return sql(`update public.legs set ready_at = ready_at - ${ago} where ${here}; update public.notices set due_at = due_at - ${ago} where ${here}; `
    + `update public.buildings set alarm_at = alarm_at - ${ago} where code = '${code}'`)
}

interface Sent { to: string; title: string; body: string; kind: string; cant?: string; lang: string }
function world(status: (to: string) => number = () => 201) {
  const sent: Sent[] = [], alarms: number[] = []
  const o: Outside = {
    rpc: outside.rpc,
    push: async (to, payload) => { const s = status(to.endpoint); if (s < 300) sent.push({ to: to.endpoint, ...JSON.parse(payload) }); return s },
    later: async (_, s) => { alarms.push(s) },
  }
  return { o, sent, alarms }
}
const phone = async (code: string, who: string, name: string, lang = 'en') => {
  const endpoint = `https://fcm.googleapis.com/fcm/send/${name}-${crypto.randomUUID()}`
  await rpc('save_phone', { p_code: code, p_key: who, p_endpoint: endpoint, p_p256dh: 'B'.padEnd(87, 'x'), p_auth: 'a'.padEnd(22, 'x'), p_lang: lang })
  return endpoint
}
const named = (s: Sent) => s.to.split('/').at(-1)!.split('-')[0]

describe('with every screen dark', () => {
  it('plans the relay, wakes the first person, waits, moves the turn on and wakes the next', async () => {
    const s = await small()
    for (const n of ['Ana', 'Bo', 'Cy'] as const) await phone(s.code, s.keys[n], n, n === 'Bo' ? 'es' : 'en')
    await phone(s.code, s.asker, 'Ida')
    const w = world()
    // No page is open from here on: nothing below calls get_board to move the relay along.
    expect(await look(s.code, w.o)).toMatchObject({ planned: true, sent: 1, passed: 0 })
    const first = w.sent[0]
    expect(first).toMatchObject({ kind: 'turn', title: 'Your turn on the stairs' })
    expect(w.alarms.at(-1)).toBeGreaterThan(85); expect(w.alarms.at(-1)).toBeLessThanOrEqual(91)   // half the wait, for the second call
    await later(s.code, 92); await look(s.code, w.o)
    expect(w.sent[1]).toMatchObject({ kind: 'again', to: first.to })
    await later(s.code, 91)
    expect(await look(s.code, w.o)).toMatchObject({ passed: 1, planned: true })
    expect(w.sent.find(x => x.kind === 'passed')?.to).toBe(first.to)
    const second = w.sent.filter(x => x.kind === 'turn')[1]
    expect(second.to).not.toBe(first.to)
    // Anyone can read a lock screen. It says where the bags are, never whose they are.
    for (const x of w.sent) expect(x.title + x.body).not.toMatch(/Ida|6B|Ring twice/)
    console.log(JSON.stringify({ woken: w.sent.map(x => `${named(x)} ${x.kind}`), alarms: w.alarms }))
  })

  it('tells the person who asked when the last bag is at the door', async () => {
    const s = await small(), w = world()
    await phone(s.code, s.asker, 'Ida', 'ko')
    await look(s.code, w.o)
    for (let i = 0; i < 3; i++) {
      const b = await board(s.code, s.asker), l = b.legs.find(x => x.status === 'planned' && x.ready)
      if (!l) break
      const a = { p_code: s.code, p_key: s.keys[b.neighbours.find(n => n.id === l.who)!.name as 'Ana'], p_leg: l.id }
      await rpc('pick_up', a); await rpc('drop_off', a)
      await look(s.code, w.o)
    }
    expect(w.sent.map(x => [x.kind, x.lang])).toEqual([['home', 'ko']])
  })

  it('sends each call once when two workers look at the same time', async () => {
    const s = await small(), w = world()
    for (const n of ['Ana', 'Bo', 'Cy'] as const) await phone(s.code, s.keys[n], n)
    await Promise.all([look(s.code, w.o), look(s.code, w.o), look(s.code, w.o)])
    expect(w.sent.filter(x => x.kind === 'turn').length).toBe(1)
  })

  it('calls the helper for a neighbour without a phone', async () => {
    const code = await rpc<string>('open_board', { p_key: k(), p_name: 'Test House', p_floors: 5 }), mrs = k(), asker = k(), w = world()
    await rpc('join_board', { p_code: code, p_key: mrs, p_name: 'Mrs Osei', p_floor: 3, p_max_flights: 4, p_hands: 2, p_no_phone: true })
    await phone(code, mrs, 'Helper')
    await rpc('ask_for_help', { p_code: code, p_key: asker, p_name: 'Ida', p_floor: 5, p_door: '5B', p_bags: 1, p_note: '' })
    await look(code, w.o)
    expect(w.sent[0]).toMatchObject({ title: 'Mrs Osei’s turn on the stairs', body: 'Knock on floor 3. The bags are waiting on floor 1.' })
    expect(w.sent[0].cant).toBeUndefined()                                     // that button would rest the helper, not her
    const b = await board(code, k(), [mrs])
    expect(b.mine).toEqual([null, b.neighbours[0].id])
    expect(b.neighbours[0]).toMatchObject({ noPhone: true, buzz: false })
  })
})

describe('when something is lost', () => {
  it('a lost ring costs nothing: the board says a call is owed, and the next ring sends it', async () => {
    const s = await small(), w = world(), b0 = await board(s.code, s.asker)
    for (const n of ['Ana', 'Bo', 'Cy'] as const) await phone(s.code, s.keys[n], n)
    expect(await send(await board(s.code, s.asker), toWire(planFor(b0)))).toBe('ok')   // and the ring after it never arrived
    await later(s.code, 5)
    expect((await board(s.code, s.asker)).owed).toBe(true)
    await look(s.code, w.o)
    expect(w.sent.length).toBe(1)
    expect((await board(s.code, s.asker)).owed).toBeUndefined()
  })

  it('tries again when the push service is down, and forgets a phone that is gone', async () => {
    const s = await small()
    let answer = 503
    const w = world(() => answer)
    for (const n of ['Ana', 'Bo', 'Cy'] as const) await phone(s.code, s.keys[n], n)
    expect(await look(s.code, w.o)).toMatchObject({ failed: 1, sent: 0 })
    answer = 201; await later(s.code, 6)
    expect(await look(s.code, w.o)).toMatchObject({ failed: 0, sent: 1 })
    const code = s.code, gone = world(() => 410)
    await rpc('try_buzz', { p_code: code, p_key: s.keys.Bo, p_wait_s: 0 })
    expect(await look(code, gone.o)).toMatchObject({ gone: 1 })
    expect((await board(code, s.asker)).neighbours.find(n => n.name === 'Bo')!.buzz).toBe(false)
    expect(await rpc('try_buzz', { p_code: code, p_key: s.keys.Bo, p_wait_s: 0 })).toBe(false)
  })

  it('gives a turn back to someone whose tap was stuck in the stairwell', async () => {
    const s = await small(), w = world()
    await look(s.code, w.o)
    let b = await board(s.code, s.asker)
    const first = b.legs.find(l => l.ready)!, who = b.neighbours.find(n => n.id === first.who)!, a = { p_code: s.code, p_key: s.keys[who.name as 'Ana'], p_leg: first.id }
    await later(s.code, 181)
    expect(await look(s.code, w.o)).toMatchObject({ passed: 1 })
    b = await board(s.code, s.asker)
    const called = b.legs.find(l => l.ready)!
    expect(called.who).not.toBe(first.who)
    await rpc('pick_up', a)                                                    // tapped minutes ago, delivered now
    b = await board(s.code, s.asker)
    expect(b.legs.find(l => l.id === first.id)!.status).toBe('climbing')
    expect(b.legs.some(l => l.id === called.id)).toBe(false)
    expect(b.neighbours.find(n => n.id === who.id)!.resting).toBe(false)
    await rpc('drop_off', a)
    expect((await board(s.code, s.asker)).bags.every(g => g.at === first.to)).toBe(true)
  })
})

describe('doors that stay shut', () => {
  it('refuses the worker’s functions to anyone without AWS credentials', async () => {
    const s = await small()
    for (const [fn, args] of Object.entries({ relay_tick: { p_code: s.code }, relay_armed: { p_code: s.code, p_in_s: 1 }, relay_unsent: { p_ids: [1] }, relay_forget: { p_endpoint: 'x' } })) {
      const r = await fetch(`${url}/rest/rpc/${fn}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify(args) })
      expect(r.status, fn).toBeGreaterThanOrEqual(400)
      expect(await r.text(), fn).not.toContain('board')
    }
  })

  it('only stores addresses that belong to a browser’s push service', async () => {
    const s = await small(), save = (e: string, who = s.keys.Ana) => rpc('save_phone', { p_code: s.code, p_key: who, p_endpoint: e, p_p256dh: 'B'.padEnd(87, 'x'), p_auth: 'a'.padEnd(22, 'x'), p_lang: 'en' })
    for (const bad of ['http://fcm.googleapis.com/x', 'https://example.com/fcm.googleapis.com/x', 'https://fcm.googleapis.com.example.com/x', 'https://169.254.169.254/latest', 'https://a@example.com/fcm.googleapis.com/'])
      await fails(save(bad), 'bad_phone')
    await fails(save('https://fcm.googleapis.com/fcm/send/x', k()), 'bad_phone')       // not on this board
    await save('https://updates.push.services.mozilla.com/wpush/v2/x'); await save('https://web.push.apple.com/x')
  })
})
