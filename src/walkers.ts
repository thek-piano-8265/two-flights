import { useEffect, useRef, useState } from 'react'
import type { Board, BoardLeg } from './lib/api'

export type Arrive = (leg: BoardLeg, at: 'pickup' | 'landing') => void
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Where everybody is on the stairs, as a floor number with a fraction.
 * In a demo the figures walk to the pickup, climb, and walk home. On a real board nobody
 * tracks anyone: a figure only moves between the two taps, and waits below the landing.
 */
export function useWalkers(board: Board | null, onArrive?: Arrive, silent?: string | null, paused = false, pace = 1) {
  const [pos, setPos] = useState<Record<string, number>>({})
  const live = useRef({ board, onArrive, silent, paused, pos: {} as Record<string, number>, told: new Set<string>() })
  Object.assign(live.current, { board, onArrive, silent, paused })

  useEffect(() => {
    let raf = 0, last = performance.now()
    const tick = (t: number) => {
      const s = live.current, dt = Math.min(0.1, (t - last) / 1000)
      last = t
      raf = requestAnimationFrame(tick)
      if (!s.board || s.paused) return
      const b = s.board, next = { ...s.pos }
      let moved = false
      for (const n of b.neighbours) {
        const leg = b.legs.find(l => l.who === n.id && (l.status === 'climbing' || (l.status === 'planned' && l.ready)))
        const waiting = leg?.status === 'planned'
        let target = n.floor
        if (leg && !waiting) target = b.demo ? leg.to : leg.to - 0.3
        else if (leg && b.demo && s.silent !== n.id && n.id !== b.me) target = leg.from
        let at = next[n.id] ?? n.floor
        if (leg?.status === 'climbing' && at < leg.from) at = leg.from
        if (leg?.status === 'climbing' && next[n.id] === n.floor && n.floor !== leg.from) at = leg.from
        const speed = (b.demo ? (leg ? 2.3 : 3.2) : 0.12) * pace * dt
        const to = still() || Math.abs(target - at) <= speed ? target : at + Math.sign(target - at) * speed
        if (to !== next[n.id]) { next[n.id] = to; moved = true }
        if (leg && to === target) {
          const key = leg.id + leg.status
          if (!s.told.has(key) && !(waiting && s.silent === n.id)) { s.told.add(key); s.onArrive?.(leg, waiting ? 'pickup' : 'landing') }
        }
      }
      if (moved) { s.pos = next; setPos(next) }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  /** Ask for an arrival again, after a tap that failed. */
  const retry = (leg: BoardLeg) => { live.current.told.delete(leg.id + leg.status) }
  return { pos, retry }
}
