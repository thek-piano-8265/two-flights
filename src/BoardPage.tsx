import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { knockFor, nameOf, say, type Board, type BoardBag, type BoardLeg, type Neighbour } from './lib/api'
import { addOther, demoKeys, keep, myKey, others, ring, rpc, tap } from './lib/session'
import { PrefsBar, usePrefs } from './prefs'
import { buzzMe, buzzNoMore, chime, keepLit, letSleep, reachNow, rearm, stayAwake, type Reach } from './reach'
import { Stairwell } from './Stairwell'
import { useBoard, useSolver, useWaking } from './useBoard'
import { useWalkers, type Arrive } from './walkers'

const REFUSED: Record<string, string> = {
  carrier: 'over that person’s limit', carrier_twice: 'the same person twice', hands: 'more bags than hands', gap: 'a flight nobody covers',
  item: 'a bag left in the wrong place', stale: 'the board had moved on', not_better: 'no better than the plan on the wall',
}
type Act = (fn: string, args: Record<string, unknown>) => Promise<boolean>

export function BoardPage({ code }: { code: string }) {
  const { t } = usePrefs()
  const { board, gone, offline, skew, refresh, unsent } = useBoard(code)
  const { result, verdict, setVerdict } = useSolver(board, refresh)
  const slow = useWaking(!board && !gone)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [silent, setSilent] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)
  const [form, setForm] = useState<'start' | 'other' | null>(null)
  const keys = useRef(demoKeys(code))
  const latest = useRef({ board, silent }); latest.current = { board, silent }

  const act = useCallback<Act>(async (fn, args) => {
    setBusy(true); setError('')
    try { if (await tap(fn, { p_code: code, ...args })) ring(code); await refresh(); return true }
    catch (e) { setError(say(e, t)); await refresh(); return false }
    finally { setBusy(false) }
  }, [code, refresh, t])

  // Demo: this browser holds the pretend neighbours' keys and taps for them. Yours stays yours.
  const retryRef = useRef<(l: BoardLeg) => void>(() => {})
  const arrive = useCallback<Arrive>((leg, at) => {
    const b = latest.current.board, who = b?.neighbours.find(n => n.id === leg.who)
    if (!b?.demo || !who || who.id === b.me || !keys.current[who.name]) return
    setTimeout(async () => {
      if (at === 'pickup' && latest.current.silent === who.id) return
      try {
        await rpc(at === 'pickup' ? 'pick_up' : 'drop_off', { p_code: code, p_key: keys.current[who.name], p_leg: leg.id })
        if (b.neighbours.some(n => n.buzz)) ring(code)
        await refresh()
      } catch { await refresh(); retryRef.current(leg) }
    }, 300)
  }, [code, refresh])
  const { pos, retry } = useWalkers(board, arrive, silent, paused)
  retryRef.current = retry

  // A turn that nobody answers. The countdown is only a hint; the server's clock decides.
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(i) }, [])
  const due = (l: BoardLeg) => (l.ready ? Math.ceil((Date.parse(l.ready) + board!.patience * 1000 - now - skew) / 1000) : Infinity)
  const quiet = board?.legs.find(l => l.status === 'planned' && l.ready && l.who === silent)
  const quietDue = quiet ? due(quiet) : null
  const tooLate = board?.legs.some(l => l.who === silent && l.status === 'climbing')
  // They had already picked the bags up when the button was pressed, so the next person misses a turn instead.
  useEffect(() => { if (tooLate) setSilent(latest.current.board?.legs.find(l => l.status === 'planned' && l.who !== latest.current.board?.me)?.who ?? null) }, [tooLate])
  useEffect(() => {
    if (!quiet || !board?.demo || paused || quietDue! > -1) return
    rpc<boolean>('pass_turn', { p_code: code, p_leg: quiet.id }).then(async ok => { await refresh(); if (ok) setSilent(null) }).catch(() => {})
  }, [quiet?.id, quietDue, board?.demo, paused, code, refresh])

  // Everyone this phone taps for: me, and neighbours without a phone. Their turns are found by position.
  const held = others(code), people = (board?.mine ?? []).flatMap((id, i) => {
    const who = board!.neighbours.find(n => n.id === id)
    return who ? [{ who, key: i === 0 ? myKey() : held[i - 1]?.key, me: i === 0, leg: board!.legs.find(l => l.who === id && l.status !== 'done') }] : []
  })
  const calls = people.filter(p => p.leg?.status === 'planned' && p.leg.ready).map(p => p.leg!.id).join()
  useEffect(() => {
    document.title = calls ? `● ${t.yourTurn}` : board ? `${board.name} · Two Flights` : 'Two Flights'
    if (!calls || !board) return
    const shout = () => { if (reachNow(board.code) === 'awake') chime(); else navigator.vibrate?.([200, 100, 200]) }
    shout()
    const again = setInterval(shout, 25_000)
    return () => clearInterval(again)
  }, [calls, board?.name, t])

  if (gone) return <main className="narrow"><h1>{t.no_such_board}</h1><a className="button" href="/">{t.startPage}</a></main>
  if (!board) return <main className="narrow"><p role="status">{offline ? t.notYet : slow ? t.waking : t.opening}</p><PrefsBar /></main>

  const me = people.find(p => p.me)?.who
  const find = (id: string) => board.neighbours.find(n => n.id === id)
  const label = (id: string) => board.bags.find(b => b.id === id)?.label ?? '?'
  const asks = board.bags.filter(b => b.mine), open = board.bags.filter(b => !b.delivered)
  const legs = board.legs, live = legs.filter(l => l.status !== 'done'), next = live.find(l => l.status === 'planned' && l.who !== board.me)
  const busiest = Math.max(0, ...legs.map(l => l.flights))
  const alone = Math.max(0, ...[...new Set(board.bags.map(b => b.dest))].map(d => Math.ceil(board.bags.filter(b => b.dest === d).length / 2) * (d - 1)))
  const key = { p_key: myKey() }
  const knock = board.demo || board.closed ? null : knockFor(board)
  const newcomer = !people.length && asks.length === 0
  const turn = (p: (typeof people)[number]) => <TurnCard key={p.who.id} {...{ board, leg: p.leg!, who: p.who, own: p.me, label, busy, act, k: { p_key: p.key } }} />
  const share = `${location.origin}/${board.house ? 'h/' + board.house : 'b/' + code}`

  const cheat = async () => {
    const victim = board.neighbours.find(n => n.max < board.floors - 1 && !n.resting && !live.some(l => l.who === n.id && l.status === 'climbing'))
    if (!victim || !open.length) return
    const from = Math.min(...open.map(b => b.at)), said = await rpc<string>('propose_plan', {
      p_code: code, p_version: board.version, p_legs: [{ carrier: victim.id, from, to: board.floors, items: open.map(b => ({ bag: b.id, from: b.at, to: b.dest })) }],
    }).catch(() => 'offline')
    setVerdict({ ms: 0, said: `cheat:${victim.name}:${said}`, busiest: 0 })
  }

  return (
    <main className="board">
      <header>
        <a href="/" className="brand">Two Flights</a>
        <h1>{board.name}</h1>
        <p className="small">{t.code} <b className="tag">{board.code}</b> {!board.demo && <a href={board.house ? `/h/${board.house}/sticker` : `/b/${code}/poster`}>{board.house ? t.houseSticker : t.notice}</a>}
          {board.demo && 'Practice board. The building and its nine neighbours are invented. The database, the plans and the alerts are real. Closes itself after three hours.'}</p>
        <PrefsBar />
      </header>

      <div className="side">
        {(unsent || offline) && <p className="error" role="status">{unsent ? t.tapSaved : t.noSignal}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {board.closed && <Card title={t.closedTitle}><p>{t.closedText(board.neighbours.reduce((s, n) => s + n.trips, 0))}</p></Card>}

        {!board.closed && <>
          <div aria-live="polite" className="cards">
            {people.filter(p => p.leg && (p.leg.status === 'climbing' || p.leg.ready)).map(turn)}
            {knock && <Card title={(knock.first ? t.knockFirst : t.knockNext)(nameOf(knock.who, t), knock.who.floor)} tone="warn">{knock.first && <Share url={share} />}</Card>}
          </div>
          {newcomer && form !== 'other' && (!board.demo || form === 'start') && <Start {...{ board, busy, act }} done={() => setForm(null)} />}
          {form === 'other' && <OtherForm {...{ board, busy, act }} done={() => setForm(null)} />}
          {(people.length > 0 || asks.length > 0) && !form && <ReachCard {...{ code, carrying: people.length > 0, mine: people.map(p => p.key), asked: asks.length > 0, fail: (e: unknown) => setError(say(e, t)), refresh }} />}
          {/* Below the alert card, so a plan that arrives doesn't push the button somebody is about to press. */}
          <div aria-live="polite" className="cards">{people.filter(p => p.me && p.leg?.status === 'planned' && !p.leg.ready).map(turn)}</div>
          {me && !people.find(p => p.me)?.leg && <Idle {...{ me, busy, act, k: key, errand: !!knock }} />}
          {asks.length > 0 && <Asked {...{ asks, busy, act, k: key }} />}
          {people.some(p => !p.me) && <Card title={t.onThisPhone}>
            <ul className="folk">{people.filter(p => !p.me).map(p => <li key={p.who.id}><span><b>{nameOf(p.who, t)}</b>, {t.floor(p.who.floor)}{p.who.trips ? `, ${t.flights(p.who.flights)}` : ''}</span>
              <button className="quietly" disabled={busy} onClick={() => act('set_resting', { p_key: p.key, p_resting: !p.who.resting })}>{p.who.resting ? t.carryAgain : t.sitOut}</button></li>)}</ul></Card>}
          {!board.demo && form !== 'other' && <button className="quietly" onClick={() => setForm('other')}>{t.forOther}</button>}
        </>}

        {result && !result.ok && !board.closed && (
          <Card title={t.broken(result.brokenAt)} tone="warn">
            <p>{t.brokenText([...new Set(result.knock)])}</p>
            {!board.demo && <Share url={share} />}
          </Card>)}

        {board.demo && !board.closed && (
          <Card title={open.length ? 'Try to break it' : 'Both bags are home'}>
            {open.length > 0 ? <>
              <div className="stack">
                <button onClick={() => next && setSilent(next.who)} disabled={!next || !!silent}>{silent ? `${nameOf(find(silent), t)} won’t answer` : next ? `Make ${nameOf(find(next.who), t)} miss a turn` : live.length ? 'Everyone has set off' : 'Working it out again…'}</button>
                <button onClick={cheat}>Send in an unfair plan</button>
                {!me && !form && <button onClick={() => setForm('start')}>Take a floor yourself</button>}
                <button onClick={() => setPaused(p => !p)}>{paused ? 'Carry on' : 'Pause'}</button>
              </div>
              {quiet && <p>{nameOf(find(quiet.who), t)} hasn’t come to floor {quiet.from}. {quietDue! > 0 ? `The turn is passed on in ${quietDue} s. A real board waits three minutes.` : 'Passing the turn on…'}</p>}
            </> : <p>The busiest neighbour climbed {t.flights(busiest)} in one trip. One person alone would have climbed {alone}. <a href="/">Start again</a></p>}
          </Card>)}

        {legs.length > 0 && (
          <section className="plan">
            <h2>{open.length ? t.planOpen(busiest) : t.planHome}</h2>
            {open.length > 0 && <p className="small">{t.alone(alone)}</p>}
            <ol>
              {legs.map(l => (
                <li key={l.id} className={l.status + (l.ready ? ' ready' : '')}>
                  <b>{l.who === board.me ? t.you : nameOf(find(l.who), t)}</b>
                  <span>{t.toFloor(l.from, l.to)}</span>
                  <span className="tags">{l.items.map(i => <i key={i.bag}>{label(i.bag)}</i>)}</span>
                  <span className="state">{l.status === 'done' ? t.done : l.status === 'climbing' ? t.climbing : l.ready ? t.upNext : t.flights(l.flights)}</span>
                  {!board.demo && !board.closed && l.status === 'planned' && l.ready && l.who !== board.me && (due(l) > 0
                    ? <em>{t.passIn(due(l) > 90 ? t.minutes(Math.ceil(due(l) / 60)) : t.seconds(due(l)))}</em>
                    : <button onClick={() => act('pass_turn', { p_leg: l.id })} disabled={busy}>{t.passNow}</button>)}
                </li>))}
            </ol>
          </section>)}

        {board.demo && <p className="verdict" aria-live="polite">{verdictText(verdict)}</p>}
        {!board.closed && board.opener && !board.demo && <button className="quietly" disabled={busy} onClick={() => confirm(t.closeSure) && act('close_board', key)}>{t.close}</button>}
      </div>

      <div className="section"><Stairwell board={board} pos={pos} silent={silent} /></div>
    </main>
  )
}

