import { useEffect } from 'react'
import type { Place } from '../places'
import { formatDistance, formatMinutes, pathMeters, type Tour } from '../tour'
import { CloseIcon } from './Icons'
import { Stars } from './ReviewBox'

interface Props {
  tour: Tour
  places: Place[]
  /** Shared list: show your own rating of each place (from its members' reviews). */
  uid?: string
  shared: boolean
  onPlanAgain: (placeIds: string[]) => void
  onClose: () => void
}

/** After a tour: what you ate, how far you went, how long it took, and the places you skipped. */
export default function TourSummary({ tour, places, uid, shared, onPlanAgain, onClose }: Props) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])

  const byId = new Map(places.map((p) => [p.id, p]))
  const done = tour.stops.filter((s) => s.status === 'done' && byId.has(s.placeId))
  const skipped = tour.stops.filter((s) => s.status !== 'done' && byId.has(s.placeId))
  const distance = pathMeters(done.map((s) => byId.get(s.placeId)!), tour.start)
  const end = tour.endedAt ?? Date.now()
  const duration = tour.startedAt ? (end - tour.startedAt) / 60000 : null
  const ratingOf = (p: Place) => (shared ? (uid ? p.reviews?.[uid]?.rating : undefined) : p.rating)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tour-summary" role="dialog" aria-modal="true" aria-labelledby="summary-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="summary-title">{tour.name}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <dl className="tour-stats">
          <div>
            <dt>Eaten</dt>
            <dd>{done.length}</dd>
          </div>
          <div>
            <dt>Skipped</dt>
            <dd>{skipped.length}</dd>
          </div>
          <div>
            <dt>Distance</dt>
            <dd>~{formatDistance(distance)}</dd>
          </div>
          {duration !== null && (
            <div>
              <dt>Time</dt>
              <dd>{formatMinutes(duration)}</dd>
            </div>
          )}
        </dl>
        {done.length > 0 && (
          <ol className="tour-stops">
            {done.map((s, i) => {
              const p = byId.get(s.placeId)!
              const rating = ratingOf(p)
              return (
                <li key={s.placeId} className="tour-stop is-done">
                  <span className="tour-num" aria-hidden>
                    {i + 1}
                  </span>
                  <span className="place-row-text">
                    <span className="place-row-name">{p.name}</span>
                    <span className="place-row-meta">{s.doneByName ? `Checked in by ${s.doneByName}` : (p.cuisine ?? ' ')}</span>
                  </span>
                  {rating ? <Stars value={rating} size={13} /> : <span className="tour-note">Not rated</span>}
                </li>
              )
            })}
          </ol>
        )}
        <div className="modal-actions">
          {skipped.length > 0 && (
            <button className="account-btn secondary" onClick={() => onPlanAgain(skipped.map((s) => s.placeId))}>
              Plan another tour ({skipped.length})
            </button>
          )}
          <button className="account-btn tours-new" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
