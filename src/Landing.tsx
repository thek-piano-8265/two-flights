import bench from '../bench/results.json'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { say, type Board } from './lib/api'
import { go, myKey, rpc, saveDemoKeys } from './lib/session'
import { simDrop, simPass, simPick, startSim } from './lib/sim'
import { alertFor, words } from './lib/words'
import { Stairwell } from './Stairwell'
import { useWaking } from './useBoard'
import { useWalkers, type Arrive } from './walkers'

/** The whole story in half a minute, with no network: a relay, a neighbour who doesn't come, and a new relay. */
function Replay() {
  const [board, setBoard] = useState<Board>(startSim)
  const [silent, setSilent] = useState<string | null>(null)
  const [missed, setMissed] = useState<string | null>(null)
  const [run, setRun] = useState(0)
  const restart = () => { setBoard(startSim()); setSilent(null); setMissed(null); setRun(r => r + 1) }
  const home = board.bags.every(x => x.delivered)
  useEffect(() => { if (!home) return; const t = setTimeout(restart, 6000); return () => clearTimeout(t) }, [home])
  // The third turn is the one nobody answers.
  const third = !missed && board.legs.filter(l => l.status === 'done').length === 2 ? board.legs.find(l => l.status === 'planned' && l.ready) : undefined
  useEffect(() => {
    if (!third) return
    setSilent(third.who)
    const t = setTimeout(() => { setBoard(b => simPass(b, third.id)); setMissed(third.who); setSilent(null) }, 4500)
    return () => clearTimeout(t)
  }, [third?.id])
  const arrive = useCallback<Arrive>((leg, at) => { setTimeout(() => setBoard(b => (b.legs.some(l => l.id === leg.id) ? (at === 'pickup' ? simPick(b, leg.id) : simDrop(b, leg.id)) : b)), 260) }, [])
  return <Walls key={run} {...{ board, arrive, silent: third ? third.who : silent, missed, home }} />
}
function Walls({ board, arrive, silent, missed, home }: { board: Board; arrive: Arrive; silent: string | null; missed: string | null; home: boolean }) {
  const { pos } = useWalkers(board, arrive, silent, false, 0.6)
  const busiest = Math.max(...board.legs.map(l => l.flights))
  const turn = board.legs.find(l => l.status === 'planned' && l.ready), done = board.legs.filter(l => l.status === 'done').length
  const last = useRef(turn); if (turn) last.current = turn
  const l = last.current, who = l && board.neighbours.find(n => n.id === l.who)
  const alert = l && who && alertFor({ kind: 'turn', lang: 'en', home: who.floor, for: null, from: l.from, flights: l.flights, bags: l.items.map(i => i.bag) })
  const story = home ? `Home. Even without ${missed}, nobody climbed more than ${busiest} flights. Alone it would have been ${board.floors - 1}.`
    : silent ? `${silent} doesn’t come. On a real board the turn waits three minutes.`
    : missed && turn && done === 2 ? `The turn moved on. The relay was worked out again from floor ${turn.from}, where the bags are standing.`
    : `${board.name}, elevator out. Two bags for floor ${board.floors}.`
  return (
    <figure className="replay">
      {alert && <div className="buzz" key={l!.id} aria-hidden="true"><span>{who!.name}’s phone, screen off</span><b>{alert.title}</b><p>{alert.body}</p></div>}
      <Stairwell board={board} pos={pos} silent={silent} />
      <figcaption>{story} <span>Invented building and neighbours. The planning is the app’s own.</span></figcaption>
    </figure>
  )
}

const base = bench.results.find(r => r.setting === 'Base case')!, half = bench.results.find(r => r.setting === 'Half of them will not scan a sign')!

