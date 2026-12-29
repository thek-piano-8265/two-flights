import QR from 'qrcode'
import { useEffect, useState } from 'react'
import { say } from './lib/api'
import { rpc } from './lib/session'
import { LANGS, words, type Lang } from './lib/words'
import { PrefsBar, usePrefs } from './prefs'

/** One page to print. A sticker stays by the elevator for good; a notice belongs to one open board. */
export function Poster({ code, kind }: { code: string; kind: 'house' | 'board' }) {
  const { t, lang } = usePrefs()
  const [name, setName] = useState(' ')
  const [error, setError] = useState<unknown>(null)
  const path = `/${kind === 'house' ? 'h' : 'b'}/${code}`, url = location.origin + path
  const [svg, setSvg] = useState('')
  useEffect(() => { QR.toString(url, { type: 'svg', margin: 0, color: { dark: '#14201b', light: '#0000' } }).then(setSvg) }, [url])
  useEffect(() => {
    rpc<{ name: string }>(kind === 'house' ? 'get_house' : 'get_board', kind === 'house' ? { p_code: code } : { p_code: code, p_key: '-' }).then(h => setName(h.name)).catch(setError)
  }, [code, kind])
  if (error) return <main className="narrow"><h1>{say(error, t)}</h1><a className="button" href="/">{t.startPage}</a></main>
  return (
    <main className="poster">
      <article>
        <p className="kicker">{name}</p>
        <h1>{t.posterTitle}</h1>
        <p className="lede">{t.posterLede}</p>
        <div className="scan"><div className="qr" role="img" aria-label={`QR: ${url}`} dangerouslySetInnerHTML={{ __html: svg }} />
          <div><p className="code-big">{code}</p><p className="small">{url.replace(/^https?:\/\//, '')}</p>
            {(Object.keys(LANGS) as Lang[]).filter(l => l !== lang).map(l => <p key={l} lang={l}><b>{words[l].posterTitle}</b></p>)}</div></div>
        <p>{t.posterAsk}</p>
        <p>{t.posterNoPhone}</p>
      </article>
      <div className="row noprint"><button className="primary" onClick={() => print()}>{t.posterPrint}</button><a className="button" href={path}>{t.posterBack}</a><PrefsBar /></div>
    </main>
  )
}
