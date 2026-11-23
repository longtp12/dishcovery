/**
 * Food tours: a planned outing through some places of one list (your places or a shared list).
 * Everything here is pure (no React, no Firebase) so it can be unit-tested: see unit/tour.test.mjs.
 */

export type TourStatus = 'planned' | 'active' | 'done'
export type StopStatus = 'pending' | 'done' | 'skipped'
export type TravelMode = 'motorbike' | 'walking' | 'driving'

export interface TourStop {
  /** A Place.id in the same list. */
  placeId: string
  status: StopStatus
  doneAt?: number
  /** Shared lists: who checked in or skipped it. */
  doneBy?: string
  doneByName?: string
}

export interface LatLng {
  lat: number
  lng: number
}

export interface Tour {
  id: string
  name: string
  status: TourStatus
  mode: TravelMode
  /** In the order you go. */
  stops: TourStop[]
  /** Where you were when you pressed Start, if the browser shared it. */
  start?: LatLng
  createdAt: number
  createdBy?: string
  createdByName?: string
  startedAt?: number
  endedAt?: number
  updatedAt: number
}

export const TOUR_NAME_MAX = 80
/** From this many stops the planner suggests splitting the tour (it never blocks). */
export const LONG_TOUR = 20
/** Up to this many stops the order is exactly the shortest; above it, a fast near-shortest order. */
export const EXACT_LIMIT = 12

export const MODES: { id: TravelMode; label: string }[] = [
  { id: 'motorbike', label: 'Motorbike' },
  { id: 'walking', label: 'Walking' },
  { id: 'driving', label: 'Car' },
]

/** Average city speeds, km/h. Rough on purpose: the UI always shows estimates with "~". */
const SPEED_KMH: Record<TravelMode, number> = { walking: 4.5, motorbike: 20, driving: 15 }
/** Streets aren't straight lines: straight-line distance times this is closer to the real route. */
const DETOUR = 1.3

