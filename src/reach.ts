import { rpc, ring, BELL, VAPID, keep } from './lib/session'
import type { Lang } from './lib/words'

/** How this phone can be told that it is somebody's turn. */
export type Reach = 'ask' | 'on' | 'awake' | 'blocked' | 'iphone' | 'none'

const iphone = () => /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const installed = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

export function reachNow(code: string): Reach {
  if (keep.get('reach-' + code) === 'awake') return 'awake'
  if (!BELL || !VAPID) return 'none'
  if (iphone() && !installed()) return 'iphone'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'none'
  if (Notification.permission === 'denied') return 'blocked'
  return keep.get('reach-' + code) === 'on' && Notification.permission === 'granted' ? 'on' : 'ask'
}

/** Asks for permission, which only happens after a tap on "Buzz me", and leaves this phone's address for each key. */
export async function buzzMe(code: string, keys: string[], lang: Lang): Promise<Reach> {
  const said = await Notification.requestPermission()
  if (said !== 'granted') return said === 'denied' ? 'blocked' : 'ask'
  const reg = await navigator.serviceWorker.ready
  const make = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID! })
  const sub = await make().catch(async () => { await (await reg.pushManager.getSubscription())?.unsubscribe(); return make() })
  const { endpoint, keys: k } = sub.toJSON()
  for (const key of keys) await rpc('save_phone', { p_code: code, p_key: key, p_endpoint: endpoint, p_p256dh: k!.p256dh, p_auth: k!.auth, p_lang: lang })
  keep.set('reach-' + code, 'on')
  ring(code)
  return 'on'
}
export async function buzzNoMore(code: string, keys: string[]) {
  for (const key of keys) await rpc('drop_phone', { p_code: code, p_key: key })
  keep.set('reach-' + code, null)
}

let sound: AudioContext | null = null
let lock: { release(): Promise<void> } | null = null
/** For people who say no to alerts: the screen stays lit and the page makes the noise itself. Must start from a tap. */
export async function stayAwake(code: string) {
  keep.set('reach-' + code, 'awake')
  sound ??= new AudioContext()
  await sound.resume().catch(() => {})
  await keepLit()
}
export async function keepLit() {
  try { lock = await (navigator as { wakeLock?: { request(t: 'screen'): Promise<typeof lock> } }).wakeLock?.request('screen') ?? null } catch { lock = null }
  return lock !== null
}
export function chime() {
  navigator.vibrate?.([300, 120, 300, 120, 500])
  if (!sound) return
  for (const [i, f] of [660, 880, 660, 880].entries()) {
    const o = sound.createOscillator(), g = sound.createGain(), t = sound.currentTime + i * 0.28
    o.frequency.value = f; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.26)
    o.connect(g).connect(sound.destination); o.start(t); o.stop(t + 0.27)
  }
}

/** After a reload the browser only allows sound once the page has been touched. */
export const rearm = () => { addEventListener('pointerdown', () => { sound ??= new AudioContext(); sound.resume().catch(() => {}) }, { once: true }); return keepLit() }
export const letSleep = (code: string) => { keep.set('reach-' + code, null); lock?.release().catch(() => {}); lock = null }
