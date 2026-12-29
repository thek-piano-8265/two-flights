import '@fontsource-variable/public-sans'
import '@fontsource/saira-stencil-one'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BoardPage } from './BoardPage'
import { HousePage } from './House'
import { Landing } from './Landing'
import { startWorker } from './lib/session'
import { Poster } from './Poster'
import { PrefsProvider } from './prefs'
import './styles.css'

function App() {
  const [path, setPath] = useState(location.pathname)
  useEffect(() => { const f = () => setPath(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f) }, [])
  const m = path.match(/^\/([bhBH])\/([A-Za-z0-9]{6})(\/poster|\/sticker)?\/?$/)
  if (!m) return <Landing />
  const code = m[2].toUpperCase(), house = m[1].toLowerCase() === 'h'
  if (m[3]) return <Poster code={code} kind={house ? 'house' : 'board'} />
  return house ? <HousePage key={code} code={code} /> : <BoardPage key={code} code={code} />
}
startWorker()
createRoot(document.getElementById('root')!).render(<StrictMode><PrefsProvider><App /></PrefsProvider></StrictMode>)
