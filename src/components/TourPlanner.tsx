import { useEffect, useMemo, useState } from 'react'
import type { Place } from '../places'
import { fold } from '../text'
import {
  LONG_TOUR,
  MODES,
  TOUR_NAME_MAX,
  bestOrder,
  formatDistance,
  formatMinutes,
  pathMeters,
  travelMeters,
  travelMinutes,
  type LatLng,
  type Tour,
} from '../tour'
import { CloseIcon, DownIcon, RouteIcon, UpIcon } from './Icons'

interface Props {
  draft: Tour
  /** The list's places. */
  places: Place[]
  /** Where you are, if the browser shares it: the route starts there. */
  position: LatLng | null
  onChange: (tour: Tour) => void
  onSave: (tour: Tour) => void
  onStart: (tour: Tour) => void
  onClose: () => void
}

/** Plan a food tour: pick places from the list, get the shortest order, tweak it, save or start. */
export default function TourPlanner({ draft, places, position, onChange, onSave, onStart, onClose }: Props) {
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places])
  const stops = draft.stops.filter((s) => byId.has(s.placeId))
  const [picking, setPicking] = useState(stops.length === 0)

  const points = stops.map((s) => byId.get(s.placeId)!)
  const total = pathMeters(points, position ?? undefined)

  const optimize = (ids: string[]) => {
    const pts = ids.map((id) => byId.get(id)!)
    const order = bestOrder(pts, position ?? undefined)
    return order.map((i) => ids[i])
  }

  const setOrder = (ids: string[]) =>
    onChange({ ...draft, stops: ids.map((placeId) => ({ placeId, status: 'pending' as const })) })

  const move = (i: number, by: number) => {
    const ids = stops.map((s) => s.placeId)
    const j = i + by
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    setOrder(ids)
  }

  const remove = (id: string) => setOrder(stops.map((s) => s.placeId).filter((x) => x !== id))

  const name = draft.name.trim()
  const ready = name.length > 0 && stops.length > 0

  return (
    <section className="tour-panel" aria-labelledby="planner-title">
      <div className="sheet-grip" aria-hidden />
      <div className="tour-panel-head">
        <h2 id="planner-title" className="visually-hidden">
          Plan a food tour
        </h2>
        <input
          className="tour-name-input"
          aria-label="Tour name"
          value={draft.name}
          maxLength={TOUR_NAME_MAX}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
        />
        <button className="sheet-close" aria-label="Close planner" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div className="chips tour-modes" role="group" aria-label="Getting around by">
        {MODES.map((m) => (
          <button
            key={m.id}
            className="chip"
            aria-pressed={draft.mode === m.id}
            onClick={() => onChange({ ...draft, mode: m.id })}
          >
            {m.label}
          </button>
        ))}
      </div>

      {stops.length > 0 && (
        <p className="tour-total">
          {stops.length} stop{stops.length === 1 ? '' : 's'} · ~{formatDistance(total)} · ~
          {formatMinutes(travelMinutes(total, draft.mode))} getting around
          {position ? ' from where you are' : ''}
        </p>
      )}
      {stops.length >= LONG_TOUR && (
        <p className="tour-note">That’s a long tour. You could split it into two, but it’s up to you.</p>
      )}

      <ol className="tour-stops">
        {stops.map((s, i) => {
          const p = byId.get(s.placeId)!
          const prev = i === 0 ? position : byId.get(stops[i - 1].placeId)!
          const leg = prev ? travelMeters(prev, p) : null
          return (
            <li key={s.placeId} className="tour-stop">
              <span className="tour-num" aria-hidden>
                {i + 1}
              </span>
              <span className="place-row-text">
                <span className="place-row-name">{p.name}</span>
                <span className="place-row-meta">
                  {[leg !== null ? `${formatDistance(leg)}${i === 0 ? ' from you' : ''}` : null, p.cuisine]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="tour-stop-tools">
                <button className="icon-btn" aria-label={`Move ${p.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <UpIcon />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`Move ${p.name} down`}
                  disabled={i === stops.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <DownIcon />
                </button>
                <button className="icon-btn" aria-label={`Remove ${p.name} from the tour`} onClick={() => remove(s.placeId)}>
                  <CloseIcon size={16} />
                </button>
              </span>
            </li>
          )
        })}
      </ol>

      <div className="tour-tools">
        <button className="link-btn" onClick={() => setPicking(true)}>
          + Add places
        </button>
        {stops.length > 2 && (
          <button className="link-btn" onClick={() => setOrder(optimize(stops.map((s) => s.placeId)))}>
            <RouteIcon size={16} /> Shortest order
          </button>
        )}
      </div>

      <div className="sheet-actions">
        <button className="status-btn" disabled={!ready} onClick={() => onSave({ ...draft, name })}>
          Save
        </button>
        <button className="status-btn tour-start" disabled={!ready} onClick={() => onStart({ ...draft, name })}>
          Start tour
        </button>
      </div>

      {picking && (
        <PlacePicker
          places={places}
          chosen={stops.map((s) => s.placeId)}
          onDone={(ids) => {
            setPicking(false)
            const kept = stops.map((s) => s.placeId).filter((id) => ids.includes(id))
            const added = ids.filter((id) => !kept.includes(id))
            // New places: the whole tour gets the shortest order again.
            setOrder(added.length ? optimize([...kept, ...added]) : kept)
          }}
          onCancel={() => setPicking(false)}
        />
      )}
    </section>
  )
}

/** Choose which of the list's places go on the tour (wishlist first). */
function PlacePicker({
  places,
  chosen,
  onDone,
  onCancel,
}: {
  places: Place[]
  chosen: string[]
  onDone: (ids: string[]) => void
  onCancel: () => void
}) {
  const [picked, setPicked] = useState<string[]>(chosen)
  const [query, setQuery] = useState('')
  const [onlyWishlist, setOnlyWishlist] = useState(true)

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onCancel])

  const q = fold(query.trim())
  const shown = places
    .filter((p) => !onlyWishlist || p.status === 'wishlist' || picked.includes(p.id))
    .filter((p) => !q || fold([p.name, p.cuisine, p.address, ...(p.tags ?? [])].filter(Boolean).join(' ')).includes(q))
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'wishlist' ? -1 : 1))

  const toggle = (id: string) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal tour-picker" role="dialog" aria-modal="true" aria-labelledby="picker-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="picker-title">Add places</h2>
          <button className="icon-btn" aria-label="Close" onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>
        <div className="places-tools">
          <label className="places-search">
            <span className="visually-hidden">Search places</span>
            <input type="search" placeholder="Search name, dish, tag" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
        <label className="toggle-row">
          <input type="checkbox" checked={onlyWishlist} onChange={(e) => setOnlyWishlist(e.target.checked)} />
          <span>Only the wishlist</span>
        </label>
        <ul className="picker-list">
          {shown.map((p) => (
            <li key={p.id}>
              <label className={`picker-row${p.status === 'visited' ? ' is-visited' : ''}`}>
                <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                <span className={`place-badge badge-${p.status}`} aria-hidden />
                <span className="place-row-text">
                  <span className="place-row-name">{p.name}</span>
                  <span className="place-row-meta">
                    {[p.status === 'visited' ? 'Visited' : null, p.cuisine].filter(Boolean).join(' · ') || ' '}
                  </span>
                </span>
              </label>
            </li>
          ))}
          {shown.length === 0 && <li className="tour-note">No places match.</li>}
        </ul>
        <div className="modal-actions">
          <button className="account-btn secondary" onClick={onCancel}>
            Cancel
          </button>
          <button className="account-btn tours-new" onClick={() => onDone(picked)}>
            Done ({picked.length})
          </button>
        </div>
      </div>
    </div>
  )
}