function verdictText(v: { ms: number; said: string; busiest: number } | null) {
  if (!v) return 'Every phone on this board works out the relay. The database checks each plan before it goes up.'
  if (v.said.startsWith('cheat:')) {
    const [, who, said] = v.said.split(':')
    return said === 'offline' ? 'That plan never reached the database. Check the connection.' : `This browser sent a plan where ${who} carries everything to the top. The database refused it: ${REFUSED[said] ?? said}.`
  }
  return v.said === 'ok' ? `This browser found the relay in ${v.ms < 1 ? 'under 1' : Math.round(v.ms)} ms. The database checked it and put it up.` : `This browser’s plan was turned down: ${REFUSED[v.said] ?? v.said}.`
}

const Card = ({ title, tone, tapped, children }: { title: string; tone?: string; tapped?: (e: MouseEvent) => void; children?: ReactNode }) => <section className={'card ' + (tone ?? '')} onClickCapture={tapped}><h2>{title}</h2>{children}</section>

/**
 * From the sticker to being on the list without typing: your floor, then what you can do.
 * The floor is remembered on this phone, so the next outage takes one tap less.
 */
function Start({ board, busy, act, done }: { board: Board; busy: boolean; act: Act; done: () => void }) {
  const { t } = usePrefs()
  const known = Number(keep.get('floor-' + board.name))
  const [floor, setFloor] = useState(known >= 1 && known <= board.floors ? known : 0)
  const [ask, setAsk] = useState(false)
  const [max, setMax] = useState(2), [hands, setHands] = useState(2), [name, setName] = useState('')
  const then = useRef<HTMLButtonElement>(null)
  const pick = (f: number) => { setFloor(f); keep.set('floor-' + board.name, String(f)); setTimeout(() => then.current?.focus(), 0) }
  if (!floor) return <FloorGrid floors={board.floors} title={t.whichFloor} pick={pick} />
  if (ask) return <AskForm {...{ board, floor, busy, act }} back={() => setAsk(false)} />
  return (
    <section className="card start">
      <h2>{t.floorName(floor)} <button className="quietly inline" onClick={() => setFloor(0)}>{t.change}</button></h2>
      <button ref={then} className="primary tall" disabled={busy} onClick={async () => {
        if (await act('join_board', { p_key: myKey(), p_name: name.trim() || `Floor ${floor}`, p_floor: floor, p_max_flights: max, p_hands: hands })) done()
      }}>{t.carryTwo(max)}</button>
      {floor > 1 && !board.demo && <button className="tall" onClick={() => setAsk(true)}>{t.needBags}</button>}
      <details><summary>{t.adjust}</summary>
        <Manage {...{ max, setMax, hands, setHands }} />
        <label>{t.firstName}<input value={name} onChange={e => setName(e.target.value)} maxLength={24} autoComplete="given-name" placeholder={t.nameHint} /></label>
      </details>
    </section>)
}

