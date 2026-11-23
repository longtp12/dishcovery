import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { Cloud, CloudUser } from './cloud'
import type { Tour, TourStop } from './tour'

const MINE = 'mine'
const STORAGE_KEY = 'dishcovery.tours.v1'
/** Tours moved into a cloud account are kept here too, just in case. */
const BACKUP_KEY = 'dishcovery.tours.backup.v1'

function read(key = STORAGE_KEY): Tour[] {
  try {
    const raw = localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function write(tours: Tour[], key = STORAGE_KEY) {
  try {
    localStorage.setItem(key, JSON.stringify(tours))
  } catch {
    // storage full or unavailable; keep in memory for this session
  }
}

/**
 * Food tours of every list you can see. Signed in: users/{uid}/tours and lists/{id}/tours in
 * Firestore (synced live, cached offline). Signed out: this browser, for your own places only.
 * Used by usePlaces, which shares its Firebase connection and signed-in user.
 */
export function useTours(
  cloudRef: RefObject<Cloud | null>,
  user: CloudUser | null,
  listIds: string,
  setMessage: (m: string) => void,
) {
  const [localTours, setLocalTours] = useState<Tour[]>(() => read())
  const [cloudTours, setCloudTours] = useState<Record<string, Tour[]>>({})

  useEffect(() => write(localTours), [localTours])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === STORAGE_KEY && setLocalTours(read())
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Signed in: move this browser's tours into the account (after the places, which keep their ids).
  useEffect(() => {
    const c = cloudRef.current
    if (!user || !c) return
    const local = read()
    if (!local.length) return
    c.migrateTours(user.uid, local)
      .then(() => {
        write([...read(BACKUP_KEY), ...local], BACKUP_KEY)
        setLocalTours([])
      })
      .catch(() => {})
  }, [user, cloudRef])

  // Signed in: follow the tours of your places and of every shared list.
  useEffect(() => {
    const c = cloudRef.current
    if (!user || !c) {
      setCloudTours({})
      return
    }
    const scopes = [MINE, ...(listIds ? listIds.split(',') : [])]
    let stopped = false
    const timers: ReturnType<typeof setTimeout>[] = []
    const unsubs = new Map<string, () => void>()
    // A just-created list may not be readable yet: retry a few times, as for its places.
    const watch = (s: string, attempt = 0) => {
      unsubs.set(
        s,
        c.watchTours(user.uid, s, (ts) => setCloudTours((prev) => ({ ...prev, [s]: ts })), () => {
          if (stopped || attempt >= 5) return
          timers.push(setTimeout(() => !stopped && watch(s, attempt + 1), 1000 * 2 ** attempt))
        }),
      )
    }
    scopes.forEach((s) => watch(s))
    return () => {
      stopped = true
      timers.forEach(clearTimeout)
      unsubs.forEach((u) => u())
    }
  }, [user, listIds, cloudRef])

  const toursIn = useCallback(
    (s: string): Tour[] => (user ? (cloudTours[s] ?? []) : s === MINE ? localTours : []),
    [user, cloudTours, localTours],
  )

  /** Saves a whole tour (create, rename, re-order, start). */
  const putTour = useCallback(
    (s: string, tour: Tour) => {
      const next = { ...tour, updatedAt: Date.now() }
      const c = cloudRef.current
      if (user && c) {
        // Show it straight away; the snapshot listener confirms it.
        setCloudTours((prev) => ({ ...prev, [s]: [next, ...(prev[s] ?? []).filter((t) => t.id !== next.id)] }))
        c.putTour(user.uid, s, next).catch(() => setMessage(`Couldn’t save “${tour.name}”.`))
      } else if (s === MINE) {
        setLocalTours((prev) => [next, ...prev.filter((t) => t.id !== next.id)])
      }
    },
    [user, cloudRef, setMessage],
  )

  /** Changes one stop (check-in, skip, undo), and optionally the tour's status. */
  const patchStop = useCallback(
    (s: string, tour: Tour, stop: TourStop, tourPatch?: Partial<Pick<Tour, 'status' | 'endedAt'>>) => {
      const local = (t: Tour): Tour =>
        t.id !== tour.id
          ? t
          : {
              ...t,
              ...tourPatch,
              stops: t.stops.map((x) => (x.placeId === stop.placeId ? stop : x)),
              updatedAt: Date.now(),
            }
      const c = cloudRef.current
      if (user && c) {
        setCloudTours((prev) => ({ ...prev, [s]: (prev[s] ?? []).map(local) }))
        c.patchStop(user.uid, s, tour.id, stop, tourPatch).catch(() => setMessage('Couldn’t update the tour.'))
      } else if (s === MINE) {
        setLocalTours((prev) => prev.map(local))
      }
    },
    [user, cloudRef, setMessage],
  )

  const deleteTour = useCallback(
    (s: string, id: string) => {
      const c = cloudRef.current
      if (user && c) {
        setCloudTours((prev) => ({ ...prev, [s]: (prev[s] ?? []).filter((t) => t.id !== id) }))
        c.deleteTour(user.uid, s, id).catch(() => setMessage('Couldn’t delete that tour.'))
      } else if (s === MINE) {
        setLocalTours((prev) => prev.filter((t) => t.id !== id))
      }
    },
    [user, cloudRef, setMessage],
  )

  return { toursIn, putTour, patchStop, deleteTour }
}
