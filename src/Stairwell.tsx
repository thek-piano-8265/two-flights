import { unnamed, type Board, type BoardBag } from './lib/api'
import { usePrefs } from './prefs'

const W = 480, H = 54, L = 150, R = 330, LAND = 46, STEPS = 9
const left = (f: number) => f % 2 === 1
const edge = (f: number) => (left(f) ? L : R)
const centre = (f: number) => (left(f) ? L - LAND / 2 : R + LAND / 2)

/** A point on the stairs for a floor number with a fraction. */
function point(f: number, floors: number) {
  const g = Math.min(Math.floor(f), floors), t = f - g
  const y = (n: number) => (floors - n) * H + H - 5
  if (t === 0 || g >= floors) return { x: centre(g), y: y(g) }
  if (t < 0.12) return { x: centre(g) + (edge(g) - centre(g)) * (t / 0.12), y: y(g) }
  if (t > 0.88) return { x: edge(g + 1) + (centre(g + 1) - edge(g + 1)) * ((t - 0.88) / 0.12), y: y(g + 1) }
  const k = (t - 0.12) / 0.76
  return { x: edge(g) + (edge(g + 1) - edge(g)) * k, y: y(g) - H * k }
}

function flight(g: number, floors: number) {
  const x0 = edge(g), x1 = edge(g + 1), y0 = (floors - g) * H + H - 5, dx = (x1 - x0) / STEPS, dy = H / STEPS
  let d = `M${x0} ${y0}`
  for (let i = 0; i < STEPS; i++) d += `v${-dy}h${dx}`
  return { steps: d + `v7L${x0} ${y0 + 7}Z`, rail: `M${x0} ${y0 - 24}L${x1} ${y0 - H - 24}` }
}

const Bag = ({ x, y, g }: { x: number; y: number; g: BoardBag }) => (
  <g transform={`translate(${x} ${y})`} className={g.delivered ? 'bag home' : 'bag'}>
    <path d="M-4.5 -14v-3a4.5 4.5 0 0 1 9 0v3" className="handle" />
    <rect x={-8} y={-14} width={16} height={14} rx={1.5} />
    <text y={-3.4}>{g.label}</text>
  </g>
)

export function Stairwell({ board, pos, silent }: { board: Board; pos: Record<string, number>; silent?: string | null }) {
  const { t } = usePrefs()
  const { floors } = board, rows = Array.from({ length: floors }, (_, i) => floors - i)
  const open = board.bags.filter(b => !b.delivered)
  const dests = new Set(board.bags.map(b => b.dest))
  const climbed = (g: number) => board.legs.some(l => (l.status === 'done' && l.from <= g && l.to > g) || (l.status === 'climbing' && l.from <= g && (pos[l.who] ?? l.from) >= g + 0.9))
  const planned = (g: number) => board.legs.some(l => l.status !== 'done' && l.from <= g && l.to > g)

  // Bags stand on landings, or hang off whoever is climbing with them.
  const carried = new Map<string, BoardBag[]>(), standing = new Map<number, BoardBag[]>()
  for (const b of board.bags) {
    const leg = b.leg ? board.legs.find(l => l.id === b.leg) : undefined, item = leg?.items.find(i => i.bag === b.id)
    const f = leg ? pos[leg.who] ?? leg.from : b.at
    if (leg && item && f < item.to) carried.set(leg.who, [...(carried.get(leg.who) ?? []), b])
    else { const at = item ? item.to : b.at; standing.set(at, [...(standing.get(at) ?? []), b]) }
  }
  const where = open.length ? t.bagsNow(open.map(b => [b.label, b.at])) : board.bags.length ? t.planHome + '.' : ''

  return (
    <svg className="stairwell" viewBox={`0 0 ${W} ${floors * H}`} role="img" aria-label={`${t.drawing(board.name, floors)} ${where}`}>
      {rows.map(f => {
        const y = (floors - f) * H, people = board.neighbours.filter(n => n.floor === f), l = left(f)
        const known = people.filter(n => !unnamed(n)), more = people.length - Math.min(known.length, 2)
        const names = known.slice(0, 2).map(n => n.name).join(', ') + (more > 0 && known.length ? ` +${more}` : '')
        return (
          <g key={f}>
            <rect y={y} width={W} height={H} className="wall" />
            <rect y={y + H - 21} width={W} height={21} className="dado" />
            <rect y={y + H - 5} x={l ? 0 : R} width={l ? L : W - R} height={5} className="slab" />
            <text x={l ? 12 : W - 12} y={y + 27} className="numeral" textAnchor={l ? 'start' : 'end'}>{f}</text>
            {names && <text x={l ? 12 : W - 12} y={y + H - 11} className="name" textAnchor={l ? 'start' : 'end'}>{names}</text>}
            {dests.has(f) && <path className="door" d={`M${l ? 84 : W - 100} ${y + H - 5}v-34h16v34z`} />}
          </g>
        )
      })}
      {rows.slice(1).map(g => {
        const { steps, rail } = flight(g, floors)
        return <g key={g} className={climbed(g) ? 'flight done' : planned(g) ? 'flight plan' : 'flight'}><path d={steps} className="steps" /><path d={rail} className="rail" /></g>
      })}
      {[...standing].map(([f, bags]) => bags.map((b, i) => {
        const p = point(f, floors), out = left(f) ? 1 : -1
        return <Bag key={b.id} g={b} x={p.x + out * (12 - (i % 3) * 18)} y={p.y - Math.floor(i / 3) * 15} />
      }))}
      {board.neighbours.map(n => {
        const f = pos[n.id] ?? n.floor, p = point(f, floors), with_ = carried.get(n.id) ?? []
        const mates = board.neighbours.filter(m => (pos[m.id] ?? m.floor) === f), i = mates.indexOf(n)
        const x = p.x + (Number.isInteger(f) ? (left(f) ? -1 : 1) * (24 + i * 13) : 0)
        const quiet = silent === n.id && board.legs.some(l => l.who === n.id && l.status === 'planned' && l.ready)
        return (
          <g key={n.id} transform={`translate(${x} ${p.y})`} className={'person' + (n.resting ? ' resting' : '') + (n.id === board.me ? ' me' : '')}>
            <path d="M-5.5 0v-15a5.5 5.5 0 0 1 11 0V0z" /><circle cy={-26} r={4.8} />
            {quiet && <text className="quiet" y={-34}>no answer</text>}
            {with_.map((b, k) => <Bag key={b.id} g={b} x={k % 2 ? 12 : -12} y={0} />)}
          </g>
        )
      })}
    </svg>
  )
}
