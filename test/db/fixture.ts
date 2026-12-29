import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import { makeRpc, toProblem, type Board } from '../../src/lib/api'
import { solve, type Plan } from '../../src/lib/solver'

// Everything here runs against the real local stack: aws amplifygen3 local run
const local = () => JSON.parse(readFileSync('amplify.local.json', 'utf8')).local
export const url: string = process.env.AMPLIFY_BACKEND_URL ?? local().endpoint
export const key = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? 'hpk_v1.local'
export const rpc = makeRpc(url, key)
export const k = () => crypto.randomUUID() + crypto.randomUUID()
export const board = (code: string, who: string, others: string[] = []) => rpc<Board>('get_board', { p_code: code, p_key: who, p_others: others })
export const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
export const planFor = (b: Board): Plan => { const r = solve(toProblem(b).bags, toProblem(b).carriers); if (!r.ok) throw new Error('no plan'); return r.plan }
export const send = (b: Board, legs: unknown) => rpc<string>('propose_plan', { p_code: b.code, p_version: b.version, p_legs: legs })

/** Six floors, three carriers, one ask of two bags on the top floor. */
export async function small() {
  const opener = k(), asker = k(), keys = { Ana: k(), Bo: k(), Cy: k() }
  const code = await rpc<string>('open_board', { p_key: opener, p_name: 'Test House', p_floors: 6 })
  const join = (name: keyof typeof keys, floor: number, max: number, hands: number) =>
    rpc('join_board', { p_code: code, p_key: keys[name], p_name: name, p_floor: floor, p_max_flights: max, p_hands: hands })
  await join('Ana', 2, 3, 2); await join('Bo', 4, 3, 2); await join('Cy', 5, 3, 2)
  const ask = await rpc<string>('ask_for_help', { p_code: code, p_key: asker, p_name: 'Ida', p_floor: 6, p_door: '6B', p_bags: 2, p_note: 'Ring twice' })
  return { code, opener, asker, keys, ask }
}
