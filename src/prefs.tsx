import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { keep } from './lib/session'
import { LANGS, words, type Lang, type Words } from './lib/words'

const guess = (): Lang => {
  const saved = keep.get('lang') as Lang | null
  if (saved && saved in LANGS) return saved
  return (navigator.languages ?? [navigator.language]).map(l => l.slice(0, 2) as Lang).find(l => l in LANGS) ?? 'en'
}
interface Prefs { t: Words; lang: Lang; big: boolean; setLang: (l: Lang) => void; setBig: (b: boolean) => void }
const Ctx = createContext<Prefs>(null as never)
export const usePrefs = () => useContext(Ctx)

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(guess)
  const [big, setBig] = useState(keep.get('big') === '1')
  useEffect(() => { document.documentElement.lang = lang; keep.set('lang', lang) }, [lang])
  useEffect(() => { document.documentElement.classList.toggle('large', big); keep.set('big', big ? '1' : null) }, [big])
  return <Ctx.Provider value={{ t: words[lang], lang, big, setLang, setBig }}>{children}</Ctx.Provider>
}

export function PrefsBar() {
  const { t, lang, big, setLang, setBig } = usePrefs()
  return (
    <div className="prefs noprint">
      <label><span className="sr">{t.language}</span>
        <select value={lang} onChange={e => setLang(e.target.value as Lang)}>{Object.entries(LANGS).map(([k, v]) => <option key={k} value={k} lang={k}>{v}</option>)}</select></label>
      <button aria-pressed={big} onClick={() => setBig(!big)}><span aria-hidden="true">Aa</span> {t.bigText}</button>
    </div>)
}
