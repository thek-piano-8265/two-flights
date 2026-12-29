import { beats, toProblem, toWire, type Board } from '../../src/lib/api'
import { solve } from '../../src/lib/solver'
import { alertFor, words, type Notice } from '../../src/lib/words'

export interface Tick { over?: boolean; passed: number; notices: Notice[]; board: Board; arm: number | null }
export interface Outside {
  /** Calls a Postgres function as service_role. */
  rpc: <T>(fn: string, args: Record<string, unknown>) => Promise<T>
  /** Sends one web push. Resolves to the HTTP status the push service gave. */
  push: (to: Notice['to'], payload: string, urgent: boolean) => Promise<number>
  /** Puts "look at this board again in n seconds" in the queue. */
  later: (code: string, seconds: number) => Promise<void>
}

/**
 * One look at one building. This is what a phone on the board would do, for when no screen is lit:
 * pass on a turn nobody answered, work out the relay again, wake the next person, and set an alarm.
 * It uses the phones' own solver and sends its plan to propose_plan, which trusts it no more than it trusts them.
 */
export async function look(code: string, o: Outside) {
  const done = { passed: 0, planned: false, sent: 0, gone: 0, failed: 0, armed: 0 }
  let arm: number | null = null
  for (let round = 0; round < 4; round++) {
    const t = await o.rpc<Tick>('relay_tick', { p_code: code })
    if (t.over) return done
    done.passed += t.passed
    arm = t.arm

    const failed: number[] = []
    await Promise.all(t.notices.map(async n => {
      const status = await o.push(n.to, JSON.stringify({
        ...alertFor(n), kind: n.kind, code, leg: n.leg, lang: n.lang,
        cant: n.kind === 'turn' || n.kind === 'again' ? (n.for ? undefined : words[n.lang].push.cant) : undefined,
      }), n.kind !== 'passed').catch(() => 0)
      if (status >= 200 && status < 300) done.sent++
      else if (status === 404 || status === 410) { done.gone++; await o.rpc('relay_forget', { p_endpoint: n.to.endpoint }) }
      else { done.failed++; failed.push(n.id) }
    }))
    if (failed.length) { await o.rpc('relay_unsent', { p_ids: failed }); arm = Math.min(arm ?? 6, 6) }

    if (t.board.demo) break                                  // the visitor's browser plays that one
    const p = toProblem(t.board), r = solve(p.bags, p.carriers)
    if (!beats(t.board, r)) break
    const said = await o.rpc<string>('propose_plan', { p_code: code, p_version: t.board.version, p_legs: toWire(r.plan) })
    if (said === 'ok') done.planned = true
    else if (said !== 'stale') break                         // a phone got there first
  }
  if (arm !== null) {
    done.armed = Math.min(arm, 900)                          // the longest an SQS message can wait
    await o.later(code, done.armed)
    await o.rpc('relay_armed', { p_code: code, p_in_s: done.armed })
  }
  return done
}