/** Straight-line distance in metres (haversine). */
export function straightMeters(a: LatLng, b: LatLng): number {
  const R = 6371000
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Estimated travel distance in metres. */
export const travelMeters = (a: LatLng, b: LatLng) => straightMeters(a, b) * DETOUR

/** Estimated travel time in minutes. */
export const travelMinutes = (meters: number, mode: TravelMode) => (meters / 1000 / SPEED_KMH[mode]) * 60

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} m`
  return `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`
}

export function formatMinutes(min: number): string {
  const m = Math.max(1, Math.round(min))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}

/** Total estimated distance of going through the points in order (from `from`, if given). */
export function pathMeters(points: LatLng[], from?: LatLng): number {
  const all = from ? [from, ...points] : points
  let sum = 0
  for (let i = 1; i < all.length; i++) sum += travelMeters(all[i - 1], all[i])
  return sum
}

/**
 * The order (indexes into `points`) that visits every point with the shortest total distance,
 * starting from `from` when given (your location), otherwise from whichever point is best.
 * No return trip. Exact for up to EXACT_LIMIT points; above that, nearest neighbour + 2-opt.
 */
export function bestOrder(points: LatLng[], from?: LatLng): number[] {
  const n = points.length
  if (n <= 2) {
    if (n === 2 && from && straightMeters(from, points[1]) < straightMeters(from, points[0])) return [1, 0]
    return points.map((_, i) => i)
  }
  const d = points.map((a) => points.map((b) => straightMeters(a, b)))
  const startCost = (i: number) => (from ? straightMeters(from, points[i]) : 0)
  return n <= EXACT_LIMIT ? heldKarp(n, d, startCost) : twoOpt(nearestNeighbour(n, d, startCost), d, startCost)
}

/** Shortest open path through all points (dynamic programming over subsets): O(2^n · n²). */
function heldKarp(n: number, d: number[][], startCost: (i: number) => number): number[] {
  const full = (1 << n) - 1
  const cost = new Float64Array((1 << n) * n).fill(Infinity)
  const prev = new Int8Array((1 << n) * n).fill(-1)
  for (let i = 0; i < n; i++) cost[(1 << i) * n + i] = startCost(i)
  for (let mask = 1; mask <= full; mask++) {
    for (let last = 0; last < n; last++) {
      const c = cost[mask * n + last]
      if (c === Infinity || !(mask & (1 << last))) continue
      for (let next = 0; next < n; next++) {
        if (mask & (1 << next)) continue
        const m2 = mask | (1 << next)
        const c2 = c + d[last][next]
        if (c2 < cost[m2 * n + next]) {
          cost[m2 * n + next] = c2
          prev[m2 * n + next] = last
        }
      }
    }
  }
  let last = 0
  for (let i = 1; i < n; i++) if (cost[full * n + i] < cost[full * n + last]) last = i
  const order: number[] = []
  let mask = full
  while (last !== -1) {
    order.push(last)
    const p = prev[mask * n + last]
    mask &= ~(1 << last)
    last = p
  }
  return order.reverse()
}

function nearestNeighbour(n: number, d: number[][], startCost: (i: number) => number): number[] {
  let best: number[] = []
  let bestLen = Infinity
  // Try every first stop (cheap enough for a few hundred stops) and keep the shortest.
  for (let first = 0; first < n; first++) {
    const seen = new Uint8Array(n)
    const order = [first]
    seen[first] = 1
    let len = startCost(first)
    for (let k = 1; k < n; k++) {
      const cur = order[k - 1]
      let pick = -1
      for (let j = 0; j < n; j++) if (!seen[j] && (pick < 0 || d[cur][j] < d[cur][pick])) pick = j
      seen[pick] = 1
      order.push(pick)
      len += d[cur][pick]
    }
    if (len < bestLen) {
      bestLen = len
      best = order
    }
  }
  return best
}

function openLength(order: number[], d: number[][], startCost: (i: number) => number): number {
  let len = startCost(order[0])
  for (let i = 1; i < order.length; i++) len += d[order[i - 1]][order[i]]
  return len
}

/** Reverses segments while that shortens the path. */
function twoOpt(order: number[], d: number[][], startCost: (i: number) => number): number[] {
  let best = order.slice()
  let bestLen = openLength(best, d, startCost)
  let improved = true
  for (let round = 0; improved && round < 50; round++) {
    improved = false
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const next = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)]
        const len = openLength(next, d, startCost)
        if (len < bestLen - 1e-6) {
          best = next
          bestLen = len
          improved = true
        }
      }
    }
  }
  return best
}

/**
 * Re-orders a running tour: stops already done or skipped keep their place at the front;
 * the pending ones get the shortest order from `from` (your location) or the last stop you finished.
 */
export function optimizeStops(stops: TourStop[], where: (placeId: string) => LatLng | undefined, from?: LatLng): TourStop[] {
  const finished = stops.filter((s) => s.status !== 'pending')
  const pending = stops.filter((s) => s.status === 'pending' && where(s.placeId))
  const missing = stops.filter((s) => s.status === 'pending' && !where(s.placeId))
  const lastDone = [...finished].reverse().find((s) => s.status === 'done' && where(s.placeId))
  const origin = from ?? (lastDone ? where(lastDone.placeId) : undefined)
  const order = bestOrder(pending.map((s) => where(s.placeId)!), origin)
  return [...finished, ...order.map((i) => pending[i]), ...missing]
}

/** The next stop to go to, or undefined when none are left. */
export const nextStop = (tour: Tour, exists: (placeId: string) => boolean) =>
  tour.stops.find((s) => s.status === 'pending' && exists(s.placeId))

export function progress(tour: Tour, exists: (placeId: string) => boolean) {
  const live = tour.stops.filter((s) => exists(s.placeId))
  return {
    total: live.length,
    done: live.filter((s) => s.status === 'done').length,
    skipped: live.filter((s) => s.status === 'skipped').length,
    left: live.filter((s) => s.status === 'pending').length,
  }
}

/** Google Maps directions to a place (a plain link: free, no API key). Google's links have no motorbike mode. */
export function directionsUrl(to: LatLng, mode: TravelMode): string {
  const travelmode = mode === 'walking' ? 'walking' : 'driving'
  return `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}&travelmode=${travelmode}`
}

export const defaultTourName = (now = new Date()) => `Tour ${now.getDate()}/${now.getMonth() + 1}`
