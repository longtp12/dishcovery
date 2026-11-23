import { useMemo, useState } from 'react'
import type { Place } from '../places'
import {
  directionsUrl,
  formatDistance,
  formatMinutes,
  nextStop,
  progress,
  travelMeters,
  travelMinutes,
  type LatLng,
  type Tour,
  type TourStop,
} from '../tour'
import { CheckIcon, CloseIcon, DirectionsIcon, RouteIcon, SkipIcon } from './Icons'

interface Props {
  tour: Tour
  /** The list's places. */
  places: Place[]
  position: LatLng | null
  onCheckIn: (stop: TourStop) => void
  onSkip: (stop: TourStop) => void
  onOptimize: () => void
  onOpenPlace: (placeId: string) => void
  onEnd: () => void
  onSummary: () => void
  onExit: () => void
}

/** Tour mode on the map: the bar at the top and the card for the next stop at the bottom. */
export default function TourRunner({
  tour,
  places,
  position,
  onCheckIn,
  onSkip,
  onOptimize,
  onOpenPlace,
  onEnd,
  onSummary,
  onExit,
}: Props) {
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places])
  const exists = (id: string) => byId.has(id)
  const [expanded, setExpanded] = useState(false)
  const stats = progress(tour, exists)
  const next = nextStop(tour, exists)
  const place = next && byId.get(next.placeId)

  // Distance to the next stop: from you, or else from the last place you ate at.
  const lastDone = [...tour.stops].reverse().find((s) => s.status === 'done' && exists(s.placeId))
  const from = position ?? (lastDone ? byId.get(lastDone.placeId) : undefined) ?? tour.start
  const leg = place && from ? travelMeters(from, place) : null

  return (
    <>
      <div className="tour-bar" role="region" aria-label="Food tour">
        <div className="tour-bar-text">
          <span className="tour-bar-name">{tour.name}</span>
          <span className="tour-bar-progress">
            {stats.done + stats.skipped}/{stats.total}
            {stats.skipped ? ` · ${stats.skipped} skipped` : ''}
          </span>
        </div>
        <button className="icon-btn" aria-label="Leave tour mode (the tour keeps going)" onClick={onExit}>
          <CloseIcon />
        </button>
      </div>

      <section className="tour-panel tour-card" aria-live="polite">
        <div className="sheet-grip" aria-hidden />
        {place && next ? (
          <>
            <p className="tour-kicker">
              Next · stop {tour.stops.filter((s) => exists(s.placeId)).indexOf(next) + 1} of {stats.total}
            </p>
            <button className="tour-next-name" onClick={() => onOpenPlace(place.id)}>
              {place.name}
            </button>
            <p className="place-row-meta tour-next-meta">
              {[
                place.cuisine,
                leg !== null ? `~${formatDistance(leg)} · ~${formatMinutes(travelMinutes(leg, tour.mode))}` : null,
                place.status === 'visited' ? 'Been here before' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {place.openingHours && <p className="tour-hours">Hours: {place.openingHours}</p>}
            <a className="account-btn secondary tour-directions" href={directionsUrl(place, tour.mode)} target="_blank" rel="noreferrer">
              <DirectionsIcon /> Directions
            </a>
            <div className="sheet-actions">
              <button className="status-btn" onClick={() => onSkip(next)}>
                <SkipIcon /> Skip
              </button>
              <button className="status-btn status-visited is-on" onClick={() => onCheckIn(next)}>
                <CheckIcon size={18} /> Ate here
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="tour-kicker">{tour.status === 'done' ? 'Tour finished' : 'No stops left'}</p>
            <p className="tour-next-name tour-finished">
              {stats.done} place{stats.done === 1 ? '' : 's'} eaten{stats.skipped ? `, ${stats.skipped} skipped` : ''}
            </p>
            <div className="sheet-actions">
              <button className="status-btn" onClick={onExit}>
                Back to map
              </button>
              <button className="status-btn status-visited is-on" onClick={onSummary}>
                See summary
              </button>
            </div>
          </>
        )}

        <div className="sheet-links">
          <button onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
            {expanded ? 'Hide stops' : 'All stops'}
          </button>
          {stats.left > 2 && (
            <button onClick={onOptimize}>
              <RouteIcon size={16} /> Shortest order from here
            </button>
          )}
          {tour.status !== 'done' && (
            <button className="link-danger" onClick={() => confirm(`End “${tour.name}” now?`) && onEnd()}>
              End tour
            </button>
          )}
        </div>

        {expanded && (
          <ol className="tour-stops tour-stops-run">
            {tour.stops.map((s, i) => {
              const p = byId.get(s.placeId)
              return (
                <li key={s.placeId} className={`tour-stop is-${p ? s.status : 'removed'}${s === next ? ' is-next' : ''}`}>
                  <span className="tour-num" aria-hidden>
                    {s.status === 'done' ? '✓' : s.status === 'skipped' || !p ? '–' : i + 1}
                  </span>
                  <span className="place-row-text">
                    <span className="place-row-name">{p ? p.name : 'Removed from list'}</span>
                    <span className="place-row-meta">
                      {!p
                        ? 'Not counted'
                        : s.status === 'done'
                          ? `Ate here${s.doneByName ? ` · ${s.doneByName}` : ''}`
                          : s.status === 'skipped'
                            ? 'Skipped'
                            : (p.cuisine ?? ' ')}
                    </span>
                  </span>
                </li>
              )
            })}
          </ol>
        )}
      </section>
    </>
  )
}
