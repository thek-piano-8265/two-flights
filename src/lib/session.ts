import { ApiError, makeRpc } from './api'
import { dropTap, savedTaps, saveTap, tellWorker, type Tap } from './store'

export const BELL = import.meta.env.VITE_BELL_URL as string | undefined
export const VAPID = import.meta.env.VITE_VAPID_PUBLIC as string | undefined

export const waking = { on: false, listen: new Set<(on: boolean) => void>() }
export const rpc = makeRpc(__BACKEND_URL__, __BACKEND_KEY__, on => {
  if (on !== waking.on) { waking.on = on; waking.listen.forEach(f => f(on)) }
})

/**
 * Tells the functions outside to look at this board, so phones with dark screens get woken.
 * Nothing waits for it. If it is lost, the notice is still in the database and the next ring picks it up.
 */
export const ring = (code: string) => { if (BELL) fetch(BELL, { method: 'POST', body: code, keepalive: true }).catch(() => {}) }

const random = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')

/** This phone's identity: a random key that never leaves it except to prove a tap. No account, no e-mail. */
export function myKey(): string {
  try {
    const k = localStorage.getItem('tf-key') ?? random()
    localStorage.setItem('tf-key', k)
    return k
  } catch { return (memoryKey ??= random()) }
}
let memoryKey: string | undefined

/** Keys this phone holds for neighbours who have no phone. They tap through it. */
export interface Other { key: string; name: string }
export const others = (code: string): Other[] => { try { return JSON.parse(localStorage.getItem('tf-others-' + code) ?? '[]') } catch { return [] } }
export const addOther = (code: string, name: string): Other => {
  const o = { key: random(), name }
  try { localStorage.setItem('tf-others-' + code, JSON.stringify([...others(code), o].slice(-8))) } catch { /* private mode */ }
  return o
}

export const keep = {
  get: (k: string) => { try { return localStorage.getItem('tf-' + k) } catch { return null } },
  set: (k: string, v: string | null) => { try { v === null ? localStorage.removeItem('tf-' + k) : localStorage.setItem('tf-' + k, v) } catch { /* private mode */ } },
}

/** Taps that mean the same thing however late they arrive. Only these are kept for later. */
const KEEPS = new Set(['pick_up', 'drop_off', 'set_resting', 'got_it'])
const heard = new Set<() => void>()
export const onTaps = (f: () => void) => { heard.add(f); return () => { heard.delete(f) } }

/** Sends a tap, or keeps it on this phone until there is signal. Resolves to false if it was kept. */
export async function tap(fn: string, args: Record<string, unknown>): Promise<boolean> {
  try {
    if ((await savedTaps()).length) await flush()            // never overtake an earlier tap
    await rpc(fn, args)
    return true
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'offline' && KEEPS.has(fn))) throw e
    await saveTap({ fn, args })
    heard.forEach(f => f())
    // Where the browser can, this wakes the service worker when signal returns, even with the page closed.
    navigator.serviceWorker?.ready.then(r => (r as unknown as { sync?: { register(tag: string): Promise<void> } }).sync?.register('taps')).catch(() => {})
    return false
  }
}

let flushing: Promise<void> | null = null
/** Sends saved taps in the order they were made. */
export const flush = () => (flushing ??= (async () => {
  for (const t of await savedTaps() as (Tap & { id: number })[]) {
    try { await rpc(t.fn, t.args) } catch (e) { if (e instanceof ApiError && e.code === 'offline') throw e /* else the board has moved on */ }
    await dropTap(t.id)
    ring(String(t.args.p_code))
    heard.forEach(f => f())
  }
})().finally(() => { flushing = null }))

export function startWorker() {
  tellWorker({ url: __BACKEND_URL__, key: __BACKEND_KEY__, bell: BELL, me: myKey() })
  navigator.serviceWorker?.register('/sw.js').catch(() => {})
}

export type DemoKeys = Record<string, string>
export const saveDemoKeys = (code: string, keys: { key: string; name: string }[]) => {
  try { sessionStorage.setItem('tf-demo-' + code, JSON.stringify(Object.fromEntries(keys.map(k => [k.name, k.key])))) } catch { /* private mode */ }
}
export const demoKeys = (code: string): DemoKeys => {
  try { return JSON.parse(sessionStorage.getItem('tf-demo-' + code) ?? '{}') } catch { return {} }
}

export const go = (path: string, replace = false) => { history[replace ? 'replaceState' : 'pushState'](null, '', path); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0) }