function FloorGrid({ floors, title, pick }: { floors: number; title: string; pick: (f: number) => void }) {
  const { t } = usePrefs()
  return (
    <section className="card"><h2 id="fg">{title}</h2>
      <div className="floors" role="group" aria-labelledby="fg">{Array.from({ length: floors }, (_, i) => floors - i).map(f => <button key={f} aria-label={t.floor(f)} onClick={() => pick(f)}>{f}</button>)}</div>
    </section>)
}

function Manage({ max, setMax, hands, setHands }: { max: number; setMax: (n: number) => void; hands: number; setHands: (n: number) => void }) {
  const { t } = usePrefs()
  return <>
    <label>{t.mostFlights}<select value={max} onChange={e => setMax(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}</select></label>
    <fieldset><legend>{t.bagsAtOnce}</legend>{[1, 2].map(n => <label key={n}><input type="radio" name="hands" checked={hands === n} onChange={() => setHands(n)} />{n === 1 ? t.one : t.two}</label>)}</fieldset>
    <p className="small">{t.comfortable}</p>
  </>
}

/** A neighbour with no phone joins through somebody else's. That phone holds a key of their own for them. */
function OtherForm({ board, busy, act, done }: { board: Board; busy: boolean; act: Act; done: () => void }) {
  const { t, lang } = usePrefs()
  const [max, setMax] = useState(2), [hands, setHands] = useState(2)
  const send = async (e: FormEvent<HTMLFormElement>) => {
    const f = fields(e), name = String(f.get('name')).trim(), floor = Number(f.get('floor')), o = addOther(board.code, name)
    if (!await act('join_board', { p_key: o.key, p_name: name, p_floor: floor, p_max_flights: max, p_hands: hands, p_no_phone: true })) return
    if (reachNow(board.code) === 'on') await buzzMe(board.code, [o.key], lang).catch(() => {})
    done()
  }
  return (
    <form className="card" onSubmit={send}>
      <h2>{t.forOtherTitle}</h2><p>{t.forOtherText}</p>
      <label>{t.theirName}<input name="name" maxLength={24} autoComplete="off" required /></label>
      <label>{t.theirFloor}<select name="floor" required defaultValue=""><option value="" disabled>–</option>{Array.from({ length: board.floors }, (_, i) => <option key={i}>{i + 1}</option>)}</select></label>
      <Manage {...{ max, setMax, hands, setHands }} />
      <div className="row"><button className="primary" disabled={busy}>{t.addThem}</button><button type="button" onClick={done}>{t.back}</button></div>
    </form>)
}

function AskForm({ board, floor, busy, act, back }: { board: Board; floor: number; busy: boolean; act: Act; back: () => void }) {
  const { t } = usePrefs()
  const [bags, setBags] = useState(1)
  const once = useRef(crypto.randomUUID())                 // the same ask sent twice is one ask
  return (
    <form className="card" onSubmit={async e => {
      const f = fields(e)
      await act('ask_for_help', { p_key: myKey(), p_name: String(f.get('name')).trim() || `Floor ${floor}`, p_floor: Number(f.get('floor')), p_door: f.get('door'), p_bags: bags, p_note: f.get('note'), p_once: once.current })
    }}>
      <h2>{t.askTitle}</h2>
      <fieldset><legend>{t.askBags}</legend>{[1, 2, 3, 4].map(n => <label key={n}><input type="radio" name="bags" checked={bags === n} onChange={() => setBags(n)} />{n}</label>)}</fieldset>
      <label>{t.askFloor}<select name="floor" defaultValue={floor}>{Array.from({ length: board.floors - 1 }, (_, i) => <option key={i}>{i + 2}</option>)}</select></label>
      <label>{t.askDoor}<input name="door" maxLength={12} placeholder="14C" autoComplete="off" required /></label>
      <label>{t.askName}<input name="name" maxLength={24} autoComplete="given-name" placeholder={t.nameHint} /></label>
      <label>{t.askNote}<input name="note" maxLength={80} placeholder={t.askNoteHint} /></label>
      <p className="small">{t.askPrivate}</p>
      <p className="small">{t.askOther}</p>
      <div className="row"><button className="primary" disabled={busy}>{t.askSend}</button><button type="button" onClick={back}>{t.back}</button></div>
    </form>)
}
const fields = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); return new FormData(e.currentTarget) }

