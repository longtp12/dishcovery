import { useEffect } from 'react'
import { progress, type Tour } from '../tour'
import { CloseIcon, RouteIcon, TrashIcon } from './Icons'

interface Props {
  /** The list's name. */
  title: string
  tours: Tour[]
  /** Whether a place is still in the list (removed places don't count). */
  exists: (placeId: string) => boolean
  canPlan: boolean
  onNew: () => void
  onOpen: (tour: Tour) => void
  onDelete: (tour: Tour) => void
  onClose: () => void
}

const formatDate = (ts: number) =>
  new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

const SECTIONS = [
  { status: 'active', title: 'In progress' },
  { status: 'planned', title: 'Planned' },
  { status: 'done', title: 'Done' },
] as const

/** The food tours of one list: the one in progress first, then planned ones, then past ones. */
export default function ToursView({ title, tours, exists, canPlan, onNew, onOpen, onDelete, onClose }: Props) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <section className="places-view tours-view" aria-labelledby="tours-title">
      <header className="places-head">
        <div className="places-title-row">
          <h1 id="tours-title">Food tours</h1>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <p className="tours-sub">
          Pick places from “{title}”, get the shortest route, and check in as you eat your way through.
        </p>
        <button className="account-btn tours-new" onClick={onNew} disabled={!canPlan}>
          <RouteIcon /> New tour
        </button>
        {!canPlan && <p className="tours-sub">Save a few places to this list first.</p>}
      </header>

      {tours.length === 0 ? (
        <p className="places-empty">No tours yet.</p>
      ) : (
        SECTIONS.map(({ status, title: heading }) => {
          const group = tours.filter((t) => t.status === status)
          if (!group.length) return null
          return (
            <div key={status} className="tours-section">
              <h2>{heading}</h2>
              <ul className="places-list">
                {group.map((t) => {
                  const p = progress(t, exists)
                  const when = t.endedAt ?? t.startedAt ?? t.createdAt
                  const meta =
                    t.status === 'planned'
                      ? `${p.total} stop${p.total === 1 ? '' : 's'}`
                      : `${p.done}/${p.total} eaten${p.skipped ? ` · ${p.skipped} skipped` : ''}`
                  return (
                    <li key={t.id} className="tour-row-wrap">
                      <button className="place-row" onClick={() => onOpen(t)}>
                        <span className={`place-badge tour-badge-${t.status}`} aria-hidden />
                        <span className="place-row-text">
                          <span className="place-row-name">{t.name}</span>
                          <span className="place-row-meta">
                            {meta} · {formatDate(when)}
                            {t.createdByName ? ` · by ${t.createdByName}` : ''}
                          </span>
                        </span>
                      </button>
                      <button
                        className="icon-btn tour-row-delete"
                        aria-label={`Delete ${t.name}`}
                        onClick={() => confirm(`Delete “${t.name}”? The places stay in the list.`) && onDelete(t)}
                      >
                        <TrashIcon />
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })
      )}
    </section>
  )
}
