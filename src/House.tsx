import { useEffect, useState } from 'react'
import { ApiError, say } from './lib/api'
import { keep, go, myKey, rpc } from './lib/session'
import { PrefsBar, usePrefs } from './prefs'
import { useWaking } from './useBoard'

export interface House { code: string; name: string; floors: number; board: string | null }

/**
 * Where the sticker by the elevator points, on any day. If a board is open the visitor is taken
 * straight to it. If not, one tap opens it, and everybody who scans after that lands on the same one.
 */
export function HousePage({ code }: { code: string }) {
  const { t } = usePrefs()
  const [house, setHouse] = useState<House | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const slow = useWaking(!house && !error)
  useEffect(() => {
    let on = true, timer = 0
    const ask = () => rpc<House>('get_house', { p_code: code }).then(h => {
      if (!on) return
      setError(null)
      if (h.board) go('/b/' + h.board, true)
      else setHouse(h)
    }).catch(e => { if (!on) return; setError(e); if (e instanceof ApiError && e.code === 'offline') timer = window.setTimeout(ask, 3000) })
    ask()
    return () => { on = false; clearTimeout(timer) }
  }, [code])
  const open = async () => {
    setBusy(true); setError(null)
    try { const b = await rpc<string>('open_house_board', { p_house: code, p_key: myKey() }); keep.set('from-' + b, code); go('/b/' + b, true) }
    catch (e) { setError(e); setBusy(false) }
  }
  return (
    <main className="narrow">
      <a href="/" className="brand">Two Flights</a>
      {error ? <p className="error" role="alert">{say(error, t)}</p> : null}
      {house ? <>
        <p className="kicker">{house.name}</p>
        <h1>{t.houseTitle}</h1>
        <p>{t.houseIdle}</p>
        <button className="primary tall" disabled={busy} onClick={open}>{t.houseOpen}</button>
        <a href={`/h/${code}/sticker`}>{t.houseSticker}</a>
      </> : !error && <p role="status">{slow ? t.waking : t.opening}</p>}
      <PrefsBar />
    </main>)
}