/** How this phone will be told. Alerts are asked for only after a tap that says so, and "no" is a real answer. */
function ReachCard({ code, carrying, mine, asked, fail, refresh }: { code: string; carrying: boolean; mine: string[]; asked: boolean; fail: (e: unknown) => void; refresh: () => Promise<void> }) {
  const { t, lang } = usePrefs()
  const [reach, setReach] = useState<Reach>(() => reachNow(code))
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const keys = [...new Set([...mine, ...(asked ? [myKey()] : [])])], all = keys.join()
  const doing = async (f: () => Promise<unknown>) => { setBusy(true); try { await f() } catch (e) { fail(e) } finally { setBusy(false); setReach(reachNow(code)); refresh() } }
  // A neighbour added later, a new push address or another language: tell the board again.
  useEffect(() => { if (reachNow(code) === 'on') buzzMe(code, all.split(','), lang).catch(() => {}) }, [all, lang, code])
  useEffect(() => {
    if (reach !== 'awake') return
    rearm()
    const back = () => { if (!document.hidden) keepLit() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [reach])
  const awake = <button className="quietly" disabled={busy} onClick={() => doing(() => stayAwake(code))}>{t.reachNo}</button>
  if (reach === 'on') return (
    <section className="card calm"><p><b>{carrying ? t.reachOn : t.reachAsker}</b></p>
      <div className="row">
        <button className="quietly" disabled={busy || testing} onClick={() => doing(async () => { setTesting(true); setTimeout(() => setTesting(false), 20_000); if (await rpc<boolean>('try_buzz', { p_code: code, p_key: keys[0], p_wait_s: 8 })) ring(code) })}>{testing ? t.reachTesting : t.reachTest}</button>
        <button className="quietly" disabled={busy} onClick={() => doing(() => buzzNoMore(code, keys))}>{t.reachStop}</button></div>
    </section>)
  if (reach === 'awake') return <section className="card calm"><p><b>{t.awake}</b></p><button className="quietly" onClick={() => { letSleep(code); setReach(reachNow(code)) }}>{t.back}</button></section>
  if (reach === 'ask') return (
    <Card title={t.reachTitle}><p>{t.reachText}</p>
      <button className="primary tall" disabled={busy} onClick={() => doing(() => buzzMe(code, keys, lang))}>{carrying ? t.reachYes : t.reachAskerYes}</button>{carrying && awake}</Card>)
  if (!carrying) return null                              // somebody will be at the door anyway
  return <section className="card calm"><p>{reach === 'blocked' ? t.reachBlocked : reach === 'iphone' ? t.reachIphone : t.bad_phone}</p>{awake}</section>
}

function Idle({ me, busy, act, k, errand }: { me: Neighbour; busy: boolean; act: Act; k: { p_key: string }; errand: boolean }) {
  const { t } = usePrefs()
  if (me.resting) return <Card title={t.sittingOut}><p>{t.sittingText}</p><button disabled={busy} onClick={() => act('set_resting', { ...k, p_resting: false })}>{t.carryAgain}</button></Card>
  return <Card title={me.trips ? t.thanks(me.flights) : t.onList}>{!errand && <p>{t.onListText}</p>}<button className="quietly" disabled={busy} onClick={() => act('set_resting', { ...k, p_resting: true })}>{t.sitOut}</button></Card>
}

/** One turn: mine, or that of a neighbour whose taps go through this phone. */
function TurnCard({ board, leg, who, own, label, busy, act, k }: { board: Board; leg: BoardLeg; who: Neighbour; own: boolean; label: (id: string) => string; busy: boolean; act: Act; k: { p_key: string } }) {
  const { t } = usePrefs()
  const bags = leg.items.map(i => label(i.bag)), name = nameOf(who, t)
  // A card that has only just slid under a finger doesn't take the tap that was meant for something else.
  const shown = useRef(0)
  useLayoutEffect(() => { shown.current = performance.now() }, [leg.id, leg.status, !!leg.ready])
  const settle = (e: MouseEvent) => { if (performance.now() - shown.current < 600) { e.preventDefault(); e.stopPropagation() } }
  const last = leg.items.map(i => board.bags.find(b => b.id === i.bag)!).find(b => b.dest === leg.to && b.door), door = last?.door ?? null
  if (leg.status === 'climbing') return (
    <Card title={(own ? '' : `${name}: `) + t.carrying(bags, leg.to, door)} tone="turn" tapped={settle}>
      {leg.items.filter(i => i.to < leg.to).map(i => <p key={i.bag}>{t.leaveEarly(label(i.bag), i.to, board.bags.find(b => b.id === i.bag)?.door ?? null)}</p>)}
      {last?.note && <p>{t.says(last.who!, last.note)}</p>}
      <p>{t.takeTime}</p>
      <button className="primary tall" disabled={busy} onClick={() => act('drop_off', { ...k, p_leg: leg.id })}>{door ? t.delivered : t.onLanding(bags.length)}</button>
    </Card>)
  return (
    <Card title={leg.ready ? (own ? `${t.yourTurn} ${t.walk(who.floor, leg.from)}` : t.turnOf(name, who.floor)) : t.soon(leg.from, leg.to)} tone={leg.ready ? 'turn' : ''} tapped={settle}>
      <p>{leg.ready ? (own ? '' : t.walk(who.floor, leg.from) + ' ') + t.waiting(bags, leg.to, door) : t.soonText(bags, leg.from)} {t.willClimb(leg.flights)}</p>
      <div className="row">
        {leg.ready && <button className="primary tall" disabled={busy} onClick={() => act('pick_up', { ...k, p_leg: leg.id })}>{t.gotBags(bags.length)}</button>}
        <button disabled={busy} onClick={() => act('set_resting', { ...k, p_resting: true })}>{t.cant}</button>
      </div>
    </Card>)
}

function Asked({ asks, busy, act, k }: { asks: BoardBag[]; busy: boolean; act: Act; k: { p_key: string } }) {
  const { t } = usePrefs()
  const ids = [...new Set(asks.map(a => a.ask))]
  return <>{ids.map(id => {
    const bags = asks.filter(a => a.ask === id), home = bags.every(b => b.delivered), still = bags.every(b => b.at === 1 && !b.leg)
    return (
      <Card key={id} title={home ? t.atDoor(bags.length) : t.yourBags(bags[0].door ?? '')}>
        <ul className="track">{bags.map(b => (
          <li key={b.id}><i>{b.label}</i><progress max={b.dest - 1} value={b.at - 1} aria-label={t.bag(b.label)} /><span>{b.delivered ? t.isHome : b.leg ? t.leaving(b.at) : b.at === 1 ? t.inLobby : t.atFloor(b.at)}</span></li>))}</ul>
        {home && !bags.every(b => b.received) && <button className="primary tall" disabled={busy} onClick={async () => { for (const b of bags) if (!b.received) await act('got_it', { ...k, p_bag: b.id }) }}>{t.gotThem}</button>}
        {still && <button className="quietly" disabled={busy} onClick={() => act('cancel_ask', { ...k, p_ask: id })}>{t.cancelAsk}</button>}
      </Card>)
  })}</>
}

function Share({ url }: { url: string }) {
  const { t } = usePrefs()
  const [done, setDone] = useState(false)
  const text = t.shareText(url)
  return <button onClick={async () => { try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); setDone(true) } } catch { /* closed the sheet */ } }}>{done ? t.copied : t.share}</button>
}
