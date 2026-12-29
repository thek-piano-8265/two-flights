import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { beats, toProblem, toWire, withTaps, ApiError, type Board } from './lib/api'
import { flush, keep, myKey, onTaps, others, ring, rpc, waking } from './lib/session'
import { solve, type Result } from './lib/solver'
import { savedTaps, type Tap } from './lib/store'

const KEPT_FOR = 3 * 86_400_000
/** The last board this phone heard, so it still opens in a stairwell with no signal. */
const saved = (code: string): Board | null => {
  try {
    const { at, board } = JSON.parse(keep.get('board-' + code) ?? '')
    if (Date.now() - at < KEPT_FOR) return board
    keep.set('board-' + code, null)
  } catch { /* nothing saved */ }
  return null
}

/** True while a request is waiting for the free plan's database to wake up, or for anything else that slow. */
export function useWaking(waiting: boolean) {
  const [asleep, setAsleep] = useState(waking.on)
  const [slow, setSlow] = useState(false)
  useEffect(() => { waking.listen.add(setAsleep); return () => { waking.listen.delete(setAsleep) } }, [])
  useEffect(() => { if (!waiting) return setSlow(false); const t = setTimeout(() => setSlow(true), 1500); return () => clearTimeout(t) }, [waiting])
  return asleep || slow
}

/** Polls one board. An unchanged board costs one tiny reply, and a hidden tab asks for nothing. */
export function useBoard(code: string) {
  const [heard, setHeard] = useState<Board | null>(() => saved(code))
  const [taps, setTaps] = useState<Tap[]>([])
  const [gone, setGone] = useState(false)
  const [offline, setOffline] = useState(false)
  const [skew, setSkew] = useState(0)
  const seen = useRef(0), rung = useRef(0)

  const refresh = useCallback(async () => {
    try {
      if ((await savedTaps()).length) await flush()
      const b = await rpc<Board>('get_board', { p_code: code, p_key: myKey(), p_since: seen.current, p_others: others(code).map(o => o.key) })
      setSkew(Date.parse(b.now) - Date.now())
      setOffline(false)
      if (b.owed && Date.now() - rung.current > 5000) { rung.current = Date.now(); ring(code) }
      if (b.neighbours && b.version >= seen.current) {
        seen.current = b.version; setHeard(b)
        keep.set('board-' + code, b.closed ? null : JSON.stringify({ at: Date.now(), board: b }))
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'no_such_board') { keep.set('board-' + code, null); setGone(true) }
      else setOffline(true)
    }
  }, [code])

  useEffect(() => { const f = () => { savedTaps().then(setTaps) }; f(); return onTaps(f) }, [])
  // Remembered, because the solver runs whenever this is a new object.
  const board = useMemo(() => (heard && taps.length ? withTaps(heard, taps) : heard), [heard, taps])

  // The free plan counts the hours the database is awake, so a finished demo or a closed board stops asking,
  // and a board with nothing to carry asks every ten seconds.
  const open = !!board?.bags.some(b => !b.delivered)
  const over = !!board && (board.closed || (board.demo && board.bags.length > 0 && !open))
  const pace = board?.demo ? 800 : !board || open ? 2500 : 10_000
  useEffect(() => {
    if (over) return
    let on = true, timer = 0
    const loop = async () => {
      if (!document.hidden) await refresh()
      if (on) timer = window.setTimeout(loop, pace)
    }
    const now = () => { refresh() }
    const lost = () => setOffline(true)
    const wake = () => { if (!document.hidden) refresh() }
    const pushed = (e: MessageEvent) => { if (e.data?.look === code) refresh() }
    loop()
    document.addEventListener('visibilitychange', wake)
    addEventListener('online', now)
    addEventListener('offline', lost)
    navigator.serviceWorker?.addEventListener('message', pushed)
    return () => {
      on = false; clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake); removeEventListener('online', now); removeEventListener('offline', lost)
      navigator.serviceWorker?.removeEventListener('message', pushed)
    }
  }, [refresh, pace, over, code])
  return { board, gone, offline, skew, refresh, unsent: taps.some(t => t.args.p_code === code) }
}

export interface Verdict { ms: number; said: string; busiest: number }

/**
 * Every phone on the board solves the relay for itself. If its plan beats the one on the wall
 * it sends it in, after a short random wait so that eighty phones do not all speak at once.
 */
export function useSolver(board: Board | null, refresh: () => Promise<void>) {
  const [result, setResult] = useState<Result | null>(null)
  const [verdict, setVerdict] = useState<Verdict | null>(null)
  useEffect(() => {
    if (!board || board.closed) return
    const p = toProblem(board), t = performance.now(), r = solve(p.bags, p.carriers), ms = performance.now() - t
    setResult(r)
    if (!beats(board, r)) return
    const timer = setTimeout(async () => {
      try {
        const said = await rpc<string>('propose_plan', { p_code: board.code, p_version: board.version, p_legs: toWire(r.plan) })
        if (said === 'ok') ring(board.code)
        setVerdict({ ms, said, busiest: r.plan.busiest })
        await refresh()
      } catch { /* the next poll tries again */ }
    }, board.demo ? 250 : 200 + Math.random() * 1300)
    return () => clearTimeout(timer)
  }, [board, refresh])
  return { result, verdict, setVerdict }
}