export function Landing() {
  const t = words.en
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const once = useRef(crypto.randomUUID())                 // the same tap sent twice opens one board
  const slow = useWaking(busy)
  const attempt = async (f: () => Promise<void>) => { setBusy(true); setError(''); try { await f(); once.current = crypto.randomUUID() } catch (e) { setError(say(e, t)) } finally { setBusy(false) } }
  const demo = () => attempt(async () => {
    const d = await rpc<{ code: string; keys: { key: string; name: string }[] }>('open_demo', { p_key: myKey() })
    saveDemoKeys(d.code, d.keys)
    go('/b/' + d.code)
  })
  const open = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget), v = { p_name: f.get('name'), p_floors: Number(f.get('floors')), p_once: once.current }
    const now = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'now'
    attempt(async () => go(now ? '/b/' + await rpc<string>('open_board', { p_key: myKey(), ...v }) : `/h/${await rpc<string>('add_house', v)}/sticker`))
  }
  const find = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const code = String(new FormData(e.currentTarget).get('code')).trim().toUpperCase()
    if (code) attempt(async () => { await rpc('get_house', { p_code: code }).then(() => go('/h/' + code), () => go('/b/' + code)) })
  }
  return (
    <main className="landing">
      <section className="hero">
        <div className="pitch">
          <p className="brand">Two Flights</p>
          <h1>Nobody climbs thirteen flights. Everybody climbs two.</h1>
          <p className="lede">When the elevator is out, a building can still get groceries to the top floor. Neighbours pass the bags up the stairs, a couple of flights each. Your phone wakes up when it’s your turn.</p>
          <div className="row">
            <button className="primary" onClick={demo} disabled={busy}>{busy ? 'Opening…' : 'Run a live relay'}</button>
            <a className="button" href="#open">Set it up for my building</a>
          </div>
          <p className="small">{busy && slow ? t.waking : 'The live relay is a real board with nine invented neighbours. It takes under a minute. You can make one of them miss a turn.'}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <form className="code" onSubmit={find}>
            <label htmlFor="code">Got a code from the sticker or the lobby notice?</label>
            <div className="row"><input id="code" name="code" maxLength={6} autoCapitalize="characters" autoComplete="off" placeholder="ABC234" required /><button disabled={busy}>Join</button></div>
          </form>
        </div>
        <Replay />
      </section>

      <section className="band">
        <h2>How a relay works</h2>
        <ol className="steps3">
          <li><h3>Scan the sticker by the elevator</h3><p>Tap your floor. Say you can carry, or that you need bags brought up. No name, no account, nothing to install.</p></li>
          <li><h3>Put the phone away</h3><p>The app finds the relay that asks least of the busiest person. Your phone buzzes when the bags reach your landing, even with the screen off.</p></li>
          <li><h3>Two flights, and home</h3><p>Walk down empty-handed. The bags are on the landing. Carry them up to the next one and tap once.</p></li>
        </ol>
      </section>

      <section className="band split">
        <div><h2>It expects people to be people</h2></div>
        <dl>
          <dt>Somebody doesn’t answer</dt><dd>Their phone buzzes again. After three minutes the turn moves on by itself, even if every screen in the building is dark, and the relay is worked out again from the landing where the bags are standing.</dd>
          <dt>Somebody says no to alerts, or has no phone</dt><dd>Keep the screen on instead and it makes a sound. A neighbour can sign you up on their phone. And whoever has just put the bags down is told which door to knock on.</dd>
          <dt>There’s no signal on the stairs</dt><dd>Taps are kept on the phone and go out when signal returns. If a turn was passed on while the bags were already in your hands, it comes back to you.</dd>
          <dt>There’s a gap in the chain</dt><dd>The board names the floors where one more person would complete it, so you know which doors to knock on.</dd>
          <dt>You don’t want your door on a public list</dt><dd>Only you and the neighbour who reaches your door can see it. Names, doors and phone addresses are wiped when the board closes. A forgotten board closes itself after three days.</dd>
        </dl>
      </section>

      <section className="band split">
        <div>
          <h2>Why not just ask in the group chat?</h2>
          <p>If one neighbour will carry everything to the top, do that. It gets the bags up more often than this does.</p>
          <p>It also asks one person for about {Math.round(base.ways.first.busiest)} flights. Two Flights is for the building where nobody can say yes to that.</p>
          <p className="small">{bench.runs.toLocaleString('en')} virtual buildings of 6 to 20 floors. The people and how often they answer are made up; nobody was measured. The assumptions, five other settings and the command to run it again are in the repository.</p>
        </div>
        <div>
          <table>
            <caption>The same bags in the same virtual buildings</caption>
            <thead><tr><td /><th scope="col">Busiest person climbs</th><th scope="col">Bags never get up</th></tr></thead>
            <tbody>
              <tr><th scope="row">First to answer takes it all</th><td>{base.ways.first.busiest.toFixed(1)}</td><td>{base.ways.first.stuckPct}%</td></tr>
              <tr><th scope="row">Passed on in the order people answer</th><td>{base.ways.hand.busiest.toFixed(1)}</td><td>{base.ways.hand.stuckPct}%</td></tr>
              <tr className="us"><th scope="row">Two Flights</th><td>{base.ways.app.busiest.toFixed(1)}</td><td>{base.ways.app.stuckPct}%</td></tr>
            </tbody>
          </table>
          <p className="small">Knocking on doors when stuck brings the last two down to {base.knocking.hand.stuckPct}% and {base.knocking.app.stuckPct}%. If half of the people who would answer a chat won’t scan a sticker, the chat wins: {half.ways.app.stuckPct}% stuck with the app, {half.ways.hand.stuckPct}% without.</p>
        </div>
      </section>

      <section className="band split green">
        <div><h2>An outage lasts hours, or months</h2></div>
        <ul className="facts">
          <li><strong>23,066</strong> elevator complaints reached New York City’s buildings and housing departments through 311 in 2025. <a href="https://data.cityofnewyork.us/d/erm2-nwe9">NYC Open Data</a></li>
          <li><strong>6 h 48 min</strong> was the average time to bring a New York public housing elevator back in the 2026 fiscal year. <a href="https://www.nyc.gov/assets/operations/downloads/pdf/mmr2026/nycha.pdf">Mayor’s Management Report</a></li>
          <li><strong>10 weeks</strong> is how long a 70-year-old tenant with a walker was stuck upstairs in Massachusetts. <a href="https://www.wgbh.org/news/local/2026-12-07/stranded-broken-elevators-are-a-crisis-for-disabled-and-elderly-residents-in-former-mill-cities">GBH News, December 2026</a></li>
        </ul>
      </section>

      <section className="band split" id="open">
        <div>
          <h2>Set it up for your building</h2>
          <p>A sticker by the elevator works for every outage. If the elevator is out right now, open a board and print a notice for the lobby.</p>
          <p className="small">For groceries, parcels and pharmacy bags. Not for furniture, and never for carrying a person. If someone is in danger, call emergency services.</p>
        </div>
        <form className="card" onSubmit={open}>
          <label>Building<input name="name" maxLength={60} placeholder="40 Harbor Street" required /></label>
          <label>Floors<input name="floors" type="number" inputMode="numeric" min={3} max={60} defaultValue={14} required /></label>
          <div className="row"><button className="primary" value="sticker" disabled={busy}>Make a sticker for the elevator</button><button value="now" disabled={busy}>It’s out now. Open a board</button></div>
        </form>
      </section>
    </main>
  )
}
